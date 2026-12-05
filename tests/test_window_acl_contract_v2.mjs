/**
 * window_acl 数据契约测试（M2/M4 · 阶段 1）
 *
 * 锁定「8 角色 × 5 列 = 40 格」的窗口权限矩阵契约，防止后续加列 / 调整权限时静默漂移。
 * 这是后端/数据侧契约，不应硬编码在前端（前端只依赖结构不变量）。
 * 依据：docs/Spec_A_窗口划分裁决_20261204_v1.md §三.2、docs/新端点接入规范_window_acl_20261205_v1.md
 *
 * 注意：本测试断言的是「当前矩阵快照」。若矩阵被有意修改（新增窗口/资源列、调整某角色权限），
 * 必须同批更新本文件的期望值——这与既有 test_archive_matrix_v2.mjs 对 54 格（31/23）的断言同构。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WINDOW_ROLES, WINDOWS, RESOURCES, MATRIX_COLS, WINDOW_MATRIX,
  canWindow, windowOf, windowForArchiveType,
} from '../shared/window_acl.js';

const EXPECTED_COLS = ['eng_budget', 'mat_budget', 'labor_budget', 'drawings', 'build_log'];

test('window_acl / WINDOW_ROLES：8 类窗口角色，不含 ADMIN，无重复', () => {
  assert.equal(WINDOW_ROLES.length, 8);
  assert.equal(new Set(WINDOW_ROLES).size, 8);
  assert.ok(!WINDOW_ROLES.includes('ADMIN'), 'ADMIN 是平台域主体，不进窗口矩阵');
});

test('window_acl / WINDOWS+RESOURCES：3 窗口 + 2 资源，MATRIX_COLS 为二者并集', () => {
  assert.equal(WINDOWS.length, 3);
  assert.equal(RESOURCES.length, 2);
  assert.deepEqual(MATRIX_COLS, EXPECTED_COLS);
  assert.deepEqual(MATRIX_COLS, [...WINDOWS.map((w) => w.key), ...RESOURCES.map((r) => r.key)]);
  // 席位模板：工程 5 席 / 材料 4 席 / 劳务 4 席
  assert.equal(WINDOWS.find((w) => w.key === 'eng_budget').seats.length, 5);
  assert.equal(WINDOWS.find((w) => w.key === 'mat_budget').seats.length, 4);
  assert.equal(WINDOWS.find((w) => w.key === 'labor_budget').seats.length, 4);
});

test('window_acl / WINDOW_MATRIX：8×5=40 格，逐行 w/r/null 计数锁定', () => {
  const expected = {
    OWNER: [3, 2, 0],
    PROJECT_ADMIN: [2, 1, 2],
    DESIGN: [2, 1, 2],
    SUPERVISOR: [1, 1, 3],
    SUPPLIER: [1, 2, 2],
    CONTRACTOR: [2, 1, 2],
    AI_BUDGET: [3, 2, 0],
    AI_DOC: [5, 0, 0],
  };
  let w = 0; let r = 0; let n = 0;
  for (const role of WINDOW_ROLES) {
    let rw = 0; let rr = 0; let rn = 0;
    for (const col of MATRIX_COLS) {
      const c = WINDOW_MATRIX[role][col];
      assert.ok(c === 'w' || c === 'r' || c === null, `${role}.${col} 非法值：${String(c)}`);
      if (c === 'w') rw += 1; else if (c === 'r') rr += 1; else rn += 1;
    }
    assert.deepEqual([rw, rr, rn], expected[role], `${role} 行计数不符`);
    w += rw; r += rr; n += rn;
  }
  assert.equal(w + r + n, 40, `总格数必须为 40，实得 ${w + r + n}`);
  assert.deepEqual([w, r, n], [19, 10, 11], `合计应为 w=19/r=10/null=11，实得 ${w}/${r}/${n}`);
});

test('window_acl / canWindow：ADMIN 短路、写⊇读、未知列/角色 fail-closed', () => {
  assert.equal(canWindow('ADMIN', 'eng_budget', 'w'), true, 'ADMIN 全域放行');
  assert.equal(canWindow('OWNER', 'eng_budget', 'w'), true);
  assert.equal(canWindow('OWNER', 'eng_budget', 'r'), true, '写 ⊇ 读');
  assert.equal(canWindow('SUPERVISOR', 'eng_budget', 'w'), false);
  assert.equal(canWindow('SUPERVISOR', 'eng_budget', 'r'), false);
  assert.equal(canWindow('OWNER', 'no_such_col', 'r'), false, '未知列 fail-closed');
  assert.equal(canWindow('NO_SUCH_ROLE', 'eng_budget', 'r'), false, '未知角色 fail-closed');
});

test('window_acl / windowOf：flow/ 与 archive/ 前缀归一化，非窗口端点返回 null', () => {
  assert.equal(windowOf('/api/flow/quotes'), 'eng_budget');
  assert.equal(windowOf('/api/flow/plans'), 'build_log');
  assert.equal(windowOf('/api/budgets'), 'eng_budget');
  assert.equal(windowOf('/api/materials'), 'mat_budget');
  assert.equal(windowOf('/api/progress'), 'build_log');
  assert.equal(windowOf('/api/archive/daily'), 'build_log');
  assert.equal(windowOf('/api/flow/contracts'), null, '合同按 type 分流，pathname 不唯一映射');
  assert.equal(windowOf('/api/groups'), null, '项目/消息类端点不进窗口矩阵');
});

test('window_acl / windowForArchiveType：6 类档案映射，未列出返回 null', () => {
  assert.equal(windowForArchiveType('budget'), 'eng_budget');
  assert.equal(windowForArchiveType('project_contract'), 'eng_budget');
  assert.equal(windowForArchiveType('material_contract'), 'mat_budget');
  assert.equal(windowForArchiveType('labor_agreement'), 'labor_budget');
  assert.equal(windowForArchiveType('settlement'), 'labor_budget');
  assert.equal(windowForArchiveType('drawings'), 'drawings');
  assert.equal(windowForArchiveType('documents'), null);
  assert.equal(windowForArchiveType('warranty'), null);
  assert.equal(windowForArchiveType('acceptance'), null);
});
