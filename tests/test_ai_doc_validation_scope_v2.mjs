/**
 * tests/test_ai_doc_validation_scope_v2.mjs · 每日归档「校验接线」范围回归
 *
 * ## 守什么
 *   runDailyArchive 在 recordWorkflowRun 的 detail.validation 里顺带跑一次
 *   AIDocAssist.validateDocs，注释写的是「体检本组档案」。旧实现传的是
 *   this.activeArchives()（全库活跃档案）：
 *     ① validateDocs 的 issues 含 docId / title，别组档案标题会写进本组执行记录
 *        （跨组信息暴露，前端/运维可直接从 aiWorkflowRuns 读到）；
 *     ② checked / issueCount / ok 是全库计数，「本组校验通过」这个结论不成立。
 *   修复口径与同函数定位本组档案一致：String(x.projectId) === groupCode。
 *
 * ## 反例设计
 *   别组（PG-002 / PG-003）造能稳定触发 DUP_TITLE 与 MISSING_FIELD 的档案，
 *   并显式断言「对全库跑 validateDocs 确实会报出这些别组标题」—— 即改回旧写法
 *   validation 必然带出别组信息、checked 必然等于全库条数，用例必挂。
 *   同时给一条正向用例：本组自身造同样的坏档案，validation 必须仍能报出，
 *   防止把校验「修成永远通过」。
 *
 * ## 口径边界
 *   不改 validation 的字段结构（ok / checked / issueCount / issues），
 *   不改 AIDocAssist.validateDocs 本身，不改归档主流程其它逻辑。
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

import { makeIsolatedEngine, artifactSnapshot, artifactRestore } from './helpers_v2.mjs';
import { validateDocs } from '../shared/ai_doc_assist.js';

const TODAY = '2026-12-09';
const GROUP = 'PG-001';
const OTHER = 'PG-002';
const THIRD = 'PG-003';
const NOW = '2026-12-09T10:30:00.000Z';        // 本地 18:30，归档时刻
// 用本地 Date 构造器造样本：不依赖运行机时区偏移，业务日语义恒定成立。
const LOCAL_NOON = new Date(2026, 11, 9, 10, 0, 0).toISOString();

const OTHER_TITLE = 'PG-002 · 别组专属结算底稿';
const THIRD_TITLE = 'PG-003 · 第三组专属验收底稿';
const SELF_TITLE = 'PG-001 · 本组待整改资料';
const OTHER_IDS = ['arc-other-dup-1', 'arc-other-dup-2', 'arc-other-missing'];
const SELF_IDS = ['arc-self-dup-1', 'arc-self-dup-2', 'arc-self-missing'];

let snap = null;
before(() => { snap = artifactSnapshot(); });
after(() => { artifactRestore(snap); });

const makeEngine = () => makeIsolatedEngine('aidoc_val_scope_', NOW);

/** 造一条本组（或指定组）当日交流窗口消息，保证归档走 nonempty 分支 */
function seedMessage(engine, o = {}) {
  const row = {
    id: o.id || 'dm-val-scope',
    from: 'gacct-own-001', to: 'gacct-pma-001',
    fromName: '业主', toName: '项目管理员',
    projectId: o.projectId || GROUP,
    content: o.content || '当日交流内容',
    attachmentIds: [],
    createdAt: o.createdAt || LOCAL_NOON,
    readAt: null, traceId: 't',
  };
  engine.d.directMessages.push(row);
  return row;
}

/** 造一条活跃档案：默认字段齐全（不产生 issue），按需用 title / status 制造 issue */
function archive(o = {}) {
  return {
    id: o.id,
    projectId: o.projectId || GROUP,
    type: o.type || 'settlement',
    typeLabel: '结算资料',
    title: o.title === undefined ? '常规档案' : o.title,
    version: o.version || 'V1.0',
    status: o.status || 'DRAFT',
    fileIds: [],
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  };
}

/** 某组活跃档案的条数（与修复口径同族：String(projectId) === groupCode） */
const groupArchives = (engine, code) => engine.activeArchives()
  .filter((x) => x && String(x.projectId) === code);

/** 该组最后一条成功的 daily_archive 执行记录 */
const lastRun = (engine, code) => {
  const rows = (engine.d.aiWorkflowRuns || []).filter(
    (x) => x && x.groupCode === code && x.kind === 'daily_archive' && x.ok === true,
  );
  return rows.length ? rows[rows.length - 1] : null;
};

const validationOf = (engine, code) => {
  const run = lastRun(engine, code);
  return run && run.detail ? run.detail.validation : null;
};

const runDaily = (engine, code) => engine.runDailyArchive({ groupCode: code, today: TODAY });

/** 别组坏档案：两条同组同类同版本同标题 → DUP_TITLE；一条缺 title → MISSING_FIELD */
function seedOtherIssues(engine, code, title, ids) {
  engine.d.archives.push(
    archive({ id: ids[0], projectId: code, type: 'settlement', title }),
    archive({ id: ids[1], projectId: code, type: 'settlement', title }),
    archive({ id: ids[2], projectId: code, type: 'budget', title: '' }),
  );
}

/** 本组坏档案（正向用例用）：与别组同款构造，但 projectId 属本组 */
function seedSelfIssues(engine) {
  engine.d.archives.push(
    archive({ id: SELF_IDS[0], projectId: GROUP, type: 'settlement', title: SELF_TITLE }),
    archive({ id: SELF_IDS[1], projectId: GROUP, type: 'settlement', title: SELF_TITLE }),
    archive({ id: SELF_IDS[2], projectId: GROUP, type: 'budget', title: '' }),
  );
}

/** 断言执行记录里不含别组的 docId / title（issues 与整段 detail 都查） */
function assertNoForeignLeak(validation, detail, foreignIds, foreignTitles) {
  const issuesText = JSON.stringify(validation.issues);
  for (const id of foreignIds) {
    assert.ok(!issuesText.includes(id), `validation.issues 不得含别组 docId ${id}`);
  }
  for (const t of foreignTitles) {
    assert.ok(!issuesText.includes(t), `validation.issues 不得含别组标题 ${t}`);
    assert.ok(!JSON.stringify(detail).includes(t), `整段 detail 不得含别组标题 ${t}`);
  }
  assert.ok(validation.issues.every((i) => !foreignIds.includes(i.docId)),
    'issues 里不得出现别组档案 id');
}


/* ==========================================================================
 * S-1 · 负例：别组带 issue 的档案不得进入本组执行记录
 * ========================================================================== */

test('S-1 别组档案带 issue：本组 validation 的 checked 只计本组，且不含别组 docId/title', () => {
  const engine = makeEngine();
  seedOtherIssues(engine, OTHER, OTHER_TITLE, OTHER_IDS);
  seedOtherIssues(engine, THIRD, THIRD_TITLE, ['arc-third-dup-1', 'arc-third-dup-2', 'arc-third-missing']);
  seedMessage(engine, { id: 'dm-s1' });
  engine.buildRuntimeIndex();

  const selfBefore = groupArchives(engine, GROUP).length;
  assert.ok(selfBefore > 0, '反例前提：本组应有种子档案（30 组 × 9 类）');

  const r = runDaily(engine, GROUP);
  assert.equal(r.archived, 1, `归档应成功：${JSON.stringify(r.details)}`);

  // 反例前提：对全库跑 validateDocs 确实会报出别组标题与别组 id —— 即旧写法必挂。
  const full = validateDocs(engine.activeArchives());
  assert.ok(full.checked > selfBefore, '反例前提：全库条数应远大于本组条数');
  assert.ok(full.issues.some((i) => i.docId === 'arc-other-dup-2' && i.code === 'DUP_TITLE'),
    '反例前提：别组重复标题应触发 DUP_TITLE');
  assert.ok(full.issues.some((i) => i.title === OTHER_TITLE),
    '反例前提：全库 issues 应含别组标题（旧写法会把它写进本组记录）');
  assert.ok(full.issues.some((i) => i.docId === 'arc-other-missing' && i.code === 'MISSING_FIELD'),
    '反例前提：别组缺 title 应触发 MISSING_FIELD');

  const run = lastRun(engine, GROUP);
  assert.ok(run, '应留下本组执行记录');
  const v = run.detail.validation;
  assert.ok(v, '归档成功分支必须写 validation');
  assert.deepEqual(Object.keys(v).sort(), ['checked', 'issueCount', 'issues', 'ok'],
    '字段结构不得变化：前端/运维按 ok/checked/issueCount/issues 读取');

  const selfAfter = groupArchives(engine, GROUP).length;
  assert.equal(selfAfter, selfBefore + 1, '本组应新建 1 条当日汇总档案');
  assert.equal(v.checked, selfAfter, 'checked 只计本组活跃档案（含当天新建的汇总档案）');
  assert.ok(v.checked < full.checked, 'checked 不得是全库计数');
  assert.equal(v.issueCount, validateDocs(groupArchives(engine, GROUP)).issues.length,
    'issueCount 应与「只对本组跑校验」的结果同源');
  assert.equal(v.issues.length, Math.min(20, v.issueCount), 'issues 仍按原逻辑截前 20 条');
  assert.equal(v.ok, true, '本组无问题时应判通过（结论必须以本组为准）');
  assert.equal(v.issueCount, 0);
  assert.deepEqual(v.issues, []);
  assertNoForeignLeak(v, run.detail,
    [...OTHER_IDS, 'arc-third-dup-1', 'arc-third-dup-2', 'arc-third-missing'],
    [OTHER_TITLE, THIRD_TITLE]);
});


/* ==========================================================================
 * S-2 · 正向：本组自身 issue 仍能被检出（没把校验修成永远通过）
 * ========================================================================== */

test('S-2 本组自身带 issue：validation 仍能报出本组 docId/code，且不掺别组信息', () => {
  const engine = makeEngine();
  seedSelfIssues(engine);
  seedOtherIssues(engine, OTHER, OTHER_TITLE, OTHER_IDS);
  seedMessage(engine, { id: 'dm-s2' });
  engine.buildRuntimeIndex();

  const r = runDaily(engine, GROUP);
  assert.equal(r.archived, 1, `归档应成功：${JSON.stringify(r.details)}`);

  const run = lastRun(engine, GROUP);
  assert.ok(run);
  const v = run.detail.validation;
  assert.ok(v);
  assert.equal(v.checked, groupArchives(engine, GROUP).length,
    'checked 仍只计本组活跃档案');
  assert.equal(v.ok, false, '本组有 issue 时必须判不通过');
  assert.ok(v.issueCount > 0, '本组 issue 不得被静默吞掉');
  assert.ok(v.issues.some((i) => i.docId === 'arc-self-dup-2' && i.code === 'DUP_TITLE'
    && i.title === SELF_TITLE), '本组重复标题应被检出');
  assert.ok(v.issues.some((i) => i.docId === 'arc-self-missing' && i.code === 'MISSING_FIELD'),
    '本组缺字段应被检出');

  // 与直接对本组跑 validateDocs 的结果同口径（issues 上限 20 条）
  const scoped = validateDocs(groupArchives(engine, GROUP));
  assert.equal(v.checked, scoped.checked);
  assert.equal(v.issueCount, scoped.issues.length);
  assert.equal(v.issues.length, Math.min(20, scoped.issues.length));

  assertNoForeignLeak(v, run.detail, OTHER_IDS, [OTHER_TITLE]);
});


/* ==========================================================================
 * S-3 · 双向：多组各自归档，各组的 validation 各自只体检本组
 * ========================================================================== */

test('S-3 三组分别归档：每组 checked 各计本组，跨组标题双向不外泄', () => {
  const engine = makeEngine();
  seedOtherIssues(engine, OTHER, OTHER_TITLE, OTHER_IDS);
  seedSelfIssues(engine);
  seedMessage(engine, { id: 'dm-s3-a', projectId: GROUP });
  seedMessage(engine, { id: 'dm-s3-b', projectId: OTHER });
  seedMessage(engine, { id: 'dm-s3-c', projectId: THIRD });
  engine.buildRuntimeIndex();

  for (const code of [GROUP, OTHER, THIRD]) {
    const r = runDaily(engine, code);
    assert.equal(r.archived, 1, `${code} 归档应成功：${JSON.stringify(r.details)}`);
  }

  const expected = new Map([GROUP, OTHER, THIRD].map((c) => [c, groupArchives(engine, c).length]));
  for (const code of [GROUP, OTHER, THIRD]) {
    const run = lastRun(engine, code);
    assert.ok(run, `${code} 应留有执行记录`);
    const v = run.detail.validation;
    assert.ok(v, `${code} 归档成功分支应写 validation`);
    assert.equal(v.checked, expected.get(code), `${code} 的 checked 应等于本组活跃档案数`);
    assert.ok(v.checked < engine.activeArchives().length, `${code} 不得用全库计数`);
  }

  // OTHER 组的记录里应能看到自己的标题，但看不到本组标题；反之亦然。
  const vSelf = validationOf(engine, GROUP);
  const vOther = validationOf(engine, OTHER);
  assert.ok(vSelf.issues.some((i) => i.title === SELF_TITLE), '本组自身 issue 仍应在本组记录里');
  assert.ok(vOther.issues.some((i) => i.title === OTHER_TITLE), '别组自身 issue 应在别组自己的记录里');
  assertNoForeignLeak(vSelf, lastRun(engine, GROUP).detail, OTHER_IDS, [OTHER_TITLE]);
  assertNoForeignLeak(vOther, lastRun(engine, OTHER).detail, SELF_IDS, [SELF_TITLE]);
});
