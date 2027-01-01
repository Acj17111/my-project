/**
 * A1 · 屏 32 doApprove 写操作「进行中态」测试（public/v2/skeleton.js）
 *
 * 覆盖：
 *   T1 进行中态：进入 doApprove 立刻 —— 按钮 textContent='提交中…'、disabled=true、
 *      说明区 hint='提交中…'、#s32-err 被清空（hidden=true / textContent=''）；
 *      POST 目标 /api/v2/budget/books/<encodeURIComponent(id)>/approve，body { step: next }
 *   T2 失败还原：reject → 按钮文案 / disabled / hint 全还原，错误写进 #s32-err 且以「签署失败：」开头，不触发 loadBooks
 *   T3 成功：调 loadBooks 回读；loadBooks 重绘的 hint 不会被 finally 覆盖掉
 *   T4 401：早退不写错误文案，但 finally 仍把「提交中…」的 hint 还原
 *   T5 成功但 loadBooks 抛错：hint 不残留「提交中…」，按钮还原，错误「签署失败：」
 *   T6 前置守卫：没有待签步骤（nextStep=null）/ 没有预算书 → 不发 POST、不改按钮
 *   T7 无前端防重入锁：两次连续 doApprove 会发两次 POST（同一 Idempotency-Key，幂等靠服务端）
 *   T8 成功路径走**真** loadBooks / 真 toast（T3 用的是桩）：hint 由 renderSignButton 依回读结果重绘成
 *      「已完成全部审批…」，finally 不会把重绘后的文案盖回去，按钮被隐藏
 *
 * 写法同 tests/test_budget_skills_card_v2.mjs：vm 沙箱加载 skeleton.js（helpers/skeleton_sandbox.mjs），
 * api / toast / loadBooks 换桩，不碰网络、不起服务。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSkeleton } from './helpers/skeleton_sandbox.mjs';

const SIGN = '#s32-sign';
const HINT = '[data-ov="s32-hint"]';
const ERR = '#s32-err';

const OLD_SIGN_TEXT = '设计复核通过';
const OLD_HINT_TEXT = '当前待签步骤：设计复核，签署后流转到下一步';
const NEXT_HINT_TEXT = '当前待签步骤：项管审核，签署后流转到下一步';

/** 待签预算书（version 倒序取 books[0]；id 故意带斜杠，验证 URL 里的 encodeURIComponent） */
const BOOK = { id: 'bk/1', version: 3, status: 'PENDING', nextStep: 'design' };
const BOOK_TERMINAL = { id: 'bk/2', version: 1, status: 'VOID', nextStep: null };

/** 签完之后服务端回读到的书：全部签完、已确认锁定（nextStep 为 null 是服务端的权威结论） */
const BOOK_DONE = {
  id: 'bk/1',
  version: 3,
  bookNo: 'B-001',
  status: 'CONFIRMED',
  statusLabel: '已确认',
  nextStep: null,
  amountTotal: 0,
  area: 80,
  tierKey: 'standard',
  segments: { basic: 0, material: 0, labor: 0, other: 0 },
  approval: {
    ai: { by: 'u0', at: 1 }, design: { by: 'u1', at: 1 },
    manager: { by: 'u2', at: 1 }, owner: { by: 'u3', at: 1 },
  },
};
const WINDOW_ROW = { windowType: 'eng_budget', windowLabel: '工程预算', exists: true };
const DONE_HINT = '已完成全部审批，预算书已确认锁定（改档/改金额需新建版本重走流程）';

/** 最小 DOM 桩：按选择器惰性建盒子，并预置「提交前」的按钮与说明区文案 */
function makeEl() {
  const boxes = new Map();
  const box = (sel) => {
    if (!boxes.has(sel)) boxes.set(sel, { innerHTML: '', textContent: '', hidden: false, disabled: false });
    return boxes.get(sel);
  };
  box(SIGN).textContent = OLD_SIGN_TEXT;
  box(SIGN).disabled = false;
  box(SIGN).hidden = false;
  box(HINT).textContent = OLD_HINT_TEXT;
  box(ERR).hidden = true;
  box(ERR).textContent = '';
  // 顶层声明只要求 querySelector/querySelectorAll（无需真实 DOM）
  return { el: { querySelector: box, querySelectorAll: () => [] }, box };
}

/**
 * 真 loadBooks / 真 toast：**只在第一次 setup 之前抓一次**。
 * 为什么用模块级而不在 setup 里抓：setup 每次都会把这两个全局换成桩，
 * 第二个用例起抓到的是上一条用例留下的桩（这个坑让 T8 一度测了个「假 loadBooks」）。
 */
const REAL = { loadBooks: null, toast: null };

/** 装环境：api 换 deferred 桩（由用例决定何时放行），toast / loadBooks 换成可观测的桩 */
function setup(api) {
  const sk = loadSkeleton();
  if (!REAL.loadBooks) REAL.loadBooks = sk.ctx.loadBooks;
  if (!REAL.toast) REAL.toast = sk.ctx.toast;
  const toasts = [];
  const loads = [];
  sk.ctx.api = api;
  sk.ctx.toast = (m) => { toasts.push(m); };
  sk.ctx.loadBooks = async (el) => { loads.push(el); };
  sk.evalIn('S32_BOOKS = ' + JSON.stringify([BOOK]) + '; S32_CTX = { role: "DESIGN" }; S32_WIN = "eng_budget";');
  return { sk, toasts, loads, realLoadBooks: REAL.loadBooks, realToast: REAL.toast };
}

/** deferred api 桩：记录调用参数，返回一个「由用例手动放行」的 Promise */
function deferredApi() {
  const calls = [];
  const gates = [];
  function api(url, opts) {
    calls.push({ url, opts: opts || {} });
    return new Promise((resolve, reject) => gates.push({ resolve, reject }));
  }
  return { api, calls, gates };
}

const errOf = (status, message) => Object.assign(new Error(message || '失败'), { status });
const bodyOf = (call) => JSON.stringify(call.opts.body);

/* ---------------- T1 进行中态 ---------------- */

test('A1 · doApprove 进行中态：按钮灰掉写「提交中…」，hint 同步写「提交中…」，错误区清空', () => {
  const { api, calls, gates } = deferredApi();
  const { sk } = setup(api);
  const { el, box } = makeEl();

  sk.fn('doApprove')(el);   // 不 await：只观察「请求在途」这一刻

  assert.equal(box(SIGN).textContent, '提交中…', '按钮文案应变成「提交中…」');
  assert.equal(box(SIGN).disabled, true, '按钮应置灰，防止用户以为点了没反应');
  assert.equal(box(HINT).textContent, '提交中…', '说明区同步写「提交中…」（错误区不能拿来显示进度）');
  assert.equal(box(ERR).textContent, '', '提交前应清空上一次的错误文案');
  assert.equal(box(ERR).hidden, true, '错误区应保持隐藏');

  assert.equal(calls.length, 1, '应发出 1 个 POST');
  assert.equal(calls[0].url, '/api/v2/budget/books/bk%2F1/approve', 'id 必须 encodeURIComponent 后拼进路径');
  assert.equal(calls[0].opts.method, 'POST');
  assert.equal(bodyOf(calls[0]), '{"step":"design"}', 'body 应为服务端给出的待签步骤');

  gates[0].resolve({ changed: true, nextStep: 'manager' });   // 收尾：让 Promise settle
});

/* ---------------- T2 失败还原 ---------------- */

test('A1 · doApprove 失败：按钮文案 / disabled / hint 全还原，#s32-err 写「签署失败：」，不触发 loadBooks', async () => {
  const { api, gates } = deferredApi();
  const { sk, loads } = setup(api);
  const { el, box } = makeEl();

  const running = sk.fn('doApprove')(el);
  gates[0].reject(errOf(500, '服务端错误'));
  await running;

  assert.equal(box(SIGN).textContent, OLD_SIGN_TEXT, '失败后按钮文案必须还原成提交前原文');
  assert.equal(box(SIGN).disabled, false, '失败后按钮必须重新可点（否则用户没法重试）');
  assert.equal(box(HINT).textContent, OLD_HINT_TEXT, '失败后 hint 必须还原成「当前待签步骤…」');
  assert.equal(box(HINT).textContent.includes('提交中'), false, 'hint 不得残留「提交中…」');
  assert.equal(box(ERR).hidden, false, '错误区应显示出来');
  assert.ok(box(ERR).textContent.startsWith('签署失败：'), '错误文案应以「签署失败：」开头，实际：' + box(ERR).textContent);
  assert.ok(box(ERR).textContent.includes('服务端错误'), '错误文案应带上服务端 message');
  assert.equal(loads.length, 0, '失败时不应回读 loadBooks');
});

/* ---------------- T3 成功 ---------------- */

test('A1 · doApprove 成功：调 loadBooks 回读，finally 不覆盖 loadBooks 重绘的 hint', async () => {
  const { api, gates } = deferredApi();
  const { sk, loads, toasts } = setup(api);
  const { el, box } = makeEl();

  // 模拟真实 loadBooks 的重绘：renderSignButton 会把 hint 改写成「新待签步骤」
  sk.ctx.loadBooks = async (e) => {
    loads.push(e);
    box(HINT).textContent = NEXT_HINT_TEXT;
    box(SIGN).textContent = '项管审核通过';
    box(SIGN).disabled = true;   // 当前角色 DESIGN，下一步不归我签
  };

  const running = sk.fn('doApprove')(el);
  gates[0].resolve({ changed: true, nextStep: 'manager' });
  await running;

  assert.equal(loads.length, 1, '成功后必须回读服务端状态（不靠本地推断）');
  assert.equal(box(HINT).textContent, NEXT_HINT_TEXT, 'loadBooks 重绘的 hint 不能被 finally 覆盖回旧文案');
  assert.equal(box(SIGN).textContent, '项管审核通过', '按钮由 loadBooks 重绘，doApprove 不得再改它');
  assert.ok(toasts.length >= 1 && toasts[0].includes('已签署：design'), '应有成功轻提示，实际：' + JSON.stringify(toasts));
  assert.ok(toasts[0].includes('manager'), '提示应带上服务端给的下一步');
  assert.equal(box(ERR).textContent, '', '成功后不应写错误文案');
});

/* ---------------- T4 401 ---------------- */

test('A1 · doApprove 401：早退不写错误文案，但 hint 不残留「提交中…」', async () => {
  const { api, gates } = deferredApi();
  const { sk, loads } = setup(api);
  const { el, box } = makeEl();

  const running = sk.fn('doApprove')(el);
  gates[0].reject(errOf(401, '登录已过期'));
  await running;

  assert.equal(box(HINT).textContent, OLD_HINT_TEXT, '401 早退后 finally 仍应把「提交中…」还原');
  assert.equal(box(ERR).textContent, '', '401 不写「签署失败：」（api.js 已跳登录屏）');
  assert.equal(box(ERR).hidden, true, '401 不显示错误区');
  assert.equal(loads.length, 0, '401 不回读');
  // 现状记录：401 分支不改按钮文案（整屏即将被登录屏替换）
  assert.equal(box(SIGN).textContent, '提交中…', '401 早退路径不还原按钮文案（保持现状）');
  assert.equal(box(SIGN).disabled, true, '401 路径按钮仍为置灰态（保持现状）');
});

/* ---------------- T5 成功但回读抛错 ---------------- */

test('A1 · doApprove 成功后 loadBooks 抛错：hint 不残留「提交中…」，按钮还原，写「签署失败：」', async () => {
  const { api, gates } = deferredApi();
  const { sk } = setup(api);
  const { el, box } = makeEl();
  sk.ctx.loadBooks = async () => { throw new Error('回读失败'); };

  const running = sk.fn('doApprove')(el);
  gates[0].resolve({ changed: true, nextStep: 'manager' });
  await running;

  assert.equal(box(HINT).textContent.includes('提交中'), false, 'hint 绝不能残留「提交中…」');
  assert.equal(box(HINT).textContent, OLD_HINT_TEXT, 'hint 还原成提交前原文');
  assert.equal(box(SIGN).textContent, OLD_SIGN_TEXT, '按钮文案还原');
  assert.equal(box(SIGN).disabled, false, '按钮重新可点');
  assert.ok(box(ERR).textContent.startsWith('签署失败：'), '回读失败也经 catch 报「签署失败：」');
  assert.ok(box(ERR).textContent.includes('回读失败'), '应带上异常 message');
});

/* ---------------- T6 前置守卫 ---------------- */

test('A1 · doApprove 守卫：无待签步骤 / 无预算书 → 不发 POST、不改按钮', async () => {
  const { api, calls } = deferredApi();
  const { sk } = setup(api);
  const { el, box } = makeEl();

  // ① nextStep=null（终态书的权威结论，不能当缺失去兜底推导）
  sk.evalIn('S32_BOOKS = ' + JSON.stringify([BOOK_TERMINAL]) + ';');
  await sk.fn('doApprove')(el);
  assert.equal(calls.length, 0, '没有待签步骤时不得发 POST（否则必撞 409）');
  assert.equal(box(SIGN).textContent, OLD_SIGN_TEXT, '按钮文案不应被改');
  assert.equal(box(SIGN).disabled, false, '按钮 disabled 不应被改');
  assert.ok(box(ERR).textContent.includes('当前没有待签步骤'), '应提示没有待签步骤，实际：' + box(ERR).textContent);

  // ② 完全没有预算书 → 静默 return
  const box2 = makeEl();
  sk.evalIn('S32_BOOKS = [];');
  await sk.fn('doApprove')(box2.el);
  assert.equal(calls.length, 0, '没有预算书时不得发 POST');
  assert.equal(box2.box(SIGN).textContent, OLD_SIGN_TEXT, '没有预算书时按钮不动');
  assert.equal(box2.box(ERR).textContent, '', '没有预算书时不写错误文案');
});

/* ---------------- T7 无前端防重入锁 ---------------- */

test('A1 · doApprove 无防重入锁：连点两次发两次 POST（同 body，幂等靠服务端）', async () => {
  const { api, calls, gates } = deferredApi();
  const { sk } = setup(api);
  const { el } = makeEl();

  const p1 = sk.fn('doApprove')(el);
  const p2 = sk.fn('doApprove')(el);   // 请求还在途时又点一次

  assert.equal(calls.length, 2, '现状：前端不拦重入，两次都会发 POST（幂等由服务端按同名 Idempotency-Key 兜）');
  assert.equal(bodyOf(calls[0]), bodyOf(calls[1]), '两次 body 应一致 → api.js 会算出同一个幂等键');
  assert.equal(calls[0].url, calls[1].url, '两次 POST 打到同一 URL');

  gates.forEach((g) => g.resolve({ changed: true, nextStep: 'manager' }));
  await Promise.all([p1, p2]);
});

/* ---------------- T8 成功路径走真实 loadBooks（不桩模拟重绘） ---------------- */

test('A1 · doApprove 成功 + 真实 loadBooks：hint 由 renderSignButton 按回读结果重绘，finally 不盖回去', async () => {
  // T3 用桩模拟「loadBooks 重绘」；这一条把真 loadBooks / 真 toast 放回去，
  // 在真链路上再验一次结论：hint 变成 renderSignButton 依回读结果写的文案（不是「提交中…」、也不是旧文案），
  // 签署按钮被它隐藏，toast 文案出自真 toast()。
  const APPROVE_URL = '/api/v2/budget/books/bk%2F1/approve';
  const gates = [];
  const routing = (url) => {
    if (url === APPROVE_URL) return new Promise((resolve, reject) => gates.push({ resolve, reject }));
    if (url === '/api/v2/budget/windows') return Promise.resolve({ items: [WINDOW_ROW] });
    if (url.indexOf('/members') >= 0) return Promise.resolve({ items: [] });
    if (url === '/api/v2/ai/skills') return Promise.resolve({ items: [] });
    if (url === '/api/v2/budget/books') return Promise.resolve({ items: [BOOK_DONE] });
    return Promise.resolve({ items: [] });
  };

  const { sk, loads, realLoadBooks, realToast } = setup(routing);
  sk.ctx.loadBooks = realLoadBooks;     // 放回真 loadBooks
  sk.ctx.toast = realToast;             // 放回真 toast（写的是 document.createElement 出来的那个 div）
  sk.ctx.getToken = () => 'tk-1';
  sk.ctx.getCtx = async () => ({ code: 'G1', name: '示例项目组', role: 'OWNER', groupIds: ['G1'] });
  sk.evalIn('S32_WINS = []; S32_MEMBERS = []; S32_SKILLS = null; S32_SKILLS_ERR = "";'
    + ' S32_SKILLS_LOADED = false; S32_SKILLS_TOKEN = ""; s32SkillsPending = null; s32Seq = 0;'
    + ' S32_WIN = "eng_budget"; toastEl = null;');
  const { el, box } = makeEl();

  const running = sk.fn('doApprove')(el);
  gates[0].resolve({ changed: true, nextStep: null });
  await running;

  assert.equal(box(HINT).textContent, DONE_HINT,
    'hint 应是 renderSignButton 按回读结果重绘的文案（真链路，不是桩模拟）');
  assert.equal(box(HINT).textContent.includes('提交中'), false, 'finally 不得把重绘后的文案盖回「提交中…」或旧文案');
  assert.equal(box(SIGN).hidden, true, '已确认锁定的书不该再显示签署按钮');
  assert.equal(box(ERR).textContent, '', '成功路径不写错误文案');
  assert.equal(loads.length, 0, '真 loadBooks 未被桩替换（loads 只记桩调用，故应为 0）');

  const toastText = String(sk.evalIn('toastEl ? toastEl.textContent : ""'));
  assert.ok(toastText.indexOf('已签署：design') === 0, '真 toast() 应写「已签署：design…」，实际：' + toastText);
});
