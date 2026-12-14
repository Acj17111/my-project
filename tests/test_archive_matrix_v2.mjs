/**
 * tests/test_archive_matrix_v2.mjs · 54 格权限矩阵参数化测试 + 越权实测（qa-engineer）
 *
 * 覆盖：
 *  - 9 档案类型 × 6 角色「读」矩阵逐格（31 r / 23 —，产品 §5.2 / 纪要第 14 条 / D-03）；
 *  - 写矩阵（T-13 / D-02 W1~W5：写 ⊆ 读、归口角色、acceptance 仅 ADMIN）；
 *  - D-09 越权二分：类型级 403 PERMISSION_DENIED（单条/列表）→ 实例级 404 NOT_FOUND；
 *  - 反向对照（AC-06 / T-12 防假通过）：ADMIN 先以同一 id 读到记录，业务角色再读同一 id 断 403。
 *
 * 运行：node --test tests/test_archive_matrix_v2.mjs（进程内 OpsEngine + 临时数据目录）
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeEngine, req, login } from './helpers_v2.mjs';
import { ARCHIVE_MATRIX, ARCHIVE_WRITE_ROLES, canArchive, canWriteArchive, ARCHIVE_TYPES } from '../shared/auth.js';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const TYPES = ARCHIVE_TYPES.slice();
const ROLES = ['ADMIN', 'OWNER', 'DESIGN', 'SUPERVISOR', 'SUPPLIER', 'CONTRACTOR'];

/** 需求纪要第 14 条「读」矩阵（硬约束，禁止放宽；与 auth.js ARCHIVE_MATRIX 同源对照） */
const READ_MATRIX = {
  ADMIN: TYPES.slice(),
  OWNER: ['project_contract', 'material_contract', 'labor_agreement', 'drawings', 'documents', 'budget', 'settlement', 'warranty'],
  DESIGN: ['drawings', 'documents', 'budget'],
  SUPERVISOR: ['drawings', 'documents', 'warranty'],
  SUPPLIER: ['material_contract', 'drawings', 'documents', 'settlement'],
  CONTRACTOR: ['labor_agreement', 'drawings', 'documents', 'settlement'],
};

/** T-13 冻结「写」映射（写 ⊆ 读；acceptance 仅 ADMIN） */
const WRITE_MATRIX = {
  project_contract: ['ADMIN', 'OWNER'],
  material_contract: ['ADMIN', 'OWNER', 'SUPPLIER'],
  labor_agreement: ['ADMIN', 'OWNER', 'CONTRACTOR'],
  drawings: ['ADMIN', 'DESIGN'],
  documents: ['ADMIN', 'DESIGN', 'SUPERVISOR'],
  budget: ['ADMIN', 'DESIGN'],
  settlement: ['ADMIN', 'SUPPLIER', 'CONTRACTOR'],
  warranty: ['ADMIN', 'SUPERVISOR'],
  acceptance: ['ADMIN'],
};

const ACCOUNTS = {
  ADMIN: ['admin', ADMIN_PASSWORD],
  OWNER: ['own001', DEMO_PASSWORD],
  DESIGN: ['des001', DEMO_PASSWORD],
  SUPERVISOR: ['sup001', DEMO_PASSWORD],
  SUPPLIER: ['mat001', DEMO_PASSWORD],
  CONTRACTOR: ['con001', DEMO_PASSWORD],
};

const PG = 'PG-001';
// 种子档案 id 规则：arc-{组号3位}-{类型序号3位}；类型序号 = TYPES 下标 + 1
const seedArchiveId = (groupNo, type) => `arc-${String(groupNo).padStart(3, '0')}-${String(TYPES.indexOf(type) + 1).padStart(3, '0')}`;

let engine, dataDir, tokens;

before(() => {
  ({ engine, dataDir } = makeEngine('wb_v2_matrix_'));
  tokens = {};
  for (const role of ROLES) tokens[role] = login(engine, ...ACCOUNTS[role]);
});

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('矩阵常量自检：与需求第 14 条逐格一致（31 r / 23 —，acceptance 仅 ADMIN）', () => {
  for (const type of TYPES) {
    for (const role of ROLES) {
      const expected = READ_MATRIX[role].includes(type);
      assert.equal(ARCHIVE_MATRIX[type][role], expected ? 'r' : null, `${role}/${type} 常量格与需求第 14 条不一致`);
      assert.equal(canArchive(role, type), expected || role === 'ADMIN' && true, `canArchive(${role},${type})`);
    }
  }
  // ADMIN 恒真来自 canArchive 内特判，补断言
  for (const type of TYPES) assert.equal(canArchive('ADMIN', type), true);
  assert.equal(READ_MATRIX.OWNER.length, 8, '业主 8 类（无 acceptance）');
  assert.ok(!READ_MATRIX.OWNER.includes('acceptance'), 'D-03：业主不可见竣工验收单');
  // 写 ⊆ 读（W2）
  for (const [type, roles] of Object.entries(WRITE_MATRIX)) {
    for (const role of roles) {
      assert.ok(canArchive(role, type), `写权限 ${role}/${type} 违反「写 ⊆ 读」`);
      assert.ok(ARCHIVE_WRITE_ROLES[type].includes(role), `ARCHIVE_WRITE_ROLES 与 T-13 映射不一致：${type}/${role}`);
    }
  }
  assert.deepEqual(ARCHIVE_WRITE_ROLES.acceptance, ['ADMIN'], 'acceptance 写仅 ADMIN');
});

test('54 格读矩阵逐格实测（列表读取：读格 200 有数据 / 无格 403 不含任何档案字段）', () => {
  let allowedCount = 0, deniedCount = 0;
  for (const role of ROLES) {
    for (const type of TYPES) {
      const allowed = READ_MATRIX[role].includes(type);
      const r = req(engine, 'GET', '/api/archives', undefined, tokens[role], { projectId: PG, type });
      if (allowed) {
        allowedCount += 1;
        assert.equal(r.status, 200, `${role}/${type} 读格应 200`);
        assert.ok(r.body.data.total >= 1, `${role}/${type} 读格应有 T-12 夹具数据`);
        assert.equal(r.body.data.items[0].type, type);
        assert.ok(!('diskKey' in r.body.data.items[0]), '不得下发 diskKey');
      } else {
        deniedCount += 1;
        assert.equal(r.status, 403, `${role}/${type} 无格应 403`);
        assert.equal(r.body.errCode, 'PERMISSION_DENIED', `${role}/${type} 无格 errCode 应为 PERMISSION_DENIED（C-01/D-09）`);
        assert.equal(r.body.data, undefined, `${role}/${type} 无格响应体不得含 data 字段`);
        assert.ok(!JSON.stringify(r.body).includes('演示件'), `${role}/${type} 无格不得泄露档案内容`);
      }
    }
  }
  assert.equal(allowedCount, 31, '读格应为 31');
  assert.equal(deniedCount, 23, '无格应为 23');
});

test('D-03：acceptance 竣工验收单 5 个业务角色全拒，ADMIN 可读（含夹具反向对照）', () => {
  for (const role of ['OWNER', 'DESIGN', 'SUPERVISOR', 'SUPPLIER', 'CONTRACTOR']) {
    const r = req(engine, 'GET', '/api/archives', undefined, tokens[role], { projectId: PG, type: 'acceptance' });
    assert.equal(r.status, 403, `${role} 列表读 acceptance 应 403`);
    assert.equal(r.body.errCode, 'PERMISSION_DENIED');
  }
  const admin = req(engine, 'GET', '/api/archives', undefined, tokens.ADMIN, { projectId: PG, type: 'acceptance' });
  assert.equal(admin.status, 200);
  assert.ok(admin.body.data.total >= 1, 'T-12：夹具必须含 acceptance，否则越权断言会假通过');
});

test('D-09 单条读取：类型级 403 前置（含 ADMIN 同 id 反向对照），不存在记录仍 404', () => {
  // 23 个无格逐一断言：ADMIN 先读到（证明数据存在），业务角色读同一 id 得 403
  for (const role of ROLES) {
    if (role === 'ADMIN') continue;
    for (const type of TYPES) {
      if (READ_MATRIX[role].includes(type)) continue;
      const id = seedArchiveId(1, type);
      const adminRead = req(engine, 'GET', `/api/archives/${id}`, undefined, tokens.ADMIN);
      assert.equal(adminRead.status, 200, `反向对照失败：ADMIN 应能读到 ${id}（夹具缺失？）`);
      const denied = req(engine, 'GET', `/api/archives/${id}`, undefined, tokens[role]);
      assert.equal(denied.status, 403, `${role} 单条读 ${type} 应类型级 403`);
      assert.equal(denied.body.errCode, 'PERMISSION_DENIED', `${role}/${type} 单条读取 errCode`);
      assert.equal(denied.body.data, undefined, `${role}/${type} 单条越权不得下发任何字段`);
    }
  }
  // 不存在的记录：仍 404 NOT_FOUND（无法判定类型，不泄露存在性）
  const miss = req(engine, 'GET', '/api/archives/arc-999-999', undefined, tokens.DESIGN);
  assert.equal(miss.status, 404);
  assert.equal(miss.body.errCode, 'NOT_FOUND');
});

test('D-09 实例级 404：类型级通过但非本组 / 跨组列表 403，不泄露存在性', () => {
  // DESIGN 可读 budget（类型级通过），但 arc-002-006 属 PG-002（非其指定成员组）→ 实例级 404
  const id = seedArchiveId(2, 'budget');
  const adminRead = req(engine, 'GET', `/api/archives/${id}`, undefined, tokens.ADMIN);
  assert.equal(adminRead.status, 200, '反向对照：ADMIN 可读 PG-002 budget');
  const cross = req(engine, 'GET', `/api/archives/${id}`, undefined, tokens.DESIGN);
  assert.equal(cross.status, 404, '实例级越权应 404（不泄露存在性）');
  assert.equal(cross.body.errCode, 'NOT_FOUND');
  // 跨组列表读取：403 PROJECT_OUT_OF_SCOPE（D-09 表第 3 行，沿用 v1）
  const list = req(engine, 'GET', '/api/archives', undefined, tokens.DESIGN, { projectId: 'PG-002', type: 'budget' });
  assert.equal(list.status, 403);
  assert.equal(list.body.errCode, 'PROJECT_OUT_OF_SCOPE');
  // 同组指定成员 + 类型级通过 → 200
  const own = req(engine, 'GET', `/api/archives/${seedArchiveId(1, 'budget')}`, undefined, tokens.DESIGN);
  assert.equal(own.status, 200);
  assert.equal(own.body.data.item.type, 'budget');
});

test('54 格写矩阵逐格实测（写 ⊆ 读 / 归口角色 / acceptance 仅 ADMIN）', () => {
  let okCount = 0, denyCount = 0;
  for (const role of ROLES) {
    for (const type of TYPES) {
      const allowed = WRITE_MATRIX[type].includes(role);
      const title = `QA写测-${role}-${type}`;
      const r = req(engine, 'POST', '/api/archives',
        { projectId: PG, type, title, note: '权限矩阵写测' },
        tokens[role], undefined, { 'idempotency-key': `mtx-${role}-${type}` });
      if (allowed) {
        okCount += 1;
        assert.equal(r.status, 200, `${role} 写 ${type} 应 200`);
        assert.equal(r.body.data.item.type, type);
      } else {
        denyCount += 1;
        assert.equal(r.status, 403, `${role} 写 ${type} 应 403`);
        assert.equal(r.body.errCode, 'PERMISSION_DENIED', `${role} 写 ${type} errCode`);
      }
    }
  }
  assert.equal(okCount, 21, '写格 21（ADMIN 9 + OWNER 3 + DESIGN 3 + SUPERVISOR 2 + SUPPLIER 2 + CONTRACTOR 2）');
  assert.equal(denyCount, 33, '其余 33 格写被拒');
  // 同项目同类同版本重复创建 → 409（档案建档幂等）
  const dup = req(engine, 'POST', '/api/archives',
    { projectId: PG, type: 'documents', title: `QA写测-ADMIN-documents` }, tokens.ADMIN);
  assert.equal(dup.status, 409);
  assert.equal(dup.body.errCode, 'DUPLICATE_ARCHIVE');
  // 写权限常量自检：非映射角色一律不可写
  for (const type of TYPES) {
    for (const role of ROLES) {
      assert.equal(canWriteArchive(role, type), WRITE_MATRIX[type].includes(role), `canWriteArchive(${role},${type})`);
    }
  }
});

test('业务角色读「无格」时的 allowedTypes 下发也只含授权类型（EP-08/EP-34）', () => {
  for (const role of ROLES) {
    if (role === 'ADMIN') continue;
    const r = req(engine, 'GET', '/api/archives', undefined, tokens[role], { projectId: PG });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data.allowedTypes.slice().sort(), READ_MATRIX[role].slice().sort(), `${role} allowedTypes`);
  }
});
