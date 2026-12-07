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
 */

// 执行异常一律走退出码 2，不与「发现不一致」混为一谈
const EXIT_UNEXPECTED = 2;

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

if (bad > 0) {
  console.log(`分叉项：${broken.join('、')}`);
  console.log('处理：主源与兜底两处同改，见 docs/对照表_flow与auth同名定义_20261207_v1.md');
  process.exitCode = 1;
} else if (fallbacks.length > 0) {
  // 走兜底说明 auth 里的主源为空/无效，属配置异常，单独用 2 档区分
  console.log(`走兜底项：${fallbacks.join('、')}`);
  console.log('说明：auth.js 中对应主源为空或非对象，已回退到 flow.js 的兜底常量。');
  process.exitCode = EXIT_UNEXPECTED;
} else {
  process.exitCode = 0;
}
