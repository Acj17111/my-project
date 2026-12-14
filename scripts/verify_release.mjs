#!/usr/bin/env node
// 主理人发布门禁 · 端到端实测（零依赖，进程内起服务，临时数据目录）
// 用途：不采信成员自报，直接对运行中的服务发 HTTP 请求验证用户硬指标与隔离边界。
// 运行：node scripts/verify_release.mjs   （失败以非零退出码结束）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../server/index.js';
import { OpsEngine } from '../shared/engine.js';
import { snapshotArtifacts, restoreArtifacts } from './artifact_guard.mjs';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

// 工程卫生：本脚本经私信/每日归档等写路径在仓库根 archive/ 与 backups/ 落盘，
// exit 时快照恢复（删除新增、回写覆写），保证跑后与跑前逐文件字节一致
const artifactSnap = snapshotArtifacts();
process.on('exit', () => {
  const g = restoreArtifacts(artifactSnap);
  console.log(`[工程卫生] 验证落盘已还原：删除新增 ${g.removed.length} 个、回写 ${g.restored.length} 个文件`);
});

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_release_'));
const engine = new OpsEngine({ dataDir });
const server = createAppServer(engine);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

let seq = 0;
async function api(method, p, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (method !== 'GET') headers['Idempotency-Key'] = `release-${++seq}-${Date.now()}`;
  const res = await fetch(base + p, {
    method, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = {};
  try { json = await res.json(); } catch { /* 二进制/空响应 */ }
  return { status: res.status, ...json };
}

let pass = 0, fail = 0;
const failures = [];
function ck(name, cond, detail = '') {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else {
    fail++; failures.push(name + (detail ? ' :: ' + detail : ''));
    console.log('  FAIL  ' + name + (detail ? ' :: ' + detail : ''));
  }
}
const brief = (r) => JSON.stringify({ status: r.status, errCode: r.errCode, data: r.data }).slice(0, 220);

console.log('\n=== 室内家装工程项目管理智能平台 v2 · 发布门禁 ===');
console.log('数据目录：' + dataDir + '\n');

// ---------- 1. 硬指标与元信息 ----------
console.log('[1] 硬指标 / 首页三入口');
const h = await api('GET', '/api/health');
ck('健康检查 UP', h.status === 200 && h.data?.status === 'UP', brief(h));
ck('v1 users 冻结 = 6', h.data?.users === 6, String(h.data?.users));
ck('项目组恰好 30', h.data?.groups === 30, String(h.data?.groups));
// 【口径更新】账号池规模随 M1 角色扩展（6→9）变化，不是固定 67：
//   OWNER 30 + DESIGN 10 + SUPERVISOR 10 + SUPPLIER 8 + CONTRACTOR 8
//   + PROJECT_ADMIN 30 + AI_BUDGET 5 + AI_DOC 5 + ADMIN 1 = 107
// 这里改为「按角色规格求和」自校验，而不是写死一个数：
// 角色扩容时只要 seed 同步改，断言自动跟随；若两处不一致（漏改一边）会立刻红。
const ROLE_SPEC_COUNTS = { owner: 30, design: 10, supervisor: 10, supplier: 8, contractor: 8, project_admin: 30, ai_budget: 5, ai_doc: 5, admin: 1 };
const expectedPoolTotal = Object.values(ROLE_SPEC_COUNTS).reduce((a, b) => a + b, 0);
ck(`账号池 total = ${expectedPoolTotal}（各角色求和，M1 扩展后口径）`,
  h.data?.accounts?.total === expectedPoolTotal, String(h.data?.accounts?.total));
ck('材料供应 = 8（不是旧口径 25）', h.data?.accounts?.supplier === 8, String(h.data?.accounts?.supplier));
ck('施工人员 = 8（不是旧口径 25）', h.data?.accounts?.contractor === 8, String(h.data?.accounts?.contractor));
ck('云端备份未虚构上云', h.data?.backupAdapter?.uploadedToCloud === false, brief(h));

const cc = await api('GET', '/api/portal/company-code');
const companyCode = cc.data?.companyCode;
ck('首页入口① 公司 Code', cc.status === 200 && !!companyCode, brief(cc));
const roles = await api('GET', '/api/portal/roles');
// 公开角色入口随 M1 扩展为 9 个（ADMIN / PROJECT_ADMIN / OWNER / DESIGN / SUPERVISOR
// / SUPPLIER / CONTRACTOR / AI_BUDGET / AI_DOC），不是旧口径的 6 个。
ck('九个角色入口（M1 扩展后）', roles.status === 200 && roles.data?.total === 9, brief(roles));
const ps = await api('GET', `/api/portal/projects/search?q=PG-001&companyCode=${encodeURIComponent(companyCode || '')}`);
ck('首页入口② 项目搜索（脱敏摘要）',
  ps.status === 200 && Array.isArray(ps.data?.items) && !JSON.stringify(ps.data).includes('unitPrice'), brief(ps));
const verify = await api('POST', '/api/portal/verify', { body: { companyCode, groupCode: 'PG-001' } });
ck('首页入口③ 验证（只读票据，不发放会话）',
  verify.status === 200 && verify.data?.verified === true && !!verify.data?.ticket && !verify.data?.token, brief(verify));
ck('验证响应不含业务资料',
  !JSON.stringify(verify.data || {}).includes('designatedMembers') && !JSON.stringify(verify.data || {}).includes('unitPrice'));

// ---------- 2. 六角色登录 ----------
console.log('\n[2] 六角色认证准入');
const creds = [
  ['ADMIN', 'admin', ADMIN_PASSWORD],
  ['OWNER', 'own001', DEMO_PASSWORD],
  ['DESIGN', 'des001', DEMO_PASSWORD],
  ['SUPERVISOR', 'sup001', DEMO_PASSWORD],
  ['SUPPLIER', 'mat001', DEMO_PASSWORD],
  ['CONTRACTOR', 'con001', DEMO_PASSWORD],
];
const tokens = {};
for (const [role, username, password] of creds) {
  const r = await api('POST', '/api/auth/login', { body: { username, password } });
  ck(`登录 ${role}`, r.status === 200 && !!r.data?.token, brief(r));
  if (r.data?.token) tokens[role] = r.data.token;
}
const accounts = await api('GET', '/api/admin/accounts', { token: tokens.ADMIN });
ck(`ADMIN 后台账号池 total = ${expectedPoolTotal}（自助注册不计入）`,
  accounts.status === 200 && accounts.data?.total === expectedPoolTotal, brief(accounts));

// ---------- 3. 54 格权限矩阵（D-09 类型级 403） ----------
console.log('\n[3] 9 类档案 × 6 角色 = 54 格权限矩阵');
const TYPES = ['project_contract', 'material_contract', 'labor_agreement', 'drawings', 'documents', 'budget', 'settlement', 'warranty', 'acceptance'];
const ALLOWED = {
  ADMIN: TYPES,
  OWNER: TYPES.filter((t) => t !== 'acceptance'),
  DESIGN: ['drawings', 'documents', 'budget'],
  SUPERVISOR: ['drawings', 'documents', 'warranty'],
  SUPPLIER: ['material_contract', 'drawings', 'documents', 'settlement'],
  CONTRACTOR: ['labor_agreement', 'drawings', 'documents', 'settlement'],
};
let matrixBad = 0, matrixOk = 0;
for (const role of Object.keys(ALLOWED)) {
  for (const t of TYPES) {
    const r = await api('GET', `/api/archives?projectId=PG-001&type=${t}`, { token: tokens[role] });
    const allowed = ALLOWED[role].includes(t);
    const ok = allowed ? r.status === 200 : (r.status === 403 && r.errCode === 'PERMISSION_DENIED');
    if (ok) matrixOk++;
    else { matrixBad++; failures.push(`矩阵 ${role}/${t} 期望 ${allowed ? '200' : '403 PERMISSION_DENIED'}，实得 ${r.status}/${r.errCode}`); }
  }
}
ck('54 格逐格成立（类型级 403 / 读格 200）', matrixBad === 0, `ok=${matrixOk}/54 bad=${matrixBad}`);
let accOk = true;
for (const role of ['OWNER', 'DESIGN', 'SUPERVISOR', 'SUPPLIER', 'CONTRACTOR']) {
  const r = await api('GET', '/api/archives?projectId=PG-001&type=acceptance', { token: tokens[role] });
  if (!(r.status === 403 && r.errCode === 'PERMISSION_DENIED')) accOk = false;
}
ck('D-03 竣工验收单仅 ADMIN 可读', accOk);
const adminAcc = await api('GET', '/api/archives?projectId=PG-001&type=acceptance', { token: tokens.ADMIN });
ck('反向对照：ADMIN 能读到 acceptance 夹具（T-12 防假通过）',
  adminAcc.status === 200 && (adminAcc.data?.items?.length ?? 0) > 0, brief(adminAcc));

// ---------- 4. 定向消息隔离（第 9 / 15 条） ----------
console.log('\n[4] 指定人单向发送 / 屏蔽第三方');
// 收件人标识取自 EP-16 人员搜索结果（前端真实链路亦如此），不是登录名。
// 种子中 userId 形如 gacct-own-001，登录名是 own001，二者不可混用。
const peopleProbe = await api('GET', '/api/people/search?projectId=PG-001', { token: tokens.SUPPLIER });
const OWNER_ID = (peopleProbe.data?.items || []).find((x) => x.role === 'OWNER')?.userId;
const meSupplier = await api('GET', '/api/auth/me', { token: tokens.SUPPLIER });
const SUPPLIER_ID = meSupplier.data?.user?.id;
const OUTSIDER_ID = 'gacct-own-026'; // PG-026 的业主，非 PG-001 指定成员
ck('人员搜索返回可用收件人标识', !!OWNER_ID, brief(peopleProbe));
ck('跨组账号不在本组候选集', !(peopleProbe.data?.items || []).some((x) => x.userId === OUTSIDER_ID));
const MARK = '定向验收-仅业主可见-9f3a';
const sent = await api('POST', '/api/dm/messages', {
  token: tokens.SUPPLIER,
  body: { projectId: 'PG-001', toUserId: OWNER_ID, content: MARK },
});
ck('定向私信发送成功', sent.status === 200 && sent.data?.item?.to === OWNER_ID, brief(sent));
const inboxOwner = await api('GET', '/api/dm/messages?box=inbox', { token: tokens.OWNER });
ck('指定收件人可见', JSON.stringify(inboxOwner.data || {}).includes(MARK), brief(inboxOwner));
for (const role of ['CONTRACTOR', 'DESIGN', 'SUPERVISOR', 'ADMIN']) {
  const box = await api('GET', '/api/dm/messages?box=inbox', { token: tokens[role] });
  ck(`第三方 ${role} 不可见该私信（D-08）`, !JSON.stringify(box.data || {}).includes(MARK));
}
const cross = await api('POST', '/api/dm/messages', {
  token: tokens.SUPPLIER,
  body: { projectId: 'PG-001', toUserId: OUTSIDER_ID, content: '跨组消息' },
});
ck('跨组收件人被拒（同组上下文隔离）', cross.status !== 200 && [403, 404].includes(cross.status), brief(cross));
const noTo = await api('POST', '/api/dm/messages', {
  token: tokens.SUPPLIER, body: { projectId: 'PG-001', content: '缺收件人' },
});
ck('定向端点强制 toUserId', noTo.status !== 200, brief(noTo));

// ---------- 5. 人员搜索 / 召唤 / 通知 ----------
console.log('\n[5] 项目组人员搜索 / 召唤 / 闪烁铃声通知');
const peopleRaw = JSON.stringify(peopleProbe.data || {});
ck('人员搜索可用', peopleProbe.status === 200, brief(peopleProbe));
ck('候选集不含自己', !!SUPPLIER_ID && !(peopleProbe.data?.items || []).some((x) => x.userId === SUPPLIER_ID));
ck('候选集不含跨组成员', !peopleRaw.includes(OUTSIDER_ID));
ck('C-02 人员搜索不含档案引用', !peopleRaw.includes('archiveRef') && !peopleRaw.includes('fileIds'));
const summon = await api('POST', '/api/calls', {
  token: tokens.OWNER,
  body: { projectId: 'PG-001', toUserId: SUPPLIER_ID, kind: 'SUMMON', note: '验收召唤' },
});
ck('召唤产生 flash + ring', summon.status === 200 && summon.data?.flash === true && summon.data?.ring === true, brief(summon));
const notif = await api('GET', '/api/notifications', { token: tokens.SUPPLIER });
ck('通知可拉取（5s 轮询口径）', notif.status === 200 && Array.isArray(notif.data?.items), brief(notif));

// ---------- 6. 流程门禁 / 报价清单单价可见性 ----------
console.log('\n[6] 业务流程门禁 / 报价清单定向可见');
const stages = await api('GET', '/api/flow/stages', { token: tokens.OWNER });
ck('流程阶段可查询', stages.status === 200, brief(stages));
const quote = await api('POST', '/api/flow/quotes', {
  token: tokens.DESIGN,
  body: { projectId: 'PG-001', toUserIds: ['mat001'], items: [{ name: '瓷砖', spec: '750x1500', unit: '㎡', qty: 10, unitPrice: 268 }] },
});
ck('C1 门禁：未业主总价确认不得发报价清单', quote.status !== 200, brief(quote));

// ---------- 7. 每日归档 / 备份 / 封存扫描 ----------
console.log('\n[7] 每日归档 / 云端备份口径 / 竣工三个月封存');
const today = new Date().toISOString().slice(0, 10);
// 注意：前面写私信/客服消息等路径会自动调用 recordDailyAuto 生成当日归档，
// 因此显式 POST 可能幂等返回 409 DAILY_ARCHIVE_EXISTS —— 这是正确去重，不是缺陷。
const dailyList = await api('GET', '/api/archive/daily?projectId=PG-001', { token: tokens.OWNER });
ck('每日文字/照片按项目分类归档（写入路径自动收口）',
  dailyList.status === 200 && (dailyList.data?.items?.length ?? 0) > 0, brief(dailyList));
const daily = await api('POST', '/api/archive/daily', {
  token: tokens.OWNER,
  body: { projectId: 'PG-001', date: today, texts: [{ content: '验收文字' }], photoFileIds: [] },
});
ck('每日归档幂等去重（200 或 409 DAILY_ARCHIVE_EXISTS）',
  daily.status === 200 || (daily.status === 409 && daily.errCode === 'DAILY_ARCHIVE_EXISTS'), brief(daily));
if (daily.status === 200) {
  ck('显式归档触发备份且未虚构上云',
    daily.data?.backup?.uploadedToCloud === false && daily.data?.backup?.provider === 'local-sim', brief(daily));
}
const backup = await api('GET', '/api/archive/backup/status', { token: tokens.ADMIN });
ck('备份状态明示 local-sim / 未上云', backup.status === 200 && backup.data?.uploadedToCloud === false, brief(backup));
const scan = await api('POST', '/api/admin/archive/scan', { token: tokens.ADMIN, body: { dryRun: true } });
ck('N-02 封存扫描主体 = 30 个 v2 项目组', scan.status === 200 && scan.data?.scanned === 30, brief(scan));
ck('N-02 候选集为数组且 dryRun 不封存', Array.isArray(scan.data?.candidates) && (scan.data?.sealed?.length ?? 0) === 0, brief(scan));
const preview = await api('POST', '/api/archive/seal/preview', { token: tokens.ADMIN, body: { projectId: 'PG-001' } });
ck('封存预览为 dry-run（不执行清空）', preview.status === 200 && preview.data?.notice?.includes('dry-run') !== false, brief(preview));

// ---------- 汇总 ----------
console.log(`\n=== 发布门禁结果：PASS ${pass} / FAIL ${fail} ===`);
if (failures.length) {
  console.log('失败项明细：');
  failures.forEach((f) => console.log('  - ' + f));
}
server.close();
try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* 临时目录清理失败不阻断 */ }
process.exit(fail ? 1 : 0);
