/**
 * tests/test_login_lock_v2.mjs · 登录失败保护（阈值触发 / 锁定期行为 / 解锁）
 *
 * ## 这四组用例覆盖什么
 *   组1 阈值触发   —— 第几次失败开始锁、何时不锁、成功后是否清零
 *   组2 锁定期行为 —— 锁定期内正确密码/错误密码分别怎样、倒计时是否被重置
 *   组3 解锁       —— 15 分钟到期自动解锁、管理员手动解锁
 *   组4 审计       —— 单次 500 条上限、limit 钳制、按时间保留、字段不泄露
 *
 * ## 为什么能测「15 分钟到期」而不用真等
 * 引擎支持注入时钟（`new OpsEngine({ now })`）。本文件用可拨动的 fakeNow，
 * 把当前时间推后 15 分钟即等同于「锁定期已过」。
 * 前提：锁定判定必须走 this.now()。这是实现侧专门为此对齐的一点 ——
 * 原先用 Date.now() 时这两个用例无法编写。
 *
 * ## 阈值为什么是 5
 * LOGIN_MAX_FAILS 在模块加载时求值，测试进程内无法改环境变量。
 * 故直接断言代码常量：若有人把阈值改成 8，本文件会立刻红。
 */
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  LOGIN_MAX_FAILS, LOGIN_LOCK_MINUTES, AUDIT_PAGE_MAX, AUDIT_RETENTION_DAYS,
} from '../shared/engine.js';
import { makeEngine, req } from './helpers_v2.mjs';

const ADMIN_PW = 'Admin@12345';
const DEMO_PW = 'Demo@12345';

let engine, dataDir;
let fakeNow; // 可拨动的时钟（ISO 串）

// 被锁定的目标账号（池账号，不占用 admin）
const VICTIM = 'own002';

before(() => {
  fakeNow = '2026-12-09T10:00:00.000Z';
  ({ engine, dataDir } = makeEngine('wb_login_lock_', () => fakeNow));
});

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** 发一次登录请求（不走 HTTP，进程内直连） */
const tryLogin = (username, password) => req(
  engine, 'POST', '/api/auth/login', { username, password }, null, {}, {},
);

/** 管理员 token（每次现取，避免受锁定影响） */
const adminToken = () => {
  const r = tryLogin('admin', ADMIN_PW);
  assert.equal(r.status, 200, '管理员应能登录');
  return r.body.data.token;
};

/** 取目标账号对象（池账号或 v1 用户） */
const findVictim = () => (engine.d.groupAccounts || []).find((x) => x.username === VICTIM)
  || (engine.d.users || []).find((x) => x.username === VICTIM);

/** 把账号的锁定与计数状态清干净，让每个用例从同一起点开始 */
const resetVictim = () => {
  const u = findVictim();
  assert.ok(u, `应存在账号 ${VICTIM}`);
  u.loginFailCount = 0;
  u.loginLockedUntil = null;
  u.loginLockedAt = null;
  return u;
};

beforeEach(() => {
  fakeNow = '2026-12-09T10:00:00.000Z';
  resetVictim();
});


/* ==========================================================================
 * 组 1 · 阈值触发
 * ======================================================================== */

test('组1-1 常量符合约定：阈值 5 次、锁定 15 分钟', () => {
  // 目的：把「阈值/时长」钉死。改动常量会让本用例立刻失败，
  // 强制改动者显式面对「这会影响所有已锁账号」这件事。
  assert.equal(LOGIN_MAX_FAILS, 5, '连续失败阈值应为 5');
  assert.equal(LOGIN_LOCK_MINUTES, 15, '锁定时长应为 15 分钟');
});

test('组1-2 前 4 次失败只计数、不锁定（返回 401）', () => {
  // 目的：确认阈值是「达到才锁」，不是「超过就锁」，也不要提前锁。
  // 【循环用字面量 4，不写 LOGIN_MAX_FAILS-1】
  // 若用常量当上界，改大阈值时循环也跟着变长，本用例永远绿 —— 测不到真实行为。
  for (let i = 1; i <= 4; i += 1) {
    const r = tryLogin(VICTIM, 'WRONG_PASSWORD');
    assert.equal(r.status, 401, `第 ${i} 次应返回 401`);
    assert.equal(r.body.errCode, 'INVALID_CREDENTIALS');
  }
  const u = findVictim();
  assert.equal(u.loginFailCount, 4, '计数应为 4');
  assert.equal(u.loginLockedUntil, null, '未达阈值不应写入锁定时间');
});

test('组1-3 第 5 次失败触发锁定（返回 423 ACCOUNT_LOCKED）', () => {
  // 目的：阈值边界。第 5 次是「恰好达到」，必须是锁定而非 401。
  let last;
  // 同上：用字面量 5，不写 LOGIN_MAX_FAILS
  for (let i = 1; i <= 5; i += 1) {
    last = tryLogin(VICTIM, 'WRONG_PASSWORD');
    if (i < 5) {
      assert.equal(last.status, 401, `第 ${i} 次应仍是 401`);
    }
  }
  assert.equal(last.status, 423, '第 5 次应返回 423');
  assert.equal(last.body.errCode, 'ACCOUNT_LOCKED');
  assert.match(last.body.message, /锁定/);
});

test('组1-4 触发锁定时写入 lockedUntil，且计数归零', () => {
  // 目的：锁定状态要落到数据上（否则重启即丢）；计数归零是为了
  // 「解锁后重新累计」，避免一解锁就被下一次失败再锁。
  for (let i = 1; i <= LOGIN_MAX_FAILS; i += 1) tryLogin(VICTIM, 'WRONG_PASSWORD');
  const u = findVictim();

  assert.ok(u.loginLockedUntil, '应写入 loginLockedUntil');
  assert.ok(u.loginLockedAt, '应写入 loginLockedAt');
  assert.equal(u.loginFailCount, 0, '触发锁定后计数应归零');

  // 锁定到期时间应恰好是「当前时间 + 15 分钟」
  const expect = Date.parse(fakeNow) + LOGIN_LOCK_MINUTES * 60 * 1000;
  assert.equal(Date.parse(u.loginLockedUntil), expect,
    `锁定到期时间应为 ${new Date(expect).toISOString()}`);
});

test('组1-5 成功登录会把失败计数清零', () => {
  // 目的：累计计数不能跨「成功」存活，否则偶发失误会长期积压，
  // 正常用户迟早被误锁。
  for (let i = 1; i < LOGIN_MAX_FAILS; i += 1) tryLogin(VICTIM, 'WRONG_PASSWORD');
  let u = (engine.d.groupAccounts || []).find((x) => x.username === VICTIM)
    || (engine.d.users || []).find((x) => x.username === VICTIM);
  assert.equal(u.loginFailCount, LOGIN_MAX_FAILS - 1, '前置：已有 4 次失败');

  const ok = tryLogin(VICTIM, DEMO_PW);
  assert.equal(ok.status, 200, '正确密码应能登录');

  u = (engine.d.groupAccounts || []).find((x) => x.username === VICTIM)
    || (engine.d.users || []).find((x) => x.username === VICTIM);
  assert.equal(u.loginFailCount, 0, '登录成功后计数应清零');
  assert.equal(u.loginLockedUntil, null, '登录成功后不应有锁定');
});

test('组1-6 用户名不存在时不计数、不锁定，但也不暴露差异', () => {
  // 目的：防账号枚举 —— 不存在的用户与「密码错」返回同一 errCode/状态码；
  // 同时不能因不存在的用户名产生锁定状态（否则可用它探测用户是否存在）。
  for (let i = 1; i <= LOGIN_MAX_FAILS + 2; i += 1) {
    const r = tryLogin('no_such_user_xyz', 'whatever');
    assert.equal(r.status, 401, '不存在的用户应一律 401，不进入 423');
    assert.equal(r.body.errCode, 'INVALID_CREDENTIALS');
  }
});


/* ==========================================================================
 * 组 2 · 锁定期行为
 * ======================================================================== */

test('组2-1 锁定期内用【正确密码】也返回 423（锁定优先于密码校验）', () => {
  // 目的：这是锁定的核心价值。若正确密码能穿过去，锁定就只是「错误密码限速」，
  // 攻击者一旦猜中仍可登录。
  for (let i = 1; i <= LOGIN_MAX_FAILS; i += 1) tryLogin(VICTIM, 'WRONG_PASSWORD');

  const r = tryLogin(VICTIM, DEMO_PW);
  assert.equal(r.status, 423, '锁定期内正确密码也必须被拒');
  assert.equal(r.body.errCode, 'ACCOUNT_LOCKED');
  assert.match(r.body.message, /锁定/);
});

test('组2-2 锁定期间调用 registerLoginFailure 不会重置倒计时', () => {
  // 【为什么要绕开路由层直调】锁定期间的真实请求会在「密码校验之前」
  // 直接返回 423，根本走不到 registerLoginFailure()。若只测路由行为，
  // 破坏 registerLoginFailure 内部规则也测不出来（实测已验证过）。
  // 故本用例直接调该方法，确保「锁定期间不重置」这条规则本身有测试保护。
  for (let i = 1; i <= LOGIN_MAX_FAILS; i += 1) tryLogin(VICTIM, 'WRONG_PASSWORD');
  const u = findVictim();
  const until0 = u.loginLockedUntil;
  assert.ok(until0, '前置：已锁定');

  // 拨后 5 分钟，直接调用内部方法
  fakeNow = '2026-12-09T10:05:00.000Z';
  const r = engine.registerLoginFailure(u, VICTIM);

  assert.equal(r.locked, true, '仍应报告锁定中');
  assert.equal(r.justLocked, false, '不应重复触发锁定');
  assert.equal(u.loginLockedUntil, until0,
    '锁定到期时间必须保持不变；'
    + `原 ${until0}，实得 ${u.loginLockedUntil}`);
});

test('组2-3 锁定期内返回的剩余时间随当前时间递减', () => {
  // 目的：确认判定用的是「当前时间 vs lockedUntil」，而不是固定 15 分钟。
  for (let i = 1; i <= LOGIN_MAX_FAILS; i += 1) tryLogin(VICTIM, 'WRONG_PASSWORD');

  fakeNow = '2026-12-09T10:00:00.000Z';
  const s0 = engine.loginLockState(findVictim());
  assert.equal(s0.locked, true);
  assert.ok(s0.remainSeconds > 890 && s0.remainSeconds <= 900,
    `刚锁定时剩余应接近 900 秒，实得 ${s0.remainSeconds}`);

  fakeNow = '2026-12-09T10:10:00.000Z'; // 已过 10 分钟
  const s1 = engine.loginLockState(findVictim());
  assert.equal(s1.locked, true, '10 分钟时仍在锁定中');
  assert.ok(s1.remainSeconds <= 301 && s1.remainSeconds >= 299,
    `过 10 分钟后剩余约 300 秒，实得 ${s1.remainSeconds}`);
});

test('组2-4 锁定期内失败不增加计数', () => {
  // 目的：锁定期内的尝试不应继续累加计数 ——
  // 否则解锁瞬间计数就已远超阈值，等于永久锁定。
  for (let i = 1; i <= LOGIN_MAX_FAILS; i += 1) tryLogin(VICTIM, 'WRONG_PASSWORD');
  for (let i = 0; i < 5; i += 1) {
    fakeNow = new Date(Date.parse('2026-12-09T10:00:00.000Z') + i * 1000).toISOString();
    tryLogin(VICTIM, 'WRONG_PASSWORD');
  }
  const u = findVictim();
  assert.equal(u.loginFailCount, 0, '锁定期内不应累加计数');
});


/* ==========================================================================
 * 组 3 · 解锁
 * ======================================================================== */

test('组3-1 满 15 分钟后自动解锁，正确密码可登录', () => {
  // 目的：锁定期必须是「暂时的」。到期后无需任何人工介入即可恢复。
  for (let i = 1; i <= LOGIN_MAX_FAILS; i += 1) tryLogin(VICTIM, 'WRONG_PASSWORD');
  assert.equal(tryLogin(VICTIM, DEMO_PW).status, 423, '前置：锁定中');

  // 拨到「恰好 15 分钟 + 1 秒」
  fakeNow = new Date(Date.parse('2026-12-09T10:00:00.000Z')
    + LOGIN_LOCK_MINUTES * 60 * 1000 + 1000).toISOString();

  const r = tryLogin(VICTIM, DEMO_PW);
  assert.equal(r.status, 200, '到期后应能正常登录');
  assert.ok(r.body.data && r.body.data.token, '应拿到 token');
});

test('组3-2 到期前 1 秒仍处于锁定状态', () => {
  // 目的：边界。14:59 必须还锁着，15:01 才放行。
  for (let i = 1; i <= LOGIN_MAX_FAILS; i += 1) tryLogin(VICTIM, 'WRONG_PASSWORD');

  fakeNow = new Date(Date.parse('2026-12-09T10:00:00.000Z')
    + LOGIN_LOCK_MINUTES * 60 * 1000 - 1000).toISOString();

  const r = tryLogin(VICTIM, DEMO_PW);
  assert.equal(r.status, 423, '到期前 1 秒仍应锁定');
});

test('组3-3 管理员手动解锁后可立即登录', () => {
  // 目的：用户忘记密码时不必干等 15 分钟。
  for (let i = 1; i <= LOGIN_MAX_FAILS; i += 1) tryLogin(VICTIM, 'WRONG_PASSWORD');
  const tok = adminToken();

  const un = req(engine, 'POST', '/api/admin/unlock', { username: VICTIM }, tok);
  assert.equal(un.status, 200, JSON.stringify(un.body));
  assert.equal(un.body.data.wasLocked, true, '应报告解锁前处于锁定状态');
  assert.equal(un.body.data.unlocked, true);

  const r = tryLogin(VICTIM, DEMO_PW);
  assert.equal(r.status, 200, '手动解锁后应能立即登录');
});

test('组3-4 手动解锁不存在/未锁定的账号：不报错但不谎报', () => {
  // 目的：可重复操作。对未锁定账号解锁应当是幂等的，
  // 且 wasLocked 必须如实反映「本来就没锁」。
  const tok = adminToken();
  const un = req(engine, 'POST', '/api/admin/unlock', { username: VICTIM }, tok);
  assert.equal(un.status, 200);
  assert.equal(un.body.data.wasLocked, false, '本未锁定，wasLocked 应为 false');

  const missing = req(engine, 'POST', '/api/admin/unlock', { username: 'no_such_xyz' }, tok);
  assert.equal(missing.status, 404, '不存在的账号应 404');
});

test('组3-5 非管理员不能解锁（ADMIN_ONLY）', () => {
  // 目的：解锁是特权操作。普通账号能解锁等于可以替别人放行爆破。
  for (let i = 1; i <= LOGIN_MAX_FAILS; i += 1) tryLogin(VICTIM, 'WRONG_PASSWORD');
  // 用另一个未被锁的账号登录，去调解锁
  const other = tryLogin('own003', DEMO_PW);
  assert.equal(other.status, 200, '前置：own003 可登录');
  const tok = other.body.data.token;

  const r = req(engine, 'POST', '/api/admin/unlock', { username: VICTIM }, tok);
  assert.equal(r.status, 403, '非管理员应被拒');
  assert.equal(r.body.errCode, 'ADMIN_ONLY');
});


/* ==========================================================================
 * 组 4 · 审计日志
 * ======================================================================== */

test('组4-1 单次查询默认最多 500 条', () => {
  // 目的：用户明确要求「单次最多返回 500 条」。
  const tok = adminToken();
  const r = req(engine, 'GET', '/api/admin/audit', null, tok);
  assert.equal(r.status, 200);
  // 【断言用字面量 500，不用 AUDIT_PAGE_MAX】
  // 用常量断言的话，把常量改成 5000 本用例也跟着通过 —— 测不到「上限被改大」。
  assert.ok(r.body.data.items.length <= 500,
    `返回条数不得超过 500，实得 ${r.body.data.items.length}`);
  assert.equal(r.body.data.limit, 500, '默认 limit 应为 500');
});

test('组4-2 limit 超过 500 会被钳制到 500', () => {
  // 目的：防止调用方用 limit=999999 一次拉爆内存/带宽。
  const tok = adminToken();
  const r = req(engine, 'GET', '/api/admin/audit', null, tok, { limit: '999999' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.limit, 500, 'limit 应被钳到字面量 500');
  assert.ok(r.body.data.items.length <= 500);
});

test('组4-3 limit 为 0/负数/非数字时回落到默认 500', () => {
  // 目的：边界输入不能让接口返回空数组或报错 ——
  // 运维脚本传错参数时应「拿到默认量」而不是「什么都看不到」。
  const tok = adminToken();
  for (const bad of ['0', '-1', 'abc', '']) {
    const r = req(engine, 'GET', '/api/admin/audit', null, tok, { limit: bad });
    assert.equal(r.status, 200, `limit=${bad} 不应报错`);
    assert.equal(r.body.data.limit, 500, `limit=${bad} 应回落字面量 500`);
  }
});

test('组4-4 limit=10 时按 10 条返回，且 total 反映总量', () => {
  // 目的：limit 生效的同时，total 仍要让调用方知道「总共多少条」，
  // 否则无法判断是否被截断。
  const tok = adminToken();
  const r = req(engine, 'GET', '/api/admin/audit', null, tok, { limit: '10' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.items.length, 10);
  assert.equal(r.body.data.limit, 10);
  assert.ok(r.body.data.total >= 10, 'total 应是全量条数，不是本页条数');
});

test('组4-5 可按 action 过滤（只看登录相关）', () => {
  // 目的：排查爆破时需要快速筛出 LOGIN_FAILED / LOGIN_LOCKED。
  for (let i = 1; i <= LOGIN_MAX_FAILS; i += 1) tryLogin(VICTIM, 'WRONG_PASSWORD');
  const tok = adminToken();
  const r = req(engine, 'GET', '/api/admin/audit', null, tok,
    { action: 'LOGIN_LOCKED', limit: '500' });
  assert.equal(r.status, 200);
  assert.ok(r.body.data.items.length >= 1, '应至少有一条 LOGIN_LOCKED');
  for (const it of r.body.data.items) {
    assert.equal(it.action, 'LOGIN_LOCKED', '过滤后不应混入其他 action');
  }
});

test('组4-6 超过保留天数的审计记录会被清理', () => {
  // 目的：确认「按时间保留」真的生效，而不是只在文档里写着。
  // 做法：直接往 audit 里塞一条超期记录，调用 pruneAudit 后应消失。
  const over = new Date(Date.parse(fakeNow) - (AUDIT_RETENTION_DAYS + 1) * 86400 * 1000).toISOString();
  const fresh = new Date(Date.parse(fakeNow) - 1 * 86400 * 1000).toISOString();
  engine.d.audit.push({ id: 'aud-overdue-test', action: 'TEST_OVERDUE', principalId: 'x', role: 'ADMIN', target: '-', detail: '-', createdAt: over });
  engine.d.audit.push({ id: 'aud-fresh-test', action: 'TEST_FRESH', principalId: 'x', role: 'ADMIN', target: '-', detail: '-', createdAt: fresh });

  const removed = engine.pruneAudit(fakeNow);
  assert.ok(removed >= 1, `应至少清理 1 条过期记录，实得 ${removed}`);
  assert.equal(engine.d.audit.some((x) => x.id === 'aud-overdue-test'), false,
    '超期记录应被清理');
  assert.equal(engine.d.audit.some((x) => x.id === 'aud-fresh-test'), true,
    '未超期记录必须保留');
});

test('组4-7 审计记录不泄露锁定状态到 publicUser', () => {
  // 目的：loginFailCount / loginLockedUntil 属于攻击者可利用的信息
  // （判断是否已被盯上、离锁定还差几次），绝不能下发到前端。
  for (let i = 1; i <= LOGIN_MAX_FAILS; i += 1) tryLogin(VICTIM, 'WRONG_PASSWORD');
  const tok = adminToken();

  const r = req(engine, 'GET', '/api/admin/accounts', null, tok);
  assert.equal(r.status, 200);
  const items = r.body.data.items || [];
  const v = items.find((x) => x.username === VICTIM);
  assert.ok(v, `账号列表应含 ${VICTIM}`);

  for (const k of ['loginFailCount', 'loginLockedUntil', 'loginLockedAt']) {
    assert.equal(Object.prototype.hasOwnProperty.call(v, k), false,
      `不应下发字段 ${k}`);
  }
});
