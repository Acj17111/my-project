/**
 * 48 屏 UI 套件 · v2 路由骨架 + 垂直切片（屏 01 登录 / 屏 16 业主工作台）
 * ------------------------------------------------------------
 * 路由：hash #/s01 ~ #/s48，只渲染当前屏。
 * 数据：只有屏 01（POST /api/auth/login）和屏 16（GET /api/overview）接真实接口，
 *       其余 46 屏保持骨架，业务按钮点击只弹「待接入」提示。
 * 凭据：登录成功把 token 写 localStorage['ops_token']（见 api.js），刷新后仍有效。
 * 不做：不猜权限、不自己算金额（金额是否可见一律以 moneyVisible 为准）。
 */
import {
  api, login, me, overview, getToken, setToken, clearToken,
  screenOfRole, fmtMoney,
} from './api.js';

const TOTAL = 48;

// 需要登录才能看的屏：未登录一律先回 #/s01
const AUTH_SCREENS = ['04', '16', '17', '23', '24', '46'];

// ---------- 屏索引：从 DOM 里读，避免再造一份 48 屏清单 ----------
const units = Array.prototype.slice.call(document.querySelectorAll('.unit[data-screen]'));
const byNo = {};
units.forEach(function (el) { byNo[el.getAttribute('data-screen')] = el; });

const elPrev = document.getElementById('sk-prev');
const elNext = document.getElementById('sk-next');
const elCur = document.getElementById('sk-cur');
const elTitle = document.getElementById('sk-title');
const elJump = document.getElementById('sk-jump');
const stage = document.querySelector('.sk-stage');

// ---------- 工具 ----------
const pad2 = function (n) { return (n < 10 ? '0' : '') + n; };
// 注意参数顺序：选择器在前、根节点在后（与文件内所有调用一致）
const $ = function (sel, root) { return root ? root.querySelector(sel) : null; };

function normalize(no) {
  const n = parseInt(no, 10);
  if (!Number.isFinite(n) || n < 1 || n > TOTAL) return '01';
  return pad2(n);
}

function readHash() {
  const m = /^#\/s(\d{1,2})$/.exec(window.location.hash || '');
  return m ? normalize(m[1]) : '';
}

function titleOf(el) {
  const t = el && el.querySelector('.unit-title');
  return t ? t.textContent : '';
}

// ---------- 渲染当前屏 ----------
function render(no, opts) {
  const el = byNo[no];
  if (!el) return;
  const o = opts || {};

  units.forEach(function (u) { u.hidden = u !== el; });

  if (elCur) elCur.textContent = no;
  const title = titleOf(el);
  if (elTitle) elTitle.textContent = title ? ' · ' + title : '';
  document.title = '屏 ' + no + ' / ' + TOTAL + ' · ' + (title || '48 屏路由骨架');

  const idx = parseInt(no, 10);
  if (elPrev) elPrev.disabled = idx <= 1;
  if (elNext) elNext.disabled = idx >= TOTAL;
  if (elJump && elJump.value !== no) elJump.value = no;

  Array.prototype.forEach.call(el.querySelectorAll('[data-nav]'), function (b) {
    const dir = b.getAttribute('data-nav');
    b.disabled = (dir === 'prev' && idx <= 1) || (dir === 'next' && idx >= TOTAL);
  });

  if (stage && !o.keepScroll) window.scrollTo(0, 0);

  // 进入钩子：屏级数据加载 / 登录守卫
  enter(no, el);
}

function enter(no, el) {
  if (AUTH_SCREENS.indexOf(no) >= 0 && !getToken()) {
    toast('该屏需要登录，已返回登录页');
    go('01');
    return;
  }
  if (no === '01') enterLogin(el);
  else if (no === '04') enterGroups(el);
  else if (no === '16') enterOwnerBoard(el);
  else if (no === '17') enterArchive(el);
  else if (no === '23') enterDesign(el);
  else if (no === '24') enterSupervisor(el);
  else if (no === '46') enterMatrix(el);
}

function go(no) {
  const target = '#/s' + normalize(no);
  if (window.location.hash === target) render(normalize(no), {});
  else window.location.hash = target;
}

function step(delta) {
  const cur = normalize(readHash() || '01');
  go(parseInt(cur, 10) + delta);
}

// ============================================================
// 屏 01 · 登录（POST /api/auth/login）
// ============================================================
let loginBound = false;
let loginBusy = false;
let pickedRole = '';

function enterLogin(el) {
  if (!el) return;
  if (!loginBound) bindLogin(el);
  refreshSignedCard(el);
}

function bindLogin(el) {
  loginBound = true;

  const roles = $('#s01-roles', el);
  const userInput = $('#s01-user', el);
  const passInput = $('#s01-pass', el);
  const errBox = $('#s01-err', el);
  const submit = $('#s01-submit', el);

  // 身份卡：点击/回车仅高亮（真实角色以服务端返回为准）
  if (roles) {
    roles.addEventListener('click', function (e) {
      const card = e.target.closest ? e.target.closest('.role') : null;
      if (card) pickRole(roles, card.getAttribute('data-role'));
    });
    roles.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest ? e.target.closest('.role') : null;
      if (!card) return;
      e.preventDefault();
      pickRole(roles, card.getAttribute('data-role'));
    });
  }

  if (submit) submit.addEventListener('click', function () { doLogin(el); });

  [userInput, passInput].forEach(function (inp) {
    if (!inp) return;
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); doLogin(el); }
    });
    inp.addEventListener('input', function () { showErr(errBox, ''); });
  });

  const btnSwitch = $('#s01-switch', el);
  if (btnSwitch) {
    btnSwitch.addEventListener('click', function () {
      clearToken();
      resetCtx();
      if (userInput) userInput.value = '';
      if (passInput) passInput.value = '';
      refreshSignedCard(el);
      showErr(errBox, '');
      if (userInput) userInput.focus();
    });
  }

  const btnContinue = $('#s01-continue', el);
  if (btnContinue) {
    btnContinue.addEventListener('click', function () {
      btnContinue.disabled = true;
      me().then(function (d) {
        const role = (d && d.user && d.user.role) || '';
        go(screenOfRole(role).replace('#/s', ''));
      }).catch(function (e) {
        clearToken();
        refreshSignedCard(el);
        showErr(errBox, errText(e));
      }).then(function () { btnContinue.disabled = false; });
    });
  }
}

function pickRole(roles, role) {
  pickedRole = role || '';
  Array.prototype.forEach.call(roles.querySelectorAll('.role'), function (c) {
    c.classList.toggle('on', c.getAttribute('data-role') === pickedRole);
  });
}

async function doLogin(el) {
  if (loginBusy) return;
  const userInput = $('#s01-user', el);
  const passInput = $('#s01-pass', el);
  const errBox = $('#s01-err', el);
  const submit = $('#s01-submit', el);

  const username = ((userInput && userInput.value) || '').trim();
  const password = (passInput && passInput.value) || '';

  if (!username || !password) {
    showErr(errBox, '请填写账号与口令');
    return;
  }

  loginBusy = true;
  showErr(errBox, '');
  if (submit) { submit.disabled = true; submit.textContent = '登录中…'; }

  try {
    const d = await login(username, password);
    setToken(d && d.token);
    resetCtx(); // 换账号必须丢掉上一个账号的项目组上下文
    const role = (d && d.user && d.user.role) || '';
    const name = (d && d.user && d.user.name) || username;

    // 选中的身份与实际角色不一致时如实提示；跳转目标一律以服务端角色为准
    if (pickedRole && role && pickedRole !== role) {
      toast('所选身份 ' + pickedRole + ' 与账号实际角色 ' + role + ' 不一致，已按实际角色进入');
    } else {
      toast('登录成功：' + name);
    }
    if (passInput) passInput.value = '';
    go(screenOfRole(role).replace('#/s', ''));
  } catch (e) {
    showErr(errBox, errText(e));
  } finally {
    loginBusy = false;
    if (submit) { submit.disabled = false; submit.textContent = '登录进入平台'; }
  }
}

// 已登录态卡片：有 token 时拉 /api/auth/me 显示当前账号
function refreshSignedCard(el) {
  const card = $('#s01-signed', el);
  const nameEl = $('#s01-signed-name', el);
  const roleEl = $('#s01-signed-role', el);
  if (!card) return;

  if (!getToken()) { card.hidden = true; return; }

  me().then(function (d) {
    const u = (d && d.user) || {};
    if (nameEl) nameEl.textContent = u.name || u.username || '—';
    if (roleEl) roleEl.textContent = u.role || '—';
    card.hidden = false;
  }).catch(function () {
    // token 失效（401 已由 api.js 清理）或网络异常：回到未登录态，不打扰用户
    card.hidden = true;
  });
}

function errText(e) {
  const code = e && e.code;
  if (code === 'INVALID_CREDENTIALS') return '用户名或密码错误';
  if (code === 'CERTIFICATION_REQUIRED') return '账号待管理员审核，暂不能进入平台';
  if (code === 'ACCOUNT_DISABLED') return '账号已停用或驳回，请联系管理员';
  if (code === 'NETWORK_UNAVAILABLE') return '网络不可用，请确认本地服务已启动';
  if (code === 'AUTH_REQUIRED') return '登录已过期，请重新登录';
  return (e && e.message) || '请求失败，请稍后重试';
}

function showErr(box, msg) {
  if (!box) return;
  if (!msg) { box.hidden = true; box.textContent = ''; return; }
  box.textContent = msg;
  box.hidden = false;
}

// ============================================================
// 屏 16 · 业主工作台（GET /api/overview）
// ============================================================
let s16Seq = 0;
let s16Bound = false;

function enterOwnerBoard(el) {
  if (!el) return;
  if (!s16Bound) {
    s16Bound = true;
    const reload = $('#s16-reload', el);
    if (reload) reload.addEventListener('click', function () { loadBoard(el); });
  }
  loadBoard(el);
}

async function loadBoard(el) {
  const seq = ++s16Seq;
  const errBox = $('#s16-err', el);
  setLoading(el);

  try {
    const d = await overview();
    if (seq !== s16Seq) return; // 期间已切屏，丢弃过期响应
    fillBoard(el, d);
    showErr(errBox, '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · /api/overview';
  } catch (e) {
    if (seq !== s16Seq) return;
    if (e && e.status === 401) return; // api.js 已清 token 并跳回 #/s01
    if (errBox) showErr(errBox, '加载失败：' + errText(e));
    paint(el, 'progress', '失败');
    paint(el, 'spent', '失败');
    paint(el, 'pending', '失败');
    const rows = $('[data-ov-rows="changes"]', el);
    if (rows) {
      rows.innerHTML = '<div class="sk-row"><span class="rk"><span class="ph-load">加载失败</span></span>'
        + '<span class="rv"><span class="ph-load">点「刷新数据」重试</span></span></div>';
    }
  }
}

function setLoading(el) {
  ['progress', 'spent', 'pending', 'materials', 'active'].forEach(function (k) {
    paint(el, k, '加载中…', true);
  });
  const cnt = $('[data-ov="change-count"]', el);
  if (cnt) cnt.innerHTML = '<span class="ph-load">加载中…</span>';
  const rows = $('[data-ov-rows="changes"]', el);
  if (rows) {
    rows.innerHTML = '<div class="sk-row"><span class="rk"><span class="ph-load">加载中…</span></span>'
      + '<span class="rv"><span class="ph-load">—</span></span></div>';
  }
  const errBox = $('#s16-err', el);
  if (errBox) showErr(errBox, '');
}

// 写入一个 data-ov 目标；加载态用轻量灰字，正式数据用数字样式
function paint(el, key, text, loading) {
  const box = $('[data-ov="' + key + '"]', el);
  if (!box) return;
  const t = String(text === null || text === undefined || text === '' ? '—' : text);
  box.innerHTML = loading
    ? '<span class="ph-load">' + esc(t) + '</span>'
    : '<span class="num">' + esc(t) + '</span>';
}

function fillBoard(el, d) {
  const kpi = (d && d.kpi) || {};
  const moneyVisible = d ? d.moneyVisible !== false : true;
  const nil = function (v) { return v === null || v === undefined; };

  paint(el, 'progress', nil(kpi.progressPercent) ? '—' : kpi.progressPercent + '%');
  // 金额一律走 moneyVisible：false 时后端已把 spent 裁成 null，前端不推算
  paint(el, 'spent', fmtMoney(kpi.spent, moneyVisible));
  paint(el, 'pending', nil(kpi.pendingChanges) ? '—' : kpi.pendingChanges + ' 项');

  // AI 反馈模型尚未落地（见 48 屏对照表 屏 16 缺口），此处用可用计数占位，卡片标题已标「无模型·占位」
  paint(el, 'materials', nil(kpi.materials) ? '—' : kpi.materials + ' 条');
  paint(el, 'active', nil(kpi.active) ? '—' : kpi.active + ' 条');

  const changes = Array.isArray(d && d.changeImpact) ? d.changeImpact : [];
  const cnt = $('[data-ov="change-count"]', el);
  if (cnt) {
    cnt.innerHTML = '<span class="tag ' + (changes.length ? 'blue' : 'line') + '">' + changes.length + ' 项</span>';
  }

  const rows = $('[data-ov-rows="changes"]', el);
  if (!rows) return;
  if (!changes.length) {
    rows.innerHTML = '<div class="sk-row"><span class="rk">暂无在办变更</span><span class="rv">—</span></div>';
    return;
  }
  rows.innerHTML = changes.map(function (c) {
    const amount = fmtMoney(c.amount, moneyVisible);
    const n = Number(c.days) || 0;
    const days = n === 0 ? '工期不变' : (n > 0 ? '+' : '') + n + ' 天';
    return '<div class="sk-row"><span class="rk">' + esc(c.label || '未命名变更') + '</span>'
      + '<span class="rv">' + esc(amount) + ' · ' + esc(days) + '</span></div>';
  }).join('');
}

function esc(v) {
  return String(v === null || v === undefined ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ============================================================
// 屏 46 · 角色权限矩阵（GET /api/v2/meta/permission-matrix）
// ------------------------------------------------------------
// 契约：{ roles[], windows[], resources[], cols[], matrix{ roleKey: { colKey: 'w'|'r'|null } } }
// 表头列名从 windows/resources 的 label 派生（简称 + title 全称 + 表下图例），角色名取 roles[].label。
// 端点未就绪时不做任何伪装：直接进「加载失败」态，等真实端点回来再渲染。
// ============================================================
const COL_SHORT = {
  eng_budget: '工程',
  mat_budget: '材料',
  labor_budget: '劳务',
  drawings: '图纸',
  build_log: '日志',
};

let s46Seq = 0;
let s46Bound = false;

function enterMatrix(el) {
  if (!el) return;
  if (!s46Bound) {
    s46Bound = true;
    const reload = $('#s46-reload', el);
    if (reload) reload.addEventListener('click', function () { loadMatrix(el); });
  }
  loadMatrix(el);
}

async function loadMatrix(el) {
  const seq = ++s46Seq;
  const errBox = $('#s46-err', el);
  matrixLoading(el);

  try {
    const d = await api('/api/v2/meta/permission-matrix');
    if (seq !== s46Seq) return; // 已切屏，丢弃过期响应
    renderMatrix(el, d || {});
    showErr(errBox, '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · permission-matrix';
  } catch (e) {
    if (seq !== s46Seq) return;
    if (e && e.status === 401) return; // api.js 已清 token 并回 #/s01
    if (errBox) showErr(errBox, '加载失败：' + errText(e));
    matrixFail(el);
  }
}

function matrixLoading(el) {
  const head = $('[data-ov="mx-head"]', el);
  if (head) head.innerHTML = '<span class="ph-load">加载中…</span>';
  const body = $('[data-ov-rows="matrix"]', el);
  if (body) body.innerHTML = '<tr><td class="mx-empty" colspan="6"><span class="ph-load">加载中…</span></td></tr>';
  const legend = $('[data-ov="mx-legend"]', el);
  if (legend) legend.innerHTML = '<span class="ph-load">加载中…</span>';
  const seatsHead = $('[data-ov="seats-head"]', el);
  if (seatsHead) seatsHead.innerHTML = '<span class="ph-load">加载中…</span>';
  const seats = $('[data-ov-rows="seats"]', el);
  if (seats) seats.innerHTML = '<div class="sk-row"><span class="rk"><span class="ph-load">加载中…</span></span><span class="rv"><span class="ph-load">—</span></span></div>';
  showErr($('#s46-err', el), '');
}

function matrixFail(el) {
  const head = $('[data-ov="mx-head"]', el);
  if (head) head.innerHTML = '<span class="tag red">加载失败</span>';
  const body = $('[data-ov-rows="matrix"]', el);
  if (body) {
    body.innerHTML = '<tr><td class="mx-empty" colspan="6"><span class="ph-load">'
      + '矩阵加载失败：/api/v2/meta/permission-matrix 未就绪或网络异常，点下方「刷新数据」重试</span></td></tr>';
  }
  const legend = $('[data-ov="mx-legend"]', el);
  if (legend) legend.innerHTML = '<span class="ph-load">—</span>';
  const seatsHead = $('[data-ov="seats-head"]', el);
  if (seatsHead) seatsHead.innerHTML = '<span class="tag line">—</span>';
  const seats = $('[data-ov-rows="seats"]', el);
  if (seats) seats.innerHTML = '<div class="sk-row"><span class="rk"><span class="ph-load">席位构成加载失败</span></span><span class="rv"><span class="ph-load">—</span></span></div>';
}

// 'w' → 写 / 'r' → 读 / 其余 → 不可见
function mxCell(v) {
  if (v === 'w') return '<td class="mx-w">写</td>';
  if (v === 'r') return '<td class="mx-r">读</td>';
  return '<td class="mx-n">—</td>';
}

function renderMatrix(el, d) {
  const roles = Array.isArray(d.roles) ? d.roles : [];
  const cols = Array.isArray(d.cols) ? d.cols : [];
  const wins = Array.isArray(d.windows) ? d.windows : [];
  const res = Array.isArray(d.resources) ? d.resources : [];
  const matrix = d.matrix || {};

  // 列 key → label（windows 与 resources 合并索引）
  const labelOf = {};
  wins.concat(res).forEach(function (w) {
    if (w && w.key) labelOf[w.key] = w.label || w.key;
  });
  const shortOf = function (key) {
    return COL_SHORT[key] || String(labelOf[key] || key).replace(/窗口|库$/g, '').slice(0, 2);
  };

  // 表头
  const thead = $('#s46-matrix thead', el);
  if (thead) {
    thead.innerHTML = '<tr><th class="corner">角色 \\ 窗口</th>' + cols.map(function (c) {
      return '<th title="' + esc(labelOf[c] || c) + '">' + esc(shortOf(c)) + '</th>';
    }).join('') + '</tr>';
  }

  // 40 格
  const body = $('[data-ov-rows="matrix"]', el);
  if (body) {
    if (!roles.length || !cols.length) {
      body.innerHTML = '<tr><td class="mx-empty" colspan="' + (cols.length + 1) + '"><span class="ph-load">端点返回空矩阵</span></td></tr>';
    } else {
      body.innerHTML = roles.map(function (r) {
        const row = matrix[r.key] || {};
        return '<tr><td>' + esc(r.label || r.key) + '</td>' + cols.map(function (c) {
          return mxCell(row[c]);
        }).join('') + '</tr>';
      }).join('');
    }
  }

  const head = $('[data-ov="mx-head"]', el);
  if (head) head.innerHTML = '<span class="tag blue">' + roles.length + ' 类角色 × ' + cols.length + ' 列</span>';

  // 图例：简称 → 全称 + 三态含义（每项独立 inline-block，避免「图纸」被折行拆开）
  const legend = $('[data-ov="mx-legend"]', el);
  if (legend) {
    legend.innerHTML = cols.map(function (c) {
      return '<span class="mx-lg">' + esc(shortOf(c) + ' = ' + (labelOf[c] || c)) + '</span>';
    }).join('·')
      + '<span class="mx-lg mx-sep">｜</span>'
      + '<span class="mx-lg"><b>写</b>=可写</span>'
      + '<span class="mx-lg"><b>读</b>=只读</span>'
      + '<span class="mx-lg">—=不可见</span>';
  }

  // 席位构成（只有 windows 有 seats；resources 无席位概念，不参与）
  const seatsHead = $('[data-ov="seats-head"]', el);
  if (seatsHead) seatsHead.innerHTML = '<span class="tag line">' + wins.length + ' 个预算窗口</span>';
  const seats = $('[data-ov-rows="seats"]', el);
  if (seats) {
    seats.innerHTML = wins.length
      ? wins.map(function (w) {
        const n = Array.isArray(w.seats) ? w.seats.length : 0;
        const names = Array.isArray(w.seats) ? w.seats.map(function (k) { return shortOf(k); }).join(' / ') : '';
        return '<div class="sk-row"><span class="rk">' + esc(w.label || w.key) + '</span>'
          + '<span class="rv" title="' + esc(names) + '">' + n + ' 席</span></div>';
      }).join('')
      : '<div class="sk-row"><span class="rk">无预算窗口数据</span><span class="rv">—</span></div>';
  }
}

// ============================================================
// 共享：当前项目组上下文（第 3 批：屏 04/17/23/24）
// ------------------------------------------------------------
// 来源：/api/auth/me 的 groupIds[0]（管理员没有 groupIds 时退回 /api/groups 第一条）
// 需要两套 id：项目组编号（PG-xxx，archives 用）与旧项目 id（prj-xxx，changes/progress 用）。
// 两者不可混用：把 PG-xxx 传给 changes 会返回 0 条（后端按 projects.id 过滤）。
// ============================================================
let CTX = null;
let CTX_PENDING = null;

function resetCtx() {
  CTX = null;
  CTX_PENDING = null;
}

async function getCtx() {
  if (CTX) return CTX;
  if (CTX_PENDING) return CTX_PENDING;
  CTX_PENDING = (async function () {
    const me = await api('/api/auth/me');
    const ids = Array.isArray(me && me.groupIds) ? me.groupIds.slice() : [];
    let code = ids[0] || '';
    if (!code) {
      // 管理员通常没有 groupIds：取可见组的第一条
      const g1 = await api('/api/groups', { query: { page: 1, size: 1 } });
      code = (g1 && g1.items && g1.items[0] && g1.items[0].code) || '';
    }
    let g = {};
    if (code) {
      const gl = await api('/api/groups', { query: { projectId: code } });
      g = (gl && gl.items && gl.items[0]) || {};
    }
    CTX = {
      code: code,
      name: g.name || '',
      region: g.region || '',
      status: g.status || '',
      statusLabel: g.statusLabel || '',
      memberCount: g.memberCount,
      legacyProjectId: g.legacyProjectId || '',
      role: (me && me.user && me.user.role) || '',
      groupIds: ids,
    };
    return CTX;
  })();
  try {
    return await CTX_PENDING;
  } finally {
    CTX_PENDING = null;
  }
}

// ---------- 格式化 ----------
function fmtDate(v) {
  const s = String(v || '');
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : '—';
}

function fmtNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString('zh-CN') : '—';
}

function fmtMoney2(v) {
  const n = Number(v);
  return Number.isFinite(n) ? '¥' + n.toLocaleString('zh-CN') : '—';
}

// 档案状态枚举 → 中文（未知值原样显示，便于暴露新枚举）
const ARCHIVE_STATUS_LABEL = {
  ARCHIVED: '已归档', ACTIVE: '生效中', DRAFT: '草稿', PENDING: '待审', SEALED: '已封存',
};

function arcState(a) {
  if (!a) return '—';
  if (a.sealed) return '已封存';
  const s = String(a.status || '');
  return ARCHIVE_STATUS_LABEL[s] || (s || '—');
}

function emptyRow(text) {
  return '<div class="sk-row"><span class="rk"><span class="ph-load">' + esc(text) + '</span></span><span class="rv">—</span></div>';
}

function failRows(text) {
  return '<div class="sk-row"><span class="rk"><span class="ph-load">' + esc(text) + '</span></span>'
    + '<span class="rv"><span class="ph-load">点「刷新数据」重试</span></span></div>';
}

// ============================================================
// 屏 04 · 项目组总览（GET /api/groups/stats + GET /api/groups）
// ============================================================
let s04Seq = 0;
let s04Bound = false;
let s04Data = null;
let s04Filter = ''; // '' = 全部，其余为 status 原始值（不是中文名）

function enterGroups(el) {
  if (!el) return;
  if (!s04Bound) {
    s04Bound = true;
    const reload = $('#s04-reload', el);
    if (reload) reload.addEventListener('click', function () { loadGroups(el); });
    const chips = $('[data-ov-rows="chips"]', el);
    if (chips) {
      chips.addEventListener('click', function (e) {
        const c = e.target.closest ? e.target.closest('[data-status]') : null;
        if (!c) return;
        s04Filter = c.getAttribute('data-status') || '';
        renderChips(el);
        renderGroupRows(el);
      });
    }
  }
  loadGroups(el);
}

async function loadGroups(el) {
  const seq = ++s04Seq;
  const errBox = $('#s04-err', el);
  s04Loading(el);

  try {
    const res = await Promise.all([
      api('/api/groups/stats'),
      api('/api/groups', { query: { page: 1, size: 100 } }),
    ]);
    if (seq !== s04Seq) return;
    const stats = res[0] || {};
    const list = res[1] || {};
    s04Data = {
      stats: stats,
      items: Array.isArray(list.items) ? list.items : [],
      total: Number(list.total) || 0,
    };
    renderS04(el);
    showErr(errBox, '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · /api/groups';
  } catch (e) {
    if (seq !== s04Seq) return;
    if (e && e.status === 401) return;
    if (errBox) showErr(errBox, '加载失败：' + errText(e));
    s04Fail(el);
  }
}

function s04Loading(el) {
  const kpi = $('[data-ov-rows="kpi"]', el);
  if (kpi) kpi.innerHTML = '<div class="cell"><span class="k"><span class="ph-load">加载中…</span></span><span class="v"><span class="ph-load">—</span></span></div>';
  const chips = $('[data-ov-rows="chips"]', el);
  if (chips) chips.innerHTML = '<span class="tag line"><span class="ph-load">加载中…</span></span>';
  const head = $('[data-ov="gp-head"]', el);
  if (head) head.innerHTML = '<span class="ph-load">加载中…</span>';
  const rows = $('[data-ov-rows="groups"]', el);
  if (rows) rows.innerHTML = emptyRow('加载中…');
  showErr($('#s04-err', el), '');
}

function s04Fail(el) {
  const kpi = $('[data-ov-rows="kpi"]', el);
  if (kpi) kpi.innerHTML = '<div class="cell"><span class="k">项目组</span><span class="v">失败</span></div>';
  const chips = $('[data-ov-rows="chips"]', el);
  if (chips) chips.innerHTML = '<span class="tag line">—</span>';
  const head = $('[data-ov="gp-head"]', el);
  if (head) head.innerHTML = '<span class="tag red">加载失败</span>';
  const rows = $('[data-ov-rows="groups"]', el);
  if (rows) rows.innerHTML = failRows('项目组加载失败');
}

// 状态原始值 → 中文名：优先用列表里带的 statusLabel，避免硬编码
function statusLabelOf(code) {
  const items = (s04Data && s04Data.items) || [];
  const hit = items.filter(function (g) { return g.status === code; })[0];
  return (hit && hit.statusLabel) || code || '未知';
}

function renderS04(el) {
  const stats = (s04Data && s04Data.stats) || {};
  const byStatus = stats.byStatus || {};
  const total = Number(stats.total) || (s04Data && s04Data.total) || 0;

  // KPI：总数 + 各真实状态（不硬编码「运行中/待立项」这类套件口径）
  const kpi = $('[data-ov-rows="kpi"]', el);
  if (kpi) {
    let html = '<div class="cell"><span class="k">项目组总数</span><span class="v"><span class="num">' + total + '</span></span></div>';
    Object.keys(byStatus).forEach(function (code) {
      html += '<div class="cell"><span class="k">' + esc(statusLabelOf(code)) + '</span>'
        + '<span class="v"><span class="num">' + Number(byStatus[code]) + '</span></span></div>';
    });
    if (typeof stats.myGroups === 'number') {
      html += '<div class="cell"><span class="k">我的可见组</span><span class="v"><span class="num">' + stats.myGroups + '</span></span></div>';
    }
    kpi.innerHTML = html;
  }

  renderChips(el);
  renderGroupRows(el);

  const head = $('[data-ov="gp-head"]', el);
  if (head) head.innerHTML = '<span class="tag blue">' + total + ' 个</span>';
}

function renderChips(el) {
  const chips = $('[data-ov-rows="chips"]', el);
  if (!chips) return;
  const byStatus = (s04Data && s04Data.stats && s04Data.stats.byStatus) || {};
  let html = '<span class="tag ' + (s04Filter === '' ? 'blue' : 'line') + '" data-status="">全部</span>';
  Object.keys(byStatus).forEach(function (code) {
    html += '<span class="tag ' + (s04Filter === code ? 'blue' : 'line') + '" data-status="' + esc(code) + '">'
      + esc(statusLabelOf(code)) + ' ' + Number(byStatus[code]) + '</span>';
  });
  chips.innerHTML = html;
}

function renderGroupRows(el) {
  const rows = $('[data-ov-rows="groups"]', el);
  if (!rows) return;
  const all = (s04Data && s04Data.items) || [];
  const filtered = s04Filter ? all.filter(function (g) { return g.status === s04Filter; }) : all;
  if (!filtered.length) {
    rows.innerHTML = emptyRow(all.length ? '该状态下暂无项目组' : '暂无项目组');
    return;
  }
  const MAX = 10;
  const shown = filtered.slice(0, MAX);
  rows.innerHTML = shown.map(function (g) {
    const seat = (g.memberCount === null || g.memberCount === undefined) ? '席位—' : g.memberCount + ' 席';
    return '<div class="sk-row"><span class="rk">' + esc(g.code || '—')
      + (g.region ? ' · ' + esc(g.region) : '') + '</span>'
      + '<span class="rv">' + esc(g.statusLabel || g.status || '—') + ' · ' + esc(seat) + '</span></div>';
  }).join('') + (filtered.length > MAX
    ? '<div class="sk-row"><span class="rk"><span class="ph-load">共 ' + filtered.length + ' 个，显示前 ' + MAX + ' 个</span></span><span class="rv">—</span></div>'
    : '');
}

// ============================================================
// 屏 17 · 项目资料 · 版本锁定（GET /api/archives?projectId&type=drawings）
// ============================================================
let s17Seq = 0;
let s17Bound = false;

function enterArchive(el) {
  if (!el) return;
  if (!s17Bound) {
    s17Bound = true;
    const r = $('#s17-reload', el);
    if (r) r.addEventListener('click', function () { loadArchive(el); });
  }
  loadArchive(el);
}

async function loadArchive(el) {
  const seq = ++s17Seq;
  const errBox = $('#s17-err', el);
  s17Loading(el);

  try {
    const ctx = await getCtx();
    if (!ctx.code) throw new Error('当前账号没有可见项目组');
    const res = await Promise.all([
      api('/api/archives', { query: { projectId: ctx.code, type: 'drawings' } }),
      api('/api/archives', { query: { projectId: ctx.code } }),
    ]);
    if (seq !== s17Seq) return;
    renderArchive(el, ctx, res[0] || {}, res[1] || {});
    showErr(errBox, '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + ctx.code;
  } catch (e) {
    if (seq !== s17Seq) return;
    if (e && e.status === 401) return;
    if (errBox) showErr(errBox, '加载失败：' + (e && e.message ? e.message : errText(e)));
    s17Fail(el);
  }
}

function s17Loading(el) {
  ['dw-version', 'dw-lock', 'dw-time'].forEach(function (k) { paint(el, k, '加载中…', true); });
  paint(el, 'coverage', '—', true);
  paint(el, 'gap', '—', true);
  const head = $('[data-ov="dw-head"]', el);
  if (head) head.innerHTML = '<span class="ph-load">加载中…</span>';
  const arcHead = $('[data-ov="arc-head"]', el);
  if (arcHead) arcHead.innerHTML = '<span class="ph-load">加载中…</span>';
  const rows = $('[data-ov-rows="archives"]', el);
  if (rows) rows.innerHTML = emptyRow('加载中…');
  showErr($('#s17-err', el), '');
}

function s17Fail(el) {
  ['dw-version', 'dw-lock', 'dw-time', 'coverage', 'gap'].forEach(function (k) { paint(el, k, '失败'); });
  const head = $('[data-ov="dw-head"]', el);
  if (head) head.innerHTML = '<span class="tag red">加载失败</span>';
  const arcHead = $('[data-ov="arc-head"]', el);
  if (arcHead) arcHead.innerHTML = '<span class="tag line">—</span>';
  const rows = $('[data-ov-rows="archives"]', el);
  if (rows) rows.innerHTML = failRows('档案加载失败');
}

function renderArchive(el, ctx, dw, all) {
  const drawings = Array.isArray(dw.items) ? dw.items : [];
  const allItems = Array.isArray(all.items) ? all.items : [];
  const allowed = Array.isArray(all.allowedTypes) ? all.allowedTypes : [];

  const head = $('[data-ov="dw-head"]', el);
  if (head) head.innerHTML = '<span class="tag blue">' + (Number(dw.total) || drawings.length) + ' 条图纸</span>';

  const cur = drawings[0];
  paint(el, 'dw-version', cur && cur.version ? cur.version : '暂无');
  paint(el, 'dw-lock', cur ? (cur.sealed ? '已封存' : '未封存') : '—');
  paint(el, 'dw-time', cur ? fmtDate(cur.updatedAt || cur.createdAt) : '—');

  // 齐备度：已有类型数 / 当前角色可见类型数（分母来自接口，不写死 7 或 12）
  const presentTypes = {};
  allItems.forEach(function (a) { if (a && a.type) presentTypes[a.type] = 1; });
  const have = Object.keys(presentTypes).length;
  const need = allowed.length || 0;
  paint(el, 'coverage', need ? have + '/' + need : String(have));
  paint(el, 'gap', need ? String(Math.max(0, need - have)) + ' 类' : '—');

  const arcHead = $('[data-ov="arc-head"]', el);
  if (arcHead) arcHead.innerHTML = '<span class="tag line">' + (Number(all.total) || allItems.length) + ' 类档案 · ' + esc(ctx.code) + '</span>';

  const rows = $('[data-ov-rows="archives"]', el);
  if (rows) {
    if (!allItems.length) {
      rows.innerHTML = emptyRow('该组暂无档案');
    } else {
      rows.innerHTML = allItems.slice(0, 9).map(function (a) {
        const state = arcState(a);
        return '<div class="sk-row"><span class="rk">' + esc(a.typeLabel || a.type || '—') + '</span>'
          + '<span class="rv">' + esc(a.version || '—') + ' · ' + esc(state) + '</span></div>';
      }).join('');
    }
  }
}

// ============================================================
// 屏 23 · 设计工作台（archives drawings + changes + progress）
// ============================================================
let s23Seq = 0;
let s23Bound = false;

function enterDesign(el) {
  if (!el) return;
  if (!s23Bound) {
    s23Bound = true;
    const r = $('#s23-reload', el);
    if (r) r.addEventListener('click', function () { loadDesign(el); });
  }
  loadDesign(el);
}

async function loadDesign(el) {
  const seq = ++s23Seq;
  const errBox = $('#s23-err', el);
  s23Loading(el);

  try {
    const ctx = await getCtx();
    if (!ctx.code) throw new Error('当前账号没有可见项目组');
    const legacy = ctx.legacyProjectId;
    // changes / progress 用的是旧项目 id（prj-xxx），缺它就明确空态，不拿全量数据顶替
    const res = await Promise.all([
      api('/api/archives', { query: { projectId: ctx.code, type: 'drawings' } }),
      legacy ? api('/api/changes', { query: { projectId: legacy } }) : Promise.resolve(null),
      legacy ? api('/api/progress', { query: { projectId: legacy } }) : Promise.resolve(null),
    ]);
    if (seq !== s23Seq) return;
    renderDesign(el, ctx, res[0] || {}, res[1], res[2]);
    showErr(errBox, '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + ctx.code;
  } catch (e) {
    if (seq !== s23Seq) return;
    if (e && e.status === 401) return;
    if (errBox) showErr(errBox, '加载失败：' + (e && e.message ? e.message : errText(e)));
    s23Fail(el);
  }
}

function s23Loading(el) {
  ['k-drawings', 'k-changes', 'k-progress', 'dr-version', 'dr-lock'].forEach(function (k) { paint(el, k, '加载中…', true); });
  ['dr-head', 'ch-head'].forEach(function (k) {
    const b = $('[data-ov="' + k + '"]', el);
    if (b) b.innerHTML = '<span class="ph-load">加载中…</span>';
  });
  const rows = $('[data-ov-rows="changes"]', el);
  if (rows) rows.innerHTML = emptyRow('加载中…');
  showErr($('#s23-err', el), '');
}

function s23Fail(el) {
  ['k-drawings', 'k-changes', 'k-progress', 'dr-version', 'dr-lock'].forEach(function (k) { paint(el, k, '失败'); });
  const rows = $('[data-ov-rows="changes"]', el);
  if (rows) rows.innerHTML = failRows('设计数据加载失败');
}

function renderDesign(el, ctx, dw, ch, pr) {
  const drawings = Array.isArray(dw.items) ? dw.items : [];
  paint(el, 'k-drawings', String(Number(dw.total) || drawings.length));
  paint(el, 'k-changes', ch ? String(Number(ch.total) || (ch.items || []).length) : '—');
  paint(el, 'k-progress', pr ? String(Number(pr.total) || (pr.items || []).length) : '—');

  const drHead = $('[data-ov="dr-head"]', el);
  if (drHead) drHead.innerHTML = '<span class="tag blue">' + esc(ctx.code) + '</span>';
  const cur = drawings[0];
  paint(el, 'dr-version', cur ? (cur.version || '—') : '暂无');
  paint(el, 'dr-lock', cur ? (cur.sealed ? '已封存' : '未封存') : '—');

  const chHead = $('[data-ov="ch-head"]', el);
  const changes = (ch && Array.isArray(ch.items)) ? ch.items : [];
  if (chHead) {
    chHead.innerHTML = !ch
      ? '<span class="tag amber">无旧项目 id</span>'
      : '<span class="tag ' + (changes.length ? 'blue' : 'line') + '">' + changes.length + ' 条</span>';
  }

  const rows = $('[data-ov-rows="changes"]', el);
  if (!rows) return;
  if (!ch) {
    rows.innerHTML = emptyRow('该项目组未关联旧项目 id，无法查询变更');
    return;
  }
  if (!changes.length) {
    rows.innerHTML = emptyRow('暂无设计变更');
    return;
  }
  rows.innerHTML = changes.slice(0, 6).map(function (c) {
    const amt = (c.deltaAmount === null || c.deltaAmount === undefined) ? '' : ' · ' + fmtMoney2(c.deltaAmount);
    const day = Number(c.deltaDays) || 0;
    const days = day === 0 ? '' : ' · ' + (day > 0 ? '+' : '') + day + ' 天';
    return '<div class="sk-row"><span class="rk">' + esc(c.title || '未命名变更') + '</span>'
      + '<span class="rv">' + esc(c.status || '—') + esc(amt) + esc(days) + '</span></div>';
  }).join('');
}

// ============================================================
// 屏 24 · 监理验收工作台（progress + archives documents）
// ============================================================
const PROGRESS_STATUS_LABEL = {
  DONE: '已完成', DOING: '进行中', TODO: '待开始', DELAYED: '滞后', BLOCKED: '受阻',
};

let s24Seq = 0;
let s24Bound = false;

function enterSupervisor(el) {
  if (!el) return;
  if (!s24Bound) {
    s24Bound = true;
    const r = $('#s24-reload', el);
    if (r) r.addEventListener('click', function () { loadSupervisor(el); });
  }
  loadSupervisor(el);
}

async function loadSupervisor(el) {
  const seq = ++s24Seq;
  const errBox = $('#s24-err', el);
  s24Loading(el);

  try {
    const ctx = await getCtx();
    if (!ctx.code) throw new Error('当前账号没有可见项目组');
    const legacy = ctx.legacyProjectId;
    const res = await Promise.all([
      legacy ? api('/api/progress', { query: { projectId: legacy } }) : Promise.resolve(null),
      api('/api/archives', { query: { projectId: ctx.code, type: 'documents' } }),
    ]);
    if (seq !== s24Seq) return;
    renderSupervisor(el, ctx, res[0], res[1] || {});
    showErr(errBox, '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + ctx.code;
  } catch (e) {
    if (seq !== s24Seq) return;
    if (e && e.status === 401) return;
    if (errBox) showErr(errBox, '加载失败：' + (e && e.message ? e.message : errText(e)));
    s24Fail(el);
  }
}

function s24Loading(el) {
  ['nd-head', 'ev-head'].forEach(function (k) {
    const b = $('[data-ov="' + k + '"]', el);
    if (b) b.innerHTML = '<span class="ph-load">加载中…</span>';
  });
  const n = $('[data-ov-rows="nodes"]', el);
  if (n) n.innerHTML = emptyRow('加载中…');
  const e2 = $('[data-ov-rows="evidence"]', el);
  if (e2) e2.innerHTML = emptyRow('加载中…');
  showErr($('#s24-err', el), '');
}

function s24Fail(el) {
  ['nd-head', 'ev-head'].forEach(function (k) {
    const b = $('[data-ov="' + k + '"]', el);
    if (b) b.innerHTML = '<span class="tag red">加载失败</span>';
  });
  const n = $('[data-ov-rows="nodes"]', el);
  if (n) n.innerHTML = failRows('验收节点加载失败');
  const e2 = $('[data-ov-rows="evidence"]', el);
  if (e2) e2.innerHTML = failRows('影像留证加载失败');
}

function renderSupervisor(el, ctx, pr, docs) {
  const nodes = (pr && Array.isArray(pr.items)) ? pr.items : [];
  const ndHead = $('[data-ov="nd-head"]', el);
  if (ndHead) {
    ndHead.innerHTML = !pr
      ? '<span class="tag amber">无旧项目 id</span>'
      : '<span class="tag ' + (nodes.length ? 'blue' : 'line') + '">' + nodes.length + ' 个节点</span>';
  }

  const nodeRows = $('[data-ov-rows="nodes"]', el);
  if (nodeRows) {
    if (!pr) nodeRows.innerHTML = emptyRow('该项目组未关联旧项目 id，无法查询进度');
    else if (!nodes.length) nodeRows.innerHTML = emptyRow('暂无验收节点');
    else {
      nodeRows.innerHTML = nodes.slice(0, 6).map(function (n) {
        const pct = (n.percent === null || n.percent === undefined) ? '—' : n.percent + '%';
        const label = PROGRESS_STATUS_LABEL[n.status] || n.status || '—';
        return '<div class="sk-row"><span class="rk">' + esc(n.node || '未命名节点') + '</span>'
          + '<span class="rv">' + esc(pct) + ' · ' + esc(label) + '</span></div>';
      }).join('');
    }
  }

  const items = Array.isArray(docs.items) ? docs.items : [];
  const evHead = $('[data-ov="ev-head"]', el);
  if (evHead) evHead.innerHTML = '<span class="tag ' + (items.length ? 'blue' : 'line') + '">'
    + (Number(docs.total) || items.length) + ' 份文档档案</span>';

  const evRows = $('[data-ov-rows="evidence"]', el);
  if (evRows) {
    let html = items.slice(0, 4).map(function (a) {
      return '<div class="sk-row"><span class="rk">' + esc(a.typeLabel || a.type || '—') + '</span>'
        + '<span class="rv">' + esc(a.version || '—') + ' · ' + esc(arcState(a)) + '</span></div>';
    }).join('');
    // 照片类留证来自 dailyArchives（当前 0 条），接口未接入本屏 → 明确空态，不用文档档案冒充
    html += '<div class="sk-row"><span class="rk">现场照片</span><span class="rv"><span class="ph-load">暂无（未接入）</span></span></div>';
    evRows.innerHTML = html;
  }
}

// ============================================================
// 工具条 / 键盘 / 骨架按钮
// ============================================================
if (elPrev) elPrev.addEventListener('click', function () { step(-1); });
if (elNext) elNext.addEventListener('click', function () { step(1); });

if (elJump) {
  units.forEach(function (el) {
    const no = el.getAttribute('data-screen');
    const opt = document.createElement('option');
    opt.value = no;
    opt.textContent = no + ' · ' + titleOf(el);
    elJump.appendChild(opt);
  });
  elJump.addEventListener('change', function () {
    if (elJump.value) go(elJump.value);
    elJump.blur();
  });
}

document.addEventListener('keydown', function (e) {
  const t = e.target;
  const tag = t && t.tagName ? t.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'select' || tag === 'textarea' || (t && t.isContentEditable)) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;

  if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
  else if (e.key === 'Home') { e.preventDefault(); go(1); }
  else if (e.key === 'End') { e.preventDefault(); go(TOTAL); }
});

document.addEventListener('click', function (e) {
  const nav = e.target && e.target.closest ? e.target.closest('[data-nav]') : null;
  if (nav) { step(nav.getAttribute('data-nav') === 'next' ? 1 : -1); return; }

  // 未接数据的业务按钮：不发请求，只说明本屏要接哪些接口
  const stub = e.target && e.target.closest ? e.target.closest('[data-stub]') : null;
  if (stub) {
    const sec = stub.closest('.unit[data-screen]');
    const api = sec ? sec.getAttribute('data-api') : '';
    toast('骨架阶段不接数据：本屏待接入 ' + (api || '—'));
  }
});

// ---------- 轻提示 ----------
let toastEl = null;
let toastTimer = 0;

function toast(msg) {
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.className = 'sk-toast';
    toastEl.setAttribute('role', 'status');
    toastEl.setAttribute('aria-live', 'polite');
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = msg;
  toastEl.classList.add('on');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(function () { toastEl.classList.remove('on'); }, 2400);
}

// ---------- 启动 ----------
function onRoute() {
  let no = readHash();
  if (!no) {
    if (window.history && window.history.replaceState) {
      window.history.replaceState(null, '', '#/s01');
    } else {
      window.location.hash = '#/s01';
      return;
    }
    no = '01';
  }
  render(no, {});
}

window.addEventListener('hashchange', onRoute);
onRoute();
