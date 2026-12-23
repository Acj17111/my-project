/**
 * tests/test_screen_acl_v2.mjs · 48 屏 × 角色 准入表契约测试
 *
 * 锁住三件事：
 *   ① 48 屏全部登记，无遗漏无多余
 *   ② 关键不变量：工作台只给本职、ADMIN 全域、未登记屏 fail-closed
 *   ③ 与窗口矩阵的一致性：窗口服从 WINDOW_MATRIX，不另造一套
 *
 * 运行：node --test tests/test_screen_acl_v2.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCREEN_ACL, SCREEN_ROLES, CONFLICTS, canEnterScreen, screensOf,
} from '../shared/screen_acl.js';
import { WINDOW_MATRIX, MATRIX_COLS, WINDOW_ROLES } from '../shared/window_acl.js';

const BIZ_ROLES = SCREEN_ROLES.filter((r) => r !== 'ADMIN');

test('48 屏全部登记，无遗漏无多余', () => {
  const keys = Object.keys(SCREEN_ACL).map(Number).sort((a, b) => a - b);
  assert.equal(keys.length, 48, `应登记 48 屏，实得 ${keys.length}`);
  for (let i = 1; i <= 48; i += 1) assert.ok(keys.includes(i), `缺少屏 ${i}`);
  assert.deepEqual(keys, Array.from({ length: 48 }, (_, i) => i + 1), '屏号应连续 1~48');
});

test('每屏的 grant 形态合法（防拼写错误导致静默 fail-closed）', () => {
  for (const [no, def] of Object.entries(SCREEN_ACL)) {
    const g = def.grant || {};
    const forms = ['all', 'admin', 'window', 'roles'].filter((k) => g[k] !== undefined);
    assert.equal(forms.length, 1, `屏 ${no} 的 grant 应恰有一种形态，实得 ${JSON.stringify(g)}`);
    if (g.window) assert.ok(MATRIX_COLS.includes(g.window), `屏 ${no} 的窗口 ${g.window} 不在 MATRIX_COLS`);
    if (Array.isArray(g.roles)) {
      for (const r of g.roles) assert.ok(SCREEN_ROLES.includes(r), `屏 ${no} 含未知角色 ${r}`);
    }
  }
});

test('ADMIN 全域放行；未登记的屏 fail-closed', () => {
  for (let i = 1; i <= 48; i += 1) assert.equal(canEnterScreen(i, 'ADMIN'), true, `ADMIN 应可进屏 ${i}`);
  assert.equal(canEnterScreen(999, 'OWNER'), false, '未登记屏应 fail-closed');
  assert.equal(canEnterScreen(1, 'NO_SUCH_ROLE'), false, '未知角色应 fail-closed');
});

test('工作台类屏只给本职角色（这是最容易写错的地方）', () => {
  // 若某工作台用 window: 判定，会把整个窗口的角色全放进来；
  // 下面这条锁住「工作台 = 该角色首页」的语义。
  const workbenches = {
    2: ['PROJECT_ADMIN'],   // 项目管理员激活
    16: ['OWNER'],          // 业主工作台
    23: ['DESIGN'],         // 设计工作台
    24: ['SUPERVISOR'],     // 监理验收工作台
    25: ['SUPPLIER'],       // 材料供应工作台
    26: ['CONTRACTOR'],     // 现场施工工作台
  };
  for (const [no, want] of Object.entries(workbenches)) {
    const got = BIZ_ROLES.filter((r) => canEnterScreen(no, r));
    assert.deepEqual(got.sort(), [...want].sort(), `屏 ${no} 应只给 ${want}，实得 ${got}`);
  }
});

test('窗口授 权型屏：准入与 WINDOW_MATRIX 严格一致（不另造一套）', () => {
  let checked = 0;
  for (const [no, def] of Object.entries(SCREEN_ACL)) {
    const col = def.grant && def.grant.window;
    if (!col) continue;
    checked += 1;
    for (const role of WINDOW_ROLES) {
      const cell = WINDOW_MATRIX[role] && WINDOW_MATRIX[role][col];
      const expected = cell === 'r' || cell === 'w';
      assert.equal(canEnterScreen(Number(no), role), expected,
        `屏 ${no}（窗口 ${col}）对 ${role}：菜单准入 ${!expected} 与窗口矩阵 ${cell} 不一致`);
    }
  }
  assert.ok(checked >= 10, `应至少有 10 屏走窗口判定，实得 ${checked}`);
});

test('每个业务角色至少能进屏 1、屏 3、屏 21（全员基础屏）', () => {
  for (const role of BIZ_ROLES) {
    for (const no of [1, 3, 21]) {
      assert.equal(canEnterScreen(no, role), true, `${role} 应能进屏 ${no}（全员基础屏）`);
    }
  }
});

test('每个业务角色都能进至少 10 屏（防止某个角色被误封成空菜单）', () => {
  for (const role of BIZ_ROLES) {
    const n = screensOf(role).length;
    assert.ok(n >= 10, `${role} 只能进 ${n} 屏，疑似过度收紧`);
  }
});

test('回归护栏：供应商不得进施工台，监理不得进材料台（2026-12-07 曾出现）', () => {
  assert.equal(canEnterScreen(26, 'SUPPLIER'), false, '供应商不该进现场施工工作台（屏 26）');
  assert.equal(canEnterScreen(25, 'SUPERVISOR'), false, '监理不该进材料供应工作台（屏 25）');
  assert.equal(canEnterScreen(25, 'DESIGN'), false, '设计师不该进材料供应工作台（屏 25）');
  assert.equal(canEnterScreen(25, 'CONTRACTOR'), false, '施工不该进材料供应工作台（屏 25）');
});

test('每条 CONFLICTS 都对应真实登记的屏，且写明裁决理由', () => {
  for (const c of CONFLICTS) {
    assert.ok(SCREEN_ACL[c.no], `CONFLICTS 提到屏 ${c.no} 但未登记`);
    assert.ok(c.design && c.design.length > 0, `屏 ${c.no} 的冲突缺少设计稿标注`);
    assert.ok(c.chosen && c.chosen.length > 0, `屏 ${c.no} 的冲突缺少裁决结果`);
    assert.ok(c.why && c.why.length > 20, `屏 ${c.no} 的裁决理由过短`);
  }
});

// ── 端点：GET /api/v2/meta/my-screens ────────────────────────────────────
import { makeEngine, req, login } from './helpers_v2.mjs';
import fs from 'node:fs';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

test('端点 my-screens：按当前角色返回屏列表，与 screensOf 一致', () => {
  const { engine, dataDir } = makeEngine('wb_my_screens_');
  try {
    const cases = [
      ['admin', ADMIN_PASSWORD, 'ADMIN'],
      ['own001', DEMO_PASSWORD, 'OWNER'],
      ['des001', DEMO_PASSWORD, 'DESIGN'],
      ['sup001', DEMO_PASSWORD, 'SUPERVISOR'],
      ['mat001', DEMO_PASSWORD, 'SUPPLIER'],
      ['con001', DEMO_PASSWORD, 'CONTRACTOR'],
    ];
    for (const [u, p, role] of cases) {
      const t = login(engine, u, p);
      const r = req(engine, 'GET', '/api/v2/meta/my-screens', undefined, t);
      assert.equal(r.status, 200, `${u} 应 200`);
      assert.equal(r.body.data.role, role, `${u} 角色应为 ${role}`);
      assert.deepEqual(r.body.data.screens, screensOf(role), `${u} 屏列表应与 screensOf(${role}) 一致`);
      assert.equal(r.body.data.total, screensOf(role).length);
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('端点 my-screens：未登录 401；只下发本角色的屏（不泄露他角色边界）', () => {
  const { engine, dataDir } = makeEngine('wb_my_screens2_');
  try {
    const anon = req(engine, 'GET', '/api/v2/meta/my-screens');
    assert.equal(anon.status, 401, '未登录应 401');
    assert.equal(anon.body.errCode, 'AUTH_REQUIRED');

    const t = login(engine, 'des001', DEMO_PASSWORD);
    const r = req(engine, 'GET', '/api/v2/meta/my-screens', undefined, t);
    assert.equal(r.body.data.role, 'DESIGN');
    // 不得包含只有 ADMIN 能进的屏
    assert.ok(!r.body.data.screens.includes(4), 'DESIGN 不应拿到 ADMIN 专属屏 4');
    assert.ok(!r.body.data.screens.includes(27), 'DESIGN 不应拿到 ADMIN 专属屏 27');
    // basis 只覆盖自己可进的屏，不暴露全量表
    const basisKeys = Object.keys(r.body.data.basis).map(Number);
    assert.deepEqual(basisKeys.sort((a, b) => a - b), [...r.body.data.screens].sort((a, b) => a - b),
      'basis 的键应恰为自己可进的屏');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

/* ==========================================================================
 * 九、方案 B（2026-12-15）· 屏 22 菜单准入与后端白名单同口径
 *
 * 背景：原 screen_acl.js 屏 22 只给 PROJECT_ADMIN / OWNER（ADMIN 走全域放行），
 * 与后端 AGENT_ROSTER_ROLES 对齐；方案 B 放开 AI_BUDGET / AI_DOC 后，
 * 两侧必须同时改 —— 只改后端会让 AI 账号「菜单看不到入口」，
 * 只改菜单会让 AI 账号「菜单放行、点进去 403」（P-1 的 bug 形态）。
 * 本组用例锁住「菜单侧」与「后端 AGENT_ROSTER_ROLES 同口径」。
 * ======================================================================== */

test('方案B · 屏 22 菜单准入：OWNER / PROJECT_ADMIN / AI_BUDGET / AI_DOC 均放行', () => {
  for (const role of ['OWNER', 'PROJECT_ADMIN', 'AI_BUDGET', 'AI_DOC']) {
    assert.equal(canEnterScreen(22, role), true, `${role} 应可进屏 22（方案 B 放开 AI 角色）`);
  }
  // ADMIN 走全域放行分支
  assert.equal(canEnterScreen(22, 'ADMIN'), true, 'ADMIN 全域放行');
});

test('方案B · 屏 22 菜单准入：DESIGN / CONTRACTOR 仍拒绝（白名单放开的是 AI 不是所有角色）', () => {
  for (const role of ['DESIGN', 'CONTRACTOR', 'SUPERVISOR', 'SUPPLIER']) {
    assert.equal(canEnterScreen(22, role), false, `${role} 不应进屏 22`);
  }
});

test('方案B · 屏 22 菜单 roles 与后端 AGENT_ROSTER_ROLES 同口径（缺一不可）', () => {
  // 后端白名单是模块内常量（未导出），用源码文本比对：两侧必须一致。
  // 只改菜单没改后端（或反之）→ 这条会红，抓住「菜单放行 ∧ 后端 403」的 P-1 形态。
  // 2026-12-23 合并单一真源：AGENT_ROSTER_ROLES 声明已移到 shared/auth.js（engine.js 改为 import），
  // 这里读真源 auth.js；engine.js 负责引用同一份（导出名不变）。
  const src = fs.readFileSync(new URL('../shared/auth.js', import.meta.url), 'utf8');
  const m = src.match(/const AGENT_ROSTER_ROLES = \[([^\]]*)\]/);
  assert.ok(m, 'shared/auth.js 里应能定位到 AGENT_ROSTER_ROLES 定义（单一真源）');
  const backendRoles = [...m[1].matchAll(/'([A-Z_]+)'/g)].map((x) => x[1]);
  const menuRoles = SCREEN_ACL[22].grant.roles;
  for (const role of backendRoles) {
    if (role === 'ADMIN') continue;   // ADMIN 走全域放行，不在 roles 里
    assert.ok(menuRoles.includes(role), `后端白名单含 ${role}，屏 22 菜单 roles 也必须含它`);
  }
  for (const role of menuRoles) {
    assert.ok(backendRoles.includes(role), `屏 22 菜单含 ${role}，后端白名单也必须含它`);
  }
});
