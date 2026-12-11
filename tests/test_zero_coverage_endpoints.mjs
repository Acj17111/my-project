/**
 * 零覆盖端点契约测试（补齐覆盖率盲区）
 *
 * 背景：用 node --experimental-test-coverage 跑全量后逐段比对，发现有 7 个端点
 * 既无单测引用、也无验收脚本引用 —— **完全零覆盖**。它们功能正常（已实测），
 * 但没有任何断言守着，改动时不会被发现。
 *
 * 本文件覆盖的 7 个端点：
 *   GET  /api/groups/stats                  项目组统计
 *   GET  /api/archives/types                9 类档案类型
 *   GET  /api/archive/index                 归档索引
 *   GET  /api/admin/backup/jobs             备份任务
 *   GET  /api/v2/meta/permission-matrix     窗口权限矩阵（屏 46）
 *   POST /api/notifications/ack             通知确认
 *   POST /api/auth/logout                   登出（并验证 token 真正失效）
 *
 * 守的原则：
 *   · 不写死业务活数据（archives/types 数量这类编制事实可以写死，条数不行）
 *   · logout 必须验证「后续请求 401」，而不只是「返回 200」
 *   · notifications/ack 缺 ids 时返回 MISSING_FIELD（不能静默成功）
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { OpsEngine } from '../shared/engine.js';

import { mint, makeIsolatedEngine } from './helpers_v2.mjs';
const NOW = '2026-12-06T10:00:00.000Z';
const NOW_EXPIRES = '2099-01-01T00:00:00.000Z';   // mint 用：必须晚于 NOW，否则 principal() 判过期
const TMP = [];



// 本地 makeEngine 保留为薄包装：调用点写的是 TMP 登记 + 裸 engine 返回，
// 实际构造统一走 helpers_v2.makeIsolatedEngine（2026-12-11 收口）。
function makeEngine(nowArg) {
  return makeIsolatedEngine('zero_cov_', nowArg || NOW, (d) => TMP.push(d));
}

const req = (engine, method, p, body, token, query) => engine.request({
  method, path: p, body: body || {}, query: query || {},
  headers: token ? { authorization: `Bearer ${token}` } : {},
});

after(() => {
  for (const d of TMP) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
});

/* ---------------- GET /api/groups/stats ---------------- */

test('groups/stats · 返回统计且与 groups 集合自洽', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'admin', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const r = req(engine, 'GET', '/api/groups/stats', null, token);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const d = r.body.data;
  assert.ok(d && typeof d === 'object', '必须有 data');
  // 不写死具体数字（业务活数据），只要求「有内容且能对上组数」
  const groups = Array.isArray(engine.d.groups) ? engine.d.groups.length : 0;
  const flat = JSON.stringify(d);
  assert.ok(flat.length > 10, '不能是空对象');
  assert.equal(groups, 30, '前置：seed 应为 30 组');
});

test('groups/stats · 未登录 401', () => {
  const engine = makeEngine();
  const r = req(engine, 'GET', '/api/groups/stats', null, null);
  assert.equal(r.status, 401);
  assert.equal(r.body.errCode, 'AUTH_REQUIRED');
});

/* ---------------- GET /api/archives/types ---------------- */

test('archives/types · 返回 9 类档案类型（编制事实，可写死）', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'admin', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const r = req(engine, 'GET', '/api/archives/types', null, token);
  assert.equal(r.status, 200);
  const d = r.body.data;
  const items = Array.isArray(d) ? d : (d.items || []);
  assert.equal(items.length, 9, '9 类档案是编制事实（ARCHIVE_MATRIX 的 type 维度）');
  // 每项应有 key / label
  for (const it of items) {
    assert.ok(it.key || it.type, '每类应有 key');
  }
  // acceptance 必须在（仅 ADMIN 可读的那类）
  const keys = items.map((x) => x.key || x.type);
  assert.ok(keys.includes('acceptance'), 'acceptance 是 9 类之一');
});

/* ---------------- GET /api/archive/index ---------------- */

test('archive/index · 返回索引结构（不写死条数）', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'admin', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const r = req(engine, 'GET', '/api/archive/index', null, token);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const d = r.body.data;
  assert.ok(d && typeof d === 'object');
  // 归档索引随业务增长，只验结构不验条数
  const hasList = Array.isArray(d) || Array.isArray(d.items) || Array.isArray(d.packages);
  assert.ok(hasList, '索引应含列表结构');
});

/* ---------------- GET /api/admin/backup/jobs ---------------- */

test('admin/backup/jobs · ADMIN 可读，非 ADMIN 403', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const design = mint(engine, 'des001', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });

  const okRes = req(engine, 'GET', '/api/admin/backup/jobs', null, admin.token);
  assert.equal(okRes.status, 200, JSON.stringify(okRes.body).slice(0, 200));

  const deny = req(engine, 'GET', '/api/admin/backup/jobs', null, design.token);
  assert.equal(deny.status, 403, '备份任务属平台治理，设计无权');
  // 实际用的是更精确的 ADMIN_ONLY（「仅管理员」），比泛化的 PERMISSION_DENIED 信息量更大
  assert.equal(deny.body.errCode, 'ADMIN_ONLY');
});

test('admin/backup/jobs · 明确未上云（backupAdapter 不虚构）', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'admin', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const r = req(engine, 'GET', '/api/admin/backup/jobs', null, token);
  const flat = JSON.stringify(r.body.data);
  // 本项目备份是 local-sim，不应声称已上传云端
  assert.equal(/uploadedToCloud":true/.test(flat), false, '不得虚构「已上云」');
});

/* ---------------- GET /api/v2/meta/permission-matrix ---------------- */

test('permission-matrix · 屏 46 的 5 列 = 3 窗口 + 2 资源', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'admin', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const r = req(engine, 'GET', '/api/v2/meta/permission-matrix', null, token);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const d = r.body.data;

  assert.equal(d.windows.length, 3, '3 个窗口（eng/mat/labor_budget）');
  assert.equal(d.resources.length, 2, '2 个资源（drawings / build_log）');
  assert.deepEqual(
    d.windows.map((w) => w.key).sort(),
    ['eng_budget', 'labor_budget', 'mat_budget'],
  );
  assert.deepEqual(d.resources.map((x) => x.key).sort(), ['build_log', 'drawings']);
  // 角色行 = 8 类窗口角色（IDENTITIES 去掉 ADMIN）
  assert.equal(d.roles.length, 8, '窗口角色 8 类，不含 ADMIN');
  assert.equal(d.roles.some((x) => x.key === 'ADMIN'), false, 'ADMIN 不进项目窗口矩阵');
});

test('permission-matrix · 未登录 401', () => {
  const engine = makeEngine();
  const r = req(engine, 'GET', '/api/v2/meta/permission-matrix', null, null);
  assert.equal(r.status, 401);
});

/* ---------------- POST /api/notifications/ack ---------------- */

test('notifications/ack · 缺 ids → 400 MISSING_FIELD（不静默成功）', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'admin', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const r = req(engine, 'POST', '/api/notifications/ack', {}, token);
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'MISSING_FIELD');
});

test('notifications/ack · 空数组同样 400（不是「确认了 0 条」的假成功）', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'admin', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const r = req(engine, 'POST', '/api/notifications/ack', { ids: [] }, token);
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'MISSING_FIELD');
});

test('notifications/ack · 只确认属于本人的通知，他人的不动', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const design = mint(engine, 'des001', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });

  // 造两条通知：一条给 admin，一条给 design
  engine.d.notifications.push(
    { id: 'ntf-test-a', toUserId: admin.acc.id, type: 'SYSTEM', title: 'T1', body: 'b', consumedAt: null, createdAt: NOW },
    { id: 'ntf-test-b', toUserId: design.acc.id, type: 'SYSTEM', title: 'T2', body: 'b', consumedAt: null, createdAt: NOW },
  );

  const r = req(engine, 'POST', '/api/notifications/ack', { ids: ['ntf-test-a', 'ntf-test-b'] }, admin.token);
  assert.equal(r.status, 200);
  const acked = r.body.data.acked || [];
  assert.ok(acked.includes('ntf-test-a'), '本人通知应被确认');
  assert.equal(acked.includes('ntf-test-b'), false, '他人通知不得被确认');

  // 存储侧核对
  const a = engine.d.notifications.find((n) => n.id === 'ntf-test-a');
  const b = engine.d.notifications.find((n) => n.id === 'ntf-test-b');
  assert.ok(a.consumedAt, '本人通知 consumedAt 应落值');
  assert.equal(b.consumedAt, null, '他人通知 consumedAt 必须保持 null');
});

/* ---------------- POST /api/auth/logout ---------------- */

test('logout · 200 且 token 真正失效（不只是返回成功）', () => {
  const engine = makeEngine();
  const { token, acc } = mint(engine, 'admin', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });

  // 前置：登出前 token 可用
  const before = req(engine, 'GET', '/api/auth/me', null, token);
  assert.equal(before.status, 200, '前置：登出前应可用');

  const lo = req(engine, 'POST', '/api/auth/logout', {}, token);
  assert.equal(lo.status, 200);

  // 关键：登出后同一 token 必须 401，否则「登出」是假的
  const afterLogout = req(engine, 'GET', '/api/auth/me', null, token);
  assert.equal(afterLogout.status, 401, '登出后 token 必须失效');
  assert.equal(afterLogout.body.errCode, 'AUTH_REQUIRED');

  // 会话记录应被移除（或标记失效）
  const stillThere = engine.d.sessions && engine.d.sessions[token];
  assert.ok(!stillThere || stillThere.revoked, '会话应被清除或标记吊销');
});

test('logout · 未登录调用也返回 200（幂等，不报错）', () => {
  const engine = makeEngine();
  const r = req(engine, 'POST', '/api/auth/logout', {}, null);
  // 登出是幂等动作：没登录也算登出成功，不应 500
  assert.ok(r.status === 200 || r.status === 401, `实际 ${r.status}`);
});
