/**
 * scripts/verify_screen_22_agents.mjs
 * ------------------------------------------------------------
 * 屏 22（AI 智能体中心）的**隔离实例**验收脚本。
 *
 * 做法：
 *   ① 起一台隔离服务：临时 dataDir + 127.0.0.1:4177（不碰 4174 云端实例、不碰 data/）；
 *   ② 真实浏览器（Edge headless + CDP）跑三种角色：
 *      OWNER 进主内容 → 名册 10 条 / KPI「本周调用」真实 0 + 两项「未建模」/
 *      席位 30+60 / 本组席位 / actions 空态 note；
 *      DESIGN → 无权限分支卡（主内容隐藏，不摆半截名册）；
 *      并断言运行时异常数 = 0（本项目踩过「$ 参数顺序反了 → 按钮点了没反应」的坑）；
 *   ③ HTTP 层补断言：权限矩阵（OWNER/PROJECT_ADMIN/ADMIN 200；DESIGN/CONTRACTOR/SUPPLIER/
 *      SUPERVISOR 一律 403；AI_BUDGET 方案 B 自助口径 200 且只看到自己那一行）、
 *      summary 恰好 4 个键、notModeled 两个词原样、
 *      weekCalls 归零且带 weekStartsAt（byAction 恒含 5 个动作键 + byActionLabels 同源标签）、
 *      排序不漂移、?projectId= 的 currentGroup、
 *      非法 projectId 400、actions 空集 + 口径 note、confirm 自然 404；
 *   ④ 云端 4174 只读核对：groups=30 精确、archives 只验「可读且在合理量级」（只 GET，不写）。
 *      archives 不写死具体数 —— 它是业务活数据，签一份验收单就会 +1（PG-001 签署后 271→272），
 *      写死会随每次业务推进误报。
 *
 * 【口径变更】用户裁定「一次 AI 初估 = 一次调用」后，屏 22 的「本周调用」已接真实
 * 数据源（agentCalls 集合，由 POST /budget/window/{code}/estimate 成功时埋点）。
 * 本脚本跑的是隔离实例、从不调用 estimate，所以 weekCalls.total 如实为 0、
 * actions 为空集 —— 0 是**真实计数**，不是「未建模」，也不是编造的数。
 *
 * 本屏的红线是「诚实」，所以脚本里专门守四条：
 *   H1 两项无源 KPI 的值必须是「未建模」，不得是 0 / — / 任何数字；
 *      「本周调用」必须是真实数字（本脚本场景下 0），不得再是「未建模」；
 *   H2 屏上不得出现可点的「确认建议」按钮（后端没有该端点）；
 *   H3 actions 空集时只显示后端 note，不画空表格行；head 标「暂无记录」而非「未建模」；
 *   H4 后端 weekCalls 字段存在、周界是 UTC 周一，notModeled 里不再有「调用记录」。
 *
 * 用法：node scripts/verify_screen_22_agents.mjs
 * 退出码：0 = 全绿；1 = 有断言失败。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { OpsEngine } from '../shared/engine.js';
import { start } from '../server/index.js';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4177;
const BASE = `http://127.0.0.1:${PORT}`;
const CDP_PORT = 9335;
const PWD = DEMO_PASSWORD;          // 业务账号池统一口令（shared/seed.js）
const ADMIN_PWD = ADMIN_PASSWORD;   // 平台内置管理员口令（v1 users）
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

/* ---------------- 断言框架：按桶计数 ---------------- */
const RESULT = new Map();
function bucket(k) {
  if (!RESULT.has(k)) RESULT.set(k, { pass: 0, fail: 0, fails: [] });
  return RESULT.get(k);
}
function ok(k, cond, label, extra) {
  const b = bucket(k);
  if (cond) { b.pass += 1; return true; }
  b.fail += 1;
  b.fails.push(label + (extra ? ' → ' + extra : ''));
  return false;
}
const eq = (k, a, b2, label) => ok(k, a === b2, label, `实际 ${JSON.stringify(a)} ≠ 期望 ${JSON.stringify(b2)}`);

/* ---------------- HTTP ---------------- */
async function call(method, p, { token, body, query } = {}) {
  let url = BASE + p;
  if (query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    if ([...qs].length) url += (url.includes('?') ? '&' : '?') + qs;
  }
  const headers = { 'Content-Type': 'application/json' };
  if (token) { headers.Authorization = 'Bearer ' + token; headers['X-Session-Token'] = token; }
  if (method !== 'GET') headers['Idempotency-Key'] = 'ver22-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const res = await fetch(url, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  let json = null;
  try { json = await res.json(); } catch { json = null; }
  return { status: res.status, body: json || {}, data: (json && json.data) || null };
}

async function login(username, password) {
  const r = await call('POST', '/api/auth/login', { body: { username, password: password || PWD } });
  if (r.status !== 200 || !r.data || !r.data.token) throw new Error(`登录失败 ${username}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  return r.data.token;
}

/* ---------------- 静态断言（index.html / skeleton.js） ---------------- */
function staticChecks() {
  const html = fs.readFileSync(path.join(ROOT, 'public/v2/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public/v2/skeleton.js'), 'utf8');
  const S = '22';

  const i = html.indexOf('<section class="unit" id="s22"');
  const j = i < 0 ? -1 : html.indexOf('</section>', i);
  const sec = i < 0 || j < 0 ? '' : html.slice(i, j);

  ok(S, sec.length > 0, 'index.html 存在屏 22 的 section');
  ok(S, sec.indexOf('data-stub') < 0, '屏 22 不再留 data-stub 占位按钮');
  ok(S, sec.indexOf('骨架态') < 0, '屏 22 状态栏已离开「骨架态」');
  ok(S, sec.indexOf('sbody scroll') >= 0, '屏 22 用可滚动正文容器');

  const ids = ['s22-branch-perm', 's22-main', 's22-group', 's22-k-total', 's22-k-calls', 's22-k-feedback',
    's22-k-suggest', 's22-nm-note', 's22-byaction', 's22-roster-head', 's22-roster', 's22-seat-groups', 's22-seat-slots',
    's22-seat-note', 's22-current', 's22-cur-budget', 's22-cur-doc', 's22-actions-head', 's22-actions',
    's22-reload', 's22-err'];
  for (const id of ids) {
    ok(S, sec.includes(`id="${id}"`) || sec.includes(`data-ov="${id}"`) || sec.includes(`data-ov-rows="${id}"`),
      `屏 22 有挂点 ${id}`);
  }

  // H2：不得出现「确认建议」按钮（后端无 POST /{id}/confirm）
  ok(S, sec.indexOf('<button') < 0 || !/<button[^>]*>\s*确认建议/.test(sec), '屏上**没有**「确认建议」按钮');
  ok(S, sec.indexOf('不提供「确认建议」按钮') >= 0, '屏上写明「不提供确认建议按钮」及原因');
  ok(S, sec.indexOf('s22-confirm') < 0, '不存在 s22-confirm 挂点');

  // 两项无源 KPI 的初值就是「未建模」；「本周调用」初值是「—」（等真实数据），都不显示 0
  const nmCells = (sec.match(/data-ov="s22-k-(feedback|suggest)">([^<]*)</g) || []);
  eq(S, nmCells.length, 2, '两项无源 KPI 都有挂点');
  ok(S, nmCells.every((c) => /未建模/.test(c)), '两项无源 KPI 初值均为「未建模」', nmCells.join(' | '));
  ok(S, /data-ov="s22-k-calls">—</.test(sec), '「本周调用」初值是「—」（等真实数据，不是编造的 0）');
  ok(S, !/data-ov="s22-k-(feedback|suggest)"[^>]*>\s*0\s*</.test(sec), '两项无源 KPI 初值不是 0');

  const AUTH = (js.match(/const AUTH_SCREENS = \[([^\]]*)\]/) || [])[1] || '';
  ok(S, AUTH.includes("'22'"), '屏 22 已加入 AUTH_SCREENS');
  ok(S, js.includes("no === '22') enterS22(el)"), 'enter() 有屏 22 分支');
  ok(S, js.includes('function enterS22('), '存在 enterS22 实现');
  ok(S, js.includes('function loadS22('), '存在 loadS22 实现');
  ok(S, js.includes('function renderS22('), '存在 renderS22 实现');
  ok(S, js.includes('function renderS22Actions('), '存在 renderS22Actions 实现');
  ok(S, js.includes('function s22RosterRow('), '存在 s22RosterRow 实现');

  const block = js.slice(js.indexOf('屏 22 · AI 智能体中心（GET /api/v2/agents'), js.indexOf('// ---------- 轻提示 ----------'));
  ok(S, block.length > 0, 'skeleton.js 有屏 22 实现块');
  // H1：两项无源指标用「未建模」常量；「本周调用」读真实 weekCalls.total
  ok(S, block.includes("const S22_NOT_MODELED_TEXT = '未建模'"), '「未建模」用常量定义（便于统一措辞）');
  eq(S, (block.match(/S22_NOT_MODELED_TEXT\)/g) || []).length >= 2, true, '两格无源 KPI 都写 S22_NOT_MODELED_TEXT');
  ok(S, block.includes("setOv(el, 's22-k-calls', String(Number(wk.total) || 0))"),
    '「本周调用」取后端 weekCalls.total 的真实计数');
  ok(S, block.includes('S22.weekCalls'), '屏上读取后端 weekCalls 字段');
  ok(S, block.indexOf("setOv(el, 's22-k-calls', '0')") < 0,
    '没有把「本周调用」写死成 0（必须是后端给的数）');
  // notModeled 用后端字段，不自己另写一套措辞
  ok(S, block.includes('S22.notModeled'), '屏上读取后端 notModeled 字段');
  // 席位两个数都要读
  ok(S, block.includes('groupsWithSeat') && block.includes('totalSeatSlots'), '席位概览读 groupsWithSeat + totalSeatSlots');
  // H3：actions 空集只显示 note
  ok(S, block.includes('if (!S22.actions.length)') && block.includes('S22.actionsNote'), 'actions 空集分支显示后端 note');
  ok(S, block.indexOf('s22-actions') >= 0, '动作记录有独立区域');
  // 不重排：不出现对 items 的 sort
  ok(S, !/S22\.items\.sort|list\.sort|items\.sort\(/.test(block), '前端不重排名册（后端已按 role → code 排序）');
  // 不调 confirm
  ok(S, !/api\([^)]*confirm/.test(block), '实现块内不请求 /confirm');
  // 凭据不出屏
  ok(S, block.indexOf('passwordHash') < 0 && block.indexOf('passwordSalt') < 0, '实现块内不触碰口令散列 / 盐');
}

/* ---------------- 极简 CDP 客户端 ---------------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.exceptions = []; this.logs = []; }
  static async attach(wsUrl) {
    const ws = new WebSocket(wsUrl);
    const c = new CDP(ws);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });
    ws.addEventListener('message', (ev) => {
      let msg = null;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id && c.pending.has(msg.id)) {
        const { res, rej } = c.pending.get(msg.id);
        c.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message)); else res(msg.result || {});
        return;
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = (msg.params && msg.params.exceptionDetails) || {};
        c.exceptions.push((d.exception && d.exception.description) || d.text || 'unknown exception');
      } else if (msg.method === 'Log.entryAdded') {
        const e = msg.params.entry || {};
        if (e.level === 'error') c.logs.push(String(e.text || ''));
      }
    });
    return c;
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('evaluate 异常：' + JSON.stringify(r.exceptionDetails).slice(0, 200));
    return r.result ? r.result.value : undefined;
  }
  clear() { this.exceptions = []; this.logs = []; }
}

async function waitFor(cdp, expr, tries = 150) {
  for (let i = 0; i < tries; i += 1) {
    const v = await cdp.eval(expr).catch(() => null);
    if (v) return v;
    await sleep(100);
  }
  return null;
}

const PROBE = `(() => {
  const sec = document.querySelector('.unit[data-screen="22"]');
  const $ = (s) => sec.querySelector(s);
  const txt = (s) => (($(s) || {}).textContent || '').trim();
  const roster = sec.querySelectorAll('[data-ov-rows="s22-roster"] .tl-item');
  return {
    mainVisible: !$('#s22-main').hidden,
    permVisible: !$('#s22-branch-perm').hidden,
    total: txt('[data-ov="s22-k-total"]'),
    calls: txt('[data-ov="s22-k-calls"]'),
    feedback: txt('[data-ov="s22-k-feedback"]'),
    suggest: txt('[data-ov="s22-k-suggest"]'),
    nmNote: txt('[data-ov="s22-nm-note"]'),
    byAction: txt('[data-ov="s22-byaction"]'),
    rosterHead: txt('[data-ov="s22-roster-head"]'),
    rosterCount: roster.length,
    firstRow: roster.length ? roster[0].querySelector('.tn').textContent.trim() : '',
    firstRowSub: roster.length ? Array.from(roster[0].querySelectorAll('.ts')).map((x) => x.textContent.trim()) : [],
    seatGroups: txt('[data-ov="s22-seat-groups"]'),
    seatSlots: txt('[data-ov="s22-seat-slots"]'),
    seatHead: txt('[data-ov="s22-seat-head"]'),
    seatNote: txt('[data-ov="s22-seat-note"]'),
    curVisible: !$('#s22-current').hidden,
    curCode: txt('[data-ov="s22-cur-code"]'),
    curBudget: txt('[data-ov="s22-cur-budget"]'),
    curDoc: txt('[data-ov="s22-cur-doc"]'),
    actionsHead: txt('[data-ov="s22-actions-head"]'),
    actionsText: (($('[data-ov-rows="s22-actions"]') || {}).innerText || '').trim(),
    actionsRows: sec.querySelectorAll('[data-ov-rows="s22-actions"] .tl-item').length,
    tableRows: sec.querySelectorAll('[data-ov-rows="s22-actions"] tr').length,
    buttons: Array.from(sec.querySelectorAll('button')).map((b) => b.textContent.trim()),
    permText: txt('[data-ov="s22-perm-text"]'),
    errVisible: !$('#s22-err').hidden,
    err: txt('#s22-err'),
    text: sec.innerText,
  };
})()`;

async function openScreen(cdp, token) {
  await cdp.eval(`localStorage.setItem('ops_token', ${JSON.stringify(token)})`);
  // 带 nonce 强制整页重载：同 URL 的 Page.navigate 不会触发 hashchange，
  // 换角色时页面不会重新走 enter()，会读到上一个角色的渲染结果。
  await cdp.send('Page.navigate', { url: `${BASE}/v2/index.html?u=22&n=${Date.now()}#/s22` });
}

async function browserFlow(tokens) {
  const U = 'ui';
  const edgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge_s22_'));
  let edge = null;
  let cdp = null;
  try {
    if (!fs.existsSync(EDGE)) {
      ok(U, false, '找不到 Edge 可执行文件，浏览器层无法验证', EDGE);
      return;
    }
    edge = spawn(EDGE, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + edgeDir, 'about:blank',
    ], { stdio: 'ignore' });

    let target = null;
    for (let i = 0; i < 100 && !target; i += 1) {
      await sleep(200);
      try {
        const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
        target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      } catch { /* 还没起来 */ }
    }
    if (!target) { ok(U, false, 'Edge CDP 未就绪'); return; }

    cdp = await CDP.attach(target.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });

    // about:blank 是不透明源，localStorage 不可写：先落到目标源
    await cdp.send('Page.navigate', { url: `${BASE}/v2/index.html` });
    await waitFor(cdp, `document.readyState === 'complete' && location.origin === ${JSON.stringify(BASE)}`, 100);

    // ---------- ① OWNER：主内容 ----------
    await openScreen(cdp, tokens.owner);
    const shown = await waitFor(cdp, `(() => {
      const sec = document.querySelector('.unit[data-screen="22"]');
      if (!sec || sec.hidden) return false;
      const h = sec.querySelector('[data-ov="s22-hint"]');
      return !!h && h.textContent.indexOf('加载中') < 0;
    })()`);
    ok(U, !!shown, '屏 22 渲染完成（hint 文本已落定）');
    if (!shown) return;

    const p0 = await cdp.eval(PROBE);
    ok(U, p0.mainVisible && !p0.permVisible, '业主视角进入主内容（不是无权限分支）');
    eq(U, p0.total, '10', 'KPI 常驻智能体 = 10（唯一有源的指标）');
    // H1：两项无源指标必须是「未建模」；「本周调用」是真实计数（隔离实例没调过 estimate → 0）
    eq(U, p0.calls, '0', 'KPI 本周调用 = 真实计数 0（不是「未建模」）');
    eq(U, p0.feedback, '未建模', 'KPI 自动反馈率 = 未建模');
    eq(U, p0.suggest, '未建模', 'KPI 待确认建议 = 未建模');
    ok(U, /一次 AI 动作记为一次调用/.test(p0.nmNote), 'KPI 下方说明调用口径（五类动作口径）', p0.nmNote);
    // O4：byAction 分项必须真的渲染出来（隔离实例无调用 → 全部 0，但 0 也要显示）
    ok(U, /byAction/.test(p0.byAction || ''), 'KPI 下方渲染 byAction 分项', p0.byAction);
    ok(U, /AI 初估 0 次/.test(p0.byAction || '') && /清单拆分 0 次/.test(p0.byAction || '')
      && /清单撤回 0 次/.test(p0.byAction || '') && /方案迭代 0 次/.test(p0.byAction || '')
      && /预算书出稿 0 次/.test(p0.byAction || ''), 'byAction 五项都用后端中文标签渲染（值为 0 也给）', p0.byAction);
    ok(U, /UTC 周一/.test(p0.nmNote), '说明里点明本周起算口径（UTC 周一）', p0.nmNote);
    ['自动反馈率', '待确认建议'].forEach((w) => {
      ok(U, p0.nmNote.indexOf(w) >= 0, `说明里的「${w}」取自后端 notModeled`);
    });

    // 名册
    eq(U, p0.rosterCount, 10, '名册渲染 10 条');
    ok(U, /AIB-001 · AI 预算员 001/.test(p0.firstRow), '首行是 AIB-001（AI 预算员在前，后端排序未被前端改动）', p0.firstRow);
    ok(U, p0.firstRowSub.length >= 2, '每条名册有「角色 · 席位 · 服务组数」与「服务组编号」两行', JSON.stringify(p0.firstRowSub));
    ok(U, /材料预算席位/.test(p0.firstRowSub.join(' ')), 'seatType 显示为中文「材料预算席位」', p0.firstRowSub.join(' | '));
    ok(U, /服务 6 个组/.test(p0.firstRowSub.join(' ')), '显示服务组数', p0.firstRowSub.join(' | '));
    ok(U, /本周调用 0 次/.test(p0.firstRowSub.join(' ')), '名册每条显示本周调用次数（真实计数）', p0.firstRowSub.join(' | '));
    ok(U, /PG-001/.test(p0.firstRowSub.join(' ')), '显示服务了哪些组（groupCodes）', p0.firstRowSub.join(' | '));
    ok(U, /10 条/.test(p0.rosterHead) && /AI 预算员/.test(p0.rosterHead) && /AI 资料员/.test(p0.rosterHead),
      '名册卡头显示 10 条与两类角色', p0.rosterHead);
    ok(U, (p0.text.match(/已启用/g) || []).length >= 10, '10 条状态都取后端 statusLabel「已启用」');

    // 席位概览：两个数都在，且并列解释
    eq(U, p0.seatGroups, '30', '席位概览：有 AI 在任的组 = 30');
    eq(U, p0.seatSlots, '60', '席位概览：编制席位槽 = 60');
    ok(U, /30 组有席位 \/ 60 席位槽/.test(p0.seatHead), '席位两个数成对出现在卡头', p0.seatHead);
    ok(U, /60 个席位槽/.test(p0.seatNote) && /不是智能体数/.test(p0.seatNote),
      '解释 60 是席位槽、不是智能体数', p0.seatNote);
    ok(U, /常驻智能体只有 10 个/.test(p0.seatNote), '解释里点明常驻智能体 10 个', p0.seatNote);
    ok(U, /合计 60 个/.test(p0.seatNote), '在任席位合计 60（与席位槽相等，自洽核对）', p0.seatNote);

    // 本组席位
    ok(U, p0.curVisible, '本组席位卡可见（业主有项目组上下文）');
    eq(U, p0.curCode, 'PG-001', '本组席位卡显示当前项目组 PG-001');
    ok(U, /AIB-001 .*AI 预算员 001/.test(p0.curBudget), '材料预算席位显示本组在任 AI', p0.curBudget);
    ok(U, /AID-001 .*AI 资料员 001/.test(p0.curDoc), '资料席位显示本组在任 AI', p0.curDoc);

    // H3：空态只显示后端口径 note，不画表格；功能已建模，不能标「未建模」
    eq(U, p0.actionsHead, '暂无记录', '动作记录区标「暂无记录」（不是「未建模」）');
    ok(U, /一次 AI 动作记为一次调用/.test(p0.actionsText) && /当前无记录/.test(p0.actionsText),
      '动作记录显示后端 note 原文（五类动作口径）', p0.actionsText);
    ok(U, p0.actionsText.indexOf('尚未建模') < 0, 'note 不再声称功能未建模', p0.actionsText);
    eq(U, p0.actionsRows, 0, '动作记录不画行');
    eq(U, p0.tableRows, 0, '动作记录不画表格');

    // H2：按钮里没有「确认建议」
    ok(U, !p0.buttons.some((t) => /确认建议/.test(t)), '界面上没有「确认建议」按钮', p0.buttons.join(' | '));
    ok(U, p0.buttons.some((t) => /刷新数据/.test(t)), '保留「刷新数据」按钮', p0.buttons.join(' | '));
    ok(U, !/passwordHash|passwordSalt/.test(p0.text), '屏上不出现凭据字段名');
    ok(U, p0.errVisible === false, '正常态不显示错误行');
    ok(U, cdp.exceptions.length === 0, '业主视角运行时异常数 0', cdp.exceptions.join(' | '));

    // ---------- ② DESIGN：403 无权限卡 ----------
    cdp.clear();
    await openScreen(cdp, tokens.design);
    const permShown = await waitFor(cdp, `(() => {
      const sec = document.querySelector('.unit[data-screen="22"]');
      if (!sec || sec.hidden) return false;
      const p = sec.querySelector('#s22-branch-perm');
      return !!p && !p.hidden;
    })()`);
    ok(U, !!permShown, '设计角色进入无权限分支卡');
    const p1 = await cdp.eval(PROBE);
    ok(U, p1.permVisible && !p1.mainVisible, '无权限时主内容整块隐藏（不摆半截名册）');
    ok(U, /HTTP 403/.test(p1.permText) && /PERMISSION_DENIED/.test(p1.permText),
      '无权限卡透传后端 message + 403 错误码', p1.permText);
    ok(U, /仅业主 \/ 项目管理员 \/ 平台管理员/.test(p1.permText), '无权限卡写明可见角色范围', p1.permText);
    eq(U, p1.rosterCount, 0, '无权限时名册一条都不渲染');
    eq(U, p1.seatSlots, '—', '无权限时不显示席位数字（占位是「—」而不是 0）');
    ok(U, cdp.exceptions.length === 0, '设计视角运行时异常数 0', cdp.exceptions.join(' | '));

    // ---------- ③ PROJECT_ADMIN / ADMIN：同样可进（屏 22 的三个可见角色） ----------
    for (const [who, tok] of [['项目管理员', tokens.pma], ['平台管理员', tokens.admin]]) {
      cdp.clear();
      await openScreen(cdp, tok);
      const rosterShown = await waitFor(cdp, `(() => {
        const sec = document.querySelector('.unit[data-screen="22"]');
        if (!sec || sec.hidden) return false;
        const b = sec.querySelector('[data-ov-rows="s22-roster"]');
        return !!b && b.querySelectorAll('.tl-item').length === 10;
      })()`);
      ok(U, !!rosterShown, `${who} 进入后名册渲染 10 条`);
      if (!rosterShown) continue;
      const p2 = await cdp.eval(PROBE);
      ok(U, p2.mainVisible && !p2.permVisible, `${who} 进入主内容（不是无权限分支）`);
      eq(U, p2.total, '10', `${who} 的 KPI 常驻智能体 = 10`);
      eq(U, p2.calls, '0', `${who} 的「本周调用」= 真实计数 0`);
      eq(U, p2.seatGroups, '30', `${who} 的席位概览：有席位组 = 30`);
      eq(U, p2.seatSlots, '60', `${who} 的席位概览：席位槽 = 60`);
      eq(U, p2.actionsHead, '暂无记录', `${who} 的动作记录标「暂无记录」`);
      ok(U, p2.curVisible || /无可见项目组/.test(p2.text), `${who} 的本组席位卡可用或有明确说明`);
      const opts = await cdp.eval(`document.querySelectorAll('.unit[data-screen="22"] #s22-group option').length`);
      ok(U, opts > 0, `${who} 的项目组下拉有选项（本组席位可选）`, 'options=' + opts);
      ok(U, cdp.exceptions.length === 0, `${who} 视角运行时异常数 0`, cdp.exceptions.join(' | '));
    }
  } finally {
    if (cdp) { try { cdp.ws.close(); } catch { /* ignore */ } }
    if (edge) { try { edge.kill(); } catch { /* ignore */ } }
    try { fs.rmSync(edgeDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/* ---------------- HTTP 断言 ---------------- */
async function httpChecks(tokens) {
  const S = '22';

  const r = await call('GET', '/api/v2/agents', { token: tokens.owner });
  eq(S, r.status, 200, 'OWNER 读名册 → 200');
  const d = r.data || {};
  eq(S, (d.items || []).length, 10, '名册 10 条');
  eq(S, JSON.stringify(d.summary), JSON.stringify({ total: 10, byRole: { AI_BUDGET: 5, AI_DOC: 5 }, groupsWithSeat: 30, totalSeatSlots: 60 }),
    'summary 四键口径（total / byRole / groupsWithSeat / totalSeatSlots）');
  eq(S, JSON.stringify(d.notModeled), JSON.stringify(['自动反馈率', '待确认建议']),
    'notModeled 两个词原样下发（「调用记录」已建模，不再列入）');
  ok(S, d.weekCalls && d.weekCalls.total === 0, 'weekCalls 存在且隔离实例下如实为 0');
  ok(S, /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/.test(d.weekCalls.weekStartsAt),
    'weekCalls.weekStartsAt 是 UTC 周一 00:00', d.weekCalls.weekStartsAt);
  ok(S, JSON.stringify(d.weekCalls.byAgent) === '{}' && d.weekCalls.unattributed === 0,
    '无调用时不摊到任何 agent、也没有无主记录');
  ok(S, (d.items || []).every((x) => x.weekCalls === 0), '名册逐条 weekCalls 归零');
  // O4：byAction 分项与标签必须同源成对下发（屏 22 直接遍历 byAction 取 byActionLabels 的中文）
  eq(S, Object.keys(d.weekCalls.byAction || {}).sort().join(','),
    'BUDGET_BOOK_CREATE,BUDGET_BOOK_SPLIT,BUDGET_BOOK_UNSPLIT,BUDGET_ESTIMATE,BUDGET_ITERATION',
    'byAction 恒含全部 5 个动作键（值为 0 也给）');
  eq(S, JSON.stringify(d.weekCalls.byActionLabels), JSON.stringify({
    BUDGET_ESTIMATE: 'AI 初估', BUDGET_ITERATION: '方案迭代',
    BUDGET_BOOK_CREATE: '预算书出稿', BUDGET_BOOK_SPLIT: '清单拆分',
    BUDGET_BOOK_UNSPLIT: '清单撤回',
  }), 'byActionLabels 与 AGENT_CALL_ACTIONS 同源同值');
  eq(S, Object.keys(d.summary).sort().join(','), 'byRole,groupsWithSeat,total,totalSeatSlots',
    'summary 键集合恰好四个（多一个「本周调用」就该红）');
  eq(S, 'currentGroup' in d, false, '不带 projectId 时不回 currentGroup');

  const first = (d.items || [])[0] || {};
  eq(S, first.role, 'AI_BUDGET', '排序：AI_BUDGET 在首位');
  eq(S, first.seatType, 'aiBudgetIds', 'AI_BUDGET 对应 aiBudgetIds 席位');
  eq(S, first.roleLabel, 'AI 预算员', 'roleLabel 由后端给');
  eq(S, first.statusLabel, '已启用', 'statusLabel 由后端给');
  eq(S, (d.items || []).filter((x) => x.seatType === 'aiDocIds').length, 5, 'AI_DOC 单占 aiDocIds 席位（5 条）');
  ok(S, (d.items || []).every((x) => x.groupCount === (x.groupCodes || []).length), '每条 groupCount 与 groupCodes 长度一致');
  const filled = (d.items || []).reduce((a, x) => a + x.groupCount, 0);
  eq(S, filled, 60, '各 AI 服务组数合计 = 60（= 席位槽，无漏推无重复计）');
  const sortedCodes = (d.items || []).filter((x) => x.role === 'AI_BUDGET').map((x) => x.code);
  eq(S, JSON.stringify(sortedCodes), JSON.stringify([...sortedCodes].sort()), '同角色内 code 升序');
  ok(S, !JSON.stringify(d).includes('passwordHash') && !JSON.stringify(d).includes('passwordSalt'),
    '凭据（passwordHash / passwordSalt）不出网关');

  // ?projectId=
  const r2 = await call('GET', '/api/v2/agents', { token: tokens.owner, query: { projectId: 'PG-001' } });
  eq(S, r2.status, 200, '带 projectId 读名册 → 200');
  const cur = (r2.data || {}).currentGroup || {};
  eq(S, cur.groupCode, 'PG-001', 'currentGroup.groupCode = PG-001');
  eq(S, (cur.aiBudgetIds || []).length, 1, '本组材料预算席位 1 个 AI');
  eq(S, (cur.aiDocIds || []).length, 1, '本组资料席位 1 个 AI');
  const allIds = new Set((r2.data.items || []).map((x) => x.id));
  ok(S, (cur.aiBudgetIds || []).every((id) => allIds.has(id)), '本组席位 id 都能在名册里查到（前端据此显示名称）');
  ok(S, (cur.aiDocIds || []).every((id) => allIds.has(id)), '资料席位 id 也能在名册里查到');

  const bad = await call('GET', '/api/v2/agents', { token: tokens.owner, query: { projectId: 'PG-999' } });
  eq(S, bad.status, 400, '非法 projectId → 400');
  eq(S, bad.body.errCode, 'SCOPE_REQUIRED', '非法 projectId 错误码 SCOPE_REQUIRED');

  // 动作记录：空集 + note
  const act = await call('GET', '/api/v2/agents/actions', { token: tokens.owner });
  eq(S, act.status, 200, 'OWNER 读动作记录 → 200');
  eq(S, JSON.stringify(act.data.items), '[]', '动作记录 items 为空数组（不造假行）');
  eq(S, act.data.note, '一次 AI 动作记为一次调用：一次 AI 初估、一轮方案迭代、一版出稿、一次清单拆分、一次清单撤回各记一次；记录含执行智能体、触发人、项目组与结果，按时间倒序。当前无记录。',
    '动作记录 note 原文（五类动作口径，不再说未建模）');
  eq(S, act.data.total, 0, '动作记录 total = 0（真实计数）');
  eq(S, Object.keys(act.data).sort().join(','), 'items,note,total', '动作记录响应 items + note + total');

  // confirm 不实现
  const cf = await call('POST', '/api/v2/agents/gacct-aib-001/confirm', { token: tokens.owner, body: {} });
  eq(S, cf.status, 404, 'POST /{id}/confirm → 404（后端不实现，故前端不放按钮）');

  // 权限矩阵
  for (const [who, tok] of [['PROJECT_ADMIN', tokens.pma], ['ADMIN', tokens.admin]]) {
    const a = await call('GET', '/api/v2/agents', { token: tok });
    eq(S, a.status, 200, `${who} 读名册 → 200`);
    const b = await call('GET', '/api/v2/agents/actions', { token: tok });
    eq(S, b.status, 200, `${who} 读动作记录 → 200`);
  }
  for (const [who, tok] of [['DESIGN', tokens.design], ['CONTRACTOR', tokens.contractor],
    ['SUPPLIER', tokens.supplier], ['SUPERVISOR', tokens.supervisor]]) {
    const a = await call('GET', '/api/v2/agents', { token: tok });
    eq(S, a.status, 403, `${who} 读名册 → 403（走无权限分支卡）`);
    eq(S, a.body.errCode, 'PERMISSION_DENIED', `${who} 的拒绝码 PERMISSION_DENIED`);
    const b = await call('GET', '/api/v2/agents/actions', { token: tok });
    eq(S, b.status, 403, `${who} 读动作记录 → 403`);
  }
  // 方案 B（2026-12-15）：AI 角色可读，但服务端强制收窄为「只看自己那一行」
  {
    const a = await call('GET', '/api/v2/agents', { token: tokens.aiBudget });
    eq(S, a.status, 200, 'AI_BUDGET 读名册 → 200（方案 B 自助口径）');
    eq(S, (a.data.items || []).length, 1, 'AI_BUDGET 名册只返回自己那一行');
    eq(S, String((a.data.items || [])[0].id), 'gacct-aib-001', 'AI_BUDGET 只看到 gacct-aib-001');
    const b = await call('GET', '/api/v2/agents/actions', { token: tokens.aiBudget });
    eq(S, b.status, 200, 'AI_BUDGET 读动作记录 → 200（方案 B 自助口径）');
  }
  const anon = await call('GET', '/api/v2/agents');
  eq(S, anon.status, 401, '未登录读名册 → 401');
}

/* ---------------- 云端 4174 只读核对 ---------------- */
async function cloudCheck() {
  const S = 'cloud';
  let res;
  try {
    res = await fetch('http://127.0.0.1:4174/api/health');
  } catch (e) {
    ok(S, false, '云端 4174 未响应（只读核对未执行）', e.message);
    return null;
  }
  const j = await res.json().catch(() => null);
  const d = (j && j.data) || {};
  eq(S, res.status, 200, '4174 /api/health 200');
  eq(S, d.groups, 30, '云端 groups = 30');
  // archives 不写死具体数：它是业务活数据，演示库里签一份验收单就会 +1（今天 PG-001 签署后
  // 由 271 → 272）。写死会随每次业务推进误报，而这条断言的真实意图只是
  // 「云端实例可读、且档案规模在合理量级，没有被误清空或灌爆」。
  ok(S, Number.isFinite(d.archives) && d.archives >= 271 && d.archives < 1000,
    `云端 archives 可读且在合理量级（≥271），实际 ${d.archives}`, d.archives);
  return d;
}

/* ---------------- 主流程 ---------------- */
(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify_s22_'));
  let server = null;
  let code = 0;
  try {
    staticChecks();

    const engine = new OpsEngine({ dataDir });
    const started = await start({ port: PORT, host: '127.0.0.1', engine });
    server = started.server;
    console.log(`\n[隔离实例] ${started.url} · dataDir=${dataDir}\n`);

    const tokens = {
      owner: await login('own001'),
      pma: await login('pma001'),
      admin: await login('admin', ADMIN_PWD),
      design: await login('des001'),
      contractor: await login('con001'),
      supplier: await login('mat001'),
      supervisor: await login('sup001'),
      aiBudget: await login('aib001'),
    };

    await httpChecks(tokens);
    await browserFlow(tokens);

    const cloud = await cloudCheck();

    console.log('桶    通过  失败   断言数');
    console.log('---- ------ ------ --------');
    let tp = 0; let tf = 0;
    for (const k of ['22', 'ui', 'cloud']) {
      const b = bucket(k);
      tp += b.pass; tf += b.fail;
      console.log(String(k).padEnd(4) + ' ' + String(b.pass).padStart(6) + ' ' + String(b.fail).padStart(6)
        + ' ' + String(b.pass + b.fail).padStart(8));
    }
    console.log('---- ------ ------ --------');
    console.log('合计 ' + String(tp).padStart(6) + ' ' + String(tf).padStart(6) + ' ' + String(tp + tf).padStart(8));
    if (cloud) console.log(`\n[云端只读] groups=${cloud.groups} archives=${cloud.archives}（未写入）`);

    for (const k of ['22', 'ui', 'cloud']) {
      const b = bucket(k);
      if (!b.fail) continue;
      console.log(`\n✗ 桶 ${k} 失败 ${b.fail} 条：`);
      for (const f of b.fails) console.log('  · ' + f);
    }
    code = tf === 0 ? 0 : 1;
    console.log(code === 0 ? '\n全部断言通过。' : '\n存在失败断言。');
  } catch (e) {
    console.error('脚本异常：', e);
    code = 1;
  } finally {
    if (server) await new Promise((r) => server.close(r));
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  process.exit(code);
})();
