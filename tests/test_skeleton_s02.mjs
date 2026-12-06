/**
 * 屏 02「项目组激活 / 立项」纯函数测试（25 项）
 *
 * 为什么单独挑屏 02：
 *   这屏是整套 UI 里状态分支最密的一块——一个项目组从「拿到 6 位码」到「立项通过」
 *   要经过 code / nocode / form / pending / approved 五个互斥态，每个态还分
 *   管理员视角（只读）与本人视角（可操作），文案、按钮、步骤条三者必须同步。
 *   一旦错位，用户会看到一个「点不动的按钮」或「永远等不到的下一步」。
 *
 * 测试重点不是文案好不好看，而是：
 *   ① 状态判定互斥且无遗漏（s02ModeOf）
 *   ② 待办优先级的排序真的把「现在能动的事」排在前面（pickS02Group）
 *   ③ 管理员视角一律 disabled（防越权操作被前端放行）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSkeleton, plain } from './helpers/skeleton_sandbox.mjs';

const { fn, val } = loadSkeleton();

/* ==========================================================================
 * s02ModeOf：五态判定
 * ======================================================================== */

test('s02ModeOf · 非本屏角色 → perm（先于任何数据判断）', () => {
  const f = fn('s02ModeOf');
  for (const r of ['OWNER', 'DESIGN', 'SUPPLIER', '', null, undefined]) {
    assert.equal(f(r, { registration: { hasPendingCode: true } }), 'perm', `${r} 应无权限`);
  }
});

test('s02ModeOf · 角色合法但无组 → empty', () => {
  const f = fn('s02ModeOf');
  assert.equal(f('PROJECT_ADMIN', null), 'empty');
  assert.equal(f('ADMIN', undefined), 'empty');
});

test('s02ModeOf · 已通过 → approved（优先级最高，压过其余字段）', () => {
  const f = fn('s02ModeOf');
  // 即使没有 activatedAt / submittedAt，只要 APPROVED 就是终态
  assert.equal(f('PROJECT_ADMIN', { registration: { reviewStatus: 'APPROVED' } }), 'approved');
  // 即使还带未用凭证，也仍是 approved——不许倒回可激活态
  assert.equal(
    f('PROJECT_ADMIN', { registration: { reviewStatus: 'APPROVED', hasPendingCode: true, activatedAt: null } }),
    'approved',
  );
});

test('s02ModeOf · 未激活：有凭证 → code，无凭证 → nocode', () => {
  const f = fn('s02ModeOf');
  assert.equal(f('PROJECT_ADMIN', { registration: { hasPendingCode: true } }), 'code');
  assert.equal(f('PROJECT_ADMIN', { registration: { hasPendingCode: false } }), 'nocode');
  assert.equal(f('PROJECT_ADMIN', { registration: {} }), 'nocode');
});

test('s02ModeOf · 已激活：驳回 → form，未提交 → form，已提交 → pending', () => {
  const f = fn('s02ModeOf');
  const base = { activatedAt: '2026-12-01T00:00:00Z' };
  assert.equal(f('PROJECT_ADMIN', { registration: { ...base, reviewStatus: 'REJECTED' } }), 'form');
  assert.equal(f('PROJECT_ADMIN', { registration: { ...base, submittedAt: null } }), 'form');
  assert.equal(f('PROJECT_ADMIN', { registration: { ...base, submittedAt: '2026-12-02T00:00:00Z' } }), 'pending');
});

test('s02ModeOf · registration 整个缺失时不崩，落到 nocode', () => {
  const f = fn('s02ModeOf');
  assert.equal(f('PROJECT_ADMIN', {}), 'nocode');
  assert.equal(f('PROJECT_ADMIN', { registration: null }), 'nocode');
});

/* ==========================================================================
 * pickS02Group：待办排序（这屏最容易被「编号最小的组」掩盖真实待办）
 * ======================================================================== */

test('pickS02Group · 只挑 DRAFT 组，非 DRAFT 一律不选', () => {
  const f = fn('pickS02Group');
  assert.equal(f([]), null);
  assert.equal(f([{ code: 'PG-001', status: 'ACTIVE' }]), null);
  assert.equal(f([{ code: 'PG-001', status: 'COMPLETED' }, { code: 'PG-002', status: 'CLOSED' }]), null);
  // null 元素不崩
  assert.equal(f([null, undefined, { code: 'PG-003', status: 'DRAFT' }]).code, 'PG-003');
});

test('pickS02Group · 有未用凭证的组排最前（能立刻激活的优先）', () => {
  const f = fn('pickS02Group');
  const items = [
    { code: 'PG-032', status: 'DRAFT', createdAt: '2026-12-05T00:00:00Z', registration: { submittedAt: '2026-12-05T01:00:00Z' } },
    { code: 'PG-033', status: 'DRAFT', createdAt: '2026-12-04T00:00:00Z', registration: { hasPendingCode: true } },
  ];
  // PG-032 更晚创建，但只是「等审核」；PG-033 有码能立刻激活 → 必须选 033
  assert.equal(f(items).code, 'PG-033');
});

test('pickS02Group · 被驳回的组优先于「等审核」的组（等我改 > 等别人）', () => {
  const f = fn('pickS02Group');
  const items = [
    { code: 'PG-001', status: 'DRAFT', registration: { submittedAt: '2026-12-05T00:00:00Z' } },
    { code: 'PG-002', status: 'DRAFT', registration: { activatedAt: '2026-12-01T00:00:00Z', reviewStatus: 'REJECTED' } },
  ];
  assert.equal(f(items).code, 'PG-002');
});

test('pickS02Group · 已通过的组排最后（纯终态展示）', () => {
  const f = fn('pickS02Group');
  const items = [
    { code: 'PG-001', status: 'DRAFT', registration: { reviewStatus: 'APPROVED' } },
    { code: 'PG-002', status: 'DRAFT', registration: {} },
  ];
  assert.equal(f(items).code, 'PG-002');
});

test('pickS02Group · 同优先级时最新建组优先（新码还在有效期内）', () => {
  const f = fn('pickS02Group');
  const items = [
    { code: 'PG-032', status: 'DRAFT', createdAt: '2026-12-01T00:00:00Z', registration: { hasPendingCode: true } },
    { code: 'PG-033', status: 'DRAFT', createdAt: '2026-12-05T00:00:00Z', registration: { hasPendingCode: true } },
  ];
  assert.equal(f(items).code, 'PG-033');
});

test('pickS02Group · createdAt 缺失/非法时退到 code 降序，不抛异常', () => {
  const f = fn('pickS02Group');
  const items = [
    { code: 'PG-001', status: 'DRAFT', registration: { hasPendingCode: true } },
    { code: 'PG-009', status: 'DRAFT', registration: { hasPendingCode: true } },
  ];
  assert.equal(f(items).code, 'PG-009');
  // createdAt 是垃圾字符串也不崩
  const junk = [
    { code: 'PG-001', status: 'DRAFT', createdAt: 'not-a-date' },
    { code: 'PG-002', status: 'DRAFT', createdAt: 'garbage' },
  ];
  assert.ok(f(junk));
});

/* ==========================================================================
 * s02StepPlan / s02ButtonPlan / s02CodeState：同一 mode 的三处映射必须同步
 * ======================================================================== */

test('s02StepPlan · 非流程态（perm/empty/fail/loading）步骤条全空', () => {
  const f = fn('s02StepPlan');
  for (const m of ['perm', 'empty', 'fail', 'loading', 'unknown-mode']) {
    const out = f(m, null);
    assert.equal(out.length, 3, `${m} 应始终 3 步`);
    for (const s of out) {
      assert.equal(s.cls, '');
      assert.equal(s.text, '—');
    }
  }
});

test('s02StepPlan · code 态：第 1 步高亮「待核验」，后两步待处理', () => {
  const f = fn('s02StepPlan');
  const out = plain(f('code', null));
  assert.deepEqual(out.map((s) => s.text), ['待核验', '待处理', '待处理']);
  assert.deepEqual(out.map((s) => s.cls), ['on', '', '']);
});

test('s02StepPlan · nocode 态：第 1 步「未分配凭证」且不高亮', () => {
  const f = fn('s02StepPlan');
  const out = plain(f('nocode', null));
  assert.equal(out[0].text, '未分配凭证');
  assert.equal(out[0].cls, '', '没凭证时不该高亮，因为用户此刻无事可做');
});

test('s02StepPlan · form 态区分「被驳回」与「首次填写」', () => {
  const f = fn('s02StepPlan');
  const first = plain(f('form', { reviewStatus: 'DRAFT' }));
  assert.deepEqual(first.map((s) => s.text), ['已完成', '进行中', '待处理']);

  const back = plain(f('form', { reviewStatus: 'REJECTED' }));
  assert.deepEqual(back.map((s) => s.text), ['已完成', '需修改', '已驳回']);
  assert.equal(back[1].cls, 'on', '需修改这一步要高亮');
});

test('s02StepPlan · pending / approved 前三步全 done', () => {
  const f = fn('s02StepPlan');
  const pend = plain(f('pending', null));
  assert.deepEqual(pend.map((s) => s.cls), ['done', 'done', 'on']);
  assert.equal(pend[2].text, '审核中');

  const appr = plain(f('approved', null));
  assert.deepEqual(appr.map((s) => s.cls), ['done', 'done', 'done']);
  assert.equal(appr[2].text, '已通过');
});

test('s02ButtonPlan · 管理员视角在所有可操作态一律 disabled（防越权）', () => {
  const f = fn('s02ButtonPlan');
  // code / form 是仅有的两个「本人可操作」态；管理员进来必须禁用
  const code = f('code', true, false);
  assert.equal(code.disabled, true, '管理员不能替 PMA 激活');
  assert.match(code.text, /需本组项目管理员/);

  const form = f('form', true, false);
  assert.equal(form.disabled, true, '管理员不能替 PMA 提交立项');
  assert.match(form.text, /需本组项目管理员/);
});

test('s02ButtonPlan · 本人视角：code 可激活，form 按是否驳回换文案', () => {
  const f = fn('s02ButtonPlan');
  const code = f('code', false, false);
  assert.equal(code.disabled, false);
  assert.equal(code.text, '激活项目组');

  assert.equal(f('form', false, false).text, '提交立项');
  assert.equal(f('form', false, true).text, '重新提交');
});

test('s02ButtonPlan · 等待类状态全 disabled，且文案说明在等谁', () => {
  const f = fn('s02ButtonPlan');
  assert.equal(f('pending', false).text, '等待平台审核');
  assert.equal(f('pending', false).disabled, true);
  assert.equal(f('approved', false).text, '等待平台启动');
  assert.equal(f('nocode', false).text, '等待平台下发凭证');
  assert.equal(f('nocode', false).disabled, true);
});

test('s02ButtonPlan · 兜底分支整体隐藏而非显示一个禁用按钮', () => {
  const f = fn('s02ButtonPlan');
  const out = f('perm', false, false);
  assert.equal(out.hidden, true, '无权限时按钮应隐藏，不给出可点错觉');
  assert.equal(out.disabled, true);
});

test('s02CodeState · 凭证状态与 mode 一一对应', () => {
  const f = fn('s02CodeState');
  for (const m of ['perm', 'empty', 'fail', 'loading']) assert.equal(f(m, null), '—');
  assert.equal(f('code', {}), '待核验（未使用）');
  assert.equal(f('nocode', {}), '未分配');
  // 已激活：显示「已使用 · 时间」
  const used = f('form', { activatedAt: '2026-12-06T07:37:00.000Z' });
  assert.match(used, /^已使用 · /);
  // 边界（现状，已知并接受）：mode==='code' 时函数提前返回，不看 activatedAt。
  // 即「mode 说还有码、数据说已激活」这种自相矛盾的脏数据，会显示「待核验」。
  // 不改的理由：mode 由 s02ModeOf 从同一份 registration 推出，两者不会分叉；
  // 真分叉说明后端数据本身错了，前端强行挑一个反而掩盖问题。
  assert.equal(f('code', { activatedAt: '2026-12-06T07:37:00.000Z' }), '待核验（未使用）');
});

/* ==========================================================================
 * s02HintText / s02ErrText / s02AutoName
 * ======================================================================== */

test('s02HintText · 管理员视角的提示必须点明「不能操作」', () => {
  const f = fn('s02HintText');
  // 三种可操作态各有说法（只能查看 / 只做查看 / 只能查看），
  // 真正要守的是同一个语义：管理员进来看得见但动不了。
  for (const m of ['code', 'nocode', 'form']) {
    const t = f(m, true, false);
    assert.match(t, /管理员/, `${m} 管理员提示应点明当前身份`);
    assert.match(t, /只能查看|只做查看/, `${m} 管理员提示应说明只能看：${t}`);
  }
});

test('s02HintText · 未分配凭证时说明「为什么不给输入框」', () => {
  const f = fn('s02HintText');
  const t = f('nocode', false, false);
  assert.match(t, /输任何码都不会成功/, '要让用户明白没有凭证时输入无意义');
});

test('s02HintText · 驳回后重提会清空上一轮结论（有心理预期）', () => {
  const f = fn('s02HintText');
  assert.match(f('form', false, true), /清空上一轮的驳回结论/);
});

test('s02HintText · 各 mode 都有非空文案，不出现 undefined', () => {
  const f = fn('s02HintText');
  for (const m of ['code', 'nocode', 'form', 'pending', 'approved', 'perm', 'empty', 'weird']) {
    const t = f(m, false, false);
    assert.equal(typeof t, 'string');
    assert.ok(t.length > 0, `${m} 不应空`);
    assert.equal(/undefined/.test(t), false, `${m} 产出含 undefined：${t}`);
  }
});

test('s02ErrText · 已知码走本地文案表，未知码透传后端原话', () => {
  const f = fn('s02ErrText');
  assert.equal(f({ code: 'INVALID_CODE' }), '验证码不正确，请核对平台管理员下发的 6 位数字');
  assert.equal(f({ code: 'CODE_EXPIRED' }), '验证码已过期，请联系平台管理员重新生成');
  // 未知码 → 用 message
  assert.equal(f({ code: 'SOMETHING_NEW', message: '后端新说法' }), '后端新说法');
  // 什么都没有 → 兜底，不显示 undefined
  assert.equal(f(null), '操作失败，请稍后重试');
  assert.equal(f({}), '操作失败，请稍后重试');
});

test('s02ErrText · REGISTRATION_ALREADY_SUBMITTED 优先透传后端 message', () => {
  const f = fn('s02ErrText');
  // 这个码后端会按「待审 / 已通过」给两种说法，前端不许归纳成一句
  assert.equal(
    f({ code: 'REGISTRATION_ALREADY_SUBMITTED', message: '资料已通过审核，无需重复提交' }),
    '资料已通过审核，无需重复提交',
  );
  // 没有 message 时退回本地表
  assert.equal(f({ code: 'REGISTRATION_ALREADY_SUBMITTED' }), '立项资料已提交，请等待平台审核');
});

test('s02AutoName · 自动生成的组名判定（用于决定「提交时是否要用户改名」）', () => {
  const f = fn('s02AutoName');
  assert.equal(f('', '123456'), true, '空名视为自动生成');
  assert.equal(f(null, '123456'), true);
  // 形如「123456全屋整装项目组」→ 仍是自动名
  assert.equal(f('123456全屋整装项目组', '123456'), true);
  // 用户自己起的名字 → 不是自动名
  assert.equal(f('张三家全屋整装项目组', '123456'), false);
  assert.equal(f('自定义项目名', '123456'), false);
  // 前缀是码但结尾不是「全屋整装项目组」→ 不是自动名（用户改过尾部）
  assert.equal(f('123456全屋整装项目组A', '123456'), false);
});

test('S02_ROLES 常量本身不许被放宽（非 PMA/ADMIN 不得进入本屏流程）', () => {
  // 期望值写死，不从常量读——见 helpers 顶部「坑 ③」
  assert.deepEqual(plain(val('S02_ROLES')), ['PROJECT_ADMIN', 'ADMIN']);
});
