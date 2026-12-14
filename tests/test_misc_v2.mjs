/**
 * tests/test_misc_v2.mjs · 杂项专项（qa-engineer）
 *  1. 每日归档幂等（重复 409 DAILY_ARCHIVE_EXISTS，QA-F03 已修复；写路径自动收口）；
 *  2. 报价单价可见性（Q-16 / N-01：指定收发双方可见 unitPrice，非参与方/跨组不可见；
 *     SUPPLIER/CONTRACTOR 对 budget 档案仍 403——54 格不放宽）；
 *  3. EP-86 组级推进：completedAt 双写 groups + flowStates、回退清理、非法迁移 409；
 *  4. 安全项实测：T-10 非 ADMIN 不下发成员全量、C-02 人员搜索无档案引用、
 *     手机号/证件号打码、上传 MIME 白名单（zip 拒绝）、6MB/8MB 上限、
 *     D-09 附件下载类型级 403 → 实例级 404、审计 fail-closed。
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeEngine, req, login, artifactSnapshot, artifactRestore } from './helpers_v2.mjs';
import { createAppServer } from '../server/index.js';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

let engine, dataDir, snap;
let tAdmin, tOwner10, tDesign11, tOwner11, tSup11, tMat11, tCon11, tMat12, tSup11x;

before(async () => {
  snap = artifactSnapshot();
  ({ engine, dataDir } = makeEngine('wb_v2_misc_'));
  tAdmin = login(engine, 'admin', ADMIN_PASSWORD);
  tOwner10 = login(engine, 'own010', DEMO_PASSWORD);
  tDesign11 = login(engine, 'des001', DEMO_PASSWORD);
  tOwner11 = login(engine, 'own011', DEMO_PASSWORD);
  tSup11x = login(engine, 'sup001', DEMO_PASSWORD);   // PG-011 监理（报价非参与方）
  tMat11 = login(engine, 'mat003', DEMO_PASSWORD);    // PG-011 指定供应商（报价收件人）
  tMat12 = login(engine, 'mat004', DEMO_PASSWORD);    // PG-011 指定供应商（非收件人）
  tCon11 = login(engine, 'con003', DEMO_PASSWORD);    // PG-011 指定施工（报价收件人）
});

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  artifactRestore(snap);
});

const step = (pid, token, stageKey) =>
  req(engine, 'POST', `/api/flow/${pid}/step`, { action: 'COMPLETE', stageKey }, token, undefined, { 'idempotency-key': `m-${pid}-${stageKey}` });

/* ---------------- 1. 每日归档幂等 ---------------- */

test('每日归档：显式归档 200 → 重复 409 DAILY_ARCHIVE_EXISTS；私信写路径自动收口', () => {
  const today = engine.now().slice(0, 10);
  const first = req(engine, 'POST', '/api/archive/daily', {
    projectId: 'PG-010', date: today, texts: [{ content: 'QA归档文字 13800003333' }], photoFileIds: [],
  }, tOwner10, undefined, { 'idempotency-key': 'daily-1' });
  assert.ok(first.status === 200 || (first.status === 409 && first.body.errCode === 'DAILY_ARCHIVE_EXISTS'),
    `首次归档应 200（或已存在 409）：${first.status} ${JSON.stringify(first.body).slice(0, 200)}`);
  if (first.status === 200) {
    assert.ok(first.body.data.archive.diskOk, '归档应真实落盘');
    assert.equal(first.body.data.backup.uploadedToCloud, false, '备份适配层未真实上云（D-07）');
    assert.equal(first.body.data.backup.provider, 'local-sim');
  }
  const repeat = req(engine, 'POST', '/api/archive/daily', {
    projectId: 'PG-010', date: today, texts: [{ content: 'QA重复归档' }], photoFileIds: [],
  }, tOwner10, undefined, { 'idempotency-key': 'daily-2' });
  // QA-F03 已修复：判定改为直接扫 dailyArchives 集合（engine.js:1084），不再依赖
  // idx.dailyByProjectDate 运行时缓存 —— 同进程内第二次显式归档稳定返回 409。
  assert.equal(repeat.status, 409, `重复归档应 409 拒绝，实得 ${repeat.status}`);
  assert.equal(repeat.body.errCode, 'DAILY_ARCHIVE_EXISTS');
  assert.equal(engine.d.dailyArchives.filter((x) => x.projectId === 'PG-010').length, 1,
    '幂等硬不变量：同项目同日不得产生第二条归档记录');

  // 私信写路径自动收口（覆盖率 100% 不依赖前端主动调用）：同日追加合并，不产生第二条日归档
  const daysBefore = engine.d.dailyArchives.filter((x) => x.projectId === 'PG-010').length;
  const dm = req(engine, 'POST', '/api/dm/messages', {
    projectId: 'PG-010', toUserId: 'gacct-des-010', content: 'QA自动归档私信',
  }, tOwner10, undefined, { 'idempotency-key': 'daily-dm-1' });
  assert.equal(dm.status, 200);
  const day = engine.d.dailyArchives.find((x) => x.projectId === 'PG-010' && x.date === today);
  assert.ok(day, '私信应触发当日归档');
  assert.ok(day.textCount >= 2, `同日多笔写入应合并计数：textCount=${day.textCount}`);
  assert.equal(engine.d.dailyArchives.filter((x) => x.projectId === 'PG-010').length, daysBefore, '同日不产生重复归档记录');

  // 查询可见性：本组成员可查，跨组不可查
  const list = req(engine, 'GET', '/api/archive/daily', undefined, tOwner10, { projectId: 'PG-010' });
  assert.equal(list.status, 200);
  assert.ok(list.body.data.total >= 1);
  const tOut = login(engine, 'own026', DEMO_PASSWORD);
  const out = req(engine, 'GET', '/api/archive/daily', undefined, tOut, { projectId: 'PG-010' });
  assert.equal(out.status, 403);
  assert.equal(out.body.errCode, 'PROJECT_OUT_OF_SCOPE');
});

/* ---------------- 2. 报价单价可见性（Q-16 / N-01） ---------------- */

test('Q-16：报价清单 unitPrice 仅定向收发双方 + 本组 OWNER + ADMIN 可见；非参与方 0 条 / 跨组 403', () => {
  // 前置：PG-011 推进到 WF_05（业主总价确认）
  assert.equal(step('PG-011', tOwner11, 'WF_01_BUDGET_NEGOTIATION').status, 200);
  assert.equal(step('PG-011', tDesign11, 'WF_02_DRAWING_CONFIRMED').status, 200);
  assert.equal(step('PG-011', tDesign11, 'WF_03_SITE_INFO_SYNCED').status, 200);
  assert.equal(step('PG-011', tDesign11, 'WF_04_BUDGET_TABLE_READY').status, 200);
  assert.equal(step('PG-011', tOwner11, 'WF_05_OWNER_PRICE_CONFIRMED').status, 200);

  const sent = req(engine, 'POST', '/api/flow/quotes', {
    projectId: 'PG-011', toUserIds: ['gacct-mat-003', 'gacct-con-003'],
    items: [{ name: '瓷砖', spec: '750x1500', unit: '㎡', qty: 96, unitPrice: 268 }],
  }, tDesign11, undefined, { 'idempotency-key': 'q16-1' });
  assert.equal(sent.status, 200, JSON.stringify(sent.body).slice(0, 200));
  const quoteId = sent.body.data.quote.id;

  // 指定收件人（材料/施工）能读到单价 —— 不受 budget 读矩阵裁剪
  for (const [label, t] of [['材料收件人', tMat11], ['施工收件人', tCon11]]) {
    const r = req(engine, 'GET', '/api/flow/quotes', undefined, t, { projectId: 'PG-011' });
    assert.equal(r.status, 200, label);
    const q = r.body.data.items.find((x) => x.id === quoteId);
    assert.ok(q, `${label} 应看到报价单`);
    assert.equal(q.items[0].unitPrice, 268, `${label} 的 unitPrice 不得被置 null（Q-16）`);
    assert.equal(typeof q.items[0].unitPrice, 'number');
  }
  // 发送方 / 本组 OWNER / ADMIN 可见
  const byDesign = req(engine, 'GET', '/api/flow/quotes', undefined, tDesign11, { projectId: 'PG-011' });
  assert.ok(byDesign.body.data.items.some((x) => x.id === quoteId));
  const byOwner = req(engine, 'GET', '/api/flow/quotes', undefined, tOwner11, { projectId: 'PG-011' });
  assert.ok(byOwner.body.data.items.some((x) => x.id === quoteId));
  const byAdmin = req(engine, 'GET', '/api/flow/quotes', undefined, tAdmin, { projectId: 'PG-011' });
  assert.ok(byAdmin.body.data.items.some((x) => x.id === quoteId));

  // 同组非参与方（监理、未被指定的供应商 mat012）→ 0 条
  for (const [label, t] of [['同组监理', tSup11x], ['同组未指定供应商', tMat12]]) {
    const r = req(engine, 'GET', '/api/flow/quotes', undefined, t, { projectId: 'PG-011' });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.items.length, 0, `${label} 不得看到报价单（第 9 条屏蔽第三方）`);
  }
  // 跨组成员 → 403
  const tOut = login(engine, 'own026', DEMO_PASSWORD);
  const cross = req(engine, 'GET', '/api/flow/quotes', undefined, tOut, { projectId: 'PG-011' });
  assert.equal(cross.status, 403);
  assert.equal(cross.body.errCode, 'NOT_GROUP_MEMBER');

  // 对照：报价参与方（SUPPLIER）对 budget 档案仍不可读 —— 54 格一格不放宽
  const budget = req(engine, 'GET', '/api/archives', undefined, tMat11, { projectId: 'PG-011', type: 'budget' });
  assert.equal(budget.status, 403);
  assert.equal(budget.body.errCode, 'PERMISSION_DENIED', 'Q-16 不等于放宽 budget 档案权限');

  // 议价 / 报价确定链路（S-06）
  const reply = req(engine, 'POST', `/api/flow/quotes/${quoteId}/reply`, { content: '价格偏高，议价' }, tMat11, undefined, { 'idempotency-key': 'q16-r1' });
  assert.equal(reply.status, 200, '指定收件人可回复议价');
  const replyByOutsider = req(engine, 'POST', `/api/flow/quotes/${quoteId}/reply`, { content: '旁路' }, tSup11x, undefined, { 'idempotency-key': 'q16-r2' });
  assert.equal(replyByOutsider.status, 403, '非参与方不得回复');
  assert.equal(replyByOutsider.body.errCode, 'PERMISSION_DENIED');
  const negotiate = req(engine, 'POST', `/api/flow/quotes/${quoteId}/negotiate`, { items: [{ name: '瓷砖', qty: 96, unitPrice: 250 }] }, tMat11, undefined, { 'idempotency-key': 'q16-n1' });
  assert.equal(negotiate.status, 200);
  assert.equal(negotiate.body.data.quote.status, 'NEGOTIATING');
  // 报价确定仅 OWNER/ADMIN
  const finBySupplier = req(engine, 'POST', `/api/flow/quotes/${quoteId}/finalize`, { confirmed: true, totalAmount: 24000 }, tMat11, undefined, { 'idempotency-key': 'q16-f1' });
  assert.equal(finBySupplier.status, 403);
  const fin = req(engine, 'POST', `/api/flow/quotes/${quoteId}/finalize`, { confirmed: true, totalAmount: 24000 }, tOwner11, undefined, { 'idempotency-key': 'q16-f2' });
  assert.equal(fin.status, 200);
  assert.equal(fin.body.data.quote.status, 'FINALIZED');
  assert.ok(fin.body.data.ownerPriceConfirmed.confirmedBy === 'gacct-own-011');
  const afterFin = req(engine, 'POST', `/api/flow/quotes/${quoteId}/negotiate`, { items: [] }, tMat11, undefined, { 'idempotency-key': 'q16-n2' });
  assert.equal(afterFin.status, 409, '报价已定价不可再议价');
  assert.equal(afterFin.body.errCode, 'QUOTE_SEALED');
});

/* ---------------- 3. EP-86 组级推进双写 ---------------- */

test('EP-86 组级推进：COMPLETED 双写 groups/flowStates.completedAt，回退清理，非法迁移 409', () => {
  const tOwner1 = login(engine, 'own001', DEMO_PASSWORD);
  // 非 ADMIN → 403
  const denied = req(engine, 'POST', '/api/admin/groups/PG-004/transition', { to: 'COMPLETED' }, tOwner1);
  assert.equal(denied.status, 403);
  assert.equal(denied.body.errCode, 'ADMIN_ONLY');
  // 不存在的组 → 404
  const ghost = req(engine, 'POST', '/api/admin/groups/PG-999/transition', { to: 'ACTIVE' }, tAdmin);
  assert.equal(ghost.status, 404);
  // PG-004（种子 ACTIVE）→ COMPLETED：双写
  const done = req(engine, 'POST', '/api/admin/groups/PG-004/transition', { to: 'COMPLETED' }, tAdmin, undefined, { 'idempotency-key': 'ep86-1' });
  assert.equal(done.status, 200, JSON.stringify(done.body).slice(0, 200));
  const g4 = engine.d.groups.find((x) => x.code === 'PG-004');
  const s4 = engine.d.flowStates.find((x) => x.projectId === 'PG-004');
  assert.ok(g4.completedAt, 'groups.completedAt 应写入（D-10 唯一真值源）');
  assert.ok(s4.completedAt, 'flowStates.completedAt 应双写（EP-86 兼容落点）');
  assert.equal(g4.completedAt, s4.completedAt, '双写值必须一致');
  // 端点下发
  const view = req(engine, 'GET', '/api/groups', undefined, tAdmin, { projectId: 'PG-004' });
  assert.equal(view.body.data.items[0].completedAt, g4.completedAt, 'EP-13/14 应下发 completedAt');
  // 非法迁移（COMPLETED → DRAFT）→ 409
  const bad = req(engine, 'POST', '/api/admin/groups/PG-004/transition', { to: 'DRAFT' }, tAdmin);
  assert.equal(bad.status, 409);
  assert.equal(bad.body.errCode, 'INVALID_TRANSITION');
  // COMPLETED → ACTIVE 回退：双清 completedAt（避免误触发封存）
  const back = req(engine, 'POST', '/api/admin/groups/PG-004/transition', { to: 'ACTIVE' }, tAdmin, undefined, { 'idempotency-key': 'ep86-2' });
  assert.equal(back.status, 200);
  assert.equal(g4.completedAt ?? null, null, '回退应清 groups.completedAt');
  assert.equal(s4.completedAt ?? null, null, '回退应清 flowStates.completedAt');
  // PG-009（DRAFT）→ COMPLETED 跳步 → 409；DRAFT → ACTIVE 合法
  // 【2026-12-04 基线变更 90→30 组】原用 PG-007，但新状态轮转下 PG-007 已是 ACTIVE，
  // 改用实际为 DRAFT 的 PG-009，保持「DRAFT 跳步被拒」这一测试语义不变。
  const skip = req(engine, 'POST', '/api/admin/groups/PG-009/transition', { to: 'COMPLETED' }, tAdmin);
  assert.equal(skip.status, 409);
  const ok = req(engine, 'POST', '/api/admin/groups/PG-009/transition', { to: 'ACTIVE' }, tAdmin, undefined, { 'idempotency-key': 'ep86-3' });
  assert.equal(ok.status, 200);
});

/* ---------------- 4. 安全项实测 ---------------- */

test('T-10：非 ADMIN 不下发他人 userId 全量；ADMIN 域可完整枚举', () => {
  const tOwner1 = login(engine, 'own001', DEMO_PASSWORD);
  const asOwner = req(engine, 'GET', '/api/groups', undefined, tOwner1, { projectId: 'PG-001' });
  assert.equal(asOwner.status, 200);
  const raw = JSON.stringify(asOwner.body.data);
  assert.ok(!raw.includes('gacct-des-001'), '非 ADMIN 不得看到本组设计 userId');
  assert.ok(!raw.includes('gacct-mat-001'), '非 ADMIN 不得看到本组供应 userId');
  const item = asOwner.body.data.items[0];
  assert.ok(item.designatedMembers === null || item.designatedMembers === undefined, 'designatedMembers 应省略');
  assert.equal(item.memberCount, 10);
  const asAdmin = req(engine, 'GET', '/api/groups', undefined, tAdmin, { projectId: 'PG-001' });
  assert.ok(JSON.stringify(asAdmin.body.data).includes('gacct-des-001'), 'ADMIN 域应可枚举指定成员');
});

test('C-02 / F-10：人员搜索候选集=本组指定成员−自己，无任何档案引用，不跨组', () => {
  const tMat1 = login(engine, 'mat001', DEMO_PASSWORD);
  const r = req(engine, 'GET', '/api/people/search', undefined, tMat1, { projectId: 'PG-001' });
  assert.equal(r.status, 200);
  const raw = JSON.stringify(r.body.data);
  assert.ok(!raw.includes('gacct-mat-001'), '候选集不含自己');
  assert.ok(!raw.includes('gacct-own-026'), '候选集不含跨组成员');
  assert.ok(!raw.includes('archiveRef') && !raw.includes('fileIds') && !raw.includes('archives'), 'C-02：人员搜索不得携带档案内容/引用');
  const ids = r.body.data.items.map((x) => x.userId);
  assert.ok(ids.includes('gacct-own-001') && ids.includes('gacct-con-001'), '候选集应含本组其他指定成员');
  // 打码字段
  for (const p of r.body.data.items) assert.match(p.phone, /^138\*\*\*\*\d{4}$/, '人员搜索电话必须打码');
});

test('上传安全：zip 拒绝（T-03）、6MB 二进制上限、8MB 请求体上限（HTTP 层）', async () => {
  // zip → 415（进程内）
  const zip = req(engine, 'POST', '/api/files/upload', {
    fileName: 'a.zip', mime: 'application/zip', size: 1, base64: Buffer.from('x').toString('base64'),
  }, tOwner10, undefined, { 'idempotency-key': 'up-zip' });
  assert.equal(zip.status, 415);
  assert.equal(zip.body.errCode, 'UNSUPPORTED_MEDIA_TYPE', 'T-03：压缩包一律拒绝');
  // 6MB+1 二进制 → 413（进程内）
  const bigBuf = Buffer.alloc(6 * 1024 * 1024 + 1, 7);
  const big = req(engine, 'POST', '/api/files/upload', {
    fileName: 'big.png', mime: 'image/png', size: bigBuf.length, base64: bigBuf.toString('base64'),
  }, tOwner10, undefined, { 'idempotency-key': 'up-big' });
  assert.equal(big.status, 413);
  assert.equal(big.body.errCode, 'FILE_TOO_LARGE');

  // HTTP 层：起服务验证正常上传 + D-09 下载二分 + 8MB 请求体上限（QA-F04 已修复：
  // 413 声明 Connection: close 并销毁连接，后续请求走新连接）
  const server = createAppServer(engine);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    // 正常小文件上传（ADMIN）→ 200
    const pngB64 = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
    const up = await fetch(base + '/api/files/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tAdmin, 'Idempotency-Key': 'up-http-2' },
      body: JSON.stringify({ fileName: 'qa.png', mime: 'image/png', size: 16, base64: pngB64, projectId: 'PG-001' }),
    });
    const upJson = await up.json();
    assert.equal(up.status, 200, JSON.stringify(upJson).slice(0, 200));
    const attId = upJson.data.item.id;
    assert.ok(!('diskKey' in upJson.data.item), '附件元数据不得下发 diskKey');

    // D-09 下载二分：先把附件挂到 PG-001 的 acceptance 档案（arc-001-009）
    const mount = req(engine, 'POST', '/api/archives/arc-001-009/files', { fileIds: [attId] }, tAdmin, undefined, { 'idempotency-key': 'up-mount' });
    assert.equal(mount.status, 200, JSON.stringify(mount.body).slice(0, 200));
    // OWNER 下载 acceptance 类型附件 → 类型级 403 PERMISSION_DENIED（先类型后实例）
    const dl403 = await fetch(`${base}/api/files/${attId}/download`, { headers: { Authorization: 'Bearer ' + tOwner10 } });
    assert.equal(dl403.status, 403);
    assert.equal((await dl403.json()).errCode, 'PERMISSION_DENIED');
    // ADMIN 下载 → 200
    const dl200 = await fetch(`${base}/api/files/${attId}/download`, { headers: { Authorization: 'Bearer ' + tAdmin } });
    assert.equal(dl200.status, 200, 'ADMIN 应可下载');
    // 实例级：下载不存在的附件 id → 404（与「文件不存在」一致）
    const dl404 = await fetch(`${base}/api/files/att-999/download`, { headers: { Authorization: 'Bearer ' + tAdmin } });
    assert.equal(dl404.status, 404);

    // HTTP 层 8MB 请求体上限 + QA-F04 验证：413 响应声明 Connection: close 并销毁连接，
    // 同连接池的下一请求走新连接，不再 ECONNRESET。
    const overSize = Buffer.alloc(1024 * 1024 * 7, 7).toString('base64'); // ~9.4MB body > 8MB
    const tooLarge = await fetch(base + '/api/files/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tAdmin, 'Idempotency-Key': 'up-http-1' },
      body: JSON.stringify({ fileName: 'b.png', mime: 'image/png', base64: overSize }),
    });
    assert.equal(tooLarge.status, 413, 'HTTP 层 8MB 上限');
    const errJson = await tooLarge.json();
    assert.equal(errJson.errCode, 'BODY_TOO_LARGE');
    assert.equal(tooLarge.headers.get('connection'), 'close', 'QA-F04：413 响应应声明 Connection: close');
    // QA-F04 回归：413 之后同客户端的下一请求应正常响应（修复前此处 ECONNRESET）
    const after413 = await fetch(base + '/api/files/att-999/download', { headers: { Authorization: 'Bearer ' + tAdmin } });
    assert.equal(after413.status, 404, 'QA-F04：413 后下一请求不再 ECONNRESET（404=正常业务响应）');
  } finally {
    // 大请求体被提前 413 后 undici keep-alive 连接仍活跃，须先断开再 close（否则 close 永不回调）
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test('审计 fail-closed：审计写失败时普通写操作 422 拒绝', () => {
  assert.equal(req(engine, 'POST', '/api/admin/audit-toggle', { available: false }, tAdmin).status, 200);
  const blocked = req(engine, 'POST', '/api/archives', {
    projectId: 'PG-001', type: 'documents', title: 'QA审计故障测试',
  }, tAdmin, undefined, { 'idempotency-key': 'audit-fail-1' });
  assert.equal(blocked.status, 422);
  assert.equal(blocked.body.errCode, 'AUDIT_WRITE_FAILED', '审计写失败应 fail-closed');
  assert.equal(req(engine, 'POST', '/api/admin/audit-toggle', { available: true }, tAdmin).status, 200);
});
