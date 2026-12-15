/**
 * shared/seed.js —— 双轨种子数据（data-engineer 独占）
 *
 * 依赖方向（单向、无环）：store.js → seed.js → auth.js（仅同层基础常量/纯函数）
 * 本文件不得 import 任何上层模块（engine / flow / server / public）。
 * 零外部依赖，仅使用 Node 原生能力（scrypt 经 auth.js 的 hashPassword）。
 *
 * ── 轨道 1：createSeed() ────────────────────────────────────────────────
 * v1 12 个集合键 + schemaVersion / policyVersion 逐字节冻结：原样搬迁自
 * shared/store.js，键名、键顺序、字段值、数组顺序一律不变。
 * tests/app.test.mjs 硬断言 users.length===6 / materials.length===4 / 数组顺序，
 * 因此 201 个 v2 账号绝不进入 users。
 *
 * ── 轨道 2：createV2Seed() ──────────────────────────────────────────────
 * 只生成 v2 新增键，绝不覆盖 / 污染任何 v1 键；由 store.js 的
 * ensureV2Collections(d) 以「只增不覆盖」方式幂等合并，用于旧 store.json
 * 平滑升级与 reset / import / replace 之后重建。
 *
 * 数据口径：D-05 / T-04 / T-05 / T-12 / 架构 §2.8 §5.2
 *   【2026-12-04 基线变更 90→30 组】groups 30（PG-001~030）；
 *   业务账号 66（业主 30 / 设计 10 / 监理 10 / 材料 8 / 施工 8）；
 *   内置管理员 1（ADM-001 → v1 usr-admin 的只读镜像引用）；
 *   全部账号 67；每组 designatedMembers 7 名显式落盘（禁止运行时现算）；
 *   archives 9 类每类至少 1 条（30 × 9 = 270 条），含仅 ADMIN 可见的 acceptance。
 *
 * 隐私：v2 演示数据的姓名均为「角色 + 编号」，手机号/证件号一律为打码占位，
 * 不出现任何真实个人信息，也不出现可被 PHONE_RE / ID_RE 匹配的连续数字串。
 */

import {
  hashPassword, ARCHIVE_TYPES, ARCHIVE_LABELS, PROJECT_STATE_LABELS,
} from './auth.js';

const clone = (v) => JSON.parse(JSON.stringify(v));

// 与 v1 createSeed 完全相同的时间基准，保证演示数据时间线一致。
const iso = (offsetDays = 0) => {
  const d = new Date('2026-11-12T09:00:00+08:00');
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString();
};

function account(id, username, password, name, role, status, phone, projectIds, credential) {
  const { salt, hash } = hashPassword(password);
  return {
    id, username, passwordSalt: salt, passwordHash: hash, name, role, status,
    phone, credential, projectIds, createdAt: iso(-20),
    reviewedAt: status === 'PENDING' ? null : iso(-19), reviewer: status === 'PENDING' ? null : 'usr-admin',
  };
}

/* ==========================================================================
 * 轨道 1 · v1 冻结副本（数据集合逐字节搬迁；counters 由种子 id 自举，见下）
 * ========================================================================== */

// v1 发号前缀全集：必须与 engine.js 中 newId() 的 prefix 逐一对应
// （RESOURCES 的 8 个资源 + 注册 usr / 分享 shr / 审计 aud）。
// 显式列出的目的：无种子行的前缀（shr）也要落 0，避免 counters 缺键。
const V1_ID_PREFIXES = ['prj', 'cus', 'prg', 'bud', 'mat', 'chg', 'war', 'msg', 'usr', 'shr', 'aud'];

// v1 主键计数器自举：counters[prefix] 必须 ≥ 种子已占用的最大序号，
// 否则运行期 newId(prefix, counters) 从 0 发号会撞上种子 id（曾导致新增项目
// 拿到重复的 prj-001，进而误改/误删演示记录）。自动推导可避免后续加种子行再踩。
function deriveCounters(seed) {
  const counters = {};
  for (const prefix of V1_ID_PREFIXES) counters[prefix] = 0;
  for (const rows of Object.values(seed)) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const m = /^([A-Za-z]+)-(\d+)$/.exec(String((row && row.id) || ''));
      if (!m) continue;
      const n = Number(m[2]);
      if (!Number.isFinite(n)) continue;
      if (!(m[1] in counters) || counters[m[1]] < n) counters[m[1]] = n;
    }
  }
  return counters;
}

export function createSeed() {
  const seed = {
    schemaVersion: '1.0.0',
    policyVersion: 'PDP-2026.11',
    users: [
      account('usr-admin', 'admin', 'Admin@12345', '平台管理员', 'ADMIN', 'APPROVED', '13900000001', ['prj-001', 'prj-002'], '平台内置管理员'),
      account('usr-owner', 'owner', 'Demo@12345', '陈屿', 'OWNER', 'APPROVED', '13800001234', ['prj-001'], '业主产权证明已核验'),
      account('usr-design', 'designer', 'Demo@12345', '林设', 'DESIGN', 'APPROVED', '13800002345', ['prj-001'], '室内设计乙级资质'),
      account('usr-supervisor', 'supervisor', 'Demo@12345', '周监', 'SUPERVISOR', 'APPROVED', '13800003456', ['prj-001'], '监理工程师注册证'),
      account('usr-supplier', 'supplier', 'Demo@12345', '杭筑建材', 'SUPPLIER', 'APPROVED', '13800004567', ['prj-001'], '营业执照 + 建材经营许可'),
      account('usr-contractor', 'contractor', 'Demo@12345', '匠心施工', 'CONTRACTOR', 'APPROVED', '13800005678', ['prj-001'], '建筑装修装饰工程专业承包资质'),
    ],
    sessions: {},
    customers: [
      { id: 'cus-001', name: '陈屿', phone: '13800001234', email: 'chenyu@example.com', type: '个人业主', note: '滨江公寓 3 栋 1202，偏好极简风', createdAt: iso(-20) },
      { id: 'cus-002', name: '远景置业', phone: '13900008888', email: 'contact@example.com', type: '企业客户', note: '样板间批量项目，需月度对账', createdAt: iso(-12) },
    ],
    projects: [
      { id: 'prj-001', code: 'XM-2026-001', name: '滨江公寓 1202 全屋整装', customerId: 'cus-001', address: '杭州市滨江区江南大道 88 号 3-1202', area: 128, status: 'ACTIVE', budgetTotal: 486000, spent: 213400, startDate: '2026-10-20', endDate: '2027-01-18', ownerId: 'usr-owner', createdAt: iso(-20), updatedAt: iso(-1) },
      { id: 'prj-002', code: 'XM-2026-002', name: '远景样板间 A 户型', customerId: 'cus-002', address: '杭州市余杭区文一西路 969 号', area: 96, status: 'DRAFT', budgetTotal: 320000, spent: 0, startDate: '2026-12-01', endDate: '2027-03-01', ownerId: 'usr-admin', createdAt: iso(-12), updatedAt: iso(-12) },
    ],
    progress: [
      { id: 'prg-001', projectId: 'prj-001', node: '拆改与放线', planStart: '2026-10-20', planEnd: '2026-11-02', actualStart: '2026-10-21', actualEnd: '2026-11-03', percent: 100, status: 'DONE', note: '较计划延后 1 天，已通过变更单备案', updatedAt: iso(-9), updatedBy: 'usr-contractor' },
      { id: 'prg-002', projectId: 'prj-001', node: '水电隐蔽工程', planStart: '2026-11-03', planEnd: '2026-11-22', actualStart: '2026-11-04', actualEnd: null, percent: 62, status: 'DOING', note: '客厅点位复核中', updatedAt: iso(-1), updatedBy: 'usr-contractor' },
      { id: 'prg-003', projectId: 'prj-001', node: '泥木与瓷砖', planStart: '2026-11-23', planEnd: '2026-12-20', actualStart: null, actualEnd: null, percent: 0, status: 'TODO', note: '待水电验收通过后进场', updatedAt: iso(-1), updatedBy: 'usr-admin' },
      { id: 'prg-004', projectId: 'prj-001', node: '油漆与安装', planStart: '2026-12-21', planEnd: '2027-01-10', actualStart: null, actualEnd: null, percent: 0, status: 'TODO', note: '主材到货后安排', updatedAt: iso(-1), updatedBy: 'usr-admin' },
    ],
    budgets: [
      { id: 'bud-001', projectId: 'prj-001', category: '硬装基础', planned: 186000, actual: 98200, note: '含拆改、水电、泥木', updatedAt: iso(-2) },
      { id: 'bud-002', projectId: 'prj-001', category: '主材采购', planned: 168000, actual: 76200, note: '瓷砖、地板、卫浴', updatedAt: iso(-2) },
      { id: 'bud-003', projectId: 'prj-001', category: '劳务人工', planned: 92000, actual: 31000, note: '按节点结算', updatedAt: iso(-2) },
      { id: 'bud-004', projectId: 'prj-001', category: '设计与其他', planned: 40000, actual: 8000, note: '设计费、监理费、检测', updatedAt: iso(-2) },
    ],
    materials: [
      { id: 'mat-001', projectId: 'prj-001', name: '通体大理石瓷砖', spec: '750×1500mm / 浅灰', unit: '㎡', qty: 96, unitPrice: 268, supplier: '杭筑建材', status: '已配送', updatedAt: iso(-3) },
      { id: 'mat-002', projectId: 'prj-001', name: '多层实木地板', spec: '1210×165mm / 原木色', unit: '㎡', qty: 62, unitPrice: 315, supplier: '杭筑建材', status: '已下单', updatedAt: iso(-5) },
      { id: 'mat-003', projectId: 'prj-001', name: '电线电缆', spec: 'BV2.5 / 国标', unit: '卷', qty: 18, unitPrice: 320, supplier: '杭筑建材', status: '已验收', updatedAt: iso(-8) },
      { id: 'mat-004', projectId: 'prj-001', name: '乳胶漆', spec: '18L / 哑光白', unit: '桶', qty: 12, unitPrice: 460, supplier: '杭筑建材', status: '待下单', updatedAt: iso(-1) },
    ],
    changes: [
      { id: 'chg-001', projectId: 'prj-001', title: '客厅增加环绕音响点位', reason: '业主使用需求调整', deltaAmount: 4800, deltaDays: 1, status: '已批准', createdBy: 'usr-owner', createdAt: iso(-6) },
      { id: 'chg-002', projectId: 'prj-001', title: '主卫瓷砖规格升级', reason: '原型号停产', deltaAmount: 2600, deltaDays: 0, status: '待审批', createdBy: 'usr-supplier', createdAt: iso(-1) },
    ],
    warranty: [
      { id: 'war-001', projectId: 'prj-001', item: '水电隐蔽工程', until: '2031-11-03', status: '维保中', contact: '400-800-0123', createdAt: iso(-9) },
      { id: 'war-002', projectId: 'prj-001', item: '防水工程', until: '2031-11-03', status: '维保中', contact: '400-800-0123', createdAt: iso(-9) },
    ],
    messages: [
      { id: 'msg-001', projectId: 'prj-001', from: 'usr-owner', fromName: '陈屿', content: '水电点位复核请设计师一并到场确认。', createdAt: iso(-2) },
      { id: 'msg-002', projectId: 'prj-001', from: 'usr-contractor', fromName: '匠心施工', content: '本周进度 62%，客厅点位待复核。', createdAt: iso(-1) },
      { id: 'msg-003', projectId: 'prj-001', from: 'usr-supplier', fromName: '杭筑建材', content: '瓷砖首批已配送进场，请安排验收。', createdAt: iso(-1) },
    ],
    shares: [],
    audit: [
      { id: 'aud-001', action: 'SYSTEM_INIT', principalId: 'system', role: 'ADMIN', target: '-', detail: '演示数据初始化', createdAt: iso(-20) },
    ],
    counters: {},
  };
  seed.counters = deriveCounters(seed);
  return seed;
}

/* ==========================================================================
 * 轨道 2 · v2 新增键
 * ========================================================================== */

const GROUP_COUNT = 30;
export const DEMO_PASSWORD = 'Demo@12345';
export const ADMIN_PASSWORD = 'Admin@12345';
const COMPANY_CODE = 'DECOR-HZ-2026'; // T-02 演示值，仅用于门户双因子核验

const pad3 = (n) => String(n).padStart(3, '0');
const pad4 = (n) => String(n).padStart(4, '0');
const groupCode = (k) => `PG-${pad3(k)}`;

const REGIONS = [
  '杭州·滨江', '杭州·余杭', '杭州·西湖', '杭州·拱墅', '杭州·上城',
  '杭州·萧山', '杭州·临平', '杭州·钱塘', '杭州·富阳', '杭州·临安',
];

// 账号池规格：角色 → code / id / username 前缀与数量（D-05 / T-04）
// 【2026-12-04 基线变更 90→30 组】按 1/3 比例缩减：业主 = 组数（1 组 1 业主，锚定不缩放），
// 其余角色按 90 组时的配比等比缩减（30/3=10、25/3≈8）。业务账号 200 → 66。
const ROLE_SPECS = [
  { role: 'OWNER', label: '业主', code: 'OWN', idPrefix: 'gacct-own', userPrefix: 'own', count: 30 },
  { role: 'DESIGN', label: '设计', code: 'DES', idPrefix: 'gacct-des', userPrefix: 'des', count: 10 },
  { role: 'SUPERVISOR', label: '监理', code: 'SUP', idPrefix: 'gacct-sup', userPrefix: 'sup', count: 10 },
  { role: 'SUPPLIER', label: '材料供应', code: 'MAT', idPrefix: 'gacct-mat', userPrefix: 'mat', count: 8 },
  { role: 'CONTRACTOR', label: '施工劳务员', code: 'CON', idPrefix: 'gacct-con', userPrefix: 'con', count: 8 },
  // 【M1 角色扩展 6→9】末尾追加（位置索引 ROLE_SPECS[0..4] 被 seed.js:353-356 按位置引用，不可插入中间）
  { role: 'PROJECT_ADMIN', label: '项目管理员', code: 'PMA', idPrefix: 'gacct-pma', userPrefix: 'pma', count: 30 },
  { role: 'AI_BUDGET', label: 'AI 预算员', code: 'AIB', idPrefix: 'gacct-aib', userPrefix: 'aib', count: 5 },
  { role: 'AI_DOC', label: 'AI 资料员', code: 'AID', idPrefix: 'gacct-aid', userPrefix: 'aid', count: 5 },
];

// 金额类档案（shapeRecord 对这些 type 的金额字段按 budget 读矩阵裁剪）
const MONEY_ARCHIVE_TYPES = ['budget', 'settlement', 'project_contract', 'material_contract', 'labor_agreement'];

// T-05：仅 PG-001 / PG-002 建立到 v1 演示项目的映射，其余为空；
// 封存计时以组级 flowStates.completedAt 为准，不依赖 v1 projects.status。
// 【2026-12-16 方案 A】映射改为按组 code（PG-001→prj-001、PG-002→prj-002），不再是按序号 k。
// 为什么要导出：账号可见范围 projectIds 与组 legacyProjectId 必须同一真源，不能在别处再写一份。
// 新增组（k>2）legacyProjectId=null → 在 v1 资源层不可见（v1 projects 只有 2 条且 L0 冻结）。
const LEGACY_PROJECT_OF_GROUP = { 'PG-001': 'prj-001', 'PG-002': 'prj-002' };
const legacyProjectIdFor = (kOrCode) => {
  const key = typeof kOrCode === 'number' ? groupCode(kOrCode) : String(kOrCode || '');
  return Object.prototype.hasOwnProperty.call(LEGACY_PROJECT_OF_GROUP, key) ? LEGACY_PROJECT_OF_GROUP[key] : null;
};
/** 账号 groupIds → v1 项目 id 可见集（经 groups[].legacyProjectId 唯一映射，去重保序） */
export function legacyProjectIdsOf(gids) {
  const out = [];
  for (const g of (Array.isArray(gids) ? gids : [])) {
    const pid = legacyProjectIdFor(g);
    if (pid && !out.includes(pid)) out.push(pid);
  }
  return out;
}

function groupStatusFor(k) {
  if (k === 1) return 'ACTIVE';            // 与 prj-001 一致
  if (k === 2) return 'DRAFT';             // 与 prj-002 一致
  // 【2026-12-04 基线变更 90→30 组】原取模基数 31/23/17/7 按 1/3 缩放为 11/8/6/3，
  // 保证 30 组内部仍能覆盖 CLOSED / WARRANTY / COMPLETED / DRAFT 全部分支。
  // 若不缩放，k % 31 在 30 组内永不命中，CLOSED 状态将消失，导致封存链路无可用样本。
  if (k % 11 === 0) return 'CLOSED';
  if (k % 8 === 0) return 'WARRANTY';
  if (k % 6 === 0) return 'COMPLETED';
  if (k % 3 === 0) return 'DRAFT';
  return 'ACTIVE';
}

// v2 顶层键清单：store.js 的 ensureV2Collections 用它做「短路 + 只增不覆盖」判定。
// 显式列出，避免模块加载时就触发种子生成；createV2Seed() 返回值必须与之逐一对应。
export const V2_SEED_KEYS = [
  'groups', 'groupMembers', 'designatedMembers', 'groupAccounts', 'accounts',
  'archives', 'directMessages', 'notifications', 'calls', 'serviceChats',
  'attachments', 'attachmentsMeta', 'flowStates', 'flowSteps', 'quotes',
  'contracts', 'plans', 'dailyArchives', 'sealedPackages', 'portalTickets',
  'backupJobs', 'countersV2',
  'quoteReplies', 'quoteNegotiations',
];

/**
 * 生成 v2 全部新增键。
 *
 * 口令处理说明（工程权衡）：66 个业务账号共用演示口令 Demo@12345，若逐账号
 * 独立盐则需 67 次同步 scrypt（约 2~4s），会显著拖慢服务启动、reset/import
 * 与 17 项回归中多次 new OpsEngine。这里用 hashPassword() 生成一次随机盐并派生
 * 一次 scrypt，全池复用同一 { salt, hash }：仍是 scrypt + 随机盐（crypto.randomBytes），
 * 不落任何明文口令，verifyPassword() 对每个账号均成立。生产环境必须改为每账号独立盐。
 */
function buildV2Seed() {
  const business = hashPassword(DEMO_PASSWORD);
  const adminHash = hashPassword(ADMIN_PASSWORD);
  const createdAt = iso(-18);
  const updatedAt = iso(-1);

  const groups = [];
  const groupMembers = [];
  const designatedMembers = [];
  const groupsByUser = new Map(); // userId → groupCode[]（用于显式落盘 groupIds）

  for (let k = 1; k <= GROUP_COUNT; k += 1) {
    const code = groupCode(k);
    const gid = `grp-${pad3(k)}`;
    const region = REGIONS[(k - 1) % REGIONS.length];
    const status = groupStatusFor(k);

    groups.push({
      id: gid,
      code,
      name: `${code} ${region} 全屋整装项目组`,
      region,
      status,
      statusLabel: PROJECT_STATE_LABELS[status],
      ownerGroupId: null,
      legacyProjectId: legacyProjectIdFor(k),
      companyCode: COMPANY_CODE,
      memberCount: 10,   // M3：1业主+1设计+1监理+2材料+2施工+1项管+1AI预算+1AI资料
      createdAt,
      updatedAt,
    });

    // 产品 §4.2 / 架构 §5.2 取模轮转公式；结果显式落盘，禁止运行时现算。
    // 【2026-12-04 基线变更 90→30 组】轮转基数改为从 ROLE_SPECS 动态取各角色实际账号数，
    // 原硬编码 %30 / %25 是按 90 组时 30 个设计、25 个供应商设计的，
    // 组数缩减后若不改会产出 gacct-des-011 等【不存在的账号】并导致登录 401 / 越权 403。
    const cntOf = (r) => (ROLE_SPECS.find((x) => x.role === r) || {}).count || 1;
    const DES_N = cntOf('DESIGN');
    const SUP_N = cntOf('SUPERVISOR');
    const MAT_N = cntOf('SUPPLIER');
    const CON_N = cntOf('CONTRACTOR');
    const AIB_N = cntOf('AI_BUDGET');
    const AID_N = cntOf('AI_DOC');

    const ownerId = `gacct-own-${pad3(k)}`;
    const designId = `gacct-des-${pad3(((k - 1) % DES_N) + 1)}`;
    const supervisorId = `gacct-sup-${pad3(((k - 1) % SUP_N) + 1)}`;
    const supplierIds = [
      `gacct-mat-${pad3(((k - 1) % MAT_N) + 1)}`,
      `gacct-mat-${pad3((k % MAT_N) + 1)}`,
    ];
    const contractorIds = [
      `gacct-con-${pad3(((k - 1) % CON_N) + 1)}`,
      `gacct-con-${pad3((k % CON_N) + 1)}`,
    ];
    // M3 席位扩展（固定编制 D3）：1 项管（1 组 1 席锚定）+ 1 AI 预算 + 1 AI 资料（6 组共用 1 席轮转）
    const projectAdminId = `gacct-pma-${pad3(k)}`;
    const aiBudgetIds = [`gacct-aib-${pad3(((k - 1) % AIB_N) + 1)}`];
    const aiDocIds = [`gacct-aid-${pad3(((k - 1) % AID_N) + 1)}`];
    // 1 业主 + 1 设计 + 1 监理 + 2 材料供应 + 2 施工 + 1 项管 + 1 AI 预算 + 1 AI 资料 = 10 名指定成员
    const memberIds = [ownerId, designId, supervisorId, ...supplierIds, ...contractorIds, projectAdminId, ...aiBudgetIds, ...aiDocIds];
    const dm = { ownerId, designId, supervisorId, supplierIds, contractorIds, projectAdminId, aiBudgetIds, aiDocIds };

    groupMembers.push({
      id: `grpmem-${pad3(k)}`,
      groupId: gid,
      groupCode: code,
      projectId: code, // 隔离维度 = projectId（即 groupCode），不是账号 groupIds 并集
      designatedMembers: dm,
      memberIds,
      memberCount: memberIds.length,
      createdAt,
      updatedAt,
    });

    // 顶层 designatedMembers：与 groupMembers 一一对应的显式扁平视图（便于 QA 直接断言）
    designatedMembers.push({
      id: `desig-${pad3(k)}`,
      groupId: gid,
      groupCode: code,
      projectId: code,
      ...dm,
      memberIds,
      memberCount: memberIds.length,
      createdAt,
    });

    for (const uid of memberIds) {
      if (!groupsByUser.has(uid)) groupsByUser.set(uid, []);
      groupsByUser.get(uid).push(code);
    }
  }

  // ── 账号池：66 业务账号（默认 APPROVED，不可自助注册 / 不改密 / 不停用，T-04）──
  const groupAccounts = [];
  for (const spec of ROLE_SPECS) {
    for (let i = 1; i <= spec.count; i += 1) {
      const id = `${spec.idPrefix}-${pad3(i)}`;
      const gids = (groupsByUser.get(id) || []).slice();
      groupAccounts.push({
        id,
        code: `${spec.code}-${pad3(i)}`,
        username: `${spec.userPrefix}${pad3(i)}`,
        passwordSalt: business.salt,
        passwordHash: business.hash,
        name: `${spec.label} ${pad3(i)}`,
        role: spec.role,
        status: 'APPROVED',
        // 打码占位：不出现可被 PHONE_RE / ID_RE 匹配的连续数字串
        phone: `138****${pad4(i)}`,
        credential: '演示资质·已脱敏占位',
        groupIds: gids,
        // 【2026-12-16 方案 A】projectIds = v1 项目 id 可见集（prj-*），由 groupIds 经
        // groups[].legacyProjectId 派生；组编码只留在 groupIds 里，不再混入 projectIds。
        // 否则 visibleProjects()（只认 projects[].id）过滤后恒为 0 条，/api/budgets 等 v1 端点永远空。
        projectIds: legacyProjectIdsOf(gids),
        source: 'pool',
        createdAt,
        reviewedAt: createdAt,
        reviewer: 'usr-admin',
      });
    }
  }

  // ── 内置管理员：ADM-001 是 v1 usr-admin 的「只读镜像引用」，不是新建的第二个管理员 ──
  // id / username 与 v1 完全一致；X-01 登录合并查找先命中 d.users，此镜像不参与登录、
  // 不参与停用、不进任何项目组 designatedMembers（D-05 / 架构 §2.8 / Q-08）。
  groupAccounts.push({
    id: 'usr-admin',
    code: 'ADM-001',
    username: 'admin',
    passwordSalt: adminHash.salt,
    passwordHash: adminHash.hash,
    name: '平台管理员',
    role: 'ADMIN',
    status: 'APPROVED',
    phone: '139****0001',
    credential: '平台内置管理员·演示占位',
    groupIds: groups.map((g) => g.code), // 管理员监管全部 30 组（可见性仍由 authorizeV2 特判）
    projectIds: [],
    source: 'users',
    isBuiltinMirror: true,
    mirrorOf: 'usr-admin',
    createdAt: iso(-20),
    reviewedAt: iso(-20),
    reviewer: null,
  });

  // 账号总览：T-09「账号统计放 accounts.total」，/api/health 与 /api/admin/accounts 可直接取用。
  // 【2026-12-04 基线变更 90→30 组】由 ROLE_SPECS 实际求和，避免硬编码漂移。
  const accounts = {
    owner: ROLE_SPECS[0].count, design: ROLE_SPECS[1].count, supervisor: ROLE_SPECS[2].count,
    supplier: ROLE_SPECS[3].count, contractor: ROLE_SPECS[4].count, admin: 1,
    business: ROLE_SPECS.reduce((a, s) => a + s.count, 0),
    total: ROLE_SPECS.reduce((a, s) => a + s.count, 0) + 1,
    poolSize: groupAccounts.length,
    adminSource: 'users:usr-admin（平台内置，不新建第二个管理员）',
    note: 'groupAccounts 中的 ADM-001 为 usr-admin 只读镜像引用；按 source===pool 过滤可得 66 个业务账号',
  };

  // ── 9 类档案演示数据：每组 9 类各 1 条（90 × 9 = 810 条），全平台 9 类全覆盖 ──
  // 含仅 ADMIN 可见的 acceptance，支撑 AC-06 的 54 格参数化断言（T-12 / 架构 §5.2）。
  const archives = [];
  for (let k = 1; k <= GROUP_COUNT; k += 1) {
    const code = groupCode(k);
    for (let t = 0; t < ARCHIVE_TYPES.length; t += 1) {
      const type = ARCHIVE_TYPES[t];
      archives.push({
        id: `arc-${pad3(k)}-${pad3(t + 1)}`,
        projectId: code,
        type,
        typeLabel: ARCHIVE_LABELS[type],
        title: `${code} · ${ARCHIVE_LABELS[type]} · 演示件`,
        version: 'V1.0',
        status: 'ARCHIVED',
        fileIds: [],
        effectiveDate: '2026-11-01',
        note: '演示档案占位；联系方式 138****0000，证件 1101**********0000（均为打码占位）',
        amount: MONEY_ARCHIVE_TYPES.includes(type) ? 486000 + k * 1000 + t : null,
        createdBy: 'usr-admin',
        createdAt: iso(-5),
        updatedAt,
        sealed: false,
      });
    }
  }

  // ── 流程子状态：90 组各一条初始状态，completedAt 一律 null（任务书硬要求）──
  // T-05：封存计时以组级 completedAt 为准，不依赖 v1 projects.status，避免 90 组共享 2 个状态误触发。
  const flowStates = groups.map((g, i) => ({
    id: `flow-${pad3(i + 1)}`,
    projectId: g.code,
    groupId: g.id,
    currentStage: null,
    currentOrder: 0,
    percent: 0,
    nextStage: 'WF_01_BUDGET_NEGOTIATION',
    ownerPriceConfirmed: { confirmed: false, by: null, at: null },
    quoteConfirmed: { confirmed: false, by: null, at: null },
    startReportId: null,
    flowCompleted: false,
    completedAt: null,
    createdAt,
    updatedAt,
  }));

  // 附件元数据策略：T-03 禁用 zip；实体独立落盘，store.json 仅存元数据且不下发 diskKey。
  const attachmentsMeta = {
    total: 0,
    byCategory: { PHOTO: 0, DOC: 0, ARCHIVE: 0, CHAT: 0, DAILY: 0 },
    maxBinaryBytes: 6 * 1024 * 1024,
    maxBase64Bytes: 8 * 1024 * 1024,
    mimeWhitelist: [
      'image/png', 'image/jpeg', 'image/webp', 'image/gif',
      'application/pdf', 'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel', 'text/plain',
    ],
    zipAllowed: false,
    note: '附件实体落盘于 archive/files/；store.json 仅存元数据，diskKey/filePath 绝不下发客户端',
  };

  // v2 newId 计数器：登记种子已占用的序号，避免运行期新 id 与种子 id 冲突。
  const countersV2 = {
    gacct: groupAccounts.length, grp: groups.length, grpmem: groupMembers.length,
    desig: designatedMembers.length, arc: archives.length, flow: flowStates.length,
    dm: 0, ntf: 0, call: 0, chat: 0, att: 0, flowstep: 0,
    quote: 0, contract: 0, plan: 0, day: 0, seal: 0, ptk: 0, job: 0,
  };

  return {
    groups,
    groupMembers,
    designatedMembers,
    groupAccounts,
    accounts,
    archives,
    directMessages: [],
    notifications: [],
    calls: [],
    serviceChats: [],
    attachments: [],
    attachmentsMeta,
    flowStates,
    flowSteps: [],
    quotes: [],
    contracts: [],
    plans: [],
    dailyArchives: [],
    sealedPackages: [],
    portalTickets: [],
    backupJobs: [],
    countersV2,
    quoteReplies: [],
    quoteNegotiations: [],
  };
}

// 模块级模板缓存：同一进程内只生成一次（避免重复 scrypt / 重复构造 810 条档案）；
// 每次调用返回深拷贝，调用方修改返回值不会污染模板，也不会跨引擎实例串数据。
let _v2Template = null;

export function createV2Seed() {
  if (!_v2Template) _v2Template = buildV2Seed();
  return clone(_v2Template);
}
