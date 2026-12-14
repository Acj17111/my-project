/**
 * scripts/verify_screen_20_warranty_acceptance.mjs
 * ------------------------------------------------------------
 * 屏 20（竣工验收 · 质保起算）的**隔离实例**验收脚本。
 *
 * 做法：
 *   ① 起一台隔离服务：临时 dataDir + 127.0.0.1:4176（不碰 4174 云端实例、不碰 data/）；
 *   ② 真实浏览器（Edge headless + CDP）跑一遍主链路：
 *      未签 → 填写意见 → 签署 → 组变「已竣工」→ 质保 7 条 → 再签 409（两个 409 文案分开）；
 *      断言运行时异常数 = 0（本项目踩过「$ 参数顺序反了 → 按钮点了没反应」的坑）；
 *   ③ HTTP 层补断言：非 ACTIVE 组 409 / 设计角色 403 / 档案读 403 的坑 /
 *      warranty 的三种 daysLeft 归类（造 30 天 / 100 天 / 已过期三条）+ 90 天边界；
 *   ④ 云端 4174 只读核对：groups=30 精确、archives 只验「可读且在合理量级」（只 GET，不写）。
 *      archives 不写死具体数 —— 签一份验收单或合同就会 +1（271→272→274），写死会随业务推进误报。
 *
 * 用法：node scripts/verify_screen_20_warranty_acceptance.mjs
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
const PORT = 4176;
const BASE = `http://127.0.0.1:${PORT}`;
const CDP_PORT = 9334;
const PWD = DEMO_PASSWORD;   // 业务账号池统一口令（shared/seed.js）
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
  if (method !== 'GET') headers['Idempotency-Key'] = 'ver20-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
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

/* ---------------- 日期（与后端同一口径：UTC 日粒度） ---------------- */
const DAY = 86400000;
function todayStr() {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString().slice(0, 10);
}
function plusDays(base, n) {
  return new Date(Date.parse(base + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
}

/* ---------------- 静态断言（index.html / skeleton.js） ---------------- */
function staticChecks() {
  const html = fs.readFileSync(path.join(ROOT, 'public/v2/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public/v2/skeleton.js'), 'utf8');
  const S = '20';

  const i = html.indexOf('<section class="unit" id="s20"');
  const j = i < 0 ? -1 : html.indexOf('</section>', i);
  const sec = i < 0 || j < 0 ? '' : html.slice(i, j);

  ok(S, sec.length > 0, 'index.html 存在屏 20 的 section');
  ok(S, sec.indexOf('data-stub') < 0, '屏 20 不再留 data-stub 占位按钮');
  ok(S, sec.indexOf('骨架态') < 0, '屏 20 状态栏已离开「骨架态」');
  ok(S, sec.indexOf('sbody scroll') >= 0, '屏 20 用可滚动正文容器');

  const ids = ['s20-branch-perm', 's20-main', 's20-group', 's20-g-state', 's20-completed', 's20-role',
    's20-k-total', 's20-k-active', 's20-k-expiring', 's20-k-expired',
    's20-note', 's20-file', 's20-sign', 's20-result', 's20-items', 's20-reload', 's20-err'];
  for (const id of ids) {
    ok(S, sec.includes(`id="${id}"`) || sec.includes(`data-ov="${id}"`) || sec.includes(`data-ov-rows="${id}"`),
      `屏 20 有挂点 ${id}`);
  }

  const AUTH = (js.match(/const AUTH_SCREENS = \[([^\]]*)\]/) || [])[1] || '';
  ok(S, AUTH.includes("'20'"), '屏 20 已加入 AUTH_SCREENS');
  ok(S, js.includes("no === '20') enterS20(el)"), 'enter() 有屏 20 分支');
  ok(S, js.includes('function enterS20('), '存在 enterS20 实现');
  ok(S, js.includes('function loadS20('), '存在 loadS20 实现');
  ok(S, js.includes('function signS20('), '存在 signS20 实现');
  ok(S, js.includes('function renderS20('), '存在 renderS20 实现');

  // 坑：acceptance 档案仅 ADMIN 可读，屏 20 一旦去调档案列表就会稳定 403
  const s20Block = js.slice(js.indexOf('屏 20 · 竣工验收 · 质保起算'), js.indexOf('// ---------- 轻提示 ----------'));
  ok(S, s20Block.length > 0, 'skeleton.js 有屏 20 实现块');
  ok(S, s20Block.indexOf("api('/api/archives") < 0 && s20Block.indexOf('api("/api/archives') < 0,
    '屏 20 实现块**不调用** /api/archives（acceptance 仅 ADMIN 可读）');
  ok(S, html.slice(i, j).indexOf('/api/archives') < 0, '屏 20 的 data-api 不再声明 archives 接口');

  ok(S, s20Block.includes('ACCEPTANCE_ALREADY_SIGNED'), '两个 409 里的「已签署」有独立文案分支');
  ok(S, s20Block.includes('NOT_IN_CONSTRUCTION'), '两个 409 里的「非施工中」有独立文案分支');
  ok(S, s20Block.includes('statusLabel'), '维保文案取后端 statusLabel（不自建映射）');
  ok(S, s20Block.includes('S20_STATUS_STYLE'), '状态色标按后端 status 上色');
  ok(S, s20Block.includes('loadS20(el, S20.code)'), '签署后回读（同步组状态与质保清单）');
  ok(S, s20Block.includes('signBtn.disabled'), '签署按钮按角色白名单置灰');
  ok(S, sec.includes('仅平台管理员可查阅'), '屏上写明「验收单归档后仅平台管理员可查阅」');
  ok(S, sec.indexOf('四方签认单') < 0 && sec.indexOf('sk-check') < 0, '不虚构四方签认子状态（后端未建模）');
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
  const sec = document.querySelector('.unit[data-screen="20"]');
  const $ = (s) => sec.querySelector(s);
  const txt = (s) => (($(s) || {}).textContent || '').trim();
  return {
    mainVisible: !$('#s20-main').hidden,
    permVisible: !$('#s20-branch-perm').hidden,
    items: sec.querySelectorAll('[data-ov-rows="s20-items"] .tl-item').length,
    total: txt('[data-ov="s20-k-total"]'),
    active: txt('[data-ov="s20-k-active"]'),
    expiring: txt('[data-ov="s20-k-expiring"]'),
    expired: txt('[data-ov="s20-k-expired"]'),
    groupState: txt('[data-ov="s20-g-state"]'),
    groupTag: (($('[data-ov="s20-g-tag"]') || {}).textContent || '').trim(),
    role: txt('[data-ov="s20-role"]'),
    signHead: txt('[data-ov="s20-sign-head"]'),
    signNote: txt('[data-ov="s20-sign-note"]'),
    signDisabled: !!($('#s20-sign') || {}).disabled,
    resultVisible: !$('#s20-result').hidden,
    resultId: txt('[data-ov="s20-r-id"]'),
    resultAt: txt('[data-ov="s20-r-at"]'),
    resultGroup: txt('[data-ov="s20-r-group"]'),
    resultWars: sec.querySelectorAll('[data-ov-rows="s20-r-wars"] .tl-item').length,
    errVisible: !$('#s20-err').hidden,
    err: txt('#s20-err'),
    text: sec.innerText,
  };
})()`;

async function browserFlow(token) {
  const U = 'ui';
  const edgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge_s20_'));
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
    await cdp.eval(`localStorage.setItem('ops_token', ${JSON.stringify(token)})`);
    await cdp.send('Page.navigate', { url: `${BASE}/v2/index.html?u=20#/s20` });

    const shown = await waitFor(cdp, `(() => {
      const sec = document.querySelector('.unit[data-screen="20"]');
      if (!sec || sec.hidden) return false;
      const h = sec.querySelector('[data-ov="s20-hint"]');
      return !!h && h.textContent.indexOf('加载中') < 0;
    })()`);
    ok(U, !!shown, '屏 20 渲染完成（hint 文本已落定）');
    if (!shown) return;

    const p0 = await cdp.eval(PROBE);
    ok(U, p0.mainVisible && !p0.permVisible, '业主视角进入主内容（不是无权限分支）');
    eq(U, p0.items, 2, 'PG-001 初始 2 条存量维保');
    eq(U, p0.total, '2', 'KPI 总数 = 2');
    eq(U, p0.active, '2', 'KPI 维保中 = 2');
    eq(U, p0.expiring, '0', 'KPI 即将到期 = 0');
    eq(U, p0.expired, '0', 'KPI 已过期 = 0');
    ok(U, /施工中/.test(p0.groupState), '组状态显示「施工中」', p0.groupState);
    ok(U, /维保中/.test(p0.text), '维保行显示后端 statusLabel「维保中」');
    ok(U, /400-800-0123/.test(p0.text), '维保行显示联系电话 400-800-0123');
    eq(U, p0.signDisabled, false, '业主的签署按钮可点');
    ok(U, /待签署/.test(p0.signHead), '签署区标题提示「待签署」', p0.signHead);
    ok(U, p0.resultVisible === false, '签署前不显示「本次签署结果」卡');

    // 签署：填意见 → 点按钮
    await cdp.eval(`(() => {
      const t = document.querySelector('.unit[data-screen="20"] #s20-note');
      if (t) t.value = '整体验收通过，质保起算';
      document.querySelector('.unit[data-screen="20"] #s20-sign').click();
      return true;
    })()`);
    const signed = await waitFor(cdp, `(() => {
      const r = document.querySelector('.unit[data-screen="20"] #s20-result');
      return !!r && !r.hidden;
    })()`);
    ok(U, !!signed, '签署成功：出现「本次验收签署结果」卡');
    const p1 = await cdp.eval(PROBE);
    ok(U, /^arc-/.test(p1.resultId), '结果卡显示验收单号 arc-*', p1.resultId);
    ok(U, /\d{4}-\d{2}-\d{2}/.test(p1.resultAt), '结果卡显示签署时间', p1.resultAt);
    eq(U, p1.resultWars, 5, '结果卡列出 5 条自动起算的质保');
    eq(U, p1.items, 7, '质保清单回读为 7 条（2 存量 + 5 新起算）');
    eq(U, p1.total, '7', 'KPI 总数同步为 7');
    eq(U, p1.active, '7', 'KPI 维保中 = 7（5 年期全在 90 天之外）');
    ok(U, /已竣工/.test(p1.groupState), '签署后组状态同步为「已竣工」', p1.groupState);
    ok(U, /已竣工/.test(p1.groupTag), '组标签同步为「已竣工」', p1.groupTag);
    ok(U, /COMPLETED/.test(p1.groupState), '组状态行带 COMPLETED 枚举', p1.groupState);
    ok(U, /本次已签署/.test(p1.signHead), '签署区标题切到「本次已签署」', p1.signHead);

    // 再签：必须是 ACCEPTANCE_ALREADY_SIGNED，且不重复起算
    await cdp.eval(`document.querySelector('.unit[data-screen="20"] #s20-sign').click()`);
    const shown409 = await waitFor(cdp, `(() => {
      const e = document.querySelector('.unit[data-screen="20"] #s20-err');
      return !!e && !e.hidden && e.textContent.indexOf('ACCEPTANCE_ALREADY_SIGNED') >= 0;
    })()`);
    ok(U, !!shown409, '再签显示 409 ACCEPTANCE_ALREADY_SIGNED（不是「非施工中」）');
    const p2 = await cdp.eval(PROBE);
    ok(U, /已签署/.test(p2.err), '409 文案以「已签署」开头（与「非施工中」分开）', p2.err.slice(0, 80));
    ok(U, /已完成验收/.test(p2.err), '409 文案含「本项目已完成验收」');
    ok(U, /已于/.test(p2.err), '409 文案含签署时间');
    ok(U, !/NOT_IN_CONSTRUCTION/.test(p2.err), '已签署的 409 不带 NOT_IN_CONSTRUCTION');
    eq(U, p2.items, 7, '再签后质保仍 7 条（未重复起算）');
    ok(U, cdp.exceptions.length === 0, '屏 20 运行时异常数 0', cdp.exceptions.join(' | '));
  } finally {
    if (cdp) { try { cdp.ws.close(); } catch { /* ignore */ } }
    if (edge) { try { edge.kill(); } catch { /* ignore */ } }
    try { fs.rmSync(edgeDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/* ---------------- HTTP 断言 ---------------- */
async function httpChecks(engine, tokens) {
  const S = '20';
  const today = todayStr();

  // ---- 签署后的组状态（前端回读的就是这个接口）----
  const g = await call('GET', '/api/groups', { token: tokens.owner, query: { projectId: 'PG-001' } });
  const g1 = ((g.data && g.data.items) || [])[0] || {};
  eq(S, g1.status, 'COMPLETED', 'PG-001 签署后 status=COMPLETED');
  eq(S, g1.statusLabel, '已竣工', 'PG-001 签署后 statusLabel=已竣工');
  ok(S, !!g1.completedAt, 'PG-001 记录 completedAt（封存计时起点）');

  // ---- 重复签署：409 ACCEPTANCE_ALREADY_SIGNED ----
  const again = await call('POST', '/api/v2/acceptance/sign', { token: tokens.owner, body: { projectId: 'PG-001' } });
  eq(S, again.status, 409, '重复签署 → 409');
  eq(S, again.body.errCode, 'ACCEPTANCE_ALREADY_SIGNED', '错误码 ACCEPTANCE_ALREADY_SIGNED');
  ok(S, /完成竣工验收签署/.test(String(again.body.message)) && /不重复签署/.test(String(again.body.message)),
    '409 原文含签署时间与「不重复签署」', again.body.message);

  // ---- 非施工中：另一条 409（PG-002 是 DRAFT）----
  const notActive = await call('POST', '/api/v2/acceptance/sign', { token: tokens.owner2, body: { projectId: 'PG-002' } });
  eq(S, notActive.status, 409, '非施工中组签署 → 409');
  eq(S, notActive.body.errCode, 'NOT_IN_CONSTRUCTION', '错误码 NOT_IN_CONSTRUCTION（与已签署分开）');
  ok(S, /筹备中/.test(String(notActive.body.message)), '409 原文说明当前组状态是「筹备中」', notActive.body.message);
  ok(S, /只有施工中的项目才能验收|未处于施工中/.test(String(notActive.body.message)), '409 原文说明只有施工中才能验收');
  ok(S, again.body.errCode !== notActive.body.errCode, '两个 409 的错误码确实不同（前端据此分开文案）');

  // ---- 设计角色：403 PERMISSION_DENIED（角色白名单在状态判定之前）----
  const des = await call('POST', '/api/v2/acceptance/sign', { token: tokens.design, body: { projectId: 'PG-001' } });
  eq(S, des.status, 403, '设计角色签署 → 403');
  eq(S, des.body.errCode, 'PERMISSION_DENIED', '设计角色拒绝码 PERMISSION_DENIED');
  ok(S, /无资格/.test(String(des.body.message)), '403 原文说明「无资格签署」（前端走无权限分支卡）', des.body.message);

  // ---- 档案读矩阵的坑：业主/监理查 acceptance → 403（本屏因此不调它）----
  for (const [who, tok] of [['业主', tokens.owner], ['监理', tokens.sup]]) {
    const arc = await call('GET', '/api/archives', { token: tok, query: { projectId: 'PG-001', type: 'acceptance' } });
    eq(S, arc.status, 403, `${who}查验收档案 → 403（D-03 冻结，屏 20 不调该接口）`);
    eq(S, arc.body.errCode, 'PERMISSION_DENIED', `${who}的档案拒绝码 PERMISSION_DENIED`);
  }
  const arcAdmin = await call('GET', '/api/archives', { token: tokens.admin, query: { projectId: 'PG-001', type: 'acceptance' } });
  eq(S, arcAdmin.status, 200, '平台管理员可读验收档案（同一冻结矩阵）');
  const signedArcs = ((arcAdmin.data && arcAdmin.data.items) || []).filter((a) => a.signedAt);
  eq(S, signedArcs.length, 1, '本次签署只产生 1 份带 signedAt 的验收档案');

  // ---- 上下文/不存在 ----
  const noScope = await call('GET', '/api/warranty', { token: tokens.owner });
  eq(S, noScope.status, 400, '缺 projectId → 400');
  eq(S, noScope.body.errCode, 'SCOPE_REQUIRED', '缺 projectId 错误码 SCOPE_REQUIRED');
  const outsider = await call('GET', '/api/warranty', { token: tokens.owner2, query: { projectId: 'PG-001' } });
  eq(S, outsider.status, 403, '非本组成员读 PG-001 质保 → 403（走无权限分支）');
  eq(S, outsider.body.errCode, 'NOT_GROUP_MEMBER', '非成员拒绝码 NOT_GROUP_MEMBER');
  const notFound = await call('POST', '/api/v2/acceptance/sign', { token: tokens.owner, body: { projectId: 'PG-999' } });
  eq(S, notFound.status, 404, '组不存在 → 404');
  eq(S, notFound.body.errCode, 'GROUP_NOT_FOUND', '组不存在错误码 GROUP_NOT_FOUND');

  // ---- 签署后的维保清单：7 条全为维保中 ----
  const w = await call('GET', '/api/warranty', { token: tokens.owner, query: { projectId: 'PG-001' } });
  eq(S, w.status, 200, '签署后 GET /api/warranty 200');
  eq(S, (w.data.items || []).length, 7, '2 条存量 + 5 条自动起算 = 7 条');
  eq(S, JSON.stringify(w.data.summary), JSON.stringify({ total: 7, active: 7, expiring: 0, expired: 0 }),
    'summary 全为维保中');
  ok(S, (w.data.items || []).every((x) => x.statusLabel === '维保中'), '每行 statusLabel 是后端下发的中文');
  ok(S, (w.data.items || []).every((x) => typeof x.daysLeft === 'number' && x.daysLeft > 90),
    '新起算 5 年期 daysLeft 全部 > 90（不会误亮黄灯）');
  ok(S, (w.data.items || []).some((x) => x.item === '防水工程'), '自动起算包含「防水工程」分项');

  // ---- 三种 daysLeft 归类：造 已过期 / 30 天 / 100 天 各一条 ----
  const base = { projectId: 'prj-001', status: '维保中', contact: '400-800-0123', createdAt: new Date().toISOString() };
  const mk = (id, item, days) => ({ id, item, until: plusDays(today, days), ...base });
  engine.d.warranty.push(mk('war-ver-exp', '校验·已过期分项', -3));
  engine.d.warranty.push(mk('war-ver-soon', '校验·30 天后到期', 30));
  engine.d.warranty.push(mk('war-ver-far', '校验·100 天后到期', 100));
  engine.flush();

  const w2 = await call('GET', '/api/warranty', { token: tokens.owner, query: { projectId: 'PG-001' } });
  const byId = Object.fromEntries(((w2.data && w2.data.items) || []).map((x) => [x.id, x]));
  eq(S, (w2.data.items || []).length, 10, '注入 3 条后共 10 条');
  eq(S, byId['war-ver-exp'].daysLeft, -3, '已过期行 daysLeft = -3');
  eq(S, byId['war-ver-exp'].status, 'EXPIRED', 'daysLeft<0 → EXPIRED（红）');
  eq(S, byId['war-ver-exp'].statusLabel, '已过期', 'EXPIRED 的中文标签 = 已过期');
  eq(S, byId['war-ver-soon'].daysLeft, 30, '30 天后到期行 daysLeft = 30');
  eq(S, byId['war-ver-soon'].status, 'EXPIRING', '0 ≤ daysLeft ≤ 90 → EXPIRING（琥珀）');
  eq(S, byId['war-ver-soon'].statusLabel, '即将到期', 'EXPIRING 的中文标签 = 即将到期');
  eq(S, byId['war-ver-far'].daysLeft, 100, '100 天后到期行 daysLeft = 100');
  eq(S, byId['war-ver-far'].status, 'ACTIVE', 'daysLeft>90 → ACTIVE（绿）');
  eq(S, byId['war-ver-far'].statusLabel, '维保中', 'ACTIVE 的中文标签 = 维保中');
  eq(S, JSON.stringify(w2.data.summary), JSON.stringify({ total: 10, active: 8, expiring: 1, expired: 1 }),
    'summary = 10 / 8 维保中 / 1 即将到期 / 1 已过期');
  eq(S, (w2.data.items || [])[0].id, 'war-ver-exp', '最紧急的排最前（已过期在首行）');

  // ---- 90 天边界：含端点 ----
  engine.d.warranty.push(mk('war-ver-90', '校验·整 90 天', 90));
  engine.d.warranty.push(mk('war-ver-91', '校验·整 91 天', 91));
  engine.flush();
  const w3 = await call('GET', '/api/warranty', { token: tokens.owner, query: { projectId: 'PG-001' } });
  const byId3 = Object.fromEntries(((w3.data && w3.data.items) || []).map((x) => [x.id, x]));
  eq(S, byId3['war-ver-90'].status, 'EXPIRING', '整 90 天仍算即将到期（含端点）');
  eq(S, byId3['war-ver-91'].status, 'ACTIVE', '整 91 天回到维保中');

  // ---- 质保清单不因签署丢失存量行 ----
  ok(S, ((w3.data && w3.data.items) || []).some((x) => x.id === 'war-001'), '存量 war-001 仍在（签署不覆盖存量）');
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
  // archives 不写死具体数：它是业务活数据（签验收单、签合同都会 +1，271→272→274）。
  // 这条断言的真实意图只是「云端实例可读、档案规模在合理量级、未被误清空或灌爆」，
  // 精确数值既无必要，也会随每次业务推进而误报。
  ok(S, Number.isFinite(d.archives) && d.archives >= 271 && d.archives < 1000,
    `云端 archives 可读且在合理量级（≥271），实际 ${d.archives}`, d.archives);
  return d;
}

/* ---------------- 主流程 ---------------- */
(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify_s20_'));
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
      owner2: await login('own002'),
      sup: await login('sup001'),
      design: await login('des001'),
      admin: await login('admin', ADMIN_PWD),
    };

    // 浏览器先跑（此时 PG-001 未签），随后 HTTP 复核签署后的状态
    await browserFlow(tokens.owner);
    await httpChecks(engine, tokens);

    const cloud = await cloudCheck();

    console.log('桶    通过  失败   断言数');
    console.log('---- ------ ------ --------');
    let tp = 0; let tf = 0;
    for (const k of ['20', 'ui', 'cloud']) {
      const b = bucket(k);
      tp += b.pass; tf += b.fail;
      console.log(String(k).padEnd(4) + ' ' + String(b.pass).padStart(6) + ' ' + String(b.fail).padStart(6)
        + ' ' + String(b.pass + b.fail).padStart(8));
    }
    console.log('---- ------ ------ --------');
    console.log('合计 ' + String(tp).padStart(6) + ' ' + String(tf).padStart(6) + ' ' + String(tp + tf).padStart(8));
    if (cloud) console.log(`\n[云端只读] groups=${cloud.groups} archives=${cloud.archives}（未写入）`);

    for (const k of ['20', 'ui', 'cloud']) {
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
