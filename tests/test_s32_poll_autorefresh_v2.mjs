/**
 * A2 · 屏 32 自动刷新（30s 静默只读轮询）测试 —— public/v2/skeleton.js
 *
 * 被测实现：
 *   · s32BooksSig(books)  = books.map(b => id + ':' + version).sort().join('|')，空 → ''
 *   · s32PollOnce(el)     一拍：只发 1 条 GET /api/v2/budget/books；签名与「当前 S32_BOOKS」相同则静默；
 *                         变了才更新 S32_BOOKS + 重绘 + toast('有新版本，已刷新') + 状态栏
 *   · s32StartPoll(el)    先 s32StopPoll() 再 setInterval(30000)，重复进屏不叠加
 *   · s32StopPoll()       clearInterval + s32PollTimer=0 + s32PollEl=null
 *   · enterBooks(el)      loadBooks 之后 s32StartPoll；render(no) 在 no !== '32' 时 s32StopPoll
 *
 * 覆盖：
 *   T1  只读：一拍只 1 条 GET（opts.method 为空、无 body、无写请求），query 带 projectId + windowType
 *   T2  s32BooksSig 纯函数口径（顺序无关 / version 变则变 / 只看 id:version / 缺字段容错）
 *   T3  签名相同：DOM 零触碰、不 toast、S32_BOOKS 不变
 *   T4  版本变了：更新数据 + 重绘三块 + toast 恰好一次 + 状态栏；随后同数据恢复静默
 *   T5  失败静默（500 / 网络错 / 401 / getCtx 抛错）：不 reject、不 toast、不碰 DOM、不改数据
 *   T6  el.hidden === true：这一拍整个让路（0 请求、不占在途序号）
 *   T7  签署在途（sign 文案「提交中…」）：GET 已发但不重绘、不 toast、数据不变；提交结束后下一拍恢复
 *   T8  ctx.code 为空：不发 books 请求（S32_CTX 缺省时先走 getCtx）
 *   T9  竞态：两拍并发，后发胜出，旧拍结果丢弃（不覆盖、不再弹提示）
 *   T10 竞态：请求期间切窗口 tab（S32_WIN 变）→ 旧窗口结果丢弃
 *   T11 竞态：请求期间屏被隐藏（el.hidden 变 true）→ 结果丢弃
 *   T12 定时器：S32_POLL_MS 常量；起 1 个 30s interval；重复启动不叠加；回调用启动时绑定的 el；
 *      停表后回调让路；重复 stop 不多清一次
 *   T13 enterBooks → 进屏即起表（loadBooks 之后），绑定的 el 就是这次进屏那个
 *   T14 render()：切到别的屏必须停表，回到屏 32 又起表，而 render('32') 本身不许多清一次
 *   T15 两本书：返回顺序相反 / 无关字段不同但 id:version 集合相同 → 仍判无变化，不被服务端顺序覆盖
 *   T16 真 toast + 真 render：DOM 真的换成新版（bk-ver / bk-no / win-tabs），toast 元素文案正确
 *
 * 写法同 tests/test_budget_books_parallel_skills_v2.mjs：vm 沙箱加载 skeleton.js，
 * api / toast / getToken / getCtx 换桩，DOM 用「惰性建盒子的桩」并统计 querySelector 被调次数
 * （「DOM 未被触碰」就是这么断言的）；window.setInterval / clearInterval 换成本文件的自增 id 桩，
 * 这样才能「数定时器个数」并「手动触发一拍」。不碰网络、不起服务。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSkeleton } from './helpers/skeleton_sandbox.mjs';

const BOOKS_URL = '/api/v2/budget/books';
const WINDOWS_URL = '/api/v2/budget/windows';
const SKILLS_URL = '/api/v2/ai/skills';
const POLL_MS = 30000;

const WIN = { windowType: 'eng_budget', windowLabel: '工程预算', exists: true };
const SKILL = { id: 'cost-auditor', name: '造价稽核官 CostAuditor（免费版）', priorityLabel: '高' };

/** 一版预算书（金额四段之和 = 总额 0，避免 renderBooks 的恒等校验写红，干扰断言） */
function book(version, id) {
  return {
    id: id || 'bk-1',
    version,
    bookNo: 'B-00' + version,
    status: 'DRAFT',
    statusLabel: '待确认',
    nextStep: 'owner',
    amountTotal: 0,
    area: 80,
    tierKey: 'standard',
    segments: { basic: 0, material: 0, labor: 0, other: 0 },
    approval: { ai: { by: 'u0', at: 1 }, design: { by: 'u1', at: 1 }, manager: { by: 'u2', at: 1 } },
  };
}

/** 让沙箱把当前这一批微任务跑完 */
async function flush() {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
}

/* ---------------- 定时器桩 ---------------- */

/** window.setInterval 桩：返回自增 id 并记下回调 → 可数个数、可手动触发 */
const timers = { nextId: 1, live: new Map(), cleared: [] };

function installTimers(sk) {
  sk.ctx.window.setInterval = (fn, ms) => {
    const id = timers.nextId++;
    timers.live.set(id, { fn, ms });
    return id;
  };
  sk.ctx.window.clearInterval = (id) => {
    timers.cleared.push(id);
    timers.live.delete(id);
  };
}

function resetTimers() {
  timers.nextId = 1;
  timers.live.clear();
  timers.cleared.length = 0;
}

/* ---------------- 环境 ---------------- */

/** 每个用例前把屏 32 的模块级状态归零（沙箱进程内只加载一次，用例之间不能互相污染） */
const RESET = [
  'S32_WINS = [];', 'S32_BOOKS = [];', 'S32_MEMBERS = [];', 'S32_CTX = null;',
  'S32_WIN = "eng_budget";',
  'S32_SKILLS = null;', 'S32_SKILLS_ERR = "";',
  'S32_SKILLS_LOADED = false;', 'S32_SKILLS_TOKEN = "";',
  's32SkillsPending = null;', 's32Seq = 0;', 's32Bound = false;',
  'toastEl = null;', 'toastTimer = 0;',
  's32PollTimer = 0;', 's32PollEl = null;', 's32PollSeq = 0;',
].join(' ');

/**
 * 真 toast：**只在第一次 setup 之前抓一次**。
 * setup 每次都会把 sk.ctx.toast 换成计数桩，第二个用例起再抓就只能抓到上一条用例留下的桩。
 * T16 要验证「真 toast() 写出的文案」，必须留着最初那个。
 */
const REAL = { toast: null };

/**
 * 装环境。
 * @param {{api?:Function, ctx?:object|null, books?:Array, wins?:Array}} opts
 *   api(url, o, n) → 响应（不传则一律返回 {items:[]}）
 *   ctx → S32_CTX 与 getCtx 的返回值；显式传 null 表示「S32_CTX 未缓存，走 getCtx」
 */
function setup(opts = {}) {
  const sk = loadSkeleton();
  if (!REAL.toast) REAL.toast = sk.ctx.toast;
  const calls = [];
  const toasts = [];
  const stats = { getCtxCalls: 0 };
  const ctx = opts.ctx === undefined
    ? { code: 'G1', name: '示例项目组', role: 'OWNER', groupIds: ['G1'] }
    : opts.ctx;

  sk.ctx.api = (url, o) => {
    calls.push({ url, opts: o || {} });
    if (opts.api) return opts.api(url, o || {}, calls.length);
    return Promise.resolve({ items: [] });
  };
  sk.ctx.toast = (m) => { toasts.push(m); };
  sk.ctx.getToken = () => 'tk-1';
  sk.ctx.getCtx = async () => { stats.getCtxCalls++; return ctx; };

  sk.evalIn(RESET);
  installTimers(sk);
  resetTimers();
  sk.evalIn('S32_BOOKS = ' + JSON.stringify(opts.books || []));
  sk.evalIn('S32_WINS = ' + JSON.stringify(opts.wins || []));
  if (ctx) sk.evalIn('S32_CTX = ' + JSON.stringify(ctx));
  return { sk, calls, toasts, stats, ctx };
}

/** loadBooks / enterBooks 需要的四类响应（只给 API 桩用，不代表轮询会调它们） */
function routes(booksList) {
  return (url) => {
    if (url === WINDOWS_URL) return Promise.resolve({ items: [WIN] });
    if (url.indexOf('/members') >= 0) return Promise.resolve({ items: [] });
    if (url === SKILLS_URL) return Promise.resolve({ items: [SKILL] });
    if (url === BOOKS_URL) return Promise.resolve({ items: booksList });
    return Promise.resolve({ items: [] });
  };
}

/**
 * 最小 DOM 桩：按选择器惰性建盒子，并统计 querySelector 被调次数。
 * 「DOM 未被触碰」= touches() === 0（版本没变 / 让路 / 失败 三条路径都应如此）。
 */
function makeEl(pre = {}) {
  const boxes = new Map();
  let touches = 0;
  const fresh = () => ({
    innerHTML: '', textContent: '', hidden: false, disabled: false, className: '', value: '',
    style: {}, dataset: {}, addEventListener: () => {}, removeEventListener: () => {},
    setAttribute: () => null, getAttribute: () => null,
    querySelector: () => null, querySelectorAll: () => [],
  });
  const box = (sel) => {
    touches++;
    if (!boxes.has(sel)) boxes.set(sel, fresh());
    return boxes.get(sel);
  };
  Object.keys(pre).forEach((sel) => { box(sel).textContent = pre[sel]; });
  const el = {
    hidden: false, dataset: {},
    querySelector: box, querySelectorAll: () => [],
    addEventListener: () => {}, removeEventListener: () => {},
  };
  return { el, box, touches: () => touches, resetTouches: () => { touches = 0; } };
}

/* ---------------- T1 只读 ---------------- */

test('T1 · 只读：一拍只发 1 条 GET /api/v2/budget/books，query 带 projectId + windowType，全程无写请求', async () => {
  const env = setup({ books: [book(1)] });
  const dom = makeEl();

  await env.sk.fn('s32PollOnce')(dom.el);

  assert.equal(env.calls.length, 1, '一拍只发 1 条请求（不重拉 windows / members / skills）');
  const c = env.calls[0];
  assert.equal(c.url, BOOKS_URL);
  assert.equal(c.opts.method, undefined, '不传 method 即 GET —— 轮询绝不发 POST/PUT/DELETE');
  assert.equal(c.opts.body, undefined, '只读请求不得带请求体');
  assert.equal(c.opts.query.projectId, 'G1', 'projectId 取 ctx.code');
  assert.equal(c.opts.query.windowType, 'eng_budget', 'windowType 取当前 S32_WIN');
  assert.equal(env.calls.filter((x) => x.opts.method).length, 0, '整拍不得出现任何显式 method（写请求）');
});

/* ---------------- T2 版本签名纯函数 ---------------- */

test('T2 · s32BooksSig：id:version 排序拼串（顺序无关 / version 变则变 / 只看版本 / 缺字段不抛错）', () => {
  const { sk } = setup();
  const sig = sk.fn('s32BooksSig');

  assert.equal(sig([]), '', '空列表 → 空串');
  assert.equal(sig(null), '', '非数组容错 → 空串');
  assert.equal(sig(undefined), '', 'undefined 也按空处理');
  assert.equal(sig([{ id: 'a', version: 1 }]), 'a:1', '单本 → "id:version"');
  assert.equal(sig([{ id: 'b', version: 2 }, { id: 'a', version: 1 }]), 'a:1|b:2',
    '多本签名形如 id:version 排序后以 | 连接，实际：' + sig([{ id: 'b', version: 2 }, { id: 'a', version: 1 }]));
  assert.equal(
    sig([{ id: 'a', version: 1 }, { id: 'b', version: 2 }]),
    sig([{ id: 'b', version: 2 }, { id: 'a', version: 1 }]),
    '返回顺序不影响签名（排序后拼串，避免无意义的重绘）',
  );
  assert.notEqual(sig([{ id: 'a', version: 1 }]), sig([{ id: 'a', version: 2 }]), 'version 变 → 签名必须变');
  assert.notEqual(sig([{ id: 'a', version: 1 }]), sig([{ id: 'b', version: 1 }]), 'id 变 → 签名必须变');
  assert.equal(
    sig([{ id: 'a', version: 1, amountTotal: 1 }]),
    sig([{ id: 'a', version: 1, amountTotal: 999 }]),
    '金额等其它字段不参与签名（version 才是这一版的权威标识）',
  );
  assert.equal(sig([{ version: 3 }]), ':3', '缺 id 用空串占位，不抛错');
  assert.equal(sig([{}]), ':', '字段全缺也不抛错');
});

/* ---------------- T3 版本相同 → 静默 ---------------- */

test('T3 · 版本签名相同：只发那 1 条 GET，DOM 零触碰、不 toast、S32_BOOKS 不变', async () => {
  const env = setup({ books: [book(1)], api: async () => ({ items: [book(1)] }) });
  const dom = makeEl();

  await env.sk.fn('s32PollOnce')(dom.el);

  assert.equal(env.calls.length, 1, '仍然只发那 1 条 GET');
  assert.equal(dom.touches(), 0, '没变化就不该碰 DOM（连 querySelector 都不该被调）');
  assert.equal(env.toasts.length, 0, '没变化不弹提示');
  assert.equal(env.sk.evalIn('S32_BOOKS.length'), 1, '数据保持原样');
  assert.equal(env.sk.evalIn('S32_BOOKS[0].version'), 1);
});

/* ---------------- T4 版本变了 → 重绘一次，随后恢复静默 ---------------- */

test('T4 · 版本变了：更新 S32_BOOKS + 重绘三块 + toast 恰好一次 + 状态栏；同数据再来一拍恢复静默', async () => {
  const env = setup({ books: [book(1)], wins: [WIN], api: async () => ({ items: [book(2)] }) });
  const dom = makeEl();

  await env.sk.fn('s32PollOnce')(dom.el);

  assert.equal(env.calls.length, 1, '一拍仍只有 1 条 GET');
  assert.equal(env.sk.evalIn('S32_BOOKS[0].version'), 2, 'S32_BOOKS 必须更新（否则下一拍还会再重绘一次）');
  assert.equal(env.toasts.length, 1, '有新版本才提示，且只提示一次');
  assert.equal(env.toasts[0], '有新版本，已刷新');
  assert.equal(dom.box('.status .st-right').textContent, '实时 · G1 预算书', '状态栏要写成当前项目组的实时态');
  assert.ok(dom.box('[data-ov-rows="win-tabs"]').innerHTML.includes('工程预算'), 'renderTabs 应已重绘');
  assert.ok(dom.box('[data-ov="bk-ver"]').innerHTML.includes('v2'), 'renderBooks 应已重绘（版本号 v2）');
  assert.ok(dom.box('[data-ov-rows="skills"]').innerHTML.length > 0, 'renderSkills 应已重绘');

  // 同一份数据再来一拍：签名已同步 → 必须恢复静默（绝不每拍重绘一次）
  const touchesBefore = dom.touches();
  env.calls.length = 0;
  await env.sk.fn('s32PollOnce')(dom.el);
  assert.equal(env.calls.length, 1, '下一拍照样发 1 条 GET');
  assert.equal(env.toasts.length, 1, '第二拍不得再弹提示');
  assert.equal(dom.touches(), touchesBefore, '第二拍不该再碰 DOM');
});

/* ---------------- T5 失败静默 ---------------- */

test('T5 · 失败静默：500 / 网络错 / 401 / getCtx 抛错 → 不 reject、不 toast、不碰 DOM、数据不变', async () => {
  const cases = [
    ['HTTP 500', Object.assign(new Error('服务端内部错误'), { status: 500, code: 'INTERNAL' })],
    ['网络不可用', Object.assign(new Error('网络不可用'), { status: 0, code: 'NETWORK_UNAVAILABLE' })],
    ['401 掉线', Object.assign(new Error('登录已过期'), { status: 401, code: 'AUTH_REQUIRED' })],
  ];

  for (const [label, err] of cases) {
    const env = setup({ books: [book(1)], api: async () => { throw err; } });
    const dom = makeEl();

    // 这里不接 try/catch：s32PollOnce 若 reject，await 直接让用例变红（「永不 reject」就是断言本身）
    await env.sk.fn('s32PollOnce')(dom.el);

    assert.equal(env.toasts.length, 0, label + '：静默失败不得弹提示');
    assert.equal(dom.touches(), 0, label + '：不得碰 DOM（不清屏、不写错误区）');
    assert.equal(env.sk.evalIn('S32_BOOKS[0].version'), 1, label + '：不得改数据');
  }

  // ④ getCtx 抛错（连上下文都取不到）：同样静默，且绝不发 books 请求
  const env = setup({ ctx: null, books: [book(1)] });
  env.sk.ctx.getCtx = async () => { throw new Error('ctx 服务不可用'); };
  const dom = makeEl({ '#s32-err': '上一次留下的错误文案' });
  await env.sk.fn('s32PollOnce')(dom.el);
  assert.equal(env.calls.length, 0, '拿不到上下文就不发 books 请求');
  assert.equal(env.toasts.length, 0, '不提示');
  assert.equal(env.sk.evalIn('S32_BOOKS[0].version'), 1, '不动屏幕数据');
  assert.equal(dom.box('#s32-err').textContent, '上一次留下的错误文案', '#s32-err 不得被写红（保持原样）');
});

/* ---------------- T6 屏不可见 → 整拍让路 ---------------- */

test('T6 · el.hidden === true（屏不可见）：整拍让路，0 请求、不占在途序号', async () => {
  const env = setup({ books: [book(1)], api: async () => ({ items: [book(2)] }) });
  const dom = makeEl();
  dom.el.hidden = true;
  const seqBefore = env.sk.evalIn('s32PollSeq');

  await env.sk.fn('s32PollOnce')(dom.el);

  assert.equal(env.calls.length, 0, '屏不可见时连 GET 都不发（没有读者的请求就是白烧流量）');
  assert.equal(env.toasts.length, 0);
  assert.equal(dom.touches(), 0);
  assert.equal(env.sk.evalIn('s32PollSeq'), seqBefore, '提前让路的这一拍不占用在途序号');
});

/* ---------------- T7 签署在途 → 让路（但 GET 已发出） ---------------- */

test('T7 · 签署在途（#s32-sign 文案「提交中…」）：GET 已发但不重绘不提示，提交结束后下一拍恢复', async () => {
  const env = setup({ books: [book(1)], wins: [WIN], api: async () => ({ items: [book(2)] }) });
  const dom = makeEl({ '#s32-sign': '提交中…' });

  await env.sk.fn('s32PollOnce')(dom.el);

  assert.equal(env.calls.length, 1, '「提交中…」只在版本已变的分支里判，所以这条 GET 已经发出去了');
  assert.equal(env.toasts.length, 0, '不得在签署途中弹「有新版本」');
  assert.equal(env.sk.evalIn('S32_BOOKS[0].version'), 1, '不得写入新数据（重绘会按角色复原按钮态，可能诱发重复提交）');
  assert.equal(dom.box('[data-ov-rows="win-tabs"]').innerHTML, '', '未重绘：win-tabs 没被写过');

  // 让路只是「晚一拍」，不是永久失效：doApprove 结束后按钮文案复原 → 下一拍应正常刷新
  dom.box('#s32-sign').textContent = '业主确认并锁定';
  await env.sk.fn('s32PollOnce')(dom.el);
  assert.equal(env.toasts.length, 1, '提交结束后下一拍应恢复自动刷新');
  assert.equal(env.sk.evalIn('S32_BOOKS[0].version'), 2, '数据源更新到服务端最新版');
});

/* ---------------- T8 没有可见项目组 ---------------- */

test('T8 · ctx.code 为空：不发 books 请求；S32_CTX 未缓存时先走 getCtx 再判空', async () => {
  // ① S32_CTX 已缓存但 code 为空
  let env = setup({ ctx: {} });
  let dom = makeEl();
  await env.sk.fn('s32PollOnce')(dom.el);
  assert.equal(env.calls.length, 0, '没有 projectId 就不发请求（与 loadBooks 同口径）');
  assert.equal(env.toasts.length, 0);
  assert.equal(env.stats.getCtxCalls, 0, 'S32_CTX 已缓存 → 不必再走 getCtx');

  // ② S32_CTX 未缓存（null）→ 先 getCtx；拿到的 ctx 依然没有 code → 同样不发
  env = setup({ ctx: null });
  dom = makeEl();
  env.sk.ctx.getCtx = async () => { env.stats.getCtxCalls++; return {}; };
  await env.sk.fn('s32PollOnce')(dom.el);
  assert.equal(env.stats.getCtxCalls, 1, 'S32_CTX 缺省时应先取一次 ctx');
  assert.equal(env.calls.length, 0, '取不到 code 就不发 books 请求');
});

/* ---------------- T9 竞态：后发胜出 ---------------- */

test('T9 · 竞态：两拍并发时后发胜出，先发那拍回来得再晚也被丢弃', async () => {
  const gates = [];
  const env = setup({ books: [book(1)], api: () => new Promise((resolve) => gates.push(resolve)) });
  const dom = makeEl();

  const p1 = env.sk.fn('s32PollOnce')(dom.el);
  const p2 = env.sk.fn('s32PollOnce')(dom.el);   // 上一拍还没回来就又跑了一拍
  assert.equal(env.calls.length, 2, '两拍各发 1 条 GET');
  assert.equal(env.sk.evalIn('s32PollSeq'), 2, '在途序号只增不减');

  // 先放行「后发」的那一拍（版本 3）→ 它胜出
  gates[1]({ items: [book(3)] });
  await p2;
  assert.equal(env.sk.evalIn('S32_BOOKS[0].version'), 3, '后发的一拍应被采纳');
  assert.equal(env.toasts.length, 1);

  // 再放行「先发」的那一拍（版本 2）→ 序号已过期，必须丢弃
  gates[0]({ items: [book(2)] });
  await p1;
  assert.equal(env.sk.evalIn('S32_BOOKS[0].version'), 3, '旧拍的结果不得覆盖新拍');
  assert.equal(env.toasts.length, 1, '旧拍不得再弹一次提示');
});

/* ---------------- T10 竞态：切窗口 tab ---------------- */

test('T10 · 竞态：请求期间切了窗口 tab（S32_WIN 变）→ 旧窗口结果丢弃', async () => {
  const gates = [];
  const env = setup({ books: [book(1)], api: () => new Promise((resolve) => gates.push(resolve)) });
  const dom = makeEl();

  const p = env.sk.fn('s32PollOnce')(dom.el);
  assert.equal(env.calls[0].opts.query.windowType, 'eng_budget', '请求锁定发出时的窗口');

  env.sk.evalIn('S32_WIN = "ai_budget";');   // 用户切了窗口 tab
  gates[0]({ items: [book(2)] });
  await p;

  assert.equal(env.toasts.length, 0, '结果属于旧窗口，不得提示');
  assert.equal(env.sk.evalIn('S32_BOOKS[0].version'), 1, '不得把旧窗口的数据写进当前窗口的屏');
});

/* ---------------- T11 竞态：屏被隐藏 ---------------- */

test('T11 · 竞态：请求期间屏被隐藏（el.hidden 变 true）→ 结果丢弃', async () => {
  const gates = [];
  const env = setup({ books: [book(1)], api: () => new Promise((resolve) => gates.push(resolve)) });
  const dom = makeEl();

  const p = env.sk.fn('s32PollOnce')(dom.el);
  dom.el.hidden = true;                       // 请求还在路上，用户切走了
  gates[0]({ items: [book(2)] });
  await p;

  assert.equal(env.toasts.length, 0, '屏已经不可见，结果没有读者 → 不提示');
  assert.equal(env.sk.evalIn('S32_BOOKS[0].version'), 1, '不得在看不见的屏上偷偷改数据');
  assert.equal(dom.box('[data-ov-rows="win-tabs"]').innerHTML, '', '不得重绘');
});

/* ---------------- T12 定时器生命周期 ---------------- */

test('T12 · 定时器：S32_POLL_MS=30000、起 1 个 30s interval、重复启动不叠加、回调用绑定的 el、停表让路、重复 stop 不多清', async () => {
  const env = setup({ books: [book(1)], api: async () => ({ items: [book(1)] }) });
  const dom = makeEl();
  const start = env.sk.fn('s32StartPoll');
  const stop = env.sk.fn('s32StopPoll');

  assert.equal(env.sk.val('S32_POLL_MS'), POLL_MS, '轮询间隔常量必须就是 30000ms（常量本身不许被改）');

  start(dom.el);
  assert.equal(timers.live.size, 1, '应挂 1 个定时器');
  assert.deepEqual([...timers.live.values()].map((t) => t.ms), [POLL_MS], '间隔必须是 30s（S32_POLL_MS）');
  const firstId = env.sk.evalIn('s32PollTimer');
  assert.equal(firstId, 1, 's32PollTimer 应记下 setInterval 的句柄');
  assert.equal(env.sk.evalIn('s32PollEl'), dom.el, 's32PollEl 应记住这次启动绑定的 el');

  // 重复进屏再启动 → 先停旧的，绝不叠加
  start(dom.el);
  assert.equal(timers.live.size, 1, '连调两次 s32StartPoll 也只有 1 个定时器（防叠加）');
  assert.equal(timers.cleared.length, 1, '旧的句柄必须被 clearInterval 摘掉');

  // 定时器回调：触发一拍（用的是启动时绑定的 el，不读「当前屏」）
  const cb = [...timers.live.values()][0].fn;
  cb();
  await flush();
  assert.equal(env.calls.length, 1, '定时器回调应触发 1 条 GET');
  assert.equal(env.calls[0].url, BOOKS_URL);

  // 停表 → 句柄清零、绑定解绑
  stop();
  assert.equal(timers.live.size, 0, 's32StopPoll 必须 clearInterval');
  assert.equal(env.sk.evalIn('s32PollTimer'), 0, 's32PollTimer 归零');
  assert.equal(env.sk.evalIn('s32PollEl'), null, 's32PollEl 解绑');

  // 重复 stop（句柄已是 0）→ 不该再 clearInterval 一次
  const clearsAfterStop = timers.cleared.length;
  stop();
  assert.equal(timers.cleared.length, clearsAfterStop, '重复 s32StopPoll 不得多清一次（句柄为 0 时直接跳过）');
  assert.equal(env.sk.evalIn('s32PollTimer'), 0);

  // 停表后同一个回调再跑（竞态尾巴）：s32PollEl 已置空 → 直接让路，不再发请求
  const before = env.calls.length;
  cb();
  await flush();
  assert.equal(env.calls.length, before, '停表后回调这一拍必须让路（不回读当前屏）');
});

/* ---------------- T13 enterBooks 起表 ---------------- */

test('T13 · enterBooks：进屏即起表（在 loadBooks 之后），绑定的是这次进屏的 el', async () => {
  const env = setup({ books: [book(1)], wins: [WIN], api: routes([book(1)]) });
  const dom = makeEl();

  env.sk.fn('enterBooks')(dom.el);
  await flush();

  assert.equal(timers.live.size, 1, '进屏应挂 1 个 30s 定时器');
  assert.deepEqual([...timers.live.values()].map((t) => t.ms), [POLL_MS]);
  assert.equal(env.sk.evalIn('s32PollEl'), dom.el, '定时器绑定的 el 就是这次进屏的 el');
  assert.ok(env.calls.some((c) => c.url === BOOKS_URL), '首屏 loadBooks 照常发 books 请求');
  assert.equal(env.sk.evalIn('S32_BOOKS[0].version'), 1, '首屏数据照常落库（A2 不改 loadBooks 语义）');
});

/* ---------------- T14 render() 切屏停表 / 回屏起表 ---------------- */

test('T14 · render()：切走屏 32 必须停表；回到屏 32 又起表；render("32") 本身不许多清一次', async () => {
  const env = setup({ books: [book(1)], wins: [WIN], api: routes([book(1)]) });
  const dom = makeEl();
  // byNo 是顶层 const 空对象（沙箱里没有真实 [data-screen] 节点），这里把 32 / 33 两屏挂上桩盒子
  env.sk.ctx.__el = dom.el;
  env.sk.evalIn('byNo["32"] = __el; byNo["33"] = __el;');

  env.sk.fn('s32StartPoll')(dom.el);
  assert.equal(timers.live.size, 1, '前置：定时器在跑');

  env.sk.evalIn('render("33")');
  assert.equal(timers.live.size, 0, '切到别的屏 → 定时器必须被摘掉（否则离开屏 32 还在白烧请求）');
  assert.equal(env.sk.evalIn('s32PollTimer'), 0);
  assert.equal(env.sk.evalIn('s32PollEl'), null);

  env.sk.evalIn('render("32")');   // 回屏：enterBooks → loadBooks + s32StartPoll
  await flush();
  assert.equal(timers.live.size, 1, '回到屏 32 应重新起表');
  assert.deepEqual([...timers.live.values()].map((t) => t.ms), [POLL_MS]);
  assert.equal(env.sk.evalIn('s32PollEl'), dom.el, '重新起表后绑定的仍是屏 32 的 el');

  // 反向：render('32') 自己不许把本屏定时器停掉（停表只在 no !== '32' 时做）。
  // 这里把 enter 置空以隔离 enterBooks 里的 s32StartPoll（它本来就会先停再起），
  // 才能看出 render() 这一层有没有多清一次。
  const realEnter = env.sk.ctx.enter;
  env.sk.ctx.enter = () => {};
  try {
    const clearedBefore = timers.cleared.length;
    const liveBefore = [...timers.live.keys()];
    env.sk.evalIn('render("32")');
    assert.equal(timers.cleared.length, clearedBefore, 'render("32") 不得多清一次定时器');
    assert.deepEqual([...timers.live.keys()], liveBefore, '屏 32 自己的定时器仍在跑（句柄未换）');
    assert.equal(env.sk.evalIn('s32PollTimer') !== 0, true, '定时器句柄非 0');
  } finally {
    env.sk.ctx.enter = realEnter;
  }
});

/* ---------------- T15 两本书：顺序 / 无关字段都不算「变了」 ---------------- */

test('T15 · 两本书：返回顺序相反、无关字段不同但 id:version 集合相同 → 仍判「无变化」，且不被服务端顺序覆盖', async () => {
  // 屏幕上：bk-2 在前；服务端返回：bk-1 在前，且金额 / 状态 / 书号全都不一样
  const onScreen = [{ id: 'bk-2', version: 1 }, { id: 'bk-1', version: 2 }];
  const fromServer = [
    { id: 'bk-1', version: 2, amountTotal: 99999, status: 'CONFIRMED', bookNo: 'B-002' },
    { id: 'bk-2', version: 1, amountTotal: 123, status: 'CONFIRMED', bookNo: 'B-001' },
  ];
  const env = setup({ books: onScreen, api: async () => ({ items: fromServer }) });
  const dom = makeEl();

  await env.sk.fn('s32PollOnce')(dom.el);

  assert.equal(env.toasts.length, 0, '顺序与无关字段的差异不得触发「有新版本」提示');
  assert.equal(dom.touches(), 0, '不得重绘（判据只看 id:version 集合）');
  assert.equal(env.sk.evalIn('S32_BOOKS[0].id'), 'bk-2', 'S32_BOOKS 不得被服务端返回顺序覆盖');
  assert.equal(env.sk.evalIn('S32_BOOKS[1].id'), 'bk-1');
});

/* ---------------- T16 真 toast + 真 render：DOM 真的换成新版 ---------------- */

test('T16 · 真 toast + 真 render：DOM 换成新版（bk-ver/bk-no/win-tabs），toast 元素文案为「有新版本，已刷新」', async () => {
  const env = setup({ books: [book(2)], wins: [WIN], api: async () => ({ items: [book(3)] }) });
  env.sk.ctx.toast = REAL.toast;   // 放回真 toast（写 document.createElement 出来的那个 div）
  const dom = makeEl();

  await env.sk.fn('s32PollOnce')(dom.el);

  const verHtml = dom.box('[data-ov="bk-ver"]').innerHTML;
  const noHtml = dom.box('[data-ov="bk-no"]').innerHTML;
  assert.ok(verHtml.includes('v3'), '版本号应更新成 v3（真 renderBooks 写进去的），实际：' + verHtml);
  assert.ok(noHtml.includes('B-003'), '书号应更新成 B-003，实际：' + noHtml);
  assert.ok(dom.box('[data-ov-rows="win-tabs"]').innerHTML.includes('工程预算'), '窗口 tab 由真 renderTabs 重绘');

  const toastText = String(env.sk.evalIn('toastEl ? toastEl.textContent : ""'));
  assert.equal(toastText, '有新版本，已刷新', '真 toast() 写出的文案要正确，实际：' + toastText);

  // 同数据再来一拍：DOM 不再被改动
  const before = dom.box('[data-ov="bk-ver"]').innerHTML;
  await env.sk.fn('s32PollOnce')(dom.el);
  assert.equal(dom.box('[data-ov="bk-ver"]').innerHTML, before, '同版本一拍不得再重绘 DOM');
});
