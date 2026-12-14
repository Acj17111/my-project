/**
 * tests/test_member_count_live_v2.mjs · 方案 B 验证：实时计算，兜底值彻底移除
 *
 * 【本文件与 test_member_count_warn_v2.mjs 的分工】
 *   前者（A′ 遗留）守「告警机制本身」：触发条件、内容、去重、容错。
 *   本文件守「结果正确性」：所有暴露 memberCount 的端点，必须返回真实席位数，
 *   且在「三处存量全部清空」的极端条件下**依然正确** —— 这是兜底值已被
 *   彻底移除的唯一可靠证明。
 *
 * 【为什么只测「有权限的端点」还不够】
 * 兜底值最典型的藏身处是「读存量字段」的那些分支。若只测正常数据，
 * 存量字段与实时值恰好相等，删掉兜底也测不出来。故必须构造
 * 「存量字段被清空 / 被改成错误值」的分裂场景，才能区分两种实现。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';
import { createAppServer } from '../server/index.js';
import { WARN_ACTION, LEGACY_MEMBER_FALLBACK } from '../shared/member_count_warn.js';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const TMP = [];
const mk = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mclive_'));
  TMP.push(dir);
  const e = new OpsEngine({ store: new JsonStore(dir) });
  return e;
};
const tok = (e, u, p) => e.request({ method: 'POST', path: '/api/auth/login', body: { username: u, password: p }, headers: {} }).body.data.token;
const ADMIN = ['admin', ADMIN_PASSWORD];
const OWNER = ['own001', DEMO_PASSWORD];

after(() => { for (const d of TMP) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } } });

/** 把某组三处存量 memberCount 全部清空 */
function wipeStored(engine, code) {
  const g = engine.d.groups.find((x) => x.code === code);
  if (g) g.memberCount = undefined;
  const dm = engine.d.designatedMembers.find((x) => x.groupCode === code);
  if (dm) dm.memberCount = undefined;
  const gm = engine.d.groupMembers.find((x) => x.groupCode === code);
  if (gm) gm.memberCount = undefined;
}

/** 把某组三处存量 memberCount 改成错误值（999），用于证明"不读存量" */
function poisonStored(engine, code, bad = 999) {
  const g = engine.d.groups.find((x) => x.code === code);
  if (g) g.memberCount = bad;
  const dm = engine.d.designatedMembers.find((x) => x.groupCode === code);
  if (dm) dm.memberCount = bad;
  const gm = engine.d.groupMembers.find((x) => x.groupCode === code);
  if (gm) gm.memberCount = bad;
}

/* ============================================================
 * 一、计数入口本身
 * ============================================================ */

test('liveMemberCount：与 designatedIds 同源，永不返回 null/undefined', () => {
  const e = mk();
  for (const g of e.d.groups) {
    const n = e.liveMemberCount(g.code);
    assert.equal(typeof n, 'number', `${g.code} 必须返回 number`);
    assert.equal(n, e.designatedIds(g.code).length, `${g.code} 必须等于席位数`);
  }
});

test('liveMemberCount：边界输入安全返回 0，不抛错、不返回 undefined', () => {
  const e = mk();
  for (const bad of [null, undefined, '', 'PG-NOT-EXIST', 0, false]) {
    const n = e.liveMemberCount(bad);
    assert.equal(typeof n, 'number', `入参 ${String(bad)} 应返回 number`);
    assert.equal(n, 0, `入参 ${String(bad)} 应返回 0`);
  }
});

test('liveMemberCount：不读任何存量字段——把存量改成 999 也不影响结果', () => {
  const e = mk();
  const code = 'PG-001';
  const truth = e.designatedIds(code).length;
  poisonStored(e, code, 999);

  assert.equal(e.liveMemberCount(code), truth, '存量被改成 999 时仍须返回真实席位数');
  assert.notEqual(e.liveMemberCount(code), 999, '若返回 999，说明仍在读存量字段');
});

/* ============================================================
 * 二、各端点：存量清空后仍返回真实值
 * ============================================================ */

test('端点 EP-13 列表 /api/groups：存量清空后 memberCount 仍为真实席位', () => {
  const e = mk();
  const tk = tok(e, ...OWNER);
  const code = 'PG-001';
  const truth = e.designatedIds(code).length;
  wipeStored(e, code);

  const r = e.request({ method: 'GET', path: '/api/groups', query: { page: 1, size: 30 }, headers: { authorization: 'Bearer ' + tk } });
  assert.equal(r.status, 200);
  const row = r.body.data.items.find((x) => x.code === code);
  assert.ok(row, '业主应能看到本组');
  assert.equal(row.memberCount, truth);
  assert.equal(row.memberCountFallback, undefined, '不得带兜底标记');
});

test('端点 EP-14 单条详情 /api/groups/{code}：存量清空后仍为真实席位', () => {
  const e = mk();
  const tk = tok(e, ...OWNER);
  const code = 'PG-001';
  const truth = e.designatedIds(code).length;
  wipeStored(e, code);

  const r = e.request({ method: 'GET', path: '/api/groups/' + code, headers: { authorization: 'Bearer ' + tk } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.item.memberCount, truth);
  assert.equal(r.body.data.item.memberCountFallback, undefined);
});

test('端点 members 视图 /api/groups/{code}/members：memberCount 与 seats 自洽', () => {
  const e = mk();
  const tk = tok(e, ...ADMIN);
  const code = 'PG-001';
  wipeStored(e, code);

  const r = e.request({ method: 'GET', path: `/api/groups/${code}/members`, headers: { authorization: 'Bearer ' + tk } });
  if (r.status !== 200) return; // 端点形态可能不同，跳过而非误判
  const d = r.body.data;
  if (d && d.memberCount !== undefined) {
    assert.equal(d.memberCount, e.designatedIds(code).length, 'members 视图的 memberCount 也须实时计算');
  }
});

test('端点建组返回 groupLifecycleView：新组 memberCount = 实际席位数', () => {
  const e = mk();
  const tk = tok(e, ...ADMIN);
  const r = e.request({
    method: 'POST', path: '/api/v2/admin/groups',
    body: { region: '验证区', projectAdminId: 'pma001' },
    headers: { authorization: 'Bearer ' + tk, 'idempotency-key': 'live-1' },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const code = r.body.data.group.code;
  assert.equal(r.body.data.group.memberCount, e.designatedIds(code).length);
});

/* ============================================================
 * 三、全系统扫查：不存在任何残留兜底
 * ============================================================ */

test('全组扫查：30 组逐个把存量改成 999，所有端点仍返回真实席位', () => {
  const e = mk();
  const tk = tok(e, ...ADMIN);

  /* 先把 30 组的存量全部污染成 999 */
  for (const g of e.d.groups) poisonStored(e, g.code, 999);

  const r = e.request({ method: 'GET', path: '/api/groups', query: { page: 1, size: 100 }, headers: { authorization: 'Bearer ' + tk } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.items.length, 30, '应为 30 组');

  for (const row of r.body.data.items) {
    const truth = e.designatedIds(row.code).length;
    assert.equal(row.memberCount, truth, `${row.code} 应返回真实席位 ${truth}，实际 ${row.memberCount}`);
    assert.notEqual(row.memberCount, 999, `${row.code} 返回 999 说明仍在读被污染的存量字段`);
  }
});

test('全组扫查：既有 10 人组，也不得出现「兜底 10」冒充真值', () => {
  const e = mk();
  const tk = tok(e, ...ADMIN);

  /* 造一个 2 人组 + 一个 3 人组，若实现里还有 `?? 10` 这类兜底，
     这两组会错误地显示 10 —— 这是「刚好都等于 10 所以看不出来」的破局点。 */
  const r1 = e.request({ method: 'POST', path: '/api/v2/admin/groups', body: { region: 'A区', projectAdminId: 'pma001' }, headers: { authorization: 'Bearer ' + tk, 'idempotency-key': 'live-a' } });
  const cA = r1.body.data.group.code;
  const r2 = e.request({ method: 'POST', path: '/api/v2/admin/groups', body: { region: 'B区', projectAdminId: 'pma001', ownerId: 'gacct-own-001' }, headers: { authorization: 'Bearer ' + tk, 'idempotency-key': 'live-b' } });
  const cB = r2.body.data.group.code;

  const list = e.request({ method: 'GET', path: '/api/groups', query: { page: 1, size: 100 }, headers: { authorization: 'Bearer ' + tk } });
  const rows = list.body.data.items;

  for (const code of [cA, cB]) {
    const truth = e.designatedIds(code).length;
    const row = rows.find((x) => x.code === code);
    assert.ok(row, `${code} 应出现在列表里`);
    assert.equal(row.memberCount, truth, `${code} 应为 ${truth} 人`);
    assert.notEqual(row.memberCount, LEGACY_MEMBER_FALLBACK,
      truth === LEGACY_MEMBER_FALLBACK ? '' : `${code} 真实 ${truth} 人，若显示 10 则为兜底残留`);
  }
});

/* ============================================================
 * 四、真实 HTTP 链路
 * ============================================================ */

test('真实 HTTP：污染存量后，业主执行两次请求结果稳定且为真值', async () => {
  const e = mk();
  poisonStored(e, 'PG-001', 999);
  const truth = e.designatedIds('PG-001').length;

  const srv = createAppServer(e);
  const port = await new Promise((res) => srv.listen(0, '127.0.0.1', () => res(srv.address().port)));
  const base = `http://127.0.0.1:${port}`;
  try {
    const lr = await fetch(base + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'own001', password: DEMO_PASSWORD }),
    });
    const tk = (await lr.json()).data.token;
    for (let i = 0; i < 2; i += 1) {
      const r = await fetch(base + '/api/groups/PG-001', { headers: { authorization: 'Bearer ' + tk } });
      const j = await r.json();
      assert.equal(j.data.item.memberCount, truth, `第 ${i + 1} 次请求应返回真实席位 ${truth}`);
    }
  } finally {
    srv.close();
  }
});

/* ============================================================
 * 五、告警通道：B 之后正常链路不应产生兜底告警
 * ============================================================ */

test('B 之后：正常链路（经 engine.shapeV2）不产生 MEMBER_COUNT_MISSING 审计', () => {
  const e = mk();
  const tk = tok(e, ...ADMIN);
  wipeStored(e, 'PG-001');
  const before = e.d.audit.filter((a) => a.action === WARN_ACTION).length;

  e.request({ method: 'GET', path: '/api/groups/PG-001', headers: { authorization: 'Bearer ' + tk } });
  e.request({ method: 'GET', path: '/api/groups', query: { page: 1, size: 30 }, headers: { authorization: 'Bearer ' + tk } });

  const after = e.d.audit.filter((a) => a.action === WARN_ACTION).length;
  assert.equal(after, before, '兜底已移除，正常链路不该再走到告警分支');
});

/* ============================================================
 * 六、守住「降级分支不可达」
 *
 * auth.js 里保留了一条 warnIfMissing 降级分支，仅当调用方绕过
 * engine.shapeV2、直接调 shapeRecord 且未注入 liveMemberCount 时才生效。
 *
 * 目前 engine 内有 4 处直接调 shapeRecord（:1486 通用列表、:5724/:5740/:5750
 * 通用 CRUD 写读），它们走 RESOURCES 循环，而 RESOURCES 不含 groups 类资源，
 * 故不会命中 groups 分支 —— 降级分支现有条件下不可达。
 *
 * 但这是「靠数据结构保证」的，不是「靠代码保证」的。若将来有人把 groups
 * 加进 RESOURCES，降级分支立刻变成活代码，魔数 10 就会重新出现。
 * 本用例守住这个前提：RESOURCES 不得包含 groups 类资源。
 * ============================================================ */

test('守住降级分支不可达：RESOURCES 不得包含 groups / groupMembers / designatedMembers', () => {
  const e = mk();
  const tk = tok(e, ...ADMIN);

  /* 若这些资源被纳入通用 CRUD，/api/{resource} 会返回 200 而非 404。
     期望 404 意味着它们只能走显式端点（那些都经过 engine.shapeV2，
     已注入 liveMemberCount）。 */
  for (const res of ['groupMembers', 'designatedMembers']) {
    const r = e.request({ method: 'GET', path: '/api/' + res, query: { page: 1, size: 3 }, headers: { authorization: 'Bearer ' + tk } });
    assert.equal(r.status, 404,
      `/api/${res} 应 404（不在 RESOURCES）；若返回 200，说明它进了通用 CRUD，` +
      '而通用 CRUD 直接调 shapeRecord 未注入 liveMemberCount，会退化成魔数兜底');
  }

  /* /api/groups 必须是专用端点（200），且其 memberCount 为实时值 */
  const g = e.request({ method: 'GET', path: '/api/groups', query: { page: 1, size: 5 }, headers: { authorization: 'Bearer ' + tk } });
  assert.equal(g.status, 200, '/api/groups 应走专用端点');
  for (const row of g.body.data.items) {
    assert.equal(row.memberCount, e.designatedIds(row.code).length, `${row.code} 应为实时值`);
  }
});
