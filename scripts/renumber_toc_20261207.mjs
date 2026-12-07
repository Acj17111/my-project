#!/usr/bin/env node
/**
 * 重排交付文档总目录的清单编号
 *
 * 用法：node scripts/renumber_toc_20261207.mjs [--apply]
 *      默认 dry-run，只打印变化；--apply 才写回
 *
 * 解决什么问题：
 *   往「三、全部文档清单」中间插一行时，后面所有编号都要顺延。
 *   手工改必然漏——本项目已踩过三次：
 *     · 出现「1b」「2b」这种不规范编号
 *     · 清单编号改了，但末尾「对外发放建议」里的编号没跟上
 *
 * 做法：
 *   1. 清单表按出现顺序重编号（第 0 行「本目录」固定为 0）
 *   2. 末尾说明里的编号，按文档名反查真实编号后替换
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const TOC = path.join(ROOT, 'docs', '00_交付文档总目录_20261207_v1.md');
const APPLY = process.argv.includes('--apply');

const src = readFileSync(TOC, 'utf-8');
const lines = src.split('\n');

// ── 1. 定位清单表区间 ────────────────────────────────────
const startIdx = lines.findIndex((l) => l.startsWith('## 三、全部文档清单'));
if (startIdx < 0) {
  console.error('✗ 未找到「## 三、全部文档清单」');
  process.exit(1);
}
let endIdx = lines.length;
for (let i = startIdx + 1; i < lines.length; i++) {
  if (lines[i].startsWith('## ')) { endIdx = i; break; }
}

// ── 2. 重编号 ────────────────────────────────────────────
let counter = 0;
const changes = [];
const name2no = {};

for (let i = startIdx; i < endIdx; i++) {
  const ln = lines[i];
  const m = ln.match(/^\| (\d+|[A-Za-z]+\d*\d) \| (.+?) \|/);
  if (!m) continue;

  const oldNo = m[1];
  const rest = ln.slice(ln.indexOf('|', 2));

  // 第 0 行（本目录自身）固定不动
  if (oldNo === '0') { name2no['交付文档总目录'] = 0; continue; }

  counter += 1;
  const newLn = `| ${counter} |` + rest;
  if (oldNo !== String(counter)) {
    changes.push({ name: m[2].replace(/\*+/g, '').trim(), oldNo, newNo: counter });
  }
  lines[i] = newLn;

  // 记录 名称 → 新编号
  name2no[m[2].replace(/\*+/g, '').trim()] = counter;
}

// ── 3. 修末尾「对外发放建议」里的编号引用 ─────────────────
const KEY_DOCS = ['说明_行尾LF统一与验证', '项目长期记忆', '对外沟通话术备查'];
const text = lines.join('\n');

let newText = text;
for (const docName of KEY_DOCS) {
  const no = name2no[docName];
  if (!no) continue;
  // 把「第 N 份（<docName>）」里的 N 换成真实编号
  const re = new RegExp(`第 \\d+ 份（${docName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}）`, 'g');
  newText = newText.replace(re, `第 ${no} 份（${docName}）`);

  // 「第 N 份话术备查」这种无括号写法
  if (docName === '对外沟通话术备查') {
    newText = newText.replace(new RegExp(`第 \\d+ 份话术备查`), `第 ${no} 份话术备查`);
  }
}

// ── 4. 报告 ──────────────────────────────────────────────
console.log('='.repeat(60));
console.log(APPLY ? '模式：APPLY（写回）' : '模式：DRY-RUN（只打印）');
console.log('='.repeat(60));
console.log();

if (changes.length === 0) {
  console.log('✓ 清单编号已是连续的，无需重排');
} else {
  console.log(`需重排 ${changes.length} 行：`);
  for (const c of changes) {
    console.log(`  ${String(c.oldNo).padStart(4)} → ${String(c.newNo).padEnd(3)}  ${c.name}`);
  }
}

console.log();
console.log('清单外的编号引用：');
for (const d of KEY_DOCS) {
  if (name2no[d] !== undefined) console.log(`  ${d} → 第 ${name2no[d]} 份`);
}

const changed = newText !== src;
if (APPLY && changed) {
  writeFileSync(TOC, newText, 'utf-8');
  console.log('\n✓ 已写回');
} else if (!APPLY) {
  console.log('\n提示：加 --apply 写回');
} else {
  console.log('\n（内容无变化）');
}
