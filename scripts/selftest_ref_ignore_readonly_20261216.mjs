#!/usr/bin/env node
/**
 * scripts/selftest_ref_ignore_readonly_20261216.mjs
 * `.ref` 忽略检查器（scripts/check_ref_ignore_20261216.mjs）的「只读不变式」自检
 *
 * ============================================================================
 * 一、为什么要这个自检（它守的不是判据对错，而是「这脚本不得写东西」）
 * ============================================================================
 * `check_ref_ignore_20261216.mjs` 是只读检查器：只 `readdirSync/statSync/readFileSync`
 * 与只读 git 子命令（`rev-parse` / `check-ignore`），不写文件、不写云端。
 * 这个「只读」是它的**设计承诺**，一旦被人往里加一句 `writeFileSync` / `mkdirSync` /
 * `rmSync` / `git add` …，行为就会悄悄变成「有副作用」，而 `node --check` 照样放行。
 *
 * 所以本自检做两件互补的事：
 *   L1 静态闸：扫检查器源码，断言**不含任何写文件 API、不含写类 git 子命令、无 --fix 开关**。
 *   L2 运行时闸：在沙箱里真实跑一遍检查器（含 git 夹具），对沙箱内所有文件做
 *               **内容 md5 + mtime 快照**，断言运行前后**零变化**（证明「说了不写」也「真没写」）。
 *   L3 判据健全性：跑几个夹具，确认检查器仍按期望判定（坏了的检查器不因「没写」而过关）。
 *
 * 结构照 scripts/selftest_sideeffect_checker_20261210.mjs（L0 语法 / L1 门禁 / L2 逐项 /
 * L3 同源 / L4 确定性），沿用同样的三态退出码。
 *
 * ============================================================================
 * 二、检查器「只读」的判定口径（静态闸）
 * ============================================================================
 *   A. 源码（去注释后）不得出现这些写文件 API：
 *        writeFile / writeFileSync / appendFile / appendFileSync /
 *        createWriteStream / openSync(..., 'w') / mkdir / mkdirSync /
 *        rm / rmSync / unlink / unlinkSync / rename / renameSync /
 *        copyFile / copyFileSync / truncate / chmod / symlink
 *      （`openSync` 只读用法 rarely 出现；本检查器完全不使用它，直接禁。）
 *   B. 不得出现写类 git 子命令：
 *        git add / commit / rm / mv / reset / checkout / clean / apply /
 *        init / gc / prune / update-index / write-tree / hash-object
 *   C. 不得出现 `--fix` / `--write` / `--apply` / `--repair` 类开关（避免「默认只读、
 *      加个参数就写」的后门）。
 *   D. 必须**确实**出现只读 API（`readdirSync` / `statSync` / `readFileSync` 至少各 1 个），
 *      否则「什么都不做」也能通过只读检查（空的检查器不是只读的检查器）。
 *
 * ============================================================================
 * 三、沙箱（为什么需要 git init）
 * ============================================================================
 * 检查器靠 `git check-ignore` 判定，而 `git check-ignore` 在非 git 目录里返回 128。
 * 所以沙箱里要 `git init -q` 一下、写一份 `.gitignore` 与一个 `*.ref/` 目录。
 * 注意：`git init` 只发生在**沙箱**，不碰仓库本身（沙箱在 os.tmpdir() 下，finally 自删）。
 *
 * ============================================================================
 * 四、退出码
 * ============================================================================
 *   0  全部断言通过
 *   1  有断言不通过（写 API 出现 / 运行时文件被改 / 判据行为不符）
 *   2  检查器自身不可用（沙箱无法建、git 不可用、语法不过）—— 修环境/检查器
 *
 * 环境变量 `REF_IGNORE_CHECKER=<path>` 仅用于反向验证（指向改坏的副本）；
 * 常规使用/CI 不要设置。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECKER = process.env.REF_IGNORE_CHECKER
  ? path.resolve(process.env.REF_IGNORE_CHECKER)
  : path.join(ROOT, 'scripts', 'check_ref_ignore_20261216.mjs');

const EXIT_OK = 0;
const EXIT_FAIL = 1;
const EXIT_UNEXPECTED = 2;

/* ==========================================================================
 * 断言收集
 * ======================================================================== */

const passes = [];
const failures = [];

function check(ok, label, detail = '') {
  if (ok) {
    passes.push(label);
    return;
  }
  failures.push(detail ? `${label} —— ${detail}` : label);
}

/* ==========================================================================
 * 静态闸：源码里的写 API 黑名单
 * ======================================================================== */

/** 写文件 API 黑名单（正则都按「调用形态」写，避免把中文注释里的词当命中） */
const WRITE_API_PATTERNS = [
  { name: 'writeFile', re: /\bwriteFile(Sync)?\s*\(/ },
  { name: 'appendFile', re: /\bappendFile(Sync)?\s*\(/ },
  { name: 'createWriteStream', re: /\bcreateWriteStream\s*\(/ },
  { name: 'openSync', re: /\bopenSync\s*\(/ },
  { name: 'fs.write', re: /\.write\s*\(/ },
  { name: 'mkdir', re: /\bmkdir(Sync)?\s*\(/ },
  { name: 'rm', re: /\brm(Sync)?\s*\(/ },
  { name: 'unlink', re: /\bunlink(Sync)?\s*\(/ },
  { name: 'rename', re: /\brename(Sync)?\s*\(/ },
  { name: 'copyFile', re: /\bcopyFile(Sync)?\s*\(/ },
  { name: 'truncate', re: /\btruncate(Sync)?\s*\(/ },
  { name: 'chmod', re: /\bchmod(Sync)?\s*\(/ },
  { name: 'symlink', re: /\bsymlink(Sync)?\s*\(/ },
];

/** git 写类子命令（出现在 git(['...','<cmd>',...]) 或 execFileSync('git', [...]) 的数组里） */
const GIT_WRITE_SUBCOMMANDS = [
  'add', 'commit', 'rm', 'mv', 'reset', 'checkout', 'clean', 'apply',
  'init', 'gc', 'prune', 'update-index', 'write-tree', 'hash-object',
  'merge', 'rebase', 'stash', 'tag', 'push', 'pull', 'fetch',
];

/** 去掉行注释与块注释（粗粒度，够用于本检查） */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** 静态闸：返回违规清单 */
function staticViolations(src) {
  const code = stripComments(src);
  const bad = [];

  for (const p of WRITE_API_PATTERNS) {
    const m = code.match(p.re);
    if (m) {
      const line = code.slice(0, m.index).split('\n').length;
      bad.push(`出现写文件 API \`${p.name}\`（约第 ${line} 行）`);
    }
  }

  // git 子命令：找所有含 'git' 的调用行，抓其后数组里的字符串字面量
  for (const cmd of GIT_WRITE_SUBCOMMANDS) {
    // 形如 git(['...', 'cmd', ...]) 或 execFileSync('git', [...] , 后紧跟 'cmd'
    const re = new RegExp(`['"]${cmd}['"]`);
    if (re.test(code) && /git|execFileSync/.test(code)) {
      // 避免误伤：只有同一行/相邻出现 git 调用才算（本检查器 git 调用集中）
      bad.push(`出现写类 git 子命令 \`${cmd}\`（形如 '${cmd}'）`);
    }
  }

  for (const flag of ['--fix', '--write', '--apply', '--repair']) {
    if (code.includes(`'${flag}'`) || code.includes(`"${flag}"`)) {
      bad.push(`出现写类开关 \`${flag}\``);
    }
  }

  return bad;
}

/** 必须存在的只读 API（防止「空脚本」也通过只读检查） */
const READ_API_PATTERNS = [
  { name: 'readdirSync', re: /\breaddirSync\s*\(/ },
  { name: 'statSync', re: /\bstatSync\s*\(/ },
  { name: 'readFileSync', re: /\breadFileSync\s*\(/ },
];

function readApiProblems(src) {
  const code = stripComments(src);
  const missing = [];
  for (const p of READ_API_PATTERNS) {
    if (!p.re.test(code)) missing.push(p.name);
  }
  return missing;
}

/* ==========================================================================
 * L2：运行时只读闸 —— 沙箱内跑一遍，比对全部文件的 md5 + mtime
 * ======================================================================== */

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** 收集沙箱内所有文件（排除 .git）→ 相对路径 → {hash, mtimeMs} */
function snapshot(root) {
  const out = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === '.git') continue; // git 自身的内部文件不参与快照（check-ignore 可能触碰 index 等）
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const rel = path.relative(root, p).split(path.sep).join('/');
        const st = fs.statSync(p);
        out[rel] = { hash: sha256(fs.readFileSync(p)), mtimeMs: st.mtimeMs };
      }
    }
  };
  walk(root);
  return out;
}

/**
 * 造一个 git 沙箱并跑一次检查器。
 * @param {string} checkerAbs 检查器绝对路径（仓库原文件或改坏的副本）
 * @returns {{tmp:string, out:{status:number,stdout:string,stderr:string}, before:object|null, after:object|null, verdict:object|null}}
 */
function runInSandbox(checkerAbs) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ref_ignore_ro_selftest_'));
  let before = null;
  let after = null;
  let verdict = null;
  try {
    // 铺夹具：git init + .gitignore + 一个 .ref 目录 + 一个普通文件
    execFileSync('git', ['init', '-q'], { cwd: tmp, encoding: 'utf8' });
    fs.writeFileSync(path.join(tmp, '.gitignore'), '*.ref/\n', 'utf8');
    fs.mkdirSync(path.join(tmp, '.probe.ref'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.probe.ref', 'a.txt'), 'x\n', 'utf8');
    fs.writeFileSync(path.join(tmp, '.probe.ref', 'b.txt'), 'y\n', 'utf8');
    fs.writeFileSync(path.join(tmp, 'plain.txt'), 'z\n', 'utf8');

    // 把检查器复制到沙箱（按 scripts/ 相对路径放，root = 沙箱根）
    // 检查器自己用 `../` 解析 ROOT，所以放 scripts/ 下即可。
    const scriptRel = 'scripts/check_ref_ignore_20261216.mjs';
    fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true });
    fs.copyFileSync(checkerAbs, path.join(tmp, scriptRel));

    before = snapshot(tmp);
    const r = execFileSync(process.execPath, [path.join(tmp, scriptRel), '--json'], {
      cwd: tmp,
      encoding: 'utf8',
      timeout: 60000,
    });
    after = snapshot(tmp);
    try {
      verdict = JSON.parse(r);
    } catch {
      verdict = null;
    }
    return { tmp, out: { status: 0, stdout: r, stderr: '' }, before, after, verdict };
  } catch (e) {
    // execFileSync 非 0 退出会抛；try 里已拿到 stdout 的情况在这里补
    after = snapshot(tmp);
    return {
      tmp,
      out: { status: e.status ?? -1, stdout: '', stderr: e.stderr || e.message || '' },
      before,
      after,
      verdict: null,
    };
  } finally {
    // 清理由调用方稍后处理（需要 after 快照后再删）；这里先不删
  }
}

function cleanupTmp(tmp) {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* 残留无害 */
  }
}

/* ==========================================================================
 * 主流程
 * ======================================================================== */

let exitCode = EXIT_OK;

try {
  /* ---- L0 语法 ---- */
  let syntaxOk = true;
  try {
    const r = execFileSync(process.execPath, ['--check', CHECKER], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' });
    void r;
  } catch (e) {
    syntaxOk = false;
    check(false, 'L0 检查器语法可解析（node --check）', `node --check 失败：${(e.stderr || e.message || '').split('\n')[0]}`);
  }
  if (syntaxOk) check(true, 'L0 检查器语法可解析（node --check）');

  const src = fs.readFileSync(CHECKER, 'utf8');

  /* ---- L1 静态闸：无写 API ---- */
  const bads = staticViolations(src);
  check(bads.length === 0, 'L1 静态闸：检查器不含任何写文件 API / 写类 git 子命令 / 写类开关', bads.join('；'));
  if (bads.length > 0) exitCode = EXIT_FAIL;

  const missingRead = readApiProblems(src);
  check(missingRead.length === 0, 'L1 静态闸：只读 API 至少各出现 1 次（防空脚本）', `缺少：${missingRead.join(', ')}`);
  if (missingRead.length > 0) exitCode = EXIT_FAIL;

  /* ---- L2 运行时只读闸：沙箱里真跑，文件零变化 ---- */
  let sandbox = null;
  try {
    sandbox = runInSandbox(CHECKER);
  } catch (e) {
    exitCode = EXIT_UNEXPECTED;
    check(false, 'L2 沙箱建立与运行', e && e.message ? e.message : String(e));
  }

  if (sandbox) {
    const { out, before, after, verdict } = sandbox;

    // 检查器在沙箱里是否正常跑（exit 0/1 才算正常；git init 失败等才是 2）
    const healthy = out.status === 0 || out.status === 1;
    check(healthy, 'L2 沙箱内检查器正常运行（退出码 0/1）', `实际退出码 ${out.status}；stderr：${out.stderr.split('\n').slice(0, 3).join(' | ')}`);

    if (before && after) {
      const keysBefore = Object.keys(before).sort();
      const keysAfter = Object.keys(after).sort();
      const added = keysAfter.filter((k) => !(k in before));
      const removed = keysBefore.filter((k) => !(k in after));
      const changed = keysBefore.filter((k) => k in after && (before[k].hash !== after[k].hash || before[k].mtimeMs !== after[k].mtimeMs));
      check(added.length === 0, 'L2 运行时只读：未新增任何文件', `新增：${added.join(', ')}`);
      check(removed.length === 0, 'L2 运行时只读：未删除任何文件', `删除：${removed.join(', ')}`);
      check(changed.length === 0, 'L2 运行时只读：未修改任何文件（内容 md5 + mtime 均不变）', `被改：${changed.join(', ')}`);
      if (added.length || removed.length || changed.length) exitCode = EXIT_FAIL;
    } else {
      check(false, 'L2 运行时只读：前后快照', '未能取得快照');
    }

    // verdict（--json）必须是 ok 且全部忽略，否则说明检查器在沙箱里没完成本职工作
    if (verdict) {
      check(verdict.ok === true, 'L2 沙箱夹具判定：ok=true（.probe.ref 被 *.ref/ 忽略）', `ok=${verdict.ok}`);
      const items = Array.isArray(verdict.results) ? verdict.results : [];
      const allIgnored = items.length > 0 && items.every((r) => r.ignored === true);
      check(allIgnored, 'L2 沙箱夹具判定：所有对象均被忽略', `共 ${items.length} 项，ignored 不全为 true`);
    } else {
      check(false, 'L2 沙箱夹具判定：--json 可解析', '无法解析检查器 --json 输出');
    }
  }

  /* ---- L3 确定性：同一沙箱连跑两次，stdout 应一致 ---- */
  if (sandbox) {
    try {
      const r2 = execFileSync(process.execPath, [path.join(sandbox.tmp, 'scripts', 'check_ref_ignore_20261216.mjs'), '--json'], {
        cwd: sandbox.tmp, encoding: 'utf8', timeout: 60000,
      });
      const r1 = sandbox.out.stdout;
      check(r1 === r2, 'L3 确定性：同夹具连跑两次 --json 输出一致', '两次输出不同 —— 存在跨次状态');
    } catch (e) {
      check(false, 'L3 确定性：第二次运行', e && e.message ? e.message : String(e));
    }
    cleanupTmp(sandbox.tmp);
  }
} catch (e) {
  exitCode = EXIT_UNEXPECTED;
  check(false, '自检自身异常', e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n    ') : String(e));
}

/* ==========================================================================
 * 输出
 * ======================================================================== */

if (failures.length === 0) {
  console.log(`[selftest-refignore-readonly] PASS ${passes.length} 条断言`);
  console.log(`[selftest-refignore-readonly] 检查器：${path.relative(ROOT, CHECKER).split(path.sep).join('/')}`);
  console.log('[selftest-refignore-readonly] 结论：检查器只读（无写 API + 运行时零文件变化）');
  process.exit(EXIT_OK);
}

console.error(`[selftest-refignore-readonly] FAIL ${failures.length} 条不通过（通过 ${passes.length} 条）`);
for (const f of failures) console.error(`  ✗ ${f}`);
console.error(`[selftest-refignore-readonly] 检查器：${path.relative(ROOT, CHECKER).split(path.sep).join('/')}`);
process.exit(exitCode === EXIT_UNEXPECTED ? EXIT_UNEXPECTED : EXIT_FAIL);
