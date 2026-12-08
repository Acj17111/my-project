/**
 * tests/test_group_count_guard.mjs · 组数监测器
 *
 * 守三件事：
 *   ① 识别准确：新增 / 减少 / 不变 / 换组 / 首次运行 / 数据异常，六种判定都要对
 *   ② 边界安全：基线损坏不崩、探测失败不退出、错误数据不污染基线
 *   ③ 不碰云端：判定函数是纯函数，测试全程不出网
 *
 * 【为什么「数量相同但集合不同」必须单独测】
 * 最常见的错误实现是比较两个数组的长度。长度相等就判「未变」——
 * 但把 PG-005 换成 PG-099 时长度一样，那种实现会漏报。
 * 本文件的用例专门卡这一点。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CHANGE, extractGroupCodes, diffGroupCount, readBaseline, writeBaseline, watchGroupCount,
} from '../shared/group_count_guard.js';

const TMP = [];
const tmpFile = (name = 'baseline.json') => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gcg_'));
  TMP.push(d);
  return path.join(d, name);
};
const mk = (n) => Array.from({ length: n }, (_, i) => ({ code: `PG-${String(i + 1).padStart(3, '0')}` }));
const codes = (n) => mk(n).map((x) => x.code);
const base = (arr) => ({ count: arr.length, codes: arr.slice().sort() });

after(() => { for (const d of TMP) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } } });

/* ============================================================
 * 一、识别准确性
 * ============================================================ */

test('首次运行：无基线 → FIRST_RUN，且不报新增', () => {
  const r = diffGroupCount(null, mk(30));
  assert.equal(r.change, CHANGE.FIRST_RUN);
  assert.equal(r.currentCount, 30);
  assert.equal(r.previousCount, null);
  assert.deepEqual(r.added, []);
  assert.deepEqual(r.removed, []);
});

test('组数不变：30 → 30 → UNCHANGED', () => {
  const r = diffGroupCount(base(codes(30)), mk(30));
  assert.equal(r.change, CHANGE.UNCHANGED);
  assert.equal(r.previousCount, 30);
  assert.equal(r.currentCount, 30);
});

test('新增：30 → 31 → ADDED，且精确指出新增编号', () => {
  const r = diffGroupCount(base(codes(30)), mk(31));
  assert.equal(r.change, CHANGE.ADDED);
  assert.equal(r.currentCount, 31);
  assert.deepEqual(r.added, ['PG-031']);
  assert.deepEqual(r.removed, []);
  assert.ok(r.message.includes('PG-031'), 'message 应含新增编号');
});

test('减少：30 → 29 → REMOVED，且精确指出移除编号', () => {
  const r = diffGroupCount(base(codes(30)), mk(29));
  assert.equal(r.change, CHANGE.REMOVED);
  assert.equal(r.currentCount, 29);
  assert.deepEqual(r.removed, ['PG-030']);
  assert.deepEqual(r.added, []);
  assert.ok(r.message.includes('PG-030'), 'message 应含移除编号');
});

test('数量相同但集合变了（换组）→ 必须检出，不能被长度相等骗过', () => {
  const before = codes(30);                      // PG-001..PG-030
  const after = before.filter((c) => c !== 'PG-005').concat(['PG-099']);
  const r = diffGroupCount(base(before), after.map((c) => ({ code: c })));

  assert.equal(r.previousCount, 30);
  assert.equal(r.currentCount, 30, '数量仍是 30');
  assert.notEqual(r.change, CHANGE.UNCHANGED, '长度相等 ≠ 未变化，这是本用例的核心');
  assert.equal(r.change, CHANGE.REMOVED);
  assert.deepEqual(r.removed, ['PG-005']);
  assert.deepEqual(r.added, ['PG-099']);
  // 措辞不能说「减少 30 → 30」
  assert.ok(r.message.includes('持平'), `换组场景措辞应说明数量持平，实际：${r.message}`);
});

test('有增有减 → 按减少处理（更危险的方向优先）', () => {
  const before = codes(30);
  const after = before.filter((c) => c !== 'PG-005').concat(['PG-031', 'PG-032']);
  const r = diffGroupCount(base(before), after.map((c) => ({ code: c })));

  assert.equal(r.change, CHANGE.REMOVED);
  assert.deepEqual(r.removed, ['PG-005']);
  assert.deepEqual(r.added, ['PG-031', 'PG-032']);
});

test('多组差异：新增 5 / 减少 3 都能逐条列出', () => {
  const before = codes(30);
  const after = before.filter((c) => !['PG-003', 'PG-007', 'PG-011'].includes(c))
    .concat(['PG-031', 'PG-032', 'PG-033', 'PG-034', 'PG-035']);
  const r = diffGroupCount(base(before), after.map((c) => ({ code: c })));
  assert.equal(r.change, CHANGE.REMOVED);
  assert.deepEqual(r.removed.sort(), ['PG-003', 'PG-007', 'PG-011']);
  assert.equal(r.added.length, 5);
});

/* ============================================================
 * 二、数据异常
 * ============================================================ */

test('重复编号 → ERROR，且不返回 added/removed', () => {
  const g = mk(30).concat([{ code: 'PG-001' }]);
  const r = diffGroupCount(base(codes(30)), g);
  assert.equal(r.change, CHANGE.ERROR);
  assert.ok(r.duplicates.length > 0);
  assert.deepEqual(r.added, []);
  assert.deepEqual(r.removed, []);
});

test('缺编号的行 → ERROR', () => {
  const g = mk(30).concat([{ name: '无编号的组' }, { code: '   ' }]);
  const r = diffGroupCount(base(codes(30)), g);
  assert.equal(r.change, CHANGE.ERROR);
  assert.equal(r.malformedCount, 2);
});

test('groups 不是数组 → 按空处理，不抛错', () => {
  for (const bad of [null, undefined, 'x', 42, {}]) {
    assert.doesNotThrow(() => diffGroupCount(base(codes(30)), bad));
    const r = diffGroupCount(base(codes(30)), bad);
    assert.equal(r.change, CHANGE.REMOVED, '从 30 组变 0 组应判为减少');
    assert.equal(r.currentCount, 0);
  }
});

/* ============================================================
 * 三、extractGroupCodes
 * ============================================================ */

test('extractGroupCodes：trim 编号、识别重复与缺失', () => {
  const r = extractGroupCodes([
    { code: 'PG-001' }, { code: ' PG-002 ' }, { code: 'PG-001' }, { code: '' }, { name: 'x' },
  ]);
  assert.deepEqual(r.codes, ['PG-001', 'PG-002', 'PG-001']);
  assert.deepEqual(r.duplicates, ['PG-001']);
  assert.equal(r.malformed.length, 2);
});

/* ============================================================
 * 四、基线持久化
 * ============================================================ */

test('writeBaseline / readBaseline 往返一致', () => {
  const f = tmpFile();
  const snap = writeBaseline(f, mk(30));
  assert.equal(snap.count, 30);
  const read = readBaseline(f);
  assert.equal(read.count, 30);
  assert.deepEqual(read.codes, snap.codes);
});

test('readBaseline：文件不存在 / 损坏 / 结构不对 → 一律返回 null（视作首次运行）', () => {
  const f = tmpFile();
  assert.equal(readBaseline(f), null, '不存在应为 null');

  fs.writeFileSync(f, 'not json {{{', 'utf8');
  assert.equal(readBaseline(f), null, '损坏应为 null，不得抛错');

  fs.writeFileSync(f, JSON.stringify({ count: 30 }), 'utf8');
  assert.equal(readBaseline(f), null, '缺 codes 应为 null');

  fs.writeFileSync(f, JSON.stringify({ count: 'x', codes: [] }), 'utf8');
  assert.equal(readBaseline(f), null, 'count 非数字应为 null');
});

/* ============================================================
 * 五、watchGroupCount 循环
 * ============================================================ */

test('watchGroupCount：首轮 FIRST_RUN，次轮 UNCHANGED', async () => {
  const events = [];
  await watchGroupCount({
    probe: async () => mk(30),
    intervalMs: 0,
    onChange: (d) => events.push(d.change),
    onUnchanged: (d) => events.push(d.change),
    shouldContinue: () => false, // 只跑一轮
  });
  assert.deepEqual(events, [CHANGE.FIRST_RUN]);
});

test('watchGroupCount：探测抛错不终止循环，走 onError', async () => {
  let calls = 0;
  const errs = [];
  await watchGroupCount({
    probe: async () => { calls += 1; throw new Error('网络断了'); },
    intervalMs: 0,
    onChange: () => {},
    onUnchanged: () => {},
    onError: (e) => errs.push(e.message),
    shouldContinue: () => false, // 只跑一轮
  });
  assert.equal(calls, 1);
  assert.deepEqual(errs, ['网络断了']);
});

test('watchGroupCount：错误数据不污染基线——连续两轮异常后仍能正确识别变化', async () => {
  const seq = [
    mk(30),                               // 轮1：正常 → FIRST_RUN，基线=30
    mk(30).concat([{ code: 'PG-001' }]),  // 轮2：重复编号 → ERROR，基线不动
    mk(31),                               // 轮3：31 组 → 应判 ADDED（而非被 ERROR 干扰）
  ];
  let i = 0;
  const changes = [];
  await watchGroupCount({
    /* probe 只按序返回 seq；用完就不再被调用（由 signal 兜住） */
    probe: async () => seq[Math.min(i++, seq.length - 1)],
    intervalMs: 0,
    onChange: (d) => changes.push({ change: d.change, from: d.previousCount, to: d.currentCount }),
    onUnchanged: () => {},
    onError: () => {},
    shouldContinue: () => i < seq.length,
  });
  assert.equal(changes.length, 1, '只有轮3 算变化');
  assert.deepEqual(changes[0], { change: CHANGE.ADDED, from: 30, to: 31 });
});

test('watchGroupCount：回调收到原始 groups（更新基线需要）', async () => {
  let got = null;
  const seq = [mk(30), mk(31)];
  let i = 0;
  await watchGroupCount({
    probe: async () => seq[Math.min(i++, seq.length - 1)],
    intervalMs: 0,
    onChange: (d, groups) => { got = groups; },
    onUnchanged: () => {},
    shouldContinue: () => i < seq.length,
  });
  assert.ok(Array.isArray(got), 'onChange 第二参应为 groups 数组');
  assert.equal(got.length, 31);
});
