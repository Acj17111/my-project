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
];

/**
 * 还没有自检的检查器 —— 这是覆盖率缺口的显式清单。
 *
 * 列出来的意义：缺口可见。「有 11 个检查器」听起来没问题，
 * 「5 个有自检、6 个没有」才知道该干什么。
 * 每补一个，从本表移到 SELFTESTS。
 *
 * 2026-12-11 已清空：verify:defs 与 check:deps 补上自检后，6 个检查器全部有自检。
 * 新增检查器时若一时没写自检，请把它加回本表（**别让它悄悄变成「覆盖率 100%」**）。
 */
const MISSING = [];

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

  console.log('');
  console.log('='.repeat(70));
  console.log(`自检 ${results.length} 个：通过 ${passN} / 失败 ${failN} / 自身异常 ${errN}`);

  if (MISSING.length) {
    console.log('');
    console.log(`覆盖率缺口：以下 ${MISSING.length} 个检查器还没有自检（不影响退出码）`);
    for (const m of MISSING) {
      console.log(`  · ${m.cmd.padEnd(20)} ${m.checks}`);
    }
    console.log('  补齐方式：见 docs/反向验证_固定动作与检查清单_20261211.md 第六节「当前覆盖率」');
  }

  const total = results.length + MISSING.length;
  console.log('');
  console.log(`检查器共 ${total} 个，有自检 ${results.length} 个（覆盖率 ${Math.round((results.length / total) * 100)}%）`);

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
