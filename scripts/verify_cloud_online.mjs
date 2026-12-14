#!/usr/bin/env node
/**
 * scripts/verify_cloud_online.mjs · 线上「云数据库接入是否真的生效」四段验证
 *
 * 目的：用「重新发布容器（本地磁盘随之丢失）」这一手段，证明业务数据确实来自云数据库，
 *      而不是容器内的 data/store.json。
 *
 * 四段：
 *   A 切换前基线：health 快照 + 建标记项目（QA-CLOUD-MARKER-<ts>）+ 同进程读回 200
 *   B 切换后：health 与 A 对比 + 用标记项目 id 读回（必须仍 200 且名称一致）+ 建第二个项目
 *   C 清理：走接口 DELETE 两个标记项目，并逐个读回确认 404（删除链路在云端生效）
 *   D 回归：ONLINE_BASE_URL 指向线上，跑 tests/test_online_smoke.mjs 并归一化通过数
 *
 * 约束（纪律）：
 *   ⚠️ A/B 段会**修改线上数据**：在**真实云端部署**上创建两个标记项目（POST /api/projects），
 *      并重发容器；C 段会真删（DELETE /api/projects/:id）。目标由 ONLINE_BASE_URL 决定，
 *      不设时默认打到线上分享链接 —— 跑错 URL 就是改线上数据。
 *   - 所有写操作都可通过 C 段清理；脚本本身不在线上留账号；
 *   - A/B 两段之间**不做自动清理**（否则就失去「重新发布后仍在」的证据）；
 *   - 若 B 段读回 404 → 判定线上仍是文件持久化旧版本，脚本以退出码 2 明确失败，不尝试修复。
 *
 * 影响范围：线上 projects 集合 —— 只动本脚本自己建的两个标记项目
 *   （POST /api/projects 新建、DELETE /api/projects/:id 收尾），不改其他集合。
 *
 * 还原路径：`node scripts/verify_cloud_online.mjs C --ids prj-003,prj-004`
 *   —— 走 DELETE 接口删掉 A/B 段建的标记项目，再逐个 GET 读回 404，即恢复原状。
 *   A/B 段建的标记项目名带 `QA-CLOUD-MARKER-<ts>` 前缀，云端 records 表里可肉眼找到。
 *
 * 用法：
 *   # A. 切换前基线（会创建标记项目，先别删）
 *   node scripts/verify_cloud_online.mjs A
 *       → 末尾打印一行 `QA_STATE {...}`，复制下来给 B 段用
 *
 *   # B. 收到「已重发为云端版本」通知后
 *   node scripts/verify_cloud_online.mjs B --state '<A 段打印的 QA_STATE JSON>'
 *
 *   # C. MCP 直查交叉验证之后清理
 *   node scripts/verify_cloud_online.mjs C --ids prj-003,prj-004
 *
 *   # D. 线上回归冒烟（会复用同一 sharecode）
 *   node scripts/verify_cloud_online.mjs D
 *
 * 环境变量：
 *   ONLINE_BASE_URL        默认取内置分享链接（含 ?sharecode=）
 *   ONLINE_SMOKE_DM=1      透传给冒烟套件（默认关闭，线上共享数据不留私信）
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_BASE = 'https://wbapp-s1waqjsutrgz2pcdp3rxsu.app.workbuddy.host/?sharecode=6XXZG27YC4';
const ADMIN = { username: 'admin', password: ADMIN_PASSWORD };

/* ------------------------------- 工具 ------------------------------- */

let seq = 0;
const state = { base: '', shareCode: '', token: '' };

function initBase(given) {
  const u = new URL(given || process.env.ONLINE_BASE_URL || DEFAULT_BASE);
  state.shareCode = u.searchParams.get('sharecode') || u.searchParams.get('shareCode') || '';
  u.search = '';
  u.hash = '';
  state.base = u.toString().replace(/\/+$/, '');
  console.log(`[verify] 目标：${state.base}（分享码${state.shareCode ? '已提取' : '无'}）`);
}

function withShare(p) {
  if (!state.shareCode) return state.base + p;
  return `${state.base}${p}${p.includes('?') ? '&' : '?'}sharecode=${encodeURIComponent(state.shareCode)}`;
}

async function api(method, p, { token, body } = {}) {
  const h = { 'Content-Type': 'application/json' };
  // 线上网关会剥离 Authorization，应用侧兼容 X-Session-Token；本脚本按线上口径只用后者。
  if (token ?? state.token) h['X-Session-Token'] = token ?? state.token;
  if (method !== 'GET') h['Idempotency-Key'] = `qacloud-${++seq}-${Date.now()}`;
  const res = await fetch(withShare(p), { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch { /* 非 JSON（静态资源/网关错误页）忽略 */ }
  return { status: res.status, body: json };
}

const raw = (label, r) => console.log(`  ${label} → HTTP ${r.status} ${JSON.stringify(r.body)?.slice(0, 700)}`);

async function loginAdmin() {
  const r = await api('POST', '/api/auth/login', { body: ADMIN });
  if (r.status !== 200 || !r.body?.data?.token) {
    throw new Error(`管理员登录失败：HTTP ${r.status} ${JSON.stringify(r.body)}`);
  }
  state.token = r.body.data.token;
  return r.body.data.token;
}

/** health 关键数值（A/B 对比口径） */
async function healthSnapshot() {
  const r = await api('GET', '/api/health', { token: '' });
  const d = r.body?.data || {};
  return {
    http: r.status,
    users: d.users,
    projects: d.projects,
    groups: d.groups,
    accountsTotal: d.accounts?.total,
    archives: d.archives,
    sealedPackages: d.sealedPackages,
  };
}

const stamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 等冷启动/滚动发布结束：health 连续两次 200 */
async function waitReady(maxMs = 180000) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < maxMs) {
    try {
      const h = await healthSnapshot();
      if (h.http === 200 && h.groups) return h;
      last = h;
    } catch (e) { last = String(e.message || e); }
    await sleep(3000);
  }
  throw new Error(`等待服务就绪超时（${maxMs}ms），最后状态：${JSON.stringify(last)}`);
}

/* ------------------------------- A 段 ------------------------------- */

async function phaseA() {
  console.log('\n=== A. 切换前基线（线上仍是文件持久化旧版本）===');
  const h1 = await waitReady();
  console.log('[A1] GET /api/health 基线（建标记前）：');
  console.log('  ' + JSON.stringify(h1));

  await loginAdmin();
  console.log('[A2] 管理员登录成功（X-Session-Token 模式）');

  const markerName = `QA-CLOUD-MARKER-${stamp()}`;
  const created = await api('POST', '/api/projects', {
    body: { name: markerName, address: 'QA 线上云端验证（可在 C 段删除）', area: 88, budgetTotal: 1000 },
  });
  raw('POST /api/projects', created);
  const marker = created.body?.data?.item;
  if (!marker?.id) throw new Error('标记项目创建失败，无法继续 A 段');

  const readBack = await api('GET', `/api/projects/${marker.id}`);
  raw(`GET /api/projects/${marker.id}`, readBack);
  if (readBack.status !== 200 || readBack.body?.data?.item?.name !== markerName) {
    throw new Error('标记项目读回失败：同进程内写入即有异常，A 段基线不可信');
  }

  const h2 = await healthSnapshot();
  console.log('[A3] GET /api/health（建标记后，true pre-switch 快照）：');
  console.log('  ' + JSON.stringify(h2));

  const qaState = { base: state.base, marker: { id: marker.id, name: markerName }, healthBefore: h1, healthAfterMarker: h2, createdAt: new Date().toISOString() };
  console.log('\n[A4] 保留标记项目，供 B 段比对（勿删）：' + JSON.stringify(qaState.marker));
  console.log('QA_STATE ' + JSON.stringify(qaState));
  console.log('\n[A-结论] 基线已记录。请等待「已重发为云端版本」通知后执行 B 段；此时不要清理标记项目。');
}

/* ------------------------------- B 段 ------------------------------- */

async function phaseB(stateJson) {
  if (!stateJson) throw new Error('B 段必须传 --state \'<A 段 QA_STATE JSON>\'');
  const s = JSON.parse(stateJson);
  console.log('\n=== B. 切换后（容器已被替换，本地磁盘文件已随容器消失）===');
  console.log(`[B0] 对照基线：${JSON.stringify(s.healthAfterMarker)}；标记项目 ${s.marker.id} / ${s.marker.name}`);

  const h = await waitReady();
  console.log('[B1] GET /api/health（重发后）：');
  console.log('  ' + JSON.stringify(h));

  const keys = ['users', 'groups', 'accountsTotal', 'archives'];
  const diffs = keys.filter((k) => h[k] !== s.healthAfterMarker[k]);
  console.log(`[B2] 数值比对（${keys.join('/')}）：${diffs.length ? '不一致 → ' + diffs.map((k) => `${k}: ${s.healthAfterMarker[k]}→${h[k]}`).join('; ') : '全部一致'}`);
  console.log(`[B2] projects：${s.healthAfterMarker.projects} → ${h.projects}（期望 = 基线 + 1，那个 +1 就是标记项目）`);

  await loginAdmin();
  const read = await api('GET', `/api/projects/${s.marker.id}`);
  raw(`[B3] GET /api/projects/${s.marker.id}`, read);
  const nameNow = read.body?.data?.item?.name;
  if (read.status === 404) {
    console.log('\n[B3-断言失败] 标记项目 404 → 线上仍是文件持久化旧版本（或未接云端）。');
    console.log('[B-结论] 云端持久化 **不成立**（本次切换未生效）。请勿自行重发，交由 team-lead / devops 处置。');
    process.exit(2);
  }
  if (read.status !== 200 || nameNow !== s.marker.name) {
    console.log(`\n[B3-断言失败] 期望 200 且名称=${s.marker.name}，实得 HTTP ${read.status} / 名称=${nameNow}`);
    process.exit(2);
  }
  console.log('[B3-断言通过] 200 且名称一致 → 该行数据在容器被替换后仍存在，只能来自云数据库。');

  const afterName = `QA-CLOUD-AFTER-${stamp()}`;
  const made = await api('POST', '/api/projects', { body: { name: afterName, address: 'QA 云端验证·切换后', area: 66, budgetTotal: 500 } });
  raw('[B4] POST /api/projects（第二个标记）', made);
  const second = made.body?.data?.item;
  if (!second?.id) throw new Error('第二个标记项目创建失败');

  const verify2 = await api('GET', `/api/projects/${second.id}`);
  raw(`[B5] GET /api/projects/${second.id}`, verify2);

  console.log('\n[B-结论] 切换后读回成功；两个标记项目应同时出现在云端 records 表（C 段用 MCP 直查核对）。');
  console.log('QA_IDS ' + JSON.stringify({ first: s.marker, second: { id: second.id, name: afterName } }));
}

/* ------------------------------- C 段 ------------------------------- */

async function phaseC(idsArg) {
  const ids = String(idsArg || '').split(',').map((x) => x.trim()).filter(Boolean);
  console.log('\n=== C. 清理（走接口 DELETE，验证「diff 删除」链路写回云端）===');
  console.log(`[C0] 待删除：${ids.join(', ') || '(空)'}`);
  await loginAdmin();
  for (const id of ids) {
    const get1 = await api('GET', `/api/projects/${id}`);
    raw(`[C1] GET /api/projects/${id}（删前）`, get1);
    const del = await api('DELETE', `/api/projects/${id}`);
    raw(`[C2] DELETE /api/projects/${id}`, del);
    const get2 = await api('GET', `/api/projects/${id}`);
    raw(`[C3] GET /api/projects/${id}（删后，期望 404）`, get2);
    if (get2.status !== 404) console.log(`  [C-警告] ${id} 删除后仍可读（HTTP ${get2.status}），需复查云端 diff 删除`);
  }
  const h = await healthSnapshot();
  console.log('[C4] GET /api/health（清理后）：');
  console.log('  ' + JSON.stringify(h));
  console.log('\n[C-下一步] 用 MCP 直查确认 projects 集合只剩 prj-001、prj-002：');
  console.log("  SELECT collection, count(*) FROM records GROUP BY collection ORDER BY 2 DESC");
  console.log("  SELECT id, data->>'name' AS name FROM records WHERE collection='projects' ORDER BY id");
}

/* ------------------------------- D 段 ------------------------------- */

async function phaseD() {
  console.log('\n=== D. 线上 17 项回归冒烟 ===');
  const env = {
    ...process.env,
    ONLINE_BASE_URL: `${state.base}/?sharecode=${encodeURIComponent(state.shareCode)}`,
  };
  const child = spawn(process.execPath, ['--test', path.join(ROOT, 'tests', 'test_online_smoke.mjs')], {
    cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (b) => { const s = String(b); out += s; process.stdout.write(s); });
  child.stderr.on('data', (b) => { const s = String(b); out += s; process.stderr.write(s); });
  const code = await new Promise((res) => child.on('exit', res));
  const pass = (out.match(/^# pass (\d+)/m) || [])[1];
  const fail = (out.match(/^# fail (\d+)/m) || [])[1];
  const skip = (out.match(/^# skipped (\d+)/m) || [])[1];
  console.log(`\n[D-汇总] pass=${pass ?? '?'} fail=${fail ?? '?'} skipped=${skip ?? '?'}（node --test 退出码 ${code}）`);
}

/* ------------------------------- 入口 ------------------------------- */

function argOf(flag) {
  const i = process.argv.indexOf(flag);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const phase = String(process.argv[2] || '').toUpperCase();
initBase(argOf('--base'));

try {
  if (phase === 'A') await phaseA();
  else if (phase === 'B') await phaseB(argOf('--state'));
  else if (phase === 'C') await phaseC(argOf('--ids'));
  else if (phase === 'D') await phaseD();
  else {
    console.log('用法：node scripts/verify_cloud_online.mjs <A|B|C|D> [--state JSON] [--ids id1,id2] [--base URL]');
    process.exit(1);
  }
} catch (e) {
  console.error(`\n[verify][错误] ${e.message}`);
  process.exit(1);
}
