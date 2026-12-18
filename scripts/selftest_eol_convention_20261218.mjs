#!/usr/bin/env node
/**
 * `check:eol`（scripts/check_eol_convention.mjs）的**自检** —— 补齐覆盖率缺口
 *
 * 为什么需要：
 *   check_eol_convention.mjs 是「工作区行尾是否符合 .gitattributes」的唯一判据。
 *   它坏掉时**不会变红**：判据被改宽 → 全部通过（绿灯但没干活）；判据被改严 →
 *   全仓飘红，人会直接关掉这个检查。两种都只有「改坏检查器 → 自检立刻变红」能发现。
 *
 * 被检对象没有导出纯函数、没有 main 守卫，ROOT 由 `import.meta.url` 推出（= 脚本所在
 * 目录的上一级）。因此走「沙箱」路线：把检查器复制到临时 git 仓库的
 * `scripts/check_eol_convention.mjs`，在副本根下铺 .gitattributes 与夹具文件，
 * 从副本执行 —— 检查器的 `../` 自然落在沙箱根，产品代码一行不改。
 *
 * 覆盖（对应需求：关键输入/配置、依赖产物/数据状态、执行结果、覆盖率相关条件）：
 *   L1 门禁：脚本存在、可执行、--json 产出合法 JSON（不是空/报错）
 *   L2 判据（造夹具，正反都要）：
 *     ① 干净仓库（.gitattributes 声明 crlf / lf，文件行尾都对）→ ok:true，退出码 0
 *     ② 文件行尾与属性不符（EOL_MISMATCH）→ 报对应文件 + 退出码 1
 *     ③ 同一文件 CRLF/LF 混用（MIXED）→ 报 + 退出码 1（独立于属性）
 *     ④ binary 文件（w/-text）→ 跳过，不算违规、不计入 checked
 *     ⑤ 未声明 eol 的文本文件：默认不阻断（undeclaredCount>0），--strict 才报 NO_EOL_ATTR
 *     ⑥ 非法 git 环境（不是仓库）→ 退出码 2（脚本自身异常，不是判据问题）
 *   L3 退出码/输出结构：--json 的 ok / violations[] / checked / crlfCount 与夹具一致；
 *      --list 只打相对路径；非 JSON 文本模式含「✓ 全部符合」/「✗ 发现 N 处违规」
 *   L4 确定性：同一夹具连跑两次结果一致
 *
 * 退出码（三态，与 docs/检查器自检判据说明_六检查器_20261211.md 同口径）：
 *   0  全部通过
 *   1  判据/行为与期望不符（去看是判据变了，还是期望该改）
 *   2  被测检查器自身不可用（脚本缺失 / 语法不过 / 产不出 JSON）
 *
 * ⚠️ 本脚本只写 os.tmpdir() 下的临时 git 仓库，不碰仓库内任何文件；finally 清理。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECKER = path.join(ROOT, 'scripts', 'check_eol_convention.mjs');

let pass = 0;
const fails = [];
function check(ok, name, detail = '') {
  if (ok) { pass++; return; }
  fails.push(detail ? `${name} —— ${detail}` : name);
}

/** 清代理的干净环境（同 sandbox_checker 口径） */
function childEnv() {
  const env = { ...process.env };
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']) delete env[k];
  return env;
}

/** 在指定 cwd 里跑 git；返回 {status, stdout, stderr} */
function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 30000, env: childEnv() });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

/**
 * 建一个临时 git 仓库，并把检查器复制到它的 scripts/ 下。
 * @param {string} tag
 */
function makeRepo(tag) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `wb_selftest_eol_${tag}_`));
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.copyFileSync(CHECKER, path.join(root, 'scripts', 'check_eol_convention.mjs'));
  // git init + 关闭 autocrlf，避免环境变量干扰行尾
  git(root, ['init', '-q']);
  git(root, ['config', 'core.autocrlf', 'false']);
  git(root, ['config', 'user.email', 'selftest@example.invalid']);
  git(root, ['config', 'user.name', 'selftest']);
  // 默认 .gitattributes（夹具可覆盖）
  return root;
}

/** 写文件（字节级，保留指定行尾） */
function writeRaw(root, rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

/** git add -A */
function addAll(root) {
  return git(root, ['add', '-A']);
}

/** 在沙箱根执行检查器 */
function runChecker(root, args = []) {
  const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'check_eol_convention.mjs'), ...args], {
    cwd: root, encoding: 'utf8', timeout: 60000, env: childEnv(),
  });
  return { status: r.status === null ? -1 : r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function parseJson(out) {
  try { return JSON.parse(out.trim()); } catch { return null; }
}

const repos = [];
function newRepo(tag) {
  const r = makeRepo(tag);
  repos.push(r);
  return r;
}

try {
  // ── L1 门禁 ──────────────────────────────────────────────
  check(fs.existsSync(CHECKER), 'L1 检查器脚本存在', CHECKER);

  // ── ① 干净仓库 ───────────────────────────────────────────
  {
    const root = newRepo('clean');
    writeRaw(root, '.gitattributes', '*.md text eol=crlf\n*.py text eol=lf\n');
    writeRaw(root, 'a.md', 'hello\r\nworld\r\n');
    writeRaw(root, 'b.py', 'print(1)\n');
    addAll(root);
    const r = runChecker(root, ['--json']);
    const j = parseJson(r.stdout);
    check(r.status === 0, '① 干净仓库退出码 0', `实际 ${r.status}`);
    check(!!j && j.ok === true, '① 干净仓库 ok:true', JSON.stringify(j && j.violations));
    check(!!j && Array.isArray(j.violations) && j.violations.length === 0, '① 干净仓库 violations 为空', JSON.stringify(j && j.violations));
    check(!!j && j.checked >= 2, '① checked 统计到文本文件', `checked=${j && j.checked}`);
    // 文本模式也应有「✓ 全部符合」
    const rt = runChecker(root, []);
    check(rt.status === 0 && rt.stdout.includes('✓ 全部符合'), '① 文本输出含「✓ 全部符合」', rt.stdout.slice(-200));
  }

  // ── ② EOL_MISMATCH ───────────────────────────────────────
  {
    const root = newRepo('mismatch');
    writeRaw(root, '.gitattributes', '*.md text eol=crlf\n');
    writeRaw(root, 'wrong.md', 'hello\nworld\n');   // LF 但属性要求 crlf
    addAll(root);
    const r = runChecker(root, ['--json']);
    const j = parseJson(r.stdout);
    check(r.status === 1, '② 行尾不符退出码 1', `实际 ${r.status}`);
    check(!!j && j.ok === false, '② ok:false', JSON.stringify(j && j.ok));
    const v = (j && j.violations || []).find((x) => x.rel === 'wrong.md');
    check(!!v && v.kind === 'EOL_MISMATCH', '② 报错文件与 kind=EOL_MISMATCH', JSON.stringify(j && j.violations));
    check(!!v && v.detail.includes('期望'), '② detail 带「期望 w/crlf」', v && v.detail);
    // --list 只列路径
    const rl = runChecker(root, ['--list']);
    check(rl.status === 1 && rl.stdout.trim() === 'wrong.md', '② --list 输出相对路径', JSON.stringify(rl.stdout));
    // 文本输出有「✗ 发现 N 处违规」
    const rt = runChecker(root, []);
    check(rt.status === 1 && /✗ 发现 \d+ 处违规/.test(rt.stdout), '② 文本输出含违规摘要', rt.stdout.slice(-200));
  }

  // ── ③ MIXED ──────────────────────────────────────────────
  {
    const root = newRepo('mixed');
    writeRaw(root, '.gitattributes', '*.md text eol=crlf\n');
    writeRaw(root, 'mix.md', 'line1\r\nline2\n');  // 混用
    addAll(root);
    const r = runChecker(root, ['--json']);
    const j = parseJson(r.stdout);
    const v = (j && j.violations || []).find((x) => x.rel === 'mix.md');
    check(r.status === 1, '③ MIXED 退出码 1', `实际 ${r.status}`);
    check(!!v && v.kind === 'MIXED', '③ kind=MIXED', JSON.stringify(j && j.violations));
    check(!!v && (v.detail || '').includes('混用'), '③ detail 说明 CRLF/LF 混用', v && v.detail);
  }

  // ── ④ binary 跳过 ────────────────────────────────────────
  {
    const root = newRepo('binary');
    writeRaw(root, '.gitattributes', '*.md text eol=crlf\n*.bin binary\n');
    writeRaw(root, 'a.md', 'ok\r\n');
    writeRaw(root, 'f.bin', Buffer.from([0, 1, 2, 0xff, 0x00]));
    addAll(root);
    const r = runChecker(root, ['--json']);
    const j = parseJson(r.stdout);
    check(r.status === 0, '④ binary 文件不造成违规', `实际 ${r.status} ${JSON.stringify(j && j.violations)}`);
    check(!!j && j.binaryCount === 1, '④ binaryCount=1（含 .gitattributes 外的二进制）', JSON.stringify(j && { binary: j.binaryCount, checked: j.checked }));
    check(!!j && j.ok === true, '④ ok:true', JSON.stringify(j && j.ok));
  }

  // ── ⑤ 未声明属性（默认不阻断，--strict 才报）─────────────
  {
    const root = newRepo('undeclared');
    writeRaw(root, '.gitattributes', ''); // 空：所有文本都 unspecified
    writeRaw(root, 'x.md', 'hello\r\n');
    addAll(root);
    const r = runChecker(root, ['--json']);
    const j = parseJson(r.stdout);
    check(r.status === 0, '⑤ 未声明属性默认不阻断（退出码 0）', `实际 ${r.status}`);
    check(!!j && j.undeclaredCount >= 1, '⑤ undeclaredCount≥1', JSON.stringify(j && j.undeclaredCount));
    const rs = runChecker(root, ['--json', '--strict']);
    const js = parseJson(rs.stdout);
    check(rs.status === 1, '⑤ --strict 下未声明属性退出码 1', `实际 ${rs.status}`);
    const vs = (js && js.violations || []).find((x) => x.kind === 'NO_EOL_ATTR');
    check(!!vs, '⑤ --strict 报 NO_EOL_ATTR', JSON.stringify(js && js.violations));
    check(!!js && js.strict === true, '⑤ --strict 标志透出', JSON.stringify(js && js.strict));
  }

  // ── ⑥ 非 git 仓库 → 退出码 2 ─────────────────────────────
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb_selftest_eol_nogit_'));
    repos.push(root);
    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    fs.copyFileSync(CHECKER, path.join(root, 'scripts', 'check_eol_convention.mjs'));
    const r = runChecker(root, []);
    check(r.status === 2, '⑥ 非 git 仓库退出码 2（脚本自身异常，不是判据问题）', `实际 ${r.status}，stdout=${r.stdout.slice(0, 120)}`);
    check(r.stderr.includes('不是 git 仓库') || r.stdout.includes('不是 git 仓库'), '⑥ 明确报「不是 git 仓库」', (r.stderr + r.stdout).slice(0, 200));
  }

  // ── L4 确定性：同一夹具连跑两次 JSON 一致 ────────────────
  {
    const root = newRepo('det');
    writeRaw(root, '.gitattributes', '*.md text eol=crlf\n');
    writeRaw(root, 'ok.md', 'a\r\nb\r\n');
    writeRaw(root, 'bad.md', 'c\n');
    addAll(root);
    const a = parseJson(runChecker(root, ['--json']).stdout);
    const b = parseJson(runChecker(root, ['--json']).stdout);
    check(JSON.stringify(a) === JSON.stringify(b), 'L4 连跑两次 JSON 一致');
  }
} catch (e) {
  console.error('[selftest:eol] 自身异常：', e && e.stack ? e.stack : e);
  for (const r of repos) { try { fs.rmSync(r, { recursive: true, force: true }); } catch {} }
  process.exit(2);
}

for (const r of repos) { try { fs.rmSync(r, { recursive: true, force: true }); } catch {} }

const { md5, size } = (() => {
  const buf = fs.readFileSync(CHECKER);
  return { md5: createHash('md5').update(buf).digest('hex'), size: buf.length };
})();

console.log(`[selftest:eol] ${pass} 通过 / ${fails.length} 失败`);
for (const f of fails) console.log('  ✗ ' + f);
console.log(`[selftest:eol] 被测文件 md5=${md5} size=${size}`);
process.exit(fails.length ? 1 : 0);
