/**
 * 屏 18 / 25 / 26 / 42 / 45 · 施工进度 / 材料 / 工程变更 三子域契约测试
 *
 * 覆盖 8 个端点：
 *   GET /api/progress?projectId=            GET /api/materials?projectId=
 *   PUT /api/progress/{id}                  PUT /api/materials/{id}
 *   GET /api/changes?projectId=             POST /api/changes
 *   PUT /api/changes/{id}                   POST /api/v2/changes/{id}/flow
 *
 * 两条前置约束（本文件重点守的就是这两条）：
 *   R1 projectId 双写口径：入参既吃组 code（PG-001）也吃旧项目 id（prj-001），
 *      存储层永远是 prj-*，存量数据的 projectId 一行都不改。
 *   R2 中文状态必须映射、绝不透传：存量 materials/changes 的 status 落盘是中文，
 *      读侧归一成英文枚举 + statusLabel（中文），写侧只收英文枚举。
 *
 * 用例按子域分组（progress → materials → changes → 跨域一致性），
 * 每个用例独立引擎，避免用例之间互相污染状态（进度/材料都是可变的）。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JsonStore } from '../shared/store.js';
import { OpsEngine, v1StatusToEnum, enumToV1Status } from '../shared/engine.js';

import { mint, makeIsolatedEngine } from './helpers_v2.mjs';
const TMP_DIRS = [];

// 本地 makeEngine 保留为薄包装：调用点写的是 TMP_DIRS 登记 + 裸 engine 返回，
// 实际构造统一走 helpers_v2.makeIsolatedEngine（2026-12-11 收口）。
function makeEngine(nowArg) {
  return makeIsolatedEngine('pmc_v2_', nowArg || undefined, (d) => TMP_DIRS.push(d));
}

// 会话 token 的过期时间：显式固定，不再用 `new Date(Date.now()+3600*1000)`。
// 原来那个写法依赖「跑测试那天的真实时钟」，且与本文件 engine 的 clock 无关 ——
// 属于「测试结果取决于今天是几号」的脆弱性。固定成远期值后行为确定。
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';


const req = (engine, method, p, token, body, query) => engine.request({
  method, path: p, body: body || {}, query: query || {},
  headers: token ? { authorization: `Bearer ${token}` } : {},
});
const GET = (engine, p, token, query) => req(engine, 'GET', p, token, {}, query);
const PUT = (engine, p, token, body) => req(engine, 'PUT', p, token, body);
const POST = (engine, p, token, body, query) => req(engine, 'POST', p, token, body || {}, query);

/** 取最后一次审计（形状固定：{action,target,detail}） */
const lastAudit = (engine) => engine.d.audit[engine.d.audit.length - 1];

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

/* ==========================================================================
 * 一、progress（屏 18 / 26）
 * ======================================================================== */

test('progress · GET 本组成员：4 条按 planStart 升序，summary 三项计数正确', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const r = GET(engine, '/api/progress', own.token, { projectId: 'PG-001' });
  assert.equal(r.status, 200);
  const d = r.body.data;
  assert.equal(d.projectId, 'PG-001', 'projectId 归一为组 code');
  assert.equal(d.legacyProjectId, 'prj-001', '同时回传存储层的旧项目 id');
  assert.equal(d.items.length, 4);
  // 施工有先后：planStart 升序（prg-001 2026-10-20 → prg-004 2026-12-21）
  assert.deepEqual(d.items.map((x) => x.id), ['prg-001', 'prg-002', 'prg-003', 'prg-004']);
  assert.equal(d.items[0].status, 'DONE');
  assert.equal(d.items[0].statusLabel, '已完成');
  assert.deepEqual(d.summary, { total: 4, done: 1, doing: 1, todo: 2 });
});

test('progress · GET 缺 projectId → 400 SCOPE_REQUIRED', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const r = GET(engine, '/api/progress', own.token);
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'SCOPE_REQUIRED');
});

test('progress · GET 非本组成员 → 403 NOT_GROUP_MEMBER', () => {
  const engine = makeEngine();
  // own002 是 PG-002 的业主，不在 PG-001 指定成员内
  const outsider = mint(engine, 'own002', { expiresAt: TOKEN_EXPIRES });
  const r = GET(engine, '/api/progress', outsider.token, { projectId: 'PG-001' });
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'NOT_GROUP_MEMBER');
});

test('progress · GET projectId 吃 PG-001 与 prj-001，结果完全等价', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const byCode = GET(engine, '/api/progress', own.token, { projectId: 'PG-001' });
  const byLegacy = GET(engine, '/api/progress', own.token, { projectId: 'prj-001' });
  assert.equal(byCode.status, 200);
  assert.equal(byLegacy.status, 200);
  assert.deepEqual(byLegacy.body.data, byCode.body.data, '两种入参必须归一到同一结果');
  assert.equal(byLegacy.body.data.projectId, 'PG-001');
  // 存储层没被改动：progress 行仍挂在 prj-001 上
  assert.ok(engine.d.progress.every((x) => x.projectId === 'prj-001'), '存量 projectId 不得被改写');
});

test('progress · PUT 施工 200、监理 200、业主 403', () => {
  const engine = makeEngine();
  const con = mint(engine, 'con001', { expiresAt: TOKEN_EXPIRES });
  const sup = mint(engine, 'sup001', { expiresAt: TOKEN_EXPIRES });
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  assert.equal(PUT(engine, '/api/progress/prg-003', con.token, { percent: 20 }).status, 200);
  assert.equal(PUT(engine, '/api/progress/prg-003', sup.token, { note: '已复核' }).status, 200);
  const denied = PUT(engine, '/api/progress/prg-003', own.token, { percent: 30 });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.errCode, 'PERMISSION_DENIED');
  assert.equal(engine.d.progress.find((x) => x.id === 'prg-003').percent, 20, '被拒的请求不得落库');
});

test('progress · PUT TODO→DOING 自动补 actualStart，并写 PROGRESS_UPDATE 审计', () => {
  const engine = makeEngine();
  const con = mint(engine, 'con001', { expiresAt: TOKEN_EXPIRES });
  const r = PUT(engine, '/api/progress/prg-004', con.token, { status: 'DOING' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.changed, true);
  assert.equal(r.body.data.item.status, 'DOING');
  assert.ok(r.body.data.item.actualStart, '首次开工必须自动写 actualStart');
  assert.equal(r.body.data.item.actualEnd, null);
  const row = engine.d.progress.find((x) => x.id === 'prg-004');
  assert.ok(row.actualStart && row.updatedBy === con.acc.id, '实际开工时间与操作人都要落库');
  const audit = lastAudit(engine);
  assert.equal(audit.action, 'PROGRESS_UPDATE');
  assert.equal(audit.target, 'prg-004');
  assert.match(audit.detail, /progressId/, 'detail 含 progressId');
  assert.match(audit.detail, /node/, 'detail 含 node');
  assert.match(audit.detail, /changes/, 'detail 含 changes');
});

test('progress · PUT →DONE 强制 percent=100 且写 actualEnd（传 62% 也不采信）', () => {
  const engine = makeEngine();
  const con = mint(engine, 'con001', { expiresAt: TOKEN_EXPIRES });
  const r = PUT(engine, '/api/progress/prg-002', con.token, { status: 'DONE', percent: 62 });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.item.status, 'DONE');
  assert.equal(r.body.data.item.percent, 100, '已完成还留 62% 是自相矛盾');
  assert.ok(r.body.data.item.actualEnd, '完工必须写 actualEnd');
});

test('progress · PUT DONE 退回：清 actualEnd，percent 回落到 100 以下', () => {
  const engine = makeEngine();
  const sup = mint(engine, 'sup001', { expiresAt: TOKEN_EXPIRES });
  const before = engine.d.progress.find((x) => x.id === 'prg-001');
  assert.equal(before.status, 'DONE');
  assert.ok(before.actualEnd);
  const r = PUT(engine, '/api/progress/prg-001', sup.token, { status: 'DOING' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.item.status, 'DOING');
  assert.equal(r.body.data.item.actualEnd, null, '不能保留一个假的完工时间');
  assert.ok(r.body.data.item.percent < 100, '退回后 percent 不能还是 100（灯色按 percent 判已完成）');
  const row = engine.d.progress.find((x) => x.id === 'prg-001');
  assert.equal(row.actualEnd, null);
});

test('progress · PUT percent 越界 / 非整数 → 400 INVALID_PERCENT', () => {
  const engine = makeEngine();
  const con = mint(engine, 'con001', { expiresAt: TOKEN_EXPIRES });
  for (const bad of [101, -1, 62.5, 'abc']) {
    const r = PUT(engine, '/api/progress/prg-002', con.token, { percent: bad });
    assert.equal(r.status, 400, `percent=${bad} 应被拒`);
    assert.equal(r.body.errCode, 'INVALID_PERCENT');
  }
  assert.equal(engine.d.progress.find((x) => x.id === 'prg-002').percent, 62, '非法请求不得落库');
});

test('progress · PUT status 非法（未知枚举 / 中文）→ 400 INVALID_STATUS', () => {
  const engine = makeEngine();
  const con = mint(engine, 'con001', { expiresAt: TOKEN_EXPIRES });
  for (const bad of ['FINISHED', '已完成', 'done-ish']) {
    const r = PUT(engine, '/api/progress/prg-002', con.token, { status: bad });
    assert.equal(r.status, 400, `status=${bad} 应被拒`);
    assert.equal(r.body.errCode, 'INVALID_STATUS');
  }
  // 小写合法枚举按大写归一后接受（前端大小写不一致不该炸）
  assert.equal(PUT(engine, '/api/progress/prg-002', con.token, { status: 'doing' }).status, 200);
});

test('progress · PUT 空补丁 → 400，外组施工员 → 403', () => {
  const engine = makeEngine();
  const con = mint(engine, 'con001', { expiresAt: TOKEN_EXPIRES });
  const empty = PUT(engine, '/api/progress/prg-002', con.token, {});
  assert.equal(empty.status, 400);
  assert.equal(empty.body.errCode, 'MISSING_FIELD');
  // con005 服务的组是 PG-004/PG-005，不在 PG-001
  const outsider = mint(engine, 'con005', { expiresAt: TOKEN_EXPIRES });
  const cross = PUT(engine, '/api/progress/prg-002', outsider.token, { percent: 10 });
  assert.equal(cross.status, 403);
  assert.equal(cross.body.errCode, 'NOT_GROUP_MEMBER');
  assert.equal(engine.d.progress.find((x) => x.id === 'prg-002').percent, 62);
});

/* ==========================================================================
 * 二、materials（屏 25 / 42）
 * ======================================================================== */

test('materials · GET 供应商/业主/监理/设计 均 200，施工 403', () => {
  const engine = makeEngine();
  for (const [who, role] of [['mat001', 'SUPPLIER'], ['own001', 'OWNER'], ['sup001', 'SUPERVISOR'], ['des001', 'DESIGN']]) {
    const u = mint(engine, who, { expiresAt: TOKEN_EXPIRES });
    const r = GET(engine, '/api/materials', u.token, { projectId: 'PG-001' });
    assert.equal(r.status, 200, `${role} 应可读材料清单`);
    assert.equal(r.body.data.items.length, 4);
  }
  const con = mint(engine, 'con001', { expiresAt: TOKEN_EXPIRES });
  const denied = GET(engine, '/api/materials', con.token, { projectId: 'PG-001' });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.errCode, 'PERMISSION_DENIED');
});

test('materials · GET amount = qty × unitPrice，summary 汇总正确', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const d = GET(engine, '/api/materials', own.token, { projectId: 'PG-001' }).body.data;
  const mat1 = d.items.find((x) => x.id === 'mat-001');
  assert.equal(mat1.qty, 96);
  assert.equal(mat1.unitPrice, 268);
  assert.equal(mat1.amount, 96 * 268, 'amount 由端点算好，前端不再各算一遍');
  const expectTotal = 96 * 268 + 62 * 315 + 18 * 320 + 12 * 460;
  assert.equal(d.summary.totalAmount, expectTotal);
  assert.deepEqual(
    { total: d.summary.total, pending: d.summary.pending, ordered: d.summary.ordered, delivered: d.summary.delivered, accepted: d.summary.accepted },
    { total: 4, pending: 1, ordered: 1, delivered: 1, accepted: 1 },
  );
});

test('materials · GET 金额可见性沿用 v1 唯一口径（设计/监理看不到单价，amount 同步为 null）', () => {
  const engine = makeEngine();
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const d = GET(engine, '/api/materials', des.token, { projectId: 'PG-001' }).body.data;
  assert.equal(d.items[0].unitPrice, null, '设计角色看不到单价（与 v1 shapeRecord 同源）');
  assert.equal(d.items[0].amount, null, '只藏单价却给总额，等于把价格算回来');
  assert.equal(d.summary.totalAmount, null);
  assert.equal(d.items[0].spec, '750×1500mm / 浅灰', '规格必须照常可见');
});

test('materials · GET projectId 吃 PG-001 与 prj-001，结果等价', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const a = GET(engine, '/api/materials', own.token, { projectId: 'PG-001' });
  const b = GET(engine, '/api/materials', own.token, { projectId: 'prj-001' });
  assert.deepEqual(b.body.data, a.body.data);
  assert.ok(engine.d.materials.every((x) => x.projectId === 'prj-001'), '存量 projectId 不得被改写');
});

test('materials · PUT 跳格 → 409，错误信息写清当前与下一格', () => {
  const engine = makeEngine();
  const mat = mint(engine, 'mat001', { expiresAt: TOKEN_EXPIRES });
  // mat-004 现在是「待下单」，却想直接跳到「已配送」
  const r = PUT(engine, '/api/materials/mat-004', mat.token, { status: 'DELIVERED' });
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'INVALID_MATERIAL_TRANSITION');
  assert.match(r.body.message, /当前是待下单/);
  assert.match(r.body.message, /已下单/);
  assert.equal(engine.d.materials.find((x) => x.id === 'mat-004').status, '待下单', '被拒的请求不得落库');
});

test('materials · PUT 正常逐格前进 200，写英文枚举 + 中文 statusLabel', () => {
  const engine = makeEngine();
  const mat = mint(engine, 'mat001', { expiresAt: TOKEN_EXPIRES });
  const r1 = PUT(engine, '/api/materials/mat-004', mat.token, { status: 'ORDERED' });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.data.changed, true);
  assert.equal(r1.body.data.item.status, 'ORDERED', '写侧统一英文枚举');
  assert.equal(r1.body.data.item.statusLabel, '已下单');
  // 存储层也必须是英文枚举（新写入不做存量迁移，但新值不该再写中文）
  assert.equal(engine.d.materials.find((x) => x.id === 'mat-004').status, 'ORDERED');
  const r2 = PUT(engine, '/api/materials/mat-004', mat.token, { status: 'DELIVERED' });
  assert.equal(r2.status, 200);
  assert.equal(r2.body.data.item.statusLabel, '已配送');
  const audit = lastAudit(engine);
  assert.equal(audit.action, 'MATERIAL_UPDATE');
  assert.match(audit.detail, /materialId/);
});

test('materials · PUT 重复置同一状态 → 409（不静默成功）', () => {
  const engine = makeEngine();
  const mat = mint(engine, 'mat001', { expiresAt: TOKEN_EXPIRES });
  assert.equal(PUT(engine, '/api/materials/mat-004', mat.token, { status: 'ORDERED' }).status, 200);
  const again = PUT(engine, '/api/materials/mat-004', mat.token, { status: 'ORDERED' });
  assert.equal(again.status, 409, '静默成功会让前端以为又推进了一格');
  assert.equal(again.body.errCode, 'INVALID_MATERIAL_TRANSITION');
  assert.match(again.body.message, /不能重复置同一状态/);
});

test('materials · PUT ACCEPTED 只有业主/管理员能置：供应商 403，业主 200', () => {
  const engine = makeEngine();
  const mat = mint(engine, 'mat001', { expiresAt: TOKEN_EXPIRES });
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  // mat-001 已是「已配送」，供应商想自己签收
  const denied = PUT(engine, '/api/materials/mat-001', mat.token, { status: 'ACCEPTED' });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.errCode, 'ACCEPT_ONLY_BY_OWNER');
  assert.equal(engine.d.materials.find((x) => x.id === 'mat-001').status, '已配送');
  const ok = PUT(engine, '/api/materials/mat-001', own.token, { status: 'ACCEPTED' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.item.status, 'ACCEPTED');
  assert.equal(ok.body.data.item.statusLabel, '已验收');
});

test('materials · PUT 已配送后改 qty → 409 QTY_LOCKED；下单阶段可改', () => {
  const engine = makeEngine();
  const mat = mint(engine, 'mat001', { expiresAt: TOKEN_EXPIRES });
  const locked = PUT(engine, '/api/materials/mat-001', mat.token, { qty: 20 });
  assert.equal(locked.status, 409);
  assert.equal(locked.body.errCode, 'QTY_LOCKED');
  assert.equal(engine.d.materials.find((x) => x.id === 'mat-001').qty, 96);
  // mat-002 是「已下单」：此阶段改数量仍属正常（客户加订）
  const ok = PUT(engine, '/api/materials/mat-002', mat.token, { qty: 70 });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.item.qty, 70);
  assert.equal(ok.body.data.item.amount, 70 * 315, 'amount 随 qty 重算');
});

/* ==========================================================================
 * 三、changes（屏 18 / 45）
 * ======================================================================== */

test('changes · POST 六种角色都能提变更，初始 PENDING + createdBy + 审计', () => {
  const engine = makeEngine();
  const tokens = ['own001', 'des001', 'sup001', 'mat001', 'con001', 'admin'].map((n) => mint(engine, n, { expiresAt: TOKEN_EXPIRES }).token);
  for (const token of tokens) {
    const r = POST(engine, '/api/changes', token, { title: '现场调整', reason: '尺寸实测偏差' }, { projectId: 'PG-001' });
    assert.equal(r.status, 200, '现场谁都能提变更，这是常态');
    assert.equal(r.body.data.item.status, 'PENDING');
    assert.equal(r.body.data.item.statusLabel, '待审批');
    assert.ok(r.body.data.item.createdBy);
    assert.equal(r.body.data.item.decidedAt, null);
  }
  assert.equal(engine.d.changes.length, 2 + tokens.length, '每条都真的落库了');
  assert.ok(engine.d.changes.slice(2).every((x) => x.projectId === 'prj-001'), '存储层永远是 prj-*');
  assert.equal(lastAudit(engine).action, 'CHANGE_CREATE');
});

test('changes · GET 存量中文状态被映射成英文枚举，statusLabel 为中文', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const d = GET(engine, '/api/changes', own.token, { projectId: 'PG-001' }).body.data;
  assert.equal(d.items.length, 2);
  const c1 = d.items.find((x) => x.id === 'chg-001');
  const c2 = d.items.find((x) => x.id === 'chg-002');
  assert.equal(c1.status, 'APPROVED', '存量「已批准」→ APPROVED');
  assert.equal(c1.statusLabel, '已批准', 'statusLabel 仍是中文，前端直接展示');
  assert.equal(c2.status, 'PENDING', '存量「待审批」→ PENDING');
  assert.equal(c2.statusLabel, '待审批');
  assert.equal(c2.createdByName, '杭筑建材', 'createdBy 要回填展示名');
  assert.deepEqual(d.summary, { total: 2, pending: 1, approved: 1, rejected: 0, totalDeltaAmount: 7400 });
  // 存量数据本身不许被迁移：读一万次也还是中文
  assert.equal(engine.d.changes.find((x) => x.id === 'chg-001').status, '已批准');
});

test('changes · GET projectId 吃 PG-001 与 prj-001，结果等价', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const a = GET(engine, '/api/changes', own.token, { projectId: 'PG-001' });
  const b = GET(engine, '/api/changes', own.token, { projectId: 'prj-001' });
  assert.deepEqual(b.body.data, a.body.data);
});

test('changes · PUT 创建人可改；他人 403；已审批再改 409', () => {
  const engine = makeEngine();
  const mat = mint(engine, 'mat001', { expiresAt: TOKEN_EXPIRES });
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const created = POST(engine, '/api/changes', mat.token, { title: '换地板', reason: '色差' }, { projectId: 'PG-001' });
  const id = created.body.data.item.id;

  const mine = PUT(engine, '/api/changes/' + id, mat.token, { deltaAmount: 1300, deltaDays: 2 });
  assert.equal(mine.status, 200);
  assert.equal(mine.body.data.item.deltaAmount, 1300);

  const other = PUT(engine, '/api/changes/' + id, des.token, { deltaAmount: 1400 });
  assert.equal(other.status, 403);
  assert.equal(other.body.errCode, 'PERMISSION_DENIED');

  assert.equal(POST(engine, `/api/v2/changes/${id}/flow`, own.token, { action: 'APPROVE', note: '同意' }).status, 200);
  const after = PUT(engine, '/api/changes/' + id, mat.token, { deltaAmount: 1500 });
  assert.equal(after.status, 409);
  assert.equal(after.body.errCode, 'CHANGE_ALREADY_DECIDED');
  assert.equal(engine.d.changes.find((x) => x.id === id).deltaAmount, 1300, '已审批的单不许再被改');
});

test('changes · flow 业主批 200、监理批 200、设计 403', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const sup = mint(engine, 'sup001', { expiresAt: TOKEN_EXPIRES });
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });

  const r1 = POST(engine, '/api/v2/changes/chg-002/flow', own.token, { action: 'APPROVE', note: '同意升级' });
  assert.equal(r1.status, 200, '业主拍板');
  assert.equal(r1.body.data.item.status, 'APPROVED');
  assert.equal(r1.body.data.item.statusLabel, '已批准');

  // 再提一张给监理复核
  const created = POST(engine, '/api/changes', sup.token, { title: '增加地插', reason: '现场需求' }, { projectId: 'prj-001' });
  const id = created.body.data.item.id;
  const r2 = POST(engine, `/api/v2/changes/${id}/flow`, sup.token, { action: 'APPROVE' });
  assert.equal(r2.status, 200, '监理复核');
  assert.equal(r2.body.data.item.status, 'APPROVED');

  // 第三张给设计试权限
  const c3 = POST(engine, '/api/changes', own.token, { title: '改灯位', reason: '设计调整' }, { projectId: 'PG-001' });
  const denied = POST(engine, `/api/v2/changes/${c3.body.data.item.id}/flow`, des.token, { action: 'APPROVE' });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.errCode, 'PERMISSION_DENIED');
});

test('changes · flow REJECT 缺 note → 400，带 note 才落 decidedBy/decisionNote', () => {
  const engine = makeEngine();
  const sup = mint(engine, 'sup001', { expiresAt: TOKEN_EXPIRES });
  const missing = POST(engine, '/api/v2/changes/chg-002/flow', sup.token, { action: 'REJECT' });
  assert.equal(missing.status, 400, '驳回没理由，提出人不知道该改什么');
  assert.equal(missing.body.errCode, 'DECISION_NOTE_REQUIRED');
  assert.equal(engine.d.changes.find((x) => x.id === 'chg-002').status, '待审批', '被拒的审批不得落库');

  const ok = POST(engine, '/api/v2/changes/chg-002/flow', sup.token, { action: 'REJECT', note: '预算超上限' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.item.status, 'REJECTED');
  assert.equal(ok.body.data.item.statusLabel, '已驳回');
  assert.equal(ok.body.data.item.decisionNote, '预算超上限');
  assert.equal(ok.body.data.item.decidedBy, sup.acc.id);
  assert.ok(ok.body.data.item.decidedAt, '审批时间必须留痕');
  assert.equal(lastAudit(engine).action, 'CHANGE_DECIDED');
});

test('changes · flow 已批再批 → 409 CHANGE_ALREADY_DECIDED', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  assert.equal(POST(engine, '/api/v2/changes/chg-002/flow', own.token, { action: 'APPROVE' }).status, 200);
  const again = POST(engine, '/api/v2/changes/chg-002/flow', own.token, { action: 'REJECT', note: '反悔' });
  assert.equal(again.status, 409);
  assert.equal(again.body.errCode, 'CHANGE_ALREADY_DECIDED');
  const bad = POST(engine, '/api/v2/changes/chg-002/flow', own.token, { action: 'MAYBE' });
  assert.equal(bad.status, 409, '状态先于入参校验：已决单不再讨论 action 合法性');
});

test('changes · flow 非法 action → 400 INVALID_ACTION', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const r = POST(engine, '/api/v2/changes/chg-002/flow', own.token, { action: 'MAYBE' });
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'INVALID_ACTION');
});

/* ==========================================================================
 * 四、跨域一致性（R1 / R2 的守门用例）
 * ======================================================================== */

test('跨域 · v1 演示账号缺 projectId 仍走旧列表契约；组账号池缺 projectId 一律 400', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });      // v1 演示账号（d.users，public/app.js 用它登录）
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });       // 组账号池（gacct-*，v2 屏用它登录）
  // v1 通用列表页的真实请求形状：GET /api/{key}?size=200，没有 projectId
  for (const [p, total] of [['/api/progress', 4], ['/api/materials', 4], ['/api/changes', 2]]) {
    const legacy = GET(engine, p, admin.token, { size: 200 });
    assert.equal(legacy.status, 200, `${p} 的 v1 列表页不得被打死`);
    assert.equal(legacy.body.data.total, total, `${p} 旧契约仍返回 total`);
    const v2 = GET(engine, p, own.token);
    assert.equal(v2.status, 400, `${p} 的 v2 屏缺 projectId 必须 400`);
    assert.equal(v2.body.errCode, 'SCOPE_REQUIRED');
  }
});

test('跨域 · 三域 projectId 都能吃 PG-001 与 prj-001（存储层保持 prj-*）', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const pairs = [
    ['/api/progress', '/api/progress'],
    ['/api/materials', '/api/materials'],
    ['/api/changes', '/api/changes'],
  ];
  for (const [p] of pairs) {
    const a = GET(engine, p, own.token, { projectId: 'PG-001' });
    const b = GET(engine, p, own.token, { projectId: 'prj-001' });
    assert.equal(a.status, 200, `${p} 吃组 code`);
    assert.equal(b.status, 200, `${p} 吃旧项目 id`);
    assert.deepEqual(b.body.data, a.body.data, `${p} 两种入参必须等价`);
    assert.equal(a.body.data.projectId, 'PG-001');
    assert.equal(a.body.data.legacyProjectId, 'prj-001');
  }
  // 存量三张表的 projectId 一个都没被改写
  assert.ok(engine.d.progress.every((x) => x.projectId === 'prj-001'));
  assert.ok(engine.d.materials.every((x) => x.projectId === 'prj-001'));
  assert.ok(engine.d.changes.every((x) => x.projectId === 'prj-001'));
});

test('跨域 · 三域共用同一份中文↔英文映射函数（含反向标签）', () => {  // 三个域共用 V1_STATUS_LABELS 一张表：这里直接断言导出的函数口径
  assert.equal(v1StatusToEnum('materials', '已验收'), 'ACCEPTED');
  assert.equal(v1StatusToEnum('materials', '待下单'), 'PENDING');
  assert.equal(v1StatusToEnum('changes', '已批准'), 'APPROVED');
  assert.equal(v1StatusToEnum('changes', '已驳回'), 'REJECTED');
  assert.equal(v1StatusToEnum('progress', 'DOING'), 'DOING', 'progress 存量已是英文，原样通过');
  assert.equal(v1StatusToEnum('materials', '还没到货'), null, '未知值不猜，返回 null');
  assert.equal(enumToV1Status('materials', 'ACCEPTED'), '已验收');
  assert.equal(enumToV1Status('changes', 'APPROVED'), '已批准');
  assert.equal(enumToV1Status('progress', 'DONE'), '已完成');

  // 端点行为与函数口径一致：三个域的响应里 status 恒为英文枚举、statusLabel 恒为中文
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const progress = GET(engine, '/api/progress', own.token, { projectId: 'PG-001' }).body.data;
  const materials = GET(engine, '/api/materials', own.token, { projectId: 'PG-001' }).body.data;
  const changes = GET(engine, '/api/changes', own.token, { projectId: 'PG-001' }).body.data;
  for (const [domain, data] of [['progress', progress], ['materials', materials], ['changes', changes]]) {
    for (const it of data.items) {
      assert.equal(v1StatusToEnum(domain, it.status), it.status, `${domain} 的 status 必须是已归一英文枚举`);
      assert.equal(enumToV1Status(domain, it.status), it.statusLabel, `${domain} 的 statusLabel 必须由同一张表反查`);
    }
  }
  // 「已验收」「已批准」在响应里确实以映射后的形式出现
  assert.ok(materials.items.some((x) => x.status === 'ACCEPTED' && x.statusLabel === '已验收'));
  assert.ok(changes.items.some((x) => x.status === 'APPROVED' && x.statusLabel === '已批准'));
});
