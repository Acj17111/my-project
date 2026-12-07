/**
 * 屏 46 设计稿矩阵 vs 代码 WINDOW_MATRIX 逐格比对（只读）
 *
 * 用途：确认「3 格偏差」是否仍存在，以及是否有新的偏差出现。
 * 详见 docs/屏46权限矩阵修订建议_20261207_v1.md
 *
 * 运行：
 *   node scripts/diff_screen46_20261207.mjs            # 只查看，恒返回 0
 *   node scripts/diff_screen46_20261207.mjs --strict    # 有差异则返回 1（供统一体检挂载）
 *
 * 说明：默认恒返回 0，是因为屏 46 的 3 格差异是「已知待对方修订」的，
 * 不应让日常查看命令显示为失败。--strict 供 scripts/verify_all 等汇总入口使用。
 */
import { WINDOW_MATRIX, WINDOW_ROLES, MATRIX_COLS } from '../shared/window_acl.js';

// 屏 46 设计稿原文（temp_20261201_01/index.html）：
//   w=写 / r=读 / null=不可见
const DESIGN = {
  PROJECT_ADMIN: { eng_budget: 'w', mat_budget: null, labor_budget: null, drawings: 'r', build_log: 'w' },
  OWNER:         { eng_budget: 'w', mat_budget: 'w',  labor_budget: 'w',    drawings: 'r', build_log: 'r' },
  DESIGN:        { eng_budget: 'w', mat_budget: null, labor_budget: null,   drawings: 'w', build_log: 'r' },
  SUPERVISOR:    { eng_budget: null, mat_budget: null, labor_budget: null,  drawings: 'r', build_log: 'w' },
  SUPPLIER:      { eng_budget: null, mat_budget: 'w',  labor_budget: null,  drawings: 'r', build_log: 'r' },
  CONTRACTOR:    { eng_budget: null, mat_budget: null, labor_budget: 'w',   drawings: 'r', build_log: 'w' },
  AI_BUDGET:     { eng_budget: 'w', mat_budget: 'w',  labor_budget: 'w',    drawings: 'r', build_log: 'r' },
  AI_DOC:        { eng_budget: 'w', mat_budget: 'w',  labor_budget: 'w',    drawings: 'w', build_log: 'w' },
};

const fmt = (v) => (v === null || v === undefined ? 'null(不可见)' : v === 'w' ? 'w(写)' : 'r(读)');

let n = 0;
for (const role of WINDOW_ROLES) {
  for (const col of MATRIX_COLS) {
    const d = DESIGN[role][col] ?? null;
    const c = WINDOW_MATRIX[role][col] ?? null;
    if (d !== c) {
      n += 1;
      console.log(`差异 ${role} × ${col}：设计稿=${fmt(d)}  代码=${fmt(c)}`);
    }
  }
}
console.log(`\n共 ${n} 格不一致（总 ${WINDOW_ROLES.length * MATRIX_COLS.length} 格）`);
if (n > 0) {
  console.log('建议：修订设计稿对齐代码。依据与实测见 docs/屏46权限矩阵修订建议_20261207_v1.md');
}
// --strict：有差异时非零退出，供统一体检汇总判断
if (process.argv.includes('--strict') && n > 0) {
  process.exitCode = 1;
}
