/**
 * shared/suspend_guard.js · 停组禁登判定（M4 · 阶段 1 · 屏 41「未签约 · 停组与禁登」）
 *
 * 纯函数模块：不 import engine / cloud_store、不持有状态、不落盘、不加依赖。
 * 只读传入的数据对象 d（即引擎的 store.data），用于判定：
 *   - 某个项目组是否处于停组禁登状态
 *   - 某账号是否因「全部所属组停组」而应被禁登
 *
 * 背景：材料合同 / 劳务协议任一未签约 → 到点自动 STOP → 该组进入 SUSPENDED（停组禁登）。
 * 停组由后续自动规则写入 groups.status / groupStatus；本模块只负责「读取判定」，不负责写入。
 *
 * 设计取舍（团队 lead 裁决）：仅当账号「全部」所属组都停组时才禁登；部分停组仍允许登录。
 * 原因：设计/监理/材料等账号是 ~10 个账号轮转服务 30 组，一个组停了不能连带禁掉该账号
 * 服务其他正常组的能力——避免把单组问题扩散成平台级故障。
 */

/** 组的当前状态：优先 groupStatus（运行时推进写入），回退 status（种子预置）；统一大写便于比较。 */
function groupStateOf(g) {
  if (!g) return '';
  return String(g.groupStatus || g.status || '').toUpperCase();
}

/**
 * 该组是否处于停组禁登状态。
 * @param {object} d 引擎数据（含 groups 集合）
 * @param {string} groupId 组 code（如 'PG-001'）或组 id
 * @returns {boolean} 组不存在 → false（避免把「查不到组」误判为停组而误伤）
 */
export function isGroupSuspended(d, groupId) {
  if (!d || !groupId) return false;
  const g = (Array.isArray(d.groups) ? d.groups : []).find(
    (x) => String(x.code) === String(groupId) || String(x.id) === String(groupId),
  );
  if (!g) return false;
  return groupStateOf(g) === 'SUSPENDED';
}

/**
 * 账号是否「全部」所属组都已停组（→ 应禁登）。
 * 无组归属（如平台管理员、纯演示账号）返回 false：不因停组而禁登。
 * @param {object} d 引擎数据
 * @param {object} user 账号对象（读取其 groupIds）
 * @returns {boolean}
 */
export function isUserAllGroupsSuspended(d, user) {
  if (!d || !user) return false;
  const gids = Array.isArray(user.groupIds) ? user.groupIds : [];
  // 关键：空数组的 every() 恒为 true，必须先短路，否则「无组归属账号」会被误禁登
  if (!gids.length) return false;
  return gids.every((gid) => isGroupSuspended(d, gid));
}

/**
 * v2 的 projectId 即 groupCode：把 projectId（组 code 或组 id）归一化为组 code。
 * @param {object} d 引擎数据
 * @param {string} projectId 组 code 或组 id
 * @returns {string|null} 组不存在返回 null
 */
export function groupOfProject(d, projectId) {
  if (!d || !projectId) return null;
  const g = (Array.isArray(d.groups) ? d.groups : []).find(
    (x) => String(x.code) === String(projectId) || String(x.id) === String(projectId),
  );
  return g ? String(g.code) : null;
}
