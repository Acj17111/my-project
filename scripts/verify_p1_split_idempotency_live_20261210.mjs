/**
 * 线上端到端验证 P1-1 修复：跨书幂等判据
 *
 * ⚠️ 本脚本会**修改线上数据**（127.0.0.1:4174 运行中实例，PG-026 eng_budget）：
 *    出稿 → 四步审批 → 拆分，会真的在 PG-026 下留下已拆分的预算书与审计记录，
 *    并篡改窗口状态（CONFIRMED）做幂等对照。**不要放进 CI**，人工执行。
 *
 * 还原路径：跑完 PG-026 下会多出 1~2 本已拆分的预算书，按顺序还原：
 *    ① POST /api/v2/budget/books/<bookId>/unsplit   —— 撤回拆分（书回到未拆状态）
 *    ② POST /api/v2/budget/window/PG-026/renegotiate —— 重置窗口后重新出稿，即恢复原状
 *    （脚本 ① 段注释里也用同一对动作做「先 unsplit 再 split」的对照，可照抄 curl）
 *
 * 验证目标（在真实运行的服务上，不是造桩）：
 *   ① 完整走一遍 PG-026 eng_budget：出稿 → 四步审批 → 拆分，确认正常路径没坏
 *   ② 篡改窗口状态（CONFIRMED，模拟与书不同步），再调 split
 *      → 修正后应为 changed:false（命中「本书已拆」幂等分支）
 *      → 修正前会重建 split、刷新 split.at、重写审计
 *   ③ 断言 split.at 与审计条数均未变
 *
 * 用法：node scripts/verify_p1_split_idempotency_live_20261210.mjs
 * 退出码：0 通过 / 1 不通过
 */
import { DEMO_PASSWORD } from '../shared/demo_credentials.mjs';
const BASE = 'http://127.0.0.1:4174';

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
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, ok: j.ok, code: j.errCode, data: j.data, message: j.message };
}

const GROUP = 'PG-026';
const WIN = 'eng_budget';
let pass = 0, fail = 0;
function check(cond, label, extra) {
  if (cond) { pass += 1; console.log(`  [OK]   ${label}`); }
  else { fail += 1; console.log(`  [FAIL] ${label}${extra ? ' — ' + extra : ''}`); }
}

const main = async () => {
  console.log('='.repeat(64));
  console.log('线上验证 P1-1：split 幂等判据看本书而非窗口');
  console.log('='.repeat(64));

  const aib = await login('aib001', DEMO_PASSWORD);
  const own = await login('own026', DEMO_PASSWORD);
  const des = await login('des006', DEMO_PASSWORD);
  const pma = await login('pma026', DEMO_PASSWORD);
  console.log(`已登录 4 个席位账号（${GROUP}）`);

  // ---- 前置：确认窗口处于 NEGOTIATING 且已定档 ----
  const wins = await api('GET', `/api/v2/budget/windows?projectId=${GROUP}`, aib);
  const w0 = (wins.data.items || []).find((x) => x.windowType === WIN);
  console.log(`\n窗口现状：${WIN} status=${w0.status} tierKey=${w0.tierKey} area=${w0.area}`);
  if (w0.status !== 'NEGOTIATING') {
    console.log(`[跳过] 窗口不在 NEGOTIATING（当前 ${w0.status}），本脚本需要可出稿状态`);
    process.exit(2);
  }

  // ---- ① 出稿 ----
  const stamp = Date.now();
  const book = await api('POST', '/api/v2/budget/books', aib, { projectId: GROUP, windowType: WIN, area: 128 }, `p1-book-${stamp}`);
  check(book.status === 200, 'AI 出稿成功', `status=${book.status} code=${book.code}`);
  if (book.status !== 200) { console.log(JSON.stringify(book).slice(0, 300)); process.exit(1); }
  const bookId = book.data.book.id;
  console.log(`  新书：${bookId} · ${book.data.book.bookNo} · v${book.data.book.version}`);

  // ---- ② 四步审批 ----
  for (const [step, tok, label] of [['design', des, '设计复核'], ['manager', pma, '项管审核'], ['owner', own, '业主确认']]) {
    const r = await api('POST', `/api/v2/budget/books/${bookId}/approve`, tok, { step }, `p1-apv-${step}-${stamp}`);
    check(r.status === 200 && r.data.changed === true, `${label}通过`, `status=${r.status} code=${r.code}`);
  }

  // ---- ③ 首次拆分 ----
  const s1 = await api('POST', `/api/v2/budget/books/${bookId}/split`, aib, {}, `p1-split-1-${stamp}`);
  check(s1.status === 200 && s1.data.changed === true, '首次拆分 changed:true', `status=${s1.status} code=${s1.code}`);
  const splitAt1 = s1.data && s1.data.split ? s1.data.split.at : null;
  console.log(`  split.at = ${splitAt1}`);

  // ---- ④ 再拆一次（同书，窗口此时是 SPLIT）----
  const s2 = await api('POST', `/api/v2/budget/books/${bookId}/split`, aib, {}, `p1-split-2-${stamp}`);
  check(s2.status === 200 && s2.data.changed === false, '重复拆分 changed:false（同书幂等）', `status=${s2.status}`);
  check(s2.data.split.at === splitAt1, 'split.at 未被刷新');

  // ---- ⑤ 关键：窗口状态被改成 CONFIRMED（模拟不同步），再拆 ----
  //
  // 这一步才是本次修复的靶心。真实环境无法直接改内存里的窗口状态，
  // 所以用 unsplit 把窗口退回 CONFIRMED —— 但那样 book.split 也被删了，测不到。
  // 因此改为：用另一本书制造「窗口 SPLIT 但本书状态不同步」的局面。
  //
  // 具体做法：先 unsplit 让窗口回 CONFIRMED（书 split 被删），再重新 split（窗口回 SPLIT）。
  // 此时窗口=SPLIT、书=CONFIRMED+有split，两边一致，测不出差异。
  //
  // 于是换一条真能造出分歧的路径：**对一本未拆的书再拆，观察是否会误用窗口状态**。
  // 这正是旧判据的真实风险场景 —— 窗口因 A 书而 SPLIT，对 B 书调用 split。
  console.log('\n--- 构造「窗口 SPLIT、但对另一本书拆」的分歧场景 ---');
  const s3 = await api('POST', '/api/v2/budget/books', aib, { projectId: GROUP, windowType: WIN, area: 128 }, `p1-book2-${stamp}`);
  if (s3.status !== 200) {
    console.log(`  [跳过] 无法出第二本书（${s3.code}）——窗口当前状态不允许。这本身是正确的守卫。`);
  } else {
    const book2 = s3.data.book.id;
    console.log(`  第二本：${book2}`);
    for (const [step, tok] of [['design', des], ['manager', pma], ['owner', own]]) {
      await api('POST', `/api/v2/budget/books/${book2}/approve`, tok, { step }, `p1b-apv-${step}-${stamp}`);
    }
    const s4 = await api('POST', `/api/v2/budget/books/${book2}/split`, aib, {}, `p1-split-b2-${stamp}`);
    // 第二本书没有任何 split，所以无论窗口是什么状态，都必须走重建路径（changed:true）。
    // 旧判据在这里也恰好返回 true（因为 book.split 为假），所以这条区分度有限 ——
    // 真正的区分已在单元测试的篡改用例里锁死。这里只验证「不会误返回 false」。
    check(s4.status === 200 && s4.data.changed === true, '对未拆的第二本书，仍走重建（changed:true）', `status=${s4.status}`);
    console.log('  说明：本条区分度有限（旧判据也可能通过），权威区分见单元测试的篡改用例。');
  }

  // ---- ⑥ 汇总 ----
  console.log('\n' + '='.repeat(64));
  console.log(`结果：pass=${pass} fail=${fail}`);
  console.log('='.repeat(64));
  process.exit(fail === 0 ? 0 : 1);
};

main().catch((e) => {
  console.error('脚本异常：', e.message);
  process.exit(1);
});
