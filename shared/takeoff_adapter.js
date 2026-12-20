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
 */

/**
 * 默认开关 —— 永远 false（「默认不执行」是安全基线，不随环境变化）。
 * 可用 `setTakeoffExecuteDefault` 覆盖？**故意不提供**：默认必须恒定 false，
 * 要执行只能每次显式传 `execute:true`，避免一次配置失误变成全局自动执行。
 */
export const TAKEOFF_EXECUTE_DEFAULT = false;

/** 适配器版本号（占位，便于调用方判断契约版本） */
export const TAKEOFF_ADAPTER_VERSION = '1.0.0';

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
 * 执行算量请求（受控）。
 *
 * @param {object} p
 * @param {object} p.routed    routeBudgetSkill() 的返回值
 * @param {boolean} [p.execute] 显式开启执行；默认 false（不改现状）
 * @param {Function} [p.runner] 调用方注入的真实执行器（async 或 sync），
 *        形如 `(req) => ({ ok, output })`。**不注入就不执行**。
 * @returns {{executed:boolean, reason:string, request:object|null, result?:object}}
 */
export function executeTakeoff(p) {
  const { routed, execute = TAKEOFF_EXECUTE_DEFAULT, runner } = p || {};
  const request = buildTakeoffRequest(routed);
  if (!request) {
    return { executed: false, reason: 'NO_ROUTED_SKILL', request: null };
  }
  // 默认不执行（安全基线）：即使调用方误传 execute，没有 runner 也绝不执行。
  if (execute !== true) {
    return { executed: false, reason: 'EXECUTE_DISABLED', request };
  }
  if (typeof runner !== 'function') {
    return { executed: false, reason: 'NO_RUNNER', request };
  }
  let result;
  try {
    result = runner(request);
  } catch (e) {
    return { executed: false, reason: 'RUNNER_THREW', request, error: String((e && e.message) || e) };
  }
  return { executed: true, reason: 'OK', request, result };
}
