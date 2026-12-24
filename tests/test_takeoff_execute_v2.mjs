/**
 * tests/test_takeoff_execute_v2.mjs · T4 算量执行（受控执行）实施验收
 *
 * 依据 docs/T4算量执行立项申请_20261222_v1.md（立项编号 TC-T4-20261222-01）
 *   §二 实施清单 1–5 ／ §六 验收标准 A1–A8 ／ §七 P1–P5 审批结论。
 *
 * 覆盖：
 *   A1 默认不执行        TAKEOFF_EXECUTE_DEFAULT=false；adapter 不给 execute → EXECUTE_DISABLED；
 *                        端点不带 execute:true → 响应仍只有 routed 一个键
 *   A2 无 runner 不执行   execute:true 未注入 / 注入非函数 → NO_RUNNER；不抛错、不落库；
 *                        请求体里塞 runner 不被采纳（HTTP 传不了函数，端点也不读 body.runner）
 *   A3 注入 runner 才执行  setTakeoffRunner(fn) 后 executed:true / reason:'OK' / 附 result
 *   A4 adapter 不联网不 spawn  check_script_sideeffects --shared 通过；adapter 无 spawn/联网/落盘
 *   A5 凭据不读 env      adapter 内无环境变量读取；凭据由注入方 runner 闭包自带（不经 adapter）
 *   A6 异常不落库        runner 抛错 → RUNNER_THREW；回填不写、审计不写、条目逐字节不变
 *   A7 既有语义不回归    回填只写 measuredQty：quantity/unitPrice/amount 不变；C13 语义照旧
 *   A8 可回滚            setTakeoffRunner(null) → 立刻回到 NO_RUNNER（与改前一致）
 *
 * 另覆盖 P4（结果回填默认关）：只有 execute:true + backfill:true + bookId 三者齐备且
 * 执行成功（runner 自报 ok）才回填；跳过规则（找不到条目 / 非法数值 / 重复 / 未变化）逐条断言。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';
import * as TakeoffAdapter from '../shared/takeoff_adapter.js';
import { mint, ROOT } from './helpers_v2.mjs';

const ROUTE_PATH = '/api/v2/ai/skills/route';
const BUDGET_TASK_TEXT = '这个图纸要算一下工程量';
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';

const ADAPTER_PATH = fileURLToPath(new URL('../shared/takeoff_adapter.js', import.meta.url));
const ADAPTER_SRC = fs.readFileSync(ADAPTER_PATH, 'utf8');
/** 去掉注释后的「可执行代码」——静态断言只看代码，不把注释里的词（如「不内置 child_process」）算成违规 */
const ADAPTER_CODE = ADAPTER_SRC
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

const TMP_DIRS = [];

function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_takeoff_'));
  TMP_DIRS.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
}

const POST = (engine, p, body, token) =>
  engine.request({ method: 'POST', path: p, body: body || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });
const GET = (engine, p, token, query) =>
  engine.request({ method: 'GET', path: p, query: query || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

/* ---------- 夹具 ---------- */

const ROUTED = Object.freeze({
  skillId: 'drawing-takeoff-budget',
  command: 'python takeoff.py --area 128',
  params: { area: 128 },
});

/** 与 test_budget_items_v2.mjs 同构：走完四步审批，得到一本 CONFIRMED 的 eng_budget 书 */
function confirmedBook(engine, tierKey = 'standard') {
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey, area: 128 }, own.token);
  POST(engine, '/api/v2/budget/window/PG-001/estimate', {}, aib.token);
  const book = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128 }, aib.token).body.data.book;
  POST(engine, `/api/v2/budget/books/${book.id}/approve`, { step: 'design' }, des.token);
  POST(engine, `/api/v2/budget/books/${book.id}/approve`, { step: 'manager' }, pma.token);
  POST(engine, `/api/v2/budget/books/${book.id}/approve`, { step: 'owner' }, own.token);
  return { book, own, aib, des, pma };
}

/** 已拆书（自带 60 条模板条目）+ 各角色 token */
function splitBook(engine) {
  const ctx = confirmedBook(engine);
  const r = POST(engine, `/api/v2/budget/books/${ctx.book.id}/split`, {}, ctx.aib.token);
  assert.equal(r.status, 200, '夹具：split 必须成功');
  const items = (engine.d.budgetItems || []).filter((x) => x && String(x.bookId) === String(ctx.book.id));
  assert.equal(items.length, 60, '夹具：standard 模板 60 条');
  return { ...ctx, items };
}

const itemsOfBook = (engine, bookId) => (engine.d.budgetItems || [])
  .filter((x) => x && String(x.bookId) === String(bookId))
  .map((x) => JSON.stringify(x));

const auditBackfills = (engine) => (engine.d.audit || []).filter((a) => a && a.action === 'BUDGET_ITEM_BACKFILLED');

/* ==========================================================================
 * A1 · 默认不执行
 * ========================================================================== */
test('A1 · 默认不执行：TAKEOFF_EXECUTE_DEFAULT=false、不提供改默认值的接口、adapter 不给 execute → EXECUTE_DISABLED', () => {
  assert.equal(TakeoffAdapter.TAKEOFF_EXECUTE_DEFAULT, false, '默认开关必须恒为 false');
  assert.equal(
    Object.keys(TakeoffAdapter).some((k) => /setTakeoffExecuteDefault|setExecuteDefault/i.test(k)),
    false,
    '不得提供改默认开关的接口（只能每次显式 execute:true）',
  );

  // 不给 execute → EXECUTE_DISABLED，request 仍整理出来（纯函数，不执行）
  const r1 = TakeoffAdapter.executeTakeoff({ routed: ROUTED });
  assert.equal(r1.executed, false);
  assert.equal(r1.reason, 'EXECUTE_DISABLED');
  assert.deepEqual(r1.request, TakeoffAdapter.buildTakeoffRequest(ROUTED));

  // 即便注入了 runner，不显式 execute:true 也绝不执行
  let called = 0;
  const r2 = TakeoffAdapter.executeTakeoff({ routed: ROUTED, runner: () => { called += 1; return { ok: true }; } });
  assert.equal(r2.reason, 'EXECUTE_DISABLED');
  assert.equal(called, 0, '未显式 execute:true → runner 一次都不能被调');

  // execute 传非 true 的「类真值」也不算开启（只有 === true 才算）
  for (const notTrue of [1, 'true', {}, [true]]) {
    const r = TakeoffAdapter.executeTakeoff({ routed: ROUTED, execute: notTrue, runner: () => ({ ok: true }) });
    assert.equal(r.reason, 'EXECUTE_DISABLED', `execute=${JSON.stringify(notTrue)} 不算显式开启`);
  }
});

test('A1 · 端点不带 execute:true → 响应仍只有 routed 一个键（契约一字不变）', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const r = POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT }, admin.token);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body.data), ['routed']);
  assert.equal(r.body.data.routed.skillId, 'drawing-takeoff-budget');
  // 即便注入了 runner，默认请求也绝不执行（否则等于开了自动执行）
  let called = 0;
  engine.setTakeoffRunner(() => { called += 1; return { ok: true, output: { items: [] } }; });
  const r2 = POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT }, admin.token);
  assert.deepEqual(Object.keys(r2.body.data), ['routed']);
  assert.equal(called, 0, '默认请求（不带 execute:true）绝不触发 runner');
});

/* ==========================================================================
 * A2 · 无 runner 不执行
 * ========================================================================== */
test('A2 · 无 runner 不执行：非函数 runner 一律 NO_RUNNER（不抛错）；normalize 是唯一校验入口', () => {
  for (const bad of [undefined, null, 0, 1, 'runner', '', {}, [], true, Symbol('r')]) {
    const r = TakeoffAdapter.executeTakeoff({ routed: ROUTED, execute: true, runner: bad });
    assert.equal(r.executed, false, `runner=${String(bad)} 不得执行`);
    assert.equal(r.reason, 'NO_RUNNER');
    const n = TakeoffAdapter.normalizeTakeoffRunner(bad);
    assert.equal(n.runner, null);
    assert.equal(n.reason, 'NO_RUNNER');
  }
  const fn = () => ({ ok: true });
  assert.equal(TakeoffAdapter.isTakeoffRunner(fn), true);
  assert.equal(TakeoffAdapter.isTakeoffRunner('x'), false);
  const ok = TakeoffAdapter.normalizeTakeoffRunner(fn);
  assert.equal(ok.runner, fn);
  assert.equal(ok.reason, 'OK');
});

test('A2 · 端点 execute:true 未注入 runner → NO_RUNNER、不抛错、不落库；请求体里塞 runner 不被采纳', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const beforeItems = JSON.stringify(engine.d.budgetItems || []);
  const beforeAudit = JSON.stringify(engine.d.audit || []);

  const r1 = POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT, execute: true }, admin.token);
  assert.equal(r1.status, 200, '未注入不是错误 —— 如实回报即可（不 500）');
  assert.equal(r1.body.data.execution.executed, false);
  assert.equal(r1.body.data.execution.reason, 'NO_RUNNER');
  assert.equal(r1.body.data.routed.skillId, 'drawing-takeoff-budget');
  assert.equal(JSON.stringify(engine.d.budgetItems || []), beforeItems, '不得落库');
  assert.equal(JSON.stringify(engine.d.audit || []), beforeAudit, '不得写审计');

  // 请求体里塞一个函数当 runner：端点只认注入槽（this.takeoffRunner），不读 body.runner
  let called = 0;
  const r2 = POST(engine, ROUTE_PATH, {
    text: BUDGET_TASK_TEXT, execute: true, runner: () => { called += 1; return { ok: true }; },
  }, admin.token);
  assert.equal(r2.status, 200);
  assert.equal(r2.body.data.execution.reason, 'NO_RUNNER', '请求体传不了函数，也不该被当成注入');
  assert.equal(called, 0);
});

/* ==========================================================================
 * A3 / A8 · 注入 runner 才执行；清空注入即回到 NO_RUNNER
 * ========================================================================== */
test('A3 / A8 · 注入 runner 才执行（executed:true / OK / 附 result）；清空注入即回到 NO_RUNNER', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });

  // 注入前：NO_RUNNER（现状基线）
  const r0 = POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT, execute: true }, admin.token);
  assert.equal(r0.body.data.execution.reason, 'NO_RUNNER');
  assert.equal(engine.getTakeoffRunner(), null);

  // 注入：宿主进程显式 setTakeoffRunner(fn)
  const seen = [];
  const injected = engine.setTakeoffRunner((req) => {
    seen.push(req);
    return { ok: true, output: { items: [{ itemId: 'bi-x-material-01', measuredQty: 12.5 }] } };
  });
  assert.deepEqual(injected, { ok: true, reason: 'OK' });
  assert.equal(typeof engine.getTakeoffRunner(), 'function');

  const r1 = POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT, execute: true }, admin.token);
  assert.equal(r1.status, 200);
  assert.equal(r1.body.data.execution.executed, true);
  assert.equal(r1.body.data.execution.reason, 'OK');
  assert.equal(r1.body.data.execution.ok, true);
  assert.equal(r1.body.data.execution.result.ok, true);
  assert.equal(r1.body.data.execution.result.output.items[0].measuredQty, 12.5, 'result 原样回传');
  // 不传 backfill → 响应里没有 backfill 键，也不落库（P4 默认关）
  assert.equal('backfill' in r1.body.data, false, '未请求回填 → 响应不多带 backfill');

  assert.equal(seen.length, 1, 'runner 被调用 1 次');
  assert.equal(seen[0].skillId, 'drawing-takeoff-budget');
  assert.deepEqual(
    Object.keys(seen[0]).sort(),
    ['command', 'params', 'skillId'],
    'runner 入参只有契约里的三键（凭据不经 adapter 传递，A5）',
  );

  // 非函数注入：不入槽、不抛错、不覆盖既有 runner
  const badInject = engine.setTakeoffRunner('not-a-function');
  assert.deepEqual(badInject, { ok: false, reason: 'INVALID_RUNNER' });
  assert.equal(typeof engine.getTakeoffRunner(), 'function', '非法注入不得覆盖既有 runner');

  // 清空注入 → 回到 NO_RUNNER（A8 可回滚：去掉注入即回现状）
  const cleared = engine.setTakeoffRunner(null);
  assert.deepEqual(cleared, { ok: true, reason: 'CLEARED' });
  assert.equal(engine.getTakeoffRunner(), null);
  const r2 = POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT, execute: true }, admin.token);
  assert.equal(r2.body.data.execution.executed, false);
  assert.equal(r2.body.data.execution.reason, 'NO_RUNNER');
  assert.equal(seen.length, 1, '清空后 runner 不再被调');
});

test('A3 · adapter 契约边界：routed=null → NO_ROUTED_SKILL；runner 自报 ok:false → executed:true/ok:false', () => {
  const r0 = TakeoffAdapter.executeTakeoff({ routed: null, execute: true, runner: () => ({ ok: true }) });
  assert.equal(r0.executed, false);
  assert.equal(r0.reason, 'NO_ROUTED_SKILL');
  assert.equal(r0.request, null);

  const r1 = TakeoffAdapter.executeTakeoff({ routed: ROUTED, execute: true, runner: () => ({ ok: false, output: {} }) });
  assert.equal(r1.executed, true, 'runner 确实跑了（没抛错、合契约）');
  assert.equal(r1.reason, 'OK');
  assert.equal(r1.ok, false, 'ok 如实反映 runner 自报结果');
});

/* ==========================================================================
 * A4 · adapter 不联网不 spawn（副作用检查器 + 静态断言）
 * ========================================================================== */
test('A4 · 副作用检查器 --shared 退出码 0，takeoff_adapter.js 判为只读库模块', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check_script_sideeffects_20261210.mjs'), '--shared'], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000,
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  assert.equal(r.status, 0, `--shared 应退出码 0，实际 ${r.status}\n${out.slice(0, 800)}`);
  assert.match(out, /✓\s+takeoff_adapter\.js\s+只读库模块（无写副作用）/, 'takeoff_adapter.js 必须被判为只读库模块');
  assert.equal(/\n\s*✗/.test(out), false, `--shared 输出不得有 fail 项：\n${out.slice(0, 800)}`);
});

test('A4 · adapter 代码里没有 spawn / 联网 / 落盘 / 动态加载（只看可执行代码，不看注释）', () => {
  const forbidden = [
    'child_process', 'execSync', 'execFile', 'spawn(', 'fork(',
    'fetch(', 'XMLHttpRequest', 'node:http', 'node:https', 'node:net', 'http.request', 'https.request',
    'writeFile', 'appendFile', 'createWriteStream', 'node:fs', 'fs.', 'eval(', 'new Function(',
  ];
  for (const token of forbidden) {
    assert.equal(ADAPTER_CODE.includes(token), false, `takeoff_adapter.js 的可执行代码不应出现 ${token}`);
  }
  assert.equal(/^\s*import\s/m.test(ADAPTER_CODE), false, 'adapter 是纯函数模块：不 import 任何东西');
  assert.equal(/^\s*export\s+default\s/m.test(ADAPTER_CODE), false, 'adapter 不需要默认导出');
});

/* ==========================================================================
 * A5 · 凭据不读 env；凭据由注入方 runner 闭包自带
 * ========================================================================== */
test('A5 · adapter 内无环境变量读取（代码里不出现 process.env / import.meta.env）', () => {
  assert.equal(ADAPTER_CODE.includes('process.env'), false, 'adapter 不得读 process.env');
  assert.equal(ADAPTER_CODE.includes('import.meta.env'), false, 'adapter 不得读 import.meta.env');
  assert.equal(/\benv\b\s*[.[]/.test(ADAPTER_CODE), false, 'adapter 不得经 env 对象取值');
  assert.equal(/Deno\.env|Bun\.env/.test(ADAPTER_CODE), false, 'adapter 不得读运行时 env');
});

test('A5 · 凭据走调用方闭包：runner 自己拿密钥，adapter 既不知道也不传递', () => {
  const CLOSURE_SECRET = 'tok-closure-only-credential';
  let usedCredential = '';
  const runner = (req) => {
    // 真实执行器在自己的闭包里取凭据（由注入方提供），adapter 对此一无所知
    usedCredential = CLOSURE_SECRET;
    return { ok: true, output: { items: [], echoes: Object.keys(req).sort() } };
  };
  const r = TakeoffAdapter.executeTakeoff({ routed: ROUTED, execute: true, runner });
  assert.equal(r.executed, true);
  assert.equal(usedCredential, CLOSURE_SECRET);
  assert.deepEqual(r.result.output.echoes, ['command', 'params', 'skillId'], '契约里没有凭据位');
  assert.equal(JSON.stringify(r).includes(CLOSURE_SECRET), false, '凭据不得出现在 adapter 的返回值里');
});

/* ==========================================================================
 * A6 · 异常不落库
 * ========================================================================== */
test('A6 · runner 抛错 → RUNNER_THREW（不抛给调用方）；端点同样如实回报、不落库、不写审计', () => {
  const boom = () => { throw new Error('执行器炸了'); };
  const r1 = TakeoffAdapter.executeTakeoff({ routed: ROUTED, execute: true, runner: boom });
  assert.equal(r1.executed, false);
  assert.equal(r1.reason, 'RUNNER_THREW');
  assert.match(r1.error, /执行器炸了/);
  assert.equal('result' in r1, false, '抛错时不得给出 result（没有结果）');

  // 端点：注入会抛错的 runner + 请求回填 → 不写条目、不写审计、不删改任何东西
  const engine = makeEngine();
  const { book, aib } = splitBook(engine);
  const beforeItems = itemsOfBook(engine, book.id);
  const beforeAudit = JSON.stringify(engine.d.audit || []);
  engine.setTakeoffRunner(boom);
  const r2 = POST(engine, ROUTE_PATH, {
    text: BUDGET_TASK_TEXT, execute: true, backfill: true, bookId: book.id,
  }, aib.token);
  assert.equal(r2.status, 200, '执行器抛错是业务结果，不是 500');
  assert.equal(r2.body.data.execution.executed, false);
  assert.equal(r2.body.data.execution.reason, 'RUNNER_THREW');
  assert.equal(r2.body.data.backfill.applied, false);
  assert.equal(r2.body.data.backfill.reason, 'NOT_EXECUTED');
  assert.deepEqual(itemsOfBook(engine, book.id), beforeItems, '条目必须逐字节不变');
  assert.equal(JSON.stringify(engine.d.audit || []), beforeAudit, '不得写审计');
  assert.equal(auditBackfills(engine).length, 0);
});

test('A6 · runner 返回 Promise（异步执行器）→ RUNNER_ASYNC_UNSUPPORTED（不谎报已执行、不落库）', () => {
  const r = TakeoffAdapter.executeTakeoff({
    routed: ROUTED, execute: true, runner: () => Promise.resolve({ ok: true, output: { items: [] } }),
  });
  assert.equal(r.executed, false);
  assert.equal(r.reason, 'RUNNER_ASYNC_UNSUPPORTED');

  const r2 = TakeoffAdapter.executeTakeoff({ routed: ROUTED, execute: true, runner: () => 'not-an-object' });
  assert.equal(r2.executed, false);
  assert.equal(r2.reason, 'RUNNER_BAD_RESULT');

  const r3 = TakeoffAdapter.executeTakeoff({ routed: ROUTED, execute: true, runner: () => null });
  assert.equal(r3.reason, 'RUNNER_BAD_RESULT');
});

/* ==========================================================================
 * P4 · 结果回填（可选开关，默认关）
 * ========================================================================== */
test('P4 · 回填默认关：execute:true + 注入 runner（输出带 items）但不传 backfill → 条目一字不动', () => {
  const engine = makeEngine();
  const { book, aib, items } = splitBook(engine);
  const target = items[0];
  const beforeItems = itemsOfBook(engine, book.id);

  engine.setTakeoffRunner(() => ({ ok: true, output: { items: [{ itemId: target.id, measuredQty: 99 }] } }));
  const r = POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT, execute: true }, aib.token);
  assert.equal(r.body.data.execution.executed, true, '执行本身是成功的');
  assert.equal('backfill' in r.body.data, false, '没请求回填 → 不出现 backfill 键');
  assert.deepEqual(itemsOfBook(engine, book.id), beforeItems, '默认关：条目一字不动');
  assert.equal(auditBackfills(engine).length, 0, '默认关：不写回填审计');
  assert.equal('measuredQty' in engine.d.budgetItems.find((x) => x.id === target.id), false, '没被回填 measuredQty');
});

test('P4 · 回填开关必须与 execute:true 同时传；backfill 缺 bookId → 400', () => {
  const engine = makeEngine();
  const { book, aib } = splitBook(engine);
  engine.setTakeoffRunner(() => ({ ok: true, output: { items: [] } }));

  const r1 = POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT, backfill: true, bookId: book.id }, aib.token);
  assert.equal(r1.status, 400);
  assert.equal(r1.body.errCode, 'BACKFILL_REQUIRES_EXECUTE');

  const r2 = POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT, execute: true, backfill: true }, aib.token);
  assert.equal(r2.status, 400);
  assert.equal(r2.body.errCode, 'INVALID_PARAM');
  assert.match(r2.body.message, /bookId/);

  // backfill 非 true 的各种「类真值」都不算确认
  for (const notTrue of [1, 'true', {}, [true]]) {
    const r = POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT, execute: true, backfill: notTrue, bookId: book.id }, aib.token);
    assert.equal(r.status, 200);
    assert.equal('backfill' in r.body.data, false, `backfill=${JSON.stringify(notTrue)} 不算显式确认`);
  }
});

test('P4 · 回填权限与只读边界：非本组席位 → 403；书不存在 → 404；LOCKED / 已发报价单 → 409', () => {
  const engine = makeEngine();
  const { book, own, aib } = splitBook(engine);
  engine.setTakeoffRunner(() => ({ ok: true, output: { items: [] } }));
  const body = { text: BUDGET_TASK_TEXT, execute: true, backfill: true, bookId: book.id };

  // OWNER 能过路由权限（AGENT_ROSTER_ROLES），但回填是写条目 → 沿用条目写入门：只 ADMIN / 本组席位 AI 预算员
  const rOwner = POST(engine, ROUTE_PATH, body, own.token);
  assert.equal(rOwner.status, 403);
  assert.equal(rOwner.body.errCode, 'BOOK_SPLIT_FORBIDDEN');

  const r404 = POST(engine, ROUTE_PATH, { ...body, bookId: 'book-does-not-exist' }, aib.token);
  assert.equal(r404.status, 404);
  assert.equal(r404.body.errCode, 'BOOK_NOT_FOUND');

  // K10：任一清单已发报价单 → 条目只读
  const bk = engine.d.budgetBooks.find((b) => b.id === book.id);
  bk.split.lists.material.sentQuoteIds.push('Q-1');
  const rSent = POST(engine, ROUTE_PATH, body, aib.token);
  assert.equal(rSent.status, 409);
  assert.equal(rSent.body.errCode, 'SPLIT_ALREADY_SENT');

  // K9：LOCKED 书只读
  bk.split.lists.material.sentQuoteIds.length = 0;
  bk.status = 'LOCKED';
  const rLocked = POST(engine, ROUTE_PATH, body, aib.token);
  assert.equal(rLocked.status, 409);
  assert.equal(rLocked.body.errCode, 'BOOK_LOCKED');
});

test('P4 · 回填成功：只写 measuredQty（quantity/unitPrice/amount 不变）+ 写审计 BUDGET_ITEM_BACKFILLED + 只动目标条目', () => {
  const engine = makeEngine();
  const { book, aib, items } = splitBook(engine);
  const target = items[0];
  const other = items[1];
  const beforeItems = itemsOfBook(engine, book.id);
  const othersBefore = itemsOfBook(engine, book.id).filter((s) => JSON.parse(s).id !== target.id);
  // 读数前基线：夹具流程（审批/拆清单）自己会留 agentCalls —— 这里只关心「回填这一步没写」
  const agentCallsBefore = JSON.stringify(engine.d.agentCalls || []);

  engine.setTakeoffRunner(() => ({
    ok: true,
    output: { items: [{ itemId: target.id, measuredQty: 12.5 }] },
  }));
  const r = POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT, execute: true, backfill: true, bookId: book.id }, aib.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.backfill.requested, true);
  assert.equal(r.body.data.backfill.applied, true);
  assert.equal(r.body.data.backfill.reason, 'OK');
  assert.equal(r.body.data.backfill.bookId, book.id);
  assert.deepEqual(r.body.data.backfill.updated, [{ itemId: target.id, measuredQty: 12.5, beforeMeasuredQty: null }]);
  assert.notEqual(JSON.stringify(beforeItems), JSON.stringify(itemsOfBook(engine, book.id)), '确实落了库');

  const after = engine.d.budgetItems.find((x) => x.id === target.id);
  assert.equal(after.measuredQty, 12.5, 'measuredQty 写入');
  for (const k of ['id', 'bookId', 'groupId', 'groupCode', 'listKey', 'seq', 'name', 'spec', 'unit',
    'quantity', 'unitPrice', 'amount', 'remark', 'source', 'createdAt', 'createdBy']) {
    assert.equal(
      JSON.stringify(after[k]), JSON.stringify(target[k]),
      `${k} 必须原样保留（不自动改既有金额：quantity/unitPrice/amount 一概不碰）`,
    );
  }
  assert.equal(after.amount, target.amount, 'amount 不变');
  assert.equal(after.quantity, target.quantity, 'quantity 不变');
  assert.equal(after.unitPrice, target.unitPrice, 'unitPrice 不变');
  assert.notEqual(after.updatedAt, undefined, '更新痕迹写了');
  assert.equal(after.createdAt, target.createdAt, 'createdAt 不变');

  // 其他条目逐字节不变
  const othersAfter = itemsOfBook(engine, book.id).filter((s) => JSON.parse(s).id !== target.id);
  assert.deepEqual(othersAfter, othersBefore, '只动目标条目');
  assert.equal(engine.d.budgetItems.find((x) => x.id === other.id).measuredQty, other.measuredQty);

  // 审计：BUDGET_ITEM_BACKFILLED 一条，且不写 agentCalls（回填不是一次 AI 对话动作）
  const audits = auditBackfills(engine);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].target, book.id);
  assert.match(audits[0].detail, /BUDGET|backfill|bi-/i);
  assert.equal(JSON.stringify(engine.d.agentCalls || []), agentCallsBefore, '回填不写 agentCalls（不是一次 AI 对话动作）');
});

test('P4 · 回填跳过规则：找不到条目 / 非法数值 / 重复 / 未变化 一律跳过（不新建条目、不抛错）', () => {
  const engine = makeEngine();
  const { book, aib, items } = splitBook(engine);
  const first = items[0];
  // 先给第一条一个已有的实测值（走人工 CRUD，模拟已有实测）
  const put = POST(engine, `/api/v2/budget/books/${book.id}/items`, {
    listKey: first.listKey, name: '已有实测的条目', unit: '项', quantity: 10, unitPrice: 5, measuredQty: 10,
  }, aib.token);
  assert.equal(put.status, 200);
  const withMeasured = put.body.data.item;

  engine.setTakeoffRunner(() => ({
    ok: true,
    output: {
      items: [
        { itemId: 'bi-not-exist-material-99', measuredQty: 3 },     // ITEM_NOT_FOUND
        { itemId: first.id, measuredQty: -1 },                       // INVALID_MEASURED_QTY
        { itemId: first.id, measuredQty: 'abc' },                    // 先到先算：重复项
        { itemId: withMeasured.id, measuredQty: 10 },                // UNCHANGED
        { itemId: '', measuredQty: 2 },                              // INVALID_ITEM_ID
        null,                                                        // 非对象 → INVALID_ITEM_ID
      ],
    },
  }));
  const countBefore = (engine.d.budgetItems || []).length;
  const r = POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT, execute: true, backfill: true, bookId: book.id }, aib.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.backfill.applied, false);
  assert.equal(r.body.data.backfill.reason, 'NOTHING_TO_UPDATE');
  assert.equal(r.body.data.backfill.updated.length, 0);
  const reasons = r.body.data.backfill.skipped.map((x) => x.reason);
  assert.ok(reasons.includes('ITEM_NOT_FOUND'));
  assert.ok(reasons.includes('INVALID_MEASURED_QTY'));
  assert.ok(reasons.includes('DUPLICATE_ITEM'));
  assert.ok(reasons.includes('UNCHANGED'));
  assert.ok(reasons.includes('INVALID_ITEM_ID'));
  assert.equal((engine.d.budgetItems || []).length, countBefore, '不新建条目');
  assert.equal(auditBackfills(engine).length, 0, '没有真正回填 → 不写审计');
});

test('P4 · 回填在「未执行 / runner 自报失败 / 输出为空」时如实不写库', () => {
  const engine = makeEngine();
  const { book, aib } = splitBook(engine);
  const body = { text: BUDGET_TASK_TEXT, execute: true, backfill: true, bookId: book.id };

  // ① 未注入 runner → NOT_EXECUTED
  const r1 = POST(engine, ROUTE_PATH, body, aib.token);
  assert.equal(r1.body.data.execution.reason, 'NO_RUNNER');
  assert.equal(r1.body.data.backfill.applied, false);
  assert.equal(r1.body.data.backfill.reason, 'NOT_EXECUTED');

  // ② runner 自报 ok:false → RUNNER_NOT_OK
  engine.setTakeoffRunner(() => ({ ok: false, output: { items: [{ itemId: 'x', measuredQty: 1 }] } }));
  const r2 = POST(engine, ROUTE_PATH, body, aib.token);
  assert.equal(r2.body.data.execution.executed, true);
  assert.equal(r2.body.data.backfill.applied, false);
  assert.equal(r2.body.data.backfill.reason, 'RUNNER_NOT_OK');

  // ③ runner ok:true 但 output 没 items → NO_OUTPUT_ITEMS
  engine.setTakeoffRunner(() => ({ ok: true, output: {} }));
  const r3 = POST(engine, ROUTE_PATH, body, aib.token);
  assert.equal(r3.body.data.backfill.applied, false);
  assert.equal(r3.body.data.backfill.reason, 'NO_OUTPUT_ITEMS');

  assert.equal(auditBackfills(engine).length, 0);
});

/* ==========================================================================
 * A7 · 既有语义不回归（measuredQty / C13）
 * ========================================================================== */
test('A7 · 回填的 measuredQty 照旧驱动 C13 偏差勾稽（语义不变：无实测不追加、超阈判红）', () => {
  const engine = makeEngine();
  const { book, aib, items } = splitBook(engine);
  const target = items.find((x) => x.listKey === 'material' && Number(x.quantity) > 0);
  assert.ok(target, '夹具：material 清单里应有 quantity>0 的条目');

  const checksOf = () => {
    const books = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' }).body.data.items;
    return books.find((b) => b.id === book.id).checks.items || [];
  };

  // 回填前：没有条目带 measuredQty → 不出现 C13（既有 21 项不变）
  assert.equal(checksOf().some((x) => String(x.code).startsWith('C13')), false);

  // 回填一个超阈实测值（预算量的 1.5 倍 → 偏差 50% > 5%）→ C13 出现且判红
  const dev = Math.round(Number(target.quantity) * 1.5 * 1000) / 1000;
  engine.setTakeoffRunner(() => ({ ok: true, output: { items: [{ itemId: target.id, measuredQty: dev }] } }));
  const r = POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT, execute: true, backfill: true, bookId: book.id }, aib.token);
  assert.equal(r.body.data.backfill.applied, true);
  const c13 = checksOf().filter((x) => String(x.code).startsWith('C13'));
  assert.equal(c13.length, 1, `C13 只按有实测值的条目追加（单据：${JSON.stringify(checksOf().map((x) => x.code))}）`);
  assert.equal(c13[0].ok, false, '偏差超阈 → 照旧判红');

  // 回填不改预算量本身 → 「预算量 vs 实测量」的比对基座没被换掉
  const after = engine.d.budgetItems.find((x) => x.id === target.id);
  assert.equal(after.quantity, target.quantity);
  assert.equal(after.amount, target.amount);
});
