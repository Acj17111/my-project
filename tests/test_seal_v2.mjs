/**
 * tests/test_seal_v2.mjs · 封存候选扫描（D-10）+ 封存顺序事务（A7 / AC-08 / T-05）
 *
 * D-10 断言口径（以 docs/phase1_decisions.md D-10 第 5 点裁决定论为准，2026-11-13）：
 *  - 扫描主体 = d.groups（30 条）；主源 = groups.completedAt，flowStates 仅在组无
 *    completedAt 时作 fallback（EP-86 双写上线前存量数据兜底，是特性不是缺陷）；
 *  - 三分支（team-lead 裁决）：
 *    ① groups.completedAt 满 3 个月 → 该组进候选（主源正向）；
 *    ② groups.completedAt 为空、flowStates.completedAt 满 3 个月 → 该组仍进候选（fallback 正向）；
 *    ③ 两字段皆无 → 不入候选（唯一负向对照）；
 *  - S3 冲突样例（保留）：groups.completedAt 未满 3 个月、flowStates.completedAt 满 3 个月
 *    → flowStates 不得覆盖主源，不进入候选；
 *  - scanned === 30（只证明遍历）；候选不串组。
 *
 * 封存顺序事务断言：资格+二次确认 → 落包回读校验 → 审计（fail-closed 不清空）→
 * 按 projectId 隔离清空 → 封存索引落盘 → 二次封存幂等（409）。
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeEngine, req, login, artifactSnapshot, artifactRestore, ROOT } from './helpers_v2.mjs';
import { scanSealCandidates } from '../shared/flow.js';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

// 固定时间基准：竣工 2026-07-01 + 3 个月 = 2026-10-01 ≤ NOW → 满期；
// 未满期样例 2026-11-06 + 3 个月 = 2027-02-06 > NOW。
const NOW = () => '2026-11-13T10:00:00.000Z';
const ELIGIBLE_AT = '2026-07-01T00:00:00.000Z';   // 满 3 个月（135 天前）
const RECENT_AT = '2026-11-06T00:00:00.000Z';     // 未满 3 个月（7 天前）

let engine, dataDir, snap, tAdmin, tOwner88;

const group = (code) => engine.d.groups.find((g) => g.code === code);
const flowState = (code) => engine.d.flowStates.find((s) => s.projectId === code);

before(() => {
  snap = artifactSnapshot();
  ({ engine, dataDir } = makeEngine('wb_v2_seal_', NOW));
  tAdmin = login(engine, 'admin', ADMIN_PASSWORD);
  tOwner88 = login(engine, 'own028', DEMO_PASSWORD);
});

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  artifactRestore(snap);
});

test('D-10 S1：groups.completedAt 满 3 个月而 flowStates 无 completedAt → 能扫出（真值源生效）', () => {
  group('PG-001').completedAt = ELIGIBLE_AT; // flowStates.completedAt 保持种子 null
  assert.equal(flowState('PG-001').completedAt, null, '前置：flowStates 无 completedAt');
  const candidates = scanSealCandidates(engine.d, NOW());
  assert.ok(candidates.includes('PG-001'), `S1 组必须被扫出，实得 ${JSON.stringify(candidates)}`);
});

test('D-10 分支②③+S3：fallback 正向、双无负向、flowStates 不覆盖主源', () => {
  // S3（主源优先/防覆盖）：groups.completedAt 未满 3 个月、flowStates.completedAt 满 3 个月
  // → flowStates 不得覆盖 groups 主源，该组不得进入候选。
  group('PG-003').completedAt = RECENT_AT;
  flowState('PG-003').completedAt = ELIGIBLE_AT;
  // 分支②（fallback 正向，D-10 第 5 点裁决：EP-86 双写上线前存量数据兜底，特性而非缺陷）：
  // groups 无 completedAt、flowStates 满 3 个月 → 该组仍进候选。
  flowState('PG-002').completedAt = ELIGIBLE_AT;
  assert.equal(group('PG-002').completedAt ?? null, null, '前置：groups 无 completedAt');
  // 分支③（唯一负向对照）：两字段皆无 → 不入候选（PG-004 保持种子双 null）。
  assert.equal(group('PG-004').completedAt ?? null, null, '前置：PG-004 groups 无 completedAt');
  assert.equal(flowState('PG-004').completedAt ?? null, null, '前置：PG-004 flowStates 无 completedAt');
  const candidates = scanSealCandidates(engine.d, NOW());
  assert.ok(!candidates.includes('PG-003'),
    `D-10 主源裁决：groups 未满 3 个月时 flowStates 不得覆盖主源（S3），实得 ${JSON.stringify(candidates)}`);
  assert.ok(candidates.includes('PG-002'),
    `D-10 第 5 点 fallback（防旧数据）：flowStates-only 组经 fallback 进入候选，实得 ${JSON.stringify(candidates)}`);
  assert.ok(!candidates.includes('PG-004'),
    `D-10 分支③：两字段皆无的组不得进入候选，实得 ${JSON.stringify(candidates)}`);
});

test('D-10：扫描主体 = 30 组（scanned===30），候选精确且不串组', () => {
  const r = req(engine, 'POST', '/api/admin/archive/scan', { dryRun: true }, tAdmin);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.scanned, 30, 'scanned===30 只证明遍历了 30 个 v2 组');
  // PG-001 = groups 真值源样例；PG-002 = fallback 样例；其余 88 组无任何计时，不得串入
  assert.deepEqual(r.body.data.candidates, ['PG-001', 'PG-002'],
    `候选应精确为两个构造样例且不串组，实得 ${JSON.stringify(r.body.data.candidates)}`);
  assert.deepEqual(r.body.data.sealed, [], 'dryRun 不得产生封存');
  // 非 ADMIN 不得扫描
  const denied = req(engine, 'POST', '/api/admin/archive/scan', { dryRun: true }, tOwner88);
  assert.equal(denied.status, 403);
  assert.equal(denied.body.errCode, 'ADMIN_ONLY');
});

test('封存预览 dry-run：资格字段取 groups.completedAt，不执行任何写操作', () => {
  const r = req(engine, 'POST', '/api/archive/seal/preview', { projectId: 'PG-001' }, tAdmin);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.eligible, true);
  assert.equal(r.body.data.completedAt, ELIGIBLE_AT, 'completedAt 应取 groups.completedAt（组级真值源）');
  assert.equal(r.body.data.eligibleAt, '2026-10-01T00:00:00.000Z');
  assert.ok(r.body.data.notice.includes('dry-run'));
  const notYet = req(engine, 'POST', '/api/archive/seal/preview', { projectId: 'PG-003' }, tAdmin);
  assert.equal(notYet.body.data.eligible, false, 'groups 未满 3 个月 → 不可封存');
  assert.equal(notYet.body.data.reason, 'NOT_YET_3_MONTHS');
  const noTime = req(engine, 'POST', '/api/archive/seal/preview', { projectId: 'PG-004' }, tAdmin);
  assert.equal(noTime.body.data.reason, 'NO_COMPLETED_AT', '无组级竣工计时 → 不可封存');
  const denied = req(engine, 'POST', '/api/archive/seal/preview', { projectId: 'PG-001' }, tOwner88);
  assert.equal(denied.status, 403);
  assert.equal(denied.body.errCode, 'ADMIN_ONLY');
});

test('封存顺序事务：落包 → 审计 → 按 projectId 隔离清空 → 索引落盘（PG-028）', () => {
  // 造数：PG-028 满期 + 各集合业务数据
  group('PG-028').completedAt = ELIGIBLE_AT;
  // 私信（自动进 directMessages/notifications/dailyArchives）
  const dm = req(engine, 'POST', '/api/dm/messages', {
    projectId: 'PG-028', toUserId: 'gacct-des-008', content: 'QA封存前私信 13800002222',
  }, tOwner88, undefined, { 'idempotency-key': 'seal-dm-1' });
  assert.equal(dm.status, 200, JSON.stringify(dm.body).slice(0, 200));
  // 施工计划（plans）
  const tCon88 = login(engine, 'con005', DEMO_PASSWORD); // PG-028 指定施工人员
  const plan = req(engine, 'POST', '/api/flow/plans', {
    projectId: 'PG-028', kind: 'CONSTRUCTION_SCHEDULE', title: 'QA施工计划',
  }, tCon88, undefined, { 'idempotency-key': 'seal-plan-1' });
  assert.equal(plan.status, 200);
  // 流程节点（flowSteps）
  const step = req(engine, 'POST', '/api/flow/PG-028/step', { action: 'COMPLETE', stageKey: 'WF_01_BUDGET_NEGOTIATION' }, tOwner88);
  assert.equal(step.status, 200);
  // 客服工单（serviceChats）
  const chat = req(engine, 'POST', '/api/service/chat', { projectId: 'PG-028', content: 'QA封存前客服' }, tOwner88);
  assert.equal(chat.status, 200);
  // quotes / contracts / calls / attachments 直接注入元数据（封存清空按集合扫描）
  engine.d.quotes.push({ id: 'quo-qa-088', projectId: 'PG-028', from: 'gacct-own-028', toUserIds: ['gacct-mat-005'], items: [], status: 'SENT' });
  engine.d.contracts.push({ id: 'ctr-qa-088', projectId: 'PG-028', type: 'material_contract', title: 'QA合同', status: 'DRAFT', fileIds: [] });
  engine.d.calls.push({ id: 'cal-qa-088', projectId: 'PG-028', from: 'gacct-own-028', to: 'gacct-des-008', kind: 'SUMMON' });
  engine.d.attachments.push({ id: 'att-qa-088', projectId: 'PG-028', ownerId: 'gacct-own-028', diskKey: 'qa-only.meta', category: 'DOC', refType: null, refId: null });
  engine.buildRuntimeIndex();

  const countsBefore = engine.wouldClearCounts('PG-028');
  assert.ok(countsBefore.archives >= 9, '封存前 PG-028 应有 9 类种子档案');
  assert.ok(countsBefore.directMessages >= 1 && countsBefore.plans >= 1 && countsBefore.flowSteps >= 1
    && countsBefore.quotes >= 1 && countsBefore.contracts >= 1
    && countsBefore.calls >= 1 && countsBefore.attachments >= 1, `封存前各集合应有数据：${JSON.stringify(countsBefore)}`);
  // QA-F02 已修复（backend）：POST /api/service/chat 落库行补 projectId，
  // SEAL_COLLECTIONS 按 projectId 过滤可计入封存（msg+bot 两行）。
  assert.equal(countsBefore.serviceChats, 2, 'QA-F02 修复：serviceChats 行带 projectId，计入封存清空（msg+bot）');
  const pg001ArchivesBefore = engine.d.archives.filter((x) => x.projectId === 'PG-001').length;

  // 无二次确认 → 400
  const noConfirm = req(engine, 'POST', '/api/archive/seal', { projectId: 'PG-028' }, tAdmin);
  assert.equal(noConfirm.status, 400);
  assert.equal(noConfirm.body.errCode, 'CONFIRM_REQUIRED');
  // 非 ADMIN → 403
  const notAdmin = req(engine, 'POST', '/api/archive/seal', { projectId: 'PG-028', confirm: 'SEAL' }, tOwner88);
  assert.equal(notAdmin.status, 403);
  assert.equal(notAdmin.body.errCode, 'ADMIN_ONLY');
  // 未满期 → 409
  const notEligible = req(engine, 'POST', '/api/archive/seal', { projectId: 'PG-026', confirm: 'SEAL' }, tAdmin);
  assert.equal(notEligible.status, 409);
  assert.equal(notEligible.body.errCode, 'SEAL_NOT_ELIGIBLE');

  // 正式封存
  const seal = req(engine, 'POST', '/api/archive/seal', { projectId: 'PG-028', confirm: 'SEAL' }, tAdmin);
  assert.equal(seal.status, 200, JSON.stringify(seal.body).slice(0, 400));
  const sealData = seal.body.data.seal;
  assert.ok(sealData.itemCount >= 15, `封存包应含该项目全部资料，实得 itemCount=${sealData.itemCount}`);
  assert.ok(sealData.manifestKey && sealData.manifestKey.startsWith('PG-028/'));
  assert.equal(seal.body.data.cleared.archives, countsBefore.archives, '清空条数应与封存前一致');
  assert.equal(seal.body.data.cleared.serviceChats, countsBefore.serviceChats,
    'QA-F02 验证：带 projectId 的工单行应随封存清空（msg+bot）');

  // 落盘校验：append-only 封存包真实存在且可回读
  const manifestPath = path.join(ROOT, 'archive', 'sealed', 'PG-028', sealData.id, 'manifest.json');
  assert.ok(fs.existsSync(manifestPath), `封存包应落盘：${manifestPath}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.projectId, 'PG-028');
  assert.equal(manifest.appendOnly, true);
  assert.equal(manifest.itemCount, sealData.itemCount);
  assert.equal(manifest.uploadedToCloud, false, '未真实上云（D-07）');
  assert.equal(manifest.collections.serviceChats.length, countsBefore.serviceChats,
    'QA-F02 验证：封存包 manifest.collections 应计入 serviceChats 行');

  // 隔离清空：仅 PG-028 清空，其他组不动
  const of = (col, code) => engine.d[col].filter((x) => x && (x.projectId === code || x.projectCode === code)).length;
  for (const col of ['archives', 'attachments', 'dailyArchives', 'directMessages', 'notifications', 'calls', 'serviceChats', 'quotes', 'contracts', 'plans', 'flowSteps']) {
    assert.equal(of(col, 'PG-028'), 0, `封存后 ${col} 中 PG-028 数据应清空`);
  }
  assert.equal(engine.d.archives.filter((x) => x.projectId === 'PG-001').length, pg001ArchivesBefore, 'PG-001 档案不受影响（不串组）');
  // flowStates / groups 保留（索引与计时留痕）
  assert.ok(flowState('PG-028'), 'flowStates 保留作为留痕');
  assert.ok(group('PG-028').sealedAt && group('PG-028').sealedPackageId, 'groups 回写封存索引字段');

  // 封存索引
  assert.ok(engine.d.sealedPackages.some((s) => s.projectId === 'PG-028' && s.clearedCounts.archives === countsBefore.archives));

  // 二次封存幂等
  const again = req(engine, 'POST', '/api/archive/seal', { projectId: 'PG-028', confirm: 'SEAL' }, tAdmin);
  assert.equal(again.status, 409);
  assert.equal(again.body.errCode, 'SEAL_ALREADY_DONE');

  // 封存后普通业务端点不可读（410 SEALED）
  const listSealed = req(engine, 'GET', '/api/archives', undefined, tAdmin, { projectId: 'PG-028' });
  assert.equal(listSealed.status, 410);
  assert.equal(listSealed.body.errCode, 'SEALED');
  const oneSealed = req(engine, 'GET', '/api/archives/arc-088-001', undefined, tAdmin);
  assert.equal(oneSealed.status, 404, '已清空的原档案 id → 404');
  const dmSealed = req(engine, 'POST', '/api/dm/messages', {
    projectId: 'PG-028', toUserId: 'gacct-des-008', content: '封存后私信',
  }, tOwner88, undefined, { 'idempotency-key': 'seal-dm-2' });
  assert.equal(dmSealed.status, 410, '封存组不得再发私信');
});

test('审计 fail-closed：审计写失败时封存中止，原资料绝不清空（PG-027）', () => {
  group('PG-027').completedAt = ELIGIBLE_AT;
  const archivesBefore = engine.d.archives.filter((x) => x.projectId === 'PG-027').length;
  assert.ok(archivesBefore >= 9);
  const toggle = req(engine, 'POST', '/api/admin/audit-toggle', { available: false }, tAdmin);
  assert.equal(toggle.status, 200);
  const blocked = req(engine, 'POST', '/api/archive/seal', { projectId: 'PG-027', confirm: 'SEAL' }, tAdmin);
  assert.equal(blocked.status, 422, '审计写失败应 fail-closed 拒绝');
  assert.equal(blocked.body.errCode, 'AUDIT_WRITE_FAILED');
  assert.equal(engine.d.archives.filter((x) => x.projectId === 'PG-027').length, archivesBefore,
    '审计失败时原资料不得被清空');
  assert.ok(!engine.d.sealedPackages.some((s) => s.projectId === 'PG-027'), '不得写入封存索引');
  // 恢复审计开关，避免影响后续
  const back = req(engine, 'POST', '/api/admin/audit-toggle', { available: true }, tAdmin);
  assert.equal(back.status, 200);
});
