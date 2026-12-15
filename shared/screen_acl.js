/**
 * shared/screen_acl.js · 48 屏 × 角色 准入表（菜单级门禁）
 *
 * 用途：前端 navigation 按角色隐藏无权进入的屏。
 * 不做这件事的后果：设计师/监理/施工从菜单点进屏 25「材料供应工作台」会撞 403
 * （后端窗口层已拦，但用户看到的是"点进去报错"而不是"菜单里没有"）。
 *
 * ---------------------------------------------------------------------------
 * 设计方法（三层推导，冲突逐条裁决）
 * ---------------------------------------------------------------------------
 * ① 基础层：窗口归属。每屏绑定的主要 API 落在哪个窗口列 → 该屏归该窗口。
 *    准入 = WINDOW_MATRIX[role][col] !== null（沿用已启用的窗口矩阵，不另造一套）。
 * ② 校验层：设计稿 public/v2/index.html 的 unit-role 文字标注。
 *    两者不一致的屏逐条列出并裁决（见 CONFLICTS 注释）。
 * ③ 特例层：少数屏不属任何窗口（登录、账号、审计、消息），单独给白名单。
 *
 * ---------------------------------------------------------------------------
 * 角色代码与设计稿文字的对应（unit-role 是自由文本，此处做归一）
 * ---------------------------------------------------------------------------
 *   业主 → OWNER              设计 / 设计师 → DESIGN
 *   监理 / 监理员 → SUPERVISOR  供应商 / 材料供应商 → SUPPLIER
 *   施工 / 劳务施工人员 → CONTRACTOR   项管 / 项目管理员 → PROJECT_ADMIN
 *   AI / AI 预算员 → AI_BUDGET   AI 资料员 → AI_DOC
 *   平台系统管理员 / 平台治理 → ADMIN  全体角色 → ALL  通用 → AUTHED（登录即可）
 */

import { WINDOW_MATRIX } from './window_acl.js';

/** 后端 9 个角色（与 auth.js ROLES 同序，ADMIN 单列） */
export const SCREEN_ROLES = [
  'OWNER', 'PROJECT_ADMIN', 'DESIGN', 'SUPERVISOR',
  'SUPPLIER', 'CONTRACTOR', 'AI_BUDGET', 'AI_DOC', 'ADMIN',
];

/**
 * 屏 → 准入定义
 *
 * grant 三种形态：
 *   { all: true }            登录即可（含全部业务角色）
 *   { admin: true }          仅平台管理员
 *   { window: 'eng_budget' } 按窗口矩阵推导（该窗口非 null 的角色可进）
 *   { roles: [...] }         显式白名单（用于窗口无法覆盖的特例）
 *
 * where 表示该屏所需的其他条件（仅作注释，不参与判定）
 */
export const SCREEN_ACL = {
  // ── 屏 1–9：入口与平台管理 ────────────────────────────────────────
  1: { grant: { all: true }, note: '登录与身份选择。未登录也可见 → 不参与菜单门禁' },
  2: { grant: { roles: ['PROJECT_ADMIN'] }, note: '项目管理员激活与项目注册' },
  3: { grant: { all: true }, note: '我的 · 账号与权限。任何登录用户都能看自己的账号' },
  4: { grant: { admin: true }, note: '90 个项目组总览' },
  5: { grant: { admin: true }, note: '新建空置项目组' },
  6: { grant: { admin: true }, note: '立项资料审核' },
  7: { grant: { admin: true }, note: '角色准入审核' },
  8: { grant: { admin: true }, note: '项目启动运行' },
  9: { grant: { admin: true }, note: '归档查核与一键清理（含 EP-64 ADMIN_ONLY）' },

  // ── 屏 10–15：项目管理员工作台 ──────────────────────────────────
  10: { grant: { roles: ['PROJECT_ADMIN', 'OWNER'] }, note: '项目组工作台。⚠️ 见 CONFLICTS #7（不是 window:build_log）' },
  11: { grant: { roles: ['PROJECT_ADMIN', 'OWNER'] }, note: '组内成员与业主自聘——业主也需查看成员' },
  12: { grant: { window: 'eng_budget' }, note: '管理合同与平台租约（project_contract → eng_budget）' },
  13: { grant: { window: 'eng_budget' }, note: '在线交易与多方议价（flow/quotes → eng_budget）' },
  14: { grant: { window: 'eng_budget' }, note: '竣工归档申请——⚠️ 见 CONFLICTS #1' },
  15: { grant: { roles: ['PROJECT_ADMIN', 'OWNER'] }, note: '平台协同 @ 工单（service chat）' },

  // ── 屏 16–22：业主域 ────────────────────────────────────────────
  16: { grant: { roles: ['OWNER'] }, note: '业主工作台 · AI 反馈' },
  17: { grant: { window: 'drawings' }, note: '项目资料 · 版本锁定（drawings）。设计稿 业主/设计/监理' },
  18: { grant: { window: 'build_log' }, note: '施工计划与 AI 偏差（progress → build_log）。⚠️ 见 CONFLICTS #2' },
  19: { grant: { roles: ['OWNER', 'SUPPLIER'] }, note: '材料合约 · 分级解锁（material_contract → mat_budget）' },
  20: { grant: { roles: ['OWNER', 'SUPERVISOR'] }, note: '竣工验收 · 质保起算（warranty 不在窗口矩阵）' },
  21: { grant: { all: true }, note: '项目交流 @项目管理员。全体角色' },
  22: { grant: { roles: ['PROJECT_ADMIN', 'OWNER', 'AI_BUDGET', 'AI_DOC'] }, note: 'AI 智能体中心。与后端 AGENT_ROSTER_ROLES'
    + '（OWNER / PROJECT_ADMIN / ADMIN / AI_BUDGET / AI_DOC）同口径。ADMIN 不列在 roles 里不是漏写 ——'
    + ' canEnterScreen 对 ADMIN 全域放行（engine 侧 canWindow/canArchive 同款短路），不靠白名单列举。'
    + '方案 B（2026-12-15）：AI_BUDGET / AI_DOC 放开入口，但服务端强制收窄 ——'
    + ' GET /api/v2/agents 只返回自己那一行、summary 按自己重算；'
    + ' GET /api/v2/agents/actions 强制 agentId = 登录 userId（不信任 query）。' },

  // ── 屏 23–27：各角色工作台 ──────────────────────────────────────
  23: { grant: { roles: ['DESIGN'] }, note: '设计工作台。⚠️ 见 CONFLICTS #3（工作台只给本职，不用窗口宽判）' },
  24: { grant: { roles: ['SUPERVISOR'] }, note: '监理验收工作台。⚠️ 见 CONFLICTS #8' },
  25: { grant: { roles: ['SUPPLIER'] }, note: '材料供应工作台。⚠️ 见 CONFLICTS #9' },
  26: { grant: { roles: ['CONTRACTOR'] }, note: '现场施工工作台。⚠️ 见 CONFLICTS #10' },
  27: { grant: { admin: true }, note: '平台治理 · 审计与安全' },

  // ── 屏 28–33：工程预算窗口 ──────────────────────────────────────
  28: { grant: { window: 'eng_budget' }, note: '工程预算窗口 · 总览' },
  29: { grant: { roles: ['OWNER'] }, note: '三档预算方案与定档。后端定档端点仅 OWNER' },
  30: { grant: { roles: ['DESIGN', 'AI_BUDGET'] }, note: '设计提资与 AI 初估（estimate 端点限 DESIGN/AI）' },
  31: { grant: { window: 'eng_budget' }, note: '四方商议 · 方案迭代' },
  32: { grant: { roles: ['OWNER'] }, note: '工程预算书（二稿）确认。确认端点限 OWNER' },
  33: { grant: { roles: ['AI_BUDGET', 'OWNER'] }, note: '报价清单拆分与查漏。⚠️ 见 CONFLICTS #4' },

  // ── 屏 34–39：材料 / 劳务预算窗口 ───────────────────────────────
  34: { grant: { window: 'mat_budget' }, note: '材料预算窗口 · 协商' },
  35: { grant: { roles: ['AI_DOC'] }, note: '材料合同 · AI 拟稿与签署' },
  36: { grant: { roles: ['OWNER', 'SUPPLIER', 'PROJECT_ADMIN'] }, note: '材料合同档案 · 只读。⚠️ 见 CONFLICTS #5' },
  37: { grant: { window: 'labor_budget' }, note: '劳务预算窗口 · 协商' },
  38: { grant: { roles: ['AI_DOC'] }, note: '劳务协议 · AI 拟稿与签署' },
  39: { grant: { roles: ['OWNER', 'CONTRACTOR', 'PROJECT_ADMIN', 'SUPPLIER'] }, note: '劳务协议档案 · 只读。⚠️ 见 CONFLICTS #6' },

  // ── 屏 40–48：开工 / 材料 / 施工 ─────────────────────────────────
  40: { grant: { roles: ['PROJECT_ADMIN', 'OWNER'] }, note: '开工流程与开工报告' },
  41: { grant: { roles: ['PROJECT_ADMIN'] }, note: '未签约 · 停组与禁登' },
  42: { grant: { window: 'mat_budget' }, note: '材料到场 · 拍照与签收（materials → mat_budget）' },
  43: { grant: { window: 'build_log' }, note: '施工日报 · 三色灯（dailyArchives → build_log 写）' },
  44: { grant: { window: 'build_log' }, note: '周进度看板 · 三色灯' },
  45: { grant: { roles: ['SUPERVISOR', 'DESIGN', 'OWNER', 'PROJECT_ADMIN'] }, note: '监理现场与设计变更（changes 不在窗口矩阵）' },
  46: { grant: { all: true }, note: '角色权限矩阵。⚠️ 见 CONFLICTS #11（设计稿标「平台治理」，但后端无鉴权）' },
  47: { grant: { roles: ['AI_DOC', 'OWNER', 'SUPPLIER', 'CONTRACTOR'] }, note: '文档签署与只读权限' },
  48: { grant: { window: 'build_log' }, note: '三色灯进度组件（被屏 43/44 嵌入，也单独可进）' },
};

/**
 * 与设计稿 unit-role 的冲突逐条裁决
 * 原则：以「后端实际能否通过」为准（否则菜单给了也撞 403），设计稿文字作为意图参考。
 *
 * 【编号约定】屏注释里的「CONFLICTS #N」指**本数组第 N 条**（1 起），不是屏号 ——
 * 屏号看每条自己的 no 字段。条目按发现顺序追加，故 no 不单调（历史上先追加 14/18/23…，
 * 后补 10/24/25/26/46），这是有意保留的：重排会让所有屏注释的 #N 同时失效。
 */
export const CONFLICTS = [
  {
    no: 14, design: '项目管理员', chosen: 'window:eng_budget',
    why: '屏 14「竣工归档申请」调 POST /api/archives（type=acceptance 等）。'
       + 'acceptance 仅 ADMIN 可写（D-03），但屏内其他动作（建文档类档案）PM 可以做。'
       + 'eng_budget 窗口 PM 有 w，故 PM 可进；其余归口角色按窗口判定。',
  },
  {
    no: 18, design: '业主 / 监理', chosen: 'window:build_log',
    why: 'build_log 窗口内：OWNER=只读、SUPERVISOR=读+写、CONTRACTOR=读+写、PROJECT_ADMIN=读+写、'
       + 'DESIGN=只读、SUPPLIER=只读、AI=只读。比设计稿的「业主/监理」宽，'
       + '因为后端 canArchive(progress) 对这些角色都放行，菜单若只给两个角色会让其余人"该能看却进不去"。',
  },
  {
    no: 23, design: '设计', chosen: 'roles:[DESIGN]',
    why: '工作台 = 该角色的操作首页，不是数据窗口，必须显式白名单（同 CONFLICTS #8/#9/#10 的屏 24/25/26）。'
       + '曾写作 window:drawings，那是错的：drawings 列 8 个角色全部非 null'
       + '（OWNER / PROJECT_ADMIN / SUPERVISOR / SUPPLIER / CONTRACTOR / AI_BUDGET 为 r，DESIGN / AI_DOC 为 w），'
       + '而 canEnterScreen 的 window 分支按「读即可」放行（cell === \'r\' || cell === \'w\'），'
       + '若改成 window:drawings，屏 23 会从 1 个角色放宽到 8 个 —— 是权限放宽，不是收窄。'
       + '⚠️ 不要用 window:xxx 推导工作台准入：drawings 列对多数角色为 r，会让工作台被大面积放开。',
  },
  {
    no: 33, design: 'AI 预算员', chosen: 'roles:[AI_BUDGET, OWNER]',
    why: '预算书拆分与拆分确认需 OWNER 终审（books/{id}/confirm）。'
       + '只给 AI_BUDGET 会让业主看不到自己该确认的东西。',
  },
  {
    no: 36, design: '业主 / 供应商', chosen: 'roles:[OWNER, SUPPLIER, PROJECT_ADMIN]',
    why: '设计稿漏了项目管理员。但 ARCHIVE_MATRIX.material_contract.PROJECT_ADMIN = r（Spec_B §六），'
       + '后端允许 PM 读材料合同。若菜单不给 PM，PM 只能靠改 URL 进 —— 与 Spec_B 意图不符。'
       + '⚠️ 这是 2026-12-07 窗口矩阵修正（PMA 的 mat_budget 由 null 改 r）的直接结果。',
  },
  {
    no: 39, design: '业主 / 劳务方', chosen: 'roles:[OWNER, CONTRACTOR, PROJECT_ADMIN, SUPPLIER]',
    why: '同 #36：PM 有 labor_budget 读权限（本轮修正）。'
       + '另加 SUPPLIER —— ARCHIVE_MATRIX.settlement.SUPPLIER=r 且 labor_budget=w，'
       + '供应商要读工程结算（S-07 回传流程），而屏 39 同时列出 labor_agreement 与 settlement 档案。',
  },
  {
    no: 10, design: '项目管理员', chosen: "roles:[PROJECT_ADMIN, OWNER]",
    why: '屏 10 是「项目组工作台」，业务上是 PM 的首页。若用 window:build_log，'
       + '会把 8 个角色全放进来（build_log 除 SUPERVISOR 外都有读权限），明显过宽。'
       + '加 OWNER 是因为屏内含 GET /api/groups?projectId= 与 members，业主需要看本组概况。',
  },
  {
    no: 24, design: '监理', chosen: "roles:[SUPERVISOR]",
    why: '工作台 = 该角色的操作首页，不应按数据窗口宽判。'
       + '若用 window:build_log 会放进 7 个角色，与「监理验收工作台」的定位不符。'
       + '其余角色要看验收数据走屏 18 / 43 / 44 等通用屏。',
  },
  {
    no: 25, design: '供应商', chosen: "roles:[SUPPLIER]",
    why: '材料供应工作台是供应商专属页。若用 window:mat_budget 会把 OWNER / PM / AI 也放进来 —— '
       + '他们看材料数据应走屏 34「材料预算窗口·协商」或屏 42「材料到场」，'
       + '而不是供应商的操作台。这也是窗口准入启用后实际新增 403 的那个屏，'
       + '菜单层精确收窄到 SUPPLIER 后，设计师/监理/施工根本看不到入口。',
  },
  {
    no: 26, design: '施工', chosen: "roles:[CONTRACTOR]",
    why: '现场施工工作台是施工专属页。若用 window:labor_budget，SUPPLIER 因 labor_budget = w'
       + '会被放进来 —— 而供应商不该进施工台（它只是能读工程结算）。'
       + '这正是 2026-12-07 给供应商开 labor_budget=w 的副作用，靠菜单层排掉。',
  },
  {
    no: 46, design: '平台治理', chosen: '{ all: true }',
    why: '设计稿标「平台治理」（暗示仅 ADMIN），但后端 GET /api/v2/meta/permission-matrix '
       + '**没有任何 authorizeV2 调用**（engine.js:4149），只返回纯常量矩阵。'
       + '按"菜单不得比后端更严"的原则选 all:true —— 否则普通角色能通过改 URL 看到，'
       + '却在菜单里找不到，反而奇怪。'
       + '若产品意图确实是"仅管理员可见"，应改后端加鉴权，而不是只改菜单。',
  },
];

/**
 * 判定某角色能否进入某屏。
 * @param {number|string} no 屏号（1~48）
 * @param {string} role 角色代码
 * @returns {boolean}
 */
export function canEnterScreen(no, role) {
  // 未知角色 fail-closed：必须先校验角色合法性，再看 grant。
  // 否则 { all: true } 的屏会让任意字符串（含拼错的角色代码）通过 ——
  // 测试发现：canEnterScreen(1, 'NO_SUCH_ROLE') 曾返回 true。
  if (!SCREEN_ROLES.includes(role)) return false;

  const def = SCREEN_ACL[Number(no)];
  if (!def) return false;              // 未登记的屏 fail-closed
  if (role === 'ADMIN') return true;   // 平台管理员全域放行（与 canWindow / canArchive 的 ADMIN 短路一致）

  const g = def.grant;
  if (g.all) return true;
  if (g.admin) return false;           // 非 ADMIN 且要求 admin
  if (g.window) {
    const cell = WINDOW_MATRIX[role] && WINDOW_MATRIX[role][g.window];
    return cell === 'r' || cell === 'w';
  }
  if (Array.isArray(g.roles)) return g.roles.includes(role);
  return false;                        // 未知 grant 形态 fail-closed
}

/** 某角色可进的屏号列表（升序），供导航过滤 */
export function screensOf(role) {
  return Object.keys(SCREEN_ACL).map(Number).filter((no) => canEnterScreen(no, role)).sort((a, b) => a - b);
}
