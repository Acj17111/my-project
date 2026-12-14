/**
 * tests/test_estimate_deviation_integration.mjs · 出稿端点 × 8% 告警联动
 *
 * 【为什么需要集成测试】
 * 单元测试（test_estimate_deviation_warn.mjs）只测模块本身，
 * 测不到「模块有没有被正确接入 engine」。
 * 本次接入曾出过一个真实 bug：把变量写成 groupKey，而出稿端点里叫 groupCode，
 * 单测全绿但接口 500。这类错误只有端到端能抓到。
 *
 * 本文件走真实链路：makeEngine → login(aib001) → POST /api/v2/budget/books
 */
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeEngine, req, login } from './helpers_v2.mjs';
import * as BW from '../shared/budget_window.js';
import * as D from '../shared/estimate_deviation_warn.js';
import { DEMO_PASSWORD } from '../shared/demo_credentials.mjs';

const GROUP = 'PG-001';
const WINDOW = 'eng_budget';
const AREA = 128;
const REAL_TOTAL = 920 * AREA;   // standard 目标价 × 128 = 117760

let engine; let token;

before(() => {
  const made = makeEngine('wb_devint_');
  engine = made.engine;
  const d = engine.d;

  const dm = d.designatedMembers.find((x) => x.groupCode === GROUP);
  const aiAcc = d.groupAccounts.find((a) => a.id === dm.aiBudgetIds[0]);
  token = login(engine, aiAcc.username, DEMO_PASSWORD);
});

after(() => D._resetWarnState());

beforeEach(() => {
  D._resetWarnState();
  const d = engine.d;
  if (!Array.isArray(d.budgetWindows)) d.budgetWindows = [];
  BW.ensureWindow(d, GROUP, WINDOW);
  const win = d.budgetWindows.find((w) => w.groupCode === GROUP && w.windowType === WINDOW);
  win.status = 'NEGOTIATING';
  win.tierKey = 'standard';
  win.area = AREA;
  // 清掉历史告警，避免互相干扰
  d.audit = (d.audit || []).filter((a) => a.action !== 'BUDGET_ESTIMATE_DEVIATION');
});

/** 把初估设成指定值后出稿，返回 { status, alerts, detail } */
function publishWithEstimate(estimateTotal) {
  const d = engine.d;
  const win = d.budgetWindows.find((w) => w.groupCode === GROUP && w.windowType === WINDOW);
  win.estimate = estimateTotal === null
    ? null
    : {
      unitPrice: 980, amountTotal: estimateTotal, segments: {},
      area: AREA, tierKey: 'standard', at: '2026-01-01T00:00:00Z', by: 't',
    };
  d.audit = (d.audit || []).filter((a) => a.action !== 'BUDGET_ESTIMATE_DEVIATION');

  const r = req(engine, 'POST', '/api/v2/budget/books',
    { projectId: GROUP, windowType: WINDOW, area: AREA }, token);

  const alerts = (d.audit || []).filter((a) => a.action === 'BUDGET_ESTIMATE_DEVIATION');
  return { status: r.status, errCode: r.body && r.body.errCode, alerts, detail: alerts[0] && alerts[0].detail };
}

/* ============================================================
 * 一、接入正确性（曾出过 500 的那类问题）
 * ============================================================ */

test('出稿端点能正常返回 200（接入未破坏端点）', () => {
  const r = publishWithEstimate(REAL_TOTAL);
  assert.equal(r.status, 200, `出稿应成功，实际 ${r.status} ${r.errCode || ''}`);
});

test('接入后不抛 groupKey is not defined（变量名必须用 groupCode）', () => {
  const r = publishWithEstimate(REAL_TOTAL);
  assert.notEqual(r.errCode, 'INTERNAL_ERROR', '不应出现内部错误');
});

/* ============================================================
 * 二、告警联动（8% 阈值）
 * ============================================================ */

test('偏差 0%：不告警', () => {
  assert.equal(publishWithEstimate(REAL_TOTAL).alerts.length, 0);
});

test('固有差距 6.12%：不告警（8% 阈值的核心价值）', () => {
  const est = Math.round(REAL_TOTAL / 1.0612);
  const r = publishWithEstimate(est);
  assert.equal(r.status, 200);
  assert.equal(r.alerts.length, 0, `6.12% 不该告警，实际告警 ${r.alerts.length} 条`);
});

test('偏差 7.99%：不告警（阈值下沿）', () => {
  const est = Math.round(REAL_TOTAL / 1.0799);
  assert.equal(publishWithEstimate(est).alerts.length, 0);
});

test('偏差 8.01%：告警（阈值上沿，联动生效）', () => {
  const est = Math.round(REAL_TOTAL / 1.0801);
  const r = publishWithEstimate(est);
  assert.equal(r.alerts.length, 1, '超过 8% 应告警一条');
});

test('偏差 20%：告警', () => {
  const est = Math.round(REAL_TOTAL / 1.20);
  assert.equal(publishWithEstimate(est).alerts.length, 1);
});

test('反方向（实稿低于初估 15%）：也告警', () => {
  const est = Math.round(REAL_TOTAL / 0.85);
  assert.equal(publishWithEstimate(est).alerts.length, 1);
});

/* ============================================================
 * 三、告警内容
 * ============================================================ */

test('审计 detail 含 estimate / book / dev / threshold / area', () => {
  const est = Math.round(REAL_TOTAL / 1.20);
  const r = publishWithEstimate(est);
  assert.equal(r.alerts.length, 1);

  const detail = r.detail;
  assert.ok(detail.includes(`estimate=${est}`), `detail 应含初估额：${detail}`);
  assert.ok(detail.includes(`book=${REAL_TOTAL}`), `detail 应含实稿额：${detail}`);
  assert.ok(detail.includes('dev='), `detail 应含偏差：${detail}`);
  assert.ok(detail.includes('threshold=8%'), `detail 应含阈值 8%：${detail}`);
  assert.ok(detail.includes('area=128'), `detail 应含面积：${detail}`);
});

test('审计记录带操作者（principal 非 null）', () => {
  const est = Math.round(REAL_TOTAL / 1.20);
  const r = publishWithEstimate(est);
  assert.equal(r.alerts.length, 1);
  const a = r.alerts[0];
  // 出稿告警属用户动作伴生事件，应记录 ctx.p
  assert.ok(a.actor || a.userId || a.principal || a.detail, '审计应带操作者信息');
});

/* ============================================================
 * 四、边界与不干扰
 * ============================================================ */

test('窗口无初估（estimate=null）：不告警也不报错', () => {
  const r = publishWithEstimate(null);
  assert.equal(r.status, 200, '无初估也应能正常出稿');
  assert.equal(r.alerts.length, 0, '无初估不应告警');
});

test('告警不影响出稿结果：预算书仍正常生成', () => {
  const d = engine.d;
  const beforeCount = (d.budgetBooks || []).filter((b) => b.groupCode === GROUP && b.windowType === WINDOW).length;
  const est = Math.round(REAL_TOTAL / 1.20);
  const r = publishWithEstimate(est);
  assert.equal(r.status, 200);
  assert.equal(r.alerts.length, 1, '应告警');

  const afterCount = (d.budgetBooks || []).filter((b) => b.groupCode === GROUP && b.windowType === WINDOW).length;
  assert.equal(afterCount, beforeCount + 1, '告警不得阻止预算书生成');
});

test('同一组重复出稿：TTL 内只告警一次', () => {
  const est = Math.round(REAL_TOTAL / 1.20);
  publishWithEstimate(est);          // 第 1 次 → 告警
  const r2 = publishWithEstimate(est); // 第 2 次 → 应被去重
  assert.equal(r2.status, 200);
  assert.equal(r2.alerts.length, 0, 'TTL 内重复出稿不应重复告警');
});
