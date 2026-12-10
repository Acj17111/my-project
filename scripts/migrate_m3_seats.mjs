#!/usr/bin/env node
/**
 * M3 席位增量迁移（云端 · 可重跑 / 幂等）
 * ============================================================================
 * 背景
 * ----
 * M1/M3 代码改造已把角色从 6 扩到 9（+ PROJECT_ADMIN / AI_BUDGET / AI_DOC），
 * `designatedMembers` 的结构也已含 projectAdminId / aiBudgetIds / aiDocIds 三个字段，
 * 但云端存量数据仍是旧种子：这三个字段存在却为 null，席位仍是 7 人。
 * 本脚本做「填值 + 补账号」，不改结构。
 *
 * 本次增量（5 类，全部只增不改语义）
 * -----------------------------------
 *  ① groupAccounts 67 → 107：PROJECT_ADMIN×30（gacct-pma-001~030）、
 *     AI_BUDGET×5（gacct-aib-001~005）、AI_DOC×5（gacct-aid-001~005）。
 *     字段与哈希一律取自 shared/seed.js 的 createV2Seed()，保证与现有池账号
 *     同一套 DEMO_PASSWORD 凭据（否则新账号登不进去）、同一套字段形态。
 *  ② designatedMembers ×30 填 projectAdminId / aiBudgetIds / aiDocIds（原本 null）。
 *  ③ designatedMembers ×30 的 memberIds 追加 3 个席位 → 10 个；memberCount 7 → 10。
 *  ④ groupMembers ×30 内嵌 designatedMembers 同步 3 字段；memberIds / memberCount → 10。
 *  ⑤ groups ×30 的 memberCount 7 → 10。
 *
 * 席位分配规则（与 seed 一致，k = groupCode 的数字部分）
 * ---------------------------------------------------
 *  projectAdminId = gacct-pma-{k}          1 组 1 席
 *  aiBudgetIds    = [gacct-aib-{((k-1)%5)+1}]   5 个 AI 账号按组序号轮转
 *  aiDocIds       = [gacct-aid-{((k-1)%5)+1}]
 *  ⇒ 每个 AI 账号服务 6 个组（k, k+5, k+10, k+15, k+20, k+25），不是 30 个组。
 *
 * 安全约束（逐条对应验收项）
 * -------------------------
 *  ⚠️ 本脚本会**修改线上数据**：新增 40 个席位账号，并把 30 个组的
 *     designatedMembers / groupMembers / groups.memberCount 从 7 席改写为 10 席。
 *  R1 先备份：正式执行前调用 scripts/backup_cloud_snapshot.mjs 拉云端全量快照，
 *            失败即中止（退出码 1），并打印备份路径。
 *  R2 幂等：账号按 id 判重（已存在 gacct-pma-001 → 跳过）；席位按
 *            「projectAdminId 已非 null 且 memberIds 已 10 个」判定，已迁移则跳过。
 *            重复执行不产生重复行、不产生二次变更。
 *  R3 不改现有数据：写入前对内存文档做一次「允许变更字段」白名单校验
 *            （assertOnlyAllowedChanges），越界立刻抛错、不写库。
 *            白名单：designatedMembers{projectAdminId,aiBudgetIds,aiDocIds,memberIds,memberCount}、
 *                    groupMembers{designatedMembers,memberIds,memberCount}、groups{memberCount}。
 *            其余集合（archives / audit / projects / customers …）与 67 个存量账号必须逐字节不变。
 *            【历史口径】67 是该迁移执行时（M3，6 角色编制）的账号数；
 *            此后 M1 角色扩展到 9 个、账号池增至 107，本脚本已是一次性归档，不再重跑。
 *  R4 --dry-run：只打印将做的变更，不写库。
 *  R5 写完 flushNow：flush() 只有 100ms 防抖，进程被杀会丢写；这里显式
 *            `flush()` → `await flushNow()` 并断言 dirty === false 才算成功。
 *  R6 回滚见文件末尾「回滚手册」。
 *
 * 用法
 * ----
 *   node scripts/migrate_m3_seats.mjs --dry-run     # 只报告计划
 *   node scripts/migrate_m3_seats.mjs               # 备份 → 迁移 → 校验
 *   node scripts/migrate_m3_seats.mjs --verify-only # 只读校验当前云端状态
 *
 * 退出码
 * ------
 *   0  成功（dry-run 计划打印完成 / 正式迁移且 7 项校验全过）
 *   1  任何失败（备份失败、字段白名单越界、校验不通过、云端写入失败）
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CloudStore } from '../shared/cloud_store.js';
import { createV2Seed } from '../shared/seed.js';
import {
  CHANGE, diffGroupCount, readBaseline, writeBaseline, watchGroupCount, extractGroupCodes,
} from '../shared/group_count_guard.js';
import { buildExitAlert, deliverAlert, shouldSendAlert } from '../shared/exit_alert.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLOUD_CONFIG = path.join(ROOT, 'config', 'cloud.json');
const BACKUP_SCRIPT = path.join(ROOT, 'scripts', 'backup_cloud_snapshot.mjs');

/* ------------------------------ 迁移规格常量 ------------------------------ */

const NEW_ROLES = ['PROJECT_ADMIN', 'AI_BUDGET', 'AI_DOC'];
/** 每个新角色应补的账号数（合计 40） */
const ROLE_PLAN = { PROJECT_ADMIN: 30, AI_BUDGET: 5, AI_DOC: 5 };
const ACCOUNTS_BEFORE = 67;
const ACCOUNTS_AFTER = ACCOUNTS_BEFORE + 40; // 107
const SEATS_AFTER = 10; // 7 + 项目管理员 + AI 预算员 + AI 资料员
const AI_ROTATION = 5; // 5 个 AI 账号轮转
const AI_GROUPS_PER_ACCOUNT = 6; // 30 / 5

/** R3 白名单：允许被本次迁移改动的字段（按集合） */
const ALLOWED_CHANGES = {
  designatedMembers: new Set(['projectAdminId', 'aiBudgetIds', 'aiDocIds', 'memberIds', 'memberCount']),
  groupMembers: new Set(['designatedMembers', 'memberIds', 'memberCount']),
  groups: new Set(['memberCount']),
};
/** 账号集合只允许「新增行」，不允许改任何存量行 */
const APPEND_ONLY_ADD = new Set(['groupAccounts']);

/* -------------------------------- 参数解析 -------------------------------- */

const argv = process.argv.slice(2);
const DRY_RUN = argv.includes('--dry-run');
const VERIFY_ONLY = argv.includes('--verify-only');
const HELP = argv.includes('--help') || argv.includes('-h');

/* ---- 组数监测参数（--watch-groups / --interval）----
 *
 * 两个参数都**可选**、都有默认值，不传不影响原有任何行为。
 *
 *  ┌────────────────┬──────┬──────────────────┬──────┬──────────┐
 *  │ 参数            │ 类型 │ 取值格式          │ 必填 │ 默认值    │
 *  ├────────────────┼──────┼──────────────────┼──────┼──────────┤
 *  │ --watch-groups │ 开关 │ 无值（布尔标志）   │ 否   │ 关闭      │
 *  │ --interval     │ 整数 │ --interval=<秒>   │ 否   │ 300 秒    │
 *  └────────────────┴──────┴──────────────────┴──────┴──────────┘
 *
 * 【--watch-groups】开关，不带值。
 *   开启后进入「监测模式」：只读云端组数、比对基线、报告变化，
 *   **不进入迁移逻辑、不写云端**。不传则维持原有迁移行为。
 *   监听范围 = 云端 groups 集合的**全部**组编号，不做按组筛选 ——
 *   要判断的是「总量是否变化」，筛选过的子集看不出增删。
 *
 * 【--interval】整数，单位秒，格式必须为 --interval=<正整数>。
 *   只控制监测模式下的轮询间隔：上次探测结束到下次开始的等待时长。
 *   下限 30 秒（更低会持续打云端，也拿不到有意义的增量）。
 *   不传则用默认 300 秒（5 分钟）。
 *   非监测模式下传了它，不报错也不生效（兼容：便于脚本统一携带参数）。
 *
 * 【校验策略：非法输入报错退出，不静默回退】
 *   改造前的两个问题，在这里一并修掉：
 *     ① `--interval=abc` 静默退回 300 秒 —— 用户以为设了，实际没设
 *     ② `parseInt('60x')` 得 60 —— 非法值被当合法
 *   现在：格式不匹配、或值不在 30..86400 内，直接报错退出。
 *   宁可让用户看到错误，也不要让配置悄悄失效。
 */
const BASELINE_ARG_PREFIX = '--baseline=';
const INTERVAL_ARG_PREFIX = '--interval=';

/** 轮询间隔合法区间（秒）：下限 30（避免打爆云端），上限 1 天（超过就不算轮询） */
const INTERVAL_MIN_SEC = 30;
const INTERVAL_MAX_SEC = 86400;
const INTERVAL_DEFAULT_SEC = 300;

const WATCH_GROUPS = argv.includes('--watch-groups');
const WATCH_ONCE = argv.includes('--once');
const BASELINE_ARG = argv.find((a) => a.startsWith(BASELINE_ARG_PREFIX));

/**
 * 解析 --interval。只接受 `--interval=<十进制正整数>`，其余一律报错。
 *
 * @param {string[]} list 原始 argv
 * @returns {{ok:true, sec:number, explicit:boolean} | {ok:false, error:string}}
 *   explicit=true 表示用户显式传了（用于区分「默认 300」与「显式 300」）
 */
function parseIntervalArg(list) {
  const hit = list.filter((a) => a === '--interval' || a.startsWith(INTERVAL_ARG_PREFIX));

  if (hit.length === 0) return { ok: true, sec: INTERVAL_DEFAULT_SEC, explicit: false };

  if (hit.length > 1) {
    return { ok: false, error: `--interval 只能指定一次，实际传了 ${hit.length} 次：${hit.join(' ')}` };
  }

  const raw = hit[0];
  if (raw === '--interval') {
    return { ok: false, error: '--interval 必须带值，格式为 --interval=<秒>，例如 --interval=600（单位：秒）。' };
  }

  const value = raw.slice(INTERVAL_ARG_PREFIX.length);

  /* 必须是纯十进制数字：拒绝 '60x'、'1e3'、'1.5'、'+60'、' 60' */
  if (!/^\d+$/.test(value)) {
    return {
      ok: false,
      error: `--interval 的值必须是十进制正整数（单位秒），收到 "${value}"。`
        + '\n  正确示例：--interval=600'
        + '\n  常见错误：--interval=10m（不支持单位后缀，请换算成秒）',
    };
  }

  const sec = Number(value);
  if (!Number.isFinite(sec)) return { ok: false, error: `--interval 的值过大，无法解析："${value}"` };

  if (sec < INTERVAL_MIN_SEC) {
    return {
      ok: false,
      error: `--interval 不能小于 ${INTERVAL_MIN_SEC} 秒，收到 ${sec} 秒。`
        + `\n  低于 ${INTERVAL_MIN_SEC} 秒会持续请求云端，且拿不到有意义的增量信息。`
        + '\n  若只需检测一次，请用 --watch-groups --once（此时 --interval 无意义）。',
    };
  }
  if (sec > INTERVAL_MAX_SEC) {
    return {
      ok: false,
      error: `--interval 不能大于 ${INTERVAL_MAX_SEC} 秒（1 天），收到 ${sec} 秒。`
        + '\n  若只要每天检查一次，建议用 --watch-groups --once 配合系统 cron。',
    };
  }

  return { ok: true, sec, explicit: true };
}

const INTERVAL_PARSED = parseIntervalArg(argv);
/** 解析失败的错误文本；main() 统一打印并退出 1 */
const ARG_ERROR = INTERVAL_PARSED.ok ? null : INTERVAL_PARSED.error;
/** 轮询间隔（毫秒）。非法时先给默认值保证常量可用，实际会被 ARG_ERROR 拦住 */
const WATCH_INTERVAL_MS = (INTERVAL_PARSED.ok ? INTERVAL_PARSED.sec : INTERVAL_DEFAULT_SEC) * 1000;
/** 用户是否显式指定间隔 */
const INTERVAL_EXPLICIT = INTERVAL_PARSED.ok && INTERVAL_PARSED.explicit;

/* --------------------------------- 小工具 --------------------------------- */

const pad3 = (n) => String(n).padStart(3, '0');
const clone = (v) => JSON.parse(JSON.stringify(v));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function readConfig() {
  if (!fs.existsSync(CLOUD_CONFIG)) throw new Error(`未找到 ${CLOUD_CONFIG}，无法确定云端连接参数`);
  const cfg = JSON.parse(fs.readFileSync(CLOUD_CONFIG, 'utf8'));
  if (!cfg.endpoint || !cfg.publishableKey) throw new Error('config/cloud.json 缺少 endpoint 或 publishableKey');
  return cfg;
}

function newStore(cfg) {
  return new CloudStore({
    endpoint: cfg.endpoint,
    publishableKey: cfg.publishableKey,
    resourceId: cfg.resourceId,
    logger: console,
    debounceMs: 0, // 迁移脚本不留防抖窗口，一切落盘都由 flushNow 显式驱动
  });
}

/** 'PG-001' → 1；非法直接抛错（组序号是席位分配的唯一依据，不允许猜） */
function groupIndex(groupCode) {
  const m = /(\d+)\s*$/.exec(String(groupCode || ''));
  if (!m) throw new Error(`无法从 groupCode 解析组序号：${JSON.stringify(groupCode)}`);
  const k = Number.parseInt(m[1], 10);
  if (!Number.isFinite(k) || k < 1 || k > 30) throw new Error(`组序号越界：${groupCode} → ${k}`);
  return k;
}

/** 席位分配规则（与 shared/seed.js 一致） */
function seatsFor(k) {
  const aiIdx = pad3(((k - 1) % AI_ROTATION) + 1);
  return {
    projectAdminId: `gacct-pma-${pad3(k)}`,
    aiBudgetIds: [`gacct-aib-${aiIdx}`],
    aiDocIds: [`gacct-aid-${aiIdx}`],
  };
}

/** 该 AI 账号应服务的 6 个组（用于校验⑥，防止「全 30 组」这类误写） */
function aiGroupsOf(aiId) {
  const idx = Number.parseInt(String(aiId).slice(-3), 10);
  const out = [];
  for (let k = idx; k <= 30; k += AI_ROTATION) out.push(`PG-${pad3(k)}`);
  return out;
}

function eqArr(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);
}

/* ------------------------------- R1 备份 ------------------------------- */

/**
 * 调用既有备份脚本，产物落在 output/cloud-backup/m3-seats-<stamp>/<备份脚本自己的时间戳>/
 * 失败（非 0 退出 / 找不到 manifest / 行数为 0）→ 抛错，调用方中止迁移。
 */
function runBackup() {
  const parent = path.join(ROOT, 'output', 'cloud-backup', `m3-seats-${stamp()}`);
  fs.mkdirSync(parent, { recursive: true });
  console.log(`\n[R1] 备份云端全量 → ${path.relative(ROOT, parent)}`);
  const r = spawnSync(process.execPath, [BACKUP_SCRIPT, '--out', parent], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.status !== 0) {
    const tail = `${r.stdout || ''}\n${r.stderr || ''}`.trim().split('\n').slice(-12).join('\n');
    throw new Error(`备份失败（退出码 ${r.status}），已中止迁移。备份输出尾部：\n${tail}`);
  }
  const dirs = fs
    .readdirSync(parent, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => path.join(parent, d.name))
    .filter((d) => fs.existsSync(path.join(d, 'manifest.json')) && fs.existsSync(path.join(d, 'cloud-full.json')))
    .sort();
  if (!dirs.length) throw new Error(`备份脚本成功退出但未找到 manifest.json / cloud-full.json：${parent}`);
  const dir = dirs[dirs.length - 1];
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  if (!man.totalArrayRows) throw new Error('备份快照行数为 0，视为备份失败，已中止迁移');
  console.log(`[R1] 备份完成：${dir}`);
  console.log(`[R1] ${man.totalArrayRows} 行 / ${man.collectionCount} 集合 / SHA-256 ${man.sha256}`);
  console.log(`[R1] 回滚入口：node scripts/restore_cloud_snapshot.mjs "${path.join(dir, 'cloud-full.json')}" --apply --i-understand-this-overwrites-cloud`);
  return { dir, manifest: man };
}

/* ------------------------------ 前置检查 ------------------------------ */

/**
 * E-1 前置检查：groups.memberCount 是否处于「M3 之前」的可迁移状态。
 *
 * 【为什么需要这道闸】
 * 本迁移的 ⑤ 步会把 groups.memberCount 一律改成 SEATS_AFTER(=10)。
 * 那个 10 来自「7 席 + 项目管理员 + AI 预算员 + AI 资料员」的历史假设，
 * **不是按实际席位算出来的**。
 *
 * 因此如果有任何一个组的 memberCount ≠ 10，说明它不在本次迁移的预期
 * 起点上（例如 M3 之后新建的组只有 1 人），此时强行写成 10 会产生
 * 「存量字段 = 10、真实席位 = 1」的数据不一致。
 *
 * 原本这个判断埋在 planMigration 的 ⑤ 步里，只用来「挑选要改的行」，
 * 而没有把它当作「能不能改」的准入条件 —— 于是 1 人组也会被改成 10。
 * 现在把它前置成独立的准入检查：只要存在 memberCount ∉ {10, 7} 的组，
 * 就在动任何数据之前中止。
 *
 * 【检查条件】沿用原有条件，不新增口径：
 * - 允许 10：已是 M3 目标态（幂等重跑时会出现）
 * - 允许 7 ：M3 之前的席位口径（正常迁移起点）
 * - 其余值 → 中止（含 undefined / 1 / 8 / 9 等）
 *
 * 【失败行为】与脚本其余前置检查一致：throw new Error(中文说明)，
 * 由 main() 的调用点捕获并打印「云端未做任何写入」，退出码 1。
 *
 * @param {object} data 云端全量数据
 * @returns {{ok:boolean, offenders:Array<{code:string, memberCount:*}>}}
 */
function assertGroupMemberCountMigratable(data) {
  const LEGACY_SEATS = 7; // M3 之前的席位数，见文件头 ③ ④ ⑤ 的说明
  const groups = Array.isArray(data.groups) ? data.groups : [];

  const offenders = groups.filter((g) => {
    const n = g && g.memberCount;
    return n !== SEATS_AFTER && n !== LEGACY_SEATS;
  }).map((g) => ({ code: String((g && g.code) || '(no-code)'), memberCount: g && g.memberCount }));

  if (offenders.length) {
    const detail = offenders
      .slice(0, 10)
      .map((o) => `${o.code}=${o.memberCount === undefined ? 'undefined' : o.memberCount}`)
      .join(', ');
    const more = offenders.length > 10 ? `…共 ${offenders.length} 组` : '';
    throw new Error(
      `groups.memberCount 前置检查未通过：${offenders.length} 个组的 memberCount 既不是 ${LEGACY_SEATS}（M3 前）也不是 ${SEATS_AFTER}（M3 后）。`
      + `\n  受影响：${detail}${more}`
      + `\n  本迁移的 ⑤ 步会把它们一律写成 ${SEATS_AFTER}，与真实席位数不一致。`
      + `\n  这些组多半是 M3 之后新建的（例如只有项目管理员 1 人），不在本迁移的适用范围。`
      + `\n  处理：确认这些组是否应参与本次迁移；若不应，请先移除或单独处理，再重跑。`,
    );
  }
  return { ok: true, offenders: [] };
}

/* ------------------------------ 计划构建 ------------------------------ */

/**
 * 计算本次要做的全部变更（纯函数，不写库）。
 * 返回结构同时供 dry-run 打印与正式执行使用。
 */
function planMigration(data) {
  const accounts = Array.isArray(data.groupAccounts) ? data.groupAccounts : [];
  const existingIds = new Set(accounts.map((a) => String(a.id)));
  const usernameOwner = new Map(accounts.map((a) => [String(a.username || '').toLowerCase(), String(a.id)]));
  const codeOwner = new Map(accounts.map((a) => [String(a.code || ''), String(a.id)]));

  /* --- ① 新账号：以 createV2Seed() 为唯一模板，保证凭据/字段与现有池一致 --- */
  const spec = createV2Seed();
  const specNew = (spec.groupAccounts || []).filter((a) => NEW_ROLES.includes(a.role));
  const specCount = {};
  for (const a of specNew) specCount[a.role] = (specCount[a.role] || 0) + 1;
  for (const role of NEW_ROLES) {
    if (specCount[role] !== ROLE_PLAN[role]) {
      throw new Error(`种子规格自检失败：${role} 期望 ${ROLE_PLAN[role]} 个，实际 ${specCount[role] || 0} 个`);
    }
  }
  if (specNew.length !== 40) throw new Error(`种子规格自检失败：新席位账号应为 40 个，实际 ${specNew.length} 个`);

  const addAccounts = [];
  const skippedAccounts = [];
  for (const a of specNew) {
    // 结构自检：id/username/code 编号必须一致
    const n = Number.parseInt(String(a.id).slice(-3), 10);
    const expectPrefix = { PROJECT_ADMIN: 'gacct-pma-', AI_BUDGET: 'gacct-aib-', AI_DOC: 'gacct-aid-' }[a.role];
    if (!String(a.id).startsWith(expectPrefix) || !Number.isFinite(n)) {
      throw new Error(`种子账号 id 形态异常：${a.id}（role=${a.role}）`);
    }
    if (typeof a.passwordSalt !== 'string' || typeof a.passwordHash !== 'string' || a.passwordHash.length < 64) {
      throw new Error(`种子账号 ${a.id} 缺少可用的 passwordSalt/passwordHash`);
    }
    // ⑥ AI 账号必须只服务 6 个组；PROJECT_ADMIN 只服务 1 个组
    const wantGroups = a.role === 'PROJECT_ADMIN' ? [`PG-${pad3(n)}`] : aiGroupsOf(a.id);
    if (!eqArr(a.groupIds, wantGroups)) {
      throw new Error(
        `种子账号 ${a.id} 的 groupIds 不符合轮转规则：期望 ${wantGroups.length} 个（${wantGroups.join(',')}），实际 ${JSON.stringify(a.groupIds)}`,
      );
    }

    if (existingIds.has(String(a.id))) {
      skippedAccounts.push(a.id);
      continue;
    }
    const u = usernameOwner.get(String(a.username).toLowerCase());
    if (u && u !== String(a.id)) throw new Error(`用户名冲突：${a.username} 已被账号 ${u} 占用，拒绝创建 ${a.id}`);
    const c = codeOwner.get(String(a.code));
    if (c && c !== String(a.id)) throw new Error(`账号编码冲突：${a.code} 已被账号 ${c} 占用，拒绝创建 ${a.id}`);
    addAccounts.push(clone(a));
  }

  /* --- ②③ designatedMembers 填 3 字段 + memberIds/memberCount → 10 --- */
  const dmPatches = [];
  const dmSkipped = [];
  const dmRows = Array.isArray(data.designatedMembers) ? data.designatedMembers : [];
  for (const row of dmRows) {
    const k = groupIndex(row.groupCode);
    const want = seatsFor(k);

    // R2 幂等判定：3 字段已填 + memberIds 已 10 个 + memberCount 已 10 → 完全跳过
    const hasSeats =
      row.projectAdminId === want.projectAdminId &&
      eqArr(row.aiBudgetIds, want.aiBudgetIds) &&
      eqArr(row.aiDocIds, want.aiDocIds);
    const hasMembers = Array.isArray(row.memberIds) && row.memberIds.length === SEATS_AFTER;
    if (hasSeats && hasMembers && row.memberCount === SEATS_AFTER) {
      dmSkipped.push(row.groupCode);
      continue;
    }
    // 已有人工指派（非 null）但与规则不同 → 不覆盖，只告警（R3：不改现有数据）
    if (row.projectAdminId != null && row.projectAdminId !== want.projectAdminId) {
      dmSkipped.push(row.groupCode);
      console.warn(`  ! ${row.groupCode} 的 projectAdminId 已为 ${row.projectAdminId}（非 null），按幂等原则跳过，不覆盖`);
      continue;
    }
    if (Array.isArray(row.aiBudgetIds) && row.aiBudgetIds.length && !eqArr(row.aiBudgetIds, want.aiBudgetIds)) {
      console.warn(`  ! ${row.groupCode} 的 aiBudgetIds 已为 ${JSON.stringify(row.aiBudgetIds)}，与规则值不同，本次仍按规则写入（原本非空则说明曾被人工改过，请复核）`);
    }

    // memberIds：保留原有顺序，仅追加 3 个新席位（不重排、不改既有成员）
    const base = Array.isArray(row.memberIds) ? row.memberIds.map(String) : [];
    const memberIds = [];
    for (const id of base) if (!memberIds.includes(id)) memberIds.push(id);
    for (const id of [want.projectAdminId, ...want.aiBudgetIds, ...want.aiDocIds]) {
      if (!memberIds.includes(id)) memberIds.push(id);
    }
    if (memberIds.length !== SEATS_AFTER) {
      throw new Error(
        `${row.groupCode} 的 memberIds 追加后为 ${memberIds.length} 个（期望 ${SEATS_AFTER}），存量成员数与规格不符，已中止以免写坏数据`,
      );
    }
    dmPatches.push({ row, k, want, memberIds, seatsDirty: !hasSeats });
  }

  /* --- ④ groupMembers 同步 --- */
  const gmByCode = new Map();
  for (const gm of Array.isArray(data.groupMembers) ? data.groupMembers : []) {
    gmByCode.set(String(gm.groupCode), gm);
  }
  const gmPatches = [];
  for (const p of dmPatches) {
    const gm = gmByCode.get(String(p.row.groupCode));
    if (!gm) {
      throw new Error(`groupMembers 缺少 ${p.row.groupCode} 的记录，无法同步，已中止`);
    }
    gmPatches.push({ row: gm, dm: p.row, memberIds: p.memberIds });
  }

  /* --- ⑤ groups.memberCount → 10 ---
   *
   * 准入判断已前置到 assertGroupMemberCountMigratable()，这里**不再重复判定
   * 「值合不合法」**，只做「列出需要改的行」这一件事 —— 两个职责分开：
   *   · 前置检查：能不能迁移（不合法就中止）
   *   · 此处    ：要改哪些行（挑出仍是旧值的，7 → 10）
   *
   * 走到这里时，每个组的 memberCount 必为 7 或 10（前置已保证），
   * 故 continue 条件只需判断「是否已是目标值」。 */
  const groupPatches = [];
  for (const g of Array.isArray(data.groups) ? data.groups : []) {
    if (g.memberCount === SEATS_AFTER) continue;
    groupPatches.push({ row: g, before: g.memberCount });
  }

  return { addAccounts, skippedAccounts, dmPatches, dmSkipped, gmPatches, groupPatches, spec };
}

/* ------------------------------ 计划执行 ------------------------------ */

function applyPlan(data, plan) {
  for (const a of plan.addAccounts) data.groupAccounts.push(a);

  for (const p of plan.dmPatches) {
    p.row.projectAdminId = p.want.projectAdminId;
    p.row.aiBudgetIds = p.want.aiBudgetIds.slice();
    p.row.aiDocIds = p.want.aiDocIds.slice();
    p.row.memberIds = p.memberIds.slice();
    p.row.memberCount = p.memberIds.length;
  }
  for (const p of plan.gmPatches) {
    if (!isObj(p.row.designatedMembers)) p.row.designatedMembers = {};
    p.row.designatedMembers.projectAdminId = p.dm.projectAdminId;
    p.row.designatedMembers.aiBudgetIds = p.dm.aiBudgetIds.slice();
    p.row.designatedMembers.aiDocIds = p.dm.aiDocIds.slice();
    p.row.memberIds = p.memberIds.slice();
    p.row.memberCount = p.memberIds.length;
  }
  for (const p of plan.groupPatches) p.row.memberCount = SEATS_AFTER;
}

/* --------------------------------- R3 闸 --------------------------------- */

/**
 * 写入前的最后一道闸：拿「迁移前快照」逐集合比对内存文档。
 *  · 白名单外的集合：id 集合与每行 JSON 必须完全一致；
 *  · 白名单内的集合：只允许白名单字段变化，且行数不得减少；
 *  · groupAccounts：只允许新增行，存量行逐字节不变。
 * 任何越界直接抛错（此时尚未写库，云端零影响）。
 */
/**
 * groupMembers.designatedMembers 的嵌套白名单：只允许新增/修改 3 个 M3 席位字段，
 * 既有 5 个字段（ownerId/designId/supervisorId/supplierIds/contractorIds）必须原样。
 */
const NESTED_SEAT_FIELDS = new Set(['projectAdminId', 'aiBudgetIds', 'aiDocIds']);
function assertNestedSeatsOnly(id, b, a) {
  if (!isObj(a)) throw new Error(`[R3] groupMembers ${id}.designatedMembers 结构被破坏`);
  const bObj = isObj(b) ? b : {};
  const has = (o, f) => Object.prototype.hasOwnProperty.call(o, f);
  for (const f of new Set([...Object.keys(bObj), ...Object.keys(a)])) {
    const bHas = has(bObj, f);
    const aHas = has(a, f);
    if (bHas && !aHas) throw new Error(`[R3] groupMembers ${id}.designatedMembers.${f} 被删除`);
    if (!bHas && aHas) {
      if (!NESTED_SEAT_FIELDS.has(f)) throw new Error(`[R3] groupMembers ${id}.designatedMembers 新增了非席位字段 ${f}`);
      continue;
    }
    if (JSON.stringify(bObj[f]) === JSON.stringify(a[f])) continue;
    if (!NESTED_SEAT_FIELDS.has(f)) {
      throw new Error(`[R3] groupMembers ${id}.designatedMembers.${f} 被改动，但不在席位白名单内`);
    }
  }
}

function assertOnlyAllowedChanges(before, after) {
  const beforeKeys = Object.keys(before).sort();
  const afterKeys = Object.keys(after).sort();
  if (!eqArr(beforeKeys, afterKeys)) {
    throw new Error(`顶层键集合发生变化：${beforeKeys.join(',')} → ${afterKeys.join(',')}`);
  }

  for (const key of beforeKeys) {
    const b = before[key];
    const a = after[key];

    if (!Array.isArray(b)) {
      if (JSON.stringify(b) !== JSON.stringify(a)) {
        throw new Error(`[R3] 非数组键 ${key} 被改动（本次迁移不允许触碰）`);
      }
      continue;
    }

    const allowed = ALLOWED_CHANGES[key];
    const appendOnly = APPEND_ONLY_ADD.has(key);

    const bMap = new Map(b.map((row, i) => [String(row && row.id != null ? row.id : `#${i}`), row]));
    const aMap = new Map(a.map((row, i) => [String(row && row.id != null ? row.id : `#${i}`), row]));

    // 行数只能增（appendOnly）或不变
    if (appendOnly ? aMap.size < bMap.size : aMap.size !== bMap.size) {
      throw new Error(`[R3] 集合 ${key} 行数异常：${bMap.size} → ${aMap.size}`);
    }

    for (const [id, bRow] of bMap) {
      if (!aMap.has(id)) throw new Error(`[R3] 集合 ${key} 的行 ${id} 消失了`);
      const aRow = aMap.get(id);
      if (JSON.stringify(bRow) === JSON.stringify(aRow)) continue; // 未变，OK
      if (!allowed) {
        throw new Error(`[R3] 集合 ${key} 的存量行 ${id} 被改动，但该集合不在本次迁移白名单内`);
      }

      // 云端存量行的 3 个 M3 字段是「键不存在」而非 null，因此本次是**新增键**。
      // 允许：新增白名单字段 / 修改白名单字段；禁止：删字段 / 动白名单外的字段。
      const has = (o, f) => Object.prototype.hasOwnProperty.call(o, f);
      for (const f of new Set([...Object.keys(bRow), ...Object.keys(aRow)])) {
        const bHas = has(bRow, f);
        const aHas = has(aRow, f);
        if (bHas && !aHas) throw new Error(`[R3] 集合 ${key} 行 ${id} 的字段 ${f} 被删除`);
        if (!bHas && aHas) {
          if (!allowed.has(f)) throw new Error(`[R3] 集合 ${key} 行 ${id} 新增了非白名单字段 ${f}`);
          continue;
        }
        if (JSON.stringify(bRow[f]) === JSON.stringify(aRow[f])) continue;
        if (!allowed.has(f)) throw new Error(`[R3] 集合 ${key} 行 ${id} 的字段 ${f} 被改动，但不在白名单内`);
        // groupMembers.designatedMembers 是嵌套对象：再下一层只允许新增/修改 3 个席位字段
        if (f === 'designatedMembers' && key === 'groupMembers') {
          assertNestedSeatsOnly(id, bRow[f], aRow[f]);
        }
      }
    }
  }
}

/* -------------------------------- 校验 -------------------------------- */

/** 云端状态校验（只读）。before 为迁移前快照，可为 null（--verify-only 时跳过「存量不变」项）。 */
function verifyState(after, before) {
  const checks = [];
  const push = (ok, name, detail) => checks.push({ ok, name, detail });

  const accounts = Array.isArray(after.groupAccounts) ? after.groupAccounts : [];
  const accById = new Map(accounts.map((a) => [String(a.id), a]));

  /* ① 账号总数与 role 分布 */
  const dist = {};
  for (const a of accounts) dist[a.role] = (dist[a.role] || 0) + 1;
  const wantDist = {
    OWNER: 30, DESIGN: 10, SUPERVISOR: 10, SUPPLIER: 8, CONTRACTOR: 8, ADMIN: 1,
    PROJECT_ADMIN: 30, AI_BUDGET: 5, AI_DOC: 5,
  };
  const distOk = Object.keys(wantDist).every((r) => (dist[r] || 0) === wantDist[r])
    && Object.keys(dist).length === Object.keys(wantDist).length;
  push(
    accounts.length === ACCOUNTS_AFTER && distOk,
    '① groupAccounts 总数 107 + role 分布',
    `总数 ${accounts.length}；分布 ${Object.entries(dist).map(([r, n]) => `${r}${n}`).join(' / ')}`,
  );

  /* ② designatedMembers[0]（PG-001）三字段 + memberCount + memberIds 长度 */
  const dmRows = Array.isArray(after.designatedMembers) ? after.designatedMembers : [];
  const dm1 = dmRows.find((r) => String(r.groupCode) === 'PG-001') || dmRows[0];
  const dm1Ok = !!dm1
    && dm1.projectAdminId === 'gacct-pma-001'
    && eqArr(dm1.aiBudgetIds, ['gacct-aib-001'])
    && eqArr(dm1.aiDocIds, ['gacct-aid-001'])
    && dm1.memberCount === SEATS_AFTER
    && Array.isArray(dm1.memberIds) && dm1.memberIds.length === SEATS_AFTER;
  push(
    dm1Ok,
    '② designatedMembers PG-001：3 字段已填 / memberCount=10 / memberIds=10',
    dm1
      ? `pma=${dm1.projectAdminId} aib=${JSON.stringify(dm1.aiBudgetIds)} aid=${JSON.stringify(dm1.aiDocIds)} memberCount=${dm1.memberCount} memberIds=${(dm1.memberIds || []).length}`
      : '无 designatedMembers 行',
  );

  /* ③ 全部 30 条 designatedMembers 均为 10 席 */
  const badDm = dmRows.filter((r) => r.memberCount !== SEATS_AFTER || !Array.isArray(r.memberIds) || r.memberIds.length !== SEATS_AFTER || !r.projectAdminId || !Array.isArray(r.aiBudgetIds) || !r.aiBudgetIds.length || !Array.isArray(r.aiDocIds) || !r.aiDocIds.length);
  push(badDm.length === 0 && dmRows.length === 30, '③ 30 条 designatedMembers 全部 10 席且 3 字段非空', badDm.length ? `异常：${badDm.map((r) => r.groupCode).join(',')}` : `${dmRows.length} 条全部通过`);

  /* ④ 30 条 groupMembers 同步 + groups.memberCount 全 10 */
  const gmRows = Array.isArray(after.groupMembers) ? after.groupMembers : [];
  const badGm = gmRows.filter((g) => {
    const dm = g.designatedMembers || {};
    return g.memberCount !== SEATS_AFTER || !Array.isArray(g.memberIds) || g.memberIds.length !== SEATS_AFTER || !dm.projectAdminId || !Array.isArray(dm.aiBudgetIds) || !dm.aiBudgetIds.length || !Array.isArray(dm.aiDocIds) || !dm.aiDocIds.length;
  });
  const groups = Array.isArray(after.groups) ? after.groups : [];
  const badGroups = groups.filter((g) => g.memberCount !== SEATS_AFTER);
  push(
    badGm.length === 0 && gmRows.length === 30 && badGroups.length === 0 && groups.length === 30,
    '④ groupMembers 同步 + groups.memberCount=10',
    `groupMembers ${gmRows.length} 条（异常 ${badGm.length}）；groups ${groups.length} 条（memberCount≠10 的 ${badGroups.length} 条）`,
  );

  /* ⑤ aib-001 的 groupIds 恰好 6 个组 */
  const aib1 = accById.get('gacct-aib-001');
  const wantAib1 = ['PG-001', 'PG-006', 'PG-011', 'PG-016', 'PG-021', 'PG-026'];
  push(!!aib1 && eqArr(aib1.groupIds, wantAib1), '⑤ aib-001 的 groupIds = 6 个组（轮转，不是 30 个）', aib1 ? `${(aib1.groupIds || []).length} 个：${JSON.stringify(aib1.groupIds)}` : '账号不存在');

  /* ⑤b 全部 AI 账号的 groupIds 数均为 6，PROJECT_ADMIN 均为 1 */
  const badAi = accounts.filter((a) => ['AI_BUDGET', 'AI_DOC'].includes(a.role) && (!Array.isArray(a.groupIds) || a.groupIds.length !== AI_GROUPS_PER_ACCOUNT || !eqArr(a.groupIds, aiGroupsOf(a.id))));
  const badPma = accounts.filter((a) => a.role === 'PROJECT_ADMIN' && (!Array.isArray(a.groupIds) || a.groupIds.length !== 1));
  push(badAi.length === 0 && badPma.length === 0, '⑤b 全部 AI 账号 6 组 / 全部项目管理员 1 组', `AI 异常 ${badAi.length} 个；项目管理员异常 ${badPma.length} 个`);

  /* ⑥ 席位引用的账号全部存在（防止写进不存在的 userId） */
  const missing = [];
  for (const dm of dmRows) {
    const refs = [dm.projectAdminId, ...(dm.aiBudgetIds || []), ...(dm.aiDocIds || []), ...(dm.memberIds || [])];
    for (const r of refs) if (r && !accById.has(String(r))) missing.push(`${dm.groupCode}:${r}`);
  }
  push(missing.length === 0, '⑥ 所有席位引用的账号都存在', missing.length ? `缺失 ${missing.length} 个：${missing.slice(0, 6).join(',')}` : '全部命中');

  /* ⑦ 存量 67 个账号逐字节未变（仅正式迁移时可比；67 为 M3 执行时的历史口径） */
  if (before) {
    const beforeAccounts = Array.isArray(before.groupAccounts) ? before.groupAccounts : [];
    const changed = [];
    for (const b of beforeAccounts) {
      const a = accById.get(String(b.id));
      if (!a) changed.push(`${b.id}(丢失)`);
      else if (JSON.stringify(a) !== JSON.stringify(b)) changed.push(String(b.id));
    }
    push(changed.length === 0, `⑦ 存量 ${beforeAccounts.length} 个账号逐字节未变`, changed.length ? `被改动：${changed.slice(0, 8).join(',')}` : '无任何改动');

    // 其他集合（archives / audit / projects / customers …）必须逐字节不变
    const dirty = [];
    for (const key of Object.keys(before)) {
      if (['groupAccounts', 'designatedMembers', 'groupMembers', 'groups'].includes(key)) continue;
      if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) dirty.push(key);
    }
    push(dirty.length === 0, '⑦b 其余集合（archives/audit/projects/customers…）逐字节未变', dirty.length ? `被改动：${dirty.join(',')}` : '无任何改动');
  }

  return checks;
}

function printChecks(checks) {
  let pass = 0;
  for (const c of checks) {
    console.log(`  ${c.ok ? '✅ PASS' : '❌ FAIL'}  ${c.name}`);
    console.log(`          ${c.detail}`);
    if (c.ok) pass += 1;
  }
  return { pass, total: checks.length, allOk: pass === checks.length };
}

/* ------------------------------ 组数监测 ------------------------------ */

/**
 * 组数变化时的统一处理：打印差异 → 判定迁移是否仍适用 → 落变更日志。
 * 单次模式与持续模式共用，避免两份实现慢慢漂移。
 *
 * 【为什么不自动跑迁移】
 * 本迁移的规格是 30 组写死的（ROLE_PLAN.PROJECT_ADMIN=30、groupIndex 的
 * k>30 越界、aiGroupsOf 的 k<=30、verifyState 的 length===30）。
 * 组数一变，迁移本身就不再成立 —— 自动跑迁移会写坏数据。
 * 所以「自动处理」指的是：自动识别、自动判定影响、自动留档、自动给出处置建议，
 * 而不是自动执行危险的写操作。
 *
 * @param {object} diff diffGroupCount 的结果
 * @returns {{stillApplicable:boolean, logFile:string|null}}
 */
function logAndExplainChange(diff) {
  const ts = new Date().toISOString();
  console.log(`\n[${ts}] ⚠ 检测到组数变化：${diff.change}`);
  console.log(`  ${diff.message}`);

  if (Number.isFinite(diff.previousCount)) {
    const delta = diff.currentCount - diff.previousCount;
    console.log(`  基线 ${diff.previousCount} 组 → 当前 ${diff.currentCount} 组（差 ${delta >= 0 ? '+' : ''}${delta}）`);
  }
  if (diff.added.length) console.log(`  新增：${diff.added.join(', ')}`);
  if (diff.removed.length) console.log(`  移除：${diff.removed.join(', ')}`);

  const stillApplicable = diff.currentCount === 30;
  console.log('\n  ── 对 M3 席位迁移的影响 ──');

  /* 判定要同时看「当前是不是 30」和「变化方向」。
     只看当前值会误导：基线 31 → 当前 30 时，脚本说「组数仍为 30，可以跑」，
     但读者刚看到「减少了 1 组」，会以为没事 —— 实际上少的那个组
     在存量数据里还留着席位，迁移会按旧编号去推算，可能对不上。
     所以差异方向必须讲清楚。 */
  const delta = Number.isFinite(diff.previousCount) ? diff.currentCount - diff.previousCount : 0;

  if (stillApplicable && delta === 0) {
    /* 数量没变但集合变了（换组）：不常见，但席位规则按组序号推算，需人工确认 */
    console.log('  组数与基线持平，但编号集合变了（改组）。');
    console.log('  迁移按组序号推算席位：新编号若无对应 gacct-pma-xxx 账号，');
    console.log('  会在 groupIndex / seatsFor 处抛错。');
    console.log('  建议：先跑 --dry-run 确认计划，再决定是否执行。');
  } else if (stillApplicable && delta > 0) {
    console.log(`  当前恢复到 30 组，但相比基线**新增了 ${delta} 组**。`);
    console.log('  新增组的席位需要补齐，否则 recalcMemberCount 只会如实反映“缺人”。');
    console.log('  建议：① 先跑 --dry-run 看计划；② 确认新组是否要走 M3 席位规则。');
  } else if (stillApplicable && delta < 0) {
    console.log(`  当前回到 30 组，但相比基线**减少了 ${-delta} 组**。`);
    console.log('  被移除组的席位数据若仍残留在 designatedMembers / groupMembers，');
    console.log('  迁移会按残留编号去匹配，可能对不上或被跳过。');
    console.log('  建议：① 先跑 --dry-run 确认受影响范围；② 确认移除是否为预期。');
  } else {
    console.log(`  当前组数为 ${diff.currentCount}，**不再是 30**。规格常量全部失效：`);
    console.log('    · ROLE_PLAN.PROJECT_ADMIN = 30');
    console.log('    · groupIndex() 的 k > 30 越界');
    console.log('    · aiGroupsOf() 的 k <= 30');
    console.log('    · verifyState() 的 length === 30');
    console.log('  ⚠ 此时执行正式迁移会写坏数据，请勿运行。');
    console.log('  处理：按新组数调整规格常量，或改用 engine.recalcMemberCount 逐组回填。');
  }

  let logFile = null;
  try {
    logFile = path.join(ROOT, 'output', 'group-count-changes.ndjson');
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, JSON.stringify({
      at: ts,
      change: diff.change,
      previousCount: diff.previousCount,
      currentCount: diff.currentCount,
      added: diff.added,
      removed: diff.removed,
      migrationApplicable: stillApplicable,
    }) + '\n', 'utf8');
    console.log(`\n  已记录变更日志：${path.relative(ROOT, logFile)}`);
  } catch (e) {
    console.warn(`  [警告] 变更日志写入失败：${e.message}`);
    logFile = null;
  }

  return { stillApplicable, logFile };
}

/**
 * --watch-groups 模式：定期监测云端组数，发现变化时自动处理。
 *
 * 退出码：
 *   0 = 组数未变（或已建立基线）
 *   2 = 组数发生变化（新增/减少/换组）—— 与「失败」区分，便于调度器分支
 *   3 = 数据异常（重复编号 / 缺编号），无法判定
 *   1 = 无法连接云端等硬错误
 */
async function runGroupCountWatch() {
  const cfg = readConfig();
  const baselineFile = BASELINE_ARG
    ? path.resolve(ROOT, BASELINE_ARG.split('=')[1])
    : path.join(ROOT, 'output', '.group-count-baseline.json');

  console.log('=== 项目组数监测 ===');
  console.log(`云端：${cfg.endpoint}`);
  console.log(`基线：${path.relative(ROOT, baselineFile)}`);
  /* 打印时区分「默认 300」与「显式传了 300」——
     否则用户会分不清自己的参数到底生效了没有，正是这次要消除的歧义。 */
  const intervalText = WATCH_ONCE
    ? '单次检测（--once）'
    : `${WATCH_INTERVAL_MS / 1000} 秒${INTERVAL_EXPLICIT ? '（--interval 指定）' : '（默认值，可用 --interval 调整）'}`;
  console.log(`间隔：${intervalText}\n`);

  /** 探测：只读拉 groups */
  const probe = async () => {
    const store = newStore(cfg);
    const data = await store.load();
    return Array.isArray(data.groups) ? data.groups : [];
  };


  /* 单次模式：直接跑一遍，逻辑更直白，便于外部 cron 使用 */
  if (WATCH_ONCE) {
    let groups;
    try {
      groups = await probe();
    } catch (e) {
      console.error(`\n[失败] 无法读取云端：${e.message}`);
      return 1;
    }
    const baseline = readBaseline(baselineFile);
    const diff = diffGroupCount(baseline, groups);

    if (diff.change === CHANGE.ERROR) {
      console.error(`\n[数据异常] ${diff.message}`);
      return 3;
    }
    if (diff.change === CHANGE.FIRST_RUN) {
      const snap = writeBaseline(baselineFile, groups);
      console.log(`✅ ${diff.message}`);
      console.log(`   基线已写入：${snap.count} 组，${snap.codes[0]} ~ ${snap.codes[snap.codes.length - 1]}`);
      return 0;
    }
    if (diff.change === CHANGE.UNCHANGED) {
      console.log(`✅ ${diff.message}`);
      return 0;
    }

    /* 有变化：完整处理（与持续模式共用同一个函数，避免两份实现漂移） */
    logAndExplainChange(diff);
    const snap = writeBaseline(baselineFile, groups);
    console.log(`  基线已更新：${snap.count} 组`);
    return 2; // 2 = 组数已变化，供调度器分支
  }

  /* 持续模式 */
  let sawChange = false;

  console.log('开始监测（Ctrl+C 退出）...\n');

  await watchGroupCount({
    probe,
    intervalMs: WATCH_INTERVAL_MS,
    onChange: (diff, groups) => {
      sawChange = true;
      logAndExplainChange(diff);
      /* 变化已处理完，基线必须跟着走，否则下一轮会重复报同一件事 */
      const snap = writeBaseline(baselineFile, groups);
      console.log(`  基线已更新：${snap.count} 组`);
    },
    onUnchanged: (diff, groups) => {
      /* 首次运行时把基线落盘。这是边界情况里最容易漏的一条：
         若只靠 onChange 写基线，那么「一开始就是 30 组、之后一直没变」
         的场景永远不会有基线，下一轮又会被判成 FIRST_RUN，反复自我初始化。 */
      if (diff.change === CHANGE.FIRST_RUN) {
        console.log(`[${new Date().toISOString()}] ${diff.message}`);
        writeBaseline(baselineFile, groups);
      } else {
        console.log(`[${new Date().toISOString()}] ${diff.message}`);
      }
    },
    onError: (e) => {
      console.warn(`[${new Date().toISOString()}] [警告] ${e.message}`);
    },
    /* 持续模式由 Ctrl+C 终止，不主动退出 */
    shouldContinue: () => true,
  });

  return sawChange ? 2 : 0;
}

/* --------------------------------- 主流程 --------------------------------- */

/** --help 输出。参数表格与代码里的校验规则必须一致，改一处要改两处。 */
function printUsage() {
  const L = (s = '') => console.log(s);

  L('用法：node scripts/migrate_m3_seats.mjs [模式] [选项]');
  L();
  L('模式（三者互斥，默认第一个）：');
  L('  （无参数）        备份 → 迁移 → 校验');
  L('  --dry-run         只打印迁移计划，不写库');
  L('  --verify-only     只读校验当前云端状态');
  L('  --watch-groups    组数监测（只读，绝不执行迁移、绝不写云端）');
  L();
  L('组数监测参数：');
  L();
  L('  --watch-groups');
  L('      类型   ：开关（布尔标志，不带值）');
  L('      取值格式：--watch-groups');
  L('      必填   ：否');
  L('      默认值 ：关闭（不传则保持原有迁移行为）');
  L('      作用   ：进入监测模式。每轮只读拉取云端 groups 集合，');
  L('               与基线比对组数是否变化，并在变化时报告差异、');
  L('               判定本迁移是否仍适用、写变更日志。');
  L('               监听范围 = 全部组编号，不做按组筛选。');
  L();
  L('  --interval=<秒>');
  L('      类型   ：整数（十进制的秒数，不带单位后缀）');
  L('      取值格式：--interval=<正整数>，如 --interval=600');
  L('      必填   ：否');
  L('      默认值 ：300 秒（5 分钟）');
  L(`      合法范围：${INTERVAL_MIN_SEC} ~ ${INTERVAL_MAX_SEC} 秒`);
  L('      作用   ：监测模式下的轮询间隔，即上次探测结束到下次开始的等待时长。');
  L('               非监测模式下传了不报错也不生效（便于脚本统一带参数）。');
  L();
  L('  辅助选项：');
  L('  --once            配合 --watch-groups，只检测一次即退出（适合系统 cron）');
  L('  --baseline=<路径> 自定义基线文件，默认 output/.group-count-baseline.json');
  L();
  L('示例：');
  L('  node scripts/migrate_m3_seats.mjs --watch-groups --once');
  L('  node scripts/migrate_m3_seats.mjs --watch-groups');
  L('  node scripts/migrate_m3_seats.mjs --watch-groups --interval=600');
  L('  node scripts/migrate_m3_seats.mjs --dry-run');
  L('  node scripts/migrate_m3_seats.mjs --verify-only');
  L();
  L('退出码：');
  L('  迁移模式  0=成功  1=失败');
  L('  监测模式  0=未变  2=已变化  3=数据异常  1=连接失败或参数错误');
}

async function main() {
  /* 帮助优先于一切校验：用户打 --help 时不该被别的参数错误挡住 */
  if (HELP) {
    printUsage();
    return 0;
  }

  /* 参数校验：必须在任何实际动作之前。
     非法输入一律报错退出，不静默回退 —— 这是本次改造的核心诉求。 */
  if (ARG_ERROR) {
    console.error(`\n[参数错误] ${ARG_ERROR}`);
    console.error('\n用 --help 查看完整用法。');
    return 1;
  }

  /* 组数监测模式：完全独立，不进入任何迁移逻辑 */
  if (WATCH_GROUPS) {
    const code = await runGroupCountWatch();
    return code;
  }
  const cfg = readConfig();

  if (VERIFY_ONLY) {
    console.log('=== M3 席位迁移 · 只读校验（不写库） ===');
    console.log(`云端：${cfg.endpoint}\n`);
    const store = newStore(cfg);
    const data = await store.load();
    if (store.dirty) console.warn('[注意] 本次加载触发了 __order 自愈（既有读路径行为），非本脚本写入');
    const checks = verifyState(data, null);
    const r = printChecks(checks);
    console.log(`\n${r.pass}/${r.total} 项通过`);

    /* 只读模式下不阻断（保持原有退出码语义），但把「若正式执行会被前置检查拦下」
       这件事明确告知 —— verify-only 的常用目的就是「先看看能不能跑」。 */
    try {
      assertGroupMemberCountMigratable(data);
    } catch (e) {
      console.warn('\n[提示] 若正式执行，会被 groups.memberCount 前置检查中止：');
      console.warn('  ' + e.message.split('\n').join('\n  '));
    }

    return r.allOk ? 0 : 1;
  }

  const store = newStore(cfg);
  process.stdout.write('载入云端全量（分页）... ');
  const data = await store.load();
  console.log(`完成：${store.rowCount()} 行 / ${store.collectionCount()} 集合`);
  if (store.dirty) {
    console.warn('[注意] load() 触发了 __order 自愈（既有读路径行为），与本次迁移无关');
  }

  /* -------------------------- E-1 前置检查（R0） --------------------------
   * 必须在 clone / planMigration / 备份 / applyPlan **之前**完成：
   * 此时只读了云端、尚未产生任何写入，检查失败即可零成本退出。
   * 放在 clone 之前还保证失败路径不会留下无用的内存快照。 */
  process.stdout.write('groups.memberCount 前置检查 ... ');
  try {
    assertGroupMemberCountMigratable(data);
    console.log('通过');
  } catch (e) {
    console.log('未通过');
    console.error(`\n[中止] ${e.message}`);
    console.error('云端未做任何写入。处理后重跑。');
    return 1;
  }

  const before = clone(data); // R3 闸 + 校验⑦ 的比对基线（迁移前逐字节快照）
  const plan = planMigration(data);

  /* ---------------------------- 计划输出（R4） ---------------------------- */
  console.log('\n=== 迁移计划 ===');
  console.log(`① 新增账号 ${plan.addAccounts.length} 个（已存在跳过 ${plan.skippedAccounts.length} 个）`);
  const addByRole = {};
  for (const a of plan.addAccounts) addByRole[a.role] = (addByRole[a.role] || 0) + 1;
  for (const role of NEW_ROLES) {
    if (addByRole[role]) console.log(`     ${role.padEnd(14)} ${addByRole[role]} 个`);
  }
  if (plan.skippedAccounts.length) {
    console.log(`     跳过（已存在）：${plan.skippedAccounts.join(', ')}`);
  }
  console.log(`②③ 修改 designatedMembers ${plan.dmPatches.length} 条（已迁移跳过 ${plan.dmSkipped.length} 条）`);
  for (const p of plan.dmPatches.slice(0, 3)) {
    console.log(`     ${p.row.groupCode}: pma=${p.want.projectAdminId} aib=${p.want.aiBudgetIds[0]} aid=${p.want.aiDocIds[0]} memberIds ${(p.row.memberIds || []).length}→${p.memberIds.length}`);
  }
  if (plan.dmPatches.length > 3) console.log(`     …共 ${plan.dmPatches.length} 条`);
  console.log(`④ 同步 groupMembers ${plan.gmPatches.length} 条`);
  console.log(`⑤ groups.memberCount → 10：${plan.groupPatches.length} 条` + (plan.groupPatches.length ? `（原值 ${[...new Set(plan.groupPatches.map((p) => p.before))].join('/')}）` : ''));
  console.log(`⑥ AI 账号 groupIds：每个服务 ${AI_GROUPS_PER_ACCOUNT} 个组（5 个账号 × 6 组 = 30 组覆盖），PROJECT_ADMIN 每账号 1 组`);

  const totalChanges = plan.addAccounts.length + plan.dmPatches.length + plan.gmPatches.length + plan.groupPatches.length;
  if (totalChanges === 0) {
    console.log('\n无需变更：云端已是 M3 目标状态（幂等）。');
    const checks = verifyState(data, null);
    const r = printChecks(checks);
    console.log(`\n${r.pass}/${r.total} 项通过`);
    return r.allOk ? 0 : 1;
  }

  if (DRY_RUN) {
    console.log('\n=== dry-run：未写入任何数据 ===');
    return 0;
  }

  /* ------------------------------ R1 备份 ------------------------------ */
  let backup = null;
  try {
    backup = runBackup();
  } catch (e) {
    console.error(`\n[中止] ${e.message}`);
    console.error('云端未做任何写入。修复备份问题后重跑。');
    return 1;
  }

  /* ---------------------------- 执行 + R3 闸 ---------------------------- */
  applyPlan(data, plan);
  try {
    assertOnlyAllowedChanges(before, store.data);
    console.log('\n[R3] 白名单校验通过：只有 designatedMembers{3 新字段,memberIds,memberCount} / groupMembers{同上} / groups.memberCount 变更，存量账号与其余集合逐字节未变');
  } catch (e) {
    console.error(`\n[中止] ${e.message}`);
    console.error('尚未写库，云端零影响。备份在：' + backup.dir);
    return 1;
  }

  /* ------------------------------- R5 落盘 ------------------------------- */
  console.log('\n[R5] 写入云端 ...');
  store.flush(); // 置脏（flush 是同步签名，只有防抖）
  const t0 = Date.now();
  await store.flushNow(); // 取消防抖、等待在途写、直到不脏
  if (store.dirty) {
    console.error('[R5] flushNow 返回后仍为 dirty，写入未完成，请立即重跑并检查云端');
    return 1;
  }
  console.log(`[R5] flushNow 完成：dirty=false，写批次 ${store._writes} 次，耗时 ${Date.now() - t0}ms`);

  /* ------------------------------ 复核（新连接） ------------------------------ */
  console.log('\n复核：用新连接重新拉取云端 ...');
  const verifyStore = newStore(cfg);
  const after = await verifyStore.load();
  console.log(`复核读回：${verifyStore.rowCount()} 行`);

  console.log('\n=== 迁移结果校验 ===');
  const checks = verifyState(after, before);
  const r = printChecks(checks);
  console.log(`\n${r.pass}/${r.total} 项通过`);
  console.log(`备份目录：${backup.dir}`);
  console.log(`快照 SHA：${backup.manifest.sha256}`);
  if (!r.allOk) {
    console.error('\n[失败] 校验未全过，请按回滚手册用上述备份还原。');
    return 1;
  }
  console.log('\n✅ 迁移完成。');
  return 0;
}

/* ============================== 退出告警 ==============================
 *
 * 【为什么在入口捕获 stderr】
 * 告警内容要含「简要错误信息」，而错误信息是散落在各处的 console.error。
 * 与其在每个 return 前手动拼消息（易漏、易漂移），不如在入口统一截获
 * process.stderr.write，攒住最后几行，退出时一并交给告警模块。
 *
 * 【只在 --watch-groups 模式告警】
 * 迁移模式（无参数 / --dry-run）的退出码语义完全不同（0=成功 1=失败），
 * 套用监测的映射表会误报。故仅监测模式启用。
 *
 * 【告警不影响退出码】
 * 告警只是旁路。投递失败（网络、命令不存在）只打 stderr，绝不改变进程退出码 ——
 * 否则调度器会把「告警没发出去」误判成「监测失败」。
 */
const ALERT_ENABLED = WATCH_GROUPS;
const ALERT_SCRIPT_NAME = 'migrate_m3_seats.mjs';
const STDERR_KEEP_LINES = 40;
const _stderrTail = [];

if (ALERT_ENABLED) {
  /* 截获 stderr：既照常输出（人要看得见），也留一份给告警用 */
  const origWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk, ...rest) => {
    try {
      const text = typeof chunk === 'string' ? chunk : String(chunk);
      for (const line of text.split('\n')) {
        if (line.trim()) _stderrTail.push(line);
      }
      if (_stderrTail.length > STDERR_KEEP_LINES) {
        _stderrTail.splice(0, _stderrTail.length - STDERR_KEEP_LINES);
      }
    } catch { /* 记录失败不影响正常输出 */ }
    return origWrite(chunk, ...rest);
  };
}

/**
 * 退出前统一处理告警。永不抛错、永不改变退出码。
 * @param {number} code 进程将返回的退出码
 */
async function emitExitAlert(code) {
  if (!ALERT_ENABLED) return;
  try {
    const alert = buildExitAlert({
      scriptName: ALERT_SCRIPT_NAME,
      code,
      stderrTail: _stderrTail.join('\n'),
    });

    /* 退出码 0（组数未变）在 shouldSendAlert 里直接返回 send=false，
       但仍会写进告警归档文件吗？——不写。否则每 15 分钟一条「未变」，
       归档文件很快就没价值了。只有 shouldNotify 的才落盘。 */
    const gate = shouldSendAlert({
      stateFile: path.join(ROOT, 'output', '.alert-state.json'),
      alert,
    });

    if (!gate.send) {
      if (alert.shouldNotify) {
        process.stderr.write(`[alert] 已抑制重复告警：${gate.reason}\n`);
      }
      return;
    }

    const r = await deliverAlert({
      alert,
      alertFile: path.join(ROOT, 'output', 'alerts.ndjson'),
    });
    process.stderr.write(`[alert] ${alert.level} ${alert.title}（退出码 ${alert.exitCode}）已投递：${r.channels.join(',') || '无通道'}\n`);
  } catch (e) {
    /* 告警自身出错绝不影响主流程 */
    process.stderr.write(`[alert] 告警处理异常（已忽略）：${e && e.message}\n`);
  }
}

main()
  .then(async (code) => {
    await emitExitAlert(code);
    process.exit(code);
  })
  .catch(async (e) => {
    console.error('\n[迁移失败]', e && e.message ? e.message : e);
    if (e && e.stack) console.error(e.stack.split('\n').slice(0, 6).join('\n'));
    console.error('\n云端可能处于「部分写入」状态。回滚：node scripts/restore_cloud_snapshot.mjs <备份目录>/cloud-full.json --apply --i-understand-this-overwrites-cloud');
    await emitExitAlert(1);
    process.exit(1);
  });

/* ============================================================================
 * 回滚手册（R6）
 * ----------------------------------------------------------------------------
 * 每次正式执行都会先把云端全量备份到：
 *   output/cloud-backup/m3-seats-YYYYMMDD-HHMMSS/<备份脚本时间戳>/
 *     ├─ cloud-full.json     完整文档（与 store.json 同构，可直接还原）
 *     ├─ manifest.json       行数 / 每集合计数 / SHA-256
 *     ├─ cloud-full.sha256   快照自身哈希
 *     ├─ records.ndjson      逐行原文（按行审计）
 *     └─ app_meta.ndjson     逐键原文（含 __order / counters / sessions）
 * 控制台会打印该路径与 SHA-256，请先记录。
 *
 * 回滚步骤：
 *   1) 校验备份完整性（不联网）：
 *        node scripts/backup_cloud_snapshot.mjs --verify "<备份目录>"
 *   2) 干跑比对（只读，看差异）：
 *        node scripts/restore_cloud_snapshot.mjs "<备份目录>/cloud-full.json"
 *   3) 正式还原（不可逆，会覆盖云端行与元数据）：
 *        node scripts/restore_cloud_snapshot.mjs "<备份目录>/cloud-full.json" \
 *             --apply --i-understand-this-overwrites-cloud
 *      本迁移不改变 groups 数量（30→30），因此不需要 --allow-baseline-change。
 *   4) 重启服务并校验 /api/health；再跑 `node scripts/migrate_m3_seats.mjs --verify-only`
 *      应回到「107 项不满足、席位仍 7 席」的迁移前状态。
 *
 * 回滚的能力边界（已读 cloud_store.js 源码确认，不是推测）：
 *   · restore 走 CloudStore.replace()，按「所有权」删除多余行，只删 load() 时存在的行；
 *     还原期间必须停写，否则并发写入的行会残留。
 *   · audit / sealedPackages 是 APPEND_ONLY_COLLECTIONS，**还原无法清理**云端多出的行。
 *     本次迁移不写这两个集合；但若在迁移后仅为了验证做过登录（会产生 audit/sessions 行），
 *     回滚后这些审计行会保留，属预期行为，需要人工 SQL 处理。
 *   · app_meta 的 __order 由 _drain 依内存数组顺序重建，备份里的 __order 仅供审计。
 *
 * 只回滚「这一次迁移」而不回滚整库的最小做法（不推荐，仅记录）：
 *   把 40 个新账号 id（gacct-pma-* / gacct-aib-* / gacct-aid-*）从 groupAccounts 删除，
 *   并把 designatedMembers / groupMembers / groups 的三字段与 memberCount 改回 null / 7。
 *   该路径需要手工构造 diff，风险高于整库还原，优先用上面的 restore。
 * ========================================================================== */
