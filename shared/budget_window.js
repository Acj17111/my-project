/**
 * 预算窗口实例（budgetWindow）—— 数据层能力：惰性创建 + 查询
 *
 * 依据 docs/预算窗口数据模型设计_20261205_v1.md §2、§6.2。
 *
 * 【三条硬边界】
 *  ① **不存成员副本**（§2.4 / R2）
 *     budgetWindow 里没有任何 ownerId / designId / supplierIds / memberIds 字段。
 *     成员一律从 `designatedMembers` 实时取（seatsOfWindow）。
 *     原因：项目已有 designatedMembers / groupMembers / groupAccounts.groupIds 三份同源
 *     成员数据，已被数据层评审标记为「无主副本」风险，**不能再加第四份**。
 *     代价：每次读窗口 join 一次 designatedMembers（30 条，全内存，可忽略）。
 *
 *  ② **确定性 id + 惰性创建**（§2.1 / §6.2）
 *     id = `bw-{groupCode}-{windowType}`，同一组同一窗口无论创建多少次 id 都一样，
 *     因此「首次访问创建、再次访问直接命中」天然幂等，无需迁移脚本。
 *
 *  ③ **纯函数，不 import engine**
 *     本模块只吃普通对象（d / user），不持有状态、不写日志、不 flush。
 *     落盘由调用方（端点层）在变更后自行 store.flush()。
 *
 * 状态机（§2.3，本步只定义取值，不实现迁移动作）：
 *   DRAFT ──定档──→ NEGOTIATING ──预算书确认──→ CONFIRMED ──拆分清单──→ SPLIT
 *   唯一回退：CONFIRMED → NEGOTIATING（业主发起重议，需新建一版预算书）
 */

import { WINDOWS, canWindow, windowSeatAllows } from './window_acl.js';
import { ROLE_LABELS } from './auth.js';
import { TIERS, TIER_KEYS, amountOfTier, splitSegments } from './budget_tiers.js';

/** 三个窗口 key（顺序即 WINDOWS 定义顺序：工程 → 材料 → 劳务） */
export const WINDOW_TYPES = WINDOWS.map((w) => w.key);

/** 窗口中文名：{ eng_budget: '工程预算窗口', ... }（单源取自 window_acl，不在端点里另写一份） */
export const WINDOW_LABELS = WINDOWS.reduce((acc, w) => {
  acc[w.key] = w.label;
  return acc;
}, {});

/** 窗口四态（§2.3），顺序即推进顺序 */
export const WINDOW_STATUSES = ['DRAFT', 'NEGOTIATING', 'CONFIRMED', 'SPLIT'];

/** 四态中文名（设计文档 §2.3 表；屏 28 的状态徽标直接用它） */
export const WINDOW_STATUS_LABELS = {
  DRAFT: '待定档',
  NEGOTIATING: '预算中',
  CONFIRMED: '已确认',
  SPLIT: '已拆分',
};

/**
 * 角色 → designatedMembers 上的席位字段。
 * 注意 supplierIds / contractorIds / aiBudgetIds / aiDocIds 是**数组**，其余是单值。
 */
const SEAT_FIELD = {
  OWNER: 'ownerId',
  DESIGN: 'designId',
  SUPERVISOR: 'supervisorId',
  SUPPLIER: 'supplierIds',
  CONTRACTOR: 'contractorIds',
  PROJECT_ADMIN: 'projectAdminId',
  AI_BUDGET: 'aiBudgetIds',
  AI_DOC: 'aiDocIds',
};

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function nowIso(opts) {
  const v = opts && typeof opts.now === 'function' ? opts.now() : undefined;
  if (typeof v === 'string' && v) return v;
  return new Date().toISOString();
}

/** 会话/账号里可能带 groupIds，但那是缓存；此处以 groups 集合为准做存在性过滤 */
function existingGroupCodes(d, codes) {
  const byCode = new Set(
    (Array.isArray(d && d.groups) ? d.groups : []).map((g) => String(g && g.code)).filter(Boolean),
  );
  return (Array.isArray(codes) ? codes : [])
    .map(String)
    .filter((c) => byCode.has(c));
}

/** 按 groupCode 取组；不存在返回 null */
function groupOfCode(d, groupCode) {
  const code = String(groupCode);
  const groups = Array.isArray(d && d.groups) ? d.groups : [];
  return groups.find((g) => String(g && g.code) === code) || null;
}

/**
 * 该组的指定成员对象（designatedMembers 为准，groupMembers 内嵌对象兜底）。
 * 兼容两种落盘形态：顶层 designatedMembers 数组 / 只在 groupMembers[i].designatedMembers 里。
 */
function designatedOfGroup(d, groupCode) {
  const code = String(groupCode);
  const flat = Array.isArray(d && d.designatedMembers) ? d.designatedMembers : [];
  for (const row of flat) {
    if (!isObj(row)) continue;
    if (String(row.groupCode) === code || String(row.projectId) === code) return row;
  }
  const gms = Array.isArray(d && d.groupMembers) ? d.groupMembers : [];
  for (const gm of gms) {
    if (!isObj(gm)) continue;
    if (String(gm.groupCode) === code && isObj(gm.designatedMembers)) return gm.designatedMembers;
  }
  return null;
}

/**
 * 确定性窗口 id：`bw-{groupCode}-{windowType}`
 * @example windowIdOf('PG-001', 'eng_budget') === 'bw-PG-001-eng_budget'
 */
export function windowIdOf(groupCode, windowType) {
  return `bw-${groupCode}-${windowType}`;
}

/**
 * 惰性创建窗口（§6.2）。
 *
 * - 未知 `groupCode`（groups 里没有）→ 返回 **null**，不创建孤儿窗口；
 * - 未知 `windowType` → **抛错**（枚举错误属编程错误，静默返回 null 会让调用方以为数据缺失）；
 * - 已存在 → 原样返回同一条记录（不更新时间、不重置状态，幂等）。
 *
 * 创建出来的对象**只有 §2.2 那 10 个字段**，无任何成员字段（R2）。
 *
 * @param {object} d 全量数据文档（会被就地 push）
 * @param {string} groupCode 如 'PG-001'
 * @param {string} windowType 'eng_budget' | 'mat_budget' | 'labor_budget'
 * @param {{now?: () => string}} [opts] 仅供测试注入时钟
 * @returns {object|null} 窗口实例
 */
export function ensureWindow(d, groupCode, windowType, opts = {}) {
  if (!isObj(d)) throw new Error('ensureWindow: 第一个参数必须是数据文档对象');
  if (!WINDOW_TYPES.includes(windowType)) {
    throw new Error(`未知窗口类型 windowType=${JSON.stringify(windowType)}，可选值：${WINDOW_TYPES.join(' / ')}`);
  }
  const group = groupOfCode(d, groupCode);
  if (!group) return null; // 未知组 → 不产生孤儿窗口

  if (!Array.isArray(d.budgetWindows)) d.budgetWindows = [];

  const id = windowIdOf(groupCode, windowType);
  const existing = d.budgetWindows.find((w) => isObj(w) && String(w.id) === id);
  if (existing) return existing; // ← 幂等：已存在直接返回，不动 updatedAt

  const at = nowIso(opts);
  const w = {
    id,
    groupId: group.id,
    groupCode: String(group.code),
    windowType,
    status: 'DRAFT',
    tierKey: null,
    currentBookId: null,
    area: null,
    createdAt: at,
    updatedAt: at,
  };
  d.budgetWindows.push(w);
  return w;
}

/**
 * 某账号可见的窗口槽位（纯查询，**不创建任何数据**）。
 *
 * 【返回值是「组 × 窗口」的笛卡尔展开，不是单组视角】—— 很容易误判，务必注意：
 *   同一角色的可见窗口数 = 该账号可见组数 × 该角色能进的窗口列数。
 *   例：des001 服务 PG-001/PG-011/PG-021 三个组，而 DESIGN 只能进 eng_budget 一列，
 *   于是返回 3 条（3 组 × 1 窗口）；但**单看 PG-001 只有 1 个窗口**，不是 3 个。
 *   所以「des001 有 3 个窗口可见」这种说法必须先说清是跨组合计还是组内。
 *   单组视角请用 `windowsOfUser(...).filter(x => x.groupCode === code).length`，
 *   端点层 `GET /api/v2/budget/windows?projectId=` 就是这么收窄的。
 *
 * 可见 = 「组可见」∧ `canWindow(role, windowType, 'r')`
 *   · 组可见：ADMIN 看全部组；否则取账号 groupIds（已存在的才算），
 *     groupIds 为空时回退到「该 userId 出现在哪些 designatedMembers 里」；
 *   · 判定只走**角色层** `canWindow`（8×5 矩阵，ADMIN 全域放行）。
 *     席位层 `windowSeatAllows` 不参与可见性，只用于 seatsOfWindow 筛人 ——
 *     两者语义不同：矩阵回答「这个角色能不能进这类窗口」，
 *     席位模板回答「这个组里具体谁坐在这个窗口」。当前 8 个角色的两份判定
 *     只在 ADMIN 上不同（ADMIN 在全域放行但不在任何 seats 模板里），
 *     若这里也加席位判定，ADMIN 会得到 0 个窗口，与 canWindow 的裁决相悖。
 *
 * 返回项里 `window` 为该槽位已创建的实例，未创建则为 null；`exists` 便于前端区分。
 * 端点层看到 exists=false 再决定是否 ensureWindow（读接口本身不应产生写）。
 *
 * @param {object} d 全量数据文档
 * @param {{userId?:string, id?:string, role?:string, groupIds?:string[]}} user
 * @returns {Array<{id:string, groupCode:string, windowType:string, window:object|null, exists:boolean}>}
 */
export function windowsOfUser(d, user) {
  if (!isObj(d) || !isObj(user)) return [];
  const role = String(user.role || '');

  let codes;
  if (role === 'ADMIN') {
    codes = (Array.isArray(d.groups) ? d.groups : []).map((g) => String(g && g.code)).filter(Boolean);
  } else {
    codes = existingGroupCodes(d, user.groupIds);
    if (!codes.length) {
      const uid = String(user.userId || user.id || '');
      if (uid) {
        codes = (Array.isArray(d.designatedMembers) ? d.designatedMembers : [])
          .filter((row) => isObj(row) && Array.isArray(row.memberIds) && row.memberIds.map(String).includes(uid))
          .map((row) => String(row.groupCode))
          .filter(Boolean);
      }
    }
  }

  const byId = new Map(
    (Array.isArray(d.budgetWindows) ? d.budgetWindows : [])
      .filter(isObj)
      .map((w) => [String(w.id), w]),
  );

  const out = [];
  for (const groupCode of [...new Set(codes)].sort()) {
    for (const windowType of WINDOW_TYPES) {
      if (!canWindow(role, windowType, 'r')) continue;
      const id = windowIdOf(groupCode, windowType);
      const w = byId.get(id) || null;
      out.push({ id, groupCode, windowType, window: w, exists: !!w });
    }
  }
  return out;
}

/**
 * 窗口席位成员（从 designatedMembers **实时**取，不读任何窗口内副本）。
 *
 * 席位模板来自 window_acl 的 WINDOWS[].seats；userId 来自 designatedMembers：
 *   OWNER→ownerId / DESIGN→designId / SUPERVISOR→supervisorId / SUPPLIER→supplierIds[] /
 *   CONTRACTOR→contractorIds[] / PROJECT_ADMIN→projectAdminId / AI_BUDGET→aiBudgetIds[] / AI_DOC→aiDocIds[]
 *
 * 【两个数为什么都要给】「席位」在业务上有两个不同口径，屏 28 与屏 11 各用一个：
 *   · seatRoleCount = 模板里的**角色席位数**（eng 5 / mat 4 / labor 4）——
 *     48 屏设计稿说的「材料预算窗口 4 席」就是这个数，屏 28「窗口席位构成」显示它；
 *   · seatCount     = 本组**实际人数**（eng 5 / mat 5 / labor 5）——
 *     SUPPLIER、CONTRACTOR 在 designatedMembers 上是数组，一个角色可挂多个 userId，
 *     屏 11 成员列表显示的是真实的人。
 *   只给 seatCount 会让屏 28 显示「材料窗口 5 席」与设计稿的 4 席对不上；
 *   只给 seatRoleCount 会让成员列表人数算少。故两个都返回，调用方按用途取。
 *
 * @returns {{
 *   groupCode:string,
 *   windowType:string,
 *   seats:Array<{userId:string,role:string,roleLabel:string}>,
 *   seatCount:number,
 *   seatRoleCount:number,
 *   seatRoles:string[]
 * }}
 */
export function seatsOfWindow(d, groupCode, windowType) {
  // 模板口径与数据无关，缺 designatedMembers 时也要给（屏 28 在未建组的极端情况下仍能显示构成）
  const w = WINDOWS.find((x) => x.key === windowType);
  const seatRoles = w && Array.isArray(w.seats) ? w.seats.slice() : [];
  const base = {
    groupCode: String(groupCode),
    windowType: String(windowType),
    seatRoles,
    seatRoleCount: seatRoles.length,
  };

  const dm = designatedOfGroup(d, groupCode);
  if (!dm) return { ...base, seats: [], seatCount: 0 };

  const seats = [];
  const seen = new Set();
  for (const role of Object.keys(SEAT_FIELD)) {
    if (!windowSeatAllows(role, windowType)) continue;
    const raw = dm[SEAT_FIELD[role]];
    const ids = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    for (const uid of ids) {
      const id = String(uid || '');
      if (!id || seen.has(id)) continue; // 同一 userId 跨角色只记一次，避免重复席位
      seen.add(id);
      seats.push({ userId: id, role, roleLabel: ROLE_LABELS[role] || role });
    }
  }
  return { ...base, seats, seatCount: seats.length };
}

/**
 * 窗口金额与四段（屏 28/34/37 的展示口径）。
 *
 * **这是金额口径的唯一实现**：engine 的 GET /api/v2/budget/windows、
 * scripts/repair_budget_currentbook_*.mjs 的复核断言都调用它，
 * 避免「同一口径两处算法」——本项目已因这类重复吃过两次亏。
 *
 * 【三个窗口的金额语义不同】（屏 33 拆分 → 屏 34/37 显示）
 *   未拆：eng_budget = 整档总额 × 面积；
 *         mat_budget / labor_budget = **待拆分，不给金额**
 *         （amountTotal / segments / amountBasis 一律 null，amountSource = 'pending_split'）
 *   已拆：eng_budget = 整屋总额；mat_budget = 材料 + 辅材；labor_budget = 劳务
 *   依据是设计稿：屏 34 `matTotal = matAmt + auxAmt`、屏 37 只显示劳务。
 *   「已拆」的判据是**预算书上存在 `split`**（unsplit 会把它删掉，自然回退），
 *   而不是窗口 status —— status 是投影，`split` 才是事实。
 *
 * 【M2】未拆分时 mat/labor 为什么给 null 而不是整档总额（AI 预算员审查 2026-12-16 M2）：
 *   WINDOW_MATRIX 允许 SUPPLIER 读 mat_budget、CONTRACTOR 读 labor_budget，
 *   而「整档总额」是**业主的合同总价**。拆分前把这个数下发给材料商/施工队，
 *   等于发包前就把整笔预算摊给议价对手；且它不是「该窗口那张清单的钱」——
 *   拆后 mat 应为 67,123、labor 应为 50,637，与整屋 117,760 根本不是同一口径。
 *   故：**拿不到自己那张清单的数字**时（没 split / lists 缺本窗口的项 / 金额不是有限数）
 *   mat/labor 一律返回 null + amountSource='pending_split'，
 *   绝不在这里退回 amountOfTier（那个数只属于 eng_budget）。
 *   `'pending_split'` 与 `null` 必须区分：null 是「未定档 / 窗口不存在 / 面积非法」，
 *   'pending_split' 是「已定档，等拆分后才有本窗口的钱」—— 前端要据此改口径说明文案。
 *
 * 【注意四段 segments 的口径】
 * `segments`（basic/material/labor/other，成本构成 14/20/39/27）与
 * `split.lists`（发包清单 50~55/38~43/7）是**两套口径**：前者「钱花在哪类成本」，
 * 后者「钱付给谁」。因此**拆分后 mat/labor 窗口的 segments 返回 null**：
 * 它们的金额已经是清单口径，再按四段摊一遍是双重口径套用，会得到
 * 「材料窗口 ¥67,123，其中主材 ¥13,425」这种无人能解读的表述。
 * `eng_budget` 拆分后仍是整屋总额（amountSource 仍为 `tier_total`），四段照常返回。
 *
 * `amountBasis` 必须区分来源，因为两种情况的数字可能完全相同但含义不同：
 *   · `measured`     按窗口实测面积算 → 可作合同依据
 *   · `tier_default` 未测量面积，退回该档 baseArea(128) 的估算 → **仅供参考，不可当合同依据**
 *   · `null`         未定档 / 窗口不存在 / 面积非法 / mat·labor 未拆分待定（没有金额就没有依据）
 * 只给数字不给依据，前端就会把估算值当合同金额显示。
 *
 * @param {object|null} window budgetWindows 里的行；不存在传 null
 * @param {string|null} tierKey 有效档位（调用方已判定非空）
 * @param {object|null} [split] 该组已确认预算书的 `book.split`；未拆或不适用传 null/undefined
 * @returns {{amountTotal:number|null, segments:object|null, amountBasis:'measured'|'tier_default'|null, amountSource:'tier_total'|'split_material'|'split_labor'|'pending_split'|null}}
 */
export function windowAmountOf(window, tierKey, split = null) {
  const none = { amountTotal: null, segments: null, amountBasis: null, amountSource: null };
  if (!window || !tierKey) return none;
  const key = String(tierKey);
  if (!TIER_KEYS.includes(key)) return none;
  const tier = TIERS[key];
  if (!tier) return none;
  const measured = Number(window.area);
  const hasMeasured = Number.isFinite(measured) && measured > 0;
  const area = hasMeasured ? measured : tier.baseArea;
  if (!area) return none;

  // 【M1 防御】存量脏数据（历史写入的 area=0.0001 / 100000 等）不能把 GET /windows 打 500：
  // amountOfTier 现在按 invalidAreaReason 抛错（区间 1~5000 + 最多 2 位小数），
  // 这里 catch 后降级为「金额未知」（amountTotal=null），让读端点继续可用。
  let amountTotal;
  try {
    amountTotal = amountOfTier(key, area);
  } catch (e) {
    return none;
  }

  // 【M2】材料/劳务窗口的金额只有两个合法来源：**自己那张清单**（已拆）或**待拆分**（未拆）。
  // 「整档总额」永远不属于这两个窗口 —— 那是整屋总价，正是 M2 要挡的东西。
  // 判据只认 split.lists（`unsplit` 会整块删掉 split，自然回退到待拆分）；
  // 不看窗口 status —— status 是投影，split 才是事实（与下面「已拆」的判据同一口径）。
  //
  // 【F2 · 2026-12-16 QA 复验】判据从「!lists 才 pending」扩成「**拿不到自己清单的数字就 pending**」：
  //   ① 没有 split / 没有 split.lists；
  //   ② 有 lists 但缺本窗口要的项（mat 要 material + auxiliary，labor 要 labor）；
  //   ③ 项在但 amount 不是有限数（'58880' 这种字符串、null、NaN —— 只有 typeof === 'number'
  //      且 Number.isFinite 才算数）。
  //   三种都不得回落 tier_total：回落会让 mat/labor 重新显示 117760（历史变体/手工改库就会触发）。
  // 已拆三分支的正常路径（有完整数字）一字未改。
  const wt = String(window.windowType || '');
  const lists = split && split.lists && typeof split.lists === 'object' ? split.lists : null;
  const isListWindow = wt === 'mat_budget' || wt === 'labor_budget';
  // 待拆分：金额、四段、依据一起 null（basis 描述的是「某笔金额的依据」，金额待定时留着
  // 'measured' 会让前端画出「实测面积 · 可作合同依据」却没有任何金额）。
  const pendingSplit = { amountTotal: null, segments: null, amountBasis: null, amountSource: 'pending_split' };

  let amountSource = 'tier_total';

  // 拆分后 mat/labor 只显示各自清单的钱，eng 仍是整屋总额
  if (lists) {
    const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    if (wt === 'mat_budget') {
      const mat = num(lists.material && lists.material.amount);
      const aux = num(lists.auxiliary && lists.auxiliary.amount);
      if (mat != null && aux != null) { amountTotal = mat + aux; amountSource = 'split_material'; }
    } else if (wt === 'labor_budget') {
      const labor = num(lists.labor && lists.labor.amount);
      if (labor != null) { amountTotal = labor; amountSource = 'split_labor'; }
    }
  }

  // mat/labor 没落到任何 split 口径（上面三种情形）→ 待拆分，绝不回落整档总额。
  // eng_budget 不进这条分支：它始终 tier_total（eng 的金额本来就是整屋总价）。
  if (isListWindow && amountSource === 'tier_total') return pendingSplit;

  return {
    amountTotal,
    // 四段只在「整屋预算」口径下有意义。
    // 拆分后 mat/labor 的金额是「付给材料商/施工队的钱」，再按 14/20/39/27 摊一遍
    // 就是双重口径套用：会出现「材料窗口 ¥67,123，其中主材 ¥13,425」这种没人看得懂的表述
    // ——材料窗口里全都是材料相关支出，不存在「主材只占 20%」。
    // 所以拆分口径下 segments 给 null，让前端画「不适用」而不是画一张错的饼图。
    // eng_budget 拆分后仍是整屋总额，amountSource 仍是 tier_total，四段照常给。
    segments: amountSource === 'tier_total' ? splitSegments(amountTotal, tier.segments) : null,
    amountBasis: hasMeasured ? 'measured' : 'tier_default',
    amountSource,
  };
}

/**
 * 该组该窗口是否已存在（不创建）。端点层判断「读接口要不要落一条 DRAFT」时用。
 */
export function findWindow(d, groupCode, windowType) {
  const id = windowIdOf(groupCode, windowType);
  const list = Array.isArray(d && d.budgetWindows) ? d.budgetWindows : [];
  return list.find((w) => isObj(w) && String(w.id) === id) || null;
}
