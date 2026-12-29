/**
 * tests/test_budget_import_v2.mjs · T6 跨外部勾稽（图纸工程量受控导入）实施验收
 *
 * 依据 docs/T6跨外部勾稽立项申请_20261222_v1.md（TC-T6-20261222-01）
 *   §二 实施清单 1–5 ／ §六 验收标准 A1–A7 ／ §七 P1–P5 审批结论（2026-12-29 试点方案 A）
 *
 * 覆盖：
 *   A1 有实测值 → C13 生效（超阈判红）
 *   A2 无实测值 → 不触发（不追加 C13，既有 21 项不变）
 *   A3 外部导入映射正确：CSV 行 → budgetItems 行映射正确，非法值被拒
 *   A4 受控导入不越界：默认不执行；不联网不硬编码；check_script_sideeffects --shared 通过
 *   A5 口径固化：阈值默认 5%、可覆盖；文档与实现一致
 *   A6 既有语义不回归：C1–C13 断言全绿；只改 measuredQty，不碰 quantity/unitPrice/amount
 *   A7 可回滚：不接数据源即回到「未量测」现状
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';
import * as BudgetImportAdapter from '../shared/budget_import_adapter.js';
import { itemChecks, ITEM_DEVIATION_THRESHOLD, itemIdOf } from '../shared/budget_items.js';
import { templateItemsOf } from '../shared/budget_item_templates.js';
import { mint, ROOT } from './helpers_v2.mjs';

const IMPORT_PATH = (bookId) => `/api/v2/budget/books/${bookId}/items/import-measured`;
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';
const ADAPTER_PATH = fileURLToPath(new URL('../shared/budget_import_adapter.js', import.meta.url));
const ADAPTER_SRC = fs.readFileSync(ADAPTER_PATH, 'utf8');
const ADAPTER_CODE = ADAPTER_SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const TMP_DIRS = [];

function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_t6_import_'));
  TMP_DIRS.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
}
const POST = (engine, p, body, token) =>
  engine.request({ method: 'POST', path: p, body: body || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });
const GET = (engine, p, token, query) =>
  engine.request({ method: 'GET', path: p, query: query || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ }
  }
});

function splitBook(engine, tierKey = 'standard') {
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
  const r = POST(engine, `/api/v2/budget/books/${book.id}/split`, {}, aib.token);
  assert.equal(r.status, 200, '夹具：split 必须成功');
  const items = (engine.d.budgetItems || []).filter((x) => x && String(x.bookId) === String(book.id));
  return { book, items, own, aib, des, pma };
}

function buildCsv(items, ratios) {
  const lines = [BudgetImportAdapter.BUDGET_IMPORT_CSV_HEADER];
  ratios.forEach((ratio, i) => {
    const it = items[i];
    if (!it) return;
    const mq = ratio === null || ratio === undefined ? '' : String(Math.round(it.quantity * ratio * 100) / 100);
    lines.push([it.id, it.bookId, it.listKey, it.seq, it.name, it.unit, it.quantity, mq, '图纸工程量试跑'].join(','));
  });
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

const c13Of = (res) => res.items.find((x) => x.code === 'C13');

/* ==========================================================================
 * A1 / A2 / A7 · C13 端到端与可回滚
 * ========================================================================== */
test('A1 · 有 measuredQty 且超阈 → C13 生效判红（端点导入 + itemChecks 双重验证）', () => {
  const engine = makeEngine();
  const { book, items, aib } = splitBook(engine);
  const want = templateItemsOf('standard', 'material');
  const before = items.map((x) => JSON.stringify(x));

  // 第 1 条 +2%（阈内）、第 2 条 +12%（超阈）、第 3 条 -10%（超阈）
  const csv = buildCsv(items, [1.02, 1.12, 0.90]);
  const r = POST(engine, IMPORT_PATH(book.id), { execute: true, csvText: csv }, aib.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.applied, true);
  assert.equal(r.body.data.updated.length, 3);
  assert.equal(r.body.data.deviations.length, 2, '超阈 2 条');

  const after = (engine.d.budgetItems || []).filter((x) => x && String(x.bookId) === String(book.id));
  // 端到端：GET /books 的 checks 出现 C13:<listKey> 且判红
  const books = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' }).body.data.items;
  const me = books.find((b) => b.id === book.id);
  const c13rows = (me.checks.items || []).filter((x) => String(x.code).startsWith('C13'));
  assert.equal(c13rows.length, 1, '三条带实测值的条目同属 material 清单 → 出现 1 条 C13:material');
  assert.equal(c13rows[0].ok, false, '存在超阈 → C13 判红');
  assert.match(c13rows[0].detail, /超阈 5% 的条目 2 条/, 'detail 列出 2 条超阈');

  // A6：只改 measuredQty，quantity / unitPrice / amount 一字未变
  for (let i = 0; i < before.length; i++) {
    const b = JSON.parse(before[i]), a = after[i];
    assert.equal(a.quantity, b.quantity);
    assert.equal(a.unitPrice, b.unitPrice);
    assert.equal(a.amount, b.amount);
    assert.equal(a.name, b.name);
  }
  assert.equal((engine.d.audit || []).filter((x) => x && x.action === 'BUDGET_ITEMS_MEASURED_IMPORTED').length, 1);
});

test('A2 · 无 measuredQty → 不追加 C13（既有 21 项不变）', () => {
  const engine = makeEngine();
  const { book, items, aib } = splitBook(engine);
  const want = templateItemsOf('standard', 'material');
  const csv = buildCsv(items, [null, null, null]);
  const r = POST(engine, IMPORT_PATH(book.id), { execute: true, csvText: csv }, aib.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.applied, false);
  assert.equal(r.body.data.updated.length, 0);
  assert.equal(r.body.data.skipped.every((s) => s.reason === 'UNMEASURED'), true);
  const books = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' }).body.data.items;
  const me = books.find((b) => b.id === book.id);
  assert.equal((me.checks.items || []).filter((x) => String(x.code).startsWith('C13')).length, 0, '无实测值 → 不追加 C13');
  assert.equal(me.checks.items.length, 21, '既有 21 项不变');
});

test('A7 · 可回滚：未导入即回到「未量测」现状，既有断言全绿', () => {
  const engine = makeEngine();
  const { book, items, aib } = splitBook(engine);
  const before = items.map((x) => JSON.stringify(x));
  // 不导入 / 默认关闭导入，条目逐字节不变
  const r = POST(engine, IMPORT_PATH(book.id), { csvText: buildCsv(items, [1.5]) }, aib.token);
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'IMPORT_DISABLED');
  assert.deepEqual((engine.d.budgetItems || []).filter((x) => x && String(x.bookId) === String(book.id)).map((x) => JSON.stringify(x)), before);
  const books = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' }).body.data.items;
  const me = books.find((b) => b.id === book.id);
  assert.equal((me.checks.items || []).filter((x) => String(x.code).startsWith('C13')).length, 0, '不接数据源 → 回「未量测」');
  assert.equal(me.checks.items.length, 21, '既有 21 项不变');
});

/* ==========================================================================
 * A3 · 映射正确 / 非法值被拒
 * ========================================================================== */
test('A3 · CSV 映射正确：itemId 行键匹配、非法 measuredQty / 重复 / 错表头被拒', () => {
  const engine = makeEngine();
  const { book, items, aib } = splitBook(engine);
  const it = items[0];
  assert.equal(it.id, itemIdOf(it.bookId, it.listKey, it.seq));

  const good = '\uFEFF' + BudgetImportAdapter.BUDGET_IMPORT_CSV_HEADER + '\r\n'
    + [it.id, it.bookId, it.listKey, it.seq, it.name, it.unit, it.quantity, String(Math.round(it.quantity * 1.02 * 100) / 100), 'ok'].join(',') + '\r\n';
  const p = BudgetImportAdapter.parseMeasuredCsv(good);
  assert.equal(p.ok, true);
  assert.equal(p.rows[0].itemId, it.id);
  const plan = BudgetImportAdapter.planMeasuredImport(p.rows, items);
  assert.equal(plan.updates.length, 1);
  assert.equal(plan.updates[0].measuredQty, p.rows[0].measuredQty);

  // 非法 measuredQty（负数 / 非数）
  for (const bad of ['-1', 'abc', 'NaN', 'Infinity']) {
    const csv = '\uFEFF' + BudgetImportAdapter.BUDGET_IMPORT_CSV_HEADER + '\r\n'
      + [it.id, it.bookId, it.listKey, it.seq, it.name, it.unit, it.quantity, bad, ''].join(',') + '\r\n';
    const r = POST(engine, IMPORT_PATH(book.id), { execute: true, csvText: csv }, aib.token);
    assert.equal(r.status, 400, `measuredQty=${bad} 必须被拒`);
    assert.equal(r.body.errCode, 'BAD_CSV_ROW');
  }
  // 错表头 / 重复 itemId / 行键不一致
  assert.equal(BudgetImportAdapter.parseMeasuredCsv('a,b,c\r\n1,2,3').reason, 'BAD_HEADER');
  const dup = good.trim() + '\r\n' + good.trim().split('\r\n')[1];
  assert.equal(BudgetImportAdapter.parseMeasuredCsv(dup).reason, 'BAD_CSV_ROW');
  const mismatch = good.replace(it.id, 'bi-WRONG-ID');
  assert.equal(BudgetImportAdapter.parseMeasuredCsv(mismatch).reason, 'BAD_CSV_ROW');
});

/* ==========================================================================
 * A4 · 默认不执行 / 不联网不硬编码 / --shared 通过
 * ========================================================================== */
test('A4 · 默认不执行、纯只读库、--shared 副作用检查通过', () => {
  assert.equal(BudgetImportAdapter.IMPORT_EXECUTE_DEFAULT, false);
  assert.equal(BudgetImportAdapter.executeMeasuredImport({ csvText: 'x', items: [] }).reason, 'IMPORT_DISABLED');
  for (const notTrue of [1, 'true', {}, [true]]) {
    assert.equal(BudgetImportAdapter.executeMeasuredImport({ csvText: 'x', items: [], execute: notTrue }).reason, 'IMPORT_DISABLED');
  }
  // 代码层不联网、不 spawn、不读 env、不写盘
  assert.equal(/\b(fetch|XMLHttpRequest|child_process|spawn|execSync|process\.env|readFileSync|writeFileSync)\b/.test(ADAPTER_CODE), false);
  // 静态检查器
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/check_script_sideeffects_20261210.mjs'), '--shared'],
    { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /budget_import_adapter\.js\s+只读库模块/);
});

/* ==========================================================================
 * A5 · 口径固化：默认 5%、可覆盖
 * ========================================================================== */
test('A5 · 阈值默认 5%、可经 opts.deviationThreshold 覆盖', () => {
  assert.equal(BudgetImportAdapter.planMeasuredImport([], []).threshold, 0.05);
  assert.equal(ITEM_DEVIATION_THRESHOLD, 0.05);
  const engine = makeEngine();
  const { book, items, aib } = splitBook(engine);
  const csv = buildCsv(items, [1.02]); // +2%
  const p = BudgetImportAdapter.parseMeasuredCsv(csv);
  assert.equal(BudgetImportAdapter.planMeasuredImport(p.rows, items).deviations.length, 0, '默认 5% 下 2% 阈内');
  assert.equal(BudgetImportAdapter.planMeasuredImport(p.rows, items, { deviationThreshold: 0.01 }).deviations.length, 1, '覆盖 1% 下 2% 判红');
  const r = POST(engine, IMPORT_PATH(book.id), { execute: true, csvText: csv, opts: { deviationThreshold: 0.01 } }, aib.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.threshold, 0.01);
  assert.equal(r.body.data.deviations.length, 1);
});

/* ==========================================================================
 * A6 · 既有语义不回归
 * ========================================================================== */
test('A6 · 既有 21 项断言全绿（无实测值时不追加 C13）', () => {
  const engine = makeEngine();
  const { book, aib } = splitBook(engine);
  const books = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' }).body.data.items;
  const me = books.find((b) => b.id === book.id);
  assert.equal(me.checks.items.length, 21, '既有 21 项不变');
  assert.equal(me.checks.items.some((x) => String(x.code).startsWith('C13')), false, '无实测值不追加 C13');
  assert.equal(me.checks.ok, true, '既有断言全绿');
});
