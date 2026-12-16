#!/usr/bin/env node
/**
 * 屏级「加载中按钮禁用态」检查（只读）
 *
 * 背景（2026-12-16）：
 *   O3 修复 s33UnsplitUsable 时发现：S33 的 s33Loading 没把按钮置灰，加载中按钮保留上次的
 *   「可点」状态（doSplit 拿旧 book 发 POST）。顺着查全屏，这是一类系统性风险：
 *   - 屏的 render 函数在 `mode !== 'ok'` 时 `return`（不重算按钮禁用），
 *   - 而 loading 函数又没把动作按钮置灰，
 *   - 于是「加载中」按钮仍保持上一次渲染的可点/禁用状态（stale state）。
 *
 * 判据：
 *   对每个「render 在 mode!==ok 时早退」的屏：
 *     A) 它的 loading 函数里是否出现 `.disabled =`（置灰动作按钮）？
 *        未出现 → 报告「loading 未置灰」（疑似 stale 可点）。
 *     B) 是否在 loading 时主内容仍可见（`SetVisible(el, false, true)`）？
 *        可见 → 按钮会被用户看到，风险为高；不可见（隐藏）→ 风险为低。
 *     C) 该屏在 index.html 里是否有非 reload 的 <button id="sxx-...">（动作按钮）？
 *        有 → 受影响；没有 → 低风险。
 *
 * 说明：
 *   - 只读扫描 public/v2/skeleton.js + index.html，不改任何代码。
 *   - 属「可选审计工具」：加入 verify 需先确认零发现或已修完。
 *
 * 用法：
 *   node scripts/check_loading_button_disabled_20261216.mjs
 *   node scripts/check_loading_button_disabled_20261216.mjs --json
 * 也可 import：analyze(skeletonSrc, indexHtml) → { results, problems, ok }
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SKELETON = path.join(ROOT, 'public', 'v2', 'skeleton.js');
const INDEX = path.join(ROOT, 'public', 'v2', 'index.html');

/**
 * 分析「加载中按钮禁用态」。
 * @param {string} skeletonSrc public/v2/skeleton.js 的源码
 * @param {string} indexHtml   public/v2/index.html 的源码
 */
export function analyze(skeletonSrc, indexHtml) {
  const src = String(skeletonSrc || '').replace(/\r\n/g, '\n');
  const html = String(indexHtml || '').replace(/\r\n/g, '\n');

  /** 取某个屏（data-screen="12"）里所有 <button id="s12-..." > 的 id（排除 reload） */
  function actionButtonsOf(screen) {
    const code = screen.replace(/^S/, ''); // S12 → 12
    const secRe = new RegExp(`<section[^>]*data-screen="${code}"[^>]*>[\\s\\S]*?</section>`);
    const m = secRe.exec(html);
    if (!m) return [];
    return [...m[0].matchAll(/<button[^>]*id="([^"]+)"/g)]
      .map((x) => x[1])
      .filter((id) => !/-reload$/.test(id));
  }

  /** 截取某个 `function name(` 的函数体（花括号配平） */
  function bodyOf(name) {
    const start = src.search(new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`));
    if (start < 0) return null;
    let i = src.indexOf('{', start);
    if (i < 0) return null;
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      const ch = src[j];
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return src.slice(i, j + 1);
      }
    }
    return null;
  }

  /** 找所有「render 里 mode !== 'ok' 时早退」的屏（S12 / S33 / S40 …） */
  function screensWithEarlyReturn() {
    const out = new Set();
    const re = /if\s*\(\s*([A-Z][A-Za-z0-9_]*)\.mode\s*!==\s*'ok'\s*\)/g;
    let m;
    while ((m = re.exec(src))) out.add(m[1]);
    return [...out].sort();
  }

  /** loading 函数名：把 S33 → s33Loading */
  function loadingFnOf(screen) {
    const n = screen.slice(1);
    return `s${n.toLowerCase()}Loading`;
  }

  /** 该屏的 setVisible 函数（S33 → s33SetVisible） */
  function setVisibleOf(screen) {
    const n = screen.slice(1);
    return `s${n.toLowerCase()}SetVisible`;
  }

  function loadingShowsMain(screen) {
    const fn = setVisibleOf(screen);
    if (!fn || !bodyOf(fn)) return false;
    // loading 时若调用 SetVisible(el, false, true) → perm 隐藏、main 显示（按钮可见）
    return new RegExp(`${fn}\\(\\s*el\\s*,\\s*false\\s*,\\s*true\\s*\\)`).test(src);
  }

  const results = [];
  for (const screen of screensWithEarlyReturn()) {
    const lf = loadingFnOf(screen);
    const lb = bodyOf(lf);
    if (!lb) continue;
    // 置灰的两种写法都算：
    //   ① 内联 `.disabled =`（S33 那种、及本检查器自检的夹具）
    //   ② 调用公共助手 `loadingBtnsSet(el, [...])`（2026-12-16 为 8 屏修复抽出；
    //      实现里同样是 .disabled = true，见 skeleton.js 的 loadingBtnsSet）
    const hasDisable = /\.disabled\s*=/.test(lb) || /loadingBtnsSet\s*\(/.test(lb);
    const mainVisible = loadingShowsMain(screen);
    const actionButtons = actionButtonsOf(screen);
    results.push({ screen, loadingFn: lf, hasDisable, mainVisible, actionButtons });
  }

  // 高风险 = loading 未置灰 + main 可见 + 确实有动作按钮（不只是 reload）
  const isProblem = (r) => !r.hasDisable && r.mainVisible && r.actionButtons.length > 0;
  const problems = results.filter(isProblem);
  const ok = results.filter((r) => !isProblem(r));

  return { results, problems, ok };
}

// ---- CLI ----
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const src = fs.readFileSync(SKELETON, 'utf8');
  const html = fs.readFileSync(INDEX, 'utf8');
  const { results, problems, ok } = analyze(src, html);

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ results, problems, ok }, null, 2));
    process.exit(problems.length ? 1 : 0);
  }

  console.log(`[检查] 屏级 loading 按钮禁用态 · 扫描 ${results.length} 个带 early-return 的屏`);
  console.log('');
  console.log('── 高风险（loading 主内容可见 + loading 未置灰 + 有动作按钮 → 按钮保留上次可点）──');
  if (!problems.length) console.log('  （无）');
  for (const p of problems) {
    console.log(`  ✗ ${p.screen} · ${p.loadingFn} 未置灰 · 按钮: ${p.actionButtons.join(', ')}`);
  }
  console.log('');
  console.log('── 低风险 / 已处理 ──');
  for (const r of ok) {
    const why = r.hasDisable ? '已置灰' : (r.actionButtons.length === 0 ? '无动作按钮（仅 reload）' : 'main 不可见（隐藏）');
    console.log(`  ✓ ${r.screen} · ${r.loadingFn} · ${why}`);
  }
  console.log('');
  console.log(`结论：高风险 ${problems.length} 个，已处理/低风险 ${ok.length} 个`);
  process.exit(problems.length ? 1 : 0);
}
