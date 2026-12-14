#!/usr/bin/env node
/**
 * scripts/shoot_v2_screens_20261208.mjs · 48 屏逐屏截图（无第三方依赖）
 *
 * 【为什么不用 --screenshot】
 * Edge/Chrome 的 --screenshot 参数在 hash 路由下时机不可控：
 * 实测 #/s20 截出来和 #/s01 字节数完全相同（128373），
 * 而 --dump-dom 显示 s20 确实被选中、其余屏带 hidden。
 * 说明截的是 JS 完成前的首帧。该方式无法用于本次验证。
 *
 * 【本脚本做法】
 * 用 Chrome DevTools Protocol（CDP）：
 *   1. 以 --remote-debugging-port 启动 Edge（headless）
 *   2. 连 /json/list 取页面 target
 *   3. 用 Node 22 内置 WebSocket 连 CDP
 *   4. Page.navigate → 等 loadEventFired → 轮询目标屏可见 → Page.captureScreenshot
 * 全程无需 ws / puppeteer / playwright。
 *
 * 【"屏可见"的判定】
 * skeleton.js:121 用 `u.hidden = u !== el` 控制显隐，
 * 所以目标屏的 section 应当没有 hidden 属性，且其余 47 屏都有。
 * 脚本按这个契约判定，而不是只看截图非空——截图非空但拍到错屏是本次
 * 最初踩过的坑。
 *
 * 用法：
 *   node scripts/shoot_v2_screens_20261208.mjs
 *   node scripts/shoot_v2_screens_20261208.mjs --base http://127.0.0.1:4174 --out /tmp/shots
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const args = process.argv.slice(2);
const getArg = (name, dflt) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};

const BASE = getArg('base', 'http://127.0.0.1:4174');
const OUT = getArg('out', path.join(os.tmpdir(), 'v2_screens'));
const TOTAL = 48;
const VIEWPORT = { width: 390, height: 900, deviceScaleFactor: 1 };

/* 用管理员账号，才能访问全部 48 屏（screen_acl 里 ADMIN 是 48/48）。
   口令默认值取自 shared/demo_credentials.mjs（其真源是 shared/seed.js:148），
   可用 --pass 覆盖。 */
const ADMIN_USER = getArg('user', 'admin');
const ADMIN_PASS = getArg('pass', ADMIN_PASSWORD);

/* Edge 路径：本机只有 Edge，没有 Chrome */
const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];
const browserExe = EDGE_CANDIDATES.find((p) => fs.existsSync(p));
if (!browserExe) {
  console.error('找不到浏览器可执行文件');
  process.exit(2);
}

fs.mkdirSync(OUT, { recursive: true });

const PORT = 9500 + Math.floor(Math.random() * 400);
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge_cdp_'));

const proc = spawn(browserExe, [
  '--headless=new',
  '--disable-gpu',
  '--no-sandbox',
  '--no-first-run',
  '--disable-extensions',
  '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${userDataDir}`,
  `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForCdp() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (r.ok) return await r.json();
    } catch { /* 还没起 */ }
    await sleep(250);
  }
  throw new Error('CDP 未在 15s 内就绪');
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      } else if (msg.method) {
        const ls = this.listeners.get(msg.method) || [];
        ls.forEach((fn) => fn(msg.params));
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  once(method, timeoutMs = 15000) {
    return new Promise((resolve) => {
      const arr = this.listeners.get(method) || [];
      const fn = (p) => {
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
        resolve(p);
      };
      arr.push(fn);
      this.listeners.set(method, arr);
      setTimeout(() => {
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      }, timeoutMs);
    });
  }
  on(method, fn) {
    const arr = this.listeners.get(method) || [];
    arr.push(fn);
    this.listeners.set(method, arr);
  }
}

/* 在页面里求值 */
async function evaluate(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true,
  });
  if (r.exceptionDetails) throw new Error('evaluate 失败: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result.value;
}

async function main() {
  const version = await waitForCdp();
  console.log(`浏览器: ${version.Browser}`);

  /* 新建一个 target */
  const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  const cdp = new Cdp(ws);

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: VIEWPORT.width, height: VIEWPORT.height,
    deviceScaleFactor: VIEWPORT.deviceScaleFactor, mobile: true,
  });

  /* 控制台错误收集：每屏重置 */
  let consoleErrors = [];
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') {
      consoleErrors.push((p.args || []).map((a) => a.value ?? a.description ?? a.type).join(' '));
    }
  });
  cdp.on('Runtime.exceptionThrown', (p) => {
    consoleErrors.push('EXCEPTION: ' + (p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || ''));
  });

  const results = [];

  /*
   * 前置登录（必须）。
   *
   * 不登录直接访问业务屏是打不开的：api.js:54 的 goLogin() 在收到 401 时
   * 会把 location.hash 打回 #/s01。最初版本的脚本没做登录，
   * 结果 48 屏全部拍到登录页，还误以为是路由缺陷 —— 其实是鉴权在正常工作。
   *
   * 登录走真实 HTTP（POST /api/auth/login），拿到 token 后写入
   * localStorage['ops_token']（api.js:13 的 TOKEN_KEY），再逐屏访问。
   */
  const loginRes = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS }),
  });
  const loginJson = await loginRes.json();
  const token = loginJson?.data?.token;
  if (!token) {
    throw new Error('登录失败，无法进行逐屏验证：' + JSON.stringify(loginJson).slice(0, 300));
  }
  console.log(`登录成功（${ADMIN_USER}），token 长度 ${token.length}`);

  /* 首次导航：真正加载一次页面 */
  {
    const loaded = cdp.once('Page.loadEventFired', 20000);
    await cdp.send('Page.navigate', { url: `${BASE}/v2/index.html#/s01` });
    await loaded;
  }

  /* token 必须在同一源下写入，页面加载完才有 localStorage */
  await evaluate(cdp, `(() => { localStorage.setItem('ops_token', ${JSON.stringify(token)}); return true; })()`);

  /* 重新加载，让前端以已登录状态启动 */
  {
    const loaded = cdp.once('Page.loadEventFired', 20000);
    await cdp.send('Page.reload', {});
    await loaded;
  }
  const afterLogin = await evaluate(cdp, `localStorage.getItem('ops_token') ? 'ok' : 'missing'`);
  console.log(`token 注入结果: ${afterLogin}`);

  for (let n = 1; n <= TOTAL; n++) {
    const no = String(n).padStart(2, '0');
    consoleErrors = [];

    /*
     * 后续屏用 location.hash 切换，不用 Page.navigate。
     * 原因：同 URL 仅 hash 不同时浏览器不重载文档，
     * loadEventFired 永远不来 —— 起初的版本因此卡在 s02 不动。
     * hash 变化会触发 hashchange，skeleton.js 的 go()/render() 据此换屏。
     */
    if (n > 1) {
      await evaluate(cdp, `(() => { window.location.hash = '#/s${no}'; return window.location.hash; })()`);
    }

    /* 等目标屏可见 + 其余隐藏。轮询而非死等，避免慢屏误判 */
    let state = null;
    for (let i = 0; i < 80; i++) {
      state = await evaluate(cdp, `(() => {
        const units = Array.from(document.querySelectorAll('section.unit'));
        const target = document.getElementById('s${no}');
        if (!units.length) return { ready: false, reason: 'no-units' };
        if (!target) return { ready: false, reason: 'no-target', count: units.length };
        const visible = units.filter(u => !u.hidden && getComputedStyle(u).display !== 'none');
        const titleEl = target.querySelector('.unit-title');
        const roleEl = target.querySelector('.unit-role');
        const noEl = target.querySelector('.unit-no');
        /* 加载中占位：skeleton.js 用 <span class="ph-load">加载中…</span> 表示数据未到。
           注意 ph-load 同时也是一个普通样式类（:1503 用它渲染「待审核」「项目组总数」），
           所以不能只看类名是否存在 —— 必须看文本是否含「加载中」。
           只看类名会把 20+ 屏误判为永远在加载。 */
        const pending = Array.from(target.querySelectorAll('.ph-load'))
          .filter((s) => (s.textContent || '').includes('加载中')).length;
        return {
          ready: !target.hidden && visible.length === 1 && visible[0].id === 's${no}' && pending === 0,
          count: units.length,
          visibleCount: visible.length,
          visibleId: visible[0] ? visible[0].id : null,
          targetHidden: !!target.hidden,
          pending,
          hash: window.location.hash,
          title: titleEl ? titleEl.textContent.trim() : '',
          role: roleEl ? roleEl.textContent.trim() : '',
          unitNo: noEl ? noEl.textContent.trim() : '',
          textLen: (target.innerText || '').trim().length,
          bodyH: document.body.scrollHeight,
        };
      })()`);
      if (state && state.ready) break;
      await sleep(150);
    }

    /* 状态就绪后再稳一拍，避免末帧仍在重绘 */
    await sleep(200);

    /* 截图 */
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = path.join(OUT, `s${no}.png`);
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));

    /*
     * 截图后复核一次状态。若文本量已变化，说明截图瞬间页面还在更新，
     * 记录 stable=false 供汇总时提示，而不是把这种半成品当成正常结果。
     */
    const recheck = await evaluate(cdp, `(() => {
      const t = document.getElementById('s${no}');
      if (!t) return { textLen: -1, pending: -1 };
      const pending = Array.from(t.querySelectorAll('.ph-load'))
        .filter(s => (s.textContent || '').includes('加载中')).length;
      return { textLen: (t.innerText || '').trim().length, pending };
    })()`);
    const stable = recheck.textLen === state.textLen && recheck.pending === 0;
    if (!stable) {
      state.textLen = recheck.textLen;
      state.pending = recheck.pending;
    }

    const size = fs.statSync(file).size;
    results.push({
      no, file, size,
      ready: !!state?.ready,
      stable,
      pending: state?.pending ?? -1,
      visibleId: state?.visibleId ?? null,
      visibleCount: state?.visibleCount ?? -1,
      targetHidden: state?.targetHidden ?? null,
      unitCount: state?.count ?? 0,
      unitNo: state?.unitNo ?? '',
      title: state?.title ?? '',
      role: state?.role ?? '',
      textLen: state?.textLen ?? 0,
      consoleErrors: [...consoleErrors],
    });

    const flag = state?.ready ? (stable ? 'OK  ' : 'WARN') : 'BAD ';
    console.log(`${flag}s${no}  ${String(size).padStart(7)}B  ${state?.visibleId ?? '?'}  text=${String(state?.textLen).padStart(5)}  ${state?.title?.slice(0, 24) ?? ''}${consoleErrors.length ? '  [err ' + consoleErrors.length + ']' : ''}${!stable ? '  [unstable]' : ''}`);
  }

  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(results, null, 2));
  console.log(`\n截图输出: ${OUT}`);
  console.log(`报告: ${path.join(OUT, 'report.json')}`);

  /* 汇总 */
  const bad = results.filter((r) => !r.ready);
  const errs = results.filter((r) => r.consoleErrors.length);
  const thin = results.filter((r) => r.textLen < 40);
  const unstable = results.filter((r) => !r.stable);
  console.log(`\n=== 汇总 ===`);
  console.log(`总计 ${results.length}｜路由未就绪 ${bad.length}｜有控制台错误 ${errs.length}｜文本过少(<40字) ${thin.length}｜截图瞬时不稳定 ${unstable.length}`);
  if (bad.length) console.log('未就绪: ' + bad.map((r) => `s${r.no}(visible=${r.visibleId},count=${r.visibleCount})`).join(', '));
  if (errs.length) console.log('控制台错误: ' + errs.map((r) => `s${r.no}×${r.consoleErrors.length}`).join(', '));
  if (thin.length) console.log('文本过少: ' + thin.map((r) => `s${r.no}(${r.textLen})`).join(', '));
  if (unstable.length) console.log('截图时仍在更新: ' + unstable.map((r) => `s${r.no}`).join(', '));

  ws.close();
  proc.kill();
  await sleep(500);
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
}

main().catch((e) => {
  console.error('失败:', e.message);
  try { proc.kill(); } catch { /* ignore */ }
  process.exit(1);
});
