/**
 * 三档预算常量数值契约测试（预算窗口 · 第一步）
 *
 * 锁定 docs/预算窗口数据模型设计_20261205_v1.md §8.2「数值验收」：
 * 三档单价、六个基准总价、四段占比合计、取整后四段之和。
 * 这些数字是 48 屏设计稿的硬约束（合同依据），任何漂移都必须显式改本文件。
 *
 * 与 test_archive_matrix_v2.mjs / test_window_acl_contract_v2.mjs 同构：
 * 断言的是「当前数值快照」，有意调价时须同批更新期望值。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TIERS, TIER_KEYS, SPLIT_RATIO, SEGMENT_KEYS, SEGMENT_LABELS,
  tierOf, amountOfTier, splitSegments, splitTier,
} from '../shared/budget_tiers.js';

test('budget_tiers / TIERS：3 档、key/label/order 一致，TIER_KEYS 与 order 递增', () => {
  assert.equal(TIER_KEYS.length, 3);
  assert.deepEqual(TIER_KEYS, ['standard', 'deluxe', 'luxury']);
  assert.deepEqual(Object.keys(TIERS), TIER_KEYS);

  const labels = { standard: '标准档', deluxe: '精致档', luxury: '奢华档' };
  const orders = [];
  for (const key of TIER_KEYS) {
    const t = TIERS[key];
    assert.equal(t.key, key, `${key}.key 必须与键名一致，否则渲染层按 key 取档会错位`);
    assert.equal(t.label, labels[key]);
    assert.equal(t.baseArea, 128, `${key}.baseArea 应为基准面积 128（仅展示，不参与计算）`);
    orders.push(t.order);
  }
  assert.deepEqual(orders, [1, 2, 3], 'order 必须严格递增');
});

test('budget_tiers / 六个基准值：单价 × 128 与设计稿逐位一致', () => {
  // 设计稿 §1.3 表格：六个总价全部等于「单价 × 128」，单价才是原始数据
  assert.equal(TIERS.standard.unitPriceInitial * 128, 125440);
  assert.equal(TIERS.standard.unitPriceTarget * 128, 117760);
  assert.equal(TIERS.deluxe.unitPriceInitial * 128, 230400);
  assert.equal(TIERS.deluxe.unitPriceTarget * 128, 220160);
  assert.equal(TIERS.luxury.unitPriceInitial * 128, 313600);
  assert.equal(TIERS.luxury.unitPriceTarget * 128, 294400);

  // 单价本身也要锁，防止「单价和 128 一起被改」这种自洽型漂移
  assert.deepEqual(
    TIER_KEYS.map((k) => [TIERS[k].unitPriceInitial, TIERS[k].unitPriceTarget]),
    [[980, 920], [1800, 1720], [2450, 2300]],
  );
});

test('budget_tiers / 四段占比：三档合计严格等于 1，且各段非负', () => {
  for (const key of TIER_KEYS) {
    const s = TIERS[key].segments;
    assert.deepEqual(Object.keys(s).sort(), [...SEGMENT_KEYS].sort(), `${key}.segments 段位键名必须与 SEGMENT_KEYS 一致`);
    assert.equal(s.basic + s.material + s.labor + s.other, 1, `${key} 四段占比合计必须 = 1`);
    for (const seg of SEGMENT_KEYS) {
      assert.ok(typeof s[seg] === 'number' && s[seg] >= 0, `${key}.segments.${seg} 必须是非负数字`);
    }
    // 与设计稿逐段一致：0.14 / 0.20 / 0.39 / 0.27
    assert.deepEqual(s, { basic: 0.14, material: 0.2, labor: 0.39, other: 0.27 });
  }
  // 段位中文名齐备
  assert.deepEqual(SEGMENT_KEYS.map((k) => SEGMENT_LABELS[k]), ['基础', '主材', '施工', '其他']);
});

test('budget_tiers / splitSegments：四组取整结果逐元锁定，且四段之和 === 总额', () => {
  // 案例来自设计稿 §1.4 实测（125,440）与 team-lead 实测的四组
  const cases = [
    [125440, { basic: 17562, material: 25088, labor: 48922, other: 33868 }],
    [230400, { basic: 32256, material: 46080, labor: 89856, other: 62208 }],
    [313600, { basic: 43904, material: 62720, labor: 122304, other: 84672 }],
    [117760, { basic: 16486, material: 23552, labor: 45926, other: 31796 }],
  ];
  for (const [total, expected] of cases) {
    const got = splitSegments(total, TIERS.standard.segments);
    assert.deepEqual(got, expected, `${total} 的四段拆分与设计稿不符`);
    assert.equal(
      got.basic + got.material + got.labor + got.other,
      total,
      `${total} 四段之和必须 === 总额（差额补齐规则失效会让合同金额多/少 1 元）`,
    );
  }

  // 125,440 是「各自四舍五入会多 1 元」的原始反例：other 不能是 33869
  const s = splitSegments(125440, TIERS.standard.segments);
  assert.equal(s.other, 125440 - s.basic - s.material - s.labor);
  assert.notEqual(s.other, Math.round(125440 * 0.27), 'other 必须是差额补齐，不能独立四舍五入');
});

test('budget_tiers / splitSegments：任意总额都保持恒等式（含取整边界）', () => {
  // 覆盖四舍五入两侧的典型余数：.4 / .5 / .6 以及极小总额
  const totals = [1, 2, 3, 7, 10, 99, 1001, 12543, 128128, 999999];
  for (const total of totals) {
    for (const key of TIER_KEYS) {
      const seg = splitSegments(total, TIERS[key].segments);
      assert.equal(seg.basic + seg.material + seg.labor + seg.other, total, `${key} @ ${total} 恒等式被破坏`);
      for (const k of SEGMENT_KEYS) assert.ok(Number.isInteger(seg[k]), `${key} @ ${total} 的 ${k} 必须为整数元`);
    }
  }
  // 非整数总额按元取整后再拆，仍要保持恒等
  const frac = splitSegments(125440.4, TIERS.standard.segments);
  assert.equal(frac.basic + frac.material + frac.labor + frac.other, 125440);
});

test('budget_tiers / amountOfTier：默认目标单价、initial 用初估单价，未知档位抛错', () => {
  // 默认 = 目标单价 × 面积
  assert.equal(amountOfTier('standard', 128), 117760);
  assert.equal(amountOfTier('deluxe', 128), 220160);
  assert.equal(amountOfTier('luxury', 128), 294400);
  // initial = AI 初估单价 × 面积
  assert.equal(amountOfTier('standard', 128, { initial: true }), 125440);
  assert.equal(amountOfTier('deluxe', 128, { initial: true }), 230400);
  assert.equal(amountOfTier('luxury', 128, { initial: true }), 313600);
  // 等比缩放：面积翻倍，金额翻倍（单价是原始数据，总价是派生值）
  assert.equal(amountOfTier('standard', 256, { initial: true }), 125440 * 2);

  // 未知 tierKey 必须抛错，绝不静默返回 0
  assert.throws(() => amountOfTier('vip', 128), /未知档位/);
  assert.throws(() => amountOfTier(undefined, 128), /未知档位/);
  assert.throws(() => tierOf('vip'), /未知档位/);
  // 非法面积也必须抛错
  assert.throws(() => amountOfTier('standard', 0), /面积非法/);
  assert.throws(() => amountOfTier('standard', -10), /面积非法/);
  assert.throws(() => amountOfTier('standard', Number.NaN), /面积非法/);
  assert.throws(() => amountOfTier('standard', '128'), /面积非法/);
});

test('budget_tiers / SPLIT_RATIO 与 splitTier：拆单区间合法，档位占比不串档', () => {
  // 材料 0.50~0.55、劳务 0.38~0.43、辅材固定 0.07，三者中值之和 ≈ 1
  assert.deepEqual(SPLIT_RATIO.material, [0.5, 0.55]);
  assert.deepEqual(SPLIT_RATIO.labor, [0.38, 0.43]);
  assert.equal(SPLIT_RATIO.auxiliary, 0.07);
  for (const k of ['material', 'labor']) {
    const [lo, hi] = SPLIT_RATIO[k];
    assert.ok(lo > 0 && lo < hi && hi < 1, `${k} 区间必须满足 0 < lo < hi < 1`);
  }
  const midTotal = (SPLIT_RATIO.material[0] + SPLIT_RATIO.material[1]) / 2
    + (SPLIT_RATIO.labor[0] + SPLIT_RATIO.labor[1]) / 2
    + SPLIT_RATIO.auxiliary;
  assert.ok(Math.abs(midTotal - 1) < 0.01, `材料+劳务中值+辅材应≈1，实际 ${midTotal}`);

  // splitTier：总额与四段必须来自同一档，且恒等式成立
  for (const key of TIER_KEYS) {
    const r = splitTier(key, 128, { initial: true });
    assert.equal(r.unitPrice, TIERS[key].unitPriceInitial);
    assert.equal(r.amountTotal, TIERS[key].unitPriceInitial * 128);
    assert.equal(r.segments.basic + r.segments.material + r.segments.labor + r.segments.other, r.amountTotal);
  }
});
