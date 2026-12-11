/**
 * tests/test_compare_acl_claims_20261211.mjs
 * 端点归一化与聚合比对的单测
 *
 * ============================================================================
 * 为什么必须测归一化
 * ============================================================================
 * 归一化是「文档写法」与「案例表写法」之间的桥。它错了不会报错，
 * 只会让比对结果**看起来合理但实际错**：
 *
 *   第一版 bug：ENDPOINT_RE 字符类漏了 `/`
 *     所有端点都被截成 /api/v2、/api/groups 这类前缀
 *     → 报告显示"3 个端点已交叉验证"，实际是错误合并
 *
 *   第二版 bug：normalizeEndpoint 把尾部 `}` 当标点删掉
 *     `/api/archives/{id}` → `/api/archives/{id`（缺闭合括号）
 *     → 报告里出现奇怪端点名，且与 /api/archives/{p} 永远对不上
 *
 * 两个 bug 的共同点：**不抛异常、结果不空、只是悄悄错**。
 * 这种错误只能靠固定样本单测抓。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeEndpoint,
  endpointsIn,
} from '../scripts/compare_acl_claims_vs_cases_20261211.mjs';

/* ==========================================================================
 * 第 1 组 · normalizeEndpoint 基本归一
 * ======================================================================== */

test('第1组 · 花括号参数统一成 {p}', () => {
  assert.equal(normalizeEndpoint('/api/archives/{id}'), '/api/archives/{p}');
  assert.equal(normalizeEndpoint('/api/v2/budget/window/{projectId}/estimate'),
    '/api/v2/budget/window/{p}/estimate');
  assert.equal(normalizeEndpoint('/api/v2/budget/books/{bookId}/split'),
    '/api/v2/budget/books/{p}/split');
});

test('第1组 · 冒号参数统一成 {p}', () => {
  assert.equal(normalizeEndpoint('/api/archives/:id'), '/api/archives/{p}');
});

test('第1组 · 具体项目组码统一成 {p}', () => {
  // 文档里常写具体值 PG-006，案例表写 {projectId} —— 必须能对上
  assert.equal(normalizeEndpoint('/api/groups/PG-006/members'), '/api/groups/{p}/members');
  assert.equal(normalizeEndpoint('/api/groups/{projectId}/members'), '/api/groups/{p}/members');
  // 两者归一后必须相等，这是比对能成立的根基
  assert.equal(
    normalizeEndpoint('/api/groups/PG-006/members'),
    normalizeEndpoint('/api/groups/{projectId}/members'),
  );
});

test('第1组 · 预算书 id 统一成 {p}', () => {
  assert.equal(
    normalizeEndpoint('/api/v2/budget/books/bb-PG-001-eng_budget-2/void'),
    '/api/v2/budget/books/{p}/void',
  );
  assert.equal(
    normalizeEndpoint('/api/v2/budget/books/bb-PG-001-eng_budget-2/void'),
    normalizeEndpoint('/api/v2/budget/books/{bookId}/void'),
  );
});

test('第1组 · query 与 fragment 被去掉', () => {
  assert.equal(normalizeEndpoint('/api/materials?projectId={projectId}'), '/api/materials');
  assert.equal(normalizeEndpoint('/api/agents#top'), '/api/agents');
});

/* ==========================================================================
 * 第 2 组 · 尾部标点（第二版 bug 的回归测试）
 * ======================================================================== */

test('第2组 · 结尾的 `}` 是占位符闭合，不是标点（回归）', () => {
  // 第二版 bug：/api/archives/{id}` → /api/archives/{id   （丢了 }）
  assert.equal(normalizeEndpoint('/api/archives/{id}'), '/api/archives/{p}');
  assert.equal(normalizeEndpoint('`/api/archives/{id}`'), '/api/archives/{p}');
  // 反向确认：确实生成了闭合的 {p}
  assert.ok(normalizeEndpoint('/api/archives/{id}').endsWith('{p}'));
});

test('第2组 · 真正的尾部标点要被去掉', () => {
  assert.equal(normalizeEndpoint('/api/agents.'), '/api/agents');
  assert.equal(normalizeEndpoint('/api/agents,'), '/api/agents');
  assert.equal(normalizeEndpoint('/api/agents)'), '/api/agents');
  assert.equal(normalizeEndpoint('/api/agents`'), '/api/agents');
});

/* ==========================================================================
 * 第 3 组 · endpointsIn 抽取（第一版 bug 的回归测试）
 * ======================================================================== */

test('第3组 · 一条长路径必须完整抽出（字符类含 / 的回归）', () => {
  // 第一版 bug：字符类漏 /，只抽到 /api/v2
  const got = endpointsIn('GET /api/v2/budget/window/{projectId}/estimate 应 403');
  assert.deepEqual(got, ['/api/v2/budget/window/{p}/estimate']);
});

test('第3组 · 不能把多段路径截成前缀', () => {
  const got = endpointsIn('详见 /api/groups/PG-006/members 的说明');
  assert.deepEqual(got, ['/api/groups/{p}/members']);
  assert.ok(!got.includes('/api/groups'), '不应出现被截断的前缀 /api/groups');
});

test('第3组 · 一行含多个端点时全部抽出', () => {
  const got = endpointsIn('`GET /api/archives` 与 `GET /api/flow/contracts` 都受约束');
  assert.equal(got.length, 2);
  assert.ok(got.includes('/api/archives'));
  assert.ok(got.includes('/api/flow/contracts'));
});

test('第3组 · 无端点的行返回空数组（不是 [""]）', () => {
  assert.deepEqual(endpointsIn('仅 ADMIN 可写 acceptance'), []);
  assert.deepEqual(endpointsIn(''), []);
});

test('第3组 · 裸 /api/ 不算有效端点', () => {
  assert.deepEqual(endpointsIn('见 /api/ 目录'), []);
});

/* ==========================================================================
 * 第 4 组 · 反向验证：判据不是永真
 * ======================================================================== */

test('第4组 · 反向：不同端点归一后必须不同', () => {
  // 若归一化把所有路径都抹成同一个值，比对就失去意义
  const a = normalizeEndpoint('/api/archives');
  const b = normalizeEndpoint('/api/archives/{id}');
  assert.notEqual(a, b, '/api/archives 与 /api/archives/{id} 是两个端点，不能归一成同一个');

  const c = normalizeEndpoint('/api/v2/budget/books/{id}/split');
  const d = normalizeEndpoint('/api/v2/budget/books/{id}/void');
  assert.notEqual(c, d, 'split 与 void 是不同端点');
});

test('第4组 · 反向：段数不同不能被合并', () => {
  assert.notEqual(
    normalizeEndpoint('/api/archives/{id}'),
    normalizeEndpoint('/api/archives/{id}/files'),
  );
});

test('第4组 · 各种怪输入都不抛异常', () => {
  const weird = ['', '/', '/api', '/api/', '///', '{', '}', '{}', '/api/{}', ':x', '\u0000'];
  for (const w of weird) {
    assert.doesNotThrow(() => normalizeEndpoint(w), `输入：${JSON.stringify(w)}`);
    assert.doesNotThrow(() => endpointsIn(w), `输入：${JSON.stringify(w)}`);
  }
});
