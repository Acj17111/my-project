# -*- coding: utf-8 -*-
"""把简单 Markdown（标题/段落/列表/表格/代码块/引用）转成 .docx。用于 CI 比对报告导出。"""
import re, sys
from docx import Document
from docx.shared import Pt, RGBColor, Cm, Mm
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

SRC = sys.argv[1]; DST = sys.argv[2]
lines = open(SRC, encoding="utf-8").read().splitlines()

doc = Document()
# 页面：A4 + 四边 17mm（与 md2pdf 的 PAGE_MARGIN 对齐；默认 Letter 8.5x11 改掉）
sec = doc.sections[0]
sec.page_width, sec.page_height = Mm(210), Mm(297)
for attr in ("left_margin", "right_margin", "top_margin", "bottom_margin"):
    setattr(sec, attr, Mm(17))
# 可用正文宽度（twips）：A4 11906 - 2*17mm(963*2) ≈ 9980
CONTENT_W_DXA = int((sec.page_width - sec.left_margin - sec.right_margin) / 635)  # EMU->twips: 1 twip=635 EMU
# 基础字体（中文）
st = doc.styles["Normal"]
st.font.name = "Microsoft YaHei"
st.font.size = Pt(10.5)
st.element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")

def shade(cell, hexcolor):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd"); shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto"); shd.set(qn("w:fill"), hexcolor)
    tcPr.append(shd)

def add_para(text, bold=False, size=None, color=None, style=None):
    p = doc.add_paragraph(style=style) if style else doc.add_paragraph()
    parts = re.split(r"(`[^`]+`)", text)
    for part in parts:
        if part.startswith("`") and part.endswith("`") and len(part) > 1:
            r = p.add_run(part[1:-1]); r.font.name = "Consolas"
            r.element.rPr.rFonts.set(qn("w:eastAsia"), "Consolas")
        else:
            r = p.add_run(part.replace("**", ""))
        if bold: r.bold = True
        if size: r.font.size = Pt(size)
        if color: r.font.color.rgb = RGBColor.from_string(color)
    return p

def _disp_w(s):
    """显示宽度：东亚宽字符按 2、其它按 1（列宽分配用）。"""
    import unicodedata
    return sum(2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1 for ch in s)

def _col_widths_dxa(header, data, total_dxa):
    """按内容分配列宽（twips）：每列取「表头/该列内容」最宽行的显示宽度，按比例缩放；
    限制每列在 total 的 8%~42% 之间，避免某一列被挤没或吃掉整行。"""
    n = len(header)
    need = []
    for i in range(n):
        w = _disp_w(header[i]) if i < len(header) else 2
        for row in data:
            if i < len(row):
                w = max(w, _disp_w(row[i]))
        need.append(max(w, 2))
    total = sum(need)
    widths = [max(total_dxa * 0.08, min(total_dxa * 0.42, total_dxa * w / total)) for w in need]
    s = sum(widths)
    return [int(w * total_dxa / s) for w in widths]

def add_table(rows):
    header = [c.strip() for c in rows[0].strip().strip("|").split("|")]
    sep = rows[1]
    data = []
    for r in rows[2:]:
        cells = [c.strip() for c in r.strip().strip("|").split("|")]
        data.append(cells)
    t = doc.add_table(rows=1, cols=len(header))
    t.style = "Table Grid"
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    t.autofit = False
    widths = _col_widths_dxa(header, data, CONTENT_W_DXA)
    # 同步 tblGrid：Word 固定布局下按 gridCol 排版，只设 tcW 不生效
    grid = t._tbl.tblGrid
    for i, gc in enumerate(grid.findall(qn('w:gridCol'))):
        if i < len(widths):
            gc.set(qn('w:w'), str(widths[i]))
    for i, h in enumerate(header):
        c = t.rows[0].cells[i]; c.text = ""
        p = c.paragraphs[0]; r = p.add_run(h); r.bold = True
        r.font.size = Pt(9)
        shade(c, "F3F5F7")          # 浅灰表头（与 md2pdf 的 C_TH_BG 对齐）
        r.font.color.rgb = RGBColor(0x1F, 0x23, 0x28)  # 深色文字（浅底上可读）
        c.width = Cm(widths[i] / 567.0)  # 1 cm = 567 twips
    for row in data:
        cells = t.add_row().cells
        for i, v in enumerate(row[:len(header)]):
            c = cells[i]; c.text = ""
            c.width = Cm(widths[i] / 567.0)
            p = c.paragraphs[0]
            parts = re.split(r"(`[^`]+`)", v)
            for part in parts:
                if part.startswith("`") and part.endswith("`") and len(part) > 1:
                    r = p.add_run(part[1:-1]); r.font.name = "Consolas"; r.font.size = Pt(8.5)
                elif part:
                    r = p.add_run(part); r.font.size = Pt(9)
    return t

i = 0
while i < len(lines):
    ln = lines[i]
    if not ln.strip():
        i += 1; continue
    if ln.startswith("```"):
        j = i + 1; buf = []
        while j < len(lines) and not lines[j].startswith("```"):
            buf.append(lines[j]); j += 1
        p = doc.add_paragraph()
        r = p.add_run("\n".join(buf)); r.font.name = "Consolas"; r.font.size = Pt(8.5)
        r.font.color.rgb = RGBColor(0x33, 0x33, 0x33)
        i = j + 1; continue
    if ln.startswith("# "):
        add_para(ln[2:], bold=True, size=18); i += 1; continue
    if ln.startswith("## "):
        add_para(ln[3:], bold=True, size=14); i += 1; continue
    if ln.startswith("### "):
        add_para(ln[4:], bold=True, size=12); i += 1; continue
    if ln.strip() == "---":
        doc.add_paragraph("─" * 40); i += 1; continue
    if ln.startswith("|"):
        j = i
        while j < len(lines) and lines[j].startswith("|"):
            j += 1
        add_table(lines[i:j]); i = j; continue
    if ln.startswith("- ") or ln.startswith("* "):
        add_para(ln[2:], style="List Bullet"); i += 1; continue
    if re.match(r"^\d+\.\s", ln):
        add_para(re.sub(r"^\d+\.\s", "", ln), style="List Number"); i += 1; continue
    if ln.startswith(">"):
        add_para(ln.lstrip("> ").strip(), color="57606A"); i += 1; continue
    add_para(ln); i += 1

doc.save(DST)
print("saved:", DST)
