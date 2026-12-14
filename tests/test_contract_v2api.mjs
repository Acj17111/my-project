/**
 * tests/test_contract_v2api.mjs · v2 合同补充端点（卡住屏 19 / 35 / 36 / 38 / 39 / 47 的三条接口）
 *
 *   GET  /api/v2/contracts/{id}/readonly   只读档案视图（**GET 不是 POST**；downloadable 恒 false）
 *   POST /api/v2/contracts/{id}/signature  逐方签署登记（与 /flow/contracts/{id}/sign 不是别名）
 *   POST /api/v2/contracts/{id}/unlock     联系信息分级解锁（R2：合约生效后才可见，手机号恒脱敏）
 *
 * 覆盖：
 *   readonly  —— 有权限 200 且**逐个**文件 downloadable===false；无权 403；不存在 404；已签仍只读；
 *                审计 detail 不含金额
 *   signature —— OWNER / SUPPLIER / CONTRACTOR 三席位登记；重复同角色 409；席位不符 403；
 *                应签方到齐才 SIGNED 且**只写一条**9 类档案；未到齐不置 SIGNED
 *   unlock    —— 未签署 409；签署后 200；level 1/3 → 400；重复解锁幂等；返回手机号已脱敏
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeEngine, req, login, artifactSnapshot, artifactRestore } from './helpers_v2.mjs';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

let engine, dataDir, snap;
let tAdmin, tOwner, tSupply, tContractor, tDesign;

const OWNER_ID = 'gacct-own-001';
const SUPPLIER_ID = 'gacct-mat-001';
const CONTRACTOR_ID = 'gacct-con-001';

before(() => {
  snap = artifactSnapshot();
  ({ engine, dataDir } = makeEngine('wb_v2_ctr_'));
  tAdmin = login(engine, 'admin', ADMIN_PASSWORD);
  tOwner = login(engine, 'own001', DEMO_PASSWORD);
  tSupply = login(engine, 'mat001', DEMO_PASSWORD);
  tContractor = login(engine, 'con001', DEMO_PASSWORD);
  tDesign = login(engine, 'des001', DEMO_PASSWORD);});

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  artifactRestore(snap);
});

/* ---------------- 构造辅助 ---------------- */

function createContract(token, spec, idemKey) {
  const r = req(engine, 'POST', '/api/flow/contracts', {
    projectId: 'PG-001', type: spec.type, title: spec.title,
    amount: spec.amount === undefined ? 288000 : spec.amount,
    partyUserIds: spec.partyUserIds || [], fileIds: spec.fileIds || [],
  }, token, undefined, { 'idempotency-key': idemKey });
  assert.equal(r.status, 200, `建合同失败：${JSON.stringify(r.body).slice(0, 300)}`);
  return r.body.data.contract;
}

function uploadDoc(token, fileName, idemKey) {
  const buf = Buffer.from('合同正文占位（测试用）', 'utf8');
  const r = req(engine, 'POST', '/api/files/upload', {
    fileName, mime: 'application/pdf', size: buf.length,
    base64: buf.toString('base64'), projectId: 'PG-001', category: 'DOC',
  }, token, undefined, { 'idempotency-key': idemKey });
  assert.equal(r.status, 200, `上传失败：${JSON.stringify(r.body).slice(0, 300)}`);
  return r.body.data.item.id;
}

const readonly = (token, id) => req(engine, 'GET', `/api/v2/contracts/${id}/readonly`, undefined, token, {});
const signature = (token, id, body, idemKey) =>
  req(engine, 'POST', `/api/v2/contracts/${id}/signature`, body, token, undefined, { 'idempotency-key': idemKey });
const unlock = (token, id, body, idemKey) =>
  req(engine, 'POST', `/api/v2/contracts/${id}/unlock`, body, token, undefined, { 'idempotency-key': idemKey });

const archiveCount = (type) =>
  engine.d.archives.filter((a) => a.projectId === 'PG-001' && a.type === type).length;

/* ---------------- ① 只读档案视图 ---------------- */

test('readonly：有权限 200，files 逐个 downloadable===false，canSign 恒 false', () => {
  const fileId = uploadDoc(tOwner, '材料合同正文.pdf', 'ro-up-1');
  const c = createContract(tOwner, {
    type: 'material_contract', title: '屏36 材料合同档案', amount: 288000,
    partyUserIds: [OWNER_ID, SUPPLIER_ID], fileIds: [fileId],
  }, 'ro-ctr-1');

  const r = readonly(tOwner, c.id);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const data = r.body.data;

  // 合同投影：类型中文名、当事方姓名（不是 userId）
  assert.equal(data.contract.id, c.id);
  assert.equal(data.contract.type, 'material_contract');
  assert.equal(data.contract.typeLabel, '材料合同');
  assert.deepEqual(data.contract.partyNames.sort(), ['业主 001', '材料供应 001'].sort());
  assert.equal(data.contract.status, 'DRAFT');

  // 文件：**逐个**断言，不能只查顶层
  assert.equal(data.files.length, 1, '上传人本人应能看到该附件');
  for (const f of data.files) {
    assert.equal(f.downloadable, false, '只读档案禁止下载：downloadable 必须逐个为 false');
    assert.equal(f.viewable, true);
    assert.equal(f.id, fileId);
    assert.ok(f.fileName.endsWith('.pdf'));
    assert.ok(f.mime && f.size > 0);
    assert.ok(!('diskKey' in f) && !('filePath' in f), '磁盘键绝不下发');
  }
  assert.equal(data.readonlyNotice, '只读档案：禁止下载、转发、截图');
  assert.equal(data.canSign, false, '只读视图恒为 false，签签署走屏 35/38');

  // 对照：同一附件走 /api/files/{id} 是 downloadable:true —— 两条通道用途不同，不可混用
  const viaFiles = req(engine, 'GET', `/api/files/${fileId}`, undefined, tOwner, {});
  assert.equal(viaFiles.status, 200);
  assert.equal(viaFiles.body.data.item.downloadable, true);

  // 审计只记 contractId，不记金额
  const aud = engine.d.audit.filter((a) => a.action === 'CONTRACT_READONLY_VIEW').pop();
  assert.ok(aud, '只读查看必须留痕');
  assert.ok(String(aud.detail).includes(c.id));
  assert.ok(!String(aud.detail).includes('288000'), '审计 detail 不得记录金额');
});

test('readonly：无权读该类 403；不存在 404；方法写错 405', () => {
  const c = createContract(tOwner, { type: 'material_contract', title: '屏36 越权用例' }, 'ro-ctr-2');

  // 设计对 material_contract 的 54 格读矩阵为「无」→ 403
  const denied = readonly(tDesign, c.id);
  assert.equal(denied.status, 403);
  assert.equal(denied.body.errCode, 'PERMISSION_DENIED');

  const missing = readonly(tOwner, 'ctr-999');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.errCode, 'CONTRACT_NOT_FOUND');

  // 48 屏 data-api 把 readonly 写成了 POST：显式 405 而不是静默 404
  const wrongMethod = req(engine, 'POST', `/api/v2/contracts/${c.id}/readonly`, {}, tOwner, undefined, { 'idempotency-key': 'ro-post-1' });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.body.errCode, 'METHOD_NOT_ALLOWED');
});

test('readonly：合同已签署后同样是只读视图（可读但不可下载、不可签）', () => {
  const fileId = uploadDoc(tOwner, '已签材料合同.pdf', 'ro-up-2');
  const c = createContract(tOwner, {
    type: 'material_contract', title: '屏47 已签文档', fileIds: [fileId], partyUserIds: [OWNER_ID, SUPPLIER_ID],
  }, 'ro-ctr-3');

  // D-S1：material_contract 是两方合同（OWNER + SUPPLIER）。/sign 只补「调用者本人席位」
  // 这一签，所以必须先有对方（SUPPLIER）经 /signature 登记的签署记录，OWNER 的 /sign 才成立。
  const presup = signature(tSupply, c.id, { signerRole: 'SUPPLIER' }, 'ro-sig-1');
  assert.equal(presup.status, 200, JSON.stringify(presup.body).slice(0, 200));
  // 注：signerName 自 D-S1 起不再从请求体取（一律用登录身份 ctx.p.name），传了也只会被忽略。
  const signed = req(engine, 'POST', `/api/flow/contracts/${c.id}/sign`, { signed: true, signerName: '陈屿' }, tOwner, undefined, { 'idempotency-key': 'ro-sign-1' });
  assert.equal(signed.status, 200, JSON.stringify(signed.body).slice(0, 200));

  const r = readonly(tOwner, c.id);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.contract.status, 'SIGNED');
  assert.ok(r.body.data.contract.signedAt, '已签合同须带签署时间');
  assert.equal(r.body.data.canSign, false);
  assert.equal(r.body.data.files.length, 1);
  for (const f of r.body.data.files) assert.equal(f.downloadable, false, '签署后仍禁止下载');

  // 供应商可读 material_contract → 必须能看到合同正文的**元信息**（不是空列表）。
  // 原先 readonly 套了 fileVisible，规则是「refType 为空时只有上传者与 ADMIN 可见」，
  // 导致供应商打开自己签的合同看到空文件列表 —— 屏 36/39「合同档案只读」直接瘫掉。
  // 合同附件的可见性由「能否读这份合同」决定（上面 authorizeV2 已判），不由「谁上传的」决定。
  // 只给元信息、不给 diskKey、downloadable 恒 false，所以放宽不会泄露内容。
  const bySupplier = readonly(tSupply, c.id);
  assert.equal(bySupplier.status, 200);
  assert.equal(bySupplier.body.data.files.length, 1, '合同当事方应看得到正文元信息');
  assert.equal(bySupplier.body.data.files[0].downloadable, false, '但依然不可下载');
  assert.equal(Object.prototype.hasOwnProperty.call(bySupplier.body.data.files[0], 'diskKey'), false,
    '元信息里绝不能出现 diskKey（那等于给了取文件的钥匙）');
});

/* ---------------- ② 逐方签署登记 ---------------- */

test('signature：OWNER + SUPPLIER 逐方登记，到齐才 SIGNED，且只写一条 9 类档案', () => {
  const c = createContract(tOwner, {
    type: 'material_contract', title: '屏35 AI 拟稿与签署', partyUserIds: [OWNER_ID, SUPPLIER_ID],
  }, 'sig-ctr-1');

  const before = archiveCount('material_contract');

  const ownerSig = signature(tOwner, c.id, { signerRole: 'OWNER', signerName: '陈屿' }, 'sig-1');
  assert.equal(ownerSig.status, 200, JSON.stringify(ownerSig.body).slice(0, 300));
  assert.equal(ownerSig.body.data.allSigned, false, '仅一方签署不算完成');
  assert.equal(ownerSig.body.data.contract.status, 'DRAFT');
  assert.equal(ownerSig.body.data.signatures.length, 1);
  const s0 = ownerSig.body.data.signatures[0];
  assert.equal(s0.signerRole, 'OWNER');
  assert.equal(s0.signerUserId, OWNER_ID);
  assert.equal(s0.signerName, '陈屿');
  assert.equal(s0.signatureFileId, null);
  assert.ok(s0.signedAt, '每方各自留时间戳');
  assert.deepEqual([...ownerSig.body.data.requiredSignRoles].sort(), ['OWNER', 'SUPPLIER']);

  const supplierSig = signature(tSupply, c.id, { signerRole: 'SUPPLIER' }, 'sig-2');
  assert.equal(supplierSig.status, 200, JSON.stringify(supplierSig.body).slice(0, 300));
  assert.equal(supplierSig.body.data.allSigned, true);
  assert.equal(supplierSig.body.data.contract.status, 'SIGNED');
  assert.ok(supplierSig.body.data.contract.signedAt);
  assert.equal(supplierSig.body.data.signatures.length, 2, '两方各留一条，不合并');
  assert.deepEqual(supplierSig.body.data.signatures.map((s) => s.signerRole), ['OWNER', 'SUPPLIER']);

  // 只写一条档案（不是两方各写一条）
  const after = archiveCount('material_contract');
  assert.equal(after - before, 1, `一份合同只对应一条库存档案，实际增加 ${after - before} 条`);
  assert.ok(supplierSig.body.data.archiveId, '应签方到齐后同步写档案');

  // 已签完再登记 → 409 CONTRACT_ALREADY_SIGNED（不是 400/500）
  const afterSigned = signature(tSupply, c.id, { signerRole: 'SUPPLIER' }, 'sig-3');
  assert.equal(afterSigned.status, 409);
  assert.equal(afterSigned.body.errCode, 'CONTRACT_ALREADY_SIGNED');
});

test('signature：同一 signerRole 重复登记 409 SIGNATURE_DUPLICATED（幂等，不静默覆盖）', () => {
  const c = createContract(tOwner, { type: 'material_contract', title: '屏35 重复签署', partyUserIds: [OWNER_ID, SUPPLIER_ID] }, 'sig-ctr-2');

  assert.equal(signature(tOwner, c.id, { signerRole: 'OWNER' }, 'dup-1').status, 200);
  const first = engine.d.contracts.find((x) => x.id === c.id).signatures[0];

  const dup = signature(tOwner, c.id, { signerRole: 'OWNER', signerName: '改名尝试' }, 'dup-2');
  assert.equal(dup.status, 409);
  assert.equal(dup.body.errCode, 'SIGNATURE_DUPLICATED');

  const stored = engine.d.contracts.find((x) => x.id === c.id).signatures;
  assert.equal(stored.length, 1, '重复登记不得追加第二条');
  assert.equal(stored[0].signerName, first.signerName, '既有签署记录不得被覆盖');
  assert.equal(stored[0].signedAt, first.signedAt);
});

test('signature：席位不符 403；无权读该类档案的角色 403；非法 signerRole 400', () => {
  const c = createContract(tOwner, { type: 'material_contract', title: '屏35 越权签署', partyUserIds: [OWNER_ID, SUPPLIER_ID] }, 'sig-ctr-3');

  // 供应商账号冒签 OWNER 席位（角色必须与真实席位一致）
  const spoof = signature(tSupply, c.id, { signerRole: 'OWNER' }, 'spoof-1');
  assert.equal(spoof.status, 403);
  assert.equal(spoof.body.errCode, 'PERMISSION_DENIED');
  assert.equal(engine.d.contracts.find((x) => x.id === c.id).signatures, undefined, '被拒不得落任何签署记录');

  // 设计对 material_contract 无写权限 → 403
  const designDenied = signature(tDesign, c.id, { signerRole: 'OWNER' }, 'design-1');
  assert.equal(designDenied.status, 403);
  assert.equal(designDenied.body.errCode, 'PERMISSION_DENIED');

  const badRole = signature(tOwner, c.id, { signerRole: 'LAWYER' }, 'bad-1');
  assert.equal(badRole.status, 400);
  assert.equal(badRole.body.errCode, 'INVALID_SIGNER_ROLE');
});

test('signature：劳务协议为 OWNER + CONTRACTOR 双方；ADMIN 可代为签署任意席位', () => {
  const c = createContract(tOwner, { type: 'labor_agreement', title: '屏38 劳务协议签署', partyUserIds: [OWNER_ID, CONTRACTOR_ID] }, 'sig-ctr-4');

  const byContractor = signature(tContractor, c.id, { signerRole: 'CONTRACTOR', signerName: '施工劳务员 001' }, 'lab-1');
  assert.equal(byContractor.status, 200, JSON.stringify(byContractor.body).slice(0, 300));
  assert.deepEqual([...byContractor.body.data.requiredSignRoles].sort(), ['CONTRACTOR', 'OWNER']);
  assert.equal(byContractor.body.data.allSigned, false);

  const byOwner = signature(tOwner, c.id, { signerRole: 'OWNER' }, 'lab-2');
  assert.equal(byOwner.status, 200);
  assert.equal(byOwner.body.data.allSigned, true);
  assert.equal(byOwner.body.data.contract.status, 'SIGNED');

  // ADMIN 代为签署：signerRole 可为任意（席位一致性检查对 ADMIN 豁免）
  // 注：/api/flow/contracts 建单本身要求「本组指定成员」，ADMIN 建单会 403 NOT_GROUP_MEMBER
  //     （既有口径，不属本次改动范围），故这里由业主建单、ADMIN 代签。
  const c2 = createContract(tOwner, { type: 'labor_agreement', title: '屏38 ADMIN 代签', partyUserIds: [OWNER_ID, CONTRACTOR_ID] }, 'sig-ctr-5');
  const adminSig = signature(tAdmin, c2.id, { signerRole: 'CONTRACTOR' }, 'lab-3');
  assert.equal(adminSig.status, 200);
  assert.equal(adminSig.body.data.signatures[0].signerUserId, 'usr-admin');
});

/* ---------------- ③ 联系信息分级解锁 ---------------- */

test('unlock：未签署 409 CONTRACT_NOT_EFFECTIVE；签署后 200 且手机号脱敏', () => {
  // 把两方手机号改成真实 11 位，才能验证「脱敏确实发生在输出路径上」
  engine.d.groupAccounts.find((a) => a.id === OWNER_ID).phone = '13900002222';
  engine.d.groupAccounts.find((a) => a.id === SUPPLIER_ID).phone = '13800001234';

  const c = createContract(tOwner, { type: 'material_contract', title: '屏19 分级解锁', partyUserIds: [OWNER_ID, SUPPLIER_ID] }, 'ulk-ctr-1');

  const early = unlock(tOwner, c.id, { level: 2 }, 'ulk-1');
  assert.equal(early.status, 409);
  assert.equal(early.body.errCode, 'CONTRACT_NOT_EFFECTIVE', '「合约生效后可见」= 未签署不可解锁');
  assert.equal(engine.d.contracts.find((x) => x.id === c.id).unlockedLevels, undefined, '被拒不得留解锁记录');

  signature(tOwner, c.id, { signerRole: 'OWNER' }, 'ulk-sig-1');
  const signed = signature(tSupply, c.id, { signerRole: 'SUPPLIER' }, 'ulk-sig-2');
  assert.equal(signed.body.data.allSigned, true);

  const r = unlock(tOwner, c.id, { level: 2 }, 'ulk-2');
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const data = r.body.data;
  assert.equal(data.level, 2);
  assert.equal(data.contract.status, 'SIGNED');
  assert.equal(data.contacts.length, 2);
  assert.deepEqual(data.contacts.map((x) => x.role), ['OWNER', 'SUPPLIER']);
  assert.deepEqual(data.contacts.map((x) => x.name), ['业主 001', '材料供应 001']);

  // 手机号必须是脱敏的：逐个断言格式，且整段响应里不存在完整 11 位号码
  assert.equal(data.contacts[0].phoneMasked, '139****2222');
  assert.equal(data.contacts[1].phoneMasked, '138****1234');
  for (const ct of data.contacts) {
    assert.match(ct.phoneMasked, /^1\d{2}\*{4}\d{4}$/, '手机号必须中间四位打码');
    assert.equal(ct.phone, undefined, '不得同时下发未脱敏 phone 字段');
  }
  assert.ok(!/1[3-9]\d{9}/.test(JSON.stringify(data)), '响应体内不得出现完整 11 位手机号');

  // 解锁记录：level 2 + 操作人
  const stored = engine.d.contracts.find((x) => x.id === c.id).unlockedLevels;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].level, 2);
  assert.equal(stored[0].by, OWNER_ID);
  assert.ok(stored[0].at);
});

test('unlock：level 1 / 3 → 400 INVALID_LEVEL；重复解锁幂等；设计监理 403', () => {
  const c = createContract(tOwner, { type: 'material_contract', title: '屏19 级次校验', partyUserIds: [OWNER_ID, SUPPLIER_ID] }, 'ulk-ctr-2');
  signature(tOwner, c.id, { signerRole: 'OWNER' }, 'ulk-lv-1');
  signature(tSupply, c.id, { signerRole: 'SUPPLIER' }, 'ulk-lv-2');

  for (const level of [1, 3]) {
    const r = unlock(tOwner, c.id, { level }, `ulk-bad-${level}`);
    assert.equal(r.status, 400, `level=${level} 必须被拒`);
    assert.equal(r.body.errCode, 'INVALID_LEVEL');
  }
  // 无 level 字段等价于非法级次
  const noLevel = unlock(tOwner, c.id, {}, 'ulk-bad-none');
  assert.equal(noLevel.status, 400);
  assert.equal(noLevel.body.errCode, 'INVALID_LEVEL');

  assert.equal(unlock(tOwner, c.id, { level: 2 }, 'ulk-idem-1').status, 200);
  const again = unlock(tOwner, c.id, { level: 2 }, 'ulk-idem-2');
  assert.equal(again.status, 200, '重复解锁应幂等成功');
  assert.equal(again.body.data.contacts.length, 2);
  assert.equal(
    engine.d.contracts.find((x) => x.id === c.id).unlockedLevels.length, 1,
    '重复解锁不得重复写 unlockedLevels',
  );

  // R1：设计 / 监理对 material_contract 无读权限 → 连解锁入口都进不去
  for (const t of [tDesign]) {
    const denied = unlock(t, c.id, { level: 2 }, `ulk-deny-${t.slice(0, 6)}`);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.errCode, 'PERMISSION_DENIED');
  }

  const missing = unlock(tOwner, 'ctr-404', { level: 2 }, 'ulk-404');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.errCode, 'CONTRACT_NOT_FOUND');
});
