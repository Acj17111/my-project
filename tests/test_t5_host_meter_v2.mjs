/**
 * tests/test_t5_host_meter_v2.mjs · T5 方案 B 骨架：凭据托管 + 费用计量
 *
 * 依据 docs/任务卡_S3_宿主侧混元注入_20270102_v1.md（TC-S3-20270102-01）
 *      + docs/T5_P2-2_确认邮件_README_20261231_v1.md（P2-2/P2-4 口径）。
 *
 * 覆盖：
 *   1  凭据读取：readHunyuanCredentials(env) —— 读调用方传入的 env（不读 process.env）；
 *      有 apiKey 或 secretId+secretKey 即通过；缺 → credentials:null + missing；
 *   2  validateCredentials：{} / null / 数组 → BAD_CREDENTIALS；正常对象 → OK；
 *   3  computeCallCost：输入 1000 / 输出 1000 → ¥0.006（0.0015 + 0.0045）；
 *   4  createCostMeter：单次 ≤¥0.05 / 每份 ≤¥0.30 / 月度 ≤¥3,000 —— 三级上限；
 *      超限 record 返回 ok:false + 对应 reason（不回退、不降级）；
 *   5  createMeteredHunyuanGenerator：无凭据 → T5_NO_CREDENTIALS；无 callFn → T5_NOT_CONFIGURED；
 *      有凭据 + callFn（mock，返回 {candidates, usage}）→ 候选透传 + 记账 + onCall 回调；
 *   6  计量超限：本次 usage 算出的 cny 超单次上限 → 抛 T5_LIMIT_PER_CALL；
 *   7  端点级：把 metered 生成器注入 engine（async:true）→ llm:true 生成成功且计量器记了账；
 *   8  静态：新导出不读 process.env、不 import 网络/文件模块（只读库模块）。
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
import { mint } from './helpers_v2.mjs';

const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';
const HOST_PATH = fileURLToPath(new URL('../shared/ai_item_generator_host.js', import.meta.url));
const HOST_SRC = fs.readFileSync(HOST_PATH, 'utf8');
const HOST_CODE = HOST_SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const TMP = [];
function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_host_meter_'));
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
const cand = (over = {}) => ({ listKey: 'material', name: '计量候选', spec: 'S-01', unit: 'm2', quantity: 10, unitPrice: 25, ...over });

test('1 · readHunyuanCredentials 读 env 对象（不读 process.env）；缺则 null+missing', () => {
  const r0 = Host.readHunyuanCredentials(undefined);
  assert.equal(r0.credentials, null);
  assert.deepEqual(r0.missing, ['env']);

  const r1 = Host.readHunyuanCredentials({});
  assert.equal(r1.credentials, null);
  assert.ok(r1.missing.includes(Host.HUNYUAN_ENV_NAMES.apiKey));

  const r2 = Host.readHunyuanCredentials({
    [Host.HUNYUAN_ENV_NAMES.apiKey]: 'k-1', [Host.HUNYUAN_ENV_NAMES.secretId]: 'id-1',
    [Host.HUNYUAN_ENV_NAMES.secretKey]: 'sk-1', [Host.HUNYUAN_ENV_NAMES.endpoint]: 'https://example.invalid',
  });
  assert.equal(r2.credentials.apiKey, 'k-1');
  assert.equal(r2.credentials.secretId, 'id-1');
  assert.deepEqual(r2.missing, []);

  // 只有 secretId+secretKey（无 apiKey）也算可用（一对凭据）
  const r3 = Host.readHunyuanCredentials({
    [Host.HUNYUAN_ENV_NAMES.secretId]: 'id-1', [Host.HUNYUAN_ENV_NAMES.secretKey]: 'sk-1',
  });
  assert.ok(r3.credentials && r3.credentials.secretId === 'id-1');
  assert.ok(r3.missing.includes(Host.HUNYUAN_ENV_NAMES.apiKey));
});

test('2 · validateCredentials', () => {
  assert.equal(Host.validateCredentials({}).ok, false);
  assert.equal(Host.validateCredentials(null).ok, false);
  assert.equal(Host.validateCredentials([]).ok, false);
  assert.equal(Host.validateCredentials({ apiKey: 'k' }).ok, true);
  assert.equal(Host.validateCredentials({ apiKey: 'k', secretId: 'i', secretKey: 's' }).ok, true);
});

test('3 · computeCallCost：输入 1000 + 输出 1000 → ¥0.006', () => {
  const c = Host.computeCallCost({ input: 1000, output: 1000 });
  assert.equal(c.cny, 0.006);
  assert.deepEqual(c.tokens, { input: 1000, output: 1000 });
  assert.equal(Host.computeCallCost({ input: 0, output: 0 }).cny, 0);
  assert.equal(Host.computeCallCost(null).cny, 0);
});

test('4 · createCostMeter 三级上限：单次 / 每份 / 月度（超限不记账）', () => {
  const m = Host.createCostMeter();
  assert.deepEqual(m.limits, { perCallCny: 0.05, perBookCny: 0.3, perMonthCny: 3000 });
  // 单次：0.06 > 0.05 → 拒
  const r1 = m.record({ bookId: 'b1', monthKey: '2027-01', tokens: { input: 0, output: 0 }, cny: 0.06 });
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, 'T5_LIMIT_PER_CALL');
  // 单次刚好 0.05 → 过
  const r2 = m.record({ bookId: 'b1', monthKey: '2027-01', cny: 0.05 });
  assert.equal(r2.ok, true);
  // 每份：b1 已 0.05，再记 0.05 → 0.10 ≤ 0.30 没问题；连记到超 0.30
  const r3 = m.record({ bookId: 'b1', monthKey: '2027-01', cny: 0.05 });
  assert.equal(r3.ok, true);
  const r4 = m.record({ bookId: 'b1', monthKey: '2027-01', cny: 0.05 });
  assert.equal(r4.ok, true);
  const r5 = m.record({ bookId: 'b1', monthKey: '2027-01', cny: 0.05 });
  assert.equal(r5.ok, true);
  const r6 = m.record({ bookId: 'b1', monthKey: '2027-01', cny: 0.05 });
  assert.equal(r6.ok, true);
  // r2..r7 共 6 次 ×0.05 = 0.30（正好等于上限 → 允许）
  const r7 = m.record({ bookId: 'b1', monthKey: '2027-01', cny: 0.05 });
  assert.equal(r7.ok, true, 'b1 累计到 0.30 正好等于上限，允许');
  // 第 7 次（r8）再记 0.05 → 0.35 > 0.30 → 拒
  const r8 = m.record({ bookId: 'b1', monthKey: '2027-01', cny: 0.05 });
  assert.equal(r8.ok, false, 'b1 累计 0.30 后再记超每份上限');
  assert.equal(r8.reason, 'T5_LIMIT_PER_BOOK');
  const snap = m.snapshot();
  assert.equal(snap.calls, 6);
  assert.equal(snap.totalCny, 0.3);
  // 月度：单独用小上限测
  const m2 = Host.createCostMeter({ limits: { perCallCny: 1, perBookCny: 1000, perMonthCny: 0.10 } });
  assert.equal(m2.record({ bookId: 'b2', monthKey: '2027-01', cny: 0.05 }).ok, true);
  assert.equal(m2.record({ bookId: 'b2', monthKey: '2027-01', cny: 0.05 }).ok, true);
  const rm = m2.record({ bookId: 'b2', monthKey: '2027-01', cny: 0.05 });
  assert.equal(rm.ok, false);
  assert.equal(rm.reason, 'T5_LIMIT_PER_MONTH');
});

test('5 · createMeteredHunyuanGenerator：凭据缺失/未配 callFn/正常调用', async () => {
  const meter = Host.createCostMeter();
  const g0 = Host.createMeteredHunyuanGenerator({ callFn: async () => [] });
  await assert.rejects(() => g0({ bookId: 'b1' }), (e) => e.code === 'T5_NO_CREDENTIALS');

  const g1 = Host.createMeteredHunyuanGenerator({ credentials: { apiKey: 'k' } });
  await assert.rejects(() => g1({ bookId: 'b1' }), (e) => e.code === 'T5_NOT_CONFIGURED');

  const seen = [];
  const g2 = Host.createMeteredHunyuanGenerator({
    credentials: { apiKey: 'k' }, meter, monthKey: '2027-01',
    onCall: (rec) => seen.push(rec),
    callFn: async (payload, meta) => {
      assert.deepEqual(payload.context, { bookId: 'b1' });
      assert.equal(meta.credentials.apiKey, 'k');
      return { candidates: [cand()], usage: { input: 1000, output: 1000 } };
    },
  });
  const out = await g2({ bookId: 'b1' });
  assert.equal(out.length, 1);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].cny, 0.006);
  assert.equal(meter.snapshot().calls, 1);
});

test('6 · 计量超限：本次 usage 算出的金额超单次上限 → 抛 T5_LIMIT_PER_CALL（不记账）', async () => {
  const meter = Host.createCostMeter();
  const g = Host.createMeteredHunyuanGenerator({
    credentials: { apiKey: 'k' }, meter, monthKey: '2027-01',
    callFn: async () => ({ candidates: [cand()], usage: { input: 100000, output: 100000 } }),
  });
  await assert.rejects(() => g({ bookId: 'b1' }), (e) => e.code === 'T5_LIMIT_PER_CALL');
  assert.equal(meter.snapshot().calls, 0, '超限不记账');
  assert.equal(meter.snapshot().totalCny, 0);
});

test('7 · 端点级：把 metered 生成器注入 engine（async:true）→ llm:true 成功且计量记了账', async () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const meter = Host.createCostMeter();
  const gen = Host.createMeteredHunyuanGenerator({
    credentials: { apiKey: 'k' }, meter, monthKey: '2027-01',
    callFn: async () => ({ candidates: [cand({ name: '端点计量候选' })], usage: { input: 2000, output: 2000 } }),
  });
  const inj = engine.setAiItemGenerator(gen, { async: true });
  assert.deepEqual(inj, { ok: true, reason: 'OK', async: true });
  const pending = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  const r = typeof pending.then === 'function' ? await pending : pending;
  assert.equal(r.status, 200);
  assert.equal(r.body.data.generated, true);
  assert.equal(r.body.data.created, 1);
  const snap = meter.snapshot();
  assert.equal(snap.calls, 1);
  assert.equal(snap.totalCny, 0.012, '2000 in + 2000 out = 0.003 + 0.009');
  assert.deepEqual(snap.byBook, [[book.id, 0.012]]);
});

test('8 · 静态：新导出不读 process.env、不 import 网络/文件模块', () => {
  assert.equal(/process\.env/.test(HOST_CODE), false, '不得读 process.env');
  assert.equal(/import\.meta\.env/.test(HOST_CODE), false, '不得读 import.meta.env');
  assert.equal(/node:(fs|http|https|net|child_process)/.test(HOST_CODE), false, '不得 import 网络/文件模块');
});
