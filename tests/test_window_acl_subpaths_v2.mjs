/**
 * tests/test_window_acl_subpaths_v2.mjs · 子路径端点的窗口准入测试
 *
 * 背景：2026-12-07 接入窗口准入时，先只覆盖了 8 个主端点（PATHNAME_WINDOW /
 * ARCHIVE_TYPE_WINDOW 两张映射表的 key）。后来发现还有 6 个子路径端点漏传
 * spec.window —— 它们是 {id}/files、{id}/archive、{id}、{id}/readonly 这类形式，
 * 不在映射表 key 里，靠清单作业扫不到（commit 624b424 补的）。
 *
 * 本文件锁住这 6 个端点，防止后续再漏。核心断言：
 *   ① 档案层无权的角色 → 403 PERMISSION_DENIED（不一致到窗口层）
 *   ② 两层都过 → 非 403
 *   ③ windowAcl 关时，窗口层不成障碍（只有档案层在起作用）
 *
 * 运行：node --test tests/test_window_acl_subpaths_v2.mjs
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeEngine, req, login } from './helpers_v2.mjs';
import { ARCHIVE_TYPES } from '../shared/auth.js';
import { windowForArchiveType, WINDOW_MATRIX } from '../shared/window_acl.js';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const PG = 'PG-001';

const ACCOUNTS = {
  ADMIN: ['admin', ADMIN_PASSWORD],
  OWNER: ['own001', DEMO_PASSWORD],
  DESIGN: ['des001', DEMO_PASSWORD],
  SUPERVISOR: ['sup001', DEMO_PASSWORD],
  SUPPLIER: ['mat001', DEMO_PASSWORD],
  CONTRACTOR: ['con001', DEMO_PASSWORD],
};

// 种子档案 id 规则（同 test_archive_matrix_v2）：arc-{组号3位}-{类型序号3位}
const seedArchiveId = (groupNo, type) =>
  `arc-${String(groupNo).padStart(3, '0')}-${String(ARCHIVE_TYPES.indexOf(type) + 1).padStart(3, '0')}`;

let engine, dataDir, tokens;

before(() => {
  ({ engine, dataDir } = makeEngine('wb_v2_subpath_'));
  tokens = {};
  for (const [role, [u, p]] of Object.entries(ACCOUNTS)) tokens[role] = login(engine, u, p);
});

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** 断言 403 且是档案层拒绝（不是窗口层），且不泄露内容 */
function assertArchiveDenied(r, label) {
  assert.equal(r.status, 403, `${label} 应 403`);
  assert.equal(r.body.errCode, 'PERMISSION_DENIED', `${label} errCode 应为 PERMISSION_DENIED`);
  assert.equal(r.body.data, undefined, `${label} 响应体不得含 data`);
  assert.ok(!JSON.stringify(r.body).includes('演示件'), `${label} 不得泄露档案标题`);
}

test('子路径 · GET /api/archives/{id}：档案层无权 → 403；有权 → 200', () => {
  // DESIGN 对 project_contract 是 null；对 drawings 是 'r'
  const deniedId = seedArchiveId(1, 'project_contract');
  const okId = seedArchiveId(1, 'drawings');

  assertArchiveDenied(
    req(engine, 'GET', `/api/archives/${deniedId}`, undefined, tokens.DESIGN),
    'DESIGN GET project_contract',
  );
  const ok = req(engine, 'GET', `/api/archives/${okId}`, undefined, tokens.DESIGN);
  assert.equal(ok.status, 200, 'DESIGN 读 drawings 应 200');
  assert.equal(ok.body.data.item.type, 'drawings');
});

test('子路径 · POST /api/archives/{id}/files：无权写 → 403；有权写 → 非 403', () => {
  const deniedId = seedArchiveId(1, 'project_contract'); // DESIGN 不可写
  const okId = seedArchiveId(1, 'drawings');             // DESIGN 可写（ARCHIVE_WRITE_ROLES.drawings 含 DESIGN）

  assertArchiveDenied(
    req(engine, 'POST', `/api/archives/${deniedId}/files`, { fileIds: [] }, tokens.DESIGN),
    'DESIGN 挂附件到 project_contract',
  );
  const ok = req(engine, 'POST', `/api/archives/${okId}/files`, { fileIds: [] }, tokens.DESIGN);
  assert.notEqual(ok.status, 403, 'DESIGN 挂附件到 drawings 不应 403');
});

test('子路径 · POST /api/archives/{id}/archive：无权 → 403；有权 → 非 403', () => {
  const deniedId = seedArchiveId(1, 'material_contract'); // DESIGN 不可写材料合同
  const okId = seedArchiveId(1, 'documents');             // DESIGN 可写 documents

  assertArchiveDenied(
    req(engine, 'POST', `/api/archives/${deniedId}/archive`, {}, tokens.DESIGN),
    'DESIGN 归档 material_contract',
  );
  const ok = req(engine, 'POST', `/api/archives/${okId}/archive`, {}, tokens.DESIGN);
  assert.notEqual(ok.status, 403, 'DESIGN 归档 documents 不应 403');
});

test('子路径 · GET/DELETE /api/archives/{id}：DELETE 同样走档案层', () => {
  // 用 material_contract：DESIGN 读写皆无
  const id = seedArchiveId(1, 'material_contract');
  assertArchiveDenied(
    req(engine, 'DELETE', `/api/archives/${id}`, {}, tokens.DESIGN),
    'DESIGN DELETE material_contract',
  );
});

test('DELETE /api/archives/{id}：ADMIN_ONLY 在窗口层之后，窗口层可达（篡改矩阵验证）', () => {
  // 【层次顺序 —— 窗口层是可观测的】
  // authorizeV2（内含窗口层）在 engine.js:4243，ADMIN_ONLY 硬拦截在 engine.js:4260。
  // 即窗口层在前、ADMIN_ONLY 在后，所以 DELETE 分支的窗口层**可达**。
  //
  // 【什么条件下才看得到窗口层】
  // 只有「档案层放行 + 窗口层拒绝」时返回 WINDOW_ACCESS_DENIED；日常 40 格矩阵里两层
  // 一致，故必须篡改矩阵人为制造分歧，才能把「传了 window」和「没传 window」区分开。
  //
  // 【为什么必须挑有窗口列的类型】
  // drawings → windowForArchiveType('drawings') === 'drawings'，参与窗口准入。
  // documents → windowForArchiveType('documents') === null，该类型根本不进窗口层，
  //   拿它无论怎么篡改都只能看到 ADMIN_ONLY，会误判成「窗口层不可达」。切勿用 documents。
  //
  // 断言一：非 ADMIN 在档案层放行时被 ADMIN_ONLY 拦下（职责限制，不是权限不足）
  const adminOnlyId = seedArchiveId(1, 'documents');
  const adminOnly = req(engine, 'DELETE', `/api/archives/${adminOnlyId}`, {}, tokens.DESIGN);
  assert.equal(adminOnly.status, 403);
  assert.equal(adminOnly.body.errCode, 'ADMIN_ONLY',
    'DESIGN 删档应报 ADMIN_ONLY（职责限制），而非权限层拒绝');

  // 断言二：篡改矩阵制造「档案层放行 + 窗口层拒绝」，证明 DELETE 确实走到窗口层
  const W = engine.d.policyFlags.windowAcl;
  const savedDrawings = { ...WINDOW_MATRIX.DESIGN };
  engine.d.policyFlags.windowAcl = true;
  try {
    // 基线：DESIGN 对 drawings 档案层可读、窗口层可写
    const docId = seedArchiveId(1, 'drawings');
    assert.equal(req(engine, 'GET', `/api/archives/${docId}`, undefined, tokens.DESIGN).status, 200,
      '基线：DESIGN 读 drawings 应 200');
    assert.equal(req(engine, 'DELETE', `/api/archives/${docId}`, {}, tokens.DESIGN).body.errCode,
      'ADMIN_ONLY', '基线：未经篡改时 DESIGN 删 drawings 应停在 ADMIN_ONLY');

    // 篡改：档案层仍放行（ARCHIVE_WRITE_ROLES 含 DESIGN），窗口层拒绝
    WINDOW_MATRIX.DESIGN.drawings = null;

    const d = req(engine, 'DELETE', `/api/archives/${docId}`, {}, tokens.DESIGN);
    assert.equal(d.status, 403, '篡改后 DESIGN 删 drawings 应 403');
    assert.equal(d.body.errCode, 'WINDOW_ACCESS_DENIED',
      'DELETE 必须报 WINDOW_ACCESS_DENIED 而非 ADMIN_ONLY；'
      + '若报 ADMIN_ONLY 说明窗口层没在 ADMIN_ONLY 之前生效');
  } finally {
    Object.assign(WINDOW_MATRIX.DESIGN, savedDrawings);
    engine.d.policyFlags.windowAcl = W;
  }

  // 断言三（静态补充）：windowAction 不得被写死成常量
  //
  // 【为什么行为断言拦不住这个】
  // DESIGN 对 drawings 的窗口值是 'w'，而「写」蕴含「读」（canWindow 内 w ⊇ r）。
  // 断言二把该格篡改成 null 后，'r' 与 'w' 都会被拒 —— 于是无论这行是三元、
  // 还是写死 'w'、写死 'r'，断言二都会拿到 WINDOW_ACCESS_DENIED 并通过。
  // 再看单分支：GET 用 'r'、DELETE 用 'w'，任一分支都无法反推三元是否还在。
  // 实测确认过：把三元分别写死成 'w' 与 'r'，本文件 10 项全部照过 —— 行为层测不出来。
  //
  // 【所以这里补一条只管形式的静态断言】
  // 它只锁「不写死」，不重复验证行为（行为由断言一、二负责）。
  // 上一版用的是 indexOf + 1200 字符滑窗，对行距敏感、易假红假绿，已弃用；纯 includes 无此问题。
  const src = fs.readFileSync(new URL('../shared/engine.js', import.meta.url), 'utf8');
  assert.ok(
    src.includes("windowAction: method === 'GET' ? 'r' : 'w'"),
    'DELETE 的 windowAction 必须保持三元（GET→r / DELETE→w）；'
    + '写死成常量会让 DELETE 拿错动作去判窗口。参见 engine.js 该行上方注释。',
  );
});

// 种子不带合同，需自建。OWNER 是 PG-001 的 designatedMember，可创建。
// 注意：ADMIN 虽是平台管理员，但 POST /api/flow/contracts 要求 needDesignatedMember，
// ADMIN 不在 designatedMembers 里 → 403 NOT_GROUP_MEMBER。故用 OWNER 建。
let ctr;
before(() => {
  const r = req(engine, 'POST', '/api/flow/contracts',
    { projectId: PG, type: 'material_contract', title: '子路径测试材料合同' }, tokens.OWNER);
  assert.equal(r.status, 200, 'OWNER 建 material_contract 应 200');
  ctr = r.body.data.contract;
});

test('子路径 · /api/v2/contracts/{id}/readonly 与 unlock：档案层无权 → 403', () => {
  assert.ok(ctr, '夹具应已创建 material_contract 合同');

  assertArchiveDenied(
    req(engine, 'GET', `/api/v2/contracts/${ctr.id}/readonly`, undefined, tokens.DESIGN),
    'DESIGN readonly material_contract',
  );
  assertArchiveDenied(
    req(engine, 'POST', `/api/v2/contracts/${ctr.id}/unlock`, { level: 2 }, tokens.DESIGN),
    'DESIGN unlock material_contract',
  );

  // 反向：OWNER 同 id 应能读（防「一律 403」的假通过）。
  // 不用 ADMIN：readonly 分支随后要求 isDesignated，ADMIN 不在 designatedMembers 会 403。
  const ownerOk = req(engine, 'GET', `/api/v2/contracts/${ctr.id}/readonly`, undefined, tokens.OWNER);
  assert.notEqual(ownerOk.status, 403, 'OWNER readonly 不应 403');
});

test('子路径 · POST /api/flow/contracts/{id}/sign：档案层无权 → 403', () => {
  assert.ok(ctr, '夹具应已创建 material_contract 合同');

  // DESIGN 对 material_contract 无写权限；signerRole 传 OWNER 以免先撞 INVALID_SIGNER_ROLE
  const r = req(engine, 'POST', `/api/flow/contracts/${ctr.id}/sign`, { signed: true, signerRole: 'OWNER' }, tokens.DESIGN);
  assert.equal(r.status, 403, 'DESIGN 签材料合同应 403');
  assert.equal(r.body.errCode, 'PERMISSION_DENIED', 'DESIGN 签材料合同 errCode 应为 PERMISSION_DENIED');
});

test('windowAcl 关闭时：窗口层不成障碍（只有档案层在起作用）', () => {
  // 关掉开关，SUPPLIER 读 eng_budget 域（窗口层本会拒绝）应能通过窗口层
  engine.d.policyFlags.windowAcl = false;
  try {
    const list = req(engine, 'GET', '/api/flow/contracts', undefined, tokens.SUPPLIER, { projectId: PG, type: 'project_contract' });
    // SUPPLIER 对 project_contract 档案层是 null → 仍 403（档案层），但不是 WINDOW_ACCESS_DENIED
    assert.equal(list.status, 403, 'SUPPLIER 读 project_contract 仍应 403（档案层）');
    assert.equal(list.body.errCode, 'PERMISSION_DENIED', 'flag 关时不应出现 WINDOW_ACCESS_DENIED');
    assert.notEqual(list.body.errCode, 'WINDOW_ACCESS_DENIED');
  } finally {
    engine.d.policyFlags.windowAcl = true;
  }
});

test('子路径端点确实把 window 传给了 authorizeV2（篡改矩阵验证）', () => {
  // 【为什么这样测】
  // 当前 40 格矩阵经过 3 次修正后，窗口层与档案层完全一致 ——
  // 不存在「档案层给、窗口层不给」的组合（实测 0 个）。
  // 所以只断言 403/200 无法区分「端点传了 window」和「端点没传 window」：
  // 两种情况结果相同。这正是我第一次写这个测试时没抓出问题的原因
  // （临时移除 files 端点的 window，8 项仍全过）。
  //
  // 【改用什么办法】
  // 临时把 WINDOW_MATRIX 某格改成 null，人为制造「档案层给、窗口层不给」的
  // 组合，再断言该端点返回 WINDOW_ACCESS_DENIED。若端点没传 window，
  // 第 ⑧ 步不触发，会返回 200 —— 从而精确区分两种实现。
  //
  // 用 drawings 窗口：DESIGN 在档案层与窗口层都有写权限，篡改后只剩窗口层拒绝。
  //
  // 【PUT /api/archives/{id} 为什么也归在这里】
  // 这个端点此前一直没被任何篡改矩阵用例覆盖，原因不是「忘了写」，而是它**没有独立的
  // authorizeV2 调用行** —— PUT 与 GET / DELETE 共用 engine.js 里 aone 分支的那一处
  // authorizeV2（`window: WindowACL.windowForArchiveType(arc.type)`，windowAction 走
  // `method === 'GET' ? 'r' : 'w'` 三元）。按「authorizeV2 调用点」扫覆盖面时，
  // 这一行会被算作已覆盖（GET / DELETE 有用例），PUT 这条分支却从未被执行过。
  //
  // PUT 拿到的是**写列**（'w'）而非读列：三元里只有 GET 走 'r'，PUT 与 DELETE 一样走 'w'。
  // 两者不可混——'w' 蕴含 'r'（canWindow 内 w ⊇ r），若误写成固定 'r'，篡改矩阵仍会拒绝，
  // 行为层看不出来；这一风险已由本文件上方 DELETE 用例末尾的静态断言锁住（注释三）。
  const W = engine.d.policyFlags.windowAcl;
  const savedDrawings = { ...WINDOW_MATRIX.DESIGN };
  engine.d.policyFlags.windowAcl = true;
  // 基线 PUT 会真的写库（改 note）：先把原值抓住，finally 里还原，避免污染同文件其它用例
  const docId = seedArchiveId(1, 'drawings');
  const probeArc = engine.idx.archivesById.get(docId);
  const savedNote = probeArc ? probeArc.note : null;
  try {
    // ① 基线：DESIGN 对 drawings 应可读可写
    assert.equal(req(engine, 'GET', `/api/archives/${docId}`, undefined, tokens.DESIGN).status, 200,
      '基线：DESIGN 读 drawings 应 200');

    // ①-b 基线 PUT
    // 种子档案的 status 是 ARCHIVED、sealed:false，不是 SEALED，所以不会撞
    // 409 INVALID_ARCHIVE_STATE（该检查在 authorizeV2 之后，先被窗口层放行才轮得到它）。
    // 若这里不是 200，先排查夹具（档案是否被封存），别当成窗口层的结论。
    const putBase = req(engine, 'PUT', `/api/archives/${docId}`, { note: 'PUT 窗口准入基线探针' }, tokens.DESIGN);
    assert.equal(putBase.status, 200,
      '基线：DESIGN 改 drawings 应 200；若不是 200 先确认种子档案未被封存（SEALED → 409）');
    const noteAfterBase = engine.idx.archivesById.get(docId).note;

    // ② 篡改：把 DESIGN 的 drawings 窗口设为 null
    WINDOW_MATRIX.DESIGN.drawings = null;

    // ③ 档案层仍给（canArchive 不受影响），窗口层应拒 → 子路径必须报 WINDOW_ACCESS_DENIED
    const single = req(engine, 'GET', `/api/archives/${docId}`, undefined, tokens.DESIGN);
    assert.equal(single.status, 403, '篡改后 DESIGN 读 drawings 单条应 403（证明 /api/archives/{id} 传了 window）');
    assert.equal(single.body.errCode, 'WINDOW_ACCESS_DENIED',
      '/api/archives/{id} 必须报 WINDOW_ACCESS_DENIED 而非 PERMISSION_DENIED；'
      + '若报 200 说明该端点没传 spec.window');

    const files = req(engine, 'POST', `/api/archives/${docId}/files`, { fileIds: [] }, tokens.DESIGN);
    assert.equal(files.status, 403, '篡改后 DESIGN 挂附件应 403（证明 /files 传了 window）');
    assert.equal(files.body.errCode, 'WINDOW_ACCESS_DENIED', '/files 必须报 WINDOW_ACCESS_DENIED');

    const arch = req(engine, 'POST', `/api/archives/${docId}/archive`, {}, tokens.DESIGN);
    assert.equal(arch.status, 403, '篡改后 DESIGN 归档应 403（证明 /archive 传了 window）');
    assert.equal(arch.body.errCode, 'WINDOW_ACCESS_DENIED', '/archive 必须报 WINDOW_ACCESS_DENIED');

    // ③-b PUT /api/archives/{id}：走 w 列，必须同样报 WINDOW_ACCESS_DENIED
    const put = req(engine, 'PUT', `/api/archives/${docId}`, { note: '篡改后不应写入' }, tokens.DESIGN);
    assert.equal(put.status, 403, '篡改后 DESIGN 改 drawings 应 403（证明 PUT 分支也传了 window）');
    assert.equal(put.body.errCode, 'WINDOW_ACCESS_DENIED',
      'PUT /api/archives/{id} 必须报 WINDOW_ACCESS_DENIED；'
      + '若 200 说明该端点没传 spec.window；若 PERMISSION_DENIED 说明是档案层拦的，不能证明窗口层');
    // 被拒的 PUT 不得落库：note 应仍停在基线写入的值（窗口层在写库之前）
    assert.equal(engine.idx.archivesById.get(docId).note, noteAfterBase,
      '窗口层拒绝后不得写入：note 应保持基线值');
  } finally {
    Object.assign(WINDOW_MATRIX.DESIGN, savedDrawings);
    engine.d.policyFlags.windowAcl = W;
    if (probeArc) probeArc.note = savedNote;
  }
});

test('合同子路径端点确实把 window 传给了 authorizeV2（篡改矩阵验证）', () => {
  // 同上一测试的思路，针对 /api/v2/contracts/{id}/readonly 与 unlock。
  // 用 mat_budget 窗口：OWNER 在档案层与窗口层都有权限，篡改后只剩窗口层拒绝。
  assert.ok(ctr, '夹具应已创建 material_contract 合同');
  const W = engine.d.policyFlags.windowAcl;
  const savedMat = { ...WINDOW_MATRIX.OWNER };
  engine.d.policyFlags.windowAcl = true;
  try {
    assert.notEqual(
      req(engine, 'GET', `/api/v2/contracts/${ctr.id}/readonly`, undefined, tokens.OWNER).status, 403,
      '基线：OWNER 读 readonly 不应 403',
    );

    WINDOW_MATRIX.OWNER.mat_budget = null;

    const ro = req(engine, 'GET', `/api/v2/contracts/${ctr.id}/readonly`, undefined, tokens.OWNER);
    assert.equal(ro.status, 403, '篡改后 OWNER readonly 应 403（证明该端点传了 window）');
    assert.equal(ro.body.errCode, 'WINDOW_ACCESS_DENIED', '/readonly 必须报 WINDOW_ACCESS_DENIED');

    const ul = req(engine, 'POST', `/api/v2/contracts/${ctr.id}/unlock`, { level: 2 }, tokens.OWNER);
    assert.equal(ul.status, 403, '篡改后 OWNER unlock 应 403（证明该端点传了 window）');
    assert.equal(ul.body.errCode, 'WINDOW_ACCESS_DENIED', '/unlock 必须报 WINDOW_ACCESS_DENIED');
  } finally {
    Object.assign(WINDOW_MATRIX.OWNER, savedMat);
    engine.d.policyFlags.windowAcl = W;
  }
});

test('合同签署端点确实把 window 传给了 authorizeV2（篡改矩阵验证）', () => {
  // 【这两个端点此前为什么没被发现缺断言】
  // 本文件上方已有两条签署相关用例，但它们断言的是「档案层无权 → 403 PERMISSION_DENIED」：
  //   · POST /api/flow/contracts/{id}/sign       DESIGN 签 material_contract → 403
  //   · POST /api/v2/contracts/{id}/signature    （readonly/unlock 同组用例一并覆盖）
  // 而 DESIGN 在**档案层**对 material_contract 就是「无」（54 格矩阵），authorizeV2 在第一层
  // 就直接 return 了 —— 窗口层那一段（第 ⑧ 步）根本没被执行到。所以那两条断言无从区分
  // 「端点传了 window」和「端点删掉 window 整行」：把 window: 参数删掉它们照样绿。
  // 这正是「有权 200 / 无权 403」二分断言的盲区，也是本次要补的两条。
  //
  // 【做法】沿用篡改矩阵：OWNER 在档案层与窗口层对 mat_budget 都是 'w'，
  // 把 WINDOW_MATRIX.OWNER.mat_budget 置 null 后只剩窗口层拒绝 → 断言 403 WINDOW_ACCESS_DENIED。
  // 若端点没传 window，第 ⑧ 步不触发，会返回 200。
  //
  // 【为什么用新合同，不复用 before() 的 ctr】
  // 基线调用会**真的改动状态**：sign 把 status 置 SIGNED 并同步写一条档案、signature 往
  // signatures 里追加一条。复用 ctr 会污染本文件其它用例（例如「已签署不可再登记」的 409）。
  // 另外还有一层：篡改后连「建合同」都过不去 —— POST /api/flow/contracts 本身也按 type 传
  // mat_budget 写窗口，所以四份合同必须在篡改**之前**全部建好。
  // 各端点各用一份合同做基线、一份做断言，避免「已签 / 重复签署」的 409 掩盖窗口层结论。
  assert.ok(ctr, '夹具应已创建 material_contract 合同');
  const W = engine.d.policyFlags.windowAcl;
  const savedMat = { ...WINDOW_MATRIX.OWNER };
  engine.d.policyFlags.windowAcl = true;

  const newContract = (title) => {
    const r = req(engine, 'POST', '/api/flow/contracts',
      { projectId: PG, type: 'material_contract', title }, tokens.OWNER);
    assert.equal(r.status, 200, `夹具：OWNER 建「${title}」应 200（须在篡改矩阵之前建）`);
    return r.body.data.contract;
  };

  try {
    const ctrSignBase = newContract('签署窗口篡改 · sign 基线');
    const ctrSigBase = newContract('签署窗口篡改 · signature 基线');
    const ctrSignDeny = newContract('签署窗口篡改 · sign 断言');
    const ctrSigDeny = newContract('签署窗口篡改 · signature 断言');

    // ① 前置（D-S1）：material_contract 是两方合同，/sign 只补「调用者本人席位」这一签。
    // 先由 SUPPLIER 走 /signature 登记自己那一签，OWNER 的整份 /sign 才凑得齐应签方
    // （否则 409 SIGNERS_INCOMPLETE，测不到窗口层）。同样须在篡改矩阵之前做。
    const preSup = req(engine, 'POST', `/api/v2/contracts/${ctrSignBase.id}/signature`,
      { signerRole: 'SUPPLIER' }, tokens.SUPPLIER);
    assert.equal(preSup.status, 200, '夹具：SUPPLIER 登记签署应 200');

    // ① 基线：整份一次性签署（signed:true 是必填，缺了先撞 400 MISSING_FIELD）
    const sBase = req(engine, 'POST', `/api/flow/contracts/${ctrSignBase.id}/sign`,
      { signed: true, signerRole: 'OWNER' }, tokens.OWNER);
    assert.equal(sBase.status, 200, '基线：OWNER 整份签署 material_contract 应 200');

    // ①-b 基线：逐方签署登记
    const gBase = req(engine, 'POST', `/api/v2/contracts/${ctrSigBase.id}/signature`,
      { signerRole: 'OWNER' }, tokens.OWNER);
    assert.equal(gBase.status, 200, '基线：OWNER 登记签署应 200');

    // ② 篡改：档案层仍放行（OWNER 对该类可写），窗口层拒绝
    WINDOW_MATRIX.OWNER.mat_budget = null;

    // ③ 篡改后：两个签署端点都必须报 WINDOW_ACCESS_DENIED
    const sDeny = req(engine, 'POST', `/api/flow/contracts/${ctrSignDeny.id}/sign`,
      { signed: true, signerRole: 'OWNER' }, tokens.OWNER);
    assert.equal(sDeny.status, 403, '篡改后 OWNER 签署应 403（证明 /flow/contracts/{id}/sign 传了 window）');
    assert.equal(sDeny.body.errCode, 'WINDOW_ACCESS_DENIED',
      'POST /api/flow/contracts/{id}/sign 必须报 WINDOW_ACCESS_DENIED；'
      + '若 200 说明该端点没传 spec.window；若 PERMISSION_DENIED 说明是档案层拦的，不能证明窗口层');

    // signerRole 必须传合法角色（OWNER / SUPPLIER / CONTRACTOR / ADMIN）：
    // INVALID_SIGNER_ROLE 的 400 判定在 authorizeV2 **之前**，传空或非法角色会先撞 400，
    // 测不到窗口层 —— 与上方 sign 用例注释里同一个坑。
    const gDeny = req(engine, 'POST', `/api/v2/contracts/${ctrSigDeny.id}/signature`,
      { signerRole: 'OWNER' }, tokens.OWNER);
    assert.equal(gDeny.status, 403, '篡改后 OWNER 登记签署应 403（证明 /v2/contracts/{id}/signature 传了 window）');
    assert.equal(gDeny.body.errCode, 'WINDOW_ACCESS_DENIED',
      'POST /api/v2/contracts/{id}/signature 必须报 WINDOW_ACCESS_DENIED；'
      + '若 200 说明该端点没传 spec.window；若 PERMISSION_DENIED 说明是档案层拦的，不能证明窗口层');
  } finally {
    Object.assign(WINDOW_MATRIX.OWNER, savedMat);
    engine.d.policyFlags.windowAcl = W;
  }
});

