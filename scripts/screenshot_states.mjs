/**
 * scripts/screenshot_states.mjs · 三态界面截图
 *
 * ============================================================================
 * 一、这个脚本做什么
 * ============================================================================
 * 每次运行，自动渲染并截取界面的三种状态，输出到 output/screenshots/：
 *
 *   ① guest-home      未登录访客访问首页
 *   ② guest-deeplink  未登录访问内部路由（#/app/overview）—— 检验是否被正确挡回
 *   ③ logged-in       管理员登录后进入平台桌面
 *
 * ## 为什么是这三种
 * 这三种状态覆盖了「登录态」的全部分支，且 ② 专门用来暴露一个已知问题：
 * 未登录访问内部路由时，页面渲染的是「产品介绍 + 登录表单」的混合页，
 * 而不是干净地跳回登录页。每次截图都会留下证据，便于回归时对比。
 *
 * ============================================================================
 * 二、输入（全部可配置，见下方 CONFIG）
 * ============================================================================
 *   服务地址       默认 http://127.0.0.1:4174（须已在运行）
 *   登录账号       默认 admin，密码从环境变量 SCREENSHOT_ADMIN_PASSWORD 读取；
 *                  未设置时回落到 shared/seed.js 的 ADMIN 口令
 *   视口尺寸       默认 1440×900
 *   输出目录       默认 output/screenshots/
 *   浏览器         自动探测 Edge / Chrome
 *
 * ============================================================================
 * 三、状态切换方式（关键技术点）
 * ============================================================================
 * 前端把登录态存在 localStorage['ops_token']，且【不从 URL 读取 token】。
 * 因此「已登录态」不能靠改 URL 实现，必须把 token 写进页面的 localStorage。
 *
 * 本脚本用 **Chrome DevTools Protocol (CDP)** 直接操作浏览器：
 *   1. 启动 Edge/Chrome 无头模式，开 --remote-debugging-port
 *   2. 用 Page.navigate 打开页面
 *   3. 用 Runtime.evaluate 执行 localStorage.setItem('ops_token', ...)
 *   4. 用 Page.reload 让前端重新读取 token 并渲染
 *   5. 用 Page.captureScreenshot 截图
 *
 * 【为什么不用 puppeteer】项目只有 1 个生产依赖，为截图引入 puppeteer
 * （含 Chromium，数百 MB）不成比例。CDP 协议本身只是 JSON over WebSocket，
 * 下面 60 行就实现了够用的客户端。
 *
 * ============================================================================
 * 四、输出与命名
 * ============================================================================
 *   output/screenshots/<时间戳>/01-guest-home.png
 *                              02-guest-deeplink.png
 *                              03-logged-in.png
 *                              _result.json       本次运行的完整结果
 *   output/screenshots/latest/  → 最新一次（便于脚本/CI 引用固定路径）
 *
 * 【为什么按时间戳分目录】便于多次运行横向对比；latest 用符号链接/副本
 * 保持固定路径，避免上游脚本每次改路径。
 *
 * ============================================================================
 * 五、批量 / 重试 / 异常记录
 * ============================================================================
 *   批量     每张图默认重试 2 次（共 3 次尝试）；单张失败不中断其余
 *   重试     失败后关闭页面重开（避免脏状态），指数退避 800ms / 1600ms
 *   异常记录 每张图记录 status / attempts / durationMs / error；
 *            整体结果写入 _result.json，并在退出码上体现（0 全成功 / 1 有失败）
 *
 * ============================================================================
 * 六、用法
 * ============================================================================
 *   node scripts/screenshot_states.mjs                    # 全部三态
 *   node scripts/screenshot_states.mjs --only=logged-in   # 只截某一张
 *   node scripts/screenshot_states.mjs --headed           # 显示浏览器窗口（调试用）
 *   node scripts/screenshot_states.mjs --base=http://127.0.0.1:4174
 *   SCREENSHOT_ADMIN_PASSWORD=xxx node scripts/screenshot_states.mjs
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/* ==========================================================================
 * 配置
 * ======================================================================== */

const CONFIG = {
  baseUrl: 'http://127.0.0.1:4174',
  admin: { username: 'admin', password: null },  // password 运行时补
  viewport: { width: 1440, height: 900 },
  outRoot: path.join(ROOT, 'output', 'screenshots'),
  retries: 2,          // 失败重试次数（总尝试 = retries + 1）
  retryBackoffMs: 800, // 首次退避，之后翻倍
  navTimeoutMs: 20000, // 单次导航超时
  settleMs: 1200,      // 渲染稳定后的额外等待（图表/动画）
};

/** 三个指定状态 */
/**
 * 状态定义。每个状态可单独指定 viewport 与注入脚本。
 *
 *   viewport  {width,height}  覆盖全局视口（不填则用 CONFIG.viewport）
 *   inject    字符串，页面加载后执行的 JS；用于需要「制造某个界面状态」的场景
 *   settleMs  覆盖全局等待时间（toast 这类短命元素需要更短或更长的等待）
 *
 * 【为什么视口要按状态指定】窄屏（390×844）与桌面（1440×900）是
 * 两套完全不同的布局分支（CSS 断点 600px）。若用全局视口，一次运行只能
 * 覆盖一种宽度；按状态指定后，同一次运行可同时产出桌面与移动端截图。
 *
 * 【为什么需要 inject】账号锁定提示是 toast，3.2 秒后消失，
 * 且只在「表单提交失败」的 catch 分支触发。若靠真实提交，
 * 需要先消耗一个账号锁 15 分钟，且 toast 可能在截图前就消失。
 * 改为直接调 OPS.toast() 渲染 —— 验证的是「样式是否按设计呈现」，
 * 链路正确性由 tests/test_login_lock_ui_v2.mjs 的 22 项单测保证。
 */
const STATES = [
  {
    key: 'guest-home',
    file: '01-guest-home.png',
    desc: '未登录访客访问首页',
    path: '/',
    loggedIn: false,
  },
  {
    key: 'guest-deeplink',
    file: '02-guest-deeplink.png',
    desc: '未登录访问内部路由（检验是否被挡回登录页）',
    path: '/#/app/overview',
    loggedIn: false,
  },
  {
    key: 'logged-in',
    file: '03-logged-in.png',
    desc: '管理员登录后进入平台桌面',
    path: '/#/app/overview',
    loggedIn: true,
  },

  /* ---- 以下为本次新增 ---- */

  {
    key: 'lock-toast',
    file: '04-lock-toast.png',
    desc: '账号锁定提示（🔒 琥珀色 toast）',
    path: '/#/app/overview',
    loggedIn: true,
    // toast 3.2 秒后自动消失，故注入后立即截图；等待时间压到最低
    settleMs: 300,
    inject: `(function(){
      if (!window.__OPS__ || typeof window.__OPS__.toast !== 'function') return 'fail:no-toast';
      window.__OPS__.toast('🔒 账号已锁定，请 15 分钟后再试', true, 'warn');
      return 'ok';
    })()`,
  },
  {
    key: 'mobile-guest-home',
    file: '05-mobile-guest-home.png',
    desc: '窄屏 390×844 · 未登录首页',
    path: '/',
    loggedIn: false,
    viewport: { width: 390, height: 844 },
  },
  {
    key: 'mobile-logged-in',
    file: '06-mobile-logged-in.png',
    desc: '窄屏 390×844 · 已登录工作台（验证侧边栏隐藏 + 底部导航）',
    path: '/#/app/overview',
    loggedIn: true,
    viewport: { width: 390, height: 844 },
  },
];

/* ==========================================================================
 * 命令行参数
 * ======================================================================== */

const argv = process.argv.slice(2);
const argOf = (name) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const hasFlag = (name) => argv.includes(`--${name}`);

if (argOf('base')) CONFIG.baseUrl = argOf('base');
if (argOf('out')) CONFIG.outRoot = path.resolve(argOf('out'));
if (argOf('retries')) CONFIG.retries = Math.max(0, Number(argOf('retries')) || 0);
if (argOf('width')) CONFIG.viewport.width = Number(argOf('width')) || CONFIG.viewport.width;
if (argOf('height')) CONFIG.viewport.height = Number(argOf('height')) || CONFIG.viewport.height;
const onlyKeys = argOf('only') ? argOf('only').split(',').map((s) => s.trim()) : null;

/* ==========================================================================
 * 极简 WebSocket 客户端（只实现 CDP 需要的 subset）
 *
 * 【为什么手写】CDP 只需要「发 JSON 文本帧 / 收 JSON 文本帧」，
 * 不涉及分片、二进制、扩展协商。手写 60 行，避免引入 ws 依赖。
 * ======================================================================== */

function wsConnect(wsUrl) {
  return new Promise((resolve, reject) => {
    const u = new URL(wsUrl);
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
      },
    });
    req.on('upgrade', (res, socket) => {
      if (res.headers['sec-websocket-accept'] !==
          crypto.createHash('sha1')
            .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
            .digest('base64')) {
        socket.destroy();
        reject(new Error('WebSocket 握手校验失败'));
        return;
      }
      resolve(makeWsClient(socket));
    });
    req.on('error', reject);
    req.end();
  });
}

function makeWsClient(socket) {
  const handlers = new Map();   // id -> {resolve, reject, timer}
  let buf = Buffer.alloc(0);
  let closed = false;
  let seq = 0;

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    // 逐帧解析（服务端帧不掩码）
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const opcode = buf[0] & 0x0f;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2); off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2)); off = 10;
      }
      if (buf.length < off + len) return;
      const payload = buf.subarray(off, off + len);
      buf = buf.subarray(off + len);

      if (opcode === 0x8) { closed = true; socket.destroy(); rejectAll(new Error('WebSocket 已关闭')); return; }
      if (opcode === 0x1 || opcode === 0x0) {
        let msg;
        try { msg = JSON.parse(payload.toString('utf8')); } catch { continue; }
        const h = handlers.get(msg.id);
        if (h) {
          handlers.delete(msg.id);
          clearTimeout(h.timer);
          if (msg.error) h.reject(new Error(msg.error.message || 'CDP 错误'));
          else h.resolve(msg.result);
        }
        if (!fin) { /* 本实现忽略分片续帧（CDP 单帧足够） */ }
      }
    }
  });

  socket.on('error', (e) => { closed = true; rejectAll(e); });
  socket.on('close', () => { closed = true; rejectAll(new Error('WebSocket 连接关闭')); });

  function rejectAll(err) {
    for (const [, h] of handlers) { clearTimeout(h.timer); h.reject(err); }
    handlers.clear();
  }

  function send(obj) {
    if (closed) throw new Error('WebSocket 已关闭');
    const data = Buffer.from(JSON.stringify(obj), 'utf8');
    const len = data.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x81, 0x80 | len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81; header[1] = 0x80 | 126; header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x81; header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(len), 2);
    }
    const mask = crypto.randomBytes(4);
    const masked = Buffer.alloc(len);
    for (let i = 0; i < len; i += 1) masked[i] = data[i] ^ mask[i % 4];
    socket.write(Buffer.concat([header, mask, masked]));
  }

  return {
    request(method, params = {}, timeoutMs = 30000) {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          handlers.delete(id);
          reject(new Error(`CDP ${method} 超时（${timeoutMs}ms）`));
        }, timeoutMs);
        handlers.set(id, { resolve, reject, timer });
        try { send({ id, method, params }); } catch (e) { clearTimeout(timer); handlers.delete(id); reject(e); }
      });
    },
    close() { try { socket.destroy(); } catch { /* ignore */ } },
    get isClosed() { return closed; },
  };
}

/* ==========================================================================
 * 浏览器管理
 * ======================================================================== */

const BROWSER_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

function findBrowser() {
  for (const p of BROWSER_CANDIDATES) {
    try { if (fs.existsSync(p)) return p; } catch { /* ignore */ }
  }
  return null;
}

/**
 * 请求 CDP 的 HTTP 端点并解析 JSON。
 *
 * 【必须支持 method】/json/new 只接受 PUT —— 用 GET 会返回一段纯文本
 * 「Using unsafe HTTP verb GET to invoke /json/new...」，JSON.parse 立刻炸。
 * 初版没传 method，导致三张图全失败（已修正）。
 */
function httpJson(url, { method = 'GET', timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method,
      timeout: timeoutMs,
    }, (res) => {
      let s = '';
      res.on('data', (c) => { s += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(s)); }
        catch (e) {
          // 把服务端原文带进错误，便于定位（初版只说 JSON 解析失败，看不出是 GET 用错）
          reject(new Error(`JSON 解析失败（HTTP ${res.statusCode}）：${s.slice(0, 120)}`));
        }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('请求超时')); });
    req.on('error', reject);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launchBrowser({ exe, userDataDir, headed }) {
  const port = 9500 + Math.floor(Math.random() * 400);
  const args = [
    headed ? '' : '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--hide-scrollbars',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    // 窗口尺寸取「所有状态里的最大视口」，具体每个状态再靠
    // Emulation.setDeviceMetricsOverride 覆盖 —— 避免窄屏状态被小窗口裁切
    `--window-size=${Math.max(...STATES.map((st) => (st.viewport || CONFIG.viewport).width))},${Math.max(...STATES.map((st) => (st.viewport || CONFIG.viewport).height))}`,
    'about:blank',
  ].filter(Boolean);

  const proc = spawn(exe, args, { stdio: 'ignore', detached: false });

  // 等调试端口就绪
  const deadline = Date.now() + 20000;
  let ver = null;
  while (Date.now() < deadline) {
    try {
      ver = await httpJson(`http://127.0.0.1:${port}/json/version`, { timeoutMs: 1500 });
      if (ver && ver.webSocketDebuggerUrl) break;
    } catch { /* 还没起来 */ }
    await sleep(250);
  }
  if (!ver || !ver.webSocketDebuggerUrl) {
    try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    throw new Error('浏览器调试端口未就绪（20s 超时）');
  }
  return { proc, port, version: ver };
}

/* ==========================================================================
 * 单张截图
 * ======================================================================== */

async function captureState({ browserPort, state, token }) {
  const t0 = Date.now();
  // 按状态取视口与等待时间，缺省回落到全局配置
  const vp = state.viewport || CONFIG.viewport;
  const settle = Number.isFinite(state.settleMs) ? state.settleMs : CONFIG.settleMs;

  // 新建一个空白页，避免复用带脏 localStorage 的页面。
  // 【只用 PUT】这是 CDP 的硬性要求，GET 会返回纯文本警告而非 JSON。
  const target = await httpJson(
    `http://127.0.0.1:${browserPort}/json/new?about:blank`,
    { method: 'PUT' },
  );

  const ws = await wsConnect(target.webSocketDebuggerUrl);
  try {
    await ws.request('Page.enable');
    await ws.request('Runtime.enable');
    await ws.request('Emulation.setDeviceMetricsOverride', {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: 1,
      // 窄屏按移动端语义渲染（影响媒体查询与触控假设）
      mobile: vp.width <= 600,
    }).catch(() => { /* 非致命 */ });

    const url = CONFIG.baseUrl + state.path;

    // 1) 先导航到同源空白，清空 localStorage，再进目标页
    //
    // 【为什么必须清】localStorage 是**按源共享**的，新建标签页不会隔离。
    // 实测踩过：lock-toast（已注入 token）之后的 mobile-guest-home 本该是
    // 未登录态，却因 token 残留而带着登录态渲染 —— 截图看起来"成功"，
    // 内容却是错的（底部导航本应在未登录时隐藏，却出现了）。
    // 清空后再按 state.loggedIn 决定是否重新注入。
    await ws.request('Page.navigate', { url: CONFIG.baseUrl + '/favicon.svg' }, CONFIG.navTimeoutMs);
    await sleep(150);
    await ws.request('Runtime.evaluate', {
      expression: `(function(){ try { localStorage.clear(); sessionStorage.clear(); return 'ok'; } catch(e){ return 'fail:'+e.message; } })()`,
      returnByValue: true,
    });

    // 2) 导航到目标页
    await ws.request('Page.navigate', { url }, CONFIG.navTimeoutMs);
    await sleep(settle);

    // 3) 已登录态：注入 token 后【重新导航】，而不是 reload
    //
    // 【为什么不用 Page.reload】实测发现 reload 之后页面仍是访客态
    // （#app 内容 2045 字节，与未登录时完全一致，md5 都相同）。
    // 推测是 hash 路由下 reload 不触发完整重初始化。
    // 改为再走一次 Page.navigate 到同一 URL，让前端从 route 重新引导。
    if (state.loggedIn) {
      if (!token) throw new Error('已登录态需要 token，但未取得');
      const setRes = await ws.request('Runtime.evaluate', {
        expression: `(function(){ try { localStorage.setItem('ops_token', ${JSON.stringify(token)}); return 'ok'; } catch(e){ return 'fail:'+e.message; } })()`,
        returnByValue: true,
      });
      const v = setRes && setRes.result && setRes.result.value;
      if (v !== 'ok') throw new Error('token 注入失败：' + v);

      // 先回 about:blank 清掉当前 SPA 状态，再导航回目标地址
      await ws.request('Page.navigate', { url: 'about:blank' }, CONFIG.navTimeoutMs);
      await sleep(200);
      await ws.request('Page.navigate', { url }, CONFIG.navTimeoutMs);
      await sleep(settle);
    }

    // 4) 状态注入（可选）：执行该状态自定义的 JS
    //
    // 【为什么需要这一步】有些界面状态不是「导航到某个 URL」能达到的，
    // 比如账号锁定提示（toast）。它只在表单提交失败时出现、3.2 秒后消失。
    // 靠真实提交要消耗一个账号锁 15 分钟，且时序难控。
    // 这里直接调前端暴露的 OPS.toast() 渲染，验证「样式是否按设计呈现」；
    // 链路正确性由 tests/test_login_lock_ui_v2.mjs 的 22 项单测保证。
    if (state.inject) {
      const inj = await ws.request('Runtime.evaluate', {
        expression: state.inject,
        returnByValue: true,
        awaitPromise: true,
      });
      const v = inj && inj.result && inj.result.value;
      if (v !== 'ok') throw new Error(`状态注入失败（${state.key}）：${v}`);
      // toast 这类元素在注入后才会出现，给它一点渲染时间
      await sleep(Number.isFinite(state.settleMs) ? state.settleMs : 300);
    }

    // 5) 校验页面至少渲染出内容（防止截到空白页却报成功）
    const probe = await ws.request('Runtime.evaluate', {
      expression: `(function(){
        const app = document.getElementById('app');
        return JSON.stringify({
          title: document.title,
          appLen: app ? app.innerHTML.length : 0,
          token: (function(){ try { return !!(localStorage.getItem('ops_token')||''); } catch(e){ return false; } })(),
          hasLoginBtn: /登录/.test(document.body.innerText || ''),
        });
      })()`,
      returnByValue: true,
    });
    const info = JSON.parse(probe.result.value);
    if (!info.appLen) throw new Error('页面未渲染出内容（#app 为空）');

    // 【状态一致性断言】未登录态不允许残留 token
    // 曾有缺陷：localStorage 跨状态共享，导致「未登录首页」实际带着前一个
    // 状态注入的 token 渲染（底栏本应隐藏却出现）。截图看似成功、内容却是错的。
    // 这里把它变成硬失败，而不是靠人眼发现。
    if (state.loggedIn && !info.token) {
      throw new Error('已登录态但页面无 token —— 注入未生效');
    }
    if (!state.loggedIn && info.token) {
      throw new Error('未登录态但页面残留 token —— 状态隔离失败');
    }

    // 【状态一致性断言】未登录态不允许残留 token
    // 曾有缺陷：localStorage 跨状态共享，导致「未登录首页」实际带着前一个
    // 状态注入的 token 渲染（底栏本应隐藏却出现）。截图看似成功、内容却是错的。
    // 这里把它变成硬失败，而不是靠人眼发现。
    if (state.loggedIn && !info.token) {
      throw new Error('已登录态但页面无 token —— 注入未生效');
    }
    if (!state.loggedIn && info.token) {
      throw new Error('未登录态但页面残留 token —— 状态隔离失败');
    }

    // 6) 截图
    const shot = await ws.request('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, 30000);
    const buf = Buffer.from(shot.data, 'base64');
    if (buf.length < 5000) throw new Error(`截图过小（${buf.length} bytes），可能渲染异常`);

    return {
      buffer: buf,
      info,
      durationMs: Date.now() - t0,
    };
  } finally {
    ws.close();
    // 关闭该标签页
    await httpJson(`http://127.0.0.1:${browserPort}/json/close/${target.id}`).catch(() => {});
  }
}

/* ==========================================================================
 * 主流程
 * ======================================================================== */

async function fetchAdminToken() {
  const body = JSON.stringify({
    username: CONFIG.admin.username,
    password: CONFIG.admin.password,
  });
  const res = await fetch(CONFIG.baseUrl + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  const j = await res.json();
  if (!res.ok || !j.ok) {
    throw new Error(`管理员登录失败：HTTP ${res.status} ${j.errCode || ''} ${j.message || ''}`);
  }
  return j.data.token;
}

async function healthCheck() {
  try {
    const r = await fetch(CONFIG.baseUrl + '/api/health', { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return { ok: false, reason: `HTTP ${r.status}` };
    const j = await r.json();
    return { ok: j.ok === true, reason: j.data && j.data.status };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

/** 从 shared/seed.js 读取管理员口令（避免硬编码在脚本里） */
function readSeedAdminPassword() {
  try {
    const src = fs.readFileSync(path.join(ROOT, 'shared', 'seed.js'), 'utf8');
    const m = src.match(/const\s+ADMIN_[A-Z]*WORD\s*=\s*['"]([^'"]+)['"]/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

async function main() {
  const startedAt = new Date();
  const stamp = startedAt.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = path.join(CONFIG.outRoot, stamp);

  const result = {
    startedAt: startedAt.toISOString(),
    baseUrl: CONFIG.baseUrl,
    viewport: CONFIG.viewport,
    outDir,
    states: [],
    summary: { total: 0, ok: 0, failed: 0 },
  };

  const log = (...a) => console.log(...a);

  log('='.repeat(66));
  log('三态界面截图');
  log('='.repeat(66));
  log(`  服务地址 : ${CONFIG.baseUrl}`);
  log(`  视口     : ${CONFIG.viewport.width}×${CONFIG.viewport.height}`);
  log(`  输出目录 : ${outDir}`);
  log();

  // ---- 前置检查 ----
  const health = await healthCheck();
  if (!health.ok) {
    log(`✗ 服务不可用：${health.reason}`);
    log('  请先启动：node server/index.js');
    process.exit(2);
  }
  log(`✓ 服务在线（${health.reason}）`);

  CONFIG.admin.password = process.env.SCREENSHOT_ADMIN_PASSWORD || readSeedAdminPassword();
  if (!CONFIG.admin.password) {
    log('✗ 无法确定管理员口令');
    log('  请设置环境变量 SCREENSHOT_ADMIN_PASSWORD，或确认 shared/seed.js 中 ADMIN 口令存在');
    process.exit(2);
  }

  const exe = findBrowser();
  if (!exe) {
    log('✗ 未找到 Edge / Chrome');
    process.exit(2);
  }
  log(`✓ 浏览器：${path.basename(exe)}`);

  // ---- 取 token（只有需要已登录态时才必须） ----
  const targets = onlyKeys ? STATES.filter((s) => onlyKeys.includes(s.key)) : STATES;
  if (!targets.length) {
    log(`✗ --only 没有匹配到任何状态。可选：${STATES.map((s) => s.key).join(', ')}`);
    process.exit(2);
  }

  let token = null;
  if (targets.some((s) => s.loggedIn)) {
    try {
      token = await fetchAdminToken();
      log('✓ 已取得管理员 token');
    } catch (e) {
      log(`✗ ${e.message}`);
      // 已登录态的图会失败，但访客态仍可继续
    }
  }

  fs.mkdirSync(outDir, { recursive: true });

  const userDataDir = path.join(outDir, '_browser-profile');
  let browser = null;

  try {
    browser = await launchBrowser({ exe, userDataDir, headed: hasFlag('headed') });
    log(`✓ 浏览器已启动（调试端口 ${browser.port}）`);
    log();

    for (const state of targets) {
      const rec = {
        key: state.key,
        file: state.file,
        desc: state.desc,
        path: state.path,
        status: 'pending',
        attempts: 0,
        durationMs: 0,
        error: null,
        pageInfo: null,
      };
      result.summary.total += 1;

      let lastErr = null;
      for (let attempt = 0; attempt <= CONFIG.retries; attempt += 1) {
        rec.attempts = attempt + 1;
        try {
          const r = await captureState({ browserPort: browser.port, state, token });
          fs.writeFileSync(path.join(outDir, state.file), r.buffer);
          rec.status = 'ok';
          rec.durationMs = r.durationMs;
          rec.pageInfo = r.info;
          rec.error = null;
          lastErr = null;
          log(`  ✓ ${state.file}  ${state.desc}（${r.durationMs}ms，${(r.buffer.length / 1024).toFixed(0)} KB）`);
          break;
        } catch (e) {
          lastErr = e;
          rec.error = e.message;
          if (attempt < CONFIG.retries) {
            const wait = CONFIG.retryBackoffMs * (2 ** attempt);
            log(`  … ${state.key} 第 ${attempt + 1} 次失败（${e.message}），${wait}ms 后重试`);
            await sleep(wait);
          }
        }
      }

      if (lastErr) {
        rec.status = 'failed';
        result.summary.failed += 1;
        log(`  ✗ ${state.file}  ${state.desc} —— ${lastErr.message}`);
      } else {
        result.summary.ok += 1;
      }
      result.states.push(rec);
    }
  } catch (e) {
    log();
    log(`✗ 浏览器阶段失败：${e.message}`);
    result.fatal = e.message;
  } finally {
    if (browser) {
      try { browser.proc.kill('SIGKILL'); } catch { /* ignore */ }
    }
    // 清理浏览器 profile（体积大且无保留价值；失败不影响结果）
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  // ---- 写结果 ----
  result.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(outDir, '_result.json'), JSON.stringify(result, null, 2));

  // latest：复制一份便于固定路径引用
  try {
    const latestDir = path.join(CONFIG.outRoot, 'latest');
    fs.rmSync(latestDir, { recursive: true, force: true });
    fs.mkdirSync(latestDir, { recursive: true });
    for (const s of result.states) {
      if (s.status === 'ok') {
        fs.copyFileSync(path.join(outDir, s.file), path.join(latestDir, s.file));
      }
    }
    fs.copyFileSync(path.join(outDir, '_result.json'), path.join(latestDir, '_result.json'));
  } catch (e) {
    log(`  … latest 目录更新失败（不影响主结果）：${e.message}`);
  }

  // ---- 汇总 ----
  log();
  log('-'.repeat(66));
  log(`完成：${result.summary.ok}/${result.summary.total} 成功，${result.summary.failed} 失败`);
  log(`输出：${outDir}`);
  log(`结果：${path.join(outDir, '_result.json')}`);
  log('='.repeat(66));

  if (result.summary.failed > 0 || result.fatal) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error('未捕获异常：', e);
  process.exit(2);
});
