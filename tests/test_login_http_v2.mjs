/**
 * tests/test_login_http_v2.mjs · 登录链路真实 HTTP 端到端
 *
 * 【为什么单独建一个文件】
 * test_online_smoke.mjs 已经用真实 fetch 覆盖了「六角色登录 + token 可被受理」，
 * 但有两块在 HTTP 层完全没有断言：
 *   ① Set-Cookie 下发 —— server/index.js:69 在登录成功时写
 *      `<SESSION_COOKIE>=<token>; Path=/; HttpOnly; SameSite=Lax; Max-Age=<剩余秒>`
 *      这是网关剥离 Authorization 后的第三/第四回退通道，坏了不会有任何测试变红。
 *   ② 登出与 Cookie 清除 —— server/index.js:72-74 在 /api/auth/logout 或
 *      401 AUTH_REQUIRED 时写 `Max-Age=0`，防止过期令牌反复触发 401。
 *
 * 本文件补的就是这两块，外加「同一 token 换四种携带方式都能通过鉴权」的交叉验证。
 *
 * 【与 test_online_smoke 的边界】
 * 那边是「上线冒烟」：可在线上分享链接跑，断言按契约级/数据级分层，会产生副作用。
 * 这边是「登录链路专项」：只在本机自起服务，只读为主，不建项目、不留数据。
 * 两者互补，不重复。
 *
 * 【关键：这里走的是真实 HTTP，不是 engine.request】
 * 通过 createAppServer + listen(0) 起真服务器，用 fetch 发真网络请求，
 * 因此覆盖到路由分发、readBody、authCookieHeaders、鉴权中间件 ——
 * 这些是进程内直连测试（helpers_v2.mjs 的 req）永远碰不到的。
 *
 * 【隔离性】
 * 不占 4174，用 listen(0) 随机端口；数据目录为 mkdtemp 临时目录；
 * 结束时删目录、关服务器。可与其他测试并行，也不会污染交付数据。
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../server/index.js';
import { OpsEngine } from '../shared/engine.js';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const ADMIN_USER = 'admin';
/* 口令取自统一入口 shared/demo_credentials.mjs（默认值回落 shared/seed.js，可被同名环境变量覆盖）。
   注意历史文档里出现过别的值，一律以该统一入口的导出为准。 */
const ADMIN_PASS = ADMIN_PASSWORD;
const DEMO_PASS = DEMO_PASSWORD;

let server, dataDir, base;

/* 原始 fetch 封装：保留 headers 对象，便于断言 Set-Cookie */
async function raw(method, p, { body, headers } = {}) {
  const h = { 'Content-Type': 'application/json', ...(headers || {}) };
  const res = await fetch(base + p, {
    method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ct = String(res.headers.get('content-type') || '');
  const json = ct.includes('json') ? await res.json().catch(() => null) : null;
  return { status: res.status, headers: res.headers, body: json };
}

/* 登录并返回 { token, setCookie, headers, body } */
async function login(username, password) {
  const r = await raw('POST', '/api/auth/login', { body: { username, password } });
  return {
    status: r.status,
    body: r.body,
    headers: r.headers,
    token: r.body?.data?.token || null,
    setCookie: r.headers.get('set-cookie'),
  };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_v2_login_http_'));
  try {
    const shipped = path.join(ROOT, 'data', 'store.json');
    if (fs.existsSync(shipped)) fs.copyFileSync(shipped, path.join(dataDir, 'store.json'));
  } catch { /* 演示数据不可读时用种子兜底 */ }

  const engine = new OpsEngine({ dataDir });
  server = createAppServer(engine);
  const port = await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
  base = `http://127.0.0.1:${port}`;
  console.log(`[login-http] 真实 HTTP 服务已启动：${base}（随机端口 + 临时数据目录）`);
});

after(async () => {
  if (server) await new Promise((res) => server.close(res));
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

/* ==================================================================
 * 1. 前置：服务可达
 * ================================================================== */
test('前置：服务真实可达，health 返回 200 且 ok=true', async () => {
  const r = await raw('GET', '/api/health');
  assert.equal(r.status, 200, '真实网络请求应打通');
  assert.equal(r.body?.ok, true);
  assert.equal(r.body?.data?.status, 'UP');
  /* 安全响应头也必须在真实响应里出现 —— 进程内直连测不到这一层 */
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN');
});

/* ==================================================================
 * 2. 登录成功：响应结构 + 真实 HTTP 状态
 * ================================================================== */
test('登录成功：200，返回 token / 用户 / 落地页，响应头带 traceId', async () => {
  const r = await login(ADMIN_USER, ADMIN_PASS);
  assert.equal(r.status, 200);
  assert.ok(r.token, '应下发 token');
  assert.equal(r.body.data.user.username, ADMIN_USER);
  assert.equal(r.body.data.user.role, 'ADMIN');
  assert.equal(r.body.data.isAdmin, true);
  assert.equal(r.body.data.roleEntry.key, 'ADMIN');
  assert.ok(r.body.data.roleEntry.entryRoute.includes('ADMIN'));
  assert.ok(r.body.traceId, '真实响应应带 traceId');
  assert.equal(r.headers.get('x-trace-id'), r.body.traceId, '响应头与 body 的 traceId 应一致');
});

/* ==================================================================
 * 3. Cookie 下发（原缺口 ①）
 * ================================================================== */
test('Cookie 下发：登录成功写 HttpOnly + SameSite=Lax + Path=/ + 正数 Max-Age', async () => {
  const r = await login(ADMIN_USER, ADMIN_PASS);
  assert.ok(r.setCookie, '登录成功必须下发 Set-Cookie（网关剥离 Authorization 时的回退通道）');

  const c = r.setCookie;
  assert.ok(c.includes(r.token), 'Cookie 值应为本次下发的 token');
  assert.match(c, /HttpOnly/i, 'HttpOnly 必须存在：防 XSS 读取令牌');
  assert.match(c, /SameSite=Lax/i, 'SameSite=Lax 必须存在：跨站 POST 不携带 Cookie，避免 CSRF');
  assert.match(c, /Path=\//i, 'Path=/ 必须存在');

  const m = c.match(/Max-Age=(\d+)/i);
  assert.ok(m, 'Max-Age 必须存在');
  const maxAge = Number(m[1]);
  assert.ok(maxAge > 0, `Max-Age 应为正数，实得 ${maxAge}`);
  /* 会话 TTL 12 小时，允许少量时钟误差 */
  assert.ok(maxAge <= 12 * 3600 + 60, `Max-Age 不应超过会话 TTL，实得 ${maxAge}`);
  assert.ok(maxAge > 12 * 3600 - 120, `Max-Age 应接近 TTL，实得 ${maxAge}`);
});

/* ==================================================================
 * 4. 四种 token 携带方式都能通过鉴权（真实 HTTP）
 * ================================================================== */
test('鉴权交叉：Bearer / X-Session-Token / Cookie / 双头 四种方式都能访问受保护端点', async () => {
  const { token } = await login(ADMIN_USER, ADMIN_PASS);
  assert.ok(token);

  const bearer = await raw('GET', '/api/auth/me', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(bearer.status, 200, 'Authorization: Bearer 应被受理');
  assert.equal(bearer.body.data.user.username, ADMIN_USER);

  const xst = await raw('GET', '/api/auth/me', { headers: { 'X-Session-Token': token } });
  assert.equal(xst.status, 200, 'X-Session-Token 应被受理');

  const cookie = await raw('GET', '/api/auth/me', { headers: { Cookie: `ops_token=${token}` } });
  assert.equal(cookie.status, 200, `Cookie 通道应被受理（serve 层网关场景），实得 ${cookie.status}`);

  const both = await raw('GET', '/api/auth/me', {
    headers: { Authorization: 'Bearer ' + token, 'X-Session-Token': token },
  });
  assert.equal(both.status, 200, '双头并发应正常');
});

/* ==================================================================
 * 5. 失败路径：错误口令 / 不存在账号 / 缺字段
 * ================================================================== */
test('失败路径：错误口令与不存在账号一律 401，且不下发 Cookie', async () => {
  const wrongPass = await login(ADMIN_USER, 'definitely-not-the-password');
  assert.equal(wrongPass.status, 401);
  assert.ok(wrongPass.body?.errCode, '应返回明确 errCode');
  assert.ok(!wrongPass.token, '失败不得下发 token');
  assert.ok(!wrongPass.setCookie, '失败不得下发 Cookie');

  const noUser = await login('no-such-user-xyz', DEMO_PASS);
  assert.equal(noUser.status, 401, '不存在账号不应泄露存在性差异');
  assert.ok(!noUser.token);
  assert.ok(!noUser.setCookie);

  /* 缺 username 时实测返回 401 INVALID_CREDENTIALS，而不是 400 MISSING_FIELD。
     这是有意的防枚举设计：不区分「字段没填」与「账号密码不对」，
     避免攻击者据此判断账号是否存在或字段是否必填。
     断言按实际契约写，并锁住「不得泄露存在性差异」这一点。 */
  const missing = await raw('POST', '/api/auth/login', { body: { password: DEMO_PASS } });
  assert.equal(missing.status, 401, '缺 username 与错误口令应给同一状态码');
  assert.equal(missing.body?.errCode, 'INVALID_CREDENTIALS',
    '缺字段不应返回 MISSING_FIELD，否则可枚举字段必填性');
  assert.ok(!missing.headers.get('set-cookie'), '失败不得下发 Cookie');
});

/* ==================================================================
 * 6. 登出：清 Cookie + token 立即失效（原缺口 ②）
 * ================================================================== */
test('登出：200 且写 Max-Age=0 清 Cookie，随后同一 token 访问受保护端点应 401', async () => {
  const { token } = await login(ADMIN_USER, ADMIN_PASS);
  assert.ok(token);

  /* 登出前确认可用 */
  const before = await raw('GET', '/api/auth/me', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(before.status, 200);

  const out = await raw('POST', '/api/auth/logout', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(out.status, 200, '登出应成功');

  const clearCookie = out.headers.get('set-cookie');
  assert.ok(clearCookie, '登出必须下发清除 Cookie 的响应头');
  assert.match(clearCookie, /Max-Age=0/i, '清除 Cookie 用 Max-Age=0，实得 ' + clearCookie);

  /* 登出后 token 必须失效 —— 否则「登出」只是前端假象 */
  const after1 = await raw('GET', '/api/auth/me', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(after1.status, 401, '登出后同一 token 应失效');
  assert.equal(after1.body?.errCode, 'AUTH_REQUIRED');

  /* 失效响应也应带清除 Cookie，避免残留过期令牌反复触发 401 */
  const clearedOn401 = after1.headers.get('set-cookie');
  assert.ok(clearedOn401 && /Max-Age=0/i.test(clearedOn401),
    '401 AUTH_REQUIRED 时应同时清 Cookie，实得 ' + clearedOn401);
});

/* ==================================================================
 * 7. 无凭据访问受保护端点
 * ================================================================== */
test('无凭据：受保护端点返回 401 AUTH_REQUIRED，并清 Cookie', async () => {
  const r = await raw('GET', '/api/auth/me');
  assert.equal(r.status, 401);
  assert.equal(r.body?.errCode, 'AUTH_REQUIRED');
  const c = r.headers.get('set-cookie');
  assert.ok(c && /Max-Age=0/i.test(c), '无凭据 401 也应清 Cookie');
});

/* ==================================================================
 * 8. 业务账号登录（非 ADMIN 角色）走同一链路
 * ================================================================== */
test('业务账号：业主登录成功，落地页与角色一致，可访问本组流程视图', async () => {
  const r = await login('own001', DEMO_PASS);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.user.role, 'OWNER');
  assert.equal(r.body.data.isAdmin, false);
  assert.ok(r.setCookie, '业务账号同样应下发 Cookie');

  const view = await raw('GET', '/api/flow/PG-001', { headers: { Authorization: 'Bearer ' + r.token } });
  assert.equal(view.status, 200, '登录后应能访问本组流程视图');
});

/* ==================================================================
 * 9. 响应契约：登录响应里不该出现敏感字段
 * ================================================================== */
test('契约：登录响应不得回传口令哈希或明文口令', async () => {
  const r = await login(ADMIN_USER, ADMIN_PASS);
  const flat = JSON.stringify(r.body);
  for (const leak of ['passwordHash', 'password', 'salt', ADMIN_PASS]) {
    assert.ok(!flat.includes(leak), `响应体不应包含 ${leak}`);
  }
  /* 手机号必须脱敏 */
  if (r.body.data.user.phone) {
    assert.match(r.body.data.user.phone, /\*/, '手机号应脱敏显示');
  }
});
