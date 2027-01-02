/**
 * tests/test_t5_smoke_script_v2.mjs · 真冒烟脚本的离线回归（不碰任何真实地址）
 *
 * 背景（2027-01-02 修）：
 *   · 旧版把「未设置」显示成 EMPTY，与「设置为空串」混淆 → 现为三态 UNSET/EMPTY/SET(len=N)；
 *   · --placeholder 模式下 apiKey 显示 PLACEHOLDER（未配真 key），不能冒充 SET；
 *   · 占位 key 收到 401 → PLACEHOLDER_REACHED_ENDPOINT；2xx 反而算异常（端点没校验 key）；
 *   · env 值带首尾引号（粘贴常见）→ 自动去引号并 note 提示，不算错。
 *
 * 做法：起 127.0.0.1 本地假端点（/v1/chat/completions），子进程跑脚本，
 *       env 用子进程 env 传入（不污染当前进程）。
 *
 * 覆盖：
 *   1  未设置 → UNSET（不是 EMPTY），判定 NOT_CONFIGURED，退出码 3
 *   2  空串 → EMPTY；判定 NOT_CONFIGURED
 *   3  占位 key + 本地 401 → PLACEHOLDER_REACHED_ENDPOINT，退出码 0，env 里 apiKey 显示 PLACEHOLDER
 *   4  占位 key + 本地 500 → 仍是 PLACEHOLDER_REACHED_ENDPOINT（HTTP_ERROR 即链路通）
 *   5  真 key（假 k-local）+ 本地 200 正常候选 → OK，打印 usage/cny（不打印 key）
 *   6  带引号的 env 值 → 自动去引号（note 提示），请求头仍是 Bearer k-local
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
const SCRIPT = path.join(ROOT, 'scripts', 'smoke_hunyuan_q5_real_20270102.mjs');
// 测试里不读仓库真实 logs/（否则会受真实日志里有没有 [T5] 行影响，不可复现）：
// 把脚本放到临时目录副本里 → ROOT 变成临时目录 → 它读的 logs/service.out.log 不存在（injectLines=0），
// 这样「真 key 路径」要过第 4 步就必须带 --skip-inject-check（或我们给临时目录造一份带 [T5] 的日志）。
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'bb_smoke_script_'));
after(() => { try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch { /* ignore */ } });
// 脚本里 `import '../server/...' ../shared/...'` 是相对其位置的 —— 沙箱副本没有这些目录。
// 办法：不改脚本结构，只把它的 ROOT 指向沙箱（logs 读沙箱的），依赖仍从仓库读：
//   在沙箱放 server/shared 的薄转发（re-export 仓库真文件），scripts 里放原脚本。
fs.mkdirSync(path.join(SANDBOX, 'scripts'), { recursive: true });
fs.mkdirSync(path.join(SANDBOX, 'server'), { recursive: true });
fs.mkdirSync(path.join(SANDBOX, 'shared'), { recursive: true });
const SANDBOX_SCRIPT = path.join(SANDBOX, 'scripts', 'smoke.mjs');
fs.copyFileSync(SCRIPT, SANDBOX_SCRIPT);
const fwd = (rel) => `export * from ${JSON.stringify('file:///' + rel.replace(/\\/g, '/'))};\nexport { default } from ${JSON.stringify('file:///' + rel.replace(/\\/g, '/'))};\n`;
fs.writeFileSync(path.join(SANDBOX, 'server', 'hunyuan_fetch_adapter.mjs'), fwd(path.join(ROOT, 'server', 'hunyuan_fetch_adapter.mjs')));
fs.writeFileSync(path.join(SANDBOX, 'shared', 'ai_item_generator_host.js'), fwd(path.join(ROOT, 'shared', 'ai_item_generator_host.js')));
/** 在沙箱 logs/service.out.log 写一份「本次启动带 [T5] 注入行」的假日志 */
function seedInjectionLog() {
  fs.mkdirSync(path.join(SANDBOX, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(SANDBOX, 'logs', 'service.out.log'),
    '[家装平台] listening on 0.0.0.0:4174\n[T5] 混元注入：已注入（async:true）\n', 'utf8');
}
const servers = [];
after(() => { for (const s of servers) { try { s.close(); } catch { /* ignore */ } } });

function startLocal(handler) {
  const hits = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      hits.push({ headers: req.headers, body: raw });
      const r = handler(req, raw) || { status: 500, body: {} };
      res.writeHead(r.status || 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r.body || {}));
    });
  });
  servers.push(srv);
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => {
    resolve({ hits, endpoint: `http://127.0.0.1:${srv.address().port}/v1/chat/completions` });
  }));
}

// 用异步 spawn（不能用 spawnSync：会阻塞事件循环，同进程里起的本地 HTTP 服务就没法响应子进程）
function run(env, args = []) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SANDBOX_SCRIPT, ...args], {
      cwd: ROOT,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } resolve({ status: null, out, timeout: true }); }, 30000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ status: code, out }); });
  });
}

test('1 · 未设置 → UNSET（不是 EMPTY），NOT_CONFIGURED，退出码 3', async () => {
  const r = await run({});
  assert.equal(r.status, 3);
  assert.match(r.out, /HUNYUAN_ENDPOINT\s+UNSET/);
  assert.match(r.out, /HUNYUAN_API_KEY\s+UNSET/);
  assert.match(r.out, /NOT_CONFIGURED/);
  assert.doesNotMatch(r.out, /HUNYUAN_ENDPOINT\s+EMPTY/);
});

test('2 · 空串 → EMPTY；NOT_CONFIGURED', async () => {
  const r = await run({ HUNYUAN_ENDPOINT: '', HUNYUAN_API_KEY: '' });
  assert.equal(r.status, 3);
  assert.match(r.out, /HUNYUAN_ENDPOINT\s+EMPTY/);
  assert.match(r.out, /HUNYUAN_API_KEY\s+EMPTY/);
});

test('3 · 占位 key + 本地 401 → PLACEHOLDER_REACHED_ENDPOINT（退出 0），apiKey 显示 PLACEHOLDER', async () => {
  const { endpoint, hits } = await startLocal(() => ({ status: 401, body: { error: { message: 'invalid api key' } } }));
  const r = await run({ HUNYUAN_ENDPOINT: endpoint }, ['--placeholder']);
  assert.equal(r.status, 0);
  assert.match(r.out, /HUNYUAN_API_KEY\s+PLACEHOLDER（未配真 key）/);
  assert.match(r.out, /PLACEHOLDER_REACHED_ENDPOINT/);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].headers.authorization, 'Bearer sk-placeholder-q5');
});

test('4 · 占位 key + 本地 500 → 仍是 PLACEHOLDER_REACHED_ENDPOINT（拿到 HTTP 响应即链路通）', async () => {
  const { endpoint } = await startLocal(() => ({ status: 500, body: { error: 'boom' } }));
  const r = await run({ HUNYUAN_ENDPOINT: endpoint }, ['--placeholder']);
  assert.equal(r.status, 0);
  assert.match(r.out, /PLACEHOLDER_REACHED_ENDPOINT/);
});

test('5 · 真 key（假）+ 本地 200 正常候选 → OK，打印 usage/cny，不打印 key', async () => {
  seedInjectionLog();
  const cand = [{ listKey: 'material', name: '本地回归候选', spec: 'S-01', unit: 'm2', quantity: 10, unitPrice: 25 }];
  const { endpoint } = await startLocal(() => ({
    status: 200,
    body: {
      choices: [{ message: { role: 'assistant', content: '```json\n' + JSON.stringify(cand) + '\n```' } }],
      usage: { prompt_tokens: 1000, completion_tokens: 1000 },
    },
  }));
  const r = await run({ HUNYUAN_ENDPOINT: endpoint, HUNYUAN_API_KEY: 'k-super-secret' }, []);
  assert.equal(r.status, 0);
  assert.match(r.out, /call\.ok\s+true/);
  assert.match(r.out, /usage\s+\{"input":1000,"output":1000\}/);
  assert.match(r.out, /cny\s+¥0\.006/);
  assert.match(r.out, /本地回归候选/);
  assert.doesNotMatch(r.out, /k-super-secret/, '绝不能打印 key 值');
});

test('6 · env 值带首尾引号 → 自动去引号（note），请求头仍是 Bearer k-local', async () => {
  seedInjectionLog();
  const { endpoint, hits } = await startLocal(() => ({
    status: 200,
    body: { choices: [{ message: { content: '[]' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } },
  }));
  const r = await run({ HUNYUAN_ENDPOINT: `"${endpoint}"`, HUNYUAN_API_KEY: '"k-local"' }, []);
  assert.equal(r.status, 0);
  assert.match(r.out, /已自动去除/);
  assert.equal(hits[0].headers.authorization, 'Bearer k-local');
});
