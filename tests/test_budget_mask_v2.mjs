/**
 * M2 + M3 反例测试（预算域金额边界收口）
 *
 * 依据：docs/任务卡_M2M3_未拆分暴露总价与金额白名单_20261216_v1.md §八 反例清单
 *   M2（B1~B7）：未拆分时材料/劳务窗口不得给出整屋总额（windowAmountOf → 'pending_split'）
 *   M3（C1~C7）：预算读端点按金额可见性裁剪字段（AI_DOC 白名单外，不看钱）
 *   E6：旧数据 area=null / 脏 area 下 GET /windows 不 500（M1 的降级仍生效）
 *
 * 【两条改动分别是什么】
 *   M2 改的是「钱从哪来」：无 split.lists 时 mat/labor 一律 null + amountSource='pending_split'
 *      （budget_window.js 的 windowAmountOf，纯函数层，engine 与脚本共用）。
 *   M3 改的是「钱给谁看」。**2026-12-16 team-lead 裁决修正：不是按角色一刀切**，见下。
 *
 * 【M3 的最终口径（两读端点不同，这是刻意的）】
 *   GET /api/v2/budget/windows —— 「白名单 + 窗口归属」两级：
 *     ① 金额白名单 canMoneyArchive(role)（ADMIN/OWNER/DESIGN/PROJECT_ADMIN/AI_BUDGET）→ 看全部窗口。
 *     ② 非白名单角色只能看**自己那张清单**所在窗口的金额：
 *        SUPPLIER × mat_budget（材料 + 辅材）、CONTRACTOR × labor_budget（劳务）。
 *        其余组合（SUPPLIER 看 labor_budget、任何人看 eng_budget 的整屋总价、AI_DOC 看任意窗口）
 *        → amountTotal / segments / amountBasis 置 null + masked:true（amountSource 保留）。
 *     ③ amountSource === 'pending_split' 的窗口（M2：还没拆分、这笔钱不存在）**不标 masked**，
 *        null 与 'pending_split' 原样透传 —— 「待拆分」不是「你看不到」。
 *     依据：既有裁决 Q-16 / N-01（auth.js:225-231）、A-11 / T-19：报价清单是定向流程单据、
 *     不受金额裁剪；拆出清单后材料商必须看得到自己那张清单的钱，否则 S-05/S-06 断链。
 *   GET /api/v2/budget/books —— 仍按 canMoneyArchive 一律裁剪（非白名单全档 null + masked）。
 *     理由：供应商要看的清单走 quotes（定向单据），不走 budgetBooks；budgetBooks 是业主侧
 *     整屋预算书，其 amountTotal 就是整屋总价（M2 要挡的那个数）。
 *
 * 【F1（QA 复验打回后补齐，2026-12-16）】
 *   GET /budget/books 的条目里除 unitPrice / amountTotal / segments 外，还有三处带钱：
 *   `split`（split.lists.*.amount）、`checks`（detail 文本里的数字）、`health`
 *   （total.bookTotal / deviation.bookTotal）。只挡前三个 = 「masked:true 与明文 117760 并存」的
 *   假脱敏。现在 canMoney=false 时这三项也一并 null（见 engine.js 的【F1】注释）。
 *
 * 【F2（同批修）】windowAmountOf 在 split.lists 存在、但取不到**本窗口那张清单**的数字时
 *   （lists 为空对象 / 缺 material·auxiliary·labor / 金额不是有限数），mat/labor 一律
 *   pending_split，绝不回落整屋 117760（eng 不受影响）。
 *
 * 【F5（同批修）】scripts/repair_budget_currentbook_20261205.mjs 的 checkSlots 自检断言按
 *   M2 契约更新（eng=117760/tier_total/measured；mat/labor=待拆分 null 或各清单金额），
 *   本文件直接 import 它做单测 —— 它现在有 isMain 守卫，import 不会触发 main()。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeIsolatedEngine, mint } from './helpers_v2.mjs';
import { windowAmountOf } from '../shared/budget_window.js';
import { canMoneyArchive } from '../shared/auth.js';
// F5：修复脚本的自检函数（已加 isMain 守卫，import 不会触发 main()）
import { checkSlots } from '../scripts/repair_budget_currentbook_20261205.mjs';

const TMP_DIRS = [];
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';

function makeEngine() {
  return makeIsolatedEngine('m2m3_', undefined, (dir) => TMP_DIRS.push(dir));
}

const POST = (engine, p, body, token) =>
  engine.request({ method: 'POST', path: p, body: body || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });
const GET = (engine, p, token, query) =>
  engine.request({ method: 'GET', path: p, query: query || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

/** 单组视角的窗口列表（PG-001） */
const windowItems = (engine, token) =>
  GET(engine, '/api/v2/budget/windows', token, { projectId: 'PG-001' }).body.data.items;

/** 从窗口列表里取某个窗口（取不到就直接断言失败，避免 undefined.equal 的伪通过） */
function win(items, wt) {
  const it = (items || []).find((x) => x.windowType === wt);
  assert.ok(it, `窗口列表里应有 ${wt}`);
  return it;
}

const bookItems = (engine, token, wt = 'eng_budget') =>
  GET(engine, '/api/v2/budget/books', token, { projectId: 'PG-001', windowType: wt }).body.data.items;

/** 定档 + 出一版 eng 书（**不拆分**）—— B1~B3、B6、C1~C5 的公共前置 */
function setup({ tierKey = 'standard', area = 128, withBook = true } = {}) {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey, area }, own.token);
  let book = null;
  if (withBook) {
    book = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area }, aib.token).body.data.book;
  }
  return { engine, own, aib, book };
}

/** setup + 四步签完（CONFIRMED）—— 拆分的前置 */
function confirmedSetup() {
  const ctx = setup();
  const des = mint(ctx.engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(ctx.engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  for (const [step, tok] of [['design', des.token], ['manager', pma.token], ['owner', ctx.own.token]]) {
    const r = POST(ctx.engine, `/api/v2/budget/books/${ctx.book.id}/approve`, { step }, tok);
    assert.equal(r.status, 200, `approve ${step} 应 200`);
  }
  return { ...ctx, des, pma };
}

const splitBook = (engine, id, token) => POST(engine, `/api/v2/budget/books/${id}/split`, {}, token);
const unsplitBook = (engine, id, token) => POST(engine, `/api/v2/budget/books/${id}/unsplit`, {}, token);

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

/* ============================== M2（未拆分不暴露总价） ============================== */

test('M2-B1/B2 · 未拆分：SUPPLIER / CONTRACTOR 读不到整屋总额，只见 pending_split', () => {
  const { engine } = setup();

  // B1 · SUPPLIER：可见列不变（canWindow 没动），但两个窗口都没有金额
  const mat = mint(engine, 'mat001', { expiresAt: TOKEN_EXPIRES });
  const rs = GET(engine, '/api/v2/budget/windows', mat.token, { projectId: 'PG-001' });
  assert.equal(rs.status, 200);
  const supItems = rs.body.data.items;
  assert.deepEqual(supItems.map((x) => x.windowType), ['mat_budget', 'labor_budget'],
    'SUPPLIER 的可见窗口列不变（M3 只裁金额，不改可见性）');
  for (const wt of ['mat_budget', 'labor_budget']) {
    const it = win(supItems, wt);
    assert.equal(it.amountTotal, null, `${wt} 未拆分不得给整屋总额（改前是 117760）`);
    assert.equal(it.segments, null, `${wt} 没有金额就没有四段`);
    assert.equal(it.amountBasis, null, `${wt} 没有金额就没有依据（basis 描述的是某笔金额）`);
    assert.equal(it.amountSource, 'pending_split', `${wt} 必须标「待拆分」，与「未定档(null)」区分`);
    // pending_split 不是「你看不到钱」，而是「这笔钱还没拆分出来」→ 不标 masked（A1/A2 的行为基准）
    assert.equal('masked' in it, false, `${wt} 未拆分待定不标 masked`);
  }
  assert.equal(JSON.stringify(supItems).includes('117760'), false, 'SUPPLIER 响应里不得出现整屋总额 117760');

  // B2 · CONTRACTOR：只看 labor_budget，同样 null + pending_split
  const con = mint(engine, 'con001', { expiresAt: TOKEN_EXPIRES });
  const conItems = GET(engine, '/api/v2/budget/windows', con.token, { projectId: 'PG-001' }).body.data.items;
  assert.deepEqual(conItems.map((x) => x.windowType), ['labor_budget']);
  const labor = win(conItems, 'labor_budget');
  assert.equal(labor.amountTotal, null, 'CONTRACTOR 改前看到 117760（整屋总价）');
  assert.equal(labor.amountSource, 'pending_split');
  assert.equal('masked' in labor, false, 'pending_split 不标 masked');
  assert.equal(JSON.stringify(conItems).includes('117760'), false);
});

test('M2-B3 · 未拆分：OWNER / AI_BUDGET / ADMIN 的 eng 窗口仍是 117760 + tier_total（不回归）', () => {
  const { engine } = setup();
  for (const name of ['own001', 'aib001', 'admin']) {
    const u = mint(engine, name, { expiresAt: TOKEN_EXPIRES });
    const items = windowItems(engine, u.token);
    const eng = win(items, 'eng_budget');
    assert.equal(eng.amountTotal, 117760, `${name} 的 eng 金额不变（eng 未拆分仍是整档总额）`);
    assert.equal(eng.amountSource, 'tier_total');
    assert.equal(eng.amountBasis, 'measured');
    const s = eng.segments;
    assert.equal(s.basic + s.material + s.labor + s.other, 117760, 'eng 四段之和仍 === 总额');
    assert.equal('masked' in eng, false, '白名单角色的响应形状不变：不得多出 masked 键');

    // 但同一响应里 mat/labor 已经是 pending_split —— M2 对白名单角色同样生效
    for (const wt of ['mat_budget', 'labor_budget']) {
      const it = win(items, wt);
      assert.equal(it.amountTotal, null, `${name} 看到的 ${wt} 未拆分时不给金额`);
      assert.equal(it.amountSource, 'pending_split');
    }
  }
});

test('M2-B4/B5 + M3-A4/A5 · 拆分后 mat=材料+辅材 67,123 / labor=劳务 50,637（白名单与清单归属角色都能读）', () => {
  const { engine, book, aib, own } = confirmedSetup();
  const r = splitBook(engine, book.id, aib.token);
  assert.equal(r.status, 200);

  const items = windowItems(engine, own.token);
  const eng = win(items, 'eng_budget');
  const matW = win(items, 'mat_budget');
  const laborW = win(items, 'labor_budget');
  assert.equal(eng.amountTotal, 117760, 'eng 拆分后仍是整屋总额');
  assert.equal(eng.amountSource, 'tier_total');
  assert.equal(matW.amountTotal, 58880 + 8243, 'mat = 材料 + 辅材（屏 34 matTotal）');
  assert.equal(matW.amountSource, 'split_material');
  assert.equal(laborW.amountTotal, 50637, 'labor = 劳务（屏 37）');
  assert.equal(laborW.amountSource, 'split_labor');
  assert.equal(matW.segments, null, '清单口径不套四段');
  assert.equal(laborW.segments, null);

  // 【A4/A5 契约 · 2026-12-16 team-lead 裁决修正】M3 在 /windows 上按「白名单 + 窗口归属」分级：
  //   非白名单角色能看**自己那张清单**所在窗口的金额 —— SUPPLIER × mat_budget（材料+辅材）、
  //   CONTRACTOR × labor_budget（劳务）。依据：Q-16 / N-01、A-11 / T-19（报价清单是定向流程单据，
  //   不受金额裁剪；否则供应商收到的报价金额全为 null，S-05/S-06 断链）。
  const sup = mint(engine, 'mat001', { expiresAt: TOKEN_EXPIRES });
  const supItems = windowItems(engine, sup.token);
  const supMat = win(supItems, 'mat_budget');
  assert.equal(supMat.amountTotal, 58880 + 8243, 'A4：SUPPLIER 看 mat = 材料 + 辅材 67,123');
  assert.equal(supMat.amountTotal, 67123);
  assert.equal(supMat.amountSource, 'split_material');
  assert.equal(supMat.segments, null, '清单口径不套四段');
  assert.equal('masked' in supMat, false, 'A4：这是他自己那张清单的钱，不标 masked');
  assert.equal(supMat.amountBasis, 'measured', '自己的清单金额 → 依据照给（实测面积）');

  const con = mint(engine, 'con001', { expiresAt: TOKEN_EXPIRES });
  const conLabor = win(windowItems(engine, con.token), 'labor_budget');
  assert.equal(conLabor.amountTotal, 50637, 'A5：CONTRACTOR 看 labor = 劳务 50,637');
  assert.equal(conLabor.amountSource, 'split_labor');
  assert.equal(conLabor.segments, null);
  assert.equal('masked' in conLabor, false);
});

test('M2-B6 · 未定档（tierKey 为空）：amountTotal / amountSource 都是 null，不是 pending_split', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const mat = mint(engine, 'mat001', { expiresAt: TOKEN_EXPIRES });

  for (const it of windowItems(engine, own.token)) {
    assert.equal(it.amountTotal, null);
    assert.equal(it.amountSource, null, '未定档是 null（连口径都没有），不能是 pending_split');
  }
  // SUPPLIER 侧同样是 null —— 「待拆分」前提是已定档，没定档谈不上待拆分
  for (const it of windowItems(engine, mat.token)) {
    assert.equal(it.amountTotal, null);
    assert.equal(it.amountSource, null);
  }

  // 对照：一旦定档，SUPPLIER 的 mat 立刻变 pending_split（而不是 null，也不是 117760）
  POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: 'standard', area: 128 }, own.token);
  const after = win(windowItems(engine, mat.token), 'mat_budget');
  assert.equal(after.amountTotal, null);
  assert.equal(after.amountSource, 'pending_split');
});

test('M2-B7 · unsplit 之后：回退 pending_split，不是整屋总额', () => {
  const { engine, book, aib, own } = confirmedSetup();
  assert.equal(splitBook(engine, book.id, aib.token).status, 200);
  const before = windowItems(engine, own.token);
  assert.equal(win(before, 'mat_budget').amountTotal, 67123, '拆后 mat = 58880 + 8243');

  const r = unsplitBook(engine, book.id, aib.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.book.split, undefined, 'split 整块删除 —— 这就是「未拆」的判据');

  const after = windowItems(engine, own.token);
  assert.equal(win(after, 'eng_budget').amountTotal, 117760, 'eng 仍回整档总额');
  assert.equal(win(after, 'eng_budget').amountSource, 'tier_total');
  for (const wt of ['mat_budget', 'labor_budget']) {
    const it = win(after, wt);
    assert.equal(it.amountTotal, null, `${wt} 撤回拆分后回「待拆分待定」，不是 117760`);
    assert.equal(it.amountSource, 'pending_split');
    assert.equal(it.amountBasis, null);
  }
  // 供应商侧：撤回拆分不得让他重新看到整屋总价
  const sup = mint(engine, 'mat001', { expiresAt: TOKEN_EXPIRES });
  assert.equal(JSON.stringify(windowItems(engine, sup.token)).includes('117760'), false);
});

test('M2 · 纯函数层：windowAmountOf 的 pending_split 分支，eng / 已拆 / 未定档三条分支不变', () => {
  const wMat = { windowType: 'mat_budget', area: 128 };
  const wLabor = { windowType: 'labor_budget', area: 128 };
  const wEng = { windowType: 'eng_budget', area: 128 };
  const split = {
    amountTotal: 117760,
    lists: { material: { amount: 58880 }, auxiliary: { amount: 8243 }, labor: { amount: 50637 } },
  };
  const none = { amountTotal: null, segments: null, amountBasis: null, amountSource: null };

  // 未拆分 → mat/labor 一律 pending_split（四项里三项 null，没有可反推金额的字段）
  for (const w of [wMat, wLabor]) {
    assert.deepEqual(windowAmountOf(w, 'standard'), {
      amountTotal: null, segments: null, amountBasis: null, amountSource: 'pending_split',
    });
    // split 传了个没有 lists 的对象 → 仍按「没拆」处理（与「已拆判据是 split.lists」一致）
    assert.equal(windowAmountOf(w, 'standard', { amountTotal: 117760 }).amountSource, 'pending_split');
  }

  // eng 未拆分：完全不变（整档总额 + 四段）
  const engUnsplit = windowAmountOf(wEng, 'standard');
  assert.equal(engUnsplit.amountTotal, 117760);
  assert.equal(engUnsplit.amountSource, 'tier_total');
  assert.equal(engUnsplit.amountBasis, 'measured');
  assert.equal(engUnsplit.segments.basic, 16486);

  // 已拆分：mat/labor 走清单口径，eng 仍整档（三条「已拆」分支一字未改）
  assert.equal(windowAmountOf(wMat, 'standard', split).amountTotal, 58880 + 8243);
  assert.equal(windowAmountOf(wMat, 'standard', split).amountSource, 'split_material');
  assert.equal(windowAmountOf(wMat, 'standard', split).segments, null);
  assert.equal(windowAmountOf(wLabor, 'standard', split).amountTotal, 50637);
  assert.equal(windowAmountOf(wLabor, 'standard', split).amountSource, 'split_labor');
  assert.equal(windowAmountOf(wEng, 'standard', split).amountTotal, 117760);
  assert.equal(windowAmountOf(wEng, 'standard', split).amountSource, 'tier_total');

  // 未定档 / 窗口不存在：四项全 null（与 pending_split 区分开）
  assert.deepEqual(windowAmountOf(wMat, null), none);
  assert.deepEqual(windowAmountOf(null, 'standard'), none);

  // 面积非法（M1 的 catch）：mat 也降级为 none，不抛错 —— 脏数据不得把读端点打 500
  assert.deepEqual(windowAmountOf({ windowType: 'mat_budget', area: 100000 }, 'standard'), none);
});

/* ============================== M3（金额白名单） ============================== */

test('M3-C1 · AI_DOC 读 GET /budget/books：unitPrice / amountTotal / segments 全 null + masked', () => {
  const { engine } = setup();
  const aid = mint(engine, 'aid001', { expiresAt: TOKEN_EXPIRES });
  const r = GET(engine, '/api/v2/budget/books', aid.token, { projectId: 'PG-001', windowType: 'eng_budget' });
  assert.equal(r.status, 200, '可见性不变：AI_DOC 仍能读 eng_budget 的预算书列表');

  const it = r.body.data.items[0];
  assert.ok(it, '应有一版书');
  assert.equal(it.unitPrice, null, '改前是 920');
  assert.equal(it.amountTotal, null, '改前是 117760');
  assert.equal(it.segments, null, '改前四段齐全');
  assert.equal(it.masked, true, '与 auth.js shapeRecord 同一个 masked 约定');

  // 非金额的流程字段一个都没少（它们是流程字段，不是钱）
  assert.equal(it.id, 'bb-PG-001-eng_budget-1');
  assert.equal(it.version, 1);
  assert.equal(it.tierKey, 'standard');
  assert.equal(it.area, 128);
  assert.equal(it.status, 'DRAFT');
  assert.equal(it.statusLabel, '草稿');

  // 注：本条只锁卡内点名的三个字段。条目里的 split / checks / health 仍带金额
  //（见文件头【已知边界①】），本卡未授权扩大裁剪面。
});

test('M3-C2 · AI_DOC 读 GET /budget/windows：金额字段 null，eng 标 masked、pending_split 不标', () => {
  const { engine } = setup();
  const aid = mint(engine, 'aid001', { expiresAt: TOKEN_EXPIRES });
  const r = GET(engine, '/api/v2/budget/windows', aid.token, { projectId: 'PG-001' });
  assert.equal(r.status, 200);

  const items = r.body.data.items;
  assert.deepEqual(items.map((x) => x.windowType), ['eng_budget', 'mat_budget', 'labor_budget'],
    '三窗口可见性不变（AI_DOC 在 WINDOW_MATRIX 里三列全 w）');
  for (const it of items) {
    assert.equal(it.amountTotal, null);
    assert.equal(it.segments, null);
    assert.equal(it.amountBasis, null, 'basis + area + 公开档位单价可以倒推金额，必须一起挡');
    // 流程字段照常
    assert.equal(it.tierKey, 'standard');
    assert.equal(it.area, 128);
    assert.equal(it.status, 'NEGOTIATING', '定档后窗口进入预算中 —— 窗口状态仍是流程字段，照常给');
    assert.equal(typeof it.seatCount, 'number');
    assert.ok(it.seatRoles.length > 0);
  }
  // eng：AI_DOC 既不在金额白名单、也不是任何清单的归属角色 → 真裁剪，标 masked
  assert.equal(win(items, 'eng_budget').masked, true, 'AI_DOC 看 eng 的整屋总价 → 裁掉 + masked');
  assert.equal(win(items, 'eng_budget').amountSource, 'tier_total', '口径标记仍可读（不含数额）');
  // mat/labor：M2 的 pending_split（还没拆，这笔钱不存在）→ 不标 masked
  for (const wt of ['mat_budget', 'labor_budget']) {
    const it = win(items, wt);
    assert.equal(it.amountSource, 'pending_split');
    assert.equal('masked' in it, false, `${wt} 未拆分待定不标 masked —— 不是「不给你看」而是「还没这笔钱」`);
  }
  assert.equal(JSON.stringify(items).includes('117760'), false, '整个 items 里不得出现金额');

  // F1 的残留只存在于 /books：/windows 的 item 本来就没有 split / checks / health 这类派生字段。
  // 锁死键集合：被裁剪的窗口 = 原来那 17 个键 + masked，一个都不许多。
  assert.deepEqual(Object.keys(items[0]).sort(), [
    'amountBasis', 'amountSource', 'amountTotal', 'area', 'currentBookId', 'exists', 'groupCode', 'id',
    'masked', 'seatCount', 'seatRoleCount', 'seatRoles', 'segments', 'status', 'statusLabel', 'tierKey',
    'windowLabel', 'windowType',
  ].sort(), '/windows 响应里不得冒出 split / checks / health 等带钱派生字段');
});

test('M3 · 窗口归属例外只对「自己那张清单」生效：SUPPLIER 看 labor 仍被挡，CONTRACTOR 看不到 mat', () => {
  const { engine, book, aib } = confirmedSetup();
  assert.equal(splitBook(engine, book.id, aib.token).status, 200);

  const sup = mint(engine, 'mat001', { expiresAt: TOKEN_EXPIRES });
  const supItems = windowItems(engine, sup.token);
  // SUPPLIER 在 WINDOW_MATRIX 里 mat_budget 与 labor_budget 都可见（labor 是 'w'，为结算写授权）
  assert.deepEqual(supItems.map((x) => x.windowType), ['mat_budget', 'labor_budget']);
  assert.equal(win(supItems, 'mat_budget').amountTotal, 67123, '自己的清单 → 给钱');
  const supLabor = win(supItems, 'labor_budget');
  assert.equal(supLabor.amountTotal, null, '别人的清单（劳务）→ 不给钱');
  assert.equal(supLabor.segments, null);
  assert.equal(supLabor.amountBasis, null);
  assert.equal(supLabor.masked, true, '劳务清单归 CONTRACTOR，SUPPLIER 只能看个窗口壳子');
  assert.equal(supLabor.amountSource, 'split_labor', '口径标记保留（不含数额）：前端能说清「这是劳务清单」');
  // 供应商整条响应里不该出现整屋 117760，也不该出现劳务 50637
  const supJson = JSON.stringify(supItems);
  assert.equal(supJson.includes('117760'), false, 'SUPPLIER 不得看到整屋总额');
  assert.equal(supJson.includes('50637'), false, 'SUPPLIER 不得看到劳务清单金额');

  // CONTRACTOR 只能进 labor_budget —— mat_budget 连窗口都不出现（可见性不动）
  const con = mint(engine, 'con001', { expiresAt: TOKEN_EXPIRES });
  const conItems = windowItems(engine, con.token);
  assert.deepEqual(conItems.map((x) => x.windowType), ['labor_budget']);
  assert.equal(JSON.stringify(conItems).includes('67123'), false, 'CONTRACTOR 不得看到材料清单金额');
  assert.equal(win(conItems, 'labor_budget').amountTotal, 50637);
});

test('M3 · 拆分后 AI_DOC 仍全额不可见：eng / mat / labor 三个窗口都 masked（窗口归属例外不适用于 AI_DOC）', () => {
  const { engine, book, aib } = confirmedSetup();
  assert.equal(splitBook(engine, book.id, aib.token).status, 200);

  const aid = mint(engine, 'aid001', { expiresAt: TOKEN_EXPIRES });
  const items = windowItems(engine, aid.token);
  assert.deepEqual(items.map((x) => x.windowType), ['eng_budget', 'mat_budget', 'labor_budget']);
  for (const it of items) {
    assert.equal(it.amountTotal, null, `${it.windowType} 拆后 AI_DOC 仍看不到金额`);
    assert.equal(it.segments, null);
    assert.equal(it.amountBasis, null);
    assert.equal(it.masked, true, `${it.windowType} 标 masked`);
  }
  // 口径标记仍在（拆后不再是 pending_split，但钱照样不给）
  assert.equal(win(items, 'eng_budget').amountSource, 'tier_total');
  assert.equal(win(items, 'mat_budget').amountSource, 'split_material');
  assert.equal(win(items, 'labor_budget').amountSource, 'split_labor');
  const json = JSON.stringify(items);
  for (const n of ['117760', '67123', '50637']) {
    assert.equal(json.includes(n), false, `AI_DOC 的响应里不得出现 ${n}`);
  }

  // books 侧同向：拆后 AI_DOC 仍然三个金额字段 null + masked
  const books = bookItems(engine, aid.token);
  assert.equal(books[0].amountTotal, null);
  assert.equal(books[0].unitPrice, null);
  assert.equal(books[0].segments, null);
  assert.equal(books[0].masked, true);
});

test('M3-C3/C4/C5 · 白名单角色（AI_BUDGET / OWNER / DESIGN / PROJECT_ADMIN / ADMIN）金额仍可见且无 masked', () => {
  const { engine } = setup();
  for (const name of ['aib001', 'own001', 'des001', 'pma001', 'admin']) {
    const u = mint(engine, name, { expiresAt: TOKEN_EXPIRES });
    const items = bookItems(engine, u.token);
    assert.equal(items.length, 1, `${name} 应能读到 eng 书列表`);
    const it = items[0];
    assert.equal(it.unitPrice, 920, `${name} 的单价仍是数字`);
    assert.equal(it.amountTotal, 117760, `${name} 的总额仍是数字`);
    assert.deepEqual(it.segments, { basic: 16486, material: 23552, labor: 45926, other: 31796 });
    assert.equal('masked' in it, false, `${name} 的响应形状不变：不得多出 masked 键`);
  }

  // windows 端点：白名单角色的字段集合锁定为原来那 17 个键（不多不少）
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const w = windowItems(engine, own.token);
  assert.equal('masked' in w[0], false);
  assert.deepEqual(Object.keys(w[0]).sort(), [
    'amountBasis', 'amountSource', 'amountTotal', 'area', 'currentBookId', 'exists', 'groupCode', 'id',
    'seatCount', 'seatRoleCount', 'seatRoles', 'segments', 'status', 'statusLabel', 'tierKey',
    'windowLabel', 'windowType',
  ].sort());
});

test('M3-C6 · 可见性不受 M3 影响：非可见角色仍 403，不可见窗口仍不出现', () => {
  const { engine } = setup();

  // DESIGN 只能进 eng_budget → 读 mat_budget 仍 403
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const r = GET(engine, '/api/v2/budget/books', des.token, { projectId: 'PG-001', windowType: 'mat_budget' });
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'PERMISSION_DENIED');

  // SUPERVISOR 三个预算窗口全无 r → 403
  const sup = mint(engine, 'sup001', { expiresAt: TOKEN_EXPIRES });
  assert.equal(GET(engine, '/api/v2/budget/books', sup.token, { projectId: 'PG-001', windowType: 'eng_budget' }).status, 403);

  // SUPPLIER 读 eng_budget 的书 → 403（M3 裁剪的只是「可见窗口里的金额」，不是放宽可见性）
  const mat = mint(engine, 'mat001', { expiresAt: TOKEN_EXPIRES });
  assert.equal(GET(engine, '/api/v2/budget/books', mat.token, { projectId: 'PG-001', windowType: 'eng_budget' }).status, 403);

  // /windows 侧：SUPPLIER 仍只看到 2 个窗口，不因为 M3 多出 eng_budget
  const ws = GET(engine, '/api/v2/budget/windows', mat.token, { projectId: 'PG-001' });
  assert.deepEqual(ws.body.data.items.map((x) => x.windowType), ['mat_budget', 'labor_budget']);
});

test('M3-C7 · 写端点不受影响：POST /books 与 POST /split 的响应照样带金额', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: 'standard', area: 128 }, own.token);

  const r = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128 }, aib.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.book.amountTotal, 117760, '写端点响应不裁剪（M3 只管读端点）');
  assert.equal(r.body.data.book.unitPrice, 920);
  assert.deepEqual(r.body.data.book.segments, { basic: 16486, material: 23552, labor: 45926, other: 31796 });
  assert.equal('masked' in r.body.data.book, false);

  for (const [step, tok] of [['design', des.token], ['manager', pma.token], ['owner', own.token]]) {
    assert.equal(POST(engine, `/api/v2/budget/books/${r.body.data.book.id}/approve`, { step }, tok).status, 200);
  }
  const sp = splitBook(engine, r.body.data.book.id, aib.token);
  assert.equal(sp.status, 200);
  assert.equal(sp.body.data.split.lists.material.amount, 58880, 'split 响应一列数字没少');
  assert.equal(sp.body.data.split.amountTotal, 117760);
});

test('M3 · 白名单真源：canMoneyArchive 已从 auth.js 导出，engine 复用同一份（无第二份角色数组）', () => {
  for (const role of ['ADMIN', 'OWNER', 'DESIGN', 'PROJECT_ADMIN', 'AI_BUDGET']) {
    assert.equal(canMoneyArchive(role), true, `${role} 应在金额白名单里`);
  }
  for (const role of ['AI_DOC', 'SUPPLIER', 'CONTRACTOR', 'SUPERVISOR', undefined, null, 'GHOST']) {
    assert.equal(canMoneyArchive(role), false, `${role} 不应看到金额`);
  }

  const engineSrc = fs.readFileSync(new URL('../shared/engine.js', import.meta.url), 'utf8');
  assert.equal(engineSrc.includes('canMoneyArchive('), true, 'engine 必须调用 auth 的 canMoneyArchive，而不是自己判角色');
});

/* ============================== E6（脏数据不 500） ============================== */

test('E6 · 旧数据 area=null / 脏 area：GET /windows 不 500（M1 的降级仍生效）', () => {
  const { engine } = setup();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });

  // ① area=null（未测量）：eng 按该档参考面积估算（tier_default），mat/labor 仍是 pending_split
  for (const w of engine.d.budgetWindows) w.area = null;
  let r = GET(engine, '/api/v2/budget/windows', own.token, { projectId: 'PG-001' });
  assert.equal(r.status, 200);
  const eng = win(r.body.data.items, 'eng_budget');
  assert.equal(eng.amountTotal, 117760);
  assert.equal(eng.amountBasis, 'tier_default', '未测量 → 估算口径，不能冒充实测');
  assert.equal(win(r.body.data.items, 'mat_budget').amountSource, 'pending_split');

  // ② 脏面积（M1 区间外）：catch 降级为金额未知，不抛不 500
  for (const w of engine.d.budgetWindows) w.area = 100000;
  r = GET(engine, '/api/v2/budget/windows', own.token, { projectId: 'PG-001' });
  assert.equal(r.status, 200, '脏数据不得把读端点打成 500');
  assert.equal(win(r.body.data.items, 'eng_budget').amountTotal, null);
  assert.equal(win(r.body.data.items, 'mat_budget').amountTotal, null);

  // ③ 供应商侧同样不 500
  const mat = mint(engine, 'mat001', { expiresAt: TOKEN_EXPIRES });
  const rs = GET(engine, '/api/v2/budget/windows', mat.token, { projectId: 'PG-001' });
  assert.equal(rs.status, 200);
  assert.equal(win(rs.body.data.items, 'mat_budget').amountTotal, null);
});

/* ============================== F1（books 的 split/checks/health） ============================== */

test('F1 · AI_DOC 读 GET /budget/books：split / checks / health 一并 null（不再 masked 与明文并存）', () => {
  const { engine, book, aib } = confirmedSetup();
  assert.equal(splitBook(engine, book.id, aib.token).status, 200);

  const aid = mint(engine, 'aid001', { expiresAt: TOKEN_EXPIRES });
  const r = GET(engine, '/api/v2/budget/books', aid.token, { projectId: 'PG-001', windowType: 'eng_budget' });
  assert.equal(r.status, 200);
  const it = r.body.data.items[0];
  assert.equal(it.unitPrice, null);
  assert.equal(it.amountTotal, null);
  assert.equal(it.segments, null);
  assert.equal(it.split, null, 'split.lists.*.amount 就是三张清单的钱 → 必须 null');
  assert.equal(it.checks, null, 'checks 的 detail 文本里含着 117760 → 必须 null');
  assert.equal(it.health, null, 'health.total.bookTotal / deviation.bookTotal 就是整屋总额 → 必须 null');
  assert.equal(it.masked, true);

  // 整条 item 序列化后不得出现任何金额数字（改前 split/checks/health 三处会漏）
  const json = JSON.stringify(it);
  for (const n of ['117760', '58880', '50637', '8243', '16486']) {
    assert.equal(json.includes(n), false, `AI_DOC 的 books 条目里不得出现 ${n}`);
  }
  // 流程字段仍在
  assert.equal(it.tierKey, 'standard');
  assert.equal(it.area, 128);
  assert.equal(it.version, 1);

  // 白名单角色形状不变：split / checks / health 照旧给（且带金额）
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const ito = GET(engine, '/api/v2/budget/books', own.token, { projectId: 'PG-001', windowType: 'eng_budget' })
    .body.data.items[0];
  assert.ok(ito.split && ito.split.lists, 'OWNER 仍能拿 split');
  assert.equal(ito.split.amountTotal, 117760);
  assert.equal(ito.split.lists.material.amount, 58880);
  assert.ok(ito.checks && Array.isArray(ito.checks.items), 'OWNER 仍能拿 checks');
  assert.ok(ito.health && ito.health.total, 'OWNER 仍能拿 health');
  assert.equal(ito.health.total.bookTotal, 117760);
  assert.equal('masked' in ito, false, '白名单角色不多出 masked 键');
});

test('F1 · 供应商读 mat_budget 的旧书（B-S1 之前、整屋口径金额）：同样全裁，不外泄整屋总价', () => {
  const { engine } = setup();
  // 造一条「B-S1 之前产出的 mat_budget 旧书」：带整屋口径的 amountTotal/segments/split
  if (!Array.isArray(engine.d.budgetBooks)) engine.d.budgetBooks = [];
  engine.d.budgetBooks.push({
    id: 'bb-PG-001-mat_budget-1', groupId: 'grp-001', groupCode: 'PG-001', windowType: 'mat_budget',
    version: 1, bookNo: 'YS-2026-001-v1', status: 'CONFIRMED', area: 128, tierKey: 'standard',
    unitPrice: 920, amountTotal: 117760,
    segments: { basic: 16486, material: 23552, labor: 45926, other: 31796 },
    approval: {}, createdAt: '2026-12-01T00:00:00.000Z', createdBy: 'gacct-aib-001',
    split: {
      at: '2026-12-01T00:01:00.000Z', by: 'gacct-aib-001', tierKey: 'standard', amountTotal: 117760,
      lists: { material: { amount: 58880 }, labor: { amount: 50637 }, auxiliary: { amount: 8243 } },
    },
  });

  const sup = mint(engine, 'mat001', { expiresAt: TOKEN_EXPIRES });
  const rs = GET(engine, '/api/v2/budget/books', sup.token, { projectId: 'PG-001', windowType: 'mat_budget' });
  assert.equal(rs.status, 200, 'SUPPLIER 能读 mat_budget 窗口的 books（可见性不动）');
  assert.equal(rs.body.data.items.length, 1, '这条旧书确实下发了 —— 所以必须靠裁剪兜住');
  const it = rs.body.data.items[0];
  for (const k of ['unitPrice', 'amountTotal', 'segments', 'split', 'checks', 'health']) {
    assert.equal(it[k], null, `SUPPLIER 读 books 时 ${k} 必须为 null`);
  }
  assert.equal(it.masked, true);
  const json = JSON.stringify(it);
  for (const n of ['117760', '58880', '50637', '23552']) {
    assert.equal(json.includes(n), false, `SUPPLIER 的 books 条目里不得出现 ${n}`);
  }
});

/* ============================== F2（windowAmountOf 不回落整屋总额） ============================== */

test('F2 · 纯函数：lists 存在但取不到本窗口数字 → pending_split，绝不回落整屋 117760', () => {
  const wMat = { windowType: 'mat_budget', area: 128 };
  const wLabor = { windowType: 'labor_budget', area: 128 };
  const wEng = { windowType: 'eng_budget', area: 128 };
  const pending = { amountTotal: null, segments: null, amountBasis: null, amountSource: 'pending_split' };

  // 每条：[label, split, 该 split 下 mat 是否应 pending, labor 是否应 pending]
  // 混合形态（只有 labor 数字）只能让**缺数的那一侧** pending，另一侧照给 —— 不能反过来「一起置空」。
  const cases = [
    ['lists 是空对象', { lists: {} }, true, true],
    ['只有 labor', { lists: { labor: { amount: 50637 } } }, true, false],
    ['mat 缺 auxiliary', { lists: { material: { amount: 58880 } } }, true, true],
    ['只有 mat 的两个数字', { lists: { material: { amount: 58880 }, auxiliary: { amount: 8243 } } }, false, true],
    ['mat 金额是字符串', { lists: { material: { amount: '58880' }, auxiliary: { amount: 8243 } } }, true, true],
    ['mat 金额是 null', { lists: { material: { amount: null }, auxiliary: { amount: 8243 } } }, true, true],
    ['mat 金额是 NaN', { lists: { material: { amount: Number.NaN }, auxiliary: { amount: 8243 } } }, true, true],
    ['mat 金额是 Infinity', { lists: { material: { amount: Infinity }, auxiliary: { amount: 8243 } } }, true, true],
    ['labor 金额是字符串', { lists: { labor: { amount: '50637' } } }, true, true],
    ['labor 金额缺失', { lists: { material: { amount: 58880 }, auxiliary: { amount: 8243 }, labor: {} } }, false, true],
  ];
  for (const [label, split, matPending, laborPending] of cases) {
    const mat = windowAmountOf(wMat, 'standard', split);
    const labor = windowAmountOf(wLabor, 'standard', split);
    if (matPending) assert.deepEqual(mat, pending, `mat · ${label} → pending_split`);
    else assert.equal(mat.amountSource, 'split_material', `mat · ${label} → 有完整数字就照给`);
    if (laborPending) assert.deepEqual(labor, pending, `labor · ${label} → pending_split`);
    else assert.equal(labor.amountSource, 'split_labor', `labor · ${label} → 有数字就照给`);
    // 关键不变式：mat/labor 永远不出现 tier_total（整屋总额）
    assert.notEqual(mat.amountSource, 'tier_total', `mat · ${label} 不得回落 tier_total`);
    assert.notEqual(labor.amountSource, 'tier_total', `labor · ${label} 不得回落 tier_total`);
    // eng 不受影响：它只认 tier（整屋总价），任何 split 形态都是 117760 / tier_total
    const eng = windowAmountOf(wEng, 'standard', split);
    assert.equal(eng.amountTotal, 117760, `eng · ${label} 仍为整档总额`);
    assert.equal(eng.amountSource, 'tier_total');
  }

  // 正常的已拆路径一字不变
  const ok = { lists: { material: { amount: 58880 }, auxiliary: { amount: 8243 }, labor: { amount: 50637 } } };
  assert.equal(windowAmountOf(wMat, 'standard', ok).amountTotal, 67123);
  assert.equal(windowAmountOf(wMat, 'standard', ok).amountSource, 'split_material');
  assert.equal(windowAmountOf(wMat, 'standard', ok).segments, null);
  assert.equal(windowAmountOf(wLabor, 'standard', ok).amountTotal, 50637);
  assert.equal(windowAmountOf(wLabor, 'standard', ok).amountSource, 'split_labor');
});

test('F2 · 端点层同源：库里若有一份不完整的 split，SUPPLIER 的 mat 窗口也不得变成 117760', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: 'standard', area: 128 }, own.token);
  if (!Array.isArray(engine.d.budgetBooks)) engine.d.budgetBooks = [];
  engine.d.budgetBooks.push({
    id: 'bb-PG-001-eng_budget-1', groupId: 'grp-001', groupCode: 'PG-001', windowType: 'eng_budget',
    version: 1, bookNo: 'YS-2026-001-v1', status: 'CONFIRMED', area: 128, tierKey: 'standard',
    unitPrice: 920, amountTotal: 117760, approval: {},
    createdAt: '2026-12-01T00:00:00.000Z', createdBy: 'gacct-aib-001',
    split: {
      at: '2026-12-01T00:01:00.000Z', by: 'gacct-aib-001', tierKey: 'standard', amountTotal: 117760,
      // 缺 material（历史变体/手工改库才会有的形态）
      lists: { labor: { amount: 50637 } },
    },
  });

  const sup = mint(engine, 'mat001', { expiresAt: TOKEN_EXPIRES });
  const mat = win(windowItems(engine, sup.token), 'mat_budget');
  assert.equal(mat.amountTotal, null, 'split 缺 material → mat 必须是 null，不是整屋 117760');
  assert.equal(mat.amountSource, 'pending_split');
  assert.equal('masked' in mat, false, 'pending_split 不标 masked');
  assert.equal(JSON.stringify(mat).includes('117760'), false);

  // labor 有数字 → 照给（CONTRACTOR 是劳务清单的归属角色）
  const con = mint(engine, 'con001', { expiresAt: TOKEN_EXPIRES });
  const labor = win(windowItems(engine, con.token), 'labor_budget');
  assert.equal(labor.amountTotal, 50637);
  assert.equal(labor.amountSource, 'split_labor');
});

/* ============================== F5（修复脚本 checkSlots 自检） ============================== */

/** 造一份只含 PG-001 三槽位的最小文档（checkSlots 只读 groups / budgetWindows / budgetBooks） */
function fakeRepairDoc({ withSplit = false, areas = [128, 128, 128] } = {}) {
  const at = '2026-12-05T08:00:00.000Z';
  const wts = ['eng_budget', 'mat_budget', 'labor_budget'];
  const d = {
    groups: [{ id: 'grp-001', code: 'PG-001' }],
    designatedMembers: [],
    budgetWindows: wts.map((wt, i) => ({
      id: `bw-PG-001-${wt}`, groupId: 'grp-001', groupCode: 'PG-001', windowType: wt,
      status: 'CONFIRMED', tierKey: 'standard', currentBookId: null, area: areas[i],
      createdAt: at, updatedAt: at,
    })),
    budgetBooks: [],
  };
  if (withSplit) {
    d.budgetBooks.push({
      id: 'bb-PG-001-eng_budget-1', groupId: 'grp-001', groupCode: 'PG-001', windowType: 'eng_budget',
      version: 1, bookNo: 'YS-2026-001-v1', status: 'CONFIRMED', area: 128, tierKey: 'standard',
      unitPrice: 920, amountTotal: 117760, approval: {}, createdAt: at, createdBy: 'gacct-aib-001',
      split: {
        at, by: 'gacct-aib-001', tierKey: 'standard', amountTotal: 117760,
        lists: { material: { amount: 58880 }, labor: { amount: 50637 }, auxiliary: { amount: 8243 } },
      },
    });
  }
  return d;
}

test('F5 · checkSlots：未拆分时不再把正确的 pending_split 报成 problem（否则会诱导操作者回滚）', () => {
  const problems = [];
  const rows = checkSlots(fakeRepairDoc(), problems);
  assert.deepEqual(problems, [], 'M2 之后「eng 117760 + mat/labor 待拆分」是正确数据，自检必须 0 问题');
  assert.deepEqual(rows.map((r) => r.amountTotal), [117760, null, null]);
  assert.deepEqual(rows.map((r) => r.amountSource), ['tier_total', 'pending_split', 'pending_split']);
  assert.deepEqual(rows.map((r) => r.amountBasis), ['measured', null, null]);
});

test('F5 · checkSlots：已拆分时按各清单金额断言（67,123 / 50,637 / 117,760）', () => {
  const problems = [];
  const rows = checkSlots(fakeRepairDoc({ withSplit: true }), problems);
  assert.deepEqual(problems, [], '已拆数据的自检也必须 0 问题');
  assert.deepEqual(rows.map((r) => r.amountTotal), [117760, 67123, 50637]);
  assert.deepEqual(rows.map((r) => r.amountSource), ['tier_total', 'split_material', 'split_labor']);
  assert.deepEqual(rows.map((r) => r.amountBasis), ['measured', 'measured', 'measured']);
});

test('F5 · checkSlots 强度不降：eng 金额/依据偏差、split 不完整都必须报出来', () => {
  // ① eng 金额不对（面积 100 → 92000 ≠ 117760）
  let p = [];
  checkSlots(fakeRepairDoc({ areas: [100, 128, 128] }), p);
  assert.ok(p.some((x) => x.includes('eng_budget 金额应为 117760')), 'eng 金额偏差必须报');

  // ② eng 的 area 丢了 → basis 变 tier_default，必须报
  p = [];
  checkSlots(fakeRepairDoc({ areas: [null, 128, 128] }), p);
  assert.ok(p.some((x) => x.includes('eng_budget amountBasis 应为 measured')), 'eng 依据偏差必须报');

  // ③ split 存在但缺 material → mat 落 pending_split：金额来源与依据都要报
  const d2 = fakeRepairDoc({ withSplit: true });
  delete d2.budgetBooks[0].split.lists.material;
  p = [];
  checkSlots(d2, p);
  assert.ok(p.some((x) => x.includes('mat_budget 拆分后金额来源应为 split_material')), '来源不符必须报');
  assert.ok(p.some((x) => x.includes('mat_budget 拆分后 amountBasis 应为 measured')), '依据不符必须报');
  assert.equal(p.filter((x) => x.includes('eng_budget')).length, 0, 'eng 是对的，不该被误报');
});
