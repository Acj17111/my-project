#!/usr/bin/env node
/**
 * scripts/smoke_service_preflight.mjs · 启动器冒烟测试
 *
 * ============================================================================
 * 一、测什么、不测什么
 * ============================================================================
 * 测的是「启动器自己还能不能正常工作」，不是「服务能不能跑」。
 *
 *   ✅ 测：参数解析、环境自检、配置读取、依赖加载、退出码语义
 *   ❌ 不测：真正监听端口、真实 HTTP 请求、数据读写
 *
 * 【为什么不真启服务】
 * 体检要在任何环境下都能跑。真启服务会带来三个问题：
 *   ① 端口冲突 —— 体检时服务可能正在运行，或 4174 被占
 *   ② 污染工作区 —— 会写 logs/service.pid、追写两个日志文件，
 *      让「版本库干净度」那项变脏（假脏）
 *   ③ 慢 —— 等服务就绪要几秒到 20 秒，体检要跑 19 项
 * 所以这里只用 `--preflight`（设计上零副作用）+ 三个确定性失败场景。
 *
 * ============================================================================
 * 二、六个用例
 * ============================================================================
 *   1. 健康路径      --preflight 正常配置 → 必须 exit 0、fail=0、pass>0
 *   2. 阳性对照      沙箱里放缺字段配置 → 必须 exit 3 且 fail>0（计数自洽）
 *   3. 未知参数      --strcit            → 必须 exit 2，且提到「未知参数」
 *   4. 拼写建议      --preflght          → 必须 exit 2，且建议出 --preflight
 *   5. 布尔带值      --foreground=true   → 必须 exit 2，且说明不接受值
 *   6. 缺值          --port              → 必须 exit 2，且说明缺少值
 *
 * 【用例 3~6 是「反向验证」】只测正常路径是不够的 —— 一个恒返回 0 的
 * 桩程序也能通过用例 1。必须同时证明它在该失败的时候真的失败，
 * 否则「通过」只是因为判据太松。
 *
 * 【用例 2 是「阳性对照」，比反向验证更关键】用例 1 在健康环境下所有
 * 检查项本来就通过，`level` 的默认值根本不生效 —— 它对「失败被记成通过」
 * 这类 bug 完全不敏感。实测：把 verdict 的默认值改回 'PASS'（重现历史
 * bug），用例 1 依然全绿。必须有一个「必定失败」的输入才能测出它。
 *
 * ============================================================================
 * 三、零副作用保证
 * ============================================================================
 *   · 只在临时副本上改配置，不碰真实的 server/ 与 config/
 *   · 不写 logs/ —— 所有调用都带 --preflight，该模式下不创建 PID 文件
 *   · 不启监听 —— 无端口占用
 *   · 结束后核对：logs/service.pid 仍未生成
 *
 * ============================================================================
 * 四、用法与退出码
 * ============================================================================
 *   node scripts/smoke_service_preflight.mjs          # 人读输出
 *   node scripts/smoke_service_preflight.mjs --json   # 机器可读
 *
 *   0  全部通过
 *   1  有用例失败
 *   2  脚本自身无法运行（如 start_service.mjs 不存在）
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const TARGET = path.join(ROOT, 'scripts', 'start_service.mjs');
const PID_FILE = path.join(ROOT, 'logs', 'service.pid');

const AS_JSON = process.argv.includes('--json');

if (process.argv.slice(2).some((a) => a.startsWith('-') && a !== '--json')) {
  console.error(`[smoke] 未知参数：${process.argv.slice(2).filter((a) => a.startsWith('-') && a !== '--json').join('、')}`);
  console.error('[smoke] 可用参数：--json');
  process.exit(2);
}

const RESULTS = [];

function add(name, ok, detail, hint = '') {
  RESULTS.push({ name, ok, detail, hint });
}

/**
 * 跑一次启动器，拿 { code, out }。
 *
 * 【环境必须与环境变量隔离】体检脚本自己会清代理变量，这里也要清 ——
 * 否则云端探测走代理，耗时与结论都不稳定。
 * 超时给 60 秒：--preflight 实测约 1 秒，但它内部要 import 一次入口模块、
 * 还要探测云端，慢机器上留足余量，避免把「慢」误判成「坏」。
 */
function runLauncher(args, { env: extraEnv = {}, timeout = 60000 } = {}) {
  try {
    const out = execFileSync(process.execPath, [TARGET, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout,
      env: {
        ...process.env,
        ...extraEnv,
        HTTPS_PROXY: '', HTTP_PROXY: '', https_proxy: '', http_proxy: '',
      },
    });
    return { code: 0, out, timedOut: false };
  } catch (e) {
    // execFileSync 在非零退出时抛错。status 为 null 说明是被信号/超时杀的
    const timedOut = e.killed === true || e.signal != null;
    return {
      code: e.status == null ? -1 : e.status,
      out: String(e.stdout || '') + String(e.stderr || ''),
      timedOut,
    };
  }
}

/** 从 --json 输出里抠出 checks 计数。解析失败返回 null。 */
function parseChecks(out) {
  try {
    // 输出可能前面有零星内容，取第一个 { 到最后一个 }
    const a = out.indexOf('{');
    const b = out.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    return JSON.parse(out.slice(a, b + 1));
  } catch {
    return null;
  }
}

/* ==========================================================================
 * 前置：目标脚本必须存在
 * ======================================================================== */

if (!fs.existsSync(TARGET)) {
  console.error(`[smoke] 找不到被测脚本：${TARGET}`);
  console.error('[smoke] 冒烟测试无从跑起 —— 这是脚本缺失，不是启动器逻辑问题。');
  process.exit(2);
}

const pidBefore = fs.existsSync(PID_FILE);

/* ==========================================================================
 * 用例 1：健康路径（--preflight 必须通过）
 * ======================================================================== */

{
  const r = runLauncher(['--preflight', '--json']);
  const j = parseChecks(r.out);
  const checks = j && j.checks ? j.checks : null;

  if (r.timedOut) {
    add('preflight 正常路径', false, '超时（60 秒未返回）',
      '可能是云端探测卡住；检查网络或临时 export OPS_STORE=file 再跑');
  } else if (!checks) {
    add('preflight 正常路径', false, `未能解析 JSON 输出（exit ${r.code}）`,
      `原始输出尾部：${r.out.trim().split('\n').slice(-3).join(' | ')}`);
  } else if (r.code !== 0) {
    // 区分「环境不满足」与「启动器坏了」：前者是 exit 3（自检不通过），后者是崩溃
    const isEnvFail = r.code === 3;
    add('preflight 正常路径', false,
      `exit ${r.code}，fail=${checks.fail}（期望 exit 0、fail 0）`,
      isEnvFail
        ? '环境自检不通过 —— 先跑 node scripts/start_service.mjs --preflight 看哪一项标了 ✗'
        : '启动器自身异常（非环境问题），看完整输出定位');
  } else if (checks.fail !== 0) {
    add('preflight 正常路径', false, `exit 0 但 fail=${checks.fail}，两者自相矛盾`,
      '这是判据 bug：退出码与计数不一致，检查 verdict() 的 level 语义');
  } else if (checks.pass === 0) {
    add('preflight 正常路径', false, 'exit 0 但 pass=0，没有任何检查项被执行',
      '检查 main() 里的 checkEnvironment/checkConfig/checkDeps 是否被调用');
  } else {
    add('preflight 正常路径', true,
      `exit 0，${checks.pass} 项通过 / fail 0` + (checks.warn ? ` / warn ${checks.warn}` : ''));
  }
}

/* ==========================================================================
 * 用例 2：阳性对照 —— 自检失败时 fail 计数必须与退出码一致
 * ======================================================================== */

/**
 * 【为什么必须有这个用例】
 * 上面用例 1 在健康环境下所有检查项本来就都通过，`level` 的默认值
 * 根本不会生效 —— 于是它对「失败被记成 PASS」这个 bug 完全不敏感。
 * 实测：把 verdict 的 `level` 默认值改回 'PASS'（重现历史 bug），
 * 用例 1 依然全绿。这是典型的「缺阳性对照的假通过」。
 *
 * 所以这里构造一个必然失败的环境：把启动器复制到临时沙箱，
 * 配一份缺字段的 cloud.json（只有 enabled + endpoint，缺公钥与资源 ID），
 * 断言「exit 3 时 fail 必须 > 0」。
 *
 * 【为什么用沙箱而不是改真实配置】
 * 改真实的 config/cloud.json 会影响正在运行的服务，而且失败时若没还原
 * 会把整个项目弄坏。沙箱里失败是安全的，且可以放心制造任意坏配置。
 *
 * 【沙箱需要什么】
 *   scripts/start_service.mjs   被测对象
 *   scripts/lib/                被测对象 import 的本地模块（cloud_config.mjs 等）
 *                               ★ 这一项曾漏掉，导致 MODULE_NOT_FOUND、表现为「exit 1」
 *   server/index.js             入口（--check 与 import 预检要它存在）
 *   config/cloud.json           故意做坏的配置
 * 不需要 node_modules —— 缺 SDK 只会记 WARN，不影响本用例。
 *
 * 【依赖清单为什么会漏】
 *   这份清单是**手写**的，而 start_service.mjs 的 import 会变。
 *   每多一个本地相对 import，这里就得多铺一样东西 —— 而新增 import 的人
 *   不会记得回来改。tests/test_smoke_service_preflight.mjs 的 L2 用例
 *   把这条隐式契约变成了可判定的断言：静态解析 start_service 的 import，
 *   反查沙箱有没有铺对应路径，缺了直接指名。
 */

/* ==========================================================================
 * 沙箱准备 · 统一的错误处理
 * ========================================================================== */

/**
 * 沙箱准备失败。用独立 Error 子类，便于在 catch 里与其他异常区分。
 *
 * 【为什么需要区分】沙箱准备阶段可能抛三类错：
 *   ① 源文件/目录不存在（ENOENT）—— 仓库本身缺东西，是**夹具**问题
 *   ② 权限不足（EACCES/EPERM）—— 环境问题
 *   ③ 磁盘满 / 句柄耗尽 —— 环境问题
 * 而后续执行阶段也会抛错（超时、被测脚本崩溃）。若混在一起，
 * 报错信息会指向「被测脚本坏了」，实际是沙箱没搭起来 —— 排查方向会被带偏。
 */
class SandboxPrepareError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'SandboxPrepareError';
    this.cause = cause;
  }
}

/**
 * 递归建目录。幂等 —— 目录已存在不报错，父目录缺失会一并创建。
 *
 * @param {string} dirAbs 绝对路径
 * @param {string} why 这块目录用来做什么（写进错误信息，便于定位）
 */
function ensureDir(dirAbs, why) {
  try {
    fs.mkdirSync(dirAbs, { recursive: true });
  } catch (e) {
    throw new SandboxPrepareError(
      `建目录失败（${why}）：${dirAbs} —— ${e.code || e.message}`, e);
  }
}

/**
 * 把一个文件复制进沙箱。源不存在时抛出带上下文的错，而不是裸 ENOENT。
 *
 * @param {string} srcAbs 源绝对路径
 * @param {string} dstAbs 目标绝对路径
 * @param {string} why 这个文件用来做什么
 */
function copyFileInto(srcAbs, dstAbs, why) {
  // ⚠️ 底层用的是 fs.copyFileSync（含 stat + 内容拷贝的一体操作）。
  //    请勿改成「readFileSync + writeFileSync」——
  //    那会丢掉源文件的 mode/权限位与 mtime，而且对大文件要整体读进内存。
  //    本处复制的 start_service.mjs 与 server/index.js 都是可执行脚本，
  //    权限位丢了在 Unix 上会导致 spawn 失败（EACCES），
  //    而报错信息看起来像「被测脚本跑不起来」，排查方向会被带偏。
  if (!fs.existsSync(srcAbs)) {
    throw new SandboxPrepareError(
      `源文件不存在（${why}）：${srcAbs}\n`
      + '  这属于测试夹具问题，不是被测脚本的 bug。先确认该文件在仓库里存在。');
  }
  try {
    // ← 实际复制就这一行（同样保留源文件的权限与时间戳）。
    fs.copyFileSync(srcAbs, dstAbs);
  } catch (e) {
    throw new SandboxPrepareError(
      `复制文件失败（${why}）：${srcAbs} → ${dstAbs} —— ${e.code || e.message}`, e);
  }
}

/**
 * 把整个目录递归复制进沙箱。
 *
 * 【为什么用 cpSync 而不用逐个 copyFileSync】需要复制的是「一整目录」，
 * 且以后会新增文件。逐文件复制等于把清单硬编码 —— 新增一个模块就漏一次。
 *
 * @param {string} srcAbs 源目录绝对路径
 * @param {string} dstAbs 目标目录绝对路径（父目录须已存在）
 * @param {string} why 这个目录用来做什么
 */
function copyDirInto(srcAbs, dstAbs, why) {
  // ⚠️ 底层用的是 fs.cpSync（整体递归复制）。
  //    请勿改成「readdirSync + 逐个 copyFileSync 循环」——
  //    那等于把沙箱依赖清单硬编码进代码，start_service 以后新增一个模块
  //    就会漏一次，而漏的表现是 MODULE_NOT_FOUND / 「未能解析 JSON（exit 1）」，
  //    看起来像被测脚本坏了，排查方向会被带偏。
  //    cpSync 一次复制整个目录，目录里多什么就带什么，不需要维护清单。
  if (!fs.existsSync(srcAbs)) {
    throw new SandboxPrepareError(
      `源目录不存在（${why}）：${srcAbs}\n`
      + '  这属于测试夹具问题。若 start_service.mjs 删掉了对应 import，'
      + '可同步删掉本处复制；若是新增 import 则说明夹具还没跟上。');
  }
  try {
    // ← 实际复制就这一行：整个目录递归拷过去。
    //   recursive: true 是复制目录的前提（不加会报 ERR_FS_CP_EINVAL "src must be a file"）。
    fs.cpSync(srcAbs, dstAbs, { recursive: true });
  } catch (e) {
    // recursive 缺失会 ERR_FS_CP_EINVAL（"src must be a file"）；
    // 目标父目录不存在会 ENOENT；磁盘满会 ENOSPC。
    throw new SandboxPrepareError(
      `复制目录失败（${why}）：${srcAbs} → ${dstAbs} —— ${e.code || e.message}`, e);
  }
}

/**
 * 往沙箱里写一个文件（自动建父目录）。
 *
 * @param {string} abs 目标绝对路径
 * @param {string} content 内容
 * @param {string} why 用途
 */
function writeFileInto(abs, content, why) {
  try {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  } catch (e) {
    throw new SandboxPrepareError(
      `写文件失败（${why}）：${abs} —— ${e.code || e.message}`, e);
  }
}

function runPositiveControl() {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-preflight-'));
  try {
    /* ---- 沙箱准备：任何一步失败都记成一条失败项，而不是让进程崩掉 ---- */
    //
    // 【为什么不用 throw 直接冒出】本脚本的模式是「每项都进 RESULTS，
    // 最后统计 9 项」。若准备阶段直接抛异常，RESULTS 里会少一项，
    // 总数变成 8，而输出里的 `结论：FAIL 8 项` 会让人以为是「少跑了一项」，
    // 而不是「沙箱没搭起来」。记成一条失败项能保持总数恒为 9，差异可读。
    try {
      for (const d of ['scripts', 'config', 'server']) {
        ensureDir(path.join(sandbox, d), `沙箱骨架 ${d}/`);
      }

      copyFileInto(TARGET, path.join(sandbox, 'scripts', 'start_service.mjs'), '被测对象');

      // start_service 的本地相对 import 全部在这里铺好。
      // 新增 import 时，tests/test_smoke_service_preflight.mjs 的 L2 会红并指名缺什么。
      copyDirInto(
        path.join(ROOT, 'scripts', 'lib'),
        path.join(sandbox, 'scripts', 'lib'),
        'start_service 的本地依赖',
      );

      copyFileInto(
        path.join(ROOT, 'server', 'index.js'),
        path.join(sandbox, 'server', 'index.js'),
        '服务入口（--check 与 import 预检需要）',
      );

      // 缺 publishableKey 与 resourceId —— 必然让 checkConfig 记 FAIL
      writeFileInto(
        path.join(sandbox, 'config', 'cloud.json'),
        JSON.stringify({ enabled: true, endpoint: 'http://127.0.0.1:1' }, null, 2),
        '故意做坏的配置',
      );
    } catch (e) {
      if (e instanceof SandboxPrepareError) {
        // 沙箱没搭起来 → 这条用例的结论是「无法判定」，不是「通过」也不是「被测脚本坏了」。
        add('自检失败时计数一致', false,
          `沙箱准备失败：${e.message.split('\n')[0]}`,
          `后续步骤未执行。这是**测试夹具**问题，不是 start_service.mjs 的 bug。\n`
          + `    完整信息：${e.message}`
          + (e.cause ? `\n    底层错误：${e.cause.code || e.cause.message}` : ''));
        return;
      }
      // 非预期异常（不是文件系统问题）——仍记成失败项，但标注「未预期」
      add('自检失败时计数一致', false,
        `沙箱准备阶段出现未预期异常：${e && e.message ? e.message : e}`,
        '这是冒烟脚本自身的 bug，请把此条连同完整信息一起反馈');
      return;
    }

    /* ---- 执行被测脚本 ---- */
    let code;
    let out;
    try {
      out = execFileSync(
        process.execPath,
        [path.join(sandbox, 'scripts', 'start_service.mjs'), '--preflight', '--json'],
        {
          cwd: sandbox,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 60000,
          env: {
            ...process.env,
            HTTPS_PROXY: '', HTTP_PROXY: '', https_proxy: '', http_proxy: '',
            // 清掉可能把模式强制成 file 的变量，否则走不到字段校验
            OPS_STORE: 'cloud',
          },
        },
      );
      code = 0;
    } catch (e) {
      code = e.status == null ? -1 : e.status;
      out = String(e.stdout || '') + String(e.stderr || '');
    }

    const j = parseChecks(out);
    const checks = j && j.checks ? j.checks : null;

    if (!checks) {
      add('自检失败时计数一致', false, `未能解析 JSON（exit ${code}）`,
        `沙箱输出尾部：${out.trim().split('\n').slice(-3).join(' | ')}`);
      return;
    }
    if (code !== 3) {
      add('自检失败时计数一致', false, `exit ${code}，期望 3（环境自检不通过）`,
        '缺字段的配置应被判为环境问题（3），而不是启动失败（1）或拒绝启动（2）');
      return;
    }
    if (checks.fail === 0) {
      add('自检失败时计数一致', false,
        `exit 3 但 fail=0（pass=${checks.pass}），两者自相矛盾`,
        '这是判据 bug：失败项被计成了通过。检查 verdict() 的 level 默认值是否为 FAIL');
      return;
    }
    add('自检失败时计数一致', true,
      `exit 3 且 fail=${checks.fail}，计数与退出码一致`);
  } finally {
    // 无论成败都要删，避免临时目录堆积。
    //
    // 【为什么这里只 console.error 而不 add() 失败项】
    // 清理失败意味着「临时目录残留」，它**不影响本用例的判定结论** ——
    // 被测脚本该跑的都跑完了。把它算成一项失败会让「结论：FAIL」出现
    // 一个与业务无关的原因，人还要去分辨「到底是自检不过还是磁盘满了」。
    // 但也不能完全静默：Windows 上 spawnSync 刚结束的子进程可能仍持有目录句柄，
    // 残留会真实发生，留一行 stderr 便于事后判断是不是这种情形。
    //
    // force:true 已经能吞掉「目录不存在」，这里兜住的是 EBUSY / EPERM。
    try {
      fs.rmSync(sandbox, { recursive: true, force: true });
    } catch (e) {
      console.error(`[冒烟] 临时目录清理失败（残留无害，不影响结论）：${sandbox} —— ${e.code || e.message}`);
    }
  }
}

runPositiveControl();

/* ==========================================================================
 * 用例 3~6：反向验证（该失败时必须失败）
 * ======================================================================== */

const NEGATIVE = [
  {
    name: '未知参数被拒绝',
    args: ['--strcit'],
    wantExit: 2,
    wantText: [/未知参数/, /--strcit/],
    why: '拼错参数若被静默忽略，使用者会以为它生效了，实际按默认行为跑',
  },
  {
    name: '拼写建议可用',
    args: ['--preflght'],
    wantExit: 2,
    wantText: [/未知参数/, /--preflight/],
    why: '报错不止于「不认识」，还要给出正确写法，否则用户得自己去翻帮助',
  },
  {
    name: '布尔开关拒绝带值',
    args: ['--foreground=true'],
    wantExit: 2,
    wantText: [/不接受值|布尔开关/],
    why: '--foreground=true 是常见误写，应明确告知去掉 =值',
  },
  {
    name: '缺值参数被拦截',
    args: ['--port'],
    wantExit: 2,
    wantText: [/缺少值|正确写法/],
    why: '--port 后无值时应报错，不能静默退回默认端口',
  },
];

for (const c of NEGATIVE) {
  const r = runLauncher(c.args, { timeout: 30000 });

  if (r.timedOut) {
    add(c.name, false, `超时（30 秒未返回）`, `用例：${c.args.join(' ')} 本应立即退出`);
    continue;
  }
  if (r.code !== c.wantExit) {
    add(c.name, false, `exit ${r.code}，期望 ${c.wantExit}`,
      `${c.why}｜输出尾部：${r.out.trim().split('\n').slice(-3).join(' | ')}`);
    continue;
  }
  const missing = c.wantText.filter((re) => !re.test(r.out));
  if (missing.length) {
    add(c.name, false, `exit 正确但输出缺少关键信息`,
      `未匹配：${missing.map(String).join('、')}｜实际输出尾部：${r.out.trim().split('\n').slice(-4).join(' | ')}`);
    continue;
  }
  add(c.name, true, `exit ${c.wantExit}，报错文案完整`);
}

/* ==========================================================================
 * 用例：--quiet 必须「只压过程输出、保留结论块」
 * ======================================================================== */

/**
 * 【为什么单独测这一项】
 * --quiet 最初把**所有**输出一并压掉，包括失败原因。结果是失败时终端
 * 完全空白，只剩一个非零退出码 —— 人看不到任何线索，与「未知参数静默
 * 忽略」是同一类错误。现在的契约是：只压过程输出，结论照打。
 *
 * 【为什么用 --preflight 的正常路径，而不是某个失败分支】
 * 初版用 `--port abc`（非法端口）制造失败，断言「过程输出被抑制」——
 * 但那条分支在 checkEnvironment() 之前就 return 了，**根本不会输出
 * Node 版本/平台架构**。于是「过程输出不存在」这个断言恒为真，
 * 是个空检查：把 say() 的 quiet 判断整个删掉，用例照样绿。
 * 实测确认过这一点。
 *
 * 只有能跑完整套检查的路径（--preflight 正常）才会同时产生
 * 「过程输出」与「结论块」，才能验证两者的差异处理。
 *
 * 【为什么用「非法端口」之外的失败场景不安全】
 * 早期还试过 `--port 1` 想制造端口冲突，结果 Windows 上普通权限**能**绑
 * 1 号端口（不像 Unix 限制 1024 以下），它真的起了服务、写出 PID 文件，
 * 把「零副作用」弄红了。用例不能依赖平台假设。
 */
{
  const r = runLauncher(['--quiet', '--preflight'], { timeout: 60000 });

  if (r.timedOut) {
    add('--quiet 只压过程', false, '超时（60 秒未返回）', '--preflight 实测约 1 秒');
  } else {
    const out = r.out.trim();
    const problems = [];
    if (out === '') {
      problems.push('输出完全为空（结论块被 --quiet 吞掉了）');
    } else {
      // ① 过程输出必须被抑制：这些只在 say() 通道出现
      if (/Node 版本/.test(out)) problems.push('过程输出未抑制：出现了「Node 版本」');
      if (/平台架构/.test(out)) problems.push('过程输出未抑制：出现了「平台架构」');
      if (/当前工作目录/.test(out)) problems.push('过程输出未抑制：出现了「当前工作目录」');
      // ② 结论块必须保留
      if (!/启动前检查结论/.test(out)) problems.push('缺少结论标题「启动前检查结论」');
      if (!/通过/.test(out) || !/失败/.test(out)) problems.push('缺少通过/失败计数');
    }
    if (problems.length) {
      add('--quiet 只压过程', false, problems.join('；'),
        `--quiet 应只压过程输出、保留结论｜输出尾部：${out.split('\n').slice(-4).join(' | ') || '（空）'}`);
    } else {
      add('--quiet 只压过程', true, `过程输出已抑制，结论块保留（${out.split('\n').length} 行）`);
    }
  }
}

/* ==========================================================================
 * 用例：--quiet 下失败原因必须可见
 * ======================================================================== */

/**
 * 上一条验证「过程压、结论留」；这一条验证**失败**时原因不被吞。
 * 用非法端口制造确定性失败（参数校验阶段退出，零副作用）。
 */
{
  const r = runLauncher(['--quiet', '--port', 'abc'], { timeout: 30000 });

  if (r.timedOut) {
    add('--quiet 保留失败原因', false, '超时（30 秒未返回）', '参数错误本应立即退出');
  } else {
    const out = r.out.trim();
    const problems = [];
    if (out === '') problems.push('输出完全为空（失败原因被 --quiet 吞掉了）');
    else {
      if (!/参数错误|端口非法/.test(out)) problems.push('缺少失败判定');
      if (!/退出码/.test(out)) problems.push('缺少退出码');
      if (!/建议/.test(out)) problems.push('缺少修法建议');
    }
    if (problems.length) {
      add('--quiet 保留失败原因', false, problems.join('；'),
        `--quiet 下失败时仍应给出原因与修法｜输出：${out.split('\n').slice(-4).join(' | ') || '（空）'}`);
    } else {
      add('--quiet 保留失败原因', true, `失败原因与修法完整（${out.split('\n').length} 行）`);
    }
  }
}

/* ==========================================================================
 * 零副作用核对
 * ======================================================================== */

{
  const pidAfter = fs.existsSync(PID_FILE);
  if (!pidBefore && pidAfter) {
    add('零副作用', false, '冒烟测试后出现了 logs/service.pid',
      '--preflight 不该写 PID 文件 —— 说明 preflight 分支之后还有代码被执行了');
  } else {
    add('零副作用', true, pidBefore ? 'PID 文件在测试前已存在（未受影响）' : '未生成 PID 文件');
  }
}

/* ==========================================================================
 * 输出
 * ======================================================================== */

const failed = RESULTS.filter((x) => !x.ok);

if (AS_JSON) {
  console.log(JSON.stringify({
    ok: failed.length === 0,
    total: RESULTS.length,
    passed: RESULTS.length - failed.length,
    failed: failed.length,
    results: RESULTS,
  }, null, 2));
} else {
  console.log('');
  console.log('启动器冒烟测试');
  console.log('─'.repeat(64));
  for (const r of RESULTS) {
    console.log(` ${r.ok ? '✓' : '✗'} ${r.name.padEnd(16, '　')} ${r.detail}`);
    if (r.hint && !r.ok) {
      console.log(`   ${''.padEnd(15, ' ')} └ ${r.hint}`);
    }
  }
  console.log('─'.repeat(64));
  console.log(` 结论：${failed.length === 0 ? 'PASS' : 'FAIL'}　${RESULTS.length} 项　失败 ${failed.length}`);
  if (failed.length) {
    console.log(' 被测对象：scripts/start_service.mjs');
    console.log(' 单独复跑：node scripts/smoke_service_preflight.mjs');
    console.log(' 注意区分：若 exit 为 3（环境自检不通过），先修环境，不是启动器有 bug');
  }
  console.log('');
}

process.exitCode = failed.length ? 1 : 0;
