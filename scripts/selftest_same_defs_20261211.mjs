/**
 * `verify:defs`（`scripts/check_same_defs_20261207.mjs`）的**自检**（`npm run verify:defs:selftest`）
 *
 * 判据真源：docs/检查器自检判据说明_六检查器_20261211.md 第五节（5.2 通过/失败条件、5.3 边界）。
 * 结构照 scripts/selftest_sideeffect_checker_20261210.mjs（五层 L0-L4）。
 *
 * ⚠️ 本脚本会在系统临时目录（os.tmpdir()）下建 `wb_selftest_<id>_<随机>` 目录，
 *    把**被测检查器的副本**复制进去（`<tmp>/scripts/check_same_defs_20261207.mjs`），
 *    再按同样的相对路径铺一份迷你仓库（`<tmp>/shared/auth.js`、`<tmp>/shared/flow.js`、
 *    若干 `shared/r*.js` 角色常量），从那里执行副本。**不写仓库内任何文件**，finally 里自删。
 *
 * ============================================================================
 * 一、为什么需要这个东西
 * ============================================================================
 * 这个检查器判两件事，两类失败都是**沉默的**：
 *   ① 12 组同名定义是「同一引用 / 走兜底 / 内容分叉」——
 *      写错不会崩，只会给出**错的档位**：把兜底算成一致（真分叉被放过）、
 *      把分叉算成兜底（CI 只说「环境异常」，人去查环境，真问题沉底）、
 *      摘要行格式漂移（verify_all 的正则解析不到 → 体检这一项永远「未能解析输出」）。
 *   ② 角色名单常量扫描 —— 抓太窄 = 该扫的没扫到（P-1 事故：「GET /api/v2/agents 无鉴权」
 *      就是这么来的：权限真源分散且不可枚举）；抓太宽 = 把块注释里的旧值、
 *      Object.keys() 之类也算成名单 → 真仓库里成片假 FAIL / 假 WARN，人就把这项关掉。
 * 这些都是 `node --check` 一律放行的：语法没错，判据错了。
 *
 * 本自检把上面每一条变成一条可判定的红灯：**改坏检查器 → 自检立刻红**。
 *
 * ============================================================================
 * 二、五层各判什么
 * ============================================================================
 *   L0 语法：`node --check`。只挡语法错误，**不是健康证明**（未定义标识符它一律放行）。
 *   L1 门禁：先用一份「12 组全一致、无多余角色常量」的最小仓库跑一次，正确行为是
 *            摘要行逐字 `12 组：主源 12，走兜底 0，内容分叉 0` + exit 0 + stderr 空。
 *            不满足就以 **exit 2** 打印「没有结论」，**后面一个夹具都不跑** ——
 *            坏了的状态下逐条比对只会产出一堆「判据不符」把根因埋掉。
 *   L2 逐夹具：退出码、分叉项 / 走兜底项清单、FAIL / WARN / 跳过 / 略过的名单、
 *            文件数与常量数、输出里必须出现/绝不能出现的句子，逐项比对。
 *   L3 汇总与同源：① 明细行数（一致 + 兜底 + 分叉）=== 摘要行里的「组数」；
 *            ② 摘要行的主源/兜底/分叉三个数 === 明细里三类行的条数（同源，不许两处各算一遍）；
 *            ③ 摘要行逐字匹配 `verify_all_20261207.mjs` 的解析正则（格式契约）；
 *            ④ FAIL + WARN === 「重复 N 组」里的 N（人读汇总与逐条明细同源）。
 *   L4 稳定性：同一夹具连跑两次输出逐字节一致；内容逐字相同的两份夹具输出也须一致
 *            （DECL_RE 带 g，lastIndex 不重置就会在第二个文件上漏扫）。
 *
 * 输出末行打印被测检查器的 **md5 + 字节数**（2026-12-10「四个人手里四个版本」事故的教训）。
 *
 * ============================================================================
 * 三、为什么夹具在 json 里、为什么必须复制检查器
 * ============================================================================
 * ① 夹具正文必然包含「被注释掉的旧常量、未闭合数组、展开运算符」这类坏样本；
 *    写成这个文件里的字符串字面量，会被**同仓库的其他检查器**（含本检查器自己）扫到并误判。
 *    json 不在那些扫描范围内，且夹具是「数据」不是「代码」，加一条只改 json。
 * ② 被测检查器的 ROOT 是 `new URL('../', import.meta.url)`，命令行无法指认项目根；
 *    它又用 `await import('../shared/auth.js')` 动态导入，所以沙箱里必须**真的铺一份可运行的
 *    mini `shared/auth.js` + `shared/flow.js`**，而不是几个文本文件。
 *    唯一可行的办法就是：复制检查器到 `<tmp>/scripts/`，让 `../` 自然落在 `<tmp>/`。
 *    这顺带验证了「不依赖固定 cwd」。
 *
 * ============================================================================
 * 四、退出码（三态，不靠读输出猜）
 * ============================================================================
 *   0  全部断言通过
 *   1  判据 / 行为与期望不符（去看是判据变了，还是期望该改）
 *   2  **检查器自身不可用**（门禁失败、夹具读不到、环境缺失）—— 修检查器，别改期望
 * 自检脚本自身抛异常归 1，失败项里会写「自检自身异常：<栈>」，能区分。
 *
 * ============================================================================
 * 五、踩过的坑（写在这里免得第五次踩）
 * ============================================================================
 *   1. 临时目录必须来自 `os.tmpdir()`，**不要用 `/tmp/`**：Windows 下 Git Bash 的 `/tmp`
 *      是它自己的虚拟路径，Node 是原生程序看不到，`ENOENT` 会被读成「检查器不可用」。
 *   2. 探针的 `patch` 命中不到目标行时必须**报出来**，不能静默跳过 ——
 *      否则夹具随被测脚本改写而失效，自检却还是绿的（这比不做自检更危险）。
 *   3. 块注释里的声明要连「排在真声明之后」的那种一起锁：只把首个匹配改成 scrubbed、
 *      循环里仍用原文去 exec，会让同一文件里后面的块注释声明照样命中（2026-12-11 实测）。
 *
 * 环境变量 `SAME_DEFS_CHECKER=<path>`：仅用于反向验证（指向一份改坏的副本）。CI 不设。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { makeSandbox, checkerFingerprint } from '../tests/helpers/sandbox_checker.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'same_defs_probes.json');

/** 被测检查器：默认仓库里那一份；允许用环境变量指向副本（仅反向验证用） */
const CHECKER = process.env.SAME_DEFS_CHECKER
  ? path.resolve(process.env.SAME_DEFS_CHECKER)
  : path.join(ROOT, 'scripts', 'check_same_defs_20261207.mjs');

/**
 * 副本在沙箱里的落点。**必须是 scripts/ 下**：
 * 检查器的 ROOT 是 `new URL('../', import.meta.url)`，落到 `<tmp>/scripts/x.mjs`
 * 时 ROOT 正好是 `<tmp>/`，`await import('../shared/auth.js')` 才会读到夹具。
 */
const SANDBOX_SCRIPT = 'scripts/check_same_defs_20261207.mjs';

/* ==========================================================================
 * 输出解析（人读文本 → 结构化数字）
 * ======================================================================== */

/**
 * 摘要行。**这个格式是契约**：`scripts/verify_all_20261207.mjs` 用
 * `/(\d+) 组：主源 (\d+)，走兜底 (\d+)，内容分叉 (\d+)/` 解析它。
 * 这里加 `^...$` 的 m 旗标是为了连行内多余空格都锁住 —— 格式一漂移，
 * 体检那一项就永远「未能解析输出」，而检查器自己是绿的。
 */
const RE_SUMMARY = /^(\d+) 组：主源 (\d+)，走兜底 (\d+)，内容分叉 (\d+)$/m;
/** verify_all 实际使用的解析正则（原样抄一份，用于交叉验证两处口径一致） */
const RE_VERIFY_ALL = /(\d+) 组：主源 (\d+)，走兜底 (\d+)，内容分叉 (\d+)/;

const RE_SCAN = /角色常量扫描：扫 (\d+) 个文件，找到 (\d+) 个角色名单常量，其中重复 (\d+) 组/;
const RE_ROW = /^ {2}(FAIL|WARN|跳过|略过) {2}(\S+) {2}(.*)$/;
const RE_FORKED = /^分叉项：(.*)$/m;
const RE_FALLBACK = /^走兜底项：(.*)$/m;

function parseOutput(stdout) {
  const out = {
    summary: null,
    summaryLine: null,
    counts: { 一致: 0, 兜底: 0, 分叉: 0 },
    forked: null,
    fallbacks: null,
    scan: null,
    rows: [],
  };

  const s = stdout.match(RE_SUMMARY);
  if (s) {
    out.summary = { total: Number(s[1]), main: Number(s[2]), fallback: Number(s[3]), fork: Number(s[4]) };
    out.summaryLine = s[0];
  }
  const v = stdout.match(RE_VERIFY_ALL);
  out.verifyAllMatched = !!v;

  const sc = stdout.match(RE_SCAN);
  if (sc) out.scan = { files: Number(sc[1]), decls: Number(sc[2]), dupGroups: Number(sc[3]) };

  const f = stdout.match(RE_FORKED);
  if (f) out.forked = f[1].split('、').map((x) => x.trim()).filter(Boolean);
  const fb = stdout.match(RE_FALLBACK);
  if (fb) out.fallbacks = fb[1].split('、').map((x) => x.trim()).filter(Boolean);

  for (const line of stdout.split('\n')) {
    const p = line.match(/^(一致|兜底|分叉)\s+(\S+)/);
    if (p) {
      out.counts[p[1]] += 1;
      continue;
    }
    const r = line.match(RE_ROW);
    if (r) out.rows.push({ tag: r[1], name: r[2], detail: r[3] });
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
 * 环境前置：被测文件或夹具不在时，**不是判据问题**，必须是退出码 2 +「没有结论」。
 * 混进 exit 1 会让人以为「判据变了」，去改本来没错的期望。
 */
function bailEnv(what, detail) {
  console.error(`[selftest] 结论：没有结论（${what}，未执行任何判据比对）`);
  console.error(`  ✗ ${detail}`);
  try {
    const fp0 = checkerFingerprint(CHECKER);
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
 * 铺夹具 + 跑一次
 * ======================================================================== */

/**
 * 把一个探针展开成「相对路径 → 文件正文」。
 *
 * 顺序：base.files → probe.files（整文件覆盖）→ patch（逐条替换）→ omit（删文件）。
 * `patch` 的 find 命中不到时抛错，由调用方记成断言失败 —— 夹具与被测脚本一起漂移时，
 * 必须让自检红，而不是静默地测了个空。
 */
function materialize(probe) {
  const files = { ...(fixture.base.files || {}), ...(probe.files || {}) };
  for (const [rel, ops] of Object.entries(probe.patch || {})) {
    if (typeof files[rel] !== 'string') throw new Error(`patch 目标不是 base/本探针提供的文本文件：${rel}`);
    let body = files[rel];
    for (const [find, repl] of ops) {
      if (!body.includes(find)) throw new Error(`patch 没命中：${rel} 里找不到「${find}」`);
      body = body.replace(find, repl);
    }
    files[rel] = body;
  }
  for (const rel of probe.omit || []) {
    if (!(rel in files)) throw new Error(`omit 目标本来就不存在：${rel}`);
    delete files[rel];
  }
  return files;
}

function runProbe(probe) {
  const files = materialize(probe);
  const sb = makeSandbox(probe.id);
  try {
    sb.copyFrom(CHECKER, SANDBOX_SCRIPT);
    for (const [rel, body] of Object.entries(files)) sb.write(rel, body);
    const r = sb.exec(SANDBOX_SCRIPT);
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, parsed: parseOutput(r.stdout) };
  } finally {
    sb.cleanup();
  }
}

/* ==========================================================================
 * 主流程
 * ======================================================================== */

let exitCode = 0;
let probeCount = 0;

try {
  /* ---- L0 语法前置（明确标注：不是健康证明） ---- */
  const syntax = spawnSync(process.execPath, ['--check', CHECKER], { encoding: 'utf8', cwd: ROOT });
  check(
    syntax.status === 0,
    'L0 检查器语法可解析（node --check）',
    `node --check 退出码 ${syntax.status}：${(syntax.stderr || '').trim().split('\n')[0] || '(无输出)'}\n`
      + '    ※ 这一项只能挡语法错误。DECL_RE 写错、摘要行格式漂移，它一律放行，看 L1/L2。',
  );

  const gate = fixture.gate;
  const probes = fixture.probes || [];
  probeCount = probes.length;

  /* ==========================================================================
   * L1 门禁：最小仓库冒烟（不测判据，只测「这个进程能不能正常启动并打出摘要行」）
   * ========================================================================== */
  gateFlow: {
    let smoke;
    try {
      smoke = runProbe(gate);
    } catch (e) {
      exitCode = 2;
      console.error('[selftest] 检查器自身不可用 —— 门禁夹具都铺不起来');
      console.error(`  ✗ ${e && e.message ? e.message : e}`);
      break gateFlow;
    }
    const problems = [];
    if (smoke.status !== 0) problems.push(`退出码 ${smoke.status}（全一致的最小仓库应为 0）`);
    if (smoke.stderr.trim() !== '') problems.push(`stderr 非空：${smoke.stderr.trim().split('\n')[0]}`);
    if (!smoke.parsed.summary) problems.push('stdout 里没有可解析的摘要行「N 组：主源 N，走兜底 N，内容分叉 N」');

    if (problems.length > 0) {
      exitCode = 2;
      console.error('[selftest] 检查器自身不可用 —— 后面一个夹具都没跑（跑了也没意义）');
      for (const p of problems) console.error(`  ✗ ${p}`);
      console.error('  ※ 最小仓库冒烟：12 组全部同一引用 → 「12 组：主源 12，走兜底 0，内容分叉 0」+ exit 0');
      console.error(`  ※ 被测文件：${CHECKER}`);
      console.error('  ---- stderr 原文 ----');
      for (const line of (smoke.stderr.trim() || '(空)').split('\n').slice(0, 12)) console.error(`  ${line}`);
      console.error('  ---- stdout 原文 ----');
      for (const line of (smoke.stdout.trim() || '(空)').split('\n').slice(0, 8)) console.error(`  ${line}`);
      break gateFlow;
    }
    check(
      smoke.parsed.summaryLine === gate.expect.summaryLineExact,
      'L1 门禁：摘要行逐字等于「12 组：主源 12，走兜底 0，内容分叉 0」',
      `实际「${smoke.parsed.summaryLine}」\n`
        + '    ※ verify_all 用正则解析这一行，差一个空格就会变成「未能解析输出」。',
    );
    check(smoke.parsed.scan && smoke.parsed.scan.decls === gate.expect.scan.decls,
      'L1 门禁：角色常量扫描能跑（最小仓库 2 个常量）',
      `实际 ${JSON.stringify(smoke.parsed.scan)}`);
    check(probes.length >= 12, 'L2 夹具表规模', `只有 ${probes.length} 个夹具，至少要 12 个才覆盖得住 5.2/5.3 各条`);

    /* ---- L2/L3 逐夹具 ---- */
    for (const probe of probes) {
      const exp = probe.expect || {};
      const tag = probe.id;
      let r;
      try {
        r = runProbe(probe);
      } catch (e) {
        check(false, `L2 ${tag} 夹具可铺`, `${e && e.message ? e.message : e}\n`
          + '    ※ 这是夹具与被测脚本一起漂移的信号（patch/omit 打不中目标），不是判据不符。');
        continue;
      }
      const p = r.parsed;

      check(r.status === exp.exit, `L2 ${tag} 退出码`, `期望 ${exp.exit}，实际 ${r.status}`);

      if (exp.summary) {
        check(p.summary !== null, `L3 ${tag} 摘要行可解析`, `没匹配到「N 组：主源 N，走兜底 N，内容分叉 N」；stdout 末尾：${r.stdout.trim().split('\n').slice(-3).join(' | ')}`);
        if (p.summary) {
          for (const key of ['total', 'main', 'fallback', 'fork']) {
            check(p.summary[key] === exp.summary[key], `L3 ${tag} 摘要 ${key}`, `期望 ${exp.summary[key]}，实际 ${p.summary[key]}`);
          }
          // 同源：摘要行必须由明细行数推导而来，不许两处各算一遍
          check(
            p.counts.一致 + p.counts.兜底 + p.counts.分叉 === p.summary.total
              && p.counts.一致 === p.summary.main
              && p.counts.兜底 === p.summary.fallback
              && p.counts.分叉 === p.summary.fork,
            `L3 ${tag} 摘要行与明细行同源`,
            `明细 一致 ${p.counts.一致} / 兜底 ${p.counts.兜底} / 分叉 ${p.counts.分叉}，`
              + `摘要 ${JSON.stringify(p.summary)}（两组数字必须同源，否则运维和 verify_all 看到的不是一个数）`,
          );
          check(p.verifyAllMatched, `L3 ${tag} 摘要行能被 verify_all 的正则解析`, `正则 ${RE_VERIFY_ALL} 没匹配上「${p.summaryLine}」`);
        }
      }
      if (exp.summaryLineExact) {
        check(p.summaryLine === exp.summaryLineExact, `L3 ${tag} 摘要行逐字`, `期望「${exp.summaryLineExact}」，实际「${p.summaryLine}」`);
      }
      if (exp.forked !== undefined) {
        check(asSet(p.forked) === asSet(exp.forked), `L2 ${tag} 分叉项清单`, `期望 ${asSet(exp.forked)}，实际 ${asSet(p.forked)}`);
      }
      if (exp.fallbackItems !== undefined) {
        check(asSet(p.fallbacks) === asSet(exp.fallbackItems), `L2 ${tag} 走兜底项清单`, `期望 ${asSet(exp.fallbackItems)}，实际 ${asSet(p.fallbacks)}`);
      }
      for (const [key, tag2] of [['fails', 'FAIL'], ['warns', 'WARN'], ['skip', '跳过'], ['pass', '略过']]) {
        if (exp[key] === undefined) continue;
        const got = p.rows.filter((x) => x.tag === tag2).map((x) => x.name);
        check(asSet(got) === asSet(exp[key]), `L2 ${tag} ${tag2} 名单`, `期望 ${asSet(exp[key])}，实际 ${asSet(got)}`);
      }
      if (exp.scan) {
        check(p.scan !== null, `L3 ${tag} 扫描汇总行可解析`, '没匹配到「角色常量扫描：扫 N 个文件，找到 N 个…」');
        if (p.scan) {
          for (const key of ['files', 'decls', 'dupGroups']) {
            check(p.scan[key] === exp.scan[key], `L3 ${tag} 扫描 ${key}`, `期望 ${exp.scan[key]}，实际 ${p.scan[key]}`);
          }
          // 同源：人读汇总里的「重复 N 组」必须等于逐条 FAIL + WARN 的条数
          const nFail = p.rows.filter((x) => x.tag === 'FAIL').length;
          const nWarn = p.rows.filter((x) => x.tag === 'WARN').length;
          check(
            p.scan.dupGroups === nFail + nWarn,
            `L3 ${tag} 重复组数与逐条明细同源`,
            `汇总说 ${p.scan.dupGroups} 组，明细列了 FAIL ${nFail} + WARN ${nWarn} 条`,
          );
        }
      }
      for (const needle of exp.stdoutContains || []) {
        check(r.stdout.includes(needle), `L2 ${tag} stdout 含「${needle}」`, `stdout 末尾：${r.stdout.trim().split('\n').slice(-3).join(' | ')}`);
      }
      for (const needle of exp.stdoutOmits || []) {
        check(!r.stdout.includes(needle), `L2 ${tag} stdout 不得含「${needle}」`, '这个状态下给出该结论就是误导');
      }
      for (const needle of exp.stderrContains || []) {
        check(r.stderr.includes(needle), `L2 ${tag} stderr 含「${needle}」`, `stderr：${r.stderr.trim().split('\n').slice(0, 3).join(' | ') || '(空)'}`);
      }
      if (exp.stderrClean) {
        check(r.stderr.trim() === '', `L2 ${tag} stderr 干净`, `stderr：${r.stderr.trim().split('\n').slice(0, 3).join(' | ')}`);
      }
    }

    /* ---- L4 稳定性 ---- */
    const first = probes.find((x) => x.id === 'all_same');
    const clone = probes.find((x) => x.id === 'all_same_clone');
    if (first && clone) {
      const a = runProbe(first);
      const b = runProbe(first);
      check(a.stdout === b.stdout, 'L4 确定性（同一夹具连跑两次输出一致）', '两次 stdout 不同 —— 检查器里存在跨次状态（DECL_RE.lastIndex 最常见）');
      const c = runProbe(clone);
      check(c.stdout === a.stdout, 'L4 跨夹具一致性（内容相同 → 判定相同）', '内容逐字相同的两份夹具输出不同 —— 跨文件状态泄漏');
    } else {
      check(false, 'L4 跨夹具一致性', '夹具表里缺少 all_same / all_same_clone 这对样本');
    }
  } // ← gateFlow 结束
} catch (e) {
  failures.push(`自检自身异常：${e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n    ') : String(e)}`);
}

/* ==========================================================================
 * 输出
 * ======================================================================== */

let fp;
try {
  fp = checkerFingerprint(CHECKER);
} catch {
  fp = { md5: '(读不到)', size: 0 };
}
const relChecker = path.relative(ROOT, CHECKER).split(path.sep).join('/') || CHECKER;

if (exitCode === 2) {
  console.error('[selftest] 结论：没有结论（检查器自身不可用，未执行任何判据比对）');
  console.error(`[selftest] 检查器 md5: ${fp.md5}  文件大小: ${fp.size} 字节`);
  console.error(`[selftest] 被测文件：${relChecker}`);
} else if (failures.length === 0) {
  console.log(`[selftest] PASS ${probeCount} 个夹具 / ${passes.length} 条断言 / 5 层`);
  console.log(`[selftest] 检查器 md5: ${fp.md5}  文件大小: ${fp.size} 字节`);
  console.log(`[selftest] 被测文件：${relChecker}`);
  console.log('[selftest] 夹具正文见 tests/fixtures/same_defs_probes.json');
} else {
  exitCode = 1;
  console.error(`[selftest] FAIL ${failures.length} 条不通过（通过 ${passes.length} 条 / ${probeCount} 个夹具）`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  console.error(`[selftest] 检查器 md5: ${fp.md5}  文件大小: ${fp.size} 字节`);
  console.error(`[selftest] 被测文件：${relChecker}`);
  console.error('[selftest] 先看有没有 L1 —— 若 L1 挂了，先修检查器，别去改夹具。');
}

process.exit(exitCode);
