/**
 * tests/test_t5_host_fetch_v2.mjs · T5 真实 fetch 适配器 + callFn 真实接线
 *
 * 依据 docs/任务卡_S3_宿主侧混元注入_20270102_v1.md（TC-S3-20270102-01）
 *      + docs/方案B骨架_凭据托管与费用计量_20270102_v1.md（「五、真实接线的下一步」）。
 *
 * 覆盖：
 *   1  extractJsonFromContent：纯 JSON / ```json 代码块 / 前后带解释文字 / 空内容 → BAD_JSON
 *   2  normalizeUsage：prompt/completion 与 input/output 两套字段；缺失 → 0
 *   3  normalizeCandidates：数组 / {candidates:[...]} / 非数组 → BAD_RESULT / 过滤非对象
 *   4  createHunyuanFetchCallFn（mock fetch）：POST 到 endpoint、Bearer apiKey、
 *      body 含 model/stream:false/messages；解析 choices[0].message.content → candidates + usage
 *   5  失败路径：缺 apiKey → BAD_CREDENTIALS；缺 endpoint → NOT_CONFIGURED；
 *      401/500 → HTTP_ERROR；非法 JSON → BAD_JSON；超时（abort）→ TIMEOUT；
 *      fetch 抛错 → ABORTED；fetch 不存在 → NOT_CONFIGURED
 *   6  createMeteredHunyuanGenerator 自动用内置 fetch 适配器（传 fetchFn + endpoint）：
 *      候选透传 + 记账（usage.input/output）+ onCall；不再需要手写 callFn
 *   7  真实接线：createHunyuanGeneratorFromEnv({ env, fetchFn }) —— 从传入 env 读凭据（不读 process.env）
 *   8  端点级：内置 fetch 适配器注入 engine（async:true）→ llm:true 成功、meter 记账、候选来自 mock 响应
 *   9  静态：模块不读 process.env、不 import 网络/文件模块（只读库铁律不变）
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';
import * as Host from '../shared/ai_item_generator_host.js';
import * as Adapter from '../server/hunyuan_fetch_adapter.mjs';
import { mint } from './helpers_v2.mjs';

const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';
const HOST_PATH = fileURLToPath(new URL('../shared/ai_item_generator_host.js', import.meta.url));
const HOST_CODE = fs.readFileSync(HOST_PATH, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const TMP = [];
function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_host_fetch_'));
  TMP.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
}
after(() => { for (const d of TMP) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } } });

const POST = (engine, p, body, token) =>
  engine.request({ method: 'POST', path: p, body: body || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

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
  return { book, own, aib };
}
const cand = (over = {}) => ({ listKey: 'material', name: 'fetch 候选', spec: 'S-01', unit: 'm2', quantity: 10, unitPrice: 25, ...over });

/** 造一个 mock fetch：记录调用、按需返回 */
function mockFetch({ content = JSON.stringify([cand()]), usage = { prompt_tokens: 1000, completion_tokens: 1000 }, status = 200, jsonBody } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const body = jsonBody !== undefined ? jsonBody : {
      choices: [{ message: { role: 'assistant', content } }],
      usage,
    };
    return {
      ok: status >= 200 && status < 300,
      status,
      async json() { return body; },
      async text() { return JSON.stringify(body); },
    };
  };
  fn.calls = calls;
  return fn;
}

const ENV = {
  HUNYUAN_API_KEY: 'test-key',
  HUNYUAN_ENDPOINT: 'https://hunyuan.invalid/v1/chat/completions',
};

test('1 · extractJsonFromContent：纯 JSON / 代码块 / 带解释文字 / 空 → BAD_JSON', () => {
  assert.deepEqual(Adapter.extractJsonFromContent('[{"a":1}]'), [{ a: 1 }]);
  assert.deepEqual(Adapter.extractJsonFromContent('```json\n[{"a":2}]\n```'), [{ a: 2 }]);
  assert.deepEqual(Adapter.extractJsonFromContent('好的，结果如下：\n[{"a":3}]\n以上。'), [{ a: 3 }]);
  assert.throws(() => Adapter.extractJsonFromContent(''), (e) => e.code === 'HUNYUAN_FETCH_BAD_JSON');
  assert.throws(() => Adapter.extractJsonFromContent('not json at all'), (e) => e.code === 'HUNYUAN_FETCH_BAD_JSON');
});

test('2 · normalizeUsage：两套字段都认；缺失 → 0', () => {
  assert.deepEqual(Adapter.normalizeUsage({ prompt_tokens: 10, completion_tokens: 20 }), { input: 10, output: 20 });
  assert.deepEqual(Adapter.normalizeUsage({ input_tokens: 5, output_tokens: 7 }), { input: 5, output: 7 });
  assert.deepEqual(Adapter.normalizeUsage({}), { input: 0, output: 0 });
  assert.deepEqual(Adapter.normalizeUsage(null), { input: 0, output: 0 });
});

test('3 · normalizeCandidates：数组 / {candidates} / 非数组 BAD_RESULT / 过滤非对象', () => {
  assert.equal(Adapter.normalizeCandidates([{}, {}]).length, 2);
  assert.equal(Adapter.normalizeCandidates({ candidates: [{}] }).length, 1);
  assert.throws(() => Adapter.normalizeCandidates('nope'), (e) => e.code === 'HUNYUAN_FETCH_BAD_RESULT');
  assert.equal(Adapter.normalizeCandidates([{}, null, 1, 'x', []]).length, 1);
});

test('4 · createHunyuanFetchCallFn（mock fetch）：POST 到 endpoint、Bearer apiKey、解析 content → candidates+usage', async () => {
  const fetchFn = mockFetch();
  const callFn = Adapter.createHunyuanFetchCallFn({ endpoint: ENV.HUNYUAN_ENDPOINT, fetchFn });
  const res = await callFn({ model: 'hunyuan-turbo', context: { bookId: 'b1' }, credentials: { apiKey: 'k' } }, { credentials: { apiKey: 'k' } });
  assert.equal(fetchFn.calls.length, 1);
  const { url, init } = fetchFn.calls[0];
  assert.equal(url, ENV.HUNYUAN_ENDPOINT);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer k');
  assert.equal(init.headers['Content-Type'], 'application/json');
  const body = JSON.parse(init.body);
  assert.equal(body.model, 'hunyuan-turbo');
  assert.equal(body.stream, false);
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[1].role, 'user');
  assert.deepEqual(JSON.parse(body.messages[1].content), { bookId: 'b1' });
  assert.equal(res.candidates.length, 1);
  assert.equal(res.candidates[0].name, 'fetch 候选');
  assert.deepEqual(res.usage, { input: 1000, output: 1000 });
});

test('5 · 失败路径：缺 key / 缺 endpoint / 401 / 500 / 非法 JSON / 超时 / fetch 抛错', async () => {
  const callFn = Adapter.createHunyuanFetchCallFn({ endpoint: 'https://x.invalid', fetchFn: mockFetch() });
  await assert.rejects(() => callFn({ context: {} }, { credentials: {} }), (e) => e.code === 'HUNYUAN_FETCH_BAD_CREDENTIALS');

  const noEp = Adapter.createHunyuanFetchCallFn({ fetchFn: mockFetch() });
  await assert.rejects(() => noEp({ context: {} }, { credentials: { apiKey: 'k' } }), (e) => e.code === 'HUNYUAN_FETCH_NOT_CONFIGURED');

  const c401 = Adapter.createHunyuanFetchCallFn({ endpoint: 'https://x.invalid', fetchFn: mockFetch({ status: 401 }) });
  await assert.rejects(() => c401({ context: {} }, { credentials: { apiKey: 'k' } }), (e) => e.code === 'HUNYUAN_FETCH_HTTP_ERROR');

  const c500 = Adapter.createHunyuanFetchCallFn({ endpoint: 'https://x.invalid', fetchFn: mockFetch({ status: 500 }) });
  await assert.rejects(() => c500({ context: {} }, { credentials: { apiKey: 'k' } }), (e) => e.code === 'HUNYUAN_FETCH_HTTP_ERROR');

  const cBad = Adapter.createHunyuanFetchCallFn({ endpoint: 'https://x.invalid', fetchFn: mockFetch({ content: 'not-json' }) });
  await assert.rejects(() => cBad({ context: {} }, { credentials: { apiKey: 'k' } }), (e) => e.code === 'HUNYUAN_FETCH_BAD_JSON');

  // 超时：mock fetch 等到 signal abort 才 reject（AbortError）
  const slow = async (url, init) => new Promise((resolve, reject) => {
    const onAbort = () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); };
    if (init.signal) { if (init.signal.aborted) onAbort(); else init.signal.addEventListener('abort', onAbort); }
  });
  const cTo = Adapter.createHunyuanFetchCallFn({ endpoint: 'https://x.invalid', fetchFn: slow, timeoutMs: 20 });
  await assert.rejects(() => cTo({ context: {} }, { credentials: { apiKey: 'k' } }), (e) => e.code === 'HUNYUAN_FETCH_TIMEOUT');

  const boom = async () => { throw new Error('network down'); };
  const cBoom = Adapter.createHunyuanFetchCallFn({ endpoint: 'https://x.invalid', fetchFn: boom });
  await assert.rejects(() => cBoom({ context: {} }, { credentials: { apiKey: 'k' } }), (e) => e.code === 'HUNYUAN_FETCH_ABORTED');

  // fetch 未注入（undefined）→ NOT_CONFIGURED，不碰 globalThis.fetch
  const cNoFetch = Adapter.createHunyuanFetchCallFn({ endpoint: 'https://x.invalid', fetchFn: null });
  await assert.rejects(() => cNoFetch({ context: {} }, { credentials: { apiKey: 'k' } }), (e) => e.code === 'HUNYUAN_FETCH_NOT_CONFIGURED');
});

test('6 · createMeteredHunyuanGenerator + fetch 适配器当 callFn：候选透传 + 按 usage 记账 + onCall', async () => {
  const fetchFn = mockFetch({ usage: { prompt_tokens: 2000, completion_tokens: 2000 } });
  const meter = Host.createCostMeter();
  const seen = [];
  const callFn = Adapter.createHunyuanFetchCallFn({ endpoint: ENV.HUNYUAN_ENDPOINT, fetchFn });
  const gen = Host.createMeteredHunyuanGenerator({
    credentials: { apiKey: 'k' }, meter, monthKey: '2027-01', callFn,
    onCall: (r) => seen.push(r),
  });
  const out = await gen({ bookId: 'b1' });
  assert.equal(out.length, 1);
  assert.equal(out[0].name, 'fetch 候选');
  assert.equal(fetchFn.calls.length, 1);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].tokens, { input: 2000, output: 2000 });
  assert.equal(seen[0].cny, 0.012);
  const snap = meter.snapshot();
  assert.equal(snap.calls, 1);
  assert.equal(snap.totalCny, 0.012);
});

test('7 · createHunyuanGeneratorFromEnv：从传入 env 读凭据并接线（不读 process.env）', async () => {
  const fetchFn = mockFetch();
  const gen = await Adapter.createHunyuanGeneratorFromEnv({ env: ENV, fetchFn, monthKey: '2027-01' });
  const out = await gen({ bookId: 'b1' });
  assert.equal(out.length, 1);
  assert.equal(fetchFn.calls[0].init.headers.Authorization, 'Bearer test-key');
  assert.equal(fetchFn.calls[0].url, ENV.HUNYUAN_ENDPOINT);

  // 空 env → 无凭据 → HUNYUAN_FETCH_BAD_CREDENTIALS（适配器失败，不发起网络请求）
  const emptyFetch = mockFetch();
  const gen0 = await Adapter.createHunyuanGeneratorFromEnv({ env: {}, fetchFn: emptyFetch });
  await assert.rejects(() => gen0({ bookId: 'b1' }), (e) => e.code === 'HUNYUAN_FETCH_BAD_CREDENTIALS');
  assert.equal(emptyFetch.calls.length, 0, '无凭据时不发起任何网络请求');
});

test('8 · 端点级：fetch 适配器 + metered 生成器注入 engine（async:true）→ llm:true 成功、meter 记账', async () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const fetchFn = mockFetch({
    content: JSON.stringify([cand({ name: '端点 fetch 候选' })]),
    usage: { prompt_tokens: 1000, completion_tokens: 1000 },
  });
  const meter = Host.createCostMeter();
  const callFn = Adapter.createHunyuanFetchCallFn({ endpoint: ENV.HUNYUAN_ENDPOINT, fetchFn });
  const gen = Host.createMeteredHunyuanGenerator({
    credentials: { apiKey: 'k' }, meter, monthKey: '2027-01', callFn,
  });
  assert.deepEqual(engine.setAiItemGenerator(gen, { async: true }), { ok: true, reason: 'OK', async: true });
  const pending = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  const r = typeof pending.then === 'function' ? await pending : pending;
  assert.equal(r.status, 200);
  assert.equal(r.body.data.generated, true);
  assert.equal(r.body.data.created, 1);
  const snap = meter.snapshot();
  assert.equal(snap.calls, 1);
  assert.equal(snap.totalCny, 0.006);
  assert.equal(snap.byBook.length, 1);
});

test('9 · P2-4 费用上限已定稿：单次 ¥0.05 / 每份 ¥0.30 / 月度 ¥3,000；单价 ¥0.0015 / ¥0.0045（与任务卡 §3.3 一致）', () => {
  assert.equal(Host.T5_BUDGET_LIMITS_SOURCE, 'P2-4', '口径来源标记');
  assert.deepEqual(Host.T5_BUDGET_LIMITS, { perCallCny: 0.05, perBookCny: 0.3, perMonthCny: 3000 });
  assert.deepEqual(Host.T5_TOKEN_PRICES, { inputPerKtokens: 0.0015, outputPerKtokens: 0.0045 });
  // 计量器默认上限 = P2-4 定稿值（不是测试夹具里的临时值）
  const m = Host.createCostMeter();
  assert.deepEqual(m.limits, Host.T5_BUDGET_LIMITS);
  assert.deepEqual(m.prices, Host.T5_TOKEN_PRICES);
  // 定稿口径下的边界：单次 0.05 过、0.06 拒；每份累计到 0.30 过、再多拒
  assert.equal(m.record({ bookId: 'q1', monthKey: '2027-01', cny: 0.05 }).ok, true);
  assert.equal(m.record({ bookId: 'q1', monthKey: '2027-01', cny: 0.06 }).reason, 'T5_LIMIT_PER_CALL');
  for (let i = 0; i < 5; i++) assert.equal(m.record({ bookId: 'q1', monthKey: '2027-01', cny: 0.05 }).ok, true);
  assert.equal(m.record({ bookId: 'q1', monthKey: '2027-01', cny: 0.05 }).reason, 'T5_LIMIT_PER_BOOK');
});

test('10 · Q3 鉴权定稿：Bearer apiKey；只有 secretId+secretKey → BAD_CREDENTIALS', async () => {
  assert.equal(Adapter.HUNYUAN_AUTH_SCHEME, 'BEARER_API_KEY');
  // 只有 secretId+secretKey（没有 apiKey）→ 适配器 fail-closed（不发起请求）
  const f1 = mockFetch();
  const c1 = Adapter.createHunyuanFetchCallFn({ endpoint: ENV.HUNYUAN_ENDPOINT, fetchFn: f1 });
  await assert.rejects(
    () => c1({ context: {} }, { credentials: { secretId: 'id-1', secretKey: 'sk-1' } }),
    (e) => e.code === 'HUNYUAN_FETCH_BAD_CREDENTIALS');
  assert.equal(f1.calls.length, 0, '无 apiKey 时不发起任何网络请求');
  // apiKey → 走 Bearer（Authorization: Bearer k）
  const f2 = mockFetch();
  const c2 = Adapter.createHunyuanFetchCallFn({ endpoint: ENV.HUNYUAN_ENDPOINT, fetchFn: f2 });
  await c2({ context: {} }, { credentials: { apiKey: 'k' } });
  assert.equal(f2.calls[0].init.headers.Authorization, 'Bearer k');
  // Q1 env 约定：HUNYUAN_ENDPOINT + HUNYUAN_API_KEY（readHunyuanCredentials 读同一组名字）
  assert.deepEqual(Host.HUNYUAN_ENV_NAMES, { apiKey: 'HUNYUAN_API_KEY', secretId: 'HUNYUAN_SECRET_ID', secretKey: 'HUNYUAN_SECRET_KEY', endpoint: 'HUNYUAN_ENDPOINT', model: 'HUNYUAN_MODEL' });
});

test('10b · HUNYUAN_MODEL：model 进请求体（hy4），缺省仍是 hunyuan-turbo', async () => {
  // 带 HUNYUAN_MODEL → 适配器用 cred.model；不带 → 缺省 hunyuan-turbo
  const f1 = mockFetch();
  const c1 = Adapter.createHunyuanFetchCallFn({ endpoint: ENV.HUNYUAN_ENDPOINT, fetchFn: f1 });
  await c1({ context: {} }, { credentials: { apiKey: 'k', model: 'hy4' } });
  assert.equal(JSON.parse(f1.calls[0].init.body).model, 'hy4');

  const f2 = mockFetch();
  const c2 = Adapter.createHunyuanFetchCallFn({ endpoint: ENV.HUNYUAN_ENDPOINT, fetchFn: f2 });
  await c2({ context: {} }, { credentials: { apiKey: 'k' } });
  assert.equal(JSON.parse(f2.calls[0].init.body).model, 'hunyuan-turbo');

  // readHunyuanCredentials 会把 HUNYUAN_MODEL 读出来（可选、缺省不报 missing）
  const r = Host.readHunyuanCredentials({ HUNYUAN_API_KEY: 'k', HUNYUAN_ENDPOINT: 'https://x', HUNYUAN_MODEL: 'hy4' });
  assert.equal(r.credentials.model, 'hy4');
  assert.ok(!r.missing.includes('HUNYUAN_MODEL'), 'model 可选，缺省不应算 missing');
});

test('10c · 只有 secretId+secretKey（无 apiKey）→ 不注入（NO_API_KEY），不再假通过', async () => {
  // 适配器只 pick apiKey：只有 secret 时必抛 BAD_CREDENTIALS —— 所以注入层不能再判成功
  const { applyHunyuanInjectionFromEnv } = await import('../server/index.js');
  const e = makeEngine();
  const r = applyHunyuanInjectionFromEnv(e, {
    env: { HUNYUAN_ENDPOINT: 'https://x.invalid/v1/chat/completions', HUNYUAN_SECRET_ID: 'id', HUNYUAN_SECRET_KEY: 'sk' },
    logger: { log() {} },
  });
  assert.equal(r.injected, false);
  assert.equal(r.reason, 'NO_API_KEY');
  assert.ok(r.missing.includes('HUNYUAN_API_KEY'));
  assert.equal(e.getAiItemGenerator(), null, '不注入 → 生成器槽为空');
});

test('11 · 静态：不读 process.env、不 import 网络/文件模块（只读库铁律）', () => {
  assert.equal(/process\.env/.test(HOST_CODE), false, '不得读 process.env');
  assert.equal(/import\.meta\.env/.test(HOST_CODE), false, '不得读 import.meta.env');
  assert.equal(/node:(fs|http|https|net|child_process)/.test(HOST_CODE), false, '不得 import 网络/文件模块');
  assert.equal(/globalThis\.fetch/.test(HOST_CODE), false, '不得隐式取全局 fetch（只接受注入）');
});

test('12 · server/hunyuan_fetch_adapter.mjs：真实适配器同形状（mock fetch）+ 错误码口径', async () => {
  const mod = await import('../server/hunyuan_fetch_adapter.mjs');
  const fetchFn = mockFetch({ content: '```json\n' + JSON.stringify([cand({ name: '独立适配器候选' })]) + '\n```' });
  const callFn = mod.createHunyuanFetchCallFn({ endpoint: ENV.HUNYUAN_ENDPOINT, fetchFn });
  const res = await callFn({ model: 'hunyuan-turbo', context: { bookId: 'b9' }, credentials: { apiKey: 'k' } }, { credentials: { apiKey: 'k' } });
  assert.equal(res.candidates[0].name, '独立适配器候选');
  assert.deepEqual(res.usage, { input: 1000, output: 1000 });
  assert.equal(fetchFn.calls[0].init.headers.Authorization, 'Bearer k');
  assert.equal(mod.HUNYUAN_FETCH_ERRORS.HTTP_ERROR, 'HUNYUAN_FETCH_HTTP_ERROR');
  assert.equal(typeof mod.default.createHunyuanFetchCallFn, 'function');
});

test('13 · server/index.js：env 齐备 → 注入成功且 isAiItemGeneratorAsync 为 true；缺 env → 不注入', async () => {
  const mod = await import('../server/index.js');
  assert.equal(typeof mod.applyHunyuanInjectionFromEnv, 'function');
  const e1 = makeEngine();
  const r1 = mod.applyHunyuanInjectionFromEnv(e1, { env: ENV, fetchFn: mockFetch() });
  assert.equal(r1.injected, true);
  assert.equal(r1.async, true);
  assert.equal(e1.isAiItemGeneratorAsync(), true);
  assert.ok(e1.getAiItemGenerator());
  // 回滚
  e1.setAiItemGenerator(null);
  assert.equal(e1.getAiItemGenerator(), null);

  const e2 = makeEngine();
  const r2 = mod.applyHunyuanInjectionFromEnv(e2, { env: {}, fetchFn: mockFetch() });
  assert.equal(r2.injected, false);
  assert.equal(e2.getAiItemGenerator(), null);
});
