/**
 * tests/test_cleanup_judgement_v2.mjs · 清理脚本判据的单元测试
 *
 * ## 为什么这个文件重要
 * 清理脚本会删真实云端数据。判据写错 = 误删业务数据，且不可逆。
 * 所以把四个判据函数单独测一遍：该删的必须命中，不该删的必须放过。
 *
 * 本文件**不碰任何真实数据**，只测纯函数。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAiPushedMessage, isAiWorkflowNotification, isAiAutoDailyArchive, isAiSummaryArchive,
} from '../scripts/cleanup_ai_workflow_20261209.mjs';

const AI_IDS = new Set(['gacct-aid-001', 'gacct-aib-001']);

/* ---------------- directMessages ---------------- */

test('组1-1 命中：systemGenerated === true', () => {
  assert.equal(isAiPushedMessage({ id: 'x', systemGenerated: true }), true);
});

test('组1-2 不命中：人工消息（无该字段）', () => {
  assert.equal(isAiPushedMessage({ id: 'x', content: '人工发的' }), false);
});

test('组1-3 不命中：systemGenerated 为假值或字符串', () => {
  // 目的：严格布尔。若写成 systemGenerated="true"（字符串）不该命中，
  // 否则一旦有人手工写入同名字符串字段就会误删。
  for (const v of [false, 0, '', 'true', 'yes', null, undefined]) {
    assert.equal(isAiPushedMessage({ id: 'x', systemGenerated: v }), false,
      `systemGenerated=${JSON.stringify(v)} 不应命中`);
  }
});

test('组1-4 不命中：null / 空对象', () => {
  assert.equal(isAiPushedMessage(null), false);
  assert.equal(isAiPushedMessage({}), false);
});

/* ---------------- notifications ---------------- */

test('组2-1 命中：type === AI_WORKFLOW', () => {
  assert.equal(isAiWorkflowNotification({ id: 'n', type: 'AI_WORKFLOW' }), true);
});

test('组2-2 不命中：其他 type', () => {
  for (const t of ['MESSAGE', 'CALL', 'SYSTEM', '', null]) {
    assert.equal(isAiWorkflowNotification({ id: 'n', type: t }), false);
  }
});

test('组2-3 不命中：大小写不同（严格匹配）', () => {
  assert.equal(isAiWorkflowNotification({ id: 'n', type: 'ai_workflow' }), false);
});

/* ---------------- dailyArchives ---------------- */

test('组3-1 命中：source === AI_DOC_AUTO', () => {
  assert.equal(isAiAutoDailyArchive({ id: 'd', source: 'AI_DOC_AUTO' }), true);
});

test('组3-2 不命中：人工归档（无 source）', () => {
  assert.equal(isAiAutoDailyArchive({ id: 'd', date: '2026-12-09' }), false);
});

test('组3-3 不命中：其他 source', () => {
  assert.equal(isAiAutoDailyArchive({ id: 'd', source: 'MANUAL' }), false);
});

/* ---------------- archives（双重校验） ---------------- */

test('组4-1 命中：title 前缀正确 且 createdBy 是 AI 账号', () => {
  assert.equal(
    isAiSummaryArchive({ title: 'AI 资料员每日汇总 · 2026-12-09', createdBy: 'gacct-aid-001' }, AI_IDS),
    true,
  );
});

test('组4-2 不命中：title 对但 createdBy 不是 AI 账号', () => {
  // 目的：这是最关键的一条。若有人手工建了同名档案（比如复制标题），
  // 只查 title 会误删。必须同时校验 createdBy。
  assert.equal(
    isAiSummaryArchive({ title: 'AI 资料员每日汇总 · 2026-12-09', createdBy: 'gacct-own-001' }, AI_IDS),
    false,
  );
});

test('组4-3 不命中：createdBy 为空', () => {
  assert.equal(isAiSummaryArchive({ title: 'AI 资料员每日汇总 · X', createdBy: '' }, AI_IDS), false);
  assert.equal(isAiSummaryArchive({ title: 'AI 资料员每日汇总 · X' }, AI_IDS), false);
});

test('组4-4 不命中：createdBy 是 AI 账号但 title 不符', () => {
  // 目的：AI 账号建的普通档案也不能删（AI 也会建别的档案）。
  for (const title of ['项目合同 · PG-001', 'AI 资料员每日汇总表', '前置 AI 资料员每日汇总']) {
    assert.equal(isAiSummaryArchive({ title, createdBy: 'gacct-aid-001' }, AI_IDS), false,
      `title=${title} 不应命中`);
  }
});

test('组4-5 不命中：AI 账号集合为空时一律不删', () => {
  assert.equal(
    isAiSummaryArchive({ title: 'AI 资料员每日汇总 · X', createdBy: 'gacct-aid-001' }, new Set()),
    false,
  );
});

test('组4-6 不命中：null / 非 Set 的 aiAccountIds', () => {
  assert.equal(isAiSummaryArchive(null, AI_IDS), false);
  assert.equal(isAiSummaryArchive({ title: 'AI 资料员每日汇总', createdBy: 'x' }, ['x']), false,
    '非 Set 时保守返回 false（宁可少删不可误删）');
});
