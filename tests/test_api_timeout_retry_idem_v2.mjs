/**
 * A1 · public/v2/api.js —— 超时 / 重试 / 幂等键 测试
 *
 * api.js 是**原生 ESM**，可以直接 `import`（与 skeleton.js 的 vm 沙箱路线不同）：
 * 它只在函数体里读 globalThis.fetch / localStorage / window，模块顶层不碰环境，
 * 所以在用例里换桩即可，无需起真服务、无需 jsdom。
 *
 * 覆盖：
 *   T1 超时：fetch 永不 settle → ApiError(TIMEOUT)「请求超时」status=0，且 GET 默认再试 1 次
 *   T2 超时：opts.retry:false / POST 默认 → 只发 1 次；opts.timeout:0 → 不超时
 *   T3 超时：fetch 抛 AbortError 也归为 TIMEOUT（不被误判成网络不可用）
 *   T4 网络错误：fetch 抛错 → NETWORK_UNAVAILABLE；GET 重试、POST 不重试
 *   T5 5xx：GET 重试 1 次后抛原状态；POST 默认不重试，retry:true 才重试，且两次 Idempotency-Key 相同
 *   T6 4xx 永不重试（POST retry:true 挡不住 409 / 422；GET 404 只发 1 次）
 *   T7 401：清 token + 跳 #/s01，且不重试
 *   T8 幂等键：GET/HEAD 不带、写请求带；形状 v2-<METHOD>-<url>-<base36>；
 *      同令牌同动作同键（body 键序无关）、换令牌键变、body/url 变键变、显式键原样用、auth:false 按空令牌
 *   T9 5xx 重试后成功：返回**第二次**的 data（GET 与 retry:true 的 POST 都成立，且两次同键）
 *   T10 幂等回放：同一次提交重发 → 落同一个 Idempotency-Key，服务端第二次回 idempotencyReplay:true
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, ApiError } from '../public/v2/api.js';

/* ---------------- 环境桩 ---------------- */

/** 装一套全局桩：localStorage / window.location / fetch（api.js 全在函数体里取，所以随时可换） */
function setupEnv(fetchImpl, token) {
  const store = new Map();
  if (token) store.set('ops_token', token);
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  const loc = { hash: '#/s32' };
  globalThis.window = { location: loc, setTimeout, clearTimeout };
  globalThis.fetch = fetchImpl;
  return { store, loc, token: () => (store.has('ops_token') ? store.get('ops_token') : '') };
}

/** 记录每次 fetch 的 url / method / headers / body；handler 决定怎么响应 */
function recordingFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({
      url,
      method: init.method,
      headers: init.headers,
      body: init.body,
      hasSignal: !!init.signal,
    });
    return handler(url, init, calls.length);
  };
  return { calls, fetchImpl };
}

const okJson = (data) => ({ ok: true, status: 200, json: async () => ({ ok: true, data }) });
const errJson = (status, errCode, message) => ({
  ok: false, status, json: async () => ({ ok: false, errCode, message }),
});

/** 把 fetch 桩变成「永不 settle」（模拟服务卡死 / 网络黑洞） */
const never = () => new Promise(() => {});

/* ---------------- T1 超时 + GET 重试 ---------------- */

test('A1 · 超时：响应永不返回 → TIMEOUT「请求超时」status=0，GET 默认重试 1 次（共 2 次请求）', async () => {
  const { calls, fetchImpl } = recordingFetch(never);
  setupEnv(fetchImpl, 'tk-1');

  await assert.rejects(
    () => api('/api/v2/slow', { timeout: 25 }),
    (e) => {
      assert.ok(e instanceof ApiError, '超时应抛 ApiError');
      assert.equal(e.code, 'TIMEOUT', 'code 必须是 TIMEOUT（调用方据此区分文案）');
      assert.equal(e.message, '请求超时');
      assert.equal(e.status, 0, '超时没有 HTTP 状态码，status 必须是 0');
      return true;
    },
  );

  assert.equal(calls.length, 2, 'GET 超时应重试 1 次（共 2 次请求）');
  assert.equal(calls[0].hasSignal, true, '应给 fetch 传 AbortSignal（真实环境靠它断连）');
});

test('A1 · 超时：retry:false / 写请求默认 → 只发 1 次；timeout:0 → 不超时', async () => {
  // ① GET + retry:false → 不重试
  let env = recordingFetch(never);
  setupEnv(env.fetchImpl, 'tk-1');
  await assert.rejects(() => api('/api/v2/slow', { timeout: 20, retry: false }),
    (e) => e.code === 'TIMEOUT');
  assert.equal(env.calls.length, 1, 'retry:false 时不得重试');

  // ② POST 默认不重试
  env = recordingFetch(never);
  setupEnv(env.fetchImpl, 'tk-1');
  await assert.rejects(() => api('/api/v2/slow', { method: 'POST', body: { a: 1 }, timeout: 20 }),
    (e) => e.code === 'TIMEOUT');
  assert.equal(env.calls.length, 1, '写请求默认不重试（副作用不能自动重放）');

  // ③ timeout:0 → 不设超时（慢响应照常成功）
  env = recordingFetch(async () => {
    await new Promise((r) => setTimeout(r, 30));
    return okJson({ fine: true });
  });
  setupEnv(env.fetchImpl, 'tk-1');
  const data = await api('/api/v2/slow', { timeout: 0 });
  assert.equal(data.fine, true, 'timeout:0 不应超时');
  assert.equal(env.calls[0].hasSignal, false, 'timeout:0 时不该挂 AbortSignal');
});

test('A1 · 超时：fetch 抛 AbortError 也归为 TIMEOUT（不误判成网络不可用）', async () => {
  const { calls, fetchImpl } = recordingFetch(async () => {
    const e = new Error('The operation was aborted');
    e.name = 'AbortError';
    throw e;
  });
  setupEnv(fetchImpl, 'tk-1');

  await assert.rejects(() => api('/api/v2/slow', { timeout: 500, retry: false }),
    (e) => {
      assert.equal(e.code, 'TIMEOUT', 'abort 造成的失败必须报 TIMEOUT');
      assert.notEqual(e.code, 'NETWORK_UNAVAILABLE');
      return true;
    });
  assert.equal(calls.length, 1);
});

/* ---------------- T4 网络错误 ---------------- */

test('A1 · 网络错误：fetch 抛错 → NETWORK_UNAVAILABLE；GET 重试 1 次、POST 不重试', async () => {
  const get = recordingFetch(async () => { throw new TypeError('fetch failed'); });
  setupEnv(get.fetchImpl, 'tk-1');
  await assert.rejects(() => api('/api/v2/x'), (e) => {
    assert.equal(e.code, 'NETWORK_UNAVAILABLE');
    assert.equal(e.status, 0);
    return true;
  });
  assert.equal(get.calls.length, 2, 'GET 网络错误应重试 1 次');

  const post = recordingFetch(async () => { throw new TypeError('fetch failed'); });
  setupEnv(post.fetchImpl, 'tk-1');
  await assert.rejects(() => api('/api/v2/x', { method: 'POST', body: {} }),
    (e) => e.code === 'NETWORK_UNAVAILABLE');
  assert.equal(post.calls.length, 1, '写请求网络错误默认不重试');
});

/* ---------------- T5 5xx ---------------- */

test('A1 · 5xx：GET 重试 1 次；POST 默认不重试、retry:true 才重试且两次幂等键相同', async () => {
  // GET：两次都 500 → 最终抛 500
  const g = recordingFetch(async () => errJson(500, 'INTERNAL', '服务端错误'));
  setupEnv(g.fetchImpl, 'tk-1');
  await assert.rejects(() => api('/api/v2/x'), (e) => {
    assert.equal(e.status, 500);
    assert.equal(e.code, 'INTERNAL');
    return true;
  });
  assert.equal(g.calls.length, 2, 'GET 5xx 应重试 1 次');

  // POST 默认：只发 1 次
  const p1 = recordingFetch(async () => errJson(503, 'UNAVAILABLE', '暂不可用'));
  setupEnv(p1.fetchImpl, 'tk-1');
  await assert.rejects(() => api('/api/v2/books/b1/approve', { method: 'POST', body: { step: 'design' } }),
    (e) => e.status === 503);
  assert.equal(p1.calls.length, 1, '写请求 5xx 默认不重试');

  // POST + retry:true：发 2 次，两次幂等键必须完全相同
  const p2 = recordingFetch(async () => errJson(503, 'UNAVAILABLE', '暂不可用'));
  setupEnv(p2.fetchImpl, 'tk-1');
  await assert.rejects(
    () => api('/api/v2/books/b1/approve', { method: 'POST', body: { step: 'design' }, retry: true }),
    (e) => e.status === 503,
  );
  assert.equal(p2.calls.length, 2, 'retry:true 的写请求应重试 1 次');
  assert.equal(p2.calls[0].headers['Idempotency-Key'], p2.calls[1].headers['Idempotency-Key'],
    '重试必须复用同一个幂等键（否则服务端认不出是同一次提交）');
  assert.equal(p2.calls[0].body, p2.calls[1].body, '重试的 body 应完全一致');
});

/* ---------------- T6 4xx 永不重试 ---------------- */

test('A1 · 4xx：无论 retry 与否都只发 1 次（409 写冲突 / 404 读 / 422 校验）', async () => {
  const w = recordingFetch(async () => errJson(409, 'BOOK_NOT_PENDING', '该书已流转'));
  setupEnv(w.fetchImpl, 'tk-1');
  await assert.rejects(
    () => api('/api/v2/books/b1/approve', { method: 'POST', body: { step: 'design' }, retry: true }),
    (e) => {
      assert.equal(e.status, 409);
      assert.equal(e.code, 'BOOK_NOT_PENDING');
      return true;
    },
  );
  assert.equal(w.calls.length, 1, 'retry:true 也挡不住 4xx：409 只发 1 次');

  const r = recordingFetch(async () => errJson(404, 'NOT_FOUND', '不存在'));
  setupEnv(r.fetchImpl, 'tk-1');
  await assert.rejects(() => api('/api/v2/nope'), (e) => e.status === 404);
  assert.equal(r.calls.length, 1, 'GET 404 不重试');

  const u = recordingFetch(async () => errJson(422, 'VALIDATION_FAILED', '校验失败'));
  setupEnv(u.fetchImpl, 'tk-1');
  await assert.rejects(
    () => api('/api/v2/books/b1/approve', { method: 'POST', body: { step: 'design' }, retry: true }),
    (e) => {
      assert.equal(e.status, 422);
      assert.equal(e.code, 'VALIDATION_FAILED');
      return true;
    },
  );
  assert.equal(u.calls.length, 1, '422 校验失败重试也是同一个结论，不重试');
});

/* ---------------- T7 401 ---------------- */

test('A1 · 401：清 token + 跳 #/s01 且不重试', async () => {
  const { calls, fetchImpl } = recordingFetch(async () => errJson(401, 'AUTH_REQUIRED', '登录已过期'));
  const env = setupEnv(fetchImpl, 'tk-1');

  await assert.rejects(() => api('/api/v2/budget/books', { retry: true }), (e) => {
    assert.equal(e.status, 401);
    return true;
  });

  assert.equal(calls.length, 1, '401 永不重试');
  assert.equal(env.token(), '', '401 应清掉本地令牌');
  assert.equal(env.loc.hash, '#/s01', '401 应回登录屏');
});

/* ---------------- T8 幂等键 ---------------- */

test('A1 · 幂等键：GET/HEAD 不带，写请求带且形状为 v2-<METHOD>-<url>-<base36>', async () => {
  const { calls, fetchImpl } = recordingFetch(async () => okJson({}));
  setupEnv(fetchImpl, 'tk-1');

  await api('/api/v2/budget/books', { query: { projectId: 'G1' } });
  await api('/api/v2/budget/books', { method: 'HEAD' });
  await api('/api/y', { method: 'POST', body: { a: 1 } });

  assert.equal(calls[0].headers['Idempotency-Key'], undefined, 'GET 不应带幂等键');
  assert.equal(calls[1].headers['Idempotency-Key'], undefined, 'HEAD 不应带幂等键');
  const key = calls[2].headers['Idempotency-Key'];
  assert.ok(key, '写请求必须带 Idempotency-Key');
  assert.match(key, /^v2-POST-\/api\/y-[a-z0-9]+$/, '键形状应为 v2-<METHOD>-<url>-<base36 hash>，实际：' + key);
});

test('A1 · 幂等键：同令牌同动作同键（body 键序无关）；换令牌 / 换 body / 换 url 键都变', async () => {
  const { calls, fetchImpl } = recordingFetch(async () => okJson({}));
  const env = setupEnv(fetchImpl, 'tk-1');

  await api('/api/y', { method: 'POST', body: { a: 1, b: 2 } });     // 0
  await api('/api/y', { method: 'POST', body: { b: 2, a: 1 } });     // 1 键序不同 → 同键
  await api('/api/y', { method: 'POST', body: { a: 1, b: 3 } });     // 2 body 变 → 键变
  await api('/api/z', { method: 'POST', body: { a: 1, b: 2 } });     // 3 url 变 → 键变

  env.store.set('ops_token', 'tk-2');                               // 换账号
  await api('/api/y', { method: 'POST', body: { a: 1, b: 2 } });     // 4 令牌变 → 键变

  env.store.set('ops_token', 'tk-1');                               // 切回来
  await api('/api/y', { method: 'POST', body: { a: 1, b: 2 } });     // 5 又回到与 0 相同的键

  const key = (i) => calls[i].headers['Idempotency-Key'];
  assert.equal(key(0), key(1), '同一份 body 换字面量顺序必须算出同一个键（键序无关）');
  assert.notEqual(key(0), key(2), 'body 变了键必须变');
  assert.notEqual(key(0), key(3), 'url 变了键必须变');
  assert.notEqual(key(0), key(4), '换了会话令牌键必须变（防止跨账号回放）');
  assert.equal(key(0), key(5), '同令牌同动作必须确定性地得到同一个键');
});

test('A1 · 幂等键：显式 idempotencyKey 原样使用；auth:false 按空令牌算', async () => {
  const { calls, fetchImpl } = recordingFetch(async () => okJson({}));
  setupEnv(fetchImpl, 'tk-1');

  await api('/api/y', { method: 'POST', body: { a: 1 }, idempotencyKey: 'my-fixed-key' });
  await api('/api/y', { method: 'POST', body: { a: 1 }, auth: false });   // 匿名请求 1
  await api('/api/y', { method: 'POST', body: { a: 1 }, auth: false });   // 匿名请求 2
  await api('/api/y', { method: 'POST', body: { a: 1 } });                // 带令牌

  assert.equal(calls[0].headers['Idempotency-Key'], 'my-fixed-key', '显式传入的键必须原样使用，不被覆盖');
  assert.equal(calls[1].headers['Idempotency-Key'], calls[2].headers['Idempotency-Key'],
    '两个匿名请求同动作必须同键');
  assert.notEqual(calls[1].headers['Idempotency-Key'], calls[3].headers['Idempotency-Key'],
    '匿名（空令牌）与带令牌不能算出同一个键');
  assert.equal(calls[1].headers.Authorization, undefined, 'auth:false 不该带 Authorization 头');
  assert.ok(calls[3].headers.Authorization, '带令牌的请求应有 Authorization');
});

/* ---------------- 兼容性：成功路径仍返回 data ---------------- */

test('A1 · 成功路径：返回信封里的 data；非 JSON 响应 → BAD_RESPONSE 且不重试', async () => {
  const ok = recordingFetch(async () => okJson({ items: [1, 2] }));
  setupEnv(ok.fetchImpl, 'tk-1');
  const data = await api('/api/v2/budget/windows');
  assert.equal(data.items.length, 2, '成功时应返回 json.data');

  // 非 JSON（例如网关返回 HTML 错误页）
  const bad = recordingFetch(async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } }));
  setupEnv(bad.fetchImpl, 'tk-1');
  await assert.rejects(() => api('/api/v2/x'), (e) => {
    assert.equal(e.code, 'BAD_RESPONSE');
    assert.equal(e.status, 200, 'BAD_RESPONSE 应保留 HTTP 状态');
    return true;
  });
  assert.equal(bad.calls.length, 1, '非 JSON 不重试');
});

/* ---------------- T9 5xx 重试后成功：取第二次的 data ---------------- */

test('A1 · 5xx 重试后成功：返回第二次响应的 data（GET 与 retry:true 的 POST 都成立）', async () => {
  // GET：第一次 500，第二次 200 → 应把第二次的 data 交回调用方，而不是把第一次的错误抛出去
  const g = recordingFetch((url, init, n) => (n === 1
    ? errJson(500, 'INTERNAL', '服务端错误')
    : okJson({ id: 'bk-1', changed: true })));
  setupEnv(g.fetchImpl, 'tk-1');
  const data = await api('/api/v2/budget/books');
  assert.equal(g.calls.length, 2, '先 500 再 200 → 共 2 次请求');
  assert.equal(data && data.id, 'bk-1', '应返回第二次响应的 data');
  assert.equal(data.changed, true);

  // 写请求 + retry:true：重试成功同样返回 data，且两次同键（服务端才认得出是同一次提交）
  const p = recordingFetch((url, init, n) => (n === 1
    ? errJson(503, 'UNAVAILABLE', '暂不可用')
    : okJson({ changed: true, nextStep: 'manager' })));
  setupEnv(p.fetchImpl, 'tk-1');
  const r = await api('/api/v2/books/b1/approve', { method: 'POST', body: { step: 'design' }, retry: true });
  assert.equal(p.calls.length, 2, '503 后应重试 1 次');
  assert.equal(r && r.nextStep, 'manager', '重试成功应返回第二次的 data');
  assert.equal(p.calls[0].headers['Idempotency-Key'], p.calls[1].headers['Idempotency-Key'],
    '重试前后必须同键');
});

/* ---------------- T10 幂等回放 ---------------- */

test('A1 · 幂等回放：同一次提交重发 → 落同一个 Idempotency-Key，服务端第二次回 idempotencyReplay:true', async () => {
  // 假服务端：按 Idempotency-Key 记一份「已受理」，同键再来只回放、不再写一次
  const seen = new Map();
  const { calls, fetchImpl } = recordingFetch((url, init) => {
    const key = init.headers['Idempotency-Key'];
    if (seen.has(key)) return okJson({ idempotencyReplay: true, id: seen.get(key), changed: false });
    seen.set(key, 'bk-new-1');
    return okJson({ idempotencyReplay: false, id: 'bk-new-1', changed: true });
  });
  setupEnv(fetchImpl, 'tk-1');

  const opts = { method: 'POST', body: { step: 'owner' } };
  const first = await api('/api/v2/books/b1/approve', opts);
  const second = await api('/api/v2/books/b1/approve', opts);   // 用户又点了一次 / 前端重发

  assert.equal(calls[0].headers['Idempotency-Key'], calls[1].headers['Idempotency-Key'],
    '两次必须同键，否则服务端只会当成第二次真写');
  assert.equal(seen.size, 1, '服务端只应见到 1 个幂等键（没有产生第二个键）');
  assert.equal(first.idempotencyReplay, false, '首次是真写');
  assert.equal(second.idempotencyReplay, true, '第二次应命中服务端幂等缓存走回放');
  assert.equal(second.id, first.id, '回放必须返回同一条结果');
  assert.equal(second.changed, false, '回放时 changed=false（调用方可据此不重复提示）');
});
