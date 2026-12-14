/**
 * tests/test_login_lock_ui_v2.mjs · 前端「账号已锁定」提示文案
 *
 * ## 覆盖什么
 *   组1 lockMsg 纯函数：分钟取整边界（尤其「不足 1 分钟」不能显示 0）
 *   组2 端到端：真实触发锁定后，前端拿到的 errCode 与 remainSeconds 正确
 *   组3 链路完整性：api() 透传 remainSeconds、catch 分支走专用文案
 *
 * ## 为什么单独测「不足 1 分钟」
 * 后端返回 remainSeconds，前端向上取整并下限 1。
 * 若向下取整，剩 20 秒会显示「请 0 分钟后再试」—— 用户会以为已解锁。
 * 这是本改动最容易写错的点，必须有测试盯着。
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import vm from 'node:vm';
import { createAppServer } from '../server/index.js';
import { OpsEngine, LOGIN_MAX_FAILS } from '../shared/engine.js';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const APP_JS = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const dataDir = path.join(os.tmpdir(), 'wb_lock_ui_' + Date.now());
let server, base, sandbox, OPS;

function buildSandbox() {
  const nodes = {};
  const el = (id) => (nodes[id] ||= {
    id, innerHTML: '', value: '', className: '', style: {},
    appendChild() {}, remove() {}, setAttribute() {}, getAttribute() { return null; },
    closest() { return null; }, dispatchEvent() {}, click() {},
  });
  const location = { hash: '#/home', origin: base, href: base };
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  const sb = {
    console, setTimeout, clearTimeout, URL, Blob, FormData, Event, Date, Math, JSON,
    encodeURIComponent, decodeURIComponent, confirm: () => true,
    fetch: (url, opts) => fetch(String(url).startsWith('/') ? base + url : url, opts),
    document: {
      getElementById: el, querySelector: () => null, querySelectorAll: () => [],
      createElement: () => ({ click() {}, set href(v) {}, set download(v) {}, style: {} }),
      addEventListener() {},
    },
    window: { addEventListener() {}, location },
    location, localStorage: storage,
    navigator: { clipboard: { writeText: async () => {} } },
  };
  sb.globalThis = sb;
  return sb;
}

before(async () => {
  server = createAppServer(new OpsEngine({ dataDir }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  sandbox = buildSandbox();
  vm.runInNewContext(APP_JS, sandbox, { filename: 'app.js' });
  await new Promise((r) => setTimeout(r, 40));
  OPS = sandbox.__OPS__;
});

after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(dataDir, { recursive: true, force: true });
});


/* ==========================================================================
 * 组 1 · lockMsg 纯函数（分钟取整边界）
 * ======================================================================== */

test('组1-1 lockMsg 已导出，供 QA 验证', () => {
  assert.equal(typeof OPS.lockMsg, 'function', '__OPS__.lockMsg 应可访问');
});

test('组1-2 满 15 分钟 → 显示 15 分钟', () => {
  assert.equal(OPS.lockMsg(900), '账号已锁定，请 15 分钟后再试');
});

test('组1-3 不足 1 分钟 → 显示 1 分钟，绝不显示 0', () => {
  // 目的：这是本改动最容易写错的边界。
  // 若向下取整，剩 20 秒会显示「请 0 分钟后再试」，用户会以为已解锁。
  for (const s of [1, 20, 59]) {
    const msg = OPS.lockMsg(s);
    assert.match(msg, /请 1 分钟后再试/, `remainSeconds=${s} 应显示 1 分钟，实得「${msg}」`);
    assert.equal(/请 0 分钟/.test(msg), false, `remainSeconds=${s} 不得出现 0 分钟`);
  }
});

test('组1-4 恰好整分钟不向上多进一分钟', () => {
  assert.equal(OPS.lockMsg(60), '账号已锁定，请 1 分钟后再试');
  assert.equal(OPS.lockMsg(120), '账号已锁定，请 2 分钟后再试');
});

test('组1-5 超过整分钟但不满下一分钟 → 向上取整', () => {
  // 61 秒 = 1 分 1 秒 → 显示 2 分钟（宁可让用户多等 59 秒，也不提前放行预期）
  assert.equal(OPS.lockMsg(61), '账号已锁定，请 2 分钟后再试');
  assert.equal(OPS.lockMsg(898), '账号已锁定，请 15 分钟后再试');
});

test('组1-6 缺字段 / 非法值 → 回落为不带分钟数的通用措辞', () => {
  // 目的：remainSeconds 是新增字段，老响应或异常路径可能没有。
  // 此时不能显示「请 undefined 分钟」，应降级为通用文案。
  for (const bad of [undefined, null, NaN, 0, -1, 'abc']) {
    const msg = OPS.lockMsg(bad);
    assert.equal(msg, '账号已锁定，请稍后再试',
      `输入 ${String(bad)} 应回落通用措辞，实得「${msg}」`);
  }
});

test('组1-7 文案统一以「账号已锁定」开头', () => {
  // 目的：两处提示（本函数、后端 message）措辞要能对齐，便于用户与运维沟通时指同一件事。
  for (const v of [900, 20, undefined]) {
    assert.match(OPS.lockMsg(v), /^账号已锁定/, `输入 ${v} 的文案应以「账号已锁定」开头`);
  }
});


/* ==========================================================================
 * 组 2 · 端到端：真实触发锁定，前端拿到正确 errCode 与 remainSeconds
 * ======================================================================== */

test('组2-1 触发锁定后，前端拿到 ACCOUNT_LOCKED 且 remainSeconds 合理', async () => {
  const victim = 'own006';
  // 连续失败到触发锁定（循环用字面量 5，不用常量 —— 改阈值时本用例仍能测到真实行为）
  for (let i = 1; i <= 5; i += 1) {
    const r = await sandbox.fetch(base + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: victim, password: 'WRONG' }),
    });
    const j = await r.json();
    if (i < 5) assert.equal(r.status, 401, `第 ${i} 次应为 401`);
    else assert.equal(j.errCode, 'ACCOUNT_LOCKED', '第 5 次应返回 ACCOUNT_LOCKED');
  }

  // 通过前端的 api() 再请求一次，验证前端侧拿到的 errCode / remainSeconds
  let caught;
  try {
    await OPS.api('POST', '/api/auth/login', { username: victim, password: 'WRONG' });
  } catch (e) {
    caught = e;
  }
  assert.ok(caught, '锁定期内应抛错');
  assert.equal(caught.errCode, 'ACCOUNT_LOCKED', '前端应拿到 ACCOUNT_LOCKED');
  assert.equal(typeof caught.remainSeconds, 'number',
    'api() 应透传 remainSeconds —— 否则前端只能从 message 里反解数字');
  assert.ok(caught.remainSeconds > 0 && caught.remainSeconds <= 15 * 60,
    `remainSeconds 应在 (0, 900] 内，实得 ${caught.remainSeconds}`);
});

test('组2-2 普通密码错误不带 remainSeconds（只有锁定才带）', async () => {
  // 目的：确认 err.remainSeconds 不是对所有错误都出现，
  // 否则 catch 分支可能误判为锁定。
  let caught;
  try {
    await OPS.api('POST', '/api/auth/login', { username: 'own007', password: 'WRONG' });
  } catch (e) {
    caught = e;
  }
  assert.ok(caught);
  assert.equal(caught.errCode, 'INVALID_CREDENTIALS');
  assert.equal(caught.remainSeconds, undefined, '非锁定错误不应带 remainSeconds');
});

test('组2-3 前端文案与后端 message 指向同一件事', async () => {
  // 目的：前后端措辞可能不同（后端含「因连续登录失败」「或联系管理员解锁」），
  // 但核心表述「账号已锁定」必须一致，避免用户与客服对不上话。
  const victim = 'own008';
  for (let i = 1; i <= 5; i += 1) {
    await sandbox.fetch(base + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: victim, password: 'WRONG' }),
    });
  }
  let caught;
  try {
    await OPS.api('POST', '/api/auth/login', { username: victim, password: DEMO_PASSWORD });
  } catch (e) {
    caught = e;
  }
  assert.ok(caught);
  assert.match(caught.message, /账号.*锁定/, '后端 message 应含「账号…锁定」');
  assert.match(OPS.lockMsg(caught.remainSeconds), /^账号已锁定/, '前端文案应含「账号已锁定」');
});


/* ==========================================================================
 * 组 3 · 链路完整性（静态守卫）
 * ======================================================================== */

test('组3-1 catch 分支对 ACCOUNT_LOCKED 走专用文案', () => {
  // 目的：确保前端不是简单地把后端 message 原样 toast，
  // 而是对锁定走 lockMsg()。否则本改动的意义（动态分钟数）不成立。
  assert.match(APP_JS, /if\s*\(\s*e\.errCode\s*===\s*['"]ACCOUNT_LOCKED['"]\s*\)/,
    'catch 中应有 ACCOUNT_LOCKED 的专门分支');
  // 本轮改动：提示前缀加了锁图标、并传 warn 级（见组4-6）。
  // 这里只断言「仍走 lockMsg()」，不锁死前缀形式，避免两处断言互相牵制。
  assert.match(APP_JS, /toast\([^;]*lockMsg\(/, '应通过 toast 调用 lockMsg()');
});

test('组3-2 api() 会把 remainSeconds 挂到 error 上', () => {
  assert.match(APP_JS, /err\.remainSeconds\s*=\s*json\.remainSeconds/,
    'api() 应把 json.remainSeconds 复制到 err.remainSeconds');
});

test('组3-3 两处提示使用同一个变量名 remainSeconds', () => {
  // 目的：后端字段名、api 透传、err 属性、lockMsg 形参必须同名，
  // 否则某一环改名后其余环静默失效（不会报错，只是永远显示「稍后再试」）。
  const hits = APP_JS.match(/remainSeconds/g) || [];
  assert.ok(hits.length >= 3,
    `app.js 中 remainSeconds 应出现 ≥3 次（透传、赋值、形参），实得 ${hits.length}`);
});

/* ==========================================================================
 * 组 4 · 四项收尾：审计文案 / 423 视觉 / 解锁按钮
 * ======================================================================== */

test('组4-1 审计文案不再出现「全部 N 条」这种歧义措辞', () => {
  // 目的：原「全部 1 条」可能被读成「总共只有 1 条值得看」，
  // 改为「共 N 条」，明确表达总数。
  assert.equal(/全部\s*'\s*\+\s*auditTotal/.test(APP_JS), false,
    '不应再拼接「全部 N 条」');
  assert.match(APP_JS, /'共 ' \+ auditTotal \+ ' 条'/, '应使用「共 N 条」');
});

test('组4-2 截断时补「显示最近 M 条」，未截断时不啰嗦', () => {
  // 目的：管理员需要一眼看出「有更多但没全显示」。
  assert.match(APP_JS, /auditShown < auditTotal/, '应有截断判定');
  assert.match(APP_JS, /显示最近 ' \+ auditShown \+ ' 条/, '应拼接可见范围');
});

test('组4-3 KPI 与快捷入口使用不同文案变量', () => {
  // 目的：KPI 卡片空间小，只报总量；快捷入口可容长句。
  // 两处若共用一句，要么漏总量、要么卡片被挤。
  assert.match(APP_JS, /auditCountText/, '应存在 auditCountText');
  assert.match(APP_JS, /auditScopeText/, '应存在 auditScopeText');
  assert.notEqual(APP_JS.match(/s: auditCountText/), null, 'KPI 应用 auditCountText');
  assert.notEqual(APP_JS.match(/\$\{auditScopeText\}/), null, '快捷入口应用 auditScopeText');
});

test('组4-4 toast 支持可选第三参 level，且 warn 优先于 err', () => {
  assert.match(APP_JS, /function toast\(msg, isErr, level\)/, 'toast 应有第三参');
  // warn 判定必须在 err 之前，否则同时成立时会落到红色
  const m = APP_JS.match(/const cls = 'toast-item' \+ \(([^;]+)\);/);
  assert.ok(m, '应能定位 class 计算逻辑');
  const expr = m[1];
  assert.ok(expr.indexOf('warn') < expr.indexOf('err'),
    `warn 判定应早于 err，实得表达式：${expr.slice(0, 80)}`);
});

test('组4-5 CSS 定义了 .toast-item.warn（琥珀色）', () => {
  const css = fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.toast-item\.warn\s*\{[^}]*var\(--warn\)/, '应有 warn 样式且用 --warn 变量');
});

test('组4-6 锁定提示走 warn 级且带锁图标', () => {
  // 目的：423 语义是「等待」不是「失败」，用红色会让用户反复重试。
  assert.match(APP_JS, /toast\('🔒 ' \+ lockMsg\([^)]*\), true, 'warn'\)/,
    '锁定提示应为 toast(\'🔒 \' + lockMsg(...), true, \'warn\')');
});

test('组4-7 解锁按钮存在，且不依赖前端拿到的锁定状态', () => {
  // 目的：publicUser 已剥离锁定字段（防泄露）。若为显示按钮而放开，
  // 等于把安全修正退回去。故按钮常显，由后端 wasLocked 如实告知。
  assert.match(APP_JS, /data-action="unlock"/, '应有解锁按钮');
  assert.match(APP_JS, /action === 'unlock'/, '应有 unlock 点击处理');
  assert.match(APP_JS, /\/api\/admin\/unlock/, '应调用解锁端点');
});

test('组4-8 解锁处理会区分「真解锁」与「本来没锁」', () => {
  assert.match(APP_JS, /d\.wasLocked \?/, '应根据 wasLocked 给出不同提示');
});

test('组4-9 解锁按钮不出现于 ADMIN 行', () => {
  // 目的：内置管理员不可停用/解锁（后端 ADMIN_IMMUTABLE），前端不该给入口。
  const m = APP_JS.match(/\$\{x\.role !== 'ADMIN' \? `<button class="btn sm ghost" data-action="unlock"/);
  assert.ok(m, '解锁按钮应受 role !== ADMIN 守卫');
});


/* ==========================================================================
 * 组 5 · 端到端：解锁按钮真的能解锁被锁账号
 * ======================================================================== */

test('组5-1 锁定后调用解锁端点，账号可立即登录', async () => {
  const victim = 'own013';
  for (let i = 1; i <= 5; i += 1) {
    await sandbox.fetch(base + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: victim, password: 'WRONG' }),
    });
  }
  // 确认已锁
  let caught;
  try { await OPS.api('POST', '/api/auth/login', { username: victim, password: DEMO_PASSWORD }); }
  catch (e) { caught = e; }
  assert.equal(caught && caught.errCode, 'ACCOUNT_LOCKED', '前置：应已锁定');

  // 管理员解锁
  const adminTok = await sandbox.fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  }).then((r) => r.json()).then((j) => j.data.token);

  const res = await sandbox.fetch(base + '/api/admin/unlock', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + adminTok },
    body: JSON.stringify({ username: victim }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.data.wasLocked, true, '应报告解锁前处于锁定状态');

  // 解锁后可登录
  const ok = await sandbox.fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: victim, password: DEMO_PASSWORD }),
  });
  assert.equal(ok.status, 200, '解锁后应能立即登录');
});
