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
 *
 * 【2026-12-07 改版】设计稿矩阵改为**实时解析 HTML**，不再硬编码副本。
 *
 *   旧做法：把设计稿的 8×5 矩阵手抄进本文件（原第 18-27 行）。
 *   问题：设计稿改了，脚本不会跟着变 —— 会一直报「3 格不一致」，
 *        而实际上人家已经改好了；反之脚本手抄错了也无从发现。
 *   新做法：每次运行都去读 index.html，解析 <div class="perm"> 内的表格。
 *
 *   本脚本已不依赖任何手工维护的副本，设计稿是唯一真值来源。
 *
 *   维护提示：
 *     · 设计稿换位置 → 设环境变量 SCREEN46_HTML，或改 DESIGN_HTML 常量
 *     · 设计稿新增角色 → 在 ROLE_MAP 补一条中文名→英文key（缺了会明确报错）
 *     · 设计稿改表格结构 → 锚点是「8 类角色 · 5 个窗口」，改了就需同步调整
 *
 *   HTML 单元格约定（解析依据）：
 *     <span class="wr">写</span>  → w（写）
 *     <span>读</span>            → r（读）
 *     <span class="no">—</span>   → null（不可见）
 */
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { WINDOW_MATRIX, WINDOW_ROLES, MATRIX_COLS } from '../shared/window_acl.js';

// ── 设计稿位置 ────────────────────────────────────────────
// 允许用环境变量覆盖，便于设计稿换位置或换人维护时不必改代码。
const DESIGN_HTML =
  process.env.SCREEN46_HTML ||
  'C:/Users/Administrator/Documents/Trae-CN/temp_20261201_01/index.html';

// ── 中文角色名 → 代码角色 key ─────────────────────────────
// 设计稿用中文，代码用英文 key。这张表是两者的唯一桥梁，
// 设计稿新增角色时需在此补充（缺了会明确报错，不会静默跳过）。
const ROLE_MAP = {
  业主: 'OWNER',
  项目管理员: 'PROJECT_ADMIN',
  设计师: 'DESIGN',
  监理员: 'SUPERVISOR',
  材料供应商: 'SUPPLIER',
  劳务施工: 'CONTRACTOR',
  'AI 预算员': 'AI_BUDGET',
  'AI 资料员': 'AI_DOC',
};

// 设计稿表头顺序：工程预算 / 材料窗口 / 劳务窗口 / 图纸库 / 施工日志
const COL_ORDER = ['eng_budget', 'mat_budget', 'labor_budget', 'drawings', 'build_log'];

const fmt = (v) => (v === null || v === undefined ? 'null(不可见)' : v === 'w' ? 'w(写)' : 'r(读)');

/**
 * 从设计稿 HTML 解析屏 46 的权限矩阵。
 * @returns {{ matrix: Object, warnings: string[] }}
 */
function parseDesignMatrix() {
  if (!existsSync(DESIGN_HTML)) {
    throw new Error(`设计稿文件不存在：${DESIGN_HTML}\n可用环境变量 SCREEN46_HTML 指定其他路径`);
  }

  const html = readFileSync(DESIGN_HTML, 'utf-8');

  // 定位屏 46 的权限表格容器：以「8 类角色 · 5 个窗口」为锚点，
  // 向后取到「AI 资料员」那一行结束。
  const anchor = html.indexOf('8 类角色 · 5 个窗口');
  if (anchor < 0) {
    throw new Error('未在设计稿中找到屏 46 的表格（锚点「8 类角色 · 5 个窗口」缺失）');
  }
  const lastRole = html.indexOf('AI 资料员', anchor);
  if (lastRole < 0) {
    throw new Error('未在设计稿中找到「AI 资料员」行，屏 46 结构可能已变更');
  }
  // 取到该行结束的 </div>
  const tail = html.indexOf('</div>', lastRole);
  const block = html.slice(anchor, tail < 0 ? html.length : tail + 6);

  const warnings = [];
  const matrix = {};

  // 按 <b>角色名</b> 切分，每段后跟 5 个 <span>
  const parts = block.split(/<b>([^<]+)<\/b>/);
  for (let k = 1; k < parts.length; k += 2) {
    const zhRole = parts[k].trim();
    const body = parts[k + 1] || '';
    const roleKey = ROLE_MAP[zhRole];

    if (!roleKey) {
      warnings.push(`设计稿出现未登记的角色「${zhRole}」，请在 ROLE_MAP 中补充`);
      continue;
    }

    // 抓取该角色行的全部 <span>，取前 5 个对应 5 个窗口
    const spans = [...body.matchAll(/<span([^>]*)>([^<]*)<\/span>/g)].slice(0, COL_ORDER.length);
    if (spans.length < COL_ORDER.length) {
      warnings.push(`角色「${zhRole}」只解析到 ${spans.length} 列（应为 ${COL_ORDER.length}）`);
      continue;
    }

    const row = {};
    spans.forEach(([, attrs, rawText], idx) => {
      const text = rawText.trim();
      // class 含 wr 或文字为「写」→ w；文字为「读」→ r；其余（— / 空）→ null
      let val;
      if (/\bwr\b/.test(attrs) || text === '写') val = 'w';
      else if (text === '读') val = 'r';
      else val = null;
      row[COL_ORDER[idx]] = val;
    });
    matrix[roleKey] = row;
  }

  return { matrix, warnings };
}

// ── 解析并比对 ────────────────────────────────────────────
let DESIGN;
try {
  const parsed = parseDesignMatrix();
  DESIGN = parsed.matrix;
  for (const w of parsed.warnings) console.warn(`⚠ ${w}`);
} catch (e) {
  console.error(`✗ 无法解析设计稿：${e.message}`);
  process.exitCode = 1;
  process.exit();
}

// 行数自检：设计稿必须有 8 个角色，少一个说明结构变了
const designRoles = Object.keys(DESIGN);
if (designRoles.length !== WINDOW_ROLES.length) {
  console.warn(
    `⚠ 设计稿解析到 ${designRoles.length} 个角色，代码有 ${WINDOW_ROLES.length} 个 —— 可能结构已变更`
  );
}

let n = 0;
for (const role of WINDOW_ROLES) {
  const dRow = DESIGN[role];
  if (!dRow) {
    console.warn(`⚠ 设计稿缺少角色 ${role}，跳过该行比对`);
    continue;
  }
  for (const col of MATRIX_COLS) {
    const d = dRow[col] ?? null;
    const c = WINDOW_MATRIX[role][col] ?? null;
    if (d !== c) {
      n += 1;
      console.log(`差异 ${role} × ${col}：设计稿=${fmt(d)}  代码=${fmt(c)}`);
    }
  }
}

console.log(`\n共 ${n} 格不一致（总 ${WINDOW_ROLES.length * MATRIX_COLS.length} 格）`);
console.log(`数据来源：${DESIGN_HTML}（实时解析）`);

if (n > 0) {
  console.log('建议：修订设计稿对齐代码。依据与实测见 docs/屏46权限矩阵修订建议_20261207_v1.md');
}

// --strict：有差异时非零退出，供统一体检汇总判断
if (process.argv.includes('--strict') && n > 0) {
  process.exitCode = 1;
}
