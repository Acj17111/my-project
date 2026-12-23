/**
 * 屏 20/22 展示、预算审批步、状态映射、展示工具 纯函数测试
 *
 * 这一组是「错了不致命但会误导」的层级：状态映射串了色、天数文案错了、
 * 审批步骤指错人，都不会崩，但用户会按错的信息做决定。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSkeleton, plain } from './helpers/skeleton_sandbox.mjs';

const { fn, val } = loadSkeleton();

/* ==========================================================================
 * pendingStepOf：预算审批当前该谁签
 * ======================================================================== */

test('pendingStepOf · 按 design → manager → owner 顺序找第一个未签', () => {
  const f = fn('pendingStepOf');
  assert.equal(f({ approval: {} }), 'design', '全空 → 设计师');
  assert.equal(f({ approval: { design: { at: '2026-12-01' } } }), 'manager');
  assert.equal(f({ approval: { design: { at: '2026-12-01' }, manager: { at: '2026-12-02' } } }), 'owner');
});

test('pendingStepOf · 三步都签完 → null（不返回一个永远签不到的步骤）', () => {
  const f = fn('pendingStepOf');
  const all = { design: { at: 'x' }, manager: { at: 'x' }, owner: { at: 'x' } };
  assert.equal(f({ approval: all }), null);
});

test('pendingStepOf · ai 步不计入（出稿即自动写入，放进来会推错步骤）', () => {
  const f = fn('pendingStepOf');
  // 只有 ai 已签、人工全未签 → 仍应指向 design
  assert.equal(f({ approval: { ai: { at: '2026-12-01' } } }), 'design');
});

test('pendingStepOf · 有记录但 at 为空 → 视为未签（不能用空对象当已签）', () => {
  const f = fn('pendingStepOf');
  assert.equal(f({ approval: { design: {} } }), 'design');
  assert.equal(f({ approval: { design: { at: null } } }), 'design');
  assert.equal(f({ approval: { design: { at: '' } } }), 'design');
});

test('pendingStepOf · book 缺失/null 不崩', () => {
  const f = fn('pendingStepOf');
  for (const bad of [null, undefined, {}]) assert.equal(f(bad), 'design');
});

/* ==========================================================================
 * S20 质保：到期天数与签署时间提取
 * ======================================================================== */

test('s20ItemRow · 剩余/今天到期/已过期三种天数文案', () => {
  const f = fn('s20ItemRow');
  assert.match(f({ item: 'X', status: 'ACTIVE', daysLeft: 30, until: '2026-12-31' }), /剩余 30 天/);
  assert.match(f({ item: 'X', status: 'ACTIVE', daysLeft: 0, until: '2026-12-31' }), /今天到期/);
  assert.match(f({ item: 'X', status: 'EXPIRED', daysLeft: -5, until: '2026-12-31' }), /已过期 5 天/);
});

test('s20ItemRow · daysLeft 缺失/非数字 → 「到期日无效」（不显示 NaN 天）', () => {
  const f = fn('s20ItemRow');
  for (const bad of [null, undefined, 'abc', NaN]) {
    const html = f({ item: 'X', daysLeft: bad });
    assert.match(html, /到期日无效/, `daysLeft=${String(bad)}`);
    assert.equal(/NaN/.test(html), false);
  }
});

test('s20ItemRow · 状态色标三档 + 未知状态退中性色', () => {
  const f = fn('s20ItemRow');
  const rowCls = (s) => /class="tl-item (\w*)"/.exec(f({ status: s }))[1];
  assert.equal(rowCls('ACTIVE'), 'green');
  assert.equal(rowCls('EXPIRING'), 'amber');
  assert.equal(rowCls('EXPIRED'), 'red');
  assert.equal(rowCls('WEIRD'), '', '未知状态不加色，退中性');
});

test('s20ItemRow · 分项名缺失显示「未命名分项」，且做 HTML 转义', () => {
  const f = fn('s20ItemRow');
  assert.match(f({ status: 'ACTIVE' }), /未命名分项/);
  assert.match(f({ item: '<script>x</script>' }), /&lt;script&gt;/);
  assert.equal(/<script>/.test(f({ item: '<script>x</script>' })), false);
});

test('s20ItemRow · 有 contact 才拼联系人，没有不留尾巴', () => {
  const f = fn('s20ItemRow');
  assert.match(f({ item: 'X', contact: '张工 138****0000' }), /张工/);
  const noContact = f({ item: 'X', contact: '' });
  assert.equal(/·\s*<\/span>/.test(noContact), false, '无联系人时不能留一个「·」');
});

test('s20SignedAtOf · 从文案里抽 ISO 时间戳（签署时间藏在提示语里）', () => {
  const f = fn('s20SignedAtOf');
  assert.equal(
    f('已于 2026-12-06T07:37:47.282Z 签署'),
    '2026-12-06T07:37:47.282Z',
  );
  // 不带毫秒
  assert.equal(f('签署时间 2026-12-06T07:37:47Z'), '2026-12-06T07:37:47Z');
});

test('s20SignedAtOf · 抽不到就返回空串（不返回 null，调用方按真值判）', () => {
  const f = fn('s20SignedAtOf');
  for (const bad of ['', '没有时间', null, undefined]) {
    assert.equal(f(bad), '');
  }
});

/* ==========================================================================
 * S22 AI 名册行
 * ======================================================================== */

test('s22RosterRow · 席位类型翻中文，未知类型点明「未定义」', () => {
  const f = fn('s22RosterRow');
  assert.match(f({ seatType: 'aiBudgetIds', code: 'AIB-001', name: 'AI 预算员' }), /材料预算席位/);
  assert.match(f({ seatType: 'aiDocIds', code: 'AID-001', name: 'AI 资料员' }), /资料席位/);
  assert.match(f({ seatType: 'unknownType', code: 'AIX-001' }), /席位类型未定义/);
});

test('s22RosterRow · 未任职任何组时明确说明，不留空', () => {
  const f = fn('s22RosterRow');
  assert.match(f({ code: 'AIB-001', groupCodes: [] }), /未在任何组任职/);
  assert.match(f({ code: 'AIB-001' }), /未在任何组任职/);
  assert.match(f({ code: 'AIB-001', groupCodes: ['PG-001', 'PG-002'] }), /PG-001 · PG-002/);
});

test('s22RosterRow · 调用次数 0 显示 0 次而不是空（0 是有意义的实测值）', () => {
  const f = fn('s22RosterRow');
  assert.match(f({ code: 'A', weekCalls: 0 }), /本周调用 0 次/);
  assert.match(f({ code: 'A' }), /本周调用 0 次/, '缺字段按 0 次');
  assert.match(f({ code: 'A', weekCalls: 12 }), /本周调用 12 次/);
});

test('s22RosterRow · 服务组数缺省 0，且有中文兜底名', () => {
  const f = fn('s22RosterRow');
  assert.match(f({ code: 'A' }), /服务 0 个组/);
  assert.match(f({ code: 'A' }), /未命名智能体/);
});

test('S22_SEAT_LABELS / S22_STATUS_TAG 常量：席位与状态映射不许悄悄增减', () => {
  assert.deepEqual(plain(val('S22_SEAT_LABELS')), { aiBudgetIds: '材料预算席位', aiDocIds: '资料席位' });
  assert.deepEqual(plain(val('S22_STATUS_TAG')), {
    APPROVED: 'green', PENDING: 'amber', SUSPENDED: 'red', REJECTED: 'red',
  });
});

/* ==========================================================================
 * 状态映射：arcState / acctState / contractState / quoteState
 * ======================================================================== */

test('arcState · sealed 优先于 status（已封存就是终态）', () => {
  const f = fn('arcState');
  assert.equal(f({ sealed: true, status: 'ACTIVE' }), '已封存');
  assert.equal(f({ status: 'ARCHIVED' }), '已归档');
  assert.equal(f({ status: 'ACTIVE' }), '生效中');
});

test('arcState · 未知状态原样返回（暴露新枚举），空值 —', () => {
  const f = fn('arcState');
  assert.equal(f({ status: 'NEW_STATE' }), 'NEW_STATE');
  assert.equal(f({}), '—');
  assert.equal(f(null), '—');
});

test('acctState · 五个已知状态 + 未知原样', () => {
  const f = fn('acctState');
  assert.equal(f('APPROVED'), '已通过');
  assert.equal(f('PENDING'), '待审核');
  assert.equal(f('REJECTED'), '已驳回');
  assert.equal(f('DISABLED'), '已禁用');
  assert.equal(f('SUSPENDED'), '已停用');
  assert.equal(f('BRAND_NEW'), 'BRAND_NEW');
  assert.equal(f(null), '—');
});

test('contractState / quoteState · 都返回 {t, c} 形状，未知退 line', () => {
  const cs = fn('contractState');
  assert.deepEqual(plain(cs('SIGNED')), { t: '已签', c: 'green' });
  assert.deepEqual(plain(cs('WEIRD')), { t: 'WEIRD', c: 'line' });
  assert.equal(cs(null).t, '—');

  const qs = fn('quoteState');
  assert.deepEqual(plain(qs('SENT')), { t: '待回复', c: 'amber' });
  assert.deepEqual(plain(qs('WEIRD')), { t: 'WEIRD', c: 'line' });
  assert.equal(qs(null).t, '—');
});

test('lightOf · 未知灯色退灰灯（不能因为后端多一个值就不显示）', () => {
  const f = fn('lightOf');
  assert.equal(f('GREEN').word, '绿灯');
  assert.equal(f('AMBER').word, '黄灯');
  assert.equal(f('RED').word, '红灯');
  assert.equal(f('GREY').word, '灰灯');
  assert.equal(f('PURPLE').word, '灰灯');
  assert.equal(f(null).word, '灰灯');
});

test('lightTag / lightRow · 输出带 esc，标题里的标签不能注入', () => {
  const lt = fn('lightTag');
  assert.match(lt('GREEN'), /<span class="tag green">绿灯<\/span>/);
  const lr = fn('lightRow');
  const html = lr('RED', '<b>恶意</b>', 'sub');
  assert.equal(/<b>/.test(html), false);
  assert.match(html, /&lt;b&gt;/);
  assert.match(html, /data-light="RED"/);
});

test('planKindLabel / cardStatusLabel · 已知翻译、未知原样、空值 —', () => {
  const pk = fn('planKindLabel');
  assert.equal(pk('START_REPORT'), '开工报告');
  assert.equal(pk('MATERIAL_PLAN'), '材料计划');
  assert.equal(pk('NEW_KIND'), 'NEW_KIND');
  assert.equal(pk(null), '—');

  const cs = fn('cardStatusLabel');
  assert.equal(cs('DONE'), '已完成');
  assert.equal(cs('BEHIND'), '逾期未完工');
  assert.equal(cs('ON_TRACK'), '按计划');
  assert.equal(cs('NEW_STATUS'), 'NEW_STATUS');
  assert.equal(cs(''), '—');
});

test('amountSourceOf · 四种金额口径 + 未定档兜底（pending_split 不再落「未定档」）', () => {
  const f = fn('amountSourceOf');
  assert.equal(f('tier_total').tag, '整档口径');
  assert.equal(f('split_material').tag, '清单口径');
  assert.equal(f('split_labor').tag, '清单口径');
  const none = plain(f('unknown'));
  assert.equal(none.title, '暂无预算金额');
  assert.equal(none.tag, '未定档');
  assert.equal(none.cls, 'line');
  // M2：pending_split 是「已定档待拆分」，绝不能退化成未定档兜底
  const pending = plain(f('pending_split'));
  assert.equal(pending.tag, '待拆分');
  assert.notEqual(pending.tag, '未定档', 'pending_split 不得显示「未定档」');
  assert.equal(pending.title, '待拆分');
  assert.match(plain(f(null)).tag, /^未定档$/, '真的没有口径（null）才走未定档兜底');
});

test('basisText · 只有实测面积可作合同依据（这条口径不能松）', () => {
  const f = fn('basisText');
  assert.match(f('measured', 120), /实测面积 120㎡/);
  assert.match(f('measured', 120), /可作合同依据/);
  assert.match(f('tier_default'), /不可作合同依据/, '档位参考面积不能当合同依据');
  assert.match(f('unknown'), /未定档/);
});

test('amountTitleOf · pending_split / masked / 真未定档 三种 null 标题各说各的', () => {
  const f = fn('amountTitleOf');

  // 有金额：沿用原口径标题（整档 / 已拆整屋 / 清单）
  assert.equal(f({ amountSource: 'tier_total', amountTotal: 117760 }), '整档预算总额（未拆分）');
  assert.equal(f({ amountSource: 'tier_total', amountTotal: 117760, status: 'SPLIT' }), '整档预算总额（整屋口径）');
  assert.equal(f({ amountSource: 'split_material', amountTotal: 67123 }), '材料 + 辅材清单金额');
  assert.equal(f({ amountSource: 'split_labor', amountTotal: 50637 }), '劳务清单金额');

  // pending_split：已定档未拆分 → 标题是「待拆分」，绝不能是「暂无预算金额」
  const pending = f({ amountSource: 'pending_split', amountTotal: null, amountBasis: null, segments: null });
  assert.equal(pending, '待拆分');
  assert.notEqual(pending, '暂无预算金额', 'pending_split 不得显示「暂无预算金额」');

  // masked：金额被权限隐藏 → 标题明确说「已隐藏」，而不是「暂无预算金额」（也不是 0）
  const masked = f({ amountSource: 'tier_total', amountTotal: null, masked: true });
  assert.equal(masked, '金额无权查看');
  assert.notEqual(masked, '暂无预算金额');

  // 真未定档（amountSource=null）：仍走「暂无预算金额」兜底
  assert.equal(f({ amountSource: null, amountTotal: null }), '暂无预算金额');
  assert.equal(f(null), '暂无预算金额', '空对象/缺失不应崩，走兜底');
});

/* ==========================================================================
 * M2/M3 文案收口 · pending_split（待拆分）与 masked（无权查看）
 *   上游契约（commit 2ab9120）：
 *     M2 未拆分时 mat/labor 的 amountTotal/segments/amountBasis=null + amountSource='pending_split'；
 *     M3 非白名单角色的金额字段 null + masked=true（白名单响应没有 masked 键）。
 *   两类窗口 amountTotal 都是 null，但「为什么是 null」完全不同：
 *     pending_split = 这笔钱还没拆出来（不是 0，也不是没定档）；
 *     masked        = 钱有，但当前角色无权看。
 *   文案必须各说各的，且绝不能把 null 说成「未定档」或「看不到窗口」。
 * ======================================================================== */

test('amountNoteOf · pending_split 说「待拆分」，不套用清单口径/整档口径文案', () => {
  const f = fn('amountNoteOf');
  const s = f({ amountSource: 'pending_split', amountTotal: null, amountBasis: null, segments: null });
  assert.match(s, /待拆分/);
  assert.match(s, /拆分前不显示金额/);
  assert.equal(/这是清单口径金额/.test(s), false, '金额为 null 时不能说「这是清单口径金额」');
  assert.equal(/未定档/.test(s), false, 'pending_split 已定档，不得出现「未定档」');
});

test('amountNoteOf · masked 走「无权查看」专门文案，口径标记仍可读', () => {
  const f = fn('amountNoteOf');
  const s = f({ amountSource: 'tier_total', amountTotal: null, amountBasis: null, masked: true });
  assert.match(s, /无权查看/);
  assert.match(s, /按权限裁剪/);
  assert.match(s, /整档口径/, '口径标记仍可读，说明被隐藏的是什么口径');
  assert.equal(/这是清单口径金额/.test(s), false);
  assert.equal(/未定档/.test(s), false);
  // 拆分后被裁剪（split_material + masked）同样优先走 masked 分支
  const s2 = f({ amountSource: 'split_material', amountTotal: null, amountBasis: null, masked: true });
  assert.match(s2, /按权限裁剪/);
  assert.match(s2, /无权查看/);
  assert.equal(/材料窗口 = 材料清单/.test(s2), false, '被隐藏时不再复述清单口径细节');
});

test('amountNoteOf · 原有整档 / 清单两支行为不变', () => {
  const f = fn('amountNoteOf');
  const tier = f({ amountSource: 'tier_total', amountTotal: 117760, amountBasis: 'measured', area: 120 });
  assert.match(tier, /这是整档预算总额/);
  assert.match(tier, /可作为合同依据/);
  const tierEst = f({ amountSource: 'tier_total', amountTotal: 117760, amountBasis: 'tier_default' });
  assert.match(tierEst, /不能当合同金额/);
  const mat = f({ amountSource: 'split_material', amountTotal: 50000, amountBasis: null });
  assert.match(mat, /材料窗口 = 材料清单 \+ 辅材清单/);
  const labor = f({ amountSource: 'split_labor', amountTotal: 30000, amountBasis: null });
  assert.match(labor, /劳务窗口 = 劳务清单/);
});

test('budgetHintOf · amountTotal=null 按 masked / pending_split / 真未定档 分三支', () => {
  const f = fn('budgetHintOf');
  const pending = f({ amountSource: 'pending_split', amountTotal: null, amountBasis: null });
  assert.match(pending, /待拆分/);
  assert.match(pending, /已定档/);
  assert.equal(/还没定档/.test(pending), false, '已定档的窗口不能说「还没定档」');

  const masked = f({ amountSource: 'tier_total', amountTotal: null, amountBasis: null, masked: true });
  assert.match(masked, /无权查看/);
  assert.match(masked, /按权限裁剪/);
  assert.equal(/还没定档/.test(masked), false, '被权限裁剪的窗口不能说「还没定档」');
  assert.equal(/定档由业主在屏 29/.test(masked), false, '也不是定档问题，别指引去屏 29');

  const notTiered = f({ amountSource: null, amountTotal: null, amountBasis: null });
  assert.match(notTiered, /还没定档/);
  assert.match(notTiered, /屏 29/, '真未定档才指引去屏 29');

  const normal = f({ amountSource: 'tier_total', amountTotal: 117760, amountBasis: 'measured', area: 120 });
  assert.match(normal, /金额口径：整档预算总额（未拆分）/);
  assert.match(normal, /实测面积 120㎡/);
});

test('basisTextOf · pending_split / masked 不再说「未定档，无金额依据」；measured 口径不动', () => {
  const f = fn('basisTextOf');
  const pending = f({ amountSource: 'pending_split', amountBasis: null, amountTotal: null });
  assert.equal(/未定档/.test(pending), false, 'pending_split 已定档，不能显示未定档');
  assert.match(pending, /待拆分/);
  const masked = f({ amountSource: 'tier_total', amountBasis: null, amountTotal: null, masked: true });
  assert.match(masked, /无权查看/);
  assert.equal(/未定档/.test(masked), false);
  // 有依据时原样走 basisText（measured 的「可作合同依据」是硬口径）
  assert.match(f({ amountBasis: 'measured', area: 120 }), /可作合同依据/);
  assert.match(f({ amountBasis: 'measured', area: 120 }), /实测面积 120㎡/);
  assert.match(f({ amountBasis: 'tier_default' }), /不可作合同依据/);
  assert.match(f({ amountBasis: null, amountSource: null }), /未定档/);
});

test('listEmptyTextOf / listHeadTextOf · pending_split 说「未拆分」，masked 说「无权查看」', () => {
  const empty = fn('listEmptyTextOf');
  const head = fn('listHeadTextOf');
  const pending = { amountSource: 'pending_split', amountTotal: null, amountBasis: null };
  assert.equal(empty(pending), '未拆分，暂无清单明细');
  assert.equal(head(pending), '未拆分');
  assert.equal(/不可读/.test(empty(pending)), false, '未拆分不是「读不到」（后者暗示权限不足）');
  const masked = { amountSource: 'split_material', amountTotal: null, amountBasis: null, masked: true };
  assert.match(empty(masked), /无权查看/);
  assert.match(head(masked), /无权查看/);
  // 原有两支不变
  assert.equal(empty({ amountSource: 'tier_total' }), '未拆分，暂无清单明细');
  assert.equal(head({ amountSource: 'tier_total' }), '未拆分');
  assert.equal(empty({ amountSource: null }), '清单明细不可读');
  assert.equal(head({ amountSource: null }), '不可读');
});

test('shareNoteOf · OWNER 三窗口（eng 整档 + mat/labor pending_split）说「待拆分」，不是「看不到窗口」', () => {
  const f = fn('shareNoteOf');
  const wins = [
    { windowType: 'eng_budget', amountSource: 'tier_total', amountTotal: 117760 },
    { windowType: 'mat_budget', amountSource: 'pending_split', amountTotal: null },
    { windowType: 'labor_budget', amountSource: 'pending_split', amountTotal: null },
  ];
  const s = f(wins, 3);
  assert.match(s, /待拆分/);
  assert.match(s, /已定档/);
  assert.match(s, /117,760|117760/, '工程窗口的整档总额可以照常显示');
  assert.equal(/只能看到/.test(s), false, '三个窗口都可见，不能说「只能看到 N 个窗口」');
  assert.equal(/看不到全部窗口/.test(s), false, '不是可见性问题');
});

test('shareNoteOf · 全 masked（AI_DOC）说「无权查看」，不说看不到窗口也不说未拆分', () => {
  const f = fn('shareNoteOf');
  const wins = [
    { windowType: 'eng_budget', amountSource: 'tier_total', amountTotal: null, masked: true },
    { windowType: 'mat_budget', amountSource: 'pending_split', amountTotal: null },
    { windowType: 'labor_budget', amountSource: 'pending_split', amountTotal: null },
  ];
  const s = f(wins, 3);
  assert.match(s, /无权查看/);
  assert.match(s, /按权限裁剪/);
  assert.match(s, /待拆分/, '同时存在的待拆分窗口也要交代清楚');
  assert.equal(/只能看到/.test(s), false);

  const allMasked = f([
    { windowType: 'eng_budget', amountSource: 'tier_total', amountTotal: null, masked: true },
    { windowType: 'mat_budget', amountSource: 'split_material', amountTotal: null, masked: true },
    { windowType: 'labor_budget', amountSource: 'split_labor', amountTotal: null, masked: true },
  ], 3);
  assert.match(allMasked, /无权查看：3 个窗口/);
  assert.match(allMasked, /按权限裁剪/);
  assert.equal(/待拆分/.test(allMasked), false, '拆分后的全 masked 不该出现「待拆分」');
});

test('shareNoteOf · 原有「全整档」「已拆分」「只看到部分窗口」三支不变', () => {
  const f = fn('shareNoteOf');
  const allTier = f([
    { windowType: 'eng_budget', amountSource: 'tier_total', amountTotal: 117760 },
    { windowType: 'mat_budget', amountSource: 'tier_total', amountTotal: 117760 },
    { windowType: 'labor_budget', amountSource: 'tier_total', amountTotal: 117760 },
  ], 3);
  assert.match(allTier, /当前三个窗口都还是「整档口径」/);
  assert.match(allTier, /金额完全相同/);
  assert.match(allTier, /不能相加/);

  const split = f([
    { windowType: 'eng_budget', amountSource: 'tier_total', amountTotal: 60000 },
    { windowType: 'mat_budget', amountSource: 'split_material', amountTotal: 40000 },
    { windowType: 'labor_budget', amountSource: 'split_labor', amountTotal: 20000 },
  ], 3);
  assert.match(split, /^已拆分：/);
  assert.match(split, /正好等于整档总额/);

  // 真·只看得到 1 个窗口（其余被 ACL 物理隔离）→ 才走原兜底
  const partial = f([
    { windowType: 'mat_budget', amountSource: 'split_material', amountTotal: null },
  ], 3);
  assert.match(partial, /只能看到 1 个窗口/);
  assert.match(partial, /本项目共 3 个/);
});

test('tierText · 有档位显示「label · key」，缺元数据点明缺失，未定档另一句', () => {
  const f = fn('tierText');
  const tiers = { map: { TIER_A: { key: 'TIER_A', label: 'A 档' } } };
  assert.equal(f(tiers, 'TIER_A'), 'A 档 · TIER_A');
  assert.match(f(tiers, 'TIER_X'), /TIER_X（元数据缺失）/);
  assert.equal(f(tiers, null), '未定档');
  assert.equal(f(null, 'TIER_A'), 'TIER_A（元数据缺失）');
});

/* ==========================================================================
 * 展示工具：errText / errLine / esc / mxCell / emptyRow / failRows
 * ======================================================================== */

test('errText · 登录类错误码都有中文，未知退 message 再退兜底', () => {
  const f = fn('errText');
  assert.equal(f({ code: 'INVALID_CREDENTIALS' }), '用户名或密码错误');
  assert.equal(f({ code: 'CERTIFICATION_REQUIRED' }), '账号待管理员审核，暂不能进入平台');
  assert.equal(f({ code: 'ACCOUNT_DISABLED' }), '账号已停用或驳回，请联系管理员');
  assert.equal(f({ code: 'NETWORK_UNAVAILABLE' }), '网络不可用，请确认本地服务已启动');
  assert.equal(f({ code: 'AUTH_REQUIRED' }), '登录已过期，请重新登录');
  assert.equal(f({ code: 'NEW', message: '后端话' }), '后端话');
  assert.equal(f(null), '请求失败，请稍后重试');
});

test('errLine · 附带 HTTP 状态与业务码，方便对日志', () => {
  const f = fn('errLine');
  const t = f('加载失败', { message: '出问题了', status: 500, code: 'BOOM' });
  assert.match(t, /^加载失败：出问题了/);
  assert.match(t, /HTTP 500/);
  assert.match(t, /BOOM/);
  // 无 label / 无状态码时不留空括号
  const bare = f('', { message: 'x' });
  assert.equal(bare, 'x');
  assert.equal(/（）/.test(bare), false, '不能出现空括号');
});

test('esc · 五个 HTML 特殊字符全覆盖，null/undefined 转空串', () => {
  const f = fn('esc');
  assert.equal(f('<a href="x">\'&'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
  assert.equal(f(null), '');
  assert.equal(f(undefined), '');
  assert.equal(f(0), '0');
  assert.equal(f(false), 'false');
});

test('mxCell · 权限矩阵单元格三态：写 / 读 / 无', () => {
  const f = fn('mxCell');
  assert.match(f('w'), /mx-w">写/);
  assert.match(f('r'), /mx-r">读/);
  assert.match(f(''), /mx-n">—/);
  assert.match(f(null), /mx-n/);
  assert.match(f('x'), /mx-n/, '未知值按无权处理（fail-closed）');
});

test('emptyRow / failRows · 都转义用户可见文本，失败态给出下一步', () => {
  const er = fn('emptyRow');
  assert.match(er('<img>'), /&lt;img&gt;/);
  assert.match(er('暂无数据'), /暂无数据/);

  const fr = fn('failRows');
  assert.match(fr('加载失败'), /加载失败/);
  assert.match(fr('加载失败'), /刷新数据/, '失败态必须给出可操作下一步');
});

test('normalize · 屏号规范化：非法/越界一律回 01，个位数补 0', () => {
  const f = fn('normalize');
  assert.equal(f(1), '01');
  assert.equal(f('7'), '07');
  assert.equal(f(48), '48');
  assert.equal(f(0), '01');
  assert.equal(f(49), '01');
  assert.equal(f(-1), '01');
  assert.equal(f('abc'), '01');
  assert.equal(f(null), '01');
  assert.equal(f(undefined), '01');
});

test('normalize · 上界跟着 TOTAL 走（48 屏），改了屏数这条会先红', () => {
  const f = fn('normalize');
  const total = val('TOTAL');
  assert.equal(total, 48, '若屏数变化，需同步 docs 与验收脚本');
  assert.equal(f(total), '48');
  assert.equal(f(total + 1), '01');
});

test('memberName · 映射不到就脱敏 userId（绝不显示完整 id）', () => {
  const f = fn('memberName');
  const long = 'user-abcdefghijklmnop';
  const out = f(long);
  assert.notEqual(out, long, '不能原样露出完整 userId');
  assert.match(out, /…$/);
  assert.equal(out.length, 7, '前 6 位 + 省略号');
  assert.equal(f(''), '—');
  assert.equal(f(null), '—');
});

test('splitListKeys / sentIdsOf · 三清单键筛选与已发报价 id', () => {
  const sl = fn('splitListKeys');
  assert.deepEqual(plain(sl(null)), []);
  assert.deepEqual(plain(sl({})), []);
  assert.deepEqual(
    plain(sl({ split: { lists: { material: {}, labor: null, auxiliary: {} } } })),
    ['material', 'auxiliary'],
    '只挑有值的清单，且按 LIST_KEYS 固定顺序',
  );

  const si = fn('sentIdsOf');
  assert.deepEqual(plain(si(null, 'material')), []);
  assert.deepEqual(plain(si({ split: { lists: { material: { sentQuoteIds: ['Q1', 'Q2'] } } } }, 'material')), ['Q1', 'Q2']);
  assert.deepEqual(plain(si({ split: { lists: { material: {} } } }, 'material')), []);
  assert.deepEqual(plain(si({ split: { lists: {} } }, 'labor')), []);
});

test('metaListKeys · 三清单键固定顺序（真源 shared/auth.js，经 /api/meta.listKeys 下发）', () => {
  // 2026-12-23：LIST_KEYS 本地镜像常量已删（合并单一真源）；改测 meta 驱动辅助函数：
  // meta 未下发时回退固定顺序，下发时原样采用。
  const f = fn('metaListKeys');
  assert.deepEqual(plain(f(null)), ['material', 'labor', 'auxiliary']);
  assert.deepEqual(plain(f({ listKeys: ['labor', 'material', 'auxiliary'] })), ['labor', 'material', 'auxiliary']);
  assert.deepEqual(plain(f({})), ['material', 'labor', 'auxiliary']);
});

/* ==========================================================================
 * 错误文案函数族：s05/s06/s08/tier 一套模式，确认没有哪个漏了兜底
 * ======================================================================== */

test('s05ErrText / s06ErrText / s08ErrText / tierErrText · 未知码都退 message 再退兜底', () => {
  const cases = [
    ['s05ErrText', '创建失败，请稍后重试'],
    ['s06ErrText', '操作失败，请稍后重试'],
    ['s08ErrText', '启动失败，请稍后重试'],
    ['tierErrText', '定档失败，请稍后重试'],
  ];
  for (const [name, fallback] of cases) {
    const f = fn(name);
    assert.equal(f(null), fallback, `${name}(null)`);
    assert.equal(f({}), fallback, `${name}({})`);
    assert.equal(f({ code: 'X', message: '后端原话' }), '后端原话', `${name} 应透传 message`);
    const out = f({ code: 'X' });
    assert.equal(typeof out, 'string');
    assert.equal(/undefined/.test(out), false, `${name} 不能输出 undefined`);
  }
});

test('s05ErrText 已知码走本地表（抽查一条，防止整表被清空）', () => {
  const f = fn('s05ErrText');
  const table = plain(val('S05_ERR_TEXT'));
  const firstKey = Object.keys(table)[0];
  assert.equal(f({ code: firstKey }), table[firstKey]);
});

/* ==========================================================================
 * s33UnsplitUsable：屏 33「撤回拆分」按钮可不可点（O3）
 *   与后端 unsplit 守卫同口径：已发出报价单 → 必被 409 SPLIT_ALREADY_SENT 挡，
 *   按钮提前禁用；没有清单也禁用（无拆可撤）。
 * ======================================================================== */

test('s33UnsplitUsable · 可拆分 + 已确认 + 工程预算书 + 有清单 + 未发出 → 可点', () => {
  const f = fn('s33UnsplitUsable');
  const book = { id: 'b1', status: 'CONFIRMED', windowType: 'eng_budget' };
  assert.equal(f(true, book, ['material', 'labor', 'auxiliary'], false), true);
});

test('s33UnsplitUsable · 已发出（hasSent）→ 禁用（后端 409 SPLIT_ALREADY_SENT 同口径）', () => {
  const f = fn('s33UnsplitUsable');
  const book = { id: 'b1', status: 'CONFIRMED', windowType: 'eng_budget' };
  assert.equal(f(true, book, ['material'], true), false,
    '已发出报价单时按钮必须禁用，不能让用户点了才报 409');
});

test('s33UnsplitUsable · 无清单 / 无权限 / 无书 → 禁用', () => {
  const f = fn('s33UnsplitUsable');
  const book = { id: 'b1', status: 'CONFIRMED', windowType: 'eng_budget' };
  assert.equal(f(true, book, [], false), false, '没有清单无拆可撤');
  assert.equal(f(false, book, ['material'], false), false, '无 canSplit 权限');
  assert.equal(f(true, null, ['material'], false), false, '没有选中书');
});

/* --------------------------------------------------------------------------
 * O3 边界 · 状态 / 窗口类型不符 → 禁用（与后端 BOOK_NOT_CONFIRMED / NOT_ENG_BUDGET_WINDOW 同口径）
 *   之前 s33UnsplitUsable 只判 canSplit/book/keys/hasSent，漏了后端 unsplit 的两条前置：
 *     ④ book.status !== 'CONFIRMED'（如 LOCKED 已归档、VOID 作废、DRAFT/PENDING）→ 必被 409 挡；
 *     ⑤ book.windowType !== 'eng_budget'（材料/劳务窗口的书）→ 必被 400 NOT_ENG_BUDGET_WINDOW 挡。
 *   这两种数据都真实可达（锁定后仍保留 split；历史材料/劳务书可能带 split），
 *   不判会把按钮误显示为可点，点了才报错。
 * ------------------------------------------------------------------------ */
test('s33UnsplitUsable · 非 CONFIRMED（LOCKED / VOID / DRAFT）→ 禁用（后端 409 BOOK_NOT_CONFIRMED 口径）', () => {
  const f = fn('s33UnsplitUsable');
  const keys = ['material', 'labor', 'auxiliary'];
  for (const st of ['LOCKED', 'VOID', 'DRAFT', 'PENDING', 'SUPERSEDED']) {
    const book = { id: 'b1', status: st, windowType: 'eng_budget' };
    assert.equal(f(true, book, keys, false), false,
      `status=${st} 带 split 也不能撤：按钮必须禁用`);
  }
  // 对照：CONFIRMED 时可点，确保上面的循环不是恒 false
  assert.equal(f(true, { id: 'b1', status: 'CONFIRMED', windowType: 'eng_budget' }, keys, false), true);
});

test('s33UnsplitUsable · 非工程预算窗口（mat_budget / labor_budget）→ 禁用（后端 400 NOT_ENG_BUDGET_WINDOW 口径）', () => {
  const f = fn('s33UnsplitUsable');
  const keys = ['material', 'labor', 'auxiliary'];
  for (const wt of ['mat_budget', 'labor_budget']) {
    const book = { id: 'b1', status: 'CONFIRMED', windowType: wt };
    assert.equal(f(true, book, keys, false), false,
      `windowType=${wt} 不是工程预算书，不能撤回拆分：按钮必须禁用`);
  }
  assert.equal(f(true, { id: 'b1', status: 'CONFIRMED', windowType: 'eng_budget' }, keys, false), true);
});

/* --------------------------------------------------------------------------
 * O3 补漏 · hasSent 的完整推导链（不是直接传字面量 true）
 *   上面的「已发出」用例直接传了 hasSent=true，只锁住了纯函数的「收到 true 就禁用」；
 *   漏了 hasSent 本身怎么从 book 算出来（sentIdsOf(sentQuoteIds) 非空 → hasSent=true）。
 *   这里从真实 book 形状出发，断言：
 *     ① 任一清单 sentQuoteIds 非空 → hasSent=true → s33UnsplitUsable 返回 false（按钮禁用）；
 *     ② 三清单 sentQuoteIds 全空 → hasSent=false → s33UnsplitUsable 返回 true（按钮可点）。
 * ------------------------------------------------------------------------ */
test('hasSent 推导链 · sentQuoteIds 非空 → hasSent=true → 撤回按钮禁用（O3）', () => {
  const sentIdsOf = fn('sentIdsOf');
  const f = fn('s33UnsplitUsable');
  const keys = ['material', 'labor', 'auxiliary'];

  // ① 只有材料清单发出过报价单（sentQuoteIds 非空）→ hasSent 必须为 true → 禁用
  const bookSent = {
    id: 'b1', status: 'CONFIRMED', windowType: 'eng_budget',
    split: { lists: {
      material: { sentQuoteIds: ['Q1'] },
      labor: { sentQuoteIds: [] },
      auxiliary: { sentQuoteIds: [] },
    } },
  };
  const hasSent = keys.some((k) => sentIdsOf(bookSent, k).length > 0);
  assert.equal(hasSent, true, 'material.sentQuoteIds=[Q1] → hasSent 必须为 true');
  assert.equal(f(true, bookSent, keys, hasSent), false,
    'hasSent=true（已发出报价单）→ 撤回按钮必须禁用，不能点了才报 409');

  // ② 三清单 sentQuoteIds 全空 → hasSent 必须为 false → 可点
  const bookClean = {
    id: 'b1', status: 'CONFIRMED', windowType: 'eng_budget',
    split: { lists: {
      material: { sentQuoteIds: [] },
      labor: { sentQuoteIds: [] },
      auxiliary: { sentQuoteIds: [] },
    } },
  };
  const hasSent2 = keys.some((k) => sentIdsOf(bookClean, k).length > 0);
  assert.equal(hasSent2, false, '三清单 sentQuoteIds 全空 → hasSent 必须为 false');
  assert.equal(f(true, bookClean, keys, hasSent2), true,
    'hasSent=false（未发出）→ 撤回按钮可点');
});

/* ==========================================================================
 * s33ItemCompareHtml：屏 33「条目对比」渲染（M4）
 *   只用后端 checks 里带 data 的 C9/C10/C11 结论排版 —— 前端不重算判据。
 * ======================================================================== */

test('s33ItemCompareHtml · 后端无 data（存量书 / 无条目数据）→ 空串（不瞎编）', () => {
  const f = fn('s33ItemCompareHtml');
  assert.equal(f([]), '');
  assert.equal(f(null), '');
  assert.equal(f([{ code: 'C9:material', ok: true, detail: '应有 38' }]), '',
    'C9 项没有 data 时不渲染对比表（无条目数据时后端只有 9 项）');
});

test('s33ItemCompareHtml · 缺条目：从 C9 data.missing 渲染「缺条目」组与明细行', () => {
  const f = fn('s33ItemCompareHtml');
  const html = f([{
    code: 'C9:material', ok: false,
    data: { missing: [{ name: '石膏板吊顶', unit: '㎡', quantity: 86.5, unitPrice: 85.53 }] },
  }]);
  assert.match(html, /条目对比 · 缺条目（1 条）/);
  assert.match(html, /石膏板吊顶/);
  assert.match(html, /数量 86\.5/);
  assert.match(html, /单价 85\.53/);
});

test('s33ItemCompareHtml · 三组齐：缺条目 / 模板外条目 / 值不符 分别渲染', () => {
  const f = fn('s33ItemCompareHtml');
  const html = f([
    { code: 'C9:material', data: { missing: [{ name: 'A', unit: '㎡', quantity: 1, unitPrice: 1 }] } },
    { code: 'C10:material', data: { extra: [{ name: 'X', unit: '项', quantity: 2, unitPrice: 3 }] } },
    { code: 'C11:material', data: { mismatch: [{ name: 'B', gotQuantity: 5, wantQuantity: 1, gotUnitPrice: 9, wantUnitPrice: 10 }] } },
  ]);
  assert.match(html, /条目对比 · 缺条目（1 条）/);
  assert.match(html, /条目对比 · 模板外条目（1 条）/);
  assert.match(html, /条目对比 · 值不符（1 条）/);
  assert.match(html, /数量 5 vs 1/);
  assert.match(html, /单价 9 vs 10/);
  // 模板外条目是提示（amber），不是红
  assert.match(html, /tag amber/);
});

test('s33ItemCompareHtml · 全绿（data 为空数组）→ 空串，不渲染空表', () => {
  const f = fn('s33ItemCompareHtml');
  const html = f([
    { code: 'C9:material', data: { missing: [] } },
    { code: 'C10:material', data: { extra: [] } },
    { code: 'C11:material', data: { mismatch: [] } },
  ]);
  assert.equal(html, '');
});

test('s33ItemCompareHtml · 跨清单聚合：三张清单的 missing 一起列出', () => {
  const f = fn('s33ItemCompareHtml');
  const html = f([
    { code: 'C9:material', data: { missing: [{ name: 'M-缺', unit: '㎡', quantity: 1, unitPrice: 1 }] } },
    { code: 'C9:labor', data: { missing: [{ name: 'L-缺', unit: 'm', quantity: 2, unitPrice: 2 }] } },
  ]);
  assert.match(html, /条目对比 · 缺条目（2 条）/);
  assert.match(html, /M-缺/);
  assert.match(html, /L-缺/);
});

test('s33ItemCompareHtml · 转义：条目名里的尖括号走 esc（不注入 HTML）', () => {
  const f = fn('s33ItemCompareHtml');
  const html = f([{ code: 'C9:material', data: { missing: [{ name: '<script>x</script>', unit: '㎡', quantity: 1, unitPrice: 1 }] } }]);
  assert.equal(html.includes('<script>'), false, '名字里的 <script> 必须被转义');
});
