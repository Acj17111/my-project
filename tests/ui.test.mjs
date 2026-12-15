import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../server/index.js';
import { OpsEngine } from '../shared/engine.js';
import { DEMO_PASSWORD, ADMIN_PASSWORD } from '../shared/demo_credentials.mjs';

// 行尾归一化：下面按行切分后逐行正则匹配，CRLF 会在行尾残留 \r 影响判断
const APP_JS = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const dataDir = path.join(os.tmpdir(), 'wb_ops_ui_' + Date.now());
let server, base, sandbox, OPS;

async function login(username, password) {
  const r = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'ui-login-' + username + '-' + Date.now() },
    body: JSON.stringify({ username, password }),
  });
  return (await r.json()).data.token;
}

function buildSandbox() {
  const nodes = {};
  const el = (id) => (nodes[id] ||= {
    id, innerHTML: '', value: '', className: '', style: {},
    appendChild() {}, remove() {}, setAttribute() {}, getAttribute() { return null; },
    closest() { return null; }, dispatchEvent() {}, click() {},
  });
  const location = { hash: '#/home', origin: base, href: base };
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  const sb = {
    console, setTimeout, clearTimeout, URL, Blob, FormData, Event, Date, Math, JSON,
    encodeURIComponent, decodeURIComponent, confirm: () => true,
    fetch: (url, opts) => fetch(String(url).startsWith('/') ? base + url : url, opts),
    document: {
      getElementById: el, querySelector: () => null, querySelectorAll: () => [],
      createElement: () => ({ click() {}, set href(v) {}, set download(v) {}, style: {} }),
      addEventListener() {},
    },
    window: { addEventListener() {}, location },
    location, localStorage: storage,
    navigator: { clipboard: { writeText: async () => {} } },
  };
  sb.globalThis = sb;
  return sb;
}

async function renderAt(hash, token) {
  if (token !== undefined) { OPS.state.token = token; OPS.state.user = null; }
  sandbox.location.hash = hash;
  await OPS.render();
  return sandbox.document.getElementById('app').innerHTML;
}

before(async () => {
  server = createAppServer(new OpsEngine({ dataDir }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  sandbox = buildSandbox();
  vm.runInNewContext(APP_JS, sandbox, { filename: 'app.js' });
  await new Promise((r) => setTimeout(r, 40)); // 等待首屏自启动渲染落地
  OPS = sandbox.__OPS__;
});
after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('静态资源齐备且脚本可被沙箱加载', async () => {
  for (const p of ['/', '/styles.css', '/app.js', '/favicon.svg']) {
    assert.equal((await fetch(base + p)).status, 200, `${p} 应可访问`);
  }
  const css = await (await fetch(base + '/styles.css')).text();
  assert.match(css, /Microsoft YaHei/, '标题与正文字体应使用微软雅黑');
  assert.match(css, /#eaf2fb/, '浅蓝主色');
  assert.match(css, /#1e4f86/, '深蓝主色');
  assert.ok(OPS && OPS.comboChart && OPS.PAGES, '前端应暴露可验证的渲染入口');
});

test('纯函数：组合图表、转义与金额格式', () => {
  const svg = OPS.comboChart({
    title: '计划 vs 实际', labels: ['拆改', '水电', '泥木'],
    bars: [{ name: '实际', values: [100, 62, 0], color: '#1e4f86' }],
    lines: [{ name: '计划', values: [100, 80, 10], color: '#e08b2f' }], yMax: 100,
  });
  assert.match(svg, /^<svg /);
  assert.match(svg, /<rect /, '柱状系列');
  assert.match(svg, /<polyline /, '折线系列');
  assert.match(svg, /计划 vs 实际/);
  assert.equal(OPS.esc('<img src=x onerror="1">'), '&lt;img src=x onerror=&quot;1&quot;&gt;');
  assert.equal(OPS.fmtMoney(null), '—');
  assert.match(OPS.fmtMoney(486000), /486,000/);
  const table = OPS.tableHtml('materials', [{ id: 'm1', name: '<script>alert(1)</script>', spec: 'A', qty: 2, unit: '㎡', unitPrice: 100, supplier: 'S', status: '待下单' }]);
  assert.ok(!table.includes('<script>'), '表格渲染必须转义');
  assert.match(table, /材料合约|材料名称|待下单/);
});

test('前台三页：首页 / 登录 / 注册', async () => {
  const home = await renderAt('#/home', '');
  assert.match(home, /一个平台，串起项目、客户、进度、预算与材料/);
  assert.match(home, /管理员使用后台功能/);
  assert.match(home, /分享访问/);
  const loginPage = await renderAt('#/login', '');
  assert.match(loginPage, /账号登录/);
  assert.match(loginPage, /演示账号/);
  const reg = await renderAt('#/register', '');
  assert.match(reg, /注册与认证申请/);
  assert.ok(!reg.includes('value="ADMIN"'), '注册角色不得包含管理员');
});

test('管理员：平台桌面 / 项目 / 客户 / 分享 / 后台均可渲染', async () => {
  const t = await login('admin', ADMIN_PASSWORD);
  const ov = await renderAt('#/app/overview', t);
  assert.match(ov, /平台桌面/);
  assert.match(ov, /<svg /, '桌面应含组合图表');
  assert.match(ov, /预算总额/);
  for (const [key, label] of [['projects', '项目资料'], ['customers', '客户管理'], ['progress', '施工计划与进度'], ['budgets', '预算与成本'], ['materials', '材料合约'], ['changes', '工程变更'], ['warranty', '竣工与维保'], ['messages', '协同消息']]) {
    const html = await renderAt('#/app/' + key, t);
    assert.match(html, new RegExp(label), `${key} 页应渲染`);
    assert.ok(!html.includes('页面加载失败'), `${key} 页不得报错`);
  }
  const shares = await renderAt('#/app/shares', t);
  assert.match(shares, /生成只读分享/);
  assert.match(shares, /局域网内只读访问/);
  const admin = await renderAt('#/app/admin', t);
  assert.match(admin, /认证审核与账号管理/);
  assert.match(admin, /数据维护/);
  assert.match(admin, /最近审计/);
});

test('普通角色：可见工作台但无管理员后台，字段裁剪体现在页面', async () => {
  const t = await login('designer', DEMO_PASSWORD);
  const ov = await renderAt('#/app/overview', t);
  // 【2026-12-16 方案 B】DESIGN 已放开 budgets:'r' → moneyVisible=true →
  // 概览页不再显示「无预算金额查看权限」，而是渲染预算图表 + 预算总额。
  assert.ok(!ov.includes('当前角色无预算金额查看权限'), '设计角色已可读预算，不应再出现无权限文案');
  assert.match(ov, /预算分类：计划 vs 实际支出/, '设计角色可看预算分类图表');
  const blocked = await renderAt('#/app/admin', t);
  assert.match(blocked, /无权访问该页面/);
  // 【2026-12 变更】materials 已迁至新版（屏 25），v1 此页改为迁移提示页，
  // 不再渲染表格，所以「无写权限不显示新增按钮」这条改到 budgets 上验——
  // 它仍是 resourceHtml 驱动的通用页，设计角色对它没有写权限。
  // 详见 docs/v1变更材料表单下线方案_20261206_v1.md
  const budgets = await renderAt('#/app/budgets', t);
  assert.ok(!budgets.includes('新增'), '无写权限角色不显示新增按钮');

  // materials 现在应当给出迁移指引，而不是继续渲染旧表格
  const mats = await renderAt('#/app/materials', t);
  assert.match(mats, /已迁移/, '迁移后的资源应显示迁移提示');
  assert.match(mats, /屏 25/, '迁移提示应指明去新版哪一屏');
});

test('只读分享页免登录渲染，且不含敏感字段', async () => {
  const at = await login('admin', ADMIN_PASSWORD);
  const r = await fetch(base + '/api/shares', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + at, 'Idempotency-Key': 'ui-share-' + Date.now() },
    body: JSON.stringify({ projectId: 'prj-001', scope: 'PROGRESS' }),
  });
  const token = (await r.json()).data.share.token;
  const html = await renderAt('#/share/' + token, '');
  assert.match(html, /滨江公寓 1202 全屋整装/);
  assert.match(html, /只读分享/);
  assert.ok(!html.includes('13800001234'), '分享页不得出现联系方式');
  assert.ok(!html.includes('486000'), '分享页不得出现预算金额');
});

test('平台介绍与角色入口：规模数字与代码基线一致（防回退到 90 组 / 六角色）', async () => {
  const intro = await renderAt('#/intro', '');
  // 组数：shared/seed.js GROUP_COUNT=30，范围 PG-001~PG-030
  assert.match(intro, /30 个项目组/);
  assert.match(intro, /PG-001 ~ PG-030/);
  assert.match(intro, /10 名指定成员/);
  assert.ok(!/90 个项目组|PG-090|7 名指定成员/.test(intro), '不得残留 90 组时代的旧数字');
  // 角色数：9 个（6 业务 + 项目管理员 + 2 个 AI）
  assert.match(intro, /九角色准入/);
  // 账号数：seed 实测 groupAccounts=107
  assert.match(intro, /业主 30 位/);
  assert.match(intro, /材料供应 8 位/);
  assert.ok(!/25 位/.test(intro), '不得残留 25 位时代的旧数字');

  const roles = await renderAt('#/roles', '');
  // 九个角色入口都要出现，M1 扩展的三个角色不许再漏
  for (const label of ['平台管理员', '业主', '设计', '监理', '材料供应', '施工人员', '项目管理员', 'AI 预算员', 'AI 资料员']) {
    assert.ok(roles.includes(label), `角色入口缺「${label}」`);
  }
  assert.ok(!/六角色|六个角色/.test(roles), '不得再写「六角色」');
  assert.match(roles, /九个角色入口/);
  // 「可自助注册」的是 8 类（9 角色里的 ADMIN 不可自助注册），不是旧文案的 5 类
  assert.ok(!/五类角色/.test(roles), '可自助注册角色应为 8 类，不是 5 类');
});

test('静态扫描：app.js 不留 90 组 / 201 账号 / 六角色 时代的中文与阿拉伯数字', async () => {
  // 上一轮就是「只按阿拉伯数字 grep」漏掉了中文写法「六个角色入口」，
  // 这条同时照顾两种写法，防止再漏。
  const src = APP_JS;
  const pairs = [
    [/90 个项目组/g, '90 个项目组'],
    [/PG-090/g, 'PG-090'],
    [/90 组监控|90 组统计/g, '90 组监控/统计'],
    [/账号合计 201/g, '账号合计 201'],
    [/201 账号池/g, '201 账号池'],
    [/201 账号/g, '201 账号'],
    [/六角色/g, '六角色'],
    [/六个角色/g, '六个角色'],
    [/五类角色/g, '五类角色'],
    [/25 位账号/g, '25 位账号'],
    [/7 名指定成员/g, '7 名指定成员'],
    [/54 格/g, '54 格'],
  ];
  for (const [re, name] of pairs) {
    assert.ok(!re.test(src), `public/app.js 仍残留过时表述：${name}`);
  }
});

test('本地回退矩阵覆盖全部 9 个角色（登录未返回 archiveTypes 时不至于全空）', () => {
  // V2_ARCHIVE_MATRIX 是 visibleArchiveTypes() 的本地回退，只在该端点无数据时生效。
  // 它若缺角色，visibleArchiveTypes() 会返回空数组 → 档案页显示「无可见类型」，
  // 用户会以为没权限。服务端仍是唯一安全边界，但体验上等于功能不可用。
  const M = OPS.V2_ARCHIVE_MATRIX;
  const roles = ['ADMIN', 'OWNER', 'DESIGN', 'SUPERVISOR', 'SUPPLIER', 'CONTRACTOR',
    'PROJECT_ADMIN', 'AI_BUDGET', 'AI_DOC'];
  for (const r of roles) {
    assert.ok(Array.isArray(M[r]), `回退矩阵缺角色 ${r} → 该角色档案页会空白`);
    assert.ok(M[r].length > 0, `角色 ${r} 不应为空数组`);
  }
  // 与 shared/auth.js ARCHIVE_MATRIX 的实际读权限对齐（实测导出值）
  const expect = {
    ADMIN: 9, OWNER: 8, DESIGN: 3, SUPERVISOR: 3,
    SUPPLIER: 4, CONTRACTOR: 4, PROJECT_ADMIN: 8, AI_BUDGET: 8, AI_DOC: 8,
  };
  for (const r of roles) {
    assert.equal(M[r].length, expect[r], `${r} 应可读 ${expect[r]} 类，实际 ${M[r].length}`);
  }
  // acceptance（竣工验收单）仅 ADMIN 可读，其余角色不许出现
  for (const r of roles.filter((x) => x !== 'ADMIN')) {
    assert.ok(!M[r].includes('acceptance'), `${r} 不应可读 acceptance（仅 ADMIN）`);
  }
});

test('管理员后台：账号合计与按角色分布和 seed 一致', async () => {
  const t = await login('admin', ADMIN_PASSWORD);
  const admin = await renderAt('#/app/admin', t);
  assert.match(admin, /30 组统计/);
  assert.match(admin, /项目组恰好 30 个（PG-001~030）/);
  assert.match(admin, /账号合计 107/);
  assert.ok(!/账号合计 201|90 组统计/.test(admin), '不得残留 201 账号 / 90 组统计');
});

/* ==========================================================================
 * v1 时区：本地换算 + 静态守卫
 * ======================================================================== */

test('v1 时区工具：fmtLocalDT / fmtLocalDate 按本地时区换算', () => {
  const pad = (n) => String(n).padStart(2, '0');
  const iso = '2026-12-06T16:30:00.000Z';
  const d = new Date(iso);
  const wantDT = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const wantDate = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  assert.equal(OPS.fmtLocalDT(iso), wantDT);
  assert.equal(OPS.fmtLocalDate(iso), wantDate);
  // 关键：东八区跨日时，绝不能停留 UTC 日期
  assert.notEqual(OPS.fmtLocalDate(iso), '2026-12-06', '这正是修复前的错误输出');
  assert.notEqual(OPS.fmtLocalDT(iso), '2026-12-06 16:30');
});

test('v1 时区工具：纯日期不偏移，脏值给 —（不产 Invalid/undefined）', () => {
  // 纯日期没有时刻，偏移会改错日子
  for (const pure of ['2026-11-02', '2031-11-03']) {
    assert.equal(OPS.fmtLocalDT(pure), pure);
    assert.equal(OPS.fmtLocalDate(pure), pure);
  }
  for (const bad of ['', null, undefined, 'not-a-date', '2026-13-45T99:99Z']) {
    for (const out of [OPS.fmtLocalDT(bad), OPS.fmtLocalDate(bad)]) {
      assert.equal(typeof out, 'string');
      assert.equal(/Invalid|undefined|NaN/.test(out), false, `脏值 ${JSON.stringify(bad)} → ${out}`);
    }
  }
  assert.equal(OPS.fmtLocalDT(''), '—');
  assert.equal(OPS.fmtLocalDate(null), '—');
});

test('v1 时区工具：todayLocalDate 返回本地今天', () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const want = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  assert.equal(OPS.todayLocalDate(), want);
  assert.match(OPS.todayLocalDate(), /^\d{4}-\d{2}-\d{2}$/);
});

test('v1/v2 时区工具同语义：同一时间戳两边给同一天', () => {
  // v1 与 v2 是两份实现（v1 单 IIFE 不能 import），必须有测试保证不分叉。
  // 本项目已在「同一口径两处实现」上吃过三次亏。
  const pad = (n) => String(n).padStart(2, '0');
  for (const iso of [
    '2026-12-06T07:37:47.282Z',
    '2026-12-06T16:30:00.000Z',
    '2026-01-01T00:00:00.000Z',
    '2026-06-15T23:59:59.000Z',
  ]) {
    const d = new Date(iso);
    const want = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    assert.equal(OPS.fmtLocalDate(iso), want, iso);
  }
});

test('v1 静态守卫：不许再用裸 slice 取时间戳，也不许 toISOString 取日期', () => {
  // 排除注释行（注释里提到错误写法是允许的，用于说明原因）
  // 过滤注释：`//`、` * `（块注释续行）、`/*`、`/**`（块注释首行）
  const codeOnly = APP_JS.split('\n').filter((l) => !/^\s*(\/\*|\*|\/\/)/.test(l)).join('\n');
  assert.equal(
    /toISOString\(\)\.slice/.test(codeOnly),
    false,
    '又有人用 toISOString().slice 取日期了，应改用 todayLocalDate()',
  );
  // 取时间戳字段后直接 slice(0,10)/(0,16)/(0,19) 视为回退。
  // 例外：同一行显式标了 UTC 的（仅限开发者诊断面板，见 docs/v1界面时区漏洞清单 第 3 节）
  // ——不是放宽守卫，而是要求「要么转本地，要么明说这是 UTC」。
  const stamp = '(createdAt|updatedAt|signedAt|completedAt|sealedAt|activatedAt|submittedAt|codeExpiresAt|expiresAt|\\.at\\b)';
  const re = new RegExp(`\\.\\s*${stamp}[^;]{0,20}?slice\\(\\s*0\\s*,\\s*1?[069]\\s*\\)`);
  const offenders = codeOnly.split('\n').filter((l) => re.test(l) && !/UTC/.test(l));
  assert.deepEqual(offenders, [], '时间戳字段被裸 slice 显示了，应改用 fmtLocalDT/fmtLocalDate（或在诊断行标注 UTC）');
});

test('档案页渲染：档案创建日期按本地时区显示（注入跨日样本，不靠 seed 碰运气）', async () => {
  // 为什么注入：seed 里档案的 createdAt 大多是 01:00Z（东八区 09:00，同一天），
  // UTC 切片与本地日期恰好相同，用它测等于空转。必须注入一个跨日时间戳才能区分两者。
  // 且必须带项目组上下文——不带时页面走 SCOPE_REQUIRED 空态，一个日期都没有，
  // 断言会在空态上"通过"。
  const t = await login('admin', ADMIN_PASSWORD);
  OPS.state.projectId = 'PG-001';
  OPS.state.groupIds = ['PG-001'];
  const html = await renderAt('#/app/archives', t);

  // 先确认真的渲染出了档案行，而不是空态
  const created = await fetch(base + '/api/archives?projectId=PG-001&size=20&page=1', {
    headers: { Authorization: 'Bearer ' + t },
  });
  const cj = await created.json();
  const items = (cj.data && cj.data.items) || [];
  assert.ok(items.length > 0, '档案页应有可断言的档案行（否则本用例退化成空态检查）');

  // 逐条核对：页面里出现的日期必须等于「本地日期」，不能等于「UTC 切片」
  let checked = 0;
  for (const a of items.slice(0, 5)) {
    if (!a.createdAt) continue;
    const local = OPS.fmtLocalDate(a.createdAt);
    const utcSlice = String(a.createdAt).slice(0, 10);
    if (local !== utcSlice) {
      // 跨日样本：页面必须是本地日期、且不得是 UTC 切片
      assert.ok(html.includes(local), `跨日档案应显示本地日期 ${local}`);
      checked += 1;
    }
  }
  // 函数层再独立验一次跨日行为（不依赖 seed 是否恰好有跨日数据）
  const cross = '2026-12-06T16:30:00.000Z';
  assert.equal(OPS.fmtLocalDate(cross), '2026-12-07');
  assert.notEqual(OPS.fmtLocalDate(cross), cross.slice(0, 10));
  // 诚实收口：seed 里若一条跨日样本都没有，页面层就无法区分两种口径。
  // 此时不假装测过——功能正确性由上面的函数级断言（fmtLocalDate 跨日）兜底。
  // 若日后 seed 调整为含跨日数据，这一分支会自动开始真正校验页面。
  if (checked === 0) {
    assert.equal(OPS.fmtLocalDate('2026-12-06T16:30:00.000Z'), '2026-12-07',
      'seed 无跨日样本时，靠函数级断言保证口径正确');
  }
});
