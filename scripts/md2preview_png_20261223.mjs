#!/usr/bin/env node
/**
 * scripts/md2preview_png_20261223.mjs · md 文档 → 预览 PNG（一键：md → HTML → Edge 2x 截图）
 *
 * ⚠️ 本脚本会**写磁盘文件**：在 output/ 下生成 `预览_<md基名>_v1.png`（PNG 位图），
 *    并调用 `scripts/md2docx_batch.py --dry` 产出中间 HTML（output/md2docx/<基名>.html）。
 *    不改任何 md 源、不改 docx。
 *
 * 目标范围：
 *   · 输入 docs/<name>.md（或 --html <已有 html>）
 *   · 输出 output/预览_<name>_v1.png（2 倍分辨率，全页高度）
 *   · 中间产物 output/md2docx/<name>.html（由 md2docx_batch.py --dry 生成）
 *
 * 还原路径：产物都在 output/ 下（.gitignore 忽略；`!output/预览_*.png` 例外放行可入库）。
 *   删除生成物即可还原：`rm output/预览_<name>_v1.png`（中间 HTML 同理）。
 *
 * 为什么用 CDP 而不是 Edge 的 --screenshot：
 *   --screenshot 只截窗口范围，文档高于窗口会被裁掉（实测 1100×1600 窗口只出 1600 高）。
 *   本脚本用 CDP（Page.navigate → 量文档高 → Emulation.setDeviceMetricsOverride →
 *   Page.captureScreenshot）截**整页**，同时把设备像素比设 2 → 2x 位图。
 *   CDP 客户端为自实现（node 内置 http/crypto，零依赖），参照 scripts/screenshot_states.mjs。
 *
 * 用法：
 *   node scripts/md2preview_png_20261223.mjs docs/xxx.md              # 单份
 *   node scripts/md2preview_png_20261223.mjs docs/a.md docs/b.md      # 多份
 *   node scripts/md2preview_png_20261223.mjs --all                    # docs/ 下全部 md
 *   node scripts/md2preview_png_20261223.mjs docs/xxx.md --force      # 覆盖已存在的同名 PNG
 *   node scripts/md2preview_png_20261223.mjs --html output/md2docx/xxx.html   # 直接给 HTML（跳过 md2docx）
 *   node scripts/md2preview_png_20261223.mjs --width 1100 --scale 2
 *
 * 退出码：0 成功；1 渲染失败 / 输入缺失；2 参数错误 / 浏览器不可用
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------- 参数 ----------
const ARGS = process.argv.slice(2);
const has = (f) => ARGS.includes(f);
const val = (f, d) => {
  const i = ARGS.indexOf(f);
  if (i < 0) return d;
  const v = ARGS[i + 1];
  if (!v || v.startsWith('--')) { console.error(`\n[FAIL] ${f} 后需要跟一个值\n`); process.exit(2); }
  return v;
};
const argOf = (n) => {
  const hit = ARGS.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : '';
};

if (has('--help') || has('-h')) {
  const src = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  console.log(src.split('*/')[0].replace(/^\/\*\*?/, '').replace(/^ \* ?/gm, ''));
  process.exit(0);
}

const FORCE = has('--force');
const ALL = has('--all');
const WIDTH = Number(val('--width', '1100')) || 1100;
const SCALE = Number(val('--scale', '2')) || 2;
const HTML_OPT = val('--html', '');
const inputs = ARGS.filter((a, i) => !a.startsWith('--') && ARGS[i - 1] !== '--width'
  && ARGS[i - 1] !== '--scale' && ARGS[i - 1] !== '--html');

// ---------- 工具 ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', timeout: 300_000, maxBuffer: 64 * 1024 * 1024, ...opts });
  return { code: r.status === null ? 1 : r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

const BROWSER_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];
function findBrowser() {
  for (const p of BROWSER_CANDIDATES) { try { if (fs.existsSync(p)) return p; } catch { /* ignore */ } }
  return null;
}

function httpJson(url, { method = 'GET', timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, timeout: timeoutMs }, (res) => {
      let s = '';
      res.on('data', (c) => { s += c; });
      res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(new Error(`JSON 解析失败（HTTP ${res.statusCode}）：${s.slice(0, 120)}`)); } });
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    req.end();
  });
}

/** 极简 CDP WebSocket 客户端（node 内置 http/crypto，零依赖；参照 screenshot_states.mjs） */
function wsConnect(wsUrl) {
  return new Promise((resolve, reject) => {
    const u = new URL(wsUrl);
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' },
    });
    req.on('upgrade', (res, socket) => {
      if (res.headers['sec-websocket-accept'] !== crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')) {
        socket.destroy(); reject(new Error('WebSocket 握手校验失败')); return;
      }
      resolve(makeWsClient(socket));
    });
    req.on('error', reject);
    req.end();
  });
}

function makeWsClient(socket) {
  const handlers = new Map();
  let buf = Buffer.alloc(0);
  let closed = false;
  let seq = 0;
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const opcode = buf[0] & 0x0f;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (buf.length < off + len) return;
      const payload = buf.subarray(off, off + len);
      buf = buf.subarray(off + len);
      if (opcode === 0x8) { closed = true; socket.destroy(); rejectAll(new Error('WebSocket 已关闭')); return; }
      if (opcode === 0x1 || opcode === 0x0) {
        let msg; try { msg = JSON.parse(payload.toString('utf8')); } catch { continue; }
        const h = handlers.get(msg.id);
        if (h) {
          handlers.delete(msg.id); clearTimeout(h.timer);
          if (msg.error) h.reject(new Error(msg.error.message || 'CDP 错误')); else h.resolve(msg.result);
        }
      }
    }
  });
  socket.on('error', (e) => { closed = true; rejectAll(e); });
  socket.on('close', () => { closed = true; rejectAll(new Error('WebSocket 连接关闭')); });
  function rejectAll(err) { for (const [, h] of handlers) { clearTimeout(h.timer); h.reject(err); } handlers.clear(); }
  function send(obj) {
    if (closed) throw new Error('WebSocket 已关闭');
    const data = Buffer.from(JSON.stringify(obj), 'utf8');
    const len = data.length;
    let header;
    if (len < 126) header = Buffer.from([0x81, 0x80 | len]);
    else if (len < 65536) { header = Buffer.alloc(4); header[0] = 0x81; header[1] = 0x80 | 126; header.writeUInt16BE(len, 2); }
    else { header = Buffer.alloc(10); header[0] = 0x81; header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(len), 2); }
    const mask = crypto.randomBytes(4);
    const masked = Buffer.alloc(len);
    for (let i = 0; i < len; i += 1) masked[i] = data[i] ^ mask[i % 4];
    socket.write(Buffer.concat([header, mask, masked]));
  }
  return {
    request(method, params = {}, timeoutMs = 30000) {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { handlers.delete(id); reject(new Error(`CDP ${method} 超时（${timeoutMs}ms）`)); }, timeoutMs);
        handlers.set(id, { resolve, reject, timer });
        try { send({ id, method, params }); } catch (e) { clearTimeout(timer); handlers.delete(id); reject(e); }
      });
    },
    close() { try { socket.destroy(); } catch { /* ignore */ } },
  };
}

async function launchBrowser() {
  const exe = findBrowser();
  if (!exe) throw new Error('找不到 Edge/Chrome 可执行文件');
  const port = 9300 + Math.floor(Math.random() * 300);
  const userDataDir = path.join(ROOT, 'output', '.cdp-profile-tmp');
  fs.mkdirSync(userDataDir, { recursive: true });
  const args = [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    '--no-first-run', '--no-default-browser-check',
    `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`,
    `--window-size=${WIDTH},1200`, 'about:blank',
  ];
  const proc = spawn(exe, args, { stdio: 'ignore', detached: false });
  const deadline = Date.now() + 20000;
  let ver = null;
  while (Date.now() < deadline) {
    try { ver = await httpJson(`http://127.0.0.1:${port}/json/version`, { timeoutMs: 1500 }); if (ver && ver.webSocketDebuggerUrl) break; } catch { /* wait */ }
    await sleep(250);
  }
  if (!ver || !ver.webSocketDebuggerUrl) { try { proc.kill('SIGKILL'); } catch { /* ignore */ } throw new Error('浏览器调试端口未就绪（20s 超时）'); }
  return { proc, port };
}

/** 用 CDP 打开本地 HTML、量整页高度、截 2x 全页 PNG */
async function captureHtml(browserPort, htmlAbs, outPng) {
  const target = await httpJson(`http://127.0.0.1:${browserPort}/json/new?about:blank`, { method: 'PUT' });
  const ws = await wsConnect(target.webSocketDebuggerUrl);
  try {
    await ws.request('Page.enable');
    await ws.request('Runtime.enable');
    const url = 'file:///' + htmlAbs.replace(/\\/g, '/');
    await ws.request('Page.navigate', { url });
    // 等 load：轮询 document.readyState
    let ready = false;
    for (let i = 0; i < 60; i += 1) {
      const r = await ws.request('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true });
      if (r && r.result && r.result.value === 'complete') { ready = true; break; }
      await sleep(150);
    }
    if (!ready) throw new Error('页面加载超时（readyState 未到 complete）');
    // 量整页高度（body.scrollHeight / documentElement.scrollHeight 取大）
    const m = await ws.request('Runtime.evaluate', {
      expression: 'Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0)',
      returnByValue: true,
    });
    const pageH = Math.max(600, Math.ceil(Number(m && m.result && m.result.value) || 0));
    const pageW = WIDTH;
    await ws.request('Emulation.setDeviceMetricsOverride', {
      width: pageW, height: pageH, deviceScaleFactor: SCALE, mobile: false,
    });
    // 等一帧让重排生效
    await ws.request('Runtime.evaluate', { expression: 'new Promise(r => requestAnimationFrame(() => r(1)))', awaitPromise: true });
    const shot = await ws.request('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: pageW, height: pageH, scale: 1 } }, 60000);
    const buf = Buffer.from(shot.data, 'base64');
    if (buf.length < 5000) throw new Error(`截图过小（${buf.length} bytes），可能渲染异常`);
    fs.writeFileSync(outPng, buf);
    return { bytes: buf.length, width: pageW * SCALE, height: pageH * SCALE };
  } finally {
    ws.close();
    await httpJson(`http://127.0.0.1:${browserPort}/json/close/${target.id}`).catch(() => {});
  }
}

/** md → HTML（走 md2docx_batch.py --dry；中间 HTML 落 output/md2docx/<name>.html） */
function mdToHtml(mdAbs) {
  const rel = path.relative(ROOT, mdAbs).replace(/\\/g, '/');
  const r = sh('python', ['scripts/md2docx_batch.py', '--dry', rel], { timeout: 180_000 });
  if (r.code !== 0) throw new Error('md2docx --dry 失败：' + (r.err || r.out).slice(0, 300));
  const name = path.basename(mdAbs, '.md');
  const htmlAbs = path.join(ROOT, 'output', 'md2docx', name + '.html');
  if (!fs.existsSync(htmlAbs)) throw new Error('md2docx --dry 未产出 HTML：' + htmlAbs);
  return htmlAbs;
}

// ---------- 主流程 ----------
const browser = findBrowser();
if (!browser) { console.error('[FAIL] 找不到 Edge/Chrome，无法截图'); process.exit(2); }

let targets = [];
if (HTML_OPT) {
  targets = [{ html: path.resolve(ROOT, HTML_OPT) }];
} else if (ALL) {
  const docsDir = path.join(ROOT, 'docs');
  for (const f of fs.readdirSync(docsDir).filter((f) => f.endsWith('.md')).sort()) {
    targets.push({ md: path.join(docsDir, f) });
  }
} else if (inputs.length) {
  for (const p of inputs) {
    const abs = path.resolve(ROOT, p);
    targets.push(p.endsWith('.md') ? { md: abs } : { html: abs });
  }
} else {
  console.error('[FAIL] 需要给 md 文件路径（或 --all / --html <html>）。用 --help 看用法');
  process.exit(2);
}

if (!targets.length) { console.error('[FAIL] 没有可处理的目标'); process.exit(2); }

let b = null;
let failed = 0;
try {
  b = await launchBrowser();
  for (const t of targets) {
    const name = t.md ? path.basename(t.md, '.md') : path.basename(t.html, '.html');
    // 命名：基名已带 _v<N> 版本号时不再追加（避免 预览_xxx_v1_v1.png）；否则补 _v1
    const outPng = path.join(ROOT, 'output', `预览_${/_v\d+$/.test(name) ? name : name + '_v1'}.png`);
    if (fs.existsSync(outPng) && !FORCE) {
      console.log(`[SKIP] ${path.relative(ROOT, outPng)} 已存在（--force 可覆盖）`);
      continue;
    }
    try {
      const htmlAbs = t.html || mdToHtml(t.md);
      const res = await captureHtml(b.port, htmlAbs, outPng);
      console.log(`[OK] ${path.relative(ROOT, outPng)}  ${res.bytes} B  ${res.width}×${res.height}`);
    } catch (e) {
      failed += 1;
      console.error(`[FAIL] ${name}: ${e.message}`);
    }
  }
} finally {
  if (b) { try { b.proc.kill('SIGKILL'); } catch { /* ignore */ } }
}

process.exit(failed ? 1 : 0);
