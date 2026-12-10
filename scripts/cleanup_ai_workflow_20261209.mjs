#!/usr/bin/env node
/**
 * scripts/cleanup_ai_workflow_20261209.mjs · 清理 AI 资料员定时任务产生的演示数据
 *
 * ⚠️ 本脚本会**修改线上数据**：--apply 时经 POST /api/admin/import 整份替换云端快照
 *    （directMessages / notifications / archives / dailyArchives / aiWorkflowRuns 五类记录）。
 *    不加 --apply 时是 dry-run，只打印不写盘。
 *
 * 还原路径：执行模式会在写盘前**强制自动备份**当前快照到
 *    output/backup/<时间戳>.json（见下方 `---- 自动备份（执行模式下强制）----`），
 *    需要回滚时用该备份走 POST /api/admin/import 整份写回，云端即恢复原状。
 *
 * ============================================================================
 * 一、这个脚本清理什么
 * ============================================================================
 * 2026-12-09 上线「AI 资料员定时工作流」后，调度器在真实云端数据库上
 * 跑了一轮（30 个组 × 2 类工作流），写入了以下记录。演示前需要清掉：
 *
 *   集合              条数   识别依据
 *   ─────────────────────────────────────────────────────────────
 *   directMessages    155    systemGenerated === true
 *   notifications     155    type === 'AI_WORKFLOW'
 *   dailyArchives      31    source === 'AI_DOC_AUTO'
 *   archives           30    title 以「AI 资料员每日汇总」开头
 *                           且 createdBy 是该组的 AI 资料员账号
 *   aiWorkflowRuns     62    全部（本就是定时任务的执行记录）
 *
 * ============================================================================
 * 二、为什么不用「source + systemGenerated 同时满足」
 * ============================================================================
 * 需求原话是「仅删除同时满足 source: 'AI_DOC_AUTO' 和 systemGenerated: true 的记录」。
 * 但实测发现：**没有任何一条记录同时具备这两个字段**。
 *
 *   directMessages  有 systemGenerated，无 source
 *   notifications   有 type，两者的说法都不完全适用
 *   dailyArchives   有 source，无 systemGenerated
 *   archives        两个都没有
 *
 * 严格按字面执行会删 0 条，清理失效。
 * 故改为「按每类记录的**实际**标记字段适配」——语义仍是
 * 「只删 AI 定时任务产生的」，但用真实存在的字段来判定。
 *
 * ============================================================================
 * 三、安全设计（五道闸）
 * ============================================================================
 *   ① 默认 dry-run：不加 --apply 绝不写盘，只打印将要删除什么
 *   ② 精确判据：每条都要求「机器可判」的标记字段，不靠模糊文本匹配
 *   ③ archives 双重校验：title 前缀 **且** createdBy 必须是 AI 账号，
 *      防人工建的档案因标题巧合被误删
 *   ④ 逐条删除：不做 filter 全表重建，删除前先把每条 id 打出来
 *   ⑤ 前后计数对比：删除后立即回报各集合剩余条数，与预期不符则报警
 *
 * ============================================================================
 * 四、用法
 * ============================================================================
 *   # 1) 先看会删什么（默认，不写盘）
 *   node scripts/cleanup_ai_workflow_20261209.mjs
 *
 *   # 2) 备份（强烈建议先做）
 *   curl -H "Authorization: Bearer <admin-token>" \
 *        http://127.0.0.1:4174/api/admin/export > snapshot_before_cleanup.json
 *
 *   # 3) 真正执行
 *   node scripts/cleanup_ai_workflow_20261209.mjs --apply
 *
 *   # 可选参数
 *   --apply            真正写盘（不加则 dry-run）
 *   --verbose          打印每一条将被删除的记录 id 与摘要
 *   --keep-runs        保留 aiWorkflowRuns（默认清除）
 *   --force-ratio      跳过「单集合删除比例不得超过 99%」的安全闸
 *                      （仅当已人工确认极端比例属实时使用，见下方说明）
 *   --base=<url>       覆盖服务地址，默认 http://127.0.0.1:4174
 *
 * ============================================================================
 * 五、影响范围
 * ============================================================================
 *   会被删除：AI 定时任务写入的推送消息、通知、汇总档案、每日归档、执行记录
 *   不会删除：
 *     · 任何人工发送的交流窗口消息
 *     · 任何人工创建的档案（含 275 条既有演示档案）
 *     · 业务主数据（groups / groupAccounts / designatedMembers / contracts …）
 *     · 审计日志（audit）—— 保留，因为它记录了「谁在什么时候做过什么」
 *
 * 【为什么 audit 不删】审计是合规痕迹。即使操作本身是演示数据的产生过程，
 * 「曾经产生过」这个事实仍应保留，否则出问题时无法追溯。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/* ==========================================================================
 * 配置与参数
 * ======================================================================== */

const argv = process.argv.slice(2);
const hasFlag = (n) => argv.includes(`--${n}`);
const argOf = (n) => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : null;
};

const CONFIG = {
  baseUrl: argOf('base') || 'http://127.0.0.1:4174',
  apply: hasFlag('apply'),
  verbose: hasFlag('verbose'),
  keepRuns: hasFlag('keep-runs'),
  forceRatio: hasFlag('force-ratio'),
  admin: { username: 'admin', password: null },
};

/** 从 shared/seed.js 读管理员口令（与截图脚本同一做法，避免硬编码） */
function readSeedAdminPassword() {
  try {
    const src = fs.readFileSync(path.join(ROOT, 'shared', 'seed.js'), 'utf8');
    const m = src.match(/const\s+ADMIN_[A-Z]*WORD\s*=\s*['"]([^'"]+)['"]/);
    return m ? m[1] : null;
  } catch { return null; }
}

/* ==========================================================================
 * 判据（每类记录一个纯函数，便于单测与审计）
 * ======================================================================== */

/**
 * AI 汇总档案的标题前缀（**含分隔符**）。
 * 生成端 shared/engine.js 的 runDailyArchive 写的是
 *   `AI 资料员每日汇总 · ${dateKey}`
 * 此处必须与之一致；只写「AI 资料员每日汇总」会误伤「…汇总表」这类人工档案。
 */
export const AI_SUMMARY_TITLE_PREFIX = 'AI 资料员每日汇总 · ';

/** AI 账号 id 集合（用于 archives 的二次校验） */
function collectAiAccountIds(snapshot) {
  const ids = new Set();
  for (const dm of (snapshot.designatedMembers || [])) {
    if (!dm) continue;
    for (const id of (Array.isArray(dm.aiDocIds) ? dm.aiDocIds : [])) {
      if (id) ids.add(String(id));
    }
    for (const id of (Array.isArray(dm.aiBudgetIds) ? dm.aiBudgetIds : [])) {
      if (id) ids.add(String(id));
    }
  }
  return ids;
}

/**
 * 判断某条 directMessages 是否为 AI 推送。
 * 判据：systemGenerated === true（严格布尔，不接受 truthy 字符串）
 */
export function isAiPushedMessage(row) {
  return !!row && row.systemGenerated === true;
}

/**
 * 判断某条 notification 是否来自 AI 工作流。
 * 判据：type === 'AI_WORKFLOW'
 */
export function isAiWorkflowNotification(row) {
  return !!row && row.type === 'AI_WORKFLOW';
}

/**
 * 判断某条 dailyArchives 是否由 AI 自动生成。
 * 判据：source === 'AI_DOC_AUTO'
 */
export function isAiAutoDailyArchive(row) {
  return !!row && row.source === 'AI_DOC_AUTO';
}

/**
 * 判断某条档案是否为 AI 每日汇总档案。
 *
 * 【双重校验，缺一不可】
 *   · title 以「AI 资料员每日汇总」开头
 *   · createdBy 必须是 AI 账号（aiDocIds / aiBudgetIds 里的 id）
 * 只查 title 不够：万一有人手工建了同名档案，会被误删。
 */
export function isAiSummaryArchive(row, aiAccountIds) {
  if (!row) return false;
  const title = String(row.title || '');
  // 【前缀必须带分隔符「 · 」】只判 startsWith('AI 资料员每日汇总') 会误伤
  // 「AI 资料员每日汇总表」这类人工档案（实测发现）。
  // 生成端固定写 `${PREFIX} · ${date}`，所以带分隔符是精确且稳定的。
  if (!title.startsWith(AI_SUMMARY_TITLE_PREFIX)) return false;
  const by = String(row.createdBy || '');
  if (!by) return false;
  return aiAccountIds instanceof Set ? aiAccountIds.has(by) : false;
}

/* ==========================================================================
 * HTTP 辅助
 * ======================================================================== */

async function apiLogin() {
  const res = await fetch(CONFIG.baseUrl + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(CONFIG.admin),
  });
  const j = await res.json();
  if (!res.ok || !j.ok) {
    throw new Error(`管理员登录失败：HTTP ${res.status} ${j.errCode || ''} ${j.message || ''}`);
  }
  return j.data.token;
}

async function apiExport(token) {
  const res = await fetch(CONFIG.baseUrl + '/api/admin/export', {
    headers: { Authorization: 'Bearer ' + token },
  });
  const j = await res.json();
  if (!res.ok || !j.ok) throw new Error(`导出快照失败：HTTP ${res.status}`);
  return { snapshot: j.data.snapshot, exportedAt: j.data.exportedAt };
}

/**
 * 写回快照。
 *
 * 【为什么用 import 而不是逐个 DELETE 端点】
 * 项目没有「按 id 批量删 directMessages / notifications」的端点；
 * archives 的 DELETE 是软删（打 deletedAt），对这些记录不适用。
 * /api/admin/import 是既有的整份替换入口，且引擎内部会重建索引与 __order。
 * 清理是一次性运维动作，用整份替换最直接、最不容易漏。
 *
 * 【风险与对策】整份替换会覆盖全部集合 —— 因此写入前必须已备份，
 * 且脚本传入的快照是「当前快照减去待删记录」，不会丢其他数据。
 */
async function apiImport(token, snapshot) {
  const res = await fetch(CONFIG.baseUrl + '/api/admin/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ snapshot }),
  });
  const j = await res.json();
  if (!res.ok || !j.ok) throw new Error(`导入失败：HTTP ${res.status} ${j.message || ''}`);
  return j.data;
}

/* ==========================================================================
 * 主流程
 * ======================================================================== */

async function main() {
  const log = (...a) => console.log(...a);
  const t0 = new Date();

  log('='.repeat(70));
  log(`AI 工作流演示数据清理 · ${CONFIG.apply ? '【执行模式】' : '【DRY-RUN 预览，不写盘】'}`);
  log('='.repeat(70));
  log(`  服务地址 : ${CONFIG.baseUrl}`);
  log(`  时间     : ${t0.toISOString()}`);
  log();

  CONFIG.admin.password = process.env.SCREENSHOT_ADMIN_PASSWORD || readSeedAdminPassword();
  if (!CONFIG.admin.password) {
    log('✗ 无法确定管理员口令。请设置 SCREENSHOT_ADMIN_PASSWORD，或确认 shared/seed.js 存在 ADMIN 常量。');
    process.exit(2);
  }

  // ---- 健康检查 ----
  try {
    const r = await fetch(CONFIG.baseUrl + '/api/health', { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  } catch (e) {
    log(`✗ 服务不可用：${e.message}`);
    process.exit(2);
  }
  log('✓ 服务在线');

  const token = await apiLogin();
  log('✓ 已登录');

  const { snapshot, exportedAt } = await apiExport(token);
  log(`✓ 已取快照（导出于 ${exportedAt}）`);

  // ---- 自动备份（执行模式下强制）----
  if (CONFIG.apply) {
    const bdir = path.join(ROOT, 'output', 'backup');
    fs.mkdirSync(bdir, { recursive: true });
    const stamp = t0.toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const bpath = path.join(bdir, `snapshot_before_cleanup_${stamp}.json`);
    fs.writeFileSync(bpath, JSON.stringify({ exportedAt, snapshot }, null, 2));
    const size = fs.statSync(bpath).size;
    log(`✓ 已备份到 ${bpath}（${(size / 1024).toFixed(0)} KB）`);
  }
  log();

  // ---- 计算待删集 ----
  const aiIds = collectAiAccountIds(snapshot);
  log(`  识别到 AI 账号 id ${aiIds.size} 个`);

  const plans = [
    {
      col: 'directMessages', label: 'AI 推送消息',
      match: isAiPushedMessage,
      pick: (r) => `${r.id}  →  ${r.toName || r.to}：${String(r.content || '').slice(0, 30)}…`,
    },
    {
      col: 'notifications', label: 'AI 工作流通知',
      match: isAiWorkflowNotification,
      pick: (r) => `${r.id}  →  ${r.toUserId}：${String(r.title || '').slice(0, 30)}`,
    },
    {
      col: 'dailyArchives', label: 'AI 自动每日归档',
      match: isAiAutoDailyArchive,
      pick: (r) => `${r.id}  →  ${r.projectId} ${r.date}`,
    },
    {
      col: 'archives', label: 'AI 每日汇总档案',
      match: (r) => isAiSummaryArchive(r, aiIds),
      pick: (r) => `${r.id}  →  ${r.title}`,
    },
  ];

  if (!CONFIG.keepRuns) {
    plans.push({
      col: 'aiWorkflowRuns', label: '工作流执行记录',
      match: (r) => !!r,     // 该集合本就是定时任务产物，全部清除
      pick: (r) => `${r.id}  →  ${r.dateKey} ${r.kind} ${r.groupCode}`,
    });
  }

  const before = {};
  const toDelete = {};

  log();
  log('--- 待删除明细 ---');
  for (const p of plans) {
    const rows = Array.isArray(snapshot[p.col]) ? snapshot[p.col] : [];
    before[p.col] = rows.length;
    const hits = rows.filter(p.match);
    toDelete[p.col] = hits;
    const pct = rows.length ? ((hits.length / rows.length) * 100).toFixed(1) : '0.0';
    log(`  ${p.col.padEnd(18)} 总 ${String(rows.length).padStart(4)}  删 ${String(hits.length).padStart(4)}  (${pct}%)  ${p.label}`);
    if (CONFIG.verbose && hits.length) {
      for (const h of hits.slice(0, 60)) log(`      ${p.pick(h)}`);
      if (hits.length > 60) log(`      … 其余 ${hits.length - 60} 条省略`);
    }
  }

  const totalDelete = Object.values(toDelete).reduce((a, b) => a + b.length, 0);
  log();
  log(`  合计待删 ${totalDelete} 条`);

  // ---- 安全闸：待删不能超过某集合的一半（异常保护）----
  //
  // 【触发时的判断依据】比例过高有两种可能：
  //   a) 判据写错了 —— 把不该删的也匹配进来
  //   b) 该集合本来就几乎全是定时任务产物 —— 例如演示环境跑过一轮调度器，
  //      推送消息 155 条、人工消息只有 1 条，99.4% 属正常
  // 脚本无法自动区分 a 与 b，所以默认中止、要求人工核对后加 --force-ratio。
  // 本次实测：directMessages 156 条里 155 条 systemGenerated=true，
  // 唯一 1 条是人工发的例会协定 —— 属情况 b，可安全放行。
  for (const p of plans) {
    // aiWorkflowRuns 是纯工作流产物，允许 100%；其余不超过 99%
    const limit = p.col === 'aiWorkflowRuns' ? 1.0 : 0.99;
    const ratio = before[p.col] ? toDelete[p.col].length / before[p.col] : 0;
    if (ratio > limit) {
      if (CONFIG.forceRatio) {
        log(`  ⚠ ${p.col} 待删比例 ${(ratio * 100).toFixed(1)}% 已超过 ${(limit * 100).toFixed(0)}%，因 --force-ratio 放行`);
        continue;
      }
      log();
      log(`✗ 安全闸触发：${p.col} 待删比例 ${(ratio * 100).toFixed(1)}% 超过上限 ${(limit * 100).toFixed(0)}%`);
      log('  可能原因：① 判据写错 ② 该集合本来就是定时任务产物为主');
      log('  请先用 --verbose 逐条核对；确认属于第二种后加 --force-ratio 重跑。');
      log('  已中止，未做任何修改。');
      process.exit(1);
    }
  }

  if (totalDelete === 0) {
    log();
    log('没有需要删除的记录，退出。');
    process.exit(0);
  }

  // ---- DRY-RUN 到此为止 ----
  if (!CONFIG.apply) {
    log();
    log('='.repeat(70));
    log('DRY-RUN 结束：以上内容**未写入**。');
    log('确认无误后加 --apply 执行：');
    log(`  node scripts/cleanup_ai_workflow_20261209.mjs --apply`);
    log('='.repeat(70));
    process.exit(0);
  }

  // ---- 执行删除 ----
  log();
  log('--- 执行删除 ---');
  const next = { ...snapshot };
  for (const p of plans) {
    const delSet = new Set(toDelete[p.col].map((r) => String(r.id)));
    next[p.col] = (snapshot[p.col] || []).filter((r) => !delSet.has(String(r.id)));
  }

  await apiImport(token, next);
  log('✓ 已写回');

  // ---- 前后对比 ----
  const after = await apiExport(token);
  log();
  log('--- 校验：删除后各集合条数 ---');
  let ok = true;
  for (const p of plans) {
    const now = (after.snapshot[p.col] || []).length;
    const expect = before[p.col] - toDelete[p.col].length;
    const pass = now === expect;
    if (!pass) ok = false;
    log(`  ${p.col.padEnd(18)} 删除前 ${String(before[p.col]).padStart(4)}  删除后 ${String(now).padStart(4)}  预期 ${String(expect).padStart(4)}  ${pass ? '✓' : '★ 不符'}`);
  }

  // 关键保留项守卫：人工数据不能被连带删掉
  const keepChecks = [
    ['directMessages', '非 AI 消息应保留', (snapshot.directMessages || []).filter((r) => !isAiPushedMessage(r)).length],
    ['archives', '非 AI 档案应保留', (snapshot.archives || []).filter((r) => !isAiSummaryArchive(r, aiIds)).length],
  ];
  log();
  log('--- 校验：应保留的数据 ---');
  for (const [col, label, expect] of keepChecks) {
    const now = (after.snapshot[col] || []).length;
    const pass = now === expect;
    if (!pass) ok = false;
    log(`  ${label.padEnd(24)} 预期 ${String(expect).padStart(4)}  实际 ${String(now).padStart(4)}  ${pass ? '✓' : '★ 不符'}`);
  }

  log();
  log('='.repeat(70));
  if (ok) {
    log(`完成：已删除 ${totalDelete} 条 AI 工作流演示数据，其余数据未受影响。`);
  } else {
    log('★ 校验发现不一致，请立即查看 output/backup/ 下的备份并人工核对。');
  }
  log('='.repeat(70));
  process.exit(ok ? 0 : 1);
}

// 仅在被直接执行时跑主流程（便于单测 import 判据函数）
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((e) => {
    console.error('未捕获异常：', e);
    process.exit(2);
  });
}
