/**
 * 时间显示时区口径契约测试
 *
 * 背景（这是本文件存在的理由）
 * ---------------------------
 * 后端所有时间都是 `new Date().toISOString()`，即 **UTC**。前端此前用 fmtDT / fmtDate
 * 做**纯字符串切片**，等于把 UTC 当本地时间显示。在 UTC+8 下：
 *   · fmtDT   恒偏 8 小时（下午 3 点造的记录，屏上写 07:37）；
 *   · fmtDate 每天本地 16:00 之后产生的记录**日期错一天**，
 *             跨年时（UTC 12-31 20:00 → 本地次年 01-01 04:00）**年份错一年**。
 * 合同签署日、竣工验收日、质保起算日都在这条线上。
 *
 * 修复方式：新增 fmtLocalDT / fmtLocalDate（真的走 new Date() + 本地 getters），
 * 把 31 处 fmtDT 与 13 处「时间戳版 fmtDate」换过去；而**纯日期字段**
 * （progress.planStart/planEnd、warranty.until）继续用 fmtDate ——
 * 对它们做时区偏移会把 '2026-11-02' 改成 '2026-11-01'，把对的改成错的。
 *
 * 本文件守四条：
 *   T1 时间戳按本地时区渲染：跨日、跨年必须真的发生偏移（防「改了等于没改」）。
 *   T2 纯日期恒等不变：这 5 处 B 组调用是刻意保留的，不能偏移。
 *   T3 脏数据安全：空值 → '—'，不可解析值原样回显，绝不产出 Invalid Date / undefined / NaN。
 *   T4 静态守卫：fmtDT 调用清零、B 组纯日期调用恰好 5 处、fmtDate 不再接收 *At 时间戳（防回退）。
 *
 * 函数实现是**从 skeleton.js 按大括号配对真实抽取**的，不是复制一份 ——
 * 复制会漂移，测的就不是线上那份代码了。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
// 行尾归一化：本用例按行切分 + 正则抽函数体，CRLF 会使行尾残留 \r 并干扰匹配
const JS = fs.readFileSync(path.join(ROOT, 'public/v2/skeleton.js'), 'utf8').replace(/\r\n/g, '\n');

/** 从源码里按大括号配对抽出具名函数的完整文本 */
function pickFn(name) {
  const start = JS.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `skeleton.js 里应存在函数 ${name}`);
  const s = JS.slice(start);
  let depth = 0;
  let begun = false;
  for (let k = 0; k < s.length; k += 1) {
    if (s[k] === '{') { depth += 1; begun = true; }
    else if (s[k] === '}') {
      depth -= 1;
      if (begun && depth === 0) return s.slice(0, k + 1);
    }
  }
  throw new Error(`函数 ${name} 括号不配对`);
}

/** 用抽取到的真实实现构造被测对象（pad2 与 fmtDate 原实现等价重写） */
const F = new Function([
  'const pad2 = function (n) { return (n < 10 ? "0" : "") + n; };',
  'function fmtDate(v) { const s = String(v || ""); return /^\\d{4}-\\d{2}-\\d{2}/.test(s) ? s.slice(0, 10) : "—"; }',
  pickFn('fmtLocalDT'),
  pickFn('fmtLocalDate'),
  'return { fmtLocalDT, fmtLocalDate, fmtDate };',
].join('\n'))();

const pad = (n) => String(n).padStart(2, '0');
/** 期望值由 Date 独立算出，避免与被测实现同源 */
function expectLocal(iso, withTime) {
  const d = new Date(iso);
  const ymd = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return withTime ? `${ymd} ${pad(d.getHours())}:${pad(d.getMinutes())}` : ymd;
}

/* ==========================================================================
 * T1 时间戳按本地时区渲染
 * ======================================================================== */

test('T1 · 时间戳按本地时区渲染（与 Date 独立计算的结果一致）', () => {
  const cases = [
    '2026-12-06T07:37:47.282Z',
    '2026-12-06T16:30:00.000Z',
    '2026-12-06T23:50:00.000Z',
    '2026-12-31T20:00:00.000Z',
    '2026-11-03T01:00:00.000Z',
    '2027-01-01T00:10:00.000Z',
  ];
  for (const iso of cases) {
    assert.equal(F.fmtLocalDT(iso), expectLocal(iso, true), `fmtLocalDT(${iso})`);
    assert.equal(F.fmtLocalDate(iso), expectLocal(iso, false), `fmtLocalDate(${iso})`);
  }
});

test('T1 · 跨日必须真的偏移：UTC 16:30 → 本地次日（防「改了等于没改」）', () => {
  // 这条在 UTC+8 下一定成立；若在东八区以外的机器上跑，用独立计算兜底
  const expected = expectLocal('2026-12-06T16:30:00.000Z', false);
  assert.equal(F.fmtLocalDate('2026-12-06T16:30:00.000Z'), expected);
  if (new Date().getTimezoneOffset() === -480) {
    assert.equal(expected, '2026-12-07', '北京时间下 UTC 12-06 16:30 的本地日期必须是 12-07');
  }
  // 关键：绝不能等于 UTC 的日期切片（那就是没修的旧行为）
  assert.notEqual(F.fmtLocalDate('2026-12-06T16:30:00.000Z'), '2026-12-06');
});

test('T1 · 跨年必须真的偏移：UTC 12-31 20:00 → 本地次年（年份真的变了）', () => {
  const d = F.fmtLocalDate('2026-12-31T20:00:00.000Z');
  assert.equal(d, expectLocal('2026-12-31T20:00:00.000Z', false));
  if (new Date().getTimezoneOffset() === -480) {
    assert.equal(d, '2027-01-01', '跨年时应显示 2027-01-01，不是 2026-12-31');
  }
  assert.notEqual(d, '2026-12-31', '绝不能停留在 UTC 年份');
  // 到分钟的版本同样跨年
  assert.ok(F.fmtLocalDT('2026-12-31T20:00:00.000Z').startsWith(expectLocal('2026-12-31T20:00:00.000Z', false)));
});

test('T1 · 旧 fmtDT 的行为已不再是「显示 UTC」：至少不再恒偏 8 小时', () => {
  // 只保留 fmtDT 作为兼容实现，调用点已清零（T4 守），此处确认它仍不产出怪值
  const v = F.fmtLocalDT('2026-12-06T07:37:47.282Z');
  assert.notEqual(v, '2026-12-06 07:37', '不应再原样输出 UTC 时刻');
  assert.match(v, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});

/* ==========================================================================
 * T2 纯日期恒等不变（B 组 5 处依赖这一点）
 * ======================================================================== */

test('T2 · 纯日期恒等不变：planStart / planEnd / until 绝不被偏移', () => {
  // 抽样值取自云端真实数据（progress.planStart/planEnd、warranty.until）
  const PURE = ['2026-11-02', '2026-10-20', '2026-12-20', '2031-11-03', '2027-01-01'];
  for (const d of PURE) {
    assert.equal(F.fmtLocalDate(d), d, `fmtLocalDate(${d}) 必须原样返回`);
    assert.equal(F.fmtLocalDT(d), d, `fmtLocalDT(${d}) 必须原样返回`);
    assert.equal(F.fmtDate(d), d, `fmtDate(${d}) 必须原样返回（B 组仍在用）`);
  }
  // 反向：若被当成 UTC 时刻偏移，'2026-11-02' 会变成 '2026-11-01'
  assert.notEqual(F.fmtLocalDate('2026-11-02'), '2026-11-01', '纯日期被错误偏移了');
});

/* ==========================================================================
 * T3 脏数据安全
 * ======================================================================== */

test('T3 · 空值显示「—」，与全站空态一致', () => {
  for (const v of ['', null, undefined, '   ']) {
    assert.equal(F.fmtLocalDT(v), '—', `fmtLocalDT(${JSON.stringify(v)})`);
    assert.equal(F.fmtLocalDate(v), '—', `fmtLocalDate(${JSON.stringify(v)})`);
  }
});

test('T3 · 不可解析值不产出 Invalid Date / undefined / NaN，且仍返回字符串', () => {
  const DIRTY = ['not-a-date', '2026-13-45T99:99Z', '12345', 'abc-def-ghi',
    '2026-11-03T01:00:00.000Z（手改尾巴）', '{}', '[]'];
  const bad = (x) => /Invalid|undefined|null|NaN/.test(String(x));
  for (const v of DIRTY) {
    const a = F.fmtLocalDT(v);
    const b = F.fmtLocalDate(v);
    assert.equal(typeof a, 'string', `fmtLocalDT(${v}) 应返回字符串`);
    assert.equal(typeof b, 'string', `fmtLocalDate(${v}) 应返回字符串`);
    assert.ok(!bad(a), `fmtLocalDT(${v}) 产出了脏值：${a}`);
    assert.ok(!bad(b), `fmtLocalDate(${v}) 产出了脏值：${b}`);
  }
});

test('T3 · 脏数据优先原样回显（宁可暴露问题，也不静默显示成正常日期）', () => {
  assert.equal(F.fmtLocalDate('not-a-date'), 'not-a-date');
  assert.equal(F.fmtLocalDT('not-a-date'), 'not-a-date');
});

/* ==========================================================================
 * T4 静态守卫（防回退）
 * ======================================================================== */

const CODE_LINES = JS.split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l));

test('T4 · fmtDT 已彻底移除（死代码清理后调用与定义都为 0）', () => {
  // 演变：① 修复时把 31 处调用换成 fmtLocalDT，只剩定义 → 曾断言 === 1；
  //       ② 后来确认定义也已零引用，按死代码删掉 → 断言改为 === 0。
  // 这里守的是「不许再冒出一个按 UTC 切片的同名函数」。
  // 注意：注释里提到 fmtDT（历史说明）不算，所以排除行内 comment 行后再数。
  const live = CODE_LINES.join('\n');
  const defs = (live.match(/\bfunction\s+fmtDT\s*\(/g) || []).length;
  const calls = (live.match(/\bfmtDT\s*\(/g) || []).length;
  assert.equal(defs, 0, `不该再有 fmtDT 定义（实际 ${defs} 处）`);
  assert.equal(calls, defs, `fmtDT 只剩定义才允许；定义 ${defs}、总出现 ${calls}`);
});

test('T4 · B 组纯日期调用恰好 5 处（planEnd×2 / planStart / planEnd / until）', () => {
  const lines = CODE_LINES.filter((l) => /\bfmtDate\s*\(/.test(l) && !/function\s+fmtDate\s*\(/.test(l));
  const bGroup = lines.filter((l) => /\b(planEnd|planStart|until)\b/.test(l));
  const count = bGroup.reduce((a, l) => a + (l.match(/\bfmtDate\s*\(/g) || []).length, 0);
  assert.equal(count, 5, `B 组纯日期应恰好 5 处，实际 ${count}（少一处说明被误改成会偏移的版本）`);
  assert.equal(bGroup.length, 4, `B 组应分布在 4 行，实际 ${bGroup.length}`);
});

test('T4 · fmtDate 绝不再接收 *At 时间戳字段（防回退到旧的切片行为）', () => {
  const re = /\bfmtDate\s*\(\s*[a-zA-Z_$][\w$]*\.(createdAt|updatedAt|signedAt|completedAt|eligibleAt|decidedAt|activatedAt|submittedAt|codeExpiresAt)\b/;
  assert.equal(re.test(JS), false, 'fmtDate 又被塞进时间戳字段了，应改用 fmtLocalDate');
});

test('T4 · fmtLocalDT / fmtLocalDate 调用点数量符合预期', () => {
  const dt = (JS.match(/\bfmtLocalDT\s*\(/g) || []).length;
  const d = (JS.match(/\bfmtLocalDate\s*\(/g) || []).length;
  assert.ok(dt >= 31, `fmtLocalDT 至少 31 处（30 调用 + 定义），实际 ${dt}`);
  assert.ok(d >= 13, `fmtLocalDate 至少 13 处（12 调用 + 定义），实际 ${d}`);
});
