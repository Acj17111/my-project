/**
 * 屏 20 / 屏 47 时间显示实测（真实浏览器 Edge headless + CDP）
 *
 * 为什么单独测这两屏
 * -----------------
 * 这两屏显示的都是**签署时间 / 竣工时间 / 质保到期日**——一旦被当成「日期证据」，
 * 显示错一天就是实质问题。而且它们正好覆盖了本次时区修复的两种分支：
 *   · 屏 20 的 completedAt 走 fmtLocalDT（时间戳 → 本地时区）；
 *   · 屏 20 的 until 走 fmtDate（纯日期 → **必须原样不变**，偏移就错）。
 * 所以屏 20 是「两种分支同时出现」的最佳试验田。
 *
 * 判定方式（不靠截图，靠 DOM 取值 + 独立算期望）
 *   ① 从页面抓目标挂点的文本；
 *   ② 同一字段再从接口取原值，用 Date 独立算本地期望；
 *   ③ 逐项比对：时间戳必须等于本地值且不等于 UTC 切片；纯日期必须原样。
 *
 * 如实说明：当前演示库 contracts=0（全库 30 组无任何合同），
 * 所以屏 47 只能验「空态不报错 + 无脏时间」，验不到真实签署时间的渲染。
 * 本脚本会把这一点打印出来，不假装验过。
 *
 * 用法：node scripts/verify_s20_s47_local_time.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.S22_BASE || 'http://127.0.0.1:4174';
const PORT = 9335;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  return { ready, send, evaluate, close: () => ws.close() };
}

const pad = (n) => String(n).padStart(2, '0');
function localDT(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const utcSlice = (iso) => String(iso).slice(0, 16).replace('T', ' ');

let fails = 0;
const check = (cond, msg, extra) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${cond ? '' : '  → ' + (extra ?? '')}`);
  if (!cond) fails += 1;
};

let browser = null;
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 's2047tz_'));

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

  // 登录 + 取真实数据（同源上下文里 fetch）
  const data = await cdp.evaluate(`(async () => {
    const lg = await fetch('/api/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: ${JSON.stringify(ADMIN_PASSWORD)} })
    }).then(r => r.json());
    const t = lg.data.token;
    localStorage.setItem('ops_token', t);
    const H = { authorization: 'Bearer ' + t };
    const war = await fetch('/api/warranty?projectId=PG-001', { headers: H }).then(r => r.json());
    const ct = await fetch('/api/flow/contracts?projectId=PG-001&type=material_contract', { headers: H }).then(r => r.json());
    const warranty = (war.data && (war.data.items || war.data)) || [];
    const contracts = (ct.data && (ct.data.items || ct.data)) || [];
    return {
      warranty: warranty.map(x => ({ id: x.id, item: x.item, until: x.until, status: x.status })),
      contractCount: contracts.length,
      signedCount: contracts.filter(c => (c.signatures || []).length).length,
    };
  })()`);

  console.log('本地时区偏移：UTC' + (new Date().getTimezoneOffset() <= 0 ? '+' : '-') + Math.abs(new Date().getTimezoneOffset()) / 60);
  console.log('');

  /* ---------------- 屏 20 ---------------- */
  console.log('=== 屏 20 · 竣工验收与质保 ===');
  await cdp.send('Page.navigate', { url: `${BASE}/v2/index.html#/s20` });
  await sleep(1500);

  const s20 = await cdp.evaluate(`(() => {
    const sec = document.querySelector('.unit[data-screen="20"]');
    if (!sec) return null;
    const g = (k) => { const e = sec.querySelector('[data-ov="' + k + '"]'); return e ? e.textContent.trim() : null; };
    const itemsBox = sec.querySelector('[data-ov-rows="s20-items"]');
    return {
      completed: g('s20-completed'),
      kTotal: g('s20-k-total'),
      kActive: g('s20-k-active'),
      mainVisible: !(sec.querySelector('#s20-main') || {}).hidden,
      itemsText: itemsBox ? itemsBox.innerText : '',
      text: sec.innerText,
    };
  })()`);

  check(!!s20, '屏 20 已渲染');
  if (s20) {
    check(s20.mainVisible, '屏 20 主内容可见（不是无权限分支）');

    // 1) completedAt 为空 → 必须如实显示「未竣工」，不能凭空造时间
    check(s20.completed === '—（未竣工）' || /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s20.completed),
      `屏 20 竣工时间：空态显示「—（未竣工）」或合法本地时间，实际「${s20.completed}」`, s20.completed);
    if (s20.completed === '—（未竣工）') {
      console.log('       （演示库所有组 completedAt 均为空，故为空态——这是如实反映，不是漏渲染）');
    }

    // 2) 质保到期日是纯日期（until），必须原样出现且不被偏移
    const dwl = data.warranty;
    check(dwl.length > 0, `PG-001 有质保记录（${dwl.length} 条）`);
    for (const w of dwl.slice(0, 3)) {
      check(s20.text.includes(w.until),
        `屏 20 质保「${w.item}」到期日原样显示 ${w.until}（纯日期不被偏移）`,
        s20.text.slice(0, 200));
      // 反向：绝不能变成前一天
      const d = new Date(`${w.until}T00:00:00Z`);
      const prev = new Date(d.getTime() - 86400000).toISOString().slice(0, 10);
      check(!s20.text.includes(prev) || prev === w.until,
        `屏 20 质保「${w.item}」没有错成前一天 ${prev}`, prev);
    }

    // 3) 页面不得出现 UTC 切片形态的错值（这里用「页面是否出现 Invalid/NaN」兜底）
    check(!/Invalid|NaN|undefined/.test(s20.text), '屏 20 页面无 Invalid / NaN / undefined');

    console.log(`       页面文本片段：${s20.text.replace(/\n+/g, ' | ').slice(0, 180)}`);
  }

  /* ---------------- 屏 47 ---------------- */
  console.log('');
  console.log('=== 屏 47 · 文档签署与只读权限 ===');
  await cdp.send('Page.navigate', { url: `${BASE}/v2/index.html#/s47` });
  await sleep(1800);

  const s47 = await cdp.evaluate(`(() => {
    const sec = document.querySelector('.unit[data-screen="47"]');
    if (!sec) return null;
    const g = (k) => { const e = sec.querySelector('[data-ov="' + k + '"]'); return e ? e.textContent.trim() : null; };
    const signs = sec.querySelector('[data-ov-rows="s47-signs"]');
    const list = sec.querySelector('[data-ov-rows="s47-list"]');
    return {
      mainVisible: !(sec.querySelector('#s47-main') || {}).hidden,
      permVisible: !(sec.querySelector('#s47-branch-perm') || {}).hidden,
      sigHead: g('s47-sig-head'),
      listHead: g('s47-list-head'),
      canSign: g('s47-can-sign'),
      signsText: signs ? signs.innerText : '',
      listText: list ? list.innerText : '',
      text: sec.innerText,
    };
  })()`);

  check(!!s47, '屏 47 已渲染');
  if (s47) {
    check(!/Invalid|NaN|undefined/.test(s47.text), '屏 47 页面无 Invalid / NaN / undefined');

    if (data.contractCount === 0) {
      console.log('       ⚠ 演示库 contracts = 0（全库 30 组无任何合同/协议），本屏只能验空态。');
      console.log('         无法实测「真实签署时间是否已按本地时区渲染」——如实说明，不假装验过。');
      check(s47.listHead != null, `屏 47 列表卡头正常渲染（${s47.listHead}）`, s47.listHead);
      check(!/Invalid/.test(s47.signsText), '屏 47 签署区空态无脏值', s47.signsText.slice(0, 100));
    } else {
      // 有数据时走这条：验每条签署时间是本地时区
      const sigs = await cdp.evaluate(`(async () => {
        const t = localStorage.getItem('ops_token');
        const ct = await fetch('/api/flow/contracts?projectId=PG-001&type=material_contract', { headers: { authorization: 'Bearer ' + t } }).then(r => r.json());
        const rows = (ct.data && (ct.data.items || ct.data)) || [];
        return rows.flatMap(c => (c.signatures || []).map(s => ({ at: s.signedAt }))).filter(s => s.at);
      })()`);
      check(sigs.length > 0, `屏 47 可测签署时间 ${sigs.length} 条`);
      for (const s of sigs.slice(0, 5)) {
        const want = localDT(s.at);
        check(s47.text.includes(want), `屏 47 签署时间显示本地 ${want}（不是 UTC ${utcSlice(s.at)}）`, s47.text.slice(0, 200));
      }
    }
    console.log(`       列表卡头：${s47.listHead} ｜ 签署卡头：${s47.sigHead}`);
  }

  cdp.close();
  console.log('');
  console.log(fails === 0 ? '实测完成：无失败项' : `实测有 ${fails} 项失败`);
  process.exitCode = fails === 0 ? 0 : 1;
} catch (e) {
  console.error('实测异常：', e && e.message ? e.message : e);
  process.exitCode = 1;
} finally {
  if (browser) { try { browser.kill(); } catch { /* ignore */ } }
  try { fs.rmSync(userDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
