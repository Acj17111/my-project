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
const AUTH_SCREENS = ['02', '03', '04', '07', '11', '16', '17', '23', '24', '27', '28', '29', '32', '46'];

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
  else if (no === '02') enterGroupActivation(el);
  else if (no === '03') enterMe(el);
  else if (no === '04') enterGroups(el);
  else if (no === '07') enterAccounts(el);
  else if (no === '11') enterMembers(el);
  else if (no === '16') enterOwnerBoard(el);
  else if (no === '17') enterArchive(el);
  else if (no === '23') enterDesign(el);
  else if (no === '24') enterSupervisor(el);
  else if (no === '27') enterAudit(el);
  else if (no === '28') enterBudgetWindows(el);
  else if (no === '29') enterTiers(el);
  else if (no === '32') enterBooks(el);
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
// 屏 02 · 项目管理员激活与项目注册
// ------------------------------------------------------------
// 【三步进度不存前端】页面状态 100% 由 GET /api/groups 的 registration 推导：
//   activatedAt / submittedAt / reviewStatus / hasPendingCode（只有这 4 个字段）
// 后端把组的 status 一直保持 DRAFT，组建过程只记在 registration 子对象里，
// 所以刷新、换设备、换人看到的都是同一结果，前端不需要也不能自己存状态。
//
//   activatedAt 空 + hasPendingCode       → 输 6 位验证码（第 1 步）
//   activatedAt 空 + !hasPendingCode      → 没凭证，**不显示输入框**。seed 里 6 个 DRAFT 组
//                                           （PG-002/003/009/015/021/027）就是这一支：从来
//                                           没分配过码，给输入框只会让人白输
//   activatedAt 有 + submittedAt 空       → 立项资料表单（第 2 步）
//   submittedAt 有 + PENDING              → 只读回显 + 等待平台审核（第 3 步）
//   reviewStatus=REJECTED                 → 资料可编辑 + 重新提交（后端允许重提）
//   reviewStatus=APPROVED                 → 只读 + 等待平台启动（通过 ≠ 开工）
//
// 【取哪个组】一个 PMA 名下可能同时挂 ACTIVE 组和 DRAFT 组，只认「DRAFT 且未通过审核」
// 的第一个；已批复的组不占位（那是屏 08 的事）。一个都没有 → 空态。
//
// 【角色门禁】本屏是项目管理员的工作台：非 PROJECT_ADMIN 直接进「无权限」分支，
// 输入框与表单一律不渲染。ADMIN 可看，但按钮置灰 —— 激活与提交都要求本组 PMA 本人，
// 后端 POST /api/v2/group/* 对非本人一律 403 PERMISSION_DENIED。
//
// 【不伪造成果】成功后用 POST 响应的 detail 视图就地切状态，不回列表重查；
// 附件上传 / 签名 / 指纹没有端点，本屏一句不提。
// ============================================================
const S02_ROLES = ['PROJECT_ADMIN', 'ADMIN'];
const S02_ROLE_LABEL = {
  ADMIN: '平台管理员', PROJECT_ADMIN: '项目管理员', OWNER: '业主', DESIGN: '设计师',
  SUPERVISOR: '监理', SUPPLIER: '供应商', CONTRACTOR: '施工方',
  AI_BUDGET: 'AI 预算员', AI_DOC: 'AI 资料员',
};

// 错误码 → 中文。后端 message 已写明原因，这里按「用户下一步该做什么」再落一层；
// 未知码一律透传后端 message（不统一成「操作失败」——那等于把可用信息丢掉）。
const S02_ERR_TEXT = {
  INVALID_CODE: '验证码不正确，请核对平台管理员下发的 6 位数字',
  CODE_EXPIRED: '验证码已过期，请联系平台管理员重新生成',
  GROUP_ALREADY_ACTIVATED: '该组已激活，无需重复核验',
  GROUP_NOT_ACTIVATED: '请先完成第 1 步验证码核验',
  GROUP_NOT_ACTIVATABLE: '该组不在建组阶段，无法激活',
  MISSING_FIELD: '四项资料均为必填，且建筑面积须为正数',
  REGISTRATION_ALREADY_SUBMITTED: '立项资料已提交，请等待平台审核',
  PERMISSION_DENIED: '仅本组项目管理员本人可执行此操作',
  GROUP_NOT_FOUND: '项目组不存在，请刷新后重试',
  GROUP_SUSPENDED: '项目组已停组，暂不能提交立项资料',
  NOT_PENDING_REVIEW: '该组立项资料不在待审核状态',
};

function s02ErrText(e) {
  const code = e && e.code;
  // 这一个码后端会按「待审 / 已通过」给两种说法，透传原话比我们归纳更准
  if (code === 'REGISTRATION_ALREADY_SUBMITTED' && e.message) return e.message;
  if (code && S02_ERR_TEXT[code]) return S02_ERR_TEXT[code];
  return (e && e.message) || '操作失败，请稍后重试';
}

// 资料明细缓存：GET /groups 的 registration 只有 4 个字段（有意的保密裁剪），
// 明细只出现在 POST 响应的 detail 视图里。缓存只服务「刚提交完再点刷新」这一小段时间，
// 键里带 userId，避免换账号后看到上一个账号填的地址。
const S02_PROFILE_CACHE = {};

let s02Seq = 0;
let s02Bound = false;
let S02 = { role: '', userId: '', group: null, profile: null, mode: 'loading', busy: false };

function enterGroupActivation(el) {
  if (!el) return;
  if (!s02Bound) {
    s02Bound = true;
    bindS02(el);
  }
  loadS02(el);
}

function bindS02(el) {
  const reload = $('#s02-reload', el);
  if (reload) reload.addEventListener('click', function () { loadS02(el); });
  const btn = $('#s02-submit', el);
  if (btn) btn.addEventListener('click', function () { submitS02(el); });

  const code = $('#s02-code', el);
  if (code) {
    // 只收数字，粘贴进来的杂字符当场裁掉（前端第一层挡，后端仍会独立校验）
    code.addEventListener('input', function () {
      const clean = String(code.value || '').replace(/\D/g, '').slice(0, 6);
      if (code.value !== clean) code.value = clean;
      showErr($('#s02-err', el), '');
    });
    code.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); submitS02(el); }
    });
  }

  ['#s02-fullName', '#s02-address', '#s02-floor', '#s02-area'].forEach(function (sel) {
    const inp = $(sel, el);
    if (!inp) return;
    inp.addEventListener('input', function () { showErr($('#s02-err', el), ''); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); submitS02(el); }
    });
  });
}

async function loadS02(el) {
  const seq = ++s02Seq;
  S02.busy = false;
  s02Loading(el);

  try {
    const res = await Promise.all([api('/api/auth/me'), fetchAllPaged('/api/groups')]);
    if (seq !== s02Seq) return;          // 期间已切屏，丢弃过期响应
    const meRes = res[0] || {};
    const list = res[1] || {};
    const user = meRes.user || {};

    S02.role = String(user.role || '');
    S02.userId = String(user.id || '');
    S02.group = pickS02Group(Array.isArray(list.items) ? list.items : []);
    // 列表接口的 registration 只有 4 个字段（保密裁剪，不含业主地址），
    // 所以选中组后再拉一次完整资料。没有这一步的话，刷新页面后
    // 「资料只读回显」就只能显示全名，地址/楼层/面积全空，用户会以为数据丢了。
    S02.profile = null;
    S02.reviewNote = '';
    if (S02.group && ['PROJECT_ADMIN', 'ADMIN'].indexOf(S02.role) >= 0) {
      try {
        const reg = await api('/api/v2/group/registration?groupCode=' + encodeURIComponent(S02.group.code));
        if (seq !== s02Seq) return;
        const r = (reg && reg.registration) || {};
        S02.profile = r.profile || null;
        S02.reviewNote = r.reviewNote || '';
      } catch (e) {
        if (seq !== s02Seq) return;
        // 读不到不阻断主流程：退回「本次会话提交时缓存的那份」，仍没有就显示不全
        S02.profile = S02_PROFILE_CACHE[S02.userId + '|' + S02.group.code] || null;
      }
    }
    S02.mode = s02ModeOf(S02.role, S02.group);

    renderS02(el, { prefill: true });
    showErr($('#s02-err', el), '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + (S02.group ? S02.group.code : '无待办组');
  } catch (e) {
    if (seq !== s02Seq) return;
    if (e && e.status === 401) return;   // api.js 已清 token 并回 #/s01
    S02.mode = 'fail';
    s02Loading(el);
    s02Fail(el);
    showErr($('#s02-err', el), '加载失败：' + s02ErrText(e));
  }
}

// DRAFT 里挑第一个「还没立项通过」的；若全都已通过，才退回「已通过」那一个（用于展示待启动态）
function pickS02Group(items) {
  const drafts = items.filter(function (g) { return g && g.status === 'DRAFT'; });
  if (!drafts.length) return null;

  // 屏 02 是「我的待办」，所以要优先显示**现在能动的事**，而不是编号最小的那个。
  // 原先直接取 open[0]（接口按 code 升序），实测被掩盖：一个 PMA 名下有 PG-032（待审核，
  // 纯等待）和 PG-033（有未用凭证，能立刻激活）时，PG-032 会永远挡住 PG-033，
  // 用户打开这屏看到的永远是「等待平台审核」，凭证输入框永远不出现。
  const rank = function (g) {
    const r = (g && g.registration) || {};
    if (r.reviewStatus === 'APPROVED') return 9;        // 已通过：只做终态展示，排最后
    if (r.hasPendingCode) return 0;                      // 有凭证 → 立刻能激活
    if (r.reviewStatus === 'REJECTED') return 1;         // 被驳回 → 需要我改
    if (r.activatedAt && !r.submittedAt) return 2;       // 已激活待填资料
    if (r.submittedAt) return 3;                         // 待审核：纯等待
    return 4;                                            // 既无凭证也无进度（seed 老组）
  };
  const sorted = drafts.slice().sort(function (a, b) {
    const d = rank(a) - rank(b);
    if (d) return d;
    return String(a.code || '').localeCompare(String(b.code || ''));
  });
  return sorted[0] || null;
}

// 六态派生：六种页面形态一一对应上表的六个条件，没有第七种
function s02ModeOf(role, g) {
  if (S02_ROLES.indexOf(role) < 0) return 'perm';
  if (!g) return 'empty';
  const r = g.registration || {};
  if (r.reviewStatus === 'APPROVED') return 'approved';
  if (!r.activatedAt) return r.hasPendingCode ? 'code' : 'nocode';
  if (r.reviewStatus === 'REJECTED') return 'form';   // 退回补件：资料可编辑，按钮变「重新提交」
  if (!r.submittedAt) return 'form';
  return 'pending';
}

// 步骤条：三格的 class 与状态文案全部由 mode 决定（不再写死「已完成 / 进行中」）
function s02StepPlan(mode, r) {
  const flat = [{ cls: '', text: '—' }, { cls: '', text: '—' }, { cls: '', text: '—' }];
  if (mode === 'perm' || mode === 'empty' || mode === 'fail' || mode === 'loading') return flat;
  if (mode === 'code') {
    return [{ cls: 'on', text: '待核验' }, { cls: '', text: '待处理' }, { cls: '', text: '待处理' }];
  }
  if (mode === 'nocode') {
    return [{ cls: '', text: '未分配凭证' }, { cls: '', text: '待处理' }, { cls: '', text: '待处理' }];
  }
  if (mode === 'form') {
    const back = r && r.reviewStatus === 'REJECTED';
    return [
      { cls: 'done', text: '已完成' },
      { cls: 'on', text: back ? '需修改' : '进行中' },
      { cls: '', text: back ? '已驳回' : '待处理' },
    ];
  }
  if (mode === 'pending') {
    return [{ cls: 'done', text: '已完成' }, { cls: 'done', text: '已提交' }, { cls: 'on', text: '审核中' }];
  }
  if (mode === 'approved') {
    return [{ cls: 'done', text: '已完成' }, { cls: 'done', text: '已提交' }, { cls: 'done', text: '已通过' }];
  }
  return flat;
}

function s02Steps(el, plan) {
  plan.forEach(function (s, i) {
    const box = $('[data-step="' + (i + 1) + '"]', el);
    if (!box) return;
    box.className = 'step' + (s.cls ? ' ' + s.cls : '');
    const sp = box.querySelector('span');
    if (sp) sp.textContent = s.text;
  });
}

// 写入一个 data-ov 目标：loading=true 时用轻量灰字（数据还没到 / 接口没给）
function s02Paint(el, key, text, loading) {
  const box = $('[data-ov="' + key + '"]', el);
  if (!box) return;
  if (loading) {
    box.innerHTML = '<span class="ph-load">' + esc(text) + '</span>';
    return;
  }
  box.textContent = String(text === null || text === undefined || text === '' ? '—' : text);
}

function s02Branches(el, map) {
  ['perm', 'empty', 'code', 'nocode', 'form', 'readonly'].forEach(function (k) {
    const box = $('#s02-branch-' + k, el);
    if (box) box.hidden = !map[k];
  });
}

function s02Val(el, sel) {
  const inp = $(sel, el);
  return inp ? String(inp.value || '').trim() : '';
}

function s02Focus(el, sel) {
  const inp = $(sel, el);
  if (inp) inp.focus();
}

// 建组时后端把组名写成「PG-0xx 地区 全屋整装项目组」，提交立项后才同步成项目全名。
// 重填场景只回填「看起来是项目全名」的那种，避免把占位组名灌进输入框。
function s02AutoName(name, code) {
  const n = String(name || '');
  if (!n) return true;
  if (code && n.indexOf(String(code)) === 0 && /全屋整装项目组$/.test(n)) return true;
  return false;
}

function fmtDateTime(v) {
  const s = String(v || '');
  if (!s) return '—';
  const d = new Date(s);
  if (isNaN(d.getTime())) return '—';
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
    + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function s02CodeState(mode, r) {
  if (mode === 'perm' || mode === 'empty' || mode === 'fail' || mode === 'loading') return '—';
  if (mode === 'code') return '待核验（未使用）';
  if (mode === 'nocode') return '未分配';
  if (r && r.activatedAt) return '已使用 · ' + fmtDateTime(r.activatedAt);
  return '—';
}

function s02Loading(el) {
  s02Steps(el, s02StepPlan('loading', null));
  const groupCard = $('#s02-group-card', el);
  if (groupCard) groupCard.hidden = false;
  const tag = $('[data-ov="s02-group-tag"]', el);
  if (tag) tag.innerHTML = '<span class="ph-load">加载中…</span>';
  s02Paint(el, 's02-group-code', '加载中…', true);
  s02Paint(el, 's02-group-name', '加载中…', true);
  s02Paint(el, 's02-code-state', '加载中…', true);
  s02Branches(el, {});
  const banner = $('#s02-state-banner', el);
  if (banner) { banner.hidden = true; banner.innerHTML = ''; }
  const btn = $('#s02-submit', el);
  if (btn) {
    btn.hidden = false;
    btn.disabled = true;
    btn.className = 'btn disabled';
    btn.textContent = '加载中…';
  }
  s02Paint(el, 's02-hint', '正在读取项目组与组建进度…', true);
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
  showErr($('#s02-err', el), '');
}

function s02Fail(el) {
  s02Steps(el, s02StepPlan('fail', null));
  const tag = $('[data-ov="s02-group-tag"]', el);
  if (tag) tag.innerHTML = '<span class="tag red">加载失败</span>';
  s02Paint(el, 's02-group-code', '—');
  s02Paint(el, 's02-group-name', '—');
  s02Paint(el, 's02-code-state', '—');
  s02Branches(el, {});
  const banner = $('#s02-state-banner', el);
  if (banner) { banner.hidden = true; banner.innerHTML = ''; }
  const btn = $('#s02-submit', el);
  if (btn) { btn.hidden = true; btn.disabled = true; }
  s02Paint(el, 's02-hint', '加载失败：请确认服务在运行，点「刷新」重试');
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载失败';
}

function renderS02(el, opts) {
  const o = opts || {};
  const mode = S02.mode;
  const g = S02.group;
  const r = (g && g.registration) || {};
  const isAdmin = S02.role === 'ADMIN';
  const back = mode === 'form' && r.reviewStatus === 'REJECTED';

  // ---- 步骤条 ----
  s02Steps(el, s02StepPlan(mode, r));

  // ---- 待办项目组 ----
  // 角色不符时连「当前组」都没有，整卡收起（留着三行「—」只会让人以为加载失败）
  const groupCard = $('#s02-group-card', el);
  if (groupCard) groupCard.hidden = (mode === 'perm');
  const tag = $('[data-ov="s02-group-tag"]', el);
  if (tag) {
    if (g) {
      const cls = mode === 'approved' ? 'green' : (mode === 'nocode' ? 'amber' : 'blue');
      tag.innerHTML = '<span class="tag ' + cls + '">' + esc(g.code || '—') + '</span>';
    } else if (mode === 'perm') {
      tag.innerHTML = '<span class="tag red">角色不符</span>';
    } else {
      tag.innerHTML = '<span class="tag line">无待办</span>';
    }
  }
  s02Paint(el, 's02-group-code', g ? (g.code || '—') : '—');
  s02Paint(el, 's02-group-name', g ? (g.name || '—') : '—');
  s02Paint(el, 's02-code-state', s02CodeState(mode, r));

  // ---- 分支显隐 ----
  s02Branches(el, {
    perm: mode === 'perm',
    empty: mode === 'empty',
    code: mode === 'code',
    nocode: mode === 'nocode',
    form: mode === 'form',
    readonly: mode === 'pending' || mode === 'approved',
  });

  // ---- 无权限分支（照屏 28 的 .note 分支写法：一段可读原因，不渲染表单） ----
  if (mode === 'perm') {
    const roleLabel = S02_ROLE_LABEL[S02.role] || S02.role || '未识别角色';
    s02Paint(el, 's02-perm-text',
      '本屏仅项目管理员可用。当前登录角色：' + roleLabel + '（' + (S02.role || '—') + '）。'
      + '请改用项目管理员账号登录后再进入本屏。');
  }

  // ---- 表单分支：进入时按需回填（重填只回填项目全名） ----
  if (mode === 'form') {
    const ft = $('[data-ov="s02-form-tag"]', el);
    if (ft) ft.innerHTML = back
      ? '<span class="tag amber">退回补件</span>'
      : '<span class="tag blue">第 2 步</span>';
    s02Paint(el, 's02-form-note', back
      ? '审核未通过，请按意见修改后重新提交；重新提交会覆盖上一轮资料并重新进入待审'
      : '四项均必填；建筑面积须为正数（单位㎡）');
    if (o.prefill) {
      const f = $('#s02-fullName', el);
      if (f) f.value = (back && !s02AutoName(g && g.name, g && g.code)) ? String(g.name || '') : '';
      ['#s02-address', '#s02-floor', '#s02-area', '#s02-code'].forEach(function (sel) {
        const inp = $(sel, el);
        if (inp) inp.value = '';
      });
    }
  }

  // ---- 只读分支：PENDING / APPROVED ----
  if (mode === 'pending' || mode === 'approved') {
    const p = S02.profile;
    // 项目全名一定能拿到：提交时后端把组名同步成了 fullName
    s02Paint(el, 's02-ro-fullName', (p && p.fullName) ? p.fullName : (g && g.name ? g.name : '—'));
    // 现在资料来自 GET /api/v2/group/registration（专用端点），
    // 这里读不到只可能是「尚未提交」或「该次请求失败」，不再是「接口不返回」——
    // 所以兜底写「—」而不是原来那句会误导人的解释。
    s02Paint(el, 's02-ro-address', (p && p.address) ? p.address : '—', !p);
    s02Paint(el, 's02-ro-floor', (p && p.floor) ? p.floor : '—', !p);
    s02Paint(el, 's02-ro-area', (p && p.area) ? Number(p.area).toLocaleString('zh-CN') + ' ㎡' : '—', !p);
    s02Paint(el, 's02-ro-submittedAt', fmtDateTime(r.submittedAt));

    const rt = $('[data-ov="s02-review-tag"]', el);
    if (rt) rt.innerHTML = mode === 'approved'
      ? '<span class="tag green">审核已通过</span>'
      : '<span class="tag amber">待平台审核</span>';

    // 状态已由上面的横幅表达，这一行只补充「为什么明细是空的」/「下一步在哪个屏」
    // 【注意】地址/楼层/面积现在是从 GET /api/v2/group/registration 拉到的（S02.profile），
    // 不再依赖列表接口；只有那次请求失败时才退化成这句说明。
    const note = mode === 'approved'
      ? '立项通过 ≠ 开工，项目启动由平台在屏 08 执行'
      : (S02.profile
        ? '资料已提交，如需修改请联系平台审核人退回补件'
        : '资料明细读取失败，需核对请联系平台审核人');
    const reviewNote = r.reviewNote || S02.reviewNote || '';
    s02Paint(el, 's02-ro-note', reviewNote ? ('审核意见：' + reviewNote) : note);
  }

  // ---- 状态横幅 ----
  renderS02Banner(el, mode, r, isAdmin, back);

  // ---- 主按钮 + 底部说明 ----
  const plan = s02ButtonPlan(mode, isAdmin, back);
  const btn = $('#s02-submit', el);
  if (btn) {
    btn.hidden = !!plan.hidden;
    btn.disabled = !!plan.disabled;
    btn.className = 'btn' + (plan.disabled ? ' disabled' : '');
    btn.textContent = plan.text;
  }
  s02Paint(el, 's02-hint', s02HintText(mode, isAdmin, back));
}

function renderS02Banner(el, mode, r, isAdmin, back) {
  const banner = $('#s02-state-banner', el);
  if (!banner) return;
  let b = null;

  if (mode === 'pending') {
    b = { badge: '待审核', title: '已提交，等待平台审核', text: '平台审核通过后进入项目启动（屏 08），此处无需再操作' };
  } else if (mode === 'approved') {
    b = { variant: 'green', badge: '已通过', title: '审核已通过，等待平台启动', text: '立项通过不等于开工，项目由平台在屏 08 启动' };
  } else if (mode === 'form' && back) {
    b = { variant: 'amber', badge: '已驳回', title: '审核未通过，请按意见修改后重新提交', text: '修改完点「重新提交」，资料会重新置为「待平台审核」' };
  }

  if (!b && isAdmin && (mode === 'code' || mode === 'form')) {
    b = { variant: 'amber', badge: '只读', title: '平台管理员为查看模式，按钮已置灰', text: '激活与提交都要求本组项目管理员本人，后端对非本人返回 403' };
  }

  if (!b) { banner.hidden = true; banner.innerHTML = ''; return; }
  banner.className = 'banner' + (b.variant ? ' ' + b.variant : '');
  banner.hidden = false;
  banner.innerHTML = '<span class="bico">' + esc(b.badge) + '</span><span class="grow"><b>'
    + esc(b.title) + '</b><span>' + esc(b.text) + '</span></span>';
}

function s02ButtonPlan(mode, isAdmin, back) {
  if (mode === 'code') {
    return isAdmin
      ? { text: '激活（需本组项目管理员）', disabled: true }
      : { text: '激活项目组', disabled: false };
  }
  if (mode === 'form') {
    const label = back ? '重新提交' : '提交立项';
    return isAdmin
      ? { text: label + '（需本组项目管理员）', disabled: true }
      : { text: label, disabled: false };
  }
  if (mode === 'pending') return { text: '等待平台审核', disabled: true };
  if (mode === 'approved') return { text: '等待平台启动', disabled: true };
  if (mode === 'nocode') return { text: '等待平台下发凭证', disabled: true };
  return { text: '激活', disabled: true, hidden: true };
}

function s02HintText(mode, isAdmin, back) {
  if (mode === 'code') {
    return isAdmin
      ? '平台管理员只能查看：激活必须由本组项目管理员本人操作'
      : '验证码一次性使用；激活成功后本页就地切到「项目信息」，无需刷新';
  }
  if (mode === 'nocode') {
    return isAdmin
      ? '平台管理员视角：该组从未分配过凭证，本页只做查看；需要凭证请新建项目组，再把 6 位码转告本组项目管理员'
      : '凭证由平台管理员在建组时下发；没有凭证时输任何码都不会成功，所以这里不给输入框';
  }
  if (mode === 'form') {
    if (isAdmin) return '平台管理员只能查看：提交立项必须由本组项目管理员本人操作';
    return back
      ? '重新提交会把资料重新置为「待平台审核」，并清空上一轮的驳回结论'
      : '提交后平台管理员在屏 06 审核资料；列表接口不回传资料明细，故重填时只回填项目全名';
  }
  if (mode === 'pending') return '等待平台审核；如需修改，须由平台管理员驳回后才能重填';
  if (mode === 'approved') return '立项已通过，下一步由平台启动项目（屏 08）';
  if (mode === 'perm') return '角色不符：非项目管理员账号无法完成本屏流程';
  if (mode === 'empty') return '你名下暂无待激活或待立项的项目组';
  return '—';
}

async function submitS02(el) {
  const mode = S02.mode;
  const g = S02.group;
  const errBox = $('#s02-err', el);
  const btn = $('#s02-submit', el);
  if (S02.busy || !g) return;
  if (mode !== 'code' && mode !== 'form') return;
  if (btn && btn.disabled) return;      // 只读/等待态：按钮已置灰，连请求都不发

  let path = '';
  let body = null;
  let busyText = '';

  if (mode === 'code') {
    const input = $('#s02-code', el);
    const val = input ? String(input.value || '').trim() : '';
    if (!/^\d{6}$/.test(val)) {
      showErr(errBox, '验证码须为 6 位数字');
      if (input) input.focus();
      return;
    }
    path = '/api/v2/group/activate';
    body = { groupCode: g.code, code: val };
    busyText = '激活中…';
  } else {
    const fullName = s02Val(el, '#s02-fullName');
    const address = s02Val(el, '#s02-address');
    const floor = s02Val(el, '#s02-floor');
    const areaRaw = s02Val(el, '#s02-area');
    if (!fullName) { showErr(errBox, '请填写项目全名'); s02Focus(el, '#s02-fullName'); return; }
    if (!address) { showErr(errBox, '请填写项目地址'); s02Focus(el, '#s02-address'); return; }
    if (!floor) { showErr(errBox, '请填写楼层'); s02Focus(el, '#s02-floor'); return; }
    const area = Number(areaRaw);
    if (!areaRaw || !Number.isFinite(area) || area <= 0) {
      showErr(errBox, '建筑面积须为正数（单位㎡）');
      s02Focus(el, '#s02-area');
      return;
    }
    path = '/api/v2/group/registration';
    body = { groupCode: g.code, fullName, address, floor, area };
    busyText = '提交中…';
  }

  const seq = s02Seq;
  S02.busy = true;
  if (btn) { btn.disabled = true; btn.className = 'btn disabled'; btn.textContent = busyText; }
  showErr(errBox, '');

  try {
    const res = await api(path, { method: 'POST', body });
    S02.busy = false;
    if (seq !== s02Seq) return;         // 期间已切屏，丢弃过期响应

    // 就地切状态：用响应里的 detail 视图，不回列表重查、不整页重载
    const view = (res && res.group) || null;
    if (view) {
      S02.group = view;
      const reg = view.registration || {};
      if (reg.profile) S02_PROFILE_CACHE[S02.userId + '|' + view.code] = reg.profile;
      S02.profile = reg.profile || S02.profile;
      S02.mode = s02ModeOf(S02.role, S02.group);
    }
    renderS02(el, { prefill: true });

    const st = $('.status .st-right', el);
    if (st) st.textContent = '已更新 · 第 ' + (res && res.step ? res.step : '?') + ' 步';
    toast(mode === 'code'
      ? '激活成功，请填写项目信息'
      : ((res && res.resubmit) ? '已重新提交，等待平台审核' : '立项资料已提交，等待平台审核'));
  } catch (e) {
    S02.busy = false;
    if (seq !== s02Seq) return;
    if (e && e.status === 401) return;  // api.js 已清 token 并回 #/s01
    // 只重画按钮与提示，输入值原样保留（一次失败不该让用户重填）
    renderS02(el, {});
    showErr(errBox, s02ErrText(e));
  }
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
let CTX_TOKEN = '';   // 缓存绑定的令牌：换账号/换 token 时必须失效，否则会拿上一个账号的角色做前端门禁

function resetCtx() {
  CTX = null;
  CTX_PENDING = null;
  CTX_TOKEN = '';
}

async function getCtx() {
  const tk = getToken();
  if (CTX && CTX_TOKEN === tk) return CTX;   // 令牌变了就不复用缓存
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
    CTX_TOKEN = tk;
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

// 分页累加取全量：服务端单页 size 有硬上限（实测 100），不能假设一次拿全。
// 判据用 total（不是 items.length === size），正好整除时不会多请求；另设页数上限防死循环。
async function fetchAllPaged(path, query, opts) {
  const o = opts || {};
  const size = o.size || 100;
  const maxPages = o.maxPages || 30;
  let page = 1;
  let all = [];
  let total = null;
  let first = null;   // 第一页原始响应：保留 byRole 这类聚合字段

  while (page <= maxPages) {
    const r = await api(path, {
      query: Object.assign({}, query || {}, { page: String(page), size: String(size) }),
    });
    if (page === 1) first = r;
    const items = (r && Array.isArray(r.items)) ? r.items : [];
    if (Number.isFinite(Number(r && r.total))) total = Number(r.total);
    all = all.concat(items);
    if (!items.length) break;
    if (total !== null && all.length >= total) break;
    if (total === null && items.length < size) break;
    page += 1;
  }
  return { items: all, total: total === null ? all.length : total, first: first };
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
      fetchAllPaged('/api/groups'),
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
      api('/api/archives', { query: { projectId: ctx.code, size: '100' } }),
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
// 共享：角色中文名（一律取 /api/meta 的 roles[].label，不硬编码）
// ============================================================
let ROLE_LABEL_CACHE = null;

async function roleLabels() {
  if (ROLE_LABEL_CACHE) return ROLE_LABEL_CACHE;
  try {
    const meta = await api('/api/meta', { auth: false });
    const map = {};
    (meta && Array.isArray(meta.roles) ? meta.roles : []).forEach(function (r) {
      if (r && r.key) map[r.key] = r.label || r.key;
    });
    ROLE_LABEL_CACHE = map;
  } catch (e) {
    ROLE_LABEL_CACHE = {}; // 取不到就退回原始角色码，不编造中文名
  }
  return ROLE_LABEL_CACHE;
}

// 账号状态枚举 → 中文（未知值原样显示）
const ACCOUNT_STATUS_LABEL = {
  APPROVED: '已通过', PENDING: '待审核', REJECTED: '已驳回', DISABLED: '已禁用', SUSPENDED: '已停用',
};

function acctState(s) {
  const k = String(s || '');
  return ACCOUNT_STATUS_LABEL[k] || k || '—';
}

// ISO → 'MM-DD HH:mm'（审计流水时间，比完整 ISO 可读）
function fmtTime(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(v || ''));
  return m ? m[2] + '-' + m[3] + ' ' + m[4] + ':' + m[5] : fmtDate(v);
}

// ============================================================
// 屏 03 · 我的 · 账号与权限（GET /api/auth/me + /api/notifications）
// ============================================================
let s03Seq = 0;
let s03Bound = false;

function enterMe(el) {
  if (!el) return;
  if (!s03Bound) {
    s03Bound = true;
    const r = $('#s03-reload', el);
    if (r) r.addEventListener('click', function () { loadMe(el); });
    const out = $('#s03-logout', el);
    if (out) {
      out.addEventListener('click', function () {
        out.disabled = true;
        api('/api/auth/logout', { method: 'POST' }).catch(function () { /* 会话可能已失效，忽略 */ })
          .then(function () {
            clearToken();
            resetCtx();
            toast('已退出登录');
            go('01');
          });
      });
    }
  }
  loadMe(el);
}

async function loadMe(el) {
  const seq = ++s03Seq;
  const errBox = $('#s03-err', el);
  s03Loading(el);
  try {
    const res = await Promise.all([api('/api/auth/me'), api('/api/notifications'), roleLabels()]);
    if (seq !== s03Seq) return;
    renderMe(el, res[0] || {}, res[1] || {}, res[2] || {});
    showErr(errBox, '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · /api/auth/me';
  } catch (e) {
    if (seq !== s03Seq) return;
    if (e && e.status === 401) return;
    if (errBox) showErr(errBox, '加载失败：' + errText(e));
    s03Fail(el);
  }
}

function s03Loading(el) {
  ['me-name', 'me-sub', 'me-role', 'me-account', 'me-groups', 'me-archives', 'me-head', 'ntf-head', 'ct-head'].forEach(function (k) {
    paint(el, k, '加载中…', true);
  });
  const a = $('[data-ov="me-avatar"]', el);
  if (a) a.textContent = '—';
  const n = $('[data-ov-rows="notifications"]', el);
  if (n) n.innerHTML = emptyRow('加载中…');
  const c = $('[data-ov-rows="contracts"]', el);
  if (c) c.innerHTML = emptyRow('加载中…');
  showErr($('#s03-err', el), '');
}

function s03Fail(el) {
  ['me-name', 'me-sub', 'me-role', 'me-account', 'me-groups', 'me-archives'].forEach(function (k) { paint(el, k, '失败'); });
  const n = $('[data-ov-rows="notifications"]', el);
  if (n) n.innerHTML = failRows('通知加载失败');
  const c = $('[data-ov-rows="contracts"]', el);
  if (c) c.innerHTML = failRows('项目组加载失败');
}

function renderMe(el, meData, ntf, labels) {
  const u = (meData && meData.user) || {};
  const role = u.role || '';
  const avatar = $('[data-ov="me-avatar"]', el);
  if (avatar) avatar.textContent = String(u.name || u.username || '?').slice(0, 1);

  paint(el, 'me-name', u.name || u.username || '—');
  paint(el, 'me-sub', [u.username, u.phone].filter(Boolean).join(' · ') || '—');
  paint(el, 'me-role', u.roleLabel || labels[role] || role || '—');
  paint(el, 'me-account', (u.username || '—') + ' · ' + acctState(u.status));
  const gids = Array.isArray(meData.groupIds) ? meData.groupIds : (Array.isArray(u.groupIds) ? u.groupIds : []);
  paint(el, 'me-groups', gids.length ? gids.join(' / ') : '无');
  const at = Array.isArray(meData.archiveTypes) ? meData.archiveTypes : [];
  paint(el, 'me-archives', at.length ? at.length + ' 类' : '无');

  const head = $('[data-ov="me-head"]', el);
  if (head) head.innerHTML = '<span class="tag ' + (u.status === 'APPROVED' ? 'green' : 'amber') + '">' + esc(acctState(u.status)) + '</span>';

  // 通知：空集合就空态，不伪造条数
  const items = Array.isArray(ntf.items) ? ntf.items : [];
  const unread = (typeof ntf.unreadCount === 'number') ? ntf.unreadCount : 0;
  const nh = $('[data-ov="ntf-head"]', el);
  if (nh) nh.innerHTML = '<span class="tag ' + (items.length ? 'blue' : 'line') + '">' + (Number(ntf.total) || items.length) + ' 条 · 未读 ' + unread + '</span>';
  const nrows = $('[data-ov-rows="notifications"]', el);
  if (nrows) {
    nrows.innerHTML = items.length
      ? items.slice(0, 4).map(function (n) {
        return '<div class="sk-row"><span class="rk">' + esc(n.title || n.content || n.action || '通知') + '</span>'
          + '<span class="rv">' + esc(fmtTime(n.createdAt)) + '</span></div>';
      }).join('')
      : emptyRow('暂无通知（0 条）');
  }

  // 我的项目与合约：项目组来自 me.groupIds；合约类无端点（contracts 空集合）
  const ch = $('[data-ov="ct-head"]', el);
  if (ch) ch.innerHTML = '<span class="tag line">' + gids.length + ' 个组</span>';
  const crows = $('[data-ov-rows="contracts"]', el);
  if (crows) {
    let html = gids.length
      ? gids.slice(0, 3).map(function (g) {
        return '<div class="sk-row"><span class="rk">项目组</span><span class="rv">' + esc(g) + '</span></div>';
      }).join('')
      : emptyRow('无所属项目组');
    html += '<div class="sk-row"><span class="rk">管理合同 / 平台租约</span><span class="rv"><span class="ph-load">无端点</span></span></div>';
    crows.innerHTML = html;
  }
}

// ============================================================
// 屏 07 · 角色准入审核（GET /api/admin/accounts，67 条，含 pool 账号）
// ============================================================
let s07Seq = 0;
let s07Bound = false;
let s07Page = 1;
const S07_PAGE_SIZE = 8;   // 本地分页：先分页累加取全量（服务端单页上限 100），每页 8 条
let S07_ITEMS = [];
let S07_TOTAL = 0;
let S07_BYROLE = {};

function enterAccounts(el) {
  if (!el) return;
  if (!s07Bound) {
    s07Bound = true;
    const r = $('#s07-reload', el);
    if (r) r.addEventListener('click', function () { loadAccounts(el, 1); });
    const prev = $('#s07-prev', el);
    const next = $('#s07-next', el);
    if (prev) prev.addEventListener('click', function () { if (s07Page > 1) loadAccounts(el, s07Page - 1); });
    if (next) next.addEventListener('click', function () {
      const pages = Math.max(1, Math.ceil(S07_TOTAL / S07_PAGE_SIZE));
      if (s07Page < pages) loadAccounts(el, s07Page + 1);
    });
  }
  loadAccounts(el, s07Page);
}

async function loadAccounts(el, page) {
  const seq = ++s07Seq;
  const errBox = $('#s07-err', el);
  s07Loading(el);
  try {
    const res = await Promise.all([
      // size 无硬上限：一次拿全 67 条，前端本地分页 + 本地统计，避免「每页统计不准」
      fetchAllPaged('/api/admin/accounts'),
      roleLabels(),
    ]);
    if (seq !== s07Seq) return;
    const d = res[0] || {};
    S07_ITEMS = Array.isArray(d.items) ? d.items : [];
    S07_TOTAL = Number(d.total) || S07_ITEMS.length;
    // byRole 只在第一页响应里有，从累加器保留的 first 取；取不到就退回本地按 role 统计
    S07_BYROLE = (d.first && d.first.byRole) || {};
    if (!Object.keys(S07_BYROLE).length) {
      S07_ITEMS.forEach(function (a) { const k = a.role || '—'; S07_BYROLE[k] = (S07_BYROLE[k] || 0) + 1; });
    }
    const pages = Math.max(1, Math.ceil(S07_TOTAL / S07_PAGE_SIZE));
    s07Page = Math.min(Math.max(1, page), pages);
    renderAccounts(el, res[1] || {});
    showErr(errBox, '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · /api/admin/accounts';
  } catch (e) {
    if (seq !== s07Seq) return;
    if (e && e.status === 401) return;
    if (errBox) showErr(errBox, '加载失败：' + errText(e));
    s07Fail(el);
  }
}

function s07Loading(el) {
  const kpi = $('[data-ov-rows="kpi"]', el);
  if (kpi) kpi.innerHTML = '<div class="cell"><span class="k"><span class="ph-load">加载中…</span></span><span class="v"><span class="ph-load">—</span></span></div>';
  ['ac-head', 'role-head'].forEach(function (k) {
    const b = $('[data-ov="' + k + '"]', el);
    if (b) b.innerHTML = '<span class="ph-load">加载中…</span>';
  });
  const rows = $('[data-ov-rows="accounts"]', el);
  if (rows) rows.innerHTML = emptyRow('加载中…');
  const roles = $('[data-ov-rows="roles"]', el);
  if (roles) roles.innerHTML = emptyRow('加载中…');
  paint(el, 'ac-page', '加载中…', true);
  showErr($('#s07-err', el), '');
}

function s07Fail(el) {
  const head = $('[data-ov="ac-head"]', el);
  if (head) head.innerHTML = '<span class="tag red">加载失败</span>';
  const rows = $('[data-ov-rows="accounts"]', el);
  if (rows) rows.innerHTML = failRows('账号列表加载失败');
  const roles = $('[data-ov-rows="roles"]', el);
  if (roles) roles.innerHTML = failRows('角色分布加载失败');
  paint(el, 'ac-page', '—');
}

function renderAccounts(el, labels) {
  const items = S07_ITEMS;
  const total = S07_TOTAL;

  // 按状态分组统计：不把 67 条一律当「待审核」
  const byStatus = {};
  items.forEach(function (a) { byStatus[a.status] = (byStatus[a.status] || 0) + 1; });
  const pending = byStatus.PENDING || 0;

  const kpi = $('[data-ov-rows="kpi"]', el);
  if (kpi) {
    let html = '<div class="cell"><span class="k">账号总数</span><span class="v"><span class="num">' + total + '</span></span></div>';
    // 固定顺序在前，实际出现的其他状态追加在后（未知状态也显示，不会被漏掉）
    const fixed = ['APPROVED', 'PENDING', 'REJECTED', 'DISABLED', 'SUSPENDED'];
    const keys = fixed.filter(function (k) { return ['APPROVED', 'PENDING', 'REJECTED', 'SUSPENDED'].indexOf(k) >= 0 || byStatus[k] !== undefined; })
      .concat(Object.keys(byStatus).filter(function (k) { return fixed.indexOf(k) < 0; }));
    keys.forEach(function (st) {
      const n = byStatus[st] || 0;
      const cls = st === 'APPROVED' ? ' num-ok' : (st === 'PENDING' && n > 0 ? ' num-warn' : '');
      html += '<div class="cell"><span class="k">' + esc(acctState(st)) + '</span>'
        + '<span class="v"><span class="num' + cls + '">' + n + '</span></span></div>';
    });
    kpi.innerHTML = html;
  }

  const head = $('[data-ov="ac-head"]', el);
  if (head) head.innerHTML = '<span class="tag blue">' + total + ' 个</span>';

  const rows = $('[data-ov-rows="accounts"]', el);
  if (rows) {
    const slice = items.slice((s07Page - 1) * S07_PAGE_SIZE, s07Page * S07_PAGE_SIZE);
    rows.innerHTML = slice.length
      ? slice.map(function (a) {
        const src = a.source === 'users' ? '自助' : (a.source === 'pool' ? '池账号' : (a.source || ''));
        return '<div class="sk-row"><span class="rk" title="' + esc(a.username || '') + '">' + esc(a.name || a.username || a.id || '—') + '</span>'
          + '<span class="rv">' + esc(a.roleLabel || labels[a.role] || a.role || '—')
          + ' · ' + esc(acctState(a.status)) + (src ? ' · ' + esc(src) : '') + '</span></div>';
      }).join('')
      : emptyRow('暂无账号');
  }

  // 按角色分布（来自接口 byRole，不改写数字）
  const rh = $('[data-ov="role-head"]', el);
  const roleKeys = Object.keys(S07_BYROLE);
  if (rh) rh.innerHTML = '<span class="tag line">' + roleKeys.length + ' 类角色</span>';
  const rrows = $('[data-ov-rows="roles"]', el);
  if (rrows) {
    rrows.innerHTML = roleKeys.length
      ? roleKeys.map(function (k) {
        return '<div class="sk-row"><span class="rk">' + esc(labels[k] || k) + '</span>'
          + '<span class="rv">' + Number(S07_BYROLE[k]) + ' 个</span></div>';
      }).join('')
      : emptyRow('暂无角色分布');
  }

  const pages = Math.max(1, Math.ceil(total / S07_PAGE_SIZE));
  paint(el, 'ac-page', '第 ' + s07Page + ' / ' + pages + ' 页 · 共 ' + total + ' 个');
  const prev = $('#s07-prev', el);
  const next = $('#s07-next', el);
  if (prev) prev.disabled = s07Page <= 1;
  if (next) next.disabled = s07Page >= pages;

  // 只有存在待审核账号才给审核按钮；否则隐藏并说明，避免「点了没反应」
  const reject = $('#s07-reject', el);
  const approve = $('#s07-approve', el);
  if (reject) reject.hidden = pending === 0;
  if (approve) approve.hidden = pending === 0;
  const note = $('[data-ov="ac-note"]', el);
  if (note) {
    note.innerHTML = pending === 0
      ? '当前 <b>0 个待审核账号</b>（' + total + ' 个：已通过 ' + (byStatus.APPROVED || 0) + '，其他状态 ' + (total - (byStatus.APPROVED || 0)) + '），无审核操作可执行；「四项核验」亦无结构化字段'
      : '当前 <b>' + pending + ' 个待审核账号</b>；「四项核验」无结构化字段，review 仅支持 v1 users';
  }
}

// ============================================================
// 屏 11 · 组内成员与业主自聘（/api/groups/{code}/members + /api/people/search）
// ============================================================
let s11Seq = 0;
let s11Bound = false;

function enterMembers(el) {
  if (!el) return;
  if (!s11Bound) {
    s11Bound = true;
    const r = $('#s11-reload', el);
    if (r) r.addEventListener('click', function () { loadMembers(el); });
  }
  loadMembers(el);
}

async function loadMembers(el) {
  const seq = ++s11Seq;
  const errBox = $('#s11-err', el);
  s11Loading(el);
  try {
    const ctx = await getCtx();
    if (!ctx.code) throw new Error('当前账号没有可见项目组');
    const res = await Promise.all([
      api('/api/groups/' + encodeURIComponent(ctx.code) + '/members'),
      api('/api/people/search', { query: { projectId: ctx.code } }),
      roleLabels(),
    ]);
    if (seq !== s11Seq) return;
    renderMembers(el, ctx, res[0] || {}, res[1] || {}, res[2] || {});
    showErr(errBox, '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + ctx.code;
  } catch (e) {
    if (seq !== s11Seq) return;
    if (e && e.status === 401) return;
    if (errBox) showErr(errBox, '加载失败：' + (e && e.message ? e.message : errText(e)));
    s11Fail(el);
  }
}

function s11Loading(el) {
  ['k-members', 'k-candidates', 'k-group'].forEach(function (k) { paint(el, k, '加载中…', true); });
  ['mb-head', 'cd-head'].forEach(function (k) {
    const b = $('[data-ov="' + k + '"]', el);
    if (b) b.innerHTML = '<span class="ph-load">加载中…</span>';
  });
  const m = $('[data-ov-rows="members"]', el);
  if (m) m.innerHTML = emptyRow('加载中…');
  const c = $('[data-ov-rows="candidates"]', el);
  if (c) c.innerHTML = emptyRow('加载中…');
  showErr($('#s11-err', el), '');
}

function s11Fail(el) {
  ['k-members', 'k-candidates', 'k-group'].forEach(function (k) { paint(el, k, '失败'); });
  const m = $('[data-ov-rows="members"]', el);
  if (m) m.innerHTML = failRows('成员加载失败');
  const c = $('[data-ov-rows="candidates"]', el);
  if (c) c.innerHTML = failRows('候选人加载失败');
}

function renderMembers(el, ctx, mb, cd, labels) {
  const members = Array.isArray(mb.items) ? mb.items : [];
  const cands = Array.isArray(cd.items) ? cd.items : [];

  paint(el, 'k-members', String(Number(mb.total) || members.length));
  paint(el, 'k-candidates', String(Number(cd.total) || cands.length));
  paint(el, 'k-group', ctx.code || '—');

  const mh = $('[data-ov="mb-head"]', el);
  if (mh) mh.innerHTML = '<span class="tag blue">' + (Number(mb.total) || members.length) + ' 人</span>';
  const mrows = $('[data-ov-rows="members"]', el);
  if (mrows) {
    mrows.innerHTML = members.length
      ? members.map(function (m) {
        const rl = m.roleLabel || labels[m.role] || m.role || '—';
        const gr = m.groupRole ? ' · ' + m.groupRole : '';
        return '<div class="sk-row"><span class="rk">' + esc(m.name || m.userId || '—') + '</span>'
          + '<span class="rv">' + esc(rl) + esc(gr) + '</span></div>';
      }).join('')
      : emptyRow('暂无成员');
  }

  const ch = $('[data-ov="cd-head"]', el);
  if (ch) ch.innerHTML = '<span class="tag ' + (cands.length ? 'blue' : 'line') + '">' + cands.length + ' 位</span>';
  const crows = $('[data-ov-rows="candidates"]', el);
  if (crows) {
    crows.innerHTML = cands.length
      ? cands.slice(0, 6).map(function (c) {
        const rl = c.roleLabel || labels[c.role] || c.role || '—';
        return '<div class="sk-row"><span class="rk">' + esc(c.name || c.userId || '—') + '</span>'
          + '<span class="rv">' + esc(rl) + '</span></div>';
      }).join('')
      : emptyRow('暂无候选人（候选集 = 本组指定成员 − 自己）');
  }
}

// ============================================================
// 屏 27 · 平台治理 · 审计与安全（GET /api/admin/audit，最新在前）
// ============================================================
const SENSITIVE_ACTIONS = ['DM_READ', 'ARCHIVE_VIEW', 'ARCHIVE_DOWNLOAD', 'CONTRACT_UNLOCK', 'SHARE_VIEW'];

let s27Seq = 0;
let s27Bound = false;

function enterAudit(el) {
  if (!el) return;
  if (!s27Bound) {
    s27Bound = true;
    const r = $('#s27-reload', el);
    if (r) r.addEventListener('click', function () { loadAudit(el); });
  }
  loadAudit(el);
}

async function loadAudit(el) {
  const seq = ++s27Seq;
  const errBox = $('#s27-err', el);
  s27Loading(el);
  try {
    const d = await api('/api/admin/audit');
    if (seq !== s27Seq) return;
    renderAudit(el, d || {});
    showErr(errBox, '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · /api/admin/audit';
  } catch (e) {
    if (seq !== s27Seq) return;
    if (e && e.status === 401) return;
    if (errBox) showErr(errBox, '加载失败：' + errText(e));
    s27Fail(el);
  }
}

function s27Loading(el) {
  ['k-total', 'k-sensitive', 'k-login'].forEach(function (k) { paint(el, k, '加载中…', true); });
  const head = $('[data-ov="au-head"]', el);
  if (head) head.innerHTML = '<span class="ph-load">加载中…</span>';
  const rows = $('[data-ov-rows="audit"]', el);
  if (rows) rows.innerHTML = emptyRow('加载中…');
  showErr($('#s27-err', el), '');
}

function s27Fail(el) {
  ['k-total', 'k-sensitive', 'k-login'].forEach(function (k) { paint(el, k, '失败'); });
  const head = $('[data-ov="au-head"]', el);
  if (head) head.innerHTML = '<span class="tag red">加载失败</span>';
  const rows = $('[data-ov-rows="audit"]', el);
  if (rows) rows.innerHTML = failRows('审计流水加载失败');
}

function renderAudit(el, d) {
  const raw = Array.isArray(d.items) ? d.items.slice() : [];
  // 后端已 slice(-100).reverse()；这里再按 createdAt 倒序兜底，保证「最新在前」不随实现变化
  raw.sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });

  const total = Number(d.total) || raw.length;
  const sensitive = raw.filter(function (x) { return SENSITIVE_ACTIONS.indexOf(String(x.action)) >= 0; }).length;
  const logins = raw.filter(function (x) { return String(x.action) === 'LOGIN'; }).length;

  paint(el, 'k-total', String(total));
  paint(el, 'k-sensitive', String(sensitive));
  paint(el, 'k-login', String(logins));

  const head = $('[data-ov="au-head"]', el);
  if (head) head.innerHTML = '<span class="tag blue">' + raw.length + ' / ' + total + ' 条</span>';

  const rows = $('[data-ov-rows="audit"]', el);
  if (!rows) return;
  if (!raw.length) { rows.innerHTML = emptyRow('暂无审计记录'); return; }
  rows.innerHTML = raw.slice(0, 10).map(function (x) {
    const act = String(x.action || '—');
    const who = String(x.principalId || '—');
    const det = String(x.detail || '');
    const tip = [x.principalId, x.role, x.target, det].filter(Boolean).join(' | ');
    // 两行式：第一行「动作 · 操作者 + 时间」，第二行详情（超出省略）；操作者是核心信息，不塞进 title
    return '<div class="sk-row"><span class="grow">'
      + '<span class="au-l1">' + esc(act) + ' <em>· ' + esc(who) + '</em></span>'
      + '<span class="au-l2" title="' + esc(tip) + '">' + esc(det || '—') + '</span>'
      + '</span><span class="rv">' + esc(fmtTime(x.createdAt)) + '</span></div>';
  }).join('') + (raw.length > 10
    ? '<div class="sk-row"><span class="rk"><span class="ph-load">共 ' + total + ' 条，显示最新 ' + 10 + ' 条</span></span><span class="rv">—</span></div>'
    : '');
}

// ============================================================
// 屏 28 · 工程预算窗口 · 总览（/api/v2/budget/windows + tiers + groups/members）
// ------------------------------------------------------------
// 席位构成用 seatRoleCount（设计稿口径 5/4/4），不用 seatCount（实际人数 5/5/5）。
// exists=false 表示窗口尚未启动 → 显示「未开始」，不是错误、不是空白。
// ============================================================
let s28Seq = 0;
let s28Bound = false;

function enterBudgetWindows(el) {
  if (!el) return;
  if (!s28Bound) {
    s28Bound = true;
    const r = $('#s28-reload', el);
    if (r) r.addEventListener('click', function () { loadBudgetWindows(el); });
  }
  loadBudgetWindows(el);
}

async function loadBudgetWindows(el) {
  const seq = ++s28Seq;
  const errBox = $('#s28-err', el);
  s28Loading(el);

  try {
    const ctx = await getCtx();
    if (!ctx.code) throw new Error('当前账号没有可见项目组');
    const res = await Promise.all([
      api('/api/v2/budget/windows', { query: { projectId: ctx.code } }),
      api('/api/v2/budget/tiers'),
      api('/api/groups/' + encodeURIComponent(ctx.code) + '/members'),
      roleLabels(),
    ]);
    if (seq !== s28Seq) return;
    renderBudgetWindows(el, ctx, res[0] || {}, res[1] || {}, res[2] || {}, res[3] || {});
    showErr(errBox, '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + ctx.code + ' 预算窗口';
  } catch (e) {
    if (seq !== s28Seq) return;
    if (e && e.status === 401) return;
    if (errBox) showErr(errBox, '加载失败：' + (e && e.message ? e.message : errText(e)));
    s28Fail(el);
  }
}

function s28Loading(el) {
  ['win-head', 'tier-head', 'book-head', 'mem-head', 'book-version', 'book-status', 'k-drawings', 'k-items'].forEach(function (k) {
    const b = $('[data-ov="' + k + '"]', el);
    if (b) b.innerHTML = '<span class="ph-load">加载中…</span>';
  });
  ['windows', 'tiers', 'members'].forEach(function (k) {
    const c = $('[data-ov-rows="' + k + '"]', el);
    if (c) c.innerHTML = emptyRow('加载中…');
  });
  showErr($('#s28-err', el), '');
}

function s28Fail(el) {
  ['win-head', 'tier-head', 'book-head', 'mem-head'].forEach(function (k) {
    const b = $('[data-ov="' + k + '"]', el);
    if (b) b.innerHTML = '<span class="tag red">加载失败</span>';
  });
  ['windows', 'tiers', 'members'].forEach(function (k) {
    const c = $('[data-ov-rows="' + k + '"]', el);
    if (c) c.innerHTML = failRows('预算窗口数据加载失败');
  });
  paint(el, 'book-version', '—');
  paint(el, 'book-status', '—');
}

function renderBudgetWindows(el, ctx, win, tierData, mb, labels) {
  const wins = Array.isArray(win.items) ? win.items : [];
  const tiers = Array.isArray(tierData.tiers) ? tierData.tiers : [];
  const members = Array.isArray(mb.items) ? mb.items : [];
  const total = Number(win.total) || wins.length;
  // 后端补充字段：totalAll = 本项目窗口总数（组不存在时为 null），hiddenCount = 因无席位不可见的数量
  const totalAll = (win.totalAll === null || win.totalAll === undefined) ? null : Number(win.totalAll);
  const hidden = (win.hiddenCount === null || win.hiddenCount === undefined) ? null : Number(win.hiddenCount);
  const groupMissing = totalAll === null;   // 没带 projectId 或组不存在：没有「共 N 个」可参照

  // ---- 窗口席位 ----
  const wh = $('[data-ov="win-head"]', el);
  const started = wins.filter(function (w) { return w.exists; }).length;
  if (wh) {
    if (groupMissing) wh.innerHTML = '<span class="tag red">项目组不存在</span>';
    else if (total) wh.innerHTML = '<span class="tag ' + (started ? 'blue' : 'amber') + '">' + total + ' 个 · 已启动 ' + started + '</span>';
    else wh.innerHTML = '<span class="tag line">0 个</span>';
  }

  // ---- 权限提示（三种情况语义不同，分开处理；文案不用「隐藏」）----
  const hintBox = $('[data-ov="win-perm-hint"]', el);
  if (hintBox) {
    let hint = '';
    if (groupMissing) {
      hint = '';                                   // 组不存在：由上面的「项目组不存在」标签 + 空态表达
    } else if (total === 0 && totalAll > 0) {
      hint = '你在此项目无预算窗口席位（本项目共 ' + totalAll + ' 个窗口，仅业主/设计/AI 可见）';
    } else if (hidden !== null && hidden > 0 && total > 0) {
      hint = '仅显示你有席位的 ' + total + ' 个窗口（本项目共 ' + totalAll + ' 个）';
    }
    if (hint) {
      hintBox.innerHTML = '<span class="grow">' + esc(hint) + '</span>';
      hintBox.hidden = false;
    } else {
      hintBox.innerHTML = '';
      hintBox.hidden = true;
    }
  }

  const wrows = $('[data-ov-rows="windows"]', el);
  if (wrows) {
    if (groupMissing) {
      wrows.innerHTML = emptyRow('项目组不存在，无预算窗口数据');
    } else if (!total) {
      wrows.innerHTML = emptyRow('你在此项目无预算窗口席位');
    } else {
      wrows.innerHTML = wins.map(function (w) {
        const seats = (w.seatRoles || []).map(function (k) { return labels[k] || k; }).join(' / ');
        const state = w.exists ? (w.statusLabel || w.status || '已启动') : '未开始';
        return '<div class="sk-row" title="' + esc((w.id || '') + ' · ' + seats) + '">'
          + '<span class="rk">' + esc(w.windowLabel || w.windowType || '—') + '</span>'
          + '<span class="rv">' + Number(w.seatRoleCount) + ' 席 · '
          + '<span class="' + (w.exists ? '' : 'ph-load') + '">' + esc(state) + '</span></span></div>';
      }).join('');
    }
  }

  // ---- 三档预算 ----
  const th = $('[data-ov="tier-head"]', el);
  if (th) th.innerHTML = '<span class="tag line">' + tiers.length + ' 档</span>';
  const trows = $('[data-ov-rows="tiers"]', el);
  if (trows) {
    trows.innerHTML = tiers.length
      ? tiers.map(function (t) {
        return '<div class="sk-row"><span class="rk">' + esc(t.label || t.key) + '</span>'
          + '<span class="rv">' + esc(fmtMoney2(t.amountTargetAtBase)) + ' · ' + esc('¥' + fmtNum(t.unitPriceTarget) + '/㎡') + '</span></div>';
      }).join('')
      : emptyRow('暂无档位数据');
  }

  // ---- 预算书进度（以第一个窗口为口径）----
  const first = wins[0] || null;
  const bh = $('[data-ov="book-head"]', el);
  if (bh) bh.innerHTML = '<span class="tag line">' + esc(first ? (first.windowLabel || '') : '—') + '</span>';
  paint(el, 'book-version', first && first.currentBookId ? first.currentBookId : '暂无预算书');
  paint(el, 'book-status', first ? (first.statusLabel || first.status || '—') : '—');

  // ---- 席位成员（来自 groups/members，窗口端点不含姓名）----
  const mh = $('[data-ov="mem-head"]', el);
  if (mh) mh.innerHTML = '<span class="tag blue">' + members.length + ' 人</span>';
  const mrows = $('[data-ov-rows="members"]', el);
  if (mrows) {
    mrows.innerHTML = members.length
      ? members.slice(0, 10).map(function (m) {
        return '<div class="sk-row"><span class="rk">' + esc(m.name || m.userId || '—') + '</span>'
          + '<span class="rv">' + esc(m.roleLabel || labels[m.role] || m.role || '—') + '</span></div>';
      }).join('')
      : emptyRow('暂无席位成员');
  }

  // ---- KPI：标准档口径的图纸/清单数（tiers[0].counts）----
  const std = tiers.filter(function (t) { return t.key === 'standard'; })[0] || tiers[0];
  if (std && std.counts) {
    paint(el, 'k-drawings', (std.counts.drawings === undefined ? '—' : std.counts.drawings + ' 张'));
    const items = (Number(std.counts.material) || 0) + (Number(std.counts.labor) || 0);
    paint(el, 'k-items', items ? items + ' 项' : '—');
  } else {
    paint(el, 'k-drawings', '—');
    paint(el, 'k-items', '—');
  }
}

// ============================================================
// 屏 29 · 三档预算方案与定档（/api/v2/budget/tiers）
// ------------------------------------------------------------
// 主数字用 amountTargetAtBase（最终总价）；面积 area 全 null → 「待测量」，128㎡ 只作参考面积。
// 定档接口 POST /api/v2/budget/window/{code}/tier 未上线 → 按钮禁用。
// ============================================================
let s29Seq = 0;
let s29Bound = false;
let S29_TIERS = [];
let S29_AREA = null;
let S29_BASE_AREA = null;
let s29Picked = '';
let S29_CTX = null;
let S29_WINDOW = null;

function enterTiers(el) {
  if (!el) return;
  if (!s29Bound) {
    s29Bound = true;
    const wrap = $('[data-ov-rows="tiers"]', el);
    if (wrap) {
      wrap.addEventListener('click', function (e) {
        const card = e.target.closest ? e.target.closest('[data-tier]') : null;
        if (!card) return;
        s29Picked = card.getAttribute('data-tier') || '';
        renderTierCards(el); // 仅高亮选中，提交要靠「确认档位」按钮
        renderArea(el);
      });
    }
    const btn = $('#s29-confirm', el);
    if (btn) btn.addEventListener('click', function () { decideTier(el); });
  }
  loadTiers(el);
}

async function loadTiers(el) {
  const seq = ++s29Seq;
  const errBox = $('#s29-err', el);
  s29Loading(el);
  try {
    const ctx = await getCtx();
    const res = await Promise.all([
      api('/api/v2/budget/tiers'),
      ctx.code ? api('/api/v2/budget/windows', { query: { projectId: ctx.code } }) : Promise.resolve(null),
    ]);
    if (seq !== s29Seq) return;
    const tierData = res[0] || {};
    S29_TIERS = Array.isArray(tierData.tiers) ? tierData.tiers : [];
    const wins = (res[1] && Array.isArray(res[1].items)) ? res[1].items : [];
    const first = wins[0] || null;
    S29_CTX = ctx;
    S29_WINDOW = first;
    S29_AREA = first ? first.area : null;
    S29_BASE_AREA = S29_TIERS.length ? S29_TIERS[0].baseArea : null;
    // 默认选中窗口当前已定的档位（没有则空选）
    s29Picked = (first && first.tierKey) ? String(first.tierKey) : '';
    renderTierCards(el);
    renderArea(el);
    showErr(errBox, '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · /api/v2/budget/tiers';
  } catch (e) {
    if (seq !== s29Seq) return;
    if (e && e.status === 401) return;
    if (errBox) showErr(errBox, '加载失败：' + (e && e.message ? e.message : errText(e)));
    s29Fail(el);
  }
}

// 定档错误码 → 用户可读文案（后端 message 更准，优先用它的）
const TIER_ERR_TEXT = {
  TIER_DECIDE_FORBIDDEN: '仅业主可确定预算档位',
  INVALID_TIER: '档位无效',
  GROUP_NOT_FOUND: '项目组不存在',
  WINDOW_LOCKED: '预算书已确认，改档需重新走流程',
  GROUP_SUSPENDED: '项目组已停组，暂不能操作预算窗口',
};

function tierErrText(e) {
  const code = e && e.code;
  if (code && TIER_ERR_TEXT[code]) return TIER_ERR_TEXT[code];
  return (e && e.message) || '定档失败，请稍后重试';
}

// 按钮可用性：角色 + 窗口状态 + 是否选了档
function updateTierAction(el) {
  const btn = $('#s29-confirm', el);
  const hintBox = $('[data-ov="action-hint"]', el);
  if (!btn) return;

  const role = (S29_CTX && S29_CTX.role) || '';
  const canDecide = role === 'ADMIN' || role === 'OWNER';   // 服务端：该组 ownerId 或 ADMIN
  const status = S29_WINDOW ? String(S29_WINDOW.status || '') : '';
  const locked = status === 'CONFIRMED' || status === 'SPLIT';
  const current = S29_WINDOW && S29_WINDOW.tierKey ? String(S29_WINDOW.tierKey) : '';
  const pickedTier = S29_TIERS.filter(function (t) { return t.key === s29Picked; })[0];

  let disabled = false;
  let text = '确认档位';
  let hint = '';

  if (!S29_WINDOW) {
    disabled = true; text = '确认档位'; hint = '预算窗口未加载';
  } else if (locked) {
    disabled = true; text = '预算书已确认，不可改档';
    hint = '当前状态「' + (S29_WINDOW.statusLabel || status) + '」，改档需新建预算书版本并重走确认流程';
  } else if (!canDecide) {
    disabled = true; text = '确认档位（仅业主可操作）';
    hint = '仅业主可确定预算档位；当前角色：' + (role || '—') + '（设计/监理/项管/AI 只参与商议）';
  } else if (!s29Picked) {
    disabled = true; text = '确认档位'; hint = '请先选择一档';
  } else {
    text = '确认档位（' + (pickedTier ? pickedTier.label : s29Picked) + '）';
    hint = (current && current === s29Picked)
      ? '当前已是「' + (pickedTier ? pickedTier.label : s29Picked) + '」，再次提交不会变更状态'
      : '提交后窗口状态变为「预算中」，金额写入预算书版本';
  }

  btn.disabled = disabled;
  btn.textContent = text;
  btn.className = 'btn' + (disabled ? ' disabled' : '');
  if (hintBox) hintBox.textContent = hint;
}

async function decideTier(el) {
  const btn = $('#s29-confirm', el);
  const errBox = $('#s29-err', el);
  const ctx = S29_CTX;
  if (!ctx || !ctx.code) { showErr(errBox, '缺少项目组上下文，请刷新重试'); return; }
  if (!s29Picked) { showErr(errBox, '请先选择一档'); return; }

  const oldText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '提交中…'; }
  showErr(errBox, '');

  try {
    const r = await api('/api/v2/budget/window/' + encodeURIComponent(ctx.code) + '/tier', {
      method: 'POST',
      body: { tierKey: s29Picked },
    });
    // 不伪造成功：只有 2xx 才走到这里
    if (r && r.changed === false) {
      toast('当前已是「' + (r.tierLabel || s29Picked) + '」，无需变更');
    } else {
      toast('已定档：' + ((r && r.tierLabel) || s29Picked) + '，窗口状态转为「预算中」');
    }
    resetCtx();                 // 组上下文可能带旧状态，清掉重取
    await loadTiers(el);        // 重新拉窗口，status/tierKey 会更新
  } catch (e) {
    if (e && e.status === 401) return;   // api.js 已清 token 并回登录屏
    showErr(errBox, tierErrText(e));
    if (btn) { btn.disabled = false; btn.textContent = oldText; updateTierAction(el); }
  }
}

function s29Loading(el) {
  const wrap = $('[data-ov-rows="tiers"]', el);
  if (wrap) wrap.innerHTML = '<div class="tier"><span class="tk"></span><span class="grow"><span class="tn"><span class="ph-load">加载中…</span></span><span class="ts">—</span></span><span class="tp"><span class="ph-load">—</span></span></div>';
  paint(el, 'area', '加载中…', true);
  paint(el, 'area-total', '加载中…', true);
  const ah = $('[data-ov="area-head"]', el);
  if (ah) ah.innerHTML = '<span class="ph-load">加载中…</span>';
  showErr($('#s29-err', el), '');
}

function s29Fail(el) {
  const wrap = $('[data-ov-rows="tiers"]', el);
  if (wrap) wrap.innerHTML = '<div class="tier"><span class="tk"></span><span class="grow"><span class="tn">加载失败</span><span class="ts">点下方刷新重试</span></span></div>';
  paint(el, 'area', '—');
  paint(el, 'area-total', '—');
  const ah = $('[data-ov="area-head"]', el);
  if (ah) ah.innerHTML = '<span class="tag red">加载失败</span>';
}

function renderTierCards(el) {
  const wrap = $('[data-ov-rows="tiers"]', el);
  if (!wrap) return;
  if (!S29_TIERS.length) { wrap.innerHTML = emptyRow('暂无档位数据'); return; }
  wrap.innerHTML = S29_TIERS.map(function (t) {
    const on = s29Picked === t.key ? ' on' : '';
    const price = '¥' + fmtNum(t.unitPriceTarget) + '–' + fmtNum(t.unitPriceInitial) + '/㎡';
    const cnt = t.counts ? ('材料 ' + t.counts.material + ' · 劳务 ' + t.counts.labor + ' · 图纸 ' + t.counts.drawings) : '';
    return '<div class="tier' + on + '" data-tier="' + esc(t.key) + '">'
      + '<span class="tk">' + (on ? '✓' : '') + '</span>'
      + '<span class="grow"><span class="tn">' + esc(t.label || t.key) + '</span>'
      + '<span class="ts">' + esc(price) + (cnt ? ' · ' + esc(cnt) : '') + '</span></span>'
      + '<span class="tp"><b>' + esc(fmtMoney2(t.amountTargetAtBase)) + '</b>'
      + '<span>' + (S29_BASE_AREA ? S29_BASE_AREA + '㎡ 参考' : '') + '</span></span></div>';
  }).join('');
}

function renderArea(el) {
  // 面积：area 为 null 就是「待测量」，不拿 baseArea 冒充真实面积
  paint(el, 'area', S29_AREA === null || S29_AREA === undefined ? '待测量' : S29_AREA + ' ㎡');
  const ah = $('[data-ov="area-head"]', el);
  if (ah) {
    ah.innerHTML = S29_BASE_AREA
      ? '<span class="tag line">参考面积 ' + S29_BASE_AREA + '㎡</span>'
      : '<span class="tag line">—</span>';
  }
  const picked = S29_TIERS.filter(function (t) { return t.key === s29Picked; })[0] || S29_TIERS[0];
  if (!picked) { paint(el, 'area-total', '—'); return; }
  const basis = (S29_AREA === null || S29_AREA === undefined)
    ? (S29_BASE_AREA ? '（按 ' + S29_BASE_AREA + '㎡ 参考）' : '')
    : '';
  // 标明是哪一档的总价，避免「折算总价」看起来像已确定的数字
  // 已定档的档位不再标「预览未提交」
  const isCurrent = S29_WINDOW && String(S29_WINDOW.tierKey || '') === String(picked.key);
  paint(el, 'area-total', (picked.label || picked.key) + ' ' + fmtMoney2(picked.amountTargetAtBase) + basis + (s29Picked && !isCurrent ? ' · 预览未提交' : ''));
  updateTierAction(el);
}

// ============================================================
// 屏 32 · 工程预算书确认（/api/v2/budget/books + approve）
// ------------------------------------------------------------
// 审批流固定顺序 ai → design → manager → owner（不按数据键顺序）。
// 签署按钮由后端 nextStep 驱动，前端不推算；服务端才是真拒绝。
// 四段金额之和必须等于 amountTotal，不等就显式报错（数据完整性）。
// ============================================================
const APPROVAL_STEPS = [
  { key: 'design', label: '设计复核', role: 'DESIGN', btn: '设计复核通过' },
  { key: 'manager', label: '项管审核', role: 'PROJECT_ADMIN', btn: '项管审核通过' },
  { key: 'owner', label: '业主确认', role: 'OWNER', btn: '业主确认并锁定' },
];
const APPROVAL_HEAD = { key: 'ai', label: 'AI 出具', role: 'AI_BUDGET' };   // 首步由 AI 自动出具，不签

let s32Seq = 0;
let s32Bound = false;
let S32_WIN = 'eng_budget';
let S32_WINS = [];
let S32_BOOKS = [];
let S32_MEMBERS = [];
let S32_CTX = null;

function enterBooks(el) {
  if (!el) return;
  if (!s32Bound) {
    s32Bound = true;
    const tabs = $('[data-ov-rows="win-tabs"]', el);
    if (tabs) {
      tabs.addEventListener('click', function (e) {
        const t = e.target.closest ? e.target.closest('[data-win]') : null;
        if (!t) return;
        const w = t.getAttribute('data-win');
        if (!w || w === S32_WIN) return;
        S32_WIN = w;
        loadBooks(el);   // 换窗口重新拉该窗口的预算书
      });
    }
    const sign = $('#s32-sign', el);
    if (sign) sign.addEventListener('click', function () { doApprove(el); });
  }
  loadBooks(el);
}

async function loadBooks(el) {
  const seq = ++s32Seq;
  const errBox = $('#s32-err', el);
  s32Loading(el);
  try {
    const ctx = await getCtx();
    if (!ctx.code) throw new Error('当前账号没有可见项目组');
    S32_CTX = ctx;
    const [winRes, memRes] = await Promise.all([
      api('/api/v2/budget/windows', { query: { projectId: ctx.code } }),
      api('/api/groups/' + encodeURIComponent(ctx.code) + '/members').catch(function () { return { items: [] }; }),
    ]);
    S32_WINS = (winRes && Array.isArray(winRes.items)) ? winRes.items : [];
    S32_MEMBERS = (memRes && Array.isArray(memRes.items)) ? memRes.items : [];

    // 默认窗口：优先 eng_budget（若可见），否则第一个可见窗口
    const types = S32_WINS.map(function (w) { return w.windowType; });
    if (types.indexOf(S32_WIN) < 0) S32_WIN = types[0] || 'eng_budget';

    const bookRes = await api('/api/v2/budget/books', { query: { projectId: ctx.code, windowType: S32_WIN } });
    if (seq !== s32Seq) return;
    S32_BOOKS = (bookRes && Array.isArray(bookRes.items)) ? bookRes.items.slice() : [];
    renderTabs(el);
    renderBooks(el);
    showErr(errBox, '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + ctx.code + ' 预算书';
  } catch (e) {
    if (seq !== s32Seq) return;
    if (e && e.status === 401) return;
    if (errBox) showErr(errBox, '加载失败：' + (e && e.message ? e.message : errText(e)));
    s32Fail(el);
  }
}

function s32Loading(el) {
  ['bk-head', 'bk-no', 'bk-ver', 'bk-amount', 'bk-area', 'seg-head', 'seg-basic', 'seg-material', 'seg-labor', 'seg-other', 'ap-head', 'ver-head'].forEach(function (k) {
    const b = $('[data-ov="' + k + '"]', el);
    if (b) b.innerHTML = '<span class="ph-load">加载中…</span>';
  });
  ['approval', 'versions'].forEach(function (k) {
    const c = $('[data-ov-rows="' + k + '"]', el);
    if (c) c.innerHTML = emptyRow('加载中…');
  });
  showErr($('#s32-err', el), '');
  showErr($('#s32-seg-err', el), '');
}

function s32Fail(el) {
  ['bk-head', 'ap-head', 'ver-head'].forEach(function (k) {
    const b = $('[data-ov="' + k + '"]', el);
    if (b) b.innerHTML = '<span class="tag red">加载失败</span>';
  });
  ['approval', 'versions'].forEach(function (k) {
    const c = $('[data-ov-rows="' + k + '"]', el);
    if (c) c.innerHTML = failRows('预算书加载失败');
  });
  const sign = $('#s32-sign', el);
  if (sign) sign.hidden = true;
}

function memberName(userId) {
  const hit = S32_MEMBERS.filter(function (m) { return String(m.userId) === String(userId); })[0];
  if (hit && hit.name) return hit.name;
  // 映射不到就退化成脱敏 userId（绝不显示完整 userId 原文）
  const s = String(userId || '');
  return s ? s.slice(0, 6) + '…' : '—';
}

function renderTabs(el) {
  const box = $('[data-ov-rows="win-tabs"]', el);
  if (!box) return;
  if (!S32_WINS.length) { box.innerHTML = '<span class="tag line">无可见窗口</span>'; return; }
  box.innerHTML = S32_WINS.map(function (w) {
    const on = w.windowType === S32_WIN;
    return '<span class="tag ' + (on ? 'blue' : 'line') + '" data-win="' + esc(w.windowType) + '">'
      + esc(w.windowLabel || w.windowType) + '</span>';
  }).join('');
}

function renderBooks(el) {
  // 版本倒序：最新在上
  const books = S32_BOOKS.slice().sort(function (a, b) { return (Number(b.version) || 0) - (Number(a.version) || 0); });
  const win = S32_WINS.filter(function (w) { return w.windowType === S32_WIN; })[0] || null;

  const bh = $('[data-ov="bk-head"]', el);
  const apHead = $('[data-ov="ap-head"]', el);
  const verHead = $('[data-ov="ver-head"]', el);
  const sign = $('#s32-sign', el);
  const hint = $('[data-ov="s32-hint"]', el);

  // 未定档 / 无预算书：明确空态，不显示任何金额
  if (!books.length) {
    const notDecided = win && !win.exists;
    if (bh) bh.innerHTML = '<span class="tag ' + (notDecided ? 'amber' : 'line') + '">' + (notDecided ? '未定档' : '无预算书') + '</span>';
    ['bk-no', 'bk-ver', 'bk-amount', 'bk-area', 'seg-basic', 'seg-material', 'seg-labor', 'seg-other'].forEach(function (k) { paint(el, k, '—'); });
    const segHead = $('[data-ov="seg-head"]', el);
    if (segHead) segHead.innerHTML = '<span class="tag line">—</span>';
    if (apHead) apHead.innerHTML = '<span class="tag line">—</span>';
    if (verHead) verHead.innerHTML = '<span class="tag line">0 版</span>';
    const ar = $('[data-ov-rows="approval"]', el);
    if (ar) ar.innerHTML = emptyRow(notDecided ? '未定档，无预算书' : '暂无预算书');
    const vr = $('[data-ov-rows="versions"]', el);
    if (vr) vr.innerHTML = emptyRow(notDecided ? '该窗口尚未定档' : '暂无版本');
    if (sign) sign.hidden = true;
    if (hint) hint.textContent = notDecided
      ? '该窗口尚未定档，定档后由 AI 预算员出具预算书'
      : '该窗口暂无预算书';
    showErr($('#s32-seg-err', el), '');
    return;
  }

  const cur = books[0];
  if (bh) bh.innerHTML = '<span class="tag ' + (cur.status === 'CONFIRMED' ? 'green' : 'amber') + '">' + esc(cur.statusLabel || cur.status || '—') + '</span>';
  paint(el, 'bk-no', cur.bookNo || '—');
  paint(el, 'bk-ver', 'v' + (cur.version === undefined ? '—' : cur.version));
  paint(el, 'bk-amount', fmtMoney2(cur.amountTotal));
  const tierLabel = (function () {
    const m = { standard: '标准档', deluxe: '精致档', luxury: '奢华档' };
    return m[cur.tierKey] || cur.tierKey || '—';
  })();
  paint(el, 'bk-area', (cur.area === null || cur.area === undefined ? '面积待测量' : cur.area + '㎡') + ' · ' + tierLabel);

  // ---- 金额构成 + 恒等校验 ----
  const seg = cur.segments || {};
  const parts = ['basic', 'material', 'labor', 'other'].map(function (k) { return Number(seg[k]) || 0; });
  paint(el, 'seg-basic', fmtMoney2(seg.basic));
  paint(el, 'seg-material', fmtMoney2(seg.material));
  paint(el, 'seg-labor', fmtMoney2(seg.labor));
  paint(el, 'seg-other', fmtMoney2(seg.other));
  const sum = parts.reduce(function (a, b) { return a + b; }, 0);
  const total = Number(cur.amountTotal) || 0;
  const segHead = $('[data-ov="seg-head"]', el);
  const segErr = $('#s32-seg-err', el);
  if (sum !== total) {
    if (segHead) segHead.innerHTML = '<span class="tag red">不平</span>';
    showErr(segErr, '金额构成校验失败：四段之和 ' + fmtMoney2(sum) + ' ≠ 总额 ' + fmtMoney2(total) + '，请报后端核对');
  } else {
    if (segHead) segHead.innerHTML = '<span class="tag green">合计相符</span>';
    showErr(segErr, '');
  }

  // ---- 审批流（固定顺序 ai → design → manager → owner）----
  const ap = cur.approval || {};
  const rows = [APPROVAL_HEAD].concat(APPROVAL_STEPS);
  const ar = $('[data-ov-rows="approval"]', el);
  if (ar) {
    ar.innerHTML = rows.map(function (s) {
      const rec = ap[s.key];
      const done = !!(rec && rec.by);
      const who = done ? memberName(rec.by) : '待签';
      const when = done ? fmtTime(rec.at) : '';
      return '<div class="sk-check"><span class="box">' + (done ? '✓' : '') + '</span>'
        + '<span class="nm">' + esc(s.label) + '</span>'
        + '<span class="rv">' + (done ? esc(who + ' · ' + when) : '<span class="ph-load">待签</span>') + '</span></div>';
    }).join('');
  }
  const signedCount = rows.filter(function (s) { return ap[s.key] && ap[s.key].by; }).length;
  if (apHead) apHead.innerHTML = '<span class="tag ' + (signedCount === rows.length ? 'green' : 'amber') + '">' + signedCount + ' / ' + rows.length + '</span>';

  // ---- 版本历史（倒序，标注当前确认版）----
  if (verHead) verHead.innerHTML = '<span class="tag line">' + books.length + ' 版</span>';
  const vr = $('[data-ov-rows="versions"]', el);
  if (vr) {
    vr.innerHTML = books.map(function (b) {
      const isCur = b.id === cur.id;
      return '<div class="sk-row"><span class="rk">v' + esc(b.version) + ' · ' + esc(b.bookNo || '') + '</span>'
        + '<span class="rv">' + esc(b.statusLabel || b.status || '—')
        + (isCur ? ' · <b>当前</b>' : '') + '</span></div>';
    }).join('');
  }

  // ---- 签署按钮：由 nextStep 驱动 ----
  renderSignButton(el, cur);
}

// GET /api/v2/budget/books 现在会返回 nextStep（自 34ef931 起，与 POST approve 同源）。
// pendingStepOf 仅作为「字段缺失」时的兜底，不再参与正常判定。
//
// 【为什么不能用 `book.nextStep || pendingStepOf(book)`】
// 服务端用 null 表示「这版已经没有任何事要做」（VOID / SUPERSEDED / LOCKED / 四步齐），
// 而 null 是 falsy，`||` 会掉进兜底重新推导：
//   · 一本签了 design/manager 两步就被作废的书，兜底推出 owner
//   · 于是 VOID 的书上又长出「待业主签署」按钮，点下去 409
// 正确写法是只有 `undefined`（字段根本不存在）才兜底，null 要当作权威结论。
function pendingStepOf(book) {
  // 与后端 BUDGET_APPROVAL_STEPS = ['design','manager','owner'] 对齐：
  // ai 步在出稿时就已自动写入，不属于人工待签，放进来会推出一个永远签不到的步骤。
  const ORDER = ['design', 'manager', 'owner'];
  const ap = (book && book.approval) || {};
  for (let i = 0; i < ORDER.length; i++) {
    const rec = ap[ORDER[i]];
    if (!rec || !rec.at) return ORDER[i];
  }
  return null;
}

const BOOK_TERMINAL = ['VOID', 'SUPERSEDED', 'LOCKED'];
const nextStepOf = (book) => (
  book && book.nextStep !== undefined ? book.nextStep : pendingStepOf(book)
);

function renderSignButton(el, book) {
  const sign = $('#s32-sign', el);
  const hint = $('[data-ov="s32-hint"]', el);
  if (!sign) return;

  const next = nextStepOf(book);
  const role = (S32_CTX && S32_CTX.role) || '';

  // 终态书一律不显示签署按钮：作废/被取代/已锁定都不该再有人签
  if (BOOK_TERMINAL.includes(String(book.status)) || !next) {
    sign.hidden = true;
    if (hint) hint.textContent = BOOK_TERMINAL.includes(String(book.status))
      ? '该版本已' + (book.status === 'VOID' ? '作废' : book.status === 'SUPERSEDED' ? '被后继版本取代' : '锁定归档') + '，不可再签署'
      : '已完成全部审批，预算书已确认锁定（改档/改金额需新建版本重走流程）';
    return;
  }

  if (book.status === 'CONFIRMED') {
    sign.hidden = true;
    if (hint) hint.textContent = '已完成全部审批，预算书已确认锁定（改档/改金额需新建版本重走流程）';
    return;
  }

  const step = APPROVAL_STEPS.filter(function (s) { return s.key === next; })[0];
  if (!step) {
    sign.hidden = true;
    if (hint) hint.textContent = '当前步骤「' + next + '」未在前端定义';
    return;
  }

  sign.hidden = false;
  const mine = role === step.role;
  sign.textContent = step.btn + (mine ? '' : '（需' + step.label + '角色）');
  sign.disabled = !mine;
  sign.className = 'btn' + (mine ? '' : ' disabled');
  if (hint) {
    hint.textContent = mine
      ? '当前待签步骤：' + step.label + '，签署后流转到下一步'
      : '当前待签步骤：' + step.label + '（需 ' + step.role + ' 角色，当前是 ' + (role || '—') + '）';
  }
}

async function doApprove(el) {
  const sign = $('#s32-sign', el);
  const errBox = $('#s32-err', el);
  const books = S32_BOOKS.slice().sort(function (a, b) { return (Number(b.version) || 0) - (Number(a.version) || 0); });
  const cur = books[0];
  if (!cur) return;
  // 与按钮态共用 nextStepOf：null 是服务端的权威结论（终态无待签），不能当缺失去兜底推导，
  // 否则按钮已隐藏、提交仍会自己编出一个步骤去撞 409。
  const next = nextStepOf(cur);
  if (!next) { showErr(errBox, '当前没有待签步骤（可能已全部签署）'); return; }

  const oldText = sign.textContent;
  sign.disabled = true;
  sign.textContent = '提交中…';
  showErr(errBox, '');

  try {
    const r = await api('/api/v2/budget/books/' + encodeURIComponent(cur.id) + '/approve', {
      method: 'POST',
      body: { step: next },
    });
    if (r && r.changed === false) toast('该步骤已签署，无需重复提交');
    else toast('已签署：' + next + (r && r.nextStep ? '，下一步 ' + r.nextStep : '，全部审批完成'));
    resetCtx();
    await loadBooks(el);   // 回读服务端状态，不靠本地推断
  } catch (e) {
    if (e && e.status === 401) return;
    showErr(errBox, '签署失败：' + ((e && e.message) || errText(e)));
    sign.disabled = false;
    sign.textContent = oldText;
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
