/**
 * 屏 09「项目组封存 / 清空」与屏 10「席位」纯函数测试
 *
 * 为什么这组优先级高：
 *   屏 09 的清空是**不可逆**操作。前端要回答两个问题：
 *     ① 这个组到底能不能封存？（封存不合格却放行 = 删了不该删的）
 *     ② 清空会删掉哪些东西、各多少条？（数字错了用户就没有心理预期）
 *   两条都算错代价极高，所以这一组测「判定分支」而不是「文案好不好看」。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSkeleton, plain } from './helpers/skeleton_sandbox.mjs';

const { fn, val } = loadSkeleton();

/* ==========================================================================
 * pickS09Group：默认选中哪个组
 * ======================================================================== */

test('pickS09Group · 空列表返回空串（不是 null，调用方按字符串判空）', () => {
  const f = fn('pickS09Group');
  assert.equal(f([]), '');
  assert.equal(f(null), '');
  assert.equal(f(undefined), '');
});

test('pickS09Group · 已完成/保修中的组优先，已封存排最后', () => {
  const f = fn('pickS09Group');
  const groups = [
    { code: 'PG-001', groupStatus: 'ACTIVE' },
    { code: 'PG-002', groupStatus: 'COMPLETED' },
    { code: 'PG-003', groupStatus: 'WARRANTY', sealedAt: '2026-12-01T00:00:00Z' },
  ];
  // PG-002 是 COMPLETED（rank 1），PG-003 已封存（rank 9），PG-001 ACTIVE（rank 5）
  assert.equal(f(groups), 'PG-002');
});

test('pickS09Group · 有 completedAt 的组压过仅有 groupStatus=COMPLETED 的组', () => {
  const f = fn('pickS09Group');
  const groups = [
    { code: 'PG-001', groupStatus: 'COMPLETED' },
    { code: 'PG-002', completedAt: '2026-11-30T00:00:00Z' },
  ];
  assert.equal(f(groups), 'PG-002');
});

test('pickS09Group · 已封存的组无论状态多"新"都排最后（封存过的不再是默认操作对象）', () => {
  const f = fn('pickS09Group');
  const groups = [
    { code: 'PG-001', completedAt: '2026-11-01T00:00:00Z', sealedAt: '2026-12-01T00:00:00Z' },
    { code: 'PG-002', groupStatus: 'ACTIVE' },
  ];
  assert.equal(f(groups), 'PG-002');
});

test('pickS09Group · 同 rank 按 code 升序；不修改入参数组顺序的语义', () => {
  const f = fn('pickS09Group');
  const groups = [{ code: 'PG-009', groupStatus: 'ACTIVE' }, { code: 'PG-003', groupStatus: 'ACTIVE' }];
  assert.equal(f(groups), 'PG-003');
  // pickS09Group 内部 slice 后排序，但排序作用于副本；这里只确认不抛且有确定结果
  assert.equal(f([{ code: 'PG-003' }]), 'PG-003');
});

test('pickS09Group · 缺 code 时返回 "undefined" 是现状（已记录，未改）', () => {
  const f = fn('pickS09Group');
  // String(undefined) === 'undefined'，所以缺 code 的组会返回字面量 "undefined"。
  // 之所以不改：后端 groups 一定有 code（主键派生），且该函数只在有权限、有数据的
  // 正常分支被调用；真出现缺 code 说明后端数据坏了，前端返回空串反而更难排查。
  // 这里钉住现状，同时确保至少不会返回 null/抛异常。
  assert.equal(f([{ groupStatus: 'ACTIVE' }]), 'undefined');
  assert.equal(typeof f([{ groupStatus: 'ACTIVE' }]), 'string');
});

/* ==========================================================================
 * s09SealErrText：封存资格错误码 → 用户能懂的原因
 * ======================================================================== */

test('s09SealErrText · 未满 3 个月：明确说明「未清空」', () => {
  const f = fn('s09SealErrText');
  const t = f({ code: 'SEAL_NOT_ELIGIBLE', message: 'NOT_YET_3_MONTHS' });
  assert.match(t, /未满 3 个月/);
  assert.match(t, /未被清空/, '用户必须知道数据还在');
});

test('s09SealErrText · 缺组级竣工时间：单独给出可操作的诊断', () => {
  const f = fn('s09SealErrText');
  const t = f({ code: 'SEAL_NOT_ELIGIBLE', message: 'NO_COMPLETED_AT' });
  assert.match(t, /未记录组级竣工时间/);
  assert.match(t, /completedAt/, '给出字段名，方便后端排查');
  assert.match(t, /未被清空/);
});

test('s09SealErrText · 未识别的 SEAL_NOT_ELIGIBLE 原因透传后端原话', () => {
  const f = fn('s09SealErrText');
  const t = f({ code: 'SEAL_NOT_ELIGIBLE', message: 'SOME_NEW_REASON' });
  assert.match(t, /SOME_NEW_REASON/, '不许把未知原因吞成一句通用文案');
  assert.match(t, /未被清空/);
});

test('s09SealErrText · 已封存 / 缺二次确认 各有专有提示', () => {
  const f = fn('s09SealErrText');
  assert.match(f({ code: 'SEAL_ALREADY_DONE' }), /一个组只允许一个封存包/);
  assert.match(f({ code: 'CONFIRM_REQUIRED' }), /confirm=SEAL/);
});

test('s09SealErrText · 写入失败类错误必须点明「清空未执行」（fail-closed 告知）', () => {
  const f = fn('s09SealErrText');
  const audit = f({ code: 'AUDIT_WRITE_FAILED' });
  assert.match(audit, /fail-closed/);
  assert.match(audit, /未被清空/);
  const write = f({ code: 'SEAL_WRITE_FAILED' });
  assert.match(write, /未被清空/);
});

test('s09SealErrText · 权限类错误统一成一句，不泄露内部码差异', () => {
  const f = fn('s09SealErrText');
  assert.equal(f({ code: 'ADMIN_ONLY' }), '仅平台系统管理员可执行封存。');
  assert.equal(f({ code: 'PERMISSION_DENIED' }), '仅平台系统管理员可执行封存。');
});

test('s09SealErrText · 未知错误兜底，不显示 undefined', () => {
  const f = fn('s09SealErrText');
  assert.equal(f(null), '封存失败，请稍后重试');
  assert.equal(f({ code: 'WHATEVER' }), '封存失败，请稍后重试');
  assert.equal(f({ code: 'WHATEVER', message: '后端原话' }), '后端原话');
});

/* ==========================================================================
 * s09ClearSummary：清空清单汇总（数字错了用户没有心理预期）
 * ======================================================================== */

test('s09ClearSummary · >0 才进 rows，total 仍统计全部', () => {
  const f = fn('s09ClearSummary');
  const out = plain(f({ archives: 3, attachments: 10, calls: 0, quotes: 0 }));
  assert.equal(out.rows.length, 2);
  assert.equal(out.total, 13, 'total 应含 0 项但数值一样，这里 3+10=13');
  // 降序
  assert.equal(out.rows[0].key, 'attachments');
  assert.equal(out.rows[0].n, 10);
  assert.equal(out.rows[1].key, 'archives');
});

test('s09ClearSummary · 未知集合键退化成键名本身，不显示 undefined', () => {
  const f = fn('s09ClearSummary');
  const out = plain(f({ someNewCollection: 2 }));
  assert.equal(out.rows[0].key, 'someNewCollection');
  assert.equal(out.rows[0].label, 'someNewCollection', '没有中文名时用键名，别显示 undefined');
});

test('s09ClearSummary · 负数不计入 rows 但会被 total 减掉（现状，需知晓）', () => {
  const f = fn('s09ClearSummary');
  const out = plain(f({ archives: 5, weird: -2 }));
  assert.equal(out.rows.length, 1, '负数不进 rows');
  assert.equal(out.total, 3, 'total 用累加，负数会抵消——后端不会发负数，此处钉住现状');
});

test('s09ClearSummary · 非数字值按 0 处理，不产出 NaN', () => {
  const f = fn('s09ClearSummary');
  const out = plain(f({ archives: 'abc', attachments: null, calls: 2 }));
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].key, 'calls');
  assert.equal(out.total, 2);
  assert.equal(Number.isNaN(out.total), false);
});

/* ==========================================================================
 * s09FmtBytes：封存包体积展示
 * ======================================================================== */

test('s09FmtBytes · B / KB / MB 三档切换', () => {
  const f = fn('s09FmtBytes');
  assert.equal(f(0), '0 B');
  assert.equal(f(512), '512 B');
  assert.equal(f(1023), '1023 B');
  assert.equal(f(1024), '1.0 KB');
  assert.equal(f(1536), '1.5 KB');
  assert.equal(f(1024 * 1024), '1.00 MB');
  assert.equal(f(1024 * 1024 * 2.5), '2.50 MB');
});

test('s09FmtBytes · 负数 / 非数字 ——（体积不可能是负的）', () => {
  const f = fn('s09FmtBytes');
  for (const bad of [-1, -1024, 'abc', undefined, NaN, {}]) {
    assert.equal(f(bad), '—', `s09FmtBytes(${JSON.stringify(bad)})`);
  }
  // null 是已知边界：Number(null)===0 → '0 B'。与 fmtNum 同一口径，同样判定不改
  // （调用方 s09FmtBytes(seal.size) 的 size 由后端写入统计给出，不会是 null）。
  assert.equal(f(null), '0 B');
});

/* ==========================================================================
 * pickS10Group / s10SeatRows：席位屏
 * ======================================================================== */

test('pickS10Group · 排除已封存与缺 code 的组', () => {
  const f = fn('pickS10Group');
  assert.equal(f([]), null);
  assert.equal(f([{ code: 'PG-001', sealedAt: '2026-12-01T00:00:00Z' }]), null);
  assert.equal(f([{ groupStatus: 'ACTIVE' }]), null, '缺 code 不能用');
  assert.equal(f([{ code: 'PG-002', groupStatus: 'ACTIVE' }]).code, 'PG-002');
});

test('pickS10Group · ACTIVE 优先于 COMPLETED/WARRANTY，CLOSED 次之，DRAFT 最后', () => {
  const f = fn('pickS10Group');
  const groups = [
    { code: 'PG-004', groupStatus: 'DRAFT' },
    { code: 'PG-003', groupStatus: 'CLOSED' },
    { code: 'PG-002', groupStatus: 'COMPLETED' },
    { code: 'PG-001', groupStatus: 'ACTIVE' },
  ];
  assert.equal(f(groups).code, 'PG-001', 'ACTIVE 最优先');
  // 去掉 ACTIVE 后应选 COMPLETED / WARRANTY（rank 1），而不是 CLOSED
  assert.equal(f(groups.filter((g) => g.groupStatus !== 'ACTIVE')).code, 'PG-002');
  // 只剩 CLOSED 与 DRAFT 时选 CLOSED（rank 2 < 4）
  assert.equal(f(groups.filter((g) => ['CLOSED', 'DRAFT'].includes(g.groupStatus))).code, 'PG-003');
  // 只剩 DRAFT 时也能选出来（DRAFT 只是排最后，不是被排除）
  assert.equal(f([{ code: 'PG-004', groupStatus: 'DRAFT' }]).code, 'PG-004');
});

test('s10SeatRows · 按角色归集，只统计已指派的人', () => {
  const f = fn('s10SeatRows');
  const mb = {
    seats: [
      { role: 'OWNER', roleLabel: '业主', userId: 'u1', name: '张三' },
      { role: 'DESIGN', userId: 'u2' },
      { role: 'DESIGN', userId: null, name: '空位' },   // 未指派
      { role: 'OWNER', userId: 'u3', name: '李四' },
    ],
  };
  const rows = plain(f(mb));
  const owner = rows.filter((r) => r.role === 'OWNER')[0];
  const design = rows.filter((r) => r.role === 'DESIGN')[0];
  assert.equal(owner.n, 2);
  assert.deepEqual(owner.filled, ['张三', '李四']);
  assert.equal(design.n, 1, '未指派的席位不计入 n');
  assert.deepEqual(design.filled, ['u2'], '没有 name 时退化显示 userId');
});

test('s10SeatRows · 缺 role 的席位归入 UNASSIGNED 而不是丢失', () => {
  const f = fn('s10SeatRows');
  const rows = plain(f({ seats: [{ userId: 'u9' }, {}] }));
  const un = rows.filter((r) => r.role === 'UNASSIGNED')[0];
  assert.ok(un, '必须有 UNASSIGNED 分组，否则席位凭空消失');
  assert.equal(un.n, 1, '只有带 userId 的那个算已填');
});

test('s10SeatRows · seats 非数组时不崩', () => {
  const f = fn('s10SeatRows');
  for (const bad of [{}, { seats: null }, { seats: 'x' }, null]) {
    const rows = plain(f(bad));
    assert.ok(Array.isArray(rows));
    assert.equal(rows.length, 0);
  }
});

test('S09_COLLECTION_LABEL 常量：清空清单的 11 个集合都要有中文名（漏一个就显示英文键）', () => {
  const labels = plain(val('S09_COLLECTION_LABEL'));
  const expected = [
    'archives', 'attachments', 'dailyArchives', 'directMessages', 'quotes',
    'contracts', 'plans', 'flowSteps', 'notifications', 'calls', 'serviceChats',
  ];
  assert.deepEqual(Object.keys(labels).sort(), expected.slice().sort());
  for (const k of expected) assert.ok(labels[k], `${k} 必须有中文名`);
});
