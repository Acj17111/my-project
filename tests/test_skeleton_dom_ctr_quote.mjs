/**
 * 工期偏差 / 合同签署 / 报价严格解析 纯函数测试
 *
 * 三块共同的选测理由：错了不是「难看」，而是「错事」。
 *   ① domDeviation —— 超期/逾期天数算错，进度面板就会误导排期
 *   ② ctr* 系列   —— 谁该签、验过没验过，错了要么签不成要么放错人
 *   ③ parseQuoteItemsStrict —— 报价录入的准入闸门，放过脏数据就是脏钱
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSkeleton, plain } from './helpers/skeleton_sandbox.mjs';

const { fn, val } = loadSkeleton();

/* ==========================================================================
 * domDayNum / domToday / domMd / domMoney：工期面板的基础量
 * ======================================================================== */

test('domDayNum · 日期字符串 → 天数序号（用于做差）', () => {
  const f = fn('domDayNum');
  const a = f('2026-12-01');
  const b = f('2026-12-11');
  assert.equal(b - a, 10, '跨 10 天');
  // 带时间也不影响（只取日期部分）
  assert.equal(f('2026-12-11T23:59:59Z'), b);
  // 非法/空 → null，不是 0（0 会被当成 1970-01-01 参与计算）
  for (const bad of ['', null, undefined, 'abc', '2026/12/11', 12345]) {
    assert.equal(f(bad), null, `domDayNum(${JSON.stringify(bad)})`);
  }
});

test('domToday · 返回本地今天的日期序号（不含时分秒）', () => {
  const f = fn('domToday');
  const today = f();
  const d = new Date();
  const expect = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
  assert.equal(today, expect);
  assert.equal(Number.isInteger(today), true);
});

test('domMd · 只显示 MM-DD；非日期 → —', () => {
  const f = fn('domMd');
  assert.equal(f('2026-12-11'), '12-11');
  assert.equal(f('2026-12-11T08:00:00Z'), '12-11');
  assert.equal(f(''), '—');
  assert.equal(f('abc'), '—');
  assert.equal(f(null), '—');
});

test('domMoney · null/空串显式给 —（这里没有 fmtMoney2 的 0 陷阱）', () => {
  const f = fn('domMoney');
  assert.equal(f(null), '—');
  assert.equal(f(undefined), '—');
  assert.equal(f(''), '—');
  assert.equal(f('abc'), '—');
  assert.equal(f(0), '¥0', '0 是合法金额');
  assert.match(f(12345.6), /^¥/);
});

test('domLegacyHint · 文案点名缺的是什么能力', () => {
  const f = fn('domLegacyHint');
  assert.equal(f('合同台账'), '本项目组未绑定旧工程账套，合同台账不可用');
});

/* ==========================================================================
 * domDeviation：超期 / 逾期天数
 * ======================================================================== */

test('domDeviation · 已完成但超期 → late，天数=实际-计划', () => {
  const f = fn('domDeviation');
  const r = plain(f({ status: 'DONE', planEnd: '2026-12-01', actualEnd: '2026-12-11' }, 99999));
  assert.equal(r.late, true);
  assert.equal(r.days, 10);
  assert.equal(r.text, '超期 10 天');
});

test('domDeviation · 已完成且按期/提前 → 按计划，days=0', () => {
  const f = fn('domDeviation');
  for (const actualEnd of ['2026-12-01', '2026-11-20']) {
    const r = plain(f({ status: 'DONE', planEnd: '2026-12-01', actualEnd }, 99999));
    assert.equal(r.late, false);
    assert.equal(r.days, 0);
    assert.equal(r.text, '按计划');
  }
});

test('domDeviation · 已完成但缺实际完成日 → 按计划（不拿 today 顶替）', () => {
  const f = fn('domDeviation');
  const r = plain(f({ status: 'DONE', planEnd: '2026-12-01' }, 99999));
  assert.equal(r.late, false, '缺实际完成日时不能判超期');
  assert.equal(r.text, '按计划');
});

test('domDeviation · 未完成且已过计划日 → 逾期 N 天未完成', () => {
  const f = fn('domDeviation');
  const planEnd = fn('domDayNum')('2026-12-01');
  const r = plain(f({ status: 'DOING', planEnd: '2026-12-01' }, planEnd + 5));
  assert.equal(r.late, true);
  assert.equal(r.days, 5);
  assert.equal(r.text, '逾期 5 天未完成');
});

test('domDeviation · 未完成但未到计划日 → 未到期', () => {
  const f = fn('domDeviation');
  const planEnd = fn('domDayNum')('2026-12-01');
  for (const today of [planEnd - 10, planEnd]) {
    const r = plain(f({ status: 'DOING', planEnd: '2026-12-01' }, today));
    assert.equal(r.late, false, `today=planEnd${today - planEnd}`);
    assert.equal(r.text, '未到期');
  }
});

test('domDeviation · planEnd 缺失/非法 → 不误判逾期', () => {
  const f = fn('domDeviation');
  for (const planEnd of [null, '', 'abc', undefined]) {
    const r = plain(f({ status: 'DOING', planEnd }, 99999));
    assert.equal(r.late, false, `planEnd=${JSON.stringify(planEnd)} 不应判逾期`);
    assert.equal(r.text, '未到期');
  }
});

test('domDeviation · 空对象/undefined 不崩', () => {
  const f = fn('domDeviation');
  for (const bad of [null, undefined, {}]) {
    const r = plain(f(bad, 0));
    assert.equal(typeof r.text, 'string');
    assert.equal(r.late, false);
  }
});

/* ==========================================================================
 * domStatusTag / domDeltaText：状态色标与变更量
 * ======================================================================== */

test('domStatusTag · 状态 → 色标映射（红=驳回、绿=完成、蓝=进行中、琥珀=已下单）', () => {
  const f = fn('domStatusTag');
  const clsOf = (s) => /class="tag (\w+)"/.exec(f({ status: s }))[1];
  assert.equal(clsOf('DONE'), 'green');
  assert.equal(clsOf('ACCEPTED'), 'green');
  assert.equal(clsOf('APPROVED'), 'green');
  assert.equal(clsOf('REJECTED'), 'red');
  assert.equal(clsOf('ORDERED'), 'amber');
  assert.equal(clsOf('DOING'), 'blue');
  assert.equal(clsOf('DELIVERED'), 'blue');
  assert.equal(clsOf('UNKNOWN_STATUS'), 'line', '未知状态退中性色');
  assert.equal(clsOf(''), 'line');
});

test('domStatusTag · 优先显示后端 statusLabel，其次原始枚举，最后 —', () => {
  const f = fn('domStatusTag');
  assert.match(f({ status: 'DONE', statusLabel: '已完工' }), /已完工/);
  assert.match(f({ status: 'DONE' }), /DONE/);
  assert.match(f({}), /—/);
  // 已做 HTML 转义，标签内容不能注入
  assert.match(f({ statusLabel: '<b>x</b>' }), /&lt;b&gt;/);
});

test('domDeltaText · 金额与工期的正负号分开处理（金额用 −、工期用 -）', () => {
  const f = fn('domDeltaText');
  // 金额增：+，减：−（U+2212 减号，不是连字符）
  assert.match(f({ deltaAmount: 1000 }), /^\+1,000 元$/);
  assert.match(f({ deltaAmount: -1000 }), /^−1,000 元$/);
  // 工期用的是普通负号
  assert.match(f({ deltaDays: 3 }), /^\+3 天$/);
  assert.match(f({ deltaDays: -3 }), /^-3 天$/);
});

test('domDeltaText · 两者都有时用 · 连接，顺序是金额在前', () => {
  const f = fn('domDeltaText');
  const t = f({ deltaAmount: 500, deltaDays: 2 });
  assert.match(t, /\+500 元 · \+2 天/);
});

test('domDeltaText · 全为 0 / 缺字段 → 「金额/工期不变」', () => {
  const f = fn('domDeltaText');
  for (const c of [{}, { deltaAmount: 0 }, { deltaAmount: 0, deltaDays: 0 }, null, undefined]) {
    assert.equal(f(c), '金额/工期不变');
  }
});

test('domDeltaText · 非数字增量不显示 NaN', () => {
  const f = fn('domDeltaText');
  const t = f({ deltaAmount: 'abc', deltaDays: null });
  assert.equal(/NaN/.test(t), false);
  assert.equal(t, '金额/工期不变');
});

/* ==========================================================================
 * 合同签署：谁该签、签了没
 * ======================================================================== */

test('ctrSignatures · 非数组/含空位都过滤掉', () => {
  const f = fn('ctrSignatures');
  assert.equal(f({ signatures: [{ signerRole: 'OWNER' }, null] }).length, 1);
  assert.equal(f({ signatures: null }).length, 0);
  assert.equal(f({}).length, 0);
  assert.equal(f(null).length, 0);
});

test('ctrSignedRoles · 取出已签署角色，缺 signerRole 记空串', () => {
  const f = fn('ctrSignedRoles');
  const out = plain(f({ signatures: [{ signerRole: 'OWNER' }, {}, { signerRole: 'SUPPLIER' }] }));
  assert.deepEqual(out, ['OWNER', '', 'SUPPLIER']);
});

test('ctrRequiredDefault · 按合同类型取默认签署角色', () => {
  const f = fn('ctrRequiredDefault');
  assert.deepEqual(plain(f({ type: 'material_contract' })), ['OWNER', 'SUPPLIER']);
  assert.deepEqual(plain(f({ type: 'labor_agreement' })), ['OWNER', 'CONTRACTOR']);
  // 未知类型兜底到只有业主
  assert.deepEqual(plain(f({ type: 'unknown' })), ['OWNER']);
  assert.deepEqual(plain(f(null)), ['OWNER']);
});

test('ctrRequiredDefault · 返回副本，外部改它不污染 CTR_META（否则会串到下个合同）', () => {
  const f = fn('ctrRequiredDefault');
  const a = f({ type: 'material_contract' });
  a.push('HACK');
  assert.deepEqual(plain(f({ type: 'material_contract' })), ['OWNER', 'SUPPLIER']);
});

test('ctrRequiredRoles · 已签角色并入必签集合，且按 SIGN_ROLE_ORDER 排序', () => {
  const f = fn('ctrRequiredRoles');
  // 材料合同默认 [OWNER, SUPPLIER]，再多一个已签的 ADMIN → 排到 OWNER/SUPPLIER 之后
  const out = plain(f({
    type: 'material_contract',
    signatures: [{ signerRole: 'ADMIN' }, { signerRole: 'OWNER' }],
  }));
  assert.deepEqual(out, ['OWNER', 'SUPPLIER', 'ADMIN']);
});

test('ctrRequiredRoles · 不在 SIGN_ROLE_ORDER 里的角色追加到末尾，不丢', () => {
  const f = fn('ctrRequiredRoles');
  const out = plain(f({ type: 'material_contract', signatures: [{ signerRole: 'WITNESS' }] }));
  assert.deepEqual(out, ['OWNER', 'SUPPLIER', 'WITNESS']);
});

test('ctrRequiredRoles · 重复签署角色不重复计入', () => {
  const f = fn('ctrRequiredRoles');
  const out = plain(f({
    type: 'material_contract',
    signatures: [{ signerRole: 'OWNER' }, { signerRole: 'OWNER' }],
  }));
  assert.deepEqual(out, ['OWNER', 'SUPPLIER']);
});

test('ctrStatusTag · 已知状态给中文+色标，未知状态原样显示（暴露新枚举）', () => {
  const f = fn('ctrStatusTag');
  assert.match(f({ status: 'DRAFT' }), /待签/);
  assert.match(f({ status: 'SIGNED' }), /已签/);
  assert.match(f({ status: 'RETURNED' }), /已退回/);
  // 未知枚举原样显示，不吞成「未知」
  assert.match(f({ status: 'NEW_STATE' }), /NEW_STATE/);
  assert.match(f({}), /—/);
});

test('ctrTypeLabel · 优先 meta.archiveTypes 的 label，退本地表，最后原样', () => {
  const f = fn('ctrTypeLabel');
  const meta = { archiveTypes: [{ type: 'material_contract', label: '材料采购合同' }] };
  assert.equal(f(meta, 'material_contract'), '材料采购合同');
  assert.equal(f(null, 'material_contract'), '材料合同');
  assert.equal(f(null, 'labor_agreement'), '劳务协议');
  assert.equal(f(null, 'brand_new_type'), 'brand_new_type');
  assert.equal(f(null, ''), '—');
});

test('ctrCounts · total/pending/signed 三数自洽（pending+signed 恒等于 total）', () => {
  const f = fn('ctrCounts');
  const items = [
    { status: 'SIGNED' }, { status: 'DRAFT' }, { status: 'RETURNED' }, { status: 'SIGNED' },
  ];
  const r = plain(f(items));
  assert.deepEqual(r, { total: 4, pending: 2, signed: 2 });
  assert.equal(r.pending + r.signed, r.total, '三个数字必须自洽');
  const empty = plain(f([]));
  assert.deepEqual(empty, { total: 0, pending: 0, signed: 0 });
});

test('ctrListEmpty · 空态必须告诉用户「归口角色是谁、去哪建单」', () => {
  const f = fn('ctrListEmpty');
  const meta = { archiveWriteRoles: { material_contract: ['ADMIN', 'OWNER'] }, roles: [] };
  const html = f(meta, 'material_contract');
  assert.match(html, /本组还没有材料合同/);
  assert.match(html, /档案归口|archiveWriteRoles/);
  // 归口角色要翻成中文，不能显示 OWNER 这种枚举
  assert.match(html, /业主|平台管理员/);
  assert.equal(/archiveWriteRoles<\/span><\/span><\/div>/.test(html), false, '不能只显示字段名');
});

test('ctrRow · 未填金额显式「未填金额」，不倒成金额 0', () => {
  const f = fn('ctrRow');
  const html = f({ id: 'C-001', title: '材料合同', amount: null, createdAt: '2026-12-01T00:00:00Z' });
  assert.match(html, /未填金额/);
  // 关键：null 不能被当成 0 渲染。ctrRow 自己先判了 null/undefined 才调 fmtMoney，
  // 所以这里看到的是「未填金额」而不是「0」。
  assert.equal(/·\s*0\s*·/.test(html), false, 'null 金额不能被渲染成 0');
  // 而 amount=0 是真金额，必须正常显示（不能被当成「未填」）
  const html2 = f({ id: 'C-001', title: '材料合同', amount: 0, createdAt: '2026-12-01T00:00:00Z' });
  assert.equal(/未填金额/.test(html2), false, '0 元是真金额，不能显示成未填');
  assert.match(html2, /0/);
});

test('ctrRow · 已签显示签署时间，未签显示创建时间', () => {
  const f = fn('ctrRow');
  const signed = f({ id: 'C-1', amount: 100, signedAt: '2026-12-06T07:37:00.000Z', createdAt: '2026-12-01T00:00:00Z' });
  assert.match(signed, /签署 /);
  assert.equal(/创建 /.test(signed), false);
  const draft = f({ id: 'C-1', amount: 100, createdAt: '2026-12-01T00:00:00Z' });
  assert.match(draft, /创建 /);
});

test('ctrRow · 标题与 id 都做 HTML 转义', () => {
  const f = fn('ctrRow');
  const html = f({ id: 'C-1"x', title: '<img src=x>', amount: 1 });
  assert.equal(/<img/.test(html), false);
  assert.match(html, /&lt;img/);
});

test('makeCtrSignState / makeCtrReadState · 初始态字段齐全且 mode=loading', () => {
  const sign = plain(fn('makeCtrSignState')(35, 'material_contract'));
  assert.equal(sign.no, 35);
  assert.equal(sign.p, 's35', 'p 用于生成 DOM id 前缀');
  assert.equal(sign.type, 'material_contract');
  assert.equal(sign.mode, 'loading');
  assert.equal(sign.busy, false);
  assert.equal(sign.bound, false);
  assert.deepEqual(sign.items, []);

  const read = plain(fn('makeCtrReadState')(36, 'material_contract'));
  assert.equal(read.p, 's36');
  assert.equal(read.mode, 'loading');
  assert.equal(read.view, null);
});

test('makeCtrSignState · 每次返回新对象（不能共用同一个 state，否则多屏互相污染）', () => {
  const f = fn('makeCtrSignState');
  const a = f(35, 'material_contract');
  const b = f(35, 'material_contract');
  assert.notEqual(a, b);
  a.items.push('x');
  assert.equal(b.items.length, 0);
});

/* ==========================================================================
 * parseQuoteItemsStrict：报价录入闸门
 * ======================================================================== */

test('parseQuoteItemsStrict · 合法 5 列 → items，字段名 unitPrice', () => {
  const f = fn('parseQuoteItemsStrict');
  const r = plain(f('水泥,42.5,袋,10,25\n黄沙,中砂,方,3,120'));
  assert.equal(r.err, undefined, '不应有错误');
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].name, '水泥');
  assert.equal(r.items[0].qty, 10);
  assert.equal(r.items[0].unitPrice, 25);
});

test('parseQuoteItemsStrict · 单价可省略（4 列）→ unitPrice 缺省而非 0', () => {
  const f = fn('parseQuoteItemsStrict');
  // 直接看沙箱对象（不经 JSON），才能区分 undefined 与 null
  const r = f('水泥,42.5,袋,10');
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].unitPrice, undefined, '缺省单价必须是 undefined，不能被填成 0');
  assert.equal(r.items[0].qty, 10);
  // 顺带确认：它不会被误当作「免费」，后续必须是「未报价」语义
  assert.notEqual(r.items[0].unitPrice, 0);
});

test('parseQuoteItemsStrict · 少于 4 列 → 出错并回显出错行', () => {
  const f = fn('parseQuoteItemsStrict');
  const r = f('水泥,42.5,袋');
  assert.ok(r.err);
  assert.match(r.err, /至少 4 列/);
  assert.match(r.err, /水泥,42\.5,袋/, '必须回显出问题的那一行，否则用户不知道改哪');
});

test('parseQuoteItemsStrict · 数量为 0 / 负数 / 非数字 → 拒绝', () => {
  const f = fn('parseQuoteItemsStrict');
  for (const qty of ['0', '-1', 'abc', '']) {
    const r = f(`水泥,42.5,袋,${qty},25`);
    assert.ok(r.err, `qty=${JSON.stringify(qty)} 应被拒绝`);
    assert.match(r.err, /数量必须是正数/);
  }
});

test('parseQuoteItemsStrict · 单价非空但非数字 → 拒绝（空单价是「未报价」，非法单价是笔误）', () => {
  const f = fn('parseQuoteItemsStrict');
  const r = f('水泥,42.5,袋,10,abc');
  assert.ok(r.err);
  assert.match(r.err, /单价必须是数字/);
});

test('parseQuoteItemsStrict · 全空 / 只有换行 → 提示「至少填一条」', () => {
  const f = fn('parseQuoteItemsStrict');
  for (const bad of ['', '   ', '\n\n\n', null, undefined]) {
    const r = f(bad);
    assert.ok(r.err, `输入 ${JSON.stringify(bad)} 应报错`);
    assert.match(r.err, /至少填一条|至少 4 列/);
  }
});

test('parseQuoteItemsStrict · 中文逗号与英文逗号都能分隔', () => {
  const f = fn('parseQuoteItemsStrict');
  const a = plain(f('水泥，42.5，袋，10，25'));
  const b = plain(f('水泥,42.5,袋,10,25'));
  assert.equal(a.items[0].name, '水泥');
  assert.equal(a.items[0].qty, 10);
  assert.equal(a.items[0].unitPrice, b.items[0].unitPrice);
});

test('parseQuoteItemsStrict · 各行首尾空格被裁掉', () => {
  const f = fn('parseQuoteItemsStrict');
  const r = plain(f('  水泥 , 42.5 , 袋 , 10 , 25  '));
  assert.equal(r.items[0].name, '水泥');
  assert.equal(r.items[0].spec, '42.5');
});

test('parseQuoteItemsStrict · 遇错即停，返回第一个错误而不是全部（避免一次甩一堆）', () => {
  const f = fn('parseQuoteItemsStrict');
  const r = f('好行,规格,单位,10,25\n坏行,规格\n又一行,规格,单位,5');
  assert.ok(r.err);
  assert.match(r.err, /坏行/, '应报第二行（第一个出错的）');
  assert.equal(r.items, undefined, '有错时不返回半截 items，避免用户误用');
});

test('SIGN_ROLE_ORDER 常量：签署顺序是本系统口径，不许被悄悄改动', () => {
  assert.deepEqual(plain(val('SIGN_ROLE_ORDER')), ['OWNER', 'SUPPLIER', 'CONTRACTOR', 'ADMIN']);
});

test('CTR_META 常量：两类合同的默认签署角色与跳转屏号', () => {
  const meta = plain(val('CTR_META'));
  assert.deepEqual(Object.keys(meta).sort(), ['labor_agreement', 'material_contract']);
  assert.deepEqual(meta.material_contract.roles, ['OWNER', 'SUPPLIER']);
  assert.deepEqual(meta.labor_agreement.roles, ['OWNER', 'CONTRACTOR']);
  assert.equal(meta.material_contract.signScreen, '35');
  assert.equal(meta.material_contract.readScreen, '36');
  assert.equal(meta.labor_agreement.signScreen, '38');
  assert.equal(meta.labor_agreement.readScreen, '39');
});
