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
import { fileURLToPath, pathToFileURL } from 'node:url';
import { OpsEngine } from '../shared/engine.js';
import { JsonStore } from '../shared/store.js';
import { makeIsolatedEngine } from './helpers_v2.mjs';
import {
  scanDateParse, scanDateParseFile, extractParseArgs,
} from './helpers/date_parse_guard.mjs';

const TMP = [];
// 本地 makeEngine 保留为薄包装：调用点写的是 TMP 登记 + 裸 engine 返回，
// 实际构造统一走 helpers_v2.makeIsolatedEngine（2026-12-11 收口）。
function makeEngine(nowArg) {
  return makeIsolatedEngine('today_', nowArg || '2026-12-09T03:00:00.000Z', (d) => TMP.push(d));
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
  // 行尾归一化：本用例按 "\n}" 切函数体，engine.js 在 eol=crlf 下是 "\r\n}"
  const src = fs.readFileSync(new URL('../shared/engine.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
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
  // 行尾归一化：本用例按 "\n}" 切函数体，engine.js 在 eol=crlf 下是 "\r\n}"
  const src = fs.readFileSync(new URL('../shared/engine.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const i = src.indexOf('function requestToday(');
  assert.ok(i > 0, '应存在 requestToday');
  const body = src.slice(i, src.indexOf('\n}', i) + 2);
  // 必须把 nowIso 作为回退依据；否则测试注入的时钟会失效
  assert.match(body, /nowIso/, 'requestToday 必须接受并使用 nowIso 参数');
  // 直接 new Date() 兜底只允许出现在 dateOnly(nowIso) || 的最后一道
  const naked = /return\s+dateOnly\(\s*new Date\(\)\.toISOString\(\)\s*\)\s*;/.test(body);
  assert.equal(naked, false, 'requestToday 不能直接用系统时间兜底，应先尝试 dateOnly(nowIso)');
});

/* ==========================================================================
 * 全局规则：Date.parse 必须显式声明时区（三份文件复用同一套扫描器）
 * ======================================================================== */

test('全局规则 · engine / flow / app / server 的 Date.parse 都显式声明了时区', () => {
  // 规则实现在 tests/helpers/date_parse_guard.mjs，三份文件共用一套判据，
  // 避免各写一份各自漂移（本项目已因「同一口径两处实现」吃过三次亏）。
  for (const key of ['shared/engine.js', 'shared/flow.js', 'public/app.js', 'server/index.js']) {
    const abs = fileURLToPath(new URL('../' + key, import.meta.url));
    const { offenders, scanned } = scanDateParseFile(abs, key);
    assert.ok(scanned > 0, `${key} 应扫到 Date.parse（否则本用例对它是空转）`);
    assert.deepEqual(offenders, [], `\n${key} 有未声明时区的 Date.parse：\n${offenders.join('\n')}`);
  }
});

test('全局规则 · 扫描器自身行为（逐个表达式判断，不按行）', () => {
  // 这条守的是「规则实现得对不对」，不是业务代码。
  // 一行两个调用时，第二处未知来源也必须被抓到——按行 contains 会漏。
  const line = 'if (Date.parse(reg.codeExpiresAt) < Date.parse(mystery)) {}';
  const args = extractParseArgs(line).map((x) => x.arg);
  assert.deepEqual(args, ['reg.codeExpiresAt', 'mystery'], '应抠出两个独立入参');

  const src = [
    "const a = Date.parse(node.planStart);",            // 纯日期未锚定 → 违规
    "const b = Date.parse(`${s}T00:00:00Z`);",          // 已锚定 → 通过
    "const c = Date.parse(this.now());",                // 白名单 → 通过
    "if (Date.parse(reg.codeExpiresAt) < Date.parse(nope)) {}", // 第二个未知 → 违规
    "// Date.parse(whatever) 注释里的不算",             // 注释 → 跳过
  ].join('\n');
  const { offenders, scanned } = scanDateParse(src, 'shared/engine.js');
  assert.equal(scanned, 5, '应扫到 5 处（注释里的不算）');
  assert.equal(offenders.length, 2, `应报 2 条，实际：\n${offenders.join('\n')}`);
  assert.match(offenders[0], /planStart/);
  assert.match(offenders[1], /nope/);
});

test('monthsAfter · 跨容器时区结果一致（封存资格不能随部署漂移）', async () => {
  // 【这条是为一个真实 bug 补的】原实现用 dt.setMonth(dt.getMonth()+n)，
  // 那是本地时区 getter/setter：同一输入在东八区给 11-30、在 UTC 给 12-01。
  // 而这个值决定「竣工满 3 个月能否封存」。修完必须跨时区一致。
  const { monthsAfter } = await import('../shared/flow.js');
  // 期望值写死（不动态推算，否则等于自己跟自己比）
  assert.equal(monthsAfter('2026-12-06T16:30:00.000Z', 3), '2027-03-06T16:30:00.000Z');
  assert.equal(monthsAfter('2026-08-31T16:30:00.000Z', 3), '2026-11-30T16:30:00.000Z');
  // 月末夹取：1-31 + 3 月不能落到 5-01
  assert.equal(monthsAfter('2026-01-31T12:00:00.000Z', 3), '2026-04-30T12:00:00.000Z');
  // 闰日 + 3 月 → 5-29（不是 5-01，也不报错）
  assert.equal(monthsAfter('2028-02-29T00:00:00.000Z', 3), '2028-05-29T00:00:00.000Z');
  // 非法输入 → null，不抛
  assert.equal(monthsAfter('not-a-date', 3), null);
  assert.equal(monthsAfter(null, 3), null);
});

test('monthsAfter · 边界：months 为 0 / 负数 / 小数 / 非数字', async () => {
  const { monthsAfter } = await import('../shared/flow.js');
  const iso = '2026-12-06T16:30:00.000Z';

  // 0 个月 → 原样返回（时刻不变）
  assert.equal(monthsAfter(iso, 0), iso);
  // 负数减月
  assert.equal(monthsAfter(iso, -1), '2026-11-06T16:30:00.000Z');
  assert.equal(monthsAfter(iso, -12), '2025-12-06T16:30:00.000Z');
  // 小数按 Math.trunc 截断（1.9 → 1），不是四舍五入
  assert.equal(monthsAfter(iso, 1.9), '2027-01-06T16:30:00.000Z');
  // 非数字按 0 处理（Number(x)||0），不抛、不返回 NaN
  for (const bad of ['abc', null, NaN]) {
    assert.equal(monthsAfter(iso, bad), iso, `months=${String(bad)} 应等价于 0`);
  }
  // 省略 → 默认 3 个月
  assert.equal(monthsAfter(iso), '2027-03-06T16:30:00.000Z');
  assert.equal(monthsAfter(iso, undefined), '2027-03-06T16:30:00.000Z');
});

test('monthsAfter · 边界：月末与跨年夹取', async () => {
  const { monthsAfter } = await import('../shared/flow.js');
  // 1-31 +1 → 2-28（平年），不落 3-03
  assert.equal(monthsAfter('2026-01-31T00:00:00.000Z', 1), '2026-02-28T00:00:00.000Z');
  // 3-31 -1 → 2-28
  assert.equal(monthsAfter('2026-03-31T00:00:00.000Z', -1), '2026-02-28T00:00:00.000Z');
  // 跨年：12-31 +1 → 次年 1-31
  assert.equal(monthsAfter('2026-12-31T00:00:00.000Z', 1), '2027-01-31T00:00:00.000Z');
  // 闰年 2-29 +12 → 次年 2-28（平年夹取）
  assert.equal(monthsAfter('2028-02-29T00:00:00.000Z', 12), '2029-02-28T00:00:00.000Z');
});

test('sealEligibility · completedAt 格式非法时给准确 reason，不返回自相矛盾的 ELIGIBLE', async () => {
  // 【这个缺陷长什么样】monthsAfter 对非法输入返回 null，原先三元退化到 'ELIGIBLE'，
  // 于是出现 eligible:false + reason:'ELIGIBLE'。dry-run 原样透出，
  // 屏 09 会念「具备封存资格」，真实封存的报错文案变成「不满足封存资格：ELIGIBLE」。
  const { sealEligibility } = await import('../shared/flow.js');
  const mkEngine = (completedAt) => ({
    d: { groups: [{ code: 'PG-001', completedAt }], sealedPackages: [], flowStates: [], projects: [] },
    now: () => '2027-06-01T00:00:00.000Z',
  });

  const bad = sealEligibility(mkEngine('garbage'), 'PG-001', '2027-06-01T00:00:00.000Z');
  assert.equal(bad.eligible, false);
  assert.equal(bad.reason, 'INVALID_COMPLETED_AT', '不得给出 ELIGIBLE');
  assert.equal(bad.eligibleAt, null);
  assert.equal(bad.completedAt, 'garbage', '回显原始值，便于排查');

  // 正常路径不受影响
  const ok = sealEligibility(mkEngine('2026-01-01T00:00:00.000Z'), 'PG-001', '2027-06-01T00:00:00.000Z');
  assert.equal(ok.eligible, true);
  assert.equal(ok.reason, 'ELIGIBLE');
  assert.equal(ok.eligibleAt, '2026-04-01T00:00:00.000Z');

  // 未满 3 个月
  const early = sealEligibility(mkEngine('2026-01-01T00:00:00.000Z'), 'PG-001', '2026-02-01T00:00:00.000Z');
  assert.equal(early.eligible, false);
  assert.equal(early.reason, 'NOT_YET_3_MONTHS');

  // 缺 completedAt
  const none = sealEligibility(mkEngine(null), 'PG-001', '2027-06-01T00:00:00.000Z');
  assert.equal(none.reason, 'NO_COMPLETED_AT');
});

test('monthsAfter · 在子进程里换三个时区跑，结果必须逐字节相同', async () => {
  // 同进程改 TZ 无效（V8 会缓存），必须起子进程。
  const { execFileSync } = await import('node:child_process');
  // Windows 路径不能直接放进 ESM 的 import（需要 file:// URL）
  const flowUrl = pathToFileURL(fileURLToPath(new URL('../shared/flow.js', import.meta.url))).href;
  const script = `
    import { monthsAfter } from ${JSON.stringify(flowUrl)};
    const cases = ['2026-12-06T16:30:00.000Z','2026-08-31T16:30:00.000Z','2026-01-31T12:00:00.000Z'];
    process.stdout.write(JSON.stringify(cases.map((c) => monthsAfter(c, 3))));
  `;
  const run = (tz) => execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, TZ: tz }, encoding: 'utf8',
  });
  const results = ['Asia/Shanghai', 'UTC', 'America/New_York'].map(run);
  assert.equal(new Set(results).size, 1,
    '不同时区结果不一致：' + ['Asia/Shanghai', 'UTC', 'America/New_York'].map((tz, k) => tz + ' -> ' + results[k]).join(' | '));
  assert.equal(results[0], '["2027-03-06T16:30:00.000Z","2026-11-30T16:30:00.000Z","2026-04-30T12:00:00.000Z"]');
});
