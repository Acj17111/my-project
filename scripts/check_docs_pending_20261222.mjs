#!/usr/bin/env node
/**
 * check_docs_pending_20261222.mjs —— 5 条未决文档的"引擎修好后"验收脚本
 *
 * 用途：插件方修复引擎后，用本脚本一次性确认这 5 条是否可以重新转 PASS。
 * 它会：
 *   1. 对 5 份文档跑 5.12.3 版 convert_doc.py，读 verify 的 missing_count
 *   2. missing 全为 0 → 通过（可以重跑 --all 并启用）；否则打印仍失败的条目
 *
 * ⚠️ 本脚本**不改任何源码**；豁免已在 5dbb11a 回滚，这里只是读结果。
 * 用法：node scripts/check_docs_pending_20261222.mjs
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const CONVERT = path.join(ROOT, 'scripts', 'md2docx_batch.py');
const DOCS = [
  'docs/A-prime方案落地说明_memberCount告警_20261208_v1.md',
  'docs/AI预算员操作说明_20261208_v4.md',
  'docs/AI预算员操作说明_20261208_v3.md',
  'docs/任务状态说明_M3交付物3_20261210.md',
  'docs/预算窗口数据模型设计_20261205_v1.md',
];

let bad = 0;
for (const rel of DOCS) {
  try {
    const out = execFileSync('python3', [CONVERT, rel], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300_000 });
    const m = (out || '').match(/缺失\s*(\d+)/);
    const miss = m ? Number(m[1]) : null;
    const isFail = /转换失败/.test(out || '');
    if (miss === 0 && !isFail) {
      console.log(`  OK   ${rel}  missing=0`);
    } else {
      bad++;
      console.log(`  FAIL ${rel}  missing=${miss === null ? '?' : miss}  转换失败=${isFail}`);
    }
  } catch (e) {
    bad++;
    console.log(`  ERR  ${rel}  ${String(e.status ?? e.message).slice(0, 80)}`);
  }
}
console.log(bad === 0 ? '\n全部通过：可以重跑 --all（预计 192 条全 PASS）' : `\n仍有 ${bad} 条未通过 —— 引擎尚未完全修好`);
process.exitCode = bad === 0 ? 0 : 1;
