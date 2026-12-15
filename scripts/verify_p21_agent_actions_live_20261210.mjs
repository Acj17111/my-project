/**
 * 线上验证 P2-1：agentCalls 多动作
 *
 * 在真实运行的服务上跑一遍完整链路，确认四类动作各落一条调用记录：
 *   初估 → 迭代 → 出稿 → 四步审批 → 拆分
 * 并核对 byAction / scanned / skipped 三个新字段。
 *
 * ⚠️⚠️ 本脚本会**修改线上数据** ⚠️⚠️
 * ---------------------------------------------------------------
 * 它对**运行中的实例**（默认 127.0.0.1:4174）执行真实写操作：
 *   业主定档 → AI 出稿 → 四步审批 → 拆分 → 重复拆分
 * 跑完之后目标组（默认 PG-006）的 eng_budget 窗口会被推到 **SPLIT** 态。
 *
 * 还原方法（两步，顺序不能反）：
 *   1. AI 撤回拆分：POST /api/v2/budget/books/{bookId}/unsplit（aib001 身份）
 *      —— 必须先把 split 删掉，否则下一步 renegotiate 会 409 WINDOW_SPLIT
 *   2. 业主重议回预算中：POST /api/v2/budget/window/{group}/renegotiate
 *      —— 不做这步，窗口停在 CONFIRMED，后续出稿会 409 WINDOW_NOT_NEGOTIATING
 *
 * 为什么保留这个脚本：它是唯一能从外部证明「多动作埋点在真实服务上生效」的证据，
 * 单元测试只能证明代码逻辑对，证明不了服务加载了这份代码。
 * 但它不该出现在 CI 里 —— 它是有副作用的冒烟脚本，须人工执行。
 *
 * 用法：node scripts/verify_p21_agent_actions_live_20261210.mjs
 */
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';
const BASE = 'http://127.0.0.1:4174';
const GROUP = 'PG-006';

async function login(username) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: DEMO_PASSWORD }),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(`登录失败 ${username}: ${j.errCode}`);
  return j.data.token;
}

async function api(method, path, token, body, key) {
  const headers = { 'Content-Type': 'application/json', 'x-session-token': token };
  if (key) headers['Idempotency-Key'] = key;
  const r = await fetch(`${BASE}${path}`, {
    method, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ok: j.ok, code: j.errCode, data: j.data, message: j.message };
}

let pass = 0, fail = 0;
const check = (cond, label, extra) => {
  if (cond) { pass += 1; console.log(`  [OK]   ${label}`); }
  else { fail += 1; console.log(`  [FAIL] ${label}${extra ? ' — ' + extra : ''}`); }
};

const countByAction = async (tok) => {
  const r = await api('GET', '/api/v2/agents/actions?size=200', tok);
  const items = (r.data && r.data.items) || [];
  const by = {};
  for (const it of items) by[it.action] = (by[it.action] || 0) + 1;
  return { items, by, total: (r.data && r.data.total) || 0 };
};

const main = async () => {
  console.log('='.repeat(64));
  console.log('线上验证 P2-1：agentCalls 多动作（PG-006）');
  console.log('='.repeat(64));

  const aib = await login('aib001');
  const own = await login('own006');
  const des = await login('des006');
  const pma = await login('pma006');
  const admin = await login('admin').catch(async () => {
    const r = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
    });
    return (await r.json()).data.token;
  });

  const before = await countByAction(admin);
  console.log(`\n基线：total=${before.total}  ${JSON.stringify(before.by)}`);

  const stamp = Date.now();

  // ---- ① 初估（若已有则重算一次，changed 无所谓） ----
  const est = await api('POST', `/api/v2/budget/window/${GROUP}/estimate`, aib, { area: 128 }, `p21-est-${stamp}`);
  check(est.status === 200, '初估成功', `status=${est.status} code=${est.code}`);

  // ---- ② 迭代 ----
  const iter = await api('POST', `/api/v2/budget/window/${GROUP}/iterations`, own,
    { unitPrice: 900, note: 'P2-1 线上验证用迭代' }, `p21-iter-${stamp}`);
  check(iter.status === 200, '方案迭代成功', `status=${iter.status} code=${iter.code}`);

  // ---- ③ 出稿 ----
  const book = await api('POST', '/api/v2/budget/books', aib,
    { projectId: GROUP, windowType: 'eng_budget', area: 128 }, `p21-book-${stamp}`);
  check(book.status === 200, '出稿成功', `status=${book.status} code=${book.code}`);
  if (book.status !== 200) { console.log(JSON.stringify(book).slice(0, 300)); process.exit(1); }
  const bookId = book.data.book.id;
  console.log(`  新书 ${bookId}`);

  // ---- ④ 四步审批 ----
  for (const [step, tok, label] of [['design', des, '设计复核'], ['manager', pma, '项管审核'], ['owner', own, '业主确认']]) {
    const r = await api('POST', `/api/v2/budget/books/${bookId}/approve`, tok, { step }, `p21-apv-${step}-${stamp}`);
    check(r.status === 200, `${label}通过`, `status=${r.status} code=${r.code}`);
  }

  // ---- ⑤ 拆分 ----
  const sp = await api('POST', `/api/v2/budget/books/${bookId}/split`, aib, {}, `p21-split-${stamp}`);
  check(sp.status === 200 && sp.data.changed === true, '拆分成功', `status=${sp.status} code=${sp.code}`);

  // ---- ⑥ 拆分幂等重调（不得新增记录）----
  const midCount = (await countByAction(admin)).by.BUDGET_BOOK_SPLIT || 0;
  const sp2 = await api('POST', `/api/v2/budget/books/${bookId}/split`, aib, {}, `p21-split2-${stamp}`);
  const afterIdem = await countByAction(admin);
  check(sp2.status === 200 && sp2.data.changed === false, '重复拆分 changed:false');
  check((afterIdem.by.BUDGET_BOOK_SPLIT || 0) === midCount, '幂等重调不新增调用记录',
    `before=${midCount} after=${afterIdem.by.BUDGET_BOOK_SPLIT || 0}`);

  // ---- ⑦ 汇总核对 ----
  const after = afterIdem;
  console.log(`\n改动后：total=${after.total}  ${JSON.stringify(after.by)}`);
  console.log(`  增量：total +${after.total - before.total}，` +
    `CREATE +${(after.by.BUDGET_BOOK_CREATE || 0) - (before.by.BUDGET_BOOK_CREATE || 0)}，` +
    `SPLIT +${(after.by.BUDGET_BOOK_SPLIT || 0) - (before.by.BUDGET_BOOK_SPLIT || 0)}，` +
    `ITER +${(after.by.BUDGET_ITERATION || 0) - (before.by.BUDGET_ITERATION || 0)}`);

  check((after.by.BUDGET_BOOK_CREATE || 0) > (before.by.BUDGET_BOOK_CREATE || 0), '出稿动作已记录 BUDGET_BOOK_CREATE');
  check((after.by.BUDGET_BOOK_SPLIT || 0) > (before.by.BUDGET_BOOK_SPLIT || 0), '拆分动作已记录 BUDGET_BOOK_SPLIT');
  check((after.by.BUDGET_ITERATION || 0) > (before.by.BUDGET_ITERATION || 0), '迭代动作已记录 BUDGET_ITERATION');

  // ---- ⑧ 拆分的金额必须是整档总额，不是清单金额 ----
  const splitRec = after.items.filter((x) => x.action === 'BUDGET_BOOK_SPLIT')[0];
  if (splitRec) {
    const amt = splitRec.result.amountTotal;
    console.log(`\n拆分记录金额：${amt}`);
    check(amt === 117760, '拆分记录金额 = 整档总额 117760', `实际 ${amt}`);
    check(![58880, 50637, 8243].includes(amt), '拆分记录金额不等于任何一张清单金额');
  }

  // ---- ⑨ agentWeekCalls 新字段 ----
  //
  // 【注意用 admin 而不是 aib】GET /api/v2/agents 有 AGENT_ROSTER_ROLES 门禁
  // （engine.js:310 / 5345，白名单 OWNER/PROJECT_ADMIN/ADMIN），AI_BUDGET 访问是 403。
  // 403 响应体是 {ok:false,errCode,message,traceId}，没有 data —— 用 aib 取 ag.data.weekCalls
  // 会抛 TypeError: Cannot read properties of undefined。
  // 这里检查的是「统计口径」（weekCalls 的字段结构），与「谁能看」无关，所以用有权限的 admin。
  const ag = await api('GET', '/api/v2/agents', admin);
  const wk = ag.data.weekCalls;
  console.log(`\nweekCalls: total=${wk.total} byAction=${JSON.stringify(wk.byAction)} scanned=${wk.scanned} skipped=${JSON.stringify(wk.skipped)}`);
  // 【不硬编码键名】原写死 4 个 KEYS 再断言「分项之和 === total」。
  // 2026-12-10 加了第五个动作（BUDGET_BOOK_UNSPLIT / 清单撤回）后：
  //   · 若本脚本跑过 unsplit，同周会多一条 UNSPLIT 记录，而 KEYS 里没有它 →
  //     sum < total → 这条 check 假 FAIL（代码没问题，是脚本侧口径没跟上）。
  // 改成直接遍历 byAction 的**实际键**求和，新增动作不需要改脚本。
  // 「四个键齐全」一并改成「至少包含核心四类」，避免再次因新增而脆。
  const CORE_KEYS = ['BUDGET_ESTIMATE', 'BUDGET_ITERATION', 'BUDGET_BOOK_CREATE', 'BUDGET_BOOK_SPLIT'];
  const byAction = wk.byAction || {};
  const actualKeys = Object.keys(byAction);
  check(CORE_KEYS.every((k) => Object.prototype.hasOwnProperty.call(byAction, k)),
    'byAction 含核心四类动作（值为 0 也在）', JSON.stringify(actualKeys));
  const sum = actualKeys.reduce((a, k) => a + (Number(byAction[k]) || 0), 0);
  check(sum === wk.total,
    'byAction 全部分项之和 === total（按实际键求和，新增动作也不会漏算）',
    `${sum} vs ${wk.total}；键=${actualKeys.join('/')}`);
  check(typeof wk.scanned === 'number', 'scanned 已返回', String(wk.scanned));
  check(wk.skipped && typeof wk.skipped.invalid === 'number' && typeof wk.skipped.beforeWeek === 'number',
    'skipped 分 invalid/beforeWeek 两项', JSON.stringify(wk.skipped));
  check(wk.scanned === wk.total + (wk.skipped.invalid || 0) + (wk.skipped.beforeWeek || 0),
    '对账式 scanned === total + invalid + beforeWeek',
    `${wk.scanned} vs ${wk.total}+${wk.skipped.invalid}+${wk.skipped.beforeWeek}`);

  // ---- ⑩ AI 预算员能否进屏 22 ----
  //
  // 【2026-12-15 方案 B 更正】原断言是「AI_BUDGET 访问 /api/v2/agents 应被 403 拒绝」。
  // 方案 B 落地后规则变了：
  //   · AGENT_ROSTER_ROLES 放开 AI_BUDGET / AI_DOC → 再返回 403 说明白名单没生效；
  //   · 但服务端必须强制收窄：AI 只能看到「自己那一行」，summary 按自己重算；
  //   · GET /agents/actions 对 AI 强制 agentId = 登录 userId（忽略外部 query）。
  // 所以这里改为断言「能进 + 只见自己 + 看不到别人」，而不是断言 403。
  const aibAgents = await api('GET', '/api/v2/agents', aib);
  check(aibAgents.status === 200, 'AI_BUDGET 可进 /api/v2/agents（方案 B 白名单生效）',
    `实际 status=${aibAgents.status} code=${aibAgents.code}`);
  if (aibAgents.status === 200) {
    const items = (aibAgents.data && aibAgents.data.items) || [];
    check(items.length === 1 && items[0].code === 'AIB-001',
      'AI_BUDGET 名下名册只回自己那一行（gacct-aib-001）',
      `实际 ${items.length} 条：${items.map((x) => x.code).join(',')}`);
    const sm = (aibAgents.data && aibAgents.data.summary) || {};
    check(sm.total === 1 && sm.byRole && sm.byRole.AI_BUDGET === 1 && !sm.byRole.AI_DOC,
      'AI 视角 summary 按自己重算（total=1，只有本角色）',
      JSON.stringify(sm));
  }
  const aibSeekOther = await api('GET', '/api/v2/agents/actions?agentId=gacct-aib-002', aib);
  const seekItems = (aibSeekOther.data && aibSeekOther.data.items) || [];
  check(aibSeekOther.status === 200
    && seekItems.every((x) => String(x.agentId) === 'gacct-aib-001'),
    'AI_BUDGET 传 ?agentId= 别人的 id 不生效（服务端强制 agentId = 登录 userId）',
    `status=${aibSeekOther.status} 返回 ${seekItems.length} 条，` +
    `其中非本人 ${seekItems.filter((x) => String(x.agentId) !== 'gacct-aib-001').length} 条`);

  // 反向回归：非授权角色（设计）仍必须 403 —— 白名单放开的是 AI 角色，不是所有角色。
  const desAgents = await api('GET', '/api/v2/agents', des);
  check(desAgents.status === 403 && desAgents.code === 'PERMISSION_DENIED',
    'DESIGN 访问 /api/v2/agents 仍被 403 拒绝（门禁未被误放开）',
    `实际 status=${desAgents.status} code=${desAgents.code}`);

  console.log('\n' + '='.repeat(64));
  console.log(`结果：pass=${pass} fail=${fail}`);
  console.log('='.repeat(64));
  process.exit(fail === 0 ? 0 : 1);
};

main().catch((e) => { console.error('脚本异常：', e.message); process.exit(1); });
