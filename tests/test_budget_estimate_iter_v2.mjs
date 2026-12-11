/**
 * 屏 30 初估（estimate）+ 屏 31 方案迭代（iterations）契约测试
 *
 * POST /api/v2/budget/window/{code}/estimate
 * POST /api/v2/budget/window/{code}/iterations
 *
 * 本文件锁住四条最容易走偏的口径：
 *  ① 初估与定档是两回事：estimate 不改 status、不改 tierKey，只写 w.estimate 派生快照；
 *  ② 初估单价用 unitPriceInitial（980/1800/2450），不是目标价（920/1720/2300）；
 *  ③ 迭代不改生效金额：GET /windows 的 amountTotal 永远来自 windowAmountOf（档位×面积）；
 *  ④ 迭代每轮新增不去重（真实商议过程），重放保护只靠 Idempotency-Key。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';
import { ensureWindow } from '../shared/budget_window.js';

import { mint, makeIsolatedEngine } from './helpers_v2.mjs';
const TMP_DIRS = [];



// 本地 makeEngine 保留为薄包装：调用点写的是 TMP_DIRS 登记 + 裸 engine 返回，
// 实际构造统一走 helpers_v2.makeIsolatedEngine（2026-12-11 收口）。
function makeEngine(nowArg) {
  return makeIsolatedEngine('bw_est_iter_', nowArg || undefined, (d) => TMP_DIRS.push(d));
}

const auth = (token, extra) => ({ ...(token ? { authorization: `Bearer ${token}` } : {}), ...(extra || {}) });

function post(engine, p, body, token, extraHeaders) {
  return engine.request({ method: 'POST', path: p, body: body || {}, headers: auth(token, extraHeaders) });
}

/** 业主定档（estimate/iterations 的前置），返回业主 token */
function decideTier(engine, { tier = 'standard', area, code = 'PG-001' } = {}) {
  const { token } = mint(engine, code === 'PG-001' ? 'own001' : 'own002', { uniqueToken: true });
  const body = area == null ? { tierKey: tier } : { tierKey: tier, area };
  const r = post(engine, `/api/v2/budget/window/${code}/tier`, body, token);
  assert.equal(r.status, 200, `定档前置失败：${JSON.stringify(r.body).slice(0, 200)}`);
  return token;
}

const estimate = (engine, token, body, { code = 'PG-001', headers } = {}) =>
  post(engine, `/api/v2/budget/window/${code}/estimate`, body, token, headers);

const iterate = (engine, token, body, { code = 'PG-001', headers } = {}) =>
  post(engine, `/api/v2/budget/window/${code}/iterations`, body, token, headers);

const winOf = (engine, code = 'PG-001') =>
  engine.d.budgetWindows.find((w) => String(w.id) === `bw-${code}-eng_budget`);

const auditCount = (engine, action) => engine.d.audit.filter((a) => a.action === action).length;

/** GET /windows 单组视角下的工程窗口（金额口径的唯一真源） */
function engRow(engine, token, code = 'PG-001') {
  const r = engine.request({
    method: 'GET',
    path: '/api/v2/budget/windows',
    query: { projectId: code },
    headers: auth(token),
  });
  assert.equal(r.status, 200);
  const row = r.body.data.items.find((x) => x.windowType === 'eng_budget');
  assert.ok(row, '应返回工程预算窗口');
  return row;
}

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

/* ==========================================================================
 * 端点一 · estimate（屏 30）
 * ========================================================================== */

test('estimate / 权限：AI 预算员、设计、ADMIN 成功；业主/供应商/施工/监理/他组 AI 403', () => {
  const engine = makeEngine();
  decideTier(engine, { tier: 'standard', area: 128 });

  // AI 是算的人 → 成功；初估单价必须是 unitPriceInitial 980，不是目标价 920
  const ai = mint(engine, 'aib001', { uniqueToken: true });
  const r = estimate(engine, ai.token, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.data.changed, true);
  assert.equal(r.body.data.estimate.unitPrice, 980, '初估用 unitPriceInitial（980），不是目标价 920');
  assert.equal(r.body.data.estimate.amountTotal, 125440, '980 × 128');
  assert.equal(r.body.data.estimate.area, 128, '不传 area 时用窗口既有面积');
  assert.equal(r.body.data.estimate.tierKey, 'standard');

  // 设计是提资的人 → 成功（换面积重算，故 changed:true；但不得覆盖已测量的 w.area）
  const des = mint(engine, 'des001', { uniqueToken: true });
  const rd = estimate(engine, des.token, { area: 100 });
  assert.equal(rd.status, 200);
  assert.equal(rd.body.data.changed, true);
  assert.equal(rd.body.data.estimate.area, 100);
  assert.equal(rd.body.data.estimate.amountTotal, 98000);
  assert.equal(winOf(engine).area, 128, '入参面积只用于本次初估，不得覆盖已测量的窗口面积');

  // ADMIN 代操作
  const admin = mint(engine, 'admin', { uniqueToken: true });
  const ra = estimate(engine, admin.token, { area: 128 });
  assert.equal(ra.status, 200);
  assert.equal(ra.body.data.changed, true);

  // 业主只是等着看初估，不是算价的人 → 403
  for (const name of ['own001', 'mat001', 'con001', 'sup001', 'aid001']) {
    const { token, acc } = mint(engine, name, { uniqueToken: true });
    const denied = estimate(engine, token, {});
    assert.equal(denied.status, 403, `${acc.role} 不应能发起初估`);
    assert.equal(denied.body.errCode, 'ESTIMATE_FORBIDDEN');
  }

  // 他组 AI：角色对、席位不在本组 → 403（席位判定比角色判定更细）
  const otherAi = mint(engine, 'aib002', { uniqueToken: true });
  const cross = estimate(engine, otherAi.token, {});
  assert.equal(cross.status, 403);
  assert.equal(cross.body.errCode, 'ESTIMATE_FORBIDDEN');
});

test('estimate / 停组拦截：SUSPENDED 组 403 GROUP_SUSPENDED（优先于身份判定，ADMIN 同样被拦）', () => {
  const engine = makeEngine();
  decideTier(engine, { tier: 'standard', area: 128 });
  engine.d.groups.find((g) => String(g.code) === 'PG-001').status = 'SUSPENDED';

  const ai = mint(engine, 'aib001', { uniqueToken: true });
  const r = estimate(engine, ai.token, {});
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'GROUP_SUSPENDED');

  const admin = mint(engine, 'admin', { uniqueToken: true });
  const ra = estimate(engine, admin.token, {});
  assert.equal(ra.status, 403);
  assert.equal(ra.body.errCode, 'GROUP_SUSPENDED');

  // 其他正常组不受影响
  decideTier(engine, { tier: 'standard', area: 90, code: 'PG-002' });
  const ai2 = mint(engine, 'aib002', { uniqueToken: true });
  const ok = estimate(engine, ai2.token, {}, { code: 'PG-002' });
  assert.equal(ok.status, 200);
});

test('estimate / 前置：组不存在 404、窗口不存在 404 WINDOW_NOT_FOUND、未定档 409 TIER_NOT_SET', () => {
  const engine = makeEngine();
  const ai = mint(engine, 'aib001', { uniqueToken: true });

  const ghost = estimate(engine, ai.token, {}, { code: 'PG-999' });
  assert.equal(ghost.status, 404);
  assert.equal(ghost.body.errCode, 'GROUP_NOT_FOUND');

  // 还没定档 → 三窗口都未创建 → WINDOW_NOT_FOUND（窗口存在性先于定档判定）
  const noWin = estimate(engine, ai.token, {});
  assert.equal(noWin.status, 404);
  assert.equal(noWin.body.errCode, 'WINDOW_NOT_FOUND');

  // 窗口在但没定档（模拟历史数据/人工建窗口）→ 409 TIER_NOT_SET
  ensureWindow(engine.d, 'PG-001', 'eng_budget');
  assert.equal(winOf(engine).tierKey, null);
  const noTier = estimate(engine, ai.token, { area: 128 });
  assert.equal(noTier.status, 409);
  assert.equal(noTier.body.errCode, 'TIER_NOT_SET');
  assert.equal(winOf(engine).estimate, undefined, '未定档不得留下任何 estimate 快照');
});

test('estimate / area 非法 400 INVALID_AREA（入参非法、以及不传且窗口面积为空）', () => {
  const engine = makeEngine();
  decideTier(engine, { tier: 'standard' }); // 不传面积 → 窗口 area 仍为 null
  const ai = mint(engine, 'aib001', { uniqueToken: true });

  assert.equal(winOf(engine).area, null);
  for (const bad of ['abc', 0, -5, null]) {
    const r = bad === null
      ? estimate(engine, ai.token, {})            // 不传 + 窗口面积为空 → 无依据
      : estimate(engine, ai.token, { area: bad });
    assert.equal(r.status, 400, `area=${JSON.stringify(bad)} 应 400`);
    assert.equal(r.body.errCode, 'INVALID_AREA');
  }
  assert.equal(winOf(engine).estimate, undefined, '参数非法不得写入 estimate');
});

test('estimate / 面积落库：入参带 area 且窗口 area 为空时顺带写入窗口', () => {
  const engine = makeEngine();
  decideTier(engine, { tier: 'deluxe' });
  const ai = mint(engine, 'aib001', { uniqueToken: true });
  assert.equal(winOf(engine).area, null);

  const r = estimate(engine, ai.token, { area: 110 });
  assert.equal(r.status, 200);
  assert.equal(winOf(engine).area, 110, '面积是窗口既有字段，定档时没给就由初估补上');
  assert.equal(r.body.data.estimate.amountTotal, 1800 * 110);
});

test('estimate / 幂等：同 tierKey+area 重复算 changed:false 且审计不增；换 area 后 changed:true 且审计 +1', () => {
  const engine = makeEngine();
  decideTier(engine, { tier: 'standard', area: 128 });
  const ai = mint(engine, 'aib001', { uniqueToken: true });

  const first = estimate(engine, ai.token, { area: 128 });
  assert.equal(first.body.data.changed, true);
  assert.equal(auditCount(engine, 'BUDGET_ESTIMATE'), 1);
  const atFirst = winOf(engine).estimate.at;

  for (let i = 0; i < 3; i += 1) {
    const again = estimate(engine, ai.token, { area: 128 });
    assert.equal(again.status, 200);
    assert.equal(again.body.data.changed, false, '同一档位 + 同一面积重复算必须 changed:false');
    assert.equal(again.body.data.estimate.amountTotal, 125440);
  }
  assert.equal(auditCount(engine, 'BUDGET_ESTIMATE'), 1, '重复算不得刷审计');
  assert.equal(winOf(engine).estimate.at, atFirst, 'changed:false 不得刷新 estimate 时间戳');

  // 设计改图纸 → 换面积重算 → 覆盖 + 审计 +1
  const changed = estimate(engine, ai.token, { area: 120 });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.data.changed, true);
  assert.equal(changed.body.data.estimate.amountTotal, 980 * 120);
  assert.equal(auditCount(engine, 'BUDGET_ESTIMATE'), 2);

  const entries = engine.d.audit.filter((a) => a.action === 'BUDGET_ESTIMATE');
  const detail = JSON.parse(entries[0].detail);
  assert.equal(detail.windowId, 'bw-PG-001-eng_budget');
  assert.equal(detail.tierKey, 'standard');
  assert.equal(detail.area, 128);
  assert.equal(detail.amountTotal, 125440);
  assert.equal(detail.changed, true);
  assert.equal(entries[0].target, 'bw-PG-001-eng_budget');
  assert.equal(entries[0].principalId, mint(engine, 'aib001', { uniqueToken: true }).acc.id);
});

test('estimate / 三档初估金额都等于 unitPriceInitial × area（125440 / 230400 / 313600）', () => {
  const engine = makeEngine();
  const ai = mint(engine, 'aib001', { uniqueToken: true });
  const owner = decideTier(engine, { tier: 'standard', area: 128 });

  const cases = [
    ['standard', 980, 125440],
    ['deluxe', 1800, 230400],
    ['luxury', 2450, 313600],
  ];
  for (const [tier, unitPriceInitial, expected] of cases) {
    const re = post(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: tier, area: 128 }, owner);
    assert.equal(re.status, 200);

    const r = estimate(engine, ai.token, { area: 128 });
    assert.equal(r.status, 200);
    const est = r.body.data.estimate;
    assert.equal(est.tierKey, tier);
    assert.equal(est.unitPrice, unitPriceInitial);
    assert.equal(est.amountTotal, expected, `${tier}: ${unitPriceInitial} × 128`);
    assert.equal(est.amountTotal, unitPriceInitial * 128);
    const sum = est.segments.basic + est.segments.material + est.segments.labor + est.segments.other;
    assert.equal(sum, est.amountTotal, '四段之和必须恒等于初估总额');
  }
  // 初估不改状态、不改档位（定档才是状态推进的那一步）
  assert.equal(winOf(engine).status, 'NEGOTIATING');
  assert.equal(winOf(engine).tierKey, 'luxury');
});

/* ==========================================================================
 * 端点二 · iterations（屏 31）
 * ========================================================================== */

test('iterations / 四方各成功一次且 byRole 正确；供应商/施工/监理/他组账号 403', () => {
  const engine = makeEngine();
  decideTier(engine, { tier: 'standard', area: 128 });

  const expectRoles = [
    ['own001', 'OWNER'],
    ['des001', 'DESIGN'],
    ['pma001', 'PROJECT_ADMIN'],
    ['aib001', 'AI_BUDGET'],
    ['admin', 'ADMIN'],
  ];
  let i = 0;
  for (const [name, role] of expectRoles) {
    i += 1;
    const { token } = mint(engine, name, { uniqueToken: true });
    const r = iterate(engine, token, { unitPrice: 1000 - i * 10, note: `第 ${i} 轮：按 ${role} 意见调整` });
    assert.equal(r.status, 200, `${role} 应可提交迭代：${JSON.stringify(r.body).slice(0, 160)}`);
    assert.equal(r.body.data.round, i);
    assert.equal(r.body.data.iterations.length, i);
    assert.equal(r.body.data.iterations[i - 1].byRole, role);
    assert.equal(r.body.data.iterations[i - 1].round, i);
  }

  // 四方之外的组内成员与「他组同角色」都不许进
  for (const name of ['mat001', 'con001', 'sup001', 'aid001', 'own009', 'aib002']) {
    const { token, acc } = mint(engine, name, { uniqueToken: true });
    const denied = iterate(engine, token, { unitPrice: 900, note: '越权尝试' });
    assert.equal(denied.status, 403, `${acc.username}(${acc.role}) 不应能提交迭代`);
    assert.equal(denied.body.errCode, 'ITERATION_FORBIDDEN');
  }
  assert.equal(winOf(engine).iterations.length, 5, '被拒请求不得写入任何轮次');
});

test('iterations / 参数与前置：未定档 409、note 缺失 400、unitPrice 非法 400、窗口不存在 404', () => {
  const engine = makeEngine();
  const ai = mint(engine, 'aib001', { uniqueToken: true });

  // 窗口不存在（未定档 → 三窗口未创建）
  const noWin = iterate(engine, ai.token, { unitPrice: 900, note: '先提一版' });
  assert.equal(noWin.status, 404);
  assert.equal(noWin.body.errCode, 'WINDOW_NOT_FOUND');

  // 窗口在但未定档
  ensureWindow(engine.d, 'PG-001', 'eng_budget');
  const noTier = iterate(engine, ai.token, { unitPrice: 900, note: '先提一版' });
  assert.equal(noTier.status, 409);
  assert.equal(noTier.body.errCode, 'TIER_NOT_SET');
  assert.equal(winOf(engine).iterations, undefined, '未定档不得写入轮次');

  decideTier(engine, { tier: 'standard', area: 128 });

  // unitPrice 非法
  for (const bad of [0, -1, 'abc', null, undefined]) {
    const body = bad === undefined ? { note: '缺单价' } : { unitPrice: bad, note: '单价非法' };
    const r = iterate(engine, ai.token, body);
    assert.equal(r.status, 400, `unitPrice=${JSON.stringify(bad)} 应 400`);
    assert.equal(r.body.errCode, 'INVALID_UNIT_PRICE');
  }

  // note 缺失 / 太短
  for (const note of [undefined, '', '  ', '改']) {
    const body = note === undefined ? { unitPrice: 950 } : { unitPrice: 950, note };
    const r = iterate(engine, ai.token, body);
    assert.equal(r.status, 400, `note=${JSON.stringify(note)} 应 400`);
    assert.equal(r.body.errCode, 'NOTE_REQUIRED');
  }
  assert.ok(!winOf(engine).iterations || winOf(engine).iterations.length === 0);
});

test('iterations / 连提 3 轮：round 为 1/2/3，窗口 status 与生效 amountTotal 完全不变', () => {
  const engine = makeEngine();
  const owner = decideTier(engine, { tier: 'standard', area: 128 });

  const before = engRow(engine, owner);
  assert.equal(before.amountTotal, 117760, '目标单价 920 × 128（生效金额）');
  assert.equal(before.status, 'NEGOTIATING');
  assert.equal(before.amountBasis, 'measured');
  const statusBefore = winOf(engine).status;
  const tierBefore = winOf(engine).tierKey;
  const estimateBefore = winOf(engine).estimate;

  const actors = ['own001', 'des001', 'pma001'];
  const prices = [1000, 940, 960];
  for (let k = 0; k < 3; k += 1) {
    const { token } = mint(engine, actors[k], { uniqueToken: true });
    const r = iterate(engine, token, { unitPrice: prices[k], note: `第 ${k + 1} 轮：压到 ${prices[k]} 元/㎡` });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.round, k + 1);
  }

  const w = winOf(engine);
  assert.equal(w.iterations.length, 3);
  assert.deepEqual(w.iterations.map((x) => x.round), [1, 2, 3], '轮次必须 1/2/3 连续，不改写历史');
  assert.deepEqual(w.iterations.map((x) => x.unitPrice), prices);
  assert.deepEqual(w.iterations.map((x) => x.amountTotal), prices.map((p) => Math.round(p * 128)));

  // 迭代不改状态、不改档位、不改生效金额、不去碰 estimate（目标价是档位常量算出来的，不是迭代产物）
  assert.equal(w.status, statusBefore);
  assert.equal(w.tierKey, tierBefore);
  assert.equal(w.estimate, estimateBefore, '迭代不得写入 w.estimate');

  const after = engRow(engine, owner);
  assert.equal(after.amountTotal, 117760, '迭代不得改变生效金额');
  assert.equal(after.status, statusBefore);
  assert.equal(after.tierKey, tierBefore);

  const entries = engine.d.audit.filter((a) => a.action === 'BUDGET_ITERATION');
  assert.equal(entries.length, 3);
  const detail = JSON.parse(entries[2].detail);
  assert.deepEqual(detail, {
    windowId: 'bw-PG-001-eng_budget',
    groupCode: 'PG-001',
    windowType: 'eng_budget',
    round: 3,
    unitPrice: 960,
    amountTotal: Math.round(960 * 128),
    byRole: 'PROJECT_ADMIN',
  });
});

test('iterations / Idempotency-Key 重放：返回同一轮，不产生第 4 轮、不新增审计', () => {
  const engine = makeEngine();
  decideTier(engine, { tier: 'standard', area: 128 });
  const ai = mint(engine, 'aib001', { uniqueToken: true });

  iterate(engine, ai.token, { unitPrice: 1000, note: '第 1 轮：初版' });
  iterate(engine, ai.token, { unitPrice: 980, note: '第 2 轮：微调' });

  const key = 'idem-iter-round-3';
  const payload = { unitPrice: 950, note: '第 3 轮：业主压价' };
  const first = iterate(engine, ai.token, payload, { headers: { 'idempotency-key': key } });
  assert.equal(first.status, 200);
  assert.equal(first.body.data.round, 3);
  assert.equal(first.body.data.iterations.length, 3);

  const replay = iterate(engine, ai.token, payload, { headers: { 'idempotency-key': key } });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.data.round, 3, '重放必须返回同一轮');
  assert.equal(replay.body.data.iterations.length, 3, '重放不得追加第 4 轮');
  assert.equal(replay.body.idempotencyReplay, true);

  assert.equal(winOf(engine).iterations.length, 3);
  assert.equal(auditCount(engine, 'BUDGET_ITERATION'), 3, '重放不得新增审计');

  // 不换 key 再提一次 = 真实第 4 轮（同一人提两次就是两轮，不按内容去重）
  const fourth = iterate(engine, ai.token, payload);
  assert.equal(fourth.body.data.round, 4);
  assert.equal(winOf(engine).iterations.length, 4);
});

test('守卫：窗口已确认后不能再重算初估、也不能再提新方案（409 WINDOW_LOCKED）', () => {
  const engine = makeEngine();
  const ownTok = decideTier(engine, { tier: 'standard', area: 128 });
  const aib = mint(engine, 'aib001', { uniqueToken: true });
  const des = mint(engine, 'des001', { uniqueToken: true });

  // 未确认前都能做
  assert.equal(estimate(engine, aib.token, {}).status, 200, '前置：NEGOTIATING 下可初估');
  assert.equal(iterate(engine, ownTok, { unitPrice: 940, note: '业主希望下调单价' }).status, 200,
    '前置：NEGOTIATING 下可提方案');

  // 把窗口推成 CONFIRMED（直接改状态，避免依赖出稿+四步签的整条链路）
  const w = winOf(engine);
  w.status = 'CONFIRMED';

  // 已确认后：初估和迭代都必须被挡
  // 理由：业主已经认了这个金额并出了预算书，此时再算初估/再提方案，
  // 屏 30 会显示与屏 32 生效金额不同的数字，用户无从判断哪个作数。
  const e1 = estimate(engine, aib.token, {});
  assert.equal(e1.status, 409, 'CONFIRMED 后初估应 409');
  assert.equal(e1.body.errCode, 'WINDOW_LOCKED');
  assert.match(e1.body.message, /重议/, '错误信息要指出补救路径（走重议）');

  const e2 = iterate(engine, ownTok, { unitPrice: 900, note: '已确认还想改' });
  assert.equal(e2.status, 409, 'CONFIRMED 后迭代应 409');
  assert.equal(e2.body.errCode, 'WINDOW_LOCKED');

  // 三个终态都要挡
  for (const st of ['SPLIT', 'LOCKED']) {
    w.status = st;
    assert.equal(estimate(engine, aib.token, {}).status, 409, `${st} 后初估应 409`);
    assert.equal(iterate(engine, ownTok, { unitPrice: 900, note: '再试一次' }).status, 409, `${st} 后迭代应 409`);
  }

  // 重议回 NEGOTIATING 后恢复可用（这是错误信息里承诺的补救路径，必须真的通）
  w.status = 'NEGOTIATING';
  assert.equal(estimate(engine, des.token, {}).status, 200, '回到 NEGOTIATING 后应恢复可初估');
  assert.equal(iterate(engine, ownTok, { unitPrice: 950, note: '重议后再提' }).status, 200,
    '回到 NEGOTIATING 后应恢复可提方案');
});
