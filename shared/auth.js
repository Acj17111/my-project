import crypto from 'node:crypto';
import { LEGACY_MEMBER_FALLBACK, warnIfMissing } from './member_count_warn.js';

export const ROLES = ['ADMIN', 'PROJECT_ADMIN', 'OWNER', 'DESIGN', 'SUPERVISOR', 'SUPPLIER', 'CONTRACTOR', 'AI_BUDGET', 'AI_DOC'];
// R6 修复：显式白名单，不再用 ROLES.filter(非ADMIN)——AI 角色 / PROJECT_ADMIN 不可自助注册
export const PUBLIC_ROLES = ['OWNER', 'DESIGN', 'SUPERVISOR', 'SUPPLIER', 'CONTRACTOR'];
export const ROLE_LABELS = {
  ADMIN: '平台管理员', PROJECT_ADMIN: '项目管理员', OWNER: '业主', DESIGN: '设计', SUPERVISOR: '监理',
  SUPPLIER: '材料供应商', CONTRACTOR: '施工劳务员', AI_BUDGET: 'AI 预算员', AI_DOC: 'AI 资料员',
};

export const PROJECT_STATES = ['DRAFT', 'ACTIVE', 'COMPLETED', 'WARRANTY', 'CLOSED', 'SUSPENDED'];
export const PROJECT_STATE_LABELS = {
  DRAFT: '筹备中', ACTIVE: '施工中', COMPLETED: '已竣工', WARRANTY: '维保中', CLOSED: '已归档', SUSPENDED: '停组禁登',
};
export const PROJECT_TRANSITIONS = {
  DRAFT: ['ACTIVE'], ACTIVE: ['COMPLETED'], COMPLETED: ['WARRANTY', 'ACTIVE'],
  WARRANTY: ['CLOSED'], CLOSED: [],
};

// 权限矩阵：r=读 w=写 d=删；ADMIN 拥有全部权限
// 仅追加 export 关键字（附录 C / 架构 §6.1 建议），键值与 v1 逐字一致（D-01 L0 冻结）。
// v2 资源不使用本矩阵，统一走 ARCHIVE_MATRIX / canArchive / authorizeV2，避免旧端点绕过新边界。
export const MATRIX = {
  OWNER: { projects: 'r', customers: 'r', progress: 'r', budgets: 'r', materials: 'r', changes: 'rw', warranty: 'r', messages: 'rw' },
  // 方案 B（2026-12-16）：DESIGN 增加 budgets:'r'（只读）。原矩阵 DESIGN 无 budgets 键 →
  // GET /api/budgets 403；屏 28/32 data-api 声明了该接口，放开后 DESIGN 可读预算列表。
  // 注意 shapeRecord 对非 ADMIN/OWNER 仍打码 planned/actual（金额不可见），本项仅放开路由准入。
  DESIGN: { projects: 'r', progress: 'r', budgets: 'r', materials: 'r', changes: 'r', messages: 'rw' },
  SUPERVISOR: { projects: 'r', progress: 'r', materials: 'r', changes: 'r', messages: 'rw' },
  SUPPLIER: { projects: 'r', materials: 'rw', changes: 'r', messages: 'rw' },
  CONTRACTOR: { projects: 'r', progress: 'rw', changes: 'r', messages: 'rw' },
};

export function can(role, resource, action) {
  if (role === 'ADMIN') return true;
  const rule = MATRIX[role] && MATRIX[role][resource];
  return !!rule && rule.includes(action);
}

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return { salt, hash };
}

export function verifyPassword(password, salt, expected) {
  try {
    const actual = crypto.scryptSync(String(password), salt, 32);
    const exp = Buffer.from(expected, 'hex');
    return actual.length === exp.length && crypto.timingSafeEqual(actual, exp);
  } catch { return false; }
}

export function newToken() { return crypto.randomBytes(24).toString('base64url'); }
export function newId(prefix, counters) {
  const n = (counters[prefix] = (counters[prefix] || 0) + 1);
  return `${prefix}-${String(n).padStart(3, '0')}`;
}

// X-05：会话令牌候选值。托管/分享网关（CloudStudio Gateway）会剥离或改写入站
// Authorization 头，导致「登录成功但后续请求 401」。因此除标准 Bearer 外，
// 同时接受若干自定义头与 ops_token Cookie；按顺序返回全部候选，由调用方逐个匹配会话。
// 顺序：authorization → x-session-token → x-auth-token → x-access-token → cookie(ops_token)
const TOKEN_HEADERS = ['authorization', 'x-session-token', 'x-auth-token', 'x-access-token'];
export const SESSION_COOKIE = 'ops_token';
export function tokenCandidates(headers) {
  const h = headers || {};
  const out = [];
  const push = (raw) => {
    const v = String(raw).replace(/^Bearer\s+/i, '').trim();
    if (v && !out.includes(v)) out.push(v);
  };
  for (const name of TOKEN_HEADERS) {
    const raw = h[name] !== undefined ? h[name] : h[name.toUpperCase()];
    if (raw) push(raw);
  }
  // Cookie 兜底（网关若连自定义头也过滤时使用）；Node 侧 headers.cookie 形如 "a=1; b=2"
  const cookieRaw = h.cookie !== undefined ? h.cookie : h.Cookie;
  if (cookieRaw) {
    for (const part of String(cookieRaw).split(';')) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      if (part.slice(0, i).trim() !== SESSION_COOKIE) continue;
      let v = part.slice(i + 1).trim();
      try { v = decodeURIComponent(v); } catch { /* 保留原值 */ }
      if (v) push(v);
      break;
    }
  }
  return out;
}

// 数字边界避免把证件号/订单号这类长数字串中的片段误判为手机号
export const PHONE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;
export const ID_RE = /(?<!\d)\d{17}[\dXx](?!\d)/g;
export function maskPhone(text) { return String(text ?? '').replace(PHONE_RE, (m) => `${m.slice(0, 3)}****${m.slice(-4)}`); }
export function maskId(text) { return String(text ?? '').replace(ID_RE, (m) => `${m.slice(0, 4)}**********${m.slice(-4)}`); }
export function maskSensitive(text) { return maskId(maskPhone(text)); }

export function publicUser(u) {
  if (!u) return null;
  // 登录保护相关的内部状态不对外输出。
  // 原先用 `...rest` 全量展开，新增 loginFailCount 后会直接暴露给前端 ——
  // 「该账号被尝试了多少次」属于攻击者可利用的信息（判断是否已被盯上、
  // 离锁定还差几次），必须在服务端这一层就剥掉。
  const { passwordHash, passwordSalt,
          loginFailCount, loginLockedUntil, loginLockedAt,
          ...rest } = u;
  return { ...rest, phone: maskPhone(u.phone) };
}

// 字段裁剪：服务端是唯一边界，前端拿不到的字段不参与渲染
// v1 四分支（customers / budgets / materials / messages）逐字冻结；v2 分支只追加在后面。
// 签名追加可选 ctx（供 T-10 本人角色摘要），v1 传 3 参调用行为完全不变。
export function shapeRecord(resource, row, role, ctx = {}) {
  const r = { ...row };
  /* ---------- v1 四分支 · L0 冻结，不得改写 ---------- */
  if (resource === 'customers' && role !== 'ADMIN') {
    r.phone = maskPhone(r.phone);
    r.email = '***';
    r.masked = true;
  }
  if (resource === 'budgets' && role !== 'ADMIN' && role !== 'OWNER') {
    r.planned = null; r.actual = null; r.masked = true;
  }
  if (resource === 'materials' && !['ADMIN', 'OWNER', 'SUPPLIER'].includes(role)) {
    r.unitPrice = null; r.masked = true;
  }
  if (resource === 'messages') r.content = maskSensitive(r.content);

  /* ---------- v2 追加分支（架构 §5.4 / §6.4，T-10 / T-13 / D-03） ---------- */
  if (resource === 'directMessages') {
    r.content = maskSensitive(r.content);
    if (r.note) r.note = maskSensitive(r.note);
  }

  if (resource === 'archives') {
    // ① 类型级 ACL 二次防御：不可见直接返回 null（调用方丢弃该行），越权不下发任何字段。
    //    主防御在 route 层 canArchive() → 403 PERMISSION_DENIED（AC-06）。
    if (!canArchive(role, r.type)) return null;
    // ② 金额类字段按 budget 读矩阵裁剪（§6.4）：仅 ADMIN / OWNER / DESIGN 可见金额
    if (MONEY_ARCHIVE_TYPES.includes(r.type) && !canMoneyArchive(role)) {
      r.amount = null; r.planned = null; r.actual = null; r.unitPrice = null; r.masked = true;
    }
    // ③ 文本双打码
    if (r.note) r.note = maskSensitive(r.note);
    if (r.title) r.title = maskSensitive(r.title);
    // ④ 服务端内部结构绝不下发
    delete r.diskKey; delete r.filePath; delete r.manifestPath; delete r.manifestKey;
  }

  if (resource === 'attachments') {
    delete r.diskKey; delete r.filePath;
    if (r.fileName) r.fileName = maskSensitive(r.fileName);
  }

  if (resource === 'groups' || resource === 'groupMembers' || resource === 'designatedMembers') {
    if (role !== 'ADMIN') {
      // T-10：非 ADMIN 省略 designatedMembers / 他人 userId 全量，只给 memberCount + 本人角色摘要。
      const dm = r.designatedMembers || (r.ownerId ? r : null);
      const selfRole = selfGroupRoleOf(dm, ctx && ctx.userId);
      delete r.designatedMembers;
      delete r.memberIds;
      delete r.ownerId; delete r.designId; delete r.supervisorId;
      delete r.supplierIds; delete r.contractorIds;
      delete r.projectAdminId; delete r.aiBudgetIds; delete r.aiDocIds; // M3 席位扩展：补删新席位 userId（T-10）

      /*
       * memberCount 实时计算（方案 B）。
       *
       * 【演进历史，写清来龙去脉避免回退】
       *   V0：r.memberCount = r.memberCount == null ? 10 : r.memberCount
       *       —— 魔数兜底，席位规则改了不会跟着变，缺失被静默伪装成正常值
       *   A′：常量 + 缺失告警，返回值仍为 10
       *       —— 让问题可见，但兜底值仍可能不等于真实人数
       *   B ：走 ctx.liveMemberCount 实时计算，**彻底不再读存量字段**
       *       —— 组里有几个人，就按当前席位算几个人，无默认值、无后备值
       *
       * 【为什么必须由 ctx 注入】
       * shapeRecord 是纯脱敏函数，不持有 engine、也拿不到 idx。
       * 计数口径（designatedIds）只存在于 engine 侧，硬编码到这里会造成第二份实现。
       * 故由 engine.shapeV2 注入 ctx.liveMemberCount，本函数只负责调用。
       *
       * 【拿不到实时计算器时怎么办】
       * 保留 warnIfMissing 分支作为**可观测的降级**，而不是静默给一个数字：
       * 该分支只应在「有人绕过 engine.shapeV2 直接调用 shapeRecord」时触发，
       * 属于接入错误。此时仍然返回一个安全值保证接口不返回 null（前端兼容），
       * 但会发告警，让这类调用立刻暴露出来。正常链路下这条分支永远不会走到。
       */
      const liveCount = ctx && typeof ctx.liveMemberCount === 'function' ? ctx.liveMemberCount : null;
      if (liveCount) {
        const groupKey = r.code || r.groupCode || r.projectId || r.id;
        const n = liveCount(groupKey);
        r.memberCount = Number.isFinite(n) && n >= 0 ? n : 0;
        // 实时值即真实值，不存在"兜底"语义，故显式清掉可能残留的标记
        delete r.memberCountFallback;
      } else {
        const groupKey = r.code || r.groupCode || r.projectId || r.id || '(unknown)';
        warnIfMissing({
          groupKey,
          resource,
          role,
          actualValue: LEGACY_MEMBER_FALLBACK,
          source: 'shared/auth.js:shapeRecord(no liveMemberCount)',
          onWarn: ctx && ctx.onMemberCountMissing,
        });
        r.memberCount = LEGACY_MEMBER_FALLBACK;
        r.memberCountFallback = true;
      }
      r.selfGroupRole = selfRole;
      r.membersVisible = false;
    }
  }

  if (resource === 'groupAccounts') {
    delete r.passwordHash; delete r.passwordSalt;
    r.phone = maskPhone(r.phone);
    if (r.credential) r.credential = maskSensitive(r.credential);
  }

  if (resource === 'serviceChats' || resource === 'notifications') {
    if (r.content) r.content = maskSensitive(r.content);
    if (r.body) r.body = maskSensitive(r.body);
  }

  if (resource === 'quotes' || resource === 'contracts') {
    // Q-16 / N-01：报价清单与合同是「定向流程单据」，不是 budget 档案，不受 54 格金额裁剪；
    // 否则 SUPPLIER / CONTRACTOR（budget 读矩阵为「无」）收到的 unitPrice 会全为 null，
    // 直接切断用户第 13 条 S-05 发送报价清单 / S-06 回复议价。
    // 其可见性由 backend 路由层按「该单据指定收发双方 + 本组 OWNER + ADMIN」判定，此处仅做文本脱敏。
    if (r.note) r.note = maskSensitive(r.note);
  }

  if (resource === 'plans' || resource === 'flowSteps' || resource === 'flowStates') {
    if (r.content) r.content = maskSensitive(r.content);
    if (r.note) r.note = maskSensitive(r.note);
  }

  if (resource === 'sealedPackages' && role !== 'ADMIN') {
    delete r.manifestKey; delete r.backupRef; delete r.auditTrail;
    delete r.clearedCounts; delete r.packageBytes;
    r.summaryOnly = true;
  }

  if (resource === 'dailyArchives') {
    delete r.diskKey; delete r.filePath;
    if (Array.isArray(r.texts)) {
      r.texts = r.texts.map((t) => ({ ...t, content: maskSensitive(t && t.content) }));
    }
  }

  return r;
}

/* ==========================================================================
 * v2 追加导出（附录 A / 架构 §6.1 / D-03 / D-04 / T-13）
 * 全部为配置化常量与纯函数，不写死在前端；v1 既有导出一个不少、一个不改。
 * ========================================================================== */

/** 9 类档案 type 枚举（产品 RK-01~09，原样采用） */
export const ARCHIVE_TYPES = [
  'project_contract', 'material_contract', 'labor_agreement',
  'drawings', 'documents', 'budget', 'settlement', 'warranty', 'acceptance',
];

export const ARCHIVE_LABELS = {
  project_contract: '项目合同', material_contract: '材料合同', labor_agreement: '劳务协议',
  drawings: '工程图纸', documents: '工程资料', budget: '工程预算',
  settlement: '工程结算', warranty: '工程维保', acceptance: '竣工验收单',
};

/**
 * 9 类档案 × 9 角色「读」矩阵 —— 81 格（M1 由 6 角色扩为 9 角色，Spec B §六）。
 * 结构：ARCHIVE_MATRIX[type][role]；'r' = 可查看，null = 表中「—」（不可查看，越权须 403）。
 * 合计 81 格：'r' = 55、null = 26（其中原始 6 角色的 54 格保持不变：r=31 / null=23）。
 * ★ acceptance 仅 ADMIN 可读，其余 8 角色（含 3 个新角色）全为 null —— 禁止放宽（Q-05 / D-03）。
 * ★ 新 3 角色（PROJECT_ADMIN / AI_BUDGET / AI_DOC）对「其余 8 类」均读 'r'（Spec B §六）。
 * ★ 流程参与 ≠ 资料可见；能下载 ⊆ 能查看（F-09）。
 *
 * 注意：本常量按 type 索引。
 * 【按角色取可读类型请用 `visibleArchiveTypes(role)`】—— 它内部走 canArchive，
 * 与真正的权限判定同一入口，是当前全项目唯一在用的方式。
 *
 * 本文件另有一个 `ARCHIVE_READ_ROLES`（见下），是启动时算好的 role→type[] 快照。
 * 它**代码零引用、也不再推荐使用**：快照在矩阵动态变化时会失真，而函数版每次现算。
 * 保留它只是为了「按角色一眼看全貌」的查阅用途，勿在新代码里依赖。
 */
export const ARCHIVE_MATRIX = {
  project_contract:  { ADMIN: 'r', PROJECT_ADMIN: 'r', OWNER: 'r', DESIGN: null, SUPERVISOR: null, SUPPLIER: null, CONTRACTOR: null, AI_BUDGET: 'r', AI_DOC: 'r' },
  material_contract: { ADMIN: 'r', PROJECT_ADMIN: 'r', OWNER: 'r', DESIGN: null, SUPERVISOR: null, SUPPLIER: 'r', CONTRACTOR: null, AI_BUDGET: 'r', AI_DOC: 'r' },
  labor_agreement:   { ADMIN: 'r', PROJECT_ADMIN: 'r', OWNER: 'r', DESIGN: null, SUPERVISOR: null, SUPPLIER: null, CONTRACTOR: 'r', AI_BUDGET: 'r', AI_DOC: 'r' },
  drawings:          { ADMIN: 'r', PROJECT_ADMIN: 'r', OWNER: 'r', DESIGN: 'r', SUPERVISOR: 'r', SUPPLIER: 'r', CONTRACTOR: 'r', AI_BUDGET: 'r', AI_DOC: 'r' },
  documents:         { ADMIN: 'r', PROJECT_ADMIN: 'r', OWNER: 'r', DESIGN: 'r', SUPERVISOR: 'r', SUPPLIER: 'r', CONTRACTOR: 'r', AI_BUDGET: 'r', AI_DOC: 'r' },
  budget:            { ADMIN: 'r', PROJECT_ADMIN: 'r', OWNER: 'r', DESIGN: 'r', SUPERVISOR: null, SUPPLIER: null, CONTRACTOR: null, AI_BUDGET: 'r', AI_DOC: 'r' },
  settlement:        { ADMIN: 'r', PROJECT_ADMIN: 'r', OWNER: 'r', DESIGN: null, SUPERVISOR: null, SUPPLIER: 'r', CONTRACTOR: 'r', AI_BUDGET: 'r', AI_DOC: 'r' },
  warranty:          { ADMIN: 'r', PROJECT_ADMIN: 'r', OWNER: 'r', DESIGN: null, SUPERVISOR: 'r', SUPPLIER: null, CONTRACTOR: null, AI_BUDGET: 'r', AI_DOC: 'r' },
  acceptance:        { ADMIN: 'r', PROJECT_ADMIN: null, OWNER: null, DESIGN: null, SUPERVISOR: null, SUPPLIER: null, CONTRACTOR: null, AI_BUDGET: null, AI_DOC: null },
};

/**
 * 按角色视图：role → 可读 type[]（启动时一次性算好的快照）。
 *
 * 【保留但不在代码中使用 —— 2026-12-06 核查】全库零引用，实际判定一律走
 * visibleArchiveTypes(role)（内部 canArchive，与权限判定同一入口）。
 * 保留用途：仅作「按角色一眼看全貌」的查阅表；**新代码请勿依赖**，
 * 因为它是启动快照，矩阵若在运行期变化（如按租户定制）会失真。
 *
 * 原别名为 `ARCHIVE_MATRIX_BY_ROLE`，因与本职完全重复且零引用，已删除。
 */
export const ARCHIVE_READ_ROLES = ROLES.reduce((acc, role) => {
  acc[role] = ARCHIVE_TYPES.filter((t) => ARCHIVE_MATRIX[t][role] === 'r');
  return acc;
}, {});

/**
 * 写权限映射（T-13 冻结裁决 + D-02 W1~W5），配置化常量，不写死在前端。
 * 结构：ARCHIVE_WRITE_ROLES[type] → role[]；所有写另需满足
 * 「本组指定成员 + 正确 projectId + Idempotency-Key + 审计 fail-closed」。
 * 全部满足「写 ⊆ 读」（由 canWriteArchive 首行强制）。
 */
export const ARCHIVE_WRITE_ROLES = {
  project_contract:  ['ADMIN', 'OWNER'],
  // AI_DOC：材料合同「AI 拟稿与签署」的责任人（48 屏 §屏 35）——
  // 此前该角色在《窗口层 5 列全 w》却在档案层被拦，链路断裂（见 window_acl.js 注释）。
  material_contract: ['ADMIN', 'OWNER', 'SUPPLIER', 'AI_DOC'],
  // AI_DOC：劳务协议「AI 拟稿与签署」（屏 38），理由同上。
  labor_agreement:   ['ADMIN', 'OWNER', 'CONTRACTOR', 'AI_DOC'],
  // AI_DOC：图纸库上传（屏 40 增强项点名「AI 资料员上传图纸库」）。
  drawings:          ['ADMIN', 'DESIGN', 'AI_DOC'],
  // AI_DOC：施工计划表 / 材料到场计划表 / 施工方案 / 开工报告，四者在数据模型上
  // 都落在 documents 一类（9 类档案无更细粒度），故一并授权。
  documents:         ['ADMIN', 'DESIGN', 'SUPERVISOR', 'AI_DOC'],
  budget:            ['ADMIN', 'DESIGN'],
  settlement:        ['ADMIN', 'SUPPLIER', 'CONTRACTOR'],
  warranty:          ['ADMIN', 'SUPERVISOR'],
  acceptance:        ['ADMIN'], // 仅 ADMIN（D-03 / W5）
};

/**
 * 按角色视图（T-13 裁决原文口径）：role → 可写 type[]。
 *
 * 【保留但代码不引用 —— 2026-12-06 核查】全库零引用，实际写判定走
 * canWriteArchive(role, type)（内部先强制「写 ⊆ 读」W2，再查 ARCHIVE_WRITE_ROLES）。
 * 保留用途：它是 T-13 冻结裁决的**完整表格化表达**，九个角色一眼可见谁可写哪类，
 * 删掉反而丢失这份可核对的信息。**新代码请用 canWriteArchive，勿直接查本表** ——
 * 直接查会绕过「写 ⊆ 读」的前置校验。
 */
export const ARCHIVE_WRITE_BY_ROLE = {
  ADMIN: ARCHIVE_TYPES.slice(),
  PROJECT_ADMIN: [],
  OWNER: ['project_contract', 'material_contract', 'labor_agreement'],
  DESIGN: ['drawings', 'documents', 'budget'],
  SUPERVISOR: ['documents', 'warranty'],
  SUPPLIER: ['material_contract', 'settlement'],
  CONTRACTOR: ['labor_agreement', 'settlement'],
  AI_BUDGET: [],
  // AI_DOC：四类文书（材料合同 / 劳务协议 / 图纸 / 工程资料）。
  // 与 ARCHIVE_WRITE_ROLES 反向一致 —— 本表仅供查阅，改动须同步另一表。
  AI_DOC: ['material_contract', 'labor_agreement', 'drawings', 'documents'],
};

/** 10 个主步骤（严格对齐纪要第 13 条 10 个编号，D-04 双层口径） */
export const FLOW_MAIN_STEPS = [
  { key: 'S-01', label: '协商投入预算', actions: ['业主与设计协商投入预算'], ownerRoles: ['OWNER', 'DESIGN'], approverRoles: ['OWNER'], artifacts: ['budget 草稿'], subStages: ['WF_01_BUDGET_NEGOTIATION'] },
  { key: 'S-02', label: '调整并确认施工图纸', actions: ['调整并确认符合业主方案的施工图纸'], ownerRoles: ['DESIGN'], approverRoles: ['OWNER'], artifacts: ['drawings'], subStages: ['WF_02_DRAWING_CONFIRMED'] },
  { key: 'S-03', label: '录入施工信息并同步预算', actions: ['录入施工地址/楼层/位置/垂直运输信息', '同步工程预算'], ownerRoles: ['DESIGN', 'ADMIN'], approverRoles: ['OWNER'], artifacts: ['documents', 'budget'], subStages: ['WF_03_SITE_INFO_SYNCED'] },
  { key: 'S-04', label: '审图算量生成预算表与业主总价确认', actions: ['审图/列清单/计算工程量/套单价/生成预算表', '业主总价确认'], ownerRoles: ['DESIGN'], approverRoles: ['OWNER'], artifacts: ['budget', 'ownerPriceConfirmed'], subStages: ['WF_04_BUDGET_TABLE_READY', 'WF_05_OWNER_PRICE_CONFIRMED'] },
  { key: 'S-05', label: '向指定成员发送工程量报价清单', actions: ['向指定材料供应/施工人员单向发送工程量报价清单'], ownerRoles: ['DESIGN', 'ADMIN'], approverRoles: [], artifacts: ['quotes', 'documents'], subStages: ['WF_06_QUOTE_SENT'] },
  { key: 'S-06', label: '回复议价、报价确定与合同签署', actions: ['回复业主/互相议价', '报价确定/合同协议签署'], ownerRoles: ['SUPPLIER', 'CONTRACTOR', 'OWNER'], approverRoles: ['OWNER'], artifacts: ['project_contract', 'material_contract', 'labor_agreement'], subStages: ['WF_07_NEGOTIATING', 'WF_08_CONTRACT_SIGNED'] },
  { key: 'S-07', label: '回传材料合同/劳务协议/工程结算', actions: ['回传材料合同、劳务协议和工程结算'], ownerRoles: ['SUPPLIER', 'CONTRACTOR'], approverRoles: ['ADMIN', 'OWNER'], artifacts: ['material_contract', 'labor_agreement', 'settlement'], subStages: ['WF_09_SETTLEMENT_RETURNED'] },
  { key: 'S-08', label: '编写施工计划表与施工方案', actions: ['依据施工图编写施工计划表、施工方案'], ownerRoles: ['CONTRACTOR', 'DESIGN'], approverRoles: ['SUPERVISOR', 'ADMIN'], artifacts: ['documents'], subStages: ['WF_10_PLAN_READY'] },
  { key: 'S-09', label: '核实工程量并制定材料计划表', actions: ['按施工计划表核实材料工程量并制定材料计划表'], ownerRoles: ['CONTRACTOR', 'SUPPLIER'], approverRoles: ['SUPERVISOR', 'ADMIN'], artifacts: ['documents'], subStages: ['WF_11_MATERIAL_PLAN_READY'] },
  { key: 'S-10', label: '形成开工报告后启动工程', actions: ['形成项目开工报告', '启动项目工程（DRAFT→ACTIVE 仅 ADMIN）'], ownerRoles: ['CONTRACTOR', 'ADMIN'], approverRoles: ['ADMIN'], artifacts: ['documents', 'startReport'], subStages: ['WF_12_START_REPORT_READY'] },
];

/** 12 个可独立验收的流程子状态（D-04；项目主状态机不被替代） */
export const FLOW_SUB_STAGES = [
  { key: 'WF_01_BUDGET_NEGOTIATION',   order: 1,  mainStep: 'S-01',  label: '预算协商',       guard: null, ownerRoles: ['OWNER', 'DESIGN'], requiredArtifacts: ['budget'] },
  { key: 'WF_02_DRAWING_CONFIRMED',    order: 2,  mainStep: 'S-02',  label: '施工图确认',     guard: null, ownerRoles: ['DESIGN', 'OWNER'], requiredArtifacts: ['drawings'] },
  { key: 'WF_03_SITE_INFO_SYNCED',     order: 3,  mainStep: 'S-03',  label: '施工信息同步',   guard: null, ownerRoles: ['DESIGN', 'ADMIN'], requiredArtifacts: ['documents', 'budget'] },
  { key: 'WF_04_BUDGET_TABLE_READY',   order: 4,  mainStep: 'S-04',  label: '预算表生成',     guard: null, ownerRoles: ['DESIGN'], requiredArtifacts: ['budget'] },
  { key: 'WF_05_OWNER_PRICE_CONFIRMED', order: 5, mainStep: 'S-04',  label: '业主总价确认',   guard: 'C1', ownerRoles: ['OWNER', 'ADMIN'], requiredArtifacts: ['ownerPriceConfirmed'] },
  { key: 'WF_06_QUOTE_SENT',           order: 6,  mainStep: 'S-05',  label: '定向报价清单发送', guard: 'C1', ownerRoles: ['DESIGN', 'ADMIN'], requiredArtifacts: ['quotes'] },
  { key: 'WF_07_NEGOTIATING',          order: 7,  mainStep: 'S-06',  label: '回复与议价',     guard: null, ownerRoles: ['SUPPLIER', 'CONTRACTOR', 'OWNER'], requiredArtifacts: ['quotes'] },
  { key: 'WF_08_CONTRACT_SIGNED',      order: 8,  mainStep: 'S-06',  label: '报价确定与合同签署', guard: 'C4', ownerRoles: ['OWNER', 'SUPPLIER', 'CONTRACTOR'], requiredArtifacts: ['contracts'] },
  { key: 'WF_09_SETTLEMENT_RETURNED',  order: 9,  mainStep: 'S-07',  label: '结算与合同回传', guard: 'C4', ownerRoles: ['SUPPLIER', 'CONTRACTOR'], requiredArtifacts: ['settlement'] },
  { key: 'WF_10_PLAN_READY',           order: 10, mainStep: 'S-08',  label: '施工计划与方案', guard: 'C6', ownerRoles: ['CONTRACTOR', 'DESIGN'], requiredArtifacts: ['plans'] },
  { key: 'WF_11_MATERIAL_PLAN_READY',  order: 11, mainStep: 'S-09',  label: '材料计划表',     guard: 'C6', ownerRoles: ['CONTRACTOR', 'SUPPLIER'], requiredArtifacts: ['plans'] },
  { key: 'WF_12_START_REPORT_READY',   order: 12, mainStep: 'S-10',  label: '项目开工报告',   guard: 'C2', ownerRoles: ['CONTRACTOR', 'ADMIN'], requiredArtifacts: ['startReport'] },
];

/** 流程硬门禁 C1~C8（产品 §6.3） */
export const FLOW_GUARDS = [
  { key: 'C1', stage: 'WF_05_OWNER_PRICE_CONFIRMED', description: '未经业主总价确认（WF_05），不得发送工程量报价清单（S-05/WF_06）', errCode: 'FLOW_STAGE_NOT_READY', http: 409 },
  { key: 'C2', stage: 'WF_12_START_REPORT_READY', description: '未形成项目开工报告（WF_12），不得启动工程 / 不得 DRAFT→ACTIVE；非管理员一律 403', errCode: 'FLOW_STAGE_NOT_READY', http: 409 },
  { key: 'C3', stage: 'WF_06_QUOTE_SENT', description: 'S-05 收件人必须是本组 designatedMembers 中指定的材料供应/施工人员，且唯一 toUserId', errCode: 'NOT_GROUP_MEMBER', http: 403 },
  { key: 'C4', stage: 'WF_08_CONTRACT_SIGNED', description: '报价确定/合同协议签署（WF_08）未达成，不得进入 S-07 回传结算', errCode: 'FLOW_STAGE_NOT_READY', http: 409 },
  { key: 'C5', stage: 'WF_09_SETTLEMENT_RETURNED', description: 'S-07 回传的 3 类档案必须写入对应 RK，且可见性受 54 格读矩阵约束（按 ownerRoles 分别回传，非单一角色回全 3 类）', errCode: 'PERMISSION_DENIED', http: 403 },
  { key: 'C6', stage: 'WF_10_PLAN_READY', description: 'S-08/S-09 依赖 S-02 已确认的施工图与 WF_10 施工计划表', errCode: 'FLOW_STAGE_NOT_READY', http: 409 },
  { key: 'C7', stage: 'WF_06_QUOTE_SENT', description: '所有跨角色产出物传递必须走定向通道（隔离），不得广播', errCode: 'PERMISSION_DENIED', http: 403 },
  { key: 'C8', stage: 'WF_12_START_REPORT_READY', description: 'acceptance 竣工验收单相关动作仅 ADMIN 域；竣工后进入 A7 封存计时', errCode: 'PERMISSION_DENIED', http: 403 },
];

/** 九类身份入口元数据（EP-05；ADMIN / PROJECT_ADMIN / AI 角色不可自助注册） */
export const ROLE_ENTRIES = [
  { key: 'ADMIN', label: '平台管理员', entryRoute: '#/login?role=ADMIN', registerAllowed: false, description: '全局监管、准入审核、状态推进、封存作业与审计留痕；平台内置' },
  { key: 'PROJECT_ADMIN', label: '项目管理员', entryRoute: '#/login?role=PROJECT_ADMIN', registerAllowed: false, description: '项目组立项审核、组级管理；平台预置，不开放自助注册' },
  { key: 'OWNER', label: '业主', entryRoute: '#/login?role=OWNER', registerAllowed: true, description: '预算协商、图纸与总价确认、合同签署、结算与维保查阅' },
  { key: 'DESIGN', label: '设计', entryRoute: '#/login?role=DESIGN', registerAllowed: true, description: '出图确认、审图算量套价、生成预算表、发送定向报价清单' },
  { key: 'SUPERVISOR', label: '监理', entryRoute: '#/login?role=SUPERVISOR', registerAllowed: true, description: '按图监督、审核施工与材料计划、维保登记' },
  { key: 'SUPPLIER', label: '材料供应', entryRoute: '#/login?role=SUPPLIER', registerAllowed: true, description: '接收定向报价清单、议价、签署材料合同、回传结算' },
  { key: 'CONTRACTOR', label: '施工劳务员', entryRoute: '#/login?role=CONTRACTOR', registerAllowed: true, description: '签署劳务协议、编写施工计划与方案、材料计划、形成开工报告' },
  { key: 'AI_BUDGET', label: 'AI 预算员', entryRoute: '#/login?role=AI_BUDGET', registerAllowed: false, description: 'AI 智能体席位：三档预算初估、清单拆分；非人工席位，不开放自助注册' },
  { key: 'AI_DOC', label: 'AI 资料员', entryRoute: '#/login?role=AI_DOC', registerAllowed: false, description: 'AI 智能体席位：资料归档、三色灯计算；非人工席位，不开放自助注册' },
];

export const NOTIFICATION_TYPES = ['MESSAGE', 'CALL', 'SUMMON', 'FLOW', 'ARCHIVE', 'SYSTEM'];
export const ATTACHMENT_CATEGORIES = ['PHOTO', 'DOC', 'ARCHIVE', 'CHAT', 'DAILY'];
export const PLAN_KINDS = ['CONSTRUCTION_SCHEDULE', 'CONSTRUCTION_SCHEME', 'MATERIAL_PLAN', 'START_REPORT'];
export const CONTRACT_TYPES = ['project_contract', 'material_contract', 'labor_agreement', 'settlement'];
/** 本期唯一备份适配器标识；返回体必须同时带 uploadedToCloud:false（D-07，不虚构上云） */
export const BACKUP_PROVIDER = 'local-sim';

/* ---------- 业务角色名单（单一真源，2026-12-23 合并 5 处重复声明） ----------
 *
 * 背景：`verify:defs`（check_same_defs）报了 4 组 WARN「内容相同，建议合并到单一真源」：
 *   LIST_KEYS ×3（budget_tiers.js / flow.js / skeleton.js）、
 *   AGENT_ROSTER_ROLES ×2（engine.js / skeleton.js）、
 *   ACCEPTANCE_SIGN_ROLES ×2（engine.js / skeleton.js）、
 *   SIGNER_ROLES ×2（engine.js 内两处）。
 * 这里集中成一份导出常量；其余调用点改为引用本文件（见各文件注释），
 * 前端 skeleton.js 不能 import shared（浏览器侧只发 public/），改为从 `/api/meta`
 * 下发（v2MetaExtras 的 agentRosterRoles / acceptanceSignRoles / listKeys）。
 */
/** 三清单键（与 split.lists / budgetItems.listKey 同键同序） */
export const LIST_KEYS = ['material', 'labor', 'auxiliary'];
/** 屏 22 AI 智能体中心可见角色（含 AI 自查） */
export const AGENT_ROSTER_ROLES = ['OWNER', 'PROJECT_ADMIN', 'ADMIN', 'AI_BUDGET', 'AI_DOC'];
/** 竣工验收签署资格（业主验收 / 监理核验 / 管理员兜底） */
export const ACCEPTANCE_SIGN_ROLES = ['OWNER', 'SUPERVISOR', 'ADMIN'];
/** 合同逐方签署登记允许的席位角色 */
export const SIGNER_ROLES = ['OWNER', 'SUPPLIER', 'CONTRACTOR', 'ADMIN'];

/* ---------- v2 纯函数（判定收口，供 engine.js / flow.js 导入） ---------- */

/** 9 类档案「读」判定：ADMIN 全读；其余严格查 54 格矩阵。未知 type 一律 false（fail-closed）。 */
export function canArchive(role, type) {
  if (!type || !ARCHIVE_TYPES.includes(type)) return false;
  if (role === 'ADMIN') return true;
  const row = ARCHIVE_MATRIX[type];
  return !!row && row[role] === 'r';
}

/** 该角色可见的 9 类子集（EP-08 archiveTypes / EP-34 allowedTypes） */
export function visibleArchiveTypes(role) {
  return ARCHIVE_TYPES.filter((t) => canArchive(role, t));
}

/** 写判定：内部强制「写 ⊆ 读」（W2），再查 T-13 冻结映射；acceptance 仅 ADMIN。 */
export function canWriteArchive(role, type) {
  if (!canArchive(role, type)) return false;
  const allowed = ARCHIVE_WRITE_ROLES[type] || [];
  return allowed.includes(role);
}

/* ---------- 辅助（除 canMoneyArchive 外均不导出） ---------- */

const MONEY_ARCHIVE_TYPES = ['budget', 'settlement', 'project_contract', 'material_contract', 'labor_agreement'];

// 金额可见性（Spec B §六 裁决）：显式白名单，AI_DOC 明确排除（AI 资料员不看钱）。
// 保留 DESIGN（原 canArchive(role,'budget') 使 DESIGN 可见金额，架构 §6.4 注释明写 ADMIN/OWNER/DESIGN），
// 追加 PROJECT_ADMIN / AI_BUDGET。注：team-lead 示例列表漏了 DESIGN，按「不回归既有行为」补回。
//
// 【为什么导出（2026-12-16 M3）】预算窗口域的读端点（GET /api/v2/budget/books、
// GET /api/v2/budget/windows）要按同一张白名单裁剪金额字段。engine 侧直接 import 本函数，
// **不得**在 engine 里再抄一份角色数组 —— 金额可见性只能有一个真源（check_same_defs 就是防这个）。
// 本函数只读、无副作用；白名单本身（那 5 个角色）不动。
export function canMoneyArchive(role) { return ['ADMIN', 'OWNER', 'DESIGN', 'PROJECT_ADMIN', 'AI_BUDGET'].includes(role); }

// T-10：只算「本人在该组中的角色」，不含任何他人 userId
function selfGroupRoleOf(dm, userId) {
  if (!dm || !userId) return null;
  if (dm.projectAdminId === userId) return 'PROJECT_ADMIN';
  if (dm.ownerId === userId) return 'OWNER';
  if (dm.designId === userId) return 'DESIGN';
  if (dm.supervisorId === userId) return 'SUPERVISOR';
  if (Array.isArray(dm.supplierIds) && dm.supplierIds.includes(userId)) return 'SUPPLIER';
  if (Array.isArray(dm.contractorIds) && dm.contractorIds.includes(userId)) return 'CONTRACTOR';
  if (Array.isArray(dm.aiBudgetIds) && dm.aiBudgetIds.includes(userId)) return 'AI_BUDGET';
  if (Array.isArray(dm.aiDocIds) && dm.aiDocIds.includes(userId)) return 'AI_DOC';
  return null;
}
