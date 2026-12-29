#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把「未跟踪PNG清单_20261225_v1.xlsx」导成可打印 PDF（A4 横向，便于审批传阅）。

- 源：docs/未跟踪PNG清单_20261225_v1.xlsx（工作表「未跟踪PNG清单」）
- 输出：docs/未跟踪PNG清单_20261225_v1.pdf
- 页面：A4 横向；标题 + 6 列表格（序号/路径/大小(B)/分组/忽略规则/备注）+ 合计行 + 注
- 用法：python3 scripts/export_untracked_png_pdf_20261225.py

写入说明（副作用）：只写 docs/ 下这一个 pdf；只读 xlsx，不改任何源文件、不碰云端；
重复运行覆盖同名文件。如需还原，删除该 pdf 即可（其余文件不受影响）。
"""
import os

import openpyxl
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (BaseDocTemplate, Frame, PageTemplate, Paragraph,
                                Spacer, Table, TableStyle)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
XLSX = os.path.join(ROOT, 'docs', '未跟踪PNG清单_20261225_v1.xlsx')
OUT = os.path.join(ROOT, 'docs', '未跟踪PNG清单_20261225_v1.pdf')
# 【2026-12-29】与 md2pdf.py 新口径一致：title 取正文标题，只用于元数据 /Title
# 与页脚文字，正文不随 title 变化；元数据/页脚/正文大标题三处共用常量避免漂移。
DOC_TITLE = '未跟踪 PNG 清单'

FD = r'C:\Windows\Fonts'
pdfmetrics.registerFont(TTFont('YH', os.path.join(FD, 'msyh.ttc')))
pdfmetrics.registerFont(TTFont('YHB', os.path.join(FD, 'msyhbd.ttc')))

BLUE = colors.HexColor('#4472C4')
GREY = colors.HexColor('#F2F5FB')
BORDER = colors.HexColor('#B8C2D0')
INK = colors.HexColor('#1F3864')
MUTED = colors.HexColor('#57606A')

S_TITLE = ParagraphStyle('t', fontName='YHB', fontSize=15, leading=20, textColor=INK)
S_SUB = ParagraphStyle('s', fontName='YH', fontSize=8.0, leading=11, textColor=MUTED)
S_NOTE = ParagraphStyle('n', fontName='YH', fontSize=7.6, leading=11, textColor=MUTED)
S_TH = ParagraphStyle('th', fontName='YHB', fontSize=7.6, leading=10, textColor=colors.white)
S_TD = ParagraphStyle('td', fontName='YH', fontSize=7.0, leading=9.4, textColor=colors.HexColor('#1A1A1A'))
S_PATH = ParagraphStyle('p', fontName='YH', fontSize=6.7, leading=9.0, textColor=colors.HexColor('#1A1A1A'))
S_NUM = ParagraphStyle('num', fontName='YH', fontSize=7.0, leading=9.4, textColor=colors.HexColor('#1A1A1A'), alignment=2)


def load_rows():
    wb = openpyxl.load_workbook(XLSX, data_only=True)
    ws = wb['未跟踪PNG清单']
    headers = [ws.cell(1, c).value for c in range(1, 8)]
    rows = []
    r = 2
    while ws.cell(r, 1).value not in (None, '合计', '注'):
        rows.append([ws.cell(r, c).value for c in range(1, 8)])
        r += 1
    return headers, rows


def main():
    headers, rows = load_rows()
    n = len(rows)
    total = sum(int(r[3]) for r in rows)

    W, H = landscape(A4)
    margin = 12 * mm
    doc = BaseDocTemplate(OUT, pagesize=(W, H),
                          leftMargin=margin, rightMargin=margin,
                          topMargin=margin, bottomMargin=margin,
                          title=DOC_TITLE, author='')
    frame = Frame(margin, margin, W - 2 * margin, H - 2 * margin, id='f')

    def footer(canv, doc_):
        canv.setFont('YH', 7.5)
        canv.setFillColor(MUTED)
        canv.drawString(margin, 8 * mm, DOC_TITLE)
        canv.drawRightString(W - margin, 8 * mm, f'第 {doc_.page} 页')

    doc.addPageTemplates([PageTemplate(id='p', frames=[frame], onPage=footer)])

    story = []
    story.append(Paragraph(DOC_TITLE, S_TITLE))
    story.append(Spacer(1, 2 * mm))
    story.append(Paragraph(
        f'共 {n} 个 PNG，合计 {total:,} B（约 {total / 1048576:.2f} MB）；'
        '全部位于 docs/ 之外、被 .gitignore 忽略（设计如此，不入库）。'
        'docs/ 下 13 个 PNG 均已入库。按大小降序排列（排名 1 = 最大）。', S_SUB))
    story.append(Spacer(1, 3 * mm))

    data = [[Paragraph(h, S_TH) for h in headers]]
    for r in rows:
        data.append([
            Paragraph(str(r[0]), S_NUM),      # 排名
            Paragraph(str(r[1]), S_NUM),      # 序号
            Paragraph(str(r[2]), S_PATH),     # 路径
            Paragraph(f'{int(r[3]):,}', S_NUM),  # 大小
            Paragraph(str(r[4]), S_TD),       # 分组
            Paragraph(str(r[5] or ''), S_TD), # 忽略规则
            Paragraph(str(r[6] or ''), S_TD), # 备注
        ])
    S_TOTAL = ParagraphStyle('tot', fontName='YHB', fontSize=7.4, leading=10, textColor=colors.HexColor('#1F3864'))
    S_TOTAL_NUM = ParagraphStyle('totn', parent=S_TOTAL, alignment=2, wordWrap=None)
    data.append([Paragraph('合计', S_TOTAL), Paragraph('', S_TOTAL), Paragraph('', S_TOTAL),
                 Paragraph(f'{total:,}', S_TOTAL_NUM), Paragraph('', S_TOTAL), Paragraph('', S_TOTAL),
                 Paragraph(f'{n} 个文件', S_TOTAL)])

    col_w = [8 * mm, 8 * mm, 128 * mm, 17 * mm, 43 * mm, 27 * mm, 47 * mm]
    if sum(col_w) > (W - 2 * margin):
        scale = (W - 2 * margin) / sum(col_w)
        col_w = [w * scale for w in col_w]

    t = Table(data, colWidths=col_w, repeatRows=1, hAlign='LEFT')
    style = [
        ('BACKGROUND', (0, 0), (-1, 0), BLUE),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('GRID', (0, 0), (-1, -1), 0.4, BORDER),
        ('FONTNAME', (0, 0), (-1, -1), 'YH'),
        ('FONTNAME', (0, 0), (-1, 0), 'YHB'),
        ('LEFTPADDING', (0, 0), (-1, -1), 3),
        ('RIGHTPADDING', (0, 0), (-1, -1), 3),
        ('TOPPADDING', (0, 0), (-1, -1), 2),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 2),
        ('BACKGROUND', (0, n + 1), (-1, n + 1), GREY),
        ('LINEABOVE', (0, n + 1), (-1, n + 1), 0.8, BLUE),
    ]
    for i in range(1, n + 1):
        if i % 2 == 0:
            style.append(('BACKGROUND', (0, i), (-1, i), colors.HexColor('#FAFBFD')))
    t.setStyle(TableStyle(style))
    story.append(t)

    story.append(Spacer(1, 3 * mm))
    story.append(Paragraph(
        f'注：{n} 个文件全部位于 docs/ 之外，被 .gitignore 忽略，按设计不入库：'
        'archive/ 为历史数据快照与迁移残留（含敏感字段，绝不提交）；'
        'output-archive/ 为旧 output/ 归档（可由 md/pdf 重生成）。'
        '忽略规则出处：.gitignore:19 archive/（1 个）、.gitignore:42 output-archive/（16 个）。', S_NOTE))

    doc.build(story)
    print(f'saved: {OUT}')
    print(f'rows={n} total={total} pages<=1? size={os.path.getsize(OUT)}')


if __name__ == '__main__':
    main()
