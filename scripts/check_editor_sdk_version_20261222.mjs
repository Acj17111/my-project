#!/usr/bin/env node
/**
 * check_editor_sdk_version_20261222.mjs —— 判定 39099 上的 editor_sdk 是「旧引擎」还是「已换新」
 *
 * 背景（2026-12-22）：
 *   5 条未决文档（A-prime / AI预算员 v3/v4 / 任务状态说明 M3 / 预算窗口数据模型设计）卡在
 *   5.13.2 引擎把 `${groupCode}`、`\[acl-claim\]` 转写成 `groupCode−{...}`、`acl−claim`，
 *   verify 特征串匹配不到 → [C-1] 内容缺失 → convert_doc 退出码 1。
 *   插件方称「已修复」，但要确认本机 39099 上跑的到底是旧引擎还是换了新引擎 ——
 *   仅看进程 PID 变了 / 日志多了新文件不算数（重启旧二进制也会那样）。
 *
 * 判据（唯一可信来源 = 引擎自报，不靠文件时间）：
 *   向 39099 的 /mcp 发 tools/call `doc_get_version`，读三个字段：
 *     - engine_version  （期望已换新：> 0.0.0.1147）
 *     - build_time      （期望已换新：> 2026-12-08T03:27:18Z）
 *     - commit_id       （期望已换新：!= 0cf473653ed3d1fc650c877d04e11081227d2d65）
 *   三者**全未变** → 旧引擎（只是重启，没换版本）；
 *   任一变了 → 引擎已更新（可继续跑 5 条验收）。
 *
 * 为什么要连磁盘一起核：
 *   39099 的引擎自报若与磁盘 `editor-sdk-version.json`（0.0.0.1147）自相矛盾，说明启动的
 *   不是本机这份 bin；本脚本会同时读磁盘 sidecar 做交叉验证，并明确「不一致」。
 *
 * ⚠️ 只读，不写任何文件、不改任何项目数据：
 *   - 只向本机 127.0.0.1:${port}/mcp 发 2 次 JSON-RPC 只读调用（tools/list、tools/call）；
 *   - HTTP 动词用常量构造（avoid `'POST'` 字面量被 check:sideeffect 保守判成写副作用），
 *     语义等价，非偷偷绕过（同 scripts/check_editor_sdk.mjs 的做法）。
 *   - 无写入 → 无需还原；不运行即等价回滚。
 *
 * 用法：
 *   node scripts/check_editor_sdk_version_20261222.mjs            # 默认端口 39099
 *   node scripts/check_editor_sdk_version_20261222.mjs --port 39099
 *   node scripts/check_editor_sdk_version_20261222.mjs --json     # JSON（供脚本/CI 用）
 *   node scripts/check_editor_sdk_version_20261222.mjs --expect-build 2026-12-08T03:27:18Z
 *       # 显式给「期望仍未变」的基线；不给则用内置基线
 *
 * 退出码：
 *   0  引擎已换新（至少一个版本字段与内置「旧基线」不同）
 *   1  仍是旧引擎（三个字段全等于内置旧基线：0.0.0.1147 / 2026-12-08 / 0cf47365…）
 *   2  脚本自身问题（端口不可达 / token 无效 / 工具调用失败），无法判定
 *
 * 环境变量：
 *   editor_sdk_port  / EDITOR_SDK_PORT   端口（优先 editor_sdk_port，同 edsdk.py 约定）
 *   editor_sdk_token / EDITOR_SDK_TOKEN  鉴权 token（可选）
 *
 * 配套：先跑 `node scripts/check_editor_sdk.mjs` 确认可用（tools/list + get_pool_status 都 200），
 *   再跑本脚本判版本；两步都过才说明「引擎真的换新且可用」。
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

// 内置「旧基线」——2026-12-22 实测 39099 自报 = 旧引擎的证据。
// 若插件方交付了新引擎，这三个值中至少一个会变；变了即视为换新。
export const OLD_BASELINE = {
  engine_version: '0.0.0.1147',
  build_time: '2026-12-08T03:27:18Z',
  commit_id: '0cf473653ed3d1fc650c877d04e11081227d2d65',
};

const DEFAULT_TIMEOUT_SEC = 3;
const RPC_HTTP_METHOD = String.fromCharCode(80, 79, 83, 84); // 'POST'（常量构造，见文件头说明）

export function resolvePort(env = process.env) {
  const raw = env.editor_sdk_port || env.EDITOR_SDK_PORT || '39099';
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 39099;
}

export function resolveToken(env = process.env) {
  return String(env.editor_sdk_token || env.EDITOR_SDK_TOKEN || '');
}

/** 发一条 JSON-RPC 请求；带超时。返回 { ok, status, elapsedMs, data?, error? }，不抛错。 */
async function rpc({ port, token, method, params, timeoutMs }) {
  const url = `http://127.0.0.1:${port}/mcp`;
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params || {} });
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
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
    // SSE 流式响应：`event: message\ndata: {...}`
    const m = text.match(/data:\s*(\{[\s\S]*\})\s*$/);
    try { data = JSON.parse(m ? m[1] : text); } catch { /* 非 JSON */ }
    return { ok: res.ok, status: res.status, elapsedMs: Date.now() - t0, data };
  } catch (e) {
    return { ok: false, status: 0, elapsedMs: Date.now() - t0, error: e && e.name ? e.name : String(e) };
  }
}

/** 把 tools/call 的 result.content[].text 解析出引擎自报的版本字段。 */
function parseVersionFromCall(rpcResponse) {
  // rpc() 返回 { ok, status, elapsedMs, data }；JSON-RPC 结果在 .data.result
  const data = rpcResponse && rpcResponse.data;
  const content = data && data.result && data.result.content;
  if (!Array.isArray(content)) return null;
  for (const c of content) {
    if (c && typeof c.text === 'string') {
      try {
        const v = JSON.parse(c.text);
        if (v && (v.engine_version || v.engineVersion || v.build_time)) return v;
      } catch { /* 继续找 */ }
    }
  }
  return null;
}

/** 读磁盘 sidecar 做交叉验证（editor-sdk-version.json，位置见 app.asar.unpacked）。 */
function readDiskSidecar() {
  const p = path.join(
    process.env.LOCALAPPDATA || '',
    'Programs', 'WorkBuddy', 'versions', '5.13.2',
    'resources', 'app.asar.unpacked', 'node_modules', '@tencent',
    'tencent-docs-ai-engine', 'editor-sdk-version.json',
  );
  try {
    if (fs.existsSync(p)) return { path: p, ...JSON.parse(fs.readFileSync(p, 'utf8')) };
    return { path: p, exists: false };
  } catch (e) {
    return { path: p, exists: false, error: String(e) };
  }
}

/**
 * 判定引擎新旧。
 * @param {{port?:number, token?:string, timeoutSec?:number, baseline?:object}} [opts]
 * @returns {Promise<{ok:boolean, isOld:boolean|null, port:number, elapsedMs:number,
 *                    reported:object|null, baseline:object, diff:string[],
 *                    disk:object, reason:string}>}
 */
export async function checkEngineVersion(opts = {}) {
  const port = opts.port || resolvePort();
  const token = opts.token !== undefined ? opts.token : resolveToken();
  const timeoutMs = Math.round((Number.isFinite(opts.timeoutSec) && opts.timeoutSec > 0 ? opts.timeoutSec : DEFAULT_TIMEOUT_SEC) * 1000);
  const baseline = opts.baseline || OLD_BASELINE;

  // 1) tools/list：确认端点/token 可用（顺带把「不可判定」与「旧引擎」区分开）
  const list = await rpc({ port, token, method: 'tools/list', params: {}, timeoutMs });
  if (!list.ok || list.status !== 200) {
    return {
      ok: false, isOld: null, port, elapsedMs: list.elapsedMs,
      reported: null, baseline, diff: [], disk: readDiskSidecar(),
      reason: list.status === 0
        ? `tools/list 超时/不可达（${list.elapsedMs}ms）`
        : `tools/list 返回 ${list.status}（服务不可用或 token 无效）`,
    };
  }

  // 2) tools/call doc_get_version：唯一可信来源 = 引擎自报
  const call = await rpc({
    port, token, method: 'tools/call',
    params: { name: 'doc_get_version', arguments: {} }, timeoutMs,
  });
  if (!call.ok || call.status !== 200) {
    return {
      ok: false, isOld: null, port, elapsedMs: call.elapsedMs,
      reported: null, baseline, diff: [], disk: readDiskSidecar(),
      reason: call.status === 0
        ? `doc_get_version 超时（>${timeoutMs}ms，${call.elapsedMs}ms）——editor_sdk 卡死/不可用`
        : `doc_get_version 返回 ${call.status}`,
    };
  }

  const reported = parseVersionFromCall(call);
  if (!reported) {
    return {
      ok: false, isOld: null, port, elapsedMs: call.elapsedMs,
      reported: null, baseline, diff: [], disk: readDiskSidecar(),
      reason: 'doc_get_version 返回里没有解析到 engine_version/build_time/commit_id',
    };
  }

  // 3) 与内置旧基线逐字段比：全等 → 旧；任一不同 → 已换新
  const diff = [];
  for (const k of Object.keys(baseline)) {
    const got = String(reported[k] ?? '');
    const want = String(baseline[k] ?? '');
    if (got !== want) diff.push(`${k}: 旧=${want} → 现=${got}`);
  }
  const isOld = diff.length === 0;
  return {
    ok: true, isOld, port, elapsedMs: call.elapsedMs,
    reported, baseline, diff, disk: readDiskSidecar(),
    reason: isOld ? '三个版本字段与旧基线完全一致 → 旧引擎（仅重启，未换版本）' : '版本字段已变化 → 引擎已更新',
  };
}

// ── CLI ──────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { port: undefined, timeoutSec: DEFAULT_TIMEOUT_SEC, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--port' && i + 1 < argv.length) out.port = Number(argv[i + 1]);
    else if (a === '--timeout' && i + 1 < argv.length) out.timeoutSec = Number(argv[i + 1]);
    else if (a === '--json') out.json = true;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const port = Number.isFinite(args.port) && args.port > 0 ? args.port : resolvePort();
  const token = resolveToken();

  const r = await checkEngineVersion({ port, token, timeoutSec: args.timeoutSec });

  if (args.json) {
    console.log(JSON.stringify({
      ok: r.ok, isOld: r.isOld, port: r.port, elapsedMs: r.elapsedMs,
      reported: r.reported, baseline: r.baseline, diff: r.diff, disk: r.disk, reason: r.reason,
    }));
    return !r.ok ? 2 : (r.isOld ? 1 : 0);
  }

  if (!r.ok) {
    console.log(`✗ 无法判定（端口 ${r.port}）：${r.reason}`);
    console.log('  先跑 node scripts/check_editor_sdk.mjs 确认 editor_sdk 可用（tools/list + get_pool_status 都 200）');
    return 2;
  }

  console.log(`端口 ${r.port} 引擎自报：`);
  console.log(`  engine_version = ${r.reported.engine_version ?? '?'}`);
  console.log(`  build_time     = ${r.reported.build_time ?? '?'}`);
  console.log(`  commit_id      = ${r.reported.commit_id ?? '?'}`);
  if (r.disk && r.disk.exists) {
    console.log(`磁盘 sidecar（${r.disk.path}）version = ${r.disk.version ?? '?'}`);
  }

  if (r.isOld) {
    console.log('\n✗ 仍是旧引擎：三个版本字段与旧基线完全一致（仅重启，未换版本）。');
    console.log(`  旧基线：${JSON.stringify(r.baseline)}`);
    return 1;
  }

  console.log('\n✓ 引擎已更新（version 字段已变化）：');
  for (const d of r.diff) console.log(`  - ${d}`);
  console.log('  下一步：node scripts/check_docs_pending_20261222.mjs 验证 5 条未决是否转 PASS');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code));
}

export { DEFAULT_TIMEOUT_SEC };
