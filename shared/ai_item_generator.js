/**
 * 条目级 AI 生成受控适配层（T5 立项 TC-T5-20261222-01 · 缺口②）
 *
 * 【为什么单独一个模块 / 为什么不在引擎内直接调用模型】
 *   · 全仓铁律：`shared/` 是规则式库模块，不联网、不读环境变量、不硬编码任何模型/URL/凭据。
 *     条目级 AI 生成需要「LLM 作为第二生成来源」，折中方案与 takeoff_adapter.js 同构：
 *     把「生成」收进一个**受控适配层** —— 本模块自身不做任何外部调用，只提供：
 *       ① 开关（默认关，恒定 `AI_ITEM_GENERATE_DEFAULT = false`，**不提供改默认值的接口**）
 *       ② 生成器契约 `(context) => candidates[]`，由宿主进程经 engine.setAiItemGenerator(fn) 注入
 *       ③ 前置脱敏：送生成器的上下文先整键丢弃敏感字段，再对所有字符串过注入的 mask 函数
 *          （引擎传 `maskSensitive`；拿不到 mask 函数 → MASK_UNAVAILABLE，fail-closed）
 *       ④ 规则校验兜底：候选必须过 `validateItem` + 硬约束（K2–K8，含候选间 K8 去重）才可落库；
 *          不过 → 丢弃并在 `rejected[]` 里如实记录原因
 *     本模块**不写库、不写审计、不落盘**（纯函数，只读库模块）—— 落库/审计在 engine 端点。
 *
 * 【硬边界（与 takeoff_adapter.js 同口径）】
 *   1. 默认 `llm` 不是 `true` → 什么都不做，返回 `{ generated:false, reason:'LLM_DISABLED' }`
 *      （与现状 100% 相同，规则式生成不受影响）。
 *   2. 只有调用方显式 `llm:true` **且** 注入生成器（函数）**且** mask 可用，才真正调用生成器。
 *   3. 不内置 `child_process` / `fetch` / `http` / `node:fs` —— 不 import 网络/文件模块；
 *      唯一 import 是纯模型层 `budget_items.js`（复用 `validateItem` / `ITEM_LIST_KEYS`）。
 *   4. 不读环境变量（不出现 process.env / import.meta.env）；凭据由注入方在生成器闭包里自带。
 *   5. 同步入口 `generateAiItemCandidates` 的契约仍是同步：生成器返回 thenable（Promise）→
 *      `GENERATOR_ASYNC_UNSUPPORTED`，不谎报已生成。
 *      真实 LLM 基本都是异步的（超时/网络错误最常见），故另开**异步入口**
 *      `generateAiItemCandidatesAsync`（v1.1.0）：生成器返回 thenable 时 await 它，
 *      用 resolve 出来的候选数组走同一份校验/收尾（OK / GENERATOR_THREW / GENERATOR_BAD_RESULT
 *      / EMPTY_CANDIDATES）。同步入口行为一字未变。
 *   6. LLM 不改金额：候选只带「名称/规格/单位/工程量/单价/备注」，`amount` 由 makeItem 按
 *      quantity×unitPrice 重算（K6）；候选自带 amount 且与复算不一致 → 直接拦截（ITEM_AMOUNT_MISMATCH）。
 *      来源一律强制 `source:'ai'`（忽略候选自报 source，LLM 不能伪造来源，P4）。
 */

import { ITEM_LIST_KEYS, validateItem } from './budget_items.js';

/**
 * 默认开关 —— 永远 false（「默认不生成」是安全基线，不随环境变化）。
 * 可用 `setAiItemGenerateDefault` 覆盖？**故意不提供**：默认必须恒定 false，
 * 要走 LLM 只能每次请求显式传 `llm:true`（且宿主必须注入生成器），
 * 避免一次配置失误变成全局自动生成（验收 A1 / A8）。
 */
export const AI_ITEM_GENERATE_DEFAULT = false;

/**
 * 适配器版本号
 *   1.0.0：T5 首版 —— 开关 + 注入校验 + 前置脱敏 + 规则校验兜底
 *   1.1.0：受控异步通道 —— 新增异步入口 `generateAiItemCandidatesAsync`（同步入口行为一字未变）
 */
export const AI_ITEM_GENERATOR_VERSION = '1.1.0';

/**
 * 生成器契约版本（注入方据此判断入参/出参形状）。
 * 入参：`context = { bookId, groupCode, tierKey, windowType, area, title, remark, listKeys, existingItems }`
 *       （已过前置脱敏：敏感键整键丢弃 + 字符串过 mask）
 * 出参：`candidates[]`，每条 `{ listKey, name, spec?, unit, quantity, unitPrice, remark? }`
 */
export const AI_ITEM_GENERATOR_CONTRACT_VERSION = '1.0.0';

/** 单次生成最多接受多少个候选（防候选数组无限大；超出部分丢弃并记 CANDIDATE_LIMIT_EXCEEDED） */
export const AI_ITEM_MAX_CANDIDATES = 100;

/** 生成结果的 reason 枚举（调用方/测试断言用；值即返回字段的字面量） */
export const AI_ITEM_GENERATE_REASONS = Object.freeze({
  OK: 'OK',
  LLM_DISABLED: 'LLM_DISABLED',
  NO_GENERATOR: 'NO_GENERATOR',
  MASK_UNAVAILABLE: 'MASK_UNAVAILABLE',
  GENERATOR_THREW: 'GENERATOR_THREW',
  GENERATOR_ASYNC_UNSUPPORTED: 'GENERATOR_ASYNC_UNSUPPORTED',
  GENERATOR_BAD_RESULT: 'GENERATOR_BAD_RESULT',
  EMPTY_CANDIDATES: 'EMPTY_CANDIDATES',
});

/** 候选校验结果的 reason 枚举 */
export const AI_ITEM_PLAN_REASONS = Object.freeze({
  OK: 'OK',
  NO_ACCEPTED_CANDIDATES: 'NO_ACCEPTED_CANDIDATES',
  INVALID_CANDIDATES: 'INVALID_CANDIDATES',
});

/**
 * 敏感键名判据（送 LLM 的上下文里，命中即**整键丢弃**，不传值）。
 * 只匹配键名，不扫值 —— 值里的手机号/证件号由 mask 函数（maskSensitive）处理。
 * 特意不匹配裸 `id`（bookId / groupId 是业务标识，不是个人身份号）。
 */
const SENSITIVE_KEY_RE = /(phone|mobile|tel|idcard|idcardno|id_no|idnumber|id_number|password|passwd|secret|token|credential|bankcard|bank_card|email)/i;

/** 递归脱敏的最大深度（防环/防过深对象把调用栈打爆） */
const MAX_MASK_DEPTH = 8;

/**
 * 是不是一个「可以注入的生成器」（唯一判据）。
 *
 * @param {*} candidate
 * @returns {boolean}
 */
export function isAiItemGenerator(candidate) {
  return typeof candidate === 'function';
}

/**
 * 生成器显式注入点的校验/规范化（唯一入口）。
 * 非函数一律**不抛错**，返回 `{ generator:null, reason:'NO_GENERATOR' }` ——
 * 「没有注入生成器」是常态（默认状态），不是异常。
 *
 * @param {*} candidate 调用方（宿主进程）传入的生成器
 * @returns {{generator:Function|null, reason:string}}
 */
export function normalizeAiItemGenerator(candidate) {
  if (!isAiItemGenerator(candidate)) {
    return { generator: null, reason: AI_ITEM_GENERATE_REASONS.NO_GENERATOR };
  }
  return { generator: candidate, reason: AI_ITEM_GENERATE_REASONS.OK };
}

/**
 * 前置脱敏（纯函数）：返回一份可安全送 LLM 的上下文副本。
 *
 * 两层保护：
 *   ① 敏感键（SENSITIVE_KEY_RE 命中，如 phone / idCard / password / token）**整键丢弃**；
 *   ② 所有字符串值过 `mask`（引擎传 `maskSensitive`）。
 * **fail-closed**：`mask` 不是函数 → `{ ok:false, reason:'MASK_UNAVAILABLE' }`，
 * 调用方（generateAiItemCandidates）据此拒绝调用生成器，绝不把原始上下文送出去。
 *
 * @param {*} context 原始上下文（对象）
 * @param {Function} mask 脱敏函数 `(text) => string`
 * @returns {{ok:boolean, reason:string, context:object|null}}
 */
export function maskAiItemContext(context, mask) {
  if (typeof mask !== 'function') {
    return { ok: false, reason: AI_ITEM_GENERATE_REASONS.MASK_UNAVAILABLE, context: null };
  }
  const seen = new WeakSet();
  const walk = (v, depth) => {
    if (v === null || v === undefined) return v === null ? null : undefined;
    if (typeof v === 'string') return mask(v);
    if (typeof v === 'number' || typeof v === 'boolean') return v;
    if (depth >= MAX_MASK_DEPTH) return undefined;
    if (Array.isArray(v)) {
      const arr = [];
      for (const item of v) {
        const w = walk(item, depth + 1);
        if (w !== undefined) arr.push(w);
      }
      return arr;
    }
    if (typeof v === 'object') {
      if (seen.has(v)) return undefined;
      seen.add(v);
      const out = {};
      for (const [k, val] of Object.entries(v)) {
        if (SENSITIVE_KEY_RE.test(k)) continue; // ① 敏感键整键丢弃
        const w = walk(val, depth + 1);
        if (w !== undefined) out[k] = w;         // ② 字符串已过 mask
      }
      return out;
    }
    // function / symbol / bigint 等不可序列化值一律丢弃（不会出现在 LLM 上下文里）
    return undefined;
  };
  const src = context && typeof context === 'object' ? context : {};
  const masked = walk(src, 0) || {};
  return { ok: true, reason: AI_ITEM_GENERATE_REASONS.OK, context: masked };
}

/**
 * 一次生成的「前置判定」（private，同步、绝不调用生成器）。
 * 开关未显式开启 / 未注入生成器 / mask 不可用 → 直接给出最终结果，
 * 同步入口与异步入口共用同一份判定（两边不可能跑偏）。
 *
 * @param {object} p generateAiItemCandidates / ...Async 的入参
 * @returns {{early:object|null, generator?:Function, context?:object}}
 */
function prepareAiItemRun(p) {
  const { context, llm = AI_ITEM_GENERATE_DEFAULT, generator, mask } = p || {};
  // 1) 开关：默认关（安全基线）：即使调用方误传生成器，没显式 llm:true 也绝不调用。
  if (llm !== true) {
    return {
      early: { generated: false, reason: AI_ITEM_GENERATE_REASONS.LLM_DISABLED, candidates: [], context: null },
    };
  }
  // 2) 显式注入点校验（唯一入口）：非函数 → NO_GENERATOR，不抛错。
  const injected = normalizeAiItemGenerator(generator);
  if (!injected.generator) {
    return {
      early: { generated: false, reason: AI_ITEM_GENERATE_REASONS.NO_GENERATOR, candidates: [], context: null },
    };
  }
  // 3) 前置脱敏（fail-closed）：拿不到 mask 函数绝不把原始上下文送出、也不调用生成器。
  const masked = maskAiItemContext(context, mask);
  if (!masked.ok) {
    return {
      early: { generated: false, reason: AI_ITEM_GENERATE_REASONS.MASK_UNAVAILABLE, candidates: [], context: null },
    };
  }
  return { early: null, generator: injected.generator, context: masked.context };
}

/**
 * 生成器出错（同步抛出 / 异步 reject）的**同一份**如实回报（private）。
 *
 * @param {object} context 已脱敏的上下文（原样回带，便于调用方排查）
 * @param {*} e 抛出的异常 / rejection 原因
 * @returns {{generated:false, reason:'GENERATOR_THREW', candidates:object[], context:object, error:string}}
 */
function generatorThrew(context, e) {
  return {
    generated: false,
    reason: AI_ITEM_GENERATE_REASONS.GENERATOR_THREW,
    candidates: [],
    context,
    error: String((e && e.message) || e),
  };
}

/**
 * 拿到生成器的返回值之后按出参契约收尾（private，同步/异步入口共用）。
 *
 * @param {object} context 已脱敏的上下文
 * @param {*} result 生成器的返回值（或 Promise resolve 出来的值）
 * @returns {{generated:boolean, reason:string, candidates:object[], context:object, error?:string}}
 */
function settleAiItemCandidates(context, result) {
  // 出参契约：必须直接返回候选数组。
  if (!Array.isArray(result)) {
    return {
      generated: false,
      reason: AI_ITEM_GENERATE_REASONS.GENERATOR_BAD_RESULT,
      candidates: [],
      context,
      error: '生成器必须返回候选数组 [{ listKey, name, spec?, unit, quantity, unitPrice, remark? }]',
    };
  }
  // 空数组 → 如实 EMPTY_CANDIDATES（无候选可落库，不改库）。
  if (result.length === 0) {
    return {
      generated: false,
      reason: AI_ITEM_GENERATE_REASONS.EMPTY_CANDIDATES,
      candidates: [],
      context,
    };
  }
  return {
    generated: true,
    reason: AI_ITEM_GENERATE_REASONS.OK,
    candidates: result.slice(),
    context,
  };
}

/**
 * 生成候选条目（受控）—— **同步契约**。
 *
 * @param {object} p
 * @param {object} p.context   送 LLM 的原始上下文（本函数内部先过 maskAiItemContext）
 * @param {boolean} [p.llm]   显式开关；只有 `=== true` 才算开启（默认 false，不改现状）
 * @param {Function} [p.generator] 调用方注入的生成器 `(maskedContext) => candidates[]`（同步）；
 *        **不注入就不生成**。凭据由注入方在生成器闭包里自带 —— 本模块不读环境变量。
 * @param {Function} p.mask    脱敏函数（引擎传 maskSensitive）；不是函数 → fail-closed
 * @returns {{generated:boolean, reason:string, candidates:object[],
 *            context?:object|null, error?:string}}
 *   `generated:true` 仅当开关显式开启、生成器被调用、未抛错、且返回了非空数组；
 *   其余情况一律如实给出 reason，不抛错、不落库。
 *   生成器返回 thenable（异步生成器）→ `GENERATOR_ASYNC_UNSUPPORTED`（本入口不会 await；
 *   要消费异步生成器请用 `generateAiItemCandidatesAsync` 这一异步入口）。
 */
export function generateAiItemCandidates(p) {
  const prep = prepareAiItemRun(p);
  if (prep.early) return prep.early;
  // 4) 调用生成器（同步契约）；抛错 → GENERATOR_THREW，不抛给调用方。
  let result;
  try {
    result = prep.generator(prep.context);
  } catch (e) {
    return generatorThrew(prep.context, e);
  }
  // 同步契约：返回 thenable 时不得谎报 generated:true（否则调用方会把 Promise 当数组用）。
  // 【必须挂空处理器（rejected Promise 悬空会把进程打掉）】真实 LLM 生成器多为 async，
  //   超时/网络错误时返回的是**已 reject 的 Promise**。这里早退后若不给它挂任何处理器，
  //   Node 22 默认 `--unhandled-rejections=throw` → 进程 exit 1（响应本身是对的，但进程没了）。
  //   故对 thenable 挂一个空的双参处理器吞掉其 rejection（不外抛、不落库、不改契约）；
  //   非真 Promise 的 thenable 若 then() 自身抛错，按契约忽略。
  if (result && typeof result.then === 'function') {
    try { result.then(() => {}, () => {}); } catch { /* 非真 Promise 的 thenable，忽略 */ }
    return {
      generated: false,
      reason: AI_ITEM_GENERATE_REASONS.GENERATOR_ASYNC_UNSUPPORTED,
      candidates: [],
      context: prep.context,
    };
  }
  return settleAiItemCandidates(prep.context, result);
}

/**
 * 生成候选条目（受控）—— **异步通道**（v1.1.0 新增；同步入口 `generateAiItemCandidates` 一字未变）。
 *
 * 与同步入口的差别只有一处：生成器返回 thenable（Promise）时**await 它**，
 * 用 resolve 出来的候选数组走同一份出参契约 / 校验兜底：
 *   · resolve 出非空数组 → `{ generated:true, reason:'OK', candidates }`
 *   · reject（超时 / 网络错误 / 模型报错）→ `{ generated:false, reason:'GENERATOR_THREW', error }`
 *   · resolve 出非数组 → `GENERATOR_BAD_RESULT`；resolve 出空数组 → `EMPTY_CANDIDATES`
 * 其余（LLM_DISABLED / NO_GENERATOR / MASK_UNAVAILABLE / 同步抛出 / 生成器直接返回同步数组）
 * 与同步入口完全一致。
 *
 * 【绝不 reject】返回的 Promise 一定 resolve 成一个生成结果 —— 调用方不必再套 try/catch，
 * 也不会有未捕获 rejection 漏到进程（Node 22 默认 `--unhandled-rejections=throw`）。
 * 【何时用】只有宿主**显式声明**生成器是异步的（engine.setAiItemGenerator(fn, { async:true })）
 * 时，端点才走本入口；默认仍走同步入口（行为与改前 100% 一致）。
 * 【脱敏不跳过】前置脱敏仍在本入口内部完成（与同步入口同一个 prepareAiItemRun），
 * 调用方无法绕过 mask；未过脱敏绝不调用生成器。
 *
 * @param {object} p 与 generateAiItemCandidates 同参（context / llm / generator / mask）
 * @returns {Promise<{generated:boolean, reason:string, candidates:object[], context?:object|null, error?:string}>}
 */
export async function generateAiItemCandidatesAsync(p) {
  const prep = prepareAiItemRun(p);
  if (prep.early) return prep.early;
  // 4) 调用生成器（异步通道）；同步抛错 → GENERATOR_THREW，不抛给调用方。
  let result;
  try {
    result = prep.generator(prep.context);
  } catch (e) {
    return generatorThrew(prep.context, e);
  }
  if (result && typeof result.then === 'function') {
    try {
      result = await result;
    } catch (e) {
      // rejected Promise（LLM 超时 / 网络错误）→ 与同步抛错同一份如实回报，不落库。
      return generatorThrew(prep.context, e);
    }
  }
  return settleAiItemCandidates(prep.context, result);
}

/**
 * 候选条目的规则校验兜底（纯函数，不写库）—— 「哪些候选可落库、哪些被拦、为什么」。
 *
 * 【逐条判据】
 *   · 候选非对象 → INVALID_CANDIDATE
 *   · listKey 不在本次允许的清单范围（opts.listKeys，缺省三清单）→ LIST_NOT_ALLOWED
 *   · 其余走 `validateItem(candidate, { existingItems })`：K2 listKey / K3 name /
 *     K4 quantity / K5 unitPrice / K6 amount 复算 / source 枚举 / measuredQty；
 *     K8 同名同 spec 重复：既比对 `opts.existingItems`（本书已有条目），
 *     也把已接受的候选累加进去（**候选之间**也不允许重复）。
 *   · 候选自带 `amount` 一并送检（K6：与 quantity×unitPrice 不一致即拦 —— LLM 不能自定金额）。
 *   · `source` 一律强制 `'ai'`（忽略候选自报，P4）。
 *   · 超出 `opts.max`（默认 AI_ITEM_MAX_CANDIDATES）的候选 → CANDIDATE_LIMIT_EXCEEDED。
 *
 * @param {*} candidates 生成器产出的候选数组（任意值都行，函数自己判）
 * @param {{listKeys?:string[], existingItems?:object[], max?:number}} [opts]
 * @returns {{applicable:boolean, reason:string,
 *            accepted:Array<{listKey:string,name:string,spec:string,unit:string,
 *                            quantity:number,unitPrice:number,remark:string,source:string}>,
 *            rejected:Array<{index:number,name:string,reason:string,errors:string[]}>}}
 */
export function planAiItemCandidates(candidates, opts = {}) {
  if (!Array.isArray(candidates)) {
    return {
      applicable: false,
      reason: AI_ITEM_PLAN_REASONS.INVALID_CANDIDATES,
      accepted: [],
      rejected: [{ index: -1, name: '', reason: AI_ITEM_PLAN_REASONS.INVALID_CANDIDATES, errors: ['候选必须是数组'] }],
    };
  }
  const allowedLists = (Array.isArray(opts.listKeys) && opts.listKeys.length)
    ? opts.listKeys.filter((k) => ITEM_LIST_KEYS.includes(k))
    : ITEM_LIST_KEYS.slice();
  const max = (typeof opts.max === 'number' && Number.isFinite(opts.max) && opts.max >= 0)
    ? Math.floor(opts.max)
    : AI_ITEM_MAX_CANDIDATES;
  const existing = Array.isArray(opts.existingItems) ? opts.existingItems.slice() : [];
  const accepted = [];
  const rejected = [];

  for (let i = 0; i < candidates.length; i += 1) {
    const raw = candidates[i];
    if (i >= max) {
      rejected.push({
        index: i, name: '', reason: 'CANDIDATE_LIMIT_EXCEEDED',
        errors: [`超过单次上限 ${max} 条，忽略其余候选`],
      });
      continue;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      rejected.push({ index: i, name: '', reason: 'INVALID_CANDIDATE', errors: ['候选必须是对象'] });
      continue;
    }
    const listKey = typeof raw.listKey === 'string' ? raw.listKey : '';
    const displayName = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!allowedLists.includes(listKey)) {
      rejected.push({
        index: i, name: displayName, reason: 'LIST_NOT_ALLOWED',
        errors: [`listKey=${JSON.stringify(raw.listKey)} 不在本次允许的清单范围（${allowedLists.join('/')}）`],
      });
      continue;
    }
    const candidate = {
      listKey,
      name: raw.name,
      spec: raw.spec,
      unit: raw.unit,
      quantity: raw.quantity,
      unitPrice: raw.unitPrice,
      remark: raw.remark,
      source: 'ai', // P4：来源一律 ai（忽略候选自报 source）
    };
    // K6：候选若自带 amount 一并送检（与 quantity×unitPrice 不一致即拦）
    if (raw.amount !== undefined && raw.amount !== null) candidate.amount = raw.amount;
    const v = validateItem(candidate, { existingItems: existing });
    if (!v.ok) {
      rejected.push({
        index: i, name: displayName, reason: v.errors[0].code,
        errors: v.errors.map((x) => `${x.code}: ${x.message}`),
      });
      continue;
    }
    const row = {
      listKey,
      name: String(candidate.name).trim(),
      spec: typeof candidate.spec === 'string' ? candidate.spec.trim() : '',
      unit: String(candidate.unit).trim(),
      quantity: candidate.quantity,
      unitPrice: candidate.unitPrice,
      remark: typeof candidate.remark === 'string' ? candidate.remark : '',
      source: 'ai',
    };
    accepted.push(row);
    existing.push(row); // K8：候选之间也不允许同名同 spec 重复
  }

  return {
    applicable: accepted.length > 0,
    reason: accepted.length > 0 ? AI_ITEM_PLAN_REASONS.OK : AI_ITEM_PLAN_REASONS.NO_ACCEPTED_CANDIDATES,
    accepted,
    rejected,
  };
}
