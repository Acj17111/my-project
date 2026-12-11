/**
 * 定档写端点契约测试（屏 29「三档预算方案与定档」）
 *
 * POST /api/v2/budget/window/{code}/tier
 *
 * 权限是本端点的重点：**只有该组业主能定档**（ADMIN 豁免）。
 * 不能用 canWindow(role,'eng_budget','w') —— 那个会放行 5 个角色，
 * 把档次决定权开给设计/项管/AI，与屏 29 的角色标注不符。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';

import { mint, makeIsolatedEngine } from './helpers_v2.mjs';
const TMP_DIRS = [];

// 本地 makeEngine 保留为薄包装：调用点写的是 TMP_DIRS 登记 + 裸 engine 返回，
// 实际构造统一走 helpers_v2.makeIsolatedEngine（2026-12-11 收口）。
function makeEngine(nowArg) {
  return makeIsolatedEngine('bw_tier_', nowArg || undefined, (d) => TMP_DIRS.push(d));
}

// 会话 token 的过期时间：显式固定，不再用 `new Date(Date.now()+3600*1000)`。
// 原来那个写法依赖「跑测试那天的真实时钟」，且与本文件 engine 的 clock 无关 ——
// 属于「测试结果取决于今天是几号」的脆弱性。固定成远期值后行为确定。
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';


const decide = (engine, code, tierKey, token) =>
  engine.request({
    method: 'POST',
    path: `/api/v2/budget/window/${code}/tier`,
    body: tierKey === undefined ? {} : { tierKey },
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

const flowOf = (engine, code) => engine.d.flowStates.find((x) => String(x.projectId) === code);

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

test('budget tier / OWNER 定档：窗口推进到 NEGOTIATING，返回档位与基准金额', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  assert.equal(engine.d.budgetWindows.length, 0);

  const r = decide(engine, 'PG-001', 'standard', token);
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);

  const d = r.body.data;
  assert.equal(d.tierKey, 'standard');
  assert.equal(d.tierLabel, '标准档');
  assert.equal(d.amountAtBase, 117760, '目标单价 920 × 128');
  assert.equal(d.changed, true);

  // 三个窗口被惰性创建并同时推进（重议裁决 §3.7：整屋档次是单一事实，三窗口必须同档）
  assert.equal(engine.d.budgetWindows.length, 3);
  assert.deepEqual(engine.d.budgetWindows.map((x) => x.windowType).sort(),
    ['eng_budget', 'labor_budget', 'mat_budget']);
  assert.deepEqual([...new Set(engine.d.budgetWindows.map((x) => x.tierKey))], ['standard'], '三窗口 tierKey 必须一致');
  assert.deepEqual([...new Set(engine.d.budgetWindows.map((x) => x.status))], ['NEGOTIATING']);
  assert.equal(d.window.id, 'bw-PG-001-eng_budget');
  assert.equal(d.window.status, 'NEGOTIATING');
  assert.equal(d.window.tierKey, 'standard');
  assert.equal(d.window.groupCode, 'PG-001');
  assert.equal(d.window.windowType, 'eng_budget');
  // 首次请求里「建窗口 + 定档」同一瞬完成，故 createdAt === updatedAt 属正常；
  // updatedAt 是否真的会被刷新，由后面幂等用例（changed:false 不刷 / 换档刷）覆盖。
  assert.ok(!Number.isNaN(Date.parse(d.window.updatedAt)), 'updatedAt 必须是合法 ISO 时间');
  assert.ok(Date.parse(d.window.updatedAt) >= Date.parse(d.window.createdAt));

  // 响应里的 window 必须是快照副本，改它不能影响库内数据
  d.window.status = 'SPLIT';
  assert.equal(engine.d.budgetWindows[0].status, 'NEGOTIATING');

  // 定档后未传面积 → GET /windows 的金额按该档参考面积算，必须标成 tier_default（估算）
  // 这条断言防的是「实测 128㎡」与「没量过按 128㎡ 估」金额一模一样却含义不同
  const wl = engine.request({
    method: 'GET',
    path: '/api/v2/budget/windows',
    query: { projectId: 'PG-001' },
    headers: { authorization: `Bearer ${token}` },
  });
  const eng = wl.body.data.items.find((x) => x.windowType === 'eng_budget');
  assert.equal(eng.amountTotal, 117760);
  assert.equal(eng.area, null, '未传面积时窗口 area 仍为 null，不得被 baseArea 顶替');
  assert.equal(eng.amountBasis, 'tier_default', '按参考面积估的金额必须标注为 tier_default，不能冒充实测');
});

test('budget tier / 权限：设计、项管、AI、供应商、施工、监理全部 403（只有业主能定档）', () => {
  const engine = makeEngine();
  // 逐个角色试，确保没有「w 权限就放行」的漏网
  for (const name of ['des001', 'pma001', 'aib001', 'aid001', 'mat001', 'con001', 'sup001']) {
    const { token, acc } = mint(engine, name, { expiresAt: TOKEN_EXPIRES });
    const r = decide(engine, 'PG-001', 'standard', token);
    assert.equal(r.status, 403, `${acc.role} 不应能定档`);
    assert.equal(r.body.errCode, 'TIER_DECIDE_FORBIDDEN');
  }
  // 一次都不该写入
  assert.equal(engine.d.budgetWindows.length, 0);
  assert.equal(flowOf(engine, 'PG-001').percent, 0);
});

test('budget tier / 权限：ADMIN 豁免且审计记 byAdmin，非本组业主的 OWNER 仍 403', () => {
  const engine = makeEngine();

  // own009 是 PG-009 的业主，不是 PG-001 的 → 403（席位归属比角色更细）
  const other = mint(engine, 'own009', { expiresAt: TOKEN_EXPIRES });
  const denied = decide(engine, 'PG-001', 'standard', other.token);
  assert.equal(denied.status, 403);
  assert.equal(denied.body.errCode, 'TIER_DECIDE_FORBIDDEN');

  // ADMIN 代操作
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const r = decide(engine, 'PG-001', 'deluxe', admin.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.changed, true);
  assert.equal(r.body.data.tierKey, 'deluxe');

  const entry = engine.d.audit.filter((a) => a.action === 'BUDGET_TIER_DECIDED').pop();
  assert.ok(entry, '应有 BUDGET_TIER_DECIDED 审计');
  const detail = JSON.parse(entry.detail);
  assert.deepEqual(detail, {
    groupCode: 'PG-001',
    windowType: 'eng_budget',
    // 重议裁决 §3.7：一次定档写三个窗口，审计带上三者的 key 便于追溯
    windowTypes: ['eng_budget', 'mat_budget', 'labor_budget'],
    tierKey: 'deluxe', previousTierKey: null, byAdmin: true,
  });
  assert.equal(entry.principalId, admin.acc.id);
  assert.equal(entry.target, 'bw-PG-001-eng_budget');
});

test('budget tier / 参数校验：非法 tierKey 400，未登录 401，未知组 404', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });

  for (const bad of ['vip', '', null, undefined, 123, 'STANDARD']) {
    const r = decide(engine, 'PG-001', bad, token);
    assert.equal(r.status, 400, `tierKey=${JSON.stringify(bad)} 应 400`);
    assert.equal(r.body.errCode, 'INVALID_TIER');
  }
  assert.equal(engine.d.budgetWindows.length, 0, '参数错误不得留下已创建的窗口');

  const anon = decide(engine, 'PG-001', 'standard', null);
  assert.equal(anon.status, 401);
  assert.equal(anon.body.errCode, 'AUTH_REQUIRED');

  const ghost = decide(engine, 'PG-999', 'standard', token);
  assert.equal(ghost.status, 404);
  assert.equal(ghost.body.errCode, 'GROUP_NOT_FOUND');
});

test('budget tier / 幂等：重复定同档 changed:false，不写审计不刷 updatedAt 不动 percent 之外字段', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });

  const first = decide(engine, 'PG-001', 'standard', token);
  assert.equal(first.body.data.changed, true);
  const stamps = engine.d.budgetWindows.map((x) => x.updatedAt);
  const auditAfterFirst = engine.d.audit.filter((a) => a.action === 'BUDGET_TIER_DECIDED').length;
  assert.equal(auditAfterFirst, 1);

  for (let i = 0; i < 3; i += 1) {
    const again = decide(engine, 'PG-001', 'standard', token);
    assert.equal(again.status, 200);
    assert.equal(again.body.data.changed, false, '同档重复定档必须 changed:false');
    assert.equal(again.body.data.tierKey, 'standard');
    assert.equal(again.body.data.amountAtBase, 117760);
  }
  assert.equal(engine.d.budgetWindows.length, 3, '不得重复建窗口');
  assert.deepEqual(engine.d.budgetWindows.map((x) => x.updatedAt), stamps, '幂等命中不得刷新任何窗口的 updatedAt');
  assert.equal(
    engine.d.audit.filter((a) => a.action === 'BUDGET_TIER_DECIDED').length, 1,
    '幂等命中不得重复写审计',
  );
});

test('budget tier / 换档：changed:true，审计带上 previousTierKey', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });

  decide(engine, 'PG-001', 'standard', token);
  const r = decide(engine, 'PG-001', 'luxury', token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.changed, true);
  assert.equal(r.body.data.tierKey, 'luxury');
  assert.equal(r.body.data.tierLabel, '奢华档');
  assert.equal(r.body.data.amountAtBase, 294400);

  const entries = engine.d.audit.filter((a) => a.action === 'BUDGET_TIER_DECIDED');
  assert.equal(entries.length, 2);
  const last = JSON.parse(entries[1].detail);
  assert.equal(last.previousTierKey, 'standard');
  assert.equal(last.tierKey, 'luxury');

  // 换回低档也允许（NEGOTIATING 内部可反复商议，只有 CONFIRMED/SPLIT 才锁）
  const back = decide(engine, 'PG-001', 'standard', token);
  assert.equal(back.status, 200);
  assert.equal(back.body.data.changed, true);
});

test('budget tier / 锁定：CONFIRMED 或 SPLIT 后定档 409 WINDOW_LOCKED', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  decide(engine, 'PG-001', 'standard', token);

  for (const locked of ['CONFIRMED', 'SPLIT']) {
    engine.d.budgetWindows[0].status = locked;
    const r = decide(engine, 'PG-001', 'luxury', token);
    assert.equal(r.status, 409, `${locked} 状态应拒绝改档`);
    assert.equal(r.body.errCode, 'WINDOW_LOCKED');
    assert.equal(engine.d.budgetWindows[0].tierKey, 'standard', '被拒时档位不得变化');
  }

  // 锁定态下「重复定同一档」也应 409（不能靠幂等分支绕过锁定）
  const same = decide(engine, 'PG-001', 'standard', token);
  assert.equal(same.status, 409);
  assert.equal(same.body.errCode, 'WINDOW_LOCKED');
});

test('budget tier / flowStates 回写：percent=40 + updatedAt 刷新，currentStage/nextStage/currentOrder 一字不动', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });

  const before = JSON.parse(JSON.stringify(flowOf(engine, 'PG-001')));
  assert.equal(before.percent, 0);
  assert.equal(before.currentStage, null);
  assert.equal(before.currentOrder, 0);
  assert.equal(before.nextStage, 'WF_01_BUDGET_NEGOTIATION');

  decide(engine, 'PG-001', 'standard', token);
  const after = flowOf(engine, 'PG-001');
  assert.equal(after.percent, 40, 'NEGOTIATING → 40（设计文档 §2.5）');
  assert.equal(after.currentStage, before.currentStage, '禁止改 currentStage');
  assert.equal(after.nextStage, before.nextStage, '禁止改 nextStage');
  assert.equal(after.currentOrder, before.currentOrder, '禁止改 currentOrder');
  assert.equal(after.id, before.id);
  // updatedAt 必须一起刷：percent 改了就是记录被改过，不刷会让该字段撒谎，
  // 且「按 updatedAt 拉增量」的同步会漏掉这次变更。
  assert.notEqual(after.updatedAt, before.updatedAt, 'updatedAt 必须随 percent 一起刷新');
  assert.ok(!Number.isNaN(Date.parse(after.updatedAt)));
  assert.ok(Date.parse(after.updatedAt) >= Date.parse(before.updatedAt));
  const drift = Math.abs(Date.now() - Date.parse(after.updatedAt));
  assert.ok(drift < 60 * 1000, `updatedAt 应接近当前时间，实际偏差 ${drift}ms`);

  // 其他组不能被连带改
  assert.equal(flowOf(engine, 'PG-002').percent, 0);
  assert.notEqual(flowOf(engine, 'PG-002').updatedAt, after.updatedAt);
});

test('budget tier / 停组拦截：SUSPENDED 组的业主定档 → 403 GROUP_SUSPENDED（优先于业主判定）', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const group = engine.d.groups.find((x) => String(x.code) === 'PG-001');
  group.status = 'SUSPENDED';

  const r = decide(engine, 'PG-001', 'standard', token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'GROUP_SUSPENDED');
  assert.equal(engine.d.budgetWindows.length, 0, '停组不得被创建窗口');
  assert.equal(flowOf(engine, 'PG-001').percent, 0, '停组不得回写 flowStates');

  // 停组是组级冻结，不是身份问题 → ADMIN 同样被拦
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const ra = decide(engine, 'PG-001', 'standard', admin.token);
  assert.equal(ra.status, 403);
  assert.equal(ra.body.errCode, 'GROUP_SUSPENDED');

  // 停组判定优先于「非业主 403」：设计来打也是 GROUP_SUSPENDED 而非 TIER_DECIDE_FORBIDDEN
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const rd = decide(engine, 'PG-001', 'standard', des.token);
  assert.equal(rd.status, 403);
  assert.equal(rd.body.errCode, 'GROUP_SUSPENDED');

  // 其他正常组不受影响
  const own2 = mint(engine, 'own002', { expiresAt: TOKEN_EXPIRES });
  const ok = decide(engine, 'PG-002', 'standard', own2.token);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.changed, true);

  // groupStatus 优先级高于 status（运行时推进写的是 groupStatus）
  const g2 = engine.d.groups.find((x) => String(x.code) === 'PG-002');
  g2.groupStatus = 'SUSPENDED';
  const blocked = decide(engine, 'PG-002', 'deluxe', own2.token);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.errCode, 'GROUP_SUSPENDED');
});

test('budget tier / 旧数据防御：budgetWindows 为 undefined 时写端点就地补键并正常工作', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  delete engine.d.budgetWindows;
  assert.equal(Object.prototype.hasOwnProperty.call(engine.d, 'budgetWindows'), false);

  const r = decide(engine, 'PG-001', 'standard', token);
  assert.equal(r.status, 200, 'undefined 防御：写端点不得 500');
  assert.ok(Array.isArray(engine.d.budgetWindows), '写端点应就地补键（与读端点相反）');
  assert.equal(engine.d.budgetWindows.length, 3, '三窗口同档');
  assert.deepEqual([...new Set(engine.d.budgetWindows.map((x) => x.tierKey))], ['standard']);
});
