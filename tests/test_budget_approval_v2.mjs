/**
 * 预算书四步审批流转契约测试（屏 32）
 *
 * POST /api/v2/budget/books/{bookId}/approve  { step: 'design' | 'manager' | 'owner' }
 *
 * 逐条对齐 docs/预算书审批流转_契约裁决_20261205_v1.md §八 的 10 条验收断言。
 * 重点不是「能签」，而是四条防线：
 *   ① step 白名单（ai 步不可补签）② 链式顺序 ③ 席位级跨组隔离 ④ 幂等不覆盖原签字人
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
  return makeIsolatedEngine('bb_ap_', nowArg || undefined, (d) => TMP_DIRS.push(d));
}

// 会话 token 的过期时间：显式固定，不再用 `new Date(Date.now()+3600*1000)`。
// 原来那个写法依赖「跑测试那天的真实时钟」，且与本文件 engine 的 clock 无关 ——
// 属于「测试结果取决于今天是几号」的脆弱性。固定成远期值后行为确定。
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';


const POST = (engine, p, body, token) =>
  engine.request({ method: 'POST', path: p, body, headers: token ? { authorization: `Bearer ${token}` } : {} });
const GET = (engine, p, token, query) =>
  engine.request({ method: 'GET', path: p, query: query || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

const approve = (engine, bookId, step, token) =>
  POST(engine, `/api/v2/budget/books/${bookId}/approve`, { step }, token);

const sign = (engine, bookId, step, token) => approve(engine, bookId, step, token);

/** 定档 + 出稿，返回 bookId。默认 PG-001 / eng_budget / 128㎡ / standard。 */
function prepare(engine, code = 'PG-001', ownerName = 'own001', aiName = 'aib001') {
  const own = mint(engine, ownerName, { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, aiName, { expiresAt: TOKEN_EXPIRES });
  POST(engine, `/api/v2/budget/window/${code}/tier`, { tierKey: 'standard' }, own.token);
  const r = POST(engine, '/api/v2/budget/books', { projectId: code, windowType: 'eng_budget', area: 128 }, aib.token);
  assert.equal(r.status, 200, '前置：出稿应成功');
  return { bookId: r.body.data.book.id, own, aib };
}

const auditCount = (engine, action) => engine.d.audit.filter((a) => a.action === action).length;

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

test('§8.1 approve / step 白名单：ai 与未知值一律 400 INVALID_STEP', () => {
  const engine = makeEngine();
  const { bookId, own } = prepare(engine);

  // ai 步是创建时自动填的，绝不允许通过本端点补签/改签
  let r = approve(engine, bookId, 'ai', own.token);
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'INVALID_STEP');
  assert.match(r.body.message, /ai 步/, 'message 应说明 ai 步不可补签');

  for (const bad of ['', null, undefined, 'approve', 'OWNER', 'Design', 'designs']) {
    r = approve(engine, bookId, bad, own.token);
    assert.equal(r.status, 400, `step=${JSON.stringify(bad)} 应 400`);
    assert.equal(r.body.errCode, 'INVALID_STEP');
  }
  // 前后空白会被 trim，' design ' 视为合法 step（此时失败原因变成权限 403，而不是 400）
  r = approve(engine, bookId, ' design ', own.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'APPROVAL_STEP_FORBIDDEN');
  // 校验失败不得留下任何签字
  const book = engine.d.budgetBooks[0];
  assert.equal(book.approval.design.at, null);
  assert.equal(book.approval.owner.at, null);
});

test('§8.2 顺序链式校验：跳步一律 409 APPROVAL_OUT_OF_ORDER 且指明待签步骤', () => {
  const engine = makeEngine();
  const { bookId } = prepare(engine);
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });

  // design 未签就 manager
  let r = approve(engine, bookId, 'manager', pma.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'APPROVAL_OUT_OF_ORDER');
  assert.match(r.body.message, /设计复核/, 'message 应指向当前待签步骤');

  // design 未签就 owner
  r = approve(engine, bookId, 'owner', own.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'APPROVAL_OUT_OF_ORDER');
  assert.match(r.body.message, /设计复核/);

  // manager 未签就 owner（这是「链式而非前序任一步」的关键反例）
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  assert.equal(approve(engine, bookId, 'design', des.token).status, 200);
  r = approve(engine, bookId, 'owner', own.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'APPROVAL_OUT_OF_ORDER');
  assert.match(r.body.message, /项管审核/, '跳过 manager 必须报 manager 未签，而不是 design');
});

test('§8.3 席位级跨组隔离：des001 签 PG-002 的 design → 403', () => {
  const engine = makeEngine();
  prepare(engine); // PG-001
  const { bookId: book2 } = prepare(engine, 'PG-002', 'own002', 'aib002'); // aib002 服务 PG-002

  const des1 = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES }); // 服务 PG-001/011/021，不含 PG-002
  const r = approve(engine, book2, 'design', des1.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'APPROVAL_STEP_FORBIDDEN');

  // 反过来：des002 也不该能签 PG-001
  const des2 = mint(engine, 'des002', { expiresAt: TOKEN_EXPIRES });
  const book1 = engine.d.budgetBooks.find((b) => String(b.groupCode) === 'PG-001');
  const r2 = approve(engine, book1.id, 'design', des2.token);
  assert.equal(r2.status, 403);
  assert.equal(r2.body.errCode, 'APPROVAL_STEP_FORBIDDEN');
});

test('§8.4 角色不符：own001 签 design、des001 签 owner 均 403', () => {
  const engine = makeEngine();
  const { bookId } = prepare(engine);
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });

  for (const [step, who] of [['design', own], ['manager', own], ['owner', des], ['design', aib], ['owner', aib]]) {
    const r = approve(engine, bookId, step, who.token);
    assert.equal(r.status, 403, `${who.acc.role} 不应能签 ${step}`);
    assert.equal(r.body.errCode, 'APPROVAL_STEP_FORBIDDEN');
  }
  assert.equal(engine.d.budgetBooks[0].status, 'DRAFT', '全程不得推进状态');
});

test('§8.5 幂等（同一人）：重复签 changed:false，不写审计、不刷 updatedAt', () => {
  const engine = makeEngine();
  const { bookId } = prepare(engine);
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });

  const first = approve(engine, bookId, 'design', des.token);
  assert.equal(first.status, 200);
  assert.equal(first.body.data.changed, true);
  assert.equal(first.body.data.status, 'PENDING');
  assert.equal(first.body.data.nextStep, 'manager');

  const auditAfterFirst = auditCount(engine, 'BUDGET_BOOK_APPROVED');
  const atAfterFirst = engine.d.budgetBooks[0].approval.design.at;

  for (let i = 0; i < 2; i += 1) {
    const again = approve(engine, bookId, 'design', des.token);
    assert.equal(again.status, 200);
    assert.equal(again.body.data.changed, false);
    assert.equal(again.body.data.status, 'PENDING');
    assert.equal(again.body.data.nextStep, 'manager', '幂等命中时 nextStep 仍应正确');
  }
  assert.equal(auditCount(engine, 'BUDGET_BOOK_APPROVED'), auditAfterFirst, '幂等命中不得写审计');
  assert.equal(engine.d.budgetBooks[0].approval.design.at, atAfterFirst, '幂等命中不得刷新签字时间');
});

test('§8.6 幂等（换人，ADMIN 代签）：changed:false 且不覆盖原签字人', () => {
  const engine = makeEngine();
  const { bookId } = prepare(engine);
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });

  approve(engine, bookId, 'design', des.token);
  const auditBefore = auditCount(engine, 'BUDGET_BOOK_APPROVED');

  const r = approve(engine, bookId, 'design', admin.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.changed, false);
  // approval[x].by 语义是「谁签的」，被 ADMIN 覆盖就等于审计链断裂
  assert.equal(engine.d.budgetBooks[0].approval.design.by, des.acc.id, '原签字人必须保留');
  assert.equal(auditCount(engine, 'BUDGET_BOOK_APPROVED'), auditBefore, '代签已签步不写审计');
});

test('§8.7 PENDING 触发点：design 签完才转 PENDING，之前保持 DRAFT', () => {
  const engine = makeEngine();
  const { bookId } = prepare(engine);
  assert.equal(engine.d.budgetBooks[0].status, 'DRAFT', '出稿后是 DRAFT（未被访问即「审批中」语义不实）');

  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const r = approve(engine, bookId, 'design', des.token);
  assert.equal(r.body.data.status, 'PENDING');

  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  const r2 = approve(engine, bookId, 'manager', pma.token);
  assert.equal(r2.body.data.status, 'PENDING', 'manager 签完仍是 PENDING（只有 owner 才 CONFIRMED）');
});

test('§8.8 四步齐：book/window CONFIRMED + flowStates.percent=80 + 流程字段不动', () => {
  const engine = makeEngine();
  const { bookId } = prepare(engine);
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const flowBefore = JSON.parse(JSON.stringify(engine.d.flowStates.find((x) => String(x.projectId) === 'PG-001')));

  approve(engine, bookId, 'design', des.token);
  approve(engine, bookId, 'manager', pma.token);
  const r = approve(engine, bookId, 'owner', own.token);

  assert.equal(r.status, 200);
  assert.equal(r.body.data.changed, true);
  assert.equal(r.body.data.status, 'CONFIRMED');
  assert.equal(r.body.data.nextStep, null, '四步齐 → nextStep 为 null');
  assert.ok(r.body.data.window, '§七：owner 步必须返回窗口对象');
  assert.equal(r.body.data.window.status, 'CONFIRMED');

  const book = engine.d.budgetBooks[0];
  assert.equal(book.status, 'CONFIRMED');
  assert.ok(book.confirmedAt, 'confirmedAt 必须写入');
  assert.deepEqual(
    [book.approval.ai.by, book.approval.design.by, book.approval.manager.by, book.approval.owner.by],
    ['gacct-aib-001', 'gacct-des-001', 'gacct-pma-001', 'gacct-own-001'],
  );

  assert.equal(engine.d.budgetWindows[0].status, 'CONFIRMED');
  assert.equal(engine.d.budgetWindows[0].updatedAt, book.approval.owner.at);

  const flow = engine.d.flowStates.find((x) => String(x.projectId) === 'PG-001');
  assert.equal(flow.percent, 80, 'CONFIRMED → 80');
  assert.equal(flow.currentStage, flowBefore.currentStage, 'currentStage 不得改');
  assert.equal(flow.nextStage, flowBefore.nextStage, 'nextStage 不得改');
  assert.equal(flow.currentOrder, flowBefore.currentOrder, 'currentOrder 不得改');
  assert.notEqual(flow.updatedAt, flowBefore.updatedAt, 'flowStates.updatedAt 必须随 percent 刷新');

  // 两条审计分开：每步一条 APPROVED（3 条）+ 终态一条 CONFIRMED
  assert.equal(auditCount(engine, 'BUDGET_BOOK_APPROVED'), 3);
  assert.equal(auditCount(engine, 'BUDGET_BOOK_CONFIRMED'), 1);
  const confirmedAudit = engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_CONFIRMED').pop();
  assert.equal(JSON.parse(confirmedAudit.detail).amountTotal, 117760);
});

test('§8.9 闭环：四步齐后再定档 → 409 WINDOW_LOCKED', () => {
  const engine = makeEngine();
  const { bookId, own } = prepare(engine);
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });

  approve(engine, bookId, 'design', des.token);
  approve(engine, bookId, 'manager', pma.token);
  approve(engine, bookId, 'owner', own.token);
  assert.equal(engine.d.budgetWindows[0].status, 'CONFIRMED');

  // 窗口 CONFIRMED 后，定档端点（上一轮实现）必须拒绝改档
  const r = POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: 'luxury' }, own.token);
  assert.equal(r.status, 409, '衔接点：窗口已确认后不得再改档');
  assert.equal(r.body.errCode, 'WINDOW_LOCKED');
  assert.equal(engine.d.budgetWindows[0].tierKey, 'standard', '被拒时档位不得变化');
});

test('§8.10′ 多版本不变式：重议后新版本 owner 签通过 → 旧版 SUPERSEDED，active 恒 1 条', () => {
  const engine = makeEngine();
  const { bookId: v1, own, aib } = prepare(engine);
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });

  // v1 走到 CONFIRMED
  approve(engine, v1, 'design', des.token);
  approve(engine, v1, 'manager', pma.token);
  approve(engine, v1, 'owner', own.token);
  assert.equal(engine.d.budgetBooks.find((b) => b.id === v1).status, 'CONFIRMED');

  // 旧契约下这里直接出稿再 409；新契约要求**先由业主重议**把窗口拉回 NEGOTIATING
  const blocked = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 140 }, aib.token);
  assert.equal(blocked.status, 409, '已确认窗口不得直接出稿');
  assert.equal(blocked.body.errCode, 'WINDOW_NOT_NEGOTIATING');

  const reneg = POST(engine, '/api/v2/budget/window/PG-001/renegotiate', { reason: '业主想调整主材配置' }, own.token);
  assert.equal(reneg.status, 200);
  assert.equal(reneg.body.data.window.status, 'NEGOTIATING');

  const v2 = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 140 }, aib.token).body.data.book.id;
  assert.equal(engine.d.budgetBooks.length, 2);

  approve(engine, v2, 'design', des.token);
  approve(engine, v2, 'manager', pma.token);
  const r = approve(engine, v2, 'owner', own.token);

  // 不再 409：owner 签通过是「旧版被取代」的唯一触发点
  assert.equal(r.status, 200);
  assert.equal(r.body.data.status, 'CONFIRMED');

  const old = engine.d.budgetBooks.find((b) => b.id === v1);
  assert.equal(old.status, 'SUPERSEDED', '旧版必须转 SUPERSEDED，不能与新版并存两个 CONFIRMED');
  assert.equal(old.supersededBy, v2, 'supersededBy 存的是后继【书】id');
  assert.ok(old.supersededAt);

  // 不变式 I1：CONFIRMED + LOCKED 合计至多 1 条
  const active = engine.d.budgetBooks.filter((b) => b.status === 'CONFIRMED' || b.status === 'LOCKED');
  assert.equal(active.length, 1);
  assert.equal(active[0].id, v2);

  // 窗口指针切到新版，状态仍 CONFIRMED
  const win = engine.d.budgetWindows.find((x) => x.windowType === 'eng_budget');
  assert.equal(win.status, 'CONFIRMED');
  assert.equal(win.currentBookId, v2, '§3.3 指针只在 owner 签署时切换');

  // 取代审计带 byOperator（签新版的业主）——取代不是他主动做的，而是签字的后果
  const sup = engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_SUPERSEDED').pop();
  const detail = JSON.parse(sup.detail);
  assert.equal(detail.bookId, v1);
  assert.equal(detail.supersededByBook, v2);
  assert.equal(detail.byOperator, own.acc.id);
  assert.equal(detail.wasLocked, false);
});

test('审批 / 停组与终态：SUSPENDED 403 优先于一切；LOCKED/CONFIRMED 的书不能再签', () => {
  const engine = makeEngine();
  const { bookId } = prepare(engine);
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });

  // 停组：ADMIN 同样被拦（组级冻结，不是身份问题）
  engine.d.groups.find((g) => String(g.code) === 'PG-001').status = 'SUSPENDED';
  let r = approve(engine, bookId, 'design', des.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'GROUP_SUSPENDED');
  r = approve(engine, bookId, 'design', admin.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'GROUP_SUSPENDED');
  assert.equal(engine.d.budgetBooks[0].approval.design.at, null);

  engine.d.groups.find((g) => String(g.code) === 'PG-001').status = 'ACTIVE';

  // LOCKED 终态
  engine.d.budgetBooks[0].status = 'LOCKED';
  r = approve(engine, bookId, 'design', des.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'BOOK_LOCKED');

  // CONFIRMED 之后任何步都是 BOOK_CONFIRMED（优先于幂等分支，不能返回 changed:false）
  engine.d.budgetBooks[0].status = 'CONFIRMED';
  for (const step of ['design', 'manager', 'owner']) {
    const rr = approve(engine, bookId, step, admin.token);
    assert.equal(rr.status, 409, `已确认的书签 ${step} 应 409`);
    assert.equal(rr.body.errCode, 'BOOK_CONFIRMED');
  }

  // book 不存在
  const missing = approve(engine, 'bb-PG-001-eng_budget-99', 'design', des.token);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.errCode, 'BOOK_NOT_FOUND');

  // 未登录
  assert.equal(approve(engine, bookId, 'design', null).status, 401);
});

test('GET books / nextStep：四态逐级正确，且与 POST approve 的返回值完全一致', () => {
  const engine = makeEngine();
  const { bookId, own, aib } = prepare(engine);
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  const listNs = () => GET(engine, '/api/v2/budget/books', aib.token, {
    projectId: 'PG-001', windowType: 'eng_budget',
  }).body.data.items[0].nextStep;

  // DRAFT（只签了 ai）→ design
  assert.equal(listNs(), 'design', 'DRAFT 书应待设计复核');

  // 每一步都要求：GET 的 nextStep 与 POST 响应里的 nextStep 对得上
  const steps = [
    ['design', des, 'manager'],
    ['manager', pma, 'owner'],
    ['owner', own, null],
  ];
  for (const [step, who, want] of steps) {
    const r = approve(engine, bookId, step, who.token);
    assert.equal(r.status, 200);
    assert.equal(r.body.data.nextStep, want, `POST ${step} 后 nextStep 应为 ${want}`);
    assert.equal(listNs(), want, `GET 的 nextStep 必须与 POST 一致（${step} 之后）`);
  }
  // 四步齐 → CONFIRMED → null（前端据此隐藏签署按钮）
  assert.equal(engine.d.budgetBooks[0].status, 'CONFIRMED');
  assert.equal(listNs(), null);
});

test('GET books / nextStep：重议后的 v2 停在 PENDING 时仍指向 owner；取代后 v1 为 null', () => {
  const engine = makeEngine();
  const { bookId: v1, own, aib } = prepare(engine);
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });

  // v1 走到 CONFIRMED
  approve(engine, v1, 'design', des.token);
  approve(engine, v1, 'manager', pma.token);
  approve(engine, v1, 'owner', own.token);

  // 重议 → v2：design/manager 签完停 PENDING（旧契约下这里会被 409 挡住，现在签完才取代）
  POST(engine, '/api/v2/budget/window/PG-001/renegotiate', { reason: '材料配置调整' }, own.token);
  const v2 = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 140 }, aib.token).body.data.book.id;
  approve(engine, v2, 'design', des.token);
  approve(engine, v2, 'manager', pma.token);

  const mid = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' }).body.data.items;
  assert.equal(mid.find((x) => x.version === 2).status, 'PENDING');
  assert.equal(mid.find((x) => x.version === 2).nextStep, 'owner', '待业主确认时必须指向 owner');
  // 此时 v1 仍是 CONFIRMED（合同继续按它执行），四步已齐 → null
  assert.equal(mid.find((x) => x.version === 1).nextStep, null);

  // owner 签完 → v2 CONFIRMED / v1 SUPERSEDED，两者 nextStep 都是 null（终态无待签步）
  approve(engine, v2, 'owner', own.token);
  const after = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' }).body.data.items;
  assert.equal(after.find((x) => x.version === 2).status, 'CONFIRMED');
  assert.equal(after.find((x) => x.version === 2).nextStep, null);
  assert.equal(after.find((x) => x.version === 1).status, 'SUPERSEDED');
  assert.equal(after.find((x) => x.version === 1).nextStep, null, 'SUPERSEDED 是终态，不应再有待签步');
  assert.equal(after.find((x) => x.version === 1).statusLabel, '已被取代');

  // LOCKED 也必须是 null（终态不再有待签步）
  engine.d.budgetBooks.find((b) => b.id === v1).status = 'LOCKED';
  const locked = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' }).body.data.items;
  assert.equal(locked.find((x) => x.version === 1).nextStep, null);
});

test('审批 / 响应契约：window 只在 owner 步返回对象，nextStep 逐级推进', () => {
  const engine = makeEngine();
  const { bookId } = prepare(engine);
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });

  const steps = [
    ['design', des, 'manager'],
    ['manager', pma, 'owner'],
    ['owner', own, null],
  ];
  for (const [step, who, wantNext] of steps) {
    const r = approve(engine, bookId, step, who.token);
    assert.equal(r.status, 200);
    const d = r.body.data;
    assert.deepEqual(Object.keys(d).sort(), ['book', 'changed', 'nextStep', 'status', 'step', 'window'].sort());
    assert.equal(d.step, step);
    assert.equal(d.changed, true);
    assert.equal(d.nextStep, wantNext, `${step} 之后 nextStep 应为 ${wantNext}`);
    // window 只在最终确认时返回对象，避免前端误以为中间步骤改了窗口
    if (step === 'owner') assert.equal(d.window.status, 'CONFIRMED');
    else assert.equal(d.window, null, `${step} 步不应返回窗口对象`);
    assert.equal(d.book.approval[step].by, who.acc.id);
  }
});
