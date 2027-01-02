/**
 * tests/test_t5_host_generator_v2.mjs · T5 宿主侧受控注入（混元生成器 · 方案 A）
 *
 * 依据 docs/任务卡_S3_宿主侧混元注入_20270102_v1.md（TC-S3-20270102-01）。
 *
 * 覆盖（对照任务卡 §五）：
 *   1  createHunyuanGenerator 无凭据 → 调用抛 HUNYUAN_NO_CREDENTIALS（fail-closed）
 *   2  createHunyuanGenerator 有凭据无 callFn → HUNYUAN_NOT_CONFIGURED
 *   3  createHunyuanGenerator 有凭据 + callFn → 把 maskedContext 原样交给 callFn、透传候选
 *   4  callFn 抛错 / 返回非数组 → 如实失败（由引擎转 GENERATOR_THREW）
 *   5  createMockGenerator：同步数组 / Promise / 空数组 / 非数组
 *   6  端点级：注入 mock（async:true）→ llm:true → 200 / generated:true / created>0 / source:ai
 *   7  端点级：注入后不带 llm:true → 规则式，不调生成器
 *   8  端点级：注入后生成器抛错 → 200 + GENERATOR_THREW，不落库不写审计
 *   9  注入不声明 async → isAiItemGeneratorAsync=false（陷阱可识别）
 *  10  回滚：setAiItemGenerator(null) → 回到 NO_GENERATOR，规则式仍可用
 *  11  静态：新模块不读 env、不 import 网络/文件模块；shared 契约未改（只读）
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';
import * as AiItemGenerator from '../shared/ai_item_generator.js';
import * as Host from '../shared/ai_item_generator_host.js';
import { mint } from './helpers_v2.mjs';

const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';

const HOST_PATH = fileURLToPath(new URL('../shared/ai_item_generator_host.js', import.meta.url));
const HOST_SRC = fs.readFileSync(HOST_PATH, 'utf8');
const HOST_CODE = HOST_SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const TMP_DIRS = [];
function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_host_gen_'));
  TMP_DIRS.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
}
after(() => {
  for (const d of TMP_DIRS) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
});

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
  return { book, own, aib, des, pma };
}

const auditGenerates = (engine) => (engine.d.audit || []).filter((a) => a && a.action === 'BUDGET_ITEM_GENERATED');
const cand = (over = {}) => ({ listKey: 'material', name: '宿主候选', spec: 'S-01', unit: 'm2', quantity: 10, unitPrice: 25, ...over });

/* ==========================================================================
 * 1–4 · 工厂行为
 * ========================================================================== */
test('1 · 无凭据 → 调用抛 HUNYUAN_NO_CREDENTIALS；isHunyuanConfigured=false', async () => {
  assert.equal(Host.isHunyuanConfigured({}), false);
  const gen = Host.createHunyuanGenerator({});
  await assert.rejects(() => gen({ bookId: 'b1' }), (e) => e.code === Host.HUNYUAN_ERRORS.NO_CREDENTIALS);
});

test('2 · 有凭据但无 callFn → HUNYUAN_NOT_CONFIGURED（方案 A 不联网）', async () => {
  assert.equal(Host.isHunyuanConfigured({ credentials: { apiKey: 'x' } }), false);
  const gen = Host.createHunyuanGenerator({ credentials: { apiKey: 'x' } });
  await assert.rejects(() => gen({ bookId: 'b1' }), (e) => e.code === Host.HUNYUAN_ERRORS.NOT_CONFIGURED);
});

test('3 · 有凭据 + callFn → 把 maskedContext 原样交给 callFn，并透传候选', async () => {
  const seen = [];
  const callFn = async (payload, meta) => {
    seen.push({ payload, meta });
    return [cand({ name: '混元候选一' })];
  };
  const gen = Host.createHunyuanGenerator({ credentials: { apiKey: 'k' }, model: 'hunyuan-turbo', callFn });
  const ctx = { bookId: 'b1', title: '图纸', remark: '已脱敏' };
  const out = await gen(ctx);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].payload.context, ctx, '入参原样传给 callFn（脱敏由 adapter 负责）');
  assert.equal(seen[0].payload.model, 'hunyuan-turbo');
  assert.deepEqual(seen[0].meta.credentials, { apiKey: 'k' });
  assert.deepEqual(out, [cand({ name: '混元候选一' })]);
});

test('4 · callFn 抛错 → 抛给引擎；callFn 返回非数组 → HUNYUAN_BAD_RESULT', async () => {
  const genThrow = Host.createHunyuanGenerator({ credentials: { apiKey: 'k' }, callFn: async () => { throw new Error('网络超时'); } });
  await assert.rejects(() => genThrow({}), /网络超时/);
  const genBad = Host.createHunyuanGenerator({ credentials: { apiKey: 'k' }, callFn: async () => ({ items: [] }) });
  await assert.rejects(() => genBad({}), (e) => e.code === Host.HUNYUAN_ERRORS.BAD_RESULT);
});

test('5 · createMockGenerator：同步数组 / Promise / 空数组 / 函数', async () => {
  const a = Host.createMockGenerator([cand({ name: 'm1' })]);
  assert.deepEqual(a({}), [cand({ name: 'm1' })]);
  const p = Host.createMockGenerator(Promise.resolve([cand({ name: 'm2' })]));
  assert.deepEqual(await p({}), [cand({ name: 'm2' })]);
  const e = Host.createMockGenerator([]);
  assert.deepEqual(e({}), []);
  const f = Host.createMockGenerator((ctx) => [cand({ name: 'f:' + ctx.bookId })]);
  assert.deepEqual(f({ bookId: 'b9' }), [cand({ name: 'f:b9' })]);
});

/* ==========================================================================
 * 6–10 · 端点级
 * ========================================================================== */
test('6 · 端点级：注入 mock（async:true）+ llm:true → 200 / generated / created>0 / source:ai', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const gen = Host.createMockGenerator(async () => [cand({ name: '宿主注入候选' })]);
  const inj = engine.setAiItemGenerator(gen, { async: true });
  assert.deepEqual(inj, { ok: true, reason: 'OK', async: true });
  assert.equal(Host.isGeneratorInjected(engine), true);

  const pending = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  assert.equal(typeof pending.then, 'function', 'async 生成器 → 端点返回 Promise（真 await）');
  return pending.then((r) => {
    assert.equal(r.status, 200);
    assert.equal(r.body.data.generated, true);
    assert.equal(r.body.data.reason, 'OK');
    assert.equal(r.body.data.mode, 'llm');
    assert.equal(r.body.data.created, 1);
    assert.equal(r.body.data.source, 'ai');
    const saved = (engine.d.budgetItems || []).filter((x) => String(x.bookId) === String(book.id));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].source, 'ai');
    const audits = auditGenerates(engine);
    assert.equal(audits.length, 1);
    assert.equal(JSON.parse(audits[audits.length - 1].detail).mode, 'llm');
  });
});

test('7 · 端点级：注入后不带 llm:true → 规则式，不调生成器', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  let called = 0;
  engine.setAiItemGenerator(() => { called += 1; return [cand()]; }, { async: true });
  const r = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { listKey: 'material' }, aib.token);
  assert.equal(r.status, 200);
  assert.equal(called, 0, '不带 llm:true 绝不触发注入生成器');
  assert.equal(r.body.data.source, 'ai');
  assert.equal(r.body.data.created, 38, '规则式 standard material 38 条（既有行为不变）');
});

test('8 · 端点级：生成器抛错 → 200 + GENERATOR_THREW，不落库不写审计', async () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const beforeItems = JSON.stringify(engine.d.budgetItems || []);
  const beforeAudit = JSON.stringify(engine.d.audit || []);
  engine.setAiItemGenerator(async () => { throw new Error('混元超时'); }, { async: true });
  const pending = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  const r = typeof pending.then === 'function' ? await pending : pending;
  assert.equal(r.status, 200);
  assert.equal(r.body.data.generated, false);
  assert.equal(r.body.data.reason, 'GENERATOR_THREW');
  assert.equal(r.body.data.created, 0);
  assert.equal(JSON.stringify(engine.d.budgetItems || []), beforeItems);
  assert.equal(JSON.stringify(engine.d.audit || []), beforeAudit);
});

test('9 · 注入 async 函数但忘了声明 {async:true} → isAiItemGeneratorAsync=false（陷阱可识别）', () => {
  const engine = makeEngine();
  const r = engine.setAiItemGenerator(async () => [cand()]);
  assert.equal(r.async, undefined);
  assert.equal(engine.isAiItemGeneratorAsync(), false);
  assert.equal(Host.isGeneratorInjected(engine), false, '未声明 async → 探针 false');
});

test('10 · 回滚：setAiItemGenerator(null) → 回到 NO_GENERATOR，规则式仍可用', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  engine.setAiItemGenerator(async () => [cand()], { async: true });
  assert.equal(Host.isGeneratorInjected(engine), true);
  engine.setAiItemGenerator(null);
  assert.equal(engine.getAiItemGenerator(), null);
  assert.equal(engine.isAiItemGeneratorAsync(), false);
  assert.equal(Host.isGeneratorInjected(engine), false);
  const r = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.reason, 'NO_GENERATOR');
  assert.equal(r.body.data.created, 0);
  const rule = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { listKey: 'material' }, aib.token);
  assert.equal(rule.status, 200);
  assert.equal(rule.body.data.created, 38);
});

/* ==========================================================================
 * 11 · 静态约束（只读模块 / 不读 env / 不改契约）
 * ========================================================================== */
test('11 · 新模块不读 env、不 import 网络/文件模块；shared 契约未变', () => {
  assert.equal(/process\.env/.test(HOST_CODE), false, '不得读环境变量');
  assert.equal(/import\.meta\.env/.test(HOST_CODE), false, '不得读 import.meta.env');
  assert.equal(/node:(fs|http|https|net|child_process)/.test(HOST_CODE), false, '不得 import 网络/文件模块');
  assert.equal(/^\s*export\s+default\s/m.test(HOST_CODE), true, '允许默认导出（聚合）');
  assert.equal(AiItemGenerator.AI_ITEM_GENERATE_DEFAULT, false, '默认关基线不变');
  assert.equal(typeof AiItemGenerator.generateAiItemCandidates, 'function');
  assert.equal(typeof AiItemGenerator.generateAiItemCandidatesAsync, 'function');
});
