/**
 * 项目组生命周期契约测试（屏 02 激活与项目注册；屏 05 建空置组共用）
 *
 * 三个端点：POST /api/v2/admin/groups · /api/v2/group/activate · /api/v2/group/registration
 *
 * 两条最容易做错的地方，各有一条专门断言：
 *   ① 三步进度**不写进 PROJECT_STATES**，而是从 `group.registration` 推导（组始终 DRAFT）
 *   ② 验证码**不进审计、不进 GET /groups** —— 否则能读组列表的人都能接管别人的新组
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';
import { PROJECT_STATES } from '../shared/auth.js';

const TMP_DIRS = [];
const makeEngine = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grp_life_'));
  TMP_DIRS.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
};

function mint(engine, username) {
  const acc = engine.d.groupAccounts.find((a) => a.username === username)
    || engine.d.users.find((u) => u.username === username);
  assert.ok(acc, `seed 里应有账号 ${username}`);
  const token = `tok-${username}`;
  engine.d.sessions[token] = {
    userId: acc.id,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
  };
  return { token, acc };
}

const POST = (engine, p, body, token) =>
  engine.request({ method: 'POST', path: p, body: body || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });
const GET = (engine, p, token, query) =>
  engine.request({ method: 'GET', path: p, query: query || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

const createGroup = (engine, token, over = {}) =>
  POST(engine, '/api/v2/admin/groups', { projectAdminId: 'gacct-pma-001', region: '宁波·鄞州', ...over }, token);
const activate = (engine, token, groupCode, code) =>
  POST(engine, '/api/v2/group/activate', { groupCode, code }, token);
const submit = (engine, token, groupCode, over = {}) =>
  POST(engine, '/api/v2/group/registration',
    { groupCode, fullName: '鄞州王宅 128㎡', address: '宁波市鄞州区某某路 1 号', floor: '3/18', area: 128, ...over }, token);

const groupOf = (engine, code) => engine.d.groups.find((g) => g.code === code);

/** 递归查找某个键是否存在（用于「整个返回里不许出现 code」的逐字段检查） */
function hasKeyDeep(obj, key) {
  if (!obj || typeof obj !== 'object') return false;
  if (Array.isArray(obj)) return obj.some((x) => hasKeyDeep(x, key));
  if (Object.prototype.hasOwnProperty.call(obj, key)) return true;
  return Object.values(obj).some((v) => hasKeyDeep(v, key));
}
/** 收集响应里所有 registration 对象（用于逐字段检查，别只看顶层） */
function collectRegistrations(obj, out = []) {
  if (!obj || typeof obj !== 'object') return out;
  if (Array.isArray(obj)) { obj.forEach((x) => collectRegistrations(x, out)); return out; }
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'registration' && v && typeof v === 'object') out.push(v);
    else collectRegistrations(v, out);
  }
  return out;
}
function includesDeep(obj, needle) {
  return JSON.stringify(obj).includes(needle);
}

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
});

test('创建 / 默认编号沿用 PG-xxx 体系并递增；组记录与三张成员表结构完整', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin');
  const pma = mint(engine, 'pma001');
  assert.equal(engine.d.groups.length, 30);

  const r1 = createGroup(engine, admin.token, { projectAdminId: pma.acc.id });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.data.group.code, 'PG-031', '现有最大 PG-030 + 1');
  assert.equal(engine.d.groups.length, 31);

  // 验证码：6 位数字，只在这一次响应里出现
  const code = r1.body.data.activationCode;
  assert.match(code, /^\d{6}$/);
  const g = groupOf(engine, 'PG-031');
  assert.equal(g.registration.code, code);
  assert.equal(
    Date.parse(g.registration.codeExpiresAt) - Date.parse(g.createdAt),
    24 * 3600 * 1000,
    '验证码 24h 有效',
  );

  // 组记录：仍是 DRAFT（不新增状态枚举），statusLabel 取自 PROJECT_STATE_LABELS
  assert.equal(g.status, 'DRAFT');
  assert.equal(g.statusLabel, '筹备中');
  assert.equal(g.id, 'grp-031');
  assert.equal(g.name, 'PG-031 宁波·鄞州 全屋整装项目组');
  assert.equal(g.region, '宁波·鄞州');
  assert.equal(g.memberCount, 1, '新组只有项目管理员 1 席');

  // 成员表结构：与 seed 逐键一致
  const dm = engine.d.designatedMembers.find((x) => x.groupCode === 'PG-031');
  assert.deepEqual(Object.keys(dm).sort(), [
    'aiBudgetIds', 'aiDocIds', 'contractorIds', 'createdAt', 'designId', 'groupCode', 'groupId',
    'id', 'memberCount', 'memberIds', 'ownerId', 'projectAdminId', 'projectId', 'supervisorId', 'supplierIds',
  ].sort());
  assert.equal(dm.id, 'desig-031');
  assert.equal(dm.projectAdminId, pma.acc.id);
  assert.deepEqual(dm.memberIds, [pma.acc.id]);
  assert.deepEqual(dm.supplierIds, []);
  assert.deepEqual(dm.aiBudgetIds, [], '新组不发 AI 席位（见实现注释：会与账号 groupIds 矛盾）');

  const gm = engine.d.groupMembers.find((x) => x.groupCode === 'PG-031');
  assert.deepEqual(Object.keys(gm).sort(), [
    'createdAt', 'designatedMembers', 'groupCode', 'groupId', 'id', 'memberCount', 'memberIds', 'projectId', 'updatedAt',
  ].sort());
  assert.equal(gm.id, 'grpmem-031');
  assert.deepEqual(gm.memberIds, [pma.acc.id]);

  // 项目管理员账号必须能看到这个组（否则登录后 GET /groups 里没有它、也就没法激活）
  assert.ok(engine.d.groupAccounts.find((a) => a.id === pma.acc.id).groupIds.includes('PG-031'));

  // 【接口层断言，不能省】数据层 groupIds 有值 ≠ 接口能查到。
  // 中间隔着 idx.groupsByCode 索引，而索引是引擎构造时建的；运行时新建组若不重建索引，
  // groupIds 里有 PG-031、GET /groups 却返回空 —— 整条屏 02 流程会断在建组之后。
  // 断言只查数据层的话，删掉 buildRuntimeIndex() 这条用例照样过，等于没有守。
  const listed = GET(engine, '/api/groups', pma.token, { projectId: 'PG-031' });
  assert.equal(listed.status, 200);
  assert.ok((listed.body.data.items || []).some((x) => x.code === 'PG-031'),
    'GET /groups 必须能查到新建的组（索引未重建时这里会返回空）');

  // 连续创建第二个 → PG-032
  const r2 = createGroup(engine, admin.token, { projectAdminId: pma.acc.id });
  assert.equal(r2.body.data.group.code, 'PG-032');
});

test('创建 / 权限与入参：非 ADMIN 403；projectAdminId 非法或角色不对 400；ownerId 非法 400', () => {
  const engine = makeEngine();
  const pma = mint(engine, 'pma001');
  const admin = mint(engine, 'admin');

  for (const name of ['pma001', 'own001', 'des001', 'aib001']) {
    const u = mint(engine, name);
    const r = createGroup(engine, u.token);
    assert.equal(r.status, 403, `${name} 不应能建组`);
  }
  assert.equal(engine.d.groups.length, 30, '无权限时不得留下组');

  for (const bad of [undefined, '', 'gacct-nope', 'gacct-own-001', 'gacct-aib-001']) {
    const r = createGroup(engine, admin.token, { projectAdminId: bad });
    assert.equal(r.status, 400, `projectAdminId=${JSON.stringify(bad)} 应 400`);
    assert.equal(r.body.errCode, 'INVALID_PROJECT_ADMIN');
  }

  const r = createGroup(engine, admin.token, { projectAdminId: pma.acc.id, ownerId: 'gacct-des-001' });
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'INVALID_OWNER');

  assert.equal(engine.d.groups.length, 30, '全部失败后组数不变');
  assert.equal(POST(engine, '/api/v2/admin/groups', { projectAdminId: pma.acc.id }, null).status, 401);
});

test('创建 / 带 ownerId：业主进成员表且账号可见该组；不传 ownerId 时 ownerId 为 null', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin');
  const withOwner = createGroup(engine, admin.token, { projectAdminId: 'gacct-pma-001', ownerId: 'gacct-own-009' });
  assert.equal(withOwner.status, 200);
  const dm = engine.d.designatedMembers.find((x) => x.groupCode === 'PG-031');
  assert.equal(dm.ownerId, 'gacct-own-009');
  assert.equal(dm.memberCount, 2, '项目管理员 + 业主');
  assert.equal(groupOf(engine, 'PG-031').memberCount, 2);
  assert.ok(engine.d.groupAccounts.find((a) => a.id === 'gacct-own-009').groupIds.includes('PG-031'));

  createGroup(engine, admin.token, { projectAdminId: 'gacct-pma-002' });
  assert.equal(engine.d.designatedMembers.find((x) => x.groupCode === 'PG-032').ownerId, null);
});

test('激活 / 正确码 200 且清空 code；错码 400；重复激活 409；非本组 PMA 403；非 DRAFT 409', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin');
  const pma = mint(engine, 'pma001');
  const created = createGroup(engine, admin.token, { projectAdminId: pma.acc.id });
  const gc = created.body.data.group.code;
  const code = created.body.data.activationCode;

  // 非本组项目管理员（pma002 服务 PG-002）
  const otherPma = mint(engine, 'pma002');
  let r = activate(engine, otherPma.token, gc, code);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'PERMISSION_DENIED');
  // 其他角色更不行
  for (const name of ['des001', 'aib001', 'own001']) {
    const u = mint(engine, name);
    assert.equal(activate(engine, u.token, gc, code).status, 403);
  }

  // 组不存在
  r = activate(engine, pma.token, 'PG-999', code);
  assert.equal(r.status, 404);
  assert.equal(r.body.errCode, 'GROUP_NOT_FOUND');

  // 错码
  r = activate(engine, pma.token, gc, '000000');
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'INVALID_CODE');

  // 正确码
  r = activate(engine, pma.token, gc, code);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.step, 2, '第 1 步完成 → 进入第 2 步');
  assert.ok(groupOf(engine, gc).registration.activatedAt);
  assert.equal(groupOf(engine, gc).registration.activatedBy, pma.acc.id);

  // 重复激活 → 409（见报告：与「同码再用 400」的矛盾，按校验顺序取 409）
  r = activate(engine, pma.token, gc, code);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'GROUP_ALREADY_ACTIVATED');

  // 非 DRAFT 组不可激活
  const g2 = createGroup(engine, admin.token, { projectAdminId: 'gacct-pma-003' });
  groupOf(engine, g2.body.data.group.code).status = 'ACTIVE';
  r = activate(engine, mint(engine, 'pma003').token, g2.body.data.group.code, g2.body.data.activationCode);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'GROUP_NOT_ACTIVATABLE');
});

test('激活 / 验证码一次性：成功后 code 清空，且任何读路径都拿不到', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin');
  const pma = mint(engine, 'pma001');
  const created = createGroup(engine, admin.token, { projectAdminId: pma.acc.id });
  const gc = created.body.data.group.code;
  const code = created.body.data.activationCode;

  assert.equal(activate(engine, pma.token, gc, code).status, 200);
  const reg = groupOf(engine, gc).registration;
  assert.equal(reg.code, null, 'code 必须清空');
  assert.ok(reg.codeUsedAt, 'codeUsedAt 必须写入');

  // 再用同一个码：已激活优先 → 409（而不是 400）
  const again = activate(engine, pma.token, gc, code);
  assert.equal(again.status, 409);
  assert.equal(again.body.errCode, 'GROUP_ALREADY_ACTIVATED');

  // 返回体里永远看不到码
  assert.equal(includesDeep(GET(engine, '/api/groups', admin.token, { projectId: gc }).body, code), false);
});

test('激活 / 过期：410 CODE_EXPIRED（把有效期改到过去）', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin');
  const pma = mint(engine, 'pma001');
  const created = createGroup(engine, admin.token, { projectAdminId: pma.acc.id });
  const gc = created.body.data.group.code;
  const code = created.body.data.activationCode;

  groupOf(engine, gc).registration.codeExpiresAt = new Date(Date.now() - 1000).toISOString();
  const r = activate(engine, pma.token, gc, code);
  assert.equal(r.status, 410);
  assert.equal(r.body.errCode, 'CODE_EXPIRED');
  assert.equal(groupOf(engine, gc).registration.activatedAt, null, '过期不得激活');
});

test('提交立项 / 未激活 409、字段缺失 400、成功写 PENDING 并同步组名', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin');
  const pma = mint(engine, 'pma001');
  const created = createGroup(engine, admin.token, { projectAdminId: pma.acc.id });
  const gc = created.body.data.group.code;

  // 未激活
  let r = submit(engine, pma.token, gc);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'GROUP_NOT_ACTIVATED');

  activate(engine, pma.token, gc, created.body.data.activationCode);

  // 权限：非本组 PMA
  const otherPma = mint(engine, 'pma002');
  assert.equal(submit(engine, otherPma.token, gc).status, 403);

  // 字段缺失（含 area 非正数）
  for (const bad of [
    { fullName: '' }, { address: '  ' }, { floor: '' },
    { area: 0 }, { area: -5 }, { area: 'abc' }, { area: undefined },
  ]) {
    r = submit(engine, pma.token, gc, bad);
    assert.equal(r.status, 400, `${JSON.stringify(bad)} 应 400`);
    assert.equal(r.body.errCode, 'MISSING_FIELD');
  }

  // 成功
  r = submit(engine, pma.token, gc, { fullName: '鄞州王宅 128㎡', area: 128.5 });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.step, 3);
  const reg = groupOf(engine, gc).registration;
  assert.equal(reg.reviewStatus, 'PENDING');
  assert.ok(reg.submittedAt);
  assert.equal(reg.submittedBy, pma.acc.id);
  assert.deepEqual(reg.profile, { fullName: '鄞州王宅 128㎡', address: '宁波市鄞州区某某路 1 号', floor: '3/18', area: 128.5 });
  // 组名同步（否则屏 04 总览还是占位名）
  assert.equal(groupOf(engine, gc).name, '鄞州王宅 128㎡');
  assert.equal(r.body.data.group.name, '鄞州王宅 128㎡');

  // 重复提交
  r = submit(engine, pma.token, gc);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'REGISTRATION_ALREADY_SUBMITTED');
});

test('保密 / GET /groups 的 registration 只回 4 个字段（含 hasPendingCode 布尔），且整个响应里找不到验证码', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin');
  const pma = mint(engine, 'pma001');
  const created = createGroup(engine, admin.token, { projectAdminId: pma.acc.id });
  assert.equal(created.status, 200, `前置建组应成功：${JSON.stringify(created.body)}`);
  const gc = created.body.data.group.code;
  const code = created.body.data.activationCode;

  // ADMIN 视角（信息最全的角色）
  const asAdmin = GET(engine, '/api/groups', admin.token, { projectId: gc });
  const item = asAdmin.body.data.items[0];
  // hasPendingCode 是布尔「有没有待用码」，不含码本身 —— 前端靠它区分
  // 「已建组待激活」与「seed 老 DRAFT 组（从未分配过码）」，后者输任何码都会失败
  assert.deepEqual(Object.keys(item.registration).sort(),
    ['activatedAt', 'hasPendingCode', 'reviewStatus', 'submittedAt']);
  assert.equal(item.registration.hasPendingCode, true, '刚建好的组应存在待用验证码');
  // 逐字段检查：响应里**每一个** registration 对象都不得含 code / codeExpiresAt
  //（注意组记录本身有顶层 `code` = 组编号 PG-031，那是正常的，不能误判成激活码）
  for (const reg of collectRegistrations(asAdmin.body)) {
    assert.equal(Object.prototype.hasOwnProperty.call(reg, 'code'), false, 'registration 不得含激活码');
    assert.equal(Object.prototype.hasOwnProperty.call(reg, 'codeExpiresAt'), false, 'registration 不得含过期时间');
  }
  assert.equal(includesDeep(asAdmin.body, code), false, '响应里不得出现验证码明文');

  // 组本人视角
  const asPma = GET(engine, '/api/groups', pma.token, { projectId: gc });
  assert.equal(includesDeep(asPma.body, code), false);
  assert.deepEqual(Object.keys(asPma.body.data.items[0].registration).sort(),
    ['activatedAt', 'hasPendingCode', 'reviewStatus', 'submittedAt']);

  // 审计里也不能有验证码
  const audited = JSON.stringify(engine.d.audit.filter((a) => a.action === 'GROUP_CREATED').map((a) => a.detail));
  assert.equal(audited.includes(code), false, '审计 detail 不得写入验证码明文');
  assert.match(audited, /codeExpiresAt/, '但要留下有效期，便于事后判断码是否曾泄露');
});

test('三步推导 / 每个中间态都能从 registration 推出（组始终 DRAFT）', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin');
  const pma = mint(engine, 'pma001');
  const created = createGroup(engine, admin.token, { projectAdminId: pma.acc.id });
  const gc = created.body.data.group.code;
  const reg = () => groupOf(engine, gc).registration;
  const step = () => {
    const r = reg();
    if (!r.activatedAt) return 1;
    if (!r.submittedAt) return 2;
    return 3;
  };

  assert.equal(step(), 1, '刚创建 → 第 1 步');
  assert.equal(groupOf(engine, gc).status, 'DRAFT');

  activate(engine, pma.token, gc, created.body.data.activationCode);
  assert.equal(step(), 2, '激活后 → 第 2 步');
  assert.equal(groupOf(engine, gc).status, 'DRAFT', '激活不改组状态');

  submit(engine, pma.token, gc);
  assert.equal(step(), 3, '提交后 → 第 3 步');
  assert.equal(groupOf(engine, gc).status, 'DRAFT', '提交也不改组状态（要等平台审核）');
  assert.equal(reg().reviewStatus, 'PENDING');

  // 三步全部只体现在 registration，PROJECT_STATES 一个值都没加
  //（组状态必须全部落在既有枚举里；种子里本来就有 ACTIVE/COMPLETED/CLOSED 等多种，不要写死成两种）
  const statuses = [...new Set(engine.d.groups.map((g) => g.status))];
  for (const s of statuses) {
    assert.ok(PROJECT_STATES.includes(s), `组状态 ${s} 必须是既有枚举值，不允许新增`);
  }
  assert.equal(groupOf(engine, gc).status, 'DRAFT', '建组全过程组状态不变');
});
