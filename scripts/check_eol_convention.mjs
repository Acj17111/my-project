#!/usr/bin/env node
/**
 * 行尾约定校验器（只读）
 *
 * 为什么需要：
 *   2026-12-12 仓库把文本文件行尾约定由 eol=lf 改为 eol=crlf，
 *   并把 461 个文件在工作区物理改写为 CRLF。但 `eol` 属性只影响
 *   **检出后落盘格式**，不改变仓库 blob —— 这意味着：
 *   - 提交时 git 会把 CRLF 归一化成 LF 存入索引，永远不会报错；
 *   - 谁的工作区被编辑器/Python 文本模式改成别的行尾，也不会有任何提示；
 *   - 新加文件若编辑器默认 LF，同样悄悄违反约定。
 *   本脚本把「工作区行尾是否符合 .gitattributes 声明」变成一条可执行判据，
 *   供人工与流水线调用，防止约定随时间腐化。
 *
 * 判据（两条，缺一不可）：
 *   ① 每个已跟踪文本文件，`git ls-files --eol` 的 w/ 列必须等于其 eol 属性
 *      声明值（eol=crlf → w/crlf，eol=lf → w/lf）。
 *   ② 不存在 `w/mixed`（同一文件内 CRLF 与 LF 混用）的文本文件 ——
 *      这种状态几乎一定是某次编辑只改了部分行，最难排查。
 *
 * 为什么用 git ls-files --eol 而不是自己扫文件：
 *   它直接给出 git 眼中的「索引行尾」与「工作区行尾」，并且已经按
 *   .gitattributes 解析过属性，避免我们重复实现一套属性匹配逻辑
 *   （那套逻辑有「后者覆盖前者」「binary 等于 -text -diff」等坑）。
 *
 * 运行：
 *   node scripts/check_eol_convention.mjs            # 检查全部已跟踪文件
 *   node scripts/check_eol_convention.mjs --json     # 机器可读输出
 *   node scripts/check_eol_convention.mjs --list     # 只列违规文件路径
 *   node scripts/check_eol_convention.mjs --strict   # 把「属性未声明」也算违规
 *
 * 退出码（三档，与仓内其它检查器一致）：
 *   0  全部符合约定
 *   1  存在违规（行尾与属性不符 / mixed / --strict 下的未声明属性）
 *   2  脚本执行异常（不在 git 仓库、git 不可用）
 *
 * 不做的事（刻意的边界）：
 *   - 不检查未跟踪文件：它们不受 .gitattributes 约束，也不该阻塞流水线。
 *   - 不自动修复：修复属于 `git add --renormalize` 或显式转换的范畴，
 *     一个「检查器」静默改文件会破坏它作为判据的可信度。
 *   - 不检查 binary 类文件：git 对它们不做行尾转换，w/-text 是正确的。
 */

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const EXIT_OK = 0;
const EXIT_VIOLATION = 1;
const EXIT_UNEXPECTED = 2;

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const argv = process.argv.slice(2);
const AS_JSON = argv.includes('--json');
const LIST_ONLY = argv.includes('--list');
const STRICT = argv.includes('--strict');

function git(args, opts = {}) {
  return execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    ...opts,
  });
}

function main() {
  // 前置：确认在 git 仓库内
  try {
    git(['rev-parse', '--is-inside-work-tree']);
  } catch {
    console.error('✗ 当前目录不是 git 仓库，无法校验行尾约定');
    process.exit(EXIT_UNEXPECTED);
  }

  // -c core.quotepath=false：否则中文路径被转义成 \346\215... 无法还原
  let raw;
  try {
    raw = git(['-c', 'core.quotepath=false', 'ls-files', '--eol']);
  } catch (e) {
    console.error('✗ 执行 git ls-files --eol 失败：', e.message);
    process.exit(EXIT_UNEXPECTED);
  }

  const rows = raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const parts = line.split('\t');
      if (parts.length < 2) return null;
      // 格式：`i/lf    w/crlf  attr/text eol=crlf` <TAB> <path>
      // 前两列带 i/ 与 w/ 前缀，必须剥掉再比较 —— 否则会拿 "w/crlf" 去比 "crlf"，
      // 全部文件误报违规（第一版就踩了这个坑）。
      const cols = parts[0].trim().split(/\s+/);
      const idxEol = (cols[0] || '').replace(/^i\//, '');
      const workEol = (cols[1] || '').replace(/^w\//, '');
      const rel = parts[1].trim().replace(/^"(.*)"$/, '$1');
      return { rel, idxEol, workEol };
    })
    .filter(Boolean);

  // 逐个文件取 eol 属性（批量调用 check-attr，避免 N 次进程开销）
  const attrMap = new Map();
  try {
    const out = git(['-c', 'core.quotepath=false', 'check-attr', '--stdin', 'eol'], {
      input: rows.map((r) => r.rel).join('\n') + '\n',
    });
    for (const line of out.split('\n').filter(Boolean)) {
      // 格式：<path>: eol: <value>
      const m = line.match(/^(.*): eol: (.*)$/);
      if (m) attrMap.set(m[1].trim().replace(/^"(.*)"$/, '$1'), m[2].trim());
    }
  } catch (e) {
    console.error('✗ 执行 git check-attr 失败：', e.message);
    process.exit(EXIT_UNEXPECTED);
  }

  const violations = [];
  const undeclared = [];   // 文本文件但没有 eol 属性声明
  const mixed = [];
  let checked = 0;
  let binaryCount = 0;
  let crlfCount = 0;
  let lfCount = 0;

  for (const r of rows) {
    // binary 类文件：git 标 w/-text，不做行尾转换，跳过
    if (r.workEol === '-text' || r.idxEol === '-text') { binaryCount++; continue; }

    const eol = attrMap.get(r.rel) || 'unspecified';

    // ② mixed 检查（独立于属性，任何文本文件都不该 mixed）
    if (r.workEol === 'mixed') {
      mixed.push({ rel: r.rel, eol, workEol: r.workEol });
      violations.push({ rel: r.rel, kind: 'MIXED', detail: '工作区 CRLF 与 LF 混用', eol, workEol: r.workEol });
      continue;
    }

    // 没有 eol 声明的文本文件：由 .gitattributes 的 text 规则兜底，
    // git 会依据 core.autocrlf 决定，不同机器行为不一 —— 这是隐患
    if (eol === 'unspecified') {
      undeclared.push({ rel: r.rel, workEol: r.workEol });
      if (STRICT) {
        violations.push({ rel: r.rel, kind: 'NO_EOL_ATTR', detail: '文本文件未声明 eol', eol, workEol: r.workEol });
      }
      checked++;
      if (r.workEol === 'crlf') crlfCount++; else if (r.workEol === 'lf') lfCount++;
      continue;
    }

    checked++;
    if (r.workEol === 'crlf') crlfCount++; else if (r.workEol === 'lf') lfCount++;

    // ① 期望值
    const expected = eol === 'crlf' ? 'crlf' : 'lf';
    if (r.workEol !== expected) {
      violations.push({
        rel: r.rel,
        kind: 'EOL_MISMATCH',
        detail: `期望 w/${expected}（属性 eol=${eol}），实际 w/${r.workEol}`,
        eol,
        workEol: r.workEol,
      });
    }
  }

  // ── 输出 ────────────────────────────────────────────────
  if (AS_JSON) {
    console.log(JSON.stringify({
      ok: violations.length === 0,
      strict: STRICT,
      checked, binaryCount, crlfCount, lfCount,
      violations, undeclaredCount: undeclared.length,
      undeclaredSample: undeclared.slice(0, 20),
    }, null, 2));
    process.exit(violations.length ? EXIT_VIOLATION : EXIT_OK);
  }

  if (LIST_ONLY) {
    for (const v of violations) console.log(v.rel);
    process.exit(violations.length ? EXIT_VIOLATION : EXIT_OK);
  }

  console.log('行尾约定校验');
  console.log('─'.repeat(64));
  console.log(`检查已跟踪文件      ${rows.length} 个`);
  console.log(`  ├ 文本（参与校验）  ${checked} 个   其中 w/crlf ${crlfCount}，w/lf ${lfCount}`);
  console.log(`  └ 二进制（跳过）    ${binaryCount} 个`);
  console.log('');

  if (violations.length === 0) {
    if (undeclared.length) {
      console.log(`⚠ 有 ${undeclared.length} 个文本文件未声明 eol 属性（当前不阻断，--strict 会报）`);
      for (const u of undeclared.slice(0, 5)) console.log(`    ${u.rel}  (w/${u.workEol})`);
      if (undeclared.length > 5) console.log(`    ... 其余 ${undeclared.length - 5} 个`);
      console.log('');
    }
    console.log('✓ 全部符合 .gitattributes 声明');
    process.exit(EXIT_OK);
  }

  console.log(`✗ 发现 ${violations.length} 处违规：`);
  const byKind = new Map();
  for (const v of violations) {
    if (!byKind.has(v.kind)) byKind.set(v.kind, []);
    byKind.get(v.kind).push(v);
  }
  for (const [kind, list] of byKind) {
    console.log(`\n  [${kind}] ${list.length} 个`);
    for (const v of list.slice(0, 30)) {
      console.log(`    ${v.rel}`);
      console.log(`      ${v.detail}`);
    }
    if (list.length > 30) console.log(`    ... 其余 ${list.length - 30} 个`);
  }
  console.log('');
  console.log('修复建议：');
  console.log('  EOL_MISMATCH / MIXED  → git add --renormalize <文件>，再重新检出');
  console.log('                          （若仍不符，检查 .gitattributes 属性是否被后置规则覆盖）');
  console.log('  NO_EOL_ATTR           → 在 .gitattributes 补一条 `<pattern> text eol=crlf`');
  process.exit(EXIT_VIOLATION);
}

try {
  main();
} catch (e) {
  console.error('✗ 未预期异常：', e && e.stack ? e.stack : e);
  process.exit(EXIT_UNEXPECTED);
}
