#!/usr/bin/env node
/**
 * v2 前端声明的接口是否真实存在于后端（只读）
 *
 * 为什么需要：public/v2/index.html 每屏用 data-api 声明它要调的接口。
 * 这份声明是给体检脚本和后来人看的「契约」。若声明里写了后端没有的路径，
 * 前端照它实现就会 404，而单元测试发现不了（测试不读 HTML 声明）。
 *
 * 2026-12-07 实测发现 2 处不符：
 *   · 屏 17 声明 GET /api/files/{id}/download —— 后端只有 /api/files/{id}
 *   · 屏 32 声明 POST /api/v2/budget/books/{id}/confirm —— 后端是 /approve
 * 两处都是声明写错（实现是对的），但声明错了会误导后来人。
 *
 * 为什么用静态提取而不是发 HTTP 请求：
 *   黑盒探测无法区分「路由不存在」与「占位符 {id} 换成探针值后查无资源」。
 *   实测 89 个请求里 10 个 404，全部是占位符造成的假阳性。
 *   静态扫描源码零网络、零假阳性。
 *
 * 后端路由的四类来源（漏一类就大批误报，务必看全）：
 *   ① 字符串字面量   if (method === 'GET' && p === '/api/archives/trash')
 *   ② 正则字面量     m(/^\/api\/archives\/([A-Za-z0-9_-]+)$/)
 *                   p.match(/^\/api\/v2\/contracts\/([A-Za-z0-9_-]+)\/(readonly|signature|unlock)$/)
 *   ③ RESOURCES 循环 for (const [r] of Object.entries(RESOURCES)) → /api/{r}、/api/{r}/{id}
 *   ④ endsWith 后缀  p.endsWith('/api/v2/xxx/yyy') —— 以后缀收尾也算一条路由
 * 且分散在多个文件（engine / flow / window_acl / index）—— 只扫 engine.js 会漏掉全部 /api/flow/*。
 *
 * 刻意不支持的写法：
 *   · startsWith —— 本项目里它是「前缀委派」（如 if (p.startsWith('/api/flow/')) routeFlow(...)），
 *     表示交给子模块，本身不是完整路由。若当成路由，任何 /api/flow/xxx 都会通过，
 *     反而漏报真实缺失的接口。
 *
 * ⚠️ 维护提示：若后端引入新写法（如 pathToRegexp 路由表、正则动态拼接），
 *    本脚本会漏抓 → 产生误报。新增路由写法时请同步更新 extractRoutes()。
 *
 * 运行：
 *   node scripts/check_v2_api_20261207.mjs            # 检查，不通过退出码 1
 *   node scripts/check_v2_api_20261207.mjs --verbose  # 列出全部匹配项
 *
 * 退出码：
 *   0  全部匹配
 *   1  存在未匹配的声明       ← 需人工判断：前端写错 / 后端待实现
 *   2  脚本执行异常           ← 环境问题，不是接口问题
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXIT_OK = 0;
const EXIT_MISMATCH = 1;
const EXIT_UNEXPECTED = 2;

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const VERBOSE = process.argv.includes('--verbose');

// 扫描哪些文件找路由
const ROUTE_FILES = [
  'shared/engine.js',
  'shared/flow.js',
  'shared/window_acl.js',
  'server/index.js',
];

const V2_HTML = 'public/v2/index.html';

/** 从后端源码里提取所有路由，返回 { staticSet, patterns } */
function extractRoutes(files) {
  const staticSet = new Set();   // 精确路径，比对时直接 ===
  const rawRegex = new Set();    // 正则字面量原文

  for (const rel of files) {
    const p = path.join(ROOT, rel);
    if (!fs.existsSync(p)) continue;
    // 行尾归一化：下面用 /\n\};/ 解析 RESOURCES 块，CRLF 会失配
    const src = fs.readFileSync(p, 'utf-8').replace(/\r\n/g, '\n');

    // ① 字符串字面量：p === '/api/xxx'（去掉 query）
    for (const m of src.matchAll(/p\s*===\s*'(?<path>\/api\/[^']*)'/g)) {
      staticSet.add(m.groups.path.split('?')[0]);
    }

    // ② 正则字面量：m(/^.../) 与 p.match(/^.../)
    //    注意要 rstrip('$')，否则后面再拼 $ 会变成 $$ 导致全部失配（实测踩过）
    for (const m of src.matchAll(/(?:\bm\(|\.match\()\s*\/\^(?<body>(?:[^/\\]|\\.)+)\/[gimy]*\)/g)) {
      const body = m.groups.body.replace(/\\\//g, '/').replace(/\$$/, '');
      if (body.startsWith('/api')) rawRegex.add(body);
    }

    // ③ RESOURCES 循环生成
    const blk = src.match(/const RESOURCES = \{(?<body>[\s\S]*?)\n\};/);
    if (blk) {
      for (const m of blk.groups.body.matchAll(/^\s{2}(?<name>\w+):\s*\{/gm)) {
        const r = m.groups.name;
        staticSet.add(`/api/${r}`);
        rawRegex.add(`/api/${r}/([A-Za-z0-9_-]+)`);
      }
    }

    // ④ endsWith 写法：p.endsWith('/api/v2/xxx/yyy')
    //    语义是「以后缀结尾即命中」，同样能定义路由（如按动作名收尾的一组端点）。
    //    转成正则时用 [^/]* 允许「可选的单段前缀」（endsWith 不限定前面是什么），
    //    但不接受多段前缀 —— 实测 /x/api/... 与 /api/.../extra 都不会误命中。
    //    注意：不可把 startsWith 也当成路由 —— 它在本项目里是「前缀委派」，
    //    表示「交给子模块处理」（如 if (p.startsWith('/api/flow/')) routeFlow(...)），
    //    本身不是一条完整路由。把它算成路由会让任何 /api/flow/xxx 都通过，漏报真实缺失。
    for (const m of src.matchAll(/\.endsWith\(\s*'(?<suf>\/api\/[^']*)'\s*\)/g)) {
      const suf = m.groups.suf.split('?')[0];
      if (!suf.startsWith('/api')) continue;
      // 后缀里若含正则特殊字符，逐个转义后再当正则片段用
      const esc = suf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      rawRegex.add(`[^/]*${esc.replace(/\//g, '\\/')}`);
    }
  }

  // 把正则原文转成「可用于 re.match 的模式」：
  //   ([A-Za-z0-9_-]+) → [A-Za-z0-9_-]+   （必须保留正则语义，
  //   曾用 {X} 当占位符，但 {X} 不是合法量词，被当字面量，导致全部失配）
  const patterns = [...rawRegex].map((r) => ({
    raw: r,
    re: new RegExp('^' + r.replace(/\(\[[^\]]*\]\+\)/g, '[A-Za-z0-9_-]+') + '$'),
  }));

  return { staticSet, patterns };
}

/** 从 v2 的 HTML 里解析每屏声明的接口 */
function extractDeclared(htmlPath) {
  const full = path.join(ROOT, htmlPath);
  if (!fs.existsSync(full)) throw new Error(`找不到 ${htmlPath}`);
  // 行尾归一化：下面按行解析 HTML 屏声明，CRLF 会残留 \r
  const html = fs.readFileSync(full, 'utf-8').replace(/\r\n/g, '\n');

  // 按屏收集：{ path → Set<屏号> }
  const declared = new Map();
  for (const sec of html.matchAll(/<section[^>]*class="unit"[^>]*>/g)) {
    const tag = sec[0];
    const noM = tag.match(/data-screen="([^"]*)"/);
    const no = noM ? noM[1] : '?';
    const apiM = tag.match(/data-api="([^"]+)"/);
    if (!apiM) continue;
    for (const part of apiM[1].split(/[、,]/)) {
      const mm = part.trim().match(/^(?:GET\/POST|GET|POST|PUT|DELETE|PATCH)\s+(\S+)/);
      if (!mm) continue;
      const p = mm[1].split('?')[0];
      if (!declared.has(p)) declared.set(p, new Set());
      declared.get(p).add(no);
    }
  }
  return declared;
}

function main() {
  const { staticSet, patterns } = extractRoutes(ROUTE_FILES);
  const declared = extractDeclared(V2_HTML);

  console.log('='.repeat(64));
  console.log('v2 接口存在性检查');
  console.log('='.repeat(64));
  console.log(`后端路由池：精确路径 ${staticSet.size} 条 + 正则 ${patterns.length} 条`);
  console.log(`扫描文件  ：${ROUTE_FILES.join('、')}`);
  console.log(`v2 声明   ：${declared.size} 个唯一路径\n`);

  const miss = [];
  const hitList = [];
  for (const [p, screens] of declared) {
    // 前端 {id} / {code} 归一为一个占位段
    const probe = p.replace(/\{[^}]+\}/g, 'X');
    let how = staticSet.has(p) ? 'static' : null;
    if (!how) {
      for (const { raw, re } of patterns) {
        if (re.test(probe)) { how = raw; break; }
      }
    }
    if (how) hitList.push({ p, how });
    else miss.push({ p, screens: [...screens] });
  }

  if (VERBOSE) {
    console.log('【匹配项】');
    for (const { p, how } of hitList) {
      console.log(`  ✓ ${p}${how === 'static' ? '' : `   ← ${how}`}`);
    }
    console.log('');
  }

  console.log('-'.repeat(64));
  if (!miss.length) {
    console.log(`结论：全部匹配（${declared.size} / ${declared.size}）`);
    return EXIT_OK;
  }

  console.log(`结论：${miss.length} 条声明在后端找不到对应路由\n`);
  for (const { p, screens } of miss.sort((a, b) => a.p.localeCompare(b.p))) {
    console.log(`  ✗ ${p}`);
    console.log(`     出现在屏：${screens.join(', ')}`);
  }
  console.log('');
  console.log('处理方式（二选一）：');
  console.log('  · 前端声明写错了 → 改 public/v2/index.html 的 data-api');
  console.log('  · 后端确有该端点但用第四种写法 → 同步更新本脚本 extractRoutes()');
  return EXIT_MISMATCH;
}

let code;
try {
  code = main();
} catch (e) {
  console.error('[v2-api] 检查执行异常：');
  console.error('  ' + (e && e.stack ? e.stack : e));
  console.error('[v2-api] 这属于「检查没跑起来」，不是接口有问题。');
  code = EXIT_UNEXPECTED;
}
process.exit(code);
