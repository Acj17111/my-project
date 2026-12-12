#!/usr/bin/env node
/**
 * 注释与实现一致性检查（只读）
 *
 * 检查什么：源码注释里提到的接口路径，是否真实存在于后端路由表。
 *
 * 为什么只查「接口路径」这一种：
 *   注释是自然语言，「已接数据 / 保持骨架」这类描述无法机器判定对错。
 *   例如 skeleton.js:4097 的「主体区块保留骨架（.ph-load）」说的是 CSS 占位态，
 *   与「这屏接没接数据」无关 —— 按关键词扫会大量误报。
 *   但「注释里写的 GET /api/xxx 是否存在」有明确对错，可以判。
 *
 *   本项是 skeleton.js 头部注释长期过时（称只有 2 屏接数据，实际 47 屏）
 *   暴露出的需求的一个可落地子集：不做语义比对，只做路径存在性。
 *
 * 扫描范围：public/v2/*.js（注释里的接口路径）
 * 路由来源：复用 check_v2_api 的提取逻辑
 *
 * ⚠️ 本脚本刻意**不并入 `npm run verify`**，原因（2026-12-07 实测）：
 *
 *   ① 当前零发现 —— 首次跑 70 处引用全部一致，加进体检不产生任何信息，
 *      只是让体检从 13 项变 14 项。
 *   ② 管不了真问题 —— 把 skeleton.js 头部注释改回那个错误旧版
 *      （「只有屏 01 和屏 16 接真实接口」），本检查仍报「全部一致」。
 *      它只判路径存在性，不判语义是否属实，而语义过时才是这类 bug 的根源。
 *   ③ 留着并进体检会给人「注释有人守着」的错觉，比不检查更危险。
 *
 *   因此定位为**可选工具**：接口改名/整理注释时手动跑一次即可。
 *   若将来注释里的路径引用大幅增多、且真的抓到过问题，再考虑并入。
 *
 * 运行：
 *   node scripts/check_comment_api_20261207.mjs            # 检查
 *   node scripts/check_comment_api_20261207.mjs --verbose  # 列出全部匹配
 *
 * 退出码：
 *   0  注释里的接口都存在
 *   1  存在找不到的接口
 *   2  脚本执行异常
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXIT_OK = 0;
const EXIT_MISMATCH = 1;
const EXIT_UNEXPECTED = 2;

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const VERBOSE = process.argv.includes('--verbose');

const ROUTE_FILES = [
  'shared/engine.js',
  'shared/flow.js',
  'shared/window_acl.js',
  'server/index.js',
];

// 只扫前端 JS 的注释（后端注释里的路径多为说明性举例，噪声大）
const COMMENT_TARGETS = ['public/v2/skeleton.js', 'public/v2/api.js'];

/** 提取后端路由（与 check_v2_api_20261207.mjs 同源，保持一致） */
function extractRoutes(files) {
  const staticSet = new Set();
  const rawRegex = new Set();

  for (const rel of files) {
    const p = path.join(ROOT, rel);
    if (!fs.existsSync(p)) continue;
    // 行尾归一化：下面用 /\n\};/ 与 split('\n') 解析源码，CRLF 会使其失配
    const src = fs.readFileSync(p, 'utf-8').replace(/\r\n/g, '\n');

    for (const m of src.matchAll(/p\s*===\s*'(?<path>\/api\/[^']*)'/g)) {
      staticSet.add(m.groups.path.split('?')[0]);
    }
    for (const m of src.matchAll(/(?:\bm\(|\.match\()\s*\/\^(?<body>(?:[^/\\]|\\.)+)\/[gimy]*\)/g)) {
      const body = m.groups.body.replace(/\\\//g, '/').replace(/\$$/, '');
      if (body.startsWith('/api')) rawRegex.add(body);
    }
    const blk = src.match(/const RESOURCES = \{(?<body>[\s\S]*?)\n\};/);
    if (blk) {
      for (const m of blk.groups.body.matchAll(/^\s{2}(?<name>\w+):\s*\{/gm)) {
        const r = m.groups.name;
        staticSet.add(`/api/${r}`);
        rawRegex.add(`/api/${r}/([A-Za-z0-9_-]+)`);
      }
    }
    for (const m of src.matchAll(/\.endsWith\(\s*'(?<suf>\/api\/[^']*)'\s*\)/g)) {
      const suf = m.groups.suf.split('?')[0];
      if (!suf.startsWith('/api')) continue;
      const esc = suf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\//g, '\\/');
      rawRegex.add(`[^/]*${esc}`);
    }
  }

  const patterns = [...rawRegex].map((r) => ({
    raw: r,
    re: new RegExp('^' + r.replace(/\(\[[^\]]*\]\+\)/g, '[A-Za-z0-9_-]+') + '$'),
  }));
  return { staticSet, patterns };
}

/** 判断某行是否为注释行（含块注释续行） */
function commentScanner(src) {
  const lines = src.split('\n');
  let inBlock = false;
  return lines.map((ln) => {
    const s = ln.trim();
    let isComment = false;
    if (inBlock) {
      isComment = true;
      if (s.includes('*/')) inBlock = false;
    } else if (s.startsWith('/*')) {
      isComment = true;
      if (!s.includes('*/')) inBlock = true;
    } else if (s.startsWith('//')) {
      isComment = true;
    }
    return isComment;
  });
}

/** 从注释行里抠出接口路径 */
function extractCommentApis(file) {
  const full = path.join(ROOT, file);
  if (!fs.existsSync(full)) return [];
  // 行尾归一化：下面按行切分并逐行解析注释，CRLF 会残留 \r
  const src = fs.readFileSync(full, 'utf-8').replace(/\r\n/g, '\n');
  const isComment = commentScanner(src);
  const out = [];
  src.split('\n').forEach((ln, i) => {
    if (!isComment[i]) return;
    // 方法名必须有：注释里不带方法的裸路径多为叙述（如「交给 /api/flow」），
    // 强求方法可显著降低噪声。
    //
    // 路径字符集要收窄 —— 注释里的路径后面常紧跟中文说明或标点：
    //   POST /api/files/upload（category=PHOTO，…）
    //   POST /api/archive/seal/preview；一键清理 = …
    //   POST /api/v2/group/*              ← 通配符不是真实路径
    // 最初写成 [^\s，。、）…]+ 仍会吞掉全角括号，导致误报，这里显式白名单。
    for (const m of ln.matchAll(/(?:^|[^A-Za-z])(?:GET|POST|PUT|DELETE|PATCH)\s+(\/api\/[A-Za-z0-9_\-/{}.?=&:%|*]+)/g)) {
      let rawPath = m[1];
      // 含通配符的跳过：注释用它表示「这一族端点」，不是具体路径。
      // 注意 '*' 必须包含在上面的字符集里 —— 否则正则会停在 '*' 之前，
      // 抓到 /api/v2/group/ 这种残段，includes('*') 永远不成立（实测踩过）。
      if (rawPath.includes('*')) continue;
      out.push({ file, line: i + 1, path: rawPath });
    }
  });
  return out;
}

function main() {
  const { staticSet, patterns } = extractRoutes(ROUTE_FILES);

  const found = [];
  for (const f of COMMENT_TARGETS) found.push(...extractCommentApis(f));

  console.log('='.repeat(64));
  console.log('注释与实现一致性检查（仅校验注释里的接口路径）');
  console.log('='.repeat(64));
  console.log(`扫描文件：${COMMENT_TARGETS.join('、')}`);
  console.log(`注释里的接口引用：${found.length} 处\n`);

  if (!found.length) {
    console.log('未在注释中发现接口引用，无需检查。');
    return EXIT_OK;
  }

  const miss = [];
  const hit = [];
  for (const { file, line, path: rawPath } of found) {
    // 去掉尾部标点、query
    const clean = rawPath.replace(/[，。、）》」』"'`]+$/, '').split('?')[0];
    const probe = clean.replace(/\{[^}]+\}/g, 'X');
    let ok = staticSet.has(clean);
    if (!ok) ok = patterns.some(({ re }) => re.test(probe));
    (ok ? hit : miss).push({ file, line, path: clean });
  }

  if (VERBOSE) {
    console.log('【已匹配】');
    for (const h of hit) console.log(`  ✓ ${h.file}:${h.line}  ${h.path}`);
    console.log('');
  }

  console.log('-'.repeat(64));
  if (!miss.length) {
    console.log(`结论：全部一致（${found.length} / ${found.length}）`);
    return EXIT_OK;
  }

  console.log(`结论：${miss.length} 处注释提到的接口在后端找不到\n`);
  for (const m of miss) {
    console.log(`  ✗ ${m.file}:${m.line}`);
    console.log(`     ${m.path}`);
  }
  console.log('');
  console.log('处理方式：');
  console.log('  · 注释写错了 / 接口已改名 → 改注释（多数情况是这种）');
  console.log('  · 接口确实还没实现 → 改注释措辞，去掉方法名只留文字描述，');
  console.log('    例如把「POST /api/xxx」写成「/api/xxx（本期未实现）」——');
  console.log('    本脚本只认带方法名的写法，这样既保留说明又不误报。');
  return EXIT_MISMATCH;
}

let code;
try {
  code = main();
} catch (e) {
  console.error('[comment-api] 检查执行异常：');
  console.error('  ' + (e && e.stack ? e.stack : e));
  code = EXIT_UNEXPECTED;
}
process.exit(code);
