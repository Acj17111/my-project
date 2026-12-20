/**
 * tests/test_ai_doc_daily_archive_v2.mjs · AI 资料员「每日归档」四项资料完整性缺陷回归
 *
 * ## 守什么（与 AI 资料员审查发现 M1~M4 一一对应）
 *   M1 同 (projectId, date) 只保留 1 行 dailyArchives，且补齐计数字段与追溯字段；
 *      同日 force 重跑必须幂等合并，显式归档端点仍返回 DAILY_ARCHIVE_EXISTS。
 *   M2 当日 documents 档案按显式 dailyKey 精确匹配，无该字段的历史行只允许
 *      与固定标题精确相等才回退；标题里含日期的别的档案不得被劫持。
 *   M3 相片挂档案时同步改 att.refType / att.refId，且新档案进 idx.archivesById，
 *      使 fileVisible 对可读角色返回 true。
 *   M4 「消息属于哪个业务日」按本地业务日切片；UTC+8 00:00–08:00（ISO 记为前一天）
 *      的消息必须进入当日汇总，recordDailyAuto 的 date 兜底同样按业务日。
 *
 * ## 反例设计
 *   每个用例都构造「改回旧写法必挂」的数据：重复 force、标题含日期的诱导档案、
 *   私信归属的相片、UTC 归到前一天的消息。末尾另附空日 / 护栏 / 同日去重的回归。
 *
 * ## R7 / R6 补测（本轮）
 *   R7 手动端点与两条工作流入口的显式非法 date 必须早失败（INVALID_DATE，不写
 *      aiWorkflowRuns / 审计），合法 date 优先于兜底，不带 date 仍按本地业务日；
 *      只做格式串校验，不做日历有效性。
 *   R6 同组伪造 dailyKey（无来源标记或标记错误）的 documents 档案不得被选为
 *      归档目标；本流程新建的带标记档案仍可复用；M2-2 历史行回退不退化。
 *   升级兼容（本轮）：9702b3c 才引入 dailyKeySource，升级前存量自动日档无该标记。
 *      UP 组复刻 QA probe3 的跨版本链路（旧状态 → store.json → 新引擎加载 → 重跑），
 *      并要求兼容分支严格收窄：标记必须 === undefined，且 title/note/version/typeLabel
 *      全等于服务端新建时的固定值；10 种标记变体除「无标记存量行」外仍全部不得命中。
 *
 * ## 口径边界
 *   不改档案 status（保持 DRAFT，职责文档 §4「留待人工确认」）；不改 dateOnly 本身
 *   （其余日期运算的 UTC 语义是有意设计）。
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { makeIsolatedEngine, mint, req, artifactSnapshot, artifactRestore } from './helpers_v2.mjs';
import { summarizeDailyWindow, localDateOnly } from '../shared/ai_doc_workflow.js';
import {
  OpsEngine, AI_DOC_DAILY_KEY_SOURCE, isValidWorkflowDateKey, resolveWorkflowDateKey,
} from '../shared/engine.js';

const TODAY = '2026-12-09';
const GROUP = 'PG-001';
const NOW = '2026-12-09T10:30:00.000Z';        // 本地 18:30，归档时刻
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';
// 用本地 Date 构造器造样本：不依赖运行机的时区偏移，业务日语义恒定成立。
const LOCAL_NOON = new Date(2026, 11, 9, 10, 0, 0).toISOString();
const LOCAL_EARLY = new Date(2026, 11, 9, 7, 0, 0).toISOString();  // UTC+8 → 2026-12-08T23:00Z

let snap = null;
before(() => { snap = artifactSnapshot(); });
after(() => { artifactRestore(snap); });

const makeEngine = (now = NOW) => makeIsolatedEngine('aidoc_m1m4_', now);

/** 造一条本组当日交流窗口消息（默认本地 10:00，落在业务日 12-09） */
function seedMessage(engine, o = {}) {
  const row = {
    id: o.id || 'dm-fixture',
    from: 'gacct-own-001', to: 'gacct-pma-001',
    fromName: o.fromName || '业主', toName: '项目管理员',
    projectId: o.projectId || GROUP,
    content: o.content || '',
    attachmentIds: o.attachmentIds || [],
    createdAt: o.createdAt || LOCAL_NOON,
    readAt: null, traceId: 't',
  };
  engine.d.directMessages.push(row);
  return row;
}

/** 造一张「私信里发出」的相片附件 —— refType='directMessages' 正是 M3 的起点 */
function seedAttachment(engine, id, o = {}) {
  const att = {
    id, projectId: GROUP, kind: 'photo', mime: 'image/jpeg',
    fileName: `${id}.jpg`, size: 1024, category: 'PHOTO',
    ownerId: 'gacct-own-001',
    refType: 'directMessages', refId: o.refId || 'dm-fixture',
    createdAt: NOW,
  };
  engine.d.attachments.push(att);
  return att;
}

/** 直接改集合后重建运行时索引（fileVisible / 附件归属都读 idx） */
const reindex = (engine) => engine.buildRuntimeIndex();

const dayRows = (engine, date = TODAY) => (engine.d.dailyArchives || [])
  .filter((x) => x && x.projectId === GROUP && x.date === date);

const targetOf = (engine) => (engine.d.archives || [])
  .find((a) => a && a.dailyKey === `${GROUP}|${TODAY}`) || null;

/** 本流程新建、带归属标记的当日档案（R6 用；不能用 targetOf，它会命中伪造行） */
const ownedTargetOf = (engine) => (engine.d.archives || [])
  .find((a) => a && a.dailyKey === `${GROUP}|${TODAY}`
    && a.dailyKeySource === AI_DOC_DAILY_KEY_SOURCE) || null;

/** 伪造一条同组、dailyKey 恰好等于目标键的 documents 档案（直写数据 / 导入路径） */
function forgedArchive(id, extra = {}) {
  return {
    id, projectId: GROUP, type: 'documents', typeLabel: '工程资料',
    title: '伪造的当日汇总', version: 'V1.0', status: 'DRAFT',
    fileIds: [], createdAt: NOW, updatedAt: NOW, deletedAt: null,
    dailyKey: `${GROUP}|${TODAY}`,
    ...extra,
  };
}

const runCount = (engine) => (engine.d.aiWorkflowRuns || []).length;
const workflowEndpoints = ['/api/v2/ai/workflow/push', '/api/v2/ai/workflow/archive'];
// 「非字符串」用数字与对象两种：端点层 String(body.date).trim() 后均为非法格式串。
const invalidDates = ['GARBAGE|PG-001', '2026-13-01', '   ', 12345, { bad: true }];


/* ==========================================================================
 * M1 · 每日归档同日仅 1 行
 * ========================================================================== */

test('M1-1 同日 force 归档两次：dailyArchives 仍 1 行，字段齐全且 texts 形状不变', () => {
  const engine = makeEngine();
  seedMessage(engine, { id: 'dm-m1-1', content: '今日验收记录' });
  reindex(engine);

  const r1 = engine.runDailyArchive({ groupCode: GROUP, today: TODAY });
  assert.equal(r1.archived, 1, `首次归档应成功：${JSON.stringify(r1.details)}`);
  const r2 = engine.runDailyArchive({ groupCode: GROUP, today: TODAY, force: true });
  assert.equal(r2.archived, 1, `force 重跑应仍走归档分支：${JSON.stringify(r2.details)}`);

  const rows = dayRows(engine);
  assert.equal(rows.length, 1, '同 (projectId, date) 不得写出第二行');
  const day = rows[0];
  assert.ok(day.id, '应保留原有 archiveId/id 追溯字段');
  assert.ok(day.archiveId, '应保留 archiveId');
  assert.equal(day.source, 'AI_DOC_AUTO');
  assert.equal(typeof day.textCount, 'number', '应补 textCount');
  assert.equal(typeof day.photoCount, 'number', '应补 photoCount');
  assert.equal(day.textCount, day.texts.length);
  assert.equal(day.photoCount, day.photoFileIds.length);
  assert.ok(Array.isArray(day.texts) && day.texts.every((t) => typeof t === 'string'),
    'AI 行的 texts 必须保持字符串数组形状');
  assert.deepEqual(day.texts, ['业主：今日验收记录'], '重复归档不得重复追加同一行文字');

  const arc = engine.d.archives.find((a) => a.id === day.archiveId);
  assert.ok(arc, 'archiveId 应指向真实档案');
  assert.equal(arc.status, 'DRAFT', '不改产品口径：汇总档案留待人工确认');
});

test('M1-2 自动归档已存在时，显式归档端点仍返回 DAILY_ARCHIVE_EXISTS', () => {
  const engine = makeEngine();
  seedMessage(engine, { id: 'dm-m1-2', content: '端点回归' });
  reindex(engine);
  assert.equal(engine.runDailyArchive({ groupCode: GROUP, today: TODAY }).archived, 1);

  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const r = req(engine, 'POST', '/api/archive/daily', {
    projectId: GROUP, date: TODAY, texts: ['重复归档'], photoFileIds: [],
  }, admin.token);
  assert.equal(r.status, 409, `同日已归档应 409：${JSON.stringify(r.body).slice(0, 200)}`);
  assert.equal(r.body.errCode, 'DAILY_ARCHIVE_EXISTS');
  assert.equal(dayRows(engine).length, 1);
});


/* ==========================================================================
 * M2 · 目标档案精确定位
 * ========================================================================== */

test('M2-1 同组存在标题含日期的别的 documents 档案 → 相片不挂到它上面', () => {
  const engine = makeEngine();
  const decoy = {
    id: 'arc-decoy-m2', projectId: GROUP, type: 'documents', typeLabel: '工程资料',
    title: `施工方案 ${TODAY} 版`, version: 'V1.0', status: 'DRAFT',
    fileIds: [], createdAt: NOW, updatedAt: NOW, deletedAt: null,
  };
  engine.d.archives.push(decoy);
  seedAttachment(engine, 'att-m2-1', { refId: 'dm-m2-1' });
  seedMessage(engine, { id: 'dm-m2-1', content: '现场相片', attachmentIds: ['att-m2-1'] });
  reindex(engine);

  const r = engine.runDailyArchive({ groupCode: GROUP, today: TODAY });
  assert.equal(r.archived, 1, `归档应成功：${JSON.stringify(r.details)}`);
  assert.deepEqual(decoy.fileIds, [], '旧 includes 写法会把相片挂进这个诱导档案');
  const target = targetOf(engine);
  assert.ok(target, '应新建带显式 dailyKey 的当日档案');
  assert.equal(target.dailyKey, `${GROUP}|${TODAY}`);
  assert.equal(target.title, `AI 资料员每日汇总 · ${TODAY}`);
  assert.deepEqual(target.fileIds, ['att-m2-1']);
});

test('M2-2 无 dailyKey 的历史行按固定标题精确相等回退，近似标题不命中', () => {
  const engine = makeEngine();
  const legacyTitle = `AI 资料员每日汇总 · ${TODAY}`;
  const legacy = {
    id: 'arc-legacy-m2', projectId: GROUP, type: 'documents', typeLabel: '工程资料',
    title: legacyTitle, version: 'V1.0', status: 'DRAFT',
    fileIds: [], createdAt: NOW, updatedAt: NOW, deletedAt: null,
  };
  const almost = {
    id: 'arc-almost-m2', projectId: GROUP, type: 'documents', typeLabel: '工程资料',
    title: `${legacyTitle}（副本）`, version: 'V1.0', status: 'DRAFT',
    fileIds: [], createdAt: NOW, updatedAt: NOW, deletedAt: null,
  };
  engine.d.archives.push(almost, legacy);
  seedAttachment(engine, 'att-m2-2', { refId: 'dm-m2-2' });
  seedMessage(engine, { id: 'dm-m2-2', content: '历史档案回退', attachmentIds: ['att-m2-2'] });
  reindex(engine);

  const before = engine.d.archives.length;
  const r = engine.runDailyArchive({ groupCode: GROUP, today: TODAY });
  assert.equal(r.archived, 1, `归档应成功：${JSON.stringify(r.details)}`);
  assert.equal(engine.d.archives.length, before, '不应新建第二份汇总档案');
  assert.equal(targetOf(engine), null, '回退命中历史行时不该另建带 dailyKey 的档案');
  assert.deepEqual(legacy.fileIds, ['att-m2-2'], '相片应挂到标题精确相等的历史行');
  assert.deepEqual(almost.fileIds, [], '近似标题不得命中');
  assert.equal(dayRows(engine)[0].archiveId, legacy.id);
});


/* ==========================================================================
 * M3 · 相片归属与可见性
 * ========================================================================== */

test('M3-1 归档相片 refType/refId 改为 archives/target.id，fileVisible 对可读角色返回 true', () => {
  const engine = makeEngine();
  const att = seedAttachment(engine, 'att-m3-1', { refId: 'dm-m3-1' });
  seedMessage(engine, { id: 'dm-m3-1', content: '两张现场照', attachmentIds: ['att-m3-1'] });
  reindex(engine);

  const supervisor = { userId: 'gacct-sup-001', role: 'SUPERVISOR' };
  assert.equal(engine.fileVisible(att, supervisor), false, '改归属前：私信相片仅收发双方可见');

  const r = engine.runDailyArchive({ groupCode: GROUP, today: TODAY });
  assert.equal(r.archived, 1, `归档应成功：${JSON.stringify(r.details)}`);
  const target = targetOf(engine);
  assert.ok(target);
  assert.equal(att.refType, 'archives');
  assert.equal(att.refId, target.id);
  assert.equal(engine.idx.archivesById.get(String(target.id)), target,
    '新档案必须进 idx.archivesById，否则 fileVisible 仍判 404');
  assert.equal(engine.fileVisible(att, supervisor), true, '监理应能打开档案里的相片');
  assert.equal(engine.fileVisible(att, { userId: 'gacct-adm', role: 'ADMIN' }), true);

  const day = dayRows(engine)[0];
  assert.deepEqual(day.photoFileIds, ['att-m3-1']);
  assert.equal(day.photoCount, 1);
});

test('M3-2 附件索引里找不到的 fid 跳过，不抛错打断归档', () => {
  const engine = makeEngine();
  // 附件在 d.attachments（汇总会收），但故意不重建 idx.attachmentsById（挂载查不到）
  const att = seedAttachment(engine, 'att-m3-2', { refId: 'dm-m3-2' });
  seedMessage(engine, { id: 'dm-m3-2', content: '索引缺行', attachmentIds: ['att-m3-2'] });

  const r = engine.runDailyArchive({ groupCode: GROUP, today: TODAY });
  assert.equal(r.failed, 0, `不得因单个 fid 缺索引整组失败：${JSON.stringify(r.details)}`);
  assert.equal(r.archived, 1);
  assert.deepEqual(targetOf(engine).fileIds, ['att-m3-2'], 'fileIds 仍应正常挂载');
  assert.equal(att.refType, 'directMessages', '找不到索引时跳过归属改写，不伪造');
});


/* ==========================================================================
 * M4 · 本地业务日口径
 * ========================================================================== */

test('M4-1 本地 00:00–08:00（UTC 为前一天）的消息进入当日汇总', () => {
  assert.equal(localDateOnly(LOCAL_EARLY), TODAY);
  assert.equal(localDateOnly(TODAY), TODAY, '纯日期串不做时区换算');
  assert.equal(localDateOnly('not-a-date'), '');
  if (LOCAL_EARLY.slice(0, 10) !== TODAY) {
    assert.equal(LOCAL_EARLY.slice(0, 10), '2026-12-08',
      '反例前提：UTC 切片把这条消息归到前一天（UTC+8 环境）');
  }

  const messages = [{
    id: 'dm-m4-1', projectId: GROUP, from: 'gacct-own-001', fromName: '业主',
    content: '早班巡查', attachmentIds: [], createdAt: LOCAL_EARLY, readAt: null,
  }];
  const prev = summarizeDailyWindow({ groupCode: GROUP, day: '2026-12-08', messages, attachments: [] });
  const cur = summarizeDailyWindow({ groupCode: GROUP, day: TODAY, messages, attachments: [] });
  assert.equal(prev.messageCount, 0, '不应被 UTC 切片算进前一天');
  assert.equal(cur.messageCount, 1, '应进入当日汇总');
  assert.equal(cur.texts[0].content, '早班巡查');
});

test('M4-2 runDailyArchive 端到端：早班消息写进当日日档，不建前一天日档', () => {
  const engine = makeEngine();
  seedMessage(engine, { id: 'dm-m4-2', content: '早班消息', createdAt: LOCAL_EARLY });
  reindex(engine);

  const r = engine.runDailyArchive({ groupCode: GROUP, today: TODAY });
  assert.equal(r.archived, 1, `应归档成功：${JSON.stringify(r.details)}`);
  const day = dayRows(engine)[0];
  assert.ok(day, '当日日档应存在');
  assert.ok(day.texts.some((t) => String(t).includes('早班消息')), '早班消息应进当日日档');
  assert.equal(dayRows(engine, '2026-12-08').length, 0, '不应写前一天日档');
});

test('M4-3 recordDailyAuto 未传 date 时按本地业务日兜底', () => {
  // 本地 07:30（UTC+8 下 = 2026-12-08T23:30Z，UTC 切片会落到 12-08）；
  // 用本地 Date 构造器生成，任何运行机时区下断言都成立。
  const engine = makeEngine(new Date(2026, 11, 9, 7, 30, 0).toISOString());
  const r = engine.recordDailyAuto({ projectId: GROUP, texts: ['自动收口兜底'] }, { traceId: 't', p: null });
  assert.ok(r && r.archive, '自动收口应成功');
  assert.equal(r.archive.date, TODAY, 'date 兜底应与调度器 dateKey / AI 汇总同源');
  assert.equal(dayRows(engine).length, 1);
  assert.equal(dayRows(engine, '2026-12-08').length, 0, '不得落到前一天日档');
});


test('M4-4 手动端点不带 date：按本地业务日归档，不建前一天日档、不漏当日消息', () => {
  // 反例：POST /api/v2/ai/workflow/archive 不带 date 时，
  //   runDailyArchive 的 UTC 兜底会把 dateKey 落到 12-08，而消息过滤已用 localDateOnly，
  //   结果是「写出前一天日档、内容是昨日消息、当日日档为空」。
  const engine = makeEngine(new Date(2026, 11, 9, 7, 30, 0).toISOString());
  seedMessage(engine, { id: 'dm-m4-4-today', content: '当日早班消息', createdAt: LOCAL_EARLY });
  seedMessage(engine, {
    id: 'dm-m4-4-yesterday', content: '昨日早班消息',
    createdAt: new Date(2026, 11, 8, 7, 0, 0).toISOString(),
  });
  reindex(engine);

  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const r = req(engine, 'POST', '/api/v2/ai/workflow/archive', { projectId: GROUP }, admin.token);
  assert.equal(r.status, 200, `手动触发应成功：${JSON.stringify(r.body).slice(0, 300)}`);
  assert.equal(r.body.data.dateKey, TODAY, 'dateKey 兜底应与调度器同源');
  assert.equal(r.body.data.archived, 1, `应归档 1 组：${JSON.stringify(r.body.data.details)}`);

  const day = dayRows(engine)[0];
  assert.ok(day, '应建当日日档');
  assert.ok(day.texts.some((t) => String(t).includes('当日早班消息')), '当日消息不得漏');
  assert.ok(!day.texts.some((t) => String(t).includes('昨日早班消息')), '昨日消息不得混入');
  assert.equal(dayRows(engine, '2026-12-08').length, 0, '不得建前一天日档');
  assert.equal((engine.d.dailyArchives || []).filter((x) => x && x.projectId === GROUP).length, 1);
});


/* ==========================================================================
 * 回归 · 既有行为不退化
 * ========================================================================== */

test('R-1 空日只记 aiWorkflowRuns，不建空档案、不写 dailyArchives', () => {
  const engine = makeEngine();
  const beforeArc = (engine.d.archives || []).length;
  const beforeDay = (engine.d.dailyArchives || []).length;
  const r = engine.runDailyArchive({ groupCode: GROUP, today: TODAY });
  assert.equal(r.empty, 1, `空日应计 empty：${JSON.stringify(r.details)}`);
  assert.equal((engine.d.archives || []).length, beforeArc);
  assert.equal((engine.d.dailyArchives || []).length, beforeDay);
  const run = (engine.d.aiWorkflowRuns || []).find(
    (x) => x && x.groupCode === GROUP && x.kind === 'daily_archive' && x.ok === true,
  );
  assert.ok(run, '空日也要留执行记录，否则会被误判为任务没跑');
  assert.equal(run.detail.empty, true);
});

test('R-2 aiWorkflowGuard 停组跳过，不写档案与日档', () => {
  const engine = makeEngine();
  const g = engine.d.groups.find((x) => x.code === GROUP);
  assert.ok(g);
  g.groupStatus = 'SUSPENDED';
  g.status = 'SUSPENDED';
  seedMessage(engine, { id: 'dm-r2', content: '停组内容' });
  reindex(engine);
  const beforeArc = (engine.d.archives || []).length;
  const beforeDay = (engine.d.dailyArchives || []).length;

  const r = engine.runDailyArchive({ groupCode: GROUP, today: TODAY });
  assert.equal(r.skipped, 1);
  assert.equal(r.details[0].reason, '项目组已停组');
  assert.equal((engine.d.archives || []).length, beforeArc);
  assert.equal((engine.d.dailyArchives || []).length, beforeDay);
});

test('R-3 同日去重仍生效（不带 force 的第二次归档被跳过）', () => {
  const engine = makeEngine();
  seedMessage(engine, { id: 'dm-r3', content: '去重回归' });
  reindex(engine);
  assert.equal(engine.runDailyArchive({ groupCode: GROUP, today: TODAY }).archived, 1);
  const r2 = engine.runDailyArchive({ groupCode: GROUP, today: TODAY });
  assert.equal(r2.skipped, 1);
  assert.equal(r2.details[0].reason, '今日已归档');
  assert.equal(dayRows(engine).length, 1);
});


/* ==========================================================================
 * R7 · 显式非法 date：端点层早失败 + 引擎入口一致口径
 * ========================================================================== */

test('R7-1 两端点显式非法 date → 400 INVALID_DATE，不写执行记录 / 审计 / 日档', () => {
  for (const p of workflowEndpoints) {
    for (const date of invalidDates) {
      const engine = makeEngine();
      const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
      const beforeRuns = runCount(engine);
      const beforeAudit = (engine.d.audit || []).length;
      const beforeDay = (engine.d.dailyArchives || []).length;

      const r = req(engine, 'POST', p, { projectId: GROUP, date }, admin.token);
      assert.equal(r.status, 400, `${p} + ${JSON.stringify(date)} 应 400：${JSON.stringify(r.body).slice(0, 200)}`);
      assert.equal(r.body.errCode, 'INVALID_DATE');
      assert.equal(runCount(engine), beforeRuns, '端点层早失败，不得写 aiWorkflowRuns');
      assert.equal((engine.d.audit || []).length, beforeAudit, '不得写审计');
      assert.equal((engine.d.dailyArchives || []).length, beforeDay, '不得写 dailyArchives');
      assert.ok(!(engine.d.aiWorkflowRuns || []).some((x) => String(x && x.dateKey).includes('GARBAGE')),
        '非法串不得落进 dateKey');
    }
  }
});

test('R7-2 合法 date 优先于兜底；只做格式串校验（2026-02-30 属日历有效性，不拒）', () => {
  // 前提：本地业务日兜底是 12-09，显式给的合法串必须压过它。
  const clock = new Date(2026, 11, 9, 7, 30, 0).toISOString();
  assert.equal(localDateOnly(clock), TODAY);
  for (const p of workflowEndpoints) {
    for (const date of ['2026-12-10', '2026-02-30']) {
      const engine = makeEngine(clock);
      const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
      const r = req(engine, 'POST', p, { projectId: GROUP, date }, admin.token);
      assert.equal(r.status, 200, `${p} + ${date} 应成功：${JSON.stringify(r.body).slice(0, 250)}`);
      assert.equal(r.body.data.dateKey, date, '显式合法 date 必须优先于本地业务日兜底');
      assert.ok((engine.d.aiWorkflowRuns || []).some((x) => x && x.dateKey === date), '应写指定 dateKey 的执行记录');
      assert.ok(!(engine.d.aiWorkflowRuns || []).some((x) => x && x.dateKey === TODAY), '不得回落到兜底日');
    }
  }
});

test('R7-3 不带 date：两端点仍按本地业务日兜底（M4-4 / E-1、E-3 语义不退化）', () => {
  const clock = new Date(2026, 11, 9, 7, 30, 0).toISOString();
  for (const p of workflowEndpoints) {
    const engine = makeEngine(clock);
    seedMessage(engine, { id: 'dm-r7-3', content: '当日早班消息', createdAt: LOCAL_EARLY });
    reindex(engine);
    const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
    const r = req(engine, 'POST', p, { projectId: GROUP }, admin.token);
    assert.equal(r.status, 200, `${p} 不带 date 应成功：${JSON.stringify(r.body).slice(0, 250)}`);
    assert.equal(r.body.data.dateKey, TODAY);
    assert.ok((engine.d.aiWorkflowRuns || []).some((x) => x && x.dateKey === TODAY));
    assert.equal(dayRows(engine, '2026-12-08').length, 0, '不得建前一天日档');
  }
});

test('R7-4 直调两条工作流传非法 opts.today 被拒，且不写 aiWorkflowRuns', () => {
  const bad = ['GARBAGE|PG-001', '2026-13-01', '   ', 12345, null, {}];
  for (const fn of ['runDailyPlanPush', 'runDailyArchive']) {
    for (const today of bad) {
      const engine = makeEngine();
      const before = runCount(engine);
      assert.throws(
        () => engine[fn]({ groupCode: GROUP, today }),
        (e) => e && e.errCode === 'INVALID_DATE' && String(e.message).includes('INVALID_DATE'),
        `${fn} 应拒绝 ${JSON.stringify(today)}`,
      );
      assert.equal(runCount(engine), before, '校验在循环与组内 try/catch 之外，不得写失败组记录');
      assert.equal((engine.d.dailyArchives || []).length, 0);
      assert.equal((engine.d.archives || []).filter((a) => a && a.dailyKey).length, 0);
    }
  }
});

test('R7-5 共用判据边界：undefined 走兜底，格式串合法即放行，其余一律拒绝', () => {
  assert.equal(isValidWorkflowDateKey(TODAY), true);
  assert.equal(isValidWorkflowDateKey('2026-02-30'), true, '不做日历有效性校验');
  assert.equal(isValidWorkflowDateKey('GARBAGE|PG-001'), false);
  assert.equal(isValidWorkflowDateKey('   '), false);
  assert.equal(isValidWorkflowDateKey(12345), false);
  assert.equal(isValidWorkflowDateKey(null), false);
  assert.equal(resolveWorkflowDateKey({ today: TODAY }, NOW), TODAY);
  assert.equal(resolveWorkflowDateKey({ today: undefined }, NOW), localDateOnly(NOW),
    '显式 undefined 等同未传，仍走本地业务日兜底（调度器不被误拒）');
  assert.throws(() => resolveWorkflowDateKey({ today: 'GARBAGE|PG-001' }, NOW),
    (e) => e && e.errCode === 'INVALID_DATE');

  const engine = makeEngine();
  const r = engine.runDailyPlanPush({ groupCode: GROUP, today: undefined });
  assert.equal(r.dateKey, localDateOnly(NOW));
  assert.equal(engine.runDailyArchive({ groupCode: GROUP }).dateKey, localDateOnly(NOW));
});


/* ==========================================================================
 * R6 · 归档目标归属：伪造 dailyKey 不得劫持
 * ========================================================================== */

test('R6-1 同组伪造 dailyKey（无标记 / 标记错误）的档案不得被选为归档目标', () => {
  const engine = makeEngine();
  const noMark = forgedArchive('arc-r6-forged-1');
  const wrongMark = forgedArchive('arc-r6-forged-2', { dailyKeySource: 'IMPORTED' });
  engine.d.archives.push(noMark, wrongMark);
  seedAttachment(engine, 'att-r6-1', { refId: 'dm-r6-1' });
  seedMessage(engine, { id: 'dm-r6-1', content: 'R6 现场相片', attachmentIds: ['att-r6-1'] });
  reindex(engine);

  const r = engine.runDailyArchive({ groupCode: GROUP, today: TODAY });
  assert.equal(r.archived, 1, `归档应成功：${JSON.stringify(r.details)}`);
  assert.deepEqual(noMark.fileIds, [], '旧写法会把相片挂进无标记伪造档案');
  assert.deepEqual(wrongMark.fileIds, [], '旧写法会把相片挂进标记错误的伪造档案');
  const target = ownedTargetOf(engine);
  assert.ok(target, '应新建带 dailyKeySource 标记的当日档案');
  assert.equal(target.dailyKeySource, AI_DOC_DAILY_KEY_SOURCE);
  assert.deepEqual(target.fileIds, ['att-r6-1']);
  assert.equal(dayRows(engine)[0].archiveId, target.id);
  assert.equal(engine.d.attachments.find((a) => a.id === 'att-r6-1').refId, target.id,
    '附件归属仍应写向真实 target（M3 不退化）');
});

test('R6-2 本流程新建的带标记档案仍正常命中并复用（force 重跑不新建）', () => {
  const engine = makeEngine();
  seedAttachment(engine, 'att-r6-2', { refId: 'dm-r6-2' });
  seedMessage(engine, { id: 'dm-r6-2', content: '复用回归', attachmentIds: ['att-r6-2'] });
  reindex(engine);

  const r1 = engine.runDailyArchive({ groupCode: GROUP, today: TODAY });
  assert.equal(r1.archived, 1, JSON.stringify(r1.details));
  const target = ownedTargetOf(engine);
  assert.ok(target, '新建档案必须带来源标记');
  const before = engine.d.archives.length;
  const r2 = engine.runDailyArchive({ groupCode: GROUP, today: TODAY, force: true });
  assert.equal(r2.archived, 1, JSON.stringify(r2.details));
  assert.equal(engine.d.archives.length, before, '不应新建第二份汇总档案');
  assert.equal(ownedTargetOf(engine), target, '应复用同一份带标记档案');
  assert.deepEqual(target.fileIds, ['att-r6-2'], '重复归档不得重复挂同一张相片');
  assert.equal(dayRows(engine).length, 1);
});

test('R6-3 存在伪造 dailyKey 时，M2-2 历史行精确标题回退仍成立', () => {
  const engine = makeEngine();
  const legacyTitle = `AI 资料员每日汇总 · ${TODAY}`;
  const legacy = {
    id: 'arc-r6-legacy', projectId: GROUP, type: 'documents', typeLabel: '工程资料',
    title: legacyTitle, version: 'V1.0', status: 'DRAFT',
    fileIds: [], createdAt: NOW, updatedAt: NOW, deletedAt: null,
  };
  const decoy = forgedArchive('arc-r6-forged-3');
  engine.d.archives.push(decoy, legacy);
  seedAttachment(engine, 'att-r6-3', { refId: 'dm-r6-3' });
  seedMessage(engine, { id: 'dm-r6-3', content: '历史行回退', attachmentIds: ['att-r6-3'] });
  reindex(engine);

  const r = engine.runDailyArchive({ groupCode: GROUP, today: TODAY });
  assert.equal(r.archived, 1, JSON.stringify(r.details));
  assert.deepEqual(decoy.fileIds, [], '伪造行不得命中');
  assert.deepEqual(legacy.fileIds, ['att-r6-3'], '无 dailyKey 的历史行仍按固定标题精确回退');
  assert.equal(ownedTargetOf(engine), null, '回退命中时不另建带标记档案');
  assert.equal(dayRows(engine)[0].archiveId, legacy.id);
});


/* ==========================================================================
 * UP · 跨版本升级兼容（复刻 QA probe3）+ R6 兼容分支严格性
 * ========================================================================== */

/**
 * 逐字段复刻 ea86f0f:shared/engine.js:2726-2747 新建 target 的形状。
 * 该版本**没有** dailyKeySource 字段 —— 这正是升级后存量自动日档的特征。
 * 不直接 import 父版本引擎：测试不应依赖运行机上有 git / tar / 历史检出。
 *
 * @param {string} id 档案 id
 * @param {object} [extra] 覆盖字段（用于标记变体与启发式扰动）
 * @returns {object} 升级前自动汇总档案
 */
function preUpgradeArchive(id, extra = {}) {
  return {
    id, projectId: GROUP, type: 'documents', typeLabel: '工程资料',
    title: `AI 资料员每日汇总 · ${TODAY}`,
    dailyKey: `${GROUP}|${TODAY}`,
    version: 'V1.0', status: 'DRAFT', fileIds: [],
    note: `由 AI 资料员于 ${TODAY} 18:30 自动汇总当日交流窗口内容`,
    createdBy: 'gacct-aid-001', createdAt: NOW, updatedAt: NOW,
    deletedAt: null, traceId: 't',
    ...extra,
  };
}

/**
 * 跨版本升级链路：build(seed) 造「升级前」库状态 → store.json 落盘 →
 * 在**同一 dataDir** 重新构造引擎（等价升级后加载同一份 store）。
 * 与 QA probe3 的 ① 旧引擎产出 ② 序列化到同一 dataDir ③ 新引擎加载 同构。
 *
 * @param {(seed: object) => void} build 造存量状态
 * @returns {{engine: object, dir: string}}
 */
function upgradedEngine(build) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_r6_upgrade_'));
  const seed = new OpsEngine({ dataDir: dir, now: () => NOW });
  build(seed);
  seed.store.flush(true);   // 立即落盘，不走 100ms 防抖
  const engine = new OpsEngine({ dataDir: dir, now: () => NOW });
  engine.buildRuntimeIndex();
  return { engine, dir };
}

/** 造一份「父版本跑过一次存档」的库状态：无标记档案 + 相片 + 日档行 + 执行记录 */
function buildPreUpgradeState(seed, archiveId) {
  const pre = preUpgradeArchive(archiveId, { fileIds: ['att-up-1'] });
  seed.d.archives.push(pre);
  seedAttachment(seed, 'att-up-1', { refId: 'dm-up-1' });
  seedMessage(seed, { id: 'dm-up-1', content: '存量相片', attachmentIds: ['att-up-1'] });
  seed.buildRuntimeIndex();
  const r = seed.runDailyArchive({ groupCode: GROUP, today: TODAY });
  assert.equal(r.archived, 1, `存量状态应归档成功：${JSON.stringify(r.details)}`);
  assert.equal(pre.dailyKeySource, undefined, '父版本产出的档案没有 dailyKeySource');
  assert.equal(dayRows(seed)[0].archiveId, pre.id);
}

test('UP-1 跨版本升级：无标记存量日档被复用，force 重跑不建双档案、archiveId 不漂移', () => {
  const { engine, dir } = upgradedEngine((seed) => buildPreUpgradeState(seed, 'arc-up-1'));
  try {
    const key = `${GROUP}|${TODAY}`;
    const loaded = (engine.d.archives || []).find((a) => a && a.dailyKey === key);
    assert.ok(loaded, '升级后应读到存量自动档案');
    assert.equal(loaded.dailyKeySource, undefined, '升级不得回填标记');
    assert.equal(loaded.note, `由 AI 资料员于 ${TODAY} 18:30 自动汇总当日交流窗口内容`);
    assert.equal(dayRows(engine)[0].archiveId, loaded.id, '升级前 archiveId 应指向存量档案');

    seedAttachment(engine, 'att-up-2', { refId: 'dm-up-2' });
    seedMessage(engine, { id: 'dm-up-2', content: '升级后相片', attachmentIds: ['att-up-2'] });
    engine.buildRuntimeIndex();

    const before = (engine.d.archives || []).filter((a) => a && a.dailyKey === key).length;
    const r1 = engine.runDailyArchive({ groupCode: GROUP, today: TODAY, force: true });
    assert.equal(r1.archived, 1, `force 重跑应成功：${JSON.stringify(r1.details)}`);
    const after = (engine.d.archives || []).filter((a) => a && a.dailyKey === key);
    assert.equal(before, 1, '反例前提：升级后同键档案仅 1 份');
    assert.equal(after.length, 1, 'force 重跑不得新建第二份同键档案（9702b3c 回归）');
    assert.equal(after[0].id, loaded.id, '必须复用存量档案');
    assert.equal(after[0].dailyKeySource, undefined, '不得惰性回填 dailyKeySource');
    assert.deepEqual([...after[0].fileIds].sort(), ['att-up-1', 'att-up-2'],
      '新旧相片都应挂在原档案上，不得留孤儿');
    assert.equal((engine.d.archives || []).filter((a) => a && a.dailyKeySource === AI_DOC_DAILY_KEY_SOURCE).length, 0,
      '不应出现带标记的新档案');
    assert.equal(dayRows(engine).length, 1, 'dailyArchives 仍 1 行');
    assert.equal(dayRows(engine)[0].archiveId, loaded.id, 'day.archiveId 不得漂移');
    assert.ok(dayRows(engine)[0].texts.some((x) => String(x).includes('升级后相片')));
    assert.equal(engine.d.attachments.find((a) => a.id === 'att-up-2').refId, loaded.id,
      '新相片 refId 仍应指向真实 target（M3 不退化）');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('UP-2 跨版本升级：aiWorkflowRuns 无当日记录且不带 force 也不新建档案', () => {
  const { engine, dir } = upgradedEngine((seed) => buildPreUpgradeState(seed, 'arc-up-2'));
  try {
    const key = `${GROUP}|${TODAY}`;
    const loaded = (engine.d.archives || []).find((a) => a && a.dailyKey === key);
    assert.ok(loaded);
    // 模拟保留期裁剪 / 快照恢复：当日执行记录没了，不带 force 也会走归档分支
    engine.d.aiWorkflowRuns = [];
    engine.buildRuntimeIndex();
    seedAttachment(engine, 'att-up-3', { refId: 'dm-up-3' });
    seedMessage(engine, { id: 'dm-up-3', content: '无执行记录相片', attachmentIds: ['att-up-3'] });
    engine.buildRuntimeIndex();

    const r = engine.runDailyArchive({ groupCode: GROUP, today: TODAY });
    assert.equal(r.archived, 1, `应走归档分支：${JSON.stringify(r.details)}`);
    assert.equal((engine.d.archives || []).filter((a) => a && a.dailyKey === key).length, 1,
      '不得新建第二份同键档案');
    assert.equal(dayRows(engine).length, 1);
    assert.equal(dayRows(engine)[0].archiveId, loaded.id, 'day.archiveId 不得漂移');
    assert.ok(loaded.fileIds.includes('att-up-3'), '相片应挂到存量档案');
    assert.equal(loaded.dailyKeySource, undefined, '不得惰性回填标记');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('UP-3 兼容分支严格性：10 种标记变体与 4 种启发式扰动不放宽 R6', () => {
  // 用「存量自动档案」形状造变体：若把 === undefined 放宽成 falsy，
  // 错误值 / null 等 9 类就会经兼容分支命中，本用例必挂。
  const variants = [
    ['无标记', {}],
    ['错误值', { dailyKeySource: 'IMPORTED' }],
    ['小写', { dailyKeySource: 'ai_doc_auto' }],
    ['尾部空格', { dailyKeySource: 'AI_DOC_AUTO ' }],
    ['首部空格', { dailyKeySource: ' AI_DOC_AUTO' }],
    ['连字符', { dailyKeySource: 'AI-DOC-AUTO' }],
    ['数字', { dailyKeySource: 1 }],
    ['对象', { dailyKeySource: { v: 'AI_DOC_AUTO' } }],
    ['数组', { dailyKeySource: ['AI_DOC_AUTO'] }],
    ['null', { dailyKeySource: null }],
  ];
  for (const [label, extra] of variants) {
    const engine = makeEngine();
    const decoy = preUpgradeArchive(`arc-up-var-${label}`, extra);
    engine.d.archives.push(decoy);
    seedAttachment(engine, 'att-up-var', { refId: 'dm-up-var' });
    seedMessage(engine, { id: 'dm-up-var', content: '变体回归', attachmentIds: ['att-up-var'] });
    reindex(engine);

    const r = engine.runDailyArchive({ groupCode: GROUP, today: TODAY });
    assert.equal(r.archived, 1, `[${label}] 归档应成功：${JSON.stringify(r.details)}`);
    const owned = ownedTargetOf(engine);
    if (label === '无标记') {
      assert.equal(owned, null, '存量自动档案应被复用，不新建带标记档案');
      assert.deepEqual(decoy.fileIds, ['att-up-var']);
      assert.equal(dayRows(engine)[0].archiveId, decoy.id);
      assert.equal(decoy.dailyKeySource, undefined);
    } else {
      assert.ok(owned, `[${label}] 应新建带标记档案`);
      assert.deepEqual(decoy.fileIds, [], `[${label}] 标记非严格 undefined，不得命中`);
      assert.ok(owned.fileIds.includes('att-up-var'), `[${label}] 相片应挂到新建档案`);
      assert.equal(dayRows(engine)[0].archiveId, owned.id);
    }
  }

  // 启发式四字段缺一不可：只有全等于服务端固定值才允许无标记行命中
  const perturbations = [
    ['title', { title: `AI 资料员每日汇总 · ${TODAY}（副本）` }],
    ['note', { note: '人工改过的说明' }],
    ['version', { version: 'V2.0' }],
    ['typeLabel', { typeLabel: '其他资料' }],
  ];
  for (const [label, extra] of perturbations) {
    const engine = makeEngine();
    const decoy = preUpgradeArchive(`arc-up-heur-${label}`, extra);
    engine.d.archives.push(decoy);
    seedAttachment(engine, 'att-up-heur', { refId: 'dm-up-heur' });
    seedMessage(engine, { id: 'dm-up-heur', content: '启发式回归', attachmentIds: ['att-up-heur'] });
    reindex(engine);

    const r = engine.runDailyArchive({ groupCode: GROUP, today: TODAY });
    assert.equal(r.archived, 1, `[${label}] 归档应成功：${JSON.stringify(r.details)}`);
    assert.deepEqual(decoy.fileIds, [], `[${label}] 字段不等不得经兼容分支命中`);
    const owned = ownedTargetOf(engine);
    assert.ok(owned, `[${label}] 应新建带标记档案`);
    assert.ok(owned.fileIds.includes('att-up-heur'));
  }
});
