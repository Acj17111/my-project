/**
 * 屏 22 · AI 调用记录契约测试
 *
 * 口径由用户裁定：**一次 AI 初估 = 一次调用**。
 * 埋点位置：POST /api/v2/budget/window/{code}/estimate 的成功路径。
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
import os from 'node:os';
import path from 'node:path';
import { OpsEngine } from '../shared/engine.js';

const NOW = '2026-12-06T10:00:00.000Z';          // 周日；所属周起点 2026-11-30（周一）
const LAST_WEEK = '2026-11-29T10:00:00.000Z';    // 上周日；所属周起点 2026-11-23
const WEEK_START = '2026-11-30T00:00:00.000Z';
const TMP_DIRS = [];

/** 每个用例一个独立引擎；clock 可在用例内推进，用来造跨周 / 倒序数据 */
function makeEngine(startNow = NOW) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent_calls_v2_'));
  TMP_DIRS.push(dir);
  let clock = startNow;
  const engine = new OpsEngine({ dataDir: dir, now: () => clock });
  return { engine, dir, setClock: (v) => { clock = v; } };
}

/** 直接铸会话（口令校验不是本组端点的关注点，登录链路另有测试覆盖） */
function mint(engine, username) {
  const acc = engine.d.groupAccounts.find((a) => a.username === username)
    || engine.d.users.find((u) => u.username === username);
  assert.ok(acc, `seed 里应有账号 ${username}`);
  const token = `tok-${username}-${Math.random().toString(36).slice(2, 8)}`;
  engine.d.sessions[token] = {
    userId: acc.id, createdAt: NOW, expiresAt: '2099-01-01T00:00:00.000Z',
  };
  return { token, acc };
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
  const owner = mint(h.engine, opts.owner || 'own001');
  const design = mint(h.engine, opts.design || 'des001');
  const ai = mint(h.engine, 'aib001');
  const admin = mint(h.engine, 'admin');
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
  const con = mint(engine, 'con001');
  const r = estimate(engine, con.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'ESTIMATE_FORBIDDEN');
  assert.equal(engine.d.agentCalls.length, 0);
});

test('R1 · 未定档 → 失败且不落记录（连窗口都没有时同样不记）', () => {
  const h = makeEngine();
  const owner = mint(h.engine, 'own001');
  const design = mint(h.engine, 'des001');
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
  const own2 = mint(engine, 'own002');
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
  const own2 = mint(engine, 'own002');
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
  const owner2 = mint(engine2, 'own001');
  assert.equal(actions(engine2, owner2.token).body.data.total, 1);
  assert.equal(roster(engine2, owner2.token).body.data.weekCalls.total, 1);

  const design2 = mint(engine2, 'des001');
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
