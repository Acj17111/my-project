/**
 * skeleton.js 的 vm 沙箱加载器（供所有前端单测复用）
 *
 * 背景：public/v2/skeleton.js 是普通浏览器脚本（非 ESM），末尾有 onRoute() 自动执行。
 * 所以用 vm 把它裁成「只有声明、没有副作用」的版本加载。
 *
 * 三个必须记住的坑（踩过一次就别再踩）：
 *   ① 顶层 `function` 声明挂 globalThis → 可直接 ctx.fnName 取；
 *      但顶层 `const` / `let` **只进脚本词法作用域，不挂 globalThis**，必须用 val() 再求值一次。
 *   ② 沙箱返回的数组/对象原型与宿主不同，`assert.deepEqual` 会判「结构相同但非引用相等」。
 *      跨 realm 比较一律逐字段比，或比 length。
 *   ③ 期望值**不要从被测常量里动态读**（如 val('SOME_LIST')），否则常量改了测试跟着改，
 *      等于自己跟自己比、空转。要另写一条「常量本身不许变」的断言。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SKELETON_PATH = path.join(ROOT, 'public/v2/skeleton.js');

/** 把浏览器脚本裁成「只有声明、没有副作用」的可加载版本 */
export function sanitize(src) {
  let s = src;
  // ① 去掉顶部 ESM import（换成同名桩，保证函数体里的引用不报 ReferenceError）
  s = s.replace(/^import\s*\{[\s\S]*?\}\s*from\s*'[^']*';\s*$/m, '');
  // ② 去掉末尾的路由启动（否则加载即渲染）
  s = s.replace(/window\.addEventListener\('hashchange',\s*onRoute\);\s*onRoute\(\);\s*$/, '');
  return s;
}

/** 最小 DOM 桩：保证顶层声明能求值，不真的渲染 */
function makeEl() {
  const noop = () => {};
  return {
    innerHTML: '', textContent: '', value: '', className: '', hidden: false,
    children: [], style: {}, dataset: {}, classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    appendChild: noop, removeChild: noop, setAttribute: noop, getAttribute: () => null,
    addEventListener: noop, removeEventListener: noop, querySelector: () => null,
    querySelectorAll: () => [], closest: () => null, focus: noop, click: noop, remove: noop,
  };
}

export function makeSandbox() {
  const noop = () => {};
  const fakeEl = makeEl();
  const doc = {
    querySelector: () => null, querySelectorAll: () => [],
    getElementById: () => null, createElement: () => makeEl(),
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

let cached = null;

/** 加载（进程内只加载一次，多文件共享无意义但同一文件内复用有意义） */
export function loadSkeleton() {
  if (cached) return cached;
  const raw = fs.readFileSync(SKELETON_PATH, 'utf8');
  const ctx = vm.createContext(makeSandbox());
  vm.runInContext(sanitize(raw), ctx, { filename: 'skeleton.js' });
  cached = {
    ctx,
    /** 取函数；取不到直接红，避免「测了个 undefined」的假通过 */
    fn(name) {
      const f = ctx[name];
      if (typeof f !== 'function') throw new Error(`skeleton.js 里应有函数 ${name}，实际 ${typeof f}`);
      return f;
    },
    /** 取顶层 const/let 的值（它们不挂 globalThis，必须再求值一次） */
    val(name) {
      const v = vm.runInContext(`typeof ${name} === 'undefined' ? undefined : ${name}`, ctx);
      if (v === undefined) throw new Error(`skeleton.js 里应有顶层常量 ${name}`);
      return v;
    },
    /** 在沙箱里执行表达式（用于访问未导出的内部状态，如 S02 / META） */
    evalIn(expr) {
      return vm.runInContext(expr, ctx);
    },
  };
  return cached;
}

/**
 * 跨 realm 安全：把沙箱里的值转成宿主可 deepEqual 的普通值。
 * 只处理 JSON 可表示的子集（数组/对象/原始值），够单测用。
 */
export function plain(v) {
  return JSON.parse(JSON.stringify(v === undefined ? null : v));
}
