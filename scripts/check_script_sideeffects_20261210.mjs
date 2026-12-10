#!/usr/bin/env node
/**
 * scripts/check_script_sideeffects_20261210.mjs · 脚本副作用标注检查（M-2）
 *
 * ============================================================================
 * 一、为什么需要这个脚本
 * ============================================================================
 * `scripts/` 里有脚本会真实建项目组、整份替换云端快照、批量改档位常量、清空演示数据。
 * 跑错一个就改掉线上数据，而且事后无痕迹 —— 这类风险靠「人记得看文件头」防不住：
 * 文件头里有没有 ⚠️ 全靠写的人自觉，新人接手时根本不知道自己手里的脚本会不会写库。
 *
 * 本脚本把这条约束变成机器强制的：**有写副作用的脚本，文件头必须有警示 + 必须有还原路径 +
 * 必须写明目标范围**，三条全中才算合规。
 *
 * ============================================================================
 * 二、判据（三层，逐层收窄误报）
 * ============================================================================
 *
 * 第一层 · 这个脚本有没有「写副作用」？（任一即算）
 *   A1 真业务写请求  —— 源码出现写动词字面量 `'POST' | 'PUT' | 'PATCH' | 'DELETE'`，
 *                       且**该调用附近的 URL** 不是 CDP 调试端点、不是登录端点。
 *   A2 直接写 store  —— `.flush(` / `flushNow(` / `d.<集合>.push(` / `store.replace(` /
 *                       `store.reset(`（见下方「A2 为什么比任务卡多三种」）。
 *   A3 显式声明      —— 注释里写了「会修改线上数据 / 会变更线上数据」，兜底。
 *
 * 第二层 · 误报过滤
 *   ① 上下文判定法（解决 CDP / 登录误报）
 *      只看写请求那一行会把「PUT /json/new」「POST /api/auth/login」全算成写业务数据。
 *      所以从写请求所在行向上找 6 行、向下找 2 行，**按「离得最近的 URL」判定**归类：
 *        URL 命中 /json/new | /json/version | /devtools/ | webSocketDebuggerUrl → CDP，不计
 *        URL 命中 /api/auth/login | /api/auth/refresh                        → 登录，不计
 *        其余                                                                → 业务写，计
 *      为什么用「上下文」而不是「整份文件」：一个文件常常既登录又写业务
 *      （如 verify_membercount 里有 1 处 LOGIN + 2 处建组），按整份文件判会整片归成一类。
 *
 *   ② 隔离实例识别（解决「写自己的临时库」被当成「写线上库」）
 *      多数验收脚本会起一台**进程内隔离实例**：临时 dataDir + 随机端口（或 4176），
 *      写的是临时目录里的引擎，**碰不到 4174 云端实例、碰不到 data/**。
 *      识别依据（任一）：`mkdtemp` / `makeEngine(` / `tmpdir()` / `dataDir` / `:4176` /
 *      源码声明「临时 dataDir」「隔离实例」「不碰 4174」。
 *      反向保护：若同一文件里存在**指向 4174 的基址常量**或 `ONLINE_BASE_URL`，豁免失效
 *      （防止「一边起隔离引擎、一边写线上」的脚本被误豁免）。
 *      被豁免的脚本**在输出里单独列出并注明理由**，不静默跳过 —— 运维要知道它为什么没要求 ⚠️。
 *
 * 第三层 · 合不合规（三条全中）
 *   ① 有效果警示：文件头 40 行内含 `⚠️` / `会修改` / `会变更`
 *   ② 有还原说明：全文件含 `还原|回滚|rollback|恢复原状` **且** 含具体还原手段
 *                   `unsplit|renegotiate|重置|恢复|还原命令`
 *      —— 「且」是刻意的：只出现「还原」二字不够（常见于「无法还原」这种否定句），
 *         必须指出拿什么手段还原。
 *   ③ 有目标范围：文件头 40 行内出现 `PG-\d{3}` / 集合名 / 文件路径
 *
 * ============================================================================
 * 三、与任务卡判据的三处差异（都是实测推出来的，不是偷懒）
 * ============================================================================
 * ① 写请求识别从「只看 `method: 'POST'`」扩到「任何写动词字面量」。
 *    本项目大量脚本把方法当参数传：`api('POST', '/api/v2/budget/books', ...)`、
 *    `call('PUT', '/api/progress/prg-002', ...)`、`req(engine, 'POST', '/api/service/chat')`。
 *    只认 `method:` 会漏掉 `verify_p21_agent_actions_live`（它真的建书+拆分，任务卡 M-2-C#2 明确
 *    要求必须识别）等 5 个真写线上脚本 —— 这是比误报更危险的漏判。
 *
 * ② A2 多了 `store.replace(` 与 `store.reset(`。
 *    `scripts/reset-demo.js` 用 `store.reset()` 直接把演示数据整份重置（只留一份备份），
 *    一行 `.flush(/.push(` 都没有 —— 按任务卡原判据会漏掉这个「一键清空」的脚本。
 *    `store.replace(` 是整份替换（restore_cloud_snapshot 用它全量还原）。
 *
 * ③ 隔离实例豁免同时作用于 A1 与 A2。
 *    任务卡只对「写 store」写了豁免。但实测有 7 个脚本是「起隔离实例 + 对实例发 HTTP 写请求」
 *    （verify_screen_20 / verify_release / verify_d10_evidence / verify_qa_fixes /
 *     verify_screens_18_25_26_42_45 / verify_screen_22_agents / verify_membercount），
 *    它们写的是同一个临时库，只是走了 HTTP 而不是直接 push。
 *    判据的核心目的是区分「写自己的临时库」与「写线上库」，两者应同等对待。
 *
 * 明确不做：不扫 `fs.writeFile`。实测 0 命中（项目里没有脚本往 data/ 或 logs/ 写文件），
 * 写走 `store.replace()` → `flush()` → `fs` 这条链，盯 store 方法就够。
 * 若将来出现直接落盘脚本，在这里补 A2 模式即可（TODO 见 analyzeFile 注释）。
 *
 * ============================================================================
 * 四、扫描范围
 * ============================================================================
 * 只扫 `scripts/` 根目录的 `.mjs` / `.js`（不递归）：
 *   · `scripts/hooks/`  —— git 钩子，由 git 自身管理（任务卡排除项）
 *   · `scripts/lib/`    —— 数据表/工具库，不被直接执行（acl_claim_cases 是案例表）
 *   · `scripts/_oneoff/`—— 已归档的一次性脚本，头部 README 说明不再执行
 *   · `scripts/test_*.py` —— Python 测试，非本任务范围
 * 本文件自身不扫：检查器的源码里必然含有 `'POST'` 等字面量（判据常量），扫自己必自报。
 *
 * ============================================================================
 * 五、退出码（三态，项目既有约定，参考 scripts/check_acl_claim_20261210.mjs:44-66）
 * ============================================================================
 *   0  全部合规
 *   1  有不合规（缺警示 / 缺还原说明 / 缺目标范围）
 *   2  脚本自身异常（目录不存在、读文件失败、参数非法、运行时异常）
 *
 * 退出码语义必须分清：把「检查没跑起来」报成 1，会让人去补注释，而真正的问题是路径写错了。
 *
 * ============================================================================
 * 六、用法
 * ============================================================================
 *   node scripts/check_script_sideeffects_20261210.mjs                # 人读输出
 *   node scripts/check_script_sideeffects_20261210.mjs --verbose      # 额外打印每处写请求的归类依据
 *   node scripts/check_script_sideeffects_20261210.mjs --json         # 机器可读（只输出 JSON）
 *   node scripts/check_script_sideeffects_20261210.mjs --dir <路径>    # 换扫描目录（反向验证用）
 *
 * 汇总行（供 verify_all 解析，格式固定）：
 *   [sideeffect] 脚本 <N> / 有副作用 <a> / 合规 <b> / 缺失警示 <c> / 缺失还原说明 <d> / 缺失目标范围 <e>
 *   恒有 b + (有任一项缺失的脚本数) === a
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXIT_OK = 0;
const EXIT_VIOLATION = 1;
const EXIT_UNEXPECTED = 2;

/** 本文件名：扫描时排除自己（理由见文件头「扫描范围」） */
const SELF_FILE = 'check_script_sideeffects_20261210.mjs';

/** 「文件头」的行数口径。判据 ①③ 都只用这 40 行，与任务卡一致 */
const HEADER_LINES = 40;

/** 上下文判定法的窗口：向上 6 行、向下 2 行（实测能覆盖「URL 写在上一行/同级对象里」的所有写法） */
const CTX_UP = 6;
const CTX_DOWN = 2;

/* ==========================================================================
 * 判据常量（正则集中在这里，便于日后单独调整而不动流程）
 * ======================================================================== */

/** A1：写动词字面量。故意不区分写法（method: 'POST' / api('POST', …) / req(e,'POST',…) 都能命中） */
const RE_WRITE_VERB = /['"](POST|PUT|PATCH|DELETE)['"]/g;

/** 上下文里的 URL 特征 */
const RE_CDP_URL = /\/json\/(?:new|version|list|close|activate|protocol)|webSocketDebuggerUrl|\/devtools\//;
const RE_CDP_MARK = /webSocketDebuggerUrl|\/devtools\/|CDP|Chrome DevTools/;
const RE_LOGIN_URL = /\/api\/auth\/(?:login|refresh)/;
const RE_URL_TOKEN = /\/api\/[^\s'"`),]*|\/json\/[^\s'"`),]*|https?:\/\/[^\s'"`),]+/;

/** A2：直接写 store 的五种形态 */
const STORE_WRITE_PATTERNS = [
  { kind: 'flush', re: /\.\s*flush\s*\(/g, label: '.flush()' },
  { kind: 'flushNow', re: /\bflushNow\s*\(/g, label: 'flushNow()' },
  {
    kind: 'push',
    // d.audit.push( / engine.d.warranty.push( / data.groupAccounts.push(
    // 排除 b.fails.push( / c.logs.push( / RESULT.steps.push( 这类「收集断言结果」的推送
    re: /(?:^|[^\w$])(?:[\w$]+\.)?d\.\w+\.push\s*\(|\b(?:data|snapshot)\.\w+\.push\s*\(/gm,
    label: 'd.<集合>.push()',
  },
  { kind: 'replace', re: /\bstore\.replace\s*\(/g, label: 'store.replace()' },
  { kind: 'reset', re: /\bstore\.reset\s*\(/g, label: 'store.reset()' },
];

/** A3：显式声明副作用 */
const RE_DECLARED = /会修改线上数据|会变更线上数据/;

/** 隔离实例识别（第二层 ②） */
const ISOLATION_MARKERS = [
  { re: /mkdtemp/, label: 'mkdtemp 临时目录' },
  { re: /\bmakeEngine\s*\(/, label: '测试 helper makeEngine()' },
  { re: /\btmpdir\s*\(\s*\)/, label: 'os.tmpdir()' },
  { re: /127\.0\.0\.1:4176|:4176\b/, label: '隔离端口 :4176' },
  { re: /临时 dataDir|隔离实例|不碰 4174/, label: '源码声明「临时 dataDir / 隔离实例 / 不碰 4174」' },
];

/**
 * 弱标记：`dataDir` 单独出现**不能**证明是隔离实例。
 * `scripts/reset-demo.js` 就写了 `const dataDir = …'../data/'` —— 那是仓库真实数据目录，
 * 它 `store.reset()` 会把演示数据整份重写。把裸 dataDir 当隔离证据会直接漏掉这个「一键清空」脚本。
 * 因此 dataDir 只在**已有强标记**（mkdtemp / tmpdir / makeEngine）时作为佐证使用。
 */
const RE_WEAK_TEMPDIR = /\bdataDir\b/;

/** 反向保护：文件里出现「指向线上 4174 的基址」或「仓库真实数据目录」时，隔离豁免失效 */
const RE_LIVE_BASE =
  /(?:^|[^\w$])(?:[\w$]*(?:base|BASE|url|URL)[\w$]*)\s*=\s*['"`][^'"`]*:4174|ONLINE_BASE_URL|['"`]\.\.\/data\/['"`]/;

/** 合规判据 ①：文件头 40 行内的效果警示 */
const RE_WARNING = /⚠️|⚠|会修改|会变更/;

/** 合规判据 ②：还原说明 = 有「还原语义」+ 有「具体手段」 */
const RE_RESTORE_WORD = /还原|回滚|rollback|恢复原状/i;
const RE_RESTORE_MEANS = /unsplit|renegotiate|重置|恢复|还原命令/i;

/** 合规判据 ③：目标范围 */
const COLLECTION_NAMES = [
  'groups', 'groupMembers', 'groupAccounts', 'designatedMembers', 'budgetBooks', 'budgets',
  'archives', 'dailyArchives', 'warranty', 'policyFlags', 'directMessages', 'notifications',
  'aiWorkflowRuns', 'serviceChats', 'agentCalls', 'progress', 'materials', 'changes',
  'calls', 'flowStates', 'files', 'audit', 'users', 'projects',
];
const RE_SCOPE = new RegExp(
  [
    '\\bPG-\\d{3}\\b',
    `\\b(?:${COLLECTION_NAMES.join('|')})\\b`,
    '[\\w./-]+\\.(?:mjs|js|json|md|csv|log|sql)\\b',
    '(?:data|config|docs|logs|shared|server|tests)/',
  ].join('|'),
);

/* ==========================================================================
 * 工具函数
 * ======================================================================== */

/**
 * 把源码切成行数组（保留原行号 1-based 语义）。
 * @param {string} src
 * @returns {{lines: string[], starts: number[]}} lines 与每行首字符在 src 中的下标
 */
function splitLines(src) {
  const lines = [];
  const starts = [];
  let start = 0;
  for (let i = 0; i < src.length; i += 1) {
    if (src[i] === '\n') {
      starts.push(start);
      lines.push(src.slice(start, i).replace(/\r$/, ''));
      start = i + 1;
    }
  }
  starts.push(start);
  lines.push(src.slice(start).replace(/\r$/, ''));
  return { lines, starts };
}

/**
 * 由字符下标反查 0-based 行号（二分）。
 * @param {number[]} starts 每行首字符下标（升序）
 * @param {number} idx
 * @returns {number}
 */
function lineIndexAt(starts, idx) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= idx) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * 上下文判定法（第二层 ①）：给一处写请求定性质。
 *
 * 取「离写请求最近的一行含 URL 的代码」作为依据，而不是整份文件：
 * 同一个文件里既有 login 又有业务写是常态。
 *
 * @param {string[]} lines 全文行数组
 * @param {number} lineIdx 写请求所在行（0-based）
 * @returns {{verdict: 'cdp'|'login'|'business', url: string|null, evidenceLine: number|null}}
 */
function classifyWriteSite(lines, lineIdx) {
  const order = [0];
  for (let d = 1; d <= Math.max(CTX_UP, CTX_DOWN); d += 1) {
    if (d <= CTX_UP) order.push(-d); // 先上后下：URL 通常写在方法名之前（多行对象/多参调用）
    if (d <= CTX_DOWN) order.push(d);
  }

  for (const delta of order) {
    const i = lineIdx + delta;
    if (i < 0 || i >= lines.length) continue;
    const text = lines[i];
    if (!text) continue;

    const urlMatch = text.match(RE_URL_TOKEN);
    if (urlMatch) {
      const url = urlMatch[0];
      if (RE_LOGIN_URL.test(url)) return { verdict: 'login', url, evidenceLine: i + 1 };
      if (RE_CDP_URL.test(url)) return { verdict: 'cdp', url, evidenceLine: i + 1 };
      return { verdict: 'business', url, evidenceLine: i + 1 };
    }

    // 只有 CDP 标记、没有 URL 的行（如 webSocketDebuggerUrl 单独一行）
    if (RE_CDP_MARK.test(text)) return { verdict: 'cdp', url: null, evidenceLine: i + 1 };
  }

  // 上下 6/2 行都找不到 URL：判不了就不放过（宁可多要求一个标注，也不要漏一个写库脚本）
  return { verdict: 'business', url: null, evidenceLine: null };
}

/**
 * 判断脚本是否「有写副作用」，返回证据清单。
 *
 * TODO（保留，不在本次实现）：若将来出现 `fs.writeFile('data/…')` 直写脚本，
 * 在这里补一条 A2 模式；实测当前仓库 0 命中，写了就是死代码。
 *
 * @param {string} src
 * @param {string[]} lines
 * @param {number[]} starts
 * @returns {{http: Array, store: Array, declared: Array}}
 */
function findSideEffects(src, lines, starts) {
  const http = [];
  const store = [];
  const declared = [];
  const seen = new Set();

  // A1 写请求
  RE_WRITE_VERB.lastIndex = 0;
  let m = RE_WRITE_VERB.exec(src);
  while (m !== null) {
    const lineIdx = lineIndexAt(starts, m.index);
    const cls = classifyWriteSite(lines, lineIdx);
    const key = `http|${m[1]}|${lineIdx + 1}`;
    if (!seen.has(key)) {
      seen.add(key);
      http.push({
        kind: 'http',
        verb: m[1],
        line: lineIdx + 1,
        verdict: cls.verdict,
        url: cls.url,
        evidenceLine: cls.evidenceLine,
        text: (lines[lineIdx] || '').trim(),
      });
    }
    m = RE_WRITE_VERB.exec(src);
  }

  // A2 写 store
  for (const p of STORE_WRITE_PATTERNS) {
    p.re.lastIndex = 0;
    let sm = p.re.exec(src);
    while (sm !== null) {
      const lineIdx = lineIndexAt(starts, sm.index);
      const key = `store|${p.kind}|${lineIdx + 1}`;
      if (!seen.has(key)) {
        seen.add(key);
        store.push({
          kind: p.kind,
          label: p.label,
          line: lineIdx + 1,
          text: (lines[lineIdx] || '').trim(),
        });
      }
      // 零宽匹配保护：正常不会发生，防死循环
      if (sm.index === p.re.lastIndex) p.re.lastIndex += 1;
      sm = p.re.exec(src);
    }
  }

  // A3 显式声明
  const declRe = new RegExp(RE_DECLARED.source, 'g');
  let dm = declRe.exec(src);
  while (dm !== null) {
    const lineIdx = lineIndexAt(starts, dm.index);
    declared.push({ kind: 'declared', line: lineIdx + 1, text: (lines[lineIdx] || '').trim() });
    dm = declRe.exec(src);
  }

  return { http, store, declared };
}

/**
 * 隔离实例识别（第二层 ②）。
 * @param {string} src
 * @returns {{isolated: boolean, reasons: string[], liveBase: boolean}}
 */
function detectIsolation(src) {
  const reasons = ISOLATION_MARKERS.filter((mk) => mk.re.test(src)).map((mk) => mk.label);
  const liveBase = RE_LIVE_BASE.test(src);
  // dataDir 只作佐证（弱标记），单独出现不算隔离证据 —— 见 RE_WEAK_TEMPDIR 处的说明
  if (reasons.length > 0 && RE_WEAK_TEMPDIR.test(src)) reasons.push('临时 dataDir');
  // 反向保护：有线上基址/真实数据目录时豁免失效（防「隔离引擎 + 线上写入」混写脚本被兜掉）
  const isolated = reasons.length > 0 && !liveBase;
  return { isolated, reasons, liveBase };
}

/**
 * 合规三检查。
 * @param {string} src
 * @param {string[]} lines
 * @returns {{compliant: boolean, missing: string[], detail: Object}}
 */
function checkCompliance(src, lines) {
  const header = lines.slice(0, HEADER_LINES).join('\n');
  const headerArr = lines.slice(0, HEADER_LINES);

  // ① 效果警示（只认文件头 40 行）
  const headerHit = headerArr.find((l) => RE_WARNING.test(l));
  const warnLine = headerArr.indexOf(headerHit) >= 0 ? headerArr.indexOf(headerHit) + 1 : null;
  const hasWarning = Boolean(headerHit);
  // 警示写在 40 行之外时给出位置，便于补注释（不因它放宽判据）
  let warningOutside = null;
  if (!hasWarning) {
    const idx = lines.findIndex((l) => RE_WARNING.test(l));
    if (idx >= 0) warningOutside = idx + 1;
  }

  // ② 还原说明（"有还原语义" 且 "有具体手段"）
  const restoreWord = RE_RESTORE_WORD.test(src);
  const restoreMeans = RE_RESTORE_MEANS.test(src);
  const hasRestore = restoreWord && restoreMeans;

  // ③ 目标范围（只认文件头 40 行）
  const hasScope = RE_SCOPE.test(header);

  const missing = [];
  if (!hasWarning) missing.push('效果警示');
  if (!hasRestore) missing.push('还原说明');
  if (!hasScope) missing.push('目标范围');

  return {
    compliant: missing.length === 0,
    missing,
    detail: {
      hasWarning,
      warningLine: warnLine,
      warningOutsideHeader: warningOutside,
      restoreWord,
      restoreMeans,
      hasRestore,
      hasScope,
    },
  };
}

/**
 * 分析单个脚本。
 * @param {string} fileName
 * @param {string} src
 * @returns {Object}
 */
function analyzeFile(fileName, src) {
  const { lines, starts } = splitLines(src);
  const eff = findSideEffects(src, lines, starts);
  const bizSites = eff.http.filter((s) => s.verdict === 'business');
  const iso = detectIsolation(src);

  const evidence = [];
  for (const s of bizSites) evidence.push(`业务写请求 ${s.verb}（第 ${s.line} 行${s.url ? ' → ' + s.url : ''}）`);
  for (const s of eff.store) evidence.push(`写 store ${s.label}（第 ${s.line} 行）`);
  for (const s of eff.declared) evidence.push(`显式声明副作用（第 ${s.line} 行）`);

  const hasSideEffect = evidence.length > 0;

  const result = {
    file: fileName,
    hasSideEffect,
    status: 'pass', // pass / fail / exempt / clean
    evidence,
    isolated: iso.isolated,
    isolationReasons: iso.reasons,
    liveBase: iso.liveBase,
    compliant: null,
    missing: [],
    detail: null,
    sites: {
      httpBusiness: bizSites.map((s) => ({ verb: s.verb, line: s.line, url: s.url, text: s.text })),
      httpIgnored: eff.http
        .filter((s) => s.verdict !== 'business')
        .map((s) => ({ verb: s.verb, line: s.line, url: s.url, verdict: s.verdict })),
      store: eff.store,
    },
  };

  if (!hasSideEffect) {
    result.status = 'clean';
    return result;
  }

  if (iso.isolated) {
    result.status = 'exempt';
    return result;
  }

  const comp = checkCompliance(src, lines);
  result.compliant = comp.compliant;
  result.missing = comp.missing;
  result.detail = comp.detail;
  result.status = comp.compliant ? 'pass' : 'fail';
  return result;
}

/**
 * 解析命令行参数。
 * 未知参数一律按「脚本自身异常」处理（退出码 2），避免拼错参数被当成「全部合规」。
 * @param {string[]} argv
 * @returns {{dir: string, json: boolean, verbose: boolean, help: boolean}}
 */
function parseArgs(argv) {
  const out = {
    dir: fileURLToPath(new URL('.', import.meta.url)),
    json: false,
    verbose: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--verbose' || a === '-v') out.verbose = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--dir') {
      const v = argv[i + 1];
      if (!v) throw new Error('--dir 需要一个目录参数');
      out.dir = path.resolve(process.cwd(), v);
      i += 1;
    } else if (a.startsWith('--dir=')) out.dir = path.resolve(process.cwd(), a.slice(6));
    else throw new Error(`未知参数：${a}（可用：--json / --verbose / --dir <路径> / --help）`);
  }
  return out;
}

/** 帮助文本 */
function usageText() {
  return [
    '用法：node scripts/check_script_sideeffects_20261210.mjs [选项]',
    '',
    '检查 scripts/ 下「有写副作用」的脚本是否声明了效果警示、还原路径、目标范围。',
    '',
    '选项：',
    '  --json             只输出机器可读 JSON（便于接入 verify_all）',
    '  --verbose          额外打印每处写请求/写 store 的原始行与归类依据',
    '  --dir <路径>       换扫描目录（默认 scripts/，反向验证用）',
    '  --help             显示本帮助',
    '',
    '退出码：0 全部合规 / 1 有不合规 / 2 脚本自身异常',
  ].join('\n');
}

/**
 * 列出待扫描文件：根目录 .mjs / .js，排除自身与明确排除项。
 * @param {string} dir
 * @returns {string[]} 文件名（不带路径，已排序）
 */
function listScripts(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const names = [];
  for (const e of entries) {
    if (!e.isFile()) continue; // 子目录（hooks/ lib/ _oneoff/ rules/ __pycache__）不扫
    const n = e.name;
    if (!/\.(?:mjs|js)$/i.test(n)) continue;
    if (n === SELF_FILE) continue; // 见文件头「扫描范围」
    if (/_offline|_simulate/i.test(n)) continue; // 任务卡排除项
    names.push(n);
  }
  names.sort((a, b) => a.localeCompare(b));
  return names;
}

/**
 * 主流程。
 * @returns {number} 退出码
 */
function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    // 参数错属于「脚本自身异常」：绝不能静默变成 0/1
    if (process.argv.includes('--json')) {
      process.stdout.write(JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, errors: [String(e.message)] }, null, 2) + '\n');
    } else {
      console.error(`[sideeffect] 参数错误：${e.message}`);
    }
    return EXIT_UNEXPECTED;
  }

  if (opts.help) {
    process.stdout.write(usageText() + '\n');
    return EXIT_OK;
  }

  // ---- 目录校验：不存在 / 不是目录 → 2（不得是 1）----
  let stat;
  try {
    stat = fs.statSync(opts.dir);
  } catch {
    const msg = `扫描目录不存在：${opts.dir}`;
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, dir: opts.dir, errors: [msg] }, null, 2) + '\n');
    } else {
      console.error(`[sideeffect] ${msg}`);
      console.error('[sideeffect] 退出码 2（脚本自身异常）：路径错了不是「不合规」，别去补注释');
    }
    return EXIT_UNEXPECTED;
  }
  if (!stat.isDirectory()) {
    const msg = `扫描路径不是目录：${opts.dir}`;
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, dir: opts.dir, errors: [msg] }, null, 2) + '\n');
    } else {
      console.error(`[sideeffect] ${msg}`);
    }
    return EXIT_UNEXPECTED;
  }

  // ---- 读文件（任一读取/分析失败 → 2）----
  let names;
  try {
    names = listScripts(opts.dir);
  } catch (e) {
    const msg = `读取目录失败：${e.message}`;
    if (opts.json) {
      process.stdout.write(JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, dir: opts.dir, errors: [msg] }, null, 2) + '\n');
    } else {
      console.error(`[sideeffect] ${msg}`);
    }
    return EXIT_UNEXPECTED;
  }

  const results = [];
  const errors = [];
  for (const n of names) {
    try {
      const src = fs.readFileSync(path.join(opts.dir, n), 'utf8');
      results.push(analyzeFile(n, src));
    } catch (e) {
      errors.push(`${n}：${e.message}`);
    }
  }

  if (errors.length > 0) {
    if (opts.json) {
      process.stdout.write(
        JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, dir: opts.dir, errors }, null, 2) + '\n',
      );
    } else {
      for (const msg of errors) console.error(`[sideeffect] 读文件失败 ${msg}`);
      console.error('[sideeffect] 退出码 2（脚本自身异常）：文件读不全时不给合规结论');
    }
    return EXIT_UNEXPECTED;
  }

  // ---- 汇总 ----
  const sideEffectResults = results.filter((r) => r.hasSideEffect);
  const exempted = sideEffectResults.filter((r) => r.status === 'exempt');
  const judged = sideEffectResults.filter((r) => r.status !== 'exempt');
  const failed = judged.filter((r) => r.status === 'fail');
  const passed = judged.filter((r) => r.status === 'pass');
  const missWarning = judged.filter((r) => r.missing.includes('效果警示')).length;
  const missRestore = judged.filter((r) => r.missing.includes('还原说明')).length;
  const missScope = judged.filter((r) => r.missing.includes('目标范围')).length;

  const summary = {
    scanned: results.length,
    sideEffects: judged.length,
    compliant: passed.length,
    missingWarning: missWarning,
    missingRestore: missRestore,
    missingScope: missScope,
    exempted: exempted.length,
  };

  const exitCode = failed.length === 0 ? EXIT_OK : EXIT_VIOLATION;

  // ---- JSON 输出 ----
  if (opts.json) {
    const payload = {
      ok: exitCode === EXIT_OK,
      exitCode,
      generatedAt: new Date().toISOString(),
      dir: opts.dir,
      summary,
      scripts: results,
      errors: [],
    };
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    return exitCode;
  }

  // ---- 人读输出 ----
  const out = [];
  out.push(
    `[sideeffect] 扫描 ${results.length} 个脚本，识别有副作用 ${judged.length} 个` +
      `（另有 ${exempted.length} 个隔离实例已豁免）`,
  );

  const width = results.reduce((mx, r) => Math.max(mx, r.file.length), 0);
  const pad = (s) => s + ' '.repeat(Math.max(0, width - s.length));

  if (opts.verbose) {
    out.push('  ── 有副作用脚本的判定依据 ──');
    for (const r of judged) {
      out.push(`  · ${r.file}`);
      for (const ev of r.evidence) out.push(`      ${ev}`);
      for (const s of r.sites.httpIgnored) {
        out.push(`      （不计）${s.verb} 第 ${s.line} 行 → ${s.verdict === 'cdp' ? 'CDP 调试端点' : '登录端点'}`);
      }
    }
    out.push('  ' + '─'.repeat(Math.max(20, width)));
  }

  for (const r of failed) {
    const extra = [];
    for (const miss of r.missing) {
      if (miss === '效果警示' && r.detail && r.detail.warningOutsideHeader) {
        extra.push(`效果警示（⚠️ 在第 ${r.detail.warningOutsideHeader} 行，超出文件头 ${HEADER_LINES} 行）`);
      } else if (miss === '还原说明' && r.detail) {
        const why = r.detail.restoreWord ? '有「还原」字样但无具体还原手段' : '全文无「还原/回滚/恢复原状」';
        extra.push(`还原说明（${why}）`);
      } else {
        extra.push(miss);
      }
    }
    out.push(`  ✗ ${pad(r.file)} 缺「${extra.join('」「')}」`);
  }
  for (const r of passed) out.push(`  ✓ ${r.file}`);
  for (const r of exempted) {
    const why = r.isolationReasons.length > 0 ? r.isolationReasons.join(' + ') : '隔离实例';
    out.push(`  ⊘ ${pad(r.file)} 隔离实例，已豁免（${why}）`);
  }

  if (opts.verbose) {
    const cleaned = results.filter((r) => r.status === 'clean');
    out.push(`  ── 只读脚本 ${cleaned.length} 个（不要求标注）──`);
    for (const r of cleaned) out.push(`  · ${r.file}`);
  }

  out.push(
    `[sideeffect] 脚本 ${summary.scanned} / 有副作用 ${summary.sideEffects} / 合规 ${summary.compliant}` +
      ` / 缺失警示 ${summary.missingWarning} / 缺失还原说明 ${summary.missingRestore}` +
      ` / 缺失目标范围 ${summary.missingScope}`,
  );

  process.stdout.write(out.join('\n') + '\n');
  return exitCode;
}

let code = EXIT_UNEXPECTED;
try {
  code = main();
} catch (e) {
  // 兜底：任何未预期异常都是 2，绝不能让它落到 1（否则会被当成「有不合规」）
  if (process.argv.includes('--json')) {
    process.stdout.write(
      JSON.stringify({ ok: false, exitCode: EXIT_UNEXPECTED, errors: [`${e.name}: ${e.message}`] }, null, 2) + '\n',
    );
  } else {
    console.error(`[sideeffect] 脚本自身异常：${e && e.stack ? e.stack : e}`);
  }
  code = EXIT_UNEXPECTED;
}
process.exit(code);
