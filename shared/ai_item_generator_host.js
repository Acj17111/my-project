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
export default {
  HUNYUAN_ERRORS,
  HUNYUAN_DEFAULT_MODEL,
  isHunyuanConfigured,
  createHunyuanGenerator,
  createMockGenerator,
  isGeneratorInjected,
};
