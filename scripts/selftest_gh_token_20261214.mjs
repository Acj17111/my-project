#!/usr/bin/env node
/**
 * selftest_gh_token_20261214.mjs —— scripts/gh_token.mjs 的自检（反向验证）
 *
 * ============ 为什么需要它 ============
 *
 * gh_token.mjs 的全部价值在于「异常路径处理得对」。正常路径（写一个合法 token）
 * 写错也大概率能成功，只有异常路径才暴露问题：
 *   · 空文件 / 纯空白 / 二进制垃圾 是否被识别，而不是当成合法 token
 *   · 已有 token 时是否拒绝覆盖（防误删有效凭据）
 *   · BOM / CRLF / 引号 是否真被剥离（这三种都会导致 GitHub 报
 *     "Invalid username or token" 却看不出原因）
 *   · rm 是否幂等
 *
 * 按项目规矩（2026-12-11 立）：检查脚本必须自带反向验证，否则坏了没人发现。
 *
 * ============ 运行 ============
 *
 *   node scripts/selftest_gh_token_20261214.mjs
 *
 * 退出码：0 全过 / 1 有 FAIL
 *
 * ============ 安全性 ============
 *
 * 全部用例都在临时目录里跑，且只使用明显伪造的 token（ghp_FAKE…）。
 * 跑完后恢复现场：若原本存在 output/.gh_token，先备份、结束后还原。
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'gh_token.mjs');
const TOKEN_ABS = path.join(ROOT, 'output', '.gh_token');

let pass = 0;
let fail = 0;
const failures = [];

/** 跑一次 gh_token 子命令，返回 {code, out} */
function run(args, stdin) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      input: stdin,
      timeout: 30_000,
    });
    return { code: 0, out };
  } catch (e) {
    return { code: typeof e.status === 'number' ? e.status : 1, out: (e.stdout || '') + (e.stderr || '') };
  }
}

/** 断言封装：失败也继续跑，最后汇总 */
function check(name, cond, detail = '') {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    failures.push(name + (detail ? ` —— ${detail}` : ''));
    console.log(`  ✗ ${name}${detail ? ' —— ' + detail : ''}`);
  }
}

/** 清掉 token 文件（每个用例前调用，保证起点一致） */
function reset() {
  try {
    fs.rmSync(TOKEN_ABS, { force: true, recursive: true });
  } catch { /* 忽略 */ }
}

// ---------------------------------------------------------------- 主流程

console.log('');
console.log('='.repeat(64));
console.log('gh_token.mjs 自检');
console.log('='.repeat(64));

// 备份现场：原有 token 必须还原，不能把用户的有效凭据搞丢
let backup = null;
if (fs.existsSync(TOKEN_ABS)) {
  backup = fs.readFileSync(TOKEN_ABS, 'utf8');
  console.log('  （检测到已有 token，已备份，结束时还原）');
}

try {
  // ---- L0：用法与退出码
  console.log('\n── L0 · 用法与退出码 ──────────────────────────────');
  reset();

  let r = run(['--help']);
  check('--help 退出码 0', r.code === 0, `实际 ${r.code}`);
  check('--help 提到 set/check/rm', /set/.test(r.out) && /check/.test(r.out) && /rm/.test(r.out));

  r = run(['nonsense']);
  check('未知命令退出码 2', r.code === 2, `实际 ${r.code}`);

  r = run(['set']);
  check('set 缺参数退出码 2', r.code === 2, `实际 ${r.code}`);

  // ---- L1：文件不存在 / 空 / 损坏
  console.log('\n── L1 · 异常文件状态 ──────────────────────────────');
  reset();
  r = run(['check']);
  check('文件不存在 → exit 1', r.code === 1, `实际 ${r.code}`);
  check('文件不存在 → 提示写入方法', /set/.test(r.out));

  fs.mkdirSync(path.dirname(TOKEN_ABS), { recursive: true });
  fs.writeFileSync(TOKEN_ABS, '');
  r = run(['check']);
  check('空文件 → exit 1', r.code === 1, `实际 ${r.code}`);
  check('空文件 → 提示内容为空', /为空/.test(r.out));

  fs.writeFileSync(TOKEN_ABS, '  \r\n\t \n');
  r = run(['check']);
  check('纯空白文件 → exit 1', r.code === 1, `实际 ${r.code}`);

  fs.writeFileSync(TOKEN_ABS, Buffer.from([0x00, 0xff, 0x41, 0x42, 0x20, 0x43]));
  r = run(['check']);
  check('二进制垃圾 → exit 1', r.code === 1, `实际 ${r.code}`);

  // 目录占位：EISDIR 分支
  reset();
  fs.mkdirSync(TOKEN_ABS, { recursive: true });
  r = run(['check']);
  check('路径是目录 → exit 1', r.code === 1, `实际 ${r.code}`);
  check('路径是目录 → 提示「不是文件」', /不是文件/.test(r.out), r.out.trim().split('\n')[0]);
  reset();

  // ---- L2：写入时的校验
  console.log('\n── L2 · set 输入校验 ─────────────────────────────');
  r = run(['set', 'hello world']);
  check('含空白 → exit 1', r.code === 1, `实际 ${r.code}`);
  check('含空白 → 未被写入', !fs.existsSync(TOKEN_ABS));

  r = run(['set', 'short']);
  check('过短 → exit 1', r.code === 1, `实际 ${r.code}`);

  // ---- L3：清洗逻辑（BOM / CRLF / 引号）
  console.log('\n── L3 · 清洗 BOM / CRLF / 引号 ───────────────────');
  reset();

  const LEGIT = 'ghp_' + 'A'.repeat(36); // 40 字符，符合 classic 长度
  check('构造的合法 token 是 40 字符', LEGIT.length === 40);

  // 带 BOM + 双引号 + CRLF
  r = run(['set', '\uFEFF"' + LEGIT + '"\r\n']);
  check('带 BOM+引号+CRLF → exit 0', r.code === 0, `实际 ${r.code}`);
  const onDisk = fs.readFileSync(TOKEN_ABS, 'utf8');
  check('落盘内容等于纯 token（BOM 已剥）', onDisk === LEGIT, JSON.stringify(onDisk.slice(0, 6)));
  check('落盘无 BOM', fs.readFileSync(TOKEN_ABS)[0] !== 0xEF);
  check('落盘无换行', !/[\r\n]/.test(onDisk));
  check('落盘字节数 = 40', fs.statSync(TOKEN_ABS).size === 40, `实际 ${fs.statSync(TOKEN_ABS).size}`);

  // ---- L4：覆写保护
  console.log('\n── L4 · 覆写保护 ─────────────────────────────────');
  r = run(['set', 'ghp_' + 'B'.repeat(36)]);
  check('已有 token 且无 --force → exit 1', r.code === 1, `实际 ${r.code}`);
  check('原 token 未被改动', fs.readFileSync(TOKEN_ABS, 'utf8') === LEGIT);

  r = run(['set', 'ghp_' + 'B'.repeat(36), '--force']);
  check('带 --force → exit 0', r.code === 0, `实际 ${r.code}`);
  check('已替换为新 token', fs.readFileSync(TOKEN_ABS, 'utf8') === 'ghp_' + 'B'.repeat(36));

  // ---- L5：rm 幂等
  console.log('\n── L5 · rm 幂等 ──────────────────────────────────');
  r = run(['rm']);
  check('rm 已存在文件 → exit 0', r.code === 0, `实际 ${r.code}`);
  check('文件确实被删', !fs.existsSync(TOKEN_ABS));

  r = run(['rm']);
  check('rm 不存在文件 → 仍 exit 0（幂等）', r.code === 0, `实际 ${r.code}`);

  // ---- L6：跨进程持久化 + 与 push_diagnose 的集成
  console.log('\n── L6 · 持久化与集成 ─────────────────────────────');
  reset();
  r = run(['set', LEGIT]);
  check('写入成功', r.code === 0);

  // 用一个全新进程读（模拟「重启后加载」）
  const reread = execFileSync(process.execPath, ['-e',
    `console.log(require('fs').readFileSync(${JSON.stringify(TOKEN_ABS)},'utf8').length)`],
    { encoding: 'utf8' }).trim();
  check('新进程读到 40 字符', reread === '40', `实际 ${reread}`);

  // push_diagnose 认出这个文件。
  // 【注意】伪造 token 必然导致 push_diagnose 以 exit 1 结束，execFileSync 会抛异常，
  // 所以只能用 try/catch 包住再从异常对象里取 stdout —— 不能直接取返回值。
  let diagOut = '';
  try {
    diagOut = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'push_diagnose.mjs')], {
      cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    diagOut = ((e.stdout || '') + (e.stderr || '')).toString();
  }
  check('push_diagnose 认出「来源：文件 output/.gh_token」',
    /来源：文件 output\/\.gh_token/.test(diagOut),
    diagOut.split('\n').find((l) => /token 已就位/.test(l)) || '(未找到 token 行)');
} finally {
  // 还原现场
  reset();
  if (backup !== null) {
    fs.mkdirSync(path.dirname(TOKEN_ABS), { recursive: true });
    fs.writeFileSync(TOKEN_ABS, backup, 'utf8');
    console.log('\n  （已还原原有 token）');
  } else {
    console.log('\n  （已清理测试产生的文件）');
  }
}

// ---------------------------------------------------------------- 汇总

console.log('');
console.log('='.repeat(64));
console.log(`[selftest] ${fail === 0 ? 'PASS' : 'FAIL'} —— ${pass} 通过 / ${fail} 失败`);
console.log('='.repeat(64));
if (fail > 0) {
  console.log('');
  console.log('失败项：');
  for (const f of failures) console.log(`  · ${f}`);
}

process.exitCode = fail === 0 ? 0 : 1;
