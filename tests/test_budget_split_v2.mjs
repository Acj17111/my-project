/**
 * 清单拆分（屏 33）契约测试
 *
 * 三件事一起锁：
 *   ① split / unsplit 端点与权限（本组 AI 预算员 + ADMIN，不含业主/设计）
 *   ② 拆分后窗口金额语义变化（mat = 材料+辅材、labor = 劳务、eng 仍是整屋总额）
 *   ③ 拆分 → 设计从清单发报价 → sentQuoteIds 回填 → unsplit 被 409 挡住（跨文件闭环）
 *
 * 三档数字来自设计稿（team-lead 已复核）：
 *   standard 117760 → 58880 / 50637 / 8243
 *   deluxe   220160 → 121088 / 83661 / 15411
 *   luxury   294400 → 161920 / 111872 / 20608
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';
import { TIERS, splitAmounts, splitCounts } from '../shared/budget_tiers.js';

const TMP_DIRS = [];
const makeEngine = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_sp_'));
  TMP_DIRS.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
};

function mint(engine, username) {
  const acc = engine.d.groupAccounts.find((a) => a.username === username);
  assert.ok(acc, `seed 里应有账号 ${username}`);
  const token = `tok-${username}`;
  engine.d.sessions[token] = {
    userId: acc.id,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
  };
  return { token, acc };
}

const POST = (engine, p, body, token) =>
  engine.request({ method: 'POST', path: p, body: body || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });
const GET = (engine, p, token, query) =>
  engine.request({ method: 'GET', path: p, query: query || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

const approve = (engine, id, step, token) => POST(engine, `/api/v2/budget/books/${id}/approve`, { step }, token);
const splitBook = (engine, id, token) => POST(engine, `/api/v2/budget/books/${id}/split`, {}, token);
const unsplitBook = (engine, id, token) => POST(engine, `/api/v2/budget/books/${id}/unsplit`, {}, token);

const bookOf = (engine, id) => engine.d.budgetBooks.find((b) => b.id === id);
const winOf = (engine, wt = 'eng_budget', code = 'PG-001') =>
  engine.d.budgetWindows.find((w) => String(w.groupCode) === code && w.windowType === wt);
const windowItems = (engine, token) =>
  GET(engine, '/api/v2/budget/windows', token, { projectId: 'PG-001' }).body.data.items;

/** 建一本 CONFIRMED 的书（定档 → 出稿 → 四步签完） */
function confirmedBook(engine, tierKey = 'standard') {
  const own = mint(engine, 'own001');
  const aib = mint(engine, 'aib001');
  const des = mint(engine, 'des001');
  const pma = mint(engine, 'pma001');
  POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey, area: 128 }, own.token);
  const book = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128 }, aib.token).body.data.book;
  approve(engine, book.id, 'design', des.token);
  approve(engine, book.id, 'manager', pma.token);
  approve(engine, book.id, 'owner', own.token);
  return { book, own, aib, des, pma };
}

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

test('split / 三档金额与项数精确等于设计稿，且三清单之和 === 总额', () => {
  // 纯函数层：与端点无关地锁死数字（端点只是把它写进 book.split）
  const cases = [
    ['standard', 117760, [58880, 50637, 8243], [38, 16, 6]],
    ['deluxe', 220160, [121088, 83661, 15411], [42, 18, 6]],
    ['luxury', 294400, [161920, 111872, 20608], [46, 20, 8]],
  ];
  for (const [tierKey, total, amounts, counts] of cases) {
    assert.equal(TIERS[tierKey].unitPriceTarget * 128, total, `${tierKey} 总额`);
    const a = splitAmounts(total, tierKey);
    assert.deepEqual([a.material, a.labor, a.auxiliary], amounts, `${tierKey} 三清单金额`);
    assert.equal(a.material + a.labor + a.auxiliary, total, `${tierKey} 三者之和必须 === 总额`);
    const c = splitCounts(tierKey);
    assert.deepEqual([c.material, c.labor, c.auxiliary], counts, `${tierKey} 项数`);
  }

  // 端点写进 book.split 的数字必须与纯函数一致
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const r = splitBook(engine, book.id, aib.token);
  assert.equal(r.status, 200);
  const L = r.body.data.split.lists;
  assert.deepEqual(
    [L.material.amount, L.labor.amount, L.auxiliary.amount],
    [58880, 50637, 8243],
  );
  assert.deepEqual([L.material.count, L.labor.count, L.auxiliary.count], [38, 16, 6]);
  assert.deepEqual([L.material.ratio, L.labor.ratio, L.auxiliary.ratio], [0.5, 0.43, 0.07], 'ratio 取自该档 split');
  assert.equal(L.material.label, '材料清单');
  assert.equal(L.auxiliary.label, '施工辅材');
  for (const k of ['material', 'labor', 'auxiliary']) assert.deepEqual(L[k].sentQuoteIds, [], '拆分时不产生已发送记录');
  assert.equal(r.body.data.book.split.amountTotal, 117760);
  assert.equal(r.body.data.book.split.tierKey, 'standard');
  assert.equal(r.body.data.book.split.by, aib.acc.id);
});

test('split / 权限：本组 AI 预算员与 ADMIN 可拆；业主/设计/项管/供应商/他组 AI 全 403', () => {
  const engine = makeEngine();
  const { book } = confirmedBook(engine);

  // 出稿人是 AI，但拆分的权限只给「本组席位 AI」——他组 aib003 不行
  for (const name of ['own001', 'des001', 'pma001', 'mat001', 'con001', 'aid001', 'aib003']) {
    const u = mint(engine, name);
    const r = splitBook(engine, book.id, u.token);
    assert.equal(r.status, 403, `${name} 不应能拆分`);
    assert.equal(r.body.errCode, 'BOOK_SPLIT_FORBIDDEN');
  }
  assert.equal(bookOf(engine, book.id).split, undefined, '无权限时不得留下 split');
  assert.equal(winOf(engine).status, 'CONFIRMED');

  // 本组 AI 可以
  const aib = mint(engine, 'aib001');
  assert.equal(splitBook(engine, book.id, aib.token).status, 200);

  // ADMIN 也可以，审计记 byAdmin
  const engine2 = makeEngine();
  const b2 = confirmedBook(engine2);
  const admin = mint(engine2, 'admin');
  const r2 = splitBook(engine2, b2.book.id, admin.token);
  assert.equal(r2.status, 200);
  const detail = JSON.parse(engine2.d.audit.filter((a) => a.action === 'BUDGET_BOOK_SPLIT').pop().detail);
  assert.equal(detail.byAdmin, true);
});

test('split / 停组：AI 预算员与 ADMIN 都被拦（403 GROUP_SUSPENDED）', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  engine.d.groups.find((g) => String(g.code) === 'PG-001').status = 'SUSPENDED';

  let r = splitBook(engine, book.id, aib.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'GROUP_SUSPENDED');

  const admin = mint(engine, 'admin');
  r = splitBook(engine, book.id, admin.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'GROUP_SUSPENDED');
  assert.equal(winOf(engine).status, 'CONFIRMED', '停组时窗口状态不变');
});

test('split / 前置：DRAFT、PENDING 不能拆（409 BOOK_NOT_CONFIRMED）', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001');
  const aib = mint(engine, 'aib001');
  const des = mint(engine, 'des001');
  POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: 'standard', area: 128 }, own.token);
  const draft = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128 }, aib.token).body.data.book;

  let r = splitBook(engine, draft.id, aib.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'BOOK_NOT_CONFIRMED');

  approve(engine, draft.id, 'design', des.token);   // → PENDING
  r = splitBook(engine, draft.id, aib.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'BOOK_NOT_CONFIRMED');

  // 书不存在
  r = splitBook(engine, 'bb-PG-001-eng_budget-99', aib.token);
  assert.equal(r.status, 404);
  assert.equal(r.body.errCode, 'BOOK_NOT_FOUND');

  // 未登录
  assert.equal(POST(engine, `/api/v2/budget/books/${draft.id}/split`, {}, null).status, 401);
});

test('split / 幂等：重复拆 changed:false，split.at 不刷新、审计不增、窗口不变', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);

  const first = splitBook(engine, book.id, aib.token);
  assert.equal(first.body.data.changed, true);
  const splitAt = bookOf(engine, book.id).split.at;
  const winUpdatedAt = winOf(engine).updatedAt;
  const auditCount = engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_SPLIT').length;

  for (let i = 0; i < 2; i += 1) {
    const again = splitBook(engine, book.id, aib.token);
    assert.equal(again.status, 200);
    assert.equal(again.body.data.changed, false);
    assert.deepEqual(again.body.data.split.lists.material.sentQuoteIds, []);
  }
  assert.equal(bookOf(engine, book.id).split.at, splitAt, 'split.at 不得被刷新');
  assert.equal(winOf(engine).updatedAt, winUpdatedAt, '窗口 updatedAt 不得被刷新');
  assert.equal(engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_SPLIT').length, auditCount, '不得重复写审计');
});

test('split / 窗口：拆后 eng=SPLIT，定档/重议/出稿三条写路径被挡，但锁定放行', () => {
  const engine = makeEngine();
  const { book, own, aib, des } = confirmedBook(engine);
  assert.equal(winOf(engine).status, 'CONFIRMED');
  splitBook(engine, book.id, aib.token);

  const w = winOf(engine);
  assert.equal(w.status, 'SPLIT');
  assert.ok(w.splitAt);

  // ① 定档
  let r = POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: 'luxury', area: 128 }, own.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'WINDOW_LOCKED');
  assert.equal(winOf(engine).tierKey, 'standard');

  // ② 重议
  r = POST(engine, '/api/v2/budget/window/PG-001/renegotiate', { reason: '拆完想改' }, own.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'WINDOW_SPLIT');

  // ③ 出稿
  r = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128 }, aib.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'WINDOW_SPLIT');

  // ④ 锁定 —— 【放行】。曾按「清单口径档案对不上整档合同」挡过，但那个理由不成立：
  //    归档写的是 book.amountTotal（整档 117,760），清单明细靠 bookRef 回查 book.split。
  //    且「不许锁定 + 不许撤回」会让拆过的书永久卡死（清单一发出，unsplit 就 409）。
  //    这里断言 200，并核对档案金额确实是整档而非任何一张清单。
  r = POST(engine, `/api/v2/budget/books/${book.id}/lock`, {}, own.token);
  assert.equal(r.status, 200, '拆分后应允许锁定归档');
  assert.equal(r.body.data.changed, true);
  assert.equal(engine.d.archives.length, 271, '应新增一条档案');
  const arc = engine.d.archives[engine.d.archives.length - 1];
  assert.equal(arc.amount, 117760, '归档金额是整档总额，不是任何一张清单');
  assert.equal(arc.bookRef, book.id);
  assert.equal(Object.prototype.hasOwnProperty.call(arc, 'split'), false, '清单明细不入档案，靠 bookRef 回查');
  assert.ok(/已拆分为材料\/劳务\/辅材三清单/.test(arc.note), 'note 必须点明已拆分，否则档案看起来与普通归档无异');
  assert.equal(winOf(engine).status, 'SPLIT', '锁定不改窗口状态，窗口仍停在 SPLIT');

  // 锁定后再 unsplit 必须被挡（否则书已归档不可变、窗口却被改回 CONFIRMED）
  r = unsplitBook(engine, book.id, aib.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'BOOK_NOT_CONFIRMED');
  assert.ok(bookOf(engine, book.id).split, '被拒后 split 必须还在');

  // 签署仍被挡：上一步已把它锁定，所以是 BOOK_LOCKED（且此前 CONFIRMED 状态下本就不可再签）
  r = approve(engine, book.id, 'design', des.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'BOOK_LOCKED');
});

test('unsplit / 成功：删 split、回 CONFIRMED、清 splitAt，金额回退整档口径', () => {
  const engine = makeEngine();
  const { book, own, aib } = confirmedBook(engine);
  splitBook(engine, book.id, aib.token);

  const before = windowItems(engine, own.token);
  assert.equal(before.find((x) => x.windowType === 'mat_budget').amountTotal, 67123, '拆后 mat = 58880 + 8243');

  const r = unsplitBook(engine, book.id, aib.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.changed, true);
  assert.equal(r.body.data.book.split, undefined, 'split 必须整块删除');
  assert.equal(r.body.data.book.unsplitBy, aib.acc.id);
  assert.ok(r.body.data.book.unsplitAt);

  const w = winOf(engine);
  assert.equal(w.status, 'CONFIRMED');
  assert.equal(w.splitAt, undefined, 'splitAt 一并清掉');

  const after2 = windowItems(engine, own.token);
  assert.deepEqual([...new Set(after2.map((x) => x.amountTotal))], [117760], '撤回后三窗口都回整档总额');

  // 幂等/边界：再撤一次 → 409（已无 split）
  const again = unsplitBook(engine, book.id, aib.token);
  assert.equal(again.status, 409);
  assert.equal(again.body.errCode, 'BOOK_NOT_SPLIT');
});

test('unsplit / 权限与停组：与 split 同口径', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  splitBook(engine, book.id, aib.token);

  for (const name of ['own001', 'des001', 'pma001', 'aib003']) {
    const u = mint(engine, name);
    const r = unsplitBook(engine, book.id, u.token);
    assert.equal(r.status, 403, `${name} 不应能撤回`);
    assert.equal(r.body.errCode, 'BOOK_SPLIT_FORBIDDEN');
  }
  assert.ok(bookOf(engine, book.id).split, '无权限时 split 必须还在');

  engine.d.groups.find((g) => String(g.code) === 'PG-001').status = 'SUSPENDED';
  const r = unsplitBook(engine, book.id, aib.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'GROUP_SUSPENDED');
});

test('窗口金额 / 拆分后 mat=材料+辅材、labor=劳务、eng 不变；amountSource 标注来源', () => {
  const engine = makeEngine();
  const { book, own, aib } = confirmedBook(engine);

  // 未拆：三窗口都是整档总额
  const pre = windowItems(engine, own.token);
  assert.deepEqual(pre.map((x) => x.amountTotal), [117760, 117760, 117760]);
  assert.deepEqual([...new Set(pre.map((x) => x.amountSource))], ['tier_total']);

  splitBook(engine, book.id, aib.token);
  const post = windowItems(engine, own.token);
  const eng = post.find((x) => x.windowType === 'eng_budget');
  const mat = post.find((x) => x.windowType === 'mat_budget');
  const labor = post.find((x) => x.windowType === 'labor_budget');

  assert.equal(eng.amountTotal, 117760, 'eng 仍是整屋总额');
  assert.equal(eng.amountSource, 'tier_total');
  assert.equal(mat.amountTotal, 58880 + 8243, 'mat = 材料 + 辅材（屏 34 matTotal）');
  assert.equal(mat.amountSource, 'split_material');
  assert.equal(labor.amountTotal, 50637, 'labor = 劳务（屏 37）');
  assert.equal(labor.amountSource, 'split_labor');
  assert.deepEqual([...new Set(post.map((x) => x.amountBasis))], ['measured'], '面积口径不受拆分影响');

  // 四段只在「整屋预算」口径下有意义：
  //   · eng 拆分后仍是整屋总额 → 四段照常，且和 === amountTotal
  //   · mat/labor 拆分后金额是清单口径，再摊四段就是双重口径套用
  //     （会得到「材料窗口 ¥67,123，其中主材 ¥13,425」这种没人能解读的表述）→ 必须 null
  const engSeg = eng.segments;
  assert.ok(engSeg, 'eng 拆分后仍应有四段');
  assert.equal(engSeg.basic + engSeg.material + engSeg.labor + engSeg.other, eng.amountTotal,
    'eng 四段和 === amountTotal');
  assert.equal(mat.segments, null, 'mat 拆分后四段必须为 null（清单口径不适用四段）');
  assert.equal(labor.segments, null, 'labor 拆分后四段必须为 null');
});

test('闭环 / split → 设计从清单发报价 → sentQuoteIds 回填 → unsplit 被 409 挡住', () => {
  const engine = makeEngine();
  const { book, own, aib, des } = confirmedBook(engine);
  splitBook(engine, book.id, aib.token);

  // C1（业主总价确认）是发送报价的前置守卫，这里直接补齐该事实
  const st = engine.d.flowStates.find((x) => String(x.projectId) === 'PG-001');
  st.ownerPriceConfirmed = { confirmed: true, by: own.acc.id, at: new Date().toISOString() };

  // 设计从「材料清单」发报价：带 sourceBookId + listKey
  const rq = POST(engine, '/api/flow/quotes', {
    projectId: 'PG-001',
    toUserIds: ['gacct-mat-001'],
    items: [{ name: '主材包', spec: '标准', unit: '批', qty: 1 }],
    note: '材料清单第 1 批',
    sourceBookId: book.id,
    listKey: 'material',
  }, des.token);
  assert.equal(rq.status, 200, '带来源的报价应能发出');
  const quoteId = rq.body.data.quote.id;
  assert.equal(rq.body.data.quote.sourceBookId, book.id, 'quote 记录来源书');
  assert.equal(rq.body.data.quote.listKey, 'material');

  // 回填到 split.lists.material.sentQuoteIds
  const sent = bookOf(engine, book.id).split.lists.material.sentQuoteIds;
  assert.deepEqual(sent, [quoteId], 'sentQuoteIds 必须回填 quote id');
  assert.deepEqual(bookOf(engine, book.id).split.lists.labor.sentQuoteIds, [], '其他清单不受影响');

  // 已发送 → unsplit 被挡
  const ru = unsplitBook(engine, book.id, aib.token);
  assert.equal(ru.status, 409);
  assert.equal(ru.body.errCode, 'SPLIT_ALREADY_SENT');
  assert.match(ru.body.message, /material/);
  assert.ok(bookOf(engine, book.id).split, '被拒时 split 必须还在');
  assert.equal(winOf(engine).status, 'SPLIT');
});

test('闭环 / 来源校验：非法 listKey、未拆的书、跨组来源都被拒；不带来源仍走原逻辑', () => {
  const engine = makeEngine();
  const { book, own, aib, des } = confirmedBook(engine);
  const st = engine.d.flowStates.find((x) => String(x.projectId) === 'PG-001');
  st.ownerPriceConfirmed = { confirmed: true, by: own.acc.id, at: new Date().toISOString() };

  const base = { projectId: 'PG-001', toUserIds: ['gacct-mat-001'], items: [{ name: 'x' }] };

  // 未拆时带来源 → 409 BOOK_NOT_SPLIT
  let r = POST(engine, '/api/flow/quotes', { ...base, sourceBookId: book.id, listKey: 'material' }, des.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'BOOK_NOT_SPLIT');

  splitBook(engine, book.id, aib.token);

  // 只给一个参数 → 400
  r = POST(engine, '/api/flow/quotes', { ...base, sourceBookId: book.id }, des.token);
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'INVALID_SOURCE');
  r = POST(engine, '/api/flow/quotes', { ...base, listKey: 'material' }, des.token);
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'INVALID_SOURCE');

  // 非法 listKey
  r = POST(engine, '/api/flow/quotes', { ...base, sourceBookId: book.id, listKey: 'basic' }, des.token);
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'INVALID_SOURCE');

  // 来源书不存在
  r = POST(engine, '/api/flow/quotes', { ...base, sourceBookId: 'bb-nope', listKey: 'material' }, des.token);
  assert.equal(r.status, 404);
  assert.equal(r.body.errCode, 'BOOK_NOT_FOUND');

  // 不带来源 → 原逻辑照旧，quote 上 sourceBookId/listKey 为 null
  r = POST(engine, '/api/flow/quotes', base, des.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.quote.sourceBookId, null);
  assert.equal(r.body.data.quote.listKey, null);
  // 没有来源就不该回填任何清单
  for (const k of ['material', 'labor', 'auxiliary']) {
    assert.deepEqual(bookOf(engine, book.id).split.lists[k].sentQuoteIds, []);
  }
});

test('GET /books 返回 split：刷新页面后前端仍知道已拆（否则拆分按钮会复活）', () => {
  const engine = makeEngine();
  const { book, own, aib } = confirmedBook(engine);
  const booksOf = (token) => GET(engine, '/api/v2/budget/books', token, { projectId: 'PG-001', windowType: 'eng_budget' }).body.data.items;

  // 未拆：split 必须是 null 而不是 undefined —— 前端据「=== null」判断按钮形态，
  // 给 undefined 会让「字段不存在」和「未拆分」两种情况混在一起
  const before = booksOf(own.token).find((b) => b.id === book.id);
  assert.equal(before.split, null, '未拆时 split 必须显式 null');

  splitBook(engine, book.id, aib.token);
  const after = booksOf(own.token).find((b) => b.id === book.id);
  assert.ok(after.split, 'GET /books 必须返回 split，否则刷新后前端不知道已拆');
  assert.equal(after.split.lists.material.amount, 58880);
  assert.equal(after.split.lists.material.count, 38);
  assert.equal(after.split.lists.labor.amount, 50637);
  assert.equal(after.split.lists.auxiliary.amount, 8243);
  assert.deepEqual(after.split.lists.material.sentQuoteIds, [], '刚拆完还没发送');
  assert.equal(after.split.amountTotal, 117760, '拆分记录里保留原总额，便于对账');

  // 撤回后回到 null
  unsplitBook(engine, book.id, aib.token);
  const undone = booksOf(own.token).find((b) => b.id === book.id);
  assert.equal(undone.split, null, '撤回后 split 必须回到 null');
});

/* ===========================================================================
 * 回归：幂等判据必须看「本书」状态，不能看「窗口」状态
 *
 * 【为什么补这条】2026-12-10 修正前，split 的幂等分支写的是：
 *     if (win.status === 'SPLIT' && book.split) → changed:false
 * 它把窗口级投影当成了书级判据。现有 12 条测试**没有一条能抓到这个错误** ——
 * 因为所有用例里窗口 SPLIT 与本书 split 总是同时成立，两个判据结果一致。
 *
 * 这里用「篡改数据法」制造分歧：手工把窗口置为 SPLIT，
 * 但让本书处于 CONFIRMED 且尚未拆分（= 真实可能出现的状态：别的书拆过，这本没拆）。
 *
 *   旧判据：window=SPLIT 且 book.split 为 undefined → `win.status==='SPLIT' && book.split`
 *           因 book.split 为假 → 仍走重建路径，**实际也能通过**。
 *   所以还要造第二种分歧：窗口 SPLIT，本书 CONFIRMED 且**已有 split**（= 已拆过的书），
 *   但把窗口改成 CONFIRMED（模拟「窗口状态是投影、可能与书不一致」）。
 *       旧判据：win.status!=='SPLIT' → 跳过幂等 → 重建 split，**覆盖原 split.at 并重写审计**。
 *       新判据：book.status==='CONFIRMED' && book.split → 命中幂等，changed:false。
 * =========================================================================== */
test('split / 幂等判据看本书而非窗口：窗口状态与书不一致时仍不得重建', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);

  const first = splitBook(engine, book.id, aib.token);
  assert.equal(first.body.data.changed, true);
  const splitAt = bookOf(engine, book.id).split.at;
  const auditCount = engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_SPLIT').length;

  // 篡改：把窗口状态改回 CONFIRMED，模拟「窗口状态是投影、与书不同步」
  //（本项目实测出现过 PG-001 窗口 CONFIRMED 却没有 CONFIRMED 书的情形）
  winOf(engine).status = 'CONFIRMED';

  const again = splitBook(engine, book.id, aib.token);
  assert.equal(again.status, 200);
  assert.equal(again.body.data.changed, false, '本书已拆，无论窗口状态如何都必须 changed:false');
  assert.equal(bookOf(engine, book.id).split.at, splitAt, 'split.at 不得被刷新');
  assert.equal(
    engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_SPLIT').length,
    auditCount,
    '不得重复写 BUDGET_BOOK_SPLIT 审计',
  );
  // 幂等分支只读不写：窗口状态不应被这次调用"顺手"改回 SPLIT
  assert.equal(winOf(engine).status, 'CONFIRMED', '幂等分支不得写窗口状态');
});

/* ===========================================================================
 * 查漏（屏 33 标题「报价清单拆分**与查漏**」的轻量版 · #2-A）
 *
 * 【轻量到什么程度】`book.split.lists[*]` 只有 {ratio, amount, count}，没有条目明细，
 * 所以查不了「少了哪个条目」—— 那要先建清单条目模型，属独立功能。
 * 这里只查「钱和项对不对得上」：三清单之和 === 整档总额、项数 === 档位配置、
 * 与当前算法复算一致、清单恰为 3 张（不多不少）。
 *
 * 【为什么 checks 只在响应里】它是纯派生计算，落库会造出第二个真源
 * （档位常量一改，库里的 checks 就是「上一次算过的结论」）。故：
 *   ① 响应带 checks；② book.split 的结构与落盘内容一个字都不许多。
 * =========================================================================== */
test('查漏 / split 响应带 checks 四项全过；checks 只在响应里，book.split 结构不变', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);

  const r = splitBook(engine, book.id, aib.token);
  assert.equal(r.status, 200);
  const d = r.body.data;
  assert.ok(d.checks, 'split 响应必须带 checks');
  assert.equal(d.checks.ok, true);
  assert.equal(d.checks.items.length, 4);
  assert.deepEqual(d.checks.items.map((x) => x.code), ['C1', 'C2', 'C3', 'C4']);
  for (const it of d.checks.items) {
    assert.equal(it.ok, true, `${it.code} 应通过：${it.detail}`);
    assert.ok(it.label && it.detail, `${it.code} 必须带人能读懂的 label 与 detail`);
  }
  // C4 是「清单数量恰为 3 张」，detail 应点名三张清单
  // 【2026-12-10 改】C4 原本是「差额补齐落在辅材」，与 C3 完全等价（穷举 4380 组零分歧），
  // 已替换为「清单数量」检查 —— 它能抓住「lists 多出第 4 张清单」这个旧实现四项全过的盲区。
  // 断言随之从「detail 含三个金额」改为「detail 点名三张清单」。
  assert.match(d.checks.items.find((x) => x.code === 'C4').detail, /material.*labor.*auxiliary/);

  // ---- 不落库：响应里的 book.split 与磁盘上的 book.split 都不许出现 checks ----
  assert.equal(Object.prototype.hasOwnProperty.call(d.book.split, 'checks'), false,
    'checks 是派生数据，写进 book.split 就成了第二个真源');
  const persisted = bookOf(engine, book.id).split;
  assert.equal(Object.prototype.hasOwnProperty.call(persisted, 'checks'), false);
  assert.deepEqual(Object.keys(persisted).sort(), ['amountTotal', 'at', 'by', 'lists', 'tierKey'],
    'book.split 的结构必须与改动前完全一致（只加响应字段，不改持久化结构）');
  // GET /books 走的也是 book.split 本身，故它同样不该带 checks
  const listed = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' })
    .body.data.items.find((b) => b.id === book.id);
  assert.equal(Object.prototype.hasOwnProperty.call(listed.split, 'checks'), false);
});

test('查漏 / C1 能发现三清单金额对不上总额；幂等分支（changed:false）也带 checks', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  splitBook(engine, book.id, aib.token);

  // 手改数据：材料清单金额 +1，三清单之和不再等于整档总额
  bookOf(engine, book.id).split.lists.material.amount += 1;

  // 命中幂等分支（本书 CONFIRMED 且已有 split）—— 顺带验证幂等分支确实带 checks
  const again = splitBook(engine, book.id, aib.token);
  assert.equal(again.status, 200);
  assert.equal(again.body.data.changed, false);
  assert.ok(again.body.data.checks,
    '幂等分支不带 checks 的话，重复点拆分时屏 33 会闪回「未包含查漏结果」');
  assert.equal(again.body.data.checks.ok, false);
  const c1 = again.body.data.checks.items.find((x) => x.code === 'C1');
  assert.equal(c1.ok, false, '金额被改错必须被 C1 抓到');
  assert.match(c1.detail, /差 1/);
});

test('查漏 / C3 能发现存量 split 与当前档位算法的漂移（换 tierKey 复算对不上）', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  splitBook(engine, book.id, aib.token);

  // 模拟「拆分之后档位被改过」：书的 tierKey 换成奢华档，而 split 里还是标准档的数字。
  // 这类漂移不会报错，只会在对账时吓人一跳，所以要能查出来。
  bookOf(engine, book.id).tierKey = 'luxury';
  const again = splitBook(engine, book.id, aib.token);
  assert.equal(again.status, 200);
  const checks = again.body.data.checks;
  assert.equal(checks.ok, false);
  const c3 = checks.items.find((x) => x.code === 'C3');
  assert.equal(c3.ok, false, '复算不一致必须被 C3 抓到');
  assert.match(c3.detail, /不一致/);
  // C1 仍然成立（三清单之和还是那个总额）—— 说明四项确实是各查一件事，不是一红全红
  assert.equal(checks.items.find((x) => x.code === 'C1').ok, true);
});

/* ===========================================================================
 * 查漏 · GET /books 也带 checks（刷新页面后仍能看到查漏结论）
 *
 * 【为什么需要这条】POST /split 的响应只在「刚拆完那一刻」存在。用户刷新页面时
 * 屏 33 只能靠 GET /books 取数，若列表不带 checks，界面会显示「未包含查漏结果」——
 * 明明刚拆过、明明查过，看起来像功能坏了。
 *
 * 【为什么服务端现算而不落库】落库会变成「上一次算过的结论」：档位常量一改，
 * 库里的 checks 还是旧的，界面却当它是当前的。现算 4 次整数比较，成本可忽略。
 * =========================================================================== */
test('查漏 / GET /books 对已拆的书现算 checks；未拆的书给 null 而不是假装通过', () => {
  const engine = makeEngine();
  const { book, own, aib } = confirmedBook(engine);
  const booksOf = (token) => GET(engine, '/api/v2/budget/books', token, { projectId: 'PG-001', windowType: 'eng_budget' }).body.data.items;

  // 拆之前：未拆 → checks 必须是 null（前端据此显示「未校验」）
  const pre = booksOf(own.token).find((b) => b.id === book.id);
  assert.equal(pre.split, null, '未拆时 split 为 null');
  assert.equal(pre.checks, null, '未拆时 checks 必须为 null —— 不能给一个「通过」骗前端');

  // 拆之后：列表必须带 checks，且与 POST 响应里的一致
  splitBook(engine, book.id, aib.token);
  const post = booksOf(own.token).find((b) => b.id === book.id);
  assert.ok(post.checks, '已拆的书，GET /books 必须带 checks，否则刷新后看不到结论');
  assert.equal(post.checks.ok, true, '正常拆分应四项全过');
  assert.equal(post.checks.items.length, 4, '四项检查');
  assert.deepEqual(post.checks.items.map((x) => x.code), ['C1', 'C2', 'C3', 'C4']);

  // 现算的证据：数据库里的 book.split 仍然没有 checks（没有被落库污染）
  assert.equal(
    Object.prototype.hasOwnProperty.call(bookOf(engine, book.id).split, 'checks'),
    false,
    'checks 不得落库 —— 它必须是现算的派生值',
  );

  // 撤回后：split 没了，checks 也应回到 null
  unsplitBook(engine, book.id, aib.token);
  const after = booksOf(own.token).find((b) => b.id === book.id);
  assert.equal(after.split, null);
  assert.equal(after.checks, null, '撤回后 checks 必须回 null');
});

/* ===========================================================================
 * 查漏 · C4「清单数量恰为 3 张」
 *
 * 【为什么补这条】C4 原本是「差额补齐落在辅材」，与 C3 完全等价 ——
 * 两者都是 splitAmounts 那四行算术的复述，穷举 4380 组分歧 0 次。
 * 后果有二：① 屏 33 写「4 项全部一致」，实际只有 3 个独立事实；
 * ② 它抓不住「lists 多出第 4 张清单」——旧 C1 只把写死的三个键相加，
 *    多出来的那张清单里的钱在 C1/C2/C3 里完全不可见，四项全过。
 * 换成「清单数量」后，这个盲区被补上了。
 * =========================================================================== */
test('查漏 / C4 清单数量：多出第 4 张清单或多/缺清单都能被抓到', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  splitBook(engine, book.id, aib.token);

  const reSplit = () => splitBook(engine, book.id, aib.token);   // 走幂等分支拿 checks

  // 基线：正常三张 → C4 绿
  let ck = reSplit().body.data.checks;
  assert.equal(ck.items.find((x) => x.code === 'C4').ok, true, '正常三张清单 C4 应通过');
  assert.match(ck.items.find((x) => x.code === 'C4').detail, /material.*labor.*auxiliary/);

  // ---- 关键：多出第 4 张带金额的清单 ----
  // 这是旧 C4 抓不住、且旧 C1/C2/C3 也全都看不见的盲区
  const sp = bookOf(engine, book.id).split;
  sp.lists.extra = { key: 'extra', label: '第四张', ratio: 0, amount: 500, count: 0 };
  ck = reSplit().body.data.checks;
  const c4 = ck.items.find((x) => x.code === 'C4');
  assert.equal(c4.ok, false, '多出第 4 张清单必须被 C4 抓到（这正是替换旧 C4 的理由）');
  assert.match(c4.detail, /多出.*extra/, 'detail 要点名多出的键');
  assert.equal(ck.ok, false, '整体结论必须变红');
  // C1 仍然成立：它只累加三个写死的键，500 元不在其中
  assert.equal(ck.items.find((x) => x.code === 'C1').ok, true, 'C1 只加三键，看不到第 4 张的钱');

  // ---- 缺清单 ----
  delete sp.lists.extra;
  delete sp.lists.auxiliary;
  ck = reSplit().body.data.checks;
  const c4b = ck.items.find((x) => x.code === 'C4');
  assert.equal(c4b.ok, false, '缺 auxiliary 必须被 C4 抓到');
  assert.match(c4b.detail, /缺.*auxiliary/, 'detail 要点明缺哪张');
});
