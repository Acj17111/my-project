#!/usr/bin/env node
/**
 * scripts/verify_t6_acceptance_20261229.mjs —— T6 跨外部勾稽（⑥ 用户验收）一键复验
 *
 * ============ 这个脚本解决什么问题 ============
 *
 * 依据 docs/T6跨外部勾稽立项申请_20261222_v1.md（TC-T6-20261222-01）§六 A1–A7 与
 * §七 2026-12-29 试点方案 A 书面结论：在一台隔离引擎的真实预算书上，用英文契约版
 * CSV 模板（itemId,bookId,listKey,seq,name,unit,quantity,measuredQty,remark）经
 * 受控导入端点 POST /api/v2/budget/books/{id}/items/import-measured 导入图纸工程量，
 * 逐条核对 A1–A7 七项验收判据，输出 PASS/FAIL 与机器可读 JSON。
 *
 * ============ 副作用声明（只读） ============
 *
 * ① 真业务写请求：本脚本用 `'POST'` 调的是本进程隔离引擎的受控导入端点，
 *    不连云端 4174、不碰 data/ 或 store.json，数据流仅落在 os.tmpdir() 沙箱。
 * ② 直接写 store：无 .flush() / d.<集合>.push() / store.replace() / store.reset()
 *    直接调用；所有写入都由隔离引擎端点内部完成，随沙箱销毁。
 * ③ 隔离识别：mkdtempSync(os.tmpdir()) + makeEngine() 强隔离，结束自动清理。
 *
 * 还原路径：无（本脚本不产生仓库写入；临时目录在 finally 中 rmSync 清理）。
 *
 * ============ 用法 ============
 *
 *   node scripts/verify_t6_acceptance_20261229.mjs            # 验收报告（默认）
 *   node scripts/verify_t6_acceptance_20261229.mjs --json     # 机器可读
 *
 * 退出码：0 全部 PASS；1 有 FAIL；2 环境异常。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { OpsEngine } from '../shared/engine.js';
import { JsonStore } from '../shared/store.js';
import * as BudgetImportAdapter from '../shared/budget_import_adapter.js';
import { ITEM_DEVIATION_THRESHOLD } from '../shared/budget_items.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGS = process.argv.slice(2);
const JSON_OUT = ARGS.includes('--json');
const TOKEN_EXPIRES = '2099-01-01T00:00:00.000Z';
const IMPORT_PATH = (bookId) => `/api/v2/budget/books/${bookId}/items/import-measured`;
const TMP = [];

const results = [];
function rec(id, level, detail) {
  results.push({ id, level, detail });
  if (!JSON_OUT) console.log(`  ${level === 'PASS' ? '✓' : '✗'} ${id}  — ${detail}`);
}

function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't6_acceptance_'));
  TMP.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
}
function cleanup() {
  for (const d of TMP) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
}
const POST = (engine, p, body, token) =>
  engine.request({ method: 'POST', path: p, body: body || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });
const GET = (engine, p, token, query) =>
  engine.request({ method: 'GET', path: p, query: query || {}, headers: token ? { authorization: `Bearer ${token}` } : {} });

function mint(engine, username) {
  const acc = engine.d.groupAccounts.find((a) => a.username === username)
    || engine.d.users.find((a) => a.username === username);
  if (!acc) throw new Error(`seed 里应有账号 ${username}`);
  const token = `tok-${username}`;
  engine.d.sessions[token] = { userId: acc.id, createdAt: new Date().toISOString(), expiresAt: TOKEN_EXPIRES };
  return token;
}

function splitBook(engine) {
  const own = mint(engine, 'own001'), aib = mint(engine, 'aib001');
  const des = mint(engine, 'des001'), pma = mint(engine, 'pma001');
  POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: 'standard', area: 128 }, own);
  POST(engine, '/api/v2/budget/window/PG-001/estimate', {}, aib);
  const book = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128 }, aib).body.data.book;
  POST(engine, `/api/v2/budget/books/${book.id}/approve`, { step: 'design' }, des);
  POST(engine, `/api/v2/budget/books/${book.id}/approve`, { step: 'manager' }, pma);
  POST(engine, `/api/v2/budget/books/${book.id}/approve`, { step: 'owner' }, own);
  const r = POST(engine, `/api/v2/budget/books/${book.id}/split`, {}, aib);
  if (r.status !== 200) throw new Error(`夹具 split 失败：${JSON.stringify(r.body)}`);
  const items = (engine.d.budgetItems || []).filter((x) => x && String(x.bookId) === String(book.id));
  return { book, items, aib };
}

/** 按英文契约版 CSV 模板表头拼一行/多行（UTF-8 BOM + CRLF，与模板格式一致） */
function csvOf(items, ratios) {
  const lines = [BudgetImportAdapter.BUDGET_IMPORT_CSV_HEADER];
  ratios.forEach((ratio, i) => {
    const it = items[i];
    if (!it) return;
    const mq = ratio === null || ratio === undefined ? '' : String(Math.round(it.quantity * ratio * 100) / 100);
    lines.push([it.id, it.bookId, it.listKey, it.seq, it.name, it.unit, it.quantity, mq, '图纸工程量验收'].join(','));
  });
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
const checksOf = (engine, bookId, token) => {
  const books = GET(engine, '/api/v2/budget/books', token, { projectId: 'PG-001', windowType: 'eng_budget' }).body.data.items;
  return books.find((b) => b.id === bookId).checks.items;
};

try {
  if (!JSON_OUT) console.log('════════ T6 跨外部勾稽 · ⑥ 用户验收（A1–A7）════════');

  // A1 有实测值 → C13 生效判红；A6 金额字段不变
  {
    const engine = makeEngine();
    const { book, items, aib } = splitBook(engine);
    const before = items.map((x) => JSON.stringify(x));
    const csv = csvOf(items, [1.02, 1.12, 0.90]); // +2% 阈内、+12% 超阈、-10% 超阈
    const r = POST(engine, IMPORT_PATH(book.id), { execute: true, csvText: csv }, aib);
    const chk = checksOf(engine, book.id, aib);
    const c13 = chk.filter((x) => String(x.code).startsWith('C13'));
    const after = (engine.d.budgetItems || []).filter((x) => x && String(x.bookId) === String(book.id));
    const amountSame = before.every((s, i) => {
      const b = JSON.parse(s), a = after[i];
      return a.quantity === b.quantity && a.unitPrice === b.unitPrice && a.amount === b.amount && a.name === b.name;
    });
    rec('A1', r.status === 200 && r.body.data.applied && c13.length === 1 && c13[0].ok === false && /2 条/.test(c13[0].detail)
      ? 'PASS' : 'FAIL',
      `实测值导入 → C13:material 判红（超阈 2 条），端点 applied=true、detail=${c13[0] ? c13[0].detail.slice(0, 80) : '无 C13'}`);
    rec('A6', amountSame && chk.length === 22 ? 'PASS' : 'FAIL',
      `只改 measuredQty，quantity/unitPrice/amount 全不变；既有 21 项 + C13 = ${chk.length} 项`);
  }

  // A2 无实测值 → 不触发
  {
    const engine = makeEngine();
    const { book, items, aib } = splitBook(engine);
    const r = POST(engine, IMPORT_PATH(book.id), { execute: true, csvText: csvOf(items, [null, null, null]) }, aib);
    const chk = checksOf(engine, book.id, aib);
    rec('A2', r.status === 200 && r.body.data.applied === false && chk.length === 21 && !chk.some((x) => String(x.code).startsWith('C13'))
      ? 'PASS' : 'FAIL', `空 measuredQty → 全部 UNMEASURED 跳过、不追加 C13，既有 21 项不变`);
  }

  // A3 外部导入映射正确 / 非法值被拒
  {
    const engine = makeEngine();
    const { book, items, aib } = splitBook(engine);
    const it = items[0];
    const okCsv = '\uFEFF' + BudgetImportAdapter.BUDGET_IMPORT_CSV_HEADER + '\r\n'
      + [it.id, it.bookId, it.listKey, it.seq, it.name, it.unit, it.quantity, String(Math.round(it.quantity * 1.02 * 100) / 100), 'ok'].join(',') + '\r\n';
    const parsed = BudgetImportAdapter.parseMeasuredCsv(okCsv);
    const plan = BudgetImportAdapter.planMeasuredImport(parsed.rows, items);
    const badStatuses = ['-1', 'abc', 'NaN'].map((bad) => {
      const csv = okCsv.replace(/,[\d.]+\s*,ok/, `,${bad},ok`);
      return POST(engine, IMPORT_PATH(book.id), { execute: true, csvText: csv }, aib);
    });
    const badHeader = BudgetImportAdapter.parseMeasuredCsv('a,b,c\r\n1,2,3').reason;
    const badKey = BudgetImportAdapter.parseMeasuredCsv(okCsv.replace(it.id, 'bi-WRONG')).reason;
    rec('A3', parsed.ok && plan.updates.length === 1 && plan.updates[0].itemId === it.id
      && badStatuses.every((x) => x.status === 400 && x.body.errCode === 'BAD_CSV_ROW')
      && badHeader === 'BAD_HEADER' && badKey === 'BAD_CSV_ROW'
      ? 'PASS' : 'FAIL', `行键映射正确；负数/非数/NaN/错表头/错主键均被拒（400 BAD_CSV_ROW / BAD_HEADER）`);
  }

  // A4 受控导入不越界
  {
    const engine = makeEngine();
    const { book, items, aib } = splitBook(engine);
    const noExec = POST(engine, IMPORT_PATH(book.id), { csvText: csvOf(items, [1.5]) }, aib);
    const adapterSrc = fs.readFileSync(path.join(ROOT, 'shared/budget_import_adapter.js'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const pure = !/\b(fetch|XMLHttpRequest|child_process|spawn|execSync|process\.env|readFileSync|writeFileSync)\b/.test(adapterSrc);
    const se = spawnSync(process.execPath, [path.join(ROOT, 'scripts/check_script_sideeffects_20261210.mjs'), '--shared'],
      { cwd: ROOT, encoding: 'utf8' });
    rec('A4', noExec.status === 400 && noExec.body.errCode === 'IMPORT_DISABLED' && pure && se.status === 0
      ? 'PASS' : 'FAIL',
      `默认不执行（400 IMPORT_DISABLED）；不联网/不硬编码/不读 env；--shared 只读库检查 exit=${se.status}`);
  }

  // A5 口径固化：默认 5%、可覆盖
  {
    const engine = makeEngine();
    const { book, items, aib } = splitBook(engine);
    const csv = csvOf(items, [1.02]); // +2%
    const rows = BudgetImportAdapter.parseMeasuredCsv(csv).rows;
    const defN = BudgetImportAdapter.planMeasuredImport(rows, items).deviations.length;
    const overN = BudgetImportAdapter.planMeasuredImport(rows, items, { deviationThreshold: 0.01 }).deviations.length;
    const r = POST(engine, IMPORT_PATH(book.id), { execute: true, csvText: csv, opts: { deviationThreshold: 0.01 } }, aib);
    rec('A5', ITEM_DEVIATION_THRESHOLD === 0.05 && defN === 0 && overN === 1 && r.body.data.threshold === 0.01
      ? 'PASS' : 'FAIL', `默认 5%（2% 阈内）、覆盖 1%（2% 判红）；文档与实现一致`);
  }

  // A7 可回滚
  {
    const engine = makeEngine();
    const { book, items, aib } = splitBook(engine);
    const before = items.map((x) => JSON.stringify(x));
    POST(engine, IMPORT_PATH(book.id), { csvText: csvOf(items, [1.5]) }, aib);
    const after = (engine.d.budgetItems || []).filter((x) => x && String(x.bookId) === String(book.id)).map((x) => JSON.stringify(x));
    const chk = checksOf(engine, book.id, aib);
    rec('A7', JSON.stringify(before) === JSON.stringify(after) && chk.length === 21
      ? 'PASS' : 'FAIL', `不接数据源/不显式 execute → 逐字节回到「未量测」现状，既有 21 项不变`);
  }

  const pass = results.filter((x) => x.level === 'PASS').length;
  const fail = results.length - pass;
  if (JSON_OUT) {
    console.log(JSON.stringify({ ok: fail === 0, pass, fail, threshold: ITEM_DEVIATION_THRESHOLD, results }, null, 2));
  } else {
    console.log('');
    console.log(`结论：${fail === 0 ? '✓ A1–A7 全部 PASS（验收通过）' : `✗ ${fail} 项 FAIL`}（通过 ${pass} / 失败 ${fail}）`);
  }
  process.exit(fail === 0 ? 0 : 1);
} catch (e) {
  console.error('环境异常：', e && e.message ? e.message : String(e));
  process.exit(2);
} finally {
  cleanup();
}
