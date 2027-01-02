#!/usr/bin/env node
/**
 * scripts/fill_hun_env_20270102.mjs · 把真实 key 填进 %TEMP%\hun.env（只改这一个文件）
 *
 * 用途：hun.env 里目前是占位 key（sk-PLACEHOLDER-hun-env）。
 *   本脚本从 stdin（管道）或 --key 参数读真实 key，写进 hun.env 的 HUNYUAN_API_KEY 行；
 *   其余行（ENDPOINT / MODEL）原样保留。
 *
 * 用法：
 *   node scripts/fill_hun_env_20270102.mjs --key sk-xxxxx
 *   node scripts/fill_hun_env_20270102.mjs --check-only   # 只读校验当前 hun.env 里的 key，不写
 *   cat key.txt | node scripts/fill_hun_env_20270102.mjs
 *   node scripts/fill_hun_env_20270102.mjs --file C:/path/to/hun.env --key sk-xxx
 *
 * 安全约束：
 *   · 只改 hun.env 一个文件（不动 q5_env.txt、不改仓库）；
 *   · 不回显 key 全文（只打 SET(len=N) / 末 4 位）；
 *   · 校验 key 形态（sk- 开头、长度 >= 16），不通过就拒绝写；
 *   · 写前备份为 hun.env.bak。
 *
 * 退出码：0 成功；2 参数/输入错；3 key 形态不合法；4 文件不存在
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ARGV = process.argv.slice(2);
const hasFlag = (f) => ARGV.includes(f);
const val = (f) => { const i = ARGV.indexOf(f); return i >= 0 ? ARGV[i + 1] : undefined; };
const FILE = val('--file') || path.join(os.tmpdir(), 'hun.env');
const KEY_ARG = val('--key');

function fail(code, msg) { console.error(msg); process.exit(code); }

if (hasFlag('--help') || hasFlag('-h')) {
  console.log('用法: node scripts/fill_hun_env_20270102.mjs [--key sk-xxx] [--file <hun.env>] [--check-only]');
  console.log('  不给 --key 时从 stdin 读（如: cat key.txt | node ...）');
  process.exit(0);
}

if (!fs.existsSync(FILE)) fail(4, `文件不存在: ${FILE}`);

// 0) --check-only：只读校验「文件里的 key 是否是真值形态」，不写文件、不回显全文
if (hasFlag('--check-only')) {
  const raw0 = fs.readFileSync(FILE, 'utf8');
  const m = raw0.match(/^\s*HUNYUAN_API_KEY\s*=\s*(.*)$/m);
  const cur = m ? m[1].replace(/^["']|["']$/g, '').trim() : '';
  const problems = [];
  if (!cur) problems.push('EMPTY（文件里没写值）');
  else {
    if (/PLACEHOLDER/i.test(cur)) problems.push('占位 key（含 PLACEHOLDER）');
    if (cur.length < 16) problems.push(`太短（len=${cur.length}）`);
    if (!/^sk-[A-Za-z0-9_-]{12,}$/.test(cur)) problems.push('形态不合法（应以 sk- 开头、只含字母数字_-）');
  }
  if (problems.length) {
    console.error(`✗ ${FILE} 里的 HUNYUAN_API_KEY 不是真 key：${problems.join('；')}（len=${cur.length}）`);
    process.exit(3);
  }
  console.log(`✓ ${FILE} 的 HUNYUAN_API_KEY 是真值形态：SET(len=${cur.length}) …${cur.slice(-4)}（不回显全文）`);
  process.exit(0);
}

// 1) 拿 key：--key 优先，否则读 stdin
let key = (KEY_ARG || '').trim();
if (!key && !process.stdin.isTTY) {
  const chunks = [];
  process.stdin.setEncoding('utf8');
  for await (const c of process.stdin) chunks.push(c);
  key = chunks.join('').trim();
}
if (!key) fail(2, '没有拿到 key：请用 --key sk-xxx，或把 key 从 stdin 传入');
key = key.replace(/^["']|["']$/g, '').replace(/^HUNYUAN_API_KEY\s*=\s*/i, '').trim();
if (/\s/.test(key)) fail(3, 'key 里含空白字符，像是不完整/多段文本，拒绝写入');
if (!/^sk-[A-Za-z0-9_-]{12,}$/.test(key)) fail(3, `key 形态不合法（应以 sk- 开头、长度>=16，只含字母数字_-）：得到长度 ${key.length}`);
if (/PLACEHOLDER/i.test(key)) fail(3, '这是占位 key，不是真实 key，拒绝写入');

// 2) 读文件、替换 HUNYUAN_API_KEY 行，其他行原样
const raw = fs.readFileSync(FILE, 'utf8');
const lines = raw.split(/\r?\n/);
let found = false;
const next = lines.map((ln) => {
  if (/^\s*HUNYUAN_API_KEY\s*=/.test(ln)) { found = true; return `HUNYUAN_API_KEY=${key}`; }
  return ln;
});
if (!found) next.push(`HUNYUAN_API_KEY=${key}`);

// 3) 备份 + 写回（保持原行尾风格）
const eol = raw.includes('\r\n') ? '\r\n' : '\n';
fs.writeFileSync(FILE + '.bak', raw, 'utf8');
fs.writeFileSync(FILE, next.join(eol), 'utf8');

console.log(`✓ 已写入 ${FILE}`);
console.log(`  HUNYUAN_API_KEY = SET(len=${key.length}) …${key.slice(-4)}（不回显全文）`);
console.log(`  备份: ${FILE}.bak`);
