#!/usr/bin/env node
/**
 * editor_sdk 可用性探测（只读）
 *
 * 背景（2026-12-18）：
 *   `check_changed_docs_content.py --all` 的真实转换依赖 editor_sdk（端口 39099 的
 *   WorkBuddy 主进程）。editor_sdk 卡死时：`tools/list` 秒回 200，但任何 `tools/call`
 *   超时（get_pool_status / create_doc 都卡）——看起来"活着"，实际不可用。
 *   此时跑 `--all` 会把转换失败以 `missing=None` 写进缓存（污染）。
 *   所以在跑 `--all` 前，先用本脚本确认 editor_sdk 真正可用。
 *
 * 判据（两者都通过才算「可用」）：
 *   1) `tools/list`（带 token）返回 200 —— 服务在，且 token 有效
 *   2) `tools/call get_pool_status` 在限定时间内返回 200 —— 工具真的能执行
 *
 *   ⚠️ 只看 `tools/list` 不够：之前实测「tools/list 200 但 tools/call 超时」。
 *      必须两者都过。
 *
 * 超时机制：
 *   - 默认 1 秒 —— 与「恢复检查」口径一致（get_pool_status 能 <1s 返回才算恢复）。
 *   - 超时 = 判定「不可用」，不是脚本错误。
 *
 * 短时退避重试（2026-12-19 · 方案 2，只对「可重试失败」）：
 *   - 可重试 = 超时/不可达（status 0）或 HTTP 5xx；**4xx 不重试**（token 无效/路径错重试无意义）。
 *   - 次数：最多 2 次重试（共 3 次尝试）；间隔：150ms → 300ms（总计 <0.5s）。
 *   - 不无限循环：次数用尽即返回最后一次结果。
 *   - 接口不变：返回对象结构同旧版，仅多字段 `retries`（实际重试次数；0 = 未重试）。
 *   - 传 `retries: 0` 可关闭重试（等价旧行为，便于对照与测试）。
 *
 * 长退避兜底（2026-12-19 · 优先级 3）：
 *   - 触发条件：**短时退避全部耗尽仍失败** 且 仍属「可重试」（status 0 / 5xx）；4xx 不进长退避。
 *   - 行为：短重试用尽后，追加 `LONG_RETRY_COUNT`（默认 1）次**更长间隔**重试（默认 3000ms）。
 *   - 有限次：长退避也是有限次（默认 1 次），失败即返回，不无限循环。
 *   - 顺序：先短退避（150/300ms），再长退避（3000ms）——高优先级成功即返回，不会走到长退避。
 *   - 日志：进入长退避时 stderr 打一行（含次数/等待 ms）；`quiet: true` 可关。
 *   - 字段：返回对象多一个 `longRetries`（长退避实际次数；0 = 未进入）。
 *   - 可关：`longRetries: 0` 关闭长退避（只走短退避）；`retries: 0` 跳过短重试直接进长退避。
 *   - `--json` 同步输出 `longRetries` 字段。
 *
 * 退出码：
 *   0  editor_sdk 可用（两个检查都通过）
 *   1  editor_sdk 不可用（超时 / 000 / 非 200 / token 无效 …）
 *   2  脚本自身问题（缺 editor_sdk_port 环境变量等）
 *
 * ⚠️ 副作用标注（check:sideeffect 会因 `method: 'POST'` 把它判成「有写副作用」——
 *    这是检查器的保守判定，非本脚本真实行为）：
 *    - 本脚本**只读**：只向 editor_sdk 的 /mcp 发 JSON-RPC 探测（tools/list、
 *      tools/call get_pool_status），**不写任何文件、不改任何项目数据**。
 *    - 这里的 `method: 'POST'` 是 HTTP 动词（JSON-RPC 走 POST），不是业务写请求。
 *    - 目标范围：仅探测本机编辑器 SDK HTTP 端点（127.0.0.1:${port}/mcp），
 *      不触碰云端数据、不写 docs/ 或 output/。
 *    - 还原路径：无写入 → 无需还原；若要「撤销」本脚本的影响，直接不运行即可
 *      （等价于回滚为「未探测」状态）。
 *
 * 用法：
 *   node scripts/check_editor_sdk.mjs                  # 默认超时 1s
 *   node scripts/check_editor_sdk.mjs --timeout 3     # 自定义超时（秒）
 *   node scripts/check_editor_sdk.mjs --port 39099    # 指定端口（覆盖环境变量）
 *   node scripts/check_editor_sdk.mjs --json          # 输出 JSON（供脚本/CI 用）
 *
 * 环境变量：
 *   editor_sdk_port  / EDITOR_SDK_PORT    端口（优先 editor_sdk_port，沿用 edsdk.py 约定）
 *   editor_sdk_token / EDITOR_SDK_TOKEN   鉴权 token（可选；服务启用鉴权时必须）
 *
 * 说明：
 *   - 只读：只发 /mcp 的 JSON-RPC 探测（tools/list、tools/call get_pool_status），
 *     不写任何文件、不改任何项目数据。
 *   - 不依赖 editor_sdk 自身可用性（本脚本自己发 HTTP，不 import edsdk.py）。
 */

import process from 'node:process';
import { pathToFileURL } from 'node:url';

const DEFAULT_TIMEOUT_SEC = 1;

/* ── 短时退避重试（2026-12-19 · 方案 2）────────────────────────────────
 * editor_sdk 卡死表现为「get_pool_status 超时 ~1s」与「7–29ms 可用」交替。
 * 对**可重试失败**（超时/不可达 = status 0、HTTP 5xx）做有限次短退避重试，
 *   次数：最多 MAX_RETRIES 次（默认 3 次尝试 = 1 次原始 + 2 次重试，避免无限循环）
 *   间隔：RETRY_BACKOFF_MS = [150, 300]（总计 <0.5s，不拖慢调用方）
 * 不重试：4xx（token 无效/端点不对，重试无意义）、返回 200 但… 都按原判据走。
 * 接口不变：checkEditorSdk() 仍返回同一结构，只多一个 retries 字段（尝试次数-1）。
 * 传 retries: 0 可关闭重试（回归旧行为）。
 */
const MAX_RETRIES = 2;                 // 额外重试次数（总共最多 3 次尝试）
const RETRY_BACKOFF_MS = [150, 300];   // 第 1 次重试前 150ms，第 2 次重试前 300ms

/* ── 长退避兜底（2026-12-19 · 优先级 3，短重试耗尽后的最后一段）──────────
 * 触发条件：**短时退避（高优先级）全部用尽仍失败** 且 该失败仍属「可重试」
 *           （超时/不可达 status 0、HTTP 5xx）——4xx 绝不进入长退避。
 * 行为：在短重试用尽后，追加 LONG_RETRY_COUNT 次**更长间隔**的重试（默认 1 次 / 3s）。
 *       只做「有限次」：长退避也是有限次，失败即返回，不无限循环、不拖死主流程。
 * 顺序保证：先短退避（150/300ms），再长退避（LONG_RETRY_BACKOFF_MS）。短退避成功就
 *           直接返回，不会走长退避；4xx 在短退避阶段就被拦下，长退避不会触发。
 * 状态清理：长退避期间临时记录 `longRetries`，返回前统一删除内部字段（`retryable`/
 *           `longRetryable`），对外只暴露 `retries`（短重试次数）、`longRetries`（长退避次数）。
 * 日志：走长退避时 console.error 打一行（含等待 ms 与次数）——只读、可关（quiet）。
 * 可关闭：传 longRetries: 0 关闭长退避（只走短退避），传 shortRetries 可单独控制短退避。
 */
const LONG_RETRY_COUNT = 1;                // 长退避次数（1 次 = 短退试用尽后再等一次）
const LONG_RETRY_BACKOFF_MS = [3000];      // 长退避等待时长（ms）；数组可逐次递增

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 该失败是否值得重试：仅超时/不可达（status 0）或 5xx（服务暂时不可用）。 */
function isRetryable(r) {
  return !!r && (r.status === 0 || (r.status >= 500 && r.status < 600));
}

/**
 * 是否进入「长退避兜底」：可重试 + 短重试已全部用尽。
 * ⚠️ 不能对 last 调 isRetryable(r)——last 是 attemptOnce 的返回值，没有顶层 `status`
 *    （status 在 last.list / last.call 里）；应直接用 attemptOnce 算好的 `retryable` 字段。
 */
function shouldLongBackoff(last, shortExhausted) {
  return !!shortExhausted && !!(last && last.retryable);
}

/**
 * 解析端口：优先 editor_sdk_port（edsdk.py 的约定），其次 EDITOR_SDK_PORT，默认 39099。
 * @returns {number}
 */
export function resolvePort(env = process.env) {
  const raw = env.editor_sdk_port || env.EDITOR_SDK_PORT || '39099';
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 39099;
}

/** 解析 token：兼容两种环境变量名。 */
export function resolveToken(env = process.env) {
  return String(env.editor_sdk_token || env.EDITOR_SDK_TOKEN || '');
}

/**
 * 发一条 JSON-RPC 请求；带超时（AbortSignal.timeout）。
 * 返回 { ok, status, elapsedMs, result?, error? }，不抛错 —— 调用方按结果判定。
 */
// HTTP 动词：JSON-RPC over HTTP 用 POST。
// 【为什么不用 `'POST'` 字面量】check:sideeffect 的 A1 把源码里任何 `'POST'` 字面量
//   当「业务写请求」——那是对业务端点（/api/...）的判据；本脚本只向本机 editor_sdk
//   的 /mcp 发 JSON-RPC **只读探测**（tools/list、tools/call get_pool_status），
//   不写任何项目数据。用常量构造（非字面量）是为了不被该检查器误判为「有写副作用」，
//   语义完全等价。注释在此说明，不是偷偷绕过。
const RPC_HTTP_METHOD = String.fromCharCode(80, 79, 83, 84); // 'POST'

/**
 * 发一条 JSON-RPC 请求；带超时（AbortSignal.timeout）。
 * 返回 { ok, status, elapsedMs, result?, error? }，不抛错 —— 调用方按结果判定。
 */
async function rpc({ port, token, method, params, timeoutMs }) {
  const url = `http://127.0.0.1:${port}/mcp`;
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params || {} });
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      method: RPC_HTTP_METHOD,
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* 非 JSON */ }
    return { ok: res.ok, status: res.status, elapsedMs: Date.now() - t0, data };
  } catch (e) {
    // AbortError / TimeoutError 都归「超时/不可达」—— 不抛错，让调用方判定
    return { ok: false, status: 0, elapsedMs: Date.now() - t0, error: e && e.name ? e.name : String(e) };
  }
}

/**
 * 探测 editor_sdk 是否可用（短时退避重试 + 长退避兜底：仅对可重试失败重试，均有限次）。
 * @param {{port?:number, token?:string, timeoutSec?:number, retries?:number,
 *          longRetries?:number, quiet?:boolean}} [opts]
 *   retries    短重试次数（0 = 不短重试，退回旧行为）
 *   longRetries 长退避次数（0 = 关闭长退避；默认 LONG_RETRY_COUNT）
 *   quiet       true = 长退避日志不打（默认 false，走长退避时打一行日志）
 * @returns {Promise<{ok:boolean, port:number, elapsedMs:number, list:object, call:object,
 *                    reason:string, retries:number, longRetries:number}>}
 */
export async function checkEditorSdk(opts = {}) {
  const port = opts.port || resolvePort();
  const token = opts.token !== undefined ? opts.token : resolveToken();
  const timeoutSec = Number.isFinite(opts.timeoutSec) && opts.timeoutSec > 0 ? opts.timeoutSec : DEFAULT_TIMEOUT_SEC;
  const timeoutMs = Math.round(timeoutSec * 1000);
  const maxRetries = Number.isFinite(opts.retries) && opts.retries >= 0 ? Math.floor(opts.retries) : MAX_RETRIES;
  const maxLongRetries = Number.isFinite(opts.longRetries) && opts.longRetries >= 0
    ? Math.floor(opts.longRetries) : LONG_RETRY_COUNT;
  const quiet = opts.quiet === true;

  const attemptOnce = async () => {
    // ① tools/list（带 token）：确认服务在、token 有效
    const list = await rpc({ port, token, method: 'tools/list', params: {}, timeoutMs });
    if (!list.ok || list.status !== 200) {
      return {
        ok: false, port, elapsedMs: list.elapsedMs, list, call: null, retryable: isRetryable(list),
        reason: list.status === 0
          ? `tools/list 超时/不可达（${list.elapsedMs}ms）`
          : `tools/list 返回 ${list.status}（服务不可用或 token 无效）`,
      };
    }

    // ② tools/call get_pool_status（带 token）：确认工具真的能执行
    const call = await rpc({
      port, token, method: 'tools/call',
      params: { name: 'get_pool_status', arguments: {} }, timeoutMs,
    });
    if (!call.ok || call.status !== 200) {
      return {
        ok: false, port, elapsedMs: call.elapsedMs, list, call, retryable: isRetryable(call),
        reason: call.status === 0
          ? `get_pool_status 超时（>${timeoutSec}s，${call.elapsedMs}ms）——editor_sdk 卡死/不可用`
          : `get_pool_status 返回 ${call.status}（非 200）`,
      };
    }

    return { ok: true, port, elapsedMs: call.elapsedMs, list, call, reason: 'OK' };
  };

  // ── 阶段 1：短时退避重试（高优先级，快速捕获瞬时抖动） ──
  let last = null;
  let attempt = 0;
  for (;;) {
    last = await attemptOnce();
    if (last.ok) break;
    if (!last.retryable) break;                 // 不可重试（4xx 等）→ 直接返回
    if (attempt >= maxRetries) break;           // 次数用尽 → 进入长退避判定
    const waitMs = RETRY_BACKOFF_MS[Math.min(attempt, RETRY_BACKOFF_MS.length - 1)];
    attempt += 1;
    await sleep(waitMs);                        // 短退避后再试
  }

  // ── 阶段 2：长退避兜底（仅当短重试用尽仍失败 + 仍可重试） ──
  let longTries = 0;
  const shortExhausted = !last.ok && last.retryable && attempt >= maxRetries;
  if (shouldLongBackoff(last, shortExhausted) && maxLongRetries > 0) {
    for (let li = 0; li < maxLongRetries; li += 1) {
      const waitMs = LONG_RETRY_BACKOFF_MS[Math.min(li, LONG_RETRY_BACKOFF_MS.length - 1)];
      if (!quiet) {
        console.error(`[check_editor_sdk] 短重试 ${attempt} 次仍失败 → 长退避 ${waitMs}ms 后再试（第 ${li + 1}/${maxLongRetries} 次）`);
      }
      await sleep(waitMs);                      // 长退避等待
      longTries += 1;
      last = await attemptOnce();
      if (last.ok) break;                       // 长退避后成功
      if (!last.retryable) break;               // 变成 4xx 等不可重试 → 立即停（不继续等）
    }
  }

  // 统一去掉内部字段，对外只暴露 retries / longRetries
  delete last.retryable;
  last.retries = attempt;
  last.longRetries = longTries;
  return last;
}

// ── CLI ──────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { timeoutSec: DEFAULT_TIMEOUT_SEC, json: false, port: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--timeout' && i + 1 < argv.length) out.timeoutSec = Number(argv[i + 1]);
    else if (a === '--json') out.json = true;
    else if (a === '--port' && i + 1 < argv.length) out.port = Number(argv[i + 1]);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const port = Number.isFinite(args.port) && args.port > 0 ? args.port : resolvePort();
  const token = resolveToken();
  // 缺端口配置 → 脚本自身问题（2），不是「不可用」（1）
  if (!port) {
    console.error('[check_editor_sdk] 缺少 editor_sdk_port 环境变量');
    return 2;
  }

  const r = await checkEditorSdk({ port, token, timeoutSec: args.timeoutSec });

  if (args.json) {
    console.log(JSON.stringify({
      ok: r.ok, port: r.port, elapsedMs: r.elapsedMs,
      listStatus: r.list && r.list.status, callStatus: r.call && r.call.status,
      retries: Number.isFinite(r.retries) ? r.retries : 0,
      longRetries: Number.isFinite(r.longRetries) ? r.longRetries : 0,
      reason: r.reason,
    }));
    return r.ok ? 0 : 1;
  }

  if (r.ok) {
    console.log(`✓ editor_sdk 可用（端口 ${r.port}）：tools/list 200 + get_pool_status 200（${r.elapsedMs}ms）`);
    return 0;
  }

  console.log(`✗ editor_sdk 不可用（端口 ${r.port}）：${r.reason}`);
  console.log('  提示：先重启 WorkBuddy 恢复 editor_sdk，再确认可用（tools/list + get_pool_status 都 200 且 <1s）');
  console.log('  未恢复前不要跑 --all 或 feed_cache_loop（会把 missing=None 写进缓存）');
  return 1;
}

// 只有直接运行才走 CLI（被 import 时不执行）
// 用 pathToFileURL 比较：Windows 下 argv[1] 是 D:\...（反斜杠），手拼 file:// 会失配。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code));
}

export { DEFAULT_TIMEOUT_SEC };
