/**
 * 补清 projectIds 里的已删测试组引用（PG-031~PG-037）
 *
 * 背景：cleanup_test_groups_20261205.mjs 只摘了 groupIds（:79-84），
 * 漏了 projectIds —— 5 个 pma 账号的 projectIds 仍挂着已删的组。
 *
 * 影响评估（已核实，非紧急）：
 *   · engine.js:1320 用 d.projects.filter(p => projectIds.includes(p.id))
 *     遍历的是 d.projects，已删组不在其中 → 不会产生幽灵项
 *   · engine.js:5342 / :5438 是白名单判断，多余值只会让白名单更宽，
 *     而目标组不存在，后续必然 404
 *   → 功能无误，但属脏数据，应清
 *
 * 用法：
 *   node scripts/fix_project_ids_20261207.mjs            # 预览（dry-run）
 *   node scripts/fix_project_ids_20261207.mjs --apply    # 实际写入
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_SET = new Set(['PG-031', 'PG-032', 'PG-033', 'PG-034', 'PG-035', 'PG-036', 'PG-037']);
const APPLY = process.argv.includes('--apply');
// 【2026-12-07 归档修正】本脚本原在 scripts/ 下，路径是 '../data/'。
// 移入 scripts/_oneoff/ 后需多退一级，否则会找 scripts/data/ 而报「找不到」。
const dataDir = fileURLToPath(new URL('../../data/', import.meta.url));
const storePath = path.join(dataDir, 'store.json');

if (!fs.existsSync(storePath)) {
  console.error(`找不到 ${storePath}`);
  process.exit(1);
}

const d = JSON.parse(fs.readFileSync(storePath, 'utf8'));
const accounts = Array.isArray(d.groupAccounts) ? d.groupAccounts : [];
const liveGroups = new Set((d.groups || []).map((g) => String(g.code)));

const changes = [];
for (const a of accounts) {
  const before = Array.isArray(a.projectIds) ? a.projectIds.slice() : [];
  // 只摘测试组，其他引用一律保留（不动正常数据）
  const after = before.filter((c) => !TEST_SET.has(String(c)));
  const removed = before.filter((c) => TEST_SET.has(String(c)));
  if (removed.length) {
    changes.push({ id: a.id, username: a.username, before, after, removed });
  }
}

console.log(`【待清 projectIds 的账号】${changes.length} 个`);
for (const c of changes) {
  console.log(`  ${c.username} (${c.id})`);
  console.log(`    before: ${JSON.stringify(c.before)}`);
  console.log(`    after : ${JSON.stringify(c.after)}`);
  const ghosts = c.removed.filter((x) => !liveGroups.has(String(x)));
  console.log(`    移除  : ${JSON.stringify(c.removed)}${ghosts.length ? `  (其中 ${ghosts.length} 个指向不存在的组)` : ''}`);
}

// 顺带体检：所有账号里还有没有指向不存在组的引用
const strayAll = [];
for (const a of accounts) {
  const bad = (a.projectIds || []).filter((x) => !TEST_SET.has(String(x)) && !liveGroups.has(String(x)));
  if (bad.length) strayAll.push({ u: a.username, bad });
}
if (strayAll.length) {
  console.log(`\n⚠️ 另有 ${strayAll.length} 个账号的 projectIds 指向不存在的组（不在本次 TEST_SET 内，未处理）：`);
  for (const s of strayAll) console.log(`   ${s.u}: ${JSON.stringify(s.bad)}`);
} else {
  console.log('\n✓ TEST_SET 之外无其他悬空引用');
}

if (!changes.length) {
  console.log('✓ 无残留，无需修改');
  process.exit(0);
}

if (!APPLY) {
  console.log('\n（dry-run，未写入。加 --apply 实际执行）');
  process.exit(0);
}

// 备份后写入
const backupPath = path.join(dataDir, `store.backup.projectids.${Date.now()}.json`);
fs.copyFileSync(storePath, backupPath);
console.log(`\n已备份 → ${path.basename(backupPath)}`);

for (const c of changes) {
  const a = accounts.find((x) => x.id === c.id);
  if (a) a.projectIds = c.after;
}
fs.writeFileSync(storePath, JSON.stringify(d, null, 2), 'utf8');

// 复核
const left = accounts.filter((a) => (a.projectIds || []).some((c) => TEST_SET.has(String(c))));
console.log(`${left.length === 0 ? '✓' : '✗'} projectIds 残留  ${left.length === 0 ? '无' : left.map((a) => a.username).join(',')}`);
