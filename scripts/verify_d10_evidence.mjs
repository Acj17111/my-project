#!/usr/bin/env node
// D-10 专项证据（一次性自测脚本，不入 tests/）
// 证据 a：业务角色读 acceptance 单条 → 403 PERMISSION_DENIED（类型级）；ADMIN 同 id 反向对照 200；不存在的 id → 404（实例级）
// 证据 b：PG-001 groups.completedAt 置 130 天前、flowStates 无 completedAt → scan candidates=['PG-001']，不串组、dryRun 不封存
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../server/index.js';
import { OpsEngine } from '../shared/engine.js';
import { snapshotArtifacts, restoreArtifacts } from './artifact_guard.mjs';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

// 工程卫生：exit 时快照恢复仓库根 archive/ 与 backups/（防验证落盘泄漏）
const artifactSnap = snapshotArtifacts();
process.on('exit', () => {
  const g = restoreArtifacts(artifactSnap);
  console.log(`[工程卫生] 验证落盘已还原：删除新增 ${g.removed.length} 个、回写 ${g.restored.length} 个文件`);
});

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_d10_'));
const engine = new OpsEngine({ dataDir });
const server = createAppServer(engine);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

async function api(method, p, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (method !== 'GET') headers['Idempotency-Key'] = `d10-${Date.now()}-${Math.random()}`;
  const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = {};
  try { json = await res.json(); } catch { /* ignore */ }
  return { status: res.status, ...json };
}

let pass = 0, fail = 0;
const ck = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? ' :: ' + detail : '')); }
};
const brief = (r) => JSON.stringify({ status: r.status, errCode: r.errCode, message: r.message }).slice(0, 200);

const login = async (u, pw = DEMO_PASSWORD) => (await api('POST', '/api/auth/login', { body: { username: u, password: pw } })).data?.token;
const adminT = await login('admin', ADMIN_PASSWORD);
const ownerT = await login('own001');
const desT = await login('des001');

// ---------- 证据 a：D-09/D-10 单条两步判定 ----------
console.log('[证据 a] 单条档案读取：类型级 403 → 实例级 404');
// ADMIN 找到一条 PG-001 的 acceptance 夹具（证明存在，T-12 防假通过）
const adminList = await api('GET', '/api/archives?projectId=PG-001&type=acceptance', { token: adminT });
const accId = adminList.data?.items?.[0]?.id;
ck('前置：ADMIN 列表读到 acceptance 夹具', adminList.status === 200 && !!accId, brief(adminList));
const adminSingle = await api('GET', `/api/archives/${accId}`, { token: adminT });
ck('反向对照：ADMIN 同 id 单条 200', adminSingle.status === 200 && adminSingle.data?.item?.id === accId, brief(adminSingle));
for (const [label, t] of [['OWNER', ownerT], ['DESIGN', desT]]) {
  const r = await api('GET', `/api/archives/${accId}`, { token: t });
  ck(`D-10 证据a：${label} 读 acceptance 单条 → 403 PERMISSION_DENIED（类型级，非 404）`,
    r.status === 403 && r.errCode === 'PERMISSION_DENIED', brief(r));
}
// 实例级 404：① id 不存在；② 类型有权限但非本组（DESIGN 有 drawings 权限，读 PG-002 的 drawings 若非指定成员）
const ghost = await api('GET', '/api/archives/arch-nonexistent-999', { token: ownerT });
ck('实例级①：不存在的 id → 404 NOT_FOUND', ghost.status === 404 && ghost.errCode === 'NOT_FOUND', brief(ghost));
const pg2 = await api('GET', '/api/archives?projectId=PG-002&type=drawings', { token: adminT });
const pg2DrawId = pg2.data?.items?.[0]?.id;
if (pg2DrawId) {
  // DESIGN(gacct-des-001) 仅指定于 PG-001；对 PG-002 类型通过但实例不可见 → 404
  const cross = await api('GET', `/api/archives/${pg2DrawId}`, { token: desT });
  ck('实例级②：类型通过但非本组单条 → 404 NOT_FOUND', cross.status === 404 && cross.errCode === 'NOT_FOUND', brief(cross));
} else { console.log('  SKIP  PG-002 无 drawings 夹具'); }

// ---------- 证据 b：扫描主源切换 groups.completedAt ----------
console.log('[证据 b] scanSealCandidates 主源 = groups.completedAt（D-10）');
// 先确认基线：真实种子默认无人满 3 个月
const base1 = await api('POST', '/api/admin/archive/scan', { token: adminT, body: { dryRun: true } });
ck('前置基线：dryRun 扫描 candidates 为空（默认无人满 3 个月）', base1.status === 200 && (base1.data?.candidates?.length === 0), JSON.stringify(base1.data?.candidates));
// 置 PG-001 groups.completedAt = 130 天前；同时确保对应 flowState 无 completedAt（证明主源已切）
const g1 = engine.d.groups.find((g) => g.code === 'PG-001');
g1.completedAt = new Date(Date.now() - 130 * 24 * 3600 * 1000).toISOString();
const st1 = (engine.d.flowStates || []).find((s) => s.projectId === 'PG-001');
if (st1) { delete st1.completedAt; delete st1.projectCompletedAt; }
engine.buildRuntimeIndex();
const scan = await api('POST', '/api/admin/archive/scan', { token: adminT, body: { dryRun: true } });
ck('D-10 证据b：candidates = [\'PG-001\']（仅此一组，flowStates 无 completedAt 仍扫出）',
  scan.status === 200 && JSON.stringify(scan.data?.candidates) === JSON.stringify(['PG-001']),
  JSON.stringify({ candidates: scan.data?.candidates, scanned: scan.data?.scanned }));
ck('不串组：候选长度恰为 1', (scan.data?.candidates?.length ?? 0) === 1, String(scan.data?.candidates?.length));
ck('dryRun 不封存：sealed 为空、sealedPackages 无新增', (scan.data?.sealed?.length ?? 0) === 0 && (engine.d.sealedPackages?.length ?? 0) === 0, JSON.stringify(scan.data?.sealed));
ck('扫描主体 = 30 条 groups（scanned=30）', scan.data?.scanned === 30, String(scan.data?.scanned));
// sealEligibility（getCompletedAt 主源）一致性：PG-001 应 ELIGIBLE
const preview = await api('POST', '/api/archive/seal/preview', { token: adminT, body: { projectId: 'PG-001' } });
ck('getCompletedAt 主源同步：seal/preview PG-001 判 ELIGIBLE', preview.status === 200 && preview.data?.eligible === true, brief(preview));
// 负向对照：PG-002 组无 completedAt、flowState 无 completedAt → 不在候选
ck('负向对照：PG-002 不在候选（无组级竣工时间）', !scan.data?.candidates?.includes('PG-002'), JSON.stringify(scan.data?.candidates));

console.log(`\n=== D-10 证据结果：PASS ${pass} / FAIL ${fail} ===`);
server.close();
process.exit(fail === 0 ? 0 : 1);
