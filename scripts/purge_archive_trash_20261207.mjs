/**
 * 回收站保留期清理：物理清除已删超过 N 天的档案（默认 90 天）
 *
 * 为什么需要这个脚本（服务启动时已经会清一次）：
 *   服务启动清理依赖「重启」。生产上若长期不重启，过期档案会一直占着 d.archives。
 *   本脚本供外部定时任务调用（Windows 任务计划 / cron 均可），无需重启服务。
 *
 *   ⚠️ 注意并发：脚本与运行中的服务各自持有一份内存数据。若服务在跑且期间有写操作，
 *      脚本 flush 会把服务未落盘的改动覆盖掉。因此：
 *        · 优先在服务停止时执行，或
 *        · 直接依赖服务自身的启动清理（重启即可）
 *      本脚本默认只做 dry-run，--apply 才写，就是提醒你确认这一点。
 *
 * 用法：
 *   node scripts/purge_archive_trash_20261207.mjs            # 预览（只读）
 *   node scripts/purge_archive_trash_20261207.mjs --apply    # 实际清除
 *   ARCHIVE_TRASH_RETENTION_DAYS=30 node scripts/... --apply # 临时改保留期
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CloudStore } from '../shared/cloud_store.js';
import { CLOUD_CONFIG_PATH } from './lib/cloud_config.mjs';
import { OpsEngine, ARCHIVE_TRASH_RETENTION_DAYS } from '../shared/engine.js';

const APPLY = process.argv.includes('--apply');
const DAYS = ARCHIVE_TRASH_RETENTION_DAYS;
const root = fileURLToPath(new URL('../', import.meta.url));

const cfgPath = CLOUD_CONFIG_PATH;   // 路径来源收口（2026-12-11）；本文件用 existsSync 决定 cloud/file 模式，
                                     // 故只替换路径、不改成 readCloudConfig（后者在文件缺失时会抛异常）
const useCloud = fs.existsSync(cfgPath);
let engine;

if (useCloud) {
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const store = new CloudStore({
    applicationId: cfg.applicationId,
    endpoint: cfg.endpoint,
    publishableKey: cfg.publishableKey,
    resourceId: cfg.resourceId,
  });
  await store.load();
  engine = new OpsEngine({ store });
  console.log('[purge] 数据源：云端（config/cloud.json）');
} else {
  engine = new OpsEngine();
  console.log('[purge] 数据源：本地 data/store.json');
}

const rows = Array.isArray(engine.d.archives) ? engine.d.archives : [];
const cutoff = new Date(Date.parse(engine.now()) - DAYS * 24 * 3600 * 1000).toISOString();
const expired = rows.filter((x) => x && x.deletedAt && String(x.deletedAt) < cutoff);

console.log(`[purge] 保留期：${DAYS} 天（截止 ${cutoff}）`);
console.log(`[purge] 档案总数 ${rows.length}，其中已删 ${rows.filter((x) => x && x.deletedAt).length}，过期待清 ${expired.length}`);

if (!expired.length) {
  console.log('[purge] 无需清理。');
  process.exit(0);
}
for (const x of expired) {
  console.log(`   ${x.id} | ${x.type} | 删于 ${x.deletedAt}`);
}

if (!APPLY) {
  console.log('\n[purge] 这是预览（dry-run），未写入任何数据。加 --apply 执行清除。');
  process.exit(0);
}

// 复用引擎方法，保证与「服务启动清理」完全同一套逻辑（含附件级联与审计）
const r = engine.purgeExpiredArchives(DAYS);
console.log(`\n[purge] 已清除 ${r.purged} 条：${r.ids.join(',')}`);
console.log('[purge] 已写 ARCHIVE_PURGE 审计。');
