/**
 * 预算窗口实例（budgetWindows / budgetBooks）数据层契约测试
 *
 * 锁定 docs/预算窗口数据模型设计_20261205_v1.md §2（字段/确定性 id/状态枚举）、
 * §2.4（R2 不存成员副本）、§6.1（两处注册）、§6.2（惰性创建幂等）。
 *
 * 数据来自真实 seed（createV2Seed 30 组 / 107 账号），因此下面的窗口数断言
 * 是「真实数据下的期望值」：窗口数 = 该账号可见组数 × 该角色的窗口列数。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createV2Seed } from '../shared/seed.js';
import { ensureV2Collections } from '../shared/store.js';
import { WINDOWS } from '../shared/window_acl.js';
import {
  WINDOW_TYPES, WINDOW_STATUSES, windowIdOf, ensureWindow, findWindow,
  windowsOfUser, seatsOfWindow,
} from '../shared/budget_window.js';

/** 建一份带两个新集合的完整文档（真实 seed），每个用例各克隆一份，互不污染 */
const BASE = ensureV2Collections(createV2Seed());
const fresh = () => JSON.parse(JSON.stringify(BASE));

/** 从真实数据里取某角色的首个账号 */
function accountOf(doc, role) {
  const a = doc.groupAccounts.find((x) => x.role === role);
  assert.ok(a, `seed 里应有 ${role} 账号`);
  return a;
}

/** R2 黑名单：budgetWindow 里绝不允许出现的成员字段名 */
const MEMBER_FIELDS = [
  'ownerId', 'designId', 'supervisorId', 'supplierIds', 'contractorIds',
  'projectAdminId', 'aiBudgetIds', 'aiDocIds', 'memberIds', 'memberCount',
  'seats', 'members', 'seatCount',
];

test('budget_window / 集合注册：ensureV2Collections 补 budgetWindows + budgetBooks，且只增不覆盖', () => {
  // ① 从「没有这两个键」的种子出发
  const raw = createV2Seed();
  assert.equal(Object.prototype.hasOwnProperty.call(raw, 'budgetWindows'), false, '种子不应自带 budgetWindows（走惰性创建）');
  assert.equal(Object.prototype.hasOwnProperty.call(raw, 'budgetBooks'), false);

  const d = ensureV2Collections(raw);
  assert.ok(Array.isArray(d.budgetWindows), 'budgetWindows 必须是数组');
  assert.ok(Array.isArray(d.budgetBooks), 'budgetBooks 必须是数组');
  assert.equal(d.budgetWindows.length, 0, '惰性集合初始必须为空（种子不预置行）');
  assert.equal(d.budgetBooks.length, 0);

  // ② 只增不覆盖：已有行不被清空/覆盖
  d.budgetWindows.push({ id: 'bw-PG-009-eng_budget', marker: 'keep-me' });
  const again = ensureV2Collections(d);
  assert.equal(again, d, '应返回同一个 d 引用');
  assert.equal(again.budgetWindows.length, 1, '再次调用不得重置已有数据');
  assert.equal(again.budgetWindows[0].marker, 'keep-me');

  // ③ 两个集合的空数组不能共享同一引用（否则多 store 会互相污染）
  const a = ensureV2Collections({ groups: [] });
  const b = ensureV2Collections({ groups: [] });
  assert.notEqual(a.budgetWindows, b.budgetWindows);
});

test('budget_window / windowIdOf：确定性 id `bw-{groupCode}-{windowType}`', () => {
  assert.equal(windowIdOf('PG-001', 'eng_budget'), 'bw-PG-001-eng_budget');
  assert.equal(windowIdOf('PG-030', 'labor_budget'), 'bw-PG-030-labor_budget');
  // 同参数同结果（惰性创建幂等的根基）
  assert.equal(windowIdOf('PG-007', 'mat_budget'), windowIdOf('PG-007', 'mat_budget'));
  assert.notEqual(windowIdOf('PG-001', 'eng_budget'), windowIdOf('PG-002', 'eng_budget'));
  assert.equal(WINDOW_TYPES.length, 3);
  assert.deepEqual(WINDOW_TYPES, ['eng_budget', 'mat_budget', 'labor_budget']);
  assert.deepEqual(WINDOW_STATUSES, ['DRAFT', 'NEGOTIATING', 'CONFIRMED', 'SPLIT']);
});

test('budget_window / ensureWindow：创建实例恰好 §2.2 的 10 个字段，初始态正确', () => {
  const d = fresh();
  const at = '2026-12-05T08:00:00.000Z';
  const w = ensureWindow(d, 'PG-001', 'eng_budget', { now: () => at });

  assert.deepEqual(
    Object.keys(w).sort(),
    ['area', 'createdAt', 'currentBookId', 'groupCode', 'groupId', 'id',
      'status', 'tierKey', 'updatedAt', 'windowType'].sort(),
  );
  assert.equal(Object.keys(w).length, 10);
  assert.equal(w.id, 'bw-PG-001-eng_budget');
  assert.equal(w.groupId, 'grp-001', 'groupId 必须从 groups 集合取真实 id，不是 groupCode');
  assert.equal(w.groupCode, 'PG-001');
  assert.equal(w.windowType, 'eng_budget');
  assert.equal(w.status, 'DRAFT');
  assert.equal(w.tierKey, null);
  assert.equal(w.currentBookId, null);
  assert.equal(w.area, null);
  assert.equal(w.createdAt, at);
  assert.equal(w.updatedAt, at);
  assert.equal(d.budgetWindows.length, 1, '必须真的 push 进集合');
  assert.equal(findWindow(d, 'PG-001', 'eng_budget'), w, 'findWindow 应命中同一条');
});

test('budget_window / R2：创建出的窗口不含任何成员字段，也不含任何 userId 字面量', () => {
  const d = fresh();
  const w = ensureWindow(d, 'PG-001', 'eng_budget', { now: () => '2026-12-05T08:00:00.000Z' });

  for (const f of MEMBER_FIELDS) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(w, f), false,
      `budgetWindow 不得有成员字段 ${f}（§2.4/R2：不能再加第四份成员副本）`,
    );
  }
  // 更狠一点：整条记录的 JSON 里不该出现任何真实 userId
  const json = JSON.stringify(w);
  for (const uid of ['gacct-own-001', 'gacct-des-001', 'gacct-sup-001', 'gacct-pma-001', 'gacct-aib-001', 'gacct-aid-001']) {
    assert.equal(json.includes(uid), false, `窗口记录里不应出现 userId ${uid}`);
  }
  // 嵌套值也不能夹带（防止有人用 metadata 之类字段绕过去）
  for (const v of Object.values(w)) {
    assert.ok(v === null || ['string', 'number', 'boolean'].includes(typeof v), '字段值必须是标量，不能塞对象');
  }
});

test('budget_window / ensureWindow 幂等：二次调用返回同一对象，集合只 +1，updatedAt 不被刷新', () => {
  const d = fresh();
  const t1 = '2026-12-05T08:00:00.000Z';
  const t2 = '2026-12-05T09:30:00.000Z';

  const w1 = ensureWindow(d, 'PG-001', 'eng_budget', { now: () => t1 });
  assert.equal(d.budgetWindows.length, 1);

  w1.status = 'NEGOTIATING'; // 模拟已被定档
  w1.tierKey = 'standard';

  const w2 = ensureWindow(d, 'PG-001', 'eng_budget', { now: () => t2 });
  assert.equal(d.budgetWindows.length, 1, '重复创建不得追加行');
  assert.equal(w2, w1, '必须返回同一条记录的引用');
  assert.equal(w2.status, 'NEGOTIATING', '已存在时不得把状态重置回 DRAFT');
  assert.equal(w2.tierKey, 'standard');
  assert.equal(w2.updatedAt, t1, '幂等命中不得刷新 updatedAt（否则每次读都像发生了变更）');

  // 不同窗口/不同组互不影响
  ensureWindow(d, 'PG-001', 'mat_budget', { now: () => t2 });
  ensureWindow(d, 'PG-002', 'eng_budget', { now: () => t2 });
  assert.equal(d.budgetWindows.length, 3);
});

test('budget_window / ensureWindow 边界：未知组返回 null 不产孤儿，未知窗口类型抛错', () => {
  const d = fresh();

  assert.equal(ensureWindow(d, 'PG-999', 'eng_budget'), null, '未知组必须返回 null');
  assert.equal(d.budgetWindows.length, 0, '未知组不得产生孤儿窗口');

  // 大小写/空白不宽容：不给「差不多」的 code 猜
  assert.equal(ensureWindow(d, 'pg-001', 'eng_budget'), null);

  assert.throws(() => ensureWindow(d, 'PG-001', 'cost_budget'), /未知窗口类型/);
  assert.throws(() => ensureWindow(d, 'PG-001', undefined), /未知窗口类型/);
  assert.throws(() => ensureWindow(d, 'PG-001', 'drawings'), /未知窗口类型/, '资源列不是窗口类型，不可建窗口');
  assert.equal(d.budgetWindows.length, 0, '抛错路径同样不得留下写入');

  assert.throws(() => ensureWindow(null, 'PG-001', 'eng_budget'), /数据文档对象/);
});

test('budget_window / seatsOfWindow：席位从 designatedMembers 实时取，eng 恒 5 席', () => {
  const d = fresh();

  const eng = seatsOfWindow(d, 'PG-001', 'eng_budget');
  assert.equal(eng.seatCount, 5, 'eng_budget 席位模板 5 个角色，各 1 人 → 5 席');
  assert.equal(eng.seats.length, 5);
  assert.deepEqual(
    eng.seats.map((s) => s.role),
    ['OWNER', 'DESIGN', 'PROJECT_ADMIN', 'AI_BUDGET', 'AI_DOC'],
    '席位顺序应跟随 WINDOWS[].seats 模板',
  );
  assert.deepEqual(
    eng.seats.map((s) => s.userId),
    ['gacct-own-001', 'gacct-des-001', 'gacct-pma-001', 'gacct-aib-001', 'gacct-aid-001'],
  );
  assert.equal(eng.seats[0].roleLabel, '业主', 'roleLabel 取自 ROLE_LABELS');

  // mat_budget：4 个角色，但 SUPPLIER 挂了 2 个 userId → 实际 5 人
  const mat = seatsOfWindow(d, 'PG-001', 'mat_budget');
  assert.deepEqual(mat.seats.map((s) => s.role), ['OWNER', 'SUPPLIER', 'SUPPLIER', 'AI_BUDGET', 'AI_DOC']);
  assert.equal(mat.seatCount, 5, '角色席位数(4)与实际人数(5)不同，返回实际人数');

  const labor = seatsOfWindow(d, 'PG-001', 'labor_budget');
  assert.deepEqual(labor.seats.map((s) => s.role), ['OWNER', 'CONTRACTOR', 'CONTRACTOR', 'AI_BUDGET', 'AI_DOC']);
  assert.equal(labor.seatCount, 5);

  // 两个口径必须同时给出：seatRoleCount 是模板角色数，seatCount 是实际人数
  assert.equal(eng.seatRoleCount, 5);
  assert.equal(mat.seatRoleCount, 4, 'mat_budget 模板 4 个角色 —— 48 屏设计稿说的「材料窗口 4 席」');
  assert.equal(labor.seatRoleCount, 4, 'labor_budget 模板 4 个角色');
  assert.deepEqual(mat.seatRoles, ['OWNER', 'SUPPLIER', 'AI_BUDGET', 'AI_DOC']);
  assert.deepEqual(labor.seatRoles, ['OWNER', 'CONTRACTOR', 'AI_BUDGET', 'AI_DOC']);
  assert.equal(eng.seatRoles.length, eng.seatRoleCount);

  // 未知组 → 空结构，不抛错（端点层据此返回 404，而不是崩）；模板口径仍要给
  const none = seatsOfWindow(d, 'PG-999', 'eng_budget');
  assert.equal(none.seatCount, 0);
  assert.deepEqual(none.seats, []);
  assert.equal(none.seatRoleCount, 5, '无成员数据时模板席位数仍应可读（屏 28 要显示构成）');

  // 纯查询：不得创建窗口、不得改动 d
  assert.equal(d.budgetWindows.length, 0, 'seatsOfWindow 是只读，不能顺手建窗口');
});

test('budget_window / seatsOfWindow 两个口径：seatRoleCount 对齐设计稿 5/4/4，seatCount 为实际人数', () => {
  const d = fresh();

  // 屏 28「窗口席位构成」用 seatRoleCount，屏 11 成员列表用 seatCount。
  // 断言成一张对照表，防止有人把两者合并成一个数（无论合并成哪个都有一屏会错）。
  const table = WINDOW_TYPES.map((wt) => {
    const s = seatsOfWindow(d, 'PG-001', wt);
    return { windowType: wt, seatRoleCount: s.seatRoleCount, seatCount: s.seatCount };
  });
  assert.deepEqual(table, [
    { windowType: 'eng_budget', seatRoleCount: 5, seatCount: 5 },
    { windowType: 'mat_budget', seatRoleCount: 4, seatCount: 5 },
    { windowType: 'labor_budget', seatRoleCount: 4, seatCount: 5 },
  ]);

  // 模板口径必须与 window_acl 的模板逐项一致（唯一真源，不在本模块另写一份）
  for (const wt of WINDOW_TYPES) {
    const tpl = WINDOWS.find((w) => w.key === wt).seats;
    const s = seatsOfWindow(d, 'PG-001', wt);
    assert.deepEqual(s.seatRoles, tpl, `${wt} 的 seatRoles 必须原样取自 window_acl`);
    assert.equal(s.seatRoleCount, tpl.length);
  }

  // 未知窗口类型：两个口径都 fail-closed 为 0，不抛错（查询无副作用的兜底路径）
  const ghost = seatsOfWindow(d, 'PG-001', 'cost_budget');
  assert.equal(ghost.seatRoleCount, 0);
  assert.equal(ghost.seatCount, 0);
  assert.deepEqual(ghost.seatRoles, []);
});

test('budget_window / seatsOfWindow 随 designatedMembers 变更实时变化（不存副本的直接后果）', () => {
  const d = fresh();
  assert.equal(seatsOfWindow(d, 'PG-001', 'eng_budget').seatCount, 5);

  // 换掉 AI 资料员：席位立刻反映新值，说明读的是 designatedMembers 而不是窗口内副本
  const dm = d.designatedMembers.find((x) => x.groupCode === 'PG-001');
  dm.aiDocIds = ['gacct-aid-004'];
  const after = seatsOfWindow(d, 'PG-001', 'eng_budget');
  assert.equal(after.seatCount, 5);
  assert.equal(after.seats.find((s) => s.role === 'AI_DOC').userId, 'gacct-aid-004');

  // 席位人数变化也能体现（SUPPLIER 从 2 人减到 1 人 → mat 从 5 席变 4 席）
  dm.supplierIds = ['gacct-mat-001'];
  const matOne = seatsOfWindow(d, 'PG-001', 'mat_budget');
  assert.equal(matOne.seatCount, 4);
  // 但模板口径不受数据影响，仍恒为 4 —— 这正是「两个口径不能混」的证据
  assert.equal(matOne.seatRoleCount, 4, 'seatRoleCount 只看模板，不随成员增减变化');
});

test('budget_window / windowsOfUser：9 角色窗口数锁定（真实 seed），且不创建任何数据', () => {
  const d = fresh();

  // 期望值 = 该账号可见组数 × 该角色可进的窗口列数
  const expected = {
    ADMIN: 90,          // 30 组 × 3 窗口（canWindow 对 ADMIN 全域放行）
    PROJECT_ADMIN: 3,   // 1 组 × 3 窗口（2026-12-07：mat/labor 由 null 改 r）
    OWNER: 3,           // 1 组 × 3 窗口
    DESIGN: 3,          // 3 组 × eng_budget
    SUPERVISOR: 0,      // 8×5 矩阵里三个预算窗口全是 null
    SUPPLIER: 14,       // 7 组 × 2 窗口（2026-12-07：labor_budget 由 null 改 w）
    CONTRACTOR: 7,      // 7 组 × labor_budget
    AI_BUDGET: 18,      // 6 组 × 3 窗口
    AI_DOC: 18,         // 6 组 × 3 窗口
  };
  const actual = {};
  for (const role of Object.keys(expected)) {
    const u = accountOf(d, role);
    actual[role] = windowsOfUser(d, u).length;
  }
  assert.deepEqual(actual, expected);

  // 窗口列构成也要对（不是「数量凑巧相等」）
  const owner = windowsOfUser(d, accountOf(d, 'OWNER'));
  assert.deepEqual([...new Set(owner.map((x) => x.windowType))].sort(), ['eng_budget', 'labor_budget', 'mat_budget']);
  const supplier = windowsOfUser(d, accountOf(d, 'SUPPLIER'));
  // 2026-12-07：SUPPLIER.labor_budget 由 null 改 w（结算写授权），故多一个劳务窗口
  assert.deepEqual([...new Set(supplier.map((x) => x.windowType))].sort(), ['labor_budget', 'mat_budget']);

  // 未创建的槽位 window=null / exists=false；只读函数不得落数据
  assert.equal(owner.every((x) => x.window === null && x.exists === false), true);
  assert.equal(d.budgetWindows.length, 0, 'windowsOfUser 不得惰性创建（读接口不产生写）');

  // 已创建的槽位能带出实例
  const w = ensureWindow(d, 'PG-001', 'eng_budget', { now: () => '2026-12-05T08:00:00.000Z' });
  const owner2 = windowsOfUser(d, accountOf(d, 'OWNER'));
  const hit = owner2.find((x) => x.id === 'bw-PG-001-eng_budget');
  assert.equal(hit.exists, true);
  assert.equal(hit.window, w);
});

test('budget_window / windowsOfUser：只认 groups 里真实存在的组，无 groupIds 时回退 memberIds', () => {
  const d = fresh();
  const owner = accountOf(d, 'OWNER');

  // 不存在的组被过滤掉
  const withGhost = windowsOfUser(d, { role: 'OWNER', groupIds: ['PG-001', 'PG-999', 'PG-002'] });
  assert.equal(withGhost.length, 6, '2 个有效组 × 3 窗口');
  assert.deepEqual([...new Set(withGhost.map((x) => x.groupCode))], ['PG-001', 'PG-002']);

  // groupIds 为空 → 回退到 designatedMembers.memberIds 反查所属组
  const noGroups = windowsOfUser(d, { role: 'OWNER', userId: owner.id, groupIds: [] });
  assert.ok(noGroups.length >= 3, '应能通过 memberIds 反查到至少 1 个组');
  assert.ok(noGroups.every((x) => x.groupCode === 'PG-001' || x.groupCode.startsWith('PG-')), '反查出的组必须真实存在');

  // 完全无身份信息 → 空数组，不抛错
  assert.deepEqual(windowsOfUser(d, { role: 'OWNER' }), []);
  assert.deepEqual(windowsOfUser(d, null), []);
  // 未知角色 fail-closed（canWindow 返回 false）
  assert.deepEqual(windowsOfUser(d, { role: 'GHOST', groupIds: ['PG-001'] }), []);
});
