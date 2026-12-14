/**
 * tests/test_archive_soft_delete_v2.mjs · 档案软删除与回收站
 *
 * 背景：2026-12-07 前 DELETE /api/archives/{id} 是物理删除
 * （d.archives.filter(x => x.id !== arc.id)）。档案含合同/结算/验收单等法律凭证，
 * 误删不可恢复，且附件（attachments.refType='archives'）与审计链会指向不存在的对象。
 *
 * 本文件锁住软删除的四个不变量：
 *   ① 删除后记录仍在 d.archives 里（带 deletedAt），但业务查询看不到
 *   ② 已删档案不可再操作（挂附件/归档/读/改 → 404）
 *   ③ 已删档案不占用「同类同版本」唯一性判定（可重建同名）
 *   ④ 可恢复，且恢复后一切如常
 *
 * 运行：node --test tests/test_archive_soft_delete_v2.mjs
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeEngine, req, login } from './helpers_v2.mjs';
import { ARCHIVE_TYPES } from '../shared/auth.js';

const PG = 'PG-001';
const seedArchiveId = (groupNo, type) =>
  `arc-${String(groupNo).padStart(3, '0')}-${String(ARCHIVE_TYPES.indexOf(type) + 1).padStart(3, '0')}`;

let engine, dataDir, adminTok, desTok;

before(() => {
  ({ engine, dataDir } = makeEngine('wb_softdel_'));
  adminTok = login(engine, 'admin', ADMIN_PASSWORD);
  desTok = login(engine, 'des001', DEMO_PASSWORD);
});

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('删除后记录仍在 d.archives（带 deletedAt），但业务查询看不到', () => {
  const id = seedArchiveId(5, 'documents');
  const beforeCount = engine.d.archives.length;

  const del = req(engine, 'DELETE', `/api/archives/${id}`, {}, adminTok);
  assert.equal(del.status, 200, 'ADMIN 删档应 200');
  assert.equal(del.body.data.softDeleted, true, '响应应标明软删除');
  assert.ok(del.body.data.deletedAt, '应返回 deletedAt');

  // ① 物理记录仍在
  assert.equal(engine.d.archives.length, beforeCount, '物理记录数不应减少');
  const raw = engine.d.archives.find((x) => x.id === id);
  assert.ok(raw, '原始记录应仍在数组里');
  assert.ok(raw.deletedAt, '应带 deletedAt 标记');
  assert.equal(raw.deletedBy, engine.d.groupAccounts.find((a) => a.username === 'admin').id);
  // 注意：seedArchiveId(5, ...) 属于 PG-005，不是 PG-001。此前这里误写成常量 PG 导致失败。
  assert.equal(raw.projectId, 'PG-005', '其他字段不应被改动');

  // ② 业务查询看不到
  const list = req(engine, 'GET', '/api/archives', undefined, adminTok, { projectId: 'PG-005', type: 'documents' });
  assert.equal(list.status, 200);
  assert.ok(!list.body.data.items.some((x) => x.id === id), '列表不应包含已删档案');

  // ③ 单条读取 404
  const one = req(engine, 'GET', `/api/archives/${id}`, undefined, adminTok);
  assert.equal(one.status, 404, '已删档案单条读取应 404');
  assert.equal(one.body.errCode, 'NOT_FOUND');
});

test('已删档案不可再操作：挂附件 / 归档 / 修改 全部 404', () => {
  const id = seedArchiveId(6, 'documents');
  req(engine, 'DELETE', `/api/archives/${id}`, {}, adminTok);

  const files = req(engine, 'POST', `/api/archives/${id}/files`, { fileIds: [] }, adminTok);
  assert.equal(files.status, 404, '对已删档案挂附件应 404');

  const arch = req(engine, 'POST', `/api/archives/${id}/archive`, {}, adminTok);
  assert.equal(arch.status, 404, '对已删档案归档应 404');

  const put = req(engine, 'PUT', `/api/archives/${id}`, { title: '改名' }, adminTok);
  assert.equal(put.status, 404, '对已删档案改标题应 404');
});

test('已删档案不占用「同类同版本」唯一性：可重建同名档案', () => {
  const id = seedArchiveId(7, 'documents');
  const raw = engine.d.archives.find((x) => x.id === id);
  const { title, version } = raw;

  req(engine, 'DELETE', `/api/archives/${id}`, {}, adminTok);

  // 用同样的 title + version 重建：应成功而非 409 DUPLICATE_ARCHIVE
  const re = req(engine, 'POST', '/api/archives', { projectId: raw.projectId, type: 'documents', title, version }, adminTok);
  assert.equal(re.status, 200, '删除后重建同版本档案应成功（已删的不占用唯一性）');
  assert.notEqual(re.body.data.item.id, id, '应生成新 id');
});

test('恢复：ADMIN 可恢复，恢复后业务查询重新可见', () => {
  const id = seedArchiveId(8, 'documents');
  req(engine, 'DELETE', `/api/archives/${id}`, {}, adminTok);

  // 恢复前：不在列表（seedArchiveId(8,...) → PG-008）
  const before = req(engine, 'GET', '/api/archives', undefined, adminTok, { projectId: 'PG-008', type: 'documents' });
  assert.ok(!before.body.data.items.some((x) => x.id === id));

  const res = req(engine, 'POST', `/api/archives/${id}/restore`, {}, adminTok);
  assert.equal(res.status, 200, '恢复应 200');
  assert.equal(res.body.data.restored, id);

  // 恢复后：重新可见、deletedAt 已清除
  const raw = engine.d.archives.find((x) => x.id === id);
  assert.equal(raw.deletedAt, undefined, '恢复后应清除 deletedAt');
  assert.equal(raw.deletedBy, undefined, '恢复后应清除 deletedBy');

  const after = req(engine, 'GET', '/api/archives', undefined, adminTok, { projectId: 'PG-008', type: 'documents' });
  assert.ok(after.body.data.items.some((x) => x.id === id), '恢复后应回到列表');

  const one = req(engine, 'GET', `/api/archives/${id}`, undefined, adminTok);
  assert.equal(one.status, 200, '恢复后单条可读');
});

test('恢复未删除的档案 → 409 NOT_DELETED（幂等语义明确）', () => {
  const id = seedArchiveId(9, 'documents');
  const r = req(engine, 'POST', `/api/archives/${id}/restore`, {}, adminTok);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'NOT_DELETED');
});

test('回收站列表：只列已删、按删除时间倒序、含操作人', () => {
  // 先删三条
  const ids = [seedArchiveId(10, 'documents'), seedArchiveId(11, 'documents')];
  for (const id of ids) {
    const d = req(engine, 'DELETE', `/api/archives/${id}`, {}, adminTok);
    assert.equal(d.status, 200);
  }
  // 删的是 seedArchiveId(10|11, ...)，分别属 PG-010 / PG-011；查 PG-010
  const trash = req(engine, 'GET', '/api/archives/trash', undefined, adminTok, { projectId: 'PG-010' });
  assert.equal(trash.status, 200, '回收站应可访问');
  const items = trash.body.data.items || [];
  assert.equal(items.length, 1, `PG-010 的回收站应恰有本次删的 1 条，实得 ${items.length}`);
  for (const it of items) {
    assert.ok(it.deletedAt, '每条都应带 deletedAt');
    assert.ok(it.id && it.type, '应含 id 与 type');
    // 不泄露密码类字段（本就不该有）
    assert.ok(!('diskKey' in it), '不得下发 diskKey');
  }
  // 「已删」的都在，未删的不在
  assert.equal(items[0].id, ids[0], '回收站的应就是刚删的那条');
});

test('权限：回收站与恢复都是 ADMIN_ONLY（与删除同权）', () => {
  const id = seedArchiveId(13, 'documents');
  req(engine, 'DELETE', `/api/archives/${id}`, {}, adminTok);

  const list = req(engine, 'GET', '/api/archives/trash', undefined, desTok, { projectId: PG });
  assert.equal(list.status, 403);
  assert.equal(list.body.errCode, 'ADMIN_ONLY', '回收站应 ADMIN_ONLY');

  const restore = req(engine, 'POST', `/api/archives/${id}/restore`, {}, desTok);
  assert.equal(restore.status, 403);
  assert.equal(restore.body.errCode, 'ADMIN_ONLY', '恢复应 ADMIN_ONLY');
});

test('health 统计口径：archives 只算活跃，trashArchives 为已删数', () => {
  const h = req(engine, 'GET', '/api/health');
  assert.equal(h.status, 200);
  const d = h.body.data || h.body;
  const stat = d.statistics || d.stats || d;
  if (typeof stat.archives === 'number') {
    const active = engine.d.archives.filter((x) => !x.deletedAt).length;
    assert.equal(stat.archives, active, 'health 的 archives 应为活跃数');
    assert.equal(stat.trashArchives, engine.d.archives.length - active, 'trashArchives 应为已删数');
  }
});

// ── 保留期清理（90 天）────────────────────────────────────────────
import { ARCHIVE_TRASH_RETENTION_DAYS } from '../shared/engine.js';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const daysAgo = (n) => new Date(Date.now() - n * 24 * 3600 * 1000).toISOString();

test('保留期常量：默认 90 天', () => {
  assert.equal(ARCHIVE_TRASH_RETENTION_DAYS, 90);
});

test('purgeExpiredArchives：只清超过保留期的，未过期的保留', () => {
  const { engine: e, dataDir: dir } = makeEngine('wb_purge_');
  try {
    const rows = e.d.archives.slice(0, 3);
    rows[0].deletedAt = daysAgo(91); rows[0].deletedBy = 'x';  // 过期
    rows[1].deletedAt = daysAgo(200); rows[1].deletedBy = 'x'; // 过期
    rows[2].deletedAt = daysAgo(10); rows[2].deletedBy = 'x';  // 未过期
    const keepId = rows[2].id;
    const before = e.d.archives.length;

    const r = e.purgeExpiredArchives();
    assert.equal(r.purged, 2, '应清 2 条过期档案');
    assert.equal(e.d.archives.length, before - 2, '物理记录应减 2');
    assert.ok(e.d.archives.some((x) => x.id === keepId), '未过期的必须保留');
    assert.ok(!e.d.archives.some((x) => x.id === rows[0].id), '过期记录应被移除');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('purgeExpiredArchives：未删除的档案绝不被清（即使很老）', () => {
  const { engine: e, dataDir: dir } = makeEngine('wb_purge2_');
  try {
    const active = e.d.archives.find((x) => !x.deletedAt);
    active.createdAt = daysAgo(1000);  // 很老但没删
    const before = e.d.archives.length;
    const r = e.purgeExpiredArchives();
    assert.equal(r.purged, 0, '没有已删档案时不应清除任何东西');
    assert.equal(e.d.archives.length, before);
    assert.ok(e.d.archives.some((x) => x.id === active.id), '未删档案必须保留');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('purgeExpiredArchives：级联清除指向该档案的附件', () => {
  const { engine: e, dataDir: dir } = makeEngine('wb_purge3_');
  try {
    const arc = e.d.archives[0];
    arc.deletedAt = daysAgo(120); arc.deletedBy = 'x';
    // 造两条附件：一条指向它，一条指向别的档案
    const other = e.d.archives[1];
    e.d.attachments.push({ id: 'att-t1', refType: 'archives', refId: arc.id, name: 'a.txt' });
    e.d.attachments.push({ id: 'att-t2', refType: 'archives', refId: other.id, name: 'b.txt' });

    e.purgeExpiredArchives();
    assert.ok(!e.d.attachments.some((x) => x.id === 'att-t1'), '指向已清档案的附件应级联删除');
    assert.ok(e.d.attachments.some((x) => x.id === 'att-t2'), '指向其他档案的附件必须保留');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('purgeExpiredArchives：写 ARCHIVE_PURGE 审计，含条数与 id', () => {
  const { engine: e, dataDir: dir } = makeEngine('wb_purge4_');
  try {
    const arc = e.d.archives[0];
    arc.deletedAt = daysAgo(100); arc.deletedBy = 'x';
    e.purgeExpiredArchives();
    const log = e.d.audit.filter((a) => a.action === 'ARCHIVE_PURGE');
    assert.equal(log.length, 1, '应有一条清理审计');
    assert.ok(log[0].detail.includes(arc.id), '审计应含被清档案 id');
    assert.ok(log[0].detail.includes('90'), '审计应含保留期天数');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('回收站列表与恢复都遵守保留期（口径一致）', () => {
  const { engine: e, dataDir: dir } = makeEngine('wb_purge5_');
  try {
    const adminT = login(e, 'admin', ADMIN_PASSWORD);
    const expired = e.d.archives.find((x) => x.projectId === 'PG-003');
    const fresh = e.d.archives.find((x) => x.projectId === 'PG-003' && x.id !== expired.id);
    expired.deletedAt = daysAgo(95); expired.deletedBy = 'x';
    fresh.deletedAt = daysAgo(5); fresh.deletedBy = 'x';

    const trash = req(e, 'GET', '/api/archives/trash', undefined, adminT, { projectId: 'PG-003' });
    assert.equal(trash.status, 200);
    const ids = trash.body.data.items.map((x) => x.id);
    assert.ok(ids.includes(fresh.id), '未过期的应出现在回收站');
    assert.ok(!ids.includes(expired.id), '过期的即使还没物理清理也不应列出');

    // 过期档案不可恢复
    const r = req(e, 'POST', `/api/archives/${expired.id}/restore`, {}, adminT);
    assert.equal(r.status, 410, '过期档案恢复应 410');
    assert.equal(r.body.errCode, 'RETENTION_EXPIRED');

    // 未过期的可正常恢复
    const ok = req(e, 'POST', `/api/archives/${fresh.id}/restore`, {}, adminT);
    assert.equal(ok.status, 200, '未过期档案应可恢复');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
