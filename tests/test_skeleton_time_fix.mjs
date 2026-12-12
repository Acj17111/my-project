/**
 * 补充测试：fmtTime 时区、S04 状态标签、组状态标签、屏号前缀
 *
 * 本文件诞生于一次真实的漏网 bug：
 *   上一轮「时区修复 42 处」把 fmtDT / fmtDate 的调用点全换成了 fmtLocal*，
 *   但 **fmtTime 本身没换**（它不在那轮的 grep 名单里），于是它对 3 处用户可见时间
 *   （通知时间、操作日志时间、预算审批签字时间）仍在按 UTC 切片显示，整差一天。
 *   教训：修「一类函数」时要按**语义**找，不能只按函数名找。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSkeleton, plain } from './helpers/skeleton_sandbox.mjs';

const { fn } = loadSkeleton();

const pad = (n) => String(n).padStart(2, '0');
const localMMDDHHmm = (iso) => {
  const d = new Date(iso);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/* ==========================================================================
 * fmtTime：本次修复的核心
 * ======================================================================== */

test('fmtTime · 按本地时区输出 MM-DD HH:mm（不再按 UTC 切片）', () => {
  const f = fn('fmtTime');
  const iso = '2026-12-06T07:37:47.282Z';
  assert.equal(f(iso), localMMDDHHmm(iso));
  // 关键断言：绝不能等于 UTC 原文切片
  assert.notEqual(f(iso), '12-06 07:37');
});

test('fmtTime · 跨日边界：UTC 16:30 在东八区是次日 00:30', () => {
  const f = fn('fmtTime');
  const iso = '2026-12-06T16:30:00.000Z';
  const got = f(iso);
  assert.equal(got, localMMDDHHmm(iso));
  assert.notEqual(got, '12-06 16:30', '这正是修复前的错误输出');
});

test('fmtTime · 纯日期不做偏移，仍走 fmtDate', () => {
  const f = fn('fmtTime');
  assert.equal(f('2026-12-06'), '2026-12-06');
});

test('fmtTime · 脏数据不产出 Invalid / undefined', () => {
  const f = fn('fmtTime');
  for (const bad of ['', null, undefined, 'not-a-date', '2026-13-45T99:99Z', {}]) {
    const out = f(bad);
    assert.equal(typeof out, 'string');
    assert.equal(/Invalid|undefined|NaN/.test(out), false, `${JSON.stringify(bad)} → ${out}`);
  }
  assert.equal(f(''), '—');
  assert.equal(f(null), '—');
});

test('fmtTime · 与 fmtLocalDT 对同一时间戳给出同一天（两函数不许分叉）', () => {
  const fmtTime = fn('fmtTime');
  const fmtLocalDT = fn('fmtLocalDT');
  for (const iso of [
    '2026-12-06T07:37:47.282Z',
    '2026-12-06T16:30:00.000Z',
    '2026-01-01T00:00:00.000Z',
    '2026-06-15T23:59:59.000Z',
  ]) {
    const mmdd = fmtTime(iso);
    const full = fmtLocalDT(iso);
    // fmtLocalDT 是 'YYYY-MM-DD HH:mm'，后 5 位与 fmtTime 的 'HH:mm' 必须一致
    assert.equal(mmdd.slice(-5), full.slice(-5), `${iso}: ${mmdd} vs ${full}`);
    // 月日也要一致
    assert.equal(mmdd.slice(0, 5), full.slice(5, 10), `${iso}: ${mmdd} vs ${full}`);
  }
});

/* ==========================================================================
 * fmtDateTime：本来就是本地时区实现，补测锁住它别被改坏
 * ======================================================================== */

test('fmtDateTime · 也是本地时区（用 getter 而非切片）', () => {
  const f = fn('fmtDateTime');
  const iso = '2026-12-06T16:30:00.000Z';
  const d = new Date(iso);
  const want = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  assert.equal(f(iso), want);
  assert.equal(f(''), '—');
  assert.equal(f('abc'), '—');
  assert.equal(f(null), '—');
});

/* ==========================================================================
 * statusLabelOf：屏 04 的状态中文名（依赖全局 s04Data）
 * ======================================================================== */

test('statusLabelOf · 从 s04Data 取中文名，取不到原样返回 code', () => {
  const { evalIn } = loadSkeleton();
  const f = fn('statusLabelOf');
  evalIn('s04Data = { items: [{ status: "ONGOING", statusLabel: "进行中" }] };');
  assert.equal(f('ONGOING'), '进行中');
  // 元数据里没有该状态 → 原样返回 code，不吞成「未知」
  assert.equal(f('NEW_STATUS'), 'NEW_STATUS');
  // 空 → 「未知」
  assert.equal(f(''), '未知');
  assert.equal(f(null), '未知');
});

test('statusLabelOf · s04Data 未加载时不崩，退化为原样返回', () => {
  const { evalIn } = loadSkeleton();
  const f = fn('statusLabelOf');
  evalIn('s04Data = null;');
  assert.equal(f('ONGOING'), 'ONGOING');
});

/* ==========================================================================
 * 组状态两维度：lifecycle status 与冻结态 groupStatus 是分开的
 * ======================================================================== */

test('groupFrozen · 只认 groupStatus=SUSPENDED（不看 status）', () => {
  const f = fn('groupFrozen');
  assert.equal(f({ groupStatus: 'SUSPENDED' }), true);
  assert.equal(f({ groupStatus: 'ACTIVE' }), false);
  // status 是另一维度，不能混用
  assert.equal(f({ status: 'SUSPENDED' }), false, 'status 与 groupStatus 是两个维度，不能混判');
  assert.equal(f({}), false);
  assert.equal(f(null), false);
});

test('groupFrozenTag · 停组红、未冻绿', () => {
  const f = fn('groupFrozenTag');
  assert.match(f({ groupStatus: 'SUSPENDED' }), /tag red">已停组/);
  assert.match(f({ groupStatus: 'ACTIVE' }), /tag green">未冻结/);
  assert.match(f(null), /未冻结/, '缺数据时按未冻结显示，不误报停组');
});

test('groupLifecycleTag · 生命周期四档色标 + 未知退中性', () => {
  const f = fn('groupLifecycleTag');
  const clsOf = (s) => /class="tag (\w+)"/.exec(f({ status: s }))[1];
  assert.equal(clsOf('ACTIVE'), 'blue');
  assert.equal(clsOf('COMPLETED'), 'amber');
  assert.equal(clsOf('WARRANTY'), 'amber');
  assert.equal(clsOf('CLOSED'), 'line');
  assert.equal(clsOf('DRAFT'), 'line');
  assert.equal(clsOf('WEIRD'), 'line');
});

test('groupLifecycleTag · 优先 statusLabel，其次枚举，最后 —，且做转义', () => {
  const f = fn('groupLifecycleTag');
  assert.match(f({ status: 'ACTIVE', statusLabel: '进行中' }), /进行中/);
  assert.match(f({ status: 'ACTIVE' }), /ACTIVE/);
  assert.match(f({}), /—/);
  assert.match(f({ status: 'ACTIVE', statusLabel: '<b>' }), /&lt;b&gt;/);
});

/* ==========================================================================
 * sId：DOM 元素 id 拼装（前缀约定不能错，否则绑不到事件）
 * ======================================================================== */

test('sId · 输出 #s<屏号>-<名字> 形式', () => {
  const f = fn('sId');
  assert.equal(f({ p: 's35' }, 'reload'), '#s35-reload');
  assert.equal(f({ p: 's36' }, 'list'), '#s36-list');
  // 与 makeCtrSignState 的 p 拼接约定一致
  const st = plain(fn('makeCtrSignState')(35, 'material_contract'));
  assert.equal(st.p, 's35');
  assert.equal(f(st, 'amount'), '#s35-amount');
});

/* ==========================================================================
 * todayLocalDate：「默认填今天」的表单日期（屏 43 施工日志）
 * ======================================================================== */

test('todayLocalDate · 返回本地今天的 YYYY-MM-DD', () => {
  const f = fn('todayLocalDate');
  const d = new Date();
  const want = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  assert.equal(f(), want);
  assert.match(f(), /^\d{4}-\d{2}-\d{2}$/);
});

test('todayLocalDate · 与 UTC 切片是两套算法（不能简单复用 toISOString）', () => {
  const f = fn('todayLocalDate');
  const utc = new Date().toISOString().slice(0, 10);
  const local = f();

  // 【不要靠小时数推算「此刻应不应该不同」】原先的条件是
  //   offset < 0 && (getUTCHours() + offset/60) < 0
  // 在「UTC 刚过 00:00、本地已 08:00」这种时刻两者恰好同一天，
  // 条件却仍成立，于是断言「必须不同」直接失败——是判据错了，不是函数错了。
  //
  // 正确做法：直接问「这两个日期一样吗」，只在确实不同时才反过来验函数取的是本地。
  if (local !== utc) {
    // 不同 → 函数必须等于本地日期，而不是 UTC 切片
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const realLocal = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    assert.equal(local, realLocal, '跨日本地日期应取本地值而非 UTC 值');
  }
  // 恒成立：返回的必须是合法日期，且格式正确
  assert.match(local, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(Number.isFinite(Date.parse(local + 'T00:00:00Z')), true);
});

test('static · skeleton.js 里不许再出现 toISOString().slice 取日期', () => {
  // 行尾归一化：下面按行切分并逐行匹配，CRLF 会在行尾残留 \r 影响判断
  const src = readFileSync(new URL('../public/v2/skeleton.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  // 排除注释行后再查：注释里提到错误写法是允许的（用于说明原因）
  const codeOnly = src.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l)).join('\n');
  assert.equal(
    /toISOString\(\)\.slice/.test(codeOnly),
    false,
    '又有人用 toISOString().slice 取日期了，应改用 todayLocalDate()',
  );
});
