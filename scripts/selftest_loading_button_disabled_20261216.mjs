#!/usr/bin/env node
/**
 * scripts/selftest_loading_button_disabled_20261216.mjs
 * check_loading_button_disabled_20261216.mjs 的自检（反向验证）
 *
 * 为什么是「反向验证」而不是只跑检查器：
 *   检查器只读扫描 skeleton.js + index.html。只跑一次看输出，不能证明判据正确 ——
 *   得造「有问题的屏」和「没问题的屏」两类夹具，断言检查器分别报与不报。
 *
 * 做法：直接 import 检查器的 analyze()，喂手写的 fixture 字符串（不碰真实仓库）。
 *   正向：loading 未置灰 + main 可见 + 有动作按钮 → 必报 problems
 *   负向：loading 已置灰 / 无动作按钮 / main 不可见 → 不报
 *
 * 退出码：0 全部通过；1 有断言不通过；2 环境问题
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze } from './check_loading_button_disabled_20261216.mjs';

const EXPECT_PASS = 'selftest:loading-button-disabled';

const passes = [];
const failures = [];
function check(ok, label, detail = '') {
  if (ok) { passes.push(label); return; }
  failures.push(detail ? `${label} —— ${detail}` : label);
}

/* ---- 夹具：仿 skeleton.js / index.html 的最小片段 ---- */

// 屏 A：render 早退 + loading 未置灰 + main 可见 + 有动作按钮 → 高风险
const SK_A = `
function renderSA(el) { if (S90.mode !== 'ok') return; const b=$('#sa-go', el); b.disabled=false; }
function s90Loading(el) { S90.mode='loading'; s90SetVisible(el, false, true); }
function s90SetVisible(el, p, m) { const a=$('#sa-main',el); if(a)a.hidden=!m; }
`;
const HTML_A = `<section data-screen="90"><button type="button" id="sa-go">执行</button><button type="button" id="sa-reload">刷新</button></section>`;

// 屏 B：loading 已置灰 → 不应报
const SK_B = `
function renderSB(el) { if (S91.mode !== 'ok') return; const b=$('#sb-go', el); b.disabled=false; }
function s91Loading(el) { S91.mode='loading'; s91SetVisible(el, false, true); const b=$('#sb-go',el); if(b) b.disabled=true; }
function s91SetVisible(el, p, m) { const a=$('#sb-main',el); if(a)a.hidden=!m; }
`;
const HTML_B = `<section data-screen="91"><button type="button" id="sb-go">执行</button></section>`;

// 屏 C：无动作按钮（只有 reload）→ 不应报
const SK_C = `
function renderSC(el) { if (S92.mode !== 'ok') return; }
function s92Loading(el) { S92.mode='loading'; s92SetVisible(el, false, true); }
function s92SetVisible(el, p, m) { const a=$('#sc-main',el); if(a)a.hidden=!m; }
`;
const HTML_C = `<section data-screen="92"><button type="button" id="sc-reload">刷新</button></section>`;

// 屏 D：main 不可见（隐藏）→ 不应报
const SK_D = `
function renderSD(el) { if (S93.mode !== 'ok') return; }
function s93Loading(el) { S93.mode='loading'; s93SetVisible(el, false, false); }
function s93SetVisible(el, p, m) { const a=$('#sd-main',el); if(a)a.hidden=!m; }
`;
const HTML_D = `<section data-screen="93"><button type="button" id="sd-go">执行</button></section>`;

/* ---- 跑断言 ---- */
try {
  const rA = analyze(SK_A, HTML_A);
  check(rA.problems.length === 1 && rA.problems[0].screen === 'S90',
    '正向：loading 未置灰 + main 可见 + 有动作按钮 → 报为高风险', JSON.stringify(rA.problems));
  check(rA.problems[0] && rA.problems[0].actionButtons.includes('sa-go'),
    '正向：报告按钮里含 sa-go（排除 sa-reload）', JSON.stringify(rA.problems[0] && rA.problems[0].actionButtons));
  check(rA.problems[0] && !rA.problems[0].actionButtons.includes('sa-reload'),
    '正向：-reload 按钮不算动作按钮');

  const rB = analyze(SK_B, HTML_B);
  check(rB.problems.length === 0, '负向：loading 已置灰 → 不报', JSON.stringify(rB.problems));

  const rC = analyze(SK_C, HTML_C);
  check(rC.problems.length === 0, '负向：无动作按钮（仅 reload）→ 不报', JSON.stringify(rC.problems));

  const rD = analyze(SK_D, HTML_D);
  check(rD.problems.length === 0, '负向：main 不可见（隐藏）→ 不报', JSON.stringify(rD.problems));

  // 屏 E：用公共助手 loadingBtnsSet 置灰（2026-12-16 8 屏修复的写法）→ 也应识别为「已置灰」
  const SK_E = `
function renderSE(el) { if (S94.mode !== 'ok') return; }
function s94Loading(el) { S94.mode='loading'; s94SetVisible(el, false, true); loadingBtnsSet(el, ['#s94-go']); }
function s94SetVisible(el, p, m) { const a=$('#s94-main',el); if(a)a.hidden=!m; }
`;
  const HTML_E = `<section data-screen="94"><button type="button" id="s94-go">执行</button></section>`;
  const rE = analyze(SK_E, HTML_E);
  check(rE.problems.length === 0, '正向：loading 用 loadingBtnsSet 置灰 → 视为已处理、不报', JSON.stringify(rE.problems));
} catch (e) {
  console.error(EXPECT_PASS + ' 异常：', e && e.stack || e);
  process.exit(2);
}

console.log(`[${EXPECT_PASS}] ${passes.length} 通过 / ${failures.length} 失败`);
for (const p of passes) console.log('  ✓ ' + p);
for (const f of failures) console.log('  ✗ ' + f);
process.exit(failures.length ? 1 : 0);
