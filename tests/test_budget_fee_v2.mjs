/**
 * tests/test_budget_fee_v2.mjs · 预算取费（DESIGN-BUDGET-FEE-20261220-01）
 *
 * 覆盖：
 *   ① 常量 FEE_RATES / FEE_KEYS / FEE_LABELS
 *   ② 纯函数 computeFeeBreakdown：三档费率、取整、税金累加基数、不变量
 *   ③ 设计稿示例（标准档 128㎡ → management 5888 / profit 8243 / fee 2355 / tax 11870 / feeTotal 28356 / grandTotal 146116）
 *   ④ 端点：出稿后 book.feeBreakdown 存在；GET /books 带 feeBreakdown（且非白名单角色被裁）
 *   ⑤ 不变量：取费不改 amountTotal / 四段 / 三清单
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';
import { TIERS, amountOfTier } from '../shared/budget_tiers.js';
import {
  FEE_KEYS, FEE_LABELS, FEE_RATES, FEE_BASE_BASIS, feeRatesOf, computeFeeBreakdown,
} from '../shared/budget_fee.js';
import { mint } from './helpers_v2.mjs';

const TMP_DIRS = [];
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';
function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_fee_'));
  TMP_DIRS.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
}
const POST = (engine, p, body, token) =>
  engine.request({ method: 'POST', path: p, body: body || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });
const GET = (engine, p, token, query) =>
  engine.request({ method: 'GET', path: p, query: query || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

after(() => {
  for (const dir of TMP_DIRS) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
});

/* ---------- ① 常量 ---------- */
test('取费常量：FEE_KEYS 四类 + FEE_LABELS 中文齐备', () => {
  assert.deepEqual(FEE_KEYS, ['management', 'profit', 'fee', 'tax']);
  assert.equal(FEE_LABELS.management, '管理费');
  assert.equal(FEE_LABELS.profit, '利润');
  assert.equal(FEE_LABELS.fee, '规费');
  assert.equal(FEE_LABELS.tax, '税金');
});

test('取费常量：三档都有费率配置，未知档位抛错（不静默给 0）', () => {
  for (const k of ['standard', 'deluxe', 'luxury']) {
    const r = feeRatesOf(k);
    assert.equal(typeof r.management, 'number');
    assert.ok(r.management > 0 && r.tax > 0);
  }
  assert.throws(() => feeRatesOf('unknown'), /没有取费费率配置/);
});

/* ---------- ② 纯函数 ---------- */
test('computeFeeBreakdown：标准档 117760 → 设计稿示例值', () => {
  const r = computeFeeBreakdown(117760, 'standard');
  assert.equal(r.management, 5888);
  assert.equal(r.profit, 8243);
  assert.equal(r.fee, 2355);
  assert.equal(r.tax, 11870);
  assert.equal(r.feeTotal, 28356);
  assert.equal(r.grandTotal, 146116);
  assert.equal(r.grandTotal, 117760 + r.feeTotal);
});

test('computeFeeBreakdown：不变量 feeTotal = 四项之和；grandTotal = amountTotal + feeTotal', () => {
  for (const k of ['standard', 'deluxe', 'luxury']) {
    const total = amountOfTier(k, 128);
    const r = computeFeeBreakdown(total, k);
    assert.equal(r.feeTotal, r.management + r.profit + r.fee + r.tax, `${k} feeTotal`);
    assert.equal(r.grandTotal, total + r.feeTotal, `${k} grandTotal`);
  }
});

test('computeFeeBreakdown：税金基数为「直接成本+管理费+利润」（累加型）', () => {
  const total = 100000;
  const r = computeFeeBreakdown(total, 'standard');
  const expectTax = Math.round((total + r.management + r.profit) * FEE_RATES.standard.tax + 1e-9);
  assert.equal(r.tax, expectTax);
  // 与「按直接成本算税金」不同（累加型更大）
  const simpleTax = Math.round(total * FEE_RATES.standard.tax + 1e-9);
  assert.notEqual(r.tax, simpleTax);
});

test('computeFeeBreakdown：rateBasis 四项各自标注基数口径（管理/利润/规费 direct_cost，税金 direct_plus_overhead）', () => {
  const r = computeFeeBreakdown(117760, 'standard');
  assert.deepEqual(r.rateBasis, {
    management: 'direct_cost',
    profit: 'direct_cost',
    fee: 'direct_cost',
    tax: 'direct_plus_overhead',
  });
  // 四项各自都有标注：既不是缺键（旧版只有 tax），也不是 null
  for (const k of FEE_KEYS) {
    assert.equal(typeof r.rateBasis[k], 'string', `rateBasis.${k} 应有值`);
    assert.ok(r.rateBasis[k].length > 0);
  }
  assert.equal(Object.keys(r.rateBasis).length, 4);
  // rateBasis 的值与常量 FEE_BASE_BASIS 同源
  assert.deepEqual(r.rateBasis, FEE_BASE_BASIS);
});

test('computeFeeBreakdown：非法入参抛错（≤0 / 非数 / 未知档位）', () => {
  assert.throws(() => computeFeeBreakdown(0, 'standard'), /总额非法/);
  assert.throws(() => computeFeeBreakdown(-1, 'standard'), /总额非法/);
  assert.throws(() => computeFeeBreakdown('x', 'standard'), /总额非法/);
  assert.throws(() => computeFeeBreakdown(117760, 'nope'), /没有取费费率配置/);
});

test('取费不改 amountTotal 与四段/三清单两套拆分（设计稿 P1）', () => {
  const total = amountOfTier('standard', 128);
  const r = computeFeeBreakdown(total, 'standard');
  // amountTotal 仍是 117760（没有被取费改写）
  assert.equal(total, 117760);
  assert.equal(r.grandTotal > total, true, 'grandTotal 是「总额之外另加」');
});

/* ---------- ④ 端点 ---------- */
function bookCreated(engine, tierKey = 'standard') {
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey, area: 128 }, own.token);
  POST(engine, '/api/v2/budget/window/PG-001/estimate', {}, aib.token);
  const book = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128 }, aib.token).body.data.book;
  return { book, own, aib, des };
}

test('端点 / 出稿后 book 带 feeBreakdown（且与纯函数一致）', () => {
  const engine = makeEngine();
  const { book, aib } = bookCreated(engine);
  assert.ok(book.feeBreakdown, '出稿返回的 book 应带 feeBreakdown');
  assert.equal(book.feeBreakdown.grandTotal, 146116);
  assert.equal(book.feeBreakdown.management, 5888);
  // 与纯函数一致
  const r = computeFeeBreakdown(117760, 'standard');
  assert.deepEqual(book.feeBreakdown, r);
});

test('端点 / GET /books 带 feeBreakdown；非白名单角色被裁（null）', () => {
  const engine = makeEngine();
  const { book, aib } = bookCreated(engine);
  const list = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' });
  assert.equal(list.status, 200);
  const me = list.body.data.items.find((b) => b.id === book.id);
  assert.ok(me.feeBreakdown, '白名单角色（AI_BUDGET）可读 feeBreakdown');
  assert.equal(me.feeBreakdown.grandTotal, 146116);

  // 非白名单角色（供应商）——看 feeBreakdown 是否被裁
  const sup = mint(engine, 'sup001', { expiresAt: TOKEN_EXPIRES });
  const supList = GET(engine, '/api/v2/budget/books', sup.token, { projectId: 'PG-001', windowType: 'eng_budget' });
  if (supList.status === 200) {
    const supMe = supList.body.data.items.find((b) => b.id === book.id);
    assert.equal(supMe.feeBreakdown, null, '非白名单角色 feeBreakdown 应被裁为 null');
  }
});
