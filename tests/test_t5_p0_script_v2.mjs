/**
 * tests/test_t5_p0_script_v2.mjs · P0 一键脚本（scripts/t5_p0_run_20270102.mjs）的离线回归
 *
 * 不碰真实地址：本地 127.0.0.1 假混元端点 + 临时日志/环境变量。
 *
 * 覆盖：
 *   1  未配置（无 env、无 q5_env.txt）→ 退出码 3，提示 ENDPOINT/API_KEY UNSET
 *   2  配了 env（假）→ P0-1 过（SET(len=…) 不打印值）→ P0-3（日志有 [T5] 行）→
 *      P0-4 真冒烟（本地 200 正常候选）→ P0-5 隔离引擎建书+三级审批+llm:true
 *      验：generated=true、created=1、source:'ai'、审计 BUDGET_ITEM_GENERATED
 *   3  env 只有 endpoint 没有 key → 退出码 3
 *   4  env 齐但日志无 [T5] 行 → 退出码 4（CONFIGURED 但注入日志缺失）
 *
 * 做法：跑脚本时用临时 cwd 沙箱（把脚本与依赖薄转发到仓库真文件），
 *       日志/pid 读沙箱的 logs/，避免污染仓库真实 logs/。
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = path.join(ROOT, 'scripts', 't5_p0_run_20270102.mjs');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_p0_script_'));
after(() => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch { /* ignore */ } });
for (const d of ['scripts', 'server', 'shared']) fs.mkdirSync(path.join(SANDBOX, d), { recursive: true });
const SANDBOX_SCRIPT = path.join(SANDBOX, 'scripts', 't5_p0_run.mjs');
fs.copyFileSync(SCRIPT, SANDBOX_SCRIPT);
// 沙箱里也要有冒烟脚本 / 启动器（脚本用绝对路径调它们）
fs.copyFileSync(path.join(ROOT, 'scripts', 'smoke_hunyuan_q5_real_20270102.mjs'), path.join(SANDBOX, 'scripts', 'smoke_hunyuan_q5_real_20270102.mjs'));
fs.writeFileSync(path.join(SANDBOX, 'scripts', 'start_service.mjs'), '// stub\n');
// 只做 `export *` 转发：不写 `export { default }`，因为 engine.js/store.js 没有 default 导出
const fwd = (rel) => `export * from ${JSON.stringify('file:///' + path.join(ROOT, rel).replace(/\\/g, '/'))};\n`;
// 沙箱里脚本 import 的每个模块都要有薄转发（否则沙箱 cwd 下找不到）
for (const rel of [
  'server/hunyuan_fetch_adapter.mjs',
  'shared/ai_item_generator_host.js',
  'shared/engine.js',
  'shared/store.js',
  'shared/seed.js',
]) {
  fs.writeFileSync(path.join(SANDBOX, rel), fwd(rel));
}

const servers = [];
after(() => { for (const s of servers) { try { s.close(); } catch { /* ignore */ } } });
function startLocal(handler) {
  const srv = http.createServer((req, res) => {
    const r = handler(req) || { status: 500, body: {} };
    res.writeHead(r.status || 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(r.body || {}));
  });
  servers.push(srv);
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${srv.address().port}/v1/chat/completions`)));
}
function seedLog(withInjection) {
  fs.mkdirSync(path.join(SANDBOX, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(SANDBOX, 'logs', 'service.out.log'),
    '[家装平台] listening on 0.0.0.0:4174\n' + (withInjection ? '[T5] 混元注入：已注入（async:true）\n' : ''), 'utf8');
}
function run(env, args = []) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SANDBOX_SCRIPT, ...args], {
      cwd: SANDBOX,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, T5_P0_ROOT: SANDBOX, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } resolve({ status: null, out }); }, 60000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ status: code, out }); });
  });
}
const CAND = [{ listKey: 'material', name: 'P0 回归候选', spec: 'S-01', unit: 'm2', quantity: 10, unitPrice: 25 }];
const okHandler = () => ({
  status: 200,
  body: {
    choices: [{ message: { role: 'assistant', content: '```json\n' + JSON.stringify(CAND) + '\n```' } }],
    usage: { prompt_tokens: 1000, completion_tokens: 1000 },
  },
});

test('1 · 未配置 → 退出码 3（提示 ENDPOINT/API_KEY UNSET）', async () => {
  const r = await run({}, ['--stopped']);
  assert.equal(r.status, 3);
  assert.match(r.out, /P0-1/);
  assert.match(r.out, /ENDPOINT=UNSET|API_KEY=UNSET/);
});

test('2 · 全链（本地假端点）：P0-1 → P0-3 → P0-4 → P0-5 全过', async () => {
  const endpoint = await startLocal(okHandler);
  seedLog(true);
  const r = await run({ HUNYUAN_ENDPOINT: endpoint, HUNYUAN_API_KEY: 'k-offline' }, ['--stopped']);
  assert.equal(r.status, 0);
  assert.match(r.out, /P0-1 env 设置/);
  assert.match(r.out, /SET\(len=/);
  assert.match(r.out, /P0-4 真实冒烟/);
  assert.match(r.out, /verdict=OK/);
  assert.match(r.out, /usage=\{"input":1000,"output":1000\}/);
  assert.match(r.out, /cny=¥0\.006/);
  assert.match(r.out, /P0-5 端点级测试书/);
  assert.match(r.out, /generated=true/);
  assert.match(r.out, /created=1/);
  assert.match(r.out, /source:'ai' 条目=1/);
  assert.match(r.out, /审计 BUDGET_ITEM_GENERATED=1/);
  assert.match(r.out, /审批=200\/200\/200/);
  assert.doesNotMatch(r.out, /k-offline/, '不得打印 key 值');
});

test('2b · 文件名糊了也能识别：q5_env.txt.txt / q5 env.txt / hunyuan_env.txt / q5_env.env 都会在 P0-1 提示', async () => {
  for (const name of ['q5_env.txt.txt', 'q5 env.txt', 'hunyuan_env.txt', 'q5_env.env']) {
    seedLog(false);
    const p = path.join(SANDBOX, name);
    fs.writeFileSync(p, 'HUNYUAN_ENDPOINT=https://x.invalid/v1/chat/completions\nHUNYUAN_API_KEY=k\n', 'utf8');
    const r = await run({}, ['--no-call']);
    assert.equal(r.status, 3);
    assert.match(r.out, new RegExp('发现疑似文件 ' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), '应提示 ' + name);
    fs.rmSync(p, { force: true });
  }
});

test('2c · q5_env.txt 里「写了键但值为空」→ UNSET 且提示空键，不算有值（修空值被跨行匹配的 bug）', async () => {
  seedLog(false);
  const p = path.join(SANDBOX, 'q5_env.txt');
  fs.writeFileSync(p, 'HUNYUAN_ENDPOINT=https://x.invalid/v1/chat/completions\nHUNYUAN_API_KEY=\nHUNYUAN_MODEL=\n', 'utf8');
  const r = await run({}, ['--no-call']);
  assert.equal(r.status, 3);
  assert.match(r.out, /API_KEY=UNSET/);
  assert.match(r.out, /以下键写了但值为空.*HUNYUAN_API_KEY/);
  fs.rmSync(p, { force: true });
});

test('2d · [T5] 注入行在 listening 之前也要认（取 [启动] 与 listening 更早者作起点）', async () => {
  // 真实服务日志的顺序：`[启动] …` → `[T5] 混元注入：已注入（async:true）` → `listening on 0.0.0.0:4174`
  seedLog(false);
  const lp = path.join(SANDBOX, 'logs', 'service.out.log');
  fs.writeFileSync(lp,
    '[启动] 2027-01-02T05:11:56.188Z  PID(launcher)=1  端口 4174  模式 cloud\n'
    + '[T5] 混元注入：已注入（async:true）\n'
    + '[家装平台] listening on 0.0.0.0:4174\n', 'utf8');
  const p = path.join(SANDBOX, 'q5_env.txt');
  fs.writeFileSync(p, 'HUNYUAN_ENDPOINT=https://x.invalid/v1/chat/completions\nHUNYUAN_API_KEY=sk-placeholder-q5\nHUNYUAN_MODEL=hy4\n', 'utf8');
  const r = await run({}, ['--no-call']);
  // --no-call 只到 P0-3；P0-3 应判 injectLines=1 通过（退出码 0）
  assert.equal(r.status, 0);
  assert.match(r.out, /injectLines=1/);
  fs.rmSync(p, { force: true });
  fs.rmSync(lp, { force: true });
});

test('2e · HUNYUAN_MODEL 从 --env-file 传进 P0-4/P0-5（不再落到默认 hunyuan-turbo）', async () => {
  seedLog(true);
  const ep = await startLocal(okHandler);
  const p = path.join(SANDBOX, 'q5_env.txt');
  fs.writeFileSync(p, `HUNYUAN_ENDPOINT=${ep}\nHUNYUAN_API_KEY=sk-placeholder-q5\nHUNYUAN_MODEL=hy4-flash\n`, 'utf8');
  const r = await run({}, ['--stopped']);
  assert.equal(r.status, 0);
  assert.match(r.out, /model=hy4-flash/);
  assert.doesNotMatch(r.out, /model=hunyuan-turbo/);
  fs.rmSync(p, { force: true });
});

test('3 · 只有 endpoint 没有 key → 退出码 3', async () => {
  seedLog(true);
  const r = await run({ HUNYUAN_ENDPOINT: 'https://example.invalid/v1/chat/completions' }, ['--stopped']);
  assert.equal(r.status, 3);
  assert.match(r.out, /API_KEY=UNSET/);
});

test('4 · env 齐但日志无 [T5] 行 → 退出码 4', async () => {
  const endpoint = await startLocal(okHandler);
  seedLog(false);
  const r = await run({ HUNYUAN_ENDPOINT: endpoint, HUNYUAN_API_KEY: 'k-offline' }, ['--stopped']);
  assert.equal(r.status, 4);
  assert.match(r.out, /P0-3 注入日志/);
  assert.match(r.out, /injectLines=0/);
});
