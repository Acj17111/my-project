/**
 * tests/test_online_smoke.mjs · 线上 / 本机冒烟套件（node --test 格式）
 *
 * 用途：对「任意 baseUrl」执行同一套验收冒烟——上线分享链接（线上）与本机基线共用。
 *
 * 用法：
 *   ONLINE_BASE_URL=https://<分享链接> node --test tests/test_online_smoke.mjs
 *   node --test tests/test_online_smoke.mjs          # 未指定时**始终**自起进程内服务：
 *                                                    #   随机空闲端口（listen 0）+ 临时数据目录
 *                                                    #   （优先拷贝仓库 data/store.json）
 *
 * 隔离性说明（重要）：本套件**不探测、不占用固定端口**（如 4174），也不复用他人已在运行的服务。
 *   原因是多人并行开发时「谁先起服务谁影响结果」——打到他人工商实例会因数据/构建不同产生偶发失败，
 *   被误读为交付缺陷。要打本机某个已运行实例，请显式设置 ONLINE_BASE_URL=http://127.0.0.1:<port>。
 *
 * 可选环境变量：
 *   ONLINE_SMOKE_DM=1   启用定向私信隔离用例（写操作，会向共享演示数据投递 1 条私信）。
 *                       默认关闭：线上共享数据不宜留痕；本地已由
 *                       tests/test_direct_isolation_v2.mjs（9/9）覆盖。
 *
 * 设计口径（线上共享数据可能被其他访客改动，因此断言分层）：
 *   - 契约级（必须严格）：状态码、errCode、响应结构、权限矩阵、安全响应头、上传白名单。
 *   - 数据级（容错）：groups 严格 90（种子硬指标、reset 后仍为 90）；accounts 按「>= 基线」
 *     断言；archives / users 只断言「类型正确且非空」，不断言具体条数；
 *     本文件会把实测值打到 stdout，供报告标注（避免他人新增档案导致假失败）。
 *
 * 副作用登记（线上跑一次会在共享数据留下）：
 *   1 个 QA 冒烟项目（用例末尾删除）、1 个已停用的 QA 注册账号、1 条已吊销分享、
 *   1 张只读核验票据（portalTicket）、若干审计日志。启用 ONLINE_SMOKE_DM 时另加 1 条私信。
 *   B3 审核通过时把该 QA 冒烟账号的 projectIds 设为 [总览项目组 id]（state.ownerGroupId，
 *   取自 OWNER 登录的 groupIds[0]，兜底 PG-001）；该成员关系 1 条，after() 只停用账号
 *   （suspend 改 status，不清 projectIds），故线上会留下 1 条账号→项目组成员关系。
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../server/index.js';
import { OpsEngine } from '../shared/engine.js';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const ROLES = [
  ['ADMIN', 'admin', ADMIN_PASSWORD],
  ['OWNER', 'own001', DEMO_PASSWORD],
  ['DESIGN', 'des001', DEMO_PASSWORD],
  ['SUPERVISOR', 'sup001', DEMO_PASSWORD],
  ['SUPPLIER', 'mat001', DEMO_PASSWORD],
  ['CONTRACTOR', 'con001', DEMO_PASSWORD],
];

const SENSITIVE_KEYS = ['unitPrice', 'budgetTotal', 'phone', 'passwordHash', 'passwordSalt', 'designatedMembers', 'machineCode'];

const state = {
  base: '',
  shareCode: '',
  seq: 0,
  tokens: {},
  logins: {},
  companyCode: '',
  ownerGroupId: '',
  created: { projectId: null, projectCode: null, userId: null, username: null, shareId: null },
  local: null,
};

const brief = (r) => JSON.stringify({ status: r.status, errCode: r.body?.errCode, data: r.body?.data }).slice(0, 240);

/** 线上托管网关（CloudStudio）要求每个请求带 ?sharecode=…；无分享码时原样返回 */
function withShare(p) {
  if (!state.shareCode) return state.base + p;
  const sep = p.includes('?') ? '&' : '?';
  return `${state.base}${p}${sep}sharecode=${encodeURIComponent(state.shareCode)}`;
}

/* ---------------- 基础工具 ---------------- */

async function api(method, p, { token, body, headers } = {}) {
  const h = { 'Content-Type': 'application/json', ...(headers || {}) };
  // 双头并发：本机直连只认 Authorization；线上分享网关可能剥离/改写它，
  // 应用侧已兼容 X-Session-Token，两个都带才不会因接入层面误判为「未登录」。
  // 单头能力由 B1 的探测断言单独记录，避免双头掩盖真实缺口。
  if (token) { h.Authorization = 'Bearer ' + token; h['X-Session-Token'] = token; }
  if (method !== 'GET' && method !== 'HEAD') h['Idempotency-Key'] = `qasm-${++state.seq}-${Date.now()}`;
  const res = await fetch(withShare(p), {
    method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ct = String(res.headers.get('content-type') || '');
  let json = null, text = '';
  if (ct.includes('json')) { try { json = await res.json(); } catch { /* 非 JSON 已由 ct 判定 */ } }
  else { try { text = await res.text(); } catch { /* ignore */ } }
  return { status: res.status, headers: res.headers, body: json, text };
}

async function login(role, username, password) {
  const r = await api('POST', '/api/auth/login', { body: { username, password } });
  assert.equal(r.status, 200, `${role}（${username}）登录应 200，实得 ${r.status} ${brief(r)}`);
  const d = r.body?.data || {};
  assert.ok(d.token, `${role} 登录应下发 token，实得 ${brief(r)}`);
  state.tokens[role] = d.token;
  state.logins[role] = d;
  return d;
}

const token = (role) => {
  assert.ok(state.tokens[role], `${role} 尚未成功登录，无法继续该断言`);
  return state.tokens[role];
};

/* ---------------- 环境准备：线上 baseUrl 或本地进程内服务 ---------------- */

async function startLocalServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_online_smoke_'));
  // 优先复用仓库随包演示数据（拷贝，不写回），使 npm test 场景贴近交付态；
  // 读不到则退回纯种子（seed 自身即 30 组 / 67 账号 / 270 档案）。
  try {
    const shipped = path.join(ROOT, 'data', 'store.json');
    if (fs.existsSync(shipped)) fs.copyFileSync(shipped, path.join(dataDir, 'store.json'));
  } catch { /* 演示数据不可读时用种子兜底，不阻断 */ }
  const engine = new OpsEngine({ dataDir });
  const server = createAppServer(engine);
  const port = await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
  return { server, dataDir, base: `http://127.0.0.1:${port}` };
}

before(async () => {
  const given = String(process.env.ONLINE_BASE_URL || '').trim();
  if (given) {
    // 线上托管网关要求 ?sharecode=…：把分享码从 URL 中抽出，后续每个请求自动附加
    const u = new URL(given);
    state.shareCode = u.searchParams.get('sharecode') || u.searchParams.get('shareCode') || '';
    u.search = '';
    u.hash = '';
    state.base = u.toString().replace(/\/+$/, '');
    console.log(`[online-smoke] 目标：${state.base}（ONLINE_BASE_URL，分享码${state.shareCode ? '已提取' : '无'}）`);
    return;
  }
  state.local = await startLocalServer();
  state.base = state.local.base;
  console.log(`[online-smoke] 目标：${state.base}（未指定 ONLINE_BASE_URL：已自起进程内服务，随机端口 + 临时数据目录，不触碰 4174 等固定端口）`);
});

after(async () => {
  // 清理：删除冒烟项目 / 吊销分享 / 停用冒烟账号；失败只提示不抛（不掩盖用例结果）
  const admin = state.tokens.ADMIN;
  const { projectId, shareId, userId } = state.created;
  if (admin) {
    if (projectId) {
      const r = await api('DELETE', `/api/projects/${projectId}`, { token: admin }).catch(() => null);
      console.log(`[online-smoke][清理] 删除冒烟项目 ${projectId} → ${r ? r.status : 'ERR'}`);
    }
    if (shareId) {
      const r = await api('DELETE', `/api/shares/${shareId}`, { token: admin }).catch(() => null);
      console.log(`[online-smoke][清理] 吊销冒烟分享 ${shareId} → ${r ? r.status : 'ERR'}`);
    }
    if (userId) {
      const r = await api('POST', `/api/admin/users/${userId}/suspend`, { token: admin }).catch(() => null);
      console.log(`[online-smoke][清理] 停用冒烟账号 ${state.created.username} → ${r ? r.status : 'ERR'}`);
    }
  }
  if (state.local) {
    await new Promise((resolve) => state.local.server.close(resolve));
    try { fs.rmSync(state.local.dataDir, { recursive: true, force: true }); } catch { /* Windows 句柄未释放时残留，不阻断 */ }
  }
});

/* ---------------- A. 可达性 ---------------- */

test('A1 首页与静态资源可访问（HTML/JS/CSS/图标）', async () => {
  const home = await fetch(withShare('/'));
  assert.equal(home.status, 200, `首页应 200，实得 ${home.status}`);
  assert.match(String(home.headers.get('content-type') || ''), /text\/html/i);
  const html = await home.text();
  assert.ok(html.length > 200, `首页 HTML 过短（${html.length} 字节）`);
  assert.match(html, /id="app"/, '首页应包含应用挂载点');
  assert.match(html, /app\.js/, '首页应引用 app.js');
  assert.match(html, /styles\.css/, '首页应引用 styles.css');

  const assets = [
    ['/app.js', /javascript/i, 100000],
    ['/styles.css', /text\/css/i, 10000],
    ['/favicon.svg', /svg/i, 100],
  ];
  for (const [p, ct, minLen] of assets) {
    const r = await fetch(withShare(p));
    assert.equal(r.status, 200, `静态资源 ${p} 应 200，实得 ${r.status}`);
    assert.match(String(r.headers.get('content-type') || ''), ct, `${p} Content-Type 不符`);
    const buf = Buffer.from(await r.arrayBuffer());
    assert.ok(buf.length > minLen, `${p} 体积异常（${buf.length} 字节 < ${minLen}），疑似降级/占位`);
  }
});

test('A2 /api/health 关键字段（groups=30 / accounts / archives / backupAdapter）', async (t) => {
  const r = await api('GET', '/api/health');
  assert.equal(r.status, 200, `health 应 200，实得 ${r.status} ${brief(r)}`);
  const d = r.body?.data || {};
  assert.equal(r.body?.ok, true, `health ok 应为 true，实得 ${brief(r)}`);
  assert.equal(d.status, 'UP', `health status 应为 UP，实得 ${d.status}`);
  assert.equal(typeof d.schemaVersion, 'string', 'schemaVersion 缺失');

  // 硬指标：30 组为种子契约（管理员 reset 后仍为 30），严格断言
  assert.equal(d.groups, 30, `项目组应为 30，实得 ${d.groups}`);

  // 账号池：注册/审核不影响池统计，按「>= 基线」容错断言，防止他人改动导致假失败
  const acc = d.accounts || {};
  assert.equal(typeof acc.total, 'number', 'accounts.total 缺失');
  assert.ok(acc.total >= 67, `accounts.total 应 >= 67，实得 ${acc.total}`);
  const minByRole = { owner: 30, design: 10, supervisor: 10, supplier: 8, contractor: 8, admin: 1 };
  for (const [k, min] of Object.entries(minByRole)) {
    assert.ok(Number(acc[k]) >= min, `accounts.${k} 应 >= ${min}，实得 ${acc[k]}`);
  }

  // 档案：只断言结构与非空（共享数据可能被访客新增/删除）
  assert.ok(Number.isInteger(d.archives) && d.archives > 0, `archives 应为正整数，实得 ${d.archives}`);
  assert.ok(Number.isInteger(d.sealedPackages) && d.sealedPackages >= 0, `sealedPackages 应为非负整数，实得 ${d.sealedPackages}`);
  assert.equal(typeof d.users, 'number', 'users 缺失');
  assert.ok(d.users >= 6, `v1 users 应 >= 6（L0 冻结 6 条，注册会累加），实得 ${d.users}`);

  // 不得虚构上云
  assert.ok(d.backupAdapter && typeof d.backupAdapter === 'object', 'backupAdapter 缺失');
  assert.match(String(d.backupAdapter.provider || ''), /local-sim/, `backupAdapter.provider 应明示 local-sim，实得 ${d.backupAdapter.provider}`);
  assert.equal(d.backupAdapter.uploadedToCloud, false, 'backupAdapter.uploadedToCloud 必须为 false（未上云）');

  // health 公开端点不得回泄任何凭据
  const raw = JSON.stringify(r.body);
  for (const k of ['passwordHash', 'passwordSalt', 'machineCode']) {
    assert.ok(!raw.includes(k), `health 响应不应包含 ${k}`);
  }

  t.diagnostic(`实测：groups=${d.groups} accounts.total=${acc.total} archives=${d.archives} sealedPackages=${d.sealedPackages} users=${d.users} provider=${d.backupAdapter.provider}`);
});

/* ---------------- B. 账号与准入 ---------------- */

test('B1 六角色各 1 账号登录成功且落地页正确', async (t) => {
  const sessionProblems = [];
  for (const [role, username, password] of ROLES) {
    const d = await login(role, username, password);
    assert.equal(d.user?.role, role, `${role} 登录返回角色不符：${d.user?.role}`);
    assert.equal(d.roleEntry?.key, role, `${role} 落地页角色不符：${d.roleEntry?.key}`);
    assert.equal(typeof d.roleEntry?.entryRoute, 'string', `${role} 缺少 entryRoute`);
    assert.ok(d.roleEntry.entryRoute.includes(role), `${role} entryRoute 应带角色标识，实得 ${d.roleEntry.entryRoute}`);
    assert.ok(Array.isArray(d.groupIds), `${role} groupIds 应为数组`);
    assert.equal(typeof d.expiresAt, 'string', `${role} 缺少会话过期时间`);
    if (role === 'ADMIN') assert.equal(d.isAdmin, true, 'ADMIN 登录应标记 isAdmin');
    else assert.equal(d.isAdmin, false, `${role} 不应标记 isAdmin`);

    // 会话可用性：登录拿到的 token 必须能被后续请求受理（否则「登录成功」只是空壳）
    const me = await api('GET', '/api/auth/me', { token: d.token });
    if (me.status !== 200 || me.body?.data?.user?.id !== d.user?.id) {
      sessionProblems.push(`${role}: /api/auth/me → ${me.status}${me.body?.errCode ? ' ' + me.body.errCode : ''}`);
    }

    // 单头能力探测（只记录不判定）：区分「应用不认该头」与「网关剥离该头」
    let headerProbe = '';
    if (role === 'ADMIN') {
      const onlyAuth = await api('GET', '/api/auth/me', { headers: { Authorization: 'Bearer ' + d.token } });
      const onlyXst = await api('GET', '/api/auth/me', { headers: { 'X-Session-Token': d.token } });
      headerProbe = `；单头探测 Authorization=${onlyAuth.status} / X-Session-Token=${onlyXst.status}`;
      t.diagnostic(`单头探测：Authorization-only=${onlyAuth.status}，X-Session-Token-only=${onlyXst.status}（双头=200 但某单头 401 时，说明该头在接入层被剥离）`);
    }

    t.diagnostic(`${role}(${username}) 落地 ${d.roleEntry.entryRoute} groupIds=${JSON.stringify(d.groupIds)} 会话 ${me.status === 200 ? 'OK' : 'REJECTED'}${headerProbe}`);
  }
  // 供后续用例使用的本组标识（先落值，避免会话断言失败时后续用例失去上下文）
  state.ownerGroupId = String(state.logins.OWNER?.groupIds?.[0] || 'PG-001');

  // 先让六个角色都完成登录（保证后续用例有 token 可诊断），再统一断言会话可用性
  assert.deepEqual(sessionProblems, [],
    `登录成功但 token 未被受理（鉴权链路失效，通常为网关未透传/改写 Authorization）：${sessionProblems.join('；')}`);
});

test('B2 匿名访问受保护接口被拒（401 AUTH_REQUIRED）', async () => {
  const probes = [
    '/api/overview',
    `/api/archives?projectId=${encodeURIComponent(state.ownerGroupId || 'PG-001')}`,
    '/api/admin/accounts',
    '/api/admin/users',
    '/api/auth/me',
    '/api/dm/messages?box=inbox',
  ];
  for (const p of probes) {
    const r = await api('GET', p);
    assert.equal(r.status, 401, `匿名访问 ${p} 应 401，实得 ${r.status} ${brief(r)}`);
    assert.equal(r.body?.errCode, 'AUTH_REQUIRED', `匿名访问 ${p} 错误码应为 AUTH_REQUIRED，实得 ${r.body?.errCode}`);
    assert.ok(!r.body?.data, `匿名访问 ${p} 不应返回任何 data`);
  }
});

test('B3 注册申请 → PENDING → 管理员审核通过 → 可登录', async (t) => {
  const username = 'qa_smoke_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const password = DEMO_PASSWORD;
  state.created.username = username;

  const reg = await api('POST', '/api/auth/register', {
    body: { username, name: 'QA 冒烟账号', role: 'OWNER', password },
  });
  assert.equal(reg.status, 200, `注册应 200，实得 ${reg.status} ${brief(reg)}`);
  const uid = reg.body?.data?.user?.id;
  assert.ok(uid, `注册应返回用户 id，实得 ${brief(reg)}`);
  assert.equal(reg.body.data.user.status, 'PENDING', `注册后状态应为 PENDING，实得 ${reg.body.data.user.status}`);
  assert.ok(!JSON.stringify(reg.body).includes('passwordHash'), '注册响应不应回泄 passwordHash');
  state.created.userId = uid;

  // PENDING 不可登录（certification gate）
  const pending = await api('POST', '/api/auth/login', { body: { username, password } });
  assert.equal(pending.status, 403, `PENDING 登录应 403，实得 ${pending.status} ${brief(pending)}`);
  assert.equal(pending.body?.errCode, 'CERTIFICATION_REQUIRED', `PENDING 应 CERTIFICATION_REQUIRED，实得 ${pending.body?.errCode}`);

  // 管理员可见待审
  const list = await api('GET', '/api/admin/users', { token: token('ADMIN') });
  assert.equal(list.status, 200, `管理员用户列表应 200，实得 ${list.status}`);
  const row = (list.body?.data?.items || []).find((x) => x.id === uid);
  assert.ok(row, '管理员用户列表应包含刚注册账号');
  assert.equal(row.status, 'PENDING', `列表状态应为 PENDING，实得 ${row.status}`);

  // 审核通过
  const review = await api('POST', `/api/admin/users/${uid}/review`, {
    token: token('ADMIN'),
    body: { status: 'APPROVED', projectIds: [state.ownerGroupId || 'PG-001'] },
  });
  assert.equal(review.status, 200, `审核应 200，实得 ${review.status} ${brief(review)}`);
  assert.equal(review.body?.data?.user?.status, 'APPROVED', `审核后状态应为 APPROVED，实得 ${review.body?.data?.user?.status}`);

  // 审核后可登录
  const ok = await api('POST', '/api/auth/login', { body: { username, password } });
  assert.equal(ok.status, 200, `审核通过后登录应 200，实得 ${ok.status} ${brief(ok)}`);
  assert.ok(ok.body?.data?.token, '审核通过后应下发 token');
  assert.equal(ok.body.data.user.role, 'OWNER', '审核通过后角色应为 OWNER');
  t.diagnostic(`冒烟账号 ${username}（${uid}）已完成 注册→PENDING→审核→登录 全链路`);
});

/* ---------------- C. 权限抽样 ---------------- */

test('C1 竣工验收单仅 ADMIN 可读（其余五角色 403 PERMISSION_DENIED）', async (t) => {
  const pid = state.ownerGroupId || 'PG-001';
  for (const role of ['OWNER', 'DESIGN', 'SUPERVISOR', 'SUPPLIER', 'CONTRACTOR']) {
    const r = await api('GET', `/api/archives?projectId=${encodeURIComponent(pid)}&type=acceptance`, { token: token(role) });
    assert.equal(r.status, 403, `${role} 读竣工验收单应 403，实得 ${r.status} ${brief(r)}`);
    assert.equal(r.body?.errCode, 'PERMISSION_DENIED', `${role} 应 PERMISSION_DENIED，实得 ${r.body?.errCode}`);
    assert.ok(!r.body?.data, `${role} 403 响应不应携带档案数据`);
  }
  const admin = await api('GET', `/api/archives?projectId=${encodeURIComponent(pid)}&type=acceptance`, { token: token('ADMIN') });
  assert.equal(admin.status, 200, `ADMIN 读竣工验收单应 200，实得 ${admin.status} ${brief(admin)}`);
  assert.ok(Array.isArray(admin.body?.data?.items), 'ADMIN 响应 items 应为数组');
  t.diagnostic(`竣工单：五角色均 403，ADMIN 200，items=${admin.body?.data?.items?.length}`);
});

test('C2 跨组访问被拒（403/404）且本组可读为对照', async (t) => {
  const own = state.ownerGroupId || 'PG-001';
  const mine = await api('GET', `/api/archives?projectId=${encodeURIComponent(own)}&type=drawings`, { token: token('OWNER') });
  assert.equal(mine.status, 200, `业主读本组图纸应 200，实得 ${mine.status} ${brief(mine)}`);

  // 候选他组：先用公开检索拿真实组码，再补 2 个种子组码兜底
  const candidates = new Set();
  const search = await api('GET', `/api/portal/projects/search?q=PG&companyCode=${encodeURIComponent(state.companyCode)}`);
  for (const it of (search.body?.data?.items || [])) if (it?.code) candidates.add(String(it.code));
  for (const c of ['PG-002', 'PG-003', 'PG-030']) candidates.add(c);
  candidates.delete(own);
  const list = [...candidates].slice(0, 3);
  assert.ok(list.length > 0, '未能取得任何他组候选，跨组用例无法进行');

  for (const code of list) {
    const r = await api('GET', `/api/archives?projectId=${encodeURIComponent(code)}`, { token: token('OWNER') });
    assert.ok([403, 404].includes(r.status), `跨组访问 ${code} 应 403/404，实得 ${r.status} ${brief(r)}`);
    assert.ok(!r.body?.data?.items?.length, `跨组访问 ${code} 不应返回档案条目`);
  }
  t.diagnostic(`跨组候选 ${list.join(',')} 全部 403/404；本组 ${own} 200`);
});

test('C3 定向私信第三方不可见（默认关闭：写操作，本地专项已覆盖）', {
  skip: process.env.ONLINE_SMOKE_DM === '1'
    ? false
    : '默认关闭：向共享演示数据投递私信会留痕；本地 tests/test_direct_isolation_v2.mjs 9/9 已覆盖。置 ONLINE_SMOKE_DM=1 可开启。',
}, async (t) => {
  const pid = state.ownerGroupId || 'PG-001';
  const people = await api('GET', `/api/people/search?projectId=${encodeURIComponent(pid)}`, { token: token('SUPPLIER') });
  assert.equal(people.status, 200, `人员搜索应 200，实得 ${people.status} ${brief(people)}`);
  const ownerId = (people.body?.data?.items || []).find((x) => x.role === 'OWNER')?.userId;
  assert.ok(ownerId, `人员搜索应返回业主收件人标识，实得 ${brief(people)}`);

  const mark = 'QA-ONLINE-SMOKE-' + Date.now().toString(36);
  const sent = await api('POST', '/api/dm/messages', {
    token: token('SUPPLIER'), body: { projectId: pid, toUserId: ownerId, content: mark },
  });
  assert.equal(sent.status, 200, `定向私信应 200，实得 ${sent.status} ${brief(sent)}`);

  const inbox = await api('GET', '/api/dm/messages?box=inbox', { token: token('OWNER') });
  assert.ok(JSON.stringify(inbox.body?.data || {}).includes(mark), '指定收件人应能看到该私信');

  for (const role of ['DESIGN', 'SUPERVISOR', 'CONTRACTOR', 'ADMIN']) {
    const box = await api('GET', '/api/dm/messages?box=inbox', { token: token(role) });
    assert.ok(!JSON.stringify(box.body?.data || {}).includes(mark), `第三方 ${role} 不应看到该私信`);
  }
  t.diagnostic(`私信标记 ${mark} 仅业主可见，四个第三方均不可见`);
});

/* ---------------- D. 管理员后台数据维护 ---------------- */

test('D1 管理员新增项目 + 状态推进各 1 次成功（含持久化复核）', async (t) => {
  const before = await api('GET', '/api/projects?size=200', { token: token('ADMIN') });
  assert.equal(before.status, 200, `项目列表应 200，实得 ${before.status} ${brief(before)}`);
  const beforeRows = before.body?.data?.items || [];
  const beforeTotal = Number(before.body?.data?.total ?? beforeRows.length);
  const beforeIds = new Set(beforeRows.map((x) => x.id));

  const code = 'QA-' + Date.now().toString(36).toUpperCase();
  state.created.projectCode = code;
  const created = await api('POST', '/api/projects', {
    token: token('ADMIN'),
    body: { name: 'QA 线上冒烟项目', code, area: 88, address: 'QA 冒烟地址' },
  });
  assert.equal(created.status, 200, `新增项目应 200，实得 ${created.status} ${brief(created)}`);
  const item = created.body?.data?.item;
  assert.ok(item?.id, `新增项目应返回 id，实得 ${brief(created)}`);
  assert.equal(item.status, 'DRAFT', `新增项目初始状态应为 DRAFT，实得 ${item.status}`);

  // 主键唯一：种子 counters 为空时 newId 会从 -001 重发，与既有项目撞 id
  // （撞 id 后 transition/GET/DELETE 全部命中旧记录，属数据完整性缺陷，不放过）
  state.created.collision = beforeIds.has(item.id);
  assert.ok(!state.created.collision,
    `新增项目主键与既有项目重复（${item.id}，既有 ${[...beforeIds].join(',')}）：种子 counters 未预置，newId 重发前缀序号`);
  // 撞 id 时不能按 id 删除（会把演示项目一并删掉），故仅在唯一时登记清理
  state.created.projectId = state.created.collision ? null : item.id;

  // 落库复核：用总数 +1 而非 id 存在性（撞 id 时旧记录会让存在性断言假通过）
  const list = await api('GET', '/api/projects?size=200', { token: token('ADMIN') });
  assert.equal(list.status, 200, `项目列表应 200，实得 ${list.status}`);
  assert.equal(list.body?.data?.total, beforeTotal + 1,
    `新增后项目总数应为 ${beforeTotal + 1}，实得 ${list.body?.data?.total}`);
  assert.ok((list.body?.data?.items || []).some((x) => x.id === item.id && x.code === code), '新增项目应可按 id+code 命中');

  // 状态推进 DRAFT → ACTIVE
  const trans = await api('POST', `/api/projects/${item.id}/transition`, {
    token: token('ADMIN'), body: { to: 'ACTIVE' },
  });
  assert.equal(trans.status, 200, `状态推进应 200，实得 ${trans.status} ${brief(trans)}`);
  assert.equal(trans.body?.data?.item?.status, 'ACTIVE', `推进后状态应为 ACTIVE，实得 ${trans.body?.data?.item?.status}`);
  assert.equal(typeof trans.body?.data?.item?.statusLabel, 'string', '推进后应返回 statusLabel');

  // 非法迁移应被拒（状态机未被放宽）
  const bad = await api('POST', `/api/projects/${item.id}/transition`, {
    token: token('ADMIN'), body: { to: 'CLOSED' },
  });
  assert.ok([409, 400].includes(bad.status), `ACTIVE→CLOSED 应被拒（409/400），实得 ${bad.status} ${brief(bad)}`);
  t.diagnostic(`新增项目 ${item.id}/${code} DRAFT→ACTIVE 成功；非法迁移被拒 ${bad.status}/${bad.body?.errCode}`);
});

test('D2 非管理员调用后台接口被拒（403 ADMIN_ONLY）', async () => {
  for (const role of ['OWNER', 'DESIGN', 'SUPPLIER']) {
    const r = await api('GET', '/api/admin/accounts', { token: token(role) });
    assert.equal(r.status, 403, `${role} 访问后台应 403，实得 ${r.status} ${brief(r)}`);
    assert.equal(r.body?.errCode, 'ADMIN_ONLY', `${role} 应 ADMIN_ONLY，实得 ${r.body?.errCode}`);
  }
});

/* ---------------- E. 分享访问与验证入口（匿名只读） ---------------- */

test('E1 只读分享匿名可达、结构正确、不含敏感字段；吊销后即失效', async (t) => {
  const admin = token('ADMIN');
  const projects = await api('GET', '/api/projects?size=200', { token: admin });
  assert.equal(projects.status, 200, `项目列表应 200，实得 ${projects.status}`);
  const target = (projects.body?.data?.items || [])[0];
  assert.ok(target?.id, '无任何项目可用于创建分享');

  const sh = await api('POST', '/api/shares', {
    token: admin, body: { projectId: target.id, scope: 'PROGRESS', expiresInHours: 1 },
  });
  assert.equal(sh.status, 200, `创建分享应 200，实得 ${sh.status} ${brief(sh)}`);
  const share = sh.body?.data?.share;
  assert.ok(share?.token, `分享应返回 token，实得 ${brief(sh)}`);
  assert.match(String(sh.body?.data?.url || ''), /^\/#\/share\//, `分享 url 形式应为 /#/share/<token>，实得 ${sh.body?.data?.url}`);
  state.created.shareId = share.id;

  const pub = await api('GET', `/api/public/share/${encodeURIComponent(share.token)}`);
  assert.equal(pub.status, 200, `匿名访问分享应 200，实得 ${pub.status} ${brief(pub)}`);
  const proj = pub.body?.data?.project;
  assert.ok(proj && typeof proj === 'object', '分享响应应包含 project');
  assert.equal(typeof proj.code, 'string', '分享应含项目 code');
  assert.equal(typeof proj.statusLabel, 'string', '分享应含 statusLabel');
  assert.equal(proj.shareScope, 'PROGRESS', `分享范围应为 PROGRESS，实得 ${proj.shareScope}`);
  const raw = JSON.stringify(pub.body);
  for (const k of SENSITIVE_KEYS) {
    assert.ok(!raw.includes(k), `分享响应不应包含敏感字段 ${k}`);
  }
  assert.ok(!/@/.test(raw), '分享响应不应包含邮箱形态的联络信息');

  const revoke = await api('DELETE', `/api/shares/${share.id}`, { token: admin });
  assert.equal(revoke.status, 200, `吊销分享应 200，实得 ${revoke.status} ${brief(revoke)}`);
  const gone = await api('GET', `/api/public/share/${encodeURIComponent(share.token)}`);
  assert.equal(gone.status, 404, `吊销后匿名访问应 404，实得 ${gone.status} ${brief(gone)}`);
  assert.equal(gone.body?.errCode, 'SHARE_NOT_FOUND', `吊销后应 SHARE_NOT_FOUND，实得 ${gone.body?.errCode}`);
  state.created.shareId = null;
  t.diagnostic(`分享 ${share.id} 匿名可达→吊销后 404，敏感字段筛查 ${SENSITIVE_KEYS.length} 项通过`);

  // P3 文案一致性（放最后，避免掩盖上面的功能断言）：生成成功的弹窗会把 data.notice
  // 原样展示在公网链接下方，不能再出现「不产生公网链接」这类与在线演示互相矛盾的表述。
  const notice = String(sh.body?.data?.notice || '');
  assert.ok(!/不产生公网链接|不做公网发布/.test(notice),
    `分享创建提示与公网分享自相矛盾（P3 文案，建议改为「只读、限时有效，可直接转发」）：notice="${notice}"`);
});

test('E2 验证入口与项目检索匿名可达，且不下发业务资料/会话', async (t) => {
  const cc = await api('GET', '/api/portal/company-code');
  assert.equal(cc.status, 200, `公司 Code 应 200，实得 ${cc.status} ${brief(cc)}`);
  const companyCode = String(cc.body?.data?.companyCode || '');
  assert.match(companyCode, /^[A-Z0-9-]{6,32}$/, `公司 Code 形态异常：${companyCode}`);
  state.companyCode = companyCode;

  const roles = await api('GET', '/api/portal/roles');
  assert.equal(roles.status, 200, `角色入口应 200，实得 ${roles.status}`);
  assert.equal(roles.body?.data?.total, 9, `角色入口应为 9，实得 ${roles.body?.data?.total}`);

  const spec = await api('GET', '/api/portal/verify');
  assert.equal(spec.status, 200, `验证入口说明应 200，实得 ${spec.status}`);
  assert.ok(Array.isArray(spec.body?.data?.requiredFields), '验证入口应声明必填字段');

  const pid = state.ownerGroupId || 'PG-001';
  const ver = await api('POST', '/api/portal/verify', { body: { companyCode, groupCode: pid } });
  assert.equal(ver.status, 200, `只读核验应 200，实得 ${ver.status} ${brief(ver)}`);
  assert.equal(ver.body?.data?.verified, true, `核验应 verified=true，实得 ${brief(ver)}`);
  assert.ok(ver.body?.data?.ticket, '核验应发放票据');
  assert.ok(!ver.body?.data?.token, '核验不得发放登录会话 token');
  const raw = JSON.stringify(ver.body);
  for (const k of SENSITIVE_KEYS) {
    assert.ok(!raw.includes(k), `核验响应不应包含 ${k}`);
  }

  // 入口②：脱敏项目检索
  const ps = await api('GET', `/api/portal/projects/search?q=PG&companyCode=${encodeURIComponent(companyCode)}`);
  assert.equal(ps.status, 200, `项目检索应 200，实得 ${ps.status} ${brief(ps)}`);
  assert.ok(Array.isArray(ps.body?.data?.items), '项目检索 items 应为数组');
  assert.ok(!JSON.stringify(ps.body).includes('unitPrice'), '项目检索不得含单价');
  assert.ok(!JSON.stringify(ps.body).includes('designatedMembers'), '项目检索不得含成员名单');

  // 错误公司 Code 必须被拒（防枚举对照）
  const wrong = await api('POST', '/api/portal/verify', { body: { companyCode: 'WRONG-CODE', groupCode: pid } });
  assert.equal(wrong.status, 401, `错误公司 Code 应 401，实得 ${wrong.status} ${brief(wrong)}`);
  t.diagnostic(`公司 Code=${companyCode}，核验/检索匿名可达，错误 Code 401`);
});

/* ---------------- F. 移动端（静态走查替代真机） ---------------- */

test('F1 ≤414px 视口无横向溢出的静态证据（viewport + 媒体查询 + 溢出策略）', async (t) => {
  const html = await (await fetch(withShare('/'))).text();
  assert.match(html, /<meta[^>]+name="viewport"[^>]+width=device-width/i, '首页缺少 width=device-width 视口声明');
  assert.match(html, /viewport-fit=cover/i, '首页缺少 viewport-fit=cover（安全区适配）');

  const css = await (await fetch(withShare('/styles.css'))).text();
  assert.match(css, /@media\s*\(max-width:\s*(480|600)px\)/i, 'CSS 缺少 <=600px 的移动断点');
  assert.match(css, /overflow-x:\s*(hidden|auto)/i, 'CSS 缺少横向溢出收口策略（overflow-x）');
  // 不得存在把移动端撑破的固定最小宽度（>414px 的 min-width 会导致横向溢出）；
  // 先剔除 @media 预条件（min-width: 601px 之类是断点定义，不是元素宽度）
  const decls = css.replace(/@media[^{]*\{/gi, '{');
  const offenders = [...decls.matchAll(/min-width:\s*(\d+)px/gi)]
    .map((m) => Number(m[1]))
    .filter((n) => n > 414);
  assert.deepEqual(offenders, [], `存在 >414px 的固定 min-width：${offenders.join(',')}`);
  // 宽表格必须落在可横向滚动的容器内，而不是撑破页面
  assert.match(css, /\.table-wrap[^{]*\{[^}]*overflow-x:\s*auto/i, '.table-wrap 缺少 overflow-x:auto 兜底');
  t.diagnostic('静态走查：viewport=device-width、600px 断点、overflow-x 收口、无 >414px 固定 min-width；未做真机/多浏览器实测');
});

/* ---------------- H. 前端运营路径（静态证据，替代真机） ---------------- */

test('H1 运营/访客路径与移动端收口的前端静态证据（资源级核查）', async (t) => {
  const js = await (await fetch(withShare('/app.js'))).text();
  const css = await (await fetch(withShare('/styles.css'))).text();

  // 说明：无 headless 浏览器可用，此处只核验「部署产物里确实包含这些路径与文案」，
  // 能抓住「本地改了但没重发」的漏发，但不能替代 375/414 真机渲染。
  const mustHave = [
    ['待审核路由 #/pending 的渲染分支', /hash === '#\/pending'/],
    ['注册/登录失败跳转 #/pending', /location\.hash = '#\/pending'/],
    ['分享加载占位文案', /正在打开只读分享/],
    ['分享失效（404/吊销/过期）文案', /分享链接已失效/],
    ['分享已封存（410/SEALED）文案', /该项资料已封存，分享已下线/],
    ['施工节点图表容器 .chart-box', /class="chart-box"/],
    ['后台运营快捷入口六宫格', /运营快捷入口/],
    ['审核通过前项目指派说明（默认全选）', /默认勾选当前全部项目/],
    ['在线演示口径（页脚）', /在线演示环境/],
  ];
  const miss = mustHave.filter(([, rx]) => !rx.test(js)).map(([n]) => n);
  assert.deepEqual(miss, [], `部署产物缺少以下前端能力（可能本地已改但未重发）：${miss.join('、')}`);

  // 移动端收口：图表自适应 + ≤600px 隐藏「全部功能」浮钮（避免与客服浮窗重叠）+ toast 上移
  assert.match(css, /\.chart-box\s+svg\s*\{[^}]*width:\s*100%/i, '.chart-box svg 应 width:100%（否则 375/414 会溢出卡片）');
  const mobile = css.slice(css.indexOf('@media (max-width: 600px)'));
  assert.ok(mobile.length > 0, 'CSS 缺少 max-width:600px 断点');
  assert.match(mobile, /\.v2-drawer-fab\s*\{[^}]*display:\s*none/i, '≤600px 应隐藏「全部功能」浮钮');
  assert.match(mobile, /#toast\s*\{[^}]*bottom:\s*130px/i, '≤600px toast 应上移至 130px（避让底栏）');
  t.diagnostic('静态核查：9 项运营/访客路径文案齐备；图表自适应、浮钮隐藏、toast 上移规则命中（未做 375/414 真机）');
});

/* ---------------- G. 安全冒烟 ---------------- */

test('G1 安全响应头齐全（API 与静态资源一致）', async (t) => {
  // 防嵌入能力的正确判定（CSP Level 3 语义）：
  //   X-Frame-Options: SAMEORIGIN/DENY  → 成立
  //   CSP frame-ancestors 单个源 'none'  → 成立
  //   CSP frame-ancestors 含 '*'         → 允许任意祖先，不成立
  //   CSP frame-ancestors 同时含 'none' 与其他源 → 'none' 被忽略，等效允许任意祖先，不成立
  // 线上分享网关会剥离 XFO 并在 CSP 末尾追加 '*'，属于网关改写；此时记为「环境限制」而非平台缺陷，
  // 但**不判通过**——端到端确实没有防点击劫持能力，必须如实红着并标注原因。
  const frameAncestors = (csp) => {
    const m = csp.match(/frame-ancestors([^;]*)/i);
    if (!m) return { present: false, tokens: [], ok: false, why: '无 frame-ancestors 指令' };
    const tokens = m[1].trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) return { present: true, tokens, ok: false, why: 'frame-ancestors 为空值' };
    const lc = tokens.map((x) => x.toLowerCase());
    const hasNone = lc.includes("'none'");
    if (hasNone && tokens.length > 1) {
      return { present: true, tokens, ok: false, why: "'none' 与其他源共存 → 按 CSP3 被忽略，等效允许任意祖先" };
    }
    if (lc.includes('*')) return { present: true, tokens, ok: false, why: '含通配 * → 允许任意祖先' };
    return { present: true, tokens, ok: true, why: `限制为 ${tokens.join(' ')}` };
  };

  const expect = {
    'x-content-type-options': /^nosniff$/i,
    'referrer-policy': /^no-referrer$/i,
    'cache-control': /no-store/i,
    'x-policy-version': /^PDP-2026\.11$/,
  };
  const envLimited = [];
  for (const p of ['/api/health', '/']) {
    const res = await fetch(withShare(p));
    const missing = [];
    for (const [k, rx] of Object.entries(expect)) {
      const v = String(res.headers.get(k) || '');
      if (!rx.test(v)) missing.push(`${k}="${v || '(缺失)'}"`);
    }
    const xfo = String(res.headers.get('x-frame-options') || '');
    const csp = String(res.headers.get('content-security-policy') || '');
    const fa = frameAncestors(csp);
    const xfoOk = /^(SAMEORIGIN|DENY)$/i.test(xfo);
    const frameOk = xfoOk || fa.ok;
    const proxied = !!res.headers.get('server');
    if (!frameOk) {
      const detail = `防嵌入不生效：X-Frame-Options="${xfo || '缺失'}"；CSP="${csp || '缺失'}"（${fa.why}）`;
      if (proxied) envLimited.push(`${p} ${detail}`);
      else missing.push(detail);
    } else {
      t.diagnostic(`${p} 防嵌入来源：${xfoOk ? 'X-Frame-Options=' + xfo : 'CSP ' + (csp.match(/frame-ancestors[^;]*/i) || [''])[0]}（${xfoOk ? '有效' : fa.why}）`);
    }
    assert.deepEqual(missing, [], `${p} 安全响应头不符合预期（server=${res.headers.get('server') || '源站'}）：${missing.join('；')}`);
  }
  // 网关改写导致端到端防劫持失效：既不判通过也不判平台缺陷，红着并署名「环境限制」
  if (envLimited.length) {
    assert.fail(`环境限制（网关改写 / 非平台缺陷）：${envLimited.join(' | ')}。本地直连时 XFO=SAMEORIGIN 与 CSP frame-ancestors 'none' 均有效。`);
  }
  // 目录穿越不应读到仓库文件
  const trav = await fetch(withShare('/%2e%2e/package.json'));
  assert.ok([400, 403, 404].includes(trav.status), `路径穿越应被拒（400/403/404），实得 ${trav.status}`);
  t.diagnostic('固定安全头 4 项命中、防嵌入成立；路径穿越被拒');
});

test('G2 上传白名单：zip 压缩包 415 UNSUPPORTED_MEDIA_TYPE', async () => {
  const zipB64 = Buffer.from('PK\x03\x04QA').toString('base64');
  const r = await api('POST', '/api/files/upload', {
    token: token('OWNER'),
    body: { fileName: 'qa-smoke.zip', mime: 'application/zip', size: 6, base64: zipB64 },
  });
  assert.equal(r.status, 415, `zip 上传应 415，实得 ${r.status} ${brief(r)}`);
  assert.equal(r.body?.errCode, 'UNSUPPORTED_MEDIA_TYPE', `应 UNSUPPORTED_MEDIA_TYPE，实得 ${r.body?.errCode}`);
});

function rawRequest(method, p, body, agent) {
  const u = new URL(withShare(p));
  const mod = u.protocol === 'https:' ? https : http;
  const port = u.port || (u.protocol === 'https:' ? 443 : 80);
  return new Promise((resolve, reject) => {
    let settled = false;
    const headers = body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {};
    const req = mod.request({ hostname: u.hostname, port, method, path: u.pathname + u.search, agent, headers }, (res) => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { s += c; });
      res.on('end', () => { settled = true; resolve({ status: res.statusCode, headers: res.headers, body: s }); });
    });
    // 413 时服务端可能先响应再销毁连接，写入侧 EPIPE 不应覆盖已到手的响应
    req.on('error', (e) => { if (!settled && !body) reject(e); });
    req.end(body || undefined);
  });
}

test('G3 请求体超限 413 且连接正确关闭（后续请求可复用新连接）', async (t) => {
  const u = new URL(state.base);
  const Agent = u.protocol === 'https:' ? https.Agent : http.Agent;
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });

  const first = await rawRequest('GET', '/api/health', null, agent);
  assert.equal(first.status, 200, `首个请求应 200，实得 ${first.status}`);

  // 通用 /api/* 限额 1MB：2MB 请求体必然 413
  const big = JSON.stringify({ username: 'x', password: 'y', pad: 'B'.repeat(2 * 1024 * 1024) });
  const over = await rawRequest('POST', '/api/auth/login', big, agent);
  assert.equal(over.status, 413, `超限请求体应 413，实得 ${over.status} ${String(over.body).slice(0, 120)}`);

  const fromOrigin = !!over.headers['x-policy-version'];
  // Connection 是逐跳头：经反向代理时由代理自己管理（会被改写为 keep-alive），
  // 端到端只能断言「413 后后续请求仍正常」，不能断言首跳的 Connection 值。
  const proxied = !!over.headers.server;
  if (fromOrigin) {
    // 源站直连：可严格校验错误码
    assert.match(over.body, /BODY_TOO_LARGE/, `源站 413 应 BODY_TOO_LARGE，实得 ${over.body.slice(0, 160)}`);
    if (proxied) {
      t.diagnostic(`413 由源站返回（含 X-Policy-Version），但经代理 ${over.headers.server}：Connection 被改写为 "${over.headers.connection}"（逐跳头），源站 close 行为无法在线观测 → 计入「环境限制」；本地直连已由本用例与 scripts/verify_qa_fixes.mjs 验证。`);
    } else {
      assert.match(String(over.headers.connection || ''), /close/i, `413 响应头应 Connection: close，实得 ${over.headers.connection}`);
    }
  } else {
    t.diagnostic('413 由前置代理返回（无 X-Policy-Version 源站标识），源站 Connection: close 行为无法在线验证 → 计入「环境限制」；本地已由 scripts/verify_qa_fixes.mjs 验证。');
  }

  // 端到端可用性：413 之后服务必须仍可正常响应
  // （直连时验证「同连接复用无残留字节」；经代理时代理会断开客户端连接，改用新连接验证）
  let afterRes = null;
  try {
    afterRes = await rawRequest('GET', '/api/health', null, agent);
  } catch (e) {
    if (!proxied) throw e;
    agent.destroy();
    const fresh = new Agent({ keepAlive: false, maxSockets: 1 });
    afterRes = await rawRequest('GET', '/api/health', null, fresh);
    fresh.destroy();
    t.diagnostic(`413 后原连接被网关断开（${e.message}），改用新连接验证端到端可用性`);
  }
  assert.equal(afterRes.status, 200, `413 之后的服务请求应 200，实得 ${afterRes.status}`);
  assert.match(afterRes.body, /"status"\s*:\s*"UP"/, '413 之后健康检查应返回 UP');

  agent.destroy();
  t.diagnostic(`413 来源=${fromOrigin ? '源站' : '前置代理'}；后续请求 200（服务在拒绝超大请求后仍可用）`);
});
