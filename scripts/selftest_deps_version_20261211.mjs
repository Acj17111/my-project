/**
 * `check:deps`（`scripts/check_deps_version.mjs`）的**自检**（`npm run check:deps:selftest`）
 *
 * 判据真源：docs/检查器自检判据说明_六检查器_20261211.md 第二节（2.3 通过/失败条件、2.4 边界）。
 * 结构照 scripts/selftest_sideeffect_checker_20261210.mjs（五层 L0-L4）。
 *
 * ⚠️ 本脚本会在系统临时目录（os.tmpdir()）下建 `wb_selftest_<id>_<随机>` 目录，
 *    把**被测检查器的副本**复制进去（`<tmp>/scripts/check_deps_version.mjs`），
 *    再铺一份迷你项目（`<tmp>/package.json`、`<tmp>/package-lock.json`、
 *    `<tmp>/node_modules/<pkg>/package.json`），从那里执行副本。**不写仓库内任何文件**，finally 里自删。
 *    **全程不联网**：不带 `inject` 的探针一律 `--offline`；带 `inject` 的探针用注入文件代替 `npm view`。
 *
 * ============================================================================
 * 一、为什么需要这个东西
 * ============================================================================
 * 这个检查器的判据全是「版本三处对比」，写错不会崩，只会给出**方向相反的错话**：
 *   · 离线时三处不一致却报「全部健康」—— 2026-12-07 修过一次的真实回归：
 *     原实现只在 verdict === 'OK' 的分支里升级成 LOCK_MISMATCH，而离线模式 verdict 是
 *     LOCAL_ONLY，于是永不走那个分支。人看到「全部健康」就不会去 npm install。
 *   · `^0.1.4` 报成「落后」而不是「非精确」—— 提示的处置动作是错的：该去把 range 改成精确版本，
 *     不是去升级。
 *   · 查询失败（UNKNOWN）再叠加「三处不一致」—— 根因混乱，人以为依赖装错了。
 *   · `--pkg` 后面没跟值时把 `undefined` 当包名，或悄悄变成「检查全部」。
 * 这些都是 `node --check` 一律放行的。本自检把每一条变成一条可判定的红灯。
 *
 * ============================================================================
 * 二、五层各判什么
 * ============================================================================
 *   L0 语法：`node --check`。只挡语法错误，**不是健康证明**。
 *   L1 门禁：① 被测脚本必须带 `DEPS_VIEW_INJECT` 注入点 —— 否则 `OK / NOT_EXACT / DRIFT /
 *            NO_LATEST / UNKNOWN` 五种判定一个都测不到，而本自检**绝不联网**，只能以 exit 2
 *            说明「检查器版本不对，未执行任何判据比对」；
 *            ② 再用一份「一个依赖、四处一致、离线跑」的迷你项目冒烟：
 *            正确行为是 exit 0 +「– 仅本地」+「结论：全部健康」。不满足即以 exit 2 短路。
 *   L2 逐夹具：退出码、每个包的徽标、每个包的 verdict（来自「· 包名: VERDICT」行或徽标映射）、
 *            「结论：N / M 个依赖需要处理」、必须出现/绝不能出现的句子。
 *   L3 汇总与同源：① 徽标与 verdict 必须同源（同一包里徽标说「不一致」而结论行说 DRIFT 就是坏）；
 *            ② 「需要处理的个数」必须等于徽标里「既不健康也不仅本地」的包数；
 *            ③ **分支覆盖清单必须为空**：把 7 个 verdict 全跑一遍，缺哪个就点名打印哪个 ——
 *            缺口可见，而不是假装测了。
 *   L4 稳定性：同一夹具连跑两次输出逐字节一致；内容逐字相同的两份夹具输出也须一致。
 *
 * 输出末行打印被测检查器的 **md5 + 字节数**（2026-12-10「四个人手里四个版本」事故的教训）。
 *
 * ============================================================================
 * 三、为什么必须复制检查器、为什么自己 spawn
 * ============================================================================
 * ① 检查器的 `ROOT` 是 `new URL('../', import.meta.url)`，**命令行没有任何参数能改项目根**，
 *    所以只能「复制到 `<tmp>/scripts/` + 把迷你项目铺在 `<tmp>/` + 执行副本」。
 *    这顺带验证了「不依赖固定 cwd」。
 * ② 沙箱用 `tests/helpers/sandbox_checker.mjs` 的 `makeSandbox`（写文件/清理/指纹都复用），
 *    但**子进程由本文件自己 spawn**：需要给子进程注入 `DEPS_VIEW_INJECT`，而公共沙箱的
 *    `exec()` 不接受 env 参数。改公共沙箱会影响别人正在维护的另外两个自检，
 *    为一个参数去动共享件不划算 —— 这里自己拼 10 行 env 更安全。
 *
 * ============================================================================
 * 四、退出码（三态，不靠读输出猜）
 * ============================================================================
 *   0  全部断言通过
 *   1  判据 / 行为与期望不符（去看是判据变了，还是期望该改）
 *   2  **检查器自身不可用**（门禁失败、夹具读不到、缺注入点、环境缺失）—— 修检查器，别改期望
 * 自检脚本自身抛异常归 1，失败项里会写「自检自身异常：<栈>」，能区分。
 *
 * ============================================================================
 * 五、踩过的坑
 * ============================================================================
 *   1. 临时目录必须来自 `os.tmpdir()`，**不要用 `/tmp/`**（Windows 下 Node 看不到 Git Bash
 *      的虚拟路径，ENOENT 会被读成「检查器不可用」）。
 *   2. 子进程环境要显式删掉 `DEPS_VIEW_INJECT`（除非本探针就是要注入）：
 *      外层若残留该变量，不带 inject 的探针会静默走注入，测的就不是真路径了。
 *   3. 代理变量清空（与 verify_all / run_all_selftests 同口径）：万一将来有探针联网，
 *      也只会失败得更清楚，而不是卡在代理上 120 秒。
 *
 * 环境变量 `DEPS_CHECKER=<path>`：仅用于反向验证（指向一份改坏的副本）。CI 不设。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { makeSandbox, checkerFingerprint } from '../tests/helpers/sandbox_checker.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'deps_version_probes.json');

/** 被测检查器：默认仓库里那一份；允许用环境变量指向副本（仅反向验证用） */
const CHECKER = process.env.DEPS_CHECKER
  ? path.resolve(process.env.DEPS_CHECKER)
  : path.join(ROOT, 'scripts', 'check_deps_version.mjs');

/** 副本在沙箱里的落点：检查器 ROOT = new URL('../')，落在 <tmp>/scripts/ 下才对 */
const SANDBOX_SCRIPT = 'scripts/check_deps_version.mjs';

/** 判据说明 2.2 表里的 7 个 verdict —— 分支覆盖清单以它为准 */
const ALL_VERDICTS = ['OK', 'NOT_EXACT', 'DRIFT', 'LOCK_MISMATCH', 'NO_LATEST', 'LOCAL_ONLY', 'UNKNOWN'];

/** 徽标 → verdict。徽标是人读的，verdict 是「· 包名: X」与汇总结论用的，两者必须同源 */
const BADGE_VERDICT = {
  '✓ 健康': 'OK',
  '⚠ 落后': 'DRIFT',
  '⚠ 非精确': 'NOT_EXACT',
  '⚠ 不一致': 'LOCK_MISMATCH',
  '⚠ 无 latest': 'NO_LATEST',
  '– 仅本地': 'LOCAL_ONLY',
  '✗ 查询失败': 'UNKNOWN',
};

/** 「健康」的两档：OK（比对过上游）与 LOCAL_ONLY（离线没比上游但本地一致）都不算需处理 */
const HEALTHY_VERDICTS = ['OK', 'LOCAL_ONLY'];

/* ==========================================================================
 * 输出解析
 * ======================================================================== */

const RE_BADGE = /^【(.+?)】(.+)$/;
const RE_VERDICT_ROW = /^ {2}· (\S+): ([A-Z_]+)$/;
const RE_NEEDS_WORK = /结论：(\d+) \/ (\d+) 个依赖需要处理/;
const RE_ALL_HEALTHY = /结论：全部健康（/;

function parseOutput(stdout) {
  const out = { badges: {}, verdictRows: {}, needsWork: null, allHealthy: false };
  for (const raw of stdout.split('\n')) {
    const b = raw.match(RE_BADGE);
    if (b) {
      out.badges[b[1].trim()] = b[2].trim();
      continue;
    }
    const v = raw.match(RE_VERDICT_ROW);
    if (v) out.verdictRows[v[1]] = v[2];
  }
  const nw = stdout.match(RE_NEEDS_WORK);
  if (nw) out.needsWork = [Number(nw[1]), Number(nw[2])];
  out.allHealthy = RE_ALL_HEALTHY.test(stdout);
  return out;
}

/** 某个包的 verdict：优先取结论明细行，否则由徽标反查（OK / LOCAL_ONLY 只出现在徽标里） */
function verdictOf(parsed, name) {
  if (parsed.verdictRows[name]) return parsed.verdictRows[name];
  const badge = parsed.badges[name];
  if (!badge) return null;
  return BADGE_VERDICT[badge] || `(未知徽标 ${badge})`;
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

/** 环境前置：被测文件或夹具不在时，**不是判据问题**，必须是退出码 2 +「没有结论」。 */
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
 * 铺迷你项目 + 跑一次
 * ======================================================================== */

/**
 * 注入点环境变量名。2026-12-11 从 `DEPS_VIEW_INJECT` 改名为带项目前缀的版本
 * （原名过于通用，撞名概率不低）。被测脚本仍接受旧名（会额外警告），
 * 但自检**只用新名**，这样顺带验证了改名后的路径是通的。
 */
const INJECT_VAR = 'WB_SELFTEST_DEPS_VIEW_INJECT';

/**
 * 子进程环境：清代理；两个注入变量名都先删掉，只在本探针要注入时才设新名。
 *
 * 【为什么两个都删】外层若残留任意一个，不带 inject 的探针会静默走注入 ——
 * 那测的就不是真实路径了，而且失败信息会指向错误的地方。旧名也要删，
 * 因为被测脚本对旧名是兼容接受的。
 */
function childEnv(injectPath) {
  const env = { ...process.env };
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) {
    delete env[k];
  }
  delete env[INJECT_VAR];
  delete env.DEPS_VIEW_INJECT;   // 旧名：被测脚本仍兼容接受，必须一并删掉
  if (injectPath) env[INJECT_VAR] = injectPath;
  return env;
}

function runProbe(probe) {
  const sb = makeSandbox(probe.id);
  try {
    sb.copyFrom(CHECKER, SANDBOX_SCRIPT);
    for (const [rel, body] of Object.entries(probe.files || {})) {
      // files 的值可以是对象（按 JSON 落盘）或整段文本
      sb.write(rel, typeof body === 'string' ? body : `${JSON.stringify(body, null, 2)}\n`);
    }
    let injectPath = null;
    if (probe.inject) {
      injectPath = sb.write('_selftest_inject.json', `${JSON.stringify(probe.inject, null, 2)}\n`);
    }
    const r = spawnSync(process.execPath, [path.join(sb.root, SANDBOX_SCRIPT), ...(probe.args || [])], {
      cwd: sb.root,
      encoding: 'utf8',
      timeout: 120000,
      env: childEnv(injectPath),
    });
    return {
      // status === null 表示被信号杀掉（多为超时）；归一成 -1，避免与 0 比较时被读成「通过」
      status: typeof r.status === 'number' ? r.status : -1,
      stdout: r.stdout || '',
      stderr: r.stderr || '',
      parsed: parseOutput(r.stdout || ''),
    };
  } finally {
    sb.cleanup();
  }
}

/* ==========================================================================
 * 主流程
 * ======================================================================== */

let exitCode = 0;
let probeCount = 0;
const observedVerdicts = new Set();

try {
  /* ---- L0 语法前置（明确声明：不是健康证明） ---- */
  const syntax = spawnSync(process.execPath, ['--check', CHECKER], { encoding: 'utf8', cwd: ROOT });
  check(
    syntax.status === 0,
    'L0 检查器语法可解析（node --check）',
    `node --check 退出码 ${syntax.status}：${(syntax.stderr || '').trim().split('\n')[0] || '(无输出)'}\n`
      + '    ※ 这一项只能挡语法错误。判定分支写反、徽标映射漏一项，它一律放行，看 L1/L2。',
  );

  const gate = fixture.gate;
  const probes = fixture.probes || [];
  probeCount = probes.length;

  gateFlow: {
    /* ---- 门禁 ①：必须带注入点，否则 5 个 verdict 一个都测不到，而本自检不联网 ---- */
    const src = fs.readFileSync(CHECKER, 'utf8');
    if (!src.includes(INJECT_VAR)) {
      exitCode = 2;
      console.error(`[selftest] 检查器自身不可用 —— 没有 ${INJECT_VAR} 注入点（版本不对？）`);
      console.error(`  ✗ ${CHECKER} 里找不到 ${INJECT_VAR}`);
      console.error('  ※ 没有它，OK / NOT_EXACT / DRIFT / NO_LATEST / UNKNOWN 五种判定只能靠联网触达，');
      console.error('    而本自检**绝不联网**。这不是判据问题，是检查器版本问题 —— 别去改夹具。');
      console.error('  ※ 见 docs/检查器自检判据说明_六检查器_20261211.md 2.5（注入点是对被测脚本的改动，须单列变更清单）');
      break gateFlow;
    }
    check(true, `L1 门禁：检查器带 ${INJECT_VAR} 注入点（仅自检用，不设变量时行为不变）`);

    /* ---- 门禁 ②：最小迷你项目冒烟 ---- */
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
    if (smoke.status !== 0) problems.push(`退出码 ${smoke.status}（一个依赖、四处一致、离线的迷你项目应为 0）`);
    if (smoke.stderr.trim() !== '') problems.push(`stderr 非空：${smoke.stderr.trim().split('\n')[0]}`);
    if (!smoke.parsed.allHealthy) problems.push('stdout 里没有「结论：全部健康（」');
    if (!smoke.parsed.badges['pkg-a']) problems.push('stdout 里没有可解析的「【pkg-a】…」徽标行');

    if (problems.length > 0) {
      exitCode = 2;
      console.error('[selftest] 检查器自身不可用 —— 后面一个夹具都没跑（跑了也没意义）');
      for (const p of problems) console.error(`  ✗ ${p}`);
      console.error('  ※ 冒烟：package.json/lock/node_modules 都是 pkg-a@1.0.0 + --offline → 「– 仅本地」+ exit 0');
      console.error(`  ※ 被测文件：${CHECKER}`);
      console.error('  ---- stderr 原文 ----');
      for (const line of (smoke.stderr.trim() || '(空)').split('\n').slice(0, 12)) console.error(`  ${line}`);
      console.error('  ---- stdout 原文 ----');
      for (const line of (smoke.stdout.trim() || '(空)').split('\n').slice(0, 8)) console.error(`  ${line}`);
      break gateFlow;
    }
    check(probes.length >= 12, 'L2 夹具表规模', `只有 ${probes.length} 个夹具，至少要 12 个才覆盖得住 2.3/2.4 各条`);

    /* ---- L2/L3 逐夹具 ---- */
    for (const probe of probes) {
      const exp = probe.expect || {};
      const tag = probe.id;
      let r;
      try {
        r = runProbe(probe);
      } catch (e) {
        check(false, `L2 ${tag} 夹具可铺`, `${e && e.message ? e.message : e}`);
        continue;
      }
      const p = r.parsed;

      check(r.status === exp.exit, `L2 ${tag} 退出码`, `期望 ${exp.exit}，实际 ${r.status}`);

      for (const [name, badge] of Object.entries(exp.badges || {})) {
        check(p.badges[name] === badge, `L2 ${tag} 【${name}】徽标`, `期望「${badge}」，实际「${p.badges[name] === undefined ? '(没有这个包)' : p.badges[name]}」`);
        const v = verdictOf(p, name);
        check(
          BADGE_VERDICT[badge] === v || p.badges[name] !== badge,
          `L3 ${tag} 徽标与 verdict 同源 ${name}`,
          `徽标「${badge}」应映射到 ${BADGE_VERDICT[badge]}，实际 verdict 是 ${v}`,
        );
      }
      for (const [name, verdict] of Object.entries(exp.verdicts || {})) {
        const got = verdictOf(p, name);
        check(got === verdict, `L2 ${tag} ${name} verdict`, `期望 ${verdict}，实际 ${got}`);
        if (ALL_VERDICTS.includes(got)) observedVerdicts.add(got);
      }
      // 没显式写 verdicts 的探针也把徽标里出现的 verdict 记进覆盖清单
      for (const badge of Object.values(p.badges)) {
        if (BADGE_VERDICT[badge]) observedVerdicts.add(BADGE_VERDICT[badge]);
      }

      if (exp.conclusion === 'all_healthy') {
        check(p.allHealthy, `L2 ${tag} 结论为「全部健康」`, `stdout 末尾：${r.stdout.trim().split('\n').slice(-3).join(' | ')}`);
        check(p.needsWork === null, `L2 ${tag} 不得出现「需要处理」`, `实际 ${JSON.stringify(p.needsWork)}`);
      } else if (exp.conclusion === 'needs_work') {
        check(p.needsWork !== null, `L2 ${tag} 结论为「需要处理」`, `stdout 末尾：${r.stdout.trim().split('\n').slice(-3).join(' | ')}`);
        check(!p.allHealthy, `L2 ${tag} 不得说「全部健康」`, '明明有需处理项却给健康结论是最危险的错话');
      }
      if (exp.needsWork) {
        check(
          p.needsWork !== null && p.needsWork[0] === exp.needsWork[0] && p.needsWork[1] === exp.needsWork[1],
          `L2 ${tag} 「结论：N / M 个依赖需要处理」`,
          `期望 ${exp.needsWork.join(' / ')}，实际 ${p.needsWork ? p.needsWork.join(' / ') : '(没有这行)'}`,
        );
      }
      // 同源：需要处理的个数必须等于「徽标既不健康也不仅本地」的包数，且明细行一个不多一个不少
      if (p.needsWork) {
        const derivedBad = Object.entries(p.badges)
          .filter(([, b]) => BADGE_VERDICT[b] && !HEALTHY_VERDICTS.includes(BADGE_VERDICT[b]))
          .map(([n]) => n)
          .sort();
        check(
          p.needsWork[0] === derivedBad.length && asSet(Object.keys(p.verdictRows)) === asSet(derivedBad),
          `L3 ${tag} 「需要处理」个数与徽标/明细同源`,
          `汇总说 ${p.needsWork[0]} 个，徽标推出 ${derivedBad.length} 个（${asSet(derivedBad)}），`
            + `明细列了 ${asSet(Object.keys(p.verdictRows))}`,
        );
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

    /* ---- L3 分支覆盖：7 个 verdict 必须全部被触达，缺哪个点名哪个 ---- */
    const uncovered = ALL_VERDICTS.filter((v) => !observedVerdicts.has(v));
    check(
      uncovered.length === 0,
      'L3 分支覆盖：7 个 verdict 全部被触达',
      `未覆盖分支清单 = [${uncovered.join(', ')}]\n`
        + '    ※ 这条红了说明有判定分支一条夹具都没碰到（或注入点被删了）。'
        + '\n      不要把它改成「允许未覆盖」—— 缺口可见才有补的动力。',
    );

    /* ---- L3 注入标记的可见性（2026-12-11 加防护后新增） ----
     *
     * 两条必须同时成立，否则「注入能被一眼看见」这个防护是假的：
     *   ① 注入生效时，输出必须**出现**井号框标记（否则误触发时人看不出数据是假的）；
     *   ② 注入未生效时，输出**不得出现**该标记（否则真实数据被误标，人会怀疑自己的环境）。
     *
     * 为什么要在自检里锁：标记逻辑是一段纯展示代码，最容易在某次「精简输出」里被顺手删掉，
     * 而删掉它不会有任何功能退化 —— 正是那种「删了也没人发现」的防护。 */
    const injProbe = probes.find((x) => x.id === 'ok_online');
    const noInjProbe = probes.find((x) => x.id === 'offline_consistent');
    if (injProbe && noInjProbe) {
      const rInj = runProbe(injProbe);
      const rNo = runProbe(noInjProbe);
      check(
        rInj.stdout.includes('使用注入数据') && rInj.stdout.includes(INJECT_VAR),
        'L3 注入生效时输出带显著标记',
        `注入探针 ok_online 的输出里没有注入标记。stdout 前 300 字：\n${(rInj.stdout || '').slice(0, 300)}`,
      );
      check(
        !rNo.stdout.includes('使用注入数据'),
        'L3 未注入时输出不带标记（真实数据不得被误标）',
        '未注入探针 offline_consistent 的输出里出现了注入标记 —— 说明标记条件写反了（判的是「有没有注入」而不是「变量是否被设」）。',
      );
    }

    /* ---- L4 稳定性 ---- */
    const first = probes.find((x) => x.id === 'offline_consistent');
    const clone = probes.find((x) => x.id === 'offline_consistent_clone');
    if (first && clone) {
      const a = runProbe(first);
      const b = runProbe(first);
      check(a.stdout === b.stdout, 'L4 确定性（同一夹具连跑两次输出一致）', '两次 stdout 不同 —— 检查器里存在跨次状态');
      const c = runProbe(clone);
      check(c.stdout === a.stdout, 'L4 跨夹具一致性（内容相同 → 判定相同）', '内容逐字相同的两份夹具输出不同');
    } else {
      check(false, 'L4 跨夹具一致性', '夹具表里缺少 offline_consistent / offline_consistent_clone 这对样本');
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
  const uncovered = ALL_VERDICTS.filter((v) => !observedVerdicts.has(v));
  console.log(`[selftest] PASS ${probeCount} 个夹具 / ${passes.length} 条断言 / 5 层`);
  console.log(`[selftest] 分支覆盖：verdict ${ALL_VERDICTS.length - uncovered.length} / ${ALL_VERDICTS.length}`
    + `（未覆盖分支清单：[${uncovered.join(', ')}]）`);
  console.log(`[selftest] 检查器 md5: ${fp.md5}  文件大小: ${fp.size} 字节`);
  console.log(`[selftest] 被测文件：${relChecker}`);
  console.log('[selftest] 夹具正文见 tests/fixtures/deps_version_probes.json');
} else {
  exitCode = 1;
  console.error(`[selftest] FAIL ${failures.length} 条不通过（通过 ${passes.length} 条 / ${probeCount} 个夹具）`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  console.error(`[selftest] 检查器 md5: ${fp.md5}  文件大小: ${fp.size} 字节`);
  console.error(`[selftest] 被测文件：${relChecker}`);
  console.error('[selftest] 先看有没有 L1 —— 若 L1 挂了，先修检查器，别去改夹具。');
}

process.exit(exitCode);
