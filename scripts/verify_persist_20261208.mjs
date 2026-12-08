#!/usr/bin/env node
/**
 * 验证 temp_20261202_01 的 localStorage 持久化：
 *   1. 启动浏览器（固定 user-data-dir），打开站点，写入一个标记
 *   2. 完全关闭浏览器
 *   3. 重新启动浏览器（同一 user-data-dir），读取该标记
 * 若标记仍在，说明持久化成立。
 *
 * 注意：localStorage 按 origin 隔离，必须同一端口同一 user-data-dir。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const URL_ = process.argv[2] || 'http://localhost:8123/';
const PROFILE = path.join(os.tmpdir(), 'ls_persist_profile');
const PORT = 9400 + Math.floor(Math.random() * 200);

fs.rmSync(PROFILE, { recursive: true, force: true });
fs.mkdirSync(PROFILE, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startBrowser() {
  const port = PORT;
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${PROFILE}`,
    'about:blank',
  ], { stdio: 'ignore' });

  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) break;
    } catch { /* 等待 */ }
    await sleep(250);
  }

  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });

  let id = 0;
  const pend = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); }
  });
  const send = (method, params = {}) => {
    const i = ++id;
    ws.send(JSON.stringify({ id: i, method, params }));
    return new Promise((r) => pend.set(i, r));
  };
  const evaluate = async (expr) =>
    (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.value;

  await send('Page.enable');
  await send('Runtime.enable');
  return { proc, ws, send, evaluate, port };
}

function killBrowser(proc) {
  try { proc.kill('SIGKILL'); } catch { /* ignore */ }
}

async function main() {
  console.log('=== 第 1 轮：打开站点并写入标记 ===');
  let b = await startBrowser();
  await b.send('Page.navigate', { url: URL_ });
  await sleep(4000);

  const origin = await b.evaluate('location.origin');
  console.log('  origin:', origin);

  // 先看现有键
  const keysBefore = await b.evaluate('Object.keys(localStorage)');
  console.log('  现有 localStorage 键:', JSON.stringify(keysBefore));

  const marker = 'PERSIST_TEST_' + Date.now();
  await b.evaluate(`localStorage.setItem('__E2E_MARKER__', '${marker}'); 'ok'`);
  const read1 = await b.evaluate(`localStorage.getItem('__E2E_MARKER__')`);
  console.log('  写入后立即读取:', read1, read1 === marker ? 'OK' : 'FAIL');

  // 关键：让页面自己写一次真实状态（点"重置演示数据"会触发 save）
  const storageSize = await b.evaluate(`(() => { let n=0; for (const k in localStorage) n += (localStorage[k]||'').length; return n; })()`);
  console.log('  localStorage 总字符数:', storageSize);

  b.ws.close();
  killBrowser(b.proc);
  await sleep(2500);
  console.log('  浏览器已关闭');

  console.log('\n=== 第 2 轮：重启浏览器，读取标记 ===');
  b = await startBrowser();
  await b.send('Page.navigate', { url: URL_ });
  await sleep(4000);

  const read2 = await b.evaluate(`localStorage.getItem('__E2E_MARKER__')`);
  console.log('  重启后读取:', read2);
  console.log('  判定:', read2 === marker ? 'PASS（持久化成立）' : 'FAIL（数据丢失）');

  const keysAfter = await b.evaluate('Object.keys(localStorage)');
  console.log('  重启后 localStorage 键:', JSON.stringify(keysAfter));

  b.ws.close();
  killBrowser(b.proc);
  await sleep(800);
  fs.rmSync(PROFILE, { recursive: true, force: true });
}

main().catch((e) => { console.error('失败:', e.message); process.exit(1); });
