/**
 * tests/test_t5_autoapply_v2.mjs · T5 「改完自动生效」守护脚本（scripts/t5_autoapply_20270102.mjs）
 *
 * 不碰真实服务/真实地址：沙箱 + 本地 127.0.0.1 假端点 + --stopped（不重启）链路。
 *
 * 覆盖：
 *   1  --dry-run --run-now：不真跑 P0，日志写 logs/t5_autoapply.log
 *   2  --stop 无守护 → 退出码 4
 *   3  文件改动触发：改了 q5_env.txt 的 mtime → 自动跑一遍 P0（--no-call 快）→ 日志有 ✓ 完成
 *   4  --status：能列出守护状态与最近日志
 *   5  --json：事件为 JSON 行
 *   6  同一文件连续改（防抖）：只触发 1 次
 *   7  --env-file 指定别的文件：只监听它（改 q5_env.txt 不触发）
 *   8  静态：脚本对「⚠️ 会修改线上数据」有声明、不打印 key 值；--help 可用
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
const SCRIPT = path.join(ROOT, 'scripts', 't5_autoapply_20270102.mjs');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_t5_auto_'));
const servers = [];
after(() => {
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch { /* ignore */ }
  for (const s of servers) { try { s.close(); } catch { /* ignore */ } }
});

// 沙箱目录 + 依赖转发（与 test_t5_p0_script_v2 同一手法）
for (const d of ['scripts', 'server', 'shared', 'logs']) fs.mkdirSync(path.join(SANDBOX, d), { recursive: true });
fs.copyFileSync(SCRIPT, path.join(SANDBOX, 'scripts', 't5_autoapply.mjs'));
fs.copyFileSync(path.join(ROOT, 'scripts', 't5_p0_run_20270102.mjs'), path.join(SANDBOX, 'scripts', 't5_p0_run_20270102.mjs'));
fs.copyFileSync(path.join(ROOT, 'scripts', 'smoke_hunyuan_q5_real_20270102.mjs'), path.join(SANDBOX, 'scripts', 'smoke_hunyuan_q5_real_20270102.mjs'));
fs.writeFileSync(path.join(SANDBOX, 'scripts', 'start_service.mjs'), '// stub\n');
const fwd = (rel) => `export * from ${JSON.stringify('file:///' + path.join(ROOT, rel).replace(/\\/g, '/'))};\n`;
for (const rel of ['server/hunyuan_fetch_adapter.mjs', 'shared/ai_item_generator_host.js', 'shared/engine.js', 'shared/store.js', 'shared/seed.js']) {
  fs.writeFileSync(path.join(SANDBOX, rel), fwd(rel));
}

function startLocal(handler) {
  const srv = http.createServer((req, res) => {
    const r = handler(req) || { status: 500, body: {} };
    res.writeHead(r.status || 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(r.body || {}));
  });
  servers.push(srv);
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${srv.address().port}/v1/chat/completions`)));
}
const CAND = [{ listKey: 'material', name: '自动生效候选', spec: 'S-01', unit: 'm2', quantity: 10, unitPrice: 25 }];
const okHandler = () => ({
  status: 200,
  body: {
    choices: [{ message: { role: 'assistant', content: '```json\n' + JSON.stringify(CAND) + '\n```' } }],
    usage: { prompt_tokens: 1000, completion_tokens: 1000 },
  },
});
function seedLog() {
  fs.mkdirSync(path.join(SANDBOX, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(SANDBOX, 'logs', 'service.out.log'), '[家装平台] listening on 0.0.0.0:4174\n[T5] 混元注入：已注入（async:true）\n', 'utf8');
}

const BASE_ENV = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, T5_AUTO_ROOT: SANDBOX };

function runAuto(args = [], env = {}, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(SANDBOX, 'scripts', 't5_autoapply.mjs'), '--', ...args], {
      cwd: SANDBOX, env: { ...BASE_ENV, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } resolve({ status: null, out }); }, timeoutMs);
    child.on('close', (code) => { clearTimeout(timer); resolve({ status: code, out }); });
  });
}

test('1 · --dry-run --run-now：不真跑 P0，但日志有记录', async () => {
  seedLog();
  const r = await runAuto(['--dry-run', '--run-now', '--once', '--env-file', path.join(SANDBOX, 'logs', 'hun.env')]);
  assert.equal(r.status, 0);
  const logTxt = fs.readFileSync(path.join(SANDBOX, 'logs', 't5_autoapply.log'), 'utf8');
  assert.match(logTxt, /守护启动/);
  assert.match(logTxt, /--dry-run/);
});

test('2 · --stop 没有守护 → 退出码 4', async () => {
  try { fs.unlinkSync(path.join(SANDBOX, 'logs', 't5_autoapply.pid')); } catch { /* ignore */ }
  const r = await runAuto(['--stop']);
  assert.equal(r.status, 4);
});

test('3 · 改了 env 文件 → 自动跑一轮 P0（--no-call），日志记 ✓ 完成', async () => {
  seedLog();
  const endpoint = await startLocal(okHandler);
  const envFile = path.join(SANDBOX, 'q5_env.txt');
  fs.writeFileSync(envFile, `HUNYUAN_ENDPOINT=${endpoint}\nHUNYUAN_API_KEY=k-offline\nHUNYUAN_MODEL=hy4-flash\n`, 'utf8');
  // 清空旧日志
  try { fs.unlinkSync(path.join(SANDBOX, 'logs', 't5_autoapply.log')); } catch { /* ignore */ }
  const child = spawn(process.execPath, [
    path.join(SANDBOX, 'scripts', 't5_autoapply.mjs'), '--',
    '--no-call', '--poll', '100', '--debounce', '100', '--env-file', envFile,
  ], { cwd: SANDBOX, env: BASE_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { out += c; });
  await new Promise((r) => setTimeout(r, 600));           // 等守护起来
  // 触发一次改动（写入新内容 + 新 mtime）
  fs.writeFileSync(envFile, `HUNYUAN_ENDPOINT=${endpoint}\nHUNYUAN_API_KEY=k-offline-2\nHUNYUAN_MODEL=hy4-flash\n`, 'utf8');
  await new Promise((r) => setTimeout(r, 3000));
  try { child.kill(); } catch { /* ignore */ }
  const logTxt = fs.readFileSync(path.join(SANDBOX, 'logs', 't5_autoapply.log'), 'utf8');
  assert.match(logTxt, /检测到变化/);
  assert.match(logTxt, /✓ 完成 rc=0/);
  assert.doesNotMatch(out + logTxt, /k-offline-2/, '不得打印 key 值');
});

test('4 · --status：能列出守护状态与最近日志', async () => {
  const r = await runAuto(['--status']);
  assert.equal(r.status, 0);
  assert.match(r.out, /守护：/);
  assert.match(r.out, /最近日志/);
});

test('5 · --json：事件以 JSON 行输出', async () => {
  const r = await runAuto(['--json', '--dry-run', '--run-now', '--once', '--env-file', path.join(SANDBOX, 'logs', 'hun.env')]);
  assert.equal(r.status, 0);
  const lines = r.out.trim().split(/\r?\n/).filter(Boolean);
  assert.ok(lines.length >= 1);
  const obj = JSON.parse(lines[lines.length - 1]);
  assert.equal(typeof obj.msg, 'string');
});

test('6 · 同一文件连续改（防抖）：只触发 1 次', async () => {
  seedLog();
  const endpoint = await startLocal(okHandler);
  const envFile = path.join(SANDBOX, 'q5_env.txt');
  fs.writeFileSync(envFile, `HUNYUAN_ENDPOINT=${endpoint}\nHUNYUAN_API_KEY=k-offline\nHUNYUAN_MODEL=hy4-flash\n`, 'utf8');
  try { fs.unlinkSync(path.join(SANDBOX, 'logs', 't5_autoapply.log')); } catch { /* ignore */ }
  const child = spawn(process.execPath, [
    path.join(SANDBOX, 'scripts', 't5_autoapply.mjs'), '--',
    '--no-call', '--poll', '80', '--debounce', '400', '--env-file', envFile,
  ], { cwd: SANDBOX, env: BASE_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  await new Promise((r) => setTimeout(r, 500));
  for (let i = 0; i < 4; i += 1) {                    // 快速连续写 4 次（间隔 120ms，< debounce 400ms）
    fs.writeFileSync(envFile, `HUNYUAN_ENDPOINT=${endpoint}\nHUNYUAN_API_KEY=k-offline-${i}\nHUNYUAN_MODEL=hy4-flash\n`, 'utf8');
    await new Promise((r) => setTimeout(r, 120));
  }
  await new Promise((r) => setTimeout(r, 2500));
  try { child.kill(); } catch { /* ignore */ }
  const logTxt = fs.readFileSync(path.join(SANDBOX, 'logs', 't5_autoapply.log'), 'utf8');
  const doneCount = (logTxt.match(/✓ 完成 rc=0/g) || []).length;
  assert.equal(doneCount, 1, '连续改 4 次只应触发 1 次（防抖）');
});

test('7 · --env-file 指定别的文件：只监听它（改 q5_env.txt 不算）', async () => {
  seedLog();
  const other = path.join(SANDBOX, 'logs', 'other.env');
  fs.writeFileSync(other, 'HUNYUAN_ENDPOINT=https://x.invalid/v1/chat/completions\nHUNYUAN_API_KEY=k\n', 'utf8');
  const envFile = path.join(SANDBOX, 'q5_env.txt');
  fs.writeFileSync(envFile, 'HUNYUAN_ENDPOINT=https://y.invalid/v1/chat/completions\nHUNYUAN_API_KEY=k\n', 'utf8');
  try { fs.unlinkSync(path.join(SANDBOX, 'logs', 't5_autoapply.log')); } catch { /* ignore */ }
  const child = spawn(process.execPath, [
    path.join(SANDBOX, 'scripts', 't5_autoapply.mjs'), '--',
    '--no-call', '--poll', '100', '--debounce', '100', '--env-file', other,
  ], { cwd: SANDBOX, env: BASE_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((r) => setTimeout(r, 600));
  fs.writeFileSync(envFile, `HUNYUAN_ENDPOINT=https://z.invalid/v1/chat/completions\nHUNYUAN_API_KEY=k2\n`, 'utf8'); // 不该触发
  await new Promise((r) => setTimeout(r, 1500));
  try { child.kill(); } catch { /* ignore */ }
  const logTxt = fs.readFileSync(path.join(SANDBOX, 'logs', 't5_autoapply.log'), 'utf8');
  assert.equal(/检测到变化/.test(logTxt), false, '改 q5_env.txt 不应触发（监听的是 --env-file 指定的文件）');
});

test('8 · 静态：脚本含副作用三连声明、不读 env 值、--help 可用', async () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  assert.match(src, /会修改线上数据/, '必须声明会修改线上数据');
  assert.match(src, /还原路径/, '必须写还原路径');
  assert.match(src, /目标范围/, '必须写目标范围');
  const help = await new Promise((resolve) => {
    const c = spawn(process.execPath, [SCRIPT, '--', '--help'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let o = '';
    c.stdout.on('data', (d) => { o += d; });
    c.on('close', () => resolve(o));
  });
  assert.match(help, /--no-call/);
  assert.match(help, /--stop/);
});
