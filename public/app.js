(function () {
  'use strict';

  const state = {
    token: (typeof localStorage !== 'undefined' && localStorage.getItem('ops_token')) || '',
    user: null, meta: null, busy: false, cache: {},
  };

  const esc = (v) => String(v === null || v === undefined ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const fmtMoney = (v) => (v === null || v === undefined || v === '') ? '—' : '¥' + Number(v || 0).toLocaleString('zh-CN');
  const fmtDate = (v) => v ? String(v).slice(0, 10) : '—';
  const fmtNum = (v) => (v === null || v === undefined || v === '') ? '—' : Number(v || 0).toLocaleString('zh-CN');

  // ---------------------------------------------------------------------------
  // 时区：时间戳一律转「浏览器本地时区」再显示
  // ---------------------------------------------------------------------------
  // 后端所有时间都由 new Date().toISOString() 生成，即 UTC。直接 String(v).slice(0,10)
  // 等于按 UTC 显示，东八区 00:00–08:00 之间会把「今天」显示成昨天，整差一天。
  //
  // 实现与 public/v2/skeleton.js 的 fmtLocalDT / fmtLocalDate / todayLocalDate 保持同语义。
  // 【为什么照抄而不是另写】本项目已在「同一口径两处实现」上吃过三次亏
  // （见 shared/budget_window.js 顶部注释）——两套实现必然分叉。
  //
  // 与 v2 的一处差异：v2 的 fmtDate 认不出脏值返回 '—'，本文件的 fmtDate 会原样返回
  // （fmtDate('abc') === 'abc'），所以这里不能靠 fmtDate 判断脏值，改为 Date.parse 独立判断。
  const pad2 = (n) => String(n).padStart(2, '0');
  const isPureDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);

  /** 时间戳 → 本地 'YYYY-MM-DD HH:mm'；纯日期原样返回；脏值返回 '—' */
  const fmtLocalDT = (v) => {
    const s = String(v === null || v === undefined ? '' : v).trim();
    if (!s) return '—';
    if (isPureDate(s)) return s;            // 纯日期没有时刻，偏移会改错日子
    const t = Date.parse(s);
    if (!Number.isFinite(t)) return '—';    // 脏值不造 Invalid Date / undefined
    const d = new Date(t);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
      + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  };

  /** 时间戳 → 本地 'YYYY-MM-DD'；纯日期原样返回；脏值返回 '—' */
  const fmtLocalDate = (v) => {
    const s = String(v === null || v === undefined ? '' : v).trim();
    if (!s) return '—';
    if (isPureDate(s)) return s;
    const t = Date.parse(s);
    if (!Number.isFinite(t)) return '—';
    const d = new Date(t);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  };

  /** 「本地今天」'YYYY-MM-DD'——不要用 toISOString().slice(0,10)，那是 UTC 日期 */
  const todayLocalDate = () => {
    const d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  };

  // 纯 SVG 组合图表：柱 + 折线双系列，数据全部来自服务端聚合
  function comboChart(cfg) {
    const W = 680, H = cfg.height || 236;
    const L = 52, R = 18, T = 38, B = 56;
    const labels = cfg.labels || [];
    const bars = cfg.bars || [], lines = cfg.lines || [];
    const all = bars.flatMap((s) => s.values).concat(lines.flatMap((s) => s.values)).map((n) => Number(n) || 0);
    let yMax = Number(cfg.yMax) || Math.max(1, ...all) * 1.2;
    if (!Number.isFinite(yMax) || yMax <= 0) yMax = 100;
    const plotW = W - L - R, plotH = H - T - B;
    const n = Math.max(1, labels.length);
    const groupW = plotW / n;
    const barW = Math.min(26, groupW / (bars.length + 1.4));
    const yOf = (v) => T + plotH - (Math.max(0, Number(v) || 0) / yMax) * plotH;
    let out = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(cfg.title || '组合图表')}" xmlns="http://www.w3.org/2000/svg">`;
    out += `<rect x="0" y="0" width="${W}" height="${H}" rx="10" fill="#ffffff"/>`;
    out += `<text x="${L}" y="20" font-size="13" font-weight="700" fill="#1e4f86" font-family="Microsoft YaHei">${esc(cfg.title || '')}</text>`;
    for (let i = 0; i <= 4; i++) {
      const val = (yMax / 4) * i;
      const y = T + plotH - (plotH / 4) * i;
      out += `<line x1="${L}" y1="${y}" x2="${W - R}" y2="${y}" stroke="#e8eff7" stroke-width="1"/>`;
      out += `<text x="${L - 7}" y="${y + 4}" text-anchor="end" font-size="10" fill="#7b8ca1" font-family="Microsoft YaHei">${Math.round(val)}</text>`;
    }
    let lx = L + 4;
    const legend = bars.concat(lines);
    for (const s of legend) {
      out += `<rect x="${lx}" y="26" width="9" height="9" rx="2" fill="${s.color}"/>`;
      out += `<text x="${lx + 13}" y="34" font-size="10" fill="#51647a" font-family="Microsoft YaHei">${esc(s.name)}</text>`;
      lx += 16 + String(s.name).length * 11 + 14;
    }
    labels.forEach((label, i) => {
      const cx = L + groupW * (i + 0.5);
      bars.forEach((s, j) => {
        const v = Number(s.values[i]) || 0;
        const x = cx - (bars.length * barW) / 2 + j * barW;
        const y = yOf(v);
        out += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(barW - 3).toFixed(1)}" height="${Math.max(0, T + plotH - y).toFixed(1)}" rx="2" fill="${s.color}"><title>${esc(label)} · ${esc(s.name)} ${v}</title></rect>`;
      });
      const short = String(label).length > 6 ? String(label).slice(0, 6) + '…' : String(label);
      out += `<text x="${cx.toFixed(1)}" y="${T + plotH + 18}" text-anchor="middle" font-size="10" fill="#51647a" font-family="Microsoft YaHei"><title>${esc(label)}</title>${esc(short)}</text>`;
    });
    lines.forEach((s) => {
      const pts = labels.map((_, i) => `${(L + groupW * (i + 0.5)).toFixed(1)},${yOf(s.values[i]).toFixed(1)}`).join(' ');
      out += `<polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
      labels.forEach((_, i) => {
        const cx = L + groupW * (i + 0.5);
        out += `<circle cx="${cx.toFixed(1)}" cy="${yOf(s.values[i]).toFixed(1)}" r="3" fill="#fff" stroke="${s.color}" stroke-width="2"><title>${esc(s.name)} ${Number(s.values[i]) || 0}</title></circle>`;
      });
    });
    out += `<line x1="${L}" y1="${T + plotH}" x2="${W - R}" y2="${T + plotH}" stroke="#cddcec" stroke-width="1"/>`;
    out += '</svg>';
    return out;
  }

  const RES = {
    projects: {
      label: '项目资料', hint: '项目主档与状态跟踪；状态推进由管理员在后台执行',
      fields: [
        { k: 'code', l: '项目编号' }, { k: 'name', l: '项目名称', req: true },
        { k: 'customerId', l: '客户编号' }, { k: 'address', l: '项目地址' },
        { k: 'area', l: '面积(㎡)', t: 'number' }, { k: 'budgetTotal', l: '预算总额(元)', t: 'number' },
        { k: 'spent', l: '已支出(元)', t: 'number' }, { k: 'startDate', l: '开工日期', t: 'date' },
        { k: 'endDate', l: '计划竣工', t: 'date' },
      ],
      cols: ['code', 'name', 'status', 'area', 'budgetTotal', 'spent', 'startDate', 'endDate'],
    },
    customers: {
      label: '客户管理', hint: '客户档案；非管理员/业主仅可见脱敏字段',
      fields: [
        { k: 'name', l: '客户名称', req: true }, { k: 'phone', l: '联系电话' },
        { k: 'email', l: '邮箱' }, { k: 'type', l: '客户类型', opts: ['个人业主', '企业客户', '其他'] }, { k: 'note', l: '备注', t: 'textarea' },
      ],
      cols: ['name', 'phone', 'email', 'type', 'note'],
    },
    progress: {
      label: '施工计划与进度', hint: '计划前后对比：计划节点与实际完成百分比',
      fields: [
        { k: 'projectId', l: '项目编号', req: true }, { k: 'node', l: '施工节点', req: true },
        { k: 'planStart', l: '计划开始', t: 'date' }, { k: 'planEnd', l: '计划结束', t: 'date' },
        { k: 'actualStart', l: '实际开始', t: 'date' }, { k: 'actualEnd', l: '实际结束', t: 'date' },
        { k: 'percent', l: '完成百分比', t: 'number' }, { k: 'status', l: '状态', opts: ['TODO', 'DOING', 'DONE', 'BLOCKED'] },
        { k: 'note', l: '备注', t: 'textarea' },
      ],
      cols: ['node', 'planStart', 'planEnd', 'actualStart', 'actualEnd', 'percent', 'status'],
    },
    budgets: {
      label: '预算与成本', hint: '分类预算与实际支出；无权限角色金额显示为 —',
      fields: [
        { k: 'projectId', l: '项目编号', req: true }, { k: 'category', l: '费用类别', req: true },
        { k: 'planned', l: '计划金额(元)', t: 'number' }, { k: 'actual', l: '实际金额(元)', t: 'number' },
        { k: 'note', l: '备注', t: 'textarea' },
      ],
      cols: ['category', 'planned', 'actual', 'note', 'updatedAt'],
    },
    materials: {
      label: '材料合约', hint: '材料台账与到货验收状态',
      fields: [
        { k: 'projectId', l: '项目编号', req: true }, { k: 'name', l: '材料名称', req: true },
        { k: 'spec', l: '规格型号' }, { k: 'unit', l: '单位' }, { k: 'qty', l: '数量', t: 'number' },
        { k: 'unitPrice', l: '单价(元)', t: 'number' }, { k: 'supplier', l: '供应商' },
        { k: 'status', l: '状态', opts: ['待下单', '已下单', '已配送', '已验收', '已退货'] },
      ],
      cols: ['name', 'spec', 'qty', 'unit', 'unitPrice', 'supplier', 'status'],
    },
    changes: {
      label: '工程变更', hint: '变更申请、审批状态与工期/造价影响',
      fields: [
        { k: 'projectId', l: '项目编号', req: true }, { k: 'title', l: '变更事项', req: true },
        { k: 'reason', l: '变更原因', t: 'textarea' }, { k: 'deltaAmount', l: '造价增减(元)', t: 'number' },
        { k: 'deltaDays', l: '工期增减(天)', t: 'number' },
        { k: 'status', l: '审批状态', opts: ['待审批', '已批准', '已驳回'] },
      ],
      cols: ['title', 'reason', 'deltaAmount', 'deltaDays', 'status', 'createdAt'],
    },
    warranty: {
      label: '竣工与维保', hint: '竣工资料归档与维保期限跟踪',
      fields: [
        { k: 'projectId', l: '项目编号', req: true }, { k: 'item', l: '维保项目', req: true },
        { k: 'until', l: '维保至', t: 'date' }, { k: 'status', l: '状态', opts: ['维保中', '已到期', '已闭环'] },
        { k: 'contact', l: '服务联系方式' },
      ],
      cols: ['item', 'until', 'status', 'contact'],
    },
    messages: {
      label: '交流窗口', hint: '按项目隔离的协同消息；手机号/证件号自动打码',
      fields: [
        { k: 'projectId', l: '项目编号', req: true }, { k: 'content', l: '消息内容', t: 'textarea', req: true },
      ],
      cols: ['fromName', 'content', 'createdAt'],
    },
  };

  // 【阶段 1：v1 变更/材料/进度已迁移至新版】
  // 这三个域在 v1 只保留只读访问，写权限一律收掉。
  // 对应 v2 屏：progress → 屏 18/26、materials → 屏 25/42、changes → 屏 18/45。
  // 详见 docs/v1变更材料表单下线方案_20261206_v1.md
  const WRITABLE = {
    OWNER: ['messages'], DESIGN: ['messages'], SUPERVISOR: ['messages'],
    SUPPLIER: ['messages'], CONTRACTOR: ['messages'],
  };
  const canWrite = (key) => state.user && (state.user.role === 'ADMIN' || (WRITABLE[state.user.role] || []).includes(key));
  const canDelete = () => state.user && state.user.role === 'ADMIN';

  async function api(method, url, body) {
    const headers = { 'Content-Type': 'application/json' };
    if (state.token) headers.Authorization = 'Bearer ' + state.token;
    // 发布环境（分享网关）会剥离 Authorization 头，必须并行发送自定义头；服务端多候选匹配会话
    if (state.token) headers['X-Session-Token'] = state.token;
    if (method !== 'GET') headers['Idempotency-Key'] = 'ui-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    let res;
    try {
      res = await fetch(url, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
    } catch (e) {
      // 仅 fetch 本身 reject（断网 / 本地服务不可达）才提示「网络不可用」。
      // HTTP 4xx/5xx 走下面 json 分支保留 errCode/status，D-09 的 403/404/410 不得被误判为断网。
      try { toast('网络不可用，请检查本地服务', true); } catch (_) { /* ignore */ }
      const err = new Error('网络不可用，请检查本地服务');
      err.errCode = 'NETWORK_UNAVAILABLE'; err.status = 0;
      throw err;
    }
    let json;
    try { json = await res.json(); } catch { throw new Error('服务端返回异常'); }
    if (!res.ok || json.ok === false) {
      const err = new Error(json.message || '请求失败');
      err.errCode = json.errCode; err.status = res.status;
      // 锁定剩余秒数（仅 ACCOUNT_LOCKED 携带）：供调用方渲染「请 X 分钟后再试」。
      // 不放在 message 里解析 —— 从文案反解数字随措辞变动就失效。
      if (typeof json.remainSeconds === 'number') err.remainSeconds = json.remainSeconds;
      throw err;
    }
    return json.data;
  }

  // toast：能力守卫 + 空值防御（vm 沙箱 createElement 返回的是精简 mock）
  /**
   * 轻提示。
   *
   * @param {string} msg   文案（textContent 赋值，不走 innerHTML —— 防 XSS）
   * @param {boolean} isErr 是否错误样式
   * @param {'warn'} [level] 可选语义级别。目前只定义 'warn'：
   *   用于「等待 / 注意」这类非失败状态（如账号已锁定），
   *   与 isErr 的红色「失败」区分开 —— 用户看到红色会反复重试，
   *   但锁定期间重试多少次都没用，红色反而误导。
   *   不传时行为与改动前完全一致（123 个既有调用点均不传）。
   */
  function toast(msg, isErr, level) {
    try {
      if (typeof document === 'undefined') return;
      const box = document.getElementById('toast');
      if (!box) return;
      const el = document.createElement('div');
      // warn 优先于 err：两者同时成立时按「等待」呈现
      const cls = 'toast-item' + (level === 'warn' ? ' warn' : (isErr ? ' err' : ''));
      try { el.className = cls; } catch (_) { /* ignore */ }
      try { el.textContent = String(msg); } catch (_) { /* ignore */ }
      if (typeof box.appendChild === 'function') box.appendChild(el);
      if (typeof setTimeout !== 'undefined') {
        setTimeout(() => {
          try { if (el && typeof el.remove === 'function') el.remove(); } catch (_) { /* ignore */ }
        }, 3200);
      }
    } catch (_) { /* 能力缺失时静默降级，绝不阻断主流程 */ }
  }

  function openModal(title, bodyHtml, footerHtml) {
    const root = document.getElementById('modal-root');
    root.innerHTML = `<div class="modal-mask" data-mask="1"><div class="modal" data-stop="1">
      <h3>${esc(title)}</h3>${bodyHtml}
      <div class="modal-foot">${footerHtml || '<button class="btn ghost" data-action="modal-close">关闭</button>'}</div>
    </div></div>`;
  }
  function closeModal() { const root = document.getElementById('modal-root'); if (root) root.innerHTML = ''; }

  function formHtml(key, item) {
    const def = RES[key];
    let html = `<form data-form="resource" data-key="${key}" data-id="${esc(item ? item.id : '')}"><div class="form-row">`;
    for (const f of def.fields) {
      if (item && item.masked && item[f.k] === null) continue; // 被裁剪字段不回写
      const val = item ? (item[f.k] === null || item[f.k] === undefined ? '' : item[f.k]) : '';
      const req = f.req ? ' required' : '';
      let ctrl;
      if (f.opts) {
        ctrl = `<select name="${f.k}"${req}><option value="">请选择</option>${f.opts.map((o) => `<option value="${esc(o)}"${String(val) === o ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
      } else if (f.t === 'textarea') {
        ctrl = `<textarea name="${f.k}"${req}>${esc(val)}</textarea>`;
      } else {
        ctrl = `<input name="${f.k}" type="${f.t || 'text'}" value="${esc(val)}"${req}${f.t === 'number' ? ' step="any"' : ''}>`;
      }
      html += `<div class="field"><label>${esc(f.l)}${f.req ? ' *' : ''}</label>${ctrl}</div>`;
    }
    html += '</div></form>';
    return html;
  }

  function cellValue(key, k, row) {
    const v = row[k];
    if (['budgetTotal', 'spent', 'planned', 'actual', 'unitPrice', 'deltaAmount'].includes(k)) return fmtMoney(v);
    if (k === 'qty' || k === 'percent' || k === 'deltaDays') return v === null ? '—' : fmtNum(v) + (k === 'percent' ? '%' : '');
    if (k === 'createdAt' || k === 'updatedAt' || k === 'until') return fmtDate(v);
    if (k === 'status') {
      const cls = /已验收|DONE|已批准|APPROVED|施工中|ACTIVE|维保中|已闭环/.test(String(v)) ? 'ok' : /待审批|待下单|TODO|BLOCKED|PENDING/.test(String(v)) ? 'warn' : 'blue';
      return `<span class="badge ${cls}">${esc(v || '—')}</span>`;
    }
    return esc(v === null || v === undefined || v === '' ? '—' : v);
  }

  function tableHtml(key, rows) {
    const def = RES[key];
    if (!rows.length) return '<div class="empty">暂无数据，点击「新增」开始录入</div>';
    const cols = def.cols;
    let html = '<div class="table-wrap"><table><thead><tr>';
    for (const c of cols) {
      const f = def.fields.find((x) => x.k === c);
      html += `<th>${esc(f ? f.l : c === 'fromName' ? '发送人' : c)}</th>`;
    }
    html += '<th>操作</th></tr></thead><tbody>';
    for (const row of rows) {
      html += '<tr>';
      for (const c of cols) html += `<td>${cellValue(key, c, row)}</td>`;
      html += '<td><div class="ops">';
      if (canWrite(key)) html += `<button class="btn sm soft" data-action="edit" data-key="${key}" data-id="${esc(row.id)}">编辑</button>`;
      if (key === 'projects' && state.user.role === 'ADMIN') html += `<button class="btn sm soft" data-action="transition" data-id="${esc(row.id)}">推进状态</button>`;
      if (canDelete() && key !== 'messages') html += `<button class="btn sm danger" data-action="del" data-key="${key}" data-id="${esc(row.id)}">删除</button>`;
      html += '</div></td></tr>';
    }
    return html + '</tbody></table></div>';
  }

  // ---------- 前台 ----------
  function heroHtml(active) {
    return `<header class="hero"><div class="hero-nav">
      <div class="brand"><span class="brand-mark">⌂</span><span>室内家装工程项目管理智能平台</span></div>
      <div class="links">
        <a class="btn ghost" href="#/home">首页</a>
        <a class="btn ghost" href="#/login">登录</a>
        <a class="btn" href="#/register">注册申请</a>
      </div></div>
      <div class="hero-body">
        <div class="hero-kicker">INDOOR DECORATION · PROJECT OPS</div>
        <h1>一个平台，串起项目、客户、进度、预算与材料</h1>
        <p>面向业主、设计、监理、材料供应商与施工人员的协同工作台。管理员使用后台功能，其他人员注册后经认证审核方可进入平台；全过程留痕、按角色裁剪字段、支持只读分享。</p>
        <div class="hero-actions"><a class="btn" href="#/login">进入工作台</a><a class="btn ghost" href="#/register">提交认证申请</a></div>
      </div>
    </header>`;
  }

  const FEATURES = [
    ['◈', '项目全周期', '从筹备、施工、竣工到维保的状态机，节点计划与实际逐项对比。'],
    ['▦', '业务数据管理', '项目、客户、进度、预算、材料、变更、维保、交流八类台账可维护。'],
    ['↗', '分享访问', '为项目生成限时只读分享链接，敏感字段自动隐藏，可随时吊销。'],
    ['⚙', '管理员后台', '认证审核、账号停用、数据导入导出、审计留痕与演示数据重置。'],
  ];

  function homeHtml() {
    return heroHtml() + `<div class="feature-grid">${FEATURES.map(([ic, t, d]) =>
      `<div class="feature-card"><div class="ic">${ic}</div><h3>${esc(t)}</h3><p>${esc(d)}</p></div>`).join('')}</div>
      <div style="max-width:1180px;margin:0 auto;padding:0 6vw 30px">
        <div class="card"><div class="card-head"><h3>适用角色与准入</h3><span class="hint">服务端权限是唯一边界</span></div>
        <div class="split">
          <div><h4>平台管理员</h4><p class="muted">使用后台功能：审核认证、维护全量业务数据、查看审计、管理分享链接。内置账号，不允许自助注册。</p></div>
          <div><h4>业主 / 设计 / 监理 / 材料供应商 / 施工人员</h4><p class="muted">注册后进入待审核，管理员通过后按角色与参与项目访问；字段按角色裁剪，越权请求一律拦截。</p></div>
        </div></div></div>
      <div class="footer">在线演示环境 · 文件持久化 · 演示数据请勿用于生产</div>`;
  }

  // 公网访客不知道口令会卡在登录页，因此登录页固定展示一个「业主演示账号」；
  // 管理员账号只暴露用户名、不写口令（由运营方线下发放），避免公开页面直接给出管理员权限。
  function demoHtml() {
    return `<div class="auth-card"><h3>演示账号</h3>
      <div class="auth-note"><b>业主演示账号：own001</b>（口令由运营方线下发放，请勿在页面留存）<br>
        登录后默认进入项目组 PG-001，可查看项目资料、工程档案（业主可见 8 类）、业务流程与定向消息；只读分享页与验证入口无需登录即可访问。</div>
      <div class="auth-note" style="margin-top:12px">验证项目真伪：打开<a href="#/verify">验证入口</a>，用「公司 Code + 项目组编号」双因子只读核验（不发放会话、不替代登录、不返回业务资料）。</div>
      <div class="auth-note" style="margin-top:12px">新注册账号默认「待审核」（PENDING），管理员在「管理员后台 → 认证审核」通过并指派项目后方可登录；管理员账号（admin）口令由运营方线下持有，不在本页展示。</div>
    </div>`;
  }

  function loginHtml() {
    return heroHtml() + `<div class="auth-wrap"><div class="auth-card">
      <h2>账号登录</h2><p class="muted">登录后按角色进入对应工作台；未注册请先提交认证申请</p>
      <form data-form="login">
        <div class="field"><label>用户名</label><input name="username" required autocomplete="username" value="own001"></div>
        <div class="field"><label>密码</label><input name="password" type="password" required autocomplete="current-password"></div>
        <button class="btn" type="submit" style="width:100%">登录</button>
      </form>
      <p class="muted" style="margin-top:12px">还没有账号？<a href="#/register">提交认证申请</a> · 已提交？<a href="#/pending">查看审核状态</a></p>
    </div>${demoHtml()}</div><div class="footer">在线演示环境 · 文件持久化 · 演示数据请勿用于生产</div>`;
  }

  // 注册后 / 待审核账号登录时的状态页：明确「待审核」与后续指引，避免只剩一条 3 秒 toast。
  function pendingHtml() {
    const r = state.pendingReg || {};
    const rejected = r.status === 'REJECTED' || r.status === 'SUSPENDED';
    const statusText = rejected ? '已驳回 / 已停用' : '待审核（PENDING）';
    return heroHtml() + `<div class="auth-wrap"><div class="auth-card" style="grid-column:1/-1">
      <h2>${rejected ? '申请未通过' : '申请已提交 · 等待管理员审核'}</h2>
      <div class="auth-note${rejected ? ' warn' : ''}">当前状态：<b>${esc(statusText)}</b>。${esc(r.notice || '审核通过前无法进入平台。')}</div>
      <div class="table-wrap" style="margin-top:12px"><table><tbody>
        <tr><td>用户名</td><td>${esc(r.username || '—')}</td></tr>
        <tr><td>申请角色</td><td>${esc(v2Label(r.role) || '—')}</td></tr>
        <tr><td>提交时间</td><td>${esc(fmtLocalDT(r.at))}</td></tr>
      </tbody></table></div>
      <h4 style="margin-top:16px">接下来会发生什么</h4>
      <ol class="muted" style="padding-left:18px;margin:0">
        <li>管理员在「管理员后台 → 认证审核」核对资质，通过时一并指派可见项目。</li>
        <li>通过后回到登录页，用注册时的用户名与密码登录；未通过前登录会提示「账号待管理员审核」。</li>
        <li>通过后仅能看到被指派项目及其档案；访问其他页面会提示「无权访问该页面」。</li>
      </ol>
      <div class="toolbar" style="margin-top:14px"><a class="btn" href="#/login">返回登录</a><a class="btn ghost" href="#/register">重新提交申请</a><a class="btn ghost" href="#/home">返回首页</a></div>
    </div></div><div class="footer">在线演示环境 · 文件持久化 · 演示数据请勿用于生产</div>`;
  }

  function registerHtml() {
    const roles = (state.meta && state.meta.roles || []).filter((r) => r.key !== 'ADMIN');
    return heroHtml() + `<div class="auth-wrap"><div class="auth-card">
      <h2>注册与认证申请</h2><p class="muted">提交后进入待审核，管理员通过后方可进入平台</p>
      <form data-form="register"><div class="form-row">
        <div class="field"><label>用户名 *（3–24 位小写字母/数字/下划线）</label><input name="username" required></div>
        <div class="field"><label>姓名 / 单位名称 *</label><input name="name" required></div>
        <div class="field"><label>密码 *（至少 8 位）</label><input name="password" type="password" required></div>
        <div class="field"><label>联系电话</label><input name="phone"></div>
        <div class="field"><label>申请角色 *</label><select name="role" required>${roles.map((r) => `<option value="${esc(r.key)}">${esc(r.label)}</option>`).join('')}</select></div>
        <div class="field"><label>资质说明</label><input name="credential" placeholder="如营业执照 / 资质证书编号"></div>
      </div><button class="btn" type="submit" style="width:100%">提交申请</button></form>
      <p class="muted" style="margin-top:12px">已有账号？<a href="#/login">返回登录</a></p>
    </div>${demoHtml()}</div><div class="footer">在线演示环境 · 文件持久化 · 演示数据请勿用于生产</div>`;
  }

  // 只读分享页：免登录可达；加载态 / 失效态 / 只读边界都在本页自处理，
  // 避免访客拿到通用「页面加载失败」而不知道是链接过期还是网络问题。
  function shareLoadingHtml() {
    return `<div class="auth-wrap" style="display:block;max-width:760px"><div class="card">
      <h2>正在打开只读分享…</h2><p class="muted">正在校验分享链接有效性，请稍候。</p></div></div>`;
  }
  function shareErrorHtml(err) {
    const status = Number((err && err.status) || 0);
    const code = String((err && err.errCode) || '');
    const sealed = status === 410 || code === 'SEALED';
    const gone = !sealed && (status === 404 || code === 'SHARE_NOT_FOUND');
    const title = sealed ? '该项资料已封存，分享已下线' : gone ? '分享链接已失效' : '分享内容暂时无法打开';
    const reason = sealed
      ? '项目资料已随竣工封存下线，只读分享不再提供访问；如需查阅请登录平台或联系项目管理员。'
      : gone
        ? '链接可能已过期、已被创建者吊销，或地址不完整。请联系分享人重新生成只读链接。'
        : ((err && err.message) || '网络或服务暂时不可用，请稍后重试。');
    return `<header class="hero"><div class="hero-nav"><div class="brand"><span class="brand-mark">⌂</span><span>项目只读分享</span></div>
      <div class="links"><a class="btn ghost" href="#/home">首页</a><a class="btn" href="#/login">登录平台</a></div></div>
      <div class="hero-body"><div class="hero-kicker">READ-ONLY SHARE · 链接不可用</div>
      <h1>${esc(title)}</h1><p>${esc(reason)}</p></div></header>
      <div style="max-width:760px;margin:-24px auto 30px;padding:0 6vw;position:relative;z-index:2"><div class="card">
        <div class="card-head"><h3>无法查看该分享</h3><span class="hint">${esc(code || ('HTTP ' + (status || '—')))}</span></div>
        <p class="muted">只读分享只下发项目编号、名称、面积、状态、日期与节点完成度，不含联系方式、预算与单价；失效后不能通过其他方式绕过。</p>
        <div class="toolbar"><a class="btn sm" href="#/home">返回首页</a><a class="btn sm ghost" href="#/login">登录平台</a><a class="btn sm ghost" href="#/verify">验证入口</a></div>
      </div></div>`;
  }

  async function shareHtml(token) {
    let d;
    try { d = await api('GET', '/api/public/share/' + encodeURIComponent(token)); }
    catch (e) { return shareErrorHtml(e); }
    const p = d.project;
    const nodes = p.nodes || [];
    return `<header class="hero"><div class="hero-nav"><div class="brand"><span class="brand-mark">⌂</span><span>项目只读分享</span></div>
      <div class="links"><span class="badge ok">免登录 · 只读</span><a class="btn ghost" href="#/home">首页</a><a class="btn" href="#/login">登录平台</a></div></div>
      <div class="hero-body"><div class="hero-kicker">READ-ONLY SHARE · ${esc(p.shareScope)}</div>
      <h1>${esc(p.name)}</h1><p>${esc(p.code)} · ${esc(p.statusLabel)} · ${fmtNum(p.area)} ㎡ · ${fmtDate(p.startDate)} 至 ${fmtDate(p.endDate)}</p>
      <div class="hero-actions"><span class="badge blue">不含联系方式</span><span class="badge blue">不含预算与单价</span><span class="badge blue">到期或吊销即失效</span></div></div></header>
      <div style="max-width:980px;margin:-24px auto 30px;padding:0 6vw;position:relative;z-index:2" class="stack">
      <div class="notice">${esc(d.notice)}。链接有效期至 ${esc(fmtDate(p.expiresAt))}。</div>
      <div class="card"><div class="card-head"><h3>整体进度</h3><span class="hint">来自施工节点实际完成百分比</span></div>
        <div class="kpi" style="box-shadow:none"><div class="lab">平均完成度</div><div class="val">${p.progressPercent}%</div></div>
        <div style="height:12px;background:var(--blue-50);border-radius:8px;overflow:hidden;margin-top:8px"><div style="height:100%;width:${p.progressPercent}%;background:linear-gradient(90deg,#5b9ee0,#1e4f86)"></div></div>
      </div>
      ${nodes.length ? `<div class="card"><div class="card-head"><h3>施工节点</h3><span class="hint">计划基准 vs 实际完成</span></div><div class="chart-box">${comboChart({ title: '计划节点与实际完成对比', labels: nodes.map((x) => x.node), bars: [{ name: '实际完成%', values: nodes.map((x) => x.percent), color: '#1e4f86' }], lines: [{ name: '计划基准', values: nodes.map((x) => 100), color: '#e08b2f' }], yMax: 100 })}</div></div>` : '<div class="card"><p class="muted">该分享范围为概览，未包含节点明细。</p></div>'}
      <div class="footer">本页为只读分享视图，不含联系方式、预算与单价等敏感字段；如需协作请登录平台</div></div>`;
  }

  // ---------- 登录后框架 ----------
  const NAV = [
    { g: '工作台', items: [['overview', '平台桌面', '◈'], ['projects', '项目资料', '▣'], ['customers', '客户管理', '♙']] },
    // 【阶段 1】progress / materials / changes 已迁至新版，导航里不再出现，
    // 避免新流量继续进入 v1 页面。直接输 URL 访问仍可达，但只给迁移提示（见 PAGES）。
    { g: '工程业务', items: [['budgets', '预算与成本', '◫'], ['warranty', '竣工与维保', '✔'], ['aiworkflow', 'AI 工作流', '◇']] },
    { g: '协同与访问', items: [['messages', '交流窗口', '✉'], ['shares', '分享访问', '↗']] },
  ];

  function shell(active, title, subtitle, content) {
    const isAdmin = state.user.role === 'ADMIN';
    const nav = NAV.map((grp) => `<div class="side-group">${grp.g}</div>` + grp.items.map(([k, l, ic]) =>
      `<a class="side-link${active === k ? ' active' : ''}" href="#/app/${k}"><span class="ic">${ic}</span>${esc(l)}</a>`).join('')).join('');
    const adminLink = isAdmin ? `<div class="side-group">平台管理</div><a class="side-link${active === 'admin' ? ' active' : ''}" href="#/app/admin"><span class="ic">⚙</span>管理员后台</a>` : '';
    return `<div class="layout"><aside class="sidebar">
      <div class="brand"><span class="brand-mark">⌂</span><span>家装项目智能平台</span></div>
      ${nav}${adminLink}
      <div class="side-foot">政策版本 ${esc(state.meta ? state.meta.policyVersion : 'PDP-2026.11')}<br>文件持久化 · 演示数据</div>
    </aside><div class="main">
      <div class="topbar"><div class="crumb">工作台 / <b>${esc(title)}</b></div>
        <div class="who"><span class="badge blue">${esc(state.user.roleLabel || state.user.role)}</span>
        <span>${esc(state.user.name)}</span><button class="btn sm ghost" data-action="logout">退出</button></div></div>
      <div class="content"><div class="page-head"><div><h2>${esc(title)}</h2><p>${esc(subtitle)}</p></div>
        <div id="page-actions"></div></div>${content}</div>
    </div></div>`;
  }

  function kpiHtml(items) {
    return `<div class="kpi-grid">${items.map((i) => `<div class="kpi"><div class="lab">${esc(i.l)}</div><div class="val">${esc(i.v)}</div><div class="sub">${esc(i.s || '')}</div></div>`).join('')}</div>`;
  }

  /**
   * AI 工作流页面：展示定时任务的执行记录，并提供手动触发入口。
   *
   * 【为什么单独一页而不是塞进管理员后台】
   * 看这个页面的是业主 / 项目管理员 / AI 资料员三类人，
   * 他们不都有管理员后台权限。放独立页 + 后端按角色放行更合适。
   */
  async function aiWorkflowHtml() {
    const d = await api('GET', '/api/v2/ai/workflow/runs');
    const rows = d.items || [];
    const schedule = d.schedule || { push: '08:30', archive: '18:30' };

    const pushRuns = rows.filter((x) => x.kind === 'daily_push');
    const arcRuns = rows.filter((x) => x.kind === 'daily_archive');
    const okCount = rows.filter((x) => x.ok).length;
    const failCount = rows.filter((x) => !x.ok).length;

    const kindLabel = (k) => (k === 'daily_push' ? '推送' : k === 'daily_archive' ? '归档' : k);
    const statusBadge = (x) => x.ok
      ? '<span class="badge ok">成功</span>'
      : '<span class="badge warn">失败</span>';

    const detailText = (x) => {
      const t = x.detail || {};
      if (x.kind === 'daily_push') {
        const parts = [];
        if (t.recipients) parts.push(`推送 ${t.recipients} 人`);
        if (t.planItems != null) parts.push(`施工 ${t.planItems} 项`);
        if (t.materialItems != null) parts.push(`材料 ${t.materialItems} 项`);
        if (t.unparsed) parts.push(`待复核 ${t.unparsed} 行`);
        return parts.join(' · ') || '—';
      }
      if (x.kind === 'daily_archive') {
        if (t.empty) return '当日无内容';
        const parts = [];
        if (t.photoCount != null) parts.push(`相片 ${t.photoCount} 张`);
        if (t.textCount != null) parts.push(`文字 ${t.textCount} 条`);
        if (t.archiveId) parts.push(`档案 ${t.archiveId}`);
        return parts.join(' · ') || '—';
      }
      return '—';
    };

    const tableRows = rows.length
      ? rows.map((x) => `<tr>
          <td>${esc(String(x.dateKey || ''))}</td>
          <td>${esc(kindLabel(x.kind))}</td>
          <td>${esc(String(x.groupCode || ''))}</td>
          <td>${statusBadge(x)}</td>
          <td class="muted">${esc(detailText(x))}</td>
          <td class="muted">${esc(x.error ? String(x.error).slice(0, 60) : '—')}</td>
        </tr>`).join('')
      : '<tr><td colspan="6" class="muted">暂无执行记录。定时任务每天 08:30 与 18:30 自动运行，也可用下方按钮手动触发。</td></tr>';

    return `<div class="notice">
        AI 资料员每天 <b>${esc(schedule.push)}</b> 推送周施工计划与材料到场计划，<b>${esc(schedule.archive)}</b> 汇总当日交流内容并归档。
        推送对象为本组业主、项目管理员、监理、施工方；内容含需协调相关方的文字提示。
      </div>
      ${kpiHtml([
        { l: '执行记录', v: rows.length, s: '最近 50 条' },
        { l: '成功', v: okCount, s: '含推送与归档' },
        { l: '失败', v: failCount, s: failCount ? '需查看原因' : '无异常' },
        { l: '推送次数', v: pushRuns.length, s: `${esc(schedule.push)} 触发` },
        { l: '归档次数', v: arcRuns.length, s: `${esc(schedule.archive)} 触发` },
      ])}
      <div class="card">
        <div class="card-head"><h3>执行记录</h3><span class="hint">按时间倒序，最多 50 条</span></div>
        <div class="table-wrap"><table>
          <thead><tr><th>日期</th><th>类型</th><th>项目组</th><th>结果</th><th>明细</th><th>错误</th></tr></thead>
          <tbody>${tableRows}</tbody>
        </table></div>
      </div>
      <div class="card">
        <div class="card-head"><h3>手动触发</h3><span class="hint">排查用：不必等到下一个定时点</span></div>
        <p class="muted">手动触发同样遵循「同日去重」；如需重复执行请勾选「强制」。</p>
        <div class="form-row">
          <label class="field"><span>操作</span>
            <select id="aiwf-kind">
              <option value="push">推送周计划</option>
              <option value="archive">汇总归档</option>
            </select>
          </label>
          <label class="field"><span>项目组</span>
            <input id="aiwf-group" placeholder="留空=全部组，如 PG-001" />
          </label>
          <label class="field"><span>强制</span>
            <select id="aiwf-force"><option value="0">否</option><option value="1">是</option></select>
          </label>
          <button class="btn" data-action="aiwf-run">执行</button>
        </div>
        <div id="aiwf-result" class="muted"></div>
      </div>

      <div class="card">
        <div class="card-head"><h3>资料辅助 · 分类检索</h3><span class="hint">AI 资料员只读：按类型 / 关键词 / 日期检索本组档案</span></div>
        <div class="form-row">
          <label class="field"><span>项目组</span><input id="aidoc-s-group" placeholder="如 PG-001" /></label>
          <label class="field"><span>类型</span>
            <select id="aidoc-s-type">
              <option value="">全部（可见类型）</option>
              <option value="documents">工程资料</option>
              <option value="drawings">工程图纸</option>
              <option value="material_contract">材料合同</option>
              <option value="labor_agreement">劳务协议</option>
              <option value="project_contract">项目合同</option>
              <option value="budget">工程预算</option>
              <option value="settlement">工程结算</option>
              <option value="warranty">工程维保</option>
            </select>
          </label>
          <label class="field"><span>关键词</span><input id="aidoc-s-q" placeholder="标题 / 备注关键字" /></label>
          <label class="field"><span>起</span><input id="aidoc-s-from" placeholder="YYYY-MM-DD" /></label>
          <label class="field"><span>止</span><input id="aidoc-s-to" placeholder="YYYY-MM-DD" /></label>
          <button class="btn" data-action="aidoc-search">检索</button>
        </div>
        <div id="aidoc-s-result" class="muted"></div>
      </div>

      <div class="card">
        <div class="card-head"><h3>资料辅助 · 内容摘要</h3><span class="hint">规则汇总（无 LLM）：类型分布 / 状态分布 / 日期区间</span></div>
        <div class="form-row">
          <label class="field"><span>项目组</span><input id="aidoc-m-group" placeholder="如 PG-001" /></label>
          <button class="btn soft" data-action="aidoc-summary">生成摘要</button>
        </div>
        <div id="aidoc-m-result" class="muted"></div>
      </div>

      <div class="card">
        <div class="card-head"><h3>资料辅助 · 信息校验</h3><span class="hint">规则级完整性检查：缺字段 / 未知类型 / 未知状态 / 日期非法 / 重复标题</span></div>
        <div class="form-row">
          <label class="field"><span>项目组</span><input id="aidoc-v-group" placeholder="如 PG-001" /></label>
          <button class="btn soft" data-action="aidoc-validate">开始校验</button>
        </div>
        <div id="aidoc-v-result" class="muted"></div>
      </div>

      <div class="card">
        <div class="card-head"><h3>资料辅助 · 资料问答</h3><span class="hint">规则检索问答：命中档案 + 理由，不生成答案</span></div>
        <div class="form-row">
          <label class="field"><span>项目组</span><input id="aidoc-a-group" placeholder="如 PG-001" /></label>
          <label class="field" style="flex:2"><span>问一句</span><input id="aidoc-a-text" placeholder="如：材料合同" /></label>
          <button class="btn" data-action="aidoc-ask">提问</button>
        </div>
        <div id="aidoc-a-result" class="muted"></div>
      </div>`;
  }

  async function overviewHtml() {
    const d = await api('GET', '/api/overview');
    const k = d.kpi;
    const charts = [
      comboChart({ title: '施工节点：计划 vs 实际完成', labels: d.planVsActual.map((x) => x.label), bars: [{ name: '实际%', values: d.planVsActual.map((x) => x.actual), color: '#1e4f86' }], lines: [{ name: '计划%', values: d.planVsActual.map((x) => x.plan), color: '#e08b2f' }], yMax: 100 }),
      d.moneyVisible ? comboChart({ title: '预算分类：计划 vs 实际支出', labels: d.budgetByCategory.map((x) => x.label), bars: [{ name: '计划', values: d.budgetByCategory.map((x) => x.planned), color: '#8ab9e8' }, { name: '实际', values: d.budgetByCategory.map((x) => x.actual), color: '#1e4f86' }] }) : '<div class="card"><p class="muted">当前角色无预算金额查看权限，图表已按服务端裁剪隐藏。</p></div>',
      comboChart({ title: '材料到货状态分布', labels: d.materialStatus.map((x) => x.label), bars: [{ name: '数量', values: d.materialStatus.map((x) => x.value), color: '#5b9ee0' }], lines: [{ name: '累计', values: d.materialStatus.map((_, i) => d.materialStatus.slice(0, i + 1).reduce((a, b) => a + b.value, 0)), color: '#1c8c6b' }] }),
      comboChart({ title: '变更影响：造价增减与工期增减', labels: d.changeImpact.map((x) => x.label), bars: [{ name: '造价(元)', values: d.changeImpact.map((x) => x.amount || 0), color: '#1e4f86' }, { name: '工期(天)', values: d.changeImpact.map((x) => x.days), color: '#e0a13a' }] }),
    ];
    return `<div class="notice">数据来源为当前账号可见项目的真实台账；金额类字段按角色裁剪，未登录与越权请求均被服务端拦截。</div>
      ${kpiHtml([
        { l: '可见项目', v: k.projects, s: '按参与项目隔离' },
        { l: '施工中', v: k.active, s: '状态机 ACTIVE' },
        { l: '预算总额', v: d.moneyVisible ? fmtMoney(k.budgetTotal) : '—', s: '无权限则隐藏' },
        { l: '已支出', v: d.moneyVisible ? fmtMoney(k.spent) : '—', s: '按台账汇总' },
        { l: '材料条目', v: k.materials, s: '含到货状态' },
        { l: '平均进度', v: k.progressPercent + '%', s: '节点实际完成' },
      ])}
      <div class="chart-grid">${charts.map((c) => `<div class="card chart-box">${c}</div>`).join('')}</div>
      <div class="card"><div class="card-head"><h3>项目状态分布</h3><span class="hint">来自项目主档</span></div>
        ${comboChart({ title: '各状态项目数量与累计', labels: d.projectStates.map((x) => x.label), bars: [{ name: '项目数', values: d.projectStates.map((x) => x.value), color: '#1e4f86' }], lines: [{ name: '累计', values: d.projectStates.map((_, i) => d.projectStates.slice(0, i + 1).reduce((a, b) => a + b.value, 0)), color: '#e08b2f' }] })}
      </div>`;
  }

  async function resourceHtml(key) {
    const def = RES[key];
    const d = await api('GET', '/api/' + key + '?size=200');
    const rows = d.items || [];
    let content = '';
    if (key === 'messages') {
      content = `<div class="card"><div class="card-head"><h3>协同消息</h3><span class="hint">共 ${rows.length} 条 · 手机号自动打码</span></div>
        <div class="toolbar">${canWrite(key) ? `<button class="btn sm" data-action="create" data-key="${key}">发布消息</button>` : ''}
        <button class="btn soft sm" data-action="search" data-key="${key}">刷新</button></div>
        ${rows.length ? rows.map((m) => `<div class="msg"><div class="meta">${esc(m.fromName || '系统')} · ${esc(fmtDate(m.createdAt))} · ${esc(m.projectId)}</div><div>${esc(m.content)}</div></div>`).join('') : '<div class="empty">暂无消息</div>'}</div>`;
      return content;
    }
    content = `<div class="card"><div class="card-head"><h3>${esc(def.label)}台账</h3><span class="hint">共 ${d.total} 条 · ${esc(def.hint)}</span></div>
      <div class="toolbar"><input id="q" placeholder="搜索关键字" value=""><button class="btn soft sm" data-action="search" data-key="${key}">筛选</button>
      ${canWrite(key) ? `<button class="btn sm" data-action="create" data-key="${key}">新增</button>` : ''}</div>
      <div id="table-area">${tableHtml(key, rows)}</div></div>`;
    return content;
  }

  async function sharesHtml() {
    const [s, p] = await Promise.all([api('GET', '/api/shares'), api('GET', '/api/projects?size=200')]);
    const projects = p.items || [];
    const active = (s.items || []).filter((x) => !x.revoked);
    return `<div class="notice">分享链接为<b>局域网内只读访问</b>：需以 <code>HOST=0.0.0.0 npm start</code> 启动，同网段设备用「本机 IP:端口」打开；公网分享时直接使用站点域名。链接过期或吊销后立即失效，敏感字段不下发。</div>
      <div class="split"><div class="card"><div class="card-head"><h3>生成只读分享</h3></div>
        <form data-form="share"><div class="field"><label>选择项目</label><select name="projectId" required>${projects.map((x) => `<option value="${esc(x.id)}">${esc(x.code)} · ${esc(x.name)}</option>`).join('')}</select></div>
        <div class="field"><label>分享范围</label><select name="scope"><option value="OVERVIEW">概览（状态与平均进度）</option><option value="PROGRESS">概览 + 施工节点明细</option></select></div>
        <div class="field"><label>有效期（小时，1–720）</label><input name="expiresInHours" type="number" value="72" min="1" max="720"></div>
        <button class="btn" type="submit">生成链接</button></form></div>
      <div class="card"><div class="card-head"><h3>分享访问说明</h3></div>
        <p class="muted">1. 生成的链接形如 <code>/#/share/&lt;令牌&gt;</code>，接收方无需登录即可查看。</p>
        <p class="muted">2. 下发内容仅含项目编号、名称、面积、状态、日期与节点完成度；联系方式、预算、单价均不下发。</p>
        <p class="muted">3. 每次访问写入审计；可随时吊销，吊销后链接即刻失效。</p>
        <p class="muted">4. 链接生成后即可被转发，请仅在授权范围内分享；发现外泄请在下方列表立即吊销（即刻失效）。</p>
      </div></div>
      <div class="card"><div class="card-head"><h3>有效分享</h3><span class="hint">共 ${active.length} 条</span></div>
        ${active.length ? `<div class="table-wrap"><table><thead><tr><th>项目</th><th>范围</th><th>创建人</th><th>过期时间</th><th>链接</th><th>操作</th></tr></thead><tbody>${active.map((x) =>
          `<tr><td>${esc(x.projectId)}</td><td>${esc(x.scope)}</td><td>${esc(x.createdByName)}</td><td>${esc(fmtDate(x.expiresAt))}</td>
          <td><div class="share-url">${esc('/#/share/' + x.token)}</div></td>
          <td><div class="ops"><button class="btn sm soft" data-action="copy-share" data-token="${esc(x.token)}">复制</button>
          <a class="btn sm ghost" href="#/share/${esc(x.token)}" target="_blank">打开</a>
          <button class="btn sm danger" data-action="revoke-share" data-id="${esc(x.id)}">吊销</button></div></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">暂无有效分享</div>'}
      </div>`;
  }

  async function adminHtml() {
    const [u, a] = await Promise.all([api('GET', '/api/admin/users'), api('GET', '/api/admin/audit')]);
    const users = u.items || [];
    // 审计条数（单次上限 500，后端常量 AUDIT_PAGE_MAX）。
    //
    // 【为何用实际条数而不是写死 500】若总记录不足上限，写「最近 500 条」
    // 会让管理员以为还有更多；上限将来调整时写死也会立刻过时。
    //
    // 【两处文案为何分开】
    //   KPI 卡片空间小 → 只报总量（auditCountText）
    //   快捷入口可容长句 → 报总量 + 可见范围（auditScopeText）
    // 原先两处共用一句，要么漏总量、要么卡片被挤。
    //
    // 【措辞取舍】原「全部 N 条」有歧义 —— 可能被读成「总共只有 N 条值得看」。
    // 改为「共 N 条」明确是总数；截断时补「显示最近 M 条」，
    // 让管理员一眼看出「有更多但没全显示」。
    const auditShown = (a.items || []).length;
    const auditTotal = Number(a.total) || 0;
    const auditCountText = '共 ' + auditTotal + ' 条';
    const auditScopeText = auditShown < auditTotal
      ? auditCountText + ' · 显示最近 ' + auditShown + ' 条'
      : auditCountText;
    const statusBadge = (s) => `<span class="badge ${s === 'APPROVED' ? 'ok' : s === 'PENDING' ? 'warn' : 'gray'}">${esc(s)}</span>`;
    return `<div class="notice warn">后台功能仅管理员可用。数据维护中的「重置演示数据」会<b>清空全部业务数据</b>，请先导出快照备份。</div>
      <div class="card"><div class="card-head"><h3>运营快捷入口</h3><span class="hint">日常六件事集中在此，避免在侧栏里逐个找</span></div>
        <div class="v2-quick-grid">
          <button class="v2-quick" data-action="v2-scroll" data-target="admin-review"><b>① 认证审核与成员指派</b><span>PENDING → 通过 / 驳回，并指派可见项目</span></button>
          <a class="v2-quick" href="#/app/archives"><b>② 9 类工程档案维护</b><span>建档 / 查看 / 下载；越权读写按 403 / 404 提示</span></a>
          <a class="v2-quick" href="#/app/groups"><b>③ 项目组与状态推进</b><span>EP-86 组状态；推进到 COMPLETED 起算封存</span></a>
          <a class="v2-quick" href="#/app/archive"><b>④ 归档与封存作业</b><span>干跑预览 → SEAL 二次确认（不可撤销）</span></a>
          <a class="v2-quick" href="#/app/shares"><b>⑤ 只读分享链接</b><span>生成 / 复制 / 吊销，敏感字段不下发</span></a>
          <button class="v2-quick" data-action="v2-scroll" data-target="admin-audit"><b>⑥ 审计留痕</b><span>写入记录 ${auditScopeText}</span></button>
        </div></div>
      ${kpiHtml([
        { l: '注册用户', v: users.length, s: '含演示账号' },
        { l: '待审核', v: users.filter((x) => x.status === 'PENDING').length, s: '需处理' },
        { l: '已通过', v: users.filter((x) => x.status === 'APPROVED').length, s: '可登录' },
        { l: '审计记录', v: auditTotal, s: auditCountText },
      ])}
      <div class="card" id="admin-review"><div class="card-head"><h3>认证审核与账号管理</h3><span class="hint">审核时可分配可见项目</span></div>
        <p class="muted">「通过」会先弹出项目指派清单（默认勾选当前全部项目）；如只想开放部分项目，请取消勾选后再确认。已通过账号可随时用「指派项目」调整范围。</p>
        <div class="table-wrap"><table><thead><tr><th>用户名</th><th>姓名 / 单位</th><th>角色</th><th>状态</th><th>资质说明</th><th>可见项目</th><th>操作</th></tr></thead><tbody>
        ${users.map((x) => `<tr><td>${esc(x.username)}</td><td>${esc(x.name)}</td><td>${esc(x.role)}</td><td>${statusBadge(x.status)}</td>
          <td class="muted">${esc(x.credential || '—')}</td><td class="muted">${esc((x.projectIds || []).join(', ') || '—')}</td>
          <td><div class="ops">
            ${x.role !== 'ADMIN' ? `<button class="btn sm soft" data-action="v2-review-open" data-id="${esc(x.id)}" data-name="${esc(x.username)}" data-projects="${esc((x.projectIds || []).join(','))}">通过</button>` : '<span class="muted">内置</span>'}
            <button class="btn sm ghost" data-action="review" data-id="${esc(x.id)}" data-status="REJECTED">驳回</button>
            ${x.role !== 'ADMIN' ? `<button class="btn sm ghost" data-action="unlock" data-name="${esc(x.username)}">解锁</button>` : ''}
            ${x.role !== 'ADMIN' ? `<button class="btn sm ghost" data-action="v2-review-open" data-mode="assign" data-id="${esc(x.id)}" data-name="${esc(x.username)}" data-projects="${esc((x.projectIds || []).join(','))}">指派项目</button>` : ''}
            ${x.role !== 'ADMIN' ? `<button class="btn sm danger" data-action="suspend" data-id="${esc(x.id)}" data-suspended="${x.status === 'SUSPENDED' ? 'false' : 'true'}">${x.status === 'SUSPENDED' ? '恢复' : '停用'}</button>` : ''}
          </div></td></tr>`).join('') || '<tr><td colspan="7" class="muted">暂无注册账号</td></tr>'}</tbody></table></div></div>
      <div class="split"><div class="card"><div class="card-head"><h3>数据维护</h3></div>
        <div class="toolbar"><button class="btn soft sm" data-action="export">导出快照</button>
        <button class="btn soft sm" data-action="import">导入快照</button>
        <button class="btn soft sm" data-action="reset">重置演示数据</button></div>
        <p class="muted">快照为完整 JSON，含用户、业务台账、分享与审计；导入会整体覆盖当前数据。审计写失败时系统按 fail-closed 拒绝写操作。</p>
        <div class="toolbar"><button class="btn sm ghost" data-action="audit-toggle" data-available="true">恢复审计写入</button>
        <button class="btn sm ghost" data-action="audit-toggle" data-available="false">模拟审计故障</button></div>
      </div>
      <div class="card"><div class="card-head"><h3>状态机规则</h3></div>
        <p class="muted">筹备中 → 施工中 → 已竣工 → 维保中 → 已归档；已竣工可回退施工中（整改），其余迁移均被拒绝。仅管理员可执行状态推进。</p>
        <p class="muted">在「项目资料」页点击「推进状态」选择目标状态。</p>
      </div></div>
      <div class="card" id="admin-audit"><div class="card-head"><h3>最近审计</h3><span class="hint">共 ${a.total} 条</span></div>
        <div class="table-wrap"><table><thead><tr><th>时间</th><th>动作</th><th>操作者</th><th>角色</th><th>对象</th><th>说明</th></tr></thead><tbody>
        ${(a.items || []).slice(0, 20).map((x) => `<tr><td>${esc(fmtLocalDT(x.createdAt))}</td><td>${esc(x.action)}</td><td>${esc(x.principalId)}</td><td>${esc(x.role)}</td><td>${esc(x.target)}</td><td class="muted">${esc(x.detail)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">暂无审计记录</td></tr>'}
        </tbody></table></div></div>`;
  }

  /**
   * 【阶段 1】已迁移资源的落地页。
   * 导航里已经不给入口了，但用户可能从收藏夹/历史记录直接打开 URL。
   * 与其渲染一个「只能看不能改」的旧页面（会让人以为功能坏了），不如明确告诉他去哪。
   */
  function migratedHtml(key, screen) {
    const names = { progress: '施工计划与进度', materials: '材料合约', changes: '工程变更' };
    return `<div class="card"><div class="card-head"><h3>${names[key] || key} 已迁移</h3>
      <span class="hint">旧版此页已停止维护</span></div>
      <div style="padding:18px;line-height:1.9">
        <p>该功能已迁移至新版界面的 <b>屏 ${screen}</b>，支持完整的提交与审批操作。</p>
        <p style="margin-top:12px"><a class="btn" href="/v2/#/s${screen}">前往新版 →</a></p>
        <p class="hint" style="margin-top:12px">旧版此页仅保留历史数据只读查看；录入、编辑与提交请使用新版。</p>
      </div></div>`;
  }

  const PAGES = {
    overview: { label: '平台桌面', sub: '关键指标与组合图表，数据来自当前账号可见项目', fn: overviewHtml },
    projects: { label: '项目资料', sub: '项目主档与状态跟踪', fn: () => resourceHtml('projects') },
    customers: { label: '客户管理', sub: '客户档案，字段按角色裁剪', fn: () => resourceHtml('customers') },
    progress: { label: '施工计划与进度', sub: '已迁移至新版', fn: () => migratedHtml('progress', 26) },
    budgets: { label: '预算与成本', sub: '分类预算与实际支出', fn: () => resourceHtml('budgets') },
    materials: { label: '材料合约', sub: '已迁移至新版', fn: () => migratedHtml('materials', 25) },
    changes: { label: '工程变更', sub: '已迁移至新版', fn: () => migratedHtml('changes', 45) },
    warranty: { label: '竣工与维保', sub: '竣工资料与维保期限', fn: () => resourceHtml('warranty') },
    // AI 资料员定时工作流：周计划推送与每日归档的执行记录
    aiworkflow: { label: 'AI 工作流', sub: '周计划每日推送 / 每日汇总归档', fn: aiWorkflowHtml },
    messages: { label: '交流窗口', sub: '按项目隔离的协同消息', fn: () => resourceHtml('messages') },
    shares: { label: '分享访问', sub: '生成限时只读分享链接并管理', fn: sharesHtml },
    admin: { label: '管理员后台', sub: '认证审核、数据维护与审计', fn: adminHtml },
  };

  async function ensureMeta() {
    if (!state.meta) state.meta = await api('GET', '/api/meta');
    return state.meta;
  }

  async function ensureMe() {
    if (!state.token) return null;
    if (state.user) return state.user;
    try {
      const d = await api('GET', '/api/auth/me');
      const meta = await ensureMeta();
      const label = (meta.roles.find((r) => r.key === d.user.role) || {}).label || d.user.role;
      state.user = { ...d.user, roleLabel: label };
      return state.user;
    } catch {
      state.token = ''; state.user = null;
      try { localStorage.removeItem('ops_token'); } catch { /* ignore */ }
      return null;
    }
  }

  function errorPage(err) {
    return `<div style="max-width:760px;margin:60px auto;padding:0 6vw"><div class="card">
      <h2>页面加载失败</h2><p class="muted">${esc(err.message || '未知错误')}</p>
      <p class="muted">错误码：${esc(err.errCode || '—')}</p>
      <a class="btn" href="#/home">返回首页</a></div></div>`;
  }

  async function render() {
    const hash = (typeof location !== 'undefined' ? location.hash : '') || '#/home';
    const app = document.getElementById('app');
    if (!app) return;
    try {
      await ensureMeta();
      if (hash === '#/home' || hash === '' || hash === '#/') { app.innerHTML = homeHtml(); return; }
      if (hash === '#/login') { app.innerHTML = loginHtml(); return; }
      if (hash === '#/register') { app.innerHTML = registerHtml(); return; }
      if (hash === '#/pending') { app.innerHTML = pendingHtml(); return; }
      if (hash === '#/intro' || hash === '#/roles' || hash === '#/portal' || hash === '#/verify') {
        app.innerHTML = v2FrontPage(hash); return;
      }
      const shareMatch = hash.match(/^#\/share\/([A-Za-z0-9_-]+)$/);
      if (shareMatch) {
        app.innerHTML = shareLoadingHtml();
        app.innerHTML = await shareHtml(shareMatch[1]);
        return;
      }

      const me = await ensureMe();
      const pageMatch = hash.match(/^#\/app\/([a-z]+)$/);
      if (!me || !pageMatch) { location.hash = '#/login'; return; }
      const key = pageMatch[1];
      const page = PAGES[key];
      if (!page || (key === 'admin' && me.role !== 'ADMIN')) { app.innerHTML = errorPage(new Error('无权访问该页面')); return; }
      app.innerHTML = shell(key, page.label, page.sub, '<div class="muted">正在加载…</div>');
      const body = await page.fn();
      app.innerHTML = shell(key, page.label, page.sub, body);
    } catch (e) {
      app.innerHTML = errorPage(e);
    }
  }

  // ---------- 交互分发 ----------
  async function handleClick(ev) {
    if (ev.target && ev.target.getAttribute && ev.target.getAttribute('data-mask') === '1') { closeModal(); return; }
    const el = ev.target.closest && ev.target.closest('[data-action]');
    if (!el) return;
    const action = el.getAttribute('data-action');
    if (action === 'modal-close') { closeModal(); return; }
    if (action === 'logout') {
      try { await api('POST', '/api/auth/logout'); } catch { /* ignore */ }
      state.token = ''; state.user = null; state.cache = {};
      try { localStorage.removeItem('ops_token'); } catch { /* ignore */ }
      location.hash = '#/home'; render(); return;
    }
    if (action === 'create' || action === 'edit') {
      const key = el.getAttribute('data-key');
      const id = el.getAttribute('data-id');
      let item = null;
      if (action === 'edit') {
        try { item = (await api('GET', '/api/' + key + '/' + id)).item; } catch (e) { return toast(e.message, true); }
      }
      openModal((action === 'create' ? '新增 · ' : '编辑 · ') + RES[key].label,
        formHtml(key, item),
        `<button class="btn ghost" data-action="modal-close">取消</button><button class="btn" data-action="submit-form">保存</button>`);
      return;
    }
    if (action === 'submit-form') {
      const form = document.querySelector('#modal-root form');
      if (form) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      return;
    }
    if (action === 'del') {
      const key = el.getAttribute('data-key'), id = el.getAttribute('data-id');
      if (!confirm('确认删除该记录？删除不可撤销。')) return;
      try { await api('DELETE', '/api/' + key + '/' + id); toast('已删除'); closeModal(); render(); }
      catch (e) { toast(e.message, true); }
      return;
    }
    if (action === 'search') {
      const key = el.getAttribute('data-key');
      const q = (document.getElementById('q') || {}).value || '';
      try {
        const d = await api('GET', '/api/' + key + '?size=200&q=' + encodeURIComponent(q));
        const area = document.getElementById('table-area');
        if (area) area.innerHTML = tableHtml(key, d.items || []);
      } catch (e) { toast(e.message, true); }
      return;
    }
    if (action === 'transition') {
      const id = el.getAttribute('data-id');
      const opts = ['ACTIVE', 'COMPLETED', 'WARRANTY', 'CLOSED'];
      openModal('推进项目状态',
        `<form data-form="transition" data-id="${esc(id)}"><div class="field"><label>目标状态</label>
        <select name="to">${opts.map((o) => `<option value="${o}">${esc(o)}</option>`).join('')}</select></div>
        <p class="muted">非法迁移会被服务端拒绝：筹备中 → 施工中 → 已竣工 → 维保中 → 已归档。</p></form>`,
        `<button class="btn ghost" data-action="modal-close">取消</button><button class="btn" data-action="submit-form">提交</button>`);
      return;
    }
    if (action === 'review') {
      const id = el.getAttribute('data-id'), status = el.getAttribute('data-status');
      try {
        const d = await api('GET', '/api/projects?size=200');
        const ids = (d.items || []).map((x) => x.id);
        await api('POST', '/api/admin/users/' + id + '/review', { status, projectIds: status === 'APPROVED' ? ids : [] });
        toast(status === 'APPROVED' ? '审核通过' : '已驳回'); render();
      } catch (e) { toast(e.message, true); }
      return;
    }
    if (action === 'aidoc-search' || action === 'aidoc-summary' || action === 'aidoc-validate' || action === 'aidoc-ask') {
      const val = (id) => { const el2 = document.getElementById(id); return el2 ? String(el2.value || '').trim() : ''; };
      const outId = action === 'aidoc-search' ? 'aidoc-s-result'
        : action === 'aidoc-summary' ? 'aidoc-m-result'
        : action === 'aidoc-validate' ? 'aidoc-v-result' : 'aidoc-a-result';
      const out = document.getElementById(outId);
      const setOut = (html) => { if (out) out.innerHTML = html; };
      const group = val(action === 'aidoc-search' ? 'aidoc-s-group'
        : action === 'aidoc-summary' ? 'aidoc-m-group'
        : action === 'aidoc-validate' ? 'aidoc-v-group' : 'aidoc-a-group');
      if (!group) { setOut('<span class="muted">请先填写项目组（如 PG-001）。</span>'); return; }
      setOut('<span class="muted">查询中…</span>');
      try {
        if (action === 'aidoc-search') {
          const qs = ['projectId=' + encodeURIComponent(group)];
          const ty = val('aidoc-s-type'); if (ty) qs.push('type=' + encodeURIComponent(ty));
          const q = val('aidoc-s-q'); if (q) qs.push('q=' + encodeURIComponent(q));
          const from = val('aidoc-s-from'); if (from) qs.push('from=' + encodeURIComponent(from));
          const to = val('aidoc-s-to'); if (to) qs.push('to=' + encodeURIComponent(to));
          const r = await api('GET', '/api/v2/ai/doc/search?' + qs.join('&'));
          const items = r.items || [];
          if (!items.length) { setOut('<span class="muted">没有匹配的档案（total=0）。</span>'); return; }
          setOut('<div class="table-wrap"><table><thead><tr><th>类型</th><th>标题</th><th>状态</th><th>日期</th></tr></thead><tbody>'
            + items.map((x) => `<tr><td>${esc(x.type || '')}</td><td>${esc(x.title || '')}</td><td>${esc(x.status || '')}</td><td>${esc(fmtDate(x.createdAt))}</td></tr>`).join('')
            + '</tbody></table></div><div class="muted">共 ' + r.total + ' 条，本页 ' + items.length + ' 条；' + esc(r.note || '') + '</div>');
        } else if (action === 'aidoc-summary') {
          const r = await api('GET', '/api/v2/ai/doc/summary?projectId=' + encodeURIComponent(group));
          const tc = Object.keys(r.typeCounts || {}).map((k) => `${k}:${r.typeCounts[k]}`).join('，') || '—';
          const sc = Object.keys(r.statusCounts || {}).map((k) => `${k}:${r.statusCounts[k]}`).join('，') || '—';
          setOut('<div class="notice">共 ' + r.total + ' 条档案；类型分布：' + esc(tc) + '；状态分布：' + esc(sc)
            + '；日期区间：' + esc((r.dateRange && r.dateRange.from) || '—') + ' ~ ' + esc((r.dateRange && r.dateRange.to) || '—')
            + '。<br>' + esc(r.note || '') + '</div>');
        } else if (action === 'aidoc-validate') {
          const r = await api('GET', '/api/v2/ai/doc/validate?projectId=' + encodeURIComponent(group));
          const issues = r.issues || [];
          if (!issues.length) { setOut('<div class="notice">校验通过：共 ' + r.checked + ' 条，未发现规则级问题。</div>'); return; }
          setOut('<div class="notice">发现 ' + issues.length + ' 个问题（共校验 ' + r.checked + ' 条）：</div><ul>'
            + issues.slice(0, 20).map((x) => `<li><b>${esc(x.code || '')}</b> · ${esc(x.title || x.docId || '')} · ${esc(x.message || '')}</li>`).join('')
            + '</ul>');
        } else {
          const text = val('aidoc-a-text');
          if (!text) { setOut('<span class="muted">请先输入要问的问题。</span>'); return; }
          const r = await api('POST', '/api/v2/ai/doc/ask', { projectId: group, text });
          const routed = r.routed;
          if (!routed) { setOut('<span class="muted">未命中任何档案（routed=null）。' + esc(r.note || '') + '</span>'); return; }
          setOut('<div class="notice">命中：<b>' + esc(routed.title || '') + '</b>（' + esc(routed.type || '') + '）<br>'
            + esc(routed.reason || '') + '<br><span class="muted">' + esc(r.note || '') + '</span></div>');
        }
      } catch (e) {
        setOut('<span class="muted">查询失败：' + esc(e.message || '未知错误') + '</span>');
      }
      return;
    }
    if (action === 'aiwf-run') {
      const kind = (document.getElementById('aiwf-kind') || {}).value || 'push';
      const groupRaw = String((document.getElementById('aiwf-group') || {}).value || '').trim();
      const force = String((document.getElementById('aiwf-force') || {}).value || '0') === '1';
      const out = document.getElementById('aiwf-result');
      const setOut = (t) => { try { if (out) out.textContent = t; } catch (_) { /* ignore */ } };

      setOut('执行中…');
      try {
        const body = { force };
        if (groupRaw) body.projectId = groupRaw;
        const path = kind === 'archive' ? '/api/v2/ai/workflow/archive' : '/api/v2/ai/workflow/push';
        const r = await api('POST', path, body);
        const parts = [];
        if (kind === 'archive') {
          parts.push(`归档 ${r.archived} 组`);
          if (r.empty) parts.push(`无内容 ${r.empty}`);
        } else {
          parts.push(`推送 ${r.pushed} 组`);
        }
        if (r.skipped) parts.push(`跳过 ${r.skipped}`);
        if (r.failed) parts.push(`失败 ${r.failed}`);
        setOut(`完成：${parts.join('，')}（日期 ${r.dateKey}）`);
        toast('执行完成');
        render();
      } catch (e) {
        setOut('失败：' + (e.message || '未知错误'));
        toast(e.message || '执行失败', true);
      }
      return;
    }
    if (action === 'unlock') {
      // 【为什么按钮常显、不按锁定状态隐藏】
      // publicUser() 刻意剥离了 loginLockedUntil / loginFailCount（防信息泄露），
      // 前端拿不到锁定状态。为显示/隐藏按钮而放开这两个字段，
      // 等于把安全修正退回去 —— 不值当。
      // 故按钮常显，由后端返回 wasLocked 如实告知「本来就没锁」。
      const name = el.getAttribute('data-name');
      if (!confirm('解除「' + name + '」的登录锁定？\n\n解锁后该账号可立即重新登录。')) return;
      try {
        const d = await api('POST', '/api/admin/unlock', { username: name });
        toast(d.wasLocked ? '已解锁：' + name : name + ' 当前未被锁定');
        render();
      } catch (e) { toast(e.message, true); }
      return;
    }
    if (action === 'suspend') {
      const id = el.getAttribute('data-id');
      const suspended = el.getAttribute('data-suspended') === 'true';
      try { await api('POST', '/api/admin/users/' + id + '/suspend', { suspended }); toast(suspended ? '已停用并回收会话' : '已恢复'); render(); }
      catch (e) { toast(e.message, true); }
      return;
    }
    if (action === 'revoke-share') {
      if (!confirm('吊销后该链接立即失效，确认继续？')) return;
      try { await api('DELETE', '/api/shares/' + el.getAttribute('data-id')); toast('已吊销'); render(); }
      catch (e) { toast(e.message, true); }
      return;
    }
    if (action === 'copy-share') {
      const url = location.origin + '/#/share/' + el.getAttribute('data-token');
      try { await navigator.clipboard.writeText(url); toast('链接已复制'); }
      catch { toast('复制失败，请手动复制表格中的链接', true); }
      return;
    }
    if (action === 'export') {
      try {
        const d = await api('GET', '/api/admin/export');
        const blob = new Blob([JSON.stringify(d.snapshot, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        // 文件名里的日期用本地今天：管理员按日期找备份，用 UTC 会差一天（东八区 0–8 点）
        a.href = URL.createObjectURL(blob); a.download = '家装平台快照_' + todayLocalDate() + '.json';
        a.click(); URL.revokeObjectURL(a.href); toast('快照已导出');
      } catch (e) { toast(e.message, true); }
      return;
    }
    if (action === 'import') {
      openModal('导入数据快照',
        `<form data-form="import"><div class="field"><label>粘贴由「导出快照」生成的 JSON</label><textarea name="snapshot" required style="min-height:180px;font-family:Consolas,monospace"></textarea></div>
        <div class="auth-note warn">导入会整体覆盖当前数据，请先导出备份。</div></form>`,
        `<button class="btn ghost" data-action="modal-close">取消</button><button class="btn" data-action="submit-form">确认导入</button>`);
      return;
    }
    if (action === 'reset') {
      openModal('重置演示数据',
        `<div class="auth-note warn">此操作会清空全部业务数据并恢复初始演示数据，不可撤销。请输入 RESET 确认。</div>
        <form data-form="reset"><div class="field" style="margin-top:12px"><label>确认文本</label><input name="confirm" placeholder="RESET"></div></form>`,
        `<button class="btn ghost" data-action="modal-close">取消</button><button class="btn danger" data-action="submit-form">执行重置</button>`);
      return;
    }
    if (action === 'audit-toggle') {
      const available = el.getAttribute('data-available') === 'true';
      try { await api('POST', '/api/admin/audit-toggle', { available }); toast(available ? '审计写入已恢复' : '已模拟审计故障，写操作将被拒绝'); }
      catch (e) { toast(e.message, true); }
    }
  }

  async function handleSubmit(ev) {
    const form = ev.target.closest && ev.target.closest('form[data-form]');
    if (!form) return;
    ev.preventDefault();
    const kind = form.getAttribute('data-form');
    const fd = new FormData(form);
    const val = (k) => (fd.get(k) === null ? '' : String(fd.get(k)).trim());
    try {
      if (kind === 'login') {
        const d = await api('POST', '/api/auth/login', { username: val('username'), password: val('password') });
        state.token = d.token; state.user = null;
        try { localStorage.setItem('ops_token', d.token); } catch { /* ignore */ }
        location.hash = '#/app/overview'; render(); toast('登录成功'); return;
      }
      if (kind === 'register') {
        const d = await api('POST', '/api/auth/register', {
          username: val('username'), name: val('name'), password: val('password'),
          phone: val('phone'), role: val('role'), credential: val('credential'),
        });
        state.pendingReg = {
          username: val('username'), name: val('name'), role: val('role'),
          status: (d.user && d.user.status) || 'PENDING',
          notice: d.notice || '注册成功，请等待管理员审核通过后登录',
          at: new Date().toISOString(),
        };
        toast(d.notice); location.hash = '#/pending'; render(); return;
      }
      if (kind === 'resource') {
        const key = form.getAttribute('data-key'), id = form.getAttribute('data-id');
        const body = {};
        for (const f of RES[key].fields) {
          if (!form.elements[f.k]) continue; // 被裁剪字段不提交
          const raw = val(f.k);
          if (raw === '' && !f.req) { body[f.k] = f.t === 'number' ? 0 : ''; continue; }
          body[f.k] = f.t === 'number' ? Number(raw) : raw;
        }
        if (id) await api('PUT', '/api/' + key + '/' + id, body);
        else await api('POST', '/api/' + key, body);
        closeModal(); toast('已保存'); render(); return;
      }
      if (kind === 'transition') {
        await api('POST', '/api/projects/' + form.getAttribute('data-id') + '/transition', { to: val('to') });
        closeModal(); toast('状态已推进'); render(); return;
      }
      if (kind === 'share') {
        const d = await api('POST', '/api/shares', {
          projectId: val('projectId'), scope: val('scope') || 'OVERVIEW', expiresInHours: Number(val('expiresInHours')) || 72,
        });
        toast('只读链接已生成'); render();
        setTimeout(() => {
          openModal('分享链接已生成',
            `<p class="muted">${esc(d.notice)}</p><div class="share-url">${esc(location.origin + d.url)}</div>
             <p class="muted" style="margin-top:10px">接收方无需登录即可查看；本机 / 局域网访问时请把 127.0.0.1 替换为本机 IP。过期时间 ${esc(fmtDate(d.share.expiresAt))}。</p>`);
        }, 60);
        return;
      }
      if (kind === 'import') {
        const snap = JSON.parse(val('snapshot'));
        await api('POST', '/api/admin/import', { snapshot: snap });
        closeModal(); toast('快照已导入'); render(); return;
      }
      if (kind === 'reset') {
        if (val('confirm') !== 'RESET') throw new Error('请输入 RESET 确认重置');
        await api('POST', '/api/admin/reset', { confirm: 'RESET' });
        state.token = ''; state.user = null;
        try { localStorage.removeItem('ops_token'); } catch { /* ignore */ }
        closeModal(); location.hash = '#/login'; render(); toast('已恢复演示数据，请重新登录'); return;
      }
    } catch (e) {
      // 待审核 / 已停用不是「密码错」：给到可停留的状态页，而不是只闪一条 toast
      if (e && (e.errCode === 'CERTIFICATION_REQUIRED' || e.errCode === 'ACCOUNT_DISABLED')) {
        state.pendingReg = {
          username: val('username'), role: '',
          status: e.errCode === 'CERTIFICATION_REQUIRED' ? 'PENDING' : 'REJECTED',
          notice: e.message, at: new Date().toISOString(),
        };
        toast(e.message, true); location.hash = '#/pending'; render(); return;
      }
      // 账号锁定走专用文案与专用提示样式 ——
      // 后端 message 已含「请 15 分钟后再试」，但与前缀「因连续登录失败」捆在一起，
      // 且分钟数按整分取整。前端用 remainSeconds 重算，能做到「剩余不足 1 分钟」也说得准。
      if (e.errCode === 'ACCOUNT_LOCKED') {
        // 用 warn 级（琥珀）而非 err 级（红）：423 的语义是「账号被保护性冻结，
        // 请等待」，不是「你这次操作失败了」。红色会让用户以为重试有用。
        // 「🔒」用文本前缀而非 SVG 图标 —— toast 走 textContent，
        // 改成 innerHTML 才能插图标，那会重新引入 XSS 面。
        toast('🔒 ' + lockMsg(e.remainSeconds), true, 'warn');
        return;
      }
      toast(e.message || '操作失败', true);
    }
  }

  /**
   * 锁定提示文案。X 为剩余分钟数（向上取整，最小 1）。
   *
   * 【为何向上取整且下限为 1】
   * remainSeconds 剩 20 秒时若向下取整得 0，文案会变成「请 0 分钟后再试」——
   * 用户会以为锁已解除。向上取整 + 最小 1 保证「总还有一个等待值」。
   *
   * @param {number|undefined} remainSeconds 剩余秒数；缺省时回落到通用措辞
   * @returns {string}
   */
  function lockMsg(remainSeconds) {
    if (typeof remainSeconds !== 'number' || !Number.isFinite(remainSeconds) || remainSeconds <= 0) {
      return '账号已锁定，请稍后再试';
    }
    const minutes = Math.max(1, Math.ceil(remainSeconds / 60));
    return '账号已锁定，请 ' + minutes + ' 分钟后再试';
  }

  document.addEventListener('click', handleClick);
  document.addEventListener('submit', handleSubmit);
  if (typeof window !== 'undefined') window.addEventListener('hashchange', render);
  render();

  // ==========================================================================
  // V2 · A：状态扩展 / 常量 / 纯函数
  //   所有能力初始化均不在此处发生（A-09：不得在 render() 顶层初始化新能力）
  // ==========================================================================
  Object.assign(state, {
    archiveTypes: [], groupIds: [], roleEntry: '', flowStages: null,
    projectId: '', dockOpen: false, polling: false, drawerOpen: false,
    portal: { company: null, verify: null, search: null, roles: null },
    svc: { messages: [], people: [], ticketId: '', busy: false, q: '', notice: '', files: [] },
    dm: { box: 'inbox', items: [], toUserId: '', toName: '', q: '', total: 0, page: 1 },
    groups: { items: [], total: 0, page: 1, size: 20, q: '', detail: null, stats: null },
    archives: { items: [], total: 0, page: 1, type: '', detail: null },
    daily: { items: [], backup: null, sealIndex: [], sealPreview: null },
    flow: { view: null, stages: null, projectId: '' },
    notify: { items: [], unread: 0, since: '', pollIntervalMs: 5000 },
  });

  // 公司 Code 默认值（D-06 / T-02；可由 EP-01 覆盖）
  const V2_COMPANY_CODE = 'DECOR-HZ-2026';
  // 门户介绍（EP-06 / EP-30，前端静态渲染，不依赖端点）
  const V2_INTRO = [
    ['30 个项目组', 'PG-001 ~ PG-030 恰好 30 组，每组显式落盘 10 名指定成员；跨组不可见、不可通信。'],
    ['九角色准入', '管理员 / 业主 30 位 / 设计 10 位 / 监理 10 位 / 材料供应 8 位 / 施工人员 8 位 / 项目管理员 30 位 / AI 预算员 5 位 / AI 资料员 5 位，注册申请经管理员审核后生效。'],
    ['定向消息隔离', '指定人单向发送，仅对方可见；屏蔽第三方、非指定人员、跨组成员与管理员普通列表。'],
    ['9 类工程档案', '项目合同 / 材料合同 / 劳务协议 / 图纸 / 资料 / 预算 / 结算 / 维保 / 竣工验收单，按角色 81 格矩阵裁剪。'],
    ['12 节点全流程', '10 主步 + 12 子状态；业主总价确认（C1）与开工报告（C2）为硬门禁，未满足即禁用并给出原因。'],
    ['每日归档与封存', '文字 / 照片按项目分类归档；竣工三个月后封存全部资料并清空原件，封存包 append-only。'],
  ];
  const V2_FAQ = [
    ['公司 Code 是什么？', '平台运营主体标识 + 项目组关联校验码，只读展示、可复制；用于项目搜索与双因子只读核验。'],
    ['验证入口等于登录吗？', '不等于。验证入口仅做「公司 Code + 项目组编号」双因子只读核验，发放短时效只读票据，不发放会话、不返回业务资料。'],
    ['消息会被别人看到吗？', '不会。定向消息必须携带 toUserId 与 projectId，服务端按同组指定成员判定，仅收发双方可见。'],
    ['语音输入不能用怎么办？', '语音转文字使用浏览器 Web Speech API（zh-CN）；不支持或授权被拒绝时自动降级为手动文字输入，不影响发送。'],
    ['资料已经上云了吗？', '未真实上云。本期为本地真实落盘 + 可插拔备份适配层（本地模拟），界面明确标注「本地模拟 · 未实际上云」。'],
    ['客服是智能体吗？', '不是。在线客服为规则式应答（EP-28/29），未调用大模型，界面已明确标注「非智能体」。'],
  ];

  // 9 类档案定义（RK-01~09）与 81 格矩阵本地回退（§6.2 / D-03）
  const ARCHIVE_DEFS = {
    project_contract: '项目合同', material_contract: '材料合同', labor_agreement: '劳务协议',
    drawings: '工程图纸', documents: '工程资料', budget: '工程预算',
    settlement: '工程结算', warranty: '工程维保', acceptance: '竣工验收单',
  };
  const V2_ARCHIVE_TYPES = Object.keys(ARCHIVE_DEFS);
  const V2_ARCHIVE_MATRIX = {
    ADMIN: V2_ARCHIVE_TYPES.slice(),
    OWNER: ['project_contract', 'material_contract', 'labor_agreement', 'drawings', 'documents', 'budget', 'settlement', 'warranty'],
    DESIGN: ['drawings', 'documents', 'budget'],
    SUPERVISOR: ['drawings', 'documents', 'warranty'],
    SUPPLIER: ['material_contract', 'drawings', 'documents', 'settlement'],
    CONTRACTOR: ['labor_agreement', 'drawings', 'documents', 'settlement'],
    // M1 角色扩展 6→9 补齐：以下三行逐类对齐 shared/auth.js 的 ARCHIVE_MATRIX（实测导出，
    // PROJECT_ADMIN / AI_BUDGET / AI_DOC 均读 8 类，唯不读 acceptance）。
    // 本表只是「登录未返回 archiveTypes」时的本地回退，服务端 authorizeV2 才是唯一安全边界。
    PROJECT_ADMIN: ['project_contract', 'material_contract', 'labor_agreement', 'drawings', 'documents', 'budget', 'settlement', 'warranty'],
    AI_BUDGET: ['project_contract', 'material_contract', 'labor_agreement', 'drawings', 'documents', 'budget', 'settlement', 'warranty'],
    AI_DOC: ['project_contract', 'material_contract', 'labor_agreement', 'drawings', 'documents', 'budget', 'settlement', 'warranty'],
  };

  // 九角色入口（EP-05：route + registerAllowed；ADMIN 不可自助注册）
  const ROLE_ENTRIES = [
    { key: 'ADMIN', label: '平台管理员', icon: '⚙', route: '#/login', registerAllowed: false, desc: '平台内置；认证审核、审计、30 组监控、封存与备份作业。' },
    { key: 'OWNER', label: '业主', icon: '⌂', route: '#/login', registerAllowed: true, desc: '协商预算、图纸与总价确认、合同签署，可见 8 类档案。' },
    { key: 'DESIGN', label: '设计', icon: '✎', route: '#/login', registerAllowed: true, desc: '出图、算量套价、预算表与定向报价清单，可见 3 类档案。' },
    { key: 'SUPERVISOR', label: '监理', icon: '✔', route: '#/login', registerAllowed: true, desc: '按图监督、审核施工与材料计划、维保登记，可见 3 类档案。' },
    { key: 'SUPPLIER', label: '材料供应', icon: '▦', route: '#/login', registerAllowed: true, desc: '8 位账号；接收定向报价清单、议价、签材料合同、回传结算。' },
    { key: 'CONTRACTOR', label: '施工人员', icon: '⚒', route: '#/login', registerAllowed: true, desc: '8 位账号；施工计划表、施工方案、材料计划表、开工报告。' },
    { key: 'PROJECT_ADMIN', label: '项目管理员', icon: '◆', route: '#/login', registerAllowed: true, desc: '30 位账号（1 组 1 席）；激活项目组、提交立项资料、席位与到岗管理，可见 8 类档案。' },
    { key: 'AI_BUDGET', label: 'AI 预算员', icon: '◇', route: '#/login', registerAllowed: false, desc: '5 位账号（多组轮转共用席位）；AI 初估与调用记录，可见 8 类档案。' },
    { key: 'AI_DOC', label: 'AI 资料员', icon: '▤', route: '#/login', registerAllowed: false, desc: '5 位账号（多组轮转共用席位）；资料归集与归档，可见 8 类档案。' },
  ];

  // 10 主步 + 12 子状态（D-04 双层口径，严格对齐纪要第 13 条）
  const FLOW_MAIN = [
    { key: 'S-01', label: '协商投入预算', action: '业主与设计协商投入预算' },
    { key: 'S-02', label: '确认施工图纸', action: '调整并确认符合业主方案的施工图纸' },
    { key: 'S-03', label: '录入施工信息', action: '施工地址 / 楼层 / 位置 / 垂直运输信息，并同步工程预算' },
    { key: 'S-04', label: '预算表与总价确认', action: '审图 / 列清单 / 算量 / 套单价 / 生成预算表 + 业主总价确认' },
    { key: 'S-05', label: '发送报价清单', action: '向指定材料供应、施工人员发送工程量报价清单' },
    { key: 'S-06', label: '议价与签署', action: '回复业主 / 互相议价 / 报价确定 / 合同协议签署' },
    { key: 'S-07', label: '回传合同与结算', action: '回传材料合同、劳务协议和工程结算' },
    { key: 'S-08', label: '施工计划与方案', action: '依据施工图编写施工计划表、施工方案' },
    { key: 'S-09', label: '材料计划表', action: '核实材料工程量并制定材料计划表' },
    { key: 'S-10', label: '开工报告与启动', action: '形成项目开工报告后启动项目工程' },
  ];
  const FLOW_SUB = [
    { key: 'WF_01_BUDGET_NEGOTIATION', label: '预算协商', main: 'S-01', guard: '' },
    { key: 'WF_02_DRAWING_CONFIRMED', label: '图纸确认', main: 'S-02', guard: '' },
    { key: 'WF_03_SITE_INFO_SYNCED', label: '施工信息同步', main: 'S-03', guard: '' },
    { key: 'WF_04_BUDGET_TABLE_READY', label: '预算表就绪', main: 'S-04', guard: '' },
    { key: 'WF_05_OWNER_PRICE_CONFIRMED', label: '业主总价确认', main: 'S-04', guard: 'C1' },
    { key: 'WF_06_QUOTE_SENT', label: '报价清单已发送', main: 'S-05', guard: 'C1 / C3 / C7' },
    { key: 'WF_07_NEGOTIATING', label: '议价中', main: 'S-06', guard: '' },
    { key: 'WF_08_CONTRACT_SIGNED', label: '合同已签署', main: 'S-06', guard: 'C4' },
    { key: 'WF_09_SETTLEMENT_RETURNED', label: '结算已回传', main: 'S-07', guard: 'C5' },
    { key: 'WF_10_PLAN_READY', label: '施工计划就绪', main: 'S-08', guard: 'C6' },
    { key: 'WF_11_MATERIAL_PLAN_READY', label: '材料计划就绪', main: 'S-09', guard: 'C6' },
    { key: 'WF_12_START_REPORT_READY', label: '开工报告就绪', main: 'S-10', guard: 'C2' },
  ];
  const GUARD_TEXT = {
    C1: 'C1 未满足：业主总价确认（WF_05）未完成，不得发送工程量报价清单',
    C2: 'C2 未满足：未形成项目开工报告（WF_12），不得启动工程 / DRAFT→ACTIVE',
    C3: 'C3 未满足：收件人必须是本项目组指定成员且唯一 toUserId',
    C4: 'C4 未满足：报价确定 / 合同协议签署（WF_08）未完成',
    C5: 'C5 未满足：档案须写入对应 RK 且符合可见性（S-07 的 3 类由各角色分工回传，非单人回全）',
    C6: 'C6 未满足：依赖 S-02 已确认施工图与 WF_10 施工计划表',
    C7: 'C7 未满足：跨角色产出物必须走定向通道，不得广播',
    C8: 'C8 未满足：竣工验收单相关动作仅 ADMIN 域',
  };
  const V2_PLAN_KINDS = [
    ['CONSTRUCTION_SCHEDULE', '施工计划表'], ['CONSTRUCTION_SCHEME', '施工方案'],
    ['MATERIAL_PLAN', '材料计划表'], ['START_REPORT', '项目开工报告'],
  ];
  // T-03：禁用 zip；单文件 ≤6MB（binary）/ base64 ≤8MB
  const V2_ALLOWED_MIME = [
    'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf',
    'application/msword', 'application/vnd.ms-excel', 'text/plain',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ];

  const V2_ROLE_LABELS = {
    ADMIN: '管理员', OWNER: '业主', DESIGN: '设计', SUPERVISOR: '监理',
    SUPPLIER: '材料供应', CONTRACTOR: '施工人员',
    // M1 角色扩展 6→9：与后端枚举同步，否则 v2Label() 会退化成显示英文 code
    PROJECT_ADMIN: '项目管理员', AI_BUDGET: 'AI 预算员', AI_DOC: 'AI 资料员',
  };

  function v2Role() { return (state.user && state.user.role) || ''; }
  function v2IsAdmin() { return v2Role() === 'ADMIN'; }
  function v2Label(k) { return V2_ROLE_LABELS[k] || k || '—'; }
  function v2ArchiveLabel(t) { return ARCHIVE_DEFS[t] || t || '—'; }

  // 可见档案类型：优先登录返回的 archiveTypes，回退本地 81 格矩阵；acceptance 仅 ADMIN（D-03）
  function visibleArchiveTypes() {
    const role = v2Role();
    let list;
    if (Array.isArray(state.archiveTypes) && state.archiveTypes.length) {
      list = state.archiveTypes.filter((t) => !!ARCHIVE_DEFS[t]);
    } else {
      list = (V2_ARCHIVE_MATRIX[role] || []).slice();
    }
    if (role !== 'ADMIN') list = list.filter((t) => t !== 'acceptance');
    return list;
  }

  function v2EnsureProject() {
    if (!state.projectId && Array.isArray(state.groupIds) && state.groupIds.length) state.projectId = state.groupIds[0];
    return state.projectId || '';
  }
  function v2ProjectOptions() {
    const ids = Array.isArray(state.groupIds) ? state.groupIds : [];
    const cur = v2EnsureProject();
    return ids.map((g) => `<option value="${esc(g)}"${g === cur ? ' selected' : ''}>${esc(g)}</option>`).join('') ||
      (cur ? `<option value="${esc(cur)}" selected>${esc(cur)}</option>` : '<option value="">未选择项目组</option>');
  }

  // D-09 / N-03：越权返回码按「权限层级」二分（最终裁决否决按端点形态二分）
  //   类型级（81 格 ACL / canArchive 不通过） → 403 PERMISSION_DENIED
  //     注：C-01 已统一 81 格「无」格为 PERMISSION_DENIED，ARCHIVE_TYPE_FORBIDDEN 已废弃，
  //         下方仍保留该旧码作兼容兜底，不作为下发依据。
  //   实例级（具体 id / 收发方 / 附件实例不通过） → 404 NOT_FOUND（不泄露存在性）
  //   越权写 → 403；已封存 → 410 SEALED；审计写失败 → 422 AUDIT_WRITE_FAILED
  // 关键：404 是「无权访问 / 不存在」，绝不是网络错误；只有 fetch 真正 reject 才是断网。
  function v2ApiError(e) {
    const status = e && e.status;
    const code = (e && e.errCode) || '';
    if (code === 'NETWORK_UNAVAILABLE' || (!status && !code)) return '网络不可用，请检查本地服务';
    if (status === 401 || code === 'AUTH_REQUIRED') return '会话已失效，请重新登录（401 AUTH_REQUIRED）';
    if (status === 403 || code === 'PERMISSION_DENIED' || code === 'ADMIN_ONLY' || code === 'ARCHIVE_TYPE_FORBIDDEN')
      return '无权访问：类型级权限不通过（403 PERMISSION_DENIED）';
    if (status === 404 || code === 'NOT_FOUND')
      return '无权访问该资源或记录不存在（404 NOT_FOUND，不泄露存在性；非网络错误）';
    if (status === 410 || code === 'SEALED') return '该组已封存，原资料不可通过普通端点读取（410 SEALED）';
    if (status === 422 || code === 'AUDIT_WRITE_FAILED') return '审计写失败，写操作已 fail-closed 未生效（422）';
    if (status === 409 || code === 'FLOW_STAGE_NOT_READY') return '流程门禁未满足，状态未迁移（409）';
    return (e && e.message) || '请求失败';
  }
  // 端点尚未就绪 / 断网时的统一降级卡片（不使用「页面加载失败」字样，避免污染回归断言）
  function v2ErrCard(title, d) {
    const msg = d && d.__error ? esc(d.__error) : '端点暂不可用或无权访问';
    const meta = (d && d.__errCode) ? `<div class="muted">errCode: ${esc(d.__errCode)} · HTTP ${esc(d.__status || '—')}（越权提示按 D-09 分支，404 不视为断网）</div>` : '';
    return `<div class="card v2-warn"><div class="card-head"><h3>${esc(title)}</h3><span class="hint">降级态</span></div>
      <p class="muted">${msg}。本地服务与后端联调完成后自动恢复；可点击「重试」刷新。</p>${meta}
      <button class="btn sm soft" data-action="v2-retry">重试</button></div>`;
  }
  async function v2Get(url, fallback) {
    try { return await api('GET', url); }
    catch (e) {
      return Object.assign({
        __error: v2ApiError(e), __errCode: (e && e.errCode) || '', __status: (e && e.status) || 0,
      }, fallback || {});
    }
  }
  async function v2Post(url, body) {
    try { return { ok: true, data: await api('POST', url, body || {}) }; }
    catch (e) {
      return { ok: false, error: v2ApiError(e), errCode: (e && e.errCode) || '', status: (e && e.status) || 0 };
    }
  }
  function v2Empty(text) { return `<div class="empty">${esc(text || '暂无数据')}</div>`; }
  function v2Hydrate() {
    // 从 /api/auth/me 追加读取 v2 扩展字段；失败静默降级（本地矩阵兜底）
    if (!state.token) return Promise.resolve();
    return api('GET', '/api/auth/me').then((d) => {
      try {
        if (Array.isArray(d.archiveTypes)) state.archiveTypes = d.archiveTypes.slice();
        if (Array.isArray(d.groupIds)) state.groupIds = d.groupIds.slice();
        if (d.flowStages) state.flowStages = d.flowStages;
        if (d.roleEntry) state.roleEntry = d.roleEntry;
        v2EnsureProject();
      } catch (_) { /* ignore */ }
    }).catch(() => { /* 静默 */ });
  }
  function v2FormVal(form, k) {
    try {
      if (typeof FormData !== 'undefined') {
        const fd = new FormData(form);
        const v = fd.get(k);
        return v === null ? '' : String(v).trim();
      }
    } catch (_) { /* ignore */ }
    try {
      const el = form.elements ? form.elements[k] : null;
      return el && typeof el.value !== 'undefined' ? String(el.value).trim() : '';
    } catch (_) { return ''; }
  }
  // ==========================================================================
  // V2 · B：浏览器能力守卫（A-09 / 主理人集成硬约束 1、2）
  //   规则：typeof X !== 'undefined' 守卫 + try/catch + 文字输入 / 静音 /
  //        手动选文件降级；任何新全局对象只在函数体内、守卫之后访问；
  //        绝不在 render() 顶层或 IIFE 顶层 new X()。
  // ==========================================================================
  function v2Cap(name) {
    try {
      if (typeof globalThis === 'undefined') return undefined;
      if (typeof globalThis[name] === 'undefined') return undefined;
      return globalThis[name];
    } catch (_) { return undefined; }
  }
  function detectCaps() {
    const has = (n) => {
      try { return typeof globalThis[n] !== 'undefined' && globalThis[n] !== null; } catch (_) { return false; }
    };
    let mediaDevices = false, vibrate = false, clipboard = false;
    try {
      if (typeof navigator !== 'undefined' && navigator) {
        mediaDevices = !!navigator.mediaDevices;
        vibrate = typeof navigator.vibrate === 'function';
        clipboard = !!(navigator.clipboard && typeof navigator.clipboard.writeText === 'function');
      }
    } catch (_) { /* ignore */ }
    return {
      speech: has('SpeechRecognition') || has('webkitSpeechRecognition'),
      audio: has('AudioContext') || has('webkitAudioContext') || has('Audio'),
      notification: has('Notification'),
      fileReader: has('FileReader'),
      matchMedia: has('matchMedia'),
      intersectionObserver: has('IntersectionObserver'),
      resizeObserver: has('ResizeObserver'),
      mediaDevices: mediaDevices,
      vibrate: vibrate,
      clipboard: clipboard,
    };
  }
  // viewport 判定：matchMedia 能力缺失时降级为字符串比较，不抛错
  function v2Viewport() {
    try {
      if (typeof globalThis !== 'undefined' && typeof globalThis.matchMedia === 'function') {
        const mq = globalThis.matchMedia('(max-width: 600px)');
        if (mq && typeof mq.matches === 'boolean') return mq.matches ? 'mobile' : 'wide';
      }
    } catch (_) { /* 降级 */ }
    return 'wide';
  }
  // 图片懒加载：IntersectionObserver 能力守卫，缺失时直接显示（不抛错）
  function v2LazyImages() {
    try {
      const IO = v2Cap('IntersectionObserver');
      if (!IO || typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
      const nodes = document.querySelectorAll('img[data-lazy]');
      if (!nodes || !nodes.length) return;
      if (typeof IO !== 'function') return;
      const io = new IO((entries) => {
        try {
          entries.forEach((en) => {
            if (en && en.target && en.isIntersecting) {
              const s = en.target.getAttribute ? en.target.getAttribute('data-lazy') : null;
              if (s) en.target.src = s;
            }
          });
        } catch (_) { /* ignore */ }
      });
      nodes.forEach((n) => { try { io.observe(n); } catch (_) { /* ignore */ } });
    } catch (_) { /* 能力缺失：静默，图片按原样显示 */ }
  }

  // ---- 闪烁通知（flash）：CSS class + document.title 切换，均做能力守卫 ----
  function v2DoFlash() {
    try {
      if (typeof document === 'undefined') return;
      const root = document.getElementById('svc-root');
      try { if (root && typeof root.className !== 'undefined') root.className = 'svc-root flash-on'; } catch (_) { /* ignore */ }
      const base = (typeof document.title === 'string' && document.title) ? document.title : '室内家装工程项目管理智能平台';
      let n = 0;
      const toggle = () => {
        try { document.title = (n % 2) ? '【新通知】' + base : base; } catch (_) { /* ignore */ }
        n++;
        if (n < 6 && typeof setTimeout !== 'undefined') setTimeout(toggle, 420);
        else { try { document.title = base; } catch (_) { /* ignore */ } }
      };
      if (typeof setTimeout !== 'undefined') toggle();
      if (typeof setTimeout !== 'undefined') {
        setTimeout(() => { try { if (root && typeof root.className !== 'undefined') root.className = 'svc-root'; } catch (_) { /* ignore */ } }, 3200);
      }
    } catch (_) { /* 闪烁降级：不影响任何业务 */ }
  }
  // ---- 铃声通知（ring）：AudioContext / Audio 能力守卫；缺失则静音降级 ----
  function v2DoRing() {
    let played = false;
    try {
      const AC = v2Cap('AudioContext') || v2Cap('webkitAudioContext');
      if (typeof AC === 'function') {
        const ctx = new AC();
        const osc = typeof ctx.createOscillator === 'function' ? ctx.createOscillator() : null;
        const gain = typeof ctx.createGain === 'function' ? ctx.createGain() : null;
        if (osc && gain && ctx.destination) {
          osc.connect(gain); gain.connect(ctx.destination);
          try { osc.frequency.value = 880; gain.gain.value = 0.05; } catch (_) { /* ignore */ }
          if (typeof osc.start === 'function') osc.start();
          played = true;
          if (typeof setTimeout !== 'undefined') {
            setTimeout(() => { try { if (typeof osc.stop === 'function') osc.stop(); if (typeof ctx.close === 'function') ctx.close(); } catch (_) { /* ignore */ } }, 300);
          }
        }
      } else {
        const A = v2Cap('Audio');
        if (typeof A === 'function') {
          const a = new A();
          if (a && typeof a.play === 'function') a.play();
          played = true;
        }
      }
    } catch (_) { played = false; }
    // 震动：独立能力守卫（navigator.vibrate）
    try {
      if (typeof navigator !== 'undefined' && navigator && typeof navigator.vibrate === 'function') navigator.vibrate([120, 60, 120]);
    } catch (_) { /* ignore */ }
    // 系统通知：Notification 能力守卫 + 授权降级
    try {
      const N = v2Cap('Notification');
      if (typeof N === 'function' && N.permission === 'granted') new N('家装平台 · 新通知', { body: '您收到一条定向消息或召唤' });
    } catch (_) { /* ignore */ }
    if (!played) toast('已收到铃声通知（当前浏览器不支持音频，已静音降级）');
  }
  function v2NotifyEffects(items) {
    let flash = false, ring = false;
    (items || []).forEach((n) => { if (n && n.flash) flash = true; if (n && n.ring) ring = true; });
    if (flash) v2DoFlash();
    if (ring) v2DoRing();
  }

  // ---- 语音转文字输入（Web Speech API，lang='zh-CN'；不支持即手动输入降级）----
  function v2StartVoice() {
    const caps = detectCaps();
    const SR = v2Cap('SpeechRecognition') || v2Cap('webkitSpeechRecognition');
    if (!caps.speech || typeof SR !== 'function') {
      toast('当前浏览器不支持语音输入，请手动输入文字');
      return;
    }
    try {
      const rec = new SR();
      rec.lang = 'zh-CN'; rec.interimResults = false; rec.maxAlternatives = 1; rec.continuous = false;
      rec.onresult = (e) => {
        try {
          const txt = (e && e.results && e.results[0] && e.results[0][0]) ? e.results[0][0].transcript : '';
          const box = (typeof document !== 'undefined') ? document.getElementById('svc-text') : null;
          if (box && typeof box.value !== 'undefined') box.value = (box.value ? box.value + ' ' : '') + txt;
          toast('语音已转文字，请确认后发送');
        } catch (_) { toast('语音结果写入失败，请手动输入'); }
      };
      rec.onerror = () => { toast('语音识别不可用或授权被拒绝，请手动输入'); };
      rec.onend = () => { /* 结束即可，文字输入始终可用 */ };
      rec.start();
      toast('正在聆听（zh-CN），请开始说话');
    } catch (_) {
      toast('语音启动失败，请手动输入文字');
    }
  }

  // ---- 文件读取：FileReader → arrayBuffer → 手动选文件降级 ----
  function v2BytesToBase64(bytes) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const a = bytes[i], b = (i + 1 < bytes.length) ? bytes[i + 1] : 0, c = (i + 2 < bytes.length) ? bytes[i + 2] : 0;
      const n = (a << 16) | (b << 8) | c;
      out += chars[(n >> 18) & 63] + chars[(n >> 12) & 63]
        + ((i + 1 < bytes.length) ? chars[(n >> 6) & 63] : '=')
        + ((i + 2 < bytes.length) ? chars[n & 63] : '=');
    }
    return out;
  }
  function v2ReadFileAsBase64(file) {
    // 优先 FileReader；缺失时走 arrayBuffer；再缺失则提示手动降级
    try {
      if (typeof FileReader !== 'undefined' && typeof FileReader === 'function') {
        return new Promise((resolve, reject) => {
          try {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result || '').split(',')[1] || '');
            fr.onerror = () => reject(new Error('read-failed'));
            fr.readAsDataURL(file);
          } catch (e) { reject(e); }
        });
      }
    } catch (_) { /* 继续降级 */ }
    try {
      if (file && typeof file.arrayBuffer === 'function' && typeof Uint8Array !== 'undefined') {
        return file.arrayBuffer().then((buf) => v2BytesToBase64(new Uint8Array(buf)));
      }
    } catch (_) { /* 继续降级 */ }
    return Promise.reject(new Error('当前环境无法读取文件，请手动选择较小的图片或改用文字描述'));
  }
  async function v2UploadPhoto() {
    let input = null, file = null;
    try {
      if (typeof document !== 'undefined') input = document.getElementById('svc-photo');
      file = input && input.files && input.files[0];
    } catch (_) { /* ignore */ }
    if (!file) { toast('请先手动选择照片文件，再点击上传'); return; }
    const mime = file.type || '';
    if (V2_ALLOWED_MIME.indexOf(mime) < 0) { toast('文件类型不支持（仅图片 / PDF / Word / Excel / TXT）', true); return; }
    const size = Number(file.size) || 0;
    if (size > 6 * 1024 * 1024) { toast('文件超过 6MB，请选择更小的文件', true); return; }
    const pid = v2EnsureProject();
    if (!pid) { toast('请先在顶部选择项目组上下文，再上传照片'); return; }
    let base64;
    try { base64 = await v2ReadFileAsBase64(file); }
    catch (e) { toast(e.message || '文件读取失败，请手动选择文件', true); return; }
    if (!base64) { toast('文件内容为空，请重新选择', true); return; }
    const r = await v2Post('/api/files/upload', {
      fileName: file.name || ('photo-' + Date.now()), mime: mime, size: size, base64: base64,
      projectId: pid, category: 'PHOTO', refType: 'serviceChats',
    });
    if (!r.ok) { toast(r.error, true); return; }
    const item = (r.data && r.data.item) || {};
    state.svc.files = [{ id: item.id, fileName: item.fileName, mime: mime, size: size }].concat(state.svc.files || []);
    state.svc.notice = '照片已上传（类型/大小校验通过）并进入当日归档';
    toast('照片已上传成功');
    renderDock();
  }

  // ---- 文件下载（EP-33）：带 Bearer token + Blob 下载，能力缺失手动降级 ----
  async function v2DownloadFile(fileId, fileName) {
    if (!fileId) { toast('缺少文件编号', true); return; }
    if (typeof fetch === 'undefined') { toast('当前环境不支持下载，请手动保存', true); return; }
    try {
      const headers = {};
      if (state.token) headers.Authorization = 'Bearer ' + state.token;
      // 同上：下载路径在发布环境同样需要自定义头（Authorization 被网关剥离）
      if (state.token) headers['X-Session-Token'] = state.token;
      const res = await fetch('/api/files/' + encodeURIComponent(fileId) + '/download', { headers });
      if (!res.ok) {
        // D-09：下载先做类型级判定（403 PERMISSION_DENIED），再做实例级判定（404 NOT_FOUND）；
        // 二者都不是网络错误，绝不映射到「网络不可用，请检查本地服务」。
        if (res.status === 403) throw new Error('无权下载：类型级权限不通过（403 PERMISSION_DENIED）');
        if (res.status === 404) throw new Error('无权下载该附件或记录不存在（404 NOT_FOUND，不泄露存在性）');
        if (res.status === 410) throw new Error('该组资料已封存，不可下载（410 SEALED）');
        throw new Error('下载失败（HTTP ' + res.status + '）');
      }
      let blob = null;
      if (typeof res.blob === 'function') blob = await res.blob();
      if (!blob || typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof document === 'undefined') {
        toast('当前环境不支持带凭证下载，请登录后重试或手动保存', true); return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      try { a.href = url; a.download = fileName || 'download'; } catch (_) { /* ignore */ }
      if (typeof a.click === 'function') a.click();
      if (typeof URL.revokeObjectURL === 'function' && typeof setTimeout !== 'undefined') {
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) { /* ignore */ } }, 4000);
      }
      toast('文件下载已开始（已携带登录凭证）');
    } catch (e) { toast(e.message || '下载失败，请重试', true); }
  }

  // ---- 通知 5s 短轮询（EP-24 / A-05），flash 与 ring 分别触发、分别降级 ----
  function v2StartPolling() {
    if (state.polling) return;
    if (typeof setTimeout === 'undefined') return;
    state.polling = true;
    const tick = async () => {
      if (!state.polling) return;
      try {
        if (state.token) {
          const d = await api('GET', '/api/notifications?size=20&since=' + encodeURIComponent(state.notify.since || ''));
          state.notify.items = d.items || [];
          state.notify.unread = d.unreadCount || 0;
          if (d.serverTime) state.notify.since = d.serverTime;
          if (d.pollIntervalMs) state.notify.pollIntervalMs = d.pollIntervalMs;
          const fresh = (d.items || []).filter((x) => !x.consumedAt);
          if (fresh.length) v2NotifyEffects(fresh);
          renderDock();
        }
      } catch (_) { /* 静默：下次轮询重试，不影响任何业务 */ }
      if (state.polling && typeof setTimeout !== 'undefined') {
        setTimeout(tick, state.notify.pollIntervalMs || 5000);
      }
    };
    setTimeout(tick, state.notify.pollIntervalMs || 5000);
  }
  function v2StopPolling() { state.polling = false; }
  async function v2AckNotifications() {
    const ids = (state.notify.items || []).filter((x) => !x.consumedAt).map((x) => x.id);
    if (!ids.length) { toast('暂无待确认通知'); return; }
    const r = await v2Post('/api/notifications/ack', { ids: ids });
    if (!r.ok) { toast(r.error, true); return; }
    state.notify.unread = 0;
    toast('通知已确认');
    renderDock();
  }
  // ==========================================================================
  // V2 · C：在线客服浮窗（EP-06~11 / EP-24 / EP-26 / EP-28~33）
  //   各角色能力完全一致，不按角色裁剪；界面注明「规则式应答 · 非智能体」
  // ==========================================================================
  function dockHtml() {
    let caps;
    try { caps = detectCaps(); } catch (_) { caps = {}; }
    const logged = !!state.token;
    const u = state.user || {};
    const roleTip = logged ? (esc(u.name || '') + ' · ' + esc(v2Label(u.role))) : '未登录';
    const pid = v2EnsureProject();
    const msgs = state.svc.messages || [];
    const people = state.svc.people || [];
    const files = state.svc.files || [];
    const chatBody = msgs.length
      ? msgs.map((m) => `<div class="svc-msg ${m.role === 'USER' ? 'me' : 'bot'}"><div class="meta">${m.role === 'USER' ? '我' : (m.role === 'ADMIN' ? '人工客服' : '规则应答')} · ${esc(fmtLocalDT(m.createdAt))}</div><div>${esc(m.content)}</div>${m.ruleKey ? `<div class="meta">ruleKey: ${esc(m.ruleKey)}</div>` : ''}</div>`).join('')
      : v2Empty('暂无会话记录；发送一条消息试试（规则式应答）');
    const peopleBody = people.length
      ? people.map((p) => `<div class="svc-person"><div><b>${esc(p.name || '—')}</b> <span class="badge blue">${esc(p.roleLabel || v2Label(p.role))}</span><div class="muted">${esc(p.groupCode || pid || '')} · ${esc(p.phone || '')}</div></div>
          <div class="ops"><button class="btn sm soft" data-action="v2-summon" data-user="${esc(p.userId)}" data-name="${esc(p.name)}">召唤</button>
          <button class="btn sm ghost" data-action="v2-dm-from-person" data-user="${esc(p.userId)}" data-name="${esc(p.name)}">发定向消息</button></div></div>`).join('')
      : v2Empty('点击「搜索成员」获取本项目组指定成员候选集');
    const filesBody = files.length
      ? files.map((f) => `<div class="svc-person"><div><b>${esc(f.fileName || f.id)}</b><div class="muted">${esc(f.mime || '')} · ${esc(f.size || 0)} B</div></div>
          <button class="btn sm soft" data-action="v2-download" data-id="${esc(f.id)}" data-name="${esc(f.fileName || 'file')}">下载（带凭证）</button></div>`).join('')
      : v2Empty('上传照片或打开「工程档案」后可在此下载附件');
    return `<div class="svc-dock">
      <button class="svc-launcher" data-action="v2-dock-toggle" aria-label="打开在线客服" title="在线客服 · 各角色能力一致">☎<span>在线客服</span>${state.notify.unread ? `<i class="svc-unread">${state.notify.unread}</i>` : ''}</button>
      ${state.dockOpen ? `<div class="svc-panel" role="dialog" aria-label="在线客服浮窗">
        <div class="svc-head"><div><b>在线客服</b><div class="muted">${roleTip} · 各角色能力完全一致</div></div>
          <div class="ops"><button class="btn sm ghost" data-action="v2-dock-toggle">收起</button></div></div>
        <div class="svc-note">规则式应答（EP-28/29），<b>未调用大模型 · 非智能体</b>。以下 7 项能力对各角色完全一致、不裁剪；本浮窗不提供群发 / 抄送 / 全组广播入口，发定向消息须从「项目组人员搜索」结果选收件人并强制携带 toUserId + projectId（A+ 接受条件）。</div>
        <div class="svc-capbar svc-seven">
          <span class="cap ok">① 文字输入</span><span class="cap ok">② 语音转文字输入（zh-CN）</span>
          <span class="cap ok">③ 照片上传（类型/大小校验）</span><span class="cap ok">④ 文件下载（带 token）</span>
          <span class="cap ok">⑤ 项目组人员搜索（projectId）</span><span class="cap ok">⑥ 召唤</span>
          <span class="cap ok">⑦ 闪烁 + 铃声通知（5s 轮询）</span>
        </div>
        ${state.svc.notice ? `<div class="notice">${esc(state.svc.notice)}</div>` : ''}
        <div class="svc-ctx"><label>项目组上下文</label><select id="v2-ctx-sel" data-action="v2-ctx-change">${v2ProjectOptions()}</select>
          <span class="muted">${pid ? esc(pid) : '未选择'} · 所有协作动作必带 projectId</span></div>
        ${!logged ? '<div class="notice warn">登录后可发起会话、搜索成员与下载文件；当前可先查看能力与规则库。</div>' : ''}
        <div class="svc-capbar">
          <span class="cap ${caps.speech ? 'ok' : 'off'}">语音输入：${caps.speech ? 'Web Speech API' : '手动输入降级'}</span>
          <span class="cap ${caps.audio ? 'ok' : 'off'}">铃声：${caps.audio ? '可用' : '静音降级'}</span>
          <span class="cap ${caps.fileReader ? 'ok' : 'off'}">文件读取：${caps.fileReader ? 'FileReader' : 'arrayBuffer / 手动降级'}</span>
          <span class="cap ${caps.notification ? 'ok' : 'off'}">系统通知：${caps.notification ? '可用' : '浮窗内提示'}</span>
          <span class="cap ${caps.matchMedia ? 'ok' : 'off'}">响应式：${caps.matchMedia ? 'matchMedia' : 'CSS 媒体查询'}</span>
          <span class="cap ${caps.mediaDevices ? 'ok' : 'off'}">摄像头：${caps.mediaDevices ? '可用' : '手动选文件'}</span>
        </div>
        <div class="svc-sec"><div class="svc-sec-t">① 客服会话（规则式应答）</div>
          <div class="svc-chat">${chatBody}</div>
          <form data-form="v2-chat" class="svc-compose">
            <textarea id="svc-text" name="content" placeholder="输入文字…（语音不支持时可手动输入，不阻断发送）" rows="2"></textarea>
            <div class="svc-actions">
              <button class="btn sm" type="submit">② 发送文字</button>
              <button class="btn sm soft" type="button" data-action="v2-voice">③ 语音转文字</button>
              <button class="btn sm soft" type="button" data-action="v2-photo">④ 上传照片</button>
              <button class="btn sm soft" type="button" data-action="v2-load-chat">刷新会话</button>
            </div>
          </form>
          <input type="file" id="svc-photo" accept="image/png,image/jpeg,image/webp,image/gif,application/pdf,text/plain" style="margin-top:8px">
          <div class="muted">照片 ≤6MB；类型白名单：PNG / JPEG / WEBP / GIF / PDF / Word / Excel / TXT（T-03 禁用 zip）。先手动选文件，再点「上传照片」。</div>
        </div>
        <div class="svc-sec"><div class="svc-sec-t">⑤ 项目组人员搜索（EP-16）· ⑥ 召唤（EP-26）</div>
          <div class="svc-actions">
            <input id="svc-people-q" placeholder="姓名 / 角色关键字" value="${esc(state.svc.q || '')}">
            <button class="btn sm soft" type="button" data-action="v2-svc-people">搜索成员</button>
          </div>
          <div class="muted">候选集 = 本项目组指定成员 − 自己；必须携带 projectId，不返回全平台账号、不跨组。</div>
          <div class="svc-list">${peopleBody}</div>
        </div>
        <div class="svc-sec"><div class="svc-sec-t">⑦ 文件下载（EP-33）· 闪烁 + 铃声通知（EP-24，5s 轮询）</div>
          <div class="svc-actions">
            <button class="btn sm soft" type="button" data-action="v2-files-refresh">刷新可下载文件（带凭证）</button>
            <button class="btn sm soft" type="button" data-action="v2-poll-toggle">${state.polling ? '停止通知轮询' : '开启通知轮询（5s）'}</button>
            <button class="btn sm ghost" type="button" data-action="v2-ack">确认通知</button>
            <button class="btn sm ghost" type="button" data-action="v2-flash-test">测试闪烁</button>
            <button class="btn sm ghost" type="button" data-action="v2-ring-test">测试铃声</button>
          </div>
          <div class="muted">flash 触发视觉闪烁（标题 + 角标），ring 触发声音；能力缺失时自动静音 / 视觉降级。通知仅投递给被召唤的指定成员。</div>
          <div class="svc-list">${filesBody}</div>
        </div>
      </div>` : ''}
    </div>`;
  }
  function renderDock() {
    try {
      if (typeof document === 'undefined') return;
      const root = document.getElementById('svc-root');
      if (root && typeof root.innerHTML !== 'undefined') root.innerHTML = dockHtml();
      v2RenderNav();
      try { v2LazyImages(); } catch (_) { /* ignore */ }
    } catch (_) { /* 浮窗降级：绝不影响主页面渲染 */ }
  }
  function v2ToggleDock() {
    state.dockOpen = !state.dockOpen;
    renderDock();
    if (state.dockOpen && state.token) { v2SvcLoadChat(); v2StartPolling(); }
  }
  // 响应式导航：PC 用既有侧栏（NAV 追加分组）；移动端底部 Tab + 抽屉
  function v2RenderNav() {
    try {
      if (typeof document === 'undefined') return;
      const root = document.getElementById('nav-root');
      if (!root || typeof root.innerHTML === 'undefined') return;
      // 未登录访客不显示「工作台」底栏：否则每个入口都会把访客弹回登录页，且客诉浮窗被遮挡。
      if (!state.token) { root.innerHTML = ''; state.drawerOpen = false; return; }
      const links = [
        ['overview', '平台桌面', '◈'], ['groups', '项目组', '▤'], ['dm', '定向消息', '✉'],
        ['archives', '工程档案', '▦'], ['flow', '业务流程', '⇉'],
      ];
      const all = [
        ['groups', '项目组与成员'], ['people', '人员搜索'], ['dm', '定向消息'], ['service', '在线客服'],
        ['archives', '9 类工程档案'], ['flow', '业务流程'], ['archive', '归档与封存'],
        ['admin', '管理员后台'], ['shares', '分享访问'], ['home', '返回前台首页'],
      ];
      root.innerHTML = `<nav class="v2-bottomnav" aria-label="移动端导航">
        ${links.map(([k, l, ic]) => `<a href="#/app/${k}"><span class="ic">${ic}</span><span>${esc(l)}</span></a>`).join('')}
        <a href="#/" data-action="v2-drawer-toggle"><span class="ic">☰</span><span>更多</span></a>
      </nav>
      <button class="v2-drawer-fab" data-action="v2-drawer-toggle" title="全部功能">☰ 全部功能</button>
      ${state.drawerOpen ? `<div class="v2-drawer-mask" data-action="v2-drawer-toggle"></div>
        <aside class="v2-drawer"><div class="v2-drawer-head"><b>全部功能</b><button class="btn sm ghost" data-action="v2-drawer-toggle">关闭</button></div>
          <div class="v2-drawer-ctx"><label>当前项目组上下文</label><select id="v2-ctx-sel-2" data-action="v2-ctx-change">${v2ProjectOptions()}</select></div>
          ${all.map(([k, l]) => `<a class="v2-drawer-link" href="${k === 'home' ? '#/home' : '#/app/' + k}" data-action="v2-drawer-toggle">${esc(l)}</a>`).join('')}
          <p class="muted">同一套 hash 路由；PC 侧栏 / 移动底部 Tab + 抽屉，关键旅程（登录 → 选组 → 发定向消息 → 查档案 → 走流程）两端均可完成。</p>
        </aside>` : ''}`;
    } catch (_) { /* 导航降级：既有侧栏仍可用 */ }
  }
  function v2ToggleDrawer() { state.drawerOpen = !state.drawerOpen; renderDock(); }

  async function v2SvcPeople() {
    let q = '';
    try { const el = (typeof document !== 'undefined') ? document.getElementById('svc-people-q') : null; q = el && el.value ? String(el.value) : ''; } catch (_) { /* ignore */ }
    const pid = v2EnsureProject();
    if (!pid) { toast('请先在浮窗内选择项目组上下文', true); return; }
    if (!state.token) { toast('请先登录后再搜索项目组成员', true); return; }
    state.svc.q = q;
    const d = await v2Get('/api/people/search?projectId=' + encodeURIComponent(pid) + '&q=' + encodeURIComponent(q) + '&size=20', { items: [], total: 0 });
    if (d.__error) { toast(d.__error, true); return; }
    state.svc.people = d.items || [];
    toast((d.hint || '候选集=本项目组指定成员−自己') + ' · 共 ' + (d.total || state.svc.people.length) + ' 人');
    renderDock();
  }
  async function v2SvcSummon(toUserId, name) {
    const pid = v2EnsureProject();
    if (!state.token || !pid || !toUserId) { toast('请先登录并选择项目组与指定成员', true); return; }
    const r = await v2Post('/api/calls', { toUserId: toUserId, projectId: pid, kind: 'SUMMON' });
    if (!r.ok) { toast(r.error, true); return; }
    toast((r.data && r.data.notice) || ('已向 ' + (name || toUserId) + ' 发起召唤（闪烁 + 铃声）'));
    // 本地即时反馈：召唤方也能感知闪烁/铃声链路
    if (r.data && r.data.flash) v2DoFlash();
    if (r.data && r.data.ring) v2DoRing();
    renderDock();
  }
  async function v2SvcLoadChat() {
    if (!state.token) return;
    const d = await v2Get('/api/service/chat?size=30', { items: [], ticket: null });
    if (d.__error) { state.svc.notice = '客服会话暂不可用：' + d.__error; renderDock(); return; }
    state.svc.messages = d.items || [];
    state.svc.ticketId = (d.ticket && d.ticket.id) || '';
    state.svc.notice = '';
    renderDock();
  }
  async function v2SvcSendChat(content) {
    const text = String(content || '').trim();
    if (!text) { toast('请输入文字内容（语音不可用时可手动输入）', true); return; }
    if (!state.token) { toast('请先登录后再发起客服会话', true); return; }
    const body = { content: text };
    if (state.svc.ticketId) body.ticketId = state.svc.ticketId;
    const pid = v2EnsureProject(); if (pid) body.projectId = pid;
    const r = await v2Post('/api/service/chat', body);
    if (!r.ok) { toast(r.error, true); return; }
    const d = r.data || {};
    state.svc.messages.push({ role: 'USER', content: text, createdAt: new Date().toISOString() });
    if (d.reply) state.svc.messages.push({ role: 'BOT', content: d.reply.content || '', ruleKey: d.reply.ruleKey || '', auto: true, createdAt: new Date().toISOString() });
    if (d.ticket && d.ticket.id) state.svc.ticketId = d.ticket.id;
    state.svc.notice = (d.notice || '规则式应答，未调用大模型') + '；文字输入始终可用，语音降级不阻断发送';
    toast('消息已发送（规则式应答）');
    try { const el = (typeof document !== 'undefined') ? document.getElementById('svc-text') : null; if (el) el.value = ''; } catch (_) { /* ignore */ }
    renderDock();
  }
  async function v2SvcFilesRefresh() {
    const pid = v2EnsureProject();
    if (!state.token || !pid) { toast('请先登录并选择项目组', true); return; }
    const d = await v2Get('/api/archives?projectId=' + encodeURIComponent(pid) + '&size=20', { items: [] });
    const out = [];
    (d.items || []).forEach((a) => (a.fileIds || []).forEach((id) => out.push({ id: id, fileName: v2ArchiveLabel(a.type) + ' · ' + (a.title || id) })));
    state.svc.files = out;
    renderDock();
    toast(out.length ? ('已列出 ' + out.length + ' 个可下载附件（能下载 ⊆ 能查看）') : '该项目组暂无可下载附件');
  }
  async function v2CopyText(text, okMsg) {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(String(text));
        toast(okMsg || '已复制'); return;
      }
    } catch (_) { /* 降级 */ }
    toast('当前环境不支持自动复制，请手动选中复制：' + String(text));
  }
  // ==========================================================================
  // V2 · D：前台内容（首页三入口 / 平台介绍 / 角色入口）与页面注册
  // ==========================================================================
  function v2RoleCards(compact) {
    return `<div class="v2-role-grid${compact ? ' compact' : ''}">${ROLE_ENTRIES.map((r) => `
      <div class="v2-role-card" data-rk="${esc(r.key)}">
        <div class="v2-role-ic">${esc(r.icon)}</div>
        <h4>${esc(r.label)} <span class="badge ${r.registerAllowed ? 'blue' : 'gray'}">${r.registerAllowed ? '可申请注册' : '平台内置'}</span></h4>
        <p class="muted">${esc(r.desc)}</p>
        <div class="ops"><a class="btn sm" href="${esc(r.route)}">登录入口</a>
          ${r.registerAllowed ? '<a class="btn sm ghost" href="#/register">注册申请</a>' : '<span class="muted">不可自助注册</span>'}</div>
        <div class="muted">entryRoute: ${esc(r.route)} · registerAllowed: ${r.registerAllowed}</div>
      </div>`).join('')}</div>`;
  }
  function v2HomeSectionsHtml() {
    const intro = V2_INTRO.map(([t, b], i) => `<div class="v2-intro-item"><div class="v2-intro-n">${i + 1}</div><div><b>${esc(t)}</b><p class="muted">${esc(b)}</p></div></div>`).join('');
    return `<div class="v2-section" id="v2-portal">
      <div class="v2-section-head"><h2>网页端首页 · 三个入口</h2><span class="hint">需求第 3 条 · EP-01 / EP-02 / EP-03·04</span></div>
      <div class="v2-portal-grid">
        <div class="card v2-entry"><div class="card-head"><h3>① 公司 Code</h3><span class="hint">EP-01 · 只读展示，可复制</span></div>
          <div class="v2-code" id="v2-company-code">${esc(state.portal.company && state.portal.company.companyCode ? state.portal.company.companyCode : V2_COMPANY_CODE)}</div>
          <p class="muted">平台运营主体标识 + 项目组关联校验码（D-06）；仅作只读展示，可复制用于项目搜索与双因子核验。</p>
          <div class="toolbar"><button class="btn sm soft" data-action="v2-copy-code">复制公司 Code</button>
            <button class="btn sm ghost" data-action="v2-load-code">读取平台 Code</button></div>
          <div class="muted" id="v2-code-hint"></div></div>
        <div class="card v2-entry"><div class="card-head"><h3>② 项目搜索入口</h3><span class="hint">EP-02 · 仅脱敏摘要</span></div>
          <p class="muted">必填检索词 q（长度 ≥ 2）与公司 Code；只返回项目编号、名称、状态、区域的脱敏摘要，明细请登录。</p>
          <form data-form="v2-portal-search" class="v2-inline-form">
            <div class="field"><label>检索词 q *</label><input name="q" required minlength="2" placeholder="如：滨江 / PG-002"></div>
            <div class="field"><label>公司 Code *</label><input name="companyCode" required value="${esc(V2_COMPANY_CODE)}"></div>
            <button class="btn sm" type="submit">搜索项目</button></form>
          <div id="v2-portal-search-result" class="muted"></div>
          <div style="margin-top:8px"><a href="#/portal">打开完整门户 →</a></div></div>
        <div class="card v2-entry"><div class="card-head"><h3>③ 验证入口</h3><span class="hint">EP-03 / EP-04 · 双因子只读核验</span></div>
          <div class="notice warn">只读核验：<b>不替代登录</b>、不发放会话、不返回任何业务资料，仅发放短时效（300s）只读票据。</div>
          <form data-form="v2-portal-verify" class="v2-inline-form">
            <div class="field"><label>公司 Code *</label><input name="companyCode" required value="${esc(V2_COMPANY_CODE)}"></div>
            <div class="field"><label>项目组编号 *</label><input name="groupCode" required placeholder="PG-002"></div>
            <div class="field"><label>分享令牌（可选第三因子）</label><input name="shareToken" placeholder="可留空"></div>
            <button class="btn sm" type="submit">只读核验</button></form>
          <div class="muted">项目组编号形如 <code>PG-001</code>，由项目方在分享时提供；没有编号无法核验，请向分享人索取。</div>
          <div id="v2-portal-verify-result" class="muted"></div>
          <div style="margin-top:8px"><a href="#/verify">打开独立验证页 →</a></div></div>
      </div></div>
      <div class="v2-section"><div class="v2-section-head"><h2>平台介绍</h2><span class="hint">EP-06 / EP-30 · <a href="#/intro">查看完整介绍与常见问题 →</a></span></div>
        <div class="v2-intro-grid">${intro}</div></div>
      <div class="v2-section"><div class="v2-section-head"><h2>九个角色入口</h2><span class="hint">EP-05 · 各自 route 与 registerAllowed · <a href="#/roles">查看全部 →</a></span></div>
        ${v2RoleCards(true)}
        <p class="muted">管理员为平台内置、不可自助注册；其余八类角色提交注册申请后进入 PENDING，需管理员审核通过方可登录。各角色的在线客服浮窗能力完全一致。</p></div>`;
  }
  function v2RegisterStripHtml() {
    return `<div class="card v2-section" style="margin-top:16px"><div class="card-head"><h3>九个角色入口（EP-05）</h3><span class="hint">注册申请按角色分流</span></div>
      ${v2RoleCards(true)}
      <p class="muted">申请角色下拉框仅列出可自助注册的八类角色；管理员由平台内置，不开放自助注册。</p></div>`;
  }
  function v2FrontPage(hash) {
    const h = hash || '#/portal';
    let body = '';
    if (h === '#/intro') {
      body = `<div class="v2-section"><div class="v2-section-head"><h2>平台介绍</h2><span class="hint">EP-06 / EP-30</span></div>
        <div class="card"><div class="v2-intro-grid">${V2_INTRO.map(([t, b], i) => `<div class="v2-intro-item"><div class="v2-intro-n">${i + 1}</div><div><b>${esc(t)}</b><p class="muted">${esc(b)}</p></div></div>`).join('')}</div>
        <p class="muted">本平台为单端口响应式 Web 应用（PC + 移动端一套代码），以在线演示方式提供访问；不接入大模型 / 智能体；云端备份为可插拔适配器，本期明确标注「本地模拟 · 未实际上云」。</p></div>
        <div class="card"><div class="card-head"><h3>常见问题（规则库）</h3><span class="hint">静态规则 · 非智能体</span></div>
        ${V2_FAQ.map(([q, a]) => `<div class="v2-faq"><b>${esc(q)}</b><p class="muted">${esc(a)}</p></div>`).join('')}</div></div>`;
    } else if (h === '#/roles') {
      body = `<div class="v2-section"><div class="v2-section-head"><h2>九个角色入口</h2><span class="hint">EP-05 · 元数据可经 /api/portal/roles 刷新</span></div>
        ${v2RoleCards(false)}
        <div class="toolbar"><button class="btn sm soft" data-action="v2-load-roles">刷新角色入口</button><a class="btn sm ghost" href="#/register">前往注册申请</a></div>
        <div id="v2-roles-hint" class="muted"></div></div>`;
    } else if (h === '#/verify') {
      body = `<div class="v2-section"><div class="v2-section-head"><h2>验证入口 · 双因子只读核验</h2><span class="hint">EP-03 / EP-04 · T-02</span></div>
        <div class="notice warn">本核验<b>不是登录</b>：不发放会话、不替代 /api/auth/login、不返回任何业务资料；通过后仅可查看脱敏摘要白名单，请点击「前往登录」进入平台。</div>
        <div class="card"><form data-form="v2-portal-verify" class="v2-inline-form">
          <div class="field"><label>公司 Code *</label><input name="companyCode" required value="${esc(V2_COMPANY_CODE)}"></div>
          <div class="field"><label>项目组编号 *</label><input name="groupCode" required placeholder="PG-002"></div>
          <div class="field"><label>分享令牌（可选第三因子）</label><input name="shareToken" placeholder="可留空"></div>
          <button class="btn sm" type="submit">只读核验</button></form>
        <div class="muted">项目组编号形如 <code>PG-001</code>，由项目方在分享时提供；没有编号无法核验，请向分享人索取。公司 Code 默认为 <code>DECOR-HZ-2026</code>（在线演示值）。</div>
        <div id="v2-portal-verify-result" class="muted"></div>
        <div class="toolbar" style="margin-top:12px"><a class="btn sm" href="#/login">前往登录</a><a class="btn sm ghost" href="#/portal">返回门户三入口</a></div></div></div>`;
    } else {
      body = v2HomeSectionsHtml();
    }
    return `<header class="hero"><div class="hero-nav"><div class="brand"><span class="brand-mark">⌂</span><span>室内家装工程项目管理智能平台</span></div>
      <div class="links"><a class="btn ghost" href="#/home">首页</a><a class="btn ghost" href="#/intro">平台介绍</a>
        <a class="btn ghost" href="#/portal">门户入口</a><a class="btn ghost" href="#/roles">角色入口</a>
        <a class="btn ghost" href="#/login">登录</a><a class="btn" href="#/register">注册申请</a></div></div>
      <div class="hero-body"><div class="hero-kicker">INDOOR DECORATION · PROJECT OPS · V2</div>
        <h1>一个平台，串起项目、客户、进度、预算与材料</h1>
        <p>面向业主、设计、监理、材料供应商与施工人员的协同工作台。管理员使用后台功能，其他人员注册后经认证审核方可进入平台；全过程留痕、按角色裁剪字段、支持只读分享。</p>
        <div class="hero-actions"><a class="btn" href="#/login">进入工作台</a><a class="btn ghost" href="#/register">提交认证申请</a></div></div></header>
      <div class="v2-front-wrap">${body}</div>
      <div class="footer">在线演示环境 · 文件持久化 · 演示数据请勿用于生产</div>`;
  }
  // 管理员后台追加：30 组监控 / 封存触发 / 备份作业（静态卡片，交互走 click，避免渲染期请求）
  function v2AdminExtraHtml() {
    if (!v2IsAdmin()) return '';
    return `<div class="card"><div class="card-head"><h3>30 项目组监控与账号池</h3><span class="hint">EP-13 / EP-17 / EP-65 · v2 新增</span></div>
      <p class="muted">项目组恰好 30 个（PG-001~030）、账号合计 107（业主 30 / 设计 10 / 监理 10 / 材料 8 / 施工 8 / 项目管理员 30 / AI 预算 5 / AI 资料 5 / 管理员 1）。非管理员仅可见自己参与的项目组，且不下发他人 userId 全量（T-10）。</p>
      <div class="toolbar"><button class="btn sm soft" data-action="v2-admin-accounts">查看账号池</button>
        <button class="btn sm soft" data-action="v2-admin-groups">30 组统计</button>
        <a class="btn sm ghost" href="#/app/groups">项目组列表</a></div>
      <div id="v2-admin-accounts-result" class="muted"></div></div>
      <div class="card"><div class="card-head"><h3>封存触发与备份作业</h3><span class="hint">EP-60~64 / EP-63 / EP-66 · v2 新增</span></div>
        <p class="muted">组级状态推进（EP-86，仅 ADMIN）是封存计时唯一来源：推进到 COMPLETED 写 groups.completedAt；v1 projects.status 不作用于 30 组（N-02）。满三个月后管理员二次确认触发封存：生成 append-only 封存包、按 projectId 隔离清空 v2 原业务资料、保留索引与审计留痕。云端备份状态明确显示「本地模拟 · 未实际上云」。</p>
        <div class="toolbar"><a class="btn sm soft" href="#/app/groups">前往项目组列表执行 EP-86 组状态推进</a></div>
        <div class="toolbar"><button class="btn sm soft" data-action="v2-backup-status">备份状态</button>
          <button class="btn sm soft" data-action="v2-backup-jobs">备份作业</button>
          <button class="btn sm soft" data-action="v2-seal-scan">扫描可封存项目</button>
          <a class="btn sm ghost" href="#/app/archive">归档与封存</a></div>
        <div id="v2-admin-backup-result" class="muted"></div></div>`;
  }

  // ---- 包装既有渲染函数（只增不删：原函数返回值完整保留，v2 内容追加）----
  const _v2Hero = heroHtml;
  heroHtml = function (active) {
    let h = _v2Hero(active);
    try {
      h = h.replace('<a class="btn ghost" href="#/home">首页</a>',
        '<a class="btn ghost" href="#/home">首页</a><a class="btn ghost" href="#/intro">平台介绍</a><a class="btn ghost" href="#/portal">门户入口</a><a class="btn ghost" href="#/roles">角色入口</a>');
    } catch (_) { /* 保持原文 */ }
    return h;
  };
  const _v2Home = homeHtml;
  homeHtml = function () {
    let h = _v2Home();
    try { h += v2HomeSectionsHtml(); } catch (_) { /* 保持原文 */ }
    return h;
  };
  const _v2Register = registerHtml;
  registerHtml = function () {
    let h = _v2Register();
    try { h += v2RegisterStripHtml(); } catch (_) { /* 保持原文 */ }
    return h;
  };
  const _v2Admin = adminHtml;
  adminHtml = async function () {
    let h = await _v2Admin();
    try { h += v2AdminExtraHtml(); } catch (_) { /* 保持原文 */ }
    return h;
  };
  // PAGES.admin.fn 在对象字面量求值期已捕获原函数引用，需显式重新绑定包装后的版本
  PAGES.admin.fn = adminHtml;

  // A+ 接受条件 ②/④/⑤：v1 广播留言板（POST /api/messages 不带 toUserId）仅作
  // 17 项既有回归的 L0 兼容路径，不得成为私信旁路、不进本期验收、不进新私信界面/客服浮窗。
  // 保持 resourceHtml('messages') 输出逐字不变（含 <h3>协同消息</h3>），仅前置边界声明。
  const _v2MessagesFn = PAGES.messages.fn;
  PAGES.messages.fn = async function () {
    let h = await _v2MessagesFn();
    try {
      h = `<div class="notice warn"><b>v1 L0 兼容留言板 · 不属于本期定向私信验收范围</b>：本页为既有「协同消息」广播台账，仅为 17 项既有回归保留。各角色定向私信请前往 <a href="#/app/dm">定向消息</a>——其发送界面强制携带 <code>toUserId</code> + <code>projectId</code>，不提供不带收件人 / 群发 / 抄送 / 全组广播入口；S-05 工程量报价清单走 EP-46 定向通道（C7），不落留言板。兼容端点保留 ≠ 新界面暴露。</div>` + h;
    } catch (_) { /* 保持原文 */ }
    return h;
  };

  // ---- NAV 追加（既有分组与文案一字不改，只 push 新分组）----
  NAV.push(
    { g: '项目组协同 · v2', items: [['groups', '项目组', '▤'], ['people', '人员搜索', '⌕'], ['dm', '定向消息', '✉'], ['service', '在线客服', '☎']] },
    { g: '档案与流程 · v2', items: [['archives', '工程档案', '▦'], ['flow', '业务流程', '⇉'], ['archive', '归档封存', '⛁']] }
  );

  // ---- PAGES 追加：新工作台页面（fn 为函数声明，已提升，可被 render 直接调用）----
  PAGES.groups = { label: '项目组', sub: '30 个工程项目组 · 分页 / 详情 / 成员 / 统计（EP-13~17）', fn: v2PageGroups };
  PAGES.people = { label: '人员搜索', sub: '本项目组指定成员检索（EP-16，必须带 projectId）', fn: v2PagePeople };
  PAGES.dm = { label: '定向消息', sub: '指定人单向发送 · 仅对方可见（EP-18~23）', fn: v2PageDm };
  PAGES.service = { label: '在线客服', sub: '各角色能力一致的规则式客服与 7 项能力', fn: v2PageService };
  PAGES.archives = { label: '工程档案', sub: '9 类档案按角色 81 格矩阵可见（EP-34~41）', fn: v2PageArchives };
  PAGES.flow = { label: '业务流程', sub: '10 主步 · 12 子状态 · C1/C2 硬门禁（EP-42~57）', fn: v2PageFlow };
  PAGES.archive = { label: '归档封存', sub: '每日归档 / 云端备份状态 / 竣工三个月封存（EP-58~66）', fn: v2PageArchive };
  // ==========================================================================
  // V2 · E1：新增工作台页面（项目组 / 人员搜索 / 定向消息 / 在线客服）
  // ==========================================================================
  async function v2PageGroups() {
    const g = state.groups;
    const d = await v2Get('/api/groups?page=' + g.page + '&size=' + g.size + '&q=' + encodeURIComponent(g.q || ''), { items: [], total: 0, page: g.page, size: g.size });
    g.items = d.items || []; g.total = d.total || 0;
    // 用可见组的 code 填充上下文候选：ADMIN 的 login.groupIds 可能为空数组，但可见全部 30 组，
    // 否则顶部「项目组上下文」下拉无选项，会阻断发消息 / 搜索 / 上传 / 下载等关键旅程。
    try {
      const codes = g.items.map((x) => x.code || x.id).filter(Boolean);
      if (codes.length) {
        const merged = (state.groupIds || []).slice();
        codes.forEach((c) => { if (merged.indexOf(c) < 0) merged.push(c); });
        state.groupIds = merged;
        v2EnsureProject();
      }
    } catch (_) { /* ignore */ }
    const pages = Math.max(1, Math.ceil(g.total / g.size));
    const rows = g.items.map((x) => {
      const dm = x.designatedMembers;
      let memberCell;
      if (v2IsAdmin() && dm) {
        memberCell = [dm.ownerId ? 1 : 0, dm.designId ? 1 : 0, dm.supervisorId ? 1 : 0,
          (dm.supplierIds || []).length, (dm.contractorIds || []).length].join(' / ');
      } else {
        memberCell = (x.memberCount !== null && x.memberCount !== undefined) ? (x.memberCount + ' 人（本人角色摘要）') : '仅数量';
      }
      return `<tr><td>${esc(x.code || x.id)}</td><td>${esc(x.name || '—')}</td><td>${esc(x.region || '—')}</td>
        <td><span class="badge blue">${esc(x.statusLabel || x.groupStatus || '—')}</span>
          <div class="muted">groupStatus: ${esc(x.groupStatus || x.status || '—')}</div>
          ${x.completedAt ? `<div class="muted">封存计时起点: ${esc(fmtLocalDate(x.completedAt))}</div>` : ''}</td>
        <td>${esc(memberCell)}</td><td>${esc(x.legacyProjectId || '—')}</td>
        <td><div class="ops"><button class="btn sm soft" data-action="v2-group-detail" data-id="${esc(x.id || x.code)}">详情与成员</button>
          <button class="btn sm ghost" data-action="v2-set-project" data-id="${esc(x.code || x.id)}">设为当前组</button>
          ${v2IsAdmin() ? `<button class="btn sm ghost" data-action="v2-group-transition" data-id="${esc(x.id || x.code)}" data-code="${esc(x.code || x.id)}">组状态推进（EP-86）</button>` : ''}</div></td></tr>`;
    }).join('');
    return `<div class="notice">项目组恰好 30 个（PG-001~030），列表分页（默认每页 20，最大 100）；服务端先按可见性收窄再分页。<b>组级状态读 groups.groupStatus</b>，不得读 v1 <code>projects.status</code>；<code>groups.completedAt</code> 是封存计时唯一来源，每组独立，由管理员经 <b>EP-86</b>（POST /api/admin/groups/{id}/transition，仅 ADMIN）推进（N-02 / Q-17）。T-10：<code>/api/groups</code> 对非 ADMIN <b>不下发全量成员列表</b>，只给 memberCount + 本人角色摘要；成员明细（含可用于 toUserId 的 userId）只走 EP-15 / EP-16，且必须在当前 projectId 上下文内。</div>
      ${d.__error ? v2ErrCard('项目组列表', d) : ''}
      <div class="card"><div class="card-head"><h3>项目组列表（EP-13）</h3><span class="hint">共 ${g.total} 组 · 第 ${g.page} / ${pages} 页</span></div>
        <div class="toolbar"><input id="v2-groups-q" placeholder="按编号 / 名称 / 区域检索" value="${esc(g.q || '')}">
          <button class="btn sm soft" data-action="v2-group-search">筛选</button>
          <button class="btn sm ghost" data-action="v2-group-page" data-page="${Math.max(1, g.page - 1)}">上一页</button>
          <button class="btn sm ghost" data-action="v2-group-page" data-page="${Math.min(pages, g.page + 1)}">下一页</button>
          <button class="btn sm ghost" data-action="v2-groups-stats">统计（EP-17）</button></div>
        ${g.items.length ? `<div class="table-wrap"><table><thead><tr><th>编号</th><th>项目名称</th><th>区域</th><th>状态</th><th>指定成员</th><th>关联 v1 项目</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table></div>` : v2Empty('暂无可见项目组（服务端按可见性收窄）')}
      </div>
      <div class="card"><div class="card-head"><h3>组统计</h3><span class="hint">EP-17 · /api/groups/stats</span></div>
        <div id="v2-groups-stats" class="muted">${g.stats ? esc(JSON.stringify(g.stats)) : '点击「统计」查看 byStatus / myGroups / byRole 聚合。'}</div></div>
      <div class="card"><div class="card-head"><h3>组详情与成员</h3><span class="hint">EP-14 / EP-15</span></div>
        <div id="v2-group-detail" class="muted">点击列表中的「详情与成员」查看；成员明细仅本组指定成员可见。</div></div>`;
  }
  async function v2PagePeople() {
    const pid = v2EnsureProject();
    const d = pid ? await v2Get('/api/people/search?projectId=' + encodeURIComponent(pid) + '&size=20&q=' + encodeURIComponent(state.dm.q || ''), { items: [], total: 0 }) : { items: [], total: 0, __error: '未选择项目组上下文' };
    const rows = (d.items || []).map((p) => `<tr><td>${esc(p.name || '—')}</td><td>${esc(p.roleLabel || v2Label(p.role))}</td>
      <td>${esc(p.groupCode || pid)}</td><td>${esc(p.phone || '—')}</td>
      <td><div class="ops"><button class="btn sm soft" data-action="v2-summon" data-user="${esc(p.userId)}" data-name="${esc(p.name)}">召唤</button>
        <button class="btn sm ghost" data-action="v2-dm-from-person" data-user="${esc(p.userId)}" data-name="${esc(p.name)}">发定向消息</button></div></td></tr>`).join('');
    return `<div class="notice">人员搜索（EP-16）：候选集 = <b>本项目组指定成员 − 自己</b>，必须携带 projectId；不得返回全平台 107 账号、不得跨组（隔离维度是项目组上下文，不是账号全局 groupIds 并集）。T-10 明确：EP-15 / EP-16 <b>在当前 projectId 上下文内返回可用于 toUserId 的 userId 明细</b>，这是 F-10/F-11/F-12/S-05 可执行的前提；<code>/api/groups</code> 对非 ADMIN 不下发全量成员列表，二者不矛盾。</div>
      <div class="card"><div class="card-head"><h3>同组指定成员检索</h3><span class="hint">当前项目组：${esc(pid || '未选择')}</span></div>
        <div class="toolbar"><input id="v2-people-q" placeholder="姓名 / 角色" value="${esc(state.dm.q || '')}">
          <button class="btn sm soft" data-action="v2-people-search">搜索</button>
          <select id="v2-people-ctx" data-action="v2-ctx-change">${v2ProjectOptions()}</select></div>
        ${d.__error ? v2ErrCard('人员搜索', d) : ''}
        ${(d.items || []).length ? `<div class="table-wrap"><table><thead><tr><th>姓名</th><th>角色</th><th>项目组</th><th>联系电话（打码）</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table></div>` : v2Empty('请先在上方选择项目组，再搜索成员（服务端返回空集）')}</div>`;
  }
  async function v2PageDm() {
    const pid = v2EnsureProject();
    const box = state.dm.box;
    const d = await v2Get('/api/dm/messages?box=' + box + '&size=20&page=' + state.dm.page + (pid ? '&projectId=' + encodeURIComponent(pid) : ''), { items: [], total: 0, unreadCount: 0 });
    state.dm.items = d.items || []; state.dm.total = d.total || 0;
    const lines = state.dm.items.map((m) => `<div class="msg"><div class="meta">${esc(m.fromName || m.from || '—')} → ${esc(m.toName || m.to || '—')} · ${esc(fmtLocalDT(m.createdAt))} · ${esc(m.projectId || '—')}${m.readAt ? ' · 已读' : ''}</div>
      <div>${esc(m.content || '')}</div>${(m.attachmentIds || []).length ? `<div class="muted">附件 ${m.attachmentIds.length} 个</div>` : ''}</div>`).join('');
    const picked = state.dm.toUserId;
    return `<div class="notice">定向消息（需求第 9 条 / EP-18~23 / A+ 接受条件）：<b>指定人单向发送，仅对方可见</b>，屏蔽第三方与非指定人员。<b>发送强制携带 toUserId</b>——收件人字段只读 + required，未从「同组人员搜索」结果选择时发送按钮 disabled；不提供不带收件人 / 群发 / 抄送 / 全组广播入口。收件人只能从同组指定成员候选集中选择，发送必带 toUserId + projectId。v1 广播留言板仅作 17 项回归的 L0 兼容路径，不在本页与客服浮窗暴露；S-05 报价清单走 EP-46 定向通道（C7）。</div>
      <div class="split">
        <div class="card"><div class="card-head"><h3>撰写定向消息</h3><span class="hint">仅对方可见</span></div>
          <div class="toolbar"><input id="v2-dm-q" placeholder="搜索同组指定成员" value="${esc(state.dm.q || '')}">
            <button class="btn sm soft" data-action="v2-dm-people">搜索收件人</button></div>
          <div id="v2-dm-candidates">${v2DmCandidatesHtml()}</div>
          <form data-form="v2-dm-send" class="v2-inline-form">
            <div class="field"><label>收件人 toUserId *（只能从上方搜索结果选择）</label>
              <input name="toUserId" readonly value="${esc(picked)}" placeholder="请先搜索并选为收件人" required>
              <div class="muted">${picked ? ('已选：' + esc(state.dm.toName || picked)) : '尚未选择收件人'}</div></div>
            <div class="field"><label>项目组 projectId *</label><input name="projectId" required value="${esc(pid)}" placeholder="PG-002"></div>
            <div class="field"><label>消息内容 *</label><textarea name="content" rows="3" required placeholder="仅指定收件人可见；手机号 / 证件号自动打码"></textarea></div>
            <button class="btn sm" type="submit"${picked ? '' : ' disabled'}>发送（仅对方可见）</button>
            <span class="muted">${picked ? '' : '请先用「搜索收件人」选择成员'}</span></form>
          <p class="muted">服务端为唯一边界：7 步判定链（同组指定成员 / 单向唯一 / 结果集过滤 / 审计留痕）；越权读单条返回 404。</p>
        </div>
        <div class="card"><div class="card-head"><h3>${box === 'inbox' ? '收件箱' : '发件箱'}</h3><span class="hint">EP-18 / EP-21 · 共 ${state.dm.total} 条</span></div>
          <div class="toolbar"><button class="btn sm soft" data-action="v2-dm-box" data-box="inbox">收件箱</button>
            <button class="btn sm soft" data-action="v2-dm-box" data-box="sent">发件箱</button>
            <button class="btn sm ghost" data-action="v2-retry">刷新</button></div>
          ${d.__error ? v2ErrCard('定向消息', d) : ''}
          ${lines || v2Empty('暂无定向消息（仅收发双方可见）')}</div>
      </div>`;
  }
  function v2DmCandidatesHtml() {
    const list = state.dm.items && state.dm.candidates ? state.dm.candidates : (state.dm.candidates || []);
    if (!list.length) return v2Empty('点击「搜索收件人」，候选集来自本项目组指定成员 − 自己');
    return `<div class="svc-list">${list.map((p) => `<div class="svc-person"><div><b>${esc(p.name || '—')}</b> <span class="badge blue">${esc(p.roleLabel || v2Label(p.role))}</span></div>
      <button class="btn sm soft" data-action="v2-dm-pick" data-user="${esc(p.userId)}" data-name="${esc(p.name)}">选为收件人</button></div>`).join('')}</div>`;
  }
  async function v2PageService() {
    const pid = v2EnsureProject();
    let caps;
    try { caps = detectCaps(); } catch (_) { caps = {}; }
    return `<div class="notice">在线客服浮窗（EP-06~11 / EP-28~33）：<b>各角色能力完全一致，不按角色裁剪</b>。① 文字输入 ② 语音转文字输入（Web Speech API，lang='zh-CN'，不支持即手动输入降级）③ 照片上传（类型 / 大小校验）④ 文件下载（带 token）⑤ 项目组人员搜索（EP-16，必带 projectId）⑥ 召唤（EP-26）⑦ 闪烁 + 铃声通知（EP-24，5s 短轮询）。</div>
      <div class="notice warn">规则式应答（EP-28/29），<b>未调用大模型 · 非智能体</b>；界面与文档均不 pretend 为智能客服。</div>
      <div class="split">
        <div class="card"><div class="card-head"><h3>七项能力自检</h3><span class="hint">能力守卫 + try/catch + 降级</span></div>
          <div class="table-wrap"><table><thead><tr><th>能力</th><th>浏览器支持</th><th>降级策略</th></tr></thead><tbody>
            <tr><td>文字输入</td><td><span class="badge ok">始终可用</span></td><td>无</td></tr>
            <tr><td>语音转文字</td><td><span class="badge ${caps.speech ? 'ok' : 'warn'}">${caps.speech ? 'Web Speech API' : '不支持'}</span></td><td>手动文字输入，不阻断发送</td></tr>
            <tr><td>照片上传</td><td><span class="badge ${caps.fileReader ? 'ok' : 'warn'}">${caps.fileReader ? 'FileReader' : 'arrayBuffer'}</span></td><td>手动选文件 / 文字描述</td></tr>
            <tr><td>文件下载</td><td><span class="badge ok">fetch + Blob</span></td><td>带 Bearer token，越权 404</td></tr>
            <tr><td>人员搜索</td><td><span class="badge ok">EP-16</span></td><td>必带 projectId，候选集同组 − 自己</td></tr>
            <tr><td>召唤</td><td><span class="badge ok">EP-26</span></td><td>仅投递被召唤的指定成员</td></tr>
            <tr><td>闪烁 / 铃声</td><td><span class="badge ${caps.audio ? 'ok' : 'warn'}">${caps.audio ? '音频可用' : '静音降级'}</span></td><td>flash 视觉闪烁始终可用；ring 静音降级</td></tr>
          </tbody></table></div>
          <div class="toolbar"><button class="btn sm soft" data-action="v2-dock-toggle">打开客服浮窗</button>
            <button class="btn sm soft" data-action="v2-flash-test">测试闪烁</button>
            <button class="btn sm soft" data-action="v2-ring-test">测试铃声</button>
            <button class="btn sm soft" data-action="v2-poll-toggle">${state.polling ? '停止轮询' : '开启 5s 轮询'}</button></div>
          <p class="muted">当前项目组上下文：${esc(pid || '未选择')}。所有协作动作（发消息 / 搜索 / 召唤 / 上传 / 下载）均携带该 projectId。</p></div>
        <div class="card"><div class="card-head"><h3>规则库与常见问题</h3><span class="hint">EP-30 · 静态规则</span></div>
          ${V2_FAQ.map(([q, a]) => `<div class="v2-faq"><b>${esc(q)}</b><p class="muted">${esc(a)}</p></div>`).join('')}</div>
      </div>`;
  }
  // ==========================================================================
  // V2 · E2：9 类档案 / 业务流程 / 归档封存
  // ==========================================================================
  async function v2PageArchives() {
    const pid = v2EnsureProject();
    const visible = visibleArchiveTypes();
    const types = visible.map((t) => `<button class="btn sm ${state.archives.type === t ? '' : 'soft'}" data-action="v2-archive-type" data-type="${esc(t)}">${esc(v2ArchiveLabel(t))}</button>`).join('');
    const allNote = v2IsAdmin()
      ? '当前为管理员：9 类档案全部可见（含仅 ADMIN 的竣工验收单）。'
      : '越权类型不出现在菜单；竣工验收单（acceptance）仅管理员可见（D-03）。';
    const d = pid ? await v2Get('/api/archives?projectId=' + encodeURIComponent(pid) + '&size=20&page=' + state.archives.page + (state.archives.type ? '&type=' + encodeURIComponent(state.archives.type) : ''), { items: [], total: 0 }) : { items: [], total: 0, __error: '未选择项目组上下文（SCOPE_REQUIRED）' };
    state.archives.items = d.items || []; state.archives.total = d.total || 0;
    const rows = state.archives.items.map((a) => `<tr><td>${esc(v2ArchiveLabel(a.type))}</td><td>${esc(a.title || '—')}</td>
      <td>${esc(a.version || '—')}</td><td><span class="badge blue">${esc(a.status || '—')}</span></td>
      <td>${esc(fmtLocalDate(a.createdAt))}</td>
      <td><div class="ops"><button class="btn sm soft" data-action="v2-archive-detail" data-id="${esc(a.id)}">详情</button>
        ${(a.fileIds || []).length ? `<button class="btn sm ghost" data-action="v2-download" data-id="${esc(a.fileIds[0])}" data-name="${esc(a.title || 'archive')}">下载</button>` : ''}</div></td></tr>`).join('');
    return `<div class="notice">9 类档案统一管理（EP-34~41）：项目合同 / 材料合同 / 劳务协议 / 图纸 / 资料 / 预算 / 结算 / 维保 / 竣工验收单。当前角色可见 <b>${visible.length}</b> 类。${esc(allNote)} 前端隐藏只是体验层，服务端 shapeRecord + authorizeV2 为唯一安全边界。<b>N-01 两条可见性通道严格分开</b>：本页 archives 是静态档案库，仍按 81 格读矩阵；quotes / contracts / plans 是定向流程单据，按参与方判定。N-01 不放宽矩阵——SUPPLIER / CONTRACTOR 对 <code>budget</code> 档案仍为「无」，不可通过档案库读到工程预算；报价清单的 unitPrice 只在定向流程单据上下文可见，不是绕过档案库的旁路。</div>
      <div class="card"><div class="card-head"><h3>可见档案类型菜单</h3><span class="hint">来自登录 archiveTypes / ARCHIVE_MATRIX（81 格）</span></div>
        <div class="toolbar"><button class="btn sm ${state.archives.type ? 'soft' : ''}" data-action="v2-archive-type" data-type="">全部</button>${types}</div>
        <div class="toolbar"><label class="muted">项目组上下文：</label><select id="v2-archives-ctx" data-action="v2-ctx-change">${v2ProjectOptions()}</select>
          <span class="muted">当前：${esc(pid || '未选择')}</span></div>
        ${state.archives.detail ? `<div class="notice">${esc(state.archives.detail)}</div>` : ''}</div>
      <div class="card"><div class="card-head"><h3>档案列表</h3><span class="hint">共 ${state.archives.total} 条 · 越权读单条 404</span></div>
        ${d.__error ? v2ErrCard('档案列表', d) : ''}
        ${rows ? `<div class="table-wrap"><table><thead><tr><th>类型</th><th>标题</th><th>版本</th><th>状态</th><th>创建日期</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table></div>` : v2Empty('该项目组暂无可见档案')}
        <div class="toolbar"><button class="btn sm ghost" data-action="v2-retry">刷新</button></div></div>
      <div class="card"><div class="card-head"><h3>建档（写 ⊆ 读 · D-02 W1~W5）</h3></div>
        <form data-form="v2-archive-create" class="v2-inline-form">
          <div class="field"><label>项目组 projectId *</label><input name="projectId" required value="${esc(pid)}"></div>
          <div class="field"><label>档案类型 *</label><select name="type" required>${visible.map((t) => `<option value="${esc(t)}">${esc(v2ArchiveLabel(t))}</option>`).join('')}</select></div>
          <div class="field"><label>标题 *</label><input name="title" required></div>
          <div class="field"><label>版本</label><input name="version" value="v1"></div>
          <button class="btn sm" type="submit">建档</button></form>
        <p class="muted">仅列出当前角色可见类型；服务端仍按归口角色 + 本组指定成员 + projectId + 幂等键 + 审计 fail-closed 校验。</p></div>`;
  }

  function v2GateStatus(view) {
    const steps = (view && view.steps) || [];
    const done = {};
    steps.forEach((s) => { if (s && s.status && /DONE|COMPLETED|完成/.test(String(s.status))) done[s.stageKey] = true; });
    const order = Number(view && view.currentOrder) || 0;
    return {
      c1: !!done.WF_05_OWNER_PRICE_CONFIRMED || order >= 5,
      c2: !!done.WF_12_START_REPORT_READY || order >= 12,
      order: order,
    };
  }
  async function v2PageFlow() {
    const pid = v2EnsureProject();
    const stages = await v2Get('/api/flow/stages', { mainSteps: null, subStages: null, guards: null });
    const view = pid ? await v2Get('/api/flow/' + encodeURIComponent(pid), { steps: [], currentStage: '', currentOrder: 0, percent: 0, canAdvance: false, guardsPassed: false }) : { steps: [], __error: '未选择项目组上下文' };
    state.flow.view = view; state.flow.stages = stages; state.flow.projectId = pid;
    const mains = (stages.mainSteps && stages.mainSteps.length) ? stages.mainSteps : FLOW_MAIN;
    const subs = (stages.subStages && stages.subStages.length) ? stages.subStages : FLOW_SUB;
    const gate = v2GateStatus(view);
    const gs = (view && view.guardsPassed) || {};
    if (typeof gs === 'object') { if (gs.C1 === true) gate.c1 = true; if (gs.C2 === true) gate.c2 = true; }
    const cur = view.currentStage || '';
    const doneSet = {};
    ((view && view.steps) || []).forEach((s) => { if (s && /DONE|COMPLETED|完成/.test(String(s.status || ''))) doneSet[s.stageKey] = true; });
    const order = Number(view.currentOrder) || 0;
    const subHtml = subs.map((s, i) => {
      const key = s.key || s.stageKey;
      const isDone = !!doneSet[key] || (i + 1) < order || (order >= 12);
      const isActive = key === cur;
      const guardText = s.guard ? `<span class="v2-step-guard">门禁 ${esc(s.guard)}${s.guard.indexOf('C1') >= 0 && !gate.c1 ? ' · 未满足' : ''}${s.guard.indexOf('C2') >= 0 && !gate.c2 ? ' · 未满足' : ''}</span>` : '';
      return `<div class="v2-step ${isDone ? 'done' : ''} ${isActive ? 'active' : ''}"><div class="v2-step-n">${i + 1}</div>
        <div class="v2-step-b"><b>${esc(s.label || key)}</b><div class="muted">${esc(s.mainStep || s.main || '')} · ${esc(key)}</div>${guardText}</div></div>`;
    }).join('');
    const mainHtml = mains.map((m) => `<div class="v2-main-step"><span>${esc(m.key)}</span><b>${esc(m.label || '')}</b><div class="muted">${esc(m.actions || m.action || '')}</div></div>`).join('');
    const c1Reason = gate.c1 ? '' : (GUARD_TEXT.C1 + '（按钮已禁用）');
    const c2Reason = gate.c2 ? '' : (GUARD_TEXT.C2 + '（按钮已禁用）');
    const startDisabled = (!gate.c2 || !v2IsAdmin()) ? ' disabled' : '';
    const startReason = !gate.c2 ? c2Reason : (!v2IsAdmin() ? '仅管理员可推进项目状态 DRAFT→ACTIVE（A-07 / 既有契约）' : '');
    return `<div class="notice">业务流程（需求第 13 条 / D-04）：<b>10 主步 + 12 个可验收子状态</b>，顺序链不可跳步。组级主状态 <code>groups.groupStatus</code>（DRAFT→ACTIVE→COMPLETED→WARRANTY→CLOSED）由 <b>EP-86 仅 ADMIN</b> 推进，是封存计时唯一来源；v1 <code>projects.status</code> 只作用于 2 条演示项目，不作 30 组扫描 / 计时源（N-02）。12 子状态不替代组级主状态。<b>N-01</b>：报价清单为定向流程单据，指定参与方可见完整 unitPrice / 金额，前端不置 null、不套用 81 格读矩阵；完整清单只留在 quotes 定向上下文，documents 归档仅脱敏摘要。<b>两条通道分开</b>：quotes / contracts / plans 按定向参与方判定，archives 仍按 81 格；<b>SUPPLIER / CONTRACTOR 仍不可读 <code>budget</code> 档案</b>，N-01 不放宽矩阵。S-05 报价清单走 EP-46 定向通道（C7），不落 v1 留言板、不提供群发 / 抄送 / 全组广播入口。</div>
      <div class="card"><div class="card-head"><h3>10 主步（S-01 ~ S-10）</h3><span class="hint">EP-42 · 严格对齐纪要原文动作</span></div>
        <div class="v2-main-grid">${mainHtml}</div></div>
      <div class="card"><div class="card-head"><h3>12 子状态步骤条（WF_01 ~ WF_12）</h3><span class="hint">当前 ${esc(cur || '未开始')} · 进度 ${esc(view.percent || 0)}% · 第 ${order} 步</span></div>
        <div class="v2-progress"><div style="width:${Math.max(0, Math.min(100, Number(view.percent) || 0))}%"></div></div>
        <div class="v2-steps">${subHtml}</div>
        <div class="toolbar"><button class="btn sm" data-action="v2-flow-step"${view.canAdvance ? '' : ' disabled'}>推进下一子状态（EP-44）</button>
          <span class="muted">${view.canAdvance ? '门禁已满足，可推进' : '当前步骤归口角色或前置门禁未满足，服务端返回 409 FLOW_STAGE_NOT_READY'}</span></div>
        ${view.__error ? v2ErrCard('流程状态', view) : ''}</div>
      <div class="card"><div class="card-head"><h3>门禁状态</h3><span class="hint">C1 / C2 硬门禁</span></div>
        <div class="table-wrap"><table><thead><tr><th>门禁</th><th>状态</th><th>说明</th></tr></thead><tbody>
          <tr><td>C1 · 业主总价确认（WF_05）</td><td><span class="badge ${gate.c1 ? 'ok' : 'warn'}">${gate.c1 ? '已满足' : '未满足'}</span></td><td>${esc(gate.c1 ? '可发送工程量报价清单' : GUARD_TEXT.C1)}</td></tr>
          <tr><td>C2 · 开工报告（WF_12）</td><td><span class="badge ${gate.c2 ? 'ok' : 'warn'}">${gate.c2 ? '已满足' : '未满足'}</span></td><td>${esc(gate.c2 ? '可由管理员启动工程' : GUARD_TEXT.C2)}</td></tr>
        </tbody></table></div></div>
      <div class="split">
        <div class="card"><div class="card-head"><h3>流程操作台</h3><span class="hint">门禁未满足即禁用并给出原因</span></div>
          <div class="v2-flow-ops">
            <div class="v2-flow-op"><b>业主总价确认（WF_05）</b>
              <form data-form="v2-flow-owner-confirm" class="v2-inline-form">
                <div class="field"><label>项目组</label><input name="projectId" value="${esc(pid)}" required></div>
                <button class="btn sm" type="submit"${gate.c1 ? ' disabled' : ''}>确认总价</button></form>
              <div class="muted">${gate.c1 ? '业主总价已确认' : esc(GUARD_TEXT.C1)} · 仅业主 / 管理员可确认</div></div>
            <div class="v2-flow-op"><b>工程量报价清单定向发送（S-05 / EP-46）</b>
              <form data-form="v2-flow-quote" class="v2-inline-form">
                <div class="field"><label>项目组</label><input name="projectId" value="${esc(pid)}" required></div>
                <div class="field"><label>收件人 toUserIds *（逗号分隔，须为本组指定成员）</label><input name="toUserIds" required placeholder="mat001,con002 或 gacct-mat-001,gacct-con-002">
                  <div class="muted">服务端同时接受登录名（mat001）与内部 userId（gacct-mat-001），自动归一化；可从「人员搜索」结果复制。定向投递、不广播不抄送（C3/C7）。</div></div>
                <div class="field"><label>清单项（每行：名称,规格,单位,数量,单价）</label><textarea name="items" rows="3" placeholder="瓷砖,800x800,㎡,120,86"></textarea></div>
                <button class="btn sm" type="submit"${gate.c1 ? '' : ' disabled'}>定向发送报价清单</button></form>
              <div class="muted">${c1Reason || 'C1 已满足；收件人唯一、不广播不抄送（C3/C7）'}</div></div>
            <div class="v2-flow-op"><b>回复议价 / 报价确定 / 合同签署（S-06 / EP-47~49,52）</b>
              <form data-form="v2-flow-negotiate" class="v2-inline-form">
                <div class="field"><label>报价单 quoteId</label><input name="quoteId" required placeholder="quote-001"></div>
                <div class="field"><label>动作</label><select name="kind"><option value="reply">回复业主 / 议价</option><option value="negotiate">互相议价</option><option value="finalize">报价确定（业主）</option><option value="sign">合同协议签署</option></select></div>
                <div class="field"><label>内容 / 备注</label><textarea name="content" rows="2"></textarea></div>
                <button class="btn sm" type="submit">提交</button></form>
              <div class="muted">未签署不得进入 S-07 回传结算（C4）；定价后仍议价返回 QUOTE_SEALED。</div></div>
            <div class="v2-flow-op"><b>回传材料合同 / 劳务协议 / 工程结算（S-07 / EP-53）</b>
              <form data-form="v2-flow-return" class="v2-inline-form">
                <div class="field"><label>合同 / 结算编号</label><input name="contractId" required></div>
                <div class="field"><label>附件 fileIds（逗号分隔）</label><input name="fileIds" placeholder="att-018,att-019"></div>
                <button class="btn sm" type="submit">回传入库</button></form>
              <div class="muted">DESIGN / SUPERVISOR 对 settlement 为「无」，回传后仍不可见（C5）。</div></div>
            <div class="v2-flow-op"><b>施工计划表 / 施工方案 / 材料计划表 / 开工报告（S-08~S-10 / EP-55）</b>
              <form data-form="v2-flow-plan" class="v2-inline-form">
                <div class="field"><label>项目组</label><input name="projectId" value="${esc(pid)}" required></div>
                <div class="field"><label>类型</label><select name="kind">${V2_PLAN_KINDS.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></div>
                <div class="field"><label>标题</label><input name="title" required></div>
                <div class="field"><label>内容</label><textarea name="content" rows="2"></textarea></div>
                <button class="btn sm" type="submit">提交产出物</button></form>
              <div class="muted">由 CONTRACTOR 发起、SUPERVISOR / ADMIN 审核（D-06）；依赖已确认施工图与施工计划表（C6）。</div></div>
            <div class="v2-flow-op"><b>启动工程（S-10 / EP-57 · C2）</b>
              <button class="btn sm" data-action="v2-flow-start"${startDisabled}>形成开工报告并启动工程</button>
              <div class="muted">${esc(startReason || 'C2 已满足；ADMIN 可在同一请求内推进 DRAFT→ACTIVE，非 ADMIN 仅生成待推进申请（A-07）')}</div></div>
          </div></div>
        <div class="card"><div class="card-head"><h3>流程产出物</h3><span class="hint">EP-45 / EP-50 / EP-54</span></div>
          <div class="toolbar"><button class="btn sm soft" data-action="v2-flow-artifacts">刷新产出物</button></div>
          <div id="v2-flow-artifacts" class="muted">点击刷新查看报价清单 / 合同 / 计划表。</div></div>
      </div>`;
  }
  async function v2PageArchive() {
    const pid = v2EnsureProject();
    const backup = await v2Get('/api/archive/backup/status', { provider: 'local-sim', uploadedToCloud: false, configured: false, note: '未配置真实对象存储凭证，本期未真实上云' });
    const daily = pid ? await v2Get('/api/archive/daily?projectId=' + encodeURIComponent(pid) + '&size=20', { items: [], total: 0 }) : { items: [], total: 0 };
    const index = await v2Get('/api/archive/index?size=20', { items: [], total: 0 });
    state.daily.backup = backup; state.daily.items = daily.items || []; state.daily.sealIndex = index.items || [];
    const dailyRows = state.daily.items.map((x) => `<tr><td>${esc(x.date || '—')}</td><td>${esc(x.projectId || '—')}</td><td>${esc(x.textCount || 0)}</td><td>${esc(x.photoCount || 0)}</td><td>${esc(fmtLocalDT(x.createdAt))}</td></tr>`).join('');
    const sealRows = state.daily.sealIndex.map((x) => `<tr><td>${esc(x.projectCode || x.projectId || '—')}</td><td>${esc(fmtLocalDate(x.sealedAt))}</td><td>${esc(x.itemCount || 0)}</td><td>${esc(x.packageBytes || 0)}</td><td>${esc((x.types || []).map(v2ArchiveLabel).join('、') || '—')}</td></tr>`).join('');
    return `<div class="notice warn">云端备份状态（EP-63）：<b>本地模拟 · 未实际上云</b>。本期仅本地归档目录真实落盘 + 可插拔备份适配层（本地模拟实现 + 配置位），返回体强制 uploadedToCloud:false，不得虚构已上云。</div>
      <div class="split">
        <div class="card"><div class="card-head"><h3>备份适配器状态</h3><span class="hint">provider: local-sim</span></div>
          <div class="table-wrap"><table><tbody>
            <tr><td>provider</td><td>${esc(backup.provider || 'local-sim')}</td></tr>
            <tr><td>configured</td><td>${backup.configured ? 'true' : 'false'}</td></tr>
            <tr><td>uploadedToCloud</td><td><b>${backup.uploadedToCloud ? 'true' : 'false'}</b></td></tr>
            <tr><td>lastBackupAt</td><td>${esc(backup.lastBackupAt || '—')}</td></tr>
            <tr><td>pendingCount</td><td>${esc(backup.pendingCount || 0)}</td></tr>
            <tr><td>说明</td><td>${esc(backup.note || '未配置真实对象存储凭证，本期未真实上云')}</td></tr>
          </tbody></table></div>
          <div class="toolbar"><button class="btn sm soft" data-action="v2-backup-status">刷新状态</button>
            <button class="btn sm ghost" data-action="v2-backup-jobs">备份作业（EP-66）</button></div>
          <div id="v2-backup-result" class="muted"></div></div>
        <div class="card"><div class="card-head"><h3>每日文字 / 照片归档（EP-58 / EP-59）</h3><span class="hint">按 projectId + 日期分类</span></div>
          <form data-form="v2-daily-add" class="v2-inline-form">
            <div class="field"><label>项目组 *</label><input name="projectId" required value="${esc(pid)}"></div>
            <div class="field"><label>日期 YYYY-MM-DD *</label><input name="date" required value="${esc(todayLocalDate())}"></div>
            <div class="field"><label>文字记录（每行一条）</label><textarea name="texts" rows="3" placeholder="水电点位复核完成"></textarea></div>
            <div class="field"><label>照片 fileIds（逗号分隔）</label><input name="photoFileIds" placeholder="att-018"></div>
            <button class="btn sm" type="submit">按项目归档</button></form>
          <p class="muted">有产生即有归档；服务端在消息 / 客服 / 上传写入路径统一收口 recordDaily，按 projectId + date 幂等追加并触发 BackupAdapter.put()。</p>
          ${daily.__error ? v2ErrCard('归档补录', daily) : ''}</div>
      </div>
      <div class="card"><div class="card-head"><h3>当日归档索引</h3><span class="hint">共 ${daily.total || 0} 条</span></div>
        ${dailyRows ? `<div class="table-wrap"><table><thead><tr><th>日期</th><th>项目组</th><th>文字数</th><th>照片数</th><th>创建时间</th></tr></thead><tbody>${dailyRows}</tbody></table></div>` : v2Empty('暂无归档记录')}</div>
      <div class="card"><div class="card-head"><h3>竣工三个月封存（EP-60~62 / EP-64）</h3><span class="hint">append-only · 不可逆清空</span></div>
        <p class="muted">计时起点 = 组级 <code>groups.completedAt</code>（管理员经 <b>EP-86</b> 把该组 groupStatus 推进到 COMPLETED 时写入），<b>每组独立</b>、不读 <code>projects.status</code>、不因 legacyProjectId 复用而串组（N-02 / Q-17）。扫描主体是 30 个 v2 groups，不是 L0 冻结的 2 条 projects。满三个月后管理员<b>二次确认</b>触发：生成 append-only 封存包 → 写审计（失败即 422 且不清空）→ 按 projectId 隔离清空该组 v2 集合（<b>不触碰 L0 冻结集合与其它 29 组</b>）→ 写封存索引。封存包不可通过普通业务端点读取（404 / 410 SEALED）。EP-60 dry-run 返回 eligible / reason / groupStatus / projectStatus / completedAt / eligibleAt / wouldClear / estimatedBytes / notice。</p>
        ${v2IsAdmin() ? `<div class="toolbar"><button class="btn sm soft" data-action="v2-seal-preview">封存预览（dry-run）</button>
          <button class="btn sm soft" data-action="v2-seal-scan">扫描可封存项目</button></div>
          <form data-form="v2-seal-run" class="v2-inline-form">
            <div class="field"><label>项目组编号 *</label><input name="projectId" required value="${esc(pid)}" placeholder="PG-002"></div>
            <div class="field"><label>二次确认文本（输入 SEAL）*</label><input name="confirm" required placeholder="SEAL"></div>
            <button class="btn sm danger" type="submit">执行封存（不可撤销）</button></form>
          <div id="v2-seal-result" class="muted">${state.daily.sealPreview ? esc(state.daily.sealPreview) : ''}</div>` : '<div class="notice">封存触发与扫描仅管理员可用；普通角色仅可查看本组封存摘要索引（不含内容）。</div>'}
        <div id="v2-seal-index" class="muted"></div></div>
      <div class="card"><div class="card-head"><h3>封存索引（EP-62）</h3><button class="btn sm soft" data-action="v2-seal-index">刷新索引</button></div>
        ${sealRows ? `<div class="table-wrap"><table><thead><tr><th>项目组</th><th>封存日期</th><th>条目数</th><th>包大小(B)</th><th>包含类型</th></tr></thead><tbody>${sealRows}</tbody></table></div>` : v2Empty('暂无封存记录')}</div>`;
  }
  // ==========================================================================
  // V2 · F1：交互分发（独立监听器，不改动既有 handleClick / handleSubmit）
  // ==========================================================================
  Object.assign(state.dm, { candidates: [] });
  Object.assign(state.flow, { toUserIds: [], candidates: [] });
  function v2Attr(el, name) {
    try { return el && typeof el.getAttribute === 'function' ? el.getAttribute(name) : null; } catch (_) { return null; }
  }
  function v2SetHtml(id, html) {
    try {
      if (typeof document === 'undefined') return;
      const el = document.getElementById(id);
      if (el && typeof el.innerHTML !== 'undefined') el.innerHTML = html;
    } catch (_) { /* 降级：不抛 */ }
  }
  function v2SetText(id, text) {
    try {
      if (typeof document === 'undefined') return;
      const el = document.getElementById(id);
      if (el && typeof el.value !== 'undefined') el.value = text;
      v2SetHtml(id, esc(text));
    } catch (_) { /* ignore */ }
  }
  function v2SplitIds(s) {
    return String(s || '').split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean);
  }
  function v2ModalTable(title, rows, cols) {
    if (!rows || !rows.length) { openModal(title, v2Empty('暂无数据')); return; }
    const keys = cols || Object.keys(rows[0]);
    openModal(title, `<div class="table-wrap"><table><thead><tr>${keys.map((k) => `<th>${esc(k)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${keys.map((k) => `<td>${esc(r[k] === null || r[k] === undefined ? '—' : (typeof r[k] === 'object' ? JSON.stringify(r[k]) : r[k]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
  }
  // 审核 / 指派可见项目：把「通过时静默指派全部项目」改成显式勾选，避免一次性放开全部项目访问权。
  async function v2OpenReview(id, username, currentCsv, mode) {
    if (!id) { toast('缺少账号编号，请刷新后重试', true); return; }
    const d = await v2Get('/api/projects?size=200', { items: [], total: 0 });
    if (d.__error) { toast(d.__error, true); return; }
    const projects = d.items || [];
    if (!projects.length) { toast('当前没有可指派项目，请先在「项目资料」新增项目', true); return; }
    const cur = String(currentCsv || '').split(',').map((s) => s.trim()).filter(Boolean);
    const all = cur.length === 0; // 首次审核默认全选，保持与旧行为一致的默认范围
    const boxes = projects.map((p) => `<label class="v2-check"><input type="checkbox" name="projectIds" value="${esc(p.id)}"${all || cur.indexOf(p.id) >= 0 ? ' checked' : ''}>
      <span>${esc(p.code || p.id)} · ${esc(p.name || '—')}</span></label>`).join('');
    openModal((mode === 'assign' ? '指派可见项目 · ' : '审核通过并指派项目 · ') + (username || id),
      `<div class="notice">账号通过后仅能看到<b>勾选的项目</b>及其业务数据；取消勾选即回收该项目访问权。一个项目都不勾的账号登录后列表为空。</div>
       <form data-form="v2-review-submit" data-id="${esc(id)}" data-status="APPROVED">
         <div class="v2-check-list">${boxes}</div>
         <p class="muted">服务端仅在审核端点接受项目指派；确认后以勾选项整表覆盖该账号的可见项目。</p>
       </form>`,
      `<button class="btn ghost" data-action="modal-close">取消</button><button class="btn" data-action="submit-form">确认并保存</button>`);
  }
  async function v2LoadCode() {
    const d = await v2Get('/api/portal/company-code', {});
    if (d.__error) {
      v2SetHtml('v2-code-hint', '端点暂不可用，已展示内置默认公司 Code（只读，可复制）：' + esc(V2_COMPANY_CODE));
      toast('已降级展示内置公司 Code（只读）'); return;
    }
    state.portal.company = d;
    v2SetHtml('v2-company-code', esc(d.companyCode || V2_COMPANY_CODE));
    v2SetHtml('v2-code-hint', esc(d.note || (d.hint || '只读展示，可复制')) + ' · ' + esc(d.displayName || ''));
    toast('公司 Code 已读取');
  }
  async function v2LoadRoles() {
    const d = await v2Get('/api/portal/roles', { items: [], total: 0 });
    if (d.__error) { v2SetHtml('v2-roles-hint', '端点暂不可用，已展示前端内置角色入口元数据（EP-05）。'); return; }
    state.portal.roles = d;
    const rows = (d.items || []).map((r) => `<tr><td>${esc(r.key)}</td><td>${esc(r.label)}</td><td>${esc(r.entryRoute)}</td><td>${r.registerAllowed ? '是' : '否'}</td></tr>`).join('');
    v2SetHtml('v2-roles-hint', `<div class="table-wrap"><table><thead><tr><th>key</th><th>角色</th><th>entryRoute</th><th>registerAllowed</th></tr></thead><tbody>${rows}</tbody></table></div><div class="muted">共 ${esc(d.total || 6)} 个角色入口。</div>`);
  }
  async function v2GroupDetail(id) {
    const d = await v2Get('/api/groups/' + encodeURIComponent(id), { item: null });
    if (d.__error || !d.item) { v2SetHtml('v2-group-detail', esc(d.__error || '组详情不可用')); return; }
    const m = await v2Get('/api/groups/' + encodeURIComponent(id) + '/members?size=50', { items: [] });
    const g = d.item;
    const members = (m.items || []).map((x) => `<tr><td>${esc(x.name || '—')}</td><td>${esc(x.roleLabel || v2Label(x.role))}</td><td>${esc(x.groupRole || '—')}</td><td>${esc(x.phone || '—')}</td></tr>`).join('');
    v2SetHtml('v2-group-detail', `<div class="notice">${esc(g.code || '')} · ${esc(g.name || '')} · ${esc(g.statusLabel || g.groupStatus || '')} · ${esc(g.region || '')} · groupStatus: <b>${esc(g.groupStatus || g.status || '—')}</b> · 封存计时起点: ${esc(g.completedAt ? fmtLocalDate(g.completedAt) : '—')} · 成员 ${esc(g.memberCount !== undefined ? g.memberCount : (m.total || 0))} 人（EP-14/15 本组指定成员明细，含可用于 toUserId 的 userId）</div>
      ${members ? `<div class="table-wrap"><table><thead><tr><th>姓名</th><th>角色</th><th>组内职责</th><th>联系电话（打码）</th></tr></thead><tbody>${members}</tbody></table></div>` : v2Empty('成员明细暂不可用')}`);
  }
  async function v2DmPeopleSearch(targetId, actionPrefix) {
    const pid = v2EnsureProject();
    if (!pid) { toast('请先选择项目组上下文', true); return; }
    let q = '';
    try { const el = (typeof document !== 'undefined') ? document.getElementById('v2-dm-q') : null; q = el && el.value ? String(el.value) : ''; } catch (_) { /* ignore */ }
    const d = await v2Get('/api/people/search?projectId=' + encodeURIComponent(pid) + '&q=' + encodeURIComponent(q) + '&size=20', { items: [], total: 0 });
    if (d.__error) { toast(d.__error, true); return; }
    state.dm.candidates = d.items || [];
    state.dm.q = q;
    const html = state.dm.candidates.length ? `<div class="svc-list">${state.dm.candidates.map((p) => `<div class="svc-person"><div><b>${esc(p.name || '—')}</b> <span class="badge blue">${esc(p.roleLabel || v2Label(p.role))}</span></div>
      <button class="btn sm soft" data-action="${actionPrefix}" data-user="${esc(p.userId)}" data-name="${esc(p.name)}">选为收件人</button></div>`).join('')}</div>` : v2Empty('本项目组无匹配的指定成员（候选集 = 指定成员 − 自己）');
    v2SetHtml(targetId, html);
  }
  async function v2FlowArtifacts() {
    const pid = v2EnsureProject();
    const [q, c, p] = await Promise.all([
      v2Get('/api/flow/quotes?projectId=' + encodeURIComponent(pid) + '&size=20', { items: [] }),
      v2Get('/api/flow/contracts?projectId=' + encodeURIComponent(pid) + '&size=20', { items: [] }),
      v2Get('/api/flow/plans?projectId=' + encodeURIComponent(pid) + '&size=20', { items: [] }),
    ]);
    // N-01：quotes 是定向流程单据，不受 81 格读矩阵裁剪。
    // 指定收发双方 / 本组 OWNER / ADMIN 可见完整 unitPrice 与 totalAmount；
    // 前端「不得自行置 null」——仅在字段确实缺失时显示 —，绝不主动裁剪金额。
    const quoteRows = (q.items || []).slice(0, 8).map((x) => {
      const items = x.items || [];
      const detail = items.length
        ? items.map((it) => `${esc(it.name || '—')} ×${esc(it.qty === undefined || it.qty === null ? '—' : it.qty)} @ ${it.unitPrice === undefined || it.unitPrice === null ? '—' : esc(it.unitPrice)}`).join('；')
        : '（服务端未下发明细）';
      const total = (x.totalAmount === undefined || x.totalAmount === null) ? '—' : esc(x.totalAmount);
      return `<tr><td>${esc(x.id || '—')}</td><td>${esc(x.status || '—')}</td><td>合计 ${total}</td><td>${detail}</td></tr>`;
    }).join('');
    const quotePart = `<div class="v2-flow-op"><b>报价清单（EP-45 / N-01 定向流程单据）</b>
      ${quoteRows ? `<div class="table-wrap"><table><thead><tr><th>单号</th><th>状态</th><th>总价</th><th>明细（名称 × 数量 @ 单价，前端不置 null）</th></tr></thead><tbody>${quoteRows}</tbody></table></div>` : v2Empty(q.__error || '暂无报价单（非参与方整单不可见）')}
      <div class="muted">N-01：unitPrice / totalAmount 不受 budget 读矩阵裁剪，仅指定收发双方 + 本组 OWNER + ADMIN 可见；非参与方、同组其他成员、跨组成员整单不可见。documents 归档只允许脱敏摘要，不含金额与收件人明细。</div></div>`;
    const part = (t, d) => `<div class="v2-flow-op"><b>${esc(t)}</b>${(d.items || []).length ? `<div class="table-wrap"><table><tbody>${(d.items || []).slice(0, 8).map((x) => `<tr><td>${esc(x.id || '—')}</td><td>${esc(x.title || x.kind || x.status || '—')}</td><td>${esc(x.status || '—')}</td></tr>`).join('')}</tbody></table></div>` : v2Empty(d.__error || '暂无记录')}</div>`;
    v2SetHtml('v2-flow-artifacts', quotePart + part('合同 / 结算（EP-50）', c) + part('计划与报告（EP-54）', p));
  }
  async function v2Click(ev) {
    let el = null, action = '';
    try { el = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('[data-action]') : null; } catch (_) { /* ignore */ }
    if (!el) return;
    try { action = v2Attr(el, 'data-action') || ''; } catch (_) { return; }
    if (action.indexOf('v2-') !== 0) return;
    try { if (ev && typeof ev.preventDefault === 'function') ev.preventDefault(); } catch (_) { /* ignore */ }
    const id = v2Attr(el, 'data-id'), user = v2Attr(el, 'data-user'), name = v2Attr(el, 'data-name');
    switch (action) {
      case 'v2-retry': render(); break;
      case 'v2-scroll': {
        const target = v2Attr(el, 'data-target');
        try {
          if (target && typeof document !== 'undefined' && typeof document.getElementById === 'function') {
            const node = document.getElementById(target);
            if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        } catch (_) { /* 降级：不滚动 */ }
        break;
      }
      case 'v2-review-open': await v2OpenReview(id, name, v2Attr(el, 'data-projects') || '', v2Attr(el, 'data-mode') || ''); break;
      case 'v2-copy-code': {
        const code = (state.portal.company && state.portal.company.companyCode) || V2_COMPANY_CODE;
        v2CopyText(code, '公司 Code 已复制（只读标识）'); break;
      }
      case 'v2-load-code': await v2LoadCode(); break;
      case 'v2-load-roles': await v2LoadRoles(); break;
      case 'v2-dock-toggle': v2ToggleDock(); break;
      case 'v2-drawer-toggle': v2ToggleDrawer(); break;
      case 'v2-voice': v2StartVoice(); break;
      case 'v2-photo': await v2UploadPhoto(); break;
      case 'v2-load-chat': await v2SvcLoadChat(); break;
      case 'v2-svc-people': await v2SvcPeople(); break;
      case 'v2-summon': await v2SvcSummon(user, name); break;
      case 'v2-dm-from-person':
        state.dm.toUserId = user || ''; state.dm.toName = name || '';
        if (typeof location !== 'undefined') location.hash = '#/app/dm';
        render(); break;
      case 'v2-download': await v2DownloadFile(id, name); break;
      case 'v2-files-refresh': await v2SvcFilesRefresh(); break;
      case 'v2-poll-toggle':
        if (state.polling) { v2StopPolling(); toast('通知轮询已停止'); } else { v2StartPolling(); toast('通知轮询已开启（5s）'); }
        renderDock(); break;
      case 'v2-ack': await v2AckNotifications(); break;
      case 'v2-flash-test': v2DoFlash(); toast('闪烁已触发（视觉降级仍可用）'); break;
      case 'v2-ring-test': v2DoRing(); break;
      case 'v2-group-page': state.groups.page = Math.max(1, Number(v2Attr(el, 'data-page')) || 1); render(); break;
      case 'v2-group-search': {
        let q = ''; try { const i = document.getElementById('v2-groups-q'); q = i && i.value ? String(i.value) : ''; } catch (_) { /* ignore */ }
        state.groups.q = q; state.groups.page = 1; render(); break;
      }
      case 'v2-group-detail': await v2GroupDetail(id); break;
      case 'v2-set-project': state.projectId = id || ''; toast('已切换项目组上下文：' + state.projectId); render(); break;
      case 'v2-group-transition': {
        const code = v2Attr(el, 'data-code') || id;
        openModal('组级状态推进 · EP-86（仅 ADMIN）', `<div class="notice">组级主状态 <code>groups.groupStatus</code> 由 EP-86 推进，复用 v1 PROJECT_TRANSITIONS 校验表；推进到 <b>COMPLETED</b> 时写入 <code>groups.completedAt</code>，作为该组「竣工三个月封存」唯一计时起点。每组独立，不读 <code>projects.status</code>，不触碰 L0 冻结集合（N-02 / Q-17）。</div>
          <form data-form="v2-group-transition" class="v2-inline-form">
            <div class="field"><label>项目组</label><input name="projectId" readonly value="${esc(code || '')}"></div>
            <div class="field"><label>目标状态 to *</label><select name="to" required>
              <option value="ACTIVE">ACTIVE</option><option value="COMPLETED">COMPLETED（写 completedAt）</option>
              <option value="WARRANTY">WARRANTY</option><option value="CLOSED">CLOSED</option><option value="DRAFT">DRAFT</option>
            </select></div>
            <button class="btn sm" type="submit">推进组状态</button></form>
          <p class="muted">非法迁移返回 409 INVALID_TRANSITION；非管理员返回 403 ADMIN_ONLY；写操作自动带 Idempotency-Key。</p>`);
        break;
      }
      case 'v2-groups-stats': {
        const d = await v2Get('/api/groups/stats', {});
        state.groups.stats = d;
        v2SetHtml('v2-groups-stats', d.__error ? esc(d.__error) : esc(JSON.stringify(d))); break;
      }
      case 'v2-people-search': {
        let q = ''; try { const i = document.getElementById('v2-people-q'); q = i && i.value ? String(i.value) : ''; } catch (_) { /* ignore */ }
        state.dm.q = q; render(); break;
      }
      case 'v2-dm-box': state.dm.box = v2Attr(el, 'data-box') === 'sent' ? 'sent' : 'inbox'; state.dm.page = 1; render(); break;
      case 'v2-dm-people': await v2DmPeopleSearch('v2-dm-candidates', 'v2-dm-pick'); break;
      case 'v2-dm-pick': state.dm.toUserId = user || ''; state.dm.toName = name || ''; toast('已选择收件人（仅对方可见）'); render(); break;
      case 'v2-archive-type': state.archives.type = v2Attr(el, 'data-type') || ''; state.archives.page = 1; render(); break;
      case 'v2-archive-detail': {
        const d = await v2Get('/api/archives/' + encodeURIComponent(id || ''), { item: null });
        if (d.__error || !d.item) { toast(d.__error || '档案详情不可用', true); break; }
        const a = d.item;
        const files = (a.fileIds || []).map((f) => `<button class="btn sm soft" data-action="v2-download" data-id="${esc(f)}" data-name="${esc(a.title || 'archive')}">下载 ${esc(f)}</button>`).join(' ');
        openModal('档案详情 · ' + esc(v2ArchiveLabel(a.type)), `<div class="notice">越权读单条返回 404（不泄露存在性）；附件下载继承 81 格读矩阵（能下载 ⊆ 能查看）。</div>
          <div class="table-wrap"><table><tbody><tr><td>类型</td><td>${esc(v2ArchiveLabel(a.type))}</td></tr><tr><td>标题</td><td>${esc(a.title || '—')}</td></tr>
          <tr><td>版本</td><td>${esc(a.version || '—')}</td></tr><tr><td>状态</td><td>${esc(a.status || '—')}</td></tr><tr><td>项目组</td><td>${esc(a.projectId || '—')}</td></tr></tbody></table></div>
          <div class="toolbar" style="margin-top:12px">${files || '<span class="muted">暂无附件</span>'}</div>`);
        break;
      }
      case 'v2-flow-step': {
        const pid = v2EnsureProject();
        const r = await v2Post('/api/flow/' + encodeURIComponent(pid) + '/step', { action: 'ADVANCE', note: '前端推进' });
        if (!r.ok) { toast(r.error || '门禁未满足，状态未迁移', true); break; }
        toast('子状态已推进（门禁校验通过）'); render(); break;
      }
      case 'v2-flow-start': {
        const r = await v2Post('/api/flow/start', { projectId: v2EnsureProject(), confirm: 'START' });
        if (!r.ok) { toast(r.error || 'C2 未满足，启动被拒绝', true); break; }
        const d = r.data || {};
        toast(d.notice || (d.transitionPending ? '开工报告已生成，等待管理员推进状态' : '工程已启动')); render(); break;
      }
      case 'v2-flow-artifacts': await v2FlowArtifacts(); break;
      case 'v2-backup-status': {
        const d = await v2Get('/api/archive/backup/status', {});
        v2SetHtml('v2-backup-result', d.__error ? esc(d.__error) : ('provider=' + esc(d.provider || 'local-sim') + ' · uploadedToCloud=' + (d.uploadedToCloud ? 'true' : 'false') + ' · <b>本地模拟 · 未实际上云</b>'));
        v2SetHtml('v2-admin-backup-result', d.__error ? esc(d.__error) : '备份状态已读取：本地模拟 · 未实际上云'); break;
      }
      case 'v2-backup-jobs': {
        const d = await v2Get('/api/admin/backup/jobs?size=20', { items: [] });
        v2ModalTable('备份作业（EP-66）', d.items || [], ['id', 'at', 'provider', 'key', 'ok', 'trigger']); break;
      }
      case 'v2-seal-scan': {
        const r = await v2Post('/api/admin/archive/scan', { dryRun: true });
        if (!r.ok) { toast(r.error, true); break; }
        const d = r.data || {};
        v2ModalTable('可封存项目扫描（dry-run）', (d.candidates || []).map((p) => ({ projectId: p })), ['projectId']); break;
      }
      case 'v2-seal-preview': {
        const r = await v2Post('/api/archive/seal/preview', { projectId: v2EnsureProject() });
        if (!r.ok) { toast(r.error, true); break; }
        const d = r.data || {};
        // 对齐 EP-60 实测字段：eligible/reason/groupStatus/projectStatus/completedAt/eligibleAt/
        // wouldClear/estimatedBytes/notice。L0 冻结集合无论端点是否下发 untouchedL0Keys 均不受清空影响。
        const clearKeys = Object.keys(d.wouldClear || {});
        state.daily.sealPreview = 'eligible=' + (d.eligible ? 'true' : 'false') + ' · ' + (d.reason || '')
          + ' · groupStatus=' + (d.groupStatus || d.status || '—') + ' · projectStatus(v1 兼容)=' + (d.projectStatus || '—')
          + ' · completedAt(groups)=' + (d.completedAt || '未竣工') + ' · eligibleAt=' + (d.eligibleAt || '—')
          + ' · wouldClear 清空范围=' + (clearKeys.length ? (clearKeys.length + ' 类 v2 集合，按 projectId 隔离') : '无')
          + ' · L0 冻结集合不动 · estimatedBytes=' + (d.estimatedBytes === undefined ? '—' : d.estimatedBytes)
          + ' · dry-run 不执行任何写操作（EP-60 / N-02）'
          + (d.notice ? ' · ' + d.notice : '');
        v2SetHtml('v2-seal-result', esc(state.daily.sealPreview)); break;
      }
      case 'v2-seal-index': {
        const d = await v2Get('/api/archive/index?size=20', { items: [] });
        v2ModalTable('封存索引（EP-62）', d.items || [], ['projectCode', 'sealedAt', 'itemCount', 'packageBytes']); break;
      }
      case 'v2-admin-accounts': {
        const d = await v2Get('/api/admin/accounts?size=100', { items: [] });
        v2ModalTable('107 账号池（EP-65）', d.items || [], ['code', 'username', 'name', 'role', 'source', 'status']); break;
      }
      case 'v2-admin-groups': {
        const d = await v2Get('/api/groups/stats', {});
        v2SetHtml('v2-admin-accounts-result', d.__error ? esc(d.__error) : esc(JSON.stringify(d))); break;
      }
      default: break;
    }
  }
  // ==========================================================================
  // V2 · F2：表单分发 / 上下文切换 / 事件注册 / 首屏启动（全部能力守卫）
  // ==========================================================================
  async function v2Submit(ev) {
    let form = null, kind = '';
    try { form = ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('form[data-form]') : null; } catch (_) { return; }
    if (!form) return;
    kind = v2Attr(form, 'data-form') || '';
    if (kind.indexOf('v2-') !== 0) {
      // 既有表单（login / register / resource ...）交由原 handleSubmit 处理；
      // 登录成功后补充 v2 上下文水合与浮窗刷新
      if (kind === 'login' && typeof setTimeout !== 'undefined') {
        setTimeout(() => { try { v2Hydrate(); renderDock(); v2StartPolling(); } catch (_) { /* ignore */ } }, 260);
      }
      return;
    }
    try { if (ev && typeof ev.preventDefault === 'function') ev.preventDefault(); } catch (_) { /* ignore */ }
    const val = (k) => v2FormVal(form, k);
    switch (kind) {
      case 'v2-chat': await v2SvcSendChat(val('content')); break;
      case 'v2-group-transition': {
        const pid = val('projectId'), to = val('to');
        if (!pid || !to) { toast('项目组与目标状态必填', true); break; }
        const r = await v2Post('/api/admin/groups/' + encodeURIComponent(pid) + '/transition', { to: to });
        if (!r.ok) { toast(r.error, true); break; }
        try { closeModal(); } catch (_) { /* ignore */ }
        const it = (r.data && r.data.item) || {};
        toast('组状态已推进：' + (it.groupStatus || it.status || to)
          + (it.completedAt ? ' · 封存计时起点 ' + fmtLocalDate(it.completedAt) : ''));
        render(); break;
      }
      case 'v2-portal-search': {
        const q = val('q'), cc = val('companyCode');
        if (q.length < 2) { toast('检索词 q 至少 2 个字符（INVALID_QUERY）', true); break; }
        if (!cc) { toast('公司 Code 为必填（INVALID_COMPANY_CODE）', true); break; }
        const d = await v2Get('/api/portal/projects/search?q=' + encodeURIComponent(q) + '&companyCode=' + encodeURIComponent(cc) + '&size=10', { items: [], total: 0 });
        if (d.__error) { v2SetHtml('v2-portal-search-result', '<div class="notice warn">' + esc(d.__error) + '（仅展示脱敏摘要，明细请登录）</div>'); break; }
        state.portal.search = d;
        const rows = (d.items || []).map((x) => `<tr><td>${esc(x.groupCode || '—')}</td><td>${esc(x.name || '—')}</td><td>${esc(x.statusLabel || '—')}</td><td>${esc(x.region || '—')}</td></tr>`).join('');
        v2SetHtml('v2-portal-search-result', `<div class="notice">${esc(d.notice || '仅返回脱敏摘要，明细请登录')} · 共 ${esc(d.total || 0)} 条${d.truncated ? '（结果已截断）' : ''}</div>
          ${rows ? `<div class="table-wrap"><table><thead><tr><th>项目编号</th><th>项目名称</th><th>状态</th><th>区域</th></tr></thead><tbody>${rows}</tbody></table></div>` : v2Empty('无匹配项目（空 q 不会枚举 30 组）')}
          <div class="toolbar"><a class="btn sm" href="#/login">前往登录查看明细</a></div>`);
        break;
      }
      case 'v2-portal-verify': {
        const cc = val('companyCode'), gc = val('groupCode'), st = val('shareToken');
        if (!cc || !gc) { toast('公司 Code 与项目组编号为双因子必填（MISSING_FIELD）', true); break; }
        const body = { companyCode: cc, groupCode: gc };
        if (st) body.shareToken = st;
        const r = await v2Post('/api/portal/verify', body);
        if (!r.ok) { v2SetHtml('v2-portal-verify-result', '<div class="notice warn">核验未通过：' + esc(r.error) + '（不发放会话、不下发业务资料）</div>'); break; }
        const d = r.data || {};
        state.portal.verify = d;
        const g = d.group || {};
        v2SetHtml('v2-portal-verify-result', `<div class="notice warn"><b>只读核验通过，但不替代登录</b>：不发放会话、不返回成员明细 / 联系方式 / 金额 / 档案，票据仅可用于脱敏摘要白名单。</div>
          <div class="table-wrap"><table><tbody>
            <tr><td>核验结果</td><td>${d.verified ? '通过' : '未通过'}</td></tr>
            <tr><td>项目组编号</td><td>${esc(g.code || '—')}</td></tr>
            <tr><td>项目组名称</td><td>${esc(g.name || '—')}</td></tr>
            <tr><td>状态</td><td>${esc(g.statusLabel || '—')}</td></tr>
            <tr><td>成员数</td><td>${esc(g.memberCount === undefined ? '—' : g.memberCount)}</td></tr>
            <tr><td>区域</td><td>${esc(g.region || '—')}</td></tr>
            <tr><td>票据时效</td><td>${esc(String(d.expiresAt || '').slice(0, 19).replace('T', ' '))} UTC（默认 300s）</td></tr>
            <tr><td>scope</td><td>${esc((d.scope || []).join(', ') || 'PORTAL_GROUP_READONLY')}</td></tr>
          </tbody></table></div>
          <p class="muted">${esc(d.notice || '只读核验通过：本票据不替代登录，不下发任何业务资料')}</p>
          <div class="toolbar"><a class="btn sm" href="#/login">前往登录（本页不 pretend 成登录）</a></div>`);
        break;
      }
      case 'v2-review-submit': {
        const uid = v2Attr(form, 'data-id');
        const status = v2Attr(form, 'data-status') || 'APPROVED';
        let ids = [];
        try { if (typeof FormData !== 'undefined') ids = new FormData(form).getAll('projectIds').map((x) => String(x)); } catch (_) { ids = []; }
        if (!uid) { toast('缺少账号编号，请刷新后重试', true); break; }
        if (!ids.length) { toast('请至少勾选一个项目，否则该账号登录后看不到任何项目数据', true); break; }
        const r = await v2Post('/api/admin/users/' + encodeURIComponent(uid) + '/review', { status: status, projectIds: ids });
        if (!r.ok) { toast(r.error, true); break; }
        try { closeModal(); } catch (_) { /* ignore */ }
        toast('审核已通过 · 指派 ' + ids.length + ' 个可见项目');
        render(); break;
      }
      case 'v2-dm-send': {        const to = val('toUserId'), pid = val('projectId'), content = val('content');
        if (!to || !pid || !content) { toast('收件人 / 项目组 / 内容均为必填（TOUSER_REQUIRED / MISSING_FIELD）', true); break; }
        const allowed = (state.dm.candidates || []).some((p) => p.userId === to);
        if (!allowed && state.dm.toUserId !== to) { toast('收件人只能从「同组人员搜索」结果中选择', true); break; }
        const r = await v2Post('/api/dm/messages', { toUserId: to, projectId: pid, content: content });
        if (!r.ok) { toast(r.error, true); break; }
        toast('已发送 · 仅对方可见（无群发 / 抄送入口）');
        state.dm.toUserId = ''; state.dm.toName = ''; render(); break;
      }
      case 'v2-archive-create': {
        const body = { projectId: val('projectId'), type: val('type'), title: val('title'), version: val('version') || 'v1' };
        if (!body.projectId || !body.type || !body.title) { toast('项目组 / 类型 / 标题为必填', true); break; }
        const r = await v2Post('/api/archives', body);
        if (!r.ok) { toast(r.error, true); break; }
        toast('档案已建立（写 ⊆ 读 + 归口角色 + 幂等 + 审计）'); render(); break;
      }
      case 'v2-flow-owner-confirm': {
        const pid = val('projectId') || v2EnsureProject();
        const r = await v2Post('/api/flow/' + encodeURIComponent(pid) + '/step', { action: 'COMPLETE', stageKey: 'WF_05_OWNER_PRICE_CONFIRMED', note: '业主总价确认' });
        if (!r.ok) { toast(r.error || '仅业主 / 管理员可确认总价', true); break; }
        toast('业主总价已确认（C1 达成，WF_05）'); render(); break;
      }
      case 'v2-flow-quote': {
        const pid = val('projectId') || v2EnsureProject();
        const tos = v2SplitIds(val('toUserIds'));
        if (!tos.length) { toast('收件人 toUserIds 必填且须为本组指定成员（C3）', true); break; }
        const items = String(val('items') || '').split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
          const p = line.split(/[,，]/).map((x) => x.trim());
          return { name: p[0] || '未命名', spec: p[1] || '', unit: p[2] || '项', qty: Number(p[3]) || 1, unitPrice: p[4] ? Number(p[4]) : undefined, note: '' };
        });
        if (!items.length) { toast('请至少填写一条清单项', true); break; }
        const r = await v2Post('/api/flow/quotes', { projectId: pid, toUserIds: tos, items: items, note: '工程量报价清单（定向）' });
        if (!r.ok) { toast(r.error || 'C1 未满足，发送被拒绝', true); break; }
        toast('报价清单已定向发送（C1 / C3 / C7 通过）'); render(); break;
      }
      case 'v2-flow-negotiate': {
        const qid = val('quoteId'), kind2 = val('kind'), content = val('content');
        if (!qid) { toast('报价单编号必填', true); break; }
        const map = {
          reply: ['/api/flow/quotes/' + encodeURIComponent(qid) + '/reply', { content: content }],
          negotiate: ['/api/flow/quotes/' + encodeURIComponent(qid) + '/negotiate', { round: 1, content: content }],
          finalize: ['/api/flow/quotes/' + encodeURIComponent(qid) + '/finalize', { confirmed: true, totalAmount: Number(content) || 0, comment: '报价确定' }],
          sign: ['/api/flow/quotes/' + encodeURIComponent(qid) + '/reply', { content: content || '合同协议签署' }],
        };
        const sel = map[kind2] || map.reply;
        const r = await v2Post(sel[0], sel[1]);
        if (!r.ok) { toast(r.error, true); break; }
        toast('流程动作已提交：' + kind2); render(); break;
      }
      case 'v2-flow-return': {
        const cid = val('contractId');
        if (!cid) { toast('合同 / 结算编号必填', true); break; }
        const r = await v2Post('/api/flow/contracts/' + encodeURIComponent(cid) + '/return', { fileIds: v2SplitIds(val('fileIds')), note: '回传材料合同 / 劳务协议 / 工程结算' });
        if (!r.ok) { toast(r.error, true); break; }
        // 不写「3 类」：一次回传只落本角色的档案（供应商→材料合同+结算，施工→劳务协议+结算）
        toast('回传完成 → 档案已入库（WF_09）'); render(); break;
      }
      case 'v2-flow-plan': {
        const body = { projectId: val('projectId') || v2EnsureProject(), kind: val('kind'), title: val('title'), content: val('content') };
        if (!body.projectId || !body.title) { toast('项目组与标题必填', true); break; }
        const r = await v2Post('/api/flow/plans', body);
        if (!r.ok) { toast(r.error, true); break; }
        toast('产出物已提交（施工计划 / 方案 / 材料计划 / 开工报告）'); render(); break;
      }
      case 'v2-daily-add': {
        const pid = val('projectId'), date = val('date');
        if (!pid || !date) { toast('项目组与日期必填', true); break; }
        const texts = String(val('texts') || '').split('\n').map((l) => l.trim()).filter(Boolean).map((content) => ({ content: content }));
        const r = await v2Post('/api/archive/daily', { projectId: pid, date: date, texts: texts, photoFileIds: v2SplitIds(val('photoFileIds')) });
        if (!r.ok) { toast(r.error, true); break; }
        const b = (r.data && r.data.backup) || {};
        toast('已按项目归档 · ' + (r.data && r.data.notice ? r.data.notice : ('provider=' + (b.provider || 'local-sim') + ' · 未真实上云')));
        render(); break;
      }
      case 'v2-seal-run': {
        const pid = val('projectId'), confirm = val('confirm');
        if (confirm !== 'SEAL') { toast('请输入 SEAL 二次确认（CONFIRM_REQUIRED），未执行任何写操作', true); break; }
        const r = await v2Post('/api/archive/seal', { projectId: pid, confirm: 'SEAL' });
        if (!r.ok) { toast(r.error, true); break; }
        toast('封存完成：append-only 封存包已生成，原业务资料已清空，索引与审计留痕已写');
        render(); break;
      }
      default: break;
    }
  }
  function v2Change(ev) {
    try {
      const t = ev.target;
      if (!t) return;
      const act = v2Attr(t, 'data-action');
      if (act === 'v2-ctx-change') {
        const v = (typeof t.value !== 'undefined') ? String(t.value) : '';
        if (!v) return;
        state.projectId = v;
        toast('项目组上下文已切换：' + v);
        renderDock();
        render();
      }
    } catch (_) { /* 降级：不抛 */ }
  }

  // ---- 事件注册：追加独立监听器，不改既有 handleClick / handleSubmit 语义 ----
  try {
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('click', v2Click);
      document.addEventListener('submit', v2Submit);
      document.addEventListener('change', v2Change);
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('hashchange', () => {
        try { v2Hydrate(); } catch (_) { /* ignore */ }
        try { renderDock(); } catch (_) { /* ignore */ }
      });
    }
  } catch (_) { /* 能力缺失时不注册，既有交互不受影响 */ }

  // ---- 首屏启动：只在真实浏览器（存在 document.body）时启动轮询；
  //      vm 沙箱无 body，绝不启动定时器 / 新能力，保证 6 项 UI 回归静态可渲染。
  try {
    renderDock();
    if (typeof document !== 'undefined' && document.body && state.token) {
      v2Hydrate();
      v2StartPolling();
    }
  } catch (_) { /* 首屏降级：不影响既有 render() */ }
  globalThis.__OPS__ = {
    // v1 既有导出（只增不删，逐项保留）
    state, esc, fmtMoney, comboChart, RES, PAGES, tableHtml, formHtml, render, api,
    // 锁定提示文案（供 QA 验证分钟取整边界）
    lockMsg,
    // 轻提示（供截图脚本渲染 toast 类状态：账号锁定提示等）
    toast,
    // v2 新增导出（供 QA 参数化验证能力守卫 / 页面 / 常量）
    fmtDate, fmtNum, visibleArchiveTypes, ARCHIVE_DEFS, ROLE_ENTRIES, FLOW_MAIN, FLOW_SUB, GUARD_TEXT,
    dockHtml, renderDock, detectCaps, v2Viewport, v2DoFlash, v2DoRing, v2NotifyEffects,
    v2StartVoice, v2UploadPhoto, v2DownloadFile, v2StartPolling, v2StopPolling,
    v2PageGroups, v2PagePeople, v2PageDm, v2PageService, v2PageArchives, v2PageFlow, v2PageArchive,
    v2FrontPage, v2ErrCard, v2ApiError, v2LazyImages, V2_INTRO, V2_FAQ, V2_ARCHIVE_MATRIX,
    V2_COMPANY_CODE, V2_ALLOWED_MIME, NAV,
    // 时区工具（供 QA 验证本地换算；语义与 v2 skeleton.js 同名函数一致）
    fmtLocalDT, fmtLocalDate, todayLocalDate,
  };
})();
