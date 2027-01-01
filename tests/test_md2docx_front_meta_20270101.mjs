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
 *   · 封面元信息区（`<p class="cover-meta">`）只渲染 front_meta[:4] 的键值，**不承载
 *     非键值段**；非键值段自 T-COVER-NONKEY-20270101 起另起独立容器 `<p class="cover-note">`
 *     （读 front_rest，与 cover-meta 并列），见「F · 封面元信息区显示非键值内容」。
 *   · **与封面渲染分支互不干扰（边界约定，2027-01-01 固定）**：
 *     - 封面分支（`if front_meta:` 那段 `<section role="cover">`）只管 cover-meta（键值）
 *       与 cover-note（非键值，T-COVER-NONKEY 新增）；本处只管「非键值内容不丢 → 正文
 *       quote 块」。两者互不调用、互不改写。
 *     - 「从封面元信息区显示」已作为**独立任务**完成（T-COVER-NONKEY-20270101）：只改
 *       封面渲染分支（新增 cover-note 读 front_rest）+ 补测试 F/G；**未动本处的
 *       rest_parts / quote 输出**（指纹由测试 H 锁定）。
 *     - 反向：修本处时**不要**把内容挪进 cover 或 cover-meta（会让正文不再出现该段）。
 *     - 该约定同时写在 `md2docx_batch.py` 的两个位置（封面分支 + 引用块分支），
 *       并由本测试文件断言锁住（见「E · 互不干扰」+「H · quote 恢复逻辑指纹锁定」）。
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
import crypto from 'node:crypto';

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

test('E · 互不干扰：非键值内容出现在正文 quote，不出现于封面 cover-meta', () => {
  // 边界约定（2027-01-01 固定）：quote 恢复逻辑与封面渲染分支互不干扰——
  // 非键值内容只进正文 quote，封面 cover-meta 只放 front_meta[:4] 键值。
  const md = [
    '# 边界测试文档',
    '',
    '> **编制**：张三',
    '> **辅助参考**：某文件',
    '>',
    '> **【现状提示】** 只能出现在正文 quote 块的标记句。',
    '',
    '正文。',
    '',
  ].join('\n');
  const html = convertHtml(md);

  // 1) 正文 quote 块里有它（恢复生效）
  const quoteSeg = (html.match(/<p class="quote">[\s\S]*?<\/p>/g) || []).join('\n');
  assert.ok(quoteSeg.includes('只能出现在正文 quote 块的标记句'), '非键值内容必须在正文 quote 块中出现');

  // 2) 封面 cover-meta 里没有它（不越界到封面）
  const coverSeg = (html.match(/<p class="cover-meta">[\s\S]*?<\/p>/g) || []).join('\n');
  assert.ok(!coverSeg.includes('只能出现在正文 quote 块的标记句'), '非键值内容不得出现在 cover-meta（封面元信息区）');

  // 3) 源码两个位置都记了边界约定（防注释被误删）
  //    封面渲染段 = 从「# 封面」注释到 '</section>'（不含 TOC 的 cover）之间的那段
  const coverStart = SRC.indexOf('# 封面');
  const coverEnd = SRC.indexOf("parts.append('</section>')", coverStart);
  const coverNote = SRC.slice(coverStart, coverEnd);
  assert.ok(coverNote.length > 0, '封面渲染段必须可定位');
  assert.ok(/互不干扰/.test(coverNote), '封面渲染分支必须保留「互不干扰」边界约定注释');
  assert.ok(/独立任务/.test(coverNote), '封面渲染分支必须写明「从封面显示 = 独立任务」');
  const quoteIdx = SRC.indexOf('rest_parts = []');   // 定位到真正的逻辑行（不是注释里提到的 rest_parts）
  const quoteNote = SRC.slice(Math.max(0, quoteIdx - 3000), quoteIdx);
  assert.ok(/互不干扰/.test(quoteNote), 'quote 恢复分支必须保留「互不干扰」边界约定注释');
});

test('F · 封面元信息区显示非键值内容（T-COVER-NONKEY-20270101）', () => {
  // 独立任务：封面分支新增 cover-note 容器，读 front_rest 渲染非键值段。
  const md = [
    '# 封面显示测试',
    '',
    '> **编制**：张三',
    '> **辅助参考**：某文件',
    '>',
    '> **【现状提示】** 这段内容要出现在封面 cover-note 容器里。',
    '',
    '正文。',
    '',
  ].join('\n');
  const html = convertHtml(md);

  // 1) 封面 section 里出现 cover-note，且含该文本
  const coverSec = (html.match(/<section role="cover">[\s\S]*?<\/section>/) || [''])[0];
  assert.ok(/class="cover-note"/.test(coverSec), '封面 section 必须渲染 <p class="cover-note">');
  assert.ok(coverSec.includes('这段内容要出现在封面 cover-note 容器里'), '非键值内容必须出现在封面 cover-note 容器里');

  // 2) 不得塞进 cover-meta（兼容既有断言 E · 互不干扰）
  const metaM = coverSec.match(/<p class="cover-meta">[\s\S]*?<\/p>/);
  if (metaM) {
    assert.ok(!metaM[0].includes('这段内容要出现在封面 cover-note 容器里'), '非键值内容不得写进 cover-meta');
  }
});

test('G · 正文 quote 仍在且不重复（封面显示 ≠ 搬走，互不干扰）', () => {
  const md = [
    '# 不重复测试',
    '',
    '> **编制**：张三',
    '>',
    '> **【现状提示】** 唯一标记句 ZZZ-QUOTE-ONLY。',
    '',
    '正文。',
    '',
  ].join('\n');
  const html = convertHtml(md);

  // 1) 正文 quote 里仍然有它（恢复未受影响）
  const quoteSeg = (html.match(/<p class="quote">[\s\S]*?<\/p>/g) || []).join('\n');
  assert.ok(quoteSeg.includes('ZZZ-QUOTE-ONLY'), '正文 quote 块必须仍然包含该内容（不得搬走）');

  // 2) 出现在两个容器（封面 cover-note + 正文 quote）各一次 → 不丢、不重复
  const coverCount = (html.match(/<p class="cover-note">[\s\S]*?<\/p>/g) || []).filter((s) => s.includes('ZZZ-QUOTE-ONLY')).length;
  const quoteCount = (html.match(/<p class="quote">[\s\S]*?<\/p>/g) || []).filter((s) => s.includes('ZZZ-QUOTE-ONLY')).length;
  assert.equal(coverCount, 1, 'cover-note 恰好 1 次');
  assert.equal(quoteCount, 1, '正文 quote 恰好 1 次');
  assert.equal(html.split('ZZZ-QUOTE-ONLY').length - 1, 2 + (html.match(/<p class="cover-note">/) ? 0 : 0), '全文该标记句共 2 处（cover-note + quote）');
});

test('H · quote 恢复逻辑指纹锁定（本任务不得改动引用块恢复段）', () => {
  // 指纹区间：从 `rest_parts = []` 到 `blocks.append(('quote', ' '.join(rest_parts)))` 结尾
  // 该区间一旦被改动（增删改 rest_parts 的收集/quote 输出）指纹即变；本任务（封面显示）
  // 只读 rest_parts，不得触碰这一区间。
  const KEY = '879fcd251b52cc0a02853247c19dce9b93f12f63';
  const i1 = SRC.indexOf('rest_parts = []');
  const marker = "blocks.append(('quote', ' '.join(rest_parts)))";
  const i2 = SRC.indexOf(marker) + marker.length;
  assert.ok(i1 > 0 && i2 > i1, '必须能定位 quote 恢复逻辑区间');
  const seg = SRC.slice(i1, i2);
  const actual = crypto.createHash('sha1').update(seg).digest('hex');
  assert.equal(actual, KEY, 'quote 恢复逻辑区间（rest_parts 收集 + blocks.append quote）指纹必须与基线一致——本任务不得改动它');
});
