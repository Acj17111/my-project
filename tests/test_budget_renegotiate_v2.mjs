/**
 * 预算重议流程契约测试（P0-1 ~ P0-5）
 *
 * 依据 docs/预算重议流程_契约裁决_20261205_v1.md：
 *   ① SUPERSEDED 不是任何端点能直接置的状态，而是「同窗口新版 owner 签通过」的副作用
 *   ② 窗口枚举不加值，只加一条回退边 CONFIRMED → NEGOTIATING（renegotiate）
 *   ③ currentBookId 是缓存，只在 owner 签署时改写；其余写路径一律不动
 *   ④ LOCKED 与 archives 是 1:1（1 书 1 档），旧档案只加 supersededBy/supersededAt，**不改 status**
 *   ⑤ 出稿门禁 = 窗口必须 NEGOTIATING
 *   ⑥ VOID ≠ SUPERSEDED：前者从未生效过（废纸），后者被后继版本替换（旧合同）
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';

import { mint } from './helpers_v2.mjs';
const TMP_DIRS = [];
// 会话 token 的过期时间：显式固定，不再用 `new Date(Date.now()+3600*1000)`。
// 原来那个写法依赖「跑测试那天的真实时钟」，且与本文件 engine 的 clock 无关 ——
// 属于「测试结果取决于今天是几号」的脆弱性。固定成远期值后行为确定。
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';
const makeEngine = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_rg_'));
  TMP_DIRS.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
};


const POST = (engine, p, body, token) =>
  engine.request({ method: 'POST', path: p, body: body || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });
const GET = (engine, p, token, query) =>
  engine.request({ method: 'GET', path: p, query: query || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

const decideTier = (engine, token, tierKey = 'standard', code = 'PG-001') =>
  POST(engine, `/api/v2/budget/window/${code}/tier`, { tierKey, area: 128 }, token);
const createBook = (engine, token, over = {}) =>
  POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128, ...over }, token);
const approve = (engine, id, step, token) => POST(engine, `/api/v2/budget/books/${id}/approve`, { step }, token);
const renegotiate = (engine, token, body = { reason: '业主调整主材配置' }, code = 'PG-001') =>
  POST(engine, `/api/v2/budget/window/${code}/renegotiate`, body, token);
const voidBook = (engine, id, token, body = { reason: '参数填错，重出' }) =>
  POST(engine, `/api/v2/budget/books/${id}/void`, body, token);
const lockBook = (engine, id, token) => POST(engine, `/api/v2/budget/books/${id}/lock`, {}, token);

const bookOf = (engine, id) => engine.d.budgetBooks.find((b) => b.id === id);
const winOf = (engine, code = 'PG-001', wt = 'eng_budget') =>
  engine.d.budgetWindows.find((w) => String(w.groupCode) === code && w.windowType === wt);
const flowOf = (engine, code = 'PG-001') => engine.d.flowStates.find((x) => String(x.projectId) === code);

/** 定档 + 出稿；可选推到 CONFIRMED / LOCKED */
function prepare(engine, status = 'NEGOTIATING') {
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token);
  const book = createBook(engine, aib.token).body.data.book;
  if (status === 'NEGOTIATING') return { book, own, aib, des, pma };
  approve(engine, book.id, 'design', des.token);
  if (status === 'PENDING') return { book, own, aib, des, pma };
  approve(engine, book.id, 'manager', pma.token);
  approve(engine, book.id, 'owner', own.token);
  if (status === 'CONFIRMED') return { book, own, aib, des, pma };
  lockBook(engine, book.id, own.token);
  return { book, own, aib, des, pma };
}

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

test('renegotiate / 业主发起：CONFIRMED → NEGOTIATING，percent 80→40，一条审计', () => {
  const engine = makeEngine();
  const { book, own } = prepare(engine, 'CONFIRMED');
  assert.equal(winOf(engine).status, 'CONFIRMED');
  assert.equal(flowOf(engine).percent, 80);
  const stageBefore = flowOf(engine).currentStage;
  const orderBefore = flowOf(engine).currentOrder;
  const bookIdBefore = winOf(engine).currentBookId;
  const auditBefore = engine.d.audit.length;

  const r = renegotiate(engine, own.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.changed, true);
  assert.equal(r.body.data.window.status, 'NEGOTIATING');

  const w = winOf(engine);
  assert.equal(w.status, 'NEGOTIATING');
  assert.equal(w.renegotiatedBy, own.acc.id);
  assert.ok(w.renegotiatedAt);
  assert.equal(w.renegotiatedReason, '业主调整主材配置');
  // 旧合同仍是依据：指针不动（§2.5「NEGOTIATING + 存在 LOCKED 书 = 重议中」）
  assert.equal(w.currentBookId, bookIdBefore);

  const flow = flowOf(engine);
  assert.equal(flow.percent, 40, '状态回退 percent 必须跟着回退，否则三色灯撒谎');
  assert.equal(flow.currentStage, stageBefore, '流程字段一律不碰');
  assert.equal(flow.currentOrder, orderBefore);
  assert.ok(flow.updatedAt > '2026-11-11');

  const audit = engine.d.audit.filter((a) => a.action === 'BUDGET_WINDOW_REOPENED');
  assert.equal(audit.length, 1);
  assert.equal(engine.d.audit.length, auditBefore + 1, '只写一条审计');
  const detail = JSON.parse(audit[0].detail);
  assert.deepEqual(detail, {
    groupCode: 'PG-001', windowType: 'eng_budget', reason: '业主调整主材配置',
    previousStatus: 'CONFIRMED', byAdmin: false,
  });
  // 存档件完全不动（拉回时打「作废」标记是错的：合同还在执行）
  assert.equal(engine.d.archives.length, 270, 'CONFIRMED 阶段本就无新档案；此处仅确认没多写');
  assert.equal(bookOf(engine, book.id).status, 'CONFIRMED', '书状态不因重议而变');
});

test('renegotiate / 前置：SPLIT → 409 WINDOW_SPLIT；DRAFT / NEGOTIATING → 409 WINDOW_NOT_CONFIRMED', () => {
  const engine = makeEngine();
  const { own } = prepare(engine, 'CONFIRMED');
  const w = winOf(engine);

  w.status = 'SPLIT';
  let r = renegotiate(engine, own.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'WINDOW_SPLIT');

  for (const st of ['DRAFT', 'NEGOTIATING']) {
    w.status = st;
    r = renegotiate(engine, own.token);
    assert.equal(r.status, 409, `${st} 没有可重议的已确认合同`);
    assert.equal(r.body.errCode, 'WINDOW_NOT_CONFIRMED');
  }
  // 全程不得写审计
  assert.equal(engine.d.audit.filter((a) => a.action === 'BUDGET_WINDOW_REOPENED').length, 0);

  // 窗口不存在 → 404（用 ADMIN 调，绕开「非本组业主先 403」）
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  r = renegotiate(engine, admin.token, { reason: '试试' }, 'PG-009');
  assert.equal(r.status, 404);
  assert.equal(r.body.errCode, 'WINDOW_NOT_FOUND');
});

test('renegotiate / 理由必填：空 / 单字 / 纯空白 → 400 REASON_REQUIRED', () => {
  const engine = makeEngine();
  const { own } = prepare(engine, 'CONFIRMED');
  for (const bad of ['', ' ', '改', '  a  ']) {
    const r = renegotiate(engine, own.token, { reason: bad });
    assert.equal(r.status, 400, `reason=${JSON.stringify(bad)} 应 400`);
    assert.equal(r.body.errCode, 'REASON_REQUIRED');
  }
  const missing = POST(engine, '/api/v2/budget/window/PG-001/renegotiate', {}, own.token);
  assert.equal(missing.status, 400);
  assert.equal(missing.body.errCode, 'REASON_REQUIRED');
  assert.equal(winOf(engine).status, 'CONFIRMED', '被拒时窗口状态不变');
});

test('renegotiate / 权限：仅本组业主 + ADMIN；设计/项管/AI/他组业主 403', () => {
  const engine = makeEngine();
  prepare(engine, 'CONFIRMED');

  for (const name of ['des001', 'pma001', 'aib001', 'aid001', 'mat001', 'con001', 'own002']) {
    const u = mint(engine, name, { expiresAt: TOKEN_EXPIRES });
    const r = renegotiate(engine, u.token);
    assert.equal(r.status, 403, `${name} 不应能重议`);
    assert.equal(r.body.errCode, 'RENEGOTIATE_FORBIDDEN');
  }
  assert.equal(winOf(engine).status, 'CONFIRMED');

  // ADMIN 豁免 + byAdmin 标记
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const ok = renegotiate(engine, admin.token, { reason: '平台代业主发起' });
  assert.equal(ok.status, 200);
  const detail = JSON.parse(engine.d.audit.filter((a) => a.action === 'BUDGET_WINDOW_REOPENED').pop().detail);
  assert.equal(detail.byAdmin, true);
});

test('renegotiate / 停组：业主与 ADMIN 都被拦（403 GROUP_SUSPENDED，先于身份判定）', () => {
  const engine = makeEngine();
  const { own } = prepare(engine, 'CONFIRMED');
  engine.d.groups.find((g) => String(g.code) === 'PG-001').status = 'SUSPENDED';

  let r = renegotiate(engine, own.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'GROUP_SUSPENDED');

  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  r = renegotiate(engine, admin.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'GROUP_SUSPENDED');
  assert.equal(winOf(engine).status, 'CONFIRMED');
});

test('门禁：窗口 CONFIRMED 直接出稿 → 409 WINDOW_NOT_NEGOTIATING；重议后放行', () => {
  const engine = makeEngine();
  const { own, aib } = prepare(engine, 'CONFIRMED');

  let r = createBook(engine, aib.token, { area: 140 });
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'WINDOW_NOT_NEGOTIATING');
  assert.equal(engine.d.budgetBooks.length, 1, '不得产生僵尸版本');

  // SPLIT 给专用错误码
  winOf(engine).status = 'SPLIT';
  r = createBook(engine, aib.token, { area: 140 });
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'WINDOW_SPLIT');

  winOf(engine).status = 'CONFIRMED';
  assert.equal(renegotiate(engine, own.token).status, 200);
  r = createBook(engine, aib.token, { area: 140 });
  assert.equal(r.status, 200, '重议后必须放行出稿');
  assert.equal(engine.d.budgetBooks.length, 2);
  assert.equal(r.body.data.book.version, 2);
});

test('取代：重议后 v2 四步签完 → v1 SUPERSEDED、指针切 v2、active 恒 1 条', () => {
  const engine = makeEngine();
  const { book: v1, own, aib, des, pma } = prepare(engine, 'CONFIRMED');
  assert.equal(winOf(engine).currentBookId, v1.id);

  renegotiate(engine, own.token);
  const v2 = createBook(engine, aib.token, { area: 140 }).body.data.book;
  assert.equal(winOf(engine).currentBookId, v1.id, '出稿不改指针（缓存不是真源）');

  approve(engine, v2.id, 'design', des.token);
  approve(engine, v2.id, 'manager', pma.token);
  assert.equal(bookOf(engine, v1.id).status, 'CONFIRMED', 'v1 在 v2 owner 签之前仍是唯一生效版本');
  assert.equal(winOf(engine).currentBookId, v1.id, '非 owner 签署不动指针');

  const r = approve(engine, v2.id, 'owner', own.token);
  assert.equal(r.status, 200);

  const old = bookOf(engine, v1.id);
  assert.equal(old.status, 'SUPERSEDED');
  assert.equal(old.supersededBy, v2.id, 'supersededBy 存后继【书】id');
  assert.ok(old.supersededAt);
  // I3：被取代的书金额/签字永不再变
  assert.equal(old.amountTotal, 117760);
  assert.deepEqual(Object.keys(old.approval).sort(), ['ai', 'design', 'manager', 'owner']);

  assert.equal(bookOf(engine, v2.id).status, 'CONFIRMED');
  assert.equal(winOf(engine).status, 'CONFIRMED');
  assert.equal(winOf(engine).currentBookId, v2.id);
  assert.equal(engine.d.budgetBooks.filter((b) => b.status === 'CONFIRMED' || b.status === 'LOCKED').length, 1);

  const sup = engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_SUPERSEDED').pop();
  const detail = JSON.parse(sup.detail);
  assert.equal(detail.supersededByBook, v2.id);
  assert.equal(detail.wasLocked, false);
  assert.equal(detail.byOperator, own.acc.id, 'byOperator 记签新版的业主（取代是他签字的后果）');
});

test('取代 LOCKED：v1 已锁定归档 → 重议 → v2 签完 → v1 SUPERSEDED，档案只打标记不改状态，总数不变', () => {
  const engine = makeEngine();
  const { book: v1, own, aib, des, pma } = prepare(engine, 'LOCKED');
  const arc = engine.d.archives.find((a) => String(a.bookRef) === v1.id);
  assert.ok(arc, '锁定时应已生成档案');
  const archivesBefore = engine.d.archives.length;
  const arcSnapshot = JSON.parse(JSON.stringify(arc));

  renegotiate(engine, own.token);
  // 重议中：窗口 NEGOTIATING + 存在 LOCKED 书 —— 合同仍按 v1 执行，档案不得被打标记
  assert.equal(winOf(engine).status, 'NEGOTIATING');
  assert.equal(bookOf(engine, v1.id).status, 'LOCKED');
  assert.equal(engine.d.archives.find((a) => a.id === arc.id).supersededBy, undefined, '开始谈不等于作废');

  const v2 = createBook(engine, aib.token, { area: 140 }).body.data.book;
  approve(engine, v2.id, 'design', des.token);
  approve(engine, v2.id, 'manager', pma.token);
  approve(engine, v2.id, 'owner', own.token);

  assert.equal(bookOf(engine, v1.id).status, 'SUPERSEDED');
  const after = engine.d.archives.find((a) => a.id === arc.id);
  assert.equal(after.supersededBy, v2.id, '档案打血缘标记（值 = 后继书 id）');
  assert.ok(after.supersededAt);
  // 只加两个字段：status / amount / sealed / bookRef 全部原样
  assert.equal(after.status, 'ARCHIVED', '绝不能改 status（否则 ?status=ARCHIVED 过滤失效、屏 17 印英文）');
  assert.equal(after.amount, arcSnapshot.amount);
  assert.equal(after.sealed, arcSnapshot.sealed);
  assert.equal(after.bookRef, arcSnapshot.bookRef);
  assert.equal(Object.keys(after).length, Object.keys(arcSnapshot).length + 2, '只允许新增两个字段');
  // 不新增也不删除档案
  assert.equal(engine.d.archives.length, archivesBefore);

  const sup = JSON.parse(engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_SUPERSEDED').pop().detail);
  assert.equal(sup.wasLocked, true);
});

test('取代 / 自愈：同窗口存在多条 active 脏数据时全部取代，不报 500', () => {
  const engine = makeEngine();
  const { book: v1, own, aib, des, pma } = prepare(engine, 'CONFIRMED');
  renegotiate(engine, own.token);
  const v2 = createBook(engine, aib.token, { area: 140 }).body.data.book;

  // 人为造一条脏数据：又一本 CONFIRMED（违反 I1），模拟历史手工改库的后遗症
  engine.d.budgetBooks.push({
    ...JSON.parse(JSON.stringify(bookOf(engine, v1.id))),
    id: 'bb-PG-001-eng_budget-99', version: 99, status: 'CONFIRMED', bookNo: 'YS-2026-001-v99',
  });

  approve(engine, v2.id, 'design', des.token);
  approve(engine, v2.id, 'manager', pma.token);
  const r = approve(engine, v2.id, 'owner', own.token);
  assert.equal(r.status, 200, '不因脏数据报 500');
  assert.equal(bookOf(engine, v1.id).status, 'SUPERSEDED');
  assert.equal(bookOf(engine, 'bb-PG-001-eng_budget-99').status, 'SUPERSEDED');
  assert.equal(engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_SUPERSEDED').length, 2, '每条各记一条审计');
  assert.equal(engine.d.budgetBooks.filter((b) => b.status === 'CONFIRMED' || b.status === 'LOCKED').length, 1);
});

test('void / 仅 DRAFT / PENDING 可作废；金额与签字保留；重复作废幂等', () => {
  const engine = makeEngine();
  const { book, own } = prepare(engine, 'PENDING');
  const before = JSON.parse(JSON.stringify(bookOf(engine, book.id)));

  const r = voidBook(engine, book.id, own.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.changed, true);
  const v = bookOf(engine, book.id);
  assert.equal(v.status, 'VOID');
  assert.equal(v.voidedBy, own.acc.id);
  assert.ok(v.voidedAt);
  assert.equal(v.voidReason, '参数填错，重出');
  // 作废件仍是审计证据：金额/四段/签字全保留
  assert.equal(v.amountTotal, before.amountTotal);
  assert.deepEqual(v.segments, before.segments);
  assert.deepEqual(v.approval, before.approval);
  assert.equal(v.bookNo, before.bookNo);

  // 幂等：重复作废 changed:false，不重复写审计、不刷 voidedAt
  const auditCount = engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_VOIDED').length;
  const voidedAt = v.voidedAt;
  for (let i = 0; i < 2; i += 1) {
    const again = voidBook(engine, book.id, own.token);
    assert.equal(again.status, 200);
    assert.equal(again.body.data.changed, false);
  }
  assert.equal(engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_VOIDED').length, auditCount);
  assert.equal(bookOf(engine, book.id).voidedAt, voidedAt);

  // 作废后不得再有「待签步骤」：它是签了 design/manager 两步才被作废的，
  // 若只看签字时间会永远返回 nextStep='owner'，屏 32 会画出永远点不动的签署按钮
  assert.equal(r.body.data.nextStep, null, 'void 响应里的 nextStep 必须为 null');
  const listAfterVoid = GET(engine, '/api/v2/budget/books', own.token, { projectId: 'PG-001', windowType: 'eng_budget' });
  const inList = (listAfterVoid.body.data.items || []).find((b) => b.id === book.id);
  assert.ok(inList, '作废书仍应出现在列表里（作废是证据，不是删除）');
  assert.equal(inList.nextStep, null, 'GET /books 的 nextStep 同样必须为 null');

  // DRAFT 同样可作废
  const d2 = prepare(engine, 'NEGOTIATING');
  const draft = createBook(engine, d2.aib.token, { area: 150 }).body.data.book;
  const rd = voidBook(engine, draft.id, d2.own.token);
  assert.equal(rd.status, 200);
  assert.equal(bookOf(engine, draft.id).status, 'VOID');
});

test('void / CONFIRMED 与 LOCKED 不可作废（409 BOOK_NOT_VOIDABLE）；AI_BUDGET 无权', () => {
  // 三个场景各用独立 engine：同一组只能有一本 PENDING 可供操作
  const e1 = makeEngine();
  const confirmed = prepare(e1, 'CONFIRMED');
  let r = voidBook(e1, confirmed.book.id, confirmed.own.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'BOOK_NOT_VOIDABLE');
  assert.match(r.body.message, /重议/);

  const e2 = makeEngine();
  const locked = prepare(e2, 'LOCKED');
  r = voidBook(e2, locked.book.id, locked.own.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'BOOK_NOT_VOIDABLE');

  const engine = makeEngine();
  const pending = prepare(engine, 'PENDING');
  // 出稿人（AI）不能自己撤销自己出的稿
  r = voidBook(engine, pending.book.id, pending.aib.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'BOOK_VOID_FORBIDDEN');
  for (const name of ['des001', 'pma001', 'aid001']) {
    const u = mint(engine, name, { expiresAt: TOKEN_EXPIRES });
    assert.equal(voidBook(engine, pending.book.id, u.token).status, 403, `${name} 不应能作废`);
  }

  // 他组业主也不行
  const other = mint(engine, 'own002', { expiresAt: TOKEN_EXPIRES });
  assert.equal(voidBook(engine, pending.book.id, other.token).status, 403);

  // 理由必填
  const own = pending.own;
  r = voidBook(engine, pending.book.id, own.token, { reason: '' });
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'REASON_REQUIRED');

  // 停组
  engine.d.groups.find((g) => String(g.code) === 'PG-001').status = 'SUSPENDED';
  r = voidBook(engine, pending.book.id, own.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'GROUP_SUSPENDED');

  assert.equal(engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_VOIDED').length, 0);
});

test('void / 生产脏数据路径：窗口 CONFIRMED 且 v2 为 PENDING 时可直接作废（不要求窗口 NEGOTIATING）', () => {
  // 复刻云端真实脏态：旧代码在出稿时把指针指向 v2，留下「CONFIRMED 窗口 + PENDING 书」。
  // 这正是 void 端点存在的理由 —— 不需要先重议，直接把这本从未生效的稿作废。
  const engine = makeEngine();
  const { book: v1, own, des, pma } = prepare(engine, 'CONFIRMED');

  // 手工构造出「已存在的一本 PENDING v2」，模拟旧代码留下的行（不改窗口状态）
  engine.d.budgetBooks.push({
    id: 'bb-PG-001-eng_budget-2',
    groupId: 'grp-001', groupCode: 'PG-001', windowType: 'eng_budget',
    bookNo: 'YS-2026-001-v2', version: 2, status: 'PENDING',
    area: 128, tierKey: 'standard', unitPrice: 920, amountTotal: 117760,
    segments: { basic: 16486, material: 23552, labor: 45926, other: 31796 },
    approval: {
      ai: { by: 'gacct-aib-001', at: '2026-12-05T08:00:00.000Z' },
      design: { by: des.acc.id, at: '2026-12-05T08:10:00.000Z' },
      manager: { by: pma.acc.id, at: '2026-12-05T08:20:00.000Z' },
      owner: { by: null, at: null },
    },
    createdAt: '2026-12-05T08:00:00.000Z', createdBy: 'gacct-aib-001',
    confirmedAt: null, lockedAt: null, lockedBy: null,
  });
  winOf(engine).currentBookId = 'bb-PG-001-eng_budget-2';   // 旧代码留下的撒谎指针

  assert.equal(winOf(engine).status, 'CONFIRMED');
  const r = voidBook(engine, 'bb-PG-001-eng_budget-2', own.token);
  assert.equal(r.status, 200, '窗口状态不该阻挡作废（作废的是从未生效的稿）');
  assert.equal(bookOf(engine, 'bb-PG-001-eng_budget-2').status, 'VOID');
  assert.equal(bookOf(engine, v1.id).status, 'CONFIRMED', '真正生效的 v1 不受影响');
  // 作废不动指针（指针修复由 repair 脚本负责）
  assert.equal(winOf(engine).currentBookId, 'bb-PG-001-eng_budget-2');

  const audit = JSON.parse(engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_VOIDED').pop().detail);
  assert.deepEqual(audit.signedSteps, ['ai', 'design', 'manager'], '记录已签步，便于事后判断废纸进度');
  assert.equal(audit.amountTotal, 117760);
});

test('void / 作废后版本号不复用（I6）：新版本仍是 max(含 VOID)+1', () => {
  const engine = makeEngine();
  const { own, aib, des, pma } = prepare(engine, 'CONFIRMED');

  renegotiate(engine, own.token);
  const v2 = createBook(engine, aib.token, { area: 140 }).body.data.book;
  assert.equal(v2.version, 2);
  assert.equal(voidBook(engine, v2.id, own.token).status, 200);

  const v3 = createBook(engine, aib.token, { area: 150 }).body.data.book;
  assert.equal(v3.version, 3, '作废的 v2 仍占号，绝不复用 2');
  assert.equal(v3.id, 'bb-PG-001-eng_budget-3');
  assert.equal(bookOf(engine, v2.id).status, 'VOID', 'v2 仍是 VOID，不是 SUPERSEDED');

  // v3 走完 → 取代 v1（唯一 CONFIRMED），VOID 的 v2 不被触碰
  approve(engine, v3.id, 'design', des.token);
  approve(engine, v3.id, 'manager', pma.token);
  approve(engine, v3.id, 'owner', own.token);
  assert.equal(bookOf(engine, engine.d.budgetBooks.find((b) => b.version === 1).id).status, 'SUPERSEDED');
  assert.equal(bookOf(engine, v2.id).status, 'VOID');
});

test('指针 / currentBookId 只在 owner 签署时改写：出稿、定档、lock、void、renegotiate 都不动', () => {
  const engine = makeEngine();
  const { own, aib, des, pma } = prepare(engine, 'NEGOTIATING');

  // 出稿后仍为 null
  assert.equal(winOf(engine).currentBookId, null);
  // 再定档（换档）也不动
  decideTier(engine, own.token, 'deluxe');
  assert.equal(winOf(engine).currentBookId, null);

  const b1 = engine.d.budgetBooks[0];
  approve(engine, b1.id, 'design', des.token);
  approve(engine, b1.id, 'manager', pma.token);
  assert.equal(winOf(engine).currentBookId, null, '非 owner 签署不动指针');
  approve(engine, b1.id, 'owner', own.token);
  assert.equal(winOf(engine).currentBookId, b1.id);

  // lock 不动指针
  lockBook(engine, b1.id, own.token);
  assert.equal(winOf(engine).currentBookId, b1.id);

  // renegotiate 不动指针
  renegotiate(engine, own.token);
  assert.equal(winOf(engine).currentBookId, b1.id, '重议中合同仍按 v1 执行');

  // void 不动指针
  const b2 = createBook(engine, aib.token, { area: 140 }).body.data.book;
  const ptr = winOf(engine).currentBookId;
  voidBook(engine, b2.id, own.token);
  assert.equal(winOf(engine).currentBookId, ptr);

  // 指针永不为 DRAFT/PENDING/VOID/SUPERSEDED
  const active = engine.d.budgetBooks.filter((b) => b.id === winOf(engine).currentBookId);
  assert.equal(active.length, 1);
  assert.ok(['CONFIRMED', 'LOCKED'].includes(active[0].status));
});
