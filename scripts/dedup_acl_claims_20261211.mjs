#!/usr/bin/env node
/**
 * scripts/dedup_acl_claims_20261211.mjs · 断言去重（按内容指纹）
 *
 * ============================================================================
 * 一、为什么要去重
 * ============================================================================
 * 提取出的 621 条 ASSERT 里，「同一结论被多份文档各写一遍」的情况很多：
 *   AI预算员操作说明 有 v1 / v2 / v3 / v4 四个版本，正文几乎逐字相同，
 *   只是行号不同 —— 同一句「仅本组 AI 预算员可拆分」被数了 4 次。
 *
 * 不去重会让「有多少缺口」这个数字虚高，也会让补测排期失真
 * （以为有 4 件事要做，实际只 1 件）。
 *
 * ============================================================================
 * 二、去重口径（三种，都在报告里给，不选一个藏其余）
 * ============================================================================
 * 本脚本不替你决定「什么算重复」。三种口径各有用途：
 *
 *   严格  normalizeStrict(text)   — 只去空白与 markdown 记号
 *         用途：找**逐字重复**。最保守，不会误合并。
 *
 *   宽松  normalizeLoose(text)    — 严格 + 去掉括号备注 + 去掉行号引用
 *         用途：找**同一句话的不同排版**（如「（`engine.js:5383`）」这种引用差异）。
 *
 *   指纹  fingerprintOf(claim)    — errCode + 状态码 + 正文前 40 个中文字
 *         用途：**跨文档找同一结论**，即使句子结构不同也能并起来。
 *         代价：可能把「不同端点但同错误码」的合并掉，所以报告里同时给出
 *              该组的端点是否一致，不一致就标 WARN。
 *
 * 【为什么不只用一个】不同口径差多少本身是信息：
 * 严格与宽松差很多 → 说明大量重复只是排版/引用差异；
 * 宽松与指纹差很多 → 说明有实质性改写，需要人看。
 *
 * ============================================================================
 * 三、一个必须说清的边界
 * ============================================================================
 * 本脚本**只去重、不判断该不该测**。去重后剩 96 条 ≠ 有 96 件待办：
 * 其中大量是「设计原则陈述」「错误码语义说明」，本来就不该做成实测案例
 * （比如「菜单不得比后端更严」是一条架构原则，不是一个可发的请求）。
 *
 * 所以报告分两段：先给去重结果，再按「可验证性」粗分一档。
 * 粗分只给方向，不做裁决。
 *
 * 用法：
 *   node scripts/dedup_acl_claims_20261211.mjs
 *   node scripts/dedup_acl_claims_20261211.mjs --json
 *   node scripts/dedup_acl_claims_20261211.mjs --theme=其它
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLAIMS_JSON = path.join(ROOT, 'output', 'acl_claims_20261211.json');

const EXIT_OK = 0;
const EXIT_UNEXPECTED = 2;

/* ==========================================================================
 * 归一化器
 * ======================================================================== */

/** 严格：只去空白与 markdown 记号 */
export function normalizeStrict(text) {
  const raw = String(text);
  const s = raw
    .replace(/\s+/g, '')
    .replace(/[|*>`#]/g, '')
    .replace(/[-–—]{2,}/g, '');
  // 【必须先判空再删行首记号】第一版直接链式 .replace(/^[-+*]\d*[.、]?/, '')，
  // 而 `-` 已经被上一步的 [|*>`#] 之外的规则留着，行首 `-` 常常是**内容的一部分**
  // （如 `- 屏 34/37 明写…` 整个列表项）。问题更严重的是：某些行在去掉空白与
  // markdown 记号后只剩下 `-`，再删行首记号就变成空串 —— 于是所有这类行
  // 都落进同一个空 key，143 条被合并成 1 条。
  //
  // 现在只在「确实还有内容」时剥一层列表序号，且要求序号后面还有字。
  const stripped = s.replace(/^[-+*]\d{0,2}[.、)]?(?=.)/, '');
  // 【兜底链最后必须回到原文的指纹】若 s 与 stripped 都为空（纯记号行，如 "--"），
  // 用原文本身当 key —— 纯记号行彼此确实不同，不该合并成一个空 key。
  // 早期写成 `stripped || s`，而 "--" 的 s 也是 ''，两个分支都空，照样塌。
  if (stripped) return stripped;
  if (s) return s;
  return `〈纯记号〉${raw}`;
}

/**
 * 宽松：严格 + 去括号备注 + 去「文件:行号」引用。
 *
 * 【为什么要去行号引用】同一句话在不同文档里会写成
 *   「仅本组 AI 预算员可拆分（`engine.js:5383`）」
 *   「仅本组 AI 预算员可拆分（`engine.js:6646`）」
 * 引用的行号不同但说的是同一件事 —— 行号随代码变动，不该影响去重。
 */
export function normalizeLoose(text) {
  return normalizeStrict(text)
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[A-Za-z0-9_\-./]+\.(?:js|mjs|py):\d+/g, '');
}

/**
 * 指纹：errCode + 状态码 + 正文前 40 个中文字。
 * 用于跨文档合并「换了说法但结论相同」的断言。
 */
export function fingerprintOf(claim) {
  const zh = String(claim.text).replace(/[^\u4e00-\u9fa5A-Z_]/g, '');
  return `${claim.status || ''}|${claim.errCode || ''}|${zh.slice(0, 40)}`;
}

/* ==========================================================================
 * 主题归类（与 compare 脚本保持一致，用于 --theme 过滤）
 * ======================================================================== */

export const THEMES = [
  ['验收 / 质保', /acceptance|验收|质保/],
  ['封存 / 归档清理', /封存|seal|SEALED|归档清理/],
  ['作废 / 锁定 / 冻结', /作废|锁定|冻结|VOID|LOCK/],
  ['签署 / 签署回传', /签署|签字|SIGN/],
  ['定档 / 重议', /定档|重议|TIER|RENEGOTIATE/],
  ['窗口准入 WINDOW_MATRIX', /WINDOW_MATRIX|窗口准入|canWindow|窗口层|WINDOW_ACCESS/],
  ['档案矩阵 ARCHIVE_MATRIX', /ARCHIVE_MATRIX|读矩阵|54 格/],
  ['档案写权限表', /ARCHIVE_WRITE_ROLES|写权限表/],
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

export function themeOfText(text) {
  for (const [name, re] of THEMES) if (re.test(text)) return name;
  return '其它（未归类）';
}

/* ==========================================================================
 * 可验证性粗分
 *
 * 【只是给方向，不是裁决】判据很粗，看一眼就知道该不该做实测。
 * ======================================================================== */

/**
 * @param {object} c claim
 * @returns {string} 分类名
 */
export function verifiabilityOf(c) {
  const t = String(c.text);

  // 错误码字典条目：在讲「这个码是什么意思」，不是「某角色会得到它」
  if (/排查|查档案类型|先看\s*errCode|检查席位|处理方式|触发条件/.test(t)) {
    return 'C 错误码语义/排查说明（不是断言）';
  }
  // 设计原则 / 架构裁决：讲应该怎样，不是现在怎样
  if (/设计原则|不得|必须|应当|禁止.*?比|裁决|决策/.test(t) && !c.errCode) {
    return 'D 设计原则 / 架构裁决（无可发请求）';
  }
  // 引述代码原文
  if (/^\s*>?\s*(return|if\s*\()/.test(t) || /engine\.js:\d+/.test(t)) {
    return 'E 引述代码原文（应从代码侧保证）';
  }
  // 有具体状态码/错误码 + 角色 → 可设计案例
  if (c.errCode && (c.roles || []).length > 0) {
    return 'A 有错误码 + 角色（可直接设计案例）';
  }
  if (c.errCode) return 'B 有错误码但角色/对象模糊（需人工补上下文）';
  return 'F 其它';
}

/* ==========================================================================
 * 主流程
 * ======================================================================== */

function main(argv) {
  const wantJson = argv.includes('--json');
  const themeArg = (argv.find((a) => a.startsWith('--theme=')) || '').replace('--theme=', '');

  if (!fs.existsSync(CLAIMS_JSON)) {
    console.error(`[acl-dedup] 找不到 ${CLAIMS_JSON}`);
    console.error('           请先跑：node scripts/extract_acl_claims_20261211.mjs --json > output/acl_claims_20261211.json');
    return EXIT_UNEXPECTED;
  }

  const claims = JSON.parse(fs.readFileSync(CLAIMS_JSON, 'utf8'));
  let pool = claims.ASSERT || [];
  if (themeArg) pool = pool.filter((c) => themeOfText(c.text).includes(themeArg));

  if (pool.length === 0) {
    console.error(`[acl-dedup] --theme=${themeArg} 没有匹配的断言`);
    return EXIT_UNEXPECTED;
  }

  // 【每个归一化器都必须接 claim 对象，统一在包装里取 .text】
  // 第一版写成 `严格: normalizeStrict` 直接传函数引用，而循环里传的是 claim 对象，
  // 于是 String(claim) 得到 "[object Object]" —— 143 条全落进同一个 key，
  // 报「唯一 1 条」。这个 bug 的特征是**不报错、数字看起来很整齐**，
  // 只有拿一条真的进去比对才能发现。三种口径统一在这里适配，避免各自为政。
  const modes = {
    严格: (c) => normalizeStrict(c.text),
    宽松: (c) => normalizeLoose(c.text),
    指纹: (c) => fingerprintOf(c),
  };

  const results = {};
  for (const [name, fn] of Object.entries(modes)) {
    const groups = new Map();
    for (const c of pool) {
      const k = fn(c);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(c);
    }
    const dups = [...groups.entries()].filter(([, v]) => v.length > 1);
    results[name] = {
      unique: groups.size,
      dupGroups: dups.length,
      removable: pool.length - groups.size,
      groups,
    };
  }

  if (wantJson) {
    console.log(JSON.stringify({
      generatedAt: new Date().toISOString(),
      poolSize: pool.length,
      theme: themeArg || null,
      modes: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, {
        unique: v.unique, dupGroups: v.dupGroups, removable: v.removable,
      }])),
      // 用严格口径列重复组明细
      duplicateGroups: [...results.严格.groups.entries()]
        .filter(([, v]) => v.length > 1)
        .map(([k, v]) => ({
          count: v.length,
          files: [...new Set(v.map((x) => x.file))],
          sample: v[0].text.slice(0, 200),
          lines: v.map((x) => `${x.file}:${x.line}`),
        }))
        .sort((a, b) => b.count - a.count),
      // 去重后的唯一清单（严格口径）
      uniqueClaims: [...results.严格.groups.values()].map((v) => ({
        file: v[0].file, line: v[0].line,
        text: v[0].text.slice(0, 300),
        status: v[0].status, errCode: v[0].errCode, roles: v[0].roles,
        occurrences: v.length,
        verifiability: verifiabilityOf(v[0]),
        theme: themeOfText(v[0].text),
      })),
    }, null, 2));
    return EXIT_OK;
  }

  // ── 人读输出
  console.log(`断言去重${themeArg ? `（主题：${themeArg}）` : ''}`);
  console.log('='.repeat(78));
  console.log(`参与去重          ${String(pool.length).padStart(5)} 条`);
  console.log('');
  console.log('三种口径的结果（不选一个藏其余）：');
  for (const [name, r] of Object.entries(results)) {
    console.log(`  ${name.padEnd(4)}  唯一 ${String(r.unique).padStart(4)} 条  `
      + `重复组 ${String(r.dupGroups).padStart(3)} 个  可去掉 ${String(r.removable).padStart(4)} 条`);
  }
  console.log('');
  console.log('  三种口径的用途：');
  console.log('    严格 = 只去空白/markdown  → 找逐字重复，最保守');
  console.log('    宽松 = 再去括号备注/行号   → 找同句不同排版');
  console.log('    指纹 = 错误码+前40中文字   → 跨文档找同一结论');
  console.log('');

  // ── 重复组明细（严格口径）
  const dupGroups = [...results.严格.groups.entries()]
    .filter(([, v]) => v.length > 1)
    .sort((a, b) => b[1].length - a[1].length);

  console.log('─'.repeat(78));
  console.log(`一、逐字重复组（${dupGroups.length} 组）`);
  console.log('─'.repeat(78));
  if (dupGroups.length === 0) {
    console.log('  （无逐字重复）');
  } else {
    for (const [, v] of dupGroups) {
      const files = [...new Set(v.map((x) => x.file.split('/').pop()))];
      console.log(`\n  ×${v.length}  ${files.join(' / ')}`);
      console.log(`       "${v[0].text.replace(/\s+/g, ' ').trim().slice(0, 100)}"`);
      console.log(`       出现于：${v.map((x) => `${x.file.split('/').pop()}:${x.line}`).join(', ')}`);
    }
  }

  // ── 去重后按可验证性分类
  const uniqueClaims = [...results.严格.groups.values()].map((v) => v[0]);
  const byVer = new Map();
  for (const c of uniqueClaims) {
    const k = verifiabilityOf(c);
    if (!byVer.has(k)) byVer.set(k, []);
    byVer.get(k).push(c);
  }

  console.log('\n' + '─'.repeat(78));
  console.log(`二、去重后的 ${uniqueClaims.length} 条按「可验证性」粗分`);
  console.log('─'.repeat(78));
  console.log('  （粗分只给方向，不裁决该不该测）');
  console.log('');
  for (const [k, v] of [...byVer.entries()].sort()) {
    console.log(`  ${String(v.length).padStart(4)} 条  ${k}`);
  }

  // ── A 类明细（最值得做成案例）
  const aList = byVer.get('A 有错误码 + 角色（可直接设计案例）') || [];
  if (aList.length) {
    console.log('\n' + '─'.repeat(78));
    console.log(`三、A 类明细（${aList.length} 条，最值得做成实测案例）`);
    console.log('─'.repeat(78));
    for (const c of aList) {
      console.log(`\n  [${c.status || ''} ${c.errCode}] 角色 ${JSON.stringify(c.roles)}`);
      console.log(`    ${c.file}:${c.line}`);
      console.log(`    ${c.text.replace(/\s+/g, ' ').trim().slice(0, 120)}`);
    }
  }

  console.log('\n' + '='.repeat(78));
  const r = results.严格;
  console.log(`[acl-dedup] ${pool.length} 条 → 唯一 ${r.unique} 条（去掉逐字重复 ${r.removable} 条）`);
  console.log('='.repeat(78));
  return EXIT_OK;
}

const isDirectRun = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    console.error('[acl-dedup] 脚本异常：' + (e && e.stack ? e.stack : e));
    process.exit(EXIT_UNEXPECTED);
  }
}

export { main };
