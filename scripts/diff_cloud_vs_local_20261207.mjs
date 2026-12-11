/**
 * 对比云端数据与本地 data/store.json 的逐集合差异（只读，不写任何数据）
 *
 * 用法：node scripts/diff_cloud_vs_local_20261207.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CloudStore } from '../shared/cloud_store.js';
// 云端配置路径收口到 scripts/lib/cloud_config.mjs（2026-12-11）。
// 只替换路径来源，本文件自己的 JSON.parse 与错误处理保持不变 ——
// 各脚本对「配置缺失」的处置不同（有的继续跑、有的退出），不能统一成 readCloudConfig。
import { CLOUD_CONFIG_PATH } from './lib/cloud_config.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const cfg = JSON.parse(fs.readFileSync(CLOUD_CONFIG_PATH, 'utf8'));

const store = new CloudStore({
  applicationId: cfg.applicationId,
  endpoint: cfg.endpoint,
  publishableKey: cfg.publishableKey,
  resourceId: cfg.resourceId,
});
await store.load();
const cloud = store.data;
const local = JSON.parse(fs.readFileSync(path.join(root, 'data', 'store.json'), 'utf8'));

const size = (v) => (Array.isArray(v) ? v.length : (v && typeof v === 'object' ? Object.keys(v).length : 0));

console.log('=== 集合级差异（云端 vs 本地 store.json）===');
console.log('集合'.padEnd(26) + '云端'.padStart(8) + '本地'.padStart(8) + '差'.padStart(8));
const rows = [];
let tc = 0, tl = 0;
for (const k of sortedKeys(cloud, local)) {
  const nc = size(cloud[k]);
  const nl = size(local[k]);
  tc += nc; tl += nl;
  if (nc !== nl) rows.push({ k, nc, nl, d: nc - nl });
}
for (const r of rows.sort((a, b) => Math.abs(b.d) - Math.abs(a.d))) {
  console.log(r.k.padEnd(26) + String(r.nc).padStart(8) + String(r.nl).padStart(8) + String(r.d > 0 ? `+${r.d}` : r.d).padStart(8));
}
console.log('');
console.log('合计'.padEnd(26) + String(tc).padStart(8) + String(tl).padStart(8) + String(tc - tl > 0 ? `+${tc - tl}` : tc - tl).padStart(8));

function sortedKeys(a, b) {
  return [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])].sort();
}
