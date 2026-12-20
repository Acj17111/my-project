/**
 * tests/test_budget_items_v2.mjs · 清单条目数据模型（O2 条目级查漏）+ 模板 + 查漏
 *
 * 依据 docs/清单条目数据模型设计_O2_20261218_v1.md · 立项 TC-O2-20261218-01。
 *
 * 覆盖三块：
 *   ① 模型 shared/budget_items.js —— 字段校验 K1-K8、makeItem 构造、只读边界 K9/K10、itemId/seq
 *   ② 模板 shared/budget_item_templates.js —— 条数 == splitCounts、renderTemplateItems 落库行
 *   ③ 查漏 itemChecks / splitChecksWithItems —— C9/C10/C11（缺条目 / 多条目 / 值不符）+ 反向
 *   ④ 端点 —— GET/POST/PUT/DELETE /api/v2/budget/books/{id}/items；split 自动生成条目
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';
import { TIERS, amountOfTier, splitAmounts, splitCounts, splitChecks } from '../shared/budget_tiers.js';
import {
  ITEM_LIST_KEYS, ITEM_FIELDS, ITEM_SOURCES, ITEM_LIMITS, ITEM_DEVIATION_THRESHOLD,
  validateItem, makeItem, itemAmountOf, itemIdOf, bookItemsReadonly, listItemsOf, nextSeqOf, itemChecks,
} from '../shared/budget_items.js';
import { ITEM_TEMPLATES, templateCounts, templateItemsOf, renderTemplateItems, splitChecksWithItems } from '../shared/budget_item_templates.js';

import { mint } from './helpers_v2.mjs';

const TMP_DIRS = [];
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';

function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_items_'));
  TMP_DIRS.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
}
const POST = (engine, p, body, token) =>
  engine.request({ method: 'POST', path: p, body: body || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });
const GET = (engine, p, token, query) =>
  engine.request({ method: 'GET', path: p, query: query || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });
const PUT = (engine, p, body, token) =>
  engine.request({ method: 'PUT', path: p, body: body || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });
const DEL = (engine, p, token) =>
  engine.request({ method: 'DELETE', path: p, body: {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

/* ---------- 夹具 ---------- */
function mkSplit(tierKey = 'standard') {
  const total = 117760;
  const amts = splitAmounts(total, tierKey);
  const cnt = splitCounts(tierKey);
  const ratio = TIERS[tierKey].split;
  const lists = {};
  for (const k of ITEM_LIST_KEYS) lists[k] = { key: k, label: k, ratio: ratio[k], amount: amts[k], count: cnt[k], sentQuoteIds: [] };
  return { tierKey, amountTotal: total, at: '2026-12-18T00:00:00.000Z', by: 't', lists };
}
const mkBook = (over = {}) => ({ id: 'bb-T-1', tierKey: 'standard', amountTotal: 117760, area: 128, ...over });

/* ==========================================================================
 * 一、模型：字段 + 校验
 * ========================================================================== */
test('模型 / 字段字典：19 个字段 + 三清单键 + 来源枚举齐备', () => {
  assert.equal(ITEM_FIELDS.length, 19);
  assert.deepEqual(ITEM_LIST_KEYS, ['material', 'labor', 'auxiliary']);
  assert.deepEqual(ITEM_SOURCES, ['tier_default', 'import', 'manual', 'ai']);
  const names = ITEM_FIELDS.map((f) => f.name);
  for (const need of ['id', 'bookId', 'listKey', 'seq', 'name', 'unit', 'quantity', 'unitPrice', 'amount', 'measuredQty']) {
    assert.ok(names.includes(need), `字段字典必须有 ${need}`);
  }
});

test('模型 / K2-K5 校验：非法入参逐条报错（listKey / name / unit / quantity / unitPrice）', () => {
  const r = validateItem({ listKey: 'x', name: '  ', unit: '', quantity: -1, unitPrice: -1 });
  assert.equal(r.ok, false);
  const codes = r.errors.map((e) => e.code);
  assert.ok(codes.includes('INVALID_LIST_KEY'));
  assert.ok(codes.includes('INVALID_ITEM_NAME'));
  assert.ok(codes.includes('INVALID_UNIT'));
  assert.ok(codes.includes('INVALID_QUANTITY'));
  assert.ok(codes.includes('INVALID_UNIT_PRICE'));
});

test('模型 / K4/K5 小数位上限：quantity ≤3 位、unitPrice ≤2 位', () => {
  const base = { listKey: 'material', name: 'a', unit: '项', quantity: 1, unitPrice: 1 };
  assert.equal(validateItem({ ...base, quantity: 1.25 }).ok, true, '2 位小数可以');
  assert.equal(validateItem({ ...base, quantity: 1.255 }).ok, true, '3 位小数可以');
  assert.equal(validateItem({ ...base, quantity: 1.2555 }).ok, false, '4 位小数要拒');
  assert.equal(validateItem({ ...base, unitPrice: 1.12 }).ok, true);
  assert.equal(validateItem({ ...base, unitPrice: 1.123 }).ok, false, '3 位小数要拒');
});

test('模型 / K6 合价：amount == round(quantity×unitPrice)，不一致报 ITEM_AMOUNT_MISMATCH', () => {
  const ok = validateItem({ listKey: 'material', name: 'a', unit: '项', quantity: 2, unitPrice: 10, amount: 20 });
  assert.equal(ok.ok, true);
  const bad = validateItem({ listKey: 'material', name: 'a', unit: '项', quantity: 2, unitPrice: 10, amount: 21 });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].code, 'ITEM_AMOUNT_MISMATCH');
});

test('模型 / K8 同清单重名：同名同 spec 报 ITEM_DUPLICATE，不同清单不冲突', () => {
  const ex = [{ listKey: 'material', name: '石膏板吊顶', spec: '' }];
  const dup = validateItem({ listKey: 'material', name: '石膏板吊顶', unit: '㎡', quantity: 1, unitPrice: 1 }, { existingItems: ex });
  assert.equal(dup.ok, false);
  assert.equal(dup.errors[0].code, 'ITEM_DUPLICATE');
  const other = validateItem({ listKey: 'labor', name: '石膏板吊顶', unit: '㎡', quantity: 1, unitPrice: 1 }, { existingItems: ex });
  assert.equal(other.ok, true, '不同清单同名不冲突');
});

test('模型 / itemAmountOf：+1e-9 补偿，1.005×100 得 101（裸 Math.round 得 100）', () => {
  assert.equal(itemAmountOf(1.005, 100), 101);
  assert.equal(itemAmountOf(86.5, 128), 11072);
  assert.equal(itemAmountOf(1, 0), 0);
});

test('模型 / makeItem：18 字段齐全、amount 自动算、id/seq 由参数生成', () => {
  const it = makeItem({
    bookId: 'bb-1', groupId: 'g1', groupCode: 'PG-001', listKey: 'material',
    name: ' 石膏板吊顶 ', unit: '㎡', quantity: 86.5, unitPrice: 128,
  }, { now: '2026-12-18T00:00:00.000Z', by: 'u1', seq: 1 });
  assert.equal(it.id, 'bi-bb-1-material-01');
  assert.equal(it.name, '石膏板吊顶', 'name 去首尾空白');
  assert.equal(it.amount, 11072);
  assert.equal(it.source, 'manual', '默认 source=manual');
  assert.equal(it.createdBy, 'u1');
  assert.equal(it.updatedAt, '2026-12-18T00:00:00.000Z');
});

test('模型 / itemIdOf：seq 两位补零，百位不截断', () => {
  assert.equal(itemIdOf('bb-1', 'material', 1), 'bi-bb-1-material-01');
  assert.equal(itemIdOf('bb-1', 'material', 100), 'bi-bb-1-material-100');
});

test('模型 / K9 只读边界：LOCKED/SUPERSEDED/VOID 书只读；K10 已发报价单的清单只读', () => {
  assert.equal(bookItemsReadonly({ status: 'CONFIRMED' }), null, '可写');
  assert.equal(bookItemsReadonly({ status: 'LOCKED' }).code, 'BOOK_LOCKED');
  assert.equal(bookItemsReadonly({ status: 'SUPERSEDED' }).code, 'BOOK_LOCKED');
  assert.equal(bookItemsReadonly({ status: 'VOID' }).code, 'BOOK_LOCKED');
  const sent = { status: 'CONFIRMED', split: { lists: { material: { sentQuoteIds: ['q1'] }, labor: {}, auxiliary: {} } } };
  assert.equal(bookItemsReadonly(sent).code, 'SPLIT_ALREADY_SENT');
});

test('模型 / listItemsOf + nextSeqOf：按 book 过滤、按 seq 升序、下一序号 = max+1', () => {
  const items = [
    { bookId: 'b1', listKey: 'material', seq: 2 }, { bookId: 'b1', listKey: 'material', seq: 1 },
    { bookId: 'b2', listKey: 'material', seq: 9 },
  ];
  assert.deepEqual(listItemsOf(items, 'b1', 'material').map((x) => x.seq), [1, 2]);
  assert.equal(nextSeqOf(items, 'b1', 'material'), 3);
  assert.equal(nextSeqOf(items, 'b1', 'labor'), 1, '空清单从 1 起');
});

/* ==========================================================================
 * 二、模板：条数 == splitCounts、渲染
 * ========================================================================== */
test('模板 / 三档条数 == splitCounts（C2b 与 C9 的基准不打架）', () => {
  for (const tierKey of Object.keys(TIERS)) {
    const tc = templateCounts(tierKey);
    const sc = splitCounts(tierKey);
    assert.deepEqual(tc, sc, `${tierKey} 模板条数必须等于 splitCounts`);
  }
});

test('模板 / renderTemplateItems：三清单共 60 条（standard），id 唯一、amount 已算、source=tier_default', () => {
  const rows = renderTemplateItems('standard', {
    bookId: 'bb-PG-001-eng_budget-1', groupId: 'grp-001', groupCode: 'PG-001',
    now: '2026-12-18T00:00:00.000Z', by: 'u1',
  });
  assert.equal(rows.length, 60, 'standard = 38+16+6');
  assert.equal(new Set(rows.map((x) => x.id)).size, 60, 'id 必须唯一');
  assert.ok(rows.every((x) => x.source === 'tier_default'));
  assert.ok(rows.every((x) => x.amount === Math.round(x.quantity * x.unitPrice + 1e-9)));
  assert.equal(rows.filter((x) => x.listKey === 'material').length, 38);
});

test('模板 / 真实数据：各档各清单 Σ(quantity×unitPrice) == splitAmounts 对应金额（C12 基准）', () => {
  for (const tierKey of Object.keys(TIERS)) {
    const total = amountOfTier(tierKey, 128);
    const amts = splitAmounts(total, tierKey);
    const rows = renderTemplateItems(tierKey, { bookId: 'b', groupId: 'g', groupCode: 'G', now: 'x', by: 'u' });
    const sum = { material: 0, labor: 0, auxiliary: 0 };
    for (const r of rows) sum[r.listKey] += r.amount;
    assert.deepEqual(sum, amts, `${tierKey} 模板条目金额合计必须等于 splitAmounts`);
  }
});

test('模板 / 真实数据：已非占位（名称不再是「#NN」占位格式，单价 > 0）', () => {
  const rows = renderTemplateItems('standard', { bookId: 'b', groupId: 'g', groupCode: 'G', now: 'x', by: 'u' });
  assert.ok(rows.some((x) => x.name === '石膏板吊顶'), '真实条目名应含室内家装条目');
  assert.ok(rows.every((x) => x.unitPrice > 0 || x.amount === 0), '单价应 > 0（非占位 0）');
  assert.ok(rows.every((x) => !/#\d{2}$/.test(x.name)), '名称不应是「#NN」占位格式');
});

test('模板 / templateItemsOf 返回副本（改它不影响模板常量）', () => {
  const a = templateItemsOf('standard', 'material');
  a[0].name = 'MUTATED';
  const b = templateItemsOf('standard', 'material');
  assert.notEqual(b[0].name, 'MUTATED', '模板常量不得被外部改写');
});

/* ==========================================================================
 * 三、查漏：C9 / C10 / C11
 * ========================================================================== */
const want3 = [
  { name: 'A', spec: '', unit: '项', quantity: 1, unitPrice: 10 },
  { name: 'B', spec: '', unit: '项', quantity: 2, unitPrice: 20 },
  { name: 'C', spec: '', unit: '项', quantity: 3, unitPrice: 30 },
];
const gotFrom = (w) => w.map((x) => ({ ...x }));

test('查漏 / C9 缺条目：少一条 → C9 红，detail 点名缺的那条', () => {
  const got = gotFrom(want3).slice(0, 2);
  const r = itemChecks(want3, got);
  const c9 = r.items.find((x) => x.code === 'C9');
  assert.equal(c9.ok, false);
  assert.match(c9.detail, /缺少 1 条/);
  assert.match(c9.detail, /C/);
  assert.equal(r.ok, false);
});

test('查漏 / C10 多条目：模板外条目只提示不判红（P4 采纳：允许模板外条目）', () => {
  const got = gotFrom(want3).concat([{ name: 'X', spec: '', unit: '项', quantity: 1, unitPrice: 5 }]);
  const r = itemChecks(want3, got);
  const c10 = r.items.find((x) => x.code === 'C10');
  assert.equal(c10.ok, true, 'P4：C10 恒 true，只提示');
  assert.match(c10.detail, /模板外 1 条/);
  assert.match(c10.detail, /X/);
  assert.equal(r.ok, true, '多条目不拖红');
});

test('查漏 / C11 值不符：数量或单价不同 → C11 红，detail 给新旧值', () => {
  const got = gotFrom(want3);
  got[0].quantity = 5;
  const r = itemChecks(want3, got);
  const c11 = r.items.find((x) => x.code === 'C11');
  assert.equal(c11.ok, false);
  assert.match(c11.detail, /A/);
  assert.match(c11.detail, /数量 5 vs 1/);
  assert.equal(r.ok, false);
});

test('查漏 / 全对：C9/C10/C11 全过，r.ok=true', () => {
  const r = itemChecks(want3, gotFrom(want3));
  assert.equal(r.ok, true);
  assert.equal(r.items.find((x) => x.code === 'C9').ok, true);
  assert.equal(r.items.find((x) => x.code === 'C11').ok, true);
});

test('查漏 / C12 条目金额合计 == 清单金额：不传 listAmount 不追加；对得上 → 绿；对不上 → 红', () => {
  const want = [{ name: 'A', unit: '项', quantity: 2, unitPrice: 10 }, { name: 'B', unit: '项', quantity: 3, unitPrice: 20 }];
  const got = gotFrom(want).map((x) => ({ ...x, amount: Math.round(x.quantity * x.unitPrice) }));
  // 不传 opts → 不追加 C12
  const r0 = itemChecks(want, got);
  assert.equal(r0.items.some((x) => x.code === 'C12'), false, '不传 opts 不应出现 C12');
  // 传 listAmount = 2*10+3*20 = 80 → 绿
  const r1 = itemChecks(want, got, { listAmount: 80 });
  const c12 = r1.items.find((x) => x.code === 'C12');
  assert.ok(c12, '传 listAmount 应追加 C12');
  assert.equal(c12.ok, true, '条目合计 80 == 清单金额 80');
  assert.match(c12.detail, /80/);
  // 传 listAmount = 90 → 红（差 10）
  const r2 = itemChecks(want, got, { listAmount: 90 });
  const c12b = r2.items.find((x) => x.code === 'C12');
  assert.equal(c12b.ok, false, '条目合计 80 != 清单金额 90');
  assert.match(c12b.detail, /差 -10/);
  assert.equal(r2.ok, false, 'C12 红应拖整体红');
});

test('查漏 / M3 别名表（opts.alias，默认关闭）：别名命中可替代精确名；不传则行为同精确匹配', () => {
  const want = [
    { name: 'A', spec: '', unit: '项', quantity: 1, unitPrice: 10 },
    { name: 'B', spec: '', unit: '项', quantity: 2, unitPrice: 20 },
  ];
  // got 里用别名的名字（「甲」「乙」）代替 want 的正式名
  const gotAlias = [
    { name: '甲', spec: '', unit: '项', quantity: 1, unitPrice: 10 },
    { name: '乙', spec: '', unit: '项', quantity: 2, unitPrice: 20 },
  ];
  // 不传 alias（默认关闭）→ 甲/乙 都被当成模板外条目，want 全缺
  const r0 = itemChecks(want, gotAlias);
  assert.equal(r0.items.find((x) => x.code === 'C9').ok, false, '无别名表时「甲/乙」不算命中');
  assert.match(r0.items.find((x) => x.code === 'C9').detail, /缺少 2 条/);
  assert.equal(r0.items.find((x) => x.code === 'C10').ok, true);
  assert.equal(r0.items.find((x) => x.code === 'C10').data.extra.length, 2, '两个别名条目都进模板外');

  // 传 alias → 别名命中，C9/C10/C11 全绿
  const r1 = itemChecks(want, gotAlias, { alias: { A: ['甲'], B: ['乙'] } });
  assert.equal(r1.items.find((x) => x.code === 'C9').ok, true, '别名命中后不应缺条目');
  assert.equal(r1.items.find((x) => x.code === 'C11').ok, true);
  assert.equal(r1.items.find((x) => x.code === 'C10').data.extra.length, 0, '别名条目已被匹配，不算模板外');
  assert.equal(r1.ok, true);

  // 值不符仍由 C11 抓到（别名只改匹配、不改判据）
  const gotBad = [
    { name: '甲', spec: '', unit: '项', quantity: 5, unitPrice: 10 },
    { name: '乙', spec: '', unit: '项', quantity: 2, unitPrice: 20 },
  ];
  const r2 = itemChecks(want, gotBad, { alias: { A: ['甲'], B: ['乙'] } });
  const c11 = r2.items.find((x) => x.code === 'C11');
  assert.equal(c11.ok, false, '别名命中后仍按 quantity/unitPrice 判 C11');
  assert.match(c11.detail, /数量 5 vs 1/);

  // 别名归一化：全角/空格不影响命中
  const gotNorm = [
    { name: ' 甲 ', spec: '', unit: '项', quantity: 1, unitPrice: 10 },
    { name: 'B', spec: '', unit: '项', quantity: 2, unitPrice: 20 },
  ];
  const r3 = itemChecks(want, gotNorm, { alias: { A: ['甲'] } });
  assert.equal(r3.items.find((x) => x.code === 'C9').ok, true, '别名归一化后仍命中');
  assert.equal(r3.ok, true);

  // 边界：alias 不是对象（如 null / [] / 'x'）→ 等同未传，不抛错
  for (const bad of [null, [], 'x', 5]) {
    const rb = itemChecks(want, gotAlias, { alias: bad });
    assert.equal(rb.items.find((x) => x.code === 'C9').ok, false, '非法 alias 应按未传处理');
  }
})

test('查漏 / splitChecksWithItems：无 items → 保持 9 项（既有断言不变）', () => {
  const base = splitChecks(mkSplit(), mkBook());
  assert.equal(base.items.length, 9);
  const noItems = splitChecksWithItems(mkSplit(), mkBook(), []);
  assert.equal(noItems.items.length, 9, '无条目不得追加 C9-C11');
});

test('查漏 / splitChecksWithItems：传模板条目 → 21 项（C9/C10/C11/C12 × 3 清单）', () => {
  const rows = renderTemplateItems('standard', {
    bookId: 'bb-T-1', groupId: 'g', groupCode: 'PG-001', now: '2026-12-18T00:00:00.000Z', by: 'u1',
  });
  const r = splitChecksWithItems(mkSplit(), mkBook(), rows);
  assert.equal(r.items.length, 21);
  assert.deepEqual(r.items.slice(9).map((x) => x.code), [
    'C9:material', 'C10:material', 'C11:material', 'C12:material',
    'C9:labor', 'C10:labor', 'C11:labor', 'C12:labor',
    'C9:auxiliary', 'C10:auxiliary', 'C11:auxiliary', 'C12:auxiliary',
  ]);
  assert.equal(r.ok, true, '模板条目应与模板逐条一致');
});

/* ==========================================================================
 * 四、端点：CRUD + 拆分自动生成
 * ========================================================================== */
function confirmedBook(engine, tierKey = 'standard') {
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey, area: 128 }, own.token);
  POST(engine, '/api/v2/budget/window/PG-001/estimate', {}, aib.token);
  const book = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128 }, aib.token).body.data.book;
  POST(engine, `/api/v2/budget/books/${book.id}/approve`, { step: 'design' }, des.token);
  POST(engine, `/api/v2/budget/books/${book.id}/approve`, { step: 'manager' }, pma.token);
  POST(engine, `/api/v2/budget/books/${book.id}/approve`, { step: 'owner' }, own.token);
  return { book, own, aib, des, pma };
}

test('端点 / split 后自动生成模板条目（60 条），且 checks 为 18 项', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const r = POST(engine, `/api/v2/budget/books/${book.id}/split`, {}, aib.token);
  assert.equal(r.status, 200);
  const items = (engine.d.budgetItems || []).filter((x) => x.bookId === book.id);
  assert.equal(items.length, 60, 'standard 模板 38+16+6=60');
  assert.equal(items[0].source, 'tier_default');
  assert.equal(r.body.data.checks.items.length, 21);
});

test('端点 / GET items 列出条目（按 seq 升序）；POST 新增一条（manual）', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  POST(engine, `/api/v2/budget/books/${book.id}/split`, {}, aib.token);
  const list = GET(engine, `/api/v2/budget/books/${book.id}/items`, aib.token);
  assert.equal(list.status, 200);
  assert.equal(list.body.data.total, 60);
  const mats = list.body.data.items.filter((x) => x.listKey === 'material');
  assert.deepEqual(mats.map((x) => x.seq).slice(0, 3), [1, 2, 3], '同一清单内 seq 升序 1,2,3');

  const add = POST(engine, `/api/v2/budget/books/${book.id}/items`, {
    listKey: 'material', name: '手工新增-测试', unit: '项', quantity: 2, unitPrice: 5,
  }, aib.token);
  assert.equal(add.status, 200);
  assert.equal(add.body.data.item.name, '手工新增-测试');
  assert.equal(add.body.data.item.amount, 10);
  assert.equal(add.body.data.item.source, 'manual');
  assert.equal(add.body.data.item.seq, 39, 'material 现有 38 条 → 下一条 seq 39');
});

test('端点 / POST 非法入参 → 400 INVALID_*；DELETE 后条目数减 1', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  POST(engine, `/api/v2/budget/books/${book.id}/split`, {}, aib.token);
  const bad = POST(engine, `/api/v2/budget/books/${book.id}/items`, {
    listKey: 'material', name: '', unit: '项', quantity: 1, unitPrice: 1,
  }, aib.token);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.errCode, 'INVALID_ITEM_NAME');

  const list = GET(engine, `/api/v2/budget/books/${book.id}/items`, aib.token).body.data.items;
  const first = list[0];
  const del = DEL(engine, `/api/v2/budget/books/${book.id}/items/${first.id}`, aib.token);
  assert.equal(del.status, 200);
  assert.equal(del.body.data.deleted, first.id);
  const after = GET(engine, `/api/v2/budget/books/${book.id}/items`, aib.token).body.data.total;
  assert.equal(after, 59);
});

test('端点 / PUT 改条目值 → 改后量/价更新、amount 重算；PUT 改 listKey 无效', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  POST(engine, `/api/v2/budget/books/${book.id}/split`, {}, aib.token);
  const first = GET(engine, `/api/v2/budget/books/${book.id}/items`, aib.token).body.data.items[0];
  const r = PUT(engine, `/api/v2/budget/books/${book.id}/items/${first.id}`, { quantity: 2, unitPrice: 3 }, aib.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.item.amount, 6);
  assert.equal(r.body.data.item.listKey, first.listKey, 'listKey 不被 PUT 改');
});

test('端点 / 未拆的书也能列条目（空）；未拆书查漏块为 null', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const items = GET(engine, `/api/v2/budget/books/${book.id}/items`, aib.token);
  assert.equal(items.status, 200);
  assert.equal(items.body.data.total, 0, '未拆时无条目');
  const books = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' }).body.data.items;
  const me = books.find((b) => b.id === book.id);
  assert.equal(me.checks, null, '未拆 → checks=null');
});

/* ==========================================================================
 * 五、缺口3 修复 · 跨外部勾稽（任务 C）：measuredQty 字段 + C13 偏差检查
 * ========================================================================== */
test('缺口3 · measuredQty 可选字段：validateItem 缺失不报错，非法值报 INVALID_MEASURED_QTY', () => {
  const base = { listKey: 'material', name: '石膏板吊顶', unit: '㎡', quantity: 10, unitPrice: 10 };
  assert.equal(validateItem({ ...base }).ok, true, '缺省 measuredQty 不报错（可选字段）');
  assert.equal(validateItem({ ...base, measuredQty: 9.5 }).ok, true, '合法 ≥0 数值通过');
  const bad = validateItem({ ...base, measuredQty: -1 });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.code === 'INVALID_MEASURED_QTY'), '负数 → INVALID_MEASURED_QTY');
  const bad2 = validateItem({ ...base, measuredQty: '9' });
  assert.equal(bad2.ok, false);
  assert.ok(bad2.errors.some((e) => e.code === 'INVALID_MEASURED_QTY'), '非数字 → INVALID_MEASURED_QTY');
});

test('缺口3 · makeItem 仅在传了有效 measuredQty 时写入该键（旧条目形状不变）', () => {
  const no = makeItem({ bookId: 'b1', groupId: 'g', groupCode: 'PG-001', listKey: 'material', seq: 1, name: 'A', unit: '项', quantity: 1, unitPrice: 1 });
  assert.equal('measuredQty' in no, false, '未传 → 不写该键（不误触发 C13）');
  const yes = makeItem({ bookId: 'b1', groupId: 'g', groupCode: 'PG-001', listKey: 'material', seq: 1, name: 'A', unit: '项', quantity: 1, unitPrice: 1, measuredQty: 1.2 });
  assert.equal(yes.measuredQty, 1.2);
});

test('缺口3 · C13 偏差勾稽：条目带 measuredQty 且超阈 → C13 红；无 measuredQty → 不追加 C13（既有 21 项不变）', () => {
  const want = templateItemsOf('standard', 'material');
  const gotOk = want.slice().map((x) => makeItem({
    bookId: 'bb-T-1', groupId: 'g', groupCode: 'PG-001', listKey: 'material', seq: 1,
    name: x.name, unit: x.unit, quantity: x.quantity, unitPrice: x.unitPrice,
  }));
  // 没传 measuredQty → 不追加 C13（不影响既有 C9-C11）
  const noC13 = itemChecks(want, gotOk);
  assert.equal(noC13.items.some((c) => c.code === 'C13'), false, '无实测值不追加 C13');

  // 给第一条加一个超阈的实测值（预算 quantity 的 1.5 倍 → 偏差 50% > 5%）
  const gotBad = gotOk.map((g, i) => {
    if (i !== 0) return g;
    return { ...g, measuredQty: Math.round(g.quantity * 1.5 * 100) / 100 };
  });
  const withC13 = itemChecks(want, gotBad);
  const c13 = withC13.items.find((c) => c.code === 'C13');
  assert.ok(c13, '有实测值 → 追加 C13');
  assert.equal(c13.ok, false, '偏差 50% > 5% → C13 红');
  assert.equal(withC13.ok, false, '整体 ok 被 C13 拖红');
  assert.ok(c13.data.deviations.length >= 1, 'data.deviations 给出偏差明细');

  // 偏差在阈值内 → C13 绿
  const gotWithin = gotOk.map((g, i) => (i === 0 ? { ...g, measuredQty: Math.round(g.quantity * 1.02 * 100) / 100 } : g));
  const c13ok = itemChecks(want, gotWithin).items.find((c) => c.code === 'C13');
  assert.equal(c13ok.ok, true, '2% ≤ 5% → C13 绿');
});

test('缺口3 · C13 阈值可经 opts.deviationThreshold 覆盖（收紧到 1% → 2% 偏差判红）', () => {
  const want = templateItemsOf('standard', 'material');
  const got = want.slice().map((x) => makeItem({
    bookId: 'bb-T-1', groupId: 'g', groupCode: 'PG-001', listKey: 'material', seq: 1,
    name: x.name, unit: x.unit, quantity: x.quantity, unitPrice: x.unitPrice,
  })).map((g, i) => (i === 0 ? { ...g, measuredQty: Math.round(g.quantity * 1.02 * 100) / 100 } : g));
  const d1 = itemChecks(want, got, { deviationThreshold: 0.01 }).items.find((c) => c.code === 'C13');
  assert.equal(d1.ok, false, '阈值 1% 下 2% 偏差判红');
  const d2 = itemChecks(want, got, { deviationThreshold: ITEM_DEVIATION_THRESHOLD }).items.find((c) => c.code === 'C13');
  assert.equal(d2.ok, true, '默认 5% 下 2% 偏差为绿');
});

test('缺口3 · 端点：POST 条目带 measuredQty → 落库；带实测的已拆书 checks 出现 C13 前缀项', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  POST(engine, `/api/v2/budget/books/${book.id}/split`, {}, aib.token);
  const add = POST(engine, `/api/v2/budget/books/${book.id}/items`, {
    listKey: 'material', name: '实测偏差条目', unit: '项', quantity: 10, unitPrice: 5, measuredQty: 18,
  }, aib.token);
  assert.equal(add.status, 200);
  assert.equal(add.body.data.item.measuredQty, 18, 'measuredQty 落库');
  const books = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' }).body.data.items;
  const me = books.find((b) => b.id === book.id);
  const c13 = (me.checks.items || []).filter((x) => String(x.code).startsWith('C13'));
  assert.equal(c13.length, 1, '有实测值的条目 → checks 出现 C13:<material>');
  assert.equal(c13[0].ok, false, '偏差 80% 超阈 → 红');
});

/* ==========================================================================
 * 六、缺口2 修复 · source:'ai' 写入链路（任务 B）：items/generate 端点
 * ========================================================================== */
test('缺口2 · 端点 POST items/generate：从档位模板批量生成 source:ai 条目；已存在同名同 spec 跳过', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  // 先 split → 按 tier_default 生成 60 条
  POST(engine, `/api/v2/budget/books/${book.id}/split`, {}, aib.token);
  // 删掉 material 前 2 条，模拟「有缺口」
  const list = GET(engine, `/api/v2/budget/books/${book.id}/items`, aib.token, { listKey: 'material' });
  const first = list.body.data.items[0];
  const second = list.body.data.items[1];
  DEL(engine, `/api/v2/budget/books/${book.id}/items/${first.id}`, aib.token);
  DEL(engine, `/api/v2/budget/books/${book.id}/items/${second.id}`, aib.token);

  const gen = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { listKey: 'material' }, aib.token);
  assert.equal(gen.status, 200);
  assert.equal(gen.body.data.source, 'ai');
  assert.equal(gen.body.data.created, 2, '补回缺的 2 条');
  assert.ok(gen.body.data.skipped > 0, '已存在的同名同 spec 条目被跳过，不重复');

  const after = GET(engine, `/api/v2/budget/books/${book.id}/items`, aib.token, { listKey: 'material' }).body.data.items;
  assert.equal(after.length, 38, 'material 回到 38 条（无重复）');
  const aiRows = after.filter((x) => x.source === 'ai');
  assert.equal(aiRows.length, 2, '两条补的条目 source=ai');
});

test('缺口2 · items/generate 不写 agentCalls（沿用「条目 CRUD 写 audit 不写 agentCalls」口径）', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const before = (engine.d.agentCalls || []).length;
  POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { listKey: 'material' }, aib.token);
  const after = (engine.d.agentCalls || []).length;
  assert.equal(after, before, 'items/generate 不写 agentCalls');
});

test('缺口2 · items/generate 权限：非本组 AI 预算员 → 403；只读边界（已发报价单）→ 409', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const sup = mint(engine, 'sup001', { expiresAt: TOKEN_EXPIRES });
  const denied = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { listKey: 'material' }, sup.token);
  assert.equal(denied.status, 403);

  // 已发出报价单 → K10 只读 → 409 SPLIT_ALREADY_SENT
  POST(engine, `/api/v2/budget/books/${book.id}/split`, {}, aib.token);
  const bk = engine.d.budgetBooks.find((b) => b.id === book.id);
  bk.split.lists.material.sentQuoteIds.push('Q-1');
  const ro = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { listKey: 'material' }, aib.token);
  assert.equal(ro.status, 409);
  assert.equal(ro.body.errCode, 'SPLIT_ALREADY_SENT');
});

/* ==========================================================================
 * 七、缺口1 修复 · 受控执行适配层（任务 D）：takeoff_adapter
 * ========================================================================== */
test('缺口1 · takeoff_adapter 默认 execute:false → 不执行；无 runner 也不执行；仅显式 execute+runner 才执行', async () => {
  const { executeTakeoff, buildTakeoffRequest } = await import('../shared/takeoff_adapter.js');
  const routed = { skillId: 'drawing-takeoff-budget', command: 'python takeoff.py ...', params: { area: 128 } };

  // 默认（不传 execute）→ 不执行
  const r1 = executeTakeoff({ routed });
  assert.equal(r1.executed, false);
  assert.equal(r1.reason, 'EXECUTE_DISABLED');
  assert.deepEqual(r1.request, buildTakeoffRequest(routed), 'request 仍被整理出来（纯函数，不执行）');

  // execute:true 但没 runner → 仍不执行
  const r2 = executeTakeoff({ routed, execute: true });
  assert.equal(r2.executed, false);
  assert.equal(r2.reason, 'NO_RUNNER');

  // 显式 execute:true + runner → 才执行
  let called = false;
  const r3 = executeTakeoff({ routed, execute: true, runner: (req) => { called = true; return { ok: true, output: req.params }; } });
  assert.equal(called, true, 'runner 被调用');
  assert.equal(r3.executed, true);
  assert.equal(r3.reason, 'OK');

  // routed 为 null → NO_ROUTED_SKILL
  const r4 = executeTakeoff({ routed: null, execute: true, runner: () => ({ ok: true }) });
  assert.equal(r4.executed, false);
  assert.equal(r4.reason, 'NO_ROUTED_SKILL');
});

test('缺口1 · 路由端点默认响应仍只有 routed 一个键（不破坏契约）；显式 execute:true 才多带 execution 且如实 NO_RUNNER', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const r1 = POST(engine, '/api/v2/ai/skills/route', { text: '这个图纸要算一下工程量' }, admin.token);
  assert.equal(r1.status, 200);
  assert.deepEqual(Object.keys(r1.body.data), ['routed'], '默认响应只有 routed（契约不变）');
  assert.equal(r1.body.data.routed.skillId, 'drawing-takeoff-budget');

  const r2 = POST(engine, '/api/v2/ai/skills/route', { text: '这个图纸要算一下工程量', execute: true }, admin.token);
  assert.equal(r2.status, 200);
  assert.equal(r2.body.data.routed.skillId, 'drawing-takeoff-budget');
  assert.equal(r2.body.data.execution.executed, false, '端点不注入 runner → 如实未执行');
  assert.equal(r2.body.data.execution.reason, 'NO_RUNNER');
});
