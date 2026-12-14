/**
 * tests/test_ai_doc_scope_v2.mjs · AI 资料员职责边界与权限链路
 *
 * ## 为什么需要这个文件
 * 改动前 AI_DOC 的权限链路是**断的**：
 *   · 窗口层 WINDOW_MATRIX  → 5 列全 'w'   ✓
 *   · 席位层 designatedIds  → 含 aiDocIds  ✓
 *   · 读层  ARCHIVE_MATRIX  → 8 类全 'r'   ✓
 *   · 写层  ARCHIVE_WRITE_ROLES → 全表无 AI_DOC  ✗  ← 断在这里
 * 结果：AI 资料员在界面上有窗口、在席位里有身份，但任何档案写操作都 403。
 *
 * 本文件同时守两件事：
 *   ① 该给的给了（4 类文书可写、归档可用、拟稿可用）
 *   ② 不该给的一个没给（预算/结算/项目合同/验收单全部拒绝，金额不可见）
 *
 * ## 职责边界（设计依据见 docs/AI角色职责边界与实现说明_20261209_v1.md）
 *   AI 预算员 = 算钱（初估 / 出稿 / 拆清单）
 *   AI 资料员 = 管文书（拟合同稿 / 归集资料 / 归档）—— **不看钱**
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OpsEngine } from '../shared/engine.js';
import {
  canWriteArchive, canArchive, shapeRecord,
} from '../shared/auth.js';
import { DEMO_PASSWORD } from '../shared/demo_credentials.mjs';

const NOW = '2026-12-09T10:00:00.000Z';
const DEMO_PW = DEMO_PASSWORD;
let engine;
let dataDir;
let tDoc;   // aid001 的 token
let tBgt;   // aib001 的 token

const req = (method, p, body, token) => engine.request({
  method, path: p, body: body || {},
  headers: token ? { authorization: 'Bearer ' + token } : {},
});

before(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_aidoc_'));
  engine = new OpsEngine({ dataDir, now: () => NOW });
  const rDoc = req('POST', '/api/auth/login', { username: 'aid001', password: DEMO_PW });
  const rBgt = req('POST', '/api/auth/login', { username: 'aib001', password: DEMO_PW });
  assert.equal(rDoc.status, 200, 'aid001 应能登录');
  assert.equal(rBgt.status, 200, 'aib001 应能登录');
  tDoc = rDoc.body.data.token;
  tBgt = rBgt.body.data.token;
});

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});


/* ==========================================================================
 * 组 1 · 权限表静态契约
 * ======================================================================== */

test('组1-1 AI_DOC 可写四类文书', () => {
  // 目的：这是本次修复的核心。缺任何一类都会让对应职责失效。
  for (const type of ['material_contract', 'labor_agreement', 'drawings', 'documents']) {
    assert.equal(canWriteArchive('AI_DOC', type), true, `AI_DOC 应可写 ${type}`);
  }
});

test('组1-2 AI_DOC 不可写预算/结算/项目合同/验收单', () => {
  // 目的：职责边界。这些类型分别属于 AI 预算员（budget）、
  // 供应商与施工（settlement）、业主（project_contract）、ADMIN（acceptance）。
  for (const type of ['budget', 'settlement', 'project_contract', 'warranty', 'acceptance']) {
    assert.equal(canWriteArchive('AI_DOC', type), false, `AI_DOC 不应可写 ${type}`);
  }
});

test('组1-3 写权限必须 ⊆ 读权限（W2 前置校验）', () => {
  // 目的：canWriteArchive 首行强制「写 ⊆ 读」。若某类给了写却没给读，
  // 函数会静默返回 false —— 那样测试看起来"通过"但功能是坏的。
  // 这里显式验证：四类可写的类型，读权限也必须为 'r'。
  for (const type of ['material_contract', 'labor_agreement', 'drawings', 'documents']) {
    assert.equal(canArchive('AI_DOC', type), true, `AI_DOC 应可读 ${type}（写的前提）`);
  }
});

test('组1-4 AI_DOC 读金额类档案时金额被裁空（AI_BUDGET 能看到）', () => {
  // 目的：Spec B §六 明写「AI 资料员不看钱」——这是两个角色最根本的分野。
  //
  // 【为什么用 shapeRecord 而不是 canMoneyArchive】后者是模块私有函数、未导出。
  // 通过 shapeRecord('archives', row, role) 的实际输出验证，比断言内部函数更可靠：
  // 它测的是「前端真正拿到的数据」，而不是「某个判断函数返回什么」。
  const row = {
    id: 'arc-x', projectId: 'PG-001', type: 'material_contract',
    title: '测试合同', amount: 123456, planned: 100, actual: 200, unitPrice: 50,
  };
  const asDoc = shapeRecord('archives', { ...row }, 'AI_DOC');
  assert.ok(asDoc, 'AI_DOC 应能读到该类档案（有读权限）');
  assert.equal(asDoc.amount, null, 'AI_DOC 不应看到金额');
  assert.equal(asDoc.unitPrice, null, 'AI_DOC 不应看到单价');
  assert.equal(asDoc.masked, true, '应标记为已脱敏');

  const asBgt = shapeRecord('archives', { ...row }, 'AI_BUDGET');
  assert.ok(asBgt, 'AI_BUDGET 应能读到该类档案');
  assert.equal(asBgt.amount, 123456, 'AI_BUDGET 应能看到金额');
});

test('组1-5 AI_BUDGET 不写任何档案（只管算，不管文书）', () => {
  // 目的：反向边界。AI 预算员有金额可见性，但不该写档案——
  // 写档案是 AI 资料员的活。
  for (const type of ['material_contract', 'labor_agreement', 'drawings', 'documents',
                      'budget', 'settlement']) {
    assert.equal(canWriteArchive('AI_BUDGET', type), false, `AI_BUDGET 不应可写 ${type}`);
  }
});


/* ==========================================================================
 * 组 2 · 归档职责（端到端）
 * ======================================================================== */

test('组2-1 AI_DOC 可归档 documents 类档案', () => {
  const arc = (engine.d.archives || []).find(
    (x) => x.projectId === 'PG-001' && x.type === 'documents' && !x.deletedAt,
  );
  assert.ok(arc, 'PG-001 应有 documents 类档案');

  const r = req('POST', `/api/archives/${arc.id}/archive`, { note: 'AI 资料员归档' }, tDoc);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.item.status, 'ARCHIVED', '状态应变为 ARCHIVED');
});

test('组2-2 归档会写备份记录（backupJobs）', () => {
  // 目的：归档不只是改状态，还要留备份痕迹（可追溯）。
  const before = (engine.d.backupJobs || []).length;
  const arc = (engine.d.archives || []).find(
    (x) => x.projectId === 'PG-001' && x.type === 'drawings' && !x.deletedAt && x.status !== 'SEALED',
  );
  if (!arc) return; // 无可用档案时跳过（不伪造）
  const r = req('POST', `/api/archives/${arc.id}/archive`, {}, tDoc);
  assert.equal(r.status, 200);
  const after = (engine.d.backupJobs || []).length;
  assert.equal(after, before + 1, '应新增一条备份作业');
});

test('组2-3 归档不存在的档案 → 404', () => {
  const r = req('POST', '/api/archives/arc-not-exist/archive', {}, tDoc);
  assert.equal(r.status, 404);
  assert.equal(r.body.errCode, 'NOT_FOUND');
});


/* ==========================================================================
 * 组 3 · 拟稿职责（端到端）
 * ======================================================================== */

test('组3-1 AI_DOC 可创建材料合同草稿', () => {
  const r = req('POST', '/api/flow/contracts',
    { projectId: 'PG-001', type: 'material_contract', title: 'AI 拟稿 · 材料合同' }, tDoc);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.contract.status, 'DRAFT', '新建合同应为 DRAFT');
  assert.equal(r.body.data.contract.type, 'material_contract');
});

test('组3-2 AI_DOC 可创建劳务协议草稿', () => {
  const r = req('POST', '/api/flow/contracts',
    { projectId: 'PG-001', type: 'labor_agreement', title: 'AI 拟稿 · 劳务协议' }, tDoc);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.contract.type, 'labor_agreement');
});

test('组3-3 AI_DOC 不可创建项目合同（越权应拒）', () => {
  // 目的：项目合同由业主签，AI 资料员只拟材料/劳务两类。
  const r = req('POST', '/api/flow/contracts',
    { projectId: 'PG-001', type: 'project_contract', title: '越权测试' }, tDoc);
  assert.equal(r.status, 403, '应被拒绝');
  assert.equal(r.body.errCode, 'PERMISSION_DENIED');
});

test('组3-4 创建合同缺必填字段 → 400', () => {
  // 目的：输入校验。缺 projectId / type / title 任一都应 400 而非 500。
  for (const body of [
    { type: 'material_contract', title: 'x' },              // 缺 projectId
    { projectId: 'PG-001', title: 'x' },                     // 缺 type
    { projectId: 'PG-001', type: 'material_contract' },      // 缺 title
  ]) {
    const r = req('POST', '/api/flow/contracts', body, tDoc);
    assert.equal(r.status, 400, `缺字段应 400，实得 ${r.status}`);
    assert.equal(r.body.errCode, 'MISSING_FIELD');
  }
});

test('组3-5 创建合同 type 不合法 → 400', () => {
  const r = req('POST', '/api/flow/contracts',
    { projectId: 'PG-001', type: 'not_a_contract', title: 'x' }, tDoc);
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'INVALID_FLOW_ACTION');
});


/* ==========================================================================
 * 组 4 · 跨角色越权（AI 资料员不该做的事）
 * ======================================================================== */

test('组4-1 AI_DOC 不能发起预算初估（那是 AI 预算员/设计的活）', () => {
  // 目的：初估的判据是席位 aiBudgetIds，AI_DOC 不在其中。
  const r = req('POST', '/api/v2/budget/window/PG-001/estimate', {}, tDoc);
  assert.equal(r.status, 403, '应被拒绝');
  // 允许两种拒绝码：席位不符（ESTIMATE_FORBIDDEN）或窗口状态
  assert.ok(
    ['ESTIMATE_FORBIDDEN', 'PERMISSION_DENIED', 'WINDOW_LOCKED'].includes(r.body.errCode),
    `应被拒绝，实得 ${r.body.errCode}`,
  );
});

test('组4-2 AI_BUDGET 不能创建材料合同（那是 AI 资料员的活）', () => {
  // 目的：反向边界，与组3-1 对称。
  const r = req('POST', '/api/flow/contracts',
    { projectId: 'PG-001', type: 'material_contract', title: '越权测试' }, tBgt);
  assert.equal(r.status, 403, '应被拒绝');
});

test('组4-3 AI_DOC 不能归档已封存档案（409）', () => {
  // 目的：边界状态。已封存是终态，不可再归档。
  const sealed = (engine.d.archives || []).find(
    (x) => x.projectId === 'PG-001' && x.type === 'documents' && x.status === 'SEALED' && !x.deletedAt,
  );
  if (!sealed) return; // 种子里无封存档案时跳过
  const r = req('POST', `/api/archives/${sealed.id}/archive`, {}, tDoc);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'INVALID_ARCHIVE_STATE');
});
