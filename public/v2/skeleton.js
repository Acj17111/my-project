/**
 * 48 屏 UI 套件 · v2 前端（路由 + 屏级取数）
 * ------------------------------------------------------------
 * 路由：hash #/s01 ~ #/s48，只渲染当前屏（见 go() / enter()）。
 *
 * 数据：**47 屏已接真实接口**（屏 01~47，enter() 每屏一个分支，共 47 个）；
 *       分支映射到 44 个 enterXxx 函数 —— 屏 33/37 共用 enterNegotiation、
 *       屏 35/38 共用 enterCtrSign、屏 36/39 共用 enterCtrRead（同构屏复用）。
 *       屏 48 是三色灯纯展示组件，无需取数。
 *       每屏调哪些接口，以 index.html 该屏的 data-api 属性为准，
 *       由 `npm run check:v2api` 校验其与后端路由一致。
 *
 * 凭据：登录成功把 token 写 localStorage['ops_token']（见 api.js），刷新后仍有效。
 * 不做：不猜权限、不自己算金额（金额是否可见一律以 moneyVisible 为准）。
 *
 * ⚠️ 本注释曾长期停留在早期状态（「只有 01/16 接数据，其余 46 屏骨架」），
 *    与实际实现不符，已按现状更正。改动屏级取数时请同步更新此段。
 */
import {
  api, login, me, overview, getToken, setToken, clearToken,
  screenOfRole, fmtMoney, myScreens,
} from './api.js';

const TOTAL = 48;

// 需要登录才能看的屏：未登录一律先回 #/s01
const AUTH_SCREENS = ['02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '24', '25', '26', '27', '28', '29', '30', '31', '32', '33', '34', '35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46', '47'];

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

// ---------- 菜单准入（按角色过滤导航） ----------
// 准入表由服务端下发（GET /api/v2/meta/my-screens），不在前端内置：
// 那份表是按 WINDOW_MATRIX 推导的，前端各存一份必然与后端漂移。
//
// 三态：null = 尚未取到（此时不过滤，保持旧行为，避免刷新瞬间菜单闪空）
//       []   = 已确认无任何屏（理论上不会，兜底也不过滤掉全部，见下面判断）
//       [..] = 正常白名单
let allowedScreens = null;

function isScreenAllowed(no) {
  if (allowedScreens === null) return true;      // 未取到：不过滤
  if (!allowedScreens.length) return true;       // 空集合：宁可不过滤，也不把菜单清空
  return allowedScreens.indexOf(parseInt(no, 10)) !== -1;
}

/** 取当前角色可进的屏；失败静默（不打扰用户），保持不过滤 */
function loadAllowedScreens() {
  if (!getToken()) { allowedScreens = null; return Promise.resolve(); }
  return myScreens().then(function (d) {
    const list = (d && d.screens) || [];
    allowedScreens = list.map(Number);
    syncJumpOptions();
  }).catch(function () {
    allowedScreens = null;
  });
}

/** 按准入结果重建 jump 下拉（已过滤掉的屏不再出现） */
function syncJumpOptions() {
  if (!elJump) return;
  const prev = elJump.value;
  elJump.innerHTML = '';
  units.forEach(function (el) {
    const no = el.getAttribute('data-screen');
    if (!isScreenAllowed(no)) return;
    const opt = document.createElement('option');
    opt.value = no;
    opt.textContent = no + ' · ' + titleOf(el);
    elJump.appendChild(opt);
  });
  if (prev) elJump.value = prev;
}

/** 前进/后退时跳过无权屏；无可去方向则返回 null */
function neighborScreen(fromNo, dir) {
  let n = parseInt(fromNo, 10) + dir;
  while (n >= 1 && n <= TOTAL) {
    if (isScreenAllowed(n)) return pad2(n);
    n += dir;
  }
  return null;
}

// ---------- 渲染当前屏 ----------
function render(no, opts) {
  const el = byNo[no];
  if (!el) return;
  const o = opts || {};

  // A2：屏 32 的 30s 自动刷新定时器只跟「当前可见屏」绑定 —— 只要不是屏 32 就摘掉它。
  // 【为什么在 render 这一层统一停】屏的切换入口只有 render()（go / hashchange / step 全走它），
  //   在这里判断比在每个「离开屏 32」的分支里补 clearInterval 更可靠，不会漏。
  //   回来时由 enterBooks() 里的 s32StartPoll 重新起，起之前同样会先清（绝不叠加多个定时器）。
  if (no !== '32') s32StopPoll();

  units.forEach(function (u) { u.hidden = u !== el; });

  if (elCur) elCur.textContent = no;
  const title = titleOf(el);
  if (elTitle) elTitle.textContent = title ? ' · ' + title : '';
  document.title = '屏 ' + no + ' / ' + TOTAL + ' · ' + (title || '48 屏路由骨架');

  const idx = parseInt(no, 10);
  // 前进/后退按「准入后的相邻屏」判断可达性，而不是简单 ±1：
  // 否则监理在屏 24 点「下一屏」会跳到屏 25（它无权进入）并撞 403。
  const prevNo = neighborScreen(no, -1);
  const nextNo = neighborScreen(no, 1);
  if (elPrev) elPrev.disabled = !prevNo;
  if (elNext) elNext.disabled = !nextNo;
  if (elJump && elJump.value !== no) elJump.value = no;

  Array.prototype.forEach.call(el.querySelectorAll('[data-nav]'), function (b) {
    const dir = b.getAttribute('data-nav');
    b.disabled = (dir === 'prev' && !prevNo) || (dir === 'next' && !nextNo);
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
  else if (no === '05') enterCreateGroup(el);
  else if (no === '06') enterRegistrationReview(el);
  else if (no === '07') enterAccounts(el);
  else if (no === '08') enterGroupStart(el);
  else if (no === '09') enterArchives(el);
  else if (no === '10') enterWorkbench(el);
  else if (no === '11') enterMembers(el);
  else if (no === '12') enterContracts(el);
  else if (no === '13') enterQuotes(el);
  else if (no === '14') enterCompletion(el);
  else if (no === '15') enterServiceChat(el);
  else if (no === '16') enterOwnerBoard(el);
  else if (no === '17') enterArchive(el);
  else if (no === '18') enterS18(el);
  else if (no === '19') enterS19(el);
  else if (no === '20') enterS20(el);
  else if (no === '21') enterMessages(el);
  else if (no === '22') enterS22(el);
  else if (no === '23') enterDesign(el);
  else if (no === '24') enterSupervisor(el);
  else if (no === '25') enterS25(el);
  else if (no === '26') enterS26(el);
  else if (no === '27') enterAudit(el);
  else if (no === '28') enterBudgetWindows(el);
  else if (no === '29') enterTiers(el);
  else if (no === '30') enterS30(el);
  else if (no === '31') enterS31(el);
  else if (no === '32') enterBooks(el);
  else if (no === '33') enterSplit(el);
  else if (no === '34') enterNegotiation(el, 's34', 'mat_budget');
  else if (no === '35') enterCtrSign(el, S35);
  else if (no === '36') enterCtrRead(el, S36);
  else if (no === '37') enterNegotiation(el, 's37', 'labor_budget');
  else if (no === '38') enterCtrSign(el, S38);
  else if (no === '39') enterCtrRead(el, S39);
  else if (no === '40') enterStart(el);
  else if (no === '41') enterS41(el);
  else if (no === '42') enterS42(el);
  else if (no === '43') enterS43(el);
  else if (no === '44') enterS44(el);
  else if (no === '45') enterS45(el);
  else if (no === '46') enterMatrix(el);
  else if (no === '47') enterS47(el);
}

function go(no) {
  const target = '#/s' + normalize(no);
  if (window.location.hash === target) render(normalize(no), {});
  else window.location.hash = target;
}

function step(delta) {
  const cur = normalize(readHash() || '01');
  // 跳过无权屏：监理在屏 24 点「下一屏」应到屏 43，而不是撞屏 25 的 403
  const target = neighborScreen(cur, delta);
  if (target) go(parseInt(target, 10));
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
    // 先取准入表再跳转：否则 screenOfRole 给出的屏可能是该角色无权进的，
    // 跳过去会撞 403。await 保证导航按已过滤的白名单计算。
    await loadAllowedScreens();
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
// 【兜底用途，非主数据源】
// 角色中文名的主源是后端 /api/meta 的 roles[].label，统一走 metaRoleLabel(meta, role)。
// 本表只在这些场景兜底：① getMeta() 尚未返回时的首屏同步渲染；
// ② 无权限分支（本屏没有 meta 上下文，且该路径本身即异常态）；
// ③ metaRoleLabel 自身的最末级 fallback。
// 注意：本表 3 项与后端措辞不同（DESIGN 设计/设计师、SUPPLIER 供应商/材料供应商、
// CONTRACTOR 施工方/施工劳务员）—— 因为它们只在兜底时出现，正常路径一律由后端覆盖。
// 若将来要消除这处差异，须改为异步取 meta 或在页面初始化时预填，不要在同步路径里强取。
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
let S02 = { meta: null, role: '', userId: '', group: null, profile: null, mode: 'loading', busy: false };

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
    const res = await Promise.all([api('/api/auth/me'), fetchAllPaged('/api/groups'), getMeta()]);
    if (seq !== s02Seq) return;          // 期间已切屏，丢弃过期响应
    const meRes = res[0] || {};
    const list = res[1] || {};
    const user = meRes.user || {};

    S02.meta = res[2] || null;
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
    // 同优先级时**最新建组优先**，不是编号小的优先。
    // 场景：管理员连续给同一个 PMA 建了两个组（PG-032、PG-033），两个都带未用验证码。
    // 按编号升序会一直显示先建的 PG-032，PMA 刚拿到手的 PG-033 永远看不到 ——
    // 而新码是刚下发的、还在 24h 有效期内，此刻最可能需要处理的就是它。
    const ta = Date.parse(a.createdAt || '') || 0;
    const tb = Date.parse(b.createdAt || '') || 0;
    if (tb !== ta) return tb - ta;
    return String(b.code || '').localeCompare(String(a.code || ''));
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
    const roleLabel = metaRoleLabel(S02.meta, S02.role);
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
// 屏 05 · 新建空置项目组（POST /api/v2/admin/groups）
// ------------------------------------------------------------
// 【验证码只此一次】后端把明文存在 registration.code，但 groupRegistrationSummary() 只下发
// hasPendingCode 布尔，任何读接口都取不回明文 —— 唯一一次拿到明文就是这次 POST 的响应。
// 所以建完必须**留屏**展示 + 提供复制，绝不自动跳走，也不承诺「稍后在某处还能再查」。
// 【组号不预测】编号由后端「现有最大 PG 序号 +1 且跳过 id 冲突」生成；提交前只写「提交后生成」，
// 不摆一个会被后端改掉的假数字。
// 【角色门禁】仅 ADMIN。非 ADMIN 只渲染无权限卡片，表单与按钮不出现在可见区（照屏 28 三分支写法）。
// ============================================================
const S05_ERR_TEXT = {
  INVALID_PROJECT_ADMIN: '该账号不是项目管理员（PROJECT_ADMIN）。请填 pma001 这类登录名，或账号 id（gacct-pma-001）',
  INVALID_OWNER: '业主账号无效：ownerId 必须指向一个业主（OWNER）账号；没有业主就先留空',
  PERMISSION_DENIED: '仅平台管理员可创建项目组',
  GROUP_SUSPENDED: '项目组已停组，暂不能变更',
  GROUP_NOT_FOUND: '项目组不存在，请刷新后重试',
};

function s05ErrText(e) {
  const code = e && e.code;
  if (code && S05_ERR_TEXT[code]) return S05_ERR_TEXT[code];
  return (e && e.message) || '创建失败，请稍后重试';
}

// 复用屏 02 的文本写入（loading=true 用灰字占位），三屏共用，避免再写一份同样的 6 行
function sTxt(el, key, text, loading) { s02Paint(el, key, text, loading); }

// 复制验证码：优先 Clipboard API（127.0.0.1 属安全上下文），失败退 textarea + execCommand
function copyText(text) {
  const t = String(text || '');
  if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(t);
  return new Promise(function (resolve, reject) {
    try {
      const ta = document.createElement('textarea');
      ta.value = t;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand && document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) resolve(); else reject(new Error('copy unavailable'));
    } catch (err) { reject(err); }
  });
}

let s05Seq = 0;
let s05Bound = false;
// token 记下「这串验证码是哪个会话看到的」：换账号后不继承上一个管理员建组留下的明文
let S05 = { meta: null, role: '', total: 0, mode: 'loading', busy: false, created: null, token: '' };

function enterCreateGroup(el) {
  if (!el) return;
  if (!s05Bound) { s05Bound = true; bindS05(el); }
  loadS05(el);
}

function bindS05(el) {
  const create = $('#s05-create', el);
  if (create) {
    create.addEventListener('click', function () {
      if (S05.mode === 'fail') loadS05(el);
      else submitS05(el);
    });
  }
  const again = $('#s05-again', el);
  if (again) again.addEventListener('click', function () { resetS05Form(el); });

  const copy = $('#s05-copy', el);
  if (copy) {
    copy.addEventListener('click', function () {
      const code = S05.created && S05.created.activationCode;
      if (!code) return;
      copyText(code).then(function () {
        toast('验证码已复制，请尽快转告项目管理员');
      }).catch(function () {
        toast('复制失败，请手工抄写：' + code);
      });
    });
  }

  ['#s05-pma', '#s05-owner', '#s05-name', '#s05-region'].forEach(function (sel) {
    const inp = $(sel, el);
    if (!inp) return;
    inp.addEventListener('input', function () { showErr($('#s05-err', el), ''); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); submitS05(el); }
    });
  });
}

function resetS05Form(el) {
  S05.created = null;
  S05.token = '';
  S05.mode = 'form';
  ['#s05-pma', '#s05-owner', '#s05-name', '#s05-region'].forEach(function (sel) {
    const inp = $(sel, el);
    if (inp) inp.value = '';
  });
  renderS05(el);
  showErr($('#s05-err', el), '');
  s02Focus(el, '#s05-pma');
}

async function loadS05(el) {
  const seq = ++s05Seq;
  S05.busy = false;
  s05Loading(el);

  try {
    const res = await Promise.all([api('/api/auth/me'), fetchAllPaged('/api/groups'), getMeta()]);
    if (seq !== s05Seq) return;
    const user = (res[0] && res[0].user) || {};
    S05.meta = res[2] || null;
    S05.role = String(user.role || '');
    S05.total = Number(res[1] && res[1].total) || 0;
    // 换会话就丢掉上一个管理员看到的明文验证码（同一标签页换号也不会继承）
    if (S05.created && S05.token !== getToken()) S05.created = null;
    S05.mode = S05.role !== 'ADMIN' ? 'perm' : (S05.created ? 'result' : 'form');

    renderS05(el);
    showErr($('#s05-err', el), '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · /api/groups';
  } catch (e) {
    if (seq !== s05Seq) return;
    if (e && e.status === 401) return;
    S05.mode = 'fail';
    renderS05(el);
    showErr($('#s05-err', el), '加载失败：' + errText(e));
    const st = $('.status .st-right', el);
    if (st) st.textContent = '加载失败';
  }
}

function s05Loading(el) {
  S05.mode = 'loading';
  S05.busy = false;
  const form = $('#s05-form-card', el);
  const perm = $('#s05-branch-perm', el);
  const result = $('#s05-result', el);
  const banner = $('#s05-next-banner', el);
  if (perm) perm.hidden = true;
  if (result) result.hidden = true;
  if (banner) banner.hidden = true;
  if (form) form.hidden = false;
  sTxt(el, 's05-form-tag', '加载中…', true);
  sTxt(el, 's05-plan-code', '加载中…', true);
  sTxt(el, 's05-plan-status', '加载中…', true);
  const create = $('#s05-create', el);
  if (create) { create.hidden = false; create.disabled = true; create.className = 'btn disabled'; create.textContent = '加载中…'; }
  const again = $('#s05-again', el);
  if (again) again.hidden = true;
  const actions = $('.actions', el);
  if (actions) actions.hidden = false;
  sTxt(el, 's05-hint', '正在读取账号与项目组…', true);
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
  showErr($('#s05-err', el), '');
}

function renderS05(el) {
  const mode = S05.mode;
  const created = S05.created;
  const form = $('#s05-form-card', el);
  const perm = $('#s05-branch-perm', el);
  const result = $('#s05-result', el);
  const banner = $('#s05-next-banner', el);
  const create = $('#s05-create', el);
  const again = $('#s05-again', el);
  // 非 ADMIN 时底部动作条里一个按钮都不该有；空的 .actions 仍会占一条白底，
  // 所以整条一起隐藏（不是只藏按钮）
  const actions = $('.actions', el);
  if (actions) actions.hidden = mode === 'perm';

  if (perm) perm.hidden = mode !== 'perm';
  if (form) form.hidden = mode === 'perm' || mode === 'result' || mode === 'fail';
  if (result) result.hidden = mode !== 'result';

  if (mode === 'perm') {
    const label = metaRoleLabel(S05.meta, S05.role);
    sTxt(el, 's05-perm-text',
      '本屏仅平台系统管理员可用。当前登录角色：' + label + '（' + (S05.role || '—') + '）。'
      + '新建项目组会同时写入组、席位与账号归属，只对管理员开放。');
  }

  if (mode === 'form' || mode === 'loading') {
    sTxt(el, 's05-form-tag', '共 ' + S05.total + ' 组');
    sTxt(el, 's05-plan-code', '提交后生成');
    sTxt(el, 's05-plan-status', 'DRAFT 建组中 · 不占席位');
  }

  if (mode === 'result' && created) {
    const g = created.group || {};
    const r = g.registration || {};
    const tag = $('[data-ov="s05-result-tag"]', el);
    if (tag) tag.innerHTML = '<span class="tag green">' + esc(g.statusLabel || g.status || 'DRAFT') + '</span>';
    sTxt(el, 's05-r-code', g.code || '—');
    sTxt(el, 's05-r-name', g.name || '—');
    sTxt(el, 's05-r-pma', created.pmaInput || '—');
    sTxt(el, 's05-r-exp', fmtDateTime(r.codeExpiresAt));
    sTxt(el, 's05-r-status', (g.statusLabel || g.status || 'DRAFT') + ' · 未激活（无席位到岗）');
    sTxt(el, 's05-r-codev', created.activationCode || '—');
    if (banner) {
      // 横幅内容在这里重建：上面的 loading / fail 分支只隐藏不清空，避免把静态模板删掉
      banner.className = 'banner amber';
      banner.hidden = false;
      banner.innerHTML = '<span class="bico">下一步</span><span class="grow"><b>请把验证码转告 '
        + esc(created.pmaInput || '项目管理员') + '，由他在屏 02 完成激活</b>'
        + '<span>激活后由该管理员填写项目全名 / 地址 / 楼层 / 面积并提交立项，'
        + '再由平台在屏 06 审核、屏 08 启动。</span></span>';
    }
    if (create) create.hidden = true;
    if (again) again.hidden = false;
    sTxt(el, 's05-hint', '验证码只在这里出现一次（审计日志也不记明文）；离开本屏后无法再次查看。');
  } else if (mode === 'form') {
    if (banner) banner.hidden = true;
    if (create) { create.hidden = false; create.disabled = false; create.className = 'btn'; create.textContent = '创建并下发验证码'; }
    if (again) again.hidden = true;
    sTxt(el, 's05-hint', '建组即下发一次性验证码；创建后请当场把 6 位码转告该组项目管理员，由他在屏 02 激活。');
  } else if (mode === 'fail') {
    if (banner) banner.hidden = true;
    if (again) again.hidden = true;
    if (create) { create.hidden = false; create.disabled = false; create.className = 'btn'; create.textContent = '重新加载'; }
    sTxt(el, 's05-hint', '加载失败：请确认本地服务在运行，点「重新加载」重试');
  } else if (mode === 'perm') {
    if (banner) banner.hidden = true;
    if (create) create.hidden = true;
    if (again) again.hidden = true;
    sTxt(el, 's05-hint', '角色不符：非平台管理员无法新建项目组，本屏不渲染表单');
  }
}

async function submitS05(el) {
  if (S05.busy || S05.mode !== 'form') return;
  const errBox = $('#s05-err', el);
  const pma = s02Val(el, '#s05-pma');
  const owner = s02Val(el, '#s05-owner');
  const name = s02Val(el, '#s05-name');
  const region = s02Val(el, '#s05-region');

  if (!pma) {
    showErr(errBox, '请填写绑定的项目管理员登录名（如 pma001）');
    s02Focus(el, '#s05-pma');
    return;
  }

  // 只送有值的可选字段：空串会被后端当成「显式给了个空名称」，不如不给
  const body = { projectAdminId: pma };
  if (owner) body.ownerId = owner;
  if (name) body.name = name;
  if (region) body.region = region;

  const seq = s05Seq;
  S05.busy = true;
  const btn = $('#s05-create', el);
  if (btn) { btn.disabled = true; btn.className = 'btn disabled'; btn.textContent = '创建中…'; }
  showErr(errBox, '');

  try {
    const res = await api('/api/v2/admin/groups', { method: 'POST', body });
    if (seq !== s05Seq) return;
    S05.busy = false;
    S05.created = {
      group: (res && res.group) || null,
      activationCode: (res && res.activationCode) || '',
      pmaInput: pma,
    };
    S05.token = getToken();
    S05.total += 1;
    S05.mode = 'result';
    renderS05(el);

    const code = (res && res.group && res.group.code) || '项目组';
    const st = $('.status .st-right', el);
    if (st) st.textContent = '已创建 · ' + code;
    toast('已创建 ' + code + '，验证码仅显示一次');
  } catch (e) {
    if (seq !== s05Seq) return;
    S05.busy = false;
    if (e && e.status === 401) return;
    // 只回滚按钮：输入值原样保留，一次失败不该让管理员重填四个字段
    if (btn) { btn.disabled = false; btn.className = 'btn'; btn.textContent = '创建并下发验证码'; }
    showErr(errBox, s05ErrText(e));
  }
}

// ============================================================
// 屏 06 · 立项资料审核（POST /api/v2/admin/groups/{code}/review）
// ------------------------------------------------------------
// 【判据只有一条】status=DRAFT 且 registration.reviewStatus=PENDING。
// 通过 ≠ 开工：APPROVED 只写 registration，组仍是 DRAFT，启动是屏 08 的事，本屏不越界。
// 【提交次数要单独取】GET /groups 的 registration 是 4 字段保密裁剪（activatedAt / submittedAt /
// reviewStatus / hasPendingCode），没有 submitCount 也没有 profile。所以待审项逐条调一次
// GET /api/v2/group/registration —— 待审队列正常是 0~2 项，代价可忽略；0 项时一次都不发。
// 【驳回意见必填】前端先挡一层（空意见等于让人盲改），后端仍会 400 NOTE_REQUIRED，两层都要接住。
// ============================================================
const S06_ERR_TEXT = {
  NOT_PENDING_REVIEW: '该组立项资料不在待审核状态（可能刚被处理或已审结），已为你刷新列表',
  INVALID_DECISION: '审核结论无效（仅支持 APPROVED / REJECTED），请刷新后重试',
  NOTE_REQUIRED: '驳回必须填写审核意见，请写清要改哪一项',
  PERMISSION_DENIED: '仅平台管理员可审核立项资料',
  GROUP_SUSPENDED: '项目组已停组，暂不能审核立项资料',
  GROUP_NOT_FOUND: '项目组不存在，请刷新后重试',
};

function s06ErrText(e) {
  const code = e && e.code;
  if (code && S06_ERR_TEXT[code]) return S06_ERR_TEXT[code];
  return (e && e.message) || '操作失败，请稍后重试';
}

let s06Seq = 0;
let s06Bound = false;
let S06 = { meta: null,
  role: '', pending: [], approvedCount: 0, details: {}, selected: '',
  rejectOpen: false, busy: false, mode: 'loading', banner: null,
};

function enterRegistrationReview(el) {
  if (!el) return;
  if (!s06Bound) { s06Bound = true; bindS06(el); }
  loadS06(el);
}

function bindS06(el) {
  const reload = $('#s06-reload', el);
  if (reload) reload.addEventListener('click', function () { S06.banner = null; loadS06(el); });

  const list = $('[data-ov-rows="s06-list"]', el);
  if (list) {
    list.addEventListener('click', function (e) {
      const row = e.target.closest ? e.target.closest('[data-code]') : null;
      if (!row) return;
      pickS06(el, row.getAttribute('data-code'));
    });
  }

  const approve = $('#s06-approve', el);
  if (approve) approve.addEventListener('click', function () { reviewS06(el, 'APPROVED'); });

  const reject = $('#s06-reject', el);
  if (reject) {
    reject.addEventListener('click', function () {
      S06.rejectOpen = true;
      renderS06(el);
      s02Focus(el, '#s06-note');
    });
  }

  const cancel = $('#s06-reject-cancel', el);
  if (cancel) {
    cancel.addEventListener('click', function () {
      S06.rejectOpen = false;
      const n = $('#s06-note', el);
      if (n) n.value = '';
      renderS06(el);
      showErr($('#s06-err', el), '');
    });
  }

  const submitReject = $('#s06-reject-submit', el);
  if (submitReject) submitReject.addEventListener('click', function () { reviewS06(el, 'REJECTED'); });

  const note = $('#s06-note', el);
  if (note) {
    note.addEventListener('input', function () { showErr($('#s06-err', el), ''); });
    note.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); reviewS06(el, 'REJECTED'); }
    });
  }
}

async function loadS06(el) {
  const seq = ++s06Seq;
  S06.busy = false;
  S06.rejectOpen = false;
  s06Loading(el);

  try {
    const [meRes, metaRes] = await Promise.all([api('/api/auth/me'), getMeta()]);
    if (seq !== s06Seq) return;
    const user = (meRes && meRes.user) || {};
    S06.meta = metaRes || null;
    S06.role = String(user.role || '');

    if (S06.role !== 'ADMIN') {
      S06.pending = [];
      S06.details = {};
      S06.selected = '';
      S06.mode = 'perm';
      renderS06(el);
      showErr($('#s06-err', el), '');
      const stp = $('.status .st-right', el);
      if (stp) stp.textContent = '无权限 · ' + (S06.role || '未知角色');
      return;
    }

    const list = await fetchAllPaged('/api/groups');
    if (seq !== s06Seq) return;
    const items = Array.isArray(list.items) ? list.items : [];
    const regOf = function (g) { return String((g && g.registration && g.registration.reviewStatus) || ''); };
    S06.pending = items.filter(function (g) { return g && g.status === 'DRAFT' && regOf(g) === 'PENDING'; });
    S06.approvedCount = items.filter(function (g) { return g && g.status === 'DRAFT' && regOf(g) === 'APPROVED'; }).length;
    S06.selected = '';
    S06.details = {};

    await loadS06Details(S06.pending, seq);
    if (seq !== s06Seq) return;

    S06.mode = S06.pending.length ? 'list' : 'empty';
    renderS06(el);
    showErr($('#s06-err', el), '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + S06.pending.length + ' 项待审核';
  } catch (e) {
    if (seq !== s06Seq) return;
    if (e && e.status === 401) return;
    S06.mode = 'fail';
    renderS06(el);
    showErr($('#s06-err', el), '加载失败：' + errText(e));
    const st = $('.status .st-right', el);
    if (st) st.textContent = '加载失败';
  }
}

// 待审项逐条取明细（submitCount / profile / reviewNote）。每批 5 条并发；
// 单条失败只让那一项退回「—」，不把整屏拖进错误态（它仍可被审核，只是明细不全）。
async function loadS06Details(list, seq) {
  const CHUNK = 5;
  for (let i = 0; i < list.length; i += CHUNK) {
    const slice = list.slice(i, i + CHUNK);
    const res = await Promise.all(slice.map(function (g) {
      return api('/api/v2/group/registration?groupCode=' + encodeURIComponent(g.code))
        .then(function (r) { return (r && r.registration) || {}; })
        .catch(function () { return null; });
    }));
    if (seq !== s06Seq) return;
    res.forEach(function (r, j) { if (r) S06.details[slice[j].code] = r; });
  }
}

async function pickS06(el, code) {
  if (!code) return;
  S06.selected = code;
  S06.rejectOpen = false;
  renderS06(el);
  showErr($('#s06-err', el), '');
  if (S06.details[code]) return;     // 列表加载时已取到，直接用

  // 上次取明细失败（或该项是刚出现的）：点开时再取一次
  try {
    const r = await api('/api/v2/group/registration?groupCode=' + encodeURIComponent(code));
    S06.details[code] = (r && r.registration) || {};
    if (S06.selected === code) renderS06(el);
  } catch (e) {
    if (e && e.status === 401) return;
    showErr($('#s06-err', el), '立项资料读取失败：' + s06ErrText(e));
  }
}

async function reviewS06(el, decision) {
  if (S06.busy) return;
  const errBox = $('#s06-err', el);
  const g = S06.pending.filter(function (x) { return x.code === S06.selected; })[0] || null;
  if (!g) { showErr(errBox, '请先在上方列表中选中一个待审核项目组'); return; }

  let note = '';
  if (decision === 'REJECTED') {
    note = s02Val(el, '#s06-note');
    if (!note) {
      showErr(errBox, '驳回必须填写审核意见，请写清要改哪一项');
      s02Focus(el, '#s06-note');
      return;
    }
  }

  const seq = s06Seq;
  S06.busy = true;
  const btn = $(decision === 'APPROVED' ? '#s06-approve' : '#s06-reject-submit', el);
  const oldText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '提交中…'; }
  showErr(errBox, '');

  try {
    await api('/api/v2/admin/groups/' + encodeURIComponent(g.code) + '/review', {
      method: 'POST',
      body: { decision: decision, note: note || undefined },
    });
    if (seq !== s06Seq) return;
    S06.busy = false;

    // 就地移出待审队列：不整屏重查，避免「刚处理完它又出现在列表里」的错觉
    S06.pending = S06.pending.filter(function (x) { return x.code !== g.code; });
    delete S06.details[g.code];
    if (decision === 'APPROVED') S06.approvedCount += 1;
    S06.selected = '';
    S06.rejectOpen = false;
    S06.mode = S06.pending.length ? 'list' : 'empty';
    S06.banner = decision === 'APPROVED'
      ? { variant: 'green', badge: '已通过', title: g.code + ' 立项已通过', text: '通过 ≠ 开工：可在屏 08 启动该项目组，启动后组才变 ACTIVE' }
      : { variant: 'amber', badge: '已驳回', title: g.code + ' 已驳回，意见已回传', text: '项目管理员可在屏 02 看到该意见；修改后重新提交会再次进入本列表' };
    const n = $('#s06-note', el);
    if (n) n.value = '';

    renderS06(el);
    const st = $('.status .st-right', el);
    if (st) st.textContent = '已处理 · ' + (decision === 'APPROVED' ? '通过' : '驳回');
    toast(decision === 'APPROVED'
      ? (g.code + ' 立项已通过，可在屏 08 启动')
      : (g.code + ' 已驳回，意见已回传'));
  } catch (e) {
    if (seq !== s06Seq) return;
    S06.busy = false;
    if (e && e.status === 401) return;
    if (btn) { btn.disabled = false; btn.textContent = oldText; }
    showErr(errBox, s06ErrText(e));
  }
}

function s06Loading(el) {
  const kpi = $('[data-ov-rows="kpi"]', el);
  if (kpi) {
    kpi.innerHTML = '<div class="cell"><span class="k"><span class="ph-load">待审核</span></span><span class="v"><span class="ph-load">—</span></span></div>'
      + '<div class="cell"><span class="k"><span class="ph-load">待启动</span></span><span class="v"><span class="ph-load">—</span></span></div>';
  }
  const head = $('[data-ov="s06-head"]', el);
  if (head) head.innerHTML = '<span class="ph-load">加载中…</span>';
  const rows = $('[data-ov-rows="s06-list"]', el);
  if (rows) rows.innerHTML = emptyRow('加载中…');
  const listCard = $('#s06-list-card', el);
  if (listCard) listCard.hidden = false;
  const empty = $('#s06-branch-empty', el);
  if (empty) empty.hidden = true;
  const perm = $('#s06-branch-perm', el);
  if (perm) perm.hidden = true;
  const detail = $('#s06-detail', el);
  if (detail) detail.hidden = true;
  const rejectBox = $('#s06-reject-box', el);
  if (rejectBox) rejectBox.hidden = true;
  ['#s06-approve', '#s06-reject'].forEach(function (sel) {
    const b = $(sel, el);
    if (b) b.hidden = true;
  });
  sTxt(el, 's06-hint', '正在读取待审核立项…', true);
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
  showErr($('#s06-err', el), '');
}

function renderS06Banner(el) {
  const box = $('#s06-banner', el);
  if (!box) return;
  const b = S06.banner;
  if (!b) { box.hidden = true; box.innerHTML = ''; return; }
  box.className = 'banner' + (b.variant ? ' ' + b.variant : '');
  box.hidden = false;
  box.innerHTML = '<span class="bico">' + esc(b.badge) + '</span><span class="grow"><b>'
    + esc(b.title) + '</b><span>' + esc(b.text) + '</span></span>';
}

function renderS06(el) {
  const mode = S06.mode;
  const isAdmin = S06.role === 'ADMIN';
  const g = S06.pending.filter(function (x) { return x.code === S06.selected; })[0] || null;
  const d = g ? (S06.details[g.code] || null) : null;

  const perm = $('#s06-branch-perm', el);
  const listCard = $('#s06-list-card', el);
  const empty = $('#s06-branch-empty', el);
  const detail = $('#s06-detail', el);
  const rejectBox = $('#s06-reject-box', el);
  const approve = $('#s06-approve', el);
  const reject = $('#s06-reject', el);

  // ---- KPI：待审核 / 立项已通过待启动（两个数都从本屏正在看的这份列表算） ----
  const kpi = $('[data-ov-rows="kpi"]', el);
  if (kpi) {
    kpi.innerHTML = '<div class="cell"><span class="k">待审核</span><span class="v"><span class="num'
      + (S06.pending.length ? ' num-warn' : '') + '">' + S06.pending.length + '</span></span></div>'
      + '<div class="cell"><span class="k">立项已通过待启动</span><span class="v"><span class="num num-ok">'
      + S06.approvedCount + '</span></span></div>';
  }

  if (perm) perm.hidden = mode !== 'perm';
  if (listCard) listCard.hidden = !isAdmin || !S06.pending.length;
  if (empty) empty.hidden = !(isAdmin && mode === 'empty');
  if (detail) detail.hidden = !(isAdmin && !!g);
  if (rejectBox) rejectBox.hidden = !(isAdmin && !!g && S06.rejectOpen);
  if (approve) approve.hidden = !(isAdmin && !!g && !S06.rejectOpen);
  if (reject) reject.hidden = !(isAdmin && !!g && !S06.rejectOpen);

  if (mode === 'perm') {
    const label = metaRoleLabel(S06.meta, S06.role);
    sTxt(el, 's06-perm-text',
      '本屏仅平台系统管理员可用。当前登录角色：' + label + '（' + (S06.role || '—') + '）。'
      + '审核会写组状态与审核意见，只对管理员开放。');
  }

  // ---- 列表 ----
  const head = $('[data-ov="s06-head"]', el);
  if (head) {
    head.innerHTML = '<span class="tag ' + (S06.pending.length ? 'amber' : 'line') + '">'
      + S06.pending.length + ' 项</span>';
  }
  const rows = $('[data-ov-rows="s06-list"]', el);
  if (rows) {
    if (!S06.pending.length) {
      rows.innerHTML = emptyRow('暂无待审核立项');
    } else {
      rows.innerHTML = S06.pending.map(function (item) {
        const info = S06.details[item.code] || {};
        const n = Number(info.submitCount) || 0;
        const name = (info.profile && info.profile.fullName) || item.name || '—';
        const when = fmtDateTime((item.registration || {}).submittedAt);
        const nth = n > 1 ? ' · 第 ' + n + ' 次提交' : '';
        return '<div class="sk-row sk-pick' + (item.code === S06.selected ? ' on' : '') + '" data-code="' + esc(item.code) + '">'
          + '<span class="grow"><span class="au-l1">' + esc(item.code) + ' · ' + esc(name) + '</span>'
          + '<span class="au-l2">提交 ' + esc(when) + esc(nth) + '</span></span>'
          + '<span class="tag amber">待审</span></div>';
      }).join('');
    }
  }

  // ---- 明细 ----
  if (g && isAdmin) {
    const p = (d && d.profile) || null;
    const n = d ? (Number(d.submitCount) || 0) : 0;
    const dt = $('[data-ov="s06-detail-tag"]', el);
    if (dt) {
      dt.innerHTML = n > 1
        ? '<span class="tag amber">第 ' + n + ' 次提交</span>'
        : '<span class="tag blue">首轮提交</span>';
    }
    sTxt(el, 's06-d-code', g.code || '—');
    sTxt(el, 's06-d-name', (p && p.fullName) || g.name || '—');
    sTxt(el, 's06-d-address', (p && p.address) || '—', !p);
    sTxt(el, 's06-d-floor', (p && p.floor) || '—', !p);
    sTxt(el, 's06-d-area', (p && p.area) ? Number(p.area).toLocaleString('zh-CN') + ' ㎡' : '—', !p);
    sTxt(el, 's06-d-submittedAt', fmtDateTime((g.registration || {}).submittedAt));
    const rn = d ? String(d.reviewNote || '') : '';
    sTxt(el, 's06-d-note', rn || '无（首轮审核）', !d);
  }

  renderS06Banner(el);

  // ---- 底部说明 ----
  let hint = '';
  if (mode === 'perm') hint = '角色不符：非平台管理员无法审核立项资料，本屏不渲染列表与动作';
  else if (mode === 'fail') hint = '加载失败：请确认服务在运行，点「刷新」重试';
  else if (!S06.pending.length) hint = '待审核队列为空是常态：项目管理员在屏 02 提交后才会出现在这里';
  else if (!g) hint = '点上方任一组查看立项资料；通过后该组转入屏 08 待启动';
  else if (S06.rejectOpen) hint = '填写意见后点「确认驳回」；意见会回传给项目管理员，空意见后端会拒绝';
  else hint = '通过 ≠ 开工：通过后组仍是 DRAFT，需在屏 08 启动；驳回必须填写意见';
  sTxt(el, 's06-hint', hint);
}

// ============================================================
// 屏 08 · 项目启动运行（POST /api/v2/admin/groups/{code}/transition {to:'ACTIVE'}）
// ------------------------------------------------------------
// 【判据只有一条】status=DRAFT 且 registration.reviewStatus=APPROVED。
// 「立项通过」和「开工」是两件事：本屏是整条链路上唯一会把组推到 ACTIVE 的地方。
// 【不可逆，所以必须二次确认】DRAFT → ACTIVE 无回退边（PROJECT_TRANSITIONS 里没有反向），
// 故启动前摆一个屏内确认块，把「哪个组、变成什么、不能回退」写清楚，不用 window.confirm。
// 【前置检查不伪造】「管理合同 / 平台租约 / 57 席编制 / 图纸基线」没有聚合端点，
// 本屏只展示唯一可验证的前置条件（立项已通过），不勾四个假勾。
// ============================================================
const S08_ERR_TEXT = {
  INVALID_TRANSITION: '项目组当前状态不是 DRAFT，只有建组阶段可启动（可能已经启动过）',
  REVIEW_NOT_APPROVED: '立项资料尚未通过审核，不能启动项目；请先在屏 06 通过审核',
  INVALID_TARGET: '目标状态非法：本期仅支持 DRAFT → ACTIVE',
  GROUP_SUSPENDED: '项目组已停组，暂不能变更状态',
  PERMISSION_DENIED: '仅平台管理员可启动项目组',
  GROUP_NOT_FOUND: '项目组不存在，请刷新后重试',
};

function s08ErrText(e) {
  const code = e && e.code;
  if (code && S08_ERR_TEXT[code]) return S08_ERR_TEXT[code];
  return (e && e.message) || '启动失败，请稍后重试';
}

let s08Seq = 0;
let s08Bound = false;
let S08 = { meta: null,
  role: '', pending: [], total: 0, details: {}, members: {}, selected: '',
  confirmOpen: false, busy: false, mode: 'loading', banner: null,
};

function enterGroupStart(el) {
  if (!el) return;
  if (!s08Bound) { s08Bound = true; bindS08(el); }
  loadS08(el);
}

function bindS08(el) {
  const reload = $('#s08-reload', el);
  if (reload) reload.addEventListener('click', function () { S08.banner = null; loadS08(el); });

  const list = $('[data-ov-rows="s08-list"]', el);
  if (list) {
    list.addEventListener('click', function (e) {
      const row = e.target.closest ? e.target.closest('[data-code]') : null;
      if (!row) return;
      pickS08(el, row.getAttribute('data-code'));
    });
  }

  const start = $('#s08-start', el);
  if (start) {
    start.addEventListener('click', function () {
      if (!S08.selected) return;
      S08.confirmOpen = true;
      renderS08(el);
    });
  }

  const cancel = $('#s08-cancel', el);
  if (cancel) {
    cancel.addEventListener('click', function () {
      S08.confirmOpen = false;
      renderS08(el);
      showErr($('#s08-err', el), '');
    });
  }

  const ok = $('#s08-confirm-ok', el);
  if (ok) ok.addEventListener('click', function () { doStartS08(el); });
}

async function loadS08(el) {
  const seq = ++s08Seq;
  S08.busy = false;
  S08.confirmOpen = false;
  s08Loading(el);

  try {
    const [meRes, metaRes] = await Promise.all([api('/api/auth/me'), getMeta()]);
    if (seq !== s08Seq) return;
    S08.meta = metaRes || null;
    S08.role = String((meRes && meRes.user && meRes.user.role) || '');

    if (S08.role !== 'ADMIN') {
      S08.pending = [];
      S08.details = {};
      S08.members = {};
      S08.selected = '';
      S08.mode = 'perm';
      renderS08(el);
      showErr($('#s08-err', el), '');
      const stp = $('.status .st-right', el);
      if (stp) stp.textContent = '无权限 · ' + (S08.role || '未知角色');
      return;
    }

    const list = await fetchAllPaged('/api/groups');
    if (seq !== s08Seq) return;
    const items = Array.isArray(list.items) ? list.items : [];
    S08.total = Number(list.total) || items.length;
    S08.pending = items.filter(function (g) {
      return g && g.status === 'DRAFT'
        && String((g.registration && g.registration.reviewStatus) || '') === 'APPROVED';
    });
    S08.selected = '';
    S08.details = {};
    S08.members = {};

    await loadS08Details(S08.pending, seq);
    if (seq !== s08Seq) return;

    S08.mode = S08.pending.length ? 'list' : 'empty';
    renderS08(el);
    showErr($('#s08-err', el), '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + S08.pending.length + ' 项待启动';
  } catch (e) {
    if (seq !== s08Seq) return;
    if (e && e.status === 401) return;
    S08.mode = 'fail';
    renderS08(el);
    showErr($('#s08-err', el), '加载失败：' + errText(e));
    const st = $('.status .st-right', el);
    if (st) st.textContent = '加载失败';
  }
}

// 每项要两份数据：立项资料（registration 明细）+ 项目管理员姓名（groups/{code}/members）。
// 正常态待启动项 0~2 个；单条失败只让该格显示「—」，不影响启动动作本身。
async function loadS08Details(list, seq) {
  const CHUNK = 4;
  for (let i = 0; i < list.length; i += CHUNK) {
    const slice = list.slice(i, i + CHUNK);
    await Promise.all(slice.map(function (g) {
      const reg = api('/api/v2/group/registration?groupCode=' + encodeURIComponent(g.code))
        .then(function (r) { S08.details[g.code] = (r && r.registration) || {}; })
        .catch(function () { /* 明细缺失不阻断启动：明细只用于展示 */ });
      const mem = api('/api/groups/' + encodeURIComponent(g.code) + '/members')
        .then(function (r) { S08.members[g.code] = (r && Array.isArray(r.items)) ? r.items : []; })
        .catch(function () { S08.members[g.code] = []; });
      return Promise.all([reg, mem]);
    }));
    if (seq !== s08Seq) return;
  }
}

function s08PmaName(code) {
  const arr = Array.isArray(S08.members[code]) ? S08.members[code] : [];
  const hit = arr.filter(function (m) { return String(m.role || '') === 'PROJECT_ADMIN'; })[0];
  if (!hit) return '';
  return String(hit.name || hit.userId || '');
}

async function pickS08(el, code) {
  if (!code) return;
  S08.selected = code;
  S08.confirmOpen = false;
  renderS08(el);
  showErr($('#s08-err', el), '');
}

async function doStartS08(el) {
  if (S08.busy) return;
  const errBox = $('#s08-err', el);
  const g = S08.pending.filter(function (x) { return x.code === S08.selected; })[0] || null;
  if (!g) { showErr(errBox, '请先选中一个待启动项目组'); return; }

  const seq = s08Seq;
  S08.busy = true;
  const btn = $('#s08-confirm-ok', el);
  if (btn) { btn.disabled = true; btn.textContent = '启动中…'; }
  showErr(errBox, '');

  try {
    await api('/api/v2/admin/groups/' + encodeURIComponent(g.code) + '/transition', {
      method: 'POST',
      body: { to: 'ACTIVE' },
    });
    if (seq !== s08Seq) return;
    S08.busy = false;
    S08.confirmOpen = false;
    S08.banner = {
      variant: 'green', badge: '已启动',
      title: g.code + ' 已启动，状态 ACTIVE',
      text: '可在屏 04 项目组总览看到；席位与预算窗口自此刻起随组状态生效',
    };
    const st = $('.status .st-right', el);
    if (st) st.textContent = '已启动 · ' + g.code;
    toast(g.code + ' 已启动，可在屏 04 项目组总览看到');
    // 回读服务端：该组已离开「待启动」队列，列表就地刷新（不靠本地删除假装成功）
    await loadS08(el);
  } catch (e) {
    if (seq !== s08Seq) return;
    S08.busy = false;
    if (e && e.status === 401) return;
    if (btn) { btn.disabled = false; btn.textContent = '确认启动'; }
    showErr(errBox, s08ErrText(e));
  }
}

function s08Loading(el) {
  const kpi = $('[data-ov-rows="kpi"]', el);
  if (kpi) {
    kpi.innerHTML = '<div class="cell"><span class="k"><span class="ph-load">待启动</span></span><span class="v"><span class="ph-load">—</span></span></div>'
      + '<div class="cell"><span class="k"><span class="ph-load">项目组总数</span></span><span class="v"><span class="ph-load">—</span></span></div>';
  }
  const head = $('[data-ov="s08-head"]', el);
  if (head) head.innerHTML = '<span class="ph-load">加载中…</span>';
  const rows = $('[data-ov-rows="s08-list"]', el);
  if (rows) rows.innerHTML = emptyRow('加载中…');
  const listCard = $('#s08-list-card', el);
  if (listCard) listCard.hidden = false;
  ['#s08-branch-empty', '#s08-branch-perm', '#s08-detail', '#s08-confirm', '#s08-start'].forEach(function (sel) {
    const b = $(sel, el);
    if (b) b.hidden = true;
  });
  sTxt(el, 's08-hint', '正在读取待启动项目…', true);
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
  showErr($('#s08-err', el), '');
}

function renderS08Banner(el) {
  const box = $('#s08-banner', el);
  if (!box) return;
  const b = S08.banner;
  if (!b) { box.hidden = true; box.innerHTML = ''; return; }
  box.className = 'banner' + (b.variant ? ' ' + b.variant : '');
  box.hidden = false;
  box.innerHTML = '<span class="bico">' + esc(b.badge) + '</span><span class="grow"><b>'
    + esc(b.title) + '</b><span>' + esc(b.text) + '</span></span>';
}

function renderS08(el) {
  const mode = S08.mode;
  const isAdmin = S08.role === 'ADMIN';
  const g = S08.pending.filter(function (x) { return x.code === S08.selected; })[0] || null;
  const d = g ? (S08.details[g.code] || null) : null;

  const perm = $('#s08-branch-perm', el);
  const listCard = $('#s08-list-card', el);
  const empty = $('#s08-branch-empty', el);
  const detail = $('#s08-detail', el);
  const confirm = $('#s08-confirm', el);
  const start = $('#s08-start', el);

  const kpi = $('[data-ov-rows="kpi"]', el);
  if (kpi) {
    kpi.innerHTML = '<div class="cell"><span class="k">待启动</span><span class="v"><span class="num'
      + (S08.pending.length ? ' num-warn' : '') + '">' + S08.pending.length + '</span></span></div>'
      + '<div class="cell"><span class="k">项目组总数</span><span class="v"><span class="num">'
      + S08.total + '</span></span></div>';
  }

  if (perm) perm.hidden = mode !== 'perm';
  if (listCard) listCard.hidden = !isAdmin || !S08.pending.length;
  if (empty) empty.hidden = !(isAdmin && mode === 'empty');
  if (detail) detail.hidden = !(isAdmin && !!g);
  if (confirm) confirm.hidden = !(isAdmin && !!g && S08.confirmOpen);
  if (start) start.hidden = !(isAdmin && !!g && !S08.confirmOpen);

  if (mode === 'perm') {
    const label = metaRoleLabel(S08.meta, S08.role);
    sTxt(el, 's08-perm-text',
      '本屏仅平台系统管理员可用。当前登录角色：' + label + '（' + (S08.role || '—') + '）。'
      + 'DRAFT → ACTIVE 是不可逆的状态变更，只对管理员开放。');
  }

  const head = $('[data-ov="s08-head"]', el);
  if (head) {
    head.innerHTML = '<span class="tag ' + (S08.pending.length ? 'green' : 'line') + '">'
      + S08.pending.length + ' 项</span>';
  }

  const rows = $('[data-ov-rows="s08-list"]', el);
  if (rows) {
    if (!S08.pending.length) {
      rows.innerHTML = emptyRow('暂无待启动项目');
    } else {
      rows.innerHTML = S08.pending.map(function (item) {
        const info = S08.details[item.code] || {};
        const p = info.profile || {};
        const name = p.fullName || item.name || '—';
        const area = p.area ? Number(p.area).toLocaleString('zh-CN') + '㎡' : '面积—';
        const addr = p.address || '地址—';
        const pma = s08PmaName(item.code);
        return '<div class="sk-row sk-pick' + (item.code === S08.selected ? ' on' : '') + '" data-code="' + esc(item.code) + '">'
          + '<span class="grow"><span class="au-l1">' + esc(item.code) + ' · ' + esc(name) + '</span>'
          + '<span class="au-l2">' + esc(addr) + ' · ' + esc(area)
          + (pma ? ' · ' + esc(pma) : '') + '</span></span>'
          + '<span class="tag green">待启动</span></div>';
      }).join('');
    }
  }

  if (g && isAdmin) {
    const p = (d && d.profile) || null;
    const pma = s08PmaName(g.code);
    const dt = $('[data-ov="s08-detail-tag"]', el);
    if (dt) dt.innerHTML = '<span class="tag green">立项已通过</span>';
    sTxt(el, 's08-d-name', (p && p.fullName) || g.name || '—');
    sTxt(el, 's08-d-address', (p && p.address) || '—', !p);
    sTxt(el, 's08-d-floor', (p && p.floor) || '—', !p);
    sTxt(el, 's08-d-area', (p && p.area) ? Number(p.area).toLocaleString('zh-CN') + ' ㎡' : '—', !p);
    sTxt(el, 's08-d-pma', pma || '—', !pma);
    sTxt(el, 's08-d-submittedAt', fmtDateTime((g.registration || {}).submittedAt));

    if (S08.confirmOpen) {
      const nm = (p && p.fullName) || g.name || g.code;
      sTxt(el, 's08-confirm-text',
        g.code + '「' + nm + '」将由 DRAFT 变为 ACTIVE。启动后不可回退，'
        + '席位与预算窗口随之生效；如需停组请走停组流程。');
    }
  }

  renderS08Banner(el);

  let hint = '';
  if (mode === 'perm') hint = '角色不符：非平台管理员无法启动项目组，本屏不渲染列表与动作';
  else if (mode === 'fail') hint = '加载失败：请确认服务在运行，点「刷新」重试';
  else if (!S08.pending.length) hint = '暂无待启动项目，需立项审核通过后才会出现（屏 06 通过后仍为 DRAFT）';
  else if (!g) hint = '点上方任一组查看立项信息；启动前会要求二次确认';
  else if (S08.confirmOpen) hint = '这是不可逆操作：确认后组状态变为 ACTIVE，不可回退';
  else hint = '立项已通过，可启动；启动后该组从本列表消失（状态变 ACTIVE）';
  sTxt(el, 's08-hint', hint);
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
/**
 * 日期格式化：**只接受纯日期 'YYYY-MM-DD'（或取其前 10 位）**，不做时区转换。
 *
 * 【何时该用它 / 何时不该】这是全站时区口径最容易踩的一处，改前先读：
 *   ✓ 该用：progress.planStart / planEnd、warranty.until 这类**本身就是纯日期**的字段。
 *           它们没有时刻、没有时区含义，截前 10 位正好是恒等变换。
 *   ✗ 不该用：任何 **UTC 时间戳**（形如 2026-12-06T16:30:00.000Z）。
 *           直接切片等于把 UTC 当本地时间，北京时间 16:00 之后产生的记录会**日期错一天**，
 *           跨年时**年份错一年**。时间戳请用 fmtLocalDate（只到日）或 fmtLocalDT（到分）。
 *
 * 历史：本函数曾是全站唯一的日期格式化入口，时间戳与纯日期混用，导致大面积显示偏差。
 * 现已按「时间戳走 fmtLocal*、纯日期走 fmtDate」拆分，请勿再把时间戳传进来。
 */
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
  paint(el, 'dw-time', cur ? fmtLocalDate(cur.updatedAt || cur.createdAt) : '—');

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

// 时间戳 → 'MM-DD HH:mm'（审计流水时间，比完整 ISO 可读）
// 【必须是本地时区】原先这里是纯字符串切片，等于按 UTC 显示：
// 后端存 UTC，'2026-12-06T16:30:00Z' 在东八区应是 12-07 00:30，切片却显示 12-06 16:30，
// 整差一天。这与 fmtLocalDT 是同一类 bug（见其注释），此处一并修正。
// 纯日期（无 T）仍走 fmtDate，不做偏移。
function fmtTime(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '—';
  if (!/^\d{4}-\d{2}-\d{2}T/.test(s)) return fmtDate(s);
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return fmtDate(s);   // 脏数据：能认出日期就显示日期
  const d = new Date(t);
  return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
    + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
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
// 屏 07 · 角色准入审核（GET /api/admin/accounts，账号池全集，含 pool 账号；数量随角色扩展增长，不写死）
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
      // size 无硬上限：一次拿全（当前 107 条，随角色扩展增长），前端本地分页 + 本地统计，避免「每页统计不准」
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

  // 按状态分组统计：不把全部账号一律当「待审核」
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
// 屏 09 · 归档查核与一键清理（ADMIN 视角）
// ------------------------------------------------------------
// 【不存在「一键清理」端点，也不需要】
//   封存本身就是「打包 + 清理」的原子操作（shared/flow.js sealProject）：
//     ① 写封存包并回读校验 → ② 写审计 ARCHIVE_SEAL（失败即 fail-closed 中止，不动原资料）
//     → ③ clearProjectCollections → ④ 写 sealedPackages 索引 + 回写 groups.sealedAt
//   所以本屏：打包核验 = POST /api/archive/seal/preview；一键清理 = POST /api/archive/seal
//   （必须带 confirm:'SEAL'）。**绝不自己拼「先删数据再封存」**——那会绕开 fail-closed。
//
// 【12 类是错的】ARCHIVE_TYPES 实际 9 类，本屏按 /api/archives/types 下发的清单渲染。
//
// 【强二次确认】必须手动输入组号（如 PG-001）才解锁执行按钮；执行前先 preview 把
//   「将清空哪些集合 / 多少条 / 多少字节」摆出来。不用「确定/取消」一点就过的弹窗。
//
// 【错误码分开】SEAL_NOT_ELIGIBLE（未满 3 个月等）/ SEAL_ALREADY_DONE /
//   CONFIRM_REQUIRED / AUDIT_WRITE_FAILED(422，必须明说「原资料未被清空」)。
// ============================================================
const S09_COLLECTION_LABEL = {
  archives: '档案', attachments: '附件', dailyArchives: '每日归档', directMessages: '定向私信',
  quotes: '报价清单', contracts: '合同', plans: '计划 / 开工报告', flowSteps: '流程步骤',
  notifications: '通知', calls: '召唤', serviceChats: '客服工单',
};
const S09_REASON_LABEL = {
  ELIGIBLE: '具备封存资格',
  NOT_YET_3_MONTHS: '未满 3 个月（竣工未满 3 个月）',
  NO_COMPLETED_AT: '未记录组级竣工时间',
  INVALID_COMPLETED_AT: '组级竣工时间格式非法',
  SEAL_ALREADY_DONE: '已封存，不能重复封存',
};

let s09Seq = 0;
let s09Bound = false;
let S09 = { meta: null,
  mode: 'loading', role: '', groups: [], code: '', types: [], archives: [],
  preview: null, scanned: null, confirmOpen: false, busy: false, sealed: null,
  trash: { items: [], total: 0, loadedFor: '', busy: false },
};

// ---------- 屏 9 · 档案回收站（软删除配套） ----------
// 后端：GET /api/archives/trash?projectId=  、POST /api/archives/{id}/restore
// 两者都是 ADMIN_ONLY，与本屏其余动作同权，所以不加额外的角色判断。
//
// 不需要 projectId 场景：本屏已有组选择器（S09.code），回收站跟随同一个组。
async function loadS09Trash(el) {
  const code = S09.code;
  if (!code) return;
  S09.trash.busy = true;
  renderS09Trash(el);
  try {
    const d = await api('/api/archives/trash?projectId=' + encodeURIComponent(code));
    S09.trash.items = Array.isArray(d && d.items) ? d.items : [];
    S09.trash.total = Number((d && d.total) || S09.trash.items.length);
    S09.trash.loadedFor = code;
  } catch (e) {
    // 失败不清空旧列表：避免网络抖动时用户以为「回收站空了」
    S09.trash.items = [];
    S09.trash.total = 0;
    showErr($('#s09-err', el), '回收站加载失败：' + errText(e));
  } finally {
    S09.trash.busy = false;
    renderS09Trash(el);
  }
}

function renderS09Trash(el) {
  const totalEl = $('[data-ov="s09-trash-total"]', el);
  if (totalEl) totalEl.textContent = S09.trash.loadedFor === S09.code
    ? String(S09.trash.total) + ' 条' : '—';
  const grpEl = $('[data-ov="s09-trash-group"]', el);
  if (grpEl) grpEl.textContent = S09.code || '—';

  const rows = $('[data-ov-rows="s09-trash"]', el);
  if (!rows) return;
  rows.innerHTML = '';

  if (!S09.code) {
    const r = document.createElement('div');
    r.className = 'sk-row';
    r.innerHTML = '<span class="rk">请先选择项目组</span><span class="rv">—</span>';
    rows.appendChild(r);
    return;
  }
  if (S09.trash.busy) {
    const r = document.createElement('div');
    r.className = 'sk-row';
    r.innerHTML = '<span class="rk">加载中…</span><span class="rv">—</span>';
    rows.appendChild(r);
    return;
  }
  if (!S09.trash.items.length) {
    const r = document.createElement('div');
    r.className = 'sk-row';
    r.innerHTML = '<span class="rk">回收站为空</span><span class="rv">没有已删档案</span>';
    rows.appendChild(r);
    return;
  }
  S09.trash.items.forEach(function (it) {
    const row = document.createElement('div');
    row.className = 'sk-row';
    const left = document.createElement('span');
    left.className = 'rk';
    // 只拼文本节点，不把 title 塞进 innerHTML（档案标题是用户输入，避免 XSS）
    left.textContent = (it.type || '?') + ' · ' + (it.title || it.id || '');
    const right = document.createElement('span');
    right.className = 'rv';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn xs ghost';
    btn.textContent = '恢复';
    btn.addEventListener('click', function () { restoreS09Trash(el, it.id, btn); });
    right.appendChild(btn);
    row.appendChild(left);
    row.appendChild(right);
    rows.appendChild(row);
  });
}

async function restoreS09Trash(el, id, btn) {
  if (!id) return;
  // 恢复是写操作，防连点：按钮先禁用，无论成败最后都靠重新渲染复位
  if (btn) { btn.disabled = true; btn.textContent = '恢复中…'; }
  try {
    await api('/api/archives/' + encodeURIComponent(id) + '/restore', { method: 'POST', body: {} });
    toast('已恢复：' + id);
    await loadS09Trash(el);
    // 档案列表也要刷新 —— 恢复后它应重新出现在「9 类归档包/清理预览」里
    if (typeof loadS09Group === 'function') loadS09Group(el);
  } catch (e) {
    showErr($('#s09-err', el), '恢复失败：' + errText(e));
    if (btn) { btn.disabled = false; btn.textContent = '恢复'; }
  }
}

function enterArchives(el) {
  if (!el) return;
  if (!s09Bound) {
    s09Bound = true;
    const scan = $('#s09-scan', el);
    if (scan) scan.addEventListener('click', function () { runS09Scan(el); });
    const verify = $('#s09-verify', el);
    if (verify) verify.addEventListener('click', function () { verifyS09(el); });
    const clean = $('#s09-clean', el);
    if (clean) clean.addEventListener('click', function () { openS09Confirm(el); });
    const sel = $('#s09-group', el);
    if (sel) {
      sel.addEventListener('change', function () {
        S09.code = String(sel.value || '');
        S09.confirmOpen = false;
        closeS09Confirm(el);
        loadS09Group(el);
        loadS09Trash(el);   // 回收站跟随同一个组切换
      });
    }
    const trashReload = $('#s09-trash-reload', el);
    if (trashReload) trashReload.addEventListener('click', function () { loadS09Trash(el); });
    // 强二次确认：输入必须**逐字符等于组号**才解锁执行按钮。
    // 刻意不做「输入包含 / 忽略大小写」—— 组号是 PG-xxx，大小写固定。
    const cf = $('#s09-confirm', el);
    if (cf) {
      cf.addEventListener('input', function () { syncS09Exec(el); });
      cf.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); if (s09ConfirmMatches(el)) execS09(el); }
      });
    }
    const cancel = $('#s09-cancel', el);
    if (cancel) cancel.addEventListener('click', function () { closeS09Confirm(el); });
    const exec = $('#s09-exec', el);
    if (exec) exec.addEventListener('click', function () { execS09(el); });
  }
  loadS09(el);
}

function s09SetVisible(el, perm, main) {
  const p = $('#s09-branch-perm', el);
  const m = $('#s09-main', el);
  if (p) p.hidden = !perm;
  if (m) m.hidden = !main;
  // 危险动作在无权限时整条隐藏（不是只置灰）。
  // 必须按 id 取底部动作条：#s09-confirm-card 里还有一个 .actions，
  // `$('.actions', el)` 命中的是那个（DOM 顺序在前），会把按钮留在屏幕上。
  const actions = $('#s09-actions', el);
  if (actions) actions.hidden = !!perm;
}

async function loadS09(el) {
  const seq = ++s09Seq;
  const errBox = $('#s09-err', el);
  s09Loading(el);
  try {
    const [meRes, metaRes] = await Promise.all([api('/api/auth/me'), getMeta()]);
    if (seq !== s09Seq) return;
    const user = (meRes && meRes.user) || {};
    const role = String(user.role || '');
    S09.meta = metaRes || null;
    S09.role = role;

    // 角色门禁：本屏是 ADMIN 视角（封存会清空整组业务资料），非管理员不渲染列表与动作
    if (role !== 'ADMIN') {
      S09.mode = 'perm';
      S09.groups = [];
      renderS09(el);
      showErr(errBox, '');
      const st = $('.status .st-right', el);
      if (st) st.textContent = '无权限 · ' + (S02_ROLE_LABEL[role] || role || '未识别角色');
      return;
    }

    // 30 组默认分页只给 20 条 → 必须用 fetchAllPaged 拿全
    const list = await fetchAllPaged('/api/groups');
    if (seq !== s09Seq) return;
    S09.groups = Array.isArray(list.items) ? list.items : [];
    S09.mode = 'ok';
    renderS09GroupPicker(el);

    if (!S09.code || !S09.groups.some(function (g) { return g.code === S09.code; })) {
      S09.code = pickS09Group(S09.groups);
    }
    const sel = $('#s09-group', el);
    if (sel && S09.code) sel.value = S09.code;
    renderS09(el);
    showErr(errBox, '');
    await loadS09Group(el);
    // 回收站与档案列表并行拉：两者互不依赖，串行会让首屏多等一个来回
    loadS09Trash(el);
  } catch (e) {
    if (seq !== s09Seq) return;
    if (e && e.status === 401) return;
    S09.mode = 'fail';
    renderS09(el);
    showErr(errBox, '加载失败：' + (e && e.message ? e.message : errText(e)));
    const st = $('.status .st-right', el);
    if (st) st.textContent = '加载失败';
  }
}

// 默认目标组：优先「看起来已竣工」的组（COMPLETED / WARRANTY / CLOSED），
// 因为封存作业的作业对象就是这些组；其余按组号升序。
function pickS09Group(groups) {
  const arr = (groups || []).slice();
  if (!arr.length) return '';
  const rank = function (g) {
    const s = String(g.groupStatus || g.status || '');
    if (g.sealedAt) return 9;                       // 已封存：只作参考，排最后
    if (g.completedAt) return 0;
    if (s === 'COMPLETED') return 1;
    if (s === 'WARRANTY' || s === 'CLOSED') return 2;
    return 5;
  };
  arr.sort(function (a, b) {
    const d = rank(a) - rank(b);
    if (d) return d;
    return String(a.code).localeCompare(String(b.code));
  });
  return arr[0] ? String(arr[0].code) : '';
}

function renderS09GroupPicker(el) {
  const sel = $('#s09-group', el);
  if (!sel) return;
  const cur = S09.code;
  sel.innerHTML = S09.groups.map(function (g) {
    const st = g.statusLabel || g.status || '';
    const seal = g.sealedAt ? ' · 已封存' : '';
    return '<option value="' + esc(g.code) + '">' + esc(g.code + ' · ' + (g.name || '') + ' · ' + st + seal) + '</option>';
  }).join('');
  if (cur) sel.value = cur;
}

async function loadS09Group(el) {
  const seq = ++s09Seq;
  const errBox = $('#s09-err', el);
  const code = String(S09.code || '');
  if (!code) {
    S09.mode = 'empty';
    renderS09(el);
    sTxt(el, 's09-hint', '暂无可查核的项目组');
    return;
  }
  s09GroupLoading(el);
  try {
    // 三路并发：类型清单（固定 9 类） / 该组档案 / 封存 dry-run 预览
    const res = await Promise.all([
      api('/api/archives/types').catch(function () { return null; }),
      fetchAllPaged('/api/archives', { projectId: code }).catch(function (e) {
        // 已封存的组：普通业务端点一律 410 SEALED，档案列表为空是预期行为（不是错误）
        if (e && (e.status === 410 || e.code === 'SEALED')) return { items: [], total: 0, sealed: true };
        throw e;
      }),
      api('/api/archive/seal/preview', { method: 'POST', body: { projectId: code } }),
    ]);
    if (seq !== s09Seq) return;

    const typesRes = res[0] || {};
    S09.types = Array.isArray(typesRes.items) ? typesRes.items : [];
    S09.archives = Array.isArray(res[1] && res[1].items) ? res[1].items : [];
    S09.archivesTotal = Number(res[1] && res[1].total) || S09.archives.length;
    S09.archivesSealed = !!(res[1] && res[1].sealed);
    S09.preview = res[2] || null;
    S09.mode = 'ok';
    renderS09(el);
    showErr(errBox, '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + code;
  } catch (e) {
    if (seq !== s09Seq) return;
    if (e && e.status === 401) return;
    S09.mode = 'fail';
    renderS09(el);
    showErr(errBox, '加载失败：' + (e && e.message ? e.message : errText(e)));
    const st = $('.status .st-right', el);
    if (st) st.textContent = '加载失败';
  }
}

function s09Loading(el) {
  S09.mode = 'loading';
  s09SetVisible(el, false, true);
  sTxt(el, 's09-perm-text', '正在校验角色…', true);
  ['s09-g-status', 's09-g-completed', 's09-g-eligible-at', 's09-g-eligible',
    's09-k-types', 's09-k-items', 's09-k-bytes', 's09-type-head', 's09-clear-head'].forEach(function (k) {
    paint(el, k, '加载中…', true);
  });
  const t = $('[data-ov-rows="s09-types"]', el);
  if (t) t.innerHTML = emptyRow('加载中…');
  const c = $('[data-ov-rows="s09-clear"]', el);
  if (c) c.innerHTML = emptyRow('加载中…');
  sTxt(el, 's09-hint', '正在读取归档口径与封存资格…', true);
  closeS09Confirm(el);
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
  showErr($('#s09-err', el), '');
}

function s09GroupLoading(el) {
  ['s09-g-status', 's09-g-completed', 's09-g-eligible-at', 's09-g-eligible',
    's09-k-types', 's09-k-items', 's09-k-bytes', 's09-type-head', 's09-clear-head'].forEach(function (k) {
    paint(el, k, '加载中…', true);
  });
  const t = $('[data-ov-rows="s09-types"]', el);
  if (t) t.innerHTML = emptyRow('加载中…');
  const c = $('[data-ov-rows="s09-clear"]', el);
  if (c) c.innerHTML = emptyRow('加载中…');
  showErr($('#s09-err', el), '');
}

function s09FmtBytes(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

function s09ClearSummary(wouldClear) {
  const rows = [];
  const wc = wouldClear || {};
  Object.keys(wc).forEach(function (k) {
    const n = Number(wc[k]) || 0;
    if (n > 0) rows.push({ key: k, label: S09_COLLECTION_LABEL[k] || k, n: n });
  });
  rows.sort(function (a, b) { return b.n - a.n; });
  const total = Object.keys(wc).reduce(function (s, k) { return s + (Number(wc[k]) || 0); }, 0);
  return { rows: rows, total: total };
}

function renderS09(el) {
  const mode = S09.mode;
  const roleLabel = metaRoleLabel(S09.meta, S09.role);

  if (mode === 'perm') {
    s09SetVisible(el, true, false);
    // 非管理员进来时把上一位管理员留下的组列表 / 预览行清掉：
    // 隐藏只是体验层，DOM 里不该继续留着 30 个组号和上一组的清理明细。
    const sel = $('#s09-group', el);
    if (sel) sel.innerHTML = '';
    const t = $('[data-ov-rows="s09-types"]', el);
    if (t) t.innerHTML = '';
    const c = $('[data-ov-rows="s09-clear"]', el);
    if (c) c.innerHTML = '';
    const sc = $('#s09-scan-card', el);
    if (sc) sc.hidden = true;
    // 结果卡里是上一个管理员刚封存出来的包号 / 审计号，非管理员不该在 DOM 里读到
    const res = $('#s09-result', el);
    if (res) res.hidden = true;
    ['s09-r-id', 's09-r-bytes', 's09-r-items', 's09-r-cleared', 's09-r-audit', 's09-r-note'].forEach(function (k) {
      sTxt(el, k, '—');
    });
    const rtag = $('[data-ov="s09-r-tag"]', el);
    if (rtag) rtag.textContent = '—';
    closeS09Confirm(el);
    sTxt(el, 's09-perm-text',
      '本屏仅平台系统管理员可用。当前登录角色：' + roleLabel + '（' + (S09.role || '—') + '）。'
      + '封存会清空整个项目组的业务资料且不可恢复，只对平台系统管理员开放。');
    sTxt(el, 's09-hint', '角色不符：非平台系统管理员无法执行归档封存，本屏不渲染列表与动作。');
    return;
  }
  if (mode !== 'ok') {
    s09SetVisible(el, false, true);
    if (mode === 'fail') {
      ['s09-k-types', 's09-k-items', 's09-k-bytes'].forEach(function (k) { paint(el, k, '失败'); });
      const t = $('[data-ov-rows="s09-types"]', el);
      if (t) t.innerHTML = failRows('归档类型加载失败');
      const c = $('[data-ov-rows="s09-clear"]', el);
      if (c) c.innerHTML = failRows('清理预览加载失败');
      sTxt(el, 's09-hint', '加载失败：请点「打包核验」重试，或确认本地服务在运行');
    } else if (mode === 'empty') {
      sTxt(el, 's09-hint', '暂无可查核的项目组');
    }
    return;
  }

  s09SetVisible(el, false, true);

  const code = S09.code || '—';
  const pv = S09.preview || {};
  const reason = String(pv.reason || '');
  const eligible = pv.eligible === true;

  // ---- 目标组与封存资格 ----
  sTxt(el, 's09-g-status', (pv.groupStatus || '—') + (pv.projectStatus ? ' · 项目 ' + pv.projectStatus : ''));
  sTxt(el, 's09-g-completed', pv.completedAt ? fmtLocalDate(pv.completedAt) : '未记录');
  sTxt(el, 's09-g-eligible-at', pv.eligibleAt ? fmtLocalDate(pv.eligibleAt) : '—');
  const elBox = $('[data-ov="s09-g-eligible"]', el);
  if (elBox) {
    const cls = eligible ? 'green' : (reason === 'SEAL_ALREADY_DONE' ? 'line' : 'amber');
    elBox.innerHTML = '<span class="tag ' + cls + '">' + esc(S09_REASON_LABEL[reason] || reason || '未知') + '</span>';
  }

  // ---- KPI：完整性 / 档案条数 / 预计清理体积 ----
  const typeCount = {};
  S09.archives.forEach(function (a) { if (a && a.type) typeCount[a.type] = (typeCount[a.type] || 0) + 1; });
  const allTypes = S09.types.length ? S09.types : [];
  const have = allTypes.filter(function (t) { return typeCount[t.type] > 0; }).length;
  paint(el, 's09-k-types', (allTypes.length ? have + ' / ' + allTypes.length : String(have)) + ' 类');
  paint(el, 's09-k-items', (Number(S09.archivesTotal) || 0) + ' 条');
  paint(el, 's09-k-bytes', s09FmtBytes(pv.estimatedBytes));

  // ---- 9 类归档包清单（真实 9 类，不凑 12）----
  const typeHead = $('[data-ov="s09-type-head"]', el);
  if (typeHead) {
    typeHead.innerHTML = '<span class="tag ' + (allTypes.length && have === allTypes.length ? 'green' : 'line') + '">'
      + have + ' / ' + (allTypes.length || 9) + ' 类齐备</span>';
  }
  const typeRows = $('[data-ov-rows="s09-types"]', el);
  if (typeRows) {
    if (!allTypes.length) {
      typeRows.innerHTML = emptyRow('类型清单未取到（GET /api/archives/types）');
    } else {
      typeRows.innerHTML = allTypes.map(function (t) {
        const n = typeCount[t.type] || 0;
        return '<div class="sk-check"><span class="box' + (n ? ' on' : '') + '">' + (n ? '✓' : '') + '</span>'
          + '<span class="nm">' + esc(t.label || t.type) + '</span>'
          + '<span class="rv">' + (n
            ? '<span class="tag green">' + n + ' 条</span>'
            : '<span class="tag line">缺</span>') + '</span></div>';
      }).join('');
    }
  }

  // ---- 清理预览（dry-run）----
  const sum = s09ClearSummary(pv.wouldClear);
  const clearHead = $('[data-ov="s09-clear-head"]', el);
  if (clearHead) {
    clearHead.innerHTML = '<span class="tag ' + (sum.total ? 'amber' : 'line') + '">'
      + sum.total + ' 条 · ' + s09FmtBytes(pv.estimatedBytes) + '</span>';
  }
  const clearRows = $('[data-ov-rows="s09-clear"]', el);
  if (clearRows) {
    clearRows.innerHTML = sum.rows.length
      ? sum.rows.map(function (r) {
        return '<div class="sk-row"><span class="rk">' + esc(r.label) + '</span>'
          + '<span class="rv">' + r.n + ' 条</span></div>';
      }).join('')
      : emptyRow('该组已无业务记录（可能已封存）');
  }

  if (S09.archivesSealed) {
    sTxt(el, 's09-hint', '该组已封存：原资料普通端点已不可读（410 SEALED），封存包只经归档索引与审计可查。');
  } else {
    sTxt(el, 's09-hint',
      '当前 ' + code + '：' + (S09_REASON_LABEL[reason] || reason || '资格未知')
      + '；封存将清空上面列出的 ' + sum.total + ' 条记录。执行前会再取一次 preview。');
  }

  // 扫描结果卡
  renderS09Scan(el);
}

function renderS09Scan(el) {
  const card = $('#s09-scan-card', el);
  const sc = S09.scanned;
  if (!card) return;
  if (!sc) { card.hidden = true; return; }
  card.hidden = false;
  const head = $('[data-ov="s09-scan-head"]', el);
  if (head) {
    head.innerHTML = '<span class="tag ' + (sc.candidates.length ? 'green' : 'line') + '">候选 '
      + sc.candidates.length + ' / 扫描 ' + sc.scanned + ' 组</span>';
  }
  const rows = $('[data-ov-rows="s09-scan"]', el);
  if (!rows) return;
  const out = [];
  sc.candidates.slice(0, 5).forEach(function (c) {
    out.push('<div class="sk-row"><span class="rk">' + esc(c) + '</span><span class="rv"><span class="tag green">可封存</span></span></div>');
  });
  if (!sc.candidates.length) {
    out.push('<div class="sk-row"><span class="rk">无具备封存条件的组</span><span class="rv">—</span></div>');
  }
  if (sc.sealed.length) {
    out.push('<div class="sk-row"><span class="rk">已封存</span><span class="rv">' + sc.sealed.length + ' 组</span></div>');
  }
  if (sc.skipped.length) {
    const byReason = {};
    sc.skipped.forEach(function (s) { byReason[s.reason] = (byReason[s.reason] || 0) + 1; });
    Object.keys(byReason).forEach(function (r) {
      out.push('<div class="sk-row"><span class="rk">跳过 · ' + esc(r) + '</span><span class="rv">' + byReason[r] + ' 组</span></div>');
    });
  }
  rows.innerHTML = out.join('');
}

function s09ConfirmMatches(el) {
  const inp = $('#s09-confirm', el);
  return !!inp && String(inp.value || '').trim() === String(S09.code || '');
}

function syncS09Exec(el) {
  const btn = $('#s09-exec', el);
  if (!btn) return;
  const okv = s09ConfirmMatches(el);
  btn.disabled = !okv;
  btn.className = 'btn' + (okv ? '' : ' disabled');
}

function closeS09Confirm(el) {
  S09.confirmOpen = false;
  const card = $('#s09-confirm-card', el);
  if (card) card.hidden = true;
  const inp = $('#s09-confirm', el);
  if (inp) inp.value = '';
  const btn = $('#s09-exec', el);
  if (btn) { btn.disabled = true; btn.className = 'btn disabled'; btn.textContent = '执行封存并清理'; }
  const banner = $('#s09-cf-banner', el);
  if (banner) banner.hidden = true;
  sTxt(el, 's09-cf-tip', '请输入上方项目组编号本身（区分大小写）才可点执行；这是一次性写操作，无「确定/取消」快捷确认。');
}

// 打包核验 = preview（只读）。把「会清哪些集合 / 多少条 / 多少字节 / 是否 eligible」摆给用户看。
async function verifyS09(el) {
  const errBox = $('#s09-err', el);
  const code = String(S09.code || '');
  if (!code) { showErr(errBox, '请先选择目标项目组'); return; }
  const btn = $('#s09-verify', el);
  if (btn) { btn.disabled = true; btn.textContent = '核验中…'; }
  try {
    const pv = await api('/api/archive/seal/preview', { method: 'POST', body: { projectId: code } });
    S09.preview = pv || null;
    renderS09(el);
    showErr(errBox, '');
    const sum = s09ClearSummary(pv && pv.wouldClear);
    toast(pv && pv.eligible
      ? '核验完成：' + code + ' 具备封存资格 · 将清空 ' + sum.total + ' 条 / ' + s09FmtBytes(pv.estimatedBytes)
      : '核验完成：' + code + ' 不具备封存资格（' + (S09_REASON_LABEL[pv && pv.reason] || (pv && pv.reason) || '未知') + '）');
  } catch (e) {
    if (e && e.status === 401) return;
    showErr(errBox, '打包核验失败：' + (e && e.message ? e.message : errText(e)));
    toast('打包核验失败');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '打包核验'; }
  }
}

// 一键清理 = 打开强二次确认（先取一次最新 preview，再要求手打组号）
async function openS09Confirm(el) {
  const errBox = $('#s09-err', el);
  const code = String(S09.code || '');
  if (!code) { showErr(errBox, '请先选择目标项目组'); return; }
  if (S09.busy) return;
  const btn = $('#s09-clean', el);
  if (btn) { btn.disabled = true; btn.textContent = '取预览中…'; }
  try {
    const pv = await api('/api/archive/seal/preview', { method: 'POST', body: { projectId: code } });
    S09.preview = pv || null;
    const reason = String((pv && pv.reason) || '');
    // 资格不足就直接说明原因，不进入确认面板（避免「点了才报错」的假流程）
    if (!pv || pv.eligible !== true) {
      const txt = reason === 'NOT_YET_3_MONTHS'
        ? '该项目组未满 3 个月，不能封存：竣工 ' + fmtLocalDate(pv && pv.completedAt)
          + '，可封存日 ' + fmtLocalDate(pv && pv.eligibleAt) + '。'
        : reason === 'SEAL_ALREADY_DONE'
          ? '该项目组已封存，不能重复执行（一个组只允许一个封存包）。'
          : reason === 'NO_COMPLETED_AT'
            ? '该项目组未记录组级竣工时间（groups.completedAt 为空），不满足封存资格。'
            : '该项目组不满足封存资格：' + (S09_REASON_LABEL[reason] || reason || '未知原因');
      showErr(errBox, txt);
      renderS09(el);           // 先把最新 preview 反映到卡片
      sTxt(el, 's09-hint', txt);
      toast('不具备封存资格，已说明原因');
      return;
    }

    const sum = s09ClearSummary(pv.wouldClear);
    const g = S09.groups.find(function (x) { return x.code === code; }) || {};
    S09.confirmOpen = true;
    const card = $('#s09-confirm-card', el);
    if (card) card.hidden = false;
    sTxt(el, 's09-cf-group', code + (g.statusLabel ? '（' + g.statusLabel + '）' : ''));
    sTxt(el, 's09-cf-sum', sum.total + ' 条 · ' + sum.rows.map(function (r) { return r.label + ' ' + r.n; }).join('、'));
    sTxt(el, 's09-cf-bytes', s09FmtBytes(pv.estimatedBytes));
    const inp = $('#s09-confirm', el);
    if (inp) { inp.value = ''; inp.focus(); }
    syncS09Exec(el);
    showErr(errBox, '');
    // 结果卡收起（避免上一次成功的绿卡与本次确认混淆）
    const res = $('#s09-result', el);
    if (res) res.hidden = true;
    if (card && card.scrollIntoView) card.scrollIntoView({ block: 'nearest' });
    toast('已取最新预览：请手动输入 ' + code + ' 解锁执行');
  } catch (e) {
    if (e && e.status === 401) return;
    showErr(errBox, '取预览失败：' + (e && e.message ? e.message : errText(e)));
    toast('取预览失败');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '一键清理'; }
  }
}

function s09SealErrText(e) {
  const code = e && e.code;
  if (code === 'SEAL_NOT_ELIGIBLE') {
    const r = e.message || '';
    if (/NOT_YET_3_MONTHS/.test(r)) return '不具备封存资格：竣工未满 3 个月（需满 3 个月才能封存）。原资料未被清空。';
    if (/NO_COMPLETED_AT/.test(r)) return '不具备封存资格：该项目组未记录组级竣工时间（groups.completedAt 为空）。原资料未被清空。';
    return '不具备封存资格：' + r + '。原资料未被清空。';
  }
  if (code === 'SEAL_ALREADY_DONE') return '该项目组已封存，不能重复封存（一个组只允许一个封存包）。';
  if (code === 'CONFIRM_REQUIRED') return '请求缺 confirm=SEAL 二次确认（前端漏传，本屏正常路径不会出现）。';
  // fail-closed：审计写失败时封存中止、**清空不执行**，必须明确告知，否则用户以为数据没了
  if (code === 'AUDIT_WRITE_FAILED') return '审计写入失败（fail-closed）：封存已中止，原资料未被清空。请检查审计开关后重试。';
  if (code === 'SEAL_WRITE_FAILED') return '封存包写入/回读校验失败：封存中止，原资料未被清空。';
  if (code === 'ADMIN_ONLY' || code === 'PERMISSION_DENIED') return '仅平台系统管理员可执行封存。';
  return (e && e.message) || '封存失败，请稍后重试';
}

async function execS09(el) {
  if (S09.busy) return;
  if (!s09ConfirmMatches(el)) {
    showErr($('#s09-err', el), '组号不一致：请逐字符输入 ' + S09.code + ' 才能执行。');
    return;
  }
  const code = String(S09.code || '');
  const btn = $('#s09-exec', el);
  let done = false;
  S09.busy = true;
  if (btn) { btn.disabled = true; btn.textContent = '执行中…'; }
  try {
    const r = await api('/api/archive/seal', { method: 'POST', body: { projectId: code, confirm: 'SEAL' } });
    S09.sealed = r || {};
    done = true;
    closeS09Confirm(el);
    renderS09Result(el, r || {});
    showErr($('#s09-err', el), '');
    toast('封存完成：' + code + ' 已打包并清理');
    // 下拉里的组标记也要跟上，否则封存完仍有用户看到「未封存」而重复尝试
    const gg = S09.groups.find(function (x) { return x.code === code; });
    if (gg) gg.sealedAt = (S09.sealed.seal && S09.sealed.seal.sealedAt) || new Date().toISOString();
    renderS09GroupPicker(el);
    const sel = $('#s09-group', el);
    if (sel) sel.value = code;
    // 封存后重新取一次该组状态（archives 现在 410、preview 变 SEAL_ALREADY_DONE）
    await loadS09Group(el);
  } catch (e) {
    if (e && e.status === 401) return;
    const txt = s09SealErrText(e);
    showErr($('#s09-err', el), txt);
    // 文案同时落到提示行，避免用户只看到一闪而过的错误条
    sTxt(el, 's09-hint', txt);
    const banner = $('#s09-cf-banner', el);
    if (banner && e && (e.code === 'AUDIT_WRITE_FAILED' || e.code === 'SEAL_WRITE_FAILED')) {
      banner.hidden = false;
      sTxt(el, 's09-cf-banner-title', e.code === 'AUDIT_WRITE_FAILED'
        ? '审计写入失败 → 封存已中止，原资料未被清空'
        : '封存包写入失败 → 封存已中止，原资料未被清空');
      sTxt(el, 's09-cf-banner-sub', '这是 fail-closed 保护：审计/落包任一步失败都不会执行清空。修正后可重试。');
      sTxt(el, 's09-cf-tip', '原资料未被清空，可重复提交；请先排查审计开关或磁盘写入。');
    }
    if (btn) { btn.disabled = false; btn.className = 'btn'; }
    toast('封存失败：' + (e && e.code ? e.code : '错误'));
  } finally {
    S09.busy = false;
    // 按钮文案只在 finally 里定一次：成功走 close（已重置），失败给「重试执行」，
    // 否则 catch 里写的文案会被 finally 覆盖成「执行封存并清理」，用户看不出该重试。
    if (btn && !done && !btn.disabled) btn.textContent = '重试执行';
  }
}

function renderS09Result(el, r) {
  const card = $('#s09-result', el);
  if (!card) return;
  const seal = r.seal || {};
  const cleared = r.cleared || {};
  card.hidden = false;
  const tag = $('[data-ov="s09-r-tag"]', el);
  if (tag) tag.innerHTML = '<span class="tag green">' + esc(seal.projectId || '') + '</span>';
  sTxt(el, 's09-r-id', seal.id || '—');
  sTxt(el, 's09-r-bytes', s09FmtBytes(seal.packageBytes));
  sTxt(el, 's09-r-items', (seal.itemCount === undefined ? '—' : seal.itemCount + ' 条'));
  const clearedRows = s09ClearSummary(cleared).rows;
  sTxt(el, 's09-r-cleared', clearedRows.length
    ? clearedRows.map(function (x) { return x.label + ' ' + x.n; }).join('、')
    : '无（该组已无业务记录）');
  sTxt(el, 's09-r-audit', r.auditId || '—');
  sTxt(el, 's09-r-note',
    (r.notice || '封存包 append-only；普通业务端点已不可读取原资料。')
    + (r.backup ? ' 备份适配层：' + (r.backup.provider || 'local-sim') + ' · 上云 ' + (r.backup.uploadedToCloud ? '是' : '未真实上云') : ''));
}

// 扫描候选 = POST /api/admin/archive/scan {dryRun:true}；有候选就自动切到第一个候选组
async function runS09Scan(el) {
  const errBox = $('#s09-err', el);
  const btn = $('#s09-scan', el);
  if (btn) { btn.disabled = true; btn.textContent = '扫描中…'; }
  try {
    const r = await api('/api/admin/archive/scan', { method: 'POST', body: { dryRun: true } });
    S09.scanned = {
      scanned: Number(r && r.scanned) || 0,
      candidates: Array.isArray(r && r.candidates) ? r.candidates : [],
      sealed: Array.isArray(r && r.sealed) ? r.sealed : [],
      skipped: Array.isArray(r && r.skipped) ? r.skipped : [],
    };
    renderS09Scan(el);
    showErr(errBox, '');
    toast('扫描 ' + S09.scanned.scanned + ' 组：候选 ' + S09.scanned.candidates.length
      + '，已封存 ' + S09.scanned.sealed.length + '，跳过 ' + S09.scanned.skipped.length);
    if (S09.scanned.candidates.length) {
      S09.code = String(S09.scanned.candidates[0]);
      const sel = $('#s09-group', el);
      if (sel) sel.value = S09.code;
      await loadS09Group(el);
    }
  } catch (e) {
    if (e && e.status === 401) return;
    showErr(errBox, '扫描失败：' + (e && e.message ? e.message : errText(e)));
    toast('扫描失败');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '扫描候选'; }
  }
}

// ============================================================
// 屏 10 · 项目组工作台（PMA 视角）
// ------------------------------------------------------------
// 接口：GET /api/groups?projectId= · GET /api/v2/groups/{code}/members
//       GET /api/notifications   · GET /api/flow/{projectId}
//
// 【席位口径 · 这是本屏最容易写错的地方】
//   seatRoleCount = 编制角色席位数 = WINDOW_ROLES.length = 8（8 类角色）
//   memberCount   = 实际到岗人数（SUPPLIER / CONTRACTOR 是数组，一个角色可挂多人）
//   PG-001 实测：memberCount=10 / seatRoleCount=8 / seats 10 项 / vacantCount=0
//   → 「到岗 10 人 / 编制 8 席」是同屏并列的两个口径，不是「10/8 = 125% 到岗率」。
//   原套件标题「57 席」是 90 组基线数字，30 组下不可达，**本屏不出现 57**。
//
// 【AI 反馈】GET /api/v2/agents 本期未实现 → 固定「本期未接入」，不编任何数字。
// ============================================================
let s10Seq = 0;
let s10Bound = false;
let S10 = { meta: null, mode: 'loading', role: '', group: null, groupTotal: 0, sealedOnly: false };

function enterWorkbench(el) {
  if (!el) return;
  if (!s10Bound) {
    s10Bound = true;
    const r = $('#s10-reload', el);
    if (r) r.addEventListener('click', function () { loadWorkbench(el); });
  }
  loadWorkbench(el);
}

// 选组规则（对齐屏 02 pickS02Group 的思路）：工作台是「干活的地方」，
// 优先 ACTIVE；筹备中（DRAFT）的组没有业务数据可看，排最后；已封存组不可读，直接排除。
function pickS10Group(items) {
  const live = (items || []).filter(function (g) { return g && g.code && !g.sealedAt; });
  if (!live.length) return null;
  const rank = function (g) {
    const s = String(g.groupStatus || g.status || '');
    if (s === 'ACTIVE') return 0;
    if (s === 'COMPLETED' || s === 'WARRANTY') return 1;
    if (s === 'CLOSED') return 2;
    if (s === 'DRAFT') return 4;        // 筹备中：既没资料也没进度
    return 3;
  };
  const sorted = live.slice().sort(function (a, b) {
    const d = rank(a) - rank(b);
    if (d) return d;
    return String(a.code).localeCompare(String(b.code));
  });
  return sorted[0] || null;
}

async function loadWorkbench(el) {
  const seq = ++s10Seq;
  const errBox = $('#s10-err', el);
  s10Loading(el);
  try {
    const [meRes, metaRes] = await Promise.all([api('/api/auth/me'), getMeta()]);
    if (seq !== s10Seq) return;
    const user = (meRes && meRes.user) || {};
    const role = String(user.role || '');
    S10.meta = metaRes || null;
    S10.role = role;

    // 角色门禁：本屏是 PMA 的工作台，ADMIN 也放行**只读**。
    // 理由：平台管理员要巡检各组运行情况（席位是否齐、进度是否卡住），
    // 不给看等于让运维瞎眼。屏 10 本身没有写操作，只读不涉及越权改数据。
    // 其他角色（业主/设计/监理/供应商/施工/AI）一律无权限。
    const S10_ROLES = ['PROJECT_ADMIN', 'ADMIN'];
    if (S10_ROLES.indexOf(role) < 0) {
      S10.mode = 'perm';
      S10.group = null;
      renderWorkbench(el, {}, {}, {}, null);
      showErr(errBox, '');
      const st = $('.status .st-right', el);
      if (st) st.textContent = '无权限 · ' + (S02_ROLE_LABEL[role] || role || '未识别角色');
      return;
    }

    const list = await fetchAllPaged('/api/groups');
    if (seq !== s10Seq) return;
    const items = Array.isArray(list.items) ? list.items : [];
    S10.groupTotal = items.length;
    const g = pickS10Group(items);
    S10.group = g;
    // 名下有组但全被排除（已封存）→ 空态文案要说清是「已封存」而不是「没有组」
    S10.sealedOnly = !g && items.some(function (x) { return x && x.sealedAt; });
    if (!g) {
      S10.mode = 'empty';
      renderWorkbench(el, {}, {}, {}, null);
      showErr(errBox, '');
      const st = $('.status .st-right', el);
      if (st) st.textContent = '空 · 无在办项目组';
      return;
    }

    const code = String(g.code);
    // 四路并发取数：席位与成员 / 今日待办来源 / 整体进度 / 阶段定义（只为把 stage key 翻成中文）
    const res = await Promise.all([
      api('/api/v2/groups/' + encodeURIComponent(code) + '/members'),
      // 待办列表同样走 fetchAllPaged：默认分页只给 20 条，未读数在每页回包里都有（取第一页的 unreadCount）
      fetchAllPaged('/api/notifications', {}, { size: 50, maxPages: 4 }),
      api('/api/flow/' + encodeURIComponent(code)),
      api('/api/flow/stages').catch(function () { return null; }),
    ]);
    if (seq !== s10Seq) return;

    const nt = res[1] || {};
    const ntView = {
      items: Array.isArray(nt.items) ? nt.items : [],
      total: Number(nt.total) || (Array.isArray(nt.items) ? nt.items.length : 0),
      unreadCount: Number(nt.first && nt.first.unreadCount) || 0,
    };
    S10.mode = 'ok';
    renderWorkbench(el, g, res[0] || {}, ntView, res[2] || {}, res[3]);
    showErr(errBox, '');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + code;
  } catch (e) {
    if (seq !== s10Seq) return;
    if (e && e.status === 401) return;      // api.js 已清 token 并回 #/s01
    S10.mode = 'fail';
    renderWorkbench(el, {}, {}, {}, null);
    // 已封存的组：普通业务端点统一 410 SEALED，这里要把原因说清楚，而不是「加载失败」
    if (e && e.status === 410) {
      showErr(errBox, '该项目组已封存，原资料不可通过普通业务端读取（封存包仅审计与归档索引可查）');
    } else {
      showErr(errBox, '加载失败：' + (e && e.message ? e.message : errText(e)));
    }
    const st = $('.status .st-right', el);
    if (st) st.textContent = '加载失败';
  }
}

function s10SetVisible(el, perm, empty, main) {
  const p = $('#s10-branch-perm', el);
  const e2 = $('#s10-branch-empty', el);
  const m = $('#s10-main', el);
  if (p) p.hidden = !perm;
  if (e2) e2.hidden = !empty;
  if (m) m.hidden = !main;
  const actions = $('#s10-actions', el);
  if (actions) actions.hidden = !!(perm || empty);
}

function s10Loading(el) {
  S10.mode = 'loading';
  s10SetVisible(el, false, false, true);
  ['s10-g-name', 's10-g-code', 's10-g-status', 's10-g-count', 's10-g-tag',
    's10-k-onboard', 's10-k-seats', 's10-k-progress', 's10-k-todo',
    's10-pg-head', 's10-pg-stage', 's10-pg-steps', 's10-pg-next',
    's10-td-head', 's10-seat-head'].forEach(function (k) { paint(el, k, '加载中…', true); });
  const todos = $('[data-ov-rows="s10-todos"]', el);
  if (todos) todos.innerHTML = emptyRow('加载中…');
  const seats = $('[data-ov-rows="s10-seats"]', el);
  if (seats) seats.innerHTML = emptyRow('加载中…');
  sTxt(el, 's10-ai', '加载中…', true);
  sTxt(el, 's10-seat-note', '加载中…', true);
  sTxt(el, 's10-hint', '正在读取席位、进度与待办…', true);
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
  showErr($('#s10-err', el), '');
}

// 席位按角色聚合：8 类角色各一行，供应商 / 劳务显示「2 人」并列出姓名。
// 这样「到岗 10 > 编制 8」在现场是一眼可解释的，而不是靠一句注释辩解。
function s10SeatRows(mb) {
  // mb 本身也要判空：renderWorkbench 目前固定传 {}，但函数既已对 mb.seats 做了
  // Array.isArray 防御，就该把 mb 一起守住，否则防御只做了一半、null 时照样抛。
  const seats = Array.isArray(mb && mb.seats) ? mb.seats : [];
  const byRole = {};
  seats.forEach(function (s) {
    const role = String((s && s.role) || '') || 'UNASSIGNED';
    if (!byRole[role]) byRole[role] = { label: s.roleLabel || S02_ROLE_LABEL[role] || '未归类', people: [] };
    byRole[role].people.push(s.userId ? (s.name || s.userId) : null);
  });
  return Object.keys(byRole).map(function (role) {
    const g = byRole[role];
    const filled = g.people.filter(Boolean);
    return { role: role, label: g.label, filled: filled, n: filled.length };
  });
}

function renderWorkbench(el, g, mb, nt, fl, stages) {
  const mode = S10.mode;
  const roleLabel = metaRoleLabel(S10.meta, S10.role);

  if (mode === 'perm') {
    s10SetVisible(el, true, false, false);
    sTxt(el, 's10-perm-text',
      '本屏仅项目管理员可用。当前登录角色：' + roleLabel + '（' + (S10.role || '—') + '）。'
      + '席位、进度与待办属项目组内部信息，其他角色请从对应工作台进入。');
    sTxt(el, 's10-hint', '角色不符：非项目管理员无法进入项目组工作台，本屏不渲染席位、进度与待办。');
    return;
  }
  if (mode === 'empty') {
    s10SetVisible(el, false, true, false);
    sTxt(el, 's10-empty-text', S10.sealedOnly
      ? '名下项目组均已封存：封存后原资料普通端点不可读（410 SEALED），工作台没有可展示的业务数据。'
      : '当前项目管理员账号名下没有可进入的项目组。请先在屏 02 完成激活与立项，或在建组后由平台在屏 08 启动。');
    sTxt(el, 's10-hint', '空态：该账号名下无在办项目组，无数据可显示。');
    return;
  }
  if (mode !== 'ok') {
    // 加载中 / 失败：主体区块保留骨架（.ph-load），不闪空屏
    s10SetVisible(el, false, false, true);
    if (mode === 'fail') {
      ['s10-k-onboard', 's10-k-seats', 's10-k-progress', 's10-k-todo'].forEach(function (k) { paint(el, k, '失败'); });
      const todos = $('[data-ov-rows="s10-todos"]', el);
      if (todos) todos.innerHTML = failRows('待办加载失败');
      const seats = $('[data-ov-rows="s10-seats"]', el);
      if (seats) seats.innerHTML = failRows('席位加载失败');
      sTxt(el, 's10-ai', 'AI 反馈本期未接入（与加载失败无关）');
      sTxt(el, 's10-hint', '点「刷新数据」重试');
      const st = $('.status .st-right', el);
      if (st) st.textContent = '加载失败';
    }
    return;
  }

  s10SetVisible(el, false, false, true);

  // ---- 组头 ----
  const gname = $('[data-ov="s10-g-name"]', el);
  if (gname) gname.textContent = g.name || g.code || '—';
  const gtag = $('[data-ov="s10-g-tag"]', el);
  if (gtag) gtag.innerHTML = '<span class="tag ' + (String(g.status) === 'ACTIVE' ? 'blue' : 'line') + '">'
    + esc(g.statusLabel || g.status || '—') + '</span>';
  sTxt(el, 's10-g-code', g.code || '—');
  sTxt(el, 's10-g-status', (g.statusLabel || g.status || '—') + ' · ' + (g.region || '—'));
  // 组数用真实条数（PMA 可能服务多个组），不做「1 个」硬编码
  sTxt(el, 's10-g-count', (Number(S10.groupTotal) || 1) + ' 个' + ((Number(S10.groupTotal) || 1) > 1 ? '（本屏聚焦 ' + (g.code || '—') + '）' : ''));

  // ---- KPI：到岗人数 vs 编制角色席位（两个口径并列，绝不相除）----
  const memberCount = Number(mb.memberCount) || 0;
  const seatRoleCount = Number(mb.seatRoleCount) || 0;
  const vacantCount = Number(mb.vacantCount) || 0;
  paint(el, 's10-k-onboard', memberCount + ' 人');
  paint(el, 's10-k-seats', seatRoleCount + ' 席');
  const pc = Number(fl && fl.percent);
  paint(el, 's10-k-progress', Number.isFinite(pc) ? pc + '%' : '—');
  const unread = Number(nt && nt.unreadCount) || 0;
  paint(el, 's10-k-todo', unread + ' 项');

  // ---- 整体进度 ----
  const subMap = {};
  if (stages && Array.isArray(stages.subStages)) {
    stages.subStages.forEach(function (s) { if (s && s.key) subMap[s.key] = s.label || s.key; });
  }
  const totalSub = stages && Number(stages.totalSub) ? Number(stages.totalSub) : 12;
  const stepList = Array.isArray(fl && fl.steps) ? fl.steps : [];
  const done = stepList.filter(function (s) { return s && s.status === 'DONE'; }).length;
  const pgHead = $('[data-ov="s10-pg-head"]', el);
  if (pgHead) {
    pgHead.innerHTML = '<span class="tag ' + (pc >= 100 ? 'green' : 'blue') + '">'
      + (Number.isFinite(pc) ? pc + '%' : '—') + '</span>';
  }
  // currentStage 为 null = 还没走过任何子阶段（seed 现状），说「未开工」比显示 null 诚实
  const cur = fl && fl.currentStage ? (subMap[fl.currentStage] || fl.currentStage) : '未开工（未走过子阶段）';
  sTxt(el, 's10-pg-stage', cur);
  sTxt(el, 's10-pg-steps', done + ' / ' + totalSub + ' 个');
  const nextKey = fl && fl.nextStage;
  sTxt(el, 's10-pg-next', nextKey ? (subMap[nextKey] || nextKey) : '全部完成');
  if (fl && fl.completedAt) sTxt(el, 's10-pg-next', '已竣工 · ' + fmtLocalDate(fl.completedAt));

  // ---- 今日待办（来源：GET /api/notifications 的 unreadCount + items）----
  const items = Array.isArray(nt && nt.items) ? nt.items : [];
  const tdHead = $('[data-ov="s10-td-head"]', el);
  if (tdHead) {
    tdHead.innerHTML = '<span class="tag ' + (unread ? 'amber' : 'line') + '">未读 ' + unread + ' 条</span>';
  }
  const todoRows = $('[data-ov-rows="s10-todos"]', el);
  if (todoRows) {
    if (!items.length) {
      todoRows.innerHTML = emptyRow('今日无待办通知（/api/notifications 返回 0 条）');
    } else {
      todoRows.innerHTML = items.slice(0, 6).map(function (n) {
        const unreadOne = !n.consumedAt;
        const title = n.title || n.body || n.content || (n.type || '通知');
        return '<div class="sk-row"><span class="rk">' + esc(String(title).slice(0, 24)) + '</span>'
          + '<span class="rv">' + (unreadOne ? '<span class="tag amber">未读</span>' : '<span class="tag line">已读</span>')
          + ' ' + esc(fmtLocalDate(n.createdAt)) + '</span></div>';
      }).join('');
    }
  }

  // ---- 席位与到岗（按 8 类角色聚合，解释「人数可大于席位数」）----
  const seatHead = $('[data-ov="s10-seat-head"]', el);
  if (seatHead) {
    seatHead.innerHTML = '<span class="tag blue">' + memberCount + ' 人 / ' + seatRoleCount + ' 席</span>';
  }
  const seatRows = s10SeatRows(mb);
  const seatBox = $('[data-ov-rows="s10-seats"]', el);
  if (seatBox) {
    seatBox.innerHTML = seatRows.length
      ? seatRows.map(function (r) {
        const names = r.filled.length ? r.filled.join('、') : '空席';
        return '<div class="sk-row"><span class="rk">' + esc(r.label) + '</span>'
          + '<span class="rv" title="' + esc(names) + '">' + (r.n ? r.n + ' 人' : '<span class="tag line">空席</span>') + '</span></div>';
      }).join('')
      : emptyRow('暂无席位数据');
  }
  sTxt(el, 's10-seat-note',
    '编制 ' + seatRoleCount + ' 席 = 8 类角色席位（业主/设计/监理/供应商/劳务/项管/AI 预算/AI 资料）；'
    + '到岗 ' + memberCount + ' 人 = 实际挂在该组的人。供应商与劳务是数组型角色，一个角色可挂多人，'
    + '所以「人数 > 席位数」不是数据错，也不能拿席位数当分母算到岗率。'
    + (vacantCount ? '当前空席 ' + vacantCount + ' 个。' : '当前无空席。'));

  // ---- AI 反馈：接口不存在就写明「本期未接入」，一个数字都不编 ----
  sTxt(el, 's10-ai',
    '本期未接入：AI 反馈模型（GET /api/v2/agents）尚未实现，后端无 agentAction / 待确认建议数据。'
    + '本卡不显示条数，也不拿材料数、变更数等旁证数字顶替。');
  sTxt(el, 's10-hint',
    '数据口径：席位与成员取 /api/v2/groups/' + (g.code || '') + '/members，进度取 /api/flow/' + (g.code || '')
    + '，待办取 /api/notifications 未读数。到岗人数与编制席位数同名不同源，已在卡片内标注。');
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
let S32_SKILLS = null;      // T4：GET /api/v2/ai/skills 的 items（null=未加载/无权限）
let S32_SKILLS_ERR = '';    // T4：技能清单加载失败原因（403 → 无权限）
let S32_SKILLS_LOADED = false;   // T4：技能清单已拿到「确定结果」（成功或 403 权限态）→ 不再重拉
let S32_SKILLS_TOKEN = '';       // T4：缓存归属的会话令牌（换账号后鉴权结论会变，缓存必须作废）
let s32SkillsPending = null;     // T4：在途请求（并发进屏 / 换窗口时共用，避免重复发同一个请求）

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
  // A2：进屏即起 30s 静默自动刷新（与 render() 里的 s32StopPoll 成对）。
  // 放在 loadBooks 之后而不是 await 它之后：定时器本身不依赖首屏数据，
  // 首屏还在加载时计时就开始走；真到点那一刻数据还没回来的话，签名比较自然会判「无变化」。
  s32StartPoll(el);
}

async function loadBooks(el) {
  const seq = ++s32Seq;
  const errBox = $('#s32-err', el);
  s32Loading(el);
  try {
    const ctx = await getCtx();
    if (!ctx.code) throw new Error('当前账号没有可见项目组');
    S32_CTX = ctx;

    // 【为什么是「三并发 + 一发」而不是四段串行】
    //   窗口表 / 成员表 / 技能清单三者互不依赖，一起发能把等待时间从「求和」压成「取最大值」。
    //   只有预算书 books 必须等 windows —— 它的 windowType 参数取自 windows 算出的默认窗口，
    //   但 members / skills 没必要跟着一起等。
    //   skills 走带缓存的 loadSkillsIfNeeded()：命中后立即返回，不再发请求；
    //   它内部已兜住所有失败（只记 S32_SKILLS_ERR），这里再加一层 catch 确保绝不阻断本屏渲染。
    //   _sk 只是为了把第三个 Promise 显式接住：它的落点是模块级状态 S32_SKILLS / S32_SKILLS_ERR，
    //   不是局部变量 —— loadSkillsIfNeeded 无返回值，这里不需要（也不应该）再读它。
    const [winRes, memRes, _sk] = await Promise.all([
      api('/api/v2/budget/windows', { query: { projectId: ctx.code } }),
      api('/api/groups/' + encodeURIComponent(ctx.code) + '/members').catch(function () { return { items: [] }; }),
      loadSkillsIfNeeded().catch(function () { return undefined; }),
    ]);
    if (seq !== s32Seq) return;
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
    renderSkills(el);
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

// ------------------------------------------------------------
// A2 · 屏 32 自动刷新（30s 静默只读轮询）
// ------------------------------------------------------------
// 【为什么要有轮询】屏 32 是「多人接力签署」的现场：这边签完，另一边的页面不会自己动，
//   只能手动刷新。30s 一次的只读 GET 让人不必动手也能看到新版本。
// 【为什么只在屏 32 可见时跑】轮询服务的是「正在看这一屏的人」。离开本屏还继续发请求，
//   只是白烧服务端与移动端流量。生命周期由 render()（切屏 → s32StopPoll）与
//   enterBooks()（进屏 → s32StartPoll）成对管理。
// 【为什么只 GET、失败还不出声】自动刷新是锦上添花，不是用户发起的操作：
//   静默失败（网络抖动 / 5xx / 401）不弹错、不占位、不动界面，下一拍自己会重试；
//   401 的会话失效由 api() 按既有逻辑统一处理，这里不重复提示。
// 【为什么绝不做写操作】轮询只读 —— 写（签署）只能由用户点按钮触发，见 doApprove()。
const S32_POLL_MS = 30000;
let s32PollTimer = 0;      // 定时器句柄；0 = 未启动
let s32PollEl = null;      // 轮询目标屏元素（回调里要用，不依赖「当前屏」这种会变的外部状态）
let s32PollSeq = 0;        // 在途序号（只增不减）：后发的一拍胜出，回来的旧结果直接丢弃

/**
 * 预算书版本签名：判据只用 `id:version`，排序后拼串。
 * 【为什么用 id:version 而不是条数或下标】条数相同不代表内容相同（一本换一本），
 *   下标更会因返回顺序漂移而误判。
 * 【为什么忽略金额等其它字段】version 是服务端对「这一版预算书」的权威标识：
 *   改金额 / 改档 / 重走审批都会新建或推进 version。只用 version 判等，
 *   就不会被返回顺序、时间戳等无关差异触发无意义的重渲染。
 * 【为什么排序】服务端返回顺序不做保证，排序后签名只与「有哪些版本」这个集合有关。
 * @param {Array<Object>} books 预算书列表
 * @returns {string} 稳定签名（空列表 → ''）
 */
function s32BooksSig(books) {
  const list = Array.isArray(books) ? books : [];
  return list.map(function (b) {
    const id = (b && b.id !== undefined && b.id !== null) ? String(b.id) : '';
    const ver = (b && b.version !== undefined && b.version !== null) ? String(b.version) : '';
    return id + ':' + ver;
  }).sort().join('|');
}

/**
 * 启动 30s 自动刷新。重复进屏 / 二次进入会先停再起，绝不叠加多个定时器。
 * @param {Element} el 屏 32 元素
 * @returns {void}
 */
function s32StartPoll(el) {
  if (!el) return;
  s32StopPoll();
  s32PollEl = el;
  s32PollTimer = window.setInterval(function () {
    // 回调里不读「当前屏」这类全局量，用启动时绑定的那一个；
    // 万一屏已不可见，s32PollOnce 自己会让路。
    s32PollOnce(s32PollEl);
  }, S32_POLL_MS);
}

/**
 * 停止自动刷新（切走屏 32 / 重进屏时调用）。在途那一拍的结果由 s32PollOnce 内的
 * seq 与可见性判断丢弃，不会在离开后偷偷改界面。
 * @returns {void}
 */
function s32StopPoll() {
  if (s32PollTimer) {
    window.clearInterval(s32PollTimer);
    s32PollTimer = 0;
  }
  s32PollEl = null;
}

/**
 * 自动刷新的一拍：只读 GET /api/v2/budget/books，版本签名没变就什么都不做。
 * 【为什么不直接调 loadBooks】loadBooks 是「首屏加载」语义：置整屏「加载中…」占位、
 *   并重拉 windows / members / skills。自动刷新要求「静默」——不闪、不占位、不打断
 *   正在阅读或正在签署的人，所以只发一条 books 请求，且只在版本真变了才重绘。
 * 【只读保证】整条链路只有一次 `api('/api/v2/budget/books', { query })`：不传 method 即 GET
 *   （与 loadBooks 同源），全程没有任何 POST / PUT / DELETE。
 * @param {Element} [el] 屏 32 元素；缺省用定时器绑定的那一个
 * @returns {Promise<void>} 永不 reject —— 所有失败都在内部静默吞掉
 */
async function s32PollOnce(el) {
  const target = el || s32PollEl;
  if (!target) return;
  if (target.hidden === true) return;   // 屏已不可见：结果没有读者，这一拍不做

  const mySeq = ++s32PollSeq;
  const win = S32_WIN;                  // 锁定本次请求归属的窗口，回来时若已换窗口则丢弃
  try {
    const ctx = S32_CTX || await getCtx();
    const projectId = (ctx && ctx.code) || '';
    if (!projectId) return;             // 没有可见项目组：与 loadBooks 同口径，静默跳过

    const res = await api('/api/v2/budget/books', { query: { projectId: projectId, windowType: win } });
    if (mySeq !== s32PollSeq) return;    // 已有更新的一拍在途：旧结果过期，丢弃
    if (win !== S32_WIN) return;         // 请求期间用户切了窗口 tab：结果属于旧窗口，丢弃
    if (target.hidden === true) return;  // 请求期间离开了屏 32：结果没有读者，丢弃

    const books = (res && Array.isArray(res.items)) ? res.items : [];
    // 版本集合与「当前已渲染的」S32_BOOKS 相同 → 不重渲染、不提示（绝大多数拍的结局就是这里）。
    // 比的是 S32_BOOKS 而不是某个独立缓存：S32_BOOKS 就是屏幕上那份数据的真相源，
    // 首屏加载 / 换窗口 tab / 签署后回读都会更新它，判据因此天然跟着走。
    if (s32BooksSig(books) === s32BooksSig(S32_BOOKS)) return;

    // 写操作在途让路：doApprove 提交期间按钮文案是「提交中…」，此刻重绘会把
    // 按钮的 disabled 与说明区按角色复原（renderSignButton），可能造成重复提交或文案错乱。
    const signBtn = $('#s32-sign', target);
    if (signBtn && signBtn.textContent === '提交中…') return;

    // 版本变了：先更新数据源（否则下一拍比较的仍是旧签名，会每 30s 重绘一次），再重绘三块。
    // slice() 复制一份：不把服务端返回的数组直接挂到全局，避免与别处的引用互相牵连。
    S32_BOOKS = books.slice();
    renderTabs(target);
    renderBooks(target);
    renderSkills(target);
    const st = $('.status .st-right', target);
    if (st) st.textContent = '实时 · ' + projectId + ' 预算书';
    toast('有新版本，已刷新');
  } catch (e) {
    // 静默失败：不弹错、不清屏、不改任何状态。自动刷新不是用户发起的操作，
    // 失败提示反而会打断正在阅读的人；下一拍（30s 后）会重新尝试。
  }
}

/**
 * T4：算量技能清单的「按需加载 + 缓存」入口。
 *
 * 【为什么必须缓存】清单是全局登记表，不随项目、不随窗口变化；而本屏每次换窗口 tab、
 * 每次重新进屏都会重跑 loadBooks。不缓存就会把同一个 GET /api/v2/ai/skills 重复打一遍，
 * 403 角色更是每次都被拒一次。
 * 【为什么 403 也要缓存】403 是权限态而不是瞬时故障，重试结论不会变，缓存住省掉无意义的请求。
 * 【为什么网络 / 5xx 不缓存】那是可能自愈的故障，留着重试的机会（首次失败后换个时机进屏能恢复）。
 *
 * @returns {Promise<void>} 永不 reject —— 失败只体现在 S32_SKILLS / S32_SKILLS_ERR 上。
 */
async function loadSkillsIfNeeded() {
  const tk = getToken();
  // 令牌变了：上一个账号的鉴权结论不再可信，缓存作废（同一令牌内换窗口 / 二次进屏不重拉）
  if (S32_SKILLS_TOKEN !== tk) {
    S32_SKILLS_TOKEN = tk;
    S32_SKILLS_LOADED = false;
  }
  if (S32_SKILLS_LOADED) return;
  if (s32SkillsPending) { await s32SkillsPending; return; }
  s32SkillsPending = fetchSkillsOnce();
  try {
    await s32SkillsPending;
  } finally {
    s32SkillsPending = null;
  }
}

/**
 * 真正发一次 GET /api/v2/ai/skills 并把结果写进 S32_SKILLS / S32_SKILLS_ERR / S32_SKILLS_LOADED。
 * 独立出来是为了让 loadSkillsIfNeeded 的在途去重（s32SkillsPending）只包一层 Promise。
 * @returns {Promise<void>}
 */
async function fetchSkillsOnce() {
  const tk = getToken();
  try {
    const sk = await api('/api/v2/ai/skills');
    if (tk !== getToken()) return;   // 请求期间换了账号：结果不属于当前会话，丢弃不写缓存
    S32_SKILLS = (sk && Array.isArray(sk.items)) ? sk.items.slice() : [];
    S32_SKILLS_ERR = '';
    S32_SKILLS_LOADED = true;
  } catch (skErr) {
    if (tk !== getToken()) return;   // 同上：过期会话的失败不能污染当前会话的展示态
    S32_SKILLS = null;
    S32_SKILLS_ERR = (skErr && skErr.status === 403) ? '无权查看（仅业主 / 项目管理员 / 平台管理员 / AI 智能体可见）'
      : ('加载失败：' + (skErr && skErr.message ? skErr.message : errText(skErr)));
    // 403 = 权限态：结论不会再变，缓存住；网络 / 5xx 不置 LOADED，保留重试机会
    if (skErr && skErr.status === 403) S32_SKILLS_LOADED = true;
  }
}

function s32Loading(el) {
  ['bk-head', 'bk-no', 'bk-ver', 'bk-amount', 'bk-area', 'seg-head', 'seg-basic', 'seg-material', 'seg-labor', 'seg-other',
   'fee-head', 'fee-management', 'fee-profit', 'fee-fee', 'fee-tax', 'fee-total', 'fee-grand',
   'skill-head', 'skill-exec', 'ap-head', 'ver-head'].forEach(function (k) {
    const b = $('[data-ov="' + k + '"]', el);
    if (b) b.innerHTML = '<span class="ph-load">加载中…</span>';
  });
  ['approval', 'versions', 'skills'].forEach(function (k) {
    const c = $('[data-ov-rows="' + k + '"]', el);
    if (c) c.innerHTML = emptyRow('加载中…');
  });
  showErr($('#s32-err', el), '');
  showErr($('#s32-seg-err', el), '');
  showErr($('#s32-fee-err', el), '');
  showErr($('#s32-skill-err', el), '');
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
    ['bk-no', 'bk-ver', 'bk-amount', 'bk-area', 'seg-basic', 'seg-material', 'seg-labor', 'seg-other',
     'fee-management', 'fee-profit', 'fee-fee', 'fee-tax', 'fee-total', 'fee-grand'].forEach(function (k) { paint(el, k, '—'); });
    const segHead = $('[data-ov="seg-head"]', el);
    if (segHead) segHead.innerHTML = '<span class="tag line">—</span>';
    const feeHead = $('[data-ov="fee-head"]', el);
    if (feeHead) feeHead.innerHTML = '<span class="tag line">—</span>';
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
    showErr($('#s32-fee-err', el), '');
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

  // ---- 取费明细（只读派生快照；feeBreakdown 为 null 时显示「—」，不是 0）----
  // 取费按 canMoney 裁剪：非白名单角色 → null（engine.js GET /books 的 feeBreakdown 字段）。
  // 这里**不做计算**，只读后端的 computeFeeBreakdown 结果；取费不改 amountTotal/segments（P1）。
  const fee = cur.feeBreakdown || null;
  const feeHead = $('[data-ov="fee-head"]', el);
  const feeErr = $('#s32-fee-err', el);
  if (fee) {
    paint(el, 'fee-management', fmtMoney2(fee.management));
    paint(el, 'fee-profit', fmtMoney2(fee.profit));
    paint(el, 'fee-fee', fmtMoney2(fee.fee));
    paint(el, 'fee-tax', fmtMoney2(fee.tax));
    paint(el, 'fee-total', fmtMoney2(fee.feeTotal));
    paint(el, 'fee-grand', fmtMoney2(fee.grandTotal));
    if (feeHead) feeHead.innerHTML = '<span class="tag line">只读</span>';
    // 自洽校验：取费合计 = 四项之和；最终总额 = 直接成本 + 取费合计
    const ft = Number(fee.feeTotal) || 0;
    const sumFee = (Number(fee.management) || 0) + (Number(fee.profit) || 0) + (Number(fee.fee) || 0) + (Number(fee.tax) || 0);
    const grand = Number(fee.grandTotal) || 0;
    if (ft !== sumFee || grand !== total + ft) {
      showErr(feeErr, '取费明细校验失败：取费合计 ' + fmtMoney2(ft) + ' ≠ 四项之和 ' + fmtMoney2(sumFee)
        + '，或 最终总额 ' + fmtMoney2(grand) + ' ≠ 直接成本 + 取费合计 ' + fmtMoney2(total + ft) + '，请报后端核对');
    } else {
      showErr(feeErr, '');
    }
  } else {
    ['fee-management', 'fee-profit', 'fee-fee', 'fee-tax', 'fee-total', 'fee-grand'].forEach(function (k) { paint(el, k, '—'); });
    if (feeHead) feeHead.innerHTML = '<span class="tag line">—</span>';
    showErr(feeErr, '');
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

// T4 · 算量技能卡片（只读）：已登记技能清单 + 执行状态
//   · 数据来自 GET /api/v2/ai/skills（AGENT_ROSTER_ROLES 可见；其它角色 403 → 显示无权查看）
//   · 「执行状态」恒为「未启用」：takeoff_adapter.TAKEOFF_EXECUTE_DEFAULT=false
//     （系统内不 spawn 执行器；卡片只展示状态，不提供执行按钮）
function renderSkills(el) {
  const head = $('[data-ov="skill-head"]', el);
  const exec = $('[data-ov="skill-exec"]', el);
  const rows = $('[data-ov-rows="skills"]', el);
  const errBox = $('#s32-skill-err', el);
  if (errBox) showErr(errBox, '');

  if (S32_SKILLS === null) {
    // 未加载 / 无权限 / 加载失败
    if (head) head.innerHTML = '<span class="tag line">—</span>';
    if (exec) exec.innerHTML = '<span class="ph-load">—</span>';
    if (rows) rows.innerHTML = emptyRow(S32_SKILLS_ERR || '暂无技能数据');
    if (errBox && S32_SKILLS_ERR) showErr(errBox, S32_SKILLS_ERR);
    return;
  }

  const list = Array.isArray(S32_SKILLS) ? S32_SKILLS : [];
  if (head) head.innerHTML = '<span class="tag line">' + list.length + ' 个</span>';
  // 执行状态：未启用（execute:false）—— 与 shared/takeoff_adapter.js 的 TAKEOFF_EXECUTE_DEFAULT 一致
  if (exec) exec.innerHTML = '<span class="tag amber">未启用（execute:false）</span>';
  if (rows) {
    rows.innerHTML = list.length
      ? list.map(function (s) {
        const label = esc(s.name || s.id || '—');
        const pri = s.priorityLabel ? ' · ' + esc(s.priorityLabel) : '';
        return '<div class="sk-row"><span class="rk">' + label + '</span>'
          + '<span class="rv">' + esc(s.id || '') + pri + '</span></div>';
      }).join('')
      : emptyRow('暂无已登记技能');
  }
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

// 写操作「进行中态」：doApprove 的 approve POST 在途时，按钮与说明区同时显示「提交中…」。
// 【为什么要同时改 hint（data-ov="s32-hint"）而不只改按钮】
//   · 只改按钮 → 用户只看到按钮变灰，看不出「请求已经发出、还在等」还是「点完没反应」；
//   · #s32-err / #s32-seg-err 等 .sk-err 是错误语义（写红、role=alert），
//     拿它显示进度会让屏幕阅读器把正常等待念成报错，所以清空它、进度只写 hint；
//   · hint 本来就承载「当前待签步骤…」的说明文字，写「提交中…」语义最贴合；
//     成功后 loadBooks 会重绘整个屏（renderSignButton 重新写 hint），无需手工复原。
async function doApprove(el) {
  const sign = $('#s32-sign', el);
  const errBox = $('#s32-err', el);
  const hint = $('[data-ov="s32-hint"]', el);
  const books = S32_BOOKS.slice().sort(function (a, b) { return (Number(b.version) || 0) - (Number(a.version) || 0); });
  const cur = books[0];
  if (!cur) return;
  // 与按钮态共用 nextStepOf：null 是服务端的权威结论（终态无待签），不能当缺失去兜底推导，
  // 否则按钮已隐藏、提交仍会自己编出一个步骤去撞 409。
  const next = nextStepOf(cur);
  if (!next) { showErr(errBox, '当前没有待签步骤（可能已全部签署）'); return; }

  const oldText = sign.textContent;
  const oldHint = hint ? hint.textContent : '';
  sign.disabled = true;
  sign.textContent = '提交中…';
  if (hint) hint.textContent = '提交中…';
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
    // 失败：先还原进行中态（按钮文案 + 说明区），错误由 errBox 单独呈现
    sign.disabled = false;
    sign.textContent = oldText;
    if (hint) hint.textContent = oldHint;
    showErr(errBox, '签署失败：' + ((e && e.message) || errText(e)));
  } finally {
    // 兜底清除进行中态：成功路径的 loadBooks 已把 hint 重绘成新步骤说明（不再等于「提交中…」），
    // 这里只在「仍停留在提交中」时还原 —— 覆盖 401 早退、回读失败、异常抛出等没走到重绘的分支。
    if (hint && hint.textContent === '提交中…') hint.textContent = oldHint;
  }
}

// ============================================================
// 批 A · 屏 12 / 13 / 14 / 15（合同 · 议价 · 竣工归档 · @工单）
// ------------------------------------------------------------
// 【能力从哪里来】四屏都不在前端写死角色表，能力一律从后端元数据推导：
//   · 合同 / 档案的写权限 → GET /api/meta 的 archiveWriteRoles[type]（= auth.js 的
//     ARCHIVE_WRITE_ROLES，服务端 authorizeV2 用的就是这一份，口径唯一）
//   · 报价单发送权限 → GET /api/meta 的 flowStages.mainSteps 中 S-05 的 ownerRoles
//   · 组状态推进 → 端点硬约束 ADMIN（engine.js: routeV2 transition 首行 ctx.p.role !== 'ADMIN'
//     即 403），没有可查的元数据，故 GROUP_TRANSITION_ROLES 只镜像这一条硬约束
// 好处：后端调整写矩阵后前端自动跟随，不会出现「前端放开、后端 403」的双写口径。
// ============================================================
const META = { data: null, pending: null };

function getMeta() {
  if (META.data) return Promise.resolve(META.data);
  if (META.pending) return META.pending;
  META.pending = api('/api/meta', { auth: false }).then(function (d) {
    META.data = d || {};
    return META.data;
  }).catch(function (e) {
    META.pending = null;   // 失败不缓存，下次进入重试
    throw e;
  }).then(function (v) {
    META.pending = null;
    return v;
  });
  return META.pending;
}

// 组状态推进：唯一硬约束（transition 端点首行就是 role !== 'ADMIN' → 403 ADMIN_ONLY/PERMISSION_DENIED）
const GROUP_TRANSITION_ROLES = ['ADMIN'];

function writeRolesOf(meta, type) {
  const m = (meta && meta.archiveWriteRoles) || {};
  return Array.isArray(m[type]) ? m[type].slice() : [];
}

function roleCanWriteType(meta, role, type) {
  if (!role || !type) return false;
  return writeRolesOf(meta, type).indexOf(role) >= 0;
}

function roleCanSendQuote(meta, role) {
  const steps = ((meta && meta.flowStages) || {}).mainSteps || [];
  const s05 = steps.filter(function (s) { return s && s.key === 'S-05'; })[0];
  const roles = (s05 && Array.isArray(s05.ownerRoles)) ? s05.ownerRoles : [];
  return !!role && roles.indexOf(role) >= 0;
}

function roleCanTransitionGroup(role) {
  return GROUP_TRANSITION_ROLES.indexOf(role) >= 0;
}

// 角色 → 中文：优先 meta.roles（与后端枚举同源），再退页面内的静态表
function metaRoleLabel(meta, role) {
  const roles = (meta && meta.roles) || [];
  const hit = roles.filter(function (r) { return r && r.key === role; })[0];
  return (hit && hit.label) || S02_ROLE_LABEL[role] || role || '未识别角色';
}

function metaStateLabel(meta, key) {
  const st = (meta && meta.projectStates) || [];
  const hit = st.filter(function (s) { return s && s.key === key; })[0];
  return (hit && hit.label) || key || '—';
}

function metaArchiveTypes(meta) {
  const t = (meta && meta.archiveTypes) || [];
  return Array.isArray(t) ? t.slice() : [];
}

// 文本写入 data-ov（用 textContent，天然免转义）
function setOv(el, key, text) {
  const box = $('[data-ov="' + key + '"]', el);
  if (!box) return;
  box.textContent = String(text === null || text === undefined || text === '' ? '—' : text);
}

function fillOv(el, keys, text) { keys.forEach(function (k) { setOv(el, k, text); }); }

/* ============================================================
 * 时区口径：时间戳一律转「浏览器本地时区」再显示
 * ------------------------------------------------------------
 * 【为什么必须分两个函数】
 *   后端所有时间都由 `new Date().toISOString()` 生成，即 **UTC**（形如
 *   2026-12-06T07:37:47.282Z）。前端此前用 fmtDT / fmtDate 做**纯字符串切片**，
 *   等于直接把 UTC 当本地时间显示，在北京时间（UTC+8）下：
 *     · fmtDT    → 恒偏 8 小时（下午 3 点造的记录，屏上写 07:37）；
 *     · fmtDate  → 每天本地 16:00 之后产生的记录**日期错一天**，
 *                  跨年时（UTC 12-31 20:00 → 本地次年 01-01 04:00）**年份错一年**。
 *   合同签署日、竣工验收日、质保起算日都在这条线上，不能含糊。
 *
 * 【绝不能一刀切】库里另有一类**纯日期字段**（progress.planStart/planEnd、
 *   warranty.until 等）本身就是 'YYYY-MM-DD'，没有时刻、没有时区含义。
 *   对它们做 -8h 偏移会把 '2026-11-02' 变成 '2026-11-01'，**把对的改成错的**。
 *   所以纯日期继续走 fmtDate（它只截前 10 位，对纯日期恰好是恒等变换），
 *   时间戳才走下面的 fmtLocal*。
 *
 * 【脏数据兼容】不可解析的值不产出 'Invalid Date' 这种鬼东西：
 *   · 空值 → '—'（与全站空态一致）
 *   · 能解析但不是合法 Date（脏串/手改数据）→ **原样回显**，便于暴露问题
 *   宁可让人看到 '2026-13-45' 这种原始脏值，也不要静默显示成一个看似正常的日期。
 * ============================================================ */

/**
 * UTC 时间戳 → 本地 'YYYY-MM-DD HH:mm'。
 * 接受 ISO 时间戳；纯日期（无 T/无时刻）退回 fmtDate，不做时区偏移。
 */
function fmtLocalDT(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '—';
  // 纯日期（'YYYY-MM-DD'）没有时刻，偏移会改错日子；直接按日期显示。
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) {
    // 脏数据：能被 fmtDate 认出来就按日期显示，否则原样回显（不造 Invalid Date）
    return fmtDate(s) === '—' ? s : fmtDate(s);
  }
  const d = new Date(t);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
    + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

/**
 * UTC 时间戳 → 本地 'YYYY-MM-DD'。
 * **只用于时间戳**；纯日期字段请继续用 fmtDate，不要换成这个。
 */
function fmtLocalDate(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s; // 纯日期恒等返回，拒绝偏移
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return fmtDate(s) === '—' ? s : fmtDate(s);
  const d = new Date(t);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

/**
 * 「本地今天」的 'YYYY-MM-DD'。
 * 不能写 new Date().toISOString().slice(0,10)：那是 UTC 日期，东八区 00:00–08:00
 * 之间会给出昨天。凡是「默认填今天」的表单（屏 43 施工日志等）都必须走这里。
 */
function todayLocalDate() {
  const d = new Date();
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

// 提交中态：按钮文本 + disabled，避免连点产生重复单据
function busyBtn(btn, on, label) {
  if (!btn) return;
  if (on) {
    btn.dataset.idle = btn.textContent;
    btn.textContent = label || '提交中…';
    btn.disabled = true;
    if (btn.className.indexOf('disabled') < 0) btn.className += ' disabled';
  } else {
    btn.disabled = false;
    btn.className = btn.className.replace(/\s*disabled/g, '');
    if (btn.dataset.idle) btn.textContent = btn.dataset.idle;
  }
}

// 加载中把一组动作按钮置灰（O3 类：屏 render 在 mode!=='ok' 时早退不重算按钮，
// 若 loading 不置灰，按钮会保留上次渲染的「可点」状态）。照 s33Loading 的写法抽成公共函数，
// 避免每个屏各写一遍 className 拼接。**只改 disabled/class，不改文案**（交给 render 恢复）。
function loadingBtnsSet(el, sels) {
  (sels || []).forEach(function (sel) {
    const b = $(sel, el);
    if (!b) return;
    b.disabled = true;
    b.className = (b.className || '').replace(/\s*disabled/g, '') + ' disabled';
  });
}

async function loadMyGroups() {
  const list = await fetchAllPaged('/api/groups');
  return Array.isArray(list.items) ? list.items.filter(function (g) { return g && g.code; }) : [];
}

function fillGroupPicker(sel, groups, current, onPick) {
  if (!sel) return;
  sel.innerHTML = groups.map(function (g) {
    const st = String(g.statusLabel || g.status || '');
    return '<option value="' + esc(g.code) + '">'
      + esc(g.code + ' · ' + (g.name || '未命名组') + (st ? ' · ' + st : '')) + '</option>';
  }).join('');
  if (current && groups.some(function (g) { return g.code === current; })) sel.value = current;
  sel.onchange = function () { onPick(String(sel.value || '')); };
}

// ============================================================
// 屏 12 · 管理合同与平台租约（GET/POST /api/flow/contracts · /{id}/(sign|return)）
// ============================================================
const CONTRACT_STATUS = {
  DRAFT: { t: '待签', c: 'amber' },
  SIGNED: { t: '已签', c: 'green' },
  RETURNED: { t: '已退回', c: 'red' },
};
function contractState(s) {
  const k = String(s || '');
  return CONTRACT_STATUS[k] || { t: k || '—', c: 'line' };
}

const S12 = { seq: 0, bound: false, role: '', meta: null, groups: [], code: '', items: [], filter: '', mode: 'loading', busy: false };

function enterContracts(el) {
  if (!el) return;
  if (!S12.bound) {
    S12.bound = true;
    const reload = $('#s12-reload', el);
    if (reload) reload.addEventListener('click', function () { loadContracts(el); });
    const chips = $('[data-ov-rows="s12-filter"]', el);
    if (chips) {
      chips.addEventListener('click', function (e) {
        const c = e.target.closest ? e.target.closest('[data-status]') : null;
        if (!c) return;
        S12.filter = c.getAttribute('data-status') || '';
        renderS12Filter(el);
        renderS12List(el);
      });
    }
    const list = $('[data-ov-rows="s12-list"]', el);
    if (list) {
      list.addEventListener('click', function (e) {
        const b = e.target.closest ? e.target.closest('[data-sign]') : null;
        if (!b) return;
        signContract(el, b.getAttribute('data-sign'));
      });
    }
    const create = $('#s12-create', el);
    if (create) create.addEventListener('click', function () { createContract(el); });
  }
  loadContracts(el);
}

function s12SetVisible(el, perm, main) {
  const p = $('#s12-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s12-main', el);
  if (m) m.hidden = !main;
}

function s12Loading(el) {
  S12.mode = 'loading';
  s12SetVisible(el, false, true);
  fillOv(el, ['s12-g-name', 's12-g-tag'],
    '加载中…');
  ['s12-k-total', 's12-k-signed', 's12-k-pending', 's12-k-returned'].forEach(function (k) { paint(el, k, '…', true); });
  fillOv(el, ['s12-g-role', 's12-list-head', 's12-lease-tag', 's12-lease-count', 's12-lease-note', 's12-create-tag', 's12-create-note'], '加载中…');
  const chips = $('[data-ov-rows="s12-filter"]', el);
  if (chips) chips.innerHTML = '';
  const rows = $('[data-ov-rows="s12-list"]', el);
  if (rows) rows.innerHTML = emptyRow('加载中…');
  setOv(el, 's12-hint', '正在读取合同列表…');
  // 加载中把动作按钮置灰：此时 S12.groups 可能是上一组的旧数据，按钮若保留上次
  // 可点状态，用户能在加载中点到（与 O3 s33Loading 同口径，见 check:loadingbtn）。
  loadingBtnsSet(el, ['#s12-create']);
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
  showErr($('#s12-err', el), '');
}

async function loadContracts(el, keepCode) {
  const seq = ++S12.seq;
  const errBox = $('#s12-err', el);
  s12Loading(el);
  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S12.seq) return;
    S12.meta = meta;
    S12.role = String(((meRes || {}).user || {}).role || '');
    S12.groups = groups;

    if (!groups.length) {
      S12.mode = 'nogroup';
      renderS12(el);
      const st = $('.status .st-right', el);
      if (st) st.textContent = '空 · 无可见项目组';
      return;
    }

    let code = keepCode || S12.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    S12.code = code;
    fillGroupPicker($('#s12-group', el), groups, code, function (v) {
      S12.code = v;
      loadContracts(el, v);
    });

    // 默认分页 20 条会漏，统一 fetchAllPaged
    const list = await fetchAllPaged('/api/flow/contracts', { projectId: code, type: 'project_contract' });
    if (seq !== S12.seq) return;
    S12.items = (list.items || []).filter(function (x) { return x && x.type === 'project_contract'; });
    S12.mode = 'ok';
    renderS12(el);
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + code;
  } catch (e) {
    if (seq !== S12.seq) return;
    if (e && e.status === 401) return;
    S12.mode = 'perm';
    renderS12(el);
    // 透传后端 message（403 PERMISSION_DENIED / NOT_GROUP_MEMBER / 410 SEALED 各有不同原因）
    sTxt(el, 's12-perm-text', '后端拒绝：' + ((e && e.message) || errText(e)) + '（当前角色 ' + (S12.role || '—') + '）');
    setOv(el, 's12-hint', '读取被拒：' + ((e && e.message) || errText(e)));
    const st = $('.status .st-right', el);
    if (st) st.textContent = '无权限 · ' + (S12.role || '');
  }
}

function renderS12(el) {
  if (S12.mode !== 'ok') {
    s12SetVisible(el, S12.mode === 'perm', false);
    if (S12.mode === 'nogroup') {
      s12SetVisible(el, false, false);
      setOv(el, 's12-hint', '空态：当前账号没有可见项目组，无合同可显示。');
    }
    return;
  }
  s12SetVisible(el, false, true);

  const g = S12.groups.filter(function (x) { return x.code === S12.code; })[0] || {};
  const role = S12.role;
  const canWrite = roleCanWriteType(S12.meta, role, 'project_contract');
  const writers = writeRolesOf(S12.meta, 'project_contract')
    .map(function (r) { return metaRoleLabel(S12.meta, r); }).join(' / ') || '（后端未配置）';

  setOv(el, 's12-g-name', g.name || S12.code || '未命名项目组');
  const stTag = $('[data-ov="s12-g-tag"]', el);
  if (stTag) stTag.innerHTML = '<span class="tag ' + (String(g.status) === 'ACTIVE' ? 'blue' : 'line') + '">'
    + esc(g.statusLabel || g.status || '—') + '</span>';
  setOv(el, 's12-g-role', metaRoleLabel(S12.meta, role) + ' · ' + (canWrite ? '可新建/签署' : '只读'));

  const all = S12.items;
  const signed = all.filter(function (c) { return c.status === 'SIGNED'; }).length;
  const pending = all.filter(function (c) { return c.status === 'DRAFT'; }).length;
  const returned = all.filter(function (c) { return c.status === 'RETURNED'; }).length;
  paint(el, 's12-k-total', String(all.length));
  paint(el, 's12-k-signed', String(signed));
  paint(el, 's12-k-pending', String(pending));
  paint(el, 's12-k-returned', String(returned));
  setOv(el, 's12-list-head', all.length + ' 份 · 写归口：' + writers);

  renderS12Filter(el);
  renderS12List(el);

  // 平台租约：无独立类型字段，按标题/备注识别，识别不到就说识别不到
  const leases = all.filter(function (c) { return /租约|lease/i.test(String(c.title || '') + String(c.note || '')); });
  const lt = $('[data-ov="s12-lease-tag"]', el);
  if (lt) lt.innerHTML = '<span class="tag ' + (leases.length ? 'blue' : 'line') + '">'
    + (leases.length ? leases.length + ' 份租约' : '暂无租约') + '</span>';
  setOv(el, 's12-lease-count', String(leases.length) + ' 份');
  setOv(el, 's12-lease-note',
    '口径：后端没有「平台租约」独立合同类型，租约归入 project_contract，本卡按标题/备注含「租约」计数；'
    + '席位租用费、交易服务费率、本期应付、管理费率均无字段，三方盖章无端点——不是本屏没接，是后端未建模。');

  // 新建：按能力开关，不按角色硬编码
  const cTag = $('[data-ov="s12-create-tag"]', el);
  if (cTag) cTag.innerHTML = '<span class="tag ' + (canWrite ? 'green' : 'line') + '">' + (canWrite ? '可写' : '只读') + '</span>';
  const createBtn = $('#s12-create', el);
  if (createBtn) {
    createBtn.disabled = !canWrite;
    createBtn.className = 'btn' + (canWrite ? '' : ' disabled');
  }
  const titleInput = $('#s12-title', el);
  const amountInput = $('#s12-amount', el);
  if (titleInput) titleInput.disabled = !canWrite;
  if (amountInput) amountInput.disabled = !canWrite;
  setOv(el, 's12-create-note', canWrite
    ? '新建后状态为 DRAFT（待签），签署走 POST /api/flow/contracts/{id}/sign。'
    : '当前角色（' + metaRoleLabel(S12.meta, role) + '）无 project_contract 写权限：'
      + '该类型归口 ' + writers + '，本屏只做查阅与状态跟踪。这不是前端限制，是服务端写矩阵（archiveWriteRoles）的结论。');

  setOv(el, 's12-hint', all.length
    ? '合同共 ' + all.length + ' 份：待签 ' + pending + ' / 已签 ' + signed + ' / 已退回 ' + returned + '。'
    : '空态：本组尚无 project_contract 合同。管理合同与平台租约都由该类型承载，'
      + (canWrite ? '可在下方新建第一份。' : '需由 ' + writers + ' 归口创建。'));
}

function renderS12Filter(el) {
  const box = $('[data-ov-rows="s12-filter"]', el);
  if (!box) return;
  const all = S12.items;
  const defs = [
    { k: '', t: '全部', n: all.length },
    { k: 'DRAFT', t: '待签', n: all.filter(function (c) { return c.status === 'DRAFT'; }).length },
    { k: 'SIGNED', t: '已签', n: all.filter(function (c) { return c.status === 'SIGNED'; }).length },
    { k: 'RETURNED', t: '已退回', n: all.filter(function (c) { return c.status === 'RETURNED'; }).length },
  ];
  box.innerHTML = '<div class="row wrap">' + defs.map(function (d) {
    const on = S12.filter === d.k;
    return '<span class="tag ' + (on ? 'blue' : 'line') + '" data-status="' + esc(d.k) + '" role="button" tabindex="0">'
      + esc(d.t + ' ' + d.n) + '</span>';
  }).join('') + '</div>';
}

function renderS12List(el) {
  const box = $('[data-ov-rows="s12-list"]', el);
  if (!box) return;
  const canWrite = roleCanWriteType(S12.meta, S12.role, 'project_contract');
  const rows = S12.items.filter(function (c) { return !S12.filter || c.status === S12.filter; });

  if (!rows.length) {
    box.innerHTML = S12.items.length
      ? '<div class="sk-row"><span class="rk">该状态下没有合同</span><span class="rv">—</span></div>'
      : '<div class="sk-row"><span class="rk">本组还没有管理合同 / 平台租约</span>'
        + '<span class="rv"><span class="ph-load">由 ' + esc(writeRolesOf(S12.meta, 'project_contract')
          .map(function (r) { return metaRoleLabel(S12.meta, r); }).join('/') || '归口角色') + ' 创建</span></span></div>';
    return;
  }

  rows.sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
  box.innerHTML = rows.map(function (c) {
    const st = contractState(c.status);
    const money = c.amount === null || c.amount === undefined ? '未填金额' : fmtMoney(c.amount, true);
    const meta = [c.id, money];
    if (c.signedAt) meta.push('签署 ' + fmtLocalDT(c.signedAt));
    else meta.push('创建 ' + fmtLocalDT(c.createdAt));
    if (c.quoteId) meta.push('源报价 ' + c.quoteId);
    const act = (canWrite && c.status !== 'SIGNED')
      ? '<button type="button" class="btn xs ghost" data-sign="' + esc(c.id) + '">签署</button>'
      : '';
    return '<div class="sk-row doc-row">'
      + '<span class="rk"><b>' + esc(c.title || '未命名合同') + '</b><em>' + esc(meta.join(' · ')) + '</em></span>'
      + '<span class="rv"><span class="tag ' + st.c + '">' + esc(st.t) + '</span>' + act + '</span>'
      + '</div>';
  }).join('');
}

async function signContract(el, id) {
  if (!id || S12.busy) return;
  // loading 兜底：按钮已在 loading 时置灰，这里再拦一道（键盘/脚本或状态未刷）。
  if (S12.mode !== 'ok') return;
  const errBox = $('#s12-err', el);
  const btn = $('[data-sign="' + id + '"]', el);
  S12.busy = true;
  busyBtn(btn, true, '签署中…');
  showErr(errBox, '');
  try {
    await api('/api/flow/contracts/' + encodeURIComponent(id) + '/sign', {
      method: 'POST',
      body: { signed: true },
    });
    toast('已签署 ' + id);
    S12.busy = false;
    await loadContracts(el, S12.code);   // 回读服务端状态，不本地改
  } catch (e) {
    S12.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, '签署失败：' + ((e && e.message) || errText(e)));
  }
}

async function createContract(el) {
  if (S12.busy) return;
  if (S12.mode !== 'ok') return;   // loading 兜底（同 signContract）
  const errBox = $('#s12-err', el);
  const btn = $('#s12-create', el);
  const title = String(($('#s12-title', el) || {}).value || '').trim();
  const amountRaw = String(($('#s12-amount', el) || {}).value || '').trim();
  if (!title) { showErr(errBox, '请填写合同名称（后端必填 title）'); return; }
  if (amountRaw && !/^\d+(\.\d{1,2})?$/.test(amountRaw)) { showErr(errBox, '金额只能是数字（可带两位小数），或留空'); return; }
  S12.busy = true;
  busyBtn(btn, true, '提交中…');
  showErr(errBox, '');
  try {
    const body = { projectId: S12.code, type: 'project_contract', title: title };
    if (amountRaw) body.amount = Number(amountRaw);
    const r = await api('/api/flow/contracts', { method: 'POST', body: body });
    const cid = r && r.contract ? r.contract.id : '';
    toast('已新建合同 ' + (cid || '') + '（待签）');
    const t = $('#s12-title', el); if (t) t.value = '';
    const a = $('#s12-amount', el); if (a) a.value = '';
    S12.busy = false;
    busyBtn(btn, false);
    await loadContracts(el, S12.code);
  } catch (e) {
    S12.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, '新建失败：' + ((e && e.message) || errText(e)));
  }
}

// ============================================================
// 屏 13 · 在线交易与多方议价（GET/POST /api/flow/quotes · /{id}/(reply|negotiate|finalize)）
// ------------------------------------------------------------
// reply / negotiate / finalize 的权限各不相同（被指定收件方 / 多方 / 发送方·业主·管理员），
// 前端**不写死**任何一条：按钮一律渲染，403 时把后端 message 原样显示。
// ============================================================
const QUOTE_STATUS = {
  SENT: { t: '待回复', c: 'amber' },
  NEGOTIATING: { t: '议价中', c: 'blue' },
  FINALIZED: { t: '已定价', c: 'green' },
};
function quoteState(s) {
  const k = String(s || '');
  return QUOTE_STATUS[k] || { t: k || '—', c: 'line' };
}

const S13 = { seq: 0, bound: false, role: '', meta: null, code: '', items: [], sel: '', mode: 'loading', busy: false };

function enterQuotes(el) {
  if (!el) return;
  if (!S13.bound) {
    S13.bound = true;
    const reload = $('#s13-reload', el);
    if (reload) reload.addEventListener('click', function () { loadQuotes(el); });
    const list = $('[data-ov-rows="s13-list"]', el);
    if (list) {
      list.addEventListener('click', function (e) {
        const r = e.target.closest ? e.target.closest('[data-quote]') : null;
        if (!r) return;
        S13.sel = r.getAttribute('data-quote') || '';
        renderS13List(el);
        renderS13Act(el);
      });
    }
    const reply = $('#s13-reply', el);
    if (reply) reply.addEventListener('click', function () { quoteAction(el, 'reply'); });
    const nego = $('#s13-nego', el);
    if (nego) nego.addEventListener('click', function () { quoteAction(el, 'negotiate'); });
    const fin = $('#s13-final', el);
    if (fin) fin.addEventListener('click', function () { quoteAction(el, 'finalize'); });
    const send = $('#s13-send', el);
    if (send) send.addEventListener('click', function () { sendQuote(el); });
  }
  loadQuotes(el);
}

function s13SetVisible(el, perm, main) {
  const p = $('#s13-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s13-main', el);
  if (m) m.hidden = !main;
}

function s13Loading(el) {
  S13.mode = 'loading';
  s13SetVisible(el, false, true);
  fillOv(el, ['s13-g-name', 's13-g-tag', 's13-role', 's13-visible-rule', 's13-list-head',
    's13-new-tag', 's13-new-note', 's13-hint'], '加载中…');
  ['s13-k-total', 's13-k-sent', 's13-k-nego', 's13-k-final'].forEach(function (k) { paint(el, k, '…', true); });
  const rows = $('[data-ov-rows="s13-list"]', el);
  if (rows) rows.innerHTML = emptyRow('加载中…');
  const act = $('#s13-act-card', el);
  if (act) act.hidden = true;
  loadingBtnsSet(el, ['#s13-reply', '#s13-nego', '#s13-final', '#s13-send']);
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
  showErr($('#s13-err', el), '');
}

async function loadQuotes(el) {
  const seq = ++S13.seq;
  const errBox = $('#s13-err', el);
  s13Loading(el);
  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    if (seq !== S13.seq) return;
    S13.meta = meta;
    S13.role = String(((meRes || {}).user || {}).role || '');
    const ctx = await getCtx();
    if (seq !== S13.seq) return;
    S13.code = (ctx && ctx.code) || '';
    if (!S13.code) {
      S13.mode = 'nogroup';
      s13SetVisible(el, false, false);
      setOv(el, 's13-hint', '空态：当前账号没有可见项目组，无报价上下文。');
      return;
    }
    const list = await fetchAllPaged('/api/flow/quotes', { projectId: S13.code });
    if (seq !== S13.seq) return;
    S13.items = Array.isArray(list.items) ? list.items : [];
    if (!S13.items.some(function (q) { return q.id === S13.sel; })) S13.sel = '';
    S13.mode = 'ok';
    renderS13(el);
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + S13.code + ' · ' + S13.items.length + ' 条';
  } catch (e) {
    if (seq !== S13.seq) return;
    if (e && e.status === 401) return;
    if (e && e.status === 403) {
      S13.mode = 'perm';
      s13SetVisible(el, true, false);
      sTxt(el, 's13-perm-text', '后端拒绝：' + ((e && e.message) || errText(e)) + '（当前角色 ' + (S13.role || '—') + '）');
      setOv(el, 's13-hint', '读取被拒：' + ((e && e.message) || errText(e)));
      const st = $('.status .st-right', el);
      if (st) st.textContent = '无权限 · ' + (S13.role || '');
      return;
    }
    S13.mode = 'fail';
    s13SetVisible(el, false, false);
    setOv(el, 's13-hint', '加载失败：' + ((e && e.message) || errText(e)));
    showErr(errBox, '加载失败：' + ((e && e.message) || errText(e)));
    const st = $('.status .st-right', el);
    if (st) st.textContent = '加载失败';
  }
}

function renderS13(el) {
  if (S13.mode !== 'ok') return;
  s13SetVisible(el, false, true);
  const role = S13.role;
  const canSend = roleCanSendQuote(S13.meta, role);

  setOv(el, 's13-g-name', S13.code || '未命名项目组');
  const tag = $('[data-ov="s13-g-tag"]', el);
  if (tag) tag.innerHTML = '<span class="tag ' + (S13.items.length ? 'blue' : 'line') + '">' + S13.items.length + ' 条报价</span>';
  setOv(el, 's13-role', metaRoleLabel(S13.meta, role));
  setOv(el, 's13-visible-rule', '发送方 / 被指定收件方 / 管理员 / 业主可见；其余角色（含项目管理员）不可见');

  const sent = S13.items.filter(function (q) { return q.status === 'SENT'; }).length;
  const nego = S13.items.filter(function (q) { return q.status === 'NEGOTIATING'; }).length;
  const fin = S13.items.filter(function (q) { return q.status === 'FINALIZED'; }).length;
  paint(el, 's13-k-total', String(S13.items.length));
  paint(el, 's13-k-sent', String(sent));
  paint(el, 's13-k-nego', String(nego));
  paint(el, 's13-k-final', String(fin));
  setOv(el, 's13-list-head', S13.items.length ? S13.items.length + ' 条 · 定向可见' : '0 条');

  renderS13List(el);
  renderS13Act(el);

  // 新建报价单：S-05 ownerRoles 说了算（DESIGN / ADMIN），PMA 置灰并说明归口
  const label = $('[data-ov="s13-new-tag"]', el);
  if (label) label.innerHTML = '<span class="tag ' + (canSend ? 'green' : 'line') + '">' + (canSend ? '可发送' : '不可发送') + '</span>';
  const btn = $('#s13-send', el);
  if (btn) { btn.disabled = !canSend; btn.className = 'btn' + (canSend ? '' : ' disabled'); }
  ['s13-to', 's13-items'].forEach(function (id) {
    const f = $('#' + id, el);
    if (f) f.disabled = !canSend;
  });
  const senders = ((S13.meta.flowStages || {}).mainSteps || [])
    .filter(function (s) { return s && s.key === 'S-05'; })[0];
  const senderLabels = ((senders && senders.ownerRoles) || [])
    .map(function (r) { return metaRoleLabel(S13.meta, r); }).join(' / ') || '（后端未配置）';
  setOv(el, 's13-new-note', canSend
    ? '发送后进入 WF_06，报价单定向送达指定成员（C3：收件人必须是本组指定成员）；C1 未过会返回 409 FLOW_STAGE_NOT_READY。'
    : '报价单由设计侧发送：POST /api/flow/quotes 的白名单是流程 S-05 的归口角色 ' + senderLabels
      + '，当前角色（' + metaRoleLabel(S13.meta, role) + '）不在其中，按钮置灰而不是等它 403。');

  setOv(el, 's13-hint', S13.items.length
    ? '点任意一条报价可展开回复 / 议价 / 确认定价；权限以服务端判定为准，403 会把原文显示在下方。'
    : '空态：当前角色在 ' + S13.code + ' 看不到任何报价单。定向隔离（C7）下，报价只对发送方与被指定收件方可见，'
      + '项目管理员不在定向通道内，因此本屏对 PMA 恒为空——这是设计使然，不是加载失败。');
}

function renderS13List(el) {
  const box = $('[data-ov-rows="s13-list"]', el);
  if (!box) return;
  if (!S13.items.length) {
    box.innerHTML = '<div class="sk-row"><span class="rk">无可显示的报价单</span>'
      + '<span class="rv"><span class="ph-load">定向通道内无本人</span></span></div>';
    return;
  }
  const rows = S13.items.slice().sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
  box.innerHTML = rows.map(function (q) {
    const st = quoteState(q.status);
    const n = Array.isArray(q.items) ? q.items.length : 0;
    const to = Array.isArray(q.toUserIds) ? q.toUserIds.length : 0;
    const on = S13.sel === q.id;
    return '<div class="sk-row doc-row sk-pick' + (on ? ' on' : '') + '" data-quote="' + esc(q.id) + '">'
      + '<span class="rk"><b>' + esc(q.id + ' · ' + n + ' 条目 → ' + to + ' 名收件方') + '</b>'
      + '<em>' + esc((q.fromName || q.from || '—') + ' · 第 ' + (q.round || 1) + ' 轮 · ' + fmtLocalDT(q.createdAt)) + '</em></span>'
      + '<span class="rv"><span class="tag ' + st.c + '">' + esc(st.t) + '</span></span>'
      + '</div>';
  }).join('');
}

function renderS13Act(el) {
  const card = $('#s13-act-card', el);
  const q = S13.items.filter(function (x) { return x.id === S13.sel; })[0];
  if (!card) return;
  if (!q) { card.hidden = true; return; }
  card.hidden = false;
  const st = quoteState(q.status);
  setOv(el, 's13-sel-title', q.id);
  const tg = $('[data-ov="s13-sel-tag"]', el);
  if (tg) tg.innerHTML = '<span class="tag ' + st.c + '">' + esc(st.t) + '</span>';
  setOv(el, 's13-sel-route', (q.fromName || q.from || '—') + ' → ' + ((q.toUserIds || []).join(', ') || '—'));
  const n = Array.isArray(q.items) ? q.items.length : 0;
  setOv(el, 's13-sel-meta', n + ' 条目 · 第 ' + (q.round || 1) + ' 轮 · ' + st.t + ' · 合计 ' + fmtMoney2(quoteTotal(q)));
  setOv(el, 's13-sel-note', q.status === 'FINALIZED'
    ? '已定价：报价已封存，回复与议价会被后端 409 QUOTE_SEALED 拒绝；确认定价可重复调用（幂等）。'
    : '三项动作的授权主体不同（收件方 / 多方 / 发送方·业主·管理员），前端不预判；若后端返回 403，'
      + '下方会显示服务端原文，例如「报价确定仅业主或管理员可执行」。');
}

function quoteTotal(q) {
  const items = Array.isArray(q && q.items) ? q.items : [];
  return items.reduce(function (sum, it) {
    const qty = Number(it && it.qty);
    const up = Number(it && it.unitPrice);
    if (!Number.isFinite(qty) || !Number.isFinite(up)) return sum;
    return sum + qty * up;
  }, 0);
}

async function quoteAction(el, action) {
  if (S13.busy) return;
  if (S13.mode !== 'ok') return;   // loading 兜底
  const q = S13.items.filter(function (x) { return x.id === S13.sel; })[0];
  const errBox = $('#s13-err', el);
  if (!q) { showErr(errBox, '请先点选一条报价单'); return; }
  const txt = String(($('#s13-text', el) || {}).value || '').trim();
  if (action !== 'finalize' && !txt) { showErr(errBox, action === 'reply' ? '请填写回复内容' : '请填写议价说明'); return; }
  const btn = $('#s13-' + (action === 'reply' ? 'reply' : action === 'negotiate' ? 'nego' : 'final'), el);
  S13.busy = true;
  busyBtn(btn, true, '提交中…');
  showErr(errBox, '');
  try {
    const body = action === 'finalize'
      ? { confirmed: true, totalAmount: quoteTotal(q) }
      : { content: txt };
    await api('/api/flow/quotes/' + encodeURIComponent(q.id) + '/' + action, { method: 'POST', body: body });
    const ta = $('#s13-text', el); if (ta) ta.value = '';
    toast(action === 'reply' ? '已回复' : action === 'negotiate' ? '已发起议价' : '已确认定价');
    S13.busy = false;
    busyBtn(btn, false);
    await loadQuotes(el);
  } catch (e) {
    S13.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    // 透传：QUOTE_SEALED / PERMISSION_DENIED / MISSING_FIELD 各自原因不同，不统一成「操作失败」
    showErr(errBox, (action === 'reply' ? '回复失败：' : action === 'negotiate' ? '议价失败：' : '确认定价失败：')
      + ((e && e.message) || errText(e)));
  }
}

function parseQuoteItems(raw) {
  return String(raw || '').split(/\n+/).map(function (line) {
    const s = line.trim();
    if (!s) return null;
    const p = s.split(/[,，]/).map(function (x) { return x.trim(); });
    if (!p[0]) return null;
    return {
      name: p[0],
      spec: p[1] || '',
      unit: p[2] || '',
      qty: Number(p[3]) || 0,
      unitPrice: p[4] === undefined || p[4] === '' ? null : Number(p[4]),
    };
  }).filter(Boolean);
}

async function sendQuote(el) {
  if (S13.busy) return;
  if (S13.mode !== 'ok') return;   // loading 兜底
  const errBox = $('#s13-err', el);
  const btn = $('#s13-send', el);
  const toRaw = String(($('#s13-to', el) || {}).value || '').trim();
  const itemsRaw = String(($('#s13-items', el) || {}).value || '').trim();
  const to = toRaw.split(/[,，\s]+/).filter(Boolean);
  const items = parseQuoteItems(itemsRaw);
  if (!to.length) { showErr(errBox, '请填写指定收件方（后端必填 toUserIds）'); return; }
  if (!items.length) { showErr(errBox, '请至少填写一条报价条目（后端必填 items）'); return; }
  S13.busy = true;
  busyBtn(btn, true, '发送中…');
  showErr(errBox, '');
  try {
    const r = await api('/api/flow/quotes', {
      method: 'POST',
      body: { projectId: S13.code, toUserIds: to, items: items },
    });
    const qid = r && r.quote ? r.quote.id : '';
    toast('已发送报价清单 ' + (qid || ''));
    const t = $('#s13-items', el); if (t) t.value = '';
    S13.busy = false;
    busyBtn(btn, false);
    await loadQuotes(el);
  } catch (e) {
    S13.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    // FLOW_STEP_FORBIDDEN / NOT_GROUP_MEMBER（C3）/ FLOW_STAGE_NOT_READY（C1）/ SELF_MESSAGE_FORBIDDEN
    showErr(errBox, '发送失败：' + ((e && e.message) || errText(e)));
  }
}

// ============================================================
// 屏 14 · 竣工归档申请（POST /api/archives · /{id}/archive · transition → COMPLETED）
// ------------------------------------------------------------
// 第二处权限矛盾的落地方式：
//   · ADMIN  → 直接「确认竣工（→ COMPLETED）」，调 /api/v2/admin/groups/{code}/transition
//   · 非 ADMIN（含 PMA）→ 只给「提交竣工申请」，申请以工单形式真实落库（POST /api/service/chat），
//     屏 15 可回读；「待平台确认竣工」由「存在竣工申请工单 + 组状态未 COMPLETED」推导，
//     不写死在本地内存，刷新/换设备后仍然成立。
// ============================================================
const S14 = { seq: 0, bound: false, role: '', meta: null, groups: [], code: '', group: null, archives: [], chat: [], ticketId: '', mode: 'loading', busy: false };
const S14_APPLY_MARK = '【竣工申请】';

function enterCompletion(el) {
  if (!el) return;
  if (!S14.bound) {
    S14.bound = true;
    const reload = $('#s14-reload', el);
    if (reload) reload.addEventListener('click', function () { loadCompletion(el); });
    const create = $('#s14-create', el);
    if (create) create.addEventListener('click', function () { createArchive(el); });
    const close = $('#s14-close', el);
    if (close) close.addEventListener('click', function () { doClose(el); });
    const list = $('[data-ov-rows="s14-list"]', el);
    if (list) {
      list.addEventListener('click', function (e) {
        const b = e.target.closest ? e.target.closest('[data-archive]') : null;
        if (!b) return;
        archiveOne(el, b.getAttribute('data-archive'));
      });
    }
    const typeSel = $('#s14-type', el);
    if (typeSel) typeSel.addEventListener('change', function () { renderS14New(el); });
  }
  loadCompletion(el);
}

function s14SetVisible(el, perm, main) {
  const p = $('#s14-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s14-main', el);
  if (m) m.hidden = !main;
}

function s14Loading(el) {
  S14.mode = 'loading';
  s14SetVisible(el, false, true);
  fillOv(el, ['s14-g-name', 's14-g-tag', 's14-g-status', 's14-g-rule', 's14-list-head',
    's14-new-tag', 's14-new-note', 's14-close-tag', 's14-app-state', 's14-close-state',
    's14-close-note', 's14-hint'], '加载中…');
  ['s14-k-arc', 's14-k-archived', 's14-k-draft', 's14-k-confirm'].forEach(function (k) { paint(el, k, '…', true); });
  const rows = $('[data-ov-rows="s14-list"]', el);
  if (rows) rows.innerHTML = emptyRow('加载中…');
  loadingBtnsSet(el, ['#s14-create', '#s14-close']);
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
  showErr($('#s14-err', el), '');
}

async function loadCompletion(el, keepCode) {
  const seq = ++S14.seq;
  const errBox = $('#s14-err', el);
  s14Loading(el);
  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S14.seq) return;
    S14.meta = meta;
    S14.role = String(((meRes || {}).user || {}).role || '');
    S14.groups = groups;

    if (!groups.length) {
      S14.mode = 'nogroup';
      s14SetVisible(el, false, false);
      setOv(el, 's14-hint', '空态：当前账号没有可见项目组，无竣工归档上下文。');
      return;
    }

    // 竣工是「逐组」动作：优先当前上下文组，其次挑一个 ACTIVE 组
    let code = keepCode || S14.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || '';
    }
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const active = groups.filter(function (g) { return String(g.status) === 'ACTIVE'; })[0];
      code = String((active || groups[0]).code);
    }
    S14.code = code;
    S14.group = groups.filter(function (g) { return g.code === code; })[0] || {};
    fillGroupPicker($('#s14-group', el), groups, code, function (v) {
      S14.code = v;
      loadCompletion(el, v);
    });

    // 类型下拉：9 类档案（meta.archiveTypes），保留已选
    fillS14Types(el);

    const [arcList, chatList] = await Promise.all([
      fetchAllPaged('/api/archives', { projectId: code }),
      fetchAllPaged('/api/service/chat', {}, { size: 50, maxPages: 6 }),
    ]);
    if (seq !== S14.seq) return;
    S14.archives = Array.isArray(arcList.items) ? arcList.items : [];
    S14.chat = Array.isArray(chatList.items) ? chatList.items : [];
    S14.ticketId = (chatList.first && chatList.first.ticket && chatList.first.ticket.id) || '';
    S14.mode = 'ok';
    renderS14(el);
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + code;
  } catch (e) {
    if (seq !== S14.seq) return;
    if (e && e.status === 401) return;
    if (e && e.status === 403) {
      S14.mode = 'perm';
      s14SetVisible(el, true, false);
      sTxt(el, 's14-perm-text', '后端拒绝：' + ((e && e.message) || errText(e)) + '（当前角色 ' + (S14.role || '—') + '）');
      setOv(el, 's14-hint', '读取被拒：' + ((e && e.message) || errText(e)));
      const st = $('.status .st-right', el);
      if (st) st.textContent = '无权限 · ' + (S14.role || '');
      return;
    }
    S14.mode = 'fail';
    s14SetVisible(el, false, false);
    showErr(errBox, '加载失败：' + ((e && e.message) || errText(e)));
    setOv(el, 's14-hint', '加载失败：' + ((e && e.message) || errText(e)));
    const st = $('.status .st-right', el);
    if (st) st.textContent = '加载失败';
  }
}

function fillS14Types(el) {
  const sel = $('#s14-type', el);
  if (!sel) return;
  const types = metaArchiveTypes(S14.meta);
  const prev = sel.value;
  sel.innerHTML = types.map(function (t) {
    return '<option value="' + esc(t.type) + '">' + esc(t.type + ' · ' + t.label) + '</option>';
  }).join('');
  if (prev && types.some(function (t) { return t.type === prev; })) sel.value = prev;
  else {
    // 默认选 documents（竣工归档最常见），没有就第一条
    const d = types.filter(function (t) { return t.type === 'documents'; })[0];
    if (d) sel.value = 'documents';
  }
}

function s14ApplyOf(code) {
  const hits = S14.chat.filter(function (c) {
    return c && String(c.content || '').indexOf(S14_APPLY_MARK) >= 0
      && (!c.projectId || String(c.projectId) === String(code));
  });
  hits.sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
  return hits[0] || null;
}

function renderS14(el) {
  if (S14.mode !== 'ok') return;
  s14SetVisible(el, false, true);
  const g = S14.group || {};
  const role = S14.role;
  const status = String(g.status || '');
  const isAdmin = roleCanTransitionGroup(role);
  const apply = s14ApplyOf(S14.code);
  const done = ['COMPLETED', 'WARRANTY', 'CLOSED'].indexOf(status) >= 0;

  setOv(el, 's14-g-name', g.name || S14.code || '未命名项目组');
  const tag = $('[data-ov="s14-g-tag"]', el);
  if (tag) tag.innerHTML = '<span class="tag ' + (done ? 'green' : status === 'ACTIVE' ? 'blue' : 'line') + '">'
    + esc(g.statusLabel || status || '—') + '</span>';
  setOv(el, 's14-g-status', (g.statusLabel || status || '—') + '（' + (status || '—') + '）');
  setOv(el, 's14-g-rule',
    '竣工 = 组状态 COMPLETED；按 PROJECT_TRANSITIONS 只能从 ACTIVE 转，且只有平台管理员能推');

  const archived = S14.archives.filter(function (a) { return a.status === 'ARCHIVED'; }).length;
  const draft = S14.archives.filter(function (a) { return a.status === 'DRAFT'; }).length;
  paint(el, 's14-k-arc', String(S14.archives.length));
  paint(el, 's14-k-archived', String(archived));
  paint(el, 's14-k-draft', String(draft));
  paint(el, 's14-k-confirm', done ? '已竣工' : (apply ? '待平台确认' : '未申请'));
  setOv(el, 's14-list-head', S14.archives.length + ' 件 · 已归档 ' + archived);

  renderS14List(el);
  renderS14New(el);

  // ---- 竣工申请 / 竣工确认 ----
  const closeTag = $('[data-ov="s14-close-tag"]', el);
  if (closeTag) {
    closeTag.innerHTML = '<span class="tag ' + (done ? 'green' : (apply ? 'amber' : 'line')) + '">'
      + (done ? '已竣工' : (apply ? '待平台确认竣工' : '未提交')) + '</span>';
  }
  setOv(el, 's14-app-state', apply
    ? '已提交 ' + fmtLocalDT(apply.createdAt) + (S14.ticketId ? ' · 工单 ' + S14.ticketId : '')
    : '未提交（点下方按钮发起）');
  setOv(el, 's14-close-state', isAdmin
    ? (done ? '已是 ' + (g.statusLabel || status) + '，无需再推进' : status + ' → COMPLETED（可推进）')
    : (done ? '已是 ' + (g.statusLabel || status) : status + ' · 待平台管理员在后台确认竣工'));

  const btn = $('#s14-close', el);
  if (btn) {
    const disable = done;
    btn.disabled = disable;
    btn.className = 'btn' + (disable ? ' disabled' : (isAdmin ? '' : ' ghost'));
    btn.textContent = disable ? '已竣工' : (isAdmin ? '确认竣工（→ COMPLETED）' : '提交竣工申请');
  }
  setOv(el, 's14-close-note', isAdmin
    ? '管理员路径：POST /api/v2/admin/groups/{code}/transition {to:"COMPLETED"}；'
      + '目标不在枚举 → 400 INVALID_TARGET，当前状态转不过去 → 409 INVALID_TRANSITION，两种错误都原样显示后端 message。'
    : '竣工状态由平台管理员在后台确认（transition 端点硬约束 ADMIN，项目管理员调用必然 403）。'
      + '本按钮提交的是一张真实工单（后端无独立竣工申请端点），屏 15 可回读；平台确认后这里自动变「已竣工」。');

  setOv(el, 's14-hint', '归档件 ' + S14.archives.length + ' 条（已归档 ' + archived + ' / 草稿 ' + draft + '）。'
    + (done ? '组已竣工，后续进入维保与封存流程。'
      : '竣工前请先把竣工资料归档到位；状态推进归平台管理员。'));
}

function renderS14List(el) {
  const box = $('[data-ov-rows="s14-list"]', el);
  if (!box) return;
  const labels = {};
  metaArchiveTypes(S14.meta).forEach(function (t) { labels[t.type] = t.label; });
  if (!S14.archives.length) {
    box.innerHTML = '<div class="sk-row"><span class="rk">本组尚无竣工归档件</span>'
      + '<span class="rv"><span class="ph-load">归档件为空是常态</span></span></div>';
    return;
  }
  const rows = S14.archives.slice().sort(function (a, b) {
    const s = String(a.status || '') === 'ARCHIVED' ? 1 : 0;
    const t = String(b.status || '') === 'ARCHIVED' ? 1 : 0;
    if (s !== t) return s - t;   // 草稿优先露出（待办在前）
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });
  box.innerHTML = rows.map(function (a) {
    const st = String(a.status || '');
    const tagCls = st === 'ARCHIVED' ? 'green' : st === 'SEALED' ? 'line' : 'amber';
    const tagTxt = st === 'ARCHIVED' ? '已归档' : st === 'SEALED' ? '已封存' : (st === 'DRAFT' ? '草稿' : (st || '—'));
    const canWrite = roleCanWriteType(S14.meta, S14.role, a.type);
    const act = (canWrite && st !== 'ARCHIVED' && st !== 'SEALED')
      ? '<button type="button" class="btn xs ghost" data-archive="' + esc(a.id) + '">归档</button>'
      : '';
    return '<div class="sk-row doc-row">'
      + '<span class="rk"><b>' + esc(a.title || '未命名档案') + '</b>'
      + '<em>' + esc((labels[a.type] || a.type || '—') + ' · ' + (a.version || 'v1') + ' · ' + fmtLocalDT(a.createdAt || a.updatedAt)) + '</em></span>'
      + '<span class="rv"><span class="tag ' + tagCls + '">' + esc(tagTxt) + '</span>' + act + '</span>'
      + '</div>';
  }).join('');
}

function renderS14New(el) {
  const sel = $('#s14-type', el);
  const type = sel ? String(sel.value || '') : '';
  const canWrite = roleCanWriteType(S14.meta, S14.role, type);
  const writers = writeRolesOf(S14.meta, type).map(function (r) { return metaRoleLabel(S14.meta, r); }).join(' / ') || '（无）';
  const btn = $('#s14-create', el);
  if (btn) { btn.disabled = !canWrite; btn.className = 'btn' + (canWrite ? '' : ' disabled'); }
  const titleInput = $('#s14-title', el);
  if (titleInput) titleInput.disabled = !canWrite;
  const tg = $('[data-ov="s14-new-tag"]', el);
  if (tg) tg.innerHTML = '<span class="tag ' + (canWrite ? 'green' : 'line') + '">' + (canWrite ? '可建档' : '只读') + '</span>';
  setOv(el, 's14-new-note', canWrite
    ? '建档后为 DRAFT，再点行内「归档」变 ARCHIVED；建档与归档都要通过 archiveWriteRoles 校验。'
    : '当前角色（' + metaRoleLabel(S14.meta, S14.role) + '）对「' + (type || '该类型')
      + '」无写权限：归口 ' + writers + '。这不是前端限制，是服务端 archiveWriteRoles 的结论——'
      + 'PROJECT_ADMIN 在 9 类档案上的写集合为空，故 PMA 只能查阅。');
}

async function createArchive(el) {
  if (S14.busy) return;
  if (S14.mode !== 'ok') return;   // loading 兜底
  const errBox = $('#s14-err', el);
  const btn = $('#s14-create', el);
  const type = String(($('#s14-type', el) || {}).value || '');
  const title = String(($('#s14-title', el) || {}).value || '').trim();
  if (!type || !title) { showErr(errBox, '请选择档案类型并填写名称（后端必填 type / title）'); return; }
  S14.busy = true;
  busyBtn(btn, true, '提交中…');
  showErr(errBox, '');
  try {
    await api('/api/archives', { method: 'POST', body: { projectId: S14.code, type: type, title: title, version: 'v1' } });
    toast('已建档（DRAFT）');
    const t = $('#s14-title', el); if (t) t.value = '';
    S14.busy = false;
    busyBtn(btn, false);
    await loadCompletion(el, S14.code);
  } catch (e) {
    S14.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    // DUPLICATE_ARCHIVE 409 / PERMISSION_DENIED 403 / MISSING_FIELD 400 原样透出
    showErr(errBox, '建档失败：' + ((e && e.message) || errText(e)));
  }
}

async function archiveOne(el, id) {
  if (!id || S14.busy) return;
  if (S14.mode !== 'ok') return;   // loading 兜底
  const errBox = $('#s14-err', el);
  const btn = $('[data-archive="' + id + '"]', el);
  S14.busy = true;
  busyBtn(btn, true, '归档中…');
  showErr(errBox, '');
  try {
    await api('/api/archives/' + encodeURIComponent(id) + '/archive', { method: 'POST', body: { note: '竣工归档' } });
    toast('已归档 ' + id);
    S14.busy = false;
    busyBtn(btn, false);
    await loadCompletion(el, S14.code);
  } catch (e) {
    S14.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, '归档失败：' + ((e && e.message) || errText(e)));
  }
}

async function doClose(el) {
  if (S14.busy) return;
  if (S14.mode !== 'ok') return;   // loading 兜底
  const errBox = $('#s14-err', el);
  const btn = $('#s14-close', el);
  const isAdmin = roleCanTransitionGroup(S14.role);
  const code = S14.code;
  if (!code) return;
  S14.busy = true;
  showErr(errBox, '');
  busyBtn(btn, true, isAdmin ? '推进中…' : '提交中…');
  try {
    if (isAdmin) {
      const r = await api('/api/v2/admin/groups/' + encodeURIComponent(code) + '/transition', {
        method: 'POST',
        body: { to: 'COMPLETED' },
      });
      // v2 端点回的是 { group }（groupLifecycleView），没有 from/to 字段；
      // 文案用「推进前组状态 → 回包里的新状态」，不要假设不存在的字段
      const before = S14.group ? (S14.group.statusLabel || S14.group.status || '—') : '—';
      const after = (r && r.group && (r.group.statusLabel || r.group.status)) || '已竣工';
      toast('组状态已推进：' + before + ' → ' + after);
    } else {
      const arcs = S14.archives.length;
      const archived = S14.archives.filter(function (a) { return a.status === 'ARCHIVED'; }).length;
      const r = await api('/api/service/chat', {
        method: 'POST',
        body: {
          projectId: code,
          content: S14_APPLY_MARK + ' ' + code + ' 竣工归档资料已就绪（归档件 ' + arcs + ' 条，其中已归档 ' + archived + ' 条），'
            + '申请确认竣工状态。提交人：' + (S14.role || '') + '。',
        },
      });
      const tid = (r && r.ticket && r.ticket.id) || '';
      toast('竣工申请已提交' + (tid ? '（工单 ' + tid + '）' : '') + '，待平台确认');
    }
    S14.busy = false;
    busyBtn(btn, false);
    await loadCompletion(el, code);
  } catch (e) {
    S14.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    // INVALID_TARGET / INVALID_TRANSITION / REVIEW_NOT_APPROVED / PERMISSION_DENIED 一律原样显示
    showErr(errBox, (isAdmin ? '推进失败：' : '提交失败：') + ((e && e.message) || errText(e)));
  }
}

// ============================================================
// 屏 15 · 平台协同 · @ 工单（GET/POST /api/service/chat · GET /api/notifications）
// ============================================================
const S15 = { seq: 0, bound: false, role: '', code: '', ticket: null, items: [], notif: [], unread: 0, members: [], mode: 'loading', busy: false };

function enterServiceChat(el) {
  if (!el) return;
  if (!S15.bound) {
    S15.bound = true;
    const reload = $('#s15-reload', el);
    if (reload) reload.addEventListener('click', function () { loadServiceChat(el); });
    const send = $('#s15-send', el);
    if (send) send.addEventListener('click', function () { sendChat(el); });
    const menu = $('[data-ov-rows="s15-mentions"]', el);
    if (menu) {
      menu.addEventListener('click', function (e) {
        const b = e.target.closest ? e.target.closest('[data-mention]') : null;
        if (!b) return;
        insertMention(el, b.getAttribute('data-mention') || '');
      });
    }
    const msg = $('#s15-msg', el);
    if (msg) {
      msg.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendChat(el); }
      });
    }
  }
  loadServiceChat(el);
}

function s15Loading(el) {
  S15.mode = 'loading';
  fillOv(el, ['s15-ticket', 's15-status-tag', 's15-count', 's15-flow-head', 's15-mention-head',
    's15-mention-note', 's15-notif-head', 's15-history', 's15-hint'], '加载中…');
  const flow = $('[data-ov-rows="s15-flow"]', el);
  if (flow) flow.innerHTML = emptyRow('加载中…');
  const nt = $('[data-ov-rows="s15-notif"]', el);
  if (nt) nt.innerHTML = emptyRow('加载中…');
  const mn = $('[data-ov-rows="s15-mentions"]', el);
  if (mn) mn.innerHTML = '';
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
  showErr($('#s15-err', el), '');
}

async function loadServiceChat(el) {
  const seq = ++S15.seq;
  const errBox = $('#s15-err', el);
  s15Loading(el);
  try {
    const meRes = await api('/api/auth/me');
    if (seq !== S15.seq) return;
    S15.role = String(((meRes || {}).user || {}).role || '');
    const ctx = await getCtx();
    if (seq !== S15.seq) return;
    S15.code = (ctx && ctx.code) || '';

    // 两个列表都走 fetchAllPaged：默认 20 条会漏
    const [chat, notif] = await Promise.all([
      fetchAllPaged('/api/service/chat', {}, { size: 50, maxPages: 6 }),
      fetchAllPaged('/api/notifications', {}, { size: 50, maxPages: 4 }),
    ]);
    if (seq !== S15.seq) return;
    S15.items = Array.isArray(chat.items) ? chat.items : [];
    S15.ticket = (chat.first && chat.first.ticket) || null;
    S15.notif = Array.isArray(notif.items) ? notif.items : [];
    S15.unread = Number(notif.first && notif.first.unreadCount) || 0;

    // @ 候选 = 本组指定成员（真实人员，不是编出来的名字）
    S15.members = [];
    if (S15.code) {
      try {
        const mb = await api('/api/groups/' + encodeURIComponent(S15.code) + '/members');
        const meId = ((meRes || {}).user || {}).id || '';
        S15.members = (Array.isArray(mb && mb.items) ? mb.items : [])
          .filter(function (m) { return m && m.userId && m.userId !== meId; });
      } catch (e) { S15.members = []; }
    }
    if (seq !== S15.seq) return;
    S15.mode = 'ok';
    renderS15(el);
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · 工单 ' + ((S15.ticket && S15.ticket.id) || '未创建');
  } catch (e) {
    if (seq !== S15.seq) return;
    if (e && e.status === 401) return;
    S15.mode = 'fail';
    showErr(errBox, '加载失败：' + ((e && e.message) || errText(e)));
    setOv(el, 's15-hint', '加载失败：' + ((e && e.message) || errText(e)));
    const st = $('.status .st-right', el);
    if (st) st.textContent = '加载失败';
  }
}

function renderS15(el) {
  if (S15.mode !== 'ok') return;
  const t = S15.ticket;
  setOv(el, 's15-ticket', t ? ('工单 ' + t.id) : '暂无工单');
  const tg = $('[data-ov="s15-status-tag"]', el);
  const st = t ? String(t.status || '') : '';
  const stTxt = st === 'AUTO_REPLIED' ? '规则应答' : st === 'WAITING_HUMAN' ? '待人工' : st === 'OPEN' ? '打开' : (st || '未创建');
  if (tg) tg.innerHTML = '<span class="tag ' + (st === 'WAITING_HUMAN' ? 'amber' : st ? 'green' : 'line') + '">' + esc(stTxt) + '</span>';
  setOv(el, 's15-count', S15.items.length + ' 条' + (S15.unread ? ' · 未读通知 ' + S15.unread : ''));

  // 对话流
  const flow = $('[data-ov-rows="s15-flow"]', el);
  if (flow) {
    if (!S15.items.length) {
      flow.innerHTML = '<div class="chat-empty">还没有工单消息。发送第一条即自动开工单，平台按关键词规则应答（未接大模型）。</div>';
    } else {
      flow.innerHTML = S15.items.slice().sort(function (a, b) {
        return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
      }).map(function (c) {
        const me = c.role === 'USER';
        return '<div class="chat-msg' + (me ? ' me' : '') + '">' + esc(c.content || '—')
          + '<span class="cm-meta">' + esc((me ? '我' : '平台') + ' · ' + fmtLocalDT(c.createdAt)
            + (c.ruleKey ? ' · 规则 ' + c.ruleKey : '')) + '</span></div>';
      }).join('');
    }
  }
  const fh = $('[data-ov="s15-flow-head"]', el);
  if (fh) fh.innerHTML = '<span class="tag ' + (S15.items.length ? 'blue' : 'line') + '">' + S15.items.length + ' 条</span>';

  // @ 提及候选
  const mn = $('[data-ov-rows="s15-mentions"]', el);
  if (mn) {
    const pick = S15.members.slice(0, 6);
    mn.innerHTML = pick.length
      ? '<div class="row wrap">' + pick.map(function (m) {
        const text = '@' + (m.name || m.userId);
        return '<span class="tag blue" data-mention="' + esc(text) + '" role="button" tabindex="0">'
          + esc(text) + '<i class="mn-role">' + esc(m.roleLabel || m.role || '') + '</i></span>';
      }).join('') + (S15.members.length > pick.length
        ? '<span class="tag line">另 ' + (S15.members.length - pick.length) + ' 人</span>' : '')
        + '</div>'
      : '<div class="sk-row"><span class="rk">无 @ 候选</span><span class="rv"><span class="ph-load">本组无其他成员</span></span></div>';
  }
  const mh = $('[data-ov="s15-mention-head"]', el);
  if (mh) mh.innerHTML = '<span class="tag line">' + S15.members.length + ' 名本组成员</span>';
  setOv(el, 's15-mention-note',
    '口径：@ 只是消息正文里的约定文本（点上方标签把「@姓名」写进输入框），'
    + '后端 serviceChats 没有 mentions 字段、不做提及解析与定向通知，也不产出 SLA——本屏不假装有。');

  // 待办通知
  const nt = $('[data-ov-rows="s15-notif"]', el);
  if (nt) {
    if (!S15.notif.length) {
      nt.innerHTML = '<div class="sk-row"><span class="rk">暂无待办通知</span><span class="rv">0 条</span></div>';
    } else {
      nt.innerHTML = S15.notif.slice(0, 5).map(function (n) {
        return '<div class="sk-row doc-row"><span class="rk"><b>' + esc(n.title || n.type || '通知') + '</b>'
          + '<em>' + esc((n.type || '') + ' · ' + fmtLocalDT(n.createdAt)) + '</em></span>'
          + '<span class="rv">' + (n.consumedAt ? '<span class="tag line">已读</span>' : '<span class="tag amber">未读</span>') + '</span>'
          + '</div>';
      }).join('');
    }
  }
  const nh = $('[data-ov="s15-notif-head"]', el);
  if (nh) nh.innerHTML = '<span class="tag ' + (S15.unread ? 'amber' : 'line') + '">未读 ' + S15.unread + ' / 共 ' + S15.notif.length + '</span>';

  setOv(el, 's15-history', 'GET /api/service/chat 只返回「我最近的一个工单」（或按 ticketId 取单个），'
    + '没有「我的工单列表」端点，因此历史工单列表无法渲染——这是后端缺口，不是本屏没做。');
  setOv(el, 's15-hint', S15.items.length
    ? '当前工单 ' + ((t && t.id) || '—') + ' · ' + S15.items.length + ' 条消息；Ctrl/Cmd + Enter 快捷发送。'
    : '空态：还没有工单。给平台发一条消息即自动开单，平台按关键词规则应答。');
}

function insertMention(el, text) {
  const ta = $('#s15-msg', el);
  if (!ta) return;
  const sep = ta.value && !/\s$/.test(ta.value) ? ' ' : '';
  ta.value = ta.value + sep + text + ' ';
  ta.focus();
}

async function sendChat(el) {
  if (S15.busy) return;
  const errBox = $('#s15-err', el);
  const btn = $('#s15-send', el);
  const ta = $('#s15-msg', el);
  const content = String((ta || {}).value || '').trim();
  if (!content) { showErr(errBox, '请输入消息内容（后端必填 content）'); return; }
  S15.busy = true;
  busyBtn(btn, true, '发送中…');
  showErr(errBox, '');
  try {
    const body = { content: content };
    if (S15.code) body.projectId = S15.code;
    if (S15.ticket && S15.ticket.id) body.ticketId = S15.ticket.id;
    const r = await api('/api/service/chat', { method: 'POST', body: body });
    const rk = r && r.reply && r.reply.ruleKey;
    toast(rk ? '已发送，平台按规则「' + rk + '」应答' : '已发送，等待人工处理');
    if (ta) ta.value = '';
    S15.busy = false;
    busyBtn(btn, false);
    await loadServiceChat(el);
  } catch (e) {
    S15.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, '发送失败：' + ((e && e.message) || errText(e)));
  }
}

// ============================================================
// 批 B · 屏 21 / 33 / 34 / 37 / 40
// ------------------------------------------------------------
// 【能力从哪里来 —— 与批 A 同一口径：一律从后端推导，前端不写死角色表】
//   · 报价单发送（屏 33）→ GET /api/meta 的 flowStages.mainSteps[S-05].ownerRoles
//   · 开工报告（屏 40）  → GET /api/meta 的 flowStages.subStages[WF_12].ownerRoles
//   · 图纸建档（屏 40）  → GET /api/meta 的 archiveWriteRoles.drawings
//   · 预算书拆分（屏 33）→ 端点判的是「席位」（designatedMembers.aiBudgetIds 是否含本人），
//     无元数据可查 → 用 GET /api/groups/{code}/members 的真实成员表判「本人是否以 AI_BUDGET 入席」，
//     ADMIN 豁免。这比写死 role 更准：同为 AI_BUDGET，不在本组席位的人一样拆不了。
//   · 会话可见（屏 21）  → 服务端只返回「本人是发件人/收件人」的记录，前端不再叠加过滤。
// 【本批反复踩到的三处「看着像 bug 其实是契约」】
//   ① 屏 21 群消息对 PROJECT_ADMIN / AI_* 恒 403（auth.js ROLE_ACL.messages 不含这三个角色）；
//   ② 屏 33 全库没有 CONFIRMED 预算书（PG-001 v1=LOCKED、v2=VOID）→ 空态是常态；
//   ③ 屏 34/37 未拆分时三个窗口金额完全相同，是同一笔整档预算的三个视角，不能相加。
// ============================================================

const SEG_LABEL = { basic: '基础', material: '主材', labor: '施工', other: '其他' };
const SEG_KEYS = ['basic', 'material', 'labor', 'other'];

// 金额来源 → 标题与徽标。**这是屏 34/37 唯一的标题口径**，不允许别处再写「预算金额」。
// pending_split（M2）＝「已定档、预算书尚未拆开」，与 amountSource=null（连档位都没有的「未定档」）
// 是两件事：前者有档位只是没有本窗口金额，绝不能再落「未定档」兜底。
// 【2026-12-16 文案统一】pending_split 与 masked 的措辞全仓只有这一份真源：
//   · pending_split 一律叫「待拆分」（固定短语 PENDING_SPLIT_TEXT / 徽标 PENDING_SPLIT_TAG）——
//     含义：已定档、预算书尚未拆开，材料/劳务窗口的金额等拆分后派生。不是「未定档」，不是「读不到」。
//   · masked 一律叫「无权查看」（固定短语 MASKED_TEXT / 徽标 MASKED_TAG）——
//     含义：金额后端已按权限裁剪（非白名单角色），不是 0，也不是没定档。
// 各文案函数只引用这两个常量，不再各写一套「尚未拆分 / 已按权限隐藏 / 金额已隐藏」。
const PENDING_SPLIT_TEXT = '待拆分';
const PENDING_SPLIT_TAG = '待拆分';
const MASKED_TEXT = '无权查看';
const MASKED_TAG = '无权查看';

const AMOUNT_SOURCE = {
  tier_total: { title: '整档预算总额（未拆分）', tag: '整档口径', cls: 'amber' },
  split_material: { title: '材料 + 辅材清单金额', tag: '清单口径', cls: 'blue' },
  split_labor: { title: '劳务清单金额', tag: '清单口径', cls: 'blue' },
  pending_split: { title: PENDING_SPLIT_TEXT, tag: PENDING_SPLIT_TAG, cls: 'line' },
};

function amountSourceOf(src) {
  return AMOUNT_SOURCE[String(src || '')] || { title: '暂无预算金额', tag: '未定档', cls: 'line' };
}

function basisText(basis, area) {
  if (basis === 'measured') return '实测面积' + (area ? ' ' + area + '㎡' : '') + ' · 可作合同依据';
  if (basis === 'tier_default') return '按档位参考面积估算 · 仅供参考，不可作合同依据';
  return '未定档，无金额依据';
}

// 窗口级的金额依据：在 basisText 之上区分「已定档但待拆分」（M2 pending_split）与
// 「金额被权限隐藏」（M3 masked）。两者 amountBasis 都是 null，直接走 basisText
// 会落到「未定档，无金额依据」——与事实相反。basisText 本体不动（measured 口径被测试锁死）。
function basisTextOf(t) {
  const w = t || {};
  if (w.amountBasis === 'measured' || w.amountBasis === 'tier_default') {
    return basisText(w.amountBasis, w.area);
  }
  if (w.masked === true) return '无金额依据（' + MASKED_TEXT + '）';
  if (w.amountSource === 'pending_split') return '无金额依据（' + PENDING_SPLIT_TEXT + '，拆分后才有依据）';
  return basisText(w.amountBasis, w.area);
}

// 窗口金额标题（-amount-title 渲染用，与 -amount 值/徽标同口径）。
// amountTotal=null 有三种原因：masked（M3 无权查看）、pending_split（M2 待拆分）、
// 真未定档 —— 不能统一显示「暂无预算金额」。有金额时沿用原 amountSource 标题
//（tier_total + 窗口已拆分 → 「整屋口径」，避免与窗口状态打架）。
function amountTitleOf(t) {
  const w = t || {};
  const src = amountSourceOf(w.amountSource);
  const baseTitle = (w.amountSource === 'tier_total' && w.status === 'SPLIT')
    ? '整档预算总额（整屋口径）' : src.title;
  if (w.amountTotal === null || w.amountTotal === undefined) {
    if (w.masked === true) return '金额' + MASKED_TEXT;
    if (w.amountSource === 'pending_split') return baseTitle;
    return '暂无预算金额';
  }
  return baseTitle;
}

// 窗口金额说明（屏 34/37 的 amount-note）。
// 优先级：masked（被权限裁剪）→ pending_split（待拆分）→ 原有的整档 / 清单两支。
function amountNoteOf(t) {
  const w = t || {};
  if (w.masked === true) {
    const src = amountSourceOf(w.amountSource);
    return '该窗口金额' + MASKED_TEXT + '（后端已按权限裁剪，amountTotal 为 null，不是 0）。'
      + '口径标记仍可读：' + src.tag + ' · ' + src.title + '（来源 ' + (w.amountSource || '—') + '）；'
      + '需要核对请联系业主或管理员。';
  }
  if (w.amountSource === 'pending_split') {
    return PENDING_SPLIT_TEXT + '：材料/劳务窗口的金额由工程预算书拆分后派生，拆分前不显示金额（不是 0）。'
      + '窗口已定档，业主在屏 33 拆分预算书后本屏才有金额。';
  }
  if (w.amountSource === 'tier_total') {
    return '这是整档预算总额（单价 × 面积），四段 14% / 20% / 39% / 27% 回答「钱花在哪类成本」。'
      + (w.amountBasis === 'tier_default'
        ? ' 注意面积未实测，金额是按档位参考面积估的，只能参考，不能当合同金额。'
        : ' 面积已实测，可作为合同依据。');
  }
  return '这是清单口径金额（钱付给谁），不是整档预算。' + (w.amountSource === 'split_material'
    ? '材料窗口 = 材料清单 + 辅材清单；四段（基础/主材/施工/其他）不适用——'
      + '再按 14/20/39/27 摊一遍就是双重口径套用，会出现「材料窗口里主材只占 20%」这种没人能解读的表述。'
    : '劳务窗口 = 劳务清单；辅材已并入材料窗口，四段不适用。')
    + (w.amountBasis === 'tier_default' ? ' 面积未实测，金额为估算值。' : '');
}

// 窗口底部提示（屏 34/37 的 hint）。amountTotal=null 有三种完全不同的原因，
// 不能再统一说「还没定档」：masked＝被权限隐藏；pending_split＝已定档等拆分；其余＝真未定档。
function budgetHintOf(t) {
  const w = t || {};
  const src = amountSourceOf(w.amountSource);
  if (w.masked === true) {
    return MASKED_TEXT + '：当前角色无权查看本窗口金额（后端已按权限裁剪），所以 amountTotal 为 null（不是 0，也不是项目没有预算）。'
      + '口径标记仍可读：' + (w.amountSource || '—') + '；需要查看请联系业主或管理员。';
  }
  if (w.amountSource === 'pending_split') {
    return PENDING_SPLIT_TEXT + '：窗口已定档，但预算书尚未拆分；材料/劳务窗口的金额由工程预算书拆分后派生，'
      + '拆分前 amountTotal 一律为 null（不是 0）。拆分由业主在屏 33 执行，拆分后本屏才有金额。';
  }
  if (w.amountTotal === null || w.amountTotal === undefined) {
    return '窗口已建立但还没定档：没有档位就没有单价与占比，金额一律为 null（不是 0）。'
      + '定档由业主在屏 29 执行，定档后本屏才有金额。';
  }
  return '金额口径：' + src.title + '（' + (w.amountSource || '—') + '）· 依据：'
    + basisTextOf(w) + '。'
    + '议价只改报价单的轮次与状态，不改窗口金额——窗口金额只在预算书确认/拆分时变化。';
}

// 清单空态文案：pending_split 是「还没拆」（不是读不到），masked 才是「无权查看」。
function listEmptyTextOf(t) {
  const w = t || {};
  if (w.masked === true) return MASKED_TEXT + '：该窗口的清单金额已按权限裁剪';
  if (w.amountSource === 'pending_split' || w.amountSource === 'tier_total') return '未拆分，暂无清单明细';
  return '清单明细不可读';
}

// 清单抬头徽标文案（与 listEmptyTextOf 同口径）。
function listHeadTextOf(t) {
  const w = t || {};
  if (w.masked === true) return MASKED_TEXT;
  if (w.amountSource === 'pending_split' || w.amountSource === 'tier_total') return '未拆分';
  return '不可读';
}

// 三窗口关系说明（屏 34/37 的 share-note）。
// 顺序与原实现一致：全整档 → 已拆（三个金额都有）→ 新增「已定档待拆分」/「被权限隐藏」→ 原兜底。
// 关键：amountTotal=null 不等于「看不到窗口」——pending_split 与 masked 各说各的，不能拿
// 「看不到全部窗口」去跟业主/材料商解释。
function shareNoteOf(wins, totalAll) {
  const list = Array.isArray(wins) ? wins : [];
  const total = (totalAll === null || totalAll === undefined) ? null : Number(totalAll);
  const hasNum = function (v) { return v !== null && v !== undefined; };
  const matW = list.filter(function (w) { return w && w.windowType === 'mat_budget'; })[0];
  const labW = list.filter(function (w) { return w && w.windowType === 'labor_budget'; })[0];
  const engW = list.filter(function (w) { return w && w.windowType === 'eng_budget'; })[0];
  const allTier = list.length > 0 && list.every(function (w) { return w && w.amountSource === 'tier_total'; });
  if (allTier) {
    const same = matW && labW && engW && hasNum(matW.amountTotal)
      && matW.amountTotal === labW.amountTotal && labW.amountTotal === engW.amountTotal;
    return '当前三个窗口都还是「整档口径」' + (same
      ? '，金额完全相同（' + fmtMoney2(engW.amountTotal) + '）——同一笔整档预算的三个视角，不是三笔钱，不能相加。'
      : '。')
      + '预算书拆分之后，材料窗口会变成「材料 + 辅材清单金额」、劳务窗口变成「劳务清单金额」，'
      + '那时三者才是不相等的三个口径。';
  }
  if (matW && labW && engW && hasNum(matW.amountTotal) && hasNum(labW.amountTotal) && hasNum(engW.amountTotal)) {
    const sum = Number(matW.amountTotal) + Number(labW.amountTotal);
    return '已拆分：材料窗口 ' + fmtMoney2(matW.amountTotal) + '（材料 + 辅材）'
      + ' + 劳务窗口 ' + fmtMoney2(labW.amountTotal) + ' = ' + fmtMoney2(sum)
      + '，正好等于整档总额 ' + fmtMoney2(engW.amountTotal)
      + '——这是「同一笔钱按付给谁切的两种切法」，不是两笔预算。';
  }
  const maskedWins = list.filter(function (w) { return w && w.masked === true; });
  const pendingWins = list.filter(function (w) { return w && w.amountSource === 'pending_split'; });
  if (maskedWins.length) {
    let s = MASKED_TEXT + '：' + maskedWins.length + ' 个窗口的金额已按权限裁剪（不是 0）';
    if (total !== null && list.length < total) {
      s += '；本项目共 ' + total + ' 个窗口，对你可见的只有 ' + list.length + ' 个';
    }
    s += '。口径标记仍可读，但金额不显示';
    if (pendingWins.length) {
      s += '；另有 ' + pendingWins.length + ' 个窗口' + PENDING_SPLIT_TEXT + '，金额要等预算书拆分后才有';
    }
    return s + '，因此无法做「同一笔钱」的对照。';
  }
  if (pendingWins.length) {
    const engText = (engW && hasNum(engW.amountTotal))
      ? '当前只有工程窗口显示整档总额（' + fmtMoney2(engW.amountTotal) + '）'
      : '当前只有工程窗口是整档口径';
    return PENDING_SPLIT_TEXT + '：' + pendingWins.length + ' 个窗口（材料/劳务）已定档、预算书尚未拆分，金额要等拆分后派生，'
      + '拆分前 amountTotal 为 null（不是 0）；' + engText + '。'
      + '三者仍是同一笔钱的三个视角，不能相加。';
  }
  return '当前角色只能看到 ' + list.length + ' 个窗口'
    + (total !== null ? '（本项目共 ' + total + ' 个）' : '')
    + '，看不到全部窗口时无法做「同一笔钱」的对照，只显示能读到的金额。';
}

// 本人是否以某角色在本组入席（取自真实成员表，不猜角色）
function isSeatedAs(members, meId, role) {
  if (!meId) return false;
  return (members || []).some(function (m) { return m && m.userId === meId && m.role === role; });
}

function metaStageLabel(meta, key) {
  const subs = ((meta && meta.flowStages) || {}).subStages || [];
  const hit = subs.filter(function (s) { return s && s.key === key; })[0];
  return (hit && hit.label) || key || '—';
}

function metaStageOf(meta, key) {
  const subs = ((meta && meta.flowStages) || {}).subStages || [];
  return subs.filter(function (s) { return s && s.key === key; })[0] || null;
}

function stageRolesOf(meta, key) {
  const s = metaStageOf(meta, key);
  return (s && Array.isArray(s.ownerRoles)) ? s.ownerRoles : [];
}

function roleLabelsText(meta, roles) {
  const list = (roles || []).map(function (r) { return metaRoleLabel(meta, r); });
  return list.length ? list.join(' / ') : '（后端未配置）';
}

async function loadGroupMembers(code) {
  try {
    const r = await api('/api/groups/' + encodeURIComponent(code) + '/members');
    return Array.isArray(r && r.items) ? r.items : [];
  } catch (e) {
    return [];   // 成员表读不到不阻断主流程，@ 候选与席位提示降级为空
  }
}

// 组选择器：共用 fillGroupPicker 的 option 文本是 code + name，而 name 本身已含 code
// （「PG-001 杭州·滨江 全屋整装项目组」），显示成「PG-001 · PG-001 杭州…」。
// 本批五屏用这个窄版：去掉 name 里重复的 code 前缀，其余行为与共用函数一致。
function fillGroupPickerShort(sel, groups, current, onPick) {
  if (!sel) return;
  sel.innerHTML = (groups || []).map(function (g) {
    const code = String(g.code || '');
    const name = String(g.name || '').replace(new RegExp('^' + code + '\\s*'), '') || '未命名组';
    const st = String(g.statusLabel || g.status || '');
    return '<option value="' + esc(code) + '">'
      + esc(code + ' · ' + name + (st ? ' · ' + st : '')) + '</option>';
  }).join('');
  if (current && (groups || []).some(function (g) { return g.code === current; })) sel.value = current;
  sel.onchange = function () { onPick(String(sel.value || '')); };
}

function fillMemberPicker(sel, members, meId, placeholder) {
  if (!sel) return;
  const list = (members || []).filter(function (m) { return m && m.userId && m.userId !== meId; });
  sel.innerHTML = (list.length ? '' : '<option value="">（本组无其他成员）</option>')
    + list.map(function (m) {
      return '<option value="' + esc(m.userId) + '">'
        + esc((m.name || m.userId) + ' · ' + (m.roleLabel || m.role || '') + (placeholder ? ' · ' + placeholder : ''))
        + '</option>';
    }).join('');
  if (list.length) sel.value = list[0].userId;
}

// ============================================================
// 屏 21 · 项目交流（GET/POST /api/messages · /api/dm/messages · /api/calls）
// ============================================================
const S21 = {
  seq: 0, bound: false, busy: false, mode: 'loading',
  meta: null, role: '', me: '', meProjectIds: [], groups: [], code: '', members: [],
  board: { ok: true, err: '', items: [] }, dm: [], calls: [],
  dmDir: 'in', callDir: 'in', focus: '',
};

function enterMessages(el) {
  if (!el) return;
  if (!S21.bound) {
    S21.bound = true;
    const reload = $('#s21-reload', el);
    if (reload) reload.addEventListener('click', function () { loadMessages(el); });
    const send = $('#s21-board-send', el);
    if (send) send.addEventListener('click', function () { sendBoard(el); });
    const dmSend = $('#s21-dm-send', el);
    if (dmSend) dmSend.addEventListener('click', function () { sendDm(el); });
    const callSend = $('#s21-call-send', el);
    if (callSend) callSend.addEventListener('click', function () { sendCall(el); });
    const dir = $('#s21-call-dir', el);
    if (dir) dir.addEventListener('click', function () {
      S21.callDir = S21.callDir === 'in' ? 'out' : 'in';
      loadMessages(el, S21.code);
    });
    // 私信同样分收/发：发出去的不会出现在收件箱里，没有切换就等于「发完看不出变化」
    const ddir = $('#s21-dm-dir', el);
    if (ddir) ddir.addEventListener('click', function () {
      S21.dmDir = S21.dmDir === 'in' ? 'out' : 'in';
      loadMessages(el, S21.code);
    });
    // @ 提及：点标签把「@姓名」写进最近聚焦的输入框（后端无 mentions 字段，只是正文文本）
    const mn = $('[data-ov-rows="s21-mention"]', el);
    if (mn) {
      mn.addEventListener('click', function (e) {
        const t = e.target.closest ? e.target.closest('[data-mention]') : null;
        if (!t) return;
        insertMentionS21(el, t.getAttribute('data-mention') || '');
      });
    }
    ['s21-board-text', 's21-dm-text'].forEach(function (id) {
      const box = $('#' + id, el);
      if (box) box.addEventListener('focus', function () { S21.focus = id; });
    });
  }
  loadMessages(el);
}

// 屏 21 的 @ 插入：与屏 15 同形但目标输入框不同（群消息 / 私信），单独一个名字避免重名
function insertMentionS21(el, text) {
  const id = S21.focus === 's21-dm-text' ? 's21-dm-text' : 's21-board-text';
  const ta = $('#' + id, el);
  if (!ta) return;
  const sep = ta.value && !/\s$/.test(ta.value) ? ' ' : '';
  ta.value = ta.value + sep + text + ' ';
  ta.focus();
}

function s21SetVisible(el, perm, main) {
  const p = $('#s21-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s21-main', el);
  if (m) m.hidden = !main;
}

function s21Loading(el) {
  S21.mode = 'loading';
  s21SetVisible(el, false, true);
  fillOv(el, ['s21-g-name', 's21-g-tag', 's21-role', 's21-scope', 's21-board-head',
    's21-board-note', 's21-dm-head', 's21-dm-note', 's21-call-head', 's21-call-note',
    's21-mention-note', 's21-hint'], '加载中…');
  ['s21-k-board', 's21-k-dm', 's21-k-call'].forEach(function (k) { paint(el, k, '…', true); });
  ['s21-board', 's21-dm', 's21-call', 's21-mention'].forEach(function (k) {
    const box = $('[data-ov-rows="' + k + '"]', el);
    if (box) box.innerHTML = emptyRow('加载中…');
  });
  loadingBtnsSet(el, ['#s21-board-send', '#s21-dm-dir', '#s21-dm-send', '#s21-call-dir', '#s21-call-send']);
  showErr($('#s21-err', el), '');
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
}

async function loadMessages(el, keepCode) {
  const seq = ++S21.seq;
  s21Loading(el);
  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S21.seq) return;
    S21.meta = meta;
    S21.role = String(((meRes || {}).user || {}).role || '');
    S21.me = String(((meRes || {}).user || {}).id || '');
    S21.meProjectIds = Array.isArray(((meRes || {}).user || {}).projectIds)
      ? ((meRes || {}).user || {}).projectIds.map(String) : [];
    S21.groups = groups;

    if (!groups.length) {
      S21.mode = 'nogroup';
      s21SetVisible(el, false, false);
      setOv(el, 's21-hint', '空态：当前账号没有可见项目组，没有会话可显示。');
      const st0 = $('.status .st-right', el);
      if (st0) st0.textContent = '空 · 无可见项目组';
      return;
    }

    let code = keepCode || S21.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    S21.code = code;
    fillGroupPickerShort($('#s21-group', el), groups, code, function (v) { loadMessages(el, v); });

    S21.members = await loadGroupMembers(code);
    if (seq !== S21.seq) return;

    // 三条通道分开取：群消息可能 403（PMA / AI_*），不能因此让私信与呼叫一起失败。
    // 【刻意不带 projectId】v1 留言板的读路径是 scoped()：先按 visibleProjects 裁剪
    // （= v1 projects.id ∩ 本人 projectIds），再看 projectId 查询参数。v2 组账号的 projectIds 是
    // PG-xxx，而 v1 projects 只有 prj-xxx，交集为空 → 无论传不传 projectId 都是 0 条。
    // 带 PG-xxx 去 POST 更糟：scope 校验只比 projectIds，能写进去，但写进去的行永远读不回来。
    const board = { ok: true, err: '', items: [] };
    try {
      const b = await api('/api/messages', { query: { page: 1, size: 20 } });
      board.items = Array.isArray(b && b.items) ? b.items : [];
    } catch (e) {
      if (e && e.status === 401) return;
      board.ok = false;
      board.err = (e && e.message) || errText(e);
    }

    const dm = await fetchAllPaged('/api/dm/messages', { box: S21.dmDir === 'in' ? 'inbox' : 'sent', projectId: code });
    const calls = await api('/api/calls', { query: { direction: S21.callDir, projectId: code } });
    if (seq !== S21.seq) return;

    S21.board = board;
    S21.dm = Array.isArray(dm.items) ? dm.items : [];
    S21.calls = Array.isArray(calls && calls.items) ? calls.items : [];
    S21.mode = 'ok';
    renderS21(el);
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + code;
  } catch (e) {
    if (seq !== S21.seq) return;
    if (e && e.status === 401) return;
    S21.mode = 'perm';
    s21SetVisible(el, true, false);
    setOv(el, 's21-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
      + '（当前角色 ' + metaRoleLabel(S21.meta, S21.role) + '）');
    setOv(el, 's21-hint', '读取被拒：' + ((e && e.message) || errText(e)));
    const st = $('.status .st-right', el);
    if (st) st.textContent = '无权限 · ' + (S21.role || '');
  }
}

function renderS21(el) {
  if (S21.mode !== 'ok') return;
  s21SetVisible(el, false, true);

  const g = S21.groups.filter(function (x) { return x.code === S21.code; })[0] || {};
  setOv(el, 's21-g-name', g.name || S21.code || '未命名项目组');
  const tag = $('[data-ov="s21-g-tag"]', el);
  if (tag) tag.innerHTML = '<span class="tag ' + (String(g.status) === 'ACTIVE' ? 'blue' : 'line') + '">'
    + esc(g.statusLabel || g.status || '—') + '</span>';
  setOv(el, 's21-role', metaRoleLabel(S21.meta, S21.role));
  setOv(el, 's21-scope', '只收发件人或收件人是本人的会话（本组 ' + S21.members.length + ' 名成员）');

  paint(el, 's21-k-board', S21.board.ok ? String(S21.board.items.length) : '无权限');
  paint(el, 's21-k-dm', String(S21.dm.length));
  paint(el, 's21-k-call', String(S21.calls.length));

  // ---- 项目群消息 ----
  const bh = $('[data-ov="s21-board-head"]', el);
  if (bh) bh.innerHTML = S21.board.ok
    ? '<span class="tag ' + (S21.board.items.length ? 'blue' : 'line') + '">' + S21.board.items.length + ' 条</span>'
    : '<span class="tag red">403 无权限</span>';

  const legacy = String(g.legacyProjectId || '');
  // 能不能往留言板写：后端 POST 的 scope 校验是「body.projectId ∈ 本人 projectIds」，
  // 而读路径又要求该 projectId ∈ v1 projects。两条同时成立 ⇔ 本人 projectIds 含本组的 v1 项目 id。
  // 这个判据完全由数据推出（projectIds + legacyProjectId），不写死角色。
  const canPostBoard = S21.board.ok && !!legacy && S21.meProjectIds.indexOf(legacy) >= 0;

  const rows = $('[data-ov-rows="s21-board"]', el);
  if (rows) {
    if (!S21.board.ok) {
      rows.innerHTML = '<div class="sk-row"><span class="rk">项目群消息不可读</span>'
        + '<span class="rv"><span class="tag red long">' + esc(S21.board.err) + '</span></span></div>';
    } else if (!S21.board.items.length) {
      rows.innerHTML = emptyRow('留言板可见范围内暂无消息');
    } else {
      rows.innerHTML = S21.board.items.slice(0, 8).map(function (m) {
        return '<div class="chat-msg">' + esc(m.content || '—')
          + '<span class="cm-meta">' + esc((m.fromName || m.from || '—') + ' · ' + fmtLocalDT(m.createdAt)) + '</span></div>';
      }).join('');
    }
  }
  const boardSend = $('#s21-board-send', el);
  const boardText = $('#s21-board-text', el);
  if (boardSend) { boardSend.disabled = !canPostBoard; boardSend.className = 'btn' + (canPostBoard ? '' : ' disabled'); }
  if (boardText) boardText.disabled = !canPostBoard;

  let boardNote;
  if (!S21.board.ok) {
    boardNote = '「' + S21.board.err + '」——v1 留言板 messages 模块的读写矩阵（auth.js ROLE_ACL）只含'
      + '业主/设计/监理/材料/施工/管理员，不含项目管理员与 AI 角色，因此本项目群消息对 PMA 恒为 403。'
      + '私信与呼叫不受影响（走 authorizeV2 + 定向通道），下方两张卡照常可用。';
  } else if (canPostBoard) {
    boardNote = '可读可写：写入 v1 留言板（messages 集合），按 v1 项目 id「' + legacy + '」归属本组'
      + '（v1 读路径 scoped() 先按「v1 projects.id ∩ 本人 projectIds」裁剪，只有 ADMIN 的 projectIds 覆盖 prj-xxx）。'
      + '手机号/证件号由 maskSensitive 自动打码并写审计。';
  } else {
    boardNote = '只读且为空：v1 留言板的可见范围是「v1 projects.id ∩ 本人 projectIds」。'
      + '本组是 v2 项目组（' + (legacy ? '关联 v1 项目 ' + legacy : '没有关联 v1 项目') + '），'
      + '而我的 projectIds 是 ' + (S21.meProjectIds.join('/') || '空')
      + '，与 v1 projects（prj-xxx）没有交集 → 读不到任何留言，'
      + '往这里 POST 也只会写进一条自己永远读不回来的行，所以发送按钮置灰。'
      + '组内沟通请用下方「定向私信」与「呼叫」——那是 authorizeV2 的定向通道，收发双方都读得到。';
  }
  setOv(el, 's21-board-note', boardNote);

  // ---- 私信 ----
  const dh = $('[data-ov="s21-dm-head"]', el);
  if (dh) {
    dh.innerHTML = '<span class="tag ' + (S21.dm.length ? 'blue' : 'line') + '">' + S21.dm.length + ' 条'
      + (S21.dmDir === 'in' ? '收件' : '已发出') + '</span>';
  }
  const dmDirBtn = $('#s21-dm-dir', el);
  if (dmDirBtn) dmDirBtn.textContent = S21.dmDir === 'in' ? '看发出的' : '看收到的';
  const drow = $('[data-ov-rows="s21-dm"]', el);
  if (drow) {
    if (!S21.dm.length) {
      drow.innerHTML = emptyRow(S21.dmDir === 'in' ? '暂无发给本人的私信' : '暂无本人发出的私信');
    } else {
      drow.innerHTML = S21.dm.slice(0, 6).map(function (m) {
        return '<div class="sk-row doc-row"><span class="rk"><b>' + esc(m.fromName || m.from || '—')
          + ' → ' + esc(m.toName || m.to || '—') + '</b><em>' + esc(m.content || '—') + '</em></span>'
          + '<span class="rv"><span class="tag ' + (m.readAt ? 'line' : 'amber') + '">'
          + (m.readAt ? '已读' : '未读') + '</span></span></div>';
      }).join('');
    }
  }
  fillMemberPicker($('#s21-dm-to', el), S21.members, S21.me);
  fillMemberPicker($('#s21-call-to', el), S21.members, S21.me);
  setOv(el, 's21-dm-note', '收件人取自本组指定成员（GET /api/groups/{code}/members 的真实人员），'
    + '服务端只允许发给同组指定成员，发给非成员会 403 NOT_GROUP_MEMBER。');

  // ---- 呼叫 ----
  const ch = $('[data-ov="s21-call-head"]', el);
  if (ch) {
    ch.innerHTML = '<span class="tag line">' + (S21.callDir === 'in' ? '收到的' : '发出的')
      + ' · ' + S21.calls.length + ' 条</span>';
  }
  const crow = $('[data-ov-rows="s21-call"]', el);
  if (crow) {
    if (!S21.calls.length) {
      crow.innerHTML = emptyRow(S21.callDir === 'in' ? '暂无收到呼叫' : '暂无发出呼叫');
    } else {
      crow.innerHTML = S21.calls.slice(0, 6).map(function (c) {
        const peer = S21.callDir === 'in'
          ? (c.from || '—') + ' → 我'
          : '我 → ' + (c.to || '—');
        return '<div class="sk-row doc-row"><span class="rk"><b>' + esc(c.kind || 'SUMMON') + ' · ' + esc(peer) + '</b>'
          + '<em>' + esc((c.note || '无说明') + ' · ' + fmtLocalDT(c.createdAt)) + '</em></span>'
          + '<span class="rv"><span class="tag amber">flash+ring</span></span></div>';
      }).join('');
    }
  }
  const dirBtn = $('#s21-call-dir', el);
  if (dirBtn) dirBtn.textContent = S21.callDir === 'in' ? '看发出的' : '看收到的';
  setOv(el, 's21-call-note', '呼叫会同时落一条 RING 通知给收件人（ring/flash），'
    + '与私信是两个通道：呼叫是「打断式」，私信不打断。');

  // ---- @ 提及 ----
  const mn = $('[data-ov-rows="s21-mention"]', el);
  if (mn) {
    const others = S21.members.filter(function (m) { return m.userId !== S21.me; });
    mn.innerHTML = others.length
      ? '<div class="row wrap">' + others.slice(0, 8).map(function (m) {
        const text = '@' + (m.name || m.userId);
        return '<span class="tag blue" data-mention="' + esc(text) + '" role="button" tabindex="0">'
          + esc(text) + '<i class="mn-role">' + esc(m.roleLabel || m.role || '') + '</i></span>';
      }).join('') + (others.length > 8 ? '<span class="tag line">另 ' + (others.length - 8) + ' 人</span>' : '')
        + '</div>'
      : '<div class="sk-row"><span class="rk">无 @ 候选</span><span class="rv"><span class="ph-load">本组无其他成员</span></span></div>';
  }
  setOv(el, 's21-mention-note',
    '点标签把「@姓名」插入最近点击的输入框（群消息或私信）。后端 messages / directMessages 均无 mentions 字段、'
    + '不做提及解析、不发定向通知——@ 只是正文文本，收件人靠「发给谁」而不是靠 @ 决定。');

  setOv(el, 's21-hint', '群消息 ' + (S21.board.ok
    ? S21.board.items.length + ' 条（' + (canPostBoard ? '可读可写' : '只读') + '）'
    : '无权限（403，见上方原文）')
    + ' · 私信' + (S21.dmDir === 'in' ? '收件 ' : '已发出 ') + S21.dm.length
    + ' 条 · 呼叫 ' + (S21.callDir === 'in' ? '收到 ' : '发出 ') + S21.calls.length + ' 条。'
    + 'v2 项目组没有组内留言集合：群消息只能借 v1 留言板，而它的读路径按 v1 项目 id 裁剪，'
    + '所以组内账号看到的就是 0 条 —— 这是数据模型现状，不是加载失败。');
}

async function sendBoard(el) {
  if (S21.busy) return;
  if (S21.mode !== 'ok') return;   // loading 兜底
  const errBox = $('#s21-err', el);
  const btn = $('#s21-board-send', el);
  const ta = $('#s21-board-text', el);
  const content = String((ta || {}).value || '').trim();
  if (!content) { showErr(errBox, '请填写群消息内容（后端必填 content）'); return; }
  const g = S21.groups.filter(function (x) { return x.code === S21.code; })[0] || {};
  const legacy = String(g.legacyProjectId || '');
  if (!legacy) { showErr(errBox, '本组没有关联 v1 项目，留言板无处可写；请用定向私信或呼叫'); return; }
  S21.busy = true;
  busyBtn(btn, true, '发送中…');
  showErr(errBox, '');
  try {
    // 必须写 v1 项目 id：写 PG-xxx 会被 scope 校验放过，但读路径永远看不到这一行
    await api('/api/messages', { method: 'POST', body: { projectId: legacy, content: content } });
    toast('群消息已发送');
    if (ta) ta.value = '';
    S21.busy = false;
    busyBtn(btn, false);
    await loadMessages(el, S21.code);
  } catch (e) {
    S21.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, '发送失败：' + ((e && e.message) || errText(e)));
  }
}

async function sendDm(el) {
  if (S21.busy) return;
  if (S21.mode !== 'ok') return;   // loading 兜底
  const errBox = $('#s21-err', el);
  const btn = $('#s21-dm-send', el);
  const ta = $('#s21-dm-text', el);
  const to = String(($('#s21-dm-to', el) || {}).value || '');
  const content = String((ta || {}).value || '').trim();
  if (!to) { showErr(errBox, '本组没有可选的收件成员'); return; }
  if (!content) { showErr(errBox, '请填写私信内容（后端必填 content）'); return; }
  S21.busy = true;
  busyBtn(btn, true, '发送中…');
  showErr(errBox, '');
  try {
    await api('/api/dm/messages', { method: 'POST', body: { projectId: S21.code, toUserId: to, content: content } });
    toast('私信已发送');
    if (ta) ta.value = '';
    S21.busy = false;
    busyBtn(btn, false);
    await loadMessages(el, S21.code);
  } catch (e) {
    S21.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, '发送失败：' + ((e && e.message) || errText(e)));
  }
}

async function sendCall(el) {
  if (S21.busy) return;
  if (S21.mode !== 'ok') return;   // loading 兜底
  const errBox = $('#s21-err', el);
  const btn = $('#s21-call-send', el);
  const to = String(($('#s21-call-to', el) || {}).value || '');
  const note = String(($('#s21-call-note', el) || {}).value || '').trim();
  if (!to) { showErr(errBox, '本组没有可呼叫的成员'); return; }
  S21.busy = true;
  busyBtn(btn, true, '呼叫中…');
  showErr(errBox, '');
  try {
    const r = await api('/api/calls', { method: 'POST', body: { projectId: S21.code, toUserId: to, kind: 'SUMMON', note: note } });
    toast((r && r.notice) || '已发起呼叫');
    S21.busy = false;
    busyBtn(btn, false);
    await loadMessages(el, S21.code);
  } catch (e) {
    S21.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, '呼叫失败：' + ((e && e.message) || errText(e)));
  }
}

// ============================================================
// 屏 33 · 报价清单拆分（GET /api/v2/budget/books · POST /{id}/split · /unsplit · POST /api/flow/quotes）
// ------------------------------------------------------------
// 【拆分 vs 发送是两个角色】拆分 = 本组 AI 预算员 + ADMIN；发送清单 = POST /flow/quotes 的
// S-05 归口（DESIGN / ADMIN）。同一屏上放两个按钮，按能力分别置灰，绝不「先点了再 403」。
// ============================================================
const WINDOW_TYPES = ['eng_budget', 'mat_budget', 'labor_budget'];
const WINDOW_TYPE_LABEL = { eng_budget: '工程预算窗口', mat_budget: '材料预算窗口', labor_budget: '劳务预算窗口' };
// 【2026-12-23 合并单一真源】LIST_KEYS 真源在 shared/auth.js，经 /api/meta.listKeys 下发；
// 这里不再存字面量镜像（原 const LIST_KEYS = [...] 已删）。本地保留同名辅助函数，
// 供「meta 尚未返回」的同步调用兜底，取不到时回退固定顺序（与后端同序）。
function metaListKeys(meta) {
  const a = meta && Array.isArray(meta.listKeys) ? meta.listKeys : null;
  return (a && a.length) ? a.slice() : ['material', 'labor', 'auxiliary'];
}
const LIST_LABEL = { material: '材料清单', labor: '劳务清单', auxiliary: '施工辅材' };

// 预算健康卡级别 → 标签色（后端 budgetHealth 的 level 取值，前端只做展示映射，不参与判定）
function s33HealthTag(level) {
  if (level === 'OK') return 'green';
  if (level === 'WARN') return 'amber';
  if (level === 'BLOCKED') return 'red';
  return 'line';   // ATTENTION / 未知
}

// 屏 33「撤回拆分」按钮可不可点（O3，纯函数便于单测）。
// 与后端 unsplit 的完整守卫链同口径（budgetSplitGate + unsplit 端点）：
//   ① canSplit —— 权限：ADMIN 或本组 AI 预算员席位（否则 403 BOOK_SPLIT_FORBIDDEN）；
//   ② book 存在；
//   ③ keys 非空 —— book.split.lists 有清单（否则 409 BOOK_NOT_SPLIT，无拆可撤）；
//   ④ book.status === 'CONFIRMED' —— 只有已确认的书能撤回（否则 409 BOOK_NOT_CONFIRMED；
//      如 LOCKED 已归档 / VOID 作废 / DRAFT / PENDING 等状态即便带 split 也不许撤）；
//   ⑤ book.windowType === 'eng_budget' —— 只有工程预算书能拆/撤清单（材料/劳务窗口的书
//      是整屋金额的派生产物，再拆会费用重复计列，后端以 400 NOT_ENG_BUDGET_WINDOW 拒绝）；
//   ⑥ !hasSent —— 三清单任一 sentQuoteIds 非空即已发出（否则 409 SPLIT_ALREADY_SENT）。
// 漏掉 ④⑤ 会在「锁定后仍带 split 的书」或「非工程预算书的历史脏数据」上把按钮误判为可点，
// 点了才报错。全部条件与后端一致，不放松也不加码。
function s33UnsplitUsable(canSplit, book, keys, hasSent) {
  return !!(canSplit
    && book
    && book.status === 'CONFIRMED'
    && book.windowType === 'eng_budget'
    && Array.isArray(keys) && keys.length > 0
    && !hasSent);
}

/**
 * 屏 33「条目对比」HTML（M4）—— 纯函数，只用后端 checks 里带 data 的 C9/C10/C11 结论。
 *
 * 【铁律】**不重算判据**：missing / extra / mismatch 数组全部来自后端 itemChecks（那一轮算好的）。
 *   前端只做排版 —— 不比较模板、不算数量/单价是否一致（那是后端 C9-C11 的事）。
 * 【输入】ckItems = checks.items（数组；可能为空/未定义）。
 * 【输出】HTML 字符串（三组都可空 → 空串，不渲染任何行）。
 */
function s33ItemCompareHtml(ckItems) {
  const list = Array.isArray(ckItems) ? ckItems : [];
  let missing = [], extra = [], mismatch = [];
  list.forEach(function (x) {
    const d = x && x.data;
    if (!d || typeof d !== 'object') return;
    if (Array.isArray(d.missing)) missing = missing.concat(d.missing);
    if (Array.isArray(d.extra)) extra = extra.concat(d.extra);
    if (Array.isArray(d.mismatch)) mismatch = mismatch.concat(d.mismatch);
  });
  if (!missing.length && !extra.length && !mismatch.length) return '';
  const fmt = function (v) { return (v === undefined || v === null || v === '') ? '—' : String(v); };
  const part = [];
  if (missing.length) {
    part.push('<div class="sk-row doc-row"><span class="rk"><b>条目对比 · 缺条目（' + missing.length + ' 条）</b>'
      + '<em>应有但清单里没有：</em></span><span class="rv"><span class="tag red">缺</span></span></div>');
    missing.forEach(function (m) {
      part.push('<div class="sk-row doc-row"><span class="rk">'
        + '· ' + esc(fmt(m.name)) + '　' + esc(fmt(m.unit)) + '　数量 ' + esc(fmt(m.quantity)) + '　单价 ' + esc(fmt(m.unitPrice))
        + '</span><span class="rv"><span class="tag line">应有</span></span></div>');
    });
  }
  if (extra.length) {
    part.push('<div class="sk-row doc-row"><span class="rk"><b>条目对比 · 模板外条目（' + extra.length + ' 条）</b>'
      + '<em>清单里有、模板里没有（提示，不影响通过）：</em></span><span class="rv"><span class="tag amber">多</span></span></div>');
    extra.forEach(function (e) {
      part.push('<div class="sk-row doc-row"><span class="rk">'
        + '· ' + esc(fmt(e.name)) + '　' + esc(fmt(e.unit)) + '　数量 ' + esc(fmt(e.quantity)) + '　单价 ' + esc(fmt(e.unitPrice))
        + '</span><span class="rv"><span class="tag line">模板外</span></span></div>');
    });
  }
  if (mismatch.length) {
    part.push('<div class="sk-row doc-row"><span class="rk"><b>条目对比 · 值不符（' + mismatch.length + ' 条）</b>'
      + '<em>名称对上但数量/单价与模板不一致：</em></span><span class="rv"><span class="tag red">不符</span></span></div>');
    mismatch.forEach(function (m) {
      part.push('<div class="sk-row doc-row"><span class="rk">'
        + '· ' + esc(fmt(m.name)) + '　数量 ' + esc(fmt(m.gotQuantity)) + ' vs ' + esc(fmt(m.wantQuantity))
        + '　单价 ' + esc(fmt(m.gotUnitPrice)) + ' vs ' + esc(fmt(m.wantUnitPrice))
        + '</span><span class="rv"><span class="tag red">不一致</span></span></div>');
    });
  }
  return part.join('');
}

/* ---- T5/T6 渲染纯函数（可单测）---- */

// T5 头部 tag：有 AI 条目 → 绿「AI N 条」；无 → 「无 AI 条目」；未加载 → —
function s33GenHeadHtml(itList) {
  if (!Array.isArray(itList)) return '<span class="tag line">—</span>';
  const ai = itList.filter(function (x) { return x && x.source === 'ai'; }).length;
  return ai > 0
    ? '<span class="tag green">AI ' + ai + ' 条</span>'
    : '<span class="tag line">无 AI 条目</span>';
}

// T5 行内容：按 source 统计（tier_default / manual / ai / 其它）+ 说明
function s33GenRowsHtml(itList) {
  if (!Array.isArray(itList)) return emptyRow('未加载条目（当前角色无权或该书无条目）');
  if (!itList.length) return emptyRow('该书暂无条目');
  const bySrc = { ai: 0, manual: 0, tier_default: 0, other: 0 };
  itList.forEach(function (x) {
    const s = String((x && x.source) || '');
    if (s === 'ai' || s === 'manual' || s === 'tier_default') bySrc[s] += 1; else bySrc.other += 1;
  });
  return '<div class="sk-row"><span class="rk">条目总数</span><span class="rv">' + itList.length + ' 条</span></div>'
    + '<div class="sk-row"><span class="rk">档位模板（tier_default）</span><span class="rv">' + bySrc.tier_default + ' 条</span></div>'
    + '<div class="sk-row"><span class="rk">人工录入（manual）</span><span class="rv">' + bySrc.manual + ' 条</span></div>'
    + '<div class="sk-row"><span class="rk">AI 生成（source:ai）</span><span class="rv">' + bySrc.ai + ' 条</span></div>'
    + (bySrc.other ? '<div class="sk-row"><span class="rk">其它来源</span><span class="rv">' + bySrc.other + ' 条</span></div>' : '')
    + '<div class="sk-row"><span class="rk"><em>AI 生成走 POST /books/{id}/items/generate（按档位模板规则生成，无 LLM）</em></span><span class="rv"></span></div>';
}

// T6 头部 tag：C13 有超阈 → 红「N 项偏差超阈」；C13 全过 → 绿「N 项在阈内」；无 C13 → 未量测
function s33TakeoffHeadHtml(ckItems) {
  const c13 = (Array.isArray(ckItems) ? ckItems : []).filter(function (x) { return /^C13(:|$)/.test(String(x && x.code || '')); });
  if (!c13.length) return '<span class="tag line">未量测</span>';
  const bad = c13.filter(function (x) { return !x.ok; }).length;
  return bad > 0
    ? '<span class="tag red">' + bad + ' 项偏差超阈</span>'
    : '<span class="tag green">' + c13.length + ' 项在阈内</span>';
}

// T6 行内容：有 C13 → 列偏差项；无 C13 但有条目 → 「未量测」+ 带 measuredQty 的条目数；未加载条目 → 提示
function s33TakeoffRowsHtml(itList, ckItems) {
  const c13 = (Array.isArray(ckItems) ? ckItems : []).filter(function (x) { return /^C13(:|$)/.test(String(x && x.code || '')); });
  if (c13.length) {
    return c13.map(function (x) {
      return '<div class="sk-row"><span class="rk"><b>' + esc(x.label || x.code) + '</b>'
        + '<em>' + esc(x.detail || '—') + '</em></span>'
        + '<span class="rv"><span class="tag ' + (x.ok ? 'green' : 'red') + '">'
        + (x.ok ? '通过' : '异常') + '</span></span></div>';
    }).join('');
  }
  if (Array.isArray(itList)) {
    const measuredCount = itList.filter(function (x) { return x && typeof x.measuredQty === 'number' && Number.isFinite(x.measuredQty); }).length;
    return '<div class="sk-row"><span class="rk">条目带实测工程量（measuredQty）</span>'
      + '<span class="rv">' + measuredCount + ' 条</span></div>'
      + '<div class="sk-row"><span class="rk"><em>未量测：条目未带 measuredQty，C13 偏差检查不触发 —— 不是「通过」</em></span>'
      + '<span class="rv"><span class="tag line">未量测</span></span></div>';
  }
  return emptyRow('未加载条目（当前角色无权或该书无条目）');
}

const S33 = {
  seq: 0, bound: false, busy: false, mode: 'loading',
  meta: null, role: '', me: '', groups: [], code: '', members: [],
  books: [], sel: '', listKey: 'material', denied: {},
  // 查漏结果（#2-A）：来自响应，后端不落库（派生数据不存副本）。两个来源：
  //   ① POST /split 的响应（刚拆完那一刻）
  //   ② GET /books 里每本已拆书现算的 checks（刷新/换组/换书后）
  // 因此它天然与「哪本书、哪一次拆分响应」绑定：checksBookId 不匹配就不展示，
  // 绝不把上一本书的查漏结论挂到当前选中的书上（那比不显示更危险）。
  checks: null, checksBookId: '',
  // 预算健康卡（P1）：health 与 checks 同源——GET /books 每本现算返回（不落库），
  // split/unsplit 响应也带。同样用 healthBookId 绑定当前书，不匹配不展示。
  health: null, healthBookId: '',
  // T5/T6：当前书的条目列表（GET /books/{id}/items）—— 用来统计 source:'ai' 与 measuredQty。
  //   同样用 itemsBookId 绑定当前书；不匹配就显示「未加载」。
  items: null, itemsBookId: '',
};

function enterSplit(el) {
  if (!el) return;
  if (!S33.bound) {
    S33.bound = true;
    const reload = $('#s33-reload', el);
    if (reload) reload.addEventListener('click', function () { loadSplit(el); });
    const rows = $('[data-ov-rows="s33-books"]', el);
    if (rows) {
      rows.addEventListener('click', function (e) {
        const r = e.target.closest ? e.target.closest('[data-book]') : null;
        if (!r) return;
        S33.sel = r.getAttribute('data-book') || '';
        renderS33(el);
      });
    }
    const btn = $('#s33-split', el);
    if (btn) btn.addEventListener('click', function () { doSplit(el, 'split'); });
    const un = $('#s33-unsplit', el);
    if (un) un.addEventListener('click', function () { doSplit(el, 'unsplit'); });
    const send = $('#s33-send', el);
    if (send) send.addEventListener('click', function () { sendList(el); });
    const lk = $('#s33-list-key', el);
    if (lk) lk.addEventListener('change', function () { S33.listKey = String(lk.value || 'material'); renderS33(el); });
  }
  loadSplit(el);
}

function s33SetVisible(el, perm, main) {
  const p = $('#s33-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s33-main', el);
  if (m) m.hidden = !main;
}

function s33Loading(el) {
  S33.mode = 'loading';
  // 换项目组 / 重新加载都把上一次的查漏结论丢掉：它只对「那本书的那一次拆分响应」有效。
  // 留着会让「查漏通过」跟着页面漂到别的项目组去，是假结论。
  S33.checks = null;
  S33.checksBookId = '';
  S33.health = null;
  S33.healthBookId = '';
  S33.items = null;
  S33.itemsBookId = '';
  s33SetVisible(el, false, true);
  fillOv(el, ['s33-g-name', 's33-g-tag', 's33-role', 's33-send-right', 's33-books-head',
    's33-books-note', 's33-split-head', 's33-split-note', 's33-checks-head', 's33-checks-note',
    's33-health-head', 's33-health-note', 's33-gen-head', 's33-takeoff-head',
    's33-send-tag', 's33-send-note', 's33-hint'], '加载中…');
  ['s33-k-cand', 's33-k-split', 's33-k-lists'].forEach(function (k) { paint(el, k, '…', true); });
  ['s33-books', 's33-lists', 's33-checks', 's33-health', 's33-gen', 's33-takeoff'].forEach(function (k) {
    const box = $('[data-ov-rows="' + k + '"]', el);
    if (box) box.innerHTML = emptyRow('加载中…');
  });
  showErr($('#s33-gen-err', el), '');
  showErr($('#s33-takeoff-err', el), '');
  // 加载中把两个动作按钮都置灰：此时 S33.books 可能是上一组/上一本的旧数据，
  // 按钮若保留上次的「可点」状态，用户能在加载中点到 → doSplit 拿着旧 book 发 POST。
  // 这与「按钮禁用状态在所有场景下都准确」同一口径：非 ok 状态不允许操作。
  const loadingBtns = ['#s33-split', '#s33-unsplit'];
  loadingBtns.forEach(function (sel) {
    const b = $(sel, el);
    if (!b) return;
    b.disabled = true;
    b.className = (b.className || '').replace(/\s*disabled/g, '') + ' disabled';
  });
  showErr($('#s33-err', el), '');
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
}

async function loadSplit(el, keepCode) {
  const seq = ++S33.seq;
  s33Loading(el);
  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S33.seq) return;
    S33.meta = meta;
    S33.role = String(((meRes || {}).user || {}).role || '');
    S33.me = String(((meRes || {}).user || {}).id || '');
    S33.groups = groups;

    if (!groups.length) {
      S33.mode = 'nogroup';
      s33SetVisible(el, false, false);
      setOv(el, 's33-hint', '空态：当前账号没有可见项目组，没有预算书可拆分。');
      const st0 = $('.status .st-right', el);
      if (st0) st0.textContent = '空 · 无可见项目组';
      return;
    }

    let code = keepCode || S33.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    S33.code = code;
    fillGroupPickerShort($('#s33-group', el), groups, code, function (v) { loadSplit(el, v); });

    S33.members = await loadGroupMembers(code);
    if (seq !== S33.seq) return;

    // 三个窗口的书分别取：无权读的窗口（如 PMA 读材料/劳务）记 403，不阻断整屏
    const denied = {};
    const all = [];
    for (const wt of WINDOW_TYPES) {
      try {
        const r = await api('/api/v2/budget/books', { query: { projectId: code, windowType: wt } });
        const items = Array.isArray(r && r.items) ? r.items : [];
        items.forEach(function (b) { if (b) all.push(Object.assign({}, b, { windowType: b.windowType || wt })); });
      } catch (e) {
        if (e && e.status === 401) return;
        denied[wt] = (e && e.message) || errText(e);
      }
    }
    if (seq !== S33.seq) return;

    all.sort(function (a, b) {
      const wa = WINDOW_TYPES.indexOf(a.windowType);
      const wb = WINDOW_TYPES.indexOf(b.windowType);
      if (wa !== wb) return wa - wb;
      return (Number(b.version) || 0) - (Number(a.version) || 0);
    });
    S33.books = all;
    S33.denied = denied;

    const keep = all.filter(function (b) { return b.id === S33.sel; })[0];
    if (!keep) {
      const first = all.filter(function (b) { return b.status === 'CONFIRMED' && b.split; })[0]
        || all.filter(function (b) { return b.status === 'CONFIRMED'; })[0]
        || all[0];
      S33.sel = first ? first.id : '';
    }
    const selBook = all.filter(function (b) { return b.id === S33.sel; })[0];
    // 【查漏结果跟着书走】GET /books 现在对已拆的书现算 checks 一并返回（同一套
    // BudgetTiers.splitChecks，不落库）。不接这一句的话，刷新页面后屏 33 会显示
    // 「本次响应未包含查漏结果」—— 明明刚拆过、明明查过，看起来像功能坏了。
    // 未拆的书 b.checks 为 null，保持 null（前端据此显示「未校验」，绝不写「通过」）。
    S33.checks = (selBook && selBook.checks) || null;
    S33.checksBookId = selBook ? String(selBook.id) : '';
    S33.health = (selBook && selBook.health) || null;
    S33.healthBookId = selBook ? String(selBook.id) : '';

    // T5/T6：当前书的条目列表（GET /books/{id}/items）—— 统计 source:'ai' 与 measuredQty。
    //   权限与 split 同源（budgetSplitGate）；失败一律降级为 null（不阻断整个屏）。
    S33.items = null;
    S33.itemsBookId = selBook ? String(selBook.id) : '';
    if (selBook && selBook.id) {
      try {
        const itRes = await api('/api/v2/budget/books/' + encodeURIComponent(selBook.id) + '/items');
        S33.items = (itRes && Array.isArray(itRes.items)) ? itRes.items.slice() : [];
      } catch (itErr) {
        S33.items = null;
      }
    }
    if (seq !== S33.seq) return;

    const keysInSplit = selBook && selBook.split && selBook.split.lists
      ? metaListKeys(S33.meta).filter(function (k) { return selBook.split.lists[k]; }) : [];
    if (keysInSplit.length && keysInSplit.indexOf(S33.listKey) < 0) S33.listKey = keysInSplit[0];

    S33.mode = 'ok';
    renderS33(el);
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + code;
  } catch (e) {
    if (seq !== S33.seq) return;
    if (e && e.status === 401) return;
    if (e && e.status === 403) {
      S33.mode = 'perm';
      s33SetVisible(el, true, false);
      setOv(el, 's33-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
        + '（当前角色 ' + metaRoleLabel(S33.meta, S33.role) + '）');
      const st = $('.status .st-right', el);
      if (st) st.textContent = '无权限 · ' + (S33.role || '');
      return;
    }
    S33.mode = 'fail';
    s33SetVisible(el, false, false);
    setOv(el, 's33-hint', '加载失败：' + ((e && e.message) || errText(e)));
    showErr($('#s33-err', el), '加载失败：' + ((e && e.message) || errText(e)));
    const st2 = $('.status .st-right', el);
    if (st2) st2.textContent = '加载失败';
  }
}

function splitListKeys(book) {
  if (!book || !book.split || !book.split.lists) return [];
  return metaListKeys(null).filter(function (k) { return book.split.lists[k]; });
}

function sentIdsOf(book, key) {
  const l = book && book.split && book.split.lists ? book.split.lists[key] : null;
  return (l && Array.isArray(l.sentQuoteIds)) ? l.sentQuoteIds : [];
}

function renderS33(el) {
  if (S33.mode !== 'ok') return;
  s33SetVisible(el, false, true);

  const g = S33.groups.filter(function (x) { return x.code === S33.code; })[0] || {};
  setOv(el, 's33-g-name', g.name || S33.code || '未命名项目组');
  const tag = $('[data-ov="s33-g-tag"]', el);
  if (tag) tag.innerHTML = '<span class="tag ' + (String(g.status) === 'ACTIVE' ? 'blue' : 'line') + '">'
    + esc(g.statusLabel || g.status || '—') + '</span>';

  // 拆分权：ADMIN 豁免，否则必须「本组 AI 预算员席位」（与 budgetSplitGate 同一判据）
  const seatedAi = isSeatedAs(S33.members, S33.me, 'AI_BUDGET');
  const canSplit = S33.role === 'ADMIN' || (S33.role === 'AI_BUDGET' && seatedAi);
  const canSendList = roleCanSendQuote(S33.meta, S33.role);
  const sendRoles = ((S33.meta.flowStages || {}).mainSteps || [])
    .filter(function (s) { return s && s.key === 'S-05'; })[0];

  setOv(el, 's33-role', metaRoleLabel(S33.meta, S33.role) + ' · '
    + (canSplit ? '可拆分 / 可撤回' : '不可拆分'));
  setOv(el, 's33-send-right', roleLabelsText(S33.meta, (sendRoles && sendRoles.ownerRoles) || []));

  const cand = S33.books.filter(function (b) { return b.status === 'CONFIRMED' && !b.split; });
  const splitted = S33.books.filter(function (b) { return b.split; });
  paint(el, 's33-k-cand', String(cand.length));
  paint(el, 's33-k-split', String(splitted.length));
  paint(el, 's33-k-lists', String(splitted.length ? metaListKeys(S33.meta).length : 0));

  // ---- 预算书版本 ----
  const bh = $('[data-ov="s33-books-head"]', el);
  if (bh) bh.innerHTML = '<span class="tag ' + (S33.books.length ? 'blue' : 'line') + '">'
    + S33.books.length + ' 本 · 可拆 ' + cand.length + '</span>';

  const rows = $('[data-ov-rows="s33-books"]', el);
  if (rows) {
    if (!S33.books.length) {
      rows.innerHTML = '<div class="sk-row"><span class="rk">当前没有已确认的预算书可拆分</span>'
        + '<span class="rv"><span class="ph-load">需先完成工程预算的四步审批</span></span></div>';
    } else {
      rows.innerHTML = S33.books.map(function (b) {
        const on = b.id === S33.sel;
        const stTag = b.status === 'CONFIRMED'
          ? (b.split ? 'green' : 'blue')
          : (b.status === 'VOID' ? 'red' : 'line');
        const hint = b.status === 'CONFIRMED'
          ? (b.split ? '已拆分' : '可拆分')
          : (b.status === 'LOCKED' ? '已锁定·不可拆' : b.statusLabel || b.status);
        return '<div class="sk-row doc-row sk-pick' + (on ? ' on' : '') + '" data-book="' + esc(b.id) + '">'
          + '<span class="rk"><b>' + esc((b.bookNo || b.id) + ' · ' + (WINDOW_TYPE_LABEL[b.windowType] || b.windowType)) + '</b>'
          + '<em>' + esc('v' + (b.version || 1) + ' · ' + fmtMoney2(b.amountTotal)
            + ' · ' + (b.area ? b.area + '㎡' : '面积—') + ' · ' + (b.tierKey || '未定档')) + '</em></span>'
          + '<span class="rv"><span class="tag ' + stTag + '">' + esc(hint) + '</span></span>'
          + '</div>';
      }).join('');
    }
  }

  const deniedKeys = Object.keys(S33.denied);
  setOv(el, 's33-books-note', S33.books.length
    ? '拆分只认「已确认（CONFIRMED）」的预算书：DRAFT / PENDING 的金额还没生效，拆出来的清单没有合同依据；'
      + 'LOCKED 已归档不可变；VOID 是废纸。' + (deniedKeys.length
        ? '（当前角色读不到 ' + deniedKeys.map(function (k) { return WINDOW_TYPE_LABEL[k] || k; }).join(' / ')
          + ' 的预算书：' + (S33.denied[deniedKeys[0]] || '') + '）' : '')
    : '空态：当前没有已确认的预算书可拆分，需先完成工程预算的四步审批'
      + '（AI 出稿 → 设计复核 → 项管审核 → 业主确认）。'
      + '本组现有 ' + S33.books.length + ' 本预算书，全部未到 CONFIRMED，因此本屏三张清单为空——这是数据现状，不是加载失败。'
      + (deniedKeys.length ? ' 另外当前角色读不到 '
        + deniedKeys.map(function (k) { return WINDOW_TYPE_LABEL[k] || k; }).join(' / ') + '。' : ''));

  // ---- 三张清单 ----
  const book = S33.books.filter(function (b) { return b.id === S33.sel; })[0] || null;
  const keys = splitListKeys(book);
  const sh = $('[data-ov="s33-split-head"]', el);
  if (sh) sh.innerHTML = book
    ? (keys.length
      ? '<span class="tag green">' + keys.length + ' 张 · ' + esc(book.bookNo || book.id) + '</span>'
      : '<span class="tag line">未拆分</span>')
    : '<span class="tag line">未选中</span>';

  const lrows = $('[data-ov-rows="s33-lists"]', el);
  if (lrows) {
    if (!book) {
      lrows.innerHTML = S33.books.length
        ? emptyRow('未选中预算书')
        : '<div class="sk-row"><span class="rk">当前没有已确认的预算书可拆分</span>'
          + '<span class="rv"><span class="ph-load">需先完成工程预算的四步审批</span></span></div>';
    } else if (!keys.length) {
      lrows.innerHTML = '<div class="sk-row"><span class="rk">该预算书尚未拆分</span>'
        + '<span class="rv"><span class="ph-load">点「拆分为三张清单」</span></span></div>';
    } else {
      lrows.innerHTML = keys.map(function (k) {
        const l = book.split.lists[k];
        const sent = Array.isArray(l.sentQuoteIds) ? l.sentQuoteIds.length : 0;
        const ratio = Number(l.ratio);
        return '<div class="sk-row doc-row">'
          + '<span class="rk"><b>' + esc(l.label || LIST_LABEL[k] || k) + '</b>'
          + '<em>' + esc('占比 ' + (Number.isFinite(ratio) ? Math.round(ratio * 100) + '%' : '—')
            + ' · ' + (l.count === undefined || l.count === null ? '项数—' : l.count + ' 项')
            + ' · ' + (sent ? '已发送 ' + sent + ' 张报价单' : '未发送')) + '</em></span>'
          + '<span class="rv"><span class="tag ' + (sent ? 'green' : 'line') + '">' + fmtMoney2(l.amount) + '</span></span>'
          + '</div>';
      }).join('');
    }
  }

  // ---- 查漏结果（#2-A 轻量版：三清单金额/项数自洽校验）----
  // 【为什么可能没有】checks 只存在于 split 的**响应**里（后端不落库：派生数据不存副本），
  // 但 GET /books 也会现算返回（同一套 splitChecks），所以刷新/换组/换书后仍能看到 ——
  // 只是后端不存它，每次都是按当前算法重新算的。
  // 这里如实写「本次响应未包含查漏结果」，**绝不按 lists 自己算一遍冒充后端结论** ——
  // 前端重算就是第二个真源，将来后端改口径，这里会安静地继续给出旧结论。
  // 也绝不因为「没数据」就显示「通过」：没校验过 ≠ 校验通过。
  const ck = (book && S33.checks && S33.checksBookId === book.id) ? S33.checks : null;
  const ckItems = (ck && Array.isArray(ck.items)) ? ck.items : [];
  const ckBad = ckItems.filter(function (x) { return !x.ok; }).length;
  const ckHead = $('[data-ov="s33-checks-head"]', el);
  if (ckHead) {
    ckHead.innerHTML = !ck
      ? '<span class="tag line">未校验</span>'
      // 【必须同时判 ckItems.length】否则 checks={ok:true, items:[]} 时头部会画成绿色的
      // 「0 项全部一致」，而下面的 rows 分支写的是「结果为空 / 未校验」—— 同一张卡片自相矛盾，
      // 且把「空」呈现成了「通过」。空数组必须与「无 checks」同样处理：未校验。
      : (ckBad === 0 && ckItems.length > 0
        ? '<span class="tag green">' + ckItems.length + ' 项全部一致</span>'
        : (ckItems.length === 0
          ? '<span class="tag line">未校验</span>'
          : '<span class="tag red">' + ckBad + ' 项异常</span>'));
  }
  const ckRows = $('[data-ov-rows="s33-checks"]', el);
  if (ckRows) {
    if (!ck) {
      ckRows.innerHTML = '<div class="sk-row"><span class="rk">本次响应未包含查漏结果</span>'
        + '<span class="rv"><span class="tag line">未校验</span></span></div>';
    } else if (!ckItems.length) {
      // 后端理论上至少给 C0/C1..C4；给空数组说明契约变了，如实说而不是假装通过
      ckRows.innerHTML = '<div class="sk-row"><span class="rk">查漏结果为空（后端未返回任何校验项）</span>'
        + '<span class="rv"><span class="tag line">未校验</span></span></div>';
    } else {
      const headRow = ckBad === 0
        ? '<div class="sk-row"><span class="rk"><b>查漏通过：' + ckItems.length + ' 项全部一致</b>'
          + '<em>三清单金额与项数都能与整档总额、档位配置对上</em></span>'
          + '<span class="rv"><span class="tag green">通过</span></span></div>'
        : '<div class="sk-row"><span class="rk"><b>查漏发现 ' + ckBad + ' 项异常</b>'
          + '<em>金额或项数与档位配置对不上：先按下面标红项核对数据，再发清单</em></span>'
          + '<span class="rv"><span class="tag red">异常</span></span></div>';
      ckRows.innerHTML = headRow + ckItems.map(function (x) {
        return '<div class="sk-row doc-row">'
          + '<span class="rk"><b>' + (x.ok ? '✓' : '✗') + ' ' + esc(x.label || x.code) + '</b>'
          + '<em>' + esc(x.detail || '—') + '</em></span>'
          + '<span class="rv"><span class="tag ' + (x.ok ? 'green' : 'red') + '">'
          + (x.ok ? '通过' : '异常') + '</span></span></div>';
      }).join('');
    }
  }
  // ---- 条目对比表（M4）：缺条目 / 模板外条目 / 值不符 ----
  // 【数据来源】只用后端 checks.items 里带 data 的 C9/C10/C11 项（itemChecks 那一轮算好的
  //   missing/extra/mismatch 数组）。前端**不重算**判据、不比较模板 —— 模板/应有条目只有后端有。
  // 【为什么可能为空】无条目数据时后端不返回带 data 的 C9-C12（存量书）→ 这里显示「无」，
  //   不是「通过」也不是「异常」；后端没给 data 就不瞎编。
  const cmpRows = $('[data-ov-rows="s33-item-compare"]', el);
  if (cmpRows) {
    // 渲染抽成纯函数 s33ItemCompareHtml（可单测）；这里只负责挂到 DOM 上。
    cmpRows.innerHTML = ck ? s33ItemCompareHtml(ckItems) : '';
  }

  // ---- T5 · 条目级 AI 生成（source:'ai'）----
  // 数据来源：当前书的条目列表（S33.items，GET /books/{id}/items）。
  // 前端只统计 source 分布，不生成/不重算条目 —— 生成入口是后端 POST items/generate（规则式、无 LLM）。
  const s33GenHead = $('[data-ov="s33-gen-head"]', el);
  const s33GenRows = $('[data-ov-rows="s33-gen"]', el);
  const s33GenErr = $('#s33-gen-err', el);
  const itList = (S33.items && S33.itemsBookId === (book && book.id)) ? S33.items : null;
  if (s33GenHead) s33GenHead.innerHTML = s33GenHeadHtml(itList);
  if (s33GenRows) s33GenRows.innerHTML = s33GenRowsHtml(itList);
  if (s33GenErr) showErr(s33GenErr, '');

  // ---- T6 · 跨外部勾稽（measuredQty + C13 偏差）----
  // 数据来源：条目带 measuredQty 才触发 C13；C13 结果在 checks.items 里（C13:material 等）。
  // 没量测值就是「未量测」—— 不是「通过」（不因缺数据判绿）。
  const s33TkHead = $('[data-ov="s33-takeoff-head"]', el);
  const s33TkRows = $('[data-ov-rows="s33-takeoff"]', el);
  const s33TkErr = $('#s33-takeoff-err', el);
  if (s33TkHead) s33TkHead.innerHTML = s33TakeoffHeadHtml(ckItems);
  if (s33TkRows) s33TkRows.innerHTML = s33TakeoffRowsHtml(itList, ckItems);
  if (s33TkErr) showErr(s33TkErr, '');


  setOv(el, 's33-checks-note', !ck
    ? '查漏结果是派生校验（三清单金额与项数是否自洽），服务端不落库、每次都现算——'
      + '刚拆完从拆分响应拿，刷新或切换项目组时由 GET /books 现算返回。这里不会替后端算一遍再冒充结论，也不会把「没校验」写成「通过」。'
    : '查漏 21 项（C1~C8 + C2b + 条目级 C9/C10/C11/C12 × 3 清单）：① 三清单金额之和 = 整档总额；② 项数之和 = 档位配置；②b 各清单逐项 = 档位配置；'
      + '③ 与当前算法复算一致；④ 清单恰为 3 张；⑤ 各清单比例 = 档位配置；⑥ 金额为正；⑦ 整书总额 = 档位单价 × 面积；⑧ 面积 > 0；'
      + '⑨~⑫ 条目级查漏（缺条目 / 模板外条目 / 值不符 / 条目金额合计 = 清单金额），下方「条目对比」列出差异明细。'
      + '条目级查漏的结果与判据由后端 checks 给出（前端不重算），无条目数据时只跑前 9 项。');

  // ---- 预算健康卡（P1）----
  // 数据来自后端现算的 book.health（GET /books 每本都带；split/unsplit 响应也带）。
  // 与 checks 同一条铁律：前端**不自己重算**（Health 的 level / 偏差 / 告警全是后端结论），
  // 也不因「没数据」就显示「健康」：没 health → 未评估；level 原样取后端给的。
  const hl = (book && S33.health && S33.healthBookId === book.id) ? S33.health : null;
  const hlHead = $('[data-ov="s33-health-head"]', el);
  if (hlHead) {
    hlHead.innerHTML = !hl
      ? '<span class="tag line">未评估</span>'
      : '<span class="tag ' + s33HealthTag(hl.level) + '">' + esc(hl.levelLabel || hl.level || '—') + '</span>';
  }
  const hlRows = $('[data-ov-rows="s33-health"]', el);
  if (hlRows) {
    if (!hl) {
      hlRows.innerHTML = '<div class="sk-row"><span class="rk">当前预算书没有健康卡数据</span>'
        + '<span class="rv"><span class="tag line">未评估</span></span></div>';
    } else {
      const dev = hl.deviation || {};
      const devText = dev.has
        ? ((dev.percent != null ? String(dev.percent).replace('-', '−') + '%' : '—')
          + '（' + (dev.direction === 'high' ? '高于' : (dev.direction === 'low' ? '低于' : '等于')) + '初估；阈值 ' + Math.round(Number(dev.threshold || 0) * 100) + '%）')
        : '未做初估（窗口还没有 estimate 快照）';
      const tot = hl.total || {};
      const totText = tot.hasLists
        ? (fmtMoney2(tot.listSum) + ' vs ' + fmtMoney2(tot.bookTotal) + (tot.ok ? '（一致）' : '（差 ' + fmtMoney2(tot.delta) + '）'))
        : '未拆分，无清单可对账';
      const warnList = Array.isArray(hl.warnings) ? hl.warnings : [];
      const rows = [
        '<div class="sk-row"><span class="rk"><b>查漏（9 项）</b></span><span class="rv">'
          + (hl.checks ? '<span class="tag ' + (hl.checks.ok ? 'green' : 'red') + '">'
            + (hl.checks.ok ? '全部一致' : (hl.checks.items || []).filter(function (x) { return !x.ok; }).length + ' 项异常')
            + '</span>' : '<span class="tag line">未校验</span>') + '</span></div>',
        '<div class="sk-row"><span class="rk"><b>三清单之和 ↔ 整档总额</b><em>' + esc(totText) + '</em></span></div>',
        '<div class="sk-row"><span class="rk"><b>初估 ↔ 实稿偏差</b><em>' + esc(devText) + '</em></span></div>',
      ];
      if (warnList.length) {
        rows.push('<div class="sk-row"><span class="rk"><b>告警（' + warnList.length + ' 条）</b><em>'
          + warnList.slice(0, 4).map(function (x) { return '· ' + esc(x.message || x.code); }).join('　')
          + '</em></span></div>');
      }
      hlRows.innerHTML = rows.join('');
    }
  }
  setOv(el, 's33-health-note', !hl
    ? '健康卡是只读派生汇总：后端现算（GET /books 每本返回），服务端不落库、不写审计，前端不重算。'
    : '健康卡把四块汇总：① 查漏 9 项（复用上方「查漏结果」，不重算）；② 三清单之和 ↔ 整档总额差多少；'
      + '③ 初估 vs 实稿偏差（阈值 8%，与出稿告警同源）；④ 可读告警。'
      + '它只是派生校验，不替代四步审批，也不阻断任何写出稿/拆清单动作。');

  const hasSent = keys.some(function (k) { return sentIdsOf(book, k).length > 0; });
  setOv(el, 's33-split-note', book
    ? (keys.length
      ? '口径：三清单按「钱付给谁」拆分（材料 / 劳务 / 辅材），与预算书四段（基础/主材/施工/其他，'
        + '「钱花在哪类成本」）是两套口径，不可混用。' + (hasSent
          ? ' 已有清单发出报价单（对方已收到报价请求）：撤回按钮已禁用——后端会以 409 SPLIT_ALREADY_SENT 拒绝，'
            + '如需调整请由业主发起重议产生后继版本。'
          : book.status !== 'CONFIRMED'
            ? ' 该预算书当前状态为 ' + book.status + '，不是已确认（CONFIRMED）：撤回按钮已禁用——'
              + '只有 CONFIRMED 的书可以撤回拆分（否则 409 BOOK_NOT_CONFIRMED）。'
            : book.windowType !== 'eng_budget'
              ? ' 该预算书属于 ' + (WINDOW_TYPE_LABEL[book.windowType] || book.windowType)
                + '，不是工程预算书：撤回按钮已禁用——材料/劳务窗口的书由工程预算书拆分派生，不能单独撤回清单（后端 400 NOT_ENG_BUDGET_WINDOW）。'
              : ' 三张清单都还没发出，此时可以撤回拆分。')
      : '拆分动作把整档金额按该档位定点占比切成三张清单（标准档 50% / 43% / 7%），'
        + '并只回填窗口状态与金额，不新建报价单——因为拆分时还不知道发给谁，发给谁是设计在下一步的动作。')
    : '—');

  const splitBtn = $('#s33-split', el);
  if (splitBtn) {
    const usable = canSplit && !!book && book.status === 'CONFIRMED' && !keys.length;
    splitBtn.disabled = !usable;
    splitBtn.className = 'btn sm' + (usable ? '' : ' disabled');
  }
  const unBtn = $('#s33-unsplit', el);
  if (unBtn) {
    // O3：已发出报价单（hasSent）时后端必然 409 SPLIT_ALREADY_SENT —— 提前禁用按钮，
    // 不让用户「能点→点了报错」。判定收在 s33UnsplitUsable（纯函数，单测锁住）。
    // 同时含 ④ status==='CONFIRMED' 与 ⑤ windowType==='eng_budget'，与后端同口径。
    const usable = s33UnsplitUsable(canSplit, book, keys, hasSent);
    unBtn.disabled = !usable;
    unBtn.className = 'btn ghost sm' + (usable ? '' : ' disabled');
  }

  // ---- 发送清单 ----
  const stTag = $('[data-ov="s33-send-tag"]', el);
  if (stTag) stTag.innerHTML = '<span class="tag ' + (canSendList ? 'green' : 'line') + '">'
    + (canSendList ? '可发送' : '不可发送') + '</span>';
  const lkSel = $('#s33-list-key', el);
  if (lkSel) {
    const usableKeys = keys.length ? keys : metaListKeys(S33.meta);
    lkSel.innerHTML = usableKeys.map(function (k) {
      return '<option value="' + esc(k) + '">' + esc(LIST_LABEL[k] || k) + '</option>';
    }).join('');
    lkSel.value = usableKeys.indexOf(S33.listKey) >= 0 ? S33.listKey : usableKeys[0];
  }
  const sendBtn = $('#s33-send', el);
  const usableSend = canSendList && !!book && keys.length > 0;
  if (sendBtn) { sendBtn.disabled = !usableSend; sendBtn.className = 'btn' + (usableSend ? '' : ' disabled'); }
  ['s33-to', 's33-items'].forEach(function (id) {
    const f = $('#' + id, el);
    if (f) f.disabled = !usableSend;
  });

  const senderLabels = roleLabelsText(S33.meta, (sendRoles && sendRoles.ownerRoles) || []);
  setOv(el, 's33-send-note', canSendList
    ? (keys.length
      ? '发送会把来源预算书（sourceBookId）与清单键（listKey）一起带上，服务端把新报价单 id 回填到'
        + ' split.lists[listKey].sentQuoteIds——「已发送不可撤回」的判据就是它。'
        + 'C1 未过（业主总价未确认）会 409 FLOW_STAGE_NOT_READY。'
      : '请先拆分出清单再发送（未拆分时没有清单可发）。')
    : '清单发送由设计执行：POST /api/flow/quotes 的白名单是 S-05 的归口角色 ' + senderLabels
      + '，当前角色（' + metaRoleLabel(S33.meta, S33.role) + '）不在其中。'
      + '拆分是 AI 预算员的事，把清单发给供应商是设计的事——两个权限不在一处，按钮因此分开置灰。');

  setOv(el, 's33-hint', S33.books.length
    ? '本组 ' + S33.books.length + ' 本预算书：可拆分 ' + cand.length + ' 本、已拆分 ' + splitted.length
      + ' 本。选中一本后按状态决定按钮是否可用（CONFIRMED 才能拆）。'
    : '空态是常态：种子里全库没有一本 CONFIRMED 预算书（PG-001 的 v1=LOCKED、v2=VOID），'
      + '所以本屏在真实环境上就是「没有可拆的预算书」。空态文案已写明前置条件，不用假数据填充。');
}

async function doSplit(el, action) {
  if (S33.busy) return;
  // 兜底：加载中 / 未就绪时不允许发起动作。按钮虽已置灰，但这里再拦一道 ——
  // 避免键盘/脚本触发或按钮状态未及时刷新时，拿着上一组/上一本的旧 book 发 POST。
  if (S33.mode !== 'ok') return;
  const book = S33.books.filter(function (b) { return b.id === S33.sel; })[0];
  const errBox = $('#s33-err', el);
  if (!book) { showErr(errBox, '请先选中一本预算书'); return; }
  const btn = $(action === 'split' ? '#s33-split' : '#s33-unsplit', el);
  S33.busy = true;
  busyBtn(btn, true, action === 'split' ? '拆分中…' : '撤回中…');
  showErr(errBox, '');
  try {
    // 查漏结果只在 split 的响应里（后端不落库），所以必须接住它 ——
    // 下面的 loadSplit 走 GET /books，那条路径也有 checks（后端现算），
    // 但它会在 s33Loading 里被清空 —— 所以顺序必须是：先 loadSplit，再把本次响应挂上。
    const r = await api('/api/v2/budget/books/' + encodeURIComponent(book.id) + '/' + action, { method: 'POST', body: {} });
    toast(action === 'split' ? '已拆分为三张清单' : '已撤回拆分，回退整档口径');
    S33.busy = false;
    busyBtn(btn, false);
    await loadSplit(el, S33.code);   // 回读服务端状态，不在本地改
    // 【顺序很重要】loadSplit → s33Loading 会清空 checks，所以只能挂在它之后。
    // 撤回时清单已不存在，查漏无意义 → 一并清掉，避免旧结论留在屏上。
    S33.checks = (action === 'split' && r && r.checks) ? r.checks : null;
    S33.checksBookId = S33.checks ? book.id : '';
    // 健康卡：split / unsplit 响应都带 health（后端现算）。与其 checks 同理，排在 loadSplit 之后挂。
    S33.health = (r && r.health) ? r.health : null;
    S33.healthBookId = S33.health ? book.id : '';
    if (S33.mode === 'ok') renderS33(el);
  } catch (e) {
    S33.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    // 409 BOOK_NOT_CONFIRMED / BOOK_NOT_SPLIT / SPLIT_ALREADY_SENT 的 message 是唯一解释，原样透传
    showErr(errBox, (action === 'split' ? '拆分失败：' : '撤回失败：') + ((e && e.message) || errText(e)));
    if (e && e.code) setOv(el, 's33-split-note', '后端返回 ' + e.status + ' ' + e.code + '：' + e.message);
  }
}

function parseQuoteItemsStrict(text) {
  const rows = String(text || '').split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
  const out = [];
  for (const r of rows) {
    const p = r.split(/[,，]/).map(function (x) { return x.trim(); });
    if (p.length < 4) return { err: '每条至少 4 列：名称,规格,单位,数量[,单价] → 出错行：' + r };
    const qty = Number(p[3]);
    if (!Number.isFinite(qty) || qty <= 0) return { err: '数量必须是正数 → 出错行：' + r };
    const up = p.length >= 5 && p[4] !== '' ? Number(p[4]) : undefined;
    if (up !== undefined && !Number.isFinite(up)) return { err: '单价必须是数字 → 出错行：' + r };
    out.push({ name: p[0], spec: p[1], unit: p[2], qty: qty, unitPrice: up });
  }
  if (!out.length) return { err: '请至少填一条清单条目' };
  return { items: out };
}

async function sendList(el) {
  if (S33.busy) return;
  const errBox = $('#s33-err', el);
  const book = S33.books.filter(function (b) { return b.id === S33.sel; })[0];
  const keys = splitListKeys(book);
  if (!book) { showErr(errBox, '请先选中一本已拆分的预算书'); return; }
  if (!keys.length) { showErr(errBox, '该预算书尚未拆分，没有清单可发'); return; }
  const listKey = String(($('#s33-list-key', el) || {}).value || S33.listKey);
  const toRaw = String(($('#s33-to', el) || {}).value || '').trim();
  if (!toRaw) { showErr(errBox, '请填写收件方（本组材料/施工登录名）'); return; }
  const toUserIds = toRaw.split(/[,，\s]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  const parsed = parseQuoteItemsStrict(($('#s33-items', el) || {}).value);
  if (parsed.err) { showErr(errBox, parsed.err); return; }

  const btn = $('#s33-send', el);
  S33.busy = true;
  busyBtn(btn, true, '发送中…');
  showErr(errBox, '');
  try {
    const r = await api('/api/flow/quotes', {
      method: 'POST',
      body: {
        projectId: S33.code, toUserIds: toUserIds, items: parsed.items,
        sourceBookId: book.id, listKey: listKey,
        note: '清单报价：' + (book.bookNo || book.id) + ' / ' + (LIST_LABEL[listKey] || listKey),
      },
    });
    const qid = r && r.quote ? r.quote.id : '';
    toast('已发送清单报价单 ' + (qid || ''));
    S33.busy = false;
    busyBtn(btn, false);
    await loadSplit(el, S33.code);
  } catch (e) {
    S33.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, '发送失败：' + ((e && e.message) || errText(e)));
  }
}

// ============================================================
// 屏 34 / 37 · 预算窗口协商（材料 / 劳务）
// ------------------------------------------------------------
// 【一份实现，两次挂载】两屏只差 windowType，公共逻辑全部收在 NEGO[prefix] 里，
// 用 enterNegotiation(el, 's34', 'mat_budget') / ('s37', 'labor_budget') 挂载。
// 本项目已因「同一口径两处实现」吃过多次亏（金额口径两次、审批顺序两次），不复制第二份。
// ------------------------------------------------------------
// 【金额三口径，标题必须跟着 amountSource 变】
//   tier_total     → 「整档预算总额（未拆分）」  segments 有四段（14/20/39/27）
//   split_material → 「材料 + 辅材清单金额」      segments 为 null（再摊四段是双重口径）
//   split_labor    → 「劳务清单金额」            segments 为 null
//   pending_split  → 「待拆分」（PENDING_SPLIT_TEXT）：已定档、预算书未拆（M2：金额四项全 null，≠ 未定档）
//   注意 M3：部分角色拿到的窗口金额被裁剪为 null 且带 masked:true —— 文案统一为「无权查看」
//   （MASKED_TEXT），不能把 null 一律解释成「还没定档」。
// 【三个窗口不能相加】未拆分时三个都是同一笔整档预算（如都是 ¥117,760）的三个视角；
// 拆分后「材料窗口（材料+辅材）+ 劳务窗口 = 整档总额」，关系由服务端金额直接推出，前端不重算。
// ============================================================
const NEGO = {};

function negoInit(prefix, windowType) {
  if (!NEGO[prefix]) {
    NEGO[prefix] = {
      prefix: prefix, windowType: windowType,
      seq: 0, bound: false, busy: false, mode: 'loading',
      meta: null, role: '', me: '', groups: [], code: '', members: [],
      wins: [], totalAll: null, hidden: null, target: null,
      quotes: [], sel: '', lists: null, listsNote: '',
    };
  }
  return NEGO[prefix];
}

function enterNegotiation(el, prefix, windowType) {
  const N = negoInit(prefix, windowType);
  if (!el) return;
  if (!N.bound) {
    N.bound = true;
    const reload = $('#' + prefix + '-reload', el);
    if (reload) reload.addEventListener('click', function () { loadNegotiation(el, N); });
    const rows = $('[data-ov-rows="' + prefix + '-quotes"]', el);
    if (rows) {
      rows.addEventListener('click', function (e) {
        const r = e.target.closest ? e.target.closest('[data-quote]') : null;
        if (!r) return;
        N.sel = r.getAttribute('data-quote') || '';
        renderNegotiation(el, N);
      });
    }
    const nego = $('#' + prefix + '-nego', el);
    if (nego) nego.addEventListener('click', function () { doNegotiate(el, N); });
  }
  loadNegotiation(el, N);
}

function negoVisible(el, N, perm, main) {
  const p = $('#' + N.prefix + '-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#' + N.prefix + '-main', el);
  if (m) m.hidden = !main;
}

function negoLoading(el, N) {
  const p = N.prefix;
  N.mode = 'loading';
  negoVisible(el, N, false, true);
  fillOv(el, [p + '-g-name', p + '-g-tag', p + '-win-label', p + '-win-status', p + '-win-seats',
    p + '-role', p + '-amount-title', p + '-amount-tag', p + '-amount', p + '-basis', p + '-area',
    p + '-tier', p + '-amount-note', p + '-share-tag', p + '-share-note', p + '-list-title',
    p + '-list-head', p + '-list-note', p + '-q-head', p + '-q-note', p + '-hint'], '加载中…');
  [p + '-segments', p + '-share', p + '-list', p + '-quotes'].forEach(function (k) {
    const box = $('[data-ov-rows="' + k + '"]', el);
    if (box) box.innerHTML = emptyRow('加载中…');
  });
  const act = $('#' + p + '-act', el);
  if (act) act.hidden = true;
  showErr($('#' + p + '-err', el), '');
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
}

async function loadNegotiation(el, N, keepCode) {
  const p = N.prefix;
  const seq = ++N.seq;
  negoLoading(el, N);
  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== N.seq) return;
    N.meta = meta;
    N.role = String(((meRes || {}).user || {}).role || '');
    N.me = String(((meRes || {}).user || {}).id || '');
    N.groups = groups;

    if (!groups.length) {
      N.mode = 'nogroup';
      negoVisible(el, N, false, false);
      setOv(el, p + '-hint', '空态：当前账号没有可见项目组，没有预算窗口可协商。');
      const st0 = $('.status .st-right', el);
      if (st0) st0.textContent = '空 · 无可见项目组';
      return;
    }

    let code = keepCode || N.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    N.code = code;
    fillGroupPickerShort($('#' + p + '-group', el), groups, code, function (v) { loadNegotiation(el, N, v); });

    N.members = await loadGroupMembers(code);
    const winRes = await api('/api/v2/budget/windows', { query: { projectId: code } });
    const quoteRes = await fetchAllPaged('/api/flow/quotes', { projectId: code });
    if (seq !== N.seq) return;

    N.wins = Array.isArray(winRes && winRes.items) ? winRes.items : [];
    N.totalAll = (winRes && winRes.totalAll !== null && winRes.totalAll !== undefined) ? Number(winRes.totalAll) : null;
    N.hidden = (winRes && winRes.hiddenCount !== null && winRes.hiddenCount !== undefined) ? Number(winRes.hiddenCount) : null;
    N.target = N.wins.filter(function (w) { return w && w.windowType === N.windowType; })[0] || null;
    N.quotes = Array.isArray(quoteRes.items) ? quoteRes.items : [];
    if (!N.quotes.some(function (q) { return q.id === N.sel; })) N.sel = '';

    // 清单明细：只有能读「工程预算窗口」的角色才拿得到 split.lists（材料窗口金额 = material+auxiliary）
    N.lists = null;
    N.listsNote = '';
    try {
      const eng = await api('/api/v2/budget/books', { query: { projectId: code, windowType: 'eng_budget' } });
      const books = Array.isArray(eng && eng.items) ? eng.items : [];
      const splitBook = books.filter(function (b) { return b && b.split; })[0] || null;
      N.lists = splitBook ? splitBook.split : null;
      if (!N.lists) N.listsNote = '本组工程预算书尚未拆分，没有清单明细。';
    } catch (e) {
      if (e && e.status === 401) return;
      N.listsNote = '当前角色读不到工程预算窗口的预算书（' + ((e && e.message) || errText(e))
        + '），因此拿不到三清单明细；本窗口金额仍以 /api/v2/budget/windows 的口径为准。';
    }
    if (seq !== N.seq) return;

    N.mode = 'ok';
    renderNegotiation(el, N);
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + code;
  } catch (e) {
    if (seq !== N.seq) return;
    if (e && e.status === 401) return;
    if (e && e.status === 403) {
      N.mode = 'perm';
      negoVisible(el, N, true, false);
      setOv(el, p + '-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
        + '（当前角色 ' + metaRoleLabel(N.meta, N.role) + '）');
      const st = $('.status .st-right', el);
      if (st) st.textContent = '无权限 · ' + (N.role || '');
      return;
    }
    N.mode = 'fail';
    negoVisible(el, N, false, false);
    setOv(el, p + '-hint', '加载失败：' + ((e && e.message) || errText(e)));
    showErr($('#' + p + '-err', el), '加载失败：' + ((e && e.message) || errText(e)));
    const st2 = $('.status .st-right', el);
    if (st2) st2.textContent = '加载失败';
  }
}

function renderNegotiation(el, N) {
  if (N.mode !== 'ok') return;
  const p = N.prefix;
  negoVisible(el, N, false, true);

  const g = N.groups.filter(function (x) { return x.code === N.code; })[0] || {};
  setOv(el, p + '-g-name', g.name || N.code || '未命名项目组');
  const tag = $('[data-ov="' + p + '-g-tag"]', el);
  if (tag) tag.innerHTML = '<span class="tag ' + (String(g.status) === 'ACTIVE' ? 'blue' : 'line') + '">'
    + esc(g.statusLabel || g.status || '—') + '</span>';

  const t = N.target;
  setOv(el, p + '-role', metaRoleLabel(N.meta, N.role));

  if (!t) {
    // 窗口不可见（无席位 / 无该窗口读权限）
    setOv(el, p + '-win-label', WINDOW_TYPE_LABEL[N.windowType] || N.windowType);
    setOv(el, p + '-win-status', '不可见');
    setOv(el, p + '-win-seats', '—');
    setOv(el, p + '-amount-title', '暂无预算金额');
    const at0 = $('[data-ov="' + p + '-amount-tag"]', el);
    if (at0) at0.innerHTML = '<span class="tag line">窗口不可见</span>';
    paint(el, p + '-amount', '—');
    setOv(el, p + '-basis', '—');
    setOv(el, p + '-area', '—');
    setOv(el, p + '-tier', '—');
    const sg0 = $('[data-ov-rows="' + p + '-segments"]', el);
    if (sg0) sg0.innerHTML = emptyRow('窗口不可见，无金额构成');
    setOv(el, p + '-amount-note', '当前角色在本项目没有' + (WINDOW_TYPE_LABEL[N.windowType] || '该窗口')
      + '的读权限' + (N.totalAll !== null ? '（本项目共 ' + N.totalAll + ' 个窗口，对你可见的只有 '
        + N.wins.length + ' 个）' : '') + '。这不是加载失败：窗口按角色做物理隔离，非成员看不到金额。');
    const sh0 = $('[data-ov-rows="' + p + '-share"]', el);
    if (sh0) sh0.innerHTML = emptyRow('无可见窗口');
    setOv(el, p + '-share-tag', '—');
    setOv(el, p + '-share-note', '—');
    const l0 = $('[data-ov-rows="' + p + '-list"]', el);
    if (l0) l0.innerHTML = emptyRow('无可见窗口');
    setOv(el, p + '-list-head', '—');
    setOv(el, p + '-list-note', '—');
    renderNegoQuotes(el, N);
    setOv(el, p + '-hint', '窗口不可见：当前角色（' + metaRoleLabel(N.meta, N.role) + '）不在'
      + (WINDOW_TYPE_LABEL[N.windowType] || '该窗口') + '的可见范围内。');
    return;
  }

  // ---- 窗口抬头 ----
  setOv(el, p + '-win-label', t.windowLabel || WINDOW_TYPE_LABEL[N.windowType] || N.windowType);
  const stTag = $('[data-ov="' + p + '-win-status"]', el);
  if (stTag) {
    const cls = t.status === 'CONFIRMED' ? 'green' : (t.status === 'SPLIT' ? 'blue' : (t.status === 'DRAFT' ? 'line' : 'amber'));
    stTag.innerHTML = '<span class="tag ' + cls + '">' + esc(t.statusLabel || t.status || '—') + '</span>';
  }
  const seatNames = (t.seatRoles || []).map(function (r) { return metaRoleLabel(N.meta, r); }).join('/');
  // 一行放不下「4 席 · 业主/材料供应商/AI 预算员/AI 资料员（实际 5 人）」：
  // 席位构成放进值区（会自动折行），label 只留「席位」两个字，避免 label 被 ellipsis 掉
  setOv(el, p + '-win-seats', seatNames || '—');

  // ---- 金额（标题随 amountSource） ----
  const src = amountSourceOf(t.amountSource);
  setOv(el, p + '-amount-title', amountTitleOf(t));
  const at = $('[data-ov="' + p + '-amount-tag"]', el);
  if (at) at.innerHTML = '<span class="tag ' + src.cls + '">' + esc(src.tag) + '</span>';
  paint(el, p + '-amount', t.amountTotal === null || t.amountTotal === undefined ? '—' : fmtMoney2(t.amountTotal));
  setOv(el, p + '-basis', basisTextOf(t));
  setOv(el, p + '-area', t.area ? t.area + '㎡（实测）' : '未测量');
  setOv(el, p + '-tier', t.tierKey ? t.tierKey : '未定档');

  // ---- 四段：只有整档口径才有；拆分口径明确写「不适用」 ----
  const segBox = $('[data-ov-rows="' + p + '-segments"]', el);
  if (segBox) {
    if (t.segments && typeof t.segments === 'object') {
      const sum = SEG_KEYS.reduce(function (s, k) { return s + (Number(t.segments[k]) || 0); }, 0);
      segBox.innerHTML = SEG_KEYS.map(function (k) {
        const v = Number(t.segments[k]) || 0;
        const pct = sum ? Math.round((v / sum) * 100) : 0;
        return '<div class="sk-row"><span class="rk">' + esc(SEG_LABEL[k]) + '</span>'
          + '<span class="rv">' + esc(fmtMoney2(v) + ' · ' + pct + '%') + '</span></div>';
      }).join('');
    } else {
      segBox.innerHTML = '<div class="sk-row"><span class="rk">四段构成</span>'
        + '<span class="rv"><span class="tag line">已按发包口径拆分，四段不适用</span></span></div>';
    }
  }
  setOv(el, p + '-amount-note', amountNoteOf(t));

  // ---- 三个窗口的关系（不能并排当三个总额） ----
  const shareBox = $('[data-ov-rows="' + p + '-share"]', el);
  const anySplit = N.wins.some(function (w) { return w.amountSource === 'split_material' || w.amountSource === 'split_labor'; });
  if (shareBox) {
    shareBox.innerHTML = N.wins.length
      ? N.wins.map(function (w) {
        const s = amountSourceOf(w.amountSource);
        const on = w.windowType === N.windowType;
        // 工程窗口拆分后仍是整档总额（amountSource 仍为 tier_total），但窗口状态已变成「已拆分」。
        // 直接拼「整档预算总额（未拆分）· 已拆分」会自相矛盾，这里用短口径名，状态另列。
        const shortTitle = w.amountSource === 'tier_total' ? '整档口径（整屋总额）'
          : (w.amountSource === 'split_material' ? '材料 + 辅材清单'
            : (w.amountSource === 'split_labor' ? '劳务清单'
              : (w.amountSource === 'pending_split' ? PENDING_SPLIT_TEXT : s.title)));
        return '<div class="sk-row doc-row' + (on ? ' sk-pick on' : '') + '">'
          + '<span class="rk"><b>' + esc(w.windowLabel || w.windowType) + '</b>'
          + '<em>' + esc(shortTitle + ' · ' + (w.statusLabel || w.status || '—')) + '</em></span>'
          + '<span class="rv"><span class="tag ' + s.cls + '">'
          + esc(w.amountTotal === null || w.amountTotal === undefined ? '—' : fmtMoney2(w.amountTotal))
          + '</span></span></div>';
      }).join('')
      : emptyRow('无可见窗口');
  }
  const shareTag = $('[data-ov="' + p + '-share-tag"]', el);
  if (shareTag) shareTag.innerHTML = '<span class="tag ' + (anySplit ? 'blue' : 'amber') + '">'
    + (anySplit ? '已拆分 · 三种口径' : '未拆分 · 同一笔钱') + '</span>';

  setOv(el, p + '-share-note', shareNoteOf(N.wins, N.totalAll));

  // ---- 清单构成 ----
  const listTitle = $('[data-ov="' + p + '-list-title"]', el);
  if (listTitle) {
    listTitle.textContent = N.windowType === 'mat_budget' ? '材料清单 + 辅材清单' : '劳务清单';
  }
  const listBox = $('[data-ov-rows="' + p + '-list"]', el);
  const keys = N.windowType === 'mat_budget' ? ['material', 'auxiliary'] : ['labor'];
  const lists = N.lists && N.lists.lists ? N.lists.lists : null;
  if (listBox) {
    if (lists) {
      const present = keys.filter(function (k) { return lists[k]; });
      listBox.innerHTML = present.length
        ? present.map(function (k) {
          const l = lists[k];
          return '<div class="sk-row doc-row"><span class="rk"><b>' + esc(l.label || LIST_LABEL[k]) + '</b>'
            + '<em>' + esc((l.count === undefined || l.count === null ? '项数—' : l.count + ' 项')
              + ' · 占比 ' + Math.round((Number(l.ratio) || 0) * 100) + '%') + '</em></span>'
            + '<span class="rv"><span class="tag line">' + esc(fmtMoney2(l.amount)) + '</span></span></div>';
        }).join('')
        : emptyRow('拆分结果里没有该窗口的清单');
    } else {
      listBox.innerHTML = emptyRow(listEmptyTextOf(t));
    }
  }
  const lh = $('[data-ov="' + p + '-list-head"]', el);
  if (lh) lh.innerHTML = '<span class="tag ' + (lists ? 'blue' : 'line') + '">'
    + (lists ? esc(N.lists.tierKey || '') + ' · 拆于 ' + esc(fmtLocalDT(N.lists.at)) : esc(listHeadTextOf(t)))
    + '</span>';
  setOv(el, p + '-list-note', lists
    ? '清单项数与占比来自 split.lists（拆分时服务端写入），金额与上方窗口金额同源，前端不重算。'
    : (N.listsNote || '暂无清单明细。'));

  renderNegoQuotes(el, N);

  setOv(el, p + '-hint', budgetHintOf(t));
}

function negoQuoteInWindow(N, q) {
  if (!q) return false;
  if (!q.listKey) return true;   // 手写报价单：不属于任何清单，但属于本组可见范围
  if (N.windowType === 'mat_budget') return q.listKey === 'material' || q.listKey === 'auxiliary';
  return q.listKey === 'labor';
}

function renderNegoQuotes(el, N) {
  const p = N.prefix;
  const mine = N.quotes.filter(function (q) { return negoQuoteInWindow(N, q); });
  const head = $('[data-ov="' + p + '-q-head"]', el);
  if (head) head.innerHTML = '<span class="tag ' + (mine.length ? 'blue' : 'line') + '">'
    + mine.length + ' 张 · ' + (N.windowType === 'mat_budget' ? '材料/辅材清单' : '劳务清单') + '</span>';

  const box = $('[data-ov-rows="' + p + '-quotes"]', el);
  if (box) {
    if (!mine.length) {
      box.innerHTML = '<div class="sk-row"><span class="rk">本窗口暂无报价单</span>'
        + '<span class="rv"><span class="ph-load">清单发送由设计执行</span></span></div>';
    } else {
      box.innerHTML = mine.slice().sort(function (a, b) {
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      }).map(function (q) {
        const st = quoteState(q.status);
        const on = q.id === N.sel;
        const n = Array.isArray(q.items) ? q.items.length : 0;
        return '<div class="sk-row doc-row sk-pick' + (on ? ' on' : '') + '" data-quote="' + esc(q.id) + '">'
          + '<span class="rk"><b>' + esc(q.id + ' · ' + n + ' 条目') + '</b>'
          + '<em>' + esc((q.listKey ? '清单 ' + (LIST_LABEL[q.listKey] || q.listKey) : '手写报价')
            + ' · ' + (q.fromName || q.from || '—') + ' · 第 ' + (q.round || 1) + ' 轮 · ' + fmtLocalDT(q.createdAt)) + '</em></span>'
          + '<span class="rv"><span class="tag ' + st.c + '">' + esc(st.t) + '</span></span>'
          + '</div>';
      }).join('');
    }
  }

  const act = $('#' + p + '-act', el);
  const q = N.quotes.filter(function (x) { return x.id === N.sel; })[0];
  if (act) act.hidden = !q;
  if (q) {
    const st = quoteState(q.status);
    setOv(el, p + '-sel-title', q.id);
    setOv(el, p + '-sel-route', (q.fromName || q.from || '—') + ' → '
      + ((q.toUserIds || []).join(', ') || '—'));
    const n = Array.isArray(q.items) ? q.items.length : 0;
    setOv(el, p + '-sel-meta', n + ' 条目 · 第 ' + (q.round || 1) + ' 轮 · ' + st.t
      + ' · 合计 ' + fmtMoney2(quoteTotal(q)));
    setOv(el, p + '-sel-note', q.status === 'FINALIZED'
      ? '已定价：报价已封存，再议价会被后端 409 QUOTE_SEALED 拒绝（确认定价可重复调用，幂等）。'
      : '议价由报价参与方发起（收发双方 / 业主 / 管理员），服务端判定；被拒时下方显示后端原文。'
        + '议价只改报价单轮次与状态（round+1、status→NEGOTIATING），不改窗口金额。');
  }
  const qn = $('[data-ov="' + p + '-q-note"]', el);
  if (qn) qn.textContent = '可见范围由服务端定向隔离决定（发送方 / 被指定收件方 / 业主 / 管理员），'
    + '本屏不叠加前端过滤。带「清单 X」标记的报价单来自屏 33 的拆分结果（listKey），'
    + '「手写报价」没有清单来源。';
}

async function doNegotiate(el, N) {
  if (N.busy) return;
  const p = N.prefix;
  const errBox = $('#' + p + '-err', el);
  const q = N.quotes.filter(function (x) { return x.id === N.sel; })[0];
  if (!q) { showErr(errBox, '请先点选一张报价单'); return; }
  const txt = String(($('#' + p + '-text', el) || {}).value || '').trim();
  if (!txt) { showErr(errBox, '请填写议价说明'); return; }
  const btn = $('#' + p + '-nego', el);
  N.busy = true;
  busyBtn(btn, true, '提交中…');
  showErr(errBox, '');
  try {
    await api('/api/flow/quotes/' + encodeURIComponent(q.id) + '/negotiate', {
      method: 'POST', body: { content: txt },
    });
    toast('已发起议价（轮次 +1）');
    const ta = $('#' + p + '-text', el);
    if (ta) ta.value = '';
    N.busy = false;
    busyBtn(btn, false);
    await loadNegotiation(el, N, N.code);
  } catch (e) {
    N.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, '议价失败：' + ((e && e.message) || errText(e)));
  }
}

// ============================================================
// 屏 40 · 开工流程与开工报告（GET /api/flow/{id} · plans · start · archives）
// ------------------------------------------------------------
// 【先读再放按钮】currentStage / currentOrder / nextStage / startReportId 决定「现在处在哪一步」，
// 阶段中文名与归口角色取 meta.flowStages.subStages，不硬编码 WF_ 键。
// 【两处必置灰】开工报告 = CONTRACTOR / ADMIN 汇总（S-10 归口）；图纸建档 = ADMIN / DESIGN
// （archiveWriteRoles.drawings）→ PMA 两者都置灰并写明归口，不放必然 403 的按钮。
// 【409 不吞】C2 拒绝时后端 message 是「还差什么」的唯一说明，原样进错误条。
// ============================================================
const S40 = {
  seq: 0, bound: false, busy: false, mode: 'loading',
  meta: null, role: '', me: '', groups: [], code: '', members: [],
  flow: null, reports: [], drawings: [],
};

function enterStart(el) {
  if (!el) return;
  if (!S40.bound) {
    S40.bound = true;
    const reload = $('#s40-reload', el);
    if (reload) reload.addEventListener('click', function () { loadStart(el); });
    const rep = $('#s40-report', el);
    if (rep) rep.addEventListener('click', function () { submitReport(el); });
    const draw = $('#s40-draw', el);
    if (draw) draw.addEventListener('click', function () { uploadDrawing(el); });
    const startBtn = $('#s40-start', el);
    if (startBtn) startBtn.addEventListener('click', function () { startProject(el); });
  }
  loadStart(el);
}

function s40SetVisible(el, perm, main) {
  const p = $('#s40-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s40-main', el);
  if (m) m.hidden = !main;
}

function s40Loading(el) {
  S40.mode = 'loading';
  s40SetVisible(el, false, true);
  fillOv(el, ['s40-g-name', 's40-g-tag', 's40-cur-stage', 's40-next-stage', 's40-guard',
    's40-price', 's40-steps-head', 's40-report-head', 's40-report-note', 's40-draw-tag',
    's40-draw-note', 's40-start-tag', 's40-start-note', 's40-hint'], '加载中…');
  ['s40-percent', 's40-k-report', 's40-k-drawings'].forEach(function (k) { paint(el, k, '…', true); });
  ['s40-steps', 's40-reports', 's40-drawings'].forEach(function (k) {
    const box = $('[data-ov-rows="' + k + '"]', el);
    if (box) box.innerHTML = emptyRow('加载中…');
  });
  loadingBtnsSet(el, ['#s40-report', '#s40-draw', '#s40-start']);
  showErr($('#s40-err', el), '');
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
}

async function loadStart(el, keepCode) {
  const seq = ++S40.seq;
  s40Loading(el);
  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S40.seq) return;
    S40.meta = meta;
    S40.role = String(((meRes || {}).user || {}).role || '');
    S40.me = String(((meRes || {}).user || {}).id || '');
    S40.groups = groups;

    if (!groups.length) {
      S40.mode = 'nogroup';
      s40SetVisible(el, false, false);
      setOv(el, 's40-hint', '空态：当前账号没有可见项目组，没有开工流程可读。');
      const st0 = $('.status .st-right', el);
      if (st0) st0.textContent = '空 · 无可见项目组';
      return;
    }

    let code = keepCode || S40.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    S40.code = code;
    fillGroupPickerShort($('#s40-group', el), groups, code, function (v) { loadStart(el, v); });

    S40.members = await loadGroupMembers(code);
    const flow = await api('/api/flow/' + encodeURIComponent(code));
    const plans = await fetchAllPaged('/api/flow/plans', { projectId: code, kind: 'START_REPORT' });
    const arcs = await fetchAllPaged('/api/archives', { projectId: code, type: 'drawings' }).catch(function () { return { items: [] }; });
    if (seq !== S40.seq) return;

    S40.flow = flow || {};
    S40.reports = Array.isArray(plans.items) ? plans.items : [];
    S40.drawings = Array.isArray(arcs.items) ? arcs.items : [];
    S40.mode = 'ok';
    renderS40(el);
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + code;
  } catch (e) {
    if (seq !== S40.seq) return;
    if (e && e.status === 401) return;
    if (e && e.status === 403) {
      S40.mode = 'perm';
      s40SetVisible(el, true, false);
      setOv(el, 's40-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
        + '（当前角色 ' + metaRoleLabel(S40.meta, S40.role) + '）');
      const st = $('.status .st-right', el);
      if (st) st.textContent = '无权限 · ' + (S40.role || '');
      return;
    }
    S40.mode = 'fail';
    s40SetVisible(el, false, false);
    setOv(el, 's40-hint', '加载失败：' + ((e && e.message) || errText(e)));
    showErr($('#s40-err', el), '加载失败：' + ((e && e.message) || errText(e)));
    const st2 = $('.status .st-right', el);
    if (st2) st2.textContent = '加载失败';
  }
}

function renderS40(el) {
  if (S40.mode !== 'ok') return;
  s40SetVisible(el, false, true);

  const f = S40.flow || {};
  const g = S40.groups.filter(function (x) { return x.code === S40.code; })[0] || {};
  setOv(el, 's40-g-name', g.name || S40.code || '未命名项目组');
  const tag = $('[data-ov="s40-g-tag"]', el);
  if (tag) tag.innerHTML = '<span class="tag ' + (String(g.status) === 'ACTIVE' ? 'blue' : 'line') + '">'
    + esc(g.statusLabel || g.status || '—') + '</span>';

  const curKey = f.currentStage || null;
  const nextKey = f.nextStage || null;
  setOv(el, 's40-cur-stage', curKey
    ? metaStageLabel(S40.meta, curKey) + '（' + (f.currentOrder || 0) + '/12）'
    : '尚未开始（0/12）');
  setOv(el, 's40-next-stage', nextKey
    ? metaStageLabel(S40.meta, nextKey) + '（' + (metaStageOf(S40.meta, nextKey) || {}).order + '/12）'
    : '全部完成');
  const guardTag = $('[data-ov="s40-guard"]', el);
  if (guardTag) guardTag.innerHTML = '<span class="tag ' + (f.guardsPassed ? 'green' : 'amber') + '">'
    + (f.guardsPassed ? '下一步门禁已满足' : '下一步门禁未满足') + '</span>';
  const price = f.ownerPriceConfirmed || {};
  setOv(el, 's40-price', (price.confirmed || price.by ? '业主已确认' : '业主未确认')
    + ' / 报价' + (f.quoteConfirmed ? '已确定' : '未确定'));

  paint(el, 's40-percent', (Number(f.percent) || 0) + '%');
  paint(el, 's40-k-report', String(S40.reports.length));
  paint(el, 's40-k-drawings', String(S40.drawings.length));

  // ---- 12 步流程（阶段名取 meta.subStages）----
  const subs = (((S40.meta || {}).flowStages || {}).subStages || []).slice()
    .sort(function (a, b) { return (Number(a.order) || 0) - (Number(b.order) || 0); });
  const doneSet = {};
  (Array.isArray(f.steps) ? f.steps : []).forEach(function (s) {
    if (s && s.status === 'DONE') doneSet[s.stageKey] = 1;
  });
  const nextOrder = nextKey ? (metaStageOf(S40.meta, nextKey) || {}).order : null;
  const stepBox = $('[data-ov-rows="s40-steps"]', el);
  if (stepBox) {
    stepBox.innerHTML = subs.length
      ? subs.map(function (s) {
        const done = !!doneSet[s.key];
        const on = !done && nextOrder !== null && Number(s.order) === Number(nextOrder);
        const cls = done ? ' green' : (on ? ' amber' : '');
        const dot = done ? 'green' : (on ? 'amber' : '');
        const state = done ? '已完成' : (on ? '当前 · 待推进' : '未开始');
        const roles = roleLabelsText(S40.meta, s.ownerRoles || []);
        const guard = s.guard ? ' · 门禁 ' + s.guard : '';
        return '<div class="tl-item' + cls + '">'
          + '<span class="tl-dot ' + dot + '"></span>'
          + '<span class="grow"><span class="tn">' + esc((s.order < 10 ? '0' : '') + s.order + ' ' + (s.label || s.key)) + '</span>'
          + '<span class="ts">' + esc(state + ' · ' + roles + guard) + '</span></span>'
          + '<span class="tpct">' + (done ? '✓' : (on ? '›' : '')) + '</span>'
          + '</div>';
      }).join('')
      : emptyRow('后端未下发流程阶段定义');
  }
  const stepsHead = $('[data-ov="s40-steps-head"]', el);
  if (stepsHead) stepsHead.innerHTML = '<span class="tag ' + (nextKey ? 'blue' : 'green') + '">'
    + (nextKey ? '下一步 ' + esc(metaStageLabel(S40.meta, nextKey)) : '流程已完成') + '</span>';

  // ---- 开工报告 ----
  const rh = $('[data-ov="s40-report-head"]', el);
  if (rh) rh.innerHTML = '<span class="tag ' + (S40.reports.length ? 'blue' : 'line') + '">'
    + S40.reports.length + ' 份</span>';
  const rbox = $('[data-ov-rows="s40-reports"]', el);
  if (rbox) {
    if (!S40.reports.length) {
      rbox.innerHTML = '<div class="sk-row"><span class="rk">尚无开工报告</span>'
        + '<span class="rv"><span class="ph-load">C2 未满足，不能开工</span></span></div>';
    } else {
      rbox.innerHTML = S40.reports.slice().sort(function (a, b) {
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      }).map(function (r) {
        const isCur = f.startReportId && r.id === f.startReportId;
        return '<div class="sk-row doc-row"><span class="rk"><b>' + esc(r.title || r.id) + '</b>'
          + '<em>' + esc((r.kind || '') + ' · ' + (r.version || 'v1') + ' · ' + fmtLocalDT(r.createdAt)
            + (r.content ? ' · ' + r.content : '')) + '</em></span>'
          + '<span class="rv"><span class="tag ' + (isCur ? 'green' : 'line') + '">'
          + (isCur ? '已用于开工' : (r.status || 'DRAFT')) + '</span></span></div>';
      }).join('');
    }
  }

  const reportRoles = stageRolesOf(S40.meta, 'WF_12_START_REPORT_READY');
  const canReport = reportRoles.indexOf(S40.role) >= 0;
  const repBtn = $('#s40-report', el);
  if (repBtn) { repBtn.disabled = !canReport; repBtn.className = 'btn' + (canReport ? '' : ' disabled'); }
  ['s40-report-title', 's40-report-text'].forEach(function (id) {
    const n = $('#' + id, el);
    if (n) n.disabled = !canReport;
  });
  setOv(el, 's40-report-note', canReport
    ? '开工报告归「项目开工报告（WF_12 / S-10）」，本角色在归口内。提交后 C2 门禁即满足，可启动工程。'
    : '开工报告由施工人员或管理员汇总：POST /api/flow/plans?kind=START_REPORT 的白名单是 S-10 的归口角色 '
      + roleLabelsText(S40.meta, reportRoles) + '，当前角色（' + metaRoleLabel(S40.meta, S40.role)
      + '）不在其中，按钮置灰而不是等 403。项目管理员在开工流程里是「读进度 + 归档图纸」的看护角色。');

  // ---- 图纸上传 ----
  const drawRoles = writeRolesOf(S40.meta, 'drawings');
  const canDraw = roleCanWriteType(S40.meta, S40.role, 'drawings');
  const dt = $('[data-ov="s40-draw-tag"]', el);
  if (dt) dt.innerHTML = '<span class="tag ' + (canDraw ? 'green' : 'line') + '">'
    + (canDraw ? '可建档' : '只读') + '</span>';
  const dbox = $('[data-ov-rows="s40-drawings"]', el);
  if (dbox) {
    if (!S40.drawings.length) {
      dbox.innerHTML = emptyRow('本组暂无图纸档案');
    } else {
      dbox.innerHTML = S40.drawings.slice(0, 6).map(function (a) {
        return '<div class="sk-row doc-row"><span class="rk"><b>' + esc(a.title || '未命名图纸') + '</b>'
          + '<em>' + esc((a.version || 'v1') + ' · ' + arcState(a) + ' · ' + fmtLocalDate(a.updatedAt || a.createdAt)) + '</em></span>'
          + '<span class="rv"><span class="tag ' + (a.sealed ? 'green' : 'line') + '">'
          + (a.sealed ? '已封存' : '未封存') + '</span></span></div>';
      }).join('');
    }
  }
  const drawBtn = $('#s40-draw', el);
  if (drawBtn) { drawBtn.disabled = !canDraw; drawBtn.className = 'btn' + (canDraw ? '' : ' disabled'); }
  ['s40-draw-title', 's40-draw-ver'].forEach(function (id) {
    const n = $('#' + id, el);
    if (n) n.disabled = !canDraw;
  });
  setOv(el, 's40-draw-note', canDraw
    ? '建档走 POST /api/archives（type=drawings），同项目同类同版本重名会 409 DUPLICATE_ARCHIVE。'
      + '注意：这里建的是档案元数据（标题/版本），附件二进制要再走 /api/archives/{id}/files 挂载。'
    : '图纸归口 ' + roleLabelsText(S40.meta, drawRoles) + '：archiveWriteRoles.drawings 里没有「'
      + metaRoleLabel(S40.meta, S40.role) + '」，POST /api/archives 会 403。'
      + '项目管理员对图纸只读，按钮置灰并写明归口，不放一个点了就 403 的按钮。');

  // ---- 开工 ----
  // 【为什么这里不禁用】C2 的判定是「有没有开工报告」，而「差什么」的唯一解释是后端 409 的 message。
  // 把按钮禁掉，用户就永远看不到那句话。故按钮保持可点：满足 C2 时正常开工，
  // 不满足时后端 409 FLOW_STAGE_NOT_READY，原文直接进错误条（下方 doStart 里透传，不吞不改写）。
  const hasReport = S40.reports.length > 0;
  const stTag2 = $('[data-ov="s40-start-tag"]', el);
  if (stTag2) stTag2.innerHTML = '<span class="tag ' + (hasReport ? 'green' : 'amber') + '">'
    + (hasReport ? 'C2 已满足' : 'C2 未满足') + '</span>';
  const startBtn = $('#s40-start', el);
  if (startBtn) { startBtn.disabled = false; startBtn.className = 'btn'; }
  setOv(el, 's40-start-note', hasReport
    ? '开工走 POST /api/flow/start（必须带 confirm=START）。非管理员只生成开工报告与待推进申请，'
      + '项目主状态 DRAFT→ACTIVE 仅平台管理员可推进。'
    : 'C2 未满足时点「启动工程」，后端会 409 FLOW_STAGE_NOT_READY 并说明差什么。'
      + '这里故意不把按钮禁掉：那句 message 是「还差什么条件」的唯一说明，禁掉就等于把它藏起来。');

  setOv(el, 's40-hint', (nextKey
    ? '当前处在「' + metaStageLabel(S40.meta, curKey || '') + '」，下一步是「' + metaStageLabel(S40.meta, nextKey) + '」，'
      + '归口 ' + roleLabelsText(S40.meta, stageRolesOf(S40.meta, nextKey)) + '。'
    : '流程 12 个阶段已全部完成。')
    + ' 门禁判定来自 GET /api/flow/{projectId} 的 guardsPassed，门禁名与阶段名同源（meta.flowStages.subStages）。');
}

async function submitReport(el) {
  if (S40.busy) return;
  if (S40.mode !== 'ok') return;   // loading 兜底
  const errBox = $('#s40-err', el);
  const btn = $('#s40-report', el);
  const title = String(($('#s40-report-title', el) || {}).value || '').trim();
  const content = String(($('#s40-report-text', el) || {}).value || '').trim();
  if (!title) { showErr(errBox, '请填写报告标题（后端必填 title）'); return; }
  S40.busy = true;
  busyBtn(btn, true, '提交中…');
  showErr(errBox, '');
  try {
    const r = await api('/api/flow/plans', {
      method: 'POST',
      body: { projectId: S40.code, kind: 'START_REPORT', title: title, content: content },
    });
    toast('开工报告已提交 ' + ((r && r.plan && r.plan.id) || ''));
    const t = $('#s40-report-title', el); if (t) t.value = '';
    const c = $('#s40-report-text', el); if (c) c.value = '';
    S40.busy = false;
    busyBtn(btn, false);
    await loadStart(el, S40.code);
  } catch (e) {
    S40.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, '提交失败：' + ((e && e.message) || errText(e)));
  }
}

async function uploadDrawing(el) {
  if (S40.busy) return;
  if (S40.mode !== 'ok') return;   // loading 兜底
  const errBox = $('#s40-err', el);
  const btn = $('#s40-draw', el);
  const title = String(($('#s40-draw-title', el) || {}).value || '').trim();
  const ver = String(($('#s40-draw-ver', el) || {}).value || '').trim() || 'v1';
  if (!title) { showErr(errBox, '请填写图纸名称（后端必填 title）'); return; }
  S40.busy = true;
  busyBtn(btn, true, '建档中…');
  showErr(errBox, '');
  try {
    await api('/api/archives', {
      method: 'POST',
      body: { projectId: S40.code, type: 'drawings', title: title, version: ver },
    });
    toast('图纸档案已建立（' + ver + '）');
    const t = $('#s40-draw-title', el); if (t) t.value = '';
    const v = $('#s40-draw-ver', el); if (v) v.value = '';
    S40.busy = false;
    busyBtn(btn, false);
    await loadStart(el, S40.code);
  } catch (e) {
    S40.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, '建档失败：' + ((e && e.message) || errText(e)));
  }
}

async function startProject(el) {
  if (S40.busy) return;
  if (S40.mode !== 'ok') return;   // loading 兜底
  const errBox = $('#s40-err', el);
  const btn = $('#s40-start', el);
  S40.busy = true;
  busyBtn(btn, true, '启动中…');
  showErr(errBox, '');
  try {
    const r = await api('/api/flow/start', {
      method: 'POST',
      body: { projectId: S40.code, confirm: 'START' },
    });
    toast((r && r.notice) || '工程已启动');
    S40.busy = false;
    busyBtn(btn, false);
    await loadStart(el, S40.code);
  } catch (e) {
    S40.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    // 409 的 message 就是「还差什么条件」的唯一说明，原样显示，不吞、不改写
    showErr(errBox, '开工被拒：' + ((e && e.message) || errText(e))
      + (e && e.code ? '（' + e.status + ' ' + e.code + '）' : ''));
    setOv(el, 's40-start-note', '后端拒绝原文已显示在错误条里。门禁不满足时不会「部分成功」：'
      + '既不会写入 startReportId，也不会推进项目主状态。');
  }
}

// ============================================================
// 批 F · 屏 19 / 35 · 36 / 38 · 39 / 47（合同域六屏）
// ------------------------------------------------------------
// 【三条新端点分工，必须分清，不能互相顶替】
//   GET  /api/v2/contracts/{id}/readonly   只读档案视图；files[].downloadable 恒 false；错用 POST 返回 405
//   POST /api/v2/contracts/{id}/signature  逐方登记（幂等键 = signerRole），应签方到齐才置 SIGNED
//   POST /api/v2/contracts/{id}/unlock     只支持 level=2，且合同必须已 SIGNED（未签 409 CONTRACT_NOT_EFFECTIVE）
//
// 【能力来源，不硬编码角色表】
//   · 写权限（建单 / 登记签署）→ GET /api/meta 的 archiveWriteRoles[type]（= 服务端 authorizeV2 用的同一份）
//   · 读权限（列表 / 只读视图）→ /api/meta 不暴露 54 格读矩阵，采用「先读列表，403 落无权限分支卡」；
//     因此本批不会出现「点了按钮才 403」的假入口：按钮只在「写矩阵允许 + 席位一致」时放开。
//   · 应签方：后端按 type + 当事方席位推导（contractRequiredSignRoles），首次渲染用同口径默认值，
//     登记一次后改用回包的 requiredSignRoles。
// ============================================================

const SIGN_ROLE_ORDER = ['OWNER', 'SUPPLIER', 'CONTRACTOR', 'ADMIN'];

const CTR_META = {
  material_contract: { label: '材料合同', signScreen: '35', readScreen: '36', roles: ['OWNER', 'SUPPLIER'], where: '需先在屏 13 完成报价议价并转合同' },
  labor_agreement: { label: '劳务协议', signScreen: '38', readScreen: '39', roles: ['OWNER', 'CONTRACTOR'], where: '需先在屏 37 完成劳务议价并转协议' },
};

function ctrTypeLabel(meta, type) {
  const hit = metaArchiveTypes(meta).filter(function (t) { return t && t.type === type; })[0];
  return (hit && hit.label) || (CTR_META[type] && CTR_META[type].label) || type || '—';
}

function ctrRequiredDefault(c) {
  const cfg = CTR_META[c && c.type];
  return (cfg ? cfg.roles : ['OWNER']).slice();
}

function ctrSignatures(c) {
  return (c && Array.isArray(c.signatures)) ? c.signatures.filter(Boolean) : [];
}

function ctrSignedRoles(c) {
  return ctrSignatures(c).map(function (s) { return String(s.signerRole || ''); });
}

// 应签方：默认（type）+ 已登记过的角色（防后端追加了 ADMIN 等席位后行数对不上）
function ctrRequiredRoles(c) {
  const set = ctrRequiredDefault(c);
  ctrSignedRoles(c).forEach(function (r) { if (r && set.indexOf(r) < 0) set.push(r); });
  return SIGN_ROLE_ORDER.filter(function (r) { return set.indexOf(r) >= 0; })
    .concat(set.filter(function (r) { return SIGN_ROLE_ORDER.indexOf(r) < 0; }));
}

function ctrSelected(items, sel) {
  return items.filter(function (c) { return c && c.id === sel; })[0] || null;
}

function ctrStatusTag(c) {
  const st = contractState(c && c.status);
  return '<span class="tag ' + st.c + '">' + esc(st.t) + '</span>';
}

function ctrRow(c, extra) {
  const money = (c.amount === null || c.amount === undefined) ? '未填金额' : fmtMoney(c.amount, true);
  const bits = [c.id, money];
  if (c.signedAt) bits.push('签署 ' + fmtLocalDT(c.signedAt));
  else bits.push('创建 ' + fmtLocalDT(c.createdAt));
  return '<div class="sk-row doc-row" data-contract="' + esc(c.id) + '" role="button" tabindex="0">'
    + '<span class="rk"><b>' + esc(c.title || '未命名合同') + '</b><em>' + esc(bits.join(' · ')) + '</em></span>'
    + '<span class="rv">' + (extra || '') + ctrStatusTag(c) + '</span>'
    + '</div>';
}

function ctrListEmpty(meta, type) {
  const writers = writeRolesOf(meta, type).map(function (r) { return metaRoleLabel(meta, r); }).join(' / ') || '归口角色';
  const cfg = CTR_META[type] || {};
  return '<div class="sk-row"><span class="rk">本组还没有' + esc(ctrTypeLabel(meta, type)) + '</span>'
    + '<span class="rv"><span class="ph-load">' + esc(cfg.where || '等待归口角色建单') + '</span></span></div>'
    + '<div class="sk-row"><span class="rk">建档归口（archiveWriteRoles）</span><span class="rv">' + esc(writers) + '</span></div>';
}

// 合同列表：默认分页 20 条会漏，统一 fetchAllPaged
async function loadContractList(projectId, type) {
  const r = await fetchAllPaged('/api/flow/contracts', { projectId: projectId, type: type });
  return (r.items || []).filter(function (c) { return c && c.type === type; });
}

function ctrCounts(items) {
  return {
    total: items.length,
    pending: items.filter(function (c) { return c.status !== 'SIGNED'; }).length,
    signed: items.filter(function (c) { return c.status === 'SIGNED'; }).length,
  };
}

// ============================================================
// 屏 19 · 材料合约 · 分级解锁（POST /api/v2/contracts/{id}/unlock）
// ------------------------------------------------------------
// 分级展示的核心是「把锁画出来」：未生效时二级行是锁定态 + 原因，不是空白、不是报错。
// ============================================================
const S19 = { seq: 0, bound: false, meta: null, role: '', groups: [], code: '', items: [], sel: '', view: null, unlocked: null, mode: 'loading', busy: false };

function enterS19(el) {
  if (!el) return;
  if (!S19.bound) {
    S19.bound = true;
    const reload = $('#s19-reload', el);
    if (reload) reload.addEventListener('click', function () { loadS19(el); });
    const list = $('[data-ov-rows="s19-list"]', el);
    if (list) {
      list.addEventListener('click', function (e) {
        const row = e.target.closest ? e.target.closest('[data-contract]') : null;
        if (!row) return;
        const id = row.getAttribute('data-contract') || '';
        if (!id || id === S19.sel) return;
        S19.sel = id; S19.view = null; S19.unlocked = null;   // 换合同必须清解锁结果，避免 A 的号码挂在 B 上
        renderS19(el);
        loadS19View(el);
      });
    }
    const unlock = $('#s19-unlock', el);
    if (unlock) unlock.addEventListener('click', function () { doUnlockS19(el); });
  }
  loadS19(el);
}

function s19Visible(el, perm, main) {
  const p = $('#s19-branch-perm', el); if (p) p.hidden = !perm;
  const m = $('#s19-main', el); if (m) m.hidden = !main;
}

async function loadS19(el, keepCode) {
  const seq = ++S19.seq;
  showErr($('#s19-err', el), '');
  S19.mode = 'loading';
  renderS19(el);
  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S19.seq) return;
    S19.meta = meta;
    S19.role = String(((meRes || {}).user || {}).role || '');
    S19.groups = groups;

    if (!groups.length) {
      S19.mode = 'nogroup';
      renderS19(el);
      return;
    }
    let code = keepCode || S19.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    if (seq !== S19.seq) return;
    S19.code = code;
    fillGroupPicker($('#s19-group', el), groups, code, function (v) {
      S19.code = v; S19.sel = ''; S19.view = null; S19.unlocked = null;
      loadS19(el, v);
    });

    const items = await loadContractList(code, 'material_contract');
    if (seq !== S19.seq) return;
    S19.items = items;
    if (!items.some(function (c) { return c.id === S19.sel; })) {
      S19.sel = items.length ? items[0].id : '';
      S19.view = null; S19.unlocked = null;
    }
    S19.mode = 'ok';
    renderS19(el);
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + code + ' · ' + items.length + ' 份';
    if (S19.sel) loadS19View(el);
  } catch (e) {
    if (seq !== S19.seq) return;
    if (e && e.status === 401) return;
    S19.mode = 'perm';
    renderS19(el);
    setOv(el, 's19-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
      + '（当前角色 ' + (S19.role || '—') + '）。材料合同的读矩阵对设计 / 监理为「无」，不是本屏没接。');
    const st = $('.status .st-right', el);
    if (st) st.textContent = '无权限 · ' + (S19.role || '');
  }
}

// 只读视图只用来取「当事方姓名」：锁定行要写清是谁的联系方式，不能只写「联系人 1」
async function loadS19View(el) {
  const seq = S19.seq;
  const id = S19.sel;
  if (!id) return;
  try {
    const d = await api('/api/v2/contracts/' + encodeURIComponent(id) + '/readonly');
    if (seq !== S19.seq || id !== S19.sel) return;
    S19.view = d || null;
  } catch (e) {
    if (seq !== S19.seq) return;
    if (e && e.status === 401) return;
    S19.view = null;
    showErr($('#s19-err', el), '当事方姓名读取失败：' + ((e && e.message) || errText(e)) + '（不影响解锁操作）');
  }
  renderS19(el);
}

function renderS19(el) {
  if (S19.mode === 'loading') {
    s19Visible(el, false, true);
    fillOv(el, ['s19-g-name', 's19-role', 's19-list-head'], '加载中…');
    const rows = $('[data-ov-rows="s19-list"]', el); if (rows) rows.innerHTML = emptyRow('加载中…');
    const det = $('#s19-detail', el); if (det) det.hidden = true;
    setOv(el, 's19-hint', '正在读取材料合同…');
    return;
  }
  if (S19.mode === 'perm') { s19Visible(el, true, false); return; }
  if (S19.mode === 'nogroup') {
    s19Visible(el, false, false);
    setOv(el, 's19-hint', '空态：当前账号没有可见项目组，无材料合同可解锁。');
    return;
  }
  s19Visible(el, false, true);

  const g = S19.groups.filter(function (x) { return x.code === S19.code; })[0] || {};
  setOv(el, 's19-g-name', g.name || S19.code || '未命名项目组');
  const gTag = $('[data-ov="s19-g-tag"]', el);
  if (gTag) gTag.innerHTML = '<span class="tag ' + (String(g.status) === 'ACTIVE' ? 'blue' : 'line') + '">'
    + esc(g.statusLabel || g.status || '—') + '</span>';
  setOv(el, 's19-role', metaRoleLabel(S19.meta, S19.role) + ' · 二级解锁需「合同已生效」');
  setOv(el, 's19-list-head', S19.items.length + ' 份');

  const rows = $('[data-ov-rows="s19-list"]', el);
  if (rows) {
    rows.innerHTML = S19.items.length
      ? S19.items.map(function (c) {
        return ctrRow(c, c.id === S19.sel ? '<span class="tag blue">当前</span>' : '');
      }).join('')
      : ctrListEmpty(S19.meta, 'material_contract');
  }

  const c = ctrSelected(S19.items, S19.sel);
  const det = $('#s19-detail', el);
  if (det) det.hidden = !c;
  if (!c) {
    setOv(el, 's19-hint', '空态：本组还没有材料合同。合同为 0 条时二级联系信息同样无内容可解锁，'
      + '需先在屏 13 完成报价议价并转合同。');
    return;
  }

  const v = (S19.view && S19.view.contract) ? S19.view.contract : null;
  const signed = c.status === 'SIGNED';
  const parties = (v && Array.isArray(v.partyNames)) ? v.partyNames.filter(Boolean) : [];
  const contacts = (S19.unlocked && Array.isArray(S19.unlocked.contacts)) ? S19.unlocked.contacts : [];

  setOv(el, 's19-c-title', c.title || '未命名合同');
  setOv(el, 's19-c-amount', (c.amount === null || c.amount === undefined) ? '未填金额' : fmtMoney(c.amount, true));
  setOv(el, 's19-c-signed', signed ? fmtLocalDT(c.signedAt || (v && v.signedAt)) : '尚未签署生效');
  setOv(el, 's19-c-parties', parties.length ? parties.join(' · ') : '后端未返回当事方姓名（该合同 partyUserIds 为空）');
  const cTag = $('[data-ov="s19-c-status"]', el);
  if (cTag) cTag.innerHTML = ctrStatusTag(c);

  setOv(el, 's19-lv1', '标题 / 类型 / 状态 / 当事方姓名：恒公开（有读权限即可见，无需解锁）');
  const lvTag = $('[data-ov="s19-lv-tag"]', el);
  if (lvTag) lvTag.innerHTML = contacts.length
    ? '<span class="tag green">二级已解锁</span>'
    : '<span class="tag amber">二级锁定</span>';

  const cRows = $('[data-ov-rows="s19-contacts"]', el);
  if (cRows) {
    if (contacts.length) {
      cRows.innerHTML = contacts.map(function (p) {
        return '<div class="sk-row doc-row" data-unlocked="1">'
          + '<span class="rk"><b>' + esc(p.name || '—') + '</b><em>'
          + esc(metaRoleLabel(S19.meta, p.role) + ' · 二级联系方式') + '</em></span>'
          + '<span class="rv"><span class="phone-mask" data-phone="' + esc(p.phoneMasked || '') + '">'
          + esc(p.phoneMasked || '—') + '</span><span class="tag green">已解锁</span></span></div>';
      }).join('');
    } else if (parties.length) {
      // 锁定态：写明「是谁的」+「为什么看不见」+「什么时候能看见」，不留空白
      cRows.innerHTML = parties.map(function (n) {
        return '<div class="sk-row doc-row locked" data-lock="1">'
          + '<span class="rk"><b>' + esc(n) + '</b><em>二级 · 联系方式（手机号）</em></span>'
          + '<span class="rv"><span class="tag amber">合约生效后可见</span></span></div>';
      }).join('');
    } else {
      cRows.innerHTML = '<div class="sk-row locked" data-lock="1"><span class="rk"><b>二级 · 当事方联系方式</b><em>'
        + (signed ? '合同已生效，点击下方「解锁」后展示脱敏手机号' : '合同尚未签署生效，内容不下发')
        + '</em></span><span class="rv"><span class="tag amber">合约生效后可见</span></span></div>';
    }
  }

  setOv(el, 's19-lv3', '三级（仅业主按次解锁）：本期后端只接受 level=2（其它值 400 INVALID_LEVEL），'
    + '无解锁令牌 / TTL / 按次审计字段 —— 本屏不投放三级按钮，也不伪造令牌有效期。');

  const btn = $('#s19-unlock', el);
  const can = signed && !S19.busy && contacts.length === 0;
  if (btn) {
    btn.disabled = !can;
    btn.className = 'btn' + (can ? '' : ' disabled');
    btn.textContent = contacts.length ? '已解锁（本次会话）' : (signed ? '解锁二级联系方式' : '合约生效后可解锁');
  }
  setOv(el, 's19-unlock-note', signed
    ? (contacts.length
      ? '已解锁 ' + contacts.length + ' 位当事方联系方式；后端写 CONTRACT_UNLOCK 审计（幂等，重复解锁不重复写）。'
      : '合同已生效：点击解锁 → POST /api/v2/contracts/{id}/unlock { level: 2 }，手机号由后端脱敏下发。')
    : '锁定态说明：合同状态为「' + contractState(c.status).t + '」，二级联系方式按规则不可见'
      + '（后端未签时返回 409 CONTRACT_NOT_EFFECTIVE）。本屏此时不发起解锁请求，签署完成后按钮自动放开。');

  const cnt = ctrCounts(S19.items);
  setOv(el, 's19-hint', cnt.total
    ? '本组 ' + cnt.total + ' 份材料合同（已生效 ' + cnt.signed + ' / 未生效 ' + cnt.pending + '）。'
      + '只有已生效合同能解锁二级联系方式；手机号全程脱敏。'
    : '空态：本组还没有材料合同。需先在屏 13 完成报价议价并转合同，签署生效后才谈得上解锁二级联系信息。');
}

async function doUnlockS19(el) {
  const c = ctrSelected(S19.items, S19.sel);
  if (!c || S19.busy) return;
  // 按钮已按 SIGNED 置灰；这里再守一道，绝不主动制造 409
  if (c.status !== 'SIGNED') return;
  const errBox = $('#s19-err', el);
  const btn = $('#s19-unlock', el);
  S19.busy = true;
  busyBtn(btn, true, '解锁中…');
  showErr(errBox, '');
  try {
    const r = await api('/api/v2/contracts/' + encodeURIComponent(c.id) + '/unlock', { method: 'POST', body: { level: 2 } });
    S19.unlocked = r || null;
    S19.busy = false;
    renderS19(el);
    const n = (r && Array.isArray(r.contacts)) ? r.contacts.length : 0;
    toast(n ? '已解锁 ' + n + ' 位当事方脱敏手机号' : '已解锁（该合同无当事方联系方式可下发）');
  } catch (e) {
    S19.busy = false;
    if (e && e.status === 401) return;
    showErr(errBox, '解锁失败：' + ((e && e.message) || errText(e))
      + (e && e.code ? '（' + e.status + ' ' + e.code + '）' : ''));
    S19.busy = false;
    renderS19(el);
  }
}

// ============================================================
// 屏 35 / 38 · AI 拟稿与逐方签署（POST /api/flow/contracts + /api/v2/contracts/{id}/signature）
// ------------------------------------------------------------
// 两屏共用同一份实现，只差 type —— 不再复制第二份（本项目已因「同一口径两处实现」多次吃亏）。
// ============================================================
function makeCtrSignState(no, type) {
  return {
    no: no, p: 's' + no, type: type, seq: 0, bound: false,
    meta: null, role: '', groups: [], code: '', items: [], sel: '',
    seats: [], required: {}, archiveIds: {}, mode: 'loading', busy: false,
  };
}

const S35 = makeCtrSignState('35', 'material_contract');
const S38 = makeCtrSignState('38', 'labor_agreement');

function sId(st, name) { return '#' + st.p + '-' + name; }

function enterCtrSign(el, st) {
  if (!el) return;
  if (!st.bound) {
    st.bound = true;
    const reload = $(sId(st, 'reload'), el);
    if (reload) reload.addEventListener('click', function () { loadCtrSign(el, st); });
    const list = $('[data-ov-rows="' + st.p + '-list"]', el);
    if (list) {
      list.addEventListener('click', function (e) {
        const row = e.target.closest ? e.target.closest('[data-contract]') : null;
        if (!row) return;
        st.sel = row.getAttribute('data-contract') || '';
        renderCtrSign(el, st);
      });
    }
    const signs = $('[data-ov-rows="' + st.p + '-signs"]', el);
    if (signs) {
      signs.addEventListener('click', function (e) {
        const b = e.target.closest ? e.target.closest('[data-sign-role]') : null;
        if (!b) return;
        doSignature(el, st, b.getAttribute('data-sign-role'));
      });
    }
    const create = $(sId(st, 'create'), el);
    if (create) create.addEventListener('click', function () { createCtrContract(el, st); });
  }
  loadCtrSign(el, st);
}

async function loadCtrSign(el, st, keepCode) {
  const seq = ++st.seq;
  showErr($(sId(st, 'err'), el), '');
  st.mode = 'loading';
  renderCtrSign(el, st);
  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== st.seq) return;
    st.meta = meta;
    st.role = String(((meRes || {}).user || {}).role || '');
    st.groups = groups;

    if (!groups.length) {
      st.mode = 'nogroup';
      renderCtrSign(el, st);
      return;
    }
    let code = keepCode || st.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    if (seq !== st.seq) return;
    st.code = code;
    fillGroupPicker($(sId(st, 'group'), el), groups, code, function (v) {
      st.code = v; st.sel = ''; st.required = {}; st.archiveIds = {};
      loadCtrSign(el, st, v);
    });

    const items = await loadContractList(code, st.type);
    if (seq !== st.seq) return;
    st.items = items;
    if (!items.some(function (c) { return c.id === st.sel; })) st.sel = items.length ? items[0].id : '';

    // 当事方候选人 = 组席位（OWNER / SUPPLIER / CONTRACTOR）；建单时写入 partyUserIds。
    // 没有当事方名单 → 屏 19 解不出联系人、屏 36/39 当事方为空，所以建单卡把这一步显式摆出来。
    try {
      const mb = await api('/api/v2/groups/' + encodeURIComponent(code) + '/members');
      if (seq !== st.seq) return;
      st.seats = (mb && Array.isArray(mb.seats)) ? mb.seats.filter(function (s) { return s && s.userId; }) : [];
    } catch (e2) {
      if (seq !== st.seq) return;
      st.seats = [];   // 席位读不到不影响建单，只是默认不勾人
    }

    st.mode = 'ok';
    renderCtrSign(el, st);
    const stat = $('.status .st-right', el);
    if (stat) stat.textContent = '实时 · ' + code + ' · ' + items.length + ' 份';
  } catch (e) {
    if (seq !== st.seq) return;
    if (e && e.status === 401) return;
    st.mode = 'perm';
    renderCtrSign(el, st);
    setOv(el, st.p + '-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
      + '（当前角色 ' + (st.role || '—') + '）');
    const stat = $('.status .st-right', el);
    if (stat) stat.textContent = '无权限 · ' + (st.role || '');
  }
}

function signBlockReason(st, c, role, canWrite, writers) {
  if (c.status === 'SIGNED') return '合同已生效，不可再登记（后端 409 CONTRACT_ALREADY_SIGNED）';
  if (!canWrite) {
    return '当前角色（' + metaRoleLabel(st.meta, st.role) + '）无 ' + ctrTypeLabel(st.meta, st.type)
      + ' 写权限：归口 ' + writers + '，点了必定 403，故置灰';
  }
  if (st.role !== 'ADMIN' && st.role !== role) {
    return '席位一致性：本账号为 ' + metaRoleLabel(st.meta, st.role) + '，只能登记本席位签署（后端会校验 signerRole）';
  }
  return '';
}

function renderCtrSign(el, st) {
  const perm = $(sId(st, 'branch-perm'), el);
  const main = $(sId(st, 'main'), el);
  const set = function (p, m) { if (perm) perm.hidden = !p; if (main) main.hidden = !m; };

  if (st.mode === 'loading') {
    set(false, true);
    fillOv(el, [st.p + '-g-name', st.p + '-role', st.p + '-list-head', st.p + '-create-note', st.p + '-sign-head', st.p + '-hint', st.p + '-draft-note'], '加载中…');
    [st.p + '-k-total', st.p + '-k-pending', st.p + '-k-signed'].forEach(function (k) { paint(el, k, '…', true); });
    const rows = $('[data-ov-rows="' + st.p + '-list"]', el); if (rows) rows.innerHTML = emptyRow('加载中…');
    const signRows = $('[data-ov-rows="' + st.p + '-signs"]', el); if (signRows) signRows.innerHTML = emptyRow('加载中…');
    const partyRows = $('[data-ov-rows="' + st.p + '-parties"]', el); if (partyRows) partyRows.innerHTML = emptyRow('加载中…');
    const panel = $(sId(st, 'sign-card'), el); if (panel) panel.hidden = true;
    const active = $(sId(st, 'active'), el); if (active) active.hidden = true;
    return;
  }
  if (st.mode === 'perm') { set(true, false); return; }
  if (st.mode === 'nogroup') {
    set(false, false);
    setOv(el, st.p + '-hint', '空态：当前账号没有可见项目组，无合同上下文。');
    return;
  }
  set(false, true);

  const typeLabel = ctrTypeLabel(st.meta, st.type);
  const g = st.groups.filter(function (x) { return x.code === st.code; })[0] || {};
  const canWrite = roleCanWriteType(st.meta, st.role, st.type);
  const writers = writeRolesOf(st.meta, st.type).map(function (r) { return metaRoleLabel(st.meta, r); }).join(' / ') || '（后端未配置）';

  setOv(el, st.p + '-g-name', g.name || st.code || '未命名项目组');
  const gTag = $('[data-ov="' + st.p + '-g-tag"]', el);
  if (gTag) gTag.innerHTML = '<span class="tag ' + (String(g.status) === 'ACTIVE' ? 'blue' : 'line') + '">'
    + esc(g.statusLabel || g.status || '—') + '</span>';
  setOv(el, st.p + '-role', metaRoleLabel(st.meta, st.role) + ' · ' + (canWrite ? '可建单 / 可登记签署' : '只读（无写权限）'));

  const cnt = ctrCounts(st.items);
  paint(el, st.p + '-k-total', String(cnt.total));
  paint(el, st.p + '-k-pending', String(cnt.pending));
  paint(el, st.p + '-k-signed', String(cnt.signed));
  setOv(el, st.p + '-list-head', cnt.total + ' 份');

  const rows = $('[data-ov-rows="' + st.p + '-list"]', el);
  if (rows) {
    rows.innerHTML = st.items.length
      ? st.items.map(function (c) {
        const sigN = ctrSignatures(c).length;
        const reqN = ctrRequiredRoles(c).length;
        return ctrRow(c, '<span class="tag ' + (c.status === 'SIGNED' ? 'green' : 'line') + '">'
          + sigN + '/' + reqN + '</span>' + (c.id === st.sel ? '<span class="tag blue">当前</span>' : ''));
      }).join('')
      : ctrListEmpty(st.meta, st.type);
  }

  // ---- 建单卡：按写矩阵开关，不按角色硬编码 ----
  const createTag = $('[data-ov="' + st.p + '-create-tag"]', el);
  if (createTag) createTag.innerHTML = '<span class="tag ' + (canWrite ? 'green' : 'line') + '">' + (canWrite ? '可写' : '只读') + '</span>';
  const btn = $(sId(st, 'create'), el);
  if (btn) { btn.disabled = !canWrite; btn.className = 'btn' + (canWrite ? '' : ' disabled'); }
  [st.p + '-title', st.p + '-amount'].forEach(function (k) {
    const inp = $('#' + k, el);
    if (inp) inp.disabled = !canWrite;
  });
  setOv(el, st.p + '-create-note', canWrite
    ? '写归口 ' + writers + '。建单后 status=DRAFT（≠ 已生效），必须走逐方 signature 到齐才 SIGNED。'
    : '当前角色「' + metaRoleLabel(st.meta, st.role) + '」无 ' + typeLabel + ' 写权限：'
      + 'POST /api/flow/contracts 由 archiveWriteRoles 归口 ' + writers + ' 创建，AI 资料员实测 403。'
      + '（口径更正：合同由「管理员 / 业主 / 供应商（劳务为施工方）」创建；设计 / 监理对该类型写矩阵为空。本屏按后端矩阵置灰，不制造点了才 403 的按钮。）');

  // ---- 当事方勾选 ----
  const wantRoles = ctrRequiredDefault({ type: st.type });
  const cands = st.seats.filter(function (s) { return wantRoles.indexOf(String(s.role)) >= 0; });
  const defaults = [];
  wantRoles.forEach(function (r) {
    const first = cands.filter(function (s) { return String(s.role) === r; })[0];
    if (first) defaults.push(String(first.userId));
  });
  const partyRows = $('[data-ov-rows="' + st.p + '-parties"]', el);
  if (partyRows) {
    partyRows.innerHTML = cands.length
      ? cands.map(function (s) {
        const on = defaults.indexOf(String(s.userId)) >= 0;
        return '<label class="sk-check"><input type="checkbox" data-party value="' + esc(s.userId) + '"'
          + (on ? ' checked' : '') + (canWrite ? '' : ' disabled') + ' />'
          + '<span class="nm">' + esc(s.name || s.userId) + '</span>'
          + '<span class="rv">' + esc(metaRoleLabel(st.meta, s.role)) + '</span></label>';
      }).join('')
      : emptyRow('组席位未返回当事方候选人（不影响建单，但屏 19 将没有可解锁的联系人）');
  }

  // ---- 逐方签署 ----
  const c = ctrSelected(st.items, st.sel);
  const panel = $(sId(st, 'sign-card'), el);
  if (panel) panel.hidden = !c;
  if (!c) {
    setOv(el, st.p + '-hint', cnt.total
      ? '已选中 0 份：请点上面列表中的合同查看签署进度。'
      : '空态：本组还没有' + typeLabel + '。' + (CTR_META[st.type] ? CTR_META[st.type].where : '') + '。');
    return;
  }

  const signedRoles = ctrSignedRoles(c);
  const req = (st.required[c.id] && st.required[c.id].length) ? st.required[c.id] : ctrRequiredRoles(c);
  const allSigned = c.status === 'SIGNED' || req.every(function (r) { return signedRoles.indexOf(r) >= 0; });
  setOv(el, st.p + '-sign-head', (c.title || '未命名合同') + ' · ' + typeLabel);

  const signRows = $('[data-ov-rows="' + st.p + '-signs"]', el);
  if (signRows) {
    signRows.innerHTML = req.map(function (role) {
      const roleLabel = metaRoleLabel(st.meta, role);
      const sig = ctrSignatures(c).filter(function (s) { return String(s.signerRole) === role; })[0];
      if (sig) {
        const bits = ['已签 · ' + fmtLocalDT(sig.signedAt)];
        if (sig.signerName) bits.push(sig.signerName);
        if (sig.signatureFileId) bits.push('签名文件 ' + sig.signatureFileId);
        return '<div class="sk-row doc-row" data-signed-role="' + esc(role) + '">'
          + '<span class="rk"><b>' + esc(roleLabel) + '</b><em>' + esc(bits.join(' · ')) + '</em></span>'
          + '<span class="rv"><span class="tag green">已签</span></span></div>';
      }
      const reason = signBlockReason(st, c, role, canWrite, writers);
      return '<div class="sk-row doc-row" data-pending-role="' + esc(role) + '">'
        + '<span class="rk"><b>' + esc(roleLabel) + '</b><em>待签 · 幂等键 signerRole=' + esc(role) + '</em></span>'
        + '<span class="rv"><button type="button" class="btn xs ghost" data-sign-role="' + esc(role) + '"'
        + (reason ? ' disabled title="' + esc(reason) + '"' : '') + '>登记签署</button></span></div>';
    }).join('');
  }

  const active = $(sId(st, 'active'), el);
  if (active) {
    active.hidden = !allSigned;
    if (allSigned) {
      const arc = st.archiveIds[c.id];
      active.innerHTML = '<span class="bico">生效</span><span class="grow"><b>合同已生效：应签方（'
        + esc(req.map(function (r) { return metaRoleLabel(st.meta, r); }).join(' / ')) + '）全部登记完成</b>'
        + '（status=SIGNED · ' + esc(fmtLocalDT(c.signedAt)) + (arc ? ' · 同步写入档案 ' + esc(arc) : '') + '）</span>';
    }
  }

  const pendingRoles = req.filter(function (r) { return signedRoles.indexOf(r) < 0; });
  setOv(el, st.p + '-sign-note', allSigned
    ? '应签方到齐后后端已置 SIGNED，并按 sign 的同一段副作用写 1 条 9 类档案（一份合同一条档案，不是每方一条）。'
    : '逐方登记：每方一个按钮 → POST /api/v2/contracts/{id}/signature { signerRole }；'
      + '同角色重复提交返回 409 SIGNATURE_DUPLICATED，到齐才置 SIGNED。待签：'
      + pendingRoles.map(function (r) { return metaRoleLabel(st.meta, r); }).join(' / ')
      + (canWrite ? '' : '。本账号无写权限，签署按钮全部置灰。'));

  setOv(el, st.p + '-draft-note', '本屏只做「要素登记 + 逐方签署登记」：AI 拟稿正文 / 版本、CA 时间戳、'
    + '电子签章 PDF、SHA-256 文件密钥后端均无字段与端点，故不投放「AI 拟稿」按钮，避免做出点了没结果的假动作。'
    + '建单失败 / 签署失败一律透传后端 message（含 errCode 与 HTTP 状态）。');

  setOv(el, st.p + '-hint', cnt.total
    ? '本组 ' + cnt.total + ' 份' + typeLabel + '：待签 ' + cnt.pending + ' / 已生效 ' + cnt.signed
      + '。签署按「席位角色」计（同一角色重复登记被 409 挡住）。'
    : '空态：本组还没有' + typeLabel + '。' + (CTR_META[st.type] ? CTR_META[st.type].where : '') + '。');
}

async function createCtrContract(el, st) {
  if (st.busy) return;
  const errBox = $(sId(st, 'err'), el);
  const btn = $(sId(st, 'create'), el);
  const title = String(($(sId(st, 'title'), el) || {}).value || '').trim();
  const amountRaw = String(($(sId(st, 'amount'), el) || {}).value || '').trim();
  if (!title) { showErr(errBox, '请填写合同名称（后端必填 title）'); return; }
  if (amountRaw && !/^\d+(\.\d{1,2})?$/.test(amountRaw)) { showErr(errBox, '金额只能是数字（可带两位小数），或留空'); return; }
  const parties = Array.prototype.slice.call(el.querySelectorAll('[data-party]'))
    .filter(function (i) { return i.checked; })
    .map(function (i) { return i.value; });

  st.busy = true;
  busyBtn(btn, true, '建单中…');
  showErr(errBox, '');
  try {
    const body = { projectId: st.code, type: st.type, title: title, partyUserIds: parties };
    if (amountRaw) body.amount = Number(amountRaw);
    const r = await api('/api/flow/contracts', { method: 'POST', body: body });
    const cid = r && r.contract ? r.contract.id : '';
    st.busy = false;
    busyBtn(btn, false);
    const t = $(sId(st, 'title'), el); if (t) t.value = '';
    const a = $(sId(st, 'amount'), el); if (a) a.value = '';
    toast('已建单 ' + (cid || '') + '（DRAFT，待逐方签署）');
    st.sel = cid || st.sel;
    await loadCtrSign(el, st, st.code);
  } catch (e) {
    st.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, '建单失败：' + ((e && e.message) || errText(e))
      + (e && e.code ? '（' + e.status + ' ' + e.code + '）' : ''));
  }
}

async function doSignature(el, st, role) {
  const c = ctrSelected(st.items, st.sel);
  if (!c || !role || st.busy) return;
  const errBox = $(sId(st, 'err'), el);
  const btn = $('[data-sign-role="' + role + '"]', el);
  st.busy = true;
  busyBtn(btn, true, '登记中…');
  showErr(errBox, '');
  try {
    const r = await api('/api/v2/contracts/' + encodeURIComponent(c.id) + '/signature', {
      method: 'POST',
      body: { signerRole: role },
    });
    st.busy = false;
    if (r && Array.isArray(r.requiredSignRoles)) st.required[c.id] = r.requiredSignRoles.map(String);
    if (r && r.archiveId) st.archiveIds[c.id] = r.archiveId;
    toast(r && r.allSigned ? '应签方到齐，合同已生效' : '已登记 ' + metaRoleLabel(st.meta, role) + ' 席位签署');
    await loadCtrSign(el, st, st.code);   // 回读服务端状态，不在本地改 status
  } catch (e) {
    st.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, '签署登记失败：' + ((e && e.message) || errText(e))
      + (e && e.code ? '（' + e.status + ' ' + e.code + '）' : ''));
  }
}

// ============================================================
// 屏 36 / 39 · 合同档案只读（GET /api/v2/contracts/{id}/readonly）
// ------------------------------------------------------------
// 三条不可越线：
//   ① files[].downloadable 恒 false → 不画下载按钮、不调 /api/files/{id}
//   ② 后端原文 notice 必须显式展示（约束要让用户看见，而不是默默少一个按钮）
//   ③ canSign 恒 false → 本屏不放签署入口
// ============================================================
function makeCtrReadState(no, type) {
  return {
    no: no, p: 's' + no, type: type, seq: 0, bound: false,
    meta: null, role: '', groups: [], code: '', items: [], sel: '', view: null, mode: 'loading',
  };
}

const S36 = makeCtrReadState('36', 'material_contract');
const S39 = makeCtrReadState('39', 'labor_agreement');

function enterCtrRead(el, st) {
  if (!el) return;
  if (!st.bound) {
    st.bound = true;
    const reload = $(sId(st, 'reload'), el);
    if (reload) reload.addEventListener('click', function () { loadCtrRead(el, st); });
    const list = $('[data-ov-rows="' + st.p + '-list"]', el);
    if (list) {
      list.addEventListener('click', function (e) {
        const row = e.target.closest ? e.target.closest('[data-contract]') : null;
        if (!row) return;
        const id = row.getAttribute('data-contract') || '';
        if (!id || id === st.sel) return;
        st.sel = id; st.view = null;
        renderCtrRead(el, st);
        loadCtrReadView(el, st);
      });
    }
  }
  loadCtrRead(el, st);
}

async function loadCtrRead(el, st, keepCode) {
  const seq = ++st.seq;
  showErr($(sId(st, 'err'), el), '');
  st.mode = 'loading';
  renderCtrRead(el, st);
  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== st.seq) return;
    st.meta = meta;
    st.role = String(((meRes || {}).user || {}).role || '');
    st.groups = groups;

    if (!groups.length) {
      st.mode = 'nogroup';
      renderCtrRead(el, st);
      return;
    }
    let code = keepCode || st.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    if (seq !== st.seq) return;
    st.code = code;
    fillGroupPicker($(sId(st, 'group'), el), groups, code, function (v) {
      st.code = v; st.sel = ''; st.view = null;
      loadCtrRead(el, st, v);
    });

    const items = await loadContractList(code, st.type);
    if (seq !== st.seq) return;
    st.items = items;
    if (!items.some(function (c) { return c.id === st.sel; })) st.sel = items.length ? items[0].id : '';
    st.mode = 'ok';
    renderCtrRead(el, st);
    const stat = $('.status .st-right', el);
    if (stat) stat.textContent = '实时 · ' + code + ' · ' + items.length + ' 份';
    if (st.sel) loadCtrReadView(el, st);
  } catch (e) {
    if (seq !== st.seq) return;
    if (e && e.status === 401) return;
    st.mode = 'perm';
    renderCtrRead(el, st);
    const why = e && e.code === 'PERMISSION_DENIED'
      ? '（54 格读矩阵判定为「无」：设计与监理对材料合同 / 劳务协议均不可读）'
      : '';
    setOv(el, st.p + '-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
      + why + '（当前角色 ' + (st.role || '—') + '）');
    const stat = $('.status .st-right', el);
    if (stat) stat.textContent = '无权限 · ' + (st.role || '');
  }
}

async function loadCtrReadView(el, st) {
  const seq = st.seq;
  const id = st.sel;
  if (!id) return;
  try {
    // ⚠️ 只读视图是 GET；POST 会被后端显式 405（48 屏 data-api 标的 POST 是笔误）
    const d = await api('/api/v2/contracts/' + encodeURIComponent(id) + '/readonly', { method: 'GET' });
    if (seq !== st.seq || id !== st.sel) return;
    st.view = d || null;
  } catch (e) {
    if (seq !== st.seq) return;
    if (e && e.status === 401) return;
    if (e && e.status === 403) {
      st.mode = 'perm';
      renderCtrRead(el, st);
      setOv(el, st.p + '-perm-text', '只读视图被拒：' + ((e && e.message) || errText(e)) + '（当前角色 ' + (st.role || '—') + '）');
      return;
    }
    st.view = null;
    showErr($(sId(st, 'err'), el), '只读视图读取失败：' + ((e && e.message) || errText(e))
      + (e && e.code ? '（' + e.status + ' ' + e.code + '）' : ''));
  }
  renderCtrRead(el, st);
}

function renderCtrRead(el, st) {
  const perm = $(sId(st, 'branch-perm'), el);
  const main = $(sId(st, 'main'), el);
  const set = function (p, m) { if (perm) perm.hidden = !p; if (main) main.hidden = !m; };
  const typeLabel = ctrTypeLabel(st.meta, st.type);

  if (st.mode === 'loading') {
    set(false, true);
    fillOv(el, [st.p + '-g-name', st.p + '-role', st.p + '-list-head', st.p + '-files-head', st.p + '-hint'], '加载中…');
    const rows = $('[data-ov-rows="' + st.p + '-list"]', el); if (rows) rows.innerHTML = emptyRow('加载中…');
    const files = $('[data-ov-rows="' + st.p + '-files"]', el); if (files) files.innerHTML = emptyRow('加载中…');
    const det = $(sId(st, 'detail'), el); if (det) det.hidden = true;
    return;
  }
  if (st.mode === 'perm') { set(true, false); return; }
  if (st.mode === 'nogroup') {
    set(false, false);
    setOv(el, st.p + '-hint', '空态：当前账号没有可见项目组，无档案可打开。');
    return;
  }
  set(false, true);

  const g = st.groups.filter(function (x) { return x.code === st.code; })[0] || {};
  setOv(el, st.p + '-g-name', g.name || st.code || '未命名项目组');
  const gTag = $('[data-ov="' + st.p + '-g-tag"]', el);
  if (gTag) gTag.innerHTML = '<span class="tag ' + (String(g.status) === 'ACTIVE' ? 'blue' : 'line') + '">'
    + esc(g.statusLabel || g.status || '—') + '</span>';
  setOv(el, st.p + '-role', metaRoleLabel(st.meta, st.role) + ' · 只读（无写权限）');
  setOv(el, st.p + '-list-head', st.items.length + ' 份');

  const rows = $('[data-ov-rows="' + st.p + '-list"]', el);
  if (rows) {
    rows.innerHTML = st.items.length
      ? st.items.map(function (c) {
        return ctrRow(c, c.id === st.sel ? '<span class="tag blue">当前</span>' : '');
      }).join('')
      : ctrListEmpty(st.meta, st.type);
  }

  const c = ctrSelected(st.items, st.sel) || {};
  const v = st.view || {};
  const det = $(sId(st, 'detail'), el);
  if (det) det.hidden = !(v.contract || c.id);
  if (!c.id) {
    setOv(el, st.p + '-hint', '空态：本组还没有' + typeLabel + '。'
      + (CTR_META[st.type] ? CTR_META[st.type].where : '') + '；合同为 0 条时没有可只读打开的档案。');
    return;
  }

  const vc = v.contract || c;
  const files = Array.isArray(v.files) ? v.files : [];
  const readyFiles = files.filter(function (f) { return f.viewable !== false; });
  const downloadable = files.filter(function (f) { return f.downloadable === true; });
  const notice = v.readonlyNotice || '只读档案：禁止下载、转发、截图';

  setOv(el, st.p + '-notice', notice);
  setOv(el, st.p + '-c-type', vc.typeLabel || typeLabel);
  setOv(el, st.p + '-c-title', vc.title || c.title || '未命名合同');
  setOv(el, st.p + '-c-amount', (vc.amount === null || vc.amount === undefined) ? '未填金额' : fmtMoney(vc.amount, true));
  setOv(el, st.p + '-c-signed', vc.status === 'SIGNED' ? fmtLocalDT(vc.signedAt) : '尚未签署生效');
  setOv(el, st.p + '-c-parties', (Array.isArray(vc.partyNames) && vc.partyNames.length)
    ? vc.partyNames.join(' · ')
    : '后端未返回当事方姓名（该合同 partyUserIds 为空）');
  setOv(el, st.p + '-c-creator', (vc.createdBy || '—') + ' · ' + fmtLocalDT(vc.createdAt));
  const cTag = $('[data-ov="' + st.p + '-c-status"]', el);
  if (cTag) cTag.innerHTML = ctrStatusTag(vc);

  setOv(el, st.p + '-files-head', files.length + ' 个文件 · 可下载 ' + downloadable.length);
  const fileBox = $('[data-ov-rows="' + st.p + '-files"]', el);
  if (fileBox) {
    fileBox.innerHTML = readyFiles.length
      ? readyFiles.map(function (f) {
        const size = Number(f.size) || 0;
        const kb = size ? (size >= 1024 * 1024 ? (size / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(size / 1024)) + ' KB') : '大小未知';
        // 刻意不生成 <button>/<a>：files[].downloadable 恒 false，界面上就不该存在下载入口
        return '<div class="sk-row doc-row" data-file="' + esc(f.id) + '">'
          + '<span class="rk"><b>' + esc(f.fileName || '未命名文件') + '</b><em>'
          + esc((f.mime || '未知类型') + ' · ' + kb) + '</em></span>'
          + '<span class="rv"><span class="tag line">只读 · 不可下载</span></span></div>';
      }).join('')
      : '<div class="sk-row"><span class="rk">该合同暂无附件</span><span class="rv"><span class="ph-load">fileIds 为空</span></span></div>';
  }

  setOv(el, st.p + '-limit-read', '允许（只读视图已通过读权限校验）');
  setOv(el, st.p + '-limit-download', downloadable.length
    ? '后端返回 ' + downloadable.length + ' 个可下载文件（异常，需排查）'
    : '禁止 · ' + files.length + ' 个文件 downloadable 全为 false，前端不提供下载入口');
  setOv(el, st.p + '-limit-share', '禁止 · 平台无转发 / 分享端点（不是本屏藏了按钮）');
  setOv(el, st.p + '-limit-shot', '禁止 · 声明性约束：后端无截屏检测 / 水印端点，本屏不假装有技术拦截');
  setOv(el, st.p + '-can-sign', 'false（只读视图恒不可签；签署入口在屏 ' + (CTR_META[st.type] ? CTR_META[st.type].signScreen : '35') + '）');

  setOv(el, st.p + '-hint', '本组 ' + st.items.length + ' 份' + typeLabel + '。'
    + '后端原文「' + notice + '」已在本屏顶部固定展示；档案文件只给文件名 / 类型 / 大小等元信息，'
    + '不给 diskKey、不给下载通道。');
}

// ============================================================
// 屏 47 · 文档签署与只读权限（AI 资料员）
// ------------------------------------------------------------
// 签署记录只读 signatures[]：走 signature 逐方登记的合同，顶层 signerName 恒为 null。
// 只读权限照实展示：downloadable 全 false 是已实现；水印 / 截屏检测 / 违规冻结后端未建模。
// ============================================================
const S47 = { seq: 0, bound: false, meta: null, role: '', groups: [], code: '', items: [], sel: '', view: null, filter: '', mode: 'loading' };

function enterS47(el) {
  if (!el) return;
  if (!S47.bound) {
    S47.bound = true;
    const reload = $('#s47-reload', el);
    if (reload) reload.addEventListener('click', function () { loadS47(el); });
    const list = $('[data-ov-rows="s47-list"]', el);
    if (list) {
      list.addEventListener('click', function (e) {
        const row = e.target.closest ? e.target.closest('[data-contract]') : null;
        if (!row) return;
        const id = row.getAttribute('data-contract') || '';
        if (!id || id === S47.sel) return;
        S47.sel = id; S47.view = null;
        renderS47(el);
        loadS47View(el);
      });
    }
    const chips = $('[data-ov-rows="s47-type-filter"]', el);
    if (chips) {
      chips.addEventListener('click', function (e) {
        const c = e.target.closest ? e.target.closest('[data-type]') : null;
        if (!c) return;
        S47.filter = c.getAttribute('data-type') || '';
        renderS47(el);
      });
    }
  }
  loadS47(el);
}

async function loadS47(el, keepCode) {
  const seq = ++S47.seq;
  showErr($('#s47-err', el), '');
  S47.mode = 'loading';
  renderS47(el);
  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S47.seq) return;
    S47.meta = meta;
    S47.role = String(((meRes || {}).user || {}).role || '');
    S47.groups = groups;

    if (!groups.length) {
      S47.mode = 'nogroup';
      renderS47(el);
      return;
    }
    let code = keepCode || S47.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    if (seq !== S47.seq) return;
    S47.code = code;
    fillGroupPicker($('#s47-group', el), groups, code, function (v) {
      S47.code = v; S47.sel = ''; S47.view = null;
      loadS47(el, v);
    });

    // 两类合同各自 403 互不影响：一类的读矩阵为「无」时，另一类仍要能看
    const box = await Promise.all([
      fetchAllPaged('/api/flow/contracts', { projectId: code, type: 'material_contract' })
        .then(function (r) { return { type: 'material_contract', items: r.items || [] }; })
        .catch(function (e) { return { type: 'material_contract', items: [], error: e }; }),
      fetchAllPaged('/api/flow/contracts', { projectId: code, type: 'labor_agreement' })
        .then(function (r) { return { type: 'labor_agreement', items: r.items || [] }; })
        .catch(function (e) { return { type: 'labor_agreement', items: [], error: e }; }),
    ]);
    if (seq !== S47.seq) return;
    const errs = box.filter(function (b) { return b.error; });
    if (errs.length === box.length) throw errs[0].error;
    S47.items = box.reduce(function (a, b) { return a.concat(b.items); }, []);
    if (!S47.items.some(function (c) { return c.id === S47.sel; })) {
      S47.sel = S47.items.length ? S47.items[0].id : '';
      S47.view = null;
    }
    S47.mode = 'ok';
    renderS47(el);
    const stat = $('.status .st-right', el);
    if (stat) stat.textContent = '实时 · ' + code + ' · ' + S47.items.length + ' 份';
    if (S47.sel) loadS47View(el);
  } catch (e) {
    if (seq !== S47.seq) return;
    if (e && e.status === 401) return;
    S47.mode = 'perm';
    renderS47(el);
    setOv(el, 's47-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
      + '（当前角色 ' + (S47.role || '—') + '）');
    const stat = $('.status .st-right', el);
    if (stat) stat.textContent = '无权限 · ' + (S47.role || '');
  }
}

async function loadS47View(el) {
  const seq = S47.seq;
  const id = S47.sel;
  if (!id) return;
  try {
    const d = await api('/api/v2/contracts/' + encodeURIComponent(id) + '/readonly', { method: 'GET' });
    if (seq !== S47.seq || id !== S47.sel) return;
    S47.view = d || null;
  } catch (e) {
    if (seq !== S47.seq) return;
    if (e && e.status === 401) return;
    S47.view = null;
    showErr($('#s47-err', el), '只读视图读取失败：' + ((e && e.message) || errText(e))
      + (e && e.code ? '（' + e.status + ' ' + e.code + '）' : ''));
  }
  renderS47(el);
}

function renderS47(el) {
  const perm = $('#s47-branch-perm', el);
  const main = $('#s47-main', el);
  const set = function (p, m) { if (perm) perm.hidden = !p; if (main) main.hidden = !m; };

  if (S47.mode === 'loading') {
    set(false, true);
    fillOv(el, ['s47-g-name', 's47-role', 's47-list-head', 's47-c-title', 's47-c-type', 's47-sig-head',
      's47-req', 's47-sig-note', 's47-ro-files', 's47-ro-notice', 's47-hint'], '加载中…');
    const rows = $('[data-ov-rows="s47-list"]', el); if (rows) rows.innerHTML = emptyRow('加载中…');
    const signs = $('[data-ov-rows="s47-signs"]', el); if (signs) signs.innerHTML = emptyRow('加载中…');
    const det = $('#s47-detail', el); if (det) det.hidden = true;
    return;
  }
  if (S47.mode === 'perm') { set(true, false); return; }
  if (S47.mode === 'nogroup') {
    set(false, false);
    setOv(el, 's47-hint', '空态：当前账号没有可见项目组，无合同可查看。');
    return;
  }
  set(false, true);

  const g = S47.groups.filter(function (x) { return x.code === S47.code; })[0] || {};
  setOv(el, 's47-g-name', g.name || S47.code || '未命名项目组');
  const gTag = $('[data-ov="s47-g-tag"]', el);
  if (gTag) gTag.innerHTML = '<span class="tag ' + (String(g.status) === 'ACTIVE' ? 'blue' : 'line') + '">'
    + esc(g.statusLabel || g.status || '—') + '</span>';
  setOv(el, 's47-role', metaRoleLabel(S47.meta, S47.role) + ' · 可读材料合同 / 劳务协议（写权限不在此屏）');

  const chips = $('[data-ov-rows="s47-type-filter"]', el);
  if (chips) {
    const defs = [
      { k: '', t: '全部', n: S47.items.length },
      { k: 'material_contract', t: '材料合同', n: S47.items.filter(function (c) { return c.type === 'material_contract'; }).length },
      { k: 'labor_agreement', t: '劳务协议', n: S47.items.filter(function (c) { return c.type === 'labor_agreement'; }).length },
    ];
    chips.innerHTML = '<div class="row wrap">' + defs.map(function (d) {
      return '<span class="tag ' + (S47.filter === d.k ? 'blue' : 'line') + '" data-type="' + esc(d.k) + '" role="button" tabindex="0">'
        + esc(d.t + ' ' + d.n) + '</span>';
    }).join('') + '</div>';
  }

  const visible = S47.items.filter(function (c) { return !S47.filter || c.type === S47.filter; });
  setOv(el, 's47-list-head', visible.length + ' / ' + S47.items.length + ' 份');
  const rows = $('[data-ov-rows="s47-list"]', el);
  if (rows) {
    rows.innerHTML = visible.length
      ? visible.map(function (c) {
        const sigN = ctrSignatures(c).length;
        const reqN = ctrRequiredRoles(c).length;
        return ctrRow(c, '<span class="tag line">' + esc(ctrTypeLabel(S47.meta, c.type)) + '</span>'
          + '<span class="tag ' + (c.status === 'SIGNED' ? 'green' : 'line') + '">' + sigN + '/' + reqN + '</span>');
      }).join('')
      : '<div class="sk-row"><span class="rk">本组还没有合同 / 协议</span>'
        + '<span class="rv"><span class="ph-load">需先在屏 13 / 37 完成议价并转合同</span></span></div>';
  }

  const c = ctrSelected(S47.items, S47.sel);
  const det = $('#s47-detail', el);
  if (det) det.hidden = !c;
  if (!c) {
    setOv(el, 's47-hint', S47.items.length
      ? '当前筛选下没有合同，切换上方类型标签查看。'
      : '空态：本组还没有材料合同 / 劳务协议。需先在屏 13（材料）/ 屏 37（劳务）完成议价并转合同，才有签署记录与只读权限可看。');
    return;
  }

  const sigs = ctrSignatures(c);
  const signedRoles = ctrSignedRoles(c);
  const req = ctrRequiredRoles(c);
  setOv(el, 's47-c-title', c.title || '未命名合同');
  setOv(el, 's47-c-type', ctrTypeLabel(S47.meta, c.type) + ' · ' + contractState(c.status).t);
  setOv(el, 's47-req', req.map(function (r) { return metaRoleLabel(S47.meta, r); }).join(' / ')
    + '（已签 ' + req.filter(function (r) { return signedRoles.indexOf(r) >= 0; }).length + '/' + req.length + '）');

  const signBox = $('[data-ov-rows="s47-signs"]', el);
  if (signBox) {
    signBox.innerHTML = sigs.length
      ? sigs.map(function (s) {
        const bits = [fmtLocalDT(s.signedAt)];
        if (s.signatureFileId) bits.push('签名文件 ' + s.signatureFileId);
        bits.push('userId ' + (s.signerUserId || '—'));
        return '<div class="sk-row doc-row" data-sig-role="' + esc(s.signerRole || '') + '">'
          + '<span class="rk"><b>' + esc(metaRoleLabel(S47.meta, s.signerRole)) + ' · '
          + esc(s.signerName || '（未记录姓名）') + '</b><em>' + esc(bits.join(' · ')) + '</em></span>'
          + '<span class="rv"><span class="tag green">已签</span></span></div>';
      }).join('')
      : '<div class="sk-row"><span class="rk">该合同还没有签署记录</span>'
        + '<span class="rv"><span class="ph-load">未走 signature 逐方登记</span></span></div>';
  }
  setOv(el, 's47-sig-head', sigs.length + ' 条');
  setOv(el, 's47-sig-note', '记录取自合同记录的 signatures[]（每方一条：角色 / 姓名 / 时间 / 签名文件）。'
    + '刻意不读合同顶层 signerName —— 走 signature 逐方登记的合同该字段恒为 null（只有整份一次性 sign 才写），'
    + '读它会出现「明明签了却显示未签」的假空态。');

  const v = S47.view || {};
  const files = Array.isArray(v.files) ? v.files : [];
  const downloadable = files.filter(function (f) { return f.downloadable === true; });
  setOv(el, 's47-ro-files', files.length + ' 个文件');
  setOv(el, 's47-ro-read', v.contract ? '允许（只读视图已通过读权限校验）' : '读取只读视图失败，见下方错误条');
  setOv(el, 's47-ro-download', '禁止 · ' + files.length + ' 个文件里 downloadable=true 的有 ' + downloadable.length + ' 个');
  setOv(el, 's47-ro-share', '禁止 · 平台无转发 / 分享端点，只读视图也不返回 diskKey');
  setOv(el, 's47-ro-mark', '未建模 · 后端无水印字段 / 水印渲染端点');
  setOv(el, 's47-ro-shot', '未建模 · 后端无截屏检测或设备级访问日志端点');
  setOv(el, 's47-ro-freeze', '未建模 · 无「二次违规冻结账号」联动端点（停组/停用是另外的端点）');
  setOv(el, 's47-can-sign', v.canSign === true ? 'true（异常：只读视图不应可签）' : 'false（只读视图恒不可签）');
  setOv(el, 's47-ro-notice', v.readonlyNotice
    ? '后端原文：' + v.readonlyNotice
    : '尚未取到只读视图（无附件或接口未返回）。');

  setOv(el, 's47-hint', '本组 ' + S47.items.length + ' 份合同 / 协议，筛选后 ' + visible.length + ' 份。'
    + '签署记录与只读权限分开展示：签署看 signatures[]（逐方），下载看 files[].downloadable（恒 false）。');
}

// ============================================================
// 屏 18 / 25 / 26 / 42 / 45 共用：施工域三子域（progress / materials / changes）
// ------------------------------------------------------------
// 与后端 routeProgressMaterialChange 一一对应的四条共用规则：
//   ① projectId 只传组 code（PG-001）：后端自己归一成存储层的 prj-*，前端不拼旧 id；
//   ② 状态中文一律用后端 statusLabel，前端**不建中英映射表**（存量是中文、写侧是英文，映射只在后端一处）；
//   ③ 空态两分：legacyProjectId 空 = 结构上没绑旧账套（数据不可用）；绑了但列表空 = 真的还没录；
//   ④ 403 走无权限卡；409 透传后端原文（逐格状态机 / 已审批），不翻译成「操作失败」。
// ============================================================

/** 「结构上没有」的标准文案：不要说「暂无数据」，那会让人以为是没录 */
function domLegacyHint(what) {
  return '本项目组未绑定旧工程账套，' + what + '不可用';
}

/** 'YYYY-MM-DD…' → UTC 日序号；不可解析返回 null（缺日期就不参与判定，不按 0 补） */
function domDayNum(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000;
}

/** 今天（本地日期）的日序号：与 planEnd 同为 'YYYY-MM-DD' 口径 */
function domToday() {
  const d = new Date();
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
}

/**
 * 偏差口径（**只用后端四个日期字段，不造偏差分**）：
 *   · 已完成 且 actualEnd > planEnd          → 超期 N 天
 *   · 未完成 且 planEnd 早于今天              → 逾期 N 天未完成
 *   · 其余（含日期缺失）                      → 按计划 / 未到期
 */
function domDeviation(it, today) {
  const pe = domDayNum(it && it.planEnd);
  const ae = domDayNum(it && it.actualEnd);
  const st = String((it && it.status) || '');
  if (st === 'DONE') {
    if (pe !== null && ae !== null && ae > pe) return { late: true, days: ae - pe, text: '超期 ' + (ae - pe) + ' 天' };
    return { late: false, days: 0, text: '按计划' };
  }
  if (pe !== null && today > pe) return { late: true, days: today - pe, text: '逾期 ' + (today - pe) + ' 天未完成' };
  return { late: false, days: 0, text: '未到期' };
}

/** 'MM-DD'（屏上窄，年份省掉；缺失显示「—」） */
function domMd(v) {
  const s = String(v || '');
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(5, 10) : '—';
}

/** 金额：null 显示「—」，**绝不当 0**（后端按 v1 口径把设计/监理的单价、金额裁成 null） */
function domMoney(v) {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  return Number.isFinite(n) ? fmtMoney2(n) : '—';
}

/** 状态标签：颜色按枚举、**文字取后端 statusLabel**；未知枚举原样显示（便于暴露新状态） */
function domStatusTag(it) {
  const s = String((it && it.status) || '');
  const cls = (s === 'DONE' || s === 'ACCEPTED' || s === 'APPROVED') ? 'green'
    : (s === 'REJECTED' ? 'red'
      : (s === 'ORDERED' ? 'amber' : (s === 'DOING' || s === 'DELIVERED' ? 'blue' : 'line')));
  return '<span class="tag ' + cls + '">' + esc((it && it.statusLabel) || s || '—') + '</span>';
}

/** 变更的增减额 / 增减工期展示（0 表示不变，不显示成 +0） */
function domDeltaText(c) {
  const parts = [];
  const amt = Number(c && c.deltaAmount);
  if (Number.isFinite(amt) && amt !== 0) parts.push((amt > 0 ? '+' : '−') + fmtMoney2(Math.abs(amt)).slice(1) + ' 元');
  const days = Number(c && c.deltaDays);
  if (Number.isFinite(days) && days !== 0) parts.push((days > 0 ? '+' : '') + days + ' 天');
  return parts.length ? parts.join(' · ') : '金额/工期不变';
}

/** 角色中文名（取 /api/meta 的 roles[].label；取不到就回显枚举，不编中文） */
async function domRoleLabel(role) {
  const map = await roleLabels().catch(function () { return {}; });
  return (map && map[role]) || role || '—';
}

// ============================================================
// 屏 18 · 施工计划与 AI 偏差（GET /api/progress + GET /api/changes）
// ------------------------------------------------------------
// 业主 / 监理两用：监理可核定（→DONE）或退回（→DOING），业主只读。
// 后端 PUT 的白名单是 施工 / 监理 / ADMIN，业主点了也会 403 —— 所以按钮只给监理，不是「猜权限」，
// 而是把后端白名单前置成 UI，省一次无意义的 403。
// 偏差卡标题写「规则判定」：AI 归因模型不存在，不给置信度、不给建议。
// ============================================================
const S18 = {
  seq: 0, bound: false, code: '', legacy: '', role: '',
  items: [], summary: null, changes: [], chSummary: null, mode: 'load', busy: false,
};

function enterS18(el) {
  if (!el) return;
  if (!S18.bound) {
    S18.bound = true;
    const reload = $('#s18-reload', el);
    if (reload) reload.addEventListener('click', function () { loadS18(el); });
    // 行内动作走事件委托：列表每次重渲染都会换掉按钮节点，逐个绑定必漏
    const box = $('[data-ov-rows="s18-nodes"]', el);
    if (box) {
      box.addEventListener('click', function (e) {
        const b = e.target && e.target.closest ? e.target.closest('[data-pact]') : null;
        if (!b) return;
        const id = b.getAttribute('data-pid');
        const act = b.getAttribute('data-pact');
        if (act === 'done') putS18(el, id, { status: 'DONE' }, '核定完成');
        else if (act === 'back') putS18(el, id, { status: 'DOING' }, '退回进行中');
      });
    }
  }
  loadS18(el);
}

function s18SetVisible(el, perm, main) {
  const p = $('#s18-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s18-main', el);
  if (m) m.hidden = !main;
}

function s18Loading(el) {
  s18SetVisible(el, false, true);
  fillOv(el, ['s18-g-name', 's18-g-tag', 's18-legacy', 's18-base-head', 's18-base-range',
    's18-base-doing', 's18-base-overdue', 's18-node-head', 's18-ch-head', 's18-hint'], '加载中…');
  ['s18-k-total', 's18-k-done', 's18-k-dev'].forEach(function (k) { paint(el, k, '…', true); });
  ['s18-nodes', 's18-dev', 's18-changes'].forEach(function (k) {
    const box = $('[data-ov-rows="' + k + '"]', el);
    if (box) box.innerHTML = emptyRow('加载中…');
  });
  showErr($('#s18-err', el), '');
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
}

async function loadS18(el, keepCode) {
  const seq = ++S18.seq;
  s18Loading(el);
  let roleLabel = '';
  try {
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S18.seq) return;
    S18.role = String(((meRes || {}).user || {}).role || '');
    roleLabel = await domRoleLabel(S18.role);

    if (!groups.length) {
      S18.mode = 'nogroup';
      s18SetVisible(el, false, false);
      setOv(el, 's18-hint', '空态：当前账号没有可见项目组，没有施工计划可读。');
      const st0 = $('.status .st-right', el);
      if (st0) st0.textContent = '空 · 无可见项目组';
      return;
    }

    let code = keepCode || S18.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    S18.code = code;
    const g = groups.filter(function (x) { return x.code === code; })[0] || {};
    S18.legacy = String(g.legacyProjectId || '');
    fillGroupPickerShort($('#s18-group', el), groups, code, function (v) { loadS18(el, v); });

    // 两个列表都必须带 projectId：不带会 400 SCOPE_REQUIRED（v1 演示账号除外，本目录不用那套）
    const res = await Promise.all([
      fetchAllPaged('/api/progress', { projectId: code }),
      fetchAllPaged('/api/changes', { projectId: code }),
    ]);
    if (seq !== S18.seq) return;

    S18.items = res[0].items;
    S18.summary = (res[0].first && res[0].first.summary) || null;
    S18.changes = res[1].items;
    S18.chSummary = (res[1].first && res[1].first.summary) || null;
    S18.mode = 'ok';
    renderS18(el, g, roleLabel);
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + code;
  } catch (e) {
    if (seq !== S18.seq) return;
    if (e && e.status === 401) return;
    if (e && e.status === 403) {
      S18.mode = 'perm';
      s18SetVisible(el, true, false);
      setOv(el, 's18-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
        + '（当前角色 ' + roleLabel + '）');
      const st = $('.status .st-right', el);
      if (st) st.textContent = '无权限 · ' + (S18.role || '');
      return;
    }
    S18.mode = 'fail';
    s18SetVisible(el, false, false);
    setOv(el, 's18-hint', '加载失败：' + ((e && e.message) || errText(e)));
    showErr($('#s18-err', el), '加载失败：' + ((e && e.message) || errText(e)));
    const st2 = $('.status .st-right', el);
    if (st2) st2.textContent = '加载失败';
  }
}

function renderS18(el, g, roleLabel) {
  if (S18.mode !== 'ok') return;
  s18SetVisible(el, false, true);
  const today = domToday();

  setOv(el, 's18-g-name', g.name || S18.code || '未命名项目组');
  const gtag = $('[data-ov="s18-g-tag"]', el);
  if (gtag) {
    gtag.innerHTML = '<span class="tag ' + (String(g.status) === 'ACTIVE' ? 'blue' : 'line') + '">'
      + esc(g.statusLabel || g.status || '—') + '</span>';
  }
  setOv(el, 's18-legacy', S18.legacy
    ? S18.legacy + '（旧工程账套已绑定）'
    : '未绑定（本组无施工数据：进度 / 材料 / 变更全部为空，写操作会被后端 400 SCOPE_REQUIRED 拒绝）');

  const sum = S18.summary || { total: 0, done: 0, doing: 0, todo: 0 };
  const devs = S18.items.map(function (it) { return domDeviation(it, today); });
  const lateCount = devs.filter(function (d) { return d.late; }).length;

  paint(el, 's18-k-total', String(sum.total || 0));
  paint(el, 's18-k-done', String(sum.done || 0));
  paint(el, 's18-k-dev', String(lateCount));

  // 计划基线：只摆后端真有的事实（区间用 planStart / planEnd 现算，基线冻结状态无端点 → 不编）
  const baseHead = $('[data-ov="s18-base-head"]', el);
  if (baseHead) {
    baseHead.innerHTML = S18.legacy
      ? '<span class="tag blue">' + esc(S18.legacy) + '</span>'
      : '<span class="tag amber">无旧账套</span>';
  }
  const starts = S18.items.map(function (x) { return domDayNum(x.planStart); }).filter(function (n) { return n !== null; });
  const ends = S18.items.map(function (x) { return domDayNum(x.planEnd); }).filter(function (n) { return n !== null; });
  if (starts.length && ends.length) {
    const lo = Math.min.apply(null, starts); const hi = Math.max.apply(null, ends);
    setOv(el, 's18-base-range', S18.items.length
      ? ((ends.length && starts.length) ? (hi - lo + 1) + ' 天（' + domMd(S18.items[0].planStart) + ' → ' + domMd(S18.items[S18.items.length - 1].planEnd) + '）' : '—')
      : '—');
  } else {
    setOv(el, 's18-base-range', '—');
  }
  setOv(el, 's18-base-doing', (sum.doing || 0) + ' / ' + (sum.todo || 0));
  setOv(el, 's18-base-overdue', lateCount
    ? lateCount + ' 个节点偏差（累计 ' + devs.reduce(function (a, d) { return a + d.days; }, 0) + ' 天）'
    : '无偏差节点');

  // 节点清单：偏差文字放进副行，右列只留状态与按钮（右列 max-width 46%，塞三个元素会挤爆）
  const rows = $('[data-ov-rows="s18-nodes"]', el);
  const canCheck = ['SUPERVISOR', 'ADMIN'].indexOf(S18.role) >= 0;
  const nodeHead = $('[data-ov="s18-node-head"]', el);
  if (nodeHead) {
    nodeHead.innerHTML = '<span class="tag ' + (S18.items.length ? 'blue' : 'line') + '">'
      + S18.items.length + ' 节点</span>';
  }
  if (rows) {
    if (!S18.items.length) {
      rows.innerHTML = emptyRow(S18.legacy
        ? '账套 ' + S18.legacy + ' 已绑定，但还没有录入进度节点'
        : domLegacyHint('施工进度'));
    } else {
      rows.innerHTML = S18.items.map(function (it, i) {
        const dev = devs[i];
        const actual = it.actualEnd
          ? '实际 ' + domMd(it.actualEnd)
          : (it.actualStart ? '实际 ' + domMd(it.actualStart) + ' 起' : '未开工');
        const em = '计划 ' + domMd(it.planStart) + '→' + domMd(it.planEnd)
          + ' · ' + actual + ' · ' + (Number(it.percent) || 0) + '% · ' + dev.text;
        const btn = canCheck
          ? '<button type="button" class="btn xs" data-pact="' + (String(it.status) === 'DONE' ? 'back' : 'done')
            + '" data-pid="' + esc(it.id) + '">' + (String(it.status) === 'DONE' ? '退回' : '核定完成') + '</button>'
          : '';
        return '<div class="sk-row doc-row"><span class="rk"><b>' + esc(it.node || '未命名节点') + '</b>'
          + '<em>' + esc(em) + '</em></span>'
          + '<span class="rv">' + domStatusTag(it) + btn + '</span></div>';
      }).join('');
    }
  }

  // 偏差归因（规则判定）：只汇总，不造分、不给建议
  const devBox = $('[data-ov-rows="s18-dev"]', el);
  if (devBox) {
    const worst = S18.items.map(function (it, i) { return { it: it, d: devs[i] }; })
      .filter(function (x) { return x.d.late; })
      .sort(function (a, b) { return b.d.days - a.d.days; })[0];
    const totalDays = devs.reduce(function (a, d) { return a + d.days; }, 0);
    devBox.innerHTML = '<div class="sk-row"><span class="rk">偏差节点</span><span class="rv">'
      + lateCount + ' / ' + S18.items.length + '</span></div>'
      + '<div class="sk-row"><span class="rk">累计偏差天数</span><span class="rv">' + totalDays + ' 天</span></div>'
      + '<div class="sk-row"><span class="rk">最需关注</span><span class="rv">'
      + esc(worst ? ((worst.it.node || '未命名节点') + '（' + worst.d.text + '）') : '无') + '</span></div>'
      + '<div class="sk-row"><span class="rk">判定依据</span><span class="rv">planStart / planEnd / actualStart / actualEnd</span></div>';
  }

  // 设计变更侧栏（只读）
  const chHead = $('[data-ov="s18-ch-head"]', el);
  const chSum = S18.chSummary || { pending: 0 };
  if (chHead) {
    chHead.innerHTML = '<span class="tag ' + (S18.changes.length ? 'blue' : 'line') + '">'
      + S18.changes.length + ' 条 · 待审批 ' + (chSum.pending || 0) + '</span>';
  }
  const chBox = $('[data-ov-rows="s18-changes"]', el);
  if (chBox) {
    if (!S18.changes.length) {
      chBox.innerHTML = emptyRow(S18.legacy
        ? '账套 ' + S18.legacy + ' 已绑定，暂无设计变更'
        : domLegacyHint('变更数据'));
    } else {
      chBox.innerHTML = S18.changes.slice(0, 5).map(function (c) {
        return '<div class="sk-row"><span class="rk">' + esc(c.title || '未命名变更')
          + '<em class="tiny muted">' + esc(' · ' + (c.createdByName || '—') + ' · ' + fmtLocalDate(c.createdAt)) + '</em></span>'
          + '<span class="rv">' + domStatusTag(c) + '</span></div>';
      }).join('');
    }
  }

  setOv(el, 's18-hint', S18.items.length
    ? ('本组 ' + S18.items.length + ' 个施工节点，偏差 ' + lateCount + ' 个。'
      + (canCheck ? '监理可在节点行核定完成或退回（PUT /api/progress/{id}）。' : '业主只读：进度由上报表单与监理核定推进。'))
    : (S18.legacy ? '账套已绑定但暂无节点。' : domLegacyHint('施工进度')));
}

async function putS18(el, id, body, label) {
  if (S18.busy) return;
  S18.busy = true;
  const errBox = $('#s18-err', el);
  showErr(errBox, '');
  try {
    await api('/api/progress/' + encodeURIComponent(id), { method: 'PUT', body: body });
    toast(label + '成功，正在回读后端值…');
  } catch (e) {
    if (e && e.status === 401) { S18.busy = false; return; }
    showErr(errBox, label + '失败：' + ((e && e.message) || errText(e)));
  } finally {
    S18.busy = false;
  }
  // 无论成功失败都回读：成功要拿后端裁定的 percent（DONE 强制 100 / 退回降到 99），失败要还原现场
  await loadS18(el, S18.code);
}

// ============================================================
// 屏 25 · 材料供应工作台（GET /api/materials）
// ------------------------------------------------------------
// 只读清单。金额口径完全交给后端：unitPrice / amount 为 null 时显示「—」，
// summary.totalAmount 为 null 时显示「无权查看」。**不显示 0**：0 会被读成「免费」。
// ============================================================
const S25 = {
  seq: 0, bound: false, code: '', legacy: '', role: '',
  items: [], summary: null, mode: 'load',
};

function enterS25(el) {
  if (!el) return;
  if (!S25.bound) {
    S25.bound = true;
    const reload = $('#s25-reload', el);
    if (reload) reload.addEventListener('click', function () { loadS25(el); });
  }
  loadS25(el);
}

function s25SetVisible(el, perm, main) {
  const p = $('#s25-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s25-main', el);
  if (m) m.hidden = !main;
}

function s25Loading(el) {
  s25SetVisible(el, false, true);
  fillOv(el, ['s25-g-name', 's25-g-tag', 's25-legacy', 's25-amount', 's25-list-head', 's25-hint'], '加载中…');
  ['s25-k-pending', 's25-k-ordered', 's25-k-delivered', 's25-k-accepted'].forEach(function (k) { paint(el, k, '…', true); });
  const box = $('[data-ov-rows="s25-list"]', el);
  if (box) box.innerHTML = emptyRow('加载中…');
  showErr($('#s25-err', el), '');
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
}

async function loadS25(el, keepCode) {
  const seq = ++S25.seq;
  s25Loading(el);
  let roleLabel = '';
  try {
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S25.seq) return;
    S25.role = String(((meRes || {}).user || {}).role || '');
    roleLabel = await domRoleLabel(S25.role);

    if (!groups.length) {
      S25.mode = 'nogroup';
      s25SetVisible(el, false, false);
      setOv(el, 's25-hint', '空态：当前账号没有可见项目组，没有材料清单可读。');
      const st0 = $('.status .st-right', el);
      if (st0) st0.textContent = '空 · 无可见项目组';
      return;
    }

    let code = keepCode || S25.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    S25.code = code;
    const g = groups.filter(function (x) { return x.code === code; })[0] || {};
    S25.legacy = String(g.legacyProjectId || '');
    fillGroupPickerShort($('#s25-group', el), groups, code, function (v) { loadS25(el, v); });

    const res = await fetchAllPaged('/api/materials', { projectId: code });
    if (seq !== S25.seq) return;
    S25.items = res.items;
    S25.summary = (res.first && res.first.summary) || null;
    S25.mode = 'ok';
    renderS25(el, g);
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + code;
  } catch (e) {
    if (seq !== S25.seq) return;
    if (e && e.status === 401) return;
    if (e && e.status === 403) {
      S25.mode = 'perm';
      s25SetVisible(el, true, false);
      setOv(el, 's25-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
        + '（当前角色 ' + roleLabel + '；材料清单仅供应 / 业主 / 监理 / 设计 / 管理员可见）');
      const st = $('.status .st-right', el);
      if (st) st.textContent = '无权限 · ' + (S25.role || '');
      return;
    }
    S25.mode = 'fail';
    s25SetVisible(el, false, false);
    setOv(el, 's25-hint', '加载失败：' + ((e && e.message) || errText(e)));
    showErr($('#s25-err', el), '加载失败：' + ((e && e.message) || errText(e)));
    const st2 = $('.status .st-right', el);
    if (st2) st2.textContent = '加载失败';
  }
}

function renderS25(el, g) {
  if (S25.mode !== 'ok') return;
  s25SetVisible(el, false, true);

  setOv(el, 's25-g-name', g.name || S25.code || '未命名项目组');
  const gtag = $('[data-ov="s25-g-tag"]', el);
  if (gtag) {
    gtag.innerHTML = '<span class="tag ' + (String(g.status) === 'ACTIVE' ? 'blue' : 'line') + '">'
      + esc(g.statusLabel || g.status || '—') + '</span>';
  }
  setOv(el, 's25-legacy', S25.legacy
    ? S25.legacy + '（旧工程账套已绑定）'
    : '未绑定（本组无材料数据：清单为空，写操作会被后端 400 SCOPE_REQUIRED 拒绝）');

  const sum = S25.summary || { total: 0, pending: 0, ordered: 0, delivered: 0, accepted: 0, totalAmount: null };
  // totalAmount === null 是后端「金额不可见」的明确信号，不是「0 元」
  setOv(el, 's25-amount', sum.totalAmount === null ? '无权查看（后端已按权限裁剪金额）' : domMoney(sum.totalAmount));
  paint(el, 's25-k-pending', String(sum.pending || 0));
  paint(el, 's25-k-ordered', String(sum.ordered || 0));
  paint(el, 's25-k-delivered', String(sum.delivered || 0));
  paint(el, 's25-k-accepted', String(sum.accepted || 0));

  const head = $('[data-ov="s25-list-head"]', el);
  if (head) {
    head.innerHTML = '<span class="tag ' + (S25.items.length ? 'blue' : 'line') + '">'
      + S25.items.length + ' 条</span>';
  }
  const box = $('[data-ov-rows="s25-list"]', el);
  if (box) {
    if (!S25.items.length) {
      box.innerHTML = emptyRow(S25.legacy
        ? '账套 ' + S25.legacy + ' 已绑定，但还没有材料记录'
        : domLegacyHint('材料数据'));
    } else {
      box.innerHTML = S25.items.map(function (m) {
        const em = [m.spec || '无规格', (Number(m.qty) || 0) + ' ' + (m.unit || ''),
          '单价 ' + domMoney(m.unitPrice), '金额 ' + domMoney(m.amount),
          m.supplier || '未填供应商'].join(' · ');
        return '<div class="sk-row doc-row"><span class="rk"><b>' + esc(m.name || '未命名材料') + '</b>'
          + '<em>' + esc(em) + '</em></span>'
          + '<span class="rv">' + domStatusTag(m) + '</span></div>';
      }).join('');
    }
  }

  setOv(el, 's25-hint', S25.items.length
    ? ('本组 ' + S25.items.length + ' 种材料（待下单 ' + (sum.pending || 0) + ' / 已下单 ' + (sum.ordered || 0)
      + ' / 已配送 ' + (sum.delivered || 0) + ' / 已验收 ' + (sum.accepted || 0) + '）。'
      + '单价与金额为 null 的行显示「—」，那是权限裁剪，不是 0 元。')
    : (S25.legacy ? '账套已绑定但暂无材料记录。' : domLegacyHint('材料数据')));
}

// ============================================================
// 屏 26 · 现场施工工作台（GET/PUT /api/progress）
// ------------------------------------------------------------
// 三条不许越界的规矩：
//   ① 只改本组节点（后端按行归属判 403，前端不猜）；
//   ② `→DONE` 后端强制 percent=100；`DONE 退回` 后端把 percent 降到 99 ——
//      前端**不算这个值**，提交后统一回读 GET（否则屏上会显示 99% 却标「已完成」）；
//   ③ 至少提交 percent / status / note 之一（后端 MISSING_FIELD）。
// ============================================================
const S26 = {
  seq: 0, bound: false, code: '', legacy: '', role: '',
  items: [], summary: null, mode: 'load', busy: false,
};

function enterS26(el) {
  if (!el) return;
  if (!S26.bound) {
    S26.bound = true;
    const reload = $('#s26-reload', el);
    if (reload) reload.addEventListener('click', function () { loadS26(el); });
    const submit = $('#s26-submit', el);
    if (submit) submit.addEventListener('click', function () { submitS26(el); });
  }
  loadS26(el);
}

function s26SetVisible(el, perm, main) {
  const p = $('#s26-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s26-main', el);
  if (m) m.hidden = !main;
}

function s26Loading(el) {
  // 补 S26.mode = 'loading'：原来没设，重载/切组时 mode 仍是上次的 'ok'，
  // renderS26 的 mode 守卫（!== 'ok'）不生效 → 会拿旧数据重算按钮。与 S33 同口径。
  S26.mode = 'loading';
  s26SetVisible(el, false, true);
  fillOv(el, ['s26-g-name', 's26-g-tag', 's26-legacy', 's26-role', 's26-node-head',
    's26-form-head', 's26-form-note', 's26-hint'], '加载中…');
  ['s26-k-done', 's26-k-doing', 's26-k-todo'].forEach(function (k) { paint(el, k, '…', true); });
  const box = $('[data-ov-rows="s26-nodes"]', el);
  if (box) box.innerHTML = emptyRow('加载中…');
  loadingBtnsSet(el, ['#s26-submit']);
  showErr($('#s26-err', el), '');
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
}

async function loadS26(el, keepCode) {
  const seq = ++S26.seq;
  s26Loading(el);
  let roleLabel = '';
  try {
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S26.seq) return;
    S26.role = String(((meRes || {}).user || {}).role || '');
    roleLabel = await domRoleLabel(S26.role);

    if (!groups.length) {
      S26.mode = 'nogroup';
      s26SetVisible(el, false, false);
      setOv(el, 's26-hint', '空态：当前账号没有可见项目组，没有施工节点可上报。');
      const st0 = $('.status .st-right', el);
      if (st0) st0.textContent = '空 · 无可见项目组';
      return;
    }

    let code = keepCode || S26.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    S26.code = code;
    const g = groups.filter(function (x) { return x.code === code; })[0] || {};
    S26.legacy = String(g.legacyProjectId || '');
    fillGroupPickerShort($('#s26-group', el), groups, code, function (v) { loadS26(el, v); });

    const res = await fetchAllPaged('/api/progress', { projectId: code });
    if (seq !== S26.seq) return;
    S26.items = res.items;
    S26.summary = (res.first && res.first.summary) || null;
    S26.mode = 'ok';
    renderS26(el, g, roleLabel);
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + code;
  } catch (e) {
    if (seq !== S26.seq) return;
    if (e && e.status === 401) return;
    if (e && e.status === 403) {
      S26.mode = 'perm';
      s26SetVisible(el, true, false);
      setOv(el, 's26-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
        + '（当前角色 ' + roleLabel + '）');
      const st = $('.status .st-right', el);
      if (st) st.textContent = '无权限 · ' + (S26.role || '');
      return;
    }
    S26.mode = 'fail';
    s26SetVisible(el, false, false);
    setOv(el, 's26-hint', '加载失败：' + ((e && e.message) || errText(e)));
    showErr($('#s26-err', el), '加载失败：' + ((e && e.message) || errText(e)));
    const st2 = $('.status .st-right', el);
    if (st2) st2.textContent = '加载失败';
  }
}

function renderS26(el, g, roleLabel) {
  if (S26.mode !== 'ok') return;
  s26SetVisible(el, false, true);
  const today = domToday();

  setOv(el, 's26-g-name', g.name || S26.code || '未命名项目组');
  const gtag = $('[data-ov="s26-g-tag"]', el);
  if (gtag) {
    gtag.innerHTML = '<span class="tag ' + (String(g.status) === 'ACTIVE' ? 'blue' : 'line') + '">'
      + esc(g.statusLabel || g.status || '—') + '</span>';
  }
  setOv(el, 's26-legacy', S26.legacy
    ? S26.legacy + '（旧工程账套已绑定）'
    : '未绑定（本组无施工节点：上报会被后端 400 SCOPE_REQUIRED 拒绝）');

  // PUT 白名单：施工 / 监理 / 管理员。本屏是施工工作台，非白名单角色按钮直接置灰
  const canWrite = ['CONTRACTOR', 'SUPERVISOR', 'ADMIN'].indexOf(S26.role) >= 0;
  setOv(el, 's26-role', canWrite
    ? roleLabel + ' · 可上报'
    : roleLabel + ' · 只读（PUT 白名单：施工 / 监理 / 管理员）');

  const sum = S26.summary || { total: 0, done: 0, doing: 0, todo: 0 };
  paint(el, 's26-k-done', String(sum.done || 0));
  paint(el, 's26-k-doing', String(sum.doing || 0));
  paint(el, 's26-k-todo', String(sum.todo || 0));

  const head = $('[data-ov="s26-node-head"]', el);
  if (head) {
    head.innerHTML = '<span class="tag ' + (S26.items.length ? 'blue' : 'line') + '">'
      + S26.items.length + ' 节点</span>';
  }
  const box = $('[data-ov-rows="s26-nodes"]', el);
  if (box) {
    if (!S26.items.length) {
      box.innerHTML = emptyRow(S26.legacy
        ? '账套 ' + S26.legacy + ' 已绑定，但还没有进度节点'
        : domLegacyHint('施工进度'));
    } else {
      box.innerHTML = S26.items.map(function (it) {
        const dev = domDeviation(it, today);
        const em = '计划 ' + domMd(it.planStart) + '→' + domMd(it.planEnd)
          + ' · ' + (Number(it.percent) || 0) + '% · ' + dev.text
          + (it.note ? ' · ' + it.note : '');
        return '<div class="sk-row doc-row"><span class="rk"><b>' + esc(it.node || '未命名节点') + '</b>'
          + '<em>' + esc(em) + '</em></span>'
          + '<span class="rv">' + domStatusTag(it) + '</span></div>';
      }).join('');
    }
  }

  // 节点下拉：只列本组节点（外组节点后端 403，列表里也不给选）
  const sel = $('#s26-node', el);
  if (sel) {
    const keep = String(sel.value || '');
    sel.innerHTML = S26.items.length
      ? S26.items.map(function (it) {
        return '<option value="' + esc(it.id) + '">'
          + esc((it.node || it.id) + ' · ' + (it.statusLabel || it.status || '') + ' · ' + (Number(it.percent) || 0) + '%')
          + '</option>';
      }).join('')
      : '<option value="">（本组无节点可上报）</option>';
    if (keep && S26.items.some(function (it) { return it.id === keep; })) sel.value = keep;
  }

  const formHead = $('[data-ov="s26-form-head"]', el);
  if (formHead) {
    formHead.innerHTML = canWrite
      ? '<span class="tag green">可上报</span>'
      : '<span class="tag amber">只读</span>';
  }
  const formNote = $('[data-ov="s26-form-note"]', el);
  if (formNote) {
    formNote.textContent = canWrite
      ? ('提交后回读后端值：→DONE 后端强制 100%；DONE 退回未显式给百分比时后端降到 99%（不是前端算的）。'
        + '只能改本组节点，外组由后端 403 PROJECT_OUT_OF_SCOPE 拒绝。')
      : ('当前角色（' + roleLabel + '）不可上报：PUT /api/progress/{id} 白名单是 施工 / 监理 / 管理员。');
  }
  const submit = $('#s26-submit', el);
  if (submit) {
    submit.disabled = !canWrite || !S26.items.length;
    submit.className = 'btn' + (canWrite && S26.items.length ? '' : ' disabled');
  }
  ['s26-percent', 's26-status', 's26-note', 's26-node'].forEach(function (id) {
    const n = $('#' + id, el);
    if (n) n.disabled = !canWrite || !S26.items.length;
  });

  setOv(el, 's26-hint', S26.items.length
    ? ('本组 ' + S26.items.length + ' 个节点：已完成 ' + (sum.done || 0) + ' / 进行中 ' + (sum.doing || 0)
      + ' / 待开始 ' + (sum.todo || 0) + '。上报即写审计，提交后自动回读。')
    : (S26.legacy ? '账套已绑定但暂无节点。' : domLegacyHint('施工进度')));
}

async function submitS26(el) {
  if (S26.busy) return;
  if (S26.mode !== 'ok') return;   // loading 兜底
  const errBox = $('#s26-err', el);
  const btn = $('#s26-submit', el);
  const id = String(($('#s26-node', el) || {}).value || '');
  const pctRaw = String(($('#s26-percent', el) || {}).value || '').trim();
  const status = String(($('#s26-status', el) || {}).value || '').trim();
  const note = String(($('#s26-note', el) || {}).value || '').trim();

  if (!id) { showErr(errBox, '请先选择要上报的施工节点'); return; }
  const body = {};
  if (pctRaw !== '') {
    const n = Number(pctRaw);
    if (!Number.isInteger(n) || n < 0 || n > 100) {
      showErr(errBox, '完成度必须是 0–100 的整数（后端 INVALID_PERCENT）');
      return;
    }
    body.percent = n;
  }
  if (status) body.status = status;
  if (note !== '') body.note = note;
  // 前端先挡一次：空补丁后端会 400 MISSING_FIELD，没必要发这一趟
  if (!Object.keys(body).length) {
    showErr(errBox, '完成度 / 状态 / 备注至少填一项（后端 MISSING_FIELD）');
    return;
  }

  S26.busy = true;
  busyBtn(btn, true, '提交中…');
  showErr(errBox, '');
  try {
    await api('/api/progress/' + encodeURIComponent(id), { method: 'PUT', body: body });
    toast('进度已提交，正在回读后端裁定值…');
    ['s26-percent', 's26-note'].forEach(function (k) { const n = $('#' + k, el); if (n) n.value = ''; });
    const st = $('#s26-status', el);
    if (st) st.value = '';
  } catch (e) {
    S26.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, '提交失败：' + ((e && e.message) || errText(e)));
    return;
  }
  S26.busy = false;
  busyBtn(btn, false);
  await loadS26(el, S26.code);   // 回读：percent 由后端裁定，前端不自己算
}

// ============================================================
// 屏 42 · 材料到场 · 拍照与签收（GET/PUT /api/materials + POST /api/files/upload）
// ------------------------------------------------------------
// 【逐格状态机】PENDING → ORDERED → DELIVERED → ACCEPTED，本屏只渲染「下一格」一个按钮，
//   跳格由后端 409 INVALID_MATERIAL_TRANSITION 拒绝，前端把「当前是 X，下一格只能是 Y」原文透传。
// 【验收权在业主】ACCEPTED 只有 OWNER / ADMIN 能置；供应商在这一格看到的是「等待业主验收」，
//   真去点后端会给 403 ACCEPT_ONLY_BY_OWNER，同样原文展示。
// 【照片】走 POST /api/files/upload（category=PHOTO，base64，≤6MB，MIME 白名单）；
//   材料记录本身没有照片字段，照片靠 attachments.refType=materials / refId 归档。
// ============================================================
const MATERIAL_NEXT = {
  PENDING: { to: 'ORDERED', label: '标记已下单' },
  ORDERED: { to: 'DELIVERED', label: '标记已配送' },
  DELIVERED: { to: 'ACCEPTED', label: '验收（业主）' },
};

const S42 = {
  seq: 0, bound: false, code: '', legacy: '', role: '',
  items: [], summary: null, mode: 'load', busy: false,
  photos: [], photoUploading: false,
};

function enterS42(el) {
  if (!el) return;
  if (!S42.bound) {
    S42.bound = true;
    const reload = $('#s42-reload', el);
    if (reload) reload.addEventListener('click', function () { loadS42(el); });
    const box = $('[data-ov-rows="s42-list"]', el);
    if (box) {
      box.addEventListener('click', function (e) {
        const b = e.target && e.target.closest ? e.target.closest('[data-mnext]') : null;
        if (!b) return;
        advanceS42(el, b.getAttribute('data-mid'), b.getAttribute('data-mnext'));
      });
    }
    const up = $('#s42-upload', el);
    if (up) up.addEventListener('click', function () { uploadS42(el); });
  }
  loadS42(el);
}

function s42SetVisible(el, perm, main) {
  const p = $('#s42-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s42-main', el);
  if (m) m.hidden = !main;
}

function s42Loading(el) {
  // 补 S42.mode = 'loading'（同 s26Loading 的理由：原来没设，重载时 mode 停在上次 'ok'，
  // renderS42 的 mode 守卫不生效）。
  S42.mode = 'loading';
  s42SetVisible(el, false, true);
  fillOv(el, ['s42-g-name', 's42-g-tag', 's42-legacy', 's42-role', 's42-list-head',
    's42-photo-head', 's42-photo-note', 's42-hint'], '加载中…');
  ['s42-k-pending', 's42-k-ordered', 's42-k-delivered', 's42-k-accepted'].forEach(function (k) { paint(el, k, '…', true); });
  const box = $('[data-ov-rows="s42-list"]', el);
  if (box) box.innerHTML = emptyRow('加载中…');
  loadingBtnsSet(el, ['#s42-upload']);
  showErr($('#s42-err', el), '');
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
}

async function loadS42(el, keepCode) {
  const seq = ++S42.seq;
  s42Loading(el);
  let roleLabel = '';
  try {
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S42.seq) return;
    S42.role = String(((meRes || {}).user || {}).role || '');
    roleLabel = await domRoleLabel(S42.role);

    if (!groups.length) {
      S42.mode = 'nogroup';
      s42SetVisible(el, false, false);
      setOv(el, 's42-hint', '空态：当前账号没有可见项目组，没有材料可签收。');
      const st0 = $('.status .st-right', el);
      if (st0) st0.textContent = '空 · 无可见项目组';
      return;
    }

    let code = keepCode || S42.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    S42.code = code;
    const g = groups.filter(function (x) { return x.code === code; })[0] || {};
    S42.legacy = String(g.legacyProjectId || '');
    fillGroupPickerShort($('#s42-group', el), groups, code, function (v) { loadS42(el, v); });

    const res = await fetchAllPaged('/api/materials', { projectId: code });
    if (seq !== S42.seq) return;
    S42.items = res.items;
    S42.summary = (res.first && res.first.summary) || null;
    if (keepCode && keepCode !== S42.photosCode) S42.photos = [];
    S42.photosCode = code;
    S42.mode = 'ok';
    renderS42(el, g, roleLabel);
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + code;
  } catch (e) {
    if (seq !== S42.seq) return;
    if (e && e.status === 401) return;
    if (e && e.status === 403) {
      S42.mode = 'perm';
      s42SetVisible(el, true, false);
      setOv(el, 's42-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
        + '（当前角色 ' + roleLabel + '；到场签收归供应 / 业主 / 管理员）');
      const st = $('.status .st-right', el);
      if (st) st.textContent = '无权限 · ' + (S42.role || '');
      return;
    }
    S42.mode = 'fail';
    s42SetVisible(el, false, false);
    setOv(el, 's42-hint', '加载失败：' + ((e && e.message) || errText(e)));
    showErr($('#s42-err', el), '加载失败：' + ((e && e.message) || errText(e)));
    const st2 = $('.status .st-right', el);
    if (st2) st2.textContent = '加载失败';
  }
}

function renderS42(el, g, roleLabel) {
  if (S42.mode !== 'ok') return;
  s42SetVisible(el, false, true);

  setOv(el, 's42-g-name', g.name || S42.code || '未命名项目组');
  const gtag = $('[data-ov="s42-g-tag"]', el);
  if (gtag) {
    gtag.innerHTML = '<span class="tag ' + (String(g.status) === 'ACTIVE' ? 'blue' : 'line') + '">'
      + esc(g.statusLabel || g.status || '—') + '</span>';
  }
  setOv(el, 's42-legacy', S42.legacy
    ? S42.legacy + '（旧工程账套已绑定）'
    : '未绑定（本组无材料数据：无单可签收，写操作会被后端 400 SCOPE_REQUIRED 拒绝）');

  const canAccept = ['OWNER', 'ADMIN'].indexOf(S42.role) >= 0;
  const canAdvance = ['SUPPLIER', 'OWNER', 'ADMIN'].indexOf(S42.role) >= 0;
  setOv(el, 's42-role', canAccept
    ? roleLabel + ' · 可验收（ACCEPTED 只有业主 / 管理员能置）'
    : (canAdvance ? roleLabel + ' · 可推进到「已配送」，验收由业主确认'
      : roleLabel + ' · 只读（PUT 白名单：供应商 / 业主 / 管理员）'));

  const sum = S42.summary || { pending: 0, ordered: 0, delivered: 0, accepted: 0 };
  paint(el, 's42-k-pending', String(sum.pending || 0));
  paint(el, 's42-k-ordered', String(sum.ordered || 0));
  paint(el, 's42-k-delivered', String(sum.delivered || 0));
  paint(el, 's42-k-accepted', String(sum.accepted || 0));

  const head = $('[data-ov="s42-list-head"]', el);
  if (head) {
    head.innerHTML = '<span class="tag ' + (S42.items.length ? 'blue' : 'line') + '">'
      + S42.items.length + ' 种材料</span>';
  }
  const box = $('[data-ov-rows="s42-list"]', el);
  if (box) {
    if (!S42.items.length) {
      box.innerHTML = emptyRow(S42.legacy
        ? '账套 ' + S42.legacy + ' 已绑定，但还没有材料记录'
        : domLegacyHint('材料数据'));
    } else {
      box.innerHTML = S42.items.map(function (m) {
        const next = MATERIAL_NEXT[String(m.status)];
        const em = [(Number(m.qty) || 0) + ' ' + (m.unit || ''), m.supplier || '未填供应商',
          '单价 ' + domMoney(m.unitPrice), '金额 ' + domMoney(m.amount)].join(' · ');
        let btn = '';
        if (next && canAdvance) {
          // 逐格：只给「下一格」一个按钮，不给下拉让人挑，从 UI 上就跳不了格
          if (next.to === 'ACCEPTED' && !canAccept) {
            btn = '<span class="tag line">等待业主验收</span>';
          } else {
            btn = '<button type="button" class="btn xs" data-mnext="' + esc(next.to)
              + '" data-mid="' + esc(m.id) + '">' + esc(next.label) + '</button>';
          }
        }
        return '<div class="sk-row doc-row"><span class="rk"><b>' + esc(m.name || '未命名材料') + '</b>'
          + '<em>' + esc(em) + '</em></span>'
          + '<span class="rv">' + domStatusTag(m) + btn + '</span></div>';
      }).join('');
    }
  }

  // 拍照材料下拉
  const mats = $('#s42-photo-mat', el);
  if (mats) {
    const keep = String(mats.value || '');
    mats.innerHTML = S42.items.length
      ? S42.items.map(function (m) {
        return '<option value="' + esc(m.id) + '">'
          + esc((m.name || m.id) + ' · ' + (m.statusLabel || m.status || '')) + '</option>';
      }).join('')
      : '<option value="">（本组无材料可拍）</option>';
    if (keep && S42.items.some(function (m) { return m.id === keep; })) mats.value = keep;
  }
  const phHead = $('[data-ov="s42-photo-head"]', el);
  if (phHead) {
    phHead.innerHTML = '<span class="tag ' + (S42.photos.length ? 'green' : 'line') + '">'
      + S42.photos.length + ' 张已上传</span>';
  }
  const phCount = $('[data-ov="s42-photo-count"]', el);
  if (phCount) phCount.textContent = S42.photos.length + ' 张';
  setOv(el, 's42-photo-note', S42.photos.length
    ? ('本次已上传：' + S42.photos.map(function (p) { return p.name + '（' + p.id + '）'; }).join('、')
      + '。照片按 category=PHOTO 落盘并写日归档；材料记录本身不含照片字段，关联靠 attachments.refType/refId。')
    : '照片不会自动改变材料状态：先上传留证，再由业主在材料行点「验收」。单张 ≤6MB，只收图片。');

  setOv(el, 's42-hint', S42.items.length
    ? ('本组 ' + S42.items.length + ' 种材料：待下单 ' + (sum.pending || 0) + ' / 已下单 ' + (sum.ordered || 0)
      + ' / 已配送 ' + (sum.delivered || 0) + ' / 已验收 ' + (sum.accepted || 0)
      + '。状态只能逐格前进，跳格后端 409 会说明「当前是 X，下一格只能是 Y」。')
    : (S42.legacy ? '账套已绑定但暂无材料记录。' : domLegacyHint('材料数据')));
}

async function advanceS42(el, id, next) {
  if (S42.busy) return;
  S42.busy = true;
  const errBox = $('#s42-err', el);
  const label = { ORDERED: '已下单', DELIVERED: '已配送', ACCEPTED: '已验收' }[String(next)] || String(next);
  showErr(errBox, '');
  try {
    await api('/api/materials/' + encodeURIComponent(id), { method: 'PUT', body: { status: next } });
    toast('已推进到「' + label + '」');
  } catch (e) {
    S42.busy = false;
    if (e && e.status === 401) return;
    // 409（跳格 / 重复置同一状态）与 403（供应商自称已验收）一律原文透传：
    // 后端的文案已经写明「当前是 X，下一格只能是 Y」，改写只会让人更糊涂
    showErr(errBox, '推进失败：' + ((e && e.message) || errText(e)));
    await loadS42(el, S42.code);
    return;
  }
  S42.busy = false;
  await loadS42(el, S42.code);   // 回读：状态以后端为准
}

/** File → base64（不带 data: 前缀，后端按纯 base64 解） */
function readFileBase64(file) {
  return new Promise(function (resolve, reject) {
    const rd = new FileReader();
    rd.onerror = function () { reject(new Error('文件读取失败')); };
    rd.onload = function () {
      const s = String(rd.result || '');
      const i = s.indexOf(',');
      resolve(i >= 0 ? s.slice(i + 1) : s);
    };
    rd.readAsDataURL(file);
  });
}

async function uploadS42(el) {
  if (S42.photoUploading) return;
  if (S42.mode !== 'ok') return;   // loading 兜底
  const errBox = $('#s42-err', el);
  const btn = $('#s42-upload', el);
  const input = $('#s42-photo', el);
  const matSel = $('#s42-photo-mat', el);
  const file = input && input.files && input.files[0];
  const mid = String((matSel || {}).value || '');

  if (!mid) { showErr(errBox, '请先选择这张照片对应的材料'); return; }
  if (!file) { showErr(errBox, '请先选择照片文件'); return; }
  if (!/^image\//.test(String(file.type || ''))) {
    showErr(errBox, '只能上传图片（后端 MIME 白名单，禁用压缩包）');
    return;
  }
  if (file.size > 6 * 1024 * 1024) { showErr(errBox, '单文件超过 6MB（后端 FILE_TOO_LARGE）'); return; }

  S42.photoUploading = true;
  busyBtn(btn, true, '上传中…');
  showErr(errBox, '');
  try {
    const base64 = await readFileBase64(file);
    const r = await api('/api/files/upload', {
      method: 'POST',
      body: {
        fileName: file.name, mime: file.type, size: file.size, base64: base64,
        projectId: S42.code, category: 'PHOTO', refType: 'materials', refId: mid,
      },
    });
    const item = (r && r.item) || {};
    S42.photos.push({ id: String(item.id || ''), name: String(file.name || '照片'), matId: mid });
    if (input) input.value = '';
    toast('照片已上传 ' + (item.id || ''));
    // 只重画照片计数与提示：材料列表依赖后端状态，等 loadS42 回读后再统一刷新
    const phHead = $('[data-ov="s42-photo-head"]', el);
    if (phHead) {
      phHead.innerHTML = '<span class="tag green">' + S42.photos.length + ' 张已上传</span>';
    }
    const phCount = $('[data-ov="s42-photo-count"]', el);
    if (phCount) phCount.textContent = S42.photos.length + ' 张';
    setOv(el, 's42-photo-note', '本次已上传：'
      + S42.photos.map(function (p) { return p.name + '（' + p.id + '）'; }).join('、')
      + '。照片按 category=PHOTO 落盘并写日归档；材料记录本身不含照片字段，关联靠 attachments.refType/refId。');
  } catch (e) {
    if (e && e.status === 401) { S42.photoUploading = false; busyBtn(btn, false); return; }
    showErr(errBox, '上传失败：' + ((e && e.message) || errText(e)));
  }
  S42.photoUploading = false;
  busyBtn(btn, false);
  // 上传只影响附件与日归档，不改变材料状态；但仍回读一次，保证「已上传」与后端一致
  await loadS42(el, S42.code);
}

// ============================================================
// 屏 45 · 监理现场与设计变更（GET/POST /api/changes + PUT 改单 + POST 审批流 + progress 监督节点）
// ------------------------------------------------------------
// 审批三条：
//   ① 驳回必须填意见 —— 前端先挡（空意见不发请求），后端 400 DECISION_NOTE_REQUIRED 也原文显示；
//   ② 已审批（APPROVED / REJECTED）的单据：按钮消失，显示结论 + 意见 + 决定时间；
//   ③ 审批白名单 业主 / 监理 / 管理员：其它角色按钮置灰，真发也会 403。
// 改单（PUT）只允许提出人本人且仍在待审批 —— 后端先判权限再判状态，前端按 createdBy 决定是否给「编辑」。
// ============================================================
const S45 = {
  seq: 0, bound: false, code: '', legacy: '', role: '', me: '',
  items: [], summary: null, nodes: [], mode: 'load', busy: false, editId: '',
};

function enterS45(el) {
  if (!el) return;
  if (!S45.bound) {
    S45.bound = true;
    const reload = $('#s45-reload', el);
    if (reload) reload.addEventListener('click', function () { loadS45(el); });
    const create = $('#s45-create', el);
    if (create) create.addEventListener('click', function () { saveS45(el); });
    const cancel = $('#s45-cancel', el);
    if (cancel) cancel.addEventListener('click', function () { setEditS45(el, ''); });
    const app = $('#s45-approve', el);
    if (app) app.addEventListener('click', function () { decideS45(el, 'APPROVE'); });
    const rej = $('#s45-reject', el);
    if (rej) rej.addEventListener('click', function () { decideS45(el, 'REJECT'); });
    const box = $('[data-ov-rows="s45-changes"]', el);
    if (box) {
      box.addEventListener('click', function (e) {
        const b = e.target && e.target.closest ? e.target.closest('[data-cedit]') : null;
        if (!b) return;
        setEditS45(el, b.getAttribute('data-cedit'));
      });
    }
  }
  loadS45(el);
}

function s45SetVisible(el, perm, main) {
  const p = $('#s45-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s45-main', el);
  if (m) m.hidden = !main;
}

function s45Loading(el) {
  // 补 S45.mode = 'loading'（同 s26Loading / s42Loading：原来没设，重载时 mode 停在上次 'ok'）。
  S45.mode = 'loading';
  s45SetVisible(el, false, true);
  fillOv(el, ['s45-g-name', 's45-g-tag', 's45-legacy', 's45-role', 's45-ch-head',
    's45-flow-head', 's45-flow-note', 's45-form-note', 's45-hint', 's45-node-head'], '加载中…');
  ['s45-k-pending', 's45-k-approved', 's45-k-rejected'].forEach(function (k) { paint(el, k, '…', true); });
  ['s45-changes', 's45-nodes'].forEach(function (k) {
    const box = $('[data-ov-rows="' + k + '"]', el);
    if (box) box.innerHTML = emptyRow('加载中…');
  });
  loadingBtnsSet(el, ['#s45-create', '#s45-cancel', '#s45-approve', '#s45-reject']);
  showErr($('#s45-err', el), '');
  const st = $('.status .st-right', el);
  if (st) st.textContent = '加载中…';
}

async function loadS45(el, keepCode) {
  const seq = ++S45.seq;
  s45Loading(el);
  let roleLabel = '';
  try {
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S45.seq) return;
    S45.role = String(((meRes || {}).user || {}).role || '');
    S45.me = String(((meRes || {}).user || {}).id || '');
    roleLabel = await domRoleLabel(S45.role);
    S45.roleLabel = roleLabel;

    if (!groups.length) {
      S45.mode = 'nogroup';
      s45SetVisible(el, false, false);
      setOv(el, 's45-hint', '空态：当前账号没有可见项目组，没有变更单可读。');
      const st0 = $('.status .st-right', el);
      if (st0) st0.textContent = '空 · 无可见项目组';
      return;
    }

    let code = keepCode || S45.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    S45.code = code;
    const g = groups.filter(function (x) { return x.code === code; })[0] || {};
    S45.group = g;
    S45.legacy = String(g.legacyProjectId || '');
    fillGroupPickerShort($('#s45-group', el), groups, code, function (v) { loadS45(el, v); });

    const res = await Promise.all([
      fetchAllPaged('/api/changes', { projectId: code }),
      fetchAllPaged('/api/progress', { projectId: code }).catch(function () { return { items: [] }; }),
    ]);
    if (seq !== S45.seq) return;
    S45.items = res[0].items;
    S45.summary = (res[0].first && res[0].first.summary) || null;
    S45.nodes = res[1].items;
    if (S45.editId && !S45.items.some(function (c) { return c.id === S45.editId; })) S45.editId = '';
    S45.mode = 'ok';
    renderS45(el, g, roleLabel);
    const st = $('.status .st-right', el);
    if (st) st.textContent = '实时 · ' + code;
  } catch (e) {
    if (seq !== S45.seq) return;
    if (e && e.status === 401) return;
    if (e && e.status === 403) {
      S45.mode = 'perm';
      s45SetVisible(el, true, false);
      setOv(el, 's45-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
        + '（当前角色 ' + roleLabel + '）');
      const st = $('.status .st-right', el);
      if (st) st.textContent = '无权限 · ' + (S45.role || '');
      return;
    }
    S45.mode = 'fail';
    s45SetVisible(el, false, false);
    setOv(el, 's45-hint', '加载失败：' + ((e && e.message) || errText(e)));
    showErr($('#s45-err', el), '加载失败：' + ((e && e.message) || errText(e)));
    const st2 = $('.status .st-right', el);
    if (st2) st2.textContent = '加载失败';
  }
}

function renderS45(el, g, roleLabel) {
  if (S45.mode !== 'ok') return;
  s45SetVisible(el, false, true);

  setOv(el, 's45-g-name', g.name || S45.code || '未命名项目组');
  const gtag = $('[data-ov="s45-g-tag"]', el);
  if (gtag) {
    gtag.innerHTML = '<span class="tag ' + (String(g.status) === 'ACTIVE' ? 'blue' : 'line') + '">'
      + esc(g.statusLabel || g.status || '—') + '</span>';
  }
  const canFlow = ['OWNER', 'SUPERVISOR', 'ADMIN'].indexOf(S45.role) >= 0;
  const canCreate = ['OWNER', 'DESIGN', 'SUPERVISOR', 'SUPPLIER', 'CONTRACTOR', 'ADMIN'].indexOf(S45.role) >= 0;
  setOv(el, 's45-legacy', S45.legacy
    ? S45.legacy + '（旧工程账套已绑定）'
    : '未绑定（本组无变更单：提交会被后端 400 SCOPE_REQUIRED 拒绝，因为数据无处落库）');
  setOv(el, 's45-role', canFlow
    ? roleLabel + ' · 可审批（业主拍板 / 监理复核）'
    : roleLabel + ' · 不可审批（白名单：业主 / 监理 / 管理员）');

  const sum = S45.summary || { total: 0, pending: 0, approved: 0, rejected: 0 };
  paint(el, 's45-k-pending', String(sum.pending || 0));
  paint(el, 's45-k-approved', String(sum.approved || 0));
  paint(el, 's45-k-rejected', String(sum.rejected || 0));

  const head = $('[data-ov="s45-ch-head"]', el);
  if (head) {
    head.innerHTML = '<span class="tag ' + (S45.items.length ? 'blue' : 'line') + '">'
      + S45.items.length + ' 张</span>';
  }

  const box = $('[data-ov-rows="s45-changes"]', el);
  if (box) {
    if (!S45.items.length) {
      box.innerHTML = emptyRow(S45.legacy
        ? '账套 ' + S45.legacy + ' 已绑定，暂无设计变更'
        : domLegacyHint('变更数据'));
    } else {
      box.innerHTML = S45.items.map(function (c) {
        const st = String(c.status || '');
        const mine = S45.me && String(c.createdBy || '') === S45.me;
        const decided = st !== 'PENDING';
        const meta = [c.createdByName || '—', fmtLocalDate(c.createdAt), domDeltaText(c)].join(' · ');
        const decidedText = decided
          ? ((c.decisionNote ? '意见：' + c.decisionNote : '意见：（无）')
            + (c.decidedAt ? ' · ' + fmtLocalDT(c.decidedAt) : ''))
          : '待审批';
        // 已审批的单据不再给按钮，只留结论与意见（避免「还能再批一次」的错觉）
        const btn = (!decided && (mine || S45.role === 'ADMIN'))
          ? '<button type="button" class="btn xs" data-cedit="' + esc(c.id) + '">编辑</button>'
          : '';
        return '<div class="sk-row doc-row"><span class="rk"><b>' + esc(c.title || '未命名变更') + '</b>'
          + '<em>' + esc(meta + ' · ' + decidedText) + '</em></span>'
          + '<span class="rv">' + domStatusTag(c) + btn + '</span></div>';
      }).join('');
    }
  }

  // 待审批下拉
  const pending = S45.items.filter(function (c) { return String(c.status) === 'PENDING'; });
  const pick = $('#s45-pick', el);
  if (pick) {
    const keep = String(pick.value || '');
    pick.innerHTML = pending.length
      ? pending.map(function (c) {
        return '<option value="' + esc(c.id) + '">'
          + esc(c.id + ' · ' + (c.title || '未命名变更') + ' · ' + domDeltaText(c)) + '</option>';
      }).join('')
      : '<option value="">（无待审批单据）</option>';
    if (keep && pending.some(function (c) { return c.id === keep; })) pick.value = keep;
  }
  const flowHead = $('[data-ov="s45-flow-head"]', el);
  if (flowHead) {
    flowHead.innerHTML = '<span class="tag ' + (pending.length ? 'amber' : 'line') + '">'
      + pending.length + ' 张待审批</span>';
  }
  setOv(el, 's45-flow-note', canFlow
    ? (pending.length
      ? '批准可不填意见；驳回必须填意见（空意见前端不发请求，后端也会 400 DECISION_NOTE_REQUIRED）。'
      : '当前没有待审批单据，审批按钮不可用。')
    : ('当前角色（' + roleLabel + '）不可审批：POST /api/v2/changes/{id}/flow 白名单是 业主 / 监理 / 管理员。'));
  [['s45-approve', 'btn'], ['s45-reject', 'btn ghost']].forEach(function (pair) {
    const b = $('#' + pair[0], el);
    if (!b) return;
    const ok = canFlow && pending.length > 0;
    b.disabled = !ok;
    b.className = pair[1] + (ok ? '' : ' disabled');
  });

  // 发起变更：只读角色（本屏没有）与未绑账套时置灰 —— 未绑账套后端必 400，别让人白填
  const canSubmit = canCreate && !!S45.legacy && !S45.busy;
  const createBtn = $('#s45-create', el);
  if (createBtn) {
    createBtn.disabled = !canSubmit;
    createBtn.className = 'btn' + (canSubmit ? '' : ' disabled');
    createBtn.textContent = S45.editId ? '保存修改' : '提交变更单';
  }
  ['s45-title', 's45-reason', 's45-amount', 's45-days'].forEach(function (id) {
    const n = $('#' + id, el);
    if (n) n.disabled = !canSubmit;
  });
  const cancel = $('#s45-cancel', el);
  if (cancel) cancel.hidden = !S45.editId;
  setOv(el, 's45-form-mode', S45.editId ? ('编辑 ' + S45.editId) : '新建');
  setOv(el, 's45-form-note', !S45.legacy
    ? domLegacyHint('变更数据') + '：本组提交变更会被后端拒绝（缺 legacyProjectId）。'
    : (S45.editId
      ? '改单只允许提出人本人，且必须仍在待审批（后端 409 CHANGE_ALREADY_DECIDED 表示已批/已驳）。'
      : '标题与原因必填；金额 / 工期可空（后端按 0 处理，不传即不变）。六类角色都能提。'));

  // 现场监督节点（同一批施工节点，只读实况）
  const nHead = $('[data-ov="s45-node-head"]', el);
  if (nHead) {
    nHead.innerHTML = '<span class="tag ' + (S45.nodes.length ? 'blue' : 'line') + '">'
      + S45.nodes.length + ' 节点</span>';
  }
  const nBox = $('[data-ov-rows="s45-nodes"]', el);
  if (nBox) {
    if (!S45.nodes.length) {
      nBox.innerHTML = emptyRow(S45.legacy ? '账套 ' + S45.legacy + ' 已绑定，暂无施工节点' : domLegacyHint('施工进度'));
    } else {
      nBox.innerHTML = S45.nodes.map(function (it) {
        const em = '计划 ' + domMd(it.planStart) + '→' + domMd(it.planEnd) + ' · ' + (Number(it.percent) || 0) + '%';
        return '<div class="sk-row doc-row"><span class="rk"><b>' + esc(it.node || '未命名节点') + '</b>'
          + '<em>' + esc(em) + '</em></span>'
          + '<span class="rv">' + domStatusTag(it) + '</span></div>';
      }).join('');
    }
  }

  setOv(el, 's45-hint', S45.items.length
    ? ('本组 ' + S45.items.length + ' 张变更单：待审批 ' + (sum.pending || 0) + ' / 已批准 ' + (sum.approved || 0)
      + ' / 已驳回 ' + (sum.rejected || 0) + '。已审批的单据按钮消失，只留结论与意见。')
    : (S45.legacy ? '账套已绑定但暂无变更单。' : domLegacyHint('变更数据')));
}

/** 进入 / 退出编辑态：填表单、切文案、清错误 */
function setEditS45(el, id) {
  S45.editId = String(id || '');
  const t = $('#s45-title', el); const r = $('#s45-reason', el);
  const a = $('#s45-amount', el); const d = $('#s45-days', el);
  const c = S45.editId ? S45.items.filter(function (x) { return x.id === S45.editId; })[0] : null;
  if (t) t.value = c ? String(c.title || '') : '';
  if (r) r.value = c ? String(c.reason || '') : '';
  if (a) a.value = c && Number(c.deltaAmount) ? String(Number(c.deltaAmount)) : '';
  if (d) d.value = c && Number(c.deltaDays) ? String(Number(c.deltaDays)) : '';
  showErr($('#s45-err', el), '');
  // 只重画表单相关文案与按钮态：不重新请求，避免点「编辑」时整屏闪一次加载
  renderS45(el, S45.group || { name: '', status: '', statusLabel: '' }, S45.roleLabel || S45.role);
}

async function saveS45(el) {
  if (S45.busy) return;
  if (S45.mode !== 'ok') return;   // loading 兜底
  const errBox = $('#s45-err', el);
  const btn = $('#s45-create', el);
  const title = String(($('#s45-title', el) || {}).value || '').trim();
  const reason = String(($('#s45-reason', el) || {}).value || '').trim();
  const amountRaw = String(($('#s45-amount', el) || {}).value || '').trim();
  const daysRaw = String(($('#s45-days', el) || {}).value || '').trim();

  // 前端先挡：后端 title / reason 必填，空提交只会换回一条 400
  if (!title) { showErr(errBox, '请填写变更标题（后端必填 title）'); return; }
  if (!reason) { showErr(errBox, '请填写变更原因（后端必填 reason）'); return; }
  const body = { title: title, reason: reason };
  if (amountRaw !== '') {
    if (!Number.isFinite(Number(amountRaw))) { showErr(errBox, '增减金额必须是数字（后端 INVALID_AMOUNT）'); return; }
    body.deltaAmount = Number(amountRaw);
  }
  if (daysRaw !== '') {
    if (!Number.isFinite(Number(daysRaw))) { showErr(errBox, '增减工期必须是数字（后端 INVALID_AMOUNT）'); return; }
    body.deltaDays = Number(daysRaw);
  }
  if (!S45.legacy) { showErr(errBox, domLegacyHint('变更数据') + '：提交会被后端拒绝'); return; }

  S45.busy = true;
  busyBtn(btn, true, S45.editId ? '保存中…' : '提交中…');
  showErr(errBox, '');
  try {
    if (S45.editId) {
      await api('/api/changes/' + encodeURIComponent(S45.editId), { method: 'PUT', body: body });
      toast('变更单已修改 ' + S45.editId);
    } else {
      // projectId 走 query：后端 POST /api/changes 从 query 或 body 取，两者都认
      await api('/api/changes', { method: 'POST', query: { projectId: S45.code }, body: body });
      toast('变更单已提交，等待业主 / 监理审批');
    }
    S45.busy = false;
    busyBtn(btn, false);
    setEditS45(el, '');
    await loadS45(el, S45.code);
  } catch (e) {
    S45.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, (S45.editId ? '修改失败：' : '提交失败：') + ((e && e.message) || errText(e)));
  }
}

async function decideS45(el, action) {
  if (S45.busy) return;
  if (S45.mode !== 'ok') return;   // loading 兜底
  const errBox = $('#s45-err', el);
  const btn = $('#s45-' + (action === 'APPROVE' ? 'approve' : 'reject'), el);
  const id = String(($('#s45-pick', el) || {}).value || '');
  const note = String(($('#s45-note', el) || {}).value || '').trim();

  if (!id) { showErr(errBox, '当前没有待审批单据'); return; }
  // 驳回必填意见：前端先挡，一次无意义的 400 都不发
  if (action === 'REJECT' && !note) {
    showErr(errBox, '驳回必须填写审批意见（后端 DECISION_NOTE_REQUIRED）：否则提出人不知道该改什么');
    return;
  }

  S45.busy = true;
  busyBtn(btn, true, action === 'APPROVE' ? '批准中…' : '驳回中…');
  showErr(errBox, '');
  try {
    await api('/api/v2/changes/' + encodeURIComponent(id) + '/flow', {
      method: 'POST',
      body: { action: action, note: note },
    });
    toast(action === 'APPROVE' ? ('已批准 ' + id) : ('已驳回 ' + id));
    const n = $('#s45-note', el);
    if (n) n.value = '';
  } catch (e) {
    S45.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    // 409 CHANGE_ALREADY_DECIDED / 403 PERMISSION_DENIED 原文透传：是谁被拒、为什么被拒都在文案里
    showErr(errBox, '审批失败：' + ((e && e.message) || errText(e)));
    await loadS45(el, S45.code);
    return;
  }
  S45.busy = false;
  busyBtn(btn, false);
  await loadS45(el, S45.code);   // 回读：结论与意见以后端为准
}

// ============================================================
// 工具条 / 键盘 / 骨架按钮
// ============================================================
if (elPrev) elPrev.addEventListener('click', function () { step(-1); });
if (elNext) elNext.addEventListener('click', function () { step(1); });

if (elJump) {
  // 初次按「未取到准入表」构建全量（allowedScreens === null 时不过滤），
  // 登录成功后由 loadAllowedScreens() 重建过滤版。
  syncJumpOptions();
  elJump.addEventListener('change', function () {
    if (elJump.value) go(elJump.value);
    elJump.blur();
  });
}

// 启动时若已有 token（刷新页面），先取一次准入表再渲染首屏，
// 否则首屏可能停在无权屏上。失败不阻塞。
if (getToken()) loadAllowedScreens();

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

// ============================================================
// 屏 30 / 31 / 41 / 43 / 44：预算窗口商议 · 停组 · 三色灯
// ------------------------------------------------------------
// 三条贯穿五屏的口径（均在屏上显式写出，不靠用户猜）：
//   ① 能力判断不硬编码角色表：席位 / 写矩阵 / 计划类型一律读 GET /api/meta 与窗口 seatRoles；
//      ADMIN 是平台级常量（与屏 08/28/40 的 GROUP_TRANSITION_ROLES 同源），不是业务角色表。
//   ② 金额只做「展示级差值与格式化」，生效金额永远取后端 amountTotal（档位 × 面积），
//      迭代 / 初估都不改它。
//   ③ 灯色一律用后端下发的 light / worstLight，前端不重算（后端 trafficLightOf 是唯一实现）。
// ============================================================

function isPlatformAdmin(role) {
  return String(role || '') === 'ADMIN';
}

/** 错误 → '标签：后端原文（HTTP xxx · ERRCODE）'，后端 message 一律原文透传，不翻译 */
function errLine(label, e) {
  const msg = (e && e.message) || errText(e);
  const bits = [];
  if (e && e.status) bits.push('HTTP ' + e.status);
  if (e && e.code) bits.push(String(e.code));
  return (label ? label + '：' : '') + msg + (bits.length ? '（' + bits.join(' · ') + '）' : '');
}

// ---------- 三色灯（light 只有四态，GREY=已完成，不是异常） ----------
const SK_LIGHT = {
  GREEN: { dot: 'green', word: '绿灯', desc: '正常推进', cls: 'green', tag: 'green' },
  AMBER: { dot: 'amber', word: '黄灯', desc: '临期预警', cls: 'amber', tag: 'amber' },
  RED: { dot: 'red', word: '红灯', desc: '逾期未完工', cls: 'red', tag: 'red' },
  GREY: { dot: '', word: '灰灯', desc: '已完成', cls: '', tag: 'line' },
};

function lightOf(light) { return SK_LIGHT[String(light || '')] || SK_LIGHT.GREY; }

function lightTag(light) {
  const m = lightOf(light);
  return '<span class="tag ' + m.tag + '">' + esc(m.word) + '</span>';
}

/** 卡片行：tl-item + 圆点 + 标题/副标题 + 右侧灯标签（样式全部取自 screens.css，未新增 css 文件） */
function lightRow(light, title, sub, right) {
  const m = lightOf(light);
  return '<div class="tl-item ' + m.cls + '" data-light="' + esc(String(light || '')) + '">'
    + '<span class="tl-dot ' + m.dot + '"></span>'
    + '<span class="grow"><span class="tn">' + esc(title || '未命名节点') + '</span>'
    + '<span class="ts">' + esc(sub || '') + '</span></span>'
    + (right || lightTag(light))
    + '</div>';
}

/** week-cards 的 status：后端当前只会产出 DONE / BEHIND / ON_TRACK（AHEAD / NOT_STARTED 判据未定） */
const SK_CARD_STATUS = { DONE: '已完成', BEHIND: '逾期未完工', ON_TRACK: '按计划' };

function cardStatusLabel(s) {
  const k = String(s || '');
  return SK_CARD_STATUS[k] || (k || '—');
}

// ---------- 预算窗口与档位（屏 30 / 31 共用，不各写一份） ----------
async function budgetWindowOf(code, windowType) {
  const r = await api('/api/v2/budget/windows', { query: { projectId: code } });
  const items = Array.isArray(r && r.items) ? r.items : [];
  let hit = null;
  for (let i = 0; i < items.length; i += 1) {
    if (String(items[i].windowType || '') === String(windowType)) hit = items[i];
  }
  return { all: items, win: hit };
}

async function budgetTiers() {
  const r = await api('/api/v2/budget/tiers');
  const list = Array.isArray(r && r.tiers) ? r.tiers : [];
  const map = {};
  list.forEach(function (t) { map[String(t.key || '')] = t; });
  return { list: list, map: map };
}

function tierText(tiers, key) {
  const t = tiers && tiers.map ? tiers.map[String(key || '')] : null;
  if (!t) return key ? esc(String(key)) + '（元数据缺失）' : '未定档';
  return t.label + ' · ' + String(t.key);
}

/** meta.planKinds 只下发 key（无 label），这里补展示名；未知 key 原样显示，便于暴露新枚举 */
const SK_PLAN_KIND = {
  CONSTRUCTION_SCHEDULE: '施工进度计划',
  CONSTRUCTION_SCHEME: '施工方案',
  MATERIAL_PLAN: '材料计划',
  START_REPORT: '开工报告',
};

function planKindLabel(kind) {
  const k = String(kind || '');
  return SK_PLAN_KIND[k] || (k || '—');
}

/** 组的两维度：生命周期 status + 冻结态 groupStatus（停组只写后者） */
function groupFrozen(g) { return String((g && g.groupStatus) || '') === 'SUSPENDED'; }

function groupLifecycleTag(g) {
  const st = String((g && g.status) || '');
  let cls = 'line';
  if (st === 'ACTIVE') cls = 'blue';
  else if (st === 'COMPLETED' || st === 'WARRANTY') cls = 'amber';
  else if (st === 'CLOSED') cls = 'line';
  else if (st === 'DRAFT') cls = 'line';
  return '<span class="tag ' + cls + '">' + esc((g && g.statusLabel) || st || '—') + '</span>';
}

function groupFrozenTag(g) {
  return groupFrozen(g)
    ? '<span class="tag red">已停组</span>'
    : '<span class="tag green">未冻结</span>';
}

// ============================================================
// 屏 30 · 设计提资与 AI 初估（POST /api/v2/budget/window/{code}/estimate）
// ------------------------------------------------------------
// 三个必须说在屏上的事实：
//   ① 前置：窗口必须已定档（tierKey 非空），否则 409 TIER_NOT_SET —— 定档在屏 29，由业主做；
//   ② 初估单价（980/1800/2450）≠ 定档目标单价（920/1720/2300），并排给出差额；
//   ③ 同一 tierKey + area 重算返回 changed:false → 提示「数值未变化」，不是「已重新计算」。
// 另外 CONFIRMED / SPLIT / LOCKED 窗口会被守卫 409 WINDOW_LOCKED（设计意图，不是故障）。
// ============================================================
const S30 = {
  seq: 0, bound: false, meta: null, role: '', me: '', groups: [], code: '',
  mode: 'loading', win: null, tiers: { list: [], map: {} },
  drawings: [], plans: [], estimate: null, changedNote: '', busy: false,
};

function enterS30(el) {
  if (!el) return;
  if (!S30.bound) {
    S30.bound = true;
    const reload = $('#s30-reload', el);
    if (reload) reload.addEventListener('click', function () { loadS30(el); });
    const est = $('#s30-estimate', el);
    if (est) est.addEventListener('click', function () { runEstimate(el); });
    // 面积输入框变化后立刻重算门禁：s30Gate 会读这个框（窗口面积为空时，填了正数就不该再拦），
    // 若只在 renderS30 时算一次，用户填完面积按钮仍是灰的 —— 等于把门禁变成一个死锁。
    // 只在 mode==='ok' 时刷：加载中/无权限时 main 区是隐藏的，不该被这个事件改写文案。
    // S30.busy 时直接返回：计算中按钮由 busyBtn 接管（文案「计算中…」+ 禁用），
    // 这里再刷一次会把按钮重新 enable 却留着「计算中…」，纯视觉不一致。
    const areaInput = $('#s30-area-input', el);
    if (areaInput) {
      areaInput.addEventListener('input', function () {
        if (S30.busy) return;
        if (S30.mode === 'ok') applyS30Gate(el);
      });
    }
    const up = $('#s30-upload', el);
    if (up) up.addEventListener('click', function () { uploadS30(el); });
  }
  loadS30(el);
}

function s30Visible(el, perm, main) {
  const p = $('#s30-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s30-main', el);
  if (m) m.hidden = !main;
}

async function loadS30(el, keepCode) {
  const seq = ++S30.seq;
  S30.mode = 'loading';
  s30Visible(el, false, true);
  fillOv(el, ['s30-g-name', 's30-g-tag', 's30-tier', 's30-area', 's30-win-state', 's30-role',
    's30-draw-head', 's30-draw-note', 's30-est-head', 's30-p-initial', 's30-p-target', 's30-p-diff',
    's30-est-state', 's30-est-total', 's30-est-basis', 's30-est-at', 's30-est-note',
    's30-seg-basic', 's30-seg-material', 's30-seg-labor', 's30-seg-other', 's30-hint'], '加载中…');
  ['s30-drawings', 's30-plans'].forEach(function (k) {
    const b = $('[data-ov-rows="' + k + '"]', el);
    if (b) b.innerHTML = emptyRow('加载中…');
  });
  showErr($('#s30-err', el), '');
  const st0 = $('.status .st-right', el);
  if (st0) st0.textContent = '加载中…';

  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S30.seq) return;
    S30.meta = meta;
    S30.role = String(((meRes || {}).user || {}).role || '');
    S30.me = String(((meRes || {}).user || {}).id || '');
    S30.groups = groups;

    if (!groups.length) {
      S30.mode = 'nogroup';
      s30Visible(el, false, false);
      setOv(el, 's30-hint', '空态：当前账号没有可见项目组，没有预算窗口可初估。');
      const st1 = $('.status .st-right', el);
      if (st1) st1.textContent = '空 · 无可见项目组';
      return;
    }

    let code = keepCode || S30.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    S30.code = code;
    fillGroupPickerShort($('#s30-group', el), groups, code, function (v) {
      S30.estimate = null; S30.changedNote = '';
      loadS30(el, v);
    });

    const tiers = await budgetTiers();
    const bw = await budgetWindowOf(code, 'eng_budget');
    const dw = await fetchAllPaged('/api/archives', { projectId: code, type: 'drawings' })
      .catch(function (e) { return { items: [], error: e }; });
    const pl = await fetchAllPaged('/api/flow/plans', { projectId: code })
      .catch(function (e) { return { items: [], error: e }; });
    if (seq !== S30.seq) return;

    S30.tiers = tiers;
    S30.win = bw.win;
    S30.drawings = Array.isArray(dw.items) ? dw.items : [];
    S30.plans = Array.isArray(pl.items) ? pl.items : [];
    S30.mode = 'ok';
    renderS30(el);
    const st2 = $('.status .st-right', el);
    if (st2) st2.textContent = '实时 · ' + code + ' · ' + tierText(tiers, bw.win && bw.win.tierKey);
  } catch (e) {
    if (seq !== S30.seq) return;
    if (e && e.status === 401) return;
    if (e && e.status === 403) {
      S30.mode = 'perm';
      s30Visible(el, true, false);
      setOv(el, 's30-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
        + '（HTTP ' + (e.status || '') + ' ' + (e.code || '') + ' · 当前角色 ' + metaRoleLabel(S30.meta, S30.role) + '）');
      const st3 = $('.status .st-right', el);
      if (st3) st3.textContent = '无权限 · ' + (S30.role || '');
      return;
    }
    S30.mode = 'fail';
    s30Visible(el, false, false);
    setOv(el, 's30-hint', '加载失败：' + ((e && e.message) || errText(e)));
    showErr($('#s30-err', el), errLine('加载失败', e));
    const st4 = $('.status .st-right', el);
    if (st4) st4.textContent = '加载失败';
  }
}

/**
 * 初估前置门禁：tierKey 缺失 / 窗口面积为空 / 窗口已确认，都在这里给出「为什么点不了」。
 *
 * @param {object|null} win  GET /budget/windows 给的窗口投影
 * @param {Element} [el]     本屏根节点；用于读「本次初估面积」输入框（见下）
 */
function s30Gate(win, el) {
  if (!win) {
    return { blocked: true, text: '本组工程预算窗口尚未创建（GET /budget/windows 返回 exists:false），没有可初估的对象。'
      + '需先在屏 28 / 29 建立并定档工程预算窗口。' };
  }
  const status = String(win.status || '');
  if (!win.tierKey) {
    return { blocked: true, text: '窗口尚未定档（tierKey 为空），没有档位单价就算不出初估。'
      + '请先由业主在屏 29「三档预算方案与定档」定档，再回到本屏（后端会返回 409 TIER_NOT_SET）。' };
  }
  // 后端还有第四道拦截：400 INVALID_AREA —— 入参 area 无效**且**窗口 area 为空。
  // 它发生在定档之后，所以必须放在 tierKey 判断之后。
  // 实测路径：业主在屏 29 定档时不填面积 → 窗口 area 为 null、tierKey 有值 → 走到这里。
  // 【为什么不无条件拦】后端取「入参优先，否则窗口既有面积」（engine.js:5942-5947）：
  // 用户在本屏填了合法正数时后端算得出来，此时若还禁用按钮就是**新增**一个 bug ——
  // 挡掉一次本该成功的操作。所以这里要读面积输入框，只在「窗口无面积且用户也没填」时拦。
  // 判据用 `!(Number(x) > 0)` 而不是 `!x`：后者对 0 与 NaN 都为真，但语义模糊，
  // 也无法区分「面积 0」和「面积字符串拼错」。
  if (!(Number(win.area) > 0)) {
    const typedRaw = el ? String((($('#s30-area-input', el) || {}).value) || '').trim() : '';
    const typed = Number(typedRaw);
    if (!(typedRaw !== '' && Number.isFinite(typed) && typed > 0)) {
      return { blocked: true, text: '窗口已定档但面积为空：后端算不出初估（400 INVALID_AREA）。'
        + '请在上方「本次初估面积」填一个正数后点击计算，或由业主在屏 29 补录实测面积。' };
    }
  }
  // 【与后端的顺序差异，已知且无害】后端先判 status 后判 area（engine.js:5924 → 5939），
  // 所以「CONFIRMED 且面积为空」这种手改数据在后端返回的是 WINDOW_LOCKED，
  // 而这里会先命中上面那条「面积为空」。二者都拦，只是文案不同；
  // 正常流程下不可能出现该组合（出稿要求 area>0 且会回写 win.area），故不为它加分支。
  if (['CONFIRMED', 'SPLIT', 'LOCKED'].indexOf(status) >= 0) {
    return { blocked: true, text: '窗口当前为「' + ((win.statusLabel) || status) + '」：后端守卫对 estimate 返回 409 WINDOW_LOCKED。'
      + '这是设计意图——已确认的金额旁边不该再出现一个「初估」，否则用户无从判断哪个作数。'
      + '要改金额，需由业主在屏 29 发起重议（回到预算中）后再算 / 再议。' };
  }
  return { blocked: false, text: '' };
}

/**
 * 把 s30Gate 的结论刷到界面上（提示条 + 按钮禁用态），并回传 gate 供调用方写文案。
 *
 * 抽成独立函数的原因：有两处必须调用 —— renderS30（数据加载完）与面积输入框的 input 事件
 * （窗口面积为空时，用户一填上正数就该立刻解锁按钮）。若只在渲染时算一次，
 * 按钮会一直灰着直到下次重新加载，门禁就变成了死锁。
 *
 * @param {Element} el 本屏根节点
 * @returns {{blocked: boolean, text: string}}
 */
function applyS30Gate(el) {
  const gate = s30Gate(S30.win, el);
  const gateBox = $('#s30-gate', el);
  if (gateBox) gateBox.hidden = !gate.blocked;
  if (gate.blocked) setOv(el, 's30-gate-text', gate.text);
  const estBtn = $('#s30-estimate', el);
  if (estBtn) {
    estBtn.disabled = !!gate.blocked;
    if (gate.blocked) estBtn.classList.add('disabled');
    else estBtn.classList.remove('disabled');
  }
  return gate;
}

function renderS30(el) {
  if (S30.mode !== 'ok') return;
  s30Visible(el, false, true);

  const g = S30.groups.filter(function (x) { return x.code === S30.code; })[0] || {};
  setOv(el, 's30-g-name', g.name || S30.code || '未命名项目组');
  const gt = $('[data-ov="s30-g-tag"]', el);
  if (gt) gt.innerHTML = groupLifecycleTag(g) + ' ' + groupFrozenTag(g);

  const win = S30.win;
  const t = win && win.tierKey ? S30.tiers.map[String(win.tierKey)] : null;
  setOv(el, 's30-tier', win ? tierText(S30.tiers, win.tierKey) : '无窗口');
  const area = win && win.area != null ? Number(win.area) : null;
  setOv(el, 's30-area', area ? fmtNum(area) + ' ㎡（' + (win.amountBasis === 'tier_default' ? '按该档参考面积，未实测' : '实测') + '）' : '未填写面积');
  setOv(el, 's30-win-state', win ? ((win.statusLabel || win.status || '—') + (win.exists ? '' : '（未创建）')) : '无窗口');
  setOv(el, 's30-role', metaRoleLabel(S30.meta, S30.role)
    + (isPlatformAdmin(S30.role) ? ' · 平台管理员可代算' : ' · 初估归口：本组 AI 预算员 / 设计'));

  const gate = applyS30Gate(el);

  // ---- 设计提资 ----
  setOv(el, 's30-draw-head', S30.drawings.length + ' 张施工图 · ' + S30.plans.length + ' 份计划');
  const dwBox = $('[data-ov-rows="s30-drawings"]', el);
  if (dwBox) {
    if (!S30.drawings.length) {
      dwBox.innerHTML = '<div class="sk-row"><span class="rk">本组还没有施工图档案</span>'
        + '<span class="rv"><span class="ph-load">archives?type=drawings 返回 0 条</span></span></div>';
    } else {
      dwBox.innerHTML = S30.drawings.slice(0, 6).map(function (a) {
        const bits = [arcState(a), a.version || 'v1', fmtLocalDate(a.createdAt)].filter(Boolean).join(' · ');
        return '<div class="sk-row"><span class="rk"><b>' + esc(a.title || '未命名图纸') + '</b><em>' + esc(bits) + '</em></span>'
          + '<span class="rv"><span class="tag line">' + esc(a.type || 'drawings') + '</span></span></div>';
      }).join('');
    }
  }
  const plBox = $('[data-ov-rows="s30-plans"]', el);
  if (plBox) {
    if (!S30.plans.length) {
      plBox.innerHTML = '<div class="sk-row"><span class="rk">本组还没有计划 / 方案</span>'
        + '<span class="rv"><span class="ph-load">plans 返回 0 条（不伪造「工程量清单初稿」）</span></span></div>';
    } else {
      plBox.innerHTML = S30.plans.slice(0, 6).map(function (p) {
        const bits = [planKindLabel(p.kind), p.version || 'v1', fmtLocalDate(p.createdAt)].join(' · ');
        return '<div class="sk-row"><span class="rk"><b>' + esc(p.title || '未命名计划') + '</b><em>' + esc(bits) + '</em></span>'
          + '<span class="rv"><span class="tag ' + (String(p.status) === 'DRAFT' ? 'line' : 'blue') + '">'
          + esc(p.status || '—') + '</span></span></div>';
      }).join('');
    }
  }
  const canUp = roleCanWriteType(S30.meta, S30.role, 'drawings');
  const upBtn = $('#s30-upload', el);
  if (upBtn) {
    upBtn.disabled = !canUp;
    if (canUp) upBtn.classList.remove('disabled');
    else upBtn.classList.add('disabled');
  }
  setOv(el, 's30-draw-note', canUp
    ? '可上传：meta.archiveWriteRoles.drawings 含当前角色（' + S30.role + '）。文件走 POST /api/files/upload，category=DOC、refType=drawings。'
    : '不可上传：meta.archiveWriteRoles.drawings = [' + writeRolesOf(S30.meta, 'drawings').join(' / ') + ']，当前角色 '
      + S30.role + ' 不在其中（后端同口径 403）。');

  // ---- 单价对比 ----
  if (t) {
    setOv(el, 's30-p-initial', fmtMoney2(t.unitPriceInitial) + ' /㎡');
    setOv(el, 's30-p-target', fmtMoney2(t.unitPriceTarget) + ' /㎡');
    const diff = Number(t.unitPriceInitial) - Number(t.unitPriceTarget);
    setOv(el, 's30-p-diff', diff > 0
      ? '初估高 ' + fmtMoney2(diff) + ' /㎡（按 ' + fmtNum(area || t.baseArea) + ' ㎡ 约多 '
        + fmtMoney2(diff * Number(area || t.baseArea)) + '）'
      : '初估低于目标价 ' + fmtMoney2(Math.abs(diff)) + ' /㎡');
  } else {
    setOv(el, 's30-p-initial', '待定档后可知');
    setOv(el, 's30-p-target', '待定档后可知');
    setOv(el, 's30-p-diff', '—');
  }

  // ---- 初估结果 ----
  const est = S30.estimate;
  setOv(el, 's30-est-head', est ? '已按 ' + fmtNum(est.area) + ' ㎡ 初估' : '尚未初估');
  if (est) {
    setOv(el, 's30-est-state', '初估已就绪');
    setOv(el, 's30-est-total', fmtMoney2(est.amountTotal));
    setOv(el, 's30-est-basis', '初估单价 ' + fmtMoney2(est.unitPrice) + ' /㎡ × ' + fmtNum(est.area) + ' ㎡ · 档位 '
      + tierText(S30.tiers, est.tierKey));
    setOv(el, 's30-est-at', fmtLocalDT(est.at) + ' · ' + (est.by || '—'));
    const seg = est.segments || {};
    setOv(el, 's30-seg-basic', fmtMoney(seg.basic, true));
    setOv(el, 's30-seg-material', fmtMoney(seg.material, true));
    setOv(el, 's30-seg-labor', fmtMoney(seg.labor, true));
    setOv(el, 's30-seg-other', fmtMoney(seg.other, true));
    setOv(el, 's30-est-note', S30.changedNote || '初估是提资阶段的参考上限，不是合同金额；生效金额仍看窗口档位 × 面积。');
  } else {
    setOv(el, 's30-est-state', gate.blocked ? '前置未满足' : '待计算');
    setOv(el, 's30-est-total', '—');
    setOv(el, 's30-est-basis', '—');
    setOv(el, 's30-est-at', '—');
    ['s30-seg-basic', 's30-seg-material', 's30-seg-labor', 's30-seg-other'].forEach(function (k) { setOv(el, k, '—'); });
    setOv(el, 's30-est-note', gate.blocked
      ? '前置未满足，四段金额暂无可算依据。'
      : '点上方「按当前档位算初估」才会产生 w.estimate；本屏不预填任何估算数字。');
  }

  setOv(el, 's30-hint', '当前窗口：' + tierText(S30.tiers, win && win.tierKey)
    + ' · ' + (win && win.area ? fmtNum(win.area) + ' ㎡' : '面积未填')
    + ' · 生效金额 ' + (win && win.amountTotal != null ? fmtMoney2(win.amountTotal) : '未定档，无金额')
    + '。初估与定档价并排展示，避免把两套单价混成一个数。');
}

async function runEstimate(el) {
  if (S30.busy) return;
  const errBox = $('#s30-err', el);
  const btn = $('#s30-estimate', el);
  const areaRaw = String((($('#s30-area-input', el) || {}).value) || '').trim();
  const body = {};
  if (areaRaw) {
    const n = Number(areaRaw);
    if (!Number.isFinite(n) || n <= 0) { showErr(errBox, '本次初估面积必须为正数（单位 ㎡）'); return; }
    body.area = n;
  }
  S30.busy = true;
  busyBtn(btn, true, '计算中…');
  showErr(errBox, '');
  try {
    const r = await api('/api/v2/budget/window/' + encodeURIComponent(S30.code) + '/estimate', { method: 'POST', body: body });
    S30.estimate = (r && r.estimate) || null;
    if (r && r.window) {
      S30.win = Object.assign({}, S30.win || {}, {
        area: r.window.area, status: r.window.status, tierKey: r.window.tierKey,
        updatedAt: r.window.updatedAt,
      });
    }
    S30.changedNote = (r && r.changed === false)
      ? '数值未变化：同一档位 + 同一面积重算，结果与上次完全一致，后端未写新记录、未刷审计（changed:false）。'
      : '已重算并落库 w.estimate（审计记一条 BUDGET_ESTIMATE；窗口 status / tierKey 未变）。';
    toast((r && r.changed === false) ? '数值未变化' : '初估已更新');
    renderS30(el);
  } catch (e) {
    if (e && e.status === 401) { S30.busy = false; busyBtn(btn, false); applyS30Gate(el); return; }
    showErr(errBox, errLine('初估未完成', e));
    setOv(el, 's30-est-note', '后端拒绝原文：' + ((e && e.message) || errText(e))
      + '（HTTP ' + (e && e.status) + ' ' + (e && e.code) + '）');
  }
  S30.busy = false;
  busyBtn(btn, false);
  // 【收尾必须最后刷一次门禁】busyBtn(false) 会无条件把按钮 enable（它不认识 gate），
  // 所以上面 setOv 里若有遗留的"计算中…"文案、或用户在 busy 期间清空了面积输入框，
  // 按钮会停在「可点但与当前输入不符」的状态 —— 点下去只会换来一次 400。
  // 放在 busyBtn(false) 之后，保证按钮最终态由 gate 唯一决定。
  applyS30Gate(el);
}

async function uploadS30(el) {
  const errBox = $('#s30-err', el);
  const btn = $('#s30-upload', el);
  const input = $('#s30-draw-file', el);
  const file = input && input.files && input.files[0];
  if (!file) { showErr(errBox, '请先选择要上传的施工图文件'); return; }
  if (file.size > 6 * 1024 * 1024) { showErr(errBox, '单文件超过 6MB（后端 FILE_TOO_LARGE）'); return; }
  busyBtn(btn, true, '上传中…');
  showErr(errBox, '');
  try {
    const base64 = await readFileBase64(file);
    const r = await api('/api/files/upload', {
      method: 'POST',
      body: {
        fileName: file.name, mime: file.type || 'application/octet-stream', size: file.size, base64: base64,
        projectId: S30.code, category: 'DOC', refType: 'drawings',
      },
    });
    const item = (r && r.item) || {};
    if (input) input.value = '';
    toast('已上传 ' + (item.id || ''));
    setOv(el, 's30-draw-note', '已上传：' + (file.name || '') + '（' + (item.id || '') + '）。'
      + '注意：附件上传不等于建档 —— 图纸档案（GET /archives?type=drawings）仍需在屏 17 建档后才出现在上方列表。');
  } catch (e) {
    if (e && e.status === 401) { busyBtn(btn, false); return; }
    showErr(errBox, errLine('上传失败', e));
  }
  busyBtn(btn, false);
}

// ============================================================
// 屏 31 · 四方商议 · 方案迭代（POST /api/v2/budget/window/{code}/iterations）
// ------------------------------------------------------------
// 两条最容易做错的：
//   ① 迭代**不改窗口生效金额**（amountTotal 恒来自档位 × 面积）→ 屏上「当前生效金额」独立成行，
//      迭代表只列「某轮提议金额」+ 与生效金额的差；
//   ② 每轮**追加不去重**：同一人连提两次就是两轮。
// 已知缺口：iterations 只在 POST 响应里下发，GET /budget/windows 不含该字段，
//   因此刷新后无法回放历史轮次 —— 本屏照实说明，不用假数据补。
// ============================================================
const S31 = {
  seq: 0, bound: false, meta: null, role: '', me: '', groups: [], code: '',
  mode: 'loading', win: null, tiers: { list: [], map: {} }, iterations: [],
  quotes: [], quoteSel: '', changes: [], busy: false, quoteBusy: false,
};

function enterS31(el) {
  if (!el) return;
  if (!S31.bound) {
    S31.bound = true;
    const reload = $('#s31-reload', el);
    if (reload) reload.addEventListener('click', function () { loadS31(el); });
    const sub = $('#s31-submit', el);
    if (sub) sub.addEventListener('click', function () { submitIteration(el); });
    const neg = $('#s31-negotiate', el);
    if (neg) neg.addEventListener('click', function () { submitNegotiate(el); });
    const qsel = $('#s31-quote', el);
    if (qsel) qsel.addEventListener('change', function () { S31.quoteSel = String(qsel.value || ''); renderS31(el); });
  }
  loadS31(el);
}

function s31Visible(el, perm, main) {
  const p = $('#s31-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s31-main', el);
  if (m) m.hidden = !main;
}

async function loadS31(el, keepCode) {
  const seq = ++S31.seq;
  S31.mode = 'loading';
  s31Visible(el, false, true);
  fillOv(el, ['s31-g-name', 's31-g-tag', 's31-tier', 's31-effective', 's31-role', 's31-round-head',
    's31-iter-head', 's31-iter-note', 's31-quote-head', 's31-quote-note-row', 's31-chg-head', 's31-hint'], '加载中…');
  ['s31-iterations', 's31-changes'].forEach(function (k) {
    const b = $('[data-ov-rows="' + k + '"]', el);
    if (b) b.innerHTML = emptyRow('加载中…');
  });
  showErr($('#s31-err', el), '');
  const st0 = $('.status .st-right', el);
  if (st0) st0.textContent = '加载中…';

  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S31.seq) return;
    S31.meta = meta;
    S31.role = String(((meRes || {}).user || {}).role || '');
    S31.me = String(((meRes || {}).user || {}).id || '');
    S31.groups = groups;

    if (!groups.length) {
      S31.mode = 'nogroup';
      s31Visible(el, false, false);
      setOv(el, 's31-hint', '空态：当前账号没有可见项目组，无方案可商议。');
      const st1 = $('.status .st-right', el);
      if (st1) st1.textContent = '空 · 无可见项目组';
      return;
    }

    let code = keepCode || S31.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    S31.code = code;
    fillGroupPickerShort($('#s31-group', el), groups, code, function (v) {
      S31.iterations = []; S31.quoteSel = '';
      loadS31(el, v);
    });

    const tiers = await budgetTiers();
    const bw = await budgetWindowOf(code, 'eng_budget');
    const quotes = await fetchAllPaged('/api/flow/quotes', { projectId: code })
      .catch(function (e) { return { items: [], error: e }; });
    const changes = await fetchAllPaged('/api/changes', { projectId: code })
      .catch(function (e) { return { items: [], error: e }; });
    if (seq !== S31.seq) return;

    S31.tiers = tiers;
    S31.win = bw.win;
    S31.quotes = Array.isArray(quotes.items) ? quotes.items : [];
    S31.changes = Array.isArray(changes.items) ? changes.items : [];
    if (!S31.quoteSel || !S31.quotes.some(function (q) { return q.id === S31.quoteSel; })) {
      S31.quoteSel = S31.quotes.length ? S31.quotes[0].id : '';
    }
    S31.mode = 'ok';
    renderS31(el);
    const st2 = $('.status .st-right', el);
    if (st2) st2.textContent = '实时 · ' + code + ' · ' + S31.iterations.length + ' 轮方案';
  } catch (e) {
    if (seq !== S31.seq) return;
    if (e && e.status === 401) return;
    if (e && e.status === 403) {
      S31.mode = 'perm';
      s31Visible(el, true, false);
      setOv(el, 's31-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
        + '（HTTP ' + (e.status || '') + ' ' + (e.code || '') + ' · 当前角色 ' + metaRoleLabel(S31.meta, S31.role) + '）');
      const st3 = $('.status .st-right', el);
      if (st3) st3.textContent = '无权限 · ' + (S31.role || '');
      return;
    }
    S31.mode = 'fail';
    s31Visible(el, false, false);
    setOv(el, 's31-hint', '加载失败：' + ((e && e.message) || errText(e)));
    showErr($('#s31-err', el), errLine('加载失败', e));
    const st4 = $('.status .st-right', el);
    if (st4) st4.textContent = '加载失败';
  }
}

/** 与屏 30 同口径的窗口门禁（未定档 / 已确认锁定），文案按「商议」语境说 */
function s31Gate(win) {
  if (!win) {
    return { blocked: true, text: '本组工程预算窗口尚未创建，没有可商议的窗口对象。' };
  }
  const status = String(win.status || '');
  if (!win.tierKey) {
    return { blocked: true, text: '窗口尚未定档（tierKey 为空）：迭代需要档位目标价作比较基准。'
      + '请先由业主在屏 29 定档，再回本屏提方案（后端 409 TIER_NOT_SET）。' };
  }
  if (['CONFIRMED', 'SPLIT', 'LOCKED'].indexOf(status) >= 0) {
    return { blocked: true, text: '窗口当前为「' + ((win.statusLabel) || status) + '」：后端对 iterations 返回 409 WINDOW_LOCKED。'
      + '已确认的金额不接受新的提议轮次——否则会留下一条永远无法落地的「待办」。'
      + '需业主在屏 29 发起重议回到预算中，才能继续议。' };
  }
  return { blocked: false, text: '' };
}

function renderS31(el) {
  if (S31.mode !== 'ok') return;
  s31Visible(el, false, true);

  const g = S31.groups.filter(function (x) { return x.code === S31.code; })[0] || {};
  setOv(el, 's31-g-name', g.name || S31.code || '未命名项目组');
  const gt = $('[data-ov="s31-g-tag"]', el);
  if (gt) gt.innerHTML = groupLifecycleTag(g) + ' ' + groupFrozenTag(g);

  const win = S31.win;
  const area = win && win.area != null ? Number(win.area) : null;
  setOv(el, 's31-tier', tierText(S31.tiers, win && win.tierKey)
    + (area ? ' · ' + fmtNum(area) + ' ㎡' : ' · 面积未填'));
  setOv(el, 's31-effective', win && win.amountTotal != null
    ? fmtMoney2(win.amountTotal) + '（' + (win.statusLabel || win.status || '—') + '）'
    : '未定档 / 无金额');
  setOv(el, 's31-role', metaRoleLabel(S31.meta, S31.role)
    + ' · 可提方案：本组业主 / 设计 / 项管 / AI 预算员' + (isPlatformAdmin(S31.role) ? ' / 平台管理员' : ''));

  const gate = s31Gate(win);
  const gateBox = $('#s31-gate', el);
  if (gateBox) gateBox.hidden = !gate.blocked;
  if (gate.blocked) setOv(el, 's31-gate-text', gate.text);
  const btn = $('#s31-submit', el);
  if (btn) {
    btn.disabled = !!gate.blocked || S31.busy;
    if (btn.disabled) btn.classList.add('disabled');
    else btn.classList.remove('disabled');
  }

  const rounds = S31.iterations.length;
  setOv(el, 's31-round-head', '已提交 ' + rounds + ' 轮 · 下一轮为第 ' + (rounds + 1) + ' 轮');

  setOv(el, 's31-iter-head', rounds ? rounds + ' 轮' : '0 轮');
  const box = $('[data-ov-rows="s31-iterations"]', el);
  if (box) {
    if (!rounds) {
      box.innerHTML = '<div class="sk-row"><span class="rk">还没有任何提议轮次</span>'
        + '<span class="rv"><span class="ph-load">提交后此处按轮次列出</span></span></div>';
    } else {
      const base = win && win.amountTotal != null ? Number(win.amountTotal) : null;
      box.innerHTML = S31.iterations.map(function (it) {
        const diff = base == null ? null : Number(it.amountTotal) - base;
        const diffTxt = diff == null ? '无基准'
          : (diff === 0 ? '与生效金额一致' : (diff > 0 ? '高 ' : '低 ') + fmtMoney2(Math.abs(diff)));
        const diffCls = diff == null ? 'line' : (diff > 0 ? 'amber' : (diff < 0 ? 'green' : 'line'));
        return '<div class="sk-row" data-round="' + esc(it.round) + '">'
          + '<span class="rk"><b>第 ' + esc(it.round) + ' 轮 · ' + fmtMoney2(it.unitPrice) + ' /㎡</b>'
          + '<em>' + esc(metaRoleLabel(S31.meta, it.byRole) + ' · ' + (it.by || '—') + ' · ' + fmtLocalDT(it.at)) + '</em>'
          + '<em>' + esc(it.note || '') + '</em></span>'
          + '<span class="rv">' + fmtMoney2(it.amountTotal)
          + '<br><span class="tag ' + diffCls + '">' + esc(diffTxt) + '</span></span></div>';
      }).join('');
    }
  }
  setOv(el, 's31-iter-note', '基准 = 当前生效金额 ' + (win && win.amountTotal != null ? fmtMoney2(win.amountTotal) : '—')
    + '（档位目标单价 × 面积）。迭代只留痕、不改这一行。'
    + '已知：iterations 仅随 POST 响应下发，GET /budget/windows 不含该字段，刷新后无法回放历史轮次（不编造补位）。');

  // ---- 报价清单议价 ----
  setOv(el, 's31-quote-head', S31.quotes.length + ' 张报价单');
  const qsel = $('#s31-quote', el);
  if (qsel) {
    qsel.innerHTML = S31.quotes.length
      ? S31.quotes.map(function (q) {
        const r2 = Number(q.round) || 1;
        return '<option value="' + esc(q.id) + '">'
          + esc(q.id + ' · ' + (q.fromName || q.from || '—') + ' · 第 ' + r2 + ' 轮 · ' + (q.status || '—')) + '</option>';
      }).join('')
      : '<option value="">本组暂无报价单</option>';
    if (S31.quoteSel) qsel.value = S31.quoteSel;
    qsel.disabled = !S31.quotes.length;
  }
  const q = S31.quotes.filter(function (x) { return x.id === S31.quoteSel; })[0] || null;
  const negBtn = $('#s31-negotiate', el);
  if (negBtn) {
    const can = !!q && String(q.status || '') !== 'FINALIZED';
    negBtn.disabled = !can || S31.quoteBusy;
    if (negBtn.disabled) negBtn.classList.add('disabled');
    else negBtn.classList.remove('disabled');
  }
  setOv(el, 's31-quote-note-row', q
    ? ('当前报价单 ' + q.id + ' · 已到第 ' + (Number(q.round) || 1) + ' 轮 · 状态 ' + (q.status || '—')
      + (String(q.status) === 'FINALIZED' ? '（已定价，不可再议，后端 409 QUOTE_SEALED）' : '')
      + '。议价明细无 GET 端点，本轮提交后此处显示后端返回的回合号。')
    : '本组还没有报价单：需先在屏 33 拆分并发送报价清单（POST /api/flow/quotes，仅设计 / 管理员）。');

  // ---- 变更单影响 ----
  setOv(el, 's31-chg-head', S31.changes.length + ' 张');
  const cbox = $('[data-ov-rows="s31-changes"]', el);
  if (cbox) {
    cbox.innerHTML = S31.changes.length
      ? S31.changes.slice(0, 8).map(function (c) {
        const amt = (c.deltaAmount === null || c.deltaAmount === undefined) ? '无金额' : fmtMoney2(c.deltaAmount);
        return '<div class="sk-row"><span class="rk"><b>' + esc(c.title || '未命名变更') + '</b>'
          + '<em>' + esc((c.statusLabel || c.status || '—') + ' · 增减工期 ' + (Number(c.deltaDays) || 0) + ' 天') + '</em></span>'
          + '<span class="rv">' + esc(amt) + '</span></div>';
      }).join('')
      : '<div class="sk-row"><span class="rk">本组还没有变更单</span>'
        + '<span class="rv"><span class="ph-load">changes 返回 0 条</span></span></div>';
  }

  setOv(el, 's31-hint', '四方都能提方案：每轮追加不去重（同一人两次就是两轮）。'
    + '单价必填正数、说明必填 ≥2 字 —— 改了什么都不说，下一轮没人看得懂。');
}

async function submitIteration(el) {
  if (S31.busy) return;
  const errBox = $('#s31-err', el);
  const btn = $('#s31-submit', el);
  const unit = Number((($('#s31-unit', el) || {}).value || '').trim());
  const note = String((($('#s31-note', el) || {}).value) || '').trim();
  if (!Number.isFinite(unit) || unit <= 0) { showErr(errBox, '提议单价必须为正数（元/㎡）'); return; }
  if (note.length < 2) { showErr(errBox, '请填写本轮改了什么（至少 2 个字）'); return; }

  S31.busy = true;
  busyBtn(btn, true, '提交中…');
  showErr(errBox, '');
  try {
    const r = await api('/api/v2/budget/window/' + encodeURIComponent(S31.code) + '/iterations', {
      method: 'POST', body: { unitPrice: unit, note: note },
    });
    S31.iterations = Array.isArray(r && r.iterations) ? r.iterations : S31.iterations;
    if (r && r.window) {
      S31.win = Object.assign({}, S31.win || {}, {
        area: r.window.area, status: r.window.status, tierKey: r.window.tierKey,
      });
    }
    const input = $('#s31-unit', el); if (input) input.value = '';
    const ninput = $('#s31-note', el); if (ninput) ninput.value = '';
    toast('已提交第 ' + ((r && r.round) || S31.iterations.length) + ' 轮方案');
    renderS31(el);
  } catch (e) {
    if (e && e.status === 401) { S31.busy = false; busyBtn(btn, false); return; }
    showErr(errBox, errLine('提交失败', e));
  }
  S31.busy = false;
  busyBtn(btn, false);
  renderS31(el);
}

async function submitNegotiate(el) {
  if (S31.quoteBusy) return;
  const errBox = $('#s31-err', el);
  const btn = $('#s31-negotiate', el);
  const q = S31.quotes.filter(function (x) { return x.id === S31.quoteSel; })[0];
  if (!q) { showErr(errBox, '请先选择一张报价单'); return; }
  const note = String((($('#s31-quote-note', el) || {}).value) || '').trim();
  if (note.length < 2) { showErr(errBox, '请填写本轮议价说明（至少 2 个字）'); return; }

  S31.quoteBusy = true;
  busyBtn(btn, true, '提交中…');
  showErr(errBox, '');
  try {
    const r = await api('/api/flow/quotes/' + encodeURIComponent(q.id) + '/negotiate', {
      method: 'POST', body: { round: (Number(q.round) || 1) + 1, content: note },
    });
    const round = (r && r.round) || (Number(q.round) || 1) + 1;
    q.round = round; q.status = 'NEGOTIATING';
    const ninput = $('#s31-quote-note', el); if (ninput) ninput.value = '';
    setOv(el, 's31-quote-note-row', '已提交报价 ' + q.id + ' 第 ' + round + ' 轮议价（POST /quote/{id}/negotiate 返回 round=' + round + '）。'
      + '议价明细无 GET 端点，界面不编造历史回合内容。');
    toast('已提交第 ' + round + ' 轮议价');
    renderS31(el);
  } catch (e) {
    if (e && e.status === 401) { S31.quoteBusy = false; busyBtn(btn, false); return; }
    showErr(errBox, errLine('议价提交失败', e));
  }
  S31.quoteBusy = false;
  busyBtn(btn, false);
}

// ============================================================
// 屏 41 · 未签约 · 停组与禁登（suspend / resume 仅 ADMIN）
// ------------------------------------------------------------
// 三件事必须在屏上说清：
//   ① 本屏角色是 PMA → 停组 / 恢复按钮置灰并说明「停组由平台管理员执行」；
//   ② 停组写 groupStatus、不动 status → 显示「施工中 · 已停组」两个维度；
//   ③ 停组期间写操作 403 GROUP_SUSPENDED → 用一次真实读请求把错误码摆出来，解释「点了没反应」。
// 未签约名单来源：GET /flow/contracts?type=labor_agreement，前端只做 status!=='SIGNED' 过滤。
// ============================================================
const S41 = {
  seq: 0, bound: false, meta: null, role: '', me: '', groups: [], code: '',
  mode: 'loading', group: null, contracts: [], members: [], probe: '', busy: false,
};

function enterS41(el) {
  if (!el) return;
  if (!S41.bound) {
    S41.bound = true;
    const reload = $('#s41-reload', el);
    if (reload) reload.addEventListener('click', function () { loadS41(el); });
    const sus = $('#s41-suspend', el);
    if (sus) sus.addEventListener('click', function () { doSuspend(el); });
    const res = $('#s41-resume', el);
    if (res) res.addEventListener('click', function () { doResume(el); });
  }
  loadS41(el);
}

function s41Visible(el, perm, main) {
  const p = $('#s41-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s41-main', el);
  if (m) m.hidden = !main;
}

async function loadS41(el, keepCode) {
  const seq = ++S41.seq;
  S41.mode = 'loading';
  s41Visible(el, false, true);
  fillOv(el, ['s41-g-name', 's41-g-tag', 's41-life', 's41-freeze', 's41-two-dim', 's41-role',
    's41-k-unsigned', 's41-k-signed', 's41-k-con', 's41-list-head', 's41-list-note',
    's41-op-head', 's41-op-note', 's41-probe', 's41-hint'], '加载中…');
  ['s41-unsigned'].forEach(function (k) {
    const b = $('[data-ov-rows="' + k + '"]', el);
    if (b) b.innerHTML = emptyRow('加载中…');
  });
  showErr($('#s41-err', el), '');
  const st0 = $('.status .st-right', el);
  if (st0) st0.textContent = '加载中…';

  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S41.seq) return;
    S41.meta = meta;
    S41.role = String(((meRes || {}).user || {}).role || '');
    S41.me = String(((meRes || {}).user || {}).id || '');
    S41.groups = groups;

    if (!groups.length) {
      S41.mode = 'nogroup';
      s41Visible(el, false, false);
      setOv(el, 's41-hint', '空态：当前账号没有可见项目组，无停组信息可读。');
      const st1 = $('.status .st-right', el);
      if (st1) st1.textContent = '空 · 无可见项目组';
      return;
    }

    let code = keepCode || S41.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    S41.code = code;
    fillGroupPickerShort($('#s41-group', el), groups, code, function (v) { loadS41(el, v); });

    const detail = await api('/api/groups/' + encodeURIComponent(code));
    const ctr = await fetchAllPaged('/api/flow/contracts', { projectId: code, type: 'labor_agreement' })
      .catch(function (e) { return { items: [], error: e }; });
    const members = await loadGroupMembers(code);
    if (seq !== S41.seq) return;

    S41.group = (detail && detail.item) || {};
    S41.contracts = Array.isArray(ctr.items) ? ctr.items : [];
    S41.members = members;

    // 停组自检：读一次周卡，停组时后端 403 GROUP_SUSPENDED —— 用真实错误码解释「为什么点了没反应」
    S41.probe = '读请求未执行';
    try {
      const wc = await api('/api/v2/group/' + encodeURIComponent(code) + '/week-cards', { query: { today: todayLocalDate() } });
      const n = (wc && Array.isArray(wc.cards)) ? wc.cards.length : 0;
      S41.probe = 'HTTP 200 · 返回 ' + n + ' 张卡（组未冻结，未拦截）';
    } catch (pe) {
      if (pe && pe.status === 401) return;
      S41.probe = 'HTTP ' + (pe && pe.status) + ' ' + (pe && pe.code) + ' · ' + ((pe && pe.message) || errText(pe));
    }

    S41.mode = 'ok';
    renderS41(el);
    const st2 = $('.status .st-right', el);
    if (st2) st2.textContent = '实时 · ' + code + ' · ' + (groupFrozen(S41.group) ? '已停组' : '未冻结');
  } catch (e) {
    if (seq !== S41.seq) return;
    if (e && e.status === 401) return;
    if (e && e.status === 403) {
      S41.mode = 'perm';
      s41Visible(el, true, false);
      setOv(el, 's41-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
        + '（HTTP ' + (e.status || '') + ' ' + (e.code || '') + ' · 当前角色 ' + metaRoleLabel(S41.meta, S41.role) + '）');
      const st3 = $('.status .st-right', el);
      if (st3) st3.textContent = '无权限 · ' + (S41.role || '');
      return;
    }
    S41.mode = 'fail';
    s41Visible(el, false, false);
    setOv(el, 's41-hint', '加载失败：' + ((e && e.message) || errText(e)));
    showErr($('#s41-err', el), errLine('加载失败', e));
    const st4 = $('.status .st-right', el);
    if (st4) st4.textContent = '加载失败';
  }
}

function renderS41(el) {
  if (S41.mode !== 'ok') return;
  s41Visible(el, false, true);

  const g = S41.group || {};
  setOv(el, 's41-g-name', g.name || S41.code || '未命名项目组');
  const gt = $('[data-ov="s41-g-tag"]', el);
  if (gt) gt.innerHTML = groupLifecycleTag(g) + ' ' + groupFrozenTag(g);

  const frozen = groupFrozen(g);
  setOv(el, 's41-life', (g.statusLabel || g.status || '—') + '（' + (g.status || '') + '）· 生命周期状态，停组不动它');
  setOv(el, 's41-freeze', frozen
    ? 'SUSPENDED（已停组）'
    : String(g.groupStatus || g.status || '—') + '（未冻结）');
  setOv(el, 's41-two-dim', frozen
    ? (g.statusLabel || g.status) + ' · 已停组 —— 两个维度：业务还在这个生命周期，只是被横向冻结'
    : (g.statusLabel || g.status) + ' · 未停组');
  setOv(el, 's41-role', metaRoleLabel(S41.meta, S41.role)
    + (isPlatformAdmin(S41.role) ? ' · 可执行停组 / 恢复' : ' · 停组 / 恢复归平台管理员'));

  // ---- 未签约统计 ----
  const unsigned = S41.contracts.filter(function (c) { return String(c.status || '') !== 'SIGNED'; });
  const signed = S41.contracts.filter(function (c) { return String(c.status || '') === 'SIGNED'; });
  const cons = S41.members.filter(function (m) { return String(m.role || '') === 'CONTRACTOR'; });
  setOv(el, 's41-k-unsigned', unsigned.length + ' 条');
  setOv(el, 's41-k-signed', signed.length + ' 条');
  setOv(el, 's41-k-con', cons.length + ' 人');

  const nameOf = function (uid) {
    const hit = S41.members.filter(function (m) { return String(m.userId) === String(uid); })[0];
    return hit ? (hit.name || uid) : String(uid || '');
  };

  setOv(el, 's41-list-head', unsigned.length + ' / ' + S41.contracts.length + ' 条未签');
  const box = $('[data-ov-rows="s41-unsigned"]', el);
  if (box) {
    if (!S41.contracts.length) {
      box.innerHTML = '<div class="sk-row"><span class="rk">本组还没有劳务协议记录</span>'
        + '<span class="rv"><span class="ph-load">contracts?type=labor_agreement 返回 0 条</span></span></div>';
    } else if (!unsigned.length) {
      box.innerHTML = '<div class="sk-row"><span class="rk">全部劳务协议均已签署</span>'
        + '<span class="rv"><span class="tag green">' + signed.length + ' 条 SIGNED</span></span></div>';
    } else {
      box.innerHTML = unsigned.map(function (c) {
        const parties = Array.isArray(c.partyUserIds) && c.partyUserIds.length
          ? c.partyUserIds.map(nameOf).join(' · ')
          : '当事方未登记（partyUserIds 为空）';
        const st = contractState(c.status);
        return '<div class="sk-row" data-contract="' + esc(c.id) + '">'
          + '<span class="rk"><b>' + esc(c.title || '未命名劳务协议') + '</b>'
          + '<em>' + esc(parties) + '</em>'
          + '<em>' + esc('创建 ' + fmtLocalDate(c.createdAt) + ' · ' + c.id) + '</em></span>'
          + '<span class="rv"><span class="tag ' + st.c + '">' + esc(st.t) + '</span></span></div>';
      }).join('');
    }
  }
  setOv(el, 's41-list-note', '名单口径：未签 = type=labor_agreement 且 status≠SIGNED（本组共 ' + S41.contracts.length
    + ' 条协议）。本组施工人员 ' + cons.length + ' 人、已签协议 ' + signed.length + ' 条。'
    + '「0 条未签协议」不等于「全员已签」—— 协议记录为空时本屏无从推断人员签署状态，故不编造人数。');

  // ---- 停组 / 恢复（前端置灰只是体验层，服务端同口径拦） ----
  const admin = isPlatformAdmin(S41.role);
  setOv(el, 's41-op-head', admin ? '平台管理员 · 可执行' : '只读 · 需平台管理员');
  setOv(el, 's41-op-note', admin
    ? (frozen ? '当前已停组：恢复 = 删除 groupStatus，status 原值不动（历史 suspendedAt / 原因保留）。'
      : '当前未停组：停组写 groupStatus=SUSPENDED，不动 status；已 CLOSED 的组再停会 409 GROUP_TERMINAL。')
    : '停组由平台管理员执行：当前角色 ' + metaRoleLabel(S41.meta, S41.role)
      + ' 的两个按钮均置灰。后端同样拦：403 PERMISSION_DENIED「仅平台管理员可停组」。');

  const susBtn = $('#s41-suspend', el);
  const resBtn = $('#s41-resume', el);
  if (susBtn) {
    const off = !admin || frozen || S41.busy;
    susBtn.disabled = off;
    if (off) susBtn.classList.add('disabled');
    else susBtn.classList.remove('disabled');
  }
  if (resBtn) {
    const off = !admin || !frozen || S41.busy;
    resBtn.disabled = off;
    if (off) resBtn.classList.add('disabled');
    else resBtn.classList.remove('disabled');
  }
  const reason = $('#s41-reason', el);
  if (reason) reason.disabled = !admin || frozen;

  setOv(el, 's41-probe', S41.probe || '—');
  setOv(el, 's41-hint', '两个维度分开显示：' + (frozen ? '「' + (g.statusLabel || g.status) + ' · 已停组」' : '「' + (g.statusLabel || g.status) + '」')
    + '。停组期间本组写操作（进度上报 / 预算 / 签约 / 归档）会收到 403 GROUP_SUSPENDED，恢复后自动放行。');
}

async function doSuspend(el) {
  if (S41.busy) return;
  const errBox = $('#s41-err', el);
  const btn = $('#s41-suspend', el);
  const reason = String((($('#s41-reason', el) || {}).value) || '').trim();
  if (reason.length < 2) { showErr(errBox, '停组必须填写原因（至少 2 个字），会写进审计'); return; }
  S41.busy = true;
  busyBtn(btn, true, '停组中…');
  showErr(errBox, '');
  try {
    const r = await api('/api/v2/group/' + encodeURIComponent(S41.code) + '/suspend', { method: 'POST', body: { reason: reason } });
    if (r && r.group) S41.group = Object.assign({}, S41.group, r.group);
    toast('已停组');
    S41.busy = false;
    busyBtn(btn, false);
    await loadS41(el, S41.code);
  } catch (e) {
    S41.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, errLine('停组失败', e));
  }
}

async function doResume(el) {
  if (S41.busy) return;
  const errBox = $('#s41-err', el);
  const btn = $('#s41-resume', el);
  S41.busy = true;
  busyBtn(btn, true, '恢复中…');
  showErr(errBox, '');
  try {
    const r = await api('/api/v2/group/' + encodeURIComponent(S41.code) + '/resume', { method: 'POST', body: {} });
    if (r && r.group) S41.group = Object.assign({}, S41.group, r.group);
    toast('已恢复项目组');
    S41.busy = false;
    busyBtn(btn, false);
    await loadS41(el, S41.code);
  } catch (e) {
    S41.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, errLine('恢复失败', e));
  }
}

// ============================================================
// 屏 43 · 施工日报 · 三色灯卡片（GET week-cards / PUT progress / POST archive/daily）
// ------------------------------------------------------------
// 三条口径：
//   ① 进卡规则 = 本周相交 ∪ 逾期遗留：卡片数可能大于「本周计划」，前端不再按周过滤；
//   ② light 四态，GREY = 已完成不参与红黄绿，别当异常；
//   ③ status 的 AHEAD / NOT_STARTED 当前不产出（判据未定），界面不假装有这两态。
// ============================================================
const S43 = {
  seq: 0, bound: false, meta: null, role: '', me: '', groups: [], code: '',
  mode: 'loading', legacy: '', cards: [], summary: null, weekStart: '', weekEnd: '',
  nodes: [], busy: false, dailyBusy: false, photos: [], note: '',
};

function enterS43(el) {
  if (!el) return;
  if (!S43.bound) {
    S43.bound = true;
    const reload = $('#s43-reload', el);
    if (reload) reload.addEventListener('click', function () { loadS43(el); });
    const rep = $('#s43-report', el);
    if (rep) rep.addEventListener('click', function () { submitProgressS43(el); });
    const daily = $('#s43-daily', el);
    if (daily) daily.addEventListener('click', function () { submitDailyS43(el); });
    const node = $('#s43-node', el);
    if (node) node.addEventListener('change', function () { syncS43Node(el); });
  }
  const d = $('#s43-date', el);
  // 默认填「本地今天」。不能用 toISOString().slice(0,10)——那是 UTC 日期，
  // 东八区 00:00–08:00 之间会填成昨天，用户一不留神就把施工日志记到前一天。
  if (d && !d.value) d.value = todayLocalDate();
  loadS43(el);
}

function s43Visible(el, perm, main) {
  const p = $('#s43-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s43-main', el);
  if (m) m.hidden = !main;
}

async function loadS43(el, keepCode) {
  const seq = ++S43.seq;
  S43.mode = 'loading';
  s43Visible(el, false, true);
  fillOv(el, ['s43-g-name', 's43-g-tag', 's43-legacy', 's43-week', 's43-role',
    's43-k-total', 's43-k-red', 's43-k-grey', 's43-card-head', 's43-card-note',
    's43-rep-head', 's43-rep-note-row', 's43-daily-head', 's43-photo-note', 's43-hint'], '加载中…');
  ['s43-cards'].forEach(function (k) {
    const b = $('[data-ov-rows="' + k + '"]', el);
    if (b) b.innerHTML = '<div class="ph-load">加载中…</div>';
  });
  showErr($('#s43-err', el), '');
  const st0 = $('.status .st-right', el);
  if (st0) st0.textContent = '加载中…';

  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S43.seq) return;
    S43.meta = meta;
    S43.role = String(((meRes || {}).user || {}).role || '');
    S43.me = String(((meRes || {}).user || {}).id || '');
    S43.groups = groups;

    if (!groups.length) {
      S43.mode = 'nogroup';
      s43Visible(el, false, false);
      setOv(el, 's43-hint', '空态：当前账号没有可见项目组，无施工日报可提交。');
      const st1 = $('.status .st-right', el);
      if (st1) st1.textContent = '空 · 无可见项目组';
      return;
    }

    let code = keepCode || S43.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    S43.code = code;
    fillGroupPickerShort($('#s43-group', el), groups, code, function (v) { loadS43(el, v); });

    const wc = await api('/api/v2/group/' + encodeURIComponent(code) + '/week-cards', { query: { today: todayLocalDate() } });
    if (seq !== S43.seq) return;
    S43.cards = (wc && Array.isArray(wc.cards)) ? wc.cards : [];
    S43.summary = (wc && wc.summary) || null;
    S43.legacy = (wc && wc.legacyProjectId) || '';
    S43.weekStart = (wc && wc.weekStart) || '';
    S43.weekEnd = (wc && wc.weekEnd) || '';

    const pr = await api('/api/progress', { query: { projectId: code } })
      .catch(function (e) { return { items: [], error: e }; });
    if (seq !== S43.seq) return;
    S43.nodes = Array.isArray(pr.items) ? pr.items : [];

    S43.mode = 'ok';
    renderS43(el);
    fillNodePickerS43(el);
    const st2 = $('.status .st-right', el);
    if (st2) st2.textContent = '实时 · ' + code + ' · ' + S43.cards.length + ' 张卡';
  } catch (e) {
    if (seq !== S43.seq) return;
    if (e && e.status === 401) return;
    if (e && (e.status === 403 || e.code === 'GROUP_SUSPENDED')) {
      S43.mode = 'perm';
      s43Visible(el, true, false);
      setOv(el, 's43-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
        + '（HTTP ' + (e.status || '') + ' ' + (e.code || '') + '）'
        + (e.code === 'GROUP_SUSPENDED' ? '。停组期间进度看板一并冻结，属设计行为；需平台管理员恢复项目组。' : ''));
      const st3 = $('.status .st-right', el);
      if (st3) st3.textContent = '无权限 · ' + (e.code || S43.role || '');
      return;
    }
    S43.mode = 'fail';
    s43Visible(el, false, false);
    setOv(el, 's43-hint', '加载失败：' + ((e && e.message) || errText(e)));
    showErr($('#s43-err', el), errLine('加载失败', e));
    const st4 = $('.status .st-right', el);
    if (st4) st4.textContent = '加载失败';
  }
}

function fillNodePickerS43(el) {
  const sel = $('#s43-node', el);
  if (!sel) return;
  if (!S43.nodes.length) {
    sel.innerHTML = '<option value="">无可用节点</option>';
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  sel.innerHTML = S43.nodes.map(function (n) {
    return '<option value="' + esc(n.id) + '">'
      + esc((n.node || '未命名节点') + ' · ' + (n.statusLabel || n.status || '—') + ' · ' + (Number(n.percent) || 0) + '%')
      + '</option>';
  }).join('');
  syncS43Node(el);
}

function syncS43Node(el) {
  const sel = $('#s43-node', el);
  const pct = $('#s43-percent', el);
  if (!sel || !pct) return;
  const n = S43.nodes.filter(function (x) { return x.id === String(sel.value || ''); })[0];
  pct.placeholder = n ? String(Number(n.percent) || 0) : '0';
}

function renderS43(el) {
  if (S43.mode !== 'ok') return;
  s43Visible(el, false, true);

  const g = S43.groups.filter(function (x) { return x.code === S43.code; })[0] || {};
  setOv(el, 's43-g-name', g.name || S43.code || '未命名项目组');
  const gt = $('[data-ov="s43-g-tag"]', el);
  if (gt) gt.innerHTML = groupLifecycleTag(g) + ' ' + groupFrozenTag(g);
  setOv(el, 's43-legacy', S43.legacy || '未绑定（结构上没有施工数据）');
  setOv(el, 's43-week', S43.weekStart ? (S43.weekStart + ' ~ ' + S43.weekEnd) : '—');
  setOv(el, 's43-role', metaRoleLabel(S43.meta, S43.role)
    + ' · 报进度：施工人员（后端白名单 CONTRACTOR / SUPERVISOR / ADMIN）');

  const s = S43.summary || { total: 0, red: 0, grey: 0 };
  setOv(el, 's43-k-total', String(Number(s.total) || 0));
  setOv(el, 's43-k-red', String(Number(s.red) || 0));
  setOv(el, 's43-k-grey', String(Number(s.grey) || 0));

  setOv(el, 's43-card-head', S43.cards.length + ' 张');
  const box = $('[data-ov-rows="s43-cards"]', el);
  if (box) {
    if (!S43.legacy) {
      box.innerHTML = '<div class="ph-load">' + esc(domLegacyHint('施工进度')) + '</div>';
    } else if (!S43.cards.length) {
      box.innerHTML = '<div class="ph-load">账套 ' + esc(S43.legacy) + ' 已绑定，但本周没有进卡节点（无相交、无逾期遗留）</div>';
    } else {
      box.innerHTML = S43.cards.map(function (c) {
        const pct = Number(c.percent) || 0;
        const sub = (c.trade || '其他') + ' · 计划结束 ' + fmtDate(c.planEnd) + ' · ' + pct + '%'
          + ' · ' + cardStatusLabel(c.status) + (c.note ? ' · ' + c.note : '');
        return lightRow(c.light, c.node || '未命名节点', sub, lightTag(c.light));
      }).join('');
    }
  }
  const cs = S43.summary || {};
  setOv(el, 's43-card-note', S43.legacy
    ? ('四色分布：绿 ' + (Number(cs.green) || 0) + ' · 黄 ' + (Number(cs.amber) || 0)
      + ' · 红 ' + (Number(cs.red) || 0) + ' · 灰 ' + (Number(cs.grey) || 0)
      + '（灰=已完成，不参与红黄绿）。进卡 = 本周相交 ∪ 逾期遗留，故卡数可能大于本周计划。')
    : domLegacyHint('施工进度'));

  setOv(el, 's43-rep-head', S43.nodes.length + ' 个节点');
  setOv(el, 's43-rep-note-row', S43.nodes.length
    ? 'PUT /api/progress/{id}：percent 只收 0–100 整数；置 DONE 会被后端强制 100；DONE 退回时若未显式给 percent 会降到 99。提交后本屏回读后端结果，前端不算。'
    : domLegacyHint('施工进度节点'));

  setOv(el, 's43-daily-head', '按日期归档');
  setOv(el, 's43-photo-note', S43.photos.length
    ? ('本次已上传 ' + S43.photos.length + ' 张：' + S43.photos.map(function (p) { return p.id; }).join('、') + '（category=PHOTO，自动并入日归档）')
    : '照片可选：上传后按 category=PHOTO 落盘；日报正文至少一条，否则后端 MISSING_FIELD。');

  setOv(el, 's43-hint', '提醒：节点状态只有 待开始 / 进行中 / 已完成 三态，'
    + '「超前(AHEAD)」「未开始(NOT_STARTED)」判据未定、后端当前不产出，本屏不虚构。');
}

async function submitProgressS43(el) {
  if (S43.busy) return;
  const errBox = $('#s43-err', el);
  const btn = $('#s43-report', el);
  const id = String((($('#s43-node', el) || {}).value) || '');
  const pctRaw = String((($('#s43-percent', el) || {}).value) || '').trim();
  const statusRaw = String((($('#s43-status', el) || {}).value) || '').trim();
  const noteRaw = String((($('#s43-rep-note', el) || {}).value) || '').trim();
  if (!id) { showErr(errBox, '请先选择施工节点（本组未绑定旧账套时无节点可报）'); return; }
  if (!pctRaw && !statusRaw && !noteRaw) { showErr(errBox, '至少填写 percent / 状态 / 现场说明 之一'); return; }
  const body = {};
  if (pctRaw) {
    const n = Number(pctRaw);
    if (!Number.isInteger(n) || n < 0 || n > 100) { showErr(errBox, 'percent 必须是 0–100 的整数'); return; }
    body.percent = n;
  }
  if (statusRaw) body.status = statusRaw;
  if (noteRaw) body.note = noteRaw;

  S43.busy = true;
  busyBtn(btn, true, '提交中…');
  showErr(errBox, '');
  try {
    const r = await api('/api/progress/' + encodeURIComponent(id), { method: 'PUT', body: body });
    const ch = (r && r.changed) === true;
    toast(ch ? '进度已更新' : '与现值一致，未产生变更');
    S43.busy = false;
    busyBtn(btn, false);
    await loadS43(el, S43.code);
    setOv(el, 's43-rep-note-row', ch
      ? '已提交并回读：后端记录本次变更（changed:true）。'
      : '提交内容与现值一致（changed:false），后端未写审计 —— 不是失败，是没有变化。');
  } catch (e) {
    S43.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, errLine('进度提交失败', e));
  }
}

async function submitDailyS43(el) {
  if (S43.dailyBusy) return;
  const errBox = $('#s43-err', el);
  const btn = $('#s43-daily', el);
  const date = String((($('#s43-date', el) || {}).value) || '');
  const text = String((($('#s43-text', el) || {}).value) || '').trim();
  const fileInput = $('#s43-photo', el);
  const file = fileInput && fileInput.files && fileInput.files[0];

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { showErr(errBox, '请选择合法日期（YYYY-MM-DD）'); return; }
  if (!text && !file) { showErr(errBox, '日报正文与照片至少填一项，否则归档内容为空（后端 MISSING_FIELD）'); return; }
  if (file && file.size > 6 * 1024 * 1024) { showErr(errBox, '单张照片超过 6MB（后端 FILE_TOO_LARGE）'); return; }

  S43.dailyBusy = true;
  busyBtn(btn, true, '提交中…');
  showErr(errBox, '');
  try {
    const photoIds = [];
    if (file) {
      const base64 = await readFileBase64(file);
      const up = await api('/api/files/upload', {
        method: 'POST',
        body: {
          fileName: file.name, mime: file.type || 'image/jpeg', size: file.size, base64: base64,
          projectId: S43.code, category: 'PHOTO', refType: 'daily',
        },
      });
      const item = (up && up.item) || {};
      if (item.id) photoIds.push(String(item.id));
      S43.photos.push({ id: String(item.id || ''), name: String(file.name || '照片') });
      if (fileInput) fileInput.value = '';
    }
    const r = await api('/api/archive/daily', {
      method: 'POST',
      body: { projectId: S43.code, date: date, texts: text ? [text] : [], photoFileIds: photoIds },
    });
    const arc = (r && r.archive) || {};
    toast('日报已归档 ' + (arc.id || ''));
    setOv(el, 's43-photo-note', '已归档：' + (arc.id || '—') + ' · 正文 ' + (Number(arc.textCount) || 0)
      + ' 条 · 照片 ' + (Number(arc.photoCount) || 0) + ' 张。' + ((r && r.notice) || ''));
    const t = $('#s43-text', el); if (t) t.value = '';
    S43.dailyBusy = false;
    busyBtn(btn, false);
  } catch (e) {
    S43.dailyBusy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    showErr(errBox, errLine('日报提交失败', e)
      + (e && e.code === 'DAILY_ARCHIVE_EXISTS' ? '（同一项目同一天只能归档一次）' : ''));
  }
}

// ============================================================
// 屏 44 · 周进度看板 · 三色灯（GET /api/v2/progress/traffic-light）
// ------------------------------------------------------------
// 与屏 43 共用后端同一套灯色判定：本屏只展示后端下发的 worstLight / lights，不重算。
// 必须带 projectId：缺了后端 400 SCOPE_REQUIRED —— 本屏永远从选择器取组 code，不省略。
// overview 的可见范围对 PMA 为空（v1 项目未映射到 PMA 视角），故 KPI 以 traffic-light summary 为准。
// ============================================================
const S44 = {
  seq: 0, bound: false, meta: null, role: '', me: '', groups: [], code: '',
  mode: 'loading', items: [], summary: null, cards: [], nodes: [], ov: null, legacy: '',
};

function enterS44(el) {
  if (!el) return;
  if (!S44.bound) {
    S44.bound = true;
    const reload = $('#s44-reload', el);
    if (reload) reload.addEventListener('click', function () { loadS44(el); });
  }
  loadS44(el);
}

function s44Visible(el, perm, main) {
  const p = $('#s44-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s44-main', el);
  if (m) m.hidden = !main;
}

async function loadS44(el, keepCode) {
  const seq = ++S44.seq;
  S44.mode = 'loading';
  s44Visible(el, false, true);
  fillOv(el, ['s44-g-name', 's44-g-tag', 's44-legacy', 's44-week', 's44-role',
    's44-k-green', 's44-k-amber', 's44-k-red', 's44-k-grey', 's44-trade-head',
    's44-card-head', 's44-node-head', 's44-ov-head', 's44-ov-projects', 's44-ov-percent',
    's44-ov-note', 's44-hint'], '加载中…');
  ['s44-trades', 's44-nodes'].forEach(function (k) {
    const b = $('[data-ov-rows="' + k + '"]', el);
    if (b) b.innerHTML = emptyRow('加载中…');
  });
  const cb = $('[data-ov-rows="s44-cards"]', el);
  if (cb) cb.innerHTML = '<div class="ph-load">加载中…</div>';
  showErr($('#s44-err', el), '');
  const st0 = $('.status .st-right', el);
  if (st0) st0.textContent = '加载中…';

  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S44.seq) return;
    S44.meta = meta;
    S44.role = String(((meRes || {}).user || {}).role || '');
    S44.me = String(((meRes || {}).user || {}).id || '');
    S44.groups = groups;

    if (!groups.length) {
      S44.mode = 'nogroup';
      s44Visible(el, false, false);
      setOv(el, 's44-hint', '空态：当前账号没有可见项目组，无进度看板可看。');
      const st1 = $('.status .st-right', el);
      if (st1) st1.textContent = '空 · 无可见项目组';
      return;
    }

    let code = keepCode || S44.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    S44.code = code;
    fillGroupPickerShort($('#s44-group', el), groups, code, function (v) { loadS44(el, v); });

    // traffic-light 必须带 projectId：缺了后端 400 SCOPE_REQUIRED（本屏不给缺省分支）
    const tl = await api('/api/v2/progress/traffic-light', { query: { projectId: code, today: todayLocalDate() } });
    if (seq !== S44.seq) return;
    S44.items = (tl && Array.isArray(tl.items)) ? tl.items : [];
    S44.summary = (tl && tl.summary) || null;

    const wc = await api('/api/v2/group/' + encodeURIComponent(code) + '/week-cards', { query: { today: todayLocalDate() } })
      .catch(function (e) { return { cards: [], error: e }; });
    const pr = await api('/api/progress', { query: { projectId: code } })
      .catch(function (e) { return { items: [], error: e }; });
    const ov = await api('/api/overview').catch(function (e) { return { error: e }; });
    if (seq !== S44.seq) return;
    S44.cards = (wc && Array.isArray(wc.cards)) ? wc.cards : [];
    S44.legacy = (wc && wc.legacyProjectId) || '';
    S44.nodes = (pr && Array.isArray(pr.items)) ? pr.items : [];
    S44.ov = ov || null;

    S44.mode = 'ok';
    renderS44(el);
    const st2 = $('.status .st-right', el);
    if (st2) st2.textContent = '实时 · ' + code + ' · ' + S44.items.length + ' 个工种';
  } catch (e) {
    if (seq !== S44.seq) return;
    if (e && e.status === 401) return;
    if (e && (e.status === 403 || e.code === 'GROUP_SUSPENDED')) {
      S44.mode = 'perm';
      s44Visible(el, true, false);
      setOv(el, 's44-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
        + '（HTTP ' + (e.status || '') + ' ' + (e.code || '') + '）'
        + (e.code === 'GROUP_SUSPENDED' ? '。停组期间看板与屏 43 一并冻结。' : ''));
      const st3 = $('.status .st-right', el);
      if (st3) st3.textContent = '无权限 · ' + (e.code || S44.role || '');
      return;
    }
    S44.mode = 'fail';
    s44Visible(el, false, false);
    setOv(el, 's44-hint', '加载失败：' + ((e && e.message) || errText(e)));
    showErr($('#s44-err', el), errLine('加载失败', e)
      + (e && e.code === 'SCOPE_REQUIRED' ? '（traffic-light 必须带 projectId）' : ''));
    const st4 = $('.status .st-right', el);
    if (st4) st4.textContent = '加载失败';
  }
}

function renderS44(el) {
  if (S44.mode !== 'ok') return;
  s44Visible(el, false, true);

  const g = S44.groups.filter(function (x) { return x.code === S44.code; })[0] || {};
  setOv(el, 's44-g-name', g.name || S44.code || '未命名项目组');
  const gt = $('[data-ov="s44-g-tag"]', el);
  if (gt) gt.innerHTML = groupLifecycleTag(g) + ' ' + groupFrozenTag(g);
  setOv(el, 's44-legacy', S44.legacy || '未绑定（结构上没有施工数据）');
  setOv(el, 's44-week', S44.cards.length ? ('按本周窗口 · ' + S44.cards.length + ' 张卡') : '无进卡节点');
  setOv(el, 's44-role', metaRoleLabel(S44.meta, S44.role) + ' · 看板归口：本组指定成员 + 平台管理员');

  const s = S44.summary || { total: 0, green: 0, amber: 0, red: 0, grey: 0 };
  setOv(el, 's44-k-green', String(Number(s.green) || 0));
  setOv(el, 's44-k-amber', String(Number(s.amber) || 0));
  setOv(el, 's44-k-red', String(Number(s.red) || 0));
  setOv(el, 's44-k-grey', String(Number(s.grey) || 0));

  setOv(el, 's44-trade-head', S44.items.length + ' 个工种 · 共 ' + (Number(s.total) || 0) + ' 个节点');
  const tb = $('[data-ov-rows="s44-trades"]', el);
  if (tb) {
    tb.innerHTML = S44.items.length
      ? S44.items.map(function (t) {
        const lights = Array.isArray(t.lights) ? t.lights : [];
        const dots = lights.map(function (l) {
          const m = lightOf(l);
          return '<span class="tl-dot ' + m.dot + '"></span>';
        }).join('');
        return '<div class="sk-row">'
          + '<span class="rk"><b>' + esc(t.trade || '其他') + '</b>'
          + '<em>' + esc((Number(t.nodes) || 0) + ' 个节点 · 平均 ' + (Number(t.avgPercent) || 0) + '%') + '</em></span>'
          + '<span class="rv">' + lightTag(t.worstLight) + ' ' + dots + '</span></div>';
      }).join('')
      : '<div class="sk-row"><span class="rk">' + esc(S44.legacy ? '账套 ' + S44.legacy + ' 已绑定，但没有进度节点' : domLegacyHint('施工进度'))
        + '</span><span class="rv"><span class="ph-load">traffic-light 返回 0 行</span></span></div>';
  }

  setOv(el, 's44-card-head', S44.cards.length + ' 张');
  const cb = $('[data-ov-rows="s44-cards"]', el);
  if (cb) {
    if (!S44.legacy) {
      cb.innerHTML = '<div class="ph-load">' + esc(domLegacyHint('施工进度')) + '</div>';
    } else if (!S44.cards.length) {
      cb.innerHTML = '<div class="ph-load">账套 ' + esc(S44.legacy) + ' 已绑定，但本周没有进卡节点</div>';
    } else {
      cb.innerHTML = S44.cards.map(function (c) {
        const pct = Number(c.percent) || 0;
        const sub = (c.trade || '其他') + ' · 计划结束 ' + fmtDate(c.planEnd) + ' · ' + pct + '% · ' + cardStatusLabel(c.status);
        return lightRow(c.light, c.node || '未命名节点', sub, lightTag(c.light));
      }).join('');
    }
  }

  setOv(el, 's44-node-head', S44.nodes.length + ' 个');
  const nb = $('[data-ov-rows="s44-nodes"]', el);
  if (nb) {
    nb.innerHTML = S44.nodes.length
      ? S44.nodes.map(function (n) {
        const bits = [n.planStart ? fmtDate(n.planStart) : '—', n.planEnd ? fmtDate(n.planEnd) : '—'].join(' → ');
        return '<div class="sk-row"><span class="rk"><b>' + esc(n.node || '未命名节点') + '</b>'
          + '<em>' + esc(bits + ' · ' + (n.statusLabel || n.status || '—')) + '</em></span>'
          + '<span class="rv">' + (Number(n.percent) || 0) + '%</span></div>';
      }).join('')
      : '<div class="sk-row"><span class="rk">' + esc(S44.legacy ? '账套已绑定但无节点' : domLegacyHint('施工进度')) + '</span>'
        + '<span class="rv">—</span></div>';
  }

  const ov = S44.ov || {};
  const kpi = ov.kpi || {};
  setOv(el, 's44-ov-head', ov.error ? '读取失败' : '已读取');
  setOv(el, 's44-ov-projects', ov.error ? ('—（' + ((ov.error && ov.error.message) || errText(ov.error)) + '）')
    : ((Number(kpi.projects) || 0) + ' 个 · 在施 ' + (Number(kpi.active) || 0)));
  setOv(el, 's44-ov-percent', ov.error ? '—' : ((Number(kpi.progressPercent) || 0) + '%'));
  setOv(el, 's44-ov-note', ov.error
    ? 'overview 不可用，KPI 仍以 traffic-light summary 为准。'
    : ((Number(kpi.projects) || 0) === 0
      ? 'overview 对本角色可见范围为 0（v1 项目未映射到项目管理员视角），所以「0 个项目 / 0%」不是本组没进度 —— 本屏 KPI 一律取 traffic-light summary。'
      : 'overview 为跨项目聚合口径，与本屏单组看板不同源，仅作对照。'));

  setOv(el, 's44-hint', '本屏与屏 43 的灯色同源（后端 trafficLightOf）：同一节点在两屏颜色必然一致。'
    + '灰灯 ' + (Number(s.grey) || 0) + ' 个是「已完成」，不计入红黄绿。');
}

// ============================================================
// 屏 20 · 竣工验收 · 质保起算（GET /api/warranty · POST /api/v2/acceptance/sign）
// ------------------------------------------------------------
// 四条后端已定口径，本屏只做展示与透传，不做「聪明」的二次判断：
//   ① 维保 status / statusLabel 是后端按 daysLeft **重算的展示态**（存量落盘恒为「维保中」）。
//      <0 → EXPIRED（红）· 0–90 → EXPIRING（琥珀）· >90 → ACTIVE（绿）。
//      本屏只按 status 决定配色，文案一律取 statusLabel —— 不建第二张中英映射表。
//   ② 两个 409 是两件事，文案分开：
//      ACCEPTANCE_ALREADY_SIGNED（已签，带签署时间）/ NOT_IN_CONSTRUCTION（组不在施工中）。
//   ③ 签署成功 → 组变 COMPLETED：本屏回读 /api/groups 同步组状态，不停留在「施工中」。
//   ④ **绝不调 GET /api/archives?type=acceptance**：acceptance 档案仅 ADMIN 可读（D-03/Q-05），
//      业主/监理查档案稳定 403。签署结果只取 POST 返回值；「历史上是否签过」只由 409 推断。
// ============================================================

/**
 * 签署资格：业主验收 / 监理核验 / 管理员兜底（白名单真源 shared/auth.js 的 ACCEPTANCE_SIGN_ROLES）。
 * 自 2026-12-23 起由 /api/meta 的 acceptanceSignRoles 下发（v2MetaExtras），前端不再另存镜像；
 * 仅用于按钮态，最终一律以后端 403 为准。
 */
// 【2026-12-23 合并单一真源】ACCEPTANCE_SIGN_ROLES 真源在 shared/auth.js，经
// /api/meta.acceptanceSignRoles 下发；本地不再存字面量镜像（原 const 已删）。
function acceptanceSignRolesOf(meta) {
  const a = meta && Array.isArray(meta.acceptanceSignRoles) ? meta.acceptanceSignRoles : null;
  return (a && a.length) ? a : ['OWNER', 'SUPERVISOR', 'ADMIN'];
}

/** 维保展示态 → 配色（只决定颜色；文字仍取后端 statusLabel） */
const S20_STATUS_STYLE = {
  ACTIVE: { row: 'green', dot: 'green', tag: 'green' },
  EXPIRING: { row: 'amber', dot: 'amber', tag: 'amber' },
  EXPIRED: { row: 'red', dot: 'red', tag: 'red' },
};

const S20 = {
  seq: 0, bound: false, meta: null, role: '', me: '', groups: [], code: '',
  mode: 'loading', items: [], summary: null, legacy: '', group: null,
  signResult: null, already: null, signDenied: '', busy: false,
};

function enterS20(el) {
  if (!el) return;
  if (!S20.bound) {
    S20.bound = true;
    const reload = $('#s20-reload', el);
    if (reload) reload.addEventListener('click', function () { loadS20(el); });
    const sign = $('#s20-sign', el);
    if (sign) sign.addEventListener('click', function () { signS20(el); });
  }
  loadS20(el);
}

function s20Visible(el, perm, main) {
  const p = $('#s20-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s20-main', el);
  if (m) m.hidden = !main;
}

function s20CanSign(role, meta) { return acceptanceSignRolesOf(meta).indexOf(String(role || '')) >= 0; }

/** 维保行：色标 = 后端 status，文案 = 后端 statusLabel，天数 = 后端 daysLeft（前端不再算一遍） */
function s20ItemRow(it) {
  const st = String((it && it.status) || '');
  const style = S20_STATUS_STYLE[st] || { row: '', dot: '', tag: 'line' };
  // daysLeft === null 是后端明确的「算不出来」信号（warrantyItemView：until 非法时置 null，
  // 并回显原值）。必须先拦掉 null，否则 Number(null) === 0 会被这里读成「今天到期」——
  // 把「到期日无效」错报成「今天到期」，用户会去处理一件不存在的紧急事项。
  const rawLeft = it && it.daysLeft;
  const left = (rawLeft === null || rawLeft === undefined) ? NaN : Number(rawLeft);
  let days = '到期日无效';
  if (Number.isFinite(left)) {
    if (left < 0) days = '已过期 ' + Math.abs(left) + ' 天';
    else if (left === 0) days = '今天到期';
    else days = '剩余 ' + left + ' 天';
  }
  const sub = '到期 ' + fmtDate(it && it.until) + ' · ' + days
    + ((it && it.contact) ? ' · ' + it.contact : '');
  return '<div class="tl-item ' + style.row + '">'
    + '<span class="tl-dot ' + style.dot + '"></span>'
    + '<span class="grow"><span class="tn">' + esc((it && it.item) || '未命名分项') + '</span>'
    + '<span class="ts">' + esc(sub) + '</span></span>'
    + '<span class="tag ' + style.tag + '">' + esc((it && it.statusLabel) || st || '—') + '</span>'
    + '</div>';
}

/** 从 409 原文取签署时间（后端 message：「本项目已于 2026-…Z 完成竣工验收签署」） */
function s20SignedAtOf(msg) {
  const m = /(\d{4}-\d{2}-\d{2}T[\d:.]+\d?Z?)/.exec(String(msg || ''));
  return m ? m[1] : '';
}

async function loadS20(el, keepCode) {
  const seq = ++S20.seq;
  S20.mode = 'loading';
  S20.signDenied = '';
  s20Visible(el, false, true);
  fillOv(el, ['s20-g-name', 's20-g-tag', 's20-legacy', 's20-g-state', 's20-completed', 's20-role',
    's20-k-total', 's20-k-active', 's20-k-expiring', 's20-k-expired',
    's20-sign-head', 's20-sign-note', 's20-items-head', 's20-items-note', 's20-hint'], '加载中…');
  const ib = $('[data-ov-rows="s20-items"]', el);
  if (ib) ib.innerHTML = '<div class="ph-load">加载中…</div>';
  const rb = $('[data-ov-rows="s20-r-wars"]', el);
  if (rb) rb.innerHTML = '';
  showErr($('#s20-err', el), '');
  const st0 = $('.status .st-right', el);
  if (st0) st0.textContent = '加载中…';

  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S20.seq) return;
    S20.meta = meta;
    S20.role = String(((meRes || {}).user || {}).role || '');
    S20.me = String(((meRes || {}).user || {}).id || '');
    S20.groups = groups;

    if (!groups.length) {
      S20.mode = 'nogroup';
      s20Visible(el, false, false);
      setOv(el, 's20-hint', '空态：当前账号没有可见项目组，无竣工验收可办。');
      const st1 = $('.status .st-right', el);
      if (st1) st1.textContent = '空 · 无可见项目组';
      return;
    }

    let code = keepCode || S20.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(groups[0].code);
    }
    // 换组必须清掉上一组的签署结果：否则会把「A 组的验收单号」显示在 B 组卡上
    if (S20.code !== code) { S20.signResult = null; S20.already = null; }
    S20.code = code;
    fillGroupPickerShort($('#s20-group', el), groups, code, function (v) { loadS20(el, v); });

    const w = await api('/api/warranty', { query: { projectId: code, today: todayLocalDate() } });
    if (seq !== S20.seq) return;
    S20.items = (w && Array.isArray(w.items)) ? w.items : [];
    S20.summary = (w && w.summary) || null;
    S20.legacy = (w && w.legacyProjectId) || '';

    S20.group = groups.filter(function (g) { return g.code === code; })[0] || null;
    S20.mode = 'ok';
    renderS20(el);
    const st2 = $('.status .st-right', el);
    if (st2) st2.textContent = '实时 · ' + S20.items.length + ' 条维保';
  } catch (e) {
    if (seq !== S20.seq) return;
    if (e && e.status === 401) return;
    if (e && (e.status === 403 || e.code === 'GROUP_SUSPENDED')) {
      S20.mode = 'perm';
      s20Visible(el, true, false);
      setOv(el, 's20-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
        + '（HTTP ' + (e.status || '') + ' ' + (e.code || '') + '）'
        + (e.code === 'GROUP_SUSPENDED' ? '。停组期间竣工验收与质保查询一并冻结，属设计行为；需平台管理员恢复项目组。' : ''));
      const st3 = $('.status .st-right', el);
      if (st3) st3.textContent = '无权限 · ' + (e.code || S20.role || '');
      return;
    }
    S20.mode = 'fail';
    s20Visible(el, false, false);
    setOv(el, 's20-hint', '加载失败：' + ((e && e.message) || errText(e)));
    showErr($('#s20-err', el), errLine('加载失败', e)
      + (e && e.code === 'SCOPE_REQUIRED' ? '（warranty 必须带 projectId）' : ''));
    const st4 = $('.status .st-right', el);
    if (st4) st4.textContent = '加载失败';
  }
}

function renderS20(el) {
  if (S20.mode !== 'ok') return;
  s20Visible(el, false, true);

  const g = S20.group || {};
  const gst = String(g.status || '');
  const gLabel = g.statusLabel || gst || '未知';
  setOv(el, 's20-g-name', g.name || S20.code || '未命名项目组');
  const gt = $('[data-ov="s20-g-tag"]', el);
  if (gt) gt.innerHTML = groupLifecycleTag(g) + ' ' + groupFrozenTag(g);
  setOv(el, 's20-legacy', S20.legacy || '未绑定（签署后质保落在组编号上）');
  setOv(el, 's20-g-state', gLabel + (gst ? '（' + gst + '）' : ''));
  setOv(el, 's20-completed', g.completedAt ? fmtLocalDT(g.completedAt) : '—（未竣工）');

  const eligible = s20CanSign(S20.role, S20.meta);
  setOv(el, 's20-role', metaRoleLabel(S20.meta, S20.role)
    + ' · ' + (eligible ? '可签署验收' : '无签署资格（仅业主 / 监理 / 平台管理员）'));

  const s = S20.summary || { total: 0, active: 0, expiring: 0, expired: 0 };
  setOv(el, 's20-k-total', String(Number(s.total) || 0));
  setOv(el, 's20-k-active', String(Number(s.active) || 0));
  setOv(el, 's20-k-expiring', String(Number(s.expiring) || 0));
  setOv(el, 's20-k-expired', String(Number(s.expired) || 0));

  setOv(el, 's20-items-head', S20.items.length + ' 条');
  const ib = $('[data-ov-rows="s20-items"]', el);
  if (ib) {
    if (!S20.items.length) {
      ib.innerHTML = '<div class="ph-load">本组暂无质保记录：签署验收后自动生成 5 条（5 年）质保。'
        + (S20.legacy ? '' : '本组未绑定旧工程账套，新记录会落在组编号上。') + '</div>';
    } else {
      ib.innerHTML = S20.items.map(s20ItemRow).join('');
    }
  }
  setOv(el, 's20-items-note', '汇总：维保中 ' + (Number(s.active) || 0)
    + ' · 即将到期 ' + (Number(s.expiring) || 0) + ' · 已过期 ' + (Number(s.expired) || 0)
    + '。排序由后端给（最紧急的在前），前端不再过滤或重排。');

  // ---------- 签署卡：两种 409 的文案在这里分开 ----------
  const signBtn = $('#s20-sign', el);
  let head = '可签署';
  let note = '';
  let on = true;
  if (!eligible) {
    head = '无签署资格';
    note = '当前角色「' + metaRoleLabel(S20.meta, S20.role)
      + '」不在签署白名单内（仅业主 / 监理 / 平台管理员）。设计 / 供应商 / 施工是被验收方，'
      + '不能自己签自己；强行调用后端返回 403 PERMISSION_DENIED。';
    on = false;
  } else if (S20.signDenied) {
    head = '签署被拒';
    note = S20.signDenied;
    on = false;
  } else if (S20.signResult) {
    head = '本次已签署';
    note = '本次签署已生效：验收单 ' + (S20.signResult.acceptance || {}).id
      + ' · ' + fmtLocalDT((S20.signResult.acceptance || {}).signedAt)
      + '。再点一次可验证后端 409 ACCEPTANCE_ALREADY_SIGNED 文案（不会重复起算）。';
  } else if (S20.already) {
    head = '已完成验收';
    const at = S20.already.signedAt;
    note = at
      ? '本项目已完成验收，验收单已于 ' + fmtLocalDT(at) + ' 签署。再签会被 409 ACCEPTANCE_ALREADY_SIGNED 挡回，不会重复起算质保。'
      : '本项目已完成验收（已签署）。再签会被 409 ACCEPTANCE_ALREADY_SIGNED 挡回。后端原文见下方错误行 —— '
        + '验收单归档后仅平台管理员可查阅，本页拿不到签署时间。';
  } else if (gst !== 'ACTIVE') {
    head = '不可签署';
    note = gst === 'COMPLETED'
      // 已竣工 = 可能刚签完，也可能是管理员直接推进的：前端不按「档案存在」猜已签
      ? '组状态已是「已竣工」：既可能已完成验收（后端 409 ACCEPTANCE_ALREADY_SIGNED），'
        + '也可能是管理员直接推进的状态（后端 409 NOT_IN_CONSTRUCTION）。以提交后返回的错误码为准 —— '
        + '前端不调档案接口、不按档案存在与否猜「已签」。'
      : '当前组状态是「' + gLabel + '」，只有施工中的项目才能验收'
        + '（后端 409 NOT_IN_CONSTRUCTION）。这与会话里的「已签署」是两个不同的 409。';
  } else {
    head = '待签署 · 组状态「' + gLabel + '」';
    note = '签署后组状态立即变「已竣工」，并按 5 个主要分项各起一条 5 年质保。签署不可撤销。';
  }
  setOv(el, 's20-sign-head', head);
  setOv(el, 's20-sign-note', note);
  if (signBtn) {
    signBtn.disabled = !on;
    signBtn.textContent = on ? '验收通过并起算质保' : '无签署资格 / 暂不可签';
  }

  // ---------- 本次签署结果（只来自 POST 返回值） ----------
  const card = $('#s20-result', el);
  const r = S20.signResult;
  if (card) card.hidden = !r;
  if (r) {
    const acc = r.acceptance || {};
    const grp = r.group || {};
    const wars = Array.isArray(r.warranties) ? r.warranties : [];
    setOv(el, 's20-r-id', acc.id || '—');
    setOv(el, 's20-r-at', fmtLocalDT(acc.signedAt));
    setOv(el, 's20-r-group', (grp.statusLabel || grp.status || '—')
      + (grp.completedAt ? ' · ' + fmtLocalDT(grp.completedAt) : ''));
    setOv(el, 's20-r-count', wars.length + ' 条（' + (acc.id ? 'acceptanceId=' + acc.id : '—') + '）');
    const rb = $('[data-ov-rows="s20-r-wars"]', el);
    if (rb) {
      rb.innerHTML = wars.length
        ? wars.map(s20ItemRow).join('')
        : '<div class="sk-row"><span class="rk">签署响应未返回质保行</span><span class="rv">—</span></div>';
    }
  }

  setOv(el, 's20-hint', '数据现状：warranty 目前只有 PG-001 有 2 条存量记录，其余组签署后才有；'
    + '30 个组各有一条无 signedAt 的 acceptance 演示占位档案，后端按 signedAt 判已签，'
    + '所以演示数据不会被误判成「已签过」。');
}

async function signS20(el) {
  if (S20.busy) return;
  const errBox = $('#s20-err', el);
  const btn = $('#s20-sign', el);
  const noteEl = $('#s20-note', el);
  const fileEl = $('#s20-file', el);
  const opEl = $('#s20-opinion', el);
  const note = String((noteEl || {}).value || '').trim();
  const file = fileEl && fileEl.files && fileEl.files[0];
  const opinion = String((opEl || {}).value || 'ACCEPTED');

  if (!S20.code) { showErr(errBox, '缺少项目组上下文'); return; }
  if (!s20CanSign(S20.role, S20.meta)) {
    showErr(errBox, '当前角色无签署资格（仅业主 / 监理 / 平台管理员），后端会返回 403 PERMISSION_DENIED');
    return;
  }
  // 附件必填（后端 fileId 必填，缺 → 400 ATTACHMENT_REQUIRED）：前端先拦一道，省一次必然失败的请求
  if (!file) { showErr(errBox, '请先选择验收单附件（后端 fileId 必填，缺 → 400 ATTACHMENT_REQUIRED）'); return; }
  if (file.size > 6 * 1024 * 1024) { showErr(errBox, '验收单附件超过 6MB（后端 FILE_TOO_LARGE）'); return; }

  S20.busy = true;
  S20.signDenied = '';
  busyBtn(btn, true, '签署中…');
  showErr(errBox, '');
  try {
    // 附件必填已在上面拦过，这里一定拿得到 file：先上传拿 fileId，再带着 fileId + opinion 签署
    const base64 = await readFileBase64(file);
    const up = await api('/api/files/upload', {
      method: 'POST',
      body: {
        fileName: file.name, mime: file.type || 'application/pdf', size: file.size, base64: base64,
        projectId: S20.code, category: 'DOC', refType: 'acceptance',
      },
    });
    const fileId = String((((up || {}).item) || {}).id || '');
    const r = await api('/api/v2/acceptance/sign', {
      method: 'POST',
      body: { projectId: S20.code, note: note || undefined, fileId: fileId, opinion: opinion },
    });
    S20.signResult = r || {};
    S20.already = null;
    toast('验收已签署 ' + ((((r || {}).acceptance) || {}).id || ''));
    if (noteEl) noteEl.value = '';
    if (fileEl) fileEl.value = '';
    S20.busy = false;
    busyBtn(btn, false);
    await loadS20(el, S20.code);   // 回读：组状态变「已竣工」+ 质保清单新增 5 条
  } catch (e) {
    S20.busy = false;
    busyBtn(btn, false);
    if (e && e.status === 401) return;
    // ① 已签署：与「非施工中」分开写文案
    if (e && e.code === 'ACCEPTANCE_ALREADY_SIGNED') {
      const at = (S20.signResult && (S20.signResult.acceptance || {}).signedAt) || s20SignedAtOf(e.message);
      S20.already = { signedAt: at, message: e.message };
      const line = '已签署：' + (at
        ? '本项目已完成验收，验收单已于 ' + fmtLocalDT(at) + ' 签署。'
        : '本项目已完成验收（已签署）。')
        + '后端原文：' + (e.message || '') + '（HTTP ' + (e.status || '') + ' · ACCEPTANCE_ALREADY_SIGNED）';
      await loadS20(el, S20.code);   // 同步组状态（此时通常已是 COMPLETED）
      showErr(errBox, line);         // loadS20 会清错误行，这里补回后端原文
      return;
    }
    // ② 非施工中：另一条 409
    if (e && e.code === 'NOT_IN_CONSTRUCTION') {
      const line = '非施工中：' + (e.message || '当前项目组不在施工中，不能验收')
        + '（HTTP ' + e.status + ' · NOT_IN_CONSTRUCTION）。这与「已签署」是两个不同的 409。';
      await loadS20(el, S20.code);
      showErr(errBox, line);
      return;
    }
    // ③ 权限：403 走无权限分支卡（但保留主内容 —— 本角色读质保清单的权限是另一条 ACL）
    if (e && e.status === 403) {
      S20.signDenied = '后端拒绝签署：' + ((e && e.message) || errText(e))
        + '（HTTP 403 · ' + (e.code || '') + '）。签署白名单：业主 / 监理 / 平台管理员。';
      s20Visible(el, true, true);
      setOv(el, 's20-perm-text', S20.signDenied);
      showErr(errBox, S20.signDenied);
      renderS20(el);
      return;
    }
    showErr(errBox, errLine('签署失败', e));
  }
}

// ============================================================
// 屏 22 · AI 智能体中心（GET /api/v2/agents · GET /api/v2/agents/actions）
// ------------------------------------------------------------
// 本屏只做一件事：把「有依据的事实」和「没有依据的指标」分开摆。
//   ① 名册 10 条、5+5 角色分布、每条的服务组数 / 组编号 / 本周调用次数，全部取后端投影；
//      后端已按 role → code 排好序，前端**不重排、不过滤**；
//   ② summary 的 groupsWithSeat / totalSeatSlots **成对**显示并解释：
//      60 是「席位槽」（组数 × 2 类席位），不是「60 个智能体」；
//   ③ 「本周调用」现在有真实数据源：后端 weekCalls（一次 AI 动作 = 一次调用，
//      初估 / 迭代 / 出稿 / 拆分四类，分项见 byAction；
//      自然周按 UTC 周一 00:00 起算）。直接显示 total 与 weekStartsAt，**不编数字**；
//      仍无源的「自动反馈率 / 待确认建议」两项原样显示「未建模」——
//      不填 0（会被读成「这周真的一次都没调」）、不填「—」（会被读成还在加载）；
//   ④ actions 现在返回真实调用记录：有就画列表（执行智能体 / 触发人 / 项目组 / 结果），
//      空集表示「还没人发起过初估」，把后端 note 原样贴出来，不拿 audit 凑行；
//   ⑤ 不画「确认建议」按钮：POST /{id}/confirm 后端没实现（没有「建议」概念），
//      摆一个点了 404 的按钮就是骗人。
// 权限：OWNER / PROJECT_ADMIN / ADMIN 与 AI 智能体（AI_BUDGET / AI_DOC，方案 B：只读自己）；
// 其余角色 403 → 无权限分支卡（后端 message 原文透传）。
// ============================================================
// 【历史】2026-12-11 曾把 S22_ROLES 改名为与后端同名的 AGENT_ROSTER_ROLES，让 verify:defs 的
// 「同名不同处」检查看得见它（沉默的重复 → 可见的重复）。
// 【2026-12-23 合并单一真源】AGENT_ROSTER_ROLES 真源在 shared/auth.js，经
// /api/meta.agentRosterRoles 下发；本地不再存字面量镜像（原 const 已删）。
function agentRosterRolesOf(meta) {
  const a = meta && Array.isArray(meta.agentRosterRoles) ? meta.agentRosterRoles : null;
  return (a && a.length) ? a : ['OWNER', 'PROJECT_ADMIN', 'ADMIN', 'AI_BUDGET', 'AI_DOC'];
}
// 方案 B（2026-12-15）：AI_BUDGET / AI_DOC 也进可见角色，但服务端对它们强制收窄：
//   GET /agents 只返回自己那一行、summary 按自己重算；
//   GET /agents/actions 强制 agentId = 登录 userId（不信任 query）。
const S22_AI_SELF_ROLES = ['AI_BUDGET', 'AI_DOC'];   // 只读「自己」的角色：屏上文案要改成自查口径
/** seatType → 中文（后端一对一：aiBudgetIds = 材料预算席位，aiDocIds = 资料席位） */
const S22_SEAT_LABELS = { aiBudgetIds: '材料预算席位', aiDocIds: '资料席位' };
/** 账号状态 → 色标；文字仍取后端 statusLabel，不另建中英映射 */
const S22_STATUS_TAG = { APPROVED: 'green', PENDING: 'amber', SUSPENDED: 'red', REJECTED: 'red' };
/** 两个无源指标的统一文案：与后端 notModeled 的两个词一一对应，不另写措辞 */
const S22_NOT_MODELED_TEXT = '未建模';

const S22 = {
  seq: 0, bound: false, meta: null, role: '', groups: [], code: '',
  mode: 'loading', items: [], summary: null, weekCalls: null,
  notModeled: [], currentGroup: null,
  actions: null, actionsNote: '', actionsErr: null,
};

function enterS22(el) {
  if (!el) return;
  if (!S22.bound) {
    S22.bound = true;
    const reload = $('#s22-reload', el);
    if (reload) reload.addEventListener('click', function () { loadS22(el, S22.code); });
  }
  loadS22(el);
}

function s22Visible(el, perm, main) {
  const p = $('#s22-branch-perm', el);
  if (p) p.hidden = !perm;
  const m = $('#s22-main', el);
  if (m) m.hidden = !main;
}

/** 名册一条：编号 + 名称 / 角色 · 席位类型 · 服务组数 / 服务组编号 / 状态标 */
function s22RosterRow(it) {
  const seat = S22_SEAT_LABELS[String(it.seatType || '')] || '席位类型未定义';
  const codes = Array.isArray(it.groupCodes) ? it.groupCodes : [];
  const st = String(it.status || '');
  const tag = S22_STATUS_TAG[st] || 'line';
  return '<div class="tl-item">'
    + '<span class="grow">'
    + '<span class="tn">' + esc(String(it.code || '—') + ' · ' + (it.name || '未命名智能体')) + '</span>'
    + '<span class="ts">' + esc((it.roleLabel || it.role || '—') + ' · ' + seat
      + ' · 服务 ' + (Number(it.groupCount) || 0) + ' 个组'
      + ' · 本周调用 ' + (Number(it.weekCalls) || 0) + ' 次') + '</span>'
    + '<span class="ts">' + (codes.length ? esc(codes.join(' · ')) : '未在任何组任职') + '</span>'
    + '</span>'
    + '<span class="tag ' + tag + '">' + esc(it.statusLabel || st || '—') + '</span>'
    + '</div>';
}

/** 动作记录区：空集 → 只贴后端 note，不画空表格 */
function renderS22Actions(el) {
  const box = $('[data-ov-rows="s22-actions"]', el);
  const head = $('[data-ov="s22-actions-head"]', el);
  const setHead = function (t, cls) {
    if (!head) return;
    head.textContent = t;
    head.className = 'tag ' + (cls || 'line');
  };

  if (S22.actionsErr) {
    setHead('读取失败', 'red');
    if (box) box.innerHTML = '<div class="ph-load">' + esc(errLine('动作记录读取失败', S22.actionsErr)) + '</div>';
    return;
  }
  if (!Array.isArray(S22.actions)) {
    setHead('加载中…', 'line');
    if (box) box.innerHTML = '<div class="ph-load">加载中…</div>';
    return;
  }
  if (!S22.actions.length) {
    // 空集 = 「还没人发起过 AI 初估」，不是「功能未建模」，也不是故障。
    // 只贴后端口径说明，不画表头、不画「0 条」的空表格，更不拿 audit 凑行。
    setHead('暂无记录', 'line');
    if (box) {
      box.innerHTML = '<div class="ph-load">'
        + esc(S22.actionsNote || '当前没有 AI 调用记录；一次 AI 动作记为一次调用（初估 / 迭代 / 出稿 / 拆分）。') + '</div>';
    }
    return;
  }
  setHead(S22.actions.length + ' 条', 'green');
  if (box) {
    // 真实记录：执行者（agentCode）与触发人（triggeredByRole）分开摆，
    // 别把「谁点的按钮」当成「谁算的价」—— 后端也是这么分开存的。
    box.innerHTML = '<div class="tl-list">' + S22.actions.map(function (a) {
      const r = (a && a.result) || {};
      const who = (a && (a.agentCode || a.agentName))
        ? ((a.agentCode || '—') + (a.agentName ? ' ' + a.agentName : ''))
        : '本组 AI 预算席位空缺';
      const trigger = (a && a.triggeredByRole)
        ? metaRoleLabel(S22.meta, a.triggeredByRole) + ' 触发' : '';
      const t = String((a && a.at) || '');
      const meta = [a && a.projectId, trigger, t ? fmtLocalDT(t) : ''].filter(Boolean).join(' · ');
      const amount = r.amountTotal != null ? fmtMoney2(r.amountTotal) : '—';
      // 【一句「新算/重算」只对初估成立】出稿、拆分、迭代的金额不是「算出来」的，
      // 而是把已有金额落库/拆开；沿用旧文案会让一条「清单拆分 ¥117,760 新算」读起来像重算了价。
      // 只有 estimate 会带 changed:false（AI 又算了一遍、结果没变），其余三类落库时恒为 true。
      const changedText = a && a.action === 'BUDGET_ESTIMATE'
        ? (r.changed ? '新算' : '重算（值未变，仍算一次调用）')
        : (r.changed ? '已执行' : '未产生变更');
      const detail = amount + ' · ' + changedText
        + (r.area ? ' · ' + fmtNum(r.area) + '㎡' : '');
      return '<div class="tl-item"><span class="grow">'
        + '<span class="tn">' + esc((a && (a.actionLabel || a.action)) || '未命名动作')
        + ' · ' + esc(who) + '</span>'
        + '<span class="ts">' + esc(meta) + '</span>'
        + '<span class="ts">' + esc(detail) + '</span>'
        + '</span></div>';
    }).join('') + '</div>';
  }
}

function renderS22(el) {
  if (S22.mode !== 'ok') return;
  s22Visible(el, false, true);

  const s = S22.summary || {};
  const total = Number(s.total) || 0;
  const list = S22.items;
  const wk = S22.weekCalls || {};

  // ---------- KPI：前 2 格有真实数据源，后 2 格仍显式「未建模」 ----------
  setOv(el, 's22-k-total', String(total));
  setOv(el, 's22-k-calls', String(Number(wk.total) || 0));
  setOv(el, 's22-k-feedback', S22_NOT_MODELED_TEXT);
  setOv(el, 's22-k-suggest', S22_NOT_MODELED_TEXT);
  // 措辞直接用后端 notModeled 的两个词，不自己另写一套
  const nm = S22.notModeled.length ? S22.notModeled : ['自动反馈率', '待确认建议'];
  setOv(el, 's22-nm-note', '「本周调用」来自真实调用记录：一次 AI 动作记为一次调用'
    + '（AI 初估 / 方案迭代 / 预算书出稿 / 清单拆分各记一次，分项见下方），'
    + '本周起算 ' + (wk.weekStartsAt ? fmtLocalDT(wk.weekStartsAt) : '—') + '（UTC 周一），'
    + '重复初估也计入（结果没变，AI 确实又算了一遍）。'
    + '其中有效变更 ' + (Number(wk.changedTrue) || 0) + ' 次、重复计算 ' + (Number(wk.changedFalse) || 0)
    + ' 次（两者之和 = 本周调用 ' + (Number(wk.total) || 0) + '）。'
    + '后端 notModeled 中仍无数据源的两项：' + nm.join(' / ')
    + ' —— 它们是「功能还没建模」，不是「数值为 0」。');

  // 本周调用的动作分项（byAction）：键集合由后端给（恒含全部动作，值为 0 也给），
  // 中文名取后端 byActionLabels（同源 AGENT_CALL_ACTIONS），前端不另抄一份映射。
  // 【为什么全 0 也显示】0 是真实数字（「这周真的没做过清单撤回」），不是「没数据」；
  // 只有 weekCalls 整个缺失（未加载/无权限）才显示「—」，不写成 0。
  const hasWk = S22.weekCalls && wk && typeof wk === 'object';
  if (hasWk && wk.byAction && typeof wk.byAction === 'object') {
    const labels = wk.byActionLabels || {};
    const parts = Object.keys(wk.byAction).map(function (k) {
      const label = labels[k] || k;
      return label + ' ' + (Number(wk.byAction[k]) || 0) + ' 次';
    });
    setOv(el, 's22-byaction',
      parts.length
        ? '本周分项（byAction）：' + parts.join(' · ')
          + '（分项之和 = 本周调用 ' + (Number(wk.total) || 0) + '）'
        : '本周分项：后端未返回 byAction（按「无分项」显示，不编数字）');
  } else {
    setOv(el, 's22-byaction', '—');
  }

  const allowed = agentRosterRolesOf(S22.meta).indexOf(String(S22.role || '')) >= 0;
  const isAiSelf = S22_AI_SELF_ROLES.indexOf(String(S22.role || '')) >= 0;
  setOv(el, 's22-role', '当前角色 ' + metaRoleLabel(S22.meta, S22.role) + ' · '
    + (allowed ? '可查看智能体名册' : '不在名册可见角色内')
    + (isAiSelf
      ? ' · 当前为 AI 自助口径：只显示你自己那一行，summary 与调用记录均按本人重算（服务端强制收窄）'
      : ' · 名册是全平台口径（' + total + ' 个 AI 账号），不随项目组变化'));

  // ---------- 名册：按角色分段，段序 = 后端 items 的先后（不重排） ----------
  const roster = $('[data-ov-rows="s22-roster"]', el);
  const order = [];
  list.forEach(function (it) {
    const r = String(it.role || '');
    if (order.indexOf(r) < 0) order.push(r);
  });
  setOv(el, 's22-roster-head', list.length
    ? total + ' 条 · ' + order.map(function (r) {
      const rows = list.filter(function (x) { return String(x.role) === r; });
      return (rows[0] || {}).roleLabel || r;
    }).join(' / ')
    : '0 条');
  if (roster) {
    if (!list.length) {
      roster.innerHTML = '<div class="ph-load">名册为空：groupAccounts 里没有 AI_ 前缀的账号。</div>';
    } else {
      roster.innerHTML = '<div class="stack s10">' + order.map(function (r) {
        const rows = list.filter(function (x) { return String(x.role) === r; });
        const lb = (rows[0] || {}).roleLabel || r;
        const seat = S22_SEAT_LABELS[String((rows[0] || {}).seatType || '')] || '—';
        return '<div>'
          + '<div class="sk-row"><span class="rk"><b>' + esc(lb) + '</b></span>'
          + '<span class="rv">' + esc(rows.length + ' 个 · ' + seat) + '</span></div>'
          + '<div class="tl-list">' + rows.map(s22RosterRow).join('') + '</div>'
          + '</div>';
      }).join('') + '</div>';
    }
  }

  // ---------- 席位概览：两个数成对出现，并用「在任合计」自洽核对 ----------
  const withSeat = Number(s.groupsWithSeat) || 0;
  const slots = Number(s.totalSeatSlots) || 0;
  const inService = list.reduce(function (a, it) { return a + (Number(it.groupCount) || 0); }, 0);
  setOv(el, 's22-seat-head', withSeat + ' 组有席位 / ' + slots + ' 席位槽');
  setOv(el, 's22-seat-groups', String(withSeat));
  setOv(el, 's22-seat-slots', String(slots));
  if (isAiSelf) {
    // 方案 B：AI 自助视角下 summary 是「自己」的口径（groupsWithSeat = 自己占席位的组数，
    // totalSeatSlots = 1），不能套全平台的「组数 × 2 类席位」文案。
    setOv(el, 's22-seat-note', '当前为 AI 自助口径：按登录账号重算 —— '
      + '你占席位的组 ' + withSeat + ' 个 / 自身席位容量 ' + slots + ' 个席位槽；'
      + '名册里只显示你自己的那一行（' + total + ' 条）。全平台席位概览不对 AI 账号开放。');
  } else {
    setOv(el, 's22-seat-note', withSeat + ' 个组都配了 AI 席位，编制容量 ' + slots + ' 个席位槽'
      + '（= 项目组数 × 2 类席位）。' + slots + ' 是席位槽、不是智能体数：常驻智能体只有 ' + total + ' 个，'
      + '每个 AI 同时在多个组任职，各 AI 服务组数合计 ' + inService + ' 个'
      + (inService === slots
        ? '，与编制容量相等 —— 当前没有空席位槽。'
        : '，比编制容量少 ' + (slots - inService) + ' 个 —— 说明有空席位槽。'));
  }

  // ---------- 本组席位：只有传了 projectId 后端才回 currentGroup ----------
  const cur = S22.currentGroup;
  const card = $('#s22-current', el);
  if (card) card.hidden = !cur;
  const picker = $('#s22-group', el);
  if (picker && !S22.groups.length) {
    picker.innerHTML = '<option value="">（当前账号无可见项目组）</option>';
    picker.disabled = true;
  }
  if (cur) {
    const nameOf = function (id) {
      const hit = list.filter(function (x) { return String(x.id) === String(id); })[0];
      return hit ? (String(hit.code || '') + ' ' + (hit.name || '')).trim() : String(id);
    };
    const b = (Array.isArray(cur.aiBudgetIds) ? cur.aiBudgetIds : []).map(nameOf);
    const d = (Array.isArray(cur.aiDocIds) ? cur.aiDocIds : []).map(nameOf);
    setOv(el, 's22-cur-code', cur.groupCode || S22.code || '—');
    setOv(el, 's22-cur-budget', b.length ? b.join(' / ') : '空缺（本组无 AI 预算员在任）');
    setOv(el, 's22-cur-doc', d.length ? d.join(' / ') : '空缺（本组无 AI 资料员在任）');
    setOv(el, 's22-cur-note', '席位归属由后端从 designatedMembers 反查，不读账号上的 groupIds 快照'
      + '（那是种子落盘的轮转结果，席位增删后会漂移，反查才是「此刻谁在本组任职」）。');
  }

  renderS22Actions(el);
  if (isAiSelf) {
    setOv(el, 's22-hint', 'GET /api/v2/agents 已按当前 AI 账号收窄：名册只有自己那一行，summary 按本人重算；'
      + '「本组席位」只回你自己在该组的席位归属。'
      + ' GET /api/v2/agents/actions 强制 agentId = 登录账号，传别人的 agentId 不生效。');
  } else {
    setOv(el, 's22-hint', (cur
      ? '名册与席位概览来自 GET /api/v2/agents（全平台口径）；本组席位按所选项目组传 projectId 取得。'
      : '名册已正常读取（全平台口径）；「本组席位」需要项目组上下文，当前账号没有可见项目组，故不显示该卡。')
      + ' 动作记录来自 GET /api/v2/agents/actions，只认 AI 初估的真实调用，不用人工操作凑数。');
  }
}

async function loadS22(el, keepCode) {
  const seq = ++S22.seq;
  S22.mode = 'loading';
  S22.actionsErr = null;
  s22Visible(el, false, true);
  fillOv(el, ['s22-k-total', 's22-k-calls', 's22-k-feedback', 's22-k-suggest', 's22-nm-note', 's22-byaction', 's22-role',
    's22-roster-head', 's22-seat-head', 's22-seat-groups', 's22-seat-slots', 's22-seat-note',
    's22-cur-code', 's22-cur-budget', 's22-cur-doc', 's22-cur-note', 's22-actions-head', 's22-hint'], '加载中…');
  const rb = $('[data-ov-rows="s22-roster"]', el);
  if (rb) rb.innerHTML = '<div class="ph-load">加载中…</div>';
  const ab = $('[data-ov-rows="s22-actions"]', el);
  if (ab) ab.innerHTML = '<div class="ph-load">加载中…</div>';
  showErr($('#s22-err', el), '');
  const st0 = $('.status .st-right', el);
  if (st0) st0.textContent = '加载中…';

  try {
    const meta = await getMeta();
    const meRes = await api('/api/auth/me');
    const groups = await loadMyGroups();
    if (seq !== S22.seq) return;
    S22.meta = meta;
    S22.role = String(((meRes || {}).user || {}).role || '');
    S22.groups = groups;

    // 选组：只为「本组席位」传 projectId —— 名册本身是全平台口径，与项目组无关
    let code = keepCode || S22.code;
    if (!code || !groups.some(function (g) { return g.code === code; })) {
      const ctx = await getCtx();
      code = (ctx && ctx.code) || String(((groups[0] || {}).code) || '');
    }
    if (seq !== S22.seq) return;
    S22.code = code || '';
    if (groups.length) fillGroupPickerShort($('#s22-group', el), groups, S22.code, function (v) { loadS22(el, v); });

    const roster = await api('/api/v2/agents', { query: S22.code ? { projectId: S22.code, today: todayLocalDate() } : { today: todayLocalDate() } });
    if (seq !== S22.seq) return;
    S22.items = (roster && Array.isArray(roster.items)) ? roster.items : [];
    S22.summary = (roster && roster.summary) || null;
    S22.weekCalls = (roster && roster.weekCalls) || null;
    S22.notModeled = (roster && Array.isArray(roster.notModeled)) ? roster.notModeled.slice() : [];
    S22.currentGroup = (roster && roster.currentGroup) || null;
    S22.actions = null;
    S22.mode = 'ok';
    renderS22(el);

    const st1 = $('.status .st-right', el);
    if (st1) st1.textContent = '实时 · ' + S22.items.length + ' 个智能体';

    // 动作记录单独取：两个端点、两种数据现实，它失败不该把名册一起拖黑
    try {
      const act = await api('/api/v2/agents/actions');
      if (seq !== S22.seq) return;
      S22.actions = (act && Array.isArray(act.items)) ? act.items : [];
      S22.actionsNote = String((act && act.note) || '');
    } catch (e2) {
      if (seq !== S22.seq) return;
      if (e2 && e2.status === 401) return;
      S22.actionsErr = e2;
    }
    renderS22Actions(el);
  } catch (e) {
    if (seq !== S22.seq) return;
    if (e && e.status === 401) return;
    if (e && e.status === 403) {
      S22.mode = 'perm';
      s22Visible(el, true, false);
      // 占位回到「—」而不是留在「加载中…」：无权限是终态，不该看起来还在等数据。
      // 也**不能**写成 0 —— 0 会被读成「有 0 个智能体」。
      fillOv(el, ['s22-k-total', 's22-k-calls', 's22-k-feedback', 's22-k-suggest', 's22-nm-note', 's22-byaction', 's22-role',
        's22-roster-head', 's22-seat-head', 's22-seat-groups', 's22-seat-slots', 's22-seat-note',
        's22-cur-code', 's22-cur-budget', 's22-cur-doc', 's22-cur-note'], '—');
      setOv(el, 's22-perm-text', '后端拒绝：' + ((e && e.message) || errText(e))
        + '（HTTP 403 · ' + (e.code || '') + '）。本屏仅业主 / 项目管理员 / 平台管理员与 AI 智能体'
        + '（AI 账号只可查看自己的调用记录）可查看；设计 / 施工 / 监理 / 供应商一律 403。');
      setOv(el, 's22-hint', '名册数据未读取：本屏不显示任何占位数字，避免把「看不到」误读成「没有」。');
      const st2 = $('.status .st-right', el);
      if (st2) st2.textContent = '无权限 · 403';
      return;
    }
    S22.mode = 'fail';
    s22Visible(el, false, false);
    setOv(el, 's22-hint', '加载失败：' + ((e && e.message) || errText(e)));
    showErr($('#s22-err', el), errLine('加载失败', e)
      + (e && e.code === 'SCOPE_REQUIRED' ? '（projectId 上下文无效）' : ''));
    const st3 = $('.status .st-right', el);
    if (st3) st3.textContent = '加载失败';
  }
}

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
