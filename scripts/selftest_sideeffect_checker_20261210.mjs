/**
 * 副作用检查器的**自检**（`npm run check:sideeffect:selftest`）
 *
 * ⚠️ 本脚本会写入文件：在系统临时目录（os.tmpdir()）下建一个 `sideeffect_selftest_*` 目录，
 *    把 tests/fixtures/sideeffect_selftest_probes.json 里的探针正文写成 .mjs 供检查器扫。
 *    全程**不碰** data/、不碰 4174 线上服务、不写仓库内任何文件。
 *
 * 还原：无需手工还原 —— 脚本在 finally 里 `fs.rmSync(dir, {recursive:true, force:true})` 自删。
 *    若进程被强杀留下残留，删掉 `<系统临时目录>/sideeffect_selftest_*` 即可。
 *
 * 目标范围：仅系统临时目录下的自检探针（不入库、不参与体检、不被 git 跟踪）。
 *
 * ============================================================================
 * 一、为什么需要这个东西
 * ============================================================================
 * 检查器检查的是**别人的脚本**，它自己坏了没人检查。2026-12-10 一天之内坏了两次：
 *   · 20:21 版引用了当时不存在的 `RE_NEGATION` → 每个被扫文件都报 `is not defined`；
 *   · 20:26 版引用了当时不存在的 `LIVE_CTX_UP`   → 同上。
 * 两次都是「运行时才炸」，症状是**每个文件都失败、exit 2**。而当时的自保手段只有
 * `node --check`（语法检查）—— 未定义标识符是运行时错误，`node --check` 一律给 SYNTAX OK。
 * 于是：检查器已经瘫了，`node --check` 说没问题，直到有人跑 verify:quick 才发现体检变红。
 *
 * 本自检要做的就是把这件事变成一条可判定的红灯：**改坏检查器 → 自检立刻红**。
 *
 * ============================================================================
 * 二、断言分五层（每层单独报，失败点互不掩盖）
 * ============================================================================
 *   L0 语法：`node --check`。⚠️ 只挡语法错误，**不是健康证明**（见第一节）。留着只为
 *            在「连语法都没过」时给出比 exit 2 更直白的提示。
 *   L1 健康：退出码必须是 0 或 1；出现 exit 2 / `读文件失败` 一律先报「检查器自身异常」。
 *            这一层的存在，是为了让后来人**不再把「检查器崩了」误读成「被扫文件有问题」**。
 *   L2 逐探针：每个探针的 hasSideEffect / status / missing 三项与期望逐项比对，
 *            不一致要指名是哪个探针、哪一项、期望什么、实际什么。
 *   L3 汇总：① JSON summary 与「由探针期望推导出的数」逐个相等；② 输出里的不变式
 *            `合规 + 有任一缺失的脚本数 === 有副作用数` 成立；③ 人读汇总行（verify_all 解析的
 *            那一行，格式固定）与 JSON summary 完全一致 —— 这三处**必须同源**，否则
 *            「JSON 说 3 个缺失、人读行说 2 个」会让两拨人对着两个真源吵架。
 *   L4 稳定性：同目录连跑两次结果必须逐字节一致（带 g 标志的正则 lastIndex 泄漏会让第二次跑出不同答案）；
 *            且内容逐字相同的两个探针判定必须完全一致（跨文件状态泄漏同理）。
 *
 * ============================================================================
 * 三、为什么探针正文放在 .json 而不是本文件里
 * ============================================================================
 * 本文件自己也在 scripts/ 下、也会被同一个检查器扫。探针正文必须包含写动词（POST）、
 * 线上端口（4174）、store 写形态 —— 若写成这里的字符串字面量，检查器会把**自检脚本自己**
 * 判成「线上写脚本」，于是要给自检脚本补 ①②③，而它压根没有可写的业务对象（③ 无从填）。
 * 放 .json 后：检查器只扫目录顶层 .mjs/.js（不递归、非 .mjs 记 skipped），json 天然不在扫描范围。
 * 附带好处：探针是「数据」不是「代码」，加一条探针只改 json，不动本文件。
 *
 * ============================================================================
 * 四、退出码
 * ============================================================================
 *   0  全部断言通过
 *   1  有断言不通过（逐条打印期望 vs 实际）
 * 不用 2：「自检自身异常」与「检查器自身异常」都归 1，但报错文案分开写清，不靠退出码区分。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'sideeffect_selftest_probes.json');

/**
 * 被测检查器路径。
 *
 * 默认取仓库里的那一份。**允许用环境变量指向一份副本**，唯一用途是「反向验证」：
 * 把检查器复制到临时路径、在副本上改坏某条判据、再指向副本跑自检，确认自检会红。
 * 为什么不改真文件：这个检查器可能正被别人同时在改（2026-12-10 出过一次两人同改、
 * 中间态引用未定义标识符、exit 2 的事故），为了验证自检而临时改真文件，风险远大于收益。
 * 常规使用 / CI 不要设这个变量 —— 那样测的就不是仓库里那一份了。
 */
const CHECKER = process.env.SIDEEFFECT_CHECKER
  ? path.resolve(process.env.SIDEEFFECT_CHECKER)
  : path.join(ROOT, 'scripts', 'check_script_sideeffects_20261210.mjs');

/** 人读汇总行的格式契约（verify_all 靠它解析，所以这里必须按字面锁住） */
const RE_SUMMARY =
  /\[sideeffect\] 脚本 (\d+) \/ 有副作用 (\d+) \/ 合规 (\d+) \/ 缺失警示 (\d+) \/ 缺失还原说明 (\d+) \/ 缺失目标范围 (\d+)/;

/** 标注项（fail 时 missing 里的取值，仅此三种） */
const MARK_LABELS = ['效果警示', '还原说明', '目标范围'];

/* ==========================================================================
 * 断言收集
 * ======================================================================== */

const failures = [];
const passes = [];

/**
 * 记一条断言结果。
 * @param {boolean} ok
 * @param {string} label 断言名（会打印，所以要能一句话说清在比什么）
 * @param {string} [detail] 失败时的期望 vs 实际
 */
function check(ok, label, detail = '') {
  if (ok) {
    passes.push(label);
    return;
  }
  failures.push(detail ? `${label} —— ${detail}` : label);
}

/** 把 missing 数组归一成可比较的集合字符串（顺序不应参与比较） */
const asSet = (arr) => [...new Set(arr || [])].sort().join(' / ') || '(空)';

/* ==========================================================================
 * 跑检查器
 * ======================================================================== */

/**
 * 用 `--dir <临时目录>` 跑一次检查器。
 * @param {string} dir 探针目录
 * @param {string[]} [extraArgs] 追加参数（--json 等）
 * @returns {{status:number, stdout:string, stderr:string, signal:string|null}}
 */
function runChecker(dir, extraArgs = []) {
  const r = spawnSync(process.execPath, [CHECKER, '--dir', dir, ...extraArgs], {
    encoding: 'utf8',
    cwd: ROOT,
    timeout: 120000,
  });
  return {
    status: typeof r.status === 'number' ? r.status : -1,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
    signal: r.signal || null,
  };
}

/**
 * 「检查器自身异常」的统一判定：exit 不是 0/1，或 stderr 出现读文件失败。
 *
 * 【为什么单独成函数】今天两次事故的共同点就是这两条，而当时的报错文案让人以为是
 * 「被扫文件有问题」。这里把它们归成一句话，并且**优先级高于 L2/L3**：
 * 检查器都没跑完，逐探针比对是没有意义的，先报根因、别让 20 条「判据不符」把它埋了。
 *
 * 返回「原因数组」而不是拼好的字符串：同一个原因（如退出码 2）在 --json 与人读两次运行里
 * 会各出现一次，拼字符串会导致同句话重复两遍，读起来像有两个不同的问题。
 *
 * @param {{status:number, stdout:string, stderr:string, signal:string|null}} r
 * @returns {string[]} 异常原因（正常时为空数组）
 */
function checkerUnhealthy(r) {
  const bad = [];
  if (r.status !== 0 && r.status !== 1) bad.push(`退出码 ${r.status}（只接受 0/1）`);
  const readFail = r.stderr.split('\n').filter((l) => l.includes('读文件失败'));
  if (readFail.length > 0) bad.push(`有 ${readFail.length} 条「读文件失败」`);
  if (r.stderr.includes('退出码 2')) bad.push('stderr 明确写了「退出码 2（脚本自身异常）」');
  if (r.signal) bad.push(`被信号 ${r.signal} 终止`);
  return bad;
}

/* ==========================================================================
 * 主流程
 * ======================================================================== */

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sideeffect_selftest_'));
let exitCode = 0;

try {
  /* ---- L0 语法前置（明确标注：不是健康证明） ---- */
  const syntax = spawnSync(process.execPath, ['--check', CHECKER], { encoding: 'utf8', cwd: ROOT });
  check(
    syntax.status === 0,
    'L0 检查器语法可解析（node --check）',
    `node --check 退出码 ${syntax.status}：${(syntax.stderr || '').trim().split('\n')[0] || '(无输出)'}\n`
      + '    ※ 这一项只能挡语法错误。未定义标识符（今天两次事故的形态）它一律放行，看 L1。',
  );

  /* ---- 准备探针 ---- */
  const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const probes = fixture.probes || [];
  const cleanSet = new Set(fixture.cleanSet || []);
  check(probes.length >= 8, 'L2 探针表规模', `只有 ${probes.length} 个探针，至少要有 8 个才覆盖得住各判据`);

  const mixedDir = path.join(tmpRoot, 'mixed');
  const cleanDir = path.join(tmpRoot, 'clean');
  fs.mkdirSync(mixedDir, { recursive: true });
  fs.mkdirSync(cleanDir, { recursive: true });
  for (const p of probes) {
    const body = `${(p.content || []).join('\n')}\n`;
    fs.writeFileSync(path.join(mixedDir, p.file), body, 'utf8');
    if (cleanSet.has(p.file)) fs.writeFileSync(path.join(cleanDir, p.file), body, 'utf8');
  }

  /* ---- 混编目录：一次跑，JSON + 人读两种输出都拿 ---- */
  const mixed = runChecker(mixedDir, ['--json']);
  const mixedHuman = runChecker(mixedDir);

  let parsed = null;
  let parseProblem = '';
  try {
    parsed = JSON.parse(mixed.stdout);
  } catch {
    parseProblem = `stdout 前 200 字：${mixed.stdout.slice(0, 200) || '(空)'}`;
  }
  // --json 模式下「读文件失败」不进 stderr，而是进 JSON 的 errors 数组（见检查器 main 的错误分支），
  // 所以健康判定必须把两处都看：只看 stderr 会漏掉 --json 这一支。
  const jsonErrors = parsed && Array.isArray(parsed.errors) ? parsed.errors : [];

  const unhealthyList = [...new Set([
    ...checkerUnhealthy(mixed),
    ...checkerUnhealthy(mixedHuman),
    parseProblem ? `--json 输出不可解析（${parseProblem}）` : '',
    jsonErrors.length > 0 ? `--json 报 ${jsonErrors.length} 条 errors（例：${String(jsonErrors[0]).slice(0, 120)}）` : '',
  ].filter(Boolean))];
  const unhealthy = unhealthyList.length > 0 ? unhealthyList.join('；') : null;

  check(
    unhealthy === null,
    'L1 检查器自身健康（退出码 0/1，无「读文件失败」）',
    `${unhealthy}\n`
      + '    ※ 这是「检查器自己坏了」，不是探针有问题 —— 所以后面不再逐探针比对，先修检查器。\n'
      + `    --json stderr：${(mixed.stderr || '(空)').trim().split('\n').slice(0, 6).join('\n                   ')}\n`
      + `    人读  stderr：${(mixedHuman.stderr || '(空)').trim().split('\n').slice(0, 6).join('\n                   ')}`,
  );

  // 检查器自身异常时，逐探针/汇总比对没有意义（每项都会红，把根因埋掉）。
  // 这不是「少测了」：L1 已经明确判红，此处只负责不让噪声盖住根因。
  const canCompare = unhealthy === null && parsed !== null && Array.isArray(parsed.scripts);
  if (!canCompare && unhealthy === null) {
    check(false, 'L1 --json 结构', `返回里没有 scripts 数组（实际键：${parsed ? Object.keys(parsed).join(',') : 'null'}）`);
  }

  if (canCompare) {
    /* ---- L2 逐探针 ---- */
    const byFile = new Map(parsed.scripts.map((s) => [s.file, s]));
    for (const p of probes) {
      const got = byFile.get(p.file);
      const exp = p.expect;
      if (!got) {
        check(false, `L2 ${p.file}`, '检查器没有返回这个探针的结果（文件是否被跳过？）');
        continue;
      }
      check(
        got.hasSideEffect === exp.hasSideEffect,
        `L2 ${p.file} hasSideEffect`,
        `期望 ${exp.hasSideEffect}，实际 ${got.hasSideEffect}`,
      );
      check(
        got.status === exp.status,
        `L2 ${p.file} status`,
        `期望 ${exp.status}，实际 ${got.status}`,
      );
      const gotMissing = (got.missing || []).filter((x) => MARK_LABELS.includes(x));
      check(
        asSet(gotMissing) === asSet(exp.missing),
        `L2 ${p.file} missing`,
        `期望 ${asSet(exp.missing)}，实际 ${asSet(gotMissing)}`,
      );
    }

    /* ---- L4 跨文件独立性：内容逐字相同的探针，判定必须一致 ---- */
    const c1 = byFile.get('c1_live_write_a.mjs');
    const c2 = byFile.get('c2_live_write_b.mjs');
    if (c1 && c2) {
      const sig = (s) => `${s.hasSideEffect}|${s.status}|${asSet(s.missing)}`;
      check(
        sig(c1) === sig(c2),
        'L4 跨文件独立性（同内容两探针判定一致）',
        `c1 = ${sig(c1)}；c2 = ${sig(c2)}\n`
          + '    ※ 不一致说明检查器在文件之间留了状态（典型是可复用正则的 lastIndex 没重置）。',
      );
    } else {
      check(false, 'L4 跨文件独立性', '缺少 c1_live_write_a.mjs / c2_live_write_b.mjs 这对样本');
    }

    /* ---- L3 汇总：期望推导值 === JSON summary === 人读汇总行 ---- */
    const judged = probes.filter((p) => p.expect.hasSideEffect && p.expect.status !== 'exempt');
    const derived = {
      scanned: probes.length,
      sideEffects: judged.length,
      compliant: probes.filter((p) => p.expect.status === 'pass').length,
      missingWarning: judged.filter((p) => p.expect.missing.includes('效果警示')).length,
      missingRestore: judged.filter((p) => p.expect.missing.includes('还原说明')).length,
      missingScope: judged.filter((p) => p.expect.missing.includes('目标范围')).length,
    };

    for (const key of Object.keys(derived)) {
      check(
        parsed.summary[key] === derived[key],
        `L3 summary.${key}`,
        `期望 ${derived[key]}（按探针表推导），实际 ${parsed.summary[key]}`,
      );
    }

    // 不变式：合规数 + 有任一缺失的脚本数 === 有副作用数（文件头承诺的恒等式）
    const withAnyMissing = judged.filter((p) => p.expect.missing.length > 0).length;
    check(
      parsed.summary.compliant + withAnyMissing === parsed.summary.sideEffects,
      'L3 不变式 合规 + 有缺失者 = 有副作用',
      `${parsed.summary.compliant} + ${withAnyMissing} ≠ ${parsed.summary.sideEffects}`,
    );

    // 人读汇总行（verify_all 的解析目标）必须与 JSON 同源
    const m = mixedHuman.stdout.match(RE_SUMMARY);
    if (!m) {
      check(false, 'L3 人读汇总行格式', `没匹配到固定格式的汇总行。stdout 末尾：${mixedHuman.stdout.trim().split('\n').slice(-3).join(' | ')}`);
    } else {
      const human = {
        scanned: Number(m[1]),
        sideEffects: Number(m[2]),
        compliant: Number(m[3]),
        missingWarning: Number(m[4]),
        missingRestore: Number(m[5]),
        missingScope: Number(m[6]),
      };
      for (const key of Object.keys(human)) {
        check(
          human[key] === parsed.summary[key],
          `L3 人读行与 JSON 一致 ${key}`,
          `人读 ${human[key]}，JSON ${parsed.summary[key]}（两处必须同源，否则运维看到的和 verify_all 看到的不是一个数）`,
        );
      }
    }

    const derivedFails = probes.filter((p) => p.expect.status === 'fail').length;
    check(
      derivedFails > 0 && mixed.status === 1,
      'L3 混编目录退出码 1',
      `探针表里应有失败项且检查器应退出 1；实际 expectations 失败数 ${derivedFails}、退出码 ${mixed.status}`,
    );
  }

  /* ---- 干净目录：不该红的探针集必须 exit 0 ---- */
  const clean = runChecker(cleanDir);
  const cleanReasons = checkerUnhealthy(clean);
  check(
    cleanReasons.length === 0,
    'L3 干净目录检查器自身健康',
    `${cleanReasons.join('；')}\n    stderr：${(clean.stderr || '(空)').trim().split('\n').slice(0, 6).join('\n            ')}`,
  );
  check(
    clean.status === 0,
    'L3 干净目录退出码 0（合规 + 只读不该红）',
    `实际退出码 ${clean.status}；stdout 末尾：${clean.stdout.trim().split('\n').slice(-3).join(' | ')}`,
  );

  /* ---- L4 确定性：同目录连跑两次逐项一致 ---- */
  const again = runChecker(mixedDir, ['--json']);
  if (again.status === mixed.status) {
    try {
      const p2 = JSON.parse(again.stdout);
      const proj = (j) =>
        j.scripts.map((s) => `${s.file}|${s.hasSideEffect}|${s.status}|${asSet(s.missing)}`).join('\n');
      check(
        proj(parsed) === proj(p2),
        'L4 确定性（同目录连跑两次结果一致）',
        '两次结果不同 —— 检查器里存在跨次状态（可复用正则 lastIndex 是最常见的一种）',
      );
    } catch {
      check(false, 'L4 确定性', '第二次跑的 --json 无法解析');
    }
  } else {
    check(false, 'L4 确定性', `两次退出码不同：${mixed.status} → ${again.status}`);
  }
} catch (e) {
  failures.push(`自检自身异常：${e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n    ') : String(e)}`);
} finally {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    /* 清理失败不影响结论：临时目录残留无害 */
  }
}

/* ==========================================================================
 * 输出
 * ======================================================================== */

if (failures.length === 0) {
  console.log(`[selftest] PASS ${passes.length} 条断言 / 5 层（L0 语法 · L1 健康 · L2 逐探针 · L3 汇总 · L4 稳定性）`);
  console.log('[selftest] 检查器行为与探针期望一致；探针正文见 tests/fixtures/sideeffect_selftest_probes.json');
  console.log(`[selftest] 被测文件：${path.relative(ROOT, CHECKER) || CHECKER}`);
} else {
  console.error(`[selftest] FAIL ${failures.length} 条不通过（通过 ${passes.length} 条）`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  console.error(`[selftest] 被测文件：${path.relative(ROOT, CHECKER) || CHECKER}`);
  console.error('[selftest] 先看有没有 L1 —— 若 L1 挂了，先修检查器，别去改探针。');
  exitCode = 1;
}

process.exit(exitCode);
