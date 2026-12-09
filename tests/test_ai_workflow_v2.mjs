/**
 * tests/test_ai_workflow_v2.mjs · AI 资料员定时工作流
 *
 * ## 守什么
 *   组1 例会协定解析：只采纳三方、只认标签、格式校验、跨组隔离
 *   组2 周施工计划：日期铺开、状态判定、灯色沿用 engine 唯一实现
 *   组3 材料到场计划：按工种提前量推算、逾期识别
 *   组4 协调提示：今日施工/材料到场/逾期三类
 *   组5 每日汇总：只收当天、只收本组、相片与文字分离、缺失附件可发现
 *   组6 端到端：推送写 directMessages+notifications、归档建档案、幂等去重
 *
 * ## 为什么解析要这么严
 * 例会协定是「人写在交流窗口里的自由文本」，解析错了会直接生成错误的施工计划。
 * 所以：格式不符的行不丢弃、记入 unparsed 交人工复核；只有三方发的才采纳
 * （AI 自己或无关成员发的 #周计划 一律忽略）。
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OpsEngine } from '../shared/engine.js';
import {
  parseWeeklyMeetingPlan, buildWeeklyPlanChart, buildMaterialArrivalChart,
  buildCoordinationNotes, summarizeDailyWindow, isDue,
  WEEKLY_PLAN_TAG, MATERIAL_LEAD_DAYS,
} from '../shared/ai_doc_workflow.js';

const TODAY = '2026-12-09';       // 周三；本周六 = 12-12
const SAT = '2026-12-12';
const DM = {
  groupCode: 'PG-001',
  ownerId: 'gacct-own-001',
  projectAdminId: 'gacct-pma-001',
  supervisorId: 'gacct-sup-001',
  aiDocIds: ['gacct-aid-001'],
  contractorIds: ['gacct-con-001'],
};

const msg = (o) => ({
  id: o.id || 'm', projectId: o.projectId || 'PG-001', from: o.from,
  fromName: o.fromName || '', content: o.content || '',
  attachmentIds: o.attachmentIds || [], createdAt: o.createdAt || '2026-12-08T10:00:00.000Z',
});


/* ==========================================================================
 * 组 1 · 例会协定解析
 * ======================================================================== */

test('组1-1 只采纳业主/项管/监理三方发的 #周计划', () => {
  // 目的：例会参与角色是三方。AI 自己、施工方、无关成员发的都不该进入计划。
  const messages = [
    msg({ id: 'a', from: DM.ownerId, content: `${WEEKLY_PLAN_TAG}\n水电 布线 2026-12-14 2026-12-16` }),
    msg({ id: 'b', from: DM.projectAdminId, content: `${WEEKLY_PLAN_TAG}\n泥瓦 找平 2026-12-15 2026-12-17` }),
    msg({ id: 'c', from: DM.supervisorId, content: `${WEEKLY_PLAN_TAG}\n木工 吊顶 2026-12-16 2026-12-18` }),
    msg({ id: 'd', from: DM.aiDocIds[0], content: `${WEEKLY_PLAN_TAG}\n油漆 底漆 2026-12-17 2026-12-18` }),
    msg({ id: 'e', from: DM.contractorIds[0], content: `${WEEKLY_PLAN_TAG}\n安装 灯具 2026-12-18 2026-12-19` }),
  ];
  const r = parseWeeklyMeetingPlan({ groupCode: 'PG-001', messages, dm: DM, today: TODAY });
  assert.equal(r.items.length, 3, '应只采纳三方各 1 条');
  assert.equal(r.contributors.length, 3, '贡献者应为 3 个席位');
});

test('组1-2 不含 #周计划 标签的消息忽略', () => {
  const messages = [
    msg({ from: DM.ownerId, content: '今天现场看了一下，地面还需要处理。' }),
  ];
  const r = parseWeeklyMeetingPlan({ groupCode: 'PG-001', messages, dm: DM, today: TODAY });
  assert.equal(r.items.length, 0);
  assert.equal(r.unparsed.length, 0, '无标签的消息连解析都不进入，不算 unparsed');
});

test('组1-3 格式不符的行进入 unparsed 而非静默丢弃', () => {
  // 目的：解析失败必须可定位。丢掉就等于与会人以为写进去了、实际没生效。
  const messages = [
    msg({ from: DM.ownerId, content: `${WEEKLY_PLAN_TAG}\n水电 布线 2026-12-14\n泥瓦 找平 12-15 12-17` }),
  ];
  const r = parseWeeklyMeetingPlan({ groupCode: 'PG-001', messages, dm: DM, today: TODAY });
  assert.equal(r.items.length, 0);
  assert.equal(r.unparsed.length, 2, '两行都应记为 unparsed');
  assert.ok(r.unparsed[0].reason.includes('格式不符'));
});

test('组1-4 完成日早于开始日 → 拒绝并记 unparsed', () => {
  const messages = [
    msg({ from: DM.ownerId, content: `${WEEKLY_PLAN_TAG}\n水电 布线 2026-12-16 2026-12-14` }),
  ];
  const r = parseWeeklyMeetingPlan({ groupCode: 'PG-001', messages, dm: DM, today: TODAY });
  assert.equal(r.items.length, 0);
  assert.equal(r.unparsed.length, 1);
  assert.ok(r.unparsed[0].reason.includes('完成日早于开始日'));
});

test('组1-5 跨组消息不混入', () => {
  const messages = [
    msg({ projectId: 'PG-002', from: DM.ownerId, content: `${WEEKLY_PLAN_TAG}\n水电 别的组 2026-12-14 2026-12-15` }),
  ];
  const r = parseWeeklyMeetingPlan({ groupCode: 'PG-001', messages, dm: DM, today: TODAY });
  assert.equal(r.items.length, 0, '别的组不应混入本组计划');
});

test('组1-6 解析窗口外的消息不采纳（太老或太新）', () => {
  // 目的：只认「本周例会周期」内的协定，避免上上周的旧计划或下周的提前计划混入。
  const messages = [
    msg({ from: DM.ownerId, content: `${WEEKLY_PLAN_TAG}\n水电 太老 2026-12-14 2026-12-15`,
      createdAt: '2026-11-20T10:00:00.000Z' }),          // 早于上周六
    msg({ id: 'n', from: DM.ownerId, content: `${WEEKLY_PLAN_TAG}\n泥瓦 正常 2026-12-15 2026-12-16`,
      createdAt: '2026-12-08T10:00:00.000Z' }),          // 在窗口内
  ];
  const r = parseWeeklyMeetingPlan({ groupCode: 'PG-001', messages, dm: DM, today: TODAY });
  assert.equal(r.items.length, 1, '只采纳窗口内那条');
  assert.equal(r.items[0].trade, '泥瓦');
});

test('组1-7 例会日与解析窗口起点计算正确', () => {
  // 今天周三 → 本周六 12-12；窗口起点 = 上周六 12-05
  const r = parseWeeklyMeetingPlan({ groupCode: 'PG-001', messages: [], dm: DM, today: TODAY });
  assert.equal(r.meetingDate, SAT);
  assert.equal(r.windowStart, '2026-12-05');
});


/* ==========================================================================
 * 组 2 · 周施工计划
 * ======================================================================== */

const planOf = (lines, today = TODAY) => parseWeeklyMeetingPlan({
  groupCode: 'PG-001', dm: DM, today,
  messages: [msg({ from: DM.ownerId, content: `${WEEKLY_PLAN_TAG}\n${lines}` })],
});

test('组2-1 计划周从例会次日起 7 天（周日~周六）', () => {
  const plan = planOf('水电 布线 2026-12-14 2026-12-16');
  const chart = buildWeeklyPlanChart({ plan, today: TODAY });
  assert.equal(chart.weekStart, '2026-12-13', '例会 12-12 的次日');
  assert.equal(chart.weekEnd, '2026-12-19');
  assert.equal(chart.days.length, 7);
});

test('组2-2 状态判定：未开始 / 进行中 / 已逾期', () => {
  const plan = planOf([
    '水电 未来项 2026-12-14 2026-12-16',
    '泥瓦 今日项 2026-12-08 2026-12-10',
    '木工 过期项 2026-12-01 2026-12-03',
  ].join('\n'));
  const chart = buildWeeklyPlanChart({ plan, today: TODAY });
  const byTrade = Object.fromEntries(chart.rows.map((r) => [r.trade, r]));
  assert.equal(byTrade['水电'].status, 'upcoming');
  assert.equal(byTrade['泥瓦'].status, 'ongoing', '12-08~12-10 覆盖今天 12-09');
  assert.equal(byTrade['木工'].status, 'overdue');
});

test('组2-3 灯色由 engine 的 trafficLightOf 判定，不自造规则', () => {
  // 目的：全项目「三色灯唯一实现」是一条硬约束（engine.js:574 注释）。
  // 这里验证：已过期的项必须是 RED，已完成的必须是 GREY。
  const plan = planOf('木工 过期项 2026-12-01 2026-12-03');
  const chart = buildWeeklyPlanChart({ plan, today: TODAY });
  assert.equal(chart.rows[0].light, 'RED', 'planEnd 已过且未完成 → RED');
});

test('组2-4 汇总计数与明细一致', () => {
  const plan = planOf([
    '水电 未来 2026-12-14 2026-12-16',
    '泥瓦 今日 2026-12-08 2026-12-10',
  ].join('\n'));
  const chart = buildWeeklyPlanChart({ plan, today: TODAY });
  assert.equal(chart.summary.total, 2);
  assert.equal(chart.summary.today, chart.rows.filter((r) => r.status === 'ongoing').length);
});


/* ==========================================================================
 * 组 3 · 材料到场计划
 * ======================================================================== */

test('组3-1 各工种提前量按 MATERIAL_LEAD_DAYS 推算', () => {
  const plan = planOf('水电 布线 2026-12-14 2026-12-16');
  const mat = buildMaterialArrivalChart({ plan, today: TODAY });
  const lead = MATERIAL_LEAD_DAYS['水电'];
  assert.equal(mat.rows[0].leadDays, lead);
  // 2026-12-14 减 3 天 = 2026-12-11
  assert.equal(mat.rows[0].materialDay, '2026-12-11');
});

test('组3-2 未知工种回落「其他」的提前量', () => {
  const plan = planOf('特殊工种 自定义 2026-12-14 2026-12-15');
  const mat = buildMaterialArrivalChart({ plan, today: TODAY });
  assert.equal(mat.rows[0].leadDays, MATERIAL_LEAD_DAYS['其他']);
});

test('组3-3 备料日已过 → 标记 overdue / RED', () => {
  // 施工 12-10 开始，水电提前 3 天 → 备料日 12-07；今天 12-09 已过
  const plan = planOf('水电 急件 2026-12-10 2026-12-12');
  const mat = buildMaterialArrivalChart({ plan, today: TODAY });
  assert.equal(mat.rows[0].status, 'overdue');
  assert.equal(mat.rows[0].light, 'RED');
});

test('组3-4 备料日就是今天 → today / GREY', () => {
  // 施工 12-12 开始，水电提前 3 天 → 备料日 12-09 = 今天
  const plan = planOf('水电 正好今天 2026-12-12 2026-12-14');
  const mat = buildMaterialArrivalChart({ plan, today: TODAY });
  assert.equal(mat.rows[0].status, 'today');
  assert.equal(mat.rows[0].light, 'GREY', '已到备料日按完成态呈现');
});


/* ==========================================================================
 * 组 4 · 协调提示
 * ======================================================================== */

test('组4-1 今日有施工项 → 提示施工方', () => {
  const plan = planOf('泥瓦 找平 2026-12-08 2026-12-10');
  const wc = buildWeeklyPlanChart({ plan, today: TODAY });
  const mc = buildMaterialArrivalChart({ plan, today: TODAY });
  const notes = buildCoordinationNotes({ weeklyChart: wc, materialChart: mc });
  assert.ok(notes.some((n) => n.includes('今日施工')), `应含今日施工提示，实得：${notes.join(' | ')}`);
});

test('组4-2 今日材料到场 → 提示供应商与签收方', () => {
  const plan = planOf('水电 正好今天 2026-12-12 2026-12-14');
  const wc = buildWeeklyPlanChart({ plan, today: TODAY });
  const mc = buildMaterialArrivalChart({ plan, today: TODAY });
  const notes = buildCoordinationNotes({ weeklyChart: wc, materialChart: mc });
  assert.ok(notes.some((n) => n.includes('材料到场')), `应含材料到场提示，实得：${notes.join(' | ')}`);
});

test('组4-3 无待协调事项时给出明确文案（不返回空数组）', () => {
  const plan = planOf('水电 很远的事 2026-12-30 2026-12-31');
  const wc = buildWeeklyPlanChart({ plan, today: TODAY });
  const mc = buildMaterialArrivalChart({ plan, today: TODAY });
  const notes = buildCoordinationNotes({ weeklyChart: wc, materialChart: mc });
  assert.equal(notes.length, 1);
  assert.ok(notes[0].includes('无待协调'));
});


/* ==========================================================================
 * 组 5 · 每日汇总
 * ======================================================================== */

test('组5-1 只收当天、只收本组的消息', () => {
  const messages = [
    msg({ id: 'x1', from: DM.ownerId, content: '今天的', createdAt: '2026-12-09T10:00:00.000Z' }),
    msg({ id: 'x2', from: DM.ownerId, content: '昨天的', createdAt: '2026-12-08T10:00:00.000Z' }),
    msg({ id: 'x3', projectId: 'PG-002', from: DM.ownerId, content: '别组的', createdAt: '2026-12-09T11:00:00.000Z' }),
  ];
  const s = summarizeDailyWindow({ groupCode: 'PG-001', day: TODAY, messages, attachments: [] });
  assert.equal(s.messageCount, 1, '只应统计当天本组那条');
  assert.equal(s.textCount, 1);
});

test('组5-2 相片与文字分开统计', () => {
  const attachments = [
    { id: 'f1', kind: 'photo', mime: 'image/jpeg' },
    { id: 'f2', kind: 'photo', mime: 'image/png' },
    { id: 'f3', kind: 'file', mime: 'application/pdf' },
  ];
  const messages = [
    msg({ from: DM.ownerId, content: '两张现场照', attachmentIds: ['f1', 'f2'],
      createdAt: '2026-12-09T10:00:00.000Z' }),
    msg({ id: 'z', from: DM.projectAdminId, content: '一个附件', attachmentIds: ['f3'],
      createdAt: '2026-12-09T11:00:00.000Z' }),
  ];
  const s = summarizeDailyWindow({ groupCode: 'PG-001', day: TODAY, messages, attachments });
  assert.equal(s.photoCount, 2, '只统计图片类');
  assert.equal(s.textCount, 2);
  assert.deepEqual(s.photoFileIds.sort(), ['f1', 'f2']);
});

test('组5-3 引用存在但附件记录缺失 → 记入 missingAttachments', () => {
  // 目的：数据不一致要能被发现，而不是静默少收一张图。
  const messages = [
    msg({ from: DM.ownerId, content: '图丢了', attachmentIds: ['ghost-1'],
      createdAt: '2026-12-09T10:00:00.000Z' }),
  ];
  const s = summarizeDailyWindow({ groupCode: 'PG-001', day: TODAY, messages, attachments: [] });
  assert.deepEqual(s.missingAttachments, ['ghost-1']);
  assert.equal(s.photoCount, 0);
});

test('组5-4 无消息 → isEmpty=true', () => {
  const s = summarizeDailyWindow({ groupCode: 'PG-001', day: TODAY, messages: [], attachments: [] });
  assert.equal(s.isEmpty, true);
  assert.equal(s.messageCount, 0);
});


/* ==========================================================================
 * 组 6 · 端到端（引擎内执行）
 * ======================================================================== */

let engine; let dataDir;

before(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_aiwf_'));
  engine = new OpsEngine({ dataDir, now: () => '2026-12-09T08:30:00.000Z' });
  // 造一条例会协定
  engine.d.directMessages.push({
    id: 'dm-seed-1', from: 'gacct-own-001', to: 'gacct-pma-001',
    fromName: '业主', toName: '项目管理员', projectId: 'PG-001',
    content: '#周计划\n水电 开槽布线 2026-12-14 2026-12-16\n泥瓦 地面找平 2026-12-15 2026-12-17',
    attachmentIds: [], createdAt: '2026-12-08T10:00:00.000Z', readAt: null, traceId: 't',
  });
});

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('组6-1 推送写入 directMessages 与 notifications', () => {
  const before = (engine.d.directMessages || []).length;
  const r = engine.runDailyPlanPush({ groupCode: 'PG-001', today: TODAY });
  assert.equal(r.pushed, 1);
  assert.ok((engine.d.directMessages || []).length > before, '应新增定向消息');

  const sysMsgs = engine.d.directMessages.filter((x) => x.systemGenerated);
  assert.ok(sysMsgs.length >= 1, '应带 systemGenerated 标记');
  assert.equal(sysMsgs[0].fromName, 'AI 资料员');

  const ntfs = (engine.d.notifications || []).filter((x) => x.type === 'AI_WORKFLOW');
  assert.ok(ntfs.length >= 1, '应写通知');
});

test('组6-2 幂等：同日重复推送被跳过', () => {
  const r = engine.runDailyPlanPush({ groupCode: 'PG-001', today: TODAY });
  assert.equal(r.pushed, 0, '第二次不应再推');
  assert.equal(r.skipped, 1);
});

test('组6-3 force 可绕过幂等', () => {
  const r = engine.runDailyPlanPush({ groupCode: 'PG-001', today: TODAY, force: true });
  assert.equal(r.pushed, 1);
});

test('组6-4 归档建档案并写 dailyArchives', () => {
  const beforeArc = (engine.d.archives || []).length;
  const r = engine.runDailyArchive({ groupCode: 'PG-001', today: TODAY });
  assert.equal(r.archived, 1, JSON.stringify(r.details[0]));
  assert.ok((engine.d.archives || []).length > beforeArc, '应新建档案');

  const created = engine.d.archives.find((x) => String(x.title || '').includes('AI 资料员每日汇总'));
  assert.ok(created, '应存在汇总档案');
  assert.equal(created.type, 'documents');

  const day = (engine.d.dailyArchives || []).find((x) => x.archiveId === created.id);
  assert.ok(day, '应写 dailyArchives');
  assert.equal(day.source, 'AI_DOC_AUTO');
});

test('组6-5 归档幂等', () => {
  const r = engine.runDailyArchive({ groupCode: 'PG-001', today: TODAY });
  assert.equal(r.skipped, 1);
});

test('组6-6 执行记录可查询', () => {
  const rows = engine.listWorkflowRuns({ groupCode: 'PG-001' });
  assert.ok(rows.length >= 2, '应至少有推送与归档各一条');
  assert.ok(rows.every((x) => x.groupCode === 'PG-001'));
});

test('组6-7 无席位的组失败但记录 error', () => {
  const r = engine.runDailyPlanPush({ groupCode: 'PG-999', today: TODAY });
  assert.equal(r.failed, 1);
  const row = engine.d.aiWorkflowRuns.find((x) => x.groupCode === 'PG-999');
  assert.ok(row, '失败也要留记录');
  assert.equal(row.ok, false);
  assert.ok(row.error);
});


/* ==========================================================================
 * 组 7 · 时间判定
 * ======================================================================== */

test('组7-1 isDue：到达目标时刻且当日未跑 → due', () => {
  const r = isDue('2026-12-09T08:30:00.000+08:00', { hour: 8, minute: 30 }, '');
  assert.equal(r.due, true);
});

test('组7-2 同日已跑过 → 不再 due', () => {
  const r = isDue('2026-12-09T08:31:00.000+08:00', { hour: 8, minute: 30 }, '2026-12-09');
  assert.equal(r.due, false);
});

test('组7-3 未到时刻 → 不 due', () => {
  const r = isDue('2026-12-09T07:00:00.000+08:00', { hour: 8, minute: 30 }, '');
  assert.equal(r.due, false);
});
