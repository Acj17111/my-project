/**
 * 预算书「锁定 + 归档」契约测试（屏 32 最后一步）
 *
 * POST /api/v2/budget/books/{bookId}/lock
 *
 * 两条硬约束：
 *  R1 归档只存摘要 —— **archives 里绝不能出现 segments**，要明细靠 bookRef 回查 budgetBooks
 *  幂等 —— 重复锁定不得重复归档（否则每点一次多一条档案，270 条会膨胀成失控）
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
  return makeIsolatedEngine('bb_lock_', nowArg || undefined, (d) => TMP_DIRS.push(d));
}

// 会话 token 的过期时间：显式固定，不再用 `new Date(Date.now()+3600*1000)`。
// 原来那个写法依赖「跑测试那天的真实时钟」，且与本文件 engine 的 clock 无关 ——
// 属于「测试结果取决于今天是几号」的脆弱性。固定成远期值后行为确定。
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';


const POST = (engine, p, body, token) =>
  engine.request({ method: 'POST', path: p, body: body || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

const lock = (engine, bookId, token) => POST(engine, `/api/v2/budget/books/${bookId}/lock`, {}, token);
const approve = (engine, bookId, step, token) => POST(engine, `/api/v2/budget/books/${bookId}/approve`, { step }, token);

/** 出稿并推到指定状态：'DRAFT' | 'PENDING'(design) | 'CONFIRMED'(四步齐) */
function bookAt(engine, status = 'CONFIRMED', code = 'PG-001', ownName = 'own001', aiName = 'aib001') {
  const own = mint(engine, ownName, { expiresAt: TOKEN_EXPIRES });
  const aib = mint(engine, aiName, { expiresAt: TOKEN_EXPIRES });
  const desName = code === 'PG-001' ? 'des001' : 'des002';
  const pmaName = code === 'PG-001' ? 'pma001' : 'pma002';
  const des = mint(engine, desName, { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, pmaName, { expiresAt: TOKEN_EXPIRES });
  POST(engine, `/api/v2/budget/window/${code}/tier`, { tierKey: 'standard' }, own.token);
  const book = POST(engine, '/api/v2/budget/books', { projectId: code, windowType: 'eng_budget', area: 128 }, aib.token).body.data.book;
  if (status === 'DRAFT') return { book, own, aib, des, pma };
  assert.equal(approve(engine, book.id, 'design', des.token).status, 200);
  if (status === 'PENDING') return { book, own, aib, des, pma };
  assert.equal(approve(engine, book.id, 'manager', pma.token).status, 200);
  assert.equal(approve(engine, book.id, 'owner', own.token).status, 200);
  return { book, own, aib, des, pma };
}

const archivesOf = (engine) => engine.d.archives;

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

test('lock / OWNER 锁定已确认书：book=LOCKED，archives 新增 1 条', () => {
  const engine = makeEngine();
  const { book, own } = bookAt(engine, 'CONFIRMED');
  const before = archivesOf(engine).length;
  assert.equal(before, 270, '种子 270 条档案');

  const r = lock(engine, book.id, own.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.changed, true);
  assert.equal(r.body.data.book.status, 'LOCKED');
  assert.ok(r.body.data.book.lockedAt, 'lockedAt 必须写入');
  assert.equal(r.body.data.book.lockedBy, own.acc.id, 'lockedBy 必须是本人');

  assert.equal(archivesOf(engine).length, before + 1, 'archives 270 → 271');
  assert.ok(r.body.data.archive.id);
  assert.equal(r.body.data.archive.bookRef, book.id);
});

test('lock / 归档字段齐全且【不含 segments】（R1 硬约束）', () => {
  // 固定时钟：bookNo 的年份取自 createdAt（this.now()），不固定的话断言会随「今天是哪一年」翻转
  // —— 2027-01-01 跨年后本用例曾因写死 2026 而红（YS-2027-001-v1 vs YS-2026-001-v1）。
  const engine = makeEngine('2026-06-15T00:00:00.000Z');
  const { book, own } = bookAt(engine, 'CONFIRMED');
  const r = lock(engine, book.id, own.token);
  const arc = archivesOf(engine).find((a) => a.id === r.body.data.archive.id);

  // 字段集合逐个锁定（漏字段会让前端渲染异常，多字段意味着偷偷存了副本）
  assert.deepEqual(Object.keys(arc).sort(), [
    'amount', 'bookRef', 'createdAt', 'createdBy', 'effectiveDate', 'fileIds', 'id',
    'note', 'projectId', 'sealed', 'status', 'title', 'type', 'typeLabel', 'updatedAt', 'version',
  ].sort());

  // R1：四段明细绝不进 archives，要明细靠 bookRef 回查
  assert.equal(Object.prototype.hasOwnProperty.call(arc, 'segments'), false, 'archives 不得含 segments');
  assert.equal(JSON.stringify(arc).includes('basic'), false, '整条记录里不该出现四段字段名');

  assert.equal(arc.projectId, 'PG-001');
  assert.equal(arc.type, 'budget');
  assert.equal(arc.typeLabel, '工程预算', 'typeLabel 取自 ARCHIVE_LABELS，不硬编码');
  assert.equal(arc.title, 'PG-001 · 工程预算（YS-2026-001-v1）');
  assert.equal(arc.version, 'v1', '新档案用 v1（与 bookNo 同源），历史种子是 V1.0');
  assert.equal(arc.status, 'ARCHIVED');
  assert.deepEqual(arc.fileIds, []);
  assert.match(arc.effectiveDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(arc.amount, book.amountTotal, 'amount === 预算书 amountTotal');
  assert.equal(arc.amount, 117760);
  assert.equal(arc.bookRef, book.id);
  assert.equal(arc.createdBy, own.acc.id);
  assert.equal(arc.sealed, false);
  assert.match(arc.note, /bookRef/, 'note 应引导通过 bookRef 回查明细');

  // 既有 270 条历史档案不受影响（含它们的 V1.0 大写格式）
  const legacy = archivesOf(engine).filter((a) => a.type === 'budget' && a.version === 'V1.0');
  assert.equal(legacy.length, 30, '30 条历史 budget 档案保持 V1.0 原样');
});

test('lock / 幂等：重复锁定 changed:false，**archives 不新增**，返回同一档案', () => {
  const engine = makeEngine();
  const { book, own } = bookAt(engine, 'CONFIRMED');

  const first = lock(engine, book.id, own.token);
  const countAfterFirst = archivesOf(engine).length;
  const lockedAt = engine.d.budgetBooks.find((b) => b.id === book.id).lockedAt;

  for (let i = 0; i < 3; i += 1) {
    const again = lock(engine, book.id, own.token);
    assert.equal(again.status, 200);
    assert.equal(again.body.data.changed, false);
    assert.equal(again.body.data.archive.id, first.body.data.archive.id, '幂等时应返回同一条档案');
  }
  assert.equal(archivesOf(engine).length, countAfterFirst, '重复锁定不得重复归档');
  assert.equal(countAfterFirst, 271);
  assert.equal(engine.d.budgetBooks.find((b) => b.id === book.id).lockedAt, lockedAt, 'lockedAt 不得被刷新');

  // 审计也只有一条
  assert.equal(engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_LOCKED').length, 1);
});

test('lock / 前置：DRAFT 与 PENDING 的书都不能锁定（409 BOOK_NOT_CONFIRMED）', () => {
  const engine = makeEngine();

  for (const status of ['DRAFT', 'PENDING']) {
    const { book, own } = bookAt(engine, status);
    const r = lock(engine, book.id, own.token);
    assert.equal(r.status, 409, `${status} 的书不应能锁定`);
    assert.equal(r.body.errCode, 'BOOK_NOT_CONFIRMED');
    assert.equal(engine.d.budgetBooks.find((b) => b.id === book.id).status, status, '状态不得变化');
  }
  assert.equal(archivesOf(engine).length, 270, '被拒时不得留下档案');
});

test('lock / 权限：设计、项管、AI 与非本组业主均 403；ADMIN 豁免且审计记 byAdmin', () => {
  const engine = makeEngine();
  const { book } = bookAt(engine, 'CONFIRMED');

  for (const name of ['des001', 'pma001', 'aib001', 'mat001', 'con001', 'own002']) {
    const u = mint(engine, name, { expiresAt: TOKEN_EXPIRES });
    const r = lock(engine, book.id, u.token);
    assert.equal(r.status, 403, `${name} 不应能锁定`);
    assert.equal(r.body.errCode, 'BOOK_LOCK_FORBIDDEN');
  }
  assert.equal(archivesOf(engine).length, 270, '无权限时不得留下档案');

  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const ok = lock(engine, book.id, admin.token);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.changed, true);
  const entry = engine.d.audit.filter((a) => a.action === 'BUDGET_BOOK_LOCKED').pop();
  assert.equal(JSON.parse(entry.detail).byAdmin, true);
});

test('lock / 停组：SUSPENDED 组的业主与 ADMIN 都被拦（403 GROUP_SUSPENDED）', () => {
  const engine = makeEngine();
  const { book, own } = bookAt(engine, 'CONFIRMED');
  engine.d.groups.find((g) => String(g.code) === 'PG-001').status = 'SUSPENDED';

  let r = lock(engine, book.id, own.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'GROUP_SUSPENDED');

  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  r = lock(engine, book.id, admin.token);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'GROUP_SUSPENDED');
  assert.equal(engine.d.budgetBooks.find((b) => b.id === book.id).status, 'CONFIRMED');
  assert.equal(archivesOf(engine).length, 270);
});

test('lock / 衔接：锁定后定档 / 出稿 / 签署三条写路径全部被挡', () => {
  const engine = makeEngine();
  const { book, own, aib, des } = bookAt(engine, 'CONFIRMED');
  assert.equal(lock(engine, book.id, own.token).status, 200);

  // ① 定档：窗口已 CONFIRMED（锁定不改变窗口状态），命中既有终态检查
  let r = POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: 'luxury' }, own.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'WINDOW_LOCKED');
  assert.equal(engine.d.budgetWindows[0].tierKey, 'standard');

  // ② 出稿：窗口仍 CONFIRMED（lock 不改窗口状态），命中新门禁「必须 NEGOTIATING」
  //    旧断言是 WINDOW_LOCKED（窗口有 LOCKED 版即拒），重议裁决 §3.5 改为按窗口状态判定。
  r = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 140 }, aib.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'WINDOW_NOT_NEGOTIATING');
  assert.equal(engine.d.budgetBooks.length, 1, '不得产生僵尸版本');

  // ②b 对照：业主发起重议把窗口拉回 NEGOTIATING 后，出稿才放行
  //    （证明 ② 的 409 来自窗口状态门禁，而不是「被锁死了」）
  const reneg = POST(engine, '/api/v2/budget/window/PG-001/renegotiate', { reason: '锁定后重议演练' }, own.token);
  assert.equal(reneg.status, 200);
  const fresh = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 140 }, aib.token);
  assert.equal(fresh.status, 200);
  assert.equal(engine.d.budgetBooks.length, 2);

  // ③ 签署：该书已 LOCKED
  for (const step of ['design', 'manager', 'owner']) {
    const who = step === 'design' ? des : step === 'manager' ? mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES }) : own;
    r = approve(engine, book.id, step, who.token);
    assert.equal(r.status, 409, `锁定后签 ${step} 应 409`);
    assert.equal(r.body.errCode, 'BOOK_LOCKED');
  }

  // 档案数稳定（只有锁定那一条）
  assert.equal(archivesOf(engine).length, 271);
});

test('lock / 多组互不干扰：PG-002 的锁定不影响 PG-001，档案 id 全程唯一', () => {
  const engine = makeEngine();
  const a = bookAt(engine, 'CONFIRMED', 'PG-001', 'own001', 'aib001');
  const b = bookAt(engine, 'CONFIRMED', 'PG-002', 'own002', 'aib002');

  const ra = lock(engine, a.book.id, a.own.token);
  const rb = lock(engine, b.book.id, b.own.token);
  assert.equal(ra.status, 200);
  assert.equal(rb.status, 200);
  assert.notEqual(ra.body.data.archive.id, rb.body.data.archive.id);

  assert.equal(archivesOf(engine).length, 272);
  const ids = archivesOf(engine).map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length, '档案 id 不得重复（含与既有 270 条）');
  assert.equal(archivesOf(engine).find((x) => x.bookRef === b.book.id).projectId, 'PG-002');

  // PG-001 锁定后，PG-002 的窗口仍可继续动作（未被连带冻结）
  assert.equal(engine.d.budgetWindows.find((w) => String(w.groupCode) === 'PG-002').status, 'CONFIRMED');
});
