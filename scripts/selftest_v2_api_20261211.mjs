/**
 * `check:v2api`（`scripts/check_v2_api_20261207.mjs`）的**自检**（`npm run check:v2api:selftest`）
 *
 * 判据真源：docs/检查器自检判据说明_六检查器_20261211.md 第三节（3.2 通过/失败条件、3.3 边界）。
 * 结构照 scripts/selftest_sideeffect_checker_20261210.mjs（五层 L0-L4）。
 *
 * ⚠️ 本脚本会在系统临时目录（os.tmpdir()）下建 `wb_route_selftest_<id>_<随机>` 目录，
 *    把**被测检查器的副本**复制进去（`<tmp>/scripts/check_v2_api_20261207.mjs`），
 *    再按同样的相对路径铺夹具（`<tmp>/shared/engine.js`、`<tmp>/public/v2/index.html` …），
 *    然后从那里执行副本。**不写仓库内任何文件**，finally 里自删。
 *
 * ============================================================================
 * 一、为什么需要这个东西
 * ============================================================================
 * 这个检查器的职责是「v2 前端 data-api 声明的接口，后端是否真的存在」。它自己坏了，
 * 症状是**沉默的**：
 *   · 四类路由来源漏掉一类（比如 endsWith 那段被误删）→ 真仓库里那一族声明全部变 miss，
 *     或者反过来全部「通过」而其实没检查；
 *   · 把 startsWith 当路由（看着像修 bug）→ 任何 /api/flow/xxx 都通过，**真实缺失被漏报**；
 *   · 正则末尾 $ 被拼成 $$、占位符写成 {X} → 全部失配（这两条实测踩过）；
 *   · index.html 路径写错 → 若有人把它改成「找不到就跳过」，检查器永远绿而契约无人守。
 * 这些都不是 `node --check` 能发现的：语法全对，行为全错。
 *
 * 本自检要做的就是把上面每一条变成一条可判定的红灯：**改坏检查器 → 自检立刻红**。
 * 反向验证的实际做法见 docs 第一节 1.5；本轮实测记录在交付汇报里。
 *
 * ============================================================================
 * 二、五层各判什么
 * ============================================================================
 *   L0 语法：`node --check`。只挡语法错误，**不是健康证明**。
 *   L1 门禁：先用一份「四份后端文件都空 + HTML 有 unit 段但无 data-api」的沙箱跑一次，
 *            正确行为是 `精确 0 + 正则 0` / `声明 0` / `结论：全部匹配（0 / 0）` + exit 0 + stderr 空。
 *            不满足就打印「没有结论（检查器自身不可用）」以 **exit 2** 退出，**后面一个夹具都不跑**
 *            —— 坏了的状态下逐条比对只会产出 20 条噪声把根因埋掉。
 *   L2 逐夹具：每个夹具的退出码、声明数、路由池(精确/正则)条数、未匹配清单、
 *            stderr 是否干净、命中清单，逐项与期望比对。
 *   L3 汇总与同源：① 命中数 + 未匹配数 === 声明数（不变式，防「一半声明被吞掉」）；
 *            ② 「全部匹配（N / N）」与声明数一致、「M 条找不到」与未匹配清单长度一致
 *            —— 人读结论与明细必须同源；③ 声明数本身要与夹具里「方法名 + 路径」的条数相等
 *            （判据 3.3.4：跳过太多会假通过）；④ 正则来源列的原文逐字核对（$ 剥离、占位符）。
 *   L4 稳定性：同一夹具连跑两次输出逐字节一致；内容逐字相同的两份夹具（id 不同）输出也须一致。
 *
 * 输出末行打印被测检查器的 **md5 + 字节数**：2026-12-10 出过「四个人手里四个版本」的事故，
 * 没有 md5 时一句「我跑过了」根本对不上号。
 *
 * ============================================================================
 * 三、为什么夹具在 json 里、为什么要复制检查器
 * ============================================================================
 * ① 夹具正文含「假路由、裸前缀、缺失文件」这类坏样本。写成本文件里的字符串字面量会被
 *    **同仓库的其他检查器**（如 check_script_sideeffects）扫到并误判。json 不在那些扫描范围内。
 * ② 被测检查器的 ROOT / ROUTE_FILES / V2_HTML 全是模块级常量，命令行无法指认项目根。
 *    唯一可行的「换一份后端源码」办法是：复制检查器到临时目录，把夹具铺在它旁边，
 *    让 `new URL('../', import.meta.url)` 自然解析到沙箱根。这顺带验证了「不依赖固定 cwd」。
 *
 * ============================================================================
 * 四、退出码（三态，不靠读输出猜）
 * ============================================================================
 *   0  全部断言通过
 *   1  判据 / 行为与期望不符（去看是判据变了还是期望该改）
 *   2  **检查器自身不可用**（门禁崩、夹具读不到、环境缺失）—— 修检查器，别改期望
 * 自检脚本自身抛异常归 1，失败项里会写「自检自身异常：<栈>」，能区分。
 *
 * 环境变量 `V2API_CHECKER=<path>`：仅用于反向验证（指向一份改坏的副本）。
 * 常规使用 / CI 不要设置 —— 那样测的就不是仓库里那一份了。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { makeSandbox, fingerprint } from '../tests/helpers/route_sandbox.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'v2_api_probes.json');

/** 被测检查器：默认仓库里那一份；允许用环境变量指向副本（仅反向验证用） */
const CHECKER = process.env.V2API_CHECKER
  ? path.resolve(process.env.V2API_CHECKER)
  : path.join(ROOT, 'scripts', 'check_v2_api_20261207.mjs');

/**
 * 副本在沙箱里的落点。**必须是 scripts/ 下、文件名随意**：
 * 检查器的 ROOT 是 `new URL('../', import.meta.url)`，落到 `<tmp>/scripts/x.mjs`
 * 时 ROOT 正好是 `<tmp>/`，夹具才铺得进去。
 */
const SANDBOX_SCRIPT = 'scripts/check_v2_api_20261207.mjs';

/* ==========================================================================
 * 输出解析（人读文本 → 结构化数字）
 * ======================================================================== */

const RE_POOL = /后端路由池：精确路径 (\d+) 条 \+ 正则 (\d+) 条/;
const RE_DECLARED = /v2 声明\s*：(\d+) 个唯一路径/;
const RE_ALL_MATCH = /结论：全部匹配（(\d+) \/ (\d+)）/;
const RE_MISS_SUM = /结论：(\d+) 条声明在后端找不到对应路由/;
const RE_HIT_LINE = /^\s+✓\s+(\S+)(?:\s+←\s+(.*))?$/;
const RE_MISS_HEAD = /^\s+✗\s+(\S+)$/;
const RE_SCREENS = /^\s+出现在屏：(.+)$/;

/**
 * 把检查器的人读输出拆成可比较的字段。
 * 只认固定格式行 —— 格式漂移会在这里变成 undefined，进而被断言抓住（不会静默通过）。
 */
function parseOutput(stdout) {
  const out = {
    staticCount: null,
    patternCount: null,
    declaredCount: null,
    allMatch: null,
    missSum: null,
    hits: [],
    misses: [],
  };
  const pool = stdout.match(RE_POOL);
  if (pool) {
    out.staticCount = Number(pool[1]);
    out.patternCount = Number(pool[2]);
  }
  const dec = stdout.match(RE_DECLARED);
  if (dec) out.declaredCount = Number(dec[1]);
  const all = stdout.match(RE_ALL_MATCH);
  if (all) out.allMatch = { hit: Number(all[1]), total: Number(all[2]) };
  const ms = stdout.match(RE_MISS_SUM);
  if (ms) out.missSum = Number(ms[1]);

  const lines = stdout.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const h = lines[i].match(RE_HIT_LINE);
    if (h) {
      out.hits.push({ p: h[1], raw: (h[2] || '').trim() });
      continue;
    }
    const m = lines[i].match(RE_MISS_HEAD);
    if (m) {
      const sc = (lines[i + 1] || '').match(RE_SCREENS);
      out.misses.push({ p: m[1], screens: sc ? sc[1].trim() : '' });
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
 * 把它们混进 exit 1 会让人以为「判据变了」，去改本来没错的期望。
 */
function bailEnv(what, detail) {
  console.error(`[selftest] 结论：没有结论（${what}，未执行任何判据比对）`);
  console.error(`  ✗ ${detail}`);
  try {
    const fp0 = fingerprint(CHECKER);
    console.error(`[selftest] 检查器 md5: ${fp0.md5}  文件大小: ${fp0.size} 字节`);
  } catch {
    /* 检查器本身都读不到，md5 打不出来，只报路径 */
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
 * 跑一个夹具（新沙箱，跑完即删）
 * ======================================================================== */

function runProbe(probe, extraArgs = []) {
  const sb = makeSandbox(probe.id);
  try {
    sb.copy(CHECKER, SANDBOX_SCRIPT);
    for (const [rel, body] of Object.entries(probe.files || {})) sb.write(rel, body);
    if (typeof probe.html === 'string') sb.write('public/v2/index.html', probe.html);
    const r = sb.exec(SANDBOX_SCRIPT, extraArgs);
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
      + '    ※ 这一项只能挡语法错误。判据写错、正则拼错、漏一类路由来源，它一律放行，看 L1/L2。',
  );

  const gate = fixture.gate;
  const probes = fixture.probes || [];
  probeCount = probes.length;

  /* ==========================================================================
   * L1 门禁：空仓库冒烟（不测判据，只测「这个进程能不能正常启动并给出结论」）
   *
   * 【为什么必须在任何夹具之前】检查器若在启动或解析阶段就崩（比如 index.html 路径改错、
   * 某个标识符未定义），跑 10 个夹具只会产出 30 条「判据不符」，把根因埋掉。
   * 空仓库是成本最低的探针：正确行为是 0/0/0 + exit 0 + stderr 空。
   * ========================================================================== */
  gateFlow: {
    const smoke = runProbe(gate);
    const problems = [];
    if (smoke.status !== 0) problems.push(`退出码 ${smoke.status}（空仓库应为 0）`);
    if (smoke.stderr.trim() !== '') problems.push(`stderr 非空：${smoke.stderr.trim().split('\n')[0]}`);
    if (!smoke.parsed.allMatch) problems.push('stdout 里没有可解析的「结论：全部匹配（N / N）」');
    if (smoke.parsed.declaredCount !== 0) problems.push(`声明数应为 0，实际 ${smoke.parsed.declaredCount}`);
    if (smoke.parsed.staticCount !== 0 || smoke.parsed.patternCount !== 0) {
      problems.push(`路由池应为 0/0，实际 ${smoke.parsed.staticCount}/${smoke.parsed.patternCount}`);
    }

    if (problems.length > 0) {
      exitCode = 2;
      console.error('[selftest] 检查器自身不可用 —— 后面一个夹具都没跑（跑了也没意义）');
      for (const p of problems) console.error(`  ✗ ${p}`);
      console.error('  ※ 空仓库冒烟：四份后端文件为空 + HTML 有 unit 段无 data-api → 0/0/0 + exit 0');
      console.error(`  ※ 被测文件：${CHECKER}`);
      console.error('  ---- stderr 原文 ----');
      for (const line of (smoke.stderr.trim() || '(空)').split('\n').slice(0, 12)) console.error(`  ${line}`);
      console.error('  ---- stdout 原文 ----');
      for (const line of (smoke.stdout.trim() || '(空)').split('\n').slice(0, 8)) console.error(`  ${line}`);
      break gateFlow;
    }
    check(smoke.parsed.allMatch.total === 0 && smoke.parsed.allMatch.hit === 0, 'L1 空仓库冒烟：结论全部匹配（0 / 0）');
    check(probes.length >= 8, 'L2 夹具表规模', `只有 ${probes.length} 个夹具，至少要 8 个才覆盖得住四类来源 + 各边界`);

    /* ---- L2/L3 逐夹具 ---- */
    for (const probe of probes) {
      const exp = probe.expect || {};
      const r = runProbe(probe, ['--verbose']);
      const p = r.parsed;
      const tag = probe.id;

      check(r.status === exp.exit, `L2 ${tag} 退出码`, `期望 ${exp.exit}，实际 ${r.status}`);
      // 退出码 2 的夹具（HTML 缺失）在解析声明之前就崩了，没有声明数可比 —— 只对 0/1 比
      if (exp.declaredCount !== undefined) {
        check(
          p.declaredCount === exp.declaredCount,
          `L3 ${tag} 解析出的声明数`,
          `期望 ${exp.declaredCount}（夹具里「方法名+路径」的条数），实际 ${p.declaredCount}`
            + '\n    ※ 这一项防「跳过太多导致假通过」：声明全被跳过时结论也是「全部匹配」。',
        );
      }
      if (exp.staticCount !== undefined) {
        check(p.staticCount === exp.staticCount, `L3 ${tag} 精确路径条数`, `期望 ${exp.staticCount}，实际 ${p.staticCount}`);
      }
      if (exp.patternCount !== undefined) {
        check(p.patternCount === exp.patternCount, `L3 ${tag} 正则条数`, `期望 ${exp.patternCount}，实际 ${p.patternCount}`);
      }

      if (Array.isArray(exp.missPaths)) {
        const gotMiss = asSet(p.misses.map((m) => m.p));
        check(gotMiss === asSet(exp.missPaths), `L2 ${tag} 未匹配清单`, `期望 ${asSet(exp.missPaths)}，实际 ${gotMiss}`);
      }
      if (exp.hitPaths) {
        const gotHit = asSet(p.hits.map((h) => h.p));
        check(gotHit === asSet(exp.hitPaths), `L2 ${tag} 命中清单`, `期望 ${asSet(exp.hitPaths)}，实际 ${gotHit}`);
      }
      if (exp.missScreens) {
        for (const [pth, screens] of Object.entries(exp.missScreens)) {
          const got = p.misses.find((m) => m.p === pth);
          check(got && got.screens === screens, `L2 ${tag} 屏号明细 ${pth}`, `期望「${screens}」，实际「${got ? got.screens : '(没报这条)'}」`);
        }
      }
      if (exp.expectRaw) {
        for (const [pth, raw] of Object.entries(exp.expectRaw)) {
          const got = p.hits.find((h) => h.p === pth);
          check(
            got && got.raw === raw,
            `L3 ${tag} 正则来源原文 ${pth}`,
            `期望「${raw}」，实际「${got ? got.raw : '(没命中)'}」`
              + '\n    ※ 末尾 $ 必须只留一个、占位符必须是真正则片段。JS 里 $$ 与 $ 行为等价，'
              + '\n      只能靠来源列这条可观测信号锁住（判据 3.3.2 / 3.3.3）。',
          );
        }
      }

      // 不变式：命中数 + 未匹配数 === 声明数。对不上说明有一部分声明既没命中也没报出来。
      if (p.declaredCount !== null) {
        check(
          p.hits.length + p.misses.length === p.declaredCount,
          `L3 ${tag} 不变式 命中 + 未匹配 = 声明数`,
          `${p.hits.length} + ${p.misses.length} ≠ ${p.declaredCount}`,
        );
      }
      // 人读结论与明细同源
      if (exp.exit === 0) {
        check(
          p.allMatch !== null && p.allMatch.total === p.declaredCount && p.allMatch.hit === p.declaredCount,
          `L3 ${tag} 结论行与声明数同源`,
          `结论行 ${JSON.stringify(p.allMatch)}，声明数 ${p.declaredCount}`,
        );
      } else if (exp.exit === 1) {
        check(
          p.missSum === p.misses.length && p.missSum === p.declaredCount - p.hits.length,
          `L3 ${tag} 结论行与明细同源`,
          `结论写 ${p.missSum} 条找不到，明细列了 ${p.misses.length} 条，命中 ${p.hits.length} / 声明 ${p.declaredCount}`,
        );
      }

      // stderr 契约：正常路径（0/1）必须干净；崩（2）必须给出可读原因
      if (exp.stderrContains) {
        for (const needle of exp.stderrContains) {
          check(r.stderr.includes(needle), `L2 ${tag} stderr 含「${needle}」`, `stderr：${r.stderr.trim().split('\n').slice(0, 3).join(' | ') || '(空)'}`);
        }
      } else {
        check(r.stderr.trim() === '', `L2 ${tag} stderr 干净`, `stderr：${r.stderr.trim().split('\n').slice(0, 3).join(' | ')}`);
      }
      if (exp.stdoutOmits) {
        for (const needle of exp.stdoutOmits) {
          check(!r.stdout.includes(needle), `L2 ${tag} stdout 不得含「${needle}」`, '崩之前不该打出结论行');
        }
      }
    }

    /* ---- L4 稳定性：同一夹具连跑两次 + 同内容两份夹具判定一致 ---- */
    const first = probes.find((x) => x.id === 'four_sources');
    const clone = probes.find((x) => x.id === 'four_sources_clone');
    if (first && clone) {
      const a = runProbe(first, ['--verbose']);
      const b = runProbe(first, ['--verbose']);
      check(a.stdout === b.stdout, 'L4 确定性（同一夹具连跑两次输出一致）', '两次 stdout 不同 —— 检查器里存在跨次状态');
      const c = runProbe(clone, ['--verbose']);
      check(c.stdout === a.stdout, 'L4 跨夹具一致性（内容相同 → 判定相同）', '内容逐字相同的两份夹具输出不同');
    } else {
      check(false, 'L4 跨夹具一致性', '夹具表里缺少 four_sources / four_sources_clone 这对样本');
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
  console.error('[selftest] 结论：没有结论（检查器自身不可用，未执行任何判据比对）');  console.error(`[selftest] 检查器 md5: ${fp.md5}  文件大小: ${fp.size} 字节`);
  console.error(`[selftest] 被测文件：${relChecker}`);
} else if (failures.length === 0) {
  console.log(`[selftest] PASS ${probeCount} 个夹具 / ${passes.length} 条断言 / 5 层`);
  console.log(`[selftest] 检查器 md5: ${fp.md5}  文件大小: ${fp.size} 字节`);
  console.log(`[selftest] 被测文件：${relChecker}`);
  console.log('[selftest] 夹具正文见 tests/fixtures/v2_api_probes.json');
} else {
  exitCode = 1;
  console.error(`[selftest] FAIL ${failures.length} 条不通过（通过 ${passes.length} 条 / ${probeCount} 个夹具）`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  console.error(`[selftest] 检查器 md5: ${fp.md5}  文件大小: ${fp.size} 字节`);
  console.error(`[selftest] 被测文件：${relChecker}`);
  console.error('[selftest] 先看有没有 L1 —— 若 L1 挂了，先修检查器，别去改夹具。');
}

process.exit(exitCode);
