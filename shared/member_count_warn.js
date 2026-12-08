/**
 * shared/member_count_warn.js · memberCount 缺失告警（A′ 方案）
 *
 * 【为什么单独一个模块】
 * shapeRecord（shared/auth.js）是纯脱敏函数，不持有 engine、也不该直接写审计
 * 或打日志 —— 它是每次列表请求逐行调用的热路径。把「缺失时的告警」抽到这里，
 * 让 auth.js 只负责「发现并按常量兜底」，告警的去重、投递、节流由本模块统一管。
 *
 * 【A′ 方案要解决的三个问题】
 *   ① 魔数 10 散落在业务代码里，席位规则变了它不会跟着变
 *      → 收为 LEGACY_MEMBER_FALLBACK 常量，一处定义
 *   ② 数据缺失被静默伪装成正常值，监控与排查都发现不了
 *      → 本模块提供告警，缺失不再无声
 *   ③ 与 engine.js 的 `|| 0` 口径冲突（同一缺失，一处给 0 一处给 10）
 *      → 告警里同时记录「实际返回值」，让两处行为差异在日志里可见
 *
 * 【为什么必须去重】
 * /api/groups 一次返回 30 行，若每行都告警，一次请求就是 30 条。
 * 按「组编号 + 缺失字段」去重，同一组的同一问题在 TTL 内只报一次。
 * 这样既不丢信息（首次必报），也不刷屏（重复不报）。
 */

/** 存量缺失时的兜底值。与 shared/auth.js 的 M3 席位口径一致（7 → 10）。 */
export const LEGACY_MEMBER_FALLBACK = 10;

/** 同一组同一问题的最小告警间隔：10 分钟。 */
export const WARN_TTL_MS = 10 * 60 * 1000;

/** 告警动作名。写入审计时应使用这个值，便于检索。 */
export const WARN_ACTION = 'MEMBER_COUNT_MISSING';

/** 进程内去重表：key = `${组编号}::${场景}`，value = 上次告警时间戳 */
const lastWarnAt = new Map();

/** 测试用：清空去重表，避免用例之间互相影响。 */
export function _resetWarnState() {
  lastWarnAt.clear();
}

/**
 * 判断「该不该报」，并记录本次告警时间。
 * @param {string} groupKey 组编号（PG-001）或回退标识
 * @param {string} scene    场景标识（区分不同调用点）
 * @param {number} now      当前时间戳，便于测试注入
 * @returns {boolean} true 表示本次应当投递
 */
export function shouldWarn(groupKey, scene, now = Date.now()) {
  const key = `${groupKey}::${scene}`;
  const prev = lastWarnAt.get(key);
  if (prev !== undefined && now - prev < WARN_TTL_MS) return false;
  lastWarnAt.set(key, now);
  return true;
}

/**
 * 组装告警载荷。内容要能让排查者一步定位，不用再去翻代码。
 *
 * @param {object} p
 * @param {string} p.groupKey    组编号
 * @param {string} p.resource    资源名（groups / groupMembers / designatedMembers）
 * @param {string} p.role        请求者角色
 * @param {*}      p.actualValue 实际兜底后的返回值
 * @param {string} [p.source]    触发位置（文件:行），便于追到代码
 * @returns {object} 结构化告警
 */
export function buildWarning({ groupKey, resource, role, actualValue, source = 'shared/auth.js:shapeRecord' }) {
  return {
    action: WARN_ACTION,
    level: 'WARN',
    groupKey: String(groupKey || '(unknown)'),
    resource: String(resource || ''),
    role: String(role || ''),
    scene: 'shapeRecord',
    fallback: LEGACY_MEMBER_FALLBACK,
    actualValue,
    source,
    message:
      `${WARN_ACTION}：组 ${groupKey || '(unknown)'} 的 memberCount 缺失，` +
      `已按常量兜底为 ${LEGACY_MEMBER_FALLBACK}（resource=${resource} role=${role}）。` +
      `兜底值不是真实人数，请检查该组的 groups / designatedMembers / groupMembers 三处数据。`,
    hint:
      '排查顺序：① 该组记录是否存在；② groups.memberCount 是否被某次迁移清空；' +
      '③ 该组席位字段（ownerId/designId/...）是否齐全。修复后调用 engine.recalcMemberCount(code) 回填。',
    at: new Date().toISOString(),
  };
}

/**
 * 投递告警。默认走 console.warn；若上层传了 onWarn 回调（engine 注入的审计通道），
 * 则交给回调，由它决定写审计还是别的去处。
 *
 * 【为什么默认是 console.warn 而不是 audit】
 * shapeRecord 不持有 engine，拿不到 audit；且列表请求逐行触发，直接写审计会污染
 * audit 集合（现有测试大量按 audit.action 计数断言）。默认打日志是安全的，
 * 需要落审计时由 engine 显式注入 onWarn。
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
 * 一步完成：判断去重 → 组装 → 投递。
 *
 * @param {object} p 见 buildWarning，另可带 onWarn 与 now
 * @returns {object|null} 投递了则返回 warning，被去重则返回 null
 */
export function warnIfMissing(p) {
  const { groupKey, onWarn, now } = p;
  if (!shouldWarn(groupKey, 'shapeRecord', now)) return null;
  const w = buildWarning(p);
  emitWarning(w, onWarn);
  return w;
}
