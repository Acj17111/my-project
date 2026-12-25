#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把「output 目录 18 个 txt」整理成一份 Excel 对照表（便于核对 / 发群）。

- 源：output/ 下 18 个已跟踪 .txt（git ls-files 顺序：根目录 10 个 + tabs/ 8 个）
- 输出：docs/output18个txt对照表_20261225_v1.xlsx
- 工作表：
    1. 18个txt对照 —— 一行一个文件：序号/路径/格式/分组/类别/大小/行数/修改时间/写的是什么/首行标题
- 用法：python3 scripts/export_output18txt_excel_20261225.py

写入说明（副作用）：只写 docs/ 下的一个 xlsx；只读 git 列表与 txt 文件，不改任何 txt、不改代码、
不碰云端；重复运行覆盖同名文件，无其他副作用。
"""
import os
import re
import subprocess

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'docs', 'output18个txt对照表_20261225_v1.xlsx')

# ── 文件 → (格式, 归属分组, 类别, 写的是什么) ───────────────────────────────
# 根目录 10 个 = 5 组 ×（md 表格版 + _tab 制表符版）
GROUPS = {  # lint: allow-nonascii-keys — 文件名即数据（txt 文件名做查表键）
    'md与pdf内容对比_一页摘要': ('对比', 'md 与 pdf 内容对比一页摘要：4 份文档内容对齐，md 100% 在 pdf 中，附页数/字节/核心字符对照表'),
    '摘要三件套_只读核对结果_5表': ('核对', '只读核对结果前 5 个工作表：HEAD状态/工作区状态/三件套内容核对/md表格对照/结论'),
    '摘要三件套_git历史_3表': ('历史', '新增 3 张表：4文档git历史（17 条提交）/三件套最后提交/状态词演化'),
    '摘要三件套_只读核对结果_整册_8表': ('整册', '整册 8 个工作表（前 5 表 + 后 3 表），中间用 --- 分隔；内容 = 5表 + 3表 合集'),
    '摘要三件套_MD_8表': ('整册', '整册 8 表按 Markdown 导出，数据与整册一致，无 --- 分隔行'),
}
# tabs/ 8 个 = 整册 8 表拆出的单表（制表符）
TABS = {  # lint: allow-nonascii-keys — 文件名即数据（txt 文件名做查表键）
    '4文档git历史': ('历史', '17 条相关提交历史（b0f1a82 → b580b3d），含涉及文档数与提交说明'),
    'HEAD状态': ('核对', 'HEAD = origin/main = 0c39191（完整 SHA 一致）'),
    'md表格对照': ('核对', '4 份文档的 pdf 页数/字节/核心字符对照表'),
    '三件套内容核对': ('核对', 'md/docx/pdf/output 副本均含 4 短名；5 行 × 9 格 wrap 全 1.0'),
    '三件套最后提交': ('历史', '4 短名 × md/docx/pdf 的历史提交数与最后提交（b580b3d）'),
    '工作区状态': ('核对', 'git status 空输出，工作区干净 ✓'),
    '状态词演化': ('历史', '8 个提交 × 4 份文档的状态词计数'),
    '结论': ('核对', '核对方式/HEAD/工作区/内容/排版/表格；不一致项：无'),
}
NOTE = ('18 个文件均为 2026-12-21 一次核对导出的静态快照（修改时间均 2026-12-23 11:26:21），内容未改动；'
        '核对时 HEAD = origin/main = 0c39191（历史快照，非当前 HEAD）。根目录 10 个 = 5 组 ×（md 表格版 + _tab 制表符版）；'
        'tabs/ 8 个 = 整册 8 表拆出的单表。')


def list_txt():
    """git 已跟踪的 output/*.txt，保持 git ls-files 顺序（根目录字典序，再 tabs/ 字典序）。"""
    raw = subprocess.run(['git', '-C', ROOT, 'ls-files', '-z', '--', 'output'],
                         capture_output=True).stdout.decode('utf-8')
    return [p for p in raw.split('\0') if p.lower().endswith('.txt')]


def main():
    files = list_txt()
    assert len(files) == 18, f'期望 18 个 txt，实际 {len(files)}'

    wb = Workbook()
    ws = wb.active
    ws.title = '18个txt对照'

    head_font = Font(color='FFFFFF', bold=True, size=11)
    head_fill = PatternFill('solid', fgColor='4472C4')
    thin = Side(style='thin', color='B0B0B0')
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    wrap = Alignment(wrap_text=True, vertical='center')
    center = Alignment(horizontal='center', vertical='center', wrap_text=True)
    right = Alignment(horizontal='right', vertical='center')

    headers = ['序号', '文件路径', '格式', '归属分组', '类别', '大小(B)', '行数', '修改时间', '文件写的是什么', '首行标题']
    ws.append(headers)
    for c in range(1, len(headers) + 1):
        cell = ws.cell(row=1, column=c)
        cell.font = head_font
        cell.fill = head_fill
        cell.border = border
        cell.alignment = center

    for i, path in enumerate(files, 1):
        fp = os.path.join(ROOT, path)
        size = os.path.getsize(fp)
        mtime = __import__('datetime').datetime.fromtimestamp(os.path.getmtime(fp)).strftime('%Y-%m-%d %H:%M:%S')
        with open(fp, encoding='utf-8', newline='') as f:
            content = f.read()
        lines = content.replace('\r\n', '\n').rstrip('\n').split('\n')
        first = lines[0] if lines else ''
        if path.startswith('output/tabs/'):
            name = os.path.basename(path)
            key = name.split('_tab')[0]
            cat, desc = TABS[key]
            group = 'tabs/' + key
            fmt = 'tab'
        else:
            is_tab = path.endswith('_tab.txt')
            base = os.path.splitext(os.path.basename(path))[0]
            if is_tab:
                base = base[: -len('_tab')]
            m = re.match(r'^(.*?)(?:_\d{8}_v\d+)?$', base)
            key = next((k for k in GROUPS if k == m.group(1)), None)
            if key is None:
                key = next(k for k in GROUPS if base.startswith(k))
            cat, desc = GROUPS[key]
            group = key
            fmt = 'tab' if is_tab else 'md'
        ws.append([i, path, fmt, group, cat, size, len(lines), mtime, desc, first])

    total_row = len(files) + 2  # 表头 1 行 + 18 数据 → 第 20 行
    ws.cell(row=total_row, column=1, value='合计')
    ws.cell(row=total_row, column=6, value=f'=SUM(F2:F{total_row - 1})')
    ws.cell(row=total_row, column=7, value=f'=SUM(G2:G{total_row - 1})')
    ws.cell(row=total_row, column=9, value=f'=COUNTA(A2:A{total_row - 1})&" 个文件 · 共 "&TEXT(F{total_row},"#,##0")&" B"')
    for c in range(1, len(headers) + 1):
        cell = ws.cell(row=total_row, column=c)
        cell.font = Font(bold=True, color='2F5597')
        cell.fill = PatternFill('solid', fgColor='D9E2F3')
        cell.border = border
        cell.alignment = right if c in (6, 7) else Alignment(vertical='center')

    note_row = total_row + 1
    ws.cell(row=note_row, column=1, value='注')
    ws.cell(row=note_row, column=2, value=NOTE)
    ws.cell(row=note_row, column=1).font = Font(color='6B7280', italic=True, size=10)
    ws.cell(row=note_row, column=2).font = Font(color='6B7280', italic=True, size=10)
    ws.merge_cells(start_row=note_row, start_column=2, end_row=note_row, end_column=len(headers))
    ws.cell(row=note_row, column=2).alignment = Alignment(wrap_text=True, vertical='top')

    for r in range(2, total_row):
        for c in range(1, len(headers) + 1):
            cell = ws.cell(row=r, column=c)
            cell.border = border
            if c in (1, 3, 5, 8):
                cell.alignment = center
            elif c in (6, 7):
                cell.alignment = right
                cell.number_format = '#,##0'
            else:
                cell.alignment = wrap
        ws.cell(row=r, column=1).value = r - 1

    widths = {'A': 6, 'B': 52, 'C': 7, 'D': 30, 'E': 7, 'F': 10, 'G': 7, 'H': 19, 'I': 46, 'J': 40}
    for col, w in widths.items():
        ws.column_dimensions[col].width = w
    ws.freeze_panes = 'A2'
    ws.auto_filter.ref = f'A1:{get_column_letter(len(headers))}{total_row - 1}'
    # 打开时强制重算：合计行的 SUM/COUNTA 公式在 WPS/Excel 里自动刷新（否则部分查看器显示公式原文）
    wb.calculation.fullCalcOnLoad = True

    wb.save(OUT)
    print(f'saved: {OUT} ({len(files)} 行)')


if __name__ == '__main__':
    main()
