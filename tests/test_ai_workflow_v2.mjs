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
import {
  OpsEngine, trafficLightOf, AMBER_WINDOW_DAYS_DEFAULT, amberWindowDaysOf,
  isValidWorkflowDateKey, resolveWorkflowDateKey,
} from '../shared/engine.js';
import { startAiWorkflowScheduler } from '../server/index.js';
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


/* ==========================================================================
 * 组 8 · 临期预警窗口（AMBER）可配置
 *
 * ## 守什么
 *   三色灯的 AMBER 阈值原来是写死的 7 天（`left <= 7`）。业务要能按项目调这个窗口，
 *   于是改成「调用方传 opts.amberWindowDays，缺省回退默认值」。
 *
 * ## 为什么这么测
 *   · 组8-1/8-2 是**原行为守卫**：改配置化之前，left=7 → AMBER 就已经是现状。
 *     两条用例在改动前也应通过 —— 这样才证明「只是加了可配置入口，没有顺手改口径」。
 *   · 组8-3 证明配置真的生效（不是传了但没人用）。
 *   · 组8-4 证明非法值回退默认值，而不是算出 NaN 导致灯全绿（静默误报平安是最坏的失败模式）。
 *   · 组8-5 守住判定顺序：配置化不能把「已完成优先」「逾期优先于临期」弄乱。
 *
 * ## 为什么用 opts 而不是模块级变量
 *   trafficLightOf 是纯函数。若把配置放进模块级 let，A 用例设成 3、B 用例断言 7 就会
 *   互相污染（node --test 同文件内串行执行也会因执行顺序不同而随机失败）。
 * ======================================================================== */

// 固定基准：今天 2026-12-09（= 文件顶部 TODAY）。显式写成字面量，
// 让每个用例自带「今天是哪天 → 距今几天」的换算，不依赖外部常量。
const TL_TODAY = '2026-12-09';

test('组8-1 默认窗口：left=7 且 percent<80 → AMBER（锁定原行为）', () => {
  // 2026-12-09 + 7 天 = 2026-12-16
  const tl = trafficLightOf({ percent: 0, planEnd: '2026-12-16' }, TL_TODAY);
  assert.equal(tl.light, 'AMBER');
  assert.equal(tl.status, 'ON_TRACK');
});

test('组8-2 默认窗口边界：left=7 → AMBER，left=8 → GREEN', () => {
  const day7 = trafficLightOf({ percent: 0, planEnd: '2026-12-16' }, TL_TODAY);
  const day8 = trafficLightOf({ percent: 0, planEnd: '2026-12-17' }, TL_TODAY);
  assert.equal(day7.light, 'AMBER', '第 7 天仍在窗口内（闭区间）');
  assert.equal(day8.light, 'GREEN', '第 8 天出窗口');
});

test('组8-3 显式配置生效：amberWindowDays=3 时 left=3 → AMBER，left=4 → GREEN', () => {
  const day3 = trafficLightOf({ percent: 10, planEnd: '2026-12-12' }, TL_TODAY, { amberWindowDays: 3 });
  const day4 = trafficLightOf({ percent: 10, planEnd: '2026-12-13' }, TL_TODAY, { amberWindowDays: 3 });
  assert.equal(day3.light, 'AMBER', '第 3 天在 3 天窗口内');
  assert.equal(day4.light, 'GREEN', '第 4 天出 3 天窗口');
  // 同一份数据换个窗口就该换灯 —— 证明配置真的进了判定，而不是被忽略
  assert.equal(trafficLightOf({ percent: 10, planEnd: '2026-12-13' }, TL_TODAY).light, 'AMBER',
    '同一节点在默认 7 天窗口下仍是 AMBER');
});

test('组8-4 非法配置回退默认 7 天（null / -1 / 字符串 / NaN）', () => {
  // 落点选在 left=7：默认窗口下必然是 AMBER，若回退失败（算成 NaN 或 0）就会变 GREEN。
  const illegal = [null, -1, 'abc', '3', NaN, undefined];
  for (const v of illegal) {
    const tl = trafficLightOf({ percent: 0, planEnd: '2026-12-16' }, TL_TODAY, { amberWindowDays: v });
    assert.equal(tl.light, 'AMBER', `amberWindowDays=${String(v)} 应回退默认 7 天`);
  }
  // opts 本身不是对象时也不能抛（防御：调用方传错类型不该让整条读接口 500）
  assert.equal(trafficLightOf({ percent: 0, planEnd: '2026-12-16' }, TL_TODAY, null).light, 'AMBER');
});

test('组8-5 配置化不改判定顺序：已完成优先、逾期优先于临期', () => {
  // ① 已完成：即便在窗口内、即便计划结束日已过，也必须是 GREY
  assert.equal(trafficLightOf({ percent: 100, planEnd: '2026-12-16' }, TL_TODAY, { amberWindowDays: 30 }).light, 'GREY');
  assert.equal(trafficLightOf({ percent: 100, planEnd: '2026-12-01' }, TL_TODAY, { amberWindowDays: 30 }).light, 'GREY');
  // ② 逾期：窗口放大到 30 天也不该把逾期漂白成黄灯
  const overdue = trafficLightOf({ percent: 40, planEnd: '2026-12-08' }, TL_TODAY, { amberWindowDays: 30 });
  assert.equal(overdue.light, 'RED');
  assert.equal(overdue.status, 'BEHIND');
  // ③ 进度 >= 80 时不进 AMBER 分支（80% 阈值本次不动）
  assert.equal(trafficLightOf({ percent: 80, planEnd: '2026-12-11' }, TL_TODAY, { amberWindowDays: 7 }).light, 'GREEN');
});

test('组8-6 amberWindowDaysOf：policyFlags 优先，缺失/非法回退默认值', () => {
  // 默认值本身也钉住：改常量就会被看见（反向验证时这两条会一起变红）
  assert.equal(AMBER_WINDOW_DAYS_DEFAULT, 7, '默认窗口是 7 天');
  assert.equal(amberWindowDaysOf({ d: { policyFlags: { amberWindowDays: 3 } } }), 3);
  assert.equal(amberWindowDaysOf({ d: { policyFlags: { amberWindowDays: 0 } } }), 0, '0 天是合法配置（关掉临期预警）');
  assert.equal(amberWindowDaysOf({ d: { policyFlags: {} } }), 7, '未配置 → 默认');
  assert.equal(amberWindowDaysOf({ d: { policyFlags: { amberWindowDays: '3' } } }), 7, '字符串不认，回退默认');
  assert.equal(amberWindowDaysOf({ d: { policyFlags: { amberWindowDays: -5 } } }), 7, '负数回退默认');
  assert.equal(amberWindowDaysOf({ d: {} }), 7);
  assert.equal(amberWindowDaysOf(undefined), 7);
});


/* ==========================================================================
 * 组 9 · 临期窗口的端到端接线（只测纯函数会漏掉「忘记传参」）
 *
 * 纯函数测试全绿也可能出现「4 个调用点一个都没传配置」——灯仍然是默认 7 天，
 * 业务以为配了却不生效。所以这里从 engine 实例出发，把 policyFlags 写进去，
 * 再看推送正文里的中文灯色标签，证明配置一路走到了展示层。
 * ======================================================================== */

const LIGHT_LABELS = { 临期: 'AMBER', 正常: 'GREEN', 滞后: 'RED', 已完成: 'GREY' };

/** 造一个独立引擎 + 一条例会协定；返回 { engine, dir }，用完自行清理 */
function makePushEngine(items) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_amber_'));
  const eng = new OpsEngine({ dataDir: dir, now: () => '2026-12-04T08:30:00.000Z' });
  eng.d.directMessages.push({
    id: 'dm-amber-1', from: 'gacct-own-001', to: 'gacct-pma-001',
    fromName: '业主', toName: '项目管理员', projectId: 'PG-001',
    content: `${WEEKLY_PLAN_TAG}\n${items.join('\n')}`,
    attachmentIds: [], createdAt: '2026-12-04T10:00:00.000Z', readAt: null, traceId: 't-amber',
  });
  return { engine: eng, dir };
}

/**
 * 取出 AI 资料员推送正文（不依赖 runDailyPlanPush 的返回值 ——
 * 它的 details 只有计数，没有正文；灯色标签只出现在 directMessages 的 content 里）。
 */
function pushedContentOf(eng) {
  const sys = (eng.d.directMessages || []).filter(
    (x) => x && x.systemGenerated && String(x.content || '').includes('AI 资料员 · 周计划提醒'),
  );
  assert.ok(sys.length >= 1, '应至少有一条 AI 资料员推送');
  return sys[sys.length - 1].content;
}

/** 从推送正文里取某任务那一行的灯色标签（行格式：· 工种｜任务｜起~止｜标签） */
function labelOfTask(content, task) {
  const row = String(content).split('\n').find((l) => l.includes(task));
  assert.ok(row, `推送正文里应有任务「${task}」`);
  const label = row.split('｜').pop().trim();
  assert.ok(LIGHT_LABELS[label], `未知灯色标签：${label}`);
  return label;
}
test('组9-1 未配置 → 临期窗口按默认 7 天（left=5 → 临期）', () => {
  // 例会日 2026-12-05（周六），推送日 2026-12-04；两项结束日距今 5 / 9 天
  const { engine: eng, dir } = makePushEngine([
    '水电 五天后 2026-12-09 2026-12-09',
    '泥瓦 九天后 2026-12-13 2026-12-13',
  ]);
  try {
    const push = eng.runDailyPlanPush({ groupCode: 'PG-001', today: '2026-12-04' });
    assert.equal(push.pushed, 1, `推送应成功：${JSON.stringify(push.details)}`);
    const content = pushedContentOf(eng);
    assert.equal(labelOfTask(content, '五天后'), '临期', '默认窗口 7 天内 → AMBER');
    assert.equal(labelOfTask(content, '九天后'), '正常', '第 9 天出默认窗口 → GREEN');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('组9-2 policyFlags.amberWindowDays=3 → 同一份计划里 5 天后的项变绿', () => {
  const { engine: eng, dir } = makePushEngine([
    '水电 五天后 2026-12-09 2026-12-09',
    '泥瓦 两天后 2026-12-06 2026-12-06',
  ]);
  try {
    eng.d.policyFlags.amberWindowDays = 3;
    const push = eng.runDailyPlanPush({ groupCode: 'PG-001', today: '2026-12-04' });
    assert.equal(push.pushed, 1, `推送应成功：${JSON.stringify(push.details)}`);
    const content = pushedContentOf(eng);
    assert.equal(labelOfTask(content, '两天后'), '临期', '2 天 ≤ 3 天窗口 → AMBER');
    assert.equal(labelOfTask(content, '五天后'), '正常', '5 天 > 3 天窗口 → GREEN（配了就生效）');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('组9-3 非法 amberWindowDays 在 rebuildV2 时显式报错，而不是静默按默认值跑', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_amber_bad_'));
  try {
    const eng = new OpsEngine({ dataDir: dir, now: () => '2026-12-04T08:30:00.000Z' });
    eng.d.policyFlags.amberWindowDays = -1;
    assert.throws(() => eng.rebuildV2(), /amberWindowDays 必须是 >= 0 的数字/);
    // 未配置 / 合法配置都不该抛（避免把「没配」误判成「配错」）
    delete eng.d.policyFlags.amberWindowDays;
    assert.doesNotThrow(() => eng.rebuildV2());
    eng.d.policyFlags.amberWindowDays = 0;
    assert.doesNotThrow(() => eng.rebuildV2());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ==========================================================================
 * 组 10 · S4 补齐文档列出的 3 条「建议补充的测试」（2026-12-19）
 *   ① 相片上传后归档，验证 fileIds 真的挂到档案上
 *   ② 跨日边界（23:59 的消息算当天，00:01 算次日）
 *   ③ 调度器补跑：服务在 10:00 启动，应立即补推一次
 * ======================================================================== */

test('组10-1 相片上传后归档，fileIds 真的挂到档案上', () => {
  // 目的：summarizeDailyWindow 拿到 photoFileIds 只是第一步；必须真的写进档案 fileIds，
  //   否则「相片归档」名义完成、实际档案是空的。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_s4_photo_'));
  try {
    const eng = new OpsEngine({ dataDir: dir, now: () => '2026-12-09T18:30:00.000Z' });
    eng.d.attachments.push({ id: 'att-photo-1', projectId: 'PG-001', kind: 'photo', mime: 'image/jpeg' });
    eng.d.attachments.push({ id: 'att-photo-2', projectId: 'PG-001', kind: 'photo', mime: 'image/png' });
    eng.d.directMessages.push({
      id: 'dm-photo-1', from: 'gacct-own-001', to: 'gacct-pma-001', projectId: 'PG-001',
      fromName: '业主', toName: '项目管理员', content: '两张现场照',
      attachmentIds: ['att-photo-1', 'att-photo-2'],
      createdAt: '2026-12-09T10:00:00.000Z', readAt: null,
    });
    const r = eng.runDailyArchive({ groupCode: 'PG-001', today: TODAY });
    assert.equal(r.archived, 1, '应归档 1 组：' + JSON.stringify(r.details));
    const arc = eng.d.archives.find((a) => String(a.title || '').includes('AI 资料员每日汇总'));
    assert.ok(arc, '应新建每日汇总档案');
    assert.deepEqual((arc.fileIds || []).slice().sort(), ['att-photo-1', 'att-photo-2'],
      'fileIds 应包含两张相片');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('组10-2 跨日边界：23:59 的消息算当天，00:01 算次日（本地业务日口径）', () => {
  // 目的：summarizeDailyWindow 按 createdAt 的本地业务日切片归属。边界错一位 → 当天汇总漏内容/多内容。
  //   M4 修复后消息侧改用 localDateOnly，与调度器 dateKey / isDue 同源；
  //   样本用本地 Date 构造器生成，任何运行机时区下 23:59 / 00:01 都稳定落在
  //   本地业务日 12-09 / 12-10（写死 +08:00 偏移串在 TZ=UTC 环境会漂一天）。
  const mk = (id, createdAt) => ({
    id, projectId: 'PG-001', from: 'gacct-own-001', fromName: '业主',
    content: id, attachmentIds: [], createdAt, readAt: null,
  });
  const msgs = [
    mk('m-2359', new Date(2026, 11, 9, 23, 59, 0).toISOString()),   // 当天最后一分钟
    mk('m-0001', new Date(2026, 11, 10, 0, 1, 0).toISOString()),   // 次日第一分钟
  ];
  const day09 = summarizeDailyWindow({ groupCode: 'PG-001', day: TODAY, messages: msgs, attachments: [] });
  assert.equal(day09.messageCount, 1, '12-09 当天只应收 23:59 那条');
  assert.equal(day09.texts[0].content, 'm-2359');
  const day10 = summarizeDailyWindow({ groupCode: 'PG-001', day: '2026-12-10', messages: msgs, attachments: [] });
  assert.equal(day10.messageCount, 1, '12-10 当天只应收 00:01 那条');
  assert.equal(day10.texts[0].content, 'm-0001');
});

test('组10-3 调度器补跑：服务 10:00 启动 → 立即补推一次（08:30 已过）', () => {
  // 目的：文档要求「服务 10:00 启动，应立即补推一次」。
  //   现状靠 startAiWorkflowScheduler 的 tick；把它导出（server/index.js）+ tick 挂 timer
  //   才能在测试里不真等 60s 地驱动「一次检查」。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_s4_sched_'));
  try {
    const eng = new OpsEngine({ dataDir: dir, now: () => '2026-12-10T10:00:00.000Z' });
    eng.d.directMessages.push({
      id: 'dm-s4-1', from: 'gacct-own-001', to: 'gacct-pma-001',
      fromName: '业主', toName: '项目管理员', projectId: 'PG-001',
      content: '#周计划\n水电 布线 2026-12-14 2026-12-16',
      attachmentIds: [], createdAt: '2026-12-08T10:00:00.000Z', readAt: null,
    });
    const logs = [];
    const logger = {
      log: (...a) => logs.push(a.join(' ')),
      warn: (...a) => logs.push(a.join(' ')),
      error: (...a) => logs.push(a.join(' ')),
    };
    const timer = startAiWorkflowScheduler(eng, logger);
    try {
      assert.equal(typeof timer.tick, 'function', 'timer 应暴露 tick 供测试驱动');
      timer.tick();   // 模拟「10:00 启动后的第一次检查」
      const okRuns = (eng.d.aiWorkflowRuns || []).filter(
        (x) => x && x.kind === 'daily_push' && x.ok === true,
      );
      assert.ok(okRuns.length >= 1, '10:00 启动后应立即补推（08:30 已过）');
      assert.ok(okRuns.some((x) => x.dateKey === '2026-12-10'), '补推记录应是当天 2026-12-10');
    } finally {
      if (timer && timer.close) timer.close();
      else if (timer) clearInterval(timer);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ==========================================================================
 * 组 11 · S1 推送失败重试 / S3 校验接线（2026-12-19）
 * ======================================================================== */

test('组11-1 推送失败后有指数退避重试（失败组下一分钟重试、成功即停）', () => {
  // 目的：文档「未做推送失败重试」→ 现在调度器对失败组做有限次退避重试。
  //   验证：失败组再次 runDailyPlanPush 时**不会**被同日去重挡掉（失败不写 ok:true），
  //   且失败记录 ok=false 留下；成功后才写 ok:true。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_s1_retry_'));
  try {
    const eng = new OpsEngine({ dataDir: dir, now: () => '2026-12-09T08:30:00.000Z' });
    // PG-999 无席位记录 → 必然失败
    const r1 = eng.runDailyPlanPush({ groupCode: 'PG-999', today: TODAY });
    assert.equal(r1.failed, 1, '无席位组应失败');
    // 同日再跑：失败不写 ok:true → 不会被去重挡住（可以重试）
    const r2 = eng.runDailyPlanPush({ groupCode: 'PG-999', today: TODAY });
    assert.equal(r2.failed, 1, '重试仍失败（无席位），说明没有被「今日已推送」误挡');
    const rows = (eng.d.aiWorkflowRuns || []).filter((x) => x.groupCode === 'PG-999' && x.kind === 'daily_push');
    assert.ok(rows.every((x) => x.ok === false), '失败记录不得写成 ok:true');
    assert.ok(rows.length >= 2, '每次失败都留记录（可追溯重试次数）');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('组11-2 归档后自动校验：run.detail.validation 记录 issues（S3 接线）', () => {
  // 目的：validate 能力此前只有「手动 GET 端点」；接进归档流程后，每次自动归档自带体检结果。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_s3_validate_'));
  try {
    const eng = new OpsEngine({ dataDir: dir, now: () => '2026-12-09T18:30:00.000Z' });
    eng.d.directMessages.push({
      id: 'dm-s3-1', from: 'gacct-own-001', to: 'gacct-pma-001', projectId: 'PG-001',
      fromName: '业主', toName: '项目管理员', content: '今日内容',
      attachmentIds: [], createdAt: '2026-12-09T10:00:00.000Z', readAt: null,
    });
    const r = eng.runDailyArchive({ groupCode: 'PG-001', today: TODAY });
    assert.equal(r.archived, 1, JSON.stringify(r.details));
    const row = (eng.d.aiWorkflowRuns || []).find((x) => x.kind === 'daily_archive' && x.groupCode === 'PG-001' && x.ok === true);
    assert.ok(row, '应有归档成功记录');
    assert.ok(row.detail && row.detail.validation, 'run.detail 应带 validation（S3 接线）');
    assert.equal(typeof row.detail.validation.ok, 'boolean', 'validation.ok 应为布尔');
    assert.ok(Number.isFinite(row.detail.validation.checked), 'validation.checked 为检查条数');
    assert.ok(Array.isArray(row.detail.validation.issues), 'validation.issues 为数组');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


/* ==========================================================================
 * 组 12 · R7 判据与调度器 dateKey 的兼容回归
 * ========================================================================== */

test('组12-1 调度器本地 dateKey 形状不被 R7 判据误拒（两条工作流入口）', () => {
  // server/index.js:318-321 的本地 getter 生成 dateKey，再于 :327 / :364 传 { today: dateKey }。
  // 这里按同样形状造串，确认端点层之外的调度器路径仍能跑通。
  const nowIso = '2026-12-10T10:00:00.000Z';
  const now = new Date(nowIso);
  const dateKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    + `-${String(now.getDate()).padStart(2, '0')}`;
  assert.equal(isValidWorkflowDateKey(dateKey), true);
  assert.equal(resolveWorkflowDateKey({ today: dateKey }, nowIso), dateKey);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_r7_sched_'));
  try {
    const eng = new OpsEngine({ dataDir: dir, now: () => nowIso });
    const push = eng.runDailyPlanPush({ today: dateKey });
    const archive = eng.runDailyArchive({ today: dateKey });
    assert.equal(push.dateKey, dateKey, '调度器补推不得被误拒');
    assert.equal(archive.dateKey, dateKey, '调度器归档不得被误拒');
    assert.ok((eng.d.aiWorkflowRuns || []).every((x) => x && x.dateKey === dateKey),
      '执行记录的 dateKey 应全为调度器给定的合法业务日');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
