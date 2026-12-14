/**
 * tests/test_flow_gates_v2.mjs · 12 节点流程 C1~C8 硬门禁（产品 §6 / AC-09 / D-04）
 *
 * 主线（PG-001，依赖 node:test 文件内顺序执行）：
 *   C1（未业主总价确认不得发报价清单）→ C3（收件人限定）→ 顺序链不可跳步 →
 *   C4（未签署不得回传结算）→ C6（材料计划依赖施工计划）→ C2（未开工报告不得启动）
 * 辅线：C8（acceptance 仅 ADMIN 域）、跨组流程不可见、归口角色门禁。
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeEngine, req, login, artifactSnapshot, artifactRestore } from './helpers_v2.mjs';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

let engine, dataDir, snap;
let tAdmin, tOwner, tDesign, tSuper, tSupplier, tContractor, tSupplier2;
let quoteId;

before(() => {
  snap = artifactSnapshot();
  ({ engine, dataDir } = makeEngine('wb_v2_flow_'));
  tAdmin = login(engine, 'admin', ADMIN_PASSWORD);
  tOwner = login(engine, 'own001', DEMO_PASSWORD);
  tDesign = login(engine, 'des001', DEMO_PASSWORD);
  tSuper = login(engine, 'sup001', DEMO_PASSWORD);
  tSupplier = login(engine, 'mat001', DEMO_PASSWORD);
  tSupplier2 = login(engine, 'mat002', DEMO_PASSWORD); // PG-001 第二位指定供应商（非报价收件人）
  tContractor = login(engine, 'con001', DEMO_PASSWORD);
});

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  artifactRestore(snap);
});

const step = (token, stageKey, action = 'COMPLETE') =>
  req(engine, 'POST', '/api/flow/PG-001/step', { action, stageKey }, token, undefined, { 'idempotency-key': `step-${stageKey}-${action}` });

test('C1：未经业主总价确认（WF_05）不得发送工程量报价清单（WF_06）', () => {
  // 前置：PG-001 流程在 WF_01 之前（种子 currentOrder = 0）
  const early = req(engine, 'GET', '/api/flow/PG-001', undefined, tDesign, {});
  assert.equal(early.body.data.currentOrder, 0);

  const rejected = req(engine, 'POST', '/api/flow/quotes', {
    projectId: 'PG-001', toUserIds: ['gacct-mat-001'],
    items: [{ name: '瓷砖', spec: '750x1500', unit: '㎡', qty: 10, unitPrice: 268 }],
  }, tDesign, undefined, { 'idempotency-key': 'quote-c1-1' });
  assert.equal(rejected.status, 409, 'C1 门禁必须拒绝');
  assert.equal(rejected.body.errCode, 'FLOW_STAGE_NOT_READY');
  assert.ok(rejected.body.message.includes('C1'), `错误信息应指明 C1 门禁：${rejected.body.message}`);
  assert.equal(engine.d.quotes.length, 0, '被拒后不得产生报价单');
  assert.ok(engine.d.audit.some((a) => a.action === 'FLOW_GUARD_REJECT'), 'C1 拒绝须写审计留痕（AC-09）');

  // 顺序推进 WF_01~WF_04
  assert.equal(step(tOwner, 'WF_01_BUDGET_NEGOTIATION').status, 200);      // OWNER/DESIGN
  assert.equal(step(tDesign, 'WF_02_DRAWING_CONFIRMED').status, 200);      // DESIGN/OWNER
  assert.equal(step(tDesign, 'WF_03_SITE_INFO_SYNCED').status, 200);       // DESIGN/ADMIN
  assert.equal(step(tDesign, 'WF_04_BUDGET_TABLE_READY').status, 200);     // DESIGN
  // WF_05 业主总价确认：非归口角色（DESIGN）不得执行
  const wrongRole = step(tDesign, 'WF_05_OWNER_PRICE_CONFIRMED');
  assert.equal(wrongRole.status, 403);
  assert.equal(wrongRole.body.errCode, 'FLOW_STEP_FORBIDDEN');
  // OWNER 确认后 C1 解锁
  assert.equal(step(tOwner, 'WF_05_OWNER_PRICE_CONFIRMED').status, 200);
  const st = engine.d.flowStates.find((x) => x.projectId === 'PG-001');
  assert.ok(st.ownerPriceConfirmed && st.ownerPriceConfirmed.by === 'gacct-own-001', '总价确认凭证须带操作人');

  const ok = req(engine, 'POST', '/api/flow/quotes', {
    projectId: 'PG-001', toUserIds: ['gacct-mat-001'],
    items: [{ name: '瓷砖', spec: '750x1500', unit: '㎡', qty: 10, unitPrice: 268 }],
  }, tDesign, undefined, { 'idempotency-key': 'quote-c1-2' });
  assert.equal(ok.status, 200, `C1 满足后应可发送：${JSON.stringify(ok.body).slice(0, 200)}`);
  quoteId = ok.body.data.quote.id;
  assert.deepEqual(ok.body.data.quote.toUserIds, ['gacct-mat-001']);
  // 定向通知仅投递被指定收件人
  assert.ok(engine.d.notifications.some((n) => n.toUserId === 'gacct-mat-001' && n.refId === quoteId));
  assert.ok(!engine.d.notifications.some((n) => n.toUserId === 'gacct-mat-002' && n.refId === quoteId), '未指定成员不得收到通知');
});

test('C3：报价清单收件人必须是本组指定供应/施工成员（唯一指定、禁跨组/非成员/自己）', () => {
  const cross = req(engine, 'POST', '/api/flow/quotes', {
    projectId: 'PG-001', toUserIds: ['gacct-own-026'], items: [{ name: 'x', qty: 1, unitPrice: 1 }],
  }, tDesign, undefined, { 'idempotency-key': 'quote-c3-1' });
  assert.equal(cross.status, 403);
  assert.equal(cross.body.errCode, 'NOT_GROUP_MEMBER');

  const notMember = req(engine, 'POST', '/api/flow/quotes', {
    projectId: 'PG-001', toUserIds: ['gacct-mat-003'], items: [{ name: 'x', qty: 1, unitPrice: 1 }],
  }, tDesign, undefined, { 'idempotency-key': 'quote-c3-2' });
  assert.equal(notMember.status, 403);
  assert.equal(notMember.body.errCode, 'NOT_GROUP_MEMBER');

  const self = req(engine, 'POST', '/api/flow/quotes', {
    projectId: 'PG-001', toUserIds: ['gacct-des-001'], items: [{ name: 'x', qty: 1, unitPrice: 1 }],
  }, tDesign, undefined, { 'idempotency-key': 'quote-c3-3' });
  assert.equal(self.status, 400);
  assert.equal(self.body.errCode, 'SELF_MESSAGE_FORBIDDEN');

  // 非设计/管理员不得发送报价清单
  const wrongRole = req(engine, 'POST', '/api/flow/quotes', {
    projectId: 'PG-001', toUserIds: ['gacct-mat-001'], items: [{ name: 'x', qty: 1, unitPrice: 1 }],
  }, tOwner, undefined, { 'idempotency-key': 'quote-c3-4' });
  assert.equal(wrongRole.status, 403);
  assert.equal(wrongRole.body.errCode, 'FLOW_STEP_FORBIDDEN');

  // 兼容收件人登录名（前端链路）：mat002 → gacct-mat-002
  const byName = req(engine, 'POST', '/api/flow/quotes', {
    projectId: 'PG-001', toUserIds: ['mat002'], items: [{ name: 'y', qty: 2, unitPrice: 2 }],
  }, tDesign, undefined, { 'idempotency-key': 'quote-c3-5' });
  assert.equal(byName.status, 200);
  assert.deepEqual(byName.body.data.quote.toUserIds, ['gacct-mat-002'], '登录名应解析为本组指定成员 userId');
});

test('顺序链不可跳步：非 currentOrder+1 的迁移被 409 拒绝', () => {
  // 报价发送后 currentOrder = 6（WF_06）；直接跳 WF_08 被拒
  const jump = step(tSupplier, 'WF_08_CONTRACT_SIGNED');
  assert.equal(jump.status, 409);
  assert.equal(jump.body.errCode, 'FLOW_STAGE_NOT_READY');
  assert.ok(jump.body.message.includes('跳步'));
  // 正常推进 WF_07（SUPPLIER/CONTRACTOR/OWNER 归口）
  assert.equal(step(tSupplier, 'WF_07_NEGOTIATING').status, 200);
});

test('C4：报价确定/合同签署（WF_08）未达成，不得回传结算（S-07）', () => {
  // 供应商创建材料合同（T-13：SUPPLIER 可写 material_contract）
  const created = req(engine, 'POST', '/api/flow/contracts', {
    projectId: 'PG-001', type: 'material_contract', title: 'QA材料合同',
  }, tSupplier, undefined, { 'idempotency-key': 'ctr-c4-1' });
  assert.equal(created.status, 200, JSON.stringify(created.body).slice(0, 200));
  const contractId = created.body.data.contract.id;

  // 未签署先回传 → C4 拒绝
  const early = req(engine, 'POST', `/api/flow/contracts/${contractId}/return`, { fileIds: [] }, tSupplier, undefined, { 'idempotency-key': 'ctr-c4-2' });
  assert.equal(early.status, 409);
  assert.equal(early.body.errCode, 'FLOW_STAGE_NOT_READY');
  assert.ok(early.body.message.includes('C4'));

  // D-S1：材料合同是两方合同（OWNER + SUPPLIER），/sign 只补「调用者本人席位」这一签。
  // 先由业主走逐方签署接口登记 OWNER 席位，供应商的 /sign 才凑得齐应签方（否则 409 SIGNERS_INCOMPLETE）。
  const ownerSig = req(engine, 'POST', `/api/v2/contracts/${contractId}/signature`,
    { signerRole: 'OWNER' }, tOwner, undefined, { 'idempotency-key': 'ctr-c4-3a' });
  assert.equal(ownerSig.status, 200, JSON.stringify(ownerSig.body).slice(0, 200));

  // 签署 → 触发 WF_08 + 同步写 9 类档案
  const signed = req(engine, 'POST', `/api/flow/contracts/${contractId}/sign`, { signed: true }, tSupplier, undefined, { 'idempotency-key': 'ctr-c4-3' });
  assert.equal(signed.status, 200);
  assert.equal(signed.body.data.contract.status, 'SIGNED');
  assert.ok(signed.body.data.contract.signedAt, '签署须带时间戳');
  assert.ok(signed.body.data.archiveId, '签署应同步归档 material_contract');
  const arc = engine.d.archives.find((a) => a.id === signed.body.data.archiveId);
  assert.ok(arc && arc.type === 'material_contract' && arc.projectId === 'PG-001');

  // 签署后回传 → 通过
  const returned = req(engine, 'POST', `/api/flow/contracts/${contractId}/return`, { fileIds: [] }, tSupplier, undefined, { 'idempotency-key': 'ctr-c4-4' });
  assert.equal(returned.status, 200);
  assert.equal(returned.body.data.contract.status, 'RETURNED');
  // 流程视图：WF_09 已达成
  const view = req(engine, 'GET', '/api/flow/PG-001', undefined, tSupplier, {});
  assert.equal(view.body.data.currentStage, 'WF_09_SETTLEMENT_RETURNED');
});

test('C6：材料计划表依赖 WF_10 施工计划表；S-08/S-09 归口 CONTRACTOR', () => {
  // WF_10 步骤未完成前，材料计划被 C6 拒绝
  const early = req(engine, 'POST', '/api/flow/plans', {
    projectId: 'PG-001', kind: 'MATERIAL_PLAN', title: 'QA材料计划',
  }, tContractor, undefined, { 'idempotency-key': 'plan-c6-1' });
  assert.equal(early.status, 409);
  assert.equal(early.body.errCode, 'FLOW_STAGE_NOT_READY');
  assert.ok(early.body.message.includes('C6'));

  // 监理不得编写施工计划（归口角色门禁，D-06：S-08 由 CONTRACTOR 发起）
  const wrongRole = req(engine, 'POST', '/api/flow/plans', {
    projectId: 'PG-001', kind: 'CONSTRUCTION_SCHEDULE', title: 'QA施工计划',
  }, tSuper, undefined, { 'idempotency-key': 'plan-c6-2' });
  assert.equal(wrongRole.status, 403);
  assert.equal(wrongRole.body.errCode, 'FLOW_STEP_FORBIDDEN');

  // 施工人员推进 WF_10（C6 前置 = S-02 图纸已确认，前面已完成）
  assert.equal(step(tContractor, 'WF_10_PLAN_READY').status, 200);
  const ok = req(engine, 'POST', '/api/flow/plans', {
    projectId: 'PG-001', kind: 'MATERIAL_PLAN', title: 'QA材料计划',
  }, tContractor, undefined, { 'idempotency-key': 'plan-c6-3' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.plan.kind, 'MATERIAL_PLAN');
  assert.equal(step(tContractor, 'WF_11_MATERIAL_PLAN_READY').status, 200);
});

test('C2：未形成开工报告（WF_12）不得启动工程 / DRAFT→ACTIVE', () => {
  // 无 START_REPORT：flow/start 拒绝
  const noReport = req(engine, 'POST', '/api/flow/start', { projectId: 'PG-001', confirm: 'START' }, tAdmin);
  assert.equal(noReport.status, 409);
  assert.equal(noReport.body.errCode, 'FLOW_STAGE_NOT_READY');
  assert.ok(noReport.body.message.includes('C2'));
  // 无 START_REPORT：WF_12 步骤被 C2 拒绝
  const stepDenied = step(tContractor, 'WF_12_START_REPORT_READY');
  assert.equal(stepDenied.status, 409);
  assert.ok(stepDenied.body.message.includes('C2'));

  // 非施工/管理员不得汇总开工报告
  const wrongRole = req(engine, 'POST', '/api/flow/plans', {
    projectId: 'PG-001', kind: 'START_REPORT', title: 'QA开工报告',
  }, tSuper, undefined, { 'idempotency-key': 'plan-c2-1' });
  assert.equal(wrongRole.status, 403);
  assert.equal(wrongRole.body.errCode, 'FLOW_STEP_FORBIDDEN');

  // 施工人员形成开工报告 → WF_12 可完成 → flow/start 通过
  const report = req(engine, 'POST', '/api/flow/plans', {
    projectId: 'PG-001', kind: 'START_REPORT', title: 'QA开工报告',
  }, tContractor, undefined, { 'idempotency-key': 'plan-c2-2' });
  assert.equal(report.status, 200);
  const done = step(tContractor, 'WF_12_START_REPORT_READY');
  assert.equal(done.status, 200);
  assert.equal(done.body.data.flowCompleted, true, '12 子状态全部达成');

  // 非管理员 start 不推进主状态
  const byContractor = req(engine, 'POST', '/api/flow/start', { projectId: 'PG-001', confirm: 'START' }, tContractor);
  assert.equal(byContractor.status, 200);
  assert.equal(byContractor.body.data.transitioned, false, '仅管理员可推进项目主状态');
  assert.equal(byContractor.body.data.transitionPending, true);

  const started = req(engine, 'POST', '/api/flow/start', { projectId: 'PG-001', confirm: 'START' }, tAdmin);
  assert.equal(started.status, 200);
  assert.ok(started.body.data.startReport.id, '开工报告存在且带 id');
  assert.equal(started.body.data.startReport.id, report.body.data.plan.id);
});

test('C8：acceptance 竣工验收单动作仅 ADMIN 域（业务角色写 403）', () => {
  for (const t of [tOwner, tDesign, tSuper, tSupplier, tContractor]) {
    const r = req(engine, 'POST', '/api/archives', {
      projectId: 'PG-001', type: 'acceptance', title: 'QA竣工验收单',
    }, t, undefined, { 'idempotency-key': `c8-${t.length}` });
    assert.equal(r.status, 403, 'acceptance 写仅 ADMIN');
    assert.equal(r.body.errCode, 'PERMISSION_DENIED');
  }
  const adminOk = req(engine, 'POST', '/api/archives', {
    projectId: 'PG-001', type: 'acceptance', title: 'QA竣工验收单',
  }, tAdmin, undefined, { 'idempotency-key': 'c8-admin' });
  assert.equal(adminOk.status, 200);
});

test('跨组不可见：非本组指定成员访问流程视图 403（第 15 条）', () => {
  const tOutsider = login(engine, 'own026', DEMO_PASSWORD); // PG-026 业主
  const r = req(engine, 'GET', '/api/flow/PG-001', undefined, tOutsider, {});
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'NOT_GROUP_MEMBER');
  const stepDenied = req(engine, 'POST', '/api/flow/PG-001/step', { action: 'COMPLETE', stageKey: 'WF_01_BUDGET_NEGOTIATION' }, tOutsider);
  assert.equal(stepDenied.status, 403);
});
