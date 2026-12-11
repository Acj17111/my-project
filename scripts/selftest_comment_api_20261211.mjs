/**
 * `check:comment`（`scripts/check_comment_api_20261207.mjs`）的**自检**（`npm run check:comment:selftest`）
 *
 * 判据真源：docs/检查器自检判据说明_六检查器_20261211.md 第四节（4.2 通过/失败条件、4.3 边界）。
 * 结构照 scripts/selftest_sideeffect_checker_20261210.mjs（五层 L0-L4）。
 *
 * ⚠️ 本脚本会在系统临时目录（os.tmpdir()）下建 `wb_route_selftest_<id>_<随机>` 目录，
 *    把**被测检查器的副本**复制进去（`<tmp>/scripts/check_comment_api_20261207.mjs`），
 *    再按同样的相对路径铺夹具（`<tmp>/public/v2/skeleton.js`、`<tmp>/shared/engine.js` …），
 *    从那里执行副本。**不写仓库内任何文件**，finally 里自删。
 *
 * ============================================================================
 * 一、为什么需要这个东西
 * ============================================================================
 * 这个检查器从注释里抠「方法名 + /api/路径」，再判它是否存在于后端。它坏起来的症状全是
 * **假结果**，而且方向相反的两类都发生过：
 *   · 抓太窄 → 该扫到的没扫到，永远报「全部一致」（沉默通过，最危险）；
 *   · 抓太宽 → 通配符注释、裸路径、代码行尾注释被当引用 → 成片误报，人会直接把这项关掉。
 * 具体踩过的坑：
 *   ① 路径字符集里漏了 `*`，`POST /api/v2/group/*` 被截成 `/api/v2/group/`，
 *      `includes('*')` 守卫永远不成立 → 通配符守卫静默失效（**已在真实现里踩过**）；
 *   ② 路径字符集写太宽，吞掉全角括号 `（category=PHOTO）` → 误报；
 *   ③ 块注释的 `inBlock` 状态只看行首 `startsWith('/*')`，续行 ` * POST /api/x` 全被漏；
 *   ④ 为了「多抓一点」把行首判据改成 `includes('//')` → 每行尾注释都被当成接口引用。
 * 这些都是 `node --check` 一律放行的：语法没错，判据错了。
 *
 * ============================================================================
 * 二、五层各判什么
 * ============================================================================
 *   L0 语法：`node --check`。只挡语法错误，**不是健康证明**。
 *   L1 门禁：先跑一份「两个目标文件都空、后端路由文件全缺」的沙箱，正确行为是
 *            「0 处引用」+「未在注释中发现接口引用」+ exit 0 + stderr 空。
 *            不满足就打印「没有结论（检查器自身不可用）」以 **exit 2** 退出，后面一个夹具都不跑。
 *   L2 逐夹具：退出码、扫到的引用处数、命中/未匹配的（文件:行号 → 路径）逐条比对；
 *            正常路径 stderr 必须干净。
 *   L3 汇总与同源：① 命中数 + 未匹配数 === 扫到的处数（不变式）；
 *            ② 「全部一致（N / N）」/「M 处找不到」与明细同源；
 *            ③ 扫到的处数必须与夹具里「注释中的方法名 + 路径」条数相等 ——
 *               这一项防「扫太窄导致的假通过」：一处都没扫到时结论同样是「全部一致」。
 *   L4 稳定性：同一夹具连跑两次输出逐字节一致；内容逐字相同的两份夹具输出也须一致。
 *
 * 输出末行打印被测检查器的 **md5 + 字节数**（2026-12-10「四个人四个版本」事故的教训）。
 *
 * ============================================================================
 * 三、为什么夹具在 json 里、为什么要复制检查器
 * ============================================================================
 * ① 夹具正文含「通配符 / 裸路径 / 行尾注释」这类样本，写成本文件里的字面量会被
 *    **同仓库的其他检查器**扫到并误判；json 不在它们的扫描范围内。
 * ② 被测检查器的 ROOT / COMMENT_TARGETS / ROUTE_FILES 都是模块级常量，命令行改不了项目根。
 *    只能「复制检查器到临时目录 + 按同样相对路径铺夹具 + 执行副本」，
 *    顺带验证「不依赖固定 cwd」。
 *
 * ============================================================================
 * 四、退出码（三态）
 * ============================================================================
 *   0  全部断言通过
 *   1  判据 / 行为与期望不符
 *   2  **检查器自身不可用**（门禁崩、夹具读不到、环境缺失）—— 修检查器，别改期望
 * 自检脚本自身抛异常归 1，失败项里写「自检自身异常：<栈>」。
 *
 * 环境变量 `COMMENT_CHECKER=<path>`：仅用于反向验证（指向改坏的副本）。CI 不设。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { makeSandbox, fingerprint } from '../tests/helpers/route_sandbox.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'comment_api_probes.json');

const CHECKER = process.env.COMMENT_CHECKER
  ? path.resolve(process.env.COMMENT_CHECKER)
  : path.join(ROOT, 'scripts', 'check_comment_api_20261207.mjs');

/** 副本在沙箱里的落点：检查器 ROOT = new URL('../')，落在 <tmp>/scripts/ 下才对 */
const SANDBOX_SCRIPT = 'scripts/check_comment_api_20261207.mjs';

/* ==========================================================================
 * 输出解析
 * ======================================================================== */

const RE_FOUND = /注释里的接口引用：(\d+) 处/;
const RE_ALL_MATCH = /结论：全部一致（(\d+) \/ (\d+)）/;
const RE_MISS_SUM = /结论：(\d+) 处注释提到的接口在后端找不到/;
const RE_NOTHING = /未在注释中发现接口引用，无需检查。/;
const RE_HIT_LINE = /^\s+✓\s+(\S+):(\d+)\s+(\S+)$/;
const RE_MISS_HEAD = /^\s+✗\s+(\S+):(\d+)$/;

function parseOutput(stdout) {
  const out = { foundCount: null, allMatch: null, missSum: null, nothing: false, hits: [], misses: [] };
  const f = stdout.match(RE_FOUND);
  if (f) out.foundCount = Number(f[1]);
  const a = stdout.match(RE_ALL_MATCH);
  if (a) out.allMatch = { hit: Number(a[1]), total: Number(a[2]) };
  const m = stdout.match(RE_MISS_SUM);
  if (m) out.missSum = Number(m[1]);
  out.nothing = RE_NOTHING.test(stdout);

  const lines = stdout.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const h = lines[i].match(RE_HIT_LINE);
    if (h) {
      out.hits.push({ file: h[1], line: Number(h[2]), path: h[3] });
      continue;
    }
    const mm = lines[i].match(RE_MISS_HEAD);
    if (mm) {
      // 明细固定两行：`  ✗ file:line` 下一行是缩进后的路径
      out.misses.push({ file: mm[1], line: Number(mm[2]), path: (lines[i + 1] || '').trim() });
    }
  }
  return out;
}

/* ==========================================================================
 * 断言收集
 * ======================================================================== */

const failures = [];
const passes = [];

function check(ok, label, detail = '') {
  if (ok) {
    passes.push(label);
    return;
  }
  failures.push(detail ? `${label} —— ${detail}` : label);
}

const asSet = (arr) => [...new Set(arr || [])].sort().join(' / ') || '(空)';

/**
 * 环境前置：被测文件或夹具不在时，**不是判据问题**，必须是退出码 2 + 「没有结论」。
 * 混进 exit 1 会让人以为「判据变了」，去改本来没错的期望。
 */
function bailEnv(what, detail) {
  console.error(`[selftest] 结论：没有结论（${what}，未执行任何判据比对）`);
  console.error(`  ✗ ${detail}`);
  try {
    const fp0 = fingerprint(CHECKER);
    console.error(`[selftest] 检查器 md5: ${fp0.md5}  文件大小: ${fp0.size} 字节`);
  } catch {
    console.error(`[selftest] 被测文件：${CHECKER}（读不到）`);
  }
  process.exit(2);
}

if (!fs.existsSync(CHECKER)) bailEnv('被测检查器不存在', CHECKER);

let fixture;
try {
  fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
} catch (e) {
  bailEnv('夹具读不到或不是合法 JSON', `${FIXTURE} —— ${e && e.message ? e.message : e}`);
}

/* ==========================================================================
 * 跑一个夹具
 * ======================================================================== */

function runProbe(probe, extraArgs = []) {
  const sb = makeSandbox(probe.id);
  try {
    sb.copy(CHECKER, SANDBOX_SCRIPT);
    for (const [rel, body] of Object.entries(probe.files || {})) sb.write(rel, body);
    const r = sb.exec(SANDBOX_SCRIPT, extraArgs);
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, parsed: parseOutput(r.stdout) };
  } finally {
    sb.cleanup();
  }
}

/** 把 hits/misses 归一成 { 'file:line': 'path' } 便于逐条核对 */
const asEntryMap = (rows) => Object.fromEntries(rows.map((r) => [`${r.file}:${r.line}`, r.path]));

/* ==========================================================================
 * 主流程
 * ======================================================================== */

let exitCode = 0;
let probeCount = 0;

try {
  /* ---- L0 语法前置 ---- */
  const syntax = spawnSync(process.execPath, ['--check', CHECKER], { encoding: 'utf8', cwd: ROOT });
  check(
    syntax.status === 0,
    'L0 检查器语法可解析（node --check）',
    `node --check 退出码 ${syntax.status}：${(syntax.stderr || '').trim().split('\n')[0] || '(无输出)'}\n`
      + '    ※ 这一项只能挡语法错误。字符集漏字符、块注释状态写错，它一律放行，看 L1/L2。',
  );

  const gate = fixture.gate;
  const probes = fixture.probes || [];
  probeCount = probes.length;

  /* ---- L1 门禁：空目标 + 空后端 ---- */
  gateFlow: {
    const smoke = runProbe(gate);
    const problems = [];
    if (smoke.status !== 0) problems.push(`退出码 ${smoke.status}（空夹具应为 0）`);
    if (smoke.stderr.trim() !== '') problems.push(`stderr 非空：${smoke.stderr.trim().split('\n')[0]}`);
    if (smoke.parsed.foundCount !== 0) problems.push(`扫到的引用处数应为 0，实际 ${smoke.parsed.foundCount}`);
    if (!smoke.parsed.nothing) problems.push('stdout 里没有「未在注释中发现接口引用，无需检查。」');

    if (problems.length > 0) {
      exitCode = 2;
      console.error('[selftest] 检查器自身不可用 —— 后面一个夹具都没跑（跑了也没意义）');
      for (const p of problems) console.error(`  ✗ ${p}`);
      console.error('  ※ 空夹具冒烟：两个目标文件为空 + 后端路由文件全缺 → 0 处引用 + exit 0');
      console.error(`  ※ 被测文件：${CHECKER}`);
      console.error('  ---- stderr 原文 ----');
      for (const line of (smoke.stderr.trim() || '(空)').split('\n').slice(0, 12)) console.error(`  ${line}`);
      console.error('  ---- stdout 原文 ----');
      for (const line of (smoke.stdout.trim() || '(空)').split('\n').slice(0, 8)) console.error(`  ${line}`);
      break gateFlow;
    }
    check(smoke.parsed.foundCount === 0 && smoke.parsed.nothing, 'L1 空夹具冒烟：0 处引用 + 明说无需检查');
    check(probes.length >= 9, 'L2 夹具表规模', `只有 ${probes.length} 个夹具，至少要 9 个才覆盖得住 4.2/4.3 各条`);

    /* ---- L2/L3 逐夹具 ---- */
    for (const probe of probes) {
      const exp = probe.expect || {};
      const r = runProbe(probe, ['--verbose']);
      const p = r.parsed;
      const tag = probe.id;

      check(r.status === exp.exit, `L2 ${tag} 退出码`, `期望 ${exp.exit}，实际 ${r.status}`);
      check(
        p.foundCount === exp.foundCount,
        `L3 ${tag} 扫到的引用处数`,
        `期望 ${exp.foundCount}（夹具里「注释中的方法名+路径」条数），实际 ${p.foundCount}`
          + '\n    ※ 这一项防「扫太窄导致的假通过」：一处都没扫到时结论同样是「全部一致」。',
      );

      if (Array.isArray(exp.missPaths)) {
        const gotMiss = asSet(p.misses.map((m) => m.path));
        check(gotMiss === asSet(exp.missPaths), `L2 ${tag} 未匹配清单`, `期望 ${asSet(exp.missPaths)}，实际 ${gotMiss}`);
      }
      if (exp.hitEntries) {
        const got = asEntryMap(p.hits);
        for (const [key, val] of Object.entries(exp.hitEntries)) {
          check(got[key] === val, `L2 ${tag} 命中 ${key}`, `期望 ${val}，实际 ${got[key] === undefined ? '(没这条)' : got[key]}`);
        }
      }
      if (exp.missEntries) {
        const got = asEntryMap(p.misses);
        for (const [key, val] of Object.entries(exp.missEntries)) {
          check(got[key] === val, `L2 ${tag} 未匹配 ${key}`, `期望 ${val}，实际 ${got[key] === undefined ? '(没这条)' : got[key]}`);
        }
      }

      // 不变式：命中 + 未匹配 === 扫到的处数
      if (p.foundCount !== null) {
        check(
          p.hits.length + p.misses.length === p.foundCount,
          `L3 ${tag} 不变式 命中 + 未匹配 = 扫到的处数`,
          `${p.hits.length} + ${p.misses.length} ≠ ${p.foundCount}`,
        );
      }
      // 人读结论与明细同源。注意 0 处引用时检查器走早退分支（「未在注释中发现接口引用」），
      // 不打印「全部一致」—— 这不是缺陷，是刻意让人一眼看出「没有可查的东西」。
      if (exp.exit === 0 && p.foundCount === 0) {
        check(p.nothing, `L3 ${tag} 0 处引用时给出早退结论`, '既没「未在注释中发现接口引用」也没「全部一致」，结论行缺失');
      } else if (exp.exit === 0) {
        check(
          p.allMatch !== null && p.allMatch.total === p.foundCount && p.allMatch.hit === p.foundCount,
          `L3 ${tag} 结论行与明细同源`,
          `结论行 ${JSON.stringify(p.allMatch)}，扫到 ${p.foundCount} 处`,
        );
      } else if (exp.exit === 1) {
        check(
          p.missSum === p.misses.length && p.missSum === p.foundCount - p.hits.length,
          `L3 ${tag} 结论行与明细同源`,
          `结论写 ${p.missSum} 处找不到，明细列了 ${p.misses.length} 处，扫到 ${p.foundCount} 处`,
        );
      }

      if (exp.stdoutContains) {
        for (const needle of exp.stdoutContains) {
          check(r.stdout.includes(needle), `L2 ${tag} stdout 含「${needle}」`, `stdout 末尾：${r.stdout.trim().split('\n').slice(-3).join(' | ')}`);
        }
      }
      check(r.stderr.trim() === '', `L2 ${tag} stderr 干净`, `stderr：${r.stderr.trim().split('\n').slice(0, 3).join(' | ')}`);
    }

    /* ---- L4 稳定性 ---- */
    const first = probes.find((x) => x.id === 'line_and_block');
    const clone = probes.find((x) => x.id === 'line_and_block_clone');
    if (first && clone) {
      const a = runProbe(first, ['--verbose']);
      const b = runProbe(first, ['--verbose']);
      check(a.stdout === b.stdout, 'L4 确定性（同一夹具连跑两次输出一致）', '两次 stdout 不同 —— 检查器里存在跨次状态');
      const c = runProbe(clone, ['--verbose']);
      check(c.stdout === a.stdout, 'L4 跨夹具一致性（内容相同 → 判定相同）', '内容逐字相同的两份夹具输出不同');
    } else {
      check(false, 'L4 跨夹具一致性', '夹具表里缺少 line_and_block / line_and_block_clone 这对样本');
    }
  } // ← gateFlow 结束
} catch (e) {
  failures.push(`自检自身异常：${e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n    ') : String(e)}`);
}

/* ==========================================================================
 * 输出
 * ======================================================================== */

const fp = fingerprint(CHECKER);
const relChecker = path.relative(ROOT, CHECKER).split(path.sep).join('/') || CHECKER;

if (exitCode === 2) {
  console.error('[selftest] 结论：没有结论（检查器自身不可用，未执行任何判据比对）');
  console.error(`[selftest] 检查器 md5: ${fp.md5}  文件大小: ${fp.size} 字节`);
  console.error(`[selftest] 被测文件：${relChecker}`);
} else if (failures.length === 0) {
  console.log(`[selftest] PASS ${probeCount} 个夹具 / ${passes.length} 条断言 / 5 层`);
  console.log(`[selftest] 检查器 md5: ${fp.md5}  文件大小: ${fp.size} 字节`);
  console.log(`[selftest] 被测文件：${relChecker}`);
  console.log('[selftest] 夹具正文见 tests/fixtures/comment_api_probes.json');
} else {
  exitCode = 1;
  console.error(`[selftest] FAIL ${failures.length} 条不通过（通过 ${passes.length} 条 / ${probeCount} 个夹具）`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  console.error(`[selftest] 检查器 md5: ${fp.md5}  文件大小: ${fp.size} 字节`);
  console.error(`[selftest] 被测文件：${relChecker}`);
  console.error('[selftest] 先看有没有 L1 —— 若 L1 挂了，先修检查器，别去改夹具。');
}

process.exit(exitCode);
