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
 *   1  上次结论为 FAIL
 *   2  没有留档（还没跑过体检）
 *
 * 旧留档兼容（2026-12-09）
 * ------------------------
 * 2026-12-09 起体检取消 WARN 级别，结论只有 PASS / FAIL。
 * 但历史留档里有 28 份 level="WARN"、failCount=0 的记录 —— 那是旧口径：
 * 「有提醒但不影响退出码」。在新口径下，这些提醒全部算失败。
 *
 * 处理方式：**读取时归一化，不改写文件**。
 *   旧 level="WARN" → 归一化为 "FAIL"
 *   实际失败数 = failCount + warnCount（旧口径里两者分开计）
 * 这样历史记录仍能被正确解读，且不会与「图标 ✗ 配文字 WARN」自相矛盾。
 */

import fs from 'node:fs';

/**
 * 把任意版本的留档归一化为当前口径。
 * @param {object} d 留档 JSON
 * @returns {object} 归一化后的副本（不改原对象）
 */
function normalizeArchive(d) {
  if (!d || typeof d !== 'object') return d;
  const out = { ...d };
  const oldLevel = out.level;
  const warnCount = Number(out.warnCount) || 0;
  const failCount = Number(out.failCount) || 0;

  if (oldLevel === 'WARN') {
    // 旧口径的「有提醒」在新口径下等价于失败
    out.level = 'FAIL';
    out.failCount = failCount + warnCount;
    out.legacyLevel = 'WARN';   // 保留原值供显示参考
    out.normalizedFrom = 'WARN';
  } else {
    out.failCount = failCount;
  }

  // 项级：旧留档里 level="WARN" 的单项，同样归一化为 FAIL
  if (Array.isArray(out.results)) {
    out.results = out.results.map((r) => {
      if (!r || typeof r !== 'object') return r;
      if (r.level === 'WARN') {
        return { ...r, level: 'FAIL', legacyLevel: 'WARN' };
      }
      return r;
    });
  }
  return out;
}
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DIR = path.join(ROOT, 'output', 'verify');
const LATEST = path.join(DIR, 'latest.json');
const argv = process.argv.slice(2);
const SHOW_ALL = argv.includes('--all');
const SHOW_HISTORY = argv.includes('--history');

// 【SKIP-BLOCKING 与 KNOWN 必须在这里出现】
// verify_all 从 2026-12-10 起会产出这两种等级（「不完整」= 部分对象无法实测，计入失败；
// 「已知待办」= 产品已确认的偏差）。它们不是 PASS/SKIP/FAIL 三者之一，
// 若不登记就会落到 fallback 的 '?' —— 事后抽查时看不出「失败 0 但不完整 1」与「真全绿」的差别，
// 而这正是留档要解决的核心问题。
const ICON = { PASS: '✓', FAIL: '✗', SKIP: '-', 'SKIP-BLOCKING': '!', KNOWN: '·', INFO: 'i' };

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
        d = normalizeArchive(JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')));
      } catch {
        console.log(`  ${f}  （文件损坏，跳过）`);
        continue;
      }
      const mark = d.level === 'PASS' ? '✓' : '✗';
      console.log(`  ${mark} ${d.generatedAtLocal}  ${String(d.level).padEnd(4)}  `
        + `${d.total} 项  失败 ${d.failCount}`
        + (d.skippedTests ? '  （跳过测试）' : '')
        + (d.normalizedFrom ? '  [旧口径 WARN，已按现规则折算]' : ''));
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
    d = normalizeArchive(JSON.parse(fs.readFileSync(LATEST, 'utf8')));
  } catch (e) {
    console.error(`latest.json 解析失败：${e.message}`);
    return 2;
  }

  console.log('─'.repeat(64));
  console.log(`上次体检  ${d.generatedAtLocal}`);
  console.log(`结论：${d.level}　${d.total} 项　失败 ${d.failCount}`
    // 「不完整」必须单独显示：它是「失败 0 但没验全」，与真全绿在数字上无法区分，
    // 不显示就会被读成「0 失败 = 全部通过」。
    + (d.incompleteCount ? `　不完整 ${d.incompleteCount}` : '')
    + (d.skippedTests ? '　（已跳过全量测试）' : ''));
  if (d.normalizedFrom) {
    console.log(`说明：该留档产生于旧口径（原 level=${d.normalizedFrom}，即「有提醒不阻断」）。`
      + `现口径下提醒一律计为失败，故此处按 FAIL 呈现。文件本身未被修改。`);
  }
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
