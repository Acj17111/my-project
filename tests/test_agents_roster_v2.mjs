/**
 * 屏 22 · AI 智能体中心 —— 只读名册端点契约测试
 *
 *   GET /api/v2/agents              名册 + summary + weekCalls + notModeled（可选 ?projectId= 附本组席位）
 *   GET /api/v2/agents/actions      真实调用记录（本用例从未发起初估 → 空集）+ 口径说明
 *   POST /api/v2/agents/{id}/confirm  本期不实现 → 自然 404（无专用分支）
 *
 * 本文件守的四条硬约束：
 *   R1 只报有依据的数：10 个 AI 账号、5+5、30 组有席位、60 个席位槽全部从现有集合推导；
 *      「自动反馈率 / 待确认建议」必须原样出现在 notModeled，不得编造数字；
 *      「调用记录」已建模，本引擎没发起过初估 → weekCalls.total 如实为 0（不是「未建模」）。
 *      逐条调用记录的埋点口径另见 tests/test_agent_calls_v2.mjs。
 *   R2 席位归属只认 designatedMembers 反查：groupCodes 必须等于「aiBudgetIds/aiDocIds 含该 id
 *      的组集合」。account.groupIds 是种子落盘的快照，与本测试无关，不可作为判据。
 *   R3 凭据不出网关：任何条目都不得含 passwordHash / passwordSalt（服务端是唯一边界）。
 *   R4 角色门禁：OWNER / PROJECT_ADMIN / ADMIN 可见；DESIGN / CONTRACTOR 一律 403。
 *
 * 两个端点本身仍为只读：不 flush、不写 audit、不往 agentCalls 里加行。因此整份测试
 * 共用一个引擎实例，既省掉重复播种的 scrypt 开销，也不存在用例间污染。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OpsEngine } from '../shared/engine.js';

const NOW = '2026-12-06T10:00:00.000Z';
const TMP_DIRS = [];

function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agents_roster_v2_'));
  TMP_DIRS.push(dir);
  return new OpsEngine({ dataDir: dir, now: () => NOW });
}

/** 直接铸会话（口令校验不是本组端点的关注点，登录链路另有测试覆盖） */
function mint(engine, username) {
  const acc = engine.d.groupAccounts.find((a) => a.username === username)
    || engine.d.users.find((u) => u.username === username);
  assert.ok(acc, `seed 里应有账号 ${username}`);
  const token = `tok-${username}`;
  engine.d.sessions[token] = { userId: acc.id, createdAt: NOW, expiresAt: '2099-01-01T00:00:00.000Z' };
  return { token, acc };
}

const GET = (engine, p, token, query) => engine.request({
  method: 'GET', path: p, body: {}, query: query || {},
  headers: token ? { authorization: `Bearer ${token}` } : {},
});

const engine = makeEngine();
const owner = mint(engine, 'own001');       // OWNER
const pma = mint(engine, 'pma001');         // PROJECT_ADMIN
const admin = mint(engine, 'admin');        // ADMIN
const design = mint(engine, 'des001');      // DESIGN → 403
const contractor = mint(engine, 'con001');  // CONTRACTOR → 403

const aiAccounts = engine.d.groupAccounts.filter((a) => /^AI_/.test(String(a.role)));

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

/* ==========================================================================
 * 一、GET /api/v2/agents · 名册与汇总
 * ======================================================================== */

test('agents · OWNER 可见：10 条名册、5+5 角色分布、每条 groupCodes 可反查', () => {
  const r = GET(engine, '/api/v2/agents', owner.token);
  assert.equal(r.status, 200);
  const d = r.body.data;

  assert.equal(d.items.length, 10, 'groupAccounts 里 AI_ 账号共 10 个');
  assert.deepEqual(d.summary.byRole, { AI_BUDGET: 5, AI_DOC: 5 });
  assert.equal(d.summary.total, 10);

  // groupCount 必须与 groupCodes 长度一致（不允许「数了 6 组但只列了 3 个编号」）
  for (const it of d.items) {
    assert.equal(typeof it.groupCount, 'number');
    assert.equal(it.groupCount, it.groupCodes.length, `${it.id} 的 groupCount 与 groupCodes 不一致`);
  }
});

test('agents · summary 席位口径：30 组有席位、60 个席位槽，且与逐条 groupCount 自洽', () => {
  const d = GET(engine, '/api/v2/agents', owner.token).body.data;

  assert.equal(d.summary.groupsWithSeat, 30, '30 组每组都配了 AI 预算 + AI 资料');
  assert.equal(d.summary.totalSeatSlots, 30 * 2, '30 组 × 2 类席位 = 60');

  // 席位全满时：所有账号的 groupCount 之和 == 席位槽总数。
  // 这条能同时抓住「漏推部分组」和「同组重复计数」两类错误。
  const filled = d.items.reduce((a, it) => a + it.groupCount, 0);
  assert.equal(filled, d.summary.totalSeatSlots);
});

test('agents · 排序：AI_BUDGET 在前，同角色内按 code 升序', () => {
  const d = GET(engine, '/api/v2/agents', owner.token).body.data;
  const roles = d.items.map((x) => x.role);
  const firstDoc = roles.indexOf('AI_DOC');
  assert.ok(firstDoc > 0, '两类角色都存在');
  assert.ok(roles.slice(0, firstDoc).every((x) => x === 'AI_BUDGET'), 'AI_BUDGET 必须全排在 AI_DOC 之前');

  for (const role of ['AI_BUDGET', 'AI_DOC']) {
    const codes = d.items.filter((x) => x.role === role).map((x) => x.code);
    assert.deepEqual(codes, [...codes].sort(), `${role} 的 code 未按升序`);
  }
});

test('agents · 凭据不出网关：条目不含 passwordHash / passwordSalt', () => {
  const d = GET(engine, '/api/v2/agents', owner.token).body.data;
  for (const it of d.items) {
    assert.equal('passwordHash' in it, false, `${it.id} 泄露 passwordHash`);
    assert.equal('passwordSalt' in it, false, `${it.id} 泄露 passwordSalt`);
  }
  // 整包再兜一次（防止将来加字段时从别处透传）
  assert.equal(JSON.stringify(d).includes('passwordHash'), false);
  assert.equal(JSON.stringify(d).includes('passwordSalt'), false);
});

test('agents · 未建模指标如实标注：两项原样出现；调用记录已建模且如实为 0', () => {
  const d = GET(engine, '/api/v2/agents', owner.token).body.data;
  assert.deepEqual(d.notModeled, ['自动反馈率', '待确认建议'], '「调用记录」已建模，必须从 notModeled 摘掉');
  // A 方案的红线：summary 只允许 4 个有依据的键，多一个都算偷偷造数
  assert.deepEqual(Object.keys(d.summary).sort(), ['byRole', 'groupsWithSeat', 'total', 'totalSeatSlots']);
  // 本引擎从未发起过 AI 初估，所以 0 是**真实计数**，不是「功能没做」也不是编造的数。
  assert.ok(d.weekCalls, 'weekCalls 必须存在');
  assert.equal(d.weekCalls.total, 0);
  assert.equal(d.weekCalls.unattributed, 0);
  assert.deepEqual(d.weekCalls.byAgent, {});
  assert.match(d.weekCalls.weekStartsAt, /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/);
  for (const it of d.items) assert.equal(it.weekCalls, 0);
});

/* ==========================================================================
 * 二、反查正确性（本组最核心的一条）
 * ======================================================================== */

test('agents · gacct-aib-001 的 groupCodes 与 designatedMembers 反查结果完全相等', () => {
  const d = GET(engine, '/api/v2/agents', owner.token).body.data;
  const row = d.items.find((x) => x.id === 'gacct-aib-001');
  assert.ok(row, '名册里应有 gacct-aib-001');

  const expected = engine.d.designatedMembers
    .filter((dm) => (Array.isArray(dm.aiBudgetIds) ? dm.aiBudgetIds : []).includes('gacct-aib-001'))
    .map((dm) => String(dm.groupCode || dm.projectId))
    .sort();

  assert.deepEqual(row.groupCodes, expected, '必须从 designatedMembers 反查，不能读 account.groupIds');
  assert.equal(row.seatType, 'aiBudgetIds');
});

test('agents · AI_DOC 同样按 aiDocIds 反查（换一个 id 交叉验证）', () => {
  const d = GET(engine, '/api/v2/agents', owner.token).body.data;
  const row = d.items.find((x) => x.id === 'gacct-aid-002');
  assert.ok(row);

  const expected = engine.d.designatedMembers
    .filter((dm) => (Array.isArray(dm.aiDocIds) ? dm.aiDocIds : []).includes('gacct-aid-002'))
    .map((dm) => String(dm.groupCode || dm.projectId))
    .sort();

  assert.deepEqual(row.groupCodes, expected);
  assert.equal(row.seatType, 'aiDocIds');
});

test('agents · 每个 AI 账号都能在 designatedMembers 中找到一致归属（10 条全量交叉验证）', () => {
  const d = GET(engine, '/api/v2/agents', owner.token).body.data;
  const seatKeyOf = { AI_BUDGET: 'aiBudgetIds', AI_DOC: 'aiDocIds' };

  for (const it of d.items) {
    const key = seatKeyOf[it.role];
    assert.equal(it.seatType, key, `${it.id} 的 seatType 与角色不符`);
    const expected = engine.d.designatedMembers
      .filter((dm) => (Array.isArray(dm[key]) ? dm[key] : []).map(String).includes(String(it.id)))
      .map((dm) => String(dm.groupCode || dm.projectId))
      .sort();
    assert.deepEqual(it.groupCodes, expected, `${it.id} 归属不一致`);
    assert.ok(it.groupCount > 0, `${it.id} 应在至少一个组任职`);
  }
});

/* ==========================================================================
 * 三、?projectId= · 本组席位归属
 * ======================================================================== */

test('agents · 带 projectId 返回 currentGroup，且与该组 designatedMembers 逐字段一致', () => {
  const r = GET(engine, '/api/v2/agents', owner.token, { projectId: 'PG-001' });
  assert.equal(r.status, 200);
  const d = r.body.data;

  const dm = engine.d.designatedMembers.find((x) => x.groupCode === 'PG-001');
  assert.ok(dm, 'seed 里应有 PG-001 的指定成员行');

  assert.deepEqual(d.currentGroup, {
    groupCode: 'PG-001',
    aiBudgetIds: (dm.aiBudgetIds || []).map(String),
    aiDocIds: (dm.aiDocIds || []).map(String),
  });
  // 名册本体不因带 projectId 而变化
  assert.equal(d.items.length, 10);
});

test('agents · projectId 兼容组 id / 非法上下文 400', () => {
  // 传 groupId(grp-001) 与 groupCode 同解
  const byId = GET(engine, '/api/v2/agents', owner.token, { projectId: 'grp-001' });
  assert.equal(byId.status, 200);
  assert.equal(byId.body.data.currentGroup.groupCode, 'PG-001');

  const bad = GET(engine, '/api/v2/agents', owner.token, { projectId: 'PG-999' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.errCode, 'SCOPE_REQUIRED');
});

/* ==========================================================================
 * 四、权限门禁
 * ======================================================================== */

test('agents · 权限：OWNER / PROJECT_ADMIN / ADMIN 均 200', () => {
  for (const [who, t] of [['OWNER', owner], ['PROJECT_ADMIN', pma], ['ADMIN', admin]]) {
    const r = GET(engine, '/api/v2/agents', t.token);
    assert.equal(r.status, 200, `${who} 应可查看名册`);
    assert.equal(r.body.data.items.length, 10);
  }
});

test('agents · 权限：DESIGN / CONTRACTOR 一律 403，未登录 401', () => {
  for (const [who, t] of [['DESIGN', design], ['CONTRACTOR', contractor]]) {
    const r = GET(engine, '/api/v2/agents', t.token);
    assert.equal(r.status, 403, `${who} 不应看到名册`);
    assert.equal(r.body.errCode, 'PERMISSION_DENIED');
  }
  const anon = GET(engine, '/api/v2/agents', null);
  assert.equal(anon.status, 401);
  assert.equal(anon.body.errCode, 'AUTH_REQUIRED');
});

test('agents/actions · 权限与名册一致（DESIGN 403）', () => {
  assert.equal(GET(engine, '/api/v2/agents/actions', owner.token).status, 200);
  const r = GET(engine, '/api/v2/agents/actions', design.token);
  assert.equal(r.status, 403);
});

/* ==========================================================================
 * 五、GET /api/v2/agents/actions · 空集 + 调用口径说明
 * ======================================================================== */

test('agents/actions · 200 且 items 为空数组、note 说明调用口径（不造假数据）', () => {
  const r = GET(engine, '/api/v2/agents/actions', owner.token);
  assert.equal(r.status, 200);
  const d = r.body.data;

  assert.ok(Array.isArray(d.items), 'items 必须是数组');
  assert.equal(d.items.length, 0, '本引擎没发起过初估就该是空集，不得从 audit 硬凑');
  assert.equal(d.total, 0);
  assert.equal(typeof d.note, 'string');
  assert.match(d.note, /一次 AI 初估/, 'note 要说明调用口径，而不是「功能未做」');
  assert.match(d.note, /当前无记录/);
  // 反向兜住：调用记录已建模，note 里绝不能再出现「尚未建模」
  assert.equal(/尚未建模/.test(d.note), false);
});

/* ==========================================================================
 * 六、未实现端点：自然 404
 * ======================================================================== */

test('agents/{id}/confirm · 本期不实现，落到 404（无 501 专用分支）', () => {
  const r = engine.request({
    method: 'POST', path: '/api/v2/agents/gacct-aib-001/confirm', body: {}, query: {},
    headers: { authorization: `Bearer ${owner.token}` },
  });
  assert.equal(r.status, 404);
  assert.equal(r.body.errCode, 'NOT_FOUND');
  // 不带 token 也不该被「拦成 403」——它根本不存在，登录门禁之后仍无匹配
  const anon = engine.request({ method: 'POST', path: '/api/v2/agents/gacct-aib-001/confirm', body: {}, query: {}, headers: {} });
  assert.equal(anon.status, 401, '未登录时先撞登录门禁（既有全局行为，不变）');
});

/* ==========================================================================
 * 七、只读性：调用名册不产生任何写副作用
 * ======================================================================== */

test('agents · 只读端点不写 audit / 不改集合长度', () => {
  const before = {
    audit: engine.d.audit.length,
    groupAccounts: engine.d.groupAccounts.length,
    designatedMembers: engine.d.designatedMembers.length,
  };
  GET(engine, '/api/v2/agents', owner.token);
  GET(engine, '/api/v2/agents/actions', owner.token);
  GET(engine, '/api/v2/agents', pma.token, { projectId: 'PG-002' });

  assert.equal(engine.d.audit.length, before.audit, '读端点不应写审计');
  assert.equal(engine.d.groupAccounts.length, before.groupAccounts);
  assert.equal(engine.d.designatedMembers.length, before.designatedMembers);
});

/* ==========================================================================
 * 五、席位占位自检（seatMismatch）
 *
 * 【为什么需要这条】totalSeatSlots = 组数 × 2 是「编制容量」，名义上实际占位应等于它。
 * 但 agentSeatSnapshot 走 designatedIds，而它在 engine.js:1143 按 userId 去重 ——
 * 若某个账号同时占同组的 aiBudgetIds 与 aiDocIds，只会保留第一条，该组另一类席位变空。
 * 此时实际占位 < 编制容量，而 totalSeatSlots 仍是 组数×2，**静默**地虚高。
 *
 * 当前种子数据不触发（5 个 aib 账号与 5 个 aid 账号完全分离），所以必须手工构造，
 * 否则这段防御代码等于没被人验证过。
 * ========================================================================== */
test('agents · 同账号占两类席位时，summary 必须显式给出 seatMismatch（而不是静默虚高）', () => {
  const e = makeEngine();
  const a = mint(e, 'admin');

  // 基线：种子数据满编，不应有 seatMismatch
  const base = GET(e, '/api/v2/agents', a.token).body.data.summary;
  assert.equal(base.totalSeatSlots, 60, '30 组 × 2 类 = 60');
  assert.equal(Object.prototype.hasOwnProperty.call(base, 'seatMismatch'), false,
    '对齐时不得输出 seatMismatch —— 否则正常数据也带告警，等于没告警');

  // 构造缺陷：让 PG-001 的 aiDocIds 指向 aiBudgetIds 里已有的那个账号
  // 【注意必须改索引】designatedIds 从 idx.membersByProjectId 读，不是直接读 d.designatedMembers
  const row = e.idx.membersByProjectId.get('PG-001');
  assert.ok(row && row.aiBudgetIds.length, 'PG-001 应有 AI 预算席位');
  row.aiDocIds = [row.aiBudgetIds[0]];

  const bad = GET(e, '/api/v2/agents', a.token).body.data.summary;
  assert.equal(bad.totalSeatSlots, 60, '编制容量仍按组数×2 算，不受影响');
  assert.equal(bad.seatMismatch, 1, '实际占位比容量少 1（同账号双席被去重吞掉一个）');
  // 证明这不是「数字变小」而是「容量与实际不符」：totalSeatSlots 没变
  assert.equal(bad.seatMismatch, bad.totalSeatSlots - 59, '差值应等于 容量 - 实际占位');
});
