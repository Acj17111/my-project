/**
 * 补清云端 groupAccounts.projectIds 里的已删测试组引用（PG-031~PG-037）
 *
 * ⚠️ 本脚本会**修改线上数据**：--apply 时把 5 条 groupAccounts.projectIds 里的
 *    PG-031~PG-037 引用剔除后写回云端（只改这一个数组字段）。
 *    不加 --apply 时是 dry-run，只打印不写盘。
 *
 * 还原路径：--apply 时先把受影响账号的**原始 projectIds** 落盘为
 *    data/cloud_projectids_backup_<时间戳>.json（含每个 username 的 before 数组），
 *    需要回滚时按该备份把 projectIds 逐账号写回（即恢复原状）。
 *
 * 为什么不用 /api/admin/import：
 *   该端点走 store.replace() → 全量重写 1902 行。实测提交 412KB 请求体后
 *   服务进程被静默终止（日志无堆栈），导入未落库（DATA_IMPORT 审计为 0）。
 *   改用「只改 5 条记录 + flush」的最小写入，避免全量重写。
 *
 * 用法：
 *   node scripts/fix_cloud_project_ids_20261207.mjs           # 预览
 *   node scripts/fix_cloud_project_ids_20261207.mjs --apply   # 写入
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CloudStore } from '../shared/cloud_store.js';
import { CLOUD_CONFIG_PATH } from './lib/cloud_config.mjs';

const TEST_SET = new Set(['PG-031', 'PG-032', 'PG-033', 'PG-034', 'PG-035', 'PG-036', 'PG-037']);
const APPLY = process.argv.includes('--apply');
const root = fileURLToPath(new URL('../', import.meta.url));

const cfgPath = CLOUD_CONFIG_PATH;   // 路径来源收口到 lib/cloud_config.mjs（2026-12-11）
if (!fs.existsSync(cfgPath)) { console.error('缺少 config/cloud.json'); process.exit(1); }
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));

const store = new CloudStore({
  applicationId: cfg.applicationId,
  endpoint: cfg.endpoint,
  publishableKey: cfg.publishableKey,
  resourceId: cfg.resourceId,
});
await store.load();
const d = store.data;
const accounts = Array.isArray(d.groupAccounts) ? d.groupAccounts : [];
console.log(`云端 groupAccounts: ${accounts.length} 条`);

const changes = [];
for (const a of accounts) {
  const before = Array.isArray(a.projectIds) ? a.projectIds.slice() : [];
  const removed = before.filter((x) => TEST_SET.has(String(x)));
  if (removed.length) changes.push({ acc: a, username: a.username, before, removed, after: before.filter((x) => !TEST_SET.has(String(x))) });
}

console.log(`\n【待清 projectIds】${changes.length} 个账号`);
for (const c of changes) {
  console.log(`  ${c.username}`);
  console.log(`    before: ${JSON.stringify(c.before)}`);
  console.log(`    after : ${JSON.stringify(c.after)}`);
  console.log(`    移除  : ${JSON.stringify(c.removed)}`);
}

if (!changes.length) { console.log('\n✓ 无残留'); process.exit(0); }
if (!APPLY) { console.log('\n（dry-run，未写入。加 --apply 执行）'); process.exit(0); }

// 备份受影响账号的原始 projectIds
const backupPath = path.join(root, 'data', `cloud_projectids_backup_${Date.now()}.json`);
fs.writeFileSync(backupPath, JSON.stringify(changes.map((c) => ({ username: c.username, before: c.before })), null, 2), 'utf8');
console.log(`\n已备份受影响账号 → ${path.basename(backupPath)}`);

for (const c of changes) c.acc.projectIds = c.after;
store.flush();
// flush 是防抖异步的，等它排空
await new Promise((r) => setTimeout(r, 3000));

// 复核：重新从云端加载
const check = new CloudStore({
  applicationId: cfg.applicationId, endpoint: cfg.endpoint,
  publishableKey: cfg.publishableKey, resourceId: cfg.resourceId,
});
await check.load();
const left = (check.data.groupAccounts || []).filter((a) => (a.projectIds || []).some((x) => TEST_SET.has(String(x))));
console.log(`\n复核（重新加载云端）: 残留 ${left.length} 个${left.length ? ' → ' + left.map((a) => a.username).join(',') : ' ✓ 已清空'}`);
for (const u of ['pma001', 'pma004', 'pma010', 'pma011', 'pma012']) {
  const a = (check.data.groupAccounts || []).find((x) => x.username === u);
  if (a) console.log(`  ${u}: groupIds=${JSON.stringify(a.groupIds)} | projectIds=${JSON.stringify(a.projectIds)}`);
}
