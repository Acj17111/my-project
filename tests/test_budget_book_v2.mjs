/**
 * 预算书「创建 + 列表」契约测试（屏 32，本步不含审批流转）
 *
 * POST /api/v2/budget/books   AI 出稿（仅本组 AI 预算员；ADMIN 豁免）
 * GET  /api/v2/budget/books   版本列表（最新在前；可见性复用 canWindow）
 *
 * 依据 docs/预算窗口数据模型设计_20261205_v1.md §3.1~§3.5。
 * 金额取 unitPriceTarget（目标价），四段用 splitSegments 差额补齐 —— 这里对
 * 「四段之和 === amountTotal」做了逐元断言，因为它是合同金额自洽的底线。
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
  return makeIsolatedEngine('bb_api_', nowArg || undefined, (d) => TMP_DIRS.push(d));
}

// 会话 token 的过期时间：显式固定，不再用 `new Date(Date.now()+3600*1000)`。
// 原来那个写法依赖「跑测试那天的真实时钟」，且与本文件 engine 的 clock 无关 ——
// 属于「测试结果取决于今天是几号」的脆弱性。固定成远期值后行为确定。
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';


const POST = (engine, p, body, token) =>
  engine.request({ method: 'POST', path: p, body, headers: token ? { authorization: `Bearer ${token}` } : {} });
const GET = (engine, p, token, query) =>
  engine.request({ method: 'GET', path: p, query: query || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

const decideTier = (engine, token, tierKey = 'standard', code = 'PG-001') =>
  POST(engine, `/api/v2/budget/window/${code}/tier`, { tierKey }, token);

const createBook = (engine, token, over = {}) =>
  POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128, ...over }, token);

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

test('budget book / AI 出稿：字段、编号、金额与四段全部锁定', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token, 'standard');

  const r = createBook(engine, aib.token);
  assert.equal(r.status, 200);
  const { book, window } = r.body.data;

  // §3.1 / §3.3 编号
  assert.equal(book.id, 'bb-PG-001-eng_budget-1');
  assert.equal(book.version, 1);
  assert.match(book.bookNo, /^YS-\d{4}-001-v1$/, 'bookNo = YS-{年}-{组序号3位}-v{version}');
  assert.equal(book.bookNo, `YS-${book.createdAt.slice(0, 4)}-001-v1`);

  // §3.2 字段
  assert.equal(book.groupId, 'grp-001');
  assert.equal(book.groupCode, 'PG-001');
  assert.equal(book.windowType, 'eng_budget');
  assert.equal(book.status, 'DRAFT');
  assert.equal(book.area, 128);
  assert.equal(book.tierKey, 'standard');
  assert.equal(book.unitPrice, 920, '用 unitPriceTarget（目标价），不是初估 980');
  assert.equal(book.amountTotal, 117760);
  assert.equal(book.createdBy, aib.acc.id);
  assert.equal(book.confirmedAt, null);
  assert.equal(book.lockedAt, null);
  assert.equal(book.lockedBy, null);

  // §1.4 四段：差额补齐，和恒等于总额
  assert.deepEqual(book.segments, { basic: 16486, material: 23552, labor: 45926, other: 31796 });
  const sum = book.segments.basic + book.segments.material + book.segments.labor + book.segments.other;
  assert.equal(sum, book.amountTotal, '四段之和必须 === amountTotal');
  // 125440 那个经典反例在这里不适用（117760 恰好也差 1 元），确认 other 是补差而非四舍五入
  assert.equal(book.segments.other, 117760 - 16486 - 23552 - 45926);

  // §3.5 审批：出稿人自动占第 1 步，其余三步空缺
  assert.deepEqual(book.approval.ai.by, aib.acc.id);
  assert.ok(book.approval.ai.at);
  for (const step of ['design', 'manager', 'owner']) {
    assert.equal(book.approval[step].by, null);
    assert.equal(book.approval[step].at, null);
  }

  // 出稿只回填面积，**不动 currentBookId**（重议裁决 §3.3：指针是缓存，真源是 CONFIRMED/LOCKED 的书）
  assert.equal(window.currentBookId, null, '出稿不得把指针指向一本没签完的草稿');
  assert.equal(window.area, 128);
  assert.equal(engine.d.budgetBooks.length, 1);
  assert.equal(engine.d.budgetWindows.find((x) => x.windowType === 'eng_budget').currentBookId, null);
});

test('budget book / 权限：业主、设计、项管、AI 资料都不能出稿（403）', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token, 'standard');

  // own001 是业主，但业主在最后确认，不出稿
  for (const name of ['own001', 'des001', 'pma001', 'aid001', 'mat001', 'con001']) {
    const u = mint(engine, name, { expiresAt: TOKEN_EXPIRES });
    const r = createBook(engine, u.token);
    assert.equal(r.status, 403, `${name} 不应能出稿`);
    assert.equal(r.body.errCode, 'BOOK_CREATE_FORBIDDEN');
  }
  assert.equal(engine.d.budgetBooks.length, 0);

  // 别的组的 AI 预算员也不行（席位归属，不是角色）
  const aib3 = mint(engine, 'aib003', { expiresAt: TOKEN_EXPIRES }); // 服务 PG-003/008/…，不含 PG-001
  const cross = createBook(engine, aib3.token);
  assert.equal(cross.status, 403);
  assert.equal(cross.body.errCode, 'BOOK_CREATE_FORBIDDEN');

  // 本组 AI 可以；ADMIN 豁免
  const aib1 = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  assert.equal(createBook(engine, aib1.token).status, 200);
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const ok = createBook(engine, admin.token);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.book.version, 2, '第二版');
  const entry = engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_CREATED').pop();
  assert.equal(JSON.parse(entry.detail).byAdmin, true);
});

test('budget book / 未定档不能出稿：409 TIER_NOT_DECIDED', () => {
  const engine = makeEngine();
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });

  // 窗口根本不存在
  let r = createBook(engine, aib.token, { windowType: 'eng_budget' });
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'TIER_NOT_DECIDED');

  // 窗口存在但 tierKey 为 null：用**另一个组**验证（重议裁决 §3.7 后一次定档写三个窗口，
  // 同一组不可能出现「eng 已定档而 mat 未定档」，只能用没定过档的组）
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token, 'standard');
  // 用 ADMIN 调（aib001 不是 PG-005 的席位 AI，会在权限检查处先 403，测不到档位门禁）
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  r = createBook(engine, admin.token, { windowType: 'eng_budget', projectId: 'PG-005' });
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'TIER_NOT_DECIDED');
  assert.equal(engine.d.budgetBooks.length, 0);
});

test('budget book / 参数校验：缺 projectId/windowType 400，未知组 404，面积非法 400', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token, 'standard');

  let r = POST(engine, '/api/v2/budget/books', { windowType: 'eng_budget', area: 128 }, aib.token);
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'INVALID_PARAM');

  r = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'drawings', area: 128 }, aib.token);
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'INVALID_WINDOW_TYPE');

  r = createBook(engine, aib.token, { projectId: 'PG-999' });
  assert.equal(r.status, 404);
  assert.equal(r.body.errCode, 'GROUP_NOT_FOUND');

  for (const bad of [0, -128, 'abc', null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
    r = createBook(engine, aib.token, { area: bad });
    assert.equal(r.status, 400, `area=${JSON.stringify(bad)} 应 400`);
    assert.equal(r.body.errCode, 'INVALID_AREA');
  }
  assert.equal(engine.d.budgetBooks.length, 0, '参数错误不得留下预算书');

  // 未登录
  r = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128 }, null);
  assert.equal(r.status, 401);
});

test('budget book / 停组：SUSPENDED 组不能出稿，ADMIN 同样被拦', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token, 'standard');

  engine.d.groups.find((g) => String(g.code) === 'PG-001').status = 'SUSPENDED';

  const r = createBook(engine, aib.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'GROUP_SUSPENDED');

  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const ra = createBook(engine, admin.token);
  assert.equal(ra.status, 403);
  assert.equal(ra.body.errCode, 'GROUP_SUSPENDED');
  assert.equal(engine.d.budgetBooks.length, 0);
});

test('budget book / 多版本：version = max+1，列表按 version 倒序', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token, 'standard');

  const v1 = createBook(engine, aib.token).body.data.book;
  const v2 = createBook(engine, aib.token).body.data.book;
  const v3 = createBook(engine, aib.token).body.data.book;
  assert.deepEqual([v1.version, v2.version, v3.version], [1, 2, 3]);
  assert.deepEqual([v1.bookNo.slice(-2), v2.bookNo.slice(-2), v3.bookNo.slice(-2)], ['v1', 'v2', 'v3']);
  assert.equal(new Set([v1.id, v2.id, v3.id]).size, 3);
  assert.equal(v3.id, 'bb-PG-001-eng_budget-3');

  // 窗口指针保持 null：出稿不改指针（真源是 CONFIRMED/LOCKED 的书）
  assert.equal(engine.d.budgetWindows.find((x) => x.windowType === 'eng_budget').currentBookId, null);

  const list = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' });
  assert.equal(list.status, 200);
  assert.equal(list.body.data.total, 3);
  assert.deepEqual(list.body.data.items.map((x) => x.version), [3, 2, 1], '最新在前');
  assert.deepEqual(list.body.data.items.map((x) => x.statusLabel), ['草稿', '草稿', '草稿']);

  // 每次创建写一条审计
  assert.equal(engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_CREATED').length, 3);
});

test('budget book / 列表权限：canWindow 只读判定，无席位 403；缺参 400', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token, 'standard');
  createBook(engine, aib.token);

  // DESIGN 在 eng_budget 有 r 权限 → 可读
  const des = mint(engine, 'des001', { expiresAt: TOKEN_EXPIRES });
  const rDes = GET(engine, '/api/v2/budget/books', des.token, { projectId: 'PG-001', windowType: 'eng_budget' });
  assert.equal(rDes.status, 200);
  assert.equal(rDes.body.data.total, 1);

  // SUPERVISOR 三个预算窗口全 null → 403
  const sup = mint(engine, 'sup001', { expiresAt: TOKEN_EXPIRES });
  const rSup = GET(engine, '/api/v2/budget/books', sup.token, { projectId: 'PG-001', windowType: 'eng_budget' });
  assert.equal(rSup.status, 403);
  assert.equal(rSup.body.errCode, 'PERMISSION_DENIED');

  // SUPPLIER 只能看 mat_budget → 看 eng 也 403
  const mat = mint(engine, 'mat001', { expiresAt: TOKEN_EXPIRES });
  assert.equal(
    GET(engine, '/api/v2/budget/books', mat.token, { projectId: 'PG-001', windowType: 'eng_budget' }).status, 403,
  );

  // 参数与鉴权
  assert.equal(GET(engine, '/api/v2/budget/books', aib.token, { windowType: 'eng_budget' }).status, 400);
  assert.equal(GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001' }).status, 400);
  assert.equal(GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-999', windowType: 'eng_budget' }).status, 404);
  assert.equal(GET(engine, '/api/v2/budget/books', null, { projectId: 'PG-001', windowType: 'eng_budget' }).status, 401);
});

test('budget book / 空列表与金额等比：无书时 total=0，面积变化金额线性', () => {
  const engine = makeEngine();
  const own = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, 'aib001', { expiresAt: TOKEN_EXPIRES });
  decideTier(engine, own.token, 'standard');

  const empty = GET(engine, '/api/v2/budget/books', aib.token, { projectId: 'PG-001', windowType: 'eng_budget' });
  assert.equal(empty.status, 200);
  assert.equal(empty.body.data.total, 0);
  assert.deepEqual(empty.body.data.items, []);

  // 面积翻倍 → 金额翻倍；四段仍恒等
  const b128 = createBook(engine, aib.token, { area: 128 }).body.data.book;
  const b256 = createBook(engine, aib.token, { area: 256 }).body.data.book;
  assert.equal(b128.amountTotal, 117760);
  assert.equal(b256.amountTotal, 235520);
  for (const b of [b128, b256]) {
    assert.equal(b.segments.basic + b.segments.material + b.segments.labor + b.segments.other, b.amountTotal);
  }

  // 窗口面积跟随最新一版
  assert.equal(engine.d.budgetWindows[0].area, 256);
});
