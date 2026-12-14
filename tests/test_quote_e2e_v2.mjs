/**
 * tests/test_quote_e2e_v2.mjs · 报价环节端到端闭环（S-05 / WF_06 → S-06a / WF_07 → WF_08）
 *
 * 【为什么单独建一个文件】
 * test_flow_gates_v2.mjs 已经覆盖了报价的「发送」侧（C1 门禁、C3 收件人校验），
 * 但 /api/flow/quotes/{id}/(reply|negotiate|finalize) 三个动作此前一行测试都没有。
 * 搜 quote 只会命中 test_skeleton_dom_ctr_quote.mjs —— 那是前端 DOM 骨架，
 * 不碰后端。本文件补的就是这一段空白。
 *
 * 【与 test_flow_gates_v2 的分工】
 * 那边测「门禁该拦的有没有拦住」，这边测「该走通的能不能走通」，
 * 以及报价与上下游（预算 / 合同 / 档案 / 通知）的衔接是否正确。
 *
 * 【覆盖的业务链路】
 *   WF_01~WF_04 顺序推进 → WF_05 业主总价确认（上游，C1 的解锁条件）
 *   → POST /api/flow/quotes           发送报价清单
 *   → POST /api/flow/quotes/:id/reply      供应商回复
 *   → POST /api/flow/quotes/:id/negotiate  多轮议价
 *   → POST /api/flow/quotes/:id/finalize   业主定价确认（下游 C4 的解锁条件）
 *   → POST /api/flow/contracts + sign      合同签署（验证报价 → 合同的衔接）
 *
 * 【测试方法说明】
 * 沿用 helpers_v2.mjs 的进程内直连方式（makeEngine + req），与既有 v2 测试一致。
 * 注意这走的是 engine.request 而非真实 HTTP，鉴权中间件不在覆盖范围内 ——
 * 这是本项目测试体系的既有边界，本文件不改变它。
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeEngine, req, login, artifactSnapshot, artifactRestore } from './helpers_v2.mjs';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

const PG = 'PG-001';

let engine, dataDir, snap;
let tAdmin, tOwner, tDesign, tSupplier, tSupplier2, tContractor;

/* 报价单 id 在多个 test 之间传递，用模块级变量保存 */
let quoteId;

const step = (token, stageKey, action = 'COMPLETE') =>
  req(engine, 'POST', `/api/flow/${PG}/step`, { action, stageKey }, token, undefined,
      { 'idempotency-key': `step-${stageKey}-${action}` });

const sendQuote = (token, body, key) =>
  req(engine, 'POST', '/api/flow/quotes', body, token, undefined, { 'idempotency-key': key });

const quoteAction = (token, id, action, body, key) =>
  req(engine, 'POST', `/api/flow/quotes/${id}/${action}`, body, token, undefined,
      { 'idempotency-key': key });

before(() => {
  snap = artifactSnapshot();
  ({ engine, dataDir } = makeEngine('wb_v2_quote_e2e_'));
  tAdmin = login(engine, 'admin', ADMIN_PASSWORD);
  tOwner = login(engine, 'own001', DEMO_PASSWORD);
  tDesign = login(engine, 'des001', DEMO_PASSWORD);
  tSupplier = login(engine, 'mat001', DEMO_PASSWORD);
  tSupplier2 = login(engine, 'mat002', DEMO_PASSWORD);
  tContractor = login(engine, 'con001', DEMO_PASSWORD);
});

after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  artifactRestore(snap);
});

/* ==================================================================
 * 第 0 段：上游准备
 * C1 要求业主总价确认（WF_05）后才能发报价，而 WF_05 又要求顺序链
 * 走到第 5 步。所以必须先把 WF_01~WF_05 推完，这是报价的前置条件。
 * ================================================================== */
test('上游：推进 WF_01~WF_05，使 C1 具备解锁条件', () => {
  assert.equal(step(tOwner, 'WF_01_BUDGET_NEGOTIATION').status, 200);
  assert.equal(step(tDesign, 'WF_02_DRAWING_CONFIRMED').status, 200);
  assert.equal(step(tDesign, 'WF_03_SITE_INFO_SYNCED').status, 200);
  assert.equal(step(tDesign, 'WF_04_BUDGET_TABLE_READY').status, 200);
  assert.equal(step(tOwner, 'WF_05_OWNER_PRICE_CONFIRMED').status, 200);

  const st = engine.d.flowStates.find((x) => x.projectId === PG);
  assert.equal(st.currentOrder, 5, '总价确认后应停在第 5 阶');
  assert.ok(st.ownerPriceConfirmed && st.ownerPriceConfirmed.by, '总价确认须带操作人');
});

/* ==================================================================
 * 第 1 段：输入校验 —— 缺字段一律 400，不得产生副作用
 * ================================================================== */
test('输入校验：缺 projectId / toUserIds / items 时 400，且不落库', () => {
  const before = engine.d.quotes.length;

  const noProject = sendQuote(tDesign, { toUserIds: ['gacct-mat-001'], items: [{ name: 'x', qty: 1 }] }, 'q-in-1');
  assert.equal(noProject.status, 400);
  assert.equal(noProject.body.errCode, 'MISSING_FIELD');

  const noTo = sendQuote(tDesign, { projectId: PG, items: [{ name: 'x', qty: 1 }] }, 'q-in-2');
  assert.equal(noTo.status, 400);
  assert.equal(noTo.body.errCode, 'MISSING_FIELD');

  const noItems = sendQuote(tDesign, { projectId: PG, toUserIds: ['gacct-mat-001'], items: [] }, 'q-in-3');
  assert.equal(noItems.status, 400);
  assert.equal(noItems.body.errCode, 'MISSING_FIELD');

  assert.equal(engine.d.quotes.length, before, '被拒请求不得写入任何报价单');
});

/* ==================================================================
 * 第 2 段：处理 —— 发送报价单
 * 校验四件事：状态码、报价单结构、定向通知、归档归类
 * ================================================================== */
test('发送：设计发报价清单 → 落库 + 定向通知 + 归档归类到 documents', () => {
  const res = sendQuote(tDesign, {
    projectId: PG,
    toUserIds: ['gacct-mat-001', 'gacct-con-001'],
    items: [
      { name: '瓷砖', spec: '750x1500', unit: '㎡', qty: 120, unitPrice: 268, note: '主卫墙面' },
      { name: '防水涂料', spec: 'JS-II', unit: 'kg', qty: 80, unitPrice: 32 },
    ],
    note: '首轮报价，请核对工程量',
  }, 'q-send-1');

  assert.equal(res.status, 200, JSON.stringify(res.body).slice(0, 300));
  const q = res.body.data.quote;
  quoteId = q.id;

  /* --- 输出结构 --- */
  assert.equal(q.status, 'SENT');
  assert.equal(q.round, 1, '首轮报价 round 应为 1');
  assert.equal(q.projectId, PG);
  assert.equal(q.from, 'gacct-des-001', '发件人应为设计账号 userId');
  assert.deepEqual(q.toUserIds.sort(), ['gacct-con-001', 'gacct-mat-001'].sort());

  /* 明细逐条核对，含 qty 数值化与 note 原文 */
  assert.equal(q.items.length, 2);
  assert.equal(q.items[0].name, '瓷砖');
  assert.equal(q.items[0].qty, 120);
  assert.equal(q.items[0].unitPrice, 268);
  assert.equal(q.items[0].note, '主卫墙面');
  assert.equal(q.items[1].name, '防水涂料');

  /* unitPrice 缺省时保留 null，而不是被 Number() 变成 0 —— 两者语义不同 */
  const noPrice = sendQuote(tDesign, {
    projectId: PG, toUserIds: ['gacct-mat-001'],
    items: [{ name: '待询价项', qty: 5 }],
  }, 'q-send-noprice');
  assert.equal(noPrice.status, 200);
  assert.equal(noPrice.body.data.quote.items[0].unitPrice, null, '未填单价应保留 null');

  /* --- 副作用 1：定向通知，仅投递给收件人 ---
     断言分三层，缺一层就可能放过「发错人」的缺陷：
       ① 本单通知总数正确
       ② 收件人集合精确匹配（不是只看数量）
       ③ 全库范围内，本单不得出现任何非收件人的通知
     ③ 单独查 engine.d.notifications 而不是过滤后的 mine，
     因为「过滤后看不到」和「根本没有」是两件事。 */
  const mine = engine.d.notifications.filter((n) => n.refId === q.id);
  assert.equal(mine.length, 2, '两名收件人各一条通知');
  assert.deepEqual(
    mine.map((n) => n.toUserId).sort(),
    ['gacct-con-001', 'gacct-mat-001'].sort(),
    '通知收件人必须精确等于 toUserIds'
  );
  const leaked = engine.d.notifications.filter(
    (n) => n.refId === q.id && !['gacct-con-001', 'gacct-mat-001'].includes(n.toUserId)
  );
  assert.equal(leaked.length, 0, `本单通知泄露给了非收件人：${leaked.map((n) => n.toUserId).join(',')}`);

  /* --- 副作用 2：归档归到 documents，不放宽可见范围 --- */
  assert.ok(res.body.data.archiveRef && res.body.data.archiveRef.id, '应返回归档引用');
  assert.equal(res.body.data.archiveRef.type, 'documents');
  const doc = engine.d.archives.find((a) => a.id === res.body.data.archiveRef.id);
  assert.ok(doc, '归档记录应存在');
  assert.equal(doc.type, 'documents');
  assert.equal(doc.projectId, PG);
  assert.equal(doc.status, 'ARCHIVED');

  /* --- 副作用 3：流程状态推进到 WF_06 --- */
  const st = engine.d.flowStates.find((x) => x.projectId === PG);
  assert.equal(st.currentStage, 'WF_06_QUOTE_SENT');
  assert.equal(st.currentOrder, 6);

  /* --- 副作用 4：审计留痕 ---
     audit() 的字段是 { action, principalId, role, target, detail }，
     项目组 id 存在 target 里，不是 projectId。 */
  assert.ok(
    engine.d.audit.some((a) => a.action === 'QUOTE_SEND' && a.target === PG),
    'QUOTE_SEND 审计应以 projectId 作为 target'
  );
  const sendAudit = engine.d.audit.find((a) => a.action === 'QUOTE_SEND');
  assert.equal(sendAudit.principalId, 'gacct-des-001', '审计应记录操作人');
  assert.ok(sendAudit.detail.includes(q.id), '审计详情应含报价单号');
});

/* ==================================================================
 * 第 3 段：回复（reply）—— 供应商回话
 * ================================================================== */
test('回复：参与方（供应商）可回复，非参与方被 403', () => {
  /* 参与方回复 */
  const r = quoteAction(tSupplier, quoteId, 'reply', { content: '瓷砖可供应，工期 7 天' }, 'q-reply-1');
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  assert.equal(r.body.data.reply.quoteId, quoteId);
  assert.equal(r.body.data.reply.from, 'gacct-mat-001');
  assert.equal(r.body.data.reply.content, '瓷砖可供应，工期 7 天');
  assert.equal(r.body.data.reply.toUserId, 'gacct-des-001', '默认回到发件人');

  assert.ok(engine.d.quoteReplies.some((x) => x.id === r.body.data.reply.id));
  assert.ok(engine.d.audit.some((a) => a.action === 'QUOTE_REPLY'));

  /* 非参与方（组内但非本单收件人）回复 → 403 */
  const outsider = quoteAction(tSupplier2, quoteId, 'reply', { content: '我也想说两句' }, 'q-reply-2');
  assert.equal(outsider.status, 403);
  assert.equal(outsider.body.errCode, 'PERMISSION_DENIED');

  /* 跨组用户回复 → 403 */
  const crossGroup = quoteAction(tContractor, 'quo-not-exist', 'reply', { content: 'x' }, 'q-reply-3');
  assert.equal(crossGroup.status, 404, '不存在的报价单应 404，而非泄露存在性');
});

/* ==================================================================
 * 第 4 段：议价（negotiate）—— 多轮，round 自增，状态转 NEGOTIATING
 * ================================================================== */
test('议价：多轮往返，round 自增、状态转 NEGOTIATING、明细留档', () => {
  const n1 = quoteAction(tSupplier, quoteId, 'negotiate', {
    content: '单价需上调', items: [{ name: '瓷砖', qty: 120, unitPrice: 285 }],
  }, 'q-neg-1');
  assert.equal(n1.status, 200, JSON.stringify(n1.body).slice(0, 300));
  assert.equal(n1.body.data.round, 2, '首轮议价为第 2 轮');
  assert.equal(n1.body.data.quote.status, 'NEGOTIATING');
  assert.equal(n1.body.data.negotiation.content, '单价需上调');
  assert.equal(n1.body.data.negotiation.items[0].unitPrice, 285);

  /* 第二轮议价：显式传 round 应被采纳 */
  const n2 = quoteAction(tDesign, quoteId, 'negotiate', {
    round: 3, content: '最多 275',
  }, 'q-neg-2');
  assert.equal(n2.status, 200);
  assert.equal(n2.body.data.round, 3);
  assert.equal(n2.body.data.quote.round, 3, '报价单 round 应同步');

  const all = engine.d.quoteNegotiations.filter((x) => x.quoteId === quoteId);
  assert.equal(all.length, 2, '两轮议价都应留档');
  assert.deepEqual(all.map((x) => x.round), [2, 3]);
  assert.ok(engine.d.audit.some((a) => a.action === 'QUOTE_NEGOTIATE'));
});

/* ==================================================================
 * 第 5 段：定价（finalize）—— 仅 OWNER/ADMIN，需 confirmed:true
 * ================================================================== */
test('定价校验：非业主/管理员被 403，缺 confirmed 被 400', () => {
  /* 设计不能定价 */
  const byDesign = quoteAction(tDesign, quoteId, 'finalize', { confirmed: true, totalAmount: 40000 }, 'q-fin-1');
  assert.equal(byDesign.status, 403);
  assert.equal(byDesign.body.errCode, 'PERMISSION_DENIED');

  /* 供应商不能定价 */
  const bySupplier = quoteAction(tSupplier, quoteId, 'finalize', { confirmed: true }, 'q-fin-2');
  assert.equal(bySupplier.status, 403);

  /* 业主缺 confirmed:true */
  const noConfirm = quoteAction(tOwner, quoteId, 'finalize', { totalAmount: 40000 }, 'q-fin-3');
  assert.equal(noConfirm.status, 400);
  assert.equal(noConfirm.body.errCode, 'MISSING_FIELD');

  /* 以上都不应改变状态 */
  const q = engine.d.quotes.find((x) => x.id === quoteId);
  assert.notEqual(q.status, 'FINALIZED', '校验失败不得置为 FINALIZED');
});

/* ==================================================================
 * 第 6 段：定价成功 + 与下游衔接
 * ================================================================== */
test('定价成功：写回总价与确认凭证，并解锁下游 C4', () => {
  const fin = quoteAction(tOwner, quoteId, 'finalize', { confirmed: true, totalAmount: 38600 }, 'q-fin-4');
  assert.equal(fin.status, 200, JSON.stringify(fin.body).slice(0, 300));

  const q = engine.d.quotes.find((x) => x.id === quoteId);
  assert.equal(q.status, 'FINALIZED');
  assert.equal(q.totalAmount, 38600);
  assert.ok(q.finalizedAt, '应记录定价时间');
  assert.ok(q.ownerPriceConfirmed && q.ownerPriceConfirmed.by, '应写入业主确认凭证');

  /* 流程态同步 */
  const st = engine.d.flowStates.find((x) => x.projectId === PG);
  assert.ok(st.ownerPriceConfirmed, '流程态应带总价确认');
  assert.equal(st.quoteConfirmed, true);

  assert.ok(engine.d.audit.some((a) => a.action === 'QUOTE_FINALIZE'));

  /* --- 下游衔接 1：定价后不可再议价 --- */
  const afterSealed = quoteAction(tSupplier, quoteId, 'negotiate', { content: '还想再谈' }, 'q-fin-5');
  assert.equal(afterSealed.status, 409, 'FINALIZED 后议价应被拒');
  assert.equal(afterSealed.body.errCode, 'QUOTE_SEALED');

  /* --- 下游衔接 2：C4 解锁，合同可签署并回传 --- */
  const ctr = req(engine, 'POST', '/api/flow/contracts', {
    projectId: PG, type: 'material_contract', title: '报价确定后的材料合同',
    quoteId, amount: 38600,
  }, tSupplier, undefined, { 'idempotency-key': 'q-ctr-1' });
  assert.equal(ctr.status, 200, JSON.stringify(ctr.body).slice(0, 300));
  const contract = ctr.body.data.contract;
  assert.equal(contract.quoteId, quoteId, '合同应可关联到报价单（上下游溯源）');

  // D-S1：材料合同两方签署 —— 业主先在逐方签署接口登记 OWNER 席位，
  // 供应商的 /sign 只补 SUPPLIER 这一签，应签方到齐才置 SIGNED（否则 409 SIGNERS_INCOMPLETE）。
  const ownerSig = req(engine, 'POST', `/api/v2/contracts/${contract.id}/signature`,
    { signerRole: 'OWNER' }, tOwner, undefined, { 'idempotency-key': 'q-ctr-1b' });
  assert.equal(ownerSig.status, 200, JSON.stringify(ownerSig.body).slice(0, 200));

  const signed = req(engine, 'POST', `/api/flow/contracts/${contract.id}/sign`,
    { signed: true }, tSupplier, undefined, { 'idempotency-key': 'q-ctr-2' });
  assert.equal(signed.status, 200);
  assert.equal(signed.body.data.contract.status, 'SIGNED');
  assert.ok(signed.body.data.archiveId, '签署应同步归档');
});

/* ==================================================================
 * 第 7 段：流程视图 —— 报价在状态视图里可见
 * ================================================================== */
test('流程视图：GET /api/flow/:projectId 能看到报价确认状态', () => {
  const view = req(engine, 'GET', `/api/flow/${PG}`, undefined, tOwner, {});
  assert.equal(view.status, 200);
  const v = view.body.data;
  assert.equal(v.quoteConfirmed, true, '视图应反映报价已确认');
  assert.ok(v.ownerPriceConfirmed, '视图应带总价确认信息');
});

/* ==================================================================
 * 第 8 段：隔离性 —— 报价带 projectId，不串组
 *
 * 注意 own001 只是 PG-001 的业主（designatedMembers 里 PG-002 的 owner
 * 是 gacct-own-002）。所以访问 PG-002 返回 403 才是正确行为 ——
 * 这不是缺陷，正是组隔离在生效。断言要按这个预期写。
 * ================================================================== */
test('隔离：其他项目组看不到本组报价（跨组访问 403）', () => {
  const other = engine.d.quotes.filter((x) => x.projectId === 'PG-002');
  assert.equal(other.length, 0, 'PG-001 的报价不应出现在 PG-002');

  const view = req(engine, 'GET', '/api/flow/PG-002', undefined, tOwner, {});
  assert.equal(view.status, 403, 'own001 不属于 PG-002，跨组访问应被拒绝');
  assert.ok(
    ['PERMISSION_DENIED', 'WINDOW_ACCESS_DENIED', 'NOT_GROUP_MEMBER'].includes(view.body.errCode),
    `跨组应给出权限类错误码，实际 ${view.body.errCode}`
  );

  /* 反向确认：本组视图仍可正常读取，说明上面不是被普遍拦掉 */
  const mine = req(engine, 'GET', `/api/flow/${PG}`, undefined, tOwner, {});
  assert.equal(mine.status, 200);
});
