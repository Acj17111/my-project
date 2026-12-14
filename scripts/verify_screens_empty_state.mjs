/**
 * 48 屏空态 / 异常态巡检
 *
 * 目的：不是找「有没有写空态文案」，而是找**渲染破裂与误导**：
 *   - 脏值：undefined / NaN / [object Object] / Invalid Date / 纯 null
 *     出现在**数据挂点**上（说明文案里的技术术语不算，见下方「判据」）
 *   - 可见空容器：有 data-ov-rows 容器、无子元素、无任何提示 → 用户看到一片空白
 *   - 运行时异常
 *   - 整屏文本过短（几乎什么都没渲染出来）
 *
 * 【判据为什么这样定 —— 两个曾误判的坑】
 * ① 说明文案会故意提到 `null`（如屏 25「单价/金额为 null 时显示「—」而不是 0」），
 *    那是解释口径的技术术语，不是脏数据。故只查 [data-ov] 数据挂点与列表条目，
 *    并排除 class 含 grow/note/tiny/muted/hint 的文案节点。
 * ② 有些容器（屏 09 的 s09-scan-card、屏 20 的 s20-r-wars）是**默认隐藏的结果区**，
 *    只在用户执行扫描/签署后才填充。故必须沿祖先链判断 hidden，跳过不可见容器。
 *
 * 用法：
 *   node scripts/verify_screens_empty_state.mjs            # ADMIN 跑 47 屏
 *   node scripts/verify_screens_empty_state.mjs --roles     # 追加 3 个受限角色
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.OPS_BASE || 'http://127.0.0.1:4174';
const PORT = Number(process.env.CDP_PORT || 9367);
const WITH_ROLES = process.argv.includes('--roles');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ACCOUNTS = [
  { role: 'ADMIN', user: 'admin', pass: ADMIN_PASSWORD },
  { role: 'DESIGN', user: 'des001', pass: DEMO_PASSWORD },
  { role: 'CONTRACTOR', user: 'con001', pass: DEMO_PASSWORD },
  { role: 'SUPPLIER', user: 'mat001', pass: DEMO_PASSWORD },
];

async function pageTarget() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(2000) });
      const list = await r.json();
      const p = list.find((t) => t.type === 'page');
      if (p) return p;
    } catch { /* retry */ }
    await sleep(250);
  }
  throw new Error('Edge CDP 未就绪');
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const exceptions = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      exceptions.push((d.exception && (d.exception.description || d.exception.value)) || d.text || 'unknown');
      return;
    }
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
    }
  });
  const ready = new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  const send = (method, params) => new Promise((resolve, reject) => {
    id += 1; pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception || {}).description || 'eval err');
    return r.result.value;
  };
  return { ready, send, evaluate, exceptions, close: () => ws.close() };
}

/** 在页面里跑的检查表达式（屏号作为参数拼入，避免闭包问题） */
const PROBE = (s) => `(() => {
  const sec = document.querySelector('.unit[data-screen="${s}"]');
  if (!sec) return { missing: true };
  const visible = (el) => {
    let n = el;
    while (n && n !== document.body) { if (n.hidden) return false; n = n.parentElement; }
    return true;
  };
  const txt = sec.innerText || '';
  const statusEl = sec.querySelector('.status .st-right');
  const status = statusEl ? statusEl.textContent.trim() : '';

  // 脏值：只查数据挂点，排除说明文案
  const dirty = [];
  const DIRTY = ['undefined', 'NaN', '[object Object]', 'Invalid Date'];
  sec.querySelectorAll('[data-ov], [data-ov-rows] .tn, [data-ov-rows] .ts, [data-ov-rows] .rv').forEach((el) => {
    if (!visible(el) || el.children.length > 0) return;
    const t = (el.textContent || '').trim();
    if (!t) return;
    const cls = String(el.className || '');
    if (/grow|note|tiny|muted|hint/.test(cls)) return;
    for (const k of DIRTY) if (t.includes(k)) dirty.push(k + '@' + (el.getAttribute('data-ov') || cls));
    if (t === 'null') dirty.push('null@' + (el.getAttribute('data-ov') || cls));
  });

  // 可见空容器
  const blank = [];
  sec.querySelectorAll('[data-ov-rows]').forEach((b) => {
    if (!visible(b)) return;
    if (b.children.length === 0 && (b.innerText || '').trim() === '') blank.push(b.getAttribute('data-ov-rows'));
  });

  return { txt, status, dirty, blank, len: txt.length };
})()`;

const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'emptystate_'));
let browser = null;
const findings = [];
let scanned = 0;

try {
  browser = spawn(EDGE, [
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${ud}`,
    '--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1280,900', 'about:blank',
  ], { stdio: 'ignore' });

  const t = await pageTarget();
  const cdp = connect(t.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  const accounts = WITH_ROLES ? ACCOUNTS : [ACCOUNTS[0]];

  for (const acc of accounts) {
    await cdp.send('Page.navigate', { url: `${BASE}/v2/index.html` });
    await sleep(900);
    const ok = await cdp.evaluate(`(async () => {
      localStorage.removeItem('ops_token');
      const lg = await fetch('/api/auth/login', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: ${JSON.stringify(acc.user)}, password: ${JSON.stringify(acc.pass)} })
      }).then(r => r.json());
      if (!lg.ok) return false;
      localStorage.setItem('ops_token', lg.data.token);
      return true;
    })()`);
    if (!ok) { findings.push({ role: acc.role, screen: '-', issue: '登录失败' }); continue; }

    for (let n = 2; n <= 48; n += 1) {
      const s = String(n).padStart(2, '0');
      cdp.exceptions.length = 0;
      await cdp.send('Page.navigate', { url: `${BASE}/v2/index.html#/s${s}` });
      let snap = null;
      for (let i = 0; i < 20; i += 1) {
        await sleep(270);
        snap = await cdp.evaluate(PROBE(s));
        if (snap && !snap.missing && snap.status && !/加载中|待加载/.test(snap.status)) break;
      }
      if (!snap || snap.missing) continue;
      scanned += 1;
      const issues = [];
      if (snap.dirty.length) issues.push('脏值 ' + snap.dirty.join(','));
      if (snap.blank.length) issues.push('可见空容器 ' + snap.blank.join(','));
      if (snap.len < 28) issues.push('整屏过短(' + snap.len + ')');
      if (cdp.exceptions.length) issues.push('异常 ' + cdp.exceptions[0].slice(0, 80));
      if (issues.length) findings.push({ role: acc.role, screen: s, issue: issues.join(' | ') });
    }
    console.log(`[${acc.role}] 47 屏扫描完成`);
  }

  cdp.close();
} catch (e) {
  console.error('巡检异常:', e && e.message);
  process.exitCode = 1;
} finally {
  if (browser) { try { browser.kill(); } catch { /* ignore */ } }
  try { fs.rmSync(ud, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log('');
console.log('=== 结果 ===');
if (!findings.length) {
  console.log(`全部通过：${scanned} 屏次，无脏值 / 无可见空容器 / 无运行时异常`);
} else {
  console.log('角色'.padEnd(12), '屏'.padEnd(5), '问题');
  for (const f of findings) console.log(String(f.role).padEnd(12), String(f.screen).padEnd(5), f.issue);
}
console.log('');
console.log(`扫描 ${scanned} 屏次，问题 ${findings.length}`);
process.exitCode = findings.length === 0 ? 0 : 1;
