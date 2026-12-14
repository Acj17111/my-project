/**
 * tests/test_contract_sign_gate_ds1.mjs · 缺陷 D-S1 的回归/反例测试
 *
 * ## 缺陷是什么
 * `POST /api/flow/contracts/{id}/sign` 原先只要 flowAuth(action:'w') 通过，就无条件把合同
 * 置为 SIGNED —— 全程不查「应签方是否到齐」，也不限定签署人角色。于是同一个业务事实
 * 出现了两条宽严完全不同的写入口：宽的那条（一人签即生效）把严的那条
 * （`POST /api/v2/contracts/{id}/signature`，应签方到齐才生效）整条架空：
 *   · 业主独自调 /sign → 劳务协议生效，而施工方（CONTRACTOR）从未签署；
 *   · AI 资料员独自调 /sign → 材料合同 / 劳务协议生效（AI_DOC 对这两类有写权）。
 *
 * ## 修复后的口径（本文件锁定的行为）
 *   · 应签方取自 engine.contractRequiredSignRoles：
 *       project_contract（及默认）→ ['OWNER']（只有一方）
 *       material_contract         → ['OWNER', 'SUPPLIER']
 *       labor_agreement           → ['OWNER', 'CONTRACTOR']
 *   · /sign 一次调用只补「调用者本人席位」这一签（席位取 designatedIds，与 /signature 同源）。
 *   · 未到齐 → 409 SIGNERS_INCOMPLETE，消息点出尚缺角色并指向 /api/v2/contracts/{id}/signature；
 *     到齐 → 200 SIGNED，照旧同步写一条 9 类档案 + 推进 WF_08。
 *   · 一方合同（project_contract）仍是「一人签即生效」—— 前端屏 12 走的就是本端点，不能下线。
 *   · signerName 不再取自请求体（一律登录身份 ctx.p.name），防伪造。
 *
 * 本文件只读引擎内存数据（engine.d.*）做断言，不改任何磁盘 fixture。
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeEngine, req, mint, artifactSnapshot, artifactRestore } from './helpers_v2.mjs';

const PG = 'PG-001';

const { engine } = makeEngine('ds1_');

/* 席位账号：PG-001 的 designatedMembers 见 seed
 *   OWNER=own001  SUPPLIER=mat001  CONTRACTOR=con001  AI_DOC=aid001  ADMIN=admin
 * 用 mint 铸造会话（不过登录口令），与其它 v2 测试同一套做法。 */
const tOwner = mint(engine, 'own001').token;
const tSupplier = mint(engine, 'mat001').token;
const tContractor = mint(engine, 'con001').token;
const tAiDoc = mint(engine, 'aid001').token;

let snap = null;
let seq = 0;

before(() => { snap = artifactSnapshot(); });
after(() => { artifactRestore(snap); });

/** 每次调用一套新的幂等键，避免幂等缓存把前一次的响应重放成假通过。 */
const keys = (tag) => ({ 'idempotency-key': `ds1-${tag}-${++seq}` });

/** 建一份合同（夹具）。建单本身要过档案层写矩阵 + 窗口层，任一不过就直接失败，别让它悄悄变成空断言。 */
function createContract(token, type, title, tag) {
  const r = req(engine, 'POST', '/api/flow/contracts',
    { projectId: PG, type, title }, token, undefined, keys(tag));
  assert.equal(r.status, 200, `夹具建合同失败（${type}）：${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  return r.body.data.contract;
}

/** 调 /sign（flow 老端点：整份一次性签署）。 */
function sign(token, id, body, tag) {
  return req(engine, 'POST', `/api/flow/contracts/${id}/sign`,
    { signed: true, ...(body || {}) }, token, undefined, keys(tag));
}

/** 调 /signature（v2 严路径：逐方签署登记）。 */
function signature(token, id, signerRole, tag) {
  return req(engine, 'POST', `/api/v2/contracts/${id}/signature`,
    { signerRole }, token, undefined, keys(tag));
}

const stored = (id) => engine.d.contracts.find((x) => x.id === id);
const archiveOf = (id) => (engine.d.archives || []).find((a) => a.id === id);

/* ==================================================================
 * 一、反例：应签方未到齐 → /sign 必须被拒，且不留下任何副作用
 * ================================================================== */

test('D-S1 反例：材料合同 · 业主独自 /sign → 409 SIGNERS_INCOMPLETE（缺 SUPPLIER）', () => {
  const c = createContract(tOwner, 'material_contract', 'D-S1 材料合同（业主独签）', 'm1');
  const arcsBefore = (engine.d.archives || []).length;
  const audBefore = engine.d.audit.length;

  const r = sign(tOwner, c.id, undefined, 's-m1');
  assert.equal(r.status, 409, '两方合同缺 SUPPLIER 签署时，/sign 必须 409');
  assert.equal(r.body.errCode, 'SIGNERS_INCOMPLETE');
  assert.ok(r.body.message.includes('SUPPLIER'), '错误消息须点出尚缺的角色 SUPPLIER');
  assert.ok(r.body.message.includes('/signature'), '错误消息须指向逐方签署接口 /signature');

  const s = stored(c.id);
  assert.equal(s.status, 'DRAFT', '被拒后合同必须仍是 DRAFT（不得生效）');
  assert.ok(!s.signedAt, '被拒后不得写入签署时间');
  assert.equal((engine.d.archives || []).length, arcsBefore, '被拒后不得写档案');
  assert.ok(!engine.d.audit.slice(audBefore).some((a) => a.action === 'CONTRACT_SIGN'),
    '被拒后不得留 CONTRACT_SIGN 审计（那是「已签署」的凭据）');
});

test('D-S1 反例：材料合同 · 供应商独自 /sign → 409（缺 OWNER）', () => {
  const c = createContract(tSupplier, 'material_contract', 'D-S1 材料合同（供应商独签）', 'm2');
  const r = sign(tSupplier, c.id, undefined, 's-m2');
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'SIGNERS_INCOMPLETE');
  assert.ok(r.body.message.includes('OWNER'), '错误消息须点出尚缺的 OWNER');
  assert.equal(stored(c.id).status, 'DRAFT');
});

test('D-S1 反例：劳务协议 · 业主独自 /sign → 409（缺 CONTRACTOR）', () => {
  const c = createContract(tOwner, 'labor_agreement', 'D-S1 劳务协议（业主独签）', 'l1');
  const r = sign(tOwner, c.id, undefined, 's-l1');
  assert.equal(r.status, 409, '劳务协议是两方合同，业主一人签不得生效');
  assert.equal(r.body.errCode, 'SIGNERS_INCOMPLETE');
  assert.ok(r.body.message.includes('CONTRACTOR'), '错误消息须点出尚缺的 CONTRACTOR');
  assert.equal(stored(c.id).status, 'DRAFT');
});

test('D-S1 反例：劳务协议 · 施工方独自 /sign → 409（缺 OWNER）', () => {
  const c = createContract(tContractor, 'labor_agreement', 'D-S1 劳务协议（施工方独签）', 'l2');
  const r = sign(tContractor, c.id, undefined, 's-l2');
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'SIGNERS_INCOMPLETE');
  assert.ok(r.body.message.includes('OWNER'));
  assert.equal(stored(c.id).status, 'DRAFT');
});

test('D-S1 反例：AI 资料员独自 /sign 材料合同 → 409（有写权但无应签席位，补不了签）', () => {
  // AI_DOC 在 ARCHIVE_WRITE_ROLES 里对 material_contract / labor_agreement 都是可写的，
  // 所以它过得了 flowAuth；被拦下的必须是「应签方到齐」这一层，而不是权限不够。
  const c = createContract(tAiDoc, 'material_contract', 'D-S1 材料合同（AI 独签）', 'm3');
  const r = sign(tAiDoc, c.id, undefined, 's-m3');
  assert.equal(r.status, 409, 'AI_DOC 有写权 ≠ 它是应签方，/sign 必须 409');
  assert.equal(r.body.errCode, 'SIGNERS_INCOMPLETE');
  assert.equal(stored(c.id).status, 'DRAFT', 'AI 一人签署不得让材料合同生效');
  assert.ok(!(Array.isArray(stored(c.id).signatures) && stored(c.id).signatures.length),
    '被拒的 /sign 不得往 signatures 里落任何记录');
});

/* ==================================================================
 * 二、正例：应签方到齐后 /sign 才允许（且只补「自己这一席」）
 * ================================================================== */

test('D-S1 正例：材料合同 · SUPPLIER 已登记签署后，OWNER 的 /sign 才 200 并置 SIGNED', () => {
  const c = createContract(tOwner, 'material_contract', 'D-S1 材料合同（两方到齐）', 'm4');

  // ① 对方（SUPPLIER）先走严路径登记自己那一签
  const pre = signature(tSupplier, c.id, 'SUPPLIER', 'sig-m4');
  assert.equal(pre.status, 200, JSON.stringify(pre.body).slice(0, 200));
  assert.equal(pre.body.data.allSigned, false, '只有一方登记时不得生效');
  assert.equal(stored(c.id).status, 'DRAFT');

  // ② OWNER 的 /sign 补上自己这一席 → 应签方到齐 → 生效
  const r = sign(tOwner, c.id, undefined, 's-m4');
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const s = stored(c.id);
  assert.equal(s.status, 'SIGNED');
  assert.ok(s.signedAt, '生效须带签署时间戳');
  assert.ok(r.body.data.archiveId, '生效应同步写一条 9 类档案');
  const arc = archiveOf(r.body.data.archiveId);
  assert.ok(arc && arc.type === 'material_contract' && arc.projectId === PG, '档案类型/项目须与合同一致');
  assert.equal(stored(c.id).signatures.length, 1, 'signature 记录只应有对方那一条（/sign 不伪造签名记录）');
});

test('D-S1 正例：劳务协议 · OWNER 已登记签署后，CONTRACTOR 的 /sign 才 200', () => {
  const c = createContract(tOwner, 'labor_agreement', 'D-S1 劳务协议（两方到齐）', 'l3');
  const pre = signature(tOwner, c.id, 'OWNER', 'sig-l3');
  assert.equal(pre.status, 200, JSON.stringify(pre.body).slice(0, 200));

  const r = sign(tContractor, c.id, undefined, 's-l3');
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  assert.equal(stored(c.id).status, 'SIGNED');
  assert.ok(r.body.data.archiveId, '生效应同步归档');
});

test('D-S1 不回归：project_contract 只有 OWNER 一方应签 → 一人 /sign 仍 200（屏 12 路径）', () => {
  // 「一人签即生效」对一方合同本来就是正确语义；前端屏 12（管理合同 / 平台租约）
  // 走的就是本端点，所以这条修复不能把它一起拦掉。
  const c = createContract(tOwner, 'project_contract', 'D-S1 管理合同（一方签）', 'p1');
  assert.ok(!Array.isArray(c.signatures) || c.signatures.length === 0, '夹具：一方合同起初无任何 signature 记录');

  const r = sign(tOwner, c.id, undefined, 's-p1');
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  assert.equal(stored(c.id).status, 'SIGNED');
  assert.ok(r.body.data.archiveId, '生效应同步归档');
});

/* ==================================================================
 * 三、signerName 不再接受请求体
 * ================================================================== */

test('D-S1 反例：/sign 的 signerName 不再取自请求体（填谁都不认）', () => {
  const realName = (engine.d.groupAccounts.find((a) => a.username === 'own001') || {}).name || '';
  assert.ok(realName, '夹具：own001 账号应有姓名');

  const c = createContract(tOwner, 'project_contract', 'D-S1 签署人防伪造', 'p2');
  const r = sign(tOwner, c.id, { signerName: '伪造的签署人' }, 's-p2');
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));

  const s = stored(c.id);
  assert.notEqual(s.signerName, '伪造的签署人', '请求体里的 signerName 不得被采纳');
  assert.ok(s.signerName && s.signerName.length > 0, '签署人姓名须有值（取自登录身份）');
  // 落库的是脱敏后的登录人真名（mask 只可能把中间字符打码，不可能凭空变成别的名字）
  const masked = /^\*+$/.test(s.signerName) ? true : (realName.includes(s.signerName) || s.signerName.includes(realName));
  assert.ok(masked, `signerName 须来自登录身份（${realName}），实际为 ${s.signerName}`);
});
