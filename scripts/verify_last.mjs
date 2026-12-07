#!/usr/bin/env node
/**
 * 查看最近一次体检结果（只读）
 *
 * 为什么单独做：体检每跑一次都会往 output/verify/ 留档，
 * 但事后想「上次是什么结论」时，翻目录找最新的文件很麻烦。
 * 这个命令直接读 latest.json，只列非 PASS 项，一屏看完。
 *
 * 运行：
 *   npm run verify:last              # 摘要
 *   npm run verify:last -- --all     # 连 PASS 项一起列
 *   npm run verify:last -- --history # 列出历史留档（最近 30 次）
 *
 * 退出码：
 *   0  上次结论为 PASS
 *   1  上次结论为 WARN 或 FAIL
 *   2  没有留档（还没跑过体检）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DIR = path.join(ROOT, 'output', 'verify');
const LATEST = path.join(DIR, 'latest.json');
const argv = process.argv.slice(2);
const SHOW_ALL = argv.includes('--all');
const SHOW_HISTORY = argv.includes('--history');

const ICON = { PASS: '✓', WARN: '!', FAIL: '✗', SKIP: '-', INFO: 'i' };

function main() {
  if (SHOW_HISTORY) {
    if (!fs.existsSync(DIR)) {
      console.log('还没有任何留档记录。先跑 npm run verify。');
      return 2;
    }
    const files = fs.readdirSync(DIR)
      .filter((f) => /^verify-\d{8}-\d{6}\.json$/.test(f))
      .sort()
      .reverse();
    if (!files.length) {
      console.log('还没有任何留档记录。先跑 npm run verify。');
      return 2;
    }
    console.log(`历史留档：${files.length} 次（最近在前）\n`);
    for (const f of files) {
      let d;
      try {
        d = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
      } catch {
        console.log(`  ${f}  （文件损坏，跳过）`);
        continue;
      }
      const mark = d.level === 'PASS' ? '✓' : (d.level === 'FAIL' ? '✗' : '!');
      console.log(`  ${mark} ${d.generatedAtLocal}  ${String(d.level).padEnd(4)}  `
        + `${d.total} 项  失败 ${d.failCount}  提醒 ${d.warnCount}`
        + (d.skippedTests ? '  （跳过测试）' : ''));
    }
    console.log(`\n明细文件：${DIR}`);
    return 0;
  }

  if (!fs.existsSync(LATEST)) {
    console.log('还没有留档记录。先跑 npm run verify:quick 或 npm run verify。');
    return 2;
  }

  let d;
  try {
    d = JSON.parse(fs.readFileSync(LATEST, 'utf8'));
  } catch (e) {
    console.error(`latest.json 解析失败：${e.message}`);
    return 2;
  }

  console.log('─'.repeat(64));
  console.log(`上次体检  ${d.generatedAtLocal}`);
  console.log(`结论：${d.level}　${d.total} 项　失败 ${d.failCount}　提醒 ${d.warnCount}`
    + (d.skippedTests ? '　（已跳过全量测试）' : ''));
  console.log(`环境：node ${d.node} / ${d.platform}`);
  console.log('─'.repeat(64));

  const rows = SHOW_ALL ? d.results : d.results.filter((r) => r.level !== 'PASS');
  if (!rows.length) {
    console.log('全部通过，无异常项。');
  } else {
    for (const r of rows) {
      console.log(` ${ICON[r.level] || '?'} ${r.name}：${r.detail}`);
      if (r.hint && r.level !== 'PASS') console.log(`     └ ${r.hint}`);
    }
  }
  console.log('─'.repeat(64));
  if (d.level !== 'PASS') {
    console.log(`提示：加 --all 可看全部 ${d.total} 项；加 --history 看历史趋势。`);
  }
  return d.level === 'PASS' ? 0 : 1;
}

let code;
try {
  code = main();
} catch (e) {
  console.error(`[verify:last] 执行异常：${e && e.stack ? e.stack : e}`);
  code = 2;
}
process.exit(code);
