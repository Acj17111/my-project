#!/usr/bin/env node
/**
 * scripts/check_ref_ignore_20261216.mjs · .ref 目录忽略原因检查器（只读）
 *
 * ============================================================================
 * 一、为什么需要这个脚本
 * ============================================================================
 * 仓库根目录的 `.*.ref/` 目录（如 `.108行逐格核对表.ref/`）是交付物的参考构建目录，
 * 2026-12-16 加了 `*.ref/` 忽略规则后移出了版本库。但「被忽略」这件事此前只能靠
 * `git check-ignore` 手动查 —— 问题在于：
 *   · 目录被忽略时 `git status` 完全看不到它，**误删 / 误判的风险很高**；
 *   · 一旦有人改了 `.gitignore`（删掉 `*.ref/`、或加了否定规则 `!`），
 *     这些目录会悄悄回到「未跟踪待提交」状态，没有任何提示。
 * 本脚本把「这些 .ref 目录是否被忽略、被哪条规则忽略、规则在哪一行」变成
 * 一条可执行判据，并给出**原样规则文本**，便于排查与防误删。
 *
 * ============================================================================
 * 二、检查什么（两层）
 * ============================================================================
 *   L1 收集对象：扫描仓库根目录下所有以 `.ref` 结尾的目录（`ls -d .*.ref` 语义），
 *      并连同其下的文件一起作为检查对象。若目录不存在，报告「未发现 .ref 目录」。
 *   L2 解析忽略原因：对每个对象调用 `git check-ignore -v --no-index`。
 *      - 命中 → 解析出 `<文件>:<行号>:<模式>` 三元组，并读取该文件该行的**原文**
 *        （含注释），确认是「哪条规则、在哪一行、原文长什么样」。
 *      - 未命中 → 判 FAIL（目录未忽略 = 会出现在 `git status`，可能被误提交/误删）。
 *
 *   「被忽略」= `git check-ignore` 返回 0（命中某条规则）。
 *   退出码：0 全部被忽略 / 1 存在未被忽略的 .ref 目录 / 2 脚本执行异常。
 *
 * ============================================================================
 * 三、用法
 * ============================================================================
 *   node scripts/check_ref_ignore_20261216.mjs                # 检查根目录 .ref 目录
 *   node scripts/check_ref_ignore_20261216.mjs --json         # 机器可读
 *   node scripts/check_ref_ignore_20261216.mjs <路径> ...     # 指定路径（文件或目录）
 *
 * 仅读取：不修改任何文件、不写云端、不执行任何写操作。
 * 依赖：git 命令（`check-ignore` 需要）。
 */

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const EXIT_OK = 0;
const EXIT_VIOLATION = 1;
const EXIT_UNEXPECTED = 2;

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const argv = process.argv.slice(2);
const AS_JSON = argv.includes('--json');
const EXTRA_PATHS = argv.filter((a) => !a.startsWith('--'));

function git(args, opts = {}) {
  return execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...opts,
  });
}

/** 列出仓库根目录下所有 *.ref 目录（含其下的文件） */
function listRefTargets() {
  const targets = [];
  for (const name of fs.readdirSync(ROOT)) {
    if (!name.endsWith('.ref')) continue;
    const full = path.join(ROOT, name);
    if (!fs.statSync(full).isDirectory()) continue;
    // 目录本身（用于判定目录被忽略）+ 目录下的文件（用于逐文件展示）
    targets.push({ path: name + '/', kind: 'dir' });
    for (const rel of walk(full)) targets.push({ path: rel, kind: 'file' });
  }
  return targets;
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(path.relative(ROOT, p).split(path.sep).join('/'));
  }
  return out;
}

/**
 * 解析 git check-ignore 的一行输出：`<文件>:<行号>:<模式>\t<路径>`
 * 注意：模式里可能含冒号（如 `!` 否定、或 Windows 盘符），所以按「前两段 + 剩余」切。
 */
function parseIgnoreLine(line) {
  const tab = line.indexOf('\t');
  if (tab < 0) return null;
  const head = line.slice(0, tab);
  const target = line.slice(tab + 1).trim();
  const first = head.indexOf(':');
  const second = head.indexOf(':', first + 1);
  if (first < 0 || second < 0) return null;
  const file = head.slice(0, first);
  const lineNo = Number(head.slice(first + 1, second));
  const pattern = head.slice(second + 1);
  return { file, lineNo, pattern, target: target.replace(/^"(.*)"$/, '$1') };
}

/** 读取规则所在文件的第 lineNo 行原文（含前导注释上下文可另传） */
function readRuleLine(file, lineNo) {
  try {
    const abs = path.isAbsolute(file) ? file : path.join(ROOT, file);
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
    return lines[lineNo - 1] ?? null;
  } catch {
    return null;
  }
}

function main() {
  // 前置：确认在 git 仓库内
  try {
    git(['rev-parse', '--is-inside-work-tree']);
  } catch {
    console.error('✗ 当前目录不是 git 仓库，无法检查忽略原因');
    process.exit(EXIT_UNEXPECTED);
  }

  // L1 收集对象
  let targets;
  if (EXTRA_PATHS.length) {
    targets = EXTRA_PATHS.map((p) => ({ path: p, kind: 'given' }));
  } else {
    targets = listRefTargets();
  }

  if (targets.length === 0) {
    console.log('未发现根目录下 .ref 目录（无需检查）。');
    if (AS_JSON) console.log(JSON.stringify({ ok: true, targets: [] }, null, 2));
    process.exit(EXIT_OK);
  }

  // 只对「目录」+「文件」逐个调用 check-ignore；目录能命中就说明整目录被忽略
  const results = [];
  for (const t of targets) {
    let out = '';
    try {
      out = git(['-c', 'core.quotepath=false', 'check-ignore', '-v', '--no-index', t.path]);
    } catch {
      // 未命中：check-ignore 以 1 退出，out 为空
      out = '';
    }
    if (!out.trim()) {
      results.push({ path: t.path, kind: t.kind, ignored: false, reason: null });
      continue;
    }
    const parsed = parseIgnoreLine(out.trim().split('\n')[0]);
    if (!parsed) {
      results.push({ path: t.path, kind: t.kind, ignored: false, reason: null });
      continue;
    }
    results.push({
      path: t.path,
      kind: t.kind,
      ignored: true,
      reason: {
        source: parsed.file,
        line: parsed.lineNo,
        pattern: parsed.pattern,
        ruleText: readRuleLine(parsed.file, parsed.lineNo),
      },
    });
  }

  const ignored = results.filter((r) => r.ignored);
  const notIgnored = results.filter((r) => !r.ignored);

  // ── 输出 ────────────────────────────────────────────────
  if (AS_JSON) {
    console.log(JSON.stringify({ ok: notIgnored.length === 0, results }, null, 2));
    process.exit(notIgnored.length ? EXIT_VIOLATION : EXIT_OK);
  }

  console.log('`.ref` 目录忽略原因检查');
  console.log('─'.repeat(72));
  console.log(`检查对象：${results.length} 个（目录 + 文件）`);
  console.log(`  已忽略：${ignored.length}    未忽略：${notIgnored.length}`);
  console.log('');

  // 按「来源:行号:规则」分组，便于一眼看出是哪条规则起作用
  const byRule = new Map();
  for (const r of ignored) {
    const key = `${r.reason.source}:${r.reason.line}:${r.reason.pattern}`;
    if (!byRule.has(key)) byRule.set(key, []);
    byRule.get(key).push(r);
  }

  for (const [key, list] of byRule) {
    const r = list[0].reason;
    console.log(`规则命中：${key}`);
    console.log(`  位置文件：${r.source}`);
    console.log(`  行号    ：第 ${r.line} 行`);
    console.log(`  规则模式：${r.pattern}`);
    console.log(`  该行原文：${r.ruleText ?? '(读取失败)'}`);
    console.log(`  命中对象（${list.length} 个）：`);
    for (const it of list) console.log(`    ${it.kind === 'dir' ? '目录' : '文件'}  ${it.path}`);
    console.log('');
  }

  if (notIgnored.length) {
    console.log(`✗ ${notIgnored.length} 个 .ref 对象**未被忽略**（会出现在 git status，可能被误提交/误删）：`);
    for (const it of notIgnored) console.log(`    ${it.kind === 'dir' ? '目录' : '文件'}  ${it.path}`);
    console.log('');
    console.log('处理建议：在 .gitignore 补 `*.ref/` 规则；若已存在请检查是否被否定规则（!）覆盖。');
    process.exit(EXIT_VIOLATION);
  }

  console.log('✓ 全部 .ref 对象均被忽略');
  process.exit(EXIT_OK);
}

try {
  main();
} catch (e) {
  console.error('✗ 未预期异常：', e && e.stack ? e.stack : e);
  process.exit(EXIT_UNEXPECTED);
}
