/**
 * tests/test_async_runner_v2.mjs · 受控异步通道（async runner / async generator）验收
 *
 * 背景（截图 3 未决点 (a)）：T4 算量执行 / T5 条目级 AI 生成原本是**同步契约** ——
 * runner / generator 返回 thenable（Promise）时如实返回 RUNNER_ASYNC_UNSUPPORTED /
 * GENERATOR_ASYNC_UNSUPPORTED「不谎报已执行」。但真实算量执行器与真实 LLM 几乎都是异步的
 * （超时 / 网络错误最常见），「真执行」被卡住。
 *
 * 本文件验收「受控异步通道」（默认关、显式声明才开）：
 *   B1 adapter 异步入口 executeTakeoffAsync：
 *        resolved → executed:true / OK / result；rejected → RUNNER_THREW（不外抛、不 reject）
 *        同步 runner / 同步抛错 / 非对象 / 前置判定 → 与同步入口逐字段一致
 *   B2 adapter 异步入口 generateAiItemCandidatesAsync：
 *        resolved → generated:true / OK；rejected → GENERATOR_THREW
 *        非数组 / 空数组 / 未开 llm / 无 generator / 无 mask → 与同步入口逐字段一致
 *   B3 同步入口零回归：executeTakeoff / generateAiItemCandidates 仍不 await，
 *        收到 Promise 一律如实 *_ASYNC_UNSUPPORTED（既有 36 项 T4/T5 断言的行为不变）
 *   B4 端点（T4）：setTakeoffRunner(fn,{async:true}) 声明后 execute:true 分支 await 异步 runner，
 *        回填/审计走同一份代码；rejected → 200 + RUNNER_THREW + 不落库；未声明 → 仍同步契约
 *   B5 端点（T5）：setAiItemGenerator(fn,{async:true}) 声明后 llm:true 分支 await 异步生成器，
 *        脱敏兜底照旧；rejected → GENERATOR_THREW + 不改库 + 不写审计；未声明 → 仍同步契约
 *   B6 engine.request：只有声明异步的两个端点返回 Promise，其余端点仍同步返回普通对象；
 *        幂等录制对异步通道同样生效（finishRequestResult 共用一份）
 *   B7 进程护栏：rejected Promise 经异步通道走完端点不产生 unhandledRejection（子进程 exit 0）
 *   B8 HTTP 层：server 入口对 Promise 结果 await（真实 fetch 拿到的是最终结果，不是空响应）
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';
import * as TakeoffAdapter from '../shared/takeoff_adapter.js';
import * as AiItemGenerator from '../shared/ai_item_generator.js';
import { maskSensitive } from '../shared/auth.js';
import { createAppServer } from '../server/index.js';
import { mint, ROOT } from './helpers_v2.mjs';

const ROUTE_PATH = '/api/v2/ai/skills/route';
const BUDGET_TASK_TEXT = '这个图纸要算一下工程量';
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';

const TMP_DIRS = [];
const SERVERS = [];

function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_async_'));
  TMP_DIRS.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
}

const POST = (engine, p, body, token, extraHeaders) =>
  engine.request({
    method: 'POST',
    path: p,
    body: body || {},
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(extraHeaders || {}) },
  });
const GET = (engine, p, token, query) =>
  engine.request({ method: 'GET', path: p, query: query || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

after(async () => {
  for (const srv of SERVERS) {
    try { await new Promise((resolve) => srv.close(resolve)); } catch { /* 关不掉不影响结论 */ }
  }
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

/* ---------- 夹具（与 test_takeoff_execute_v2 / test_budget_ai_generate_v2 同构） ---------- */

const ROUTED = Object.freeze({
  skillId: 'drawing-takeoff-budget',
  command: 'python takeoff.py --area 128',
  params: { area: 128 },
});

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

const auditOf = (engine, action) => (engine.d.audit || []).filter((a) => a && a.action === action);

const cand = (over = {}) => ({
  listKey: 'material', name: 'AI 候选条目', spec: 'S-01', unit: 'm2', quantity: 10, unitPrice: 25,
  ...over,
});

/** 让出一个宏任务/微任务队列 —— 用来断言「Promise 真被 await 了」这类事 */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/* ==========================================================================
 * B1 · adapter 异步入口 executeTakeoffAsync
 * ========================================================================== */
test('B1 · executeTakeoffAsync：resolved Promise → executed:true / OK / result 原样回传', async () => {
  const seen = [];
  const r = await TakeoffAdapter.executeTakeoffAsync({
    routed: ROUTED,
    execute: true,
    runner: async (req) => {
      seen.push(req);
      await tick();
      return { ok: true, output: { items: [{ itemId: 'bi-x-material-01', measuredQty: 12.5 }] } };
    },
  });
  assert.equal(r.executed, true, '异步执行器被真执行并拿到结果');
  assert.equal(r.reason, 'OK');
  assert.equal(r.ok, true, 'ok 仍由 runner 自报 result.ok 决定');
  assert.equal(r.result.output.items[0].measuredQty, 12.5, 'result 原样回传');
  assert.deepEqual(r.request, TakeoffAdapter.buildTakeoffRequest(ROUTED));
  assert.equal(seen.length, 1);
  assert.deepEqual(Object.keys(seen[0]).sort(), ['command', 'params', 'skillId'], 'runner 入参仍只有契约三键');

  // runner 自报 ok:false → executed:true 但 ok:false（回填必须同时满足两者，语义与同步一致）
  const r2 = await TakeoffAdapter.executeTakeoffAsync({
    routed: ROUTED, execute: true, runner: async () => ({ ok: false, output: {} }),
  });
  assert.equal(r2.executed, true);
  assert.equal(r2.reason, 'OK');
  assert.equal(r2.ok, false);
});

test('B1 · executeTakeoffAsync：rejected Promise → RUNNER_THREW（Promise 本身不 reject、不带 result）', async () => {
  let settled = null;
  const p = TakeoffAdapter.executeTakeoffAsync({
    routed: ROUTED,
    execute: true,
    runner: async () => { await tick(); throw new Error('执行器超时'); },
  });
  assert.equal(typeof p.then, 'function', '异步入口返回 Promise');
  const r = await p.then((v) => { settled = 'resolved'; return v; }, (e) => { settled = 'rejected'; throw e; });
  assert.equal(settled, 'resolved', '异步入口绝不 reject —— 执行失败是业务结果，不是异常');
  assert.equal(r.executed, false);
  assert.equal(r.reason, 'RUNNER_THREW');
  assert.match(r.error, /执行器超时/);
  assert.equal('result' in r, false, '抛错时不得给出 result');
  assert.deepEqual(r.request, TakeoffAdapter.buildTakeoffRequest(ROUTED));

  // 非 Promise 值的 rejection 原因也如实字符串化
  const r2 = await TakeoffAdapter.executeTakeoffAsync({
    routed: ROUTED, execute: true, runner: async () => { throw 'a-string-reason'; },
  });
  assert.equal(r2.reason, 'RUNNER_THREW');
  assert.equal(r2.error, 'a-string-reason');
});

test('B1 · executeTakeoffAsync：前置判定 / 同步 runner / 同步抛错 / 出参契约 与同步入口逐字段一致', async () => {
  // 前置判定（同步入口与异步入口共用 prepareTakeoffRun）
  assert.deepEqual(
    await TakeoffAdapter.executeTakeoffAsync({ routed: null, execute: true, runner: () => ({ ok: true }) }),
    TakeoffAdapter.executeTakeoff({ routed: null, execute: true, runner: () => ({ ok: true }) }),
  );
  assert.equal((await TakeoffAdapter.executeTakeoffAsync({ routed: ROUTED })).reason, 'EXECUTE_DISABLED');
  assert.equal((await TakeoffAdapter.executeTakeoffAsync({ routed: ROUTED, execute: true })).reason, 'NO_RUNNER');
  assert.equal(
    (await TakeoffAdapter.executeTakeoffAsync({ routed: ROUTED, execute: true, runner: 'nope' })).reason,
    'NO_RUNNER',
  );

  // 同步 runner（直接返回对象）→ 与同步入口逐字段一致
  const syncRunner = () => ({ ok: true, output: { items: [] } });
  assert.deepEqual(
    await TakeoffAdapter.executeTakeoffAsync({ routed: ROUTED, execute: true, runner: syncRunner }),
    TakeoffAdapter.executeTakeoff({ routed: ROUTED, execute: true, runner: syncRunner }),
  );

  // 同步抛错 → RUNNER_THREW（与同步入口一致）；async 声明不改变这条语义
  const boom = () => { throw new Error('同步炸'); };
  assert.deepEqual(
    await TakeoffAdapter.executeTakeoffAsync({ routed: ROUTED, execute: true, runner: boom }),
    TakeoffAdapter.executeTakeoff({ routed: ROUTED, execute: true, runner: boom }),
  );

  // 出参契约：同步非对象 / resolve 出非对象 → 都是 RUNNER_BAD_RESULT
  const badSync = TakeoffAdapter.executeTakeoff({ routed: ROUTED, execute: true, runner: () => 'not-an-object' });
  assert.equal(badSync.reason, 'RUNNER_BAD_RESULT');
  const badAsync = await TakeoffAdapter.executeTakeoffAsync({
    routed: ROUTED, execute: true, runner: async () => 'not-an-object',
  });
  assert.deepEqual(badAsync, badSync, 'resolve 出非对象与同步返回非对象同一份回报');
  const badNull = await TakeoffAdapter.executeTakeoffAsync({ routed: ROUTED, execute: true, runner: async () => null });
  assert.equal(badNull.reason, 'RUNNER_BAD_RESULT');
  const badUndef = await TakeoffAdapter.executeTakeoffAsync({ routed: ROUTED, execute: true, runner: async () => undefined });
  assert.equal(badUndef.reason, 'RUNNER_BAD_RESULT');
});

test('B3 · 同步入口零回归：executeTakeoff 收到 Promise 仍如实 RUNNER_ASYNC_UNSUPPORTED（不 await、不谎报）', async () => {
  let called = 0;
  const r = TakeoffAdapter.executeTakeoff({
    routed: ROUTED,
    execute: true,
    runner: () => { called += 1; return Promise.resolve({ ok: true, output: { items: [] } }); },
  });
  assert.equal(r.executed, false, '同步入口绝不谎报已执行');
  assert.equal(r.reason, 'RUNNER_ASYNC_UNSUPPORTED');
  assert.equal(r.ok, undefined);
  assert.equal(called, 1);
  await tick(); // 挂空处理器后不产生 unhandledRejection
  // 已 reject 的 Promise 同样如实拒绝、不打掉进程
  const r2 = TakeoffAdapter.executeTakeoff({
    routed: ROUTED, execute: true, runner: () => Promise.reject(new Error('timeout')),
  });
  assert.equal(r2.reason, 'RUNNER_ASYNC_UNSUPPORTED');
  await tick();
});

/* ==========================================================================
 * B2 · adapter 异步入口 generateAiItemCandidatesAsync
 * ========================================================================== */
test('B2 · generateAiItemCandidatesAsync：resolved Promise → generated:true / OK；候选原样回传', async () => {
  const seen = [];
  const r = await AiItemGenerator.generateAiItemCandidatesAsync({
    context: { bookId: 'b1', remark: '联系人电话 13800138000' },
    llm: true,
    mask: maskSensitive,
    generator: async (ctx) => { seen.push(ctx); await tick(); return [cand({ name: '异步候选' })]; },
  });
  assert.equal(r.generated, true);
  assert.equal(r.reason, 'OK');
  assert.equal(r.candidates.length, 1);
  assert.equal(r.candidates[0].name, '异步候选');
  assert.equal(seen.length, 1, '生成器被调用 1 次');
  assert.equal(JSON.stringify(seen[0]).includes('13800138000'), false, '异步通道同样先脱敏再送生成器');
  assert.ok(JSON.stringify(seen[0]).includes('138****8000'));
  assert.equal(JSON.stringify(r.context).includes('13800138000'), false);
});

test('B2 · generateAiItemCandidatesAsync：rejected Promise → GENERATOR_THREW（不外抛）；非数组 / 空数组 / 未开 / 无 mask', async () => {
  let settled = null;
  const p = AiItemGenerator.generateAiItemCandidatesAsync({
    context: { bookId: 'b1' },
    llm: true,
    mask: maskSensitive,
    generator: async () => { await tick(); throw new Error('LLM timeout'); },
  });
  const rejected = await p.then(
    (v) => { settled = 'resolved'; return v; },
    (e) => { settled = 'rejected'; throw e; },
  );
  assert.equal(settled, 'resolved', '异步入口绝不 reject');
  assert.equal(rejected.generated, false);
  assert.equal(rejected.reason, 'GENERATOR_THREW');
  assert.match(rejected.error, /LLM timeout/);
  assert.deepEqual(rejected.candidates, []);
  assert.ok(rejected.context, '抛错也回带（已脱敏的）上下文，便于排查');

  const gen = (fn, over = {}) => AiItemGenerator.generateAiItemCandidatesAsync({
    context: { bookId: 'b1' }, llm: true, mask: maskSensitive, generator: fn, ...over,
  });
  assert.equal((await gen(async () => ({ items: [cand()] }))).reason, 'GENERATOR_BAD_RESULT');
  assert.equal((await gen(async () => 'nope')).reason, 'GENERATOR_BAD_RESULT');
  assert.equal((await gen(async () => [])).reason, 'EMPTY_CANDIDATES');

  // 前置判定：llm 没显式 true / 没注入生成器 / 没 mask —— 一个都不能被绕过
  let called = 0;
  const noLlm = await AiItemGenerator.generateAiItemCandidatesAsync({
    context: { bookId: 'b1' }, mask: maskSensitive,
    generator: async () => { called += 1; return [cand()]; },
  });
  assert.equal(noLlm.reason, 'LLM_DISABLED');
  const noGen = await AiItemGenerator.generateAiItemCandidatesAsync({
    context: { bookId: 'b1' }, llm: true, mask: maskSensitive,
  });
  assert.equal(noGen.reason, 'NO_GENERATOR');
  const noMask = await gen(async () => { called += 1; return [cand()]; }, { mask: undefined });
  assert.equal(noMask.reason, 'MASK_UNAVAILABLE');
  assert.equal(called, 0, '前置判定没过 → 生成器一次都不能被调');

  // 同步生成器（直接返回数组）→ 与同步入口逐字段一致
  const syncGen = () => [cand()];
  assert.deepEqual(
    await AiItemGenerator.generateAiItemCandidatesAsync({
      context: { bookId: 'b1' }, llm: true, mask: maskSensitive, generator: syncGen,
    }),
    AiItemGenerator.generateAiItemCandidates({
      context: { bookId: 'b1' }, llm: true, mask: maskSensitive, generator: syncGen,
    }),
  );
  // 同步抛错同语义
  const boom = () => { throw new Error('炸'); };
  assert.deepEqual(
    await AiItemGenerator.generateAiItemCandidatesAsync({
      context: { bookId: 'b1' }, llm: true, mask: maskSensitive, generator: boom,
    }),
    AiItemGenerator.generateAiItemCandidates({
      context: { bookId: 'b1' }, llm: true, mask: maskSensitive, generator: boom,
    }),
  );
});

test('B3 · 同步入口零回归：generateAiItemCandidates 收到 Promise 仍如实 GENERATOR_ASYNC_UNSUPPORTED', async () => {
  const r = AiItemGenerator.generateAiItemCandidates({
    context: { bookId: 'b1' }, llm: true, mask: maskSensitive,
    generator: () => Promise.resolve([cand()]),
  });
  assert.equal(r.generated, false);
  assert.equal(r.reason, 'GENERATOR_ASYNC_UNSUPPORTED');
  assert.deepEqual(r.candidates, []);
  const r2 = AiItemGenerator.generateAiItemCandidates({
    context: { bookId: 'b1' }, llm: true, mask: maskSensitive,
    generator: () => Promise.reject(new Error('timeout')),
  });
  assert.equal(r2.reason, 'GENERATOR_ASYNC_UNSUPPORTED');
  await tick();
});

/* ==========================================================================
 * B4 · 端点（T4）：受控异步通道（显式声明才开，默认关）
 * ========================================================================== */
test('B4 · setTakeoffRunner(fn,{async:true}) 的声明/替换/清空语义（默认关，可回滚）', () => {
  const engine = makeEngine();
  assert.equal(engine.isTakeoffRunnerAsync(), false, '默认不声明异步 → 同步契约（默认关）');

  const fn = async () => ({ ok: true });
  // 显式声明 async → 返回值多带 async:true（不声明时仍只有 ok/reason 两个键）
  assert.deepEqual(engine.setTakeoffRunner(fn, { async: true }), { ok: true, reason: 'OK', async: true });
  assert.equal(engine.isTakeoffRunnerAsync(), true);
  assert.equal(engine.getTakeoffRunner(), fn);

  // 不传 opts 的再次注入 = 声明回落到同步契约
  assert.deepEqual(engine.setTakeoffRunner(fn), { ok: true, reason: 'OK' });
  assert.equal(engine.isTakeoffRunnerAsync(), false);

  // 再声明后清空 → 标志一起收回
  engine.setTakeoffRunner(fn, { async: true });
  assert.deepEqual(engine.setTakeoffRunner(null), { ok: true, reason: 'CLEARED' });
  assert.equal(engine.isTakeoffRunnerAsync(), false);
  assert.equal(engine.getTakeoffRunner(), null);

  // 非法注入不得覆盖既有 runner / 也不得改异步声明
  engine.setTakeoffRunner(fn, { async: true });
  assert.deepEqual(engine.setTakeoffRunner('not-a-function', { async: true }), { ok: false, reason: 'INVALID_RUNNER' });
  assert.equal(engine.isTakeoffRunnerAsync(), true, '非法注入不动异步声明');
  assert.equal(engine.getTakeoffRunner(), fn);

  // 非 true 的「类真值」不算声明（只有 === true 才算）
  engine.setTakeoffRunner(null);
  engine.setTakeoffRunner(fn, { async: 1 });
  assert.equal(engine.isTakeoffRunnerAsync(), false, 'async:1 不算显式声明');
});

test('B4 · 声明异步后端点 await 异步 runner：executed:true / OK / result 到手（不再是 RUNNER_ASYNC_UNSUPPORTED）', async () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const seen = [];
  engine.setTakeoffRunner(async (req) => {
    seen.push(req);
    await tick();
    return { ok: true, output: { items: [{ itemId: 'bi-x-material-01', measuredQty: 12.5 }] } };
  }, { async: true });

  const pending = POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT, execute: true }, admin.token);
  assert.equal(typeof pending.then, 'function', '异步通道下端点交回 Promise（由 engine.request 兜住 await）');
  const r = await pending;
  assert.equal(r.status, 200);
  assert.equal(r.body.data.execution.executed, true, '真实异步执行器真的被执行并拿到结果');
  assert.equal(r.body.data.execution.reason, 'OK');
  assert.equal(r.body.data.execution.ok, true);
  assert.equal(r.body.data.execution.result.output.items[0].measuredQty, 12.5);
  assert.equal(r.body.data.routed.skillId, 'drawing-takeoff-budget');
  assert.equal('backfill' in r.body.data, false, '未请求回填 → 响应不多带 backfill');
  assert.equal(seen.length, 1, '异步 runner 只被调 1 次（不存在「先同步探一次再异步跑一次」）');
  assert.deepEqual(Object.keys(seen[0]).sort(), ['command', 'params', 'skillId']);

  // 声明了 async 但 runner 其实是同步的：结果语义不变（同一份收束）
  engine.setTakeoffRunner(() => ({ ok: true, output: { items: [] } }), { async: true });
  const r2 = await POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT, execute: true }, admin.token);
  assert.equal(r2.status, 200);
  assert.equal(r2.body.data.execution.executed, true);
  assert.equal(r2.body.data.execution.reason, 'OK');
});

test('B4 · 异步 runner + 回填：走同一份收束（只写 measuredQty + 审计 BUDGET_ITEM_BACKFILLED）', async () => {
  const engine = makeEngine();
  const { book, aib, items } = splitBook(engine);
  const target = items[0];
  const othersBefore = itemsOfBook(engine, book.id).filter((s) => JSON.parse(s).id !== target.id);
  const agentCallsBefore = JSON.stringify(engine.d.agentCalls || []);

  engine.setTakeoffRunner(async () => {
    await tick();
    return { ok: true, output: { items: [{ itemId: target.id, measuredQty: 12.5 }] } };
  }, { async: true });

  const r = await POST(engine, ROUTE_PATH, {
    text: BUDGET_TASK_TEXT, execute: true, backfill: true, bookId: book.id,
  }, aib.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.execution.executed, true);
  assert.equal(r.body.data.backfill.requested, true);
  assert.equal(r.body.data.backfill.applied, true, '异步通道下回填照常生效');
  assert.equal(r.body.data.backfill.reason, 'OK');
  assert.deepEqual(r.body.data.backfill.updated, [{ itemId: target.id, measuredQty: 12.5, beforeMeasuredQty: null }]);

  const after = engine.d.budgetItems.find((x) => x.id === target.id);
  assert.equal(after.measuredQty, 12.5);
  for (const k of ['quantity', 'unitPrice', 'amount', 'name', 'spec', 'unit', 'createdAt']) {
    assert.equal(JSON.stringify(after[k]), JSON.stringify(target[k]), `${k} 必须原样保留（不自动改金额）`);
  }
  const othersAfter = itemsOfBook(engine, book.id).filter((s) => JSON.parse(s).id !== target.id);
  assert.deepEqual(othersAfter, othersBefore, '只动目标条目');

  assert.equal(auditOf(engine, 'BUDGET_ITEM_BACKFILLED').length, 1, '异步通道下审计照写');
  assert.equal(JSON.stringify(engine.d.agentCalls || []), agentCallsBefore, '回填不写 agentCalls');
});

test('B4 · 异步 runner rejected → 200 + RUNNER_THREW + 不改库不写审计（不外抛、不 500）', async () => {
  const engine = makeEngine();
  const { book, aib } = splitBook(engine);
  const beforeItems = itemsOfBook(engine, book.id);
  const beforeAudit = JSON.stringify(engine.d.audit || []);

  engine.setTakeoffRunner(async () => {
    await tick();
    throw new Error('执行器超时');
  }, { async: true });

  const r = await POST(engine, ROUTE_PATH, {
    text: BUDGET_TASK_TEXT, execute: true, backfill: true, bookId: book.id,
  }, aib.token);
  assert.equal(r.status, 200, '执行器失败是业务结果，不是 500');
  assert.equal(r.body.data.execution.executed, false);
  assert.equal(r.body.data.execution.reason, 'RUNNER_THREW');
  assert.match(r.body.data.execution.error, /执行器超时/);
  assert.equal(r.body.data.backfill.applied, false);
  assert.equal(r.body.data.backfill.reason, 'NOT_EXECUTED');
  assert.deepEqual(itemsOfBook(engine, book.id), beforeItems, '条目逐字节不变');
  assert.equal(JSON.stringify(engine.d.audit || []), beforeAudit, '不写审计');
});

test('B4 · 未声明异步（默认）→ 端点仍同步契约：Promise runner 如实 RUNNER_ASYNC_UNSUPPORTED，返回值是普通对象', async () => {
  const engine = makeEngine();
  const { book, aib } = splitBook(engine);
  const beforeItems = itemsOfBook(engine, book.id);
  engine.setTakeoffRunner(async () => ({ ok: true, output: { items: [{ itemId: book.id, measuredQty: 1 }] } }));

  const r = POST(engine, ROUTE_PATH, {
    text: BUDGET_TASK_TEXT, execute: true, backfill: true, bookId: book.id,
  }, aib.token);
  assert.equal(typeof r.then, 'undefined', '未声明异步 → 端点仍是同步调用（返回值不是 Promise）');
  assert.equal(r.status, 200);
  assert.equal(r.body.data.execution.executed, false);
  assert.equal(r.body.data.execution.reason, 'RUNNER_ASYNC_UNSUPPORTED', '既有契约零回归');
  assert.equal(r.body.data.backfill.applied, false);
  assert.deepEqual(itemsOfBook(engine, book.id), beforeItems);
  await tick(); // 空处理器吞掉 rejection/落定，不产生 unhandledRejection
});

/* ==========================================================================
 * B5 · 端点（T5）：受控异步通道
 * ========================================================================== */
test('B5 · setAiItemGenerator(fn,{async:true}) 的声明/替换/清空语义（默认关，可回滚）', () => {
  const engine = makeEngine();
  assert.equal(engine.isAiItemGeneratorAsync(), false);

  const fn = async () => [cand()];
  assert.deepEqual(engine.setAiItemGenerator(fn, { async: true }), { ok: true, reason: 'OK', async: true });
  assert.equal(engine.isAiItemGeneratorAsync(), true);
  assert.deepEqual(engine.setAiItemGenerator(fn), { ok: true, reason: 'OK' });
  assert.equal(engine.isAiItemGeneratorAsync(), false, '不传 opts 的再次注入 = 回落同步契约');

  engine.setAiItemGenerator(fn, { async: true });
  assert.deepEqual(engine.setAiItemGenerator(null), { ok: true, reason: 'CLEARED' });
  assert.equal(engine.isAiItemGeneratorAsync(), false, '清空注入 = 同时收回异步声明');
  assert.equal(engine.getAiItemGenerator(), null);

  engine.setAiItemGenerator(fn, { async: true });
  assert.deepEqual(engine.setAiItemGenerator('x', { async: true }), { ok: false, reason: 'INVALID_GENERATOR' });
  assert.equal(engine.isAiItemGeneratorAsync(), true, '非法注入不动异步声明');
  assert.equal(engine.getAiItemGenerator(), fn);
});

test('B5 · 声明异步后端点 await 异步生成器：候选落库（source:ai + amount 重算）+ 审计 mode:llm + 脱敏照旧', async () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const bk = engine.d.budgetBooks.find((b) => b.id === book.id);
  bk.remark = '联系人电话 13800138000，身份证 440301199001011234';
  const callsBefore = JSON.stringify(engine.d.agentCalls || []);
  const auditsBefore = auditOf(engine, 'BUDGET_ITEM_GENERATED').length;

  const seen = [];
  engine.setAiItemGenerator(async (ctx) => {
    seen.push(ctx);
    await tick();
    return [
      { listKey: 'material', name: '异步生成·瓷砖', spec: '800x800', unit: 'm2', quantity: 42.5, unitPrice: 68.5, remark: 'LLM' },
      { listKey: 'material', name: '异步生成·瓷砖胶', spec: '20kg/袋', unit: '袋', quantity: 10, unitPrice: 35 },
    ];
  }, { async: true });

  const pending = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  assert.equal(typeof pending.then, 'function', '异步通道下端点交回 Promise');
  const r = await pending;
  assert.equal(r.status, 200);
  assert.equal(r.body.data.generated, true, '异步生成器真的被消费');
  assert.equal(r.body.data.reason, 'OK');
  assert.equal(r.body.data.mode, 'llm');
  assert.equal(r.body.data.created, 2);
  assert.equal(r.body.data.source, 'ai');
  assert.equal(r.body.data.items.length, 2);
  assert.equal(seen.length, 1, '异步生成器只被调 1 次');

  // 脱敏照旧：原始敏感值不得进生成器入参、也不得回吐在响应里
  const sent = JSON.stringify(seen[0]);
  for (const secret of ['13800138000', '440301199001011234']) {
    assert.equal(sent.includes(secret), false, `原始敏感值 ${secret} 不得出现在送生成器的入参里`);
    assert.equal(JSON.stringify(r.body.data).includes(secret), false, `原始敏感值 ${secret} 不得回吐在响应里`);
  }
  // P2-5 / R4 收窄：remark 已从 rawContext 移除 → 原始值不再进入入参（无「脱敏后手机号」可断言）；
  //   改为断言禁止字段不在入参，脱敏链本身由 A3 单测（maskAiItemContext）覆盖。
  assert.equal(sent.includes('138****8000'), false, 'remark 已移除：脱敏手机号也不应留在入参');

  const saved = (engine.d.budgetItems || []).filter((x) => String(x.bookId) === String(book.id));
  assert.equal(saved.length, 2);
  for (const row of saved) {
    assert.equal(row.source, 'ai');
    assert.equal(row.amount, Math.round(row.quantity * row.unitPrice + 1e-9), 'amount 由 makeItem 重算（K6）');
  }
  const audits = auditOf(engine, 'BUDGET_ITEM_GENERATED');
  assert.equal(audits.length, auditsBefore + 1);
  const detail = JSON.parse(audits[audits.length - 1].detail);
  assert.equal(detail.mode, 'llm');
  assert.equal(detail.created, 2);
  assert.equal(JSON.stringify(engine.d.agentCalls || []), callsBefore, '条目生成不写 agentCalls');

  // K8 去重照旧：再跑一次同样候选 → 全部被拦、不重复落库
  const r2 = await POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  assert.equal(r2.body.data.created, 0, '同名同 spec 候选不重复落库');
  assert.ok(r2.body.data.rejected.some((x) => x.reason === 'ITEM_DUPLICATE'));
  assert.equal((engine.d.budgetItems || []).length, saved.length);
});

test('B5 · 异步生成器 rejected → GENERATOR_THREW + created:0 + 不改库不写审计', async () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const beforeItems = JSON.stringify(engine.d.budgetItems || []);
  const beforeAudit = JSON.stringify(engine.d.audit || []);

  engine.setAiItemGenerator(async () => {
    await tick();
    throw new Error('LLM timeout');
  }, { async: true });

  const r = await POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  assert.equal(r.status, 200, 'LLM 超时是业务结果，不是 500');
  assert.equal(r.body.data.generated, false);
  assert.equal(r.body.data.reason, 'GENERATOR_THREW');
  assert.equal(r.body.data.created, 0);
  assert.deepEqual(r.body.data.items, []);
  assert.deepEqual(r.body.data.rejected, []);
  assert.match(r.body.data.note, /GENERATOR_THREW/);
  assert.equal(JSON.stringify(engine.d.budgetItems || []), beforeItems, '不改库');
  assert.equal(JSON.stringify(engine.d.audit || []), beforeAudit, '不写审计');
});

test('B5 · 未声明异步（默认）→ 端点仍同步契约：Promise 生成器如实 GENERATOR_ASYNC_UNSUPPORTED，返回值是普通对象', async () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const beforeItems = JSON.stringify(engine.d.budgetItems || []);
  engine.setAiItemGenerator(async () => [cand()]);

  const r = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  assert.equal(typeof r.then, 'undefined', '未声明异步 → 端点仍是同步调用');
  assert.equal(r.status, 200);
  assert.equal(r.body.data.generated, false);
  assert.equal(r.body.data.reason, 'GENERATOR_ASYNC_UNSUPPORTED', '既有契约零回归');
  assert.equal(r.body.data.created, 0);
  assert.equal(JSON.stringify(engine.d.budgetItems || []), beforeItems);
  await tick();
});

/* ==========================================================================
 * B6 · engine.request：只有声明异步的那两个端点返回 Promise；幂等录制同样生效
 * ========================================================================== */
test('B6 · 异步声明不影响其它端点：非那两个端点仍同步返回普通对象', async () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  engine.setTakeoffRunner(async () => ({ ok: true, output: { items: [] } }), { async: true });
  engine.setAiItemGenerator(async () => [cand()], { async: true });

  const h = GET(engine, '/api/health', admin.token);
  assert.equal(typeof h.then, 'undefined', '/api/health 仍同步返回（声明异步只影响那两个端点）');
  assert.equal(h.status, 200);
  assert.equal(h.body.data.status, 'UP');

  // 默认分支（不带 execute:true / 不带 llm:true）也仍是同步普通对象
  const routeDefault = POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT }, admin.token);
  assert.equal(typeof routeDefault.then, 'undefined');
  assert.deepEqual(Object.keys(routeDefault.body.data), ['routed']);
  const h2 = GET(engine, '/api/health', admin.token);
  assert.equal(typeof h2.then, 'undefined');
  assert.equal(h2.status, 200);

  // 声明异步但未注入 runner（清空后）→ execute:true 走异步入口但前置 NO_RUNNER，仍如实回报
  engine.setTakeoffRunner(null);
  const r = await POST(engine, ROUTE_PATH, { text: BUDGET_TASK_TEXT, execute: true }, admin.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.execution.reason, 'NO_RUNNER');
});

test('B6 · 异步通道 + Idempotency-Key：成功结果照旧录进幂等表，重放命中并标 idempotencyReplay', async () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  let called = 0;
  engine.setAiItemGenerator(async () => {
    called += 1;
    await tick();
    return [cand({ name: '幂等候选' })];
  }, { async: true });

  const headers = { 'Idempotency-Key': 'idem-async-1' };
  const r1 = await POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token, headers);
  assert.equal(r1.status, 200);
  assert.equal(r1.body.data.created, 1);
  assert.equal(called, 1);
  const countAfterFirst = (engine.d.budgetItems || []).length;

  // 同 key 重放：不调生成器、不重复落库，响应标 idempotencyReplay
  const r2 = await POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token, headers);
  assert.equal(r2.status, 200);
  assert.equal(r2.body.idempotencyReplay, true, '异步通道下的结果同样录进幂等表（finishRequestResult 共用一份）');
  assert.equal(called, 1, '重放不重跑生成器');
  assert.equal((engine.d.budgetItems || []).length, countAfterFirst, '重放不重复落库');
});

/* ==========================================================================
 * B7 · 进程护栏：rejected Promise 经异步通道走完端点，不得打掉进程
 * ========================================================================== */
test('B7 · 子进程：异步 runner / 异步生成器都 reject → 两个端点都 200，进程 exit 0（无 unhandledRejection）', () => {
  const u = (rel) => JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href);
  const childSrc = [
    `import fs from 'node:fs';`,
    `import os from 'node:os';`,
    `import path from 'node:path';`,
    `import { JsonStore } from ${u('shared/store.js')};`,
    `import { OpsEngine } from ${u('shared/engine.js')};`,
    `import { maskSensitive } from ${u('shared/auth.js')};`,
    `import * as AiItemGenerator from ${u('shared/ai_item_generator.js')};`,
    `import * as TakeoffAdapter from ${u('shared/takeoff_adapter.js')};`,
    `import { mint } from ${u('tests/helpers_v2.mjs')};`,
    `const EXP = '2099-01-01T00:00:00.000Z';`,
    `const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_async_rej_'));`,
    `const engine = new OpsEngine({ store: new JsonStore(dir) });`,
    `const own = mint(engine, 'own001', { expiresAt: EXP });`,
    `const aib = mint(engine, 'aib001', { expiresAt: EXP });`,
    `const des = mint(engine, 'des001', { expiresAt: EXP });`,
    `const pma = mint(engine, 'pma001', { expiresAt: EXP });`,
    `const req = (method, p, body, tok) => engine.request({ method, path: p, body: body || {}, headers: { authorization: 'Bearer ' + tok } });`,
    `req('POST', '/api/v2/budget/window/PG-001/tier', { tierKey: 'standard', area: 128 }, own.token);`,
    `req('POST', '/api/v2/budget/window/PG-001/estimate', {}, aib.token);`,
    `const book = req('POST', '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128 }, aib.token).body.data.book;`,
    `req('POST', '/api/v2/budget/books/' + book.id + '/approve', { step: 'design' }, des.token);`,
    `req('POST', '/api/v2/budget/books/' + book.id + '/approve', { step: 'manager' }, pma.token);`,
    `req('POST', '/api/v2/budget/books/' + book.id + '/approve', { step: 'owner' }, own.token);`,
    `engine.setAiItemGenerator(() => Promise.reject(new Error('LLM timeout')), { async: true });`,
    `const g = await req('POST', '/api/v2/budget/books/' + book.id + '/items/generate', { llm: true, listKey: 'material' }, aib.token);`,
    `engine.setTakeoffRunner(() => Promise.reject(new Error('runner timeout')), { async: true });`,
    `const t = await req('POST', '/api/v2/ai/skills/route', { text: '这个图纸要算一下工程量', execute: true }, aib.token);`,
    `const gDirect = await AiItemGenerator.generateAiItemCandidatesAsync({ context: { bookId: 'b1' }, llm: true, mask: maskSensitive, generator: () => Promise.reject(new Error('LLM timeout')) });`,
    `const tDirect = await TakeoffAdapter.executeTakeoffAsync({ routed: { skillId: 's', command: 'c', params: {} }, execute: true, runner: () => Promise.reject(new Error('runner timeout')) });`,
    `console.log(JSON.stringify({ gStatus: g.status, gReason: g.body.data.reason, gCreated: g.body.data.created, tStatus: t.status, tReason: t.body.data.execution.reason, tExecuted: t.body.data.execution.executed, gDirect: gDirect.reason, tDirect: tDirect.reason }));`,
    `await new Promise((res) => setTimeout(res, 60));`,
  ].join('\n');

  const r = spawnSync(process.execPath, ['--input-type=module', '-e', childSrc], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000,
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  assert.equal(r.status, 0, `rejected Promise 不得打掉进程（期望 exit 0，实际 ${r.status}）\n${out.slice(0, 800)}`);
  const line = (r.stdout || '').trim().split('\n').pop();
  const payload = JSON.parse(line);
  assert.equal(payload.gStatus, 200);
  assert.equal(payload.gReason, 'GENERATOR_THREW');
  assert.equal(payload.gCreated, 0);
  assert.equal(payload.tStatus, 200);
  assert.equal(payload.tReason, 'RUNNER_THREW');
  assert.equal(payload.tExecuted, false);
  assert.equal(payload.gDirect, 'GENERATOR_THREW');
  assert.equal(payload.tDirect, 'RUNNER_THREW');
});

/* ==========================================================================
 * B8 · HTTP 层：server 入口对 Promise 结果 await
 * ========================================================================== */
test('B8 · 真实 HTTP：声明异步后，serve 层 await 到最终结果（成功 200 带 execution；rejected → 200 RUNNER_THREW）', async () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const server = createAppServer(engine);
  SERVERS.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const post = async (p, body) => {
    const res = await fetch(base + p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: `Bearer ${admin.token}` },
      body: JSON.stringify(body || {}),
    });
    return { status: res.status, body: await res.json() };
  };

  // ① 成功：异步 runner（真延迟）→ HTTP 响应里直接是 execution.executed:true（server 侧 await 到位）
  engine.setTakeoffRunner(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { ok: true, output: { items: [] } };
  }, { async: true });
  const okRes = await post(ROUTE_PATH, { text: BUDGET_TASK_TEXT, execute: true });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body.ok, true, '响应体是完整 JSON（不是空响应 / 半截响应）');
  assert.equal(okRes.body.data.execution.executed, true, 'server 入口 await 到了异步 runner 的最终结果');
  assert.equal(okRes.body.data.execution.reason, 'OK');
  assert.equal(okRes.body.data.routed.skillId, 'drawing-takeoff-budget');

  // ② rejected：HTTP 仍是 200 + RUNNER_THREW（连接不断、进程不崩）
  engine.setTakeoffRunner(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); throw new Error('boom'); }, { async: true });
  const badRes = await post(ROUTE_PATH, { text: BUDGET_TASK_TEXT, execute: true });
  assert.equal(badRes.status, 200);
  assert.equal(badRes.body.data.execution.executed, false);
  assert.equal(badRes.body.data.execution.reason, 'RUNNER_THREW');

  // ③ 默认路径（不带 execute:true）仍同步、响应仍只有 routed 一个键
  const defRes = await post(ROUTE_PATH, { text: BUDGET_TASK_TEXT });
  assert.equal(defRes.status, 200);
  assert.deepEqual(Object.keys(defRes.body.data), ['routed']);

  // ④ 同步 runner（未声明 async）走 HTTP 也照旧
  engine.setTakeoffRunner(() => ({ ok: true, output: { items: [] } }));
  const syncRes = await post(ROUTE_PATH, { text: BUDGET_TASK_TEXT, execute: true });
  assert.equal(syncRes.status, 200);
  assert.equal(syncRes.body.data.execution.executed, true);
});
