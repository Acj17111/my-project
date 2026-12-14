/**
 * tests/test_ai_workflow_guard_v2.mjs · D-S5 AI 资料员工作流不受停组 / 封存约束
 *
 * ## 守什么
 *   G-05（停组禁登）要求「该组相关的全部业务写操作」在停组期间被拒；封存后原资料
 *   不可写。但 AI 资料员定时工作流（08:30 推送 / 18:30 归档）此前是两条漏网之鱼：
 *     ① runDailyPlanPush / runDailyArchive 遍历 this.d.groups 全量，**不筛组状态**；
 *     ② aiPushMessage 直接 push 到 directMessages / notifications，**不判停组 / 封存 /
 *        收件人是否本组成员**（绕过了 authorizeV2 的同组约束）。
 *   后果：停组期间组仍收到周计划推送；封存后已清空的集合又被写进新行。
 *
 * ## 用例与缺陷一一对应（反例：改回旧行为必挂）
 *   D5-1 停组组：runDailyPlanPush 跳过且不写入任何 directMessages
 *   D5-2 停组组：runDailyArchive 跳过且不新建档案
 *   D5-3 停组组：跳过不写 aiWorkflowRuns（解冻后可补推，不被同日去重永久挡掉）
 *   D5-4 已封存组：推送/归档都跳过（封存后不可再写已清空集合）
 *   D5-5 CLOSED 组：推送/归档都跳过
 *   D5-6 aiPushMessage 直接调用：停组 → null，且集合不增长
 *   D5-7 aiPushMessage 直接调用：收件人非本组成员 → null（同组约束）
 *   D5-8 aiPushMessage 直接调用：已封存组 → null
 *   D5-9 正常组：推送未被误伤（收件人仍收到，sent>0）
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

import { makeIsolatedEngine, mint, req, artifactSnapshot, artifactRestore } from './helpers_v2.mjs';

// 封存落盘在仓库根 archive/ 下（与 dataDir 无关）→ 测试前后快照/恢复
let snap = null;
before(() => { snap = artifactSnapshot(); });
after(() => { artifactRestore(snap); });

const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';
const TODAY = '2026-12-09';

/** 把组状态直接置成给定值（走引擎已暴露的状态字段，不伪造索引） */
const setGroupState = (engine, code, state) => {
  const g = engine.d.groups.find((x) => x.code === code);
  assert.ok(g, `种子里应有组 ${code}`);
  g.groupStatus = state;
  g.status = state;
};

/** 造一条当日交流窗口消息，让 runDailyArchive 有内容可归档（否则走 empty 分支） */
const seedDailyMessage = (engine, groupCode, fromUserId) => {
  engine.d.directMessages.push({
    id: `dm-seed-${groupCode}-${TODAY}`,
    from: fromUserId, to: fromUserId,
    fromName: '业主', toName: '项目管理员',
    projectId: groupCode,
    content: '今天现场验收完成，地面找平已通过。',
    attachmentIds: [],
    createdAt: `${TODAY}T02:00:00.000Z`,
    readAt: null, traceId: 't',
  });
};

/** 种子里某组的业主账号（用于 aiPushMessage 直接调用的收件人） */
const ownerOf = (engine, code) => {
  const dm = engine.d.designatedMembers.find((x) => x.groupCode === code);
  return dm && dm.ownerId ? String(dm.ownerId) : null;
};

/** 造一个已到封存资格的引擎（把组级竣工计时前拨 6 个月），并走真实封存端点 */
const engineWithSealedGroup = (prefix, code) => {
  const engine = makeIsolatedEngine(prefix);
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const g = engine.d.groups.find((x) => x.code === code);
  assert.ok(g, `种子里应有组 ${code}`);
  g.completedAt = new Date(Date.now() - 6 * 30 * 24 * 3600 * 1000).toISOString();
  const r = req(engine, 'POST', '/api/archive/seal', { projectId: code, confirm: 'SEAL' }, admin.token);
  assert.equal(r.status, 200, `封存应成功：${JSON.stringify(r.body).slice(0, 300)}`);
  return engine;
};

/* ============================================================
 * D5-1 / D5-2 / D5-3 停组组：两条工作流都跳过，且不写成功记录
 * ============================================================ */
test('D5-1 停组组：runDailyPlanPush 跳过，directMessages 零新增', () => {
  const engine = makeIsolatedEngine('d5_susp_push_');
  const g = engine.d.groups.find((x) => x.code === 'PG-001');
  g.groupStatus = 'SUSPENDED';
  seedDailyMessage(engine, 'PG-001', ownerOf(engine, 'PG-001'));

  const beforeDm = (engine.d.directMessages || []).length;
  const r = engine.runDailyPlanPush({ groupCode: 'PG-001', today: TODAY });

  assert.equal(r.pushed, 0, `停组组不应被推送：${JSON.stringify(r.details)}`);
  assert.equal(r.skipped, 1, '应计入 skipped');
  assert.equal(r.details[0].status, 'skipped');
  assert.equal(r.details[0].reason, '项目组已停组');
  assert.equal((engine.d.directMessages || []).length, beforeDm, '停组期间不得写入任何定向消息');
  const sys = (engine.d.directMessages || []).filter((x) => x && x.systemGenerated && x.projectId === 'PG-001');
  assert.equal(sys.length, 0, '不应有 AI 工作流生成的消息');
});

test('D5-2 停组组：runDailyArchive 跳过，不新建档案、不写 dailyArchives', () => {
  const engine = makeIsolatedEngine('d5_susp_arc_');
  setGroupState(engine, 'PG-001', 'SUSPENDED');
  seedDailyMessage(engine, 'PG-001', ownerOf(engine, 'PG-001'));

  const beforeArc = (engine.d.archives || []).length;
  const beforeDay = (engine.d.dailyArchives || []).length;
  const r = engine.runDailyArchive({ groupCode: 'PG-001', today: TODAY });

  assert.equal(r.archived, 0, `停组组不应被归档：${JSON.stringify(r.details)}`);
  assert.equal(r.skipped, 1);
  assert.equal(r.details[0].status, 'skipped');
  assert.equal(r.details[0].reason, '项目组已停组');
  assert.equal((engine.d.archives || []).length, beforeArc, '停组期间不得新建档案');
  assert.equal((engine.d.dailyArchives || []).length, beforeDay, '停组期间不得写 dailyArchives');
});

test('D5-3 停组跳过不写 aiWorkflowRuns：解冻后当天仍可正常推送', () => {
  const engine = makeIsolatedEngine('d5_susp_unfreeze_');
  setGroupState(engine, 'PG-001', 'SUSPENDED');

  const r1 = engine.runDailyPlanPush({ groupCode: 'PG-001', today: TODAY });
  assert.equal(r1.skipped, 1);
  const runsAfterSkip = (engine.d.aiWorkflowRuns || []).filter((x) => x && x.groupCode === 'PG-001' && x.kind === 'daily_push');
  assert.equal(runsAfterSkip.length, 0, '跳过不得写入成功记录（否则解冻后被同日去重永久挡掉）');

  // 解冻（删除冻结态回到 status）
  const g = engine.d.groups.find((x) => x.code === 'PG-001');
  delete g.groupStatus;
  g.status = 'ACTIVE';

  const r2 = engine.runDailyPlanPush({ groupCode: 'PG-001', today: TODAY });
  assert.equal(r2.pushed, 1, `解冻后应恢复推送：${JSON.stringify(r2.details)}`);
  assert.equal(r2.failed, 0);
});

/* ============================================================
 * D5-4 / D5-5 已封存 / CLOSED：同样跳过
 * ============================================================ */
test('D5-4 已封存组：推送与归档都跳过', () => {
  const engine = engineWithSealedGroup('d5_sealed_', 'PG-028');

  const push = engine.runDailyPlanPush({ groupCode: 'PG-028', today: TODAY });
  assert.equal(push.pushed, 0, `已封存组不应推送：${JSON.stringify(push.details)}`);
  assert.equal(push.skipped, 1);
  assert.equal(push.details[0].reason, '项目组已封存');

  const archive = engine.runDailyArchive({ groupCode: 'PG-028', today: TODAY });
  assert.equal(archive.archived, 0, `已封存组不应归档：${JSON.stringify(archive.details)}`);
  assert.equal(archive.skipped, 1);
  assert.equal(archive.details[0].reason, '项目组已封存');
});

test('D5-5 CLOSED 组：推送与归档都跳过', () => {
  const engine = makeIsolatedEngine('d5_closed_');
  setGroupState(engine, 'PG-002', 'CLOSED');

  const push = engine.runDailyPlanPush({ groupCode: 'PG-002', today: TODAY });
  assert.equal(push.pushed, 0, `已归档组不应推送：${JSON.stringify(push.details)}`);
  assert.equal(push.skipped, 1);
  assert.equal(push.details[0].reason, '项目组已归档（CLOSED）');

  const archive = engine.runDailyArchive({ groupCode: 'PG-002', today: TODAY });
  assert.equal(archive.archived, 0);
  assert.equal(archive.skipped, 1);
  assert.equal(archive.details[0].reason, '项目组已归档（CLOSED）');
});

/* ============================================================
 * D5-6 / D5-7 / D5-8 aiPushMessage 直接调用：三道校验
 * ============================================================ */
test('D5-6 aiPushMessage：停组组 → 返回 null，集合不增长', () => {
  const engine = makeIsolatedEngine('d5_msg_susp_');
  setGroupState(engine, 'PG-001', 'SUSPENDED');
  const owner = ownerOf(engine, 'PG-001');

  const beforeDm = (engine.d.directMessages || []).length;
  const beforeNtf = (engine.d.notifications || []).length;
  const ret = engine.aiPushMessage({ groupCode: 'PG-001', toUserId: owner, content: '测试推送', title: '标题' });

  assert.equal(ret, null, '停组时 aiPushMessage 必须返回 null');
  assert.equal((engine.d.directMessages || []).length, beforeDm, '不得写入 directMessages');
  assert.equal((engine.d.notifications || []).length, beforeNtf, '不得写入 notifications');
});

test('D5-7 aiPushMessage：收件人非本组成员 → 返回 null', () => {
  const engine = makeIsolatedEngine('d5_msg_foreign_');
  const ownerPg1 = ownerOf(engine, 'PG-001');
  const ownerPg2 = ownerOf(engine, 'PG-002');
  assert.ok(ownerPg1 && ownerPg2 && ownerPg1 !== ownerPg2, '前置：两组业主应不同');

  const beforeDm = (engine.d.directMessages || []).length;
  const ret = engine.aiPushMessage({ groupCode: 'PG-001', toUserId: ownerPg2, content: '跨组推送', title: '标题' });

  assert.equal(ret, null, '收件人非本组成员必须被拦下（同组约束）');
  assert.equal((engine.d.directMessages || []).length, beforeDm, '不得写入 directMessages');
});

test('D5-8 aiPushMessage：已封存组 → 返回 null', () => {
  const engine = engineWithSealedGroup('d5_msg_sealed_', 'PG-028');
  const beforeDm = (engine.d.directMessages || []).length;
  const ret = engine.aiPushMessage({ groupCode: 'PG-028', toUserId: 'gacct-own-028', content: '封存后推送', title: '标题' });

  assert.equal(ret, null, '已封存组 aiPushMessage 必须返回 null');
  assert.equal((engine.d.directMessages || []).length, beforeDm, '封存后不得写入已清空的集合');
});

/* ============================================================
 * D5-9 正常组不被误伤：推送照常发出
 * ============================================================ */
test('D5-9 正常组：推送照常发出，收件人收到', () => {
  const engine = makeIsolatedEngine('d5_normal_');
  const beforeDm = (engine.d.directMessages || []).length;
  const r = engine.runDailyPlanPush({ groupCode: 'PG-001', today: TODAY });

  assert.equal(r.pushed, 1, `正常组应推送成功：${JSON.stringify(r.details)}`);
  assert.ok(r.details[0].recipients > 0, '应有收件人');
  const sys = (engine.d.directMessages || []).filter((x) => x && x.systemGenerated && x.projectId === 'PG-001');
  assert.ok(sys.length > 0 && (engine.d.directMessages || []).length > beforeDm, '应写入 AI 工作流消息');
});
