/**
 * tests/test_user_review_v2.mjs · 用户审核端点 POST /api/admin/users/{id}/review 的单元测试
 *
 * 锁定 shared/engine.js 的两处逻辑：
 *
 * ① L7790–7792 · status 校验
 *   const status = String(body.status || '').toUpperCase();
 *   if (!['APPROVED', 'REJECTED'].includes(status)) return ctx.fail(400, 'INVALID_STATUS', '审核结果仅支持 APPROVED / REJECTED');
 *   口径：只接受 APPROVED / REJECTED（大小写不敏感，toUpperCase 归一化）；
 *         其它值（含空/缺失/非字符串）一律 400 INVALID_STATUS，不写任何字段。
 *
 * ② L7794 · projectIds filter 逻辑
 *   if (status === 'APPROVED' && Array.isArray(body.projectIds))
 *     u.projectIds = body.projectIds.filter((x) => this.d.projects.some((p2) => p2.id === x));
 *   口径：只在「APPROVED + projectIds 是数组」时执行；
 *         只保留「存在于 d.projects 的 id」（不存在的被过滤掉）；不传/非数组 → 保持原值。
 *
 * 测试都跑在 makeEngine 的隔离临时 dataDir 上（不碰 data/store.json 与工作区）。
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeEngine, req, mint, artifactSnapshot, artifactRestore } from './helpers_v2.mjs';

const { engine } = makeEngine('user_review_');

let snap = null;
before(() => { snap = artifactSnapshot(); });
after(() => { artifactRestore(snap); });

const tAdmin = mint(engine, 'admin').token;
const tOwner = mint(engine, 'owner').token;

/** 每个用例用新的幂等键，避免幂等缓存把上一次响应重放成假通过。 */
let seq = 0;
const keys = () => ({ 'idempotency-key': `urf-${++seq}` });

const PG = 'prj-001';

/** 取 d.users 里的一个用户（review 的目标）。测试只在隔离引擎上跑，可以放心改。 */
function userOf(id) {
  const u = engine.d.users.find((x) => x.id === id);
  assert.ok(u, `seed 里应有用户 ${id}`);
  return u;
}

/** 调 review 端点（ADMIN 身份）。 */
function review(uid, body, token = tAdmin) {
  return req(engine, 'POST', `/api/admin/users/${uid}/review`, body, token);
}

/* ==========================================================================
 * 一、status 校验（L7790–L7792）
 * ======================================================================== */

test('status 校验 · APPROVED 通过：200，状态写入 APPROVED', () => {
  const u = userOf('usr-design');
  u.status = 'PENDING';
  const r = review(u.id, { status: 'APPROVED' });
  assert.equal(r.status, 200, `APPROVED 应 200，实得 ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  assert.equal(r.body.data.user.status, 'APPROVED');
  assert.equal(u.status, 'APPROVED');
});

test('status 校验 · REJECTED 通过：200，状态写入 REJECTED', () => {
  const u = userOf('usr-design');
  u.status = 'PENDING';
  const r = review(u.id, { status: 'REJECTED' });
  assert.equal(r.status, 200, `REJECTED 应 200，实得 ${r.status}`);
  assert.equal(u.status, 'REJECTED');
});

test('status 校验 · 小写 approved / rejected 被 toUpperCase 归一化后放行', () => {
  const u = userOf('usr-design');
  for (const [raw, want] of [['approved', 'APPROVED'], ['rejected', 'REJECTED'], ['Approved', 'APPROVED'], ['rEjected', 'REJECTED']]) {
    const r = review(u.id, { status: raw });
    assert.equal(r.status, 200, `${raw} 应归一化为 ${want} 后 200，实得 ${r.status}`);
    assert.equal(u.status, want, `${raw} → ${want}`);
  }
});

test('status 校验 · 非法值（PENDING/DELETE/数字等）→ 400 INVALID_STATUS，且不写状态', () => {
  const u = userOf('usr-design');
  u.status = 'PENDING';
  for (const bad of ['PENDING', 'DELETE', 'APPROVE', '1', 123, true, 'APPROVED ']) {
    const r = review(u.id, { status: bad });
    assert.equal(r.status, 400, `status=${JSON.stringify(bad)} 应 400 INVALID_STATUS，实得 ${r.status}`);
    assert.equal(r.body.errCode, 'INVALID_STATUS', `status=${JSON.stringify(bad)} 应 INVALID_STATUS`);
    assert.equal(u.status, 'PENDING', `status=${JSON.stringify(bad)} 被拒后不得改写 u.status`);
  }
});

test('status 校验 · 空 / 缺失 / null / undefined → 400 INVALID_STATUS', () => {
  const u = userOf('usr-design');
  u.status = 'PENDING';
  for (const body of [{}, { status: '' }, { status: null }, { status: undefined }, { status: 0 }]) {
    const r = review(u.id, body);
    // JSON.stringify 会丢弃值为 undefined 的键（{ status: undefined } → "{}"），
    // 与缺失（{}）在消息里会显示成同一个 body={} —— 这里补标出 undefined 键，便于区分。
    const hasUndef = Object.prototype.hasOwnProperty.call(body, 'status') && body.status === undefined;
    const tag = `${JSON.stringify(body)}${hasUndef ? ' (status=undefined)' : ''}`;
    assert.equal(r.status, 400, `body=${tag} 应 400 INVALID_STATUS，实得 ${r.status}`);
    assert.equal(r.body.errCode, 'INVALID_STATUS');
    assert.equal(u.status, 'PENDING', '被拒后不得改写 u.status');
  }
});

test('status 校验 · 非 ADMIN 调 review → 403 ADMIN_ONLY（前置权限先于 status 判定）', () => {
  const u = userOf('usr-design');
  u.status = 'PENDING';
  const r = review(u.id, { status: 'APPROVED' }, tOwner);
  assert.equal(r.status, 403, `非 ADMIN 应 403，实得 ${r.status}`);
  assert.equal(r.body.errCode, 'ADMIN_ONLY');
  assert.equal(u.status, 'PENDING', '被拒后不得改写 u.status');
});

test('status 校验 · 不存在的用户 → 404 NOT_FOUND（在 status 校验之前）', () => {
  const r = review('usr-not-exist', { status: 'APPROVED' });
  assert.equal(r.status, 404, `不存在用户应 404，实得 ${r.status}`);
  assert.equal(r.body.errCode, 'NOT_FOUND');
});

/* ==========================================================================
 * 二、projectIds filter 逻辑（L7794）
 * ======================================================================== */

test('filter · APPROVED + 合法 id：保留在 d.projects 里的 id', () => {
  const u = userOf('usr-design');
  u.projectIds = [];
  const r = review(u.id, { status: 'APPROVED', projectIds: [PG] });
  assert.equal(r.status, 200);
  assert.deepEqual(u.projectIds, [PG], '合法 id 应被保留');
  assert.deepEqual(r.body.data.user.projectIds, [PG]);
});

test('filter · 不存在的 id 被过滤掉：projectIds 只保留 d.projects 中有的', () => {
  const u = userOf('usr-design');
  u.projectIds = [];
  const r = review(u.id, { status: 'APPROVED', projectIds: [PG, 'prj-not-exist', 'PG-999'] });
  assert.equal(r.status, 200);
  assert.deepEqual(u.projectIds, [PG], '不存在的 id 必须被 filter 掉，只留下 prj-001');
});

test('filter · 混合存在/不存在：存在的保留、不存在的删除', () => {
  const u = userOf('usr-design');
  const r = review(u.id, { status: 'APPROVED', projectIds: ['prj-001', 'nope-1', 'prj-002', 'nope-2'] });
  assert.equal(r.status, 200);
  assert.deepEqual(u.projectIds, ['prj-001', 'prj-002'], '只保留存在的 prj-001 / prj-002');
});

test('filter · 全部不存在 → projectIds 变空数组', () => {
  const u = userOf('usr-design');
  u.projectIds = ['prj-001'];
  const r = review(u.id, { status: 'APPROVED', projectIds: ['nope-1', 'nope-2'] });
  assert.equal(r.status, 200);
  assert.deepEqual(u.projectIds, [], '全部不存在时 projectIds 应为空数组');
});

test('filter · 空数组 → projectIds 置空（APPROVED + 是数组 → 执行 filter，结果 []）', () => {
  const u = userOf('usr-design');
  u.projectIds = ['prj-001'];
  const r = review(u.id, { status: 'APPROVED', projectIds: [] });
  assert.equal(r.status, 200);
  assert.deepEqual(u.projectIds, [], '传空数组时 projectIds 被清空');
});

test('filter · 非数组（字符串/null/缺省）→ 不执行 filter，projectIds 保持原值', () => {
  const u = userOf('usr-design');
  for (const projectIds of ['prj-001', null, undefined, 123, { a: 1 }]) {
    u.projectIds = ['prj-001'];
    const body = { status: 'APPROVED' };
    if (projectIds !== undefined) body.projectIds = projectIds;
    const r = review(u.id, body);
    assert.equal(r.status, 200, `projectIds=${JSON.stringify(projectIds)} 应 200，实得 ${r.status}`);
    assert.deepEqual(u.projectIds, ['prj-001'], `projectIds 非数组时保持原值（实际 ${JSON.stringify(projectIds)}）`);
  }
});

test('filter · 重复 id：filter 不去重，重复项保留', () => {
  const u = userOf('usr-design');
  const r = review(u.id, { status: 'APPROVED', projectIds: [PG, PG] });
  assert.equal(r.status, 200);
  assert.deepEqual(u.projectIds, [PG, PG], 'filter 不做去重：重复的合法 id 保留两次');
});

test('filter · REJECTED + projectIds → 不执行 filter，projectIds 不变', () => {
  const u = userOf('usr-design');
  u.projectIds = ['prj-001'];
  const r = review(u.id, { status: 'REJECTED', projectIds: ['prj-002', 'nope-x'] });
  assert.equal(r.status, 200);
  assert.deepEqual(u.projectIds, ['prj-001'], 'REJECTED 不写 projectIds，保持原值');
});

test('filter · 执行 filter 的前提：status=APPROVED 且 projectIds 为数组（缺任一不写）', () => {
  const u = userOf('usr-design');
  // 前提①：status 不是 APPROVED → 不写
  u.projectIds = ['prj-001'];
  let r = review(u.id, { status: 'REJECTED', projectIds: ['prj-002'] });
  assert.equal(r.status, 200);
  assert.deepEqual(u.projectIds, ['prj-001'], '非 APPROVED 不写 projectIds');

  // 前提②：projectIds 非数组 → 不写
  u.projectIds = ['prj-001'];
  r = review(u.id, { status: 'APPROVED', projectIds: 'prj-002' });
  assert.equal(r.status, 200);
  assert.deepEqual(u.projectIds, ['prj-001'], 'projectIds 非数组不写');

  // 两者都满足 → 写
  u.projectIds = ['prj-001'];
  r = review(u.id, { status: 'APPROVED', projectIds: ['prj-002'] });
  assert.equal(r.status, 200);
  assert.deepEqual(u.projectIds, ['prj-002'], 'APPROVED + 数组 → 执行 filter 并写入');
});

test('filter · 返回的 user 对象带 projectIds（publicUser 展开）', () => {
  const u = userOf('usr-design');
  const r = review(u.id, { status: 'APPROVED', projectIds: ['prj-002'] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.user.projectIds, ['prj-002']);
});
