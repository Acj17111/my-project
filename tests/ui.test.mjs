import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../server/index.js';
import { OpsEngine } from '../shared/engine.js';

const APP_JS = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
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
  const t = await login('admin', 'Admin@12345');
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
  const t = await login('designer', 'Demo@12345');
  const ov = await renderAt('#/app/overview', t);
  assert.match(ov, /当前角色无预算金额查看权限/);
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
  const at = await login('admin', 'Admin@12345');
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
