/**
 * tests/helpers/sandbox_checker.mjs · 检查器自检的公共沙箱
 *
 * 供 `check:comment` / `check:v2api` / `verify:defs` 三个自检复用
 * （见 docs/检查器自检判据说明_六检查器_20261211.md 第八节「第 3-5 共用公共模块」）。
 *
 * ============================================================================
 * 一、为什么需要这个东西（也是「为什么整体复制，而不是改造被测脚本」的答案）
 * ============================================================================
 * 那三个检查器都把项目根写死在模块级常量里，形态都一样：
 *
 *     const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
 *     const ROUTE_FILES = ['shared/engine.js', 'shared/flow.js', ...].map(p => path.join(ROOT, p));
 *
 * 也就是说：**项目根 = 「被测脚本所在目录的上一级」**，没有任何参数、环境变量或
 * 注入点能让它指向别处。于是要给它铺一份「迷你仓库」夹具，只有两条路：
 *
 *   A. 改造被测脚本，加 `--root <dir>` 参数。三个脚本都要改，等于为了测试而改产品代码；
 *      而且这些脚本正在被其他人同时修改（2026-12-10 出过两人同改、中间态引用未定义标识符、
 *      整条检查 exit 2 的事故），改造期间的中间态会让别人的体检变红。
 *   B. **把被测脚本整体复制到临时目录，按同样的相对路径铺夹具，从那里执行副本**。
 *      被测脚本的 `../` 自然就落在临时目录上，一行都不用改。
 *
 * 选 B。除了「不改产品代码」之外，B 还多测到一件事：**脚本不依赖固定 cwd**
 * （`spawnSync` 的 cwd 就是沙箱根，脚本能否只靠 `import.meta.url` 定位自己，会被这条路径验出来）。
 *
 * 【B 的代价，必须记住】
 *   ① 复制的是「当时那一份」——所以所有自检末尾都要打印被测文件的 md5 + 字节数；
 *   ② 副本没有 node_modules 解析链。若被测脚本 `import` 了第三方包，副本会 `ERR_MODULE_NOT_FOUND`。
 *      本项目三个目标检查器只 import node: 内建模块，所以不需要软链 node_modules；
 *      将来若有第三方依赖，应在调用方 `symlink` 过去，而不是往沙箱里塞一份假的。
 *   ③ 副本不会跟随真仓库的改动。反向验证（在副本上改坏一条判据、确认自检从 0 变 1）
 *      正好利用这一点：改副本不影响别人。
 *
 * ============================================================================
 * 二、两个导出函数
 * ============================================================================
 *   makeSandbox(tag)     建 `<os.tmpdir()>/wb_selftest_<tag>_<random>`，返回操作句柄
 *   checkerFingerprint() 算被测文件的 md5 + 字节数（「四个人四个版本」的解法）
 *
 * ============================================================================
 * 三、踩过的坑（写在这里，免得第四次踩）
 * ============================================================================
 *   1. **临时目录必须用 os.tmpdir()，不要用 `/tmp/`**。
 *      Windows 上 `spawnSync(process.execPath, [...])` 传给 node 的路径里若含 `/tmp/x`
 *      （Git Bash 的虚拟路径，映射到 `<Git 安装目录>/tmp`），Node 是原生程序，看不到这层映射，
 *      报 ENOENT —— 症状是「自检说检查器不可用」，其实是路径根本没落在你以为的地方。
 *   2. **代理变量要清掉**。自检跑在开发机上，`HTTP_PROXY` 之类若被被测脚本读到，
 *      它会去连代理、超时 120s，看起来像「检查器卡死」。清掉比设超时更靠谱。
 *   3. **cleanup() 必须幂等且容错**。Windows 上刚被 spawnSync 打开过的目录句柄可能还没释放，
 *      `rmSync` 偶发 EBUSY。清理失败**不能**影响结论：临时目录残留无害（下次开机清掉），
 *      而「因为删不掉目录就判自检失败」会让人去查一个根本不存在的判据问题。
 *   4. **status 可能为 null**。进程被信号杀掉（超时）时 `spawnSync().status === null`，
 *      直接拿它和 0 比较会得到 `null !== 0` → 被误读成「检查器退出码不对」。
 *      统一归一成 -1，与 `selftest_sideeffect_checker_20261210.mjs` 同口径。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

/** 执行子进程时一律清空的环境变量（大小写都写，Windows 上不区分但列表要自解释） */
const PROXY_VARS = [
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
];

/**
 * 造一份干净的子进程环境：继承当前环境，但去掉代理变量。
 *
 * 为什么保留其余变量而不是给一个只有 PATH 的白名单环境：
 * Windows 上 `node` 自己启动子进程时依赖 `SystemRoot` / `TEMP` 等变量，白名单漏一个就是
 * 一个「在别人机器上才复现」的故障。只摘掉明确有害的代理变量，是更稳的做法。
 *
 * @returns {Record<string, string>}
 */
function childEnv() {
  const env = { ...process.env };
  for (const k of PROXY_VARS) delete env[k];
  return env;
}

/**
 * 建一个检查器沙箱。
 *
 * 用法（典型形态）：
 *
 *     const box = makeSandbox('comment_api');
 *     try {
 *       box.copyFrom(CHECKER, 'scripts/check_comment_api_20261207.mjs');  // 被测脚本进副本位
 *       box.write('shared/engine.js', fixture.files['shared/engine.js']); // 铺夹具
 *       const r = box.exec('scripts/check_comment_api_20261207.mjs', ['--json']);
 *       // r => {status, stdout, stderr}
 *     } finally {
 *       box.cleanup();   // 幂等、容错
 *     }
 *
 * ⚠️ 本沙箱**不预置任何仓库文件** —— 被测检查器依赖的本地 import
 *    （如 check_same_defs 的 ../shared/auth.js）必须由调用方自己铺好。
 *    漏铺时检查器会 MODULE_NOT_FOUND，而自检 L1 会把它判成
 *    「检查器自身不可用（exit 2）」—— 报错指向错误。
 *    这条契约由 tests/test_sandbox_dependency_contract.mjs 自动验证。
 *
 * @param {string} tag 放入目录名，便于残留目录一眼看出是谁留下的（只用 [A-Za-z0-9_-]）
 * @returns {{
 *   root: string,
 *   write: (relPath: string, content: string|Buffer) => string,
 *   copyFrom: (srcAbsPath: string, relPath: string) => string,
 *   read: (relPath: string) => string,
 *   exec: (relScript: string, args?: string[]) => {status: number, stdout: string, stderr: string},
 *   cleanup: () => void
 * }}
 */
export function makeSandbox(tag = 'misc') {
  const safeTag = String(tag).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'misc';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `wb_selftest_${safeTag}_`));

  let cleaned = false;

  /** 把相对路径解析到沙箱内，并拒绝逃逸（`../` 越界会把夹具写到沙箱外的真实目录） */
  const inside = (relPath) => {
    const abs = path.resolve(root, relPath);
    const relBack = path.relative(root, abs);
    if (relBack.startsWith('..') || path.isAbsolute(relBack)) {
      throw new Error(`沙箱路径越界：${relPath}（解析为 ${abs}，不在 ${root} 内）`);
    }
    return abs;
  };

  const write = (relPath, content) => {
    const abs = inside(relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });   // 自动 mkdir -p
    fs.writeFileSync(abs, content, typeof content === 'string' ? 'utf8' : undefined);
    return abs;
  };

  const copyFrom = (srcAbsPath, relPath) => {
    // ⚠️ 底层用的是 fs.copyFileSync（含 stat + 内容拷贝的一体操作）。
    //    请勿改成「readFileSync + writeFileSync」——
    //    那会丢掉源文件的 mode/权限位与 mtime。
    //    本函数复制的是**被测检查器脚本**（check_*.mjs），随后会由 exec() 用
    //    spawn 执行；权限位丢了在 Unix 上会 EACCES，报错看起来像
    //    「检查器自身不可用」，排查方向会被带偏。
    const abs = inside(relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.copyFileSync(srcAbsPath, abs);   // ← 实际复制就这一行
    return abs;
  };

  const read = (relPath) => fs.readFileSync(inside(relPath), 'utf8');

  /**
   * 在沙箱里执行一个脚本。
   *
   * cwd 是**沙箱根**而不是仓库根：这样「脚本是否依赖固定 cwd」会被顺手验出来。
   *
   * @param {string} relScript 相对沙箱根的脚本路径
   * @param {string[]} [args]
   * @returns {{status: number, stdout: string, stderr: string}}
   */
  const exec = (relScript, args = []) => {
    const abs = inside(relScript);
    const r = spawnSync(process.execPath, [abs, ...args], {
      cwd: root,
      encoding: 'utf8',
      timeout: 120000,
      env: childEnv(),
    });
    return {
      // status === null 表示被信号杀掉（多为超时）；归一成 -1，避免和 0 比较时被误读
      status: typeof r.status === 'number' ? r.status : -1,
      stdout: r.stdout || '',
      stderr: r.stderr || '',
    };
  };

  /**
   * 删掉沙箱。幂等（连调两次不报错）+ 容错（删不掉就算了）。
   *
   * 【为什么不抛异常】Windows 上 spawnSync 刚结束的子进程可能仍持有目录句柄，
   * `rmSync` 会 EBUSY/EPERM。临时目录残留是无害的（系统会清），
   * 而把它升级成自检失败会让人去查一个不存在的判据问题。
   */
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      /* 残留无害，不升级成失败 */
    }
  };

  return {
    root, write,
    copyFrom,          // 语义化名：把一个绝对路径的文件复制进沙箱
    copy: copyFrom,    // 别名：2026-12-11 合并 route_sandbox 时加的，
                       // 那边的方法叫 copy，两个自检（comment/v2api）用的是这个名字。
                       // 同一实现两个名字，避免为了改名去动那两个自检的调用点。
    read, exec, cleanup,
  };
}

/**
 * 被测文件的指纹：md5 + 字节数。
 *
 * 【为什么必须打印】2026-12-10 的事故里，同一天存在 5 个不同版本的同一个检查器
 * （20:21 / 20:26 / 27faee68 / e5b8ad20 / 73a888ba），每个人都说「我跑过了」，
 * 但谁也不知道对方跑的是哪一份。有了 md5 + 字节数，一句「我跑的是 3f2a…」就能对上号。
 *
 * @param {string} absPath 被测文件的绝对路径（副本也可以，正好用来记录「反向验证改的是哪一份」）
 * @returns {{md5: string, size: number}}
 */
export function checkerFingerprint(absPath) {
  const buf = fs.readFileSync(absPath);
  return { md5: createHash('md5').update(buf).digest('hex'), size: buf.length };
}
