# -*- coding: utf-8 -*-
"""把简单 Markdown（标题/段落/列表/表格/代码块/引用）转成 .docx。用于 CI 比对报告导出。"""
import re, sys
from docx import Document
from docx.shared import Pt, RGBColor, Cm
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

SRC = sys.argv[1]; DST = sys.argv[2]
lines = open(SRC, encoding="utf-8").read().splitlines()

doc = Document()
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
    for i, h in enumerate(header):
        c = t.rows[0].cells[i]; c.text = ""
        p = c.paragraphs[0]; r = p.add_run(h); r.bold = True
        r.font.size = Pt(9)
        shade(c, "4472C4")
        r.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
    for row in data:
        cells = t.add_row().cells
        for i, v in enumerate(row[:len(header)]):
            c = cells[i]; c.text = ""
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
