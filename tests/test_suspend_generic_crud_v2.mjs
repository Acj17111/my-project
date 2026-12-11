/**
 * tests/test_suspend_generic_crud_v2.mjs
 * 停组闸门覆盖「通用 CRUD」的写路径（2026-12-11 修复的回归测试）
 *
 * ============================================================================
 * 一、这条测试防的是什么缺陷
 * ============================================================================
 * G-05 停组禁登的判据是「拒绝该组相关写操作」（项目护栏规则手册 G-05）。
 * 但通用 CRUD（engine.js 的 `for (const [resource, def] of Object.entries(RESOURCES))`
 * 循环）在此之前只做了三件事：
 *   ① requireAuth（角色权限）
 *   ② 必填字段校验
 *   ③ PROJECT_OUT_OF_SCOPE（项目范围）
 * **没有停组判断**。
 *
 * 后果（2026-12-11 实测确认）：
 *   POST /api/progress  {"projectId":"PG-002","node":"x"}  → 200 并落库 prg-006
 *   POST /api/materials {"projectId":"PG-002","name":"x"}  → 200 并落库 mat-006
 * 也就是说停组期间仍能新建施工进度与材料。而同一资源的专用端点
 * （GET 4562/4566、PUT 4595/4604）都有该判断 —— 是遗漏，不是设计取舍。
 *
 * ============================================================================
 * 二、修复内容
 * ============================================================================
 * 在通用 CRUD 的 POST / PUT / DELETE 三条写路径各加一道判：
 *   const ref = this.resolveProjectRef(<body.projectId | row.projectId>);
 *   if (ref && SuspendGuard.isGroupSuspended(this.d, ref.groupCode)) → 403 GROUP_SUSPENDED
 *
 * 三个刻意的设计选择，各有专门断言：
 *   ① **只对绑 projectId 的资源生效** —— projects / customers 没有「组」概念，
 *      不能拿业务参数去猜一个组来判停组。
 *   ② **顺序：先 PROJECT_OUT_OF_SCOPE 再 GROUP_SUSPENDED** —— 反过来的话，
 *      一个完全无关的组也能探出「它是否被停组」，泄露组状态。
 *   ③ **三条路径都要判** —— 只判 POST 的话，停组期间仍能改、能删已有记录，
 *      冻结形同虚设。
 *
 * ============================================================================
 * 三、为什么用隔离引擎而不是打真服务
 * ============================================================================
 * 停组要改数据。打真服务会让每次跑测试都留下 suspendedAt/resumedAt 污染。
 * 用 makeIsolatedEngine（临时 dataDir）在内存里造出「已停组」状态，
 * 既真实走了 route() 的完整分发，又不碰云端。
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { isGroupSuspended } from '../shared/suspend_guard.js';
import { makeIsolatedEngine } from './helpers_v2.mjs';

const NOW = '2026-12-11T03:00:00.000Z';
const TMP_DIRS = [];

function makeEngine() {
  return makeIsolatedEngine('suspend_crud_', NOW, (d) => TMP_DIRS.push(d));
}

after(() => {
  for (const d of TMP_DIRS) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

/**
 * 会话令牌直写（与 test_traffic_suspend_v2 同一手法：不走登录端点）。
 * expiresAt 必须晚于固定时钟 NOW，否则 principal() 判过期。
 */
function mint(engine, userId) {
  const acc = engine.d.groupAccounts.find((a) => a.id === userId)
    || engine.d.users.find((u) => u.id === userId);
  assert.ok(acc, `seed 里应有账号 ${userId}`);
  const token = `tok-${userId}`;
  engine.d.sessions[token] = {
    userId: acc.id,
    createdAt: '2026-12-01T00:00:00.000Z',
    expiresAt: '2030-01-01T00:00:00.000Z',
  };
  return token;
}

/** 组对象 */
function groupOf(engine, code) {
  return (engine.d.groups || []).find((g) => String(g.code) === String(code));
}

/** 把某组置为停组态（直接改数据，不经端点 —— 本文件测的是写路径不是停组端点） */
function suspendDirectly(engine, code) {
  const g = groupOf(engine, code);
  assert.ok(g, `找不到组 ${code}`);
  g.groupStatus = 'SUSPENDED';
  g.suspendedAt = NOW;
  engine.rebuildV2();
  assert.equal(isGroupSuspended(engine.d, code), true, `前置：${code} 应处于停组态`);
}

/**
 * 发请求。用 engine.request()（不是 route()）—— 它负责把 token 解析成 principal。
 * @returns {{status:number, body:object}}
 */
function req(engine, method, path, token, body) {
  return engine.request({
    method, path,
    query: {}, body: body === undefined ? {} : body,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

/* ==========================================================================
 * 第 1 组 · POST（新建）—— 这是最初发现的缺陷
 * ======================================================================== */

const POST_RESOURCES = [
  { name: 'progress',  body: { projectId: 'PG-001', node: '节点A' } },
  { name: 'materials', body: { projectId: 'PG-001', name: '材料A' } },
  { name: 'budgets',   body: { projectId: 'PG-001', category: '预算A' } },
  { name: 'warranty',  body: { projectId: 'PG-001', item: '维保项A' } },
  { name: 'messages',  body: { projectId: 'PG-001', content: '留言A' } },
];

for (const r of POST_RESOURCES) {
  test(`POST /api/${r.name}：组已停组 → 403 GROUP_SUSPENDED（不落库）`, () => {
    const engine = makeEngine();
    const admin = mint(engine, 'usr-admin');
    suspendDirectly(engine, 'PG-001');

    const before = (engine.d[r.name] || []).length;
    const res = req(engine, 'POST', `/api/${r.name}`, admin, r.body);

    assert.equal(res.status, 403, `${r.name} 应被停组拦住，实际 ${res.status}`);
    assert.equal(res.body && res.body.errCode, 'GROUP_SUSPENDED',
      `errCode 应为 GROUP_SUSPENDED，实际 ${res.body && res.body.errCode}`);
    // 关键：不得落库
    assert.equal((engine.d[r.name] || []).length, before,
      `${r.name} 在停组下不得新增记录`);
  });

  test(`POST /api/${r.name}：组未停组 → 正常创建（修复不得误伤正常路径）`, () => {
    const engine = makeEngine();
    const admin = mint(engine, 'usr-admin');
    assert.equal(isGroupSuspended(engine.d, 'PG-001'), false, '前置：PG-001 未停组');

    const before = (engine.d[r.name] || []).length;
    const res = req(engine, 'POST', `/api/${r.name}`, admin, r.body);

    assert.equal(res.status, 200, `${r.name} 未停组时应能创建，实际 ${res.status} ${res.body && res.body.errCode}`);
    assert.equal((engine.d[r.name] || []).length, before + 1, `${r.name} 应新增 1 条`);
  });
}

/* ==========================================================================
 * 第 2 组 · PUT / DELETE（改、删已有记录）
 *
 * 【重要的选择：PUT 必须挑「没有专用段」的资源】
 * progress / materials 的 `PUT /api/{res}/{id}` 在专用段就 return 了
 * （engine.js:4598 hitProgress、4747 hitMaterial），那里**本来就有**停组判断，
 * 根本走不到通用 CRUD。
 *
 * 第一版我拿 progress 测 PUT，反向验证时「移除通用 CRUD 的停组判断，测试却全绿」
 * 才发现的 —— 那条测试通过是因为**别的代码**在起作用，属空测试。
 * 现在改用 budgets / warranty / messages：它们的 PUT 没有专用段，真走通用 CRUD。
 * ======================================================================== */

const PUT_RESOURCES = [
  { name: 'budgets',  create: { projectId: 'PG-001', category: '预算类' }, patch: { note: '改后备注' } },
  { name: 'warranty', create: { projectId: 'PG-001', item: '维保项' },     patch: { note: '改后备注' } },
  { name: 'messages', create: { projectId: 'PG-001', content: '原始留言' }, patch: { content: '改后留言' } },
];

for (const r of PUT_RESOURCES) {
  test(`PUT /api/${r.name}/{id}：组已停组 → 403 GROUP_SUSPENDED（不改数据）`, () => {
    const engine = makeEngine();
    const admin = mint(engine, 'usr-admin');

    const created = req(engine, 'POST', `/api/${r.name}`, admin, r.create);
    assert.equal(created.status, 200, `前置：应先能创建，实际 ${created.status} ${created.body && created.body.errCode}`);
    const id = created.body.data.item.id;
    const before = JSON.parse(JSON.stringify((engine.d[r.name] || []).find((x) => x.id === id)));

    suspendDirectly(engine, 'PG-001');
    const res = req(engine, 'PUT', `/api/${r.name}/${id}`, admin, r.patch);

    assert.equal(res.status, 403, `应 403，实际 ${res.status} ${res.body && res.body.errCode}`);
    assert.equal(res.body.errCode, 'GROUP_SUSPENDED');

    // 数据逐字段未变
    const after = (engine.d[r.name] || []).find((x) => x.id === id);
    for (const k of Object.keys(r.patch)) {
      assert.deepEqual(after[k], before[k], `${r.name}.${k} 不得被改`);
    }
  });
}

test('DELETE /api/progress/{id}：组已停组 → 403 GROUP_SUSPENDED（不删数据）', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'usr-admin');

  const created = req(engine, 'POST', '/api/progress', admin, { projectId: 'PG-001', node: '待删节点' });
  assert.equal(created.status, 200);
  const id = created.body.data.item.id;

  suspendDirectly(engine, 'PG-001');
  const res = req(engine, 'DELETE', `/api/progress/${id}`, admin);
  assert.equal(res.status, 403, `应 403，实际 ${res.status}`);
  assert.equal(res.body.errCode, 'GROUP_SUSPENDED');

  // 记录必须还在
  assert.ok((engine.d.progress || []).some((x) => x.id === id),
    '停组下不得删除已有记录 —— 否则冻结形同虚设');
});

test('DELETE /api/materials/{id}：组已停组 → 403（材料同口径）', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'usr-admin');

  const created = req(engine, 'POST', '/api/materials', admin, { projectId: 'PG-001', name: '待删材料' });
  assert.equal(created.status, 200);
  const id = created.body.data.item.id;

  suspendDirectly(engine, 'PG-001');
  const res = req(engine, 'DELETE', `/api/materials/${id}`, admin);
  assert.equal(res.status, 403);
  assert.equal(res.body.errCode, 'GROUP_SUSPENDED');
  assert.ok((engine.d.materials || []).some((x) => x.id === id), '记录必须还在');
});

/* ==========================================================================
 * 第 3 组 · 边界：不绑 projectId 的资源不受影响
 * ======================================================================== */

test('POST /api/customers：不绑 projectId → 停组不影响（无组概念）', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'usr-admin');
  // 把一个组停掉，但 customers 没有组归属
  suspendDirectly(engine, 'PG-001');

  const res = req(engine, 'POST', '/api/customers', admin, { name: '客户A' });
  assert.equal(res.status, 200,
    `customers 无 projectId，不应被停组拦（实际 ${res.status} ${res.body && res.body.errCode}）`);
});
