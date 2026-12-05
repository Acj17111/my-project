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
  login, me, overview, getToken, setToken, clearToken,
  screenOfRole, fmtMoney,
} from './api.js';

const TOTAL = 48;

// 本切片只有屏 16 需要登录；其余屏仍可自由浏览（骨架态）
const AUTH_SCREENS = ['16'];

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
  else if (no === '16') enterOwnerBoard(el);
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
