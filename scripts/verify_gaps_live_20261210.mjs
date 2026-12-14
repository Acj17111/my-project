/**
 * 线上验证 #3（unsplit 补记）+ #2-A（查漏 checks）
 *
 * ⚠️ 本脚本会修改线上数据（PG-005：出稿 → 审批 → 拆分 → 撤回）。
 * 还原：脚本末尾会自动 unsplit + renegotiate；若中途失败请按打印的提示手工还原。
 *
 * 验证点：
 *   #3  unsplit 落一条 BUDGET_BOOK_UNSPLIT，金额 = 整档总额，agentId = 席位 AI
 *   #2-A split 响应带 checks（4 项全过）；GET /books 也带（刷新后仍可见）；均不落库
 */
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';
const BASE = 'http://127.0.0.1:4174';
const GROUP = 'PG-005';
const WIN = 'eng_budget';

async function login(u) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: u, password: u === 'admin' ? ADMIN_PASSWORD : DEMO_PASSWORD }),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(`登录失败 ${u}: ${j.errCode}`);
  return j.data.token;
}
async function api(method, path, token, body, key) {
  const h = { 'Content-Type': 'application/json', 'x-session-token': token };
  if (key) h['Idempotency-Key'] = key;
  const r = await fetch(`${BASE}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ok: j.ok, code: j.errCode, data: j.data };
}
let pass = 0, fail = 0;
const check = (c, l, e) => { if (c) { pass++; console.log(`  [OK]   ${l}`); } else { fail++; console.log(`  [FAIL] ${l}${e ? ' — ' + e : ''}`); } };

const main = async () => {
  console.log('='.repeat(70));
  console.log('#3 unsplit 补记 + #2-A 查漏 checks · 线上验证（PG-005）');
  console.log('='.repeat(70));

  const aib = await login('aib005');
  const own = await login('own005');
  const des = await login('des005');
  const pma = await login('pma005');
  const admin = await login('admin');
  const stamp = Date.now();

  // 前置：窗口需 NEGOTIATING
  const w0 = (await api('GET', `/api/v2/budget/windows?projectId=${GROUP}`, admin)).data.items
    .find((x) => x.windowType === WIN);
  console.log(`\n窗口：status=${w0.status} tier=${w0.tierKey} area=${w0.area}`);
  if (w0.status !== 'NEGOTIATING') {
    console.log(`[跳过] 窗口不在 NEGOTIATING，无法出稿`);
    process.exit(2);
  }

  // ① 出稿 + 审批
  const bk = await api('POST', '/api/v2/budget/books', aib, { projectId: GROUP, windowType: WIN, area: 128 }, `v-book-${stamp}`);
  check(bk.status === 200, 'AI 出稿', `status=${bk.status} code=${bk.code}`);
  if (bk.status !== 200) { console.log(JSON.stringify(bk).slice(0, 300)); process.exit(1); }
  const bookId = bk.data.book.id;
  const total = bk.data.book.amountTotal;
  console.log(`  书：${bookId} · 总额 ${total}`);

  for (const [step, tok] of [['design', des], ['manager', pma], ['owner', own]]) {
    const r = await api('POST', `/api/v2/budget/books/${bookId}/approve`, tok, { step }, `v-apv-${step}-${stamp}`);
    check(r.status === 200, `审批 ${step}`, `status=${r.status} code=${r.code}`);
  }

  // ② 拆分 —— 验证 #2-A
  const sp = await api('POST', `/api/v2/budget/books/${bookId}/split`, aib, {}, `v-split-${stamp}`);
  check(sp.status === 200, '拆分成功');
  const ck = sp.data && sp.data.checks;
  check(!!ck, 'split 响应带 checks');
  if (ck) {
    console.log(`  checks.ok=${ck.ok} 项：${ck.items.map((x) => `${x.code}:${x.ok ? '✓' : '✗'}`).join(' ')}`);
    check(ck.ok === true, '四项全部一致', JSON.stringify(ck.items.filter((x) => !x.ok)));
    check(ck.items.length === 4, '共 4 项检查', String(ck.items.length));
    check(ck.items.map((x) => x.code).join(',') === 'C1,C2,C3,C4', 'code 顺序 C1..C4');
  }
  check(!Object.prototype.hasOwnProperty.call(sp.data.book.split, 'checks'), 'checks 未落库（book.split 无该字段）');

  // ③ GET /books 也带 checks（刷新可见）
  const list = (await api('GET', `/api/v2/budget/books?projectId=${GROUP}&windowType=${WIN}`, admin)).data.items;
  const fromList = list.find((b) => b.id === bookId);
  check(!!(fromList && fromList.checks), 'GET /books 对已拆的书带 checks（刷新后仍可见）');
  check(fromList && fromList.checks && fromList.checks.ok === (ck && ck.ok), '列表里的 checks 与 POST 响应一致');

  // ④ 撤回 —— 验证 #3
  const before = (await api('GET', '/api/v2/agents/actions?size=200', admin)).data.items
    .filter((x) => x.action === 'BUDGET_BOOK_UNSPLIT').length;
  const un = await api('POST', `/api/v2/budget/books/${bookId}/unsplit`, aib, {}, `v-unsplit-${stamp}`);
  check(un.status === 200, '撤回拆分成功', `status=${un.status} code=${un.code}`);
  const afterList = (await api('GET', `/api/v2/agents/actions?size=200`, admin)).data.items;
  const unspRecs = afterList.filter((x) => x.action === 'BUDGET_BOOK_UNSPLIT');
  check(unspRecs.length === before + 1, '撤回落了一条 BUDGET_BOOK_UNSPLIT', `${before} → ${unspRecs.length}`);
  const rec = unspRecs[0];
  if (rec) {
    console.log(`  记录：agentCode=${rec.agentCode} role=${rec.agentRole} amt=${rec.result.amountTotal} actionLabel=${rec.actionLabel}`);
    check(rec.actionLabel === '清单撤回', 'actionLabel = 清单撤回', rec.actionLabel);
    check(rec.result.amountTotal === total, '金额 = 整档总额（不是清单金额）', `${rec.result.amountTotal} vs ${total}`);
    check(rec.agentRole === 'AI_BUDGET', 'agentId 是席位 AI', rec.agentRole);
  }

  // ⑤ 拆-撤-拆 计数
  await api('POST', `/api/v2/budget/books/${bookId}/split`, aib, {}, `v-split2-${stamp}`);
  const wk = (await api('GET', '/api/v2/agents', admin)).data.weekCalls;
  console.log(`\n  byAction: ${JSON.stringify(wk.byAction)}`);
  check((wk.byAction.BUDGET_BOOK_SPLIT || 0) >= 2, 'SPLIT 计数 ≥2');
  check((wk.byAction.BUDGET_BOOK_UNSPLIT || 0) >= 1, 'UNSPLIT 计数 ≥1');
  const sum = Object.keys(wk.byAction).reduce((a, k) => a + wk.byAction[k], 0);
  check(sum === wk.total, '全部分项之和 === total', `${sum} vs ${wk.total}`);

  // ⑥ 还原
  console.log('\n--- 还原 ---');
  const u2 = await api('POST', `/api/v2/budget/books/${bookId}/unsplit`, aib, {}, `v-restore-${stamp}`);
  console.log(`  unsplit: ${u2.status}`);
  const r2 = await api('POST', `/api/v2/budget/window/${GROUP}/renegotiate`, own, { reason: '线上验证后还原' }, `v-ren-${stamp}`);
  console.log(`  renegotiate: ${r2.status} ${r2.code || 'OK'}`);
  const wEnd = (await api('GET', `/api/v2/budget/windows?projectId=${GROUP}`, admin)).data.items.find((x) => x.windowType === WIN);
  console.log(`  窗口终态：${wEnd.status}`);

  console.log('\n' + '='.repeat(70));
  console.log(`结果：pass=${pass} fail=${fail}`);
  console.log('='.repeat(70));
  process.exit(fail === 0 ? 0 : 1);
};
main().catch((e) => { console.error('异常：', e.message); process.exit(1); });
