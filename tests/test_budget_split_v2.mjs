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
import { TIERS, splitAmounts, splitCounts, splitChecks } from '../shared/budget_tiers.js';

import { mint } from './helpers_v2.mjs';
const TMP_DIRS = [];
// 会话 token 的过期时间：显式固定，不再用 `new Date(Date.now()+3600*1000)`。
// 原来那个写法依赖「跑测试那天的真实时钟」，且与本文件 engine 的 clock 无关 ——
// 属于「测试结果取决于今天是几号」的脆弱性。固定成远期值后行为确定。
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';
const makeEngine = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_sp_'));
  TMP_DIRS.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
};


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
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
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
    const u = mint(engine, name, { expiresAt: TOKEN_EXPIRES });
    const r = splitBook(engine, book.id, u.token);
    assert.equal(r.status, 403, `${name} 不应能拆分`);
    assert.equal(r.body.errCode, 'BOOK_SPLIT_FORBIDDEN');
  }
  assert.equal(bookOf(engine, book.id).split, undefined, '无权限时不得留下 split');
  assert.equal(winOf(engine).status, 'CONFIRMED');

  // 本组 AI 可以
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  assert.equal(splitBook(engine, book.id, aib.token).status, 200);

  // ADMIN 也可以，审计记 byAdmin
  const engine2 = makeEngine();
  const b2 = confirmedBook(engine2);
  const admin = mint(engine2, 'admin', { expiresAt: TOKEN_EXPIRES });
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

  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  r = splitBook(engine, book.id, admin.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'GROUP_SUSPENDED');
  assert.equal(winOf(engine).status, 'CONFIRMED', '停组时窗口状态不变');
});

test('split / 前置：DRAFT、PENDING 不能拆（409 BOOK_NOT_CONFIRMED）', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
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

  // 【M2 契约更新 · 2026-12-16】撤回拆分（= 未拆）后：eng 回整档总额 117760，
  // mat/labor 回「待拆分待定」（amountTotal=null + amountSource='pending_split'）。
  // 旧断言「撤回后三窗口都回整档总额」正是 M2 要修的行为 —— 撤回拆分等于重新把
  // 业主合同总价摆到材料商/施工队面前。判据仍是 book.split（unsplit 删它 → 自然落 pending_split）。
  const after2 = windowItems(engine, own.token);
  assert.equal(after2.find((x) => x.windowType === 'eng_budget').amountTotal, 117760, 'eng 回整档总额');
  assert.equal(after2.find((x) => x.windowType === 'eng_budget').amountSource, 'tier_total');
  for (const wt of ['mat_budget', 'labor_budget']) {
    const it = after2.find((x) => x.windowType === wt);
    assert.equal(it.amountTotal, null, `${wt} 撤回拆分后回「待拆分待定」，不是整屋总额`);
    assert.equal(it.amountSource, 'pending_split');
  }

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
    const u = mint(engine, name, { expiresAt: TOKEN_EXPIRES });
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

  // 未拆（M2 契约 · 2026-12-16）：eng = 整档总额；mat/labor = 待拆分待定（null）。
  // 旧断言「三窗口都是 117760 + 全 tier_total」被 M2 修复所破：拆前把整屋总额下发给
  // 材料商/施工队，等于发包前泄露业主合同总价（详见 budget_window.js 的【M2】注释）。
  const pre = windowItems(engine, own.token);
  assert.deepEqual(pre.map((x) => x.amountTotal), [117760, null, null]);
  assert.deepEqual(pre.map((x) => x.amountSource), ['tier_total', 'pending_split', 'pending_split']);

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
test('查漏 / split 响应带 checks 七项全过；checks 只在响应里，book.split 结构不变', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);

  const r = splitBook(engine, book.id, aib.token);
  assert.equal(r.status, 200);
  const d = r.body.data;
  assert.ok(d.checks, 'split 响应必须带 checks');
  assert.equal(d.checks.ok, true);
  // 2026-12-15 起为 9 项：C1 → C2 → C2b → C3 → C4 → C5 → C6 → C7 → C8
  //（原有 C2b 逐清单条数、C5 比例、C6 金额为正；本次新增 C7 整书总额复算、C8 面积>0）
  // O2 条目级查漏并入：9 项基础（C1-C8 + C2b）+ 3 清单 × 4 项（C9/C10/C11/C12）= 21 项
  assert.equal(d.checks.items.length, 21);
  assert.deepEqual(d.checks.items.slice(0, 9).map((x) => x.code), ['C1', 'C2', 'C2b', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8']);
  assert.deepEqual(d.checks.items.slice(9).map((x) => x.code), [
    'C9:material', 'C10:material', 'C11:material', 'C12:material',
    'C9:labor', 'C10:labor', 'C11:labor', 'C12:labor',
    'C9:auxiliary', 'C10:auxiliary', 'C11:auxiliary', 'C12:auxiliary',
  ]);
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
  assert.equal(post.checks.ok, true, '正常拆分应九项全过');
  assert.equal(post.checks.items.length, 21, '九项基础 + 三清单×C9-C12 条目级 = 21');
  assert.deepEqual(post.checks.items.slice(0, 9).map((x) => x.code), ['C1', 'C2', 'C2b', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8']);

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

/* ===========================================================================
 * 查漏 · 三个盲区（2026-12-11 补）
 *
 * 三条都是「现有 C1/C2/C3/C4 全绿、问题却真实存在」的场景：
 *   1. 单清单条数不符：C2 只比三项**之和**，材料 -1 / 辅材 +1 总和不变 → 问题逃逸；
 *   2. 金额 ≤ 0：原来没有任何「金额必须为正」的断言；
 *   3. 比例未被校验：lists[*].ratio 存了却从未被读过，而屏 33 用它显示「占比 X%」。
 *
 * 【为什么直接测纯函数】splitChecks(split, book) 只读传入的两个对象，不落库、不查索引，
 * 端点路径（幂等分支现算）已被上面两条测试覆盖。这里要精确控制「单键改一个数」，
 * 直接造对象最省事也最不容易被别的校验（如 C1 的金额求和）连带干扰。
 * =========================================================================== */

/** 造一份「标准档真实拆分出来」的 split（数字取自 splitAmounts / splitCounts，不手写） */
function mkStandardSplit() {
  const total = 117760;
  const amts = splitAmounts(total, 'standard');
  const cnt = splitCounts('standard');
  const ratio = TIERS.standard.split;
  return {
    at: '2026-12-11T00:00:00.000Z',
    by: 'gacct-aib-001',
    tierKey: 'standard',
    amountTotal: total,
    lists: {
      material: { key: 'material', label: '材料清单', ratio: ratio.material, amount: amts.material, count: cnt.material, sentQuoteIds: [] },
      labor: { key: 'labor', label: '劳务清单', ratio: ratio.labor, amount: amts.labor, count: cnt.labor, sentQuoteIds: [] },
      auxiliary: { key: 'auxiliary', label: '施工辅材', ratio: ratio.auxiliary, amount: amts.auxiliary, count: cnt.auxiliary, sentQuoteIds: [] },
    },
  };
}

/** 与 mkStandardSplit 配套的 book（C7/C8 起还要读 area：920 × 128 = 117760） */
const mkStandardBook = () => ({ id: 'bb-PG-001-eng_budget-1', tierKey: 'standard', amountTotal: 117760, area: 128, status: 'CONFIRMED' });

/** 按 code 取某一项；取不到直接断言失败，避免 undefined.ok 那种「假红/假绿」 */
function checkByCode(checks, code) {
  const it = checks.items.find((x) => x.code === code);
  assert.ok(it, `checks 里必须有 ${code} 这一项（实际：${checks.items.map((x) => x.code).join(',')}）`);
  return it;
}

test('查漏 / C5 比例逐项 = 档位配置：换档比例（和仍为 1）也要抓到', () => {
  // 基线：真实数据九项全过（含 C5）
  const base = splitChecks(mkStandardSplit(), mkStandardBook());
  assert.equal(base.ok, true, `基线应全过：${base.items.filter((x) => !x.ok).map((x) => x.code).join(',')}`);
  assert.deepEqual(base.items.map((x) => x.code), ['C1', 'C2', 'C2b', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8']);
  const c5base = checkByCode(base, 'C5');
  assert.equal(c5base.ok, true, '标准档 0.50 / 0.43 / 0.07 应与档位配置逐项相等');
  assert.match(c5base.detail, /材料 0\.5 \/ 劳务 0\.43 \/ 辅材 0\.07/);

  // ── 用例 1：和变化（0.07 → 0.1，和变成 1.03）──
  // 只改 ratio 不改 amount：金额仍是真实拆分结果，所以 C1/C3 必须保持绿 —— 这正是盲区的定义。
  const sp = mkStandardSplit();
  sp.lists.auxiliary.ratio = 0.1;
  const ck = splitChecks(sp, mkStandardBook());
  const c5 = checkByCode(ck, 'C5');
  assert.equal(c5.ok, false, '辅材 0.1 ≠ 配置 0.07，C5 必须抓到');
  assert.match(c5.detail, /辅材 0\.1，应为 0\.07/, 'detail 必须点名是哪张清单错、应是多少');
  assert.equal(ck.ok, false, '整体结论必须变红');

  // 金额与项数都没动 → C1/C2/C2b/C3/C4/C6 全绿，证明 C5 是唯一抓到它的那一项
  for (const code of ['C1', 'C2', 'C2b', 'C3', 'C4', 'C6']) {
    assert.equal(checkByCode(ck, code).ok, true, `${code} 不该被 ratio 篡改影响（金额/项数未变）`);
  }

  // ── 用例 2（关键，2026-12-10 补）：「和仍为 1」但逐项不符 ──
  // 三档 split 各自之和恒为 1（standard 0.50/0.43/0.07，deluxe 与 luxury 同为 0.55/0.38/0.07），
  // 所以「旧 split 的比例被换成另一档」或「档位漂移」这类错法**和仍为 1**。
  // 初版判据只查和 = 1，对此必然放行 —— 已实测：换成 deluxe 比例后 7 项全绿，
  // 而屏 33 会显示「材料占比 55%」、金额实际是 50%。这条用例专门锁死该回归。
  const sp2 = mkStandardSplit();
  sp2.lists.material.ratio = 0.55;   // standard 的 0.50 → deluxe 的 0.55
  sp2.lists.labor.ratio = 0.38;      // standard 的 0.43 → deluxe 的 0.38
  // 0.55 + 0.38 + 0.07 = 1.00 —— 和一点没变，旧的「和 = 1」判据抓不到
  const sum = sp2.lists.material.ratio + sp2.lists.labor.ratio + sp2.lists.auxiliary.ratio;
  assert.equal(Math.abs(sum - 1) <= 1e-9, true, '前置条件：本例比例之和必须仍为 1，否则测不到「和不变」的漏检');

  const ck2 = splitChecks(sp2, mkStandardBook());
  const c5b = checkByCode(ck2, 'C5');
  assert.equal(c5b.ok, false, '比例之和仍为 1，但逐项不符 —— C5 必须抓到（这是初版的漏检场景）');
  assert.match(c5b.detail, /材料 0\.55，应为 0\.5/, 'detail 必须点名材料清单');
  assert.match(c5b.detail, /劳务 0\.38，应为 0\.43/, 'detail 必须点名劳务清单');
  assert.equal(c5b.detail.split('；').length, 2, '两处不符都应逐条列出，不能报一条就停');
  assert.equal(ck2.ok, false, '整体结论必须变红');
  // 其余六项仍然全绿 —— 金额/项数/清单数都没动，证明这是真正的静默盲区
  for (const code of ['C1', 'C2', 'C2b', 'C3', 'C4', 'C6']) {
    assert.equal(checkByCode(ck2, code).ok, true, `${code} 不该受影响（金额/项数未变）`);
  }

  // ── 用例 3：档位漂移 ──
  // split 是 standard 的比例，但书被改成 luxury 档（两者比例同为 0.55/0.38/0.07，和都是 1）。
  // 这条证明判据取的是「当前档位的配置」而不是「和为 1」。
  const sp3 = mkStandardSplit();
  const driftBook = { ...mkStandardBook(), tierKey: 'luxury' };
  const ck3 = splitChecks(sp3, driftBook);
  const c5c = checkByCode(ck3, 'C5');
  assert.equal(c5c.ok, false, '书是 luxury 档、split 是 standard 比例，C5 必须抓到档位漂移');
  assert.match(c5c.detail, /应为 0\.55/, 'detail 要给出 luxury 档的应有比例');
});

test('查漏 / C2b 逐清单条数：材料 -1、辅材 +1（总和不变）→ C2 仍绿而 C2b 红', () => {
  const sp = mkStandardSplit();
  const book = mkStandardBook();
  // 材料 38 → 37、辅材 6 → 7：三项之和 60 不变，C2 那套「只比总和」的判据一定通过
  sp.lists.material.count -= 1;
  sp.lists.auxiliary.count += 1;

  const ck = splitChecks(sp, book);

  // 核心断言：这就是盲区 1 —— 总和没变，C2 看不出问题
  const c2 = checkByCode(ck, 'C2');
  assert.equal(c2.ok, true, 'C2 只比总和，本例总和不变，必须仍通过（这正是盲区）');
  assert.match(c2.detail, /清单 60 项，档位配置 60 项/);

  const c2b = checkByCode(ck, 'C2b');
  assert.equal(c2b.ok, false, '逐清单比才能抓到「材料少 1、辅材多 1」');
  assert.match(c2b.detail, /材料 37 项，应为 38/, 'detail 必须点名材料清单差多少');
  assert.match(c2b.detail, /辅材 7 项，应为 6/, 'detail 必须点名辅材清单差多少');
  // 两张清单都要报出来，不能只报第一张就停
  assert.equal(c2b.detail.split('；').length, 2, '两处不符都应逐条列出');
  assert.equal(ck.ok, false, '整体结论必须变红');

  // 反向：只改劳务（也是总和不变的另一半）—— C2b 同样要抓
  const sp2 = mkStandardSplit();
  sp2.lists.labor.count += 2;
  sp2.lists.material.count -= 2;
  const ck2 = splitChecks(sp2, mkStandardBook());
  assert.equal(checkByCode(ck2, 'C2').ok, true, '总和仍不变，C2 照旧绿');
  assert.equal(checkByCode(ck2, 'C2b').ok, false, '材料 -2 / 劳务 +2 也必须被 C2b 抓到');
});

test('查漏 / C6 金额为正：某一清单金额 0 或字段缺失 → C6 红（缺失与 0 要能区分）', () => {
  // 基线全过
  const base = splitChecks(mkStandardSplit(), mkStandardBook());
  const c6base = checkByCode(base, 'C6');
  assert.equal(c6base.ok, true, '正常三张清单金额均 > 0');
  assert.match(c6base.detail, /均 > 0/);

  // 篡改 1：辅材金额置 0（API 层造不出，只有手改 store 或档位常量被改成 0 才会出现）
  const sp = mkStandardSplit();
  sp.lists.auxiliary.amount = 0;
  const ck = splitChecks(sp, mkStandardBook());
  const c6 = checkByCode(ck, 'C6');
  assert.equal(c6.ok, false, '金额为 0 必须被 C6 抓到');
  assert.match(c6.detail, /非正数/);
  assert.match(c6.detail, /辅材 0/, 'detail 要点名是哪张清单、值是多少');
  assert.equal(ck.ok, false, '整体结论必须变红');

  // 篡改 2：负数
  const spNeg = mkStandardSplit();
  spNeg.lists.labor.amount = -1;
  const c6neg = checkByCode(splitChecks(spNeg, mkStandardBook()), 'C6');
  assert.equal(c6neg.ok, false, '负数必须被 C6 抓到');
  assert.match(c6neg.detail, /劳务 -1/);

  // 篡改 3：字段被删（缺失）—— 与「金额为 0」是两种问题，detail 必须能区分
  // 这验证 C6 用原始值判断而非 num()：num 会把缺失当 0，两种问题就混成一条报错了。
  const spMiss = mkStandardSplit();
  delete spMiss.lists.material.amount;
  const c6miss = checkByCode(splitChecks(spMiss, mkStandardBook()), 'C6');
  assert.equal(c6miss.ok, false, '字段缺失必须被 C6 抓到');
  assert.match(c6miss.detail, /材料 \(缺失\)/, '缺失要报 (缺失)，不能报成 0');
});

/* ===========================================================================
 * 查漏 · C7「整书总额 = 档位单价 × 面积」
 *
 * 【为什么补这条】C1/C3 只对账「三清单金额 ↔ book.amountTotal」，
 * 不看 amountTotal 本身是否还等于 档位目标价 × 面积。
 * 把 amountTotal 改成任意值、三张清单同步改平，C1/C3 可以全绿 ——
 * 总额错了却查不出来。C7 复算总额本身，把这条堵上。
 * =========================================================================== */
test('查漏 / C7 整书总额：amountTotal 被手改（三清单同步改平仍全绿）→ C7 红', () => {
  // 基线：正常 920 × 128 = 117760，九项全过
  const base = splitChecks(mkStandardSplit(), mkStandardBook());
  const c7base = checkByCode(base, 'C7');
  assert.equal(c7base.ok, true, '正常 117760 = 920 × 128，C7 应过');
  assert.match(c7base.detail, /920 × 128/, 'detail 要写出单价×面积');

  // 篡改：总额改成 99999，三张清单同步改平（C1 和 C3 会绿，只有 C7 能抓到）
  // 用 splitAmounts 按 99999 重算三张清单，模拟「总额被改后清单也被改平」的脏数据
  const sp = mkStandardSplit();
  const badTotal = 99999;
  const amts = splitAmounts(badTotal, 'standard');
  sp.amountTotal = badTotal;
  sp.lists.material.amount = amts.material;
  sp.lists.labor.amount = amts.labor;
  sp.lists.auxiliary.amount = amts.auxiliary;
  const book = { ...mkStandardBook(), amountTotal: badTotal };
  const ck = splitChecks(sp, book);

  const c7 = checkByCode(ck, 'C7');
  assert.equal(c7.ok, false, '总额被改成 99999 必须被 C7 抓到');
  assert.match(c7.detail, /99999/, 'detail 要点名实际总额');
  assert.match(c7.detail, /117760/, 'detail 要写出按档位×面积复算应得的 117760');
  assert.equal(ck.ok, false, '整体结论必须变红');

  // 证明只有 C7 抓到：C1/C3 都绿（清单与总额仍自洽）
  for (const code of ['C1', 'C3']) {
    assert.equal(checkByCode(ck, code).ok, true,
      `${code} 不该红（清单与总额仍自洽）—— 这正是 C7 存在的意义`);
  }
});

/* ===========================================================================
 * 查漏 · C8「预算面积 > 0」
 *
 * 【为什么补这条】C7 失败时 detail 是「总额对不上」，运维会去查金额算法；
 * 但真实病因可能是 area 被写成 0 / 缺失 / 字符串。C8 单独把 area 点名，
 * 并区分「缺失」与「为 0」（用原始值判，不过 num()）。
 * =========================================================================== */
test('查漏 / C8 面积必须为正数：area=0 / 缺失 / 非数字 → C8 红（缺失与 0 要能区分）', () => {
  // 基线：正常 area=128，C8 应过
  const base = splitChecks(mkStandardSplit(), mkStandardBook());
  const c8base = checkByCode(base, 'C8');
  assert.equal(c8base.ok, true, 'area 128 应过 C8');
  assert.match(c8base.detail, /128/);

  // 篡改 1：area = 0（面积被写成 0，金额却不为 0）
  const book0 = { ...mkStandardBook(), area: 0 };
  const c8zero = checkByCode(splitChecks(mkStandardSplit(), book0), 'C8');
  assert.equal(c8zero.ok, false, 'area=0 必须被 C8 抓到');
  assert.match(c8zero.detail, /非正数/, '0 要报非正数');
  assert.match(c8zero.detail, /area 0/, 'detail 要点名 area 的值');

  // 篡改 2：area 缺失（字段被删）—— 与「为 0」是两种问题，detail 要能区分
  const bookMiss = { ...mkStandardBook() };
  delete bookMiss.area;
  const c8miss = checkByCode(splitChecks(mkStandardSplit(), bookMiss), 'C8');
  assert.equal(c8miss.ok, false, 'area 缺失必须被 C8 抓到');
  assert.match(c8miss.detail, /\(缺失\)/, '缺失要报 (缺失)，不能报成 0');

  // 篡改 3：area 是字符串（非数字）
  const bookStr = { ...mkStandardBook(), area: '128' };
  const c8str = checkByCode(splitChecks(mkStandardSplit(), bookStr), 'C8');
  assert.equal(c8str.ok, false, 'area 为字符串必须被 C8 抓到');
  assert.match(c8str.detail, /不是数字/);

  // 附带：area 非法时 C7 也应红（面积不合法 → 无法复算总额），两项同时红是有意的
  const c7zero = checkByCode(splitChecks(mkStandardSplit(), book0), 'C7');
  assert.equal(c7zero.ok, false, 'area=0 时 C7 也应红（无法复算总额）');
});

/* ===========================================================================
 * B-S1 回归 · 材料/劳务窗口不得各自出具「整屋预算书」（费用重复计列）
 *
 * 【缺陷原样】POST /api/v2/budget/books 原来只校验 windowType ∈ WINDOW_TYPES，
 * 金额却一律按**整屋口径**算（tier.unitPriceTarget × area）。而 /tier 会把三个窗口
 * 一起置为 NEGOTIATING + 写 tierKey，于是三个窗口**都满足出稿前置** →
 * 一栋房子能出三本金额完全相同的「整屋 117,760」预算书，各自可被业主签成 CONFIRMED；
 * 材料书再拆一次会拆出劳务 50,637 / 16 项，与劳务窗口的清单完全重叠 → 费用重复计列。
 * 查漏 splitChecks 查不出来：它只对账「本书 lists ↔ 本书 amountTotal」，不看口径归属。
 *
 * 三条锁死：
 *   ① 出稿：mat_budget / labor_budget → 400 NOT_ENG_BUDGET_WINDOW，且不留下预算书
 *   ② 拆分：非 eng 书（缺陷时代遗留的 CONFIRMED + split）不能 split / unsplit
 *   ③ 金额：GET /windows 的拆分金额只认 eng 书的 split —— mat/labor 书自己的 split 不算数
 * =========================================================================== */
test('B-S1 / 材料·劳务窗口不能单独出稿：400 NOT_ENG_BUDGET_WINDOW，且不留下预算书', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: 'standard', area: 128 }, own.token);

  // 定档后三个窗口都是 NEGOTIATING + 有 tierKey —— 出稿前置（TIER_NOT_DECIDED / WINDOW_NOT_NEGOTIATING）
  // 逐条满足。这正是原缺陷的土壤：三窗口都能出稿，只因为它们都能过那两道门。
  for (const wt of ['eng_budget', 'mat_budget', 'labor_budget']) {
    const w = winOf(engine, wt);
    assert.equal(w.status, 'NEGOTIATING', `${wt} 定档后应为 NEGOTIATING`);
    assert.equal(w.tierKey, 'standard', `${wt} 与工程窗口同档（重议裁决 §3.7）`);
  }

  for (const wt of ['mat_budget', 'labor_budget']) {
    const r = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: wt, area: 128 }, aib.token);
    assert.equal(r.status, 400, `${wt} 出稿必须被拒（原缺陷：200 + 金额是整屋 117760）`);
    assert.equal(r.body.errCode, 'NOT_ENG_BUDGET_WINDOW');
    assert.match(r.body.message, /拆分派生/, '消息要点明「材料/劳务窗口的金额由工程预算书拆分派生」');
  }
  assert.equal(engine.d.budgetBooks.length, 0, '被拒的请求不得留下任何预算书');

  // 对照：eng_budget 照常出稿，金额仍是整屋总额（本修复不碰工程窗口的行为）
  const okRes = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128 }, aib.token);
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body.data.book.windowType, 'eng_budget');
  assert.equal(okRes.body.data.book.amountTotal, 117760);
  assert.equal(engine.d.budgetBooks.length, 1, '只应有一本 eng 预算书');

  // 未定档/非法类型的既有校验不受影响（窗口类型校验在前，新断言在后）
  const bad = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'drawings', area: 128 }, aib.token);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.errCode, 'INVALID_WINDOW_TYPE');
});

test('B-S1 / 非 eng 书不能 split / unsplit：400 NOT_ENG_BUDGET_WINDOW，split 原样保留', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: 'standard', area: 128 }, own.token);

  // 手工注入一本「缺陷时代遗留」的材料窗口 CONFIRMED 书（现在端点已造不出来）。
  // 它的 split 是拿整屋总额拆出来的 —— 所以它拆出的劳务清单与劳务窗口完全重叠。
  const matSplit = mkStandardSplit();
  engine.d.budgetBooks.push({
    id: 'bb-PG-001-mat_budget-1', groupCode: 'PG-001', windowType: 'mat_budget',
    bookNo: 'YS-2026-001-v1', version: 1, status: 'CONFIRMED', area: 128,
    tierKey: 'standard', unitPrice: 920, amountTotal: 117760, split: matSplit,
  });

  // ① split：AI 本人（本组席位）也不行 → 400，不是 200，也不是 403
  let r = splitBook(engine, 'bb-PG-001-mat_budget-1', aib.token);
  assert.equal(r.status, 400, '材料窗口的书不能拆分');
  assert.equal(r.body.errCode, 'NOT_ENG_BUDGET_WINDOW');
  assert.match(r.body.message, /拆分派生/);

  // ② unsplit：带 split 的非 eng 书也不能撤回（否则「撤回后重拆」仍可把重复计列洗一遍）
  r = unsplitBook(engine, 'bb-PG-001-mat_budget-1', aib.token);
  assert.equal(r.status, 400, '材料窗口的书不能撤回拆分');
  assert.equal(r.body.errCode, 'NOT_ENG_BUDGET_WINDOW');
  assert.ok(bookOf(engine, 'bb-PG-001-mat_budget-1').split, '被拒后 split 必须原样保留');

  // ③ 权限仍在窗口类型判定之前：非本组 AI 依旧 403，而不是被当成「类型不对」放过去
  const other = mint(engine, 'aib003', { expiresAt: TOKEN_EXPIRES });
  r = splitBook(engine, 'bb-PG-001-mat_budget-1', other.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'BOOK_SPLIT_FORBIDDEN');

  // ④ 不存在的书仍是 404（新断言不吞掉既有的前置排序：书存在 → 停组 → 权限 → 窗口类型）
  r = splitBook(engine, 'bb-PG-001-eng_budget-999', aib.token);
  assert.equal(r.status, 404);
  assert.equal(r.body.errCode, 'BOOK_NOT_FOUND');
});

test('B-S1 / GET windows 的拆分金额只认 eng 书的 split：生效态优先、版本最新，mat/labor 书自己的 split 不算数', () => {
  const engine = makeEngine();
  const { book, own, aib } = confirmedBook(engine);
  splitBook(engine, book.id, aib.token);   // 真实拆分：eng v1 CONFIRMED 带 split

  const amtOf = (items, wt) => items.find((x) => x.windowType === wt).amountTotal;
  const before = windowItems(engine, own.token);
  assert.equal(amtOf(before, 'mat_budget'), 67123, '基线：mat = 材料 58880 + 辅材 8243');
  assert.equal(amtOf(before, 'labor_budget'), 50637, '基线：labor = 劳务 50637');

  /** 造一本手工书（只带 splitBook 选取会读的字段） */
  const mkBook = (id, wt, version, status, lists) => ({
    id, groupCode: 'PG-001', windowType: wt, bookNo: `YS-2026-001-v${version}`,
    version, status, area: 128, tierKey: 'standard', unitPrice: 920, amountTotal: 117760,
    split: {
      at: '2026-12-13T00:00:00.000Z', by: aib.acc.id, tierKey: 'standard', amountTotal: 117760,
      lists,
    },
  });
  const listsOf = (material, labor, auxiliary) => ({
    material: { key: 'material', label: '材料清单', ratio: 0.5, amount: material, count: 38, sentQuoteIds: [] },
    labor: { key: 'labor', label: '劳务清单', ratio: 0.43, amount: labor, count: 16, sentQuoteIds: [] },
    auxiliary: { key: 'auxiliary', label: '施工辅材', ratio: 0.07, amount: auxiliary, count: 6, sentQuoteIds: [] },
  });

  // ① 遗留的 mat_budget 书带 split（拿整屋总额拆出来的）→ 绝不能被当作「该组已拆」的依据。
  //    若按旧逻辑不限定 eng_budget 或按数组顺序取，mat 窗口会再次显示整屋口径金额。
  engine.d.budgetBooks.push(mkBook('bb-PG-001-mat_budget-1', 'mat_budget', 1, 'CONFIRMED', listsOf(1000, 500, 100)));
  const afterMat = windowItems(engine, own.token);
  assert.equal(amtOf(afterMat, 'mat_budget'), 67123, 'mat 仍取 eng 书的拆分，不认 mat 书自己的 split');
  assert.equal(amtOf(afterMat, 'labor_budget'), 50637);

  // ② 多本 eng 书都带 split：生效态（CONFIRMED / LOCKED）优先，同态取 version 最大者
  //    v2 是 SUPERSEDED（重议后被取代）→ 它的 split 不该再决定窗口金额
  engine.d.budgetBooks.push(mkBook('bb-PG-001-eng_budget-2', 'eng_budget', 2, 'SUPERSEDED', listsOf(111, 222, 33)));
  let items = windowItems(engine, own.token);
  assert.equal(amtOf(items, 'mat_budget'), 67123, 'SUPERSEDED 版本的 split 不算数（v1 仍 CONFIRMED）');
  assert.equal(amtOf(items, 'labor_budget'), 50637);

  //    v1 被取代、v3 CONFIRMED 带 split → 取 v3
  bookOf(engine, book.id).status = 'SUPERSEDED';
  engine.d.budgetBooks.push(mkBook('bb-PG-001-eng_budget-3', 'eng_budget', 3, 'CONFIRMED', listsOf(200, 300, 40)));
  items = windowItems(engine, own.token);
  assert.equal(amtOf(items, 'mat_budget'), 240, '取 CONFIRMED 且版本最新的 v3：200 + 40');
  assert.equal(amtOf(items, 'labor_budget'), 300);

  // ③ LOCKED 是 CONFIRMED 的归档后继态：锁定后 split 仍在、清单仍发给供应商，
  //    金额绝不能回退成整屋总额（否则「已发出材料清单 240」会被显示成「整屋 117,760」）。
  engine.d.budgetBooks.push(mkBook('bb-PG-001-eng_budget-4', 'eng_budget', 4, 'LOCKED', listsOf(400, 500, 30)));
  items = windowItems(engine, own.token);
  assert.equal(amtOf(items, 'mat_budget'), 430, 'LOCKED 且版本最新的 v4 生效：400 + 30');
  assert.equal(amtOf(items, 'labor_budget'), 500);

  // ④ 没有任何生效态版本带 split（只剩 SUPERSEDED 的旧 split）→ 保守兜底：取版本最新的那本，
  //    与改前「只有一本书带 split」时的行为一致，旧数据不会突然变成「未拆」。
  for (const b of engine.d.budgetBooks) {
    if (b.split && b.windowType === 'eng_budget') b.status = 'SUPERSEDED';
  }
  items = windowItems(engine, own.token);
  assert.equal(amtOf(items, 'mat_budget'), 430, '兜底仍取版本最新的 v4');
  assert.equal(amtOf(items, 'labor_budget'), 500);

  // ⑤ 一本带 split 的都没有（全部删 split）→ 拆前口径：eng 整档总额，mat/labor 待拆分待定
  //    （M2 · 2026-12-16：这里不再是「三窗口都是 117760」—— 那正是未拆分暴露总价的缺陷）
  for (const b of engine.d.budgetBooks) delete b.split;
  items = windowItems(engine, own.token);
  assert.equal(amtOf(items, 'eng_budget'), 117760, 'eng 无 split → 回整档总额');
  for (const wt of ['mat_budget', 'labor_budget']) {
    const it = items.find((x) => x.windowType === wt);
    assert.equal(it.amountTotal, null, `${wt} 无 split → 待拆分待定（M2）`);
    assert.equal(it.amountSource, 'pending_split');
  }
});

/* ===========================================================================
 * 查漏 · C2 的 catch 分支（2026-12-18 补）
 *
 * 【为什么补这条】审查 v3 §3.7 指出：`shared/budget_tiers.js:333-336` 的 C2 在
 * 未知档位（splitCounts 抛错）时记 false 的 catch 分支**零测试覆盖** ——
 * 现有测试只断言 code 列表，没有一条让 C2 真的变红。
 * 影响：若将来 splitCounts 行为变化（比如改成未知档位返回默认值），这条静默失效
 * 也不会被发现。C2b/C5 的同类 catch 分支同样无人踩过；本用例先锁 C2。
 * =========================================================================== */
test('查漏 / C2 catch 分支：未知档位（tierKey 被手改坏）→ C2 变红且说明原因，不抛错', () => {
  const sp = mkStandardSplit();
  const badBook = { ...mkStandardBook(), tierKey: 'bogus_tier' };

  // 不抛错、仍返回完整 items（屏 33 仍能逐条显示）
  const ck = splitChecks(sp, badBook);
  assert.equal(ck.ok, false, '未知档位整体必须变红');

  // C2 走 catch：记 false + detail 带「无法取项数配置」和原错误文案
  const c2 = checkByCode(ck, 'C2');
  assert.equal(c2.ok, false, '未知档位下 C2 必须走 catch 分支记 false（这正是未被覆盖的分支）');
  assert.match(c2.detail, /无法取项数配置/, 'detail 要说明是取不到项数配置而不是「项数不符」');
  assert.match(c2.detail, /bogus_tier/, 'detail 要带上坏掉的 tierKey 便于排查');

  // 同一次调用里依赖档位的 C2b/C3/C4/C5 也会失败，但不抛错、items 仍是 9 项
  assert.equal(ck.items.length, 9, '未传 items 时仍应是 9 项，不能因为某个 catch 多/少项');
  assert.equal(checkByCode(ck, 'C2b').ok, false, 'C2b 也依赖 splitCounts，同样失败');
  assert.equal(checkByCode(ck, 'C3').ok, false, 'C3 依赖 splitAmounts(tierKey)，同样失败');
  assert.equal(checkByCode(ck, 'C4').ok, true, 'C4 只看清单键数量，与档位无关，应仍通过');
});


/* ===========================================================================
 * 查漏 · 3.2 盲区③（2026-12-18 补）与鉴错能力
 *
 * 审查 v3 §3.2 的 4 个「手改库才可达」盲区：
 *   ① 单清单条数 → C2b；② 多第 4 张清单 → C4；④ ratio 被改 → C5（逐项比）。
 *   ③「总额 ≤ 0」是否也被覆盖：**已被 C6 覆盖**（三清单金额 > 0），无总额时
 *     三清单金额也为 0 → C6 红。本用例把「C6 是唯一拦住它的一项」锁死，
 *     防止将来有人把 C6 的判据改宽后静默放行。
 * =========================================================================== */
test('查漏 / 3.2 盲区③：总额为 0（三清单金额也为 0）→ 多检查联合抓到、整体必须变红', () => {
  const sp = mkStandardSplit();
  const zeroBook = { ...mkStandardBook(), amountTotal: 0 };
  for (const k of ['material', 'labor', 'auxiliary']) sp.lists[k].amount = 0;

  const ck = splitChecks(sp, zeroBook);
  assert.equal(ck.ok, false, '总额 = 0 的拆分不应被判「全部一致」');
  const red = ck.items.filter((x) => x.code !== 'C10' && x.ok === false).map((x) => x.code);
  // 实测：C6（三清单金额 > 0）、C7（总额 = 档位单价×面积，0 ≠ 920×128）、C3（清单与 0 的复算不符）
  // 三项联合拦住它。本用例锁的是「不能全绿」，不锁具体哪几项红（避免把实现细节焊死）。
  assert.ok(red.includes('C6'), 'C6 必须红（三清单金额 0 不是正数）');
  for (const code of red) assert.ok(checkByCode(ck, code).ok === false, `红的项 ${code} 必须真的 ok=false`);
  // 反向锚点：C1 仍为绿 —— 0 = 0+0+0 成立，说明「0 的算术自洽」不构成校验力
  assert.equal(checkByCode(ck, 'C1').ok, true, 'C1 只比和，0 = 0+0+0 成立');
  assert.equal(red.length >= 2, true, '不止 C6 一项拦住（避免将来只靠 C6 一项、改宽 C6 就静默放行）');
});
