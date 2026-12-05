/**
 * 48 屏 UI 套件 · v2 路由骨架
 * ------------------------------------------------------------
 * 只做三件事：hash 路由（#/s01 ~ #/s48）、翻页、屏号计数。
 * 明确不做：不发起任何 fetch、不读 localStorage、不含登录与鉴权。
 * 数据位置一律保持 .ph「待接入」占位，等阶段 1 接真实接口。
 *
 * 与旧前端的关系：public/app.js 用的是 #/xxx 路由，本页是独立文件
 * （/v2/index.html），两者不同文档、互不影响；为便于人工辨识，本页
 * 统一使用 #/sNN 形式（套件原型用的是 #sNN）。
 */
(function () {
  'use strict';

  var TOTAL = 48;

  // ---------- 屏索引：从 DOM 里读，避免再造一份 48 屏清单 ----------
  var units = Array.prototype.slice.call(document.querySelectorAll('.unit[data-screen]'));
  var byNo = {};
  units.forEach(function (el) {
    byNo[el.getAttribute('data-screen')] = el;
  });

  var elPrev = document.getElementById('sk-prev');
  var elNext = document.getElementById('sk-next');
  var elCur = document.getElementById('sk-cur');
  var elTitle = document.getElementById('sk-title');
  var elJump = document.getElementById('sk-jump');
  var stage = document.querySelector('.sk-stage');

  // ---------- 工具 ----------
  var pad2 = function (n) { return (n < 10 ? '0' : '') + n; };

  // 屏号合法化：01–48，越界或非法一律回落 01
  function normalize(no) {
    var n = parseInt(no, 10);
    if (!Number.isFinite(n) || n < 1 || n > TOTAL) return '01';
    return pad2(n);
  }

  // 从 location.hash 解析屏号；无 hash / 非法 hash 都回落 01
  function readHash() {
    var m = /^#\/s(\d{1,2})$/.exec(window.location.hash || '');
    return m ? normalize(m[1]) : '';
  }

  // ---------- 渲染当前屏（只显示一屏，其余 hidden） ----------
  function render(no, opts) {
    var el = byNo[no];
    if (!el) return;

    units.forEach(function (u) { u.hidden = u !== el; });

    // 顶部计数 + 标题
    if (elCur) elCur.textContent = no;
    var title = titleOf(el);
    if (elTitle) elTitle.textContent = title ? ' · ' + title : '';
    document.title = '屏 ' + no + ' / ' + TOTAL + ' · ' + (title || '48 屏路由骨架');

    // 翻页按钮可用性
    var idx = parseInt(no, 10);
    if (elPrev) elPrev.disabled = idx <= 1;
    if (elNext) elNext.disabled = idx >= TOTAL;
    if (elJump && elJump.value !== no) elJump.value = no;

    // 屏内上一个 / 下一个
    Array.prototype.forEach.call(el.querySelectorAll('[data-nav]'), function (b) {
      var dir = b.getAttribute('data-nav');
      b.disabled = (dir === 'prev' && idx <= 1) || (dir === 'next' && idx >= TOTAL);
    });

    // 换屏回到顶部；键盘翻页时不抢焦点，鼠标点击时把焦点交回工具条按钮
    if (stage && !opts.keepScroll) window.scrollTo(0, 0);
  }

  function titleOf(el) {
    var t = el && el.querySelector('.unit-title');
    return t ? t.textContent : '';
  }

  // ---------- 跳转（统一走 hash，保证可分享 / 可前进后退） ----------
  function go(no) {
    var target = '#/s' + normalize(no);
    if (window.location.hash === target) render(normalize(no), {});
    else window.location.hash = target;
  }

  function step(delta) {
    var cur = normalize(readHash() || '01');
    go(parseInt(cur, 10) + delta);
  }

  // ---------- hash 变化 ----------
  function onRoute() {
    var no = readHash();
    if (!no) {
      // 无 hash / 非法 hash：补写 #/s01（用 replaceState 避免污染历史栈）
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

  // ---------- 工具条 ----------
  if (elPrev) elPrev.addEventListener('click', function () { step(-1); });
  if (elNext) elNext.addEventListener('click', function () { step(1); });

  if (elJump) {
    units.forEach(function (el) {
      var no = el.getAttribute('data-screen');
      var opt = document.createElement('option');
      opt.value = no;
      opt.textContent = no + ' · ' + titleOf(el);
      elJump.appendChild(opt);
    });
    elJump.addEventListener('change', function () {
      if (elJump.value) go(elJump.value);
      elJump.blur();
    });
  }

  // ---------- 键盘：← / → 翻屏，Home / End 到首尾 ----------
  document.addEventListener('keydown', function (e) {
    var t = e.target;
    var tag = t && t.tagName ? t.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'select' || tag === 'textarea' || (t && t.isContentEditable)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
    else if (e.key === 'Home') { e.preventDefault(); go(1); }
    else if (e.key === 'End') { e.preventDefault(); go(TOTAL); }
  });

  // ---------- 屏内翻页按钮 ----------
  document.addEventListener('click', function (e) {
    var nav = e.target && e.target.closest ? e.target.closest('[data-nav]') : null;
    if (nav) { step(nav.getAttribute('data-nav') === 'next' ? 1 : -1); return; }

    // 骨架阶段：任何业务按钮都不发请求，只提示"该屏要接的接口"
    var stub = e.target && e.target.closest ? e.target.closest('[data-stub]') : null;
    if (stub) {
      var sec = stub.closest('.unit[data-screen]');
      var api = sec ? sec.getAttribute('data-api') : '';
      toast('骨架阶段不接数据：本屏待接入 ' + (api || '—'));
    }
  });

  // ---------- 轻提示 ----------
  var toastEl = null;
  var toastTimer = 0;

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
    toastTimer = window.setTimeout(function () { toastEl.classList.remove('on'); }, 2200);
  }

  // ---------- 启动 ----------
  window.addEventListener('hashchange', onRoute);
  onRoute();
})();
