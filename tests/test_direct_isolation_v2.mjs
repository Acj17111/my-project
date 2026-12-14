/**
 * tests/test_direct_isolation_v2.mjs · 定向私信隔离（第 9 / 15 条 / A8 / D-08 / AC-05）
 *
 * 场景（PG-001）：
 *  - A = mat001（材料供应，gacct-mat-001）→ B = own001（业主，gacct-own-001）
 *  - C = con001（同组第三方施工人员，gacct-con-001）
 *  - D = gacct-own-026（PG-026 业主，跨组）
 *
 * 断言：
 *  1. A→B 发送成功，仅 B 收到（inbox）、A 在 sent 可见；
 *  2. 同组第三方 C 列表 0 条、单条 404（不泄露存在性）；
 *  3. ADMIN 普通列表不可见（D-08）、单条 404；
 *  4. 跨组收件人 403 NOT_GROUP_MEMBER；非指定成员 403；防枚举（不存在账号同码）；
 *  5. 发给自己 400 SELF_MESSAGE_FORBIDDEN；
 *  6. 物理隔离：私信只落 directMessages，绝不进 v1 messages；
 *  7. 通知仅投递收件人 B（闪烁 + 铃声标志）。
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeEngine, req, login, artifactSnapshot, artifactRestore } from './helpers_v2.mjs';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

let engine, dataDir, snap;
let tA, tB, tC, tAdmin;
let dmId;
const MARK = 'QA-DM-9f3a7c-仅收发双方可见';

before(() => {
  snap = artifactSnapshot();
  ({ engine, dataDir } = makeEngine('wb_v2_dm_'));
  tA = login(engine, 'mat001', DEMO_PASSWORD);       // A 材料供应
  tB = login(engine, 'own001', DEMO_PASSWORD);       // B 业主（指定收件人）
  tC = login(engine, 'con001', DEMO_PASSWORD);       // C 同组第三方
  tAdmin = login(engine, 'admin', ADMIN_PASSWORD);   // ADMIN
});

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  artifactRestore(snap);
});

test('A→B 定向发送成功，内容双打码，仅 A/B 可见', () => {
  const sent = req(engine, 'POST', '/api/dm/messages', {
    projectId: 'PG-001', toUserId: 'gacct-own-001',
    content: `${MARK} 联系 13800001111 证件 110101199001011234`,
  }, tA, undefined, { 'idempotency-key': 'dm-send-1' });
  assert.equal(sent.status, 200, JSON.stringify(sent.body).slice(0, 300));
  const item = sent.body.data.item;
  dmId = item.id;
  assert.equal(item.to, 'gacct-own-001', '唯一收件人');
  assert.equal(item.from, 'gacct-mat-001');
  assert.ok(item.content.includes('138****1111'), '手机号下发打码');
  assert.match(item.content, /1101\*{10}1234/, '证件号下发打码');
  assert.ok(!item.content.includes('13800001111'), '明文手机号不得下发');

  // B 收到
  const inboxB = req(engine, 'GET', '/api/dm/messages', undefined, tB, { box: 'inbox', projectId: 'PG-001' });
  assert.equal(inboxB.status, 200);
  assert.ok(JSON.stringify(inboxB.body.data.items).includes(MARK), '指定收件人 B 应看到私信');
  assert.ok(inboxB.body.data.unreadCount >= 1);
  // A 发件箱可见
  const sentA = req(engine, 'GET', '/api/dm/messages', undefined, tA, { box: 'sent', projectId: 'PG-001' });
  assert.ok(JSON.stringify(sentA.body.data.items).includes(MARK), '发送方 A 在 sent 可见');
});

test('同组第三方 C 不可见（列表 0 条 + 单条 404 不泄露存在性）', () => {
  const inboxC = req(engine, 'GET', '/api/dm/messages', undefined, tC, { box: 'inbox' });
  assert.equal(inboxC.status, 200);
  assert.equal(inboxC.body.data.total, 0, 'C 收件箱应为空');
  assert.ok(!JSON.stringify(inboxC.body.data).includes(MARK));
  const sentC = req(engine, 'GET', '/api/dm/messages', undefined, tC, { box: 'sent' });
  assert.equal(sentC.body.data.total, 0);
  // 单条越权读：404 NOT_FOUND（与「记录不存在」一致，不泄露存在性）
  const one = req(engine, 'GET', `/api/dm/messages/${dmId}`, undefined, tC);
  assert.equal(one.status, 404);
  assert.equal(one.body.errCode, 'NOT_FOUND');
  // EP-20 兼容路径 /api/messages/{id} 同样 404
  const one2 = req(engine, 'GET', `/api/messages/${dmId}`, undefined, tC);
  assert.equal(one2.status, 404);
  assert.equal(one2.body.errCode, 'NOT_FOUND');
});

test('D-08：ADMIN 普通消息列表不可见他人私信，单条 404（无例外）', () => {
  for (const box of ['inbox', 'sent']) {
    const r = req(engine, 'GET', '/api/dm/messages', undefined, tAdmin, { box });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.total, 0, `ADMIN ${box} 不得出现他人私信`);
    assert.ok(!JSON.stringify(r.body.data).includes(MARK));
    const r2 = req(engine, 'GET', '/api/messages', undefined, tAdmin, { box });
    assert.ok(!JSON.stringify(r2.body.data || {}).includes(MARK), `ADMIN /api/messages?box=${box} 同样不可见`);
  }
  const one = req(engine, 'GET', `/api/dm/messages/${dmId}`, undefined, tAdmin);
  assert.equal(one.status, 404, 'ADMIN 单条读他人私信应 404（D-08 无例外）');
  assert.equal(one.body.errCode, 'NOT_FOUND');
});

test('跨组收件人 403 / 非指定成员 403 / 防枚举（不存在账号同码）', () => {
  // 跨组：PG-026 业主不是 PG-001 指定成员
  const cross = req(engine, 'POST', '/api/dm/messages', {
    projectId: 'PG-001', toUserId: 'gacct-own-026', content: '跨组消息',
  }, tA, undefined, { 'idempotency-key': 'dm-cross-1' });
  assert.equal(cross.status, 403);
  assert.equal(cross.body.errCode, 'NOT_GROUP_MEMBER');
  // 同平台存在、但非本组指定成员（mat003 不在 PG-001 designatedMembers）
  const notMember = req(engine, 'POST', '/api/dm/messages', {
    projectId: 'PG-001', toUserId: 'gacct-mat-003', content: '非指定成员',
  }, tA, undefined, { 'idempotency-key': 'dm-notmem-1' });
  assert.equal(notMember.status, 403);
  assert.equal(notMember.body.errCode, 'NOT_GROUP_MEMBER');
  // 不存在的账号：与「非成员」统一 403 NOT_GROUP_MEMBER，防账号枚举（架构 §6.5）
  const ghost = req(engine, 'POST', '/api/dm/messages', {
    projectId: 'PG-001', toUserId: 'gacct-own-999', content: '枚举探测',
  }, tA, undefined, { 'idempotency-key': 'dm-ghost-1' });
  assert.equal(ghost.status, 403);
  assert.equal(ghost.body.errCode, 'NOT_GROUP_MEMBER', '不存在与非成员必须同码，不得泄露账号存在性');
  assert.equal(ghost.body.message, notMember.body.message, '错误文案也应一致（防枚举）');
});

test('发给自己 400 SELF_MESSAGE_FORBIDDEN；缺参 400', () => {
  const self = req(engine, 'POST', '/api/dm/messages', {
    projectId: 'PG-001', toUserId: 'gacct-mat-001', content: '发给自己',
  }, tA, undefined, { 'idempotency-key': 'dm-self-1' });
  assert.equal(self.status, 400);
  assert.equal(self.body.errCode, 'SELF_MESSAGE_FORBIDDEN');
  const noTo = req(engine, 'POST', '/api/dm/messages', { projectId: 'PG-001', content: '缺收件人' }, tA);
  assert.equal(noTo.status, 400);
  assert.equal(noTo.body.errCode, 'TOUSER_REQUIRED', '/api/dm/messages 强制 toUserId，无留言板回落');
  const noPid = req(engine, 'POST', '/api/dm/messages', { toUserId: 'gacct-own-001', content: '缺上下文' }, tA);
  assert.equal(noPid.status, 400);
  assert.equal(noPid.body.errCode, 'SCOPE_REQUIRED');
});

test('物理隔离：私信只落 directMessages，绝不进 v1 留言板 messages', () => {
  assert.ok(engine.d.directMessages.some((x) => x.id === dmId && x.content.includes(MARK.slice(0, 12))));
  assert.ok(!engine.d.messages.some((x) => String(x.content || '').includes(MARK.slice(0, 12))), 'v1 messages 不得含私信');
});

test('通知仅投递被指定收件人 B（flash + ring），C 无此通知', () => {
  const nb = req(engine, 'GET', '/api/notifications', undefined, tB, {});
  assert.equal(nb.status, 200);
  const hit = nb.body.data.items.find((n) => n.refId === dmId);
  assert.ok(hit, 'B 应收到 MESSAGE 通知');
  assert.equal(hit.type, 'MESSAGE');
  assert.equal(hit.flash, true, '召唤/消息通知带闪烁');
  assert.equal(hit.ring, true, '召唤/消息通知带铃声');
  const nc = req(engine, 'GET', '/api/notifications', undefined, tC, {});
  assert.ok(!nc.body.data.items.some((n) => n.refId === dmId), 'C 不得收到该通知');
});

test('仅收件人可标记已读（PATCH），发送方标记被拒', () => {
  const byA = req(engine, 'PATCH', `/api/dm/messages/${dmId}`, { read: true }, tA, undefined, { 'idempotency-key': 'dm-read-a' });
  assert.equal(byA.status, 403, '发送方不得标记已读');
  assert.equal(byA.body.errCode, 'PERMISSION_DENIED');
  const byB = req(engine, 'PATCH', `/api/dm/messages/${dmId}`, { read: true }, tB, undefined, { 'idempotency-key': 'dm-read-b' });
  assert.equal(byB.status, 200);
  assert.ok(byB.body.data.item.readAt, '收件人标记已读后写 readAt');
});

test('幂等键重放：同键重复发送不产生第二条私信', () => {
  const before = engine.d.directMessages.length;
  const r1 = req(engine, 'POST', '/api/dm/messages', {
    projectId: 'PG-001', toUserId: 'gacct-own-001', content: 'QA幂等消息',
  }, tA, undefined, { 'idempotency-key': 'dm-idem-fix-1' });
  assert.equal(r1.status, 200);
  const r2 = req(engine, 'POST', '/api/dm/messages', {
    projectId: 'PG-001', toUserId: 'gacct-own-001', content: 'QA幂等消息',
  }, tA, undefined, { 'idempotency-key': 'dm-idem-fix-1' });
  assert.equal(r2.body.idempotencyReplay, true, '同键重放应标记 idempotencyReplay');
  assert.equal(engine.d.directMessages.length, before + 1, '重放不得重复写入');
});
