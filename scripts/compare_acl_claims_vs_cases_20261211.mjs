#!/usr/bin/env node
/**
 * scripts/compare_acl_claims_vs_cases_20261211.mjs · 文档断言 vs 实测案例 的覆盖比对
 *
 * ============================================================================
 * 一、这个脚本回答什么问题
 * ============================================================================
 * 「文档里断言了 621 条权限结论，但只有 13 条被真的发请求验证过。
 *   剩下的 608 条里，有哪些是**能验证却没验证**的？」
 *
 * 它不做判定，只做**集合比对**：
 *   左边 = extract_acl_claims 提取出的断言（按端点聚合）
 *   右边 = acl_claim_cases 里已实测的案例（按端点聚合）
 *   差值 = 缺口
 *
 * ============================================================================
 * 二、必须先说清的结构性事实
 * ============================================================================
 * 621 条 ASSERT 里，**只有约 132 条含具体 /api/ 路径**。
 * 其余约 489 条是「角色 + 结果」但不指名端点：
 *   「| 写 acceptance | 仅 ADMIN |」← 说的是某种档案类型的写权限，不带 URL
 *
 * 这类断言**无法按端点聚合**，但它们并非不可验证 —— 只是验证时要用
 * 端点 + 参数才成立（例如写 acceptance 要打 POST /api/archives）。
 *
 * 所以本脚本把断言分成两组，**两组都报**：
 *   端点组（可定位）   → 直接按端点比对覆盖
 *   非端点组（不可定位）→ 单独统计，并列出高频主题词，供人工映射
 *
 * 【为什么不硬猜】把「仅 ADMIN 可写 acceptance」硬映射到某个端点需要业务判断。
 * 猜错会产生「看起来覆盖了其实没测」的假象 —— 正是 M-1 要防的那类错误。
 * 所以本脚本**只报告、不映射**。
 *
 * ============================================================================
 * 三、端点归一化（比对前必须做）
 * ============================================================================
 * 文档写法五花八门，不归一化会对不上：
 *   /api/v2/budget/window/{code}/estimate     文档用 {code}
 *   /api/v2/budget/window/{projectId}/estimate 案例表用 {projectId}
 *   /api/archives/{id}                        案例表用 {bookId}
 *   /api/groups/PG-006/members                文档里可能是具体值
 *
 * 归一化规则：把所有 `{xxx}` / `:xxx` / 具体的 PG-001 / bb-xxx-1 之类的
 * 路径参数，统一替换成占位符 `{p}`。
 *
 * 【为什么统一成一个 {p} 而不是保留 {id}/{code}】因为文档与案例表用的名字本来就不一致
 * （{code} vs {projectId} 指同一个位置），保留原名字会漏配。
 * 代价是 /api/archives/{p} 与 /api/archives/{p}/files 要区分靠**段数**，靠这个不冲突。
 *
 * ============================================================================
 * 四、退出码
 * ============================================================================
 *   0  正常完成（缺口多少都不是"失败" —— 缺口是待办，不是错误）
 *   2  脚本自身失败
 * 本脚本**不因缺口而返回 1**：缺口本来就会有，返回 1 会让 CI 天天红，
 * 最后没人看。要卡阈值请用 --max-gap=N 显式指定。
 *
 * 用法：
 *   node scripts/compare_acl_claims_vs_cases_20261211.mjs
 *   node scripts/compare_acl_claims_vs_cases_20261211.mjs --json
 *   node scripts/compare_acl_claims_vs_cases_20261211.mjs --gap-only   # 只看缺口
 *   node scripts/compare_acl_claims_vs_cases_20261211.mjs --max-gap=500 # 超阈值才返回 1
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const EXIT_OK = 0;
const EXIT_MISMATCH = 1;
const EXIT_UNEXPECTED = 2;

/**
 * 文档里的端点提取（宽松：允许 {x}、:x、具体值）。
 *
 * 【字符类里必须有 `\/`】第一版漏了斜杠，正则只能匹配到第一段：
 *   'GET /api/v2/budget/window/{projectId}/estimate'.match(RE)
 *     → ['/api/v2']            ← 错误
 *   加上 `\/` 之后 → ['/api/v2/budget/window/{projectId}/estimate']
 * 症状很隐蔽：所有端点都被归并成 /api/v2、/api/groups 这种前缀，
 * 比对结果看起来"有 3 个已交叉验证"，实际是错误聚合。
 */
const ENDPOINT_RE = /\/api\/[A-Za-z0-9_{}:\-$./]*/g;

/**
 * 归一化端点路径，让它能跨来源比对。
 *
 * @param {string} raw 原始路径
 * @returns {string} 归一后的路径，形如 `/api/archives/{p}`
 */
export function normalizeEndpoint(raw) {
  let p = String(raw).trim();
  // 去掉开头的标点（markdown 反引号、括号、引号）
  //
  // 【开头也要清】实测 `normalizeEndpoint('`/api/archives/{id}`')` 得到
  // '`/api/archives/{p}' —— 首个反引号留着、尾部反引号被清掉了，两端不对称。
  // 单测「第2组 · 结尾的 } 是占位符闭合」抓到的。
  p = p.replace(/^[`'"([{<（【]+/, '');
  // 去掉 query 与 fragment
  p = p.split('?')[0].split('#')[0];
  // 去掉尾部标点（markdown 里常见 ` / ) / , 结尾）
  //
  // 【`}` 不能无条件删】第一版写成 /[`.,;:)\]}]+$/ 把 `}` 也当标点，
  // 于是 `/api/archives/{id}` → `/api/archives/{id`（丢了闭合括号），
  // 在报告里表现为一个奇怪的端点名。
  // 正确处理：先删掉非 `}` 的标点，再看 `}` 是否属于一个配平的 `{...}`。
  p = p.replace(/[`.,;:)\]]+$/, '');
  // 只有在不构成 `{xxx}` 收尾时才把落单的 `}` 当标点删掉
  if (/\}$/.test(p) && !/\{[^{}]*\}$/.test(p)) p = p.replace(/\}+$/, '');
  // 花括号参数：{id} {code} {projectId} {bookId}
  p = p.replace(/\{[^}]*\}/g, '{p}');
  // 冒号参数：:id :code
  p = p.replace(/:[A-Za-z_][A-Za-z0-9_]*/g, '{p}');
  // 具体值：PG-001、PG-001-1、bb-PG-001-eng_budget-2、纯数字段
  p = p.replace(/\/(?:PG|pg)-\d+(?:-\d+)?(?=\/|$)/g, '/{p}');
  p = p.replace(/\/bb-[A-Za-z0-9_-]+(?=\/|$)/g, '/{p}');
  p = p.replace(/\/\d+(?=\/|$)/g, '/{p}');
  // 连续斜杠收敛、去尾斜杠
  p = p.replace(/\/{2,}/g, '/').replace(/\/$/, '');
  return p;
}

/** 从一行文本里抽出所有端点并归一化（去重） */
export function endpointsIn(text) {
  const found = String(text).match(ENDPOINT_RE) || [];
  const out = new Set();
  for (const raw of found) {
    const n = normalizeEndpoint(raw);
    // 至少要有个像样的最后一段，避免 /api/ 这种
    if (/^\/api\/[A-Za-z0-9_{p}-]+/.test(n)) out.add(n);
  }
  return [...out];
}

/* ==========================================================================
 * 主流程
 * ======================================================================== */

async function main(argv) {
  const wantJson = argv.includes('--json');
  const gapOnly = argv.includes('--gap-only');
  const maxGapArg = argv.find((a) => a.startsWith('--max-gap='));
  const maxGap = maxGapArg ? Number(maxGapArg.split('=')[1]) : null;

  // ── 读提取结果（从 JSON 产物读，保证与提取器口径一致）
  const claimsJsonPath = path.join(ROOT, 'output', 'acl_claims_20261211.json');
  let claims;
  if (fs.existsSync(claimsJsonPath)) {
    claims = JSON.parse(fs.readFileSync(claimsJsonPath, 'utf8'));
  } else {
    console.error('[acl-gap] 找不到 output/acl_claims_20261211.json');
    console.error('          请先跑：npm run acl:extract:json   （或 node scripts/extract_acl_claims_20261211.mjs --json > output/...）');
    return EXIT_UNEXPECTED;
  }

  // ── 读案例表
  let casesMod;
  try {
    casesMod = await import('./lib/acl_claim_cases_20261210.mjs');
  } catch (e) {
    console.error('[acl-gap] 无法加载案例表：' + (e && e.message ? e.message : e));
    return EXIT_UNEXPECTED;
  }
  const CASES = casesMod.CASES || [];

  // ── 右边：案例表覆盖的端点
  const caseByEndpoint = new Map();   // normalized -> [caseId...]
  for (const c of CASES) {
    for (const n of endpointsIn(c.endpoint)) {
      if (!caseByEndpoint.has(n)) caseByEndpoint.set(n, []);
      caseByEndpoint.get(n).push(c.id);
    }
  }

  // ── 左边：断言按端点聚合
  const claimByEndpoint = new Map();  // normalized -> [claim...]
  const unlocatable = [];             // 不含端点的断言
  const multiEndpointClaims = [];     // 一行含多个端点的断言（会在多个端点下重复出现）
  for (const a of claims.ASSERT || []) {
    const eps = endpointsIn(a.text);
    if (eps.length === 0) { unlocatable.push(a); continue; }
    // 【重复计数是刻意保留的，但要报出来】
    // 一行里同时提到 /api/archives 与 /api/flow/contracts 时，两个端点都该知道
    // "文档在这里提过我"。但对"缺口有多少条断言"这个数字，它会重复计。
    // 所以下面 totals 同时给两个口径：按端点累加（含重复）与去重后真实条数。
    if (eps.length > 1) multiEndpointClaims.push({ claim: a, endpoints: eps });
    for (const n of eps) {
      if (!claimByEndpoint.has(n)) claimByEndpoint.set(n, []);
      claimByEndpoint.get(n).push(a);
    }
  }

  // ── 比对
  const covered = [];      // 文档断言了 + 案例测了
  const gap = [];          // 文档断言了 + 案例没测  ← 缺口
  const caseOnly = [];     // 案例测了 + 文档没写   ← 反向缺口（也值得看）

  for (const [ep, list] of claimByEndpoint) {
    if (caseByEndpoint.has(ep)) covered.push({ ep, claims: list, cases: caseByEndpoint.get(ep) });
    else gap.push({ ep, claims: list });
  }
  for (const [ep, cases] of caseByEndpoint) {
    if (!claimByEndpoint.has(ep)) caseOnly.push({ ep, cases });
  }

  gap.sort((a, b) => b.claims.length - a.claims.length);
  covered.sort((a, b) => b.claims.length - a.claims.length);

  const totals = {
    claimTotal: (claims.ASSERT || []).length,
    claimWithEndpoint: [...claimByEndpoint.values()].reduce((s, l) => s + l.length, 0),
    claimWithEndpointUnique: (claims.ASSERT || []).length - unlocatable.length,
    claimMultiEndpoint: multiEndpointClaims.length,
    claimUnlocatable: unlocatable.length,
    endpointInClaims: claimByEndpoint.size,
    endpointInCases: caseByEndpoint.size,
    coveredEndpoints: covered.length,
    gapEndpoints: gap.length,
    caseOnlyEndpoints: caseOnly.length,
    gapClaims: gap.reduce((s, g) => s + g.claims.length, 0),
    gapClaimsUnique: new Set(gap.flatMap((g) => g.claims.map((c) => `${c.file}:${c.line}`))).size,
  };

  if (wantJson) {
    console.log(JSON.stringify({
      generatedAt: new Date().toISOString(),
      totals,
      covered: covered.map((x) => ({ endpoint: x.ep, claimCount: x.claims.length, cases: x.cases })),
      gap: gap.map((x) => ({
        endpoint: x.ep,
        claimCount: x.claims.length,
        samples: x.claims.slice(0, 3).map((c) => ({ file: c.file, line: c.line, text: c.text.slice(0, 160) })),
      })),
      caseOnly: caseOnly.map((x) => ({ endpoint: x.ep, cases: x.cases })),
    }, null, 2));
    return EXIT_OK;
  }

  // ── 人读输出
  console.log('文档权限断言 × 实测案例 · 覆盖比对');
  console.log('='.repeat(80));
  console.log(`断言总数              ${String(totals.claimTotal).padStart(6)} 条`);
  console.log(`  ├ 能定位到端点      ${String(totals.claimWithEndpointUnique).padStart(6)} 条（涉及 ${totals.endpointInClaims} 个端点）`);
  console.log(`  │   └ 其中一行提多端点 ${String(totals.claimMultiEndpoint).padStart(5)} 条 → 按端点累加为 ${totals.claimWithEndpoint} 条`);
  console.log(`  └ 不含端点（不可聚合）${String(totals.claimUnlocatable).padStart(5)} 条`);
  console.log('');
  console.log(`实测案例覆盖端点      ${String(totals.endpointInCases).padStart(6)} 个`);
  console.log(`  ├ 文档与实测都有    ${String(totals.coveredEndpoints).padStart(6)} 个  ← 已交叉验证`);
  console.log(`  ├ 文档有、实测没有  ${String(totals.gapEndpoints).padStart(6)} 个  ← 缺口（去重后 ${totals.gapClaimsUnique} 条断言）`);
  console.log(`  └ 实测有、文档没写  ${String(totals.caseOnlyEndpoints).padStart(6)} 个  ← 反向缺口`);
  console.log('');

  if (!gapOnly) {
    console.log('─'.repeat(80));
    console.log(`一、已交叉验证的端点（${covered.length} 个）`);
    console.log('─'.repeat(80));
    if (covered.length === 0) console.log('  （无）');
    for (const c of covered) {
      console.log(`\n  ✓ ${c.ep}    断言 ${c.claims.length} 条 / 实测案例 ${c.cases.length} 条`);
      console.log(`      实测：${c.cases.join(', ')}`);
      for (const cl of c.claims.slice(0, 2)) {
        console.log(`      断言：${cl.file}:${cl.line}  ${trunc(cl.text, 90)}`);
      }
      if (c.claims.length > 2) console.log(`      …另有 ${c.claims.length - 2} 条文档断言指向同一端点`);
    }
  }

  console.log('\n' + '─'.repeat(80));
  console.log(`二、缺口 · 文档断言了但从未实测（${gap.length} 个端点 / 去重后 ${totals.gapClaimsUnique} 条断言）`);
  console.log('─'.repeat(80));
  if (gap.length === 0) {
    console.log('  （无缺口）');
  } else {
    for (const g of gap) {
      console.log(`\n  ✗ ${g.ep}    ${g.claims.length} 条断言，0 条实测`);
      for (const cl of g.claims.slice(0, 3)) {
        const tag = [cl.status ? `HTTP ${cl.status}` : '', cl.errCode || ''].filter(Boolean).join(' ');
        console.log(`      ${tag ? `[${tag}] ` : ''}${cl.file}:${cl.line}`);
        console.log(`        ${trunc(cl.text, 100)}`);
      }
      if (g.claims.length > 3) console.log(`      …另有 ${g.claims.length - 3} 条`);
    }
  }

  if (!gapOnly) {
    console.log('\n' + '─'.repeat(80));
    console.log(`三、反向缺口 · 实测了但文档没写（${caseOnly.length} 个端点）`);
    console.log('─'.repeat(80));
    if (caseOnly.length === 0) console.log('  （无）');
    for (const c of caseOnly) {
      console.log(`  · ${c.ep}    实测案例：${c.cases.join(', ')}`);
    }

    console.log('\n' + '─'.repeat(80));
    console.log(`四、不可按端点聚合的断言（${unlocatable.length} 条）`);
    console.log('─'.repeat(80));
    console.log('  这些是「角色 + 结果」但不指名 URL 的断言，例如「仅 ADMIN 可写 acceptance」。');
    console.log('  它们并非不可验证，只是要先人工映射到「端点 + 入参」才能测。');
    console.log('  【本脚本不硬猜映射】猜错会造出「看起来覆盖了其实没测」的假象。');
    console.log('');
    const byTheme = themeOf(unlocatable);
    for (const [t, n] of byTheme.slice(0, 12)) {
      console.log(`    ${String(n).padStart(4)} 条  ${t}`);
    }
  }

  console.log('\n' + '='.repeat(80));
  console.log(`[acl-gap] 断言 ${totals.claimTotal} 条 / 可定位 ${totals.claimWithEndpointUnique} 条 / `
    + `端点 ${totals.endpointInClaims} 个 / 已交叉验证 ${totals.coveredEndpoints} 个 / 缺口 ${totals.gapEndpoints} 个端点的 ${totals.gapClaimsUnique} 条断言`);
  console.log('='.repeat(80));

  if (maxGap != null && totals.gapEndpoints > maxGap) {
    console.error(`[acl-gap] 缺口 ${totals.gapEndpoints} 个超过阈值 ${maxGap}`);
    return EXIT_MISMATCH;
  }
  return EXIT_OK;
}

/** 按主题词粗略归类不可定位的断言，便于人工看出"缺口集中在哪" */
function themeOf(list) {
  // 主题表按**具体 → 泛化**排列，先匹配到的先归类。
  // 「其它」长期占大头说明词表不够用，每次补词都应让「其它」下降。
  const THEMES = [
    ['验收 / 质保 acceptance', /acceptance|验收|质保/],
    ['封存 / 归档清理', /封存|seal|SEALED|归档清理/],
    ['作废 / 锁定 / 冻结', /作废|锁定|冻结|VOID|LOCK/],
    ['签署 / 签署回传', /签署|签字|SIGN/],
    ['定档 / 重议', /定档|重议|TIER|RENEGOTIATE/],
    ['窗口准入 WINDOW_MATRIX', /WINDOW_MATRIX|窗口准入|canWindow|窗口层/],
    ['档案矩阵 ARCHIVE_MATRIX', /ARCHIVE_MATRIX|读矩阵|54 格/],
    ['档案写权限表', /ARCHIVE_WRITE_ROLES|写权限表|写 ⊆ 读/],
    ['金额可见性', /金额|canMoneyArchive|不看钱/],
    ['席位 / designatedMembers', /席位|designatedMembers|seatIds|aiBudgetIds/],
    ['停组 GROUP_SUSPENDED', /停组|GROUP_SUSPENDED|suspended/],
    ['越权 / 跨组 / 范围', /越权|跨组|SCOPE|OUT_OF_SCOPE|不属于本组/],
    ['注册 / 登录 / 账号', /自助注册|PUBLIC_ROLES|登录|ACCOUNT_LOCKED|token/],
    ['AI_DOC 资料员', /AI_DOC/],
    ['AI_BUDGET 预算员', /AI_BUDGET/],
    ['下载 / 只读 / 水印', /下载|只读|水印|READONLY|禁止转发/],
    ['文件 / 附件', /附件|files|附件上传/],
    ['平台管理员 ADMIN', /ADMIN|管理员/],
  ];
  const m = new Map();
  for (const x of list) {
    let hit = false;
    for (const [name, re] of THEMES) {
      if (re.test(x.text)) { m.set(name, (m.get(name) || 0) + 1); hit = true; break; }
    }
    if (!hit) m.set('其它（未归类）', (m.get('其它（未归类）') || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

function trunc(s, n) {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

const isDirectRun = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  try {
    const code = await main(process.argv.slice(2));
    process.exit(code);
  } catch (e) {
    console.error('[acl-gap] 脚本异常：' + (e && e.stack ? e.stack : e));
    process.exit(EXIT_UNEXPECTED);
  }
}

export { main };
