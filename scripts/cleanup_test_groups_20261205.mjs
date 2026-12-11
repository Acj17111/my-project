/**
 * 一次性清理：删除屏 02 联调时产生的 7 个测试项目组（PG-031 ~ PG-037）
 *
 * ⚠️ 本脚本会**修改线上数据**：--apply 时真删 groups / groupMembers /
 *    designatedMembers / budgetBooks / flowStates 里这 7 个组的相关行，并追加一条审计。
 *    不加 --apply 时是 dry-run，只打印不写盘。
 *
 * 还原路径（本脚本**不自带备份**，删了就是删了）：执行前必须先用
 *    `node scripts/backup_cloud_snapshot.mjs` 拉一份云端全量快照。
 *    还原命令（整份恢复云端原状）：
 *    `node scripts/restore_cloud_snapshot.mjs <cloud-full.json> --apply
 *    --i-understand-this-overwrites-cloud`
 *    只想撤销这 7 个组的删除、不想整份还原时：用快照里的 groups 行按原 code 重新建组，
 *    再按快照回填 groupMembers / designatedMembers。
 *
 * 【为什么要脚本而不是手改】用户要求「回到 30 组干净基线」，这是对云端生产数据
 * 的结构性删除，必须可审计、可回滚、可重跑。手改一个 0.3MB 的 JSON 没有任何保障。
 *
 * 【审计保留，不删】这 7 个组产生过 28 条审计（建组 7 / 激活 5 / 提交 10 / 审核 6），
 * 它们记录的是「确实发生过的事」，删掉等于改写历史。本脚本只删组相关数据，
 * 并**追加**一条 `GROUP_TEST_DATA_CLEANED` 说明谁在什么时候清了哪些组，
 * 让「建过 → 测试过 → 清掉了」这条链完整可查。
 *
 * 【只删这 7 个编号】用白名单，不是「序号 > 30 就删」——后者在将来批量建组时会误伤。
 *
 * 用法：
 *   node scripts/cleanup_test_groups_20261205.mjs            # 默认 dry-run，只打印
 *   node scripts/cleanup_test_groups_20261205.mjs --apply    # 执行写盘
 *
 * 退出码：0 无变更 / 1 已应用 / 3 落盘失败
 *
 * 前置：**服务必须已停**，否则 engine 内存态会在下次 flush 时把删掉的组写回来。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CloudStore } from '../shared/cloud_store.js';
// 云端配置路径收口到 scripts/lib/cloud_config.mjs（2026-12-11）。
// 只替换路径来源，本文件自己的 JSON.parse 与错误处理保持不变 ——
// 各脚本对「配置缺失」的处置不同（有的继续跑、有的退出），不能统一成 readCloudConfig。
import { CLOUD_CONFIG_PATH } from './lib/cloud_config.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const APPLY = process.argv.includes('--apply');

/** 联调产生的测试组白名单（屏 02 端到端实测时建立） */
const TEST_CODES = ['PG-031', 'PG-032', 'PG-033', 'PG-034', 'PG-035', 'PG-036', 'PG-037'];
const TEST_SET = new Set(TEST_CODES);

const cfg = JSON.parse(fs.readFileSync(CLOUD_CONFIG_PATH, 'utf8'));
const store = new CloudStore({
  endpoint: cfg.endpoint,
  publishableKey: cfg.publishableKey,
  resourceId: cfg.resourceId,
  logger: console,
  debounceMs: 0,               // 落盘完全由 flushNow 显式驱动
});
await store.load();
const d = store.data;

const before = {
  groups: (d.groups || []).length,
  archives: (d.archives || []).length,
  budgetBooks: (d.budgetBooks || []).length,
  audits: (d.audit || []).length,
  designated: (d.designatedMembers || []).length,
  members: (d.groupMembers || []).length,
};

console.log('='.repeat(78));
console.log(`  测试组清理  模式：${APPLY ? '【--apply 写盘】' : 'dry-run（只读）'}`);
console.log(`  目标：${TEST_CODES.join(', ')}`);
console.log('='.repeat(78));
console.log('');
console.log(`清理前：groups=${before.groups}  designatedMembers=${before.designated}  groupMembers=${before.members}  archives=${before.archives}  budgetBooks=${before.budgetBooks}  audit=${before.audits}`);
console.log('');

/* ---------- 1. 找出要删的记录 ---------- */
const hitGroup = (g) => g && TEST_SET.has(String(g.code));
const hitById = (x, prefixes) => {
  if (!x || !x.id) return false;
  const id = String(x.id);
  return prefixes.some((p) => {
    const m = new RegExp(`^${p}-(\\d+)$`).exec(id);
    if (!m) return false;
    return TEST_SET.has(`PG-${String(Number(m[1])).padStart(3, '0')}`);
  });
};

const groupsToDel = (d.groups || []).filter(hitGroup);
const desigToDel = (d.designatedMembers || []).filter((x) => hitGroup(x) || TEST_SET.has(String(x.groupCode)) || hitById(x, ['desig']));
const membersToDel = (d.groupMembers || []).filter((x) => hitGroup(x) || TEST_SET.has(String(x.groupCode)) || hitById(x, ['grpmem']));

// 账号：摘 groupIds 与 projectIds，不删账号本身
//
// 【2026-12-07 修正】原版只摘 groupIds，漏了 projectIds —— 2026-12-05 实际执行后
// 5 个 pma 账号的 projectIds 仍挂着已删的 PG-031~037，靠 fix_cloud_project_ids 补修。
// 两个字段都要清：groupIds 管「我的项目组」列表，projectIds 管端点白名单
// （engine.js:1320 / :5342 / :5438），只清一个就留下悬空引用。
const accChanges = [];
for (const a of (d.groupAccounts || [])) {
  const gBefore = (a.groupIds || []).slice();
  const pBefore = (a.projectIds || []).slice();
  const gAfter = gBefore.filter((c) => !TEST_SET.has(String(c)));
  const pAfter = pBefore.filter((c) => !TEST_SET.has(String(c)));
  if (gAfter.length !== gBefore.length || pAfter.length !== pBefore.length) {
    accChanges.push({
      id: a.id, username: a.username, role: a.role,
      before: gBefore, after: gAfter,
      pBefore, pAfter,
    });
  }
}

console.log('【待删记录】');
console.log(`  groups              ${groupsToDel.length}  ${groupsToDel.map((g) => `${g.code}(${g.status})`).join(' ')}`);
console.log(`  designatedMembers   ${desigToDel.length}`);
console.log(`  groupMembers        ${membersToDel.length}`);
console.log('');
console.log('【待摘 groupIds / projectIds 的账号】');
for (const c of accChanges) {
  console.log(`  ${c.username.padEnd(10)} ${c.role.padEnd(14)}`);
  if (c.after.length !== c.before.length) {
    console.log(`    groupIds    ${c.before.join(',')}  →  ${c.after.join(',') || '(空)'}`);
  }
  if (c.pAfter.length !== c.pBefore.length) {
    console.log(`    projectIds  ${c.pBefore.join(',')}  →  ${c.pAfter.join(',') || '(空)'}`);
  }
}
console.log('');
console.log('【保留不动】');
console.log(`  审计            ${before.audits} 条全部保留（删审计 = 改写历史；本脚本会追加一条清理记录）`);
console.log(`  archives        ${before.archives} 条`);
console.log(`  budgetBooks     ${before.budgetBooks} 条`);
console.log('');

/* ---------- 2. 安全检查 ---------- */
const problems = [];
if (groupsToDel.length !== TEST_CODES.length) {
  problems.push(`预期删 ${TEST_CODES.length} 个组，实际匹配 ${groupsToDel.length} 个 —— 云端状态与预期不符，中止`);
}
const leftover = TEST_CODES.filter((c) => !groupsToDel.some((g) => g.code === c));
if (leftover.length) problems.push(`以下编号在云端不存在：${leftover.join(', ')}（可能已清理过）`);

if (problems.length) {
  console.log('【中止】');
  problems.forEach((p) => console.log('  ✗ ' + p));
  console.log('');
  console.log('未做任何修改。');
  process.exit(problems.every((p) => p.includes('不存在')) ? 0 : 2);
}

const expected = {
  groups: before.groups - groupsToDel.length,
  designated: before.designated - desigToDel.length,
  members: before.members - membersToDel.length,
  archives: before.archives,           // 必须不变
  budgetBooks: before.budgetBooks,     // 必须不变
};

if (!APPLY) {
  console.log('【dry-run 汇总】');
  console.log(`  将删 groups ${groupsToDel.length} / designatedMembers ${desigToDel.length} / groupMembers ${membersToDel.length}`);
  console.log(`  将改 ${accChanges.length} 个账号的 groupIds`);
  console.log(`  清理后应为：groups=${expected.groups}  designatedMembers=${expected.designated}  groupMembers=${expected.members}  archives=${expected.archives}（不变）  budgetBooks=${expected.budgetBooks}（不变）`);
  console.log('');
  console.log('未写入任何数据（加 --apply 才会写盘）。');
  process.exit(0);
}

/* ---------- 3. 执行 ---------- */
const at = new Date().toISOString();
d.groups = (d.groups || []).filter((g) => !hitGroup(g));
d.designatedMembers = (d.designatedMembers || []).filter((x) => !desigToDel.includes(x));
d.groupMembers = (d.groupMembers || []).filter((x) => !membersToDel.includes(x));
for (const c of accChanges) {
  const a = (d.groupAccounts || []).find((x) => x.id === c.id);
  if (a) { a.groupIds = c.after; a.projectIds = c.pAfter; }
}

// 审计只追加：记清「谁、何时、删了哪些、为什么」
if (!Array.isArray(d.audit)) d.audit = [];
const maxAud = (d.audit || []).reduce((m, x) => {
  const n = Number(String((x && x.id) || '').replace(/^aud-/, ''));
  return Number.isFinite(n) ? Math.max(m, n) : m;
}, 0);
d.audit.push({
  id: `aud-${maxAud + 1}`,
  action: 'GROUP_TEST_DATA_CLEANED',
  principalId: 'system-migration',
  role: 'ADMIN',
  target: TEST_CODES.join(','),
  detail: JSON.stringify({
    codes: TEST_CODES,
    removed: { groups: groupsToDel.length, designatedMembers: desigToDel.length, groupMembers: membersToDel.length },
    accountsAdjusted: accChanges.map((c) => c.username),
    reason: '屏 02 端到端联调产生的测试数据；用户要求回到 30 组干净基线',
    archivesUntouched: before.archives,
  }),
  createdAt: at,
});

console.log('【写盘】删除 groups/designatedMembers/groupMembers，追加清理审计 ...');
await store.flush();
await store.flushNow();
if (store.dirty !== false) {
  console.error('✗ flushNow 后仍为 dirty，写入未完成，请检查云端');
  process.exit(3);
}
console.log('✓ flushNow 完成：dirty=false');
console.log('');

/* ---------- 4. 新连接复核 ---------- */
const verify = new CloudStore({
  endpoint: cfg.endpoint,
  publishableKey: cfg.publishableKey,
  resourceId: cfg.resourceId,
  logger: { info() {}, warn() {}, error: console.error, debug() {} },
  debounceMs: 600_000,
});
await verify.load();
const v = verify.data;

const after = {
  groups: (v.groups || []).length,
  archives: (v.archives || []).length,
  budgetBooks: (v.budgetBooks || []).length,
  audits: (v.audit || []).length,
  designated: (v.designatedMembers || []).length,
  members: (v.groupMembers || []).length,
};

console.log('=== 复核（新连接重读云端）===');
const check = (label, got, want) => {
  const ok = got === want;
  console.log(`  ${ok ? '✓' : '✗'} ${label.padEnd(20)} ${got}${ok ? '' : `（预期 ${want}）`}`);
  return ok;
};
let allOk = true;
allOk = check('groups', after.groups, 30) && allOk;
allOk = check('designatedMembers', after.designated, before.designated - desigToDel.length) && allOk;
allOk = check('groupMembers', after.members, before.members - membersToDel.length) && allOk;
allOk = check('archives（不变）', after.archives, before.archives) && allOk;
allOk = check('budgetBooks（不变）', after.budgetBooks, before.budgetBooks) && allOk;
allOk = check('audit（+1）', after.audits, before.audits + 1) && allOk;

const remain = (v.groups || []).filter((g) => TEST_SET.has(String(g.code)));
console.log(`  ${remain.length === 0 ? '✓' : '✗'} 测试组是否已清空      ${remain.length === 0 ? '是' : remain.map((g) => g.code).join(',')}`);
allOk = allOk && remain.length === 0;

const accLeft = (v.groupAccounts || []).filter((a) => (a.groupIds || []).some((c) => TEST_SET.has(String(c))));
console.log(`  ${accLeft.length === 0 ? '✓' : '✗'} 账号 groupIds 残留    ${accLeft.length === 0 ? '无' : accLeft.map((a) => a.username).join(',')}`);
allOk = allOk && accLeft.length === 0;

const accLeftP = (v.groupAccounts || []).filter((a) => (a.projectIds || []).some((c) => TEST_SET.has(String(c))));
console.log(`  ${accLeftP.length === 0 ? '✓' : '✗'} 账号 projectIds 残留  ${accLeftP.length === 0 ? '无' : accLeftP.map((a) => a.username).join(',')}`);
allOk = allOk && accLeftP.length === 0;

// 兜底体检：任何账号的 projectIds / groupIds 若指向不存在的组，一并报出来
const liveCodes = new Set((v.groups || []).map((g) => String(g.code)));
const dangling = [];
for (const a of (v.groupAccounts || [])) {
  const badP = (a.projectIds || []).filter((c) => !liveCodes.has(String(c)));
  const badG = (a.groupIds || []).filter((c) => !liveCodes.has(String(c)));
  if (badP.length || badG.length) dangling.push({ u: a.username, badP, badG });
}
console.log(`  ${dangling.length === 0 ? '✓' : '✗'} 悬空组引用（任意）    ${dangling.length === 0 ? '无' : dangling.map((x) => x.u).join(',')}`);
for (const x of dangling) console.log(`      ${x.u}: projectIds${JSON.stringify(x.badP)} groupIds${JSON.stringify(x.badG)}`);
allOk = allOk && dangling.length === 0;

console.log('');
console.log(allOk ? '✅ 清理完成，已回到 30 组基线（archives / budgetBooks 未被波及）' : '✗ 复核未通过，请检查上面的 ✗ 项');
process.exit(allOk ? 1 : 3);
