#!/usr/bin/env node
// QA-F02/F03/F04 修复专项证据（一次性自测脚本，不入 tests/）
// F02: serviceChats 落库带 projectId → 计入封存包 manifest、封存事务清空；无 projectId 行自然跳过
// F03: 显式每日归档同项目同日第二次 → 409 DAILY_ARCHIVE_EXISTS（判定直扫集合，不受运行时索引滞后影响）
// F04: 请求体超限 413 → Connection: close + 响应刷出后销毁连接 → keep-alive 下一请求正常（不再 ECONNRESET）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { makeEngine, login, req } from '../tests/helpers_v2.mjs';
import { snapshotArtifacts, restoreArtifacts, ROOT } from './artifact_guard.mjs';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

// 工程卫生：exit 时快照恢复仓库根 archive/ 与 backups/（防验证落盘泄漏；替代原逐块 helpers 快照）
const artifactSnap = snapshotArtifacts();
process.on('exit', () => {
  const g = restoreArtifacts(artifactSnap);
  console.log(`[工程卫生] 验证落盘已还原：删除新增 ${g.removed.length} 个、回写 ${g.restored.length} 个文件`);
});

let pass = 0, fail = 0;
const ck = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? ' :: ' + detail : '')); }
};

// ============ F02：serviceChats projectId 落库 + 封存计入/清空 ============
console.log('[F02] serviceChats 落库补 projectId（封存计入 typeCounts/collections 并清空）');
{
  const { engine, dataDir } = makeEngine('wb_f02_');
  const tAdmin = login(engine, 'admin', ADMIN_PASSWORD);
  const tOwner029 = login(engine, 'own029', DEMO_PASSWORD);

  // ① 带 projectId 的工单：msg + bot 两行均落 projectId
  const chat = req(engine, 'POST', '/api/service/chat', { projectId: 'PG-029', content: 'F02 验证工单' }, tOwner029);
  ck('POST /api/service/chat 200', chat.status === 200, JSON.stringify(chat.body).slice(0, 160));
  const withPid = engine.d.serviceChats.filter((x) => x.projectId === 'PG-029');
  ck('落库行带 projectId（msg+bot 两行）', withPid.length === 2, JSON.stringify(withPid.map((x) => x.id)));

  // ② 不带 projectId 的工单：行为无主数据（不写 projectId 字段值）
  const orphan = req(engine, 'POST', '/api/service/chat', { content: '无项目上下文工单' }, tOwner029);
  ck('无 projectId 工单仍可创建（无主数据）', orphan.status === 200, JSON.stringify(orphan.body).slice(0, 160));
  const orphanRows = engine.d.serviceChats.filter((x) => !x.projectId);
  ck('无主数据行落库存在', orphanRows.length >= 2, String(orphanRows.length));

  // ③ 封存预览：wouldClearCounts.serviceChats 计入
  const g29 = engine.d.groups.find((g) => g.code === 'PG-029');
  g29.completedAt = new Date(Date.now() - 130 * 24 * 3600 * 1000).toISOString();
  engine.buildRuntimeIndex();
  const counts = engine.wouldClearCounts('PG-029');
  ck('封存预览 wouldClearCounts.serviceChats = 2（计入）', counts.serviceChats === 2, JSON.stringify(counts.serviceChats));

  // ④ 正式封存：serviceChats 被清空、封存包 manifest 收录两行；无主数据行不清
  const seal = req(engine, 'POST', '/api/archive/seal', { projectId: 'PG-029', confirm: 'SEAL' }, tAdmin);
  ck('封存 200', seal.status === 200, JSON.stringify(seal.body).slice(0, 200));
  const cleared = seal.body.data.cleared || seal.body.data.seal.clearedCounts || {};
  ck('封存事务 cleared.serviceChats = 2（清空）', cleared.serviceChats === 2, JSON.stringify(cleared));
  ck('封存后 PG-029 的 serviceChats 行 = 0', engine.d.serviceChats.filter((x) => x.projectId === 'PG-029').length === 0);
  ck('无主数据行不被误清', engine.d.serviceChats.filter((x) => !x.projectId).length >= 2, String(engine.d.serviceChats.filter((x) => !x.projectId).length));
  const sealData = seal.body.data.seal || {};
  const manifestPath = path.join(ROOT, 'archive', 'sealed', 'PG-029', sealData.id, 'manifest.json');
  let manifestOk = false, manifestChatCount = -1;
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifestChatCount = (manifest.collections && manifest.collections.serviceChats || []).length;
    manifestOk = manifest.projectId === 'PG-029' && manifest.appendOnly === true;
  } catch { /* leave defaults */ }
  ck('封存包 manifest 落盘且收录 serviceChats 两行', manifestOk && manifestChatCount === 2, `manifestChatCount=${manifestChatCount}`);
  ck('manifest.itemCount 计入 serviceChats', Number.isFinite(sealData.itemCount) && sealData.itemCount >= 2, String(sealData.itemCount));

  fs.rmSync(dataDir, { recursive: true, force: true });
}

// ============ F03：显式每日归档同日二次 409（判定直扫集合） ============
console.log('[F03] /api/archive/daily 同项目同日第二次显式归档 → 409 DAILY_ARCHIVE_EXISTS');
{
  const { engine, dataDir } = makeEngine('wb_f03_');
  const tOwner030 = login(engine, 'own030', DEMO_PASSWORD);
  const day = '2026-06-01';
  const first = req(engine, 'POST', '/api/archive/daily', { projectId: 'PG-030', date: day, texts: [{ content: 'F03 首次显式归档' }] }, tOwner030, undefined, { 'idempotency-key': 'f03-1' });
  ck('第一次显式归档 200', first.status === 200, JSON.stringify(first.body).slice(0, 160));
  // 修复前：idx.dailyByProjectDate 未随写入重建 → 第二次落 200 合并；修复后：直扫集合命中 → 409
  const second = req(engine, 'POST', '/api/archive/daily', { projectId: 'PG-030', date: day, texts: [{ content: 'F03 第二次（应 409）' }] }, tOwner030, undefined, { 'idempotency-key': 'f03-2' });
  ck('第二次显式归档 409 DAILY_ARCHIVE_EXISTS', second.status === 409 && second.body.errCode === 'DAILY_ARCHIVE_EXISTS', JSON.stringify({ status: second.status, errCode: second.body.errCode }));
  const third = req(engine, 'POST', '/api/archive/daily', { projectId: 'PG-030', date: day, texts: [{ content: 'F03 第三次（应仍 409）' }] }, tOwner030, undefined, { 'idempotency-key': 'f03-3' });
  ck('第三次仍稳定 409', third.status === 409 && third.body.errCode === 'DAILY_ARCHIVE_EXISTS', JSON.stringify({ status: third.status, errCode: third.body.errCode }));
  ck('硬不变量：同项目同日仅 1 条归档记录', engine.d.dailyArchives.filter((x) => x.projectId === 'PG-030' && x.date === day).length === 1);
  // 运行时索引滞后场景：写路径自动收口（如再次 200 的日期）不误伤 —— 另一日期首次仍 200
  const other = req(engine, 'POST', '/api/archive/daily', { projectId: 'PG-030', date: '2026-06-02', texts: [{ content: 'F03 另一日期' }] }, tOwner030, undefined, { 'idempotency-key': 'f03-4' });
  ck('另一日期首次归档仍 200（直扫不误伤）', other.status === 200, JSON.stringify(other.body).slice(0, 160));

  fs.rmSync(dataDir, { recursive: true, force: true });
}

// ============ F04：413 关闭连接（真实 HTTP + keep-alive 复用） ============
console.log('[F04] 413 → Connection: close + 连接销毁，keep-alive 下一请求正常');
{
  const { engine, dataDir } = makeEngine('wb_f04_');
  const server = (await import('../server/index.js')).createAppServer(engine);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  // maxSockets=1 强制同一 agent 复用单连接：若 413 后连接半开残留，下一请求将报错
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const httpReq = (method, p, body) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, agent, headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {} }, resolve);
    r.on('error', (e) => reject(e)); // 请求侧写错误（服务器已提前 413 断开）不影响响应断言
    if (body) r.end(body); else r.end();
  });
  const readBody = (res) => new Promise((resolve) => { let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve(s)); });

  // ① 正常请求建立 keep-alive 连接
  const h1 = await httpReq('GET', '/api/health');
  const b1 = await readBody(h1);
  ck('首个请求 200（keep-alive 建立）', h1.statusCode === 200 && JSON.parse(b1).ok !== false, `status=${h1.statusCode}`);

  // ② 超限请求体（8MB 白名单 + 2000 字节 → 413 BODY_TOO_LARGE）
  const big = JSON.stringify({ fileName: 'a.png', mime: 'image/png', base64: 'A'.repeat(8 * 1024 * 1024 + 2000) });
  const h2 = await httpReq('POST', '/api/files/upload', big);
  const b2 = await readBody(h2);
  ck('超限请求体 413 BODY_TOO_LARGE', h2.statusCode === 413 && /BODY_TOO_LARGE/.test(b2), `status=${h2.statusCode} body=${b2.slice(0, 80)}`);
  ck('413 响应头 Connection: close', /close/i.test(String(h2.headers.connection || '')), `connection=${h2.headers.connection}`);

  // ③ 同 agent 下一请求必须正常（修复前：残留 body 字节被解析为下一请求 → ECONNRESET）
  let ok3 = false, detail3 = '';
  try {
    const h3 = await httpReq('GET', '/api/health');
    const b3 = await readBody(h3);
    ok3 = h3.statusCode === 200;
    detail3 = `status=${h3.statusCode}`;
  } catch (e) { detail3 = String(e && e.message || e); }
  ck('keep-alive 下一请求正常（无 ECONNRESET）', ok3, detail3);

  // ④ 通用 1MB 限额路径同样生效：普通 /api/* 端点 2MB → 413 + close
  const big2 = JSON.stringify({ content: 'B'.repeat(2 * 1024 * 1024) });
  const h4 = await httpReq('POST', '/api/dm/messages', big2);
  const b4 = await readBody(h4);
  ck('通用端点 2MB → 413 + Connection: close', h4.statusCode === 413 && /close/i.test(String(h4.headers.connection || '')), `status=${h4.statusCode} connection=${h4.headers.connection}`);
  const h5 = await httpReq('GET', '/api/health');
  const b5 = await readBody(h5);
  ck('再次复用连接仍正常', h5.statusCode === 200, `status=${h5.statusCode}`);

  agent.destroy();
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}

console.log(`\n=== QA-F02/03/04 证据结果：PASS ${pass} / FAIL ${fail} ===`);
process.exit(fail === 0 ? 0 : 1);
