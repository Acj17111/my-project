#!/usr/bin/env node
/**
 * scripts/archive_pagination_guard_20261210.mjs · 档案全量分页（含截断保护）
 *
 * ============================================================================
 * 一、这个脚本解决什么问题
 * ============================================================================
 * 前一版 archive_unified_pagination_20261210.mjs 已经用 size=100 翻页取数，
 * 理论上能取满任意条数。但它有两个**真实的防护缺口**：
 *
 *   缺口 1：翻页循环有硬上限（page <= 50），单组超过 50×100=5000 条时
 *           循环静默退出，**不报错、不提示**，只留下一个少算的总数。
 *           后续「总数校验」会拿这个少算的数去比对 health，报一个
 *           莫名其妙的「275 vs 275」看似通过或看似失败，无法定位真因。
 *
 *   缺口 2：翻页时没有按 id 去重。若服务端分页边界错位（例如第 2 页
 *           重复返回了第 1 页的末尾几条），会重复累加，条数虚高，
 *           而「有重复」这件事要等到最后的 id 查重才暴露，位置不对。
 *
 * 本脚本在原实现基础上补三个保护，其余行为（全局 30 条/页分页）不变。
 *
 * ============================================================================
 * 二、截断阈值与行为（核心改动）
 * ============================================================================
 *
 *   阈值：单组 total > MAX_PER_GROUP（默认 5000 = 50 页 × 100 条）
 *
 *   触发截断时：
 *     ① **保留已取到的前 N 条**（不丢弃已成功的部分）
 *     ② **立即停止该组翻页**，避免无效请求
 *     ③ **不再重复处理**该组剩余数据（因为无法保证取全，
 *        宁可明确报告「该组不完整」而不是混进全量结果假装完整）
 *     ④ **记录到 truncatedGroups**，最终汇总里单独列出
 *     ⑤ **退出码置 1**，让调用方知道结果不完整
 *
 *   为什么是「停止 + 报告」而不是「继续硬取」：
 *     50 页已是 5000 条。超过这个量级说明数据异常（正常单组 9~13 条），
 *     继续翻页可能打挂服务，且取出 10 万条也超出「档案浏览」这个场景的
 *     合理范围。此时人应该介入查为什么这个组有这么多档案。
 *
 *   为什么保留前 N 条而不是全部丢弃：
 *     已取到的部分是有效数据，全丢会让人误以为「这个组是空的」。
 *     保留 + 明确标记 truncated=true，语义最准确。
 *
 * ============================================================================
 * 三、其他两个保护
 * ============================================================================
 *   保护 2：按 id 去重。同一次翻页中如果出现重复 id，只保留第一次，
 *           并把重复次数记入 duplicateInGroup。这能第一时间发现分页错位。
 *
 *   保护 3：每页条数异常检测。若某页返回条数 > size，说明服务端钳制失效，
 *           记录下来（不影响流程，但要让人知道）。
 *
 * ============================================================================
 * 四、用法
 * ============================================================================
 *   node scripts/archive_pagination_guard_20261210.mjs
 *   node scripts/archive_pagination_guard_20261210.mjs --max-per-group 1000
 *   node scripts/archive_pagination_guard_20261210.mjs --simulate-truncate PG-001
 *   node scripts/archive_pagination_guard_20261210.mjs --json
 *
 * --simulate-truncate <code>
 *   把指定组的阈值临时降到 (该组实际条数 - 2)，用于在不造数据的前提下
 *   真实触发一次截断，验证截断逻辑本身是否正确。这是**自测开关**，
 *   只在本地比较用，不改变任何服务端数据。
 *
 * 退出码：0 完整无截断 / 1 存在截断或校验失败 / 2 无法开始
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
const KNOWN = new Set(['--max-per-group', '--page-size', '--simulate-truncate', '--json', '--help']);
{
  const bad = [];
  const takesValue = new Set(['--max-per-group', '--page-size', '--simulate-truncate']);
  for (let i = 0; i < ARGV.length; i += 1) {
    const a = ARGV[i];
    if (!a.startsWith('-')) continue;
    const bare = a.split('=')[0];
    if (!KNOWN.has(bare)) { bad.push(a); continue; }
    if (takesValue.has(bare) && !a.includes('=')) i += 1;
  }
  if (bad.length) {
    console.error(`未知参数：${bad.join('、')}`);
    console.error(`可用：${[...KNOWN].join(' ')}`);
    process.exit(2);
  }
}

if (ARGV.includes('--help')) {
  console.log(`
用法：node scripts/archive_pagination_guard_20261210.mjs [选项]

  --max-per-group <n>        单组条数上限，超过即截断，默认 5000
  --page-size <n>            全局分页每页条数，默认 30
  --simulate-truncate <code> 自测：把该组阈值降到「实际条数-2」以触发截断
  --json                     只输出 JSON

只读：仅发 GET /api/archives、GET /api/groups、POST /api/auth/login。
`);
  process.exit(0);
}

const getVal = (k, def) => {
  const i = ARGV.findIndex((a) => a === k || a.startsWith(k + '='));
  if (i < 0) return def;
  return ARGV[i].includes('=') ? ARGV[i].split('=')[1] : ARGV[i + 1];
};

/** 单组条数上限：超过即截断。50 页 × 100 条 = 5000。 */
const MAX_PER_GROUP = Math.max(1, Number(getVal('--max-per-group', 5000)) || 5000);
const PAGE_SIZE = Math.max(1, Number(getVal('--page-size', 30)) || 30);
const SIMULATE = getVal('--simulate-truncate', null);
const JSON_ONLY = ARGV.includes('--json');

/** 服务端单页上限（engine.js:4023 pageArgs(query, 20, 100)）。 */
const SERVER_PAGE_MAX = 100;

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

async function apiGet(token, pq, timeoutMs = 15000) {
  const r = await fetch(`${BASE}${pq}`, {
    headers: { 'x-session-token': token },
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { status: r.status, body: await r.json() };
}

/* ==========================================================================
 * 取组列表
 * ======================================================================== */

/**
 * 【坑】/api/groups 也有分页，默认 size=20。30 组只回 20 条。
 * 不显式翻页会漏掉后 10 组，且总数校验也跟着少算。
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

/* ==========================================================================
 * 取某组全部档案（含三重保护）
 * ======================================================================== */

/**
 * @param {string} token
 * @param {string} code  组号
 * @param {number} limit 该组的条数上限（超限即截断）
 * @returns {{
 *   rows: object[], expected: number, fetched: number,
 *   truncated: boolean, truncateReason: string|null,
 *   duplicateIds: number, oversizedPages: number[], pagesUsed: number
 * }}
 */
async function fetchGroupArchives(token, code, limit) {
  const rows = [];
  const seenIds = new Set();
  let expected = null;
  let duplicateIds = 0;
  const oversizedPages = [];
  let pagesUsed = 0;
  let truncated = false;
  let truncateReason = null;

  const maxPages = Math.ceil(limit / SERVER_PAGE_MAX) + 1;   // 留 1 页余量以便发现超限

  for (let page = 1; page <= maxPages; page += 1) {
    const r = await apiGet(
      token,
      `/api/archives?projectId=${encodeURIComponent(code)}&page=${page}&size=${SERVER_PAGE_MAX}`,
    );
    if (!r.body?.ok) throw new Error(`${code} p${page} 失败：${r.body?.errCode || r.status}`);
    pagesUsed = page;

    const d = r.body.data;
    if (expected === null) expected = Number(d.total) || 0;
    const items = Array.isArray(d.items) ? d.items : [];

    // 保护 3：单页条数超过服务端上限 → 记录（不改流程）
    if (items.length > SERVER_PAGE_MAX) oversizedPages.push({ page, count: items.length });

    // 【保护 1：截断判定】在累加之前判断，保证「保留前 limit 条」语义精确
    if (rows.length + items.length > limit) {
      // 【为什么不用「只扫前 remain 条」】
      // 曾这么写：`for (i < remain)` 只取本页前 remain 条。
      // 但若这 remain 条里有重复（分页错位时很常见，重复项通常就在页首），
      // 跳过之后名额没用满，最终只收到 limit-dup 条，比预期少——
      // 自测时上限 12 只收到 10 条就是这么来的。
      // 现改为「扫完本页，直到名额用满」，能吃掉重复后继续填补，语义更符合直觉。
      for (const it of items) {
        if (rows.length >= limit) break;                    // 名额用满即停
        if (it && it.id && seenIds.has(it.id)) { duplicateIds += 1; continue; }
        if (it && it.id) seenIds.add(it.id);
        rows.push(it);
      }
      truncated = true;
      truncateReason = `该组 total=${expected}，超过上限 ${limit}，已保留前 ${rows.length} 条并停止翻页`;
      break;                                          // 停止，不再处理剩余数据
    }

    // 【保护 2：id 去重】同页内重复只保留第一次
    for (const it of items) {
      if (it && it.id && seenIds.has(it.id)) { duplicateIds += 1; continue; }
      if (it && it.id) seenIds.add(it.id);
      rows.push(it);
    }

    if (rows.length >= expected) break;   // 已取满
    if (items.length === 0) break;        // 空页兜底
  }

  // 未触发显式截断，但循环用尽仍未取满 → 也是截断（页数上限导致）
  if (!truncated && expected !== null && rows.length < expected) {
    truncated = true;
    truncateReason = `翻页用尽（${pagesUsed} 页）仍未取满：${rows.length}/${expected}`;
  }

  return {
    rows, expected: expected ?? 0, fetched: rows.length,
    truncated, truncateReason, duplicateIds, oversizedPages, pagesUsed,
  };
}

/* ==========================================================================
 * 全局统一分页
 * ======================================================================== */

/**
 * 页数用 Math.ceil。若用 while (offset <= total)，total 为 pageSize 整数倍时
 * 会多出一个空页。
 */
function paginate(allRows, pageSize) {
  const total = allRows.length;
  const pageCount = total === 0 ? 0 : Math.ceil(total / pageSize);
  const pages = [];
  for (let i = 0; i < pageCount; i += 1) {
    const offset = i * pageSize;
    const items = allRows.slice(offset, offset + pageSize);
    pages.push({ page: i + 1, offset, count: items.length, isLast: i === pageCount - 1, items });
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
    console.log('档案全量分页（含截断保护，只读）');
    console.log('─'.repeat(72));
    console.log(`  目标服务     ${BASE}`);
    console.log(`  单组上限     ${MAX_PER_GROUP} 条（超过即截断）`);
    console.log(`  每页固定     ${PAGE_SIZE} 条`);
    console.log(`  取数单页     ${SERVER_PAGE_MAX} 条（服务端上限）`);
    if (SIMULATE) console.log(`  自测模式     对 ${SIMULATE} 触发截断`);
    console.log('─'.repeat(72));
    console.log('');
  }

  const h = await apiGet('', '/api/health').catch(() => null);
  const healthTotal = h && h.body?.ok ? (h.body.data?.archives ?? null) : null;
  if (healthTotal === null) {
    console.error('无法从 /api/health 取 archives 总数，终止。');
    return 2;
  }

  const token = await login();
  const codes = await fetchAllGroupCodes(token);

  // 自测模式：先探一次目标组的实际条数，再把阈值降到「实际-2」
  let simCode = null;
  let simLimit = null;
  if (SIMULATE) {
    const probe = await apiGet(token, `/api/archives?projectId=${encodeURIComponent(SIMULATE)}&page=1&size=1`);
    if (!probe.body?.ok) {
      console.error(`自测目标组 ${SIMULATE} 不可访问，终止。`);
      return 2;
    }
    const realTotal = Number(probe.body.data.total) || 0;
    if (realTotal < 3) {
      console.error(`自测目标组 ${SIMULATE} 仅 ${realTotal} 条，不足以演示截断（需 >= 3）。`);
      return 2;
    }
    simCode = SIMULATE;
    simLimit = realTotal - 2;
    if (!JSON_ONLY) {
      console.log(`  自测：${SIMULATE} 实际 ${realTotal} 条，临时阈值 ${simLimit} 条\n`);
    }
  }

  const allRows = [];
  const perGroup = [];
  const truncatedGroups = [];
  let totalDuplicates = 0;
  const oversizedAll = [];

  for (const code of codes) {
    const limit = (simCode && code === simCode) ? simLimit : MAX_PER_GROUP;
    const st = await fetchGroupArchives(token, code, limit);

    for (const r of st.rows) allRows.push(r);
    totalDuplicates += st.duplicateIds;
    for (const o of st.oversizedPages) oversizedAll.push({ group: code, ...o });

    perGroup.push({
      group: code,
      expected: st.expected,
      fetched: st.fetched,
      truncated: st.truncated,
      reason: st.truncateReason,
      duplicates: st.duplicateIds,
      pages: st.pagesUsed,
    });
    if (st.truncated) {
      truncatedGroups.push({ group: code, expected: st.expected, fetched: st.fetched, reason: st.truncateReason });
    }
  }

  const pg = paginate(allRows, PAGE_SIZE);
  const sumFetched = allRows.length;

  /* ---------------- 校验 ---------------- */
  const checks = {};
  const effectiveExpected = healthTotal - truncatedGroups.reduce((a, t) => a + (t.expected - t.fetched), 0);

  checks.A_noTruncation = truncatedGroups.length === 0;
  // 有截断时，只要求「取到的 + 被截掉的 = 总期望」
  checks.B_sumAccountsForTruncation = sumFetched === effectiveExpected;
  checks.C_pageSumMatchesFetched = pg.pages.reduce((a, p) => a + p.count, 0) === pg.total;
  checks.D_allPagesExceptLastFull = pg.pages.filter((p) => !p.isLast).every((p) => p.count === PAGE_SIZE);
  checks.E_noEmptyPage = pg.pages.every((p) => p.count > 0);
  checks.F_pageCountCorrect = pg.pageCount === Math.ceil(pg.total / PAGE_SIZE);
  checks.G_noDuplicateId = totalDuplicates === 0
    && new Set(allRows.map((r) => r && r.id).filter(Boolean)).size === allRows.length;
  checks.H_noOversizedPage = oversizedAll.length === 0;

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  const result = {
    base: BASE,
    maxPerGroup: MAX_PER_GROUP,
    pageSize: PAGE_SIZE,
    serverPageMax: SERVER_PAGE_MAX,
    healthTotal,
    sumFetched,
    pageCount: pg.pageCount,
    elapsedSec: Number(elapsed),
    simulate: simCode ? { group: simCode, limit: simLimit } : null,
    checks,
    truncatedGroups,
    oversizedPages: oversizedAll,
    perGroup,
  };

  if (JSON_ONLY) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log('─'.repeat(72));
    console.log(' 校验结果');
    console.log('─'.repeat(72));
    const mark = (b) => (b ? '✓ 通过' : '✗ 失败');
    console.log(`  A  无截断                          ${mark(checks.A_noTruncation)}${truncatedGroups.length ? `  (${truncatedGroups.length} 组被截断)` : ''}`);
    console.log(`  B  取数+截断缺口 == 总期望         ${mark(checks.B_sumAccountsForTruncation)}  (${sumFetched} + 缺口 vs ${healthTotal})`);
    console.log(`  C  各页之和 == 已取条数            ${mark(checks.C_pageSumMatchesFetched)}`);
    console.log(`  D  除末页外每页 == ${PAGE_SIZE} 条${' '.repeat(Math.max(0, 10 - String(PAGE_SIZE).length))}${mark(checks.D_allPagesExceptLastFull)}`);
    console.log(`  E  无空页                          ${mark(checks.E_noEmptyPage)}`);
    console.log(`  F  页数正确                        ${mark(checks.F_pageCountCorrect)}  (${pg.pageCount} 页)`);
    console.log(`  G  id 无重复                       ${mark(checks.G_noDuplicateId)}${totalDuplicates ? `  (${totalDuplicates} 次重复)` : ''}`);
    console.log(`  H  无超限单页                      ${mark(checks.H_noOversizedPage)}`);

    if (truncatedGroups.length) {
      console.log('');
      console.log('  ⚠ 被截断的组');
      for (const t of truncatedGroups) {
        console.log(`    · ${t.group}：${t.reason}`);
      }
      console.log('    说明：这些组只保留前若干条，剩余数据未处理。');
      console.log('          若属预期，可调大 --max-per-group 重跑；若非预期，说明数据异常需人工核查。');
    }

    console.log('');
    console.log(`  取到 ${sumFetched} 条 ÷ ${PAGE_SIZE} 条/页 = ${pg.pageCount} 页`);

    // 只列出非 9 条的组，避免 30 行刷屏
    const odd = perGroup.filter((p) => p.fetched !== 9 || p.truncated || p.duplicates);
    if (odd.length) {
      console.log('');
      console.log('  非标准组（条数非 9，或有截断/重复）');
      console.log(`    ${'组'.padEnd(10)}${'total'.padStart(6)}${'实取'.padStart(6)}${'页'.padStart(4)}  备注`);
      for (const p of odd) {
        const note = p.truncated ? '截断' : (p.duplicates ? `重复${p.duplicates}` : '');
        console.log(`    ${p.group.padEnd(10)}${String(p.expected).padStart(6)}${String(p.fetched).padStart(6)}${String(p.pages).padStart(4)}  ${note}`);
      }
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
