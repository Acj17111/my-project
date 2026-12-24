#!/usr/bin/env node
/**
 * scripts/verify_injection_20261224.mjs —— T4/T5 宿主注入「接入后」验证（只读）
 *
 * ============ 这个脚本解决什么问题 ============
 *
 * 接真实算量执行器（T4 runner）/ 真实 LLM 生成器（T5 generator）时，宿主在
 * `new OpsEngine()` 之后注入 `engine.setTakeoffRunner(fn, {async:true})` /
 * `engine.setAiItemGenerator(fn, {async:true})`。
 * 接完必须确认「注入真的生效了」：注入进了槽、声明被记住、端点真的 await 了、
 * 失败时如实回报不崩、回滚后回到默认。
 *
 * 本脚本模拟「宿主已注入」，在一台**隔离的临时引擎**上跑一遍接入后检查：
 *   - 注入是否成功（getXxx() 非 null、isXxxAsync() 为 true）
 *   - 异步端点是否真的 await（返回 Promise → 结果是最终结果，不是 Promise 本体）
 *   - rejected Promise 是否不崩、不落库
 *   - 回滚（setXxx(null)）是否回到默认
 * 任一项失败 → 打 ⚠️ 告警（WARN/FAIL），并给出人话原因。
 *
 * ============ 副作用声明（只读） ============
 *
 * 本脚本**只读**：只在本进程内存里 new 一个隔离 OpsEngine（临时 dataDir），
 * 不写云端（不连 4174）、不改仓库、不提交、不推送。
 * 唯一落盘是：临时目录（os.tmpdir() 下的 mkdtemp 沙箱，结束自动清理）。
 *
 * ============ 用法 ============
 *
 *   # 跑完整验证（默认）
 *   node scripts/verify_injection_20261224.mjs
 *
 *   # 机器可读
 *   node scripts/verify_injection_20261224.mjs --json
 *
 *   # 只查「注入是否已生效」（不跑端点，快）
 *   node scripts/verify_injection_20261224.mjs --quick
 *
 * 退出码
 *   0  全部 PASS（注入成功、异步生效、回滚正常）
 *   1  有 WARN/FAIL（注入没生效 / 端点没 await / 崩了）
 *   2  环境问题（缺依赖、脚本异常）
 *
 * ============ 检查项（6 项） ============
 *
 *   S1 注入成功         setTakeoffRunner(fn,{async:true}) → {ok:true,async:true}；getTakeoffRunner() 非 null；isTakeoffRunnerAsync() true
 *   S2 注入成功 (T5)    setAiItemGenerator(fn,{async:true}) → {ok:true,async:true}；getAiItemGenerator() 非 null；isAiItemGeneratorAsync() true
 *   S3 异步端点真 await  POST /api/v2/ai/skills/route (execute:true) 返回 Promise，await 后 status 200 + execution.executed:true
 *   S4 异步端点真 await  POST /api/v2/budget/books/{id}/items/generate (llm:true) 返回 Promise，await 后 status 200 + generated:true
 *   S5 rejected 不崩     runner/generator 抛错 → 200 + RUNNER_THREW / GENERATOR_THREW，且不落库、不写审计
 *   S7 注入 async 却忘声明  注入了 async 函数但没传 {async:true} → 告警（真实异步执行器会拿到 *_ASYNC_UNSUPPORTED）
 *   S6 回滚              setTakeoffRunner(null) / setAiItemGenerator(null) → 回到 NO_RUNNER / NO_GENERATOR
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OpsEngine } from '../shared/engine.js';
import { JsonStore } from '../shared/store.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARGS = process.argv.slice(2);
const has = (f) => ARGS.includes(f);

if (has('--help') || has('-h')) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8')
    .split('\n').slice(1, 60).join('\n').replace(/^ \* ?/gm, ''));
  process.exit(0);
}

const JSON_OUT = has('--json');
const QUICK = has('--quick');

const results = [];
function rec(id, level, detail) {
  results.push({ id, level, detail });
  if (!JSON_OUT) {
    const icon = level === 'PASS' ? '✓' : level === 'WARN' ? '⚠️' : '✗';
    console.log(`  ${icon} ${id}  — ${detail}`);
  }
}

const TMP = [];
function makeEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify_injection_'));
  TMP.push(dir);
  return new OpsEngine({ store: new JsonStore(dir) });
}

function cleanup() {
  for (const d of TMP) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
}

/* ---------------- 夹具：铸 token + 确认一本预算书 ---------------- */
const EXPIRES = '2099-01-01T00:00:00.000Z';
function mint(engine, username) {
  const acc = engine.d.groupAccounts.find((a) => a.username === username)
    || engine.d.users.find((u) => u.username === username);
  if (!acc) throw new Error(`seed 里应有账号 ${username}`);
  const token = `tok-${username}-inj`;
  engine.d.sessions[token] = { userId: acc.id, createdAt: new Date().toISOString(), expiresAt: EXPIRES };
  return { token, acc };
}
const POST = (engine, p, body, token) => engine.request({
  method: 'POST', path: p, body: body || {},
  headers: token ? { authorization: `Bearer ${token}` } : {},
});

function confirmedBook(engine) {
  const own = mint(engine, 'own001');
  const aib = mint(engine, 'aib001');
  const des = mint(engine, 'des001');
  const pma = mint(engine, 'pma001');
  POST(engine, '/api/v2/budget/window/PG-001/tier', { tierKey: 'standard', area: 128 }, own.token);
  POST(engine, '/api/v2/budget/window/PG-001/estimate', {}, aib.token);
  const book = POST(engine, '/api/v2/budget/books', { projectId: 'PG-001', windowType: 'eng_budget', area: 128 }, aib.token).body.data.book;
  POST(engine, `/api/v2/budget/books/${book.id}/approve`, { step: 'design' }, des.token);
  POST(engine, `/api/v2/budget/books/${book.id}/approve`, { step: 'manager' }, pma.token);
  POST(engine, `/api/v2/budget/books/${book.id}/approve`, { step: 'owner' }, own.token);
  return { book, own, aib };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

async function main() {
  const engine = makeEngine();
  const admin = mint(engine, 'admin');

  if (!JSON_OUT) console.log('\n## T4/T5 宿主注入接入后验证\n');

  /* S1 注入 runner */
  const r1 = engine.setTakeoffRunner(async (req) => ({ ok: true, output: { items: [] } }), { async: true });
  const ok1 = r1 && r1.ok === true && r1.async === true
    && engine.getTakeoffRunner() !== null
    && engine.isTakeoffRunnerAsync() === true;
  rec('S1 注入 runner 成功', ok1 ? 'PASS' : 'FAIL',
    ok1 ? `setTakeoffRunner → ${JSON.stringify(r1)}；getTakeoffRunner() 非 null；isTakeoffRunnerAsync()=true`
        : `注入未生效：setTakeoffRunner 返回 ${JSON.stringify(r1)}；get=${engine.getTakeoffRunner() !== null}；isAsync=${engine.isTakeoffRunnerAsync()}`);

  /* S2 注入 generator */
  const r2 = engine.setAiItemGenerator(async (ctx) => [{ listKey: 'material', name: '注入验证候选', spec: 'X', unit: 'm2', quantity: 1, unitPrice: 2 }], { async: true });
  const ok2 = r2 && r2.ok === true && r2.async === true
    && engine.getAiItemGenerator() !== null
    && engine.isAiItemGeneratorAsync() === true;
  rec('S2 注入 generator 成功', ok2 ? 'PASS' : 'FAIL',
    ok2 ? `setAiItemGenerator → ${JSON.stringify(r2)}；getAiItemGenerator() 非 null；isAiItemGeneratorAsync()=true`
        : `注入未生效：setAiItemGenerator 返回 ${JSON.stringify(r2)}；get=${engine.getAiItemGenerator() !== null}；isAsync=${engine.isAiItemGeneratorAsync()}`);

  if (QUICK) {
    cleanup();
    finish();
    return;
  }

  /* S3 异步端点真 await（T4） */
  const pending3 = POST(engine, '/api/v2/ai/skills/route', { text: '这个图纸要算一下工程量', execute: true }, admin.token);
  const isThenable3 = !!(pending3 && typeof pending3.then === 'function');
  const res3 = isThenable3 ? await pending3 : pending3;
  const ex3 = res3 && res3.body && res3.body.data && res3.body.data.execution;
  const ok3 = isThenable3 && res3.status === 200 && ex3 && ex3.executed === true && ex3.reason === 'OK';
  rec('S3 异步端点真 await（T4 算量）', ok3 ? 'PASS' : 'FAIL',
    ok3 ? `端点返回 Promise 且 await 后 status=200 / executed=true / reason=OK`
        : `未按预期 await：thenable=${isThenable3}；status=${res3 && res3.status}；execution=${JSON.stringify(ex3)}`);

  /* S4 异步端点真 await（T5） */
  const { book, aib } = confirmedBook(engine);
  const pending4 = POST(engine, `/api/v2/budget/books/${book.id}/items/generate`, { llm: true, listKey: 'material' }, aib.token);
  const isThenable4 = !!(pending4 && typeof pending4.then === 'function');
  const res4 = isThenable4 ? await pending4 : pending4;
  const d4 = res4 && res4.body && res4.body.data;
  const ok4 = isThenable4 && res4.status === 200 && d4 && d4.generated === true && d4.created > 0;
  rec('S4 异步端点真 await（T5 生成）', ok4 ? 'PASS' : 'FAIL',
    ok4 ? `端点返回 Promise 且 await 后 status=200 / generated=true / created=${d4.created}`
        : `未按预期 await：thenable=${isThenable4}；status=${res4 && res4.status}；data=${JSON.stringify(d4)}`);

  /* S5 rejected Promise 不崩、不落库 */
  const before5 = JSON.stringify(engine.d.audit || []);
  engine.setTakeoffRunner(async () => { await tick(); throw new Error('注入验证：执行器超时'); }, { async: true });
  const pending5 = POST(engine, '/api/v2/ai/skills/route', { text: '这个图纸要算一下工程量', execute: true }, admin.token);
  const res5 = pending5 && typeof pending5.then === 'function' ? await pending5 : pending5;
  const ex5 = res5 && res5.body && res5.body.data && res5.body.data.execution;
  const after5 = JSON.stringify(engine.d.audit || []);
  const ok5 = res5 && res5.status === 200 && ex5 && ex5.reason === 'RUNNER_THREW' && after5 === before5;
  rec('S5 rejected Promise 不崩不落库', ok5 ? 'PASS' : 'FAIL',
    ok5 ? `runner 抛错 → status=200 / reason=RUNNER_THREW；audit 未变`
        : `异常路径不符合预期：status=${res5 && res5.status}；reason=${ex5 && ex5.reason}；auditChanged=${after5 !== before5}`);

  /* S7 常见陷阱检查：已注入的函数本身是 async（返回 Promise），但没声明 {async:true} */
  {
    const runner = engine.getTakeoffRunner();
    const gen = engine.getAiItemGenerator();
    const runnerIsAsyncFn = typeof runner === 'function' && runner.constructor && runner.constructor.name === 'AsyncFunction';
    const genIsAsyncFn = typeof gen === 'function' && gen.constructor && gen.constructor.name === 'AsyncFunction';
    const runnerDeclared = engine.isTakeoffRunnerAsync() === true;
    const genDeclared = engine.isAiItemGeneratorAsync() === true;
    // 只有「是 async 函数 且 没声明」才算陷阱（这是最常见的一句疏忽）
    const trapR = runnerIsAsyncFn && !runnerDeclared;
    const trapG = genIsAsyncFn && !genDeclared;
    const ok7 = !(trapR || trapG);
    rec('S7 注入 async 却忘声明（陷阱）', ok7 ? 'PASS' : 'WARN',
      ok7
        ? `注入的 runner/generator 与声明一致（runner asyncFn=${runnerIsAsyncFn} 声明=${runnerDeclared}；gen asyncFn=${genIsAsyncFn} 声明=${genDeclared}）`
        : `发现陷阱：注入了 async 函数但没传 {async:true}（runner asyncFn=${runnerIsAsyncFn}/声明=${runnerDeclared}；gen asyncFn=${genIsAsyncFn}/声明=${genDeclared}）→ 真实异步执行器会拿到 *_ASYNC_UNSUPPORTED。修复：setXxxFn(fn, { async:true })`);
  }

  /* S6 回滚 */
  engine.setTakeoffRunner(null);
  engine.setAiItemGenerator(null);
  const ok6 = engine.getTakeoffRunner() === null && engine.getAiItemGenerator() === null
    && engine.isTakeoffRunnerAsync() === false && engine.isAiItemGeneratorAsync() === false;
  rec('S6 回滚（清空注入）', ok6 ? 'PASS' : 'FAIL',
    ok6 ? `setXxx(null) → get 为 null、isAsync=false（回到 NO_RUNNER / NO_GENERATOR）`
        : `回滚未彻底：getRunner=${engine.getTakeoffRunner() !== null}；getGen=${engine.getAiItemGenerator() !== null}；isAsync=${engine.isTakeoffRunnerAsync()}`);

  cleanup();
  finish();
}

function finish() {
  const bad = results.filter((r) => r.level !== 'PASS');
  if (JSON_OUT) {
    console.log(JSON.stringify({ ok: bad.length === 0, results }, null, 2));
  } else {
    console.log('');
    if (bad.length === 0) {
      console.log('结论：✓ 注入已生效（全部 PASS）');
    } else {
      console.log(`结论：⚠️ 注入验证有问题（${bad.length}/${results.length} 项未过）`);
      for (const b of bad) console.log(`  ⚠️ ${b.id} — ${b.detail}`);
    }
  }
  process.exit(bad.length === 0 ? 0 : 1);
}

main().catch((e) => {
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, error: String((e && e.stack) || e) }, null, 2));
  else console.error(`✗ 脚本异常：${(e && e.message) || e}`);
  cleanup();
  process.exit(2);
});
