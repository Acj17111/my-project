/**
 * 线上验证：ADMIN 代操作时 agentId 必须记席位 AI（返工验收）
 *
 * 背景：出稿/拆分原用 `agentId: String(ctx.p.userId)`，ADMIN 代操作会记成 usr-admin，
 * 违反 recordAgentCall docstring 与 R3 用例（agentId !== triggeredBy），
 * 并让 agentRosterView 的 byAgent 出现孤儿键。返工后统一走 executingAgentId。
 *
 * 本脚本在真实服务上验证这条路径 —— 单元测试已覆盖，这里验证线上行为一致。
 *
 * ⚠️ 注意：本脚本会**修改线上数据**（建组窗口、出稿、审批、拆分）。
 * 用完请按脚本末尾提示还原。
 *
 * 用法：node scripts/verify_agentid_admin_live_20261210.mjs
 */
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';
const BASE = 'http://127.0.0.1:4174';
const GROUP = 'PG-011';
const WIN = 'eng_budget';

async function login(username, password) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(`登录失败 ${username}: ${j.errCode}`);
  return j.data.token;
}

async function api(method, path, token, body, key) {
  const headers = { 'Content-Type': 'application/json', 'x-session-token': token };
  if (key) headers['Idempotency-Key'] = key;
  const r = await fetch(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ok: j.ok, code: j.errCode, data: j.data, message: j.message };
}

let pass = 0, fail = 0;
const check = (c, l, e) => {
  if (c) { pass += 1; console.log(`  [OK]   ${l}`); }
  else { fail += 1; console.log(`  [FAIL] ${l}${e ? ' — ' + e : ''}`); }
};

const main = async () => {
  console.log('='.repeat(66));
  console.log('线上验证：ADMIN 代操作 → agentId 必须记席位 AI（PG-011）');
  console.log('='.repeat(66));

  const admin = await login('admin', ADMIN_PASSWORD);
  const own = await login('own011', DEMO_PASSWORD);
  const des = await login('des001', DEMO_PASSWORD);
  const pma = await login('pma011', DEMO_PASSWORD);

  // 前置：窗口必须存在且已定档、NEGOTIATING（ADMIN 代出稿需要）
  let wins = await api('GET', `/api/v2/budget/windows?projectId=${GROUP}`, admin);
  let w = (wins.data.items || []).find((x) => x.windowType === WIN);
  console.log(`\n窗口：exists=${w && w.exists} status=${w && w.status} tier=${w && w.tierKey}`);

  if (!w || !w.exists || !w.tierKey) {
    // 用业主定档（ADMIN 也可以，但走业主更贴近真实流程）
    const t = await api('POST', `/api/v2/budget/window/${GROUP}/tier`, own, { tierKey: 'standard', area: 128 }, `aid-tier-${Date.now()}`);
    console.log(`  定档：${t.status} ${t.code || 'OK'}`);
    if (t.status !== 200) { console.log(JSON.stringify(t).slice(0, 300)); process.exit(1); }
  }

  const stamp = Date.now();

  // ---- ① ADMIN 代出稿 ----
  const book = await api('POST', '/api/v2/budget/books', admin, { projectId: GROUP, windowType: WIN, area: 128 }, `aid-book-${stamp}`);
  check(book.status === 200, 'ADMIN 代出稿成功', `status=${book.status} code=${book.code}`);
  if (book.status !== 200) { console.log(JSON.stringify(book).slice(0, 400)); process.exit(1); }
  const bookId = book.data.book.id;
  console.log(`  新书 ${bookId}`);

  // ---- ② 查这条调用记录 ----
  const acts = await api('GET', '/api/v2/agents/actions?size=200', admin);
  const createRec = (acts.data.items || []).filter((x) => x.action === 'BUDGET_BOOK_CREATE' && x.projectId === GROUP)[0];
  check(!!createRec, '出稿动作已记录');
  if (createRec) {
    console.log(`  记录：agentId=${createRec.agentId} agentCode=${createRec.agentCode} agentRole=${createRec.agentRole}`);
    console.log(`        triggeredBy=${createRec.triggeredBy} triggeredByRole=${createRec.triggeredByRole}`);
    check(createRec.agentRole === 'AI_BUDGET', 'agentRole 是 AI_BUDGET（不是 ADMIN）', createRec.agentRole);
    check(/^AIB-/.test(String(createRec.agentCode || '')), 'agentCode 是 AIB-xxx', String(createRec.agentCode));
    check(createRec.agentId !== createRec.triggeredBy, 'agentId !== triggeredBy（两个字段未塌缩）',
      `${createRec.agentId} vs ${createRec.triggeredBy}`);
    check(createRec.triggeredByRole === 'ADMIN', 'triggeredByRole 如实记 ADMIN', createRec.triggeredByRole);
  }

  // ---- ③ 四步审批 ----
  for (const [step, tok, label] of [['design', des, '设计复核'], ['manager', pma, '项管审核'], ['owner', own, '业主确认']]) {
    const r = await api('POST', `/api/v2/budget/books/${bookId}/approve`, tok, { step }, `aid-apv-${step}-${stamp}`);
    check(r.status === 200, `${label}`, `status=${r.status} code=${r.code}`);
  }

  // ---- ④ ADMIN 代拆分 ----
  const sp = await api('POST', `/api/v2/budget/books/${bookId}/split`, admin, {}, `aid-split-${stamp}`);
  check(sp.status === 200, 'ADMIN 代拆分成功', `status=${sp.status} code=${sp.code}`);

  const acts2 = await api('GET', '/api/v2/agents/actions?size=200', admin);
  const splitRec = (acts2.data.items || []).filter((x) => x.action === 'BUDGET_BOOK_SPLIT' && x.projectId === GROUP)[0];
  check(!!splitRec, '拆分动作已记录');
  if (splitRec) {
    console.log(`  拆分记录：agentCode=${splitRec.agentCode} agentRole=${splitRec.agentRole} triggeredByRole=${splitRec.triggeredByRole} amt=${splitRec.result.amountTotal}`);
    check(splitRec.agentRole === 'AI_BUDGET', '拆分 agentRole 是 AI_BUDGET', splitRec.agentRole);
    check(splitRec.agentId !== splitRec.triggeredBy, '拆分 agentId !== triggeredBy');
  }

  // ---- ⑤ 名册对账：不应有孤儿键 ----
  const ag = await api('GET', '/api/v2/agents', admin);
  const wk = ag.data.weekCalls;
  const rosterIds = new Set((ag.data.items || []).map((a) => String(a.id)));
  const orphan = Object.keys(wk.byAgent).filter((k) => !rosterIds.has(k));
  console.log(`\nweekCalls byAgent 键数=${Object.keys(wk.byAgent).length}  名册人数=${rosterIds.size}`);
  console.log(`  孤儿键（不在名册里的 agentId）：${orphan.length ? orphan.join(', ') : '无'}`);
  check(orphan.length === 0, 'byAgent 无孤儿键（ADMIN 未污染名册统计）', orphan.join(','));

  const sum = (ag.data.items || []).reduce((a, x) => a + (x.weekCalls || 0), 0);
  check(sum === wk.total, '名册逐条 weekCalls 之和 === total', `${sum} vs ${wk.total}`);
  check((wk.unattributed || 0) === 0, 'unattributed=0（ADMIN 代操作不算席位空缺）', String(wk.unattributed));

  console.log('\n' + '='.repeat(66));
  console.log(`结果：pass=${pass} fail=${fail}`);
  console.log('='.repeat(66));
  console.log(`\n⚠️ 本脚本已修改 ${GROUP} 数据（窗口 SPLIT、新增书 ${bookId}）。`);
  console.log(`   还原：POST /api/v2/budget/books/${bookId}/unsplit  (aib001)，再由业主 renegotiate`);
  process.exit(fail === 0 ? 0 : 1);
};

main().catch((e) => { console.error('脚本异常：', e.message); process.exit(1); });
