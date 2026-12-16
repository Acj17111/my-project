/**
 * 屏 22 · AI 调用记录契约测试
 *
 * 口径由用户裁定：**一次 AI 动作 = 一次调用**（五类动作：初估 / 方案迭代 / 出稿 / 清单拆分 /
 * 清单撤回，见 engine.js 的 AGENT_CALL_ACTIONS；旧口径只记初估，M 组用例锁住新扩的四类）。
 * 埋点位置：estimate / iterations / POST books / split / unsplit 五条**成功**路径。
 * 读取位置：GET /api/v2/agents/actions（逐条）/ GET /api/v2/agents（weekCalls 汇总）。
 *
 * 本文件锁住六组最容易走偏的口径：
 *  R1 只记**成功**：停组 / 无权限 / 未定档 / 面积非法等失败路径一条都不许落。
 *  R2 `changed:false` 也记：AI 又算了一遍就是一次真实调用；审计 BUDGET_ESTIMATE
 *     按内容去重（防刷屏），调用记录按次数如实计 —— 两者**故意不同步**。
 *  R3 **agentId 是执行者，不是触发者**：设计提资 / 管理员代触发时，触发者存
 *     triggeredBy，执行者必须是本组 aiBudgetIds 席位上的 AI 预算员。席位空缺
 *     记 null（计入 unattributed），绝不拿触发者顶替。
 *  R4 Idempotency-Key 重放由引擎层短路，不重复落记录；跨引擎实例要靠
 *     countersV2 自愈保证主键不重发。
 *  R5 「本周」复用 weekWindowOf 的 UTC 周一周边界，不另造一套算法；
 *     跨周记录不进本周统计，但仍留在全时段动作记录里。
 *  R6 名册端点的既有契约不回退：summary 仍是 4 个键、权限门禁不变、
 *     POST /agents/{id}/confirm 仍自然 404。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { OpsEngine } from '../shared/engine.js';

import { mint, makeClockEngine } from './helpers_v2.mjs';
const NOW = '2026-12-06T10:00:00.000Z';          // 周日；所属周起点 2026-11-30（周一）
const NOW_EXPIRES = '2099-01-01T00:00:00.000Z';   // mint 用：必须晚于 NOW，否则 principal() 判过期
const LAST_WEEK = '2026-11-29T10:00:00.000Z';    // 上周日；所属周起点 2026-11-23
const WEEK_START = '2026-11-30T00:00:00.000Z';
const TMP_DIRS = [];

/**
 * 每个用例一个独立引擎；clock 可在用例内推进，用来造跨周 / 倒序数据。
 * 2026-12-11 收口：实际构造走 helpers_v2.makeClockEngine，
 * 本地只保留两个默认值（前缀 + 起始时刻）。
 */
function makeEngine(startNow = NOW) {
  return makeClockEngine('agent_calls_v2_', startNow, (d) => TMP_DIRS.push(d));
}


function req(engine, method, p, body, token, opts = {}) {
  return engine.request({
    method, path: p, body: body || {}, query: opts.query || {},
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(opts.headers || {}),
    },
  });
}

/** 定档：estimate 的前置。默认 PG-001 / standard */
function tier(engine, token, code = 'PG-001') {
  return req(engine, 'POST', `/api/v2/budget/window/${code}/tier`, { tierKey: 'standard' }, token);
}

/** 发起一次初估。面积显式传，避开「窗口面积为空」的 INVALID_AREA 前置 */
function estimate(engine, token, opts = {}) {
  const code = opts.code || 'PG-001';
  return req(engine, 'POST', `/api/v2/budget/window/${code}/estimate`,
    opts.body === undefined ? { area: 100 } : opts.body, token, opts);
}

/** 从零搭一个「已定档、可初估」的上下文 */
function ready(opts = {}) {
  const h = makeEngine(opts.now || NOW);
  const owner = mint(h.engine, opts.owner || 'own001', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const design = mint(h.engine, opts.design || 'des001', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const ai = mint(h.engine, 'aib001', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const admin = mint(h.engine, 'admin', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const t = tier(h.engine, owner.token, opts.code || 'PG-001');
  assert.equal(t.status, 200, `定档前置失败：${JSON.stringify(t.body).slice(0, 200)}`);
  return { ...h, owner, design, ai, admin };
}

const actions = (engine, token, query) =>
  req(engine, 'GET', '/api/v2/agents/actions', {}, token, { query: query || {} });
const roster = (engine, token, query) =>
  req(engine, 'GET', '/api/v2/agents', {}, token, { query: query || {} });
const auditCount = (engine, action) => engine.d.audit.filter((a) => a.action === action).length;

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

/* ==========================================================================
 * 一、初始状态：有集合、有口径说明，但没有编造出来的记录
 * ======================================================================== */

test('初始 · agentCalls 惰性集合存在且为空；actions 回空集 + 口径说明（不再说「未建模」）', () => {
  const { engine, owner } = ready();
  assert.ok(Array.isArray(engine.d.agentCalls), 'agentCalls 必须是已初始化的数组');
  assert.equal(engine.d.agentCalls.length, 0);

  const r = actions(engine, owner.token);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.items, []);
  assert.equal(r.body.data.total, 0);
  assert.match(r.body.data.note, /一次 AI 初估/);
  assert.equal(/尚未建模/.test(r.body.data.note), false, '调用记录已建模，note 不能再写未建模');
});

test('初始 · /agents 的 weekCalls 归零、notModeled 缩为两项、summary 仍是 4 键', () => {
  const { engine, owner } = ready();
  const d = roster(engine, owner.token).body.data;

  assert.equal(d.weekCalls.total, 0);
  assert.equal(d.weekCalls.weekStartsAt, WEEK_START);
  assert.deepEqual(d.weekCalls.byAgent, {});
  assert.equal(d.weekCalls.unattributed, 0);
  assert.deepEqual(d.notModeled, ['自动反馈率', '待确认建议'], '「调用记录」已建模，必须从 notModeled 摘掉');
  // 名册本身不许被这次改动带出编造的键
  assert.deepEqual(Object.keys(d.summary).sort(), ['byRole', 'groupsWithSeat', 'total', 'totalSeatSlots']);
  for (const it of d.items) assert.equal(it.weekCalls, 0);
});

/* ==========================================================================
 * 二、R1 失败路径一条都不记
 * ======================================================================== */

test('R1 · 无权限（CONTRACTOR）发起初估 → 403 且不落记录', () => {
  const { engine } = ready();
  const con = mint(engine, 'con001', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const r = estimate(engine, con.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'ESTIMATE_FORBIDDEN');
  assert.equal(engine.d.agentCalls.length, 0);
});

test('R1 · 未定档 → 失败且不落记录（连窗口都没有时同样不记）', () => {
  const h = makeEngine();
  const owner = mint(h.engine, 'own001', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const design = mint(h.engine, 'des001', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const r = estimate(h.engine, design.token);
  assert.ok(r.status >= 400, `预期失败，实际 ${r.status}`);
  assert.equal(h.engine.d.agentCalls.length, 0, 'AI 没算成，就不能占一格调用次数');
  // 顺带确认定档端点本身不产生调用记录
  assert.equal(tier(h.engine, owner.token).status, 200);
  assert.equal(h.engine.d.agentCalls.length, 0, '定档是业主的状态推进，不是 AI 调用');
});

test('R1 · 面积非法（INVALID_AREA）→ 400 且不落记录', () => {
  const { engine, design } = ready();
  const r = estimate(engine, design.token, { body: { area: 0 } });
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'INVALID_AREA');
  assert.equal(engine.d.agentCalls.length, 0);
});

/* ==========================================================================
 * 三、R2 / R3 成功埋点：口径、字段、执行者
 * ======================================================================== */

test('R3 · DESIGN 提资触发：agentId 是本组 AI 预算员，不是触发者', () => {
  const { engine, design } = ready();
  const r = estimate(engine, design.token);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  assert.equal(r.body.data.changed, true);

  assert.equal(engine.d.agentCalls.length, 1);
  const c = engine.d.agentCalls[0];
  assert.equal(c.agentId, 'gacct-aib-001', 'PG-001 的 AI 预算席位是 aib-001');
  assert.equal(c.agentCode, 'AIB-001');
  assert.equal(c.agentRole, 'AI_BUDGET');
  assert.equal(c.triggeredBy, design.acc.id, '触发者单独存，不覆盖执行者');
  assert.equal(c.triggeredByRole, 'DESIGN');
  assert.notEqual(c.agentId, c.triggeredBy, '执行者与触发者绝不能是同一个字段');
});

test('R2/R3 · 记录字段完整、action 与审计同名、result 是本次初估的真实结果', () => {
  const { engine, design } = ready();
  estimate(engine, design.token);
  const c = engine.d.agentCalls[0];

  assert.deepEqual(Object.keys(c).sort(), [
    'action', 'actionLabel', 'agentCode', 'agentId', 'agentName', 'agentRole',
    'at', 'id', 'projectId', 'result', 'traceId', 'triggeredBy', 'triggeredByRole',
  ].sort(), '字段集合固定，防将来整行透传内部字段');
  assert.match(c.id, /^acall-\d+$/);
  assert.equal(c.action, 'BUDGET_ESTIMATE');
  assert.equal(c.actionLabel, 'AI 初估');
  assert.equal(c.projectId, 'PG-001');
  assert.equal(c.at, NOW);
  assert.ok(String(c.traceId).startsWith('tr-'));
  assert.deepEqual(c.result, {
    changed: true, amountTotal: 98000, tierKey: 'standard', area: 100,
  });
});

test('R2 · changed:false 也记一次；审计按内容去重只留 1 条（两者故意不同步）', () => {
  const { engine, design } = ready();
  const first = estimate(engine, design.token);
  const second = estimate(engine, design.token);
  assert.equal(first.body.data.changed, true);
  assert.equal(second.body.data.changed, false);

  assert.equal(engine.d.agentCalls.length, 2, '结果没变，AI 确实又算了一遍，那是真实调用');
  assert.equal(engine.d.agentCalls[1].result.changed, false);
  assert.equal(auditCount(engine, 'BUDGET_ESTIMATE'), 1,
    '审计按内容去重防刷屏；调用记录按次数如实计 —— 两条口径不能合并');
});

test('R2 · Idempotency-Key 重放不重复落记录（引擎层短路，不进路由）', () => {
  const { engine, design } = ready();
  const h = { 'idempotency-key': 'K-replay-1' };
  const a = estimate(engine, design.token, { headers: h });
  const b = estimate(engine, design.token, { headers: h });
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(b.body.idempotencyReplay, true);
  assert.equal(engine.d.agentCalls.length, 1, '重放是同一份成功结果的回放，不是新的调用');
});

test('R3 · AI_BUDGET 自己发起：执行者仍是本人（在席位里），触发角色为 AI_BUDGET', () => {
  const { engine, ai } = ready();
  const r = estimate(engine, ai.token);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const c = engine.d.agentCalls[0];
  assert.equal(c.agentId, 'gacct-aib-001');
  assert.equal(c.triggeredByRole, 'AI_BUDGET');
  assert.equal(c.triggeredBy, c.agentId, 'AI 自助时触发者与执行者恰好同为本人');
});

test('R3 · ADMIN 代触发：执行者仍是本组 AI，绝不记成管理员', () => {
  const { engine, admin } = ready();
  const r = estimate(engine, admin.token);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const c = engine.d.agentCalls[0];
  assert.equal(c.agentId, 'gacct-aib-001');
  assert.equal(c.triggeredBy, admin.acc.id);
  assert.equal(c.triggeredByRole, 'ADMIN');
  assert.notEqual(c.agentId, c.triggeredBy);
});

/* ==========================================================================
 * 四、GET /api/v2/agents/actions · 真实记录、过滤、倒序、门禁
 * ======================================================================== */

test('R5 · actions 按 at 倒序（同一时刻用 id 兜底，顺序稳定）', () => {
  const h = ready({ now: LAST_WEEK });
  estimate(h.engine, h.design.token);                    // 上周
  h.setClock('2026-12-06T09:00:00.000Z');
  estimate(h.engine, h.design.token);                    // 本周早
  h.setClock('2026-12-06T11:00:00.000Z');
  estimate(h.engine, h.design.token);                    // 本周晚

  const r = actions(h.engine, h.owner.token);
  assert.equal(r.status, 200);
  const items = r.body.data.items;
  assert.equal(items.length, 3);
  assert.equal(items[0].at, '2026-12-06T11:00:00.000Z');
  assert.equal(items[1].at, '2026-12-06T09:00:00.000Z');
  assert.equal(items[2].at, LAST_WEEK);
  assert.equal(r.body.data.total, 3);
  // 投影不许把内部字段带出来
  assert.deepEqual(Object.keys(items[0]).sort(), [
    'action', 'actionLabel', 'agentCode', 'agentId', 'agentName', 'agentRole',
    'at', 'id', 'projectId', 'result', 'traceId', 'triggeredBy', 'triggeredByRole',
  ].sort());
});

test('actions · ?agentId= 精确过滤，且不把别的智能体算进来', () => {
  const { engine, design, owner, admin } = ready();
  estimate(engine, design.token);                                   // PG-001 → aib-001
  const own2 = mint(engine, 'own002', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  assert.equal(tier(engine, own2.token, 'PG-002').status, 200);
  assert.equal(estimate(engine, admin.token, { code: 'PG-002' }).status, 200); // PG-002 → aib-002

  const a1 = actions(engine, owner.token, { agentId: 'gacct-aib-001' });
  assert.equal(a1.body.data.total, 1);
  assert.equal(a1.body.data.items[0].agentCode, 'AIB-001');
  const a2 = actions(engine, owner.token, { agentId: 'gacct-aib-002' });
  assert.equal(a2.body.data.total, 1);
  assert.equal(a2.body.data.items[0].agentCode, 'AIB-002');
  assert.equal(actions(engine, owner.token, { agentId: 'gacct-aib-999' }).body.data.total, 0);
});

test('actions · ?projectId= 过滤兼容组 id，非法上下文 400 SCOPE_REQUIRED', () => {
  const { engine, design, owner, admin } = ready();
  estimate(engine, design.token);
  const own2 = mint(engine, 'own002', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  tier(engine, own2.token, 'PG-002');
  estimate(engine, admin.token, { code: 'PG-002' });

  assert.equal(actions(engine, owner.token, { projectId: 'PG-001' }).body.data.total, 1);
  assert.equal(actions(engine, owner.token, { projectId: 'grp-001' }).body.data.total, 1,
    'grp-001 与 PG-001 同解，与 /agents 的 ?projectId= 同一口径');
  assert.equal(actions(engine, owner.token, { projectId: 'PG-002' }).body.data.total, 1);
  const bad = actions(engine, owner.token, { projectId: 'PG-999' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.errCode, 'SCOPE_REQUIRED');
});

test('R6 · actions 权限门禁不变：OWNER 200 / DESIGN 403 / 未登录 401', () => {
  const { engine, owner, design } = ready();
  assert.equal(actions(engine, owner.token).status, 200);
  const denied = actions(engine, design.token);
  assert.equal(denied.status, 403);
  assert.equal(denied.body.errCode, 'PERMISSION_DENIED');
  const anon = actions(engine, null);
  assert.equal(anon.status, 401);
  assert.equal(anon.body.errCode, 'AUTH_REQUIRED');
});

/* ==========================================================================
 * 五、R5 本周统计 · 周界、逐 agent、跨周
 * ======================================================================== */

test('R5 · weekCalls 统计与逐条 weekCalls 自洽，周界是 UTC 周一', () => {
  const { engine, design, owner } = ready();
  estimate(engine, design.token);
  estimate(engine, design.token);
  estimate(engine, design.token);

  const d = roster(engine, owner.token).body.data;
  assert.equal(d.weekCalls.weekStartsAt, WEEK_START);
  assert.equal(d.weekCalls.total, 3);
  assert.deepEqual(d.weekCalls.byAgent, { 'gacct-aib-001': 3 });
  assert.equal(d.weekCalls.unattributed, 0);
  assert.equal(d.items.find((x) => x.code === 'AIB-001').weekCalls, 3);
  assert.equal(d.items.find((x) => x.code === 'AIB-002').weekCalls, 0,
    '没被调用过的智能体就是 0，不摊薄、不平均');
  // 汇总与逐条必须来自同一份数据，不能各算各的
  const sum = d.items.reduce((a, it) => a + it.weekCalls, 0);
  assert.equal(sum, d.weekCalls.total);
});

test('R5 · 跨周记录不进本周统计，但仍留在全时段动作记录里', () => {
  const h = ready({ now: LAST_WEEK });
  estimate(h.engine, h.design.token);
  h.setClock(NOW);
  estimate(h.engine, h.design.token);

  const d = roster(h.engine, h.owner.token).body.data;
  assert.equal(d.weekCalls.weekStartsAt, WEEK_START);
  assert.equal(d.weekCalls.total, 1, '上周那次不算进本周');
  assert.equal(d.weekCalls.byAgent['gacct-aib-001'], 1);
  assert.equal(actions(h.engine, h.owner.token).body.data.total, 2,
    '动作记录是全时段，不按周裁剪');
});

/* ==========================================================================
 * 六、R3 席位空缺 / R4 持久化 / R6 未实现端点
 * ======================================================================== */

test('R3 · 本组 AI 预算席位空缺：记 null + unattributed，绝不拿触发者顶替', () => {
  const { engine, design, owner } = ready();
  const dm = engine.d.designatedMembers.find((x) => x.groupCode === 'PG-001');
  assert.ok(dm);
  dm.aiBudgetIds = [];                       // 手工模拟席位空缺（真实运维可能发生）
  engine.buildRuntimeIndex();

  const r = estimate(engine, design.token);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const c = engine.d.agentCalls[0];
  assert.equal(c.agentId, null);
  assert.equal(c.agentCode, null);
  assert.equal(c.agentName, null);
  assert.notEqual(c.agentId, c.triggeredBy, '席位空了也不能把 DESIGN 当成执行者');

  const d = roster(engine, owner.token).body.data;
  assert.equal(d.weekCalls.total, 1, '调用真实发生过，次数不能因为无主就抹掉');
  assert.equal(d.weekCalls.unattributed, 1);
  assert.deepEqual(d.weekCalls.byAgent, {});
});

test('R4 · 落盘后重建引擎：记录仍在，且主键不重发（countersV2 自愈生效）', () => {
  const h = ready();
  estimate(h.engine, h.design.token);
  assert.equal(h.engine.d.agentCalls.length, 1);

  const engine2 = new OpsEngine({ dataDir: h.dir, now: () => NOW });
  assert.equal(engine2.d.agentCalls.length, 1, '重启后调用记录不能凭空消失');
  const owner2 = mint(engine2, 'own001', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  assert.equal(actions(engine2, owner2.token).body.data.total, 1);
  assert.equal(roster(engine2, owner2.token).body.data.weekCalls.total, 1);

  const design2 = mint(engine2, 'des001', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  assert.equal(estimate(engine2, design2.token).status, 200);
  const ids = engine2.d.agentCalls.map((x) => x.id);
  assert.equal(new Set(ids).size, 2, 'acall 计数器必须注册进 V2_COUNTER_COLLECTIONS，否则重启会从 001 重发撞主键');
  assert.notEqual(ids[0], ids[1]);
});

test('R6 · POST /agents/{id}/confirm 仍自然 404（没有「建议」概念，不因本次改动多出分支）', () => {
  const { engine, owner } = ready();
  const r = req(engine, 'POST', '/api/v2/agents/gacct-aib-001/confirm', {}, owner.token);
  assert.equal(r.status, 404);
  assert.equal(r.body.errCode, 'NOT_FOUND');
});

/* ==========================================================================
 * 七、M 组 · 多动作埋点（P2-1 / P2-2 / P2-3）
 *
 * 旧实现只有一个常量 AGENT_CALL_ACTION = 'BUDGET_ESTIMATE'，四类动作里只有初估落库，
 * 屏 22 的「本周调用」把「出了一版稿」和「按了下初估」算成同一件事。
 * 这一组锁住扩成多动作后的四件事：
 *   ① 出稿 / 拆分 / 迭代各自落一条记录，action 与 actionLabel 对得上；
 *   ② 拆分记的是**整档总额**，不是任何一张清单的金额（口径与 lock 归档一致）；
 *   ③ 拆分幂等重复调用**不**新增记录（那是纯读返回，AI 没执行新动作）；
 *   ④ byAction 恒含四个键（值为 0 也给），且分项之和 === total；脏数据必须被计数而不是静默跳过。
 * ======================================================================== */

/** 建一本 CONFIRMED 的书：出稿（AI）→ 设计复核 → 项管审核 → 业主确认 */
function confirmedBook(h, area = 128) {
  const created = req(h.engine, 'POST', '/api/v2/budget/books',
    { projectId: 'PG-001', windowType: 'eng_budget', area }, h.ai.token);
  assert.equal(created.status, 200, `出稿失败：${JSON.stringify(created.body).slice(0, 200)}`);
  const book = created.body.data.book;
  const pma = mint(h.engine, 'pma001', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  const steps = [['design', h.design.token], ['manager', pma.token], ['owner', h.owner.token]];
  for (const [step, token] of steps) {
    const a = req(h.engine, 'POST', `/api/v2/budget/books/${book.id}/approve`, { step }, token);
    assert.equal(a.status, 200, `approve ${step} 失败：${JSON.stringify(a.body).slice(0, 200)}`);
  }
  return book;
}

const iterate = (h, token, body = {}) =>
  req(h.engine, 'POST', '/api/v2/budget/window/PG-001/iterations', body, token);
const splitBook = (h, id, token) =>
  req(h.engine, 'POST', `/api/v2/budget/books/${id}/split`, {}, token);
const unsplitBook = (h, id, token) =>
  req(h.engine, 'POST', `/api/v2/budget/books/${id}/unsplit`, {}, token);

test('M1 · 出稿落一条 BUDGET_BOOK_CREATE，执行者=出稿人，金额=整档总额', () => {
  const h = ready();
  const book = confirmedBook(h);

  const calls = h.engine.d.agentCalls;
  assert.equal(calls.length, 1, '出稿必须落一条调用记录（旧实现这里是 0 条）');
  const c = calls[0];
  assert.equal(c.action, 'BUDGET_BOOK_CREATE');
  assert.equal(c.actionLabel, '预算书出稿');
  // 出稿端点只放行本组席位 AI 或 ADMIN，故执行者直接用 ctx.p.userId —— 这里正是席位 AI
  assert.equal(c.agentId, h.ai.acc.id);
  assert.equal(c.agentRole, 'AI_BUDGET');
  assert.equal(c.triggeredBy, h.ai.acc.id);
  assert.equal(c.result.changed, true);
  assert.equal(c.result.amountTotal, 117760, '920（目标单价）× 128');
  assert.equal(c.result.tierKey, 'standard');
  assert.equal(c.result.area, 128);
  assert.equal(c.projectId, 'PG-001');
  assert.equal(c.at, NOW);
  // 审计与调用记录各写各的：动作名不同（BUDGET_BOOK_CREATED vs BUDGET_BOOK_CREATE）
  assert.equal(auditCount(h.engine, 'BUDGET_BOOK_CREATED'), 1);
  assert.equal(book.amountTotal, 117760);
});

test('M2 · 拆分落一条 BUDGET_BOOK_SPLIT，金额是整档总额而不是任一张清单', () => {
  const h = ready();
  const book = confirmedBook(h);
  const before = h.engine.d.agentCalls.length;      // 出稿那条

  const r = splitBook(h, book.id, h.ai.token);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  assert.equal(r.body.data.changed, true);

  const calls = h.engine.d.agentCalls;
  assert.equal(calls.length, before + 1, '拆分是新增动作，必须多一条记录');
  const c = calls[calls.length - 1];
  assert.equal(c.action, 'BUDGET_BOOK_SPLIT');
  assert.equal(c.actionLabel, '清单拆分');
  assert.equal(c.agentId, h.ai.acc.id);
  assert.equal(c.result.amountTotal, 117760, '整档总额：与 book.split.amountTotal、lock 归档同口径');
  // 三张清单金额（58880 / 50637 / 8243）任一个出现都说明记错了口径
  for (const wrong of [58880, 50637, 8243]) {
    assert.notEqual(c.result.amountTotal, wrong, '不能记成某一张清单的金额');
  }
  assert.equal(c.result.tierKey, 'standard');
  assert.equal(c.result.area, 128);
  assert.equal(auditCount(h.engine, 'BUDGET_BOOK_SPLIT'), 1);
});

test('M3 · 拆分幂等重复调用不新增调用记录（纯读返回，AI 没执行新动作）', () => {
  const h = ready();
  const book = confirmedBook(h);
  splitBook(h, book.id, h.ai.token);
  const afterFirst = h.engine.d.agentCalls.length;

  const again = splitBook(h, book.id, h.ai.token);
  assert.equal(again.status, 200);
  assert.equal(again.body.data.changed, false, '第二次是幂等返回');
  assert.equal(h.engine.d.agentCalls.length, afterFirst,
    '幂等分支只是再问一次结果，记一条就是虚报工作量');
  assert.equal(auditCount(h.engine, 'BUDGET_BOOK_SPLIT'), 1, '审计也不许跟着刷');

  // 三清单的 sentQuoteIds 不被重建覆盖 —— 这条幂等分支同时是「已发出清单」的保护
  const L = h.engine.d.budgetBooks.find((b) => b.id === book.id).split.lists;
  L.material.sentQuoteIds = ['q-1'];
  splitBook(h, book.id, h.ai.token);
  assert.deepEqual(h.engine.d.budgetBooks.find((b) => b.id === book.id).split.lists.material.sentQuoteIds,
    ['q-1'], '重复 split 绝不能重建 lists，否则已发出的清单会被清空');
});

test('M4 · 方案迭代落一条 BUDGET_ITERATION；执行者是本组席位 AI，不是提交人', () => {
  const h = ready();
  // 由业主改口：触发者是 OWNER，但真正做方案的是本组 aiBudgetIds 席位上的 AI
  const r = iterate(h, h.owner.token, { unitPrice: 900, note: '业主改口：按 900 元/㎡ 重谈' });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));

  const calls = h.engine.d.agentCalls;
  assert.equal(calls.length, 1, '迭代必须落一条调用记录（旧实现这里是 0 条）');
  const c = calls[0];
  assert.equal(c.action, 'BUDGET_ITERATION');
  assert.equal(c.actionLabel, '方案迭代');
  assert.equal(c.agentId, 'gacct-aib-001', '执行者是席位 AI');
  assert.equal(c.agentRole, 'AI_BUDGET');
  assert.equal(c.triggeredBy, h.owner.acc.id, '触发者单独存');
  assert.equal(c.triggeredByRole, 'OWNER');
  assert.notEqual(c.agentId, c.triggeredBy);
  assert.equal(c.result.changed, true);
  // 窗口未实测面积 → 迭代退回该档 baseArea 128；金额是本轮迭代金额，不是窗口生效金额
  assert.equal(c.result.amountTotal, 115200, '900 × 128');
  assert.equal(c.result.tierKey, 'standard');
  assert.equal(c.result.area, 128);
  assert.equal(auditCount(h.engine, 'BUDGET_ITERATION'), 1);
});

test('M5 · weekCalls.byAction 恒含全部动作键（值为 0 也给），分项之和 === total', () => {
  const h = ready();
  const empty = roster(h.engine, h.owner.token).body.data.weekCalls;
  // 键集合必须与 AGENT_CALL_ACTIONS 一一对应：新增动作键时这里要同步加，
  // 否则屏 22 的 byAction 会缺一项而前端无从得知。
  assert.deepEqual(Object.keys(empty.byAction).sort(), [
    'BUDGET_BOOK_CREATE', 'BUDGET_BOOK_SPLIT', 'BUDGET_BOOK_UNSPLIT',
    'BUDGET_ESTIMATE', 'BUDGET_ITERATION',
  ], '键集合必须稳定，否则屏 22 前端得自己补零');
  assert.deepEqual(empty.byAction, {
    BUDGET_ESTIMATE: 0, BUDGET_ITERATION: 0, BUDGET_BOOK_CREATE: 0,
    BUDGET_BOOK_SPLIT: 0, BUDGET_BOOK_UNSPLIT: 0,
  });
  // byActionLabels 必须与 byAction 同一键集合，且取自同一份动作名词表：
  // 屏 22 直接拿它渲染中文分项，前端不再另抄一份映射（避免两个真源）。
  assert.deepEqual(Object.keys(empty.byActionLabels || {}).sort(),
    Object.keys(empty.byAction).sort(),
    'byActionLabels 的键集合必须与 byAction 一一对应');
  assert.equal(empty.byActionLabels.BUDGET_ESTIMATE, 'AI 初估');
  assert.equal(empty.byActionLabels.BUDGET_BOOK_UNSPLIT, '清单撤回');

  // 四类动作各来一次（本组不撤回，故 BUDGET_BOOK_UNSPLIT 保持 0），分项与 total 必须自洽。
  // 顺序有讲究：split 会把窗口推到 SPLIT，而迭代/出稿都要求窗口在 NEGOTIATING，
  // 所以迭代必须排在拆分之前 —— 否则第四类动作会被 409 WINDOW_LOCKED 挡住，只剩三条。
  estimate(h.engine, h.design.token);
  const it = iterate(h, h.owner.token, { unitPrice: 900, note: '凑满四类动作' });
  assert.equal(it.status, 200, JSON.stringify(it.body).slice(0, 200));
  const book = confirmedBook(h);
  splitBook(h, book.id, h.ai.token);

  const wk = roster(h.engine, h.owner.token).body.data.weekCalls;
  assert.equal(wk.total, 4);
  assert.equal(wk.byAction.BUDGET_ESTIMATE, 1);
  assert.equal(wk.byAction.BUDGET_BOOK_CREATE, 1);
  assert.equal(wk.byAction.BUDGET_BOOK_SPLIT, 1);
  assert.equal(wk.byAction.BUDGET_ITERATION, 1);
  assert.equal(wk.byAction.BUDGET_BOOK_UNSPLIT, 0, '没撤回过就不能凭空出现撤回次数');
  const sum = Object.values(wk.byAction).reduce((a, n) => a + n, 0);
  assert.equal(sum, wk.total, '分项之和必须等于 total');
  assert.equal(wk.scanned, 4);
  assert.deepEqual(wk.skipped, { invalid: 0, beforeWeek: 0, malformed: 0 });
});

test('M6 · 手改数据造出的非法时间戳计入 skipped.invalid，空行单独计入 malformed', () => {
  const h = ready();
  estimate(h.engine, h.design.token);
  const seed = h.engine.d.agentCalls[0];
  // 手工塞三条脏数据，三种「不是本周正常记录」的原因各一条：
  h.engine.d.agentCalls.push({ ...seed, id: 'acall-bad-1', at: 'not-a-date' });  // 时间戳乱写
  h.engine.d.agentCalls.push({ ...seed, id: 'acall-old-1', at: LAST_WEEK });      // 上周，正常过滤
  h.engine.d.agentCalls.push(null);                                               // 记录本身坏了

  const wk = roster(h.engine, h.owner.token).body.data.weekCalls;
  assert.equal(wk.scanned, 4);
  assert.equal(wk.total, 1);
  assert.deepEqual(wk.skipped, { invalid: 1, beforeWeek: 1, malformed: 1 },
    '三种原因必须分开计数：invalid 是时间戳坏了（查数据）、beforeWeek 是正常过滤（别查）、'
    + 'malformed 是记录本身坏了（查集合怎么被写坏的）');
  assert.equal(wk.total + wk.skipped.invalid + wk.skipped.beforeWeek + wk.skipped.malformed,
    wk.scanned, 'scanned = total + invalid + beforeWeek + malformed，统计要能对账');
});

test('M7 · 金额/面积未传时记 null，不吞成 0（0 与「未知」在屏 22 上不是一回事）', () => {
  const h = ready();
  // 直接调写口，绕开端点：锁住 recordAgentCall 自身的 null 语义
  const ctx = { p: { userId: h.ai.acc.id, role: 'AI_BUDGET' }, traceId: 'tr-m7' };
  const row = h.engine.recordAgentCall(ctx, {
    groupCode: 'PG-001', agentId: h.ai.acc.id, changed: true,
    amountTotal: undefined, tierKey: 'standard', area: undefined, at: NOW,
  });
  assert.equal(row.result.amountTotal, null, 'Number(undefined) || 0 会把「未知」画成 ¥0');
  assert.equal(row.result.area, null);
  assert.equal(row.action, 'BUDGET_ESTIMATE', '不传 action 时按初估记，保持向后兼容');
  assert.equal(row.actionLabel, 'AI 初估');
  // 非有限数同样归 null
  const row2 = h.engine.recordAgentCall(ctx, {
    groupCode: 'PG-001', agentId: h.ai.acc.id, changed: true,
    amountTotal: NaN, tierKey: 'standard', area: Infinity, at: NOW,
  });
  assert.equal(row2.result.amountTotal, null);
  assert.equal(row2.result.area, null);
  // 合法 0 是真实值，必须保留（不能把「算出来是 0」也变成「未知」）
  const row3 = h.engine.recordAgentCall(ctx, {
    groupCode: 'PG-001', agentId: h.ai.acc.id, changed: true,
    amountTotal: 0, tierKey: 'standard', area: 0, at: NOW,
  });
  assert.equal(row3.result.amountTotal, 0);
  assert.equal(row3.result.area, 0);
  // 未知 action 走白名单兜底，不让 actionLabel 变 undefined
  const row4 = h.engine.recordAgentCall(ctx, {
    groupCode: 'PG-001', agentId: h.ai.acc.id, changed: true,
    amountTotal: 1, tierKey: 'standard', area: 1, at: NOW, action: 'BUDGET_UNKNOWN',
  });
  assert.equal(row4.action, 'BUDGET_ESTIMATE');
  assert.equal(row4.actionLabel, 'AI 初估');
  // 空串/纯空白/布尔：Number('') === 0、Number(true) === 1，不单独判就会被当成「值就是 0/1」
  for (const v of ['', '   ', true, false]) {
    const r = h.engine.recordAgentCall(ctx, {
      groupCode: 'PG-001', agentId: h.ai.acc.id, changed: true,
      amountTotal: v, tierKey: 'standard', area: v, at: NOW,
    });
    assert.equal(r.result.amountTotal, null, `amountTotal=${JSON.stringify(v)} 应视为未传`);
    assert.equal(r.result.area, null, `area=${JSON.stringify(v)} 应视为未传`);
  }
  // 但数值字符串是合法值，必须照常转换（别把空串修复做过头）
  const row5 = h.engine.recordAgentCall(ctx, {
    groupCode: 'PG-001', agentId: h.ai.acc.id, changed: true,
    amountTotal: '98000', tierKey: 'standard', area: '100', at: NOW,
  });
  assert.equal(row5.result.amountTotal, 98000);
  assert.equal(row5.result.area, 100);
});

test('M8 · ADMIN 代出稿/代拆分：agentId 仍是本组席位 AI，triggeredByRole 才是 ADMIN', () => {
  const h = ready();
  // 代出稿：管理员不在任何 aiBudgetIds 里，agentId 必须落回本组在任 AI
  const created = req(h.engine, 'POST', '/api/v2/budget/books',
    { projectId: 'PG-001', windowType: 'eng_budget', area: 128 }, h.admin.token);
  assert.equal(created.status, 200, JSON.stringify(created.body).slice(0, 200));
  const book = created.body.data.book;

  const c1 = h.engine.d.agentCalls[0];
  assert.equal(c1.action, 'BUDGET_BOOK_CREATE');
  assert.equal(c1.agentId, 'gacct-aib-001', '执行者是席位 AI，绝不是 usr-admin');
  assert.notEqual(c1.agentId, c1.triggeredBy, '执行者与触发者不可合并（与 R3 的 estimate 同一条契约）');
  assert.equal(c1.triggeredBy, h.admin.acc.id);
  assert.equal(c1.triggeredByRole, 'ADMIN', '「运维代出稿」由 triggeredByRole 表达，不靠污染 agentId');

  // 签名走到 CONFIRMED，再由 ADMIN 代拆分
  const pma = mint(h.engine, 'pma001', { now: NOW, expiresAt: NOW_EXPIRES, uniqueToken: true });
  for (const [step, token] of [['design', h.design.token], ['manager', pma.token], ['owner', h.owner.token]]) {
    assert.equal(req(h.engine, 'POST', `/api/v2/budget/books/${book.id}/approve`, { step }, token).status, 200,
      `approve ${step} 失败`);
  }
  const sp = req(h.engine, 'POST', `/api/v2/budget/books/${book.id}/split`, {}, h.admin.token);
  assert.equal(sp.status, 200, JSON.stringify(sp.body).slice(0, 200));
  const last = h.engine.d.agentCalls[h.engine.d.agentCalls.length - 1];
  assert.equal(last.action, 'BUDGET_BOOK_SPLIT');
  assert.equal(last.agentId, 'gacct-aib-001');
  assert.notEqual(last.agentId, h.admin.acc.id);
  assert.equal(last.triggeredByRole, 'ADMIN');

  // 名册侧证据：byAgent 里不许出现非 AI 的孤儿键，且逐条之和 === total
  const d = roster(h.engine, h.owner.token).body.data;
  assert.deepEqual(Object.keys(d.weekCalls.byAgent), ['gacct-aib-001'],
    'agentId 若记成 usr-admin，名册里查不到这个账号，byAgent 会多出孤儿键');
  assert.equal(d.weekCalls.unattributed, 0, 'ADMIN 代操作不是「席位空缺」，不该进 unattributed');
  assert.equal(d.weekCalls.byAction.BUDGET_BOOK_CREATE, 1);
  assert.equal(d.weekCalls.byAction.BUDGET_BOOK_SPLIT, 1);
  assert.equal(d.items.reduce((a, it) => a + it.weekCalls, 0), d.weekCalls.total,
    '名册逐条之和必须等于 total');
});

/* ==========================================================================
 * M9 · 撤回清单的埋点（#3）
 *
 * 【为什么必须补】split 一直落 agentCalls，unsplit 原来只写审计。
 * 「拆 → 撤 → 再拆」在屏 22 上会显示「清单拆分 ×2」，看不出中间撤回过一次 ——
 * 这不是少记一条日志的问题，是把**净新增的工作量**算多了。
 *
 * 同时锁住两条不能走偏的口径：
 *  ① 金额记整档总额，与 split 一致（撤回的是「拆分」这个动作，不是某张清单的金额）；
 *  ② 执行者仍是席位 AI，ADMIN 代撤记 triggeredByRole —— 与 M8 的拆分口径完全同构。
 * 另附失败路径不落记录（与 R1 同一条：只记成功）。
 * ======================================================================== */
test('M9 · 撤回清单落一条 BUDGET_BOOK_UNSPLIT；拆-撤-拆 记 2 拆 1 撤，不是 3 拆', () => {
  const h = ready();
  const book = confirmedBook(h);

  splitBook(h, book.id, h.ai.token);
  const beforeUnsplit = h.engine.d.agentCalls.length;   // 出稿 + 拆分

  const un = unsplitBook(h, book.id, h.ai.token);
  assert.equal(un.status, 200, JSON.stringify(un.body).slice(0, 200));
  assert.equal(un.body.data.changed, true);

  const calls = h.engine.d.agentCalls;
  assert.equal(calls.length, beforeUnsplit + 1, '撤回也是一次 AI 动作，必须落一条（旧实现这里是 0 条）');
  const c = calls[calls.length - 1];
  assert.equal(c.action, 'BUDGET_BOOK_UNSPLIT');
  assert.equal(c.actionLabel, '清单撤回');
  assert.equal(c.agentId, h.ai.acc.id, '执行者是席位 AI 本人');
  assert.equal(c.agentRole, 'AI_BUDGET');
  assert.equal(c.triggeredBy, h.ai.acc.id);
  assert.equal(c.result.changed, true);
  assert.equal(c.result.amountTotal, 117760, '与 split 同口径：记整档总额');
  for (const wrong of [58880, 50637, 8243]) {
    assert.notEqual(c.result.amountTotal, wrong, '不能记成某一张清单的金额');
  }
  assert.equal(c.result.tierKey, 'standard');
  assert.equal(c.result.area, 128, 'area 取窗口原值，缺面积时才是 null，绝不写 0');
  assert.equal(c.at, NOW);
  // 审计照旧写（两本账：audit 记操作流水，agentCalls 记 AI 工作量，故意不同步）
  assert.equal(auditCount(h.engine, 'BUDGET_BOOK_UNSPLIT'), 1);
  assert.equal(auditCount(h.engine, 'BUDGET_BOOK_SPLIT'), 1);

  // 失败路径不落记录：已经撤回过，再撤一次是 409，不能再记一条
  const beforeBad = h.engine.d.agentCalls.length;
  const bad = unsplitBook(h, book.id, h.ai.token);
  assert.equal(bad.status, 409);
  assert.equal(bad.body.errCode, 'BOOK_NOT_SPLIT');
  assert.equal(h.engine.d.agentCalls.length, beforeBad, '失败路径一条都不许落');

  // 再拆一次：拆-撤-拆 = 2 拆 + 1 撤（旧实现会算成 2 拆 0 撤，看着像两次净新增）
  assert.equal(splitBook(h, book.id, h.ai.token).status, 200);
  const wk = roster(h.engine, h.owner.token).body.data.weekCalls;
  assert.equal(wk.byAction.BUDGET_BOOK_SPLIT, 2);
  assert.equal(wk.byAction.BUDGET_BOOK_UNSPLIT, 1);
  assert.equal(wk.byAction.BUDGET_BOOK_CREATE, 1);
  assert.equal(wk.total, 4);
  assert.equal(Object.values(wk.byAction).reduce((a, n) => a + n, 0), wk.total, '分项之和 === total');

  // ADMIN 代撤：执行者仍是本组席位 AI，ADMIN 只体现在 triggeredByRole
  const un2 = unsplitBook(h, book.id, h.admin.token);
  assert.equal(un2.status, 200, JSON.stringify(un2.body).slice(0, 200));
  const c2 = h.engine.d.agentCalls[h.engine.d.agentCalls.length - 1];
  assert.equal(c2.action, 'BUDGET_BOOK_UNSPLIT');
  assert.equal(c2.agentId, 'gacct-aib-001', '执行者是席位 AI，绝不是 usr-admin');
  assert.equal(c2.triggeredBy, h.admin.acc.id);
  assert.equal(c2.triggeredByRole, 'ADMIN');
  assert.notEqual(c2.agentId, c2.triggeredBy, '执行者与触发者不可合并');

  // 名册 byAgent 不许多出孤儿键
  const d = roster(h.engine, h.owner.token).body.data;
  assert.deepEqual(Object.keys(d.weekCalls.byAgent), ['gacct-aib-001']);
  assert.equal(d.weekCalls.byAction.BUDGET_BOOK_UNSPLIT, 2);
});

/* ==========================================================================
 * P3-4 · 本周调用按 result.changed 分出「有效变更 / 重复计算」
 *   —— 展示层拆分，不改变写入逻辑（changed:false 仍记一次真实调用）
 * ======================================================================== */

test('P3-4 · weekCalls.changedTrue/changedFalse 按 result.changed 如实分桶，且之和 === total', () => {
  const h = ready();
  // 第一次初估：changed:true（真实变更）
  const first = estimate(h.engine, h.design.token);
  assert.equal(first.body.data.changed, true);
  // 同一档位 + 同一面积再算一次：changed:false（重复计算，仍是一次真实调用）
  const second = estimate(h.engine, h.design.token);
  assert.equal(second.body.data.changed, false);

  const wk = roster(h.engine, h.owner.token).body.data.weekCalls;
  assert.equal(wk.total, 2, '两次都记（changed:false 也记）');
  assert.equal(wk.changedTrue, 1, '只有第一次是有实际变化的');
  assert.equal(wk.changedFalse, 1, '第二次结果没变，是重复计算');
  assert.equal(wk.changedTrue + wk.changedFalse, wk.total,
    '有效变更 + 重复计算 === total，三者必须能对账');
});

test('P3-4 · 缺 result.changed 的旧记录不计入 changedTrue（无证据就不算变更）', () => {
  const h = ready();
  estimate(h.engine, h.design.token);
  const seed = h.engine.d.agentCalls[0];
  // 模拟一条历史遗留记录：没有 result.changed 字段
  h.engine.d.agentCalls.push({ ...seed, id: 'acall-legacy-1', result: { amountTotal: 1 } });
  const wk = roster(h.engine, h.owner.token).body.data.weekCalls;
  assert.equal(wk.total, 2);
  assert.equal(wk.changedTrue, 1, '首条 changed:true 计 1');
  assert.equal(wk.changedFalse, 1, '缺 changed 的旧记录按「无变更」计');
  assert.equal(wk.changedTrue + wk.changedFalse, wk.total);
});

test('P3-3 · agentRosterView 用反向索引算 groupCodes，结果与逐组扫描口径一致', () => {
  const h = ready();
  const d = roster(h.engine, h.owner.token).body.data;
  const aib = d.items.find((x) => x.code === 'AIB-001');
  assert.ok(aib, '名册里必须有 AIB-001');
  const expectCodes = [];
  const seats = h.engine.agentSeatSnapshot();
  for (const [code, s] of seats) if (s.aiBudgetIds.includes(String(aib.id))) expectCodes.push(code);
  expectCodes.sort();
  assert.deepEqual(aib.groupCodes, expectCodes, 'groupCodes 必须与逐组扫描的结果逐项相同');
  assert.equal(aib.groupCount, expectCodes.length);
});
