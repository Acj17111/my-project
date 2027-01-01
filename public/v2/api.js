/**
 * public/v2/api.js —— v2 统一 API 客户端（垂直切片：屏 01 登录 / 屏 16 业主工作台）
 * ------------------------------------------------------------
 * 原生 ESM，零依赖，不引用任何第三方库。
 * 约定（与现有 public/app.js 保持一致，便于后续整体迁移）：
 *   · 令牌存 localStorage['ops_token']
 *   · 请求头 Authorization: Bearer <token>；同时并发 X-Session-Token
 *     （发布网关会剥离 Authorization，服务端按多候选头匹配会话）
 *   · 服务端响应信封固定为 { ok:true, data, traceId } / { ok:false, errCode, message, traceId }
 * 明确不做：不缓存业务数据、不做金额计算、不猜角色权限（权限一律以服务端返回为准）。
 */

const TOKEN_KEY = 'ops_token';
const LOGIN_PATH = '/api/auth/login';
const HOME_HASH = '#/s01';

// ---------- 令牌读写 ----------
export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch (e) {
    return '';
  }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, String(token));
    else localStorage.removeItem(TOKEN_KEY);
  } catch (e) {
    /* 隐私模式下 localStorage 可能不可写，降级为内存态（仅本次会话有效） */
  }
}

export function clearToken() {
  setToken('');
}

// ---------- 结构化错误 ----------
// code 保留服务端 errCode（INVALID_CREDENTIALS / CERTIFICATION_REQUIRED / ACCOUNT_DISABLED / AUTH_REQUIRED …），
// 页面据此区分文案，不去解析 message。
export class ApiError extends Error {
  constructor(message, code, status) {
    super(message || '请求失败');
    this.name = 'ApiError';
    this.code = code || 'UNKNOWN';
    this.status = Number(status) || 0;
  }
}

// 401 统一回登录屏；登录接口自身的 401 不算"掉线"，交给调用方展示文案
function goLogin() {
  try {
    if (window.location.hash !== HOME_HASH) window.location.hash = HOME_HASH;
  } catch (e) {
    /* ignore */
  }
}

// ---------- 超时 / 重试 / 幂等键 ----------
// 默认超时 15s：本地服务正常响应是毫秒级，这个值只用来兜住「服务卡死 / 网络黑洞」。
// 为什么不设超时不行：fetch 没有内置超时，连接挂住时 Promise 永远不 settle，
// 调用方的按钮就永远停在「提交中…」，用户既看不到失败也没法重试。
const DEFAULT_TIMEOUT_MS = 15000;

/**
 * 32 位 FNV-1a 字符串摘要 → base36。
 * 【为什么自己写】不引入依赖、不用 crypto.subtle（异步，会打乱 api() 的同步建头流程）；
 * FNV-1a 足够短、稳定、跨浏览器一致 —— 幂等键只需要「同内容同键」，不需要抗碰撞强度。
 * @param {string} str
 * @returns {string}
 */
function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    // 乘 FNV prime 16777619：拆成移位相加避免 32 位整数乘法丢精度
    h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
  }
  return h.toString(36);
}

/**
 * 键序稳定的 JSON 序列化：{a:1,b:2} 与 {b:2,a:1} 视作同一份内容。
 * 【为什么不用 JSON.stringify】对象键序由调用方书写顺序决定，同一份语义的 body
 * 换个字面量顺序就会算出不同幂等键 —— 那就又退回「重试产生新键」的老问题。
 * @param {any} value
 * @returns {string}
 */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value === undefined ? null : value);
  }
  if (typeof value.toJSON === 'function') return stableStringify(value.toJSON());
  if (Array.isArray(value)) {
    return '[' + value.map(function (x) { return stableStringify(x); }).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  const parts = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (value[k] === undefined) continue;
    parts.push(JSON.stringify(k) + ':' + stableStringify(value[k]));
  }
  return '{' + parts.join(',') + '}';
}

/**
 * 幂等键：同动作同键。
 * 【为什么必须是确定性的】原先用 Date.now() + Math.random()，每次点击/重试都生成新键，
 * 服务端幂等缓存（engine.js request() 按 Idempotency-Key 短路）根本命中不了 ——
 * 双击「签署」就会真的提交两次。改成由 (method, url, body, 会话令牌) 推导后，
 * 同一次动作（含重试、双击）键相同 → 服务端第二次直接回放并标 idempotencyReplay:true。
 *
 * 【为什么 hash 里要掺会话令牌】engine.js 的 this.idempotency 是**进程级全局 Map**，
 * 键里没有用户维度：若键只由 method+url+body 决定，同组两个账号（如两个 AI 智能体账号）
 * 发出同 method+url+body 时会撞到同一个键，后者会拿到前者的回放响应（跨用户回放）。
 * 掺进令牌后「同令牌内确定性不变、换账号键就变」，既保住双击/重试复用，又不会串号。
 * 键的形状仍是 v2-<METHOD>-<url>-<hash>，令牌只在 hash 里（不写进明文字段）。
 * @param {string} method 大写方法名
 * @param {string} url 含 query 的最终路径（query 不同即不同动作）
 * @param {any} body 请求体
 * @param {string} token 会话令牌（匿名请求传 ''）
 * @returns {string}
 */
function idempotencyKeyFor(method, url, body, token) {
  const payload = stableStringify(body === undefined || body === null ? {} : body);
  return 'v2-' + method + '-' + url + '-' + hashString(payload + '|' + (token || ''));
}

/** 是否为 AbortController.abort() 造成的异常（浏览器 DOMException 与 Node 的写法都覆盖） */
function isAbortError(e) {
  if (!e) return false;
  if (e.name === 'AbortError') return true;
  return typeof DOMException !== 'undefined' && e instanceof DOMException && e.name === 'AbortError';
}

/**
 * 单次请求：发 fetch 并读出 JSON，不重试。
 * @param {string} url
 * @param {object} init fetch 参数（超时由外层附加 signal）
 * @param {function():boolean} cancelled 是否已因超时被放弃
 * @returns {Promise<{res:Response, json:any}>}
 */
async function readJson(url, init, cancelled) {
  let res;
  try {
    res = await fetch(url, init);
  } catch (e) {
    // 超时导致的 abort 必须报 TIMEOUT（可重试、文案不同），不能和普通网络错误混为一谈
    if (cancelled() || isAbortError(e)) throw new ApiError('请求超时', 'TIMEOUT', 0);
    throw new ApiError('网络不可用，请检查本地服务是否在运行', 'NETWORK_UNAVAILABLE', 0);
  }
  let json = null;
  try {
    json = await res.json();
  } catch (e) {
    if (cancelled() || isAbortError(e)) throw new ApiError('请求超时', 'TIMEOUT', 0);
    throw new ApiError('服务端返回异常（非 JSON）', 'BAD_RESPONSE', res.status);
  }
  return { res, json };
}

/**
 * 带超时的一次请求。
 * 【为什么既 abort 又 Promise.race】abort 让真实 fetch 立刻断开省资源；race 是兜底 ——
 * 某些环境（或被替换的 fetch 桩）不一定响应 signal，没有 race 就会永远挂着。
 * @param {string} url
 * @param {object} init
 * @param {number} timeoutMs <=0 表示不超时
 * @returns {Promise<{res:Response, json:any}>}
 */
async function fetchJsonOnce(url, init, timeoutMs) {
  const useTimeout = Number(timeoutMs) > 0;
  const controller = useTimeout && typeof AbortController !== 'undefined' ? new AbortController() : null;
  const sendInit = controller ? Object.assign({}, init, { signal: controller.signal }) : init;

  let timer = null;
  let timedOut = false;
  const cancelled = function () { return timedOut; };

  if (!useTimeout) return readJson(url, sendInit, cancelled);

  const timeoutPromise = new Promise(function (_resolve, reject) {
    timer = setTimeout(function () {
      timedOut = true;
      try { if (controller) controller.abort(); } catch (e) { /* 已完成的请求 abort 可能抛，忽略 */ }
      reject(new ApiError('请求超时', 'TIMEOUT', 0));
    }, timeoutMs);
  });

  try {
    return await Promise.race([readJson(url, sendInit, cancelled), timeoutPromise]);
  } finally {
    if (timer !== null) clearTimeout(timer);   // 请求先回来就掐掉定时器，别让 timeoutPromise 晚到
  }
}

/**
 * 哪些失败值得再试一次：网络错误 / 超时 / 5xx 是瞬时故障；
 * 4xx 是「请求本身不对」（401 掉线、403 无权限、404 不存在、409 冲突、422 校验失败），
 * 重试只会得到同一个答案，还会把 401 的清理逻辑多跑一遍，故一律不重试。
 * @param {any} err
 * @returns {boolean}
 */
function isRetryable(err) {
  if (!err) return false;
  if (err.code === 'TIMEOUT' || err.code === 'NETWORK_UNAVAILABLE') return true;
  return Number(err.status) >= 500;
}

/**
 * 发起一次 API 调用并返回信封里的 data。
 * @param {string} path 形如 '/api/overview'
 * @param {{method?:string, body?:object, query?:object, auth?:boolean,
 *          timeout?:number, retry?:boolean, idempotencyKey?:string}} [opts]
 *   timeout       毫秒；默认 15000，0 表示不超时
 *   retry         是否允许失败后再试 1 次；默认 GET/HEAD 为 true、写请求为 false
 *   idempotencyKey 显式指定幂等键（不传则按 method + url + body 推导）
 * @returns {Promise<any>}
 */
export async function api(path, opts) {
  const o = opts || {};
  const method = String(o.method || 'GET').toUpperCase();
  const headers = { 'Content-Type': 'application/json' };
  const token = getToken();

  if (token && o.auth !== false) {
    headers.Authorization = 'Bearer ' + token;
    headers['X-Session-Token'] = token;
  }

  let url = path;
  if (o.query) {
    const qs = new URLSearchParams();
    Object.keys(o.query).forEach((k) => {
      const v = o.query[k];
      if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    });
    const s = qs.toString();
    if (s) url += (url.indexOf('?') >= 0 ? '&' : '?') + s;
  }

  const isRead = method === 'GET' || method === 'HEAD';
  const bodyText = isRead ? undefined : JSON.stringify(o.body || {});
  if (!isRead) {
    // 幂等键在重试循环**外**算一次：重试必须复用同一个键，否则服务端认不出是同一次提交。
    // 令牌取函数开头那次 getToken() 的 token（不在循环/重试里重取）：两次尝试必须同键；
    // 匿名请求（auth:false）根本没带凭据，键也不按当前登录态分区，否则同一匿名写请求
    // 在不同账号下键不同，反而失去幂等去重。
    // 调用方显式传了 idempotencyKey 就照用（不覆盖）。
    headers['Idempotency-Key'] = (o.idempotencyKey !== undefined && o.idempotencyKey !== null && o.idempotencyKey !== '')
      ? String(o.idempotencyKey)
      : idempotencyKeyFor(method, url, o.body, o.auth === false ? '' : token);
  }

  // timeout: 显式 0 → 不超时；未传 → 默认 15s
  const timeoutMs = (o.timeout === undefined || o.timeout === null)
    ? DEFAULT_TIMEOUT_MS
    : Math.max(0, Number(o.timeout) || 0);
  // 写操作默认不重试（重试可能有副作用 —— 即使带幂等键，也该由调用方明确决定）
  const allowRetry = (o.retry === undefined || o.retry === null) ? isRead : !!o.retry;
  const maxAttempts = allowRetry ? 2 : 1;

  const init = {
    method,
    headers,
    credentials: 'same-origin',
    body: bodyText,
  };

  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const out = await fetchJsonOnce(url, init, timeoutMs);
      const res = out.res;
      const json = out.json;

      if (!res.ok || (json && json.ok === false)) {
        const err = new ApiError((json && json.message) || '请求失败', json && json.errCode, res.status);
        // 只有「带令牌的请求」被判 401 才说明会话失效，才清 token 并回登录屏。
        // 刻意排除两类：
        //   1) 登录接口自身 401（密码错），要留给表单展示文案；
        //   2) auth:false 的匿名请求（如 /api/meta）——它本来就没带令牌，401 不能当作掉线，
        //      否则一个公开接口的权限配置变动就会把用户踢下线。
        if (res.status === 401 && path !== LOGIN_PATH && o.auth !== false && getToken()) {
          clearToken();
          goLogin();
        }
        if (isRetryable(err) && attempt < maxAttempts) { lastErr = err; continue; }
        throw err;
      }
      return json ? json.data : undefined;
    } catch (e) {
      lastErr = e;
      // 重新发一次：同 headers（同 Idempotency-Key）、同 body；这里不 sleep，重试窗口只有一次
      if (attempt < maxAttempts && isRetryable(e)) continue;
      throw e;
    }
  }
  throw lastErr || new ApiError('请求失败', 'UNKNOWN', 0);
}

// ---------- 垂直切片用到的三个薄封装 ----------
export function login(username, password) {
  return api(LOGIN_PATH, { method: 'POST', body: { username, password }, auth: false });
}

export function me() {
  return api('/api/auth/me');
}

/**
 * 当前角色可进的屏号列表（菜单门禁）。
 *
 * 【为什么从服务端取而不在前端内置一份】
 * 准入表由 shared/screen_acl.js 按 WINDOW_MATRIX 推导。前端若各存一份，
 * 窗口矩阵一改就会两边不一致 —— 菜单放行的屏后端未必放行。由服务端下发保证同源。
 *
 * 返回 { role, total, screens:[1,3,...], basis:{1:'all',...} }
 * 未登录时 api() 会抛 AUTH_REQUIRED（调用方应 try/catch 后按「无任何屏」降级）。
 */
export function myScreens() {
  return api('/api/v2/meta/my-screens');
}

export function overview() {
  return api('/api/overview');
}

// ---------- 角色 → 落地屏（骨架阶段先按 48 屏套件的角色分工映射） ----------
export const ROLE_SCREEN = {
  ADMIN: '#/s04',
  PROJECT_ADMIN: '#/s10',
  OWNER: '#/s16',
  DESIGN: '#/s23',
  SUPERVISOR: '#/s24',
  SUPPLIER: '#/s25',
  CONTRACTOR: '#/s26',
  // 【AI 角色没有专属落地页】
  // 原先映射到 #/s22（AI 智能体中心），但屏 22 的白名单是 OWNER/PROJECT_ADMIN/ADMIN，
  // AI 账号进去只会看到一张「无权限」卡 —— 比骨架态更糟，因为它看起来像出错。
  // AI 在系统里是「执行者」而不是「看板用户」：它的动作发生在报价拆分、合同拟稿这些
  // 具体业务端点里，没有一个属于它的首页。落到项目列表（#/s03）是诚实的默认值：
  // 能看到自己在哪些组任职，再自己进对应业务屏。
  AI_BUDGET: '#/s03',
  AI_DOC: '#/s03',
};

export function screenOfRole(role) {
  return ROLE_SCREEN[role] || '#/s03';
}

// 金额展示统一入口：moneyVisible=false 时后端已把金额裁成 null，前端不再做任何推算
export function fmtMoney(value, moneyVisible) {
  if (moneyVisible === false || value === null || value === undefined || value === '') return '无权查看';
  const n = Number(value);
  if (!Number.isFinite(n)) return '无权查看';
  if (Math.abs(n) >= 10000) return '¥' + (n / 10000).toFixed(1) + '万';
  return '¥' + n.toLocaleString('zh-CN');
}
