/**
 * 路由类检查器自检用的**临时沙箱**（route_sandbox）
 *
 * ============================================================================
 * 为什么需要它
 * ============================================================================
 * 被测的两个检查器（`check_v2_api_20261207.mjs` / `check_comment_api_20261207.mjs`）
 * 都把项目根写死成模块级常量：
 *
 *     const ROOT = fileURLToPath(new URL('../', import.meta.url));
 *     const ROUTE_FILES = ['shared/engine.js', ...];
 *     const V2_HTML = 'public/v2/index.html';
 *
 * 命令行没有任何参数能改项目根，所以「给夹具换一份后端源码」唯一可行的办法是：
 * **把检查器脚本复制到临时目录、按同样的相对路径把夹具铺在它旁边、再从那里执行副本**。
 * 副本之上 `<tmp>/scripts/check_xxx.mjs` → `new URL('../')` 解析出的 ROOT 正好是 `<tmp>/`。
 *
 * 这件事同时顺手验证了一条隐含契约：**检查器不能依赖固定 cwd**（cwd 与 ROOT 是两回事，
 * 副本从任意 cwd 启动都必须按自己所在目录找文件）。
 *
 * ============================================================================
 * 与 `tests/helpers/sandbox_checker.mjs` 的分工
 * ============================================================================
 * 那个模块是另一个自检任务（`verify:defs` / `md:check` 等）的公共件，由另一位工程师维护。
 * 本模块**只服务于本任务的两个路由类自检**，两者互不依赖：任一方改动都不会把另一方拖红。
 * 若将来要合并，`makeSandbox` 的形状是刻意对齐的（root / write / exec / cleanup）。
 *
 * ============================================================================
 * 两条踩过的坑（写在这里省得下一次再踩）
 * ============================================================================
 * 1. **临时目录必须来自 `os.tmpdir()`，不能写 `/tmp/`**。Windows 下 Git Bash 的 `/tmp`
 *    是它自己的虚拟路径，Node 看不见，`/tmp/x` 会被当成盘符根下的 `\tmp\x`。
 * 2. **必须清空代理变量**。`HTTPS_PROXY` 之类残留在环境里时，Node 自身起进程没问题，
 *    但被测脚本若将来加网络探针会静默走代理；与 `verify_all` / `run_all_selftests` 同口径处理。
 *
 * 清理策略：`cleanup()` 幂等 + 吞异常。残留目录只是垃圾，不该把一次「全过」变成红。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

/** 执行子进程时要清掉的代理变量（与 verify_all_20261207.mjs / run_all_selftests 同口径） */
const PROXY_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'];

/**
 * 建一个临时沙箱。
 *
 * @param {string} tag 标签，进目录名，便于事后在 tmpdir 里认出是哪条自检的残留
 * @returns {{
 *   root: string,
 *   write: (rel: string, content: string) => string,
 *   copy: (srcAbs: string, rel: string) => string,
 *   read: (rel: string) => string,
 *   exec: (relScript: string, args?: string[]) => {status:number, stdout:string, stderr:string},
 *   cleanup: () => void,
 * }}
 */
export function makeSandbox(tag) {
  const safeTag = String(tag || 'x').replace(/[^A-Za-z0-9_.-]/g, '_');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `wb_route_selftest_${safeTag}_`));
  let cleaned = false;

  /** 写一个文件（自动建父目录）。返回绝对路径。 */
  const write = (rel, content) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    return abs;
  };

  /** 把仓库里的真文件复制进沙箱（复制被测检查器自身用）。 */
  const copy = (srcAbs, rel) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.copyFileSync(srcAbs, abs);
    return abs;
  };

  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  /**
   * 执行沙箱内的脚本。
   *
   * status 为 null 只在超时 / 被信号杀掉时出现，统一归一成 -1：让调用方永远能拿数字比较，
   * 不必到处写 `r.status === null ? ... : ...`（这种分支漏一处就会把「崩了」读成「通过」）。
   */
  const exec = (relScript, args = []) => {
    const abs = path.join(root, relScript);
    const env = { ...process.env };
    for (const k of PROXY_KEYS) env[k] = '';
    const r = spawnSync(process.execPath, [abs, ...args], {
      cwd: root,
      encoding: 'utf8',
      timeout: 120000,
      env,
    });
    return {
      status: typeof r.status === 'number' ? r.status : -1,
      stdout: r.stdout || '',
      stderr: r.stderr || '',
    };
  };

  /** 幂等清理：重复调用、或目录已被别的进程删掉，都不抛。 */
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      /* 残留无害，不影响结论 */
    }
  };

  return { root, write, copy, read, exec, cleanup };
}

/**
 * 文件指纹：md5 + 字节数。
 *
 * 2026-12-10 出过「四个人手里四个版本」的事故（同一个检查器 20:21 / 20:26 / 27faee68 …），
 * 谁都说不清对方跑的是哪一份。自检末尾打印被测文件 md5，一句「我跑过了」才能对上号。
 *
 * @param {string} absPath
 * @returns {{md5:string, size:number}}
 */
export function fingerprint(absPath) {
  const buf = fs.readFileSync(absPath);
  return { md5: createHash('md5').update(buf).digest('hex'), size: buf.length };
}
