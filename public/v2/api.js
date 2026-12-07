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

/**
 * 发起一次 API 调用并返回信封里的 data。
 * @param {string} path 形如 '/api/overview'
 * @param {{method?:string, body?:object, query?:object, auth?:boolean}} [opts]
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
  if (method !== 'GET' && method !== 'HEAD') {
    headers['Idempotency-Key'] = 'v2-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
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

  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      credentials: 'same-origin',
      body: method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(o.body || {}),
    });
  } catch (e) {
    throw new ApiError('网络不可用，请检查本地服务是否在运行', 'NETWORK_UNAVAILABLE', 0);
  }

  let json = null;
  try {
    json = await res.json();
  } catch (e) {
    throw new ApiError('服务端返回异常（非 JSON）', 'BAD_RESPONSE', res.status);
  }

  if (!res.ok || json.ok === false) {
    const err = new ApiError(json.message || '请求失败', json.errCode, res.status);
    // 只有「带令牌的请求」被判 401 才说明会话失效，才清 token 并回登录屏。
    // 刻意排除两类：
    //   1) 登录接口自身 401（密码错），要留给表单展示文案；
    //   2) auth:false 的匿名请求（如 /api/meta）——它本来就没带令牌，401 不能当作掉线，
    //      否则一个公开接口的权限配置变动就会把用户踢下线。
    if (res.status === 401 && path !== LOGIN_PATH && o.auth !== false && getToken()) {
      clearToken();
      goLogin();
    }
    throw err;
  }
  return json.data;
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
