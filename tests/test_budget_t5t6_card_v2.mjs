/**
 * T5/T6 前端卡片（屏 33 只读）测试
 *
 * T5 · 条目级 AI 生成（source:'ai'）：统计条目 source 分布（tier_default / manual / ai）
 * T6 · 跨外部勾稽（measuredQty + C13 偏差）：C13 来自 checks.items（C13:material 等）
 *
 * 覆盖：
 *   ① index.html 屏 33 有「条目级 AI 生成」「跨外部勾稽」两张卡片 + 占位
 *   ② skeleton.js 有 4 个纯函数（s33GenHeadHtml/s33GenRowsHtml/s33TakeoffHeadHtml/s33TakeoffRowsHtml）
 *   ③ 纯函数行为：AI 条目计数、source 分布、C13 超阈红/在阈绿、未量测、未加载
 *   ④ loadSplit 调 /books/{id}/items；s33Loading 清 items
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

/* ---------- ① index.html 两张卡片 ---------- */
test('T5/T6 · index.html 屏 33 有「条目级 AI 生成」「跨外部勾稽」卡片与占位', () => {
  assert.ok(HTML.includes('条目级 AI 生成'), '应有「条目级 AI 生成」卡片');
  assert.ok(HTML.includes('跨外部勾稽'), '应有「跨外部勾稽」卡片');
  for (const k of ['s33-gen-head', 's33-takeoff-head', 's33-gen', 's33-takeoff', 's33-gen-err', 's33-takeoff-err']) {
    assert.ok(HTML.includes(k), `应有占位/容器 ${k}`);
  }
  // 只读：两张卡片不含输入控件
  const i0 = HTML.indexOf('条目级 AI 生成');
  const block = HTML.slice(i0, HTML.indexOf('发送清单给供应商', i0));
  assert.ok(!/<input|<textarea|<select/i.test(block), 'T5/T6 卡片应为只读，不含可编辑控件');
});

/* ---------- ② skeleton.js 纯函数 + 加载 ---------- */
test('T5/T6 · skeleton.js 有 4 个纯函数 + loadSplit 取 items', () => {
  for (const f of ['s33GenHeadHtml', 's33GenRowsHtml', 's33TakeoffHeadHtml', 's33TakeoffRowsHtml']) {
    assert.ok(SKEL.includes('function ' + f), `应有纯函数 ${f}`);
  }
  assert.ok(SKEL.includes('/items'), 'loadSplit 应调 GET /books/{id}/items');
  assert.ok(SKEL.includes('S33.items'), '应保存 S33.items');
});

/* ---------- ③ 纯函数行为（沙箱） ---------- */
const { fn } = loadSkeleton();

test('T5 · s33GenHeadHtml：有 AI 条目→绿「AI N 条」；无→无 AI 条目；未加载→—', () => {
  const f = fn('s33GenHeadHtml');
  assert.ok(f([{ source: 'ai' }, { source: 'ai' }, { source: 'manual' }]).includes('AI 2 条'));
  assert.ok(f([{ source: 'tier_default' }]).includes('无 AI 条目'));
  assert.ok(f([]).includes('无 AI 条目'));
  assert.ok(f(null).includes('—'));
});

test('T5 · s33GenRowsHtml：按 source 统计（tier_default / manual / ai）+ 总数', () => {
  const f = fn('s33GenRowsHtml');
  const html = f([
    { source: 'tier_default' }, { source: 'tier_default' }, { source: 'manual' },
    { source: 'ai' }, { source: 'ai' }, { source: 'ai' },
  ]);
  assert.ok(html.includes('条目总数') && html.includes('6 条'), '总数 6');
  assert.ok(html.includes('档位模板（tier_default）') && html.includes('2 条'), 'tier_default 2');
  assert.ok(html.includes('人工录入（manual）') && html.includes('1 条'), 'manual 1');
  assert.ok(html.includes('AI 生成（source:ai）') && html.includes('3 条'), 'ai 3');
});

test('T5 · s33GenRowsHtml：未加载/空数组 → 空态提示', () => {
  const f = fn('s33GenRowsHtml');
  assert.ok(f(null).includes('未加载条目'));
  assert.ok(f([]).includes('该书暂无条目'));
});

test('T6 · s33TakeoffHeadHtml：C13 超阈→红；C13 全过→绿；无 C13→未量测', () => {
  const f = fn('s33TakeoffHeadHtml');
  assert.ok(f([{ code: 'C13:material', ok: false }]).includes('偏差超阈') && f([{ code: 'C13:material', ok: false }]).includes('tag red'));
  assert.ok(f([{ code: 'C13:material', ok: true }]).includes('项在阈内'));
  assert.ok(f([]).includes('未量测'));
  assert.ok(f(null).includes('未量测'));
});

test('T6 · s33TakeoffRowsHtml：有 C13 → 列明细；无 C13 → 未量测 + measuredQty 计数；未加载 → 提示', () => {
  const f = fn('s33TakeoffRowsHtml');
  const ck = [{ code: 'C13:material', label: '条目级·预算工程量与实测工程量偏差', ok: false, detail: '[材料清单] 超阈 1 条' }];
  const withC13 = f([], ck);
  assert.ok(withC13.includes('条目级·预算工程量与实测工程量偏差'), '应列 C13 label');
  assert.ok(withC13.includes('异常'), '应显示异常');

  const noC13 = f([{ measuredQty: 100 }, { measuredQty: 50 }, {}], []);
  assert.ok(noC13.includes('未量测'), '无 C13 应显示未量测');
  assert.ok(noC13.includes('2 条'), '应计 measuredQty 的条目数=2');

  const notLoaded = f(null, []);
  assert.ok(notLoaded.includes('未加载条目'), '未加载应提示');
});
