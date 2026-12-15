#!/usr/bin/env node
/**
 * scripts/verify_object_mapping_invariants_20261211.mjs
 * 对象映射真源的 4 条不变式 —— 独立验证（含破坏验证）
 *
 * ============================================================================
 * 一、这个脚本补的是什么（记档第 9 条）
 * ============================================================================
 * `ARCHIVE_WRITE_ROLES`（auth.js:318，9 类档案 → 角色[]）与 `ARCHIVE_MATRIX`
 * 是权限真源，但在此之前**没有任何自动检查能发现它们被改错**：
 *
 *   · `check_same_defs` 第一项 12 组比对里虽有 `ARCHIVE_WRITE_ROLES`，
 *     但比的是 `flow.X === auth.X` —— 删掉兜底后 flow.js 是 `= Auth.X`（同一引用），
 *     **恒为 true**，改 auth 里的内容这条照样绿。
 *   · 第二项角色常量扫描认「= [数组字面量]」，对象映射一律「跳过」。
 *
 * 现在 `check_same_defs` 已加第三项做不变式校验。但那一项在**自检夹具的极简桩**
 * 环境下会走「跳过」分支（桩里 ARCHIVE_WRITE_ROLES 是数组），
 * 所以自检测不到它的真路径。本脚本用**真实 auth.js** 补这一环，并且带破坏验证。
 *
 * ============================================================================
 * 二、查哪 4 条不变式（全部来自文档硬约束，不是自创）
 * ============================================================================
 *   ① 键集合 === ARCHIVE_TYPES
 *      少一类 → 该类完全无写权限（静默）；多一类 → 拼写错误（同样静默）
 *   ② 值里的角色必须都在 ROLES 里 —— 写了不存在的角色等于没写
 *   ③ acceptance 仅 ADMIN —— D-03 红线
 *   ④ 写 ⊆ 读 —— D-02 / T-13（能写但读不到是自相矛盾）
 *
 * 【为什么不查"具体值对不对"】「documents 该不该给 AI_DOC 写权」属业务裁决，
 * 改了是有意的。把具体值写死在检查里，每次业务调整都要改检查器 —— 那种检查
 * 最终会被绕过或删掉。不变式不因业务调整而变，适合机器守。
 *
 * ============================================================================
 * 三、⚠️ 副作用
 * ============================================================================
 * 默认**只读**：只 import 真实 auth.js 并检查不变式，不改任何文件。
 *
 * `--with-break` 会**临时修改 shared/auth.js** 做破坏验证，每次都在 finally 里
 * 从备份逐字节还原。还原手段具体到可实现：
 *   备份 → 写入破坏 → 跑检查 → `fs.writeFileSync(AUTH, backup)` 还原 → 校验 md5 一致
 * 若还原后 md5 与备份不同，脚本以 **退出码 2** 结束并打印差异，绝不静默。
 *
 * 还原命令（万一脚本被强杀留下脏文件）：
 *   git checkout -- shared/auth.js
 *
 * 目标范围：仅 shared/auth.js 的两个导出（ARCHIVE_WRITE_ROLES / ARCHIVE_MATRIX）。
 *
 * 退出码：0 全过 / 1 有不变式被违反 / 2 脚本自身失败或还原失败
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const AUTH = path.join(ROOT, 'shared', 'auth.js');

const EXIT_OK = 0;
const EXIT_VIOLATION = 1;
const EXIT_UNEXPECTED = 2;

const md5 = (buf) => crypto.createHash('md5').update(buf).digest('hex');

/**
 * 校验 4 条不变式。
 *
 * 【为什么 A 作为参数传进来而不是在里面 import】
 * 破坏验证时要重新 `import()` 拿新的模块实例（模块缓存会留住旧值，
 * 靠 query 参数绕缓存）。传参让这个函数既能测真实模块也能测破坏后的模块。
 *
 * @param {object} A auth 模块命名空间
 * @returns {string[]} 违规描述；空数组 = 全过
 */
export function checkInvariants(A) {
  const problems = [];
  const W = A.ARCHIVE_WRITE_ROLES;
  const M = A.ARCHIVE_MATRIX;
  const T = A.ARCHIVE_TYPES;
  const R = A.ROLES;

  if (!W || typeof W !== 'object' || Array.isArray(W)) {
    return ['ARCHIVE_WRITE_ROLES 不是对象映射'];
  }
  if (!M || typeof M !== 'object' || Array.isArray(M)) {
    return ['ARCHIVE_MATRIX 不是对象映射'];
  }
  if (!Array.isArray(T) || !Array.isArray(R)) {
    return ['ARCHIVE_TYPES / ROLES 不是数组'];
  }

  // ① 键集合 === ARCHIVE_TYPES
  const wKeys = Object.keys(W).sort();
  const tKeys = [...T].sort();
  const missing = tKeys.filter((k) => !wKeys.includes(k));
  const extra = wKeys.filter((k) => !tKeys.includes(k));
  if (missing.length) {
    problems.push(`缺少类型：${missing.join('、')}（该类将完全没有写权限，且不会报错）`);
  }
  if (extra.length) {
    problems.push(`有 ARCHIVE_TYPES 之外的类型：${extra.join('、')}（多半是拼写错误）`);
  }

  // ② 角色合法性
  const badRoles = [];
  for (const [type, roles] of Object.entries(W)) {
    if (!Array.isArray(roles)) {
      problems.push(`${type} 的值不是数组`);
      continue;
    }
    for (const r of roles) if (!R.includes(r)) badRoles.push(`${type}→${r}`);
  }
  if (badRoles.length) {
    problems.push(`含 ROLES 之外的角色：${badRoles.join('、')}（写了不存在的角色等于没写）`);
  }

  // ③ acceptance 仅 ADMIN
  const acc = W.acceptance;
  if (!Array.isArray(acc) || acc.length !== 1 || acc[0] !== 'ADMIN') {
    problems.push(`acceptance 应为 ["ADMIN"]（D-03 红线），实际 ${JSON.stringify(acc)}`);
  }

  // ④ 写 ⊆ 读
  const readRolesOf = (type) => {
    const row = M[type];
    if (!row || typeof row !== 'object') return [];
    return Object.entries(row)
      .filter(([, v]) => v != null && String(v) !== '' && String(v) !== 'null')
      .map(([role]) => role);
  };
  const writeNotRead = [];
  for (const [type, roles] of Object.entries(W)) {
    if (!Array.isArray(roles)) continue;
    const reads = readRolesOf(type);
    if (reads.length === 0) continue;
    for (const r of roles) {
      if (r === 'ADMIN') continue;
      if (!reads.includes(r)) writeNotRead.push(`${type}→${r}`);
    }
  }
  if (writeNotRead.length) {
    problems.push(`违反「写 ⊆ 读」：${writeNotRead.join('、')}（能写但读不到，D-02 / T-13 禁止）`);
  }

  return problems;
}

/* ==========================================================================
 * 破坏验证用例
 *
 * 每条：[名称, 在源码上做的替换 (from, to), 期望报出的关键词]
 * 【为什么按文本替换而不改导出值】导出的对象是冻结语义的常量，
 * 只有源码改动才能同时验证「检查器读的是源码里的值」这件事。
 * ======================================================================== */
const BREAK_CASES = [
  ['删掉 settlement 类（键集合不全）',
    "  settlement:        ['ADMIN', 'SUPPLIER', 'CONTRACTOR'],\n", '',
    '缺少类型', 'settlement'],
  ['acceptance 加 OWNER（违反 D-03 红线）',
    "acceptance:        ['ADMIN'], // 仅 ADMIN（D-03 / W5）",
    "acceptance:        ['ADMIN', 'OWNER'], // 仅 ADMIN（D-03 / W5）",
    'acceptance', 'D-03'],
  ['budget 写入不存在的角色（拼写错误）',
    "budget:            ['ADMIN', 'DESIGN'],",
    "budget:            ['ADMIN', 'DESGN'],",
    'ROLES 之外', 'DESGN'],
  ['给 SUPPLIER 加 budget 写权（它读不到 budget，违反写⊆读）',
    "budget:            ['ADMIN', 'DESIGN'],",
    "budget:            ['ADMIN', 'DESIGN', 'SUPPLIER'],",
    '写 ⊆ 读', 'SUPPLIER'],
];

async function main() {
  const withBreak = process.argv.includes('--with-break');

  // ── 基线：真实 auth.js 必须全过
  const real = await import(`file://${AUTH.replace(/\\/g, '/')}`);
  const baseProblems = checkInvariants(real);

  console.log('对象映射真源不变式验证（第 9 条）');
  console.log('='.repeat(74));
  console.log('目标：shared/auth.js 的 ARCHIVE_WRITE_ROLES / ARCHIVE_MATRIX');
  console.log('');
  if (baseProblems.length === 0) {
    console.log('  ✓ 4 条不变式全部成立：');
    console.log('     ① 键集合与 ARCHIVE_TYPES 一致');
    console.log('     ② 值里的角色都在 ROLES 里');
    console.log('     ③ acceptance 仅 ADMIN（D-03）');
    console.log('     ④ 写 ⊆ 读（D-02 / T-13）');
  } else {
    console.log('  ✗ 当前代码已违反不变式：');
    for (const p of baseProblems) console.log('     - ' + p);
  }

  if (!withBreak) {
    console.log('');
    console.log('要跑破坏验证（会临时改 auth.js 并在 finally 还原）请加 --with-break');
    return baseProblems.length === 0 ? EXIT_OK : EXIT_VIOLATION;
  }

  // ── 破坏验证
  console.log('');
  console.log('-'.repeat(74));
  console.log('破坏验证（每轮：备份 → 改 → 跑 → 还原 → 校验 md5）');
  console.log('-'.repeat(74));

  const original = fs.readFileSync(AUTH);
  const originalMd5 = md5(original);
  const originalText = original.toString('utf8');
  let allCaught = true;

  try {
    for (const [name, from, to, expectWord, expectWord2] of BREAK_CASES) {
      // 夹具的 from 用 \n 书写，而 auth.js 按 .gitattributes 约定是 CRLF；
      // 先按 CRLF 再按 LF 顺序试，任一命中即可（夹具与文件行尾互不牵连）。
      const fromCrlf = from.replace(/\n/g, '\r\n');
      const fromUsed = originalText.includes(fromCrlf) ? fromCrlf
        : (originalText.includes(from) ? from : null);
      if (!fromUsed) {
        console.log(`  ✗ ${name}`);
        console.log(`      破坏源文本未找到（夹具与实际代码漂移）：${JSON.stringify(from.slice(0, 50))}`);
        allCaught = false;
        continue;
      }

      try {
        const toUsed = fromUsed === fromCrlf ? to.replace(/\n/g, '\r\n') : to;
        fs.writeFileSync(AUTH, originalText.replace(fromUsed, toUsed), 'utf8');

        // 绕开 ESM 模块缓存：加 query 参数强制重新加载
        const broken = await import(
          `file://${AUTH.replace(/\\/g, '/')}?break=${encodeURIComponent(name)}&t=${Date.now()}`);
        const problems = checkInvariants(broken);
        const joined = problems.join(' ');
        const caught = problems.length > 0
          && joined.includes(expectWord)
          && (!expectWord2 || joined.includes(expectWord2));

        if (caught) {
          console.log(`  ✓ ${name}`);
          console.log(`      → ${problems[0]}`);
        } else {
          allCaught = false;
          console.log(`  ✗ ${name}`);
          console.log(`      期望报「${expectWord}${expectWord2 ? ' / ' + expectWord2 : ''}」，`
            + `实际 ${problems.length ? JSON.stringify(problems) : '(无违规，检查漏了)'}`);
        }
      } finally {
        // 无论成败都还原，并逐字节校验
        fs.writeFileSync(AUTH, original, 'utf8');
        const nowMd5 = md5(fs.readFileSync(AUTH));
        if (nowMd5 !== originalMd5) {
          console.error(`  ⚠️ 还原后 md5 不一致：原 ${originalMd5} / 现 ${nowMd5}`);
          console.error('     请立即执行：git checkout -- shared/auth.js');
          return EXIT_UNEXPECTED;
        }
      }
    }
  } finally {
    // 双保险：即便上面中途抛异常，也确认文件已回到原样
    const nowMd5 = md5(fs.readFileSync(AUTH));
    if (nowMd5 !== originalMd5) {
      fs.writeFileSync(AUTH, original, 'utf8');
      console.error('  ⚠️ 外层 finally 触发还原（说明中途异常了）');
    }
  }

  // ── 还原后复验
  const after = await import(`file://${AUTH.replace(/\\/g, '/')}?after=${Date.now()}`);
  const afterProblems = checkInvariants(after);
  console.log('');
  console.log(`还原后复验：${afterProblems.length === 0 ? '✓ 4 条不变式重新成立' : '✗ ' + afterProblems.join('; ')}`);
  console.log(`shared/auth.js md5 与原文件一致：${md5(fs.readFileSync(AUTH)) === originalMd5 ? '✓' : '✗'}`);

  console.log('');
  console.log('='.repeat(74));
  console.log(`[objmap] 基线 ${baseProblems.length === 0 ? '通过' : '失败'} / `
    + `破坏用例 ${BREAK_CASES.length} 条 ${allCaught ? '全部被抓' : '有漏抓'}`);
  console.log('='.repeat(74));

  if (!allCaught) return EXIT_VIOLATION;
  return baseProblems.length === 0 ? EXIT_OK : EXIT_VIOLATION;
}

const isDirectRun = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  try {
    process.exit(await main());
  } catch (e) {
    console.error('[objmap] 脚本异常：' + (e && e.stack ? e.stack : e));
    process.exit(EXIT_UNEXPECTED);
  }
}
