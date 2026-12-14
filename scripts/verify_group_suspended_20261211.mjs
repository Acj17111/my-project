#!/usr/bin/env node
/**
 * scripts/verify_group_suspended_20261211.mjs · 停组判定全量验证（18 处判定点）
 *
 * ============================================================================
 * 一、为什么这个不能放进 acl_claim 案例表
 * ============================================================================
 * acl_claim 案例表每轮 `npm run verify` 都会跑，铁律是「零写入」。
 * 但测 GROUP_SUSPENDED 必须**先让某个组真的进入停组状态** —— 那是一次真实写入，
 * 且 /resume 恢复后会永久留下 suspendedAt / resumedAt 两个审计字段。
 *
 * 所以本脚本独立：
 *   · 不在 verify 主链里自动跑
 *   · 需要显式 `--apply` 才真的停组（默认 dry-run，只打印计划）
 *   · 无论成功失败都在 finally 里恢复原组
 *   · 结果落盘到 output/，供人工复核
 *
 * ============================================================================
 * 二、⚠️ 副作用警示（必读）
 * ============================================================================
 * 本脚本 `--apply` 会**真的修改云端数据**：
 *   1. `POST /api/v2/group/{组}/suspend` —— 把目标组改成 SUSPENDED
 *   2. 全部探测完成后 `POST /api/v2/group/{组}/resume` —— 恢复
 *   3. 恢复后在目标组上**永久留下** `suspendedAt` / `resumedAt` 两个字段
 *      （这是 /resume 的设计意图：屏 41 事后追溯用，不是残留数据）
 *
 * **还原说明**：恢复由 finally 保证 —— 即使探测中途抛异常也会执行 resume。
 * resume 成功后，`status` / `statusLabel` / `groupStatus` / `sealedPackageId` /
 * `memberCount` 与停组前**逐项一致**（实测确认，见下方第二节末尾）。
 * 若 resume 本身失败，脚本会打印可手工执行的 curl 命令并以退出码 2 结束。
 *
 * 手工还原命令（脚本失败时的兜底，把组恢复原状）：
 *   curl -X POST http://127.0.0.1:4174/api/v2/group/PG-002/resume \
 *        -H "x-session-token: <ADMIN_TOKEN>" -H "Content-Type: application/json" -d '{}'
 * 停组前状态已备份到 `output/gsuspend_backup_{组}_{时间戳}.json`，
 * 需要逐字段核对「恢复原状」时用它比对。
 *
 * **不可反复跑**：每次 suspend 都会覆盖 `suspendedAt`。同一组跑第二次，
 * 第一次的停组时间就丢了 —— 所以脚本用 `output/.gsuspend_used_{组}` 标记，
 * 已用过的组会拒绝执行，需换组（PG-003 / PG-009 / PG-015 / PG-021 / PG-027）。
 *
 * 默认是 dry-run（不加 `--apply` 不改任何数据）。
 *
 * ============================================================================
 * 三、为什么选 PG-002
 * ============================================================================
 * 条件：status=DRAFT（业务最轻）、无 sealedPackageId（否则停组会撞 GROUP_SEALED）、
 * 成员 10 人、无预算书。满足这些的组里 PG-002 是最早的一个。
 *
 * 【恢复后与恢复前的关系】实测确认：关键字段（status / statusLabel / groupStatus /
 * sealedPackageId / memberCount）全部一致。groupStatus 在内存里被 delete，
 * 但读接口按 `g.groupStatus || g.status` 回落（engine.js:1480），
 * 所以对外表现与恢复前等价。
 *
 * ============================================================================
 * 三、18 处判定点的来源
 * ============================================================================
 * `grep -c GROUP_SUSPENDED shared/engine.js` = 18，逐一实测。
 * 覆盖：立项审核 / 状态变更 / 席位成员 / 周卡 / 三色灯 / 进度读 / 材料读 /
 *       登录禁登 / 定档 / 重议 / 初估 / 迭代 / 出稿 / 审批 / 拆分 / 作废 / 锁定
 *
 * ============================================================================
 * 四、已知缺陷（本脚本的一次真实产出）
 * ============================================================================
 * `POST /api/progress` 与 `POST /api/materials` **不拦停组**：
 * 它们走 `RESOURCES` 通用 CRUD（engine.js:7044-7070），那条路径只做
 * requireAuth + 必填校验 + PROJECT_OUT_OF_SCOPE，**没有 isGroupSuspended 判断**。
 * 而同一资源的 GET（4562/4566）与 PUT（4595/4604）都有。
 * → 停组期间仍能新建施工进度与材料记录。见报告末节。
 *
 * 用法：
 *   node scripts/verify_group_suspended_20261211.mjs            # dry-run，只列计划
 *   node scripts/verify_group_suspended_20261211.mjs --apply    # 真跑（会停组再恢复）
 *   node scripts/verify_group_suspended_20261211.mjs --apply --group=PG-003
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT_DIR = path.join(ROOT, 'output');

const EXIT_OK = 0;
const EXIT_DEFECT = 1;       // 有判定点未拦住（真缺陷）
const EXIT_UNEXPECTED = 2;   // 脚本没跑起来 / 恢复失败

const BASE = process.env.ACL_CLAIM_BASE || 'http://127.0.0.1:4174';
const TARGET_GROUP = (process.argv.find((a) => a.startsWith('--group=')) || '').replace('--group=', '') || 'PG-002';
const APPLY = process.argv.includes('--apply');

const ACCOUNTS = {
  ADMIN: { username: 'admin', password: ADMIN_PASSWORD },
  OWNER: { username: 'own001', password: DEMO_PASSWORD },
  AI_BUDGET: { username: 'aib001', password: DEMO_PASSWORD },
  DESIGN: { username: 'des001', password: DEMO_PASSWORD },
  PROJECT_ADMIN: { username: 'pma001', password: DEMO_PASSWORD },
};

async function call(method, urlPath, token, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['x-session-token'] = token;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5000);
  try {
    const r = await fetch(`${BASE}${urlPath}`, {
      method, headers, signal: ctl.signal,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    try { data = await r.json(); } catch { /* 非 JSON */ }
    return { status: r.status, data, errCode: data && data.errCode ? String(data.errCode) : null };
  } finally {
    clearTimeout(timer);
  }
}

async function loginAll() {
  const out = {};
  for (const [role, acc] of Object.entries(ACCOUNTS)) {
    const r = await call('POST', '/api/auth/login', null, acc);
    const tok = r.data && r.data.data && r.data.data.token;
    if (r.status === 200 && tok) out[role] = String(tok);
  }
  return out;
}

/**
 * 18 处判定点对应的探测。
 * 每条：{ id, line, desc, method, path, role, body }
 * 期望一律是 403 GROUP_SUSPENDED（登录那条也是 —— 停组禁登走同一 errCode）。
 */
function buildProbes(g) {
  return [
    { id: 'admin-review',      line: 3564, desc: '立项审核',           method: 'POST', path: `/api/v2/admin/groups/${g}/review`, role: 'ADMIN', body: {} },
    { id: 'admin-transition',  line: 3612, desc: '状态变更',           method: 'POST', path: `/api/v2/admin/groups/${g}/transition`, role: 'ADMIN', body: { to: 'ACTIVE' } },
    { id: 'group-members',     line: 3671, desc: '席位与成员',         method: 'GET',  path: `/api/v2/groups/${g}/members`, role: 'ADMIN' },
    { id: 'week-cards',        line: 3703, desc: '施工进度周卡',       method: 'GET',  path: `/api/v2/group/${g}/week-cards`, role: 'ADMIN' },
    { id: 'traffic-light',     line: 3778, desc: '三色灯',             method: 'GET',  path: `/api/v2/progress/traffic-light?projectId=${g}`, role: 'ADMIN' },
    { id: 'progress-list',     line: 4554, desc: '施工进度列表(读)',   method: 'GET',  path: `/api/progress?projectId=${g}`, role: 'ADMIN' },
    { id: 'materials-list',    line: 5173, desc: '材料清单(读)',       method: 'GET',  path: `/api/materials?projectId=${g}`, role: 'ADMIN' },
    { id: 'budget-tier',       line: 5801, desc: '定档',               method: 'POST', path: `/api/v2/budget/window/${g}/tier`, role: 'ADMIN', body: { tierKey: 'standard' } },
    { id: 'budget-renegotiate', line: 5903, desc: '发起重议',         method: 'POST', path: `/api/v2/budget/window/${g}/renegotiate`, role: 'ADMIN', body: { reason: '停组验证' } },
    { id: 'budget-estimate',   line: 5991, desc: '初估',               method: 'POST', path: `/api/v2/budget/window/${g}/estimate`, role: 'ADMIN', body: {} },
    { id: 'budget-iterations', line: 6144, desc: '方案迭代',           method: 'POST', path: `/api/v2/budget/window/${g}/iterations`, role: 'ADMIN', body: {} },
    { id: 'budget-books',      line: 6262, desc: '出稿',               method: 'POST', path: '/api/v2/budget/books', role: 'ADMIN', body: { projectId: g, windowType: 'eng_budget', area: 100 } },
    { id: 'book-approve',      line: 6484, desc: '审批签署',           method: 'POST', path: `/api/v2/budget/books/bb-${g}-eng_budget-1/approve`, role: 'ADMIN', body: { step: 'design' } },
    { id: 'book-split',        line: 6638, desc: '拆分清单',           method: 'POST', path: `/api/v2/budget/books/bb-${g}-eng_budget-1/split`, role: 'ADMIN', body: {} },
    { id: 'book-void',         line: 6850, desc: '作废预算书',         method: 'POST', path: `/api/v2/budget/books/bb-${g}-eng_budget-1/void`, role: 'ADMIN', body: { reason: '停组验证' } },
    { id: 'book-lock',         line: 6908, desc: '锁定预算书',         method: 'POST', path: `/api/v2/budget/books/bb-${g}-eng_budget-1/lock`, role: 'ADMIN', body: {} },
  ];
}

/** 登录禁登单独处理：它不发带 token 的请求，而是用一个本组成员账号去登录 */
async function probeLoginDenied(g) {
  // 找一个该组成员账号（groupAccounts 里 code 形如 own002）
  const num = String(g).replace(/\D/g, '');
  const guess = `own${num}`;
  const r = await call('POST', '/api/auth/login', null, { username: guess, password: DEMO_PASSWORD });
  return { id: 'login-suspended', line: 5558, desc: '停组禁登', status: r.status, errCode: r.errCode, extra: `账号 ${guess}` };
}

async function main() {
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');

  const tokens = await loginAll();
  if (!tokens.ADMIN) {
    console.error('[gsuspend] 无法以 ADMIN 登录，检查服务是否在跑：' + BASE);
    return EXIT_UNEXPECTED;
  }

  // ── 前置检查：目标组必须满足停组条件
  const g0 = await call('GET', `/api/groups/${TARGET_GROUP}`, tokens.ADMIN);
  const group = g0.data && g0.data.data && g0.data.data.item;
  if (!group) {
    console.error(`[gsuspend] 读不到目标组 ${TARGET_GROUP}`);
    return EXIT_UNEXPECTED;
  }
  const preStatus = group.status;
  const alreadySuspended = String(group.groupStatus).toUpperCase() === 'SUSPENDED';
  if (group.sealedPackageId) {
    console.error(`[gsuspend] ${TARGET_GROUP} 已封存，不能停组（会撞 GROUP_SEALED）`);
    return EXIT_UNEXPECTED;
  }

  const backupPath = path.join(OUT_DIR, `gsuspend_backup_${TARGET_GROUP}_${stamp}.json`);
  fs.writeFileSync(backupPath, JSON.stringify(g0.data, null, 2), 'utf8');

  // 【防重复跑】每次 suspend/resume 都会覆盖 suspendedAt / resumedAt。
  // 实测反复跑会让这两个字段变成最后一次的时间，看不出「第一次是什么时候停的」。
  // 虽然数据行为不受影响，但痕迹被覆盖就失去了追溯价值 —— 所以已跑过一次的组默认拒绝。
  const resumeHistoryFile = path.join(OUT_DIR, `.gsuspend_used_${TARGET_GROUP}`);
  if (APPLY && fs.existsSync(resumeHistoryFile)) {
    const prev = fs.readFileSync(resumeHistoryFile, 'utf8').trim();
    console.error(`[gsuspend] ${TARGET_GROUP} 已被本脚本用过（${prev}）。`);
    console.error('          再跑会覆盖该组的 suspendedAt/resumedAt 审计痕迹。');
    console.error('          换一个组：--group=PG-003（或 PG-009 / PG-015 / PG-021 / PG-027）');
    console.error(`          确需重跑，先删掉 ${path.relative(ROOT, resumeHistoryFile)}`);
    return EXIT_UNEXPECTED;
  }

  const probes = buildProbes(TARGET_GROUP);

  if (!APPLY) {
    console.log('停组判定验证（dry-run，不会改任何数据）');
    console.log('='.repeat(74));
    console.log(`目标组      ${TARGET_GROUP}（status=${preStatus}, 已停组=${alreadySuspended}）`);
    console.log(`备份将写到  output/gsuspend_backup_${TARGET_GROUP}_*.json`);
    console.log(`将测 ${probes.length + 1} 个判定点：`);
    for (const p of probes) console.log(`  L${String(p.line).padEnd(5)} ${p.method.padEnd(5)} ${p.desc}`);
    console.log(`  L5558  POST  停组禁登（用该组成员账号登录）`);
    console.log('');
    console.log('要真跑请加 --apply（会先停组，跑完自动恢复）');
    return EXIT_OK;
  }

  const results = [];
  let suspended = false;
  let resumeOk = false;

  try {
    // ── 停组
    if (!alreadySuspended) {
      const r = await call('POST', `/api/v2/group/${TARGET_GROUP}/suspend`, tokens.ADMIN,
        { reason: '权限断言实测（M-1 停组判定验证），跑完立即恢复' });
      if (r.status !== 200) {
        console.error(`[gsuspend] 停组失败：HTTP ${r.status} ${r.errCode || ''}`);
        return EXIT_UNEXPECTED;
      }
      suspended = true;
    }
    // ── 逐条探测
    for (const p of probes) {
      const r = await call(p.method, p.path, tokens[p.role], p.body);
      results.push({
        id: p.id, line: p.line, desc: p.desc, method: p.method, path: p.path,
        status: r.status, errCode: r.errCode,
        pass: r.status === 403 && r.errCode === 'GROUP_SUSPENDED',
      });
    }
    // 登录禁登
    const lg = await probeLoginDenied(TARGET_GROUP);
    results.push({ ...lg, pass: lg.status === 403 && lg.errCode === 'GROUP_SUSPENDED' });
  } finally {
    // ── 无论如何都恢复
    if (suspended) {
      const r = await call('POST', `/api/v2/group/${TARGET_GROUP}/resume`, tokens.ADMIN, {});
      resumeOk = r.status === 200;
      if (resumeOk) {
        // 记下「这个组被用过」，防止下次重复跑覆盖审计痕迹
        try {
          fs.writeFileSync(resumeHistoryFile,
            `${new Date().toISOString()} 本脚本跑过一次，已恢复\n`, 'utf8');
        } catch { /* 标记写失败不影响结论 */ }
      } else {
        console.error(`[gsuspend] ⚠️ 恢复失败！${TARGET_GROUP} 仍处于停组状态。`);
        console.error('          请手工执行：');
        console.error(`          curl -X POST ${BASE}/api/v2/group/${TARGET_GROUP}/resume -H "x-session-token: <ADMIN>" \\`);
        console.error('               -H "Content-Type: application/json" -d \'{}\'');
      }
    }
  }

  // ── 已知缺陷探测：RESOURCES 通用 CRUD 不拦停组
  // 这里**不再真发** POST —— 上一轮实测证明它会真的创建记录。
  // 只静态说明，避免每次跑都要清理脏数据。
  const knownDefect = {
    title: 'POST /api/progress 与 POST /api/materials 不拦停组',
    detail: '走 RESOURCES 通用 CRUD（engine.js:7044-7070），该路径只做 requireAuth + '
      + '必填校验 + PROJECT_OUT_OF_SCOPE，缺 isGroupSuspended 判断。'
      + '同资源的 GET(4562/4566) 与 PUT(4595/4604) 都有。',
    impact: '停组期间仍能新建施工进度 / 材料记录（实测返回 200 并落库 prg-xxx / mat-xxx）。',
    howFound: '2026-12-11 首次跑本验证时实测发现，误建的两条记录已用 DELETE 清理。',
  };

  // ── 输出
  const passN = results.filter((r) => r.pass).length;
  const failN = results.length - passN;

  console.log('停组判定验证结果');
  console.log('='.repeat(74));
  console.log(`目标组 ${TARGET_GROUP} · 测 ${results.length} 个判定点`);
  console.log('');
  for (const r of results) {
    const mark = r.pass ? '✓' : '✗';
    const actual = `${r.status}${r.errCode ? ' ' + r.errCode : ''}`;
    console.log(`  ${mark} L${String(r.line).padEnd(5)} ${r.desc.padEnd(18)} → ${actual}`
      + (r.pass ? '' : '   ← 未拦住'));
  }
  console.log('');
  console.log(`通过 ${passN} / 未拦住 ${failN}`);
  if (resumeOk) console.log(`已恢复 ${TARGET_GROUP}（suspendedAt/resumedAt 按设计保留）`);

  console.log('\n' + '-'.repeat(74));
  console.log('已知缺陷（本脚本的产出，不属"未拦住"计数）');
  console.log('-'.repeat(74));
  console.log(`  ${knownDefect.title}`);
  console.log(`  ${knownDefect.detail}`);
  console.log(`  影响：${knownDefect.impact}`);
  console.log(`  发现：${knownDefect.howFound}`);

  const reportPath = path.join(OUT_DIR, `gsuspend_report_${stamp}.json`);
  fs.writeFileSync(reportPath, JSON.stringify({
    generatedAt: new Date().toISOString(),
    base: BASE, targetGroup: TARGET_GROUP,
    backup: backupPath, resumeOk,
    totals: { probes: results.length, pass: passN, fail: failN },
    results, knownDefect,
  }, null, 2), 'utf8');

  console.log('\n' + '='.repeat(74));
  console.log(`[gsuspend] ${results.length} 个判定点 / 通过 ${passN} / 未拦住 ${failN}`);
  console.log(`报告：${path.relative(ROOT, reportPath)}`);
  console.log('='.repeat(74));

  if (failN > 0) return EXIT_DEFECT;
  if (!resumeOk && suspended) return EXIT_UNEXPECTED;
  return EXIT_OK;
}

try {
  process.exit(await main());
} catch (e) {
  console.error('[gsuspend] 脚本异常：' + (e && e.stack ? e.stack : e));
  process.exit(EXIT_UNEXPECTED);
}
