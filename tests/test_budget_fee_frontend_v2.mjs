/**
 * T1 取费前端展示（屏 32 工程预算书确认 · 新增「取费明细」卡片）测试
 *
 * 对应 docs/AI预算员现阶段及后续工作计划_20261220_v1.md §2.1 T1：
 *   屏 32 审批页展示 feeBreakdown（管理费/利润/规费/税金/取费合计/最终总额）只读。
 *
 * 覆盖：
 *   ① index.html 有「取费明细」卡片 + 6 个 data-ov 占位（只读展示，非输入）
 *   ② skeleton.js 渲染 feeBreakdown：六项取值、只读标记、自洽校验（feeTotal=四项和、grandTotal=总额+取费）
 *   ③ feeBreakdown 为 null（非白名单角色被裁）→ 显示「—」而不是 0
 *   ④ 取费不改既有 amountTotal / segments 展示（P1）
 *   ⑤ s32Loading 把 fee 字段也设成加载中
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSkeleton } from './helpers/skeleton_sandbox.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HTML = fs.readFileSync(path.join(ROOT, 'public/v2/index.html'), 'utf8');
const SKEL = fs.readFileSync(path.join(ROOT, 'public/v2/skeleton.js'), 'utf8');

/* ---------- ① index.html 取费明细卡片 ---------- */
test('T1 · index.html 屏 32 有「取费明细」卡片与 6 个 data-ov 占位', () => {
  assert.ok(HTML.includes('取费明细'), '应有「取费明细」卡片标题');
  for (const k of ['fee-head', 'fee-management', 'fee-profit', 'fee-fee', 'fee-tax', 'fee-total', 'fee-grand']) {
    assert.ok(HTML.includes('data-ov="' + k + '"'), `应有占位 data-ov="${k}"`);
  }
  // 只读展示：取费明细区不能是 <input>/<textarea>/<select>
  const block = HTML.slice(HTML.indexOf('取费明细'), HTML.indexOf('data-ov="ap-head"'));
  assert.ok(!/<input|<textarea|<select/i.test(block), '取费明细应为只读展示，不含可编辑控件');
});

/* ---------- ② skeleton.js 渲染逻辑 ---------- */
test('T1 · skeleton.js 读取 cur.feeBreakdown 并渲染六项（只读，不自己算）', () => {
  assert.ok(SKEL.includes("cur.feeBreakdown"), '应读取 cur.feeBreakdown');
  for (const k of ['fee-management', 'fee-profit', 'fee-fee', 'fee-tax', 'fee-total', 'fee-grand']) {
    assert.ok(SKEL.includes("'" + k + "'"), `应 paint 字段 ${k}`);
  }
  // 六项来自后端 computeFeeBreakdown 的字段名
  for (const f of ['fee.management', 'fee.profit', 'fee.fee', 'fee.tax', 'fee.feeTotal', 'fee.grandTotal']) {
    assert.ok(SKEL.includes(f), `应引用后端字段 ${f}`);
  }
});

test('T1 · feeBreakdown 为 null → 显示「—」而不是 0', () => {
  // 渲染段：else 分支把六项 paint 成「—」
  const idx = SKEL.indexOf('const fee = cur.feeBreakdown || null');
  assert.ok(idx > 0, '应有 fee = cur.feeBreakdown || null');
  const seg = SKEL.slice(idx, idx + 2500);
  assert.ok(seg.includes("forEach(function (k) { paint(el, k, '—'); });"), 'null 分支应把 fee 字段 paint 成 —');
  assert.ok(!seg.includes('Number(null)'), '不能把 null 当 0 算');
});

test('T1 · 取费不影响既有 amountTotal / segments 展示（P1）', () => {
  // 既有四段渲染仍在（seg-basic 等）
  for (const k of ['seg-basic', 'seg-material', 'seg-labor', 'seg-other']) {
    assert.ok(SKEL.includes(k), `既有 ${k} 展示应保留`);
  }
  assert.ok(SKEL.includes('四段之和'), '既有金额构成恒等校验应保留');
});

test('T1 · 取费卡片在「金额构成」之后、「审批流」之前（屏 32 顺序）', () => {
  const iSeg = HTML.indexOf('data-ov="seg-other"');
  const iFee = HTML.indexOf('取费明细');
  const iAp = HTML.indexOf('data-ov="ap-head"');
  assert.ok(iSeg > 0 && iFee > 0 && iAp > 0, '三个锚点都应存在');
  assert.ok(iSeg < iFee, '取费明细应在金额构成之后');
  assert.ok(iFee < iAp, '取费明细应在审批流之前');
});

/* ---------- ③ s32Loading 也把 fee 字段设加载中 ---------- */
test('T1 · s32Loading 把 fee 字段也设成「加载中…」', () => {
  const idx = SKEL.indexOf('function s32Loading');
  // 按函数边界截（到函数结束的「\n}」），不要固定 700 字符——加别的字段会把它截短
  const end = SKEL.indexOf('\n}', idx);
  const seg = SKEL.slice(idx, end + 2);
  for (const k of ['fee-head', 'fee-management', 'fee-profit', 'fee-fee', 'fee-tax', 'fee-total', 'fee-grand']) {
    assert.ok(seg.includes("'" + k + "'"), `s32Loading 应包含 ${k}`);
  }
  assert.ok(seg.includes("s32-fee-err"), 's32Loading 应清 fee 错误提示');
});

/* ---------- ④ 沙箱里调 s32Loading 可执行（不报错） ---------- */
test('T1 · s32Loading 在沙箱中可执行（DOM 桩）', () => {
  const { fn } = loadSkeleton();
  const f = fn('s32Loading');
  assert.equal(typeof f, 'function');
  // 构造最小 el：querySelector 返回带 innerHTML 的 box；getElementById 走 $ 之外
  const boxes = {};
  const el = {
    querySelector: (sel) => {
      const m = /data-ov="([^"]+)"/.exec(sel);
      if (m) {
        if (!boxes[m[1]]) boxes[m[1]] = { innerHTML: '' };
        return boxes[m[1]];
      }
      return null;
    },
  };
  // s32Loading 里还有 $('#s32-err', el) —— $ 是 root.querySelector('#s32-err')
  assert.doesNotThrow(() => f(el));
});

/* ---------- ⑤ 真实渲染：renderBooks 渲染 feeBreakdown 六项（设计稿示例值） ---------- */
function makeBoxEl() {
  const boxes = {};
  const get = (sel) => (boxes[sel] || (boxes[sel] = { innerHTML: '', textContent: '', hidden: false }));
  return {
    boxes,
    el: { querySelector: (sel) => get(sel), querySelectorAll: () => [] },
    read: (k) => (boxes['[data-ov="' + k + '"]'] || {}).innerHTML,
  };
}

test('T1 · renderBooks 渲染 feeBreakdown → 管理5888/利润8243/规费2355/税金11870/取费合计28356/最终146116', () => {
  const { fn, evalIn } = loadSkeleton();
  const { el, read } = makeBoxEl();
  const books = [{
    id: 'b1', version: 1, bookNo: 'BK-1', status: 'PENDING', statusLabel: '待确认',
    area: 128, tierKey: 'standard', amountTotal: 117760,
    segments: { basic: 16486, material: 58880, labor: 50637, other: 8243 },
    feeBreakdown: { management: 5888, profit: 8243, fee: 2355, tax: 11870, feeTotal: 28356, grandTotal: 146116 },
    approval: {}, nextStep: null,
  }];
  evalIn('S32_BOOKS = ' + JSON.stringify(books) + '; S32_WINS = []; S32_WIN = "eng_budget";');
  fn('renderBooks')(el);
  assert.ok(read('fee-management').includes('5,888'), '管理费应显示 ¥5,888');
  assert.ok(read('fee-profit').includes('8,243'), '利润应显示 ¥8,243');
  assert.ok(read('fee-fee').includes('2,355'), '规费应显示 ¥2,355');
  assert.ok(read('fee-tax').includes('11,870'), '税金应显示 ¥11,870');
  assert.ok(read('fee-total').includes('28,356'), '取费合计应显示 ¥28,356');
  assert.ok(read('fee-grand').includes('146,116'), '最终总额应显示 ¥146,116');
  assert.ok(read('fee-head').includes('只读'), 'fee-head 应标「只读」');
});

test('T1 · feeBreakdown 为 null（非白名单被裁）→ 六项显示「—」，不是 ¥0', () => {
  const { fn, evalIn } = loadSkeleton();
  const { el, read } = makeBoxEl();
  const books = [{
    id: 'b1', version: 1, bookNo: 'BK-1', status: 'PENDING', statusLabel: '待确认',
    area: 128, tierKey: 'standard', amountTotal: 117760,
    segments: { basic: 16486, material: 58880, labor: 50637, other: 8243 },
    feeBreakdown: null, approval: {}, nextStep: null,
  }];
  evalIn('S32_BOOKS = ' + JSON.stringify(books) + '; S32_WINS = []; S32_WIN = "eng_budget";');
  fn('renderBooks')(el);
  for (const k of ['fee-management', 'fee-profit', 'fee-fee', 'fee-tax', 'fee-total', 'fee-grand']) {
    assert.equal(read(k), '<span class="num">—</span>', `${k} 应为 — 而不是 0`);
  }
});
