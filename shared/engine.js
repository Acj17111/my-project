import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { JsonStore, createSeed, clone } from './store.js';
import * as StoreV2 from './store.js';
import {
  ROLES, PUBLIC_ROLES, ROLE_LABELS, PROJECT_STATES, PROJECT_STATE_LABELS, PROJECT_TRANSITIONS,
  can, hashPassword, verifyPassword, newToken, newId, maskSensitive, maskPhone, publicUser, shapeRecord,
  tokenCandidates,
  AGENT_ROSTER_ROLES, ACCEPTANCE_SIGN_ROLES, SIGNER_ROLES, LIST_KEYS,
} from './auth.js';
import * as AuthV2 from './auth.js';
import {
  routeFlow, recordDaily, sealProject, scanSealCandidates, sealEligibility,
  backupStatus, getBackupAdapter, writeContractSignedEffects, sealClearCounts, sealRowsOf,
  ARCHIVE_TYPES, ARCHIVE_LABELS, ARCHIVE_WRITE_ROLES,
  MAIN_STEPS, SUB_STAGES, GUARDS, ROLE_ENTRIES, ATTACHMENT_CATEGORIES, stagesPayload,
  PLAN_KINDS, CONTRACT_TYPES, BACKUP_PROVIDER,
  canArchive, visibleArchiveTypes, canWriteArchive, archiveLabel,
} from './flow.js';
import * as WindowACL from './window_acl.js';
import { screensOf, SCREEN_ACL } from './screen_acl.js';
import * as SuspendGuard from './suspend_guard.js';
import * as BudgetTiers from './budget_tiers.js';
import * as BudgetItems from './budget_items.js';
import * as BudgetItemTemplates from './budget_item_templates.js';
import * as BudgetWindow from './budget_window.js';
import * as EstimateDeviation from './estimate_deviation_warn.js';
import * as TakeoffAdapter from './takeoff_adapter.js';
// 条目级 AI 生成受控适配层（T5 立项 TC-T5-20261222-01：开关默认关 + 注入契约 + 脱敏 + 规则校验兜底；
// 纯函数只读库，不联网、不读 env、不 import engine；唯一 import 是 budget_items.js，无循环依赖）
import * as AiItemGenerator from './ai_item_generator.js';
// 图纸工程量受控导入适配层（T6 立项 TC-T6-20261222-01：默认不执行、不联网、不硬编码源；
// 纯函数只读库，不 import engine，无循环依赖；只产出 measuredQty 更新清单）
import * as BudgetImportAdapter from './budget_import_adapter.js';
import * as BudgetFee from './budget_fee.js';
// AI 资料员定时工作流（纯函数：解析例会协定 / 生成两张图表 / 生成协调提示）
//
// 【循环依赖说明】本文件 export trafficLightOf，而 ai_doc_workflow.js 从这里 import 它。
// ESM 的循环依赖在「只在函数体内引用、不在模块顶层求值」时是安全的：
//   · engine.js 顶层只用 AI_DOC_WORKFLOW.xxx（在方法内调用，不在 import 时求值）
//   · ai_doc_workflow.js 顶层只 import 符号，trafficLightOf 在函数体内才被调用
// 因此两边都能正常加载。若将来把任一方的调用提到模块顶层，会得到 undefined —— 切勿这样做。
import * as AI_DOC_WORKFLOW from './ai_doc_workflow.js';
// AI 预算员技能注册表 + 预算问题意图路由（纯规则、无 LLM；不 import engine，无循环依赖）
import * as AIBudgetSkills from './ai_budget_skills.js';
// AI 资料员辅助（无 LLM、只读：分类检索 / 内容摘要 / 信息校验 / 问答支持；不 import engine，无循环依赖）
import * as AIDocAssist from './ai_doc_assist.js';

const DEFAULT_DATA_DIR = fileURLToPath(new URL('../data/', import.meta.url));
const ROOT_DIR = fileURLToPath(new URL('../', import.meta.url));
// 与 shared/flow.js 的 FILES_DIR 同源（均为 <ROOT>/archive/files），server 层亦按此约定做二次校验
const FILES_DIR_LOCAL = path.resolve(ROOT_DIR, 'archive', 'files');

export const MODULES = [
  { key: 'overview', label: '平台桌面', icon: '◈' },
  { key: 'projects', label: '项目资料', icon: '▣' },
  { key: 'customers', label: '客户管理', icon: '♙' },
  { key: 'progress', label: '施工计划与进度', icon: '▤' },
  { key: 'budgets', label: '预算与成本', icon: '◫' },
  { key: 'materials', label: '材料合约', icon: '▦' },
  { key: 'changes', label: '工程变更', icon: '⇄' },
  { key: 'messages', label: '交流窗口', icon: '✉' },
  { key: 'warranty', label: '竣工与维保', icon: '✔' },
  { key: 'shares', label: '分享访问', icon: '↗' },
  { key: 'admin', label: '管理员后台', icon: '⚙', adminOnly: true },
];

const RESOURCES = {
  projects: { prefix: 'prj', fields: ['code', 'name', 'customerId', 'address', 'area', 'status', 'budgetTotal', 'spent', 'startDate', 'endDate', 'ownerId'], required: ['name'] },
  customers: { prefix: 'cus', fields: ['name', 'phone', 'email', 'type', 'note'], required: ['name'] },
  progress: { prefix: 'prg', fields: ['projectId', 'node', 'planStart', 'planEnd', 'actualStart', 'actualEnd', 'percent', 'status', 'note'], required: ['projectId', 'node'] },
  budgets: { prefix: 'bud', fields: ['projectId', 'category', 'planned', 'actual', 'note'], required: ['projectId', 'category'] },
  materials: { prefix: 'mat', fields: ['projectId', 'name', 'spec', 'unit', 'qty', 'unitPrice', 'supplier', 'status'], required: ['projectId', 'name'] },
  changes: { prefix: 'chg', fields: ['projectId', 'title', 'reason', 'deltaAmount', 'deltaDays', 'status'], required: ['projectId', 'title'] },
  warranty: { prefix: 'war', fields: ['projectId', 'item', 'until', 'status', 'contact'], required: ['projectId', 'item'] },
  messages: { prefix: 'msg', fields: ['projectId', 'content'], required: ['projectId', 'content'] },
};

const pick = (body, fields) => {
  const out = {};
  for (const f of fields) if (Object.prototype.hasOwnProperty.call(body, f)) out[f] = body[f];
  return out;
};

// ---------------------------------------------------------------------------
// v2 受控扩展：常量、兜底、统一授权收口
// 说明：data-engineer 并行落盘 shared/{store,auth,seed}.js 期间，本节用
// namespace 容错消费 §附录 C 冻结的导出签名；真实导出落盘后自动优先，未落盘时
// 以本地兜底保证 engine.js 可加载、17 项 L0 回归不受影响。不写任何对方文件、不造 shim。
// ---------------------------------------------------------------------------
const COMPANY_CODE = 'DECOR-HZ-2026';

/**
 * 回收站保留期（天）：已删档案超过这个天数即物理清除。
 *
 * 依据：档案是法律凭证，删除后需保留可找回的窗口期；90 天足够覆盖
 * 「误删后过一阵才发现」的常见情形，又不会让 d.archives 无限膨胀。
 * 可用环境变量覆盖（便于测试与临时调整）。
 */
export const ARCHIVE_TRASH_RETENTION_DAYS = (() => {
  const n = Number(process.env.ARCHIVE_TRASH_RETENTION_DAYS);
  return Number.isFinite(n) && n > 0 ? n : 90;
})();

/**
 * 登录失败保护参数。
 *
 * 【为何阈值是 5】常规做法。太小（如 3）会让手误的正常用户被锁；
 * 太大（如 800）形同虚设 —— 实测 800 次全为 401、账号从未锁定，
 * 等于对密码爆破零防护。
 *
 * 【为何 15 分钟】够长到让暴力尝试失去经济性（约每小时 4 次机会），
 * 又够短到用户忘记密码时不至于长时间自锁。
 *
 * 可用环境变量覆盖（便于测试，避免测试等 15 分钟）。
 */
export const LOGIN_MAX_FAILS = (() => {
  const n = Number(process.env.LOGIN_MAX_FAILS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 5;
})();

export const LOGIN_LOCK_MINUTES = (() => {
  const n = Number(process.env.LOGIN_LOCK_MINUTES);
  return Number.isFinite(n) && n > 0 ? n : 15;
})();

/**
 * 审计日志保留天数。
 *
 * 【为何改成按时间保留】原先用「最多 500 条」的硬上限（超出删最早）。
 * 问题：攻击者只要制造足够多的无关审计事件，就能把攻击痕迹挤出窗口 ——
 * 800 次登录失败会把 500 条上限直接刷满，最早的失败记录全部丢失。
 * 改为按时间保留后，日志量随使用时长增长，但与「事件条数」脱钩，
 * 不能靠刷事件把旧记录挤掉。
 *
 * 可用环境变量覆盖。
 */
export const AUDIT_RETENTION_DAYS = (() => {
  const n = Number(process.env.AUDIT_RETENTION_DAYS);
  return Number.isFinite(n) && n > 0 ? n : 30;
})();

/** 审计查询单次最多返回条数（用户要求：单次上限 500） */
export const AUDIT_PAGE_MAX = 500;

/**
 * 审计清理的触发节奏：**每累计 N 次 audit() 调用，或距上次清理超过 M 分钟**，
 * 先到者执行。
 *
 * 【为什么不再每次 audit() 都清理】
 * 原实现把 pruneAudit 挂在每次 audit() 尾部。实测开销（云端现有 2831 条）：
 *      2,831 条 → 1.44 ms/次
 *     10,000 条 → 5.24 ms/次
 *     30,000 条 → 14.72 ms/次
 * 全项目 audit() 有 72 个调用点，一次请求可能触发多条（批量导入/归档），
 * 开销会累乘。改为周期性触发后，绝大多数调用只做一次整数加/比较。
 *
 * 【默认值怎么定的】
 *   N = 200 次：按「一次请求平均写 1~2 条审计」估算，200 次约等于
 *              100 次请求；此时执行一次 O(n) 过滤，摊到每次调用的成本
 *              约为原来的 1/200，可忽略。
 *   M = 10 分钟：覆盖「写审计很少但服务长时间不动」的场景 ——
 *              若只靠计数，低频服务可能几天都不清理，过期记录一直留着。
 *              10 分钟也远小于保留期 30 天，不会造成明显的过期滞留。
 *
 * 【两者为何要并存】
 *   只看计数：低频系统长期不清理（可能永久不触发）。
 *   只看时间：高频系统在 M 分钟内堆积大量记录才清一次，
 *            期间每次 audit() 都要面对更大的数组。
 *
 * 可用环境变量覆盖（便于测试用极小值快速验证）。
 */
export const AUDIT_PRUNE_EVERY_CALLS = (() => {
  const n = Number(process.env.AUDIT_PRUNE_EVERY_CALLS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 200;
})();

export const AUDIT_PRUNE_EVERY_MINUTES = (() => {
  const n = Number(process.env.AUDIT_PRUNE_EVERY_MINUTES);
  return Number.isFinite(n) && n > 0 ? n : 10;
})();

/**
 * 【N2】aiWorkflowRuns 的保留天数。
 *
 * 为什么需要清理：该集合只增不删，30 组 × 2 类（推送/归档）× 365 天
 * ≈ 21,900 条/年，而 findWorkflowRun 是全表线性查找，每次推送要对
 * 全部记录扫 30 遍（每组一次）。一年后单次推送的查找量达 60 万次比较。
 *
 * 为什么保留 30 天就够：去重只需要「今天有没有推过」，排查通常看近几天。
 * 超过 30 天的记录对业务与排障都没有价值。
 *
 * 与 AUDIT_RETENTION_DAYS 保持同样的环境变量可覆盖风格。
 */
export const AI_RUNS_RETENTION_DAYS = (() => {
  const n = Number(process.env.AI_RUNS_RETENTION_DAYS);
  return Number.isFinite(n) && n > 0 ? n : 30;
})();

/**
 * 【N2】每累计多少次写入才触发一次清理。
 *
 * 为什么不用「每次写入都清理」：清理本身要遍历全表，若每次 recordWorkflowRun
 * 都扫一遍，反而比不清理更慢。用计数器把开销摊薄到 1/50。
 * 为什么是 50：一次推送 30 组会产生 30 次写入（每组一条），
 * 50 意味着大约每两轮工作流清理一次，频率适中。
 */
export const AI_RUNS_PRUNE_EVERY_WRITES = 50;

// ---------------------------------------------------------------------------
// 【R7 · 工作流显式业务日判据】唯一真源
//
// 手动端点 POST /api/v2/ai/workflow/push|archive 的 body.date、runDailyPlanPush /
// runDailyArchive 的 opts.today、server 调度器传来的 dateKey 共用这一把尺子。
// 判据与 recordDailyAuto 的 /^\d{4}-\d{2}-\d{2}$/ 同款（YYYY-MM-DD 形状）；
// 这里不复制正则字面量，recordDailyAuto 也改调 isValidWorkflowDateKey，
// 避免两处各自演化。形状之外只校验月/日的**取值范围**（01-12 / 01-31），
// 不做日历有效性（'2026-02-30' 是合法格式串，是否为真实日期属 R11 另议），
// 以免误拒调度器边界值。
// ---------------------------------------------------------------------------
const WORKFLOW_DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 显式传入的工作流业务日是否为合法的格式串。
 *
 * 必须是字符串本身（不做 String() 转换）：端点层已先把 body.date 归一化成
 * trim 后的字符串，引擎入口则直接面对调用方的 opts.today。数字 / 对象 / null
 * 一律不算合法，避免隐式转换把 '12345' 之类的脏值放进分隔符结构。
 * 月份/日期取值范围属于「格式串」的一部分（'2026-13-01' 非法），但各月天数
 * 与闰年判定不做（'2026-02-30' 放行）——那是日历有效性，另议。
 *
 * @param {*} value 待判定的值
 * @returns {boolean} 合法 YYYY-MM-DD 格式串返回 true
 */
export function isValidWorkflowDateKey(value) {
  if (typeof value !== 'string' || !WORKFLOW_DATE_KEY_RE.test(value)) return false;
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

/**
 * 解析两条每日工作流的业务日：显式 today 必须先过格式判据，未显式传入才兜底。
 *
 * 【为什么不静默回落】非法显式 date 若回落到本地业务日，调用方会以为自己
 * 指定了某一天，实际写到另一天的日档里；而 '|' 之类字符还会污染
 * `${groupCode}|${dateKey}` 的分隔符结构。这里在写 aiWorkflowRuns 之前抛错。
 *
 * @param {object} opts runDailyPlanPush / runDailyArchive 的入参
 * @param {string} nowIso 引擎当前时刻（ISO），用于 localDateOnly 兜底
 * @returns {string} 'YYYY-MM-DD'
 * @throws {Error} INVALID_DATE —— 显式传入的 today 不是合法格式串
 */
export function resolveWorkflowDateKey(opts, nowIso) {
  const explicit = opts && opts.today;
  if (explicit === undefined) return AI_DOC_WORKFLOW.localDateOnly(nowIso);
  if (!isValidWorkflowDateKey(explicit)) {
    const err = new Error(`INVALID_DATE: today 必须是 YYYY-MM-DD 格式串，实得 ${String(explicit).slice(0, 120)}`);
    err.errCode = 'INVALID_DATE';
    throw err;
  }
  return explicit;
}

/**
 * 【R6 · 日档归属标记】只有本流程新建的当日 documents 档案才带这个标记。
 *
 * 与 dailyArchives 行的 source: 'AI_DOC_AUTO' 是两回事：那个是日档行来源，
 * 本常量是 archives[].dailyKeySource，用来区分「服务端写的 dailyKey」与
 * 「直写数据 / 导入伪造的 dailyKey」。不用 createdBy（取 aiDocIds[0] 不稳定）
 * 也不用 note（可变文案）作判据。
 */
export const AI_DOC_DAILY_KEY_SOURCE = 'AI_DOC_AUTO';

/**
 * 幂等重放缓存（`this.idempotency`）的容量上限：最多保留多少条已成功响应。
 *
 * 【为什么要有上限】`this.idempotency` 是请求级幂等重放用的内存 Map，原先既无上限
 * 也无 TTL：任意客户端带**不同**的 `Idempotency-Key` 连续 POST，它就只增不减 ——
 * 长期运行的实例（cloud store 常驻）内存**单调增长**，而这条增长路径完全由外部请求驱动。
 *
 * 【为什么是 500】够覆盖「客户端重试窗口内在途」的全部键（真实并发重试量级是个位到几十），
 * 又能把最坏情况下的常驻内存钉在可预算范围内。上限本身不该成为新的内存面，故必须 < 1000。
 *
 * 【淘汰策略：FIFO，只淘汰、不改语义】Map 的迭代序即插入序，超限时删除**最早插入**的键。
 * 不加 TTL（会引入时间依赖，让行为随机器时钟漂移），不改 `status < 400` 的缓存门槛，
 * 也不改命中判定顺序：**没有被淘汰的键，重放行为与改前 100% 相同**。
 */
export const IDEMPOTENCY_MAX = 500;

/**
 * 不参与幂等录制的路径集合：命中时**不查 Map、不写 Map、不做重放短路**，直接进路由。
 *
 * 【为什么路由端点要排除】`POST /api/v2/ai/skills/route` 是**确定性纯函数**
 * （输入文本 → 固定路由结果，不读时钟、不持有状态），同一个请求体调两次必得同一响应；
 * 且它**不写 audit / 不写 agentCalls**（见 docs/AI预算员默认技能清单_20261216_v1.md 第三节：
 * 「不记调用流水：路由不是一次 AI 动作」）。缓存它既无收益，又因为「把整份响应对象
 * 深拷贝进 Map」而白白放大内存面 —— 排在 F4-a 上限之上，等于用无收益的条目去挤掉
 * 真正需要重放的写请求。
 *
 * 【排除的边界】只影响「录不录」：响应体**不变**（不会多出 `idempotencyReplay`），
 * 状态码与字段与不幂等的普通 POST 逐一相同。
 */
export const IDEMPOTENCY_NO_STORE_PATHS = ['/api/v2/ai/skills/route', '/api/v2/ai/doc/ask'];

/** 当前主机名：用于区分「同机重启」与「跨机多实例」 */
const HOST_NAME = (() => {
  try { return String(os.hostname()); } catch { return 'unknown'; }
})();

/**
 * 判断某 PID 是否仍存活（仅用于同机旧进程识别）。
 *
 * 【为什么不抛异常】探测失败一律当作「已退出」——
 * 误判为「活着」会导致每次部署都告警（噪音），
 * 误判为「已退出」只是少一次告警，且此时心跳 TTL 仍是第二道关。
 */
function isPidAlive(pid) {
  try {
    process.kill(pid, 0); // 信号 0 只做存在性检查，不实际发信号
    return true;
  } catch (e) {
    // EPERM = 进程存在但无权限（不算已退出）
    return e && e.code === 'EPERM';
  }
}

/**
 * 把外部传入的时间串锚定成**显式带时区**的 ISO 串。
 *
 * 【为什么必须做】`Date.parse('2026-12-09 08:00')` 不带后缀时，
 * 按 ECMAScript 规范会被当成**容器本地时区**解析 —— 同一份数据在不同
 * 时区的机器上会差出整数小时，本项目曾因此让用户可见时间整体漂移。
 *
 * 处理分三种：
 *   ① 已带 Z 或 ±HH:MM  → 原样返回
 *   ② 纯日期 YYYY-MM-DD → 补 T00:00:00.000Z
 *   ③ 日期 + 时刻       → 空格换 T，补 Z
 * 其余无法识别的原样返回，由 Date.parse 返回 NaN，调用方判空跳过。
 */
export function anchorIsoUtc(raw) {
  const t = String(raw == null ? '' : raw).trim();
  if (/Z$|[+-]\d{2}:\d{2}$/.test(t)) return t;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t + 'T00:00:00.000Z';
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(t)) {
    return t.replace(' ', 'T') + 'Z';
  }
  return t;
}

/** 激活码有效期：24 小时（屏 02 第一步） */
const ACTIVATION_TTL_MS = 24 * 3600 * 1000;

/**
 * 6 位数字一次性激活码。
 *
 * 【安全取舍——照抄到生产前必读】演示环境把明文存进 `group.registration.code`，
 * 因为管理员需要能重新查看并把码转告项目管理员。**生产环境必须存 hash 且不提供回显**，
 * 需要重发时重新生成一个新码（并把旧码置空）。
 * 三条硬约束在任何环境下都不变：不进审计 detail、不进日志、不进 GET /groups 的返回。
 */
function newActivationCode() {
  return String(randomInt(100000, 1000000));
}
const PORTAL_TTL_SECONDS = 300;
const PORTAL_SCOPE = ['PORTAL_GROUP_READONLY'];

const V2_COLLECTION_KEYS = [
  'groups', 'groupAccounts', 'groupMembers', 'designatedMembers', 'archives', 'directMessages',
  'notifications', 'calls', 'serviceChats', 'attachments', 'flowStates', 'flowSteps', 'quotes',
  'contracts', 'plans', 'dailyArchives', 'sealedPackages', 'portalTickets', 'backupJobs',
  'quoteReplies', 'quoteNegotiations',
  // 预算窗口（惰性创建，无初始行）：与 store.js 的 LAZY_V2_COLLECTIONS 必须成对出现，
  // 漏一处会在 data 侧未落盘时让 this.d.budgetWindows 为 undefined。
  'budgetWindows', 'budgetBooks',
  // AI 调用记录（惰性创建，无初始行）：一次 AI 初估 = 一次调用。
  // 与 budgetWindows 同理，必须同时出现在 store.js 的 LAZY_V2_COLLECTIONS 里。
  'agentCalls',
  // AI 资料员定时工作流的执行记录（惰性创建，无初始行）：
  // 每行 = 一次「08:30 推送」或「18:30 归档」，含 groupCode / kind / dateKey / 结果。
  // 用途：① 同日去重（避免 setInterval 重复触发）② 失败可重试定位 ③ 供前端展示执行历史。
  'aiWorkflowRuns',
  // 清单条目（O2 条目级查漏模型，惰性创建，无初始行）：每行 = 一条明细
  // （bookId / listKey / seq / name / spec / unit / quantity / unitPrice / amount ...）。
  // 与 store.js 的 LAZY_V2_COLLECTIONS 必须成对出现；漏一处 data 侧会 undefined 崩溃。
  'budgetItems',
  // Q4 落点 B：AI 调用成本记录（惰性创建，无初始行）：每行 = 一次混元调用。
  // 与 store.js 的 LAZY_V2_COLLECTIONS 必须成对出现；漏一处 data 侧会 undefined 崩溃。
  'aiCostRecords',
];

/**
 * 屏 22 · AI 智能体中心（名册 + 真实调用记录）
 *
 * 【口径演进】骨架画了 4 个 KPI，起初只有「常驻智能体」有数据源，其余三项如实标「未建模」。
 * 用户随后裁定给「调用记录」建模，并定义口径：**一次 AI 初估 = 一次调用**。
 * 于是现在的数据现实是：
 *   常驻智能体   groupAccounts 里 10 个 AI 账号（AI_BUDGET 5 + AI_DOC 5）        ✓ 有源
 *   本周调用     agentCalls 集合，由 POST /budget/window/{code}/estimate 成功时落  ✓ 有源
 *   自动反馈率   ✗ 无「反馈」动作，定义不存在 → 仍在 notModeled
 *   待确认建议   ✗ 系统没有「建议」概念       → 仍在 notModeled
 *
 * 【调用记录的三条硬口径】（改动前先读，别凭直觉改）
 *  ① 只记**成功**的初估。停组 / 无权限 / 窗口未定档 / 已锁定等失败路径一律不记 ——
 *     AI 没算成，就不该在「调用次数」里占一格。
 *  ② `changed:false` 也记。重复算同一个值，AI 确实又执行了一遍，那是真实调用；
 *     不因为「结果没变」就把调用抹掉。审计（BUDGET_ESTIMATE）与调用记录在这里**故意不同步**：
 *     审计按内容去重防止刷屏，调用记录按次数如实计数。
 *  ③ **agentId 是执行者，不是触发者**。设计提资 / 管理员代触发时，触发者是 ctx.p.userId，
 *     但真正算价的是本组 aiBudgetIds 席位上的 AI 预算员。混了这两者，调用记录就失去意义
 *     （会变成「DESIGN 调用了 5 次」这种错误结论）。本组席位空缺时 agentId 记 null，
 *     绝不拿触发者顶替；这些无主记录计入 summary 的 unattributed，不摊到任何 agent 头上。
 *
 * Idempotency-Key 重放由引擎层 request() 统一短路（成功结果直接回放，不进路由），
 * 因此天然不会重复落记录，本组端点不需要自己再判一次幂等键。
 *
 * POST /api/v2/agents/{id}/confirm 仍**不实现**（没有「建议」概念，让前端不显示按钮；
 * 请求自然落到 route() 末尾的 404，不写 501 之类多余分支）。
 *
 * 席位与角色的对应关系是**一对一**：AI_BUDGET 占 aiBudgetIds 席，AI_DOC 占 aiDocIds 席。
 * 名册里的 groupCodes 一律从 designatedMembers 反查，不读 account.groupIds ——
 * groupIds 是种子里「显式落盘的轮转结果」，一旦席位表被改（增删席位），两者会漂移；
 * 反查才是「此刻谁在本组任职」的唯一事实。
 */
// 方案 B（2026-12-15）：放开 AI_BUDGET / AI_DOC 查看自己的调用记录，但必须服务端强制收窄：
//   · AI 角色在 agentRosterView 里只能看到「自己那一行」，summary 按自己重算；
//   · AI 角色在 /agents/actions 里强制 agentId = ctx.p.userId（忽略外部传入的 query）。
// 不这样做的话，仅加白名单会让 AI 看到全平台名册与他组金额/触发人。
const AGENT_SEAT_TYPES = ['aiBudgetIds', 'aiDocIds'];           // 30 组 × 2 类席位 = 60 席
const AGENT_ROLE_TO_SEAT = { AI_BUDGET: 'aiBudgetIds', AI_DOC: 'aiDocIds' };
const AGENT_ROLE_ORDER = ['AI_BUDGET', 'AI_DOC'];               // 名册排序：预算员在前
const AGENT_ACCOUNT_STATUS_LABELS = { APPROVED: '已启用', PENDING: '待审核', SUSPENDED: '已停用', REJECTED: '已驳回' };
// 「调用记录」已建模，剩下两项仍无数据源。顺序与屏 22 的四个 KPI 从左到右一致，
// 前端 notModeled 直接照抄，不另建一套措辞。
const AGENT_NOT_MODELED = ['自动反馈率', '待确认建议'];

/**
 * 导入快照（POST /api/admin/import）结构校验用的两张清单。
 *
 * 【为什么不复用 ensureV2Collections 的键表】
 * ensureV2Collections 的语义是「**缺失**的键补默认值」，它不检查「**存在但类型错**」的键。
 * 而导入要挡的正是后者：一份 `audit: null` 或 `groups: {}` 的快照能顺利通过
 * ensureV2Collections（键都在），然后在 rebuildV2 / audit 里崩掉 —— 且崩在 replace 落盘之后。
 *
 * 【判据来源】从运行中服务的 GET /api/admin/export 取真实快照，46 个顶层键中
 * 36 个是数组、10 个是对象/标量。下面只列「成为数组时才会被 push/concat/filter 的地方」，
 * 也就是类型错了必然导致崩溃或静默丢数据的那些；其余标量键（schemaVersion 等）
 * 由下游各自兜底，不在此扩大范围。
 */
const REQUIRED_ARRAY_COLLECTIONS = [
  // 核心 —— 崩点与身份
  'audit',            // audit() 无条件 push —— 本缺陷的原始崩溃点
  'users',
  'projects',
  // 注意：**sessions 不在这里** —— 真实快照里它是 {token: {...}} 对象，
  // 归 REQUIRED_OBJECT_KEYS。写进数组清单会误拒每一份合法快照（2026-12-14 踩过）。
  // 组织与权限
  'groups',
  'groupAccounts',
  'groupMembers',
  'designatedMembers',
  // 档案与资料
  'archives',
  'attachments',
  'shares',
  'sealedPackages',
  'dailyArchives',
  // 预算与金额
  'materials',
  'budgets',
  'budgetBooks',
  'budgetWindows',
  'changes',
  'quotes',
  'quoteReplies',
  'quoteNegotiations',
  'customers',
  // 流程与合同
  'contracts',
  'flowStates',
  'flowSteps',
  'plans',
  // 施工与维保
  'progress',
  'warranty',
  // 沟通与客服
  'messages',
  'directMessages',
  'calls',
  'notifications',
  'serviceChats',
  'portalTickets',
  // AI 工作量与备份
  'agentCalls',
  'aiWorkflowRuns',
  // Q4 落点 B：AI 调用成本记录（宿主 onCall 落；随 flush 进 store.json/云端）
  'aiCostRecords',
  'backupJobs',
];

/**
 * 对象类键：非对象会让 rebuildV2 静默丢配置，或让计数器自愈崩溃。
 *
 * 注意 `sessions` / `accounts` / `attachmentsMeta` 在真实快照里是**对象不是数组**
 * （实测 GET /api/admin/export：46 键中 10 个非数组），不要想当然按「会话列表」当数组。
 */
const REQUIRED_OBJECT_KEYS = [
  'policyFlags',      // rebuildV2 读它；非对象会被重建为空对象，静默丢弃用户配置
  'counters',         // liftLegacyCounters 依赖
  'countersV2',       // liftV2Counters 依赖
  'sessions',         // 会话表 {token: {...}} —— 实测是对象，不是数组
  'accounts',         // 账号凭据表 {账号: {...}}
  'attachmentsMeta',  // 附件元数据索引 {id: {...}}
];
// AI 预算员的五类真实动作。key 与审计 action 同名，避免一个动作两套叫法。
// 注意：只有 BUDGET_ESTIMATE / BUDGET_BOOK_UNSPLIT 的动作名与审计完全一致；其余三个的审计动作名
// 分别是 BUDGET_BOOK_CREATED / BUDGET_BOOK_SPLIT / BUDGET_ITERATION，
// 但 agentCalls 里统一记 BUDGET_* 的短名（见下），不要在这里写审计名。
// 【为什么初估叫 BUDGET_ESTIMATE 而出稿叫 BUDGET_BOOK_CREATE】审计里两者是不同集合
// （BUDGET_ESTIMATE 落 estimate 快照，BUDGET_BOOK_CREATED 落 book 主键），
// agentCalls 只回答「AI 做了几次什么动作」，故统一用 BUDGET_ 前缀的短名，
// 需要回查细节时靠 traceId 对回审计，不靠动作名逐字相同。
const AGENT_CALL_ACTIONS = {
  BUDGET_ESTIMATE:    'AI 初估',
  BUDGET_ITERATION:   '方案迭代',
  BUDGET_BOOK_CREATE: '预算书出稿',
  BUDGET_BOOK_SPLIT:  '清单拆分',
  // 【为什么要单独立一个「撤回」】split 一直落 agentCalls，unsplit 原来只写审计 ——
  // 同一对互逆操作的口径不一致，屏 22 会出现「清单拆分 ×2」却看不出中间撤回过一次，
  // 等于把「拆了又撤、再拆一次」记成两次净新增工作量。撤回同样是 AI 执行的一次动作
  // （它改了窗口状态与 book.split），按「一次 AI 动作 = 一次调用」的口径必须计数。
  // 注意这是**新增动作键**，不是改 BUDGET_BOOK_SPLIT 的语义：前端若要区分
  // 「净拆分次数」，应自行用 byAction 的 split 减 unsplit，而不是让后端把撤回藏进拆分里。
  BUDGET_BOOK_UNSPLIT: '清单撤回',
};
// 空集时前端贴这句：口径说明，而不是「未建模」—— 空代表「本周没人发起过 AI 动作」，不是功能没做。
// 【措辞】从「一次 AI 初估计为一次调用」改为「一次 AI 动作记为一次调用」：
// 落 agentCalls 的动作已不止初估（还有迭代/出稿/拆分/撤回），旧措辞会让屏 22 的 KPI 口径说错话。
const AGENT_ACTIONS_NOTE = '一次 AI 动作记为一次调用：一次 AI 初估、一轮方案迭代、一版出稿、'
  + '一次清单拆分、一次清单撤回各记一次；记录含执行智能体、触发人、项目组与结果，按时间倒序。当前无记录。';

/**
 * 「未传即未知」的数值转换：null / undefined / 空串 / 布尔 / 非有限数一律得 null，**不给 0**。
 *
 * 【为什么不能用 `Number(x) || 0`】0 与「未知」在屏 22 上是两件事：0 会被画成「¥0」，
 * 让「这次动作没有金额」看起来像「算出来是 0 元」。前端把 null 渲染成「—」，语义才对得上。
 * 它还会把 NaN、空串一并吞成 0，掩盖上游漏传。
 *
 * 【为什么空串要单独判】`Number('')` 是 0（不是 NaN），所以只判 isFinite 的话空串会变成 0；
 * 而 `Number('  ')` 同样是 0。字段「空着」和「值就是 0」必须分开，这正是本函数存在的理由。
 * 布尔同理（`Number(true) === 1`）：金额/面积传 true 只会是上游写错了，不该被当成 1。
 */
const numOrNull = (v) => {
  if (v == null) return null;
  if (typeof v === 'string' && v.trim() === '') return null;
  if (typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * 预算书六态中文名（设计文档 §3.4 + 重议裁决 §2.2；屏 32 的状态徽标用）
 *
 * 后两个是重议流程新增的**旁支终态**，与窗口状态枚举无关（窗口仍是 4 态）：
 *  · SUPERSEDED 曾生效过、被后继版本替换（旧合同）→ 只有「同窗口新版 owner 签通过」这一事实能产生
 *  · VOID       从未生效就被放弃（废纸）→ 只能由 void 端点产生，且仅 DRAFT/PENDING
 * 二者不可合并：三年后甲方要问「这份 ¥117,760 是被改签了还是从没签过」，合并就答不出来。
 */
const BUDGET_BOOK_STATUS_LABELS = {
  DRAFT: '草稿',
  PENDING: '审批中',
  CONFIRMED: '已确认',
  LOCKED: '已锁定',
  SUPERSEDED: '已被取代',
  VOID: '已作废',
};

/**
 * 审批流转的三步（ai 步在创建时自动填，故不在待签序列里）。
 * **这是审批顺序的唯一真源**：POST /approve 的顺序校验与 GET /books 的 nextStep 都取自它，
 * 前端不再自己复算。将来若插入「财务复核」步或加条件步骤，只改这一处即可，
 * 不会出现「前端显示设计复核、服务端要项管审核、点了才 409」的错位。
 */
const BUDGET_APPROVAL_STEPS = ['design', 'manager', 'owner'];

/**
 * 窗口 → 该窗口那张清单的**归属角色**（发包对手方）。
 *
 * 【这是「窗口归属」，不是第二份金额白名单】必须与 auth.js 的 canMoneyArchive 分清：
 *   · canMoneyArchive(role) 回答「这个角色看不看钱」（预算/结算/合同类档案的金额）。
 *   · 本表回答「这个窗口的金额是谁那张清单的钱」——
 *     mat_budget 的金额 = 材料清单 + 辅材清单（屏 34 `matTotal = matAmt + auxAmt`，付给 SUPPLIER）；
 *     labor_budget 的金额 = 劳务清单（屏 37，付给 CONTRACTOR）。
 *     eng_budget 不在表里：它是整屋总价（业主视角），不存在「某个供应商的那张清单」。
 *
 * 【为什么需要它（2026-12-16 M3 裁决修正）】不能拿 canMoneyArchive 一刀切整个预算窗口域：
 *   本项目既有裁决（auth.js:225-231 Q-16 / N-01、architecture A-11 / T-19）明确
 *   「报价清单与合同是定向流程单据，不受金额裁剪，否则 SUPPLIER/CONTRACTOR 收到的
 *   unitPrice 全为 null，S-05 发送报价清单 / S-06 回复议价直接断链」。
 *   同理，拆出三张清单后，材料商必须看得到**他自己那张清单**的金额（67,123），
 *   施工队必须看得到劳务清单（50,637）—— 否则本窗口对他们就只剩一个标题。
 *   所以非金额白名单角色按「窗口归属」放行：SUPPLIER × mat_budget、CONTRACTOR × labor_budget，
 *   其余组合（SUPPLIER 看 labor_budget、任何人看 eng_budget 的整屋总价、AI_DOC 看任意窗口）
 *   一律裁金额。白名单角色（canMoneyArchive）不受本表限制，看全部窗口。
 *
 * 取值与 WINDOWS[].seats 一致（window_acl.js:39-40 里 mat 有 SUPPLIER 席、labor 有 CONTRACTOR 席），
 * 但**不从 seats 反推** —— seats 里还有 OWNER / AI_BUDGET / AI_DOC，反推会把「在席」误当「金额归属」。
 */
const BUDGET_WINDOW_LIST_ROLE = { mat_budget: 'SUPPLIER', labor_budget: 'CONTRACTOR' };

/**
 * 该预算书的待签步骤：按 ai→design→manager→owner 找第一个未签的；四步齐 → null。
 * 只看 approval[*].at 是否为空，不看 status —— 状态是结果，签字是事实；
 * 万一出现「四步已齐但 status 未推进」的异常数据，也能算出真实的下一步。
 */
function budgetNextStepOf(book) {
  // 终态书没有待签步骤 —— 必须先判 status，再按签字时间找缺步。
  // 反例（真实发生过）：一本签了 design/manager 两步就被 void 的书，签字时间缺 owner，
  //   若只看签字时间就会永远返回 nextStep='owner'，屏 32 画出「待业主签署」按钮，
  //   点下去被 409 BOOK_VOID_BOOK 挡住 —— 界面上多出一个永远点不动的按钮。
  // LOCKED 靠「四步齐」也能得到 null，但那是巧合不是设计；SUPERSEDED 同理。
  // 三个终态显式列出，让「这版已经没有任何事要做」成为明确规则，而不是签字的副作用。
  if (!book) return null;
  const st = String(book.status || '');
  if (st === 'VOID' || st === 'SUPERSEDED' || st === 'LOCKED') return null;
  const ap = book.approval && typeof book.approval === 'object' ? book.approval : {};
  return BUDGET_APPROVAL_STEPS.find((k) => !(ap[k] && ap[k].at)) || null;
}

// X-02 / A-03：ensureV2Collections 幂等「只增不覆盖」合并；data 侧未落盘时仅补空集合防崩
const ensureV2Collections = typeof StoreV2.ensureV2Collections === 'function'
  ? StoreV2.ensureV2Collections
  : function localEnsureV2Collections(d) {
    for (const k of V2_COLLECTION_KEYS) if (!Object.prototype.hasOwnProperty.call(d, k)) d[k] = [];
    if (!d.countersV2 || typeof d.countersV2 !== 'object') d.countersV2 = {};
    return d;
  };

// T-03 主理人裁决：禁用 application/zip；MIME 白名单不含任何压缩/可执行类型
const UPLOAD_MIME_WHITELIST = [
  /^image\/png$/i, /^image\/jpeg$/i, /^image\/webp$/i, /^image\/gif$/i,
  /^application\/pdf$/i, /^application\/msword$/i,
  /^application\/vnd\.openxmlformats-officedocument\./i,
  /^application\/vnd\.ms-excel$/i, /^text\/plain$/i,
];
const extForMime = (mime) => {
  const m = String(mime || '').toLowerCase();
  if (m.includes('png')) return '.png';
  if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
  if (m.includes('webp')) return '.webp';
  if (m.includes('gif')) return '.gif';
  if (m.includes('pdf')) return '.pdf';
  if (m.includes('msword')) return '.doc';
  if (m.includes('openxmlformats')) return m.includes('spreadsheet') ? '.xlsx' : '.docx';
  if (m.includes('ms-excel')) return '.xls';
  if (m.includes('text/plain')) return '.txt';
  return '.bin';
};

const PORTAL_INTRO = [
  { key: 'platform', title: '平台介绍', body: '室内家装工程项目管理智能平台：30 个项目组、六角色准入、9 类工程档案、定向消息隔离、12 节点全流程可追溯、竣工三个月封存。' },
  { key: 'security', title: '安全边界', body: '服务端 authorizeV2 + shapeRecord 为唯一安全边界；前端隐藏仅体验层；越权读单条返回 404，不泄露资源存在性。' },
  { key: 'compat', title: '兼容与备份', body: '零外部依赖、本地单端口响应式；云端备份为可插拔适配层 + 本地真实落盘，本期未真实上云。' },
];
const FAQ = [
  { key: 'LOGIN', question: '如何登录 / 忘记审核', answer: '演示账号见登录页；注册申请需管理员审核通过后方可登录。' },
  { key: 'GROUP', question: '项目组编号格式', answer: '项目组编号形如 PG-001 ~ PG-090，配合公司 Code 可在验证入口做只读核验。' },
  { key: 'ARCHIVE', question: '哪些资料我能查看', answer: '9 类工程档案按角色授权，竣工验收单仅管理员可见；越权请求会被服务端拒绝。' },
  { key: 'UPLOAD', question: '照片与文件如何上传', answer: '客服浮窗支持照片与常见文档上传，单文件不超过 6MB，压缩包类型不允许。' },
  { key: 'SEAL', question: '竣工资料何时封存', answer: '项目竣工满三个月后由管理员二次确认触发封存，封存包不可通过普通业务端点读取。' },
];
function ruleReply(content) {
  const t = String(content || '').toLowerCase();
  const hit = FAQ.find((f) => t.includes(f.key.toLowerCase()) || t.includes(f.question.slice(0, 2))
    || (/登录|审核|密码/.test(t) && f.key === 'LOGIN')
    || (/项目组|编号|pg-/.test(t) && f.key === 'GROUP')
    || (/档案|资料|竣工/.test(t) && f.key === 'ARCHIVE')
    || (/照片|上传|文件/.test(t) && f.key === 'UPLOAD')
    || (/封存|三个月/.test(t) && f.key === 'SEAL'));
  return hit ? { reply: hit.answer, ruleKey: hit.key } : { reply: '已收到您的问题，已转人工客服，请稍候。', ruleKey: null };
}

/**
 * A-08 / 产品 §4.3 判定链七步 · 统一授权收口（所有 L1 端点强制调用，禁止散写）。
 * 返回 null 表示通过；否则返回 ctx.fail 结果。隔离维度恒为 projectId（组 code）上下文，
 * 严禁用 user.projectIds / groupIds 取并集。ADMIN 在定向私信上「无例外」（D-08）。
 */
export function authorizeV2(engine, ctx, spec = {}) {
  const p = ctx.p;
  if (!p) return ctx.fail(401, 'AUTH_REQUIRED', '请先登录');
  const projectId = spec.projectId ? String(spec.projectId) : '';
  const requireProject = spec.requireProject !== false;
  // ① 上下文校验：projectId 存在且为 90 组之一
  if (requireProject) {
    if (!projectId) return ctx.fail(400, 'SCOPE_REQUIRED', '缺少 projectId 项目组上下文');
    if (!engine.idx.groupsByProjectId.has(projectId)) return ctx.fail(400, 'SCOPE_REQUIRED', '项目组上下文无效');
  } else if (projectId && !engine.idx.groupsByProjectId.has(projectId)) {
    return ctx.fail(400, 'SCOPE_REQUIRED', '项目组上下文无效');
  }
  // 已封存项目：普通业务端点读/写一律拒绝（封存包不可通过普通端点读取）
  if (projectId && spec.allowSealed !== true && engine.idx.sealedByProject.has(projectId)) {
    return ctx.fail(410, 'SEALED', '项目已封存，原资料不可通过普通业务端点读取');
  }
  // ② 发起者归属：principal.userId ∈ designatedMembers(projectId)
  //    ADMIN 仅在「档案/流程写」场景经 adminExempt 豁免；定向私信/召唤不豁免（A8 / D-08）
  if (spec.needDesignatedMember && !engine.isDesignated(projectId, p.userId)) {
    if (!(p.role === 'ADMIN' && spec.adminExempt === true)) {
      return ctx.fail(403, 'NOT_GROUP_MEMBER', '非本项目组指定成员');
    }
  }
  // ③ 收件人归属：toUserId ∈ designatedMembers(同一 projectId) 且 ≠ 自己
  if (spec.toUserId) {
    const to = String(spec.toUserId);
    if (to === p.userId) return ctx.fail(400, 'SELF_MESSAGE_FORBIDDEN', '不能向自己发送');
    // 不区分「不存在」与「非成员」，统一 403，防账号枚举（架构 §6.5）
    if (!engine.isDesignated(projectId, to)) return ctx.fail(403, 'NOT_GROUP_MEMBER', '收件人非同组指定成员（或不存在）');
  }
  // ④ 同组约束：②③ 均基于同一 projectId 的指定成员集合，跨组天然拒绝
  // ⑤ 单向：端点仅接受唯一 toUserId（报价清单 toUserIds 由 flow.js 逐个校验）
  // ⑥ 结果集过滤：端点按 from===me || to===me 过滤，ADMIN 无例外
  // ⑦ 审计：由各写端点经 engine.audit() 写元数据（内容脱敏）
  // 9 类档案 54 格类型级 ACL（写 ⊆ 读）
  if (spec.type) {
    // D-09/D-10 两步判定：① 类型级（54 格「无」格）→ 403 PERMISSION_DENIED，单条端点不例外；
    // ② 实例级（记录不存在 / 非本组不可见）→ 404 NOT_FOUND，由各单条端点在 canArchive 通过后自行判定
    if (!engine.canArchive(p.role, spec.type)) {
      return ctx.fail(403, 'PERMISSION_DENIED', '无权访问该类档案');
    }
    if (spec.action === 'w' && !engine.canWriteArchive(p.role, spec.type)) {
      return ctx.fail(403, 'PERMISSION_DENIED', '无权写入该类档案（写 ⊆ 读 / 归口角色）');
    }
  }
  // ⑧ 窗口准入（M2 · WINDOW_MATRIX · feature flag 默认关）
  //    两层 AND：窗口层(canWindow) ∧ 档案层(canArchive/canWriteArchive)，见 Spec A §七。
  //    旧端点不传 spec.window → 本步不触发；新端点显式传 spec.window 且 flag 打开才生效。
  //    flag 默认关（rebuildV2 初始化 policyFlags.windowAcl=false），对现有 72 项测试零影响。
  if (spec.window && typeof WindowACL.canWindow === 'function') {
    if (engine.d.policyFlags && engine.d.policyFlags.windowAcl === true) {
      const col = String(spec.window);
      const op = spec.windowAction || spec.action || 'r';
      if (!WindowACL.canWindow(p.role, col, op)) {
        return ctx.fail(403, 'WINDOW_ACCESS_DENIED', `角色无权访问该窗口（${col} / ${op}）`);
      }
    }
  }
  return null; // 通过
}

// v1 主键自愈：旧 store.json 里的 counters 可能缺失或落后于既有记录（种子曾以 counters:{} 落盘），
// 运行期 newId 会从 0 发号并撞上演示数据（如新增项目拿到 prj-001，进而误改/误删演示记录）。
// 只升不降、幂等；仅统计 v1 集合内形如 prefix-数字 的 id，不触碰 v2 的 countersV2。
const V1_COUNTER_COLLECTIONS = [
  ['prj', 'projects'], ['cus', 'customers'], ['prg', 'progress'], ['bud', 'budgets'],
  ['mat', 'materials'], ['chg', 'changes'], ['war', 'warranty'], ['msg', 'messages'],
  ['aud', 'audit'], ['shr', 'shares'], ['usr', 'users'],
];
function liftLegacyCounters(d) {
  if (!d || typeof d !== 'object') return false;
  if (!d.counters || typeof d.counters !== 'object') { d.counters = {}; }
  let changed = false;
  for (const [prefix, key] of V1_COUNTER_COLLECTIONS) {
    let max = Number(d.counters[prefix]) || 0;
    for (const row of (Array.isArray(d[key]) ? d[key] : [])) {
      const m = /^[A-Za-z]+-(\d+)$/.exec(String((row && row.id) || ''));
      if (!m) continue;
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > max) max = n;
    }
    if (max > (Number(d.counters[prefix]) || 0)) { d.counters[prefix] = max; changed = true; }
  }
  return changed;
}

// v2 主键自愈（数据层评审 P1-3 / 2026-12-04）
//
// 为什么必须有这个函数
// --------------------
// countersV2 是「部分写入」事故的放大器。真实故障链：
//   ① 云端写入时 records 成功、app_meta 失败（如 DATABASE_21000）→ countersV2 停在旧值
//   ② 进程重启后 newV2Id('arc') 从旧值继续发号 → 重新发出已存在的 arc-N
//   ③ upsert onConflict(collection,id) 静默覆盖 → 先前写入的行被无声销毁
// v1 有 liftLegacyCounters 兜底，v2 此前完全没有（注释明写「不触碰 countersV2」），
// 且对 CloudStore / countersV2 的测试覆盖为零。此函数补齐这个缺口。
//
// 与 liftLegacyCounters 的区别：v2 的 id 格式不统一，必须分别处理——
//   groups          grp-001           → 取 001
//   groupMembers    grpmem-001        → 取 001
//   designatedMembers desig-001       → 取 001
//   groupAccounts   gacct-own-001     → 取 001（中间是角色段，不是序号！）
//   archives        arc-001-001       → 种子形态，组号×9+序号 折算后才等价于运行期序号
//   flowStates      flow-001          → 取 001（注意运行期用 flw- 前缀，见下方 PREFIX 映射）
// 若直接用 /^[a-z]+-(\d+)$/ 会在 groupAccounts 和 archives 上算出 1，比不自愈更危险。
const V2_COUNTER_COLLECTIONS = [
  ['grp', 'groups', 'grp'],
  ['grpmem', 'groupMembers', 'grpmem'],
  ['desig', 'designatedMembers', 'desig'],
  ['gacct', 'groupAccounts', 'gacct'],
  ['arc', 'archives', 'arc'],
  ['flow', 'flowStates', 'flow'],
  ['dm', 'directMessages', 'dm'],
  ['ntf', 'notifications', 'ntf'],
  ['call', 'calls', 'call'],
  ['chat', 'serviceChats', 'chat'],
  ['att', 'attachments', 'att'],
  ['flowstep', 'flowSteps', 'flowstep'],
  ['quote', 'quotes', 'quote'],
  ['contract', 'contracts', 'contract'],
  ['plan', 'plans', 'plan'],
  ['day', 'dailyArchives', 'day'],
  ['seal', 'sealedPackages', 'seal'],
  ['ptk', 'portalTickets', 'ptk'],
  ['job', 'backupJobs', 'job'],
  // agentCalls 用 acall-NNN；不注册的话 countersV2.acall 只在内存里，重启会从 001 重发撞主键。
  ['acall', 'agentCalls', 'acall'],
  // Q4 落点 B：aicost-NNN（与 acall 同因——不注册则重启从 001 重发撞主键）
  ['aicost', 'aiCostRecords', 'aicost'],
];

/** 从一行 v2 记录的 id 中解析出该集合的「已用最大序号」；无法解析返回 0 */
function v2SeqOf(collection, id) {
  const s = String(id || '');
  if (!s) return 0;
  switch (collection) {
    case 'archives': {
      // 种子 arc-001-001（组号-类别序号）与运行期 arc-271（纯序号）并存。
      // 种子按 9 类/组生成，等价序号 = (组号-1)*9 + 类别序号。取两者较大值。
      const m = /^arc-(\d+)(?:-(\d+))?$/.exec(s);
      if (!m) return 0;
      const a = Number(m[1]) || 0;
      if (m[2] === undefined) return a;
      const b = Number(m[2]) || 0;
      return Math.max(a, (a - 1) * 9 + b);
    }
    case 'groupAccounts': {
      // gacct-own-001 / gacct-des-012 / 运行期 gacct-012
      const m = /^gacct-(?:[a-z]+-)?(\d+)$/.exec(s);
      return m ? Number(m[1]) || 0 : 0;
    }
    default: {
      const m = /^[a-z]+-(\d+)$/.exec(s);
      return m ? Number(m[1]) || 0 : 0;
    }
  }
}

/**
 * v2 主键自愈：把 countersV2 抬到各集合实际最大序号，只升不降、幂等。
 * @returns {boolean} 是否有改动（用于决定是否落盘）
 */
function liftV2Counters(d) {
  if (!d || typeof d !== 'object') return false;
  if (!d.countersV2 || typeof d.countersV2 !== 'object') d.countersV2 = {};
  let changed = false;
  for (const [prefix, key] of V2_COUNTER_COLLECTIONS) {
    const prev = Number(d.countersV2[prefix]) || 0;
    let max = prev;
    // groupAccounts 特殊：id 形如 gacct-own-001 / gacct-des-012，各角色独立从 001 编号。
    // 取「最大序号」只会得到 30（业主数），而真实池规模是 67（所有角色之和）。
    // 因此这里用【行数】而不是最大序号——池账号只增不删，行数就是下一个可发号。
    if (key === 'groupAccounts') {
      max = Array.isArray(d.groupAccounts) ? d.groupAccounts.length : prev;
    } else {
      for (const row of (Array.isArray(d[key]) ? d[key] : [])) {
        const n = v2SeqOf(key, row && row.id);
        if (n > max) max = n;
      }
    }
    if (max > prev) { d.countersV2[prefix] = max; changed = true; }
  }
  // flowStates 运行期用 flw- 前缀，种子里却只记 flow。两者都抬高，避免任一路径撞号。
  const flowMax = Number(d.countersV2.flow) || 0;
  if (flowMax > (Number(d.countersV2.flw) || 0)) { d.countersV2.flw = flowMax; changed = true; }
  return changed;
}

// ---------------------------------------------------------------------------
// 屏 41 / 43 / 44：施工进度三色灯 —— 全平台**唯一**的灯色判定实现
//
// 【为什么集中在这里，而不是两个端点各写一遍】
// 屏 43 的周施工计划卡（GET /api/v2/group/{code}/week-cards）与屏 44 的按工种灯
// （GET /api/v2/progress/traffic-light）是同一套规则的两种粒度：单节点 vs 工种聚合。
// 若各写一份，「同一条 progress 在两张屏上颜色不同」这类 bug 会静默存在很久——
// 本项目已在「同一口径两处实现」上吃过三次亏（见 budget_window.js 顶部注释）。
// 因此判定函数只此一份，两个端点都必须调它（trafficLightOf / worstLightOf）。
// ---------------------------------------------------------------------------

/** 'YYYY-MM-DD'（按 UTC 取，不随容器时区漂移）；非法/缺失返回 '' */
function dateOnly(value) {
  const s = String(value || '');
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}

/**
 * 严格校验一个「用户本地今天」的 'YYYY-MM-DD'：格式对、且确实是个存在的日期。
 *
 * 【为什么必须严格】这个值会直接当「今天」参与红绿灯/剩余天数计算，
 * 一旦放过 '2026-13-45' 或 '2026-02-31' 这类字符串，后续 daysBetween 会静默给出
 * 莫名其妙的偏移，错得没有痕迹。所以宁可退回服务端日期，也不接受可疑输入。
 */
function strictDateOnly(value) {
  if (typeof value !== 'string') return '';
  const s = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const t = Date.parse(`${s}T00:00:00Z`);
  if (!Number.isFinite(t)) return '';
  // 回读必须与输入完全一致，挡掉 2026-02-31（会被 Date.parse 解析成 3 月 3 日）
  return new Date(t).toISOString().slice(0, 10) === s ? s : '';
}

/**
 * 请求口径的「今天」。
 *
 * 【为什么不直接用服务端时间】后端存 UTC，`dateOnly(this.now())` 取的是 **UTC 今天**：
 *   · 服务器在东八区 → 00:00–08:00 之间会给出「昨天」，周排产/红绿灯/维保剩余天数全偏一天；
 *   · 服务器在 UTC   → 东八区用户在 00:00–08:00 看到的是「昨天」，同样不是他以为的今天。
 * 两种部署都偏，方向不同而已。真正正确的「今天」只有浏览器知道。
 *
 * 所以由前端把 `todayLocalDate()` 通过 `?today=` 带上来；缺失或非法时退回服务端日期
 * （宁可差一天，也不要因为一个可疑参数把计算搞坏——见 strictDateOnly 的注释）。
 *
 * 【入参必须带 nowIso，不能在此处直接 new Date()】引擎的时钟是可注入的
 * （new OpsEngine({ now: () => NOW })），测试靠它把「今天」钉死。若这里绕过 this.now()
 * 直接读系统时间，测试时钟就失效了——断言会在「计划结束日前后几天」随机变红，
 * 那种测试会养成「重跑一次就好」的坏习惯。所以退回分支一律用调用方给的时间。
 *
 * 【注意】本函数只回答「今天是哪天」。所有日期运算（addDays / addYears / mondayOf /
 * daysBetween）仍按 UTC 纯日期算，**一行不改**——它们算的是「两个日期差几天」，
 * 与「今天是哪天」是两件事，混在一起改会让每个日期整体前移一天。
 */
function requestToday(query, nowIso) {
  const fromClient = strictDateOnly(query && query.today);
  if (fromClient) return fromClient;
  return dateOnly(nowIso) || dateOnly(new Date().toISOString());
}

/** 日期字符串 ± 天数（纯 UTC 计算，输出 'YYYY-MM-DD'） */
function addDays(dateStr, days) {
  const t = Date.parse(`${dateStr}T00:00:00Z`);
  if (!Number.isFinite(t)) return dateStr;
  return new Date(t + days * 86400000).toISOString().slice(0, 10);
}

/**
 * 日期字符串 + N 年（纯 UTC，输出 'YYYY-MM-DD'；2 月 29 日在平年回退到 2 月 28 日）。
 * 【为什么不用 addDays(d, 365*N)】闰年会让「+5 年」漂成 2031-12-05 / 2031-12-06 两种结果，
 * 同一份合同签在 2 月 29 日与 3 月 1 日会算出不同质保到期日——质保到期日是打官司要用的日期。
 */
function addYears(dateStr, years) {
  const t = Date.parse(`${dateStr}T00:00:00Z`);
  if (!Number.isFinite(t)) return dateStr;
  const src = new Date(t);
  const day = src.getUTCDate();
  const d = new Date(Date.UTC(src.getUTCFullYear() + Math.trunc(Number(years) || 0), src.getUTCMonth(), 1));
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d.toISOString().slice(0, 10);
}

/** 该日期所在周的周一（ISO 周口径：周一为一周之首，家装工地的排产口径） */
function mondayOf(dateStr) {
  const t = Date.parse(`${dateStr}T00:00:00Z`);
  if (!Number.isFinite(t)) return dateStr;
  const dow = new Date(t).getUTCDay();          // 0=周日 … 6=周六
  return addDays(dateStr, -((dow + 6) % 7));
}

/** to − from 的天数（同为 'YYYY-MM-DD'；任一非法返回 null） */
function daysBetween(from, to) {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

/**
 * 工种推断：从 progress.node 的中文节点名反推工种（屏 43 卡片 / 屏 44 聚合的键）。
 *
 * 【这是字段缺失下的权宜，不是业务真源】progress 集合没有 trade 字段，
 * 只能按节点名关键词匹配。映射规则取自屏 44 骨架文案列出的三行「水电 / 瓦木 / 油漆」，
 * 其余节点一律归「其他」。**待业务确认**：正解是 progress 增加受控 trade 枚举，
 * 那时只改本函数（端点与会话契约都不用动）。
 */
function tradeOfNode(node) {
  const s = String(node || '');
  if (s.includes('水电')) return '水电';
  if (s.includes('泥木') || s.includes('瓷砖')) return '瓦木';
  if (s.includes('油漆')) return '油漆';
  return '其他';
}

/** 工种展示顺序（屏 44 表格自上而下；未知工种排在最后，不因 Map 插入序而在屏上乱跳） */
const TRADE_ORDER = ['水电', '瓦木', '油漆', '其他'];

/** 灯的「差→好」序（worstLightOf 用；数值越大越差） */
const TRAFFIC_LIGHT_RANK = { RED: 3, AMBER: 2, GREEN: 1, GREY: 0 };

/**
 * 临期预警默认窗口（天）。计划结束日距今 ≤ 该天数且进度 < 80% → AMBER。
 *
 * 可由 policyFlags.amberWindowDays 覆盖；未配置时用本默认值，保持原有行为。
 * 之所以保留这个常量而不是「policyFlags 里缺了就填 7」：本文件 rebuildV2()
 * 会把 policyFlags 持久化落盘，「未配置」与「显式配成 7」就会变得无法区分；
 * 默认值留在代码里，配置层只负责覆盖，回退逻辑仅 amberWindowDaysOf() 一份。
 */
export const AMBER_WINDOW_DAYS_DEFAULT = 7;

/**
 * 读当前生效的临期窗口天数（policyFlags 优先，回退默认值）。
 *
 * 【为什么要有这个读侧函数，而不是让 trafficLightOf 自己读配置】
 * trafficLightOf 是纯函数：无 this、无模块级状态，测试才能并行互不污染。
 * 让调用方用本函数取值、再以 opts 传入，就把两件事拆开了：
 *   · 判定层只管拿一个数字，不做 IO、不看实例；
 *   · 配置层只此一处 —— 端点与工作流都从这里取，不会各写一份回退逻辑。
 *
 * @param {object} engine OpsEngine 实例（允许为空/缺 d，此时按默认值）
 * @returns {number} 生效的临期窗口天数（>= 0）
 */
export function amberWindowDaysOf(engine) {
  const v = engine && engine.d && engine.d.policyFlags && engine.d.policyFlags.amberWindowDays;
  return Number.isFinite(v) && v >= 0 ? v : AMBER_WINDOW_DAYS_DEFAULT;
}

/**
 * 单条进度 → { status, light }。
 *
 * 【假设·待业务确认】**三条阈值与判定顺序都是工程侧补的假设**，来源只有屏 43/44 骨架
 * 文案里的「无 percent→颜色规则」「无 80 / 100 阈值判定」与屏 44 的「80 / 100 阈值」：
 *   ① percent >= 100                        → DONE     / GREY  已完成不参与红黄绿
 *   ② today > planEnd 且 percent < 100      → BEHIND   / RED   逾期未完工
 *   ③ planEnd − today <= N 天 且 percent<80 → ON_TRACK / AMBER 临期预警
 *      N = opts.amberWindowDays，默认 AMBER_WINDOW_DAYS_DEFAULT（7），
 *      可由 policyFlags.amberWindowDays 覆盖。**只影响灯色展示，不阻断任何写操作。**
 *   ④ 其余                                  → ON_TRACK / GREEN
 * 顺序有意义：①必须先判（已完工的节点不该因为「计划结束日已过」被判红灯）；
 * ②必须先于③（逾期优先于临期）。改口径只改本函数 + TRAFFIC_LIGHT_RANK。
 *
 * 【两点如实说明】
 *   · status 枚举里还有 AHEAD / NOT_STARTED，但上述四条分支**不会产出**它们
 *     （percent=0 的未来节点落在 ④ 绿灯）。保留枚举是为了将来接入「实际 vs 计划」
 *     进度差时不必改前端契约，此处不自行发明第五、第六条规则。
 *   · planEnd 缺失/非法时无法判逾期与临期，按 ④ 处理（不拿「没有计划日期」当逾期）。
 *
 * @param {{percent:number, planEnd:string}} item progress 行
 * @param {string} today 'YYYY-MM-DD'
 * @param {{amberWindowDays?:number}} [opts] 临期窗口天数；缺省/非法时回退默认值。
 *   由调用方用 amberWindowDaysOf(engine) 取值传入 —— 纯函数不自行读实例配置。
 * @returns {{status:string, light:string}}
 */
// 【导出原因】ai_doc_workflow.js 生成周计划/材料到场图表时也要判灯色。
// 项目原则是「三色灯全平台唯一实现，禁止各端点自写一份」——
// 导出本函数供工作流模块调用，而不是在那边复制一套规则。
export function trafficLightOf(item, today, opts = {}) {
  const percent = Number(item && item.percent) || 0;
  if (percent >= 100) return { status: 'DONE', light: 'GREY' };
  const end = dateOnly(item && item.planEnd);
  if (end && today > end) return { status: 'BEHIND', light: 'RED' };
  if (end) {
    const left = daysBetween(today, end);
    // 临期窗口天数：默认 7，可由 policyFlags.amberWindowDays 覆盖。
    // 用 opts 传入而非模块级变量 —— 纯函数不持有全局状态，测试才不会互相污染。
    const o = opts && typeof opts === 'object' ? opts : {};
    const amberDays = Number.isFinite(o.amberWindowDays) && o.amberWindowDays >= 0
      ? o.amberWindowDays
      : AMBER_WINDOW_DAYS_DEFAULT;
    if (left !== null && left >= 0 && left <= amberDays && percent < 80) {
      return { status: 'ON_TRACK', light: 'AMBER' };
    }
  }
  return { status: 'ON_TRACK', light: 'GREEN' };
}

/** 灯色 → 中文标签（推送正文用；前端另有自己的色值映射，此处只要文字） */
function lightLabel(light) {
  return ({ RED: '滞后', AMBER: '临期', GREEN: '正常', GREY: '已完成' })[light] || String(light || '—');
}

/** 取最差的一盏灯（RED > AMBER > GREEN > GREY）；空数组返回 GREY（无节点=不告警） */
function worstLightOf(lights) {
  let worst = 'GREY';
  for (const l of (Array.isArray(lights) ? lights : [])) {
    if ((TRAFFIC_LIGHT_RANK[l] || 0) > (TRAFFIC_LIGHT_RANK[worst] || 0)) worst = l;
  }
  return worst;
}

// ---------------------------------------------------------------------------
// 屏 18 / 20 / 25 / 26 / 42 / 45：v1 三子域 + 维保（warranty）的状态口径
//
// 【全平台唯一实现，禁止各端点自写一份】本项目已因「同一口径两处实现」吃过三次亏
// （见 budget_window.js 顶部注释）。三个域的中文↔英文映射只此一张表：
//   · progress.status 落盘已是英文（TODO/DOING/DONE），表里给的是展示标签；
//   · materials.status / changes.status 存量落盘是中文（已配送 / 已批准 …）。
//     **不迁移存量数据**（迁移会污染演示数据与既有断言），改为「读侧归一」：
//     v1StatusToEnum() 把中文历史值翻成英文枚举，enumToV1Status() 反查中文标签，
//     响应同时下发 status（英文）与 statusLabel（中文）。
//   · 写侧只接受英文枚举；中文标签一律不认 —— 写侧透传中文，状态机就形同虚设。
//   · materials 的键顺序即状态机顺序（PENDING→ORDERED→DELIVERED→ACCEPTED），
//     别处不得再排一遍「下一格是谁」。
// ---------------------------------------------------------------------------
const V1_STATUS_LABELS = {
  progress: { TODO: '待开始', DOING: '进行中', DONE: '已完成' },
  materials: { PENDING: '待下单', ORDERED: '已下单', DELIVERED: '已配送', ACCEPTED: '已验收' },
  changes: { PENDING: '待审批', APPROVED: '已批准', REJECTED: '已驳回' },
  // 屏 20 维保：存量 warranty.status 落盘恒为「维保中」（seed 两条），
  // 「即将到期 / 已过期」不是落盘值，而是**按 until 距今天数实时重算**的展示态
  // （见 WARRANTY_EXPIRING_DAYS 与 warrantyStatusOf）。放进同一张表只为让
  // 「英文枚举 ↔ 中文标签」全平台仍只有一处真源，不另起一张 warranty 映射。
  warranty: { ACTIVE: '维保中', EXPIRING: '即将到期', EXPIRED: '已过期' },
};

/** 材料状态机顺序（严格一格一格前进）：直接取自上面的标签表，不另立一份顺序数组。 */
const MATERIAL_FLOW = Object.keys(V1_STATUS_LABELS.materials);

/**
 * 「即将到期」阈值（天）——**定义只此一处**，端点、summary 与测试共用。
 *
 * 取值 90 天的依据：质保到期前留一个季度做终检与整改（家装惯例是提前 1~3 个月约复检，
 * 90 天让业主/监理有时间排期，又不至于把「刚起算 5 年」的项目也亮成黄灯）。
 * 边界口径（含端点在测试里已钉住）：daysLeft ∈ [0, 90] → EXPIRING；> 90 → ACTIVE；< 0 → EXPIRED。
 * 若日后产品要改成 30/60 天，只改这个常量，表与 summary 自动跟随。
 */
const WARRANTY_EXPIRING_DAYS = 90;

/**
 * 竣工验收后自动起算质保的「主要分项」清单（屏 20 主操作的产出）。
 *
 * 年限口径：**统一 5 年**，这是平台既有口径而非拍脑袋——
 * data 里 seed 的唯一两份质保（war-001 水电隐蔽工程 / war-002 防水工程）就是
 * `createdAt = 2026-11-03`、`until = 2031-11-03`，即「起算日 + 5 年」。
 * 法规只给下限（《住宅室内装饰装修管理办法》建设部令第 110 号第三十二条：
 * 家装工程最低保修期 2 年，有防水要求的厨房/卫生间/外墙面防渗漏最低 5 年），
 * 合同可另行约定；**本端点不读合同**，故统一按平台默认 5 年，并在档案 note 里
 * 明写「按平台默认 5 年，另有合同约定的以合同为准」——不假装读过合同。
 * 新增/删除分项只改这张表，测试与响应自动跟随。
 */
const WARRANTY_YEARS = 5;
const WARRANTY_START_ITEMS = ['水电隐蔽工程', '防水工程', '泥瓦工程', '木作工程', '油漆涂料工程'];

/** 维保联系电话：与存量 warranty.contact 一致（平台维保热线，非个人手机号） */
const WARRANTY_CONTACT = '400-800-0123';

/**
 * 竣工验收签署资格（屏 20）：业主验收 + 监理核验 + 平台管理员兜底。
 * 设计 / 供应商 / 施工无资格——他们是被验收方，不能自己签自己。
 * 注意：这张白名单判的是「谁能签验收」，**不是** ARCHIVE_WRITE_ROLES.acceptance
 * （那张表判「谁能手工往档案柜放一张竣工验收单」，仍只有 ADMIN）。
 */

/**
 * 竣工验收「签署意见」枚举（屏 20 签署卡）：只有「通过」类两个取值。
 *
 * 【为什么没有 REJECTED（验收不通过）】
 * 本端点的成功路径是有副作用的闭环：签一份验收档案 + 组 ACTIVE→COMPLETED + 质保起算。
 * 而 PROJECT_TRANSITIONS（shared/auth.js）**没有「验收不通过」这个可落的状态**，
 * 项目组一旦离开 ACTIVE 就只有 COMPLETED 一条边可走。若把 REJECTED 收进白名单：
 *   · 要么签出「意见=不通过」却把组推到「已竣工」并起算质保 —— 语义自相矛盾且不可撤销；
 *   · 要么为它新开一条状态机边/新状态 —— 那超出本端点范围（组状态机不动）。
 * 所以本端点只收通过类，REJECTED 由 400 INVALID_OPINION 明确拒绝（并说明原因），
 * 不做一个「记了却什么都不影响」的假字段。验收不通过 → 不签，组留在 ACTIVE 再整改。
 *
 * ACCEPTED_WITH_NOTE（整改后通过）**仍走同一条成功路径**（组仍 COMPLETED），
 * 差异只落在档案 + 审计 + 返回体上的意见字段，不引入第二个分支。
 */
const ACCEPTANCE_OPINIONS = ['ACCEPTED', 'ACCEPTED_WITH_NOTE'];

/** 签署意见中文标签：只用于错误提示文案，枚举真源是上面的 ACCEPTANCE_OPINIONS */
const ACCEPTANCE_OPINION_LABELS = { ACCEPTED: '通过', ACCEPTED_WITH_NOTE: '整改后通过' };

/** 验收意见（note）长度上限：与前端 textarea maxlength=200 同口径，后端兜住（不静默截断） */
const ACCEPTANCE_NOTE_MAX = 200;

/** 中文历史值 / 英文枚举 → 英文枚举。反向索引由 V1_STATUS_LABELS 派生，不手写第二份映射。 */
const V1_STATUS_ENUM = (() => {
  const out = {};
  for (const domain of Object.keys(V1_STATUS_LABELS)) {
    const map = new Map();
    for (const [enumValue, label] of Object.entries(V1_STATUS_LABELS[domain])) {
      map.set(enumValue, enumValue);
      map.set(label, enumValue);
    }
    out[domain] = map;
  }
  return out;
})();

/**
 * 存量状态值（中文或英文）→ 英文枚举。
 * 无法识别 → null（**不猜**：绝不把未知值伪造成某个合法枚举，由调用方决定回显还是 409）。
 * @param {'progress'|'materials'|'changes'|'warranty'} domain
 * @param {string} raw 存量值或英文枚举
 * @returns {string|null}
 */
export function v1StatusToEnum(domain, raw) {
  const map = V1_STATUS_ENUM[domain];
  if (!map) throw new Error(`V1_STATUS_DOMAIN_UNKNOWN: ${domain}`);
  const key = String(raw == null ? '' : raw).trim();
  return key && map.has(key) ? map.get(key) : null;
}

/**
 * 英文枚举 → 存量中文标签（响应里的 statusLabel）；未知枚举返回 null。
 * @param {'progress'|'materials'|'changes'|'warranty'} domain
 * @param {string} enumValue
 * @returns {string|null}
 */
export function enumToV1Status(domain, enumValue) {
  const table = V1_STATUS_LABELS[domain];
  if (!table) throw new Error(`V1_STATUS_DOMAIN_UNKNOWN: ${domain}`);
  return table[String(enumValue == null ? '' : enumValue).trim()] || null;
}

/** 入参是否为「存量中文标签」（用于识别 v1 写路径；英文枚举不算；未知值也不算） */
function isV1StatusLabelInput(domain, raw) {
  const en = v1StatusToEnum(domain, raw);
  return en !== null && String(raw == null ? '' : raw).trim() !== en;
}

/** { status, statusLabel } 成对产出；无法识别时原样回显，不伪造合法枚举 */
function v1StatusPair(domain, raw) {
  const en = v1StatusToEnum(domain, raw);
  if (en) return { status: en, statusLabel: enumToV1Status(domain, en) || en };
  const asIs = String(raw == null ? '' : raw);
  return { status: asIs, statusLabel: asIs };
}

export class OpsEngine {  /**
   * @param {object} [opts]
   * @param {string} [opts.dataDir]          文件持久化目录（未注入 store 时生效）
   * @param {Function} [opts.now]            时间源
   * @param {object} [opts.store]            已加载的存储实现（CloudStore / JsonStore 等）。
   *                                         注入时不再新建 JsonStore；要求 store.data 为已装载文档，
   *                                         引擎继续持有同一引用（flush 依赖 d === store.data）。
   */
  constructor({ dataDir = DEFAULT_DATA_DIR, now = () => new Date().toISOString(), store = null } = {}) {
    this.store = store || new JsonStore(dataDir, createSeed);
    // 注入 store 时数据已由调用方 await load() 装载；未装载则就地加载一次（JsonStore 为同步）
    this.d = this.store.data || this.store.load();
    this.now = now;
    this.idempotency = new Map();
    // 算量执行器（runner）注入槽（T4 立项 TC-T4-20261222-01 · P2 已采纳：runner 由外部注入）。
    // 默认 null → 端点 execute:true 时如实 NO_RUNNER（安全基线 / 可回滚，验收 A8）。
    // 注入只能由宿主进程显式调用 setTakeoffRunner(fn) 完成 —— HTTP 请求体传不了函数，
    // 所以线上默认恒定 NO_RUNNER；本文件不硬编码任何命令、不读环境、不 spawn、不联网。
    this.takeoffRunner = null;
    // runner 是否被宿主**显式声明为异步执行器**（setTakeoffRunner(fn, { async:true })）。
    // 默认 false → 端点仍走适配层的同步契约（runner 返回 Promise 时如实 RUNNER_ASYNC_UNSUPPORTED，
    // 与改前 100% 一致）；只有显式为 true 才走「受控异步通道」（端点交回 Promise，由
    // engine.request / server 入口 await 后再响应）。这是一个「默认关」的能力开关。
    this.takeoffRunnerAsync = false;
    // 条目生成器（generator）注入槽（T5 立项 TC-T5-20261222-01 · §二 1/2：LLM 生成默认关）。
    // 默认 null → 请求显式 llm:true 时如实 NO_GENERATOR（fail-closed：不落库，可回滚，验收 A8）。
    // 注入只能由宿主进程显式调用 setAiItemGenerator(fn) 完成 —— HTTP 请求体传不了函数，
    // 所以线上默认恒 NO_GENERATOR；本文件不硬编码任何模型/URL/凭据、不读 env、不联网。
    this.aiItemGenerator = null;
    // 生成器是否被宿主显式声明为异步（setAiItemGenerator(fn, { async:true })）；默认 false
    // → 端点仍走同步契约（返回 Promise 一律 GENERATOR_ASYNC_UNSUPPORTED）。口径同 takeoffRunnerAsync。
    this.aiItemGeneratorAsync = false;
    // 审计清理的触发状态（不落盘 —— 重启后从 0 计数、「上次清理时间」置空，
    // 首次 audit() 会立刻清一次，属于可接受的保守行为）。
    //   0                 —— 距上次清理已累积的 audit() 次数
    //   null              —— 上次清理时间（null 表示本进程尚未清理过）
    //   false             —— 重入保护标记
    this._auditPruneCalls = 0;
    this._auditPruneAt = null;
    this._auditPruning = false;
    // X-02 / A-03：构造后幂等合并 v2 集合（只增不覆盖）并重建运行时索引
    const before = Object.keys(this.d).length;
    this.rebuildV2();
    if (Object.keys(this.d).length !== before) this.flush();
  }

  flush() { this.store.flush(); }

  /**
   * 注入算量执行器（runner）—— runner 的**唯一注入点**（T4 立项 TC-T4-20261222-01 · P2）。
   *
   * 【为什么是实例方法而不是端点参数】HTTP 请求体只能传 JSON，传不了函数；真正要跑执行器的
   * 是宿主进程（WorkBuddy / OpenOPC），它在本进程里 new OpsEngine 后显式注入即可。
   * 端点因此永远拿不到「请求体里塞进来的执行器」—— 默认恒 NO_RUNNER（可回滚，A8）。
   *
   * 【凭据】token / 密钥由注入方在 runner 闭包里自带，引擎与 adapter 都不读环境变量（A5）。
   *
   * 【异步执行器（受控异步通道 · 默认关）】真实算量执行器基本是 async 的（返回 Promise）。
   *   宿主在注入时**显式声明** `setTakeoffRunner(fn, { async:true })` → `POST /api/v2/ai/skills/route`
   *   的 execute:true 分支改走 adapter 的异步入口（`executeTakeoffAsync`），端点交回 Promise，
   *   由 `engine.request` / server 入口 await 后再响应（一次请求一次响应，契约不变）。
   *   不声明（默认）→ 仍走同步契约：runner 返回 Promise 一律如实 `RUNNER_ASYNC_UNSUPPORTED`，
   *   行为与改前 100% 一致（既有测试与 311 处同步 `engine.request` 调用零回归）。
   *
   * @param {Function|null|undefined} runner `(request) => ({ ok, output })`（异步执行器返回 Promise）；传 null/undefined 清空
   * @param {{async?:boolean}} [opts] `async:true` = 宿主声明「这是异步执行器，端点需 await」
   * @returns {{ok:boolean, reason:string, async?:boolean}}
   *   非函数不入槽（ok:false / INVALID_RUNNER），**不抛错**；只有显式传 `async:true` 时返回值多带 `async:true`
   */
  setTakeoffRunner(runner, opts) {
    if (runner === null || runner === undefined) {
      this.takeoffRunner = null;
      this.takeoffRunnerAsync = false; // 清空注入 = 同时收回异步声明（可回滚）
      return { ok: true, reason: 'CLEARED' };
    }
    if (typeof runner !== 'function') {
      return { ok: false, reason: 'INVALID_RUNNER' };
    }
    this.takeoffRunner = runner;
    // 异步声明随本次注入一起替换：不传 opts 就是「同步契约」（哪怕上一次声明过 async）。
    if (opts && opts.async === true) {
      this.takeoffRunnerAsync = true;
      return { ok: true, reason: 'OK', async: true };
    }
    this.takeoffRunnerAsync = false;
    return { ok: true, reason: 'OK' };
  }

  /** 读当前注入的 runner（未注入 → null；只读，不触发执行） */
  getTakeoffRunner() {
    return typeof this.takeoffRunner === 'function' ? this.takeoffRunner : null;
  }

  /** 注入的 runner 是否被宿主显式声明为异步执行器（只读；默认 false） */
  isTakeoffRunnerAsync() {
    return this.takeoffRunnerAsync === true;
  }

  /**
   * 注入条目生成器（generator）—— 生成器的**唯一注入点**（T5 立项 TC-T5-20261222-01 §二 2）。
   *
   * 【为什么是实例方法而不是端点参数】HTTP 请求体只能传 JSON，传不了函数；真正要调 LLM 的
   * 是宿主进程（由它决定 P2 的提供方/模型），它在本进程里 new OpsEngine 后显式注入即可。
   * 端点因此永远拿不到「请求体里塞进来的生成器」—— 默认恒 NO_GENERATOR（可回滚，A8）。
   *
   * 【契约】`generator(maskedContext) => candidates[]`（同步；返回 Promise 一律按
   * GENERATOR_ASYNC_UNSUPPORTED 如实拒绝）。入参已过前置脱敏（maskSensitive）。
   * 【凭据】密钥/令牌由注入方在生成器闭包里自带，引擎与 adapter 都不读环境变量。
   *
   * 【异步生成器（受控异步通道 · 默认关）】真实 LLM 调用基本是 async 的（返回 Promise）。
   *   宿主在注入时**显式声明** `setAiItemGenerator(fn, { async:true })` → `POST
   *   /api/v2/budget/books/{id}/items/generate` 的 llm:true 分支改走 adapter 的异步入口
   *   （`generateAiItemCandidatesAsync`），端点交回 Promise，由 `engine.request` / server 入口
   *   await 后再响应（脱敏 + 校验兜底 + 审计口径一字不变）。不声明（默认）→ 仍走同步契约：
   *   返回 Promise 一律如实 GENERATOR_ASYNC_UNSUPPORTED，行为与改前 100% 一致。
   *
   * @param {Function|null|undefined} generator 传 null/undefined 清空
   * @param {{async?:boolean}} [opts] `async:true` = 宿主声明「这是异步生成器，端点需 await」
   * @returns {{ok:boolean, reason:string, async?:boolean}}
   *   非函数不入槽（ok:false / INVALID_GENERATOR），**不抛错**；只有显式传 `async:true` 时返回值多带 `async:true`
   */
  setAiItemGenerator(generator, opts) {
    if (generator === null || generator === undefined) {
      this.aiItemGenerator = null;
      this.aiItemGeneratorAsync = false; // 清空注入 = 同时收回异步声明（可回滚）
      return { ok: true, reason: 'CLEARED' };
    }
    if (typeof generator !== 'function') {
      return { ok: false, reason: 'INVALID_GENERATOR' };
    }
    this.aiItemGenerator = generator;
    // 异步声明随本次注入一起替换：不传 opts 就是「同步契约」（哪怕上一次声明过 async）。
    if (opts && opts.async === true) {
      this.aiItemGeneratorAsync = true;
      return { ok: true, reason: 'OK', async: true };
    }
    this.aiItemGeneratorAsync = false;
    return { ok: true, reason: 'OK' };
  }

  /** 读当前注入的条目生成器（未注入 → null；只读，不触发调用） */
  getAiItemGenerator() {
    return typeof this.aiItemGenerator === 'function' ? this.aiItemGenerator : null;
  }

  /** 注入的生成器是否被宿主显式声明为异步（只读；默认 false） */
  isAiItemGeneratorAsync() {
    return this.aiItemGeneratorAsync === true;
  }

  // ---------------- v2 基础设施（L0 分支语义一字不改） ----------------
  rebuildV2() {
    // ensureV2Collections 幂等只增不覆盖；保持 this.d === store.data（flush 依赖同一引用）
    this.d = ensureV2Collections(this.store.data) || this.store.data;
    if (this.d !== this.store.data) this.store.data = this.d;
    // M2 窗口准入开关：代码默认关（windowAcl:false）。
    //
    // 【2026-12-07 决定】默认值保持 false，启用只通过「云端存量值」这一个入口做。
    // 理由：试过把默认改成 true，立即有 6 个测试变红 —— 它们锁定的正是
    // 「监理/设计可读材料清单」这类**启用后被收紧的行为**。默认值一变，
    // 所有新建库（含每个测试的临时库）都会立刻收紧，等于让测试为开关让步。
    // 改法应是「按环境显式启用」，而不是把开关焊死在代码默认值里：
    //   启用/回滚 → scripts/enable_window_acl_20261207.mjs --apply / --disable
    //
    // 只增不覆盖：已存在的 true/false 均保留，不因 rebuild 反复重置。
    if (!this.d.policyFlags || typeof this.d.policyFlags !== 'object') this.d.policyFlags = {};
    if (typeof this.d.policyFlags.windowAcl !== 'boolean') this.d.policyFlags.windowAcl = false;
    // 临期预警窗口（天）：默认 7，未配置时不写入 —— 保持与历史行为完全一致。
    //
    // 【为什么不在这里写默认值】「未配置」与「显式配成 7」在语义上应当可区分：
    // 前者表示「跟随代码默认值」，后者表示「业务明确指定 7 天」。若在初始化时补写
    // 默认值，改天调整 AMBER_WINDOW_DAYS_DEFAULT 时，所有存量库都会因为那条
    // 落盘的 7 而不再跟随新默认值 —— 等于把一个可配置项又焊死成了常量。
    // 回退逻辑只放 amberWindowDaysOf() 一处。
    //
    // 只校验、不写值：非法值直接报错，而不是静默回退 —— 否则把 3 写成 "3"
    // 或 -1 时会悄悄按 7 天跑，排查起来比启动失败更费时间。
    if (this.d.policyFlags.amberWindowDays !== undefined) {
      const v = this.d.policyFlags.amberWindowDays;
      if (!Number.isFinite(v) || v < 0) {
        throw new Error(`policyFlags.amberWindowDays 必须是 >= 0 的数字，实得 ${JSON.stringify(v)}`);
      }
    }
    // v1 计数器自愈：counters 落后于既有记录时先补齐，避免后续新增拿到重复主键
    // v2 计数器自愈（P1-3）：countersV2 同样可能落后于既有记录（部分写入的后遗症）。
    // 不自愈的后果不是报错而是【静默覆盖】——newV2Id 重发既有 id，upsert 静默盖掉原行。
    // 合并成一次 flush，避免重建索引前连续落盘两次。
    const liftedV1 = liftLegacyCounters(this.d);
    const liftedV2 = liftV2Counters(this.d);
    if (liftedV1 || liftedV2) this.flush();
    this.buildRuntimeIndex();
    this.sealCandidates = scanSealCandidates(this.d, this.now());
  }

  /**
   * 算「带条目级查漏（O2）」的 checks。
   *
   * 【为什么要有这个 helper】C9-C11 需要 budgetItems 数据（本书的条目行）；
   * 同一份数据在 4 个调用点（GET /books、split 响应 ×2、unsplit 响应）都要用。
   * 收成一个方法，保证「取值口径一致、无条目时不误判」。
   *
   * 【无条目时的关键行为】存量书（已 split、但还没录任何 budgetItems）→ 传 [] →
   * splitChecksWithItems 只返回 9 项（不追加 C9-C11），不会把「还没录条目」误报成「全缺条目」。
   * 只有本书确实有条目数据时才追加条目级 3 项。
   */
  budgetChecksOf(book) {
    if (!book || !book.split) return null;
    const items = Array.isArray(this.d.budgetItems)
      ? this.d.budgetItems.filter((x) => x && String(x.bookId) === String(book.id))
      : [];
    return BudgetItemTemplates.splitChecksWithItems(book.split, book, items);
  }

  /**
   * 只取「条目级 C9-C12 的 items」（供 budgetHealth 的 opts.itemChecks 用）。
   * 无条目数据时返回 undefined（→ budgetHealth 里不追加条目级，health.checks 仍 9 项）。
   * 【过滤写法】按前缀 C9/C10/C11/C12 过滤（不能用 slice(9) —— 因为 full.items 的前 9 项是
   *   基础 C1-C8 + C2b，条目级从第 10 项起；但 slice 在「有条目级」时才对，用前缀更稳）。
   */
  bookItemChecksOf(book) {
    if (!book || !book.split) return undefined;
    const items = Array.isArray(this.d.budgetItems)
      ? this.d.budgetItems.filter((x) => x && String(x.bookId) === String(book.id))
      : [];
    if (!items.length) return undefined;
    const full = BudgetItemTemplates.splitChecksWithItems(book.split, book, items);
    const extra = (full.items || []).filter((x) => {
      const c = String(x.code);
      return c.startsWith('C9') || c.startsWith('C10') || c.startsWith('C11') || c.startsWith('C12') || c.startsWith('C13');
    });
    return extra.length ? extra : undefined;
  }

  buildRuntimeIndex() {
    const d = this.d;
    const by = (arr, keyFn) => {
      const mp = new Map();
      for (const x of (Array.isArray(arr) ? arr : [])) { const k = keyFn(x); if (k) mp.set(String(k), x); }
      return mp;
    };
    const idx = {};
    idx.groupsByCode = by(d.groups, (g) => g.code);
    idx.groupsById = by(d.groups, (g) => g.id);
    idx.groupsByProjectId = idx.groupsByCode; // 隔离维度 = projectId（即组 code）
    idx.membersByProjectId = new Map();
    for (const gm of (Array.isArray(d.groupMembers) ? d.groupMembers : [])) {
      const pid = gm.projectId || gm.groupCode || (idx.groupsById.get(gm.groupId) || {}).code;
      if (pid && gm.designatedMembers) idx.membersByProjectId.set(String(pid), gm.designatedMembers);
    }
    // 兼容 designatedMembers 两种落盘形态：
    //  (a) 每行一个成员：{ projectId, userId, role }（扁平成员视图）
    //  (b) 每行一个组：{ projectId, ownerId/designId/.../memberIds }（data 侧顶层扁平视图）
    // 仅当 groupMembers 未覆盖该 projectId 时才用 (b) 兜底，绝不把组级行的 id 当成成员 userId。
    if (Array.isArray(d.designatedMembers)) {
      for (const row of d.designatedMembers) {
        const pid = row.projectId || row.groupCode;
        if (!pid) continue;
        const k = String(pid);
        if (row.userId) {
          if (!idx.membersByProjectId.has(k)) idx.membersByProjectId.set(k, { _flat: [] });
          const cur = idx.membersByProjectId.get(k);
          if (Array.isArray(cur._flat)) cur._flat.push(row);
        } else if (!idx.membersByProjectId.has(k)) {
          idx.membersByProjectId.set(k, {
            ownerId: row.ownerId, designId: row.designId, supervisorId: row.supervisorId,
            supplierIds: Array.isArray(row.supplierIds) ? row.supplierIds : [],
            contractorIds: Array.isArray(row.contractorIds) ? row.contractorIds : [],
            projectAdminId: row.projectAdminId,
            aiBudgetIds: Array.isArray(row.aiBudgetIds) ? row.aiBudgetIds : [],
            aiDocIds: Array.isArray(row.aiDocIds) ? row.aiDocIds : [],
            memberIds: Array.isArray(row.memberIds) ? row.memberIds : [],
          });
        }
      }
    }
    idx.accountsById = by(d.groupAccounts, (a) => a.id);
    idx.accountsByUsername = by(d.groupAccounts, (a) => a.username);
    idx.accountsByCode = by(d.groupAccounts, (a) => a.code);
    idx.usersById = by(d.users, (u) => u.id);
    idx.dmById = by(d.directMessages, (x) => x.id);
    idx.attachmentsById = by(d.attachments, (x) => x.id);
    idx.archivesById = by(d.archives, (x) => x.id);
    // 软删除（2026-12-07）：archivesById 保留全部记录（含已删），
    // 供「已删档案的附件/审计回溯」使用；业务查询一律走 this.activeArchives()。
    //
    // 【为什么集中成一个索引】
    // 软删除最大的风险是「漏掉某个读取点 → 已删档案重新出现」。
    // 逐个给 14 处 (d.archives||[]).filter(...) 加条件极易漏，且后续新增读取点时
    // 没人会记得加。改为：写时打标记，读时统一走这个已过滤的数组。
    idx.notificationsById = by(d.notifications, (x) => x.id);
    idx.sealedByProject = by(d.sealedPackages, (s) => s.projectId);
    idx.ticketsByToken = by(d.portalTickets, (t) => t.ticket);
    idx.flowByProject = by(d.flowStates, (f) => f.projectId);
    idx.dailyByProjectDate = new Map();
    for (const day of (Array.isArray(d.dailyArchives) ? d.dailyArchives : [])) {
      idx.dailyByProjectDate.set(`${day.projectId}|${day.date}`, day);
    }
    this.idx = idx;
    return idx;
  }

  resolveProjectId(idOrCode) {
    const g = this.idx.groupsByCode.get(String(idOrCode)) || this.idx.groupsById.get(String(idOrCode));
    return g ? String(g.code) : null;
  }

  /** 组的旧项目 id（prj-0xx）；未绑定旧项目返回 null（种子组可能没有，见 seed 的 legacyProjectIdFor） */
  legacyProjectIdOf(groupCode) {
    const g = this.idx.groupsByCode.get(String(groupCode));
    return g && g.legacyProjectId ? String(g.legacyProjectId) : null;
  }

  /**
   * 某组的施工进度行（progress 集合）。
   *
   * 【必踩的坑，写在这里以免第 N 次踩】progress.projectId 存的是**旧项目 id**
   * （prj-001），不是组 code（PG-001）。两套 id 靠 groups[].legacyProjectId 映射。
   * 屏 23/24 曾各自 `progress.filter(p => p.projectId === groupCode)` 直接用组 code 查，
   * 结果恒为空数组——不报错、不告警，只是灯全灰、看板全空。
   * 所以**全平台只留这一个读取口**，任何按组查进度的代码都必须经它，禁止自己 filter。
   *
   * 组未绑定旧项目 → 返回 []（不是报错：种子 PG-003 以后就没有 legacyProjectId）。
   */
  progressRowsOf(groupCode) {
    const legacy = this.legacyProjectIdOf(groupCode);
    if (!legacy) return [];
    return (Array.isArray(this.d.progress) ? this.d.progress : [])
      .filter((p) => p && String(p.projectId) === legacy);
  }

  /**
   * 本周窗口（周施工计划卡 / 屏 43·44 用）。
   * 周一为一周之首（工地排产口径），weeks 为跨度周数（1..12，防「查三年」把服务拖死）。
   * 日期全部按 UTC 的 'YYYY-MM-DD' 计算：容器时区不同不会让同一份数据算出不同的周界。
   *
   * today 由调用方决定：传 'YYYY-MM-DD' 时直接用它（前端已按本地时区算好），
   * 否则退回按 nowIso 取。**窗口推演（mondayOf / addDays）始终按 UTC 纯日期算**，
   * 只有「今天是哪天」这一步可能来自浏览器。
   */
  weekWindowOf(nowIso, weeks) {
    // 先判断是不是「纯日期」形态：是则严格校验（挡掉 2026-02-31 这类），
    // 校验失败时**退回本引擎时钟**，不是退回系统时间——否则测试注入的 now 会失效。
    let today = '';
    if (typeof nowIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(nowIso.trim())) {
      today = strictDateOnly(nowIso);
    } else {
      today = dateOnly(nowIso);
    }
    if (!today) today = dateOnly(this.now()) || dateOnly(new Date().toISOString());

    const span = Math.min(12, Math.max(1, Math.trunc(Number(weeks)) || 1));
    const weekStart = mondayOf(today);
    return { today, weekStart, weekEnd: addDays(weekStart, span * 7 - 1), weeks: span };
  }

  // 归一化本组指定成员（兼容 groupMembers.designatedMembers 对象 与 designatedMembers 扁平数组）
  designatedIds(projectId) {
    const pid = String(projectId);
    const dm = this.idx.membersByProjectId.get(pid);
    const out = [];
    const push = (uid, role, groupRole) => { if (uid) out.push({ userId: String(uid), role: role || '', groupRole: groupRole || '' }); };
    if (dm && !Array.isArray(dm._flat)) {
      push(dm.ownerId, 'OWNER', 'owner');
      push(dm.designId, 'DESIGN', 'design');
      push(dm.supervisorId, 'SUPERVISOR', 'supervisor');
      for (const u of (Array.isArray(dm.supplierIds) ? dm.supplierIds : [])) push(u, 'SUPPLIER', 'supplier');
      for (const u of (Array.isArray(dm.contractorIds) ? dm.contractorIds : [])) push(u, 'CONTRACTOR', 'contractor');
      push(dm.projectAdminId, 'PROJECT_ADMIN', 'pma');
      for (const u of (Array.isArray(dm.aiBudgetIds) ? dm.aiBudgetIds : [])) push(u, 'AI_BUDGET', 'aib');
      for (const u of (Array.isArray(dm.aiDocIds) ? dm.aiDocIds : [])) push(u, 'AI_DOC', 'aid');
      for (const u of (Array.isArray(dm.memberIds) ? dm.memberIds : [])) push(u, '', 'member');
    } else if (dm && Array.isArray(dm._flat)) {
      for (const r of dm._flat) push(r.userId || r.id, r.role, r.groupRole || r.role);
    }
    return out.filter((v, i, a) => v.userId && a.findIndex((x) => x.userId === v.userId) === i);
  }

  isDesignated(projectId, userId) {
    return this.designatedIds(projectId).some((x) => x.userId === String(userId));
  }

  /**
   * 实时计算某个项目组的成员数（方案 B 的唯一计数入口）。
   *
   * 【为什么需要它】memberCount 曾以「存量字段 + 多层兜底」的方式出现：
   *     g.memberCount || 0
   *     designatedIds(code).length || g.memberCount || 0
   *     r.memberCount == null ? 10 : r.memberCount
   * 三层兜底各自取值不同，同一份数据在不同端点会显示不同数字；且字段一旦
   * 缺失/过期，界面就显示一个猜测值。本函数把口径收敛为唯一一条：
   * **永远按席位实算，不读任何存量字段，不设任何默认值。**
   *
   * 【数据来源】idx.membersByProjectId（由 buildRuntimeIndex 从 groupMembers 构建，
   * 缺失时回退到 designatedMembers 顶层行），经 designatedIds() 展开 8 类席位并去重。
   * 这是全系统「谁在这个组里」的权威来源 —— 席位派生的账号可见性、
   * 权限判定也走同一条链，故计数与权限不会互相矛盾。
   *
   * 【返回值语义】
   * - 组不存在 → 0（不是"未知"：查不到的组在该上下文里就是没有成员，
   *   调用方本应先判组存在性；返回 0 而非 null 是为了让所有调用点无需判空）
   * - 组存在但无人 → 0（真实空组，合法状态）
   * - 组有人 → 实际席位数
   * 三种情况都不再出现 null / undefined / 猜测值。
   *
   * @param {string} projectId 组编号（groupCode，如 PG-001）
   * @returns {number} 非负整数
   */
  liveMemberCount(projectId) {
    if (projectId == null || projectId === '') return 0;
    try {
      const n = this.designatedIds(String(projectId)).length;
      return Number.isFinite(n) && n >= 0 ? n : 0;
    } catch {
      // designatedIds 内部异常（极少见：索引未构建）时返回 0，
      // 但不掩盖问题 —— 调用方传的组号若合法，说明索引有问题，应另行排查。
      return 0;
    }
  }

  /**
   * 把某个项目组的 memberCount 按当前席位重算并回写到三处存量位置。
   *
   * 【为什么需要它】memberCount 分散存在三个地方：
   *   ① groups[].memberCount                    —— 列表页直接读它
   *   ② designatedMembers[].memberCount         —— 组级席位快照
   *   ③ groupMembers[].memberCount              —— 成员视图快照
   * 建组端点只写过一次（P1-2），此后没有任何路径会回写。于是「席位变了、
   * ① 没变」，API 列表页与运行时计数会给出不同数字。
   *
   * 【单一实现】计数口径只有 designatedIds()（8 类席位 + 去重），
   * 这里不重新实现一遍，避免两套算法再次分叉。
   *
   * 【何时调用】任何可能改变席位组成的写操作结束后，flush() 之前。
   * 若将来新增「席位分配 / 成员增删」端点，务必在它的写路径末尾调用本函数，
   * 否则会重新引入 P1-2。
   *
   * @param {string} projectId 组编号（即 groupCode，如 PG-001）
   * @returns {{found:boolean, updated:boolean, memberCount:number}}
   *   found   —— 该组在三处存量里至少找到一条
   *   updated —— 本次是否真的改写了某个值（原本就一致时为 false）
   */
  recalcMemberCount(projectId) {
    const code = String(projectId);
    const n = this.designatedIds(code).length;
    let found = false;
    let updated = false;

    const g = (Array.isArray(this.d.groups) ? this.d.groups : []).find((x) => x && String(x.code) === code);
    if (g) { found = true; if (g.memberCount !== n) { g.memberCount = n; updated = true; } }

    const dm = (Array.isArray(this.d.designatedMembers) ? this.d.designatedMembers : [])
      .find((x) => x && String(x.groupCode || x.projectId) === code);
    if (dm) { found = true; if (dm.memberCount !== n) { dm.memberCount = n; updated = true; } }

    const gm = (Array.isArray(this.d.groupMembers) ? this.d.groupMembers : [])
      .find((x) => x && String(x.groupCode || x.projectId) === code);
    if (gm) {
      found = true;
      if (gm.memberCount !== n) { gm.memberCount = n; updated = true; }
      // 内嵌对象的 memberCount 若存在也一并同步（它与 gm.memberCount 是两份）
      const inner = gm.designatedMembers;
      if (inner && typeof inner === 'object' && inner.memberCount !== undefined && inner.memberCount !== n) {
        inner.memberCount = n; updated = true;
      }
    }

    return { found, updated, memberCount: n };
  }

  groupIdsFor(userId) {
    const out = [];
    for (const pid of this.idx.membersByProjectId.keys()) if (this.isDesignated(pid, userId)) out.push(String(pid));
    return out;
  }

  groupMembersDetail(projectId) {
    return this.designatedIds(projectId).map((x) => {
      const acc = this.idx.accountsById.get(x.userId) || this.idx.usersById.get(x.userId);
      const u = acc ? publicUser(acc) : {};
      const role = x.role || (acc && acc.role) || '';
      return { userId: x.userId, name: u.name || x.userId, role, roleLabel: ROLE_LABELS[role] || '', groupRole: x.groupRole, phone: maskSensitive(u.phone || '') };
    });
  }

  visibleGroups(p) {
    if (!p) return [];
    if (p.role === 'ADMIN') return (this.d.groups || []).map((g) => String(g.code));
    if (Array.isArray(p.groupIds) && p.groupIds.length) return p.groupIds.filter((c) => this.idx.groupsByCode.has(String(c))).map(String);
    return this.groupIdsFor(p.userId);
  }

  // T-09：账号统计（M1 扩到 9 角色；ADMIN 复用 usr-admin，不新建第二个管理员）
  accountStats() {
    const ga = Array.isArray(this.d.groupAccounts) ? this.d.groupAccounts : [];
    const counts = { owner: 0, design: 0, supervisor: 0, supplier: 0, contractor: 0, projectAdmin: 0, aiBudget: 0, aiDoc: 0, admin: 0 };
    const rk = { OWNER: 'owner', DESIGN: 'design', SUPERVISOR: 'supervisor', SUPPLIER: 'supplier', CONTRACTOR: 'contractor', PROJECT_ADMIN: 'projectAdmin', AI_BUDGET: 'aiBudget', AI_DOC: 'aiDoc' };
    for (const a of ga) { if (a.role === 'ADMIN') continue; if (rk[a.role]) counts[rk[a.role]] += 1; }
    const adminPool = ga.filter((a) => a.role === 'ADMIN').length;
    const adminUsers = (this.d.users || []).filter((u) => u.role === 'ADMIN').length;
    counts.admin = adminPool > 0 ? adminPool : (adminUsers || 1);
    if (!ga.length) Object.assign(counts, { owner: 30, design: 10, supervisor: 10, supplier: 8, contractor: 8, projectAdmin: 30, aiBudget: 5, aiDoc: 5, admin: 1 });
    counts.total = counts.owner + counts.design + counts.supervisor + counts.supplier + counts.contractor + counts.projectAdmin + counts.aiBudget + counts.aiDoc + counts.admin;
    return counts;
  }

  accountPool() {
    const ga = Array.isArray(this.d.groupAccounts) ? this.d.groupAccounts : [];
    const wrap = (a, source) => {
      const u = publicUser(a);
      delete u.credential; delete u.passwordHash; delete u.passwordSalt; delete u.machineCode;
      // data 侧 admin 镜像带 source:'users'，其余池账号带 source:'pool'，优先采用真实值
      return { ...u, source: a.source || source, groupIds: Array.isArray(a.groupIds) ? a.groupIds.slice() : this.groupIdsFor(a.id), roleLabel: ROLE_LABELS[a.role] || '' };
    };
    const pool = ga.filter((a) => a.role !== 'ADMIN').map((a) => wrap(a, 'pool'));
    let admins = ga.filter((a) => a.role === 'ADMIN').map((a) => wrap(a, 'pool'));
    if (!admins.length) admins = (this.d.users || []).filter((u) => u.role === 'ADMIN').map((u) => wrap(u, 'users'));
    const items = [...pool, ...admins];
    const byRole = {};
    for (const it of items) byRole[it.role] = (byRole[it.role] || 0) + 1;
    return { items, total: items.length, byRole };
  }

  newV2Id(prefix) {
    if (!this.d.countersV2 || typeof this.d.countersV2 !== 'object') this.d.countersV2 = {};
    return newId(prefix, this.d.countersV2);
  }

  canArchive(role, type) { return typeof AuthV2.canArchive === 'function' ? AuthV2.canArchive(role, type) : canArchive(role, type); }
  visibleArchiveTypes(role) { return typeof AuthV2.visibleArchiveTypes === 'function' ? AuthV2.visibleArchiveTypes(role) : visibleArchiveTypes(role); }
  canWriteArchive(role, type) { return typeof AuthV2.canWriteArchive === 'function' ? AuthV2.canWriteArchive(role, type) : canWriteArchive(role, type); }
  authorizeV2(ctx, spec) { return authorizeV2(this, ctx, spec); }

  // shapeRecord 为唯一安全边界；本地兜底保证 data 侧未扩展 v2 分支时也不泄露 diskKey/内部结构
  shapeV2(resource, row, role) {
    if (!row) return null;
    let r;
    try {
      r = shapeRecord(resource, row, role, {
        principalRole: role,
        /*
         * memberCount 实时计算入口（方案 B）。
         *
         * shapeRecord 不持有 engine，故由这里注入。传入后 auth.js 会
         * 按席位实算，不再读任何存量字段、不再有任何默认值。
         *
         * 这是「组里有几个人」在全系统的唯一口径：与 designatedIds() 同源，
         * 因此计数与席位派生的权限判定不会出现「数字说 10 人、权限只认 8 人」
         * 这类自相矛盾。
         */
        liveMemberCount: (code) => this.liveMemberCount(code),
        /*
         * 兜底告警通道（A′ 遗留，B 之后仅在「绕过 engine 直接调 shapeRecord」
         * 的异常接入下才会触发）。保留是为了让这类错误接入能被发现，
         * 而不是悄悄退化成魔数 10。
         *
         * 语义上这是「系统自身发现数据异常」，不是某个用户做的动作 ——
         * 故 principal 传 null，audit 记为 anonymous/PUBLIC，
         * detail 里写明角色与资源，避免污染「谁改了什么」的审计语义。
         */
        onMemberCountMissing: (w) => {
          this.audit(w.action, null, w.groupKey, `resource=${w.resource} role=${w.role} fallback=${w.fallback} source=${w.source}`);
        },
      });
    } catch { r = { ...row }; }
    if (r == null) return null;
    delete r.diskKey; delete r.filePath; delete r.manifestPath; delete r.passwordHash; delete r.passwordSalt; delete r.machineCode;
    if (r.content != null) r.content = maskSensitive(r.content);
    if (r.body != null) r.body = maskSensitive(r.body);
    if (r.note != null) r.note = maskSensitive(r.note);
    return r;
  }

  pageArgs(query, defSize = 20, maxSize = 100) {
    return { page: Math.max(1, Number(query.page) || 1), size: Math.min(maxSize, Math.max(1, Number(query.size) || defSize)) };
  }

  // 附件下载可见性：能下载 ⊆ 能查看；越权一律 404（不泄露存在性）
  fileVisible(att, p) {
    const refType = att.refType; const refId = att.refId; const me = p.userId;
    if (refType === 'directMessages' || refType === 'dm') {
      const dm = this.idx.dmById.get(String(refId));
      if (!dm) return att.ownerId === me;
      return dm.from === me || dm.to === me; // ADMIN 无例外
    }
    if (refType === 'archives') {
      const arc = this.idx.archivesById.get(String(refId));
      if (!arc) return false;
      return this.canArchive(p.role, arc.type);
    }
    if (refType === 'serviceChats' || refType === 'chat') {
      const chat = (this.d.serviceChats || []).find((x) => x.id === refId);
      return p.role === 'ADMIN' || att.ownerId === me || (chat && chat.ownerId === me);
    }
    if (refType === 'dailyArchives' || refType === 'daily') {
      return p.role === 'ADMIN' || att.ownerId === me || this.isDesignated(att.projectId, me);
    }
    if (['contracts', 'quotes', 'plans'].includes(refType)) {
      const row = (this.d[refType] || []).find((x) => x.id === refId);
      if (!row) return att.ownerId === me;
      const party = row.from === me || row.createdBy === me
        || (Array.isArray(row.toUserIds) && row.toUserIds.includes(me))
        || (Array.isArray(row.partyUserIds) && row.partyUserIds.includes(me));
      const typeOk = this.canArchive(p.role, row.type || 'documents');
      return party || (typeOk && p.role === 'ADMIN');
    }
    return att.ownerId === me || p.role === 'ADMIN';
  }

  // EP-33 / X-04：仅服务端内部调用，不注册为 HTTP 路由；不下发 diskKey/filePath 给客户端
  authorizeFileDownload(fileId, token) {
    const traceId = `tr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const deny = (status, errCode) => ({ ok: false, status, errCode, traceId });
    const p = this.principal({ headers: { authorization: token ? `Bearer ${token}` : '' } });
    if (!p) return deny(404, 'NOT_FOUND');
    const att = this.idx.attachmentsById.get(String(fileId));
    if (!att) return deny(404, 'NOT_FOUND');
    // D-09 两步判定：① 类型级（54 格「无」格）→ 403 PERMISSION_DENIED
    if (att.refType === 'archives') {
      const arc = this.idx.archivesById.get(String(att.refId));
      if (arc && !this.canArchive(p.role, arc.type)) return deny(403, 'PERMISSION_DENIED');
    }
    // ② 实例级（他人 fileId / 非收发方私信附件 / 路径越界）→ 404 NOT_FOUND，与「记录不存在」一致
    if (!this.fileVisible(att, p)) return deny(404, 'NOT_FOUND');
    const diskKey = att.diskKey;
    if (!diskKey || /[\\/]/.test(String(diskKey))) return deny(404, 'NOT_FOUND');
    const disk = path.resolve(FILES_DIR_LOCAL, String(diskKey));
    if (!disk.startsWith(FILES_DIR_LOCAL + path.sep)) return deny(404, 'NOT_FOUND');
    let size = Number(att.size) || 0;
    try { size = fs.statSync(disk).size; } catch { return deny(404, 'NOT_FOUND'); }
    return {
      ok: true, status: 200, errCode: null, traceId,
      diskKey: String(diskKey), fileName: att.fileName || 'download',
      mime: att.mime || 'application/octet-stream', size,
    };
  }

  // 写路径统一收口每日归档（覆盖率 100% 不依赖前端主动调用）
  // 【M4 · 业务日口径】flow.js 的 date 兜底是 UTC 切片 String(now).slice(0,10)，
  //   而 server 调度器 / AI 汇总的 dateKey 是本地业务日；UTC+8 00:00–08:00 两者差一天，
  //   同一批消息会被落到前一天日档。这里在唯一入口补齐 date，使三方同源。
  //   flow.js 禁止 import ./engine.js（文件头红线），故接线点只能放在本包装器。
  recordDailyAuto(spec, ctx) {
    const s = spec || {};
    // 【R7】与 resolveWorkflowDateKey / 手动端点共用同一个判据，不另写一份正则。
    const date = isValidWorkflowDateKey(String(s.date || ''))
      ? String(s.date) : AI_DOC_WORKFLOW.localDateOnly(this.now());
    try { return recordDaily(this, ctx, { ...s, date, trigger: s.trigger || 'AUTO' }); } catch { return null; }
  }
  getSealEligibility(projectId) { return sealEligibility(this, projectId, this.now()); }
  wouldClearCounts(projectId) {
    // D-S4：清单与归属判定都不在这里另写一份 —— 委托 flow.js 的 sealClearCounts。
    // 原先这里硬抄了一份集合数组，与 flow.js 的 SEAL_COLLECTIONS 各自演化，
    // 漏收 4 个集合时「预览说只清这些」看不出破绽，问题被藏了很久。
    return sealClearCounts(this.d, projectId);
  }

  /**
   * D-S4：该组是否已封存。两条判据任一成立即算已封存：
   *   ① groups[].sealedPackageId —— sealProject 的组级回写（EP-86）；
   *   ② sealedPackages 索引里存在该 projectId 的记录 —— 封存索引才是真值源。
   * 两条都查：只认 ② 会让「索引缺行但组已回写」的历史数据卡死，
   * 只认 ① 又会让「只落了索引没回写组」的半成品状态绕过去。
   *
   * @param {string} code 组 code（如 'PG-011'）
   * @returns {boolean} 已有封存包返回 true
   */
  isGroupSealed(code) {
    const key = String(code ?? '');
    if (!key) return false;
    const d = this.d;
    const g = (Array.isArray(d.groups) ? d.groups : []).find((x) => x && (String(x.code || '') === key || String(x.id || '') === key));
    if (g && g.sealedPackageId) return true;
    return (Array.isArray(d.sealedPackages) ? d.sealedPackages : [])
      .some((s) => s && (String(s.projectId || '') === key || String(s.projectCode || '') === key));
  }

  /**
   * D-S4：「已归档（CLOSED）」必须有封存包背书，否则 409 SEAL_REQUIRED。
   *
   * 为什么必须卡这一刀：CLOSED 的语义是「资料已封存、业务库已清空」，此前只查
   * PROJECT_TRANSITIONS 就放行，于是 warranties 还满着、sealedPackages 是空的组
   * 也能被标成「已归档」—— 归档成了口头承诺，封存成了没人做的可选步骤。
   *
   * 目标不是 CLOSED 时直接放行（不干预其它边）。两个 transition 端点
   * （/api/admin/groups 与 /api/v2/admin/groups）都调本方法：一条规则、一处实现。
   *
   * @param {object} ctx 请求上下文（需要 ctx.fail）
   * @param {string} code 组 code
   * @param {string} to 目标状态
   * @returns {object|null} 放行返回 null；未封存返回 409 响应
   */
  closeGuard(ctx, code, to) {
    if (String(to || '').toUpperCase() !== 'CLOSED') return null;
    if (this.isGroupSealed(code)) return null;
    return ctx.fail(409, 'SEAL_REQUIRED', '项目组尚未封存，不能置为已归档；请先执行封存（POST /api/archive/seal，confirm=SEAL）');
  }
  companyCodeValue() {
    const g = (this.d.groups || [])[0];
    return (g && g.companyCode) || COMPANY_CODE;
  }

  /**
   * 组建进度摘要 —— GET /groups 只能暴露这三个字段。
   * 激活码/过期时间/资料明细一律不出现在列表里：任何能读组列表的角色都能看到别人的激活码，
   * 等于把「谁能接管这个组」公开了。
   */
  groupRegistrationSummary(g) {
    const r = (g && g.registration) || {};
    return {
      activatedAt: r.activatedAt || null,
      submittedAt: r.submittedAt || null,
      reviewStatus: r.reviewStatus || null,
      // 是否存在待用验证码 —— 只给布尔，不给码本身。保密约定的边界正在这里：
      // 前端需要知道「这一步能不能做」，但绝不需要知道码是什么。
      // 缺这个字段的话，「平台管理员刚建好组、等着 PMA 输码」和
      // 「seed 里的老 DRAFT 组（从来没分配过码）」在接口上长得一模一样，
      // 后者的用户会对着输入框输任何码都失败，却看不出原因。
      hasPendingCode: !!(r.code && !r.codeUsedAt),
    };
  }

  /**
   * 组建流程的返回视图（创建/激活/提交三个端点用）。
   * `detail=true` 时补资料与到期时间等信息，但**永远不含 code 本身**（只给 `codeUsed` 布尔）。
   */
  groupLifecycleView(g, { detail = false } = {}) {
    const r = (g && g.registration) || {};
    const view = {
      id: g.id, code: g.code, name: g.name, region: g.region,
      status: g.status,
      statusLabel: g.statusLabel || PROJECT_STATE_LABELS[g.status] || g.status,
      // 方案 B：按席位实算，不再读 g.memberCount、不再 || 0 兜底
      memberCount: this.liveMemberCount(g.code),
      createdAt: g.createdAt, updatedAt: g.updatedAt,
      registration: this.groupRegistrationSummary(g),
    };
    if (detail) {
      view.registration = {
        ...view.registration,
        codeExpiresAt: r.codeExpiresAt || null,
        codeUsed: !!r.codeUsedAt,
        activatedBy: r.activatedBy || null,
        submittedBy: r.submittedBy || null,
        profile: r.profile || null,
        reviewNote: r.reviewNote || '',
      };
    }
    return view;
  }
  /**
   * 停组视图（屏 41 的返回体）。
   *
   * 在 groupLifecycleView 之上补出冻结字段：前端要显示「当前是停组 / 谁在何时因何停的」，
   * 而 groupLifecycleView 是组建流程的视图（创建/激活/提交三个端点共用），
   * 不该为了屏 41 往里塞停组字段——那样会让另外三个端点的返回体也带上无关字段。
   *
   * `status`（生命周期）与 `groupStatus`（冻结态）**一起给**：
   * 停组不改 status，屏 41 要同时说清「项目本身在施工中」和「它被临时冻结了」。
   */
  groupSuspendView(g) {
    return {
      ...this.groupLifecycleView(g, { detail: true }),
      groupStatus: g.groupStatus || g.status,
      suspended: SuspendGuard.isGroupSuspended(this.d, g.code),
      suspendedAt: g.suspendedAt || null,
      suspendedBy: g.suspendedBy || null,
      suspendedReason: g.suspendedReason || '',
      resumedAt: g.resumedAt || null,
      resumedBy: g.resumedBy || null,
    };
  }

  /**
   * 组席位与成员（屏 10「席位 / 到岗」）。
   *
   * 【口径只复用，不新造】
   *   · 席位模板（这个组有哪 8 个角色席位）= window_acl 的 WINDOW_ROLES ——
   *     与屏 46「8 类窗口角色」、窗口 ACL 矩阵是同一份常量；
   *   · 席位占位人（每个角色上坐着谁、叫什么）= groupMembersDetail → designatedIds ——
   *     全平台唯一的「组成员」读取口。
   *   本项目已经因为「同一口径两处实现」吃过三次亏（budget_window.js 顶部注释里记着），
   *   所以这里**不再写第二份 role → designatedMembers 字段 的映射表**。
   *
   * 【两个数必须分开给】屏 10 的 KPI 是「席位 57 / 到岗 54」，两个数不同源：
   *   seatRoleCount = 编制角色席位数（WINDOW_ROLES.length = 8）
   *   memberCount   = 实际到岗人数（SUPPLIER / CONTRACTOR 是数组，一个角色可挂多人，
   *                   所以真实组里 memberCount(10) > seatRoleCount(8)，这不是错）
   *   与 seatsOfWindow 的 seatRoleCount/seatCount 是同一套取舍，只是换成「组」而不是「窗口」。
   *
   * 【空席绝不编人】模板里有、组里没人的角色 → userId/name 均为 null。
   * 恒等式（测试守着）：seats 非空项数 === memberCount，空席数 === vacantCount。
   */
  groupSeatsView(groupCode) {
    const code = String(groupCode);
    const members = this.groupMembersDetail(code);
    const seatRoles = WindowACL.WINDOW_ROLES.slice();

    const byRole = new Map();
    const unclassified = [];
    for (const m of members) {
      const role = String(m.role || '');
      if (!seatRoles.includes(role)) { unclassified.push(m); continue; }
      if (!byRole.has(role)) byRole.set(role, []);
      byRole.get(role).push(m);
    }

    const seats = [];
    for (const role of seatRoles) {
      const occupants = byRole.get(role) || [];
      if (!occupants.length) {
        seats.push({ userId: null, name: null, role, roleLabel: ROLE_LABELS[role] || role, seatKey: `${role}#1` });
        continue;
      }
      occupants.forEach((m, i) => {
        seats.push({
          userId: m.userId, name: m.name || m.userId, role,
          roleLabel: m.roleLabel || ROLE_LABELS[role] || role,
          seatKey: `${role}#${i + 1}`,
        });
      });
    }
    // 兜底：designatedMembers.memberIds 里出现了「没有任何角色字段」的人（数据异常）。
    // 不能静默丢人 —— 否则 memberCount 与 seats 对不上，前端「到岗 54」会对不上名单。
    unclassified.forEach((m, i) => {
      seats.push({
        userId: m.userId, name: m.name || m.userId, role: '',
        roleLabel: '未归类', seatKey: `UNASSIGNED#${i + 1}`,
      });
    });

    return {
      groupCode: code,
      // 与 members 同源（groupMembersDetail 即 designatedIds().map），
      // 但统一走 liveMemberCount，保证全系统只有一条计数口径。
      memberCount: this.liveMemberCount(code),
      seatRoleCount: seatRoles.length,
      seats,
      vacantCount: seats.filter((s) => s.userId === null).length,
    };
  }

  v2HealthExtras() {
    return {
      groups: (Array.isArray(this.d.groups) && this.d.groups.length) || 30,
      accounts: this.accountStats(),
      // 软删除后统计口径取「活跃档案」，与业务查询一致（已删的算在 trashArchives）
      archives: this.activeArchives().length,
      trashArchives: (Array.isArray(this.d.archives) ? this.d.archives.length : 0) - this.activeArchives().length,
      sealedPackages: Array.isArray(this.d.sealedPackages) ? this.d.sealedPackages.length : 0,
      backupAdapter: { provider: BACKUP_PROVIDER || 'local-sim', uploadedToCloud: false },
    };
  }
  v2MetaExtras() {
    return {
      archiveTypes: ARCHIVE_TYPES.map((t) => ({ type: t, label: ARCHIVE_LABELS[t] || t })),
      flowStages: { mainSteps: MAIN_STEPS, subStages: SUB_STAGES, totalMain: MAIN_STEPS.length, totalSub: SUB_STAGES.length },
      groupCount: (Array.isArray(this.d.groups) && this.d.groups.length) || 30,
      portalEntries: ['companyCode', 'projectsSearch', 'verify'],
      archiveWriteRoles: ARCHIVE_WRITE_ROLES,
      planKinds: PLAN_KINDS, contractTypes: CONTRACT_TYPES,
      // 角色/名单白名单单一真源（2026-12-23 合并 5 处重复声明）：前端 skeleton.js 不能 import
      // shared/（浏览器只发 public/），改由 /api/meta 下发，前端不再另存镜像常量。
      listKeys: LIST_KEYS,
      agentRosterRoles: AGENT_ROSTER_ROLES,
      acceptanceSignRoles: ACCEPTANCE_SIGN_ROLES,
      signerRoles: SIGNER_ROLES,
    };
  }
  loginExtras(u) {
    const role = u.role;
    return {
      groupIds: this.groupIdsFor(u.id),
      roleEntry: ROLE_ENTRIES.find((e) => e.key === role) || { key: role, label: ROLE_LABELS[role] || role, entryRoute: `#/login?role=${role}` },
      archiveTypes: this.visibleArchiveTypes(role),
      flowStages: { totalMain: MAIN_STEPS.length, totalSub: SUB_STAGES.length },
    };
  }

  // ---------- v2 路由：公开端点（X-03 ①，置于「以下均需登录」之前） ----------
  routePublicV2(ctx) {
    const { method, path: p, body, query } = ctx;
    const ok = (data) => ctx.ok(data);
    const fail = (s, c, msg) => ctx.fail(s, c, msg);
    // EP-01 公司 Code 只读展示
    if (method === 'GET' && p === '/api/portal/company-code') {
      return ok({ companyCode: this.companyCodeValue(), displayName: '室内家装工程项目管理智能平台 · 运营主体', hint: '只读展示，可复制；不发放会话', codeType: 'PLATFORM_OPERATOR', groupCodePattern: 'PG-\\d{3}', note: '只读展示，可复制' });
    }
    // EP-03 验证入口说明
    if (method === 'GET' && p === '/api/portal/verify') {
      return ok({ requiredFields: ['companyCode', 'groupCode'], optionalFields: ['shareToken'], ticketTtlSeconds: PORTAL_TTL_SECONDS, scope: PORTAL_SCOPE, note: '只读核验，不替代登录，不下发业务数据' });
    }
    // EP-04 双因子只读核验（不发放会话、不返回业务资料）
    if (method === 'POST' && p === '/api/portal/verify') {
      const cc = String(body.companyCode || '');
      const gc = String(body.groupCode || '');
      if (!cc || !gc) return fail(400, 'MISSING_FIELD', '缺少 companyCode / groupCode');
      if (cc !== this.companyCodeValue()) return fail(401, 'INVALID_COMPANY_CODE', '公司 Code 校验失败');
      const code = this.resolveProjectId(gc);
      if (!code) return fail(404, 'PROJECT_NOT_FOUND', '项目组不存在');
      if (body.shareToken) {
        const s = (this.d.shares || []).find((x) => x.token === String(body.shareToken));
        if (!s || s.revoked || s.expiresAt < this.now()) return fail(400, 'INVALID_ACCESS_CODE', '只读分享凭证无效或已过期');
      }
      const g = this.idx.groupsByCode.get(code);
      const ticket = `ptk-${newToken().slice(0, 22)}`;
      const expiresAt = new Date(Date.now() + PORTAL_TTL_SECONDS * 1000).toISOString();
      if (!Array.isArray(this.d.portalTickets)) this.d.portalTickets = [];
      this.d.portalTickets.push({ id: this.newV2Id('ptk'), ticket, companyCode: maskSensitive(cc), groupCode: code, scope: PORTAL_SCOPE.slice(), issuedAt: this.now(), expiresAt, consumedAt: null });
      this.audit('PORTAL_VERIFY', null, code, `双因子只读核验 ${code}`);
      this.flush();
      this.buildRuntimeIndex();
      return ok({
        verified: true, ticket, expiresAt, scope: PORTAL_SCOPE,
        // 方案 B：实时计算，去掉 designatedIds(...)||g.memberCount||0 的三重兜底
        group: { code: g.code, name: g.name, statusLabel: g.statusLabel || g.status || '', memberCount: this.liveMemberCount(code), region: g.region || '' },
        notice: '只读核验通过：本票据不替代登录，不下发任何业务资料',
      });
    }
    // EP-02 项目检索（q>=2 + companyCode，仅脱敏摘要，不接受空 q 枚举 90 组）
    if (method === 'GET' && p === '/api/portal/projects/search') {
      const q = String(query.q || '').trim();
      if (q.length < 2) return fail(400, 'INVALID_QUERY', '检索词长度至少 2，且不接受空 q 枚举');
      if (String(query.companyCode || '') !== this.companyCodeValue()) return fail(401, 'INVALID_COMPANY_CODE', '公司 Code 校验失败');
      let rows = (this.d.groups || []).filter((g) => [g.code, g.name, g.region, g.legacyProjectId].some((v) => String(v || '').toLowerCase().includes(q.toLowerCase())));
      rows.sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')));
      const size = Math.min(10, Math.max(1, Number(query.size) || 10));
      const page = Math.max(1, Number(query.page) || 1);
      const items = rows.slice((page - 1) * size, page * size).map((g) => ({ groupCode: g.code, name: g.name, statusLabel: g.statusLabel || g.status || '', region: g.region || '' }));
      return ok({ items, total: rows.length, page, size, truncated: rows.length > page * size, notice: '仅返回脱敏摘要，明细请登录' });
    }
    // EP-05 六角色入口
    if (method === 'GET' && p === '/api/portal/roles') return ok({ items: ROLE_ENTRIES, total: ROLE_ENTRIES.length });
    // EP-06 平台介绍
    if (method === 'GET' && p === '/api/portal/intro') return ok({ sections: PORTAL_INTRO });
    // EP-30 静态 FAQ 规则库（公开）
    if (method === 'GET' && p === '/api/service/faq') return ok({ items: FAQ });
    // EP-42 流程阶段定义（公开或登录）
    // 【单一实现】载荷由 flow.js 的 stagesPayload() 提供，此处不再内联复制。
    // 曾有两份等价实现（本处直接返回 SUB_STAGES，flow 版做 requiredArtifacts 兜底），
    // 当前输出相同但会分叉：若某条 SUB_STAGE 漏写 requiredArtifacts，内联版会下发
    // undefined 而 flow 版兜底成 []。故统一走 flow 版，逻辑只留一处。
    if (method === 'GET' && p === '/api/flow/stages') return ok(stagesPayload());
    return null;
  }

  audit(action, p, target, detail) {
    if (this.d.auditAvailable === false) throw Object.assign(new Error('AUDIT_WRITE_FAILED'), { code: 'AUDIT_WRITE_FAILED' });
    const nowIso = this.now();
    this.d.audit.push({
      id: newId('aud', this.d.counters), action,
      principalId: p ? p.userId : 'anonymous', role: p ? p.role : 'PUBLIC',
      target: String(target), detail: maskSensitive(String(detail)), createdAt: nowIso,
    });
    // 保留规则：按时间窗口（默认 30 天），不按条数。
    // 原先的 `slice(-500)` 会因大量无关事件把早期记录挤掉，
    // 攻击痕迹可被稀释 —— 改为时间窗口后，条数不再决定谁被删。
    //
    // 【触发方式：计数或计时，先到者执行】不再每次调用都全量过滤（见
    // AUDIT_PRUNE_EVERY_CALLS 的注释）。这里只做 O(1) 判断。
    this.maybePruneAudit(nowIso);
  }

  /**
   * 条件触发审计清理：累计 N 次调用 或 距上次清理 ≥ M 分钟，先到者执行。
   *
   * ## 计数与计时的重置规则（三条路径各不同）
   *
   *   ① 正常触发（本方法内执行了清理）
   *      计数归零、上次清理时间 = 本次时间。两者同时重置。
   *
   *   ② 管理员手动清理（POST /api/admin/audit/prune → pruneAudit()）
   *      同样归零 + 刷新时间。理由：手动清理已达成目的，若不动计数，
   *      紧接着的下一次 audit() 会因计数仍达阈值而再清一遍，属浪费。
   *      这条重置由 pruneAudit() 自己完成（见该方法末尾），
   *      所以两个入口的规则天然一致，不需要调用方各自记得重置。
   *
   *   ③ 重入被跳过（_auditPruning 为真）
   *      **不重置**。该次调用被吞掉，既不算「已清理」也不算「已计数」，
   *      保持原状态，交给下一个真正执行清理的调用处理。
   *
   * ## 为什么首调用一定会清理
   *  _auditPruneAt 初值为 null，判定时视为「已超时」，
   *  因此进程启动后第一次 audit() 就会执行一次。
   *  这解决了「重启后若靠计数，前 N 次都不清理」的空窗。
   *
   * ## 重入与并发安全性
   *  Node 单线程执行 JS，本方法内部无 await，**同一进程内不存在交错执行**，
   *  重入只可能来自：
   *    (a) pruneAudit 内部若调用 audit()（会再进本方法）
   *    (b) 未来若 audit() 被改成异步，多个 await 点之间可能插入另一请求
   *  对 (a)：用 _auditPruning 标记挡住 —— 执行期间再进入本方法直接返回。
   *        注意：pruneAudit 本身不写审计，当前不存在这种调用，
   *        这个标记是给未来改动留的护栏，成本仅一次布尔判断。
   *  对 (b)：无 await，天然安全；若将来改成异步，需把标记改成
   *        Promise 队列而非布尔值。
   *
   *  跨进程（多实例）：各进程独立计数，可能各清一次 ——
   *  清理是幂等的（删同样的过期记录），多清几次无副作用。
   */
  maybePruneAudit(nowIso) {
    if (this._auditPruning) return false;          // 重入：不计数也不重置

    this._auditPruneCalls += 1;

    const nowMs = Date.parse(nowIso || this.now());
    const lastMs = this._auditPruneAt === null ? NaN : Date.parse(this._auditPruneAt);
    // 上次清理时间不可解析时按「已超时」处理，宁可多清一次
    const dueByTime = !Number.isFinite(lastMs)
      || nowMs - lastMs >= AUDIT_PRUNE_EVERY_MINUTES * 60 * 1000;
    const dueByCount = this._auditPruneCalls >= AUDIT_PRUNE_EVERY_CALLS;

    if (!dueByCount && !dueByTime) return false;

    this._auditPruning = true;
    try {
      this.pruneAudit(nowIso);   // 重置计数与时间在 pruneAudit 内部完成
      return true;
    } finally {
      // 无论 pruneAudit 抛出与否都必须解锁，否则后续永远跳过清理
      this._auditPruning = false;
    }
  }

  /**
   * 按保留天数清理过期审计记录。返回被清理条数。
   * 每次 audit() 调用时顺带执行（成本 O(n)，n 为当前条数）；
   * 也可由管理员手动触发重建。
   */
  pruneAudit(nowIso) {
    const at = nowIso || this.now();
    // 【重置统一放在这里，而不是让调用方各自处理】
    // 两个入口（audit() 的周期触发、POST /api/admin/audit/prune 的手动清理）
    // 都会走到本方法，重置写在这儿就天然一致 —— 调用方不需要记得重置，
    // 也就不会出现「一处忘了重置导致连清两次」的问题。
    //
    // 【为何连提前返回的路径也要重置】
    // 空数组 / 时间不可解析时虽然没删东西，但「清理动作已发生」这一事实成立：
    // 若不重置，计数会一直停在阈值上，之后每次 audit() 都试一次，
    // 退化成原来的「每次都跑」。
    this._auditPruneCalls = 0;
    this._auditPruneAt = at;

    const list = this.d.audit;
    if (!Array.isArray(list) || list.length === 0) return 0;

    const nowMs = Date.parse(at);
    const cutoff = nowMs - AUDIT_RETENTION_DAYS * 86400 * 1000;
    if (!Number.isFinite(cutoff)) return 0;

    const before = list.length;
    // 原位过滤，保持 this.d.audit 引用不变（flush 依赖同一引用）
    const kept = list.filter((x) => {
      const t = Date.parse(x.createdAt);
      // 时间无法解析的记录保留（宁可多留，不可误删）
      return !Number.isFinite(t) || t >= cutoff;
    });
    if (kept.length !== before) {
      this.d.audit.length = 0;
      this.d.audit.push(...kept);
    }
    return before - kept.length;
  }

  /**
   * 返回账号当前的锁定状态。
   *
   * 锁定是「惰性判定 + 惰性解除」：不在后台跑定时器，
   * 每次登录时比较 lockedUntil 与当前时间。
   * 理由：定时器在 serverless / 多实例下不可靠，且徒增复杂度。
   *
   * @returns {{locked: boolean, until: string|null, remainSeconds: number}}
   */
  loginLockState(u) {
    if (!u || !u.loginLockedUntil) return { locked: false, until: null, remainSeconds: 0 };
    const untilMs = Date.parse(u.loginLockedUntil);
    if (!Number.isFinite(untilMs)) return { locked: false, until: null, remainSeconds: 0 };
    // 时间源统一走 this.now()，与本文件其余时间运算一致 ——
    // 原先用 Date.now() 导致测试无法注入时钟验证「15 分钟到期自动解锁」，
    // 只能真等 15 分钟。
    const remain = untilMs - Date.parse(this.now());
    if (remain <= 0) return { locked: false, until: null, remainSeconds: 0, expired: true };
    return { locked: true, until: u.loginLockedUntil, remainSeconds: Math.ceil(remain / 1000) };
  }

  /**
   * 记录一次登录失败，必要时触发锁定。
   *
   * ## 并发语义：单实例安全，多实例会丢更新
   *
   * 【单实例：为什么安全】
   * Node 单线程执行 JS，本方法从读计数（loginFailCount）到写计数之间
   * 没有 await，因此同一进程内的并发请求串行进入，不存在读-改-写交错。
   * 已由 tests/test_login_lock_v2.mjs 组1、组2 覆盖。
   *
   * 【多实例：为什么必然丢更新】
   * 计数是「读-改-写」，而当前没有任何原子性保障。具体链路：
   *   1. 实例 A、B 各自从云端加载同一份数据（各自内存里的 count = 3）
   *   2. A 记录失败 → 内存改成 4 → flush() 置脏，100ms 后按行 upsert
   *   3. B 记录失败 → 内存也改成 4 → 同样 upsert 该行
   *   4. 后写者覆盖先写者 → 最终 count = 4，而正确值应为 5
   * 实测复现（两个引擎实例各失败 1 次）：A=4、B=4、正确应为 5，丢 1 次。
   *
   * 【为什么存储层救不了】
   * CloudStore._writeDiff() 确实是**行级 diff upsert**（按 id 比对后只写变化行），
   * 也已处理「不删别人的行」—— 但它写的是**整行快照**，不是 `count = count + 1`。
   * 只要写入值在本地算好，并发就是「后写者胜」。
   * 要真正解决，需要存储侧提供原子自增（如 SQL 的 UPDATE ... SET n = n + 1，
   * 或 Redis INCR）。当前 SDK 无此能力。
   *
   * 【因此：检测到多实例时告警】
   * 既然改不成原子操作，至少不能让系统"静默地"跑在多实例下 ——
   * 那会让锁定保护看似生效、实际可被绕过（攻击者分散请求到不同实例，
   * 每个实例各计一部分，永远到不了阈值）。
   * assertSingleInstance() 在启动时做一次探测，冲突则打 WARN 日志。
   *
   * 【已知未覆盖】
   * 告警只是提醒，不阻断启动 —— 阻断会让「滚动发布时新旧实例短暂并存」
   * 直接失败，代价大于收益。评估扩容时必须人工确认日志。
   *
   * 【锁定期间再失败不重置倒计时】
   * 若重置，攻击者持续尝试即可无限延长他人账号的锁定（拒绝服务）。
   * 故 lockedUntil 一旦设定，在到期前不再被改写。
   *
   * @returns {{locked: boolean, until: string|null, count: number, justLocked: boolean}}
   */
  registerLoginFailure(u, username) {
    if (!u) {
      // 用户名不存在：无从计数，仅留审计（防枚举：不区分「用户不存在」与「密码错」）
      return { locked: false, until: null, count: 0, justLocked: false };
    }
    const state = this.loginLockState(u);
    if (state.locked) {
      // 已在锁定中：不重置倒计时，不动计数
      return { locked: true, until: state.until, count: Number(u.loginFailCount) || 0, justLocked: false };
    }

    // 若上次锁定已过期，先清零计数（新的失败周期）
    if (state.expired) {
      u.loginFailCount = 0;
      u.loginLockedUntil = null;
      u.loginLockedAt = null;
    }

    u.loginFailCount = (Number(u.loginFailCount) || 0) + 1;
    const count = u.loginFailCount;

    if (count >= LOGIN_MAX_FAILS) {
      const until = new Date(Date.parse(this.now()) + LOGIN_LOCK_MINUTES * 60 * 1000).toISOString();
      u.loginLockedUntil = until;
      u.loginLockedAt = this.now();
      u.loginFailCount = 0; // 计数归零：解锁后重新累计，避免「解锁即再锁」
      this.audit('LOGIN_LOCKED', null, u.id,
        `连续失败 ${count} 次达阈值 ${LOGIN_MAX_FAILS}，锁定至 ${until}（${LOGIN_LOCK_MINUTES} 分钟）`);
      return { locked: true, until, count, justLocked: true };
    }

    this.audit('LOGIN_FAILED', null, username,
      `用户名或密码错误（连续第 ${count}/${LOGIN_MAX_FAILS} 次）`);
    return { locked: false, until: null, count, justLocked: false };
  }

  /**
   * 登录成功后清零失败计数与锁定状态。
   */
  /**
   * 单实例探测：确认当前进程是否与其他实例共用同一份存储。
   *
   * ## 为什么要做这件事
   * 登录失败计数是「读-改-写」，没有原子性保障（见 registerLoginFailure 的注释）。
   * 多实例下攻击者把请求分散到不同实例，每个实例各计一部分，
   * **永远到不了阈值** —— 锁定保护看似生效、实际形同虚设。
   *
   * 改不成原子操作（SDK 无原子自增），至少不能让系统「静默地」跑在多实例下。
   *
   * ## 探测方式
   * 在存储的 meta 里写一个带实例标识 + 心跳时间的标记：
   *   · 标记不存在，或心跳早于 instanceTtlMs（视为上一个实例已退出）→ 认领，通过
   *   · 标记存在且心跳很新，且 instanceId 不是自己 → 判定为多实例并存
   *
   * ## 为什么只告警、不阻断
   * 滚动发布时新旧实例必然短暂并存。若直接抛错，发布会失败，
   * 代价大于收益。故只打 WARN，由运维在扩容时人工确认日志。
   *
   * ## 「快速重启」造成的误报，以及怎么排除
   * 重启时上一个进程已退出，但其心跳标记可能仍在 TTL 内 —— 初版会误报。
   * 实测：停服后 17 秒内重启，必定刷一条「检测到多实例并存」，
   * 而每次部署都是这个模式 → 告警会变成噪音，运维进而忽略它，
   * 真出问题时反而看不见。这违背了告警的意义。
   *
   * 因此做**同机存活检测**：标记里带上 PID 与主机名；
   * 若「另一实例」与本进程同机，且该 PID 已不存在 → 判定为已退出的旧进程，
   * 直接认领，不告警。
   * 跨机（主机名不同）无法用 PID 判断，仍按心跳 TTL 处理 ——
   * 那种情况正是真正需要告警的多实例部署。
   *
   * @param {object} [opts]
   * @param {number} [opts.instanceTtlMs] 心跳有效期，超过则视为对方已退出。默认 90 秒
   * @param {string} [opts.instanceId]    实例标识；不传则自动生成
   * @returns {{single: boolean, otherInstanceId: string|null, reason: string}}
   */
  /**
   * ========================================================================
   * AI 资料员定时工作流 · 执行器
   * ========================================================================
   *
   * ## 两条工作流
   *   08:30  推送周施工计划 + 周材料到场计划，附需协调提示
   *   18:30  收集当日交流窗口相片与文字 → 汇总 → 归档到工程资料库
   *
   * ## 为什么执行器放在 engine 而不是单独脚本
   * 它要读 designatedMembers / directMessages / attachments / archives / progress，
   * 还要写 directMessages / notifications / archives / dailyArchives / aiWorkflowRuns，
   * 全部是 engine.d 上的集合，且必须走同一条 flush 与索引链路。
   * 放独立脚本就要复制一遍索引逻辑，且并发写会绕过 flush 防抖。
   *
   * ## 幂等与去重
   * 每次执行先查 aiWorkflowRuns 里同日同 kind 同组是否已有成功记录；
   * 有则跳过。这保证 setInterval 重复触发、进程重启补跑都不会重复推送/归档。
   *
   * ## 失败隔离
   * 单个组失败不影响其他组：每组独立 try/catch，失败记入 runs（ok:false + error），
   * 继续处理下一组。整体返回汇总供调度器写日志。
   */

  /**
   * 取某组的调度上下文：席位、消息、附件等。
   * @param {string} groupCode
   * @returns {{dm: object|null, messages: object[], attachments: object[]}}
   */
  aiWorkflowContext(groupCode) {
    const dm = (Array.isArray(this.d.designatedMembers) ? this.d.designatedMembers : [])
      .find((x) => x && String(x.groupCode) === String(groupCode)) || null;
    return {
      dm,
      messages: Array.isArray(this.d.directMessages) ? this.d.directMessages : [],
      attachments: Array.isArray(this.d.attachments) ? this.d.attachments : [],
    };
  }

  /**
   * 工作流跳过判据（D-S5）：某组当前是否不该被 AI 资料员工作流处理。
   *
   * 依据 G-05 停组禁登 + 封存语义：停组 = 该组业务写操作全部冻结；已封存 = 原资料
   * 已进封存包、普通业务入口 410。AI 资料员定时任务（08:30 推送 / 18:30 归档）此前
   * 遍历 this.d.groups 全量**不筛状态**，停组期间照样往 directMessages 推周计划、
   * 往 archives 写每日汇总，封存后还在写已清空的集合 —— 是 G-05 的最后一处漏口。
   *
   * 三个状态判定与组状态机同源：
   *   · SUSPENDED → 停组（SuspendGuard.isGroupSuspended，读 groupStatus||status）
   *   · CLOSED    → 已归档终态（不再有业务可推）
   *   · 已封存    → isGroupSealed（sealedPackages 索引被封存清空逻辑保留，不受清空影响）
   *
   * @param {string} groupCode 组 code
   * @returns {{skipped: boolean, reason?: string}} 是否跳过及原因
   */
  aiWorkflowGuard(groupCode) {
    const code = String(groupCode || '');
    if (!code) return { skipped: false };
    if (this.isGroupSealed(code)) return { skipped: true, reason: '项目组已封存' };
    if (SuspendGuard.isGroupSuspended(this.d, code)) return { skipped: true, reason: '项目组已停组' };
    const g = this.idx.groupsByCode.get(code);
    if (g && String(g.groupStatus || g.status || '').toUpperCase() === 'CLOSED') {
      return { skipped: true, reason: '项目组已归档（CLOSED）' };
    }
    return { skipped: false };
  }

  /**
   * 把消息推给某一组成员（写 directMessages + notifications）。
   *
   * 【为什么直接写集合而不是复用 POST /api/v2/dm】
   * 那个端点要 ctx.p（登录人）。定时任务没有登录态，代表的是「AI 资料员」这个席位。
   * 若强行构造 ctx.p 再走端点，会把 RBAC 也跑一遍（而 AI 资料员推给同组成员本身是允许的），
   * 反而绕了一圈还可能被席位判定挡住。此处直接按数据结构写入，并把 fromName
   * 固定为「AI 资料员」，审计里记 AI_DOC_WORKFLOW_PUSH。
   *
   * 【D-S5 三项校验（fail-closed）】这个函数是工作流的唯一写入口，循环前的过滤
   * 只是「常规路径不遍历」，这里才是「任何调用方都挡得住」的闸：
   *   ① 停组（SUSPENDED）→ 拒推
   *   ② 已封存 → 拒推（封存后原资料不可写，推送会凭空造出已清空集合的新行）
   *   ③ 收件人必须属于本组指定成员 → 拒推（推送只允许落在同组成员身上，
   *      否则等于绕过 authorizeV2 的同组约束 ③/④ 把消息递到组外）
   * 不达标一律返回 null（不抛错）：调用方 runDailyPlanPush 已按 sent 计数，
   * 全部被挡时自然走到「零收件人 → 记 failed」分支，不会静默记为成功。
   *
   * @param {object} args
   * @param {string} args.groupCode
   * @param {string} args.toUserId   收件人 userId
   * @param {string} args.content    正文
   * @param {string} [args.title]    通知标题
   * @returns {{dmId: string, ntfId: string}|null} 被拦下返回 null
   */
  aiPushMessage({ groupCode, toUserId, content, title }) {
    const code = String(groupCode || '');
    const guard = this.aiWorkflowGuard(code);
    if (guard.skipped) return null;
    const to = String(toUserId || '');
    if (!to || !this.isDesignated(code, to)) return null;
    const fromName = 'AI 资料员';
    const fromUserId = (() => {
      const dm = (Array.isArray(this.d.designatedMembers) ? this.d.designatedMembers : [])
        .find((x) => x && String(x.groupCode) === String(groupCode));
      const ids = dm && Array.isArray(dm.aiDocIds) ? dm.aiDocIds : [];
      return ids.length ? String(ids[0]) : 'AI_DOC';
    })();

    const dm = {
      id: this.newV2Id('dm'),
      from: fromUserId,
      to: String(toUserId),
      fromName,
      toName: this.userNameOf(toUserId) || String(toUserId),
      projectId: String(groupCode),
      content: maskSensitive(String(content)),
      attachmentIds: [],
      createdAt: this.now(),
      readAt: null,
      traceId: this.traceId,
      // 标记来源，前端可显示「系统推送」角标，且不与人工消息混淆
      systemGenerated: true,
    };
    if (!Array.isArray(this.d.directMessages)) this.d.directMessages = [];
    this.d.directMessages.push(dm);
    if (this.idx && Array.isArray(this.idx.dmById)) this.idx.dmById.push(dm);

    const ntf = {
      id: this.newV2Id('ntf'),
      toUserId: String(toUserId),
      type: 'AI_WORKFLOW',
      title: String(title || 'AI 资料员推送'),
      body: maskSensitive(String(content)).slice(0, 100),
      fromUserId,
      projectId: String(groupCode),
      refId: dm.id,
      flash: false,
      ring: false,
      createdAt: this.now(),
      consumedAt: null,
      traceId: this.traceId,
    };
    if (!Array.isArray(this.d.notifications)) this.d.notifications = [];
    this.d.notifications.push(ntf);

    return { dmId: dm.id, ntfId: ntf.id };
  }

  /** 取用户显示名（users / groupAccounts 两处都查） */
  userNameOf(userId) {
    const id = String(userId || '');
    if (!id) return '';
    const u1 = (this.d.users || []).find((x) => String(x.id) === id);
    if (u1) return u1.name || u1.username || '';
    const u2 = (this.d.groupAccounts || []).find((x) => String(x.id) === id);
    if (u2) return u2.name || u2.username || '';
    return '';
  }

  /**
   * 判断某组今天是否已经成功执行过某类工作流。
   * @returns {object|null} 已存在则返回那行记录
   */
  findWorkflowRun({ groupCode, kind, dateKey }) {
    const rows = Array.isArray(this.d.aiWorkflowRuns) ? this.d.aiWorkflowRuns : [];
    return rows.find((x) => x && String(x.groupCode) === String(groupCode)
      && x.kind === kind && x.dateKey === dateKey && x.ok === true) || null;
  }

  /**
   * 记录一次工作流执行。
   */
  recordWorkflowRun(rec) {
    if (!Array.isArray(this.d.aiWorkflowRuns)) this.d.aiWorkflowRuns = [];
    const row = {
      id: this.newV2Id('airun'),
      groupCode: String(rec.groupCode),
      kind: String(rec.kind),                 // 'daily_push' | 'daily_archive'
      dateKey: String(rec.dateKey),           // 'YYYY-MM-DD'
      ok: rec.ok === true,
      detail: rec.detail || {},
      error: rec.error ? String(rec.error).slice(0, 500) : null,
      at: this.now(),
      // 【N3】本地时间，供排查时与日志对齐。
      // 背景：dateKey 由调度器按本地日期生成（'2026-12-10'），而 at 是 UTC ISO
      // （'2026-12-10T00:30:08Z' 实为北京 08:30）。两者日期在 00:00-08:00 会不一致，
      // 2026-12-10 排查时曾因此差点误判。
      // 不改 dateKey 的理由：它已写入大量历史记录，改成 UTC 会导致新旧数据无法对比。
      // 加字段是零风险做法 —— 老记录没有这个字段，读方按可选处理即可。
      atLocal: (() => {
        const d = new Date(this.now());
        if (Number.isNaN(d.getTime())) return null;
        const p = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
          + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
      })(),
      traceId: this.traceId,
    };
    this.d.aiWorkflowRuns.push(row);

    // 【N2】按写入次数摊薄触发的清理。
    // 只增不删会让集合一年长到 2 万条，而 findWorkflowRun 是全表线性查找。
    // 用计数器而非「每次都清」，避免清理本身成为新的性能负担。
    this._aiRunsWrites = (this._aiRunsWrites || 0) + 1;
    if (this._aiRunsWrites >= AI_RUNS_PRUNE_EVERY_WRITES) {
      this._aiRunsWrites = 0;
      this.pruneAiWorkflowRuns();
    }

    return row;
  }

  /**
   * 【N2】清理超过保留期的 aiWorkflowRuns 记录。
   *
   * 判定依据是 dateKey（'YYYY-MM-DD'）而非 at 时间戳 —— 因为 dateKey 是
   * 业务日期（本地时区），去掉重时用的也是它，两者口径必须一致。
   *
   * 安全性：即使清理逻辑出错，最坏后果是「旧记录被删」，
   * 不影响当天去重（当天记录必然在保留期内）。因此不需要 dry-run。
   *
   * @returns {number} 删除的条数
   */
  pruneAiWorkflowRuns() {
    if (!Array.isArray(this.d.aiWorkflowRuns) || this.d.aiWorkflowRuns.length === 0) return 0;

    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - AI_RUNS_RETENTION_DAYS);
    const p = (n) => String(n).padStart(2, '0');
    const cutoffKey = `${cutoff.getFullYear()}-${p(cutoff.getMonth() + 1)}-${p(cutoff.getDate())}`;

    const before = this.d.aiWorkflowRuns.length;
    // 保留 dateKey >= cutoffKey 的记录；dateKey 缺失或非法的保守保留（宁可多留不误删）
    this.d.aiWorkflowRuns = this.d.aiWorkflowRuns.filter((r) => {
      if (!r || !r.dateKey) return true;
      const k = String(r.dateKey);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) return true;
      return k >= cutoffKey;   // 字符串比较对 YYYY-MM-DD 等价于日期比较
    });
    const removed = before - this.d.aiWorkflowRuns.length;
    return removed;
  }

  /**
   * 工作流 A · 08:30 推送周计划
   *
   * @param {object} [opts]
   * @param {string} [opts.groupCode]  只跑某组；不传则跑全部组
   * @param {string} [opts.today]      'YYYY-MM-DD'，默认 this.now() 的日期
   * @param {boolean} [opts.force]     忽略同日去重
   * @returns {{dateKey:string, total:number, pushed:number, skipped:number, failed:number, details:object[]}}
   */
  runDailyPlanPush(opts = {}) {
    const { parseWeeklyMeetingPlan, buildWeeklyPlanChart, buildMaterialArrivalChart,
      buildCoordinationNotes, DEFAULT_PUSH_SEATS } = AI_DOC_WORKFLOW;

    const nowIso = this.now();
    // 【M4 · 业务日兜底】与 server 调度器 dateKey / isDue / recordDailyAuto 同源，
    //   手动端点不带 date 时不能再落 UTC 切片，否则 UTC+8 00:00–08:00 会把
    //   当天的工作流记到前一天（与消息侧 localDateOnly 分家）。
    // 【R7 · 显式非法 date】仅当 opts.today 显式传入才校验格式；非法值由
    //   resolveWorkflowDateKey 抛 INVALID_DATE，不静默回落本地日、不写 aiWorkflowRuns。
    //   未传（undefined）仍走 localDateOnly 兜底，调度器的合法 dateKey 不受影响。
    const dateKey = resolveWorkflowDateKey(opts, nowIso);
    const kind = 'daily_push';
    const summary = { dateKey, total: 0, pushed: 0, skipped: 0, failed: 0, details: [] };

    const groups = opts.groupCode
      ? [{ code: String(opts.groupCode) }]
      : (Array.isArray(this.d.groups) ? this.d.groups : []).map((g) => ({ code: String(g.code) }));

    for (const g of groups) {
      summary.total += 1;
      const groupCode = g.code;
      try {
        // D-S5：停组 / 已归档 / 已封存 → 跳过，不推送。放在幂等检查之前：
        // 「今日已推送」是「已经做过」的结算，而停组/封存是「不该做」，两者不能混报。
        // 跳过**不写** aiWorkflowRuns —— 停组解冻后组应恢复推送，若记成 ok:true
        // 会被同日去重永久挡掉，停组一天则该组当天再也不会收到推送。
        const guard = this.aiWorkflowGuard(groupCode);
        if (guard.skipped) {
          summary.skipped += 1;
          summary.details.push({ groupCode, status: 'skipped', reason: guard.reason });
          continue;
        }
        if (!opts.force) {
          const done = this.findWorkflowRun({ groupCode, kind, dateKey });
          if (done) {
            summary.skipped += 1;
            summary.details.push({ groupCode, status: 'skipped', reason: '今日已推送' });
            continue;
          }
        }

        const ctxData = this.aiWorkflowContext(groupCode);
        if (!ctxData.dm) {
          summary.failed += 1;
          const row = this.recordWorkflowRun({ groupCode, kind, dateKey, ok: false, error: '该组无席位记录' });
          summary.details.push({ groupCode, status: 'failed', reason: '该组无席位记录', runId: row.id });
          continue;
        }

        // 解析例会协定 → 两张图表 → 文字提示
        const plan = parseWeeklyMeetingPlan({
          groupCode, messages: ctxData.messages, dm: ctxData.dm, today: dateKey,
        });
        const weekly = buildWeeklyPlanChart({ plan, today: dateKey, amberWindowDays: amberWindowDaysOf(this) });
        const material = buildMaterialArrivalChart({ plan, today: dateKey, amberWindowDays: amberWindowDaysOf(this) });
        const notes = buildCoordinationNotes({ weeklyChart: weekly, materialChart: material });

        // 组装推送正文
        const lines = [];
        lines.push(`【AI 资料员 · 周计划提醒】${dateKey}`);
        lines.push(`计划周：${weekly.weekStart} ~ ${weekly.weekEnd}（例会日 ${plan.meetingDate || '未定'}）`);
        lines.push('');
        lines.push(`一、施工计划（共 ${weekly.summary.total} 项，今日 ${weekly.summary.today} 项）`);
        if (weekly.rows.length === 0) {
          lines.push('  本周例会尚未协定施工计划。');
        } else {
          for (const r of weekly.rows) {
            lines.push(`  · ${r.trade}｜${r.task}｜${r.startDate}~${r.endDate}｜${lightLabel(r.light)}`);
          }
        }
        lines.push('');
        lines.push(`二、材料到场计划（共 ${material.summary.total} 项，今日到场 ${material.summary.today} 项）`);
        if (material.rows.length === 0) {
          lines.push('  暂无材料到场安排。');
        } else {
          for (const r of material.rows) {
            lines.push(`  · ${r.trade}｜${r.task}｜到场日 ${r.materialDay}（提前 ${r.leadDays} 天）｜${lightLabel(r.light)}`);
          }
        }
        lines.push('');
        lines.push('三、需协调相关方');
        for (const n of notes) lines.push(`  · ${n}`);
        if (plan.unparsed.length) {
          lines.push('');
          lines.push(`四、待人工复核（${plan.unparsed.length} 行格式不符）`);
          for (const u of plan.unparsed.slice(0, 5)) lines.push(`  · ${u.by}: ${u.line}（${u.reason}）`);
        }
        const content = lines.join('\n');

        // 收集收件人（按 DEFAULT_PUSH_SEATS 展开）
        const recipients = new Set();
        // 【N1】同时记录「哪些席位是空的」。
        // 原实现只收集非空座位，事后无法区分「该组本来就只有 2 个收件人」
        // 与「另外 2 个席位缺失了」—— 这两种情况对运维的意义完全不同。
        const emptySeats = [];
        for (const seat of DEFAULT_PUSH_SEATS) {
          const v = ctxData.dm[seat];
          let added = 0;
          if (Array.isArray(v)) for (const id of v) { if (id) { recipients.add(String(id)); added += 1; } }
          else if (v) { recipients.add(String(v)); added += 1; }
          if (added === 0) emptySeats.push(seat);
        }

        let sent = 0;
        const sentTo = [];
        for (const to of recipients) {
          if (!to) continue;
          const pushed = this.aiPushMessage({ groupCode, toUserId: to, content, title: `周计划提醒 ${dateKey}` });
          // D-S5：被 aiPushMessage 拦下（停组/封存/非本组成员）的不计成功。
          // 此处 sent 是「实际推送数」，只统计真发出去的，避免把被挡的收件人算成绩效。
          if (!pushed) continue;
          sent += 1;
          if (sentTo.length < 8) sentTo.push(this.userNameOf(to) || to);
        }

        // 【P0 修复：零收件人不得记为成功】
        // 原实现无论 sent 是多少都记 ok:true。若该组 5 个席位全为空，
        // 收件循环一次不执行（sent=0），却仍被标记为「今日已推送」，
        // 导致该组当天被永久跳过、实际一条都没发出，且无法自动重试。
        // 席位为空属于配置缺失，与「网络抖动」不同 —— 后者会抛异常走 catch，
        // 前者静默通过，是更危险的一类失败。
        if (sent === 0) {
          summary.failed += 1;
          const row = this.recordWorkflowRun({
            groupCode, kind, dateKey, ok: false,
            error: '该组无可推送的收件人（席位为空）',
            detail: {
              recipients: 0,
              seatKeys: DEFAULT_PUSH_SEATS.join(','),
              planItems: weekly.summary.total,
            },
          });
          summary.details.push({
            groupCode, status: 'failed', reason: '该组无可推送的收件人（席位为空）', runId: row.id,
          });
          continue;
        }

        const row = this.recordWorkflowRun({
          groupCode, kind, dateKey, ok: true,
          detail: {
            recipients: sent, sentTo,
            // 【N1】空席位清单。非空表示「部分成功」——有人没收到，但已收到的不重复推。
            // 为什么不把部分成功记成 ok:false：findWorkflowRun 只认 ok===true，
            // 记 false 会导致下一分钟重试，把已收到的人再推一遍。
            // 重复推送比漏发更扰民，且漏发可从 emptySeats 里发现并人工补发。
            emptySeats,
            partial: emptySeats.length > 0,
            planItems: weekly.summary.total,
            materialItems: material.summary.total,
            coordination: notes.length,
            unparsed: plan.unparsed.length,
            contributors: plan.contributors,
          },
        });

        summary.pushed += 1;
        summary.details.push({
          groupCode, status: 'pushed', recipients: sent,
          emptySeats, partial: emptySeats.length > 0,
          planItems: weekly.summary.total, runId: row.id,
        });
      } catch (e) {
        summary.failed += 1;
        const row = this.recordWorkflowRun({
          groupCode, kind, dateKey, ok: false, error: e && e.message ? e.message : String(e),
        });
        summary.details.push({ groupCode, status: 'failed', reason: String(e && e.message), runId: row.id });
      }
    }

    this.flush();
    return summary;
  }

  /**
   * 工作流 B · 18:30 汇总当日交流内容并归档
   *
   * @param {object} [opts]
   * @param {string} [opts.groupCode]
   * @param {string} [opts.today]
   * @param {boolean} [opts.force]
   * @returns {{dateKey:string, total:number, archived:number, skipped:number, empty:number, failed:number, details:object[]}}
   */
  runDailyArchive(opts = {}) {
    const { summarizeDailyWindow } = AI_DOC_WORKFLOW;
    const nowIso = this.now();
    // 【M4 · 业务日兜底】手动端点 /api/v2/ai/workflow/archive 不带 date 时走这里；
    //   必须与 summarizeDailyWindow 的消息过滤同用本地业务日，否则 UTC+8
    //   00:00–08:00 会建前一天日档、漏掉当日早班消息。
    // 【R7 · 显式非法 date】与 runDailyPlanPush 共用 resolveWorkflowDateKey；
    //   校验放在组内 try/catch 之外，非法值不得落到「失败组」执行记录里。
    const dateKey = resolveWorkflowDateKey(opts, nowIso);
    const kind = 'daily_archive';
    const summary = { dateKey, total: 0, archived: 0, skipped: 0, empty: 0, failed: 0, details: [] };

    const groups = opts.groupCode
      ? [{ code: String(opts.groupCode) }]
      : (Array.isArray(this.d.groups) ? this.d.groups : []).map((g) => ({ code: String(g.code) }));

    for (const g of groups) {
      summary.total += 1;
      const groupCode = g.code;
      try {
        // D-S5：停组 / 已归档 / 已封存 → 跳过，不归档（与 runDailyPlanPush 同口径）。
        const guard = this.aiWorkflowGuard(groupCode);
        if (guard.skipped) {
          summary.skipped += 1;
          summary.details.push({ groupCode, status: 'skipped', reason: guard.reason });
          continue;
        }
        if (!opts.force) {
          const done = this.findWorkflowRun({ groupCode, kind, dateKey });
          if (done) {
            summary.skipped += 1;
            summary.details.push({ groupCode, status: 'skipped', reason: '今日已归档' });
            continue;
          }
        }

        const ctxData = this.aiWorkflowContext(groupCode);
        const sum = summarizeDailyWindow({
          groupCode, day: dateKey,
          messages: ctxData.messages, attachments: ctxData.attachments,
        });

        // 【空日也记一条】否则「今天没人说话」会被误判为「任务没跑」
        if (sum.isEmpty) {
          this.recordWorkflowRun({
            groupCode, kind, dateKey, ok: true,
            detail: { empty: true, messageCount: 0, photoCount: 0 },
          });
          summary.empty += 1;
          summary.details.push({ groupCode, status: 'empty', reason: '当日交流窗口无内容' });
          continue;
        }

        // 找该组当天的 documents 档案作为归档目标；没有则新建
        // 【M2 · 显式键精确匹配】原写法 title.includes(dateKey) 会被同组任一标题
        //   含该日期的档案劫持（如「施工方案 2026-12-09 版」），相片挂进别人的档案。
        //   新建时写 dailyKey = `${groupCode}|${dateKey}`；无该字段的历史行只允许
        //   与 AI 汇总固定标题精确相等才回退命中（不是 includes）。
        // 【R6 · 归属标记】dailyKey 相等还不够：同组若有人直写数据 / 导入伪造一条
        //   dailyKey 等于目标键的 documents 档案，旧写法会把它选为 target。
        //   显式键分支追加 dailyKeySource 判据；历史行回退分支保持原样（M2-2 不退化）。
        const dailyKey = `${groupCode}|${dateKey}`;
        const legacyTitle = `AI 资料员每日汇总 · ${dateKey}`;
        const legacyAutoNote = `由 AI 资料员于 ${dateKey} 18:30 自动汇总当日交流窗口内容`;
        // 【升级兼容 · 存量自动日档】dailyKeySource 是 9702b3c 才引入的标记，升级前
        //   本流程新建的当日档案只有 dailyKey、无该字段。只认标记会让升级后 force 重跑
        //   （或 aiWorkflowRuns 被裁剪 / 快照不含当日记录）新建第二份同键档案，
        //   day.archiveId 漂移、旧档案变孤儿。故给「无标记」这一类开一条严格收窄的只读判定：
        //   标记必须严格 === undefined（不是 falsy；错误值 / 大小写 / 空格 / 数字 /
        //   对象 / 数组 / null 等变体一律不得命中），且 title / note / version /
        //   typeLabel 全等于下面新建 target 时服务端写入的固定值。只用 title 不够 ——
        //   伪造行也可能顶着固定标题。判据只读：不回填、不做惰性迁移、不改存量档案字段。
        const isPreUpgradeAutoArchive = (a) => a.dailyKeySource === undefined
          && a.title === legacyTitle
          && a.note === legacyAutoNote
          && a.version === 'V1.0'
          && a.typeLabel === '工程资料';
        const archives = Array.isArray(this.d.archives) ? this.d.archives : [];
        let target = archives.find((a) => a && String(a.projectId) === groupCode
          && a.type === 'documents' && !a.deletedAt
          && ((a.dailyKey === dailyKey && (
            a.dailyKeySource === AI_DOC_DAILY_KEY_SOURCE || isPreUpgradeAutoArchive(a)))
            || (!a.dailyKey && String(a.title || '') === legacyTitle)));

        const aiDocId = (() => {
          const ids = ctxData.dm && Array.isArray(ctxData.dm.aiDocIds) ? ctxData.dm.aiDocIds : [];
          return ids.length ? String(ids[0]) : null;
        })();

        if (!target) {
          target = {
            id: this.newV2Id('arc'),
            projectId: groupCode,
            type: 'documents',
            typeLabel: '工程资料',
            title: legacyTitle,
            dailyKey,
            dailyKeySource: AI_DOC_DAILY_KEY_SOURCE,
            version: 'V1.0',
            status: 'DRAFT',
            fileIds: [],
            note: legacyAutoNote,
            createdBy: aiDocId,
            createdAt: this.now(),
            updatedAt: this.now(),
            deletedAt: null,
            traceId: this.traceId,
          };
          if (!Array.isArray(this.d.archives)) this.d.archives = [];
          this.d.archives.push(target);
          // fileVisible 用 idx.archivesById.get(refId) 判可见性；新档案必须同步进索引，
          // 否则下面挂的相片仍会被判 404（原 Array.isArray 分支对 Map 索引恒不生效）。
          if (this.idx && this.idx.archivesById instanceof Map) this.idx.archivesById.set(String(target.id), target);
          else if (this.idx && Array.isArray(this.idx.archivesById)) this.idx.archivesById.push(target);
        }

        // 相片挂到档案
        const ids = new Set(Array.isArray(target.fileIds) ? target.fileIds : []);
        for (const fid of sum.photoFileIds) ids.add(fid);
        target.fileIds = [...ids];
        target.updatedAt = this.now();
        // 【M3 · 附件归属同步】与 POST /api/archives/:id/files 同一写法：
        //   fileVisible 对 refType==='archives' 返回 canArchive(p.role, arc.type)，
        //   而相片在私信里发出时是 directMessages（仅收发双方可见）。不改 refType
        //   就是「档案里看得到条目、/api/files/{id} 却 404」。找不到的 fid 跳过，
        //   不抛错打断归档。
        for (const fid of sum.photoFileIds) {
          const att = this.idx.attachmentsById.get(String(fid));
          if (att) { att.refType = 'archives'; att.refId = target.id; }
        }

        // 把汇总文字写成当日 dailyArchives 行（复用既有集合，不另建）
        // 【M1 · 同项目同日仅 1 条】原实现无条件 push，force 重跑 / 写路径已自动
        //   收口过一次都会写出第二行，破坏 engine.js 显式归档端点的 DAILY_ARCHIVE_EXISTS
        //   硬不变量，且行上缺计数字段。这里按 (projectId, date) 查重后幂等合并。
        //   不改用 recordDailyAuto：那会新增落盘 / backupJobs / DAILY_ARCHIVE 审计，
        //   属于行为变化，超出「资料完整性修复」范围。texts 保持既有字符串数组形状
        //   （['业主：…']），不改成 {content, at}[] 以免破坏消费方。
        if (!Array.isArray(this.d.dailyArchives)) this.d.dailyArchives = [];
        const textLines = sum.texts.map((t) => `${t.by}：${t.content}`);
        let day = this.d.dailyArchives.find((x) => x && x.projectId === groupCode && x.date === dateKey);
        if (!day) {
          day = {
            id: this.newV2Id('day'),
            projectId: groupCode,
            date: dateKey,
            texts: [],
            photoFileIds: [],
            textCount: 0,
            photoCount: 0,
            diskKey: null,          // AI 汇总不真实落盘，显式留空
            backupRef: null,
            createdAt: this.now(),
            traceId: this.traceId,
          };
          this.d.dailyArchives.push(day);
        }
        if (!Array.isArray(day.texts)) day.texts = [];
        if (!Array.isArray(day.photoFileIds)) day.photoFileIds = [];
        // 已存在行可能是写路径收口产出的 {content, at}[]；按原形状追加，不混形状。
        const objectTexts = day.texts.length > 0 && typeof day.texts[0] !== 'string';
        const seenTexts = new Set(day.texts.map((t) => String(typeof t === 'string' ? t : (t && t.content) || '')));
        for (const line of textLines) {
          if (seenTexts.has(line)) continue;
          day.texts.push(objectTexts ? { content: line, at: this.now() } : line);
          seenTexts.add(line);
        }
        const seenPhotos = new Set(day.photoFileIds.map(String));
        for (const fid of sum.photoFileIds) {
          const key = String(fid);
          if (seenPhotos.has(key)) continue;
          day.photoFileIds.push(key);
          seenPhotos.add(key);
        }
        day.textCount = day.texts.length;
        day.photoCount = day.photoFileIds.length;
        day.archiveId = target.id;
        day.source = 'AI_DOC_AUTO';
        day.updatedAt = this.now();

        const row = this.recordWorkflowRun({
          groupCode, kind, dateKey, ok: true,
          detail: {
            archiveId: target.id,
            messageCount: sum.messageCount,
            photoCount: sum.photoCount,
            textCount: sum.textCount,
            missingAttachments: sum.missingAttachments.length,
            // 【S3 · 校验接线（2026-12-19）】归档后跑一次「只读信息校验」，把 issues 记进执行记录。
            //   原 validate 只有 GET 端点（要登录、要带 projectId 手动查）；工作流自动归档时
            //   没人去查 = 校验能力「存在但没生效」。这里把它接到归档流程：每次自动归档顺带
            //   体检本组档案（按 groupCode 过滤 activeArchives，不外泄别组标题），问题随执行记录留痕，不阻断归档、不改库（只读纯函数）。
            //   放在 recordWorkflowRun 之前，值随 run 记录落盘，前端/运维可从 aiWorkflowRuns 读到。
            validation: (() => {
              try {
                const v = AIDocAssist.validateDocs(this.activeArchives().filter((x) => String(x && x.projectId) === groupCode));
                return { ok: v.ok, checked: v.checked, issueCount: v.issues.length, issues: v.issues.slice(0, 20) };
              } catch (e) {
                return { ok: null, checked: 0, issueCount: 0, issues: [], error: String(e && e.message) };
              }
            })(),
          },
        });

        summary.archived += 1;
        summary.details.push({
          groupCode, status: 'archived',
          photoCount: sum.photoCount, textCount: sum.textCount,
          archiveId: target.id, runId: row.id,
        });
      } catch (e) {
        summary.failed += 1;
        const row = this.recordWorkflowRun({
          groupCode, kind, dateKey, ok: false, error: e && e.message ? e.message : String(e),
        });
        summary.details.push({ groupCode, status: 'failed', reason: String(e && e.message), runId: row.id });
      }
    }

    this.flush();
    return summary;
  }

  /** 取某组最近的执行记录（供前端展示） */
  listWorkflowRuns({ groupCode, kind, limit } = {}) {
    let rows = Array.isArray(this.d.aiWorkflowRuns) ? this.d.aiWorkflowRuns.slice() : [];
    if (groupCode) rows = rows.filter((x) => x && String(x.groupCode) === String(groupCode));
    if (kind) rows = rows.filter((x) => x && x.kind === kind);
    const n = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 50;
    return rows.slice(-n).reverse();
  }

  assertSingleInstance(opts = {}) {
    const ttl = Number.isFinite(opts.instanceTtlMs) && opts.instanceTtlMs > 0
      ? opts.instanceTtlMs : 90 * 1000;
    const selfId = opts.instanceId
      || `inst-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

    // 标记放在 meta（非数组集合），由 CloudStore 按 metaUpserts 单值写回；
    // 文件模式（JsonStore）下 meta 同样可存，行为一致。
    const KEY = '_instanceLease';
    const prev = this.d[KEY];
    const nowMs = Date.parse(this.now());

    let single = true;
    let otherInstanceId = null;
    let reason = '可用：本进程认领实例租约';

    if (prev && prev.instanceId && prev.instanceId !== selfId) {
      const beatMs = Date.parse(prev.heartbeatAt);
      const fresh = Number.isFinite(beatMs) && (nowMs - beatMs) < ttl;
      // 同机旧进程：PID 已不存在 = 上一个实例已退出，不算多实例
      const sameHostStalePid = prev.host === HOST_NAME
        && Number.isFinite(Number(prev.pid))
        && !isPidAlive(Number(prev.pid));
      if (fresh && !sameHostStalePid && this.store && typeof this.store.flush === 'function') {
        // 【仅云端模式告警】文件模式（测试/单机）下同一 dataDir 被多个引擎实例
        // 加载是测试常态（helpers 每个用例造一个），告警只会变成噪音。
        single = false;
        otherInstanceId = String(prev.instanceId);
        reason = `检测到另一实例 ${otherInstanceId} 心跳有效（${Math.round((nowMs - beatMs) / 1000)}s 前），当前为多实例并存`;
      }
    }

    this.d[KEY] = {
      instanceId: selfId,
      heartbeatAt: new Date(nowMs).toISOString(),
      // 记下 pid 与主机名，供下一个进程判断「同机旧进程是否还活着」
      pid: process.pid,
      host: HOST_NAME,
    };
    if (this.store && typeof this.store.flush === 'function') this.flush();

    return { single, otherInstanceId, reason };
  }

  clearLoginFailures(u) {
    if (!u) return;
    if (u.loginFailCount || u.loginLockedUntil || u.loginLockedAt) {
      u.loginFailCount = 0;
      u.loginLockedUntil = null;
      u.loginLockedAt = null;
    }
  }

  principal(ctx) {
    // X-05：网关可能剥离 Authorization，故按 Bearer / X-Session-Token / … 依次匹配会话
    for (const token of tokenCandidates(ctx.headers)) {
      const s = this.d.sessions[token];
      if (!s || s.expiresAt < this.now()) continue;
      // X-02：users 未命中时回退 groupAccounts（账号池）；会话过期 / status!=='APPROVED' 判定不变
      let u = this.d.users.find((x) => x.id === s.userId);
      if (!u && Array.isArray(this.d.groupAccounts)) u = this.d.groupAccounts.find((x) => x.id === s.userId);
      if (!u || u.status !== 'APPROVED') continue;
      return {
        userId: u.id, name: u.name, role: u.role, username: u.username,
        projectIds: Array.isArray(u.projectIds) ? u.projectIds : [],
        groupIds: Array.isArray(u.groupIds) ? u.groupIds : (this.idx ? this.groupIdsFor(u.id) : []),
        token,
      };
    }
    return null;
  }

  visibleProjects(p) {
    if (!p) return [];
    if (p.role === 'ADMIN') return this.d.projects.map((x) => x.id);
    return this.d.projects.filter((x) => p.projectIds.includes(x.id)).map((x) => x.id);
  }

  scoped(resource, p, query = {}) {
    const allowed = this.visibleProjects(p);
    let rows = this.d[resource] || [];
    if (resource === 'projects') rows = rows.filter((x) => allowed.includes(x.id));
    else if (resource === 'customers') {
      const cids = this.d.projects.filter((x) => allowed.includes(x.id)).map((x) => x.customerId);
      rows = rows.filter((x) => cids.includes(x.id));
    } else rows = rows.filter((x) => allowed.includes(x.projectId));
    if (query.projectId) rows = rows.filter((x) => (x.projectId || x.id) === query.projectId);
    if (query.status) rows = rows.filter((x) => x.status === query.status);
    if (query.q) {
      const q = String(query.q).toLowerCase();
      rows = rows.filter((x) => JSON.stringify(x).toLowerCase().includes(q));
    }
    return rows.map((x) => shapeRecord(resource, x, p.role));
  }

  request({ method = 'GET', path: urlPath = '/', query = {}, body = {}, headers = {} } = {}) {
    const traceId = `tr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const ctx = {
      method: String(method).toUpperCase(), path: urlPath, query, body: body || {}, headers,
      p: null, traceId,
      ok: (data, extra = {}) => ({ status: 200, body: { ok: true, data, traceId, ...extra } }),
      // extra 为可选附加数据（如锁定剩余秒数）。
      // 默认空对象 —— 现有 311 个 3 参调用行为完全不变。
      fail: (status, errCode, message, extra = {}) => ({
        status, body: { ok: false, errCode, message, traceId, ...extra },
      }),
    };
    ctx.p = this.principal(ctx);

    const idemRaw = ctx.headers['idempotency-key'] || ctx.headers['Idempotency-Key'];
    // F4-b 录制开关：命中 IDEMPOTENCY_NO_STORE_PATHS 的路径整段不参与幂等 —— 不查既有条目
    // （不做重放短路）、不写新条目。路径比对先去掉查询串，避免 `?x=1` 这类尾巴把开关绕过去。
    // 理由见 IDEMPOTENCY_NO_STORE_PATHS 常量注释：确定性纯函数 + 不写流水 → 缓存无收益。
    const idemPath = String(ctx.path || '').split('?')[0];
    const idemKey = idemRaw && !IDEMPOTENCY_NO_STORE_PATHS.includes(idemPath) ? idemRaw : null;
    if (idemKey && ctx.method !== 'GET' && this.idempotency.has(idemKey)) {
      const stored = this.idempotency.get(idemKey);
      return { status: stored.status, body: { ...stored.body, idempotencyReplay: true, traceId } };
    }

    let result;
    try {
      result = this.route(ctx);
    } catch (e) {
      result = this.failFromException(ctx, e);
    }
    // 【受控异步通道（默认关）】只有宿主显式声明 runner / generator 是异步的
    // （setTakeoffRunner(fn,{async:true}) / setAiItemGenerator(fn,{async:true})）时，
    // 那两个端点才会交回 Promise —— 这里把它收成「Promise<result>」返回给调用方 await。
    // 同步路径（其余全部端点 + 未声明异步的两个端点）result 仍是普通对象，**原样同步返回**，
    // 既有 311 处同步 `engine.request(...)` 调用一字不用改。
    if (result && typeof result.then === 'function') {
      return Promise.resolve(result).then(
        (r) => this.finishRequestResult(ctx, idemKey, r),
        (e) => this.finishRequestResult(ctx, idemKey, this.failFromException(ctx, e)),
      );
    }
    return this.finishRequestResult(ctx, idemKey, result);
  }

  /**
   * 请求处理失败（同步抛出 / 异步 reject）→ 统一的失败响应（private）。
   * AUDIT_WRITE_FAILED 按 fail-closed 422，其余 500 INTERNAL_ERROR（口径与改前一致）。
   *
   * @param {object} ctx 请求上下文
   * @param {*} e 抛出的异常
   * @returns {{status:number, body:object}}
   */
  failFromException(ctx, e) {
    if (e && e.code === 'AUDIT_WRITE_FAILED') return ctx.fail(422, 'AUDIT_WRITE_FAILED', '审计写入失败，按 fail-closed 拒绝本次操作');
    return ctx.fail(500, 'INTERNAL_ERROR', e && e.message ? e.message : '内部错误');
  }

  /**
   * 请求的收尾（private）：幂等录制 + 返回响应（同步与异步通道共用同一份）。
   *
   * @param {object} ctx 请求上下文
   * @param {string|null} idemKey 幂等键（未带 / 命中 NO_STORE 路径 → null）
   * @param {{status:number, body:object}} result 端点响应
   * @returns {{status:number, body:object}}
   */
  finishRequestResult(ctx, idemKey, result) {
    if (idemKey && ctx.method !== 'GET' && result.status < 400) {
      // F4-a 容量上限：写入前若已达上限，按 FIFO 淘汰**最早插入**的键（Map 保持插入序）。
      // 已存在的键走不到这里（上面已重放短路），故 `!has()` 只是让「替换已有键」不会误淘汰别人。
      if (!this.idempotency.has(idemKey) && this.idempotency.size >= IDEMPOTENCY_MAX) {
        const oldest = this.idempotency.keys().next().value;
        if (oldest !== undefined) this.idempotency.delete(oldest);
      }
      this.idempotency.set(idemKey, clone(result));
    }
    return result;
  }

  requireAuth(ctx, resource, action) {
    if (!ctx.p) return ctx.fail(401, 'AUTH_REQUIRED', '请先登录');
    if (!can(ctx.p.role, resource, action)) return ctx.fail(403, 'PERMISSION_DENIED', `角色 ${ROLE_LABELS[ctx.p.role]} 无权执行该操作`);
    return null;
  }

  // ---------------- 定向私信辅助（EP-18~23，D-08 严格隔离） ----------------
  dmInbox(ctx, box, query, projectId) {
    const me = ctx.p.userId;
    let rows = (this.d.directMessages || []).filter((x) => (box === 'sent' ? x.from === me : x.to === me));
    if (projectId) rows = rows.filter((x) => x.projectId === projectId);
    // 检索落在可见集合之后（防越权枚举）
    if (query.q) { const q = String(query.q).toLowerCase(); rows = rows.filter((x) => JSON.stringify(x).toLowerCase().includes(q)); }
    if (query.unreadOnly === 'true' || query.unreadOnly === true) rows = rows.filter((x) => !x.readAt);
    const { page, size } = this.pageArgs(query, 20, 100);
    const unreadCount = (this.d.directMessages || []).filter((x) => x.to === me && !x.readAt).length;
    const items = rows.slice((page - 1) * size, page * size)
      .map((x) => this.shapeV2('directMessages', x, ctx.p.role)).filter(Boolean);
    // ADMIN 无例外：结果集恒为 from===me || to===me
    return ctx.ok({ items, total: rows.length, page, size, unreadCount, box });
  }

  dmSend(ctx, spec) {
    const projectId = String(spec.projectId || '');
    const toUserId = String(spec.toUserId || '');
    const content = String(spec.content || '');
    if (!projectId) return ctx.fail(400, 'SCOPE_REQUIRED', '定向私信必须携带 projectId 上下文');
    if (!toUserId) return ctx.fail(400, 'TOUSER_REQUIRED', '定向私信缺少 toUserId');
    if (!content.trim()) return ctx.fail(400, 'MISSING_FIELD', '缺少 content');
    // 判定链七步（发起者/收件人同组指定成员、单向、ADMIN 不豁免）
    const a = this.authorizeV2(ctx, { projectId, toUserId, needDesignatedMember: true });
    if (a) return a;
    const target = this.idx.accountsById.get(toUserId) || this.idx.usersById.get(toUserId);
    const attachmentIds = Array.isArray(spec.attachmentIds) ? spec.attachmentIds.map(String) : [];
    const dm = {
      id: this.newV2Id('dm'), from: ctx.p.userId, to: toUserId,
      fromName: ctx.p.name, toName: target ? target.name : toUserId,
      projectId, content: maskSensitive(content), attachmentIds,
      createdAt: this.now(), readAt: null, traceId: ctx.traceId,
    };
    if (!Array.isArray(this.d.directMessages)) this.d.directMessages = [];
    this.d.directMessages.push(dm); // 物理隔离：绝不写入 v1 messages
    for (const fid of attachmentIds) {
      const att = this.idx.attachmentsById.get(fid);
      if (att) { att.refType = 'directMessages'; att.refId = dm.id; }
    }
    const ntf = {
      id: this.newV2Id('ntf'), toUserId, type: 'MESSAGE', title: '新定向消息',
      body: maskSensitive(content).slice(0, 100), fromUserId: ctx.p.userId, projectId,
      refId: dm.id, flash: true, ring: true, createdAt: this.now(), consumedAt: null, traceId: ctx.traceId,
    };
    if (!Array.isArray(this.d.notifications)) this.d.notifications = [];
    this.d.notifications.push(ntf);
    // 当日文字/照片归档（覆盖率 100%，按 projectId 分类）
    const photos = attachmentIds.filter((fid) => {
      const att = this.idx.attachmentsById.get(fid);
      return att && (att.category === 'PHOTO' || att.category === 'DAILY');
    });
    this.recordDailyAuto({ projectId, texts: [{ content, at: dm.createdAt }], photoFileIds: photos, trigger: 'MESSAGE' }, ctx);
    // 审计只留元数据（内容脱敏）
    this.audit('DM_SEND', ctx.p, projectId, `定向私信 ${dm.id} ${ctx.p.userId} → ${toUserId} / ${attachmentIds.length} 附件`);
    this.flush();
    this.buildRuntimeIndex();
    return ctx.ok({ item: this.shapeV2('directMessages', dm, ctx.p.role), mode: 'direct', notificationId: ntf.id });
  }

  dmOne(ctx, id) {
    const dm = this.idx.dmById.get(String(id));
    const me = ctx.p.userId;
    // 越权读单条一律 404 NOT_FOUND，不泄露存在性；ADMIN 无例外
    if (!dm || (dm.from !== me && dm.to !== me)) return ctx.fail(404, 'NOT_FOUND', '记录不存在');
    this.audit('DM_READ', ctx.p, dm.projectId, `读取定向私信 ${id}`);
    this.flush();
    return ctx.ok({ item: this.shapeV2('directMessages', dm, ctx.p.role) });
  }

  // ---------------------------------------------------------------------------
  // v2 合同补充端点（屏 19 / 35 · 36 / 38 · 39 / 47）
  //
  // 三条端点读写的是同一批 flow.js contracts 记录，但**都不是 sign 的别名**：
  //   GET  /api/v2/contracts/{id}/readonly   只读档案视图，downloadable 恒 false
  //   POST /api/v2/contracts/{id}/signature  逐方签署登记（sign = 整份一次性标记已签）
  //   POST /api/v2/contracts/{id}/unlock     联系信息分级解锁（R2：合同生效后才可解锁）
  //
  // 口径复用（不新造）：
  //   · 类型级 ACL = canArchive / canWriteArchive（经 authorizeV2 spec.type 判定，与 54 格同源）
  //   · 组成员 = designatedIds（全平台唯一成员读取口）
  //   · 脱敏 = maskPhone / maskSensitive（A2：手机号一律脱敏，信封不外泄）
  // ---------------------------------------------------------------------------

  /** 合同对外的轻量投影（readonly / unlock 共用；不含 traceId / quoteId 等内部字段） */
  contractV2View(c) {
    const nameOf = (uid) => {
      const acc = this.idx.accountsById.get(String(uid)) || this.idx.usersById.get(String(uid));
      return acc ? acc.name : null;
    };
    return {
      id: c.id, type: c.type, typeLabel: ARCHIVE_LABELS[c.type] || c.type,
      title: c.title, amount: c.amount == null ? null : c.amount, status: c.status,
      signedAt: c.signedAt || null, signerName: c.signerName || null,
      partyNames: (Array.isArray(c.partyUserIds) ? c.partyUserIds : []).map(nameOf).filter(Boolean),
      createdBy: c.createdBy, createdAt: c.createdAt,
    };
  }

  /**
   * 应签方推导（signature 端点用）。
   *
   * 【为什么按「席位角色」而不按「人」】本组通常有 2 名 SUPPLIER 席位
   * （seed：supplierIds 两人）。若要求每个人都签，1 份材料合同就要凑 4 个签名，
   * 与「业主签 OWNER、供应商签 SUPPLIER」的业务口径不符。故粒度 = 角色，
   * 同一角色重复登记由 SIGNATURE_DUPLICATED 挡住。
   *
   * 【简化说明】partyUserIds 只用于「补充应签角色」，不用于反推具体是哪一位供应商；
   * 要精确到人需要 contract 记录新增 signerUserIds 字段，本期不做。
   * 另外只接纳 SIGNER_ROLES 白名单内的席位角色 —— 否则 partyUserIds 里若混进 DESIGN /
   * SUPERVISOR / AI 席位，会出现「永远凑不齐」的死合同（他们无该类档案写权限，签不了）。
   */
  contractRequiredSignRoles(c) {
    const BY_TYPE = { material_contract: ['OWNER', 'SUPPLIER'], labor_agreement: ['OWNER', 'CONTRACTOR'] };
    const roles = new Set(BY_TYPE[c.type] || ['OWNER']);
    const seats = this.designatedIds(c.projectId);
    for (const uid of (Array.isArray(c.partyUserIds) ? c.partyUserIds : [])) {
      const seat = seats.find((x) => x.userId === String(uid));
      if (seat && SIGNER_ROLES.includes(seat.role)) roles.add(seat.role);
    }
    return [...roles];
  }

  /** 该合同当事方的联系信息（仅 level 2 解锁后下发；手机号恒脱敏） */
  contractContacts(c) {
    const seats = this.designatedIds(c.projectId);
    const out = [];
    for (const uid of (Array.isArray(c.partyUserIds) ? c.partyUserIds : [])) {
      const acc = this.idx.accountsById.get(String(uid)) || this.idx.usersById.get(String(uid));
      if (!acc) continue;
      const seat = seats.find((x) => x.userId === String(uid));
      out.push({
        role: (seat && seat.role) || acc.role || '',
        name: acc.name,
        // maskPhone 幂等：种子里的占位串（138****0001）不会被二次改写，明文号则被中间四位替换
        phoneMasked: maskPhone(acc.phone || ''),
      });
    }
    return out;
  }

  contractV2Route(ctx) {
    const { method, path: p, body } = ctx;
    const d = this.d;
    const ok = (data) => ctx.ok(data);
    const fail = (s, code, msg) => ctx.fail(s, code, msg);

    const hit = p.match(/^\/api\/v2\/contracts\/([A-Za-z0-9_-]+)\/(readonly|signature|unlock)$/);
    if (!hit) return null;
    const action = hit[2];
    const need = { readonly: 'GET', signature: 'POST', unlock: 'POST' }[action];
    // 显式 405：48 屏的 data-api 把 readonly 写成了 POST，抓错方法时若不拦会静默 404，
    // 前端只能看到「接口不存在」而查不出是方法写错。这里把坑点直接说出来。
    if (method !== need) return fail(405, 'METHOD_NOT_ALLOWED', `${action} 仅支持 ${need}（不是另一种方法名）`);

    // 实例级 404 先于类型级 403：合同不存在时拿不到 type，无法判定 54 格
    const c = (d.contracts || []).find((x) => x.id === hit[1]);
    if (!c) return fail(404, 'CONTRACT_NOT_FOUND', '合同不存在');
    const projectId = c.projectId;

    /* ---------------- ① 只读档案视图（屏 36 / 39 / 47） ---------------- */
    if (action === 'readonly') {
      // 与 GET /api/flow/contracts?type= 同口径：类型级 ACL 交由 authorizeV2 判（403 PERMISSION_DENIED）
      // 窗口准入（M2）：按合同 type 取窗口（2026-12-07 补）
      const a = this.authorizeV2(ctx, { projectId, type: c.type, action: 'r', allowSealed: false,
        window: WindowACL.windowForArchiveType(c.type), windowAction: 'r' });
      if (a) return a;
      if (ctx.p.role !== 'ADMIN' && !this.isDesignated(projectId, ctx.p.userId)) {
        return fail(403, 'NOT_GROUP_MEMBER', '非本项目组指定成员');
      }
      const files = [];
      for (const fid of (Array.isArray(c.fileIds) ? c.fileIds : [])) {
        const att = this.idx.attachmentsById.get(String(fid));
        if (!att) continue;
        // 【这里刻意不套 fileVisible】
        // fileVisible 的默认规则是「refType 为空时只有上传者与 ADMIN 可见」，那是给
        // 通用附件设计的。套在合同上会出一个荒唐结果：业主打开自己签的合同，
        // 因为正文是供应商上传的，文件列表就是空的 —— 屏 36/39「合同档案只读」直接瘫掉。
        // 合同附件的可见性应当由「能否读这份合同」决定（上一行 authorizeV2 已经判过），
        // 而不是由「谁上传的」决定。
        // 放宽过滤不泄露内容：这里只给元信息（文件名/大小/类型），不给 diskKey、
        // 不给下载通道，且 downloadable 恒 false 已经封死了取内容的路径。
        files.push({
          id: att.id, fileName: maskSensitive(att.fileName || ''), mime: att.mime || '',
          size: Number(att.size) || 0,
          viewable: true,
          // 原稿：只读档案禁止下载、转发、截图。此处恒 false —— 前端据此不画下载按钮，
          // 与 GET /api/files/{id} 的 downloadable:true 是两条不同用途的通道，不可混用。
          downloadable: false,
        });
      }
      // 审计只记 contractId，不记金额（金额属商务域，审计日志按 R1 不做资金线索）
      this.audit('CONTRACT_READONLY_VIEW', ctx.p, c.id, `只读查看合同 ${c.id}`);
      this.flush();
      return ok({
        contract: this.contractV2View(c),
        files,
        readonlyNotice: '只读档案：禁止下载、转发、截图',
        canSign: false, // 只读视图恒为 false；签署走屏 35 / 38
      });
    }

    /* ---------------- ② 逐方签署登记（屏 35 / 38） ---------------- */
    if (action === 'signature') {
      // SIGNER_ROLES 真源在 shared/auth.js（2026-12-23 合并；本文件原两处 const 已删）
      const signerRole = String(body.signerRole || '').toUpperCase();
      if (!SIGNER_ROLES.includes(signerRole)) {
        return fail(400, 'INVALID_SIGNER_ROLE', `signerRole 仅支持 ${SIGNER_ROLES.join(' / ')}`);
      }
      // 类型级「可写」判定：与 sign 同一口径（写 ⊆ 读 / 归口角色）
      // 窗口准入（M2）：按合同 type 取窗口，与 canArchive 同层 AND（2026-12-07 补）
      const a = this.authorizeV2(ctx, { projectId, type: c.type, action: 'w', allowSealed: false,
        window: WindowACL.windowForArchiveType(c.type), windowAction: 'w' });
      if (a) return a;
      if (ctx.p.role !== 'ADMIN') {
        // 席位一致性：业主只能签 OWNER、供应商只能签 SUPPLIER。ADMIN 代为签署时可为任意角色。
        const seat = this.designatedIds(projectId).find((x) => x.userId === ctx.p.userId);
        if (!seat) return fail(403, 'NOT_GROUP_MEMBER', '非本项目组指定成员');
        if (seat.role !== signerRole) {
          return fail(403, 'PERMISSION_DENIED', `签署席位不一致：本组席位为 ${seat.role || '未归类'}，入参 signerRole 为 ${signerRole}`);
        }
      }
      if (c.status === 'SIGNED') return fail(409, 'CONTRACT_ALREADY_SIGNED', '合同已签署完成，不可再登记签署');
      if (!Array.isArray(c.signatures)) c.signatures = [];
      // 幂等键 = signerRole：重复提交同角色一律 409，绝不静默覆盖既有签署时间与签名文件
      if (c.signatures.some((s) => s && s.signerRole === signerRole)) {
        return fail(409, 'SIGNATURE_DUPLICATED', `该合同 ${signerRole} 席位已登记签署，不重复写入`);
      }
      const signatureFileId = body.signatureFileId ? String(body.signatureFileId) : null;
      if (signatureFileId) {
        const att = this.idx.attachmentsById.get(signatureFileId);
        // 不可见 / 不存在统一 404：不泄露他人 fileId 的存在性
        if (!att || !this.fileVisible(att, ctx.p)) return fail(404, 'NOT_FOUND', '签名文件不存在');
      }
      const acc = this.idx.accountsById.get(ctx.p.userId) || this.idx.usersById.get(ctx.p.userId);
      const signature = {
        signerRole, signerUserId: ctx.p.userId,
        signerName: maskSensitive(body.signerName || (acc && acc.name) || ctx.p.name || ''),
        signatureFileId, signedAt: this.now(),
      };
      c.signatures.push(signature);

      const required = this.contractRequiredSignRoles(c);
      const allSigned = required.every((role) => c.signatures.some((s) => s && s.signerRole === role));
      let archiveId = null;
      if (allSigned) {
        // 应签方到齐：整份合同转为已签，并按 sign 的同一段副作用同步写**一条** 9 类档案
        // （不是每方各写一条 —— 一份合同对应一条档案，档案里的 fileIds 是整份的附件集）
        c.status = 'SIGNED'; c.signedAt = this.now();
        archiveId = writeContractSignedEffects(this, ctx, c);
      }
      const pendingRoles = required.filter((r) => !c.signatures.some((s) => s && s.signerRole === r));
      this.audit('CONTRACT_SIGNATURE', ctx.p, c.id,
        `合同 ${c.id} ${signerRole} 席位登记签署${allSigned ? '，应签方到齐已生效' : `（待签 ${pendingRoles.join('/')}）`}`);
      this.flush();
      return ok({ contract: c, signatures: c.signatures, allSigned, requiredSignRoles: required, archiveId });
    }

    /* ---------------- ③ 联系信息分级解锁（屏 19） ---------------- */
    if (action === 'unlock') {
      // 读权限即可（R1：设计/监理对 material_contract / labor_agreement 读矩阵为「无」→ 自动 403）
      // 窗口准入（M2）：按合同 type 取窗口（2026-12-07 补）
      const a = this.authorizeV2(ctx, { projectId, type: c.type, action: 'r', allowSealed: false,
        window: WindowACL.windowForArchiveType(c.type), windowAction: 'r' });
      if (a) return a;
      if (ctx.p.role !== 'ADMIN' && !this.isDesignated(projectId, ctx.p.userId)) {
        return fail(403, 'NOT_GROUP_MEMBER', '非本项目组指定成员');
      }
      const level = Number(body.level);
      // 本期只到 2 级：1 级恒公开（无需解锁），3 级留待后续
      if (level !== 2) return fail(400, 'INVALID_LEVEL', '本期仅支持 level=2（1 级恒公开，无需解锁；3 级留待后续）');
      // 「合约生效后可见」= 必须已签署。与 sign / signature 的置位口径一致
      if (c.status !== 'SIGNED') {
        return fail(409, 'CONTRACT_NOT_EFFECTIVE', '合同未生效（尚未签署完成），二级联系信息不可见');
      }
      if (!Array.isArray(c.unlockedLevels)) c.unlockedLevels = [];
      const already = c.unlockedLevels.some((x) => x && Number(x.level) === level);
      // 幂等：已解锁过不重复写，避免审计与解锁记录随刷新次数膨胀
      if (!already) c.unlockedLevels.push({ level, by: ctx.p.userId, at: this.now() });
      const contacts = this.contractContacts(c);
      // 审计只记合同与级别，不记手机号（脱敏兜底在 audit 内，但不主动写入更安全）
      this.audit('CONTRACT_UNLOCK', ctx.p, c.id, `合同 ${c.id} 解锁 level=${level}${already ? '（重复解锁，幂等返回）' : ''}`);
      this.flush();
      return ok({ contract: this.contractV2View(c), level, contacts });
    }

    return null;
  }

  // ---------------- 屏 22 · AI 智能体中心（名册 + 调用记录） ----------------
  /**
   * 落一条 AI 调用记录。**只允许在「AI 动作成功」时调用**，失败路径一律不进这里。
   *
   * 动作由 spec.action 指定（见 AGENT_CALL_ACTIONS 四类）；不传则按初估记，
   * 这样两处最早的 estimate 调用点不改也能照旧工作。
   *
   * 两个容易走偏的点，改动前先读文件头的三条硬口径：
   *  · `agentId` 传的是**执行者**（本组 aiBudgetIds 席位上的账号），不是 ctx.p.userId。
   *    触发者单独存 triggeredBy / triggeredByRole，两者不可合并。
   *  · 席位空缺时 agentId 传 null：如实记一条无主调用，绝不拿触发者顶替。
   *    code / name 也从账号反查，查不到就 null，不猜一个编号出来。
   *
   * 与 audit 的关系：审计按内容去重（防刷屏），这里按次数如实记，两者**故意不同步**。
   */
  recordAgentCall(ctx, spec) {
    if (!Array.isArray(this.d.agentCalls)) this.d.agentCalls = [];
    const agentId = spec.agentId == null ? null : String(spec.agentId);
    // 【动作白名单兜底】取不到就退回初估，而不是让 actionLabel 变 undefined ——
    // undefined 会一路透到屏 22，画出一行「未命名动作」的空白记录，比记错动作更难查。
    const action = spec.action && AGENT_CALL_ACTIONS[spec.action] ? spec.action : 'BUDGET_ESTIMATE';
    const acc = agentId == null ? null
      : (Array.isArray(this.d.groupAccounts) ? this.d.groupAccounts : [])
        .find((a) => a && String(a.id) === agentId);
    const row = {
      id: this.newV2Id('acall'),
      agentId,
      agentCode: acc && acc.code != null ? String(acc.code) : null,
      agentName: acc && acc.name != null ? String(acc.name) : null,
      agentRole: acc && acc.role != null ? String(acc.role) : null,
      action,
      actionLabel: AGENT_CALL_ACTIONS[action],
      projectId: String(spec.groupCode),
      triggeredBy: String(ctx.p.userId),
      triggeredByRole: String(ctx.p.role),
      result: {
        changed: !!spec.changed,
        // 金额/面积「未传即 null」，不吞成 0 —— 见 numOrNull 的注释。
        amountTotal: numOrNull(spec.amountTotal),
        tierKey: String(spec.tierKey || ''),
        area: numOrNull(spec.area),
      },
      at: String(spec.at),
      traceId: String(ctx.traceId || ''),
    };
    this.d.agentCalls.push(row);
    return row;
  }

  /**
   * 全平台 AI 席位快照：groupCode → { aiBudgetIds:[], aiDocIds:[] }。
   *
   * 唯一读取口是 designatedIds()（已兼容 groupMembers.designatedMembers 对象形态
   * 与 designatedMembers 扁平形态），本方法不自己 filter 集合 —— 与
   * 「全平台只留一个成员读取口」的既有约定一致，避免第二种解析方式漂移。
   * 30 组 × 一次成员归一化的开销可忽略，故不做缓存（缓存要处理失效，得不偿失）。
   */
  agentSeatSnapshot() {
    const out = new Map();
    for (const g of (Array.isArray(this.d.groups) ? this.d.groups : [])) {
      const code = String(g.code);
      const seats = { aiBudgetIds: [], aiDocIds: [] };
      for (const m of this.designatedIds(code)) {
        if (m.role === 'AI_BUDGET') seats.aiBudgetIds.push(String(m.userId));
        else if (m.role === 'AI_DOC') seats.aiDocIds.push(String(m.userId));
      }
      out.set(code, seats);
    }
    return out;
  }

  /**
   * 本周 AI 调用统计（屏 22「本周调用」KPI + 名册逐条次数的唯一数据源）。
   *
   * 周界**复用 weekWindowOf 的 mondayOf / dateOnly**（ISO 周，周一为首，纯 UTC），
   * 不另写一套「自然周」算法 —— 否则容器时区一变，屏 43 的周计划卡与屏 22
   * 会对同一天算出不同的周界，用户会看到两个互相矛盾的「本周」。
   *
   * 无主记录（agentId 为 null，即本组 AI 预算席位空缺时的真实调用）计入 total 与
   * unattributed，但不摊到任何 agent 头上：宁可单列，也不虚指一个执行者。
   *
   * 两个额外的分组口径（为了让人能自己核对，而不是只能相信 total）：
   *  · byAction：各动作分项，键数恒等于 AGENT_CALL_ACTIONS 的键数（值为 0 也给），
   *    屏 22 拿到的键集合才稳定；
   *  · scanned / skipped：扫描总数与三种跳过原因（非法时间戳 / 跨周 / 记录本身不是对象），
   *    满足 scanned === total + invalid + beforeWeek + malformed；对不上说明数据被手改过。
   */
  agentWeekCalls(today) {
    const { weekStart } = this.weekWindowOf(today || this.now(), 1);
    const weekStartsAt = `${weekStart}T00:00:00.000Z`;
    const ws = Date.parse(weekStartsAt);
    const byAgent = {};
    // byAction 预置 AGENT_CALL_ACTIONS 的全部键（值为 0）：屏 22 要的是**稳定键集合**，
    // 若只回「有数据的动作」，前端就得自己补齐缺失的键，两边一起漂。
    // 【加动作键时必须同步改测试】新增键会让「键集合固定」的断言失败 —— 那是断言在起作用，
    // 不是回归。屏 22 前端不硬编码键名，直接遍历 byAction，故不必改前端。
    const byAction = {};
    for (const k of Object.keys(AGENT_CALL_ACTIONS)) byAction[k] = 0;
    const rows = Array.isArray(this.d.agentCalls) ? this.d.agentCalls : [];
    let scanned = 0;
    let total = 0;
    let unattributed = 0;
    // 三种跳过原因必须分开计数，否则运维会按错的方向查数据：
    let skippedInvalid = 0;      // 有记录、但不是合法时间戳：数据被手改过，值得报警
    let skippedBeforeWeek = 0;   // 时间戳合法但不属本周：正常过滤，不是异常
    let skippedMalformed = 0;    // 连记录本身都不是对象：根本没有时间戳可言
    // P3-4：本周调用里「有实际变化」与「重复计算（结果没变）」分开计数。
    // 两者都是真实调用（changed:false 也照记，不改写入逻辑），只是展示层要能分开看，
    // 免得屏 22 把「又点了两次按钮」读成「AI 很闲」或「AI 很忙」。
    let changedTrue = 0;
    let changedFalse = 0;
    for (const c of rows) {
      scanned += 1;
      // 【为什么不把坏行算进 invalid】invalid 的字面含义是「有时间戳但时间戳非法」，
      // 而 null / 非对象是「根本没这条记录」。混在一起会让运维拿着 invalid 去翻时间戳，
      // 白费工夫 —— 这正是本次要把两个跳过原因拆开的初衷。
      if (!c || typeof c !== 'object') { skippedMalformed += 1; continue; }
      // 用时间戳而非字符串比较：手改数据留下非 ISO 时间时如实跳过，不误判为本周。
      const t = Date.parse(String(c.at || ''));
      if (!Number.isFinite(t)) { skippedInvalid += 1; continue; }
      if (t < ws) { skippedBeforeWeek += 1; continue; }
      total += 1;
      // 动作归组同样走白名单兜底：手改数据留下的未知 action 计入初估，
      // 与 recordAgentCall 的兜底口径一致，避免同一个动作在两处被归到不同的桶。
      const act = c.action && AGENT_CALL_ACTIONS[c.action] ? c.action : 'BUDGET_ESTIMATE';
      byAction[act] += 1;
      // P3-4：按 result.changed 如实分桶。缺 changed 字段的旧记录（或 null）不算「有效变更」，
      // 计入 changedFalse —— 口径与「结果没变」一致：没有证据表明它改变了任何数据。
      if (c.result && c.result.changed === true) changedTrue += 1;
      else changedFalse += 1;
      if (c.agentId == null) { unattributed += 1; continue; }
      const k = String(c.agentId);
      byAgent[k] = (byAgent[k] || 0) + 1;
    }
    return {
      weekStartsAt,
      total,
      byAgent,
      unattributed,
      byAction,
      // 动作中文标签（键集合与 byAction 一一对应）：屏 22 展示分项时直接取这里的标签，
      // 不在前端另抄一份映射（那份副本一旦与 AGENT_CALL_ACTIONS 漂移，用户就会看到
      // 同一动作在两个地方叫两个名字）。语义上属于「名词表」，与计数同源同返。
      byActionLabels: { ...AGENT_CALL_ACTIONS },
      // P3-4：有效变更数（changed:true）与重复计算数（changed:false 或缺省），
      // 两者之和恒等于 total。展示层据此把「本周调用」拆开看，不改变任何写入逻辑。
      changedTrue,
      changedFalse,
      // scanned / skipped 是为了让「统计数字对不上」能被发现：过去非法时间戳被静默跳过，
      // 数据被手改后本周调用会莫名少算，却没有任何线索。三个跳过原因必须分开看 ——
      // beforeWeek 是正常的跨周过滤，跟着它去查数据只会白费功夫；
      // malformed 是记录本身坏了（该去查集合怎么被写坏的），不是时间戳问题。
      scanned,
      skipped: { invalid: skippedInvalid, beforeWeek: skippedBeforeWeek, malformed: skippedMalformed },
      note: '一次 AI 动作记为一次调用；本周 = 周一 00:00（UTC）起至今。',
    };
  }

  /** 单条调用记录的对外投影：白名单，防将来往集合里加内部字段时被整行透传。 */
  agentCallView(row) {
    return {
      id: row.id,
      agentId: row.agentId,
      agentCode: row.agentCode,
      agentName: row.agentName,
      agentRole: row.agentRole,
      action: row.action,
      actionLabel: row.actionLabel,
      projectId: row.projectId,
      triggeredBy: row.triggeredBy,
      triggeredByRole: row.triggeredByRole,
      result: { ...(row.result || {}) },
      at: row.at,
      traceId: row.traceId,
    };
  }

  /**
   * GET /api/v2/agents 的投影。
   * 名册事实 + 本周真实调用次数 + 两条「未建模」声明；不掺任何推测出来的比率。
   */
  /**
   * 方案 B（2026-12-15）：把 weekCalls 收窄到单个 AI 账号自己的口径。
   * 全平台的 weekCalls 含「其他 AI 本周调用了几次」（byAgent 的 10 个键 + total = 全平台），
   * AI 角色不该看到这些 —— 留着自己的那一个数，其余归 0。
   * 只改返回副本，不改 agentWeekCalls 的全平台口径（OWNER/PM/ADMIN 仍看全平台）。
   */
  agentWeekCallsForSelf(week, me) {
    const k = String(me);
    const own = Number((week.byAgent || {})[k]) || 0;
    const byAction = {};
    for (const act of Object.keys(week.byAction || {})) byAction[act] = 0;
    // 从 agentCalls 如实重算自己的分项：保留「有数据才显示」的口径，不编数。
    const rows = Array.isArray(this.d.agentCalls) ? this.d.agentCalls : [];
    const ws = Date.parse(String(week.weekStartsAt || '').replace('T00:00:00.000Z', 'T00:00:00.000Z'));
    let total = 0; let changedTrue = 0; let changedFalse = 0; let scanned = 0;
    for (const c of rows) {
      if (!c || typeof c !== 'object') continue;
      const t = Date.parse(String(c.at || ''));
      if (!Number.isFinite(t) || t < ws) continue;
      if (c.agentId == null || String(c.agentId) !== k) continue;
      scanned += 1; total += 1;
      const act = c.action && AGENT_CALL_ACTIONS[c.action] ? c.action : 'BUDGET_ESTIMATE';
      byAction[act] = (byAction[act] || 0) + 1;
      if (c.result && c.result.changed === true) changedTrue += 1; else changedFalse += 1;
    }
    return {
      ...week,
      total,
      byAgent: { [k]: own },
      unattributed: 0,
      byAction,
      // 显式重申：AI 视角的 byAction 仍沿用全平台同一套动作键与标签（只是计数改为本人），
      // 不因收窄而少一项 —— 否则屏 22 对 AI 登录会看不到完整分项。
      byActionLabels: { ...AGENT_CALL_ACTIONS },
      changedTrue,
      changedFalse,
      // scanned / skipped 是「对账诊断」字段，AI 视角下不暴露全平台扫描量，避免泄露他组记录规模
      scanned: total,
      skipped: { invalid: 0, beforeWeek: 0, malformed: 0 },
      note: '一次 AI 动作记为一次调用；本周 = 周一 00:00（UTC）起至今。当前为 AI 自助口径，只统计本人。',
    };
  }

  agentRosterView(ctx, query) {
    const week = this.agentWeekCalls(requestToday(query, this.now()));
    const seats = this.agentSeatSnapshot();
    // 方案 B：AI 角色（AI_BUDGET / AI_DOC）只能看「自己那一行」，不泄露全平台名册与其他 AI 的数据。
    // 判断依据是登录身份 ctx.p.role；用户名册（OWNER/PROJECT_ADMIN/ADMIN）维持全平台口径不变。
    const isAiViewer = /^AI_/.test(String(ctx.p.role || ''));
    const accounts = (Array.isArray(this.d.groupAccounts) ? this.d.groupAccounts : [])
      .filter((a) => a && /^AI_/.test(String(a.role || '')))
      .filter((a) => !isAiViewer || String(a.id) === String(ctx.p.userId));

    // P3-3：先建「席位账号 → 服务组」反向索引（一次请求只建一份），
    // 取代对每个账号 × 每个组做 includes 的 O(accounts × groups) 扫描。
    // 仍基于同一份 seats（同一组 agentSeatSnapshot 结果），不改变任何口径。
    const codesBySeat = new Map();
    for (const [code, s] of seats) {
      for (const uid of s.aiBudgetIds) {
        if (!codesBySeat.has(uid)) codesBySeat.set(uid, []);
        codesBySeat.get(uid).push(code);
      }
      for (const uid of s.aiDocIds) {
        if (!codesBySeat.has(uid)) codesBySeat.set(uid, []);
        codesBySeat.get(uid).push(code);
      }
    }

    const items = accounts.map((a) => {
      const role = String(a.role);
      // 席位类型由角色推导（一对一）；角色到席位的映射放在常量里，不散落字面量。
      const seatType = AGENT_ROLE_TO_SEAT[role] || null;
      const groupCodes = seatType ? (codesBySeat.get(String(a.id)) || []).slice() : [];
      groupCodes.sort();
      // 服务端是唯一边界：shapeV2('groupAccounts') 会删 passwordHash / passwordSalt、
      // 打码 phone / credential。这里只投影名册白名单字段，绝不整行透传。
      const safe = this.shapeV2('groupAccounts', a, ctx.p.role) || {};
      return {
        id: a.id,
        code: a.code,
        name: safe.name != null ? safe.name : a.name,
        role,
        roleLabel: ROLE_LABELS[role] || role,
        status: a.status,
        statusLabel: AGENT_ACCOUNT_STATUS_LABELS[a.status] || a.status,
        seatType,
        groupCount: groupCodes.length,
        groupCodes,
        // 本周该智能体真实执行了几次初估；从同一份 week.byAgent 取，不另算一遍。
        weekCalls: week.byAgent[String(a.id)] || 0,
      };
    });

    // 先按角色（AI_BUDGET 在前），再按 code；两边都取稳定值，避免 Map 迭代顺序影响输出。
    items.sort((x, y) => {
      const rx = AGENT_ROLE_ORDER.indexOf(x.role);
      const ry = AGENT_ROLE_ORDER.indexOf(y.role);
      const ox = rx === -1 ? AGENT_ROLE_ORDER.length : rx;
      const oy = ry === -1 ? AGENT_ROLE_ORDER.length : ry;
      if (ox !== oy) return ox - oy;
      return String(x.code).localeCompare(String(y.code));
    });

    const byRole = {};
    for (const it of items) byRole[it.role] = (byRole[it.role] || 0) + 1;

    // groupsWithSeat：至少有一类 AI 席位在任的组数（空席位不算，宁可少报也不虚报）。
    // 方案 B：AI 角色只看自己 —— 该项改为「自己占席位的组数」，不再暴露全平台数字。
    let groupsWithSeat = 0;
    if (isAiViewer) {
      for (const s of seats.values()) {
        if (s.aiBudgetIds.includes(String(ctx.p.userId)) || s.aiDocIds.includes(String(ctx.p.userId))) groupsWithSeat += 1;
      }
    } else {
      for (const s of seats.values()) if (s.aiBudgetIds.length || s.aiDocIds.length) groupsWithSeat += 1;
    }

    // totalSeatSlots 是「编制容量」而非「在任人数」：全组数 × 2 类席位。
    // 30 组 × 2 = 60，与 groupsWithSeat 一起看才能暴露「有组缺席位」。
    // 方案 B：AI 角色下收窄为「自己占席位数 = groupsWithSeat × 1 类席位」，
    // 不暴露全平台 60 的数字；且与 actualSeats 同源，语义自洽（不触发 seatMismatch）。
    // 注：不能用 `isAiViewer ? 1 : ...` —— 一个 AI 账号通常同时在多个组占席位
    // （aib001 实占 6 组），常量 1 会与 actualSeats=6 对不上，凭空造出 seatMismatch=-5 的假告警。
    const totalSeatSlots = isAiViewer ? groupsWithSeat : seats.size * AGENT_SEAT_TYPES.length;

    // 【席位占位自检】名义上实际占位应等于 totalSeatSlots，但有一个已知边界：
    // agentSeatSnapshot 走 designatedIds，而它在 :1143 按 userId 去重 ——
    // 若某个账号同时占同组的 aiBudgetIds 与 aiDocIds，只会保留第一条，
    // 该组另一类席位变空，于是实际占位 < 编制容量，而 totalSeatSlots 仍是 组数×2。
    // 当前数据未触发（5 个 aib 账号与 5 个 aid 账号完全分离），但该状态一旦出现是**静默的**：
    // 不报错、不崩溃，只是 totalSeatSlots 看起来合理却是假的。
    // 故这里如实算一遍实际占位，对不上就在 summary 里显式多给一个 seatMismatch，
    // 把「静默」变成「可观测」。正常情况（对齐）不输出该键，不改变既有 summary 形状。
    // 方案 B：AI 视角下 actualSeats 只数「自己的席位」（自己占的组数 × 自己那 1 类席位）。
    let actualSeats = 0;
    if (isAiViewer) {
      for (const s of seats.values()) {
        if (s.aiBudgetIds.includes(String(ctx.p.userId))) actualSeats += 1;
        if (s.aiDocIds.includes(String(ctx.p.userId))) actualSeats += 1;
      }
    } else {
      for (const s of seats.values()) actualSeats += s.aiBudgetIds.length + s.aiDocIds.length;
    }

    const data = {
      items,
      // summary 仍是名册的 4 个有依据的键，不往里塞调用次数 —— 它是「全平台名册」口径，
      // 与「本周」这种时间窗指标分开，避免读的人把 10 和某个周数字混为一谈。
      // 唯一例外是 seatMismatch：它不是新指标，而是「上面那 4 个键之间不自洽」的告警，
      // 只在真的对不上时才出现。
      summary: {
        total: items.length, byRole, groupsWithSeat, totalSeatSlots,
        ...(actualSeats !== totalSeatSlots ? { seatMismatch: totalSeatSlots - actualSeats } : {}),
      },
      // 方案 B：AI 视角下 weekCalls 收窄为「自己的调用」——
      // 全平台的 total / byAgent(10 个键) / byAction 会泄露其他 AI 的调用量，不能原样给。
      weekCalls: isAiViewer ? this.agentWeekCallsForSelf(week, ctx.p.userId) : week,
      notModeled: AGENT_NOT_MODELED.slice(),
    };

    // 可选 ?projectId=：额外回该组的席位归属（哪些 AI 在本组任职）。
    // 非法上下文一律 400 SCOPE_REQUIRED，与 authorizeV2 的口径同一句话，不另造错误码。
    if (query && query.projectId != null && String(query.projectId).trim() !== '') {
      const code = this.resolveProjectId(String(query.projectId).trim());
      if (!code) return ctx.fail(400, 'SCOPE_REQUIRED', '项目组上下文无效');
      const s = seats.get(code) || { aiBudgetIds: [], aiDocIds: [] };
      // 方案 B：AI 角色只能看到自己在该组的席位归属，不暴露同组其他 AI 的账号。
      if (isAiViewer) {
        const me = String(ctx.p.userId);
        data.currentGroup = {
          groupCode: code,
          aiBudgetIds: s.aiBudgetIds.map((x) => String(x)).filter((x) => x === me),
          aiDocIds: s.aiDocIds.map((x) => String(x)).filter((x) => x === me),
        };
      } else {
        data.currentGroup = { groupCode: code, aiBudgetIds: s.aiBudgetIds.slice(), aiDocIds: s.aiDocIds.slice() };
      }
    }

    return ctx.ok(data);
  }

  // ---------------- v2 路由：L2 叠加 + 全部需登录 L1 端点 ----------------
  // 硬约束：所有 L1/L2 端点必须在 RESOURCES 通用 CRUD 循环之前匹配并 return
  routeV2(ctx) {
    const { method, path: p, body, query } = ctx;
    const d = this.d;
    const m = (re) => p.match(re);
    const ok = (data, extra) => ctx.ok(data, extra);
    const fail = (s, c, msg) => ctx.fail(s, c, msg);
    // 统一收口：先过登录门禁（authorizeV2 单点）
    const gate = this.authorizeV2(ctx, { requireProject: false });
    if (gate) return gate;

    // X-03 ④ / EP-42~57：flow 领域端点委派（置于通用 CRUD 循环之前）
    if (p.startsWith('/api/flow/')) {
      const fr = routeFlow(this, ctx);
      if (fr) return fr;
    }

    // 屏 19 / 35 · 36 / 38 · 39 / 47：v2 合同补充端点（readonly / signature / unlock）
    // 独立前缀，不进 flow 委派，也不落通用 CRUD 循环
    if (p.startsWith('/api/v2/contracts/')) {
      const cr = this.contractV2Route(ctx);
      if (cr) return cr;
    }

    // ===== A. L2 叠加 + 定向消息 / 通知 / 召唤（EP-18~27） =====
    // EP-18：GET /api/messages?box=inbox|sent → 定向收发箱；无 box 返回 null 落 v1 留言板
    if (p === '/api/messages' && method === 'GET' && query.box !== undefined) {
      const box = String(query.box);
      if (!['inbox', 'sent'].includes(box)) return fail(400, 'INVALID_BOX', 'box 仅支持 inbox / sent');
      const projectId = query.projectId ? String(query.projectId) : '';
      const a = this.authorizeV2(ctx, projectId ? { projectId, requireProject: true } : { requireProject: false });
      if (a) return a;
      return this.dmInbox(ctx, box, query, projectId);
    }
    // EP-19：POST /api/messages 仅当带 toUserId 时委派定向私信；不带则落 v1 留言板（17 项回归双打码路径）
    if (p === '/api/messages' && method === 'POST' && body && body.toUserId) {
      return this.dmSend(ctx, { projectId: String(body.projectId || ''), toUserId: String(body.toUserId), content: body.content, attachmentIds: body.attachmentIds });
    }
    // EP-20：GET /api/messages/{id} 且命中 directMessages → 定向单条可见性
    let one = m(/^\/api\/messages\/([A-Za-z0-9_-]+)$/);
    if (method === 'GET' && one && this.idx.dmById.has(one[1])) return this.dmOne(ctx, one[1]);
    // PUT/DELETE /api/messages/{id} 不叠加，返回 null 落 v1

    if (p === '/api/dm/messages' && method === 'GET') {
      const box = query.box ? String(query.box) : 'inbox';
      if (!['inbox', 'sent'].includes(box)) return fail(400, 'INVALID_BOX', 'box 仅支持 inbox / sent');
      const projectId = query.projectId ? String(query.projectId) : '';
      const a = this.authorizeV2(ctx, projectId ? { projectId, requireProject: true } : { requireProject: false });
      if (a) return a;
      return this.dmInbox(ctx, box, query, projectId);
    }
    if (p === '/api/dm/messages' && method === 'POST') {
      if (!body.toUserId) return fail(400, 'TOUSER_REQUIRED', '此端点强制 toUserId，不接受留言板回落');
      return this.dmSend(ctx, { projectId: String(body.projectId || ''), toUserId: String(body.toUserId), content: body.content, attachmentIds: body.attachmentIds });
    }
    let dmm = m(/^\/api\/dm\/messages\/([A-Za-z0-9_-]+)$/);
    if (dmm) {
      const dm = this.idx.dmById.get(dmm[1]);
      const me = ctx.p.userId;
      if (!dm || (dm.from !== me && dm.to !== me)) return fail(404, 'NOT_FOUND', '记录不存在');
      if (method === 'GET') return ok({ item: this.shapeV2('directMessages', dm, ctx.p.role) });
      if (method === 'PATCH') {
        if (dm.to !== me) return fail(403, 'PERMISSION_DENIED', '仅收件人可标记已读');
        if (body.read === true && !dm.readAt) dm.readAt = this.now();
        this.audit('DM_READ', ctx.p, dm.projectId, `标记已读 ${dm.id}`);
        this.flush();
        return ok({ item: this.shapeV2('directMessages', dm, ctx.p.role) });
      }
    }
    if (p === '/api/notifications' && method === 'GET') {
      const a = this.authorizeV2(ctx, { requireProject: false }); if (a) return a;
      const me = ctx.p.userId;
      let rows = (d.notifications || []).filter((n) => n.toUserId === me);
      if (query.since) rows = rows.filter((n) => String(n.createdAt) > String(query.since));
      if (query.type) rows = rows.filter((n) => n.type === String(query.type));
      const unreadCount = (d.notifications || []).filter((n) => n.toUserId === me && !n.consumedAt).length;
      const { page, size } = this.pageArgs(query, 20, 100);
      const items = rows.slice((page - 1) * size, page * size).map((n) => this.shapeV2('notifications', n, ctx.p.role)).filter(Boolean);
      return ok({ items, total: rows.length, page, size, unreadCount, serverTime: this.now(), pollIntervalMs: 5000 });
    }
    if (p === '/api/notifications/ack' && method === 'POST') {
      const a = this.authorizeV2(ctx, { requireProject: false }); if (a) return a;
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
      if (!ids.length) return fail(400, 'MISSING_FIELD', '缺少 ids');
      const me = ctx.p.userId; const acked = [];
      for (const n of (d.notifications || [])) if (ids.includes(n.id) && n.toUserId === me && !n.consumedAt) { n.consumedAt = this.now(); acked.push(n.id); }
      this.audit('NOTIFY_ACK', ctx.p, '-', `确认通知 ${acked.length} 条`);
      this.flush();
      return ok({ acked, remaining: (d.notifications || []).filter((n) => n.toUserId === me && !n.consumedAt).length });
    }
    if (p === '/api/calls' && method === 'POST') {
      const projectId = String(body.projectId || ''); const toUserId = String(body.toUserId || '');
      if (!projectId || !toUserId) return fail(400, 'MISSING_FIELD', '缺少 projectId / toUserId');
      const a = this.authorizeV2(ctx, { projectId, toUserId, needDesignatedMember: true }); if (a) return a;
      const kind = ['SUMMON', 'CALL'].includes(String(body.kind || 'SUMMON')) ? String(body.kind || 'SUMMON') : 'SUMMON';
      const ntf = { id: this.newV2Id('ntf'), toUserId, type: 'CALL', title: '召唤通知', body: maskSensitive(body.note || `${ctx.p.name} 发起召唤`), fromUserId: ctx.p.userId, projectId, refId: null, flash: true, ring: true, createdAt: this.now(), consumedAt: null, traceId: ctx.traceId };
      const call = { id: this.newV2Id('cal'), from: ctx.p.userId, to: toUserId, projectId, kind, note: maskSensitive(body.note || ''), notificationId: ntf.id, createdAt: this.now(), traceId: ctx.traceId };
      if (!Array.isArray(d.calls)) d.calls = [];
      if (!Array.isArray(d.notifications)) d.notifications = [];
      d.calls.push(call); d.notifications.push(ntf); ntf.refId = call.id;
      this.audit('CALL_SUMMON', ctx.p, projectId, `召唤 ${toUserId}（flash+ring）`);
      this.flush(); this.buildRuntimeIndex();
      return ok({ call, notificationId: ntf.id, flash: true, ring: true, notice: '已向指定成员发起召唤' });
    }
    if (p === '/api/calls' && method === 'GET') {
      const a = this.authorizeV2(ctx, { requireProject: false }); if (a) return a;
      const me = ctx.p.userId; const dir = String(query.direction || 'in');
      let rows = (d.calls || []).filter((c) => (dir === 'out' ? c.from === me : c.to === me));
      if (query.projectId) rows = rows.filter((c) => c.projectId === String(query.projectId));
      const { page, size } = this.pageArgs(query, 20, 100);
      return ok({ items: rows.slice((page - 1) * size, page * size), total: rows.length, page, size });
    }

    // ===== 项目组生命周期（屏 02 激活与项目注册；屏 05 建空置组共用） =====
    //
    // 【为什么不新增组状态枚举】屏 02 的三步（验证码核验 / 项目与资料 / 平台审核）是
    // **组建过程中的子状态**，不是组的生命周期状态。往 PROJECT_STATES 加值会连带
    // PROJECT_TRANSITIONS、三色灯映射与一批既有测试，代价远超收益。
    // 因此：组始终 status='DRAFT'（筹备中），三步进度记在 `groups[].registration` 子对象里：
    //   activatedAt 空           → 第 1 步未完成
    //   activatedAt 有、submittedAt 空 → 第 2 步填写中
    //   submittedAt 有、reviewStatus='PENDING' → 第 3 步待审核
    //   reviewStatus='REJECTED' → 退回补件，**允许重新提交**（清旧结论、重新 PENDING）
    //   reviewStatus='APPROVED' → 屏 08 可启动（组仍是 DRAFT，通过审核 ≠ 开工）
    // 进度由数据推导，前端不自己存状态（否则刷新就丢）。
    //
    // 本段端点：建组(屏05) · 激活(屏02) · 提交立项(屏02) · 审核(屏06) · 启动(屏08) · 席位成员(屏10)

    // POST /api/v2/admin/groups —— 创建空置组（屏 05「建空置组」也用这条）
    if (method === 'POST' && p === '/api/v2/admin/groups') {
      if (ctx.p.role !== 'ADMIN') return ctx.fail(403, 'PERMISSION_DENIED', '仅平台管理员可创建项目组');

      const pmaId = body.projectAdminId == null ? '' : String(body.projectAdminId).trim();
      const accounts = Array.isArray(d.groupAccounts) ? d.groupAccounts : [];
      // 兼容两种标识：账号 id（gacct-pma-001）与登录名（pma001）。
      // 平台管理员在屏 05 手填时只会知道 `pma001` 这种登录名，而 id 是内部主键；
      // 与 quotes 端点解析 toUserIds 的做法一致，避免前端为了拿 id 而多调一次列表接口。
      // 只认 PROJECT_ADMIN：传 own001 这类非 PMA 的登录名同样落 400，不会误绑。
      let pma = accounts.find((a) => a && String(a.id) === pmaId);
      if (!pma) {
        const byName = accounts.find((a) => a && String(a.username) === pmaId);
        if (byName && byName.role === 'PROJECT_ADMIN') pma = byName;
      }
      if (!pmaId || !pma || pma.role !== 'PROJECT_ADMIN') {
        return ctx.fail(400, 'INVALID_PROJECT_ADMIN', 'projectAdminId 必须指向一个项目管理员（PROJECT_ADMIN）账号（可填账号 id 或登录名 pma001）');
      }
      let ownerId = null;
      let ownerAcc = null;
      if (body.ownerId != null && String(body.ownerId).trim()) {
        ownerId = String(body.ownerId).trim();
        ownerAcc = accounts.find((a) => a && String(a.id) === ownerId) || null;
        if (!ownerAcc || ownerAcc.role !== 'OWNER') {
          return ctx.fail(400, 'INVALID_OWNER', 'ownerId 必须指向一个业主（OWNER）账号');
        }
      }

      // 组编号沿用 PG-xxx 体系：取现有最大序号 +1；三个集合的 id 与之对齐，冲突则顺延
      const groups = Array.isArray(d.groups) ? d.groups : [];
      const usedCodes = new Set(groups.map((g) => String((g && g.code) || '')));
      const usedIds = new Set([
        ...groups.map((g) => String((g && g.id) || '')),
        ...(Array.isArray(d.designatedMembers) ? d.designatedMembers : []).map((x) => String((x && x.id) || '')),
        ...(Array.isArray(d.groupMembers) ? d.groupMembers : []).map((x) => String((x && x.id) || '')),
      ]);
      let seq = groups.reduce((m, g) => {
        const mt = /^PG-(\d+)$/.exec(String((g && g.code) || ''));
        return mt ? Math.max(m, Number(mt[1])) : m;
      }, 0) + 1;
      const pad = (n) => String(n).padStart(3, '0');
      while (usedCodes.has(`PG-${pad(seq)}`)
        || usedIds.has(`grp-${pad(seq)}`)
        || usedIds.has(`desig-${pad(seq)}`)
        || usedIds.has(`grpmem-${pad(seq)}`)) seq += 1;

      const code = `PG-${pad(seq)}`;
      const groupId = `grp-${pad(seq)}`;
      const at = this.now();
      const region = body.region == null ? '' : String(body.region).trim();
      const name = body.name == null || String(body.name).trim() === ''
        ? `${code} ${region || '待定地区'} 全屋整装项目组`
        : String(body.name).trim();

      const activationCode = newActivationCode();
      const codeExpiresAt = new Date(Date.parse(at) + ACTIVATION_TTL_MS).toISOString();

      // 席位（须落库**账号 id**，与 projectAdminId 等处保持一致）：
      // 新组只有项目管理员（可选的业主），没有设计/监理/供应商/施工/AI。
      // **不在这里发 AI 席位**：AI 账号的 groupIds 是「6 组轮转」的既有事实，
      // 若把新组塞给 AI 席位却不改账号 groupIds，seatsOfWindow 与 windowsOfUser 会互相矛盾
      //（前者说 AI 在席、后者说 AI 看不到这个组）。等有了「席位分配」端点再一起做。
      //
      // 【必须用 pma.id / ownerAcc.id，不能用入参 pmaId / ownerId】
      // 入参可能是登录名（pma001），而 projectAdminId 落的是账号 id（gacct-pma-001）。
      // memberIds 若存登录名，designatedIds() 按 userId 去重时就认不出二者是同一人，
      // 会把一个人算成两个席位 —— 这正是加「兼容登录名」时埋下的坑，
      // 只是此前 gmRow 缺 memberIds 而未暴露。
      const memberIds = [];
      const pushId = (id) => { if (id && !memberIds.includes(id)) memberIds.push(id); };
      pushId(ownerAcc ? ownerAcc.id : ownerId);
      pushId(pma.id);

      const group = {
        id: groupId, code, name, region: region || '待定地区',
        status: 'DRAFT', statusLabel: PROJECT_STATE_LABELS.DRAFT,
        ownerGroupId: null,
        legacyProjectId: null,
        companyCode: this.companyCodeValue(),
        memberCount: memberIds.length,
        createdAt: at, updatedAt: at,
        registration: {
          code: activationCode,      // 演示环境明文，见 newActivationCode() 注释
          codeExpiresAt,
          codeUsedAt: null,
          activatedAt: null, activatedBy: null,
          profile: null,
          submittedAt: null, submittedBy: null,
          submitCount: 0,            // 「第 N 次提交」；被驳回后重提会递增（见 registration 端点）
          reviewStatus: null,
          reviewedAt: null, reviewedBy: null, reviewNote: '',
        },
      };

      const dmRow = {
        id: `desig-${pad(seq)}`, groupId, groupCode: code, projectId: code,
        ownerId: ownerId || null,
        designId: null, supervisorId: null,
        supplierIds: [], contractorIds: [],
        // 落库一律写**账号 id**（pma.id），不能写原始入参 pmaId ——
        // 入参可能是登录名 pma001，直接落库会让「激活」端点的
        // `dm.projectAdminId !== ctx.p.userId` 永远成立，PMA 激活不了自己的组。
        // 这个坑是加「兼容登录名」时引入的，被同一批的测试当场抓住。
        projectAdminId: pma.id,
        aiBudgetIds: [], aiDocIds: [],
        memberIds: memberIds.slice(), memberCount: memberIds.length,
        createdAt: at,
      };
      const gmRow = {
        id: `grpmem-${pad(seq)}`, groupId, groupCode: code, projectId: code,
        // 内嵌 designatedMembers 必须与顶层 dmRow 同构，含 memberIds。
        //
        // 【为什么不能省 memberIds】engine.js:796 把这个对象放进
        // idx.membersByProjectId，它是 designatedIds() 的首选数据源；
        // 而 designatedIds() 在无 _flat 时按 dm.memberIds 取「成员快照」。
        // 该字段缺失时，运行时只能靠 8 类席位字段临时拼，一旦后续按
        // memberIds 增删成员就会与快照脱节（详见 P1-1）。
        //
        // 直接把 dmRow 的字段展开过来，而不是两份手写字面量各维护一套：
        // 两份结构必然漂移，这次就是 gmRow 漏了 memberIds 而 dmRow 有。
        designatedMembers: {
          ownerId: ownerId || null, designId: null, supervisorId: null,
          supplierIds: [], contractorIds: [],
          projectAdminId: pma.id, aiBudgetIds: [], aiDocIds: [],
          memberIds: memberIds.slice(),
        },
        memberIds: memberIds.slice(), memberCount: memberIds.length,
        createdAt: at, updatedAt: at,
      };

      groups.push(group);
      if (!Array.isArray(d.designatedMembers)) d.designatedMembers = [];
      d.designatedMembers.push(dmRow);
      if (!Array.isArray(d.groupMembers)) d.groupMembers = [];
      d.groupMembers.push(gmRow);

      // 建组后立刻按统一口径重算一次，让 ①②③ 三处落成同一个数字（P1-2）。
      // 建组时 memberIds.length 与 designatedIds().length 本应相等，
      // 走 recalc 是为了保证「唯一计算入口」，避免这里写死算法、
      // 日后席位规则变化时又出现一份独立实现。
      // 必须放在 push 之后：recalc 读的是已入库的数据 + 运行时索引。
      this.buildRuntimeIndex();
      this.recalcMemberCount(code);

      // 账号侧也要能看到这个组，否则项目管理员登录后 GET /groups 里没有它、也就没法激活
      // 【2026-12-16 方案 A 污染源修复】只写 groupIds，不再写 projectIds：
      // projectIds 是 v1 项目 id 可见集（prj-*），由 seed 按 groups[].legacyProjectId 派生；
      // 新组 legacyProjectId=null，不应进 v1 可见范围。此前 push(code) 会把组编码
      // PG-xxx 混进 projectIds，造成两套 ID 混用（visibleProjects 只认 projects[].id）。
      const linkGroup = (acc) => {
        if (!acc) return;
        if (!Array.isArray(acc.groupIds)) acc.groupIds = [];
        if (!acc.groupIds.includes(code)) acc.groupIds.push(code);
      };
      linkGroup(pma);
      linkGroup(ownerAcc);

      // 运行时新建的组必须重建索引：visibleGroups() 会用 idx.groupsByCode 过滤，
      // 不重建的话项目管理员登录后 GET /groups 里看不到自己这个组，
      // 也就没法走「激活 → 提交立项」——整条屏 02 流程会直接断在建组之后。
      this.buildRuntimeIndex();

      // 审计只记到期时间与归属，**不记验证码明文**（否则能读审计的人都能接管新组）
      this.audit('GROUP_CREATED', ctx.p, code, JSON.stringify({
        groupCode: code, projectAdminId: pma.id, ownerId: ownerId || null, codeExpiresAt,
      }));
      this.flush();

      // 验证码明文只在这一次响应里出现，管理员负责转告
      return ctx.ok({ group: this.groupLifecycleView(group, { detail: true }), activationCode });
    }

    // POST /api/v2/group/activate —— 验证码核验（屏 02 第一步）
    if (method === 'POST' && p === '/api/v2/group/activate') {
      const code = body.groupCode == null ? '' : String(body.groupCode).trim();
      const inputCode = body.code == null ? '' : String(body.code).trim();
      const g = (Array.isArray(d.groups) ? d.groups : []).find((x) => x && String(x.code) === code);
      if (!g) return ctx.fail(404, 'GROUP_NOT_FOUND', '项目组不存在');

      // 权限：该组项目管理员本人（不是任意 PMA —— 否则 A 组管理员能激活 B 组的组）
      const dm = (Array.isArray(d.designatedMembers) ? d.designatedMembers : [])
        .find((x) => x && String(x.groupCode) === code);
      if (!dm || String(dm.projectAdminId) !== String(ctx.p.userId)) {
        return ctx.fail(403, 'PERMISSION_DENIED', '仅本组项目管理员可激活');
      }
      if (g.status !== 'DRAFT') {
        return ctx.fail(409, 'GROUP_NOT_ACTIVATABLE', `项目组已是 ${g.statusLabel || g.status}，不在建组阶段`);
      }
      if (!g.registration || typeof g.registration !== 'object') g.registration = {};
      const reg = g.registration;
      if (reg.activatedAt) return ctx.fail(409, 'GROUP_ALREADY_ACTIVATED', '该组已激活，无需重复核验');
      if (!reg.code || String(reg.code) !== inputCode) {
        return ctx.fail(400, 'INVALID_CODE', '验证码不正确');
      }
      if (reg.codeExpiresAt && Date.parse(reg.codeExpiresAt) < Date.parse(this.now())) {
        return ctx.fail(410, 'CODE_EXPIRED', '验证码已过期，请联系平台管理员重新生成');
      }

      const at = this.now();
      reg.activatedAt = at;
      reg.activatedBy = ctx.p.userId;
      reg.codeUsedAt = at;
      reg.code = null;              // 一次性：用过即清空，任何读路径都再也拿不到
      g.updatedAt = at;

      this.audit('GROUP_ACTIVATED', ctx.p, code, JSON.stringify({ groupCode: code, activatedBy: ctx.p.userId }));
      this.flush();
      return ctx.ok({ group: this.groupLifecycleView(g, { detail: true }), step: 2 });
    }

    // POST /api/v2/group/registration —— 提交立项资料（屏 02 第二步）
    if (method === 'POST' && p === '/api/v2/group/registration') {
      const code = body.groupCode == null ? '' : String(body.groupCode).trim();
      const g = (Array.isArray(d.groups) ? d.groups : []).find((x) => x && String(x.code) === code);
      if (!g) return ctx.fail(404, 'GROUP_NOT_FOUND', '项目组不存在');

      const dm = (Array.isArray(d.designatedMembers) ? d.designatedMembers : [])
        .find((x) => x && String(x.groupCode) === code);
      if (!dm || String(dm.projectAdminId) !== String(ctx.p.userId)) {
        return ctx.fail(403, 'PERMISSION_DENIED', '仅本组项目管理员可提交立项资料');
      }
      if (!g.registration || typeof g.registration !== 'object') g.registration = {};
      const reg = g.registration;
      if (!reg.activatedAt) return ctx.fail(409, 'GROUP_NOT_ACTIVATED', '请先完成验证码核验（第 1 步）');

      // 【重复提交判定 —— 这里原先是「submittedAt 有值就 409」的死锁】
      // 被平台驳回的组，submittedAt 仍然有值、reviewStatus='REJECTED'，
      // 于是 PMA 按审核意见改完资料再提交还是 409，永远出不去 —— 屏 02/06 的整条回路断死。
      // 正确口径：只有「PENDING（等审核）」与「APPROVED（已通过）」才算真的重复提交；
      // REJECTED 是「退回补件」，必须允许重新提交（下发重提分支，见下面 resubmit）。
      const prevReview = String(reg.reviewStatus || '');
      if (prevReview === 'PENDING' || prevReview === 'APPROVED') {
        return ctx.fail(409, 'REGISTRATION_ALREADY_SUBMITTED',
          prevReview === 'APPROVED' ? '立项资料已审核通过，无需重复提交' : '立项资料已提交，等待平台审核');
      }
      const resubmit = prevReview === 'REJECTED';

      const fullName = body.fullName == null ? '' : String(body.fullName).trim();
      const address = body.address == null ? '' : String(body.address).trim();
      const floor = body.floor == null ? '' : String(body.floor).trim();
      const areaNum = Number(body.area);
      // 入参校验放在「清旧审核结论」之前：重提时若参数不合法，旧数据必须原样保留，
      // 否则一次手滑就把上一轮的驳回意见和资料清空了（不可恢复）。
      if (!fullName || !address || !floor || !Number.isFinite(areaNum) || areaNum <= 0) {
        return ctx.fail(400, 'MISSING_FIELD', 'fullName / address / floor 必填且 area 须为正数');
      }

      const at = this.now();
      if (resubmit) {
        // 清掉上一轮审核结论：不清的话 reviewStatus 会带着 REJECTED 进新流程，
        // 屏 06 会读到上一轮的意见、且审核端点会一直判「非 PENDING」。
        reg.submittedAt = null;
        reg.submittedBy = null;
        reg.reviewStatus = null;
        reg.reviewedAt = null;
        reg.reviewedBy = null;
        reg.reviewNote = '';
      }
      reg.profile = { fullName, address, floor, area: areaNum };
      reg.submittedAt = at;
      reg.submittedBy = ctx.p.userId;
      reg.reviewStatus = 'PENDING';     // 第 3 步：待平台审核
      reg.submitCount = (Number(reg.submitCount) || 0) + 1;  // 第 N 次提交（审计可见）
      // 组的展示名同步成填写的项目全名，否则屏 04 总览里还是「PG-0xx 待定地区 全屋整装项目组」占位名
      g.name = fullName;
      g.updatedAt = at;

      this.audit('GROUP_REGISTRATION_SUBMITTED', ctx.p, code, JSON.stringify({
        groupCode: code, fullName, area: areaNum, submittedBy: ctx.p.userId,
        resubmit, submitCount: reg.submitCount,
      }));
      this.flush();
      return ctx.ok({ group: this.groupLifecycleView(g, { detail: true }), step: 3, resubmit });
    }

    // GET /api/v2/group/registration —— 立项资料只读回显（屏 02 刷新后补齐）
    //
    // 【为什么必须另开一个端点】GET /groups 的 registration 只投影 4 个字段，这是有意的裁剪：
    // 能读组列表的角色很多，而 profile 里的地址是业主自家门牌。但屏 02 的「资料只读回显」
    // 需要那四个字段 + 驳回意见，原先只能靠 POST 响应的 detail 视图补一次，一刷新就空 ——
    // 用户看到「列表接口不返回明细」，会以为提交的数据丢了。
    //
    // 【权限刻意窄于「组内成员」】地址属于业主隐私，能看的只有两种人：
    //   ① 填它的人 —— 该组 projectAdminId 本人；② 平台管理员。
    // 本组业主/设计/监理/供应商/AI 席位一律 403 PERMISSION_DENIED —— 不是「你不是本组成员」
    // 的归属问题，而是「这份资料不该给你看」的角色问题。判据用 designatedIds 的 PROJECT_ADMIN
    // 席位（全平台唯一的成员口径），不在端点里另读一遍 designatedMembers 字段。
    //
    // 【停组不拦】这是只读查询，停组冻结的是写操作。被停组的 PMA 更需要看到自己填过什么；
    // 口径与 GET /groups 一致 —— 那个列表在停组时同样照常下发。
    //
    // 【仍然不给 code / codeExpiresAt】保密约定不变。hasPendingCode 布尔就够前端判断
    //「这一步能不能做」，码本身任何读路径都拿不到（复用 groupRegistrationSummary，不重写判据）。
    if (method === 'GET' && p === '/api/v2/group/registration') {
      const rawCode = query.groupCode == null ? '' : String(query.groupCode).trim();
      if (!rawCode) return fail(400, 'SCOPE_REQUIRED', '缺少 groupCode 项目组编号');
      const groupCode = this.resolveProjectId(rawCode);
      if (!groupCode) return fail(404, 'GROUP_NOT_FOUND', '项目组不存在');

      const isOwnPma = this.designatedIds(groupCode)
        .some((x) => x.role === 'PROJECT_ADMIN' && x.userId === String(ctx.p.userId));
      if (ctx.p.role !== 'ADMIN' && !isOwnPma) {
        // 越权一律 403 且不返回任何资料字段，不做「组存在但你没资料」这类区分
        return fail(403, 'PERMISSION_DENIED', '仅本组项目管理员或平台管理员可查看立项资料');
      }

      const g = this.idx.groupsByCode.get(groupCode);
      const r = (g && g.registration) || {};
      // 4 字段口径只从 summary 取（activatedAt/submittedAt/reviewStatus/hasPendingCode）
      const summary = this.groupRegistrationSummary(g);
      this.audit('GROUP_REGISTRATION_VIEW', ctx.p, groupCode,
        `查看立项资料回显（profile=${r.profile ? '有' : '无'}）`);
      this.flush();
      return ok({
        groupCode: String(g.code),
        groupName: g.name || '',
        status: g.status || 'DRAFT',
        registration: {
          ...summary,
          // 明细：只对上面那两种人下发的三个字段
          profile: r.profile || null,        // 未提交 → null（前端据此渲染空表单，而不是报错）
          reviewNote: r.reviewNote || '',    // 驳回意见（PMA 按它改资料）
          submitCount: Number(r.submitCount) || 0,  // 第 N 次提交（重提后可看出改过几轮）
        },
      });
    }

    // POST /api/v2/admin/groups/{code}/review —— 立项资料审核（屏 06）
    //
    // 【通过 ≠ 开工】APPROVED 只写 registration.reviewStatus，组的 status **仍是 DRAFT**。
    // 「立项通过」和「项目启动」是两件事：屏 06 是平台管理员核资料，屏 08 才把组推成 ACTIVE。
    // 合进一个端点会让屏 06 的「通过」按钮顺手开工，屏 08 就没有存在意义了。
    let grpReview = m(/^\/api\/v2\/admin\/groups\/([A-Za-z0-9_-]+)\/review$/);
    if (method === 'POST' && grpReview) {
      const groupCode = this.resolveProjectId(grpReview[1]);
      if (!groupCode) return ctx.fail(404, 'GROUP_NOT_FOUND', '项目组不存在');

      // 写端点顺序照既有约定：停组 → 权限 → 业务前置
      if (SuspendGuard.isGroupSuspended(this.d, groupCode)) {
        return ctx.fail(403, 'GROUP_SUSPENDED', '项目组已停组，暂不能审核立项资料');
      }
      const gate = this.authorizeV2(ctx, { projectId: groupCode, requireProject: true });
      if (gate) return gate;
      if (ctx.p.role !== 'ADMIN') return ctx.fail(403, 'PERMISSION_DENIED', '仅平台管理员可审核立项资料');

      const g = this.idx.groupsByCode.get(groupCode);
      if (!g.registration || typeof g.registration !== 'object') g.registration = {};
      const reg = g.registration;
      if (String(reg.reviewStatus || '') !== 'PENDING') {
        return ctx.fail(409, 'NOT_PENDING_REVIEW', '该组立项资料不在待审核状态（可能未提交或已审结）');
      }

      const decision = body.decision == null ? '' : String(body.decision).trim().toUpperCase();
      if (!['APPROVED', 'REJECTED'].includes(decision)) {
        return ctx.fail(400, 'INVALID_DECISION', 'decision 仅支持 APPROVED / REJECTED');
      }
      const note = body.note == null ? '' : String(body.note).trim();
      // 驳回必须写意见：PMA 要靠它知道改哪里，空意见等于把人卡在原地（第 N 次盲改）
      if (decision === 'REJECTED' && !note) {
        return ctx.fail(400, 'NOTE_REQUIRED', '驳回必须填写审核意见（note）');
      }

      const at = this.now();
      reg.reviewStatus = decision;
      reg.reviewedAt = at;
      reg.reviewedBy = ctx.p.userId;
      reg.reviewNote = note;
      g.updatedAt = at;

      this.audit('GROUP_REGISTRATION_REVIEWED', ctx.p, groupCode, JSON.stringify({
        groupCode, decision, hasNote: !!note, byAdmin: true,
      }));
      this.flush();
      return ctx.ok({ group: this.groupLifecycleView(g, { detail: true }), reviewStatus: decision });
    }

    // POST /api/v2/admin/groups/{code}/transition —— 项目启动（屏 08）
    //
    // 本期只开 DRAFT → ACTIVE 这一条边。**状态机规则不在这里另写**：
    // 目标状态必须在 PROJECT_STATES 内、且必须是 PROJECT_TRANSITIONS.DRAFT 的合法后继
    //（auth.js 是唯一权威；另造一份规则就是第 4 次「同一口径两处实现」）。
    let grpTransition = m(/^\/api\/v2\/admin\/groups\/([A-Za-z0-9_-]+)\/transition$/);
    if (method === 'POST' && grpTransition) {
      const groupCode = this.resolveProjectId(grpTransition[1]);
      if (!groupCode) return ctx.fail(404, 'GROUP_NOT_FOUND', '项目组不存在');

      // D-S4：目标状态先归一 —— authorizeV2 的封存闸门要按目标区分（见下），
      // 所以 to 的取值必须提到闸门之前（取值是纯字符串处理，无副作用、无鉴权含义）。
      const to = body.to == null ? '' : String(body.to).trim().toUpperCase();
      if (SuspendGuard.isGroupSuspended(this.d, groupCode)) {
        return ctx.fail(403, 'GROUP_SUSPENDED', '项目组已停组，暂不能变更状态');
      }

      const g = this.idx.groupsByCode.get(groupCode);

      // 【按当前状态取合法后继，而不是硬编码 DRAFT】
      // 早先这里写死 `PROJECT_TRANSITIONS.DRAFT`，等于只开了 DRAFT→ACTIVE 一条边，
      // 而状态机本来有 DRAFT→ACTIVE→COMPLETED→WARRANTY→CLOSED 整条链。
      // 屏 14（竣工归档）要把组推成 COMPLETED、屏 20（竣工验收）要推 WARRANTY，
      // 硬编码会让它们撞 400 —— 而原因看起来像「目标状态非法」，极难查。
      const from = String(g.status || '');
      const successors = PROJECT_TRANSITIONS[from] || [];
      // 两种失败要分开，别都塞成 400：
      //   · 目标状态根本不存在（'FOO' / 空 / 小写带空格）→ 400 INVALID_TARGET，客户端参数错
      //   · 目标状态存在但当前状态转不过去（ACTIVE→ACTIVE、DRAFT→COMPLETED）
      //     → 409 INVALID_TRANSITION，这是状态冲突不是参数错，前端该提示「当前状态不允许」
      if (!PROJECT_STATES.includes(to)) {
        return ctx.fail(400, 'INVALID_TARGET',
          `目标状态不在枚举内：${JSON.stringify(String(body.to == null ? '' : body.to))}（可选 ${PROJECT_STATES.join(' / ')}）`);
      }
      if (!successors.includes(to)) {
        return ctx.fail(409, 'INVALID_TRANSITION',
          `${from} 不能直接转到 ${to}（当前合法后继：${successors.join(' / ') || '无，已是终态'}）`);
      }

      // 【顺序理由（D-S4）】状态机判定提到 authorizeV2 之前：
      //   authorizeV2 的封存闸门会对「已封存」的组回落 410 SEALED。若它先行，一个已封存
      //   的终态组（CLOSED）再做任何转移都会拿到 410「原资料不可读」—— 说得像「解封就能转」，
      //   而真实原因是「终态没有后继」。两者混为一谈会把排查引向错误方向。
      //   状态机判定只读内存里的组状态、不碰原资料，前置不会漏任何数据给非 ADMIN
      //（真正的权限闸门 authorizeV2 与 ADMIN 校验紧随其后，仍在任何写操作之前）。
      // 已封存组默认 410；仅当目标是 CLOSED（封存之后的收口动作）才放行，与 /api/admin 同口径
      const gate = this.authorizeV2(ctx, { projectId: groupCode, requireProject: true, allowSealed: to === 'CLOSED' });
      if (gate) return gate;
      if (ctx.p.role !== 'ADMIN') return ctx.fail(403, 'PERMISSION_DENIED', '仅平台管理员可启动项目组');

      // D-S4：与 /api/admin 的 EP-86 同一把闸 —— 未封存不得进终态「已归档」（规则在 closeGuard 一处）
      const v2SealGate = this.closeGuard(ctx, groupCode, to);
      if (v2SealGate) return v2SealGate;

      // 各转移的业务前置只加在真正需要的地方，其余交给调用方的业务端点保证：
      //   · DRAFT → ACTIVE：必须立项审核通过（组还是 DRAFT 不代表资料已核过）
      //   · 其余转移（竣工/维保/归档）由各自的业务动作（验收签署、归档）驱动，
      //     在这里加条件会让「谁有权让项目竣工」变成端点里的隐藏规则
      if (from === 'DRAFT' && to === 'ACTIVE') {
        if (String((g.registration || {}).reviewStatus || '') !== 'APPROVED') {
          return ctx.fail(409, 'REVIEW_NOT_APPROVED', '立项资料尚未通过审核，不能启动项目');
        }
      }

      const at = this.now();
      g.status = to;
      g.statusLabel = PROJECT_STATE_LABELS[to] || to;  // 中文标签只从全量映射取，不在端点里写死
      if (from === 'DRAFT' && to === 'ACTIVE') g.activatedToActiveAt = at;
      g.updatedAt = at;

      this.audit(from === 'DRAFT' ? 'GROUP_STARTED' : 'GROUP_STATUS_CHANGED', ctx.p, groupCode,
        JSON.stringify({ groupCode, from, to, byAdmin: true }));
      this.flush();
      return ctx.ok({ group: this.groupLifecycleView(g, { detail: true }) });
    }

    // GET /api/v2/groups/{code}/members —— 组席位与成员（屏 10）
    let grpMembersV2 = m(/^\/api\/v2\/groups\/([A-Za-z0-9_-]+)\/members$/);
    if (method === 'GET' && grpMembersV2) {
      const groupCode = this.resolveProjectId(grpMembersV2[1]);
      if (!groupCode) return ctx.fail(404, 'GROUP_NOT_FOUND', '项目组不存在');
      // 停组 → 权限 → 业务前置（读端点也一致）：组冻结期间名单/席位数一并不下发。
      // 与 M4 自洽：停组组的管理员本来就被禁登，能读到这份名单的只剩轮转账号的其他人。
      if (SuspendGuard.isGroupSuspended(this.d, groupCode)) {
        return ctx.fail(403, 'GROUP_SUSPENDED', '项目组已停组，暂不能查看席位与成员');
      }
      const a = this.authorizeV2(ctx, { projectId: groupCode, requireProject: true });
      if (a) return a;
      // 越权一律 403 且不返回明文：他组账号既看不到名单、也数不出席位数
      if (ctx.p.role !== 'ADMIN' && !this.isDesignated(groupCode, ctx.p.userId)) {
        return ctx.fail(403, 'PERMISSION_DENIED', '仅本项目组成员可查看席位与成员');
      }
      return ok(this.groupSeatsView(groupCode));
    }

    // =========================================================================
    // 屏 41 / 43 / 44：停组（横向冻结）与施工进度三色灯
    //
    //   GET  /api/v2/group/{code}/week-cards   周施工计划卡（屏 43 / 44 共用）—— 纯读聚合，不写库
    //   GET  /api/v2/progress/traffic-light    按工种三色灯（屏 44，比卡片粗一级）—— 纯读聚合
    //   POST /api/v2/group/{code}/suspend      停组（屏 41）—— 仅 ADMIN
    //   POST /api/v2/group/{code}/resume       恢复（屏 41）—— 仅 ADMIN
    //
    // 【灯色规则只此一份】见文件顶部 trafficLightOf / worstLightOf，两个读端点共用。
    // =========================================================================

    // GET /api/v2/group/{code}/week-cards —— 本周施工计划卡（屏 43 施工日报 / 屏 44 周看板）
    //
    // 【这是纯读聚合：不写库、不写审计】读接口写审计会把「谁看了看看板」灌进审计流，
    // 500 条上限的审计环很快被浏览行为挤掉，真正的写事件（停组、签约、封存）反而查不到。
    let weekCards = m(/^\/api\/v2\/group\/([A-Za-z0-9_-]+)\/week-cards$/);
    if (method === 'GET' && weekCards) {
      const groupCode = this.resolveProjectId(weekCards[1]);
      if (!groupCode) return fail(404, 'GROUP_NOT_FOUND', '项目组不存在');
      // 停组期间看板一并冻结：与 GET /groups/{code}/members 同口径（组冻结 → 业务数据不下发）
      if (SuspendGuard.isGroupSuspended(this.d, groupCode)) {
        return fail(403, 'GROUP_SUSPENDED', '项目组已停组，暂不能查看施工进度');
      }
      // 本组指定成员 + ADMIN（needDesignatedMember 内部即 isDesignated；adminExempt 只放 ADMIN）
      const a = this.authorizeV2(ctx, { projectId: groupCode, requireProject: true, needDesignatedMember: true, adminExempt: true });
      if (a) return a;

      const legacyProjectId = this.legacyProjectIdOf(groupCode);
      const win = this.weekWindowOf(requestToday(query, this.now()), query.weeks);
      // 组未绑定旧项目（种子 PG-003 起）→ 返回空 cards，**不报错**：
      // 「这个组还没有施工进度」是正常业务态，不是 404/500。
      const rows = legacyProjectId ? this.progressRowsOf(groupCode) : [];

      // 进卡规则 = ① ∪ ②：
      //   ① 计划区间与 [weekStart, weekEnd] 相交 —— 本周要干的活
      //   ② 未完成且 planEnd 早于本周 —— 逾期遗留节点继续留在看板上
      // 【为什么必须有 ②】红灯规则是「今天 > planEnd 且 percent < 100」。若只保留 ①，
      // 逾期节点一进入下一周就从看板消失：逾期越久越看不见，红灯只能在「计划结束日恰好
      // 落在本周中间」的那几天亮一下 —— 等于把最该被看见的问题藏起来。
      const inWindow = (row) => {
        const s = dateOnly(row.planStart);
        const e = dateOnly(row.planEnd);
        const percent = Number(row.percent) || 0;
        if (!s && !e) return true;                       // 起止都缺失：无法证明不在本周，保留
        if (!e) return s <= win.weekEnd;                 // 只有开始：还没开始过就还没到
        if (percent < 100 && e < win.weekStart) return true;  // ② 逾期未完工
        if (!s) return e >= win.weekStart;
        return s <= win.weekEnd && e >= win.weekStart;   // ① 本周相交
      };

      // done = status 为 DONE 的卡片数（屏 43 的「已完成卡片」KPI）；
      // 当前规则下 DONE 恒为 GREY，故 done 与 grey 数值相同——但语义不同：
      // 将来若出现「已取消」之类的灰灯，两者就会分开，届时不改契约也不会算错。
      const summary = { total: 0, done: 0, green: 0, amber: 0, red: 0, grey: 0 };
      // 展示序：planEnd 升序（最紧急的排最前），无 planEnd 的排末尾。
      // 这只是渲染顺序，不影响任何判定——灯色在入卡时已算好，不随排序变化。
      const cards = rows.filter(inWindow).map((row) => {
        const tl = trafficLightOf(row, win.today, { amberWindowDays: amberWindowDaysOf(this) });
        const percent = Number(row.percent) || 0;
        summary.total += 1;
        if (tl.status === 'DONE') summary.done += 1;
        if (tl.light === 'GREEN') summary.green += 1;
        else if (tl.light === 'AMBER') summary.amber += 1;
        else if (tl.light === 'RED') summary.red += 1;
        else summary.grey += 1;
        return {
          id: row.id,
          node: String(row.node || ''),
          trade: tradeOfNode(row.node),
          percent,
          planEnd: row.planEnd || null,
          status: tl.status,
          light: tl.light,
          note: maskSensitive(String(row.note || '')),
        };
      }).sort((x, y) => String(x.planEnd || '9999-99-99').localeCompare(String(y.planEnd || '9999-99-99')));

      return ok({
        groupCode, legacyProjectId,
        weekStart: win.weekStart, weekEnd: win.weekEnd, weeks: win.weeks,
        cards, summary,
      });
    }

    // GET /api/v2/progress/traffic-light —— 按工种聚合的三色灯（屏 44）
    //
    // 比 week-cards 粗一级：同一工种的多条 progress 收成一行，屏 44 的「水电 / 瓦木 / 油漆」
    // 三行表格就是它。判定仍走 trafficLightOf（与卡片同源），只是多了 avg 与「取最差」。
    if (method === 'GET' && p === '/api/v2/progress/traffic-light') {
      const raw = query.projectId == null ? '' : String(query.projectId).trim();
      // 必须带 projectId（= groupCode）：没有组上下文就无从判「你能看哪一组」，
      // 也绝不能退化成「把全平台进度都给你」。
      if (!raw) return fail(400, 'SCOPE_REQUIRED', '缺少 projectId 项目组上下文（= groupCode）');
      const groupCode = this.resolveProjectId(raw);
      if (!groupCode) return fail(400, 'SCOPE_REQUIRED', '项目组上下文无效');
      if (SuspendGuard.isGroupSuspended(this.d, groupCode)) {
        return fail(403, 'GROUP_SUSPENDED', '项目组已停组，暂不能查看施工进度');
      }
      const a = this.authorizeV2(ctx, { projectId: groupCode, requireProject: true, needDesignatedMember: true, adminExempt: true });
      if (a) return a;

      const today = requestToday(query, this.now());
      const rows = this.progressRowsOf(groupCode);
      const byTrade = new Map();
      const summary = { total: rows.length, green: 0, amber: 0, red: 0, grey: 0 };
      for (const row of rows) {
        const trade = tradeOfNode(row.node);
        const tl = trafficLightOf(row, today, { amberWindowDays: amberWindowDaysOf(this) });
        if (!byTrade.has(trade)) byTrade.set(trade, { trade, nodes: 0, sumPercent: 0, lights: [] });
        const bucket = byTrade.get(trade);
        bucket.nodes += 1;
        bucket.sumPercent += Number(row.percent) || 0;
        bucket.lights.push(tl.light);
        if (tl.light === 'GREEN') summary.green += 1;
        else if (tl.light === 'AMBER') summary.amber += 1;
        else if (tl.light === 'RED') summary.red += 1;
        else summary.grey += 1;
      }
      const rank = (t) => { const i = TRADE_ORDER.indexOf(t); return i < 0 ? TRADE_ORDER.length : i; };
      const items = [...byTrade.values()]
        .sort((x, y) => rank(x.trade) - rank(y.trade))
        .map((b) => ({
          trade: b.trade,
          nodes: b.nodes,
          // 均值为整数（屏 44 展示「完成率 %」，小数位没有业务含义）
          avgPercent: b.nodes ? Math.round(b.sumPercent / b.nodes) : 0,
          // 最差灯：RED > AMBER > GREEN > GREY。一行里只要有一个节点逾期，整个工种就是红灯——
          // 取平均会把「2 个节点里 1 个彻底逾期」稀释成黄色，正是要避免的误报平安。
          worstLight: worstLightOf(b.lights),
          lights: b.lights,
        }));
      return ok({ groupCode, items, summary });
    }

    // POST /api/v2/group/{code}/suspend —— 停组（屏 41）· 仅 ADMIN
    //
    // 【关键设计：写 groupStatus，不动 status】
    // PROJECT_TRANSITIONS 里没有 SUSPENDED 的进/出边（DRAFT→ACTIVE→COMPLETED→WARRANTY→CLOSED），
    // 停组是「横向冻结」而不是生命周期的一步。若写 status='SUSPENDED'：
    //   · 组的生命周期状态丢失 —— 一个 ACTIVE 组恢复时不知道该回 ACTIVE 还是 DRAFT；
    //   · 恢复只能在端点里硬编码「回 ACTIVE」，WARRANTY 组一停一恢复就被改成 ACTIVE。
    // 而 SuspendGuard 本来就读 `g.groupStatus || g.status`（优先 groupStatus），
    // 这条既有路径让「停组」与「生命周期」两个事实各存一列、互不覆盖。
    let grpSuspend = m(/^\/api\/v2\/group\/([A-Za-z0-9_-]+)\/suspend$/);
    if (method === 'POST' && grpSuspend) {
      const groupCode = this.resolveProjectId(grpSuspend[1]);
      if (!groupCode) return fail(404, 'GROUP_NOT_FOUND', '项目组不存在');
      // 上下文校验（不传 needDesignatedMember：停组是平台动作，不要求操作者是本组成员）。
      // allowSealed: true —— 已封存组的停/恢复只写 groups 行的冻结字段，不碰封存包内容；
      // 不放开会先撞 410 SEALED，把真正的语义（已 CLOSED → 409 GROUP_TERMINAL）盖掉。
      const gate2 = this.authorizeV2(ctx, { projectId: groupCode, requireProject: true, allowSealed: true });
      if (gate2) return gate2;
      // 仅 ADMIN：屏 41 的角色是项目管理员（PMA），前端会把按钮置灰并说明，
      // 但服务端必须自己拦 —— 前端置灰只是体验层（架构 §安全边界）。
      if (ctx.p.role !== 'ADMIN') return fail(403, 'PERMISSION_DENIED', '仅平台管理员可停组');

      const g = this.idx.groupsByCode.get(groupCode);
      // 终态保护先于幂等判定：CLOSED 组的「已停」与否都无所谓，它是归档终态，不该被再冻结一次。
      if (String(g.status || '') === 'CLOSED') {
        return fail(409, 'GROUP_TERMINAL', '项目组已归档（CLOSED），不能再停组');
      }
      // 封存保护：封存包里是该组全部业务资料的最终快照，停组会改变组的可访问性口径，
      // 等于在快照之外制造一个「封存时未记录」的状态。封存是不可逆动作，此后再改访问权限
      // 会让「封存时刻的系统状态」无法复现 —— 所以封存组一律拒绝停组。
      // 注意：这条必须放在 allowSealed:true 的闸门之后、幂等判定之前，否则会被 410 抢先。
      if (g.sealedPackageId) {
        return fail(409, 'GROUP_SEALED', '项目组已封存，不可停组');
      }
      // 幂等：已停组再停 → 409（不重复写、不刷新 suspendedAt，否则「停了多久」会被反复重置）
      if (SuspendGuard.isGroupSuspended(this.d, groupCode)) {
        return fail(409, 'ALREADY_SUSPENDED', '项目组已处于停组状态');
      }
      const reason = body && body.reason != null ? String(body.reason).trim() : '';
      if (!reason) return fail(400, 'REASON_REQUIRED', '停组必须填写原因（reason）');
      if (reason.length < 2) return fail(400, 'REASON_TOO_SHORT', '停组原因至少 2 个字');
      // 200 字上限：reason 会进审计 detail 与组行，防止一条请求把库和审计撑坏
      const reasonCut = reason.slice(0, 200);

      const at = this.now();
      g.groupStatus = 'SUSPENDED';
      g.suspendedAt = at;
      g.suspendedBy = ctx.p.userId;
      g.suspendedReason = reasonCut;
      // g.status / g.statusLabel 一律不动（见上方注释）：恢复时才回得去原本的生命周期
      g.updatedAt = at;

      this.audit('GROUP_SUSPENDED', ctx.p, groupCode, JSON.stringify({
        groupCode, reason: reasonCut, byAdmin: true, lifecycleStatus: String(g.status || ''),
      }));
      this.flush();
      return ok({ group: this.groupSuspendView(g), suspended: true });
    }

    // POST /api/v2/group/{code}/resume —— 恢复（屏 41）· 仅 ADMIN
    //
    // 恢复 = 删掉 groupStatus（回到「无冻结态」），因此 SuspendGuard 自动回落到 status。
    // 不写 groupStatus='ACTIVE'：把冻结态写成 ACTIVE 会让「这个组从来没被停过」
    // 与「停过又恢复了」在数据上完全同形，且 ACTIVE 是生命周期值、不是冻结态值。
    let grpResume = m(/^\/api\/v2\/group\/([A-Za-z0-9_-]+)\/resume$/);
    if (method === 'POST' && grpResume) {
      const groupCode = this.resolveProjectId(grpResume[1]);
      if (!groupCode) return fail(404, 'GROUP_NOT_FOUND', '项目组不存在');
      const gate3 = this.authorizeV2(ctx, { projectId: groupCode, requireProject: true, allowSealed: true });
      if (gate3) return gate3;
      if (ctx.p.role !== 'ADMIN') return fail(403, 'PERMISSION_DENIED', '仅平台管理员可恢复项目组');

      const g = this.idx.groupsByCode.get(groupCode);
      // 封存保护（与 suspend 对称）：封存组不允许恢复。恢复会 delete groupStatus，
      // 改变组的可访问性，同样破坏「封存时刻的系统状态可复现」这一前提。
      if (g.sealedPackageId) {
        return fail(409, 'GROUP_SEALED', '项目组已封存，不可恢复');
      }
      if (!SuspendGuard.isGroupSuspended(this.d, groupCode)) {
        return fail(409, 'NOT_SUSPENDED', '项目组当前不在停组状态');
      }
      const at = this.now();
      // delete 而不是置空串：SuspendGuard 用 `g.groupStatus || g.status` 取值，
      // 空串会 falsy 回落到 status（结果也对），但留着空串会让「是否有冻结记录」变得不可判。
      delete g.groupStatus;
      g.resumedAt = at;
      g.resumedBy = ctx.p.userId;
      // 保留 suspendedAt/suspendedBy/suspendedReason 作为历史痕迹（屏 41 事后追溯用），
      // 也保留 status 原值：它从头到尾没被动过。
      g.updatedAt = at;

      this.audit('GROUP_RESUMED', ctx.p, groupCode, JSON.stringify({
        groupCode, byAdmin: true, lifecycleStatus: String(g.status || ''),
        suspendedAt: g.suspendedAt || null, suspendedReason: g.suspendedReason || '',
      }));
      this.flush();
      return ok({ group: this.groupSuspendView(g), suspended: false });
    }

    // ===== B. 项目组与人员搜索（EP-13~17） =====
    if (method === 'GET' && p === '/api/groups/stats') {
      const a = this.authorizeV2(ctx, { requireProject: false }); if (a) return a;
      const all = d.groups || [];
      const byStatus = {}, byRole = {};
      for (const g of all) byStatus[g.status || 'UNKNOWN'] = (byStatus[g.status || 'UNKNOWN'] || 0) + 1;
      for (const a2 of (d.groupAccounts || [])) byRole[a2.role] = (byRole[a2.role] || 0) + 1;
      return ok({ total: all.length || 30, byStatus, myGroups: this.visibleGroups(ctx.p).length, byRole });
    }
    if (p === '/api/groups' && method === 'GET') {
      const a = this.authorizeV2(ctx, { requireProject: false }); if (a) return a;
      const visible = this.visibleGroups(ctx.p);
      let rows = (d.groups || []).filter((g) => visible.includes(String(g.code)));
      if (query.q) { const q = String(query.q).toLowerCase(); rows = rows.filter((g) => [g.code, g.name, g.region, g.legacyProjectId].some((v) => String(v || '').toLowerCase().includes(q))); }
      if (query.status) rows = rows.filter((g) => g.status === query.status);
      if (query.region) rows = rows.filter((g) => String(g.region || '').includes(String(query.region)));
      if (query.projectId) rows = rows.filter((g) => g.code === String(query.projectId) || g.id === String(query.projectId));
      rows.sort((x, y) => String(x.code || '').localeCompare(String(y.code || '')));
      const { page, size } = this.pageArgs(query, 20, 100);
      const items = rows.slice((page - 1) * size, page * size).map((g) => {
        const detail = this.designatedIds(g.code);
        const base = {
          id: g.id, code: g.code, name: g.name, region: g.region, status: g.status,
          statusLabel: g.statusLabel || g.status,
          // EP-86：组级状态与封存计时（seed 未预置时以 status 兼容，推进后由端点运行时写入）
          groupStatus: g.groupStatus || g.status, completedAt: g.completedAt || null,
          sealedAt: g.sealedAt || null, sealedPackageId: g.sealedPackageId || null,
          legacyProjectId: g.legacyProjectId || null,
          // 方案 B：走统一入口（本处原为 detail.length || g.memberCount || 0）。
          // 虽然 detail 已由 designatedIds 算出，与 liveMemberCount 同源，
          // 但两个口径分散在两地会再次漂移，故统一收敛到 liveMemberCount。
          memberCount: this.liveMemberCount(g.code), createdAt: g.createdAt,
          // 组建进度只暴露三个字段（见 groupRegistrationSummary 注释）：
          // 激活码与过期时间绝不下发 —— 否则任何能读组列表的角色都能接管别人的新组
          registration: this.groupRegistrationSummary(g),
        };
        if (ctx.p.role === 'ADMIN') {
          const dm = this.idx.membersByProjectId.get(String(g.code));
          base.designatedMembers = dm && !Array.isArray(dm._flat) ? { ...dm } : { members: detail.map((x) => ({ userId: x.userId, role: x.role, groupRole: x.groupRole })) };
        } else {
          // T-10：非 ADMIN 不下发他人 userId 全量，仅 memberCount + 本人角色摘要
          const mine = detail.find((x) => x.userId === ctx.p.userId);
          base.designatedMembers = null;
          base.myGroupRole = mine ? mine.groupRole : null;
        }
        const shaped = this.shapeV2('groups', base, ctx.p.role);
        if (shaped && ctx.p.role !== 'ADMIN') {
          // T-10 本人角色摘要：显式覆盖，保证不依赖 data 侧 shapeRecord 的裁剪实现
          const mine = detail.find((x) => x.userId === ctx.p.userId);
          shaped.selfGroupRole = mine ? (mine.role || mine.groupRole) : null;
        }
        return shaped;
      });
      this.audit('GROUP_VIEW', ctx.p, '-', `查阅项目组 ${rows.length} 个`);
      this.flush();
      return ok({ items, total: rows.length, page, size, columns: ['code', 'name', 'region', 'status', 'statusLabel', 'memberCount', 'createdAt'] });
    }
    let gmem = m(/^\/api\/groups\/([A-Za-z0-9_-]+)\/members$/);
    if (method === 'GET' && gmem) {
      const code = this.resolveProjectId(gmem[1]);
      if (!code) return fail(404, 'NOT_FOUND', '项目组不存在');
      const a = this.authorizeV2(ctx, { projectId: code, requireProject: true }); if (a) return a;
      if (ctx.p.role !== 'ADMIN' && !this.isDesignated(code, ctx.p.userId)) return fail(403, 'PROJECT_OUT_OF_SCOPE', '无权访问该项目组成员');
      let rows = this.groupMembersDetail(code);
      if (query.role) rows = rows.filter((x) => x.role === String(query.role).toUpperCase());
      if (query.q) { const q = String(query.q).toLowerCase(); rows = rows.filter((x) => [x.name, x.userId, x.roleLabel].some((v) => String(v || '').toLowerCase().includes(q))); }
      const { page, size } = this.pageArgs(query, 20, 100);
      return ok({ items: rows.slice((page - 1) * size, page * size), total: rows.length, page, size });
    }
    let gone = m(/^\/api\/groups\/([A-Za-z0-9_-]+)$/);
    if (method === 'GET' && gone) {
      const code = this.resolveProjectId(gone[1]);
      if (!code) return fail(404, 'NOT_FOUND', '项目组不存在');
      const a = this.authorizeV2(ctx, { projectId: code, requireProject: true }); if (a) return a;
      if (ctx.p.role !== 'ADMIN' && !this.isDesignated(code, ctx.p.userId)) return fail(403, 'PROJECT_OUT_OF_SCOPE', '无权访问该项目组');
      const g = this.idx.groupsByCode.get(code);
      // EP-14 同步补组级状态/封存计时字段（与 EP-13 一致，兼容 seed 未预置）
      const detail = this.shapeV2('groups', {
        ...g, groupStatus: g.groupStatus || g.status, completedAt: g.completedAt || null,
        sealedAt: g.sealedAt || null, sealedPackageId: g.sealedPackageId || null,
      }, ctx.p.role);
      this.audit('GROUP_VIEW', ctx.p, code, `查看项目组 ${code}`);
      this.flush();
      return ok({ item: { ...detail, members: this.groupMembersDetail(code) } });
    }
    if (method === 'GET' && p === '/api/people/search') {
      const projectId = String(query.projectId || query.groupId || '');
      if (!projectId) return fail(400, 'SCOPE_REQUIRED', '人员搜索必须携带 projectId 或 groupId');
      const code = this.resolveProjectId(projectId);
      if (!code) return fail(400, 'SCOPE_REQUIRED', '项目组上下文无效');
      const a = this.authorizeV2(ctx, { projectId: code, requireProject: true }); if (a) return a;
      if (ctx.p.role !== 'ADMIN' && !this.isDesignated(code, ctx.p.userId)) return fail(403, 'NOT_GROUP_MEMBER', '非本项目组指定成员');
      // 候选集 = designatedMembers(projectId) − 自己；绝不返回全平台 201 账号、绝不跨组
      let rows = this.groupMembersDetail(code).filter((x) => x.userId !== ctx.p.userId);
      if (query.role) rows = rows.filter((x) => x.role === String(query.role).toUpperCase());
      if (query.q) { const q = String(query.q).toLowerCase(); rows = rows.filter((x) => [x.name, x.userId, x.roleLabel].some((v) => String(v || '').toLowerCase().includes(q))); }
      const { page, size } = this.pageArgs(query, 20, 100);
      this.audit('PEOPLE_SEARCH', ctx.p, code, `人员搜索 q=${query.q || ''}`);
      this.flush();
      return ok({ items: rows.slice((page - 1) * size, page * size).map((x) => ({ ...x, groupCode: code })), total: rows.length, page, size, hint: '候选集=本项目组指定成员−自己' });
    }

    // ===== C. 客服浮窗 / 附件（EP-28~33） =====
    if (p === '/api/service/chat' && method === 'GET') {
      const a = this.authorizeV2(ctx, { requireProject: false }); if (a) return a;
      const all = d.serviceChats || [];
      let ticketId = query.ticketId ? String(query.ticketId) : null;
      if (!ticketId) {
        const mine = all.filter((c) => c.ownerId === ctx.p.userId);
        ticketId = mine.length ? mine[mine.length - 1].ticketId : null;
      } else if (ctx.p.role !== 'ADMIN' && !all.some((c) => c.ticketId === ticketId && c.ownerId === ctx.p.userId)) {
        return fail(403, 'PERMISSION_DENIED', '无权查看该工单');
      }
      const rows = all.filter((c) => c.ticketId === ticketId);
      const ticket = rows.length ? { id: ticketId, status: rows[rows.length - 1].status || 'OPEN', createdAt: rows[0].createdAt, ownerId: rows[0].ownerId } : null;
      const { page, size } = this.pageArgs(query, 20, 100);
      const items = rows.slice((page - 1) * size, page * size).map((c) => this.shapeV2('serviceChats', c, ctx.p.role)).filter(Boolean);
      return ok({ ticket, items, total: rows.length, page, size });
    }
    if (p === '/api/service/chat' && method === 'POST') {
      const a = this.authorizeV2(ctx, { requireProject: false }); if (a) return a;
      const content = String(body.content || '');
      if (!content.trim()) return fail(400, 'MISSING_FIELD', '缺少 content');
      const ticketId = body.ticketId ? String(body.ticketId) : this.newV2Id('tkt');
      const attach = Array.isArray(body.attachmentIds) ? body.attachmentIds.map(String) : [];
      const rr = ruleReply(content);
      const status = rr.ruleKey ? 'AUTO_REPLIED' : 'WAITING_HUMAN';
      // QA-F02：serviceChats 落库行补 projectId（与 SEAL_COLLECTIONS 按 projectId 过滤对齐，
      // 封存包计入 typeCounts、封存事务可清空；不带 projectId 的行为无主数据，封存自然跳过）
      const chatPid = String(body.projectId || '');
      const msg = { id: this.newV2Id('cht'), projectId: chatPid, ticketId, ownerId: ctx.p.userId, role: 'USER', content: maskSensitive(content), attachmentIds: attach, createdAt: this.now(), status, traceId: ctx.traceId };
      const bot = { id: this.newV2Id('cht'), projectId: chatPid, ticketId, ownerId: ctx.p.userId, role: 'BOT', content: maskSensitive(rr.reply), attachmentIds: [], ruleKey: rr.ruleKey, createdAt: this.now(), status, auto: true, traceId: ctx.traceId };
      if (!Array.isArray(d.serviceChats)) d.serviceChats = [];
      d.serviceChats.push(msg, bot);
      for (const fid of attach) { const att = this.idx.attachmentsById.get(fid); if (att) { att.refType = 'serviceChats'; att.refId = msg.id; } }
      // 当日归档（文字/照片按 projectId）
      if (chatPid || attach.length) {
        this.recordDailyAuto({ projectId: chatPid, texts: [{ content, at: msg.createdAt }], photoFileIds: attach, trigger: 'SERVICE' }, ctx);
      }
      this.audit('SERVICE_CHAT', ctx.p, ticketId, `客服工单 ${ticketId} 规则应答 ${rr.ruleKey || 'WAITING_HUMAN'}`);
      this.flush(); this.buildRuntimeIndex();
      return ok({ message: this.shapeV2('serviceChats', msg, ctx.p.role), reply: { content: bot.content, ruleKey: rr.ruleKey, auto: true }, ticket: { id: ticketId, status }, notice: '规则式应答，未调用大模型' });
    }
    if (p === '/api/files/upload' && method === 'POST') {
      const a = this.authorizeV2(ctx, { requireProject: false }); if (a) return a;
      const { fileName, mime, size, base64, projectId, category, refType, refId } = body;
      if (!fileName || !mime || !base64) return fail(400, 'MISSING_FIELD', '缺少 fileName / mime / base64');
      if (!UPLOAD_MIME_WHITELIST.some((rx) => rx.test(String(mime)))) return fail(415, 'UNSUPPORTED_MEDIA_TYPE', '不支持的 MIME 类型（禁用压缩包）');
      // base64 回环校验长度
      let buf;
      try { buf = Buffer.from(String(base64), 'base64'); } catch { return fail(400, 'INVALID_BASE64', 'base64 非法'); }
      if (buf.toString('base64').replace(/=+$/, '') !== String(base64).replace(/=+$/, '')) return fail(400, 'INVALID_BASE64', 'base64 回环校验失败');
      if (buf.length > 6 * 1024 * 1024) return fail(413, 'FILE_TOO_LARGE', '单文件超过 6MB');
      if (Number(size) > 0 && Math.abs(Number(size) - buf.length) > Math.max(1024, buf.length * 0.05)) return fail(400, 'INVALID_BASE64', 'size 与二进制长度不一致');
      const pid = String(projectId || '');
      if (pid) {
        const a2 = this.authorizeV2(ctx, { projectId: pid, requireProject: true }); if (a2) return a2;
        if (ctx.p.role !== 'ADMIN' && !this.isDesignated(pid, ctx.p.userId)) return fail(403, 'PROJECT_OUT_OF_SCOPE', 'projectId 不在可见组范围');
      }
      const cat = ATTACHMENT_CATEGORIES.includes(String(category || 'DOC')) ? String(category || 'DOC') : 'DOC';
      const attId = this.newV2Id('att');
      const diskKey = `${attId}${extForMime(mime)}`;
      try { fs.mkdirSync(FILES_DIR_LOCAL, { recursive: true }); fs.writeFileSync(path.join(FILES_DIR_LOCAL, diskKey), buf); }
      catch { return fail(500, 'INTERNAL_ERROR', '附件落盘失败'); }
      const att = { id: attId, fileName: maskSensitive(String(fileName)), mime: String(mime), size: buf.length, diskKey, ownerId: ctx.p.userId, projectId: pid || null, category: cat, refType: refType || null, refId: refId || null, createdAt: this.now(), traceId: ctx.traceId };
      if (!Array.isArray(d.attachments)) d.attachments = [];
      d.attachments.push(att);
      this.audit('FILE_UPLOAD', ctx.p, attId, `上传 ${att.fileName} ${buf.length}字节`);
      this.flush(); this.buildRuntimeIndex();
      if (cat === 'PHOTO' || cat === 'DAILY') this.recordDailyAuto({ projectId: pid, texts: [], photoFileIds: [attId], trigger: 'UPLOAD' }, ctx);
      return ok({ item: this.shapeV2('attachments', att, ctx.p.role), notice: '已落盘；下载需通过权限校验' });
    }
    let fone = m(/^\/api\/files\/([A-Za-z0-9_-]+)$/);
    if (method === 'GET' && fone) {
      const att = this.idx.attachmentsById.get(fone[1]);
      if (!att || !this.fileVisible(att, ctx.p)) return fail(404, 'NOT_FOUND', '文件不存在');
      return ok({ item: { ...this.shapeV2('attachments', att, ctx.p.role), downloadable: true } });
    }

    // ===== D. 9 类档案（EP-34~41，54 格 ACL + 写 ⊆ 读） =====
    if (method === 'GET' && p === '/api/archives/types') {
      const a = this.authorizeV2(ctx, { requireProject: false }); if (a) return a;
      const allowed = this.visibleArchiveTypes(ctx.p.role);
      return ok({ total: ARCHIVE_TYPES.length, items: ARCHIVE_TYPES.map((t) => ({ type: t, label: ARCHIVE_LABELS[t] || t, visible: allowed.includes(t) })), allowedTypes: allowed });
    }
    if (p === '/api/archives' && method === 'GET') {
      const projectId = String(query.projectId || '');
      if (!projectId) return fail(400, 'SCOPE_REQUIRED', '档案检索必须携带 projectId');
      // 窗口准入（M2）：/api/archives 是单端点按 type 分流，窗口必须按 type 动态取。
      // type 缺省时不传 window（返回该用户可见的全部类型，无法定单一窗口）。
      // 同时把 type 传给 authorizeV2，让第 ⑦ 步（档案层）先于第 ⑧ 步（窗口层）生效 ——
      // 否则同一请求对不同角色会给出不同 errCode（档案层被跳过时只有窗口层能拦）。
      const a = this.authorizeV2(ctx, { projectId, requireProject: true,
        type: query.type ? String(query.type) : undefined,
        window: query.type ? WindowACL.windowForArchiveType(String(query.type)) : undefined,
        windowAction: 'r' }); if (a) return a;
      if (ctx.p.role !== 'ADMIN' && !this.isDesignated(projectId, ctx.p.userId)) return fail(403, 'PROJECT_OUT_OF_SCOPE', '越出可见项目范围');
      let rows = this.activeArchives().filter((x) => x.projectId === projectId);
      const allowed = this.visibleArchiveTypes(ctx.p.role);
      if (query.type) {
        rows = rows.filter((x) => x.type === String(query.type));
      } else rows = rows.filter((x) => allowed.includes(x.type));
      if (query.status) rows = rows.filter((x) => x.status === query.status);
      if (query.q) { const q = String(query.q).toLowerCase(); rows = rows.filter((x) => JSON.stringify(x).toLowerCase().includes(q)); }
      rows.sort((x, y) => String(x.createdAt || '').localeCompare(String(y.createdAt || '')));
      const { page, size } = this.pageArgs(query, 20, 100);
      const items = rows.slice((page - 1) * size, page * size).map((x) => this.shapeV2('archives', x, ctx.p.role)).filter(Boolean);
      this.audit('ARCHIVE_VIEW', ctx.p, projectId, `查阅档案 ${rows.length} 条`);
      this.flush();
      return ok({ items, total: rows.length, page, size, allowedTypes: allowed });
    }
    if (p === '/api/archives' && method === 'POST') {
      const projectId = String(body.projectId || ''); const type = String(body.type || '');
      if (!projectId || !type || !body.title) return fail(400, 'MISSING_FIELD', '缺少 projectId / type / title');
      if (!ARCHIVE_TYPES.includes(type)) return fail(400, 'MISSING_FIELD', '档案 type 不合法');
// 窗口准入（M2）：按 type 动态取列（POST 必经 type 校验，此处必非空）
      const a = this.authorizeV2(ctx, { projectId, type, action: 'w', needDesignatedMember: true, adminExempt: true,
        window: WindowACL.windowForArchiveType(type), windowAction: 'w' }); if (a) return a;
      const version = String(body.version || 'v1');
      // 已软删的档案不参与「同类同版本重复」判定 —— 否则删掉后无法重建同名档案
      if (this.activeArchives().some((x) => x.projectId === projectId && x.type === type && x.title === String(body.title) && x.version === version)) {
        return fail(409, 'DUPLICATE_ARCHIVE', '同项目同类同版本档案已存在');
      }
      const arc = { id: this.newV2Id('arc'), projectId, type, title: maskSensitive(String(body.title)), version, effectiveDate: body.effectiveDate || null, note: maskSensitive(body.note || ''), fileIds: Array.isArray(body.fileIds) ? body.fileIds.map(String) : [], status: 'DRAFT', createdBy: ctx.p.userId, createdAt: this.now(), updatedAt: this.now(), sealed: false, traceId: ctx.traceId };
      if (!Array.isArray(d.archives)) d.archives = [];
      d.archives.push(arc);
      this.audit('ARCHIVE_CREATE', ctx.p, projectId, `新建档案 ${arc.id} / ${type}`);
      this.flush(); this.buildRuntimeIndex();
      return ok({ item: this.shapeV2('archives', arc, ctx.p.role) });
    }
    let afiles = m(/^\/api\/archives\/([A-Za-z0-9_-]+)\/files$/);
    if (method === 'POST' && afiles) {
      const arc = this.idx.archivesById.get(afiles[1]);
      // 软删除后对已删档案不可再操作（404 而非 403：它在该资源空间里「已不存在」）
      if (!arc || arc.deletedAt) return fail(404, 'NOT_FOUND', '档案不存在');
      // 窗口准入（M2）：挂附件属写档案，按 arc.type 取窗口（2026-12-07 补）
      const a = this.authorizeV2(ctx, { projectId: arc.projectId, type: arc.type, action: 'w', needDesignatedMember: true, adminExempt: true, single: true,
        window: WindowACL.windowForArchiveType(arc.type), windowAction: 'w' }); if (a) return a;
      const fileIds = Array.isArray(body.fileIds) ? body.fileIds.map(String) : [];
      arc.fileIds = [...new Set([...(arc.fileIds || []), ...fileIds])]; arc.updatedAt = this.now();
      for (const fid of fileIds) { const att = this.idx.attachmentsById.get(fid); if (att) { att.refType = 'archives'; att.refId = arc.id; } }
      this.audit('ARCHIVE_ATTACH', ctx.p, arc.projectId, `档案 ${arc.id} 挂载 ${fileIds.length} 附件`);
      this.flush();
      return ok({ item: this.shapeV2('archives', arc, ctx.p.role) });
    }
    let aarc = m(/^\/api\/archives\/([A-Za-z0-9_-]+)\/archive$/);
    if (method === 'POST' && aarc) {
      const arc = this.idx.archivesById.get(aarc[1]);
      if (!arc || arc.deletedAt) return fail(404, 'NOT_FOUND', '档案不存在');
      // 窗口准入（M2）：归档属写档案，按 arc.type 取窗口（2026-12-07 补）
      const a = this.authorizeV2(ctx, { projectId: arc.projectId, type: arc.type, action: 'w', needDesignatedMember: true, adminExempt: true, single: true,
        window: WindowACL.windowForArchiveType(arc.type), windowAction: 'w' }); if (a) return a;
      if (arc.status === 'SEALED') return fail(409, 'INVALID_ARCHIVE_STATE', '已封存档案不可再归档');
      arc.status = 'ARCHIVED'; arc.note = maskSensitive(body.note || arc.note || ''); arc.updatedAt = this.now();
      const backup = getBackupAdapter().put(`${arc.projectId}/${arc.id}/archive.json`, { archiveId: arc.id, type: arc.type, title: arc.title }, { trigger: 'ARCHIVE', projectId: arc.projectId });
      if (!Array.isArray(d.backupJobs)) d.backupJobs = [];
      d.backupJobs.push({ id: this.newV2Id('bkp'), at: backup.at, provider: 'local-sim', key: backup.key, ok: backup.ok, trigger: 'ARCHIVE', payloadBytes: backup.bytes || 0, traceId: ctx.traceId });
      this.audit('ARCHIVE_ACTION', ctx.p, arc.projectId, `档案 ${arc.id} 归档`);
      this.flush();
      return ok({ item: this.shapeV2('archives', arc, ctx.p.role), backup: { provider: 'local-sim', uploadedToCloud: false, key: backup.key, at: backup.at, ok: backup.ok } });
    }
    // ---- 档案回收站（软删除配套）----
    //
    // GET  /api/archives/trash?projectId=      列出本组已删档案
    // POST /api/archives/{id}/restore          恢复某条已删档案
    //
    // 都限 ADMIN：删除本身是 ADMIN_ONLY（EP-41），恢复必须同权，
    // 否则会出现「业务角色能恢复、却不能删除」的不对称。
    //
    // 路由位置注意：必须早于 aone 正则（/^\/api\/archives\/([A-Za-z0-9_-]+)$/），
    // 否则 'trash' 会被当成档案 id 去查（虽然查不到会 404，但语义错误）。
    if (method === 'GET' && p === '/api/archives/trash') {
      if (ctx.p.role !== 'ADMIN') return fail(403, 'ADMIN_ONLY', '仅管理员可查看回收站');
      const projectId = String(query.projectId || '');
      if (!projectId) return fail(400, 'SCOPE_REQUIRED', '回收站查询必须携带 projectId');
      // 保留期过滤：已删超过 N 天的记录即使尚未被物理清理，也不再列出。
      // 这样「回收站里能看到什么」与「保留期」永远一致 —— 不依赖清理是否已执行。
      const cutoff = new Date(Date.parse(this.now()) - ARCHIVE_TRASH_RETENTION_DAYS * 24 * 3600 * 1000).toISOString();
      const rows = (Array.isArray(d.archives) ? d.archives : [])
        .filter((x) => x && x.deletedAt && String(x.deletedAt) >= cutoff
          && String(x.projectId) === projectId)
        .sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
      const { page, size } = this.pageArgs(query, 20, 100);
      const items = rows.slice((page - 1) * size, page * size).map((x) => ({
        id: x.id, type: x.type, title: x.title, version: x.version,
        deletedAt: x.deletedAt, deletedBy: x.deletedBy || null,
      }));
      return ok({ items, total: rows.length, page, size });
    }
    let arestore = m(/^\/api\/archives\/([A-Za-z0-9_-]+)\/restore$/);
    if (method === 'POST' && arestore) {
      if (ctx.p.role !== 'ADMIN') return fail(403, 'ADMIN_ONLY', '仅管理员可恢复档案');
      const arc = this.idx.archivesById.get(arestore[1]);
      if (!arc) return fail(404, 'NOT_FOUND', '档案不存在');
      if (!arc.deletedAt) return fail(409, 'NOT_DELETED', '该档案未被删除，无需恢复');
      // 超过保留期不可恢复：否则会出现「列表里看不到、却能靠 id 恢复」的口径分裂。
      // 用 410 而非 404 —— 记录确实存在过且曾可恢复，只是窗口已过，语义更准确。
      const rc = new Date(Date.parse(this.now()) - ARCHIVE_TRASH_RETENTION_DAYS * 24 * 3600 * 1000).toISOString();
      if (String(arc.deletedAt) < rc) {
        return fail(410, 'RETENTION_EXPIRED',
          `该档案已删除超过 ${ARCHIVE_TRASH_RETENTION_DAYS} 天，超出回收站保留期`);
      }
      delete arc.deletedAt;
      delete arc.deletedBy;
      arc.updatedAt = this.now();
      this.audit('ARCHIVE_RESTORE', ctx.p, arc.projectId, `恢复档案 ${arc.id}`);
      this.flush(); this.buildRuntimeIndex();
      return ok({ item: this.shapeV2('archives', arc, ctx.p.role), restored: arc.id });
    }

    let aone = m(/^\/api\/archives\/([A-Za-z0-9_-]+)$/);
    if (aone) {
      const arc = this.idx.archivesById.get(aone[1]);
      // D-09/D-10 两步判定：① 类型级（authorizeV2 内 54 格「无」格）→ 403；② 实例级（不存在 / 非本组）→ 404
      // 软删除后已删档案一律按 404 处理：对调用方而言它「不存在」，但记录仍留痕可审计
      if (!arc || arc.deletedAt) return fail(404, 'NOT_FOUND', '记录不存在');
      // 窗口准入（M2）：单条档案按 arc.type 取窗口，windowAction 跟 method 走
      //（GET → 'r'，DELETE → 'w'）。
      //
      // 层次顺序：窗口层就在下面这行 authorizeV2 内（本行起），ADMIN_ONLY 硬拦截在其后
      //（见下方 "仅管理员可删除档案"，docs/phase1_architecture.md:754 EP-41 契约）。
      //   —— 窗口层在前、ADMIN_ONLY 在后，故本分支的窗口层是**可达**的：
      //   · ADMIN → canWindow 内 ADMIN 短路 return true，窗口层不拒，随后被 ADMIN_ONLY 拦下。
      //   · 非 ADMIN 且档案层放行、窗口层拒绝 → 返回 WINDOW_ACCESS_DENIED，而不是 ADMIN_ONLY。
      //     该组合在日常矩阵下不出现（窗口层与档案层一致），需篡改矩阵才能构造；
      //     tests/test_window_acl_subpaths_v2.mjs 的 DELETE 用例即按此法验证。
      //     注意必须取有窗口列的类型（如 drawings）；documents 的窗口列是 null，
      //     不参与窗口准入，用它测会误判成「窗口层不可达」。
      // 参数不要简化为常量：一旦 EP-41 的「仅 ADMIN」放开（如让 OWNER 删本组档案），
      //   这行会立即成为真正的第二道闸门 —— 那时若写死 'r'，DELETE 就会拿读权限去判写操作。
      //   所以按 method 三元取值。
      const a = this.authorizeV2(ctx, { projectId: arc.projectId, type: arc.type, action: method === 'GET' ? 'r' : 'w', needDesignatedMember: method !== 'GET' && ctx.p.role !== 'ADMIN', adminExempt: true, single: true,
        window: WindowACL.windowForArchiveType(arc.type), windowAction: method === 'GET' ? 'r' : 'w' }); if (a) return a;
      if (method === 'GET') {
        if (ctx.p.role !== 'ADMIN' && !this.isDesignated(arc.projectId, ctx.p.userId)) return fail(404, 'NOT_FOUND', '记录不存在');
        this.audit('ARCHIVE_VIEW', ctx.p, arc.projectId, `查看档案 ${arc.id}`);
        this.flush();
        return ok({ item: this.shapeV2('archives', arc, ctx.p.role) });
      }
      if (method === 'PUT') {
        if (arc.status === 'SEALED') return fail(409, 'INVALID_ARCHIVE_STATE', '已封存档案不可修改');
        // D-S3：PUT 白名单里原先有 status —— 调用方可把 DRAFT 直接写成 ARCHIVED，
        //   绕过 POST /api/archives/{id}/archive（那个才落 backupJobs + 备份包 + ARCHIVE_ACTION 审计）。
        //   状态机只保留两条合法路径：归档走 /archive，注销走 DELETE 软删除。故 PUT 带 status 一律拒绝。
        if (Object.prototype.hasOwnProperty.call(body, 'status')) {
          return fail(409, 'INVALID_ARCHIVE_STATE',
            '档案 status 不可通过 PUT 修改；归档请走 POST /api/archives/{id}/archive');
        }
        const hasField = (f) => Object.prototype.hasOwnProperty.call(body, f);
        // D-S3：ARCHIVED 档案是留痕凭证，禁止原地改写 title / version（此前只拦 SEALED）。
        //   修订语义 = 新建版本（POST /api/archives 建新 version 行），不是覆盖旧行。
        //   只放行 note（说明性字段，不构成档案内容变更）。
        //   比较「提交值是否真的变了」而非「字段是否出现」：整对象回传的幂等 PUT 不误伤。
        const lockedFields = ['title', 'version'].filter(
          (f) => hasField(f) && String(body[f] == null ? '' : body[f]) !== String(arc[f] == null ? '' : arc[f]),
        );
        if (arc.status === 'ARCHIVED' && lockedFields.length > 0) {
          return fail(409, 'INVALID_ARCHIVE_STATE',
            `已归档档案不可原地修改 ${lockedFields.join('/')}；如需修订请新建版本（POST /api/archives）`);
        }
        // 先算 next 再落库：ARCHIVE_UPDATE 审计要记「改前 / 改后」，落库后就读不到改前值了。
        const before = { title: arc.title, version: arc.version, note: arc.note, status: arc.status };
        const next = { title: arc.title, version: arc.version, note: arc.note };
        if (hasField('title') && body.title != null) next.title = maskSensitive(String(body.title));
        if (hasField('version') && body.version != null) next.version = String(body.version);
        if (hasField('note')) next.note = maskSensitive(body.note == null ? '' : String(body.note));
        const changes = {};
        for (const f of ['title', 'version', 'note']) {
          if (String(next[f] == null ? '' : next[f]) !== String(before[f] == null ? '' : before[f])) {
            changes[f] = [before[f], next[f]];
          }
        }
        for (const f of ['title', 'version', 'note']) arc[f] = next[f];
        arc.updatedAt = this.now();
        this.audit('ARCHIVE_UPDATE', ctx.p, arc.projectId, JSON.stringify({
          archiveId: arc.id,
          before,
          after: { title: arc.title, version: arc.version, note: arc.note, status: arc.status },
          changes,
        }));
        this.flush();
        return ok({ item: this.shapeV2('archives', arc, ctx.p.role) });
      }
      if (method === 'DELETE') {
        if (ctx.p.role !== 'ADMIN') return fail(403, 'ADMIN_ONLY', '仅管理员可删除档案');
        // 软删除（2026-12-07 起）：不物理移除，打 deletedAt/deletedBy 标记。
        //
        // 【为什么改】
        // 原来是 d.archives.filter(x => x.id !== arc.id) —— 一次性物理抹除。
        // 档案含合同、结算、验收单等法律凭证，误删不可恢复，且审计链（attachment /
        // audit 里的 archiveId）会指向一个不存在的对象。
        //
        // 【为什么保留 id 在 archivesById 里】
        // 已删档案的附件仍挂在 attachments.refType='archives' 上；
        // 若索引也删除，附件归属判定会失配（engine.js:1000 直接 return false）。
        // 业务查询走 this.activeArchives()，不受影响。
        arc.deletedAt = this.now();
        arc.deletedBy = ctx.p.userId;
        arc.updatedAt = this.now();
        this.audit('ARCHIVE_DELETE', ctx.p, arc.projectId, `删除档案 ${arc.id}（软删除）`);
        this.flush(); this.buildRuntimeIndex();
        return ok({ deleted: arc.id, softDeleted: true, deletedAt: arc.deletedAt });
      }
    }

    // ===== E. 每日归档 / 封存 / 云端备份（EP-58~63） =====
    if (p === '/api/archive/daily' && method === 'GET') {
      const projectId = String(query.projectId || '');
      if (!projectId) return fail(400, 'SCOPE_REQUIRED', '归档查询必须携带 projectId');
// 窗口准入（M2）：dailyArchives 归 build_log
      const a = this.authorizeV2(ctx, { projectId, requireProject: true,
        window: WindowACL.windowOf('/api/archive/daily'), windowAction: 'r' }); if (a) return a;
      if (ctx.p.role !== 'ADMIN' && !this.isDesignated(projectId, ctx.p.userId)) return fail(403, 'PROJECT_OUT_OF_SCOPE', '越出可见项目范围');
      let rows = (d.dailyArchives || []).filter((x) => x.projectId === projectId);
      if (query.dateFrom) rows = rows.filter((x) => x.date >= String(query.dateFrom));
      if (query.dateTo) rows = rows.filter((x) => x.date <= String(query.dateTo));
      const { page, size } = this.pageArgs(query, 20, 100);
      const items = rows.slice((page - 1) * size, page * size).map((x) => ({ id: x.id, projectId: x.projectId, date: x.date, textCount: x.textCount, photoCount: x.photoCount, diskKey: x.diskKey, backupRef: x.backupRef, createdAt: x.createdAt }));
      return ok({ items, total: rows.length, page, size });
    }
    if (p === '/api/archive/daily' && method === 'POST') {
      const projectId = String(body.projectId || '');
      const date = String(body.date || '');
      if (!projectId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail(400, 'MISSING_FIELD', '缺少 projectId / 合法 date(YYYY-MM-DD)');
// 窗口准入（M2）：dailyArchives 归 build_log（写）
      const a = this.authorizeV2(ctx, { projectId, requireProject: true, needDesignatedMember: true, adminExempt: true,
        window: WindowACL.windowOf('/api/archive/daily'), windowAction: 'w' }); if (a) return a;
      // QA-F03：判定直接扫集合（不走 idx.dailyByProjectDate 缓存）——运行时索引不随写路径合并更新，
      // 缓存判定会使同进程第二次显式归档误落 200 合并；直扫恒保「同项目同日仅 1 条」硬不变量
      if ((d.dailyArchives || []).some((x) => x && x.projectId === projectId && x.date === date)) return fail(409, 'DAILY_ARCHIVE_EXISTS', '同项目同日已归档；如需追加请走写路径自动收口');
      const r = this.recordDailyAuto({ projectId, date, texts: Array.isArray(body.texts) ? body.texts : [], photoFileIds: Array.isArray(body.photoFileIds) ? body.photoFileIds.map(String) : [], note: body.note, trigger: 'DAILY' }, ctx);
      if (!r || !r.archive) return fail(400, 'MISSING_FIELD', '归档内容为空（需 texts 或 photoFileIds）');
      return ok({ archive: r.archive, backup: r.backup, notice: '已本地真实落盘；未真实上云' });
    }
    if (p === '/api/archive/seal/preview' && method === 'POST') {
      if (ctx.p.role !== 'ADMIN') return fail(403, 'ADMIN_ONLY', '仅管理员可预览封存');
      const projectId = String(body.projectId || '');
      if (!projectId) return fail(400, 'MISSING_FIELD', '缺少 projectId');
      const el = this.getSealEligibility(projectId);
      const g = (d.groups || []).find((x) => x.code === projectId || x.id === projectId);
      const proj = g && g.legacyProjectId ? (d.projects || []).find((x) => x.id === g.legacyProjectId) : null;
      const would = this.wouldClearCounts(projectId);
      let estimatedBytes = 0;
      // D-S4：预估字节也必须用「进包/清空」的同一归属判定（sealRowsOf）。
      // 这里原先自己写了一份 projectId/projectCode 过滤 —— 新补的 4 个集合
      //（budgetWindows/budgetBooks 只认 groupCode，changes/warranty 用 prj-*）在预览里
      // 会被算成 0 字节，dry-run 的估算与实际包体对不上。
      for (const c of Object.keys(would)) estimatedBytes += Buffer.byteLength(JSON.stringify(sealRowsOf(d, projectId, c)), 'utf8');
      return ok({
        eligible: el.eligible, reason: el.reason,
        groupStatus: g ? (g.groupStatus || g.status) : (el.completedAt ? 'COMPLETED' : 'UNKNOWN'),
        projectStatus: proj ? proj.status : (el.completedAt ? 'COMPLETED' : 'UNKNOWN'),
        completedAt: el.completedAt, eligibleAt: el.eligibleAt,
        wouldClear: would, estimatedBytes, notice: 'dry-run，不执行任何写操作',
      });
    }
    if (p === '/api/archive/seal' && method === 'POST') {
      return sealProject(this, ctx, String(body.projectId || ''), { confirm: body.confirm });
    }
    if (p === '/api/archive/index' && method === 'GET') {
      const a = this.authorizeV2(ctx, { requireProject: false }); if (a) return a;
      let rows = (d.sealedPackages || []).slice();
      if (ctx.p.role !== 'ADMIN') rows = rows.filter((s) => this.isDesignated(s.projectId, ctx.p.userId));
      if (query.projectId) rows = rows.filter((s) => s.projectId === String(query.projectId));
      const { page, size } = this.pageArgs(query, 20, 100);
      const items = rows.slice((page - 1) * size, page * size).map((s) => (ctx.p.role === 'ADMIN'
        ? this.shapeV2('sealedPackages', s, ctx.p.role)
        : { sealId: s.id, projectId: s.projectId, sealedAt: s.sealedAt, packageBytes: s.packageBytes, itemCount: s.itemCount }));
      return ok({ items, total: rows.length, page, size });
    }
    if (p === '/api/archive/backup/status' && method === 'GET') {
      if (ctx.p.role !== 'ADMIN') return fail(403, 'ADMIN_ONLY', '仅管理员可查看备份状态');
      return ok(backupStatus(d));
    }

    // ===== F. 管理员新增端点（EP-64~66 + EP-86） =====
    // EP-86 组级状态推进：仅 ADMIN，复用 v1 PROJECT_TRANSITIONS（不新写状态机）。
    // 组级状态/计时运行时写入 groups（v2 键），不依赖 seed 预置；data 侧日后预置同名字段亦兼容。
    let gt = m(/^\/api\/admin\/groups\/([A-Za-z0-9_-]+)\/transition$/);
    if (method === 'POST' && gt) {
      if (ctx.p.role !== 'ADMIN') return fail(403, 'ADMIN_ONLY', '仅管理员可推进项目组状态');
      const code = this.resolveProjectId(gt[1]);
      if (!code) return fail(404, 'NOT_FOUND', '项目组不存在');
      const g = this.idx.groupsByCode.get(code);
      const from = String(g.groupStatus || g.status || 'DRAFT');
      const to = String(body.to || '').toUpperCase();
      if (!PROJECT_STATES.includes(to)) return fail(400, 'INVALID_STATE', '目标状态不合法');
      if (!(PROJECT_TRANSITIONS[from] || []).includes(to)) {
        return fail(409, 'INVALID_TRANSITION', `不允许从 ${PROJECT_STATE_LABELS[from] || from} 迁移到 ${PROJECT_STATE_LABELS[to] || to}`);
      }
      // D-S4：终态「已归档」不得与封存脱钩 —— 没有封存包就不给进 CLOSED。
      // 判定放在状态机之后：非法边仍先报 INVALID_TRANSITION，否则「ACTIVE 想直接跳 CLOSED」
      // 会拿到 SEAL_REQUIRED，把状态冲突说成缺前置，掩盖真正的病因。
      const sealGate = this.closeGuard(ctx, code, to);
      if (sealGate) return sealGate;
      // 【为什么 authorizeV2 现在要显式按目标区分】它默认把「已封存」的项目 410 挡掉
      //（普通业务端点不可读写原资料）。可 WARRANTY→CLOSED（已归档）这条边的语义恰恰是
      // 「封存之后收口」—— 沿用默认闸门，封存过的组就永远转不了 CLOSED，D-S4 之前正是
      // 两头空：没封存的能归档、封存了的反而归档不了。故**仅**对目标 CLOSED 放行封存闸门；
      // 其它目标照旧 410，不会顺带放开已封存组的业务入口。
      const a = this.authorizeV2(ctx, { projectId: code, requireProject: true, allowSealed: to === 'CLOSED' }); if (a) return a;
      g.groupStatus = to; g.status = to; g.statusLabel = PROJECT_STATE_LABELS[to]; g.updatedAt = this.now();
      // Q-17 / T-05：COMPLETED 双写组级计时两个落点；COMPLETED→ACTIVE 回退时清理，避免误触发封存
      if (!Array.isArray(d.flowStates)) d.flowStates = [];
      let st = d.flowStates.find((x) => x.projectId === code);
      if (!st) {
        st = { id: this.newV2Id('flw'), projectId: code, currentStage: null, currentOrder: 0, percent: 0, ownerPriceConfirmed: null, quoteConfirmed: false, startReportId: null, completedAt: null, createdAt: this.now(), updatedAt: this.now() };
        d.flowStates.push(st);
      }
      if (to === 'COMPLETED') { g.completedAt = this.now(); st.completedAt = g.completedAt; }
      else if (from === 'COMPLETED' && to === 'ACTIVE') { g.completedAt = null; st.completedAt = null; }
      st.updatedAt = this.now();
      this.audit('GROUP_TRANSITION', ctx.p, code, `${from} -> ${to}`);
      this.flush(); this.buildRuntimeIndex();
      return ok({
        item: {
          id: g.id, code: g.code, name: g.name, groupStatus: g.groupStatus, status: g.status,
          statusLabel: g.statusLabel, completedAt: g.completedAt || null,
          sealedAt: g.sealedAt || null, sealedPackageId: g.sealedPackageId || null,
        },
        from, to, statusLabel: g.statusLabel,
      });
    }
    if (p === '/api/admin/archive/scan' && method === 'POST') {
      if (ctx.p.role !== 'ADMIN') return fail(403, 'ADMIN_ONLY', '仅管理员可执行封存扫描');
      const candidates = scanSealCandidates(d, this.now());
      const sealed = (d.sealedPackages || []).map((s) => s.projectId);
      // D-10：skipped 的主体同步改为 90 条 groups（与 scanSealCandidates 扫描主体一致）
      const skipped = (d.groups || [])
        .map((g) => ({ pid: String(g.code || g.projectId || g.id || ''), g }))
        .filter(({ pid }) => pid && !sealed.includes(pid) && !candidates.includes(pid))
        .map(({ pid, g }) => ({ projectId: pid, reason: g.completedAt ? '未满 3 个月' : '未记录组级竣工时间' }));
      this.sealCandidates = candidates;
      this.audit('ARCHIVE_SCAN', ctx.p, '-', `封存扫描：候选 ${candidates.length} 组`);
      this.flush();
      return ok({ scanned: (d.groups || []).length, candidates, sealed, skipped, dryRun: body.dryRun !== false, notice: '仅标记候选，实际封存仍需管理员二次确认' });
    }
    if (p === '/api/admin/accounts' && method === 'GET') {
      if (ctx.p.role !== 'ADMIN') return fail(403, 'ADMIN_ONLY', '仅管理员可查看账号总览');
      const { items, total, byRole } = this.accountPool();
      let rows = items;
      if (query.role) rows = rows.filter((x) => x.role === String(query.role).toUpperCase());
      const { page, size } = this.pageArgs(query, 20, 100);
      return ok({ items: rows.slice((page - 1) * size, page * size), total, byRole, page, size });
    }
    if (p === '/api/admin/backup/jobs' && method === 'GET') {
      if (ctx.p.role !== 'ADMIN') return fail(403, 'ADMIN_ONLY', '仅管理员可查看备份作业');
      const rows = (d.backupJobs || []).slice().reverse();
      const { page, size } = this.pageArgs(query, 20, 100);
      return ok({ items: rows.slice((page - 1) * size, page * size), total: rows.length, page, size });
    }

    return null; // 未匹配：交回 v1 通用 CRUD / 状态机 / 分享 / admin / routeFlow 委派 / 404
  }

  /* =======================================================================
   * 屏 18 / 25 / 26 / 42 / 45：施工进度 / 材料 / 工程变更（v1 存储 · v2 契约）
   *
   * 【为什么集中在一个方法】三个域共用同一套横切规则：
   *   ① projectId 归一：入参既可能是组 code（PG-001）、组 id（grp-001），
   *      也可能是存储层的旧项目 id（prj-001）—— 存储层永远是 prj-*，不改存量；
   *   ② 中文↔英文状态映射（V1_STATUS_LABELS 唯一实现）；
   *   ③ 停组冻结、本组指定成员归属校验、角色白名单；
   *   ④ 写侧审计（读侧不写审计：浏览行为会把 500 条审计环挤爆，真正的写事件反而查不到）。
   * 拆成三个方法就要把这四条复制三遍，正是「同一口径两处实现」的老路。
   *
   * 【基线兼容，三处，均已如实标注】
   *   ① 三个 GET 端点：v1 演示账号（d.users，public/app.js 那套前端）不带 projectId 时
   *      交回 v1 通用 CRUD —— 它没有组上下文概念，打 400 会把 /#/app/progress 等列表页打死；
   *      组账号池（v2 屏）不带 projectId 仍一律 400 SCOPE_REQUIRED。
   *   ② GET  /api/materials 同一路径的 v1 列表契约还承担 total / q 模糊搜索 / 按角色裁单价；
   *   ③ PUT  /api/materials/{id} 由 ADMIN 提交**中文**状态 → 交回 v1 通用 CRUD（app.test.mjs
   *      覆盖了「待下单 → 已验收」这种 v1 直写）。只放 ADMIN：若对任意角色放开，
   *      供应商就能用中文「已验收」绕开 ACCEPT_ONLY_BY_OWNER。
   * 其余请求一律走本方法（严格状态机）。
   * ======================================================================= */

  /**
   * 入参 projectId 归一：组 code / 组 id / 旧项目 id 都接受。
   * 复用 resolveProjectId（code / id），只追加 legacyProjectId 一条查找路径，
   * 不改 resolveProjectId 的既有语义（其他端点对 prj-* 仍是「无效上下文」）。
   * @returns {{groupCode: string, legacyProjectId: string|null}|null}
   */
  resolveProjectRef(idOrCode) {
    const direct = this.resolveProjectId(idOrCode);
    if (direct) return { groupCode: direct, legacyProjectId: this.legacyProjectIdOf(direct) };
    const legacy = String(idOrCode == null ? '' : idOrCode).trim();
    if (!legacy) return null;
    const g = (Array.isArray(this.d.groups) ? this.d.groups : [])
      .find((x) => x && String(x.legacyProjectId || '') === legacy);
    return g ? { groupCode: String(g.code), legacyProjectId: legacy } : null;
  }

  /** 调用方用户 id → 展示名（组账号池优先，回退 v1 users；都没有就回显 id，不编名字） */
  displayNameOf(userId) {
    if (!userId) return null;
    const uid = String(userId);
    const acc = this.idx.accountsById.get(uid) || this.idx.usersById.get(uid);
    return acc ? String(acc.name || uid) : uid;
  }

  /**
   * 是否 v1 演示账号（d.users：admin / owner / designer …）。
   * 【只有这一处用】v1 前端（public/app.js）的通用列表页发的是 `GET /api/{key}?size=200`，
   * **没有 projectId 概念**；v2 屏一律用组账号池（groupAccounts）并必带 projectId。
   * 两条契约共用同一个路径，所以「缺 projectId」时按账号来源分流：
   * v1 演示账号 → 交回 v1 通用 CRUD（基线兼容）；组账号池 → 400 SCOPE_REQUIRED。
   * 这不是「同一口径两处实现」，而是一条明确的分流规则，仅本方法的三处读端点使用。
   */
  isV1DemoAccount(userId) {
    const uid = String(userId || '');
    return !!uid && (Array.isArray(this.d.users) ? this.d.users : []).some((u) => u.id === uid);
  }

  /** progress 行 → 屏 18/26 契约项 */
  progressItemView(row) {
    const pair = v1StatusPair('progress', row.status);
    return {
      id: String(row.id),
      node: String(row.node || ''),
      planStart: row.planStart || null,
      planEnd: row.planEnd || null,
      actualStart: row.actualStart || null,
      actualEnd: row.actualEnd || null,
      percent: Number(row.percent) || 0,
      status: pair.status,
      statusLabel: pair.statusLabel,
      note: maskSensitive(String(row.note || '')),
      updatedAt: row.updatedAt || null,
    };
  }

  /**
   * 材料单价可见性：**复用 v1 shapeRecord（auth.js）这一唯一口径**，本处不再写角色白名单。
   * 否则「同一份单价在两处各判一次」——挪一个角色就会一边可见一边不可见。
   */
  materialMoneyVisible(role) {
    const probe = shapeRecord('materials', { id: 'probe', unitPrice: 1 }, role);
    return probe.unitPrice !== null && probe.unitPrice !== undefined;
  }

  /** materials 行 → 屏 25/42 契约项（amount 由端点算好，前端不再各算一遍） */
  materialItemView(row, role) {
    const shaped = shapeRecord('materials', row, role) || {};
    const pair = v1StatusPair('materials', row.status);
    const qty = Number(row.qty) || 0;
    const unitPrice = shaped.unitPrice === undefined ? null : shaped.unitPrice;
    return {
      id: String(row.id),
      name: String(row.name || ''),
      spec: String(row.spec || ''),
      unit: String(row.unit || ''),
      qty,
      unitPrice,
      // 单价不可见时 amount 也必须为 null：只藏单价却给总额，等于把价格算回来
      amount: unitPrice === null ? null : Math.round(qty * Number(unitPrice) * 100) / 100,
      supplier: String(row.supplier || ''),
      status: pair.status,
      statusLabel: pair.statusLabel,
      updatedAt: row.updatedAt || null,
    };
  }

  /** changes 行 → 屏 18/45 契约项 */
  changeItemView(row) {
    const pair = v1StatusPair('changes', row.status);
    return {
      id: String(row.id),
      title: maskSensitive(String(row.title || '')),
      reason: maskSensitive(String(row.reason || '')),
      deltaAmount: Number(row.deltaAmount) || 0,
      deltaDays: Number(row.deltaDays) || 0,
      status: pair.status,
      statusLabel: pair.statusLabel,
      createdBy: row.createdBy || null,
      createdByName: this.displayNameOf(row.createdBy),
      createdAt: row.createdAt || null,
      decidedAt: row.decidedAt || null,
      decidedBy: row.decidedBy || null,
      decisionNote: row.decisionNote == null ? null : maskSensitive(String(row.decisionNote)),
    };
  }

  routeProgressMaterialChange(ctx) {
    const { method, path: p, body, query } = ctx;
    const m = (re) => p.match(re);
    const ok = (data) => ctx.ok(data);
    const fail = (s, code, message) => ctx.fail(s, code, message);
    // 「字段是否提交」按 hasOwnProperty 判：percent:0 / status:'' 也是提交，不能靠真值判空
    const has = (key) => Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined;
    const roleName = (role) => ROLE_LABELS[role] || role;
    const isSuspended = (groupCode) => SuspendGuard.isGroupSuspended(this.d, groupCode);
    const suspendedFail = () => fail(403, 'GROUP_SUSPENDED', '项目组已停组，业务已冻结，请联系项目管理员');
    const refOf = (value) => {
      const s = String(value == null ? '' : value).trim();
      return s ? this.resolveProjectRef(s) : null;
    };

    // ---------------------------------------------------------------- 进度读
    // GET /api/progress?projectId=PG-001|prj-001 —— 屏 18 / 26
    if (method === 'GET' && p === '/api/progress') {
      // 必须带 projectId：没有组上下文就无从判「你能看哪一组」，
      // 更绝不能退化成「把全平台进度都给你」。
      // 例外只有 v1 演示账号（public/app.js 的通用列表页，无组上下文概念）→ 交回旧契约。
      if (!String(query.projectId == null ? '' : query.projectId).trim()) {
        if (this.isV1DemoAccount(ctx.p.userId)) return null;
        return fail(400, 'SCOPE_REQUIRED', '缺少 projectId 项目组上下文');
      }
      const ref = refOf(query.projectId);
      if (!ref) return fail(400, 'SCOPE_REQUIRED', '项目组上下文无效');
      if (isSuspended(ref.groupCode)) return suspendedFail();
      // 窗口准入（M2）：progress 归 build_log（window_acl PATHNAME_WINDOW）
      const a = this.authorizeV2(ctx, {
        projectId: ref.groupCode, requireProject: true, needDesignatedMember: true, adminExempt: true,
        window: WindowACL.windowOf('/api/progress'), windowAction: 'r',
      });
      if (a) return a;

      // 组未绑定旧项目 → 空列表且 summary 全 0（「还没有进度」是正常业务态，不是 404）
      const rows = ref.legacyProjectId ? this.progressRowsOf(ref.groupCode) : [];
      // 施工有先后：planStart 升序；缺 planStart 的排末尾（不因缺失日期而在屏上乱跳）
      const items = rows
        .map((row) => this.progressItemView(row))
        .sort((x, y) => String(x.planStart || '9999-99-99').localeCompare(String(y.planStart || '9999-99-99')));
      const summary = { total: items.length, done: 0, doing: 0, todo: 0 };
      for (const it of items) {
        if (it.status === 'DONE') summary.done += 1;
        else if (it.status === 'DOING') summary.doing += 1;
        else if (it.status === 'TODO') summary.todo += 1;
      }
      return ok({ projectId: ref.groupCode, legacyProjectId: ref.legacyProjectId, items, summary });
    }

    // ---------------------------------------------------------------- 进度写
    // PUT /api/progress/{id} —— 屏 18 / 26 / 43 / 44（施工报进度、监理核）
    const hitProgress = m(/^\/api\/progress\/([A-Za-z0-9_-]+)$/);
    if (method === 'PUT' && hitProgress) {
      const row = (Array.isArray(this.d.progress) ? this.d.progress : []).find((x) => x.id === hitProgress[1]);
      if (!row) return fail(404, 'NOT_FOUND', '进度记录不存在');
      const ref = refOf(row.projectId);
      // 归属先于角色：外组施工员不能因为「角色对」就改进别组的进度
      if (ref) {
        if (isSuspended(ref.groupCode)) return suspendedFail();
        const a = this.authorizeV2(ctx, {
          projectId: ref.groupCode, requireProject: true, needDesignatedMember: true, adminExempt: true,
        });
        if (a) return a;
      } else if (ctx.p.role !== 'ADMIN') {
        return fail(403, 'PROJECT_OUT_OF_SCOPE', '该进度未绑定项目组，仅平台管理员可修改');
      }
      // 角色：施工报进度、监理核、管理员兜底；业主/设计/供应商不得自行改进度
      if (!['CONTRACTOR', 'SUPERVISOR', 'ADMIN'].includes(ctx.p.role)) {
        return fail(403, 'PERMISSION_DENIED', `角色 ${roleName(ctx.p.role)} 无权修改施工进度`);
      }
      if (!has('percent') && !has('status') && !has('note')) {
        return fail(400, 'MISSING_FIELD', '至少需要提交 percent / status / note 之一');
      }

      const before = {
        status: v1StatusToEnum('progress', row.status) || String(row.status || ''),
        percent: Number(row.percent) || 0,
        actualStart: row.actualStart || null,
        actualEnd: row.actualEnd || null,
        note: String(row.note || ''),
      };
      let percent = before.percent;
      if (has('percent')) {
        const n = Number(body.percent);
        if (!Number.isInteger(n) || n < 0 || n > 100) {
          return fail(400, 'INVALID_PERCENT', 'percent 必须为 0–100 的整数');
        }
        percent = n;
      }
      let toStatus = before.status;
      if (has('status')) {
        // 写侧只认英文枚举（大写归一）；中文「已完成」不属于本端点入参
        const wanted = String(body.status == null ? '' : body.status).trim().toUpperCase();
        if (!V1_STATUS_LABELS.progress[wanted]) {
          return fail(400, 'INVALID_STATUS', 'status 只能是 TODO / DOING / DONE');
        }
        toStatus = wanted;
      }

      const now = this.now();
      const changes = {};
      if (toStatus !== before.status) {
        // TODO → DOING：实际开工时间自动补（现场先干起来再补录是常态）
        if (before.status === 'TODO' && toStatus === 'DOING' && !before.actualStart) {
          row.actualStart = now;
          changes.actualStart = [null, now];
        }
        if (toStatus === 'DONE') {
          // 已完成就必须是 100%：调用方同时传 62% 属自相矛盾，以「已完成」为准
          if (!before.actualEnd) {
            row.actualEnd = now;
            changes.actualEnd = [null, now];
          }
          percent = 100;
        }
        if (before.status === 'DONE') {
          // 退回：清掉完工时间 —— 保留一个假的完工时间会污染「实际工期」全部统计
          if (before.actualEnd) {
            row.actualEnd = null;
            changes.actualEnd = [before.actualEnd, null];
          }
          // 自洽修正：DONE 时 percent 被强制成 100，退回后若仍为 100，
          // 屏 43/44 的灯色（按 percent>=100 判 DONE）会继续显示「已完成」。
          // 只在调用方没显式给 percent 时修正，显式传值以调用方为准。
          if (!has('percent') && percent >= 100) percent = toStatus === 'TODO' ? 0 : 99;
        }
        row.status = toStatus;
        changes.status = [before.status, toStatus];
      } else if (before.status === 'DONE' && percent !== 100) {
        // 已是 DONE 的行：不接受把已完成改成 50%（否则 status 与 percent 打架）
        percent = 100;
      }
      if (percent !== before.percent) {
        changes.percent = [before.percent, percent];
        row.percent = percent;
      }
      if (has('note')) {
        const note = String(body.note == null ? '' : body.note);
        if (note !== before.note) {
          changes.note = [before.note, note];
          row.note = note;
        }
      }

      const changed = Object.keys(changes).length > 0;
      // 空补丁（提交内容与现值一致）不写审计：审计流只留真正的状态变化
      if (changed) {
        row.updatedAt = now;
        row.updatedBy = ctx.p.userId;
        this.audit('PROGRESS_UPDATE', ctx.p, row.id, JSON.stringify({
          progressId: row.id, node: row.node, projectId: row.projectId, changes,
        }));
        this.flush();
      }
      return ok({ item: this.progressItemView(row), changed });
    }

    // ---------------------------------------------------------------- 材料读
    // GET /api/materials?projectId= —— 屏 25（供应链：材料/业主/监理/设计可看，施工不可）
    if (method === 'GET' && p === '/api/materials') {
      const rawProject = String(query.projectId == null ? '' : query.projectId).trim();
      // 基线兼容①：v1 演示账号的通用列表页（带 size/q、不带 projectId）交回 v1 通用 CRUD
      // （tests/app.test.mjs「设计看不到单价 / 供应商可见单价 / total=1」与 ui.test.mjs 依赖它）
      if (!rawProject && this.isV1DemoAccount(ctx.p.userId)) return null;
      if (!rawProject) return fail(400, 'SCOPE_REQUIRED', '缺少 projectId 项目组上下文');
      const ref = refOf(rawProject);
      if (!ref) return fail(400, 'SCOPE_REQUIRED', '项目组上下文无效');
      if (isSuspended(ref.groupCode)) return suspendedFail();
      // 窗口准入（M2）：materials 归 mat_budget（window_acl PATHNAME_WINDOW）。
      // flag 关时第 ⑧ 步不触发，行为与接入前一致。
      const a = this.authorizeV2(ctx, {
        projectId: ref.groupCode, requireProject: true, needDesignatedMember: true, adminExempt: true,
        window: WindowACL.windowOf('/api/materials'), windowAction: 'r',
      });
      if (a) return a;
      if (!['SUPPLIER', 'OWNER', 'SUPERVISOR', 'DESIGN', 'ADMIN'].includes(ctx.p.role)) {
        return fail(403, 'PERMISSION_DENIED', `角色 ${roleName(ctx.p.role)} 无权查看材料清单`);
      }

      const rows = ref.legacyProjectId
        ? (Array.isArray(this.d.materials) ? this.d.materials : []).filter((x) => String(x.projectId) === ref.legacyProjectId)
        : [];
      const items = rows.map((row) => this.materialItemView(row, ctx.p.role));
      const moneyVisible = this.materialMoneyVisible(ctx.p.role);
      const summary = { total: items.length, pending: 0, ordered: 0, delivered: 0, accepted: 0, totalAmount: 0 };
      let amountSum = 0;
      for (const it of items) {
        if (it.status === 'PENDING') summary.pending += 1;
        else if (it.status === 'ORDERED') summary.ordered += 1;
        else if (it.status === 'DELIVERED') summary.delivered += 1;
        else if (it.status === 'ACCEPTED') summary.accepted += 1;
        amountSum += Number(it.amount) || 0;
      }
      // 金额不可见时总额也置 null：给出总额等于把单价乘回去
      summary.totalAmount = moneyVisible ? Math.round(amountSum * 100) / 100 : null;
      return ok({ projectId: ref.groupCode, legacyProjectId: ref.legacyProjectId, items, summary });
    }

    // ---------------------------------------------------------------- 材料写
    // PUT /api/materials/{id} —— 屏 42 到场签收（供应商标配送，业主签收）
    const hitMaterial = m(/^\/api\/materials\/([A-Za-z0-9_-]+)$/);
    if (method === 'PUT' && hitMaterial) {
      // 基线兼容②：ADMIN + 中文状态 → 交回 v1 通用 CRUD（只放 ADMIN，见方法头注释）
      if (has('status') && ctx.p.role === 'ADMIN' && isV1StatusLabelInput('materials', body.status)) return null;

      const row = (Array.isArray(this.d.materials) ? this.d.materials : []).find((x) => x.id === hitMaterial[1]);
      if (!row) return fail(404, 'NOT_FOUND', '材料记录不存在');
      const ref = refOf(row.projectId);
      if (ref) {
        if (isSuspended(ref.groupCode)) return suspendedFail();
        const a = this.authorizeV2(ctx, {
          projectId: ref.groupCode, requireProject: true, needDesignatedMember: true, adminExempt: true,
        });
        if (a) return a;
      } else if (ctx.p.role !== 'ADMIN') {
        return fail(403, 'PROJECT_OUT_OF_SCOPE', '该材料未绑定项目组，仅平台管理员可修改');
      }
      // 角色：供应商标记配送、业主签收、管理员兜底（监理/设计/施工只读）
      if (!['SUPPLIER', 'OWNER', 'ADMIN'].includes(ctx.p.role)) {
        return fail(403, 'PERMISSION_DENIED', `角色 ${roleName(ctx.p.role)} 无权变更材料状态`);
      }
      if (!has('status') && !has('qty')) {
        return fail(400, 'MISSING_FIELD', '至少需要提交 status / qty 之一');
      }

      const current = v1StatusToEnum('materials', row.status);
      if (!current) {
        return fail(409, 'INVALID_MATERIAL_TRANSITION', `材料当前状态「${row.status}」无法识别，请先由管理员校对`);
      }
      const currentLabel = enumToV1Status('materials', current);
      const changes = {};
      let nextStatus = current;
      if (has('status')) {
        const wanted = String(body.status == null ? '' : body.status).trim().toUpperCase();
        if (!V1_STATUS_LABELS.materials[wanted]) {
          return fail(400, 'INVALID_STATUS', 'status 只能是 PENDING / ORDERED / DELIVERED / ACCEPTED（中文状态仅存量读侧使用）');
        }
        // 重复置同一状态不算幂等成功：静默成功会让前端以为「又推进了一格」
        if (wanted === current) {
          return fail(409, 'INVALID_MATERIAL_TRANSITION', `当前已是${currentLabel}（${current}），不能重复置同一状态`);
        }
        // 签收权在业主：供应商不得自称「已验收」
        if (wanted === 'ACCEPTED' && !['OWNER', 'ADMIN'].includes(ctx.p.role)) {
          return fail(403, 'ACCEPT_ONLY_BY_OWNER', '「已验收」只能由业主或平台管理员确认，供应商不得自行置为已验收');
        }
        const expect = MATERIAL_FLOW[MATERIAL_FLOW.indexOf(current) + 1] || null;
        if (wanted !== expect) {
          const expectText = expect ? `${enumToV1Status('materials', expect)}（${expect}）` : '（无，已是最后一格）';
          return fail(409, 'INVALID_MATERIAL_TRANSITION', `当前是${currentLabel}（${current}），下一格只能是 ${expectText}，不能跳到 ${enumToV1Status('materials', wanted)}（${wanted}）`);
        }
        nextStatus = wanted;
      }
      // 数量锁：以「本次变更后的状态」判定 —— 与 status 同批提交时不能一边标配送一边改数量
      if (has('qty')) {
        if (['DELIVERED', 'ACCEPTED'].includes(nextStatus)) {
          return fail(409, 'QTY_LOCKED', `材料已${enumToV1Status('materials', nextStatus)}，数量已与现场实物锁定，不能再改`);
        }
        const q = Number(body.qty);
        if (!Number.isFinite(q) || q <= 0) return fail(400, 'INVALID_QTY', 'qty 必须为大于 0 的数字');
        if (q !== Number(row.qty)) {
          changes.qty = [Number(row.qty) || 0, q];
          row.qty = q;
        }
      }
      if (nextStatus !== current) {
        changes.status = [current, nextStatus];
        row.status = nextStatus;
      }

      const changed = Object.keys(changes).length > 0;
      if (changed) {
        const now = this.now();
        row.updatedAt = now;
        row.updatedBy = ctx.p.userId;
        this.audit('MATERIAL_UPDATE', ctx.p, row.id, JSON.stringify({
          materialId: row.id, name: row.name, projectId: row.projectId, changes,
        }));
        this.flush();
      }
      return ok({ item: this.materialItemView(row, ctx.p.role), changed });
    }

    // ---------------------------------------------------------------- 变更读
    // GET /api/changes?projectId= —— 屏 18 / 45
    if (method === 'GET' && p === '/api/changes') {
      // 与 progress 同一条分流规则：v1 演示账号无组上下文 → 旧列表契约；组账号池 → 必须带 projectId
      if (!String(query.projectId == null ? '' : query.projectId).trim()) {
        if (this.isV1DemoAccount(ctx.p.userId)) return null;
        return fail(400, 'SCOPE_REQUIRED', '缺少 projectId 项目组上下文');
      }
      const ref = refOf(query.projectId);
      if (!ref) return fail(400, 'SCOPE_REQUIRED', '项目组上下文无效');
      if (isSuspended(ref.groupCode)) return suspendedFail();
      const a = this.authorizeV2(ctx, {
        projectId: ref.groupCode, requireProject: true, needDesignatedMember: true, adminExempt: true,
      });
      if (a) return a;

      const rows = ref.legacyProjectId
        ? (Array.isArray(this.d.changes) ? this.d.changes : []).filter((x) => String(x.projectId) === ref.legacyProjectId)
        : [];
      // 新的在上：屏 45 待办默认先看最近提交的变更单
      const items = rows
        .map((row) => this.changeItemView(row))
        .sort((x, y) => String(y.createdAt || '').localeCompare(String(x.createdAt || '')));
      const summary = { total: items.length, pending: 0, approved: 0, rejected: 0, totalDeltaAmount: 0 };
      for (const it of items) {
        if (it.status === 'PENDING') summary.pending += 1;
        else if (it.status === 'APPROVED') summary.approved += 1;
        else if (it.status === 'REJECTED') summary.rejected += 1;
        summary.totalDeltaAmount += Number(it.deltaAmount) || 0;
      }
      summary.totalDeltaAmount = Math.round(summary.totalDeltaAmount * 100) / 100;
      return ok({ projectId: ref.groupCode, legacyProjectId: ref.legacyProjectId, items, summary });
    }

    // ---------------------------------------------------------------- 变更提报
    // POST /api/changes —— 屏 18 / 23 / 45（现场谁都能提，这是常态）
    if (method === 'POST' && p === '/api/changes') {
      const rawProject = query.projectId != null ? query.projectId : body.projectId;
      if (!String(rawProject == null ? '' : rawProject).trim()) {
        return fail(400, 'SCOPE_REQUIRED', '缺少 projectId 项目组上下文');
      }
      const ref = refOf(rawProject);
      if (!ref) return fail(400, 'SCOPE_REQUIRED', '项目组上下文无效');
      if (isSuspended(ref.groupCode)) return suspendedFail();
      const a = this.authorizeV2(ctx, {
        projectId: ref.groupCode, requireProject: true, needDesignatedMember: true, adminExempt: true,
      });
      if (a) return a;
      if (!['OWNER', 'DESIGN', 'SUPERVISOR', 'SUPPLIER', 'CONTRACTOR', 'ADMIN'].includes(ctx.p.role)) {
        return fail(403, 'PERMISSION_DENIED', `角色 ${roleName(ctx.p.role)} 无权提交工程变更`);
      }
      // 存储层永远是 prj-*：组未绑定旧项目则无处落库，明确拒绝而不是写一条查不回来的记录
      if (!ref.legacyProjectId) {
        return fail(400, 'SCOPE_REQUIRED', '该组未绑定旧项目编号（legacyProjectId），暂不能提交变更单');
      }
      const title = String(body.title == null ? '' : body.title).trim();
      const reason = String(body.reason == null ? '' : body.reason).trim();
      if (!title) return fail(400, 'MISSING_FIELD', 'title 不能为空');
      if (!reason) return fail(400, 'MISSING_FIELD', 'reason 不能为空');
      let deltaAmount = 0;
      if (body.deltaAmount !== undefined && body.deltaAmount !== null && body.deltaAmount !== '') {
        deltaAmount = Number(body.deltaAmount);
        if (!Number.isFinite(deltaAmount)) return fail(400, 'INVALID_AMOUNT', 'deltaAmount 必须为数字');
        deltaAmount = Math.round(deltaAmount * 100) / 100;
      }
      let deltaDays = 0;
      if (body.deltaDays !== undefined && body.deltaDays !== null && body.deltaDays !== '') {
        deltaDays = Number(body.deltaDays);
        if (!Number.isFinite(deltaDays)) return fail(400, 'INVALID_AMOUNT', 'deltaDays 必须为数字');
      }

      const now = this.now();
      const row = {
        id: newId('chg', this.d.counters),
        projectId: ref.legacyProjectId,        // 存储口径：prj-*
        title, reason, deltaAmount, deltaDays,
        status: 'PENDING',                     // 写侧统一英文枚举
        createdBy: ctx.p.userId, createdAt: now, updatedAt: now,
      };
      if (!Array.isArray(this.d.changes)) this.d.changes = [];
      this.d.changes.push(row);
      this.audit('CHANGE_CREATE', ctx.p, row.id, JSON.stringify({
        changeId: row.id, projectId: row.projectId, title: row.title,
        deltaAmount: row.deltaAmount, deltaDays: row.deltaDays,
      }));
      this.flush();
      return ok({ item: this.changeItemView(row) });
    }

    // ---------------------------------------------------------------- 变更修改
    // PUT /api/changes/{id} —— 仅提出人本人（+ ADMIN），且必须仍在待审批
    const hitChange = m(/^\/api\/changes\/([A-Za-z0-9_-]+)$/);
    if (method === 'PUT' && hitChange) {
      const row = (Array.isArray(this.d.changes) ? this.d.changes : []).find((x) => x.id === hitChange[1]);
      if (!row) return fail(404, 'NOT_FOUND', '变更单不存在');
      // 权限先判：非本人不泄露「这张单现在是什么状态」
      if (ctx.p.role !== 'ADMIN' && String(row.createdBy || '') !== String(ctx.p.userId)) {
        return fail(403, 'PERMISSION_DENIED', '只有变更提出人本人或平台管理员可以修改');
      }
      const ref = refOf(row.projectId);
      if (ref && isSuspended(ref.groupCode)) return suspendedFail();
      const cur = v1StatusToEnum('changes', row.status);
      if (cur !== 'PENDING') {
        return fail(409, 'CHANGE_ALREADY_DECIDED', `变更单已${enumToV1Status('changes', cur) || row.status}，不能再修改；如需调整请另提一张`);
      }
      const hasAny = ['title', 'reason', 'deltaAmount', 'deltaDays'].some((k) => has(k));
      if (!hasAny) return fail(400, 'MISSING_FIELD', '至少需要提交 title / reason / deltaAmount / deltaDays 之一');

      const changes = {};
      if (has('title')) {
        const title = String(body.title == null ? '' : body.title).trim();
        if (!title) return fail(400, 'MISSING_FIELD', 'title 不能为空');
        if (title !== String(row.title || '')) { changes.title = [row.title, title]; row.title = title; }
      }
      if (has('reason')) {
        const reason = String(body.reason == null ? '' : body.reason).trim();
        if (!reason) return fail(400, 'MISSING_FIELD', 'reason 不能为空');
        if (reason !== String(row.reason || '')) { changes.reason = [row.reason, reason]; row.reason = reason; }
      }
      if (has('deltaAmount')) {
        const n = Number(body.deltaAmount);
        if (!Number.isFinite(n)) return fail(400, 'INVALID_AMOUNT', 'deltaAmount 必须为数字');
        const v = Math.round(n * 100) / 100;
        if (v !== Number(row.deltaAmount || 0)) { changes.deltaAmount = [Number(row.deltaAmount) || 0, v]; row.deltaAmount = v; }
      }
      if (has('deltaDays')) {
        const n = Number(body.deltaDays);
        if (!Number.isFinite(n)) return fail(400, 'INVALID_AMOUNT', 'deltaDays 必须为数字');
        if (n !== Number(row.deltaDays || 0)) { changes.deltaDays = [Number(row.deltaDays) || 0, n]; row.deltaDays = n; }
      }

      if (Object.keys(changes).length > 0) {
        row.updatedAt = this.now();
        this.audit('CHANGE_UPDATE', ctx.p, row.id, JSON.stringify({ changeId: row.id, changes }));
        this.flush();
      }
      return ok({ item: this.changeItemView(row), changed: Object.keys(changes).length > 0 });
    }

    // ---------------------------------------------------------------- 变更审批
    // POST /api/v2/changes/{id}/flow —— 屏 45（业主拍板、监理复核，ADMIN 可代批）
    const hitChangeFlow = m(/^\/api\/v2\/changes\/([A-Za-z0-9_-]+)\/flow$/);
    if (method === 'POST' && hitChangeFlow) {
      const row = (Array.isArray(this.d.changes) ? this.d.changes : []).find((x) => x.id === hitChangeFlow[1]);
      if (!row) return fail(404, 'NOT_FOUND', '变更单不存在');
      const ref = refOf(row.projectId);
      if (ref) {
        if (isSuspended(ref.groupCode)) return suspendedFail();
        const a = this.authorizeV2(ctx, {
          projectId: ref.groupCode, requireProject: true, needDesignatedMember: true, adminExempt: true,
        });
        if (a) return a;
      } else if (ctx.p.role !== 'ADMIN') {
        return fail(403, 'PROJECT_OUT_OF_SCOPE', '该变更单未绑定项目组，仅平台管理员可审批');
      }
      if (!['OWNER', 'SUPERVISOR', 'ADMIN'].includes(ctx.p.role)) {
        return fail(403, 'PERMISSION_DENIED', '工程变更由业主拍板、监理复核；其它角色不能审批');
      }
      const action = String(body.action == null ? '' : body.action).trim().toUpperCase();
      // 前置判定先于入参校验：已决单不再讨论 action 合不合法，统一 409 ——
      // 否则「已审批」的单会因拼错 action 返回 400，前端会以为还有机会重试。
      const cur = v1StatusToEnum('changes', row.status);
      if (cur !== 'PENDING') {
        return fail(409, 'CHANGE_ALREADY_DECIDED', `变更单已${enumToV1Status('changes', cur) || row.status}，不能重复审批`);
      }
      if (!['APPROVE', 'REJECT'].includes(action)) {
        return fail(400, 'INVALID_ACTION', 'action 只能是 APPROVE / REJECT');
      }
      const note = body.note == null ? '' : String(body.note).trim();
      // 驳回必须写理由：不然提出人不知道该改什么，只会原样再提一次
      if (action === 'REJECT' && !note) {
        return fail(400, 'DECISION_NOTE_REQUIRED', '驳回必须填写审批意见（note），否则提出人不知道该改什么');
      }
      const now = this.now();
      row.status = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      row.decidedAt = now;
      row.decidedBy = ctx.p.userId;
      row.decisionNote = note;
      row.updatedAt = now;
      this.audit('CHANGE_DECIDED', ctx.p, row.id, JSON.stringify({
        changeId: row.id, action, from: cur, to: row.status, note,
      }));
      this.flush();
      return ok({ item: this.changeItemView(row) });
    }

    return null; // 不是本方法的端点，交回后续路由
  }

  /* =======================================================================
   * 屏 20：竣工验收 · 质保起算
   *   GET  /api/warranty?projectId=      维保清单（天数为准的展示态 + summary）
   *   POST /api/v2/acceptance/sign       验收签署 → 组 COMPLETED → 质保自动起算
   *
   * 【为什么 warranty 也必须新端点接管】
   *   /api/warranty 现在走 RESOURCES 通用 CRUD：它能按 projectId 过滤，但不会
   *   ① 归一 PG-001 / prj-001（存量 warranty.projectId 是 prj-001）；
   *   ② 算 daysLeft —— v1 只有 until 一个日期字符串，前端各算一遍必有偏差；
   *   ③ 按 daysLeft 重算展示态 —— 存量 status 恒为「维保中」，按它算永远没有过期项。
   *   和 progress / materials / changes 当初的处境一模一样，所以走同一套分流规则。
   *
   * 【v1 兼容（唯一例外，复用既有判断，不新写一份）】
   *   v1 前端（public/app.js）的通用列表页发 `GET /api/warranty?size=200`，**没有
   *   projectId 概念**；v2 屏（组账号池）不带 projectId 必须 400。分流判定直接复用
   *   isV1DemoAccount()（与本文件三子域同一个方法，没有第二份实现）。
   *
   * 【验收签署的两个已知取舍，写在这里免得后面的人重新踩】
   *   ① 档案写权限：ARCHIVE_WRITE_ROLES.acceptance 只有 ADMIN（T-13 冻结 / D-03），
   *      但屏 20 的签署人是业主 / 监理。本端点**不是**用户态「手工往档案柜放一张单」，
   *      而是「签署动作带出的存档」——所以写档案绕过 canWriteArchive，改由本端点自己的
   *      角色白名单（ACCEPTANCE_SIGN_ROLES）把关。档案内容仍受读矩阵约束（见 7-风险）。
   *   ② 判定顺序：已签署(409 ACCEPTANCE_ALREADY_SIGNED) **先于** 组状态(409
   *      NOT_IN_CONSTRUCTION)。因为签署本身就把组推到 COMPLETED，若先判 ACTIVE，
   *      第二次签署永远得到「未处于施工中」而不是「已签署」——两个都是 409，但幂等
   *      语义要求先报「已签署」。组存在 404 → 停组 403 → 权限 403 的顺序不变。
   * ======================================================================= */

  /**
   * 该组的维保行。与 progressRowsOf 同理：**存储层口径是 prj-***，按组查必须先归一。
   * 同时接受组 code 命中的行：未绑定旧项目的组（seed 只有 PG-001/PG-002 有 legacyProjectId）
   * 签署后只能落到组 code 上，若读取端只认 prj-*，这些行会「写进去却查不回来」——
   * 那正是 progress 曾经踩过的坑（灯全灰、看板全空，不报错不告警）。
   */
  warrantyRowsOf(ref) {
    const keys = [ref && ref.legacyProjectId, ref && ref.groupCode]
      .filter(Boolean).map((x) => String(x));
    if (!keys.length) return [];
    return (Array.isArray(this.d.warranty) ? this.d.warranty : [])
      .filter((x) => x && keys.includes(String(x.projectId)));
  }

  /** daysLeft → 展示态枚举；until 非法（daysLeft=null）返回 null，由调用方回显原值，不猜。 */
  warrantyStatusOf(daysLeft) {
    if (daysLeft === null || daysLeft === undefined || !Number.isFinite(Number(daysLeft))) return null;
    const n = Number(daysLeft);
    if (n < 0) return 'EXPIRED';
    if (n <= WARRANTY_EXPIRING_DAYS) return 'EXPIRING';
    return 'ACTIVE';
  }

  /**
   * warranty 行 → 屏 20 契约项。
   * status / statusLabel 是**按 until 距今天数重算**的展示态，不是落盘 status
   * （落盘 status 恒为「维保中」，见 V1_STATUS_LABELS.warranty 注释）。
   */
  warrantyItemView(row, today) {
    const until = dateOnly(row.until);
    const daysLeft = until ? daysBetween(today, until) : null;
    const status = this.warrantyStatusOf(daysLeft)
      || v1StatusToEnum('warranty', row.status)     // until 非法时退回归一后的存量值（仍同一张表）
      || String(row.status || '');
    return {
      id: String(row.id),
      item: String(row.item || ''),
      until: until || (row.until == null ? null : String(row.until)),
      status,
      statusLabel: enumToV1Status('warranty', status) || status,
      contact: maskSensitive(String(row.contact || '')),
      daysLeft,
      createdAt: row.createdAt || null,
    };
  }

  /**
   * 本组**已签署**的验收档案（没有则 null）。
   *
   * 【判定必须带 signedAt，不能只认 type==='acceptance'】seed 给 30 个组各预置了一条
   * acceptance 演示占位档案（arc-xxx-009「竣工验收单 · 演示件」，无 signedAt）。
   * 若把占位档案当作「已签署」，屏 20 在演示数据上永远 409，整个功能不可用。
   * 因此「已签署」的事实标记是本端点写入的 signedAt（source='ACCEPTANCE_SIGN'）。
   */
  /**
   * 活跃档案（未软删除）。
   *
   * 软删除（2026-12-07）后，所有业务查询都应走这里，而不是 (d.archives||[])。
   *
   * 【为什么是方法而不是 idx 上的数组】
   * 最初写成 idx.activeArchives（在 buildRuntimeIndex 里算好），
   * 但有的调用路径（例如测试直接 new OpsEngine 后立刻用）还没跑过
   * buildRuntimeIndex，idx 上是 undefined → 查到空列表。
   * 改成方法后每次按需计算，不依赖索引构建时序，且与 d.archives 永远一致。
   * 数组规模在百级，filter 开销可忽略；若将来上万条再考虑缓存。
   */
  activeArchives() {
    const rows = Array.isArray(this.d.archives) ? this.d.archives : [];
    return rows.filter((x) => x && !x.deletedAt);
  }

  /**
   * 回收站保留期清理：已删超过 RETENTION_DAYS 天的档案物理移除。
   *
   * 【为什么要做】
   * 软删除只打标记，若不清理，d.archives 只增不减 —— 长期运行后单集合膨胀，
   * 每次 load/filter 都在为早已无意义的记录付成本。
   *
   * 【为什么是 90 天】
   * 产品定义：档案是法律凭证，删除后保留 90 天以便误删找回；
   * 超过 90 天视为确实不需要，物理清除。
   *
   * 【清除时同时做什么】
   * · 移除 attachments 里 refType='archives' 且 refId 指向它的记录
   *   —— 否则附件成为孤儿，且 engine.js 的附件归属判定会指向不存在的档案
   * · 写一条 ARCHIVE_PURGE 审计，注明清除条数与涉及 id（审计本身不随档案删除）
   *
   * 【返回值】{ purged: n, ids: [...] }，供调用方记录/展示
   */
  purgeExpiredArchives(retentionDays) {
    const days = Number.isFinite(retentionDays) ? retentionDays : ARCHIVE_TRASH_RETENTION_DAYS;
    const cutoff = new Date(Date.parse(this.now()) - days * 24 * 3600 * 1000).toISOString();
    const rows = Array.isArray(this.d.archives) ? this.d.archives : [];
    const expired = rows.filter((x) => x && x.deletedAt && String(x.deletedAt) < cutoff);
    if (!expired.length) return { purged: 0, ids: [] };

    const ids = expired.map((x) => String(x.id));
    const idSet = new Set(ids);

    // 先清附件（含 meta），避免孤儿
    if (Array.isArray(this.d.attachments)) {
      this.d.attachments = this.d.attachments.filter(
        (a) => !(a && a.refType === 'archives' && idSet.has(String(a.refId))),
      );
    }
    // archives 物理移除
    this.d.archives = rows.filter((x) => !(x && x.id && idSet.has(String(x.id))));

    this.audit('ARCHIVE_PURGE', { userId: null, name: 'system', role: 'ADMIN' }, null,
      `回收站清理：清除 ${ids.length} 条超过 ${days} 天的已删档案（${ids.join(',')}）`);
    this.flush();
    this.buildRuntimeIndex();
    return { purged: ids.length, ids };
  }

  acceptanceOf(groupCode) {
    return this.activeArchives()
      .find((a) => a && String(a.projectId) === String(groupCode)
        && a.type === 'acceptance' && !!a.signedAt) || null;
  }

  routeWarrantyAcceptance(ctx) {
    const { method, path: p, body, query } = ctx;
    const m = (re) => p.match(re);
    const ok = (data) => ctx.ok(data);
    const fail = (s, code, message) => ctx.fail(s, code, message);
    const roleName = (role) => ROLE_LABELS[role] || role;
    const isSuspended = (groupCode) => SuspendGuard.isGroupSuspended(this.d, groupCode);
    const suspendedFail = () => fail(403, 'GROUP_SUSPENDED', '项目组已停组，业务已冻结，请联系项目管理员');
    const todayOf = () => requestToday(query, this.now());
    const refOf = (value) => {
      const s = String(value == null ? '' : value).trim();
      return s ? this.resolveProjectRef(s) : null;
    };

    // ---------------------------------------------------------------- 维保读
    // GET /api/warranty?projectId=PG-001|prj-001 —— 屏 20
    if (method === 'GET' && p === '/api/warranty') {
      const rawProject = String(query.projectId == null ? '' : query.projectId).trim();
      // v1 兼容：v1 通用列表页（无 projectId）交回 RESOURCES CRUD —— 与三子域同一条分流规则
      if (!rawProject && this.isV1DemoAccount(ctx.p.userId)) return null;
      // 没有组上下文就无从判「你能看哪一组」，更绝不能退化成「把全平台维保都给你」
      if (!rawProject) return fail(400, 'SCOPE_REQUIRED', '缺少 projectId 项目组上下文');
      const ref = refOf(rawProject);
      if (!ref) return fail(400, 'SCOPE_REQUIRED', '项目组上下文无效');
      if (isSuspended(ref.groupCode)) return suspendedFail();
      const a = this.authorizeV2(ctx, {
        projectId: ref.groupCode, requireProject: true, needDesignatedMember: true, adminExempt: true,
      });
      if (a) return a;

      const today = todayOf();
      const items = this.warrantyRowsOf(ref).map((row) => this.warrantyItemView(row, today));
      // 最紧急的在前：已过期（负数）→ 即将到期 → 远未到期；until 非法的行排末尾
      items.sort((x, y) => {
        const l = Number.isFinite(x.daysLeft) ? x.daysLeft : Number.POSITIVE_INFINITY;
        const r = Number.isFinite(y.daysLeft) ? y.daysLeft : Number.POSITIVE_INFINITY;
        if (l === r) return 0;
        return l < r ? -1 : 1;
      });
      const summary = { total: items.length, active: 0, expiring: 0, expired: 0 };
      for (const it of items) {
        if (it.status === 'ACTIVE') summary.active += 1;
        else if (it.status === 'EXPIRING') summary.expiring += 1;
        else if (it.status === 'EXPIRED') summary.expired += 1;
      }
      return ok({ projectId: ref.groupCode, legacyProjectId: ref.legacyProjectId, items, summary });
    }

    // ---------------------------------------------------------------- 验收签署
    // POST /api/v2/acceptance/sign —— 屏 20 主操作：验收通过 → 质保起算
    // 入参契约（D-S2 路线① 补的两个缺口）：
    //   · fileId  **必填**（缺 → 400 ATTACHMENT_REQUIRED；不存在/不可见 → 404 NOT_FOUND）：
    //              竣工验收单不允许 0 附件，档案 fileIds 恒为 1 个元素
    //   · opinion 签署意见枚举 ACCEPTED / ACCEPTED_WITH_NOTE（缺 → 默认 ACCEPTED；
    //              非法值 → 400 INVALID_OPINION；没有 REJECTED，理由见 ACCEPTANCE_OPINIONS 注释）
    //   · note    长度上限 ACCEPTANCE_NOTE_MAX（200 字，超 → 400 INVALID_NOTE）
    // 幂等：引擎层 request() 已按 Idempotency-Key 缓存成功结果（重放返回同一 acceptance，
    // 不重复建档）；即使换一个 key 重签，也会被下面的「已签署」判定挡成 409，不会产生第二份。
    if (method === 'POST' && p === '/api/v2/acceptance/sign') {
      const rawProject = String(body.projectId != null ? body.projectId
        : (query.projectId != null ? query.projectId : '')).trim();
      if (!rawProject) return fail(400, 'SCOPE_REQUIRED', '缺少 projectId 项目组上下文');
      // ① 上下文：组存在 → 停组 → 权限（与三子域一致，ADMIN 经 adminExempt 豁免指定成员）
      const ref = refOf(rawProject);
      if (!ref) return fail(404, 'GROUP_NOT_FOUND', '项目组不存在');
      if (isSuspended(ref.groupCode)) return suspendedFail();
      const a = this.authorizeV2(ctx, {
        projectId: ref.groupCode, requireProject: true, needDesignatedMember: true, adminExempt: true,
      });
      if (a) return a;
      // 资格：业主验收、监理核验、管理员兜底；设计 / 供应商 / 施工无资格签认
      if (!ACCEPTANCE_SIGN_ROLES.includes(ctx.p.role)) {
        return fail(403, 'PERMISSION_DENIED', `角色 ${roleName(ctx.p.role)} 无资格签署竣工验收（仅业主 / 监理 / 平台管理员）`);
      }

      // ② 幂等：已签署不再覆盖（先于状态判定，理由见方法头注释 ②）
      const signed = this.acceptanceOf(ref.groupCode);
      if (signed) {
        return fail(409, 'ACCEPTANCE_ALREADY_SIGNED', `本项目已于 ${signed.signedAt} 完成竣工验收签署，不重复签署（如需更正请联系平台管理员）`);
      }

      // ③ 施工中才能验收：DRAFT / COMPLETED / WARRANTY / CLOSED 一律 409
      const g = this.idx.groupsByCode.get(ref.groupCode);
      const from = String((g && (g.groupStatus || g.status)) || 'DRAFT');
      if (from !== 'ACTIVE') {
        return fail(409, 'NOT_IN_CONSTRUCTION', `项目组当前为「${PROJECT_STATE_LABELS[from] || from}」，未处于施工中，不能验收`);
      }
      // 状态迁移只走 PROJECT_TRANSITIONS（不新写状态机）；ACTIVE→COMPLETED 是已放开的边
      if (!(PROJECT_TRANSITIONS[from] || []).includes('COMPLETED')) {
        return fail(409, 'INVALID_TRANSITION', `不允许从 ${PROJECT_STATE_LABELS[from] || from} 迁移到 ${PROJECT_STATE_LABELS.COMPLETED}`);
      }

      const at = this.now();
      const today = todayOf();
      // 验收意见自由文本：长度上限与前端 maxlength=200 同口径（前端限制可绕过，后端必须兜住）
      const rawNote = body.note == null ? '' : String(body.note).trim();
      if (rawNote.length > ACCEPTANCE_NOTE_MAX) {
        return fail(400, 'INVALID_NOTE', `验收意见不超过 ${ACCEPTANCE_NOTE_MAX} 字（当前 ${rawNote.length} 字）`);
      }
      const noteText = rawNote ? maskSensitive(rawNote) : '';

      // 签署意见枚举：不在白名单 → 400。不传按 ACCEPTED（本端点语义就是「通过 → 起算质保」，
      // 给默认值是为了不打断裂的调用方；显式传错值一律 400，绝不静默兜成通过）。
      const rawOpinion = body.opinion == null ? '' : String(body.opinion).trim().toUpperCase();
      const opinion = rawOpinion || 'ACCEPTED';
      if (!ACCEPTANCE_OPINIONS.includes(opinion)) {
        const allow = ACCEPTANCE_OPINIONS.map((k) => `${k}（${ACCEPTANCE_OPINION_LABELS[k]}）`).join(' / ');
        return fail(400, 'INVALID_OPINION',
          `opinion 仅支持 ${allow}；验收不通过没有对应组状态（PROJECT_TRANSITIONS 无拒绝态），整改后重新验收而不是签一份不通过单`);
      }

      // 附件必填：不允许签出一份 0 附件的竣工验收单（档案 fileIds 恒为 1 个元素）
      const rawFileId = body.fileId == null ? '' : String(body.fileId).trim();
      if (!rawFileId) {
        return fail(400, 'ATTACHMENT_REQUIRED', '竣工验收签署必须携带验收单附件（fileId 必填，封面/四方签认单扫描件）');
      }
      // 存在性 + 可见性：与合同签署（signature 的 signatureFileId）同一口径 ——
      // 不可见 / 不存在统一 404：不泄露他人 fileId 的存在性
      const att = this.idx.attachmentsById.get(rawFileId);
      if (!att || !this.fileVisible(att, ctx.p)) return fail(404, 'NOT_FOUND', '附件不存在');
      const fileIds = [rawFileId];

      // ④ 验收档案：**签署带出的存档，不走用户态写权限**（ARCHIVE_WRITE_ROLES.acceptance 仅 ADMIN）。
      //    字段形状与 POST /api/archives 的建档行一致（同为本文件的既有写法，如预算书锁定归档），
      //    只多 signedAt / signedBy / source 三个追溯字段。
      const archive = {
        id: this.newV2Id('arc'),
        projectId: ref.groupCode,                       // 档案口径：组 code（v2）
        type: 'acceptance',
        typeLabel: ARCHIVE_LABELS.acceptance,           // '竣工验收单'，取自 9 类档案表，不硬编码
        title: `${ref.groupCode} · ${ARCHIVE_LABELS.acceptance}`,
        version: 'v1',
        status: 'ARCHIVED',
        fileIds,
        opinion,                                      // 签署意见枚举：ACCEPTED / ACCEPTED_WITH_NOTE
        effectiveDate: today,
        note: noteText || `竣工验收签署（${roleName(ctx.p.role)} ${ctx.p.name || ctx.p.userId}）`
          + `；质保自 ${today} 起算 ${WARRANTY_YEARS} 年（平台默认口径，另有合同约定的以合同为准）`,
        createdBy: ctx.p.userId,
        createdAt: at, updatedAt: at,
        sealed: false,
        signedAt: at, signedBy: ctx.p.userId, source: 'ACCEPTANCE_SIGN',
        traceId: ctx.traceId,
      };
      if (!Array.isArray(this.d.archives)) this.d.archives = [];
      this.d.archives.push(archive);
      for (const fid of fileIds) {
        const att = this.idx.attachmentsById.get(fid);
        if (att) { att.refType = 'archives'; att.refId = archive.id; }
      }

      // ⑤ 组状态 ACTIVE → COMPLETED（组级计时与 EP-86 双写同一落点：
      //    flowStates.completedAt 是 A7 封存扫描的唯一计时源，漏写会永远封存不了）
      g.groupStatus = 'COMPLETED';
      g.status = 'COMPLETED';
      g.statusLabel = PROJECT_STATE_LABELS.COMPLETED;
      g.completedAt = at;
      g.updatedAt = at;
      if (!Array.isArray(this.d.flowStates)) this.d.flowStates = [];
      let st = this.d.flowStates.find((x) => x && String(x.projectId) === ref.groupCode);
      if (!st) {
        st = {
          id: this.newV2Id('flw'), projectId: ref.groupCode, currentStage: null, currentOrder: 0,
          percent: 0, ownerPriceConfirmed: null, quoteConfirmed: false, startReportId: null,
          completedAt: null, createdAt: at, updatedAt: at,
        };
        this.d.flowStates.push(st);
      }
      st.completedAt = at;
      st.updatedAt = at;

      // ⑥ 质保自动起算：主要分项各一条，until = 今天 + WARRANTY_YEARS 年
      //
      // 【去重：只补齐缺的分项，不重复建已有的】
      // 曾经这里是无条件 `WARRANTY_START_ITEMS.map(...)` 全量新建，理由是「还没验收过的组
      // 自然没有质保」。这个假设在真实生命周期里成立，但**不是不变量**：
      //   · 演示库 seed 给 PG-001 预置了 war-001/002（水电、防水），签署后同名两条并存；
      //   · 更实际的：重议流程已实现，「重议后重新验收」一旦落地，同样会重复。
      // 重复的直接后果是屏 20 质保条数翻倍、同名分项出现两个不同起算日，
      // 而 warrantyRowsOf 会如实把两批都返回 —— 用户无从判断哪条作数。
      //
      // 判据用「该存储口径下是否已有同名 item」，与读取端 warrantyRowsOf 同口径
      // （storageProjectId = legacyProjectId || groupCode），保证「写进去的」与「读出来的」一致：
      // 若按组 code 判断而读取按 prj-*，就会出现「判断说没有、读出来却有」的错位。
      const storageProjectId = ref.legacyProjectId || ref.groupCode;
      if (!Array.isArray(this.d.warranty)) this.d.warranty = [];
      const existingItems = new Set(
        this.d.warranty
          .filter((x) => x && String(x.projectId) === String(storageProjectId))
          .map((x) => String(x.item || '')),
      );
      const missingItems = WARRANTY_START_ITEMS.filter((item) => !existingItems.has(item));
      const warrantyRows = missingItems.map((item) => {
        const row = {
          id: newId('war', this.d.counters),
          projectId: storageProjectId,                  // 存储口径：prj-*（无旧项目号的组落到组 code）
          item,
          until: addYears(today, WARRANTY_YEARS),
          status: '维保中',                              // 存量原值口径，展示态由读侧重算
          contact: WARRANTY_CONTACT,
          createdAt: at,
          acceptanceId: archive.id,                     // 追溯：由哪次验收带出
          signedAt: at,
        };
        this.d.warranty.push(row);
        return row;
      });

      this.audit('ACCEPTANCE_SIGN', ctx.p, ref.groupCode, JSON.stringify({
        acceptanceId: archive.id, groupCode: ref.groupCode, legacyProjectId: ref.legacyProjectId,
        from, to: 'COMPLETED', signedAt: at, fileIds, opinion,
        warranties: warrantyRows.map((x) => x.id), note: noteText,
      }));
      this.flush();
      this.buildRuntimeIndex();   // 新档案进 idx，GET /api/archives?type=acceptance 立即可见

      return ok({
        acceptance: {
          id: archive.id, projectId: ref.groupCode,
          signedAt: at, signedBy: ctx.p.userId, note: noteText, opinion,
        },
        group: {
          id: g.id, code: g.code, name: g.name,
          groupStatus: g.groupStatus, status: g.status, statusLabel: g.statusLabel,
          completedAt: g.completedAt || null,
          sealedAt: g.sealedAt || null, sealedPackageId: g.sealedPackageId || null,
        },
        warranties: warrantyRows.map((row) => this.warrantyItemView(row, today)),
      });
    }

    // ---------- 屏 22 · AI 智能体中心（名册 + 真实调用记录） ----------
    // 两个端点都需登录；角色门禁 = 屏 22 的 OWNER / PROJECT_ADMIN / ADMIN。
    // actions 先判：它不是 agents 的子资源路由，但放在前面可避免将来加 /agents/{id} 时被误吃。
    if (method === 'GET' && (p === '/api/v2/agents' || p === '/api/v2/agents/actions')) {
      const a = this.authorizeV2(ctx, { requireProject: false });
      if (a) return a;
      if (!AGENT_ROSTER_ROLES.includes(ctx.p.role)) {
        return fail(403, 'PERMISSION_DENIED', '仅业主 / 项目管理员 / 平台管理员 / AI 智能体可查看调用记录');
      }
      if (p === '/api/v2/agents/actions') {
        // 真实记录只认 agentCalls 集合：绝不从 audit 硬凑行来「让页面好看」。
        // 过滤是白名单式的可选条件，不传就是全平台全时段；非法 projectId 与
        // /agents 的 ?projectId= 同口径报 400 SCOPE_REQUIRED，不另造错误码。
        let rows = (Array.isArray(this.d.agentCalls) ? this.d.agentCalls : []).slice();
        // 方案 B（2026-12-15）：AI 角色（AI_BUDGET / AI_DOC）只能看自己的调用记录 ——
        // 强制 agentId = ctx.p.userId，**不信任外部 query**（传别人的 agentId 也不生效）。
        const isAiViewer = /^AI_/.test(String(ctx.p.role || ''));
        let qAgentId = query && query.agentId != null ? String(query.agentId).trim() : '';
        if (isAiViewer) qAgentId = String(ctx.p.userId);
        const qProjectId = query && query.projectId != null ? String(query.projectId).trim() : '';
        if (qAgentId) rows = rows.filter((x) => x && String(x.agentId) === qAgentId);
        if (qProjectId) {
          const code = this.resolveProjectId(qProjectId);
          if (!code) return fail(400, 'SCOPE_REQUIRED', '项目组上下文无效');
          rows = rows.filter((x) => x && String(x.projectId) === code);
        }
        // 按 at 倒序；同一时刻用 id 倒序兜底，保证顺序稳定，不依赖数组插入顺序。
        rows.sort((x, y) => {
          const c = String(y.at || '').localeCompare(String(x.at || ''));
          return c !== 0 ? c : String(y.id || '').localeCompare(String(x.id || ''));
        });
        return ok({ items: rows.map((x) => this.agentCallView(x)), total: rows.length, note: AGENT_ACTIONS_NOTE });
      }
      return this.agentRosterView(ctx, query);
    }
    // ------------------------------------------------------------------
    // AI 资料员定时工作流
    //
    //   GET  /api/v2/ai/workflow/runs       执行记录（按组/类型筛选）
    //   POST /api/v2/ai/workflow/push       手动触发 08:30 推送
    //   POST /api/v2/ai/workflow/archive    手动触发 18:30 归档
    //
    // 【权限】沿用智能体名册的口径：业主 / 项目管理员 / 平台管理员。
    // AI 资料员本人也可查看自己的执行记录（它就是这个流程的执行者）。
    //
    // 【为什么提供手动触发】定时器只在服务运行时有效；运维在排查
    // 「今天为什么没推送」时需要能立即跑一次并看到结果，而不是等到明天 08:30。
    // 手动触发同样走同日去重，除非显式 force:true。
    // ------------------------------------------------------------------
    if (method === 'GET' && p === '/api/v2/ai/workflow/runs') {
      const a = this.authorizeV2(ctx, { requireProject: false });
      if (a) return a;
      const allow = ['ADMIN', 'OWNER', 'PROJECT_ADMIN', 'AI_DOC'];
      if (!allow.includes(ctx.p.role)) {
        return fail(403, 'PERMISSION_DENIED', '仅业主 / 项目管理员 / 平台管理员 / AI 资料员可查看执行记录');
      }
      const qGroup = query && query.projectId != null ? String(query.projectId).trim() : '';
      const qKind = query && query.kind != null ? String(query.kind).trim() : '';
      let code = '';
      if (qGroup) {
        code = this.resolveProjectId(qGroup);
        if (!code) return fail(400, 'SCOPE_REQUIRED', '项目组上下文无效');
      }
      const rows = this.listWorkflowRuns({
        groupCode: code || null,
        kind: ['daily_push', 'daily_archive'].includes(qKind) ? qKind : null,
        limit: query && query.limit ? Number(query.limit) : 50,
      });
      return ok({
        items: rows,
        total: rows.length,
        schedule: { push: '08:30', archive: '18:30' },
        note: '每行对应一次定时或手动执行；ok=false 表示该组本次失败，error 字段为原因。',
      });
    }

    if (method === 'POST' && (p === '/api/v2/ai/workflow/push' || p === '/api/v2/ai/workflow/archive')) {
      const isPush = p.endsWith('/push');
      const projectId = String((body && body.projectId) || '');
      const a = this.authorizeV2(ctx, {
        projectId: projectId || undefined, requireProject: false,
      });
      if (a) return a;
      const allow = ['ADMIN', 'PROJECT_ADMIN', 'AI_DOC'];
      if (!allow.includes(ctx.p.role)) {
        return fail(403, 'PERMISSION_DENIED', '仅项目管理员 / 平台管理员 / AI 资料员可手动触发');
      }
      let code = '';
      if (projectId) {
        code = this.resolveProjectId(projectId);
        if (!code) return fail(400, 'SCOPE_REQUIRED', '项目组上下文无效');
      }
      const force = body && body.force === true;
      const today = body && body.date ? String(body.date).trim() : undefined;
      // 【R7 · 端点层早失败】与两条工作流入口共用 isValidWorkflowDateKey。
      //   非法 date 直接 400，不进 runDaily*、不写 aiWorkflowRuns、不写审计。
      //   '|' 之类的脏值否则会污染 `${groupCode}|${dateKey}` 分隔符结构。
      if (today !== undefined && !isValidWorkflowDateKey(today)) {
        return fail(400, 'INVALID_DATE', 'date 必须是 YYYY-MM-DD 格式串');
      }
      const result = isPush
        ? this.runDailyPlanPush({ groupCode: code || undefined, today, force })
        : this.runDailyArchive({ groupCode: code || undefined, today, force });
      this.audit(isPush ? 'AI_WORKFLOW_PUSH' : 'AI_WORKFLOW_ARCHIVE', ctx.p,
        code || 'ALL', `手动触发，成功 ${isPush ? result.pushed : result.archived} 组`);
      return ok(result);
    }

    // ------------------------------------------------------------------
    // AI 预算员技能注册表 + 预算问题意图路由（无 LLM，纯规则）
    //
    //   GET  /api/v2/ai/skills        已登记技能清单（4 条，只读）
    //   POST /api/v2/ai/skills/route  意图路由：{ text } → { routed }
    //
    // 【权限】任务卡 §2.3 裁决：沿用 AGENT_ROSTER_ROLES（OWNER / PROJECT_ADMIN /
    //   ADMIN / AI_BUDGET / AI_DOC）+ authorizeV2(requireProject:false)。
    //   不新增角色、不放宽到全员；未登录由 authorizeV2 返回 401。
    // 【不记流水】两条端点都只读：**不写 audit、不写 agentCalls**。
    //   路由不是「一次 AI 动作」，别让它去挤屏 22 的调用次数。
    //   【T4 例外，仅一处】POST /route 显式 execute:true + backfill:true 且真回填成功时，
    //   写一条 audit（BUDGET_ITEM_BACKFILLED，与条目 CRUD 同口径）—— 那是「改清单条目」这个
    //   写动作的痕迹，不是路由动作；**agentCalls 仍一条不写**。默认请求仍是零写入。
    // 【不是回答】全仓零 LLM，这里只回答「该用哪个技能」，不生成答案、不执行技能。
    // ------------------------------------------------------------------
    if (method === 'GET' && p === '/api/v2/ai/skills') {
      const a = this.authorizeV2(ctx, { requireProject: false });
      if (a) return a;
      if (!AGENT_ROSTER_ROLES.includes(ctx.p.role)) {
        return fail(403, 'PERMISSION_DENIED', '仅业主 / 项目管理员 / 平台管理员 / AI 智能体可查看技能注册表');
      }
      const items = AIBudgetSkills.skillRegistryView();
      return ok({ items, total: items.length, note: AIBudgetSkills.AI_BUDGET_SKILLS_NOTE });
    }

    if (method === 'POST' && p === '/api/v2/ai/skills/route') {
      const a = this.authorizeV2(ctx, { requireProject: false });
      if (a) return a;
      if (!AGENT_ROSTER_ROLES.includes(ctx.p.role)) {
        return fail(403, 'PERMISSION_DENIED', '仅业主 / 项目管理员 / 平台管理员 / AI 智能体可调用技能路由');
      }
      // text 契约：必须是非空字符串。空串 / 纯空白 / 数字 / null 一律 400 INVALID_PARAM，
      // 绝不 500，也绝不拿「默认技能」兜底 —— 不是预算问题就该是 null 或拒收。
      const rawText = body && body.text != null ? body.text : null;
      if (typeof rawText !== 'string' || !rawText.trim()) {
        return fail(400, 'INVALID_PARAM', 'text 必须是非空字符串（要路由的预算问题原文）');
      }
      // routed 为 null 也是 200：null 表示「不是预算问题」，不是「接口没找到」。
      const routed = AIBudgetSkills.routeBudgetSkill(rawText);
      // 受控执行适配层（任务 D）：默认 execute:false → 什么都不做（行为与现状一致）。
      // **默认响应仍是 { routed } 一个键**（有测试断言「响应只有 routed，不给答案字段留位置」）。
      // 只有调用方显式传 execute:true 时，才把 execution 状态一并返回（如实说明「未执行」）；
      // 端点**不注入 runner** —— 真实执行器由外部 WorkBuddy/OpenOPC 环境注入，本端点不 spawn、不联网。
      //
      // 【T4 实施（立项 TC-T4-20261222-01 §二 3 / 4）】
      //   · runner 来源：只认宿主进程注入的 this.takeoffRunner（setTakeoffRunner 注入）。
      //     端点自己不硬编码命令、不读环境变量、不 spawn、不联网；未注入（默认）→ adapter 如实
      //     返回 NO_RUNNER（验收 A2 / A8）。
      //   · 结果回填（P4：默认关）：必须调用方**同时**显式传 backfill:true + bookId 才写库；
      //     只写 measuredQty（实测工程量），不碰 quantity / unitPrice / amount ——
      //     「不自动改既有金额」由字段选择本身保证（改价改量仍走人工确认的条目 CRUD）。
      //   · 不带 execute:true 的默认分支一字不动：仍 return ok({ routed })（A1 的端点侧口径）。
      //   · 【异步执行器（受控异步通道 · 默认关）】宿主注入 runner 时显式声明
      //     setTakeoffRunner(fn, { async:true }) → execute:true 分支改走 adapter 的异步入口
      //     executeTakeoffAsync，端点 return 一个 Promise（回填/审计走同一份收束函数），
      //     由 engine.request → server 入口 await 后再响应；不声明（默认）仍走同步入口，
      //     runner 返回 Promise 一律如实 RUNNER_ASYNC_UNSUPPORTED（既有契约零回归）。
      // 回填必须与 execute:true 同时显式传入 —— 单传 backfill 是「要写库但没让执行」，
      // 静默 200 会让人以为回填过了；直接 400 说清。默认请求（不带 backfill）不受影响。
      if (body && body.backfill === true && body.execute !== true) {
        return fail(400, 'BACKFILL_REQUIRES_EXECUTE', 'backfill 必须与 execute:true 同时显式传入');
      }
      if (body && body.execute === true) {
        // 回填前置：先把「要写这本书」的权限/前置/只读边界查清（fail fast，别让 runner 白跑）。
        const wantBackfill = body.backfill === true;
        let backfillBook = null;
        if (wantBackfill) {
          const bookId0 = typeof body.bookId === 'string' ? body.bookId.trim() : '';
          if (!bookId0) {
            return fail(400, 'INVALID_PARAM', 'backfill 需同时传入目标预算书 bookId（要回填到哪本书）');
          }
          // 回填是**写条目**：沿用条目写入的同一道门（ADMIN 或本组席位 AI 预算员 + 停组 +
          // eng_budget + K9/K10 只读边界），口径与 /api/v2/budget/books/{id}/items 的
          // budgetSplitGate 一致。
          // 【为什么不直接调用 budgetSplitGate】它在请求处理函数后半段（分清单那一段）才声明，
          // 此处引用会落进 const 的暂时死区 → ReferenceError。按同一判据就地实现，不引入顺序依赖。
          const books0 = Array.isArray(this.d.budgetBooks) ? this.d.budgetBooks : [];
          const book0 = books0.find((b) => b && String(b.id) === bookId0);
          if (!book0) return fail(404, 'BOOK_NOT_FOUND', '预算书不存在');
          const groupCode0 = String(book0.groupCode);
          if (SuspendGuard.isGroupSuspended(this.d, groupCode0)) {
            return fail(403, 'GROUP_SUSPENDED', '项目组已停组，暂不能回填清单条目');
          }
          const dm0 = (Array.isArray(this.d.designatedMembers) ? this.d.designatedMembers : [])
            .find((x) => x && String(x.groupCode) === groupCode0);
          const isSeatedAi0 = ctx.p.role === 'AI_BUDGET'
            && !!dm0
            && (Array.isArray(dm0.aiBudgetIds) ? dm0.aiBudgetIds : []).map(String).includes(String(ctx.p.userId));
          if (!isSeatedAi0 && ctx.p.role !== 'ADMIN') {
            return fail(403, 'BOOK_SPLIT_FORBIDDEN', '仅本组 AI 预算员可回填清单实测工程量');
          }
          if (String(book0.windowType) !== 'eng_budget') {
            return fail(400, 'NOT_ENG_BUDGET_WINDOW', '只有工程预算书的条目可回填实测工程量（材料/劳务窗口金额由它派生）');
          }
          const ro0 = BudgetItems.bookItemsReadonly(book0);
          if (ro0) return fail(409, ro0.code, ro0.message);
          backfillBook = book0;
        }

        // runner 只来自宿主注入槽（HTTP 请求体传不了函数）→ 未注入即 undefined → NO_RUNNER。
        const runner = typeof this.takeoffRunner === 'function' ? this.takeoffRunner : undefined;

        // 【收束】拿到 execution 之后的一切（响应 + 可选回填/审计/落库）收进一个局部函数：
        //   · 同步分支（默认）立刻调用它 → 返回值与改前逐字段一致；
        //   · 异步分支（宿主 setTakeoffRunner(fn,{async:true})）把它挂到 Promise 上，
        //     由 engine.request / server 入口 await 后再响应。
        // 两条通道共用**同一份**回填/审计代码 —— 不存在两份实现跑偏的可能。
        const finishTakeoffRoute = (execution) => {
          if (!wantBackfill) return ok({ routed, execution });

          // 【await 后重查（TOCTOU 守卫 · QA MEDIUM-1）】异步 runner 在 await 期间书可能被
          //   锁定/作废/清单已发送/删除 —— 回填写库前按「当下」库重查 book 与只读边界（K9/K10）。
          //   同步路径无 yield 点，这里对它是等价的（结果不变）。
          const nowBooks4 = Array.isArray(this.d.budgetBooks) ? this.d.budgetBooks : [];
          const nowBook4 = nowBooks4.find((x) => x && String(x.id) === String(backfillBook.id)) || null;
          if (!nowBook4) {
            return ok({ routed, execution, backfill: {
              requested: true, applied: false, reason: 'BOOK_NOT_FOUND',
              bookId: backfillBook.id, updated: [], skipped: [],
            } });
          }
          const roNow4 = BudgetItems.bookItemsReadonly(nowBook4);
          if (roNow4) {
            return ok({ routed, execution, backfill: {
              requested: true, applied: false, reason: roNow4.code,
              bookId: backfillBook.id, updated: [], skipped: [],
              message: roNow4.message,
            } });
          }

          // 结果回填：仅「执行成功 + runner 自报 ok + 挑得出可回填项」才写库；否则只如实回报。
          const updItems = (Array.isArray(this.d.budgetItems) ? this.d.budgetItems : [])
            .filter((x) => x && String(x.bookId) === String(backfillBook.id));
          const plan = TakeoffAdapter.planTakeoffBackfill(execution, { items: updItems });
          const backfill = {
            requested: true,
            applied: false,
            reason: plan.reason,
            bookId: backfillBook.id,
            updated: [],
            skipped: plan.skipped,
          };
          if (plan.applicable) {
            const arr = Array.isArray(this.d.budgetItems) ? this.d.budgetItems : [];
            const idxById = new Map();
            for (let i = 0; i < arr.length; i += 1) {
              const row = arr[i];
              if (row && String(row.bookId) === String(backfillBook.id)) idxById.set(String(row.id), i);
            }
            const at = this.now();
            const by = ctx.p.userId;
            for (const u of plan.updates) {
              const pos = idxById.get(String(u.itemId));
              // plan 已按同一份条目挑过，理论上到不了这里；防御性跳过，绝不新建条目。
              if (pos === undefined) continue;
              // 就地只改 measuredQty + 更新痕迹：quantity / unitPrice / amount 原样保留（不自动改金额）。
              arr[pos] = { ...arr[pos], measuredQty: u.measuredQty, updatedAt: at, updatedBy: by };
              backfill.updated.push({
                itemId: u.itemId, measuredQty: u.measuredQty, beforeMeasuredQty: u.beforeMeasuredQty,
              });
            }
            if (backfill.updated.length) {
              backfill.applied = true;
              // 与条目 CRUD 同口径：写 audit（BUDGET_ITEM_BACKFILLED），**不写 agentCalls**
              //（回填是写清单条目，不是一次 AI 对话动作）。
              this.audit('BUDGET_ITEM_BACKFILLED', ctx.p, backfillBook.id, JSON.stringify({
                bookId: backfillBook.id,
                skillId: routed ? routed.skillId : '',
                updated: backfill.updated.length,
                items: backfill.updated.map((x) => x.itemId),
              }));
              this.flush();
            }
          }
          return ok({ routed, execution, backfill });
        };

        // 【受控异步通道（默认关）】宿主显式声明 runner 是异步执行器（setTakeoffRunner(fn,{async:true})）
        // 时走适配层的异步入口：runner 返回 Promise 时 await 它，用 resolve 出来的结果走同一份收束
        // （回填 / 审计口径一字不变）。端点此时 return 的是 Promise，由 engine.request 兜住 await。
        // 未声明（默认）→ 仍走同步入口 executeTakeoff：runner 返回 Promise 一律如实
        // RUNNER_ASYNC_UNSUPPORTED（行为与改前 100% 一致）。
        if (this.takeoffRunnerAsync === true) {
          return TakeoffAdapter.executeTakeoffAsync({ routed, execute: true, runner })
            .then((execution) => finishTakeoffRoute(execution));
        }
        const execution = TakeoffAdapter.executeTakeoff({ routed, execute: true, runner });
        return finishTakeoffRoute(execution);
      }
      return ok({ routed });
    }

    // ------------------------------------------------------------------
    // AI 资料员辅助（无 LLM、只读）：分类检索 / 内容摘要 / 信息校验 / 问答支持
    //
    //   GET  /api/v2/ai/doc/search    分类检索（type/q/from/to + 分页）
    //   GET  /api/v2/ai/doc/summary   内容摘要（规则汇总，无 LLM）
    //   GET  /api/v2/ai/doc/validate  信息校验（规则级 issues）
    //   POST /api/v2/ai/doc/ask       问答支持（规则检索问答，命中档案 + 理由）
    //
    // 【权限】沿用 AGENT_ROSTER_ROLES（OWNER / PROJECT_ADMIN / ADMIN / AI_BUDGET / AI_DOC）
    //   + authorizeV2(projectId 必填, requireProject:true)。非本组成员 → 403 NOT_GROUP_MEMBER；
    //   跨组天然拒绝。**只返回 visibleArchiveTypes(role) 内的类型**（acceptance 仅 ADMIN）。
    // 【只读】4 个端点都不写 audit、不写 agentCalls、不写 aiWorkflowRuns（与 /ai/skills 同口径）。
    // 【不编造】命中 0 条时 answerDocs 返回 null；摘要/检索都如实返回空。
    // 【数据源】archives（activeArchives，已排除软删）→ 经 shapeV2('archives', row, role) 投影，
    //   脱敏与金额裁剪沿用现有口径（AI_DOC 看不到金额）。
    // ------------------------------------------------------------------
    const aiDocReadable = (ctx1) => {
      const allow = ['ADMIN', 'OWNER', 'PROJECT_ADMIN', 'AI_DOC'];
      return allow.includes(ctx1.p.role);
    };

    if (method === 'GET' && (p === '/api/v2/ai/doc/search' || p === '/api/v2/ai/doc/summary' || p === '/api/v2/ai/doc/validate')) {
      const projectId = String(query.projectId || '');
      if (!projectId) return fail(400, 'SCOPE_REQUIRED', 'AI 资料员辅助必须携带 projectId');
      const a = this.authorizeV2(ctx, { projectId, requireProject: true, needDesignatedMember: false });
      if (a) return a;
      if (!aiDocReadable(ctx)) {
        return fail(403, 'PERMISSION_DENIED', '仅业主 / 项目管理员 / 平台管理员 / AI 资料员可使用 AI 资料员辅助');
      }
      if (ctx.p.role !== 'ADMIN' && !this.isDesignated(projectId, ctx.p.userId)) {
        return fail(403, 'PROJECT_OUT_OF_SCOPE', '越出可见项目范围');
      }
      // 可见档案：activeArchives ∩ visibleArchiveTypes(role)，再经 shapeV2 投影（脱敏/金额裁剪）
      const allowed = this.visibleArchiveTypes(ctx.p.role);
      const rows = this.activeArchives()
        .filter((x) => x && String(x.projectId) === projectId && allowed.includes(x.type))
        .map((x) => this.shapeV2('archives', x, ctx.p.role))
        .filter(Boolean);

      if (p.endsWith('/search')) {
        const type = query.type != null ? String(query.type).trim() : '';
        if (type && !allowed.includes(type)) {
          return fail(403, 'PERMISSION_DENIED', '无权访问该类档案');
        }
        const res = AIDocAssist.searchDocs(rows, {
          type, q: query.q, from: query.from, to: query.to, status: query.status,
          page: query.page, size: query.size,
        });
        return ok({
          items: res.items, total: res.total, page: res.page, size: res.size,
          allowedTypes: allowed, note: AIDocAssist.AI_DOC_ASSIST_NOTE,
        });
      }

      if (p.endsWith('/summary')) {
        const res = AIDocAssist.summarizeDocs(rows, {
          type: query.type, q: query.q, from: query.from, to: query.to, status: query.status,
        });
        return ok({ ...res, allowedTypes: allowed });
      }

      // /validate
      const res = AIDocAssist.validateDocs(rows);
      return ok({ ...res, allowedTypes: allowed, note: AIDocAssist.AI_DOC_ASSIST_NOTE });
    }

    if (method === 'POST' && p === '/api/v2/ai/doc/ask') {
      const projectId = String((body && body.projectId) || '');
      if (!projectId) return fail(400, 'SCOPE_REQUIRED', 'AI 资料员辅助必须携带 projectId');
      const a = this.authorizeV2(ctx, { projectId, requireProject: true, needDesignatedMember: false });
      if (a) return a;
      if (!aiDocReadable(ctx)) {
        return fail(403, 'PERMISSION_DENIED', '仅业主 / 项目管理员 / 平台管理员 / AI 资料员可使用 AI 资料员辅助');
      }
      if (ctx.p.role !== 'ADMIN' && !this.isDesignated(projectId, ctx.p.userId)) {
        return fail(403, 'PROJECT_OUT_OF_SCOPE', '越出可见项目范围');
      }
      const rawText = body && body.text != null ? body.text : null;
      if (typeof rawText !== 'string' || !rawText.trim()) {
        return fail(400, 'INVALID_PARAM', 'text 必须是非空字符串（要询问的资料问题原文）');
      }
      const allowed = this.visibleArchiveTypes(ctx.p.role);
      const rows = this.activeArchives()
        .filter((x) => x && String(x.projectId) === projectId && allowed.includes(x.type))
        .map((x) => this.shapeV2('archives', x, ctx.p.role))
        .filter(Boolean);
      const routed = AIDocAssist.answerDocs(rows, rawText);
      return ok({ routed, note: AIDocAssist.AI_DOC_ANSWER_NOTE });
    }

    // 屏 22 骨架里的 POST /api/v2/agents/{id}/confirm 不在本期实现：
    // 系统没有「建议」这个概念，确认动作无从谈起。此处**故意不写分支**，
    // 让它自然落到 route() 末尾的 404，前端据此不显示该按钮。

    return null; // 不是本方法的端点，交回后续路由
  }

  route(ctx) {
    const { method, path: p, body, query } = ctx;
    const m = (re) => p.match(re);

    // ---------- 公共 ----------
    // EP-11：只追加键，users 保持 v1 语义 = 6；201 账号统计放 accounts（T-09）
    if (method === 'GET' && p === '/api/health') return ctx.ok({ status: 'UP', schemaVersion: this.d.schemaVersion, users: this.d.users.length, projects: this.d.projects.length, ...this.v2HealthExtras() });
    // EP-12：只追加键，roles.length===6 / projectStates.length===5 不变
    if (method === 'GET' && p === '/api/meta') {
      return ctx.ok({
        name: '室内家装工程项目管理智能平台', policyVersion: this.d.policyVersion,
        roles: ROLES.map((r) => ({ key: r, label: ROLE_LABELS[r] })), publicRoles: PUBLIC_ROLES,
        projectStates: PROJECT_STATES.map((s) => ({ key: s, label: PROJECT_STATE_LABELS[s] })),
        modules: MODULES, demoAccounts: this.d.users.map((u) => ({ username: u.username, role: u.role, label: ROLE_LABELS[u.role] })),
        note: '管理员使用后台功能；其他人员注册后须经管理员审核方可进入平台',
        ...this.v2MetaExtras(),
      });
    }

    // X-03 ①：公开 v2 端点（portal / intro / roles / faq / flow.stages），置于「以下均需登录」之前
    const publicV2 = this.routePublicV2(ctx);
    if (publicV2) return publicV2;

    // ---------- 认证 ----------
    if (method === 'POST' && p === '/api/auth/register') {
      const username = String(body.username || '').trim().toLowerCase();
      const name = String(body.name || '').trim();
      const role = String(body.role || '').toUpperCase();
      const password = String(body.password || '');
      if (!/^[a-z0-9_]{3,24}$/.test(username)) return ctx.fail(400, 'INVALID_USERNAME', '用户名需为 3–24 位小写字母、数字或下划线');
      if (!name || name.length > 40) return ctx.fail(400, 'INVALID_NAME', '姓名不能为空且不超过 40 字');
      if (role !== 'ADMIN' && !PUBLIC_ROLES.includes(role)) return ctx.fail(400, 'INVALID_ROLE', '角色不合法；管理员账号不可自助注册');
      if (role === 'ADMIN') return ctx.fail(403, 'ADMIN_SELF_REGISTER_FORBIDDEN', '管理员账号由平台内置，不允许自助注册');
      if (password.length < 8) return ctx.fail(400, 'WEAK_PASSWORD', '密码至少 8 位');
      if (this.d.users.some((u) => u.username === username)) return ctx.fail(409, 'USERNAME_TAKEN', '该用户名已被注册');
      const { salt, hash } = hashPassword(password);
      const u = {
        id: newId('usr', this.d.counters), username, passwordSalt: salt, passwordHash: hash,
        name, role, status: 'PENDING', phone: maskSensitive(String(body.phone || '')),
        credential: maskSensitive(String(body.credential || '')), projectIds: [],
        createdAt: this.now(), reviewedAt: null, reviewer: null,
      };
      this.d.users.push(u);
      this.audit('USER_REGISTER', null, u.id, `${u.name} 提交 ${ROLE_LABELS[role]} 认证申请`);
      this.flush();
      return ctx.ok({ user: publicUser(u), notice: '注册成功，请等待管理员审核通过后登录' });
    }

    if (method === 'POST' && p === '/api/auth/login') {
      const username = String(body.username || '').trim().toLowerCase();
      // X-01：v1 users 未命中时才回退 groupAccounts；命中 v1 用户时校验逻辑完全不变
      let u = this.d.users.find((x) => x.username === username);
      let isPool = false;
      if (!u && Array.isArray(this.d.groupAccounts)) {
        u = this.d.groupAccounts.find((x) => x.username === username);
        isPool = !!u;
      }
      // 【锁定校验放在密码校验之前】
      // 若放在之后，攻击者仍能从响应差异（401 秒回 vs 423 带锁定信息）
      // 推断「密码是否正确」，锁定形同虚设。
      // 代价：锁定期间输入正确密码也一律 423 —— 接受，这符合锁定的本意。
      const lockState = this.loginLockState(u);
      if (lockState.locked) {
        this.audit('LOGIN_BLOCKED_LOCKED', null, username,
          `账号锁定中，剩余 ${lockState.remainSeconds} 秒（至 ${lockState.until}）`);
        this.flush();
        return ctx.fail(423, 'ACCOUNT_LOCKED',
          `账号因连续登录失败已锁定，请 ${Math.ceil(lockState.remainSeconds / 60)} 分钟后再试，或联系管理员解锁`,
          { remainSeconds: lockState.remainSeconds, lockedUntil: lockState.until });
      }

      if (!u || !verifyPassword(String(body.password || ''), u.passwordSalt, u.passwordHash)) {
        const r = this.registerLoginFailure(u, username);
        this.flush();
        if (r.locked) {
          return ctx.fail(423, 'ACCOUNT_LOCKED',
            `账号因连续登录失败已锁定，请 ${LOGIN_LOCK_MINUTES} 分钟后再试，或联系管理员解锁`,
            { remainSeconds: LOGIN_LOCK_MINUTES * 60, lockedUntil: r.until });
        }
        return ctx.fail(401, 'INVALID_CREDENTIALS', '用户名或密码错误');
      }
      if (u.status === 'PENDING') return ctx.fail(403, 'CERTIFICATION_REQUIRED', '账号待管理员审核，暂不能进入平台');
      if (u.status !== 'APPROVED') return ctx.fail(403, 'ACCOUNT_DISABLED', '账号已停用或驳回，请联系管理员');
      // M4 停组禁登：仅当账号「全部」所属组都停组时禁登；部分停组仍允许登录（轮转账号跨组服务）。
      const suspendedGroupIds = (Array.isArray(u.groupIds) ? u.groupIds : []).filter((gid) => SuspendGuard.isGroupSuspended(this.d, gid));
      if (SuspendGuard.isUserAllGroupsSuspended(this.d, u)) {
        this.audit('LOGIN_BLOCKED_SUSPENDED', { userId: u.id, role: u.role }, u.id, `全部所属组停组（${suspendedGroupIds.join(',') || '-'}），拒绝登录`);
        this.flush();
        return ctx.fail(403, 'GROUP_SUSPENDED', '项目组已停组，暂不能登录，请联系项目管理员');
      }
      // 登录成功：清空失败计数与锁定状态（新的失败周期从 0 开始）
      this.clearLoginFailures(u);
      const token = newToken();
      const expiresAt = new Date(Date.now() + 12 * 3600 * 1000).toISOString();
      this.d.sessions[token] = { userId: u.id, createdAt: this.now(), expiresAt, ...(isPool ? { accountSource: 'pool' } : {}) };
      this.audit('LOGIN', { userId: u.id, role: u.role }, u.id, '登录成功');
      this.flush();
      const pub = publicUser(u);
      if (pub) { pub.credential = maskSensitive(pub.credential || ''); delete pub.machineCode; }
      return ctx.ok({
        token, expiresAt, user: pub, isAdmin: u.role === 'ADMIN',
        modules: MODULES.filter((x) => !x.adminOnly || u.role === 'ADMIN'),
        suspendedGroupIds, // M4：该账号所属组中已停组的 groupId 列表（前端据此禁用对应组入口）
        ...this.loginExtras(u), // EP-08：只追加 groupIds / roleEntry / archiveTypes / flowStages
      });
    }

    if (method === 'POST' && p === '/api/auth/logout') {
      if (!ctx.p) return ctx.fail(401, 'AUTH_REQUIRED', '请先登录');
      delete this.d.sessions[ctx.p.token];
      this.audit('LOGOUT', ctx.p, ctx.p.userId, '退出登录');
      this.flush();
      return ctx.ok({ loggedOut: true });
    }

    if (method === 'GET' && p === '/api/auth/me') {
      if (!ctx.p) return ctx.fail(401, 'AUTH_REQUIRED', '请先登录');
      let u = this.d.users.find((x) => x.id === ctx.p.userId);
      if (!u && Array.isArray(this.d.groupAccounts)) u = this.d.groupAccounts.find((x) => x.id === ctx.p.userId);
      const pub = publicUser(u);
      if (pub) { pub.credential = maskSensitive(pub.credential || ''); delete pub.machineCode; }
      return ctx.ok({ user: pub, modules: MODULES.filter((x) => !x.adminOnly || ctx.p.role === 'ADMIN'), policyVersion: this.d.policyVersion, ...this.loginExtras(u || { id: ctx.p.userId, role: ctx.p.role }) });
    }

    // ---------- 只读分享（无需登录） ----------
    let hit = m(/^\/api\/public\/share\/([A-Za-z0-9_-]+)$/);
    if (method === 'GET' && hit) {
      const s = this.d.shares.find((x) => x.token === hit[1]);
      if (!s || s.revoked || s.expiresAt < this.now()) return ctx.fail(404, 'SHARE_NOT_FOUND', '分享链接不存在、已吊销或已过期');
      const proj = this.d.projects.find((x) => x.id === s.projectId);
      if (!proj) return ctx.fail(404, 'PROJECT_NOT_FOUND', '项目不存在');
      const base = {
        code: proj.code, name: proj.name, area: proj.area, status: proj.status,
        statusLabel: PROJECT_STATE_LABELS[proj.status], startDate: proj.startDate, endDate: proj.endDate,
        shareScope: s.scope, generatedAt: s.createdAt, expiresAt: s.expiresAt,
      };
      const nodes = this.d.progress.filter((x) => x.projectId === proj.id)
        .map((x) => ({ node: x.node, planStart: x.planStart, planEnd: x.planEnd, percent: x.percent, status: x.status }));
      base.progressPercent = nodes.length ? Math.round(nodes.reduce((a, b) => a + (Number(b.percent) || 0), 0) / nodes.length) : 0;
      if (s.scope === 'PROGRESS') base.nodes = nodes;
      this.audit('SHARE_VIEW', null, s.id, `只读分享 ${proj.code} 被访问`);
      this.flush();
      return ctx.ok({ project: base, notice: '只读分享：已隐藏联系方式、预算与单价等敏感字段' });
    }

    // ---------- 以下均需登录 ----------
    if (!ctx.p) return ctx.fail(401, 'AUTH_REQUIRED', '请先登录');

    // 平台治理元数据：角色 × 窗口权限矩阵（window_acl 首次对外；只读，需登录，不要求 projectId）
    // 数据源全部取自 shared/window_acl.js 既有导出，此处仅做契约映射；不可见格统一映射为 null。
    if (method === 'GET' && p === '/api/v2/meta/permission-matrix') {
      const roles = WindowACL.WINDOW_ROLES.map((k) => ({ key: k, label: ROLE_LABELS[k] || k }));
      const windows = WindowACL.WINDOWS.map((w) => ({ key: w.key, label: w.label, seats: Array.isArray(w.seats) ? w.seats.slice() : [] }));
      const resources = WindowACL.RESOURCES.map((r) => ({ key: r.key, label: r.label }));
      const cols = WindowACL.MATRIX_COLS.slice();
      const matrix = {};
      for (const role of WindowACL.WINDOW_ROLES) {
        const row = WindowACL.WINDOW_MATRIX[role] || {};
        matrix[role] = {};
        for (const col of cols) {
          const cell = row[col];
          matrix[role][col] = cell === 'w' ? 'w' : cell === 'r' ? 'r' : null;
        }
      }
      return ctx.ok({ roles, windows, resources, cols, matrix });
    }

    // 48 屏菜单准入：按「当前登录角色」返回可进屏列表，供前端导航过滤。
    //
    // 【为什么做成端点而不是前端内置一份】
    // shared/screen_acl.js 是服务端模块，浏览器取不到；且它是按 WINDOW_MATRIX
    // 推导的 —— 前端若各存一份，窗口矩阵一改就两边不一致。
    // 由服务端计算后下发，保证「菜单能进」与「后端能过」同源。
    //
    // 【为什么只返回自己角色的】
    // 不暴露全角色准入表：普通角色无需知道别人的菜单边界（也少一处信息泄露面）。
    // 屏 46「角色权限矩阵」另有端点展示完整矩阵，那是产品明确要展示的。
    if (method === 'GET' && p === '/api/v2/meta/my-screens') {
      const a = this.authorizeV2(ctx, { requireProject: false }); if (a) return a;
      const list = screensOf(ctx.p.role);
      return ctx.ok({
        role: ctx.p.role,
        total: list.length,
        screens: list,
        // 附带判定依据，便于排查「某屏为什么我进不去」
        basis: Object.fromEntries(
          list.map((no) => [no, SCREEN_ACL[no] && SCREEN_ACL[no].grant ? Object.keys(SCREEN_ACL[no].grant)[0] : 'unknown']),
        ),
      });
    }

    // ---------- 预算窗口域（屏 28–33）· 只读元数据与窗口列表 ----------
    // 【权限边界】本组两个端点只返回「窗口可见性 + 席位构成」，**不构成预算书的写权限**。
    // 预算书是业主确认后的合同依据，写操作必须另经 authorizeV2 + 窗口层判定（见后续写端点），
    // 不得因为这里返回了某窗口就放行写。ADMIN 在 canWindow 上全域放行，同样只代表「能看」。
    if (method === 'GET' && p === '/api/v2/budget/tiers') {
      // 三档是公共业务元数据（shared/budget_tiers.js 常量，不入库），故不要求 projectId。
      const tiers = BudgetTiers.TIER_KEYS.map((key) => {
        const t = BudgetTiers.TIERS[key];
        return {
          key: t.key,
          label: t.label,
          order: t.order,
          unitPriceTarget: t.unitPriceTarget,
          unitPriceInitial: t.unitPriceInitial,
          baseArea: t.baseArea,
          counts: { ...t.counts },
          segments: { ...t.segments },
          // 按 baseArea 折算的展示值，省得前端各自乘；走 amountOfTier 保证与取整规则同源
          amountInitialAtBase: BudgetTiers.amountOfTier(key, t.baseArea, { initial: true }),
          amountTargetAtBase: BudgetTiers.amountOfTier(key, t.baseArea),
        };
      });
      return ctx.ok({
        tiers,
        splitRatio: {
          material: BudgetTiers.SPLIT_RATIO.material.slice(),
          labor: BudgetTiers.SPLIT_RATIO.labor.slice(),
          auxiliary: BudgetTiers.SPLIT_RATIO.auxiliary,
        },
      });
    }

    if (method === 'GET' && p === '/api/v2/budget/windows') {
      // 防御旧进程/旧快照：this.d.budgetWindows 可能不存在（本集合是后加的，惰性创建）。
      // 用浅拷贝视图把它兜成空数组，绝不在此就地补键 —— 读端点不产生写。
      const view = Array.isArray(this.d.budgetWindows)
        ? this.d
        : Object.assign({}, this.d, { budgetWindows: [] });

      const user = { userId: ctx.p.userId, role: ctx.p.role, groupIds: ctx.p.groupIds };
      const rawGroup = query.projectId == null ? '' : String(query.projectId).trim();

      // 可见性只走 canWindow（角色层）；席位层只用于 seatCount/seatRoles 的「实际人数」口径。
      const visible = BudgetWindow.windowsOfUser(view, user);
      let slots = visible;
      let groupCode = null;
      // totalAll/hiddenCount 只对「单组视角」有意义；不带 projectId 是跨组聚合，两者给 null。
      // 语义：totalAll = 该组窗口总数（与可见性无关），hiddenCount = 因无席位而不可见的个数。
      // 用途：DESIGN/SUPPLIER 这类只有部分窗口席位的角色，屏 28 要能提示「你只看到 N 个，还有 M 个」，
      // 否则他们会以为「本项目只有工程预算窗口」。注意 items **仍只含可见的**，不得为凑数塞入不可见项。
      let totalAll = null;
      if (rawGroup) {
        // 组标识兼容 groupCode('PG-001') 与 groupId('grp-001')
        const resolved = this.resolveProjectId(rawGroup);
        groupCode = resolved || rawGroup;
        // 无权/不存在 → 空数组，不 403：403 会暴露「该组存在但你看不到」
        slots = visible.filter((s) => s.groupCode === groupCode);
        // 组不存在时不报窗口数（否则会给一个不存在的组编出「共 3 个」）
        totalAll = resolved ? BudgetWindow.WINDOW_TYPES.length : null;
      }

      // 【B-S1·选书】该组「已拆」的工程预算书 —— 它就是给 mat/labor 窗口算拆分后金额的那本
      // （见 windowAmountOf）。只认 eng_budget 书：mat/labor 窗口的金额本就是它 split 的派生物，
      // 拿 mat/labor 书反算 mat/labor 金额是循环论证；且 B-S1 之前产出的 mat/labor 书各带一份
      // 「整屋口径」的 split，绝不能拿来当拆分金额（否则 mat 又显示成 117,760 整屋总额）。
      //
      // 【为什么不沿用 .find 取第一条】数组顺序不可控：组内可能有多本 eng 书带 split
      // （v1 已拆、v2 重议后重拆；或旧数据留了 SUPERSEDED 的 split）。改为「生效态优先 → 版本最新」：
      //   · 生效态 = CONFIRMED | LOCKED。LOCKED 是 CONFIRMED 的归档后继态 —— 锁定后 split 仍在、
      //     清单可能早已发给供应商；若只认 CONFIRMED，锁定那一刻 mat/labor 金额就会回退成整屋总额，
      //     与本次修复「别拿整屋总额冒充材料窗口金额」的方向正好相反。
      //   · 同态多本取 version 最大者（重议后重拆只可能落在最新版本上）。
      //   · 没有任何生效态版本带 split（只剩 SUPERSEDED/VOID 的旧 split，或手工改过的数据）
      //     → 退回全部候选里版本最新的一本（保守兜底）：这样「只有一本书带 split」时
      //     行为与改前完全一致，且旧数据不会突然变成「未拆」。
      const splitBooks = (Array.isArray(this.d.budgetBooks) ? this.d.budgetBooks : [])
        .filter((b) => b && b.split && String(b.windowType) === 'eng_budget');
      const pickSplitBook = (gc) => {
        const mine = splitBooks.filter((b) => String(b.groupCode) === String(gc));
        if (!mine.length) return null;
        const active = mine.filter((b) => b.status === 'CONFIRMED' || b.status === 'LOCKED');
        const pool = active.length ? active : mine;
        return pool.reduce(
          (best, b) => ((Number(b.version) || 0) > (Number(best.version) || 0) ? b : best),
          pool[0],
        );
      };

      // 【M3】金额可见性（AI 预算员审查 2026-12-16 M3，口径按 team-lead 裁决修正为
      // 「按窗口归属 + 白名单」，不是按角色一刀切）：
      //   ① 白名单角色（AuthV2.canMoneyArchive：ADMIN/OWNER/DESIGN/PROJECT_ADMIN/AI_BUDGET）
      //     看全部窗口金额 —— 与 archives 的「钱类档案裁剪」同一个真源，**不另写角色数组**。
      //   ② 非白名单角色（SUPPLIER / CONTRACTOR / AI_DOC）只允许看**自己那张清单**所在的窗口
      //     金额（见 BUDGET_WINDOW_LIST_ROLE 的说明）：SUPPLIER × mat_budget、CONTRACTOR ×
      //     labor_budget。其余组合（SUPPLIER 看 labor_budget、任何人看 eng_budget 的整屋总价、
      //     AI_DOC 看任意窗口）金额一律 null + masked。
      //     —— 不能一刀切的原因：既有裁决（auth.js Q-16/N-01、architecture A-11/T-19）认定
      //        「报价清单/合同是定向流程单据，不受金额裁剪」，拆出三张清单后材料商必须看得到
      //        自己那张清单的钱，否则 S-05/S-06 那类下游动作直接断链。
      //   ③ 本改动**不改可见性**：不可见窗口仍 403 / 不出现在列表里（canWindow 一字未动），
      //      这里只决定「已经能读到的窗口，金额给不给」。
      const canMoney = AuthV2.canMoneyArchive(ctx.p.role);
      const roleKey = String(ctx.p.role || '');
      // 该角色在该窗口是否允许看金额（engine 内唯一判据，items.map 里只调它）
      const moneyAllowedIn = (windowType) => canMoney || BUDGET_WINDOW_LIST_ROLE[String(windowType)] === roleKey;

      const items = slots.map((slot) => {
        const w = slot.window; // 未创建 → null（exists:false，前端显示「未开始」）
        const status = w ? String(w.status || 'DRAFT') : 'DRAFT';
        const seats = BudgetWindow.seatsOfWindow(view, slot.groupCode, slot.windowType);
        const tierKey = w && w.tierKey != null ? String(w.tierKey) : null;

        // 重议裁决 §3.7：屏 34/37 需要「材料预算总额」当分母算占比，故窗口列表要给钱。
        // 只在「窗口已创建且已定档」时给数值；否则一律 null —— 给 0 会让屏 28/34 显示「¥0」，
        // 比空白更具误导性（用户会以为预算真是 0 元）。
        // 面积口径：优先窗口实测值；未测量时退回该档 baseArea（128㎡，与屏 29 的「参考面积」同源），
        // 两者都拿不到才给 null。用的是 unitPriceTarget（目标价），与预算书一致。
        // 金额口径必须显式标注，不能靠前端「看到 area 为 null 再自己推」。
        // 本项目在金额口径上已错过一次（文档写初估价 980、实现用目标价 920，被用户抓出），
        // 而「实测 128㎡ 的 117760」与「没量过、按该档参考面积估的 117760」金额完全相同、
        // 含义完全不同 —— 前者可直接作为合同依据，后者只是参考。前端要能区分才敢显示。
        //
        // 实现统一收在 BudgetWindow.windowAmountOf（engine 与 scripts/repair_budget_currentbook_*.mjs
        // 的复核断言共用同一个函数），避免「同一口径两处算法」再次漂移。
        //
        // 拆分后 mat/labor 要显示各自清单的钱（屏 34 matTotal = 材料+辅材、屏 37 只显示劳务），
        // 故把「该组已确认预算书的 split」传进去。「已拆」的判据是 book.split 存在
        // （unsplit 会删掉它，自然回退整档口径），不按窗口 status 判 —— status 是投影，split 才是事实。
        // 选哪一本（多本带 split 时取生效态且版本最新者）见上方 pickSplitBook。
        // 【M2 口径】未拆分时 mat/labor 窗口的金额是「待拆分待定」（null + amountSource='pending_split'），
        // 不再是整屋总额 —— 端点原样透传，**绝不在端点里拿 amountOfTier 兜底补数**
        // （补出来的就是业主的合同总价，正是 M2 要挡的东西）。
        const splitBook = pickSplitBook(slot.groupCode);
        const money = BudgetWindow.windowAmountOf(w, tierKey, splitBook ? splitBook.split : null);
        // 【M3】金额字段的裁剪判据（三条，缺一不可）：
        //   ① pending_split：这笔钱**本来就不存在**（还没拆分），不是「不给你看」。
        //      故不设 masked，amountTotal=null 与 amountSource='pending_split' 原样透传
        //      —— A1/A2 要求材料商/施工方在拆前看到「待拆分」，而不是空白或 masked。
        //      此时 money 里三个金额字段已是 null，放行与否都不泄露任何数字。
        //   ② 该角色在该窗口有权看金额（moneyAllowedIn：白名单角色，或该窗口就是他那张清单）。
        //   ③ 否则 → amountTotal / segments / amountBasis 全部置 null + masked:true。
        //      amountBasis 必须一起挡：它配合 area 与公开的档位单价（GET /budget/tiers 是公共
        //      元数据，920×128 谁都能算）足以倒推出金额，留着等于没挡。
        // amountSource 是**口径枚举**（'tier_total' / 'pending_split' / 'split_material' / …），
        // 本身不含数额，故始终保留：前端口径标题与「这是谁的清单」全靠它。
        const isPendingSplit = money.amountSource === 'pending_split';
        const showMoney = isPendingSplit || moneyAllowedIn(slot.windowType);
        const amountTotal = showMoney ? money.amountTotal : null;
        const segments = showMoney ? money.segments : null;
        const amountBasis = showMoney ? money.amountBasis : null;
        const amountSource = money.amountSource;

        return {
          id: slot.id,
          groupCode: slot.groupCode,
          windowType: slot.windowType,
          windowLabel: BudgetWindow.WINDOW_LABELS[slot.windowType] || slot.windowType,
          status,
          statusLabel: BudgetWindow.WINDOW_STATUS_LABELS[status] || status,
          tierKey,
          currentBookId: w ? w.currentBookId : null,
          area: w ? w.area : null,
          exists: !!w,
          // 金额与四段：tierKey 为空或窗口不存在时为 null（不是 0）
          amountTotal,
          segments,
          // 金额依据：'measured' 按实测面积 | 'tier_default' 按该档参考面积（估算，不可当合同依据）| null
          amountBasis,
          // 金额来源：'tier_total' 整档总额 | 'split_material' 材料+辅材 | 'split_labor' 劳务
          //          | 'pending_split' 已定档但未拆分（mat/labor 此时没有金额，M2）
          // 让前端能把「整屋 117760」与「材料清单 67123」在标题上区分开，不至于并排显示两个总额
          amountSource,
          // 两个席位口径都给：seatRoleCount=模板(5/4/4) 供屏 28 显示构成，seatCount=实际人数 供成员列表
          seatRoleCount: seats.seatRoleCount,
          seatCount: seats.seatCount,
          seatRoles: seats.seatRoles,
          // 【M3】只有被真正裁掉金额的窗口才带 masked（pending_split 不算裁剪，见上）。
          // 未裁剪时键集合不变（白名单角色 / 本窗口他有份的角色都不会多出这个键）。
          // 字段名沿用 auth.js shapeRecord 的 masked。
          ...(showMoney ? {} : { masked: true }),
        };
      });
      const hiddenCount = totalAll == null ? null : totalAll - items.length;
      return ctx.ok({ items, total: items.length, totalAll, hiddenCount, groupCode });
    }

    // POST /api/v2/budget/window/{code}/tier —— 定档（预算窗口第一个写端点）
    //
    // 【权限：只有该组业主能定档】屏 29「三档预算方案与定档」的角色标注就是业主：
    // 业主选档 → 自动写入预算书版本；设计/项管/AI 只参与商议。
    // 因此**不能**用 canWindow(role,'eng_budget','w') 判 —— 那会放行 5 个角色
    // （OWNER/DESIGN/PROJECT_ADMIN/AI_BUDGET/AI_DOC）。判据是席位归属：dm.ownerId === 本人。
    // ADMIN 豁免（平台管理员可代操作），审计里记 byAdmin 以便事后区分「业主定档」与「代操作」。
    let bwTier = m(/^\/api\/v2\/budget\/window\/([A-Za-z0-9_-]+)\/tier$/);
    if (method === 'POST' && bwTier) {
      // 写端点：就地补键是正确的（本请求必然写 budgetWindows）。读端点里绝不能这么做。
      if (!Array.isArray(this.d.budgetWindows)) this.d.budgetWindows = [];

      const groupCode = this.resolveProjectId(bwTier[1]);
      if (!groupCode) return ctx.fail(404, 'GROUP_NOT_FOUND', '项目组不存在');

      // 停组（SUSPENDED）拦截必须放在权限校验之前：停组是更底层的前置条件 ——
      // 组都冻结了，业主身份也换不来操作权。这也是 M4 的必然后果：
      // 停组禁登只拦「全部所属组都停」的账号，而设计/监理/材料是 10 账号轮转服务 30 组，
      // 所以一个账号完全可能「登录着（服务其他正常组）→ 回头操作已停组的预算窗口」。
      // 登录处拦不住这种情形，必须在业务写端点上再拦一次。
      if (SuspendGuard.isGroupSuspended(this.d, groupCode)) {
        return ctx.fail(403, 'GROUP_SUSPENDED', '项目组已停组，暂不能操作预算窗口');
      }

      const dm = (Array.isArray(this.d.designatedMembers) ? this.d.designatedMembers : [])
        .find((x) => x && String(x.groupCode) === groupCode);
      const isOwner = !!dm && String(dm.ownerId) === String(ctx.p.userId);
      const isAdmin = ctx.p.role === 'ADMIN';
      if (!isOwner && !isAdmin) return ctx.fail(403, 'TIER_DECIDE_FORBIDDEN', '仅业主可确定预算档位');

      const tierKey = body && body.tierKey != null ? String(body.tierKey).trim() : null;
      if (!BudgetTiers.TIER_KEYS.includes(tierKey)) {
        return ctx.fail(400, 'INVALID_TIER', `档位非法，可选值：${BudgetTiers.TIER_KEYS.join(' / ')}`);
      }

      // 重议裁决 §3.7：三档是「整屋档次」这一单一事实，**三个窗口必须同档**。
      // 若允许材料窗口单定豪装、工程窗口标装，四段占比的 basic 盘就自相矛盾，
      // 屏 29 的单选交互也无法表达。故同一事务写三个窗口。
      // 先「只查不建」判锁定态，避免被拒的请求顺手建出两个空窗口。
      const existingWins = BudgetWindow.WINDOW_TYPES
        .map((wt) => BudgetWindow.findWindow(this.d, groupCode, wt))
        .filter(Boolean);
      const blockedWin = existingWins.find((x) => x.status === 'CONFIRMED' || x.status === 'SPLIT');
      if (blockedWin) {
        return ctx.fail(409, 'WINDOW_LOCKED', '预算书已确认或已拆分，不能再改档；请先由业主发起重议，再调整档位');
      }

      const at = this.now();
      const wins = BudgetWindow.WINDOW_TYPES
        .map((wt) => BudgetWindow.ensureWindow(this.d, groupCode, wt, { now: () => at }));
      const w = wins.find((x) => x.windowType === 'eng_budget') || wins[0];

      // 面积：整屋事实，三窗口共用（窗口 area 是「最近一次测量值」，book.area 才是该版采用值）。
      // 入参优先；否则沿用工程窗口已有测量值；都没有就留 null（GET /windows 会退回 baseArea 展示）
      // 【M1】入参带 area 时必须合法（严格 number + 区间 + 小数位），非法直接 400，不再静默回落旧值；
      // 不带 area 保持原语义：沿用窗口已有测量值，都没有就留 null。
      // 显式传 null 视为「不填面积」（沿用旧值/留空），与缺省同义；真正非法的类型/越界/小数位才 400。
      const hasAreaIn = body != null && Object.prototype.hasOwnProperty.call(body, 'area') && body.area != null;
      let areaToSet;
      if (hasAreaIn) {
        const areaBad = BudgetTiers.invalidAreaReason(body.area);
        if (areaBad) return ctx.fail(400, 'INVALID_AREA', areaBad);
        areaToSet = body.area;
      } else {
        const oldArea = Number(w.area);
        areaToSet = Number.isFinite(oldArea) && oldArea > 0 ? oldArea : null;
      }

      const previousTierKey = w.tierKey == null ? null : w.tierKey;
      const tier = BudgetTiers.tierOf(tierKey);
      const changed = previousTierKey !== tierKey || wins.some((x) => x.status !== 'NEGOTIATING');

      if (!changed) {
        // 幂等：重复定同一档 → 200 changed:false，不写审计、不刷 updatedAt、不动 flowStates
        return ctx.ok({
          window: { ...w }, tierKey, tierLabel: tier.label,
          amountAtBase: BudgetTiers.amountOfTier(tierKey, tier.baseArea), changed: false,
        });
      }

      for (const win of wins) {
        win.tierKey = tierKey;
        win.status = 'NEGOTIATING';   // DRAFT ──定档──→ NEGOTIATING（§2.3）
        if (areaToSet != null) win.area = areaToSet;
        win.updatedAt = at;
      }

      // §2.5 单向回写：改 percent 与 updatedAt 两个字段。
      // 绝不碰 currentStage / nextStage / currentOrder（那是 flow.js 状态机的地盘）。
      //
      // 【为什么 updatedAt 必须一起刷】updatedAt 的语义是「这条记录最后一次修改时间」。
      // percent 改了就是记录被改过，只写 percent 会让这个字段撒谎；更要命的是
      // 将来若有「按 updatedAt 拉增量」的同步/报表，这次变更会被直接漏掉。
      // 这属于字段自洽性，不算越界改流程字段。
      const flowRow = (Array.isArray(this.d.flowStates) ? this.d.flowStates : [])
        .find((x) => x && String(x.projectId) === groupCode);
      if (flowRow) {
        flowRow.percent = 40;          // NEGOTIATING → 40
        flowRow.updatedAt = at;
      }

      this.audit('BUDGET_TIER_DECIDED', ctx.p, w.id, JSON.stringify({
        groupCode, windowType: w.windowType, windowTypes: BudgetWindow.WINDOW_TYPES.slice(),
        tierKey, previousTierKey, byAdmin: isAdmin,
      }));
      this.flush();

      return ctx.ok({
        window: { ...w }, tierKey, tierLabel: tier.label,
        amountAtBase: BudgetTiers.amountOfTier(tierKey, tier.baseArea), changed: true,
      });
    }

    // POST /api/v2/budget/window/{code}/renegotiate —— 重议（唯一回退边 CONFIRMED → NEGOTIATING）
    //
    // 重议裁决 §3.2：定档权在业主手里，**撤回定档同意必须与同意权同主体**。
    // 若放开给设计/项管，他们可以单方面把一份已确认的合同拉回谈判，而金额损失由业主承担。
    // 不给 AI_BUDGET：AI 是出稿人，让它能重开窗口等于自己审自己。
    // ADMIN 代操作留 byAdmin，否则事后分不清「业主反悔」和「平台运维介入」。
    //
    // 窗口状态枚举一个都没加 —— NEGOTIATING 本来就在 budget_window.js 的 WINDOW_STATUSES 里，
    // 这里只是补一条「往回走」的边及其守卫。定档端点的 CONFIRMED/SPLIT 拦截不用改：
    // 状态被拉回 NEGOTIATING 后自然放行改档。
    let bwReneg = m(/^\/api\/v2\/budget\/window\/([A-Za-z0-9_-]+)\/renegotiate$/);
    if (method === 'POST' && bwReneg) {
      if (!Array.isArray(this.d.budgetWindows)) this.d.budgetWindows = [];

      const groupCode = this.resolveProjectId(bwReneg[1]);
      if (!groupCode) return ctx.fail(404, 'GROUP_NOT_FOUND', '项目组不存在');

      // 停组前置：与定档/出稿/签署/lock 同口径，先于身份判定，ADMIN 同样拦
      if (SuspendGuard.isGroupSuspended(this.d, groupCode)) {
        return ctx.fail(403, 'GROUP_SUSPENDED', '项目组已停组，暂不能操作预算窗口');
      }

      // 窗口类型：入参可选，默认工程预算（屏 29/32 的主体是它）
      const windowType = body && body.windowType != null ? String(body.windowType).trim() : 'eng_budget';
      if (!BudgetWindow.WINDOW_TYPES.includes(windowType)) {
        return ctx.fail(400, 'INVALID_PARAM', `windowType 非法，可选值：${BudgetWindow.WINDOW_TYPES.join(' / ')}`);
      }

      const dm = (Array.isArray(this.d.designatedMembers) ? this.d.designatedMembers : [])
        .find((x) => x && String(x.groupCode) === groupCode);
      const isAdmin = ctx.p.role === 'ADMIN';
      const isSeatedOwner = ctx.p.role === 'OWNER' && !!dm && String(dm.ownerId) === String(ctx.p.userId);
      if (!isAdmin && !isSeatedOwner) {
        return ctx.fail(403, 'RENEGOTIATE_FORBIDDEN', '仅本组业主可发起重议');
      }

      const w = BudgetWindow.findWindow(this.d, groupCode, windowType);
      if (!w) return ctx.fail(404, 'WINDOW_NOT_FOUND', '该窗口尚未创建，无可重议内容');
      if (w.status === 'SPLIT') {
        return ctx.fail(409, 'WINDOW_SPLIT', '窗口已拆分为材料/劳务清单，重议需先撤销清单');
      }
      if (w.status !== 'CONFIRMED') {
        // DRAFT（未定档）/ NEGOTIATING（已在此状态）都没有可重议的东西 → 409，不做 changed:false
        return ctx.fail(409, 'WINDOW_NOT_CONFIRMED', `窗口当前为 ${w.status}，没有可重议的已确认合同`);
      }

      // 理由是这条审计的唯一说明，不能空、不能一两个字
      const reason = body && body.reason != null ? String(body.reason).trim() : '';
      if (reason.length < 2) return ctx.fail(400, 'REASON_REQUIRED', '请填写重议理由（至少 2 个字）');

      const at = this.now();
      w.status = 'NEGOTIATING';
      w.renegotiatedAt = at;
      w.renegotiatedBy = ctx.p.userId;
      w.renegotiatedReason = reason;
      w.updatedAt = at;
      // 不动 currentBookId：旧 LOCKED/CONFIRMED 版仍是合同依据（§2.5 组合二：
      // 「NEGOTIATING + 存在 LOCKED 书」= 重议进行中，不能解读为合同失效）

      // percent 是窗口状态的投影，状态回退它必须跟着回退（80 → 40），否则三色灯显示
      // 「已确认 80%」而事实在重议——投影片和事实打架比不写更糟。
      // 仍只碰 percent + updatedAt，不碰 currentStage/nextStage/currentOrder。
      const flowRow = (Array.isArray(this.d.flowStates) ? this.d.flowStates : [])
        .find((x) => x && String(x.projectId) === groupCode);
      if (flowRow) {
        flowRow.percent = 40;
        flowRow.updatedAt = at;
      }

      this.audit('BUDGET_WINDOW_REOPENED', ctx.p, w.id, JSON.stringify({
        groupCode, windowType, reason, previousStatus: 'CONFIRMED', byAdmin: isAdmin,
      }));
      this.flush();

      return ctx.ok({ window: { ...w }, changed: true });
    }

    // ---------- 屏 30 · 设计提资与 AI 初估（过程留痕，不推进状态） ----------
    //
    // POST /api/v2/budget/window/{code}/estimate
    //
    // 【与「定档」的区别（本域最容易混淆的一处口径）】
    //   定档（/tier）改 `tierKey` 并 DRAFT → NEGOTIATING，是**状态推进**，决定「这份预算按哪档单价算」；
    //   初估（本端点）只回答「按当前档位算一遍初估价是多少」，**不改 status、不改 tierKey**。
    //   业务顺序是：屏 30 设计提资 → AI 先给初估 → 屏 29 业主定档 → 屏 32 AI 出稿。
    //   所以初估值是「提资阶段的参考数」，不是合同金额：本端点写的是 `w.estimate`（派生快照），
    //   生效金额仍由 `windowAmountOf`（档位 × 面积，用目标单价）唯一决定，两者不可互相顶替。
    //
    // 【单价取哪一档】初估一律用 `unitPriceInitial`（980 / 1800 / 2450），
    //   与预算书/GET windows 的 `unitPriceTarget`（920 / 1720 / 2300）**不同但都对**：
    //   初估是「还没谈过，先给业主一个上限感受」，定档与出稿才是目标价。
    //   本项目曾把这两处写混（文档写 980、实现用 920），故此处显式传 `{ initial: true }`。
    //
    // 【为什么 windowType 不开放】屏 30/31 的主体是工程预算窗口（整屋档次在这里谈），
    //   材料/劳务窗口的金额是拆分产物（见 windowAmountOf 的 amountSource），
    //   在拆分前给它们做「初估」等于把整屋初估价贴到材料窗口上，口径错。故固定 eng_budget。
    let bwEstimate = m(/^\/api\/v2\/budget\/window\/([A-Za-z0-9_-]+)\/estimate$/);
    if (method === 'POST' && bwEstimate) {
      // 写端点：就地补键正确（本请求可能写 budgetWindows）
      if (!Array.isArray(this.d.budgetWindows)) this.d.budgetWindows = [];
      const WINDOW_TYPE = 'eng_budget';

      const groupCode = this.resolveProjectId(bwEstimate[1]);
      if (!groupCode) return ctx.fail(404, 'GROUP_NOT_FOUND', '项目组不存在');

      // 停组前置：与定档/重议/出稿/签署/lock 同口径，先于身份判定，ADMIN 同样拦
      if (SuspendGuard.isGroupSuspended(this.d, groupCode)) {
        return ctx.fail(403, 'GROUP_SUSPENDED', '项目组已停组，暂不能操作预算窗口');
      }

      // 权限：本组 AI 预算员（算的人）+ 本组设计（提资的人）+ ADMIN。
      // 【不能复用 canWindow(role,'eng_budget','w')】—— 它放行 OWNER / PROJECT_ADMIN / AI_DOC 共 5 个角色，
      // 而业主在这里只是「等着看初估」，项管管流程不管算价。判据落到席位归属（dm 上的具体人），
      // 这样「他组的 AI/设计」也能被挡住（角色对但席位不在本组）。
      const dm = (Array.isArray(this.d.designatedMembers) ? this.d.designatedMembers : [])
        .find((x) => x && String(x.groupCode) === groupCode);
      const isAdmin = ctx.p.role === 'ADMIN';
      const isSeatedAi = ctx.p.role === 'AI_BUDGET' && !!dm
        && (Array.isArray(dm.aiBudgetIds) ? dm.aiBudgetIds : []).map(String).includes(String(ctx.p.userId));
      const isSeatedDesign = ctx.p.role === 'DESIGN' && !!dm
        && String(dm.designId) === String(ctx.p.userId);
      if (!isAdmin && !isSeatedAi && !isSeatedDesign) {
        return ctx.fail(403, 'ESTIMATE_FORBIDDEN', '仅本组 AI 预算员或设计可发起初估（AI 算价 / 设计提资）');
      }

      // 【AI 调用记录 · 执行者口径】真正算价的是本组 aiBudgetIds 席位上的 AI 预算员，
      // 不是 ctx.p.userId —— 设计提资、管理员代触发时，触发者是「谁点的按钮」。
      // 两者混了就会得出「DESIGN 调用了 N 次」这种错误结论。
      // 席位空缺时记 null（无主调用），绝不拿触发者顶替；见 recordAgentCall 注释。
      const seatIds = (dm && Array.isArray(dm.aiBudgetIds) ? dm.aiBudgetIds : []).map(String);
      const executingAgentId = seatIds.includes(String(ctx.p.userId))
        ? String(ctx.p.userId)      // AI 预算员自己发起：执行者就是本人（已在席位里）
        : (seatIds[0] || null);     // 其他人发起：记本组在任 AI；席位空缺 → null

      const w = BudgetWindow.findWindow(this.d, groupCode, WINDOW_TYPE);
      if (!w) return ctx.fail(404, 'WINDOW_NOT_FOUND', '该窗口尚未创建，无可初估内容');

      // 【已确认/拆分/锁定的窗口不能再重算初估】
      // 初估是「定档前给业主一个参考价」，CONFIRMED 意味着业主已经认了这个数并出了预算书。
      // 此时再算一遍初估，屏 30 会显示一个与屏 32 生效金额不同的数字，用户无从判断哪个作数。
      // 要改只能由业主发起重议（renegotiate）回到 NEGOTIATING 再谈 —— 与定档端点的守卫同口径。
      // 【LOCKED 不属窗口态，此处为防御手改数据】
      // 窗口只有 4 态：DRAFT / NEGOTIATING / CONFIRMED / SPLIT（见 budget_window.js:41 WINDOW_STATUSES）。
      // LOCKED 是**预算书**的状态。全文件 w.status= 只有 NEGOTIATING / CONFIRMED / SPLIT 三个赋值，
      // 所以正常情况下这个分支对 LOCKED 永不命中；保留它是为了挡住手工改数据造出的非法值。
      // 不要因为"看起来多余"就删掉这个判断。
      if (['CONFIRMED', 'SPLIT', 'LOCKED'].includes(String(w.status || ''))) {
        return ctx.fail(409, 'WINDOW_LOCKED',
          '窗口已确认/拆分/锁定，不能重算初估；如需调整请由业主发起重议');
      }

      // 未定档就没有单价，算不出初估。非法 tierKey 同口径拦（防御手改数据），不让它走到 splitTier 抛 500。
      const tierKey = w.tierKey == null ? null : String(w.tierKey);
      if (tierKey == null || !BudgetTiers.TIER_KEYS.includes(tierKey)) {
        return ctx.fail(409, 'TIER_NOT_SET', '该窗口尚未定档，缺少档位单价，无法计算初估；请先由业主定档');
      }

      // 面积：入参优先，否则用窗口既有面积。两者都拿不到才算非法 ——
      // 【语义】这里的 area 是「本次初估采用的面积」，会连同金额一起存进 w.estimate，
      // 前端并排显示「按 100㎡ 初估」与「按 128㎡ 定档」时才分得清。
      // 【M1】入参校验与 /books 同口径（invalidAreaReason）；不传时取窗口既有面积，保持原语义。
      // 注意：body.area != null 才视为「传了」；undefined 与 null 同义（缺省 → 取窗口既有面积）。
      // 与 /tier 保持一致 —— 若想让 null 单独报 400，需两处同时收紧并补用例（当前裁决：不区分）。
      const areaGiven = body != null && body.area != null;
      const winArea = Number(w.area);
      let area;
      if (areaGiven) {
        const areaBad = BudgetTiers.invalidAreaReason(body.area);
        if (areaBad) return ctx.fail(400, 'INVALID_AREA', areaBad);
        area = body.area;
      } else {
        area = winArea;
        if (!Number.isFinite(area) || area <= 0) {
          return ctx.fail(400, 'INVALID_AREA', 'area 必须为正数（单位 ㎡）；未传时取窗口既有面积，当前窗口面积为空');
        }
        // 窗口既有面积若为存量脏数据（超区间/小数位），同样按 INVALID_AREA 拦下
        const winBad = BudgetTiers.invalidAreaReason(area);
        if (winBad) return ctx.fail(400, 'INVALID_AREA', winBad);
      }

      const r = BudgetTiers.splitTier(tierKey, area, { initial: true });

      // 幂等：设计改了图纸就要重算，所以**允许反复算并覆盖** w.estimate；
      // 但审计不能跟着刷 —— 同一个 tierKey + area 重复算，结果必然一模一样，
      // 每次都写一条 BUDGET_ESTIMATE 只会把审计记录变成点击日志。
      // 比对口径用 w.estimate 里已落的值（金额也算进去：将来若调了常量单价，金额变了就该算一次变更）。
      const prev = w.estimate && typeof w.estimate === 'object' ? w.estimate : null;
      // 【注意 NaN 语义】prev.area 若是 undefined/非数字，Number(prev.area) 得 NaN，
      // 而 NaN === area 恒为 false → 判为「基准不同」→ 走重算分支。
      // 行为是正确的（宁可多算一次也不误判为已算过），但正确性依赖 NaN !== NaN。
      // 请勿改成 Object.is 或加 `?? 0` 兜底 —— 那会让「面积未知」被当成「面积 0」，
      // 反而可能命中幂等、跳过本该执行的计算。
      const sameBasis = !!prev
        && String(prev.tierKey) === tierKey
        && Number(prev.area) === area;
      const sameAmount = !!prev
        && Number(prev.unitPrice) === r.unitPrice
        && Number(prev.amountTotal) === r.amountTotal;
      // 面积是窗口既有字段：入参带面积而窗口还是空的时候顺带落库，
      // 否则后续所有金额口径（GET windows / 预算书 / 迭代）都缺「依据的面积」。
      const areaToPersist = areaGiven && !(winArea > 0) ? area : null;

      if (sameBasis && sameAmount && areaToPersist == null) {
        // 【调用口径】结果没变也算一次真实调用 —— AI 确实又执行了一遍，
        // 不因为「值一样」就把这次调用抹掉。审计 BUDGET_ESTIMATE 在此**故意不写**
        // （审计按内容去重，防刷屏），但 agentCalls 必须写：两者按各自用途计数。
        this.recordAgentCall(ctx, {
          groupCode, agentId: executingAgentId, changed: false,
          amountTotal: prev.amountTotal, tierKey, area, at: this.now(),
        });
        // 本分支原本是「纯读早返回」，现在有写入就必须落盘，否则重启后这条调用凭空消失。
        this.flush();
        return ctx.ok({
          window: { ...w },
          estimate: { ...prev, segments: { ...prev.segments } },
          changed: false,
        });
      }

      const at = this.now();
      if (areaToPersist != null) w.area = areaToPersist; // 只补空值，绝不覆盖已测量面积
      const est = {
        unitPrice: r.unitPrice,                 // 初估单价（980 / 1800 / 2450）
        amountTotal: r.amountTotal,             // 初估总额 = round(初估单价 × area)
        segments: { ...r.segments },            // 初估四段（差额补齐，和恒等于 amountTotal）
        area,
        tierKey,
        at,
        by: ctx.p.userId,
      };
      w.estimate = est;
      w.updatedAt = at; // estimate 变了就是记录变了，updatedAt 必须跟着说真话

      this.audit('BUDGET_ESTIMATE', ctx.p, w.id, JSON.stringify({
        windowId: w.id, groupCode, windowType: WINDOW_TYPE,
        tierKey, area, amountTotal: est.amountTotal, changed: true,
        byRole: ctx.p.role, byAdmin: isAdmin,
      }));
      // 一次成功的初估 = 一次 AI 调用。和上面 changed:false 分支共用同一个写口，
      // 时间用 est.at（初估快照落库时刻），保证记录与快照说的是同一件事。
      this.recordAgentCall(ctx, {
        groupCode, agentId: executingAgentId, changed: true,
        amountTotal: est.amountTotal, tierKey, area, at,
      });
      this.flush();

      return ctx.ok({ window: { ...w }, estimate: { ...est, segments: { ...est.segments } }, changed: true });
    }

    // ---------- 屏 31 · 四方商议（方案迭代留痕，不改生效金额） ----------
    //
    // POST /api/v2/budget/window/{code}/iterations
    //
    // 【两个必须说清的口径】
    //  ① 迭代**不改窗口金额**。GET /budget/windows 的 amountTotal 永远来自 `windowAmountOf`
    //     （档位目标单价 × 面积）；本端点只往 `w.iterations` 追加「谁在第几轮提了多少钱」，
    //     前端拿它和档位目标价对比算超支额。若在这里写 `w.estimate.amountTarget`，
    //     就会造出「第二个金额真源」，同一份窗口出现两个总额，必然对不齐。
    //  ② 每轮新增、**不去重**：同一人连提两次就是两轮真实商议过程，不合并、不改历史轮次。
    //     重放保护交给 Idempotency-Key（引擎层 request() 已统一处理），不靠内容比对。
    //
    // 权限＝四方：本组业主 / 设计 / 项管(PROJECT_ADMIN) / AI 预算员 + ADMIN。
    //   不含 SUPPLIER / CONTRACTOR —— 这两方谈的是拆分后的材料/劳务清单（屏 34/37），
    //   不是整屋档次；在整档商议里给他们席位会让「材料商对整屋总价投票」，越界。
    let bwIterations = m(/^\/api\/v2\/budget\/window\/([A-Za-z0-9_-]+)\/iterations$/);
    if (method === 'POST' && bwIterations) {
      if (!Array.isArray(this.d.budgetWindows)) this.d.budgetWindows = [];
      const WINDOW_TYPE = 'eng_budget';

      const groupCode = this.resolveProjectId(bwIterations[1]);
      if (!groupCode) return ctx.fail(404, 'GROUP_NOT_FOUND', '项目组不存在');

      if (SuspendGuard.isGroupSuspended(this.d, groupCode)) {
        return ctx.fail(403, 'GROUP_SUSPENDED', '项目组已停组，暂不能操作预算窗口');
      }

      const dm = (Array.isArray(this.d.designatedMembers) ? this.d.designatedMembers : [])
        .find((x) => x && String(x.groupCode) === groupCode);
      const me = String(ctx.p.userId);
      const isAdmin = ctx.p.role === 'ADMIN';
      const seatRole = (() => {
        if (!dm) return null;
        if (ctx.p.role === 'OWNER' && String(dm.ownerId) === me) return 'OWNER';
        if (ctx.p.role === 'DESIGN' && String(dm.designId) === me) return 'DESIGN';
        if (ctx.p.role === 'PROJECT_ADMIN' && String(dm.projectAdminId) === me) return 'PROJECT_ADMIN';
        if (ctx.p.role === 'AI_BUDGET'
          && (Array.isArray(dm.aiBudgetIds) ? dm.aiBudgetIds : []).map(String).includes(me)) return 'AI_BUDGET';
        return null;
      })();
      if (!isAdmin && !seatRole) {
        return ctx.fail(403, 'ITERATION_FORBIDDEN', '仅本组业主 / 设计 / 项管 / AI 预算员可提交方案迭代');
      }
      // 审计里的 byRole 一律记**实际身份**：ADMIN 代提也记 ADMIN（区别「业主自己改口」与「运维代改」）
      const byRole = ctx.p.role;

      // 【AI 调用记录 · 执行者口径】与 estimate 端点逐字同口径，见 engine.js:5912 的注释：
      // 真正做方案的是本组 aiBudgetIds 席位上的 AI 预算员，不是 ctx.p.userId。
      // 业主改口 / 设计提资 / 项管代提时，触发者另存 triggeredBy；席位空缺记 null（无主调用）。
      const seatIds = (dm && Array.isArray(dm.aiBudgetIds) ? dm.aiBudgetIds : []).map(String);
      const executingAgentId = seatIds.includes(String(ctx.p.userId))
        ? String(ctx.p.userId)      // AI 预算员自己发起：执行者就是本人（已在席位里）
        : (seatIds[0] || null);     // 其他人发起：记本组在任 AI；席位空缺 → null

      const w = BudgetWindow.findWindow(this.d, groupCode, WINDOW_TYPE);
      if (!w) return ctx.fail(404, 'WINDOW_NOT_FOUND', '该窗口尚未创建，无可商议内容');

      // 【已生效的窗口不能再提方案】与 estimate 同口径。
      // CONFIRMED 之后业主已经认了金额并出了预算书，此时再录一轮「我提议改成 X 万」，
      // 会变成一条永远无法落地、却看起来像待办的历史记录。要改走重议。
      // LOCKED 不属窗口态，此分支同样只是防御手改数据 —— 理由见上面 estimate 端点的长注释。
      if (['CONFIRMED', 'SPLIT', 'LOCKED'].includes(String(w.status || ''))) {
        return ctx.fail(409, 'WINDOW_LOCKED',
          '窗口已确认/拆分/锁定，不能提交新方案；如需调整请由业主发起重议');
      }

      const tierKey = w.tierKey == null ? null : String(w.tierKey);
      if (tierKey == null || !BudgetTiers.TIER_KEYS.includes(tierKey)) {
        return ctx.fail(409, 'TIER_NOT_SET', '该窗口尚未定档，缺少档位目标价，无从比较迭代方案；请先定档');
      }

      const unitPrice = body != null && body.unitPrice != null ? Number(body.unitPrice) : NaN;
      if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
        return ctx.fail(400, 'INVALID_UNIT_PRICE', 'unitPrice 必须为正数（元/㎡）');
      }
      const note = body != null && body.note != null ? String(body.note).trim() : '';
      if (note.length < 2) {
        return ctx.fail(400, 'NOTE_REQUIRED', '请填写本轮改了什么（至少 2 个字）');
      }

      // 面积口径与 windowAmountOf 保持一致：优先窗口实测面积，未测量退回该档 baseArea。
      // 迭代金额只用于「和档位目标价对比」，若这里用 0 或 null 算，超支额就无从算起。
      const tier = BudgetTiers.tierOf(tierKey);
      const measured = Number(w.area);
      const area = Number.isFinite(measured) && measured > 0 ? measured : tier.baseArea;

      if (!Array.isArray(w.iterations)) w.iterations = [];
      const round = w.iterations.length + 1;
      const at = this.now();
      const entry = {
        round,
        unitPrice,
        amountTotal: Math.round(unitPrice * area),
        note,
        by: me,
        byRole,
        at,
      };
      w.iterations.push(entry); // 只追加，永不改写历史轮次
      w.updatedAt = at;

      this.audit('BUDGET_ITERATION', ctx.p, w.id, JSON.stringify({
        windowId: w.id, groupCode, windowType: WINDOW_TYPE,
        round, unitPrice, amountTotal: entry.amountTotal, byRole,
      }));
      // 一轮方案迭代 = 一次 AI 动作。金额记**本轮迭代金额**（unitPrice × area），
      // 不是窗口生效金额 —— 迭代本来就不改窗口生效金额，记生效金额等于什么都没记。
      this.recordAgentCall(ctx, {
        groupCode, agentId: executingAgentId, changed: true,
        amountTotal: entry.amountTotal, tierKey, area, at,
        action: 'BUDGET_ITERATION',
      });
      this.flush();

      return ctx.ok({
        window: { ...w },
        iterations: w.iterations.map((x) => ({ ...x })),
        round,
      });
    }

    // ---------- 预算书版本（屏 32）· 创建 + 列表 ----------
    // 本步只做「创建 + 列表」，审批流转（ai→design→manager→owner 四步）留给下一步。
    // 编号/字段严格按设计文档 §3.2/§3.3；金额取 unitPriceTarget（目标价），
    // 四段用 BudgetTiers.splitSegments（第四段差额补齐），保证 sum === amountTotal。

    // POST /api/v2/budget/books —— AI 出稿（生成一版预算书）
    if (method === 'POST' && p === '/api/v2/budget/books') {
      // 写端点：就地补键正确（本请求必然写这两个集合）
      if (!Array.isArray(this.d.budgetWindows)) this.d.budgetWindows = [];
      if (!Array.isArray(this.d.budgetBooks)) this.d.budgetBooks = [];

      const rawGroup = body && body.projectId != null ? String(body.projectId).trim() : '';
      if (!rawGroup) return ctx.fail(400, 'INVALID_PARAM', '缺少 projectId');
      const windowType = body && body.windowType != null ? String(body.windowType).trim() : '';
      if (!BudgetWindow.WINDOW_TYPES.includes(windowType)) {
        return ctx.fail(400, 'INVALID_WINDOW_TYPE', `窗口类型非法，可选值：${BudgetWindow.WINDOW_TYPES.join(' / ')}`);
      }
      // 【B-S1】只有工程预算窗口能出稿 —— 材料/劳务窗口的金额是「工程预算书 split」的派生产物
      // （见 budget_window.js 的 windowAmountOf：拆后 mat = 材料+辅材、labor = 劳务），
      // 而本端点下方的金额一律按**整屋口径**算（tier.unitPriceTarget × area）。
      // 不拦的后果（已实测）：三个窗口会各出一本金额完全相同的「整屋 117,760」预算书 ——
      //   ① 三本都能被业主签成 CONFIRMED，三份合同指着同一笔钱；
      //   ② 材料书再拆一次会拆出劳务 50,637 / 16 项，与劳务窗口的清单完全重叠 → 费用重复计列；
      //   ③ 查漏 splitChecks 只对账「本书 lists ↔ 本书 amountTotal」，七项全绿也查不出这种口径错。
      // 与 /estimate 端点的裁决同口径（「材料/劳务窗口的金额是拆分产物，拆分前给它们初估口径错」），
      // 只是出稿会把整屋价真正写进一份可签字的合同，后果更重，故必须在写库之前拦。
      // 定档（/tier）仍对三窗口开放 —— 三档是「整屋档次」这一单一事实，三个窗口必须同档；
      // 被限制的只是「把整屋金额出成材料/劳务的预算书」。
      if (windowType !== 'eng_budget') {
        return ctx.fail(400, 'NOT_ENG_BUDGET_WINDOW',
          '材料/劳务窗口的金额由工程预算书拆分派生，不能单独出稿；出稿请使用 eng_budget 窗口');
      }
      const groupCode = this.resolveProjectId(rawGroup);
      if (!groupCode) return ctx.fail(404, 'GROUP_NOT_FOUND', '项目组不存在');
      // 与定档端点同口径：停组是更底层的前置条件，先于身份判定
      if (SuspendGuard.isGroupSuspended(this.d, groupCode)) {
        return ctx.fail(403, 'GROUP_SUSPENDED', '项目组已停组，暂不能操作预算窗口');
      }

      // 权限：**AI 出稿**（设计文档 §3.5 —— 每步只能由对应角色操作，且必须是该组
      // designatedMembers 里的具体人）。软件流程是「AI 出稿 → 设计复核 → 项管审核 → 业主确认」，
      // 业主在最后确认，不出稿，所以这里不给 OWNER。ADMIN 豁免（代操作）。
      const dm = (Array.isArray(this.d.designatedMembers) ? this.d.designatedMembers : [])
        .find((x) => x && String(x.groupCode) === groupCode);
      const isAdmin = ctx.p.role === 'ADMIN';
      const isSeatedAi = ctx.p.role === 'AI_BUDGET'
        && !!dm && (Array.isArray(dm.aiBudgetIds) ? dm.aiBudgetIds : []).map(String).includes(String(ctx.p.userId));
      if (!isSeatedAi && !isAdmin) {
        return ctx.fail(403, 'BOOK_CREATE_FORBIDDEN', '仅本组 AI 预算员可出稿（生成预算书初版）');
      }

      // 未定档不能建预算书：档位是单价与占比的唯一来源
      const win = BudgetWindow.findWindow(this.d, groupCode, windowType);
      if (!win || win.tierKey == null) {
        return ctx.fail(409, 'TIER_NOT_DECIDED', '该窗口尚未定档，不能生成预算书');
      }

      // 【M1】面积入参边界：严格 number + 区间 [1, 5000] + 最多 2 位小数。
      // 只判 > 0 会让 area=0.0001 产出 0 元预算书、area=true 被当 1㎡、area=100000 产出 9,200 万合同。
      // 判据统一收在 BudgetTiers.invalidAreaReason（与纯函数层同一真源）。
      // 与 /tier 同口径：显式传 null 视为「不填面积」→ 回落到窗口既有面积；缺省/非法值才分别处理。
      let area;
      if (body.area === null) {
        const winArea = Number(win.area);
        area = Number.isFinite(winArea) && winArea > 0 ? winArea : null;
        if (area === null) return ctx.fail(400, 'INVALID_AREA', 'area 必须为正数（单位 ㎡）；未传时取窗口既有面积，当前窗口面积为空');
      } else {
        const areaBad = BudgetTiers.invalidAreaReason(body.area);
        if (areaBad) return ctx.fail(400, 'INVALID_AREA', areaBad);
        area = body.area;
      }
      // 窗口既有面积若越界（旧脏数据），同样拒绝写入预算书，避免把脏数据再乘一遍。
      {
        const areaBad = BudgetTiers.invalidAreaReason(area);
        if (areaBad) return ctx.fail(400, 'INVALID_AREA', areaBad);
      }

      // 重议裁决 §3.5：出稿前置从「无 LOCKED 版本」改为「窗口必须处于 NEGOTIATING」。
      // 旧拦截（窗口有 LOCKED 版 → 409）既与设计文档 §3.4 冲突，又会造出永远卡在 owner 步的
      // 僵尸版本；新口径：**重议必须先由业主 renegotiate 把窗口拉回 NEGOTIATING**，
      // AI 不能单方面在已确认窗口上造版本（否则屏 32 顶栏会被一本没签过字的草稿顶掉）。
      if (win.status !== 'NEGOTIATING') {
        return ctx.fail(409,
          win.status === 'SPLIT' ? 'WINDOW_SPLIT' : 'WINDOW_NOT_NEGOTIATING',
          win.status === 'SPLIT'
            ? '窗口已拆分为材料/劳务清单，重出预算书需先撤销清单'
            : '窗口当前不在预算中：首次出稿请先定档；重议请由业主发起重议后再出稿');
      }

      const tier = BudgetTiers.tierOf(win.tierKey);
      const unitPrice = tier.unitPriceTarget;                       // 目标价（§1.3）
      const amountTotal = BudgetTiers.amountOfTier(win.tierKey, area); // = round(unitPrice × area)
      const segments = BudgetTiers.splitSegments(amountTotal, tier.segments);

      /* 初估 vs 实稿偏差告警（阈值 8%，见 shared/estimate_deviation_warn.js）
       *
       * 【为什么放在这里】
       * 此刻 amountTotal 已算出、book 尚未入库 —— 是纯读判断的最佳位置：
       *   · 若放到 book 入库之后，告警就得跟着写库逻辑走，回滚时还要撤告警
       *   · 若放到权限判定之前，无权用户也能触发告警
       * 放在这里：只有真正走到出稿、且金额已确定时才判断。
       *
       * 【为什么不是拦截】
       * 告警只报告不阻断。初估与实稿本就不同口径（980/1800/2450 vs 920/1720/2300），
       * 差距是常态；8% 只是「明显偏离」的信号，不该阻止合法的出稿。
       *
       * 【为什么 w.estimate 可能为空】
       * 初估是可选的：设计提资后 AI 可能直接出稿而没跑过 /estimate。
       * 此时 estimateTotal 为 undefined，模块内部返回 null，静默跳过 —— 不报错。
       *
       * 【审计 principal 传 ctx.p】
       * 与 onMemberCountMissing 不同：那里的告警是「系统发现数据异常」，principal 传 null；
       * 这里的告警是「某人在某组出稿时金额偏离」，属于用户动作的伴生事件，
       * 记 ctx.p 才能回答「是出稿导致的偏离还是别人」。 */
      if (win.estimate && typeof win.estimate === 'object') {
        EstimateDeviation.warnIfDeviation({
          groupKey: groupCode,   // 本端点内变量名为 groupCode（非 groupKey）
          windowType,
          estimateTotal: win.estimate.amountTotal,
          bookTotal: amountTotal,
          /* bookNo 这里是「即将生成的版本号」，与下方真正的 bookNo 同一推算依据
             （existing.length + 1），但下方要用 version 变量，取值时机在此之后。
             为避免两处算法漂移，这里只传版本号，完整 bookNo 由下方审计记录承担。 */
          bookNo: `v${(this.d.budgetBooks || []).filter((b) => b && String(b.groupCode) === groupCode && String(b.windowType) === windowType).length + 1}`,
          onWarn: (w) => {
            this.audit(w.action, ctx.p, groupCode,
              `windowType=${windowType} estimate=${w.estimateTotal} book=${w.bookTotal} `
              + `dev=${w.deviationPercent}% threshold=${(w.threshold * 100).toFixed(0)}% area=${area}`);
          },
        });
      }

      // 版本号用 max(existing)+1，不存自增计数器（计数器在并发/多进程下会撞号）
      const existing = this.d.budgetBooks
        .filter((b) => b && String(b.groupCode) === groupCode && String(b.windowType) === windowType);
      const version = (existing.length ? Math.max(...existing.map((b) => Number(b.version) || 0)) : 0) + 1;

      const createdAt = this.now();
      const seq = (/^[A-Za-z]*[-_]?(\d+)$/.exec(groupCode) || [])[1] || '';
      const bookNo = `YS-${createdAt.slice(0, 4)}-${seq.padStart(3, '0')}-v${version}`; // §3.3
      const id = `bb-${groupCode}-${windowType}-${version}`;                            // §3.1

      const book = {
        id,
        groupId: win.groupId,
        groupCode,
        windowType,
        bookNo,
        version,
        status: 'DRAFT',
        area,
        tierKey: win.tierKey,
        unitPrice,
        amountTotal,
        segments,
        // 取费明细（派生快照，设计稿 DESIGN-BUDGET-FEE-20261220-01）：
        //   只加不改 —— amountTotal / segments / split 都不受影响；
        //   feeBreakdown.grandTotal = amountTotal + feeTotal（取费是「总额之外另加」）。
        //   纯函数派生、不落独立集合、不进 budgetItems（取费不是清单条目）。
        feeBreakdown: BudgetFee.computeFeeBreakdown(amountTotal, win.tierKey),
        approval: {
          ai: { by: ctx.p.userId, at: createdAt },   // 出稿人自动记为第 1 步
          design: { by: null, at: null },
          manager: { by: null, at: null },
          owner: { by: null, at: null },
        },
        createdAt,
        createdBy: ctx.p.userId,
        confirmedAt: null,
        lockedAt: null,
        lockedBy: null,
      };
      this.d.budgetBooks.push(book);

      // 只回填实测面积（整屋事实，窗口级「最近一次测量值」）。
      // **不改 currentBookId**（重议裁决 §3.3）：它是「缓存」而非真源，
      // 真源是「哪本书是 CONFIRMED/LOCKED」。出稿即改指针会让「已确认窗口」指向一本没签完的草稿，
      // 任何按指针回查金额的读路径都会拿到错的金额。指针只在 owner 签通过时切换。
      win.area = area;
      win.updatedAt = createdAt;

      this.audit('BUDGET_BOOK_CREATED', ctx.p, id, JSON.stringify({
        groupCode, windowType, version, bookNo, tierKey: win.tierKey, area, amountTotal, byAdmin: isAdmin,
      }));
      // 出一版预算书 = 一次 AI 动作。
      // 【执行者口径与 estimate / iterations 一致】
      // agentId 记的是「哪个席位上的 AI 执行了这次动作」，不是「谁点的按钮」——
      // 后者由 triggeredBy / triggeredByRole 承担（ADMIN 代操作时这里会是 ADMIN）。
      // 两者不可合并：合并后 agentId 会出现非 AI 账号（如 usr-admin），
      // agentRosterView 只遍历 role 匹配 /^AI_/ 的账号，名册里就查不到这一行，
      // 于是 weekCalls.byAgent 多出孤儿键、逐条之和与 total 对不上 —— R3 用例锁的就是这条契约。
      const seatIds = (dm && Array.isArray(dm.aiBudgetIds) ? dm.aiBudgetIds : []).map(String);
      const executingAgentId = seatIds.includes(String(ctx.p.userId))
        ? String(ctx.p.userId)      // 席位 AI 自己出稿：执行者即本人
        : (seatIds[0] || null);     // ADMIN 代操作：记本组在任 AI；席位空缺 → null（不拿 ADMIN 顶替）
      this.recordAgentCall(ctx, {
        groupCode, agentId: executingAgentId, changed: true,
        amountTotal, tierKey: win.tierKey, area, at: createdAt,
        action: 'BUDGET_BOOK_CREATE',
      });
      this.flush();

      return ctx.ok({ book, window: { ...win } });
    }

    // GET /api/v2/budget/books?projectId=&windowType= —— 版本列表（最新在前）
    if (method === 'GET' && p === '/api/v2/budget/books') {
      const rawGroup = query.projectId == null ? '' : String(query.projectId).trim();
      if (!rawGroup) return ctx.fail(400, 'INVALID_PARAM', '缺少 projectId');
      const windowType = query.windowType == null ? '' : String(query.windowType).trim();
      if (!BudgetWindow.WINDOW_TYPES.includes(windowType)) {
        return ctx.fail(400, 'INVALID_WINDOW_TYPE', `窗口类型非法，可选值：${BudgetWindow.WINDOW_TYPES.join(' / ')}`);
      }
      const groupCode = this.resolveProjectId(rawGroup);
      if (!groupCode) return ctx.fail(404, 'GROUP_NOT_FOUND', '项目组不存在');
      // 可见性复用 window_acl 的角色层判定，不在这里另写一套规则
      if (!WindowACL.canWindow(ctx.p.role, windowType, 'r')) {
        return ctx.fail(403, 'PERMISSION_DENIED', `角色 ${ROLE_LABELS[ctx.p.role] || ctx.p.role} 无权查看该预算窗口`);
      }

      // 【预算健康卡 · 初估快照】health 的偏差块要拿「窗口 estimate 的 amountTotal」当基线。
      // 从窗口现取（不同步落库）：窗口已不存在或未做过初估 → null → health 里 deviation.has=false。
      // 口径与 GET /windows 同源（BudgetWindow.findWindow）；estimate.amountTotal 是派生快照，
      // 读它不写它，见 /estimate 端点注释。
      const healthWin = BudgetWindow.findWindow(this.d, groupCode, windowType);
      const estimateTotal = healthWin && healthWin.estimate && typeof healthWin.estimate === 'object'
        ? Number(healthWin.estimate.amountTotal) : null;
      const estimateForHealth = Number.isFinite(estimateTotal) && estimateTotal > 0 ? estimateTotal : null;

      // 【M3】金额白名单（AI 预算员审查 2026-12-16 M3）：真源是 auth.js 的 canMoneyArchive，
      // 与 archives 的「钱类档案裁剪」（shapeRecord 里 r.amount=null）同一张名单，不另写一份。
      // AI_DOC 在白名单之外（AI 资料员不看钱），而 canWindow 给了它三个预算窗口的读权限 ——
      // 可见性判定（上面那处 403）不动，这里只裁金额字段。
      //
      // 【为什么本端点**不**套 GET /windows 的「窗口归属例外」（2026-12-16 裁决，team-lead 确认）】
      //   · 供应商/施工队要看的「自己那张清单的钱」走的是**报价清单 quotes**（定向流程单据，
      //     有指定的收发双方，Q-16 / N-01 与 A-11 / T-19 明写不受金额裁剪），不是这里。
      //     budgetBooks 是**业主侧的整屋预算书**（只有 eng_budget 能出稿；mat/labor 出稿已被
      //     400 挡掉）—— 它上面的 amountTotal 是整屋总价，正是 M2 不让材料商/施工队看到的数，
      //     所以本端点对非白名单角色继续一律裁剪（尤其是 SUPPLIER 有 mat_budget 的读权限，
      //     而库里可能还留着 B-S1 之前产出的、带整屋口径金额的 mat/labor 旧书）。
      //   · 换句话说：清单的钱 → /windows 的窗口归属例外 + quotes；预算书的钱 → 只给白名单。
      //
      // 【F1 · QA 复验打回后补齐（2026-12-16）】被裁的不只是 unitPrice/amountTotal/segments 三项：
      // 同一条 item 里的 `split`（三清单 amount）、`checks`（detail 里的数字）、
      // `health`（total.bookTotal / deviation.bookTotal）也都带钱，一并置 null（见下方各处注释）。
      // 判据仍是这一个 canMoney —— 不再新增第二个开关，避免两处口径分叉。
      const canMoney = AuthV2.canMoneyArchive(ctx.p.role);

      const items = (Array.isArray(this.d.budgetBooks) ? this.d.budgetBooks : [])
        .filter((b) => b && String(b.groupCode) === groupCode && String(b.windowType) === windowType)
        .sort((a, b) => (Number(b.version) || 0) - (Number(a.version) || 0))  // 最新在前
        .map((b) => ({
          id: b.id,
          bookNo: b.bookNo,
          version: b.version,
          status: b.status,
          statusLabel: BUDGET_BOOK_STATUS_LABELS[b.status] || b.status,
          area: b.area,
          tierKey: b.tierKey,
          // 【M3】三个金额字段按 canMoney 裁剪：非白名单角色一律 null（不是 0 —— 给 0 会被
          // 前端显示成「¥0」，比空白更具误导性）。tierKey / area / status 等流程字段照常给。
          unitPrice: canMoney ? b.unitPrice : null,
          amountTotal: canMoney ? b.amountTotal : null,
          segments: canMoney ? b.segments : null,
          // 取费明细（派生快照）：同样按 canMoney 裁剪（它是金额，含 grandTotal）。
          feeBreakdown: canMoney ? (b.feeBreakdown || null) : null,
          approval: b.approval,
          // 待签步骤与 POST /approve 的 nextStep 同源（budgetNextStepOf）：
          // 刷新页面后前端也要能画出签署按钮，不能只靠刚签完那一次的响应。
          // 四步齐 / CONFIRMED / LOCKED → null。前端不得再自行按顺序推导，避免两处规则漂移。
          nextStep: budgetNextStepOf(b),
          // 拆分产物必须随列表返回：屏 33/34/37 要读三张清单的金额、项数与 sentQuoteIds。
          // 只靠 POST /split 的响应是拿不全的——刷新页面后前端就不知道这本书拆过没有，
          // 会重新出现「拆分按钮」（而服务端幂等返回 changed:false，用户点了没反应，
          // 表现为「按钮坏了」）。未拆的书给 null，前端据此判断按钮状态。
          // 【F1 · 2026-12-16 QA 复验】split / checks / health 三处**都带金额**
          //（split.lists.*.amount、checks 的 detail 文本、health.total.bookTotal），
          // 只挡 unitPrice/amountTotal/segments 会变成「masked:true 与明文 117760 并存」的假脱敏。
          // 故非白名单角色把这三项一并置 null：AI_DOC 对三张清单不是当事方；供应商/施工队
          // 看自己那张清单走 /api/flow/quotes（定向流程单据，Q-16/N-01、A-11/T-19），不是这里。
          split: canMoney ? (b.split || null) : null,
          // 查漏结果也必须随列表返回 —— 与上面 split 同一个理由（注释见上）。
          // 【为什么现算而不落库】checks 是 split 的派生计算（三清单金额/项数是否自洽）。
          // 落库就会变成「上一次算过的结论」：将来档位常量一改，库里的 checks 还是旧的，
          // 界面却当它是当前的 —— 这正是本项目反复避开的「同一事实存两处」。
          // 现算的成本是 4 次整数比较，可忽略；换来的是「刷新后结论与当前算法一致」。
          // 未拆的书没有 split，给 null（前端据此显示「未校验」而不是「通过」）。
          // canMoney=false 时不现算（既省一次派生，也不让 detail 里的数字漏出去）。
          checks: canMoney && b.split ? this.budgetChecksOf(b) : null,
          // 预算健康卡（P1）：只读派生汇总 —— 查漏 9 项 + 三清单之和↔总额 + 初估↔实稿偏差 + 可读告警。
          // 与 checks 同一条原则：现算不落库（落库就会变成「上一次的结论」）；不写审计
          //（偏差告警仍只在出稿端点由 warnIfDeviation 触发，健康卡是只读视图，不重复投递）。
          // 阈值传 EstimateDeviation.DEVIATION_THRESHOLD（8%），不在这里另写 0.08；
          // 偏差计算传 EstimateDeviation.calcDeviation（同一实现，不在 budget_tiers 里写第二份）。
          // canMoney=false → null：health 的 total.bookTotal / deviation.bookTotal 就是整屋总额。
          health: canMoney ? BudgetTiers.budgetHealth(b, {
            estimateTotal: estimateForHealth,
            threshold: EstimateDeviation.DEVIATION_THRESHOLD,
            calcDeviation: EstimateDeviation.calcDeviation,
            itemChecks: this.bookItemChecksOf(b),
          }) : null,
          createdAt: b.createdAt,
          createdBy: b.createdBy,
          // 【M3】只有被裁剪的角色才带 masked —— 白名单角色的响应形状不变（不新增键）。
          ...(canMoney ? {} : { masked: true }),
        }));
      return ctx.ok({ items, total: items.length });
    }

    // POST /api/v2/budget/books/{bookId}/approve —— 四步审批流转
    // 契约见 docs/预算书审批流转_契约裁决_20261205_v1.md（本文件逐条实现，编号对应其 §一~§八）
    //
    // 要点：
    //  §一 step 白名单严格三值，`ai` 步必须 400 —— ai 步在创建时自动填，允许改签会让审批链第一环失去可信度
    //  §二 角色 + 席位双重校验（dm.xxxId === 本人），ADMIN 豁免；席位级 = 跨组隔离
    //  §三 顺序链式校验（design←ai / manager←design / owner←manager），不是「前序任一步」
    //  §四 幂等：已签则 changed:false，且**不覆盖原签字人**（approval[x].by 语义是「谁签的」）
    //  §5① design 签完 DRAFT → PENDING
    //  §5② owner 签时若窗口已有 CONFIRMED/LOCKED 版本 → 409 WINDOW_LOCKED（不变式保护；SUPERSEDED 留待办）
    //  §5③ 四步齐 → book/window CONFIRMED + flowStates 只写 percent/updatedAt
    let bwApprove = m(/^\/api\/v2\/budget\/books\/([A-Za-z0-9_-]+)\/approve$/);
    if (method === 'POST' && bwApprove) {
      const bookId = bwApprove[1];
      const books = Array.isArray(this.d.budgetBooks) ? this.d.budgetBooks : [];
      const book = books.find((b) => b && String(b.id) === bookId);
      if (!book) return ctx.fail(404, 'BOOK_NOT_FOUND', '预算书不存在');

      const groupCode = String(book.groupCode);
      // §六：停组拦截放在最前（与定档/出稿同口径，ADMIN 同样拦）
      if (SuspendGuard.isGroupSuspended(this.d, groupCode)) {
        return ctx.fail(403, 'GROUP_SUSPENDED', '项目组已停组，暂不能操作预算窗口');
      }

      // §一：step 白名单。ai 步不可通过本端点补签/改签。
      const step = body && body.step != null ? String(body.step).trim() : '';
      const STEP_ROLE = { design: 'DESIGN', manager: 'PROJECT_ADMIN', owner: 'OWNER' };
      const STEP_SEAT = { design: 'designId', manager: 'projectAdminId', owner: 'ownerId' };
      const STEP_LABEL = { design: '设计复核', manager: '项管审核', owner: '业主确认' };
      const STEP_ORDER = BUDGET_APPROVAL_STEPS; // 顺序唯一真源，见模块顶部常量
      if (!STEP_ORDER.includes(step)) {
        const hint = step === 'ai' ? '（ai 步在创建预算书时自动记录，不可补签或改签）' : '';
        return ctx.fail(400, 'INVALID_STEP', `step 非法${hint}，可选值：${STEP_ORDER.join(' / ')}`);
      }

      // 终态不可再签（先于幂等分支：CONFIRMED 的书每个 at 都非空，若先走幂等会返回 changed:false 而非 409）
      if (book.status === 'LOCKED') return ctx.fail(409, 'BOOK_LOCKED', '预算书已锁定，不可再签');
      if (book.status === 'CONFIRMED') return ctx.fail(409, 'BOOK_CONFIRMED', '预算书已确认，不可再签；如需修改请新建版本');

      // §二：角色 + 席位双重校验（席位级 = 跨组隔离），ADMIN 豁免
      const dm = (Array.isArray(this.d.designatedMembers) ? this.d.designatedMembers : [])
        .find((x) => x && String(x.groupCode) === groupCode);
      const isAdmin = ctx.p.role === 'ADMIN';
      const isSeated = !!dm && String(dm[STEP_SEAT[step]]) === String(ctx.p.userId);
      const isRoleOk = ctx.p.role === STEP_ROLE[step];
      if (!isAdmin && !(isRoleOk && isSeated)) {
        return ctx.fail(403, 'APPROVAL_STEP_FORBIDDEN', `「${STEP_LABEL[step]}」须由本组${ROLE_LABELS[STEP_ROLE[step]]}签署`);
      }

      const approval = book.approval && typeof book.approval === 'object' ? book.approval : {};
      // 复用模块级 budgetNextStepOf（与 GET /books 的 nextStep 同一份规则，绝不在此另写一遍）。
      // 它每次现读 book.approval：下面用整体替换方式写入新签字，
      // 若闭包捕获上面的 approval 常量，拿到的就是替换前的旧对象，nextStep 会倒退一步。
      const nextStepOf = () => budgetNextStepOf(book);

      // §四 幂等：该步已签 → changed:false，不写审计、不刷 updatedAt、不覆盖原签字人
      if (approval[step] && approval[step].at) {
        return ctx.ok({
          book, window: null, step,
          changed: false,
          status: book.status,
          nextStep: nextStepOf(),
        });
      }

      // §三 顺序：链式校验。报错指向「当前真正的待签步骤」，而不是直接前驱 ——
      // 否则新书上来就点 owner，会提示「请先完成项管审核」，可项管此时也签不了（design 还没签），
      // 前端高亮的按钮会指向一个仍然不可用的步骤。
      const pending = nextStepOf();
      if (pending && pending !== step) {
        return ctx.fail(409, 'APPROVAL_OUT_OF_ORDER', `请先完成「${STEP_LABEL[pending]}」（${pending}），再进行「${STEP_LABEL[step]}」`);
      }

      const at = this.now();
      const statusBefore = book.status;
      book.approval = { ...approval, [step]: { by: ctx.p.userId, at } };

      let win = null;
      if (step === 'design') {
        // §5① 设计开始复核 = 进入审批中
        book.status = 'PENDING';
      } else if (step === 'owner') {
        // 重议裁决 §3.1：owner 签通过是「旧 active 版本被取代」的唯一触发点，三步同一事务：
        //   ① 旧版置 SUPERSEDED → ② 新版置 CONFIRMED → ③ 窗口状态/指针切换
        // 反例（为什么不在出稿/lock 时取代）：出稿即取代会让窗口出现「无 active 版本」的瞬间，
        // 若新版被驳回或谈崩，合同凭空消失；等 lock 才取代则中间存在两个 CONFIRMED，报表翻倍。
        //
        // 先把窗口定位出来再动任何字段：窗口是书的父对象，取不到即数据损坏，
        // 必须在「零写入」的状态下 500 返回，绝不能先改书再回滚（内存态已脏，下次 flush 就落库）。
        const target = BudgetWindow.findWindow(this.d, book.groupCode, book.windowType);
        if (!target) return ctx.fail(500, 'DATA_INTEGRITY', '预算书缺失所属窗口');

        const superseded = books.filter((b) => b
          && String(b.id) !== String(book.id)
          && String(b.groupCode) === groupCode
          && String(b.windowType) === String(book.windowType)
          && (b.status === 'CONFIRMED' || b.status === 'LOCKED'));

        for (const old of superseded) {
          const wasLocked = old.status === 'LOCKED';
          old.status = 'SUPERSEDED';
          old.supersededAt = at;
          old.supersededBy = book.id;   // 值 = 后继【书】id：承接时后继档案可能还不存在，存书 id 才永不悬空
          // 旧 LOCKED 版的归档件打血缘标记：**只加两个字段，绝不动 status / amount / sealed**
          //（改 status 会让 ?status=ARCHIVED 过滤失效、屏 17 会直接印英文 "SUPERSEDED"）
          if (wasLocked) {
            const arc = this.activeArchives()
              .find((a) => a && String(a.bookRef) === String(old.id));
            if (arc) {
              arc.supersededBy = book.id;
              arc.supersededAt = at;
            }
          }
          this.audit('BUDGET_BOOK_SUPERSEDED', ctx.p, old.id, JSON.stringify({
            bookId: old.id, supersededByBook: book.id, version: old.version,
            wasLocked, byOperator: ctx.p.userId, byAdmin: isAdmin,
          }));
        }

        book.status = 'CONFIRMED';
        book.confirmedAt = at;

        target.status = 'CONFIRMED';
        target.currentBookId = book.id;   // §3.3 唯一改写点：与窗口状态同一事务
        target.updatedAt = at;
        win = { ...target };

        // §2.5 只写 percent + updatedAt，绝不碰 currentStage / nextStage / currentOrder
        const flowRow = (Array.isArray(this.d.flowStates) ? this.d.flowStates : [])
          .find((x) => x && String(x.projectId) === groupCode);
        if (flowRow) {
          flowRow.percent = 80;   // CONFIRMED → 80
          flowRow.updatedAt = at;
        }
      }

      this.audit('BUDGET_BOOK_APPROVED', ctx.p, book.id, JSON.stringify({
        bookId: book.id, groupCode, windowType: book.windowType, step, version: book.version,
        statusBefore, statusAfter: book.status, byAdmin: isAdmin,
      }));
      // §5③ 终态单独一条审计，便于按动作筛
      if (step === 'owner') {
        this.audit('BUDGET_BOOK_CONFIRMED', ctx.p, book.id, JSON.stringify({
          bookId: book.id, groupCode, windowType: book.windowType, version: book.version,
          amountTotal: book.amountTotal, byAdmin: isAdmin,
        }));
      }
      this.flush();

      return ctx.ok({
        book,
        window: step === 'owner' ? win : null,   // §七：只有终态才返回窗口对象
        step,
        changed: true,
        status: book.status,
        nextStep: nextStepOf(),
      });
    }

    // ===== 清单拆分（屏 33）=====
    // 【为什么不建 quotes】拆分时**还不知道发给谁**，发送是设计的动作。
    // quotes 的语义是「已定向发送的报价请求」——它强制 toUserIds、触发 C1 守卫、给收件人发通知。
    // 拆分时就建 quotes 等于凭空造出三张「已发送但无收件人」的报价单。
    // 故拆分结果挂在 book.split（预算书的派生数据），发送时由设计从它取数生成真正的 quote，
    // 并把 quote.id 回填到 lists[key].sentQuoteIds（见 flow.js 的 sourceBookId 支持）。
    // 不新建集合 —— 数据模型设计 §9.3「不新建 budgetItems 集合」的核心意图仍然遵守。

    /** split/unsplit 共用的前置：书存在 → 停组 → 权限（本组 AI 预算员 + ADMIN） */
    const budgetSplitGate = (bookId) => {
      const books = Array.isArray(this.d.budgetBooks) ? this.d.budgetBooks : [];
      const book = books.find((b) => b && String(b.id) === String(bookId));
      if (!book) return { err: ctx.fail(404, 'BOOK_NOT_FOUND', '预算书不存在') };
      const groupCode = String(book.groupCode);
      // 停组前置：与定档/出稿/签署/lock/void 同口径，ADMIN 同样拦（组级冻结不是身份问题）
      if (SuspendGuard.isGroupSuspended(this.d, groupCode)) {
        return { err: ctx.fail(403, 'GROUP_SUSPENDED', '项目组已停组，暂不能操作预算窗口') };
      }
      const dm = (Array.isArray(this.d.designatedMembers) ? this.d.designatedMembers : [])
        .find((x) => x && String(x.groupCode) === groupCode);
      const isAdmin = ctx.p.role === 'ADMIN';
      const isSeatedAi = ctx.p.role === 'AI_BUDGET'
        && !!dm && (Array.isArray(dm.aiBudgetIds) ? dm.aiBudgetIds : []).map(String).includes(String(ctx.p.userId));
      if (!isSeatedAi && !isAdmin) {
        return { err: ctx.fail(403, 'BOOK_SPLIT_FORBIDDEN', '仅本组 AI 预算员可拆分/撤回清单') };
      }
      // 【B-S1】只有工程预算书能拆/撤清单 —— 材料/劳务窗口的金额本身就是「工程预算书 split」的
      // 派生产物（见 windowAmountOf 的 amountSource：mat = 材料+辅材、labor = 劳务），
      // 给它们再拆一次等于把同一笔整屋总额拆第二遍：材料书会拆出劳务 50,637 / 16 项，
      // 与劳务窗口的清单完全重叠 → 费用重复计列，而 splitChecks 只对账「本书内」金额，查不出来。
      // 放在权限判定之后：先回答「你有没有权做这件事」，再回答「这本书能不能拆」——
      // 与下面 split 端点里 `book.status !== 'CONFIRMED' → 409` 同层，都是对书本身的判断。
      if (String(book.windowType) !== 'eng_budget') {
        return { err: ctx.fail(400, 'NOT_ENG_BUDGET_WINDOW',
          '材料/劳务窗口的金额由工程预算书拆分派生，不能单独拆分/撤回清单；请对 eng_budget 预算书操作') };
      }
      // dm 一并返回：拆分埋点要用它算「席位上的执行者」（见 split 端点）。
      // gate 里已经查过一次成员表，调用方不必重复查 —— 重复查还会让人以为两处口径可以不同。
      return { book, groupCode, isAdmin, dm };
    };

    // POST /api/v2/budget/books/{bookId}/split —— 三清单拆分
    let bwSplit = m(/^\/api\/v2\/budget\/books\/([A-Za-z0-9_-]+)\/split$/);
    if (method === 'POST' && bwSplit) {
      const g = budgetSplitGate(bwSplit[1]);
      if (g.err) return g.err;
      const { book, groupCode, isAdmin, dm } = g;

      // 只有已确认的书才能拆：DRAFT/PENDING 的金额还没生效，拆出来的清单没有合同依据
      if (book.status !== 'CONFIRMED') {
        return ctx.fail(409, 'BOOK_NOT_CONFIRMED', '预算书尚未确认，不能拆分；请先完成四步审批');
      }
      const win = BudgetWindow.findWindow(this.d, groupCode, book.windowType);
      if (!win) return ctx.fail(500, 'DATA_INTEGRITY', '预算书缺失所属窗口');

      // 幂等：本书已拆过 → changed:false，**不重复生成**（不刷 book.split.at、不再写审计）
      //
      // 【2026-12-10 修正：判据从窗口状态改为书自身状态】
      // 原判据是 `win.status === 'SPLIT' && book.split`，把**窗口级**投影和**书级**数据混用，
      // 有两个后果：
      //   ① `win.status` 是投影不是真源。本项目已实测出现「窗口 CONFIRMED 但无 CONFIRMED 书」
      //      （PG-001：v1=LOCKED、v2=VOID）—— 这类数据一旦带上 split，幂等分支不会被命中，
      //      会走进重建路径，把已发出的 `sentQuoteIds` 覆盖掉。
      //   ② 窗口 SPLIT 是**某本书**造成的，不是「这本书」造成的。用它当判据，
      //      等于让 A 书的状态去回答 B 书的问题。
      // 现在改为只看本书：`book.status === 'CONFIRMED' && book.split`。
      // 若窗口已 SPLIT 却对**另一本无 split 的书**调用本端点，会正常走重建路径（这是对的 ——
      // 它确实还没拆过），而不是被窗口状态误判成「已拆过」。
      // SUPERSEDED 的书也保留 split，但状态不是 CONFIRMED，会被上面 6513 行前置拦成
      // BOOK_NOT_CONFIRMED，不会走到这里 —— 修 P1 时特意核对过这一点。
      if (book.status === 'CONFIRMED' && book.split) {
        // 【这条幂等分支同时承担「保护已发出清单」的职责 —— 不要轻易移除】
        // unsplit 有显式守卫 SPLIT_ALREADY_SENT（清单已发不能撤回），但 split 没有对应守卫；
        // 它之所以安全，是因为重复调用会先命中这里直接返回，永远不会走到下面重建 book.split
        // 的那段代码，也就不会覆盖 lists[*].sentQuoteIds。
        // 若将来把这里改成「允许强制重拆」，必须同时补一条「有 sentQuoteIds 时 409」的显式守卫。
        // 【为什么不记 AI 调用】这一支是纯读返回：AI 没有执行任何新动作，只是再问了一次结果，
        // 记一条就是虚报工作量 —— 与 estimate 的 changed:false 不同，那里 AI 确实重算了一遍。
        // 【为什么幂等分支也要带 checks】前端拿 checks 只依赖「最近一次 split 响应」；
        // 重复点拆分时若这一支不带，屏 33 的查漏区块会闪回「未包含查漏结果」，
        // 看起来像查漏功能坏了。这里只是复算一次纯函数，不落库、不刷新 split.at。
        return ctx.ok({
          book, window: { ...win }, split: book.split,
          checks: this.budgetChecksOf(book),
          // 健康卡（P1）：与 GET /books 同源现算，不落库；estimateTotal 从窗口快照取
          health: BudgetTiers.budgetHealth(book, {
            estimateTotal: (win.estimate && Number.isFinite(Number(win.estimate.amountTotal)) && Number(win.estimate.amountTotal) > 0)
              ? Number(win.estimate.amountTotal) : null,
            threshold: EstimateDeviation.DEVIATION_THRESHOLD,
            calcDeviation: EstimateDeviation.calcDeviation,
            itemChecks: this.bookItemChecksOf(book),
          }),
          changed: false,
        });
      }

      const tier = BudgetTiers.tierOf(book.tierKey);
      const amts = BudgetTiers.splitAmounts(book.amountTotal, book.tierKey);
      const cnt = BudgetTiers.splitCounts(book.tierKey);
      const at = this.now();
      const ratio = tier.split;

      book.split = {
        at,
        by: ctx.p.userId,
        tierKey: book.tierKey,
        amountTotal: book.amountTotal,
        lists: {
          material: { key: 'material', label: '材料清单', ratio: ratio.material, amount: amts.material, count: cnt.material, sentQuoteIds: [] },
          labor: { key: 'labor', label: '劳务清单', ratio: ratio.labor, amount: amts.labor, count: cnt.labor, sentQuoteIds: [] },
          auxiliary: { key: 'auxiliary', label: '施工辅材', ratio: ratio.auxiliary, amount: amts.auxiliary, count: cnt.auxiliary, sentQuoteIds: [] },
        },
      };
      win.status = 'SPLIT';
      win.splitAt = at;
      win.updatedAt = at;

      // ── 清单条目（O2）：拆分若本书还没有任何条目，按档位模板生成一批 ──
      // 【口径】条目是「明细数据」，与 book.split（金额快照）独立。
      //  · 已有条目（手工/导入）→ 不覆盖、不重置（保护用户数据）
      //  · 无条目 → renderTemplateItems 按档位模板生成（source: 'tier_default'）
      // 【为什么只在「无条目」时生成】避免每次重拆把用户改过的条目冲掉。
      // 生成后条目与 split.lists[*].count 逐清单对齐（模板条数 == splitCounts，测试锁死）。
      if (!Array.isArray(this.d.budgetItems)) this.d.budgetItems = [];
      const hadItems = this.d.budgetItems.some((x) => x && String(x.bookId) === String(book.id));
      if (!hadItems) {
        const tplRows = BudgetItemTemplates.renderTemplateItems(book.tierKey, {
          bookId: book.id, groupId: book.groupId, groupCode,
          now: at, by: ctx.p.userId, source: 'tier_default',
        });
        for (const row of tplRows) this.d.budgetItems.push(row);
      }

      this.audit('BUDGET_BOOK_SPLIT', ctx.p, book.id, JSON.stringify({
        bookId: book.id, groupCode, windowType: book.windowType, version: book.version,
        tierKey: book.tierKey, amountTotal: book.amountTotal,
        amounts: { ...amts }, counts: { ...cnt }, byAdmin: isAdmin,
      }));
      // 一次三清单拆分 = 一次 AI 动作。金额记 **整档总额 book.amountTotal**，
      // 不是任何一张清单的金额 —— 与 book.split.amountTotal、lock 归档的口径一致；
      // 记清单金额会让「拆一次」看起来像「算了个小数目」，与迭代/出稿无法横向比较。
      // 【执行者口径与 estimate / iterations / 出稿一致】agentId 是「席位上的 AI」，
      // 不是点按钮的人：ADMIN 代拆时 triggeredByRole='ADMIN' 已经说清了代操作，
      // agentId 仍记本组在任 AI —— 记成 usr-admin 会让名册 byAgent 出现查不到人的孤儿键。
      // area 传窗口原值，由 recordAgentCall 的 numOrNull 转成 null/数字 ——
      // 若在这里写 `Number(win.area) || 0`，窗口面积未知就会被记成「0 ㎡」，
      // 与 P2-2 的「未知 ≠ 0」口径冲突。
      const seatIds = (dm && Array.isArray(dm.aiBudgetIds) ? dm.aiBudgetIds : []).map(String);
      const executingAgentId = seatIds.includes(String(ctx.p.userId))
        ? String(ctx.p.userId)      // 席位 AI 自己拆：执行者即本人
        : (seatIds[0] || null);     // ADMIN 代拆：记本组在任 AI；席位空缺 → null（不拿 ADMIN 顶替）
      this.recordAgentCall(ctx, {
        groupCode, agentId: executingAgentId, changed: true,
        amountTotal: book.amountTotal, tierKey: book.tierKey,
        area: win.area, at,
        action: 'BUDGET_BOOK_SPLIT',
      });
      this.flush();

      // 【查漏（屏 33 标题里的「与查漏」）只放在**响应**里，不写进 book.split】
      // 它是纯派生计算（三清单金额/项数对账），落库就会造出第二个真源：
      // 以后档位常量一改，库里的 checks 会变成「上一次算过的结论」，
      // 与本书当前 split 不再是同一时刻的事实。项目既有原则是「不存副本」——
      // 需要时现算，代价是每次 split 多算 4 条加法，可以忽略。
      // 另：book.split 的结构保持不变，老前端读 split.lists[*] 不受影响。
      return ctx.ok({
        book, window: { ...win }, split: book.split,
        checks: this.budgetChecksOf(book),
        // 健康卡（P1）：与 GET /books 同源现算，不落库
        health: BudgetTiers.budgetHealth(book, {
          estimateTotal: (win.estimate && Number.isFinite(Number(win.estimate.amountTotal)) && Number(win.estimate.amountTotal) > 0)
            ? Number(win.estimate.amountTotal) : null,
          threshold: EstimateDeviation.DEVIATION_THRESHOLD,
          calcDeviation: EstimateDeviation.calcDeviation,
          itemChecks: this.bookItemChecksOf(book),
        }),
        changed: true,
      });
    }

    // POST /api/v2/budget/books/{bookId}/unsplit —— 撤回拆分（已发出的清单不能收回）
    let bwUnsplit = m(/^\/api\/v2\/budget\/books\/([A-Za-z0-9_-]+)\/unsplit$/);
    if (method === 'POST' && bwUnsplit) {
      const g = budgetSplitGate(bwUnsplit[1]);
      if (g.err) return g.err;
      // dm 必须一起取出：撤回也要落一条 agentCalls，而「执行者是谁」只能靠本组席位表算
      //（与 split 完全同一口径，见下面 recordAgentCall 前的注释）。
      // gate 已经查过成员表，这里不再重复查 —— 重复查会让人以为两处口径可以不同。
      const { book, groupCode, isAdmin, dm } = g;

      if (!book.split) return ctx.fail(409, 'BOOK_NOT_SPLIT', '该预算书尚未拆分，无需撤回');

      // 只有 CONFIRMED 的书能撤回。锁定（LOCKED）后不能再改任何东西 ——
      // 否则会出现「书已归档不可变、窗口却被 unsplit 改回 CONFIRMED」的状态错乱，
      // 且归档档案里 note 已经写了「已拆分」，与事实相反。
      if (book.status !== 'CONFIRMED') {
        return ctx.fail(409, 'BOOK_NOT_CONFIRMED',
          `预算书当前为 ${book.status}，只有已确认（CONFIRMED）的预算书可以撤回拆分`);
      }

      // 已发出去的清单不能靠 unsplit 收回（对方已经收到报价请求），只能走重议产生后继版本
      const sentLists = ['material', 'labor', 'auxiliary'].filter((k) => {
        const l = book.split.lists && book.split.lists[k];
        return l && Array.isArray(l.sentQuoteIds) && l.sentQuoteIds.length > 0;
      });
      if (sentLists.length) {
        return ctx.fail(409, 'SPLIT_ALREADY_SENT',
          `清单已发送（${sentLists.join('/')}），不能撤回拆分；如需调整请由业主发起重议产生后继版本`);
      }

      const win = BudgetWindow.findWindow(this.d, groupCode, book.windowType);
      if (!win) return ctx.fail(500, 'DATA_INTEGRITY', '预算书缺失所属窗口');

      const at = this.now();
      const snapshotLists = Object.keys(book.split.lists || {});
      delete book.split;               // 拆分结果整块移除（清单一律回退到整档口径）
      book.unsplitAt = at;
      book.unsplitBy = ctx.p.userId;
      win.status = 'CONFIRMED';        // 回到已确认
      delete win.splitAt;
      win.updatedAt = at;

      this.audit('BUDGET_BOOK_UNSPLIT', ctx.p, book.id, JSON.stringify({
        bookId: book.id, groupCode, windowType: book.windowType, version: book.version,
        lists: snapshotLists, byAdmin: isAdmin,
      }));
      // 一次撤回清单 = 一次 AI 动作。
      // 【为什么现在才补】split 一直记、unsplit 一直没记 —— 同一对互逆操作口径不一致，
      // 屏 22 会显示「清单拆分 ×2」而看不出中间撤回过一次，等于工作量虚高。
      // 【与 audit 是两本不同的账】audit 记「谁在何时做了什么」（按内容去重），
      // agentCalls 记「AI 执行了几次动作」（按次数如实计），故这里两条都写，不是重复记账。
      // 【金额口径与 split 一致】记整档总额 book.amountTotal，不是任何一张清单的金额 ——
      // 撤回的是「拆分」这个动作，不是某个金额；book.amountTotal 在 delete book.split 之后
      // 依然存在（它是预算书自身的字段，split 只是它的派生数据），故这里取得到。
      // 【执行者口径与 split 一致】unsplit 的 budgetSplitGate 已返回 dm（split 补记时加过），
      // 照 split 的写法算 executingAgentId：席位 AI 自己撤 → 记本人；ADMIN 代撤 → 记本组在任 AI；
      // 席位空缺 → null（绝不拿 ADMIN 顶替，否则名册里会出现查不到人的孤儿键）。
      const seatIds = (dm && Array.isArray(dm.aiBudgetIds) ? dm.aiBudgetIds : []).map(String);
      const executingAgentId = seatIds.includes(String(ctx.p.userId))
        ? String(ctx.p.userId)
        : (seatIds[0] || null);
      this.recordAgentCall(ctx, {
        groupCode, agentId: executingAgentId, changed: true,
        amountTotal: book.amountTotal, tierKey: book.tierKey,
        // area 传窗口原值，由 recordAgentCall 内的 numOrNull 转 null/数字 ——
        // 不要写 `Number(win.area) || 0`：那会把「面积未知」记成「0 ㎡」，与 P2-2 口径冲突。
        area: win.area, at,
        action: 'BUDGET_BOOK_UNSPLIT',
      });
      this.flush();

      return ctx.ok({ book, window: { ...win }, changed: true,
        // unsplit 后 split 已删除 → checks/health 如实反映「未拆」：checks=null、
        // health.checks=null 且 level≠OK（warning 说明未拆分）—— 不伪造「通过」
        checks: this.budgetChecksOf(book),
        health: BudgetTiers.budgetHealth(book, {
          estimateTotal: (win.estimate && Number.isFinite(Number(win.estimate.amountTotal)) && Number(win.estimate.amountTotal) > 0)
            ? Number(win.estimate.amountTotal) : null,
          threshold: EstimateDeviation.DEVIATION_THRESHOLD,
          calcDeviation: EstimateDeviation.calcDeviation,
          itemChecks: this.bookItemChecksOf(book),
        }),
      });
    }

    // ===== 清单条目（O2 条目级查漏 · CRUD）=====
    // 设计稿 docs/清单条目数据模型设计_O2_20261218_v1.md §9.1：
    //   GET  /api/v2/budget/books/{id}/items       列出本书条目（可选 ?listKey=）
    //   POST /api/v2/budget/books/{id}/items       新增一条
    //   PUT  /api/v2/budget/books/{id}/items/{itemId}  改一条
    //   DELETE /api/v2/budget/books/{id}/items/{itemId} 删一条
    // 【权限】与 split/unsplit 同口径（本组 AI 预算员席位 或 ADMIN）—— 收在 budgetSplitGate 里。
    // 【只读边界】K9 锁定/作废书只读、K10 已发报价单的清单不可改（bookItemsReadonly）。
    // 【落盘/审计】写操作写 audit（BUDGET_ITEM_*），不写 agentCalls（条目 CRUD 不是 AI 动作）。
    // 【为什么不常驻端点】条目是明细数据，CRUD 与 split 端点同域，放这里统一走 budgetSplitGate。
    let bwItems = m(/^\/api\/v2\/budget\/books\/([A-Za-z0-9_-]+)\/items$/);
    if (bwItems && (method === 'GET' || method === 'POST')) {
      const g = budgetSplitGate(bwItems[1]);
      if (g.err) return g.err;
      const { book } = g;
      const items0 = Array.isArray(this.d.budgetItems) ? this.d.budgetItems : [];
      const bookItems = items0.filter((x) => x && String(x.bookId) === String(book.id));

      if (method === 'GET') {
        const listKey = (ctx.query && ctx.query.listKey) || '';
        const list = listKey ? bookItems.filter((x) => x.listKey === listKey) : bookItems;
        return ctx.ok({ items: list.slice().sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0)), total: list.length });
      }

      // POST 新增：先做条目入参校验（budget_items.validateItem），再补外键/唯一性（K1/K7/K8）
      const body = ctx.body || {};
      const input = {
        listKey: body.listKey, name: body.name, spec: body.spec, unit: body.unit,
        quantity: body.quantity, unitPrice: body.unitPrice, remark: body.remark, source: body.source,
        measuredQty: body.measuredQty,
      };
      if (body.id !== undefined) input.id = body.id;
      const v = BudgetItems.validateItem(input, { existingItems: bookItems });
      if (!v.ok) return ctx.fail(400, v.errors[0].code, v.errors.map((x) => x.message).join('；'));

      // 只读边界（K9/K10）
      const ro = BudgetItems.bookItemsReadonly(book);
      if (ro) return ctx.fail(409, ro.code, ro.message);

      const seq = BudgetItems.nextSeqOf(items0, book.id, input.listKey);
      const id = input.id || BudgetItems.itemIdOf(book.id, input.listKey, seq);
      if (items0.some((x) => x && x.id === id)) return ctx.fail(409, 'ITEM_ID_CONFLICT', `条目 id 已存在：${id}`);
      const row = BudgetItems.makeItem({
        id, bookId: book.id, groupId: book.groupId, groupCode: book.groupCode,
        listKey: input.listKey, seq, name: input.name, spec: input.spec, unit: input.unit,
        quantity: input.quantity, unitPrice: input.unitPrice, remark: input.remark,
        source: input.source || 'manual',
        measuredQty: input.measuredQty,
      }, { now: this.now(), by: ctx.p.userId });
      if (!Array.isArray(this.d.budgetItems)) this.d.budgetItems = [];
      this.d.budgetItems.push(row);
      this.audit('BUDGET_ITEM_CREATED', ctx.p, book.id, JSON.stringify({ bookId: book.id, itemId: row.id, listKey: row.listKey, name: row.name }));
      this.flush();
      return ctx.ok({ item: row, changed: true });
    }

    // POST /api/v2/budget/books/{id}/items/generate —— AI 生成条目（任务 B · source:'ai'）
    //
    // 【为什么要有它】此前 `source:'ai'` 在 ITEM_SOURCES 里是预留枚举，但**没有任何写入路径**：
    // 条目只能来自档位模板（tier_default）或人工 CRUD（manual）。本端点补上「AI 预算员按档位
    // 模板批量生成条目」这一条受控路径（**纯规则、无 LLM**）：从 ITEM_TEMPLATES 取该档位的
    // 条目，按可选 listKey 过滤，跳过已存在的（同名同 spec 不重复，遵守 K8），逐条以
    // source:'ai' 落库。
    // 【边界】走 budgetSplitGate（本组 AI 预算员 / ADMIN）+ 只读边界（K9/K10）+ 审计
    // BUDGET_ITEM_GENERATED；**不写 agentCalls**（条目生成不是一次 AI 对话动作，沿用
    // 「条目 CRUD 写 audit 不写 agentCalls」的口径）。
    // 【无 LLM】纯确定性：同输入同输出，不联网、不生成自然语言。
    // 【T5 补：条目级 AI 生成（LLM 第二来源，默认关）】请求体显式 `llm:true` 时改走受控 LLM
    //   分支（生成器由宿主经 setAiItemGenerator 注入；未注入 → NO_GENERATOR fail-closed）。
    //   默认（不带 llm:true）仍是本注释上面描述的规则式生成，一字不变（验收 A1 / A8）。
    let bwItemsGen = m(/^\/api\/v2\/budget\/books\/([A-Za-z0-9_-]+)\/items\/generate$/);
    if (method === 'POST' && bwItemsGen) {
      const g = budgetSplitGate(bwItemsGen[1]);
      if (g.err) return g.err;
      const { book } = g;
      const body = ctx.body || {};
      const onlyList = typeof body.listKey === 'string' && body.listKey ? body.listKey : '';
      if (onlyList && !BudgetItems.ITEM_LIST_KEYS.includes(onlyList)) {
        return ctx.fail(400, 'INVALID_LIST_KEY', `listKey 必须是 ${BudgetItems.ITEM_LIST_KEYS.join(' / ')} 之一`);
      }
      const ro = BudgetItems.bookItemsReadonly(book);
      if (ro) return ctx.fail(409, ro.code, ro.message);

      const tierKey = book.tierKey || (book.split && book.split.tierKey) || '';
      // templateItemsOf 只取单个 listKey：若要「全部三清单」则逐张取。
      const listKeys = onlyList ? [onlyList] : BudgetItems.ITEM_LIST_KEYS.slice();

      // ── T5 条目级 AI 生成（LLM 第二来源 · 默认关 · 立项 TC-T5-20261222-01）──
      // 【默认关】只有请求体**显式** llm:true 才进这一支；不传 / 传 1 / 'true' 等非 true 值
      //   一律落到下面的规则式生成，行为与 T5 实施前 100% 一致（A1 / A8）。
      // 【不外呼 LLM】引擎不硬编码提供方/模型/URL/凭据，不联网、不读 env；生成器只能由宿主
      //   进程经 setAiItemGenerator(fn) 注入（与 takeoffRunner 同构）。未注入 → NO_GENERATOR
      //   → fail-closed：不落库、如实回报（A2）。
      // 【前置脱敏】送生成器的上下文先只取白名单字段（敏感字段根本不进上下文），再由
      //   adapter 整键丢弃敏感键 + 全部字符串过 maskSensitive（A3）。
      // 【校验兜底】候选必须过 validateItem + 硬约束（K2–K8，含候选间 K8 去重）才落库；
      //   不过 → 丢弃并在 rejected 里记录原因（A4）；source 一律强制 'ai'（P4）。
      // 【失败不落库】生成器抛错 / 返回 Promise / 非数组 / 空数组 → 不改库、不写审计、如实回报（A6）。
      // 【异步生成器（受控异步通道 · 默认关）】宿主注入时显式声明 setAiItemGenerator(fn,{async:true})
      //   → 本分支改走 adapter 的异步入口 generateAiItemCandidatesAsync：生成器返回 Promise 时 await
      //   它，resolve 出来的候选数组走同一份校验兜底 / 落库 / 审计 / 响应；端点此时 return Promise，
      //   由 engine.request → server 入口 await 后再响应。不声明（默认）仍走同步入口，返回 Promise
      //   一律如实 GENERATOR_ASYNC_UNSUPPORTED（既有契约零回归）。
      // 【审计】落库成功写 audit BUDGET_ITEM_GENERATED（detail 带 mode:'llm'），
      //   **不写 agentCalls**（条目生成不是一次 AI 对话动作，沿用条目 CRUD 口径，A5）。
      if (body.llm === true) {
        if (!Array.isArray(this.d.budgetItems)) this.d.budgetItems = [];
        const existingItems = this.d.budgetItems.filter((x) => x && String(x.bookId) === String(book.id));
        // 白名单上下文：只放生成需要的业务字段 + 既有条目摘要（名称/规格/单位，便于去重）；
        // 不含联系人/手机号/证件号等敏感字段（那些键压根不复制进来）。
        // 【P2-5 / R4 收窄】title（项目名称）与 remark（备注，可能含金额/单位）按 P2-5 列为禁止字段，
        //   不放进取 LLM 的上下文（2026-12-31 R4 复核：rawContext 曾含两键 → 判 FAIL；此处移除）。
        const rawContext = {
          bookId: book.id,
          groupCode: book.groupCode || '',
          tierKey,
          windowType: book.windowType || '',
          area: (typeof book.area === 'number' && Number.isFinite(book.area)) ? book.area : null,
          listKeys: listKeys.slice(),
          existingItems: existingItems.map((x) => ({
            listKey: x.listKey,
            name: x.name,
            spec: x.spec,
            unit: x.unit,
          })),
        };
        // 【收束】拿到 gen 之后的一切（校验兜底 + 落库 + 审计 + 响应）收进一个局部函数：
        //   · 同步分支（默认）立刻调用它 → 返回值与改前逐字段一致；
        //   · 异步分支（宿主 setAiItemGenerator(fn,{async:true})）把它挂到 Promise 上，
        //     由 engine.request / server 入口 await 后再响应。
        // 落库前按「当下」的条目重算 existingItems：异步 LLM 调用可能几十秒，期间若别的请求
        // 往这本书加过条目，K8 去重仍按最新库判定，不会因快照过期而重复落库（同步路径结果不变）。
        const finishAiItemGenerate = (gen) => {
          // 【await 后重查（TOCTOU 守卫 · QA MEDIUM-1）】异步生成器在 await 期间书可能被
          //   锁定/作废/清单已发送/删除 —— 只读边界（K9/K10）必须在「落库前」按当下库重查一遍，
          //   否则会把条目写进已锁定的书。同步路径无 yield 点，这里对它是等价的（结果不变）。
          const nowBooks = Array.isArray(this.d.budgetBooks) ? this.d.budgetBooks : [];
          const nowBook = nowBooks.find((x) => x && String(x.id) === String(book.id)) || null;
          if (!nowBook) return ctx.fail(404, 'BOOK_NOT_FOUND', '预算书不存在');
          const roNow = BudgetItems.bookItemsReadonly(nowBook);
          if (roNow) return ctx.fail(409, roNow.code, roNow.message);
          const at = this.now();
          const plan = AiItemGenerator.planAiItemCandidates(gen.candidates, {
            listKeys,
            // 按「当下」的条目重算（不是 await 之前那份快照）：K8 去重永远对着最新库。
            existingItems: (Array.isArray(this.d.budgetItems) ? this.d.budgetItems : [])
              .filter((x) => x && String(x.bookId) === String(book.id)),
          });
          const rejected = gen.generated ? plan.rejected : [];
          const created = [];
          if (gen.generated && plan.applicable) {
            for (const cand of plan.accepted) {
              const seq = BudgetItems.nextSeqOf(this.d.budgetItems, book.id, cand.listKey);
              const id = BudgetItems.itemIdOf(book.id, cand.listKey, seq);
              const row = BudgetItems.makeItem({
                id, bookId: book.id, groupId: book.groupId, groupCode: book.groupCode,
                listKey: cand.listKey, seq, name: cand.name, spec: cand.spec, unit: cand.unit,
                quantity: cand.quantity, unitPrice: cand.unitPrice, remark: cand.remark,
                source: 'ai',
              }, { now: at, by: ctx.p.userId });
              this.d.budgetItems.push(row);
              created.push({ listKey: cand.listKey, id: row.id, name: row.name, source: 'ai' });
            }
          }
          if (created.length) {
            this.audit('BUDGET_ITEM_GENERATED', ctx.p, book.id, JSON.stringify({
              bookId: book.id, tierKey, listKeys, mode: 'llm',
              created: created.length, skipped: rejected.length,
            }));
            this.flush();
          }
          return ctx.ok({
            created: created.length,
            skipped: rejected.length,
            items: created,
            source: 'ai',
            mode: 'llm',
            generated: gen.generated,
            reason: gen.reason,
            rejected,
            note: gen.generated
              ? '条目级 AI 生成：LLM 候选经 maskSensitive 脱敏 + validateItem 规则校验兜底后才落库'
              : `条目级 AI 生成未执行（${gen.reason}）：不改库、不写审计`,
          });
        };

        // 【受控异步通道（默认关）】宿主显式声明生成器是异步的（setAiItemGenerator(fn,{async:true})）
        // 时走适配层的异步入口：生成器返回 Promise 时 await 它，resolve 出来的候选数组走同一份
        // 校验兜底 / 落库 / 审计 / 响应（脱敏仍由 adapter 前置完成，绕过不了）。端点此时 return 的
        // 是 Promise，由 engine.request 兜住 await。
        // 未声明（默认）→ 仍走同步入口 generateAiItemCandidates：返回 Promise 一律如实
        // GENERATOR_ASYNC_UNSUPPORTED（行为与改前 100% 一致）。
        if (this.aiItemGeneratorAsync === true) {
          return AiItemGenerator.generateAiItemCandidatesAsync({
            context: rawContext,
            llm: true,
            generator: this.getAiItemGenerator(),
            mask: maskSensitive,
          }).then((gen) => finishAiItemGenerate(gen));
        }
        const gen = AiItemGenerator.generateAiItemCandidates({
          context: rawContext,
          llm: true,
          generator: this.getAiItemGenerator(),
          mask: maskSensitive,
        });
        return finishAiItemGenerate(gen);
      }

      const tplByList = {};
      for (const lk of listKeys) tplByList[lk] = BudgetItemTemplates.templateItemsOf(tierKey, lk);

      if (!Array.isArray(this.d.budgetItems)) this.d.budgetItems = [];
      const existing = this.d.budgetItems.filter((x) => x && String(x.bookId) === String(book.id));
      const hasKey = (listKey, name, spec) => existing.some((x) => x
        && x.listKey === listKey
        && String(x.name || '').trim() === String(name || '').trim()
        && String(x.spec || '').trim() === String(spec || '').trim());
      const at = this.now();
      const created = [];
      const skipped = [];
      for (const lk of listKeys) {
        const rows = tplByList[lk] || [];
        for (const t of rows) {
          if (hasKey(lk, t.name, t.spec)) { skipped.push({ listKey: lk, name: t.name }); continue; }
          const seq = BudgetItems.nextSeqOf(this.d.budgetItems, book.id, lk);
          const id = BudgetItems.itemIdOf(book.id, lk, seq);
          const row = BudgetItems.makeItem({
            id, bookId: book.id, groupId: book.groupId, groupCode: book.groupCode,
            listKey: lk, seq, name: t.name, spec: t.spec, unit: t.unit,
            quantity: t.quantity, unitPrice: t.unitPrice, remark: '',
            source: 'ai',
          }, { now: at, by: ctx.p.userId });
          this.d.budgetItems.push(row);
          created.push({ listKey: lk, id: row.id, name: row.name });
        }
      }
      if (created.length) {
        this.audit('BUDGET_ITEM_GENERATED', ctx.p, book.id, JSON.stringify({
          bookId: book.id, tierKey, listKeys, created: created.length, skipped: skipped.length,
        }));
        this.flush();
      }
      return ctx.ok({
        created: created.length, skipped: skipped.length, items: created, source: 'ai',
        note: 'AI 预算员按档位模板规则生成（无 LLM）；已存在的同名同 spec 条目跳过',
      });
    }

    // POST /api/v2/budget/books/{id}/items/import-measured —— 图纸工程量受控导入（T6 · 试点方案 A）
    //
    // 【受控契约】默认关闭：必须显式 execute:true + 调用方注入 csvText（图纸工程量导出文本），
    //   本端点不联网、不读文件、不硬编码数据源；解析与行映射由 BudgetImportAdapter 纯函数完成。
    //   只就地改 measuredQty（+ updatedAt/updatedBy），不碰 quantity / unitPrice / amount；
    //   可回滚：不调用本端点即回到「未量测」现状（无 measuredQty → 不追加 C13）。
    //   【权限】与 split/items 同口径（budgetSplitGate）+ 只读边界（K9/K10）+ 审计
    //   BUDGET_ITEMS_MEASURED_IMPORTED；不写 agentCalls（条目级数据导入，不是 AI 对话动作）。
    let bwImportMeasured = m(/^\/api\/v2\/budget\/books\/([A-Za-z0-9_-]+)\/items\/import-measured$/);
    if (bwImportMeasured && method === 'POST') {
      const g = budgetSplitGate(bwImportMeasured[1]);
      if (g.err) return g.err;
      const { book } = g;
      const ro = BudgetItems.bookItemsReadonly(book);
      if (ro) return ctx.fail(409, ro.code, ro.message);
      const body = ctx.body || {};
      if (body.execute !== true) {
        return ctx.fail(400, 'IMPORT_DISABLED', '受控导入默认关闭，须显式传 execute:true 与 csvText');
      }
      const items0 = Array.isArray(this.d.budgetItems) ? this.d.budgetItems : [];
      const bookItems = items0.filter((x) => x && String(x.bookId) === String(book.id));
      const r = BudgetImportAdapter.executeMeasuredImport({
        csvText: body.csvText, items: bookItems, execute: body.execute, opts: body.opts || {},
      });
      if (!r.executed) {
        return ctx.fail(400, r.reason, (r.errors || []).join('；') || '受控导入未执行');
      }
      const at = this.now();
      const by = ctx.p.userId;
      const byId = new Map();
      for (const it of items0) if (it && it.id != null) byId.set(String(it.id), it);
      const updated = [];
      for (const u of r.updates) {
        const pos = items0.indexOf(byId.get(u.itemId));
        if (pos < 0) continue;
        const cur = items0[pos];
        items0[pos] = { ...cur, measuredQty: u.measuredQty, updatedAt: at, updatedBy: by };
        updated.push({ itemId: u.itemId, measuredQty: u.measuredQty, beforeMeasuredQty: u.beforeMeasuredQty });
      }
      this.audit('BUDGET_ITEMS_MEASURED_IMPORTED', ctx.p, book.id, JSON.stringify({
        bookId: book.id, updated: updated.length, skipped: r.skipped.length,
        items: updated.map((u) => u.itemId),
      }));
      this.flush();
      return ctx.ok({
        applied: updated.length > 0, bookId: book.id, updated, skipped: r.skipped,
        measuredCount: r.plan.measuredCount, threshold: r.plan.threshold, deviations: r.plan.deviations,
      });
    }

    // PUT/DELETE /api/v2/budget/books/{id}/items/{itemId}
    let bwItemOne = m(/^\/api\/v2\/budget\/books\/([A-Za-z0-9_-]+)\/items\/([A-Za-z0-9_-]+)$/);
    if (bwItemOne && (method === 'PUT' || method === 'DELETE')) {
      const g = budgetSplitGate(bwItemOne[1]);
      if (g.err) return g.err;
      const { book } = g;
      if (!Array.isArray(this.d.budgetItems)) this.d.budgetItems = [];
      const idx = this.d.budgetItems.findIndex((x) => x && String(x.bookId) === String(book.id) && String(x.id) === bwItemOne[2]);
      if (idx < 0) return ctx.fail(404, 'ITEM_NOT_FOUND', '清单条目不存在');
      const ro = BudgetItems.bookItemsReadonly(book);
      if (ro) return ctx.fail(409, ro.code, ro.message);
      const old = this.d.budgetItems[idx];

      if (method === 'DELETE') {
        this.d.budgetItems.splice(idx, 1);
        this.audit('BUDGET_ITEM_DELETED', ctx.p, book.id, JSON.stringify({ bookId: book.id, itemId: old.id, listKey: old.listKey, name: old.name }));
        this.flush();
        return ctx.ok({ deleted: old.id, changed: true });
      }

      // PUT：就地改字段（listKey 不允许改 —— 改清单归属请删旧建新）
      const body = ctx.body || {};
      const merged = {
        listKey: old.listKey,
        name: body.name !== undefined ? body.name : old.name,
        spec: body.spec !== undefined ? body.spec : old.spec,
        unit: body.unit !== undefined ? body.unit : old.unit,
        quantity: body.quantity !== undefined ? body.quantity : old.quantity,
        unitPrice: body.unitPrice !== undefined ? body.unitPrice : old.unitPrice,
        remark: body.remark !== undefined ? body.remark : old.remark,
        source: body.source !== undefined ? body.source : old.source,
        measuredQty: body.measuredQty !== undefined ? body.measuredQty : old.measuredQty,
      };
      const others = this.d.budgetItems.filter((x) => x && String(x.bookId) === String(book.id) && x.id !== old.id);
      const v = BudgetItems.validateItem(merged, { existingItems: others });
      if (!v.ok) return ctx.fail(400, v.errors[0].code, v.errors.map((x) => x.message).join('；'));
      const at = this.now();
      const next = BudgetItems.makeItem({
        id: old.id, bookId: old.bookId, groupId: old.groupId, groupCode: old.groupCode,
        listKey: old.listKey, seq: old.seq, ...merged,
        createdAt: old.createdAt, createdBy: old.createdBy,
      }, { now: at, by: ctx.p.userId });
      this.d.budgetItems[idx] = next;
      this.audit('BUDGET_ITEM_UPDATED', ctx.p, book.id, JSON.stringify({ bookId: book.id, itemId: next.id, listKey: next.listKey, name: next.name }));
      this.flush();
      return ctx.ok({ item: next, changed: true });
    }

    // POST /api/v2/budget/books/{bookId}/void —— 作废（仅 DRAFT / PENDING）
    //
    // 重议裁决 §2.2：VOID = 「从未生效过就被放弃」（误出稿、参数填错、AI 重试重复稿）→ 废纸；
    // SUPERSEDED = 「曾生效过、被后继版本替换」（合同改签）→ 旧合同。两者不可合并。
    // 因此 void 只对 DRAFT/PENDING 开放：已生效的合同要消失，只能靠重议产生后继版本，
    // 让旧版走 SUPERSEDED —— 这样「¥117,760 是被改签了还是从没签过」永远答得出来。
    //
    // 权限不含 AI_BUDGET：出稿人是它，撤销权也在它等于自己审自己。
    let bwVoid = m(/^\/api\/v2\/budget\/books\/([A-Za-z0-9_-]+)\/void$/);
    if (method === 'POST' && bwVoid) {
      const books = Array.isArray(this.d.budgetBooks) ? this.d.budgetBooks : [];
      const book = books.find((b) => b && String(b.id) === String(bwVoid[1]));
      if (!book) return ctx.fail(404, 'BOOK_NOT_FOUND', '预算书不存在');

      const groupCode = String(book.groupCode);
      if (SuspendGuard.isGroupSuspended(this.d, groupCode)) {
        return ctx.fail(403, 'GROUP_SUSPENDED', '项目组已停组，暂不能操作预算窗口');
      }

      const dm = (Array.isArray(this.d.designatedMembers) ? this.d.designatedMembers : [])
        .find((x) => x && String(x.groupCode) === groupCode);
      const isAdmin = ctx.p.role === 'ADMIN';
      const isSeatedOwner = ctx.p.role === 'OWNER' && !!dm && String(dm.ownerId) === String(ctx.p.userId);
      if (!isAdmin && !isSeatedOwner) {
        return ctx.fail(403, 'BOOK_VOID_FORBIDDEN', '仅本组业主可作废预算书');
      }

      // 幂等：已作废 → changed:false，不重复写审计（先于理由校验，重复点不该因没填理由而报 400）
      if (book.status === 'VOID') return ctx.ok({ book, changed: false });

      if (book.status === 'CONFIRMED' || book.status === 'LOCKED') {
        return ctx.fail(409, 'BOOK_NOT_VOIDABLE', '已生效的预算书不能作废；如需调整请由业主发起重议，产生后继版本');
      }

      const reason = body && body.reason != null ? String(body.reason).trim() : '';
      if (reason.length < 2) return ctx.fail(400, 'REASON_REQUIRED', '请填写作废理由（至少 2 个字）');

      const at = this.now();
      // 只改状态与作废元信息，**保留 amountTotal / segments / approval 等全部原有字段**：
      // 作废件仍是审计证据，金额与签字记录不能被抹掉（I3 的延伸）。
      book.status = 'VOID';
      book.voidedAt = at;
      book.voidedBy = ctx.p.userId;
      book.voidReason = reason;

      this.audit('BUDGET_BOOK_VOIDED', ctx.p, book.id, JSON.stringify({
        bookId: book.id, groupCode, windowType: book.windowType, version: book.version,
        bookNo: book.bookNo, amountTotal: book.amountTotal, reason,
        signedSteps: ['ai', 'design', 'manager', 'owner'].filter((k) => book.approval && book.approval[k] && book.approval[k].at),
        byAdmin: isAdmin,
      }));
      this.flush();

      // 与 approve / GET books 同源给出 nextStep：作废后必然是 null，
      // 前端调完 void 可直接据它把签署按钮收起来，不必再拉一次列表。
      return ctx.ok({ book, changed: true, nextStep: budgetNextStepOf(book) });
    }

    // POST /api/v2/budget/books/{bookId}/lock —— 锁定 + 归档（R1：只存摘要，不复制四段明细）
    //
    // 为什么单独一条归档而不是把预算书本身当档案：
    //   archives 是「9 类工程档案」的统一入口（权限矩阵按 type 判读），预算书是版本化的编辑对象。
    //   两者的读权限、列表语义、封存策略都不同，只能通过 `bookRef` 单向引用，不能互为副本。
    //   四段明细（segments）**绝不写进 archives** —— 要明细就 bookRef 回查 budgetBooks，
    //   否则同一个事实存两处，将来必然对不齐（本项目已因同类问题吃过两次亏）。
    let bwLock = m(/^\/api\/v2\/budget\/books\/([A-Za-z0-9_-]+)\/lock$/);
    if (method === 'POST' && bwLock) {
      const books = Array.isArray(this.d.budgetBooks) ? this.d.budgetBooks : [];
      const book = books.find((b) => b && String(b.id) === String(bwLock[1]));
      if (!book) return ctx.fail(404, 'BOOK_NOT_FOUND', '预算书不存在');

      const groupCode = String(book.groupCode);
      // 与定档/出稿/签署同口径：停组是组级冻结，先于身份判定，ADMIN 同样拦
      if (SuspendGuard.isGroupSuspended(this.d, groupCode)) {
        return ctx.fail(403, 'GROUP_SUSPENDED', '项目组已停组，暂不能操作预算窗口');
      }

      // 权限：本组业主（锁定自己的合同）或 ADMIN
      const dm = (Array.isArray(this.d.designatedMembers) ? this.d.designatedMembers : [])
        .find((x) => x && String(x.groupCode) === groupCode);
      const isAdmin = ctx.p.role === 'ADMIN';
      const isSeatedOwner = ctx.p.role === 'OWNER' && !!dm && String(dm.ownerId) === String(ctx.p.userId);
      if (!isAdmin && !isSeatedOwner) {
        return ctx.fail(403, 'BOOK_LOCK_FORBIDDEN', '仅本组业主可锁定预算书');
      }

      // 【已拆分的书同样可以锁定】——曾加过 SPLIT → 409 的守卫，现已撤销。
      //
      // 原来的理由是「清单已按三个口径发出去，归档会得到一份清单口径的档案」，
      // 但这个理由不成立：归档写的是 `book.amountTotal`（整档 117,760），
      // 不是任何一张清单的金额，与整档合同完全对得上；清单明细靠 `bookRef` 回查 `book.split`。
      //
      // 更要命的是它会造出一条死路：拆分后清单一发出去，unsplit 就被 409 SPLIT_ALREADY_SENT 挡住
      // （对方已收到报价请求，本来就不该收回），于是「不许锁定 + 不许撤回」= 这本书永久卡在 SPLIT。
      // 而「拆完发给供应商」正是拆分的正常用途，不是异常路径。
      //
      // 语义上也不冲突：预算书是整档预算，三张清单是它的派生用法。
      // 锁定 = 这份整档预算不再改；窗口停在 SPLIT = 清单正在对外发包。两者正交。
      const lockWin = BudgetWindow.findWindow(this.d, groupCode, book.windowType);
      const lockedAfterSplit = !!(lockWin && lockWin.status === 'SPLIT' && book.split);

      const archives = this.activeArchives();
      const existingArchive = archives.find((a) => a && String(a.bookRef) === String(book.id));

      // 幂等：已锁定 → changed:false，**不重复归档**（否则每点一次就多一条档案）
      if (book.status === 'LOCKED') {
        return ctx.ok({
          book,
          archive: existingArchive
            ? { id: existingArchive.id, title: existingArchive.title, amount: existingArchive.amount, bookRef: existingArchive.bookRef }
            : null,
          changed: false,
        });
      }

      if (book.status !== 'CONFIRMED') {
        return ctx.fail(409, 'BOOK_NOT_CONFIRMED', '预算书尚未确认，不能锁定；请先完成四步审批');
      }

      const at = this.now();
      book.status = 'LOCKED';
      book.lockedAt = at;
      book.lockedBy = ctx.p.userId;

      // 归档只存 5 要素 + 引用：金额、版本、标题、日期、来源引用；segments 不落地
      const archive = {
        id: this.newV2Id('arc'),
        projectId: groupCode,
        type: 'budget',
        typeLabel: ARCHIVE_LABELS.budget,                       // '工程预算'，取自 9 类档案表，不硬编码
        title: `${groupCode} · 工程预算（${book.bookNo}）`,
        version: `v${book.version}`,                            // 与 bookNo 的 v1 同源；历史种子是 V1.0，见下方说明
        status: 'ARCHIVED',
        fileIds: [],
        effectiveDate: at.slice(0, 10),                         // YYYY-MM-DD
        note: lockedAfterSplit
          ? `由预算书 ${book.bookNo} 锁定归档（已拆分为材料/劳务/辅材三清单，清单金额与项数请通过 bookRef 回查 book.split）；归档金额为整档预算总额`
          : `由预算书 ${book.bookNo} 锁定归档；金额明细请通过 bookRef 回查`,
        amount: book.amountTotal,
        bookRef: book.id,                                       // ← 反向引用唯一真源
        createdBy: ctx.p.userId,
        createdAt: at,
        updatedAt: at,
        sealed: false,
      };
      if (!Array.isArray(this.d.archives)) this.d.archives = [];
      this.d.archives.push(archive);

      this.audit('BUDGET_BOOK_LOCKED', ctx.p, book.id, JSON.stringify({
        bookId: book.id, groupCode, windowType: book.windowType, version: book.version,
        bookNo: book.bookNo, amountTotal: book.amountTotal, archiveId: archive.id, byAdmin: isAdmin,
      }));
      this.flush();

      return ctx.ok({
        book,
        archive: { id: archive.id, title: archive.title, amount: archive.amount, bookRef: archive.bookRef },
        changed: true,
      });
    }

    // 屏 18/25/26/42/45：v1 三子域（progress / materials / changes）的 v2 契约。
    // 必须早于 RESOURCES 通用 CRUD：同为 /api/progress 等路径，慢一步就被旧 CRUD 接走。
    const v1Domain = this.routeProgressMaterialChange(ctx);
    if (v1Domain) return v1Domain;

    // 屏 20：竣工验收 · 质保起算（GET /api/warranty 与 RESOURCES 同路径，必须早于通用 CRUD）
    const v1Warranty = this.routeWarrantyAcceptance(ctx);
    if (v1Warranty) return v1Warranty;

    // X-03 ②③：L2 叠加 + 全部 L1 端点统一置于 RESOURCES 通用 CRUD 循环之前匹配并 return
    const v2 = this.routeV2(ctx);
    if (v2) return v2;

    // 概览图表（数据全部来自存储，不做虚构趋势）
    if (method === 'GET' && p === '/api/overview') {
      const ids = this.visibleProjects(ctx.p);
      const projects = this.d.projects.filter((x) => ids.includes(x.id));
      const progress = this.d.progress.filter((x) => ids.includes(x.projectId));
      const budgets = this.d.budgets.filter((x) => ids.includes(x.projectId));
      const materials = this.d.materials.filter((x) => ids.includes(x.projectId));
      const changes = this.d.changes.filter((x) => ids.includes(x.projectId));
      const moneyVisible = can(ctx.p.role, 'budgets', 'r');
      const planVsActual = progress.map((x) => ({ label: x.node, actual: Number(x.percent) || 0, plan: planPercent(x, this.now()) }));
      const budgetByCategory = budgets.map((x) => ({
        label: x.category,
        planned: moneyVisible ? Number(x.planned) || 0 : null,
        actual: moneyVisible ? Number(x.actual) || 0 : null,
      }));
      const materialStatus = Object.entries(materials.reduce((acc, x) => { acc[x.status] = (acc[x.status] || 0) + 1; return acc; }, {}))
        .map(([label, value]) => ({ label, value }));
      const projectStates = Object.entries(projects.reduce((acc, x) => { acc[PROJECT_STATE_LABELS[x.status] || x.status] = (acc[PROJECT_STATE_LABELS[x.status] || x.status] || 0) + 1; return acc; }, {}))
        .map(([label, value]) => ({ label, value }));
      return ctx.ok({
        kpi: {
          projects: projects.length,
          active: projects.filter((x) => x.status === 'ACTIVE').length,
          budgetTotal: moneyVisible ? projects.reduce((a, b) => a + (Number(b.budgetTotal) || 0), 0) : null,
          spent: moneyVisible ? projects.reduce((a, b) => a + (Number(b.spent) || 0), 0) : null,
          materials: materials.length,
          pendingChanges: changes.filter((x) => x.status === '待审批').length,
          progressPercent: planVsActual.length ? Math.round(planVsActual.reduce((a, b) => a + b.actual, 0) / planVsActual.length) : 0,
        },
        planVsActual, budgetByCategory, materialStatus, projectStates,
        changeImpact: changes.map((x) => ({ label: x.title, amount: moneyVisible ? Number(x.deltaAmount) || 0 : null, days: Number(x.deltaDays) || 0 })),
        moneyVisible,
      });
    }

    // 通用业务 CRUD
    for (const [resource, def] of Object.entries(RESOURCES)) {
      if (p === `/api/${resource}` && method === 'GET') {
        const denied = this.requireAuth(ctx, resource, 'r');
        if (denied) return denied;
        const rows = this.scoped(resource, ctx.p, query);
        const page = Math.max(1, Number(query.page) || 1);
        const size = Math.min(200, Math.max(1, Number(query.size) || 50));
        return ctx.ok({ items: rows.slice((page - 1) * size, page * size), total: rows.length, page, size }, { columns: def.fields });
      }
      if (p === `/api/${resource}` && method === 'POST') {
        const denied = this.requireAuth(ctx, resource, 'w');
        if (denied) return denied;
        for (const f of def.required) if (!body[f] && body[f] !== 0) return ctx.fail(400, 'MISSING_FIELD', `缺少必填字段 ${f}`);
        if (def.fields.includes('projectId') && ctx.p.role !== 'ADMIN' && !ctx.p.projectIds.includes(body.projectId)) {
          return ctx.fail(403, 'PROJECT_OUT_OF_SCOPE', '只能操作自己参与的项目');
        }
        // 【停组闸门 · 2026-12-11 补】G-05 停组禁登要求「拒绝该组相关写操作」。
        // 在此之前，通用 CRUD 的 POST 只做了 requireAuth + 必填 + 项目范围，
        // **没有停组判断** —— 于是停组期间仍能新建施工进度 / 材料 / 维保等记录
        // （实测 POST /api/progress、POST /api/materials 返回 200 并落库）。
        // 同资源的专用端点（GET 4562/4566、PUT 4595/4604）都已有该判断，
        // 唯独这里漏了，属实现遗漏而非设计取舍。
        //
        // 【为什么放在项目范围检查之后】顺序与专用端点一致：先确认「这个组你有权碰」
        // （PROJECT_OUT_OF_SCOPE），再报「这个组被冻结了」（GROUP_SUSPENDED）。
        // 反过来的话，一个完全无关的组也能探出「它是否被停组」，泄露组状态。
        //
        // 【只对绑 projectId 的资源生效】projects / customers 不带 projectId，
        // 没有「组」的概念，不能拿业务参数去猜一个组来判停组。
        if (def.fields.includes('projectId')) {
          const ref = this.resolveProjectRef(body.projectId);
          if (ref && SuspendGuard.isGroupSuspended(this.d, ref.groupCode)) {
            return ctx.fail(403, 'GROUP_SUSPENDED', '项目组已停组，业务已冻结，请联系项目管理员');
          }
        }
        const row = { id: newId(def.prefix, this.d.counters), ...pick(body, def.fields), createdAt: this.now(), updatedAt: this.now() };
        if (resource === 'messages') {
          row.content = maskSensitive(row.content);
          row.from = ctx.p.userId; row.fromName = ctx.p.name;
        }
        if (resource === 'changes' && !row.status) row.status = '待审批';
        if (resource === 'projects' && !row.status) row.status = 'DRAFT';
        if (resource === 'projects') row.budgetTotal = Number(row.budgetTotal) || 0, row.spent = Number(row.spent) || 0;
        this.d[resource].push(row);
        this.audit(`CREATE_${resource.toUpperCase()}`, ctx.p, row.id, `新增 ${def.required[0]}=${String(body[def.required[0]]).slice(0, 40)}`);
        this.flush();
        return ctx.ok({ item: shapeRecord(resource, row, ctx.p.role) }, { conflictType: null });
      }
      const one = p.match(new RegExp(`^/api/${resource}/([A-Za-z0-9_-]+)$`));
      if (!one) continue;
      const row = this.d[resource].find((x) => x.id === one[1]);
      if (!row) return ctx.fail(404, 'NOT_FOUND', '记录不存在');
      if (ctx.p.role !== 'ADMIN') {
        const allowed = this.visibleProjects(ctx.p);
        const inScope = resource === 'projects' ? allowed.includes(row.id)
          : resource === 'customers' ? this.d.projects.some((x) => allowed.includes(x.id) && x.customerId === row.id)
            : allowed.includes(row.projectId);
        if (!inScope) return ctx.fail(403, 'PROJECT_OUT_OF_SCOPE', '无权访问该记录');
      }
      if (method === 'GET') {
        const denied = this.requireAuth(ctx, resource, 'r');
        if (denied) return denied;
        return ctx.ok({ item: shapeRecord(resource, row, ctx.p.role) });
      }
      if (method === 'PUT') {
        const denied = this.requireAuth(ctx, resource, 'w');
        if (denied) return denied;
        // 【停组闸门 · 2026-12-11 补】改已有记录同样属「该组相关写操作」。
        // 与 POST 同口径：只对有 projectId 的资源、且有归属组时判。
        // 【为什么在这而不是更早】上面已有 PROJECT_OUT_OF_SCOPE 的范围判定，
        // 顺序保持「先范围后冻结」，理由同 POST 处注释。
        if (def.fields.includes('projectId') && row.projectId) {
          const ref = this.resolveProjectRef(row.projectId);
          if (ref && SuspendGuard.isGroupSuspended(this.d, ref.groupCode)) {
            return ctx.fail(403, 'GROUP_SUSPENDED', '项目组已停组，业务已冻结，请联系项目管理员');
          }
        }
        const patch = pick(body, def.fields);
        Object.assign(row, patch, { updatedAt: this.now() });
        if (resource === 'messages') row.content = maskSensitive(row.content);
        this.audit(`UPDATE_${resource.toUpperCase()}`, ctx.p, row.id, `更新字段 ${Object.keys(patch).join(',') || '(空)'}`);
        this.flush();
        return ctx.ok({ item: shapeRecord(resource, row, ctx.p.role) });
      }
      if (method === 'DELETE') {
        const denied = this.requireAuth(ctx, resource, 'd');
        if (denied) return denied;
        // 【停组闸门 · 2026-12-11 补】删除同属写操作。
        // 特别注意：删「进度 / 材料」这类记录会改变冻结组的业务数据快照，
        // 停组期间放开删除等于冻结形同虚设。
        if (def.fields.includes('projectId') && row.projectId) {
          const ref = this.resolveProjectRef(row.projectId);
          if (ref && SuspendGuard.isGroupSuspended(this.d, ref.groupCode)) {
            return ctx.fail(403, 'GROUP_SUSPENDED', '项目组已停组，业务已冻结，请联系项目管理员');
          }
        }
        this.d[resource] = this.d[resource].filter((x) => x.id !== row.id);
        this.audit(`DELETE_${resource.toUpperCase()}`, ctx.p, row.id, '删除记录');
        this.flush();
        return ctx.ok({ deleted: row.id });
      }
    }

    // 项目状态机
    hit = m(/^\/api\/projects\/([A-Za-z0-9_-]+)\/transition$/);
    if (method === 'POST' && hit) {
      if (ctx.p.role !== 'ADMIN') return ctx.fail(403, 'PERMISSION_DENIED', '仅管理员可推进项目状态');
      const proj = this.d.projects.find((x) => x.id === hit[1]);
      if (!proj) return ctx.fail(404, 'NOT_FOUND', '项目不存在');
      const to = String(body.to || '').toUpperCase();
      if (!PROJECT_STATES.includes(to)) return ctx.fail(400, 'INVALID_STATE', '目标状态不合法');
      const allowed = PROJECT_TRANSITIONS[proj.status] || [];
      if (!allowed.includes(to)) return ctx.fail(409, 'INVALID_TRANSITION', `不允许从 ${PROJECT_STATE_LABELS[proj.status]} 迁移到 ${PROJECT_STATE_LABELS[to]}`);
      const from = proj.status;
      proj.status = to; proj.updatedAt = this.now();
      // T-05：封存计时以「组级 flowStates.completedAt」为准，不得依赖 v1 projects.status
      // （90 组仅映射 2 个演示项目状态，据 status 触发会误封存）。此处仅在竣工时
      // 对 legacyProjectId 演示映射补写组级计时；不改变 v1 状态机规则与返回结构。
      if (to === 'COMPLETED') {
        try {
          for (const g of (this.d.groups || [])) {
            if (!g.legacyProjectId || g.legacyProjectId !== proj.id) continue;
            if (!Array.isArray(this.d.flowStates)) this.d.flowStates = [];
            let st = this.d.flowStates.find((x) => x.projectId === g.code);
            if (!st) {
              st = { id: this.newV2Id('flw'), projectId: g.code, currentStage: 'WF_12_START_REPORT_READY', currentOrder: 12, percent: 100, ownerPriceConfirmed: null, quoteConfirmed: false, startReportId: null, completedAt: this.now(), createdAt: this.now(), updatedAt: this.now() };
              this.d.flowStates.push(st);
            } else st.completedAt = this.now();
            // Q-17 / EP-86 兼容：同一处同步写回 groups.completedAt（按 g.code===projectId 定位）
            // 扫描主体仍以 flowStates.completedAt 为首选，groups.completedAt 仅作 fallback
            g.completedAt = this.now();
          }
        } catch { /* 组级计时补写失败不阻断 v1 状态迁移 */ }
      }
      this.audit('PROJECT_TRANSITION', ctx.p, proj.id, `${from} -> ${to}`);
      this.flush();
      return ctx.ok({ item: { ...proj, statusLabel: PROJECT_STATE_LABELS[to] } });
    }

    // 分享管理
    if (p === '/api/shares' && method === 'GET') {
      const rows = ctx.p.role === 'ADMIN' ? this.d.shares : this.d.shares.filter((x) => x.createdBy === ctx.p.userId);
      return ctx.ok({ items: rows, total: rows.length });
    }
    if (p === '/api/shares' && method === 'POST') {
      const proj = this.d.projects.find((x) => x.id === body.projectId);
      if (!proj) return ctx.fail(404, 'NOT_FOUND', '项目不存在');
      if (ctx.p.role !== 'ADMIN' && !ctx.p.projectIds.includes(proj.id)) return ctx.fail(403, 'PROJECT_OUT_OF_SCOPE', '无权分享该项目');
      const scope = ['OVERVIEW', 'PROGRESS'].includes(body.scope) ? body.scope : 'OVERVIEW';
      const hours = Math.min(24 * 30, Math.max(1, Number(body.expiresInHours) || 72));
      const share = {
        id: newId('shr', this.d.counters), token: newToken().slice(0, 22), projectId: proj.id,
        scope, createdBy: ctx.p.userId, createdByName: ctx.p.name,
        createdAt: this.now(), expiresAt: new Date(Date.now() + hours * 3600 * 1000).toISOString(), revoked: false,
      };
      this.d.shares.push(share);
      this.audit('SHARE_CREATE', ctx.p, share.id, `生成只读分享 ${proj.code} / ${scope}`);
      this.flush();
      return ctx.ok({ share, url: `/#/share/${share.token}`, notice: '只读、限时有效，可直接转发；过期或吊销后立即失效' });
    }
    hit = m(/^\/api\/shares\/([A-Za-z0-9_-]+)$/);
    if (method === 'DELETE' && hit) {
      const s = this.d.shares.find((x) => x.id === hit[1]);
      if (!s) return ctx.fail(404, 'NOT_FOUND', '分享不存在');
      if (ctx.p.role !== 'ADMIN' && s.createdBy !== ctx.p.userId) return ctx.fail(403, 'PERMISSION_DENIED', '只能吊销自己创建的分享');
      s.revoked = true; s.revokedAt = this.now();
      this.audit('SHARE_REVOKE', ctx.p, s.id, '吊销只读分享');
      this.flush();
      return ctx.ok({ revoked: s.id });
    }

    // 管理员后台
    if (p.startsWith('/api/admin/') && ctx.p.role !== 'ADMIN') return ctx.fail(403, 'ADMIN_ONLY', '仅管理员可使用后台功能');
    // GET /api/admin/diagnostics —— 受控诊断端点：只读，仅 ADMIN。
    // 【为什么需要它】`this.idempotency` 是进程内 Map，没有任何端点暴露它的状态，
    // 运维无法确认 F4 的容量上限（IDEMPOTENCY_MAX）与「路由端点不录制」在运行中的实例上是否真的生效。
    // 它只回答「现在 Map 里有多少条，上限多少」：不返回键名（键名可能含客户端业务串，泄漏面为零原则），
    // 不改状态、不写 audit（看诊断本身不是一次业务动作，记 audit 会把诊断查看混进审计流）。
    if (p === '/api/admin/diagnostics' && method === 'GET') {
      return ctx.ok({
        idempotency: {
          size: this.idempotency.size,
          max: IDEMPOTENCY_MAX,
          noStorePaths: IDEMPOTENCY_NO_STORE_PATHS.slice(),
        },
        note: '只读快照：idempotency.size 为当前进程幂等缓存条数（上限 IDEMPOTENCY_MAX）',
      });
    }
    if (p === '/api/admin/users' && method === 'GET') {
      return ctx.ok({ items: this.d.users.map(publicUser), total: this.d.users.length, audit: this.d.audit.slice(-30).reverse() });
    }
    hit = m(/^\/api\/admin\/users\/([A-Za-z0-9_-]+)\/review$/);
    if (method === 'POST' && hit) {
      const u = this.d.users.find((x) => x.id === hit[1]);
      if (!u) return ctx.fail(404, 'NOT_FOUND', '用户不存在');
      const status = String(body.status || '').toUpperCase();
      if (!['APPROVED', 'REJECTED'].includes(status)) return ctx.fail(400, 'INVALID_STATUS', '审核结果仅支持 APPROVED / REJECTED');
      if (status === 'APPROVED' && Array.isArray(body.projectIds)) u.projectIds = body.projectIds.filter((x) => this.d.projects.some((p2) => p2.id === x));
      u.status = status; u.reviewedAt = this.now(); u.reviewer = ctx.p.userId;
      this.audit('USER_REVIEW', ctx.p, u.id, `审核 ${u.name} -> ${status}`);
      this.flush();
      return ctx.ok({ user: publicUser(u) });
    }
    hit = m(/^\/api\/admin\/users\/([A-Za-z0-9_-]+)\/suspend$/);
    if (method === 'POST' && hit) {
      // M4：先查 v1 users，再回退 groupAccounts（池账号），与登录端点 X-01 查找逻辑一致。
      // 否则池账号（con001/own001…，数量随角色扩展增长）不在 d.users 里，停用会误报 404「用户不存在」。
      let u = this.d.users.find((x) => x.id === hit[1]);
      let isPool = false;
      if (!u && Array.isArray(this.d.groupAccounts)) {
        u = this.d.groupAccounts.find((x) => x.id === hit[1]);
        isPool = !!u;
      }
      if (!u) return ctx.fail(404, 'NOT_FOUND', '用户不存在');
      if (u.role === 'ADMIN') return ctx.fail(409, 'ADMIN_IMMUTABLE', '内置管理员不可停用');
      u.status = body.suspended === false ? 'APPROVED' : 'SUSPENDED';
      for (const [t, s] of Object.entries(this.d.sessions)) if (s.userId === u.id) delete this.d.sessions[t];
      this.audit('USER_SUSPEND', ctx.p, u.id, `账号状态 -> ${u.status}，会话已回收${isPool ? '（池账号）' : ''}`);
      this.flush();
      return ctx.ok({ user: publicUser(u), source: isPool ? 'pool' : 'users' });
    }
    if (p === '/api/admin/audit' && method === 'GET') {
      // 查询参数：limit（默认 500，上限 AUDIT_PAGE_MAX=500）、action、since
      // 说明：原先固定 slice(-100)，且数据侧只有 500 条总量上限 ——
      // 两者叠加导致「最多只能看到 100 条，且总量 500 就会被挤掉」。
      // 现数据侧改为按时间保留，查询侧放开到单次 500 条。
      const q = ctx.query || {};
      let limit = Number(q.limit);
      if (!Number.isFinite(limit) || limit <= 0) limit = AUDIT_PAGE_MAX;
      limit = Math.min(Math.floor(limit), AUDIT_PAGE_MAX);
      let rows = this.d.audit.slice();
      if (q.action) rows = rows.filter((x) => x.action === String(q.action));
      if (q.since) {
        // q.since 来自外部查询串，时区必须显式锚定（见 anchorIsoUtc 的注释）。
        const sinceMs = Date.parse(anchorIsoUtc(q.since));
        if (Number.isFinite(sinceMs)) rows = rows.filter((x) => Date.parse(x.createdAt) >= sinceMs);
      }
      const matched = rows.length;
      const items = rows.slice(-limit).reverse();
      return ctx.ok({ items, total: this.d.audit.length, matched, limit });
    }
    if (p === '/api/admin/audit/prune' && method === 'POST') {
      // 管理员手动清理过期审计（日常由 audit() 自动执行，这里用于运维兜底）
      const removed = this.pruneAudit(this.now());
      this.audit('AUDIT_PRUNE', ctx.p, 'audit', `手动清理 ${removed} 条过期记录（保留 ${AUDIT_RETENTION_DAYS} 天）`);
      this.flush();
      return ctx.ok({ removed, remain: this.d.audit.length, retentionDays: AUDIT_RETENTION_DAYS });
    }
    if (p === '/api/admin/unlock' && method === 'POST') {
      // 管理员手动解锁：清零失败计数并解除锁定
      const uname = String(body.username || '').trim().toLowerCase();
      let target = this.d.users.find((x) => x.username === uname);
      let src = 'users';
      if (!target && Array.isArray(this.d.groupAccounts)) {
        target = this.d.groupAccounts.find((x) => x.username === uname);
        src = 'pool';
      }
      if (!target) return ctx.fail(404, 'NOT_FOUND', '用户不存在');
      const wasLocked = !!target.loginLockedUntil;
      this.clearLoginFailures(target);
      this.audit('LOGIN_UNLOCKED', ctx.p, target.id,
        `管理员手动解锁（原锁定: ${wasLocked ? target.loginLockedUntil : '无'}）`);
      this.flush();
      return ctx.ok({ username: uname, source: src, wasLocked, unlocked: true });
    }
    if (p === '/api/admin/export' && method === 'GET') return ctx.ok({ snapshot: this.store.snapshot(), exportedAt: this.now() });
    if (p === '/api/admin/import' && method === 'POST') {
      const snap = body.snapshot;
      // 【方案 A：先校验，再替换】2026-12-14
      //
      // 原实现只校验 users / projects 两个键是数组，就立即 this.store.replace(snap)。
      // 而 replace() 是**整份替换 + 立即 flush**，这一步之后数据已经落盘。
      // 后续 rebuildV2() / audit() 若因结构残缺抛错，数据回不来，前端只拿到 500，
      // 会误以为「导入失败，可以重试」。
      //
      // 实测复现（隔离实例，非线上）：
      //   导入 {users:[],projects:[]} → replace 落盘 → rebuildV2 通过
      //   → audit() 在 engine.js:1714 `this.d.audit.push(...)` 抛
      //     TypeError: Cannot read properties of undefined (reading 'push')
      //   → 端点返回 500 INTERNAL_ERROR，但 users 已从 6 变 0。
      //
      // 修法：把「结构是否可用」的判断全部前移到 replace 之前。
      // 判据不是「符合完整 schema」（那会把合法的精简快照也挡掉），
      // 而是「导入后 rebuildV2 + audit 不会崩、且不会形成损坏库」——
      // 即下方 badSnapshots 列举的三类：集合非数组、对象类键非对象、
      // 以及旧库缺失但无法自动补齐的必需数组。
      //
      // 只校验、不改写：不替调用方补默认值（那等于静默改写用户的导入意图）。
      if (!snap || typeof snap !== 'object' || Array.isArray(snap)) {
        return ctx.fail(400, 'INVALID_SNAPSHOT', '导入数据缺少 snapshot 对象');
      }
      if (!Array.isArray(snap.users) || !Array.isArray(snap.projects)) {
        return ctx.fail(400, 'INVALID_SNAPSHOT', '导入数据缺少 users / projects 集合');
      }
      const badSnapshots = [];
      // ① 任何「本该是数组」的集合出现非数组值（含 null / 对象）。
      //    审计集合 audit 尤其关键：audit() 无条件 push，非数组必崩，
      //    且崩在落盘之后 —— 这是本缺陷的原始形态。
      //    ensureV2Collections 只填「缺失的键」，**不会修**「存在但类型错的键」，
      //    所以这里必须自己拦。
      for (const k of REQUIRED_ARRAY_COLLECTIONS) {
        if (snap[k] !== undefined && !Array.isArray(snap[k])) {
          badSnapshots.push(`${k} 必须是数组，实为 ${snap[k] === null ? 'null' : typeof snap[k]}`);
        }
      }
      // ② 老快照完全不带某些必需数组时，ensureV2Collections 会补空数组，
      //    这是允许的（向下兼容）。但 audit / users / projects 三个不能缺失 ——
      //    users/projects 上面已查；audit 缺失会让首次 audit 写入丢历史，
      //    更重要的是「导入一份没有 audit 的快照」通常意味着快照本身不完整。
      if (!Array.isArray(snap.audit)) {
        badSnapshots.push('audit 必须是数组（导入快照须包含审计集合）');
      }
      // ③ 对象类键：rebuildV2 会读 policyFlags，non-object 会走进「重建为空对象」
      //    分支把用户配置静默丢掉；counters / countersV2 参与 ID 自愈，非对象会崩。
      for (const k of REQUIRED_OBJECT_KEYS) {
        if (snap[k] !== undefined && (snap[k] === null || typeof snap[k] !== 'object' || Array.isArray(snap[k]))) {
          badSnapshots.push(`${k} 必须是对象，实为 ${snap[k] === null ? 'null' : Array.isArray(snap[k]) ? 'array' : typeof snap[k]}`);
        }
      }
      // ④ 临期窗口天数与 rebuildV2 的校验同口径：提前拦，避免落盘后才抛。
      const amber = snap.policyFlags && snap.policyFlags.amberWindowDays;
      if (amber !== undefined && (!Number.isFinite(amber) || amber < 0)) {
        badSnapshots.push(`policyFlags.amberWindowDays 必须是 >= 0 的数字，实为 ${JSON.stringify(amber)}`);
      }
      if (badSnapshots.length) {
        // 一次性报全，不让人「修一个、重试、再撞下一个」。
        return ctx.fail(400, 'INVALID_SNAPSHOT', `导入快照结构不可用：${badSnapshots.join('；')}`);
      }
      // 校验全过 —— 从这里开始才是不可回退的写入。
      // __order 的剔除已在 CloudStore.replace() 内部统一处理（见 shared/cloud_store.js），
      // 此处直接传原始快照即可，无需在调用方重复实现，避免多处维护。
      this.store.replace(snap);
      this.d = this.store.data;
      // EP-83 / X-02：导入后必须重新合并 v2 集合并重建索引（不改变 v1 返回值）
      this.rebuildV2();
      this.audit('DATA_IMPORT', ctx.p, '-', `导入 ${snap.users.length} 用户 / ${snap.projects.length} 项目`);
      this.flush();
      return ctx.ok({ imported: true, users: this.d.users.length, projects: this.d.projects.length });
    }
    if (p === '/api/admin/reset' && method === 'POST') {
      if (body.confirm !== 'RESET') return ctx.fail(400, 'CONFIRM_REQUIRED', '重置需携带 confirm=RESET，且会清空全部业务数据');
      this.d = this.store.reset();
      // EP-84 / X-02：重置后必须重新合并 v2 集合（90 组等须恢复）并重建索引
      this.rebuildV2();
      this.flush();
      this.idempotency.clear();
      return ctx.ok({ reset: true, users: this.d.users.length, projects: this.d.projects.length });
    }
    if (p === '/api/admin/audit-toggle' && method === 'POST') {
      this.d.auditAvailable = body.available !== false;
      this.flush();
      return ctx.ok({ auditAvailable: this.d.auditAvailable });
    }

    // X-03 ④：末尾 routeFlow 委派（兜底；flow 端点已在 routeV2 前置匹配并 return）
    const flowResult = routeFlow(this, ctx);
    if (flowResult) return flowResult;

    return ctx.fail(404, 'NOT_FOUND', `未匹配的接口 ${method} ${p}`);
  }
}

function planPercent(node, nowIso) {
  // planStart / planEnd 是纯日期 'YYYY-MM-DD'。补 'T00:00:00Z' 显式锚到 UTC 午夜：
  // ES 规范确实规定纯日期按 UTC 解析，所以原先不冲突；但那是**依赖默认行为**——
  // 一旦有人把字段改成带时刻（'2026-12-06 08:00'），无后缀会按本地时区解析，
  // 进度百分比会静默偏移且很难发现。显式写出来，意图也就不靠记忆传递。
  const start = Date.parse(`${dateOnly(node.planStart)}T00:00:00Z`);
  const end = Date.parse(`${dateOnly(node.planEnd)}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return Number(node.percent) || 0;
  const now = Date.parse(nowIso);
  if (now <= start) return 0;
  if (now >= end) return 100;
  return Math.round(((now - start) / (end - start)) * 100);
}
