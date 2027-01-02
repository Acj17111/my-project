/**
 * tests/test_t5_adapter_offline_v2.mjs · 适配器离线验证（不碰真实地址）
 *
 * 目的：真实端点还没拿到，但适配器本身要「跑通」——
 *   用**本地 HTTP 服务器**（127.0.0.1 随机端口）当假混元端点，走真实 fetch
 *   （globalThis.fetch，不是 mock 对象），把完整链路验证掉：
 *     本机 HTTP 服务 → Node 内置 fetch → createHunyuanFetchCallFn → candidates + usage
 *
 * 为什么不用 mock 对象：mock fetch 只能验「我们发出的请求写法对不对」；
 * 起一台真 HTTP 服务能同时验「出网 + 序列化 + 解析 + 超时 + 非 2xx」——
 * 这正是「适配器能跑通」的最小闭环（不依赖任何外网）。
 *
 * 覆盖：
 *   1  正常链路：本地服务回 choices[0].message.content（```json 包裹）→ 解析出 candidates + usage
 *      并断言服务端收到的请求：POST /v1/chat/completions、Bearer key、body 的 model/messages
 *   2  401：HTTP_ERROR 且 message 含 HTTP 401
 *   3  超时：服务不回 → TIMEOUT（客户端 abort/计时器兜底）
 *   4  非法 JSON 响应 → BAD_JSON；content 不是 JSON → BAD_JSON；content 非数组 → BAD_RESULT
 *   5  无 apiKey / 无 endpoint → fail-closed（服务端根本没被访问）
 *   6  usage 字段两种形状（prompt/completion 与 input/output）都归一化
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHunyuanFetchCallFn, HUNYUAN_AUTH_SCHEME } from '../server/hunyuan_fetch_adapter.mjs';
import { normalizeUsage } from '../server/hunyuan_fetch_adapter.mjs';

const servers = [];
after(() => { for (const s of servers) { try { s.close(); } catch { /* ignore */ } } });

/** 起一台本地假混元端点：handler(req, body) => { status, body | raw } */
function startLocal(handler) {
  const hits = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch { /* ignore */ }
      hits.push({ method: req.method, url: req.url, headers: req.headers, body, raw });
      const r = handler(req, body, hits.length) || { status: 500, body: { error: 'handler missing' } };
      // 延迟响应：用 setTimeout 晚回，模拟「服务不回」（r.hang=true 时干脆不回）
      if (r && r.hang) return;
      setTimeout(() => {
        if (r.raw !== undefined) {
          res.writeHead(r.status || 200, { 'Content-Type': 'application/json' });
          res.end(r.raw);
        } else {
          res.writeHead(r.status || 200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(r.body || {}));
        }
      }, r && r.delayMs ? r.delayMs : 0);
    });
  });
  servers.push(srv);
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      resolve({ srv, hits, endpoint: `http://127.0.0.1:${port}/v1/chat/completions` });
    });
  });
}

const CAND = { listKey: 'material', name: '本地端点候选', spec: 'S-01', unit: 'm2', quantity: 10, unitPrice: 25 };

test('1 · 正常链路（本地 HTTP + 真 fetch）：POST + Bearer + 解析 content → candidates/usage', async () => {
  const { endpoint, hits } = await startLocal(() => ({
    status: 200,
    body: {
      choices: [{ message: { role: 'assistant', content: '```json\n' + JSON.stringify([CAND]) + '\n```' } }],
      usage: { prompt_tokens: 123, completion_tokens: 456 },
    },
  }));
  const callFn = createHunyuanFetchCallFn({ endpoint }); // fetchFn 缺省 = globalThis.fetch（真出网到本机）
  const res = await callFn({ model: 'hunyuan-turbo', context: { bookId: 'Q5-OFFLINE' }, credentials: { apiKey: 'k-local' } }, { credentials: { apiKey: 'k-local' } });

  assert.equal(hits.length, 1);
  assert.equal(hits[0].method, 'POST');
  assert.equal(hits[0].url, '/v1/chat/completions');
  assert.equal(hits[0].headers.authorization, 'Bearer k-local');
  assert.equal(hits[0].headers['content-type'], 'application/json');
  assert.equal(hits[0].body.model, 'hunyuan-turbo');
  assert.equal(hits[0].body.stream, false);
  assert.equal(hits[0].body.messages[0].role, 'system');
  assert.equal(hits[0].body.messages[1].role, 'user');
  assert.deepEqual(JSON.parse(hits[0].body.messages[1].content), { bookId: 'Q5-OFFLINE' });

  assert.equal(res.candidates.length, 1);
  assert.equal(res.candidates[0].name, '本地端点候选');
  assert.deepEqual(res.usage, { input: 123, output: 456 });
  assert.equal(HUNYUAN_AUTH_SCHEME, 'BEARER_API_KEY');
});

test('2 · 401 → HTTP_ERROR（message 含 401），不把错误吞成空候选', async () => {
  const { endpoint } = await startLocal(() => ({ status: 401, body: { error: { message: 'invalid api key' } } }));
  const callFn = createHunyuanFetchCallFn({ endpoint });
  await assert.rejects(
    () => callFn({ context: {} }, { credentials: { apiKey: 'bad' } }),
    (e) => e.code === 'HUNYUAN_FETCH_HTTP_ERROR' && /HTTP 401/.test(e.message));
});

test('3 · 超时：服务不回 → TIMEOUT（计时器兜底，不等服务端）', async () => {
  const { endpoint } = await startLocal(() => ({ hang: true }));
  const callFn = createHunyuanFetchCallFn({ endpoint, timeoutMs: 60 });
  const t0 = Date.now();
  await assert.rejects(() => callFn({ context: {} }, { credentials: { apiKey: 'k' } }), (e) => e.code === 'HUNYUAN_FETCH_TIMEOUT');
  assert.ok(Date.now() - t0 < 3000, '应在超时后很快返回，不能挂死');
});

test('4 · 非法响应：非法 JSON → BAD_JSON；content 非 JSON → BAD_JSON；content 非数组 → BAD_RESULT', async () => {
  const a = await startLocal(() => ({ status: 200, raw: 'not-json{{{' }));
  await assert.rejects(
    () => createHunyuanFetchCallFn({ endpoint: a.endpoint })({ context: {} }, { credentials: { apiKey: 'k' } }),
    (e) => e.code === 'HUNYUAN_FETCH_BAD_JSON');

  const b = await startLocal(() => ({ status: 200, body: { choices: [{ message: { content: '这不是 JSON' } }], usage: {} } }));
  await assert.rejects(
    () => createHunyuanFetchCallFn({ endpoint: b.endpoint })({ context: {} }, { credentials: { apiKey: 'k' } }),
    (e) => e.code === 'HUNYUAN_FETCH_BAD_JSON');

  const c = await startLocal(() => ({ status: 200, body: { choices: [{ message: { content: '{"not":"array"}' } }], usage: {} } }));
  await assert.rejects(
    () => createHunyuanFetchCallFn({ endpoint: c.endpoint })({ context: {} }, { credentials: { apiKey: 'k' } }),
    (e) => e.code === 'HUNYUAN_FETCH_BAD_RESULT');
});

test('5 · 无 apiKey / 无 endpoint：fail-closed，本地服务一次都没被访问', async () => {
  const { endpoint, hits } = await startLocal(() => ({ status: 200, body: {} }));
  const c1 = createHunyuanFetchCallFn({ endpoint });
  await assert.rejects(() => c1({ context: {} }, { credentials: {} }), (e) => e.code === 'HUNYUAN_FETCH_BAD_CREDENTIALS');
  const c2 = createHunyuanFetchCallFn({ endpoint: '' });
  await assert.rejects(() => c2({ context: {} }, { credentials: { apiKey: 'k' } }), (e) => e.code === 'HUNYUAN_FETCH_NOT_CONFIGURED');
  assert.equal(hits.length, 0, '配置不全时一次请求都不该发');
});

test('6 · usage 两种形状都归一化（prompt/completion 与 input/output）', () => {
  assert.deepEqual(normalizeUsage({ prompt_tokens: 5, completion_tokens: 7 }), { input: 5, output: 7 });
  assert.deepEqual(normalizeUsage({ input_tokens: 5, output_tokens: 7 }), { input: 5, output: 7 });
  assert.deepEqual(normalizeUsage({ input: 5, output: 7 }), { input: 5, output: 7 });
});
