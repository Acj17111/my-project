/**
 * tests/test_md2pdf_cover_note_20270101.mjs · md2pdf 封面区（cover-note）回归
 *
 * 任务 T-PDF-COVER-NONKEY-20270101：让 PDF 与 html/docx 对齐——文档头引用块里的
 * 非键值段（现状提示 / 纪律声明 等）同时出现在
 *   ① 封面元信息区（cover_meta = front_meta[:4] 键值；cover_note = 非键值段）
 *   ② 正文 quote 块（既有 S['quote']，**未改动**）
 *
 * 【边界】本任务只改 scripts/md2pdf.py（+ 本测试文件）。**md2docx_batch.py 一行未动**
 *   ——由测试 D 用 sha1 指纹跨工具自证。
 *
 * 回归断言（直接调 md2pdf.md_to_flowables()，不落 PDF 文件、不走 reportlab build）：
 *   A · 封面区出现：flow 前几项有 cover_title / cover_meta / cover_note
 *   B · 正文 quote 仍在且不重复：'现状提示' 在 flow 里出现 2 次（cover_note + quote）
 *   C · 键值只进 cover_meta：cover_meta 不含非键值（现状提示），cover_note 不含键值
 *   D · md2docx_batch.py 的 quote 恢复逻辑指纹未变（与 test_md2docx 测试 H 同一常量）
 *
 * 运行：node --test tests/test_md2pdf_cover_note_20270101.mjs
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
const MD2PDF = path.join(ROOT, 'scripts', 'md2pdf.py');
const MD2DOCX = path.join(ROOT, 'scripts', 'md2docx_batch.py');

/** 调 md2pdf.md_to_flowables() 并把每个 flowable 的 {name, text} 序列化为 JSON 返回。 */
function runFlow(mdText) {
  const tmpMd = path.join(os.tmpdir(), `md2pdf_cover_test_${Date.now()}_${Math.random().toString(16).slice(2)}.md`);
  fs.writeFileSync(tmpMd, mdText, 'utf8');
  try {
    const code = [
      'import sys, json',
      'sys.path.insert(0, r"' + path.join(ROOT, 'scripts').replace(/\\/g, '\\\\') + '")',
      'import md2pdf',
      'md = open(sys.argv[1], encoding="utf-8").read()',
      'flow = md2pdf.md_to_flowables(md, 500)',
      'out = []',
      'for f in flow:',
      '    st = getattr(f, "style", None)',
      '    nm = getattr(st, "name", "") if st else type(f).__name__',
      '    tx = str(getattr(f, "text", ""))',
      '    out.append({"name": nm, "text": tx})',
      'print(json.dumps(out, ensure_ascii=False))',
    ].join('\n');
    const raw = execFileSync('python', ['-c', code, tmpMd], { cwd: ROOT, encoding: 'utf8', timeout: 180000 });
    return JSON.parse(raw.trim().split(/\r?\n/).pop());
  } finally {
    try { fs.unlinkSync(tmpMd); } catch { /* ignore */ }
  }
}

const SAMPLE = [
  '# 封面显示测试文档',
  '',
  '> **编制**：张三',
  '> **唯一权威输入**：某文件',
  '>',
  '> **【现状提示】** 这段非键值内容要出现在封面 cover-note 与正文 quote 两处。',
  '',
  '正文。',
  '',
].join('\n');

test('A · 封面区出现：cover_title / cover_meta / cover_note 都在 flow 前部', () => {
  const flow = runFlow(SAMPLE);
  const head = flow.slice(0, 8).map((x) => x.name);
  assert.ok(head.includes('cover_title'), '封面区应有 cover_title');
  assert.ok(head.includes('cover_meta'), '封面区应有 cover_meta（键值）');
  assert.ok(head.includes('cover_note'), '封面区应有 cover_note（非键值段）');
  assert.equal(flow.filter((x) => x.name === 'cover_note' && x.text.includes('这段非键值内容')).length, 1, 'cover_note 恰好 1 次且含该内容');
});

test('B · 正文 quote 仍在且不重复：该内容在 flow 里出现 2 次（cover_note + quote）', () => {
  const flow = runFlow(SAMPLE);
  const allWith = flow.filter((x) => x.text.includes('这段非键值内容'));
  assert.equal(allWith.length, 2, `该内容应出现 2 次（封面 + 正文），实际 ${allWith.length} 次`);
  const quoteHits = flow.filter((x) => x.name === 'quote' && x.text.includes('这段非键值内容'));
  assert.equal(quoteHits.length, 1, '正文 quote 块必须仍然包含该内容（不得搬走）');
});

test('C · 键值只进 cover_meta：非键值不混进 cover_meta', () => {
  const flow = runFlow(SAMPLE);
  const meta = flow.find((x) => x.name === 'cover_meta');
  assert.ok(meta, '必须有 cover_meta');
  assert.ok(meta.text.includes('编制'), 'cover_meta 应含键值「编制」');
  assert.ok(!meta.text.includes('这段非键值内容'), '非键值内容不得混进 cover_meta');
  const note = flow.find((x) => x.name === 'cover_note');
  assert.ok(note && !note.text.includes('编制'), 'cover_note 不应含键值字段「编制」');
});

test('D · md2docx_batch.py 的 quote 恢复逻辑指纹未变（本任务未碰 md2docx）', () => {
  const KEY = '879fcd251b52cc0a02853247c19dce9b93f12f63';
  const src = fs.readFileSync(MD2DOCX, 'utf8');
  const i1 = src.indexOf('rest_parts = []');
  const marker = "blocks.append(('quote', ' '.join(rest_parts)))";
  const i2 = src.indexOf(marker) + marker.length;
  assert.ok(i1 > 0 && i2 > i1, '必须能定位 md2docx 的 quote 恢复段');
  const actual = crypto.createHash('sha1').update(src.slice(i1, i2)).digest('hex');
  assert.equal(actual, KEY, 'md2docx 的 quote 恢复逻辑指纹必须与基线一致——本任务不得改动 md2docx_batch.py');
});

test('E · 非文档头引用块（正文引用块）不被误当封面元信息', () => {
  // 文档头是表格、引用块在正文中（类比 AI预算员_P2P3 问题清单）→ 不应生成封面区
  const md = [
    '# 正文引用块文档',
    '',
    '| 项 | 内容 |',
    '|---|---|',
    '| 日期 | 2026-12-10 |',
    '',
    '## 一节标题',
    '',
    '> 这是正文里的引用块，不是文档头元信息。',
    '',
    '正文。',
    '',
  ].join('\n');
  const flow = runFlow(md);
  const names = flow.slice(0, 3).map((x) => x.name);
  assert.ok(!names.includes('cover_title'), '正文引用块不得被误当文档头元信息生成封面');
});
