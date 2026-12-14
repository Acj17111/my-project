/**
 * tests/test_archive_put_guard_v2.mjs · D-S3：已归档档案不可原地改写，归档动作不可绕过
 *
 * 背景：PUT /api/archives/{id} 此前只拦 status === 'SEALED'，于是
 *   ① 调用方可直接 PUT {status:'ARCHIVED'} 把 DRAFT 写成已归档 —— 绕过
 *      POST /api/archives/{id}/archive（那个才落 backupJobs + 备份包 + ARCHIVE_ACTION 审计）；
 *   ② 已是 ARCHIVED 的档案仍可原地改 title / version，无快照、无前后差异，
 *      审计只留一条不带 diff 的 ARCHIVE_UPDATE。
 *
 * 本文件锁住修复后的四条不变量：
 *   ① PUT 带 status → 409 INVALID_ARCHIVE_STATE，档案状态不变、无备份、无 ARCHIVE_ACTION 审计
 *   ② 被拒后仍可走正式归档入口 POST /api/archives/{id}/archive（状态机没被掐断）
 *   ③ ARCHIVED 档案 PUT 改 title / version → 409，原值不变；PUT 改 note → 200
 *   ④ ARCHIVE_UPDATE 审计 detail 为 JSON，含 before / after / changes 前后值
 *
 * 运行：node --test tests/test_archive_put_guard_v2.mjs
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeEngine, req, login } from './helpers_v2.mjs';
import { ARCHIVE_TYPES } from '../shared/auth.js';
import { ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const PG = 'PG-001';

const seedArchiveId = (groupNo, type) =>
  `arc-${String(groupNo).padStart(3, '0')}-${String(ARCHIVE_TYPES.indexOf(type) + 1).padStart(3, '0')}`;

let engine, dataDir, adminTok;

before(() => {
  ({ engine, dataDir } = makeEngine('wb_putguard_'));
  adminTok = login(engine, 'admin', ADMIN_PASSWORD);
});

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** 新建一条 DRAFT 档案（服务端建档恒为 DRAFT），返回 id */
function makeDraft(title) {
  const r = req(engine, 'POST', '/api/archives', { projectId: PG, type: 'documents', title, version: 'v1' }, adminTok);
  assert.equal(r.status, 200, '夹具：新建 DRAFT 档案应 200');
  assert.equal(r.body.data.item.status, 'DRAFT', '夹具：新建档案应为 DRAFT');
  return r.body.data.item.id;
}

test('PUT 带 status → 409 INVALID_ARCHIVE_STATE，不得绕过 /archive', () => {
  const id = makeDraft('D-S3 草稿档案 甲');
  const backupBefore = (engine.d.backupJobs || []).length;
  const actionAuditBefore = engine.d.audit.filter((a) => a.action === 'ARCHIVE_ACTION').length;

  const put = req(engine, 'PUT', `/api/archives/${id}`, { status: 'ARCHIVED' }, adminTok);
  assert.equal(put.status, 409, 'PUT 改 status 应 409');
  assert.equal(put.body.errCode, 'INVALID_ARCHIVE_STATE', '应报 INVALID_ARCHIVE_STATE');

  // 状态不变、无备份作业、无 ARCHIVE_ACTION 审计（= 没绕过正式归档入口）
  const raw = engine.idx.archivesById.get(id);
  assert.equal(raw.status, 'DRAFT', '被拒的 PUT 不得改状态');
  assert.equal((engine.d.backupJobs || []).length, backupBefore, '被拒的 PUT 不得产生备份作业');
  assert.equal(engine.d.audit.filter((a) => a.action === 'ARCHIVE_ACTION').length, actionAuditBefore,
    '被拒的 PUT 不得产生 ARCHIVE_ACTION 审计');
});

test('PUT 带 status（即使与现值相同）也拒绝：status 不走 PUT 通道', () => {
  const id = makeDraft('D-S3 草稿档案 乙');
  const put = req(engine, 'PUT', `/api/archives/${id}`, { status: 'DRAFT', note: '顺带改备注' }, adminTok);
  assert.equal(put.status, 409, 'PUT 只要带 status 就应 409');
  assert.equal(put.body.errCode, 'INVALID_ARCHIVE_STATE');
  // 整条请求被拒：note 也不得写入（拒绝发生在任何落库之前）
  assert.notEqual(engine.idx.archivesById.get(id).note, '顺带改备注', '被拒请求不得部分写入');
});

test('被拒后正式归档入口仍可用：POST /api/archives/{id}/archive 正常落备份', () => {
  const id = makeDraft('D-S3 草稿档案 丙');
  req(engine, 'PUT', `/api/archives/${id}`, { status: 'ARCHIVED' }, adminTok);

  const backupBefore = (engine.d.backupJobs || []).length;
  const arch = req(engine, 'POST', `/api/archives/${id}/archive`, {}, adminTok);
  assert.equal(arch.status, 200, '正式归档应 200');
  assert.equal(engine.idx.archivesById.get(id).status, 'ARCHIVED', '归档后状态应为 ARCHIVED');
  assert.equal((engine.d.backupJobs || []).length, backupBefore + 1, '正式归档应落一条 backupJobs');
  assert.ok(engine.d.audit.some((a) => a.action === 'ARCHIVE_ACTION' && String(a.detail).includes(id)),
    '正式归档应写 ARCHIVE_ACTION 审计');
  assert.ok(arch.body.data.backup && arch.body.data.backup.key, '响应应含备份 key');
});

test('ARCHIVED 档案 PUT 改 title / version → 409，原值不变', () => {
  const id = seedArchiveId(1, 'documents'); // 种子档案 status 均为 ARCHIVED
  const raw = engine.idx.archivesById.get(id);
  assert.equal(raw.status, 'ARCHIVED', '夹具：种子档案应为 ARCHIVED');
  const { title, version } = raw;

  const putTitle = req(engine, 'PUT', `/api/archives/${id}`, { title: '偷改标题' }, adminTok);
  assert.equal(putTitle.status, 409, '已归档档案改标题应 409');
  assert.equal(putTitle.body.errCode, 'INVALID_ARCHIVE_STATE');
  assert.equal(raw.title, title, '被拒后 title 不得变');

  const putVersion = req(engine, 'PUT', `/api/archives/${id}`, { version: 'V9.9' }, adminTok);
  assert.equal(putVersion.status, 409, '已归档档案改版本应 409');
  assert.equal(putVersion.body.errCode, 'INVALID_ARCHIVE_STATE');
  assert.equal(raw.version, version, '被拒后 version 不得变');

  // 混着改：title 变 + note 变 → 整条被拒，note 也不得落库
  const putMixed = req(engine, 'PUT', `/api/archives/${id}`, { title: '偷改标题二', note: '顺带备注' }, adminTok);
  assert.equal(putMixed.status, 409, 'title 变更应整条拒绝');
  assert.equal(raw.title, title);
  assert.notEqual(raw.note, '顺带备注', '被拒请求不得部分写入 note');
});

test('ARCHIVED 档案 PUT 只改 note → 仍 200（说明性字段放行）', () => {
  const id = seedArchiveId(2, 'documents');
  const raw = engine.idx.archivesById.get(id);
  assert.equal(raw.status, 'ARCHIVED', '夹具：种子档案应为 ARCHIVED');

  const put = req(engine, 'PUT', `/api/archives/${id}`, { note: 'D-S3 备注更新' }, adminTok);
  assert.equal(put.status, 200, '已归档档案改备注应 200');
  assert.equal(raw.note, 'D-S3 备注更新', 'note 应落库');
  assert.equal(raw.status, 'ARCHIVED', 'status 不应被顺带改动');
});

test('ARCHIVED 档案回传同值 title/version 的幂等 PUT 不误伤', () => {
  const id = seedArchiveId(3, 'documents');
  const raw = engine.idx.archivesById.get(id);
  const { title, version } = raw;

  const put = req(engine, 'PUT', `/api/archives/${id}`, { title, version, note: '幂等回传' }, adminTok);
  assert.equal(put.status, 200, '同值回传不应报 409');
  assert.equal(raw.title, title, 'title 不变');
  assert.equal(raw.version, version, 'version 不变');
  assert.equal(raw.note, '幂等回传');
});

test('DRAFT 档案 PUT 改 title / version 仍允许（未归档不冻结）', () => {
  const id = makeDraft('D-S3 草稿档案 丁');
  const put = req(engine, 'PUT', `/api/archives/${id}`, { title: 'D-S3 草稿改名', version: 'v2' }, adminTok);
  assert.equal(put.status, 200, 'DRAFT 档案可原地改 title/version');
  const raw = engine.idx.archivesById.get(id);
  assert.equal(raw.title, 'D-S3 草稿改名');
  assert.equal(raw.version, 'v2');
  assert.equal(raw.status, 'DRAFT');
});

test('ARCHIVE_UPDATE 审计 detail 为 JSON，含 before / after / changes 前后值', () => {
  const id = seedArchiveId(4, 'documents');
  const raw = engine.idx.archivesById.get(id);
  const before = raw.note;

  const newNote = 'D-S3 审计前 后值探针';
  const put = req(engine, 'PUT', `/api/archives/${id}`, { note: newNote }, adminTok);
  assert.equal(put.status, 200);

  const logs = engine.d.audit.filter((a) => a.action === 'ARCHIVE_UPDATE' && String(a.detail).includes(id));
  assert.ok(logs.length > 0, '应写一条 ARCHIVE_UPDATE 审计');
  const detail = JSON.parse(logs[logs.length - 1].detail);
  assert.equal(detail.archiveId, id);
  assert.deepEqual(detail.before, { title: raw.title, version: raw.version, note: before, status: 'ARCHIVED' });
  assert.deepEqual(detail.after, { title: raw.title, version: raw.version, note: newNote, status: 'ARCHIVED' });
  assert.deepEqual(detail.changes, { note: [before, newNote] }, 'changes 应记 [改前, 改后]');
});
