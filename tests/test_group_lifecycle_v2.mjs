/**
 * 项目组生命周期契约测试（屏 02 激活与项目注册；屏 05 建空置组共用）
 *
 * 七个端点：
 *   POST /api/v2/admin/groups             建空置组（屏 05）
 *   POST /api/v2/group/activate           验证码核验（屏 02 第 1 步）
 *   POST /api/v2/group/registration       提交立项资料（屏 02 第 2 步）
 *   GET  /api/v2/group/registration       立项资料只读回显（屏 02 刷新后回填）
 *   POST /api/v2/admin/groups/{code}/review      立项审核（屏 06）
 *   POST /api/v2/admin/groups/{code}/transition  项目启动（屏 08）
 *   GET  /api/v2/groups/{code}/members           席位与成员（屏 10）
 *
 * 四条最容易做错的地方，各有一条专门断言：
 *   ① 三步进度**不写进 PROJECT_STATES**，而是从 `group.registration` 推导（组始终 DRAFT）
 *   ② 验证码**不进审计、不进 GET /groups、不进立项资料回显** —— 否则能读的人都能接管别人的新组
 *   ③ 被**驳回**的组必须能重新提交（原先「submittedAt 有值就 409」会让组永久卡死）
 *   ④ 席位口径复用 WINDOW_ROLES + designatedIds，空席返回 userId:null、绝不凭空编人
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';
import { PROJECT_STATES, PROJECT_STATE_LABELS, PROJECT_TRANSITIONS } from '../shared/auth.js';
import { WINDOW_ROLES } from '../shared/window_acl.js';

import { mint } from './helpers_v2.mjs';
const TMP_DIRS = [];
// 会话 token 的过期时间：显式固定，不再用 `new Date(Date.now()+3600*1000)`。
// 原来那个写法依赖「跑测试那天的真实时钟」，且与本文件 engine 的 clock 无关 ——
// 属于「测试结果取决于今天是几号」的脆弱性。固定成远期值后行为确定。
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';
const makeEngine = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grp_life_'));
  TMP_DIRS.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
};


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
const review = (engine, token, groupCode, body) =>
  POST(engine, `/api/v2/admin/groups/${groupCode}/review`, body, token);
const transition = (engine, token, groupCode, to) =>
  POST(engine, `/api/v2/admin/groups/${groupCode}/transition`, { to }, token);
const members = (engine, token, groupCode) =>
  GET(engine, `/api/v2/groups/${groupCode}/members`, token);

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
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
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
test('创建 / linkGroup 只写 groupIds，不污染 projectIds（方案 A 污染源修复）', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const pma0 = engine.d.groupAccounts.find((a) => a.username === 'pma001');
  const own0 = engine.d.groupAccounts.find((a) => a.id === 'gacct-own-001');
  assert.deepEqual(pma0.projectIds, ['prj-001'], '建组前 pma001.projectIds 只有 prj-001');
  assert.deepEqual(own0.projectIds, ['prj-001'], '建组前 own001.projectIds 只有 prj-001');

  const r = createGroup(engine, admin.token, { projectAdminId: 'pma001', ownerId: 'gacct-own-001' });
  assert.equal(r.status, 200);
  const code = r.body.data.group.code; // PG-031，legacyProjectId 为空
  assert.equal(code, 'PG-031');

  const pma = engine.d.groupAccounts.find((a) => a.username === 'pma001');
  const own = engine.d.groupAccounts.find((a) => a.id === 'gacct-own-001');
  // groupIds 仍要追加（待激活组可见性靠它）：GET /groups 要能查到新组
  assert.ok(pma.groupIds.includes(code), 'pma001.groupIds 应含新组 code');
  assert.ok(own.groupIds.includes(code), 'own001.groupIds 应含新组 code');
  // projectIds 不得被写入组编码（污染源已消除）；仍只有 prj-001
  assert.deepEqual(pma.projectIds, ['prj-001'], 'pma001.projectIds 不得混入 PG-xxx');
  assert.deepEqual(own.projectIds, ['prj-001'], 'own001.projectIds 不得混入 PG-xxx');
  assert.ok(!pma.projectIds.some((x) => String(x).startsWith('PG-')), 'projectIds 不得含组编码');
  // 新建组 legacyProjectId=null → 不进入 v1 可见范围（visibleProjects 只认 projects[].id）
  // 注意：这里换 own001（v1 projectIds=[prj-001]）验证 v1 可见集未被新组污染；
  // pma001 属池账号，v1 通用 CRUD 走 RESOURCES 循环、projectIds 为空仍 403 由既有契约覆盖。
  const ownTk = mint(engine, 'own001', { expiresAt: TOKEN_EXPIRES }).token;
  const v1 = engine.request({ method: 'GET', path: '/api/projects', headers: { authorization: `Bearer ${ownTk}` } });
  assert.equal(v1.status, 200);
  assert.equal(v1.body.data.total, 1, 'own001 仍只能看到 prj-001 一个 v1 项目');
});

test('创建 / 权限与入参：非 ADMIN 403；projectAdminId 非法或角色不对 400；ownerId 非法 400', () => {
  const engine = makeEngine();
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });

  for (const name of ['pma001', 'own001', 'des001', 'aib001']) {
    const u = mint(engine, name, { expiresAt: TOKEN_EXPIRES });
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

  // 屏 05 由平台管理员手填，他只知道登录名（pma001）不知道内部主键（gacct-pma-001），
  // 所以 projectAdminId 必须两种都认；但传非 PMA 的登录名（own001）仍要 400，不能误绑。
  const byName = createGroup(engine, admin.token, { projectAdminId: 'pma001' });
  assert.equal(byName.status, 200, 'projectAdminId 应兼容登录名');
  assert.equal(byName.body.data.group.code, 'PG-031');
  assert.equal(engine.d.designatedMembers.find((x) => x.groupCode === 'PG-031').projectAdminId, pma.acc.id,
    '登录名要解析成真实账号 id 再落库，不能把 pma001 直接写进 projectAdminId');

  const wrongName = createGroup(engine, admin.token, { projectAdminId: 'own001' });
  assert.equal(wrongName.status, 400);
  assert.equal(wrongName.body.errCode, 'INVALID_PROJECT_ADMIN');
});

test('创建 / 带 ownerId：业主进成员表且账号可见该组；不传 ownerId 时 ownerId 为 null', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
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
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  const created = createGroup(engine, admin.token, { projectAdminId: pma.acc.id });
  const gc = created.body.data.group.code;
  const code = created.body.data.activationCode;

  // 非本组项目管理员（pma002 服务 PG-002）
  const otherPma = mint(engine, 'pma002', { expiresAt: TOKEN_EXPIRES });
  let r = activate(engine, otherPma.token, gc, code);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'PERMISSION_DENIED');
  // 其他角色更不行
  for (const name of ['des001', 'aib001', 'own001']) {
    const u = mint(engine, name, { expiresAt: TOKEN_EXPIRES });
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
  r = activate(engine, mint(engine, 'pma003', { expiresAt: TOKEN_EXPIRES }).token, g2.body.data.group.code, g2.body.data.activationCode);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'GROUP_NOT_ACTIVATABLE');
});

test('激活 / 验证码一次性：成功后 code 清空，且任何读路径都拿不到', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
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
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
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
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  const created = createGroup(engine, admin.token, { projectAdminId: pma.acc.id });
  const gc = created.body.data.group.code;

  // 未激活
  let r = submit(engine, pma.token, gc);
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'GROUP_NOT_ACTIVATED');

  activate(engine, pma.token, gc, created.body.data.activationCode);

  // 权限：非本组 PMA
  const otherPma = mint(engine, 'pma002', { expiresAt: TOKEN_EXPIRES });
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
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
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
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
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

// ===========================================================================
// 屏 02 · 立项资料只读回显（GET /api/v2/group/registration）
//
// 为什么要有这个端点：GET /groups 的 registration 只投影 4 个字段，那是有意的保密裁剪
// （能读组列表的角色很多，而 profile 里的地址是业主家门牌）。屏 02 的「资料只读回显」
// 却需要 profile 四字段 + 驳回意见；只靠 POST 响应补一次的话，一刷新就退化成
// 「列表接口不返回明细」，用户会以为提交的数据丢了。
//
// 所以这一段的重点不是「能取到」，而是「只给该给的人」：
//   · 填它的人（本组 PMA）与平台管理员 → 200
//   · 本组业主/设计/监理/供应商/AI 席位、他组 PMA → 403，且响应里不出现地址原文
//   · 停组只冻结写操作，只读回显照常（与 GET /groups 同口径）
// ===========================================================================

const readReg = (engine, token, groupCode) =>
  GET(engine, '/api/v2/group/registration', token, groupCode ? { groupCode } : {});

test('回显 / 本组 PMA 与 ADMIN 都拿到 profile 四字段与驳回意见；待用验证码仍不下发', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  const gc = groupAtPendingReview(engine, { admin, pma });

  const asPma = readReg(engine, pma.token, gc);
  assert.equal(asPma.status, 200, `本组 PMA 应 200：${JSON.stringify(asPma.body)}`);
  const d = asPma.body.data;
  assert.deepEqual(Object.keys(d).sort(), ['groupCode', 'groupName', 'registration', 'status']);
  assert.equal(d.groupCode, gc);
  assert.equal(d.groupName, '鄞州王宅 128㎡', '组名已同步成资料全名');
  assert.equal(d.status, 'DRAFT', '组建过程不改组状态');

  // 字段集恰好是这 7 个：profile / reviewNote / submitCount 在，code / codeExpiresAt 不在
  const reg = d.registration;
  assert.deepEqual(Object.keys(reg).sort(), [
    'activatedAt', 'hasPendingCode', 'profile', 'reviewNote', 'reviewStatus', 'submitCount', 'submittedAt',
  ]);
  // 核心断言：四字段与提交时逐字段一致（不是「能拿到」，是「拿到的就是当初填的」）
  assert.deepEqual(reg.profile, {
    fullName: '鄞州王宅 128㎡', address: '宁波市鄞州区某某路 1 号', floor: '3/18', area: 128,
  });
  assert.equal(reg.reviewStatus, 'PENDING');
  assert.ok(reg.submittedAt, '提交时间要能回显（前端据此判断第 3 步）');
  assert.ok(reg.activatedAt, '激活时间要能回显');
  assert.equal(reg.hasPendingCode, false, '码已用掉 → 布尔为 false');
  assert.equal(reg.reviewNote, '');
  assert.equal(reg.submitCount, 1, '第 1 次提交');

  // ADMIN 与组内视角看到同一份数据（管理员不因为角色不同看到另一套字段）
  const asAdmin = readReg(engine, admin.token, gc);
  assert.equal(asAdmin.status, 200, `ADMIN 应 200：${JSON.stringify(asAdmin.body)}`);
  assert.deepEqual(asAdmin.body.data, d);

  // 驳回意见必须能读回来 —— PMA 就是靠它改资料的
  const rj = review(engine, admin.token, gc, { decision: 'REJECTED', note: '面积与实测不符，请复核' });
  assert.equal(rj.status, 200, `驳回应成功：${JSON.stringify(rj.body)}`);
  const rejected = readReg(engine, pma.token, gc).body.data.registration;
  assert.equal(rejected.reviewStatus, 'REJECTED');
  assert.equal(rejected.reviewNote, '面积与实测不符，请复核');
  assert.deepEqual(rejected.profile, reg.profile, '驳回不改已有资料');

  // 保密：整个响应里找不到验证码明文。
  // 必须用「刚建好、码还没用掉」的组来验才有效 —— 已激活组的 code 早已清空，
  // 拿它去断言 includesDeep 一定为 false，等于什么都没验。
  const created = createGroup(engine, admin.token, { projectAdminId: pma.acc.id });
  const gc2 = created.body.data.group.code;
  const pending = readReg(engine, pma.token, gc2);
  assert.equal(pending.status, 200);
  assert.equal(pending.body.data.registration.hasPendingCode, true, '待用码的存在只体现为布尔');
  assert.equal(includesDeep(pending.body, created.body.data.activationCode), false,
    '未激活组的待用码明文不得随回显下发');
  for (const r of collectRegistrations(pending.body)) {
    assert.equal(Object.prototype.hasOwnProperty.call(r, 'code'), false, 'registration 不得含激活码');
    assert.equal(Object.prototype.hasOwnProperty.call(r, 'codeExpiresAt'), false, 'registration 不得含过期时间');
  }
});

test('回显权限 / 本组业主·设计·供应商·AI 与它组 PMA 一律 403 且不泄露地址；未登录 401；组不存在 404', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });           // 服务 PG-001
  assert.equal(readReg(engine, pma.token, 'PG-001').status, 200, '本组 PMA 可读自己组');

  // ① 组内其他角色：他们是 PG-001 的指定成员，但业主门牌不该给他们看
  //    （不是「你不是本组成员」的归属问题，是「这份资料不该给你看」的角色问题）
  for (const name of ['own001', 'des001', 'sup001', 'mat001', 'con001', 'aib001', 'aid001']) {
    const u = mint(engine, name, { expiresAt: TOKEN_EXPIRES });
    const r = readReg(engine, u.token, 'PG-001');
    assert.equal(r.status, 403, `${name} 是组内成员但不是本组 PMA，不应看到业主地址`);
    assert.equal(r.body.errCode, 'PERMISSION_DENIED');
    assert.equal(r.body.data, undefined, '越权时连字段都不返回');
  }

  // ② 他组 PMA：A 组管理员读不到 B 组的立项资料
  const otherPma = mint(engine, 'pma002', { expiresAt: TOKEN_EXPIRES });      // 服务 PG-002
  const denied = readReg(engine, otherPma.token, 'PG-001');
  assert.equal(denied.status, 403);
  assert.equal(denied.body.errCode, 'PERMISSION_DENIED');

  // ③ 有资料的组上再验一次「不泄露」：403 的响应里不能出现地址原文
  const gc = groupAtPendingReview(engine, { admin, pma });
  const denied2 = readReg(engine, otherPma.token, gc);
  assert.equal(denied2.status, 403);
  assert.equal(includesDeep(denied2.body, '宁波市鄞州区某某路 1 号'), false, '403 响应不得带出地址');

  // ④ 未登录 / 缺参数 / 组不存在
  assert.equal(readReg(engine, null, 'PG-001').status, 401);
  const missing = readReg(engine, pma.token, null);
  assert.equal(missing.status, 400);
  assert.equal(missing.body.errCode, 'SCOPE_REQUIRED');
  const nf = readReg(engine, pma.token, 'PG-999');
  assert.equal(nf.status, 404);
  assert.equal(nf.body.errCode, 'GROUP_NOT_FOUND');
});

test('回显 / 未提交时 profile 为 null（不是报错）；停组后仍 200（只读不拦）', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });

  // ① 刚建组、连码都没验：profile 必须是 null，前端据此渲染空表单而不是报错
  const created = createGroup(engine, admin.token, { projectAdminId: pma.acc.id });
  const gc = created.body.data.group.code;
  let r = readReg(engine, pma.token, gc);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.registration.profile, null, '未提交 → profile 为 null');
  assert.equal(r.body.data.registration.submittedAt, null);
  assert.equal(r.body.data.registration.reviewStatus, null);
  assert.equal(r.body.data.registration.reviewNote, '');
  assert.equal(r.body.data.registration.submitCount, 0);

  // seed 里的老组根本没有 registration 子对象：同样 200 + null，不能 500
  const legacy = readReg(engine, admin.token, 'PG-002');
  assert.equal(legacy.status, 200, '旧组没有 registration 子对象也不能报错');
  assert.equal(legacy.body.data.registration.profile, null);
  assert.equal(legacy.body.data.registration.hasPendingCode, false, '从未分配过码 → 布尔为 false');

  // ② 停组冻结的是写操作，只读回显照常 —— 被停组的 PMA 更需要看到自己填过什么
  activate(engine, pma.token, gc, created.body.data.activationCode);
  submit(engine, pma.token, gc);
  const before = readReg(engine, pma.token, gc).body.data;
  assert.ok(before.registration.profile, '前置：停组前应有资料');

  groupOf(engine, gc).status = 'SUSPENDED';
  r = readReg(engine, pma.token, gc);
  assert.equal(r.status, 200, `停组后只读回显仍应 200：${JSON.stringify(r.body)}`);
  assert.deepEqual(r.body.data.registration.profile, before.registration.profile,
    '停组不影响历史资料的可见性');
  assert.equal(readReg(engine, admin.token, gc).status, 200, '停组对管理员同样不拦');
});

// ===========================================================================
// 屏 06 / 08 / 10：审核 · 启动 · 席位成员
// ===========================================================================

/** 建组 → 激活 → 提交立项，返回 { gc, admin, pma }。三个新端点的公共前置。 */
function groupAtPendingReview(engine, { admin, pma }, createOpt = {}) {
  const created = createGroup(engine, admin.token, { projectAdminId: pma.acc.id, ...createOpt });
  assert.equal(created.status, 200, `前置建组应成功：${JSON.stringify(created.body)}`);
  const gc = created.body.data.group.code;
  assert.equal(activate(engine, pma.token, gc, created.body.data.activationCode).status, 200, '前置激活应成功');
  assert.equal(submit(engine, pma.token, gc).status, 200, '前置提交应成功');
  return gc;
}

test('驳回重提 / 被驳回的组必须能改资料重新提交（原「submittedAt 有值即 409」会把组永久卡死）', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  const gc = groupAtPendingReview(engine, { admin, pma });

  // 第 1 次提交：submittedAt 有值、reviewStatus=PENDING
  let reg = groupOf(engine, gc).registration;
  assert.equal(reg.reviewStatus, 'PENDING');
  assert.equal(reg.submitCount, 1, '第 1 次提交');

  // 平台驳回（带意见，PMA 要靠它改资料）
  const rj = review(engine, admin.token, gc, { decision: 'REJECTED', note: '面积与实测不符，请复核' });
  assert.equal(rj.status, 200, `驳回应成功：${JSON.stringify(rj.body)}`);
  assert.equal(rj.body.data.reviewStatus, 'REJECTED');
  reg = groupOf(engine, gc).registration;
  assert.equal(reg.reviewStatus, 'REJECTED');
  assert.equal(reg.reviewNote, '面积与实测不符，请复核');
  // 关键：驳回后 submittedAt 仍在 —— 这正是原先的判据，所以原来会永久 409
  assert.ok(reg.submittedAt, '被驳回时旧提交时间仍在（原判据就在这个字段上踩塌的）');

  // 改资料再提交：必须成功（这就是本次修的缺陷）
  const again = submit(engine, pma.token, gc, { fullName: '鄞州王宅 132㎡', area: 132 });
  assert.equal(again.status, 200, `驳回后重提必须成功，实际 ${again.status} ${JSON.stringify(again.body)}`);
  assert.equal(again.body.data.resubmit, true, '返回体要能看出这是重提');

  reg = groupOf(engine, gc).registration;
  assert.equal(reg.reviewStatus, 'PENDING', '重提后重新进入待审核');
  assert.deepEqual(reg.profile, {
    fullName: '鄞州王宅 132㎡', address: '宁波市鄞州区某某路 1 号', floor: '3/18', area: 132,
  }, '写入的是新资料');
  // 上一轮审核结论必须清干净：不清的话屏 06 会读到上一轮意见，
  // 且审核端点会一直判「非 PENDING」（isPending 判据用的是 reviewStatus）
  assert.equal(reg.reviewedAt, null, '上一轮审核时间必须清空');
  assert.equal(reg.reviewedBy, null, '上一轮审核人必须清空');
  assert.equal(reg.reviewNote, '', '上一轮驳回意见必须清空');
  assert.equal(reg.submitCount, 2, '第 2 次提交');
  assert.equal(groupOf(engine, gc).name, '鄞州王宅 132㎡', '组展示名跟着新资料走');
  assert.equal(groupOf(engine, gc).status, 'DRAFT', '重提不改组状态（审核通过才轮得到启动）');

  // 审计：2 条提交，第 2 条能看出是重提（detail.resubmit）
  const subs = engine.d.audit.filter((a) => a.action === 'GROUP_REGISTRATION_SUBMITTED');
  assert.equal(subs.length, 2, '两次提交 → 2 条审计');
  const d1 = JSON.parse(subs[0].detail);
  const d2 = JSON.parse(subs[1].detail);
  assert.equal(d1.resubmit, false, '第 1 次不是重提');
  assert.equal(d2.resubmit, true, '第 2 次必须标出 resubmit');
  assert.equal(d2.submitCount, 2, '审计要能看出「第 N 次提交」');

  // 重提后整条回路仍能闭合：可再次被审核通过
  const approve = review(engine, admin.token, gc, { decision: 'APPROVED' });
  assert.equal(approve.status, 200, '重提后应能再次审核通过');
  assert.equal(groupOf(engine, gc).registration.reviewStatus, 'APPROVED');

  // 已通过后再提交 → 仍是 409（只有 REJECTED 才放行重提，别把门开成常开）
  const afterApproved = submit(engine, pma.token, gc);
  assert.equal(afterApproved.status, 409);
  assert.equal(afterApproved.body.errCode, 'REGISTRATION_ALREADY_SUBMITTED');
});

test('审核 / 仅 ADMIN；非 PENDING 409；驳回缺 note 400；通过后组仍是 DRAFT（通过 ≠ 开工）', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });

  // 组不存在
  assert.equal(review(engine, admin.token, 'PG-999', { decision: 'APPROVED' }).status, 404);

  const gc = groupAtPendingReview(engine, { admin, pma });

  // 权限：非 ADMIN 一律 403（本组 PMA 也不行 —— 审核是平台侧动作，不能自己批自己）
  for (const name of ['pma001', 'pma002', 'own001', 'des001', 'aib001']) {
    const u = mint(engine, name, { expiresAt: TOKEN_EXPIRES });
    const r = review(engine, u.token, gc, { decision: 'APPROVED' });
    assert.equal(r.status, 403, `${name} 不应能审核立项`);
    assert.equal(r.body.errCode, 'PERMISSION_DENIED');
  }
  assert.equal(review(engine, null, gc, { decision: 'APPROVED' }).status, 401);
  assert.equal(groupOf(engine, gc).registration.reviewStatus, 'PENDING', '被拒的请求不得改状态');

  // 驳回缺 note → 400（PMA 要靠意见改资料，空意见等于让人盲改）
  let r = review(engine, admin.token, gc, { decision: 'REJECTED' });
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'NOTE_REQUIRED');
  r = review(engine, admin.token, gc, { decision: 'REJECTED', note: '   ' });
  assert.equal(r.status, 400, '空白 note 也算没写');
  assert.equal(r.body.errCode, 'NOTE_REQUIRED');
  assert.equal(groupOf(engine, gc).registration.reviewStatus, 'PENDING', '缺 note 被拒不落状态');

  // 非法 decision
  r = review(engine, admin.token, gc, { decision: 'PASS' });
  assert.equal(r.status, 400);
  assert.equal(r.body.errCode, 'INVALID_DECISION');

  // 通过
  r = review(engine, admin.token, gc, { decision: 'APPROVED', note: '四份资料齐全，准予立项' });
  assert.equal(r.status, 200, `通过应成功：${JSON.stringify(r.body)}`);
  assert.equal(r.body.data.reviewStatus, 'APPROVED');
  const reg = groupOf(engine, gc).registration;
  assert.equal(reg.reviewStatus, 'APPROVED');
  assert.ok(reg.reviewedAt);
  assert.equal(reg.reviewedBy, admin.acc.id);
  assert.equal(reg.reviewNote, '四份资料齐全，准予立项');
  // ★ 通过审核 ≠ 开工：组必须仍是 DRAFT，等屏 08 的启动动作
  assert.equal(groupOf(engine, gc).status, 'DRAFT', '审核通过后组仍是 DRAFT（等启动）');
  assert.equal(groupOf(engine, gc).statusLabel, PROJECT_STATE_LABELS.DRAFT);

  // 已审结 → 再审核 409
  r = review(engine, admin.token, gc, { decision: 'APPROVED' });
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'NOT_PENDING_REVIEW');
  r = review(engine, admin.token, gc, { decision: 'REJECTED', note: '想翻案' });
  assert.equal(r.status, 409, '已通过也不能再改判成驳回（要走重议而非静默改判）');
  assert.equal(r.body.errCode, 'NOT_PENDING_REVIEW');

  // 从没提交过的组（reviewStatus=null）同样是 409，不是 400/200
  const created2 = createGroup(engine, admin.token, { projectAdminId: 'gacct-pma-002' });
  const r2 = review(engine, admin.token, created2.body.data.group.code, { decision: 'APPROVED' });
  assert.equal(r2.status, 409);
  assert.equal(r2.body.errCode, 'NOT_PENDING_REVIEW');

  // 审计
  const audited = engine.d.audit.filter((a) => a.action === 'GROUP_REGISTRATION_REVIEWED');
  assert.equal(audited.length, 1, '只有那次成功通过落一条审计');
  const detail = JSON.parse(audited[0].detail);
  assert.deepEqual(Object.keys(detail).sort(), ['byAdmin', 'decision', 'groupCode', 'hasNote'].sort());
  assert.equal(detail.groupCode, gc);
  assert.equal(detail.decision, 'APPROVED');
  assert.equal(detail.hasNote, true);
  assert.equal(detail.byAdmin, true);
  assert.equal(audited[0].target, gc);
});

test('启动 / 未审核通过 409；to 非法 400；成功转 ACTIVE 且 statusLabel 取自映射；非 DRAFT 409', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });

  assert.equal(transition(engine, admin.token, 'PG-999', 'ACTIVE').status, 404);

  const gc = groupAtPendingReview(engine, { admin, pma });

  // ① 未审核通过不能开工（组还是 DRAFT 不代表资料核过）
  let r = transition(engine, admin.token, gc, 'ACTIVE');
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'REVIEW_NOT_APPROVED');
  assert.equal(groupOf(engine, gc).status, 'DRAFT', '被拒不落状态');

  // 驳回态同样不能开工（REJECTED ≠ APPROVED）
  review(engine, admin.token, gc, { decision: 'REJECTED', note: '缺委托函' });
  r = transition(engine, admin.token, gc, 'ACTIVE');
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'REVIEW_NOT_APPROVED');

  // ② to 非法分两种，别混成一个码：
  //    · 枚举里根本没有的值 → 400 INVALID_TARGET（客户端参数错）
  //    · 枚举里有、但当前状态转不过去 → 409 INVALID_TRANSITION（状态冲突）
  assert.deepEqual(PROJECT_TRANSITIONS.DRAFT, ['ACTIVE'], '前提：DRAFT 的唯一合法后继是 ACTIVE');
  for (const bad of [undefined, null, '', 'FOO']) {
    r = transition(engine, admin.token, gc, bad);
    assert.equal(r.status, 400, `to=${JSON.stringify(bad)} 应 400（规范化后仍不在枚举内）`);
    assert.equal(r.body.errCode, 'INVALID_TARGET');
  }
  // 'draft ' 会被 trim + toUpperCase 规范成 DRAFT —— 这是有意的大小写/空格容错，
  // 规范化后是合法枚举，只是 DRAFT 转不到 DRAFT，所以落 409 而不是 400
  for (const bad of ['COMPLETED', 'WARRANTY', 'CLOSED', 'SUSPENDED', 'draft ']) {
    r = transition(engine, admin.token, gc, bad);
    assert.equal(r.status, 409, `to=${JSON.stringify(bad)} 应 409（规范化后是枚举内，但 DRAFT 转不过去）`);
    assert.equal(r.body.errCode, 'INVALID_TRANSITION');
  }

  // ③ 权限：非 ADMIN 403（含本组 PMA）
  for (const name of ['pma001', 'pma002', 'own001', 'des001']) {
    const u = mint(engine, name, { expiresAt: TOKEN_EXPIRES });
    assert.equal(transition(engine, u.token, gc, 'ACTIVE').status, 403, `${name} 不应能启动项目`);
  }
  assert.equal(transition(engine, null, gc, 'ACTIVE').status, 401);

  // ④ 审核通过后启动成功
  //    注意：驳回态要「改完资料重新提交」才能再审核 —— 这正是上一条用例修的缺陷，
  //    这里顺带守一遍：驳回 → 重提 → 通过 → 启动，整条回路不断。
  assert.equal(submit(engine, pma.token, gc, { fullName: '鄞州王宅 132㎡', area: 132 }).status, 200, '驳回后重提应成功');
  const approved = review(engine, admin.token, gc, { decision: 'APPROVED' });
  assert.equal(approved.status, 200, `重提后审核通过应成功：${JSON.stringify(approved.body)}`);
  const before = groupOf(engine, gc).updatedAt;
  r = transition(engine, admin.token, gc, 'ACTIVE');
  assert.equal(r.status, 200, `启动应成功：${JSON.stringify(r.body)}`);
  const g = groupOf(engine, gc);
  assert.equal(g.status, 'ACTIVE');
  assert.equal(r.body.data.group.status, 'ACTIVE');
  // statusLabel 必须是全量映射里的中文，不能在端点里写死「施工中」之外的字符串
  assert.equal(g.statusLabel, PROJECT_STATE_LABELS.ACTIVE);
  assert.equal(g.statusLabel, '施工中');
  assert.equal(r.body.data.group.statusLabel, '施工中');
  assert.ok(g.activatedToActiveAt, '必须留下启动时间');
  assert.ok(g.updatedAt >= before);
  assert.ok(PROJECT_STATES.includes(g.status), '启动后仍是既有枚举值');

  // ⑤ 非 DRAFT 再启动 → 409 INVALID_TRANSITION
  r = transition(engine, admin.token, gc, 'ACTIVE');
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'INVALID_TRANSITION');

  // 种子里非 DRAFT 的组（PG-001 是 ACTIVE）同样 409，不会被动到
  const r2 = transition(engine, admin.token, 'PG-001', 'ACTIVE');
  assert.equal(r2.status, 409);
  assert.equal(r2.body.errCode, 'INVALID_TRANSITION');

  // 审计
  const audited = engine.d.audit.filter((a) => a.action === 'GROUP_STARTED');
  assert.equal(audited.length, 1, '只有那次成功启动落一条审计');
  const detail = JSON.parse(audited[0].detail);
  assert.equal(detail.groupCode, gc);
  assert.equal(detail.from, 'DRAFT');
  assert.equal(detail.to, 'ACTIVE');
  assert.equal(audited[0].target, gc);
});

test('席位成员 / 本组 PMA 200、他组 403、ADMIN 200；空席 userId:null 且 vacantCount 与实际空席一致', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const pma = mint(engine, 'pma001', { expiresAt: TOKEN_EXPIRES });
  const otherPma = mint(engine, 'pma002', { expiresAt: TOKEN_EXPIRES }); // 服务 PG-002

  // ① 鉴权：组不存在 404 / 他组账号 403 / 未登录 401
  assert.equal(members(engine, admin.token, 'PG-999').status, 404);
  assert.equal(members(engine, null, 'PG-001').status, 401);
  const denied = members(engine, otherPma.token, 'PG-001');
  assert.equal(denied.status, 403);
  assert.equal(denied.body.errCode, 'PERMISSION_DENIED');
  assert.equal(denied.body.data, undefined, '越权时不返回任何名单/席位数');

  // ② 真实组 PG-001（10 人满编）：本组 PMA 200、ADMIN 200
  const asPma = members(engine, pma.token, 'PG-001');
  assert.equal(asPma.status, 200);
  const data = asPma.body.data;
  assert.deepEqual(Object.keys(data).sort(),
    ['groupCode', 'memberCount', 'seatRoleCount', 'seats', 'vacantCount'].sort());
  assert.equal(data.groupCode, 'PG-001');

  // 口径断言：席位模板就是既有 WINDOW_ROLES（8 类组内角色），不另写一份映射
  assert.equal(data.seatRoleCount, WINDOW_ROLES.length);
  assert.deepEqual([...new Set(data.seats.map((s) => s.role))].sort(), [...WINDOW_ROLES].sort());

  // 到岗人数 = designatedIds 人数（唯一成员口径）；SUPPLIER/CONTRACTOR 是数组，
  // 一个角色可挂多人，所以 10 人 > 8 个角色席位 —— 不等于错，见 groupSeatsView 注释
  const roster = engine.designatedIds('PG-001');
  assert.equal(data.memberCount, roster.length);
  assert.equal(data.memberCount, 10);
  assert.ok(data.memberCount > data.seatRoleCount, '数组角色可挂多人：人数 > 角色席位数');
  assert.equal(data.seats.filter((s) => s.userId !== null).length, data.memberCount,
    '每个到岗的人恰好占一个席位（不重不漏）');

  // 不许凭空编人：每个有人的席位都必须能在 designatedIds 里找到，角色也要对得上
  for (const s of data.seats) {
    if (s.userId === null) continue;
    const hit = roster.find((x) => x.userId === s.userId);
    assert.ok(hit, `席位上的 ${s.userId} 必须是本组成员`);
    assert.equal(s.role, hit.role, `${s.userId} 的席位角色与 designatedIds 一致`);
    assert.equal(s.role === '' ? '未归类' : s.roleLabel, s.roleLabel);
  }
  // seatKey 唯一（前端拿它做 key / 自聘目标）
  const keys = data.seats.map((s) => s.seatKey);
  assert.equal(new Set(keys).size, keys.length, `seatKey 必须唯一：${keys.join(',')}`);

  const asAdmin = members(engine, admin.token, 'PG-001');
  assert.equal(asAdmin.status, 200);
  assert.deepEqual(asAdmin.body.data, data, 'ADMIN 与组内视角看到同一份席位数据');

  // ③ vacantCount 与实际空席一致（空席 = 该角色在本组确实没人）
  const checkVacancy = (resp, code) => {
    assert.equal(resp.status, 200, `${code} 席位接口应 200：${JSON.stringify(resp.body)}`);
    const d = resp.body.data;
    const r = engine.designatedIds(code);
    const vacant = d.seats.filter((s) => s.userId === null);
    assert.equal(d.vacantCount, vacant.length, `vacantCount 必须等于空席条目数（${code}）`);
    for (const s of vacant) {
      assert.equal(s.userId, null);
      assert.equal(s.name, null, '空席不许编名字');
      assert.equal(r.filter((x) => x.role === s.role).length, 0, `空席角色 ${s.role} 在本组确实没人`);
    }
    // 有人的角色数 + 空席数 = 模板角色数
    const occupiedRoles = new Set(d.seats.filter((s) => s.userId !== null && s.role).map((s) => s.role));
    assert.equal(occupiedRoles.size + d.vacantCount, d.seatRoleCount, '有人的角色 + 空席 = 模板角色数');
  };
  checkVacancy(asPma, 'PG-001');
  assert.equal(data.vacantCount, 0, 'PG-001 十人满编，没有空席');

  // ④ 新建组：只有项目管理员 1 席 → 7 个空席，空席 userId 为 null
  const created = createGroup(engine, admin.token, { projectAdminId: pma.acc.id });
  const gc = created.body.data.group.code;
  let body = members(engine, pma.token, gc);
  assert.equal(body.status, 200, `新建组本组 PMA 应可读：${JSON.stringify(body.body)}`);
  assert.equal(body.body.data.memberCount, 1);
  assert.equal(body.body.data.seatRoleCount, 8);
  assert.equal(body.body.data.vacantCount, 7);
  assert.equal(body.body.data.seats.length, 8, '1 个到岗 + 7 个空席');
  assert.deepEqual(body.body.data.seats.filter((s) => s.userId !== null).map((s) => s.role), ['PROJECT_ADMIN']);
  checkVacancy(body, gc);

  // 带业主建组 → 空席少 1
  const withOwner = createGroup(engine, admin.token, { projectAdminId: 'gacct-pma-003', ownerId: 'gacct-own-009' });
  const gc2 = withOwner.body.data.group.code;
  body = members(engine, mint(engine, 'pma003', { expiresAt: TOKEN_EXPIRES }).token, gc2);
  assert.equal(body.status, 200);
  assert.equal(body.body.data.memberCount, 2);
  assert.equal(body.body.data.vacantCount, 6, '业主进席 → 空席减一');
  checkVacancy(body, gc2);
  // 业主本人也是本组成员，可读
  assert.equal(members(engine, mint(engine, 'own009', { expiresAt: TOKEN_EXPIRES }).token, gc2).status, 200);

  // ⑤ 停组拦截：组冻结期间名单一并不下发
  groupOf(engine, gc).status = 'SUSPENDED';
  const suspended = members(engine, admin.token, gc);
  assert.equal(suspended.status, 403);
  assert.equal(suspended.body.errCode, 'GROUP_SUSPENDED');
});


test('状态流转 / 完整链 ACTIVE→COMPLETED→WARRANTY→CLOSED；终态不可再转', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const g0 = engine.d.groups.find((g) => g.status === 'ACTIVE');
  assert.ok(g0, '前置：种子里应有 ACTIVE 组');
  const code = g0.code;

  const go = (to) => transition(engine, admin.token, code, to);
  const st = () => groupOf(engine, code).status;

  // 以前这里硬编码 PROJECT_TRANSITIONS.DRAFT，只开了 DRAFT→ACTIVE 一条边，
  // 屏 14（竣工归档）/屏 20（竣工验收）调 ACTIVE→COMPLETED 会撞 400，
  // 且报「目标状态非法」，看起来像参数错 —— 极难查。
  let r = go('COMPLETED');
  assert.equal(r.status, 200, `ACTIVE→COMPLETED 应成功：${JSON.stringify(r.body)}`);
  assert.equal(st(), 'COMPLETED');
  assert.equal(groupOf(engine, code).statusLabel, PROJECT_STATE_LABELS.COMPLETED);

  r = go('WARRANTY');
  assert.equal(r.status, 200, 'COMPLETED→WARRANTY 应成功');
  assert.equal(st(), 'WARRANTY');

  // D-S4 起「已归档（CLOSED）」要求先有封存包（否则 409 SEAL_REQUIRED），此处补封存夹具。
  // 走真实封存端点而不是伪造 sealedPackageId：状态机前置与生产路径同源，不引入只在这个
  // 测试里成立的假状态。封存资格的唯一判据是 groups.completedAt 满 3 个月（getCompletedAt
  // 以 groups.completedAt 为真值源），所以先把组级竣工计时前拨 120 天。
  groupOf(engine, code).completedAt = new Date(Date.now() - 120 * 24 * 3600 * 1000).toISOString();
  const sealedForClose = POST(engine, '/api/archive/seal', { projectId: code, confirm: 'SEAL' }, admin.token);
  assert.equal(sealedForClose.status, 200, `封存夹具应成功：${JSON.stringify(sealedForClose.body).slice(0, 300)}`);

  r = go('CLOSED');
  assert.equal(r.status, 200, 'WARRANTY→CLOSED 应成功');
  assert.equal(st(), 'CLOSED');

  // CLOSED 是终态：PROJECT_TRANSITIONS.CLOSED 为空数组，任何目标都转不过去
  assert.deepEqual(PROJECT_TRANSITIONS.CLOSED, [], '前提：CLOSED 无合法后继');
  for (const to of ['ACTIVE', 'COMPLETED', 'WARRANTY', 'DRAFT']) {
    r = go(to);
    assert.equal(r.status, 409, `CLOSED→${to} 应 409`);
    assert.equal(r.body.errCode, 'INVALID_TRANSITION');
    assert.equal(st(), 'CLOSED', '被拒后状态不变');
  }

  // 审计：首次 DRAFT→ACTIVE 之外的状态变更落 GROUP_STATUS_CHANGED，与「启动」区分开
  const changed = engine.d.audit.filter((a) => a.action === 'GROUP_STATUS_CHANGED');
  assert.equal(changed.length, 3, 'ACTIVE→COMPLETED→WARRANTY→CLOSED 三次变更');
  const d0 = JSON.parse(changed[0].detail);
  assert.equal(d0.from, 'ACTIVE');
  assert.equal(d0.to, 'COMPLETED');
  assert.equal(engine.d.audit.filter((a) => a.action === 'GROUP_STARTED').length, 0,
    '本次没有 DRAFT→ACTIVE，不应落 GROUP_STARTED');
});

/* ============================================================
 * memberCount 一致性回归（P1-1 / P1-2）
 *
 * 这两处缺陷此前未被发现，源于原测试的两个盲区：
 *   ① 只断言了 Object.keys(gm)，没有校验 gm.designatedMembers 内部的键
 *   ② 完全没有「席位变更后 memberCount 是否跟随」的用例
 * 以下用例专门守这两点。断言用本文件既有的 makeEngine / mint / createGroup。
 * ============================================================ */

test('P1-1：groupMembers.designatedMembers 必须含 memberIds，且与顶层 dmRow 同构', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const r = createGroup(engine, token);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const code = r.body.data.group.code;

  const gm = engine.d.groupMembers.find((x) => x.groupCode === code);
  const dm = engine.d.designatedMembers.find((x) => x.groupCode === code);

  assert.ok('memberIds' in gm.designatedMembers,
    'gmRow.designatedMembers 缺 memberIds 会让 designatedIds() 读不到成员快照（P1-1）');
  assert.deepEqual(gm.designatedMembers.memberIds, dm.memberIds,
    '内嵌快照与顶层 dmRow 的 memberIds 必须一致');

  // 同构：顶层 dmRow 的席位键必须全部出现在内嵌对象里，防两份字面量漂移
  const SEAT_KEYS = ['ownerId', 'designId', 'supervisorId', 'supplierIds', 'contractorIds',
    'projectAdminId', 'aiBudgetIds', 'aiDocIds', 'memberIds'];
  for (const k of SEAT_KEYS) {
    assert.equal(k in dm, true, `顶层 dmRow 应含 ${k}`);
    assert.equal(k in gm.designatedMembers, true, `内嵌 gmRow.designatedMembers 应含 ${k}（与 dmRow 同构）`);
  }
});

test('P1-1：传登录名 pma001 建组时，memberIds 必须落账号 id 而非登录名', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  // 刻意传登录名（屏 05 管理员手填的就是 pma001），走「兼容登录名」分支
  const r = createGroup(engine, token, { projectAdminId: 'pma001' });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const code = r.body.data.group.code;

  const gm = engine.d.groupMembers.find((x) => x.groupCode === code);
  assert.deepEqual(gm.designatedMembers.memberIds, ['gacct-pma-001'],
    '落库必须规范化成账号 id；否则 designatedIds 按 userId 去重认不出同一人，会算成 2 人');
  assert.deepEqual(gm.memberIds, ['gacct-pma-001']);
  assert.equal(engine.designatedIds(code).length, 1, '只有项目管理员一人');
  assert.equal(engine.d.groups.find((x) => x.code === code).memberCount, 1);
});

test('P1-2：recalcMemberCount() 在席位变更后把三处 memberCount 同步成同一值', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const r = createGroup(engine, token);
  const code = r.body.data.group.code;

  const before = engine.d.groups.find((x) => x.code === code).memberCount;
  assert.equal(before, 1);

  // 模拟后续席位分配：补业主与设计
  const gm = engine.d.groupMembers.find((x) => x.groupCode === code);
  gm.designatedMembers.ownerId = 'gacct-own-001';
  gm.designatedMembers.designId = 'gacct-des-001';
  engine.buildRuntimeIndex();

  assert.equal(engine.designatedIds(code).length, 3, '运行时应按席位算到 3 人');
  assert.equal(engine.d.groups.find((x) => x.code === code).memberCount, before,
    '前置：recalc 之前 groups.memberCount 仍是旧值，这正是 P1-2 的现象');

  const res = engine.recalcMemberCount(code);
  assert.equal(res.memberCount, 3);
  assert.equal(res.updated, true);

  const a = engine.d.groups.find((x) => x.code === code).memberCount;
  const b = engine.d.designatedMembers.find((x) => x.groupCode === code).memberCount;
  const c = engine.d.groupMembers.find((x) => x.groupCode === code).memberCount;
  assert.deepEqual([a, b, c], [3, 3, 3], '三处必须同步为同一值');
});

test('P1-2：席位变更后 recalc 必须把 groups.memberCount 拉回席位口径', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const r = createGroup(engine, token);
  const code = r.body.data.group.code;

  /* 直接改席位字段（模拟分配端点将来会做的事），但不改 memberIds。
     此时 designatedIds 按席位算 = 3，而 groups.memberCount 仍是建组时的 1。
     只有这样构造，才能证明 recalc 真的在「用席位口径纠正存量」。 */
  const gm = engine.d.groupMembers.find((x) => x.groupCode === code);
  gm.designatedMembers.ownerId = 'gacct-own-001';
  gm.designatedMembers.designId = 'gacct-des-001';
  engine.buildRuntimeIndex();

  assert.equal(engine.designatedIds(code).length, 3);
  const stale = engine.d.groups.find((x) => x.code === code).memberCount;
  assert.notEqual(stale, 3, '前置：recalc 前 groups.memberCount 尚未跟随');

  engine.recalcMemberCount(code);
  assert.equal(engine.d.groups.find((x) => x.code === code).memberCount, 3,
    'recalc 之后必须等于席位口径');
});

test('P1-2：recalcMemberCount() 幂等，且对不存在的组不抛错', () => {
  const engine = makeEngine();
  const { token } = mint(engine, 'admin', { expiresAt: TOKEN_EXPIRES });
  const r = createGroup(engine, token);
  const code = r.body.data.group.code;

  const first = engine.recalcMemberCount(code);
  assert.equal(first.updated, false, '建组已走 recalc，再调不应报告 updated');
  assert.equal(first.memberCount, 1);

  const ghost = engine.recalcMemberCount('PG-999');
  assert.equal(ghost.updated, false, '不存在的组应返回 updated=false，不抛错');
});

test('P1-2：seed 的 30 组经 recalc 后仍为 10，未被误改', () => {
  const engine = makeEngine();
  const groups = engine.d.groups.filter((g) => /^PG-\d{3}$/.test(g.code));
  assert.equal(groups.length, 30, '基准应为 30 组');
  for (const g of groups) {
    const res = engine.recalcMemberCount(g.code);
    assert.equal(res.memberCount, 10, `${g.code} 席位应为 10`);
    assert.equal(res.updated, false, `${g.code} 本就一致，不应被改写`);
  }
});
