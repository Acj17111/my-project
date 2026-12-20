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
 * ## 口径边界
 *   不改档案 status（保持 DRAFT，职责文档 §4「留待人工确认」）；不改 dateOnly 本身
 *   （其余日期运算的 UTC 语义是有意设计）。
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

import { makeIsolatedEngine, mint, req, artifactSnapshot, artifactRestore } from './helpers_v2.mjs';
import { summarizeDailyWindow, localDateOnly } from '../shared/ai_doc_workflow.js';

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
