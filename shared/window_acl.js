/**
 * shared/window_acl.js · 窗口准入 ACL（M2 · 阶段 1）
 *
 * 依据：docs/Spec_A_窗口划分裁决_20261204_v1.md（窗口/资源/矩阵数据/windowOf 映射）
 *       docs/Spec_B_身份与窗口角色枚举_20261204_v1.md（WINDOW_ROLES 8 类）
 *
 * 硬约束（与 shared/flow.js 同源约定）：
 *   - 本模块是【纯常量 + 纯函数】，不 import ./engine.js（避免循环依赖）、不 import cloud_store、
 *     不持有任何引擎/存储状态、不落盘。
 *   - 本模块与 auth.js 的 MATRIX（旧资源矩阵）【并存】，不替换、不改旧矩阵。
 *
 * 概念边界（Spec A §二）：
 *   - WINDOW（窗口，3 个，有席位）：物理隔离域，非席位成员访问 → 403 且不返回明文。
 *   - RESOURCE（资源库，2 个，无席位）：按角色可读/可写，不参与席位隔离。
 *   - 屏 46 权限矩阵的「5 列」= WINDOWS + RESOURCES 的并集（MATRIX_COLS）。
 *
 * 两层 AND 关系（Spec A §七，务必写清）：
 *   放行 = canWindow(role, col, op)  AND  canArchive(role, type)  AND (归档写 → canWriteArchive)
 *   AI_DOC 在窗口层「5 列全 w」，但档案写仍会被 auth.js:351 canWriteArchive 拦截（AI 写走
 *   pendingConfirm，Spec B §六），这是【预期行为，非 bug】，不得在 M2 里放宽。
 */

// ---------------------------------------------------------------------------
// 一、WINDOW_ROLES（8 类窗口角色，屏 46 矩阵行）—— Spec B §三
//    = IDENTITIES(9) 去掉 ADMIN。平台管理员是平台域主体，不进项目窗口矩阵。
//    注：M2 阶段 auth.js 尚未引入 IDENTITIES，故此处按 Spec B §三 逐字列 8 个，
//    后续 M1 落地 IDENTITIES 后可由其 filter 派生（保持同序）。
// ---------------------------------------------------------------------------
export const WINDOW_ROLES = [
  'PROJECT_ADMIN', 'OWNER', 'DESIGN', 'SUPERVISOR',
  'SUPPLIER', 'CONTRACTOR', 'AI_BUDGET', 'AI_DOC',
];

// ---------------------------------------------------------------------------
// 二、WINDOW（3 个，有席位）—— Spec A §二·维度一
// ---------------------------------------------------------------------------
export const WINDOWS = [
  { key: 'eng_budget', label: '工程预算窗口', seats: ['OWNER', 'DESIGN', 'PROJECT_ADMIN', 'AI_BUDGET', 'AI_DOC'] }, // 5 席
  { key: 'mat_budget', label: '材料预算窗口', seats: ['OWNER', 'SUPPLIER', 'AI_BUDGET', 'AI_DOC'] },                // 4 席
  { key: 'labor_budget', label: '劳务预算窗口', seats: ['OWNER', 'CONTRACTOR', 'AI_BUDGET', 'AI_DOC'] },            // 4 席
];

// ---------------------------------------------------------------------------
// 三、RESOURCE（2 个，无席位）—— Spec A §二·维度二
// ---------------------------------------------------------------------------
export const RESOURCES = [
  { key: 'drawings', label: '图纸库', note: '版本锁定，新增版本不覆盖' },
  { key: 'build_log', label: '施工日志', note: '三色灯进度 + 周计划卡' },
];

// 屏 46 矩阵「5 列」= 3 窗口 + 2 资源 的并集（Spec A §三.1）
export const MATRIX_COLS = [...WINDOWS.map((w) => w.key), ...RESOURCES.map((r) => r.key)];
// => ['eng_budget','mat_budget','labor_budget','drawings','build_log']

// ---------------------------------------------------------------------------
// 四、WINDOW_MATRIX（8 角色 × 5 列，直接落库）—— Spec A §三.2 权威数据
//    'w'=写（⊇ 读） 'r'=只读 null=不可见
//    合计 40 格：'w'=20、'r'=12、null=8。
//    【2026-12-07】原为 w=19 / r=10 / null=11（与 Spec A 表、屏 46 设计稿一致）。
//    两次修正，均以「档案层裁决优先于窗口层汇总」为原则：
//      ① PROJECT_ADMIN 的 mat_budget / labor_budget：null → 'r'
//         依据 Spec_B §六（PMA 对除 acceptance 外 8 类档案均可读）
//      ② SUPPLIER 的 labor_budget：null → 'w'
//         依据 ARCHIVE_WRITE_ROLES.settlement 含 SUPPLIER（auth.js:276），
//         只给 'r' 会让该写授权变死授权（canWindow 拦），故必须 'w'
//    现 w=20 / r=12 / null=8。
//    ⚠️ 与屏 46 设计稿共 3 格不一致（PMA 材料/劳务、供应商劳务）：
//       屏 46 画「—」，代码是「r / r / w」。属设计稿滞后，待设计稿侧同步。
//       代码以两份 Spec 的书面裁决为准 —— 设计稿的 8×5 是汇总视图，
//       汇总时漏掉了「档案层已授予的权限」。
//    注意：工程预算窗口是【一列】eng_budget，不是「工程+预算」两列（Spec A 裁决）。
// ---------------------------------------------------------------------------
export const WINDOW_MATRIX = {
  OWNER:         { eng_budget: 'w', mat_budget: 'w', labor_budget: 'w', drawings: 'r', build_log: 'r' },
  // 【2026-12-07 修正】mat_budget / labor_budget 由 null 改为 'r'。
  // 原值与 Spec_B §六「新增 3 角色在档案矩阵里的权限」冲突：那里裁决
  // PROJECT_ADMIN 对除 acceptance 外的 8 类档案均可读（含 material_contract /
  // labor_agreement / settlement）。若窗口层为 null，启用 windowAcl 后
  // canWindow ∧ canArchive 会把 PMA 对这三类档案的读权限收紧成不可见——
  // 与 Spec_B 的书面裁决矛盾。两格改 'r' 后，该类冲突清零。
  // （当时还剩 SUPPLIER×settlement 一条，已由下方 SUPPLIER 行的修正一并解决。）
  PROJECT_ADMIN: { eng_budget: 'w', mat_budget: 'r', labor_budget: 'r', drawings: 'r', build_log: 'w' },
  DESIGN:        { eng_budget: 'w', mat_budget: null, labor_budget: null, drawings: 'w', build_log: 'r' },
  SUPERVISOR:    { eng_budget: null, mat_budget: null, labor_budget: null, drawings: 'r', build_log: 'w' },
  // 【2026-12-07 修正】labor_budget 由 null 改 'w'（不是 'r'）。
  // 依据链：
  //   ① ARCHIVE_WRITE_ROLES.settlement 含 SUPPLIER（auth.js:276）—— 显式授予写权限
  //   ② ARCHIVE_MATRIX.settlement.SUPPLIER = 'r'（auth.js:243）—— 可读
  //   ③ settlement 按 Spec_A:117 归 labor_budget
  // 若窗口只给 'r'，canWindow(role,col,'w') 为 false，①的写授权会变成死授权
  // （canWriteArchive 过、canWindow 拦），供应商实际写不进结算。
  // 给 'w' 后该写授权才生效；且不失控 —— 同窗口的 labor_agreement 在
  // ARCHIVE_MATRIX 里对 SUPPLIER 是 null，档案层会挡住。
  // 与 CONTRACTOR 一致：两者都是 settlement 的写者，都在劳务窗口持 'w'。
  SUPPLIER:      { eng_budget: null, mat_budget: 'w', labor_budget: 'w', drawings: 'r', build_log: 'r' },
  CONTRACTOR:    { eng_budget: null, mat_budget: null, labor_budget: 'w', drawings: 'r', build_log: 'w' },
  AI_BUDGET:     { eng_budget: 'w', mat_budget: 'w', labor_budget: 'w', drawings: 'r', build_log: 'r' },
  AI_DOC:        { eng_budget: 'w', mat_budget: 'w', labor_budget: 'w', drawings: 'w', build_log: 'w' },
};

/**
 * 窗口准入判定（纯函数）。
 * @param {string} role 角色 key（如 'OWNER' / 'AI_DOC'）
 * @param {string} col  窗口/资源列 key（如 'eng_budget' / 'drawings'）
 * @param {'r'|'w'} op  操作：'r' 读（写 ⊇ 读） / 'w' 写
 * @returns {boolean}
 */
export function canWindow(role, col, op = 'r') {
  // 平台管理员是平台域主体，全域放行（与 auth.js can()/canArchive() 的 ADMIN 短路一致）
  if (role === 'ADMIN') return true;
  if (!MATRIX_COLS.includes(String(col))) return false; // 未知列 fail-closed
  const cell = WINDOW_MATRIX[role] && WINDOW_MATRIX[role][col];
  if (op === 'w') return cell === 'w';
  return cell === 'r' || cell === 'w'; // 写 ⊇ 读
}

// ---------------------------------------------------------------------------
// 五、windowOf(endpoint)：pathname → 窗口列（Spec A §六 / 接入规范 §二）
//    返回 null = 不进窗口矩阵（继续走 isDesignated / MATRIX）。
//
//    重要边界（接入规范 §六.2）：windowOf 只吃【pathname】，档案 type 分窗口
//    走 windowForArchiveType(type)，两者不可混用——因为 /api/archives 与
//    /api/flow/contracts 是「单端点按 type 分流」到不同窗口，pathname 无法唯一映射。
// ---------------------------------------------------------------------------
const PATHNAME_WINDOW = {
  // eng_budget 工程预算窗口
  budgets: 'eng_budget',  // /api/budgets (v1 预算资源)
  quotes: 'eng_budget',   // /api/flow/quotes（工程量报价清单，flow S-01~S-06）
  // mat_budget 材料预算窗口
  materials: 'mat_budget', // /api/materials (v1 材料资源)
  // build_log 施工日志（资源库）
  progress: 'build_log',  // /api/progress (v1 施工进度)
  plans: 'build_log',     // /api/flow/plans（施工计划/方案/材料计划/开工报告）
  daily: 'build_log',     // /api/archive/daily（每日归档/三色灯/周计划卡）
};

/**
 * 归一化 pathname → 窗口列 key；命中返回 key，否则返回 null（不进矩阵）。
 * 归一化规则（选项 b，团队 lead 推荐）：去掉 '/api/' 前缀 → 剥 'flow/' 前缀 →
 * 剥 'archive/' 前缀 → 精确查 PATHNAME_WINDOW。表内 key 只需一份，最干净。
 * 容错：忽略大小写与末尾斜杠。
 * @param {string} endpoint 端点 pathname（如 '/api/flow/quotes' / '/api/budgets' / '/api/archive/daily'）
 * @returns {string|null}
 */
export function windowOf(endpoint) {
  let token = String(endpoint == null ? '' : endpoint)
    .trim()
    .toLowerCase()
    .replace(/^\/api\//, '')
    .replace(/\/$/, '');
  if (token.startsWith('flow/')) token = token.slice('flow/'.length);
  if (token.startsWith('archive/')) token = token.slice('archive/'.length);
  return PATHNAME_WINDOW[token] || null;
}

// ---------------------------------------------------------------------------
// 六、windowForArchiveType(type)：档案 type → 窗口列（接入规范 §六.3）
//     /api/archives、/api/flow/contracts 是「单端点按 type 分流」，pathname 覆盖不了，
//     由路由 spec 用本函数按 type 取列再显式传 spec.window。
//     未列出的档案 type（documents / warranty / acceptance）不属于窗口矩阵 → null。
// ---------------------------------------------------------------------------
const ARCHIVE_TYPE_WINDOW = {
  budget: 'eng_budget',            // 工程预算
  project_contract: 'eng_budget',  // 项目合同（S-06 工程预算窗口签署）
  material_contract: 'mat_budget', // 材料合同
  labor_agreement: 'labor_budget', // 劳务协议
  settlement: 'labor_budget',      // 工程结算（施工回传）
  drawings: 'drawings',            // 工程图纸（版本锁定）
};

/**
 * 档案 type → 窗口列；命中返回 key，否则返回 null（不进矩阵）。
 * @param {string} type 档案 type（如 'material_contract' / 'settlement' / 'documents'）
 * @returns {string|null}
 */
export function windowForArchiveType(type) {
  const key = String(type == null ? '' : type).trim().toLowerCase();
  return ARCHIVE_TYPE_WINDOW[key] || null;
}

/**
 * 席位成员判定（纯函数）：userId 是否属于某窗口的 seats。
 * 用于「窗口物理隔离」层（Spec A §二 语义：非席位成员 → 403 且不返回明文）。
 * 注意：M2 只提供判定原语，不落库席位；实际席位数据在 M3 的 budgetWindow.seats 落库后
 * 由调用方把「该组该窗口的席位 userId 集合」传进来比对。
 * @param {string} role        角色 key
 * @param {string} windowKey   窗口 key（eng_budget / mat_budget / labor_budget）
 * @returns {boolean} 该角色是否在该窗口的席位模板里（不含 ADMIN）
 */
export function windowSeatAllows(role, windowKey) {
  const w = WINDOWS.find((x) => x.key === windowKey);
  if (!w) return false; // 资源库无席位维度，fail-closed
  return Array.isArray(w.seats) && w.seats.includes(role);
}
