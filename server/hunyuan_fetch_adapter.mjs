/**
 * server/hunyuan_fetch_adapter.mjs · T5 混元云 API 的真实 fetch 适配器（宿主侧）
 *
 * 依据 docs/任务卡_S3_宿主侧混元注入_20270102_v1.md（TC-S3-20270102-01）
 *      + docs/方案B骨架_凭据托管与费用计量_20270102_v1.md（「五、真实接线的下一步」）。
 *
 * ============ 本文件是什么 / 为什么不放 shared/ ============
 *   · shared/ 只读库铁律：不得 import 网络/文件模块、不得读 process.env
 *     （`check_script_sideeffects --shared` 必须判只读库模块）；
 *   · 真实联网调用只能发生在**宿主进程**（server/ 或 scripts/），所以本适配器放 server/；
 *   · 它只做「发请求 + 解析响应」，不读环境变量、不持有凭据（凭据由调用方传入 payload/meta）；
 *   · 契约对齐 shared/ai_item_generator_host.js 的 createMeteredHunyuanGenerator：
 *       callFn(payload, meta) => Promise<{ candidates, usage }>
 *     其中 payload = { model, context, credentials }、meta = { credentials }。
 *
 * ============ 混元 OpenAI 兼容端点 ============
 *   POST {endpoint}            （endpoint 由调用方传，不硬编码任何 URL）
 *   Authorization: Bearer {apiKey}
 *   Content-Type: application/json
 *   body: { model, messages:[...], stream:false }
 *   响应：choices[0].message.content 是一段 JSON 字符串（模型被要求在 ```json 代码块里输出），
 *         也可能是直接数组；两者都解析成 candidates[]。
 *   usage：prompt_tokens / completion_tokens（OpenAI 兼容）或 input_tokens / output_tokens。
 *
 * ============ 错误（fail-closed：non-2xx / 超时 / 非法 JSON / 非数组 都抛） ============
 *   HUNYUAN_FETCH_ERRORS：NOT_CONFIGURED / BAD_CREDENTIALS / HTTP_ERROR / TIMEOUT
 *   / BAD_JSON / BAD_RESULT / ABORTED
 *   抛出的 Error.code 可直接被上层识别；超时用调用方传入的 timeoutMs（缺省 30000）。
 *
 * ============ 边界（不做的事） ============
 *   · 不读 process.env（凭据与 endpoint 只来自入参）；
 *   · 不写库、不写审计、不落盘（纯函数 + fetch）；
 *   · 不 import 任何第三方 SDK（只用 Node 18+ 全局 fetch / AbortController）；
 *   · 不自定 amount / source（K6 / P4 由引擎强制）。
 */

const ERR = Object.freeze({
  NOT_CONFIGURED: 'HUNYUAN_FETCH_NOT_CONFIGURED',
  BAD_CREDENTIALS: 'HUNYUAN_FETCH_BAD_CREDENTIALS',
  HTTP_ERROR: 'HUNYUAN_FETCH_HTTP_ERROR',
  TIMEOUT: 'HUNYUAN_FETCH_TIMEOUT',
  BAD_JSON: 'HUNYUAN_FETCH_BAD_JSON',
  BAD_RESULT: 'HUNYUAN_FETCH_BAD_RESULT',
  ABORTED: 'HUNYUAN_FETCH_ABORTED',
});

export const HUNYUAN_FETCH_ERRORS = ERR;

/** 默认超时（毫秒）—— 30s，与混元对话接口常见耗时匹配 */
export const DEFAULT_FETCH_TIMEOUT_MS = 30000;

/** 默认系统提示词：要求模型只输出 JSON 数组（条目级候选） */
export const DEFAULT_SYSTEM_PROMPT = [
  '你是装修工程预算员。根据用户给出的条目上下文，给出 1-3 条候选清单项。',
  '只输出一个 JSON 数组，不要输出任何解释文字或 Markdown 代码块标记。',
  '每个元素形如 {"listKey":"material|labor|machine","name":"","spec":"","unit":"","quantity":0,"unitPrice":0,"remark":""}。',
].join(' ');

function makeError(code, message) {
  const e = new Error(code + (message ? `: ${message}` : ''));
  e.code = code;
  return e;
}

/**
 * 鉴权方案（Q3 定稿，2027-01-02）：**只用 Bearer apiKey**（混元 OpenAI 兼容端点）。
 *   · HUNYUAN_AUTH_SCHEME = 'BEARER_API_KEY'；secretId/secretKey 的 TC3-HMAC-SHA256 签名端点
 *     是另一种鉴权（v1/hunyuan 老式 API），**不适用**本适配器（本适配器打 OpenAI 兼容 /v1/chat/completions）。
 *   · readHunyuanCredentials 仍会把 secretId/secretKey 读出来（只读备份，便于日后加签名版），
 *     但本适配器**只用 apiKey**；凭据里只有 secretId+secretKey 而没有 apiKey 时 → BAD_CREDENTIALS（fail-closed）。
 *   · 4 个 env 名统一加前缀 HUNYUAN_: HUNYUAN_ENDPOINT / HUNYUAN_API_KEY / HUNYUAN_SECRET_ID / HUNYUAN_SECRET_KEY。
 */
export const HUNYUAN_AUTH_SCHEME = 'BEARER_API_KEY';

/** 只取凭据里的 apiKey（本适配器只用 Bearer 一种鉴权；secretId/secretKey 留给后续签名实现） */
function pickApiKey(credentials) {
  if (!credentials || typeof credentials !== 'object') return '';
  const k = credentials.apiKey;
  return typeof k === 'string' ? k.trim() : '';
}

/** 从响应体里取 content（choices[0].message.content） */
function pickContent(json) {
  const c = json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
  if (typeof c === 'string') return c;
  // 兼容：有些网关直接把内容放在 output.text / content
  if (json && typeof json.content === 'string') return json.content;
  return null;
}

/** 从 content 里剥出 JSON：优先整段 parse，失败则找 ```json 代码块，再找第一个 [ 或 { */
export function extractJsonFromContent(content) {
  const raw = String(content == null ? '' : content).trim();
  if (!raw) throw makeError(ERR.BAD_JSON, 'empty content');
  try { return JSON.parse(raw); } catch { /* 落到下面的剥壳 */ }
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    try { return JSON.parse(fenced[1].trim()); } catch { /* 继续 */ }
  }
  const start = raw.search(/[\[{]/);
  if (start >= 0) {
    const end = Math.max(raw.lastIndexOf(']'), raw.lastIndexOf('}'));
    if (end > start) {
      try { return JSON.parse(raw.slice(start, end + 1)); } catch { /* 继续 */ }
    }
  }
  throw makeError(ERR.BAD_JSON, 'content is not JSON');
}

/** 归一化 usage：兼容 OpenAI 兼容字段与 input/output 字段 */
export function normalizeUsage(usage) {
  const u = usage && typeof usage === 'object' ? usage : {};
  const input = Number(u.prompt_tokens ?? u.input_tokens ?? u.input ?? 0);
  const output = Number(u.completion_tokens ?? u.output_tokens ?? u.output ?? 0);
  return {
    input: Number.isFinite(input) ? Math.max(0, Math.floor(input)) : 0,
    output: Number.isFinite(output) ? Math.max(0, Math.floor(output)) : 0,
  };
}

/** 校验候选形状：必须是数组；元素为非空对象（允许缺字段，引擎会再校验） */
export function normalizeCandidates(parsed) {
  let arr = parsed;
  if (arr && !Array.isArray(arr) && Array.isArray(arr.candidates)) arr = arr.candidates;
  if (!Array.isArray(arr)) throw makeError(ERR.BAD_RESULT, 'candidates is not an array');
  return arr.filter((x) => x && typeof x === 'object' && !Array.isArray(x));
}

/**
 * 创建真实 fetch 适配器（callFn）。
 *
 * @param {object} [opts]
 * @param {string} [opts.endpoint]       混元 OpenAI 兼容端点（由调用方传；不硬编码）
 * @param {Function} [opts.fetchFn]      可注入 fetch（缺省 globalThis.fetch；测试用 mock）
 * @param {number} [opts.timeoutMs]      超时毫秒（缺省 30000）
 * @param {string} [opts.systemPrompt]   系统提示词（缺省 DEFAULT_SYSTEM_PROMPT）
 * @param {string} [opts.model]          模型名（缺省由 payload.model 给）
 * @returns {(payload:object, meta?:object) => Promise<{candidates:object[], usage:{input:number,output:number}}>}
 */
export function createHunyuanFetchCallFn(opts = {}) {
  const o = opts || {};
  const endpoint = typeof o.endpoint === 'string' ? o.endpoint.trim() : '';
  // 适配器默认用 globalThis.fetch 是刻意的（这是宿主侧文件，不是 shared/ 只读库）；
  // 但测试/脚本可显式传 fetchFn 覆盖（传 null 也不回落，便于验证 NOT_CONFIGURED）。
  const fetchFn = o.fetchFn === undefined
    ? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null)
    : (typeof o.fetchFn === 'function' ? o.fetchFn : null);
  const timeoutMs = Number.isFinite(Number(o.timeoutMs)) && Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : DEFAULT_FETCH_TIMEOUT_MS;
  const systemPrompt = typeof o.systemPrompt === 'string' && o.systemPrompt ? o.systemPrompt : DEFAULT_SYSTEM_PROMPT;

  return async function hunyuanFetchCallFn(payload = {}, meta = {}) {
    const p = payload || {};
    const m = meta || {};
    const cred = p.credentials || m.credentials || {};
    const apiKey = pickApiKey(cred);
    const url = endpoint || (typeof cred.endpoint === 'string' ? cred.endpoint.trim() : '');

    // 1) 配置缺失 → fail-closed（不发起任何网络请求）
    if (!apiKey) throw makeError(ERR.BAD_CREDENTIALS, 'missing apiKey（Bearer 鉴权需 HUNYUAN_API_KEY）');
    if (!url) throw makeError(ERR.NOT_CONFIGURED, 'missing endpoint');
    if (typeof fetchFn !== 'function') throw makeError(ERR.NOT_CONFIGURED, 'fetch unavailable');

    // 2) 组装请求体（OpenAI 兼容 chat/completions 形状）
    // 模型名优先级：payload.model > cred.model（来自 HUNYUAN_MODEL）> opts.model > 缺省 hunyuan-turbo
    // —— TokenHub 的模型标识与老平台不同（如 hy4/hy3/hy4-flash），由 HUNYUAN_MODEL 指定
    const model = (typeof p.model === 'string' && p.model)
      || (typeof cred.model === 'string' && cred.model)
      || o.model
      || 'hunyuan-turbo';
    const body = {
      model,
      stream: false,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: JSON.stringify(p.context == null ? {} : p.context) },
      ],
    };

    // 3) 发请求 + 超时
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    // 超时用「计时器直接 reject」兜底：不仅依赖 fetch 对 signal 的反应（mock/网关可能不回 abort）
    let timer = null;
    let timedOut = false;
    const timeoutPromise = ctrl
      ? new Promise((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            try { ctrl.abort(); } catch { /* ignore */ }
            reject(makeError(ERR.TIMEOUT, `timeout after ${timeoutMs}ms`));
          }, timeoutMs);
        })
      : null;
    let resp;
    try {
      const req = fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      resp = await (timeoutPromise ? Promise.race([req, timeoutPromise]) : req);
    } catch (e) {
      if (timedOut || (e && e.code === ERR.TIMEOUT)) throw makeError(ERR.TIMEOUT, `timeout after ${timeoutMs}ms`);
      const name = e && e.name;
      if (name === 'AbortError' || name === 'TimeoutError') throw makeError(ERR.TIMEOUT, `timeout after ${timeoutMs}ms`);
      throw makeError(ERR.ABORTED, (e && e.message) || 'fetch failed');
    } finally {
      if (timer) clearTimeout(timer);
    }

    // 4) HTTP 状态
    const status = Number(resp && resp.status);
    if (!resp || !resp.ok || status < 200 || status >= 300) {
      let detail = '';
      try { detail = await resp.text(); } catch { /* ignore */ }
      throw makeError(ERR.HTTP_ERROR, `HTTP ${status}${detail ? ' ' + String(detail).slice(0, 200) : ''}`);
    }

    // 5) 解析 JSON
    let json;
    try { json = await resp.json(); } catch (e) { throw makeError(ERR.BAD_JSON, (e && e.message) || 'invalid response json'); }

    // 6) 取 content → JSON → candidates[]
    const content = pickContent(json);
    if (content == null) throw makeError(ERR.BAD_RESULT, 'no choices[0].message.content');
    const parsed = extractJsonFromContent(content);
    const candidates = normalizeCandidates(parsed);
    const usage = normalizeUsage(json && json.usage);
    return { candidates, usage };
  };
}

/**
 * 便捷：读取调用方传入的 env 对象（**不读 process.env**）并返回适配器所需的配置片段。
 * 本函数不读环境变量；调用方传什么就读什么。
 */
export function pickAdapterConfig(env, names) {
  const e = env && typeof env === 'object' ? env : {};
  const n = names || { apiKey: 'HUNYUAN_API_KEY', endpoint: 'HUNYUAN_ENDPOINT' };
  return {
    apiKey: typeof e[n.apiKey] === 'string' ? e[n.apiKey].trim() : '',
    endpoint: typeof e[n.endpoint] === 'string' ? e[n.endpoint].trim() : '',
  };
}

export default {
  HUNYUAN_FETCH_ERRORS,
  HUNYUAN_AUTH_SCHEME,
  DEFAULT_FETCH_TIMEOUT_MS,
  DEFAULT_SYSTEM_PROMPT,
  createHunyuanFetchCallFn,
  createHunyuanGeneratorFromEnv,
  extractJsonFromContent,
  normalizeUsage,
  normalizeCandidates,
  pickAdapterConfig,
};

/**
 * 从宿主传入的 env 对象组装「凭据 + fetch 适配器 + 计量」→ 可注入生成器。
 * 本函数不读 process.env：env 是参数（server/index.js 传 process.env）。
 *
 * @param {object} opts
 * @param {object} [opts.env]        宿主进程 env（由调用方传）
 * @param {Function} [opts.fetchFn]  fetch 实现（缺省 globalThis.fetch）
 * @param {object} [opts.meter]      createCostMeter() 实例（不传则新建）
 * @param {string|Function} [opts.monthKey] YYYY-MM（缺省按当前月滚动）
 * @param {string} [opts.model]
 * @param {number} [opts.timeoutMs]
 * @param {Function} [opts.onCall]
 * @returns {(maskedContext:object) => Promise<object[]>}
 */
export async function createHunyuanGeneratorFromEnv(opts = {}) {
  const o = opts || {};
  const host = await import('../shared/ai_item_generator_host.js');
  const { env = {}, fetchFn, meter, onCall, monthKey, model, timeoutMs } = o;
  const names = o.names || host.HUNYUAN_ENV_NAMES;
  const pick = (k) => (typeof env[names[k]] === 'string' ? env[names[k]].trim() : '');
  const credentials = { apiKey: pick('apiKey'), secretId: pick('secretId'), secretKey: pick('secretKey') };
  const endpoint = pick('endpoint') || (typeof o.endpoint === 'string' ? o.endpoint : '');
  const callFn = createHunyuanFetchCallFn({ endpoint, fetchFn, timeoutMs, model });
  return host.createMeteredHunyuanGenerator({
    credentials,
    callFn,
    meter: meter || host.createCostMeter(),
    onCall,
    monthKey: typeof monthKey === 'function' ? monthKey : (monthKey || (() => new Date().toISOString().slice(0, 7))),
    model,
  });
}
