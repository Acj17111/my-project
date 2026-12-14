/**
 * 屏 22 时间显示实测：用真实浏览器（Edge headless + CDP）确认
 * 「动作记录」里的时间已是**本地时区**，不再是 UTC。
 *
 * 判定依据（不靠截图，靠 DOM 取值 + 独立算期望）：
 *   ① 从页面抓 s22-actions 区域里每条记录的文本；
 *   ② 同一时刻再从接口取 at（UTC），用 Date 独立算本地时间；
 *   ③ 页面文本必须包含本地 HH:mm，且**不得**等于 UTC 的 HH:mm。
 *
 * 用现有云端实例（4174）只读跑，不写数据。
 * 用法：node scripts/verify_s22_local_time.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.S22_BASE || 'http://127.0.0.1:4174';
const PORT = 9333;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function cdpTargets() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(2000) });
      const list = await r.json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch { /* 未就绪 */ }
    await sleep(250);
  }
  throw new Error('Edge CDP 未就绪');
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) events.push(msg);
  });
  const ready = new Promise((res, rej) => {
    ws.addEventListener('open', res);
    ws.addEventListener('error', rej);
  });
  const send = (method, params) => new Promise((resolve, reject) => {
    id += 1;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval error');
    return r.result.value;
  };
  return { ready, send, evaluate, events, close: () => ws.close() };
}

const pad = (n) => String(n).padStart(2, '0');
function localHM(iso) {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function utcHM(iso) {
  const s = String(iso);
  return s.slice(11, 16);
}

let browser = null;
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 's22tz_'));

try {
  browser = spawn(EDGE, [
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${userDir}`,
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    'about:blank',
  ], { stdio: 'ignore' });

  const target = await cdpTargets();
  const cdp = connect(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');

  // 先导航到同源页面，再在页面上下文里取接口数据（避免 about:blank 的 CORS 限制）
  await cdp.send('Page.navigate', { url: `${BASE}/v2/index.html` });
  await sleep(1000);

  const api = await cdp.evaluate(`(async () => {
    const lg = await fetch('/api/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: ${JSON.stringify(ADMIN_PASSWORD)} })
    }).then(r => r.json());
    const t = lg.data.token;
    localStorage.setItem('ops_token', t);
    const ac = await fetch('/api/v2/agents/actions', {
      headers: { authorization: 'Bearer ' + t }
    }).then(r => r.json());
    return { token: t, items: ac.data.items.map(x => ({ id: x.id, at: x.at })) };
  })()`);

  if (!api.items.length) {
    console.log('接口无调用记录，无法实测（先造几条再看）');
    cdp.close(); process.exit(0);
  }

  await cdp.send('Page.navigate', { url: `${BASE}/v2/index.html#/s22` });
  await sleep(1200);

  // 等动作记录渲染出至少一条
  let text = '';
  for (let i = 0; i < 30; i += 1) {
    text = await cdp.evaluate(`(() => {
      const sec = document.querySelector('.unit[data-screen="22"]');
      if (!sec) return '';
      const box = sec.querySelector('[data-ov-rows="s22-actions"]');
      return box ? box.innerText : '';
    })()`);
    if (text && /AI 初估/.test(text)) break;
    await sleep(400);
  }

  const ok = (c, m, extra) => {
    console.log(`${c ? 'PASS' : 'FAIL'}  ${m}${c ? '' : '  → ' + (extra ?? '')}`);
    return c ? 0 : 1;
  };

  let fails = 0;
  console.log(`本地时区偏移：UTC${new Date().getTimezoneOffset() <= 0 ? '+' : '-'}${Math.abs(new Date().getTimezoneOffset()) / 60}`);
  console.log('');
  console.log('=== 页面动作记录时间 vs 接口 UTC ===');
  for (const it of api.items.slice(0, 7)) {
    const want = localHM(it.at);
    const utc = utcHM(it.at);
    // 页面里同一行应含本地 HH:mm
    const hasLocal = text.includes(want);
    console.log(`  ${it.id}  UTC ${utc}  本地 ${want}  页面含本地时刻: ${hasLocal ? '是' : '否'}`);
    if (want !== utc) {
      fails += ok(hasLocal, `${it.id} 页面显示本地时刻 ${want}（不是 UTC ${utc}）`, text.slice(0, 160));
    }
  }
  console.log('');
  // 反向：若所有记录本地与 UTC 恰好相同（时区偏移为 0），说明不了问题
  const differing = api.items.filter((x) => localHM(x.at) !== utcHM(x.at));
  if (differing.length) {
    fails += ok(!differing.slice(0, 3).every((x) => text.includes(utcHM(x.at))),
      '页面未按 UTC 原样显示（旧行为已消除）');
  }
  console.log('');
  console.log('=== 页面文本样本 ===');
  console.log(text.split('\n').slice(0, 12).join('\n'));

  cdp.close();
  console.log('');
  console.log(fails === 0 ? '实测通过：屏 22 时间已按本地时区显示' : `实测有 ${fails} 项不符`);
  process.exitCode = fails === 0 ? 0 : 1;
} catch (e) {
  console.error('实测异常：', e && e.message ? e.message : e);
  process.exitCode = 1;
} finally {
  if (browser) { try { browser.kill(); } catch { /* ignore */ } }
  try { fs.rmSync(userDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
