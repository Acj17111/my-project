/**
 * tests/test_budget_health_v2.mjs · 预算健康卡（P1）
 *
 * ## 守什么
 *   budgetHealth(book, opts) 是屏 32/33「预算健康卡」的数据源（纯函数、现算不落库）：
 *     ① checks  —— 复用 splitChecks 的 9 项结果（不重算第二份）
 *     ② total   —— 三清单金额之和 ↔ 整档总额（谁在对账、差多少）
 *     ③ deviation —— 初估 vs 实稿偏差（8% 阈值与 estimate_deviation_warn 同源）
 *     ④ warnings + level —— 可读告警与总级别
 *
 * ## 用例设计
 *   - 纯函数：OK / ATTENTION（未拆/未初估）/ WARN（超阈）/ BLOCKED（查漏失败）
 *   - 端点：GET /books 每本带 health；split 响应带 health（OK）；unsplit 后变 ATTENTION；
 *           未拆书 checks=null 且 level≠OK（不把「未校验」写成「通过」）
 *   - 不变量：health 不落库（book / budgetBooks 里无 health 字段）
 *   - 阈值同源：health.deviation.threshold === EstimateDeviation.DEVIATION_THRESHOLD
 *   - 反例：C7 篡改（amountTotal 改 99999）→ 健康卡 level=BLOCKED 且 warnings 点名 C7
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';
import { TIERS, splitAmounts, splitCounts, splitChecks, budgetHealth } from '../shared/budget_tiers.js';
import { DEVIATION_THRESHOLD, calcDeviation } from '../shared/estimate_deviation_warn.js';

import { mint } from './helpers_v2.mjs';

const TMP_DIRS = [];
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';

function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_health_'));
  TMP_DIRS.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
}
const POST = (engine, p, body, token) =>
  engine.request({ method: 'POST', path: p, body: body || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });
const GET = (engine, p, token, query) =>
  engine.request({ method: 'GET', path: p, query: query || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

/* ---------- 纯函数夹具 ---------- */
function mkSplit(tierKey = 'standard') {
  const total = 117760;
  const amts = splitAmounts(total, tierKey);
  const cnt = splitCounts(tierKey);
  const ratio = TIERS[tierKey].split;
  const lists = {};
  for (const k of ['material', 'labor', 'auxiliary']) {
    lists[k] = { key: k, label: k, ratio: ratio[k], amount: amts[k], count: cnt[k], sentQuoteIds: [] };
  }
  return { tierKey, amountTotal: total, at: '2026-12-15T00:00:00.000Z', by: 't', lists };
}
const mkBook = (over = {}) => ({ id: 'bb-T-1', tierKey: 'standard', amountTotal: 117760, area: 128, ...over });
const healthyBook = (over = {}) => mkBook({ split: mkSplit('standard'), ...over });

/* ==========================================================================
 * 一、纯函数：四块结构 + 级别
 * ========================================================================== */

test('health / 基线：已拆 + 初估正常 → 四块齐全，level=OK', () => {
  const h = budgetHealth(healthyBook(), { estimateTotal: 125440 });
  assert.equal(h.level, 'OK');
  assert.equal(h.levelLabel, '健康');
  // checks 复用 splitChecks：9 项且全过
  assert.ok(h.checks, 'checks 必须存在');
  assert.equal(h.checks.items.length, 9);
  assert.deepEqual(h.checks.items.map((x) => x.code), ['C1', 'C2', 'C2b', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8']);
  assert.equal(h.checks.ok, true);
  // total 对账块
  assert.equal(h.total.ok, true);
  assert.equal(h.total.bookTotal, 117760);
  assert.equal(h.total.listSum, 117760);
  assert.equal(h.total.delta, 0);
  assert.equal(h.total.hasLists, true);
  // deviation 块：125440 → 117760 = -6.1%（低于初估，在 8% 内）
  assert.equal(h.deviation.has, true);
  assert.equal(h.deviation.percent, -6.1);
  assert.equal(h.deviation.ok, true);
  assert.equal(h.deviation.direction, 'low');
  assert.equal(h.deviation.threshold, DEVIATION_THRESHOLD);
  assert.equal(h.warnings.length, 0);
});

test('health / 未拆的书：checks=null、level=ATTENTION（不把「未校验」写成「通过」）', () => {
  const h = budgetHealth(mkBook(), { estimateTotal: 125440 });
  assert.equal(h.checks, null, '未拆书 checks 必须 null');
  assert.equal(h.total.hasLists, false);
  assert.equal(h.level, 'ATTENTION', '未拆分 → ATTENTION 而不是 OK');
  assert.ok(h.warnings.some((w) => w.code === 'W_NO_SPLIT'), '应有 W_NO_SPLIT 告警');
});

test('health / 未做初估：deviation.has=false，不伪造数字；查漏全过时仍为 OK', () => {
  const h = budgetHealth(healthyBook());
  assert.equal(h.deviation.has, false);
  assert.equal(h.deviation.percent, null);
  assert.equal(h.deviation.ok, true);
  // 未拆? 不，已拆 → 只有「未初估」不算告警，但 has=false 让前端显示「未做初估」。
  // 注意：无初估本身不产生 WARN/BLOCKED，级别由其它块决定 → 已拆且查漏全过时仍是 OK
  assert.equal(h.level, 'OK', '已拆且查漏全过、只是没做初估 → 仍 OK（无告警）');
});

test('health / 偏差超阈：percent 超 8% → level=WARN，warnings 点名 W_DEVIATION', () => {
  const h = budgetHealth(healthyBook(), { estimateTotal: 100000 });
  assert.equal(h.deviation.has, true);
  // (117760-100000)/100000 = 17.76% → 17.8
  assert.equal(h.deviation.ok, false);
  assert.equal(h.deviation.direction, 'high');
  assert.ok(h.deviation.percent > 8, `应超 8%，实际 ${h.deviation.percent}`);
  assert.equal(h.level, 'WARN');
  assert.ok(h.warnings.some((w) => w.code === 'W_DEVIATION'), '应产出 W_DEVIATION 告警');
});

test('health / 查漏失败：C7 篡改（amountTotal=99999）→ level=BLOCKED，warnings 点名 W_C7', () => {
  const sp = mkSplit();
  // 把总额改成 99999（照实三清单仍按 117760 的拆分 → C1/C3/C7 红）
  const book = mkBook({ amountTotal: 99999, split: sp });
  const h = budgetHealth(book, { estimateTotal: 125440 });
  assert.equal(h.level, 'BLOCKED');
  assert.ok(h.checks && h.checks.ok === false);
  const codes = h.warnings.map((w) => w.code);
  assert.ok(codes.includes('W_C7'), `应点名 W_C7（实际 ${codes.join(',')}）`);
  assert.ok(codes.includes('W_C1'), '应点名 W_C1');
});

/* ==========================================================================
 * 二、端点：GET /books 每本带 health；split / unsplit 响应带 health
 * ========================================================================== */

/** 造一本 CONFIRMED 的书（定档 → 初估 → 出稿 → 设计/项管/业主三步审批） */
function confirmedBook(engine, tierKey = 'standard') {
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey, area: 128 }, own.token);
  // 初估：standard 980 × 128 = 125440
  POST(engine, '/api/v2/budget/window/PG-001/estimate', {}, aib.token);
  const book = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128 }, aib.token).body.data.book;
  POST(engine, `/api/v2/budget/books/${book.id}/approve`, { step: 'design' }, des.token);
  POST(engine, `/api/v2/budget/books/${book.id}/approve`, { step: 'manager' }, pma.token);
  POST(engine, `/api/v2/budget/books/${book.id}/approve`, { step: 'owner' }, own.token);
  return { book, own, aib, des, pma };
}

test('health / GET /books：每本书带 health（未拆=ATTENTION，拆后=OK）且不落库', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);

  // 拆之前
  const pre = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' })
    .body.data.items.find((b) => b.id === book.id);
  assert.ok(pre.health, '未拆的书也必须带 health（前端要显示「未拆分」）');
  assert.equal(pre.health.checks, null, '未拆 → checks=null');
  assert.equal(pre.health.level, 'ATTENTION');
  assert.equal(pre.health.deviation.has, true, '初估快照来自窗口 estimate');
  assert.equal(pre.health.deviation.percent, -6.1);

  // 拆之后
  POST(engine, `/api/v2/budget/books/${book.id}/split`, {}, aib.token);
  const post = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' })
    .body.data.items.find((b) => b.id === book.id);
  assert.equal(post.health.level, 'OK');
  assert.equal(post.health.checks.items.length, 18, 'O2：基础 9 项 + 三清单×C9-C11 条目级 = 18');
  assert.equal(post.health.total.ok, true);
  assert.equal(post.health.total.listSum, 117760);

  // 不落库：预算书行上没有 health 字段
  const stored = engine.d.budgetBooks.find((b) => b.id === book.id);
  assert.equal(Object.prototype.hasOwnProperty.call(stored, 'health'), false, 'health 是派生数据，不得落库');
});

test('health / split 与 unsplit 响应：split→OK；unsplit→checks=null/ATTENTION', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);

  const sp = POST(engine, `/api/v2/budget/books/${book.id}/split`, {}, aib.token);
  assert.equal(sp.status, 200);
  assert.ok(sp.body.data.health, 'split 响应必须带 health');
  assert.equal(sp.body.data.health.level, 'OK');
  assert.equal(sp.body.data.health.checks.items.length, 18, 'O2：基础 9 项 + 三清单×C9-C11 条目级 = 18');
  assert.equal(sp.body.data.health.deviation.percent, -6.1);

  const un = POST(engine, `/api/v2/budget/books/${book.id}/unsplit`, {}, aib.token);
  assert.equal(un.status, 200);
  assert.ok(un.body.data.health, 'unsplit 响应必须带 health');
  assert.equal(un.body.data.health.checks, null, '撤回后 checks 必须回 null');
  assert.equal(un.body.data.health.level, 'ATTENTION');
  assert.equal(un.body.data.health.total.hasLists, false);
});

test('health / 阈值同源：health.deviation.threshold === estimate_deviation_warn.DEVIATION_THRESHOLD(8%)', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  POST(engine, `/api/v2/budget/books/${book.id}/split`, {}, aib.token);
  const item = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' })
    .body.data.items.find((b) => b.id === book.id);
  assert.equal(item.health.deviation.threshold, DEVIATION_THRESHOLD);
  assert.equal(DEVIATION_THRESHOLD, 0.08);
  // 与 calcDeviation 同值
  assert.equal(item.health.deviation.percent, Number((calcDeviation(125440, 117760) * 100).toFixed(1)));
});
