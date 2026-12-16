#!/usr/bin/env node
/**
 * 预算窗口数据修复（一键两件事，同一份 dry-run）
 * ============================================================================
 * 依据 docs/预算重议流程_契约裁决_20261205_v1.md §4.3 / §4.3.1，以及 P0-7 的数据面补课。
 *
 * 【任务 1】指针修复（不变式 I4）
 *   `window.currentBookId` === 同 (groupCode, windowType) 下唯一 active 版本（CONFIRMED/LOCKED）
 *   的 id；无 active 版本时为 null。指针是**缓存不是真源**，本任务把缓存对齐真源。
 *   起因：旧代码在「出稿」时就把指针指向新草稿，于是 PG-001 出现
 *     窗口 status=CONFIRMED / currentBookId=v2(PENDING) / v1=LOCKED 三者互相矛盾。
 *
 * 【任务 2】补齐已定档组的 mat/labor 档位（P0-7 的数据面）
 *   P0-7 让「今后定档」一次写三个窗口，但**历史组**是在此之前定档的，旧代码只写了 eng_budget，
 *   于是 mat/labor 的 tierKey 永久为 null，屏 34/37 拿不到「材料预算总额」这个分母。
 *   用 API 修不了：定档端点的 blockedWin 检查会把 eng 的 CONFIRMED 判成 409，
 *   唯一 API 路径是先 renegotiate —— 那等于替业主发起「我要反悔重谈」，是业务动作，
 *   绝不能由数据修复脚本代做。故只能走本脚本直接对齐数据。
 *
 * ⚠ 存储层铁律：**只走 CloudStore，绝不改 data/store.json**（§4.3.1 初版写错的地方）
 *   服务以 `store: cloud` 启动，真源在云端；本地 store.json 是 2026-12-04 的旧快照。
 *   改本地文件会打印「修好了」而云端一字节不变 —— 假成功比报错更危险。
 *
 * 用法
 * ----
 *   node scripts/repair_budget_currentbook_20261205.mjs           # 默认 dry-run，只打印差异
 *   node scripts/repair_budget_currentbook_20261205.mjs --apply   # 先备份再写盘
 *
 * 退出码
 * ------
 *   0  无变更（或 dry-run 结束，无论是否有差异 —— dry-run 从不写盘）
 *   1  有变更且已应用（--apply）
 *   2  发现冲突（同窗口多条 active / 已签约窗口需补档位），跳过该处，交人工裁决
 *   3  落盘失败（flushNow 后仍 dirty）或复核发现只读集合被改动
 *
 * 不做的事（硬约束）
 * ------------------
 *   · 不碰 `budgetBooks` / `archives`（只读；执行前后 archives 条数必须一致）
 *   · 不改 `data/store.json`
 *   · 不删任何行、不改任何已 CONFIRMED/SPLIT 窗口的状态
 *   · 不动 `counters.aud`：engine 启动时 liftLegacyCounters 会按既有 audit id 自愈发号
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CloudStore } from '../shared/cloud_store.js';
import { maskSensitive } from '../shared/auth.js';
import { WINDOW_TYPES, windowIdOf, ensureWindow, windowsOfUser, windowAmountOf } from '../shared/budget_window.js';
// 云端配置的读取与校验收口到 scripts/lib/cloud_config.mjs（2026-12-11）。
// 原来 scripts/ 下有 4 份逻辑相同的 readConfig()，只有错误文案有细微分叉。
import { readCloudConfig } from './lib/cloud_config.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BACKUP_SCRIPT = path.join(ROOT, 'scripts', 'backup_cloud_snapshot.mjs');

const APPLY = process.argv.slice(2).includes('--apply');
const ACTIVE_STATUSES = new Set(['CONFIRMED', 'LOCKED']);
const LOCKED_WINDOW_STATUSES = new Set(['CONFIRMED', 'SPLIT']);
const SOURCE_WINDOW = 'eng_budget';           // 档位真源：工程预算窗口
const BACKFILL_TARGETS = ['mat_budget', 'labor_budget'];
const AUDIT_POINTER = 'BUDGET_WINDOW_POINTER_REPAIRED';
const AUDIT_TIER = 'BUDGET_WINDOW_TIER_BACKFILLED';
const PRINCIPAL = { userId: 'system-migration', role: 'ADMIN' };

const clone = (v) => JSON.parse(JSON.stringify(v));
const show = (v) => (v == null ? '(null)' : String(v));

function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function readConfig() {
  // 薄包装：调用点写的是 readConfig()，改名牵动更多地方而收益为零。
  // 真正实现在 lib/cloud_config.mjs（2026-12-11 收口，原 4 份同逻辑实现之一）。
  return readCloudConfig();
}

const newStore = (cfg) => new CloudStore({
  endpoint: cfg.endpoint,
  publishableKey: cfg.publishableKey,
  resourceId: cfg.resourceId,
  logger: console,
  debounceMs: 0, // 不留防抖窗口：落盘只由 flushNow 显式驱动
});

/* ================================= 扫描 ================================= */

/** 任务 1：指针一致性（纯计算，不做任何写入） */
function scanPointers(d) {
  const windows = Array.isArray(d.budgetWindows) ? d.budgetWindows : [];
  const books = Array.isArray(d.budgetBooks) ? d.budgetBooks : [];
  const patches = [];
  const conflicts = [];

  for (const w of windows) {
    if (!w || w.id == null) continue;
    const actives = books.filter((b) => b
      && ACTIVE_STATUSES.has(String(b.status))
      && String(b.groupCode) === String(w.groupCode)
      && String(b.windowType) === String(w.windowType));
    const current = w.currentBookId == null ? null : String(w.currentBookId);

    // 同窗口多条 active 违反 I1，指针该指谁无法判定 —— 不猜，交人工
    if (actives.length > 1) {
      conflicts.push({
        kind: 'pointer',
        windowId: String(w.id),
        what: `${w.groupCode}/${w.windowType}`,
        detail: `存在 ${actives.length} 条 active：${actives.map((b) => `${b.id}(${b.status})`).join(' , ')}，现值 ${show(current)}`,
      });
      continue;
    }

    const only = actives.length === 1 ? actives[0] : null;
    const expected = only ? String(only.id) : null;
    if (expected === current) continue;

    patches.push({
      window: w,
      snapshot: clone(w),                       // 改前快照：apply 后逐字段验证
      windowId: String(w.id),
      groupCode: w.groupCode,
      windowType: w.windowType,
      current,
      expected,
      activeBookStatus: only ? String(only.status) : null,
      basis: only ? `${only.status} 是唯一 active 版本` : '无 active 版本（CONFIRMED/LOCKED 均为空）',
    });
  }
  return { windows, books, patches, conflicts };
}

/**
 * 任务 2：把已定档组的 mat/labor 档位补齐到与 eng 一致。
 * 纯计算：**不创建窗口**（dry-run 不能写），只在 apply 阶段对 willCreate 的项调 ensureWindow。
 */
function scanTierBackfill(d) {
  const windows = Array.isArray(d.budgetWindows) ? d.budgetWindows : [];
  const patches = [];
  const conflicts = [];

  const engs = windows.filter((w) => w
    && String(w.windowType) === SOURCE_WINDOW
    && w.tierKey != null && String(w.tierKey).trim() !== '');

  for (const eng of engs) {
    const groupCode = String(eng.groupCode);
    const tierKey = String(eng.tierKey);
    const areaNum = Number(eng.area);
    const area = Number.isFinite(areaNum) && areaNum > 0 ? areaNum : null;

    for (const wt of BACKFILL_TARGETS) {
      const existing = windows.find((x) => x
        && String(x.groupCode) === groupCode && String(x.windowType) === wt) || null;

      // 已签约/已拆分的窗口不覆盖状态（那会动到合同）
      if (existing && LOCKED_WINDOW_STATUSES.has(String(existing.status))) {
        conflicts.push({
          kind: 'tier',
          windowId: String(existing.id),
          what: `${groupCode}/${wt}`,
          detail: `status=${existing.status}，不从 eng_budget 覆盖已签约窗口`,
        });
        continue;
      }

      const curTier = existing ? (existing.tierKey == null ? null : String(existing.tierKey)) : null;
      const curArea = existing && existing.area != null ? Number(existing.area) : null;
      const curStatus = existing ? String(existing.status) : null;

      // 幂等判定：已存在 + 同档 + 同面积（或 eng 无面积）+ 已是 NEGOTIATING → 无需变更
      const sameTier = existing != null && curTier === tierKey;
      const sameArea = area == null || curArea === area;
      const sameStatus = curStatus === 'NEGOTIATING';
      if (existing && sameTier && sameArea && sameStatus) continue;

      patches.push({
        groupCode,
        windowType: wt,
        existing,
        snapshot: existing ? clone(existing) : null,
        windowId: existing ? String(existing.id) : windowIdOf(groupCode, wt),
        willCreate: !existing,
        tierKey,
        area,
        previousTierKey: curTier,
        previousStatus: curStatus,
      });
    }
  }
  return { patches, conflicts, groupsScanned: engs.length };
}

/* ================================= 打印 ================================= */

function strWidth(s) {
  let n = 0;
  for (const ch of String(s)) n += /[\u4e00-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1;
  return n;
}

function printTable(head, rows) {
  if (!rows.length) {
    console.log('  （无）');
    return;
  }
  const widths = head.map((h, i) => Math.max(strWidth(h), ...rows.map((r) => strWidth(r[i]))));
  const pad = (s, n) => s + ' '.repeat(Math.max(0, n - strWidth(s)));
  console.log(`  ${head.map((h, i) => pad(h, widths[i])).join('  ')}`);
  console.log(`  ${widths.map((n) => '─'.repeat(n)).join('  ')}`);
  for (const r of rows) console.log(`  ${r.map((c, i) => pad(c, widths[i])).join('  ')}`);
}

function printConflicts(conflicts) {
  if (!conflicts.length) return;
  console.log('\n⚠ 冲突（脚本不猜，跳过，交人工裁决）：');
  for (const c of conflicts) {
    console.log(`  [${c.kind}] ${c.windowId} (${c.what})`);
    console.log(`      ${c.detail}`);
  }
}

/* ================================ 备份 ================================ */

function runBackup() {
  const parent = path.join(ROOT, 'output', 'cloud-backup', `repair-currentbook-${stamp()}`);
  fs.mkdirSync(parent, { recursive: true });
  const r = spawnSync(process.execPath, [BACKUP_SCRIPT, '--out', parent], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
  if (r.status !== 0) {
    const tail = `${r.stdout || ''}\n${r.stderr || ''}`.trim().split('\n').slice(-10).join('\n');
    throw new Error(`备份失败（退出码 ${r.status}），已中止写盘。尾部输出：\n${tail}`);
  }
  const dirs = fs.readdirSync(parent, { withFileTypes: true })
    .filter((x) => x.isDirectory())
    .map((x) => path.join(parent, x.name))
    .filter((x) => fs.existsSync(path.join(x, 'manifest.json')))
    .sort();
  if (!dirs.length) throw new Error(`备份脚本成功退出但未找到快照：${parent}`);
  const dir = dirs[dirs.length - 1];
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  console.log(`\n[R1] 云端快照：${dir}`);
  console.log(`[R1] ${man.totalArrayRows} 行 / ${man.collectionCount} 集合 / SHA-256 ${man.sha256}`);
  return dir;
}

/* ============================== 审计行构造 ============================== */

/** 下一个 audit 序号：取既有 aud-NNN 最大值 + 1（不写 counters，交给 engine 自愈） */
function nextAuditSeed(d) {
  let max = 0;
  for (const a of (Array.isArray(d.audit) ? d.audit : [])) {
    const m = /^aud-(\d+)$/.exec(String((a && a.id) || ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

/** 与 engine.audit() 逐字段同构；detail 落库前同样脱敏 */
function pushAudit(d, seed, action, target, detail, nowIso) {
  const row = {
    id: `aud-${String(seed).padStart(3, '0')}`,
    action,
    principalId: PRINCIPAL.userId,
    role: PRINCIPAL.role,
    target: String(target),
    detail: maskSensitive(JSON.stringify(detail)),
    createdAt: nowIso,
  };
  if (!Array.isArray(d.audit)) d.audit = [];
  d.audit.push(row);
  return row;
}

/* --------------------- 三槽位自检（dry-run 也跑） --------------------- */

/**
 * 该组「已拆的工程预算书」的 split —— 与 `GET /api/v2/budget/windows` 的 pickSplitBook 同口径：
 * 只认 eng_budget 且带 split 的书；生效态（CONFIRMED / LOCKED）优先，同态取 version 最大者；
 * 没有生效态就退回候选里版本最新的那本（保守兜底）。没有 → null（= 未拆分）。
 *
 * 【为什么在脚本里复刻一遍】engine 的 pickSplitBook 是端点内的局部闭包，import 不到。
 * 本脚本只读、一次性使用，就地复刻并保留同样的判据；**将来若该判据改动，两处要一起改**
 *（`grep -n pickSplitBook shared/engine.js`）。
 */
function splitOfGroup(d, groupCode) {
  const cands = (Array.isArray(d && d.budgetBooks) ? d.budgetBooks : [])
    .filter((b) => b && b.split && String(b.groupCode) === String(groupCode) && String(b.windowType) === 'eng_budget');
  if (!cands.length) return null;
  const active = cands.filter((b) => b.status === 'CONFIRMED' || b.status === 'LOCKED');
  const pool = active.length ? active : cands;
  return pool.reduce(
    (best, b) => ((Number(b.version) || 0) > (Number(best.version) || 0) ? b : best),
    pool[0],
  ).split;
}

/**
 * 用 windowsOfUser + windowAmountOf 断言 PG-001 三个槽位的最终形态。
 * 这两个函数与 `GET /api/v2/budget/windows` 是同一套实现，所以断言等价于「调接口看」，
 * 不需要起服务、也不需要登录。**dry-run 也跑**：它只读，能立刻回答「现在到底对不对」。
 *
 * 【F5 · 2026-12-16 按 M2 新契约更新】原断言是「三槽位金额统一 117760、basis 全 measured」。
 * M2 之后 mat/labor 在**未拆分**时返回 `null` + `amountSource='pending_split'`（不再给整屋总额），
 * 旧断言会对一份完全正确的数据 push problem → 诱导操作者把一次正确的修复回滚掉。
 * 现在按窗口分口径断言，**强度不降**：
 *   · eng_budget：永远 117760 + tier_total + measured（一处不符即报）；
 *   · mat/labor（未拆）：amountTotal === null 且 amountSource === 'pending_split' 且 basis null；
 *   · mat/labor（已拆）：mat = material + auxiliary、labor = labor（取自 split.lists），
 *     来源 split_material / split_labor，basis measured，且「mat + labor === eng 总额」这条
 *     独立不变量必须成立（PG-001 standard/128 下即 67,123 / 50,637 / 117,760）。
 *   · amountBasis：eng 必须 measured（area 继承自 eng 的 128）；mat/labor 在已拆时也必须
 *     measured、未拆时必须是 null。若变成 tier_default，说明 area 没继承过去 —— 照样报。
 *     （未拆时 mat/labor 的 area 继承由主流程里 `p.area` 的断言覆盖，这里不重复也不放松。）
 *
 * @returns {Array<object>} rows（含 amountSource，供上层打印/排查）
 */
function checkSlots(d, problems) {
  const slots = windowsOfUser(d, { role: 'ADMIN', groupIds: [] })
    .filter((s) => s.groupCode === 'PG-001');
  const split = splitOfGroup(d, 'PG-001');
  const rows = slots.map((s) => {
    const tierKey = s.window && s.window.tierKey != null ? String(s.window.tierKey) : null;
    const money = windowAmountOf(s.window, tierKey, split);
    return {
      windowType: s.windowType,
      exists: s.exists,
      tierKey,
      amountTotal: money.amountTotal,
      amountBasis: money.amountBasis,
      amountSource: money.amountSource,
    };
  });

  console.log('\n三槽位自检（windowsOfUser + windowAmountOf，与 GET /windows 同源）：');
  console.log(`  预算书拆分状态：${split ? '已拆（mat/labor 取各自清单金额）' : '未拆（mat/labor 待拆分，无金额）'}`);
  console.log('  windowType      exists  tierKey   amountTotal  amountBasis  amountSource');
  for (const r of rows) {
    console.log(`  ${r.windowType.padEnd(15)} ${String(r.exists).padEnd(7)} ${String(r.tierKey).padEnd(9)} ${String(r.amountTotal).padEnd(12)} ${String(r.amountBasis).padEnd(12)} ${r.amountSource}`);
  }

  if (rows.length !== 3) problems.push(`PG-001 槽位数应为 3，实际 ${rows.length}`);
  if (rows.some((r) => !r.exists)) problems.push('存在未创建的槽位（exists=false）—— 窗口没建出来');

  const tiers = [...new Set(rows.map((r) => r.tierKey))];
  if (tiers.length !== 1 || tiers[0] !== 'standard') problems.push(`三槽位档位应统一为 standard，实际 ${JSON.stringify(tiers)}`);

  const rowOf = (wt) => rows.find((r) => r.windowType === wt) || null;
  const eng = rowOf('eng_budget');

  // ① eng：整档总额口径 —— 与改前同等强度（少一个条件都不算过）
  if (!eng) {
    problems.push('缺少 eng_budget 槽位，无法核对整档总额');
  } else {
    if (eng.amountTotal !== 117760) problems.push(`eng_budget 金额应为 117760，实际 ${show(eng.amountTotal)}`);
    if (eng.amountSource !== 'tier_total') problems.push(`eng_budget 金额来源应为 tier_total，实际 ${show(eng.amountSource)}`);
    if (eng.amountBasis !== 'measured') {
      problems.push(`eng_budget amountBasis 应为 measured，实际 ${show(eng.amountBasis)}（area 可能没继承过去）`);
    }
  }

  // ② mat / labor：拆前待拆分（null）、拆后各自清单金额 —— 绝不允许回落整屋总额
  let matTotal = null;
  let laborTotal = null;
  for (const wt of BACKFILL_TARGETS) {
    const r = rowOf(wt);
    if (!r) { problems.push(`缺少 ${wt} 槽位`); continue; }
    if (!split) {
      if (r.amountTotal !== null) {
        problems.push(`${wt} 未拆分时金额应为 null（不得给整屋总额），实际 ${show(r.amountTotal)}`);
      }
      if (r.amountSource !== 'pending_split') {
        problems.push(`${wt} 未拆分时金额来源应为 pending_split，实际 ${show(r.amountSource)}`);
      }
      if (r.amountBasis !== null) {
        problems.push(`${wt} 未拆分时 amountBasis 应为 null，实际 ${show(r.amountBasis)}`);
      }
      continue;
    }
    // 已拆：期望值取自 split.lists（不是硬编码，天然跟着档位/面积走）
    const lists = split.lists && typeof split.lists === 'object' ? split.lists : {};
    const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const expect = wt === 'mat_budget'
      ? (num(lists.material && lists.material.amount) != null && num(lists.auxiliary && lists.auxiliary.amount) != null
        ? num(lists.material.amount) + num(lists.auxiliary.amount) : null)
      : num(lists.labor && lists.labor.amount);
    const expectSource = wt === 'mat_budget' ? 'split_material' : 'split_labor';
    if (r.amountTotal !== expect) {
      problems.push(`${wt} 拆分后金额应为 ${show(expect)}（取自 split.lists），实际 ${show(r.amountTotal)}`);
    }
    if (r.amountSource !== expectSource) {
      problems.push(`${wt} 拆分后金额来源应为 ${expectSource}，实际 ${show(r.amountSource)}`);
    }
    if (r.amountBasis !== 'measured') {
      problems.push(`${wt} 拆分后 amountBasis 应为 measured，实际 ${show(r.amountBasis)}（area 可能没继承过去）`);
    }
    if (wt === 'mat_budget') matTotal = r.amountTotal; else laborTotal = r.amountTotal;
  }

  // ③ 独立不变量（已拆时）：材料+辅材 与 劳务 两张清单之和 === 整档总额。
  //    PG-001 standard/128 下即 67,123 + 50,637 === 117,760。
  if (split && eng && matTotal != null && laborTotal != null && matTotal + laborTotal !== eng.amountTotal) {
    problems.push(`拆分后 mat + labor 应等于 eng 总额 ${show(eng.amountTotal)}，实际 ${show(matTotal + laborTotal)}`);
  }
  return rows;
}

/* ================================ 主流程 ================================ */

async function main() {
  const cfg = readConfig();
  const store = newStore(cfg);

  console.log('='.repeat(82));
  console.log(`  预算窗口数据修复  模式：${APPLY ? '【--apply 写盘】' : 'dry-run（只读）'}`);
  console.log(`  任务 1 指针修复（I4）  任务 2 补齐已定档组的 mat/labor 档位（P0-7 数据面）`);
  console.log(`  云端：${cfg.endpoint}`);
  console.log('='.repeat(82));

  process.stdout.write('\n载入云端全量（分页）... ');
  const d = await store.load();
  console.log(`${store.rowCount()} 行 / ${store.collectionCount()} 集合`);
  if (store.dirty) console.log('[注意] load() 触发了 __order 自愈（既有读路径行为），与本次修复无关');

  /* --- 诊断：全量口径，不按组截断 --- */
  const allArchives = Array.isArray(d.archives) ? d.archives : [];
  const verDist = {};
  for (const a of allArchives) {
    const k = String((a && a.version) || '(none)');
    verDist[k] = (verDist[k] || 0) + 1;
  }
  const typeDist = {};
  for (const a of allArchives) {
    const k = String((a && a.type) || '(none)');
    typeDist[k] = (typeDist[k] || 0) + 1;
  }
  console.log(`\n诊断（全量口径）：archives ${allArchives.length} 条`);
  console.log(`  version 分布：${JSON.stringify(verDist)}`);
  console.log(`  type 分布：${JSON.stringify(typeDist)}`);

  /* --- 扫描 --- */
  const ptr = scanPointers(d);
  const tier = scanTierBackfill(d);
  const conflicts = [...ptr.conflicts, ...tier.conflicts];

  const archivesBefore = allArchives.length;
  const booksBefore = new Map((Array.isArray(d.budgetBooks) ? d.budgetBooks : [])
    .map((b) => [String(b && b.id), JSON.stringify(b)]));
  const windowsBeforeCount = ptr.windows.length;

  console.log(`\n扫描：${windowsBeforeCount} 个窗口 / ${ptr.books.length} 本预算书 / 已定档的 eng 窗口 ${tier.groupsScanned} 个`);

  console.log(`\n【任务 1】指针修复（${ptr.patches.length} 处）：`);
  printTable(
    ['窗口 id', '现值 currentBookId', '期望值', '依据'],
    ptr.patches.map((p) => [p.windowId, show(p.current), show(p.expected), p.basis]),
  );

  console.log(`\n【任务 2】档位补齐（${tier.patches.length} 个窗口）：`);
  printTable(
    ['窗口 id', '动作', 'tierKey', 'area', 'status', '原档位', '来源'],
    tier.patches.map((p) => [
      p.windowId,
      p.willCreate ? '创建' : '补齐',
      p.tierKey,
      p.area == null ? '(不变)' : String(p.area),
      'NEGOTIATING',
      p.willCreate ? '(新建)' : show(p.previousTierKey),
      SOURCE_WINDOW,
    ]),
  );

  printConflicts(conflicts);

  /* --- 当前状态自检（只读，dry-run 也跑） --- */
  const preProblems = [];
  checkSlots(d, preProblems);
  if (preProblems.length) {
    console.log('\n⚠ 当前状态自检未通过（若尚未 --apply，这属预期）：');
    for (const x of preProblems) console.log(`  · ${x}`);
  } else {
    console.log('  ✅ 当前三槽位已符合目标形态（若还没 --apply 过，说明数据本来就是好的）');
  }

  const summary = `指针 ${ptr.patches.length} 处 / 档位补齐 ${tier.patches.length} 个窗口 / 冲突 ${conflicts.length} 个`;
  const exitForConflicts = conflicts.length > 0 ? 2 : 0;
  const totalChanges = ptr.patches.length + tier.patches.length;

  if (!APPLY) {
    console.log(`\n汇总：扫描 ${windowsBeforeCount} 个窗口 / ${summary}`);
    console.log('dry-run：未写入任何数据（加 --apply 才会写盘）');
    return exitForConflicts;
  }

  if (!totalChanges) {
    console.log(`\n汇总：扫描 ${windowsBeforeCount} 个窗口 / ${summary} —— 无需变更，未写盘。`);
    return exitForConflicts;
  }

  /* ---- 备份（写盘前必须成功） ---- */
  const backupDir = runBackup();

  /* ---- 应用 ---- */
  const nowIso = new Date().toISOString();
  let seed = nextAuditSeed(d);

  for (const p of ptr.patches) {
    p.window.currentBookId = p.expected;
    p.window.updatedAt = nowIso;
    pushAudit(d, seed, AUDIT_POINTER, p.windowId, {
      windowId: p.windowId,
      oldBookId: p.current,
      newBookId: p.expected,
      activeBookStatus: p.activeBookStatus,
      reason: 'I4 指针一致性修复',
    }, nowIso);
    seed += 1;
  }

  const createdIds = [];
  for (const p of tier.patches) {
    let w = p.existing;
    if (!w) {
      w = ensureWindow(d, p.groupCode, p.windowType, { now: () => nowIso });
      if (!w) throw new Error(`创建窗口失败：${p.groupCode}/${p.windowType}`);
      createdIds.push(String(w.id));
    }
    w.tierKey = p.tierKey;
    if (p.area != null) w.area = p.area;
    // status 与定档端点保持一致：同一个「已定档」事实不能在不同组有两种 status
    w.status = 'NEGOTIATING';
    w.updatedAt = nowIso;
    pushAudit(d, seed, AUDIT_TIER, String(w.id), {
      windowId: String(w.id),
      windowType: p.windowType,
      tierKey: p.tierKey,
      area: p.area,
      previousTierKey: p.previousTierKey,
      source: SOURCE_WINDOW,
      // created 区分「新建窗口」与「给已有窗口补字段」—— 事后追查时两者含义不同：
      // 新建说明该组从来只有 eng 窗口（旧代码只写 eng），补字段说明窗口早就在但档位漏了。
      created: p.willCreate,
    }, nowIso);
    seed += 1;
  }

  console.log(`\n[写盘] 指针 ${ptr.patches.length} 处 + 档位 ${tier.patches.length} 个窗口（其中新建 ${createdIds.length} 个）+ 审计 ${totalChanges} 条 ...`);
  store.flush();
  const t0 = Date.now();
  await store.flushNow();
  if (store.dirty !== false) {
    console.error('[3] flushNow 后仍为 dirty：写入未完成，请重跑；备份见上方快照目录');
    return 3;
  }
  console.log(`[写盘] flushNow 完成：dirty=false，耗时 ${Date.now() - t0}ms`);

  /* ---- 复核：新连接重读，验证「只改了该改的」 ---- */
  console.log('\n复核：新连接重读云端 ...');
  const verify = newStore(cfg);
  const after = await verify.load();
  const problems = [];

  if ((Array.isArray(after.archives) ? after.archives.length : 0) !== archivesBefore) {
    problems.push(`archives 条数变化：${archivesBefore} → ${(after.archives || []).length}（只读集合被动了）`);
  }
  for (const b of (Array.isArray(after.budgetBooks) ? after.budgetBooks : [])) {
    const before = booksBefore.get(String(b.id));
    if (before === undefined) problems.push(`budgetBooks 多出 ${b.id}`);
    else if (before !== JSON.stringify(b)) problems.push(`budgetBooks 的 ${b.id} 被改动（只读集合被动了）`);
  }
  if ((after.budgetBooks || []).length !== booksBefore.size) problems.push('budgetBooks 条数变化');

  for (const p of ptr.patches) {
    const w = (after.budgetWindows || []).find((x) => String(x.id) === p.windowId);
    if (!w) { problems.push(`窗口 ${p.windowId} 消失`); continue; }
    if (show(w.currentBookId) !== show(p.expected)) {
      problems.push(`窗口 ${p.windowId} 指针未生效：期望 ${show(p.expected)} 实际 ${show(w.currentBookId)}`);
    }
    const before = p.snapshot || {};
    for (const k of Object.keys(w)) {
      if (k === 'currentBookId' || k === 'updatedAt') continue;
      if (JSON.stringify(w[k]) !== JSON.stringify(before[k])) problems.push(`窗口 ${p.windowId} 的 ${k} 被意外改动`);
    }
  }
  for (const p of tier.patches) {
    const w = (after.budgetWindows || []).find((x) => String(x.id) === p.windowId);
    if (!w) { problems.push(`窗口 ${p.windowId} 未被创建`); continue; }
    if (String(w.tierKey) !== p.tierKey) problems.push(`窗口 ${p.windowId} 档位未生效：${show(w.tierKey)} ≠ ${p.tierKey}`);
    if (w.status !== 'NEGOTIATING') problems.push(`窗口 ${p.windowId} 状态未生效：${w.status}`);
    if (p.area != null && Number(w.area) !== p.area) problems.push(`窗口 ${p.windowId} 面积未生效：${show(w.area)} ≠ ${p.area}`);
    // 既有窗口：除 tierKey/area/status/updatedAt 外其余字段不得变
    if (p.snapshot) {
      for (const k of Object.keys(w)) {
        if (['tierKey', 'area', 'status', 'updatedAt'].includes(k)) continue;
        if (JSON.stringify(w[k]) !== JSON.stringify(p.snapshot[k])) problems.push(`窗口 ${p.windowId} 的 ${k} 被意外改动`);
      }
    }
  }

  /* ---- 三槽位自检：走 windowsOfUser + windowAmountOf（与 GET /windows 同一套实现） ---- */
  checkSlots(after, problems);

  /* ---- 行数对账：应只新增「新建窗口数 + 审计行数」 ---- */
  const rowsBefore = store.rowCount();
  const rowsAfter = verify.rowCount();
  const expectedDelta = createdIds.length + totalChanges;
  console.log(`\n行数对账：${rowsBefore} → ${rowsAfter}（实际 +${rowsAfter - rowsBefore}，预期 +${expectedDelta} = 新建窗口 ${createdIds.length} + 审计 ${totalChanges}）`);
  if (rowsAfter - rowsBefore !== expectedDelta) {
    console.log('  ⚠ 与预期不符 —— 可能期间有别的写入方在写（服务在跑），请对照前后快照确认不是本脚本多写');
  }

  const auditAfter = {
    pointer: (after.audit || []).filter((a) => a.action === AUDIT_POINTER).length,
    tier: (after.audit || []).filter((a) => a.action === AUDIT_TIER).length,
  };
  console.log(`  窗口数 ${windowsBeforeCount} → ${(after.budgetWindows || []).length}（新建 ${createdIds.length} 个）`);
  console.log(`  budgetBooks ${(after.budgetBooks || []).length} ｜ archives ${(after.archives || []).length}（应为 ${archivesBefore}）`);
  console.log(`  审计累计：${AUDIT_POINTER} ${auditAfter.pointer} 条 / ${AUDIT_TIER} ${auditAfter.tier} 条`);

  console.log(`\n汇总：指针 ${ptr.patches.length} 处已改 / 档位 ${tier.patches.length} 个窗口已补齐 / 冲突 ${conflicts.length} 个`);
  if (problems.length) {
    console.log('\n⚠ 复核发现问题（请立即用上方快照回滚）：');
    for (const x of problems) console.log(`  · ${x}`);
    return 3;
  }
  console.log('✅ 复核通过：budgetBooks 与 archives 逐字节未变；窗口只改了允许的字段；审计两种动作分开写入。');
  console.log(`回滚入口：node scripts/restore_cloud_snapshot.mjs "${path.join(backupDir, 'cloud-full.json')}" --apply --i-understand-this-overwrites-cloud`);

  return conflicts.length ? 2 : 1;
}

// 【F5 · 2026-12-16】入口加 isMain 守卫并导出 checkSlots：
// 自检逻辑要能被单测锁住（tests/test_budget_mask_v2.mjs 会 import 它，用假数据验「M2 之后
// 一份正确的三槽位不会再被报成 problem」）。守卫写法与仓内其它脚本一致
//（如 scripts/md_watch_check.mjs、scripts/cleanup_ai_workflow_20261209.mjs）。
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main()
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error('\n[执行失败]', e && e.message ? e.message : e);
      if (e && e.stack) console.error(e.stack.split('\n').slice(0, 5).join('\n'));
      process.exit(3);
    });
}

export { checkSlots, splitOfGroup };
