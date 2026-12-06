/**
 * skeleton.js 纯函数单元测试（前端第一份单测）
 *
 * 背景：public/v2/skeleton.js 有 12728 行，此前**零单测覆盖**，全靠浏览器验收脚本。
 * 验收脚本只覆盖了 48 屏中的一部分，且跑一次要几十秒。
 * 本文件挑「不依赖 DOM 的纯函数」直接测，跑得快、失败定位准。
 *
 * 加载方式：skeleton.js 是普通浏览器脚本（非 ESM），末尾有 onRoute() 自动执行。
 * 所以用 vm 沙箱：① 剥掉顶部 import（用桩替代 api 等）；② 剥掉末尾的
 * window.addEventListener + onRoute()；③ 提供一个最小 window/document 桩。
 * 这样文件里所有 function 声明都能在沙箱里取到，而不会真的去渲染。
 *
 * 选测原则（按出错代价排序，不是按行数）：
 *   1. 权限/状态判定（错了会放错人或拦错人）
 *   2. 金额与签署逻辑（错了会算错钱、签错人）
 *   3. 时间格式化（今天刚修过时区，要锁住）
 *   4. 展示映射（错了只是文案难看，优先级最低）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const RAW = fs.readFileSync(path.join(ROOT, 'public/v2/skeleton.js'), 'utf8');

/** 把浏览器脚本裁成「只有声明、没有副作用」的可加载版本 */
function sanitize(src) {
  let s = src;
  // ① 去掉顶部 ESM import（换成同名桩，保证函数体里的引用不报 ReferenceError）
  s = s.replace(/^import\s*\{[\s\S]*?\}\s*from\s*'[^']*';\s*$/m, '');
  // ② 去掉末尾的路由启动（否则加载即渲染）
  s = s.replace(/window\.addEventListener\('hashchange',\s*onRoute\);\s*onRoute\(\);\s*$/, '');
  return s;
}

/** 建沙箱：最小 DOM 桩 + api 桩，只为了让顶层声明能求值 */
function makeSandbox() {
  const noop = () => {};
  const fakeEl = {
    innerHTML: '', textContent: '', value: '', className: '', hidden: false,
    children: [], style: {}, dataset: {}, classList: { add: noop, remove: noop, toggle: noop },
    appendChild: noop, removeChild: noop, setAttribute: noop, getAttribute: () => null,
    addEventListener: noop, removeEventListener: noop, querySelector: () => null,
    querySelectorAll: () => [], closest: () => null, focus: noop, click: noop,
  };
  const doc = {
    querySelector: () => null, querySelectorAll: () => [],
    getElementById: () => null, createElement: () => fakeEl,
    addEventListener: noop, body: fakeEl, documentElement: fakeEl,
  };
  const sandbox = {
    window: {
      addEventListener: noop, removeEventListener: noop, location: { hash: '', href: '' },
      history: { replaceState: noop }, localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
      matchMedia: () => ({ matches: false, addEventListener: noop }),
      setTimeout: () => 0, clearTimeout: noop, setInterval: () => 0, clearInterval: noop,
    },
    document: doc,
    console,
    setTimeout: () => 0, clearTimeout: noop, setInterval: () => 0, clearInterval: noop,
    // api.js 的桩：单测不碰网络
    api: async () => ({}),
    login: async () => ({}),
    me: async () => ({}),
    overview: async () => ({}),
    getToken: () => '',
    setToken: () => {},
    clearToken: () => {},
    screenOfRole: () => '01',
    fmtMoney: (v) => (v == null ? '—' : String(v)),
    // 浏览器全局
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    URLSearchParams, URL, TextEncoder, TextDecoder,
  };
  sandbox.globalThis = sandbox;
  return sandbox;
}

// 加载一次，复用
const ctx = vm.createContext(makeSandbox());
vm.runInContext(sanitize(RAW), ctx, { filename: 'skeleton.js' });

/** 从沙箱里取函数；取不到直接红，避免「测了个 undefined」的假通过 */
function fn(name) {
  const f = ctx[name];
  assert.equal(typeof f, 'function', `skeleton.js 里应有函数 ${name}`);
  return f;
}

/**
 * 从沙箱里取顶层 const。
 *
 * 为什么不能像函数那样直接 ctx[name]：
 *   skeleton.js 是普通脚本，顶层 `function` 声明会挂到 globalThis，所以 ctx.xxx 取得到；
 *   但 `const` / `let` 只进**脚本词法作用域**，不进 globalThis——这是 ES 规范行为，不是 bug。
 *   vm 里同样如此，所以得再 runInContext 一次把值读出来。
 */
function val(name) {
  const v = vm.runInContext(`typeof ${name} === 'undefined' ? undefined : ${name}`, ctx);
  assert.notEqual(v, undefined, `skeleton.js 里应有顶层常量 ${name}`);
  return v;
}

/* ==========================================================================
 * 一、时间格式化（今天刚修过时区，用测试锁住）
 * ======================================================================== */

test('fmtLocalDT · UTC 时间戳按本地时区渲染', () => {
  const f = fn('fmtLocalDT');
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date('2026-12-06T07:37:47.282Z');
  const want = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  assert.equal(f('2026-12-06T07:37:47.282Z'), want);
  // 关键：不能再是 UTC 原文切片
  assert.notEqual(f('2026-12-06T07:37:47.282Z'), '2026-12-06 07:37');
});

test('fmtLocalDT · 纯日期原样返回（不做时区偏移）', () => {
  const f = fn('fmtLocalDT');
  for (const d of ['2026-11-02', '2031-11-03']) assert.equal(f(d), d);
});

test('fmtLocalDT / fmtLocalDate · 脏数据不产出 Invalid/undefined/NaN', () => {
  const dt = fn('fmtLocalDT');
  const dd = fn('fmtLocalDate');
  for (const bad of ['', null, undefined, 'not-a-date', '2026-13-45T99:99Z']) {
    for (const out of [dt(bad), dd(bad)]) {
      assert.equal(typeof out, 'string');
      assert.equal(/Invalid|undefined|NaN/.test(out), false, `脏值 ${JSON.stringify(bad)} 产出 ${out}`);
    }
  }
  assert.equal(dt(''), '—');
  assert.equal(dd(''), '—');
});

test('fmtLocalDate · 跨日边界：UTC 16:30 → 本地次日', () => {
  const f = fn('fmtLocalDate');
  const got = f('2026-12-06T16:30:00.000Z');
  const expected = (() => {
    const d = new Date('2026-12-06T16:30:00.000Z');
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  })();
  assert.equal(got, expected);
  assert.notEqual(got, '2026-12-06', '不能停留在 UTC 日期');
});

/* ==========================================================================
 * 二、金额与报价（算错就是钱的问题）
 * ======================================================================== */

test('quoteTotal · 明细合计 = 各项 qty × unitPrice 之和', () => {
  const f = fn('quoteTotal');
  // 字段名是 unitPrice（与后端清单条目同源），不是 price
  const q = {
    items: [
      { qty: 2, unitPrice: 100 },
      { qty: 3, unitPrice: 50 },
      { qty: 1, unitPrice: 25 },
    ],
  };
  assert.equal(f(q), 375);
});

test('quoteTotal · 单价缺失/非法的条目跳过，不把 NaN 带进合计', () => {
  const f = fn('quoteTotal');
  const q = {
    items: [
      { qty: 2, unitPrice: 100 },
      { qty: 3, unitPrice: null },   // parseQuoteItems 允许单价为空 → null
      { qty: 'x', unitPrice: 50 },   // 脏数据
    ],
  };
  assert.equal(f(q), 200, '只有第一条有效，合计 200');
  // 语义确认：与后端金额构成口径一致——不计入，而不是记 0 后再混淆
  assert.equal(f({ items: [] }), 0);
});

test('quoteTotal · 空数组 / 非对象 → 0（不返 null/NaN）', () => {
  const f = fn('quoteTotal');
  assert.equal(f({ items: [] }), 0);
  assert.equal(f(null), 0);
  assert.equal(f(undefined), 0);
  assert.equal(f({}), 0);
  assert.equal(f({ items: 'not-an-array' }), 0);
});

test('parseQuoteItems · 「名称,规格,单位,数量,单价」逐行解析', () => {
  const f = fn('parseQuoteItems');
  const out = f('水泥,42.5,袋,10,25\n黄沙,中砂,方,3,120');
  assert.ok(Array.isArray(out));
  assert.equal(out.length, 2);
  // 跨 realm：沙箱返回的对象原型与宿主不同，deepEqual 会判「结构相同但非引用相等」，
  // 所以逐个字段比，不比原型链。
  assert.equal(out[0].name, '水泥');
  assert.equal(out[0].spec, '42.5');
  assert.equal(out[0].unit, '袋');
  assert.equal(out[0].qty, 10);
  assert.equal(out[0].unitPrice, 25);
  assert.equal(out[1].qty, 3);
  assert.equal(out[1].unitPrice, 120);
  // 与 quoteTotal 串起来：10×25 + 3×120 = 610
  assert.equal(fn('quoteTotal')({ items: out }), 610);
});

test('parseQuoteItems · 单价留空 → null（不是 0，避免把「未报价」当「免费」）', () => {
  const f = fn('parseQuoteItems');
  const out = f('水泥,42.5,袋,10,');
  assert.equal(out.length, 1);
  assert.equal(out[0].qty, 10);
  assert.equal(out[0].unitPrice, null);
});

test('parseQuoteItems · 非法输入不抛异常，返回数组', () => {
  const f = fn('parseQuoteItems');
  for (const bad of ['', '   ', '\n\n', null, undefined, ',,,,']) {
    const out = f(bad);
    assert.ok(Array.isArray(out), `输入 ${JSON.stringify(bad)} 应返回数组，实际 ${typeof out}`);
  }
  assert.equal(f('').length, 0);
});

/* ==========================================================================
 * 三、权限与状态判定（错了会放错人或拦错人）
 * ======================================================================== */

test('roleCanTransitionGroup · 只有 ADMIN 可推进组状态（与后端 403 镜像）', () => {
  const f = fn('roleCanTransitionGroup');
  // 期望值**写死**，不从常量读——否则常量改了测试跟着改，等于自己跟自己比（空转）。
  // 这一条镜像 shared/engine.js 的组状态流转硬约束：非 ADMIN 一律 403。
  assert.equal(f('ADMIN'), true);
  for (const r of ['OWNER', 'PROJECT_ADMIN', 'DESIGN', 'SUPPLIER', 'AI_BUDGET', 'NOT_A_ROLE', '', null, undefined]) {
    assert.equal(f(r), false, `${r} 不应能推进组状态`);
  }
  // 同时确认常量本身没被悄悄放宽（只允许 ADMIN 这一个成员）
  assert.deepEqual(Array.from(val('GROUP_TRANSITION_ROLES')), ['ADMIN']);
});

test('roleCanWriteType · 依赖 meta.archiveWriteRoles，不自己猜', () => {
  const f = fn('roleCanWriteType');
  const meta = { archiveWriteRoles: { material_contract: ['ADMIN', 'OWNER', 'SUPPLIER'] } };
  assert.equal(f(meta, 'OWNER', 'material_contract'), true);
  assert.equal(f(meta, 'DESIGN', 'material_contract'), false);
  // 非法入参一律 false
  assert.equal(f(meta, '', 'material_contract'), false);
  assert.equal(f(meta, 'OWNER', ''), false);
  assert.equal(f(null, 'OWNER', 'material_contract'), false);
  // meta 里没有该类型 → false（不兜底猜测）
  assert.equal(f(meta, 'OWNER', 'unknown_type'), false);
});

test('writeRolesOf · 返回副本，调用方改它不污染 meta', () => {
  const f = fn('writeRolesOf');
  const meta = { archiveWriteRoles: { drawings: ['ADMIN', 'DESIGN'] } };
  const a = f(meta, 'drawings');
  a.push('HACK');
  assert.equal(f(meta, 'drawings').length, 2, '必须是副本，不能被外部改动');
  assert.equal(f(meta, 'missing').length, 0, '未定义类型返回空数组');
  // 形状防御：meta / archiveWriteRoles / 该类型 任一不是预期形状，都返回空数组而不抛
  assert.equal(f(null, 'drawings').length, 0);
  assert.equal(f({}, 'drawings').length, 0);
  assert.equal(f({ archiveWriteRoles: { drawings: 'ADMIN,DESIGN' } }, 'drawings').length, 0);
});

test('metaRoleLabel · 优先用 meta.roles，无 meta 时退本地表', () => {
  const f = fn('metaRoleLabel');
  const meta = { roles: [{ key: 'DESIGN', label: '设计' }] };
  assert.equal(f(meta, 'DESIGN'), '设计');
  // meta 缺失 → 退本地表（本地表 DESIGN 是「设计师」，与后端不同，此处只验"有返回值"）
  const fallback = f(null, 'DESIGN');
  assert.ok(typeof fallback === 'string' && fallback.length > 0);
  // 完全未知角色 → 原样返回 code
  assert.equal(f(null, 'UNKNOWN_ROLE_X'), 'UNKNOWN_ROLE_X');
});

test('isPlatformAdmin · 仅 ADMIN 为真', () => {
  const f = fn('isPlatformAdmin');
  assert.equal(f('ADMIN'), true);
  for (const r of ['OWNER', 'PROJECT_ADMIN', 'DESIGN', '', null, undefined]) {
    assert.equal(f(r), false, `${r} 不应被判为平台管理员`);
  }
});

/* ==========================================================================
 * 四、签署网关（错一次后果重）
 * ======================================================================== */

test('s20CanSign · 只有 业主/监理/ADMIN 有验收签署资格', () => {
  const f = fn('s20CanSign');
  // 期望值写死，理由同 roleCanTransitionGroup：从常量读会变成空转
  for (const r of ['OWNER', 'SUPERVISOR', 'ADMIN']) {
    assert.equal(f(r), true, `${r} 应有签署资格`);
  }
  for (const r of ['DESIGN', 'SUPPLIER', 'CONTRACTOR', 'PROJECT_ADMIN', 'AI_BUDGET', 'AI_DOC', '', null, undefined]) {
    assert.equal(f(r), false, `${r} 不应有验收签署资格`);
  }
  // 常量本身也不许被悄悄放宽/收紧
  assert.deepEqual(Array.from(val('ACCEPTANCE_SIGN_ROLES')), ['OWNER', 'SUPERVISOR', 'ADMIN']);
});

test('signBlockReason · 已签署 → 直接给出不可再登记的原因', () => {
  const f = fn('signBlockReason');
  const st = { meta: null, role: 'OWNER' };
  const c = { status: 'SIGNED', type: 'material_contract' };
  const r = f(st, c, 'OWNER', true, '业主');
  assert.match(r, /已生效|不可再登记/);
});

test('signBlockReason · 无写权限 → 说明归口角色，而不是空字符串', () => {
  const f = fn('signBlockReason');
  const st = { meta: null, role: 'DESIGN' };
  const c = { status: 'DRAFT', type: 'material_contract' };
  const r = f(st, c, 'OWNER', false, '业主');
  assert.ok(r.length > 0, '必须给出原因，不能空');
  assert.match(r, /写权限|403/);
});

test('signBlockReason · 席位不一致 → 提示只能登记本席位', () => {
  const f = fn('signBlockReason');
  const st = { meta: null, role: 'SUPPLIER' };
  const c = { status: 'DRAFT', type: 'material_contract' };
  const r = f(st, c, 'OWNER', true, '业主');
  assert.match(r, /席位/);
});

test('signBlockReason · 全部满足 → 返回空字符串（可签）', () => {
  const f = fn('signBlockReason');
  const st = { meta: null, role: 'OWNER' };
  const c = { status: 'DRAFT', type: 'material_contract' };
  assert.equal(f(st, c, 'OWNER', true, '业主'), '');
});

/* ==========================================================================
 * 五、封存与预算网关（屏 09 / 31）
 * ======================================================================== */

test('s09ClearSummary · 只统计 >0 的集合，并按数量降序', () => {
  const f = fn('s09ClearSummary');
  const out = f({ serviceChats: 2, attachments: 5, audit: 0, calls: 0 });
  assert.equal(out.total, 7, '总数应含所有集合（含 0）');
  assert.equal(out.rows.length, 2, 'rows 只列 >0 的');
  assert.equal(out.rows[0].key, 'attachments', '按数量降序，5 在前');
  assert.equal(out.rows[1].key, 'serviceChats');
});

test('s09ClearSummary · 空/非法输入不崩', () => {
  const f = fn('s09ClearSummary');
  for (const bad of [null, undefined, {}]) {
    const out = f(bad);
    // 注意：sandbox 里的数组原型与宿主不同，deepEqual 会因跨 realm 判不等。
    // 这里只断言「是数组且为空」，不去比引用/原型。
    assert.ok(Array.isArray(out.rows), 'rows 必须是数组');
    assert.equal(out.rows.length, 0);
    assert.equal(out.total, 0);
  }
});

test('s31Gate · 无窗口 → 阻断并说明', () => {
  const f = fn('s31Gate');
  const r = f(null);
  assert.equal(r.blocked, true);
  assert.ok(r.text.length > 0);
});

test('s31Gate · 未定档 → 阻断且提示需先定档', () => {
  const f = fn('s31Gate');
  const r = f({ status: 'DRAFT', tierKey: null });
  assert.equal(r.blocked, true);
  assert.match(r.text, /定档|tierKey/);
});

test('s31Gate · CONFIRMED/SPLIT/LOCKED → 阻断（后端会 409）', () => {
  const f = fn('s31Gate');
  for (const s of ['CONFIRMED', 'SPLIT', 'LOCKED']) {
    const r = f({ status: s, tierKey: 'standard', statusLabel: s });
    assert.equal(r.blocked, true, `${s} 应被阻断`);
    assert.match(r.text, /409|重议/);
  }
});

test('s31Gate · NEGOTIATING 且已定档 → 放行', () => {
  const f = fn('s31Gate');
  const r = f({ status: 'NEGOTIATING', tierKey: 'standard' });
  assert.equal(r.blocked, false, '可商议状态应放行');
});

/* ==========================================================================
 * 六、通用格式化（低风险，但顺手锁住）
 * ======================================================================== */

test('fmtNum / fmtMoney2 · 非数字统一「—」，不显示 NaN', () => {
  const n = fn('fmtNum');
  const m = fn('fmtMoney2');
  for (const bad of [undefined, 'abc', 'NaN', NaN, {}, '1x']) {
    assert.equal(n(bad), '—', `fmtNum(${JSON.stringify(bad)})`);
    assert.equal(m(bad), '—', `fmtMoney2(${JSON.stringify(bad)})`);
  }
  assert.equal(n(1000), (1000).toLocaleString('zh-CN'));
  assert.equal(m(0), '¥0', '0 是合法金额，不能显示成「—」');
});

test('fmtNum / fmtMoney2 · 可转数字的「空值」会渲染成 0（现状，且线上不可达）', () => {
  // 判据是 Number(v) 是否 finite，所以 Number(null)===0、Number('')===0、
  // Number([])===0 → 这三个都渲染成 0 而不是「—」。
  //
  // 为什么判定不改：
  //   ① 后端金额由 budget_tiers.amountOfTier 产出，面积非法时直接 throw，永不返 null；
  //   ② 真正可能为 null 的三处调用点（skeleton.js:2633 / 7368 / 7419）已各自先判空；
  //   ③ fmtNum 的调用点几乎全部先做真值判断（`area ? fmtNum(area)+' ㎡' : '未填写面积'`），
  //      空串/null 根本进不来。
  // 这条用例把现状钉住：哪天口径改了，这里先红。
  const n = fn('fmtNum');
  const m = fn('fmtMoney2');
  assert.equal(n(null), '0');
  assert.equal(m(null), '¥0');
  assert.equal(n(''), '0');
  assert.equal(n([]), '0');
});

test('fmtDate · 纯日期截取前 10 位；非日期返回「—」', () => {
  const f = fn('fmtDate');
  assert.equal(f('2026-11-02'), '2026-11-02');
  assert.equal(f('2026-11-02T00:00:00Z'), '2026-11-02');
  assert.equal(f('abc'), '—');
  assert.equal(f(''), '—');
});

test('emptyRow / failRows · 输出含提示文案的 HTML 片段', () => {
  const e = fn('emptyRow');
  const f2 = fn('failRows');
  assert.match(e('暂无数据'), /暂无数据/);
  assert.match(f2('读取失败'), /读取失败|重试/);
});
