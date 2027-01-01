/**
 * tests/test_md2docx_front_meta_20270101.mjs · md2docx_batch.py front_meta 分支回归
 *
 * 缺陷（2027-01-01 修）：scripts/md2docx_batch.py 的「文档头引用块」分支里，旧实现只在
 * `if not front_meta:` 时 append quote 块 —— 只要文档头引用块里抽到 ≥1 条 `**键**：值`，
 * 整块其余内容（现状提示 / 纪律声明 / 对齐状态等）就既不进 front_meta 也不进 blocks，
 * 在 docx/HTML 里永久消失（实测 docs/phase1_product_20261205_v1.md 的「现状提示」段
 * 改前就丢）。
 *
 * 回归断言（直接跑 md2docx_batch.convert()，纯 HTML 生成，不依赖 editor_sdk）：
 *   A · 头部引用块含「键：值」+ 非键值段 → 非键值内容必须出现在输出 HTML 的 quote 块里
 *   B · 头部引用块只有非键值（无键值对）→ 整块按 quote 输出（与旧行为一致，不能回退）
 *   C · 修复后源码里不再有「抽到键值就整块丢」的旧逻辑（`if not front_meta:` 后不得只跟
 *       blocks.append 一项而无 rest_parts 分支）
 *
 * 本次改动边界（只修「吞内容」一件事，不做别的）：
 *   · 恢复位置 = 正文 quote 块（`<p class="quote">`），与 phase1_architecture 的头部
 *     引用块展示逻辑一致：该文档头部没有 `**键**：值` 形式 → 走 `not front_meta` 分支
 *     → 整块按正文 quote 输出；本修法让含键值对的文档（phase1_product）在正文里也
 *     出现同样的 quote 块，两类文档头部呈现方式统一。
 *   · 封面元信息区（`<p class="cover-meta">`）仍只渲染 front_meta[:4] 的键值，**不承载
 *     非键值段**。若未来要让非键值内容从封面区显示，属另一种实现方式（改封面渲染分支），
 *     不在本次修改范围。
 *   · 限制：quote 块内多条 part 以 `' '.join` 拼成一段；part 切分口径为
 *     `\s*[｜|]\s*|\s{2,}`（与 front_meta 抽键值同源），单空格中文长句不会被误切。
 *
 * 运行：node --test tests/test_md2docx_front_meta_20270101.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'md2docx_batch.py');
const SRC = fs.readFileSync(SCRIPT, 'utf8');

/** 调 md2docx_batch.convert() 生成 HTML 并返回其文本（临时 md，跑完删 html）。 */
function convertHtml(mdText) {
  const tmpMd = path.join(os.tmpdir(), `front_meta_test_${Date.now()}_${Math.random().toString(16).slice(2)}.md`);
  fs.writeFileSync(tmpMd, mdText, 'utf8');
  try {
    const code = [
      'import sys',
      'sys.path.insert(0, r"' + path.join(ROOT, 'scripts').replace(/\\/g, '\\\\') + '")',
      'import md2docx_batch as m',
      'hp, t = m.convert(sys.argv[1])',
      'print(hp)',
    ].join('\n');
    const out = execFileSync('python', ['-c', code, tmpMd], { cwd: ROOT, encoding: 'utf8', timeout: 180000 });
    const hp = out.trim().split(/\r?\n/).pop();
    const html = fs.readFileSync(hp, 'utf8');
    try { fs.unlinkSync(hp); } catch { /* ignore */ }
    return html;
  } finally {
    try { fs.unlinkSync(tmpMd); } catch { /* ignore */ }
  }
}

test('A · 头部引用块含键值对 + 非键值段：非键值内容不得丢失', () => {
  const md = [
    '# 测试文档',
    '',
    '> **编制**：张三',
    '> **唯一权威输入**：某文档',
    '>',
    '> **【现状提示】** 这段引用块里的非键值内容必须保留。',
    '> 第二行现状说明。',
    '',
    '正文。',
    '',
  ].join('\n');
  const html = convertHtml(md);
  assert.ok(html.includes('现状提示'), '非键值段「现状提示」必须在 HTML 中出现');
  assert.ok(html.includes('这段引用块里的非键值内容必须保留'), '非键值段正文必须出现');
  assert.ok(html.includes('第二行现状说明'), '非键值段第二行必须出现');
  assert.ok(/<p class="quote">[^<]*<strong>【现状提示】/.test(html) || html.includes('class="quote"'), '非键值段应以 quote 块输出');
});

test('B · 头部引用块无键值对：整块按 quote 输出（旧行为不回退）', () => {
  const md = [
    '# 纯引用文档',
    '',
    '> 这是一个纯引用块，没有任何键值对，必须整块保留。',
    '',
    '正文。',
    '',
  ].join('\n');
  const html = convertHtml(md);
  assert.ok(html.includes('纯引用块'), '整块 quote 内容必须出现');
});

test('C · 源码不再含「抽到键值就整块丢」的旧逻辑', () => {
  const seg = SRC.slice(SRC.indexOf('# 引用块'), SRC.indexOf('# 普通段落'));
  assert.ok(seg.includes('rest_parts'), '必须保留 rest_parts 分支（非键值内容按 quote 输出）');
  assert.ok(/if\s+rest_parts\s*:/.test(seg), '必须有 if rest_parts: 的 quote 输出分支');
  const legacy = /for part in re\.split.*\n\s+mm = re\.match.*\n\s+if mm:\n\s+front_meta\.append.*\n\s+if not front_meta:\n\s+blocks\.append\(\('quote', text\)\)/;
  assert.ok(!legacy.test(seg), '旧的「抽到键值就整块不输出 quote」逻辑必须已移除');
});

test('D · 真实文档 phase1_product 的「现状提示」段在 HTML 中可见', () => {
  const docPath = path.join(ROOT, 'docs', 'phase1_product_20261205_v1.md');
  if (!fs.existsSync(docPath)) return; // 文档不在则跳过（不引入硬依赖）
  const md = fs.readFileSync(docPath, 'utf8');
  const html = convertHtml(md);
  assert.ok(html.includes('现状提示'), 'phase1_product 的现状提示段必须在 HTML 中出现');
  assert.ok(html.includes('30 组 / 107 账号 / 270 档案'), 'D2 写的当前真实基线必须在 HTML 中出现');
});
