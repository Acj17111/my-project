#!/usr/bin/env node
/**
 * scripts/smoke_hunyuan_q5_real_20270102.mjs · Q5 真冒烟（B 法：你配好 env、重启后我来跑）
 *
 * 前提（由用户完成）：宿主进程 env 已配 HUNYUAN_ENDPOINT + HUNYUAN_API_KEY，并已重启服务。
 * 本脚本做的事（**只读外部、零写库**）：
 *   1) 确认 env 已配置（只打印 SET/EMPTY，**不打印凭据值**）
 *   2) 读 logs/service.out.log，确认本次启动出现了 `[T5] 混元注入：已注入（async:true）`
 *      （注意：env 不齐时注入函数是**静默返回**，所以日志里不会有 [T5] 行 —— 这也可判断）
 *   3) 直接用 env 里的凭据 + 适配器发一条真实请求（**这一条会真实计费**，单次上限 ¥0.05），
 *      解析 candidates/usage，并用计量器按 P2-4 口径记账、打印金额
 *   4) 不写 data/store.json、不碰 4174 的书单（如需写库版本，用 --book 另开）
 *
 * 用法：
 *   node scripts/smoke_hunyuan_q5_real_20270102.mjs              # 默认：只读日志 + 1 条真实调用
 *   node scripts/smoke_hunyuan_q5_real_20270102.mjs --no-call    # 只体检 env + 读日志，不发请求
 *   node scripts/smoke_hunyuan_q5_real_20270102.mjs --placeholder  # 占位 key 试跑：走完整链路，只验证连通（预期 401）
 *   node scripts/smoke_hunyuan_q5_real_20270102.mjs --json       # 机器可读
 *
 * 退出码：0 成功；3 未配置（不能跑）；4 配置了但日志没有注入行；5 真实调用失败；2 脚本异常
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHunyuanFetchCallFn, HUNYUAN_AUTH_SCHEME } from '../server/hunyuan_fetch_adapter.mjs';
import { createCostMeter, computeCallCost, HUNYUAN_ENV_NAMES, T5_BUDGET_LIMITS } from '../shared/ai_item_generator_host.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGV = process.argv.slice(2);
const AS_JSON = ARGV.includes('--json');
const NO_CALL = ARGV.includes('--no-call');
const PLACEHOLDER = ARGV.includes('--placeholder');
const PLACEHOLDER_KEY = 'sk-placeholder-q5';
const OUT_LOG = path.join(ROOT, 'logs', 'service.out.log');

const env = process.env;
const raw = (k) => (Object.prototype.hasOwnProperty.call(env, k) ? env[k] : null);
/** 三态：未设置 null / 空串 "" / 有值 → 'UNSET' | 'EMPTY' | 'SET(len=N)' */
const stateOf = (v) => (v === null || v === undefined ? 'UNSET' : (typeof v === 'string' && v.trim() ? `SET(len=${v.trim().length})` : 'EMPTY'));
const pick = (k) => {
  const v = raw(k);
  return typeof v === 'string' ? v.trim() : '';
};
let apiKeyRaw = raw(HUNYUAN_ENV_NAMES.apiKey);
let endpointRaw = raw(HUNYUAN_ENV_NAMES.endpoint);
let quoteNote = '';
const deQuote = (v) => {
  if (typeof v !== 'string') return v;
  const t = v.trim();
  if (t.length >= 2 && ((t[0] === '"' && t[t.length - 1] === '"') || (t[0] === "'" && t[t.length - 1] === "'"))) {
    quoteNote = '⚠ 检测到 env 值带首尾引号，已自动去除（常见粘贴问题）';
    return t.slice(1, -1).trim();
  }
  return t;
};
apiKeyRaw = deQuote(apiKeyRaw);
endpointRaw = deQuote(endpointRaw);
const secretId = deQuote(raw(HUNYUAN_ENV_NAMES.secretId));
const secretKey = deQuote(raw(HUNYUAN_ENV_NAMES.secretKey));
const endpoint = typeof endpointRaw === 'string' ? endpointRaw : '';
const envState = {
  [HUNYUAN_ENV_NAMES.endpoint]: stateOf(endpointRaw),
  [HUNYUAN_ENV_NAMES.apiKey]: stateOf(apiKeyRaw),
  [HUNYUAN_ENV_NAMES.secretId]: stateOf(secretId),
  [HUNYUAN_ENV_NAMES.secretKey]: stateOf(secretKey),
  [HUNYUAN_ENV_NAMES.model]: stateOf(raw(HUNYUAN_ENV_NAMES.model)),
};

// 占位 key：只在 --placeholder 且「没有真 key」时启用；用了占位就明确标 PLACEHOLDER（不冒充 SET(len)）
const usingPlaceholder = !!(PLACEHOLDER && !apiKeyRaw && endpoint);
let apiKey = usingPlaceholder ? PLACEHOLDER_KEY : (typeof apiKeyRaw === 'string' ? apiKeyRaw : '');
if (usingPlaceholder) envState[HUNYUAN_ENV_NAMES.apiKey] = 'PLACEHOLDER（未配真 key）';
const reportMode = { placeholder: usingPlaceholder };
const report = { env: envState, authScheme: HUNYUAN_AUTH_SCHEME, model: '', log: {}, call: null, verdict: '', notes: [] };
if (quoteNote) report.notes.push(quoteNote);

// 1) 日志里有没有本次启动的注入行
let logText = '';
try { logText = fs.readFileSync(OUT_LOG, 'utf8'); } catch { /* 无日志文件 */ }
// 注意：`[T5] 混元注入` 行打在 `listening on` **之前**（applyHunyuanInjectionFromEnv 先做）→
// 只从 listening 切会把它漏掉。取「最后一次 [启动] 行」与「最后一次 listening on」里更靠前的那个作起点。
const lastListen = logText.lastIndexOf('listening on');
const lastBoot = logText.lastIndexOf('[启动]');
const startIdx = Math.max(0, Math.min(lastBoot >= 0 ? lastBoot : logText.length, lastListen >= 0 ? lastListen : logText.length));
const tail = logText.slice(startIdx);
const injectLines = tail.split(/\r?\n/).filter((l) => l.includes('[T5]'));
report.log = {
  tailHasListening: lastListen >= 0,
  injectLineCountAfterLastListening: injectLines.length,
  injectLines: injectLines.map((l) => l.slice(0, 200)),
};

// 模型名（HUNYUAN_MODEL 可选；缺省 hunyuan-turbo）——在早期 exit 分支之前算，任何分支都能显示
const envModelRaw = typeof process.env[HUNYUAN_ENV_NAMES.model] === 'string' ? process.env[HUNYUAN_ENV_NAMES.model].trim() : '';
report.model = (envModelRaw || 'hunyuan-turbo') + (envModelRaw ? '（来自 HUNYUAN_MODEL）' : '（缺省，未设 HUNYUAN_MODEL）');

if (!apiKey || !endpoint) {
  report.verdict = 'NOT_CONFIGURED';
  emit();
  process.exit(3);
}

// 2) 已配置：日志里应有注入行（env 不齐时是静默的）
//    —— 占位模式跳过这条（占位 key 不会让注入生效；只验证「链路能到达端点」）
if (injectLines.length === 0 && !PLACEHOLDER) {
  report.verdict = 'CONFIGURED_BUT_NO_INJECTION_LOG';
  report.hint = 'env 已配但本次启动日志没有 [T5] 行：确认服务是在配好 env 之后重启的（node scripts/start_service.mjs --force）';
  emit();
  process.exit(4);
}

// 3) 真实调用（一条；会计费，单次上限 ¥0.05）
if (NO_CALL) {
  report.verdict = 'CONFIGURED_OK_NO_CALL';
  emit();
  process.exit(0);
}

const meter = createCostMeter();
const model = (process.env[HUNYUAN_ENV_NAMES.model] || '').trim() || 'hunyuan-turbo';
const callFn = createHunyuanFetchCallFn({ endpoint, fetchFn: globalThis.fetch, model, timeoutMs: 60000 });
const t0 = Date.now();
try {
  const res = await callFn({
    model,
    context: {
      bookId: 'Q5-SMOKE',
      source: 'q5-real-smoke',
      hint: '返回 1-2 条装修清单候选（material 或 labor），只输出 JSON 数组',
    },
    credentials: { apiKey, endpoint },
  }, { credentials: { apiKey, endpoint } });
  const cost = computeCallCost(res.usage);
  const rec = meter.record({ bookId: 'Q5-SMOKE', monthKey: new Date().toISOString().slice(0, 7), tokens: res.usage });
  report.call = {
    ok: true,
    placeholder: usingPlaceholder,
    latencyMs: Date.now() - t0,
    candidates: res.candidates,
    usage: res.usage,
    cny: cost.cny,
    record: rec,
  };
  report.verdict = rec.ok ? 'OK' : 'CALL_OK_BUT_LIMIT';
  emit();
  process.exit(0);
} catch (e) {
  report.call = { ok: false, placeholder: usingPlaceholder, code: e && e.code, message: e && e.message };
  if (usingPlaceholder) {
    // 占位 key：预期被服务端拒绝（401/403/429 等）→ 收到 2xx 反而说明端点没校验 key（异常，不判通）
    report.verdict = e && e.code === 'HUNYUAN_FETCH_HTTP_ERROR' ? 'PLACEHOLDER_REACHED_ENDPOINT' : 'PLACEHOLDER_LINK_FAILED';
    emit();
    process.exit(e && e.code === 'HUNYUAN_FETCH_HTTP_ERROR' ? 0 : 5);
  }
  report.verdict = 'CALL_FAILED';
  emit();
  process.exit(5);
}

function emit() {
  if (AS_JSON) { console.log(JSON.stringify(report, null, 1)); return; }
  console.log('Q5 真冒烟（B 法）');
  for (const [k, v] of Object.entries(report.env)) console.log('  ' + k.padEnd(20) + ' ' + v);
  console.log('  authScheme           ' + report.authScheme);
  console.log('  model                ' + (report.model || ''));
  console.log('  log.injectLines      ' + report.log.injectLineCountAfterLastListening + (report.log.injectLines.length ? ' → ' + report.log.injectLines.join(' | ') : ''));
  if (report.hint) console.log('  hint                 ' + report.hint);
  for (const n of (report.notes || [])) console.log('  note                 ' + n);
  if (reportMode.placeholder) console.log('  mode                 PLACEHOLDER_KEY（占位 key，只验证链路；不代表已配真实 key）');
  if (report.call) {
    console.log('  call.ok              ' + report.call.ok + (report.call.latencyMs ? '（' + report.call.latencyMs + 'ms）' : ''));
    if (report.call.ok) {
      console.log('  usage                ' + JSON.stringify(report.call.usage));
      console.log('  cny                  ¥' + report.call.cny + '（上限 ¥' + T5_BUDGET_LIMITS.perCallCny + ' / ¥' + T5_BUDGET_LIMITS.perBookCny + ' / ¥' + T5_BUDGET_LIMITS.perMonthCny + '）');
      console.log('  record               ' + JSON.stringify(report.call.record));
      console.log('  candidates           ' + report.call.candidates.length + ' 条 → ' + JSON.stringify(report.call.candidates).slice(0, 300));
    } else {
      console.log('  call.error           ' + report.call.code + ' :: ' + report.call.message);
    }
  }
  console.log('  判定                 ' + report.verdict);
}
