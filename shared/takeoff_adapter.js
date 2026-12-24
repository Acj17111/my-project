/**
 * 算量技能受控执行适配层（任务 D · 缺口1「工程量清单生成只有路由，没有执行」）
 *
 * 【为什么单独一个模块 / 为什么不在引擎内直接 spawn】
 *   · 全仓铁律之一：AI 预算员是「规则式」角色，`shared/ai_budget_skills.js` 只做**路由**
 *     （`command` 只是展示用字符串），不 spawn、不联网。这一层不得被破坏（A7 断言）。
 *   · 但「图纸→算量→出清单」确实需要一个**执行入口**。折中方案：把「执行」收进一个
 *     受控适配层 —— 引擎只调用 adapter，adapter 内部**默认不执行**（`execute:false`）。
 *     显式开启时，由调用方注入一个真实执行器（真实环境里是 WorkBuddy / OpenOPC 的命令），
 *     本模块本身不硬编码任何命令、不读环境、不联网。
 *
 * 【与 LocalBackupAdapter（flow.js:107-129）同构】
 *   先例：`provider:'local-sim'`、`uploadedToCloud:false` 的抽象占位；只换 adapter，
 *   不把所有执行逻辑散进引擎。本适配器同样只暴露一个接口 `executeTakeoff(...)`。
 *
 * 【硬边界】
 *   1. 默认 `execute:false` → 什么都不做，返回 `{ executed:false, reason:'EXECUTE_DISABLED' }`
 *      （与现状 100% 相同，不破坏「路由纯函数无副作用」）。
 *   2. 只有调用方显式传 `execute:true` **且** 注入 `runner`（函数）才真正执行。
 *   3. 不内置 `child_process` / `fetch` / `http` —— 纯函数模块，`check_script_sideeffects --shared`
 *      判为只读库模块。
 *   4. 凭据走统一入口（调用方负责），本模块不读环境变量。
 *
 * 【T4 实施补强（立项 TC-T4-20261222-01 §二 1–5，2026-12-23）】
 *   ① runner 注入接口：`isTakeoffRunner` / `normalizeTakeoffRunner` 是**唯一校验入口**。
 *      runner 必须是函数；非函数（undefined / null / 字符串 / 对象 / 数字）一律给
 *      `reason:'NO_RUNNER'`，**不抛错**。`executeTakeoff` 内部也只走这一处校验。
 *   ② 凭据统一入口（P3 已采纳）：本模块**不读环境变量、不接触凭据**。执行器需要的密钥/令牌
 *      由注入方在 runner 闭包里自带（谁注入谁负责）。因此本文件里没有、也不应出现任何
 *      环境变量读取语句（验收 A5）。
 *   ③ 结果回填的「挑选」在这里（`planTakeoffBackfill`，纯函数，不写库）：只挑
 *      `measuredQty`（实测工程量），**不碰 quantity / unitPrice / amount** ——
 *      「不自动改既有金额」由字段选择本身保证；真正落库由 engine 端点做（P4：默认关）。
 *   ④ 同步入口 `executeTakeoff` 的契约**仍是同步**的：runner 返回 thenable（Promise）时
 *      不能如实回报「已执行」（否则调用方会把 Promise 当结果用），如实返回
 *      `RUNNER_ASYNC_UNSUPPORTED`，不抛错、不落库。
 *   ⑤ 【v1.2.0 · 受控异步通道】真实算量执行器基本都是异步的（超时/网络错误最常见），
 *      故另开一个**异步入口** `executeTakeoffAsync(p)`：runner 返回 thenable 时 `await` 它，
 *      用 resolve 出来的结果走**同一份**出参契约（OK / RUNNER_THREW / RUNNER_BAD_RESULT）。
 *      · 默认不改写同步入口：`executeTakeoff` 的行为一字未变（含 `RUNNER_ASYNC_UNSUPPORTED`）。
 *      · 异步入口**永不 reject**：rejected Promise → `{ executed:false, reason:'RUNNER_THREW' }`
 *        （一次执行失败是业务结果，不是异常；也不会把未捕获 rejection 漏给进程）。
 *      · 两个入口共用 `prepareTakeoffRun`（前置判定）/ `settleTakeoffResult`（出参收尾），
 *        差别只在「拿到 runner 返回值之后要不要 await」。
 */

/**
 * 默认开关 —— 永远 false（「默认不执行」是安全基线，不随环境变化）。
 * 可用 `setTakeoffExecuteDefault` 覆盖？**故意不提供**：默认必须恒定 false，
 * 要执行只能每次显式传 `execute:true`，避免一次配置失误变成全局自动执行。
 */
export const TAKEOFF_EXECUTE_DEFAULT = false;

/**
 * 适配器版本号
 *   1.1.0：T4 实施 —— runner 显式注入校验 + 回填挑选纯函数
 *   1.2.0：受控异步通道 —— 新增异步入口 `executeTakeoffAsync`（同步入口行为一字未变）
 */
export const TAKEOFF_ADAPTER_VERSION = '1.2.0';

/**
 * runner 契约版本（注入方据此判断入参/出参形状）。
 * 入参：`request = { skillId, command, params }`（buildTakeoffRequest 的产出）
 * 出参：`{ ok: boolean, output?: any }`；回填时 output 约定为 `{ items: [{ itemId, measuredQty }] }`
 */
export const TAKEOFF_RUNNER_CONTRACT_VERSION = '1.0.0';

/** 执行结果的 reason 枚举（调用方/测试断言用；值即返回字段的字面量） */
export const TAKEOFF_EXECUTE_REASONS = Object.freeze({
  OK: 'OK',
  EXECUTE_DISABLED: 'EXECUTE_DISABLED',
  NO_ROUTED_SKILL: 'NO_ROUTED_SKILL',
  NO_RUNNER: 'NO_RUNNER',
  RUNNER_THREW: 'RUNNER_THREW',
  RUNNER_ASYNC_UNSUPPORTED: 'RUNNER_ASYNC_UNSUPPORTED',
  RUNNER_BAD_RESULT: 'RUNNER_BAD_RESULT',
});

/** 回填挑选的 reason 枚举 */
export const TAKEOFF_BACKFILL_REASONS = Object.freeze({
  OK: 'OK',
  NOT_EXECUTED: 'NOT_EXECUTED',
  RUNNER_NOT_OK: 'RUNNER_NOT_OK',
  NO_OUTPUT_ITEMS: 'NO_OUTPUT_ITEMS',
  NOTHING_TO_UPDATE: 'NOTHING_TO_UPDATE',
});

/**
 * 从路由结果构造一个「可执行请求」（纯函数，不执行）。
 * 只把 routeBudgetSkill 的产出（skillId / command / params）整理成执行器输入。
 *
 * @param {object} routed routeBudgetSkill() 的返回值（或 null）
 * @returns {{skillId:string, command:string, params:object}|null}
 */
export function buildTakeoffRequest(routed) {
  if (!routed || typeof routed !== 'object') return null;
  return {
    skillId: String(routed.skillId || ''),
    command: String(routed.command || ''),
    params: (routed.params && typeof routed.params === 'object') ? { ...routed.params } : {},
  };
}

/**
 * 是不是一个「可以注入的执行器」（唯一判据）。
 *
 * @param {*} candidate
 * @returns {boolean}
 */
export function isTakeoffRunner(candidate) {
  return typeof candidate === 'function';
}

/**
 * runner 显式注入点的校验/规范化（唯一入口）。
 * 非函数一律**不抛错**，返回 `{ runner:null, reason:'NO_RUNNER' }` —— 「没有执行器」是常态
 * （默认状态），不是异常。
 *
 * @param {*} candidate 调用方（宿主进程）传入的执行器
 * @returns {{runner:Function|null, reason:string}}
 */
export function normalizeTakeoffRunner(candidate) {
  if (!isTakeoffRunner(candidate)) {
    return { runner: null, reason: TAKEOFF_EXECUTE_REASONS.NO_RUNNER };
  }
  return { runner: candidate, reason: TAKEOFF_EXECUTE_REASONS.OK };
}

/**
 * 一次执行的「前置判定」（private，同步、绝不调用 runner）。
 * 无路由结果 / 未显式 execute:true / runner 非函数 → 直接给出最终的 execution，
 * 同步入口与异步入口共用同一份判定（两边不可能跑偏）。
 *
 * @param {object} p executeTakeoff / executeTakeoffAsync 的入参
 * @returns {{early:object|null, request?:object, runner?:Function}}
 */
function prepareTakeoffRun(p) {
  const { routed, execute = TAKEOFF_EXECUTE_DEFAULT, runner } = p || {};
  const request = buildTakeoffRequest(routed);
  if (!request) {
    return { early: { executed: false, reason: 'NO_ROUTED_SKILL', request: null } };
  }
  // 默认不执行（安全基线）：即使调用方误传 execute，没有 runner 也绝不执行。
  if (execute !== true) {
    return { early: { executed: false, reason: 'EXECUTE_DISABLED', request } };
  }
  // 显式注入点校验（唯一入口）：非函数 → NO_RUNNER，不抛错。
  const injected = normalizeTakeoffRunner(runner);
  if (!injected.runner) {
    return { early: { executed: false, reason: 'NO_RUNNER', request } };
  }
  return { early: null, request, runner: injected.runner };
}

/**
 * runner 出错（同步抛出 / 异步 reject）的**同一份**如实回报（private）。
 * 「一次执行失败」是业务结果，不是异常：不抛给调用方、不落库。
 *
 * @param {object} request buildTakeoffRequest 的产出
 * @param {*} e 抛出的异常 / rejection 原因
 * @returns {{executed:false, reason:'RUNNER_THREW', request:object, error:string}}
 */
function takeoffThrew(request, e) {
  return { executed: false, reason: 'RUNNER_THREW', request, error: String((e && e.message) || e) };
}

/**
 * 拿到 runner 的返回值之后按出参契约收尾（private，同步/异步入口共用）。
 *
 * @param {object} request buildTakeoffRequest 的产出
 * @param {*} result runner 的返回值（或 Promise resolve 出来的值）
 * @returns {{executed:boolean, reason:string, request:object, result?:object, ok?:boolean, error?:string}}
 */
function settleTakeoffResult(request, result) {
  // 出参契约：必须是对象 { ok, output }；否则执行结果无法被调用方/回填消费。
  if (!result || typeof result !== 'object') {
    return {
      executed: false, reason: 'RUNNER_BAD_RESULT', request,
      error: 'runner 必须返回对象 { ok, output }',
    };
  }
  return { executed: true, reason: 'OK', request, result, ok: result.ok === true };
}

/**
 * 执行算量请求（受控）—— **同步契约**。
 *
 * @param {object} p
 * @param {object} p.routed    routeBudgetSkill() 的返回值
 * @param {boolean} [p.execute] 显式开启执行；默认 false（不改现状）
 * @param {Function} [p.runner] 调用方注入的真实执行器（同步），
 *        形如 `(req) => ({ ok, output })`。**不注入就不执行**。
 *        凭据由注入方在 runner 闭包里自带 —— 本模块不读环境变量（A5）。
 * @returns {{executed:boolean, reason:string, request:object|null, result?:object, ok?:boolean, error?:string}}
 *   `executed:true` 仅当 runner 被调用、未抛错、且返回了合契约的对象；
 *   `ok` 为 `result.ok === true`（runner 自报成功），回填必须同时满足两者。
 *   runner 返回 thenable（异步执行器）→ `RUNNER_ASYNC_UNSUPPORTED`（本入口不会 await；
 *   要消费异步执行器请用 `executeTakeoffAsync` 这一异步入口）。
 */
export function executeTakeoff(p) {
  const prep = prepareTakeoffRun(p);
  if (prep.early) return prep.early;
  let result;
  try {
    result = prep.runner(prep.request);
  } catch (e) {
    return takeoffThrew(prep.request, e);
  }
  // 同步契约：返回 thenable 时不得谎报 executed:true（否则调用方会把 Promise 当结果用）。
  // 【必须挂空处理器（rejected Promise 悬空会把进程打掉）】真实算量 runner 多为 async，
  //   超时/异常时返回的是**已 reject 的 Promise**。早退后若不给它挂处理器，Node 22 默认
  //   `--unhandled-rejections=throw` → 进程 exit 1（响应本身是对的，但进程没了）。
  //   故对 thenable 挂一个空的双参处理器吞掉其 rejection（不外抛、不落库、不改契约）；
  //   非真 Promise 的 thenable 若 then() 自身抛错，按契约忽略。
  if (result && typeof result.then === 'function') {
    try { result.then(() => {}, () => {}); } catch { /* 非真 Promise 的 thenable，忽略 */ }
    return { executed: false, reason: 'RUNNER_ASYNC_UNSUPPORTED', request: prep.request };
  }
  return settleTakeoffResult(prep.request, result);
}

/**
 * 执行算量请求（受控）—— **异步通道**（v1.2.0 新增；同步入口 `executeTakeoff` 一字未变）。
 *
 * 与同步入口的差别只有一处：runner 返回 thenable（Promise）时**await 它**，
 * 用 resolve 出来的结果走同一份出参契约：
 *   · resolve 出合契约对象 `{ ok, output }` → `{ executed:true, reason:'OK', result, ok }`
 *   · reject（超时 / 网络错误 / 执行器内部异常）→ `{ executed:false, reason:'RUNNER_THREW', error }`
 *   · resolve 出非对象 → `RUNNER_BAD_RESULT`
 * 其余（NO_ROUTED_SKILL / EXECUTE_DISABLED / NO_RUNNER / 同步抛错 / runner 直接返回同步对象）
 * 与同步入口完全一致。
 *
 * 【绝不 reject】返回的 Promise 一定 resolve 成一个 execution 对象 —— 调用方不必再套 try/catch，
 * 也不会有未捕获 rejection 漏到进程（Node 22 默认 `--unhandled-rejections=throw`）。
 * 【何时用】只有宿主**显式声明** runner 是异步执行器（engine.setTakeoffRunner(fn, { async:true })）
 * 时，端点才走本入口；默认仍走同步入口 `executeTakeoff`（行为与改前 100% 一致）。
 *
 * @param {object} p 与 executeTakeoff 同参（routed / execute / runner）
 * @returns {Promise<{executed:boolean, reason:string, request:object|null, result?:object, ok?:boolean, error?:string}>}
 */
export async function executeTakeoffAsync(p) {
  const prep = prepareTakeoffRun(p);
  if (prep.early) return prep.early;
  let result;
  try {
    result = prep.runner(prep.request);
  } catch (e) {
    return takeoffThrew(prep.request, e);
  }
  if (result && typeof result.then === 'function') {
    try {
      result = await result;
    } catch (e) {
      // rejected Promise → 与同步抛错同一份如实回报（不抛给调用方、不落库）。
      return takeoffThrew(prep.request, e);
    }
  }
  return settleTakeoffResult(prep.request, result);
}

/**
 * 回填挑选（纯函数，不写库）——「执行结果里哪些量该回填到哪些条目」。
 *
 * 【为什么只回填 measuredQty】`measuredQty`（实测工程量）是条目上的**比对基准**，
 * 不参与 itemAmountOf(quantity × unitPrice) —— 只写它就不可能改到既有金额（P4）。
 * quantity / unitPrice / amount 一概不碰：要改价改量，走既有条目 CRUD 端点（人工确认）。
 *
 * 【不新建条目】只在 `opts.items`（本书现有条目）里按 `itemId` 命中；找不到的一律跳过
 * （跳过原因如实返回，不抛错、不落库、不猜名字匹配）。
 *
 * @param {object} execution `executeTakeoff()` 的返回值
 * @param {{items?: object[]}} [opts] items = 本书现有 budgetItems 行
 * @returns {{applicable:boolean, reason:string,
 *            updates:Array<{itemId:string, measuredQty:number, beforeMeasuredQty:number|null}>,
 *            skipped:Array<{itemId:string, reason:string}>}}
 */
export function planTakeoffBackfill(execution, opts = {}) {
  const no = (reason, skipped = []) => ({ applicable: false, reason, updates: [], skipped });
  if (!execution || execution.executed !== true) {
    return no(TAKEOFF_BACKFILL_REASONS.NOT_EXECUTED);
  }
  const runnerOk = execution.ok === true
    || !!(execution.result && execution.result.ok === true);
  if (!runnerOk) {
    return no(TAKEOFF_BACKFILL_REASONS.RUNNER_NOT_OK);
  }
  const output = execution.result ? execution.result.output : null;
  const rows = output && Array.isArray(output.items) ? output.items : null;
  if (!rows || rows.length === 0) {
    return no(TAKEOFF_BACKFILL_REASONS.NO_OUTPUT_ITEMS);
  }
  const items = Array.isArray(opts.items) ? opts.items : [];
  const byId = new Map();
  for (const it of items) {
    if (it && it.id != null) byId.set(String(it.id), it);
  }
  const updates = [];
  const skipped = [];
  const seen = new Set();
  for (const raw of rows) {
    const itemId = (raw && typeof raw === 'object' && raw.itemId != null) ? String(raw.itemId) : '';
    if (!itemId) { skipped.push({ itemId: '', reason: 'INVALID_ITEM_ID' }); continue; }
    if (seen.has(itemId)) { skipped.push({ itemId, reason: 'DUPLICATE_ITEM' }); continue; }
    seen.add(itemId);
    const mq = raw.measuredQty;
    if (typeof mq !== 'number' || !Number.isFinite(mq) || mq < 0) {
      skipped.push({ itemId, reason: 'INVALID_MEASURED_QTY' });
      continue;
    }
    const row = byId.get(itemId);
    if (!row) { skipped.push({ itemId, reason: 'ITEM_NOT_FOUND' }); continue; }
    const before = (typeof row.measuredQty === 'number' && Number.isFinite(row.measuredQty))
      ? row.measuredQty : null;
    if (before !== null && before === mq) { skipped.push({ itemId, reason: 'UNCHANGED' }); continue; }
    updates.push({ itemId, measuredQty: mq, beforeMeasuredQty: before });
  }
  if (updates.length === 0) {
    return {
      applicable: false, reason: TAKEOFF_BACKFILL_REASONS.NOTHING_TO_UPDATE,
      updates: [], skipped,
    };
  }
  return { applicable: true, reason: TAKEOFF_BACKFILL_REASONS.OK, updates, skipped };
}
