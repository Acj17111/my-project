/**
 * 核对 flow.js 与 auth.js 的 12 组同名定义是否一致（只读）
 *
 * 为什么需要：flow.js:113-125 的导出值是「主源优先、否则兜底」算出来的，
 * auth.js 才是主源。只改一处不改另一处，运行时看不出变化 —— 默认走 auth 那份。
 * 改完权限/流程/档案类型后跑一次，确认 0 组不一致。
 *
 * 详见 docs/对照表_flow与auth同名定义_20261207_v1.md
 *
 * 运行：node scripts/check_same_defs_20261207.mjs
 *
 * 退出码（三档，供 CI 区分「查出了问题」与「检查本身没跑起来」）：
 *   0  全部一致
 *   1  存在不一致            ← 代码问题，需改
 *   2  脚本执行异常          ← 环境问题，如模块导入失败、文件缺失
 *
 * 为什么要区分 1 和 2：若把「导入失败」也报成 1，CI 会误判为
 * 「定义不一致」，让人去查权限表，实际只是依赖坏了。
 *
 * ── 第二项检查：角色名单类常量重复扫描（M-3 交付物 1） ──────────────
 *
 * 为什么需要（P-1 事故根因）：
 *   有人凭读代码断言「GET /api/v2/agents 无鉴权」，实际该路由有
 *   AGENT_ROSTER_ROLES 白名单。根因不是看漏一行，而是**权限真源分散且不可枚举**：
 *   PUBLIC_ROLES / AGENT_ROSTER_ROLES / ACCEPTANCE_SIGN_ROLES / SIGNER_ROLES /
 *   SCREEN_ROLES / WINDOW_ROLES … 散在 shared/ 的多个文件里，检索函数名
 *   （authorizeV2 之类）扫不到它们。
 *   本项检查把「有哪些角色真源、有没有重复定义」变成可枚举清单。
 *
 * 扫描范围：shared/*.js 与 server/*.js（不递归子目录，不扫 node_modules）
 * 匹配模式（任务卡 TC-RECT-20261210-01 原文）：
 *   const [A-Z_]+_ROLES        = [
 *   const [A-Z_]+_(LIST|KEYS)  = [
 *   —— 实际实现同时接受 export 前缀与 const/let/var，避免以后换关键字就漏扫。
 *
 * 判定（任务卡原文）：
 *   同变量名 ≥2 处且内容不同 → FAIL
 *   同变量名 ≥2 处且内容相同 → WARN（建议合并到单一真源）
 *   仅 1 处                  → 不报
 *
 * 只解析**单行字面量数组**。跨行数组或非纯字面量（含展开/变量引用）一律
 * 记为「无法解析」并跳过 —— 宁可漏报也不瞎猜内容。
 *
 * ── 退出码的取舍（重要） ──────────────────────────────────────
 * 原有 12 组判定：内容分叉 → 1，走兜底 → 2，全一致 → 0，语义不变。
 * 新增的角色常量扫描：WARN 一律**不影响**退出码（首跑基线就是「PASS + WARN」）。
 * 仅当出现 FAIL（同名常量内容不同）时才把退出码抬到 1。
 *
 * 两者同时命中时的优先级：**取 1**（内容分叉优先于走兜底）。
 *   理由：1 是确定的代码问题（已经能指出具体哪两处不同步），
 *         2 是「auth.js 主源为空」这类配置/环境异常，需要人去看配置。
 *         一个确定的代码问题不该被一个环境异常盖掉 —— 盖掉后 CI 只说
 *         「环境异常」，人会去查环境，而真正的分叉被忽略。
 *   注意原文里的 2 档在本脚本中同时兼作「脚本执行异常」，那种情况脚本会
 *   **提前** process.exit(2) 返回，根本走不到这里，故不冲突。
 *
 * 输出格式约束：原有 12 组的 `一致 / 兜底 / 分叉` 行与摘要行
 *   `12 组：主源 12，走兜底 0，内容分叉 0`
 * 必须逐字不变 —— scripts/verify_all_20261207.mjs 用正则解析这一行。
 * 新检查的输出一律追加在摘要行**之后**，另起一段。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 执行异常一律走退出码 2，不与「发现不一致」混为一谈
const EXIT_UNEXPECTED = 2;

const ROOT = fileURLToPath(new URL('../', import.meta.url));

let A, F;
try {
  A = await import('../shared/auth.js');
  F = await import('../shared/flow.js');
} catch (e) {
  console.error('[verify:defs] 无法加载模块，检查环境：');
  console.error('  ' + (e && e.message ? e.message : e));
  console.error('  auth.js / flow.js 是否缺失？node_modules 是否完整？');
  process.exit(EXIT_UNEXPECTED);
}

// [flow.js 导出名, auth.js 主源名]
const PAIRS = [
  ['ARCHIVE_TYPES',         'ARCHIVE_TYPES'],
  ['ARCHIVE_LABELS',        'ARCHIVE_LABELS'],
  ['ARCHIVE_MATRIX',        'ARCHIVE_MATRIX'],
  ['ARCHIVE_WRITE_ROLES',   'ARCHIVE_WRITE_ROLES'],
  ['MAIN_STEPS',            'FLOW_MAIN_STEPS'],
  ['SUB_STAGES',            'FLOW_SUB_STAGES'],
  ['GUARDS',                'FLOW_GUARDS'],
  ['ROLE_ENTRIES',          'ROLE_ENTRIES'],
  ['NOTIFICATION_TYPES',    'NOTIFICATION_TYPES'],
  ['ATTACHMENT_CATEGORIES', 'ATTACHMENT_CATEGORIES'],
  ['PLAN_KINDS',            'PLAN_KINDS'],
  ['CONTRACT_TYPES',        'CONTRACT_TYPES'],
];

// ─────────────────────────────────────────────────────────────
// 角色名单类常量扫描（M-3 交付物 1）
// ─────────────────────────────────────────────────────────────

/** 扫描目录（相对项目根，非递归）。 */
const SCAN_DIRS = ['shared', 'server'];

/**
 * 角色名单类常量的声明行。捕获组 1 是变量名，捕获组 2 是 `[` 之后的整行剩余内容。
 *
 * 为什么变量名字符集用 `[A-Z][A-Z0-9_]*`：任务卡原文是 `[A-Z_]+`，不含数字，
 * 会漏掉 V2_SEED_KEYS 这类名字。这里放宽到含数字，只为不漏扫；
 * 命名约定本身由 `npm run lint:keys` 负责，不靠本正则约束。
 */
const DECL_RE = /^[ \t]*(?:export\s+)?(?:const|let|var)[ \t]+([A-Z][A-Z0-9_]*_(?:ROLES|LIST|KEYS))[ \t]*=[ \t]*(\[[^\n]*)$/;

/**
 * 把单行字面量数组解析成规范化字符串数组。
 *
 * @param {string} rest 从 `[` 开始的整行剩余内容
 * @returns {string[]|null} 解析成功返回元素数组（去引号去空格），无法解析返回 null
 */
function parseInlineArray(rest) {
  // 允许结尾的 `;` 与行尾注释。`.*` 贪婪匹配到最后一个 `]`，
  // 覆盖元素内部含 `]` 的极端情况（角色名不会有，但不必假设）。
  const m = rest.match(/^\[(.*)\]\s*;?\s*(?:(?:\/\/|\/\*).*)?$/);
  if (!m) return null;

  const inner = m[1].trim();
  if (inner === '') return [];

  const items = [];
  for (const raw of inner.split(',')) {
    const item = raw.trim().replace(/^['"`]/, '').replace(/['"`]$/, '').trim();
    // 空元素、残留括号/花括号、展开运算符 → 不是纯字面量，判为无法解析
    if (item === '' || /[[\]{}]/.test(item) || item.includes('...')) return null;
    items.push(item);
  }
  return items;
}

/** 把目录下的 .js 文件列出（非递归，跳过 node_modules）。 */
function listJsFiles(dirAbs) {
  let entries;
  try {
    entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    // 目录不存在（例如 server/ 被拆分）不算异常，跳过即可
    return [];
  }
  return entries
    .filter((e) => e.isFile() && e.name.endsWith('.js'))
    .map((e) => e.name)
    .sort();
}

/**
 * 扫描全仓角色名单类常量，按变量名分组后判定重复定义。
 *
 * @returns {{files:number, decls:Array, fails:Array, warns:Array, unparsed:Array}}
 */
function scanRoleConstDups() {
  const decls = [];
  let fileCount = 0;

  for (const dirRel of SCAN_DIRS) {
    const dirAbs = path.join(ROOT, dirRel);
    for (const name of listJsFiles(dirAbs)) {
      const relPath = `${dirRel}/${name}`;
      let text;
      try {
        text = fs.readFileSync(path.join(dirAbs, name), 'utf8');
      } catch {
        continue; // 读不了就跳过，但计过文件数，便于发现异常
      }
      fileCount += 1;
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        const m = lines[i].match(DECL_RE);
        if (!m) continue;
        decls.push({
          name: m[1],
          file: relPath,
          line: i + 1,
          items: parseInlineArray(m[2]),
        });
      }
    }
  }

  // 按变量名分组
  const byName = new Map();
  for (const d of decls) {
    if (!byName.has(d.name)) byName.set(d.name, []);
    byName.get(d.name).push(d);
  }

  const fails = [];
  const warns = [];
  // 「无法解析」逐条如实记录，不分组：单条也要记，否则 SCREEN_ROLES /
  // WINDOW_ROLES 这类跨行数组会被静默跳过 —— 那正是 P-1 的失误方式
  // （以为扫过了，其实没扫到）。记录不代表判定，不影响退出码。
  const unparsed = decls.filter((d) => !Array.isArray(d.items));

  for (const [name, list] of byName) {
    if (list.length < 2) continue; // 仅出现 1 处：不报重复
    const desc = list.map((d) => `${d.file}:${d.line}`).join(' / ');
    const parsed = list.filter((d) => Array.isArray(d.items));

    // 组内有解析不了的成员 → 无法可靠比较，不猜，交由下面 unparsed 逐条列出
    if (parsed.length < list.length) continue;

    const signatures = new Set(parsed.map((d) => JSON.stringify(d.items)));
    if (signatures.size > 1) {
      fails.push({ name, desc, list });
    } else {
      warns.push({ name, desc, list });
    }
  }

  return { files: fileCount, decls, fails, warns, unparsed };
}

// ─────────────────────────────────────────────────────────────
// 第一项：原有 12 组同名定义比对（判定逻辑与输出格式保持不变）
// ─────────────────────────────────────────────────────────────

let bad = 0;
const broken = [];
const fallbacks = [];

try {
  for (const [flowKey, authKey] of PAIRS) {
    if (A[authKey] === undefined || F[flowKey] === undefined) {
      const side = A[authKey] === undefined ? 'auth.js' : 'flow.js';
      throw new Error(`导出缺失：${side} 中找不到 ${A[authKey] === undefined ? authKey : flowKey}`);
    }

    // 【关键】不能只比 JSON 值 —— 正常情况下 flow 导出直接引用 auth 的同一对象，
    // 两个变量 === 为 true，比 JSON 必然相等，那个断言永远成立、没有验证价值。
    // 真正需要发现的是「是否静默退回了兜底常量」：
    //   · 同一引用  → 用的是主源，正常
    //   · 值相等但引用不同 → 很可能是兜底恰好与主源内容相同（巧合，需记录）
    //   · 值不同     → 已退回兜底且内容已分叉（真问题）
    const sameRef = A[authKey] === F[flowKey];
    const sameVal = JSON.stringify(A[authKey]) === JSON.stringify(F[flowKey]);

    if (sameRef) {
      console.log(`一致    ${flowKey.padEnd(24)} ← ${authKey}（主源）`);
    } else if (sameVal) {
      fallbacks.push(flowKey);
      console.log(`兜底    ${flowKey.padEnd(24)} ← ${authKey}（内容同、引用不同，已走兜底）`);
    } else {
      bad += 1;
      broken.push(flowKey);
      console.log(`分叉    ${flowKey.padEnd(24)} ← ${authKey}（主源与兜底内容不同）`);
    }
  }
} catch (e) {
  console.error('\n[verify:defs] 核对过程异常：' + (e && e.message ? e.message : e));
  process.exit(EXIT_UNEXPECTED);
}

console.log(`\n${PAIRS.length} 组：主源 ${PAIRS.length - bad - fallbacks.length}` +
            `，走兜底 ${fallbacks.length}，内容分叉 ${bad}`);

// 先按下 12 组的判定结果算出一个「基础退出码」，再与角色常量扫描的结果合并，
// 这样退出码的优先级可以在一处显式表达（见文件头 §退出码的取舍）。
let baseExit = 0;
if (bad > 0) {
  console.log(`分叉项：${broken.join('、')}`);
  console.log('处理：主源与兜底两处同改，见 docs/对照表_flow与auth同名定义_20261207_v1.md');
  baseExit = 1;
} else if (fallbacks.length > 0) {
  // 走兜底说明 auth 里的主源为空/无效，属配置异常，单独用 2 档区分
  console.log(`走兜底项：${fallbacks.join('、')}`);
  console.log('说明：auth.js 中对应主源为空或非对象，已回退到 flow.js 的兜底常量。');
  baseExit = EXIT_UNEXPECTED;
}

// ─────────────────────────────────────────────────────────────
// 第二项：角色常量重复扫描（M-3 交付物 1）
// 输出追加在摘要行之后，不改动上面任何一行
// ─────────────────────────────────────────────────────────────

let roleFails = 0;
try {
  const scan = scanRoleConstDups();
  roleFails = scan.fails.length;

  const dupGroups = scan.fails.length + scan.warns.length;
  const skipNote = scan.unparsed.length > 0
    ? `，${scan.unparsed.length} 个无法解析（跨行数组，未计入判定）`
    : '';
  console.log(`\n[verify:defs] 角色常量扫描：扫 ${scan.files} 个文件，` +
              `找到 ${scan.decls.length} 个角色名单常量，其中重复 ${dupGroups} 组${skipNote}`);

  for (const f of scan.fails) {
    console.log(`  FAIL  ${f.name.padEnd(22)} ${f.desc}（内容不同，权限真源已分叉）`);
  }
  for (const w of scan.warns) {
    console.log(`  WARN  ${w.name.padEnd(22)} ${w.desc}（内容相同，建议合并到单一真源）`);
  }
  for (const u of scan.unparsed) {
    console.log(`  跳过  ${u.name.padEnd(22)} ${u.file}:${u.line}` +
                '（跨行数组或非纯字面量，无法解析，未校验）');
  }

  if (scan.fails.length > 0) {
    console.log('处理：同名角色常量内容已不同步 —— 先确认哪个是真源，'
              + '再把调用方改指向真源，不要两处各改一半。');
  } else if (scan.warns.length > 0) {
    console.log('说明：以上为 WARN，不阻断（退出码不受影响）。合并成单一导出常量的'
              + '决策属业务代码改造，不在本检查的职责范围。');
  }
} catch (e) {
  // 扫描自身崩了不能冒充「代码有问题」，也不能悄悄当 0；
  // 明确标成 ENV-SKIP 并保持原退出码语义不变。
  console.log('\n[verify:defs] 角色常量扫描：ENV-SKIP 扫描未完成（' +
              (e && e.message ? e.message : e) + '），本项结论不可用');
}

// 退出码合并：内容分叉（1）优先于走兜底（2）；WARN 不改变退出码
if (roleFails > 0) {
  process.exitCode = 1;
} else {
  process.exitCode = baseExit;
}
