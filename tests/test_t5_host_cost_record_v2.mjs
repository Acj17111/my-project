/**
 * tests/test_t5_host_cost_record_v2.mjs · T5 Q4 落点 B（计量落盘 / 审计位置）
 *
 * 依据 docs/Q4Q6实现方案_20270102_v1.md §二（用户 2027-01-02 拍板：Q4 按 B，Q6 先不做）。
 *
 * 落点 B：引擎集合 `d.aiCostRecords`（随 flush 进 store.json/云端；跨重启可查）。
 * 写库在宿主（server/index.js 的 onCall）；shared/ 只加纯函数 buildAiCostRecord（只读合规）。
 *
 * 覆盖：
 *   1  buildAiCostRecord（纯函数）：字段齐、cny 6 位小数、无任何 key/secret/完整 URL；
 *   2  引擎集合注册：aiCostRecords 已进 V2_COLLECTION_KEYS / LAZY_V2_COLLECTIONS →
 *      new engine 时键存在且为空数组；newV2Id('aicost') 自动发号 aicost-001；
 *   3  applyHunyuanInjectionFromEnv：注入后调用一次 → d.aiCostRecords +1，
 *      字段齐（tokens/cny/model/endpointHost/bookId/monthKey），无 apiKey/secret；
 *   4  落盘 + flush：d.aiCostRecords 行写进 store.json，重开引擎后仍在（跨重启）；
 *   5  超限不落：本次调用超单次上限 → 抛 T5_LIMIT_PER_CALL 且 d.aiCostRecords 不增；
 *   6  onCall 落盘失败不影响调用：engine.d 被破坏（无 push）时调用仍成功（best-effort）；
 *   7  跨重启计数器：收编 liftV2Counters —— 重启后 newV2Id('aicost') 不重发既有 aicost-NNN；
 *   8  静态：host 模块仍不读 process.env / 不 import 网络/文件模块（只读铁律）。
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
import * as Server from '../server/index.js';
import { mint } from './helpers_v2.mjs';

const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';
const HOST_PATH = fileURLToPath(new URL('../shared/ai_item_generator_host.js', import.meta.url));
const HOST_CODE = fs.readFileSync(HOST_PATH, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const ENGINE_SRC = fs.readFileSync(fileURLToPath(new URL('../shared/engine.js', import.meta.url)), 'utf8');
const STORE_SRC = fs.readFileSync(fileURLToPath(new URL('../shared/store.js', import.meta.url)), 'utf8');

const TMP = [];
function makeDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_host_cost_'));
  TMP.push(dir);
  return dir;
}
function makeEngine(dir) {
  return new OpsEngine({ store: new JsonStore(dir || makeDir()) });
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
const cand = (over = {}) => ({ listKey: 'material', name: '成本记录候选', spec: 'S-01', unit: 'm2', quantity: 10, unitPrice: 25, ...over });

function mockFetch({ content = JSON.stringify([cand()]), usage = { prompt_tokens: 142, completion_tokens: 1652 }, status = 200 } = {}) {
  const fn = async () => ({
    ok: status >= 200 && status < 300,
    status,
    async json() { return { choices: [{ message: { role: 'assistant', content } }], usage }; },
    async text() { return JSON.stringify({ choices: [{ message: { role: 'assistant', content } }], usage }); },
  });
  return fn;
}

const ENV = {
  HUNYUAN_ENDPOINT: 'https://tokenhub.tencentmaas.com/v1/chat/completions',
  HUNYUAN_API_KEY: 'sk-test-0123456789abcdef',
  HUNYUAN_MODEL: 'hy4-flash',
};

test('1 · buildAiCostRecord 纯函数：字段齐、cny 6 位小数、不含任何密钥/完整 URL', () => {
  const row = Host.buildAiCostRecord({
    id: 'aicost-001',
    at: '2027-01-02T16:03:11.000Z',
    bookId: 'budget_book_x',
    monthKey: '2027-01',
    groupCode: 'PG-001',
    triggeredBy: 'u_aib001',
    model: 'hy4-flash',
    endpointHost: 'tokenhub.tencentmaas.com',
    tokens: { input: 142, output: 1652 },
    cny: 0.0076471234,
  });
  assert.equal(row.id, 'aicost-001');
  assert.equal(row.bookId, 'budget_book_x');
  assert.equal(row.monthKey, '2027-01');
  assert.deepEqual(row.tokens, { input: 142, output: 1652 });
  assert.equal(row.cny, 0.007647, 'cny 保留 6 位小数（round）');
  assert.equal(row.source, 'hunyuan');
  assert.equal(row.unitPrice.inputPerKtokens, 0.0015);
  assert.equal(row.unitPrice.outputPerKtokens, 0.0045);
  assert.equal(row.limit.perCallCny, 0.05);
  assert.equal(row.limit.perBookCny, 0.30);
  assert.equal(row.limit.perMonthCny, 3000);
  // 绝不含密钥/完整 URL
  const s = JSON.stringify(row);
  assert.equal(/sk-[A-Za-z0-9_-]{8,}/.test(s), false, '记录行不得含 key 串');
  assert.equal(/https?:\/\//.test(s), false, '记录行不得含完整 URL（只留 host）');
  assert.equal(s.includes('apiKey'), false);
  assert.equal(s.includes('secret'), false);
});

test('2 · 引擎集合注册：aiCostRecords 在 V2_COLLECTION_KEYS / LAZY_V2_COLLECTIONS；newV2Id 发号 aicost-001', () => {
  assert.match(ENGINE_SRC, /'aiCostRecords'/, 'engine.js 的 V2_COLLECTION_KEYS 必须含 aiCostRecords');
  assert.match(ENGINE_SRC, /\[['"]aicost['"],\s*['"]aiCostRecords['"]/, 'V2_COUNTER_COLLECTIONS 必须注册 aicost');
  assert.match(STORE_SRC, /'aiCostRecords'/, 'store.js 的 LAZY_V2_COLLECTIONS 必须含 aiCostRecords');
  const e = makeEngine();
  assert.equal(Array.isArray(e.d.aiCostRecords), true);
  assert.equal(e.d.aiCostRecords.length, 0);
  const id = e.newV2Id('aicost');
  assert.equal(id, 'aicost-001');
  assert.equal(e.newV2Id('aicost'), 'aicost-002');
});

test('3 · 注入后调一次（端点级 llm:true）→ d.aiCostRecords +1，字段齐、无 key', async () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const r = Server.applyHunyuanInjectionFromEnv(engine, { env: ENV, fetchFn: mockFetch(), logger: { log() {}, error() {} } });
  assert.equal(r.injected, true);
  const log = [];
  const pending = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  const res = typeof pending.then === 'function' ? await pending : pending;
  assert.equal(res.status, 200);
  assert.equal(res.body.data.generated, true);
  assert.equal(res.body.data.created, 1, '候选落库 1 条');
  const rows = engine.d.aiCostRecords;
  assert.equal(rows.length, 1, '落盘 1 条成本记录');
  const row = rows[0];
  assert.equal(row.id, 'aicost-001');
  assert.equal(row.bookId, book.id);
  assert.equal(row.monthKey, new Date().toISOString().slice(0, 7));
  assert.equal(row.model, 'hy4-flash');
  assert.equal(row.endpointHost, 'tokenhub.tencentmaas.com');
  assert.deepEqual(row.tokens, { input: 142, output: 1652 });
  assert.equal(row.cny, 0.007647);
  const s = JSON.stringify(row);
  assert.equal(/sk-[A-Za-z0-9_-]{8,}/.test(s), false, '记录行不得含 key');
  assert.equal(s.includes('apiKey'), false);
});

test('4 · 落盘 + flush：行写进 store.json，重开引擎后仍在（跨重启可查）', async () => {
  const dir = makeDir();
  const engine = makeEngine(dir);
  const { book, aib } = confirmedBook(engine);
  Server.applyHunyuanInjectionFromEnv(engine, { env: ENV, fetchFn: mockFetch(), logger: { log() {}, error() {} } });
  const pending = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  if (typeof pending.then === 'function') await pending;
  assert.equal(engine.d.aiCostRecords.length, 1);
  // 重开（同目录）
  const engine2 = makeEngine(dir);
  const rows = engine2.d.aiCostRecords || [];
  assert.equal(rows.length, 1, '重启后成本记录仍在（随 store.json/flush 落盘）');
  assert.equal(rows[0].bookId, book.id);
  assert.equal(rows[0].cny, 0.007647);
});

test('5 · 超限不落：本次调用超单次上限 → T5_LIMIT_PER_CALL 且 d.aiCostRecords 不增', async () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  // usage 极大 → cny 超 ¥0.05
  Server.applyHunyuanInjectionFromEnv(engine, { env: ENV, fetchFn: mockFetch({ usage: { prompt_tokens: 100000, completion_tokens: 100000 } }), logger: { log() {}, error() {} } });
  const pending = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  const res = typeof pending.then === 'function' ? await pending : pending;
  // 生成器抛 T5_LIMIT_PER_CALL → 引擎转 GENERATOR_THREW，不落库、不写审计
  assert.equal(res.status, 200);
  assert.equal(res.body.data.generated, false);
  assert.equal(res.body.data.created, 0);
  assert.equal(engine.d.aiCostRecords.length, 0, '超限不记账、不落盘');
  const audits = (engine.d.audit || []).filter((a) => a && a.action === 'BUDGET_ITEM_GENERATED');
  assert.equal(audits.length, 0, '超限不写审计');
});

test('6 · onCall 落盘失败不影响调用（best-effort）：d 不可写时调用仍成功', async () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  // 把 aiCostRecords 变成不可 push 的东西 → hostOnCall 里抛错被吞
  engine.d.aiCostRecords = { notAnArray: true };
  const errs = [];
  Server.applyHunyuanInjectionFromEnv(engine, {
    env: ENV, fetchFn: mockFetch(),
    logger: { log() {}, error(e) { errs.push(String(e)); } },
  });
  const pending = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  const res = typeof pending.then === 'function' ? await pending : pending;
  assert.equal(res.status, 200);
  assert.equal(res.body.data.generated, true, '计量落盘失败不能把已成功的 LLM 调用变成失败');
  assert.equal(res.body.data.created, 1);
  // 注意：数组被替换成对象 → hostOnCall 的 `Array.isArray` 兜底会把它重置为 []，这里是「被兜底后仍落 1 条」或「抛错被吞」两种都可接受；
  // 关键是：调用本身成功（status 200 + generated true）。这里断言错误数组不产生未捕获异常。
  assert.equal(Array.isArray(engine.d.aiCostRecords), true, '被 onCall 兜底重置为空数组');
});

test('7 · 跨重启计数器：重启后 newV2Id(aicost) 不重发既有 aicost-NNN', () => {
  const dir = makeDir();
  const e1 = makeEngine(dir);
  e1.d.aiCostRecords.push({ id: e1.newV2Id('aicost'), at: e1.now(), cny: 0.001 });
  e1.d.aiCostRecords.push({ id: e1.newV2Id('aicost'), at: e1.now(), cny: 0.002 });
  e1.flush();
  assert.equal(e1.d.countersV2.aicost, 2);
  // 模拟「countersV2 落后」的重启：把 countersV2.aicost 归零后加载 → liftV2Counters 应抬回 2
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'store.json'), 'utf8'));
  raw.countersV2.aicost = 0;
  fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify(raw, null, 2), 'utf8');
  const e2 = makeEngine(dir);
  assert.equal(e2.d.countersV2.aicost, 2, 'liftV2Counters 必须把 aicost 抬到实际最大序号');
  assert.equal(e2.newV2Id('aicost'), 'aicost-003', '重启后不重发 aicost-001');
});

test('8 · 静态：host 模块仍不读 process.env / 不 import 网络/文件模块（只读铁律）', () => {
  assert.equal(/process\.env/.test(HOST_CODE), false, '不得读 process.env');
  assert.equal(/import\.meta\.env/.test(HOST_CODE), false, '不得读 import.meta.env');
  assert.equal(/node:(fs|http|https|net|child_process)/.test(HOST_CODE), false, '不得 import 网络/文件模块');
  assert.equal(/globalThis\.fetch/.test(HOST_CODE), false, '不得隐式取全局 fetch');
});
