#!/usr/bin/env node
/**
 * scripts/archive_unified_pagination_20261210.mjs · 档案统一分页（只读）
 *
 * ============================================================================
 * 一、与旧版（archive_pagination_scan_20261210.mjs）的区别
 * ============================================================================
 *   旧版：以「组」为外层循环，每组内部翻页 → 分页是「组内分页」
 *   新版：先把全部档案收齐成一个数组，再按固定 PAGE_SIZE=30 统一切页
 *         → 分页是「全局分页」，每页恒定 30 条（末页除外）
 *
 * ============================================================================
 * 二、为什么「取全量」这一步仍必须按组循环（这不是可选优化）
 * ============================================================================
 * 阶段 0 契约核实（shared/engine.js:4004-4005）：
 *
 *     const projectId = String(query.projectId || '');
 *     if (!projectId) return fail(400, 'SCOPE_REQUIRED', '档案检索必须携带 projectId');
 *
 * 后端**没有**「不带 projectId 的全量档案列表」端点。所以「一次请求拿全量」
 * 在本 API 上不存在。
 *
 * 因此本脚本分成两个独立阶段，职责清晰：
 *   阶段 1（取数）  按组请求，size=100 一次性取满每组 —— 仅为了把 275 条收齐
 *   阶段 2（分页）  对收齐的数组做全局 30 条切页 —— 这才是「统一分页」
 *
 * 阶段 1 的组循环**不影响**阶段 2 的分页语义：分页不再感知「组」这个维度，
 * 页内可以混有不同组的档案，这正是「全局分页」应有的行为。
 *
 * ============================================================================
 * 三、边界情况处理
 * ============================================================================
 *   · 总数不足 PAGE_SIZE（如 20 条 < 30）  → 只有 1 页，该页 20 条
 *   · 末页剩余不足 PAGE_SIZE（如 275 → 第 10 页 5 条）→ 第 10 页返回 5 条
 *   · 总数恰好是 PAGE_SIZE 的整数倍（如 270）→ 恰好 9 页，无空页
 *       【关键】不能用 Math.ceil 之外的写法：270/30=9 页，第 10 页必须不存在。
 *       若用 `while (offset <= total)` 会多出一个空页，属经典边界 bug。
 *   · 总数为 0 → 页数 0，不构造任何页
 *
 * ============================================================================
 * 四、用法
 * ============================================================================
 *   node scripts/archive_unified_pagination_20261210.mjs
 *   node scripts/archive_unified_pagination_20261210.mjs --page-size 30
 *   node scripts/archive_unified_pagination_20261210.mjs --show-pages     # 逐页列出条数
 *   node scripts/archive_unified_pagination_20261210.mjs --json
 *
 * 退出码：0 校验全通过 / 1 有校验失败 / 2 无法开始
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const BASE = 'http://127.0.0.1:4174';

const ADMIN_USER = 'admin';
const ADMIN_PASS = 'Admin@12345';

/* ==========================================================================
 * 参数
 * ======================================================================== */

const ARGV = process.argv.slice(2);
const KNOWN = new Set(['--page-size', '--show-pages', '--json', '--help']);
{
  const bad = [];
  for (let i = 0; i < ARGV.length; i += 1) {
    const a = ARGV[i];
    if (!a.startsWith('-')) continue;
    const bare = a.split('=')[0];
    if (!KNOWN.has(bare)) { bad.push(a); continue; }
    if (bare === '--page-size' && !a.includes('=')) i += 1;
  }
  if (bad.length) {
    console.error(`未知参数：${bad.join('、')}`);
    console.error(`可用：${[...KNOWN].join(' ')}`);
    process.exit(2);
  }
}

if (ARGV.includes('--help')) {
  console.log(`
用法：node scripts/archive_unified_pagination_20261210.mjs [选项]

  --page-size <n>   每页固定条数，默认 30
  --show-pages      逐页打印条数（用于核对边界）
  --json            只输出 JSON

只读：仅发 GET /api/archives、GET /api/groups、POST /api/auth/login。
`);
  process.exit(0);
}

const getVal = (k, def) => {
  const i = ARGV.findIndex((a) => a === k || a.startsWith(k + '='));
  if (i < 0) return def;
  return ARGV[i].includes('=') ? ARGV[i].split('=')[1] : ARGV[i + 1];
};

/** 每页固定条数。用户要求固定 30。 */
const PAGE_SIZE = Math.max(1, Number(getVal('--page-size', 30)) || 30);
const SHOW_PAGES = ARGV.includes('--show-pages');
const JSON_ONLY = ARGV.includes('--json');

/* ==========================================================================
 * HTTP
 * ======================================================================== */

async function login() {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS }),
    signal: AbortSignal.timeout(10000),
  });
  const j = await r.json();
  if (!j.ok || !j.data?.token) throw new Error(`登录失败：${JSON.stringify(j)}`);
  return j.data.token;
}

/**
 * 【鉴权头】固定用 x-session-token。
 * 阶段 0 实测：Authorization: Bearer <token> 返回 AUTH_REQUIRED，
 * 只有 x-session-token 在当前网关下可用。
 */
async function apiGet(token, pq, timeoutMs = 15000) {
  const r = await fetch(`${BASE}${pq}`, {
    headers: { 'x-session-token': token },
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { status: r.status, body: await r.json() };
}

/* ==========================================================================
 * 阶段 1：取全量（按组，仅因 API 限制）
 * ======================================================================== */

/**
 * 取组列表。
 *
 * 【坑】/api/groups 也有分页，默认 size=20。实测 30 组只回 20 条，
 * 不翻页会漏掉后 10 组，且后续「总数校验」也会跟着少算而「通过」。
 * 故显式 size=100 并翻页，取不全直接终止。
 */
async function fetchAllGroupCodes(token) {
  const codes = [];
  let expected = null;
  for (let page = 1; page <= 20; page += 1) {
    const r = await apiGet(token, `/api/groups?page=${page}&size=100`);
    if (!r.body?.ok) throw new Error(`取组列表失败：${JSON.stringify(r.body)}`);
    const d = r.body.data;
    const list = Array.isArray(d) ? d : (d.items || []);
    if (expected === null) expected = Array.isArray(d) ? list.length : (Number(d.total) || list.length);
    if (list.length === 0) break;
    for (const g of list) {
      const code = String(g.code || g.groupCode || g.id || '');
      if (code) codes.push(code);
    }
    if (codes.length >= expected) break;
  }
  if (expected !== null && codes.length !== expected) {
    throw new Error(`组列表取不全：期望 ${expected} 实得 ${codes.length}`);
  }
  return codes;
}

/**
 * 取某组的全部档案。
 *
 * size 用服务端上限 100（engine.js:4023 `pageArgs(query, 20, 100)`）。
 * 实测单组最多 13 条，一次必满。但仍保留翻页以防未来某组变大：
 * 终止条件 = 已取 >= total，或本页 0 条。
 */
async function fetchGroupArchives(token, code) {
  const rows = [];
  let expected = null;
  for (let page = 1; page <= 50; page += 1) {
    const r = await apiGet(token, `/api/archives?projectId=${encodeURIComponent(code)}&page=${page}&size=100`);
    if (!r.body?.ok) throw new Error(`${code} p${page} 失败：${r.body?.errCode || r.status}`);
    const d = r.body.data;
    if (expected === null) expected = Number(d.total) || 0;
    const items = Array.isArray(d.items) ? d.items : [];
    for (const it of items) rows.push(it);
    if (rows.length >= expected) break;
    if (items.length === 0) break;
  }
  return { rows, expected: expected ?? 0 };
}

/* ==========================================================================
 * 阶段 2：全局统一分页
 * ======================================================================== */

/**
 * 把数组按固定 pageSize 切页。
 *
 * 【边界处理要点】
 *   · total=0        → 返回 []（0 页），不造空页
 *   · total < size   → 返回 1 页，该页 total 条
 *   · total = size   → 返回 1 页，恰好满
 *   · total = 2*size → 返回 2 页，两个都满（**不能多出第 3 个空页**）
 *   · 末页不足       → 该页返回余数条
 *
 * 页数用 Math.ceil(total / size)。这一步是关键：
 * 若改用「while (offset <= total)」循环，total 为 size 整数倍时会多出一页空页。
 */
function paginate(allRows, pageSize) {
  const total = allRows.length;
  const pageCount = total === 0 ? 0 : Math.ceil(total / pageSize);
  const pages = [];
  for (let i = 0; i < pageCount; i += 1) {
    const offset = i * pageSize;
    const items = allRows.slice(offset, offset + pageSize);
    pages.push({
      page: i + 1,
      offset,
      count: items.length,
      isLast: i === pageCount - 1,
      items,
    });
  }
  return { total, pageSize, pageCount, pages };
}

/* ==========================================================================
 * 主流程
 * ======================================================================== */

async function main() {
  const t0 = Date.now();

  if (!JSON_ONLY) {
    console.log('');
    console.log('档案统一分页（全局 30 条/页，只读）');
    console.log('─'.repeat(70));
    console.log(`  目标服务     ${BASE}`);
    console.log(`  每页固定     ${PAGE_SIZE} 条`);
    console.log(`  分页方式     全局统一分页（不按组切页）`);
    console.log('─'.repeat(70));
    console.log('');
  }

  // 权威总数（用于交叉校验）
  const h = await apiGet('', '/api/health').catch(() => null);
  const healthTotal = h && h.body?.ok ? (h.body.data?.archives ?? null) : null;
  if (healthTotal === null) {
    console.error('无法从 /api/health 取 archives 总数，终止。');
    return 2;
  }

  const token = await login();

  /* ---------------- 阶段 1：取数 ---------------- */
  const codes = await fetchAllGroupCodes(token);
  if (!JSON_ONLY) console.log(`  阶段 1  取数：${codes.length} 个组`);

  const allRows = [];
  const perGroupStat = [];
  for (const code of codes) {
    const { rows, expected } = await fetchGroupArchives(token, code);
    perGroupStat.push({ group: code, expected, got: rows.length });
    for (const r of rows) allRows.push(r);
  }

  const fetchMismatch = perGroupStat.filter((x) => x.got !== x.expected);
  const sumFetched = allRows.length;
  if (!JSON_ONLY) {
    console.log(`          取到 ${sumFetched} 条（权威总数 ${healthTotal}）`);
    console.log('');
  }

  /* ---------------- 阶段 2：全局分页 ---------------- */
  const pg = paginate(allRows, PAGE_SIZE);
  if (!JSON_ONLY) {
    console.log(`  阶段 2  分页：${pg.pageCount} 页（${pg.total} 条 ÷ ${PAGE_SIZE}）`);
    console.log('');
  }

  /* ---------------- 校验 ---------------- */
  const checks = {};

  // A. 取数完整性
  checks.A_fetchSumMatchesHealth = sumFetched === healthTotal;
  checks.A2_eachGroupMatchesTotal = fetchMismatch.length === 0;

  // B. 分页总数守恒：所有页条数之和 === 原始总数
  const sumPageCounts = pg.pages.reduce((a, p) => a + p.count, 0);
  checks.B_pageSumMatchesTotal = sumPageCounts === pg.total;

  // C. 每页条数正确：除末页外，每页必须恰好 PAGE_SIZE
  const nonLast = pg.pages.filter((p) => !p.isLast);
  checks.C_allPagesExceptLastFull = nonLast.every((p) => p.count === PAGE_SIZE);

  // D. 末页条数 = total - (pageCount-1)*PAGE_SIZE（且 1..PAGE_SIZE）
  let lastOk = true;
  let lastCount = 0;
  if (pg.pageCount > 0) {
    const last = pg.pages[pg.pageCount - 1];
    lastCount = last.count;
    const expectLast = pg.total - (pg.pageCount - 1) * PAGE_SIZE;
    lastOk = lastCount === expectLast && lastCount >= 1 && lastCount <= PAGE_SIZE;
  }
  checks.D_lastPageCorrect = lastOk;

  // E. 无空页
  checks.E_noEmptyPage = pg.pages.every((p) => p.count > 0);

  // F. 页数正确（防「整数倍时多一空页」）
  checks.F_pageCountCorrect = pg.pageCount === Math.ceil(pg.total / PAGE_SIZE);

  // G. 无重复无遗漏（id 集合对比）
  const ids = allRows.map((r) => r && r.id).filter(Boolean);
  const uniq = new Set(ids);
  checks.G_noDuplicateId = uniq.size === ids.length;
  checks.H_everyRowInSomePage = pg.pages.reduce((a, p) => a + p.items.length, 0) === allRows.length;

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  /* ---------------- 输出 ---------------- */
  const result = {
    base: BASE,
    pageSize: PAGE_SIZE,
    mode: 'unified-global-pagination',
    groupsFetched: codes.length,
    healthTotal,
    sumFetched,
    pageCount: pg.pageCount,
    lastPageCount: lastCount,
    elapsedSec: Number(elapsed),
    checks,
    fetchMismatch,
    pages: pg.pages.map((p) => ({
      page: p.page, offset: p.offset, count: p.count, isLast: p.isLast,
      groups: [...new Set(p.items.map((x) => x.projectId))],
    })),
    byType: (() => {
      const m = {};
      for (const r of allRows) m[r.type] = (m[r.type] || 0) + 1;
      return m;
    })(),
  };

  if (JSON_ONLY) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log('─'.repeat(70));
    console.log(' 校验结果');
    console.log('─'.repeat(70));
    const mark = (b) => (b ? '✓ 通过' : '✗ 失败');
    console.log(`  A  取数总数 == 权威总数            ${mark(checks.A_fetchSumMatchesHealth)}  (${sumFetched} vs ${healthTotal})`);
    console.log(`  A2 每组累计 == 该组 total          ${mark(checks.A2_eachGroupMatchesTotal)}${fetchMismatch.length ? `  (${fetchMismatch.length} 组不符)` : ''}`);
    console.log(`  B  各页条数之和 == 总数            ${mark(checks.B_pageSumMatchesTotal)}  (${sumPageCounts} vs ${pg.total})`);
    console.log(`  C  除末页外每页 == ${PAGE_SIZE} 条${' '.repeat(Math.max(0, 10 - String(PAGE_SIZE).length))}${mark(checks.C_allPagesExceptLastFull)}`);
    console.log(`  D  末页条数正确                    ${mark(checks.D_lastPageCorrect)}  (末页 ${lastCount} 条)`);
    console.log(`  E  无空页                          ${mark(checks.E_noEmptyPage)}`);
    console.log(`  F  页数 == ceil(总数/${PAGE_SIZE})       ${mark(checks.F_pageCountCorrect)}  (${pg.pageCount} 页)`);
    console.log(`  G  档案 id 无重复                  ${mark(checks.G_noDuplicateId)}`);
    console.log(`  H  每行都落在某页                  ${mark(checks.H_everyRowInSomePage)}`);

    console.log('');
    console.log(`  总数 ${pg.total} 条 ÷ ${PAGE_SIZE} 条/页 = ${pg.pageCount} 页`);

    if (SHOW_PAGES) {
      console.log('');
      console.log('  逐页明细');
      console.log(`    ${'页'.padStart(3)}  ${'offset'.padStart(7)}  ${'条数'.padStart(5)}  涉及组`);
      for (const p of pg.pages) {
        const gs = [...new Set(p.items.map((x) => x.projectId))];
        const gsStr = gs.length > 3 ? `${gs.slice(0, 3).join(',')} …+${gs.length - 3}` : gs.join(',');
        console.log(`    ${String(p.page).padStart(3)}  ${String(p.offset).padStart(7)}  ${String(p.count).padStart(5)}  ${gsStr}`);
      }
    } else {
      // 没开 --show-pages 时也至少给出首/末页，便于确认边界
      if (pg.pageCount > 0) {
        const first = pg.pages[0];
        const last = pg.pages[pg.pageCount - 1];
        console.log(`    首页 第1页：${first.count} 条`);
        if (pg.pageCount > 1) console.log(`    末页 第${last.page}页：${last.count} 条`);
        else console.log('    末页 即首页（总数不足一页）');
      }
    }

    console.log('');
    console.log('  按类型分布');
    for (const [t, n] of Object.entries(result.byType).sort((a, b) => b[1] - a[1])) {
      console.log(`    ${t.padEnd(20)} ${String(n).padStart(4)}`);
    }
    console.log('');
    console.log(`  耗时         ${elapsed}s`);
    console.log('');
  }

  const allOk = Object.values(checks).every(Boolean);
  return allOk ? 0 : 1;
}

main()
  .then((c) => process.exit(c))
  .catch((e) => {
    console.error(`脚本异常：${e?.stack || e}`);
    process.exit(2);
  });
