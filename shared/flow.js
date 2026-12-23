/**
 * shared/flow.js · v2 领域层
 * 职责：12 子状态机(WF_01~WF_12) + 硬门禁 C1~C8、报价/合同/结算/计划/开工、
 *       每日归档、竣工三个月封存顺序事务、可插拔 BackupAdapter。
 *
 * 硬约束：禁止 import ./engine.js（避免循环依赖）。所有数据经由 engine 参数传入，
 *       本模块不持有引擎状态。仅从 ./auth.js 读取常量/纯函数（namespace 容错，
 *       data-engineer 并行未收敛时用本地兜底，落盘后自动优先真实导出）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// D-S4：封存包完整性摘要用 SHA-256 —— Node 内置 crypto，不引第三方依赖，
// 也不触碰本文件「禁止 import ./engine.js」的循环依赖红线（内置模块不是模块耦合）。
import { createHash } from 'node:crypto';
import * as Auth from './auth.js';
// 三清单键真源（2026-12-23 合并）：原本文件内的 `const LIST_KEYS` 本地声明已删
const LIST_KEYS = Auth.LIST_KEYS;
// 窗口准入映射（M2）：window_acl 是零依赖的纯常量模块，不 import engine，
// 引入它不破坏本文件「禁止 import ./engine.js」的循环依赖约束。
import { windowOf, windowForArchiveType } from './window_acl.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const ARCHIVE_DIR = path.resolve(ROOT, 'archive');
export const FILES_DIR = path.join(ARCHIVE_DIR, 'files');
export const DAILY_DIR = path.join(ARCHIVE_DIR, 'daily');
export const SEALED_DIR = path.join(ARCHIVE_DIR, 'sealed');
export const BACKUPS_DIR = path.resolve(ROOT, 'backups');
export const CLOUD_SIM_DIR = path.join(BACKUPS_DIR, 'cloud-sim');
export const BACKUP_INDEX_FILE = path.join(BACKUPS_DIR, 'backup-index.jsonl');

const mask = (t) => (typeof Auth.maskSensitive === 'function' ? Auth.maskSensitive(t) : String(t ?? ''));
const labels = Auth.ROLE_LABELS || {
  ADMIN: '平台管理员', OWNER: '业主', DESIGN: '设计', SUPERVISOR: '监理', SUPPLIER: '材料供应商', CONTRACTOR: '施工劳务员',
};
export const PROJECT_TRANSITIONS = Auth.PROJECT_TRANSITIONS || {
  DRAFT: ['ACTIVE'], ACTIVE: ['COMPLETED'], COMPLETED: ['WARRANTY', 'ACTIVE'], WARRANTY: ['CLOSED'], CLOSED: [],
};

const safeName = (s) => String(s ?? '').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 120);
const ensureDir = (dir) => { fs.mkdirSync(dir, { recursive: true }); return dir; };

// ---------------------------------------------------------------------------
// 常量：全部直接取 auth.js 的 v2 导出
//
// 【2026-12-11 删掉了原来 400+ 行的 FALLBACK_* 兜底】
//
// 原先的写法是「优先 Auth.X，取不到就用本文件抄录的一份兜底」。
// 但那个兜底**永远不会生效**，原因是取值条件对它恒为真：
//
//   · 对象映射（ARCHIVE_LABELS / ARCHIVE_MATRIX / ARCHIVE_WRITE_ROLES）
//     条件 `Auth.X && typeof Auth.X === 'object'` —— auth.js 里这些是常驻导出，
//     且值是对象，条件恒真 → 永远走主源。
//   · 数组类（ARCHIVE_TYPES / FLOW_MAIN_STEPS / ...）
//     条件 `Array.isArray(v) && v.length` —— auth.js 里这些数组长度分别是
//     9 / 10 / 12 / 8 / 9 / 6 / 5 / 4 / 4，全部非空 → 永远走主源。
//
// 已实测 12 项逐一确认（2026-12-11），并记录在
// docs/变更说明_M3体检补强_20261210.md §4.4 与
// scripts/check_same_defs_20261207.mjs 的「为什么不比对主源 vs 兜底」段。
//
// 【为什么删掉而不是留着】
//   1. 读者看到兜底会以为它有用，实际改了零运行时效果 —— 最糟的维护陷阱。
//   2. 那份兜底内部本身就不一致：FALLBACK_WRITE_ROLES 比主源少 4 处 AI_DOC；
//      FALLBACK_ARCHIVE_MATRIX 形状与主源完全不同（主源 [type][role]，
//      兜底 [role]=[type]），**一旦启用必然崩**。留着等于埋了个假逃生梯。
//   3. 400+ 行让 merge 冲突面变大，而价值为零。
//
// 【删掉之后的行为】与删之前**逐字节等价**：导出名一个没改、取值来源一个没变
// （本来就走主源）。engine.js 仍照常从本文件 import 那 9 个常量。
//
// 【如果将来真要支持降级】不要恢复这种「抄一份常量」的兜底 ——
// auth.js 缺失时正确的做法是**启动即失败**（常量错一份比启动失败危险得多）。
// ---------------------------------------------------------------------------
export const ARCHIVE_TYPES = Auth.ARCHIVE_TYPES;
export const ARCHIVE_LABELS = Auth.ARCHIVE_LABELS;
export const ARCHIVE_MATRIX = Auth.ARCHIVE_MATRIX;
export const ARCHIVE_WRITE_ROLES = Auth.ARCHIVE_WRITE_ROLES;
export const MAIN_STEPS = Auth.FLOW_MAIN_STEPS;
export const SUB_STAGES = Auth.FLOW_SUB_STAGES;
export const GUARDS = Auth.FLOW_GUARDS;
export const ROLE_ENTRIES = Auth.ROLE_ENTRIES;
export const NOTIFICATION_TYPES = Auth.NOTIFICATION_TYPES;
export const ATTACHMENT_CATEGORIES = Auth.ATTACHMENT_CATEGORIES;
export const PLAN_KINDS = Auth.PLAN_KINDS;
export const CONTRACT_TYPES = Auth.CONTRACT_TYPES;
export const BACKUP_PROVIDER = Auth.BACKUP_PROVIDER || 'local-sim';

export function canArchive(role, type) {
  if (typeof Auth.canArchive === 'function') return Auth.canArchive(role, type);
  if (role === 'ADMIN') return ARCHIVE_TYPES.includes(type);
  return (ARCHIVE_MATRIX[role] || []).includes(type);
}
export function visibleArchiveTypes(role) {
  if (typeof Auth.visibleArchiveTypes === 'function') return Auth.visibleArchiveTypes(role);
  return role === 'ADMIN' ? ARCHIVE_TYPES.slice() : (ARCHIVE_MATRIX[role] || []).slice();
}
export function canWriteArchive(role, type) {
  if (typeof Auth.canWriteArchive === 'function') return Auth.canWriteArchive(role, type);
  return canArchive(role, type) && (ARCHIVE_WRITE_ROLES[type] || []).includes(role);
}
export const archiveLabel = (type) => ARCHIVE_LABELS[type] || type;
const stageByKey = (key) => SUB_STAGES.find((s) => s.key === key) || null;
const stageByOrder = (n) => SUB_STAGES.find((s) => s.order === n) || null;

// ---------------------------------------------------------------------------
// BackupAdapter（A-06 / D-07）：本地真实落盘，绝不虚构已上云
// ---------------------------------------------------------------------------
class LocalBackupAdapter {
  constructor() { this.name = 'local-sim'; this.configured = false; }

  put(key, payload, meta = {}) {
    const at = new Date().toISOString();
    const rawKey = String(key || 'backup');
    const day = at.slice(0, 10);
    const fileName = safeName(rawKey).replace(/\.json$/i, '') + '.json';
    const fileKey = `${day}/${fileName}`;
    const result = { provider: 'local-sim', configured: false, key: rawKey, at, ok: false, uploadedToCloud: false };
    try {
      ensureDir(path.join(CLOUD_SIM_DIR, day));
      const target = path.join(CLOUD_SIM_DIR, day, fileName);
      const body = JSON.stringify({ key: rawKey, at, provider: 'local-sim', uploadedToCloud: false, meta, payload }, null, 2);
      fs.writeFileSync(target, body, 'utf8');
      // 二次校验：真实落盘且可回读
      const check = JSON.parse(fs.readFileSync(target, 'utf8'));
      if (!check || check.key !== rawKey) throw new Error('backup readback mismatch');
      ensureDir(BACKUPS_DIR);
      fs.appendFileSync(BACKUP_INDEX_FILE, JSON.stringify({
        at, provider: 'local-sim', key: fileKey, ok: true, uploadedToCloud: false,
        trigger: meta.trigger || 'UNKNOWN', payloadBytes: Buffer.byteLength(body, 'utf8'),
      }) + '\n', 'utf8');
      result.ok = true;
      result.fileKey = fileKey;
      result.bytes = Buffer.byteLength(body, 'utf8');
    } catch (e) {
      // 备份失败不阻断主写入；写失败留痕
      try {
        ensureDir(BACKUPS_DIR);
        fs.appendFileSync(BACKUP_INDEX_FILE, JSON.stringify({
          at, provider: 'local-sim', key: fileKey, ok: false, uploadedToCloud: false,
          trigger: meta.trigger || 'UNKNOWN', error: String(e && e.message || e),
        }) + '\n', 'utf8');
      } catch { /* ignore */ }
      result.ok = false;
      result.error = String(e && e.message || e);
    }
    return result;
  }
}

let _adapter = null;
export function getBackupAdapter() {
  if (!_adapter) _adapter = new LocalBackupAdapter();
  return _adapter;
}
export const BACKUP_CONFIG_KEYS = ['BACKUP_ADAPTER', 'BACKUP_BUCKET', 'BACKUP_REGION', 'BACKUP_ENDPOINT'];
export function backupStatus(d) {
  const jobs = (d && Array.isArray(d.backupJobs)) ? d.backupJobs : [];
  const last = jobs.length ? jobs[jobs.length - 1] : null;
  return {
    provider: 'local-sim', configured: false, uploadedToCloud: false,
    lastBackupAt: last ? last.at : null, lastKey: last ? last.key : null,
    pendingCount: jobs.filter((j) => j && j.ok === false).length,
    totalJobs: jobs.length,
    note: '未配置真实对象存储凭证，本期未真实上云；本地归档目录已真实落盘',
    configKeys: BACKUP_CONFIG_KEYS,
    config: {
      BACKUP_ADAPTER: process.env.BACKUP_ADAPTER || 'local-sim',
      BACKUP_BUCKET: process.env.BACKUP_BUCKET || '', BACKUP_REGION: process.env.BACKUP_REGION || '',
      BACKUP_ENDPOINT: process.env.BACKUP_ENDPOINT || '',
    },
  };
}

// ---------------------------------------------------------------------------
// 每日归档（F-13 / AC-07）：按 projectId + date 分类，真实落盘 + 备份留痕
// ---------------------------------------------------------------------------
export function recordDaily(engine, ctx, spec = {}) {
  const d = engine.d;
  const projectId = String(spec.projectId || '');
  if (!projectId) return { archive: null, backup: null, skipped: 'NO_PROJECT' };
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(spec.date || '')) ? String(spec.date) : String(engine.now()).slice(0, 10);
  const texts = Array.isArray(spec.texts) ? spec.texts.map((t) => ({
    content: mask(typeof t === 'string' ? t : (t && t.content) || ''), at: (t && t.at) || engine.now(),
  })) : [];
  const photoFileIds = Array.isArray(spec.photoFileIds) ? spec.photoFileIds.map(String) : [];
  if (!texts.length && !photoFileIds.length && !spec.note) return { archive: null, backup: null, skipped: 'EMPTY' };

  const key = `${projectId}|${date}`;
  let day = (d.dailyArchives || []).find((x) => x.projectId === projectId && x.date === date);
  const isNew = !day;
  if (isNew) {
    day = {
      id: engine.newV2Id('day'), projectId, date,
      texts: [], photoFileIds: [], textCount: 0, photoCount: 0,
      diskKey: `${safeName(projectId)}/${date}`, backupRef: null, createdAt: engine.now(), traceId: ctx.traceId,
    };
    if (!Array.isArray(d.dailyArchives)) d.dailyArchives = [];
    d.dailyArchives.push(day);
  }
  // 幂等合并：同日多次写入追加，不重复计数
  const seenP = new Set(day.photoFileIds.map(String));
  for (const t of texts) day.texts.push(t);
  for (const f of photoFileIds) if (!seenP.has(f)) { day.photoFileIds.push(f); seenP.add(f); }
  day.textCount = day.texts.length; day.photoCount = day.photoFileIds.length; day.updatedAt = engine.now();

  // 真实落盘：archive/daily/<projectId>/<yyyy-mm-dd>/
  const photos = day.photoFileIds.map((fid) => {
    const att = (d.attachments || []).find((a) => a.id === fid);
    return att ? { fileId: fid, fileName: att.fileName, mime: att.mime, size: att.size, diskKey: att.diskKey, category: att.category } : { fileId: fid };
  });
  let diskOk = false;
  try {
    const dir = ensureDir(path.join(DAILY_DIR, safeName(projectId), date));
    fs.writeFileSync(path.join(dir, 'texts.json'), JSON.stringify(day.texts, null, 2), 'utf8');
    fs.writeFileSync(path.join(dir, 'photos.json'), JSON.stringify(photos, null, 2), 'utf8');
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      id: day.id, projectId, date, textCount: day.textCount, photoCount: day.photoCount,
      note: mask(spec.note || ''), generatedAt: engine.now(), provider: 'local-sim', uploadedToCloud: false,
    }, null, 2), 'utf8');
    diskOk = true;
  } catch (e) {
    day.diskWriteError = String(e && e.message || e);
  }

  // 备份适配层调用（失败不阻断主写入）+ backupJobs 留痕
  const backup = getBackupAdapter().put(`${date}/${projectId}/${day.id}.json`, {
    projectId, date, textCount: day.textCount, photoCount: day.photoCount, texts: day.texts, photos,
  }, { trigger: spec.trigger || 'DAILY', projectId, date });
  day.backupRef = backup.key; day.backupOk = backup.ok; day.diskOk = diskOk;
  if (!Array.isArray(d.backupJobs)) d.backupJobs = [];
  d.backupJobs.push({
    id: engine.newV2Id('bkp'), at: backup.at, provider: 'local-sim', key: backup.key,
    ok: backup.ok, trigger: spec.trigger || 'DAILY', payloadBytes: backup.bytes || 0, traceId: ctx.traceId,
  });
  if (typeof engine.audit === 'function') {
    engine.audit('DAILY_ARCHIVE', ctx.p || null, projectId,
      `${date} 文字${texts.length}/照片${photoFileIds.length} 落盘${diskOk ? '成功' : '失败'} 备份${backup.ok ? '成功' : '失败'}`);
  }
  engine.flush();
  return {
    archive: { id: day.id, projectId, date, textCount: day.textCount, photoCount: day.photoCount, diskOk, backupOk: backup.ok },
    backup: { provider: 'local-sim', uploadedToCloud: false, key: backup.key, at: backup.at, ok: backup.ok },
    created: isNew,
  };
}

// ---------------------------------------------------------------------------
// 封存（A7 / D-07 / AC-08 / T-05）：组级 flowStates.completedAt 计时；顺序事务
// ---------------------------------------------------------------------------
/**
 * 时间戳 + N 个月（返回 ISO 时间戳）。
 *
 * 【为什么不能用 dt.setMonth(dt.getMonth() + months)】那是**本地时区**的 getter/setter。
 * 实测同一输入在不同容器时区下给出不同结果：
 *     monthsAfter('2026-08-31T16:30:00.000Z', 3)
 *       TZ=Asia/Shanghai → 2026-11-30T16:30:00.000Z
 *       TZ=UTC           → 2026-12-01T16:30:00.000Z   ← 差一天
 * 东八区下 16:30Z 已经是次日 00:30，「+3 月」作用在了「次日」上。
 * 而这个值决定**封存资格**（竣工满 3 个月才能封存）——同一份数据在不同部署下
 * 得出不同答案，是不可接受的。
 *
 * 改为全程 UTC：用 getUTC* / setUTC*，只对「月」做加法，日按目标月末夹取
 * （与 engine.js 的 addYears 同一手法，避免 1-31 + 1 月落到 3 月）。
 */
export function monthsAfter(iso, months = 3) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const src = new Date(t);
  const day = src.getUTCDate();
  const m = Math.trunc(Number(months) || 0);
  // 先落到目标月的 1 号，再取该月最后一天，把日夹到不超过月末
  const dt = new Date(Date.UTC(src.getUTCFullYear(), src.getUTCMonth() + m, 1,
    src.getUTCHours(), src.getUTCMinutes(), src.getUTCSeconds(), src.getUTCMilliseconds()));
  const lastDay = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
  dt.setUTCDate(Math.min(day, lastDay));
  return dt.toISOString();
}
export function getCompletedAt(engine, projectId) {
  const d = engine.d;
  // D-10：groups.completedAt 为组级计时唯一真值源（EP-86 双写主落点）
  const g = (d.groups || []).find((x) => x.code === projectId || x.id === projectId || x.projectId === projectId);
  if (g && g.completedAt) return g.completedAt;
  // fallback：flowStates.completedAt / projectCompletedAt（兼容落点，仅在组无 completedAt 时生效）
  const st = (d.flowStates || []).find((x) => x.projectId === projectId);
  if (st && (st.completedAt || st.projectCompletedAt)) return st.completedAt || st.projectCompletedAt;
  // 兼容：groups.legacyProjectId 对应的 v1 project 上若显式带 completedAt 字段（不读 status）
  if (g && g.legacyProjectId) {
    const pr = (d.projects || []).find((x) => x.id === g.legacyProjectId);
    if (pr && pr.completedAt) return pr.completedAt;
  }
  return null;
}
export function sealEligibility(engine, projectId, nowIso) {
  const now = nowIso || engine.now();
  const sealed = (engine.d.sealedPackages || []).some((s) => s.projectId === projectId);
  if (sealed) return { eligible: false, reason: 'SEAL_ALREADY_DONE', completedAt: null, eligibleAt: null };
  const completedAt = getCompletedAt(engine, projectId);
  if (!completedAt) return { eligible: false, reason: 'NO_COMPLETED_AT', completedAt: null, eligibleAt: null };
  const eligibleAt = monthsAfter(completedAt, 3);
  // completedAt 存在但格式非法时 monthsAfter 返回 null。此时不能落到下面的三元：
  // 那会得出 eligible:false 配 reason:'ELIGIBLE' 的自相矛盾结果，dry-run 与报错文案
  // 都会把「具备封存资格」念给用户听。单独给一个准确的原因。
  if (!eligibleAt) return { eligible: false, reason: 'INVALID_COMPLETED_AT', completedAt, eligibleAt: null };
  return { eligible: !!eligibleAt && Date.parse(now) >= Date.parse(eligibleAt), reason: eligibleAt && Date.parse(now) < Date.parse(eligibleAt) ? 'NOT_YET_3_MONTHS' : 'ELIGIBLE', completedAt, eligibleAt };
}
export function scanSealCandidates(d, now) {
  const nowIso = typeof now === 'string' ? now : (now instanceof Date ? now.toISOString() : new Date().toISOString());
  const sealed = new Set((Array.isArray(d.sealedPackages) ? d.sealedPackages : []).map((s) => s.projectId));
  // D-10：扫描主体为 90 条 groups（N-02）；g.completedAt 为主判据（唯一真值源）
  const stateAt = new Map();
  for (const s of (Array.isArray(d.flowStates) ? d.flowStates : [])) {
    if (s && s.projectId) stateAt.set(String(s.projectId), s.completedAt || s.projectCompletedAt || null);
  }
  const out = [];
  for (const g of (Array.isArray(d.groups) ? d.groups : [])) {
    if (!g) continue;
    const pid = String(g.code || g.projectId || g.id || '');
    if (!pid || sealed.has(pid)) continue;
    // 主判据 groups.completedAt；flowStates.completedAt 仅在组无 completedAt 时 fallback（D-10）
    const at = g.completedAt || stateAt.get(pid) || null;
    if (!at) continue;
    const e = monthsAfter(at, 3);
    if (e && Date.parse(nowIso) >= Date.parse(e)) out.push(pid);
  }
  // 去重、稳定排序
  return [...new Set(out)].sort();
}

/**
 * 封存（进包 + 清空原库）的集合清单。**全库只此一份**：buildManifest、
 * clearProjectCollections、engine.wouldClearCounts 都从这一个常量取，
 * 避免「清单两处实现 → 一边漏了一边没漏」。
 *
 * 【D-S4 补 4 个集合】budgetBooks / budgetWindows / changes / warranty 此前不在清单里，
 * 后果是封存时它们**既不进包、也不清空**：组状态已是「已归档」，资料却原地躺在业务库里。
 * 这四者的归属字段口径与前面 11 个集合不一致，见 projectKeysOf 的说明。
 */
export const SEAL_COLLECTIONS = [
  'archives', 'attachments', 'dailyArchives', 'directMessages', 'notifications', 'calls',
  'serviceChats', 'quotes', 'contracts', 'plans', 'flowSteps',
  'budgetBooks', 'budgetWindows', 'changes', 'warranty',
];

/**
 * 某项目组的「归属键集合」：把各集合的行归到同一组的唯一口径。
 *
 * 【为什么不能只比 projectId】历史上有三种口径并存，只比 projectId 必漏：
 *  ① v2 集合：projectId = 'PG-028'（组 code）—— archives / quotes / flowSteps / …
 *  ② budgetWindows / budgetBooks：**没有 projectId**，只有 groupCode = 'PG-028'
 *     （见 shared/budget_window.js 的窗口实例与 engine 的预算书落库）；
 *  ③ v1 遗留集合：changes / warranty 的 projectId = 'prj-001'，组 code 靠
 *     groups[].legacyProjectId 映射（engine.legacyProjectIdOf 的同一份映射）。
 * 所以要把 [组 code, legacyProjectId] 一起作为归属键，再让行按
 * projectId / projectCode / groupCode 三字段任一命中来匹配。
 * 这两类键在组内唯一（一个 legacyProjectId 只属于一个组），取并集不会串组。
 *
 * @param {object} d 全量数据文档
 * @param {string} projectId 组 code（如 'PG-028'）
 * @returns {Set<string>} 归属键集合；projectId 为空时返回空集合（不匹配任何行）
 */
function projectKeysOf(d, projectId) {
  const keys = new Set();
  const pid = String(projectId ?? '');
  if (!pid) return keys;
  keys.add(pid);
  for (const g of (Array.isArray(d.groups) ? d.groups : [])) {
    if (!g) continue;
    if (String(g.code || '') !== pid && String(g.id || '') !== pid) continue;
    if (g.code) keys.add(String(g.code));
    if (g.legacyProjectId) keys.add(String(g.legacyProjectId));
  }
  return keys;
}

/** 一行是否属于这些归属键（projectId / projectCode / groupCode 任一命中即算）。 */
function belongsToProject(x, keys) {
  if (!x || typeof x !== 'object' || !keys.size) return false;
  return keys.has(String(x.projectId ?? ''))
    || keys.has(String(x.projectCode ?? ''))
    || keys.has(String(x.groupCode ?? ''));
}

/**
 * 某集合里属于该项目组的行。
 * 封存进包与封存清空**共用这一个判定** —— 否则会出现「进包的不清、清的不进包」的半吊子包。
 *
 * @param {object} d 全量数据文档
 * @param {string} projectId 组 code
 * @param {string} name 集合名
 * @returns {Array} 命中的行（集合不存在时返回空数组）
 */
export function sealRowsOf(d, projectId, name) {
  const rows = Array.isArray(d[name]) ? d[name] : [];
  const keys = projectKeysOf(d, projectId);
  return rows.filter((x) => belongsToProject(x, keys));
}

/**
 * 封存将清空的条数（dry-run 预览用，只读不写）。
 * engine.wouldClearCounts 直接委托到这里，保证「预览说会清」与「实际清了」永远同一口径。
 *
 * @param {object} d 全量数据文档
 * @param {string} projectId 组 code
 * @returns {Record<string, number>} 每个封存集合的待清条数
 */
export function sealClearCounts(d, projectId) {
  return Object.fromEntries(SEAL_COLLECTIONS.map((c) => [c, sealRowsOf(d, projectId, c).length]));
}

/**
 * SHA-256 十六进制摘要（按 utf8 取字节）。封存包完整性基线，也是落盘回读复算的判据。
 *
 * @param {string} text 待摘要文本（封存包用的是**落盘前的最终字节串**）
 * @returns {string} 64 位十六进制摘要
 */
export function sha256Hex(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

function buildManifest(engine, projectId) {
  const d = engine.d;
  // 归属判定统一走 sealRowsOf（三种 projectId 口径并存，见 projectKeysOf）
  const of = (name) => sealRowsOf(d, projectId, name);
  const archives = of('archives');
  const typeCounts = {};
  for (const t of ARCHIVE_TYPES) typeCounts[t] = archives.filter((a) => a.type === t).length;
  return {
    schema: 'SEALED_PACKAGE_V1', projectId, generatedAt: engine.now(), appendOnly: true,
    provider: 'local-sim', uploadedToCloud: false,
    types: ARCHIVE_TYPES.slice(), typeCounts,
    itemCount: SEAL_COLLECTIONS.reduce((n, c) => n + of(c).length, 0),
    collections: Object.fromEntries(SEAL_COLLECTIONS.map((c) => [c, of(c)])),
    flowStates: of('flowStates'),
    sealedIndexHint: '本包仅可由 /api/archive/index 与审计端点检索；普通业务端点不可读',
  };
}

/**
 * 写封存包并做「落盘后可复算」的完整性校验。
 *
 * 【哈希方案的取舍（D-S4）】sha256 覆盖**落盘的最终字节**，并**不写进 manifest 自身**：
 *   · 写进 manifest 必然自相矛盾 —— 哈希覆盖自己是不可能的，要么算完再改内容
 *     （摘要对不上字节），要么先删字段再算（那摘要就不是这份文件的摘要了）；
 *   · 现状是「body 定稿 → 取摘要 → 原样落盘」，文件字节与摘要 1:1 对应：
 *     谁在磁盘上改了 manifest.json 一个字节，`sha256(文件) !== seal.sha256` 立刻成立。
 *   摘要落在 sealedPackages 索引（store 内的封存记录）与接口回执里，
 *   即「基线在库里、包在磁盘上」，与备份/校验单的常规做法一致。
 *
 * @param {object} engine 引擎（仅用于时钟等无副作用访问）
 * @param {string} projectId 组 code
 * @param {string} sealId 封存号
 * @param {object} manifest buildManifest 的产物（**不含** sealId，此处并入后定稿）
 * @returns {{manifestKey: string, packageBytes: number, sha256: string}}
 */
function writeSealedPackage(engine, projectId, sealId, manifest) {
  const dir = ensureDir(path.join(SEALED_DIR, safeName(projectId), safeName(sealId)));
  const manifestPath = path.join(dir, 'manifest.json');
  // 内容定稿（含 sealId）后才取摘要：body 就是落盘的最终字节，之后不再改一个字符
  const body = JSON.stringify({ ...manifest, sealId }, null, 2);
  const sha256 = sha256Hex(body);
  fs.writeFileSync(manifestPath, body, 'utf8');
  // 校验成功（回读 + 可解析 + 关键字段一致 + 摘要复算一致）后才允许继续清空
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const check = JSON.parse(raw);
  if (!check || check.projectId !== projectId || check.sealId !== sealId || !Number.isFinite(check.itemCount)) {
    throw Object.assign(new Error('封存包回读校验失败'), { code: 'SEAL_WRITE_FAILED' });
  }
  // 回读字节复算摘要：不一致说明写坏了（落盘内容 ≠ 写入内容），必须中止，绝不继续清空原资料
  if (sha256Hex(raw) !== sha256) {
    throw Object.assign(new Error('封存包摘要复算不一致：落盘字节与写入内容不符'), { code: 'SEAL_WRITE_FAILED' });
  }
  return {
    manifestKey: `${safeName(projectId)}/${safeName(sealId)}/manifest.json`,
    packageBytes: Buffer.byteLength(raw, 'utf8'),
    sha256,
  };
}
function clearProjectCollections(d, projectId) {
  const cleared = {};
  // 归属键在清空过程中不变：groups 不在 SEAL_COLLECTIONS 里，不会被本循环改动
  const keys = projectKeysOf(d, projectId);
  for (const c of SEAL_COLLECTIONS) {
    if (!Array.isArray(d[c])) continue;
    const before = d[c].length;
    // 与 buildManifest 同一个判定（belongsToProject）：进包多少就清多少
    d[c] = d[c].filter((x) => !belongsToProject(x, keys));
    cleared[c] = before - d[c].length;
  }
  return cleared;
}

/**
 * 封存顺序事务（严格）：
 *  ① 资格 + 二次确认  ② 写 append-only 封存包并回读校验  ③ engine.flush()
 *  ④ 写审计（失败即 422，且绝不执行清空）⑤ 再 flush  ⑥ 清空原业务资料集合
 *  ⑦ 写封存索引 + flush  ⑧ 备份适配层调用
 * 任一步异常立即中止且不清空原资料。
 */
export function sealProject(engine, ctx, projectId, opts = {}) {
  const p = ctx.p;
  if (!p || p.role !== 'ADMIN') return ctx.fail(403, 'ADMIN_ONLY', '仅管理员可执行封存作业');
  if (opts.confirm !== 'SEAL') return ctx.fail(400, 'CONFIRM_REQUIRED', '封存需携带 confirm=SEAL 二次确认');
  const eligible = sealEligibility(engine, projectId, engine.now());
  if (eligible.reason === 'SEAL_ALREADY_DONE') return ctx.fail(409, 'SEAL_ALREADY_DONE', '该项目已封存');
  if (!eligible.eligible) return ctx.fail(409, 'SEAL_NOT_ELIGIBLE', `不满足封存资格：${eligible.reason}`);

  const d = engine.d;
  if (!Array.isArray(d.sealedPackages)) d.sealedPackages = [];
  const sealId = engine.newV2Id('seal');
  const manifest = buildManifest(engine, projectId);

  // ② 先写封存包（append-only）并回读校验；失败直接返回，绝不触碰原资料
  let pkg;
  try {
    pkg = writeSealedPackage(engine, projectId, sealId, manifest);
  } catch (e) {
    return ctx.fail(500, 'SEAL_WRITE_FAILED', `封存包写入/校验失败，原资料未被清空：${e && e.message ? e.message : '未知错误'}`);
  }
  // ③ 落包后先持久化一次
  engine.flush();

  // ④ 写审计（auditAvailable===false 时抛 AUDIT_WRITE_FAILED → 上层 422，清空不执行）
  let auditId = null;
  try {
    engine.audit('ARCHIVE_SEAL', p, projectId, `封存包已生成 ${sealId} / ${pkg.packageBytes} 字节 / sha256=${pkg.sha256}`);
    auditId = (d.audit && d.audit.length) ? d.audit[d.audit.length - 1].id : null;
  } catch (e) {
    return ctx.fail(422, 'AUDIT_WRITE_FAILED', '审计写入失败（fail-closed），封存中止，原资料未被清空');
  }
  // ⑤ 审计成功后再 flush
  engine.flush();

  // ⑥ 清空该项目原业务资料集合（保留 groups / flowStates / audit / sealedPackages）
  const cleared = clearProjectCollections(d, projectId);
  // ⑦ 写封存索引 + flush
  const seal = {
    id: sealId, projectId, projectCode: projectId, sealedAt: engine.now(),
    completedAt: eligible.completedAt, eligibleAt: eligible.eligibleAt,
    manifestKey: pkg.manifestKey, packageBytes: pkg.packageBytes, sha256: pkg.sha256,
    itemCount: manifest.itemCount, types: ARCHIVE_TYPES.slice(), typeCounts: manifest.typeCounts,
    backupRef: null, auditTrail: [auditId].filter(Boolean), clearedCounts: cleared, traceId: ctx.traceId,
  };
  d.sealedPackages.push(seal);
  // EP-86 组级封存状态回写：groups 为 v2 键，不属于 L0 冻结 12 键；
  // 与封存索引同一次 flush 持久化，供 EP-13/14 下发 sealedAt / sealedPackageId
  const grp = (d.groups || []).find((x) => x.code === projectId || x.id === projectId);
  if (grp) {
    grp.sealedAt = seal.sealedAt;
    grp.sealedPackageId = sealId;
    grp.groupStatus = grp.groupStatus || 'CLOSED';
  }
  engine.flush();
  // ⑧ 备份适配层（失败不阻断，仅留痕）
  const backup = getBackupAdapter().put(`${projectId}/${sealId}/manifest.json`, {
    sealId, projectId, manifestKey: pkg.manifestKey, itemCount: manifest.itemCount, types: seal.types,
  }, { trigger: 'SEAL', projectId });
  seal.backupRef = backup.key; seal.backupOk = backup.ok;
  if (!Array.isArray(d.backupJobs)) d.backupJobs = [];
  d.backupJobs.push({ id: engine.newV2Id('bkp'), at: backup.at, provider: 'local-sim', key: backup.key, ok: backup.ok, trigger: 'SEAL', payloadBytes: backup.bytes || 0, traceId: ctx.traceId });
  engine.flush();
  if (typeof engine.buildRuntimeIndex === 'function') engine.buildRuntimeIndex();

  return ctx.ok({
    seal: { id: sealId, projectId, sealedAt: seal.sealedAt, manifestKey: pkg.manifestKey, packageBytes: pkg.packageBytes, sha256: pkg.sha256, itemCount: manifest.itemCount, types: seal.types },
    backup: { provider: 'local-sim', uploadedToCloud: false, key: backup.key, at: backup.at, ok: backup.ok },
    cleared, auditId,
    notice: '封存包 append-only；普通业务端点已不可读取原资料；未真实上云',
  });
}

// ---------------------------------------------------------------------------
// 流程状态机（WF_01~WF_12 / C1~C8 / EP-42~57）
// ---------------------------------------------------------------------------
const pageOf = (query, rows, defSize = 20, maxSize = 100) => {
  const page = Math.max(1, Number(query.page) || 1);
  const size = Math.min(maxSize, Math.max(1, Number(query.size) || defSize));
  return { items: rows.slice((page - 1) * size, page * size), total: rows.length, page, size };
};
const flowAuth = (engine, ctx, projectId, extra = {}) => {
  const a = engine.authorizeV2(ctx, { projectId, needDesignatedMember: false, allowSealed: false, ...extra });
  if (a) return a;
  if (ctx.p.role !== 'ADMIN' && !engine.isDesignated(projectId, ctx.p.userId)) {
    return ctx.fail(403, 'NOT_GROUP_MEMBER', '非本项目组指定成员');
  }
  return null;
};
const getState = (engine, projectId) => (engine.d.flowStates || []).find((x) => x.projectId === projectId) || null;
function ensureState(engine, projectId) {
  let st = getState(engine, projectId);
  if (!st) {
    st = {
      id: engine.newV2Id('flw'), projectId, currentStage: SUB_STAGES[0].key, currentOrder: 1, percent: 0,
      ownerPriceConfirmed: null, quoteConfirmed: false, startReportId: null, completedAt: null,
      createdAt: engine.now(), updatedAt: engine.now(),
    };
    if (!Array.isArray(engine.d.flowStates)) engine.d.flowStates = [];
    engine.d.flowStates.push(st);
  }
  return st;
}
const stepsOf = (engine, projectId) => (engine.d.flowSteps || []).filter((x) => x.projectId === projectId);
const stepDone = (engine, projectId, stageKey) => stepsOf(engine, projectId).some((s) => s.stageKey === stageKey && s.status === 'DONE');

function guardCheck(engine, projectId, stageKey) {
  const st = getState(engine, projectId);
  const priceConfirmed = !!(st && st.ownerPriceConfirmed && st.ownerPriceConfirmed.by)
    || (engine.d.quotes || []).some((q) => q.projectId === projectId && (q.status === 'FINALIZED' || q.ownerPriceConfirmed));
  const hasStartReport = (engine.d.plans || []).some((pl) => pl.projectId === projectId && pl.kind === 'START_REPORT');
  const signedContracts = (engine.d.contracts || []).some((c) => c.projectId === projectId && c.status === 'SIGNED');
  const map = {
    // C1：未经业主总价确认不得发报价清单（WF_06）
    WF_05_OWNER_PRICE_CONFIRMED: { guard: 'C1', ok: true },
    WF_06_QUOTE_SENT: { guard: 'C1', ok: priceConfirmed, msg: 'C1 未满足：业主总价确认（WF_05）未完成，不得发送工程量报价清单' },
    WF_08_CONTRACT_SIGNED: { guard: 'C4', ok: signedContracts || priceConfirmed, msg: 'C4 未满足：报价确定/合同签署未完成' },
    WF_09_SETTLEMENT_RETURNED: { guard: 'C4', ok: signedContracts || stepDone(engine, projectId, 'WF_08_CONTRACT_SIGNED'), msg: 'C4 未满足：合同协议签署（WF_08）未完成，不得回传结算' },
    WF_10_PLAN_READY: { guard: 'C6', ok: stepDone(engine, projectId, 'WF_02_DRAWING_CONFIRMED'), msg: 'C6 未满足：依赖 S-02 已确认施工图（WF_02）' },
    WF_11_MATERIAL_PLAN_READY: { guard: 'C6', ok: stepDone(engine, projectId, 'WF_10_PLAN_READY'), msg: 'C6 未满足：依赖 WF_10 施工计划表' },
    WF_12_START_REPORT_READY: { guard: 'C2', ok: hasStartReport, msg: 'C2 未满足：未形成项目开工报告（START_REPORT）' },
  };
  return map[stageKey] || { guard: null, ok: true, msg: '' };
}

/**
 * EP-42 流程阶段定义载荷 —— **本函数是 /api/flow/stages 的唯一实现来源**。
 *
 * 【为什么必须导出】engine.js 的 routePublicV2 里曾内联过一份等价逻辑
 * （直接返回 SUB_STAGES，不做 requiredArtifacts 兜底）。两份实现当前输出相同，
 * 但会分叉：若将来某条 SUB_STAGE 漏写 requiredArtifacts，内联版会下发 undefined，
 * 前端按数组用时出错；本版兜底成 []。故 engine 改为调用本函数，逻辑只留一处。
 */
export function stagesPayload() {
  return {
    mainSteps: MAIN_STEPS, totalMain: MAIN_STEPS.length,
    subStages: SUB_STAGES.map((s) => ({ ...s, requiredArtifacts: s.requiredArtifacts || [] })), totalSub: SUB_STAGES.length,
    guards: GUARDS.map((g) => (typeof g === 'string' ? g : g.key)),
    guardsDetail: GUARDS,
  };
}

function flowStateView(engine, projectId) {
  const st = getState(engine, projectId);
  const steps = stepsOf(engine, projectId).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
  const currentOrder = st ? st.currentOrder : 1;
  const currentStage = st ? st.currentStage : SUB_STAGES[0].key;
  const next = stageByOrder(currentOrder + 1);
  const g = next ? guardCheck(engine, projectId, next.key) : { ok: false };
  return {
    projectId, currentStage, currentOrder,
    steps: steps.map((s) => ({ stageKey: s.stageKey, status: s.status, startedAt: s.startedAt, completedAt: s.completedAt, by: s.by, artifacts: s.artifacts || [], guardsChecked: s.guardsChecked || [] })),
    percent: st ? st.percent : Math.round((steps.filter((s) => s.status === 'DONE').length / SUB_STAGES.length) * 100),
    canAdvance: !!next && g.ok, nextStage: next ? next.key : null,
    guardsPassed: g.ok, ownerPriceConfirmed: st ? st.ownerPriceConfirmed : null,
    quoteConfirmed: st ? !!st.quoteConfirmed : false, startReportId: st ? st.startReportId : null,
    completedAt: st ? st.completedAt : null,
  };
}

/**
 * 合同「已签署」的副作用唯一实现（供两处复用，禁止各写一份）。
 *
 * 职责（保持与原 sign 分支逐字等价）：
 *   ① 当前角色可写该类档案时 → 同步追加一条 9 类档案（type = 合同类型，fileIds 随合同）
 *   ② 推进流程子状态 WF_08_CONTRACT_SIGNED
 *
 * **不含** status / signedAt / signerName 置位 —— 那两个端点的语义不同，由调用方各自负责：
 *   POST /api/flow/contracts/{id}/sign     「整份一次性标记已签」，只留一个 signerName
 *   POST /api/v2/contracts/{id}/signature  「逐方登记签署」，应签方到齐后才置 SIGNED
 * 若把置位也塞进来，「逐方」就会被压平成「一次性」，两者会退化成同一个端点。
 *
 * 返回新建档案 id（未写档案时为 null）。
 */
export function writeContractSignedEffects(engine, ctx, c) {
  const d = engine.d;
  let archiveId = null;
  if (canWriteArchive(ctx.p.role, c.type) && Array.isArray(d.archives)) {
    const arc = {
      id: engine.newV2Id('arc'), projectId: c.projectId, type: c.type, title: c.title, version: 'v1',
      status: 'ARCHIVED', fileIds: (Array.isArray(c.fileIds) ? c.fileIds : []).slice(), amount: c.amount,
      note: mask(`合同签署 ${c.id}`), createdBy: ctx.p.userId, createdAt: engine.now(),
      updatedAt: engine.now(), sealed: false,
    };
    d.archives.push(arc); archiveId = arc.id;
  }
  const st = ensureState(engine, c.projectId);
  st.currentStage = 'WF_08_CONTRACT_SIGNED'; st.currentOrder = 8;
  st.percent = Math.round(8 / SUB_STAGES.length * 100); st.updatedAt = engine.now();
  return archiveId;
}

// ---------------------------------------------------------------------------
// routeFlow(engine, ctx)：返回 ctx.ok/ctx.fail 结果或 null 表示未匹配
// ---------------------------------------------------------------------------
export function routeFlow(engine, ctx) {
  const { method, path: p, body, query } = ctx;
  const d = engine.d;
  const m = (re) => p.match(re);
  const ok = (data, extra) => ctx.ok(data, extra);
  const fail = (status, code, msg) => ctx.fail(status, code, msg);

  // EP-42 流程阶段定义（公开或登录）
  if (method === 'GET' && p === '/api/flow/stages') return ok(stagesPayload());

  // 固定路径优先，避免被 /api/flow/{projectId} 正则吞掉
  // ---------------- EP-57 启动工程（A-07） ----------------
  if (method === 'POST' && p === '/api/flow/start') {
    const projectId = String(body.projectId || '');
    if (!projectId) return fail(400, 'MISSING_FIELD', '缺少 projectId');
    const a = flowAuth(engine, ctx, projectId);
    if (a) return a;
    if (body.confirm !== 'START') return fail(400, 'CONFIRM_REQUIRED', '启动工程需携带 confirm=START');
    const plans = (d.plans || []).filter((pl) => pl.projectId === projectId && pl.kind === 'START_REPORT');
    const report = body.startReportId ? plans.find((x) => x.id === body.startReportId) : plans[plans.length - 1];
    // C2：未形成开工报告不得启动
    if (!report) return fail(409, 'FLOW_STAGE_NOT_READY', 'C2 未满足：未形成项目开工报告，不得启动工程');
    const st = ensureState(engine, projectId);
    st.startReportId = report.id; st.updatedAt = engine.now();
    let transitioned = false, projectStatus = null, transitionNote = '';
    if (ctx.p.role === 'ADMIN') {
      // 复用 v1 transition 校验逻辑，不新写状态机；仅对 legacyProjectId 演示映射生效
      const g = (d.groups || []).find((x) => x.code === projectId || x.id === projectId);
      const legacy = g && g.legacyProjectId;
      const proj = legacy ? (d.projects || []).find((x) => x.id === legacy) : null;
      if (!proj) {
        transitionNote = '该项目组未关联 v1 演示项目，主状态推进待管理员在 v1 状态机执行';
      } else if (proj.status === 'DRAFT' && (PROJECT_TRANSITIONS[proj.status] || []).includes('ACTIVE')) {
        const from = proj.status;
        proj.status = 'ACTIVE'; proj.updatedAt = engine.now();
        engine.audit('PROJECT_TRANSITION', ctx.p, proj.id, `${from} -> ACTIVE（flow/start 复用 v1 校验）`);
        transitioned = true; projectStatus = 'ACTIVE';
      } else {
        projectStatus = proj.status;
        transitionNote = `当前主状态 ${proj.status} 不允许 DRAFT→ACTIVE 迁移`;
      }
    } else {
      transitionNote = '非管理员只生成开工报告与待推进申请，不推进项目主状态（仅管理员可推进）';
    }
    engine.audit('FLOW_STEP_ADVANCE', ctx.p, projectId, `flow/start 开工报告 ${report.id}${transitioned ? ' 并推进 DRAFT→ACTIVE' : ''}`);
    engine.flush();
    return ok({
      startReport: { id: report.id, title: report.title, createdBy: report.createdBy, createdAt: report.createdAt },
      projectStatus, transitioned, transitionPending: !transitioned,
      notice: transitionNote || '工程已启动',
    });
  }

  // ---------------- EP-45/46 报价清单 ----------------
  if (p === '/api/flow/quotes' && method === 'GET') {
    const projectId = String(query.projectId || '');
    if (!projectId) return fail(400, 'SCOPE_REQUIRED', '缺少 projectId 上下文');
// 窗口准入（M2）：quotes 列表归 eng_budget（只读）
    const a = flowAuth(engine, ctx, projectId, { window: windowOf('/api/flow/quotes'), windowAction: 'r' });
    if (a) return a;
    let rows = (d.quotes || []).filter((q) => q.projectId === projectId);
    // 仅发送方 / 被指定收件方 / ADMIN / OWNER 可见（定向隔离）
    rows = rows.filter((q) => ctx.p.role === 'ADMIN' || ctx.p.role === 'OWNER' || q.from === ctx.p.userId
      || (Array.isArray(q.toUserIds) && q.toUserIds.includes(ctx.p.userId)));
    if (query.status) rows = rows.filter((q) => q.status === query.status);
    if (query.toUserId) rows = rows.filter((q) => Array.isArray(q.toUserIds) && q.toUserIds.includes(String(query.toUserId)));
    return ok({ ...pageOf(query, rows), allowedTypes: visibleArchiveTypes(ctx.p.role) });
  }
  if (p === '/api/flow/quotes' && method === 'POST') {
    const projectId = String(body.projectId || '');
    let toUserIds = Array.isArray(body.toUserIds) ? body.toUserIds.map(String) : [];
    const items = Array.isArray(body.items) ? body.items : [];
    if (!projectId || !toUserIds.length || !items.length) return fail(400, 'MISSING_FIELD', '缺少 projectId / toUserIds / items');
    if (!['DESIGN', 'ADMIN'].includes(ctx.p.role)) return fail(403, 'FLOW_STEP_FORBIDDEN', '报价清单仅设计或管理员可发送');
    // 窗口准入（M2）：quotes 归 eng_budget（window_acl PATHNAME_WINDOW）。
    // flag 关时第 ⑧ 步不触发，行为不变。
    const a = engine.authorizeV2(ctx, { projectId, needDesignatedMember: false, allowSealed: false,
      window: windowOf('/api/flow/quotes'), windowAction: 'w' });
    if (a) return a;
    // 兼容两种收件人标识：内部 userId（gacct-mat-001，EP-16 返回）与登录名（mat001，前端/QA 常传）。
    // 统一解析为 designatedMembers 中的 userId，不改变 C3「本组指定成员」判定语义，保证 S-05 不断链。
    toUserIds = [...new Set(toUserIds.map((v) => {
      if (engine.isDesignated(projectId, v)) return v;
      const acc = (d.groupAccounts || []).find((x) => x.username === v);
      return acc && engine.isDesignated(projectId, acc.id) ? acc.id : v;
    }))];
    // C3：每个收件人必须是本组指定成员（且不得是自己）
    for (const to of toUserIds) {
      if (to === ctx.p.userId) return fail(400, 'SELF_MESSAGE_FORBIDDEN', '收件人不能是自己');
      if (!engine.isDesignated(projectId, to)) return fail(403, 'NOT_GROUP_MEMBER', 'C3 未满足：收件人非本项目组指定成员');
    }
    // C1：业主总价确认未达成不得发送报价清单
    const g1 = guardCheck(engine, projectId, 'WF_06_QUOTE_SENT');
    if (!g1.ok) {
      engine.audit('FLOW_GUARD_REJECT', ctx.p, projectId, 'C1 拒绝发送报价清单：业主总价确认未完成');
      engine.flush();
      return fail(409, 'FLOW_STAGE_NOT_READY', g1.msg);
    }
    // C7：定向通道，不广播
    //
    // 【清单拆分来源（屏 33 → 屏 34/37）】设计从 book.split 的某张清单发报价时，
    // 带 sourceBookId + listKey 指明来源。校验三件事：来源书存在、该书确实已拆且含这张清单、
    // 书属于本组。校验通过则把新 quote.id **回填**到 lists[key].sentQuoteIds ——
    // unsplit 的「已发送不可撤回」判定就靠它。不传则完全走原逻辑（向后兼容）。
    const sourceBookId = body.sourceBookId ? String(body.sourceBookId) : null;
    const listKey = body.listKey ? String(body.listKey) : null;
    let sourceBook = null;
    if (sourceBookId || listKey) {
      // LIST_KEYS 真源在 shared/auth.js（2026-12-23 合并；本文件原 const 已删）
      if (!sourceBookId || !LIST_KEYS.includes(String(listKey))) {
        return fail(400, 'INVALID_SOURCE', `sourceBookId 与 listKey（${LIST_KEYS.join(' / ')}）必须同时提供且合法`);
      }
      sourceBook = (Array.isArray(d.budgetBooks) ? d.budgetBooks : [])
        .find((b) => b && String(b.id) === sourceBookId) || null;
      if (!sourceBook) return fail(404, 'BOOK_NOT_FOUND', '来源预算书不存在');
      if (String(sourceBook.groupCode) !== projectId) {
        return fail(400, 'INVALID_SOURCE', '来源预算书不属于该项目组');
      }
      if (!sourceBook.split || !sourceBook.split.lists || !sourceBook.split.lists[listKey]) {
        return fail(409, 'BOOK_NOT_SPLIT', '来源预算书尚未拆分，或该清单不存在');
      }
    }

    const st = ensureState(engine, projectId);
    const quote = {
      id: engine.newV2Id('quo'), projectId, from: ctx.p.userId, fromName: ctx.p.name,
      toUserIds, items: items.map((it) => ({
        name: String(it.name || ''), spec: String(it.spec || ''), unit: String(it.unit || ''),
        qty: Number(it.qty) || 0, unitPrice: it.unitPrice === undefined ? null : it.unitPrice, note: mask(it.note || ''),
      })),
      note: mask(body.note || ''), status: 'SENT', round: 1, createdAt: engine.now(), traceId: ctx.traceId,
      // 来源清单：不传时为 null（普通报价单），便于前端区分「清单报价」与「手写报价」
      sourceBookId: sourceBook ? sourceBookId : null,
      listKey: sourceBook ? String(listKey) : null,
    };
    if (!Array.isArray(d.quotes)) d.quotes = [];
    d.quotes.push(quote);
    // 回填来源清单的已发送记录（unsplit 的守卫依据；同一 quote 不重复记）
    if (sourceBook) {
      const slot = sourceBook.split.lists[String(listKey)];
      if (!Array.isArray(slot.sentQuoteIds)) slot.sentQuoteIds = [];
      if (!slot.sentQuoteIds.includes(quote.id)) slot.sentQuoteIds.push(quote.id);
    }
    // 定向通知（仅被指定收件人）
    const notifications = [];
    for (const to of toUserIds) {
      const n = {
        id: engine.newV2Id('ntf'), toUserId: to, type: 'FLOW', title: '工程量报价清单',
        body: mask(`来自 ${ctx.p.name} 的工程量报价清单（${projectId}）`), fromUserId: ctx.p.userId,
        projectId, refId: quote.id, flash: false, ring: false, createdAt: engine.now(), consumedAt: null, traceId: ctx.traceId,
      };
      if (!Array.isArray(d.notifications)) d.notifications = [];
      d.notifications.push(n); notifications.push(n.id);
    }
    // 报价清单归档归类到 documents（D-06），仅作流程件引用，不放宽可见范围
    const archiveRef = { type: 'documents', id: null };
    if (Array.isArray(d.archives)) {
      const doc = {
        id: engine.newV2Id('arc'), projectId, type: 'documents', title: `工程量报价清单 ${quote.id}`,
        version: 'v1', status: 'ARCHIVED', fileIds: [], note: mask('报价清单定向流程件'),
        createdBy: ctx.p.userId, createdAt: engine.now(), updatedAt: engine.now(), sealed: false,
      };
      d.archives.push(doc); archiveRef.id = doc.id;
    }
    st.currentStage = 'WF_06_QUOTE_SENT'; st.currentOrder = 6; st.percent = Math.round(6 / SUB_STAGES.length * 100); st.updatedAt = engine.now();
    engine.audit('QUOTE_SEND', ctx.p, projectId, `定向报价清单 ${quote.id} → ${toUserIds.length} 名指定成员`);
    engine.flush();
    return ok({ quote, notifications, archiveRef });
  }
  let hit = m(/^\/api\/flow\/quotes\/([A-Za-z0-9_-]+)\/(reply|negotiate|finalize)$/);
  if (method === 'POST' && hit) {
    const q = (d.quotes || []).find((x) => x.id === hit[1]);
    if (!q) return fail(404, 'NOT_FOUND', '报价清单不存在');
    const projectId = q.projectId;
// 窗口准入（M2）：报价单详情归 eng_budget（只读）
    const a = flowAuth(engine, ctx, projectId, { window: windowOf('/api/flow/quotes'), windowAction: 'r' });
    if (a) return a;
    const party = ctx.p.role === 'ADMIN' || ctx.p.role === 'OWNER' || q.from === ctx.p.userId
      || (Array.isArray(q.toUserIds) && q.toUserIds.includes(ctx.p.userId));
    if (!party) return fail(403, 'PERMISSION_DENIED', '非该报价参与方');
    if (q.status === 'FINALIZED' && hit[2] !== 'finalize') return fail(409, 'QUOTE_SEALED', '报价已定价，不可再议价');
    const action = hit[2];
    if (action === 'reply') {
      const reply = { id: engine.newV2Id('qrp'), quoteId: q.id, projectId, from: ctx.p.userId, toUserId: String(body.toUserId || q.from), content: mask(body.content || ''), createdAt: engine.now(), traceId: ctx.traceId };
      if (!Array.isArray(d.quoteReplies)) d.quoteReplies = [];
      d.quoteReplies.push(reply);
      engine.audit('QUOTE_REPLY', ctx.p, projectId, `报价 ${q.id} 回复`);
      engine.flush();
      return ok({ reply });
    }
    if (action === 'negotiate') {
      const round = Number(body.round) || (Number(q.round) || 1) + 1;
      const negotiation = { id: engine.newV2Id('qng'), quoteId: q.id, projectId, by: ctx.p.userId, round, items: Array.isArray(body.items) ? body.items : [], content: mask(body.content || ''), createdAt: engine.now() };
      if (!Array.isArray(d.quoteNegotiations)) d.quoteNegotiations = [];
      d.quoteNegotiations.push(negotiation);
      q.round = round; q.status = 'NEGOTIATING';
      engine.audit('QUOTE_NEGOTIATE', ctx.p, projectId, `报价 ${q.id} 第 ${round} 轮议价`);
      engine.flush();
      return ok({ quote: q, round, negotiation });
    }
    // finalize：OWNER / ADMIN
    if (!['OWNER', 'ADMIN'].includes(ctx.p.role)) return fail(403, 'PERMISSION_DENIED', '报价确定仅业主或管理员可执行');
    if (body.confirmed !== true) return fail(400, 'MISSING_FIELD', 'finalize 需携带 confirmed:true');
    q.status = 'FINALIZED'; q.totalAmount = Number(body.totalAmount) || 0; q.finalizedAt = engine.now();
    const confirmed = { by: ctx.p.userId, at: engine.now() };
    q.ownerPriceConfirmed = confirmed;
    const st = ensureState(engine, projectId);
    st.ownerPriceConfirmed = { by: ctx.p.userId, at: confirmed.at }; st.quoteConfirmed = true; st.updatedAt = engine.now();
    engine.audit('QUOTE_FINALIZE', ctx.p, projectId, `报价 ${q.id} 定价确认，总价 ${q.totalAmount}`);
    engine.flush();
    return ok({ quote: q, ownerPriceConfirmed: { confirmedBy: confirmed.by, confirmedAt: confirmed.at }, nextStage: 'WF_06_QUOTE_SENT' });
  }

  // ---------------- EP-50/51/52/53 合同与结算 ----------------
  if (p === '/api/flow/contracts' && method === 'GET') {
    const projectId = String(query.projectId || '');
    if (!projectId) return fail(400, 'SCOPE_REQUIRED', '缺少 projectId 上下文');
    // 窗口准入（M2）：/api/flow/contracts 单端点按 type 分流。
    // type 缺省时返回该用户可见的全部类型，无法定单一窗口 → 不传 window，保持原有 canArchive 过滤。
    //
    // 【2026-12-07】同时把 type 传给 authorizeV2，让第 ⑦ 步（档案层）先于第 ⑧ 步（窗口层）生效。
    // 不传 type 时档案层被跳过，只有窗口层会拦 —— 导致同一请求对 DESIGN 报
    // WINDOW_ACCESS_DENIED、对 SUPPLIER 报 PERMISSION_DENIED（SUPPLIER 窗口层过得去，
    // 落到下面 :838 的 canArchive 才被拦）。错误码不统一，排查时难判断是哪层拦的。
    const a = flowAuth(engine, ctx, projectId, query.type
      ? { type: String(query.type), window: windowForArchiveType(String(query.type)), windowAction: 'r' } : {});
    if (a) return a;
    let rows = (d.contracts || []).filter((c) => c.projectId === projectId && canArchive(ctx.p.role, c.type));
    if (query.type) {
      rows = rows.filter((c) => c.type === query.type);
    }
    if (query.status) rows = rows.filter((c) => c.status === query.status);
    return ok({ ...pageOf(query, rows), allowedTypes: visibleArchiveTypes(ctx.p.role) });
  }
  if (p === '/api/flow/contracts' && method === 'POST') {
    const projectId = String(body.projectId || '');
    const type = String(body.type || '');
    if (!projectId || !type || !body.title) return fail(400, 'MISSING_FIELD', '缺少 projectId / type / title');
    if (!CONTRACT_TYPES.includes(type)) return fail(400, 'INVALID_FLOW_ACTION', '合同 type 不合法');
    // 窗口准入（M2）：/api/flow/contracts 与 /api/archives 同为「单端点按 type 分流」，
    // 窗口必须按 type 动态取（material_contract→mat_budget / labor_agreement→labor_budget 等）。
    const a = engine.authorizeV2(ctx, { projectId, needDesignatedMember: true, type, action: 'w', allowSealed: false,
      window: windowForArchiveType(type), windowAction: 'w' });
    if (a) return a;
    const c = {
      id: engine.newV2Id('ctr'), projectId, type, quoteId: body.quoteId || null, title: String(body.title),
      amount: body.amount === undefined ? null : Number(body.amount), partyUserIds: Array.isArray(body.partyUserIds) ? body.partyUserIds.map(String) : [],
      fileIds: Array.isArray(body.fileIds) ? body.fileIds.map(String) : [], status: 'DRAFT', signedAt: null,
      createdBy: ctx.p.userId, createdAt: engine.now(), traceId: ctx.traceId,
    };
    if (!Array.isArray(d.contracts)) d.contracts = [];
    d.contracts.push(c);
    engine.audit('CONTRACT_CREATE', ctx.p, projectId, `合同 ${c.id} / ${type}`);
    engine.flush();
    return ok({ contract: c });
  }
  hit = m(/^\/api\/flow\/contracts\/([A-Za-z0-9_-]+)\/(sign|return)$/);
  if (method === 'POST' && hit) {
    const c = (d.contracts || []).find((x) => x.id === hit[1]);
    if (!c) return fail(404, 'NOT_FOUND', '合同不存在');
    const projectId = c.projectId;
    // 窗口准入（M2）：签署/回传属写合同，按 c.type 取窗口（2026-12-07 补）
    const a = flowAuth(engine, ctx, projectId, { type: c.type, action: 'w',
      window: windowForArchiveType(c.type), windowAction: 'w' });
    if (a) return a;
    const action = hit[2];
    if (action === 'sign') {
      if (body.signed !== true) return fail(400, 'MISSING_FIELD', 'sign 需携带 signed:true');
      /* ---------------- D-S1：应签方到齐校验（原先完全缺失） ----------------
       * 【曾经的洞】本分支只要 flowAuth(action:'w') 通过，就无条件把合同置 SIGNED：
       * 全程不看「应签方是否到齐」，也不限定签署人角色。于是同一个业务事实有了两条
       * 宽严完全不同的写入口 —— 本端点（一人签即生效）把
       * /api/v2/contracts/{id}/signature（应签方到齐才生效）整条架空了：
       *   · OWNER 独自调本端点 → 劳务协议生效，而 CONTRACTOR 从未签署；
       *   · AI_DOC 独自调本端点 → 材料合同 / 劳务协议生效（AI_DOC 对这两类有写权）。
       * 【口径】应签方与 engine.contractRequiredSignRoles 同源：
       *   project_contract（及默认）→ ['OWNER'] 只有一方；
       *   material_contract → OWNER + SUPPLIER；labor_agreement → OWNER + CONTRACTOR；
       *   partyUserIds 里的席位（限 SIGNER_ROLES 白名单）会追加进来。
       * 【规则】本端点一次调用只补「调用者本人席位」这一签：
       *   一方合同（project_contract）仍可一人签（前端屏 12「管理合同/平台租约」走的就是本端点，不能下线）；
       *   两方合同必须对方已在 /signature 登记过签署，否则 409 并指向逐方签署接口。
       */
      const requiredRoles = typeof engine.contractRequiredSignRoles === 'function'
        ? engine.contractRequiredSignRoles(c) : ['OWNER']; // 与 engine 侧默认口径一致
      const sigs = Array.isArray(c.signatures) ? c.signatures : [];
      const signedRoles = new Set(sigs.filter((s) => s && s.signerRole).map((s) => s.signerRole));
      // 调用者席位取自 designatedIds（与 /signature 的席位一致性校验同源）。
      // 无席位者（ADMIN / 非本组成员）补不了任何一签 —— 代签通道在 /signature 里，
      // 那里 ADMIN 可代为签署任意角色，但必须逐方、逐次登记并各留一条 signatures 记录。
      const seats = typeof engine.designatedIds === 'function' ? engine.designatedIds(c.projectId) : [];
      const seat = seats.find((x) => x && x.userId === ctx.p.userId);
      const callerRole = (seat && seat.role) || '';
      if (callerRole) signedRoles.add(callerRole);
      const missingRoles = requiredRoles.filter((r) => !signedRoles.has(r));
      if (missingRoles.length) {
        return fail(409, 'SIGNERS_INCOMPLETE',
          `应签方未到齐（尚缺 ${missingRoles.join(' / ')}），请走逐方签署接口 /api/v2/contracts/${c.id}/signature 登记签署`);
      }
      c.status = 'SIGNED'; c.signedAt = engine.now();
      // 签署人姓名只认登录身份，不再接受请求体（原实现 mask(body.signerName || ctx.p.name)
      // 让 body 里可以填任何姓名，签署人与登录人对不上）。
      c.signerName = mask(ctx.p.name);
      if (body.fileId) c.fileIds.push(String(body.fileId));
      // 同步写对应 9 类档案 + 触发 WF_08（唯一实现，见 writeContractSignedEffects）
      const archiveId = writeContractSignedEffects(engine, ctx, c);
      engine.audit('CONTRACT_SIGN', ctx.p, projectId, `合同 ${c.id} 签署`);
      engine.flush();
      return ok({ contract: c, archiveId });
    }
    // return：SUPPLIER / CONTRACTOR 回传材料合同/劳务协议/工程结算
    if (!['SUPPLIER', 'CONTRACTOR', 'ADMIN'].includes(ctx.p.role)) return fail(403, 'PERMISSION_DENIED', '回传仅供应/施工/管理员可执行');
    const g = guardCheck(engine, projectId, 'WF_09_SETTLEMENT_RETURNED');
    if (!g.ok) return fail(409, 'FLOW_STAGE_NOT_READY', g.msg);
    const fileIds = Array.isArray(body.fileIds) ? body.fileIds.map(String) : [];
    c.fileIds = [...new Set([...c.fileIds, ...fileIds])]; c.status = 'RETURNED'; c.note = mask(body.note || '');
    const archiveIds = [];
    if (Array.isArray(d.archives) && canWriteArchive(ctx.p.role, c.type)) {
      const arc = { id: engine.newV2Id('arc'), projectId, type: c.type, title: `${c.title}（回传）`, version: 'v1', status: 'ARCHIVED', fileIds, amount: c.amount, note: mask(`结算回传 ${c.id}`), createdBy: ctx.p.userId, createdAt: engine.now(), updatedAt: engine.now(), sealed: false };
      d.archives.push(arc); archiveIds.push(arc.id);
    }
    const st = ensureState(engine, projectId);
    st.currentStage = 'WF_09_SETTLEMENT_RETURNED'; st.currentOrder = 9; st.percent = Math.round(9 / SUB_STAGES.length * 100); st.updatedAt = engine.now();
    engine.audit('CONTRACT_RETURN', ctx.p, projectId, `合同 ${c.id} 回传，触发 WF_09`);
    engine.flush();
    return ok({ contract: c, archiveIds });
  }

  // ---------------- EP-54/55/56 施工计划/方案/材料计划/开工报告 ----------------
  if (p === '/api/flow/plans' && method === 'GET') {
    const projectId = String(query.projectId || '');
    if (!projectId) return fail(400, 'SCOPE_REQUIRED', '缺少 projectId 上下文');
// 窗口准入（M2）：plans 列表归 build_log（只读）
    const a = flowAuth(engine, ctx, projectId, { window: windowOf('/api/flow/plans'), windowAction: 'r' });
    if (a) return a;
    let rows = (d.plans || []).filter((pl) => pl.projectId === projectId);
    if (query.kind) rows = rows.filter((pl) => pl.kind === query.kind);
    return ok({ ...pageOf(query, rows), kinds: PLAN_KINDS });
  }
  if (p === '/api/flow/plans' && method === 'POST') {
    const projectId = String(body.projectId || '');
    const kind = String(body.kind || '');
    if (!projectId || !kind || !body.title) return fail(400, 'MISSING_FIELD', '缺少 projectId / kind / title');
    if (!PLAN_KINDS.includes(kind)) return fail(400, 'INVALID_FLOW_ACTION', 'plan.kind 不合法');
// 窗口准入（M2）：plans 新建归 build_log（写）
    const a = flowAuth(engine, ctx, projectId, { window: windowOf('/api/flow/plans'), windowAction: 'w' });
    if (a) return a;
    // D-06：S-08/S-09 由 CONTRACTOR 发起、SUPERVISOR/ADMIN 审核；START_REPORT 由 CONTRACTOR/ADMIN 汇总
    if (kind === 'START_REPORT') {
      if (!['CONTRACTOR', 'ADMIN'].includes(ctx.p.role)) return fail(403, 'FLOW_STEP_FORBIDDEN', '开工报告由施工人员/管理员汇总');
    } else if (!['CONTRACTOR', 'DESIGN', 'SUPPLIER', 'ADMIN'].includes(ctx.p.role)) {
      return fail(403, 'FLOW_STEP_FORBIDDEN', '非该计划归口角色');
    }
    // C6：施工计划依赖 WF_02 图纸确认；材料计划依赖 WF_10 施工计划
    if (kind === 'MATERIAL_PLAN' && !stepDone(engine, projectId, 'WF_10_PLAN_READY')) {
      return fail(409, 'FLOW_STAGE_NOT_READY', 'C6 未满足：依赖 WF_10 施工计划表');
    }
    const pl = {
      id: engine.newV2Id('pln'), projectId, kind, title: String(body.title), version: String(body.version || 'v1'),
      content: mask(body.content || ''), items: Array.isArray(body.items) ? body.items : [],
      fileIds: Array.isArray(body.fileIds) ? body.fileIds.map(String) : [], status: 'DRAFT',
      createdBy: ctx.p.userId, createdAt: engine.now(), updatedAt: engine.now(), traceId: ctx.traceId,
    };
    if (!Array.isArray(d.plans)) d.plans = [];
    d.plans.push(pl);
    engine.audit('PLAN_CREATE', ctx.p, projectId, `计划 ${pl.id} / ${kind}`);
    engine.flush();
    return ok({ plan: pl });
  }
  hit = m(/^\/api\/flow\/plans\/([A-Za-z0-9_-]+)$/);
  if (method === 'PUT' && hit) {
    const pl = (d.plans || []).find((x) => x.id === hit[1]);
    if (!pl) return fail(404, 'NOT_FOUND', '计划不存在');
    const a = flowAuth(engine, ctx, pl.projectId);
    if (a) return a;
    if (pl.createdBy !== ctx.p.userId && !['ADMIN', 'SUPERVISOR'].includes(ctx.p.role)) return fail(403, 'PERMISSION_DENIED', '无权修改该计划');
    for (const f of ['title', 'content', 'items', 'fileIds', 'version']) {
      if (Object.prototype.hasOwnProperty.call(body, f)) pl[f] = f === 'content' ? mask(body[f]) : body[f];
    }
    pl.updatedAt = engine.now();
    engine.audit('PLAN_UPDATE', ctx.p, pl.projectId, `计划 ${pl.id} 更新`);
    engine.flush();
    return ok({ plan: pl });
  }

  // ---------------- EP-44 子状态迁移 ----------------
  hit = m(/^\/api\/flow\/([A-Za-z0-9_-]+)\/step$/);
  if (method === 'POST' && hit) {
    const projectId = hit[1];
    const a = flowAuth(engine, ctx, projectId);
    if (a) return a;
    const action = String(body.action || '').toUpperCase();
    if (!['COMPLETE', 'ADVANCE', 'REOPEN'].includes(action)) return fail(400, 'INVALID_FLOW_ACTION', 'action 仅支持 COMPLETE/ADVANCE/REOPEN');
    const stageKey = String(body.stageKey || '');
    const target = stageByKey(stageKey);
    if (!target) return fail(400, 'INVALID_FLOW_STEP', 'stageKey 不是合法的 WF 子状态');
    const st = ensureState(engine, projectId);
    // 顺序链不可跳步
    if ((action === 'COMPLETE' || action === 'ADVANCE') && target.order !== st.currentOrder + 1) {
      return fail(409, 'FLOW_STAGE_NOT_READY', `顺序链不可跳步：当前 ${st.currentStage}(${st.currentOrder})，目标 ${stageKey}(${target.order})`);
    }
    // 归口角色
    if (ctx.p.role !== 'ADMIN' && !(target.ownerRoles || []).includes(ctx.p.role)) {
      return fail(403, 'FLOW_STEP_FORBIDDEN', `非 ${stageKey} 归口角色`);
    }
    // 门禁 C1~C8
    const g = guardCheck(engine, projectId, stageKey);
    if (!g.ok) {
      engine.audit('FLOW_GUARD_REJECT', ctx.p, projectId, `${g.guard} 拒绝迁移 ${stageKey}`);
      engine.flush();
      return fail(409, 'FLOW_STAGE_NOT_READY', g.msg || `${g.guard} 门禁未满足`);
    }
    // WF_05 业主总价确认（仅 OWNER/ADMIN）
    if (stageKey === 'WF_05_OWNER_PRICE_CONFIRMED' && !['OWNER', 'ADMIN'].includes(ctx.p.role)) {
      return fail(403, 'FLOW_STEP_FORBIDDEN', '业主总价确认仅业主或管理员可执行');
    }
    const step = {
      id: engine.newV2Id('stp'), projectId, stageKey, order: target.order, mainStep: target.mainStep,
      status: action === 'REOPEN' ? 'REOPENED' : 'DONE',
      startedAt: engine.now(), completedAt: action === 'REOPEN' ? null : engine.now(),
      by: ctx.p.userId, artifacts: Array.isArray(body.artifacts) ? body.artifacts : [],
      guardsChecked: [g.guard].filter(Boolean), note: mask(body.note || ''), traceId: ctx.traceId,
    };
    if (!Array.isArray(d.flowSteps)) d.flowSteps = [];
    d.flowSteps.push(step);
    if (stageKey === 'WF_05_OWNER_PRICE_CONFIRMED') st.ownerPriceConfirmed = { by: ctx.p.userId, at: engine.now() };
    if (action !== 'REOPEN') {
      st.currentStage = stageKey; st.currentOrder = target.order;
      st.percent = Math.round(target.order / SUB_STAGES.length * 100);
    }
    st.updatedAt = engine.now();
    engine.audit('FLOW_STEP_ADVANCE', ctx.p, projectId, `${action} ${stageKey}（${g.guard || '无门禁'}）`);
    engine.flush();
    const next = stageByOrder(target.order + 1);
    return ok({ step, currentStage: st.currentStage, nextStage: next ? next.key : null, flowCompleted: target.order === SUB_STAGES.length, guardsChecked: [g.guard].filter(Boolean) });
  }

  // ---------------- EP-43 流程状态视图 ----------------
  hit = m(/^\/api\/flow\/([A-Za-z0-9_-]+)$/);
  if (method === 'GET' && hit) {
    const projectId = hit[1];
    // stages/quotes/contracts/plans/start 为保留字，未被上面命中则不是合法 projectId
    if (['stages', 'quotes', 'contracts', 'plans', 'start'].includes(projectId)) return null;
    const a = flowAuth(engine, ctx, projectId);
    if (a) return a;
    return ok(flowStateView(engine, projectId));
  }

  return null; // 未匹配，交回 engine 的兜底 404 / routeFlow 委派
}
