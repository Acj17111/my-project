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
 */
const A = await import('../shared/auth.js');
const F = await import('../shared/flow.js');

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
for (const [flowKey, authKey] of PAIRS) {
  const same = JSON.stringify(A[authKey]) === JSON.stringify(F[flowKey]);
  if (!same) bad += 1;
  console.log(`${same ? '一致  ' : '不一致'}  ${flowKey.padEnd(24)} ← ${authKey}`);
}
console.log(`\n${PAIRS.length} 组，${bad} 组不一致`);
process.exitCode = bad === 0 ? 0 : 1;
