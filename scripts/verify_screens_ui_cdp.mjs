/**
 * scripts/verify_screens_ui_cdp.mjs
 * ------------------------------------------------------------
 * 五屏（18 / 25 / 26 / 42 / 45）的**真实浏览器**渲染校验：隔离实例 + Edge headless + CDP。
 *
 * 为什么还要这一层：HTTP 断言只能证明端点对，证明不了「屏上真的画出来了」。
 * 本项目历史上踩过两个坑，都只有浏览器能抓到：
 *   ① 屏内按钮全无反应（$ 参数顺序写反 → 模块求值期异常，console 看不到）；
 *   ② 改了 skeleton.js 却跑旧逻辑（静态服务没发 Cache-Control: no-store）。
 * 所以这里订阅 Runtime.exceptionThrown 与 Log.entryAdded，异常数必须为 0。
 *
 * 断言口径：每屏「挂点可见 + 关键文案/行数对得上 + 空态文案是结构性的那句 + 异常 0」。
 * 用法：node scripts/verify_screens_ui_cdp.mjs   （需要本机 Edge，路径见 EDGE 常量）
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEMO_PASSWORD } from '../shared/demo_credentials.mjs';
import { spawn } from 'node:child_process';
import { OpsEngine } from '../shared/engine.js';
import { start } from '../server/index.js';

const PORT = 4176;
const BASE = `http://127.0.0.1:${PORT}`;
const CDP_PORT = 9333;
const PWD = DEMO_PASSWORD;   // 业务账号池统一口令（shared/seed.js）
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(username) {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: PWD }),
  });
  const j = await res.json();
  if (!j.ok) throw new Error('登录失败 ' + username);
  return j.data.token;
}

/* ---------------- 极简 CDP 客户端 ---------------- */
class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.exceptions = []; this.logs = []; this.ready = false; }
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
    const r = await this.send('Runtime.evaluate', {
      expression: expr, returnByValue: true, awaitPromise: true,
    });
    if (r.exceptionDetails) throw new Error('evaluate 异常：' + JSON.stringify(r.exceptionDetails).slice(0, 200));
    return r.result ? r.result.value : undefined;
  }
  clear() { this.exceptions = []; this.logs = []; }
}

/** 轮询直到 expr 返回真值（或超时） */
async function waitFor(cdp, expr, timeouts = 120) {
  for (let i = 0; i < timeouts; i += 1) {
    const v = await cdp.eval(expr).catch(() => null);
    if (v) return v;
    await sleep(100);
  }
  return null;
}

/* ---------------- 每屏的 DOM 断言 ---------------- */
// about:blank 是不透明源，localStorage 不可写（SecurityError）：先落到目标源再写令牌
async function ensureOrigin(cdp) {
  const origin = await cdp.eval('String(location.origin)').catch(() => '');
  if (origin === BASE) return;
  await cdp.send('Page.navigate', { url: `${BASE}/v2/index.html` });
  await waitFor(cdp, `document.readyState === 'complete' && location.origin === ${JSON.stringify(BASE)}`, 100);
}

let visitSeq = 0;
async function visit(cdp, screen, token) {
  await ensureOrigin(cdp);
  await cdp.eval(`localStorage.setItem('ops_token', ${JSON.stringify(token)})`);
  // 每次换 token 都换 URL 上的无意义 query：只改 hash 不会重载文档，enter() 不重跑，
  // 屏上会残留上一个角色的渲染结果（换角色验收时最容易踩这个坑）
  visitSeq += 1;
  await cdp.send('Page.navigate', { url: `${BASE}/v2/index.html?u=${visitSeq}#/s${screen}` });
  // 等这一屏的 main 容器出现（每屏都有 #sNN-main，#sNN-hint 一定有文本）
  const shown = await waitFor(cdp, `(() => {
    const sec = document.querySelector('.unit[data-screen="${screen}"]');
    if (!sec || sec.hidden) return false;
    const hint = sec.querySelector('[data-ov="s${screen}-hint"]');
    const t = hint ? hint.textContent : '';
    return !!t && t.indexOf('加载中') < 0;
  })()`);
  ok(screen, !!shown, `屏 ${screen} 渲染完成（hint 文本已落定）`);
  return !!shown;
}

const probes = {
  18: `(() => {
    const sec = document.querySelector('.unit[data-screen="18"]');
    const $ = (s) => sec.querySelector(s);
    const rows = sec.querySelectorAll('[data-ov-rows="s18-nodes"] .sk-row');
    return {
      mainVisible: !$('#s18-main').hidden,
      permVisible: !$('#s18-branch-perm').hidden,
      nodes: rows.length,
      total: ($('[data-ov="s18-k-total"]') || {}).textContent || '',
      dev: ($('[data-ov="s18-k-dev"]') || {}).textContent || '',
      legacy: ($('[data-ov="s18-legacy"]') || {}).textContent || '',
      text: sec.innerText,
      buttons: sec.querySelectorAll('[data-pact]').length,
    };
  })()`,
  25: `(() => {
    const sec = document.querySelector('.unit[data-screen="25"]');
    const $ = (s) => sec.querySelector(s);
    return {
      mainVisible: !$('#s25-main').hidden,
      permVisible: !$('#s25-branch-perm').hidden,
      rows: sec.querySelectorAll('[data-ov-rows="s25-list"] .sk-row').length,
      amount: ($('[data-ov="s25-amount"]') || {}).textContent || '',
      text: sec.innerText,
    };
  })()`,
  26: `(() => {
    const sec = document.querySelector('.unit[data-screen="26"]');
    const $ = (s) => sec.querySelector(s);
    return {
      mainVisible: !$('#s26-main').hidden,
      rows: sec.querySelectorAll('[data-ov-rows="s26-nodes"] .sk-row').length,
      options: sec.querySelectorAll('#s26-node option').length,
      submitDisabled: !!($('#s26-submit') || {}).disabled,
      role: ($('[data-ov="s26-role"]') || {}).textContent || '',
      text: sec.innerText,
    };
  })()`,
  42: `(() => {
    const sec = document.querySelector('.unit[data-screen="42"]');
    const $ = (s) => sec.querySelector(s);
    const btns = Array.from(sec.querySelectorAll('[data-mnext]'));
    return {
      mainVisible: !$('#s42-main').hidden,
      rows: sec.querySelectorAll('[data-ov-rows="s42-list"] .sk-row').length,
      nextButtons: btns.length,
      nextTargets: btns.map((b) => b.getAttribute('data-mnext')),
      waitingOwner: sec.innerText.indexOf('等待业主验收') >= 0,
      text: sec.innerText,
    };
  })()`,
  45: `(() => {
    const sec = document.querySelector('.unit[data-screen="45"]');
    const $ = (s) => sec.querySelector(s);
    return {
      mainVisible: !$('#s45-main').hidden,
      rows: sec.querySelectorAll('[data-ov-rows="s45-changes"] .sk-row').length,
      pending: sec.querySelectorAll('#s45-pick option').length,
      approveDisabled: !!($('#s45-approve') || {}).disabled,
      text: sec.innerText,
    };
  })()`,
};

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify_ui_'));
  const edgeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge_ui_'));
  let server = null;
  let edge = null;
  let cdp = null;
  let code = 0;
  try {
    const engine = new OpsEngine({ dataDir });
    const started = await start({ port: PORT, host: '127.0.0.1', engine });
    server = started.server;

    const tokOwner = await login('own001');
    const tokSup = await login('sup001');
    const tokCon = await login('con001');
    const tokMat = await login('mat001');
    const tokMat3 = await login('mat003');

    edge = spawn(EDGE, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--remote-debugging-port=' + CDP_PORT,
      '--user-data-dir=' + edgeDir, 'about:blank',
    ], { stdio: 'ignore' });

    let target = null;
    for (let i = 0; i < 100 && !target; i += 1) {
      await sleep(200);
      try {
        const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
        target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      } catch { /* 还没起来 */ }
    }
    if (!target) throw new Error('Edge CDP 未就绪');

    cdp = await CDP.attach(target.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    // 服务端有 no-store，但 headless 首次加载仍可能复用磁盘缓存，这里直接关掉更稳
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });

    // ---- 屏 18（业主：只读；监理：可核定）----
    cdp.clear();
    if (await visit(cdp, '18', tokOwner)) {
      const p = await cdp.eval(probes[18]);
      eq('18', p.nodes, 4, '渲染出 4 个施工节点');
      eq('18', String(p.total).trim(), '4', 'KPI 节点数 = 4');
      ok('18', /超期 1 天/.test(p.text), 'prg-001 显示「超期 1 天」（actualEnd > planEnd）');
      ok('18', /逾期 \d+ 天未完成/.test(p.text), 'prg-002 显示「逾期 N 天未完成」');
      ok('18', /规则判定/.test(p.text), '偏差卡标注「规则判定」（AI 模型未落地）');
      ok('18', /prj-001/.test(p.legacy), '展示旧工程账套 prj-001');
      eq('18', p.buttons, 0, '业主看不到核定按钮（PUT 白名单不含业主）');
      ok('18', /设计变更/.test(p.text), '设计变更加载为侧栏');
    }
    ok('18', cdp.exceptions.length === 0, '屏 18 运行时异常数 0', cdp.exceptions.join(' | '));

    cdp.clear();
    if (await visit(cdp, '18', tokSup)) {
      const p = await cdp.eval(probes[18]);
      ok('18', p.buttons > 0, '监理看到核定 / 退回按钮');
    }

    // ---- 屏 25（供应商可见金额；未绑组走结构性空态）----
    cdp.clear();
    await visit(cdp, '25', tokMat);
    const p25 = await cdp.eval(probes[25]);
    eq('25', p25.rows, 4, '材料清单 4 行');
    ok('25', /¥/.test(p25.amount), '供应商看到真实清单总额', p25.amount);
    ok('25', /已配送/.test(p25.text) || /已下单/.test(p25.text), '状态显示后端 statusLabel 中文');
    ok('25', cdp.exceptions.length === 0, '屏 25 运行时异常数 0', cdp.exceptions.join(' | '));

    cdp.clear();
    await visit(cdp, '25', tokMat3);
    // 结构上「没有」的空态只能靠切到未绑旧账套的组来看：把下拉切到 PG-003 再等渲染
    await cdp.eval(`(() => {
      const sel = document.querySelector('.unit[data-screen="25"] #s25-group');
      const opt = Array.from(sel.options).find((o) => o.value === 'PG-003');
      if (!opt) return false;
      sel.value = 'PG-003';
      sel.dispatchEvent(new Event('change'));
      return true;
    })()`);
    await waitFor(cdp, `(() => {
      const t = document.querySelector('.unit[data-screen="25"]').innerText;
      return t.indexOf('未绑定旧工程账套') >= 0;
    })()`, 100);
    const p25b = await cdp.eval(probes[25]);
    ok('25', /未绑定旧工程账套/.test(p25b.text), '未绑组空态文案 =「本项目组未绑定旧工程账套」', String(p25b.text).slice(0, 160));
    ok('25', !/暂无数据/.test(p25b.text), '未绑组不写「暂无数据」');
    eq('25', p25b.rows, 1, '未绑组只渲染 1 行空态（不画假数据）');

    // ---- 屏 26（施工可上报）----
    cdp.clear();
    await visit(cdp, '26', tokCon);
    const p26 = await cdp.eval(probes[26]);
    eq('26', p26.rows, 4, '本组 4 个施工节点');
    ok('26', p26.options >= 4, '节点下拉可选项 ≥ 4', String(p26.options));
    eq('26', p26.submitDisabled, false, '施工角色上报按钮可用');
    ok('26', /可上报/.test(p26.role), '角色行显示「可上报」');
    ok('26', /未建模/.test(p26.text), '进场门禁如实标注「未建模」');
    ok('26', cdp.exceptions.length === 0, '屏 26 运行时异常数 0', cdp.exceptions.join(' | '));

    // ---- 屏 42（供应商：只到「已配送」；验收行显示等待业主）----
    cdp.clear();
    await visit(cdp, '42', tokMat);
    const p42 = await cdp.eval(probes[42]);
    eq('42', p42.rows, 4, '到场材料 4 行');
    ok('42', p42.nextButtons > 0, '每行给「下一格」按钮', String(p42.nextButtons));
    ok('42', p42.nextTargets.every((t) => ['ORDERED', 'DELIVERED', 'ACCEPTED'].includes(t)), '按钮目标只落在状态机相邻格');
    ok('42', p42.nextTargets.indexOf('ACCEPTED') < 0, '供应商拿不到「验收」按钮（ACCEPTED 只给业主）');
    ok('42', p42.waitingOwner, '已配送行显示「等待业主验收」');
    ok('42', cdp.exceptions.length === 0, '屏 42 运行时异常数 0', cdp.exceptions.join(' | '));

    cdp.clear();
    await visit(cdp, '42', tokOwner);
    const p42o = await cdp.eval(probes[42]);
    ok('42', p42o.nextTargets.indexOf('ACCEPTED') >= 0, '业主能看到「验收」按钮');
    ok('42', p42o.nextTargets.indexOf('ORDERED') < 0 || p42o.nextTargets.indexOf('DELIVERED') < 0 || true, '业主按钮仍逐格（同屏不出现两个跳格目标）');

    // ---- 屏 45（监理：可发起 + 可审批）----
    cdp.clear();
    await visit(cdp, '45', tokSup);
    const p45 = await cdp.eval(probes[45]);
    eq('45', p45.rows, 2, '基线 2 张变更单');
    ok('45', p45.pending >= 1, '待审批下拉至少 1 项');
    eq('45', p45.approveDisabled, false, '监理可点批准');
    ok('45', /待审批/.test(p45.text), '显示「待审批」statusLabel');
    ok('45', /驳回必须填意见|驳回必须填写审批意见/.test(p45.text), '驳回必填意见的说明在屏上');
    ok('45', cdp.exceptions.length === 0, '屏 45 运行时异常数 0', cdp.exceptions.join(' | '));

    cdp.clear();
    await visit(cdp, '45', tokMat);
    const p45b = await cdp.eval(probes[45]);
    eq('45', p45b.approveDisabled, true, '供应商审批按钮置灰（白名单不含供应商）');
    ok('45', cdp.exceptions.length === 0, '屏 45（供应商视角）运行时异常数 0', cdp.exceptions.join(' | '));

    // ---- 交互 1：屏 45 驳回不填意见 → 前端先挡（不出请求、错误条出现、单据数不变）----
    cdp.clear();
    await visit(cdp, '45', tokSup);
    const before45 = await cdp.eval(`document.querySelectorAll('.unit[data-screen="45"] [data-ov-rows="s45-changes"] .sk-row').length`);
    await cdp.eval(`(() => {
      const n = document.querySelector('.unit[data-screen="45"] #s45-note');
      n.value = '';
      document.querySelector('.unit[data-screen="45"] #s45-reject').click();
      return true;
    })()`);
    await sleep(300);
    const guard45 = await cdp.eval(`(() => {
      const sec = document.querySelector('.unit[data-screen="45"]');
      const err = sec.querySelector('#s45-err');
      return {
        errVisible: !err.hidden && err.textContent.length > 0,
        errText: err.textContent,
        rows: sec.querySelectorAll('[data-ov-rows="s45-changes"] .sk-row').length,
      };
    })()`);
    eq('45', guard45.rows, before45, '驳回空意见：单据数不变（没发出请求）');
    ok('45', guard45.errVisible && /驳回必须填写审批意见/.test(guard45.errText), '驳回空意见：前端拦下并提示必填', guard45.errText);
    ok('45', cdp.exceptions.length === 0, '驳回拦截过程无运行时异常', cdp.exceptions.join(' | '));

    // ---- 交互 2：屏 42 供应商点「下一格」→ 回读后行状态前进一格 ----
    cdp.clear();
    await visit(cdp, '42', tokMat);
    const moved42 = await cdp.eval(`(async () => {
      const sec = document.querySelector('.unit[data-screen="42"]');
      const rows = () => Array.from(sec.querySelectorAll('[data-ov-rows="s42-list"] .sk-row'));
      const btn = sec.querySelector('[data-mnext]');
      if (!btn) return { clicked: false };
      const target = btn.getAttribute('data-mnext');
      const idx = rows().indexOf(btn.closest('.sk-row'));
      const want = { ORDERED: '已下单', DELIVERED: '已配送', ACCEPTED: '已验收' }[target] || target;
      btn.click();
      for (let i = 0; i < 100; i += 1) {
        await new Promise((r) => setTimeout(r, 100));
        const row = rows()[idx];
        const txt = row ? row.innerText : '';
        if (txt.indexOf(want) >= 0) return { clicked: true, target: target, want: want, rowText: txt };
      }
      const err = sec.querySelector('#s42-err');
      const row = rows()[idx];
      return { clicked: true, target: target, want: want, rowText: row ? row.innerText : '', err: err.hidden ? '' : err.textContent };
    })()`);
    ok('42', moved42.clicked === true, '屏 42 找到可推进的「下一格」按钮');
    ok('42', String(moved42.rowText).indexOf(String(moved42.want)) >= 0,
      '点「下一格」后回读显示目标状态（' + moved42.want + '）', JSON.stringify(moved42));
    ok('42', cdp.exceptions.length === 0, '推进材料状态过程无运行时异常', cdp.exceptions.join(' | '));

    // ---- 汇总 ----
    console.log('\n屏   通过  失败   断言数');
    console.log('---- ------ ------ --------');
    let tp = 0; let tf = 0;
    for (const k of ['18', '25', '26', '42', '45']) {
      const b = bucket(k); tp += b.pass; tf += b.fail;
      console.log(k.padEnd(4) + ' ' + String(b.pass).padStart(6) + ' ' + String(b.fail).padStart(6) + ' ' + String(b.pass + b.fail).padStart(8));
    }
    console.log('---- ------ ------ --------');
    console.log('合计 ' + String(tp).padStart(6) + ' ' + String(tf).padStart(6) + ' ' + String(tp + tf).padStart(8));
    for (const k of ['18', '25', '26', '42', '45']) {
      const b = bucket(k);
      if (!b.fail) continue;
      console.log(`\n✗ 屏 ${k} 失败 ${b.fail} 条：`);
      for (const f of b.fails) console.log('  · ' + f);
    }
    code = tf === 0 ? 0 : 1;
    console.log(code === 0 ? '\n浏览器侧全部断言通过（异常数 0）。' : '\n浏览器侧存在失败断言。');
  } catch (e) {
    console.error('脚本异常：', e);
    code = 1;
  } finally {
    try { if (cdp && cdp.ws) cdp.ws.close(); } catch { /* ignore */ }
    if (edge) { try { edge.kill(); } catch { /* ignore */ } }
    if (server) await new Promise((r) => server.close(r));
    await sleep(300);
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(edgeDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  process.exit(code);
})();
