/**
 * tests/test_budget_ai_generate_v2.mjs · T5 条目级 AI 生成（受控）实施验收
 *
 * 依据 docs/T5条目级AI生成立项申请_20261222_v1.md（立项编号 TC-T5-20261222-01）
 *   §二 实施清单 1–6 ／ §六 验收标准 A1–A8 ／ §七 P1–P5 审批结论。
 *
 * 覆盖：
 *   A1 默认关闭        AI_ITEM_GENERATE_DEFAULT=false、不提供改默认值的接口；
 *                      llm 非 true（不传 / 1 / 'true' / {} 等）→ LLM_DISABLED，生成器一次都不被调；
 *                      端点不带 llm:true → 与规则式生成 100% 一致（响应/落库/审计不变）
 *   A2 显式开启才走 LLM  llm:true + 注入生成器 → 候选落库（source:'ai'）；
 *                      未注入 / 注入非函数 / 请求体塞生成器 → NO_GENERATOR fail-closed（不落库、不写审计）
 *   A3 前置脱敏        送生成器的上下文：敏感键整键丢弃 + 字符串过 maskSensitive；
 *                      测试断言原始手机号/证件号不出现在入参、mask 缺失 → MASK_UNAVAILABLE fail-closed
 *   A4 规则校验兜底    候选必须过 validateItem + 硬约束（K2–K8，含候选间 K8 去重）才落库；
 *                      不过 → 丢弃并记录原因；source 强制 'ai'；amount 不得自定（K6）
 *   A5 审计口径        落库成功写 audit BUDGET_ITEM_GENERATED（detail 带 mode:'llm'）；**不写 agentCalls**
 *   A6 失败不落库      生成器抛错 / 返回 Promise / 非数组 / 空数组 → 不改库、不写审计、如实回报
 *   A7 既有语义不回归  规则式 items/generate 行为不变；不 import 网络/文件模块；不改 budget_items 语义
 *   A8 可回滚          setAiItemGenerator(null) → 立刻回到 NO_GENERATOR（与改前一致）
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';
import * as AiItemGenerator from '../shared/ai_item_generator.js';
import * as BudgetItems from '../shared/budget_items.js';
import { maskSensitive } from '../shared/auth.js';
import { mint, ROOT } from './helpers_v2.mjs';

const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';

const ADAPTER_PATH = fileURLToPath(new URL('../shared/ai_item_generator.js', import.meta.url));
const ADAPTER_SRC = fs.readFileSync(ADAPTER_PATH, 'utf8');
/** 去掉注释后的「可执行代码」——静态断言只看代码，不把注释里的词算成违规 */
const ADAPTER_CODE = ADAPTER_SRC
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

const TMP_DIRS = [];

function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_ai_gen_'));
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

const itemsOfBook = (engine, bookId) => (engine.d.budgetItems || [])
  .filter((x) => x && String(x.bookId) === String(bookId))
  .map((x) => JSON.stringify(x));

const auditGenerates = (engine) => (engine.d.audit || []).filter((a) => a && a.action === 'BUDGET_ITEM_GENERATED');

/** 一个合法的候选条目工厂 */
const cand = (over = {}) => ({
  listKey: 'material', name: 'AI 候选条目', spec: 'S-01', unit: 'm2', quantity: 10, unitPrice: 25,
  ...over,
});

/* ==========================================================================
 * A1 · 默认关闭
 * ========================================================================== */
test('A1 · 默认关闭：AI_ITEM_GENERATE_DEFAULT=false、不提供改默认值的接口、不给 llm → LLM_DISABLED', () => {
  assert.equal(AiItemGenerator.AI_ITEM_GENERATE_DEFAULT, false, '默认开关必须恒为 false');
  assert.equal(
    Object.keys(AiItemGenerator).some((k) => /set.*Default|setAiItemGenerate/i.test(k)),
    false,
    '不得提供改默认开关的接口（只能每次显式 llm:true）',
  );

  // 不给 llm → LLM_DISABLED，且即便注入了生成器也一次都不能被调
  let called = 0;
  const r1 = AiItemGenerator.generateAiItemCandidates({
    context: { bookId: 'b1' },
    generator: () => { called += 1; return [cand()]; },
    mask: maskSensitive,
  });
  assert.equal(r1.generated, false);
  assert.equal(r1.reason, 'LLM_DISABLED');
  assert.deepEqual(r1.candidates, []);
  assert.equal(called, 0, '未显式 llm:true → 生成器一次都不能被调');

  // 非 true 的「类真值」不算开启（只有 === true 才算）
  for (const notTrue of [1, 'true', {}, [true], 'yes', 0, null, undefined]) {
    let c = 0;
    const r = AiItemGenerator.generateAiItemCandidates({
      context: { bookId: 'b1' },
      llm: notTrue,
      generator: () => { c += 1; return [cand()]; },
      mask: maskSensitive,
    });
    assert.equal(r.reason, 'LLM_DISABLED', `llm=${JSON.stringify(notTrue)} 不算显式开启`);
    assert.equal(c, 0, `llm=${JSON.stringify(notTrue)} 时生成器不得被调`);
  }
});

test('A1 · 端点不带 llm:true（即使注入了生成器）→ 与规则式生成 100% 一致（响应/落库/审计不变）', () => {
  // 基线：不注入生成器的引擎，走规则式
  const base = makeEngine();
  const b1 = confirmedBook(base);
  const rBase = POST(base, `/api/v2/budget/books/${b1.book.id}/items/generate`, { listKey: 'material' }, b1.aib.token);
  assert.equal(rBase.status, 200);
  assert.equal(rBase.body.data.source, 'ai');
  assert.equal(rBase.body.data.created, 38, '规则式：standard 模板 material 38 条');
  assert.deepEqual(
    Object.keys(rBase.body.data).sort(),
    ['created', 'items', 'note', 'skipped', 'source'],
    '默认响应形状一字不变（不出现 mode/generated/reason/rejected）',
  );
  // 落库条目：两个引擎的时间戳（createdAt/updatedAt）天然差几毫秒，比内容不比时间戳
  const stripTs = (arr) => arr.map((s) => {
    const o = JSON.parse(s);
    delete o.createdAt;
    delete o.updatedAt;
    return JSON.stringify(o);
  });
  const itemsBase = stripTs(itemsOfBook(base, b1.book.id));
  const auditBase = auditGenerates(base).map((a) => ({ ...a, at: undefined, createdAt: undefined }));

  // 对照：同一流程 + 注入会抛错的生成器（如果被误调立刻炸）
  const eng = makeEngine();
  const b2 = confirmedBook(eng);
  let called = 0;
  const injected = eng.setAiItemGenerator(() => { called += 1; throw new Error('不应被调用'); });
  assert.deepEqual(injected, { ok: true, reason: 'OK' });

  const r1 = POST(eng, `/api/v2/budget/books/${b2.book.id}/items/generate`, { listKey: 'material' }, b2.aib.token);
  assert.equal(r1.status, 200);
  assert.equal(called, 0, '默认请求（不带 llm:true）绝不触发生成器');
  assert.deepEqual(r1.body.data, rBase.body.data, '响应与规则式基线逐字段一致');
  assert.deepEqual(stripTs(itemsOfBook(eng, b2.book.id)), itemsBase, '落库条目内容与规则式基线一致');
  const auditAfter = auditGenerates(eng).map((a) => ({ ...a, at: undefined, createdAt: undefined }));
  assert.deepEqual(auditAfter, auditBase, '审计条目与规则式基线一致（无 mode:llm）');
  assert.equal(auditGenerates(eng).length, 1);
  assert.equal('mode' in JSON.parse(auditGenerates(eng)[0].detail), false, '规则式审计 detail 不带 mode');
});

test('A1 · 端点 llm 传非 true 的「类真值」→ 仍走规则式，不碰生成器', () => {
  for (const notTrue of [1, 'true', {}, [true]]) {
    const engine = makeEngine();
    const { book, aib } = confirmedBook(engine);
    let called = 0;
    engine.setAiItemGenerator(() => { called += 1; return [cand()]; });
    const r = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { listKey: 'material', llm: notTrue }, aib.token);
    assert.equal(r.status, 200);
    assert.equal(r.body.data.created, 38, `llm=${JSON.stringify(notTrue)} 仍走规则式`);
    assert.equal('mode' in r.body.data, false, '不带 mode:llm');
    assert.equal(called, 0, `llm=${JSON.stringify(notTrue)} 不触发生成器`);
  }
});

/* ==========================================================================
 * A2 · 显式开启才走 LLM
 * ========================================================================== */
test('A2 · llm:true 未注入生成器 → NO_GENERATOR fail-closed：不落库、不写审计、如实回报', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const beforeItems = JSON.stringify(engine.d.budgetItems || []);
  const beforeAudit = JSON.stringify(engine.d.audit || []);
  const beforeCalls = JSON.stringify(engine.d.agentCalls || []);

  const r = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  assert.equal(r.status, 200, '未注入不是错误 —— 如实回报即可（不 500）');
  assert.equal(r.body.data.generated, false);
  assert.equal(r.body.data.reason, 'NO_GENERATOR');
  assert.equal(r.body.data.created, 0);
  assert.equal(r.body.data.mode, 'llm');
  assert.deepEqual(r.body.data.items, []);
  assert.match(r.body.data.note, /NO_GENERATOR/);
  assert.equal(JSON.stringify(engine.d.budgetItems || []), beforeItems, '不得落库');
  assert.equal(JSON.stringify(engine.d.audit || []), beforeAudit, '不得写审计');
  assert.equal(JSON.stringify(engine.d.agentCalls || []), beforeCalls, '不得写 agentCalls');

  // 非函数注入：不入槽、不抛错、不覆盖既有生成器
  const fn = () => [cand()];
  assert.deepEqual(engine.setAiItemGenerator(fn), { ok: true, reason: 'OK' });
  for (const bad of ['not-a-function', 0, 1, {}, [], true]) {
    const res = engine.setAiItemGenerator(bad);
    assert.deepEqual(res, { ok: false, reason: 'INVALID_GENERATOR' });
    assert.equal(engine.getAiItemGenerator(), fn, '非法注入不得覆盖既有生成器');
  }
  assert.equal(AiItemGenerator.isAiItemGenerator(fn), true);
  assert.equal(AiItemGenerator.isAiItemGenerator('x'), false);
  assert.deepEqual(AiItemGenerator.normalizeAiItemGenerator('x'), { generator: null, reason: 'NO_GENERATOR' });
  assert.deepEqual(AiItemGenerator.normalizeAiItemGenerator(fn), { generator: fn, reason: 'OK' });
});

test('A2 · 请求体里塞生成器不被采纳（端点只认注入槽）；注入后 llm:true → 候选落库 source:ai', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const beforeCount = (engine.d.budgetItems || []).length;

  // 请求体传 generator（JSON 只能是字符串/对象）不被当成注入
  const r0 = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, {
    llm: true, listKey: 'material', generator: 'hack', runner: 'hack',
  }, aib.token);
  assert.equal(r0.status, 200);
  assert.equal(r0.body.data.reason, 'NO_GENERATOR', '请求体传不了函数，也不该被当成注入');
  assert.equal((engine.d.budgetItems || []).length, beforeCount, '不落库');

  // 注入：宿主进程显式 setAiItemGenerator(fn)
  const seen = [];
  engine.setAiItemGenerator((ctx) => {
    seen.push(ctx);
    return [
      { listKey: 'material', name: 'AI 生成·瓷砖', spec: '800x800', unit: 'm2', quantity: 42.5, unitPrice: 68.5, remark: 'LLM 候选' },
      { listKey: 'material', name: 'AI 生成·瓷砖胶', spec: '20kg/袋', unit: '袋', quantity: 10, unitPrice: 35 },
    ];
  });
  const r1 = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  assert.equal(r1.status, 200);
  assert.equal(r1.body.data.generated, true);
  assert.equal(r1.body.data.reason, 'OK');
  assert.equal(r1.body.data.mode, 'llm');
  assert.equal(r1.body.data.created, 2);
  assert.equal(r1.body.data.skipped, 0);
  assert.equal(r1.body.data.source, 'ai');
  assert.equal(r1.body.data.items.length, 2);
  assert.equal(seen.length, 1, '生成器被调用 1 次');

  const saved = (engine.d.budgetItems || []).filter((x) => String(x.bookId) === String(book.id));
  assert.equal(saved.length, 2);
  for (const row of saved) {
    assert.equal(row.source, 'ai');
    assert.equal(row.bookId, book.id);
    assert.equal(row.groupCode, book.groupCode);
    assert.equal(row.amount, BudgetItems.itemAmountOf(row.quantity, row.unitPrice), 'amount 由 makeItem 重算（K6）');
    assert.ok(BudgetItems.itemIdOf(book.id, row.listKey, row.seq) === row.id, 'id 按序生成');
  }
  const tile = saved.find((x) => x.name === 'AI 生成·瓷砖');
  assert.equal(tile.spec, '800x800');
  assert.equal(tile.quantity, 42.5);
  assert.equal(tile.unitPrice, 68.5);
  assert.equal(tile.amount, Math.round(42.5 * 68.5 + 1e-9));
  assert.equal(tile.remark, 'LLM 候选');
});

/* ==========================================================================
 * A3 · 前置脱敏
 * ========================================================================== */
test('A3 · maskAiItemContext：敏感键整键丢弃 + 字符串过 mask；mask 非函数 → fail-closed', () => {
  const raw = {
    bookId: 'b1',
    remark: '联系人电话 13800138000，证件 440301199001011234',
    phone: '13900139000',
    idCard: '440301199001011234',
    password: 'p@ss',
    token: 'tok-secret',
    nested: [{ mobile: '13700137000', note: '再联系 13800138000' }],
  };
  const masked = AiItemGenerator.maskAiItemContext(raw, maskSensitive);
  assert.equal(masked.ok, true);
  const s = JSON.stringify(masked.context);
  for (const key of ['phone', 'idCard', 'password', 'token', 'mobile']) {
    assert.equal(key in masked.context || s.includes(`"${key}"`), false, `敏感键 ${key} 必须整键丢弃`);
  }
  assert.equal(s.includes('13800138000'), false, '原始手机号不得留在上下文里');
  assert.equal(s.includes('13700137000'), false);
  assert.equal(s.includes('440301199001011234'), false, '原始证件号不得留在上下文里');
  assert.equal(s.includes('13900139000'), false);
  assert.ok(s.includes('138****8000'), '字符串里的手机号被 maskSensitive 脱敏');
  assert.ok(s.includes('4403**********1234'), '字符串里的证件号被 maskSensitive 脱敏');
  assert.equal(masked.context.bookId, 'b1');

  // mask 不是函数 → fail-closed，绝不返回原始上下文
  for (const badMask of [undefined, null, 'mask', {}, 1]) {
    const m = AiItemGenerator.maskAiItemContext(raw, badMask);
    assert.equal(m.ok, false);
    assert.equal(m.reason, 'MASK_UNAVAILABLE');
    assert.equal(m.context, null);
  }

  // 生成链路：没有 mask → MASK_UNAVAILABLE，生成器一次都不调
  let called = 0;
  const r = AiItemGenerator.generateAiItemCandidates({
    context: raw, llm: true, generator: () => { called += 1; return [cand()]; },
  });
  assert.equal(r.generated, false);
  assert.equal(r.reason, 'MASK_UNAVAILABLE');
  assert.equal(called, 0, 'mask 不可用时不调用生成器');
});

test('A3 · 端点送生成器的上下文：不传敏感字段、手机号/证件号已脱敏（断言原始值不出现在入参）', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  // 把敏感信息塞进书的可白名单字段与敏感字段里（模拟历史脏数据）
  const bk = engine.d.budgetBooks.find((b) => b.id === book.id);
  bk.remark = '联系人电话 13800138000，身份证 440301199001011234';
  bk.title = '项目A-敏感标题';
  bk.contactPhone = '13900139000';
  bk.phone = '13900139000';
  bk.idCard = '440301199001011234';

  const seen = [];
  engine.setAiItemGenerator((ctx) => { seen.push(ctx); return [cand({ name: '脱敏候选' })]; });
  const r = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.generated, true);
  assert.equal(seen.length, 1);

  const received = seen[0];
  const s = JSON.stringify(received);
  for (const secret of ['13800138000', '13900139000', '440301199001011234']) {
    assert.equal(s.includes(secret), false, `原始敏感值 ${secret} 不得出现在送 LLM 的入参里`);
  }
  for (const key of ['phone', 'contactPhone', 'idCard']) {
    assert.equal(key in received, false, `敏感键 ${key} 不得出现在送 LLM 的入参里`);
  }
  // P2-5 / R4 收窄：title（项目名）、remark（备注）为禁止字段 → 不得出现在送 LLM 的上下文里
  //   （maskSensitive 只能掩手机号/证件号，不能掩 title/remark，故按 P2-5 整键移除）
  assert.equal('title' in received, false, 'title 必须从 rawContext 移除（P2-5 禁止字段）');
  assert.equal('remark' in received, false, 'remark 必须从 rawContext 移除（P2-5 禁止字段）');
  assert.equal(s.includes('项目A-敏感标题'), false, '项目名不得出现在送 LLM 的入参里');

  // 白名单字段 + 既有条目摘要（只有 listKey/name/spec/unit，不带金额/备注等）
  for (const k of ['bookId', 'groupCode', 'tierKey', 'windowType', 'listKeys', 'existingItems']) {
    assert.ok(k in received, `上下文应含 ${k}`);
  }
  assert.equal(received.bookId, book.id);
  assert.deepEqual(received.listKeys, ['material']);
  // 响应本身也不得回吐原始敏感值
  assert.equal(JSON.stringify(r.body.data).includes('13800138000'), false);
  assert.equal(JSON.stringify(r.body.data).includes('440301199001011234'), false);
});

/* ==========================================================================
 * A4 · 规则校验兜底
 * ========================================================================== */
test('A4 · 候选逐条过 validateItem（K2–K8）：非法候选被拦、不落库、记录原因；合法候选正常落库', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const candidates = [
    cand({ name: '合格水泥', spec: 'P.O 42.5', unit: 't', quantity: 10, unitPrice: 420.5 }),          // ✓ accepted
    cand({ name: '合格水泥', spec: 'P.O 42.5', unit: 't', quantity: 10, unitPrice: 420.5 }),          // K8 候选间重复
    cand({ name: '   ', unit: 'm2', quantity: 5, unitPrice: 10 }),                                      // K3 空名
    cand({ name: '负数量', unit: 'm2', quantity: -1, unitPrice: 10 }),                                  // K4
    cand({ name: '小数过多', unit: 'm2', quantity: 1.2345, unitPrice: 10 }),                            // K4
    cand({ name: '负单价', unit: 'm2', quantity: 1, unitPrice: -2 }),                                   // K5
    cand({ name: '缺单位', unit: '', quantity: 1, unitPrice: 2 }),                                      // unit 必填
    cand({ name: '错清单', listKey: 'not-a-list', unit: 'm2', quantity: 1, unitPrice: 2 }),             // listKey 非法
    cand({ name: '超范围清单', listKey: 'labor', unit: '工日', quantity: 1, unitPrice: 100 }),           // 不在本次请求范围
    cand({ name: '金额不符', unit: 'm2', quantity: 2, unitPrice: 10, amount: 999 }),                   // K6
    'not-an-object',
    null,
    cand({ name: '伪造来源', unit: 'm2', quantity: 2, unitPrice: 10, source: 'manual' }),               // ✓ accepted，source 强制 ai
  ];
  engine.setAiItemGenerator(() => candidates);
  const r = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.generated, true);
  assert.equal(r.body.data.created, 2, '只有 2 条合法候选落库');
  assert.equal(r.body.data.rejected.length, candidates.length - 2, '其余全被拦并给原因');

  const reasons = r.body.data.rejected.map((x) => x.reason);
  for (const expect of [
    'ITEM_DUPLICATE', 'INVALID_ITEM_NAME', 'INVALID_QUANTITY', 'INVALID_UNIT_PRICE',
    'INVALID_UNIT', 'ITEM_AMOUNT_MISMATCH', 'LIST_NOT_ALLOWED', 'INVALID_CANDIDATE',
  ]) {
    assert.ok(reasons.includes(expect), `应记录拦截原因 ${expect}，实际 ${JSON.stringify(reasons)}`);
  }
  for (const rej of r.body.data.rejected) {
    assert.equal(typeof rej.index, 'number', '被拦候选要能定位到原下标');
    assert.ok(Array.isArray(rej.errors) && rej.errors.length > 0, '被拦候选要带具体错误信息');
  }

  const saved = (engine.d.budgetItems || []).filter((x) => String(x.bookId) === String(book.id));
  assert.equal(saved.length, 2, '非法候选一条都没落库');
  assert.deepEqual(saved.map((x) => x.name).sort(), ['伪造来源', '合格水泥'].sort());
  for (const row of saved) assert.equal(row.source, 'ai', 'source 一律强制 ai（忽略候选自报 manual）');
  assert.equal(saved.find((x) => x.name === '伪造来源').amount, 20, 'amount 由 quantity×unitPrice 重算');
});

test('A4 · 与既有条目 K8 去重 + 全非法候选 → 不落库、不写审计；plan 上限与非法入参直接单测', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  // 走规则式先生成 38 条 material（已有条目）
  POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { listKey: 'material' }, aib.token);
  const existing = (engine.d.budgetItems || []).find((x) => String(x.bookId) === String(book.id) && x.listKey === 'material');
  assert.ok(existing, '夹具应有既有条目');
  const countBefore = (engine.d.budgetItems || []).length;
  const auditBefore = JSON.stringify(engine.d.audit || []);

  // 候选全非法（与既有条目同名同 spec → ITEM_DUPLICATE；quantity 0 → INVALID_QUANTITY）
  engine.setAiItemGenerator(() => [
    cand({ listKey: existing.listKey, name: existing.name, spec: existing.spec, unit: existing.unit, quantity: 1, unitPrice: 1 }),
    cand({ name: '零数量', quantity: 0 }),
  ]);
  const r = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.generated, true, '生成器跑了且返回了非空数组');
  assert.equal(r.body.data.created, 0, '全被拦 → 0 条落库');
  assert.equal(r.body.data.items.length, 0);
  assert.ok(r.body.data.rejected.some((x) => x.reason === 'ITEM_DUPLICATE'), 'K8 对比既有条目命中');
  assert.ok(r.body.data.rejected.some((x) => x.reason === 'INVALID_QUANTITY'));
  assert.equal((engine.d.budgetItems || []).length, countBefore, '库一字不动');
  assert.equal(JSON.stringify(engine.d.audit || []), auditBefore, '没有真正落库 → 不写审计');

  // plan 直接单测：上限截断 + 非数组入参
  const p = AiItemGenerator.planAiItemCandidates(
    [cand({ name: 'A' }), cand({ name: 'B' }), cand({ name: 'C' })],
    { listKeys: ['material'], max: 2 },
  );
  assert.equal(p.accepted.length, 2);
  assert.equal(p.rejected.length, 1);
  assert.equal(p.rejected[0].reason, 'CANDIDATE_LIMIT_EXCEEDED');
  const bad = AiItemGenerator.planAiItemCandidates('not-an-array', {});
  assert.equal(bad.applicable, false);
  assert.equal(bad.reason, 'INVALID_CANDIDATES');
});

/* ==========================================================================
 * A5 · 审计口径
 * ========================================================================== */
test('A5 · LLM 生成成功：写 audit BUDGET_ITEM_GENERATED（detail 带 mode:llm）；不写 agentCalls', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const callsBefore = JSON.stringify(engine.d.agentCalls || []);
  const auditsBefore = auditGenerates(engine).length;

  engine.setAiItemGenerator(() => [cand({ name: '审计候选一' }), cand({ name: '审计候选二' })]);
  const r = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  assert.equal(r.body.data.created, 2);

  const audits = auditGenerates(engine);
  assert.equal(audits.length, auditsBefore + 1, '写一条 BUDGET_ITEM_GENERATED');
  const a = audits[audits.length - 1];
  assert.equal(a.target, book.id);
  const detail = JSON.parse(a.detail);
  assert.equal(detail.bookId, book.id);
  assert.equal(detail.mode, 'llm', 'LLM 生成与规则式审计可区分（P4）');
  assert.equal(detail.created, 2);
  assert.deepEqual(detail.listKeys, ['material']);
  assert.equal(JSON.stringify(engine.d.agentCalls || []), callsBefore, '条目生成不写 agentCalls（不是一次 AI 对话动作）');
});

/* ==========================================================================
 * A6 · 失败不落库
 * ========================================================================== */
test('A6 · 生成器抛错 / 返回 Promise / 非数组 / 空数组 → 不改库、不写审计、如实回报', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const beforeItems = JSON.stringify(engine.d.budgetItems || []);
  const beforeAudit = JSON.stringify(engine.d.audit || []);
  const body = { llm: true, listKey: 'material' };

  const cases = [
    { fn: () => { throw new Error('生成器炸了'); }, reason: 'GENERATOR_THREW' },
    { fn: () => Promise.resolve([cand()]), reason: 'GENERATOR_ASYNC_UNSUPPORTED' },
    // 真实 LLM 场景最常见的「超时/网络错误」：async 生成器返回已 reject 的 Promise。
    // adapter 已挂空处理器吞掉其 rejection —— 否则 Node 默认 --unhandled-rejections=throw
    // 会把本测试进程整个打掉（exit 1）。
    { fn: () => Promise.reject(new Error('LLM timeout')), reason: 'GENERATOR_ASYNC_UNSUPPORTED' },
    { fn: () => ({ items: [cand()] }), reason: 'GENERATOR_BAD_RESULT' },
    { fn: () => 'nope', reason: 'GENERATOR_BAD_RESULT' },
    { fn: () => null, reason: 'GENERATOR_BAD_RESULT' },
    { fn: () => [], reason: 'EMPTY_CANDIDATES' },
  ];
  for (const c of cases) {
    engine.setAiItemGenerator(c.fn);
    const r = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, body, aib.token);
    assert.equal(r.status, 200, `${c.reason} 是业务结果，不是 500`);
    assert.equal(r.body.data.generated, false, `${c.reason} 不得谎报已生成`);
    assert.equal(r.body.data.reason, c.reason);
    assert.equal(r.body.data.created, 0);
    assert.deepEqual(r.body.data.items, []);
    assert.equal(JSON.stringify(engine.d.budgetItems || []), beforeItems, `${c.reason}：条目必须逐字节不变`);
    assert.equal(JSON.stringify(engine.d.audit || []), beforeAudit, `${c.reason}：不得写审计`);
    assert.equal(r.body.data.rejected.length, 0, `${c.reason}：没有候选可拒，rejected 为空`);
  }

  // 生成器抛错时 adapter 的返回也不带候选
  const unit = AiItemGenerator.generateAiItemCandidates({
    context: { bookId: 'b1' }, llm: true, mask: maskSensitive,
    generator: () => { throw new Error('炸'); },
  });
  assert.equal(unit.generated, false);
  assert.equal(unit.reason, 'GENERATOR_THREW');
  assert.match(unit.error, /炸/);
  assert.deepEqual(unit.candidates, []);
});

test('A6 · 生成器返回「未 catch 的 rejected Promise」（真实 LLM 超时/网络错误）→ 端点 200 且进程不被打掉（子进程 exit 0）', () => {
  // 子进程里跑完整端点链路：若 adapter 不给 rejected Promise 挂处理器，
  // Node 22 默认 --unhandled-rejections=throw → 子进程 exit 1（本断言会红）。
  const u = (rel) => JSON.stringify(pathToFileURL(path.join(ROOT, rel)).href);
  const childSrc = [
    `import fs from 'node:fs';`,
    `import os from 'node:os';`,
    `import path from 'node:path';`,
    `import { JsonStore } from ${u('shared/store.js')};`,
    `import { OpsEngine } from ${u('shared/engine.js')};`,
    `import { maskSensitive } from ${u('shared/auth.js')};`,
    `import * as AiItemGenerator from ${u('shared/ai_item_generator.js')};`,
    `import { mint } from ${u('tests/helpers_v2.mjs')};`,
    `const EXP = '2099-01-01T00:00:00.000Z';`,
    `const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_ai_rej_'));`,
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
    `engine.setAiItemGenerator(() => Promise.reject(new Error('LLM timeout')));`,
    `const r = req('POST', '/api/v2/budget/books/' + book.id + '/items/generate', { llm: true, listKey: 'material' }, aib.token);`,
    `const direct = AiItemGenerator.generateAiItemCandidates({ context: { bookId: 'b1' }, llm: true, mask: maskSensitive, generator: () => Promise.reject(new Error('LLM timeout')) });`,
    `console.log(JSON.stringify({ status: r.status, reason: r.body.data.reason, generated: r.body.data.generated, created: r.body.data.created, direct: direct.reason }));`,
    `await new Promise((res) => setTimeout(res, 50));`,
  ].join('\n');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', childSrc], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000,
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  assert.equal(r.status, 0, `rejected Promise 不得打掉进程（期望 exit 0，实际 ${r.status}）\n${out.slice(0, 800)}`);
  const line = (r.stdout || '').trim().split('\n').pop();
  const payload = JSON.parse(line);
  assert.equal(payload.status, 200, '端点仍 200（如实回报，不是 500）');
  assert.equal(payload.reason, 'GENERATOR_ASYNC_UNSUPPORTED');
  assert.equal(payload.generated, false);
  assert.equal(payload.created, 0);
  assert.equal(payload.direct, 'GENERATOR_ASYNC_UNSUPPORTED');
});

/* ==========================================================================
 * A7 · 既有语义不回归（静态 + 权限/只读边界）
 * ========================================================================== */
test('A7 · 适配层不联网不落盘不读 env；唯一 import 是纯模型层 budget_items.js', () => {
  const forbidden = [
    'child_process', 'execSync', 'execFile', 'spawn(', 'fork(',
    'fetch(', 'XMLHttpRequest', 'node:http', 'node:https', 'node:net', 'http.request', 'https.request',
    'writeFile', 'appendFile', 'createWriteStream', 'node:fs', 'fs.', 'eval(', 'new Function(',
    'process.env', 'import.meta.env', 'Deno.env', 'Bun.env',
  ];
  for (const token of forbidden) {
    assert.equal(ADAPTER_CODE.includes(token), false, `ai_item_generator.js 的可执行代码不应出现 ${token}`);
  }
  const imports = [...ADAPTER_CODE.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.deepEqual(imports, ['./budget_items.js'], '唯一 import 是纯模型层 budget_items.js（无网络/文件/环境依赖）');
  assert.equal(/^\s*export\s+default\s/m.test(ADAPTER_CODE), false, '不需要默认导出');
});

test('A7 · 副作用检查器 --shared 退出码 0，ai_item_generator.js 判为只读库模块', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check_script_sideeffects_20261210.mjs'), '--shared'], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000,
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  assert.equal(r.status, 0, `--shared 应退出码 0，实际 ${r.status}\n${out.slice(0, 800)}`);
  assert.match(out, /✓\s+ai_item_generator\.js\s+只读库模块（无写副作用）/, 'ai_item_generator.js 必须被判为只读库模块');
});

test('A7 · 权限 / 只读边界与规则式同口径（llm:true 也不能绕过）：403 / 404 / 409 / 400，且不调生成器', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  const sup = mint(engine, 'sup001', { expiresAt: TOKEN_EXPIRES });
  let called = 0;
  engine.setAiItemGenerator(() => { called += 1; return [cand()]; });
  const beforeItems = JSON.stringify(engine.d.budgetItems || []);

  // 非本组 AI 预算员 → 403
  const denied = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, sup.token);
  assert.equal(denied.status, 403);
  // 不存在的书 → 404
  const r404 = POST(engine, '/api/v2/budget/books/not-exist/items/generate', { llm: true, listKey: 'material' }, aib.token);
  assert.equal(r404.status, 404);
  // 非法 listKey → 400
  const r400 = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'nope' }, aib.token);
  assert.equal(r400.status, 400);
  assert.equal(r400.body.errCode, 'INVALID_LIST_KEY');
  assert.equal(called, 0, '前置校验失败时生成器不得被调');
  assert.equal(JSON.stringify(engine.d.budgetItems || []), beforeItems);

  // K10：任一清单已发报价单 → 条目只读 409
  POST(engine, `/api/v2/budget/books/${book.id}/split`, {}, aib.token);
  const bk = engine.d.budgetBooks.find((b) => b.id === book.id);
  bk.split.lists.material.sentQuoteIds.push('Q-1');
  const rSent = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  assert.equal(rSent.status, 409);
  assert.equal(rSent.body.errCode, 'SPLIT_ALREADY_SENT');
  assert.equal(called, 0, '只读边界命中时生成器不得被调');

  // K9：LOCKED 书只读 409
  bk.split.lists.material.sentQuoteIds.length = 0;
  bk.status = 'LOCKED';
  const rLocked = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  assert.equal(rLocked.status, 409);
  assert.equal(rLocked.body.errCode, 'BOOK_LOCKED');
  assert.equal(called, 0);
});

test('A7 · 模型层语义不变：ITEM_SOURCES / validateItem 照旧（C1–C13 所在模块一行未改）', () => {
  assert.deepEqual(BudgetItems.ITEM_SOURCES, ['tier_default', 'import', 'manual', 'ai']);
  // 合法条目照旧通过；非法照旧报错
  const ok = BudgetItems.validateItem({ listKey: 'material', name: 'x', unit: 'm2', quantity: 1, unitPrice: 2, source: 'ai' });
  assert.equal(ok.ok, true);
  const bad = BudgetItems.validateItem({ listKey: 'material', name: '', unit: 'm2', quantity: 0, unitPrice: -1 });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.code === 'INVALID_ITEM_NAME'));
  assert.ok(bad.errors.some((e) => e.code === 'INVALID_QUANTITY'));
  assert.ok(bad.errors.some((e) => e.code === 'INVALID_UNIT_PRICE'));
});

/* ==========================================================================
 * A8 · 可回滚
 * ========================================================================== */
test('A8 · 清空注入（setAiItemGenerator(null/undefined)）→ 立刻回到 NO_GENERATOR；规则式仍可用', () => {
  const engine = makeEngine();
  const { book, aib } = confirmedBook(engine);
  engine.setAiItemGenerator(() => [cand({ name: '回滚前候选' })]);
  const r1 = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  assert.equal(r1.body.data.created, 1);

  const cleared = engine.setAiItemGenerator(null);
  assert.deepEqual(cleared, { ok: true, reason: 'CLEARED' });
  assert.equal(engine.getAiItemGenerator(), null);
  const beforeItems = JSON.stringify(engine.d.budgetItems || []);
  const beforeAudit = JSON.stringify(engine.d.audit || []);

  const r2 = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  assert.equal(r2.body.data.generated, false);
  assert.equal(r2.body.data.reason, 'NO_GENERATOR');
  assert.equal(r2.body.data.created, 0);
  assert.equal(JSON.stringify(engine.d.budgetItems || []), beforeItems, '回滚后 llm:true 不落库');
  assert.equal(JSON.stringify(engine.d.audit || []), beforeAudit, '回滚后 llm:true 不写审计');

  // undefined 同样清空
  assert.deepEqual(engine.setAiItemGenerator(undefined), { ok: true, reason: 'CLEARED' });

  // 规则式路径不受影响：仍能补齐（material 已有 1 条 AI 候选，规则式补回模板剩余）
  const r3 = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { listKey: 'material' }, aib.token);
  assert.equal(r3.status, 200);
  assert.equal(r3.body.data.source, 'ai');
  assert.ok(r3.body.data.created > 0, '关闭 LLM 后规则式生成照常可用（A8 回到现状）');
});
