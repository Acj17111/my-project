/**
 * scripts/verify_screens_18_25_26_42_45.mjs
 * ------------------------------------------------------------
 * 五屏（18 施工计划与 AI 偏差 / 25 材料供应工作台 / 26 现场施工工作台 /
 *       42 材料到场拍照签收 / 45 监理现场与设计变更）的**隔离实例**验收脚本。
 *
 * 做法：
 *   ① 起一台隔离服务：临时 dataDir + 127.0.0.1:4176（不碰 4174 云端实例、不碰 data/）；
 *   ② 按「每屏前端真实发出的请求顺序」逐条断言（登录 → 列表 → 写 → 回读）；
 *   ③ 加一层静态断言：index.html 的 DOM 挂点、skeleton.js 的路由/函数/AUTH_SCREENS；
 *   ④ 云端 4174 只读核对：groups=30 精确、archives 只验「可读且在合理量级」（只 GET，不写）。
 *      archives 不写死具体数 —— 签一份验收单或合同就会 +1（271→272→274），写死会随业务推进误报。
 *
 * 用法：node scripts/verify_screens_18_25_26_42_45.mjs
 * 退出码：0 = 全绿；1 = 有断言失败。
 *
 * 注意：照片上传会触发日归档落盘（仓库根 archive/），脚本前后用 artifactSnapshot /
 *       artifactRestore 还原，避免污染工作区。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OpsEngine } from '../shared/engine.js';
import { start } from '../server/index.js';
import { DEMO_PASSWORD } from '../shared/demo_credentials.mjs';
import { artifactSnapshot, artifactRestore } from '../tests/helpers_v2.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4176;
const BASE = `http://127.0.0.1:${PORT}`;
const PWD = DEMO_PASSWORD;           // 业务账号池统一口令（shared/seed.js）
const TODAY = (() => {
  const d = new Date();
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
})();

/* ---------------- 断言框架：按屏计数 ---------------- */
const RESULT = new Map(); // screen -> { pass, fail, fails:[] }
function bucket(screen) {
  if (!RESULT.has(screen)) RESULT.set(screen, { pass: 0, fail: 0, fails: [] });
  return RESULT.get(screen);
}
function ok(screen, cond, label, extra) {
  const b = bucket(screen);
  if (cond) { b.pass += 1; return true; }
  b.fail += 1;
  b.fails.push(label + (extra ? ' → ' + extra : ''));
  return false;
}
function eq(screen, actual, expected, label) {
  return ok(screen, actual === expected, label, `实际 ${JSON.stringify(actual)} ≠ 期望 ${JSON.stringify(expected)}`);
}

/* ---------------- HTTP ---------------- */
async function call(method, p, { token, body, query } = {}) {
  let url = BASE + p;
  if (query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    if ([...qs].length) url += (url.includes('?') ? '&' : '?') + qs;
  }
  const headers = { 'Content-Type': 'application/json' };
  if (token) { headers.Authorization = 'Bearer ' + token; headers['X-Session-Token'] = token; }
  if (method !== 'GET') headers['Idempotency-Key'] = 'ver-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const res = await fetch(url, {
    method, headers, body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  let json = null;
  try { json = await res.json(); } catch { json = null; }
  return { status: res.status, body: json || {}, data: (json && json.data) || null };
}

async function login(username) {
  const r = await call('POST', '/api/auth/login', { body: { username, password: PWD } });
  if (r.status !== 200 || !r.data || !r.data.token) {
    throw new Error(`登录失败 ${username}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  }
  return r.data.token;
}

/* ---------------- 与前端同一套偏差口径 ---------------- */
function dayNum(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000 : null;
}
function deviation(it) {
  const pe = dayNum(it.planEnd); const ae = dayNum(it.actualEnd);
  if (it.status === 'DONE') {
    if (pe !== null && ae !== null && ae > pe) return { late: true, days: ae - pe };
    return { late: false, days: 0 };
  }
  if (pe !== null && TODAY > pe) return { late: true, days: TODAY - pe };
  return { late: false, days: 0 };
}
function moneyDash(v) { return v === null || v === undefined ? '—' : v; }

/* ---------------- 静态断言（index.html / skeleton.js） ---------------- */
function staticChecks() {
  const html = fs.readFileSync(path.join(ROOT, 'public/v2/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public/v2/skeleton.js'), 'utf8');

  const sectionOf = (no) => {
    const i = html.indexOf(`<section class="unit" id="s${no}"`);
    if (i < 0) return '';
    const j = html.indexOf('</section>', i);
    return html.slice(i, j < 0 ? html.length : j);
  };

  const AUTH = (js.match(/const AUTH_SCREENS = \[([^\]]*)\]/) || [])[1] || '';
  const need = {
    18: ['s18-branch-perm', 's18-main', 's18-group', 's18-nodes', 's18-dev', 's18-changes', 's18-reload', 's18-err'],
    25: ['s25-branch-perm', 's25-main', 's25-group', 's25-list', 's25-amount', 's25-k-accepted', 's25-reload', 's25-err'],
    26: ['s26-branch-perm', 's26-main', 's26-group', 's26-nodes', 's26-node', 's26-percent', 's26-status',
      's26-note', 's26-submit', 's26-reload', 's26-err'],
    42: ['s42-branch-perm', 's42-main', 's42-group', 's42-list', 's42-photo', 's42-photo-mat', 's42-upload',
      's42-photo-count', 's42-reload', 's42-err'],
    45: ['s45-branch-perm', 's45-main', 's45-group', 's45-changes', 's45-title', 's45-reason', 's45-amount',
      's45-days', 's45-create', 's45-pick', 's45-note', 's45-approve', 's45-reject', 's45-reload', 's45-err'],
  };
  const fnOf = { 18: 'enterS18', 25: 'enterS25', 26: 'enterS26', 42: 'enterS42', 45: 'enterS45' };

  for (const [no, ids] of Object.entries(need)) {
    const sec = sectionOf(no);
    ok(no, sec.length > 0, `index.html 存在屏 ${no} 的 section`);
    ok(no, sec.indexOf('data-stub') < 0, `屏 ${no} 不再留 data-stub 占位按钮`);
    ok(no, sec.indexOf('骨架态') < 0, `屏 ${no} 状态栏已离开「骨架态」`);
    for (const id of ids) {
      // 挂点可能是 id（表单控件）、data-ov（文本）、data-ov-rows（列表容器）三种写法
      ok(no, sec.includes(`id="${id}"`) || sec.includes(`data-ov="${id}"`) || sec.includes(`data-ov-rows="${id}"`),
        `屏 ${no} 有挂点 ${id}`);
    }
    ok(no, sec.includes('sbody scroll'), `屏 ${no} 用可滚动正文容器`);
    ok(no, AUTH.includes(`'${no}'`), `屏 ${no} 已加入 AUTH_SCREENS`);
    ok(no, js.includes(`no === '${no}') ${fnOf[no]}(el)`), `enter() 有屏 ${no} 分支`);
    ok(no, js.includes(`function ${fnOf[no]}(`), `存在 ${fnOf[no]} 实现`);
  }
  // 共用口径：三处前端不得自建中英映射表
  ok('18', !/const\s+PROGRESS_STATUS_LABEL\s*=\s*\{\s*DONE/.test(js.slice(js.indexOf('屏 18 / 25 / 26 / 42 / 45 共用'))),
    '施工三域不自建 progress 中英映射表');
  ok('25', js.includes('function domMoney('), '金额 null → 「—」的统一实现 domMoney 存在');
  ok('26', js.includes('回读'), '屏 26 提交后回读（后端裁定 percent）');
  ok('42', js.includes("category: 'PHOTO'"), '屏 42 照片走 category=PHOTO');
  ok('45', js.includes('驳回必须填写审批意见'), '屏 45 驳回空意见前端先挡');
}

/* ---------------- 每屏场景断言 ---------------- */
async function screen18() {
  const S = '18';
  const own = await login('own001');       // 业主 · PG-001
  const sup = await login('sup001');       // 监理 · PG-001
  const own3 = await login('own003');      // 业主 · PG-003（未绑旧账套）

  const pr = await call('GET', '/api/progress', { token: own, query: { projectId: 'PG-001' } });
  eq(S, pr.status, 200, 'GET /api/progress 200（业主）');
  const items = (pr.data && pr.data.items) || [];
  eq(S, items.length, 4, 'PG-001 有 4 个施工节点');
  eq(S, pr.data.legacyProjectId, 'prj-001', '同时回传旧项目 id');
  eq(S, (pr.data.summary || {}).done, 1, 'summary.done = 1');
  ok(S, items.every((x) => x.statusLabel && /[\u4e00-\u9fa5]/.test(x.statusLabel)), '每行都带中文 statusLabel（前端不自己映射）');

  // 偏差口径：只用 planEnd / actualEnd 算，不造分
  const prg1 = items.find((x) => x.id === 'prg-001');
  const prg2 = items.find((x) => x.id === 'prg-002');
  const d1 = deviation(prg1);
  ok(S, d1.late && d1.days === 1, 'prg-001（DONE，实际 11-03 > 计划 11-02）= 超期 1 天', JSON.stringify(d1));
  const d2 = deviation(prg2);
  ok(S, d2.late && d2.days === TODAY - dayNum(prg2.planEnd), 'prg-002（未完成且计划日已过）= 逾期未完成', JSON.stringify(d2));

  const ch = await call('GET', '/api/changes', { token: own, query: { projectId: 'PG-001' } });
  eq(S, ch.status, 200, 'GET /api/changes 200（设计变更侧栏）');
  ok(S, ((ch.data && ch.data.items) || []).every((c) => !!c.statusLabel), '变更侧栏也用 statusLabel');

  // 角色边界：业主不能自己改进度
  const byOwner = await call('PUT', '/api/progress/prg-002', { token: own, body: { percent: 70 } });
  eq(S, byOwner.status, 403, '业主 PUT 进度 → 403（PUT 白名单不含业主）');

  // 监理核：核定完成
  const check = await call('PUT', '/api/progress/prg-003', { token: sup, body: { status: 'DONE' } });
  eq(S, check.status, 200, '监理核定 prg-003 → 200');
  eq(S, (check.data && check.data.item || {}).percent, 100, '→DONE 后端强制 percent=100');
  const back = await call('GET', '/api/progress', { token: own, query: { projectId: 'PG-001' } });
  const prg3 = ((back.data && back.data.items) || []).find((x) => x.id === 'prg-003');
  eq(S, prg3.percent, 100, '回读一致：percent=100');
  eq(S, prg3.status, 'DONE', '回读一致：status=DONE');

  // 未绑旧账套：结构上没有（不是「暂无数据」）
  const empty = await call('GET', '/api/progress', { token: own3, query: { projectId: 'PG-003' } });
  eq(S, empty.status, 200, '未绑组 GET progress 不报错（空列表）');
  eq(S, (empty.data.items || []).length, 0, '未绑组 items 为空');
  eq(S, empty.data.legacyProjectId, null, '未绑组 legacyProjectId 为 null → 前端走「未绑定」文案');
}

async function screen25() {
  const S = '25';
  const mat = await login('mat001');   // 供应商
  const des = await login('des001');   // 设计
  const sup = await login('sup001');   // 监理
  const con = await login('con001');   // 施工
  const mat3 = await login('mat003');  // 供应商 · 非 PG-001

  const r = await call('GET', '/api/materials', { token: mat, query: { projectId: 'PG-001' } });
  eq(S, r.status, 200, 'GET /api/materials 200（供应商）');
  const items = (r.data && r.data.items) || [];
  eq(S, items.length, 4, 'PG-001 有 4 种材料');
  ok(S, items.every((m) => typeof m.unitPrice === 'number' && typeof m.amount === 'number'), '供应商看到真实单价与金额');
  ok(S, typeof (r.data.summary || {}).totalAmount === 'number', '供应商看到真实清单总额');
  ok(S, items.every((m) => !!m.statusLabel), '材料状态有中文 statusLabel');

  for (const [who, tok] of [['设计', des], ['监理', sup]]) {
    const v = await call('GET', '/api/materials', { token: tok, query: { projectId: 'PG-001' } });
    eq(S, v.status, 200, `${who}可读材料清单`);
    const its = (v.data && v.data.items) || [];
    ok(S, its.length > 0 && its.every((m) => m.unitPrice === null), `${who}的 unitPrice 一律 null（前端显示「—」而不是 0）`);
    // 金额必须与单价同口径裁掉：只藏单价却给总额等于把价格算回来
    ok(S, its.every((m) => m.amount === null), `${who}的 amount 同步为 null`);
    eq(S, (v.data.summary || {}).totalAmount, null, `${who}的 summary.totalAmount 为 null（显示无权查看）`);
    ok(S, its.every((m) => moneyDash(m.unitPrice) === '—'), `${who} 行渲染占位符为「—」`);
  }

  const denied = await call('GET', '/api/materials', { token: con, query: { projectId: 'PG-001' } });
  eq(S, denied.status, 403, '施工角色读材料清单 → 403（走无权限分支）');

  const noScope = await call('GET', '/api/materials', { token: mat3, query: { projectId: 'PG-003' } });
  eq(S, noScope.status, 200, '未绑组材料清单 200 空列表');
  eq(S, ((noScope.data && noScope.data.items) || []).length, 0, '未绑组 materials 为空（结构上没有）');

  const noId = await call('GET', '/api/materials', { token: mat });
  eq(S, noId.status, 400, '缺 projectId → 400');
  eq(S, noId.body.errCode, 'SCOPE_REQUIRED', '缺 projectId 的错误码是 SCOPE_REQUIRED');
}

async function screen26() {
  const S = '26';
  const con = await login('con001');
  const own = await login('own001');

  const r = await call('GET', '/api/progress', { token: con, query: { projectId: 'PG-001' } });
  eq(S, r.status, 200, 'GET /api/progress 200（施工）');

  const p1 = await call('PUT', '/api/progress/prg-002', { token: con, body: { percent: 80 } });
  eq(S, p1.status, 200, '施工上报百分比 200');
  eq(S, (p1.data.item || {}).percent, 80, 'percent 落到 80');

  const done = await call('PUT', '/api/progress/prg-002', { token: con, body: { status: 'DONE' } });
  eq(S, (done.data.item || {}).percent, 100, '→DONE 强制 percent=100（前端不自己算）');

  const back = await call('PUT', '/api/progress/prg-002', { token: con, body: { status: 'DOING' } });
  eq(S, (back.data.item || {}).percent, 99, 'DONE 退回到 DOING：未显式给 percent 时后端降到 99');
  eq(S, (back.data.item || {}).actualEnd, null, '退回同时清掉 actualEnd');

  const reread = await call('GET', '/api/progress', { token: con, query: { projectId: 'PG-001' } });
  const row = ((reread.data && reread.data.items) || []).find((x) => x.id === 'prg-002');
  eq(S, row.percent, 99, '回读一致：percent=99（屏 26 提交后回读取的就是这个值）');
  eq(S, row.statusLabel, '进行中', '回读一致：statusLabel=进行中');

  // 只允许改 own 组：找一个不在 PG-001 的施工员
  let outsider = null;
  for (let i = 2; i <= 8 && !outsider; i += 1) {
    const u = 'con00' + i;
    const t = await login(u);
    const g = await call('GET', '/api/groups', { token: t, query: { page: 1, size: 100 } });
    const codes = ((g.data && g.data.items) || []).map((x) => x.code);
    if (!codes.includes('PG-001')) outsider = t;
  }
  if (outsider) {
    const cross = await call('PUT', '/api/progress/prg-002', { token: outsider, body: { percent: 10 } });
    eq(S, cross.status, 403, '外组施工员改本组节点 → 403（只准改 own 组）');
    ok(S, ['PROJECT_OUT_OF_SCOPE', 'PERMISSION_DENIED', 'SCOPE_REQUIRED', 'NOT_GROUP_MEMBER'].includes(cross.body.errCode),
      '外组拒绝码属预期集合', cross.body.errCode);
  } else {
    ok(S, false, '没找到非 PG-001 的施工员账号，无法验证跨组拒绝（seed 变了？）');
  }

  const byOwner = await call('PUT', '/api/progress/prg-002', { token: own, body: { percent: 50 } });
  eq(S, byOwner.status, 403, '业主改进度 → 403（角色白名单：施工/监理/ADMIN）');

  const empty204 = await call('PUT', '/api/progress/prg-002', { token: con, body: {} });
  eq(S, empty204.status, 400, '空补丁 → 400');
  eq(S, empty204.body.errCode, 'MISSING_FIELD', '空补丁错误码 MISSING_FIELD');

  const badPct = await call('PUT', '/api/progress/prg-002', { token: con, body: { percent: 120 } });
  eq(S, badPct.status, 400, 'percent=120 → 400 INVALID_PERCENT');
}

async function screen42() {
  const S = '42';
  const mat = await login('mat001');
  const own = await login('own001');

  const r = await call('GET', '/api/materials', { token: mat, query: { projectId: 'PG-001' } });
  const find = (id) => ((r.data && r.data.items) || []).find((m) => m.id === id);
  eq(S, find('mat-004').status, 'PENDING', 'mat-004 初始为 PENDING');

  const step1 = await call('PUT', '/api/materials/mat-004', { token: mat, body: { status: 'ORDERED' } });
  eq(S, step1.status, 200, '供应商 PENDING→ORDERED 200');
  eq(S, (step1.data.item || {}).statusLabel, '已下单', '推进后 statusLabel=已下单');

  // 跳格：已下单（ORDERED）直接跳 已验收（ACCEPTED）。用业主发起，避开
  // 「供应商自称已验收」那条 403（那条先于逐格校验，混在一起会看不出跳格的文案）
  const jump = await call('PUT', '/api/materials/mat-004', { token: own, body: { status: 'ACCEPTED' } });
  eq(S, jump.status, 409, '跳格 → 409');
  ok(S, /下一格只能是/.test(String(jump.body.message)), '409 文案含「下一格只能是」（前端原文透传）', jump.body.message);
  ok(S, /已下单/.test(String(jump.body.message)), '409 文案说明「当前是已下单」', jump.body.message);

  const step2 = await call('PUT', '/api/materials/mat-004', { token: mat, body: { status: 'DELIVERED' } });
  eq(S, step2.status, 200, '供应商 ORDERED→DELIVERED 200');

  // 验收权在业主：供应商不能自称已验收
  const acceptByMat = await call('PUT', '/api/materials/mat-004', { token: mat, body: { status: 'ACCEPTED' } });
  eq(S, acceptByMat.status, 403, '供应商点验收 → 403');
  eq(S, acceptByMat.body.errCode, 'ACCEPT_ONLY_BY_OWNER', '拒绝码 ACCEPT_ONLY_BY_OWNER（屏上原文显示）');

  const acceptByOwner = await call('PUT', '/api/materials/mat-004', { token: own, body: { status: 'ACCEPTED' } });
  eq(S, acceptByOwner.status, 200, '业主验收 200');
  eq(S, (acceptByOwner.data.item || {}).statusLabel, '已验收', '验收后 statusLabel=已验收');

  // 重复置同一状态不是幂等成功（否则前端会以为又推进了一格）
  const repeat = await call('PUT', '/api/materials/mat-002', { token: mat, body: { status: 'ORDERED' } });
  eq(S, repeat.status, 409, '重复置同一状态 → 409');

  // 已配送后数量锁定
  const qtyLock = await call('PUT', '/api/materials/mat-001', { token: mat, body: { qty: 100 } });
  eq(S, qtyLock.status, 409, '已配送材料改数量 → 409 QTY_LOCKED');

  // 拍照：1×1 PNG
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const up = await call('POST', '/api/files/upload', {
    token: mat,
    body: { fileName: 'arrival.png', mime: 'image/png', size: Buffer.from(png, 'base64').length, base64: png, projectId: 'PG-001', category: 'PHOTO', refType: 'materials', refId: 'mat-004' },
  });
  eq(S, up.status, 200, '照片上传 200');
  ok(S, /^att-/.test(String(((up.data || {}).item || {}).id || '')), '返回附件 id（att-*）');
  eq(S, ((up.data || {}).item || {}).category, 'PHOTO', '照片分类为 PHOTO');

  const zip = await call('POST', '/api/files/upload', {
    token: mat,
    body: { fileName: 'x.zip', mime: 'application/zip', size: png.length, base64: png, projectId: 'PG-001', category: 'PHOTO' },
  });
  eq(S, zip.status, 415, '压缩包类 MIME → 415（白名单拒绝）');

  const noBase = await call('POST', '/api/files/upload', { token: mat, body: { fileName: 'a.png', mime: 'image/png' } });
  eq(S, noBase.status, 400, '缺 base64 → 400');
}

async function screen45() {
  const S = '45';
  const sup = await login('sup001');   // 监理：发起 + 可审批
  const own = await login('own001');   // 业主：审批
  const mat = await login('mat001');   // 供应商：只能提，不能批

  const r = await call('GET', '/api/changes', { token: sup, query: { projectId: 'PG-001' } });
  eq(S, r.status, 200, 'GET /api/changes 200（监理）');
  const items = (r.data && r.data.items) || [];
  eq(S, items.length, 2, 'PG-001 基线 2 张变更单');
  ok(S, items.every((c) => !!c.statusLabel && c.createdByName !== undefined), '每张单都有 statusLabel 与 createdByName');
  ok(S, items.some((c) => c.status === 'PENDING'), '基线含待审批单');
  ok(S, items.some((c) => c.statusLabel === '已批准'), '已批准单的 statusLabel 为中文（前端不映射）');

  // 发起变更
  const created = await call('POST', '/api/changes', {
    token: sup, query: { projectId: 'PG-001' },
    body: { title: '主卫增加壁龛', reason: '业主现场确认需增加收纳', deltaAmount: 2600, deltaDays: 1 },
  });
  eq(S, created.status, 200, '监理发起变更 200');
  const cid = ((created.data || {}).item || {}).id;
  eq(S, ((created.data || {}).item || {}).status, 'PENDING', '新单状态 PENDING');

  const noTitle = await call('POST', '/api/changes', { token: sup, query: { projectId: 'PG-001' }, body: { reason: 'x' } });
  eq(S, noTitle.status, 400, '缺 title → 400 MISSING_FIELD');
  const noReason = await call('POST', '/api/changes', { token: sup, query: { projectId: 'PG-001' }, body: { title: 'x' } });
  eq(S, noReason.status, 400, '缺 reason → 400 MISSING_FIELD');

  // 改单：仅创建人本人 + 仅待审批
  const edit = await call('PUT', '/api/changes/' + cid, { token: sup, body: { title: '主卫增加壁龛（改）' } });
  eq(S, edit.status, 200, '提出人改自己的待审批单 200');
  const editOther = await call('PUT', '/api/changes/chg-001', { token: sup, body: { title: 'x' } });
  eq(S, editOther.status, 403, '改别人的单 → 403（仅创建人本人）');

  // 审批：驳回必填意见
  const rejectNoNote = await call('POST', '/api/v2/changes/' + cid + '/flow', { token: own, body: { action: 'REJECT' } });
  eq(S, rejectNoNote.status, 400, '驳回不填意见 → 400');
  eq(S, rejectNoNote.body.errCode, 'DECISION_NOTE_REQUIRED', '错误码 DECISION_NOTE_REQUIRED（前端也会先挡）');

  const rejectOk = await call('POST', '/api/v2/changes/' + cid + '/flow', { token: own, body: { action: 'REJECT', note: '方案再核一次尺寸' } });
  eq(S, rejectOk.status, 200, '业主驳回（带意见）200');
  const rejected = (rejectOk.data || {}).item || {};
  eq(S, rejected.statusLabel, '已驳回', '驳回后 statusLabel=已驳回');
  eq(S, rejected.decisionNote, '方案再核一次尺寸', '审批意见落库');
  ok(S, !!rejected.decidedAt, '记录决定时间（屏上显示结论+意见）');

  // 已审批单不再可批
  const again = await call('POST', '/api/v2/changes/' + cid + '/flow', { token: own, body: { action: 'APPROVE' } });
  eq(S, again.status, 409, '重复审批 → 409 CHANGE_ALREADY_DECIDED');
  eq(S, again.body.errCode, 'CHANGE_ALREADY_DECIDED', '错误码 CHANGE_ALREADY_DECIDED');
  const editDecided = await call('PUT', '/api/changes/' + cid, { token: sup, body: { title: 'x' } });
  eq(S, editDecided.status, 409, '已驳回的单不能再改 → 409');

  // 非审批角色
  const bySupplier = await call('POST', '/api/v2/changes/chg-002/flow', { token: mat, body: { action: 'APPROVE' } });
  eq(S, bySupplier.status, 403, '供应商审批 → 403（白名单：业主/监理/ADMIN）');

  // 批准路径
  const approve = await call('POST', '/api/v2/changes/chg-002/flow', { token: sup, body: { action: 'APPROVE', note: '同意' } });
  eq(S, approve.status, 200, '监批批准 chg-002 → 200');
  eq(S, ((approve.data || {}).item || {}).statusLabel, '已批准', '批准后 statusLabel=已批准');

  // 未绑旧账套：无处落库 → 400
  const sup3 = await login('sup003');
  const noScope = await call('POST', '/api/changes', { token: sup3, query: { projectId: 'PG-003' }, body: { title: 't', reason: 'r' } });
  eq(S, noScope.status, 400, '未绑旧账套组提交变更 → 400');
  ok(S, /未绑定旧项目编号|SCOPE_REQUIRED|缺少 projectId/.test(String(noScope.body.message) + noScope.body.errCode),
    '未绑组拒绝理由指向「没有旧账套」而不是「你没权限」', noScope.body.message);

  // 监督节点（同屏读 progress）
  const pr = await call('GET', '/api/progress', { token: sup, query: { projectId: 'PG-001' } });
  eq(S, pr.status, 200, '屏 45 现场监督节点读 progress 200');
  ok(S, ((pr.data || {}).items || []).length > 0, '监督节点有数据');
}

/* ---------------- 云端 4174 只读核对 ---------------- */
async function cloudCheck() {
  const S = 'cloud';
  let res;
  try {
    res = await fetch('http://127.0.0.1:4174/api/health');
  } catch (e) {
    ok(S, false, '云端 4174 未响应（只读核对未执行）', e.message);
    return null;
  }
  const j = await res.json().catch(() => null);
  const d = (j && j.data) || {};
  eq(S, res.status, 200, '4174 /api/health 200');
  eq(S, d.groups, 30, '云端 groups = 30');
  // archives 不写死具体数：它是业务活数据（签验收单、签合同都会 +1，271→272→274）。
  // 这条断言的真实意图只是「云端实例可读、档案规模在合理量级、未被误清空或灌爆」，
  // 精确数值既无必要，也会随每次业务推进而误报。
  ok(S, Number.isFinite(d.archives) && d.archives >= 271 && d.archives < 1000,
    `云端 archives 可读且在合理量级（≥271），实际 ${d.archives}`, d.archives);
  return d;
}

/* ---------------- 主流程 ---------------- */
(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify_18_45_'));
  const snap = artifactSnapshot();
  let server = null;
  let code = 0;
  try {
    staticChecks();

    const engine = new OpsEngine({ dataDir });
    const started = await start({ port: PORT, host: '127.0.0.1', engine });
    server = started.server;
    console.log(`\n[隔离实例] ${started.url} · dataDir=${dataDir}\n`);

    await screen18();
    await screen25();
    await screen26();
    await screen42();
    await screen45();

    const cloud = await cloudCheck();

    console.log('屏   通过  失败   断言数');
    console.log('---- ------ ------ --------');
    let tp = 0; let tf = 0;
    for (const no of ['18', '25', '26', '42', '45', 'cloud']) {
      const b = bucket(no);
      tp += b.pass; tf += b.fail;
      console.log(String(no).padEnd(4) + ' ' + String(b.pass).padStart(6) + ' ' + String(b.fail).padStart(6)
        + ' ' + String(b.pass + b.fail).padStart(8));
    }
    console.log('---- ------ ------ --------');
    console.log('合计 ' + String(tp).padStart(6) + ' ' + String(tf).padStart(6) + ' ' + String(tp + tf).padStart(8));
    if (cloud) console.log(`\n[云端只读] groups=${cloud.groups} archives=${cloud.archives}（未写入）`);

    for (const no of ['18', '25', '26', '42', '45', 'cloud']) {
      const b = bucket(no);
      if (!b.fail) continue;
      console.log(`\n✗ 屏 ${no} 失败 ${b.fail} 条：`);
      for (const f of b.fails) console.log('  · ' + f);
    }
    code = tf === 0 ? 0 : 1;
    console.log(code === 0 ? '\n全部断言通过。' : '\n存在失败断言。');
  } catch (e) {
    console.error('脚本异常：', e);
    code = 1;
  } finally {
    artifactRestore(snap);
    if (server) await new Promise((r) => server.close(r));
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  process.exit(code);
})();
