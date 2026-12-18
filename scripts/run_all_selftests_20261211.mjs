#!/usr/bin/env node
/**
 * 统一跑所有「检查器自检」脚本
 *
 * ============================================================================
 * 一、为什么需要这个入口
 * ============================================================================
 *
 * 2026-12-11 定规：**写检查脚本必须同时写反向验证**，否则那个检查不可信。
 * 理由不是理论 —— 当天亲身踩过两次：
 *
 *   ① check_same_defs 的角色常量扫描，正向跑 3/3 通过、看起来完全正常，
 *      但用 execFileSync 调检查器时把「退出码 1」当异常，破坏一个脚本会让三个都红。
 *      这个 bug **只在反向验证时暴露**。
 *   ② 副作用检查器九轮加固里，每一轮都是靠「造一个能骗过判据的探针」才发现漏洞。
 *
 * 问题在于：自检脚本散在 scripts/ 里，命名还不统一（:self / :selftest / --self-test），
 * 没人跑就等于没有。本脚本把它们收成一个入口，并报出「哪些检查器还没有自检」。
 *
 * ============================================================================
 * 二、判定口径：只认退出码三态，不解析数字
 * ============================================================================
 *
 *   0  该自检全部场景通过
 *   1  有场景未按预期（判据或检查器真有问题）
 *   2  自检脚本自身异常（环境问题，不是判据问题）
 *
 * 1 与 2 必须分开：把「跑不起来」当成「判据有问题」，会让人去改判据；
 * 反过来把「判据有问题」当成「跑不起来」，会让真问题沉底。
 *
 * 【本脚本不因某个自检失败而中断】全部跑完再汇总 —— 一次看到所有问题，
 * 比修一个再跑一次快。
 *
 * ============================================================================
 * 三、退出码
 * ============================================================================
 *   0  全部自检通过，且有自检的检查器都跑完了
 *   1  有自检失败
 *   2  本脚本自身异常
 *
 * 注意：**「有没有自检」不影响退出码**。缺自检记 WARN（覆盖率缺口），
 * 不阻断 —— 那是渐进补的过程，一上来全红会让人直接无视这个入口。
 * 覆盖率数字由 verify_all 第 24 项单独呈现。
 *
 * 【2026-12-14 覆盖率口径修正】原实现 `MISSING = []` 手填，分母恒等于
 * results.length → 覆盖率恒为 100%，是自证循环。现改为：
 *   分母 = STATIC_CHECKERS（磁盘真源清单）里未被 SELFTESTS 覆盖的数量
 * 加检查器不同步登记自检，覆盖率必然下降。详见 STATIC_CHECKERS 注释。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const EXIT_OK = 0;
const EXIT_FAIL = 1;
const EXIT_UNEXPECTED = 2;

/**
 * 已知的自检清单。
 *
 * 为什么不自动发现：npm script 名没有强约束（`:self` / `:selftest` / `--self-test`
 * 三种都存在），自动匹配会漏。这里显式列，新增自检时加一行 —— 加一行的成本
 * 远低于「扫漏了却以为覆盖率 100%」的代价。
 *
 * 每条：
 *   cmd      —— npm script 名，给人看/手动跑
 *   script   —— 实际执行命令（不经 npm，避免 npm 启动开销与输出污染）
 *   checks   —— 它验证的是哪个检查器（用于判断覆盖率）
 */
const SELFTESTS = [
  {
    cmd: 'check:sideeffect:selftest',
    checks: 'check_script_sideeffects_20261210.mjs',
    args: ['node', 'scripts/selftest_sideeffect_checker_20261210.mjs'],
  },
  {
    cmd: 'selftest:aclclaim',
    checks: 'check_acl_claim_20261210.mjs',
    args: ['node', 'scripts/test_check_acl_claim_20261210.mjs'],
  },
  {
    cmd: 'check:rules:self',
    checks: 'check_rules.py',
    args: ['python3', 'scripts/test_check_rules.py'],
  },
  {
    cmd: 'check:remotes:self',
    checks: 'check_remotes.py',
    args: ['python3', 'scripts/test_check_remotes.py'],
  },
  {
    cmd: 'lint:keys:selftest',
    checks: 'lint_no_cjk_keys.py',
    args: ['python3', 'scripts/lint_no_cjk_keys.py', '--self-test'],
  },
  {
    cmd: 'check:v2api:selftest',
    checks: 'check_v2_api_20261207.mjs',
    args: ['node', 'scripts/selftest_v2_api_20261211.mjs'],
  },
  {
    cmd: 'check:comment:selftest',
    checks: 'check_comment_api_20261207.mjs',
    args: ['node', 'scripts/selftest_comment_api_20261211.mjs'],
  },
  {
    cmd: 'md:check:selftest',
    checks: 'md_watch_check.mjs',
    args: ['node', 'scripts/selftest_md_watch_20261211.mjs'],
  },
  {
    cmd: 'check:docs-diff:selftest',
    checks: 'check_changed_docs_content.py',
    args: ['python3', 'scripts/test_changed_docs_content.py'],
  },
  {
    cmd: 'verify:defs:selftest',
    checks: 'check_same_defs_20261207.mjs',
    args: ['node', 'scripts/selftest_same_defs_20261211.mjs'],
  },
  {
    cmd: 'check:deps:selftest',
    checks: 'check_deps_version.mjs',
    args: ['node', 'scripts/selftest_deps_version_20261211.mjs'],
  },

  {
    cmd: 'check:refignore:selftest',
    checks: 'check_ref_ignore_20261216.mjs',
    args: ['node', 'scripts/selftest_ref_ignore_readonly_20261216.mjs'],
  },
  {
    cmd: 'check:loadingbtn:selftest',
    checks: 'check_loading_button_disabled_20261216.mjs',
    args: ['node', 'scripts/selftest_loading_button_disabled_20261216.mjs'],
  },
  {
    cmd: 'check:eol:selftest',
    checks: 'check_eol_convention.mjs',
    args: ['node', 'scripts/selftest_eol_convention_20261218.mjs'],
  },
  {
    cmd: 'check:margins:selftest',
    checks: 'check_margins_20261207.mjs',
    args: ['node', 'scripts/selftest_margins_20261218.mjs'],
  },
];

/**
 * 静态检查器的**完整清单**（磁盘真源）。
 *
 * ============================================================================
 * 为什么必须列出这一份（2026-12-14 修正）
 * ============================================================================
 *
 * 原实现用 `const MISSING = []` 手填缺口，覆盖率 = results/(results+MISSING)。
 * 分母由作者自己填 —— 填 0 就是 100%。这不是覆盖率，是自证循环。
 *
 * 实测后果：`scripts/` 下当时有 13 个静态检查器，只登记了 11 个自检，
 * `check_eol_convention.mjs` 与 `check_margins_20261207.mjs` 从来没被自检覆盖过，
 * 而入口一直打印「覆盖率 100%」。更糟的是 verify_all 里靠这个数字判断缺口的分支
 * 成了死代码（两边恒等 → 永远不触发）。
 *
 * 新口径：分母来自本清单，本清单必须覆盖磁盘上所有静态检查器。
 * 有人新增检查器却忘了加进本清单 → 下面的 `scanUnclassified()` 会把它报出来。
 *
 * ============================================================================
 * 为什么是「手写清单 + 磁盘交叉校验」而不是「纯磁盘扫描」
 * ============================================================================
 *
 * 试过纯扫描，不可行：`scripts/` 下 38 个 `check_` / `verify_` / `lint_` 前缀脚本里，
 * 大多数是**联机验证脚本**（对着 4174 真实服务发请求、跑 CDP、查云端）。
 * 它们不是「对代码做静态判定的检查器」，没有「自检」这个概念 ——
 * 把 25 个联机脚本算进分母，覆盖率会永远卡在 30% 上下，数字失去意义。
 *
 * 两类脚本用文件名区分不可靠（check_script_sideeffects 内部也打 HTTP）。
 * 所以：**分类靠人工判断并留档在这里，完整性靠磁盘扫描兜底**。
 */
const STATIC_CHECKERS = [
  'check_acl_claim_20261210.mjs',
  'check_changed_docs_content.py',
  'check_comment_api_20261207.mjs',
  'check_deps_version.mjs',
  'check_eol_convention.mjs',
  'check_margins_20261207.mjs',
  'check_remotes.py',
  'check_rules.py',
  'check_same_defs_20261207.mjs',
  'check_script_sideeffects_20261210.mjs',
  'check_v2_api_20261207.mjs',
  'lint_no_cjk_keys.py',
  'md_watch_check.mjs',
  'check_ref_ignore_20261216.mjs',
  'check_loading_button_disabled_20261216.mjs',
];

/**
 * 静态检查器的命名特征 —— 只用于「发现没被归类的新脚本」，不用于取代分类。
 *
 * 命中这些前缀、却既不在 STATIC_CHECKERS 也不在 SELFTESTS 里的 `.mjs/.py`，
 * 一律报为「未归类」：可能是新增的静态检查器（该登记），
 * 也可能是新增的联机验证脚本（该加进 ONLINE_ONLY 里说明）。
 * 两种情况都必须有人做决定 —— 不能悄悄漏过去。
 */
const STATIC_NAME_RE = /^(check_|verify_|lint_|md_watch_)/;

/**
 * 已知的**联机验证脚本**（不是静态检查器，不参与覆盖率分母）。
 *
 * 判据：它们的行为依赖真实运行中的服务 / 真实云端 / 真实 git 远端 / 真实浏览器，
 * 结果随环境变化，因此不存在「造夹具把判据逼红」这种自检方式。
 *
 * 列在这里是为了让 `scanUnclassified()` 知道「这些已经有人认领过了」，
 * 而不是每次运行都被当成新发现的缺口重复报警。
 */
const ONLINE_ONLY = [
  'verify_agentid_admin_live_20261210.mjs',
  'verify_all_20261207.mjs',
  'verify_change.py',
  'verify_cloud_online.mjs',
  'verify_d10_evidence.mjs',
  'verify_docx_content.py',
  'verify_gaps_live_20261210.mjs',
  'verify_group_suspended_20261211.mjs',
  'verify_last.mjs',
  'verify_login_20261202.mjs',
  'verify_membercount_20261208.mjs',
  'verify_object_mapping_invariants_20261211.mjs',
  'verify_p1_split_idempotency_live_20261210.mjs',
  'verify_p21_agent_actions_live_20261210.mjs',
  'verify_persist_20261208.mjs',
  'verify_qa_fixes.mjs',
  'verify_release.mjs',
  'verify_s20_s47_inject.mjs',
  'verify_s20_s47_local_time.mjs',
  'verify_s22_local_time.mjs',
  'verify_screen_20_warranty_acceptance.mjs',
  'verify_screen_22_agents.mjs',
  'verify_screens_18_25_26_42_45.mjs',
  'verify_screens_empty_state.mjs',
  'verify_screens_ui_cdp.mjs',
  'verify_timezone_fmt.mjs',
  // editor_sdk 可用性探测（2026-12-18 归入）：依赖真实运行中的 editor_sdk
  // （端口 39099 的 WorkBuddy 主进程），tools/call 随进程状态时好时坏 →
  // 不存在「造夹具把判据逼红」的自检方式；且它本身是「跑 --all 前的探针」。
  // 不列为静态检查器，避免它进覆盖率分母。
  'check_editor_sdk.mjs',
];

/**
 * 从磁盘派生「还没被归类」的脚本。
 *
 * 为什么需要：本文件的清单是手写的，手写清单一定会腐化 ——
 * 有人新增 `check_xxx.mjs` 却忘了登记，覆盖率照样显示 100%，
 * 和修正前的老毛病一模一样，只是换了个位置。
 *
 * 这个函数让清单腐化变成**可见的报警**，而不是沉默的错误。
 */
function scanUnclassified() {
  const dir = path.join(ROOT, 'scripts');
  const known = new Set([...STATIC_CHECKERS, ...ONLINE_ONLY]);
  let entries = [];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return entries
    .filter((f) => /\.(mjs|py)$/.test(f))
    .filter((f) => STATIC_NAME_RE.test(f))
    // 自检/测试脚本自身不是「被检查对象」，排除
    .filter((f) => !/^(selftest_|test_)/.test(f))
    .filter((f) => !known.has(f))
    .sort();
}

/**
 * 计算覆盖率缺口：静态检查器里有、但 SELFTESTS 没覆盖的。
 *
 * 与老实现的关键差别：**分母不是手填的**。
 * 老实现 `MISSING = []` 写死，分母恒等于 results.length，覆盖率恒为 100%。
 * 现在分母来自 STATIC_CHECKERS，加检查器不同步登记自检，覆盖率必然下降。
 */
function computeMissing() {
  const covered = new Set(SELFTESTS.map((x) => x.checks));
  return STATIC_CHECKERS.filter((c) => !covered.has(c)).map((c) => ({ checks: c }));
}

function runOne(item) {
  const [cmd, ...rest] = item.args;
  // 【脚本路径是 rest[0]，不是 args[0]】args 的第一项是可执行程序（node / python3），
  // 脚本路径在第二项。初期错写成 args[0] 时，前置存在性检查拿 'node' 当路径去拼，
  // 永远失败 → 所有自检都被判「脚本不存在」报 ERROR(2)。
  const target = rest[0] || '';
  // 「绝对路径必须原样判断」：path.join(ROOT, '/tmp/x.mjs') 会拼成 ROOT/tmp/x.mjs，
  // 绝对路径被当成相对路径，存在性判断永远失败。
  const abs = path.isAbsolute(target) ? target : path.join(ROOT, target);
  if (target && !fs.existsSync(abs)) {
    return { ...item, code: 2, note: `脚本不存在：${target}`, out: '' };
  }
  const r = spawnSync(cmd, rest, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 300000,
    // 清代理：与 verify_all 同口径，避免代理变量导致本地请求走代理
    env: { ...process.env, HTTPS_PROXY: '', HTTP_PROXY: '', https_proxy: '', http_proxy: '' },
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
  // spawnSync 超时/被杀时 status 为 null —— 归到 2（自身异常），不是判据问题
  const code = r.status === null ? 2 : r.status;
  return { ...item, code, note: '', out };
}

function main() {
  if (!SELFTESTS.length) {
    console.log('[selftest] 没有登记任何自检');
    return EXIT_OK;
  }

  console.log('检查器自检总跑');
  console.log('='.repeat(70));

  const results = [];
  for (const item of SELFTESTS) {
    process.stdout.write(`· ${item.cmd.padEnd(28)} `);
    const r = runOne(item);
    results.push(r);
    const label = r.code === 0 ? 'PASS' : r.code === 1 ? 'FAIL' : 'ERROR';
    console.log(`${label}（退出码 ${r.code}）`);
    if (r.note) console.log(`    ${r.note}`);
    // 失败时贴末几行 —— 不贴全量，避免刷屏；需要全量看就跑单条
    if (r.code !== 0 && r.out) {
      const tail = r.out.split('\n').slice(-6).map((s) => `    ${s}`).join('\n');
      console.log(tail);
    }
  }

  const passN = results.filter((x) => x.code === 0).length;
  const failN = results.filter((x) => x.code === 1).length;
  const errN = results.filter((x) => x.code === 2).length;

  const MISSING = computeMissing();
  const unclassified = scanUnclassified();

  console.log('');
  console.log('='.repeat(70));
  console.log(`自检 ${results.length} 个：通过 ${passN} / 失败 ${failN} / 自身异常 ${errN}`);

  if (MISSING.length) {
    console.log('');
    console.log(`覆盖率缺口：以下 ${MISSING.length} 个静态检查器还没有自检（不影响退出码）`);
    for (const m of MISSING) {
      console.log(`  · ${m.checks}`);
    }
    console.log('  补齐方式：见 docs/反向验证_固定动作与检查清单_20261211.md 第六节「当前覆盖率」');
  }

  if (unclassified.length) {
    console.log('');
    console.log(`⚠ 未归类脚本：以下 ${unclassified.length} 个既不在 STATIC_CHECKERS 也不在 ONLINE_ONLY`);
    for (const f of unclassified) {
      console.log(`  · ${f}`);
    }
    console.log('  请决定归入哪一类：静态检查器（加进 STATIC_CHECKERS，并补自检）');
    console.log('                     或联机验证脚本（加进 ONLINE_ONLY）。');
    console.log('  不处理则它不计入覆盖率分母 —— 这正是修正前的老毛病。');
  }

  const total = results.length + MISSING.length;
  console.log('');
  console.log(
    `静态检查器共 ${total} 个，有自检 ${results.length} 个（覆盖率 ${Math.round((results.length / total) * 100)}%）`
  );

  if (failN > 0 || errN > 0) {
    console.log('');
    console.log('有自检未通过。注意区分：');
    console.log('  退出码 1 = 判据/检查器真有问题，去改代码');
    console.log('  退出码 2 = 自检脚本自身或环境问题，先确认脚本能单独跑起来');
    console.log('  单条排查：npm run <上面列出的 cmd>');
    return EXIT_FAIL;
  }
  return EXIT_OK;
}

let code = EXIT_UNEXPECTED;
try {
  code = main();
} catch (e) {
  console.error(`[selftest] 自身异常：${e && e.message ? e.message : e}`);
  code = EXIT_UNEXPECTED;
}
process.exit(code);
