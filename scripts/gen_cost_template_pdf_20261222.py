# -*- coding: utf-8 -*-
"""把「成本核算与费用计算_可填单价_20261222_v1.xlsx」导成可打印 PDF。
页面 1：成本核算表（A3 横向，22 列，单价/面积留空可手填）
页面 2：费用段表（A4 纵向）
数据源：xlsx 的公式缓存值（data_only）。
注意：reportlab 给 Table 加背景色时会把默认字体切回 Helvetica，中文会变方块，
      所以两个 Table 的 TableStyle 都必须显式 FONTNAME 覆盖 (0,1)-(-1,-1) 为 YH。
"""
import openpyxl
from reportlab.lib.pagesizes import A4, A3, landscape
from reportlab.lib import colors
from reportlab.lib.units import mm
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (BaseDocTemplate, PageTemplate, Frame, NextPageTemplate,
                                PageBreak, Paragraph, Spacer, Table, TableStyle)

XLSX = r"D:\workbuddy\2026-11-13-19-31-51\output\家装模板_89㎡小三房_20261221\成本核算与费用计算_可填单价_20261222_v1.xlsx"
OUT = r"D:\workbuddy\2026-11-13-19-31-51\output\家装模板_89㎡小三房_20261221\成本核算与费用计算_可填单价_20261222_v1.pdf"

FD = r"C:\Windows\Fonts"
pdfmetrics.registerFont(TTFont("YH", FD + r"\msyh.ttc"))
pdfmetrics.registerFont(TTFont("YHB", FD + r"\msyhbd.ttc"))

BLUE = colors.HexColor("#4472C4")
BORDER = colors.HexColor("#B7C3D6")
YEL = colors.HexColor("#FFF2CC")
WHITE = colors.white
INK = colors.HexColor("#1F3864")
MUTED = colors.HexColor("#57606A")

S_TITLE = ParagraphStyle("t", fontName="YHB", fontSize=15, leading=20, textColor=INK)
S_SUB = ParagraphStyle("s", fontName="YH", fontSize=8.5, leading=12, textColor=MUTED)
S_NOTE = ParagraphStyle("n", fontName="YH", fontSize=7.1, leading=10.5, textColor=MUTED)


def fmt(v):
    if isinstance(v, float):
        return f"{v:,.2f}"
    if isinstance(v, int):
        return f"{v:,}"
    return "" if v is None else str(v)


wb = openpyxl.load_workbook(XLSX, data_only=True)
ws = wb["成本核算"]
headers = [ws.cell(2, c).value for c in range(1, 23)]
rows = [[ws.cell(r, c).value for c in range(1, 23)] for r in range(3, 6)]
ws2 = wb["费用段"]
fee = [[ws2.cell(r, c).value for c in range(1, 5)] for r in range(3, 11)]


def on_p1(c, doc):
    c.setFont("YH", 8)
    c.drawString(15 * mm, 8 * mm, "成本核算与费用计算 · 可填单价模板（打印版）")
    c.drawRightString(doc.pagesize[0] - 15 * mm, 8 * mm, f"第 {doc.page} 页")


def on_p2(c, doc):
    c.setFont("YH", 8)
    c.drawString(17 * mm, 10 * mm, "成本核算与费用计算 · 可填单价模板（打印版）")
    c.drawRightString(doc.pagesize[0] - 17 * mm, 10 * mm, f"第 {doc.page} 页")


doc = BaseDocTemplate(OUT, pagesize=landscape(A3), title="成本核算与费用计算（可填单价模板）", author="WorkBuddy")
f1 = Frame(12 * mm, 16 * mm, landscape(A3)[0] - 24 * mm, landscape(A3)[1] - 30 * mm, id="f1")
f2 = Frame(17 * mm, 18 * mm, A4[0] - 34 * mm, A4[1] - 36 * mm, id="f2")
doc.addPageTemplates([
    PageTemplate(id="p1", frames=[f1], pagesize=landscape(A3), onPage=on_p1),
    PageTemplate(id="p2", frames=[f2], pagesize=A4, onPage=on_p2),
])

story = [
    Paragraph("成本核算模板 · 填「单价」自动算全链路（89㎡ 三档示例）", S_TITLE),
    Spacer(1, 2 * mm),
    Paragraph("浅黄底两列（单价 / 面积）为手填区；其余各列按公式联动。取整：金额先四舍五入到整数（ROUND），"
              "含税/取费/销项税取整；工序=ROUND(劳务费×10/43)、工艺=劳务费−工序（补齐）；"
              "运输费=材料费−主材−辅材−垂直搬运（补齐）。", S_SUB),
    Spacer(1, 3 * mm),
]

data = [headers] + [[fmt(x) for x in row] for row in rows]
widths = [10, 20, 19, 14, 22, 19, 19, 19, 17, 19, 16, 15, 15, 18, 17, 16, 16, 15, 19, 16, 17, 18]
t = Table(data, colWidths=[w * mm for w in widths])
t.setStyle(TableStyle([
    ("FONTNAME", (0, 0), (-1, 0), "YHB"),
    ("FONTSIZE", (0, 0), (-1, 0), 7.1),
    ("TEXTCOLOR", (0, 0), (-1, 0), WHITE),
    ("BACKGROUND", (0, 0), (-1, 0), BLUE),
    ("ALIGN", (0, 0), (-1, 0), "CENTER"),
    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ("FONTNAME", (0, 1), (-1, -1), "YH"),          # ← 关键：背景色后必须显式指定中文字体
    ("FONTSIZE", (0, 1), (-1, -1), 7.0),
    ("ALIGN", (2, 1), (3, -1), "CENTER"),
    ("BACKGROUND", (2, 1), (3, -1), YEL),
    ("GRID", (0, 0), (-1, -1), 0.35, BORDER),
    ("TOPPADDING", (0, 0), (-1, -1), 4),
    ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ("LEFTPADDING", (0, 0), (-1, -1), 2.5),
    ("RIGHTPADDING", (0, 0), (-1, -1), 2.5),
]))
story += [t, Spacer(1, 3 * mm),
          Paragraph("合计行（xlsx 内自动求和，三档合计）：预算成本 439,660 · 劳务费 189,053.80 · 劳务含税 190,944 · "
                    "材料费 184,657.20 · 材料含税 195,736 · 税基 492,420 · 销项税 44,319 · 含税价 536,739 · "
                    "grandTotal 545,533。", S_NOTE)]

story.append(NextPageTemplate("p2"))
story.append(PageBreak())

story += [
    Paragraph("费用段计算（预算 → 租赁/逾期 → 实收 → 总金额）", S_TITLE),
    Spacer(1, 2 * mm),
    Paragraph("浅黄底为可填基数（预算、超出月份数）；改这两个数，下方结果自动联动。"
              "逾期月单价 = 预算 × 1.5% ÷ 12；总金额 = 实收 × 税率（普票 3% / 专票 9%）。", S_SUB),
    Spacer(1, 3 * mm),
]
data2 = [["项目", "输入 / 基数", "计算公式", "结果（元）"]] + \
        [[fmt(r[0]), fmt(r[1]), fmt(r[2]), fmt(r[3])] for r in fee]
t2 = Table(data2, colWidths=[45 * mm, 42 * mm, 58 * mm, 45 * mm])
t2.setStyle(TableStyle([
    ("FONTNAME", (0, 0), (-1, 0), "YHB"),
    ("FONTSIZE", (0, 0), (-1, 0), 8.1),
    ("TEXTCOLOR", (0, 0), (-1, 0), WHITE),
    ("BACKGROUND", (0, 0), (-1, 0), BLUE),
    ("ALIGN", (0, 0), (-1, 0), "CENTER"),
    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ("FONTNAME", (0, 1), (-1, -1), "YH"),          # ← 关键
    ("FONTSIZE", (0, 1), (-1, -1), 8.0),
    ("ALIGN", (0, 1), (0, -1), "CENTER"),
    ("ALIGN", (1, 1), (1, -1), "CENTER"),
    ("ALIGN", (3, 1), (3, -1), "RIGHT"),
    ("BACKGROUND", (1, 1), (1, 2), YEL),
    ("GRID", (0, 0), (-1, -1), 0.35, BORDER),
    ("TOPPADDING", (0, 0), (-1, -1), 5),
    ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
]))
story += [t2, Spacer(1, 4 * mm),
          Paragraph("示例：预算 486,000 元、超出 1 个月 → 租赁费 29,160.00、逾期月单价 607.50、逾期费 607.50、"
                    "实收 515,767.50、普票税 15,473.03、专票税 46,419.08。不超期（超出 0 个月）→ "
                    "实收 515,160.00，普票 15,454.80、专票 46,364.40。", S_NOTE)]

doc.build(story)
print("built:", OUT)
