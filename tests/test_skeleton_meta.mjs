/**
 * 元数据驱动判定 / 席位 / 屏 08 / S14 消息 / 文件读取 纯函数测试
 *
 * 这一组的共同点：**判定依据来自后端 /api/meta**，前端不自己猜。
 * 所以测试重点是「meta 缺失/形状不对时的降级行为」——
 * 一旦退化成猜测，权限与文案就会和真值分叉。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSkeleton, plain } from './helpers/skeleton_sandbox.mjs';

const { fn, val } = loadSkeleton();

/* ==========================================================================
 * meta 驱动的角色/阶段判定
 * ======================================================================== */

test('isSeatedAs · 必须在成员列表里同时命中 userId 与 role', () => {
  const f = fn('isSeatedAs');
  const members = [
    { userId: 'u1', role: 'OWNER' },
    { userId: 'u2', role: 'DESIGN' },
  ];
  assert.equal(f(members, 'u1', 'OWNER'), true);
  // 人对了但角色不对 → 不行
  assert.equal(f(members, 'u1', 'DESIGN'), false);
  // 角色对了但人不对 → 不行
  assert.equal(f(members, 'u9', 'OWNER'), false);
  // 没有 meId → 一律 false（未登录不能充当任何席位）
  assert.equal(f(members, '', 'OWNER'), false);
  assert.equal(f(members, null, 'OWNER'), false);
  // 空列表/null 不崩
  assert.equal(f([], 'u1', 'OWNER'), false);
  assert.equal(f(null, 'u1', 'OWNER'), false);
});

test('metaStageOf · 按 key 取子阶段；取不到返回 null', () => {
  const f = fn('metaStageOf');
  const meta = { flowStages: { subStages: [{ key: 'S-05', label: '报价议价' }] } };
  assert.equal(f(meta, 'S-05').label, '报价议价');
  assert.equal(f(meta, 'S-99'), null);
  assert.equal(f(null, 'S-05'), null);
  assert.equal(f({}, 'S-05'), null);
  assert.equal(f({ flowStages: {} }, 'S-05'), null);
});

test('stageRolesOf · 阶段缺 ownerRoles 时返回空数组（不编造角色）', () => {
  const f = fn('stageRolesOf');
  const meta = { flowStages: { subStages: [{ key: 'S-05', ownerRoles: ['DESIGN', 'OWNER'] }, { key: 'S-06' }] } };
  assert.deepEqual(plain(f(meta, 'S-05')), ['DESIGN', 'OWNER']);
  assert.deepEqual(plain(f(meta, 'S-06')), []);
  assert.deepEqual(plain(f(meta, 'S-99')), []);
  assert.deepEqual(plain(f(null, 'S-05')), []);
});

test('roleCanSendQuote · 只认 meta 里 S-05 的 ownerRoles，不内置名单', () => {
  const f = fn('roleCanSendQuote');
  const meta = { flowStages: { mainSteps: [{ key: 'S-05', ownerRoles: ['DESIGN'] }] } };
  assert.equal(f(meta, 'DESIGN'), true);
  assert.equal(f(meta, 'OWNER'), false, '业主不在 S-05 ownerRoles 里就不能发报价');
  // meta 缺失 → 无人可发（fail-closed，不能默认放行）
  assert.equal(f(null, 'DESIGN'), false);
  assert.equal(f({}, 'DESIGN'), false);
  // 没有角色 → false
  assert.equal(f(meta, ''), false);
  assert.equal(f(meta, null), false);
});

test('roleLabelsText · 角色翻中文并用 / 连接；空列表明说「后端未配置」', () => {
  const f = fn('roleLabelsText');
  const meta = { roles: [{ key: 'DESIGN', label: '设计' }, { key: 'OWNER', label: '业主' }] };
  assert.equal(f(meta, ['DESIGN', 'OWNER']), '设计 / 业主');
  assert.equal(f(meta, []), '（后端未配置）');
  assert.equal(f(meta, null), '（后端未配置）');
  // 未知角色原样返回 code，不吞成「未知」
  assert.equal(f(meta, ['NEW_ROLE']), 'NEW_ROLE');
});

test('metaStateLabel / metaStageLabel · 优先 meta，其次原 key，最后 —', () => {
  const stateLabel = fn('metaStateLabel');
  const meta = {
    projectStates: [{ key: 'ACTIVE', label: '进行中' }],
    flowStages: { subStages: [{ key: 'S-05', label: '报价议价' }] },
  };
  assert.equal(stateLabel(meta, 'ACTIVE'), '进行中');
  assert.equal(stateLabel(meta, 'UNKNOWN_STATE'), 'UNKNOWN_STATE');
  assert.equal(stateLabel(null, 'ACTIVE'), 'ACTIVE');
  assert.equal(stateLabel(meta, ''), '—');
  assert.equal(stateLabel(null, null), '—');

  const stageLabel = fn('metaStageLabel');
  assert.equal(stageLabel(meta, 'S-05'), '报价议价');
  assert.equal(stageLabel(meta, 'S-99'), 'S-99');
  assert.equal(stageLabel(null, 'S-05'), 'S-05');
  assert.equal(stageLabel(meta, null), '—');
});

test('metaArchiveTypes · 返回副本（外部 push 不污染 meta 缓存）', () => {
  const f = fn('metaArchiveTypes');
  const meta = { archiveTypes: [{ type: 'drawings', label: '图纸' }] };
  const a = f(meta);
  assert.equal(a.length, 1);
  a.push({ type: 'HACK' });
  assert.equal(f(meta).length, 1, '必须是副本');
  // 非数组一律空数组
  assert.deepEqual(plain(f({ archiveTypes: 'x' })), []);
  assert.deepEqual(plain(f(null)), []);
  assert.deepEqual(plain(f({})), []);
});

/* ==========================================================================
 * getMeta：元数据取用与缓存（并发去重 + 失败不缓存）
 * ======================================================================== */

test('getMeta · 同一轮并发只发一次请求（pending 去重）', async () => {
  const { evalIn } = loadSkeleton();
  // 重置内部缓存，并注入可计数的 api
  evalIn('META.data = null; META.pending = null;');
  let calls = 0;
  evalIn('__apiCalls = 0; api = function(){ __apiCalls += 1; return Promise.resolve({ roles: [] }); };');
  const g = fn('getMeta');
  const [a, b, c] = await Promise.all([g(), g(), g()]);
  calls = evalIn('__apiCalls');
  assert.equal(calls, 1, '并发三次只应发一次请求');
  assert.equal(a, b);
  assert.equal(b, c);
});

test('getMeta · 命中缓存后不再请求', async () => {
  const { evalIn } = loadSkeleton();
  evalIn('META.data = null; META.pending = null; __apiCalls = 0; api = function(){ __apiCalls += 1; return Promise.resolve({ roles: [] }); };');
  const g = fn('getMeta');
  await g();
  const after1 = evalIn('__apiCalls');
  await g();
  await g();
  assert.equal(evalIn('__apiCalls'), after1, '缓存命中不应再发请求');
});

test('getMeta · 失败不写缓存，下次会重试', async () => {
  const { evalIn } = loadSkeleton();
  evalIn(`META.data = null; META.pending = null; __apiCalls = 0;
    api = function(){ __apiCalls += 1; return __apiCalls === 1 ? Promise.reject(new Error('boom')) : Promise.resolve({ roles: ['ok'] }); };`);
  const g = fn('getMeta');
  await assert.rejects(() => g(), /boom/);
  assert.equal(evalIn('__apiCalls'), 1);
  // 第二次应重新请求并成功
  const v = await g();
  assert.equal(evalIn('__apiCalls'), 2, '失败后必须重试，不能缓存错误');
  assert.deepEqual(plain(v.roles), ['ok']);
});

/* ==========================================================================
 * s08PmaName：从组员里取项目管理员姓名
 * ======================================================================== */

test('s08PmaName · 只认 PROJECT_ADMIN，取不到返回空串', () => {
  const { evalIn } = loadSkeleton();
  const f = fn('s08PmaName');
  evalIn(`S08.members = { 'PG-001': [
      { role: 'OWNER', name: '业主甲' },
      { role: 'PROJECT_ADMIN', name: '张三' }
    ], 'PG-002': [{ role: 'OWNER', name: '业主乙' }] };`);
  assert.equal(f('PG-001'), '张三');
  assert.equal(f('PG-002'), '', '没有 PMA 时返回空串（调用方按真值判）');
  assert.equal(f('PG-999'), '');
});

test('s08PmaName · 无 name 时退化用 userId', () => {
  const { evalIn } = loadSkeleton();
  const f = fn('s08PmaName');
  evalIn(`S08.members = { 'PG-003': [{ role: 'PROJECT_ADMIN', userId: 'pma-001' }] };`);
  assert.equal(f('PG-003'), 'pma-001');
});

/* ==========================================================================
 * S14 消息：取最新一条「申请」类消息
 * ======================================================================== */

test('s14ApplyOf · 只看带标记的消息，按 createdAt 取最新', () => {
  const { evalIn } = loadSkeleton();
  const f = fn('s14ApplyOf');
  const mark = val('S14_APPLY_MARK');
  evalIn(`S14.chat = [
    { content: '普通对话', createdAt: '2026-12-05T00:00:00Z' },
    { content: ${JSON.stringify(mark + ' 申请变更')}, projectId: 'PG-001', createdAt: '2026-12-01T00:00:00Z' },
    { content: ${JSON.stringify(mark + ' 再次申请')}, projectId: 'PG-001', createdAt: '2026-12-04T00:00:00Z' }
  ];`);
  const hit = plain(f('PG-001'));
  assert.match(hit.content, /再次申请/, '应取最新的那条');
});

test('s14ApplyOf · 不限定 projectId 的消息也算（全局申请）', () => {
  const { evalIn } = loadSkeleton();
  const f = fn('s14ApplyOf');
  const mark = val('S14_APPLY_MARK');
  evalIn(`S14.chat = [{ content: ${JSON.stringify(mark)}, createdAt: '2026-12-04T00:00:00Z' }];`);
  assert.ok(f('PG-001'), '无 projectId 的消息应对任意组可见');
});

test('s14ApplyOf · 别组的申请不能串过来', () => {
  const { evalIn } = loadSkeleton();
  const f = fn('s14ApplyOf');
  const mark = val('S14_APPLY_MARK');
  evalIn(`S14.chat = [{ content: ${JSON.stringify(mark)}, projectId: 'PG-999', createdAt: '2026-12-04T00:00:00Z' }];`);
  assert.equal(f('PG-001'), null, '跨组串数据是不可接受的信息泄露');
});

test('s14ApplyOf · 没有匹配 → null（不返回空对象）', () => {
  const { evalIn } = loadSkeleton();
  const f = fn('s14ApplyOf');
  evalIn('S14.chat = [];');
  assert.equal(f('PG-001'), null);
  evalIn('S14.chat = [{ content: "普通" }];');
  assert.equal(f('PG-001'), null);
});

/* ==========================================================================
 * readFileBase64：附件上传前的读取
 * ======================================================================== */

test('readFileBase64 · 剥掉 dataURL 前缀，只留 base64 体', async () => {
  const { ctx } = loadSkeleton();
  // 注入 FileReader 桩
  ctx.FileReader = class {
    readAsDataURL() {
      this.result = 'data:text/plain;base64,SGVsbG8=';
      this.onload();
    }
  };
  const f = fn('readFileBase64');
  const out = await f({ name: 'a.txt' });
  assert.equal(out, 'SGVsbG8=', '必须把 data:...;base64, 前缀剥掉，否则后端解码失败');
});

test('readFileBase64 · 读失败时 reject 带中文原因', async () => {
  const { ctx } = loadSkeleton();
  ctx.FileReader = class {
    readAsDataURL() {
      this.onerror();
    }
  };
  const f = fn('readFileBase64');
  await assert.rejects(() => f({}), /文件读取失败/);
});

test('readFileBase64 · 结果里没有逗号时原样返回（不吞掉内容）', async () => {
  const { ctx } = loadSkeleton();
  ctx.FileReader = class {
    readAsDataURL() {
      this.result = 'RAWDATA';
      this.onload();
    }
  };
  const f = fn('readFileBase64');
  assert.equal(await f({}), 'RAWDATA');
});

/* ==========================================================================
 * 常量守卫：这些表是被多屏共用的口径，改动必须显式
 * ======================================================================== */

test('SK_LIGHT · 四灯语义固定（绿/黄/红/灰），颜色与文案成对', () => {
  const m = plain(val('SK_LIGHT'));
  assert.deepEqual(Object.keys(m).sort(), ['AMBER', 'GREEN', 'GREY', 'RED']);
  assert.equal(m.GREEN.word, '绿灯');
  assert.equal(m.AMBER.word, '黄灯');
  assert.equal(m.RED.word, '红灯');
  assert.equal(m.GREY.word, '灰灯');
  // 灰灯是「已完成」，不带颜色，用于终态
  assert.equal(m.GREY.tag, 'line');
});

test('SK_PLAN_KIND / SK_CARD_STATUS 常量：四类计划、三种看板状态', () => {
  assert.deepEqual(plain(val('SK_PLAN_KIND')), {
    CONSTRUCTION_SCHEDULE: '施工进度计划',
    CONSTRUCTION_SCHEME: '施工方案',
    MATERIAL_PLAN: '材料计划',
    START_REPORT: '开工报告',
  });
  assert.deepEqual(plain(val('SK_CARD_STATUS')), {
    DONE: '已完成', BEHIND: '逾期未完工', ON_TRACK: '按计划',
  });
});

test('ARCHIVE_STATUS_LABEL / ACCOUNT_STATUS_LABEL 常量：五态齐全', () => {
  assert.deepEqual(plain(val('ARCHIVE_STATUS_LABEL')), {
    ARCHIVED: '已归档', ACTIVE: '生效中', DRAFT: '草稿', PENDING: '待审', SEALED: '已封存',
  });
  assert.deepEqual(plain(val('ACCOUNT_STATUS_LABEL')), {
    APPROVED: '已通过', PENDING: '待审核', REJECTED: '已驳回', DISABLED: '已禁用', SUSPENDED: '已停用',
  });
});

test('CONTRACT_STATUS / QUOTE_STATUS 常量：三态齐全且色标固定', () => {
  assert.deepEqual(plain(val('CONTRACT_STATUS')), {
    DRAFT: { t: '待签', c: 'amber' },
    SIGNED: { t: '已签', c: 'green' },
    RETURNED: { t: '已退回', c: 'red' },
  });
  assert.deepEqual(plain(val('QUOTE_STATUS')), {
    SENT: { t: '待回复', c: 'amber' },
    NEGOTIATING: { t: '议价中', c: 'blue' },
    FINALIZED: { t: '已定价', c: 'green' },
  });
});

test('AMOUNT_SOURCE 常量：四种金额口径（含 M2 的 pending_split），含合同依据标识', () => {
  const m = plain(val('AMOUNT_SOURCE'));
  assert.deepEqual(Object.keys(m).sort(), ['pending_split', 'split_labor', 'split_material', 'tier_total']);
  assert.equal(m.tier_total.tag, '整档口径');
  assert.equal(m.split_material.tag, '清单口径');
  assert.equal(m.split_labor.tag, '清单口径');
  // M2：pending_split＝「已定档、预算书还没拆」，绝不能与「未定档」混成同一个徽标
  assert.notEqual(m.pending_split.tag, '未定档', 'pending_split 是已定档待拆分，不是未定档');
  assert.match(m.pending_split.title, /待拆分/);
  assert.equal(m.pending_split.cls, 'line');
});

test('LIST_LABEL 常量：三清单中文名（屏 33 展示用）', () => {
  assert.deepEqual(plain(val('LIST_LABEL')), {
    material: '材料清单', labor: '劳务清单', auxiliary: '施工辅材',
  });
});

test('S02_ROLE_LABEL 是兜底表，与后端措辞有三处已知差异（不许"顺手统一"）', () => {
  const m = plain(val('S02_ROLE_LABEL'));
  // 这三处刻意与后端不同：正常路径由 metaRoleLabel(meta, role) 覆盖，本表只在
  // ① getMeta 未返回 ② 无权限分支 ③ metaRoleLabel 最末级兜底 时出现。
  assert.equal(m.DESIGN, '设计师');
  assert.equal(m.SUPPLIER, '供应商');
  assert.equal(m.CONTRACTOR, '施工方');
  // 九个角色都要有兜底文案，漏一个就会在无 meta 时显示英文枚举
  const expected = [
    'ADMIN', 'PROJECT_ADMIN', 'OWNER', 'DESIGN', 'SUPERVISOR',
    'SUPPLIER', 'CONTRACTOR', 'AI_BUDGET', 'AI_DOC',
  ];
  for (const k of expected) assert.ok(m[k], `S02_ROLE_LABEL 缺 ${k}`);
});
