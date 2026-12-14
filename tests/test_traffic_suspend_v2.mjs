/**
 * 屏 41 / 43 / 44 契约测试：停组 / 恢复 + 施工进度三色灯
 *
 * 四个端点：
 *   GET  /api/v2/group/{code}/week-cards    周施工计划卡（屏 43 / 44 共用）
 *   GET  /api/v2/progress/traffic-light     按工种三色灯（屏 44，比卡片粗一级）
 *   POST /api/v2/group/{code}/suspend       停组（屏 41）· 仅 ADMIN
 *   POST /api/v2/group/{code}/resume        恢复（屏 41）· 仅 ADMIN
 *
 * 五条最容易做错的地方，各有一条专门断言：
 *   ① progress.projectId 是**旧项目 id**（prj-001）不是组 code（PG-001）——
 *      按组查进度必须经 group.legacyProjectId 映射。屏 23/24 曾各摔一次：
 *      filter 恒为空、不报错，只是灯全灰。这里用「同一组有 5 条进度」直接钉住。
 *   ② 灯色四个分支（DONE/GREY、逾期/RED、临期/AMBER、正常/GREEN）各造一条 progress
 *   ③ 两个端点必须共用同一套判定：拿 week-cards 的 light 与 traffic-light 的 lights 交叉对齐
 *   ④ 停组写 **groupStatus**、不动 status —— resume 后 status 仍须是原值（用 WARRANTY 组验）
 *   ⑤ 停组是平台动作（仅 ADMIN）：PMA 与业主都必须 403，且组已冻结时业务写端点 403 GROUP_SUSPENDED
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JsonStore } from '../shared/store.js';
import { OpsEngine } from '../shared/engine.js';
import { isGroupSuspended } from '../shared/suspend_guard.js';
import { TIER_KEYS } from '../shared/budget_tiers.js';

import { makeIsolatedEngine } from './helpers_v2.mjs';
const TMP_DIRS = [];

// 本地 makeEngine 保留为薄包装：调用点写的是 TMP_DIRS 登记 + 裸 engine 返回，
// 实际构造统一走 helpers_v2.makeIsolatedEngine（2026-12-11 收口）。
function makeEngine(nowArg) {
  return makeIsolatedEngine('traffic_suspend_', nowArg || NOW, (d) => TMP_DIRS.push(d));
}

// 固定时钟：2026-12-09（周三）→ 该周周一 = 2026-12-07、周日 = 2026-12-13。
// 固定时钟是必须的：灯色规则依赖「今天」与 planEnd 的天数差，用系统时钟会让断言在
// 「计划结束日前后几天」随机变红/变绿——那种测试会养成「重跑一次就好」的坏习惯。
const NOW = '2026-12-09T03:00:00.000Z';
const WEEK_START = '2026-12-07';
const WEEK_END = '2026-12-13';

after(() => {
  for (const dir of TMP_DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});


/** 会话令牌直接写入（不走登录：登录还涉及口令与轮转，与本组契约无关） */
function mint(engine, userId) {
  const acc = engine.d.groupAccounts.find((a) => a.id === userId)
    || engine.d.users.find((u) => u.id === userId);
  assert.ok(acc, `seed 里应有账号 ${userId}`);
  const token = `tok-${userId}`;
  engine.d.sessions[token] = {
    userId: acc.id,
    createdAt: '2026-12-01T00:00:00.000Z',
    expiresAt: '2030-01-01T00:00:00.000Z', // 必须晚于固定时钟，否则 principal() 判过期
  };
  return token;
}

const GET = (engine, p, token, query) =>
  engine.request({ method: 'GET', path: p, query: query || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });
const POST = (engine, p, token, body) =>
  engine.request({ method: 'POST', path: p, body: body || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

const groupOf = (engine, code) => engine.d.groups.find((g) => g.code === code);

/**
 * 五条进度：覆盖灯色四分支 + 一条「下周才开工」用于验证周窗口过滤。
 *
 * 四条灯的判据（固定时钟 2026-12-09）：
 *   prg-t1  percent 100                       → DONE / GREY
 *   prg-t2  planEnd 2026-12-08 < 今天，percent 40 → BEHIND / RED
 *   prg-t3  planEnd 2026-12-14 = 今天+5 天，percent 72 < 80 → ON_TRACK / AMBER
 *   prg-t4  planEnd 2026-12-30 = 今天+21 天，percent 30 → ON_TRACK / GREEN
 *   prg-t5  planStart 2026-12-28（下周）→ 本周窗口外，但仍在按工种聚合里
 */
const PROGRESS_ROWS = [
  { id: 'prg-t1', projectId: 'prj-001', node: '水电隐蔽工程', planStart: '2026-12-07', planEnd: '2026-12-10', actualStart: '2026-12-07', actualEnd: '2026-12-10', percent: 100, status: 'DONE', note: '水电验收通过' },
  { id: 'prg-t2', projectId: 'prj-001', node: '水电点位复核', planStart: '2026-12-01', planEnd: '2026-12-08', actualStart: '2026-12-02', actualEnd: null, percent: 40, status: 'DOING', note: '客餐厅点位返工' },
  { id: 'prg-t3', projectId: 'prj-001', node: '泥木与瓷砖', planStart: '2026-12-07', planEnd: '2026-12-14', actualStart: '2026-12-07', actualEnd: null, percent: 72, status: 'DOING', note: '瓷砖已进场' },
  { id: 'prg-t4', projectId: 'prj-001', node: '油漆与安装', planStart: '2026-12-07', planEnd: '2026-12-30', actualStart: null, actualEnd: null, percent: 30, status: 'DOING', note: '主材待定' },
  { id: 'prg-t5', projectId: 'prj-001', node: '设备安装', planStart: '2026-12-28', planEnd: '2027-01-10', actualStart: null, actualEnd: null, percent: 0, status: 'TODO', note: '下周进场' },
];

/** 用受控进度替换整个 progress 集合（只保留 PG-001 映射的旧项目 prj-001） */
function setProgress(engine, rows = PROGRESS_ROWS) {
  engine.d.progress = rows.map((r) => ({ ...r }));
  return engine;
}

/* =========================================================================
 * 一、GET /api/v2/group/{code}/week-cards
 * ========================================================================= */

test('week-cards：正常组返回本周卡片、窗口界与 legacyProjectId 映射', () => {
  const engine = setProgress(makeEngine());
  const token = mint(engine, 'usr-admin');

  const r = GET(engine, '/api/v2/group/PG-001/week-cards', token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const data = r.body.data;

  assert.equal(data.groupCode, 'PG-001');
  // ① 坑：progress.projectId 是 prj-001；legacyProjectId 必须回显，让前端/排查一眼看出映射
  assert.equal(data.legacyProjectId, 'prj-001');
  assert.equal(data.weekStart, WEEK_START);
  assert.equal(data.weekEnd, WEEK_END);
  // 窗口内 4 条（prg-t5 下周才开工，不在本周）
  assert.equal(data.cards.length, 4);
  assert.deepEqual(data.cards.map((c) => c.id).sort(), ['prg-t1', 'prg-t2', 'prg-t3', 'prg-t4']);
  assert.deepEqual(data.summary, { total: 4, done: 1, green: 1, amber: 1, red: 1, grey: 1 });
});

test('week-cards：灯色四分支各一条（DONE→GREY / 逾期→RED / 临期→AMBER / 正常→GREEN）', () => {
  const engine = setProgress(makeEngine());
  const token = mint(engine, 'usr-admin');
  const cards = GET(engine, '/api/v2/group/PG-001/week-cards', token).body.data.cards;
  const card = (id) => {
    const c = cards.find((x) => x.id === id);
    assert.ok(c, `应有卡片 ${id}`);
    return c;
  };

  // ① 已完成：percent>=100 → DONE / GREY（已完成不参与红黄绿）
  assert.equal(card('prg-t1').status, 'DONE');
  assert.equal(card('prg-t1').light, 'GREY');
  // ② 逾期：今天 > planEnd 且 percent<100 → BEHIND / RED
  assert.equal(card('prg-t2').status, 'BEHIND');
  assert.equal(card('prg-t2').light, 'RED');
  // ③ 临期：planEnd 距今 5 天且 percent 72<80 → ON_TRACK / AMBER
  assert.equal(card('prg-t3').status, 'ON_TRACK');
  assert.equal(card('prg-t3').light, 'AMBER');
  // ④ 正常：planEnd 距今 21 天 → ON_TRACK / GREEN
  assert.equal(card('prg-t4').status, 'ON_TRACK');
  assert.equal(card('prg-t4').light, 'GREEN');

  // 卡片字段齐全（前端 43/44 都按这 8 个字段渲染，少一个就必然画不出灯）
  assert.deepEqual(Object.keys(card('prg-t1')).sort(),
    ['id', 'light', 'node', 'note', 'percent', 'planEnd', 'status', 'trade']);
  // 工种从 node 推断（progress 没有 trade 字段，规则见 engine 顶部 tradeOfNode）
  assert.equal(card('prg-t1').trade, '水电');
  assert.equal(card('prg-t3').trade, '瓦木');
  assert.equal(card('prg-t4').trade, '油漆');
});

test('week-cards：weeks 参数放大窗口，把下周节点纳入', () => {
  const engine = setProgress(makeEngine());
  const token = mint(engine, 'usr-admin');

  const one = GET(engine, '/api/v2/group/PG-001/week-cards', token, { weeks: 1 }).body.data;
  assert.equal(one.weeks, 1);
  assert.equal(one.cards.some((c) => c.id === 'prg-t5'), false, '1 周窗口不该含下周节点');

  // 4 周窗口：2026-12-07 + 27 天 = 2027-01-03，覆盖 prg-t5 的 12-28 开工
  const four = GET(engine, '/api/v2/group/PG-001/week-cards', token, { weeks: 4 }).body.data;
  assert.equal(four.weekEnd, '2027-01-03');
  assert.equal(four.cards.some((c) => c.id === 'prg-t5'), true);
});

test('week-cards：组不存在 → 404 GROUP_NOT_FOUND', () => {
  const engine = makeEngine();
  const token = mint(engine, 'usr-admin');
  const r = GET(engine, '/api/v2/group/PG-999/week-cards', token);
  assert.equal(r.status, 404);
  assert.equal(r.body.errCode, 'GROUP_NOT_FOUND');
});

test('week-cards：组没有 legacyProjectId → 空 cards，不报错', () => {
  const engine = setProgress(makeEngine());
  const token = mint(engine, 'usr-admin');
  // 种子 PG-003 起没有绑定旧项目（legacyProjectIdFor 只给 1、2 号组）
  assert.equal(groupOf(engine, 'PG-003').legacyProjectId, null);
  const r = GET(engine, '/api/v2/group/PG-003/week-cards', token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.legacyProjectId, null);
  assert.deepEqual(r.body.data.cards, []);
  assert.equal(r.body.data.summary.total, 0);
});

test('week-cards：权限 = 本组指定成员 + ADMIN，他组账号 403', () => {
  const engine = setProgress(makeEngine());
  const admin = mint(engine, 'usr-admin');
  const contractor = mint(engine, 'gacct-con-001');   // PG-001 施工劳务员（本组成员）
  const outsider = mint(engine, 'gacct-own-002');     // 只属于 PG-002

  assert.equal(GET(engine, '/api/v2/group/PG-001/week-cards', admin).status, 200);
  assert.equal(GET(engine, '/api/v2/group/PG-001/week-cards', contractor).status, 200);
  const denied = GET(engine, '/api/v2/group/PG-001/week-cards', outsider);
  assert.equal(denied.status, 403);
  assert.equal(denied.body.errCode, 'NOT_GROUP_MEMBER');
});

test('week-cards：读接口不写审计（不许污染审计流）', () => {
  const engine = setProgress(makeEngine());
  const token = mint(engine, 'usr-admin');
  const before = engine.d.audit.length;
  GET(engine, '/api/v2/group/PG-001/week-cards', token);
  GET(engine, '/api/v2/progress/traffic-light', token, { projectId: 'PG-001' });
  assert.equal(engine.d.audit.length, before, '纯读聚合端点不得追加审计行');
});

/* =========================================================================
 * 二、GET /api/v2/progress/traffic-light
 * ========================================================================= */

test('traffic-light：按工种聚合（同工种多条取 avgPercent + 最差灯）', () => {
  const engine = setProgress(makeEngine());
  const token = mint(engine, 'usr-admin');
  const r = GET(engine, '/api/v2/progress/traffic-light', token, { projectId: 'PG-001' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const data = r.body.data;

  assert.equal(data.groupCode, 'PG-001');
  // 顺序固定为 水电 → 瓦木 → 油漆 → 其他（屏 44 表格自上而下）
  assert.deepEqual(data.items.map((x) => x.trade), ['水电', '瓦木', '油漆', '其他']);

  const water = data.items.find((x) => x.trade === '水电');
  // 同工种两条：prg-t1(GREY,100) + prg-t2(RED,40)
  assert.equal(water.nodes, 2);
  assert.equal(water.avgPercent, 70, '(100+40)/2');
  // 最差灯取 RED 而不是「多数派/平均色」——一个节点彻底逾期，整个工种就是红灯
  assert.equal(water.worstLight, 'RED');
  assert.deepEqual(water.lights, ['GREY', 'RED']);

  const wood = data.items.find((x) => x.trade === '瓦木');
  assert.equal(wood.nodes, 1);
  assert.equal(wood.avgPercent, 72);
  assert.equal(wood.worstLight, 'AMBER');

  const paint = data.items.find((x) => x.trade === '油漆');
  assert.equal(paint.worstLight, 'GREEN');

  const other = data.items.find((x) => x.trade === '其他');
  assert.equal(other.nodes, 1, 'prg-t5「设备安装」归其他');
  assert.equal(other.worstLight, 'GREEN');
});

test('traffic-light：summary 计数等于各节点灯数之和', () => {
  const engine = setProgress(makeEngine());
  const token = mint(engine, 'usr-admin');
  const data = GET(engine, '/api/v2/progress/traffic-light', token, { projectId: 'PG-001' }).body.data;

  assert.deepEqual(data.summary, { total: 5, green: 2, amber: 1, red: 1, grey: 1 });
  // 恒等式：total === 四色之和，且 === 该组进度行数（不是工种数）
  assert.equal(data.summary.total, data.summary.green + data.summary.amber + data.summary.red + data.summary.grey);
  assert.equal(data.summary.total, PROGRESS_ROWS.length);
  const nodeSum = data.items.reduce((n, x) => n + x.nodes, 0);
  assert.equal(nodeSum, data.summary.total);
});

test('traffic-light：缺少 projectId → 400 SCOPE_REQUIRED（不退化成全平台进度）', () => {
  const engine = setProgress(makeEngine());
  const token = mint(engine, 'usr-admin');

  const missing = GET(engine, '/api/v2/progress/traffic-light', token);
  assert.equal(missing.status, 400);
  assert.equal(missing.body.errCode, 'SCOPE_REQUIRED');

  // 组 id（grp-001）与组 code 都接受；解析不到的一律 SCOPE_REQUIRED 而不是 404
  assert.equal(GET(engine, '/api/v2/progress/traffic-light', token, { projectId: 'grp-001' }).status, 200);
  const bad = GET(engine, '/api/v2/progress/traffic-light', token, { projectId: 'PG-999' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.errCode, 'SCOPE_REQUIRED');
});

test('traffic-light：与 week-cards 共用同一套灯色判定（交叉对齐，防两处各写一遍）', () => {
  const engine = setProgress(makeEngine());
  const token = mint(engine, 'usr-admin');
  const cards = GET(engine, '/api/v2/group/PG-001/week-cards', token, { weeks: 4 }).body.data.cards;
  const items = GET(engine, '/api/v2/progress/traffic-light', token, { projectId: 'PG-001' }).body.data.items;

  for (const item of items) {
    // 只比「哪些灯」，不比顺序：卡片按 planEnd 升序（最紧急的排前面）、聚合按 progress 行序，
    // 两者顺序本就不同；顺序不是契约，灯色取值才是。
    const lightsOnCards = cards.filter((c) => c.trade === item.trade).map((c) => c.light).sort();
    assert.deepEqual(lightsOnCards, item.lights.slice().sort(),
      `工种 ${item.trade}：卡片与聚合的灯色必须逐条一致（同一条 progress 两张屏颜色不同=判定被写了两遍）`);
  }
});

test('traffic-light：组无旧项目映射 → 空聚合，不报错', () => {
  const engine = setProgress(makeEngine());
  const token = mint(engine, 'usr-admin');
  const r = GET(engine, '/api/v2/progress/traffic-light', token, { projectId: 'PG-003' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.items, []);
  assert.deepEqual(r.body.data.summary, { total: 0, green: 0, amber: 0, red: 0, grey: 0 });
});

test('两个读端点都吃 policyFlags.amberWindowDays（临期窗口可配置，防「配了没人用」）', () => {
  // 目的：trafficLightOf 是纯函数，配置靠调用方传 opts。若某处调用点漏传，
  // 接口仍返回 200、灯也照旧是默认 7 天的结果 —— 静默不生效，最难发现。
  // 所以这里从 HTTP 端点打进去，同时钉住 week-cards 与 traffic-light 两处调用点。
  //
  // 基线（固定时钟 2026-12-09）：prg-t3 结束日 12-14 = 今天+5、percent 72 → AMBER
  const engine = setProgress(makeEngine());
  const token = mint(engine, 'usr-admin');

  const before = GET(engine, '/api/v2/progress/traffic-light', token, { projectId: 'PG-001' }).body.data;
  assert.equal(before.summary.amber, 1, '默认 7 天窗口下应有一个 AMBER');
  assert.equal(before.items.find((i) => i.trade === '瓦木').lights.includes('AMBER'), true);

  // 窗口收到 2 天：12-14 距今 5 天 > 2 天 → 该节点转 GREEN
  engine.d.policyFlags.amberWindowDays = 2;

  const cards = GET(engine, '/api/v2/group/PG-001/week-cards', token).body.data;
  const c3 = cards.cards.find((c) => c.id === 'prg-t3');
  assert.ok(c3, '应有卡片 prg-t3');
  assert.equal(c3.light, 'GREEN', 'week-cards 必须按新窗口重算（漏传 opts 就会仍是 AMBER）');
  assert.deepEqual(cards.summary, { total: 4, done: 1, green: 2, amber: 0, red: 1, grey: 1 });

  const after = GET(engine, '/api/v2/progress/traffic-light', token, { projectId: 'PG-001' }).body.data;
  assert.equal(after.summary.amber, 0, 'traffic-light 必须按新窗口重算');
  // 注意：traffic-light 聚合**全部 5 条** progress（不像 week-cards 只取本周窗口内的 4 条），
  // 所以绿灯是 prg-t3 / prg-t4 / prg-t5 共 3 条，不是卡片的 2 条。
  assert.equal(after.summary.total, 5);
  assert.equal(after.summary.green, 3);
  assert.equal(after.items.find((i) => i.trade === '瓦木').lights.includes('AMBER'), false);
  // 逾期与已完成不受窗口影响（窗口只放宽/收紧「临期」，不该动 RED/GREY）
  assert.equal(after.summary.red, 1);
  assert.equal(after.summary.grey, 1);
});

/* =========================================================================
 * 三、POST /api/v2/group/{code}/suspend
 * ========================================================================= */

test('suspend：非 ADMIN 一律 403（含屏 41 的项目管理员 PMA 与业主）', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'usr-admin');
  const pma = mint(engine, 'gacct-pma-001');   // 屏 41 的角色，前端置灰，服务端必须自己拦
  const owner = mint(engine, 'gacct-own-001');

  for (const [who, token] of [['PMA', pma], ['OWNER', owner]]) {
    const r = POST(engine, '/api/v2/group/PG-001/suspend', token, { reason: '材料合同未签约' });
    assert.equal(r.status, 403, `${who} 不该能停组`);
    assert.equal(r.body.errCode, 'PERMISSION_DENIED');
  }
  assert.equal(isGroupSuspended(engine.d, 'PG-001'), false, '被拒的请求不得留下任何冻结痕迹');

  // 反向确认同一台引擎上 ADMIN 能停（说明 403 来自角色判定，不是端点整体不可用）
  assert.equal(POST(engine, '/api/v2/group/PG-001/suspend', admin, { reason: '材料合同未签约' }).status, 200);
});

test('suspend：reason 缺失 / 过短 → 400', () => {
  const engine = makeEngine();
  const token = mint(engine, 'usr-admin');

  const missing = POST(engine, '/api/v2/group/PG-001/suspend', token, {});
  assert.equal(missing.status, 400);
  assert.equal(missing.body.errCode, 'REASON_REQUIRED');

  const blank = POST(engine, '/api/v2/group/PG-001/suspend', token, { reason: '   ' });
  assert.equal(blank.status, 400);
  assert.equal(blank.body.errCode, 'REASON_REQUIRED');

  const tooShort = POST(engine, '/api/v2/group/PG-001/suspend', token, { reason: '停' });
  assert.equal(tooShort.status, 400);
  assert.equal(tooShort.body.errCode, 'REASON_TOO_SHORT');

  assert.equal(isGroupSuspended(engine.d, 'PG-001'), false);
});

test('suspend：组不存在 → 404', () => {
  const engine = makeEngine();
  const token = mint(engine, 'usr-admin');
  const r = POST(engine, '/api/v2/group/PG-999/suspend', token, { reason: '材料合同未签约' });
  assert.equal(r.status, 404);
  assert.equal(r.body.errCode, 'GROUP_NOT_FOUND');
});

test('suspend：写 groupStatus 且 status 逐字段不变，isGroupSuspended 为 true', () => {
  const engine = makeEngine();
  const token = mint(engine, 'usr-admin');
  const g = groupOf(engine, 'PG-001');
  const before = JSON.parse(JSON.stringify(g));

  const r = POST(engine, '/api/v2/group/PG-001/suspend', token, { reason: '材料合同未签约' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.suspended, true);
  assert.equal(r.body.data.group.groupStatus, 'SUSPENDED');
  assert.equal(r.body.data.group.status, 'ACTIVE', '停组不改生命周期状态');

  // 冻结态：写 groupStatus + 三个追溯字段
  assert.equal(g.groupStatus, 'SUSPENDED');
  assert.equal(g.suspendedBy, 'usr-admin');
  assert.equal(g.suspendedReason, '材料合同未签约');
  assert.equal(g.suspendedAt, NOW);

  // 生命周期：PROJECT_TRANSITIONS 里没有 SUSPENDED 的进/出边，status 必须一字不动
  for (const key of ['id', 'code', 'name', 'region', 'status', 'statusLabel', 'legacyProjectId', 'companyCode', 'memberCount', 'createdAt', 'registration']) {
    assert.deepEqual(g[key], before[key], `停组不得改动 group.${key}`);
  }
  assert.equal(g.status, 'ACTIVE');
  assert.equal(g.statusLabel, '施工中');
  // 未新增 status='SUSPENDED' 这种「假装是生命周期一步」的写法
  assert.notEqual(g.status, 'SUSPENDED');

  assert.equal(isGroupSuspended(engine.d, 'PG-001'), true);
  // SuspendGuard 同时认组 id 与组 code
  assert.equal(isGroupSuspended(engine.d, 'grp-001'), true);

  // 审计：GROUP_SUSPENDED + detail 含 reason / byAdmin
  const row = engine.d.audit.filter((a) => a.action === 'GROUP_SUSPENDED').pop();
  assert.ok(row, '应写一条 GROUP_SUSPENDED 审计');
  assert.equal(row.target, 'PG-001');
  assert.match(row.detail, /材料合同未签约/);
  assert.match(row.detail, /"byAdmin":true/);
});

test('suspend：重复停组 → 409 ALREADY_SUSPENDED，且不刷新 suspendedAt', () => {
  const engine = makeEngine();
  const token = mint(engine, 'usr-admin');
  assert.equal(POST(engine, '/api/v2/group/PG-001/suspend', token, { reason: '材料合同未签约' }).status, 200);
  const firstAt = groupOf(engine, 'PG-001').suspendedAt;

  const again = POST(engine, '/api/v2/group/PG-001/suspend', token, { reason: '再来一次' });
  assert.equal(again.status, 409);
  assert.equal(again.body.errCode, 'ALREADY_SUSPENDED');

  const g = groupOf(engine, 'PG-001');
  assert.equal(g.suspendedAt, firstAt, '幂等：不得刷新停组时间');
  assert.equal(g.suspendedReason, '材料合同未签约', '幂等：不得改写原因');
  assert.equal(engine.d.audit.filter((a) => a.action === 'GROUP_SUSPENDED').length, 1, '幂等：不得重复写审计');
});

test('suspend：终态组（CLOSED）→ 409 GROUP_TERMINAL（自停保护）', () => {
  const engine = makeEngine();
  const token = mint(engine, 'usr-admin');
  // 种子 PG-011 = CLOSED（groupStatusFor: k % 11 === 0）
  assert.equal(groupOf(engine, 'PG-011').status, 'CLOSED');

  const r = POST(engine, '/api/v2/group/PG-011/suspend', token, { reason: '想停归档组' });
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'GROUP_TERMINAL');
  assert.equal(isGroupSuspended(engine.d, 'PG-011'), false);
});

test('suspend：已封存组 → 409 GROUP_SEALED（封存后不可改访问口径）', () => {
  const engine = makeEngine();
  const token = mint(engine, 'usr-admin');
  // 封存只写 sealedAt / sealedPackageId，**不改 status**（flow.js:459-460），
  // 所以组仍是 COMPLETED —— 上面的 CLOSED 判断拦不住它，必须单独拦。
  const g = groupOf(engine, 'PG-001');
  g.sealedAt = NOW;
  g.sealedPackageId = 'seal-test';
  engine.d.sealedPackages = [{ id: 'seal-test', projectId: 'PG-001', sealedAt: NOW }];
  engine.rebuildV2();

  const r = POST(engine, '/api/v2/group/PG-001/suspend', token, { reason: '封存后还想停' });
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'GROUP_SEALED');
  // 关键：不能写任何冻结字段
  assert.equal(isGroupSuspended(engine.d, 'PG-001'), false);
  assert.equal(groupOf(engine, 'PG-001').groupStatus, undefined);
});

test('suspend：未封存组照常可停（封存保护不得误伤）', () => {
  const engine = makeEngine();
  const token = mint(engine, 'usr-admin');
  assert.equal(groupOf(engine, 'PG-001').sealedPackageId, undefined);

  const r = POST(engine, '/api/v2/group/PG-001/suspend', token, { reason: '常规停组' });
  assert.equal(r.status, 200);
  assert.equal(isGroupSuspended(engine.d, 'PG-001'), true);
});

/* =========================================================================
 * 四、POST /api/v2/group/{code}/resume
 * ========================================================================= */

test('resume：清除 groupStatus，isGroupSuspended 为 false，status 仍是原值', () => {
  const engine = makeEngine();
  const token = mint(engine, 'usr-admin');
  // 用 WARRANTY 组（PG-008）验：resume 不得把「维保中」洗成「施工中」
  assert.equal(groupOf(engine, 'PG-008').status, 'WARRANTY');
  assert.equal(POST(engine, '/api/v2/group/PG-008/suspend', token, { reason: '材料合同未签约' }).status, 200);
  assert.equal(isGroupSuspended(engine.d, 'PG-008'), true);

  const r = POST(engine, '/api/v2/group/PG-008/resume', token, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.suspended, false);

  const g = groupOf(engine, 'PG-008');
  assert.equal(Object.prototype.hasOwnProperty.call(g, 'groupStatus'), false,
    'groupStatus 必须被删除，而不是置成 ACTIVE/空串');
  assert.equal(isGroupSuspended(engine.d, 'PG-008'), false);
  assert.equal(g.status, 'WARRANTY', 'resume 后 status 仍是原值（停组期间从未动过）');
  assert.equal(g.statusLabel, '维保中');
  assert.equal(g.resumedBy, 'usr-admin');
  assert.equal(g.resumedAt, NOW);
  // 停组痕迹保留，供屏 41 事后追溯
  assert.equal(g.suspendedReason, '材料合同未签约');
  assert.equal(r.body.data.group.groupStatus, 'WARRANTY', '无冻结态时 groupStatus 回落到生命周期状态');

  const row = engine.d.audit.filter((a) => a.action === 'GROUP_RESUMED').pop();
  assert.ok(row, '应写一条 GROUP_RESUMED 审计');
  assert.equal(row.target, 'PG-008');
  assert.match(row.detail, /"byAdmin":true/);
});

test('resume：已封存组 → 409 GROUP_SEALED（与 suspend 对称）', () => {
  const engine = makeEngine();
  const token = mint(engine, 'usr-admin');
  // 先正常停组，再给组打上封存标记：模拟「停组后又被封存」的历史数据
  assert.equal(POST(engine, '/api/v2/group/PG-001/suspend', token, { reason: '先停' }).status, 200);
  assert.equal(isGroupSuspended(engine.d, 'PG-001'), true);

  const g = groupOf(engine, 'PG-001');
  g.sealedAt = NOW;
  g.sealedPackageId = 'seal-test';
  engine.d.sealedPackages = [{ id: 'seal-test', projectId: 'PG-001', sealedAt: NOW }];
  engine.rebuildV2();

  const r = POST(engine, '/api/v2/group/PG-001/resume', token, {});
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'GROUP_SEALED');
  // 关键：冻结态必须原样保留，不能被 delete
  assert.equal(isGroupSuspended(engine.d, 'PG-001'), true, 'resume 被拒后不得删除 groupStatus');
  assert.ok(groupOf(engine, 'PG-001').suspendedReason, '停组痕迹仍在');
});

test('resume：未停组就恢复 → 409 NOT_SUSPENDED', () => {
  const engine = makeEngine();
  const token = mint(engine, 'usr-admin');
  const r = POST(engine, '/api/v2/group/PG-001/resume', token, {});
  assert.equal(r.status, 409);
  assert.equal(r.body.errCode, 'NOT_SUSPENDED');
});

test('resume：仅 ADMIN（PMA 403），组不存在 404', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'usr-admin');
  const pma = mint(engine, 'gacct-pma-001');
  assert.equal(POST(engine, '/api/v2/group/PG-001/suspend', admin, { reason: '材料合同未签约' }).status, 200);

  const denied = POST(engine, '/api/v2/group/PG-001/resume', pma, {});
  assert.equal(denied.status, 403);
  assert.equal(denied.body.errCode, 'PERMISSION_DENIED');
  assert.equal(isGroupSuspended(engine.d, 'PG-001'), true, '被拒的 resume 不得解冻');

  const nf = POST(engine, '/api/v2/group/PG-999/resume', admin, {});
  assert.equal(nf.status, 404);
  assert.equal(nf.body.errCode, 'GROUP_NOT_FOUND');
});

/* =========================================================================
 * 五、端到端：停组真的能拦住业务写端点，恢复后放行
 * ========================================================================= */

test('端到端：停组 → 业务写端点 403 GROUP_SUSPENDED；恢复 → 200', () => {
  const engine = makeEngine();
  const admin = mint(engine, 'usr-admin');
  const owner = mint(engine, 'gacct-own-001');

  // 选「预算定档」作探针：它是需要该组写权限的端点（仅本组业主/ADMIN 可调），
  // 且停组检查放在身份判定之前 —— 正是 M4 要拦的「登录着、服务别的组、回头操作已停组」场景。
  const tier = (token) => POST(engine, '/api/v2/budget/window/PG-001/tier', token, { tierKey: TIER_KEYS[0] });

  const before = tier(owner);
  assert.equal(before.status, 200, `停组前应可定档：${JSON.stringify(before.body)}`);

  assert.equal(POST(engine, '/api/v2/group/PG-001/suspend', admin, { reason: '材料合同未签约' }).status, 200);

  const blocked = tier(owner);
  assert.equal(blocked.status, 403, '停组期间组级写操作必须被拒');
  assert.equal(blocked.body.errCode, 'GROUP_SUSPENDED');
  // 读端点同口径冻结（看板不下发）
  const readBlocked = GET(engine, '/api/v2/group/PG-001/week-cards', owner);
  assert.equal(readBlocked.status, 403);
  assert.equal(readBlocked.body.errCode, 'GROUP_SUSPENDED');

  assert.equal(POST(engine, '/api/v2/group/PG-001/resume', admin, {}).status, 200);

  const after = tier(owner);
  assert.equal(after.status, 200, `恢复后应重新放行：${JSON.stringify(after.body)}`);
  assert.equal(GET(engine, '/api/v2/group/PG-001/week-cards', owner).status, 200);
});
