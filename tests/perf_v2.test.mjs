/**
 * tests/perf_v2.test.mjs · 性能维基线测量（T-15：先记录压测环境，再给实测 P95）
 *
 * 口径：
 *  - 进程内起服务（HTTP 层真实收发）+ 临时数据目录 + 满种子数据（30 组 / 67 账号 / 270 档案）；
 *  - 每个目标 API 预热 10 次 + 正式测 N=200 次（串行循环，undici 连接复用）；
 *  - 只断言「请求全部成功」，不断言延迟阈值（T-15：无基线不承诺绝对值）；P95 供报告记录。
 *  - 静态资源三入口：/（首页 SPA）、/app.js、/styles.css、/favicon.svg；
 *  - /api/archive/daily 复测（QA-F03 修复后）：重复归档 409（集合扫描判定）+ 列表查询。
 *
 * 运行：随 `npm test` 一起执行（文件名匹配 tests/*.test.mjs）。
 * 注意：消息发送走 PG-030 定向私信，会触发每日归档 + 全量 store.json 刷盘（写放大实测点），
 *       产物在 after() 中清理。
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { OpsEngine } from '../shared/engine.js';
import { createAppServer } from '../server/index.js';
import { tmpDataDir, login, artifactSnapshot, artifactRestore } from './helpers_v2.mjs';
import { DEMO_PASSWORD } from '../shared/demo_credentials.mjs';

const N = 200;
const WARMUP = 10;

const dataDir = tmpDataDir('wb_v2_perf_');
let engine, server, base, snap;
let tOwner, tMat;

function stats(arr) {
  const s = arr.slice().sort((a, b) => a - b);
  const pick = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  return { n: s.length, p50: pick(0.5), p95: pick(0.95), max: s[s.length - 1], mean: Math.round(mean * 100) / 100 };
}

async function bench(name, fn, { expect = () => true } = {}) {
  for (let i = 0; i < WARMUP; i += 1) await fn(i, true);
  const durations = [];
  for (let i = 0; i < N; i += 1) {
    const t0 = performance.now();
    const ok = await fn(i, false);
    durations.push(performance.now() - t0);
    if (!expect(ok)) throw new Error(`${name} 第 ${i + 1} 次请求未达预期：${JSON.stringify(ok).slice(0, 160)}`);
  }
  const st = stats(durations);
  console.log(`[PERF] ${name} | n=${st.n} p50=${st.p50.toFixed(2)}ms p95=${st.p95.toFixed(2)}ms mean=${st.mean}ms max=${st.max.toFixed(2)}ms`);
  return st;
}

before(async () => {
  snap = artifactSnapshot();
  engine = new OpsEngine({ dataDir });
  server = createAppServer(engine);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  tOwner = login(engine, 'own030', DEMO_PASSWORD);
  tMat = login(engine, 'mat005', DEMO_PASSWORD); // PG-030 指定供应商：mat-((90-1)%25)+1 = mat-014？见下方校验
  // PG-030 指定成员：supplierIds = [mat-014? 不对则换号] —— 直接用人员搜索确定可用收件人，避免取模算错
  const people = engine.request({
    method: 'GET', path: '/api/people/search', query: { projectId: 'PG-030' },
    body: {}, headers: { authorization: 'Bearer ' + tOwner },
  });
  const mat = people.body.data.items.find((x) => x.role === 'SUPPLIER');
  assert.ok(mat, 'PG-030 应有指定供应商');
  globalThis.__perfMatUserId = mat.userId;
});

after(async () => {
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  await new Promise((r) => server.close(r));
  fs.rmSync(dataDir, { recursive: true, force: true });
  artifactRestore(snap);
});

test('性能维基线：关键 API 与静态资源 P95（N=200，本机实测）', async () => {
  // 压测环境记录（T-15：报告须记录压测机配置）
  const cpus = os.cpus();
  console.log(`[PERF] env | node=${process.version} platform=${os.platform()} ${os.arch()} | cpu=${cpus[0].model} x${cpus.length} | memTotal=${(os.totalmem() / 1024 / 1024 / 1024).toFixed(1)}GB | model=in-process HTTP (127.0.0.1) 串行循环 N=${N}`);

  const jsonHeaders = (token) => ({
    'Content-Type': 'application/json',
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
  });

  const results = {};

  // 1. 登录
  results.login = await bench('POST /api/auth/login (own090)', async () => {
    const r = await fetch(base + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'perf-login' + Math.random() },
      body: JSON.stringify({ username: 'own030', password: DEMO_PASSWORD }),
    });
    return { status: r.status };
  }, { expect: (r) => r.status === 200 });

  // 2. 档案列表（OWNER 读 PG-030 documents）
  results.archiveList = await bench('GET /api/archives?projectId=PG-030&type=documents', async () => {
    const r = await fetch(base + '/api/archives?projectId=PG-030&type=documents', { headers: jsonHeaders(tOwner) });
    return { status: r.status };
  }, { expect: (r) => r.status === 200 });

  // 3. 定向消息发送（写放大实测：私信 + 通知 + 每日归档落盘 + 备份留痕 + store.json 全量刷盘）
  let seq = 0;
  results.dmSend = await bench('POST /api/dm/messages (PG-030 定向)', async () => {
    const r = await fetch(base + '/api/dm/messages', {
      method: 'POST', headers: { ...jsonHeaders(tOwner), 'Idempotency-Key': 'perf-dm-' + (++seq) },
      body: JSON.stringify({ projectId: 'PG-030', toUserId: globalThis.__perfMatUserId, content: 'QA性能压测消息 #' + seq }),
    });
    return { status: r.status };
  }, { expect: (r) => r.status === 200 });

  // 3.5 每日归档端点（QA-F03 修复后复测：重复判定改为直接扫集合，engine.js:1084）。
  //     注：dmSend 已为 PG-030 产生当日归档（写路径自动收口），此处重复显式归档稳定 409。
  let dseq = 0;
  const todayStr = engine.now().slice(0, 10);
  results.dailyDup409 = await bench(`POST /api/archive/daily (PG-030 重复 409)`, async () => {
    const r = await fetch(base + '/api/archive/daily', {
      method: 'POST', headers: { ...jsonHeaders(tOwner), 'Idempotency-Key': 'perf-daily-dup-' + (++dseq) },
      body: JSON.stringify({ projectId: 'PG-030', date: todayStr, texts: [{ content: 'perf重复归档' }], photoFileIds: [] }),
    });
    return { status: r.status };
  }, { expect: (r) => r.status === 409 });
  results.dailyList = await bench('GET /api/archive/daily?projectId=PG-030', async () => {
    const r = await fetch(base + '/api/archive/daily?projectId=PG-030', { headers: jsonHeaders(tOwner) });
    return { status: r.status };
  }, { expect: (r) => r.status === 200 });

  // 4. 人员搜索
  results.peopleSearch = await bench('GET /api/people/search?projectId=PG-030', async () => {
    const r = await fetch(base + '/api/people/search?projectId=PG-030', { headers: jsonHeaders(tOwner) });
    return { status: r.status };
  }, { expect: (r) => r.status === 200 });

  // 5. 首页三入口静态资源
  for (const [name, path] of [['static:/(首页SPA)', '/'], ['static:/app.js', '/app.js'], ['static:/styles.css', '/styles.css'], ['static:/favicon.svg', '/favicon.svg']]) {
    results[name] = await bench('GET ' + path, async () => {
      const r = await fetch(base + path);
      return { status: r.status };
    }, { expect: (r) => r.status === 200 });
  }

  // 全部请求成功即通过；P95 数值仅记录（T-15：无基线不作绝对值承诺）
  for (const [name, st] of Object.entries(results)) {
    assert.equal(st.n, N, `${name} 应完成 ${N} 次采样`);
    assert.ok(Number.isFinite(st.p95) && st.p95 >= 0);
  }
});
