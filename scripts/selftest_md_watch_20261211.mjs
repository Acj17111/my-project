#!/usr/bin/env node
/**
 * `md:check`（scripts/md_watch_check.mjs）的**自检** —— `npm run md:check:selftest`
 *
 * ⚠️ 本脚本会写文件：在系统临时目录（os.tmpdir()）下建 `wb_selftest_md_watch_*`，
 *    把 tests/fixtures/md_watch_probes.json 里的 md 正文写成 .md 供 checkFile() 读。
 *    全程**不碰** docs/、不碰仓库内任何文件。结束时在 finally 里自删。
 *
 * ============================================================================
 * 一、为什么需要这个东西
 * ============================================================================
 * `md_watch_check.mjs` 检查的是**文档**，它自己坏了没人检查。而它坏掉的样子特别隐蔽：
 *
 *   · maskCode 的挖空逻辑写错 → 代码块里的 `<div>` 全部变成伪标签 → 全项目文档飘红，
 *     人第一反应是「文档写错了」，不会想到去查检查器；
 *   · 行号占位少了一个换行 → 报出的行号全部错位 → 人跳到第 4 行发现没问题，
 *     于是不信任整条检查；
 *   · TODO 判据被改回宽匹配 → 6 条全是误报 → 人直接关掉这个检查（本项目「假 PASS」教训）；
 *   · 反过来，判据被收紧过头 → 什么也不报 → 绿灯，但等于没有检查（最危险，无人发现）。
 *
 * 最后一种就是本自检存在的核心理由：**「全绿」既可能是文档干净，也可能是检查器死了**。
 * 只有「改坏检查器 → 自检立刻变红」才能把这两种情况分开。
 *
 * ============================================================================
 * 二、五层各判什么（每层单独报，失败点互不掩盖）
 * ============================================================================
 *   L0 语法：`node --check`。⚠️ 只挡语法错误，**不是健康证明** —— 未定义标识符
 *            （2026-12-10 两次事故的形态）它一律放行。留着只为在「连语法都没过」时
 *            给出比 exit 2 更直白的提示。
 *   L1 门禁：**在任何夹具之前**，先用子进程 `import()` 一次被测模块，要求：
 *            ① 能被解析并 import 成功；② 导出 `checkFile` 且是函数；
 *            ③ **import 时不得执行 main()**（7.3⑦ 的 `isMain` 守卫）——
 *               判据是子进程 stdout 里不出现 main() 的「检查 N 份 md」字样，且退出码 0。
 *            ④ 拿一个空 md 调 checkFile() 得 `[]`（不崩）。
 *            任一条不过 → 打印「检查器自身不可用」+ 现场原文，**exit 2，后面一个夹具都不跑**。
 *   L2 逐夹具：每个夹具的 code 集合、每个 code 的【首条】行号、level 三项逐项比对。
 *            不一致要指名是哪个夹具、哪一项、期望什么、实际什么。
 *   L3 汇总与同源：① 正例数 / 反例数与夹具表推导值一致；
 *            ② 每个夹具都被真的检查过（防止夹具被静默跳过）；
 *            ③ 同一份 md 连跑三次结果逐字节一致；
 *            ④ `--json` 输出结构 `{results, errs, warns}`，且 JSON 里的 errs/warns
 *               与 issue 实际计数同源；⑤ 有 ERROR 的文件退出码 1、只有 WARN 的退出码 0
 *               （WARN 不算错，这是脚本头承诺的契约）。
 *   L4 确定性：① 全套夹具连跑两轮逐项一致（可复用正则的 lastIndex 泄漏会让第二轮不同）；
 *            ② 内容逐字节相同的两份夹具（dup_probe_a / dup_probe_b）判定必须完全一致
 *               （跨文件状态泄漏同理）。
 *
 * ============================================================================
 * 三、为什么这个自检【不需要】沙箱，而另外三个检查器需要
 * ============================================================================
 * `md_watch_check.mjs` 已经 `export function checkFile(mdPath)`，并且末尾有
 *   `const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); if (isMain) main();`
 * 守卫 —— 也就是说它**可以被 import 后当纯函数单测**，root 不参与判定（链接检查用的是
 * `path.dirname(mdPath)`，我只要把夹具和目标文件铺在同一临时目录就成立）。
 * 所以直接 import 是最快、最真实的路径：零进程启动成本，27 个夹具跑完约 0.2s。
 * 另外三个检查器（check_v2_api / check_comment_api / check_same_defs）把 ROOT 写死在
 * 模块级常量里且没有可 import 的纯函数入口，只能复制到临时目录跑 —— 见
 * `tests/helpers/sandbox_checker.mjs` 第一节。
 *
 * ============================================================================
 * 四、踩过的坑（每一个都真实发生过一次）
 * ============================================================================
 *   1. **`import(绝对路径)` 在 Windows 上直接崩**：`ERR_UNSUPPORTED_ESM_URL_SCHEME`，
 *      "On Windows, absolute paths must be valid file:// URLs. Received protocol 'd:'"。
 *      必须 `import(pathToFileURL(p).href)`。写这一行之前我确实先崩了一次。
 *   2. **夹具正文必须放 .json**。它含 `<url>` `<file>` `<div>` 与假断链
 *      `[不存在](no_such_zzz_file.md)`；写成本文件的字符串字面量，就会被
 *      `npm run md:check:all` 扫到并把**自检脚本自己**报成一片红。
 *   3. **临时目录不能用 `/tmp/`**。Windows 下 Git Bash 的 `/tmp` 是虚拟映射，
 *      Node 是原生程序看不到那层映射。一律 `os.tmpdir()`。
 *   4. **夹具里的「标题行 TODO」探针不能顺手触发 HEADING**。第一版写成
 *      `# 标题` 紧接 `### 3.2 TODO…`，结果 checkFile 同时报了一个 HEADING（H1→H3 跳级），
 *      把「不报 TODO」的结论混成了「报了别的」。现在铺成 H1→H2→H3 逐级下探。
 *   5. **`<对应 cmd>` 是已记档缺口**：BARE-ANGLE 正则只匹配 `<[A-Za-z]`，
 *      `<` 后接汉字抓不到。本自检**锁住这个当前行为**（断言「不报」），
 *      并在夹具 note 里写明「判据修正另立任务」——锁住缺口不是为了认可它，
 *      而是为了让「有人悄悄改掉它」或「有人悄悄放大它」都能被看见。
 *
 * ============================================================================
 * 五、退出码三态（与 docs/检查器自检判据说明_六检查器_20261211.md 1.2 同口径）
 * ============================================================================
 *   0  全部断言通过
 *   1  判据 / 行为与期望不符（去看是判据变了，还是期望该改）
 *   2  **被测检查器自身不可用**（语法不过 / import 失败 / 无 checkFile / import 就执行了 main）
 *      —— 去修检查器或环境，**别改夹具**。自检脚本自身抛异常也归 2（失败项里写明「自检自身异常」）。
 *
 * 输出末行打印被测文件的 **md5 + 字节数**：2026-12-10 出过「四个人手里四个版本」的事故，
 * 有了指纹，一句「我跑的是 3f2a…」就能对上号。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { makeSandbox, checkerFingerprint } from '../tests/helpers/sandbox_checker.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'md_watch_probes.json');

/**
 * 被测检查器路径。
 *
 * 默认取仓库里的那一份。**允许用环境变量指向一份副本**，唯一用途是「反向验证」：
 * 把检查器复制到临时路径、在副本上改坏某一条判据、再指向副本跑自检，确认自检会红。
 * 为什么不改真文件：这个检查器可能正被别人同时修改，为了验证自检而临时改真文件，
 * 风险远大于收益（2026-12-10 出过两人同改、中间态把体检搞红的事故）。
 * 常规使用 / CI 不要设这个变量 —— 那样测的就不是仓库里那一份了。
 */
const CHECKER = process.env.MD_WATCH_CHECKER
  ? path.resolve(process.env.MD_WATCH_CHECKER)
  : path.join(ROOT, 'scripts', 'md_watch_check.mjs');

/** code → level 契约（7.2：TODO 只是提醒，其余都是错误）。夹具可用 expect.level 逐条覆盖。 */
const CODE_LEVEL = { TODO: 'WARN' };
const DEFAULT_LEVEL = 'ERROR';

/** 每个 issue 必须有的字段（7.3⑥ 输出结构契约） */
const ISSUE_FIELDS = ['line', 'col', 'code', 'level', 'msg', 'fix'];

/* ==========================================================================
 * 断言收集
 * ======================================================================== */

const failures = [];
const passes = [];
/** 检查器自身崩掉的迹象（区别于「判据不符」） */
const crashes = [];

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

/** 排序去重的 code 列表，用于比较「报出的 code 集合」 */
const codeSet = (issues) => [...new Set(issues.map((i) => i.code))].sort();

/** 每个 code 的首条行号 */
function firstLines(issues) {
  const out = {};
  for (const it of issues) if (!(it.code in out)) out[it.code] = it.line;
  return out;
}

/** 稳定签名：用于「同输入两次结果是否一致」的比较 */
const signature = (issues) => issues
  .map((i) => `${i.line}:${i.col}:${i.code}:${i.level}:${i.msg}`)
  .join('\n');

/** 把 md 正文写进沙箱的某个子目录，返回绝对路径与目录 */
function writeProbe(box, probe) {
  const dir = path.join(box.root, probe.id);
  // 夹具可附带额外文件（如 link 探针需要的 sub/target.md）
  for (const [rel, body] of Object.entries(probe.files || {})) {
    box.write(path.join(probe.id, rel), body);
  }
  box.write(path.join(probe.id, 'probe.md'), probe.md);
  return { dir, mdPath: path.join(dir, 'probe.md') };
}

/**
 * 跑一次检查器 CLI（用于 --json 结构与退出码契约的断言）。
 * @param {string[]} args
 * @returns {{status:number, stdout:string, stderr:string}}
 */
function runCli(args) {
  const r = spawnSync(process.execPath, [CHECKER, ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000,
  });
  return {
    status: typeof r.status === 'number' ? r.status : -1,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
  };
}

/* ==========================================================================
 * 主流程
 * ======================================================================== */

let exitCode = 0;
let probeCount = 0;
let box = null;

try {
  /* ------------------------------------------------------------------ L0 */
  const syntax = spawnSync(process.execPath, ['--check', CHECKER], { encoding: 'utf8', cwd: ROOT });
  const syntaxBroken = syntax.status !== 0;
  check(
    !syntaxBroken,
    'L0 检查器语法可解析（node --check）',
    `node --check 退出码 ${syntax.status}：${(syntax.stderr || '').trim().split('\n')[0] || '(无输出)'}\n`
      + '    ※ 这一项只能挡语法错误。未定义标识符（项目两次检查器事故的形态）它一律放行，看 L1。',
  );

  /* ==========================================================================
   * L1 门禁：import 一次被测模块，验「能不能当纯函数用」
   *
   * 用【子进程】而不是在当前进程里 import：万一 isMain 守卫被删掉，import 就会执行 main()，
   * 而在当前进程里执行会直接 process.exit，把自检自己的结论冲掉（连 FAIL 都打不出来）。
   * 子进程隔离后，那种情况只会表现为「子进程输出里出现了 main 的字样」—— 一条可读的红灯。
   * ======================================================================== */
  const importUrl = pathToFileURL(CHECKER).href;
  const gateCode = [
    `import(${JSON.stringify(importUrl)}).then((m) => {`,
    "  if (typeof m.checkFile !== 'function') { console.error('NO_CHECKFILE'); process.exit(3); }",
    "  console.log('IMPORT_OK');",
    '}, (e) => { console.error(\'IMPORT_FAIL \' + (e && e.message)); process.exit(4); });',
  ].join('\n');
  const gate = spawnSync(process.execPath, ['--input-type=module', '-e', gateCode], {
    cwd: ROOT, encoding: 'utf8', timeout: 120000,
  });
  const gateOut = `${gate.stdout || ''}${gate.stderr || ''}`;
  // main() 的输出特征：`检查 N 份 md` / `本次没有改动的 docs/*.md` / `✓ 全部通过`
  const mainRan = /检查 \d+ 份 md|本次没有改动的 docs|全部通过（/.test(gateOut);
  const gateProblems = [];
  if (gate.status !== 0) gateProblems.push(`import 子进程退出码 ${gate.status}（应为 0）`);
  if (!(gate.stdout || '').includes('IMPORT_OK')) gateProblems.push('没有打印 IMPORT_OK（import 或 checkFile 导出有问题）');
  if (mainRan) gateProblems.push('import 时执行了 main()（isMain 守卫失效，7.3⑦）');

  if (gateProblems.length > 0) {
    exitCode = 2;
    console.error('[selftest] 检查器自身不可用 —— 后面一个夹具都没跑（跑了也没意义）');
    for (const p of gateProblems) console.error(`  ✗ ${p}`);
    console.error('  ※ 门禁：子进程 import 被测模块，要求导出 checkFile 且 import 时不执行 main()');
    console.error(`  ※ 被测文件：${CHECKER}`);
    console.error('  ---- import 子进程输出原文 ----');
    for (const line of (gateOut.trim() || '(空)').split('\n').slice(0, 12)) console.error(`  ${line}`);
  } else {
    check(true, 'L1 门禁：import 成功且导出 checkFile');
    check(!mainRan, 'L1 门禁：import 时不执行 main()（isMain 守卫有效，7.3⑦）');

    /* ---- 在本进程内 import（门禁已过，安全）---- */
    const mod = await import(importUrl);
    check(typeof mod.checkFile === 'function', 'L1 checkFile 是函数');

    box = makeSandbox('md_watch');

    /* ==================================================================
     * L1-b 顺带验公共沙箱模块本身
     *
     * 本文件只用到 makeSandbox 的「建目录 / 写文件」和 checkerFingerprint，
     * 但 tests/helpers/sandbox_checker.mjs 的 exec / copyFrom / 越界防护 / cleanup 幂等
     * 是另外三个自检的地基。地基没验过，那三个自检一旦报「检查器不可用」，
     * 就分不清是被测脚本坏了还是沙箱坏了 —— 所以在这里顺手锁一遍（成本约 100ms）。
     * ================================================================== */
    const probeBox = makeSandbox('sandbox_helper_probe');
    try {
      check(fs.existsSync(probeBox.root), 'L1_b makeSandbox 建出真实目录');
      probeBox.write('deep/nested/a.txt', 'hello');
      check(probeBox.read('deep/nested/a.txt') === 'hello', 'L1_b write 自动 mkdir -p 且可 read 回来');
      probeBox.copyFrom(CHECKER, 'copied/checker.mjs');
      check(fs.existsSync(path.join(probeBox.root, 'copied', 'checker.mjs')), 'L1_b copyFrom 把文件复制进沙箱');
      probeBox.write('ok.mjs', "console.log('SANDBOX_OK');\n");
      const okRun = probeBox.exec('ok.mjs', []);
      check(okRun.status === 0 && okRun.stdout.includes('SANDBOX_OK'),
        'L1_b exec 能跑脚本并回收 stdout',
        `status=${okRun.status} stdout=${JSON.stringify(okRun.stdout)} stderr=${JSON.stringify(okRun.stderr)}`);
      probeBox.write('bad.mjs', 'process.exit(3);\n');
      const badRun = probeBox.exec('bad.mjs', []);
      check(badRun.status === 3, 'L1_b exec 如实回传退出码（不吞成 0）', `实际 ${badRun.status}`);
      let escaped = null;
      try { probeBox.write('../escape.txt', 'x'); } catch (e) { escaped = e; }
      check(escaped !== null, 'L1_b 越界路径被拒绝（不把夹具写到沙箱外）',
        '`../escape.txt` 竟然写成功了');
    } finally {
      probeBox.cleanup();
      probeBox.cleanup();   // 幂等：第二次不得抛
      check(!fs.existsSync(probeBox.root), 'L1_b cleanup 幂等且真的删掉目录');
    }

    /* ---- L1④ 空 md 不崩、返回空数组 ---- */
    box.write('empty/empty.md', '');
    let emptyIssues = null;
    try {
      emptyIssues = mod.checkFile(path.join(box.root, 'empty', 'empty.md'));
    } catch (e) {
      crashes.push(`checkFile(空 md) 抛出：${e && e.message}`);
    }
    check(
      Array.isArray(emptyIssues) && emptyIssues.length === 0,
      'L1 空 md 返回空数组（不崩）',
      `实际 ${Array.isArray(emptyIssues) ? `${emptyIssues.length} 个 issue` : typeof emptyIssues}`,
    );

    /* ---- 读夹具表 ---- */
    const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    const probes = fixture.probes || [];
    probeCount = probes.length;
    check(probes.length >= 20, 'L2 夹具表规模', `只有 ${probes.length} 个夹具，至少 20 个才覆盖得住七类检查`);

    /* ---- 第一轮：全套跑一遍，收集实际结果 ---- */
    /** @type {Map<string, {issues: any[], mdPath: string, dir: string}>} */
    const round1 = new Map();
    for (const p of probes) {
      const { dir, mdPath } = writeProbe(box, p);
      try {
        round1.set(p.id, { issues: mod.checkFile(mdPath), mdPath, dir });
      } catch (e) {
        crashes.push(`checkFile(${p.id}) 抛出：${e && e.message}`);
        round1.set(p.id, { issues: [], mdPath, dir });
      }
    }

    /* ==================================================================
     * L2 逐夹具
     * ================================================================== */
    let structOk = true;
    let structDetail = '';
    for (const p of probes) {
      const got = round1.get(p.id);
      const issues = got ? got.issues : [];
      const exp = p.expect || {};
      const expCodes = [...(exp.codes || [])].sort();
      const gotCodes = codeSet(issues);
      check(
        JSON.stringify(gotCodes) === JSON.stringify(expCodes),
        `L2 ${p.id} code 集合`,
        `期望 [${expCodes.join(', ')}]，实际 [${gotCodes.join(', ')}]`
          + (issues.length ? `\n    实际明细：${JSON.stringify(issues.slice(0, 4))}` : ''),
      );

      // 行号（首条）：锁住 maskCode 的行号对齐（7.3①）
      const gotLines = firstLines(issues);
      for (const [code, line] of Object.entries(exp.lines || {})) {
        check(
          gotLines[code] === line,
          `L2 ${p.id} ${code} 首条行号`,
          `期望第 ${line} 行，实际 ${gotLines[code] === undefined ? '(没报这个 code)' : `第 ${gotLines[code]} 行`}`
            + '\n    ※ 行号错位通常是 maskCode 的等量换行占位被改坏了（7.3①）。',
        );
      }

      // level：每个 code 的每条 issue 都要符合契约
      for (const code of gotCodes) {
        const want = (exp.level && exp.level[code]) || CODE_LEVEL[code] || DEFAULT_LEVEL;
        const bad = issues.filter((i) => i.code === code && i.level !== want);
        check(
          bad.length === 0,
          `L2 ${p.id} ${code} level=${want}`,
          `${bad.length} 条 level 不符（例：${bad[0] ? bad[0].level : ''}）`,
        );
      }

      // 输出结构契约（7.3⑥）：每个 issue 六个字段齐全
      for (const it of issues) {
        for (const f of ISSUE_FIELDS) {
          if (!(f in it)) { structOk = false; structDetail = `${p.id} 的 issue 缺字段 ${f}：${JSON.stringify(it)}`; }
        }
        if (typeof it.line !== 'number' || typeof it.col !== 'number') {
          structOk = false; structDetail = `${p.id} 的 line/col 不是数字：${JSON.stringify(it)}`;
        }
      }
    }
    check(structOk, 'L2 每个 issue 都含 line/col/code/level/msg/fix（7.3⑥）', structDetail);

    /* ==================================================================
     * L3 汇总 / 同源
     * ================================================================== */
    const positive = probes.filter((p) => (p.expect || {}).codes && p.expect.codes.length > 0);
    const negative = probes.filter((p) => !((p.expect || {}).codes || []).length);
    check(
      positive.length + negative.length === probes.length,
      'L3 夹具表：正例数 + 反例数 = 夹具总数',
      `${positive.length} + ${negative.length} ≠ ${probes.length}`,
    );
    check(positive.length >= 10, 'L3 正例（应报）夹具数', `只有 ${positive.length} 个，至少要 10 个`);
    check(negative.length >= 10, 'L3 反例（不该报）夹具数', `只有 ${negative.length} 个，至少要 10 个`);
    // 每个夹具都必须真的被检查过。反例尤其要拦：夹具若因路径写错被读成空文件，
    // 反例会「恰好」通过，看起来最绿的那一格其实是空转。
    const unseen = probes.filter((p) => !round1.has(p.id));
    check(unseen.length === 0, 'L3 每个夹具都真的被检查过', `未执行：${unseen.map((p) => p.id).join(', ')}`);

    // 同一份 md 连跑三次结果一致
    const repeatBad = [];
    for (const p of probes) {
      const got = round1.get(p.id);
      if (!got) continue;
      const first = signature(got.issues);
      for (let k = 0; k < 2; k += 1) {
        if (signature(mod.checkFile(got.mdPath)) !== first) repeatBad.push(p.id);
      }
    }
    check(
      repeatBad.length === 0,
      'L3 同一 md 连跑三次结果一致',
      `不一致的夹具：${[...new Set(repeatBad)].join(', ')}（检查器里有跨次状态）`,
    );

    /* ---- --json 结构与「JSON 与人读同源」（7.3⑥）---- */
    const jsonProbe = positive[0];
    const jsonRun = jsonProbe ? runCli([round1.get(jsonProbe.id).mdPath, '--json']) : null;
    let parsedJson = null;
    if (jsonRun) {
      try {
        parsedJson = JSON.parse(jsonRun.stdout);
      } catch {
        parsedJson = null;
      }
    }
    check(
      parsedJson !== null && Array.isArray(parsedJson.results) && 'errs' in parsedJson && 'warns' in parsedJson,
      'L3 --json 输出结构 {results, errs, warns}',
      jsonRun ? `stdout 前 200 字：${(jsonRun.stdout || '(空)').slice(0, 200)}` : '没有正例夹具可用于跑 --json',
    );
    if (parsedJson && Array.isArray(parsedJson.results)) {
      const all = parsedJson.results.flatMap((r) => r.issues || []);
      const errs = all.filter((i) => i.level === 'ERROR').length;
      const warns = all.filter((i) => i.level === 'WARN').length;
      check(
        parsedJson.errs === errs && parsedJson.warns === warns,
        'L3 JSON errs/warns 与 issue 计数同源',
        `JSON 说 errs=${parsedJson.errs} warns=${parsedJson.warns}，issue 实际 errs=${errs} warns=${warns}`,
      );
      const fieldBad = all.filter((i) => ISSUE_FIELDS.some((f) => !(f in i)));
      check(fieldBad.length === 0, 'L3 JSON 里 issue 六字段齐全（7.3⑥）', `缺字段：${JSON.stringify(fieldBad[0])}`);
    }

    /* ---- 退出码契约：有 ERROR → 1；只有 WARN → 0 ---- */
    const errProbe = probes.find((p) => (p.expect.codes || []).some((c) => (CODE_LEVEL[c] || DEFAULT_LEVEL) === 'ERROR'));
    if (errProbe) {
      const r = runCli([round1.get(errProbe.id).mdPath]);
      check(
        r.status === 1,
        'L3 有 ERROR 的文件退出码 1',
        `夹具 ${errProbe.id} 实得退出码 ${r.status}；stdout 末尾：${r.stdout.trim().split('\n').slice(-2).join(' | ')}`,
      );
    }
    const warnProbe = probes.find((p) => (p.expect.codes || []).length > 0
      && p.expect.codes.every((c) => (CODE_LEVEL[c] || DEFAULT_LEVEL) === 'WARN'));
    if (warnProbe) {
      const r = runCli([round1.get(warnProbe.id).mdPath]);
      check(
        r.status === 0,
        'L3 只有 WARN 的文件退出码 0（WARN 不算错）',
        `夹具 ${warnProbe.id} 实得退出码 ${r.status}（WARN 不该阻断）`,
      );
    }

    /* ==================================================================
     * L4 确定性
     * ================================================================== */
    // ① 全套夹具连跑两轮，逐项一致
    const drift = [];
    for (const p of probes) {
      const got = round1.get(p.id);
      if (!got) continue;
      if (signature(mod.checkFile(got.mdPath)) !== signature(got.issues)) drift.push(p.id);
    }
    check(
      drift.length === 0,
      'L4 全套夹具连跑两轮结果一致',
      `不一致：${drift.join(', ')}\n    ※ 说明检查器在两次调用之间留了状态（可复用正则 lastIndex 是最常见的一种）。`,
    );

    // ② 内容逐字节相同的两份夹具，判定必须完全一致
    const a = round1.get('dup_probe_a');
    const b = round1.get('dup_probe_b');
    if (a && b) {
      const sa = `${codeSet(a.issues).join(',')}|${JSON.stringify(firstLines(a.issues))}|${a.issues.length}`;
      const sb = `${codeSet(b.issues).join(',')}|${JSON.stringify(firstLines(b.issues))}|${b.issues.length}`;
      check(
        sa === sb,
        'L4 跨文件独立性（同内容两夹具判定一致）',
        `dup_probe_a = ${sa}；dup_probe_b = ${sb}\n`
          + '    ※ 不一致说明检查器在文件之间留了状态（典型是可复用正则的 lastIndex 没重置）。',
      );
    } else {
      check(false, 'L4 跨文件独立性', '缺少 dup_probe_a / dup_probe_b 这一对同内容样本');
    }
  }

  // 检查器自身崩过（某个夹具让 checkFile 抛异常）→ 归 2：那是检查器坏了，不是判据不符
  if (crashes.length > 0) {
    exitCode = 2;
    console.error(`[selftest] 检查器自身不可用 —— checkFile() 抛了 ${crashes.length} 次异常`);
    for (const c of crashes.slice(0, 6)) console.error(`  ✗ ${c}`);
  }
} catch (e) {
  exitCode = 2;
  crashes.push(`自检自身异常：${e && e.stack ? e.stack.split('\n').slice(0, 5).join('\n    ') : String(e)}`);
} finally {
  if (box) box.cleanup();   // 幂等且容错，删不掉不影响结论
}

/* ==========================================================================
 * 输出（格式契约见判据说明 1.4：三行固定字段）
 * ======================================================================== */

let fp;
try {
  fp = checkerFingerprint(CHECKER);
} catch (e) {
  fp = { md5: '(读不到)', size: -1 };
}
const shownPath = path.relative(ROOT, CHECKER) || CHECKER;

if (exitCode === 2) {
  // 门禁已打印细节，这里只补一句「没有结论」，绝不写 PASS/FAIL 让人误解
  for (const c of crashes) console.error(`  ✗ ${c}`);
  console.error('[selftest] 结论：没有结论（检查器自身不可用，未执行任何判据比对）');
  console.error(`[selftest] 检查器 md5: ${fp.md5}  文件大小: ${fp.size} 字节`);
  console.error(`[selftest] 被测文件：${shownPath}`);
} else if (failures.length === 0) {
  console.log(
    `[selftest] PASS ${probeCount} 个夹具 / ${passes.length} 条断言 / 5 层`
      + '（L0 语法 · L1 门禁 · L2 逐夹具 · L3 汇总同源 · L4 确定性）',
  );
  console.log(`[selftest] 检查器 md5: ${fp.md5}  文件大小: ${fp.size} 字节`);
  console.log(`[selftest] 被测文件：${shownPath}`);
  console.log('[selftest] 已知缺口：BARE-ANGLE 只匹配 <[A-Za-z]，`<对应 cmd>` 这类汉字尖括号探测不到'
    + '（夹具 bare_angle_cjk_gap 锁住当前行为；判据修正另立任务）');
} else {
  console.error(`[selftest] FAIL ${failures.length} 条不通过（通过 ${passes.length} 条 / ${probeCount} 个夹具）`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  console.error(`[selftest] 检查器 md5: ${fp.md5}  文件大小: ${fp.size} 字节`);
  console.error(`[selftest] 被测文件：${shownPath}`);
  console.error('[selftest] 先看有没有 L1 —— 若 L1 挂了，先修检查器，别去改夹具。');
  exitCode = 1;
}

process.exit(exitCode);
