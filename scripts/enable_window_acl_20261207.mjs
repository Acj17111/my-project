/**
 * 启用窗口准入开关（policyFlags.windowAcl = true）
 *
 * ⚠️ 本脚本会**修改线上数据**：--apply 时写入 policyFlags.windowAcl（只改这一个字段）。
 *    不加 --apply 时是 dry-run，只打印不写盘。
 *
 * 还原路径：`node scripts/enable_window_acl_20261207.mjs --disable --apply`
 *    —— 把 windowAcl 写回 false，即恢复原状（本脚本自带反向开关，不需要备份快照）。
 *
 * 为什么需要脚本：engine.js 的默认值只在「字段不是布尔值」时生效，
 * 云端存量已是 false，改代码默认值影响不到它。必须显式写库。
 *
 * 用法：
 *   node scripts/enable_window_acl_20261207.mjs           # 预览
 *   node scripts/enable_window_acl_20261207.mjs --apply   # 写入
 *   node scripts/enable_window_acl_20261207.mjs --disable # 回滚为 false
 *
 * 安全性：只改 policyFlags 一个字段 + flush，不动其他集合。
 * （不走 /api/admin/import —— 该端点 store.replace() 全量重写，实测会挂）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CloudStore } from '../shared/cloud_store.js';
// 云端配置路径收口到 scripts/lib/cloud_config.mjs（2026-12-11）。
// 只替换路径来源，本文件自己的 JSON.parse 与错误处理保持不变 ——
// 各脚本对「配置缺失」的处置不同（有的继续跑、有的退出），不能统一成 readCloudConfig。
import { CLOUD_CONFIG_PATH } from './lib/cloud_config.mjs';

const APPLY = process.argv.includes('--apply');
const DISABLE = process.argv.includes('--disable');
const TARGET = !DISABLE; // 默认 true；--disable 时写 false
const root = fileURLToPath(new URL('../', import.meta.url));
const cfg = JSON.parse(fs.readFileSync(CLOUD_CONFIG_PATH, 'utf8'));

const mk = () => new CloudStore({
  applicationId: cfg.applicationId, endpoint: cfg.endpoint,
  publishableKey: cfg.publishableKey, resourceId: cfg.resourceId,
});

const store = await mk();
await store.load();
const cur = store.data.policyFlags || {};
console.log('当前 policyFlags:', JSON.stringify(cur));
console.log(`目标 windowAcl: ${TARGET}`);
console.log();

if (cur.windowAcl === TARGET) {
  console.log('✓ 已是目标值，无需修改');
  process.exit(0);
}
if (!APPLY) {
  console.log('（dry-run，未写入。加 --apply 执行）');
  process.exit(0);
}

if (!store.data.policyFlags || typeof store.data.policyFlags !== 'object') store.data.policyFlags = {};
store.data.policyFlags.windowAcl = TARGET;
store.flush();
await new Promise((r) => setTimeout(r, 3000));

// 复核：新连接重新加载
const check = await mk();
await check.load();
const got = (check.data.policyFlags || {}).windowAcl;
console.log(`复核（重新加载云端）: windowAcl = ${got} ${got === TARGET ? '✓' : '✗'}`);
console.log();
console.log('⚠️ 服务进程内存里仍是旧值，必须重启服务才生效。');
