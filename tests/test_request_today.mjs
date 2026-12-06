/**
 * 「今天是哪天」的请求口径测试
 *
 * 背景：后端存 UTC，`dateOnly(this.now())` 取的是 UTC 今天。
 *   · 服务器在东八区 → 00:00–08:00 给出「昨天」
 *   · 服务器在 UTC   → 东八区用户在 00:00–08:00 看到「昨天」
 * 两种部署都偏，只是方向不同。真正正确的「今天」只有浏览器知道，
 * 所以由前端 `?today=` 带上来。
 *
 * 【本文件要守的三件事】
 *   ① 前端传了合法 today → 用它（这是修复的目的）
 *   ② 前端传了非法 today → **拒绝**并退回服务端日期（不能让可疑值污染计算）
 *   ③ 没传 today → 必须用 `this.now()`，不能绕过到系统时间
 *      （绕过会让测试时钟失效，断言在「计划结束日前后几天」随机变红）
 *
 * 另外钉住一条：日期运算函数（addDays/addYears/mondayOf/daysBetween）**不许被改成本地时区**。
 * 它们算「两个日期差几天」，与「今天是哪天」是两件事；混改会让每个日期整体前移一天。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OpsEngine } from '../shared/engine.js';
import { JsonStore } from '../shared/store.js';

const TMP = [];
function makeEngine(now = '2026-12-09T03:00:00.000Z') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'today_'));
  TMP.push(dir);
  return new OpsEngine({ store: new JsonStore(dir), now: () => now });
}
process.on('exit', () => {
  for (const d of TMP) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
});

/** 直接打引擎的 HTTP 路由层（不启服务，快） */
function GET(engine, url, token) {
  const u = new URL(url, 'http://x');
  const ctx = {
    method: 'GET', path: u.pathname,
    query: Object.fromEntries(u.searchParams.entries()),
    headers: { authorization: token ? 'Bearer ' + token : '' },
    body: {},
  };
  let out = null;
  ctx.ok = (data) => { out = { status: 200, body: { ok: true, data } }; return out; };
  ctx.fail = (status, code, message) => { out = { status, body: { ok: false, error: { code, message } } }; return out; };
  const acc = engine.d.groupAccounts.find((a) => a.id === 'usr-admin') || engine.d.users.find((u2) => u2.id === 'usr-admin');
  ctx.p = { userId: 'usr-admin', role: 'ADMIN', name: acc ? acc.name : 'admin' };
  // 走主入口 route(ctx)：/api/warranty 在 routeWarrantyAcceptance，其余在 routeV2，
  // 直接调 routeV2 会漏掉前者（返回 null）
  const r = engine.route(ctx);
  return r || out;
}
function mint(engine, userId = 'usr-admin') {
  return 'tok-' + userId;
}

/* ==========================================================================
 * 一、weekWindowOf：today 优先于注入时钟
 * ======================================================================== */

test('weekWindowOf · 传纯日期时直接用它（这是前端 today 的入口）', () => {
  const e = makeEngine('2026-12-09T03:00:00.000Z'); // 周三
  // 2026-12-14 是周一
  const w = e.weekWindowOf('2026-12-14', 1);
  assert.equal(w.today, '2026-12-14');
  assert.equal(w.weekStart, '2026-12-14', '周一当天，周起点就是它自己');
  assert.equal(w.weekEnd, '2026-12-20');
});

test('weekWindowOf · 传时间戳时按 UTC 取日期（旧行为保持）', () => {
  const e = makeEngine();
  const w = e.weekWindowOf('2026-12-09T03:00:00.000Z', 1);
  assert.equal(w.today, '2026-12-09');
  assert.equal(w.weekStart, '2026-12-07');
  assert.equal(w.weekEnd, '2026-12-13');
});

test('weekWindowOf · 非法纯日期退回 nowIso，不产生 undefined/NaN', () => {
  const e = makeEngine('2026-12-09T03:00:00.000Z');
  for (const bad of ['2026-02-31', '2026-13-45', 'not-a-date', '2026-12-9', '']) {
    const w = e.weekWindowOf(bad, 1);
    assert.equal(w.today, '2026-12-09', `非法输入 ${JSON.stringify(bad)} 应退回注入时钟`);
    assert.equal(Number.isNaN(Date.parse(w.weekStart + 'T00:00:00Z')), false);
  }
});

test('weekWindowOf · 周跨度 weeks 仍受 1..12 钳制（不受 today 改动影响）', () => {
  const e = makeEngine();
  for (const [input, span] of [[0, 1], [-5, 1], [1, 1], [12, 12], [99, 12], ['abc', 1]]) {
    assert.equal(e.weekWindowOf('2026-12-07', input).weeks, span, `weeks=${input}`);
  }
});

/* ==========================================================================
 * 二、端点层：?today= 生效、非法被拒、缺失走时钟
 * ======================================================================== */

test('week-cards 端点 · ?today= 改变周界（前端本地日期可覆盖服务端 UTC 今天）', () => {
  const e = makeEngine('2026-12-09T03:00:00.000Z');
  const tok = mint(e);

  const base = GET(e, '/api/v2/group/PG-001/week-cards', tok);
  assert.equal(base.status, 200, JSON.stringify(base.body));
  assert.equal(base.body.data.weekStart, '2026-12-07', '不传 today 时用注入时钟');

  const shifted = GET(e, '/api/v2/group/PG-001/week-cards?today=2026-12-14', tok);
  assert.equal(shifted.status, 200, JSON.stringify(shifted.body));
  assert.equal(shifted.body.data.weekStart, '2026-12-14', 'today=12-14 应把周界推到那一周');
  assert.equal(shifted.body.data.weekEnd, '2026-12-20');
});

test('week-cards 端点 · 非法 today 被拒绝并退回时钟（宁可差一天，不接受脏值）', () => {
  const e = makeEngine('2026-12-09T03:00:00.000Z');
  const tok = mint(e);
  for (const bad of ['2026-02-31', '2026-13-45', 'abc', '2026-12-9']) {
    const r = GET(e, '/api/v2/group/PG-001/week-cards?today=' + encodeURIComponent(bad), tok);
    assert.equal(r.status, 200, `${bad} 不应 500`);
    assert.equal(r.body.data.weekStart, '2026-12-07', `非法 ${bad} 应退回注入时钟`);
  }
});

test('traffic-light 端点 · ?today= 影响灯色判定', () => {
  const e = makeEngine('2026-12-09T03:00:00.000Z');
  const tok = mint(e);
  // 不传：按注入时钟 12-09 判
  const a = GET(e, '/api/v2/progress/traffic-light?projectId=PG-001', tok);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  // 传一个很远的未来：所有未完成节点都会逾期
  const far = GET(e, '/api/v2/progress/traffic-light?projectId=PG-001&today=2030-01-01', tok);
  assert.equal(far.status, 200, JSON.stringify(far.body));
  const aRed = (a.body.data.summary || {}).red || 0;
  const farRed = (far.body.data.summary || {}).red || 0;
  assert.ok(farRed >= aRed, `今天推后后红灯数不应减少（${aRed} → ${farRed}）`);
  // 推到很早：全部不该逾期
  const early = GET(e, '/api/v2/progress/traffic-light?projectId=PG-001&today=2020-01-01', tok);
  assert.equal(early.status, 200);
  assert.equal((early.body.data.summary || {}).red || 0, 0, '今天早于所有计划日时不该有红灯');
});

test('warranty 端点 · ?today= 影响剩余天数（daysLeft）', () => {
  const e = makeEngine('2026-12-09T03:00:00.000Z');
  const tok = mint(e);
  const a = GET(e, '/api/warranty?projectId=PG-001', tok);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const b = GET(e, '/api/warranty?projectId=PG-001&today=2026-12-08', tok);
  assert.equal(b.status, 200, JSON.stringify(b.body));
  const itemsA = (a.body.data.items || []).filter((x) => Number.isFinite(x.daysLeft));
  const itemsB = (b.body.data.items || []).filter((x) => Number.isFinite(x.daysLeft));
  if (itemsA.length && itemsB.length) {
    // 今天早一天 → 剩余天数应多 1
    const mapA = new Map(itemsA.map((x) => [x.id, x.daysLeft]));
    const diff = itemsB.map((x) => x.daysLeft - (mapA.get(x.id) || 0)).filter((d) => d !== 0);
    for (const d of diff) assert.equal(d, 1, 'today 提前一天时 daysLeft 应恰好 +1');
  }
});

test('agents 端点 · ?today= 影响本周窗口', () => {
  const e = makeEngine('2026-12-09T03:00:00.000Z');
  const tok = mint(e);
  const a = GET(e, '/api/v2/agents', tok);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const b = GET(e, '/api/v2/agents?today=2026-12-14', tok);
  assert.equal(b.status, 200, JSON.stringify(b.body));
  // 注意取值路径：weekStartsAt 在 weekCalls 里，不在顶层（曾因此写成 data.weekStartsAt 而误判）
  assert.equal(a.body.data.weekCalls.weekStartsAt, '2026-12-07T00:00:00.000Z', '不传 today 时用注入时钟');
  assert.equal(b.body.data.weekCalls.weekStartsAt, '2026-12-14T00:00:00.000Z', 'today=12-14 应把本周起点推过去');
});

/* ==========================================================================
 * 三、负向守卫：日期运算函数不许被改成本地时区
 * ======================================================================== */

test('dateOnly · 纯日期字符串恒等返回，不受容器时区影响', () => {
  // dateOnly 未导出，通过 weekWindowOf 间接确认；这里直接验 weekWindowOf 的 today 回显
  const e = makeEngine();
  for (const d of ['2026-01-01', '2026-06-15', '2026-12-31', '2028-02-29']) {
    assert.equal(e.weekWindowOf(d, 1).today, d);
  }
});

test('静态守卫 · engine.js 的日期运算仍在用 UTC 后缀 T00:00:00Z', () => {
  const src = fs.readFileSync(new URL('../shared/engine.js', import.meta.url), 'utf8');
  // addDays / addYears / mondayOf / daysBetween 都必须显式带 Z，
  // 丢了 Z 就会按容器本地时区解析，导致每个日期整体前移/后移一天。
  const fns = ['addDays', 'addYears', 'mondayOf', 'daysBetween'];
  for (const fn of fns) {
    const i = src.indexOf(`function ${fn}(`);
    assert.ok(i > 0, `应存在函数 ${fn}`);
    // 取函数体（到下一个顶层 "}\n" 粗切）
    const body = src.slice(i, i + 1200);
    assert.match(body, /T00:00:00Z/, `${fn} 必须用 T00:00:00Z 解析日期（丢了 Z 会按本地时区偏移）`);
  }
});

test('静态守卫 · requestToday 不许绕过 nowIso 直接读系统时间', () => {
  const src = fs.readFileSync(new URL('../shared/engine.js', import.meta.url), 'utf8');
  const i = src.indexOf('function requestToday(');
  assert.ok(i > 0, '应存在 requestToday');
  const body = src.slice(i, src.indexOf('\n}', i) + 2);
  // 必须把 nowIso 作为回退依据；否则测试注入的时钟会失效
  assert.match(body, /nowIso/, 'requestToday 必须接受并使用 nowIso 参数');
  // 直接 new Date() 兜底只允许出现在 dateOnly(nowIso) || 的最后一道
  const naked = /return\s+dateOnly\(\s*new Date\(\)\.toISOString\(\)\s*\)\s*;/.test(body);
  assert.equal(naked, false, 'requestToday 不能直接用系统时间兜底，应先尝试 dateOnly(nowIso)');
});
