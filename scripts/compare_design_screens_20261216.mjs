#!/usr/bin/env node
/**
 * scripts/compare_design_screens_20261216.mjs
 * ------------------------------------------------------------
 * DESIGN 角色「逐屏比对」脚本：逐屏核对 **菜单准入** 与 **接口实测** 是否符合设计。
 *
 * 为什么要做这个脚本
 * ------------------
 * 「DESIGN 的 403 到底对不对」不能靠读代码猜 —— 本项目踩过 P-1 事故（有人凭读代码
 * 断言「/api/v2/agents 无鉴权」，实际有白名单）。这里把「设计预期」写成可执行的判据
 * （来自公开源码真源，不是手写第二份表），再逐屏实测，逐屏给结论。
 *
 * 设计预期从哪来（三个真源，全部只读，脚本自己重新读，不硬编码）
 * ---------------------------------------------------------------
 *   ① shared/screen_acl.js  canEnterScreen(no,'DESIGN') / screensOf('DESIGN')
 *      → 这一屏 DESIGN「该不该进」（菜单级）。
 *   ② public/v2/index.html 的 `<section data-screen="NN" data-api="…">`
 *      → 这一屏「声明了哪些接口」。
 *   ③ 实测 HTTP：GET /api/v2/meta/my-screens（服务端按登录角色下发的运行时准入，
 *      应与 ① 一致）+ 对每屏声明的 **GET** 接口发请求。
 *
 * 判据（菜单是主判；接口是辅助，只标「值得注意」不做结论）
 * ---------------------------------------------------------
 *   A. 菜单一致性（主判，硬结论）
 *      menu_match = canEnterScreen(no,'DESIGN') === (my-screens 里有没有 no)
 *      不一致 → MENU_MISMATCH：菜单与后端准入漂移（P-1 形态，必须查）
 *
 *   B. 接口实测（辅助，仅在该屏「菜单可进」时才有判定意义）
 *      对每屏声明的 GET 接口发请求：
 *        2xx                    → OK（能访问）
 *        403                    → 记「拒」；当该屏 menu=可进 时标 403_UNDER_GRANTED（值得查）
 *        400/404/409/…          → 非权限结论（缺 projectId/状态前置），记 需前置
 *        0（网络错）             → 记 网络错
 *
 *   C. 屏级结论
 *      MENU_MISMATCH        菜单与准入表不一致（最高优先）
 *      403_UNDER_GRANTED    菜单可进、但该屏声明的 GET 里有 403（可能是 P-1 形态，需核）
 *      OK                   菜单一致，且本屏没有 403-under-granted
 *
 * 用法
 * ----
 *   node scripts/compare_design_screens_20261216.mjs                 # 全部 48 屏
 *   node scripts/compare_design_screens_20261216.mjs --screen 22     # 单屏
 *   node scripts/compare_design_screens_20261216.mjs --range 1-12    # 屏范围
 *   node scripts/compare_design_screens_20261216.mjs --only-diff     # 只列有差异的屏
 *   node scripts/compare_design_screens_20261216.mjs --json          # 机器可读
 *   node scripts/compare_design_screens_20261216.mjs --base=http://127.0.0.1:4174
 *   node scripts/compare_design_screens_20261216.mjs --user=des001 --pass=<口令>
 *
 * 只读约定：只发 GET（且只读源码/只读 my-screens），不写库、不写文件 —— 反复跑结果一致。
 * 退出码：0 = 无 MENU_MISMATCH（允许 403_UNDER_GRANTED 存在，它只是「值得核」）；
 *         1 = 有 MENU_MISMATCH（菜单与后端漂移，真异常）；2 = 跑不起来。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_PASSWORD } from '../shared/demo_credentials.mjs';
import { SCREEN_ACL, canEnterScreen, screensOf } from '../shared/screen_acl.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
/**
 * 取 --name=value 的值；只有 --name 这种开关则返回 true。
 * 同时兼容「--name value」空格写法：只读 process.argv 会报
 * `node: bad option: --screen`（node 自己也要解析命令行），
 * 所以必须在 `node script.mjs -- --screen 22` 或 `--screen=22` 二选一；
 * 这里额外支持前者的裸值（args 里 `--name` 的下一个非 `--` 开头项）。
 */
const argOf = (name, def) => {
  const hit = args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return def;
  if (hit.includes('=')) return hit.slice(hit.indexOf('=') + 1);
  const i = args.indexOf(hit);
  const next = args[i + 1];
  if (next && !next.startsWith('--')) return next;
  return true;
};
const BASE = String(argOf('base', 'http://127.0.0.1:4174')).replace(/\/$/, '');
const ONLY_DIFF = args.includes('--only-diff');
const JSON_OUT = args.includes('--json');
const USER = String(argOf('user', 'des001'));
const PASS = String(argOf('pass', DEMO_PASSWORD));
const TIMEOUT_MS = 5000;

/* ---------------- 1. 读「设计预期」真源 ---------------- */

const ALL_NOS = Object.keys(SCREEN_ACL).map(Number).sort((a, b) => a - b);

/**
 * 从 public/v2/index.html 抽每屏声明的 data-api。
 * 声明形态（实测）：
 *   "GET /api/archives?type=drawings、POST /api/archives、GET/POST /api/flow/plans"
 * 即：方法可以是 "GET" / "POST" / "PUT" / "GET/POST" 这种「斜杠并列」，且偶有
 * 后面跟 "/negotiate" 这类「续写上一项的路径」的简写 —— 后者没有方法前缀，跳过。
 * 只关心 **包含 GET** 的项（本脚本只读，不测写接口）。
 */
function readDeclaredApis() {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'v2', 'index.html'), 'utf8');
  const map = new Map();
  const secRe = /<section[^>]*data-screen="(\d+)"[^>]*data-api="([^"]*)"/g;
  let m;
  while ((m = secRe.exec(html))) {
    const no = Number(m[1]);
    const apis = [];
    for (const part of m[2].split(/[、,]/)) {
      const t = part.trim();
      if (!t) continue;
      const mm = /^((?:GET|POST|PUT|PATCH|DELETE)(?:\/(?:GET|POST|PUT|PATCH|DELETE))*)\s+(\S+)$/.exec(t);
      if (!mm) continue;                       // "/negotiate" 之类续写项，无方法前缀，跳过
      const methods = mm[1].split('/');
      if (!methods.includes('GET')) continue;  // 只读脚本只测 GET
      apis.push({ method: 'GET', path: mm[2] });
    }
    map.set(no, apis);
  }
  return map;
}

/* ---------------- 2. HTTP（只读：只允许 GET） ---------------- */

async function login() {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PASS }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`登录失败 ${USER}: ${j.errCode || r.status}`);
  return j.data.token;
}

async function getJson(p, token) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(`${BASE}${p}`, {
      method: 'GET', headers: { 'x-session-token': token }, signal: ctrl.signal,
    });
    const j = await r.json().catch(() => ({}));
    return { status: r.status, body: j, errCode: j.errCode || '', message: j.message || '' };
  } catch (e) {
    return { status: 0, body: {}, errCode: 'FETCH_ERROR', message: String(e && e.message ? e.message : e) };
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- 3. 逐屏比对 ---------------- */

async function main() {
  const declared = readDeclaredApis();

  // 选屏：--screen / --range / 默认全部
  let picked = ALL_NOS.slice();
  const single = argOf('screen', null);
  const range = argOf('range', null);
  if (single != null) picked = [Number(single)].filter((n) => ALL_NOS.includes(n));
  else if (range != null) {
    const [a, b] = String(range).split('-').map(Number);
    picked = ALL_NOS.filter((n) => n >= a && n <= b);
  }
  if (!picked.length) {
    console.error(`没有匹配的屏：--screen=${single} --range=${range}（屏号 1..${ALL_NOS.length}）`);
    process.exit(2);
  }

  let token;
  try {
    token = await login();
  } catch (e) {
    console.error(`[compare-design] ${e.message}（服务地址 ${BASE}）`);
    console.error('  先启动服务（npm run serve）或确认 --base 正确。');
    process.exit(2);
  }

  // 服务端实际下发的准入表（运行时镜像，与 screensOf 应一致）
  const msRes = await getJson('/api/v2/meta/my-screens', token);
  if (msRes.status !== 200) {
    console.error(`[compare-design] my-screens 异常: ${msRes.status} ${msRes.errCode}`);
    process.exit(2);
  }
  // /api/v2/meta/my-screens 的实际返回在 body.data.screens
  const actualScreens = new Set(((msRes.body && msRes.body.data && msRes.body.data.screens) || []));

  const rows = [];
  for (const no of picked) {
    const expectedMenu = canEnterScreen(no, 'DESIGN');
    const actualMenuOk = actualScreens.has(no);
    const menuMatch = expectedMenu === actualMenuOk;
    const apis = declared.get(no) || [];

    const checks = [];
    for (const a of apis) {
      // 带占位符的路径本脚本不调用（无上下文，会必然 404）—— 标注后跳过
      if (/\{[^}]+\}/.test(a.path)) {
        checks.push({
          method: a.method, path: a.path, http: null, errCode: 'PLACEHOLDER',
          verdict: '需前置(含占位符，未实测)', message: '',
        });
        continue;
      }
      const r = await getJson(a.path, token);
      let verdict;
      if (r.status === 0) {
        verdict = 'NEED_JUDGE(网络错误)';
      } else if (r.status === 403) {
        // 菜单可进却有 403 → 值得核（可能是 P-1 形态：菜单放行但后端拒绝）
        verdict = expectedMenu ? '403_UNDER_GRANTED(该屏可进却拒)' : 'OK(设计上不可进)';
      } else if (r.status >= 200 && r.status < 300) {
        verdict = expectedMenu ? 'OK(可进)' : 'NEED_JUDGE(200但该屏不可进)';
      } else {
        verdict = `需前置(${r.status}${r.errCode ? ' ' + r.errCode : ''})`;
      }
      checks.push({
        method: a.method, path: a.path, http: r.status,
        errCode: r.errCode, message: (r.message || '').slice(0, 80), verdict,
      });
    }

    const underGranted = checks.filter((c) => c.verdict.startsWith('403_UNDER_GRANTED'));
    const status = !menuMatch ? 'MENU_MISMATCH'
      : underGranted.length ? '403_UNDER_GRANTED' : 'OK';
    rows.push({
      screen: no,
      expectedMenu, actualMenu: actualMenuOk, menuMatch,
      checks, status,
    });
  }

  /* ---------------- 4. 输出 ---------------- */

  if (JSON_OUT) {
    console.log(JSON.stringify({
      role: 'DESIGN', base: BASE, user: USER,
      expectedScreens: [...screensOf('DESIGN')].sort((a, b) => a - b),
      actualScreens: [...actualScreens].sort((a, b) => a - b),
      rows,
    }, null, 2));
    process.exit(rows.some((r) => r.status === 'MENU_MISMATCH') ? 1 : 0);
  }

  console.log('='.repeat(76));
  console.log(`DESIGN 逐屏比对 · ${BASE} · 屏 ${picked[0]}..${picked[picked.length - 1]}（共 ${picked.length} 屏）`);
  console.log('='.repeat(76));
  console.log(`设计预期 screensOf('DESIGN') = ${screensOf('DESIGN').length} 屏`);
  console.log(`服务端实际 my-screens        = ${actualScreens.size} 屏`);
  console.log('');

  for (const r of rows) {
    if (ONLY_DIFF && r.status === 'OK') continue;
    const mark = r.status === 'MENU_MISMATCH' ? '✗ MENU_MISMATCH'
      : r.status === '403_UNDER_GRANTED' ? '! 403_UNDER_GRANTED' : '✓ OK';
    console.log(`[屏 ${String(r.screen).padStart(2, '0')}] ${mark}`
      + `  菜单: 预期=${r.expectedMenu ? '可进' : '拒绝'} 实际=${r.actualMenu ? '可进' : '拒绝'}`
      + (r.menuMatch ? '' : '  ← 不一致'));
    if (!r.checks.length) console.log('      本屏无 GET 接口声明');
    for (const c of r.checks) {
      const code = c.http == null ? '' : String(c.http);
      console.log(`      GET ${c.path} ${code}${c.errCode ? ' ' + c.errCode : ''}  ${c.verdict}`
        + (c.message ? '  「' + c.message + '」' : ''));
    }
  }

  const sum = {
    total: rows.length,
    ok: rows.filter((r) => r.status === 'OK').length,
    menuMismatch: rows.filter((r) => r.status === 'MENU_MISMATCH').length,
    underGranted: rows.filter((r) => r.status === '403_UNDER_GRANTED').length,
  };
  console.log('');
  console.log('-'.repeat(76));
  console.log(`汇总：共 ${sum.total} 屏 · OK ${sum.ok} · MENU_MISMATCH ${sum.menuMismatch}`
    + ` · 403_UNDER_GRANTED ${sum.underGranted}`);
  if (sum.menuMismatch) {
    console.log('菜单不一致（canEnterScreen 与 my-screens 实际下发）：');
    for (const r of rows.filter((x) => !x.menuMatch)) {
      console.log(`  屏 ${r.screen}: 预期=${r.expectedMenu} 实际=${r.actualMenu}`);
    }
  }
  if (sum.underGranted) {
    console.log('菜单可进但 GET 返回 403（值得核，可能是 P-1 形态）：');
    for (const r of rows.filter((x) => x.status === '403_UNDER_GRANTED')) {
      const hits = r.checks.filter((c) => c.verdict.startsWith('403_UNDER_GRANTED'));
      console.log(`  屏 ${r.screen}: ${hits.map((c) => c.path).join(' , ')}`);
    }
  }
  console.log('说明：MENU_MISMATCH=菜单与后端准入漂移（硬异常，退出码 1）；'
    + '403_UNDER_GRANTED=菜单可进但某 GET 被拒（值得核，不阻断）；'
    + '需前置=非权限结论（缺 projectId/状态前置，属正常）。');
  process.exit(sum.menuMismatch > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error('[compare-design] 异常：', e && e.stack ? e.stack : e);
  process.exit(2);
});
