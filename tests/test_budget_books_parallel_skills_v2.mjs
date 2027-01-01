/**
 * 屏 32（预算书）loadBooks「三并发 + 技能表缓存」测试
 *
 * 被测改动（public/v2/skeleton.js）：
 *   ① loadBooks 由「四段串行」改为 `getCtx()` 后 `Promise.all([windows, members, loadSkillsIfNeeded()])`
 *      → 再发 books（books 依赖 windows 推出的默认 windowType）；
 *   ② 新增 loadSkillsIfNeeded / fetchSkillsOnce：
 *      · 同一令牌：成功或 403 后 S32_SKILLS_LOADED=true，再进屏 / 换窗口 tab 不重拉；
 *      · 网络 / 5xx 失败不置 LOADED，保留重试；
 *      · 令牌变化（getToken() 变）→ 缓存作废；
 *      · 在途请求去重（s32SkillsPending）。
 *
 * 覆盖：
 *   T1 三并发：windows / members / ai-skills 在「谁都没返回」时就已同时发出（串行实现下只能看到 windows）
 *   T2 技能表不重拉：连续两次 loadBooks → GET /api/v2/ai/skills 只 1 次
 *   T3 403 语义：S32_SKILLS=null + 「无权查看…」+ 不阻断其它数据 + 之后不再重试
 *   T4 网络失败可重试：首次失败不置 LOADED，第二次 loadBooks 再请求并成功
 *   T5 换令牌缓存作废：getToken() 变化后重新请求 skills
 *   T6 在途去重：并发两次 loadBooks 只发一次 skills 请求
 *
 * 写法与 tests/test_budget_skills_card_v2.mjs 一致：vm 沙箱加载 skeleton.js（helpers/skeleton_sandbox.mjs），
 * 把 api / getToken / getCtx 换成桩，不碰网络、不起服务。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSkeleton } from './helpers/skeleton_sandbox.mjs';

const WINDOWS_URL = '/api/v2/budget/windows';
const BOOKS_URL = '/api/v2/budget/books';
const SKILLS_URL = '/api/v2/ai/skills';
const MEMBERS_URL = '/api/groups/G1/members';

const SKILL_ITEM = { id: 'cost-auditor', name: '造价稽核官 CostAuditor（免费版）', priorityLabel: '高' };
const WIN_ITEM = { windowType: 'eng_budget', windowLabel: '工程预算', exists: true };

/** 让沙箱把当前这一批微任务跑完（api 桩都是本进程 Promise，一个 setImmediate 足够，跑两次更稳） */
async function flush() {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
}

/** 最小 DOM 桩：任意选择器都给一个可读回的盒子（与 test_budget_skills_card_v2 的 makeBoxEl 同思路） */
function makeEl() {
  const boxes = new Map();
  const box = (sel) => {
    if (!boxes.has(sel)) boxes.set(sel, { innerHTML: '', textContent: '', hidden: false });
    return boxes.get(sel);
  };
  return {
    el: { querySelector: box, querySelectorAll: () => [] },
    html: (sel) => (boxes.get(sel) || { innerHTML: '' }).innerHTML,
    text: (sel) => (boxes.get(sel) || { textContent: '' }).textContent,
  };
}

/** 每个用例前把屏 32 的模块级状态归零，用例之间互不污染（沙箱进程内只加载一次） */
const RESET = [
  'S32_WINS = [];', 'S32_BOOKS = [];', 'S32_MEMBERS = [];', 'S32_CTX = null;',
  'S32_WIN = "eng_budget";',
  'S32_SKILLS = null;', 'S32_SKILLS_ERR = "";',
  'S32_SKILLS_LOADED = false;', 'S32_SKILLS_TOKEN = "";',
  's32SkillsPending = null;', 's32Seq = 0;', 's32Bound = false;',
].join(' ');

/** 装环境：api / getToken / getCtx 全部换成桩（其余 skeleton 逻辑照原样跑） */
function setup({ api, token }) {
  const sk = loadSkeleton();
  sk.ctx.api = api;
  sk.ctx.getToken = token || (() => 'tk-1');
  sk.ctx.getCtx = async () => ({ code: 'G1', name: '示例项目组', role: 'OWNER', groupIds: ['G1'] });
  sk.evalIn(RESET);
  return sk;
}

/** 「拦住不返回」的 api 桩：把每次请求连同 resolve/reject 记下来，由用例决定何时、按什么顺序放行 */
function deferredApi() {
  const calls = [];
  const gates = [];
  function api(url, opts) {
    calls.push(url);
    return new Promise((resolve, reject) => gates.push({ url, opts, resolve, reject }));
  }
  return {
    api,
    calls,
    gates,
    gateOf: (url) => gates.find((g) => g.url === url),
  };
}

/** 立刻返回的 api 桩 + 调用计数 */
function countingApi(responder) {
  const counts = new Map();
  const api = async (url, opts) => {
    counts.set(url, (counts.get(url) || 0) + 1);
    return responder(url, opts);
  };
  return { api, count: (u) => counts.get(u) || 0 };
}

/** 屏 32 正常数据的响应（skills 由调用方覆盖） */
function normalResponder(skillsResp) {
  return (url) => {
    if (url === WINDOWS_URL) return { items: [WIN_ITEM] };
    if (url === BOOKS_URL) return { items: [] };
    if (url === SKILLS_URL) return skillsResp();
    return { items: [] };
  };
}

/* ---------- T1 三并发 ---------- */
test('T1 · loadBooks：windows / members / ai-skills 三请求同时发起（并行，非串行）', async () => {
  const { api, calls, gates, gateOf } = deferredApi();
  const sk = setup({ api });
  const { el } = makeEl();

  const running = sk.fn('loadBooks')(el);
  await flush();

  // 关键断言：此刻三个请求的「响应谁都没回来」，但请求已经全发出去了。
  // 若是原来的四段串行写法，此时 calls 里只会有一条 windows（或 windows + members），
  // 因为后一个必须等前一个 await 返回。三并发才有这种「都没回来却都已发出」的形态。
  assert.deepEqual(calls, [WINDOWS_URL, MEMBERS_URL, SKILLS_URL],
    'getCtx 之后应一次性发出 windows / members / ai-skills 三个请求');

  // 放行三者 → books 才发（books 的 windowType 依赖 windows 推出的默认窗口）
  gateOf(WINDOWS_URL).resolve({ items: [WIN_ITEM] });
  gateOf(MEMBERS_URL).resolve({ items: [{ userId: 'u1', role: 'OWNER' }] });
  gateOf(SKILLS_URL).resolve({ items: [SKILL_ITEM] });
  await flush();

  const booksGate = gateOf(BOOKS_URL);
  assert.ok(booksGate, 'books 应在窗口表返回后才发');
  assert.equal(booksGate.opts && booksGate.opts.query && booksGate.opts.query.windowType, 'eng_budget',
    'books 应带 windows 推出的默认窗口 eng_budget');
  booksGate.resolve({ items: [] });
  await running;

  assert.equal(sk.evalIn('S32_WINS.length'), 1, '窗口表落库');
  assert.equal(sk.evalIn('S32_MEMBERS.length'), 1, '成员表落库');
  assert.equal(sk.evalIn('S32_SKILLS.length'), 1, '技能表落库');
  assert.equal(sk.evalIn('S32_SKILLS_LOADED'), true, '成功 → LOADED=true');
});

/* ---------- T2 技能表不重拉 ---------- */
test('T2 · 连续两次 loadBooks：/api/v2/ai/skills 只被调用 1 次', async () => {
  const { api, count } = countingApi(normalResponder(() => ({ items: [SKILL_ITEM] })));
  const sk = setup({ api });
  const { el } = makeEl();

  await sk.fn('loadBooks')(el);
  await sk.fn('loadBooks')(el);

  assert.equal(count(SKILLS_URL), 1, '同一令牌下技能清单只拉一次（命中缓存）');
  assert.equal(count(WINDOWS_URL), 2, '两次 loadBooks 都应各拉一次窗口表');
  assert.equal(count(BOOKS_URL), 2, '两次 loadBooks 都应各拉一次预算书');
  assert.equal(sk.evalIn('S32_SKILLS.length'), 1, '缓存命中后数据仍在');
});

/* ---------- T3 403 语义 ---------- */
test('T3 · 技能接口 403：降级为「无权查看」且不阻断其它数据，之后不再重试', async () => {
  const { api, count } = countingApi(normalResponder(() => {
    const e = new Error('forbidden');
    e.status = 403;
    throw e;
  }));
  const sk = setup({ api });
  const { el, html, text } = makeEl();

  await sk.fn('loadBooks')(el);

  assert.equal(sk.evalIn('S32_SKILLS'), null, '403 → S32_SKILLS 为 null');
  const err = String(sk.evalIn('S32_SKILLS_ERR'));
  assert.ok(err.includes('无权查看'), '应给出无权限文案，实际：' + err);
  assert.ok(!err.includes('加载失败'), '403 是权限态，不应写成「加载失败」');
  assert.equal(sk.evalIn('S32_SKILLS_LOADED'), true, '403 结论确定 → LOADED=true（不再重试）');

  // 不阻断其它数据渲染：窗口 tab 照常渲染，主错误区干净
  assert.ok(html('[data-ov-rows="win-tabs"]').includes('工程预算'), '窗口 tab 应正常渲染');
  assert.ok(html('[data-ov-rows="skills"]').includes('无权查看'), '技能行应显示无权查看');
  assert.equal(text('#s32-err'), '', '技能 403 不得把本屏主错误区写红');
  assert.equal(sk.evalIn('S32_BOOKS.length'), 0, '预算书流程已走完（空数据）');

  // 再次进屏：403 已缓存，不再重复请求
  await sk.fn('loadBooks')(el);
  assert.equal(count(SKILLS_URL), 1, '403 结果已缓存 → 不再重试');
  assert.equal(count(BOOKS_URL), 2, '第二次进屏其它请求照常');
});

/* ---------- T4 网络失败可重试 ---------- */
test('T4 · 技能接口网络失败：不置 LOADED，下一次 loadBooks 会再请求并恢复', async () => {
  let failNet = true;
  const { api, count } = countingApi(normalResponder(() => {
    if (failNet) throw new Error('网络异常');   // 无 status → 视作网络 / 5xx
    return { items: [SKILL_ITEM] };
  }));
  const sk = setup({ api });
  const { el } = makeEl();

  await sk.fn('loadBooks')(el);
  assert.equal(sk.evalIn('S32_SKILLS_LOADED'), false, '网络失败不得置 LOADED（保留重试机会）');
  assert.equal(sk.evalIn('S32_SKILLS'), null, '失败时 S32_SKILLS 归 null');
  assert.ok(String(sk.evalIn('S32_SKILLS_ERR')).includes('加载失败'), '应记为加载失败');
  assert.equal(count(SKILLS_URL), 1);

  failNet = false;
  await sk.fn('loadBooks')(el);
  assert.equal(count(SKILLS_URL), 2, '第二次 loadBooks 应重试技能接口');
  assert.equal(sk.evalIn('S32_SKILLS_LOADED'), true, '重试成功 → LOADED=true');
  assert.equal(sk.evalIn('S32_SKILLS.length'), 1, '技能数据恢复');
  assert.equal(sk.evalIn('S32_SKILLS_ERR'), '', '成功后清空错误');
});

/* ---------- T5 换令牌缓存作废 ---------- */
test('T5 · 换令牌（getToken 变化）→ 技能缓存作废，重新请求', async () => {
  let tk = 'tk-1';
  const { api, count } = countingApi(normalResponder(() => ({ items: [SKILL_ITEM] })));
  const sk = setup({ api, token: () => tk });
  const { el } = makeEl();

  await sk.fn('loadBooks')(el);
  assert.equal(count(SKILLS_URL), 1, '首次进屏拉一次');
  assert.equal(sk.evalIn('S32_SKILLS_TOKEN'), 'tk-1', '缓存归属当前令牌');

  tk = 'tk-2';
  await sk.fn('loadBooks')(el);
  assert.equal(count(SKILLS_URL), 2, '令牌变化后缓存作废，需重新请求');
  assert.equal(sk.evalIn('S32_SKILLS_TOKEN'), 'tk-2', '缓存改归属新令牌');

  // 同一新令牌内再进屏仍不重拉
  await sk.fn('loadBooks')(el);
  assert.equal(count(SKILLS_URL), 2, '新令牌内二次进屏仍命中缓存');
});

/* ---------- T6 在途去重 ---------- */
test('T6 · 在途去重：并发两次 loadBooks 只发一次技能请求', async () => {
  const { api, count } = countingApi(normalResponder(() => ({ items: [SKILL_ITEM] })));
  const sk = setup({ api });
  const { el } = makeEl();

  await Promise.all([sk.fn('loadBooks')(el), sk.fn('loadBooks')(el)]);

  assert.equal(count(SKILLS_URL), 1, '并发进屏共用同一个在途请求（s32SkillsPending 去重）');
  assert.equal(sk.evalIn('S32_SKILLS.length'), 1, '技能数据仍落库');
  assert.equal(sk.evalIn('s32SkillsPending'), null, '在途槽位用后必须清空');
});
