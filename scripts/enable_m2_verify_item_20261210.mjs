/**
 * M-2 落地后自动推进 22 → 23 项：检测就绪 → 启用 → 验证 → 反馈
 *
 * ============================================================================
 * 一、术语说明（本脚本里反复出现的三个数字/代号，各指什么）
 * ============================================================================
 *
 * 【M-2】= 任务卡 TC-RECT-20261210-01 的里程碑 M-2「脚本副作用标注检查」
 *   交付物：scripts/check_script_sideeffects_20261210.mjs
 *   作用：扫描 scripts/ 下有写操作的脚本，检查其文件头是否声明副作用与还原路径
 *   现状（2026-12-10）：**未实现**，故 verify_all 里只有占位注释，未登记该项
 *
 * 【22】= 当前质量体检（npm run verify）的**检查项数**
 *   构成：原 21 项 + M-3 接入的「权限断言实测」1 项 = 22
 *   权威来源：output/verify/latest.json 的 total 字段（不是数屏幕上的行，那会漏 SKIP 项）
 *
 * 【23】= M-2 落地并接入后的目标项数
 *   构成：22 + 「脚本副作用标注」1 项 = 23
 *   达标依据：任务卡 M-3-C 验收标准第 1 条「接入后 npm run verify 总项数 ≥ 23」
 *
 * 【占位位】= scripts/verify_all_20261207.mjs:1076-1091
 *   一段被 `// ` 注释掉的接入代码。M-2 脚本就绪后取消注释即完成接入。
 *   本脚本的核心动作就是「安全地把这段注释解开」。
 *
 * ============================================================================
 * 二、依赖环境
 * ============================================================================
 *   · Node.js ≥ 18（需要全局 fetch，但本脚本实际只用 fs/child_process/path）
 *   · 项目根目录须含 package.json（"type": "module"），本脚本按 ESM 加载
 *   · `npm run verify:quick` 可执行（依赖 node，不需要网络、不需要服务在跑）
 *   · git 可用（仅用于「改动前是否干净」的提示，不可用不阻断）
 *   · **不依赖**：运行中的 HTTP 服务（体检里的「权限断言实测」在服务不可达时记 SKIP，
 *     不影响项数统计，故本脚本可在无服务环境下运行）
 *
 * ============================================================================
 * 三、触发条件（何时该跑这个脚本）
 * ============================================================================
 *   前置：M-2 的交付脚本已存在 → scripts/check_script_sideeffects_20261210.mjs
 *   若不存在，脚本进入 NOT_READY 状态并直接退出（退出码 3），不做任何改动。
 *
 * ============================================================================
 * 四、可重复执行性（幂等设计）
 * ============================================================================
 *   本脚本是一个**状态机**，可反复运行，每次根据当前实际状态决定动作：
 *
 *     状态 A · 未就绪       : M-2 脚本不存在          → 不改动，退出 3
 *     状态 B · 就绪未启用   : 脚本在、占位仍注释      → 取消注释 → 验证 → 退出 0/1
 *     状态 C · 已启用但项数不对 : 已取消注释但 ≠23     → 只报告，不重复改，退出 1
 *     状态 D · 已达 23       : 已是 23 项             → 验证通过即可，退出 0
 *
 *   因此重复运行是安全的：第二次运行会识别出「已在状态 C/D」，不会二次取消注释
 *   （二次取消不会报错但会破坏缩进，故用状态检测避免）。
 *
 *   退出码：
 *     0 = 达标（23 项，该项 PASS）
 *     1 = 验证失败（已做改动但结果不符预期）
 *     2 = 脚本自身异常（未预期错误）
 *     3 = 未就绪（M-2 脚本不存在，未做任何改动）
 *     4 = 拒绝执行（工作区有未提交改动，为避免覆盖用户改动而中止）
 *
 * ============================================================================
 * 五、用法
 * ============================================================================
 *   node scripts/enable_m2_verify_item_20261210.mjs            # 正常执行
 *   node scripts/enable_m2_verify_item_20261210.mjs --dry-run  # 只检测与预演，不写任何文件
 *   node scripts/enable_m2_verify_item_20261210.mjs --force    # 工作区不干净也继续（慎用）
 *   node scripts/enable_m2_verify_item_20261210.mjs --json     # 额外输出机器可读结果
 *
 * ============================================================================
 * 六、已实测的路径（2026-12-10，用一个临时桩模拟 M-2 就绪）
 * ============================================================================
 *   A 未就绪      M-2 不存在                    → 不改动，exit 3 · 占位位显示「第 1076 行」
 *   B 就绪未启用  桩存在 + 占位为注释            → 取消 5 行注释 → 22 → 23，exit 0
 *   幂等重跑      再跑一次（已在 23）            → 识别状态 D，「不重复取消注释」，exit 0
 *   故障态       桩返回 exit 1（真实发现缺失）    → 项数仍 23 但等级 FAIL → 判失败，exit 1
 *   工作区脏      有新文件未提交                 → 拒绝执行，exit 4（--force 可越过）
 *   dry-run      预演，不写文件                  → exit 0，文件未变
 *
 * 【验证后的清理】桩已删除、verify_all 已 git checkout 还原，仓库回到 22 项。
 * 桩从未进入版本库，本脚本的验证不依赖它常驻。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const VERIFY_ALL = path.join(ROOT, 'scripts', 'verify_all_20261207.mjs');
const M2_SCRIPT = path.join(ROOT, 'scripts', 'check_script_sideeffects_20261210.mjs');
const LATEST_JSON = path.join(ROOT, 'output', 'verify', 'latest.json');

/** 占位块的识别锚点：起始标题行 与 必须被取消注释的 5 行 */
const PLACEHOLDER_HEAD = '// ── 16. 脚本副作用标注（M-2，暂未启用）';
const ITEM_NAME = '脚本副作用标注';
const TARGET_COUNT = 23;
const BASELINE_COUNT = 22;

const ARGV = process.argv.slice(2);
const DRY_RUN = ARGV.includes('--dry-run');
const FORCE = ARGV.includes('--force');
const JSON_OUT = ARGV.includes('--json');

// ── 日志 ────────────────────────────────────────────────────────────────
const LOG = [];
const t0 = Date.now();
function log(step, level, msg) {
  const elapsed = String(Date.now() - t0).padStart(5, ' ');
  const line = `[+${elapsed}ms] [${step}] ${msg}`;
  LOG.push({ step, level, msg, elapsed: Date.now() - t0 });
  const icon = { INFO: '·', OK: '✓', FAIL: '✗', WARN: '!', SKIP: '-' }[level] || '·';
  console.log(`${icon} ${line}`);
}
function section(title) {
  console.log('');
  console.log('─'.repeat(72));
  console.log(title);
  console.log('─'.repeat(72));
}

// ── 工具 ────────────────────────────────────────────────────────────────
function run(cmd, args, opts = {}) {
  try {
    const out = execFileSync(cmd, args, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: opts.timeout || 300000,
      env: { ...process.env, HTTPS_PROXY: '', HTTP_PROXY: '', https_proxy: '', http_proxy: '' },
    });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status == null ? -1 : e.status, out: (e.stdout || '') + (e.stderr || '') };
  }
}

function readCount() {
  // 项数的**唯一权威来源**是 latest.json 的 total。
  // 不去 parse 终端输出：那要处理 SKIP 行、提示语、两行一组的 hint，容易数错。
  if (!fs.existsSync(LATEST_JSON)) return { ok: false, reason: 'latest.json 不存在（还没跑过 verify）' };
  try {
    const j = JSON.parse(fs.readFileSync(LATEST_JSON, 'utf8'));
    const hasItem = (j.results || []).some((r) => r && r.name === ITEM_NAME);
    return { ok: true, total: j.total, level: j.level, failCount: j.failCount, hasItem, results: j.results || [] };
  } catch (e) {
    return { ok: false, reason: `latest.json 解析失败：${e.message}` };
  }
}

function itemLevel(count) {
  const r = (count.results || []).find((x) => x && x.name === ITEM_NAME);
  return r ? r.level : null;
}

function gitDirty() {
  const r = run('git', ['status', '--porcelain']);
  if (r.code !== 0) return { available: false, dirty: false, files: [] };
  const files = r.out.split('\n').map((s) => s.trim()).filter(Boolean);
  // 本脚本自身会改 verify_all，所以「只在 verify_all 有改动」也算脏
  return { available: true, dirty: files.length > 0, files };
}

/** 状态判定：返回 A/B/C/D */
/**
 * 检查 M-2 脚本「是否真的可用」（不只是存在）。
 *
 * 【为什么必须有这一步 — 2026-12-10 实测缺陷】
 * 原判据只有 `fs.existsSync(M2_SCRIPT)`。用一个语法错误的桩测试时，脚本被判为
 * 「状态 B · 就绪」，于是**执行了取消注释**，把 verify_all 改成 23 项 ——
 * 一个跑都跑不起来的 M-2 被接进了体检链。虽然最后「该项等级为 PASS」拦住了并报 exit 1，
 * 但「不该改文件的时候改了文件」是设计缺陷，靠事后兜底救不回来。
 *
 * 【判据设计】分三层，任一层不通过都算「不可用」：
 *   ① 语法：node --check 必须通过（拦语法错、模块解析错）
 *   ② 可执行：实际跑一次，退出码必须是 0 或 1
 *      - 0 = 全部合规，1 = 有缺失，两者都是「正常工作」
 *      - 2 = 它自己说「没跑起来」→ 不可用
 *      - 超时/被杀（-1）→ 不可用
 *   ③ 有输出：stdout 非空（拦「跑通了但啥也没说」的空壳）
 *
 * 【为什么不只看 exit code】exit 0 也可能是个 `process.exit(0)` 的空壳，
 * 所以再加一条 stdout 非空。三条都过才算真就绪。
 *
 * @returns {{usable: boolean, reason: string, code: number|null}}
 */
function checkM2Usable() {
  if (!fs.existsSync(M2_SCRIPT)) {
    return { usable: false, reason: '文件不存在', code: null };
  }

  // ① 语法检查
  const syn = run('node', ['--check', M2_SCRIPT]);
  if (syn.code !== 0) {
    const first = syn.out.trim().split('\n').filter(Boolean).slice(0, 2).join(' | ');
    return { usable: false, reason: `语法错误：${first}`, code: syn.code };
  }

  // ② 实际试跑（超时 60s，M-2 是纯文件扫描，正常远低于此）
  const r = run('node', [M2_SCRIPT], { timeout: 60000 });
  if (r.code === 2) {
    return { usable: false, reason: '脚本自报「没跑起来」（退出码 2）', code: 2 };
  }
  if (r.code !== 0 && r.code !== 1) {
    return { usable: false, reason: `退出码 ${r.code} 不是 0/1（超时、被杀或崩溃）`, code: r.code };
  }

  // ③ 有输出：空壳过不了
  if (!r.out || !r.out.trim()) {
    return { usable: false, reason: '执行成功但没有任何输出（可能是空壳脚本）', code: r.code };
  }

  return { usable: true, reason: `可用（退出码 ${r.code}，有输出）`, code: r.code };
}

function detectState() {
  const m2Exists = fs.existsSync(M2_SCRIPT);
  // 行尾归一化：下面按 \n 切分算行号，CRLF 会使行号偏移
  const src = fs.readFileSync(VERIFY_ALL, 'utf8').replace(/\r\n/g, '\n');
  // 注意：headIdx 是**字符偏移**，不是行号。日志里要显示行号需另行换算，
  // 否则会打出「第 39910 行」这种明显错误（char offset 被当行号用）。
  const headIdx = src.indexOf(PLACEHOLDER_HEAD);
  const headLine = headIdx >= 0 ? src.slice(0, headIdx).split('\n').length : -1;
  // 已启用 = 存在可执行的 record('脚本副作用标注' 调用（不带 // 前缀）
  const activeRe = /^\s*(?:else\s+)?record\('脚本副作用标注'/m;
  const active = activeRe.test(src);
  const count = readCount();

  // 【就绪 = 存在 且 可用】—— 2026-12-10 修：原只看 existsSync，导致语法错的 M-2
  // 也被判就绪并改写了 verify_all。现在不可用的一律归状态 A（未就绪），不动任何文件。
  const m2 = checkM2Usable();
  const base = { m2Exists, m2, headIdx, headLine, active, count };

  if (!m2Exists) return { state: 'A', ...base };
  if (!m2.usable) return { state: 'A', ...base };   // ← 关键：存在但不可用也归 A
  if (!active) return { state: 'B', ...base };
  if (count.ok && count.total === TARGET_COUNT) return { state: 'D', ...base };
  return { state: 'C', ...base };
}

/**
 * 取消占位块的注释。
 *
 * 【只做精确替换，不做「全文去注释」】——全文替换会误伤其它注释。
 * 做法：定位占位标题行，从其后的 5 行可执行代码里，每行去掉行首 `// ` 前缀。
 * 只处理这 5 行，其余注释（说明文字）保留原样，因为它们是给后人看的口径说明。
 */
function uncommentPlaceholder(src) {
  const lines = src.split('\n');
  const headIdx = lines.findIndex((l) => l.startsWith(PLACEHOLDER_HEAD));
  if (headIdx < 0) return { ok: false, reason: '找不到占位标题行' };

  // 从标题行往下找第一行形如 `// const se = run(` 的代码行
  let start = -1;
  for (let i = headIdx + 1; i < lines.length; i += 1) {
    if (/^\/\/\s*const se = run\(/.test(lines[i])) { start = i; break; }
    // 若先遇到非注释的空行，说明结构变了，停止
    if (lines[i].trim() === '' && i > headIdx + 1) break;
  }
  if (start < 0) return { ok: false, reason: '找不到 `// const se = run(` 起始行' };

  // 收集从 start 开始的连续 `// ` 代码行（含缩进续行），直到遇到空行
  const touched = [];
  for (let i = start; i < lines.length; i += 1) {
    if (lines[i].trim() === '') break;
    if (!/^\/\/\s?/.test(lines[i])) break;
    // 只解掉一层 `// `，保留原有缩进（原缩进在 `// ` 之后）
    touched.push({ i, before: lines[i], after: lines[i].replace(/^\/\/\s?/, '') });
  }
  if (touched.length < 5) {
    return { ok: false, reason: `预期至少 5 行待启用代码，实际匹配到 ${touched.length} 行` };
  }
  for (const t of touched) lines[t.i] = t.after;
  return { ok: true, text: lines.join('\n'), touched };
}

// ── 主流程 ──────────────────────────────────────────────────────────────
function main() {
  section('M-2 落地检测 · 22 → 23 项自动推进');
  log('init', 'INFO', `项目根目录：${ROOT}`);
  log('init', 'INFO', `模式：${DRY_RUN ? '预演（不写文件）' : '实际执行'}${FORCE ? ' · --force' : ''}`);

  // ── 第 0 步：前置检查 ────────────────────────────────────────────────
  section('第 0 步 · 前置检查');
  for (const [label, p] of [['verify_all', VERIFY_ALL], ['package.json', path.join(ROOT, 'package.json')]]) {
    if (!fs.existsSync(p)) {
      log('pre', 'FAIL', `${label} 不存在：${p}`);
      return finish(2, '前置文件缺失，无法执行');
    }
    log('pre', 'OK', `${label} 存在`);
  }

  const st = detectState();
  log('pre', 'INFO', `M-2 脚本（${path.basename(M2_SCRIPT)}）：${st.m2Exists ? '已存在' : '不存在'}`);
  if (st.m2Exists) {
    // 把「可用性」当场报出来，而不是等到状态判定时才说 —— 三件事一次看清：
    // 文件在不在 / 能不能跑 / 为什么不能跑
    log('pre', st.m2.usable ? 'OK' : 'FAIL', `可用性检查：${st.m2.reason}`);
  }
  log('pre', 'INFO', `占位位：${st.headLine >= 0 ? `位于第 ${st.headLine} 行` : '未找到'}`);
  log('pre', 'INFO', `接入代码当前：${st.active ? '已启用（未注释）' : '仍为注释（未启用）'}`);

  // ── 第 1 步：触发条件判定 ────────────────────────────────────────────
  section('第 1 步 · 触发条件判定');
  if (st.state === 'A') {
    // 未就绪有两种成因，必须区分 —— 「文件没写」与「写了但跑不起来」的处置完全不同：
    // 前者去实现，后者去修 bug。若混成一句「不存在」，会让人白找一通。
    if (!st.m2Exists) {
      log('gate', 'SKIP', '状态 A · 未就绪：M-2 脚本不存在，不做任何改动');
      log('gate', 'INFO', `预期路径：${M2_SCRIPT}`);
      log('gate', 'INFO', '下一步：先完成 M-2 交付物 1（实现该脚本），再重跑本脚本');
      return finish(3, 'NOT_READY：M-2 尚未落地');
    }
    log('gate', 'SKIP', `状态 A · 未就绪：M-2 脚本存在但**不可用**，不做任何改动`);
    log('gate', 'FAIL', `不可用原因：${st.m2.reason}`);
    log('gate', 'INFO', `路径：${M2_SCRIPT}`);
    log('gate', 'INFO', '下一步：先修好该脚本（能跑、退出码 0/1、有输出），再重跑本脚本');
    log('gate', 'INFO', '注意：本次**未修改 verify_all**，也**未取消任何注释** —— 坏脚本不会被接进体检链');
    return finish(3, `NOT_READY：M-2 存在但不可用（${st.m2.reason}）`);
  }
  log('gate', 'OK', `状态 ${st.state} · ${{
    B: '就绪未启用，可执行升级',
    C: '已启用但项数不符，仅报告不重复改动',
    D: '已达目标项数，仅做验证',
  }[st.state]}`);

  // ── 第 2 步：基线快照 ────────────────────────────────────────────────
  section('第 2 步 · 基线快照');
  const before = run('node', ['scripts/verify_all_20261207.mjs', '--skip-tests'], { timeout: 300000 });
  const beforeCount = readCount();
  if (!beforeCount.ok) {
    log('base', 'FAIL', beforeCount.reason);
    return finish(2, '无法读取基线项数');
  }
  log('base', beforeCount.total === BASELINE_COUNT ? 'OK' : 'WARN',
    `升级前项数：${beforeCount.total}${beforeCount.total === BASELINE_COUNT ? '（符合预期基线 22）' : `（预期 ${BASELINE_COUNT}，实际 ${beforeCount.total} —— 基线已漂移，请先确认）`}`);
  log('base', 'INFO', `结论：${beforeCount.level} · 失败 ${beforeCount.failCount} · 含「${ITEM_NAME}」项：${beforeCount.hasItem ? '是' : '否'}`);
  if (beforeCount.failCount > 0) {
    log('base', 'WARN', `基线本来就有 ${beforeCount.failCount} 项失败 —— 升级后无法区分是否为本次引入，建议先修基线`);
  }

  // ── 第 3 步：工作区安全检查 ──────────────────────────────────────────
  section('第 3 步 · 工作区安全检查');
  const g = gitDirty();
  if (!g.available) {
    log('safe', 'WARN', 'git 不可用，跳过工作区检查（不影响后续）');
  } else if (g.dirty && !FORCE) {
    log('safe', 'FAIL', `工作区有 ${g.files.length} 个未提交改动，为避免覆盖你的改动而中止：`);
    g.files.slice(0, 10).forEach((f) => log('safe', 'INFO', `  ${f}`));
    log('safe', 'INFO', '处置：先提交/暂存，或加 --force 强制继续（改动会被保留但不推荐）');
    return finish(4, 'REFUSED：工作区不干净');
  } else if (g.dirty) {
    log('safe', 'WARN', `工作区有 ${g.files.length} 个未提交改动，--force 已指定，继续`);
  } else {
    log('safe', 'OK', '工作区干净');
  }

  // ── 第 4 步：启用接入（取消注释）──────────────────────────────────────
  section('第 4 步 · 启用接入');
  if (st.state === 'B') {
    // 行尾归一化：uncommentPlaceholder 按行处理，CRLF 会残留 \r
    const src = fs.readFileSync(VERIFY_ALL, 'utf8').replace(/\r\n/g, '\n');
    const r = uncommentPlaceholder(src);
    if (!r.ok) {
      log('enable', 'FAIL', `取消注释失败：${r.reason}`);
      return finish(1, 'ENABLE_FAILED：占位块结构不符预期');
    }
    log('enable', 'OK', `定位到 ${r.touched.length} 行待启用代码（第 ${r.touched[0].i + 1}–${r.touched[r.touched.length - 1].i + 1} 行）`);
    for (const t of r.touched) log('enable', 'INFO', `  - ${t.before.trim().slice(0, 70)}`);

    if (DRY_RUN) {
      log('enable', 'SKIP', '--dry-run：不写入文件，预演结束');
      return finish(0, 'DRY_RUN_OK：预演通过，未做改动');
    }

    // 备份（用项目内的临时文件而非 /tmp —— 本项目曾因 /tmp 备份丢失而卡住）
    const bak = `${VERIFY_ALL}.bak.before-m2`;
    fs.writeFileSync(bak, src, 'utf8');
    log('enable', 'INFO', `已备份原文件：${path.basename(bak)}`);

    try {
      fs.writeFileSync(VERIFY_ALL, r.text, 'utf8');
      log('enable', 'OK', '已取消注释并写回 verify_all');
    } catch (e) {
      log('enable', 'FAIL', `写回失败：${e.message}`);
      log('enable', 'INFO', `原文件备份在：${bak}，可手工恢复`);
      return finish(1, 'WRITE_FAILED');
    }

    // 语法检查：写坏了必须立刻发现，不能带着坏文件去跑体检
    const chk = run('node', ['--check', 'scripts/verify_all_20261207.mjs']);
    if (chk.code !== 0) {
      log('enable', 'FAIL', '写回后语法检查未通过，正在回滚');
      fs.writeFileSync(VERIFY_ALL, src, 'utf8');
      log('enable', 'INFO', '已回滚到改动前内容');
      return finish(1, `SYNTAX_ERROR：${chk.out.trim().split('\n').slice(0, 3).join(' | ')}`);
    }
    log('enable', 'OK', '语法检查通过');
  } else if (st.state === 'C' || st.state === 'D') {
    log('enable', 'SKIP', `状态 ${st.state}：接入代码已启用，不重复取消注释`);
  }

  // ── 第 5 步：验证 22 → 23 ────────────────────────────────────────────
  section('第 5 步 · 验证新项数');
  const after = run('node', ['scripts/verify_all_20261207.mjs', '--skip-tests'], { timeout: 300000 });
  const afterCount = readCount();
  if (!afterCount.ok) {
    log('verify', 'FAIL', afterCount.reason);
    return finish(2, '无法读取升级后项数');
  }

  // 【判据设计的关键取舍】「项数达到 23」≠「升级成功」。
  // 若 M-2 本身报 FAIL（确有脚本未标注副作用），项数照样是 23，但功能是坏的。
  // 所以必须把「该项等级是否健康」也作为达标条件，否则脚本会在功能失效时谎报成功。
  //   PASS        → 健康
  //   FAIL        → M-2 真实发现（不是接入错误，但本次升级不能算通过）
  //   SKIP        → M-2 自己没跑起来，等于没验
  //   SKIP-BLOCKING → 不完整
  const level = itemLevel(afterCount);
  const levelHealthy = level === 'PASS';
  const checks = [
    ['项数达到 23', afterCount.total === TARGET_COUNT, `实际 ${afterCount.total}`],
    [`新增「${ITEM_NAME}」项`, afterCount.hasItem, afterCount.hasItem ? '已登记' : '未登记'],
    ['该项等级为 PASS', levelHealthy, `等级 ${level}`],
    ['失败数未增加', afterCount.failCount <= beforeCount.failCount, `${beforeCount.failCount} → ${afterCount.failCount}`],
  ];
  for (const [label, ok, detail] of checks) {
    log('verify', ok ? 'OK' : 'FAIL', `${label}（${detail}）`);
  }
  const allOk = checks.every((c) => c[1]);

  if (level === 'FAIL') {
    log('verify', 'WARN', `「${ITEM_NAME}」为 FAIL —— 说明确有脚本未标注副作用，属**真实发现**，不是接入错误`);
    log('verify', 'INFO', '处置：按该项 hint 修对应脚本，修好后重跑本脚本；项数已达标但功能未通过，故本次判失败');
  } else if (level === 'SKIP') {
    log('verify', 'WARN', `「${ITEM_NAME}」为 SKIP —— M-2 脚本自己报「没跑起来」，等于没验，不能算升级成功`);
  } else if (level === 'SKIP-BLOCKING') {
    log('verify', 'WARN', `「${ITEM_NAME}」为 SKIP-BLOCKING —— 部分对象无法判定，结论不完整`);
  }
  if (levelHealthy && afterCount.total === TARGET_COUNT) {
    log('verify', 'OK', `升级完成：${beforeCount.total} → ${afterCount.total} 项`);
  }

  // ── 第 6 步：清理备份 ────────────────────────────────────────────────
  section('第 6 步 · 收尾');
  const bak = `${VERIFY_ALL}.bak.before-m2`;
  if (fs.existsSync(bak)) {
    if (allOk) {
      fs.unlinkSync(bak);
      log('clean', 'OK', '验证通过，已删除备份文件');
    } else {
      log('clean', 'WARN', `验证未通过，保留备份：${path.basename(bak)}（便于对比与回滚）`);
    }
  } else {
    log('clean', 'INFO', '无备份文件需处理');
  }

  return finish(allOk ? 0 : 1, allOk ? `SUCCESS：${beforeCount.total} → ${afterCount.total} 项` : 'VERIFY_FAILED：见上方 FAIL 项');
}

// ── 收尾：输出汇总，返回退出码 ──────────────────────────────────────────
function finish(code, summary) {
  section('结果');
  const levelText = { 0: '成功', 1: '验证失败', 2: '脚本异常', 3: '未就绪', 4: '拒绝执行' }[code] || '未知';
  console.log(`状态：${levelText}（退出码 ${code}）`);
  console.log(`摘要：${summary}`);
  console.log(`耗时：${Date.now() - t0}ms · 共 ${LOG.length} 条日志`);

  const nextHint = {
    0: '可以做：确认改动后 git commit（建议 message 说明「M-2 落地，项数 22 → 23」）',
    1: '排查上方 FAIL 项；若已改动过 verify_all，检查备份文件 .bak.before-m2',
    2: '多为环境问题（node/git 不可用、文件权限）；修环境后重跑，本脚本可重复执行',
    3: '先完成 M-2 交付物 1：实现 scripts/check_script_sideeffects_20261210.mjs',
    4: '先提交或暂存工作区改动，再重跑；确需强制可加 --force',
  }[code];
  if (nextHint) console.log(`下一步：${nextHint}`);

  if (JSON_OUT) {
    console.log('\n=== JSON ===');
    console.log(JSON.stringify({
      exitCode: code,
      status: levelText,
      summary,
      elapsedMs: Date.now() - t0,
      dryRun: DRY_RUN,
      logs: LOG,
    }, null, 2));
  }

  process.exitCode = code;
  return code;
}

// ── 入口：统一异常兜底 ──────────────────────────────────────────────────
try {
  main();
} catch (e) {
  log('fatal', 'FAIL', `未预期异常：${e && e.message ? e.message : String(e)}`);
  if (e && e.stack) console.log(e.stack.split('\n').slice(0, 5).join('\n'));
  finish(2, `UNEXPECTED：${e && e.message ? e.message : String(e)}`);
}
