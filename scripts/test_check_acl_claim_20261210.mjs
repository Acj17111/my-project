#!/usr/bin/env node
/**
 * scripts/test_check_acl_claim_20261210.mjs
 * 校验器自检：把 M-1 的三个反向验证场景自动化（M-3 交付物 4）
 *
 * ---------------------------------------------------------------------------
 * 为什么需要「自检」，而不是人手做一遍反向验证
 * ---------------------------------------------------------------------------
 * 任务卡 0.2-③ 定死了：新检查脚本必须证明自己抓得到问题。本项目已有两次教训 ——
 * 「未做反向验证的测试看起来通过但实际无效」。人手做的问题在于：QA 每轮都要重来，
 * 而且一旦某次忘了做、或做错（比如篡改后没恢复），就再没人知道校验器到底还有没有效。
 *
 * 所以把三个场景写成脚本：每次跑都从零复现「篡改 → 报错 → 恢复 → 复原正确」，
 * 任何人一条命令就能确认校验器仍然有效。
 *
 * ---------------------------------------------------------------------------
 * ⚠️ 本脚本会临时篡改仓库内的两个文件（但必须还原）
 * ---------------------------------------------------------------------------
 *   ① scripts/lib/acl_claim_cases_20261210.mjs  —— 场景1：把一条 expect 改错
 *   ② shared/screen_acl.js                      —— 场景2：把屏 22 的 roles 加宽一个（后端仍拒绝的）角色
 *
 * 还原保障 = 「两重自动 + 一重手工」：
 *   ① try / finally：即使断言抛异常也把原文写回（每个篡改点独立包裹）；
 *   ② 回读校验：写回之后不是「相信写成功了」，而是重新读盘逐字符比对原文。
 *      比对失败的**不会被静默忽略** —— 会打印「★★★ 仓库已被污染 ★★★」并给出可用 .bak 路径；
 *   ③ 手工备份：篡改前把原文另存到 %TEMP%\acl-claim-selftest-backup\*.bak（路径会打印），
 *      供 ①② 都失效时人工复制还原。
 *
 * ⚠️ 关于进程信号兜底：SIGINT / SIGTERM 的 handler **在 Windows 上不生效**。
 *   Node 在 Windows 对 SIGINT/SIGTERM 一律无条件终止进程，handler 根本不会被调用。
 *   所以那两行只是「其它平台上的尽力而为」，**不构成保障层**，不能拿来当第 3 重保障吹。
 *   真正的保障是上面的 ①②③。若自检被强杀，请检查 git status 并看 .bak 目录。
 *
 * 之所以要这么小心：shared/screen_acl.js 是业务文件，残留篡改会污染仓库，
 * 而它恰恰是「菜单越宽」这个 bug 的载体，一旦残留等于把 bug 提交进去。
 * 另注意：scripts/lib/ 是 **untracked** 目录，`git checkout --` 救不回来，只能靠 .bak 复制。
 *
 * 运行：
 *   node scripts/test_check_acl_claim_20261210.mjs
 *   npm run selftest:aclclaim
 *
 * 退出码：
 *   0  三个场景全部按预期
 *   1  有场景未按预期（校验器或断言确实有问题）
 *   2  自检脚本自身没法跑（服务不可达导致基线不是 0、文件缺失、**还原失败导致仓库被污染**）
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const EXIT_OK = 0;
const EXIT_FAIL = 1;
const EXIT_UNEXPECTED = 2;

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CHECKER = path.join(ROOT, 'scripts', 'check_acl_claim_20261210.mjs');
const CASES_FILE = path.join(ROOT, 'scripts', 'lib', 'acl_claim_cases_20261210.mjs');
const ACL_FILE = path.join(ROOT, 'shared', 'screen_acl.js');
const BACKUP_DIR = path.join(os.tmpdir(), 'acl-claim-selftest-backup');

/** 备份目录保留的最近文件数（每跑一次 +2 个，不设上限会无限增长） */
const BACKUP_KEEP = 20;

/** 故意指向不存在的端口：场景3 用它证明「不可达 = 退出码 2，不是 1」 */
const UNREACHABLE_BASE = 'http://127.0.0.1:1';

/** 场景1 篡改的目标案例 id 与其原值 / 篡改值 */
// 【2026-12-15 方案 B】原目标 screen22-aib-denied（AI_BUDGET 视为 403）已随方案 B 改为
// screen22-aib-self（AI_BUDGET 视为 200）。场景1 改为篡改 screen22-aib-self 的 expect：
//   原值 200 → 篡改成 403，校验器应报「期望 403、实测 200」→ 退出码 1。
// 用「把对的改错」而非「把错的改对」，语义仍成立：断言失真 → 校验器必须报错。
const SCENARIO1_CASE_ID = "id: 'screen22-aib-self'";
const SCENARIO1_FROM = 'expect: 200';
const SCENARIO1_TO = 'expect: 403';

/** 场景2 篡改的目标：屏 22 的 roles 白名单（原文必须唯一，否则拒绝执行） */
// 方案 B 后屏 22 roles 为 ['PROJECT_ADMIN','OWNER','AI_BUDGET','AI_DOC']，后端对 AI_BUDGET 放行（200）。
// 要模拟「菜单比后端宽」（菜单放行 ∧ 后端 403 → FAIL），必须让菜单**放行**而后端**拒绝**。
// 做法：往 roles 里塞一个后端仍会 403 的角色 'DESIGN'（DESIGN 不在 AGENT_ROSTER_ROLES 白名单里）。
const SCENARIO2_FROM = "22: { grant: { roles: ['PROJECT_ADMIN', 'OWNER', 'AI_BUDGET', 'AI_DOC'] }";
const SCENARIO2_TO = "22: { grant: { roles: ['PROJECT_ADMIN', 'OWNER', 'AI_BUDGET', 'AI_DOC', 'DESIGN'] }";

/**
 * 篡改登记表：文件路径 → { original, backupPath }。
 * 只有「写回后回读比对成功」才从这里移除；留在表里的都视为「可能仍被污染」。
 */
const tamperedFiles = new Map();

/** 本次跑产生的 .bak 路径（跑完且确认干净才清理） */
const sessionBackups = [];

/**
 * 登记一次篡改：保存原文到内存 + 落一份 .bak 到临时目录。
 * @param {string} filePath 被篡改的文件
 * @param {string} original 原文
 * @returns {string} .bak 路径（写不出备份时返回空串：内存里的原文仍是权威来源）
 */
function registerRestore(filePath, original) {
  let backupPath = '';
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backupPath = path.join(BACKUP_DIR, `${path.basename(filePath)}.${stamp}.bak`);
    fs.writeFileSync(backupPath, original, 'utf8');
    sessionBackups.push(backupPath);
  } catch {
    backupPath = '';
  }
  tamperedFiles.set(filePath, { original, backupPath });
  return backupPath;
}

/**
 * 回读校验：磁盘内容是否与原文逐字符一致。
 * 「写回没抛异常」不等于「文件已还原」—— 只读属性、被占用、编码转换都可能让写入失效或走样。
 * 所以必须读回来比，而不是相信 writeFileSync 的返回值。
 * @param {string} filePath 文件
 * @param {string} original 原文
 * @returns {boolean}
 */
function verifyOriginal(filePath, original) {
  try {
    return fs.readFileSync(filePath, 'utf8') === original;
  } catch {
    return false;
  }
}

/**
 * 还原单个文件并回读校验。校验通过才从登记表移除。
 * @param {string} filePath 文件
 * @returns {boolean} 是否确认还原成功
 */
function restoreOne(filePath) {
  const rec = tamperedFiles.get(filePath);
  if (!rec) return true;
  try {
    fs.writeFileSync(filePath, rec.original, 'utf8');
  } catch {
    // 写不进去（只读 / 被占用 / 权限）不在这里静默吞掉，交给下面的回读校验判定
  }
  if (verifyOriginal(filePath, rec.original)) {
    tamperedFiles.delete(filePath);
    return true;
  }
  return false;
}

/**
 * 还原全部登记项，返回仍不一致的清单。
 * @returns {Array<{filePath:string, original:string, backupPath:string}>}
 */
function restoreAll() {
  const stillBad = [];
  for (const filePath of [...tamperedFiles.keys()]) {
    if (!restoreOne(filePath)) {
      stillBad.push({ filePath, ...tamperedFiles.get(filePath) });
    }
  }
  return stillBad;
}

/**
 * 打印「仓库已被污染」告警。
 * 为什么要这么醒目：此时本脚本以 2 退出，而「2 = 自检自身异常」很容易被读成「没事了」，
 * 实际上仓库里躺着一段篡改过的业务代码。必须让人无法忽略。
 * @param {Array} bad 仍不一致的文件清单
 */
function reportPollution(bad) {
  console.error('');
  console.error('★★★ 仓库已被污染 ★★★');
  for (const b of bad) {
    const rel = path.relative(ROOT, b.filePath).replace(/\\/g, '/');
    console.error(`  文件：${rel}`);
    console.error(`  备份：${b.backupPath || '（无可用备份，请用 git status 手工核对）'}`);
    if (b.backupPath) {
      console.error(`  请立即执行：copy "${b.backupPath}" "${rel.replace(/\//g, '\\')}"`);
    }
  }
  // scripts/lib/ 是 untracked 目录：git checkout 救不了它。这点必须写明，否则会有人白试一次
  if (bad.some((b) => path.relative(ROOT, b.filePath).replace(/\\/g, '/').startsWith('scripts/lib/'))) {
    console.error('  注意：scripts/lib/ 是 untracked 目录，`git checkout --` 救不回来，只能靠上面的 .bak 复制。');
  }
  console.error('  还原后请重跑 node scripts/test_check_acl_claim_20261210.mjs 与 git status 确认。');
}

/** 清理本次的 .bak。只在「确认仓库干净」后调用 —— 恢复失败时它是最后一道防线，不能删 */
function cleanupBackups() {
  for (const p of sessionBackups) {
    try { fs.unlinkSync(p); } catch { /* 删不掉也不影响结论 */ }
  }
  // 顺手按 mtime 只保留最近 BACKUP_KEEP 个：历史残留（含被强杀那几次）不该无限堆积
  try {
    const entries = fs.readdirSync(BACKUP_DIR)
      .filter((f) => f.endsWith('.bak'))
      .map((f) => ({ f, m: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m);
    for (const { f } of entries.slice(BACKUP_KEEP)) {
      try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch { /* 忽略单个失败 */ }
    }
  } catch { /* 目录不存在等情况无需处理 */ }
}

// Ctrl+C / 未捕获异常时尽力还原（Windows 上 SIGINT 不保证触发，见文件头说明）
process.on('SIGINT', () => { restoreAll(); process.exit(EXIT_UNEXPECTED); });
process.on('SIGTERM', () => { restoreAll(); process.exit(EXIT_UNEXPECTED); });
process.on('uncaughtException', (e) => {
  const bad = restoreAll();
  if (bad.length) reportPollution(bad);
  console.error('[selftest] 未捕获异常（退出码 2）：', e && e.message ? e.message : e);
  process.exit(EXIT_UNEXPECTED);
});
process.on('exit', () => { if (tamperedFiles.size) restoreAll(); });

/**
 * 执行一次校验器，返回退出码与合并输出。
 * 代理变量置空：本项目其它校验脚本（verify_all）也这么做，避免代理把本地请求带走。
 * @param {object} extraEnv 额外环境变量（如 ACL_CLAIM_BASE）
 * @returns {{code:number, out:string}}
 */
function runChecker(extraEnv = {}) {
  const r = spawnSync(process.execPath, [CHECKER], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 90000,
    env: {
      ...process.env,
      HTTPS_PROXY: '', HTTP_PROXY: '', https_proxy: '', http_proxy: '',
      ...extraEnv,
    },
  });
  if (r.error) throw r.error;
  return { code: r.status == null ? -1 : r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

/**
 * 取「有意义」的最后一行，用于失败诊断。
 * 不能直接取最后一行非空行：校验器末行固定是 `====...====` 分隔线，
 * 那样每条诊断都会变成一排等号，等于没有信息。
 * @param {string} out 合并输出
 * @returns {string}
 */
function lastLine(out) {
  const lines = String(out || '').split('\n').map((x) => x.trim()).filter((x) => x !== '');
  // 优先取摘要行（`[acl-claim] 断言 12 条 / 通过 12 / ...`），它最能说明结论
  const summary = [...lines].reverse().find((l) => l.includes('[acl-claim] 断言'));
  if (summary) return summary;
  // 退一步：跳过纯分隔线
  const meaningful = [...lines].reverse().find((l) => !/^[=\-]{3,}$/.test(l));
  return meaningful || '(无输出)';
}

/** 输出里是否含某个关键字（用于「stdout 含『越权可见』」这条断言） */
function hasText(out, needle) {
  return String(out || '').includes(needle);
}

/**
 * 读 git diff --stat，用于证明恢复干净。
 *
 * 「可用」的判据必须同时看 error 与 status：
 *   · r.error 只在 spawn 本身失败（git 不存在，ENOENT）时置位；
 *   · git 存在但执行失败时（非 git 仓库 / dubious ownership / index.lock 被占），
 *     status=128~129、stdout 为空、error=undefined。
 *   只判 error 会把这种「git 没跑成」误当成「diff 为空 = 干净」，断言就变成永真。
 * @param {string} absPath 绝对路径
 * @returns {{available:boolean, stat:string, note:string}}
 */
function gitDiffStat(absPath) {
  const rel = path.relative(ROOT, absPath).replace(/\\/g, '/');
  const r = spawnSync('git', ['diff', '--stat', '--', rel], { cwd: ROOT, encoding: 'utf8' });
  if (r.error) return { available: false, stat: '', note: `git 不可用（${r.error.code || r.error.message}）` };
  if (r.status !== 0) {
    const msg = String(r.stderr || '').trim().split('\n').filter(Boolean)[0] || `退出码 ${r.status}`;
    return { available: false, stat: '', note: `git 执行失败：${msg}` };
  }
  return { available: true, stat: String(r.stdout || '').trim(), note: '' };
}

/**
 * 构造场景1 的篡改内容：把 screen22-aib-self 的 expect 200 改成 403（方案 B 后）。
 * 定位方式为「先找案例 id，再找它之后第一个 expect: 200」，
 * 并校验该 expect 没有跨到下一条案例 —— 案例表结构变了就明确报错，而不是瞎改。
 * @param {string} src 原文
 * @returns {string} 篡改后的内容
 */
function tamperCaseExpect(src) {
  const idIdx = src.indexOf(SCENARIO1_CASE_ID);
  if (idIdx < 0) throw new Error(`案例表里找不到 ${SCENARIO1_CASE_ID}，场景1 无法定位篡改点`);
  const expIdx = src.indexOf(SCENARIO1_FROM, idIdx);
  if (expIdx < 0) throw new Error('screen22-aib-self 里找不到 expect: 200，场景1 无法执行');
  const nextIdIdx = src.indexOf("\n    id: '", idIdx + SCENARIO1_CASE_ID.length);
  if (nextIdIdx >= 0 && nextIdIdx < expIdx) {
    throw new Error('screen22-aib-self 里已不含 expect: 200（可能被改为别的值），场景1 无法执行');
  }
  return src.slice(0, expIdx) + SCENARIO1_TO + src.slice(expIdx + SCENARIO1_FROM.length);
}

/**
 * 构造场景2 的篡改内容：往屏 22 的 roles 里加一个后端仍 403 的角色 DESIGN（方案 B 后）。
 * 必须确认 needle 在原文件中唯一，否则 replace 会改错屏（屏 10/11/15/40 也用同一串 roles）。
 * @param {string} src 原文
 * @returns {string} 篡改后的内容
 */
function tamperScreenAcl(src) {
  const hits = src.split(SCENARIO2_FROM).length - 1;
  if (hits !== 1) {
    throw new Error(`屏 22 的 roles 白名单出现 ${hits} 次（应为 1 次），场景2 拒绝篡改以免改错屏`);
  }
  return src.replace(SCENARIO2_FROM, SCENARIO2_TO);
}

/** 步骤输出：统一成「标签：说明  ✓/✗」 */
function step(label, ok, detail) {
  return `  ${label}：${detail}  ${ok ? '✓' : '✗'}`;
}

/**
 * 场景1 · 断言失真
 * 篡改案例表的 expect → 校验器必须报 1（不是 0 不是 2）→ 恢复 → 必须报 0。
 * @returns {{title:string, steps:string[], ok:boolean}}
 */
function scenarioAssertDrift() {
  const steps = [];
  let ok = true;
  const original = fs.readFileSync(CASES_FILE, 'utf8');
  let tamperedOk = false;

  try {
    // 先算出篡改内容再写盘：如果定位失败，文件根本没被动过
    const tampered = tamperCaseExpect(original);
    const backupPath = registerRestore(CASES_FILE, original);
    fs.writeFileSync(CASES_FILE, tampered, 'utf8');
    tamperedOk = true;
    steps.push('  篡改：screen22-aib-self 的 expect 200 → 403');
    if (backupPath) steps.push(`  备份：${backupPath}`);

    const r1 = runChecker();
    const ok1 = r1.code === 1;
    ok = ok && ok1;
    steps.push(step('执行', ok1, `退出码 ${r1.code}，应为 1`));
    if (!ok1) steps.push(`      实际末行：${lastLine(r1.out)}`);
  } catch (e) {
    ok = false;
    steps.push(`  篡改：失败 —— ${e && e.message ? e.message : e}`);
  } finally {
    // 无论上面发生什么都要写回；写不进去会被回读校验发现
    restoreOne(CASES_FILE);
  }

  const same = verifyOriginal(CASES_FILE, original);
  ok = ok && same;
  steps.push(step('恢复', same, same ? '文件内容与备份逐字符一致' : '文件内容与备份不一致！'));

  if (tamperedOk && same) {
    const r2 = runChecker();
    const ok2 = r2.code === 0;
    ok = ok && ok2;
    steps.push(step('复验', ok2, `退出码 ${r2.code}，应为 0`));
    if (!ok2) steps.push(`      实际末行：${lastLine(r2.out)}`);
  }

  return { title: '[selftest] 场景1 断言失真', steps, ok };
}

/**
 * 场景2 · 菜单越宽（最重要）
 * 往屏 22 的 roles 里加 DESIGN（后端对 DESIGN 仍 403，方案 B 后）→ 校验器必须报 1
 * 且输出含「越权可见」→ 恢复 → 必须报 0，且 git diff 回到跑前基线。
 * 这一条同时验证三件事：校验器抓得到「菜单比后端宽」、能区分 1 与 2、以及真的把业务文件还原了。
 * @returns {{title:string, steps:string[], ok:boolean}}
 */
function scenarioMenuTooWide() {
  const steps = [];
  let ok = true;
  const original = fs.readFileSync(ACL_FILE, 'utf8');

  // 跑前基线：工作区里本来就可能有「别人未提交的改动」。
  // 判定「本次篡改是否已还原」应当比对「是否回到基线」，而不是「diff 是否为空」——
  // 否则只要仓库本来有未提交改动，场景2 就会误报 FAIL（方向是误报、安全，但噪音大）。
  const gitBaseline = gitDiffStat(ACL_FILE);

  let tamperedOk = false;
  try {
    const tampered = tamperScreenAcl(original);
    const backupPath = registerRestore(ACL_FILE, original);
    fs.writeFileSync(ACL_FILE, tampered, 'utf8');
    tamperedOk = true;
    steps.push("  篡改：屏 22 roles 加 'DESIGN'（后端 /api/v2/agents 对 DESIGN 仍 403）");
    if (backupPath) steps.push(`  备份：${backupPath}`);

    const r1 = runChecker();
    const codeOk = r1.code === 1;
    const textOk = hasText(r1.out, '越权可见');
    ok = ok && codeOk && textOk;
    steps.push(step('执行', codeOk, `退出码 ${r1.code}，应为 1`));
    steps.push(step('识别', textOk, textOk
      ? 'stdout 含「越权可见」'
      : `stdout 不含「越权可见」（末行：${lastLine(r1.out)}）`));
  } catch (e) {
    ok = false;
    steps.push(`  篡改：失败 —— ${e && e.message ? e.message : e}`);
  } finally {
    restoreOne(ACL_FILE);
  }

  const same = verifyOriginal(ACL_FILE, original);
  ok = ok && same;
  steps.push(step('恢复', same, same ? '文件内容与备份逐字符一致' : '文件内容与备份不一致！'));

  // 额外用 git 复核：即使内容比对通过，也要排除行尾/编码层面的差异
  const gitAfter = gitDiffStat(ACL_FILE);
  if (!gitBaseline.available || !gitAfter.available) {
    // 环境限制（非 git 仓库 / git 执行失败）不判失败，但要说清是「没验」而不是「验过干净」
    const why = !gitBaseline.available ? gitBaseline.note : gitAfter.note;
    steps.push(`  校验：跳过 git 复核（${why}），以内容比对为准`);
  } else {
    const clean = gitAfter.stat === gitBaseline.stat;
    ok = ok && clean;
    const baseDesc = gitBaseline.stat === '' ? '基线为空' : '基线的既有改动未受影响';
    steps.push(step('校验', clean, clean
      ? `git diff 与跑前基线一致（${baseDesc}）`
      : `git diff 与基线不一致：基线「${gitBaseline.stat.replace(/\n/g, ' / ') || '空'}」→ 现在「${gitAfter.stat.replace(/\n/g, ' / ') || '空'}」`));
  }

  if (tamperedOk && same) {
    const r2 = runChecker();
    const ok2 = r2.code === 0;
    ok = ok && ok2;
    steps.push(step('复验', ok2, `退出码 ${r2.code}，应为 0`));
    if (!ok2) steps.push(`      实际末行：${lastLine(r2.out)}`);
  }

  return { title: '[selftest] 场景2 菜单越宽', steps, ok };
}

/**
 * 场景3 · 服务不可达
 * 把地址指到不存在的端口 → 必须是 2（不是 1）。
 * 不篡改任何文件，故无恢复步骤。
 * 这条守的是「退出码语义」：环境坏了不能看起来像权限错了，否则会有人去改本来正确的代码。
 * @returns {{title:string, steps:string[], ok:boolean}}
 */
function scenarioServiceDown() {
  const steps = [`  执行：ACL_CLAIM_BASE=${UNREACHABLE_BASE}（故意指向不存在的端口）`];
  const r = runChecker({ ACL_CLAIM_BASE: UNREACHABLE_BASE });
  const ok = r.code === 2;
  steps.push(step('结果', ok, `退出码 ${r.code}，应为 2（不是 1）`));
  if (!ok) steps.push(`      实际末行：${lastLine(r.out)}`);
  return { title: '[selftest] 场景3 服务不可达', steps, ok };
}

/** 主流程 */
function main() {
  console.log('='.repeat(64));
  console.log('校验器自检：M-1 三个反向验证场景自动化');
  console.log('='.repeat(64));
  console.log(`校验器：${path.relative(ROOT, CHECKER).replace(/\\/g, '/')}`);
  console.log('');

  // 前置：文件必须在。缺文件说明仓库不完整，属「自检脚本自身没法跑」
  for (const [label, p] of [['校验器', CHECKER], ['案例表', CASES_FILE], ['菜单准入表', ACL_FILE]]) {
    if (!fs.existsSync(p)) {
      console.error(`[selftest] 缺少${label}：${p}`);
      return EXIT_UNEXPECTED;
    }
  }

  // 前置基线：服务没起或校验器本身就不绿时，三个场景的结论毫无意义，直接判 2
  const baseline = runChecker();
  if (baseline.code !== 0) {
    console.error(`[selftest] 基线异常：校验器当前退出码 ${baseline.code}（应先把 M-1 修到 0 再跑自检）`);
    console.error(`[selftest] 末行：${lastLine(baseline.out)}`);
    if (baseline.code === 2) {
      console.error('[selftest] 退出码 2 通常是服务未启动，请先 npm run serve');
    }
    // 上一次自检若被强杀，仓库里可能还躺着篡改 —— 此时「基线不是 0」其实是自己造成的
    console.error('[selftest] 若上次自检被强杀，仓库可能残留篡改，请先检查 git status 与上方备份目录。');
    return EXIT_UNEXPECTED;
  }
  console.log('[selftest] 基线：校验器退出码 0（服务可用，M-1 全绿）');
  console.log('');

  const scenarios = [];
  scenarios.push(scenarioAssertDrift());
  scenarios.push(scenarioMenuTooWide());
  scenarios.push(scenarioServiceDown());

  let passed = 0;
  let failed = 0;
  for (const s of scenarios) {
    console.log(s.title);
    for (const line of s.steps) console.log(line);
    console.log(`  → ${s.ok ? 'PASS' : 'FAIL'}`);
    console.log('');
    if (s.ok) passed += 1;
    else failed += 1;
  }

  // 收尾前确认仓库真的干净：登记表还有项，说明某文件没还原成功
  const bad = restoreAll();
  console.log('-'.repeat(64));
  if (bad.length) {
    reportPollution(bad);
    console.log(`[selftest] ${scenarios.length} 个场景 / 通过 ${passed} / 失败 ${failed} / 仓库已被污染，见上`);
    console.log('='.repeat(64));
    return EXIT_UNEXPECTED;
  }
  // 确认干净才清理本次 .bak（恢复失败时那些文件是最后一道防线，绝不能删）
  cleanupBackups();
  console.log(`[selftest] ${scenarios.length} 个场景 / 通过 ${passed} / 失败 ${failed}`);
  console.log('='.repeat(64));
  return failed === 0 ? EXIT_OK : EXIT_FAIL;
}

let code;
try {
  code = main();
} catch (e) {
  const bad = restoreAll();
  if (bad.length) reportPollution(bad);
  console.error('');
  console.error('[selftest] 自检脚本自身异常（退出码 2）：', e && e.message ? e.message : e);
  console.error(`[selftest] 备份目录：${BACKUP_DIR}`);
  if (!bad.length) console.error('[selftest] 已确认被篡改文件全部还原（逐字符比对一致）。');
  code = EXIT_UNEXPECTED;
}
process.exit(code);
