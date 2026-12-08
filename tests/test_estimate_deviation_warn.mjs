/**
 * tests/test_estimate_deviation_warn.mjs · 初估 vs 实稿偏差告警
 *
 * 守四件事：
 *   ① 阈值就是 8%，边界精确（等于不报、超一点就报）
 *   ② 三档固有差距（4~6.1%）不得误报——这是选 8% 的唯一理由
 *   ③ 去重生效，且 key 区分窗口
 *   ④ 投递失败不影响主流程
 */
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEVIATION_THRESHOLD, WARN_TTL_MS, WARN_ACTION,
  calcDeviation, buildWarning, shouldWarn, emitWarning, warnIfDeviation, _resetWarnState,
} from '../shared/estimate_deviation_warn.js';
import * as T from '../shared/budget_tiers.js';

beforeEach(() => _resetWarnState());
after(() => _resetWarnState());

/* ============================================================
 * 一、阈值本身
 * ============================================================ */

test('阈值常量必须是 8%', () => {
  assert.equal(DEVIATION_THRESHOLD, 0.08);
  assert.equal(DEVIATION_THRESHOLD * 100, 8);
});

test('告警动作名固定为 BUDGET_ESTIMATE_DEVIATION', () => {
  assert.equal(WARN_ACTION, 'BUDGET_ESTIMATE_DEVIATION');
});

/* ============================================================
 * 二、偏差计算
 * ============================================================ */

test('calcDeviation：正负号保留，分母是初估', () => {
  assert.equal(calcDeviation(100000, 120000), 0.2);    // 实稿高 20%
  assert.equal(calcDeviation(100000, 80000), -0.2);    // 实稿低 20%
  assert.equal(calcDeviation(100000, 100000), 0);
});

test('calcDeviation：非法入参返回 null（不抛错）', () => {
  for (const [e, b] of [[0, 100], [-1, 100], [NaN, 100], [100, NaN], [undefined, 1], ['x', 'y']]) {
    assert.equal(calcDeviation(e, b), null, `${e}/${b} 应返回 null`);
  }
  assert.equal(calcDeviation(100, undefined), null, '缺实稿应返回 null');
});

/* ============================================================
 * 三、8% 边界（核心）
 * ============================================================ */

test('正好 8% 不告警，8.001% 告警', () => {
  _resetWarnState();
  assert.equal(warnIfDeviation({ groupKey: 'G', windowType: 'eng_budget', estimateTotal: 100000, bookTotal: 108000, now: 1 }), null, '+8.0% 不应告警');

  _resetWarnState();
  const w = warnIfDeviation({ groupKey: 'G', windowType: 'eng_budget', estimateTotal: 100000, bookTotal: 108001, now: 1 });
  assert.ok(w, '+8.001% 应告警');
});

test('负向同样按 8% 判：-8.0% 不告警，-8.001% 告警', () => {
  _resetWarnState();
  assert.equal(warnIfDeviation({ groupKey: 'G', windowType: 'eng_budget', estimateTotal: 100000, bookTotal: 92000, now: 1 }), null);

  _resetWarnState();
  assert.ok(warnIfDeviation({ groupKey: 'G', windowType: 'eng_budget', estimateTotal: 100000, bookTotal: 91999, now: 1 }));
});

test('7.9% 不告警（阈值是 8 不是 7）', () => {
  _resetWarnState();
  assert.equal(warnIfDeviation({ groupKey: 'G', windowType: 'eng_budget', estimateTotal: 100000, bookTotal: 107900, now: 1 }), null);
});

/* ============================================================
 * 四、三档固有差距不得误报（8% 的选型理由）
 * ============================================================ */

test('三档真实差距（4.4%~6.1%）全部不告警', () => {
  const area = 128;
  for (const k of T.TIER_KEYS) {
    const t = T.tierOf(k);
    const estTotal = Math.round(t.unitPriceInitial * area);
    const bookTotal = Math.round(t.unitPriceTarget * area);
    const dev = calcDeviation(estTotal, bookTotal);

    assert.ok(Math.abs(dev) < 0.08, `${k} 的固有差距 ${(dev * 100).toFixed(2)}% 应小于 8%`);
    _resetWarnState();
    assert.equal(
      warnIfDeviation({ groupKey: 'G', windowType: 'eng_budget', estimateTotal: estTotal, bookTotal, now: 1 }),
      null,
      `${k} 正常出稿不应告警（固有差距 ${(dev * 100).toFixed(2)}%）`,
    );
  }
});

test('若阈值降到 5%，standard 会误报——反证 8% 的必要性', () => {
  const t = T.tierOf('standard');
  const est = Math.round(t.unitPriceInitial * 128);
  const book = Math.round(t.unitPriceTarget * 128);
  const dev = Math.abs(calcDeviation(est, book));
  assert.ok(dev > 0.05, `standard 固有差距 ${(dev * 100).toFixed(2)}% 应大于 5%（故 5% 阈值会误报）`);
  assert.ok(dev < 0.08, `standard 固有差距 ${(dev * 100).toFixed(2)}% 应小于 8%（故 8% 阈值安全）`);
});

/* ============================================================
 * 五、去重
 * ============================================================ */

test('同一组同一窗口：TTL 内只报一次，过期后再报', () => {
  const p = { groupKey: 'PG-001', windowType: 'eng_budget', estimateTotal: 100000, bookTotal: 120000 };
  const t0 = 1_000_000;

  assert.ok(warnIfDeviation({ ...p, now: t0 }), '首次应报');
  assert.equal(warnIfDeviation({ ...p, now: t0 + 10_000 }), null, 'TTL 内应抑制');
  assert.ok(warnIfDeviation({ ...p, now: t0 + WARN_TTL_MS + 1 }), '过期后应再报');
});

test('换窗口就重新报（key 含 windowType）', () => {
  const base = { groupKey: 'PG-001', estimateTotal: 100000, bookTotal: 120000 };
  const t0 = 1_000_000;

  assert.ok(warnIfDeviation({ ...base, windowType: 'eng_budget', now: t0 }));
  assert.ok(warnIfDeviation({ ...base, windowType: 'mat_budget', now: t0 + 1 }), '不同窗口应各自告警');
  assert.ok(warnIfDeviation({ ...base, windowType: 'labor_budget', now: t0 + 2 }));
});

test('换组就重新报', () => {
  const base = { windowType: 'eng_budget', estimateTotal: 100000, bookTotal: 120000 };
  const t0 = 1_000_000;
  assert.ok(warnIfDeviation({ ...base, groupKey: 'PG-001', now: t0 }));
  assert.ok(warnIfDeviation({ ...base, groupKey: 'PG-002', now: t0 + 1 }));
});

test('shouldWarn 直接调用：首次 true，10 秒后 false', () => {
  const t0 = 1_000_000;
  assert.equal(shouldWarn('PG-009', 'eng_budget', t0), true);
  assert.equal(shouldWarn('PG-009', 'eng_budget', t0 + 10_000), false);
  assert.equal(shouldWarn('PG-009', 'eng_budget', t0 + WARN_TTL_MS + 1), true);
});

/* ============================================================
 * 六、告警载荷
 * ============================================================ */

test('载荷含组、窗口、初估、实稿、偏差、阈值、时间', () => {
  const w = buildWarning({
    groupKey: 'PG-003', windowType: 'mat_budget',
    estimateTotal: 100000, bookTotal: 120000, deviation: 0.2,
    bookNo: 'YS-2026-003-v2',
  });
  assert.equal(w.action, WARN_ACTION);
  assert.equal(w.level, 'WARN');
  assert.equal(w.groupKey, 'PG-003');
  assert.equal(w.windowType, 'mat_budget');
  assert.equal(w.estimateTotal, 100000);
  assert.equal(w.bookTotal, 120000);
  assert.equal(w.deviation, 0.2);
  assert.equal(w.deviationPercent, '20.0');
  assert.equal(w.threshold, 0.08);
  assert.equal(w.bookNo, 'YS-2026-003-v2');
  assert.ok(w.message.includes('8%'), 'message 应写出阈值');
  assert.ok(w.message.includes('20.0%'), 'message 应写出实际偏差');
  assert.ok(w.message.includes('YS-2026-003-v2'), 'message 应含预算书编号');
  assert.ok(w.at, '应有时间戳');
});

test('message 区分「高于」与「低于」', () => {
  const high = buildWarning({ groupKey: 'G', windowType: 'w', estimateTotal: 100, bookTotal: 120, deviation: 0.2 });
  const low = buildWarning({ groupKey: 'G', windowType: 'w', estimateTotal: 100, bookTotal: 80, deviation: -0.2 });
  assert.ok(high.message.includes('高于'), high.message);
  assert.ok(low.message.includes('低于'), low.message);
});

test('message 不应重复动作名（emitWarning 已加 [action] 前缀）', () => {
  const w = buildWarning({ groupKey: 'G', windowType: 'w', estimateTotal: 100, bookTotal: 120, deviation: 0.2 });
  const occurrences = (w.message.match(new RegExp(WARN_ACTION, 'g')) || []).length;
  assert.equal(occurrences, 0, `message 内不应出现动作名，实际出现 ${occurrences} 次`);
});

test('hint 应指向面积/档位/初估快照三个排查方向', () => {
  const w = buildWarning({ groupKey: 'G', windowType: 'w', estimateTotal: 100, bookTotal: 120, deviation: 0.2 });
  assert.ok(w.hint.includes('area'), 'hint 应提面积');
  assert.ok(w.hint.includes('档位') || w.hint.includes('目标价'), 'hint 应提档位');
  assert.ok(w.hint.includes('初估'), 'hint 应提初估快照');
});

/* ============================================================
 * 七、投递安全
 * ============================================================ */

test('未传 onWarn：降级 console.warn，不抛错', () => {
  const orig = console.warn;
  const got = [];
  console.warn = (m) => got.push(m);
  try {
    emitWarning({ action: 'X', message: 'test-msg' });
  } finally {
    console.warn = orig;
  }
  assert.equal(got.length, 1);
  assert.ok(got[0].includes('X') && got[0].includes('test-msg'));
});

test('传了 onWarn：交给回调', () => {
  const got = [];
  emitWarning({ action: 'X', message: 'm' }, (w) => got.push(w));
  assert.equal(got.length, 1);
});

test('onWarn 抛错：不影响主流程', () => {
  assert.doesNotThrow(() => emitWarning({ action: 'X', message: 'm' }, () => { throw new Error('boom'); }));
});

test('warnIfDeviation 在 onWarn 抛错时仍正常返回告警对象', () => {
  let w;
  assert.doesNotThrow(() => {
    w = warnIfDeviation({
      groupKey: 'G', windowType: 'w', estimateTotal: 100, bookTotal: 200,
      onWarn: () => { throw new Error('boom'); }, now: 1,
    });
  });
  assert.ok(w, '应返回告警对象');
});
