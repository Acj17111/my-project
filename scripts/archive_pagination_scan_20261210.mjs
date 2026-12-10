#!/usr/bin/env node
/**
 * scripts/archive_pagination_scan_20261210.mjs · 档案全量分页遍历（只读）
 *
 * ============================================================================
 * 一、为什么要写这个脚本
 * ============================================================================
 * 阶段 0 契约核实发现两个容易踩坑的点：
 *
 *   ① GET /api/archives 必须带 projectId —— 单次请求只能查一个组。
 *      想拿全量必须遍历 30 个组，无法一次拉完。
 *
 *   ② 默认 size=20，上限 100（engine.js:4023 `pageArgs(query, 20, 100)`）。
 *      不传 size 时单组若超过 20 条会被静默截断 —— 且 total 仍是全量，
 *      极易把「截断」误认为「数据丢了」。
 *
 * 所以本脚本用「组循环 × 页循环」两层遍历，并做三重校验：
 *   校验 A  每组翻页拿到的条数之和 === 该组的 total
 *   校验 B  所有组条数之和 === 健康检查返回的 archives 总数
 *   校验 C  档案 id 全局唯一（无重复）
 *
 * ============================================================================
 * 二、每页条数与终止条件
 * ============================================================================
 *   PAGE_SIZE = 30（按用户要求）
 *
 *   但实测单组最多 13 条（PG-001），30 条/页对单组恒为 1 页。
 *   为了让分页逻辑在「未来某组超过 30 条」时也正确，仍实现完整翻页：
 *
 *   终止条件（三个，任一满足即停）：
 *     ① 已取条数 >= 该组 total
 *     ② 本页返回 0 条（防 total 与实际不一致时死循环）
 *     ③ 页号超过安全上限（防异常情况下无限翻页）
 *
 *   最后一页不足 PAGE_SIZE：靠条件 ① 自然结束，不特殊处理 ——
 *   因为「取满 total」比「本页不满 30 就停」更可靠（后者在 total 有误差时会少取）。
 *
 * ============================================================================
 * 三、用法
 * ============================================================================
 *   node scripts/archive_pagination_scan_20261210.mjs
 *   node scripts/archive_pagination_scan_20261210.mjs --verbose
 *   node scripts/archive_pagination_scan_20261210.mjs --page-size 30 --json
 *
 * 退出码：0 全部校验通过 / 1 存在校验失败 / 2 无法开始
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
const KNOWN = new Set(['--page-size', '--verbose', '--json', '--help']);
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
用法：node scripts/archive_pagination_scan_20261210.mjs [选项]

  --page-size <n>   每页条数，默认 30（上限 100，超过会被服务端钳制）
  --verbose         逐页打印翻页过程
  --json            只输出 JSON 结果（便于管道处理）

只读：仅发 GET /api/archives 与 POST /api/auth/login。
`);
  process.exit(0);
}

const getVal = (k, def) => {
  const i = ARGV.findIndex((a) => a === k || a.startsWith(k + '='));
  if (i < 0) return def;
  return ARGV[i].includes('=') ? ARGV[i].split('=')[1] : ARGV[i + 1];
};

// 服务端上限 100（engine.js:4023）。超过会被静默钳制到 100，
// 所以这里主动拦住，避免「以为自己要了 200 实际只拿到 100」。
const PAGE_SIZE = Math.min(Number(getVal('--page-size', 30)) || 30, 100);
const VERBOSE = ARGV.includes('--verbose');
const JSON_ONLY = ARGV.includes('--json');

// 翻页安全上限：单组条数 / PAGE_SIZE 再留余量。
// 存在是为防「total 报错导致 page 一直加」把服务打挂。
const MAX_PAGES_PER_GROUP = 50;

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
 * 发一个 GET 并解析 JSON。
 *
 * 【为什么用 x-session-token 而不是 Authorization: Bearer】
 * 阶段 0 实测：Authorization: Bearer <token> 会返回 AUTH_REQUIRED，
 * x-session-token 才通。shared/auth.js:60 支持多种 header，
 * 顺序为 authorization → x-session-token → ...，但实际只有后者在当前
 * 网关下可用。这里固定用已验证可用的那个。
 */
async function apiGet(token, pathAndQuery, timeoutMs = 15000) {
  const r = await fetch(`${BASE}${pathAndQuery}`, {
    headers: { 'x-session-token': token },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const j = await r.json();
  return { status: r.status, body: j };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ==========================================================================
 * 主流程
 * ======================================================================== */

async function main() {
  const t0 = Date.now();

  if (!JSON_ONLY) {
    console.log('');
    console.log('档案全量分页遍历（只读）');
    console.log('─'.repeat(70));
    console.log(`  目标服务     ${BASE}`);
    console.log(`  每页条数     ${PAGE_SIZE}`);
    console.log(`  遍历方式     30 组 × 逐页`);
    console.log('─'.repeat(70));
    console.log('');
  }

  // ---- 0. 健康检查，拿权威总数作为校验基准 ----
  const health = await apiGet('', '/api/health').catch(() => null);
  let healthTotal = null;
  if (health && health.body?.ok) {
    healthTotal = health.body.data?.archives ?? null;
  }
  if (healthTotal === null) {
    console.error('无法从 /api/health 取得 archives 总数，终止。');
    return 2;
  }
  if (!JSON_ONLY) console.log(`  健康检查     archives 总数 = ${healthTotal}\n`);

  // ---- 1. 登录 ----
  const token = await login();
  if (!JSON_ONLY) console.log('  登录成功\n');

  // ---- 2. 拿组列表（不硬编码 PG-001~030，避免组数变化后漏查）----
  //
  // 【踩过的坑】/api/groups 同样有分页，且默认 size=20。
  // 实测 30 组只返回 20 条 —— 若不显式要 size 并翻页，会漏掉后 10 组，
  // 最终条数会少算，但脚本会误以为「校验通过」。
  // 修法：显式 size=100 并循环翻页，直到取满 total。
  const groups = [];
  {
    const GROUPS_PAGE = 100;
    let page = 1;
    let expected = null;
    let got = 0;
    while (page <= 20) {
      const r = await apiGet(token, `/api/groups?page=${page}&size=${GROUPS_PAGE}`);
      if (!r.body?.ok) {
        console.error(`取组列表失败：${JSON.stringify(r.body)}`);
        return 2;
      }
      const d = r.body.data;
      const list = Array.isArray(d) ? d : (d.items || d.list || []);
      if (expected === null) expected = Array.isArray(d) ? list.length : (Number(d.total) || list.length);
      if (list.length === 0) break;
      for (const g of list) {
        const code = String(g.code || g.groupCode || g.id || '');
        if (code) groups.push(code);
      }
      got = groups.length;
      if (got >= expected) break;
      page += 1;
    }
    if (expected !== null && got !== expected) {
      console.error(`组列表取不全：期望 ${expected} 实得 ${got}，终止以免漏查。`);
      return 2;
    }
  }
  if (groups.length === 0) {
    console.error('组列表为空，终止。');
    return 2;
  }
  if (!JSON_ONLY) console.log(`  组数         ${groups.length}（${groups[0]} … ${groups[groups.length - 1]}）\n`);

  // ---- 3. 双层遍历：组 × 页 ----
  const allRows = [];
  const perGroup = [];
  const failures = [];
  const seenIds = new Map();   // id → 出现次数，用于查重
  let totalPages = 0;

  for (const g of groups) {
    let page = 1;
    let got = 0;
    let expected = null;
    let pagesThisGroup = 0;

    while (page <= MAX_PAGES_PER_GROUP) {
      const qs = `/api/archives?projectId=${encodeURIComponent(g)}&page=${page}&size=${PAGE_SIZE}`;
      const r = await apiGet(token, qs);
      totalPages += 1;
      pagesThisGroup += 1;

      if (!r.body?.ok) {
        failures.push({ group: g, page, reason: r.body?.errCode || `HTTP ${r.status}` });
        break;
      }

      const d = r.body.data;
      if (expected === null) expected = Number(d.total) || 0;
      const items = Array.isArray(d.items) ? d.items : [];

      for (const it of items) {
        got += 1;
        if (it && it.id) {
          seenIds.set(it.id, (seenIds.get(it.id) || 0) + 1);
        }
        allRows.push({ group: g, page, ...it });
      }

      if (VERBOSE && !JSON_ONLY) {
        console.log(`    ${g} p${page}: 返回 ${items.length} 条（累计 ${got}/${expected}）`);
      }

      // 终止条件 ①：已取满 total
      if (got >= expected) break;
      // 终止条件 ②：本页空 → 防 total 偏高时死循环
      if (items.length === 0) {
        failures.push({ group: g, page, reason: `本页 0 条但累计 ${got}/${expected} 未达 total` });
        break;
      }
      // 终止条件 ③：本页不足 PAGE_SIZE 且已达 total 之外的情况
      //   —— 不在此处 break。若 items < PAGE_SIZE 但 got < expected，
      //      说明 total 与实际不符，由条件 ② 在下一页兜住。
      page += 1;
    }

    if (page > MAX_PAGES_PER_GROUP) {
      failures.push({ group: g, page: MAX_PAGES_PER_GROUP, reason: '超过安全页数上限' });
    }

    perGroup.push({ group: g, expected: expected ?? 0, got, pages: pagesThisGroup });
  }

  /* ========================================================================
   * 4. 三重校验
   * ====================================================================== */

  // 校验 A：每组「翻页累计」是否等于「该组 total」
  const mismatchA = perGroup.filter((x) => x.got !== x.expected);

  // 校验 B：整体求和是否等于健康检查的 archives 总数
  const sumGot = perGroup.reduce((a, b) => a + b.got, 0);
  const checkB = sumGot === healthTotal;

  // 校验 C：id 是否有重复
  const dupIds = [...seenIds.entries()].filter(([, n]) => n > 1);

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  /* ========================================================================
   * 5. 输出
   * ====================================================================== */

  const result = {
    base: BASE,
    pageSize: PAGE_SIZE,
    groups: groups.length,
    pagesFetched: totalPages,
    healthTotal,
    sumGot,
    elapsedSec: Number(elapsed),
    checks: {
      A_perGroupMatchesTotal: mismatchA.length === 0,
      B_sumMatchesHealth: checkB,
      C_noDuplicateIds: dupIds.length === 0,
    },
    failures,
    perGroup,
    duplicateIds: dupIds.slice(0, 20).map(([id, n]) => ({ id, count: n })),
    // 按类型汇总
    byType: (() => {
      const m = {};
      for (const r of allRows) m[r.type] = (m[r.type] || 0) + 1;
      return m;
    })(),
    sample: allRows.slice(0, 3).map((r) => ({
      id: r.id, group: r.group, type: r.type, title: r.title, amount: r.amount,
    })),
  };

  if (JSON_ONLY) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log('');
    console.log('─'.repeat(70));
    console.log(' 遍历汇总');
    console.log('─'.repeat(70));
    console.log(`  组数           ${groups.length}`);
    console.log(`  请求页数       ${totalPages}`);
    console.log(`  取到条数       ${sumGot}`);
    console.log(`  权威总数       ${healthTotal}`);
    console.log(`  耗时           ${elapsed}s`);
    console.log('');
    console.log('  三重校验');
    console.log(`    A 每组累计 == 该组 total      ${result.checks.A_perGroupMatchesTotal ? '✓ 通过' : `✗ 失败（${mismatchA.length} 组不符）`}`);
    console.log(`    B 总和 == 健康检查总数        ${checkB ? '✓ 通过' : `✗ 失败（${sumGot} vs ${healthTotal}）`}`);
    console.log(`    C 档案 id 无重复              ${dupIds.length === 0 ? '✓ 通过' : `✗ 失败（${dupIds.length} 个重复）`}`);
    if (failures.length) {
      console.log('');
      console.log(`  翻页失败       ${failures.length} 处`);
      for (const f of failures.slice(0, 10)) console.log(`    · ${f.group} p${f.page}: ${f.reason}`);
    }
    if (mismatchA.length) {
      console.log('');
      console.log('  条数不符的组');
      for (const m of mismatchA) console.log(`    · ${m.group}  期望 ${m.expected} 实得 ${m.got}`);
    }

    console.log('');
    console.log('  按类型分布');
    for (const [t, n] of Object.entries(result.byType).sort((a, b) => b[1] - a[1])) {
      console.log(`    ${t.padEnd(20)} ${String(n).padStart(4)}`);
    }

    console.log('');
    console.log('  每组明细');
    console.log(`    ${'组'.padEnd(10)}${'期望'.padStart(6)}${'实得'.padStart(6)}${'页数'.padStart(6)}`);
    for (const p of perGroup) {
      const mark = p.got === p.expected ? '' : '  ← 不符';
      console.log(`    ${p.group.padEnd(10)}${String(p.expected).padStart(6)}${String(p.got).padStart(6)}${String(p.pages).padStart(6)}${mark}`);
    }
    console.log('');
  }

  const allOk = result.checks.A_perGroupMatchesTotal
    && result.checks.B_sumMatchesHealth
    && result.checks.C_noDuplicateIds
    && failures.length === 0;
  return allOk ? 0 : 1;
}

main()
  .then((c) => process.exit(c))
  .catch((e) => {
    console.error(`脚本异常：${e?.stack || e}`);
    process.exit(2);
  });
