/**
 * 屏 20 / 屏 47 时间渲染 · 注入法补验
 *
 * 为什么还要这一步
 * ----------------
 * 上一步 verify_s20_s47_local_time.mjs 用的是**真实演示数据**，结果：
 *   · 屏 20 completedAt 全为空 → 只验到「—（未竣工）」空态；
 *   · 屏 47 contracts = 0     → 只验到空态。
 * 也就是说「时间戳到底有没有按本地时区渲染」这条**核心分支根本没被覆盖**。
 *
 * 本脚本用拦截 fetch 的方式（不改库、不写数据）给页面喂**构造的**时间戳，
 * 让 renderS20 / 屏 47 签署区真的走到渲染分支，再断言页面文本。
 * 构造值刻意选在**跨日边界**（UTC 16:30 → 本地次日 00:30），
 * 因为那是旧代码最容易错一天的区间。
 *
 * 用法：node scripts/verify_s20_s47_inject.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.S22_BASE || 'http://127.0.0.1:4174';
const PORT = 9337;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 构造值：UTC 2026-12-06T16:30Z */
const FIXTURE_UTC = '2026-12-06T16:30:00.000Z';
const pad = (n) => String(n).padStart(2, '0');
const d = new Date(FIXTURE_UTC);
const EXPECT_LOCAL_DT = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const EXPECT_LOCAL_DATE = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const UTC_DATE = FIXTURE_UTC.slice(0, 10);
const UTC_DT = FIXTURE_UTC.slice(0, 16).replace('T', ' ');

async function pageTarget() {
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
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  const ready = new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  const send = (method, params) => new Promise((resolve, reject) => {
    id += 1;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      const desc = (d.exception && (d.exception.description || d.exception.value)) || d.text || 'eval error';
      throw new Error(String(desc).slice(0, 500));
    }
    return r.result.value;
  };
  return { ready, send, evaluate, close: () => ws.close() };
}

let fails = 0;
const check = (cond, msg, extra) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${cond ? '' : '  → ' + (extra ?? '')}`);
  if (!cond) fails += 1;
};

let browser = null;
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 's2047inj_'));

try {
  browser = spawn(EDGE, [
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${userDir}`,
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', 'about:blank',
  ], { stdio: 'ignore' });

  const target = await pageTarget();
  const cdp = connect(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  await cdp.send('Page.navigate', { url: `${BASE}/v2/index.html` });
  await sleep(1000);

  // 登录拿真 token，然后把 fetch 拦截器装到页面里
  const token = await cdp.evaluate(`(async () => {
    const lg = await fetch('/api/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: ${JSON.stringify(ADMIN_PASSWORD)} })
    }).then(r => r.json());
    localStorage.setItem('ops_token', lg.data.token);
    return lg.data.token;
  })()`);

  console.log(`时区偏移：UTC${new Date().getTimezoneOffset() <= 0 ? '+' : '-'}${Math.abs(new Date().getTimezoneOffset()) / 60}`);
  console.log(`构造值   ：UTC ${FIXTURE_UTC}`);
  console.log(`本地期望 ：${EXPECT_LOCAL_DT}（日期 ${EXPECT_LOCAL_DATE}）`);
  console.log(`旧代码会 ：${UTC_DT}（日期 ${UTC_DATE}）← 若页面出现这个，说明没修`);
  console.log('');

  // 安装 fetch 拦截：只改时间字段，其余原样透传（不改库、不写数据）
  // 【注意】拦截器用字符串拼接 + 普通函数体，避免模板字符串与正则反斜杠嵌套踩坑
  const interceptor = '(() => {'
    + 'var FIX = ' + JSON.stringify(FIXTURE_UTC) + ';'
    + 'var orig = window.fetch;'
    + 'window.fetch = async function (input, init) {'
    + '  var res = await orig.call(this, input, init);'
    + '  var url = typeof input === "string" ? input : (input && input.url) || "";'
    // 屏 20 的组数据来自 loadMyGroups() → /api/groups（v1 分页），不是 /api/v2/groups
    + '  var hitGroup = /\\/api\\/groups(\\?|$)/.test(url) || /\\/api\\/v2\\/groups\\//.test(url);'
    + '  var hitContract = /\\/api\\/flow\\/contracts/.test(url);'
    + '  if (!hitGroup && !hitContract) return res;'
    + '  var json;'
    + '  try { json = await res.clone().json(); } catch (e) { return res; }'
    + '  var seen = new WeakSet();'
    + '  var walk = function (o) {'
    + '    if (!o || typeof o !== "object") return;'
    + '    if (seen.has(o)) return;'
    + '    seen.add(o);'
    + '    if (Array.isArray(o)) { o.forEach(walk); return; }'
    + '    for (var k in o) {'
    + '      if (!Object.prototype.hasOwnProperty.call(o, k)) continue;'
    + '      if (k === "completedAt" || k === "signedAt") o[k] = FIX;'
    + '      else walk(o[k]);'
    + '    }'
    + '  };'
    + '  walk(json);'
    + '  if (hitContract && json && json.data) {'
    + '    var rows = Array.isArray(json.data) ? json.data : (json.data.items || null);'
    + '    if (rows && rows.length === 0) {'
    + '      var fake = { id: "ctr-inj-001", projectId: "PG-001", type: "material_contract",'
    + '        title: "[注入验证] 材料采购合同", status: "SIGNED", version: "v1",'
    + '        createdAt: FIX, signedAt: FIX, isFullySigned: true,'
    + '        signatures: ['
    + '          { role: "OWNER", roleLabel: "业主", signerName: "注入业主", signedAt: FIX, signatureFileId: null },'
    + '          { role: "SUPPLIER", roleLabel: "材料供应", signerName: "注入供应商", signedAt: FIX, signatureFileId: null }'
    + '        ], fileIds: [] };'
    + '      rows.push(fake);'
    + '    }'
    + '  }'
    + '  return new Response(JSON.stringify(json), { status: res.status, headers: { "content-type": "application/json" } });'
    + '};'
    + 'return "ok";'
    + '})()';
  await cdp.evaluate(interceptor);

  /* ---------- 屏 20：completedAt 走 fmtLocalDT ---------- */
  console.log('=== 屏 20 · 注入 completedAt 后验渲染 ===');
  await cdp.send('Page.navigate', { url: `${BASE}/v2/index.html#/s20` });
  await sleep(2000);

  const s20 = await cdp.evaluate(`(() => {
    const sec = document.querySelector('.unit[data-screen="20"]');
    if (!sec) return null;
    const e = sec.querySelector('[data-ov="s20-completed"]');
    return { completed: e ? e.textContent.trim() : null, text: sec.innerText };
  })()`);

  check(!!s20, '屏 20 已渲染');
  if (s20) {
    const got = s20.completed || '';
    const isLocal = got.includes(EXPECT_LOCAL_DT);
    const isUtc = got.includes(UTC_DT);
    check(isLocal, `屏 20 竣工时间按本地渲染：期望含「${EXPECT_LOCAL_DT}」，实际「${got}」`, got);
    check(!isUtc || got === '', `屏 20 竣工时间未停留在 UTC「${UTC_DT}」`, got);
    if (EXPECT_LOCAL_DATE !== UTC_DATE) {
      check(got.includes(EXPECT_LOCAL_DATE), `屏 20 竣工日期为 ${EXPECT_LOCAL_DATE}（跨日已修正，不是 ${UTC_DATE}）`, got);
    }
    console.log(`       实际显示：${got}`);
  }

  /* ---------- 屏 47：signatures[].signedAt 走 fmtLocalDT ---------- */
  console.log('');
  console.log('=== 屏 47 · 注入已签合同后验渲染 ===');
  await cdp.send('Page.navigate', { url: `${BASE}/v2/index.html#/s47` });
  await sleep(2500);

  const s47 = await cdp.evaluate(`(() => {
    const sec = document.querySelector('.unit[data-screen="47"]');
    if (!sec) return null;
    const g = (k) => { const e = sec.querySelector('[data-ov="' + k + '"]'); return e ? e.textContent.trim() : null; };
    const signs = sec.querySelector('[data-ov-rows="s47-signs"]');
    const list = sec.querySelector('[data-ov-rows="s47-list"]');
    return {
      sigHead: g('s47-sig-head'),
      listHead: g('s47-list-head'),
      signsText: signs ? signs.innerText : '',
      listText: list ? list.innerText : '',
      text: sec.innerText,
    };
  })()`);

  check(!!s47, '屏 47 已渲染');
  if (s47) {
    const hasLocal = s47.text.includes(EXPECT_LOCAL_DT);
    const hasUtc = s47.text.includes(UTC_DT);
    check(hasLocal, `屏 47 签署时间按本地渲染：期望含「${EXPECT_LOCAL_DT}」`, s47.text.replace(/\n+/g, ' | ').slice(0, 260));
    check(!hasUtc, `屏 47 签署时间未停留在 UTC「${UTC_DT}」`, '页面出现了 UTC 切片');
    if (EXPECT_LOCAL_DATE !== UTC_DATE) {
      check(s47.text.includes(EXPECT_LOCAL_DATE), `屏 47 签署日期为 ${EXPECT_LOCAL_DATE}（跨日已修正）`);
      check(!s47.text.includes(UTC_DATE), `屏 47 未出现旧日期 ${UTC_DATE}`);
    }
    console.log(`       列表卡头：${s47.listHead} ｜ 签署卡头：${s47.sigHead}`);
    console.log(`       签署区文本：${s47.signsText.replace(/\n+/g, ' | ').slice(0, 200)}`);
  }

  cdp.close();
  console.log('');
  console.log(fails === 0 ? '注入实测通过：两屏时间戳均按本地时区渲染' : `注入实测有 ${fails} 项失败`);
  process.exitCode = fails === 0 ? 0 : 1;
} catch (e) {
  console.error('注入实测异常：', e && e.message ? e.message : e);
  process.exitCode = 1;
} finally {
  if (browser) { try { browser.kill(); } catch { /* ignore */ } }
  try { fs.rmSync(userDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
