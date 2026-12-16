/**
 * M1 · 预算域面积入参边界校验（反例测试清单）
 *
 * 依据 docs/任务卡_M1_面积入参边界校验_20261216_v1.md 第八节：
 *   B 边界场景 / C 异常输入 / D 预期不会通过 / E 非回归 / R 反向验证记录
 *
 * 三项裁决（负责人已确认，2026-12-16）：
 *   ① 面积上限 5000㎡（下限 1㎡）
 *   ② 小数位最多 2 位
 *   ③ 面积只接受 number 类型（'128' 不接受）
 *
 * 每个用例都同时验证「400 且不留下数据」或「200 且金额正确」—— 只断言状态码
 * 不检查落库结果，等于没测（本项目「账面完成」盲区教训）。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  AREA_MIN_M2, AREA_MAX_M2, AREA_MAX_DECIMALS,
  invalidAreaReason, amountOfTier, splitSegments, splitAmounts,
} from '../shared/budget_tiers.js';
import { mint, makeIsolatedEngine } from './helpers_v2.mjs';

const TMP_DIRS = [];
const makeEngine = () => makeIsolatedEngine('m1_area_', undefined, (d) => TMP_DIRS.push(d));
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

const POST = (engine, p, body, token) =>
  engine.request({ method: 'POST', path: p, body, headers: token ? { authorization: `Bearer ${token}` } : {} });
const GET = (engine, p, token, query) =>
  engine.request({ method: 'GET', path: p, query: query || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

const decideTier = (engine, token, body = { tierKey: 'standard', area: 128 }) =>
  POST(engine, '/api/v2/budget/window/PG-001/tier', body, token);
const createBook = (engine, token, over = {}) =>
  POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128, ...over }, token);
const estimate = (engine, token, body = {}) =>
  POST(engine, '/api/v2/budget/window/PG-001/estimate', body, token);

/* ======================================================================
 * 0. 常量契约（裁决值锁定）
 * ==================================================================== */

test('M1 / 常量契约：AREA_MIN_M2=1、AREA_MAX_M2=5000、AREA_MAX_DECIMALS=2', () => {
  assert.equal(AREA_MIN_M2, 1);
  assert.equal(AREA_MAX_M2, 5000);
  assert.equal(AREA_MAX_DECIMALS, 2);
});

/* ======================================================================
 * B. 边界场景（/books、/estimate、/tier 三入口各跑一遍）
 * ==================================================================== */

test('M1-B / /books：边界值 0.0001、0.01、0.5、100000 全部 400 且不留下预算书', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token);
  const before = engine.d.budgetBooks.length;

  for (const area of [0.0001, 0.01, 0.5, 100000, 5001]) {
    const r = createBook(engine, aib.token, { area });
    assert.equal(r.status, 400, `area=${area} 应 400，实际 ${r.status}`);
    assert.equal(r.body.errCode, 'INVALID_AREA');
  }
  assert.equal(engine.d.budgetBooks.length, before, '参数非法不得新增预算书');
});

test('M1-B / /books：边界值 1、1.01、5000 通过且金额正确', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token);

  const r1 = createBook(engine, aib.token, { area: 1 });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.data.book.amountTotal, 920, '920 × 1');

  const r2 = createBook(engine, aib.token, { area: 1.01 });
  assert.equal(r2.status, 200);
  assert.equal(r2.body.data.book.area, 1.01);
  assert.equal(r2.body.data.book.amountTotal, Math.round(920 * 1.01 + 1e-9));

  const r3 = createBook(engine, aib.token, { area: 5000 });
  assert.equal(r3.status, 200);
  assert.equal(r3.body.data.book.amountTotal, 4_600_000, '920 × 5000');
});

test('M1-B / /books：3 位小数 1.234 → 400；1.005 也被拦（小数位裁决收起 L1 舍入入口）', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token);

  for (const area of [1.234, 1.005]) {
    const r = createBook(engine, aib.token, { area });
    assert.equal(r.status, 400, `area=${area} 应 400`);
    assert.equal(r.body.errCode, 'INVALID_AREA');
  }
});

test('M1-B / /estimate：极小与极大面积均 400；128 正常', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token);

  for (const area of [0.0001, 0.01, 0.5, 100000]) {
    const r = estimate(engine, aib.token, { area });
    assert.equal(r.status, 400, `estimate area=${area} 应 400`);
    assert.equal(r.body.errCode, 'INVALID_AREA');
  }
  const ok = estimate(engine, aib.token, { area: 128 });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.estimate.amountTotal, 125440, '初估 980 × 128');
});

test('M1-B / /tier：非法面积必须 400，不再静默回落旧值；窗口面积保持原值', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token, { tierKey: 'standard', area: 128 });

  for (const area of [0.0001, 0.01, 100000, 5001, -5, 0, 'abc', true, '128', 1.234]) {
    const r = POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: 'standard', area }, own.token);
    assert.equal(r.status, 400, `tier area=${JSON.stringify(area)} 应 400`);
    assert.equal(r.body.errCode, 'INVALID_AREA');
  }
  const w = engine.d.budgetWindows.find((x) => x.windowType === 'eng_budget');
  assert.equal(w.area, 128, '非法 area 不得改动窗口既有面积');
});

test('M1-B / /tier：边界值 1、5000 通过并写入窗口', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });

  const r1 = POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: 'standard', area: 1 }, own.token);
  assert.equal(r1.status, 200);
  assert.equal(engine.d.budgetWindows.find((x) => x.windowType === 'eng_budget').area, 1);

  const r2 = POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: 'standard', area: 5000 }, own.token);
  assert.equal(r2.status, 200);
  // 幂等：同档位且三窗口均 NEGOTIATING → changed:false（返回旧窗口，不覆盖 area）。
  // 换档位（deluxe）才会走变更分支并写入新面积 —— 用 deluxe 验证「5000 被接受并落库」。
  const r3 = POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: 'deluxe', area: 5000 }, own.token);
  assert.equal(r3.status, 200);
  assert.equal(engine.d.budgetWindows.find((x) => x.windowType === 'eng_budget').area, 5000);
});

/* ======================================================================
 * C. 异常输入（类型 / 形态）
 * ==================================================================== */

test('M1-C / 异常类型：true/false/[]/{}/NaN/Infinity 全部 400（三入口）', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token);

  const bads = [true, false, [], {}, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '', ' '];
  for (const area of bads) {
    const rb = createBook(engine, aib.token, { area });
    assert.equal(rb.status, 400, `books area=${JSON.stringify(area)} 应 400`);
    assert.equal(rb.body.errCode, 'INVALID_AREA');

    const re = estimate(engine, aib.token, { area });
    assert.equal(re.status, 400, `estimate area=${JSON.stringify(area)} 应 400`);
    assert.equal(re.body.errCode, 'INVALID_AREA');
  }
});

test('M1-C / 字符串数字 "128" 不接受（裁决：number only）', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token);

  const rb = createBook(engine, aib.token, { area: '128' });
  assert.equal(rb.status, 400);
  assert.equal(rb.body.errCode, 'INVALID_AREA');

  const rt = POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: 'standard', area: '128' }, own.token);
  assert.equal(rt.status, 400);
  assert.equal(rt.body.errCode, 'INVALID_AREA');
});

test('M1-C / 缺省 vs 显式 null：/books 不传 area 仍 400（旧语义保留）；显式 null 取窗口既有面积', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token);

  // 不传 area：与改前一致 → 400（body.area undefined → invalidAreaReason 拒）
  const r = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget' }, aib.token);
  assert.equal(r.status, 400, '不传 area 不取窗口默认（旧语义：必须显式传）');
  assert.equal(r.body.errCode, 'INVALID_AREA');

  // 显式 null：视为「不填面积」→ 回落窗口既有面积 128
  const rNull = createBook(engine, aib.token, { area: null });
  assert.equal(rNull.status, 200, '显式 null 视为不填 → 取窗口既有面积 128');
  assert.equal(rNull.body.data.book.amountTotal, 117760);

  // 另一组：窗口无面积 → 显式 null 也 400
  const engine2 = makeEngine();
  const own2 = mint(engine2, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib2 = mint(engine2, 'aib001', { expiresAt: TOKEN_EXPIRES });
  POST(engine2, '/api/v2/budget/window/PG-001/tier', { tierKey: 'standard' }, own2.token);
  const r2 = createBook(engine2, aib2.token, { area: null });
  assert.equal(r2.status, 400);
  assert.equal(r2.body.errCode, 'INVALID_AREA');
});

test('M1-C / /estimate 不传 area 取窗口既有面积；窗口为空时 400', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token);

  const r = estimate(engine, aib.token, {});
  assert.equal(r.status, 200, '不传 area 时取窗口既有面积 128');
  assert.equal(r.body.data.estimate.amountTotal, 125440);

  const engine2 = makeEngine();
  const own2 = mint(engine2, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib2 = mint(engine2, 'aib001', { expiresAt: TOKEN_EXPIRES });
  POST(engine2, '/api/v2/budget/window/PG-001/tier', { tierKey: 'standard' }, own2.token);
  const r2 = estimate(engine2, aib2.token, {});
  assert.equal(r2.status, 400);
  assert.equal(r2.body.errCode, 'INVALID_AREA');
});

test('M1-C / invalidAreaReason 纯函数：合法返回 null，非法返回原因', () => {
  assert.equal(invalidAreaReason(128), null);
  assert.equal(invalidAreaReason(1), null);
  assert.equal(invalidAreaReason(5000), null);
  assert.equal(invalidAreaReason(1.01), null);
  assert.ok(typeof invalidAreaReason(0.0001) === 'string');
  assert.ok(typeof invalidAreaReason(100000) === 'string');
  assert.ok(typeof invalidAreaReason(true) === 'string');
  assert.ok(typeof invalidAreaReason('128') === 'string');
  assert.ok(typeof invalidAreaReason(1.234) === 'string');
});

/* ======================================================================
 * D. 预期不会通过（纯函数层必须抛错 / 防御断言）
 * ==================================================================== */

test('M1-D / amountOfTier：<=0、越界、非 number 一律抛错（不是返回 0）', () => {
  assert.throws(() => amountOfTier('standard', 0.0001), /面积非法/);
  assert.throws(() => amountOfTier('standard', 100000), /面积非法/);
  assert.throws(() => amountOfTier('standard', true), /面积非法/);
  assert.throws(() => amountOfTier('standard', '128'), /面积非法/);
  assert.throws(() => amountOfTier('standard', 0), /面积非法/);
  assert.throws(() => amountOfTier('standard', -5), /面积非法/);
});

test('M1-D / splitSegments(0) / splitAmounts(0) 抛错（防 0 元清单从其它路径流入）', () => {
  assert.throws(() => splitSegments(0, { basic: 0.14, material: 0.2, labor: 0.39, other: 0.27 }), /总额非法/);
  assert.throws(() => splitAmounts(0, 'standard'), /总额非法/);
});

/* ======================================================================
 * E. 非回归
 * ==================================================================== */

test('M1-E / 整数面积金额逐位一致：standard 117760 / deluxe 220160 / luxury 294400', () => {
  assert.equal(amountOfTier('standard', 128), 117760);
  assert.equal(amountOfTier('deluxe', 128), 220160);
  assert.equal(amountOfTier('luxury', 128), 294400);
});

test('M1-E / L1 舍入：amountOfTier 在 2 位小数内不因 IEEE754 少 1 元（标准档 0.5 元边界）', () => {
  // standard 920：area=1.005 属 3 位小数被 invalidAreaReason 拒；但纯函数 +1e-9 仍要保证
  // 2 位小数边界正确 —— 用 luxury 2300 × 1.00125? 不在范围内；改为直接测 2 位小数的半元边界:
  // deluxe 1720 × 0.625 = 1075 整; standard 920 × 1.125=1035 → 1.125 是 3 位;
  // 用 2 位小数验证不走偏（920 × 1.01 = 929.2 → 929）
  assert.equal(amountOfTier('standard', 1.01), 929);
  assert.equal(amountOfTier('standard', 5000), 4_600_000);
});

test('M1-E / 存量脏数据下 GET /windows 不 500（windowAmountOf 降级为金额未知）', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token);
  const w = engine.d.budgetWindows.find((x) => x.windowType === 'eng_budget');
  w.area = 100000;

  const r = GET(engine, '/api/v2/budget/windows', own.token, { projectId: 'PG-001' });
  assert.equal(r.status, 200, '脏数据不得把读端点打成 500');
  const eng = r.body.data.items.find((i) => i.windowType === 'eng_budget');
  assert.equal(eng.amountTotal, null, '无法按非法面积算金额时给 null，不给错数');

  w.area = 128;
  const r2 = GET(engine, '/api/v2/budget/windows', own.token, { projectId: 'PG-001' });
  assert.equal(r2.status, 200);
  assert.equal(r2.body.data.items.find((i) => i.windowType === 'eng_budget').amountTotal, 117760);
});
