#!/usr/bin/env node
/**
 * scripts/check_acl_claim_20261210.mjs · 权限断言实测校验（M-1，最小可用版）
 *
 * ---------------------------------------------------------------------------
 * 为什么需要这个脚本
 * ---------------------------------------------------------------------------
 * 本次整改的根因是「凭读代码断言后端无鉴权，实际有门禁」：
 * 文档写了「GET /api/v2/agents 端点无角色限制」，代码里却有 AGENT_ROSTER_ROLES 白名单，
 * 按错误结论去改 menu 就会造出「菜单看得见、点进去 403」的 403 死链。
 *
 * 光靠读代码防不住这类错误（间接常量名单扫不到），所以改成：把权限断言写成
 * 「断言案例表」，每轮对真实运行的服务发真实请求，比对「断言」与「实测」。
 *
 * ---------------------------------------------------------------------------
 * 本脚本做三件事（严格限定范围，不是完整的 M-1）
 * ---------------------------------------------------------------------------
 *   ① 实测每条用例：登录拿 token → 发请求 → 比对 HTTP 状态码与 errCode
 *   ② 菜单 × 后端对齐检查：canEnterScreen(屏 22, role) vs /api/v2/agents 的实测结果。
 *      这一项是本次 P-1 的直接防线 —— 「菜单放行 ∧ 后端 403」就是差点上线的 bug。
 *   ③ 三档退出码：0 一致 / 1 有不一致 / 2 检查本身没跑起来
 *
 * 未实现（属 M-1 其余交付物，不在本次范围）：
 *   · 扫描 docs/*.md 自动提取权限类断言（本版用手工维护的案例表代替）
 *   · 48 屏 × 9 角色的全量对齐（本版只覆盖屏 22 与 5 个有凭据的角色）
 *
 * ---------------------------------------------------------------------------
 * 退出码（项目既有约定，参考 scripts/check_v2_api_20261207.mjs:49-51）
 * ---------------------------------------------------------------------------
 *   0  全部一致
 *   1  有不一致（断言不符 / 越权可见）
 *   2  检查本身没跑起来（服务不可达、**任一角登录失败**、依赖加载失败、脚本异常）
 *
 * 「服务不可达」必须是 2 而不是 1：否则「环境坏了」看起来像「权限错了」，
 * 会让人去改本来正确的代码。这条由 test_check_acl_claim_20261210.mjs 场景③守护。
 *
 * 「任一角登录失败」也必须是 2（不能是 0）：该角色名下断言会变成「无法实测」，
 * 若此时仍返回 0，整轮就成了静默绿 —— 偏偏「无法实测 ≠ 通过」是本项目反复强调的底线。
 * 也不能是 1：凭据错是信息缺失，不是权限不对，报 1 会把人引去查权限表。
 *
 * ---------------------------------------------------------------------------
 * 汇总口径（重要，供 verify_all 解析）
 * ---------------------------------------------------------------------------
 * 末行固定为：`[acl-claim] 断言 <N> 条 / 通过 <a> / 失败 <b> / 无法实测 <c>`
 * 其中 N = 案例条数 + 屏 22 对齐格数，且恒有 a + b + c === N。
 *
 * 为什么把对齐格也计入「断言」：若只让对齐影响退出码、不进汇总，
 * 就会出现「失败 0 但退出码 1」的自相矛盾，verify_all 按数字判定时会误记 PASS。
 * 宁可口径写清楚，也不要两套账。
 *
 * 运行：
 *   node scripts/check_acl_claim_20261210.mjs
 *   node scripts/check_acl_claim_20261210.mjs --verbose        # 额外打印每条差异的响应片段
 *   ACL_CLAIM_BASE=http://127.0.0.1:1 node scripts/check_acl_claim_20261210.mjs
 *   node scripts/check_acl_claim_20261210.mjs --base=http://127.0.0.1:4175
 */

import fs from 'node:fs';

const EXIT_OK = 0;
const EXIT_MISMATCH = 1;
const EXIT_UNEXPECTED = 2;

/**
 * 依赖容器。
 *
 * 为什么用「动态 import + 容器」而不是文件顶部的静态 import：
 * 静态 import 一旦失败（案例表语法错、文件缺失、导出名被改），Node 在**模块加载期**
 * 就直接结束进程，退出码是 1、而且没有任何摘要行。后果有两个：
 *   ① 退出码 1 会被理解成「权限不一致」，把人引去查权限表，实际只是案例表写坏了；
 *   ② 任何按摘要行解析的聚合器（verify_all）拿不到数字，只能记「未能解析」。
 * 现在改成 try/catch 包住的动态 import()，失败时仍能打印原因 + 摘要行 + 退出码 2。
 *
 * 这些字段在 loadDeps() 里填充；调用点都是运行时读 deps.x，所以填充顺序不影响正确性。
 */
const deps = {
  base: 'http://127.0.0.1:4174',   // 兜底默认值：加载失败时也要能打印「服务：xxx」
  accounts: {},
  cases: [],
  canEnterScreen: () => false,
  loadError: null,
};

/**
 * 加载案例表与菜单准入表。失败不抛异常，只记在 deps.loadError 上，
 * 由 main/catch 统一输出（这样「加载失败」和「运行失败」走同一条收尾路径）。
 */
async function loadDeps() {
  try {
    const casesMod = await import('./lib/acl_claim_cases_20261210.mjs');
    if (!Array.isArray(casesMod.CASES)) throw new Error('案例表未导出 CASES 数组');
    if (!casesMod.ROLE_ACCOUNTS || typeof casesMod.ROLE_ACCOUNTS !== 'object') {
      throw new Error('案例表未导出 ROLE_ACCOUNTS 对象');
    }
    const aclMod = await import('../shared/screen_acl.js');
    if (typeof aclMod.canEnterScreen !== 'function') {
      throw new Error('shared/screen_acl.js 未导出 canEnterScreen 函数');
    }
    deps.base = String(casesMod.BASE || deps.base);
    deps.accounts = casesMod.ROLE_ACCOUNTS;
    deps.cases = casesMod.CASES;
    deps.canEnterScreen = aclMod.canEnterScreen;
    deps.loadError = null;
  } catch (e) {
    deps.loadError = e;
  }
}

/**
 * 案例表加载失败时的「最佳努力分母」（案例条数 + 角色数 = 断言总数）。
 * 为什么还要数：直接输出「断言 0 条 / 无法实测 0」会让「12 条断言一条都没跑」
 * 看起来像「本来就没有断言」。纯文本计数只用于摘要，不参与任何判定。
 * @returns {number} 估计的断言条数（数不准也不影响退出码 2）
 */
function estimateAssertionCount() {
  try {
    const src = fs.readFileSync(new URL('./lib/acl_claim_cases_20261210.mjs', import.meta.url), 'utf8');
    const cases = (src.match(/^ {4}id: '/gm) || []).length;
    const roles = (src.match(/^ {2}[A-Z_]+: \{ username:/gm) || []).length;
    return cases + roles;
  } catch {
    return 0;
  }
}

/** 单请求超时。校验器每轮要发 10 次左右请求，5s 足够；宁可报 2 也不要挂住 */
const TIMEOUT_MS = 5000;

/** 对齐检查针对的屏与端点（本版只做屏 22 一个例子，见文件头「未实现」） */
const ALIGN_SCREEN = 22;
const ALIGN_ENDPOINT = '/api/v2/agents';

const VERBOSE = process.argv.includes('--verbose');

/**
 * 解析实际使用的基础地址。
 * 优先级：--base= > 环境变量 ACL_CLAIM_BASE > 案例表里的 BASE。
 * 场景③（服务不可达）靠它把地址指到不存在的端口。
 * @returns {{url: string, origin: string}}
 */
function resolveBase() {
  const arg = process.argv.slice(2).find((x) => x.startsWith('--base='));
  const fromCli = arg ? arg.slice('--base='.length).trim() : '';
  const fromEnv = String(process.env.ACL_CLAIM_BASE || '').trim();
  const url = fromCli || fromEnv || deps.base;
  const origin = fromCli ? '--base=' : (fromEnv ? 'ACL_CLAIM_BASE' : '默认 BASE');
  return { url: url.replace(/\/+$/, ''), origin };
}

/**
 * 发一个 JSON 请求。
 * 网络层失败（连接被拒/超时/DNS）直接抛出，由 main 归类为「检查没跑起来」= 2。
 * @param {string} base 基础地址
 * @param {string} method HTTP 方法
 * @param {string} urlPath 路径
 * @param {string|null} token 会话令牌
 * @param {object|undefined} body 请求体
 * @returns {Promise<{status:number, errCode:string|null, data:any, message:string}>}
 */
async function httpJson(base, method, urlPath, token, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['x-session-token'] = token;
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;   // 非 JSON 响应（如 502 的 HTML 错误页）不算脚本异常，只是「测不到」
  }
  return {
    status: res.status,
    errCode: json && json.errCode != null ? String(json.errCode) : null,
    data: json ? json.data : null,
    message: json && json.message ? String(json.message) : '',
  };
}

/**
 * 健康检查。不通过即抛异常 → 退出码 2。
 * 先探健康而不是直接跑用例：否则 7 条用例全失败，看起来像「7 处权限都错了」。
 * @param {string} base 基础地址
 */
async function preflight(base) {
  const h = await httpJson(base, 'GET', '/api/health');
  if (h.status !== 200) {
    throw new Error(`健康检查未通过：GET /api/health → HTTP ${h.status}`);
  }
  const state = h.data && h.data.status;
  if (state !== 'UP') {
    throw new Error(`服务状态不是 UP：${state == null ? '(无 status 字段)' : state}`);
  }
}

/**
 * 逐个角色登录拿 token。
 * 单个角色登录失败不算脚本异常（返回 failed 列表，对应案例记「无法实测」），
 * 但如果一个都没登上，说明是环境问题，由 main 判为退出码 2。
 * @param {string} base 基础地址
 * @returns {Promise<{tokens: object, failed: Array}>}
 */
async function loginAll(base) {
  const tokens = {};
  const failed = [];
  for (const [role, cred] of Object.entries(deps.accounts)) {
    const r = await httpJson(base, 'POST', '/api/auth/login', null,
      { username: cred.username, password: cred.password });
    const token = r.data && r.data.token;
    if (r.status === 200 && token) tokens[role] = String(token);
    else failed.push({ role, username: cred.username, status: r.status, errCode: r.errCode });
  }
  return { tokens, failed };
}

/**
 * 解析一本真实存在的预算书 id。
 * 为什么必须是真书：/split 与 /void 的判定顺序是「书存在 → 停组 → 权限」，
 * 用假 id 会先撞 404 BOOK_NOT_FOUND，测到的是「书不存在」而不是「权限拒绝」。
 * @param {string} base 基础地址
 * @param {{projectId:string, windowType:string}} spec 解析条件
 * @param {string} adminToken 管理员 token（管理员能看到全部书）
 * @param {Map} cache 同一条用例内复用结果
 * @returns {Promise<string|null>} 书 id；找不到返回 null
 */
async function resolveBookId(base, spec, adminToken, cache) {
  if (!spec || !adminToken) return null;
  const key = `${spec.projectId}|${spec.windowType}`;
  if (cache.has(key)) return cache.get(key);
  const q = `?projectId=${encodeURIComponent(spec.projectId)}`
    + `&windowType=${encodeURIComponent(spec.windowType)}`;
  const r = await httpJson(base, 'GET', `/api/v2/budget/books${q}`, adminToken);
  const items = (r.data && Array.isArray(r.data.items)) ? r.data.items : [];
  const id = items.length ? String(items[0].id) : null;
  cache.set(key, id);
  return id;
}

/**
 * 把一条案例跑成「通过 / 不符 / 无法实测」。
 * @param {string} base 基础地址
 * @param {object} c 案例
 * @param {object} tokens role → token
 * @param {Map} bookCache 预算书 id 缓存
 * @returns {Promise<object>} 结果对象
 */
async function runCase(base, c, tokens, bookCache) {
  const out = { id: c.id, role: c.role, method: c.method, path: c.endpoint, state: 'SKIP', note: '', actual: '' };

  // 占位符替换：{projectId}
  let path = c.endpoint;
  if (path.includes('{projectId}')) {
    if (!c.projectId) return { ...out, note: '案例缺少 projectId，无法构造路径' };
    path = path.replace('{projectId}', encodeURIComponent(c.projectId));
  }
  // 占位符替换：{bookId}（需动态解析真书）
  if (path.includes('{bookId}')) {
    const bookId = await resolveBookId(base, c.resolveBook, tokens.ADMIN, bookCache);
    if (!bookId) {
      return { ...out, note: '未解析到真实预算书（resolveBook 无结果），无法实测权限边界' };
    }
    path = path.replace('{bookId}', encodeURIComponent(bookId));
  }
  out.path = path;

  // 角色 token
  const token = tokens[c.role];
  if (!token) return { ...out, note: `角色 ${c.role} 未取得 token`, };

  const r = await httpJson(base, c.method, path, token, c.body);
  const codeText = r.errCode ? ` ${r.errCode}` : '';
  out.actual = `${r.status}${codeText}`;

  const statusOk = r.status === c.expect;
  const codeOk = c.expectCode == null ? true : r.errCode === c.expectCode;
  if (statusOk && codeOk) return { ...out, state: 'PASS' };

  const parts = [];
  if (!statusOk) parts.push(`状态码期望 ${c.expect}、实测 ${r.status}`);
  if (!codeOk) parts.push(`errCode 期望 ${c.expectCode}、实测 ${r.errCode == null ? '(无)' : r.errCode}`);
  return { ...out, state: 'FAIL', note: parts.join('；') };
}

/**
 * 菜单 × 后端对齐检查（屏 22）。
 *
 * 判定表（与任务卡 M-1-B 步骤③ 一致）：
 *   菜单放行 ∧ 后端 200 → 对齐
 *   菜单拒绝 ∧ 后端 403 → 对齐
 *   菜单放行 ∧ 后端 403 → FAIL「越权可见」（看得见点不动，本次 P-1 差点上线的 bug）
 *   菜单拒绝 ∧ 后端 200 → WARN（菜单更严，可能是刻意收窄，需人判断，不阻断）
 *   其他状态码        → 无法实测（如 401/404/500，说明端点本身有问题）
 *
 * @param {string} base 基础地址
 * @param {object} tokens role → token
 * @returns {Promise<Array>} 每行 {role, menu, status, state, label}
 */
async function checkAlignment(base, tokens) {
  const rows = [];
  for (const role of Object.keys(deps.accounts)) {
    const menu = deps.canEnterScreen(ALIGN_SCREEN, role);
    const token = tokens[role];
    if (!token) {
      rows.push({ role, menu, status: null, state: 'SKIP', label: '无 token，无法实测' });
      continue;
    }
    const r = await httpJson(base, 'GET', ALIGN_ENDPOINT, token);
    const status = r.status;
    let state;
    let label;
    if (menu && status === 200) {
      state = 'ALIGNED'; label = '对齐（菜单放行 / 后端放行）';
    } else if (!menu && status === 403) {
      state = 'ALIGNED'; label = '对齐（菜单拒绝 / 后端拒绝）';
    } else if (menu && status === 403) {
      state = 'OVEREXPOSED'; label = `FAIL 越权可见（菜单放行但后端 ${status} ${r.errCode || ''}）`.trim();
    } else if (!menu && status === 200) {
      state = 'WARN'; label = 'WARN 菜单更严（后端放行但菜单拒绝，需人判断是否刻意收窄）';
    } else {
      state = 'SKIP'; label = `无法实测（后端返回 ${status} ${r.errCode || ''}）`.trim();
    }
    rows.push({ role, menu, status, errCode: r.errCode, state, label });
  }
  return rows;
}

const pad = (s, n) => String(s === undefined || s === null ? '' : s).padEnd(n);

/**
 * 主流程。返回退出码，不直接 process.exit —— 便于异常统一归类。
 * @returns {Promise<number>}
 */
async function main() {
  // 依赖先加载：失败时不能抛栈了事（那会变成 exit 1 且无摘要行），
  // 而是抛一个带说明的异常，走统一的「检查没跑起来」= 2 收尾。
  await loadDeps();
  if (deps.loadError) {
    throw new Error(`依赖加载失败：${deps.loadError.message || deps.loadError}`);
  }

  const { url: base, origin } = resolveBase();

  console.log('='.repeat(64));
  console.log('权限断言实测校验（M-1）');
  console.log('='.repeat(64));
  console.log(`[acl-claim] 服务：${base}（来源：${origin}）`);
  console.log(`[acl-claim] 案例表：${deps.cases.length} 条 · 对齐检查：屏 ${ALIGN_SCREEN} × ${Object.keys(deps.accounts).length} 角色`);
  console.log('');

  // 服务不可达 → 抛异常 → 退出码 2（不能是 1）
  await preflight(base);

  const { tokens, failed } = await loginAll(base);
  for (const f of failed) {
    console.log(`[acl-claim] 登录失败：${f.role}(${f.username}) → HTTP ${f.status} ${f.errCode || ''}`.trim());
  }
  // 【任一角登录失败 → 退出码 2，不能是 0，也不能是 1】
  //
  // 为什么不能是 0（这是最严重的一种错）：该角色名下的断言会变成「无法实测」，
  //   而 failN 仍是 0，于是整轮静默通过。实测过：只把 AI_BUDGET 密码写错，
  //   输出「通过 8 / 失败 0 / 无法实测 4」+ exit 0 —— CI 看到全绿，
  //   实际 1/3 的断言这一轮根本没跑。而「无法实测 ≠ 通过」正是本次整改的核心。
  //
  // 为什么不能是 1：凭据失效意味着**信息缺失**，不是**权限不对**。
  //   报 1 会把运维引去查权限表，实际只是密码错了 —— 这正是「把环境问题
  //   伪装成代码问题」的老毛病，也正是退出码三档要分开的理由。
  if (failed.length > 0) {
    const detail = failed.map((f) => `${f.role}(${f.username}) HTTP ${f.status} ${f.errCode || ''}`.trim()).join('、');
    throw new Error(`${failed.length} 个角色登录失败：${detail} —— 相关断言无法实测，本轮结论不可信`);
  }

  // ── ① 逐条实测 ──────────────────────────────────────────────
  const bookCache = new Map();
  const caseResults = [];
  for (const c of deps.cases) {
    // 串行执行：并发登录/请求会让被测服务上的时序类断言更难解释，本脚本不追求速度
    const r = await runCase(base, c, tokens, bookCache);
    caseResults.push(r);
    const mark = r.state === 'PASS' ? '✓' : (r.state === 'FAIL' ? '✗' : '-');
    console.log(`  ${mark} ${pad(r.id, 22)} ${pad(r.method, 4)} ${pad(r.path, 48)} → ${r.actual || '(未发请求)'}`);
    if (r.state === 'FAIL') console.log(`      ${r.note}`);
    if (r.state === 'SKIP') console.log(`      ${r.note}`);
    if (VERBOSE && r.state === 'FAIL') console.log(`      期望：${c.expect} ${c.expectCode || ''}`.trimEnd());
  }

  const casePass = caseResults.filter((x) => x.state === 'PASS').length;
  const caseFail = caseResults.filter((x) => x.state === 'FAIL').length;
  const caseSkip = caseResults.filter((x) => x.state === 'SKIP').length;

  // ── ② 菜单 × 后端对齐 ───────────────────────────────────────
  console.log('');
  console.log(`[acl-claim] 菜单×后端对齐（屏 ${ALIGN_SCREEN} ↔ GET ${ALIGN_ENDPOINT}）`);
  const alignRows = await checkAlignment(base, tokens);
  for (const row of alignRows) {
    const mark = row.state === 'ALIGNED' ? '✓' : (row.state === 'OVEREXPOSED' ? '✗' : (row.state === 'WARN' ? '!' : '-'));
    const menuText = row.menu ? '放行' : '拒绝';
    const backText = row.status == null ? '未测' : `${row.status}${row.errCode ? ' ' + row.errCode : ''}`;
    console.log(`  ${mark} ${pad(row.role, 14)} 菜单${pad(menuText, 3)}/ 后端 ${pad(backText, 22)} ${row.label}`);
  }
  const aligned = alignRows.filter((x) => x.state === 'ALIGNED').length;
  const overexposed = alignRows.filter((x) => x.state === 'OVEREXPOSED').length;
  const alignWarn = alignRows.filter((x) => x.state === 'WARN').length;
  const alignSkip = alignRows.filter((x) => x.state === 'SKIP').length;
  console.log(`[acl-claim] 菜单×后端对齐：屏 ${ALIGN_SCREEN} × ${alignRows.length} 角色 = ${alignRows.length} 格，`
    + `对齐 ${aligned} 格，越权可见 ${overexposed} 格` + (alignWarn ? `，菜单更严 ${alignWarn} 格（WARN）` : ''));

  // ── ③ 汇总（末行固定格式，供 verify_all 解析） ──────────────
  // WARN 不阻断，计入「通过」；无法实测单独一列，不计入失败。
  const total = caseResults.length + alignRows.length;
  const passN = casePass + aligned + alignWarn;
  const failN = caseFail + overexposed;
  const skipN = caseSkip + alignSkip;

  console.log('');
  console.log('-'.repeat(64));
  if (failN > 0) {
    console.log(`结论：不一致 ${failN} 处`);
    for (const r of caseResults.filter((x) => x.state === 'FAIL')) {
      console.log(`  ✗ 断言不符 ${r.id}（${r.role} ${r.method} ${r.path}）：${r.note}`);
    }
    for (const row of alignRows.filter((x) => x.state === 'OVEREXPOSED')) {
      console.log(`  ✗ 越权可见 屏 ${ALIGN_SCREEN} · ${row.role}：菜单放行但后端 ${row.status} ${row.errCode || ''}`
        + '（这正是 P-1 的 bug 形态：看得见、点不动）');
    }
    console.log('处理方式：');
    console.log('  · 断言写错了 → 重测后改 scripts/lib/acl_claim_cases_20261210.mjs 的 expect');
    console.log('  · 后端门禁变宽/变窄了 → 报给主理人裁定改哪边，不要为了让检查绿而改代码');
    console.log('  · 菜单比后端宽 → 改 shared/screen_acl.js 收窄，或同步放开后端白名单（两处必须同时改）');
  } else if (skipN > 0) {
    console.log(`结论：已测部分全部一致，另有 ${skipN} 处无法实测（见上方 - 行）`);
  } else {
    console.log('结论：全部一致');
  }
  console.log(`[acl-claim] 断言 ${total} 条 / 通过 ${passN} / 失败 ${failN} / 无法实测 ${skipN}`);
  console.log('='.repeat(64));

  if (failN > 0) return EXIT_MISMATCH;
  // 一条都测不成 = 检查没跑起来（而不是「全部不一致」）
  if (passN === 0 && failN === 0) return EXIT_UNEXPECTED;
  return EXIT_OK;
}

let code;
try {
  code = await main();
} catch (e) {
  // 服务不可达、超时、依赖加载失败、凭据失效 —— 一律归为「检查没跑起来」= 2，绝不混进 1
  // fetch 的异常信息只有 'fetch failed'，真正原因（ECONNREFUSED/ENOTFOUND）在 e.cause.code 里
  const cause = e && e.cause ? (e.cause.code || e.cause.message || '') : '';
  const reason = e && e.message ? e.message : String(e);
  console.error('');
  console.error('[acl-claim] 检查未跑起来（退出码 2），这不代表权限有问题：');
  console.error(`  ${reason}${cause ? `（${cause}）` : ''}`);
  if (VERBOSE && e && e.stack) console.error(e.stack);
  if (deps.loadError) {
    console.error('[acl-claim] 依赖加载失败的常见原因：案例表语法错 / 文件缺失 / 导出名被改。');
    console.error('[acl-claim] 修好后重跑；本条不是权限结论，别据此改门禁或菜单。');
  } else {
    console.error('[acl-claim] 常见原因：服务未启动 / ACL_CLAIM_BASE 指向错误端口 / 登录凭据失效。');
  }
  // 末行仍须保持可解析的摘要格式；此处全部计入「无法实测」，维持 通过+失败+无法实测 = 断言。
  // 依赖加载失败时用例数不可知，用文本计数估一个分母（只为让「一条都没跑」不显示成 0 条）。
  const unrunnable = deps.loadError
    ? estimateAssertionCount()
    : deps.cases.length + Object.keys(deps.accounts).length;
  console.error(`[acl-claim] 断言 ${unrunnable} 条 / 通过 0 / 失败 0 / 无法实测 ${unrunnable}`);
  code = EXIT_UNEXPECTED;
}
process.exit(code);
