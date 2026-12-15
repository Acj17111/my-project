import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createAppServer } from '../server/index.js';
import { OpsEngine } from '../shared/engine.js';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const dataDir = path.join(os.tmpdir(), 'wb_ops_test_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7));
let server, base, engine;
let seq = 0;

function idem() { return 'k-' + Date.now() + '-' + (++seq); }

async function api(method, urlPath, { body, token, key } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (method !== 'GET') headers['Idempotency-Key'] = key || idem();
  const res = await fetch(base + urlPath, {
    method, headers, body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const text = await res.text();
  let payload;
  try { payload = JSON.parse(text); } catch { payload = { raw: text }; }
  return { status: res.status, payload, text, headers: res.headers };
}

before(async () => {
  engine = new OpsEngine({ dataDir });
  server = createAppServer(engine);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const adminToken = () => api('POST', '/api/auth/login', { body: { username: 'admin', password: ADMIN_PASSWORD } }).then((r) => r.payload.data.token);

test('静态资源、SPA 回退与目录穿越防护', async () => {
  for (const p of ['/', '/styles.css', '/app.js', '/favicon.svg', '/favicon.ico']) {
    assert.equal((await fetch(base + p)).status, 200, `${p} 应可访问`);
  }
  assert.equal((await fetch(base + '/missing.js')).status, 404, '缺失资源应如实 404');
  assert.equal((await fetch(base + '/dashboard')).status, 200, '无扩展名前端路由应回退');
  const traversal = await fetch(base + '/%2e%2e%2f%2e%2e%2fpackage.json');
  assert.ok([403, 404].includes(traversal.status), '目录穿越不得读到工程文件');
  assert.ok(!(await traversal.text()).includes('indoor-decoration-ops-webapp'));
});

test('健康检查、元信息与统一错误契约', async () => {
  const h = await api('GET', '/api/health');
  assert.equal(h.status, 200);
  assert.equal(h.payload.data.status, 'UP');
  const meta = await api('GET', '/api/meta');
  assert.equal(meta.payload.data.roles.length, 9);
  assert.equal(meta.payload.data.projectStates.length, 6);
  const miss = await api('GET', '/api/not-exists');
  assert.equal(miss.status, 401, '未登录时未知接口统一返回鉴权错误，不暴露接口清单');
  assert.equal(miss.payload.ok, false);
  assert.equal(miss.payload.errCode, 'AUTH_REQUIRED');
  assert.ok(miss.payload.traceId);
});

test('未登录与越权访问被拦截，管理员后台仅 ADMIN', async () => {
  assert.equal((await api('GET', '/api/projects')).status, 401);
  assert.equal((await api('GET', '/api/admin/users')).status, 401);
  const owner = await api('POST', '/api/auth/login', { body: { username: 'owner', password: DEMO_PASSWORD } });
  assert.equal(owner.status, 200);
  const t = owner.payload.data.token;
  assert.equal((await api('GET', '/api/admin/users', { token: t })).payload.errCode, 'ADMIN_ONLY');
  assert.equal((await api('GET', '/api/admin/audit', { token: t })).status, 403);
  assert.equal((await api('DELETE', '/api/materials/mat-001', { token: t })).status, 403, '非管理员不得删除');
});

test('注册校验、管理员不可自助注册、待审核门禁', async () => {
  assert.equal((await api('POST', '/api/auth/register', { body: { username: 'ab', name: '测试', password: 'Test@12345', role: 'OWNER' } })).payload.errCode, 'INVALID_USERNAME');
  assert.equal((await api('POST', '/api/auth/register', { body: { username: 'tester', name: '测试', password: '123', role: 'OWNER' } })).payload.errCode, 'WEAK_PASSWORD');
  assert.equal((await api('POST', '/api/auth/register', { body: { username: 'tester', name: '测试', password: 'Test@12345', role: 'ADMIN' } })).payload.errCode, 'ADMIN_SELF_REGISTER_FORBIDDEN');
  const reg = await api('POST', '/api/auth/register', {
    body: { username: 'newdesigner', password: 'Test@12345', name: '新设计师', role: 'DESIGN', phone: '13800007777', credential: '资质 123456789012345678' },
  });
  assert.equal(reg.status, 200);
  assert.equal(reg.payload.data.user.status, 'PENDING');
  assert.equal(reg.payload.data.user.phone, '138****7777', '注册时手机号即打码');
  assert.ok(!JSON.stringify(reg.payload).includes('passwordHash'));
  assert.equal((await api('POST', '/api/auth/register', { body: { username: 'newdesigner', password: 'Test@12345', name: '重名', role: 'DESIGN' } })).payload.errCode, 'USERNAME_TAKEN');
  const pending = await api('POST', '/api/auth/login', { body: { username: 'newdesigner', password: 'Test@12345' } });
  assert.equal(pending.status, 403);
  assert.equal(pending.payload.errCode, 'CERTIFICATION_REQUIRED');
  assert.equal((await api('POST', '/api/auth/login', { body: { username: 'admin', password: 'wrong' } })).payload.errCode, 'INVALID_CREDENTIALS');
});

test('管理员审核通过后新用户可登录，且按项目隔离', async () => {
  const at = await adminToken();
  const users = (await api('GET', '/api/admin/users', { token: at })).payload.data.items;
  const nu = users.find((u) => u.username === 'newdesigner');
  assert.ok(nu);
  const review = await api('POST', `/api/admin/users/${nu.id}/review`, { token: at, body: { status: 'APPROVED', projectIds: ['prj-001'] } });
  assert.equal(review.status, 200);
  assert.deepEqual(review.payload.data.user.projectIds, ['prj-001']);
  const lg = await api('POST', '/api/auth/login', { body: { username: 'newdesigner', password: 'Test@12345' } });
  assert.equal(lg.status, 200);
  const t = lg.payload.data.token;
  const p = await api('GET', '/api/projects', { token: t });
  assert.equal(p.payload.data.total, 1);
  assert.equal(p.payload.data.items[0].id, 'prj-001');
  assert.equal((await api('GET', '/api/projects/prj-002', { token: t })).status, 403);
});

test('服务端字段裁剪：预算金额、客户电话、材料单价按角色隐藏', async () => {
  const dt = (await api('POST', '/api/auth/login', { body: { username: 'designer', password: DEMO_PASSWORD } })).payload.data.token;
  // 【2026-12-16 方案 B】DESIGN 已放开 budgets:'r'（只读）→ GET /api/budgets 由 403 改为 200；
  // 但金额字段仍被 shapeRecord 打码（非 ADMIN/OWNER → planned/actual=null, masked=true）。
  const bud = await api('GET', '/api/budgets', { token: dt });
  assert.equal(bud.status, 200, '设计角色已放开预算读权限（只读）');
  const budItems = bud.payload.data.items || [];
  for (const it of budItems) {
    assert.equal(it.planned, null, '设计角色看不到预算金额 planned（服务端打码）');
    assert.equal(it.actual, null, '设计角色看不到预算金额 actual（服务端打码）');
    assert.equal(it.masked, true, '打码标记为 true');
  }
  const cust = await api('GET', '/api/customers', { token: dt });
  assert.equal(cust.status, 403, '设计角色无客户读权限');
  const ot = (await api('POST', '/api/auth/login', { body: { username: 'owner', password: DEMO_PASSWORD } })).payload.data.token;
  const custOwner = await api('GET', '/api/customers', { token: ot });
  assert.equal(custOwner.status, 200);
  assert.match(custOwner.payload.data.items[0].phone, /^138\*\*\*\*1234$/, '业主可见本人脱敏电话');
  const matDesign = await api('GET', '/api/materials', { token: dt });
  assert.equal(matDesign.payload.data.items[0].unitPrice, null, '设计角色看不到单价');
  const st = (await api('POST', '/api/auth/login', { body: { username: 'supplier', password: DEMO_PASSWORD } })).payload.data.token;
  const matSupplier = await api('GET', '/api/materials', { token: st });
  assert.equal(typeof matSupplier.payload.data.items[0].unitPrice, 'number', '供应商可见单价');
  const overview = await api('GET', '/api/overview', { token: dt });
  // 【2026-12-16 方案 B】moneyVisible 直接取自 can(role,'budgets','r')：
  // DESIGN 放开 budgets:'r' 后 → moneyVisible 由 false 变 true（预算汇总金额随之可见）。
  assert.equal(overview.payload.data.moneyVisible, true, '设计角色已可读预算（moneyVisible=true）');
  assert.equal(typeof overview.payload.data.kpi.budgetTotal, 'number', '预算总额随 moneyVisible 可见');
});

test('业务数据 CRUD、敏感打码、幂等重放与持久化回读', async () => {
  const at = await adminToken();
  const created = await api('POST', '/api/materials', {
    token: at, key: 'idem-create-1',
    body: { projectId: 'prj-001', name: '集成测试瓷砖', spec: '600×600', unit: '㎡', qty: 12, unitPrice: 199, supplier: '测试供应商', status: '待下单' },
  });
  assert.equal(created.status, 200);
  const id = created.payload.data.item.id;
  const replay = await api('POST', '/api/materials', {
    token: at, key: 'idem-create-1',
    body: { projectId: 'prj-001', name: '集成测试瓷砖' },
  });
  assert.equal(replay.payload.idempotencyReplay, true, '同键重放不重复写入');
  assert.equal((await api('GET', '/api/materials?q=' + encodeURIComponent('集成测试瓷砖'), { token: at })).payload.data.total, 1);
  const upd = await api('PUT', '/api/materials/' + id, { token: at, body: { qty: 20, status: '已验收' } });
  assert.equal(upd.payload.data.item.qty, 20);
  assert.equal(upd.payload.data.item.status, '已验收');
  const msg = await api('POST', '/api/messages', { token: at, body: { projectId: 'prj-001', content: '联系 13800001234，证件 110101199001011234' } });
  assert.equal(msg.status, 200);
  assert.ok(!msg.payload.data.item.content.includes('13800001234'), '手机号入库即打码');
  assert.match(msg.payload.data.item.content, /1101\*{10}1234/, '证件号入库即打码');
  // 用同一数据目录重建引擎，验证文件持久化
  const again = new OpsEngine({ dataDir });
  const reread = again.request({ method: 'GET', path: '/api/materials/' + id, headers: { authorization: 'Bearer x' } });
  assert.equal(reread.status, 401, '重建后会话不共享，符合内存会话设计');
  assert.ok(again.d.materials.some((x) => x.id === id && x.qty === 20), '重启后业务数据仍在');
  assert.ok(again.d.messages.some((x) => x.content.includes('138****1234')), '重启后打码内容仍在');
  const del = await api('DELETE', '/api/materials/' + id, { token: at });
  assert.equal(del.status, 200);
  assert.equal((await api('GET', '/api/materials/' + id, { token: at })).status, 404);
});

test('项目状态机：合法迁移通过，非法迁移返回 409', async () => {
  const at = await adminToken();
  const bad = await api('POST', '/api/projects/prj-001/transition', { token: at, body: { to: 'DRAFT' } });
  assert.equal(bad.status, 409);
  assert.equal(bad.payload.errCode, 'INVALID_TRANSITION');
  const ok = await api('POST', '/api/projects/prj-002/transition', { token: at, body: { to: 'ACTIVE' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.payload.data.item.status, 'ACTIVE');
  const ownerT = (await api('POST', '/api/auth/login', { body: { username: 'owner', password: DEMO_PASSWORD } })).payload.data.token;
  assert.equal((await api('POST', '/api/projects/prj-001/transition', { token: ownerT, body: { to: 'COMPLETED' } })).status, 403, '仅管理员可推进状态');
});

test('只读分享：免登录可看、脱敏、可吊销', async () => {
  const at = await adminToken();
  const sh = await api('POST', '/api/shares', { token: at, body: { projectId: 'prj-001', scope: 'PROGRESS', expiresInHours: 24 } });
  assert.equal(sh.status, 200);
  const token = sh.payload.data.share.token;
  const pub = await api('GET', '/api/public/share/' + token);
  assert.equal(pub.status, 200);
  const j = JSON.stringify(pub.payload.data.project);
  assert.ok(j.includes('XM-2026-001'));
  assert.ok(!j.includes('budgetTotal') && !j.includes('phone') && !j.includes('unitPrice'), '只读分享不下发金额/联系方式/单价');
  assert.ok(pub.payload.data.project.nodes.length >= 3);
  const audit = await api('GET', '/api/admin/audit', { token: at });
  assert.ok(audit.payload.data.items.some((x) => x.action === 'SHARE_VIEW'), '访问写入审计');
  assert.equal((await api('DELETE', '/api/shares/' + sh.payload.data.share.id, { token: at })).status, 200);
  assert.equal((await api('GET', '/api/public/share/' + token)).payload.errCode, 'SHARE_NOT_FOUND');
});

test('管理员后台：停用回收会话、导出导入、重置需确认、fail-closed', async () => {
  const at = await adminToken();
  const users = (await api('GET', '/api/admin/users', { token: at })).payload.data.items;
  const target = users.find((u) => u.username === 'newdesigner');
  const targetToken = (await api('POST', '/api/auth/login', { body: { username: 'newdesigner', password: 'Test@12345' } })).payload.data.token;
  const susp = await api('POST', `/api/admin/users/${target.id}/suspend`, { token: at, body: { suspended: true } });
  assert.equal(susp.payload.data.user.status, 'SUSPENDED');
  assert.equal((await api('GET', '/api/auth/me', { token: targetToken })).status, 401, '停用后既有令牌立即失效');
  const resume = await api('POST', `/api/admin/users/${target.id}/suspend`, { token: at, body: { suspended: false } });
  assert.equal(resume.payload.data.user.status, 'APPROVED');
  const snap = (await api('GET', '/api/admin/export', { token: at })).payload.data.snapshot;
  assert.ok(Array.isArray(snap.users) && Array.isArray(snap.projects));
  const imp = await api('POST', '/api/admin/import', { token: at, body: { snapshot: snap } });
  assert.equal(imp.status, 200);
  assert.equal(imp.payload.data.projects, snap.projects.length);
  assert.equal((await api('POST', '/api/admin/reset', { token: at, body: {} })).payload.errCode, 'CONFIRM_REQUIRED');
  const toggle = await api('POST', '/api/admin/audit-toggle', { token: at, body: { available: false } });
  assert.equal(toggle.status, 200);
  const blocked = await api('POST', '/api/materials', { token: at, body: { projectId: 'prj-001', name: '审计故障测试' } });
  assert.equal(blocked.status, 422);
  assert.equal(blocked.payload.errCode, 'AUDIT_WRITE_FAILED', '审计写失败应 fail-closed');
  await api('POST', '/api/admin/audit-toggle', { token: at, body: { available: true } });
  assert.equal((await api('POST', '/api/materials', { token: at, body: { projectId: 'prj-001', name: '恢复后写入' } })).status, 200);
});

test('重置演示数据：独立目录验证，不污染主用例', async () => {
  const dir2 = path.join(os.tmpdir(), 'wb_ops_reset_' + Date.now());
  const e = new OpsEngine({ dataDir: dir2 });
  const req = (method, p, body, token) => e.request({ method, path: p, body, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}) } });
  const login = req('POST', '/api/auth/login', { username: 'admin', password: ADMIN_PASSWORD });
  const t = login.body.data.token;
  req('POST', '/api/materials', { projectId: 'prj-001', name: '临时' }, t);
  assert.equal(e.d.materials.length, 5);
  const reset = req('POST', '/api/admin/reset', { confirm: 'RESET' }, t);
  assert.equal(reset.status, 200);
  assert.equal(e.d.materials.length, 4, '恢复为初始 4 条');
  assert.equal(e.d.users.length, 6);
  fs.rmSync(dir2, { recursive: true, force: true });
});
