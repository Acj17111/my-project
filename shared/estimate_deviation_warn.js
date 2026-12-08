/**
 * shared/estimate_deviation_warn.js · 初估 vs 实稿偏差告警
 *
 * 【为什么单独一个模块】
 * 与 member_count_warn.js 同源：告警的去重、节流、投递不该散落在业务代码里。
 * 出稿端点（engine.js POST /api/v2/budget/books）只需要调一次 warnIfDeviation，
 * 其余交给本模块。
 *
 * 【要解决的问题（来自 T-8 排查）】
 * 代码中原本**没有任何**「初估 vs 实稿」偏差监控：
 *   · w.estimate.amountTotal（初估，单价 980/1800/2450）
 *   · book.amountTotal（实稿，单价 920/1720/2300）
 * 两者落在两个集合，从未被比较过（T-8a 检查 3、4 已证实）。
 * 本模块提供比较 + 阈值判定 + 告警，但不改变任何业务数据。
 *
 * 【阈值为什么是 8%】
 * 三档的初估与目标价存在**固有差距**，不是异常：
 *   standard  980 → 920   -6.1%
 *   deluxe   1800 → 1720  -4.4%
 *   luxury   2450 → 2300  -6.1%
 * 若阈值低于 6.1%，standard 与 luxury 会在完全正常时误报。
 * 8% 留出约 1.9 个百分点余量 —— 正常出稿不告警，真异常才告警。
 *
 * 【为什么必须去重】
 * 同一组反复重议、重复出稿时，若每次都告警会刷屏。
 * 按「组编号 + 窗口 + 场景」去重，同一问题在 TTL 内只报一次。
 */

/** 偏差阈值：8%。绝对值超过该比例即告警。 */
export const DEVIATION_THRESHOLD = 0.08;

/** 同一组同一窗口同一场景的最小告警间隔：10 分钟（与 member_count_warn 一致）。 */
export const WARN_TTL_MS = 10 * 60 * 1000;

/** 告警动作名。写入审计时应使用这个值，便于检索。 */
export const WARN_ACTION = 'BUDGET_ESTIMATE_DEVIATION';

/** 场景标识。放在 key 里，区分「偏差告警」与别的业务告警。 */
const SCENE = 'estimate_deviation';

/** 进程内去重表：key = `${组编号}::${窗口}::${场景}`，value = 上次告警时间戳 */
const lastWarnAt = new Map();

/** 仅供测试：清空去重状态 */
export function _resetWarnState() {
  lastWarnAt.clear();
}

/**
 * 判断「该不该报」，并记录本次告警时间。
 *
 * key 比 member_count_warn 多一段「窗口」，因为同一组有三个预算窗口
 * （eng/mat/labor），它们各自有独立的初估与实稿，混在一个 key 里会互相压制。
 *
 * @param {string} groupKey  组编号（PG-001）
 * @param {string} windowType 窗口类型（eng_budget / mat_budget / labor_budget）
 * @param {number} now       当前时间戳，便于测试注入
 * @returns {boolean} true 表示本次应当投递
 */
export function shouldWarn(groupKey, windowType, now = Date.now()) {
  const key = `${groupKey}::${windowType}::${SCENE}`;
  const prev = lastWarnAt.get(key);
  if (prev !== undefined && now - prev < WARN_TTL_MS) return false;
  lastWarnAt.set(key, now);
  return true;
}

/**
 * 计算偏差比例。
 *
 * 口径：`(实稿 - 初估) / 初估`，保留符号。
 *   负值 = 实稿低于初估（常见，因目标价低于初估单价）
 *   正值 = 实稿高于初估（异常方向，需重点关注）
 *
 * 【为什么不取绝对值后再判断】
 * 告警需要报告方向，让排查者知道是高估还是低估。绝对值只用于与阈值比较。
 *
 * @param {number} estimateTotal 初估总额 w.estimate.amountTotal
 * @param {number} bookTotal     实稿总额 book.amountTotal
 * @returns {number|null} 偏差比例；入参非法时返回 null
 */
export function calcDeviation(estimateTotal, bookTotal) {
  const e = Number(estimateTotal);
  const b = Number(bookTotal);
  if (!Number.isFinite(e) || !Number.isFinite(b) || e <= 0) return null;
  return (b - e) / e;
}

/**
 * 组装告警载荷。内容要能让排查者一步定位，不用再去翻代码。
 *
 * @param {object} p
 * @param {string} p.groupKey      组编号
 * @param {string} p.windowType    窗口类型
 * @param {number} p.estimateTotal 初估总额
 * @param {number} p.bookTotal     实稿总额
 * @param {number} p.deviation     偏差比例（calcDeviation 的产物）
 * @param {string} [p.bookNo]      预算书编号，便于定位具体哪一版
 * @param {string} [p.source]      触发位置（文件:行）
 * @returns {object} 结构化告警
 */
export function buildWarning({
  groupKey, windowType, estimateTotal, bookTotal, deviation,
  bookNo = '', source = 'shared/engine.js:POST /api/v2/budget/books',
}) {
  const pct = (deviation * 100).toFixed(1);
  const dir = deviation < 0 ? '低于' : '高于';

  return {
    action: WARN_ACTION,
    level: 'WARN',
    groupKey: String(groupKey || '(unknown)'),
    windowType: String(windowType || ''),
    scene: SCENE,
    threshold: DEVIATION_THRESHOLD,
    estimateTotal,
    bookTotal,
    deviation,
    deviationPercent: pct,
    bookNo: String(bookNo || ''),
    source,
    message:
      /* 不带 ${WARN_ACTION} 前缀 —— emitWarning 输出时已加 [action]，
         这里再带一次会变成「[BUDGET_ESTIMATE_DEVIATION] BUDGET_ESTIMATE_DEVIATION：…」 */
      `组 ${groupKey || '(unknown)'} 的 ${windowType} 窗口出稿金额`
      + `${dir}初估 ${pct}%（初估 ${estimateTotal} → 实稿 ${bookTotal}），`
      + `超过阈值 ${(DEVIATION_THRESHOLD * 100).toFixed(0)}%。`
      + (bookNo ? `预算书 ${bookNo}。` : ''),
    hint:
      `排查顺序：① 确认本次出稿的 area 是否与初估一致（面积变了金额必然变）；`
      + `② 确认档位是否被重定（初估单价 980/1800/2450，目标价 920/1720/2300，`
      + `固有差距约 4~6%，属正常）；③ 若 area 与档位都没变，检查初估快照是否过期。`
      + `注意：初估是参考数，实稿是合同价，两者本就不应相等。`,
    at: new Date().toISOString(),
  };
}

/**
 * 投递告警。默认走 console.warn；若上层传了 onWarn 回调（engine 注入的审计通道），
 * 则交给回调，由它决定写审计还是别的去处。
 *
 * 与 member_count_warn.emitWarning 同构：投递失败绝不影响主流程。
 *
 * @param {object} warning buildWarning 的产物
 * @param {Function} [onWarn] 可选的投递回调
 */
export function emitWarning(warning, onWarn) {
  if (typeof onWarn === 'function') {
    try { onWarn(warning); return; } catch { /* 投递失败不得影响主流程，退回日志 */ }
  }
  try {
    // eslint-disable-next-line no-console
    console.warn(`[${warning.action}] ${warning.message}`);
  } catch { /* 极简环境无 console，忽略 */ }
}

/**
 * 一步完成：算偏差 → 判阈值 → 判去重 → 组装 → 投递。
 *
 * 【为什么不满足阈值时也返回对象】
 * 返回 null 表示「无事发生」，调用方可以 `if (w)` 直接用。
 * 这条路径不写任何数据，纯粹只读判断。
 *
 * @param {object} p
 * @param {string} p.groupKey
 * @param {string} p.windowType
 * @param {number} p.estimateTotal
 * @param {number} p.bookTotal
 * @param {string} [p.bookNo]
 * @param {Function} [p.onWarn]
 * @param {number} [p.now]
 * @returns {object|null} 投递了则返回 warning，未超阈或被去重则返回 null
 */
export function warnIfDeviation(p) {
  const { groupKey, windowType, estimateTotal, bookTotal, bookNo, onWarn, now } = p;

  const deviation = calcDeviation(estimateTotal, bookTotal);
  if (deviation === null) return null;                 // 入参非法，静默跳过
  if (Math.abs(deviation) <= DEVIATION_THRESHOLD) return null;  // 未超阈

  if (!shouldWarn(groupKey, windowType, now)) return null;      // 去重

  const w = buildWarning({
    groupKey, windowType, estimateTotal, bookTotal, deviation, bookNo,
  });
  emitWarning(w, onWarn);
  return w;
}
