#!/usr/bin/env node
/**
 * 验证 temp_20261202_01 可运行系统的登录链路：
 * 打开 http://localhost:8123 → 点「登录进入平台」→ 确认进入业务视图 →
 * 确认 localStorage 里落了状态。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const URL_ = process.argv[2] || 'http://localhost:8123/';
const PORT = 9600 + Math.floor(Math.random() * 200);
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'login_probe_'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const proc = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  '--window-size=1400,900', 'about:blank',
], { stdio: 'ignore' });

async function main() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`); if (r.ok) break; } catch { /* 等待 */ }
    await sleep(250);
  }
  const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res) => ws.addEventListener('open', res, { once: true }));

  let id = 0;
  const pend = new Map();
  const errors = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); }
    else if (m.method === 'Runtime.exceptionThrown') {
      errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || '');
    }
  });
  const send = (method, params = {}) => {
    const i = ++id;
    ws.send(JSON.stringify({ id: i, method, params }));
    return new Promise((r) => pend.set(i, r));
  };
  const ev = async (expr) =>
    (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.value;

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: URL_ });
  await sleep(4000);

  console.log('--- 登录前 ---');
  console.log('  location.hash:', await ev('location.hash'));
  const hasBtn = await ev(`(() => {
    const btns = Array.from(document.querySelectorAll('button'));
    const b = btns.find(x => (x.textContent||'').includes('登录进入平台'));
    return b ? 'found: ' + b.textContent.trim() : 'not-found(' + btns.length + ' buttons)';
  })()`);
  console.log('  登录按钮:', hasBtn);

  const storageBefore = await ev(`(localStorage.getItem('jzpm_demo_v3')||'').length`);
  console.log('  登录前存储长度:', storageBefore);

  console.log('\n--- 点击「登录进入平台」---');
  const clicked = await ev(`(() => {
    const btns = Array.from(document.querySelectorAll('button'));
    const b = btns.find(x => (x.textContent||'').includes('登录进入平台'));
    if (!b) return 'no-button';
    b.click();
    return 'clicked';
  })()`);
  console.log('  ', clicked);
  await sleep(2500);

  console.log('\n--- 登录后 ---');
  console.log('  location.hash:', await ev('location.hash'));
  const visibleText = (await ev(`((document.body && document.body.innerText) || '').slice(0, 400).split('\\n').join(' | ')`)) || '';
  console.log('  页面文本片段:', String(visibleText).slice(0, 300));

  const storageAfter = await ev(`(localStorage.getItem('jzpm_demo_v3')||'').length`);
  console.log('  登录后存储长度:', storageAfter);
  console.log('  存储变化:', storageAfter !== storageBefore ? 'YES（已写入）' : 'NO（未变化）');

  const parsed = await ev(`(() => {
    try {
      const raw = localStorage.getItem('jzpm_demo_v3');
      if (!raw) return { ok: false, reason: 'empty' };
      const s = JSON.parse(raw);
      return { ok: true, keys: Object.keys(s).slice(0, 12), groups: (s.groups||[]).length, session: !!s.session };
    } catch (e) { return { ok: false, reason: e.message }; }
  })()`);
  console.log('  解析存储:', JSON.stringify(parsed));

  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync('C:\\Users\\Administrator\\AppData\\Local\\Temp\\login_after.png', Buffer.from(shot.data, 'base64'));
  console.log('  截图: C:\\Users\\Administrator\\AppData\\Local\\Temp\\login_after.png');

  if (errors.length) {
    console.log('\n控制台异常:');
    errors.slice(0, 5).forEach((e) => console.log('  ', String(e).slice(0, 200)));
  } else {
    console.log('\n控制台异常: 无');
  }

  ws.close();
  proc.kill();
  await sleep(500);
  fs.rmSync(PROFILE, { recursive: true, force: true });
}

main().catch((e) => { console.error('失败:', e.message); try { proc.kill(); } catch { /* ignore */ } process.exit(1); });
