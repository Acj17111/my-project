/**
 * 云端全量还原脚本（配合 backup_cloud_snapshot.mjs 使用）
 *
 * ⚠️ 本脚本会**修改线上数据**，且是**全量整份替换**：CloudStore.replace(doc) 会把云端
 *    全部集合覆盖成快照内容，云端多出的行按「所有权」删除。跑之前必须确认快照是最新的。
 *    还原前必须先停写（否则停写期间别人写的行会残留）。
 *
 * 还原路径：这本身就是还原脚本；要撤销一次还原，只能用**另一份更旧的快照再还原一次**
 *    （先 `node scripts/backup_cloud_snapshot.mjs` 备一份当前状态，才有回头路）。
 *
 * 用途
 * ----
 * 影响范围：云端全部集合被快照整份替换（CloudStore.replace），重点包括
 *   groups / groupMembers / groupAccounts / designatedMembers / budgetBooks /
 *   archives / audit / flowStates / sealedPackages 等。
 *
 * 把 backup_cloud_snapshot.mjs 产出的 cloud-full.json 完整写回云端，
 * 用于「迁移失败/数据损坏」时的回滚。这是迁移前必须准备好的救命手段。
 *
 * 工作方式（复用官方语义，不自行发明写入逻辑）
 * --------------------------------------------
 * 调用 CloudStore.replace(doc)，它内部：
 *   1. this.data = ensureV2Collections(clone(next))
 *   2. this._baseline = emptyBaseline()   ← 清空基线，强制全量重算
 *   3. flush() → _drain()：
 *      · 所有行按 (collection,id) upsert
 *      · 云端多出的行按「所有权」delete（所有权 = load() 时纳入 _cloudIds 的行）
 *      · app_meta.__order 由内存数组顺序自动重建并写回
 *      · 其余 meta 键（counters/sessions/accounts/...）逐键 upsert
 *
 * 关键安全事实（已读源码确认，不是推测）
 * ------------------------------------
 * · cloud_store.js:521 残留清理按「所有权」判定：只删 load() 时已存在的行（_cloudIds），
 *   别的写入方并发新增的行不会被误删。因此**还原前必须先停写**，否则停写期间别人写的行会残留。
 * · APPEND_ONLY_COLLECTIONS = {'audit','sealedPackages'} 永不删除（第 47 行），
 *   这意味着：**还原无法清理 cloud 端多出的 audit / sealedPackages 行**。
 *   --strict 模式下会单独统计并告警，需要人工用 SQL 处理。
 * · __order 由 _drain 依据内存数组顺序重建（cloud_store.js:488-541），
 *   所以只要 cloud-full.json 里数组顺序正确，还原后顺序即正确。备份已含 __order 原始值。
 *
 * 用法
 * ----
 *   # 1) 干跑（默认）：只读比对，不写任何数据
 *   node scripts/restore_cloud_snapshot.mjs output/cloud-backup/20261204-202812/cloud-full.json
 *
 *   # 2) 正式还原（必须显式 --apply，且必须 --i-understand-this-overwrites-cloud）
 *   node scripts/restore_cloud_snapshot.mjs <snapshot.json> --apply --i-understand-this-overwrites-cloud
 *
 *   # 3) 严格模式：除常规比对，另报告无法自动清理的只增集合残留
 *   node scripts/restore_cloud_snapshot.mjs <snapshot.json> --strict
 *
 * 退出码
 * ------
 *   0  干跑成功（无差异或差异已列出）／正式还原成功且校验通过
 *   1  参数/文件错误
 *   2  干跑发现差异但未 --apply（预期行为，非故障）
 *   3  恢复前后校验不一致（数据未达预期）
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CloudStore } from '../shared/cloud_store.js';
// 云端配置的读取与校验收口到 scripts/lib/cloud_config.mjs（2026-12-11）。
// 原来 scripts/ 下有 4 份逻辑相同的 readConfig()，只有错误文案有细微分叉。
// 若将来 cloud.json 增加必填字段，只改那个模块一处，四个高危脚本同时生效。
import { readCloudConfig } from './lib/cloud_config.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const APPEND_ONLY = new Set(['audit', 'sealedPackages']);

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith('--')));
const positional = argv.filter((a) => !a.startsWith('--'));
const snapPath = positional[0];
const APPLY = flags.has('--apply');
const CONFIRM = flags.has('--i-understand-this-overwrites-cloud');
const DRY = !APPLY;
const STRICT = flags.has('--strict');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readConfig() {
  // 保留本函数名作为薄包装：调用点写的是 readConfig()，
  // 改名会牵动更多地方，收益为零。真正的实现在 lib/cloud_config.mjs。
  return readCloudConfig();
}

/** 统计文档结构：{ collections: {name: count}, metaKeys: [...], totalRows } */
function summarize(doc) {
  const collections = {};
  const metaKeys = [];
  let totalRows = 0;
  for (const [k, v] of Object.entries(doc)) {
    if (Array.isArray(v)) {
      collections[k] = v.length;
      totalRows += v.length;
    } else if (k === '__meta') {
      // 备份脚本自用的元信息容器（内含 __order），不是云端 app_meta 的真实键，统计时跳过，
      // 否则差异比对会把它当成「元数据仅快照有」而误报。
      continue;
    } else if (v !== null && v !== undefined) {
      metaKeys.push(k);
    }
  }
  return { collections, metaKeys, totalRows };
}

/** 比对快照与当前云端 */
function diffSnapshots(snap, live) {
  const a = summarize(snap);
  const b = summarize(live);
  const lines = [];
  let add = 0;
  let del = 0;
  let same = 0;

  const allCols = new Set([...Object.keys(a.collections), ...Object.keys(b.collections)]);
  for (const col of allCols) {
    const sn = a.collections[col] || 0;
    const lv = b.collections[col] || 0;
    if (sn === lv) {
      same += 1;
      continue;
    }
    if (sn > lv) {
      add += sn - lv;
      lines.push(`  [需补写] ${col.padEnd(22)} 快照 ${String(sn).padStart(4)} / 云端 ${String(lv).padStart(4)}  → +${sn - lv}`);
    } else {
      del += lv - sn;
      const tag = APPEND_ONLY.has(col) ? '（只增集合，无法自动清理）' : '';
      lines.push(`  [需删除] ${col.padEnd(22)} 快照 ${String(sn).padStart(4)} / 云端 ${String(lv).padStart(4)}  → -${lv - sn}${tag}`);
    }
  }

  const metaA = new Set(a.metaKeys);
  const metaB = new Set(b.metaKeys);
  // __order 是特殊情况：CloudStore.load() 会把它合并进数组顺序后从 doc 中剥离
  // （见 cloud_store.js：orderMeta → 应用顺序 → 不再回填 doc），属于设计行为。
  // 快照里保留了原始 __order，云端 load 后的 doc 里没有，这不是差异，不应误报。
  const ORDER_KEY = '__order';
  const metaOnlySnap = [...metaA].filter((k) => !metaB.has(k) && k !== ORDER_KEY);
  const metaOnlyLive = [...metaB].filter((k) => !metaA.has(k) && k !== ORDER_KEY);
  if (metaOnlySnap.length) lines.push(`  [meta 仅快照有] ${metaOnlySnap.join(', ')}`);
  if (metaOnlyLive.length) lines.push(`  [meta 仅云端有] ${metaOnlyLive.join(', ')}（还原后会保留）`);

  return {
    a, b, lines, add, del, same,
    identical: a.totalRows === b.totalRows && lines.length === 0,
  };
}

async function main() {
  if (!snapPath) {
    console.error('用法: node scripts/restore_cloud_snapshot.mjs <cloud-full.json> [--apply --i-understand-this-overwrites-cloud] [--strict]');
    return 1;
  }
  const abs = path.resolve(snapPath);
  if (!fs.existsSync(abs)) {
    console.error(`[错误] 快照文件不存在: ${abs}`);
    return 1;
  }
  if (APPLY && !CONFIRM) {
    console.error('[拒绝执行] --apply 必须同时提供 --i-understand-this-overwrites-cloud');
    console.error('           这是不可逆操作：会覆盖云端全部行与元数据。');
    return 1;
  }

  // ── 读快照 + 自身完整性校验 ──────────────────────────────
  const buf = fs.readFileSync(abs);
  const snapSha = sha256(buf);
  const snap = JSON.parse(buf.toString('utf8'));

  console.log('============================================================');
  console.log('  云端还原 · ' + (DRY ? '干跑（只读，不写云端）' : '【正式写入】'));
  console.log('------------------------------------------------------------');
  console.log(`  快照文件 : ${abs}`);
  console.log(`  快照 SHA : ${snapSha}`);
  console.log(`  快照规模 : ${summarize(snap).totalRows} 行 / ${Object.keys(summarize(snap).collections).length} 集合`);
  console.log('============================================================\n');

  // 若同目录有 manifest，交叉核对哈希，防止拿错/损坏文件
  const manPath = path.join(path.dirname(abs), 'manifest.json');
  if (fs.existsSync(manPath)) {
    try {
      const man = JSON.parse(fs.readFileSync(manPath, 'utf8'));
      if (man.sha256 && man.sha256 !== snapSha) {
        console.error(`[错误] 快照 SHA 与 manifest 不符！`);
        console.error(`        manifest: ${man.sha256}`);
        console.error(`        实际    : ${snapSha}`);
        console.error('        请勿继续，先确认快照是否被篡改或损坏。');
        return 1;
      }
      console.log(`[校验] 与 manifest 哈希一致 ✓  (${man.createdAt})`);
      if (man.hasOrder === false) {
        console.warn('[警告] 该备份的 manifest 标记 hasOrder=false，__order 缺失，还原后数组顺序可能错乱。');
      }
    } catch (e) {
      console.warn(`[警告] manifest 解析失败，跳过交叉校验：${e.message}`);
    }
  }

  const cfg = readConfig();
  const store = new CloudStore({
    endpoint: cfg.endpoint,
    publishableKey: cfg.publishableKey,
    resourceId: cfg.resourceId,
    logger: console,
    debounceMs: 0, // 还原时禁用防抖，flush() 立即写
  });

  // ── 载入当前云端（建立所有权基线，delete 只作用于这些行）──
  process.stdout.write('[1/5] 载入当前云端（分页）... ');
  const live = await store.load();
  const liveSum = summarize(live);
  console.log(`${liveSum.totalRows} 行 / ${Object.keys(liveSum.collections).length} 集合`);

  // ── 基线守卫（数据层评审 P1-4d）────────────────────────────
  // 背景：备份目录曾同时存在 90 组与 30 组两代快照，且按目录名字母序 90 组恰好排在前面。
  // 选错目录执行 --apply 会把当前 30 组回滚成 90 组，并通过「所有权删除」删掉当前全部
  // groups/accounts/archives 行；而 audit 永不删除 → 90 组数据与 30 组时代审计混在一起，无法回滚。
  // 因此：快照的 groups 数与当前云端不一致时，默认硬拒绝，必须显式 --allow-baseline-change。
  const ALLOW_BASELINE = flags.has('--allow-baseline-change');
  const snapSum = summarize(snap);
  const snapGroups = snapSum.collections.groups || 0;
  const liveGroups = liveSum.collections.groups || 0;
  if (snapGroups !== liveGroups) {
    console.log('\n[基线守卫] 快照与当前云端的项目组数不同：');
    console.log(`  快照 groups = ${snapGroups}`);
    console.log(`  云端 groups = ${liveGroups}`);
    console.log(`  快照 totalRows = ${snapSum.totalRows} / 云端 totalRows = ${liveSum.totalRows}`);
    if (!ALLOW_BASELINE) {
      console.error('\n[拒绝执行] 这是「基线变更」类操作，不是常规还原。');
      console.error('  它会用快照的整体规模覆盖当前库，可能把当前基线回滚掉。');
      console.error('  请确认快照选对了目录（例如 _archive-90groups/ 下是历史 90 组快照）。');
      console.error('  如确实要做基线变更，请追加：--allow-baseline-change');
      return 1;
    }
    console.log('  → 已显式允许基线变更（--allow-baseline-change），继续。');
  } else {
    console.log(`[基线守卫] groups 一致（${snapGroups}），常规还原。`);
  }

  // ── 比对 ──────────────────────────────────────────────────
  console.log('\n[2/5] 差异比对：');
  const d = diffSnapshots(snap, live);
  if (d.lines.length === 0) {
    console.log('  无差异：云端与快照完全一致，无需还原。');
  } else {
    d.lines.forEach((l) => console.log(l));
    console.log(`\n  合计：需补写 ${d.add} 行 / 需删除 ${d.del} 行 / 一致集合 ${d.same} 个`);
  }

  // 只增集合残留（严格模式）
  if (STRICT) {
    console.log('\n[strict] 只增集合（audit/sealedPackages）残留检查：');
    let warned = false;
    for (const col of APPEND_ONLY) {
      const sn = d.a.collections[col] || 0;
      const lv = d.b.collections[col] || 0;
      if (lv > sn) {
        console.log(`  ${col}: 云端 ${lv} > 快照 ${sn}，多出 ${lv - sn} 行，还原不会删除（append-only 豁免）`);
        warned = true;
      }
    }
    if (!warned) console.log('  无残留 ✓');
  }

  // ── 干跑到此结束 ──
  if (DRY) {
    console.log('\n[3/5] 干跑结束 —— 未写入任何数据。');
    console.log('      若要正式还原，请追加：--apply --i-understand-this-overwrites-cloud');
    return d.identical ? 0 : 2;
  }

  // ── 正式还原 ──────────────────────────────────────────────
  console.log('\n[3/5] 写入云端（replace → upsert 全行 + 删除多余行 + 重建 __order）... ');

  // 【关键修复 2026-12-04】必须从 doc 中剔除 __order 再交给 replace()。
  // 原因：cloud_store.js 的 _drain() 会做两件事——
  //   ① 遍历 doc 的非数组键生成 metaUpserts（__order 会被当普通元数据键收进第 1 份）
  //   ② 依据内存数组顺序自动重建 __order 并再 push 一次（第 2 份）
  // 同一个 key 在一条 upsert 里出现两次 → Postgres 抛
  //   DATABASE_21000: ON CONFLICT DO UPDATE command cannot affect row a second time
  // 而 __order 本来就该由 _drain 依数组顺序自动重建，无需从快照传入。
  // 快照里保留 __order 的价值是「可读/可审计/顺序来源可追溯」，不是「需要原样写回」。
  //
  // 兼容两种快照形态（防止旧备份无法还原）：
  //   · 旧版：顶层 doc.__order          ← 早期 backup_cloud_snapshot.mjs 产物
  //   · 新版：doc.__meta.__order        ← 2026-12-04 后产物，与业务键隔离
  // 两者都要处理；__meta 容器整体也不能进 replace()，它是脚本自用元信息。
  const snapDoc = JSON.parse(JSON.stringify(snap));
  const hadLegacyOrder = Object.prototype.hasOwnProperty.call(snapDoc, '__order');
  const hadMetaOrder = Boolean(
    snapDoc.__meta && typeof snapDoc.__meta === 'object' && !Array.isArray(snapDoc.__meta) && snapDoc.__meta.__order,
  );
  if (hadLegacyOrder) delete snapDoc.__order;
  if (Object.prototype.hasOwnProperty.call(snapDoc, '__meta')) delete snapDoc.__meta;
  if (hadLegacyOrder || hadMetaOrder) {
    console.log(
      `      · 已剔除 __order（${hadLegacyOrder ? '顶层旧格式' : '__meta 新格式'}）` +
        '，由 _drain 依数组顺序自动重建，避免 21000 重复键',
    );
  }

  const t0 = Date.now();
  store.replace(snapDoc);
  await store.flushNow();
  console.log(`完成 ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  // ── 复核：重新从云端拉一遍，比对快照 ──
  console.log('\n[4/5] 复核：重新拉取云端... ');
  const verifyStore = new CloudStore({
    endpoint: cfg.endpoint,
    publishableKey: cfg.publishableKey,
    resourceId: cfg.resourceId,
    logger: console,
  });
  const after = await verifyStore.load();
  const afterSum = summarize(after);

  const mismatches = [];
  const allCols = new Set([...Object.keys(d.a.collections), ...Object.keys(afterSum.collections)]);
  for (const col of allCols) {
    const want = d.a.collections[col] || 0;
    const got = afterSum.collections[col] || 0;
    if (want !== got) mismatches.push(`${col}: 期望 ${want} 实际 ${got}`);
  }

  console.log('\n[5/5] 还原结果：');
  console.log(`  集合数   : ${Object.keys(afterSum.collections).length}（快照 ${Object.keys(d.a.collections).length}）`);
  console.log(`  总行数   : ${afterSum.totalRows}（快照 ${d.a.totalRows}）`);
  console.log(`  元数据键 : ${afterSum.metaKeys.length}（快照 ${d.a.metaKeys.length}）`);
  console.log(`  __order  : ${after.__order ? '已写回 ' + JSON.stringify(after.__order).length + ' B / ' + Object.keys(after.__order).length + ' 集合' : '缺失'}`);

  if (mismatches.length) {
    console.log('\n  ⚠️ 行数不一致：');
    mismatches.forEach((m) => console.log('    ' + m));
    console.log('\n  提示：audit / sealedPackages 属只增集合，还原不会删除云端多出的行，');
    console.log('        若不一致项集中在这两个集合，属预期行为，需人工 SQL 处理。');
    return 3;
  }

  console.log('\n  ✅ 还原完成，行数与快照一致。');
  console.log('  下一步：重启服务（node server/index.js）并校验 /api/health。');
  return 0;
}

main()
  .then((c) => process.exit(c))
  .catch((e) => {
    console.error('\n[还原失败]', e && e.message ? e.message : e);
    if (e && e.stack) console.error(e.stack.split('\n').slice(0, 6).join('\n'));
    console.error('\n提示：云端可能处于「部分写入」状态。请用备份快照重跑一次本脚本，');
    console.error('      或从 D:\\workbuddy\\_cloud-backup_20261204 取项目外副本。');
    process.exit(1);
  });
