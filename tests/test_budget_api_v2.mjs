/**
 * 预算窗口只读端点契约测试（屏 28 / 29 的数据源）
 *
 * 锁定两个端点：
 *   GET /api/v2/budget/tiers    三档常量（不入库，来自 shared/budget_tiers.js）
 *   GET /api/v2/budget/windows  当前用户可见窗口（exists:false 也要返回）
 *
 * 刻意走 `engine.request(...)` 而不是 HTTP：这层是契约边界（状态码/字段/授权），
 * 起服务再测属于联调，放在手工实测里做。会话用「直接写 sessions」铸造，
 * 从而完全不依赖 demo 口令，也不把密码带进测试。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';

const TMP_DIRS = [];

function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw_api_'));
  TMP_DIRS.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
}

/** 铸造一个会话 token（engine.principal 只认 sessions[token] + 账号 APPROVED） */
function mint(engine, username) {
  const acc = engine.d.groupAccounts.find((a) => a.username === username);
  assert.ok(acc, `seed 里应有账号 ${username}`);
  const token = `tok-${username}`;
  engine.d.sessions[token] = {
    userId: acc.id,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
  };
  return { token, acc };
}

const GET = (engine, p, token, query) =>
  engine.request({
    method: 'GET',
    path: p,
    query: query || {},
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响结论 */ }
  }
});

test('budget API / tiers：3 档 + 六个基准金额与设计稿逐位一致', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'own001');
  const r = GET(engine, '/api/v2/budget/tiers', token);

  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  const tiers = r.body.data.tiers;
  assert.equal(tiers.length, 3);
  assert.deepEqual(tiers.map((t) => t.key), ['standard', 'deluxe', 'luxury']);
  assert.deepEqual(tiers.map((t) => t.order), [1, 2, 3]);
  assert.deepEqual(tiers.map((t) => t.label), ['标准档', '精致档', '奢华档']);

  // 六个基准值：按 baseArea(128) 折算的结果必须与设计稿 §1.3 一致
  assert.deepEqual(tiers.map((t) => t.amountInitialAtBase), [125440, 230400, 313600]);
  assert.deepEqual(tiers.map((t) => t.amountTargetAtBase), [117760, 220160, 294400]);
  for (const t of tiers) {
    assert.equal(t.amountInitialAtBase, t.unitPriceInitial * t.baseArea);
    assert.equal(t.amountTargetAtBase, t.unitPriceTarget * t.baseArea);
    assert.equal(t.baseArea, 128);
    const s = t.segments;
    assert.equal(s.basic + s.material + s.labor + s.other, 1, `${t.key} 四段占比合计必须为 1`);
  }

  // 报项数三档递增（材料 38/42/46、劳务 16/18/20、图纸 12/12/14）
  assert.deepEqual(tiers.map((t) => t.counts), [
    { material: 38, labor: 16, drawings: 12 },
    { material: 42, labor: 18, drawings: 12 },
    { material: 46, labor: 20, drawings: 14 },
  ]);
});

test('budget API / tiers：splitRatio 契约 + 无需 projectId + 未登录 401', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'own001');

  // 不带 projectId 也能调（三档是公共元数据）
  const r = GET(engine, '/api/v2/budget/tiers', token);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.splitRatio, {
    material: [0.5, 0.55],
    labor: [0.38, 0.43],
    auxiliary: 0.07,
  });
  // 返回值必须是副本，调用方改了不能污染常量
  r.body.data.splitRatio.material.push(0.99);
  const again = GET(engine, '/api/v2/budget/tiers', token);
  assert.deepEqual(again.body.data.splitRatio.material, [0.5, 0.55]);

  const anon = GET(engine, '/api/v2/budget/tiers', null);
  assert.equal(anon.status, 401);
  assert.equal(anon.body.errCode, 'AUTH_REQUIRED');
});

test('budget API / windows?projectId：3 条，exists 全 false，字段契约锁定', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'own001');
  const r = GET(engine, '/api/v2/budget/windows', token, { projectId: 'PG-001' });

  assert.equal(r.status, 200);
  const { items, total, totalAll, hiddenCount, groupCode } = r.body.data;
  assert.equal(groupCode, 'PG-001');
  assert.equal(total, 3);
  // 业主占满三个窗口席位 → 没有隐藏窗口
  assert.equal(totalAll, 3, 'totalAll = 该组窗口总数，与可见性无关');
  assert.equal(hiddenCount, 0, '业主三个窗口都可见，隐藏数为 0');
  assert.equal(items.length, 3);
  assert.deepEqual(items.map((x) => x.windowType), ['eng_budget', 'mat_budget', 'labor_budget']);
  assert.deepEqual(items.map((x) => x.id), [
    'bw-PG-001-eng_budget', 'bw-PG-001-mat_budget', 'bw-PG-001-labor_budget',
  ]);
  // 未访问过的窗口也必须返回（否则屏 28 只看到被访问过的那几个）
  assert.deepEqual(items.map((x) => x.exists), [false, false, false]);
  assert.deepEqual(items.map((x) => x.status), ['DRAFT', 'DRAFT', 'DRAFT']);
  assert.deepEqual(items.map((x) => x.statusLabel), ['待定档', '待定档', '待定档']);
  assert.deepEqual(items.map((x) => x.windowLabel), ['工程预算窗口', '材料预算窗口', '劳务预算窗口']);
  // 两个席位口径
  assert.deepEqual(items.map((x) => x.seatRoleCount), [5, 4, 4]);
  assert.deepEqual(items.map((x) => x.seatCount), [5, 5, 5]);
  assert.deepEqual(items[0].seatRoles, ['OWNER', 'DESIGN', 'PROJECT_ADMIN', 'AI_BUDGET', 'AI_DOC']);

  // 字段集合锁定：契约只这 13 个键（新增字段须同批改本断言，避免前端静默拿到脏数据）
  assert.deepEqual(Object.keys(items[0]).sort(), [
    'area', 'currentBookId', 'exists', 'groupCode', 'id', 'seatCount', 'seatRoleCount',
    'seatRoles', 'status', 'statusLabel', 'tierKey', 'windowLabel', 'windowType',
  ].sort());
  // 未创建时三个业务字段都是 null
  assert.equal(items[0].tierKey, null);
  assert.equal(items[0].currentBookId, null);
  assert.equal(items[0].area, null);
});

test('budget API / windows：不带 projectId 时按角色返回不同条数', () => {
  const engine = makeEngine();
  const counts = {};
  for (const name of ['own001', 'des001', 'sup001', 'mat001', 'con001', 'pma001', 'aib001', 'aid001', 'admin']) {
    const { token, acc } = mint(engine, name);
    const r = GET(engine, '/api/v2/budget/windows', token);
    assert.equal(r.status, 200, `${name} 应 200`);
    assert.equal(r.body.data.total, r.body.data.items.length);
    assert.equal(r.body.data.groupCode, null, '不带 projectId 时 groupCode 为 null（多组聚合）');
    assert.equal(r.body.data.totalAll, null, '跨组聚合时 totalAll 无意义，给 null');
    assert.equal(r.body.data.hiddenCount, null, '跨组聚合时 hiddenCount 无意义，给 null');
    counts[acc.role] = r.body.data.total;
  }
  assert.deepEqual(counts, {
    OWNER: 3,            // 1 组 × 3 窗口
    DESIGN: 3,           // 3 组 × eng_budget
    SUPERVISOR: 0,       // 三个预算窗口在 8×5 矩阵里全 null
    SUPPLIER: 7,         // 7 组 × mat_budget
    CONTRACTOR: 7,       // 7 组 × labor_budget
    PROJECT_ADMIN: 1,    // 1 组 × eng_budget
    AI_BUDGET: 18,       // 6 组 × 3 窗口
    AI_DOC: 18,
    ADMIN: 90,           // 30 组 × 3 窗口
  });
});

test('budget API / windows：无权组返回空数组而非 403，groupCode 别名可用', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'own001'); // own001 只属于 PG-001

  // 别的组：空数组 + 200（403 会暴露「该组存在但你看不到」）
  const other = GET(engine, '/api/v2/budget/windows', token, { projectId: 'PG-002' });
  assert.equal(other.status, 200);
  assert.deepEqual(other.body.data.items, []);
  assert.equal(other.body.data.total, 0);
  assert.equal(other.body.data.groupCode, 'PG-002');

  // 不存在的组：同样空数组，不抛不 500
  const ghost = GET(engine, '/api/v2/budget/windows', token, { projectId: 'PG-999' });
  assert.equal(ghost.status, 200);
  assert.deepEqual(ghost.body.data.items, []);

  // groupId 别名（grp-001）能解析成 PG-001
  const byId = GET(engine, '/api/v2/budget/windows', token, { projectId: 'grp-001' });
  assert.equal(byId.status, 200);
  assert.equal(byId.body.data.groupCode, 'PG-001');
  assert.equal(byId.body.data.total, 3);

  // 未登录 401
  const anon = GET(engine, '/api/v2/budget/windows', null, { projectId: 'PG-001' });
  assert.equal(anon.status, 401);
  assert.equal(anon.body.errCode, 'AUTH_REQUIRED');
});

test('budget API / windows：totalAll + hiddenCount 让「只看到部分窗口」可表达（DESIGN 1/3）', () => {
  const engine = makeEngine();
  const des = mint(engine, 'des001');

  // 组内视角：设计只能进 eng_budget 一列，因此 1/3
  const r = GET(engine, '/api/v2/budget/windows', des.token, { projectId: 'PG-001' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.total, 1);
  assert.equal(r.body.data.totalAll, 3);
  assert.equal(r.body.data.hiddenCount, 2);
  assert.deepEqual(r.body.data.items.map((x) => x.windowType), ['eng_budget'],
    'items 仍只含可见的 —— 不得为凑 totalAll 塞入不可见窗口');

  // 跨组视角：des001 服务 3 个组 × 1 窗口 = 3 条，与「组内 1 个」并不矛盾
  const all = GET(engine, '/api/v2/budget/windows', des.token);
  assert.equal(all.body.data.total, 3);
  assert.equal(all.body.data.totalAll, null);
  assert.equal(all.body.data.hiddenCount, null);

  // SUPERVISOR：三个预算窗口都没有席位 → 0/3/3，这才是「完全看不到」的正确表达
  const sup = mint(engine, 'sup001');
  const rs = GET(engine, '/api/v2/budget/windows', sup.token, { projectId: 'PG-001' });
  assert.equal(rs.body.data.total, 0);
  assert.equal(rs.body.data.totalAll, 3);
  assert.equal(rs.body.data.hiddenCount, 3);
  assert.deepEqual(rs.body.data.items, []);

  // 不存在的组：不编造窗口数
  const ghost = GET(engine, '/api/v2/budget/windows', des.token, { projectId: 'PG-999' });
  assert.equal(ghost.status, 200);
  assert.equal(ghost.body.data.total, 0);
  assert.equal(ghost.body.data.totalAll, null, '组不存在时不得报「共 3 个窗口」');
  assert.equal(ghost.body.data.hiddenCount, null);

  // 恒等式：hiddenCount === totalAll - total（组存在时）
  const own = mint(engine, 'own001');
  for (const t of [des.token, sup.token, own.token]) {
    const x = GET(engine, '/api/v2/budget/windows', t, { projectId: 'PG-001' }).body.data;
    assert.equal(x.hiddenCount, x.totalAll - x.total);
  }
});

test('budget API / windows：四态 statusLabel 映射 + exists:true 时带出业务字段', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'own001');
  const at = '2026-12-05T08:00:00.000Z';

  // 直接注入四条窗口记录（模拟已定档/已确认/已拆分），只测读契约
  engine.d.budgetWindows = [
    { id: 'bw-PG-001-eng_budget', groupId: 'grp-001', groupCode: 'PG-001', windowType: 'eng_budget',
      status: 'NEGOTIATING', tierKey: 'standard', currentBookId: 'bb-PG-001-eng_budget-2', area: 128,
      createdAt: at, updatedAt: at },
    { id: 'bw-PG-001-mat_budget', groupId: 'grp-001', groupCode: 'PG-001', windowType: 'mat_budget',
      status: 'CONFIRMED', tierKey: 'deluxe', currentBookId: 'bb-PG-001-mat_budget-1', area: 132,
      createdAt: at, updatedAt: at },
    { id: 'bw-PG-001-labor_budget', groupId: 'grp-001', groupCode: 'PG-001', windowType: 'labor_budget',
      status: 'SPLIT', tierKey: 'luxury', currentBookId: 'bb-PG-001-labor_budget-1', area: 140,
      createdAt: at, updatedAt: at },
  ];

  const r = GET(engine, '/api/v2/budget/windows', token, { projectId: 'PG-001' });
  const items = r.body.data.items;
  assert.deepEqual(items.map((x) => x.status), ['NEGOTIATING', 'CONFIRMED', 'SPLIT']);
  assert.deepEqual(items.map((x) => x.statusLabel), ['预算中', '已确认', '已拆分']);
  assert.deepEqual(items.map((x) => x.exists), [true, true, true]);
  assert.deepEqual(items.map((x) => x.tierKey), ['standard', 'deluxe', 'luxury']);
  assert.deepEqual(items.map((x) => x.area), [128, 132, 140]);
  assert.equal(items[0].currentBookId, 'bb-PG-001-eng_budget-2');

  // 删掉一条 → 该窗口回落 exists:false + DRAFT + 待定档（而不是从列表里消失）
  engine.d.budgetWindows = engine.d.budgetWindows.filter((w) => w.windowType !== 'mat_budget');
  const r2 = GET(engine, '/api/v2/budget/windows', token, { projectId: 'PG-001' });
  const mat = r2.body.data.items.find((x) => x.windowType === 'mat_budget');
  assert.equal(mat.exists, false);
  assert.equal(mat.status, 'DRAFT');
  assert.equal(mat.statusLabel, '待定档');
  assert.equal(mat.tierKey, null);
  assert.equal(r2.body.data.total, 3, '条数恒为 3，不因未创建而减少');
});

test('budget API / windows：只读端点不创建任何数据（连调两次长度不变）', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'own001');

  assert.equal(engine.d.budgetWindows.length, 0);
  GET(engine, '/api/v2/budget/windows', token);
  GET(engine, '/api/v2/budget/windows', token, { projectId: 'PG-001' });
  GET(engine, '/api/v2/budget/windows', token, { projectId: 'PG-002' });
  assert.equal(engine.d.budgetWindows.length, 0, '读端点不得惰性建窗（创建留给写端点）');

  // 旧快照/旧进程场景：budgetWindows 是 undefined 时端点也要正常工作且不自愈写库
  delete engine.d.budgetWindows;
  const r = GET(engine, '/api/v2/budget/windows', token, { projectId: 'PG-001' });
  assert.equal(r.status, 200, 'undefined 防御：不能 500');
  assert.equal(r.body.data.total, 3);
  assert.deepEqual(r.body.data.items.map((x) => x.exists), [false, false, false]);
  assert.equal(Object.prototype.hasOwnProperty.call(engine.d, 'budgetWindows'), false,
    '端点不得就地补键（那会在 next flush 时写库）');
});
