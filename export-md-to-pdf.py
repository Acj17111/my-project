#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""
Export the G0/S2-C administrator Markdown guide to a print-ready PDF.

Uses reportlab (per the PDF skill's "Create PDFs" path). Preserves:
  - heading hierarchy (# / ## / ###) with PDF bookmarks
  - tables (header repeat on page break, auto column widths, wrapped cells)
  - fenced code blocks (CJK/ASCII mixed fonts, syntax-neutral, wrapped)
  - numbered lists, block quotes, horizontal rules, bold and inline code
  - page header/footer with page numbers, A4 page size, PDF metadata

Source document contains NO embedded images, so no images are added or lost.

Usage:
  python export-md-to-pdf.py
  python export-md-to-pdf.py "<source.md>" "<output.pdf>"
"""

import hashlib
import io
import os
import re
import sys
import tempfile
from xml.sax.saxutils import escape as xml_escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    BaseDocTemplate, Frame, HRFlowable, PageTemplate, Paragraph,
    Spacer, Table, TableStyle,
)

BASE = r'D:\workbuddy\2026-11-13-19-31-51'
DEFAULT_MD = os.path.join(BASE, 'G0-S2C_AdminGuide_apply-s2c-failure-recovery_b04ca192_20261204_v1.md')
DEFAULT_PDF = os.path.join(BASE, 'G0-S2C_AdminGuide_apply-s2c-failure-recovery_b04ca192_20261204_v1.pdf')
FONT_DIR = r'C:\Windows\Fonts'

# ------------------------------------------------------------------ fonts
pdfmetrics.registerFont(TTFont('CN', os.path.join(FONT_DIR, 'msyh.ttc'), subfontIndex=0))
pdfmetrics.registerFont(TTFont('CNB', os.path.join(FONT_DIR, 'msyhbd.ttc'), subfontIndex=0))
pdfmetrics.registerFont(TTFont('MONO', os.path.join(FONT_DIR, 'consola.ttf')))
pdfmetrics.registerFontFamily('CN', normal='CN', bold='CNB', italic='CN', boldItalic='CNB')
pdfmetrics.registerFontFamily('CNB', normal='CNB', bold='CNB', italic='CNB', boldItalic='CNB')

# ------------------------------------------------------------------ layout
PAGE_W, PAGE_H = A4
LEFT_M = RIGHT_M = 18 * mm
TOP_M = 22 * mm
BOT_M = 20 * mm
AVAIL_W = PAGE_W - LEFT_M - RIGHT_M

C_TEXT = colors.HexColor('#222222')
C_HEAD = colors.HexColor('#1F3864')
C_MUTED = colors.HexColor('#666666')
C_LINE = colors.HexColor('#C9C9C9')
C_TABLE_HEAD = colors.HexColor('#EAEFF7')
C_TABLE_ALT = colors.HexColor('#F7F9FC')
C_CODE_BG = colors.HexColor('#F4F5F7')
C_QUOTE_BG = colors.HexColor('#F6F6F6')


def style(name, **kw):
    base = dict(fontName='CN', fontSize=9.3, leading=14.2, textColor=C_TEXT,
                alignment=TA_LEFT, wordWrap='CJK', spaceBefore=0, spaceAfter=0)
    base.update(kw)
    return ParagraphStyle(name, **base)


S_BODY = style('body', spaceAfter=4)
S_TITLE = style('title', fontName='CNB', fontSize=18, leading=24,
                textColor=C_HEAD, spaceAfter=10)
S_H1 = style('h1', fontName='CNB', fontSize=13.2, leading=18,
             textColor=C_HEAD, spaceBefore=13, spaceAfter=6, keepWithNext=1)
S_H2 = style('h2', fontName='CNB', fontSize=10.8, leading=15,
             textColor=C_HEAD, spaceBefore=9, spaceAfter=4, keepWithNext=1)
S_LIST = style('list', leftIndent=17, bulletIndent=3, bulletFontName='CNB',
               bulletFontSize=9.2, spaceAfter=3)
S_CELL = style('cell', fontSize=8.2, leading=11.2)
S_CELL_H = style('cellh', fontName='CNB', fontSize=8.2, leading=11.2)
S_CODE = style('code', fontSize=8.15, leading=11.3, backColor=C_CODE_BG,
               borderPadding=3, spaceBefore=0, spaceAfter=0)
S_QUOTE = style('quote', fontSize=9.0, leading=13.6, backColor=C_QUOTE_BG,
                borderPadding=4, textColor=colors.HexColor('#444444'))
S_HASHCELL = style('hashcell', fontSize=7.4, leading=10.2)

# ------------------------------------------------------------------ helpers
def esc(s):
    return xml_escape(s)


def inline(s):
    """Markdown inline -> reportlab paragraph XML."""
    s = s.replace('\\|', '|')
    pieces, last = [], 0
    for m in re.finditer(r'`([^`]+)`', s):
        pieces.append(('text', s[last:m.start()]))
        pieces.append(('code', m.group(1)))
        last = m.end()
    pieces.append(('text', s[last:]))
    out = []
    for kind, val in pieces:
        if kind == 'code':
            # Inline code may contain CJK placeholders such as <变更编号>.
            # MONO (Consolas) has no CJK glyphs, so switch fonts per run.
            out.append(''.join(
                '<font name="%s" size="8.1">%s</font>' %
                (f, esc(t).replace(' ', '&nbsp;'))
                for f, t in font_runs(val)))
        else:
            v = esc(val)
            v = re.sub(r'\*\*(.+?)\*\*', r'<b>\1</b>', v)
            out.append(v)
    return ''.join(out)


def font_runs(text):
    """Split a code line into runs so CJK uses CN and ASCII uses MONO."""
    runs, cur, buf = [], None, []
    for ch in text:
        f = 'CN' if ord(ch) > 127 else 'MONO'
        if f != cur:
            if buf:
                runs.append((cur, ''.join(buf)))
            cur, buf = f, [ch]
        else:
            buf.append(ch)
    if buf:
        runs.append((cur, ''.join(buf)))
    return runs


def code_line_xml(line):
    if not line:
        return '&nbsp;'
    return ''.join('<font name="%s">%s</font>' % (f, esc(t).replace(' ', '&nbsp;'))
                   for f, t in font_runs(line))


def split_table_row(line):
    s = line.strip()
    if s.startswith('|'):
        s = s[1:]
    if s.endswith('|'):
        s = s[:-1]
    ph = '\x00'
    s = s.replace('\\|', ph)
    return [c.strip().replace(ph, '\\|') for c in s.split('|')]


def is_align_row(cells):
    return bool(cells) and all(re.fullmatch(r':?-{3,}:?', c.strip()) for c in cells)


def calc_widths(rows, avail):
    n = max(len(r) for r in rows)
    score = [10.0] * n
    for r in rows:
        for i, c in enumerate(r):
            plain = re.sub(r'[`*\\|]', '', c)
            w = sum(2 if ord(ch) > 127 else 1 for ch in plain)
            score[i] = max(score[i], min(w, 52))
    total = sum(score)
    widths = [avail * s / total for s in score]
    MIN = 40.0
    for _ in range(4):
        need = sum(max(0.0, MIN - w) for w in widths)
        if need <= 0:
            break
        donors = [i for i, w in enumerate(widths) if w > MIN]
        pool = sum(widths[i] - MIN for i in donors)
        if pool <= 0:
            break
        for i in donors:
            widths[i] -= need * (widths[i] - MIN) / pool
        widths = [max(MIN, w) for w in widths]
    s = sum(widths)
    return [avail * w / s for w in widths]


def table_flow(rows, indent):
    n = max(len(r) for r in rows)
    rows = [r + [''] * (n - len(r)) for r in rows]
    inner_w = AVAIL_W - indent
    widths = calc_widths(rows, inner_w)
    off = 1 if indent > 0 else 0
    data = []
    for i, r in enumerate(rows):
        cells = []
        for c in r:
            if i == 0:
                st = S_CELL_H
            else:
                plain = re.sub(r'[`*\\|]', '', c).strip()
                st = S_HASHCELL if re.fullmatch(r'[0-9A-Fa-f]{32,}', plain) else S_CELL
            cells.append(Paragraph(inline(c), st))
        data.append(([''] if off else []) + cells)
    col_widths = ([indent] if off else []) + widths
    t = Table(data, colWidths=col_widths, repeatRows=1, splitByRow=1, hAlign='LEFT')
    cmds = [
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('GRID', (off, 0), (-1, -1), 0.4, C_LINE),
        ('BACKGROUND', (off, 0), (-1, 0), C_TABLE_HEAD),
        ('LINEBELOW', (off, 0), (-1, 0), 0.8, C_HEAD),
        ('LEFTPADDING', (off, 0), (-1, -1), 4),
        ('RIGHTPADDING', (off, 0), (-1, -1), 4),
        ('TOPPADDING', (0, 0), (-1, -1), 3),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 3),
    ]
    for i in range(2, len(data), 2):
        cmds.append(('BACKGROUND', (off, i), (-1, i), C_TABLE_ALT))
    t.setStyle(TableStyle(cmds))
    return t


def code_flow(lines, indent):
    flow = [Spacer(1, 3)]
    st = S_CODE
    if indent:
        st = ParagraphStyle('code_ind', parent=S_CODE, leftIndent=indent,
                            firstLineIndent=0, backColor=C_CODE_BG,
                            borderPadding=3)
    for line in lines:
        flow.append(Paragraph(code_line_xml(line), st))
    flow.append(Spacer(1, 5))
    return flow


def quote_flow(lines, indent):
    flow = []
    st = ParagraphStyle('quote_ind', parent=S_QUOTE, leftIndent=indent + 4)
    for line in lines:
        flow.append(Paragraph(inline(line) if line.strip() else '&nbsp;', st))
    flow.append(Spacer(1, 5))
    return flow


def dedent_lines(lines):
    non_empty = [len(l) - len(l.lstrip(' ')) for l in lines if l.strip()]
    pad = min(non_empty) if non_empty else 0
    return [l[pad:] if len(l) >= pad else l for l in lines]


def indent_of(line):
    n = len(line) - len(line.lstrip(' '))
    return 12 if n >= 2 else 0


# ------------------------------------------------------------------ parser
def parse(md_text):
    lines = md_text.split('\n')
    story, i = [], 0
    outline_seq = [0]

    while i < len(lines):
        raw = lines[i]
        line = raw.rstrip()
        stripped = line.strip()

        if not stripped:
            story.append(Spacer(1, 4))
            i += 1
            continue

        # fenced code (may be indented inside a list item)
        if stripped.startswith('```'):
            fence_indent = indent_of(line)
            j = i + 1
            buf = []
            while j < len(lines) and not lines[j].strip().startswith('```'):
                buf.append(lines[j].rstrip('\n'))
                j += 1
            story.extend(code_flow(dedent_lines(buf), fence_indent))
            i = j + 1
            continue

        # table (may be indented)
        if stripped.startswith('|') and i + 1 < len(lines) and \
                is_align_row(split_table_row(lines[i + 1])):
            tbl_indent = indent_of(line)
            rows, j = [split_table_row(line)], i + 2
            while j < len(lines) and lines[j].strip().startswith('|'):
                rows.append(split_table_row(lines[j]))
                j += 1
            story.append(table_flow(rows, tbl_indent))
            story.append(Spacer(1, 6))
            i = j
            continue

        if stripped == '---':
            story.append(Spacer(1, 3))
            story.append(HRFlowable(width='100%', thickness=0.6, color=C_LINE,
                                    spaceBefore=2, spaceAfter=6))
            i += 1
            continue

        if line.startswith('# '):
            p = Paragraph(inline(line[2:].strip()), S_TITLE)
            story.append(p)
            story.append(Spacer(1, 4))
            i += 1
            continue

        if line.startswith('## '):
            outline_seq[0] += 1
            key = 'sec%d' % outline_seq[0]
            p = Paragraph(inline(line[3:].strip()), S_H1)
            p._outline = (key, line[3:].strip(), 0)
            story.append(p)
            i += 1
            continue

        if line.startswith('### '):
            outline_seq[0] += 1
            key = 'sub%d' % outline_seq[0]
            p = Paragraph(inline(line[4:].strip()), S_H2)
            p._outline = (key, line[4:].strip(), 1)
            story.append(p)
            i += 1
            continue

        # block quote (consecutive lines)
        if line.startswith('> '):
            q_indent = indent_of(line)
            buf, j = [], i
            while j < len(lines) and (lines[j].startswith('> ') or lines[j].strip() == '>'):
                b = lines[j].strip()
                buf.append(b[1:].strip() if b.startswith('>') else '')
                j += 1
            story.extend(quote_flow(buf, q_indent))
            i = j
            continue

        m = re.match(r'^(\d+)\.\s+(.*)$', line)
        if m:
            p = Paragraph(inline(m.group(2)), S_LIST, bulletText=m.group(1) + '.')
            story.append(p)
            i += 1
            continue

        # ordinary paragraph (single line in this document)
        story.append(Paragraph(inline(line), S_BODY))
        i += 1

    return story


# ------------------------------------------------------------------ document
class GuideDoc(BaseDocTemplate):
    def afterFlowable(self, flowable):
        if hasattr(flowable, '_outline'):
            key, text, level = flowable._outline
            self.canv.bookmarkPage(key)
            self.canv.addOutlineEntry(text, key, level=level, closed=False)


def _doc_title(md_path):
    """取 md 第一个一级标题作为文档标题（原先这里硬编码成 S2-C 那份的标题）"""
    try:
        for ln in io.open(md_path, 'r', encoding='utf-8'):
            m = re.match(r'^#\s+(.+)$', ln.strip())
            if m:
                return re.sub(r'[`*]', '', m.group(1)).strip()
    except Exception:
        pass
    return os.path.splitext(os.path.basename(str(md_path)))[0]


def make_on_page(head_text):
    """生成页眉回调。

    原先页眉、title、author、subject 四处都写死成
    「G0 / S2-C | PostgreSQL 17 服务故障自动恢复」，导致 31 份 PDF 的
    页眉全印着另一份文档的名字。改为由 md 标题驱动。
    """
    def on_page(canv, doc):
        canv.saveState()
        canv.setFont('CN', 7.8)
        canv.setFillColor(C_MUTED)
        canv.drawString(LEFT_M, PAGE_H - 14 * mm, head_text[:58])
        canv.drawRightString(PAGE_W - RIGHT_M, 12 * mm, '第 %d 页' % doc.page)
        canv.setStrokeColor(C_LINE)
        canv.setLineWidth(0.5)
        canv.line(LEFT_M, PAGE_H - 16 * mm, PAGE_W - RIGHT_M, PAGE_H - 16 * mm)
        canv.line(LEFT_M, 16 * mm, PAGE_W - RIGHT_M, 16 * mm)
        canv.restoreState()
    return on_page


def build(md_path, pdf_path):
    title = _doc_title(md_path)
    text = io.open(md_path, 'r', encoding='utf-8').read()
    story = parse(text)
    doc = GuideDoc(
        pdf_path, pagesize=A4,
        leftMargin=LEFT_M, rightMargin=RIGHT_M,
        topMargin=TOP_M, bottomMargin=BOT_M,
        title=title,
        author='室内家装工程项目智能管理平台',
        subject=title,
        creator='WorkBuddy Markdown-to-PDF exporter (reportlab)',
    )
    frame = Frame(LEFT_M, BOT_M, AVAIL_W, PAGE_H - TOP_M - BOT_M, id='body')
    doc.addPageTemplates([PageTemplate(id='main', frames=[frame], onPage=make_on_page(title))])
    n_flowables = len(story)
    doc.build(story)          # reportlab consumes the flowable list in place
    return n_flowables


def _norm_text(s):
    """只保留文字（汉字/字母/数字），去掉一切标点、符号、emoji、箭头、全角半角差异。

    标题自检只关心「这段文字有没有被渲染出来」。PDF 文本提取对 emoji、箭头 →
    、全角括号、长标题换行都可能有差异，逐字比对必然误报——归一化后比文字最稳。
    """
    return re.sub(r'[^0-9A-Za-z\u4e00-\u9fff]', '', s)


def _doc_title_keys(md_path):
    """从 md 抽取标题作为自检关键词。

    早先这里硬编码了 9 个字符串（「功能概述」「PROGRAM BLOCKED BY SECURITY POLICY」
    以及两个 SHA256），那是 G0-S2C 那份文档专用的校验清单。换任何别的文档跑，
    这 9 个键必然全部"缺失"，于是每份文档都返回退出码 1 —— 批量转换时 29 个全报
    FAIL，实际 PDF 一个不少。校验清单跟着文档走就不会误报。
    """
    try:
        lines = io.open(md_path, 'r', encoding='utf-8').read().split('\n')
    except Exception:
        return []
    keys = []
    for ln in lines:
        m = re.match(r'^#{1,4}\s+(.+)$', ln.strip())
        if m:
            # 只去 markdown 标记（* 与反引号），**保留 _**
            # —— `__order`、`cloud_store.js` 的下划线是变量名/文件名的一部分，
            # 去掉就和 PDF 里的实际文字对不上了（这是第一版误报的原因）。
            t = re.sub(r'[`*]', '', m.group(1)).strip()
            # 去掉 emoji / 装饰符号：PDF 渲染字形与提取文本常不一致，留着必然误报
            t = re.sub(r'[\U0001F000-\U0001FAFF\u2600-\u27BF\uFE0F\u2705\u26A0]', '', t).strip()
            # 去掉编号前缀（一、/ 1. / ①）
            t = re.sub(r'^[一二三四五六七八九十]+、\s*', '', t)
            t = re.sub(r'^[\u2460-\u2473]\s*', '', t)
            t = re.sub(r'^\d+(\.\d+)*[.、]?\s*', '', t)
            if len(t) >= 2:
                keys.append(t)
    # 去重保序
    seen, out = set(), []
    for k in keys:
        if k not in seen:
            seen.add(k)
            out.append(k)
    return out


def verify(pdf_path, md_path=None):
    from pypdf import PdfReader
    r = PdfReader(pdf_path)
    n = len(r.pages)
    sizes = {(round(float(r.pages[0].mediabox.width), 1), round(float(r.pages[0].mediabox.height), 1))}
    txt = '\n'.join((p.extract_text() or '') for p in r.pages)
    normalized = ''.join(txt.split())   # 长哈希会在窄单元格里换行
    keys = _doc_title_keys(md_path) if md_path else []
    flat_txt = _norm_text(txt)
    missing = [k for k in keys if _norm_text(k) and _norm_text(k) not in flat_txt]
    outlines = 0
    try:
        outlines = len(r.outline)
    except Exception:
        pass
    return dict(pages=n, sizes=sizes, extracted_chars=len(txt),
                missing=missing, outlines=outlines,
                bytes=os.path.getsize(pdf_path),
                sha256=hashlib.sha256(io.open(pdf_path, 'rb').read()).hexdigest().upper())


def render_previews(pdf_path, pages):
    import pypdfium2 as pdfium
    out = tempfile.mkdtemp(prefix='s2c-pdf-preview-')
    pdf = pdfium.PdfDocument(pdf_path)
    paths = []
    for idx in pages:
        if idx >= len(pdf):
            continue
        img = pdf[idx].render(scale=1.4).to_pil()
        p = os.path.join(out, 'page-%02d.png' % (idx + 1))
        img.save(p)
        paths.append(p)
    pdf.close()
    return out, paths


def main():
    md = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_MD
    pdf = sys.argv[2] if len(sys.argv) > 2 else DEFAULT_PDF
    if not os.path.isfile(md):
        print('ERROR: source markdown not found:', md)
        return 2
    print('SOURCE =', md)
    print('OUTPUT =', pdf)
    flowables = build(md, pdf)
    v = verify(pdf, md)
    print('FLOWABLES       =', flowables)
    print('PDF_PAGES       =', v['pages'])
    print('PAGE_SIZES      =', v['sizes'])
    print('EXTRACTED_CHARS =', v['extracted_chars'])
    print('OUTLINE_ENTRIES =', v['outlines'])
    print('TITLE_KEYS      =', len(_doc_title_keys(md)), '个（从 md 标题自动提取）')
    print('KEY_MISSING     =', v['missing'] or 'none')
    print('PDF_BYTES       =', v['bytes'])
    print('PDF_SHA256      =', v['sha256'])
    out, previews = render_previews(pdf, [0, 1, 2, 3, 7, v['pages'] - 1])
    print('PREVIEW_DIR     =', out)
    for p in previews:
        print('PREVIEW         =', p)
    return 0 if not v['missing'] else 1


if __name__ == '__main__':
    sys.exit(main())
