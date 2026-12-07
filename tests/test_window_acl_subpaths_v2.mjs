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

const PG = 'PG-001';

const ACCOUNTS = {
  ADMIN: ['admin', 'Admin@12345'],
  OWNER: ['own001', 'Demo@12345'],
  DESIGN: ['des001', 'Demo@12345'],
  SUPERVISOR: ['sup001', 'Demo@12345'],
  SUPPLIER: ['mat001', 'Demo@12345'],
  CONTRACTOR: ['con001', 'Demo@12345'],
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

test('DELETE /api/archives/{id}：ADMIN_ONLY 前置，窗口层不可观测（断言实现事实）', () => {
  // 【为什么不能像 GET 那样篡改矩阵验证】
  // DELETE 分支在 authorizeV2 之后还有一道硬拦截：
  //     if (ctx.p.role !== 'ADMIN') return fail(403, 'ADMIN_ONLY', '仅管理员可删除档案');
  //   · 非 ADMIN → 永远 ADMIN_ONLY，走不到窗口层就返回了
  //   · ADMIN     → canWindow 对 ADMIN 直接 return true（短路），窗口层也不拒
  // 两侧都观测不到窗口层，所以「篡改矩阵 → 期望 WINDOW_ACCESS_DENIED」在本端点上不可能成立。
  //
  // 【改断言什么】
  // 断言端点确实给 authorizeV2 传了 windowAction: 'w' —— 这是可以静态核验的实现事实，
  // 也是将来若放开 ADMIN_ONLY 时窗口层能正确生效的前提。
  // 用源码级断言而非行为断言，是因为行为层面本端点不存在可区分路径。
  const src = fs.readFileSync(new URL('../shared/engine.js', import.meta.url), 'utf8');
  const i = src.indexOf('if (ctx.p.role !== \'ADMIN\') return fail(403, \'ADMIN_ONLY\', \'仅管理员可删除档案\')');
  assert.ok(i > 0, '应能找到 DELETE 的 ADMIN_ONLY 拦截');
  // 往前找最近的 authorizeV2 调用（同一 aone 路由块内）
  const block = src.slice(Math.max(0, i - 1200), i);
  assert.ok(block.includes('window: WindowACL.windowForArchiveType(arc.type)'),
    'DELETE 所在的 aone 路由块应传 window');
  assert.ok(block.includes("windowAction: method === 'GET' ? 'r' : 'w'"),
    'windowAction 应按 method 区分：GET→r / DELETE→w');

  // 行为层兜底：非 ADMIN 确为 ADMIN_ONLY（不是权限不足，而是职责限制）
  const id = seedArchiveId(1, 'documents');
  const r = req(engine, 'DELETE', `/api/archives/${id}`, {}, tokens.DESIGN);
  assert.equal(r.status, 403);
  assert.equal(r.body.errCode, 'ADMIN_ONLY', 'DESIGN 删档应报 ADMIN_ONLY（职责限制），而非权限层拒绝');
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
  const W = engine.d.policyFlags.windowAcl;
  const savedDrawings = { ...WINDOW_MATRIX.DESIGN };
  engine.d.policyFlags.windowAcl = true;
  try {
    // ① 基线：DESIGN 对 drawings 应可读可写
    const docId = seedArchiveId(1, 'drawings');
    assert.equal(req(engine, 'GET', `/api/archives/${docId}`, undefined, tokens.DESIGN).status, 200,
      '基线：DESIGN 读 drawings 应 200');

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
  } finally {
    Object.assign(WINDOW_MATRIX.DESIGN, savedDrawings);
    engine.d.policyFlags.windowAcl = W;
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

