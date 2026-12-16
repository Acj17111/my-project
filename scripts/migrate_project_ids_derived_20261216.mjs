#!/usr/bin/env node
/**
 * scripts/migrate_project_ids_derived_20261216.mjs
 * 方案 A 迁移：把云端 groupAccounts.projectIds 由「组编码」改为「v1 项目 id 派生集」
 *
 * ⚠️ 本脚本会**修改线上数据**（仅 --apply 时）：逐账号改写云端 records 表里
 *    collection='groupAccounts' 的 data.projectIds 字段（见下「目标范围」）。
 *    不加 --apply 即默认 dry-run，只读云端、只打印计划，**不写任何数据、不写任何文件**。
 *
 * 目标范围（只这些，其余一律不碰）
 * --------------------------------
 *   · collection = 'groupAccounts' 的全部 107 行（106 个业务池账号 + 1 个 usr-admin 镜像）
 *   · 每行**只改一个字段**：data.projectIds（其余字段逐字节不变）
 *   · 其他 24 个集合（groups / designatedMembers / groupMembers / audit / budgets …）
 *     一律只读、绝不写入；不新增行、不删除行
 *
 * 变更规则（与 shared/seed.js 的 legacyProjectIdsOf 同一口径）
 * ------------------------------------------------------------
 *   new.projectIds = legacyProjectIdsOf(account.groupIds)
 *   即 groupIds 里每个组 code 经 groups[].legacyProjectId 映射为 v1 项目 id（prj-*），
 *   去重保序；无 legacyProjectId 的组（PG-003~PG-030）贡献空集；ADMIN 镜像保持 []。
 *
 * 还原路径（回滚）
 * ---------------
 *   --apply 写入前先备份受影响账号的原始 projectIds 到
 *   data/cloud_projectids_backup_<时间戳>.json（{username, before}[]），
 *   需恢复原状时按该备份把 projectIds 逐账号写回云端即可
 *   （或对每条记录把 data.projectIds 恢复为备份中的 before 数组）。
 *   本脚本本身不提供 --rollback 开关，回滚用备份文件 + 同一写入路径（见文末「回滚手册」）。
 *
 * 安全约束（对应 R1~R6）
 * ---------------------
 *   R1 dry-run 默认：只有显式 --apply 才写云端；dry-run 不写文件、不建备份、不碰 store。
 *   R2 幂等：以「期望 projectIds 已等于账号当前 projectIds」判定跳过，重复跑不再产生变更。
 *   R3 字段白名单：写入前断言除 data.projectIds 外任何字段/任何行都没变（越界即抛错中止）。
 *   R4 先备份后写：--apply 时先落盘备份，再逐账号 upsert（只含改后的整条 data 行）。
 *   R5 写完 flushNow：用 CloudStore.flushNow() 等落盘排空，并重载云端复核。
 *   R6 复核失败不谎报：复核发现不一致即以非零退出码结束并打印差异。
 *
 * 用法
 * ----
 *   node scripts/migrate_project_ids_derived_20261216.mjs --dry-run     # 默认，只读报告
 *   node scripts/migrate_project_ids_derived_20261216.mjs --apply       # 备份 → 写云端 → 复核
 *   node scripts/migrate_project_ids_derived_20261216.mjs --verify-only # 只读：云端是否已是方案 A 口径
 *
 * 退出码：0 成功 / 1 失败（读云端失败、白名单越界、写入或复核不通过）
 *
 * 回滚手册
 * --------
 *   1) 停写：`node scripts/stop_service.mjs`（服务内存里仍是旧数据，不停会写回覆盖）
 *   2) 按 data/cloud_projectids_backup_<ts>.json 把每个 username 的 projectIds 写回 before
 *      （可复用本脚本的写路径：把 derive 结果替换成备份里的 before 再 apply）
 *   3) 重启：`node scripts/start_service.mjs`
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CloudStore } from '../shared/cloud_store.js';
import { legacyProjectIdsOf } from '../shared/seed.js';
import { readCloudConfig } from './lib/cloud_config.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const COLLECTION = 'groupAccounts';
const APPLY = process.argv.includes('--apply');
const VERIFY_ONLY = process.argv.includes('--verify-only');

/* ------------------------------ 云端连接 ------------------------------ */

function makeStore(cfg) {
  return new CloudStore({
    endpoint: cfg.endpoint,
    publishableKey: cfg.publishableKey,
    resourceId: cfg.resourceId,
    debounceMs: 0, // 不留防抖窗口：写盘由 flushNow 显式驱动（R5）
    logger: { log() {}, warn() {}, error() {} },
  });
}

/* ------------------------------ 校验工具 ------------------------------ */

const sameArr = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 从 groups 集合构造 code→legacyProjectId 映射（与 seed 的映射同一张表） */
function legacyMapOf(groups) {
  const m = new Map();
  for (const g of groups || []) {
    if (g && g.code && g.legacyProjectId) m.set(String(g.code), String(g.legacyProjectId));
  }
  return m;
}

/** 期望的 projectIds：经 groups[].legacyProjectId 派生，去重保序（与 seed.legacyProjectIdsOf 同口径） */
function expectedOf(acc, legacyMap) {
  if (!acc || acc.role === 'ADMIN') return [];
  const out = [];
  for (const g of acc.groupIds || []) {
    const pid = legacyMap.get(String(g));
    if (pid && !out.includes(pid)) out.push(pid);
  }
  return out;
}

/**
 * 与 seed 的导出版本交叉校验：两套实现结果必须一致。
 * 注意：seed.legacyProjectIdsOf 不知道账号 role，对 ADMIN 镜像（groupIds=30 组）会返回
 * prj-001/prj-002；而方案 A 口径下 ADMIN 的 projectIds 恒为 []（visibleProjects 对 ADMIN
 * 特判返回全部项目）。故 ADMIN 只校验「本地期望为 [] 且 seed 版至少包含其期望子集」。
 */
function crossCheck(acc, legacyMap) {
  const viaSeed = Array.isArray(acc.groupIds) ? legacyProjectIdsOf(acc.groupIds) : [];
  const viaMap = expectedOf(acc, legacyMap);
  if (acc && acc.role === 'ADMIN') return viaMap.length === 0;
  return sameArr(viaSeed, viaMap);
}

/* ------------------------------ 主流程 ------------------------------ */

async function main() {
  const cfg = readCloudConfig();
  console.log('='.repeat(72));
  console.log('方案 A 迁移 · groupAccounts.projectIds 派生（云端）');
  console.log('='.repeat(72));
  console.log(`模式      : ${APPLY ? '--apply（会写云端）' : VERIFY_ONLY ? '--verify-only（只读核对）' : '--dry-run（只读，默认）'}`);
  console.log(`云端      : ${cfg.endpoint}`);
  console.log(`目标集合  : ${COLLECTION}（只改 data.projectIds 一个字段）`);

  // ---- 只读加载云端 ----
  const store = makeStore(cfg);
  let d;
  try {
    d = await store.load();
  } catch (e) {
    console.error(`\n[失败] 读取云端失败：${e.message}`);
    process.exit(1);
  }

  const groups = Array.isArray(d.groups) ? d.groups : [];
  const legacyMap = legacyMapOf(groups);
  const accounts = Array.isArray(d[COLLECTION]) ? d[COLLECTION] : [];

  console.log(`\n[只读] groups=${groups.length} 条，其中带 legacyProjectId 的 ${legacyMap.size} 条：`
    + [...legacyMap.entries()].map(([c, p]) => `${c}→${p}`).join('，'));
  console.log(`[只读] ${COLLECTION}=${accounts.length} 条（业务池 ${accounts.filter((a) => a && a.role !== 'ADMIN').length} + ADMIN 镜像 ${accounts.filter((a) => a && a.role === 'ADMIN').length}）`);

  // ---- 计算计划（纯内存，不写） ----
  const plan = [];
  const crossMismatch = [];
  for (const a of accounts) {
    if (!a || !a.id) continue;
    if (!crossCheck(a, legacyMap)) crossMismatch.push(a.id);
    const before = Array.isArray(a.projectIds) ? a.projectIds.slice() : [];
    const after = expectedOf(a, legacyMap);
    plan.push({ id: String(a.id), username: String(a.username || a.id), role: String(a.role || ''), groupIds: Array.isArray(a.groupIds) ? a.groupIds.slice() : [], before, after, changed: !sameArr(before, after) });
  }
  const willChange = plan.filter((x) => x.changed);
  const unchanged = plan.filter((x) => !x.changed);

  if (crossMismatch.length) {
    console.error(`\n[失败] seed.legacyProjectIdsOf 与本地派生不一致：${crossMismatch.length} 个账号（${crossMismatch.slice(0, 5).join(', ')}）`);
    process.exit(1);
  }

  // ---- 输出计划 ----
  const dist = {};
  for (const x of plan) { const k = JSON.stringify(x.after); dist[k] = (dist[k] || 0) + 1; }
  console.log('\n── 派生结果分布（after）──');
  for (const [k, v] of Object.entries(dist).sort((a, b) => b[1] - a[1])) console.log(`  ${k}  × ${v}`);

  console.log(`\n── 变更计划：将改 ${willChange.length} 个账号 / 不变 ${unchanged.length} 个 ──`);
  for (const x of willChange) {
    console.log(`  ${x.username.padEnd(9)} ${x.role.padEnd(13)} before=${JSON.stringify(x.before)}  after=${JSON.stringify(x.after)}`);
  }
  if (unchanged.length) {
    console.log(`\n  不变账号（${unchanged.length} 个，示例）：`);
    for (const x of unchanged.slice(0, 10)) console.log(`  ${x.username.padEnd(9)} projectIds=${JSON.stringify(x.before)}`);
  }

  // 其它集合行数（只读，证明不触碰）
  console.log('\n── 其它集合（只读、不会写入）──');
  const cols = Object.keys(d).filter((k) => Array.isArray(d[k]));
  console.log(`  ${cols.length} 个数组集合，其中 ${COLLECTION} 会改；其余 ${cols.length - 1} 个不动（groups / designatedMembers / groupMembers / audit / budgets …）`);

  if (VERIFY_ONLY) {
    const ok = willChange.length === 0;
    console.log(`\n[verify-only] ${ok ? '✓ 云端已是方案 A 口径（无待改账号）' : `✗ 仍有 ${willChange.length} 个账号待改`}`);
    process.exit(ok ? 0 : 1);
  }

  if (!APPLY) {
    console.log('\n[dry-run] 未写入任何数据、未写任何文件。加 --apply 才会执行写入。');
    process.exit(0);
  }

  // ================= 以下仅 --apply =================

  // R4 先备份受影响账号的原始 projectIds
  const backupDir = path.join(ROOT, 'data');
  if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `cloud_projectids_backup_${Date.now()}.json`);
  const backupRows = plan.map((x) => ({ id: x.id, username: x.username, before: x.before }));
  fs.writeFileSync(backupPath, JSON.stringify(backupRows, null, 2), 'utf8');
  console.log(`\n[备份] 受影响账号原始 projectIds → ${path.relative(ROOT, backupPath)}（${backupRows.length} 条）`);

  // R3 只改 projectIds：在改之前记录每行的 JSON，改后逐行比对断言白名单
  const beforeJson = new Map(accounts.map((a) => [String(a.id), JSON.stringify(a)]));
  for (const a of accounts) {
    if (!a || !a.id) continue;
    a.projectIds = expectedOf(a, legacyMap);
  }
  let whitelistBad = 0;
  for (const a of accounts) {
    if (!a || !a.id) continue;
    const before = JSON.parse(beforeJson.get(String(a.id)));
    const after = JSON.parse(JSON.stringify(a));
    // 允许差异字段只有 projectIds
    const strip = (o) => { const c = { ...o }; delete c.projectIds; return JSON.stringify(c); };
    if (strip(before) !== strip(after)) whitelistBad += 1;
  }
  if (whitelistBad > 0) {
    console.error(`\n[失败] 字段白名单越界：${whitelistBad} 行的非 projectIds 字段被改动，已中止（未写云端）`);
    process.exit(1);
  }
  console.log('[R3] 字段白名单校验通过：只改 data.projectIds，其余字段逐字节不变');

  // R5 落盘
  const t0 = Date.now();
  try {
    store.flush();
    await store.flushNow();
  } catch (e) {
    console.error(`\n[失败] 云端写入失败：${e.message}`);
    process.exit(1);
  }
  if (store.dirty) {
    console.error('\n[失败] flushNow 返回后仍为 dirty，写入未完成，请立即检查云端');
    process.exit(1);
  }
  console.log(`[R5] flushNow 完成：dirty=false，耗时 ${Date.now() - t0}ms`);

  // R6 重载云端复核
  const check = makeStore(cfg);
  let cd;
  try {
    cd = await check.load();
  } catch (e) {
    console.error(`\n[失败] 复核重载云端失败：${e.message}`);
    process.exit(1);
  }
  const checkLegacy = legacyMapOf(cd.groups || []);
  const checkAcc = Array.isArray(cd[COLLECTION]) ? cd[COLLECTION] : [];
  const bad = checkAcc.filter((a) => a && a.id && !sameArr(Array.isArray(a.projectIds) ? a.projectIds : [], expectedOf(a, checkLegacy)));
  console.log(`\n[复核] 云端重载后：${COLLECTION}=${checkAcc.length} 条，projectIds 与期望不一致的账号：${bad.length}`);
  if (bad.length) {
    for (const a of bad.slice(0, 10)) console.log(`  ${a.username}: projectIds=${JSON.stringify(a.projectIds)} 期望=${JSON.stringify(expectedOf(a, checkLegacy))}`);
    console.error('\n[失败] 复核不一致，请检查云端');
    process.exit(1);
  }
  console.log('[复核] ✓ 云端已是方案 A 口径（全部账号 projectIds = legacyProjectIdsOf(groupIds)）');
  process.exit(0);
}

main().catch((e) => {
  console.error(`\n[失败] ${e && e.stack ? e.stack : e}`);
  process.exit(1);
});
