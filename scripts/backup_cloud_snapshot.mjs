/**
 * 云端全量备份脚本（迁移前必备）
 *
 * 用途
 * ----
 * 在「组数 90→30 云端迁移」等不可逆操作之前，把云端库完整导出为可校验的本地快照，
 * 确保任何一步出错都能回滚。这是体检报告中「当前零可用备份」的直接补救。
 *
 * 为什么复用 CloudStore.load()
 * ---------------------------
 * 云端 records 表由 SDK 分页返回（单次上限约 1000 行），本项目实测 1501 行。
 * CloudStore._fetchRows() 已实现完整分页 + 重试 + 错误归一化，直接复用它可避免
 * 自行分页导致的「只备份了一部分」这类致命遗漏。
 *
 * 产物（默认写入 output/cloud-backup/<时间戳>/）
 * ---------------------------------------------
 *   cloud-full.json          完整文档（与 store.json 同构，可直接用于还原）
 *   records.ndjson           逐行原文（collection/id/data），便于按行审计
 *   app_meta.ndjson          元数据逐键原文（含 __order / counters / sessions）
 *   manifest.json            行数统计、每集合计数、哈希、时间戳
 *   cloud-full.sha256        快照自身哈希（LF 换行，可直接 sha256sum -c）
 *
 * 用法
 * ----
 *   node scripts/backup_cloud_snapshot.mjs
 *   node scripts/backup_cloud_snapshot.mjs --out D:\backup\cloud
 *   node scripts/backup_cloud_snapshot.mjs --verify <快照目录>   # 只校验，不拉取
 *
 * 安全
 * ----
 * 快照含 passwordHash / sessions 明文，属敏感数据。脚本会在完成后打印醒目警告，
 * 请勿提交仓库、勿外发。建议备份完成后立即转存项目目录之外。
 */

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { CloudStore } from '../shared/cloud_store.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLOUD_CONFIG = path.join(ROOT, 'config', 'cloud.json');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function readConfig() {
  if (!fs.existsSync(CLOUD_CONFIG)) {
    throw new Error(`未找到 ${CLOUD_CONFIG}，无法确定云端连接参数`);
  }
  const cfg = JSON.parse(fs.readFileSync(CLOUD_CONFIG, 'utf8'));
  if (!cfg.endpoint || !cfg.publishableKey) {
    throw new Error('config/cloud.json 缺少 endpoint 或 publishableKey');
  }
  return cfg;
}

/** 只校验已有快照，不联网 */
function verifyOnly(dir) {
  const manPath = path.join(dir, 'manifest.json');
  const zipPath = path.join(dir, 'cloud-full.json');
  if (!fs.existsSync(manPath) || !fs.existsSync(zipPath)) {
    console.error(`[校验] 目录缺少 manifest.json 或 cloud-full.json: ${dir}`);
    return 1;
  }
  const man = JSON.parse(fs.readFileSync(manPath, 'utf8'));
  const buf = fs.readFileSync(zipPath);
  const actual = sha256(buf);
  const ok = actual === man.sha256;
  console.log(`[校验] 文件      : ${zipPath}`);
  console.log(`[校验] 期望 SHA  : ${man.sha256}`);
  console.log(`[校验] 实际 SHA  : ${actual}`);
  console.log(`[校验] 结果      : ${ok ? 'PASS' : 'FAIL'}`);
  if (!ok) return 1;

  // 复核行数
  const doc = JSON.parse(buf.toString('utf8'));
  let rows = 0;
  for (const [k, v] of Object.entries(doc)) {
    if (Array.isArray(v)) rows += v.length;
  }
  console.log(`[校验] 集合行数  : ${rows}（清单记录 ${man.totalArrayRows}）`);
  return rows === man.totalArrayRows ? 0 : 1;
}

async function main() {
  const argv = process.argv.slice(2);
  const vi = argv.indexOf('--verify');
  if (vi >= 0) {
    return verifyOnly(path.resolve(argv[vi + 1] || '.'));
  }

  const oi = argv.indexOf('--out');
  const outBase = oi >= 0 ? path.resolve(argv[oi + 1]) : path.join(ROOT, 'output', 'cloud-backup');
  const target = path.join(outBase, stamp());
  fs.mkdirSync(target, { recursive: true });

  const cfg = readConfig();
  console.log('============================================================');
  console.log('  云端全量备份');
  console.log('------------------------------------------------------------');
  console.log(`  endpoint : ${cfg.endpoint}`);
  console.log(`  输出目录 : ${target}`);
  console.log('============================================================\n');

  const store = new CloudStore({
    endpoint: cfg.endpoint,
    publishableKey: cfg.publishableKey,
    resourceId: cfg.resourceId,
    logger: console,
  });

  process.stdout.write('[1/4] 拉取云端全量（含分页）... ');
  const t0 = Date.now();
  const doc = await store.load();
  const ms = Date.now() - t0;
  console.log(`完成 ${(ms / 1000).toFixed(1)}s`);

  // 【关键】CloudStore.load() 会把 app_meta.__order 合并进数组顺序后从 doc 中剥离，
  // 导致直接序列化 doc 时 __order 为 null。但 __order 是「集合顺序 + 空集合存在性」的唯一载体
  // （云端实测 20,502 B），丢失它会让还原后的数组顺序错乱。
  // 因此单独从 app_meta 直读原始 __order 并写回备份，保证可完整还原。
  //
  // 【防御 2026-12-04】__order 不能混进 doc 的顶层业务键，否则备份产物会「自带触发 21000 的形状」：
  // 任何未做剔除的还原方（旧版脚本、第三方工具、手工构造的导入）拿到这份快照，
  // 都会在 CloudStore._drain() 里对同一 key upsert 两次而报
  //   DATABASE_21000: ON CONFLICT DO UPDATE command cannot affect row a second time
  // 做法：把它放进独立的 __meta 容器（__meta.__order），与业务集合彻底隔离。
  //   · 备份仍完整保留 __order（可审计、可追溯顺序来源）
  //   · 顶层不再出现 __order，故「直接把这个 doc 交给 replace()」这种朴素用法也不会炸
  //   · 还原脚本同时兼容两种形态（旧版顶层 __order / 新版 __meta.__order），向后兼容
  process.stdout.write('[1b/4] 单独拉取 app_meta.__order ... ');
  let rawOrder = null;
  try {
    const { data: orderRows, error: orderErr } = await store._db
      .from('app_meta')
      .select('key,value')
      .eq('key', '__order');
    if (orderErr) throw orderErr;
    const row = Array.isArray(orderRows) ? orderRows[0] : null;
    if (row && row.value) {
      rawOrder = row.value;
      console.log(`完成（${JSON.stringify(rawOrder).length} B，${Object.keys(rawOrder).length} 个集合键）`);
    } else {
      console.log('未找到（云端本来就没有 __order）');
    }
  } catch (e) {
    console.log(`读取失败：${e && e.message ? e.message : e}`);
  }
  if (rawOrder) {
    // 放入独立容器，不污染顶层业务键空间
    if (!doc.__meta || typeof doc.__meta !== 'object' || Array.isArray(doc.__meta)) {
      doc.__meta = {};
    }
    doc.__meta.__order = rawOrder;
  }

  // 统计（__meta 是脚本自用的元信息容器，不是业务元数据键，统计时排除）
  const perCollection = {};
  let totalArrayRows = 0;
  for (const [k, v] of Object.entries(doc)) {
    if (Array.isArray(v)) {
      perCollection[k] = v.length;
      totalArrayRows += v.length;
    }
  }
  const metaKeyList = Object.keys(doc).filter(
    (k) => k !== '__meta' && !Array.isArray(doc[k]) && doc[k] !== null && doc[k] !== undefined,
  );

  process.stdout.write('[2/4] 写出 cloud-full.json ... ');
  const jsonBuf = Buffer.from(JSON.stringify(doc, null, 2), 'utf8');
  fs.writeFileSync(path.join(target, 'cloud-full.json'), jsonBuf);
  console.log(`${(jsonBuf.length / 1024 / 1024).toFixed(2)} MB`);

  process.stdout.write('[3/4] 写出 records.ndjson / app_meta.ndjson ... ');
  const recLines = [];
  const metaLines = [];
  for (const [k, v] of Object.entries(doc)) {
    if (Array.isArray(v)) {
      for (const row of v) {
        recLines.push(JSON.stringify({ collection: k, id: row && row.id, data: row }));
      }
    } else if (k === '__meta') {
      // 脚本自用的元信息容器：把其中的 __order 拆成独立审计行，便于人工核对，
      // 但不作为 app_meta 键写入（它不是云端 app_meta 的真实键）
      if (v && typeof v === 'object' && v.__order) {
        metaLines.push(JSON.stringify({ key: '__order', value: v.__order, _note: 'from __meta.__order（备份侧保留，还原时由 _drain 重建）' }));
      }
    } else {
      metaLines.push(JSON.stringify({ key: k, value: v }));
    }
  }
  fs.writeFileSync(path.join(target, 'records.ndjson'), recLines.join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(target, 'app_meta.ndjson'), metaLines.join('\n') + '\n', 'utf8');
  console.log(`${recLines.length} 行 / ${metaLines.length} 元数据键`);

  process.stdout.write('[4/4] 写出 manifest.json / sha256 ... ');
  const manifest = {
    createdAt: new Date().toISOString(),
    endpoint: cfg.endpoint,
    applicationId: cfg.applicationId,
    resourceId: cfg.resourceId,
    pullDurationMs: ms,
    totalArrayRows,
    collectionCount: Object.keys(perCollection).length,
    perCollection,
    metaKeys: metaKeyList,
    hasOrder: Boolean(rawOrder),
    orderBytes: rawOrder ? JSON.stringify(rawOrder).length : 0,
    bytes: jsonBuf.length,
    sha256: sha256(jsonBuf),
    recordsNdjsonLines: recLines.length,
    note: '含 passwordHash / sessions 明文，属敏感数据，勿提交勿外发',
  };
  fs.writeFileSync(path.join(target, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  fs.writeFileSync(path.join(target, 'cloud-full.sha256'), `${manifest.sha256}  cloud-full.json\n`, 'utf8');
  console.log('完成\n');

  // 汇总
  console.log('------------------------------------------------------------');
  console.log(`  集合数      : ${manifest.collectionCount}`);
  console.log(`  数组行数    : ${totalArrayRows}`);
  console.log(`  元数据键    : ${manifest.metaKeys.length}`);
  console.log(`  __order     : ${manifest.hasOrder ? '已备份 ' + manifest.orderBytes + ' B（' + Object.keys(rawOrder).length + ' 集合）' : '无'}`);
  console.log(`  SHA-256     : ${manifest.sha256}`);
  console.log('  Top 集合：');
  Object.entries(perCollection)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .forEach(([k, v]) => console.log(`    ${k.padEnd(22)} ${v}`));
  console.log('------------------------------------------------------------');
  console.log('\n下一步（务必执行）：');
  console.log('  1) 校验快照完整性：');
  console.log(`     node scripts/backup_cloud_snapshot.mjs --verify "${target}"`);
  console.log('  2) 把整个目录复制到项目之外（防项目目录被误删）：');
  console.log(`     ${target}`);
  console.log('\n⚠️  该快照包含 passwordHash、sessions 明文 token 等敏感数据。');
  console.log('    禁止提交到版本库、禁止外发，用完请妥善保管或销毁。\n');

  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error('\n[备份失败]', e && e.message ? e.message : e);
    if (e && e.stack) console.error(e.stack.split('\n').slice(0, 5).join('\n'));
    process.exit(1);
  });
