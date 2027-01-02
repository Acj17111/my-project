/**
 * T5 条目级 AI 生成 —— **宿主侧受控注入**（生成器工厂 · 方案 A：代码 + 测试）
 *
 * 依据 docs/任务卡_S3_宿主侧混元注入_20270102_v1.md（TC-S3-20270102-01）。
 * 前置：docs/T5_B分支_进度状态与剩余待办_20261230_v1.md（G0=true、G1=true → 可启动 S3）。
 *
 * 【本模块是什么 / 为什么单独一个文件】
 *   ① T5 的契约（`shared/ai_item_generator.js`）规定：生成器由**宿主进程**经
 *      `engine.setAiItemGenerator(fn, { async:true })` 注入，凭据在生成器闭包内，
 *      引擎与适配层**不读环境变量**。
 *   ② 本模块就是「那把注入器」的**可测试实现**：提供
 *      · `createHunyuanGenerator(opts)` —— 混元（云 API）生成器工厂，**默认不联网**：
 *        真实调用必须由调用方显式传入 `callFn`（测试用 mock，接真实时传 fetch 适配器）。
 *        没有凭据/没有 callFn → 生成器被调用时**抛错**，由引擎如实转成 GENERATOR_THREW
 *        （fail-closed，不落库、不写审计）。
 *      · `createMockGenerator(v)` —— 测试/演练用 mock（同步或异步，不联网）。
 *      · `isGeneratorInjected(engine)` / `HUNYUAN_ERRORS` 等小工具。
 *
 * 【硬边界（与 ai_item_generator.js 同口径，验收时逐条验）】
 *   1. 不读环境变量、不硬编码任何密钥/URL/模型名（model 只能由调用方传）。
 *   2. 不 import 网络/文件模块（无 node:fs / node:http / fetch 调用）—— 纯函数工厂。
 *   3. 不写库、不写审计、不落盘（只读库模块，`check_script_sideeffects --shared` 合规）。
 *   4. 只消费**已脱敏**的上下文（入参由 adapter 的 maskAiItemContext 处理），本模块不二次加工。
 *   5. 返回 `candidates[]`，不得自定 `amount` / `source`（K6 / P4 由引擎强制）。
 */

/** 混元生成器的错误码（fail-closed 时抛出的 Error.code） */
export const HUNYUAN_ERRORS = Object.freeze({
  NO_CREDENTIALS: 'HUNYUAN_NO_CREDENTIALS',
  NOT_CONFIGURED: 'HUNYUAN_NOT_CONFIGURED',
  BAD_RESULT: 'HUNYUAN_BAD_RESULT',
});

/** 默认模型（仅作缺省，调用方可传 model 覆盖；不写密钥） */
export const HUNYUAN_DEFAULT_MODEL = 'hunyuan-turbo';

/** 是否具备「可用于真实调用」的配置（凭据 + callFn）—— 只做结构判断，不发起调用 */
export function isHunyuanConfigured(opts) {
  const o = opts || {};
  const cred = o.credentials;
  const hasCred = cred != null && typeof cred === 'object' && Object.keys(cred).length > 0;
  return hasCred && typeof o.callFn === 'function';
}

/**
 * 混元生成器工厂。
 *
 * @param {object} [opts]
 * @param {object} [opts.credentials] 凭据（由调用方闭包提供；本模块不读取 env/文件）
 * @param {string} [opts.model]       模型名（缺省 HUNYUAN_DEFAULT_MODEL）
 * @param {Function} [opts.callFn]    `(payload, ctx) => Promise<candidates[]>`（真实接入时由调用方提供；
 *                                    测试用 mock；未提供 → 生成器被调用时抛 NOT_CONFIGURED）
 * @returns {(maskedContext:object) => Promise<object[]>} 可注入 `engine.setAiItemGenerator(fn,{async:true})`
 */
export function createHunyuanGenerator(opts) {
  const o = opts || {};
  const model = typeof o.model === 'string' && o.model ? o.model : HUNYUAN_DEFAULT_MODEL;
  const credentials = o.credentials;
  const callFn = o.callFn;

  /** @param {object} maskedContext 已脱敏的上下文（由 adapter 传入） */
  return async function hunyuanGenerator(maskedContext) {
    // 1) 凭据缺失 → fail-closed（不发起任何调用）
    const hasCred = credentials != null && typeof credentials === 'object' && Object.keys(credentials).length > 0;
    if (!hasCred) {
      const err = new Error(HUNYUAN_ERRORS.NO_CREDENTIALS);
      err.code = HUNYUAN_ERRORS.NO_CREDENTIALS;
      throw err;
    }
    // 2) 未注入调用实现（本方案 A：无真实网络调用）→ fail-closed
    if (typeof callFn !== 'function') {
      const err = new Error(HUNYUAN_ERRORS.NOT_CONFIGURED);
      err.code = HUNYUAN_ERRORS.NOT_CONFIGURED;
      throw err;
    }
    // 3) 交给调用方提供的实现（真实接入时 = 云 API 适配器；测试 = mock）
    const result = await callFn({ model, context: maskedContext }, { credentials });
    if (!Array.isArray(result)) {
      const err = new Error(HUNYUAN_ERRORS.BAD_RESULT);
      err.code = HUNYUAN_ERRORS.BAD_RESULT;
      throw err;
    }
    return result;
  };
}

/**
 * mock 生成器（测试 / 演练用；不联网）。
 *
 * @param {object[]|Function|Promise<object[]>} value 固定候选数组，或 `(ctx)=>...`
 * @returns {Function} 可注入的生成器；若 value 是 Promise 则原样返回该 Promise
 */
export function createMockGenerator(value) {
  if (typeof value === 'function') return value;
  if (value && typeof value.then === 'function') return () => value;
  const arr = Array.isArray(value) ? value.slice() : [];
  return () => arr.slice();
}

/** 探针：引擎里是否已有「被声明为异步」的生成器注入（只读） */
export function isGeneratorInjected(engine) {
  return !!(engine
    && typeof engine.getAiItemGenerator === 'function'
    && engine.getAiItemGenerator() !== null
    && typeof engine.isAiItemGeneratorAsync === 'function'
    && engine.isAiItemGeneratorAsync() === true);
}

/** 默认导出（便于 `import Host from '...'`）——只做聚合，不含状态 */

/* ============================================================================
 * 方案 B 骨架：凭据托管 + 费用计量（不接真实凭据、不发起调用）
 *   依据 docs/任务卡_S3_宿主侧混元注入_20270102_v1.md 与 P2-2/P2-4 口径。
 *   本机目前没有真实凭据（2027-01-02 全仓搜 API_KEY/SecretId/TENCENTCLOUD 0 命中），
 *   故这里只落「可测试的骨架」：凭据从调用方传入的 env/credentials 读（**不读 process.env**），
 *   费用按 P2-2 单价与 P2-4 三级上限计（单次 ≤¥0.05 / 每份 ≤¥0.30 / 月度 ≤¥3,000），
 *   超限 → 抛 T5_LIMIT_*（不回退、不自动降级）；真实调用仍由调用方传 callFn。
 * ========================================================================== */

/**
 * P2-4 口径的预算上限（CNY）——**已定稿（2027-01-02 用户确认：按 P2-4 口径定死）**。
 *   单次 ≤ ¥0.05、每份 ≤ ¥0.30、月度 ≤ ¥3,000；
 *   与 docs/T5_P2-2_确认邮件_README_20261231_v1.md、docs/任务卡_S3_宿主侧混元注入_20270102_v1.md §3.3 一致。
 *   不设 env 覆盖口子：要改只能改这里（改一次即全量重跑测试），避免「同一口径两套数」。
 */
export const T5_BUDGET_LIMITS = Object.freeze({
  perCallCny: 0.05,
  perBookCny: 0.30,
  perMonthCny: 3000,
});

/** 上限口径已定稿的标记（文档/测试可断言） */
export const T5_BUDGET_LIMITS_SOURCE = 'P2-4';

/** P2-2 降单价后的计费口径（CNY per 1K tokens） */
export const T5_TOKEN_PRICES = Object.freeze({
  inputPerKtokens: 0.0015,
  outputPerKtokens: 0.0045,
});

/** 凭据/计量错误码 */
export const T5_METER_ERRORS = Object.freeze({
  NO_CREDENTIALS: 'T5_NO_CREDENTIALS',
  BAD_CREDENTIALS: 'T5_BAD_CREDENTIALS',
  NOT_CONFIGURED: 'T5_NOT_CONFIGURED',
  LIMIT_PER_CALL: 'T5_LIMIT_PER_CALL',
  LIMIT_PER_BOOK: 'T5_LIMIT_PER_BOOK',
  LIMIT_PER_MONTH: 'T5_LIMIT_PER_MONTH',
});

/** 默认环境变量名（缺省约定；只在调用方传入 env 对象时生效，本模块不读 process.env） */
export const HUNYUAN_ENV_NAMES = Object.freeze({
  apiKey: 'HUNYUAN_API_KEY',
  secretId: 'HUNYUAN_SECRET_ID',
  secretKey: 'HUNYUAN_SECRET_KEY',
  endpoint: 'HUNYUAN_ENDPOINT',
  model: 'HUNYUAN_MODEL',
});

/**
 * 从调用方传入的 env 对象读取混元凭据（**不读 process.env**）。
 *
 * @param {object} [env] 调用方显式传入的 env 对象（如 `{ ...process.env }` 或测试夹具）
 * @param {{names?:object}} [opts]
 * @returns {{credentials:object|null, missing:string[]}}
 */
export function readHunyuanCredentials(env, opts = {}) {
  if (!env || typeof env !== 'object') {
    return { credentials: null, missing: ['env'] };
  }
  const names = { ...HUNYUAN_ENV_NAMES, ...((opts && opts.names) || {}) };
  const got = {};
  const missing = [];
  for (const k of ['apiKey', 'secretId', 'secretKey', 'endpoint', 'model']) {
    const key = names[k];
    const val = env[key];
    if (typeof val === 'string' && val.trim()) got[k] = val;
    else if (k !== 'model') missing.push(key); // model 可选：缺省走 HUNYUAN_DEFAULT_MODEL
  }
  const hasKey = !!got.apiKey;
  const hasPair = !!(got.secretId && got.secretKey);
  if (!hasKey && !hasPair) return { credentials: null, missing };
  return { credentials: got, missing };
}

/** 校验凭据形状（不发起调用） */
export function validateCredentials(credentials) {
  if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) {
    return { ok: false, reason: T5_METER_ERRORS.BAD_CREDENTIALS };
  }
  if (Object.keys(credentials).length === 0) return { ok: false, reason: T5_METER_ERRORS.BAD_CREDENTIALS };
  return { ok: true, reason: 'OK' };
}

/** 按 token 数算本次调用金额（CNY） */
export function computeCallCost(tokens, prices = T5_TOKEN_PRICES) {
  const tin = Math.max(0, Math.floor(Number((tokens && tokens.input) || 0)));
  const tout = Math.max(0, Math.floor(Number((tokens && tokens.output) || 0)));
  const pIn = Number((prices && prices.inputPerKtokens) ?? T5_TOKEN_PRICES.inputPerKtokens);
  const pOut = Number((prices && prices.outputPerKtokens) ?? T5_TOKEN_PRICES.outputPerKtokens);
  const cny = (tin / 1000) * pIn + (tout / 1000) * pOut;
  return { tokens: { input: tin, output: tout }, cny: Math.round(cny * 1e6) / 1e6 };
}

/**
 * 费用计量器（纯内存；宿主持有并注入；**不落盘**）。
 * 三级上限：单次 ≤ perCallCny、每份书累计 ≤ perBookCny、月度累计 ≤ perMonthCny。
 * 超限 → record 返回 {ok:false, reason}；不回退、不自动降级。
 */
export function createCostMeter(opts = {}) {
  const limits = { ...T5_BUDGET_LIMITS, ...(opts.limits || {}) };
  const prices = { ...T5_TOKEN_PRICES, ...(opts.prices || {}) };
  const byBook = new Map();
  const byMonth = new Map();
  let calls = 0;
  let totalCny = 0;

  return {
    limits,
    prices,
    /** 超限检查（不记账） */
    exceed({ bookId, monthKey, cny } = {}) {
      const EPS = 1e-9; // 浮点容差：0.05×6 累加会出现 0.30000000000000004
      const c = Number(cny) || 0;
      if (c > limits.perCallCny + EPS) return { ok: false, reason: T5_METER_ERRORS.LIMIT_PER_CALL, limit: limits.perCallCny, value: c };
      const bk = String(bookId || '');
      if (bk && (byBook.get(bk) || 0) + c > limits.perBookCny + EPS) {
        return { ok: false, reason: T5_METER_ERRORS.LIMIT_PER_BOOK, limit: limits.perBookCny, value: (byBook.get(bk) || 0) + c };
      }
      const mk = String(monthKey || '1970-01');
      if ((byMonth.get(mk) || 0) + c > limits.perMonthCny + EPS) {
        return { ok: false, reason: T5_METER_ERRORS.LIMIT_PER_MONTH, limit: limits.perMonthCny, value: (byMonth.get(mk) || 0) + c };
      }
      return { ok: true, reason: 'OK' };
    },
    /** 记一笔（超限则不记，返回 ok:false） */
    record({ bookId, monthKey, tokens, cny } = {}) {
      const cost = cny != null ? Number(cny) : computeCallCost(tokens, prices).cny;
      const ex = this.exceed({ bookId, monthKey, cny: cost });
      if (!ex.ok) return { ok: false, reason: ex.reason, cny: cost };
      const bk = String(bookId || '');
      const mk = String(monthKey || '1970-01');
      byBook.set(bk, (byBook.get(bk) || 0) + cost);
      byMonth.set(mk, (byMonth.get(mk) || 0) + cost);
      calls += 1;
      totalCny += cost;
      return { ok: true, reason: 'OK', cny: cost };
    },
    /** 只读快照 */
    snapshot() {
      return {
        limits,
        calls,
        totalCny: Math.round(totalCny * 1e6) / 1e6,
        byBook: [...byBook.entries()].map(([k, v]) => [k, Math.round(v * 1e6) / 1e6]),
        byMonth: [...byMonth.entries()].map(([k, v]) => [k, Math.round(v * 1e6) / 1e6]),
      };
    },
    reset() { byBook.clear(); byMonth.clear(); calls = 0; totalCny = 0; },
  };
}

/**
 * 把「本次调用 usage」的金额判定与记账分开（供宿主在 callFn 返回后调用）：
 *   · 单次上限永远按本次金额判（不管之前累计多少）；
 *   · 每份/月度上限按累计判；
 *   · 超限返回 { ok:false, reason }，此时不记账。
 */
export function recordUsage(meter, { bookId, monthKey, tokens, cny } = {}) {
  return meter.record({ bookId, monthKey, tokens, cny });
}

/**
 * 拼一条「AI 调用成本记录」行（Q4 落点 B：`engine.d.aiCostRecords`）。
 *
 * 【纯函数】只拼对象，不写盘、不读 env、不联网（`--shared` 只读合规）。
 * 真实写库由宿主在 `onCall` 里做（`server/index.js`）：`d.aiCostRecords.push(row)` + `flush()`。
 *
 * 【绝不含】apiKey / secretId / secretKey / 完整 endpoint URL（只留 host）。
 * 【cny 6 位小数】与 computeCallCost 同口径，避免浮点误差。
 *
 * @param {object} p
 * @param {string} p.id            行 id（宿主用 `newV2Id('aicost')` 发号，形如 aicost-001）
 * @param {string} p.at            ISO 时间串（宿主 this.now()）
 * @param {string} [p.bookId]
 * @param {string} [p.monthKey]    YYYY-MM
 * @param {string} [p.groupCode]
 * @param {string} [p.triggeredBy] 触发人账号 id（内部 id，不是手机号/姓名）
 * @param {string} [p.model]
 * @param {string} [p.endpointHost] 只留 host（如 tokenhub.tencentmaas.com）
 * @param {{input?:number,output?:number}} [p.tokens]
 * @param {number} [p.cny]         本次金额（CNY，6 位小数）
 * @param {object} [p.unitPrice]   { inputPerKtokens, outputPerKtokens }
 * @param {object} [p.limit]       { perCallCny, perBookCny, perMonthCny }
 * @param {string} [p.source]      缺省 'hunyuan'
 * @returns {object}
 */
export function buildAiCostRecord(p = {}) {
  const o = p || {};
  const tokens = o.tokens || {};
  const tin = Math.max(0, Math.floor(Number(tokens.input) || 0));
  const tout = Math.max(0, Math.floor(Number(tokens.output) || 0));
  const cnyRaw = Number(o.cny);
  const cny = Number.isFinite(cnyRaw) ? Math.round(cnyRaw * 1e6) / 1e6 : 0;
  const up = o.unitPrice || T5_TOKEN_PRICES;
  const lim = o.limit || T5_BUDGET_LIMITS;
  return {
    id: String(o.id || ''),
    at: String(o.at || ''),
    bookId: String(o.bookId || ''),
    monthKey: String(o.monthKey || ''),
    groupCode: String(o.groupCode || ''),
    triggeredBy: String(o.triggeredBy || ''),
    model: String(o.model || ''),
    endpointHost: String(o.endpointHost || ''),
    tokens: { input: tin, output: tout },
    cny,
    unitPrice: {
      inputPerKtokens: Number((up && up.inputPerKtokens) ?? T5_TOKEN_PRICES.inputPerKtokens),
      outputPerKtokens: Number((up && up.outputPerKtokens) ?? T5_TOKEN_PRICES.outputPerKtokens),
    },
    limit: {
      perCallCny: Number((lim && lim.perCallCny) ?? T5_BUDGET_LIMITS.perCallCny),
      perBookCny: Number((lim && lim.perBookCny) ?? T5_BUDGET_LIMITS.perBookCny),
      perMonthCny: Number((lim && lim.perMonthCny) ?? T5_BUDGET_LIMITS.perMonthCny),
    },
    source: String(o.source || 'hunyuan'),
  };
}

/** 取 maskedContext 里的书号（maskedContext.bookId 或 maskedContext.book.id） */
export function pickBookId(maskedContext) {
  const c = maskedContext || {};
  if (typeof c.bookId === 'string' && c.bookId) return c.bookId;
  if (c.book && typeof c.book.id === 'string' && c.book.id) return c.book.id;
  return '';
}

/**
 * 把「凭据 + 计量 + 调用实现」合成一个可注入生成器（方案 B 接线骨架）。
 *
 * 【真实接线的分工（2027-01-02 调整）】
 *   · 本模块是**只读库**：不 import 网络模块、不读 process.env、不取全局 fetch；
 *     `--shared` 副作用检查下必须判「只读库模块」。
 *   · 真实联网的 fetch 适配器在宿主侧：`server/hunyuan_fetch_adapter.mjs`
 *     的 `createHunyuanFetchCallFn({ endpoint, fetchFn })`（同 callFn 形状：返回 {candidates, usage}）。
 *   · 宿主把它作为 `callFn` 传进来即可：
 *       createMeteredHunyuanGenerator({ credentials, callFn: createHunyuanFetchCallFn({...}), meter })
 *     （server/index.js 的 applyHunyuanInjectionFromEnv 已按此接线）。
 *   · 不传 callFn → 生成器被调用时抛 T5_NOT_CONFIGURED（fail-closed）。
 *
 * 调用前先查已用额度，调用后按 usage.tokens 记账；超限 → 抛 T5_LIMIT_*。
 *
 * @param {object} opts
 * @param {object} [opts.credentials] 凭据（闭包自带）
 * @param {object} [opts.env]         或传 env 对象（readHunyuanCredentials 读）
 * @param {Function} [opts.callFn]    (payload, meta) => Promise<candidates[] | {candidates, usage}>
 * @param {object} [opts.meter]       createCostMeter() 返回的计量器
 * @param {Function} [opts.onCall]    (record) => void
 * @param {string|Function} [opts.monthKey] YYYY-MM（或函数 () => 'YYYY-MM'，按月滚动）
 * @param {string} [opts.model]       模型名（缺省 hunyuan-turbo）
 * @returns {(maskedContext:object) => Promise<object[]>}
 */
export function createMeteredHunyuanGenerator(opts = {}) {
  const o = opts || {};
  let cred = o.credentials;
  if (!cred && o.env) cred = readHunyuanCredentials(o.env).credentials;
  const meter = o.meter || createCostMeter();
  const callFn = typeof o.callFn === 'function' ? o.callFn : null;
  const onCall = typeof o.onCall === 'function' ? o.onCall : null;
  const monthKeyOpt = o.monthKey;
  const model = typeof o.model === 'string' && o.model ? o.model : HUNYUAN_DEFAULT_MODEL;
  const resolveMonthKey = (maskedContext) => {
    const base = typeof monthKeyOpt === 'function' ? monthKeyOpt(maskedContext) : monthKeyOpt;
    return String(base || '1970-01');
  };

  return async function meteredHunyuanGenerator(maskedContext) {
    if (!validateCredentials(cred).ok) {
      const err = new Error(T5_METER_ERRORS.NO_CREDENTIALS);
      err.code = T5_METER_ERRORS.NO_CREDENTIALS;
      throw err;
    }
    if (typeof callFn !== 'function') {
      const err = new Error(T5_METER_ERRORS.NOT_CONFIGURED);
      err.code = T5_METER_ERRORS.NOT_CONFIGURED;
      throw err;
    }
    const monthKey = resolveMonthKey(maskedContext);
    const bookId = pickBookId(maskedContext);
    const pre = meter.exceed({ bookId, monthKey, cny: 0 });
    if (!pre.ok) {
      const err = new Error(pre.reason);
      err.code = pre.reason;
      throw err;
    }
    const res = await callFn({ model, context: maskedContext, credentials: cred }, { credentials: cred });
    const candidates = Array.isArray(res) ? res : (res && Array.isArray(res.candidates) ? res.candidates : null);
    if (!candidates) {
      const err = new Error(T5_METER_ERRORS.NOT_CONFIGURED);
      err.code = T5_METER_ERRORS.NOT_CONFIGURED;
      throw err;
    }
    const usage = (res && res.usage) || {};
    const rec = meter.record({ bookId, monthKey, tokens: usage });
    if (!rec.ok) {
      const err = new Error(rec.reason);
      err.code = rec.reason;
      throw err;
    }
    if (onCall) onCall({ bookId, monthKey, tokens: usage, cny: rec.cny });
    return candidates;
  };
}

/** 默认导出（聚合；放在文件末尾，避免引用尚未初始化的常量） */
export default {
  HUNYUAN_ERRORS,
  HUNYUAN_DEFAULT_MODEL,
  isHunyuanConfigured,
  createHunyuanGenerator,
  createMockGenerator,
  isGeneratorInjected,
  T5_BUDGET_LIMITS,
  T5_BUDGET_LIMITS_SOURCE,
  T5_TOKEN_PRICES,
  T5_METER_ERRORS,
  HUNYUAN_ENV_NAMES,
  readHunyuanCredentials,
  validateCredentials,
  computeCallCost,
  createCostMeter,
  recordUsage,
  buildAiCostRecord,
  pickBookId,
  createMeteredHunyuanGenerator,
};
