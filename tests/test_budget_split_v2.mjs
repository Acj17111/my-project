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
