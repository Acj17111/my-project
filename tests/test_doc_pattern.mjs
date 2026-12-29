/**
 * tests/test_doc_pattern.mjs
 *
 * 覆盖 shared/doc_pattern.js 的匹配语义：
 *   · 旧后缀（_20261207_v1）仍能匹配 —— 不能因改造而丢掉原有能力
 *   · 其它日期（_20261204_v1、_20261208_v2）也能匹配 —— 新增能力
 *   · 无版本号文件不匹配
 *   · 同 base 多版本取最新（按日期，再按版本号）
 *   · 非法模式回退默认，且给出警告（不静默放行）
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../shared/doc_pattern.js';

// ── matches：单文件判定 ───────────────────────────────────

test('旧后缀仍可匹配（防回归）', () => {
  assert.equal(P.matches('对照表_flow与auth同名定义_20261207_v1.md', '.md'), true);
});

test('其它日期也能匹配（新增能力）', () => {
  for (const f of [
    '48屏与API对照表_阶段0_20261204_v1.md',
    '提交历史索引_20261205_v1.md',
    '工程预算分支端到端走查记录_20261208_v1.md',
    '某文档_20261207_v2.md',
  ]) {
    assert.equal(P.matches(f, '.md'), true, f);
  }
});

test('无版本号文件不匹配', () => {
  for (const f of ['README.md', '说明.md', '项目长期记忆.md', '某文档_20261207.md']) {
    assert.equal(P.matches(f, '.md'), false, f);
  }
});

test('扩展名必须一致', () => {
  assert.equal(P.matches('a_20261207_v1.md', '.docx'), false);
  assert.equal(P.matches('a_20261207_v1.docx', '.docx'), true);
  // 大小写不敏感
  assert.equal(P.matches('a_20261207_v1.MD', '.md'), true);
});

// ── pickLatest：按 base 去重取最新 ────────────────────────

test('同 base 多版本取日期最新的一份', () => {
  const files = ['a_20261207_v1.md', 'a_20261208_v1.md', 'a_20261206_v1.md'];
  const r = P.pickLatest(files, '.md');
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].base, 'a_20261208_v1');
});

test('同日期取版本号最大的一份', () => {
  const files = ['a_20261207_v1.md', 'a_20261207_v3.md', 'a_20261207_v2.md'];
  const r = P.pickLatest(files, '.md');
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].base, 'a_20261207_v3');
});

test('不同 base 各自保留，互不影响', () => {
  const files = [
    '甲_20261207_v1.md', '乙_20261208_v2.md', '丙_20261204_v1.md',
    '甲_20261207_v1.docx', // 扩展名不同，不应计入 .md
  ];
  const r = P.pickLatest(files, '.md');
  assert.equal(r.items.length, 3);
  assert.deepEqual(r.items.map((x) => x.base).sort(), ['丙_20261204_v1', '乙_20261208_v2', '甲_20261207_v1']);
});

test('README 等无版本号文件被排除', () => {
  const r = P.pickLatest(['README.md', '正式文档_20261207_v1.md'], '.md');
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].base, '正式文档_20261207_v1');
});

// ── 回退行为 ──────────────────────────────────────────────

test('非法模式回退默认并给出警告', () => {
  const r = P.pickLatest(['a_20261207_v1.md'], '.md', '^(((');
  assert.equal(r.ok, false);
  assert.ok(r.warning && r.warning.includes('回退'), '应说明已回退');
  // 回退后仍能正常挑出文档，不能因配置错就返回空
  assert.equal(r.items.length, 1);
});

test('自定义模式可覆盖默认', () => {
  // 只认 2026120 开头的日期（示例用，验证「模式真的生效」）
  const r = P.pickLatest(['a_20261207_v1.md', 'b_20251111_v1.md'], '.md', '^.+(?<date>2026120\\d)_v(?<ver>\\d+)$');
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].base, 'a_20261207_v1');
});

test('空模式视为未配置，走默认', () => {
  const r = P.pickLatest(['a_20261207_v1.md'], '.md', '');
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 1);
});

// ── 真实目录抽样 ──────────────────────────────────────────

test('真实 docs/ 目录：抽出的数量应显著多于单一日期后缀', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('../', import.meta.url));
  const docs = path.join(root, 'docs');
  if (!fs.existsSync(docs)) return; // 无 docs 目录时跳过

  const files = fs.readdirSync(docs);
  const picked = P.pickLatest(files, '.md');
  const legacy = files.filter((f) => f.endsWith('_20261207_v1.md')).length;

  assert.ok(picked.items.length > 0, '应至少抽出一份');
  assert.ok(picked.items.length >= legacy, '新模式不应少于旧后缀能覆盖的数量');
});

// ── 无版本文件（2026-12-09 新增能力）──────────────────────
// 背景：docs/ 下有 11 份在用文档没有 _YYYYMMDD_vN 后缀
// （phase1_architecture、需求纪要、使用说明 等），原先一律不匹配，
// 因此从未被体检覆盖。现改为：base 不含 8 位日期的无版本文件，
// 视为「无版本 v1」，日期由调用方提供。

test('无版本文件被纳入，日期取调用方提供的 mtime', () => {
  const files = ['phase1_architecture.md', '需求纪要.md'];
  const mtime = () => '20261205';
  const r = P.pickLatest(files, '.md', undefined, mtime);
  assert.equal(r.items.length, 2);
  assert.deepEqual(r.items.map((x) => x.base).sort(), ['phase1_architecture', '需求纪要']);
  assert.ok(r.items.every((x) => x.unversioned === true), '应标记 unversioned');
  assert.ok(r.items.every((x) => x.ver === 0), '无版本文件 ver 应为 0');
});

test('快照留档（SNAPSHOT_PATTERNS 白名单）仍被排除', () => {
  // 白名单形状：屏22_AI调用记录存档_<8位日期>-<时分秒>（历史导出的快照，非在用交付文档）
  const files = ['屏22_AI调用记录存档_20261206-154100.md', '正常文档.md'];
  const r = P.pickLatest(files, '.md', undefined, () => '20261205');
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].base, '正常文档');
});

test('同 base 时带版本文件优先于无版本文件', () => {
  // ver 0 天然让位于任何带版本文件
  const files = ['说明.md', '说明_20261210_v1.md'];
  const r = P.pickLatest(files, '.md', undefined, () => '20261205');
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].base, '说明_20261210_v1');
});

test('README 即使无版本也仍被排除', () => {
  const files = ['README.md', 'CHANGELOG.md', '正式文档.md'];
  const r = P.pickLatest(files, '.md', undefined, () => '20261205');
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].base, '正式文档');
});

test('不传 mtime 时无版本文件日期退为 00000000', () => {
  const r = P.pickLatest(['无版本.md'], '.md');
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].date, '00000000');
});
