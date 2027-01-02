import http from 'node:http';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OpsEngine } from '../shared/engine.js';
import { CloudStore } from '../shared/cloud_store.js';
import { tokenCandidates, SESSION_COOKIE } from '../shared/auth.js';
import { readHunyuanCredentials } from '../shared/ai_item_generator_host.js';
import { createHunyuanFetchCallFn } from './hunyuan_fetch_adapter.mjs';
import * as aiGenHost from '../shared/ai_item_generator_host.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC_DIR = path.resolve(ROOT, 'public');
const CLOUD_CONFIG = path.resolve(ROOT, 'config', 'cloud.json');
const LOCAL_STORE = path.resolve(ROOT, 'data', 'store.json');
// X-04：附件实体目录，与 shared/flow.js 的 FILES_DIR 同源约定
const FILE_DIR = path.resolve(ROOT, 'archive', 'files');
const MAX_BODY = 1024 * 1024;          // 通用 /api/* 请求体 1MB
const MAX_UPLOAD = 8 * 1024 * 1024;    // /api/files/upload 白名单 8MB（≈6MB 二进制）

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.md': 'text/markdown; charset=utf-8',
  // X-04 / T-03：追加附件 MIME 扩展名；禁用 application/zip（压缩/可执行风险），本期不引入 multipart
  '.pdf': 'application/pdf', '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.webp': 'image/webp', '.gif': 'image/gif', '.txt': 'text/plain; charset=utf-8',
};

// T-16：除 P1-02 新增的「仅嵌套」CSP 指令外，不引入 script-src/style-src 等严格策略
// （避免误伤内联样式、破坏 6 项 UI 回归）；frame-ancestors 只约束被嵌套，不影响资源加载。
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy': "frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'X-Policy-Version': 'PDP-2026.11',
};

function safeStaticPath(root, relPath) {
  let decoded;
  try { decoded = decodeURIComponent(relPath); } catch { return null; }
  if (decoded.includes('\0')) return null;
  const target = path.resolve(root, '.' + decoded.replace(/\\/g, '/'));
  return target === root || target.startsWith(root + path.sep) ? target : null;
}

function writeJson(res, status, payload) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'X-Trace-Id': payload.traceId || '' });
  res.end(JSON.stringify(payload));
}

// X-05 / P0：会话令牌 Cookie 下发（仅 server 层可写响应头，engine 只返回 body）。
// 网关会剥离 Authorization，Cookie 作为第三/第四回退通道；HttpOnly 防 XSS 读取，
// SameSite=Lax 使跨站 POST 不携带 Cookie（避免 CSRF），故不能降级为 None。
const SESSION_MAX_AGE = 12 * 3600;      // 与 engine 登录会话 TTL（12h）一致，仅作兜底
const cookieAttrs = (maxAge) => `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;

// 返回需要追加到响应头的对象；无 Cookie 变更时返回 null（不改动既有 JSON 契约）。
function authCookieHeaders(pathname, result) {
  const data = (result && result.body && result.body.data) || {};
  if (pathname === '/api/auth/login' && result.status === 200 && data.token) {
    const exp = Date.parse(data.expiresAt);
    const maxAge = Number.isFinite(exp) ? Math.max(0, Math.round((exp - Date.now()) / 1000)) : SESSION_MAX_AGE;
    return { 'Set-Cookie': `${SESSION_COOKIE}=${data.token}; ${cookieAttrs(maxAge)}` };
  }
  // 登出成功或会话失效（401 AUTH_REQUIRED）时清除，避免残留过期令牌反复触发 401
  const loggedOut = pathname === '/api/auth/logout' && result.status === 200;
  const sessionGone = result.status === 401 && result.body && result.body.errCode === 'AUTH_REQUIRED';
  if (loggedOut || sessionGone) return { 'Set-Cookie': `${SESSION_COOKIE}=; ${cookieAttrs(0)}` };
  return null;
}

// X-04 ①：readBody 按 pathname 白名单传限额，其余 /api/* 仍 1MB
async function readBody(req, limit = MAX_BODY) {
  if (req.method === 'GET' || req.method === 'HEAD') return {};
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error(`请求体超过 ${Math.round(limit / 1024 / 1024)}MB 限制`), { code: 'BODY_TOO_LARGE' });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  try { return JSON.parse(text); } catch { throw Object.assign(new Error('请求体不是合法 JSON'), { code: 'INVALID_JSON' }); }
}

async function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  if (rel === '/favicon.ico' || rel === '/favicon.svg') rel = '/favicon.svg';
  let filePath = safeStaticPath(PUBLIC_DIR, rel);
  if (!filePath) { res.writeHead(403, SECURITY_HEADERS); res.end('Forbidden'); return; }
  try {
    const stat = await fs.stat(filePath);
    // 目录路径 → 解析到该目录下的 index.html（如 /v2 或 /v2/ → public/v2/index.html）。
    // 不加这一步时目录会进 catch 的「无扩展名回退」，命中根 public/index.html，
    // 导致访问 /v2 看到的是旧单页而不是 v2 骨架。目录下无 index.html 时仍按原行为回退。
    if (stat.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }
    const buf = await fs.readFile(filePath);
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream', 'Content-Length': buf.length });
    res.end(req.method === 'HEAD' ? undefined : buf);
  } catch {
    // 无扩展名的前端路由回退到单页入口；带扩展名的缺失资源如实 404
    if (path.extname(pathname) === '' && !pathname.startsWith('/api/')) {
      try {
        const html = await fs.readFile(path.join(PUBLIC_DIR, 'index.html'));
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': MIME['.html'] });
        res.end(html);
        return;
      } catch { /* fall through */ }
    }
    res.writeHead(404, SECURITY_HEADERS);
    res.end('Not Found');
  }
}

export function createAppServer(engine = new OpsEngine()) {
  return http.createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url, 'http://localhost'); }
    catch { res.writeHead(400, SECURITY_HEADERS); res.end('Bad Request'); return; }
    const pathname = url.pathname;
    const query = Object.fromEntries(url.searchParams.entries());
    try {
      // X-04 ③：GET /api/files/{id}/download 二进制分流（先于 /api/ 的 JSON 统一响应分支）
      // 先经引擎内部授权（engine.authorizeFileDownload 不注册为 HTTP 路由、不下发 diskKey/filePath），
      // 再 safeStaticPath 二次校验不越出 FILE_DIR，最后 fs.createReadStream 流式输出。越权一律 404。
      if (req.method === 'GET' && /^\/api\/files\/[A-Za-z0-9_-]+\/download$/.test(pathname)) {
        const fileId = pathname.split('/')[3];
        // X-05：网关会剥离/改写 Authorization，故与引擎一致地按候选头逐个尝试，
        // 命中任一有效会话即放行；全失败时保留首个结果用于 403/404 判定。
        const candidates = tokenCandidates(req.headers);
        let auth = null;
        for (const t of candidates) {
          const r = engine.authorizeFileDownload(fileId, t);
          if (r && r.ok) { auth = r; break; }
          if (!auth) auth = r;
        }
        const traceId = (auth && auth.traceId) || `tr-${Date.now().toString(36)}`;
        const notFound = () => writeJson(res, 404, { ok: false, errCode: 'NOT_FOUND', message: '文件不存在', traceId });
        if (!auth || !auth.ok) {
          // D-09：类型级越权透传 403 PERMISSION_DENIED；实例级越权/不存在统一 404（不泄露存在性）
          if (auth && auth.status === 403) {
            writeJson(res, 403, { ok: false, errCode: auth.errCode || 'PERMISSION_DENIED', message: '无权访问该类档案', traceId });
          } else notFound();
          return;
        }
        const disk = safeStaticPath(FILE_DIR, '/' + auth.diskKey);
        if (!disk) { notFound(); return; }
        let stat;
        try { stat = await fs.stat(disk); } catch { notFound(); return; }
        if (!stat.isFile()) { notFound(); return; }
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': auth.mime,
          'Content-Disposition': 'attachment; filename="' + encodeURIComponent(auth.fileName) + '"',
          'Content-Length': stat.size,
          'X-Trace-Id': traceId,
        });
        createReadStream(disk).pipe(res);
        return;
      }

      const body = await readBody(req, pathname === '/api/files/upload' ? MAX_UPLOAD : MAX_BODY);
      let result;
      if (pathname.startsWith('/api/')) {
        // X-05 / P0：engine 侧已按 tokenCandidates 支持 Authorization / X-Auth-Token /
        // X-Access-Token / Cookie 四通道回退，此处只补充 Cookie 的写入与清除。
        result = engine.request({ method: req.method, path: pathname, query, body, headers: req.headers });
        // 【受控异步通道】只有宿主显式声明 runner / generator 是异步的
        // （setTakeoffRunner(fn,{async:true}) / setAiItemGenerator(fn,{async:true})）时，
        // engine.request 才会返回 Promise（那两个端点需要 await 真实异步执行器 / LLM）。
        // 其余情况 result 是普通对象，**不 await**（同步路径一字不变，零额外开销）。
        if (result && typeof result.then === 'function') result = await result;
        res.writeHead(result.status, {
          ...SECURITY_HEADERS,
          'Content-Type': 'application/json; charset=utf-8',
          'X-Trace-Id': result.body.traceId || '',
          ...(authCookieHeaders(pathname, result) || {}),
        });
        res.end(JSON.stringify(result.body));
      } else {
        await serveStatic(req, res, pathname);
      }
    } catch (e) {
      const status = e.code === 'BODY_TOO_LARGE' ? 413 : e.code === 'INVALID_JSON' ? 400 : 500;
      // QA-F04：请求体超限抛错时尚有未消费的 body 字节，若保持 keep-alive，残留字节会被
      // 解析为下一请求导致 ECONNRESET。413 时声明 Connection: close 并在响应刷出后销毁连接，
      // 客户端（fetch/Agent）按 close 头自动换新连接重发后续请求。
      const closeConn = status === 413;
      const headers = {
        ...SECURITY_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
        ...(closeConn ? { Connection: 'close' } : {}),
      };
      res.writeHead(status, headers);
      res.end(JSON.stringify({ ok: false, errCode: e.code || 'INTERNAL_ERROR', message: e.message || '内部错误' }), () => {
        if (closeConn) { req.destroy(); res.destroy(); }
      });
    }
  });
}

/**
 * 启动引导：云端 / 文件 二选一。
 *
 * 规则（云优先但绝不静默降级）：
 *  - OPS_STORE=file            → 强制文件持久化（即使 config/cloud.json 存在）
 *  - OPS_STORE=cloud           → 强制云端；配置缺失/加载失败直接抛错退出
 *  - 未设置                    → 由 config/cloud.json 的 enabled 决定，缺文件则文件持久化
 *
 * 云端 load() 失败一律抛出：绝不允许「以空库启动」，否则客户端看到的就是数据全没了。
 */
export async function createEngine({ logger = console, env = process.env } = {}) {
  const mode = String(env.OPS_STORE || '').toLowerCase();
  if (mode === 'file') return { engine: new OpsEngine(), store: null, mode: 'file' };

  // 测试环境硬隔离：Node 测试运行器（node --test）会设置 NODE_TEST_CONTEXT，CI 常用 NODE_ENV=test。
  // 测试默认必须走文件模式——否则任何一次 `npm test` 里的自起服务都会写进共享云库
  // （历史事故：单测把 28 条测试审计写进生产云库）。仅当显式双开关同时打开才允许测试连云。
  const inTest = Boolean(env.NODE_TEST_CONTEXT) || String(env.NODE_ENV || '').toLowerCase() === 'test';
  const allowCloudInTests = String(env.OPS_ALLOW_CLOUD_IN_TESTS || '') === '1';
  if (inTest && !(mode === 'cloud' && allowCloudInTests)) {
    // 返回值里的 mode 会由 start() 统一打印成 `store: file (test)`
    return { engine: new OpsEngine(), store: null, mode: 'file (test)' };
  }

  let cfg = null;
  let cfgError = null;
  try {
    cfg = JSON.parse(readFileSync(CLOUD_CONFIG, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') cfgError = e;
  }

  if (mode !== 'cloud' && !(cfg && cfg.enabled === true)) {
    return { engine: new OpsEngine(), store: null, mode: 'file' };
  }
  if (!cfg) {
    throw new Error(`OPS_STORE=cloud 需要 config/cloud.json${cfgError ? '：' + cfgError.message : '，但文件不存在'}`);
  }

  const debounce = Number(env.OPS_FLUSH_DEBOUNCE_MS);
  const store = new CloudStore({
    endpoint: cfg.endpoint,
    publishableKey: cfg.publishableKey,
    resourceId: cfg.resourceId,
    ...(Number.isFinite(debounce) && debounce >= 0 ? { debounceMs: debounce } : {}),
    logger,
  });
  await store.load(); // 失败抛出 → 由调用方终止启动，不退化成空库
  reportStoreParity(store, logger);
  if (String(env.OPS_STORE_REPORT || '') === '1') {
    const consistent = reportStoreMatrix(store, logger);
    return { engine: null, store, mode: 'cloud', reportOnly: true, consistent };
  }
  const engine = new OpsEngine({ store });
  reportInstanceLease(engine, logger);
  return { engine, store, mode: 'cloud' };
}

/**
 * T5 宿主侧混元注入（真实 fetch 适配器接线）—— 宿主进程启动时调用。
 *
 * 【为什么放在 server 层】
 *   · `shared/` 只读库铁律：不得 import 网络模块、不得读 process.env；
 *   · 真正的 fetch 与 env 读取只能发生在宿主进程（server/）；
 *   · 凭据仍由 `shared/ai_item_generator_host.js` 的 readHunyuanCredentials 从**传入的 env**
 *     读，不硬编码、不落盘。
 *
 * 【何时注入 / 何时不注入（默认关，不破坏现有行为）】
 *   · env 里同时有 HUNYUAN_ENDPOINT 且有 HUNYUAN_API_KEY（或 HUNYUAN_SECRET_ID+SECRET_KEY）
 *     → 注入 `createHunyuanGeneratorFromEnv(...)` 生成器（async:true）；
 *   · 否则 → 不注入（`getAiItemGenerator()` 仍为 null，llm:true 请求仍走 NO_GENERATOR fail-closed）。
 *
 * @param {object} engine OpsEngine 实例
 * @param {{env?:object, fetchFn?:Function, logger?:object}} [opts]
 * @returns {{injected:boolean, reason:string, missing?:string[]}}
 */
export function applyHunyuanInjectionFromEnv(engine, opts = {}, hostMod = null) {
  const o = opts || {};
  const env = o.env || {};
  const logger = o.logger || console;
  if (!engine || typeof engine.setAiItemGenerator !== 'function') {
    return { injected: false, reason: 'NO_ENGINE' };
  }
  const host = hostMod || aiGenHost;
  const got = host.readHunyuanCredentials(env);
  const endpoint = typeof env.HUNYUAN_ENDPOINT === 'string' ? env.HUNYUAN_ENDPOINT.trim() : '';
  // 没凭据或没端点 → 不注入（默认关；不打印凭据内容）
  if (!got.credentials || !endpoint) {
    const missing = got.missing ? got.missing.slice() : [];
    if (!endpoint && !missing.includes('HUNYUAN_ENDPOINT')) missing.push('HUNYUAN_ENDPOINT');
    return { injected: false, reason: 'NOT_CONFIGURED', missing };
  }
  // 【Q3 定稿：只用 Bearer apiKey】只有 secretId+secretKey 没有 apiKey 时，适配器会 100% 抛
  // BAD_CREDENTIALS（它只 pick apiKey）→ 若这里仍判「注入成功」就是假通过（日志写已注入、
  // 调一次就 GENERATOR_THREW）。修：apiKey 为空时直接不注入，并回报 missing 含 HUNYUAN_API_KEY。
  const apiKeyName = (host.HUNYUAN_ENV_NAMES && host.HUNYUAN_ENV_NAMES.apiKey) || 'HUNYUAN_API_KEY';
  const apiKeyVal = typeof env[apiKeyName] === 'string' ? env[apiKeyName].trim() : '';
  if (!apiKeyVal) {
    const missing = (got.missing ? got.missing.slice() : []);
    if (!missing.includes(apiKeyName)) missing.unshift(apiKeyName);
    return { injected: false, reason: 'NO_API_KEY', missing, hint: 'Q3 定稿：Bearer apiKey 是唯一可用凭据；secretId/secretKey 不会被适配器使用' };
  }
  const fetchFn = typeof o.fetchFn === 'function' ? o.fetchFn : globalThis.fetch;
  const callFn = createHunyuanFetchCallFn({ endpoint, fetchFn, timeoutMs: o.timeoutMs, model: o.model });
  const createMeteredHunyuanGenerator = host.createMeteredHunyuanGenerator;
  const HUNYUAN_ENV_NAMES = host.HUNYUAN_ENV_NAMES || { apiKey: 'HUNYUAN_API_KEY', secretId: 'HUNYUAN_SECRET_ID', secretKey: 'HUNYUAN_SECRET_KEY' };
  const names = HUNYUAN_ENV_NAMES;
  const credentials = {
    apiKey: typeof env[names.apiKey] === 'string' ? env[names.apiKey].trim() : '',
    secretId: typeof env[names.secretId] === 'string' ? env[names.secretId].trim() : '',
    secretKey: typeof env[names.secretKey] === 'string' ? env[names.secretKey].trim() : '',
    // HUNYUAN_MODEL（可选）：TokenHub 的模型标识（如 hy4 / hy3 / hy4-flash）；缺省走适配器默认 hunyuan-turbo
    model: typeof env[names.model] === 'string' ? env[names.model].trim() : '',
  };
  // 【Q4 落点 B（2027-01-02 用户拍板）】计量落盘：onCall 落到引擎集合 `d.aiCostRecords`
  //   · 写库在宿主（唯一副作用持有者）—— shared/ 只加纯函数 buildAiCostRecord（只读合规）；
  //   · 行格式 aicost-NNN（engine.newV2Id 发号，防重启撞主键；已注册进 V2_COUNTER_COLLECTIONS）；
  //   · 不含 key/secret/完整 endpoint，只留 host；
  //   · 落盘失败只吞掉并打日志——记账失败不能把一次已成功的 LLM 调用变成 500。
  const endpointHost = (() => { try { return new URL(endpoint).host; } catch { return ''; } })();
  const hostOnCall = typeof o.onCall === 'function' ? o.onCall : (rec) => {
    try {
      const d = engine && engine.d;
      if (!d) return;
      if (!Array.isArray(d.aiCostRecords)) d.aiCostRecords = [];
      const row = host.buildAiCostRecord({
        id: typeof engine.newV2Id === 'function' ? engine.newV2Id('aicost') : '',
        at: typeof engine.now === 'function' ? engine.now() : new Date().toISOString(),
        bookId: rec && rec.bookId,
        monthKey: rec && rec.monthKey,
        model: credentials.model || o.model || '',
        endpointHost,
        tokens: (rec && rec.tokens) || {},
        cny: rec && rec.cny,
      });
      d.aiCostRecords.push(row);
      if (typeof engine.flush === 'function') engine.flush();
      logger.log(`[T5] 计量 ${row.id} book=${row.bookId} tokens=${row.tokens.input}/${row.tokens.output} cny=¥${row.cny}`);
    } catch (e) {
      logger.error('[T5] 计量落盘失败（不影响本次调用）：' + (e && e.message));
    }
  };
  const gen = createMeteredHunyuanGenerator({
    credentials,
    callFn,
    meter: o.meter,
    onCall: hostOnCall,
    model: o.model,
    monthKey: typeof o.monthKey === 'function' ? o.monthKey : () => new Date().toISOString().slice(0, 7),
  });
  const r = engine.setAiItemGenerator(gen, { async: true });
  logger.log(`[T5] 混元注入：${r && r.ok ? '已注入（async:true）' : '失败 ' + JSON.stringify(r)}`);
  return { injected: !!(r && r.ok), reason: (r && r.reason) || 'UNKNOWN', async: !!(r && r.async) };
}

/**
 * AI 资料员定时工作流调度器。
 *
 * ## 为什么用 setInterval 而不是 cron
 * 项目零外部依赖，引 cron 库不划算；Windows 计划任务又只适合「整点跑脚本」，
 * 且一个任务跑 30 个组会串行到很久。进程内每分钟检查一次最直接。
 *
 * ## 触发语义
 * 每到 08:30 / 18:30 之后的第一次检查即触发，同一天只触发一次
 * （靠 engine.aiWorkflowRuns 里的 dateKey 去重，不依赖内存变量 ——
 * 这样进程重启后即使内存丢了也不会重复推送）。
 *
 * ## 为什么允许「补跑」
 * 若服务 08:30 时没在运行、10:00 才起来，第一次检查就会立刻补推一次。
 * 用户的诉求是「每天早上收到计划」，晚两小时收到也比收不到好。
 * 但同日已成功过的不会再推。
 *
 * ## 失败处理
 * 单组失败已在 engine 内部隔离并记录；调度器只打日志，不中断定时器。
 *
 * ## 关闭方式
 * 环境变量 OPS_DISABLE_AI_WORKFLOW=1 可完全关闭（测试与手工演练时需要）。
 */
export function startAiWorkflowScheduler(engine, logger = console) {
  if (String(process.env.OPS_DISABLE_AI_WORKFLOW || '') === '1') {
    logger.log('[AI 工作流] 已通过 OPS_DISABLE_AI_WORKFLOW=1 关闭');
    return null;
  }
  // 每分钟检查一次。60s 的粒度对 08:30 / 18:30 足够，且开销可忽略。
  const CHECK_MS = 60 * 1000;
  // 失败重试（2026-12-19 · S1）：
  //   推送 / 归档失败后，按**指数退避**重试（不再是每分钟一次固定间隔）：
  //   第 1 次失败后等 PUSH_RETRY_BACKOFF_MS[0]，第 2 次等 [1]……上限 PUSH_MAX_RETRY 次
  //   （= 5，与既有口径一致）。重试用「下一次允许重试的时间戳」控制，而不是计数判定，
  //   这样 60s 的 tick 粒度里也能精确落在退避时刻之后。
  //   为何不无限重试：持续失败（如 config 坏了）只会刷日志。
  const PUSH_MAX_RETRY = 5;
  const PUSH_RETRY_BACKOFF_MS = [5 * 60 * 1000, 10 * 60 * 1000, 20 * 60 * 1000, 40 * 60 * 1000, 60 * 60 * 1000];
  // 语义修正：lastPush 现在表示「今天已经无需再推」，
  // 只有「全部组都成功」或「重试次数用尽」时才会被设为 dateKey。
  // 原注释说它「仅用于减少日志噪音」是不准确的——它实际控制当天是否还会重试。
  let lastPush = '';
  let pushRetryCount = 0;     // 当天已重试次数，与 lastPush 配对复位
  let pushNextRetryAt = 0;    // 下次允许重试的时间戳（epoch ms）；0 = 随时可试
  let lastArchive = '';
  let archiveRetryCount = 0;  // 归档失败的重试计数（与推送分开）
  let archiveNextRetryAt = 0;

  const tick = () => {
    try {
      const nowIso = engine.now();
      const now = new Date(nowIso);
      if (Number.isNaN(now.getTime())) return;

      const y = now.getFullYear();
      const mo = String(now.getMonth() + 1).padStart(2, '0');
      const da = String(now.getDate()).padStart(2, '0');
      const dateKey = `${y}-${mo}-${da}`;

      // 08:30 推送
      const pushTarget = new Date(y, now.getMonth(), now.getDate(), 8, 30, 0, 0);
      if (now.getTime() >= pushTarget.getTime() && lastPush !== dateKey
          && now.getTime() >= pushNextRetryAt) {
        const r = engine.runDailyPlanPush({ today: dateKey });
        // 【P0 修复：有失败时不设 lastPush，让下一分钟能自动重试】
        // 原实现无条件 lastPush = dateKey，导致任一组的失败当天被永久放弃。
        // 有失败时交给下面的退避重试控制，避免无限重试。
        if (r.failed === 0) {
          lastPush = dateKey;
          pushRetryCount = 0;
          pushNextRetryAt = 0;
        } else {
          pushRetryCount += 1;
          if (pushRetryCount >= PUSH_MAX_RETRY) {
            lastPush = dateKey;
            logger.warn(`[AI 工作流] ${dateKey} 推送已重试 ${PUSH_MAX_RETRY} 次仍有 ${r.failed} 组失败，今日停止重试`);
            pushRetryCount = 0;
            pushNextRetryAt = 0;
          } else {
            const wait = PUSH_RETRY_BACKOFF_MS[Math.min(pushRetryCount - 1, PUSH_RETRY_BACKOFF_MS.length - 1)];
            pushNextRetryAt = now.getTime() + wait;
            logger.warn(`[AI 工作流] ${dateKey} 推送有 ${r.failed} 组失败 → ${Math.round(wait / 1000)}s 后重试（第 ${pushRetryCount}/${PUSH_MAX_RETRY - 1} 次重试）`);
          }
        }
        // 【N4-D】措辞修正：补「落盘异步」提示。
        // engine 末尾调的是 this.flush()，而 flush() 只「置脏 + 100ms 防抖」，
        // 立即返回、不保证已写入云端（见 cloud_store.js:423 注释）。
        // 若此刻进程被杀，日志会显示「成功 30 组」而云端可能一条都没有。
        // 不改 flush 为 await flushNow() 是因为那要把本方法链改成 async，
        // 连带影响调度器、手动触发端点与 32 项测试，超出最小改动范围。
        logger.log(`[AI 工作流] ${dateKey} 08:30 推送完成：成功 ${r.pushed} 组，跳过 ${r.skipped}，失败 ${r.failed}（落盘异步，杀进程可能丢失）`);
        if (r.failed) {
          logger.warn(`[AI 工作流] 推送失败明细：${JSON.stringify(r.details.filter((x) => x.status === 'failed'))}`);
        }
      }

      // 18:30 归档
      const archiveTarget = new Date(y, now.getMonth(), now.getDate(), 18, 30, 0, 0);
      if (now.getTime() >= archiveTarget.getTime() && lastArchive !== dateKey
          && now.getTime() >= archiveNextRetryAt) {
        const r = engine.runDailyArchive({ today: dateKey });
        if (r.failed === 0) {
          lastArchive = dateKey;
          archiveRetryCount = 0;
          archiveNextRetryAt = 0;
        } else {
          // 与推送同口径的指数退避重试；失败时**不**设 lastArchive（当天可再试），
          // 直到重试次数用尽才放弃并记录。
          archiveRetryCount += 1;
          if (archiveRetryCount >= PUSH_MAX_RETRY) {
            lastArchive = dateKey;
            logger.warn(`[AI 工作流] ${dateKey} 归档已重试 ${PUSH_MAX_RETRY} 次仍有 ${r.failed} 组失败，今日停止重试`);
            archiveRetryCount = 0;
            archiveNextRetryAt = 0;
          } else {
            const wait = PUSH_RETRY_BACKOFF_MS[Math.min(archiveRetryCount - 1, PUSH_RETRY_BACKOFF_MS.length - 1)];
            archiveNextRetryAt = now.getTime() + wait;
            logger.warn(`[AI 工作流] ${dateKey} 归档有 ${r.failed} 组失败 → ${Math.round(wait / 1000)}s 后重试（第 ${archiveRetryCount}/${PUSH_MAX_RETRY - 1} 次重试）`);
          }
        }
        // 【N4-D】同推送分支，措辞补「落盘异步」提示。
        logger.log(`[AI 工作流] ${dateKey} 18:30 归档完成：归档 ${r.archived} 组，无内容 ${r.empty}，跳过 ${r.skipped}，失败 ${r.failed}（落盘异步，杀进程可能丢失）`);
        if (r.failed) {
          logger.warn(`[AI 工作流] 归档失败明细：${JSON.stringify(r.details.filter((x) => x.status === 'failed'))}`);
        }
      }
    } catch (e) {
      // 定时器内任何异常都不能冒泡，否则会杀死整个进程
      logger.error(`[AI 工作流] 调度检查失败（不影响服务）：${e && e.message}`);
    }
  };

  const timer = setInterval(tick, CHECK_MS);
  // 不阻止进程退出：服务关闭时定时器自然清理
  if (timer && typeof timer.unref === 'function') timer.unref();
  logger.log('[AI 工作流] 调度器已启动：每天 08:30 推送周计划，18:30 汇总归档');
  // 【2026-12-19 · S4/可测试性】把 tick 挂到 timer 上，供测试直接驱动「调度检查」
  //   （不依赖 setInterval 真等 60s，也不受 OPS_DISABLE_AI_WORKFLOW 关闭影响 ——
  //    关闭时该函数返回 null，测试用 opts.disableEnvCheck 或直接调 startAiWorkflowScheduler 的
  //    testability helper 走同一段 tick 代码）。timer 仍是原返回值，调用方不受影响。
  if (timer && typeof timer === 'object') {
    try { timer.tick = tick; } catch { /* 只读 timer 也可忽略 */ }
  }
  return timer;
}

/**
 * 单实例探测 + 告警。
 *
 * 【为什么只在云端模式做】登录失败计数是「读-改-写」，多实例下会丢更新
 * （见 shared/engine.js 的 registerLoginFailure 注释）。文件模式（测试/单机）
 * 每个用例自建引擎是常态，探测没有意义且会刷屏。
 *
 * 【为什么只 WARN 不阻断】滚动发布时新旧实例必然短暂并存，
 * 阻断会导致发布失败。运维在扩容时需人工确认这条日志。
 */
function reportInstanceLease(engine, logger = console) {
  let r;
  try {
    r = engine.assertSingleInstance();
  } catch (e) {
    // 探测本身失败不应影响启动 —— 它只是提示手段
    logger.warn(`[家装平台] 单实例探测失败（不影响启动）：${e.message}`);
    return;
  }
  if (!r.single) {
    logger.warn(
      `[家装平台] WARN 检测到多实例并存 —— ${r.reason}\n`
      + '  影响：登录失败计数跨实例不共享，攻击者分散请求可绕过锁定保护。\n'
      + '  处理：如非滚动发布期间的短暂并存，请改为单实例部署。',
    );
  }
}

/**
 * 只读对照：云端行数 vs 本地 data/store.json 行数。
 *
 * 用途：迁移复盘与运维判断（迁移期间本地文件仍可能被写）。
 * **绝不自动用本地覆盖云端**，也不因行数差异中止启动——只打日志。
 */
function reportStoreParity(store, logger = console) {
  const cloudRows = store.rowCount();
  const cloudCols = store.collectionCount();
  logger.log(`[家装平台] cloud rows=${cloudRows} collections=${cloudCols}`);

  let localRows = null;
  try {
    const doc = JSON.parse(readFileSync(LOCAL_STORE, 'utf8'));
    localRows = Object.values(doc).reduce((n, v) => n + (Array.isArray(v) ? v.length : 0), 0);
  } catch { /* 本地快照不存在或不可读：跳过对照 */ }
  if (localRows === null) return;

  if (localRows === cloudRows) {
    logger.log(`[家装平台] local file rows=${localRows}（与云端一致，仅对照不覆盖）`);
    return;
  }
  // 轻微增量（审计追加、冒烟测试残留）按 INFO 打，避免每次启动都刷 WARN；
  // 差异 > max(20 行, 2%) 才升级为 WARN，提示可能需要「停写 → 重跑迁移」。
  const diff = cloudRows - localRows;
  const text = `cloud rows=${cloudRows} local file rows=${localRows} diff=${diff > 0 ? '+' : ''}${diff}`;
  if (Math.abs(diff) > Math.max(20, Math.round(localRows * 0.02))) {
    logger.warn(`[家装平台] WARN ${text}（仅提示，不会用本地覆盖云端；如需重新迁移请停写后执行 scripts/migrate_to_cloud.mjs）`);
  } else {
    logger.log(`[家装平台] ${text}（正常增量，仅对照不覆盖）`);
  }
}

/**
 * 逐集合行数并排报告（「切云前后无分叉」证明用；**只读**，不写云端、不监听端口）。
 *
 *   OPS_STORE=cloud OPS_STORE_REPORT=1 node server/index.js
 *   → 打印 集合 / 云端 / 本地 / 差异 表格；一致 exit 0，不一致 exit 2（仅用于人工判定）
 */
export function reportStoreMatrix(store, logger = console) {
  const cloudDoc = store.data || {};
  let localDoc = null;
  try { localDoc = JSON.parse(readFileSync(LOCAL_STORE, 'utf8')); } catch { /* 无本地快照 */ }

  const cols = new Set([
    ...Object.keys(cloudDoc).filter((k) => Array.isArray(cloudDoc[k])),
    ...(localDoc ? Object.keys(localDoc).filter((k) => Array.isArray(localDoc[k])) : []),
  ]);

  const rows = [];
  let cloudTotal = 0;
  let localTotal = 0;
  let bad = 0;
  for (const col of [...cols].sort()) {
    const c = Array.isArray(cloudDoc[col]) ? cloudDoc[col].length : 0;
    const l = localDoc && Array.isArray(localDoc[col]) ? localDoc[col].length : 0;
    cloudTotal += c;
    localTotal += l;
    if (c !== l) bad += 1;
    if (c !== l || process.env.OPS_STORE_REPORT_ALL === '1') rows.push([col, c, l, c - l]);
  }

  logger.log('[行数对照] 集合                    云端    本地    差异');
  for (const [col, c, l, d] of rows) {
    logger.log(`[行数对照] ${col.padEnd(22)} ${String(c).padStart(6)} ${String(l).padStart(7)} ${String(d > 0 ? '+' + d : d).padStart(7)}`);
  }
  logger.log(`[行数对照] ${'合计'.padEnd(20)} ${String(cloudTotal).padStart(6)} ${String(localTotal).padStart(7)} ${String(cloudTotal - localTotal > 0 ? '+' + (cloudTotal - localTotal) : cloudTotal - localTotal).padStart(7)}`);
  if (localDoc) {
    logger.log(`[行数对照] 结论：${bad === 0 ? '逐集合一致，无分叉' : `${bad} 个集合行数不一致`}（仅对照，不写云端）`);
  }
  return bad === 0;
}

// 发布/托管环境要求服务绑定 0.0.0.0（容器内反向代理才能回源）；本机开发同样兼容，
// 需要只开回环时可显式 HOST=127.0.0.1 npm start。
export function start({ port = Number(process.env.PORT) || 4174, host = process.env.HOST || '0.0.0.0', engine, storeMode } = {}) {
  const appEngine = engine || new OpsEngine();
  // T5：宿主启动时尝试注入混元生成器（默认关：env 不全时什么都不做，不改变现有行为）
  try { applyHunyuanInjectionFromEnv(appEngine, { env: process.env }); } catch (e) { console.error('[T5] 混元注入失败（不影响启动）：' + (e && e.message)); }
  const mode = storeMode || (appEngine.store && appEngine.store.mode) || 'file';
  // 回收站保留期清理：已删超过 N 天（默认 90）的档案物理清除。
  //
  // 【为什么放在启动时而不是定时器】
  // 本项目没有常驻定时任务，且服务是「启动时一次性 load 进内存」的模型。
  // 启动时清一次，配合运维按日重启即可；即使长期不重启，也不会错误保留
  // —— 前端回收站列表按 deletedAt 实时算，逾期记录只是「还没被清掉」，
  // 不会重新变成可见档案（activeArchives 仍按 deletedAt 过滤）。
  //
  // 【为什么先清再 listen】
  // 清理会重建索引并 flush。放在 listen 之前，保证对外服务时索引已是清理后的状态，
  // 避免「刚启动的头几个请求读到含过期档案的旧索引」。
  try {
    const purged = appEngine.purgeExpiredArchives && appEngine.purgeExpiredArchives();
    if (purged && purged.purged > 0) {
      console.log(`[家装平台] 回收站清理：物理清除 ${purged.purged} 条超过保留期的已删档案`);
    }
  } catch (e) {
    // 清理失败不能阻止服务启动 —— 档案回收站是次要功能，
    // 因它导致整个平台起不来是本末倒置。记录后继续。
    console.error('[家装平台] 回收站清理失败（不影响启动）：' + (e && e.message));
  }
  const server = createAppServer(appEngine);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const lanHint = host === '0.0.0.0'
        ? '已绑定全部网卡（0.0.0.0），本机可用 http://127.0.0.1:' + addr.port + '，同网段设备用 http://<本机IP>:' + addr.port
        : '仅本机可访问；需要对外监听请用 HOST=0.0.0.0 启动';
      const persistHint = mode.startsWith('cloud') ? '云数据库持久化' : '文件持久化';
      console.log(`[家装平台] listening on ${host}:${addr.port}`);
      console.log(`[家装平台] store: ${mode}`);
      console.log(`[家装平台] ${lanHint}`);
      console.log(`[家装平台] ${persistHint} · 管理员 admin / 其他人员注册后需审核`);
      // AI 资料员定时工作流：08:30 推送 / 18:30 归档
      // 挂在这里而不是模块顶层，是因为它需要 engine 已就绪。
      startAiWorkflowScheduler(appEngine);
      resolve({ server, port: addr.port, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

// 进程退出护栏：防抖窗口内的脏数据必须落盘，否则「刚提交就 Ctrl+C」会丢最后一次写。
// SIGINT/SIGTERM 等待写完再退出；beforeExit 兜底（正常事件循环耗尽时触发）。
export function installFlushGuards(store, logger = console) {
  if (!store || typeof store.flushNow !== 'function') return;
  let leaving = false;
  const bye = (signal) => {
    if (leaving) return;
    leaving = true;
    Promise.resolve()
      .then(() => store.flushNow())
      .then(() => logger.log(`[家装平台] ${signal} · 已落盘退出`))
      .catch((e) => logger.error(`[家装平台] ${signal} · 落盘失败：${e.message}`))
      .finally(() => process.exit(0));
  };
  process.once('SIGINT', () => bye('SIGINT'));
  process.once('SIGTERM', () => bye('SIGTERM'));
  process.on('beforeExit', () => {
    const pending = typeof store.dirty === 'boolean' ? store.dirty : true;
    if (!pending) return;
    store.flushNow().catch((e) => logger.error(`[家装平台] beforeExit 落盘失败：${e.message}`));
  });
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  createEngine()
    .then(async ({ engine, store, mode, reportOnly, consistent }) => {
      if (reportOnly) {
        if (store && store.close) await store.close();
        process.exit(consistent ? 0 : 2);
      }
      installFlushGuards(store);
      await start({ engine, storeMode: mode });
    })
    .catch((e) => {
      console.error('[家装平台] 启动失败:', e.message);
      process.exit(1);
    });
}
