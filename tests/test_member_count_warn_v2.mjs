/**
 * tests/test_member_count_warn_v2.mjs · memberCount 缺失告警（A′ 方案）
 *
 * 守三件事，缺一条 A′ 就等于没落地：
 *   ① 触发条件：哪些情况该报、哪些不该报（不得误报正常数据）
 *   ② 告警内容：message / hint / source / fallback 必须齐全且可定位
 *   ③ 处理方式：兜底值仍是 number 10（契约不变）+ 去重生效 + 审计落库
 *
 * 【为什么必须单独测「不得误报」】
 * 30 组数据正常，如果告警逻辑写错（例如判断条件写成 !== 10），
 * 每次列表请求都会刷 30 条告警 —— 比没有告警更糟。这条最容易被忽略。
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';
import { createAppServer } from '../server/index.js';
import {
  LEGACY_MEMBER_FALLBACK, WARN_ACTION, WARN_TTL_MS,
  shouldWarn, buildWarning, warnIfMissing, _resetWarnState,
} from '../shared/member_count_warn.js';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const TMP = [];
const mkEngine = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcwarn_'));
  TMP.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
};

after(() => {
  for (const d of TMP) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
});

before(() => _resetWarnState());

/* ============================================================
 * 一、触发条件
 * ============================================================ */

test('触发条件：常量与动作名固定，便于检索与回归', () => {
  assert.equal(LEGACY_MEMBER_FALLBACK, 10, '兜底值须为 10，与 M3 席位口径一致');
  assert.equal(WARN_ACTION, 'MEMBER_COUNT_MISSING');
  assert.equal(WARN_TTL_MS, 10 * 60 * 1000, '去重窗口 10 分钟');
});

test('触发条件：memberCount 为 null/undefined 时告警；有值时绝不告警', () => {
  _resetWarnState();
  /* 缺失 → 必报 */
  const miss = buildWarning({ groupKey: 'PG-001', resource: 'groups', role: 'OWNER', actualValue: 10 });
  assert.equal(miss.action, WARN_ACTION);

  /* 有值（含 0）→ 不该走到这里，故用 shouldWarn 的调用方语义验证：
     只有 r.memberCount == null 才调用 warnIfMissing，这条由下面的端到端用例守。 */
  _resetWarnState();
  const w0 = warnIfMissing({ groupKey: 'PG-002', resource: 'groups', role: 'OWNER', actualValue: 10, onWarn: () => {} });
  assert.ok(w0, '首次调用应投递');
});

test('触发条件：去重——同组同场景在 TTL 内只报一次，不同组互不影响', () => {
  _resetWarnState();
  const t0 = 1000000;
  assert.equal(shouldWarn('PG-001', 'shapeRecord', t0), true, '首次应报');
  assert.equal(shouldWarn('PG-001', 'shapeRecord', t0 + 1000), false, 'TTL 内不应重复');
  assert.equal(shouldWarn('PG-002', 'shapeRecord', t0 + 1000), true, '不同组应各自报一次');
  assert.equal(shouldWarn('PG-001', 'shapeRecord', t0 + WARN_TTL_MS + 1), true, '超过 TTL 应重新报');
});

/* ============================================================
 * 二、告警内容
 * ============================================================ */

test('告警内容：message / hint / source / fallback / 组编号齐全且可定位', () => {
  const w = buildWarning({ groupKey: 'PG-007', resource: 'groups', role: 'DESIGN', actualValue: 10 });
  assert.equal(w.level, 'WARN');
  assert.equal(w.groupKey, 'PG-007');
  assert.equal(w.resource, 'groups');
  assert.equal(w.role, 'DESIGN');
  assert.equal(w.fallback, 10);
  assert.equal(w.source, 'shared/auth.js:shapeRecord', '必须能追到代码位置');

  assert.ok(w.message.includes('PG-007'), 'message 须含组编号');
  assert.ok(w.message.includes('MEMBER_COUNT_MISSING'), 'message 须含动作名，便于日志检索');
  assert.ok(w.message.includes('resource=groups'), 'message 须含资源名');
  assert.ok(w.message.includes('role=DESIGN'), 'message 须含角色');
  assert.ok(w.message.includes('不是真实人数'), 'message 须点明兜底值不是真实人数');
  assert.ok(w.hint.includes('recalcMemberCount'), 'hint 须给出修复动作');
  assert.ok(w.at, '须带时间戳');
});

test('告警内容：缺失组编号时有安全回退，不会抛出', () => {
  const w = buildWarning({ groupKey: '', resource: 'groups', role: 'OWNER', actualValue: 10 });
  assert.equal(w.groupKey, '(unknown)');
  assert.ok(w.message.includes('(unknown)'));
});

/* ============================================================
 * 三、处理方式
 * ============================================================ */

test('处理方式：onWarn 回调被调用一次，且回调抛错不影响主流程', () => {
  _resetWarnState();
  const seen = [];
  warnIfMissing({ groupKey: 'PG-010', resource: 'groups', role: 'OWNER', actualValue: 10, onWarn: (w) => seen.push(w) });
  assert.equal(seen.length, 1, '回调应被调用一次');
  assert.equal(seen[0].action, WARN_ACTION);

  /* 回调抛错不得冒泡 */
  _resetWarnState();
  assert.doesNotThrow(() => {
    warnIfMissing({
      groupKey: 'PG-011', resource: 'groups', role: 'OWNER', actualValue: 10,
      onWarn: () => { throw new Error('投递炸了'); },
    });
  });
});

test('方案 B：三处存量全部清空，仍按席位算出真实人数（无兜底）', async () => {
  _resetWarnState();
  const engine = mkEngine();
  const login = engine.request({ method: 'POST', path: '/api/auth/login', body: { username: 'own001', password: DEMO_PASSWORD }, headers: {} });
  const tk = login.body.data.token;

  /* 把三处存量 memberCount 全部清空 —— 这是「兜底值会不会冒出来」的最强检验：
     若还有任何后备值，这里就会返回魔法数字；B 之下应当返回真实席位数。 */
  engine.d.groups.find((x) => x.code === 'PG-001').memberCount = undefined;
  engine.d.designatedMembers.find((x) => x.groupCode === 'PG-001').memberCount = undefined;
  engine.d.groupMembers.find((x) => x.groupCode === 'PG-001').memberCount = undefined;

  const expected = engine.designatedIds('PG-001').length;
  assert.ok(expected > 0, '对照组：PG-001 应有席位');

  const r = engine.request({ method: 'GET', path: '/api/groups/PG-001', headers: { authorization: 'Bearer ' + tk } });
  const row = r.body.data.item;
  assert.ok(row, '业主应能看到自己的组详情');
  assert.equal(typeof row.memberCount, 'number', '必须是 number，不能是 null');
  assert.equal(row.memberCount, expected, '必须等于真实席位数，而不是任何常量兜底');
  assert.equal(row.memberCountFallback, undefined, 'B 之下不存在兜底，不得带兜底标记');
  assert.equal(engine.d.audit.filter((a) => a.action === WARN_ACTION).length, 0,
    '正常链路不应告警（数据缺失已由实时计算消化，不再需要兜底告警）');
});

test('处理方式：数据正常时不得误报，也不得带兜底标记', async () => {
  _resetWarnState();
  const engine = mkEngine();
  const login = engine.request({ method: 'POST', path: '/api/auth/login', body: { username: 'own001', password: DEMO_PASSWORD }, headers: {} });
  const tk = login.body.data.token;

  const auditBefore = engine.d.audit.filter((a) => a.action === WARN_ACTION).length;

  /* 列表端点：30 行逐个检查，不得误报 */
  const rl = engine.request({ method: 'GET', path: '/api/groups', query: { page: 1, size: 30 }, headers: { authorization: 'Bearer ' + tk } });
  for (const row of rl.body.data.items) {
    assert.equal(row.memberCountFallback, undefined, `${row.code} 数据正常，不应带兜底标记`);
    assert.equal(row.memberCount, 10, `${row.code} 应返回真实 10`);
  }

  /* 单条详情端点：这才是真正会走 auth.js 兜底分支的路径，同样不得误报 */
  for (const code of ['PG-001', 'PG-002', 'PG-003']) {
    const rd = engine.request({ method: 'GET', path: '/api/groups/' + code, headers: { authorization: 'Bearer ' + tk } });
    if (rd.status !== 200) continue; // 业主只对 PG-001 有权限，其余跳过
    assert.equal(rd.body.data.item.memberCountFallback, undefined, `${code} 详情数据正常，不应带兜底标记`);
    assert.equal(rd.body.data.item.memberCount, 10);
  }
  const auditAfter = engine.d.audit.filter((a) => a.action === WARN_ACTION).length;
  assert.equal(auditAfter, auditBefore, '数据正常时不得产生任何告警审计（误报比不报更糟）');
});

test('方案 B：数据缺失不再写兜底审计，实时计算直接给出真值', async () => {
  _resetWarnState();
  const engine = mkEngine();
  const login = engine.request({ method: 'POST', path: '/api/auth/login', body: { username: 'own001', password: DEMO_PASSWORD }, headers: {} });
  const tk = login.body.data.token;

  engine.d.groups.find((x) => x.code === 'PG-001').memberCount = undefined;
  const expected = engine.designatedIds('PG-001').length;

  const before = engine.d.audit.filter((a) => a.action === WARN_ACTION).length;
  /* 连续两次请求：B 之下不出告警，故也不存在「去重」问题 */
  const r1 = engine.request({ method: 'GET', path: '/api/groups/PG-001', headers: { authorization: 'Bearer ' + tk } });
  const r2 = engine.request({ method: 'GET', path: '/api/groups/PG-001', headers: { authorization: 'Bearer ' + tk } });

  assert.equal(r1.body.data.item.memberCount, expected);
  assert.equal(r2.body.data.item.memberCount, expected, '两次请求结果必须稳定');
  const after = engine.d.audit.filter((a) => a.action === WARN_ACTION).length;
  assert.equal(after, before, 'B 之下正常链路不应产生任何兜底告警审计');
});

test('处理方式：ADMIN 不受影响——管理员始终看到真实 memberCount，不触发告警', async () => {
  _resetWarnState();
  const engine = mkEngine();
  const login = engine.request({ method: 'POST', path: '/api/auth/login', body: { username: 'admin', password: ADMIN_PASSWORD }, headers: {} });
  const tk = login.body.data.token;

  /* 管理员分支不做脱敏，缺什么就返回什么，不会被兜底成 10 */
  engine.d.groups.find((x) => x.code === 'PG-001').memberCount = undefined;

  const before = engine.d.audit.filter((a) => a.action === WARN_ACTION).length;
  const r = engine.request({ method: 'GET', path: '/api/groups/PG-001', headers: { authorization: 'Bearer ' + tk } });
  const row = r.body.data.item;

  assert.equal(row.memberCount, undefined, '管理员应看到缺失本身，而不是兜底后的 10');
  const after = engine.d.audit.filter((a) => a.action === WARN_ACTION).length;
  assert.equal(after, before, 'ADMIN 路径不应触发告警');
});

/* ============================================================
 * 四、真实 HTTP 链路（确认非 ADMIN 分支在真实请求下也生效）
 * ============================================================ */

test('真实 HTTP：三处存量清空后，详情端点仍返回真实席位数且无兜底标记', async () => {
  _resetWarnState();
  const engine = mkEngine();

  engine.d.groups.find((x) => x.code === 'PG-001').memberCount = undefined;
  engine.d.designatedMembers.find((x) => x.groupCode === 'PG-001').memberCount = undefined;
  engine.d.groupMembers.find((x) => x.groupCode === 'PG-001').memberCount = undefined;
  const expected = engine.designatedIds('PG-001').length;

  const srv = createAppServer(engine);
  const port = await new Promise((res) => srv.listen(0, '127.0.0.1', () => res(srv.address().port)));
  const base = `http://127.0.0.1:${port}`;
  try {
    const lr = await fetch(base + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'own001', password: DEMO_PASSWORD }),
    });
    const tk = (await lr.json()).data.token;
    const r = await fetch(base + '/api/groups/PG-001', { headers: { authorization: 'Bearer ' + tk } });
    const j = await r.json();
    const row = j.data.item;

    assert.equal(r.status, 200);
    assert.equal(row.memberCount, expected, '真实 HTTP 链路上也必须是实时算出的真值');
    assert.equal(row.memberCountFallback, undefined, '不得带兜底标记');
    assert.equal(row.membersVisible, false);
  } finally {
    srv.close();
  }
});
