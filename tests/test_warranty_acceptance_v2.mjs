/**
 * 屏 20 · 竣工验收 · 质保起算 —— 两个端点的契约测试
 *
 *   GET  /api/warranty?projectId=      维保清单（daysLeft 为准的展示态 + summary）
 *   POST /api/v2/acceptance/sign       验收签署 → 组 ACTIVE→COMPLETED → 质保自动起算
 *
 * 本文件守的四条硬约束：
 *   R1 projectId 双写口径：入参吃 PG-001 也吃 prj-001，存储层永远是 prj-001（存量一行不改）。
 *   R2 daysLeft 是唯一过期判据：存量 status 恒为「维保中」，展示态必须按 until 重算，
 *      否则永远不会出现过期项。expiring 定义 = 0 ≤ daysLeft ≤ 90（含 90，端点常量唯一真源）。
 *   R3 签署前置顺序：组存在 404 → 停组 403 → 权限 403 → 已签署 409 → 非施工中 409。
 *      「已签署」先于「非施工中」：签署本身就把组推到 COMPLETED，否则第二次签永远报错口径不对。
 *   R4 v1 兼容：`GET /api/warranty?size=200`（无 projectId，v1 演示账号）必须仍走 v1 通用 CRUD。
 *
 * 时间一律注入固定 now（2026-12-06T10:00:00Z），daysLeft 与质保到期日才是确定值——
 * 用真实时钟写「+30 天」的断言，会在跨零点/闰年的那天开始偶发失败。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';

import { mint, makeIsolatedEngine } from './helpers_v2.mjs';
const NOW = '2026-12-06T10:00:00.000Z';
const NOW_EXPIRES = '2099-01-01T00:00:00.000Z';   // mint 用：必须晚于 NOW，否则 principal() 判过期
const TODAY = '2026-12-06';

const TMP_DIRS = [];



// 本地 makeEngine 保留为薄包装：调用点写的是 TMP_DIRS 登记 + 裸 engine 返回，
// 实际构造统一走 helpers_v2.makeIsolatedEngine（2026-12-11 收口）。
function makeEngine(nowArg) {
  return makeIsolatedEngine('war_acc_v2_', nowArg || NOW, (d) => TMP_DIRS.push(d));
}

const req = (engine, method, p, token, body, query, headers) => engine.request({
  method, path: p, body: body || {}, query: query || {},
  headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(headers || {}) },
});
const GET = (engine, p, token, query) => req(engine, 'GET', p, token, {}, query);
const POST = (engine, p, token, body, query, headers) => req(engine, 'POST', p, token, body || {}, query, headers);

const lastAudit = (engine) => engine.d.audit[engine.d.audit.length - 1];
const archivesOf = (engine, type) => engine.d.archives.filter((a) => a.type === type);

/**
 * 造一份「竣工验收单附件」夹具，返回 fileId（签署端点现在 fileId 必填）。
 *
 * 【为什么不走 POST /api/files/upload】那条路会把二进制真落盘到
 * <ROOT>/archive/files/<attId>.pdf，而本文件没有 artifactSnapshot 兜底 ——
 * 跑一次测试就在仓库里留一堆孤儿文件。所以直接写 d.attachments + 重建运行时索引
 * （与 tests/test_seal_v2.mjs 造附件夹具同一做法）：attachmentsById / fileVisible
 * 读的就是这份数据，字段形状与真实上传（engine.js 的 /api/files/upload）一致。
 *
 * ownerId 必须给签署人自己：fileVisible 的默认规则是「refType 为空时只有上传者与 ADMIN 可见」。
 */
function attachFixture(engine, ownerId, id) {
  engine.d.attachments.push({
    id, fileName: `竣工验收单-${id}.pdf`, mime: 'application/pdf', size: 2048,
    diskKey: `${id}.pdf`, ownerId, projectId: 'PG-001', category: 'DOC',
    refType: null, refId: null, createdAt: NOW,
  });
  engine.buildRuntimeIndex();
  return id;
}

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

/* ==========================================================================
 * 一、GET /api/warranty（屏 20 维保卡）
 * ======================================================================== */

test('warranty · 本组成员：2 条存量，daysLeft/statusLabel 按 until 重算，summary 正确', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const r = GET(engine, '/api/warranty', own.token, { projectId: 'PG-001' });
  assert.equal(r.status, 200);
  const d = r.body.data;
  assert.equal(d.projectId, 'PG-001', 'projectId 归一为组 code');
  assert.equal(d.legacyProjectId, 'prj-001', '同时回传存储层的旧项目 id');
  assert.equal(d.items.length, 2);
  assert.deepEqual(d.summary, { total: 2, active: 2, expiring: 0, expired: 0 });

  for (const it of d.items) {
    assert.equal(it.until, '2031-11-03');
    // 2026-12-06 → 2031-11-03 = 1793 天（闰年已计入）
    assert.equal(it.daysLeft, 1793, 'daysLeft 必须由 until 与今天算出');
    // 落盘 status 恒为「维保中」，响应里 status 是按 daysLeft 重算的展示态
    assert.equal(it.status, 'ACTIVE');
    assert.equal(it.statusLabel, '维保中');
    assert.ok(it.contact);
  }
  assert.deepEqual(d.items.map((x) => x.id), ['war-001', 'war-002']);
});

test('warranty · 缺 projectId → 400 SCOPE_REQUIRED（组账号池没有「全平台维保」这种上下文）', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const r = GET(engine, '/api/warranty', own.token);
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'SCOPE_REQUIRED');
});

test('warranty · projectId 无效 → 400 SCOPE_REQUIRED', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const r = GET(engine, '/api/warranty', own.token, { projectId: 'PG-999' });
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'SCOPE_REQUIRED');
});

test('warranty · 非本组成员 → 403 NOT_GROUP_MEMBER', () => {
  const engine = makeEngine();
  // own002 是 PG-002 的业主，不在 PG-001 指定成员内
  const outsider = mint(engine, 'own002', { now: NOW, expiresAt: NOW_EXPIRES });
  const r = GET(engine, '/api/warranty', outsider.token, { projectId: 'PG-001' });
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'NOT_GROUP_MEMBER');
});

test('warranty · PG-001 与 prj-001 完全等价，且存量 projectId 不被改写', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const byCode = GET(engine, '/api/warranty', own.token, { projectId: 'PG-001' });
  const byLegacy = GET(engine, '/api/warranty', own.token, { projectId: 'prj-001' });
  assert.equal(byCode.status, 200);
  assert.equal(byLegacy.status, 200);
  assert.deepEqual(byLegacy.body.data, byCode.body.data, '两种入参必须归一到同一结果');
  assert.ok(engine.d.warranty.every((x) => x.projectId === 'prj-001'), '存量 projectId 不得被改写');
});

test('warranty · daysLeft 正负与 expiring/expired 归类（-10 / 30 / 100 天）', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const base = { projectId: 'prj-001', status: '维保中', contact: '400-800-0123', createdAt: NOW };
  engine.d.warranty.push(
    { id: 'war-exp', until: '2026-11-26', item: '已过期分项', ...base },   // -10 天
    { id: 'war-soon', until: '2027-01-05', item: '即将到期分项', ...base }, // +30 天
    { id: 'war-far', until: '2027-03-16', item: '远期分项', ...base },      // +100 天
  );

  const d = GET(engine, '/api/warranty', own.token, { projectId: 'PG-001' }).body.data;
  const byId = Object.fromEntries(d.items.map((x) => [x.id, x]));

  assert.equal(byId['war-exp'].daysLeft, -10);
  assert.equal(byId['war-exp'].status, 'EXPIRED');
  assert.equal(byId['war-exp'].statusLabel, '已过期');

  assert.equal(byId['war-soon'].daysLeft, 30);
  assert.equal(byId['war-soon'].status, 'EXPIRING');
  assert.equal(byId['war-soon'].statusLabel, '即将到期');

  assert.equal(byId['war-far'].daysLeft, 100);
  assert.equal(byId['war-far'].status, 'ACTIVE');
  assert.equal(byId['war-far'].statusLabel, '维保中');

  // 2 条存量（1793 天）也都还在 ACTIVE
  assert.deepEqual(d.summary, { total: 5, active: 3, expiring: 1, expired: 1 });

  // 排序：最紧急的在前（负数最前），远期排末尾
  assert.deepEqual(d.items.map((x) => x.id), ['war-exp', 'war-soon', 'war-far', 'war-001', 'war-002']);
});

test('warranty · expiring 边界钉死：90 天含在 EXPIRING，91 天回到 ACTIVE', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const base = { projectId: 'prj-001', status: '维保中', contact: '400-800-0123', createdAt: NOW };
  engine.d.warranty.push(
    { id: 'war-90', until: '2027-03-06', item: '整 90 天', ...base },
    { id: 'war-91', until: '2027-03-07', item: '整 91 天', ...base },
  );
  const byId = Object.fromEntries(
    GET(engine, '/api/warranty', own.token, { projectId: 'PG-001' }).body.data.items.map((x) => [x.id, x]),
  );
  assert.equal(byId['war-90'].daysLeft, 90);
  assert.equal(byId['war-90'].status, 'EXPIRING', '90 天（一个季度）仍算即将到期，含端点');
  assert.equal(byId['war-91'].daysLeft, 91);
  assert.equal(byId['war-91'].status, 'ACTIVE');
});

/* ==========================================================================
 * 二、POST /api/v2/acceptance/sign（屏 20 主操作）
 * ======================================================================== */

test('acceptance · 业主签 ACTIVE 组：200，组变 COMPLETED，质保 5 条自动起算', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  // 先确认「seed 预置的 acceptance 演示占位档案」不会把签署挡成 409（signedAt 为空即未签署）
  assert.ok(archivesOf(engine, 'acceptance').some((a) => a.projectId === 'PG-001' && !a.signedAt));

  const before = engine.d.warranty.length;
  const fileId = attachFixture(engine, own.acc.id, 'att-acc-001');
  const r = POST(engine, '/api/v2/acceptance/sign', own.token,
    { projectId: 'PG-001', note: '完工验收通过，起算质保', fileId });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const d = r.body.data;

  // ① 验收档案
  assert.ok(d.acceptance.id, '必须返回档案 id');
  assert.equal(d.acceptance.projectId, 'PG-001');
  assert.equal(d.acceptance.signedAt, NOW);
  assert.equal(d.acceptance.signedBy, own.acc.id);
  assert.equal(d.acceptance.note, '完工验收通过，起算质保');
  assert.equal(d.acceptance.opinion, 'ACCEPTED', '不传 opinion 默认 ACCEPTED（本端点语义即「通过」）');
  const arc = engine.d.archives.find((a) => a.id === d.acceptance.id);
  assert.ok(arc, '档案必须真的落库');
  assert.equal(arc.type, 'acceptance');
  assert.equal(arc.projectId, 'PG-001', '档案口径是组 code');
  assert.equal(arc.status, 'ARCHIVED');
  assert.equal(arc.signedAt, NOW);
  assert.equal(arc.source, 'ACCEPTANCE_SIGN');
  assert.equal(arc.createdBy, own.acc.id);
  assert.deepEqual(arc.fileIds, [fileId], '验收单附件必填：档案 fileIds 恒为 1 个元素');
  assert.equal(arc.opinion, 'ACCEPTED', '签署意见落进档案');
  assert.equal(engine.idx.attachmentsById.get(fileId).refId, arc.id, '附件要挂到本次验收档案上');

  // ② 组状态 ACTIVE → COMPLETED（PROJECT_TRANSITIONS 的合法边）
  assert.equal(d.group.groupStatus, 'COMPLETED');
  assert.equal(d.group.status, 'COMPLETED');
  assert.equal(d.group.statusLabel, '已竣工');
  assert.equal(d.group.completedAt, NOW);
  const g = engine.d.groups.find((x) => x.code === 'PG-001');
  assert.equal(g.groupStatus, 'COMPLETED');
  assert.equal(g.completedAt, NOW, '组级竣工时间要落库（A7 封存计时起点）');
  // 封存计时唯一计时源：flowStates.completedAt 必须双写
  const st = engine.d.flowStates.find((x) => x.projectId === 'PG-001');
  assert.equal(st.completedAt, NOW, '漏写 flowStates.completedAt 会永远封存不了');

  // ③ 质保自动起算（**按分项名去重**：只补缺的分项）
  // 本用例 seed 里 PG-001 已有 war-001/002（水电、防水），因此签署只补建另外 3 项。
  assert.equal(d.warranties.length, 3, '只补建缺失分项：泥瓦 / 木作 / 油漆涂料');
  assert.equal(engine.d.warranty.length, before + 3, '全库只增 3 条，不重复建同名分项');
  assert.deepEqual(d.warranties.map((x) => x.item),
    ['泥瓦工程', '木作工程', '油漆涂料工程']);

  // ③-b 去重正确性：全库同名分项必须各有且仅有 1 条
  const byItem = {};
  for (const w of engine.d.warranty) {
    if (String(w.projectId) !== 'prj-001') continue;
    byItem[w.item] = (byItem[w.item] || 0) + 1;
  }
  for (const item of ['水电隐蔽工程', '防水工程', '泥瓦工程', '木作工程', '油漆涂料工程']) {
    assert.equal(byItem[item], 1, `分项「${item}」必须恰好 1 条（去重后不应同名并存）`);
  }
  assert.equal(engine.d.warranty.length, 5,
    'PG-001 全库质保 = 2 条 seed + 3 条补建 = 5（修复前为 7，水电/防水各重复一条）');
  // 已有的 seed 条目不得被改写（只补不改）
  const seedWar = engine.d.warranty.find((x) => x.id === 'war-001');
  assert.equal(seedWar.until, '2031-11-03', 'seed 的 war-001 到期日保持原值，不被签署覆盖');
  assert.equal(seedWar.acceptanceId, undefined, 'seed 条目不得被挂上本次 acceptanceId');
  for (const w of d.warranties) {
    assert.equal(w.until, '2031-12-06', '今天 + 5 年（不是 +365*5 天）');
    assert.equal(w.status, 'ACTIVE');
    assert.equal(w.statusLabel, '维保中');
    assert.equal(w.daysLeft, 1826);
  }
  // 存储口径：仍挂 prj-001，不动存量口径
  const stored = engine.d.warranty.filter((x) => x.acceptanceId === arc.id);
  assert.equal(stored.length, 3, '本次签署只生成 3 条（水电/防水已存在，被去重跳过）');
  assert.ok(stored.every((x) => x.projectId === 'prj-001'));
  assert.ok(stored.every((x) => x.status === '维保中'), '落盘 status 保持存量原值，展示态由读侧重算');

  // ④ 审计
  const audit = lastAudit(engine);
  assert.equal(audit.action, 'ACCEPTANCE_SIGN');
  assert.equal(audit.target, 'PG-001');
  assert.match(audit.detail, /"to":"COMPLETED"/);
  assert.match(audit.detail, /"acceptanceId":"arc-/);
  assert.match(audit.detail, /"opinion":"ACCEPTED"/, '审计 detail 记下签署意见');
  assert.match(audit.detail, new RegExp(`"fileIds":\\["${fileId}"\\]`), '审计 detail 记下附件 id');
});

test('acceptance · 已有验收再签 → 409 ACCEPTANCE_ALREADY_SIGNED，且不重复建档/起算', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const fileId = attachFixture(engine, own.acc.id, 'att-acc-002');
  assert.equal(POST(engine, '/api/v2/acceptance/sign', own.token, { projectId: 'PG-001', fileId }).status, 200);

  const arcsAfterFirst = engine.d.archives.length;
  const warsAfterFirst = engine.d.warranty.length;

  // 这一发刻意不带 fileId：409「已签署」的判定在附件校验之前，前置顺序不变
  const again = POST(engine, '/api/v2/acceptance/sign', own.token, { projectId: 'PG-001', note: '反悔重签' });
  assert.equal(again.status, 409);
  assert.equal(again.body.errCode, 'ACCEPTANCE_ALREADY_SIGNED', '必须先报「已签署」，而不是「未在施工中」');
  assert.equal(engine.d.archives.length, arcsAfterFirst, '不得产生第二份验收档案');
  assert.equal(engine.d.warranty.length, warsAfterFirst, '不得重复起算质保');
  assert.equal(archivesOf(engine, 'acceptance').filter((a) => a.signedAt).length, 1);
});

test('acceptance · Idempotency-Key 重放返回同一结果，不重复建档', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const headers = { 'idempotency-key': 'sign-PG-001-once' };
  const fileId = attachFixture(engine, own.acc.id, 'att-acc-003');

  const first = POST(engine, '/api/v2/acceptance/sign', own.token, { projectId: 'PG-001', fileId }, {}, headers);
  assert.equal(first.status, 200);
  const arcs = engine.d.archives.length;
  const wars = engine.d.warranty.length;

  const replay = POST(engine, '/api/v2/acceptance/sign', own.token, { projectId: 'PG-001', fileId }, {}, headers);
  assert.equal(replay.status, 200, '重放不得变成 409 —— 同一 key 是同一个请求');
  assert.equal(replay.body.idempotencyReplay, true);
  assert.equal(replay.body.data.acceptance.id, first.body.data.acceptance.id);
  assert.equal(engine.d.archives.length, arcs, '重放不得再建一份档案');
  assert.equal(engine.d.warranty.length, wars, '重放不得再起算一轮质保');
});

test('acceptance · 非 ACTIVE 组 → 409 NOT_IN_CONSTRUCTION（PG-002 是 DRAFT）', () => {
  const engine = makeEngine();
  const own2 = mint(engine, 'own002', { now: NOW, expiresAt: NOW_EXPIRES });
  const r = POST(engine, '/api/v2/acceptance/sign', own2.token, { projectId: 'PG-002' });
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'NOT_IN_CONSTRUCTION');
  // 未施工完不能验收：组状态、档案、质保一个都不许动
  assert.equal(engine.d.groups.find((x) => x.code === 'PG-002').status, 'DRAFT');
  assert.equal(archivesOf(engine, 'acceptance').filter((a) => a.signedAt).length, 0);
  assert.equal(engine.d.warranty.length, 2);
});

test('acceptance · 设计 / 供应商 / 施工无资格 → 403 PERMISSION_DENIED', () => {
  const engine = makeEngine();
  // 注意账号前缀：des=设计、mat=材料供应、con=施工（sup 是**监理**，与 supplier 无关）
  for (const [who, username] of [['设计', 'des001'], ['供应商', 'mat001'], ['施工', 'con001']]) {
    const u = mint(engine, username, { now: NOW, expiresAt: NOW_EXPIRES });
    const r = POST(engine, '/api/v2/acceptance/sign', u.token, { projectId: 'PG-001' });
    assert.equal(r.status, 403, `${who} 必须被拒`);
    assert.equal(r.body.errCode, 'PERMISSION_DENIED');
  }
  // 被拒的请求不得留下任何痕迹
  assert.equal(engine.d.groups.find((x) => x.code === 'PG-001').status, 'ACTIVE');
  assert.equal(archivesOf(engine, 'acceptance').filter((a) => a.signedAt).length, 0);
  assert.equal(engine.d.warranty.length, 2);
});

test('acceptance · 非本组成员 → 403 NOT_GROUP_MEMBER（归属先于角色）', () => {
  const engine = makeEngine();
  // own002 角色是 OWNER（资格对），但它在 PG-002，不在 PG-001
  const own2 = mint(engine, 'own002', { now: NOW, expiresAt: NOW_EXPIRES });
  const r = POST(engine, '/api/v2/acceptance/sign', own2.token, { projectId: 'PG-001' });
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'NOT_GROUP_MEMBER');
});

test('acceptance · 停组 → 403 GROUP_SUSPENDED（即便是业主本人）', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { now: NOW, expiresAt: NOW_EXPIRES });
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  assert.equal(POST(engine, '/api/v2/group/PG-001/suspend', admin.token, { reason: '材料合同未签约' }).status, 200);
  const r = POST(engine, '/api/v2/acceptance/sign', own.token, { projectId: 'PG-001' });
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'GROUP_SUSPENDED');
  assert.equal(engine.d.warranty.length, 2, '停组期间不得起算质保');
});

test('acceptance · 组不存在 404 / 缺 projectId 400', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const missing = POST(engine, '/api/v2/acceptance/sign', own.token, { projectId: 'PG-999' });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.errCode, 'GROUP_NOT_FOUND');
  const noScope = POST(engine, '/api/v2/acceptance/sign', own.token, {});
  assert.equal(noScope.status, 400);
  assert.equal(noScope.body.errCode, 'SCOPE_REQUIRED');
});

test('acceptance · 监理可签（核验），且 prj-001 入参等价于 PG-001', () => {
  const engine = makeEngine();
  const sup = mint(engine, 'sup001', { now: NOW, expiresAt: NOW_EXPIRES });
  // 附件是监理自己上传的：fileVisible 默认只认上传者本人与 ADMIN
  const fileId = attachFixture(engine, sup.acc.id, 'att-acc-004');
  const r = POST(engine, '/api/v2/acceptance/sign', sup.token, { projectId: 'prj-001', fileId });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.acceptance.projectId, 'PG-001', '响应口径统一为组 code');
  assert.equal(r.body.data.acceptance.signedBy, sup.acc.id);
  assert.equal(engine.d.groups.find((x) => x.code === 'PG-001').groupStatus, 'COMPLETED');
});

test('acceptance · 验签后 GET /api/warranty 能读到新生成的记录', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const fileId = attachFixture(engine, own.acc.id, 'att-acc-005');
  const signed = POST(engine, '/api/v2/acceptance/sign', own.token, { projectId: 'PG-001', fileId });
  assert.equal(signed.status, 200);

  const d = GET(engine, '/api/warranty', own.token, { projectId: 'PG-001' }).body.data;
  // 去重后：2 条存量（水电/防水）+ 3 条补建（泥瓦/木作/油漆涂料）= 5 条
  assert.equal(d.items.length, 5, '2 条存量 + 3 条补建（水电/防水已存在，不重复生成）');
  assert.deepEqual(d.summary, { total: 5, active: 5, expiring: 0, expired: 0 });
  // 新记录按 id 出现在清单里，item / until 与签署响应一致
  const byId = Object.fromEntries(d.items.map((x) => [x.id, x]));
  for (const w of signed.body.data.warranties) {
    assert.ok(byId[w.id], `新生成的 ${w.id} 必须能被 GET 读到`);
    assert.equal(byId[w.id].item, w.item);
    assert.equal(byId[w.id].until, '2031-12-06');
  }
  assert.ok(d.items.some((x) => x.item === '泥瓦工程'));
});

/* ==========================================================================
 * 二·补：D-S2 路线① —— 附件必填（缺口 2）+ 签署意见枚举（缺口 4）+ note 长度上限
 * 所有反例都要求「失败即无副作用」：不建档、不起算、组状态不动。
 * ======================================================================== */

test('acceptance · 不传 fileId → 400 ATTACHMENT_REQUIRED，不产生验收档案且组状态不变', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const arcsBefore = engine.d.archives.length;
  const warsBefore = engine.d.warranty.length;

  const r = POST(engine, '/api/v2/acceptance/sign', own.token, { projectId: 'PG-001', note: '没带验收单附件' });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.errCode, 'ATTACHMENT_REQUIRED');

  assert.equal(engine.d.archives.length, arcsBefore, '0 附件的竣工验收单不允许存在：不得建档');
  assert.equal(archivesOf(engine, 'acceptance').filter((a) => a.signedAt).length, 0);
  assert.equal(engine.d.warranty.length, warsBefore, '不得起算质保');
  const g = engine.d.groups.find((x) => x.code === 'PG-001');
  assert.equal(g.status, 'ACTIVE', '组状态不得被推进');
  assert.equal(g.completedAt, undefined, '未签署就不得写竣工时间（封存计时起点）');
  assert.equal(engine.d.audit.filter((x) => x.action === 'ACCEPTANCE_SIGN').length, 0, '不得留 ACCEPTANCE_SIGN 审计');
});

test('acceptance · fileId 不存在 / 他人 fileId → 统一 404 NOT_FOUND，且无副作用', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const mat = mint(engine, 'mat001', { now: NOW, expiresAt: NOW_EXPIRES });

  const missing = POST(engine, '/api/v2/acceptance/sign', own.token, { projectId: 'PG-001', fileId: 'att-nope-001' });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.errCode, 'NOT_FOUND');

  // 供应商上传的附件：业主既不是上传者也不是 ADMIN → fileVisible 判不可见 → 与「不存在」同码同文案
  const othersFile = attachFixture(engine, mat.acc.id, 'att-mat-001');
  const notVisible = POST(engine, '/api/v2/acceptance/sign', own.token, { projectId: 'PG-001', fileId: othersFile });
  assert.equal(notVisible.status, 404, '他人 fileId 不得被签成验收单附件');
  assert.equal(notVisible.body.errCode, 'NOT_FOUND');
  assert.equal(notVisible.body.message, missing.body.message, '两条 404 文案必须一致，否则可枚举 fileId 存在性');

  assert.equal(engine.d.groups.find((x) => x.code === 'PG-001').status, 'ACTIVE', '404 不得推进组状态');
  assert.equal(archivesOf(engine, 'acceptance').filter((a) => a.signedAt).length, 0);
  assert.equal(engine.d.warranty.length, 2, '不得起算质保');
});

test('acceptance · opinion 非法值 → 400 INVALID_OPINION（含 REJECTED：无拒绝态可落）', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const fileId = attachFixture(engine, own.acc.id, 'att-acc-006');

  for (const bad of ['REJECTED', 'PASS', 'ACCEPTED_WITH_ISSUES', 'NOT_ACCEPTED']) {
    const r = POST(engine, '/api/v2/acceptance/sign', own.token, { projectId: 'PG-001', fileId, opinion: bad });
    assert.equal(r.status, 400, `${bad} 必须被拒`);
    assert.equal(r.body.errCode, 'INVALID_OPINION');
  }
  // REJECTED 的拒绝文案要说清「没有拒绝态」，不能是含糊的「参数不合法」
  const rej = POST(engine, '/api/v2/acceptance/sign', own.token, { projectId: 'PG-001', fileId, opinion: 'REJECTED' });
  assert.match(String(rej.body.message), /PROJECT_TRANSITIONS|无拒绝态|验收不通过/);

  // 参数错不产生任何副作用
  assert.equal(engine.d.groups.find((x) => x.code === 'PG-001').status, 'ACTIVE');
  assert.equal(archivesOf(engine, 'acceptance').filter((a) => a.signedAt).length, 0);
  assert.equal(engine.d.warranty.length, 2);
});

test('acceptance · opinion=ACCEPTED_WITH_NOTE → 200，档案 / 审计 / 回显三处都带该意见', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const fileId = attachFixture(engine, own.acc.id, 'att-acc-007');

  const r = POST(engine, '/api/v2/acceptance/sign', own.token,
    { projectId: 'PG-001', fileId, opinion: 'ACCEPTED_WITH_NOTE', note: '卫生间渗漏已整改复验合格' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.acceptance.opinion, 'ACCEPTED_WITH_NOTE', '返回体回显签署意见');
  // 整改后通过仍走同一条成功路径：组 COMPLETED + 质保起算（不引入第二个分支）
  assert.equal(r.body.data.group.groupStatus, 'COMPLETED');
  assert.equal(r.body.data.warranties.length, 3);

  const arc = engine.d.archives.find((a) => a.id === r.body.data.acceptance.id);
  assert.equal(arc.opinion, 'ACCEPTED_WITH_NOTE', '签署意见落进验收档案');
  assert.deepEqual(arc.fileIds, [fileId]);
  assert.match(lastAudit(engine).detail, /"opinion":"ACCEPTED_WITH_NOTE"/);
});

test('acceptance · note 长度上限 200：201 字 → 400 INVALID_NOTE；整 200 字仍可签', () => {
  const over = makeEngine();
  const ownOver = mint(over, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const fileIdOver = attachFixture(over, ownOver.acc.id, 'att-acc-008');
  const r400 = POST(over, '/api/v2/acceptance/sign', ownOver.token,
    { projectId: 'PG-001', fileId: fileIdOver, note: '验'.repeat(201) });
  assert.equal(r400.status, 400, '超过 200 字必须 400，不静默截断');
  assert.equal(r400.body.errCode, 'INVALID_NOTE');
  assert.equal(over.d.groups.find((x) => x.code === 'PG-001').status, 'ACTIVE', '超长被拒后组状态不变');
  assert.equal(archivesOf(over, 'acceptance').filter((a) => a.signedAt).length, 0);

  const edge = makeEngine();
  const ownEdge = mint(edge, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const fileIdEdge = attachFixture(edge, ownEdge.acc.id, 'att-acc-009');
  const note200 = '验'.repeat(200);
  const r200 = POST(edge, '/api/v2/acceptance/sign', ownEdge.token,
    { projectId: 'PG-001', fileId: fileIdEdge, note: note200 });
  assert.equal(r200.status, 200, '整 200 字（含端点）必须还能签');
  assert.equal(r200.body.data.acceptance.note, note200);
});

/* ==========================================================================
 * 三、v1 兼容（app.test.mjs / ui.test.mjs 依赖的旧列表契约）
 * ======================================================================== */

test('v1 兼容 · GET /api/warranty?size=200 无 projectId 仍走 v1 通用 CRUD（200 + total）', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { now: NOW, expiresAt: NOW_EXPIRES });   // v1 演示账号（d.users，public/app.js 用它登录）
  const legacy = GET(engine, '/api/warranty', admin.token, { size: 200 });
  assert.equal(legacy.status, 200, 'v1 列表页不得被打死');
  assert.equal(legacy.body.data.total, 2, 'v1 旧契约仍返回 total');
  assert.equal(legacy.body.data.items.length, 2);
  // v1 列定义还在（RESOURCES.warranty.fields 的顺序）
  assert.deepEqual(legacy.body.columns, ['projectId', 'item', 'until', 'status', 'contact']);
  // 旧契约不透传 v2 的 daysLeft/statusLabel：路径分流后完全由 RESOURCES CRUD 出数据
  assert.equal(legacy.body.data.items[0].daysLeft, undefined);

  // 同一个路径，组账号池不带 projectId 仍必须 400（分流规则没有放宽）
  const own = mint(engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES });
  const v2 = GET(engine, '/api/warranty', own.token, { size: 200 });
  assert.equal(v2.status, 400);
  assert.equal(v2.body.errCode, 'SCOPE_REQUIRED');
});
