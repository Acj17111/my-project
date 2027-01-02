#!/usr/bin/env node
/**
 * scripts/find_hunyuan_env_20270102.mjs · 只读排查：本机有没有 HUNYUAN_* 的值
 *
 * 为什么要有这个脚本（2027-01-02）：
 *   前几轮「找值」是靠手敲 grep / ls，漏了两类线索：
 *     ① 只 grep 了**变量名**（HUNYUAN_API_KEY=），没按**值形态**找 key（sk- 开头 20+ 位）；
 *     ② `.gitignore` 已忽略 q5_env.txt → `git status` 看不到它 —— 有人只看 git status 会以为文件不存在。
 *   本脚本把「按名 + 按值 + 实际文件存在性 + 进程 env」四路合并，一次报全（**只读**）。
 *
 * 用法：
 *   node scripts/find_hunyuan_env_20270102.mjs          # 人读输出
 *   node scripts/find_hunyuan_env_20270102.mjs --json   # 机器可读
 *
 * 退出码：0 找到至少一个线索；1 没找到（未配置）
 *
 * 边界（只读）：
 *   · 不打印任何值的全文（只打 SET(len=N) / 末 4 位掩码）；
 *   · 不写文件、不改任何东西；
 *   · 只扫固定位置（项目根、桌面、下载、文档、%TEMP%），不递归全盘。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.T5_P0_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGV = process.argv.slice(2);
const AS_JSON = ARGV.includes('--json');
const NAMES = { endpoint: 'HUNYUAN_ENDPOINT', apiKey: 'HUNYUAN_API_KEY', model: 'HUNYUAN_MODEL' };

const out = { env: {}, files: [], byValue: [], verdict: '' };

/** 掩码：只留末 4 位（不给全文） */
const mask = (v) => (typeof v === 'string' && v.length > 8 ? `…${v.slice(-4)}（len=${v.length}）` : v ? `（len=${v.length}）` : '');

// 1) 进程 env
for (const [k, name] of Object.entries(NAMES)) {
  const v = process.env[name];
  out.env[name] = typeof v === 'string' && v.trim() ? `SET(len=${v.trim().length}) ${mask(v.trim())}` : 'UNSET';
}

// 2) 文件：项目根 + 桌面/下载/文档（只看存在性）
const candidates = [path.join(ROOT, 'q5_env.txt')];
const home = os.homedir();
for (const d of ['Desktop', 'Downloads', 'Documents']) candidates.push(path.join(home, d, 'q5_env.txt'));
for (const f of candidates) {
  if (fs.existsSync(f)) {
    const txt = fs.readFileSync(f, 'utf8');
    const got = {};
    for (const ln of txt.split(/\r?\n/)) {
      const m = ln.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) got[m[1]] = m[2].trim();
    }
    out.files.push({ path: f, keys: Object.keys(got).filter((k) => /^HUNYUAN_/.test(k)), nonEmpty: Object.keys(got).filter((k) => /^HUNYUAN_/.test(k) && got[k]) });
  }
}

// 3) 按值找：扫项目内（限深度 3）文本里的 key 形态 / HUNYUAN_ 赋值（排除 .git/node_modules/docs/output）
const VALUE_RE = /(sk-[A-Za-z0-9_-]{16,})|HUNYUAN_(API_KEY|MODEL|ENDPOINT)\s*=\s*\S+/;
function walk(dir, depth, acc) {
  if (depth > 3) return;
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (['.git', 'node_modules', 'output', 'docs', 'dist', '.output', '.workbuddy', '.sheet-materials'].includes(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { walk(full, depth + 1, acc); continue; }
    if (!/\.(txt|env|json|md|sh|ps1|js|mjs)$/i.test(e.name)) continue;
    if (e.name === 'find_hunyuan_env_20270102.mjs') continue; // 自己含正则示例，排除
    try {
      const t = fs.readFileSync(full, 'utf8').slice(0, 8192);
      const m = t.match(VALUE_RE);
      if (m) acc.push({ file: path.relative(ROOT, full).replace(/\\/g, '/'), kind: m[1] ? 'key 形态' : 'HUNYUAN_ 赋值' });
    } catch { /* ignore */ }
  }
}
walk(ROOT, 0, out.byValue);

// 4) 判定
const envSet = Object.values(out.env).some((v) => v.startsWith('SET'));
const realValues = out.byValue.filter((x) => x.kind === 'key 形态');
const found = envSet || out.files.length > 0 || realValues.length > 0;
out.verdict = found ? 'FOUND' : 'NOT_FOUND';
out.hint = found
  ? ''
  : '未找到：进程 env 全 UNSET、q5_env.txt 不存在（项目根/桌面/下载/文档）、按值形态也没扫到 sk- 串。'
    + ' 注意：.gitignore 已忽略 q5_env.txt → git status 看不到它（别用 git status 判断文件是否存在，用 ls）。'
    + ' 值在腾讯云 TokenHub 控制台：API Key 管理（地域选广州）里点「复制」；模型标识在模型广场的「model（调用参数）」列。';

out.realValueCount = out.byValue.filter((x) => x.kind === 'key 形态').length;
if (AS_JSON) {
  console.log(JSON.stringify(out, null, 1));
} else {
  console.log('## 找 HUNYUAN_* 值（只读）\n');
  for (const [k, v] of Object.entries(out.env)) console.log(`  ${k.padEnd(18)} ${v}`);
  console.log(`  文件（q5_env.txt）  ${out.files.length ? out.files.map((f) => f.path).join('；') : '不存在（项目根/桌面/下载/文档）'}`);
  console.log(`  按值形态扫到        ${out.byValue.length ? JSON.stringify(out.byValue) : '无'}`);
  console.log(`  判定                ${out.verdict}`);
  if (out.hint) console.log(`  · ${out.hint}`);
}
process.exit(found ? 0 : 1);
