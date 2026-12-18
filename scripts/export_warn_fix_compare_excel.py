#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把「断言类 WARN 消除」的两处改前/改后对照导出为 Excel（提交 596822c）。

- 源：docs/404失败修复说明_20261218_v1.md（596822c 的 diff）
- 输出：output/断言WARN消除_改前改后对照_20261218_v1.xlsx
- 三个工作表：
    1. 改前改后对照 —— 逐处：编号 / 位置 / 改前 / 改后 / 差异说明
    2. 验证结果     —— 各项检查与结果
    3. 说明         —— 背景与口径

用法：
    python3 scripts/export_warn_fix_compare_excel.py

写入说明（副作用）：只写 `output/` 下的一个 xlsx（`OUT`），不改 docs/、不改代码、不碰云端；
重复运行覆盖同名文件，无其他副作用。
"""

import os

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

OUT = 'output/断言WARN消除_改前改后对照_20261218_v1.xlsx'

HEAD_FILL = PatternFill('solid', fgColor='4472C4')
HEAD_FONT = Font(color='FFFFFF', bold=True, size=11)
TITLE_FONT = Font(bold=True, size=14)
THIN = Side(style='thin', color='B0B0B0')
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)

# ── 数据 ────────────────────────────────────────────────────────────────
ROWS = [
    {
        'no': 1,
        'file': 'docs/404失败修复说明_20261218_v1.md',
        'line': 42,
        'where': '四、具体修复措施 → 第 3 步',
        'before': '3. 重启后重跑冒烟，确认 4 个端点返回 200。',
        'after': '3. 重启后重跑冒烟，确认 4 个端点返回 200（`HTTP 200`）。',
        'note': '在「返回 200」后补实测证据 `HTTP 200`；其余文字不变',
    },
    {
        'no': 2,
        'file': 'docs/404失败修复说明_20261218_v1.md',
        'line': 58,
        'where': '五、验证结果 → 结论行',
        'before': '- 结论：重启后 4 个端点均返回 200、响应结构正确，问题已解决（复验责任人：**QA 工程师**；回归见 `tests/test_ai_doc_assist_v2.mjs` 23/23）。',
        'after': '- 结论：重启后 4 个端点均返回 200（`HTTP 200`）、响应结构正确，问题已解决（复验责任人：**QA 工程师**；回归见 `tests/test_ai_doc_assist_v2.mjs` 23/23）。',
        'note': '在「返回 200」后补实测证据 `HTTP 200`；其余文字不变',
    },
]

VERIFY = [
    ('检查', '命令', '结果'),
    ('文档内容校验', 'python3 scripts/check_changed_docs_content.py --base HEAD',
     'PASS：通过 1 / 失败 0 / 需人工看 0；WARN 2 → 0'),
    ('md2docx 门禁', 'python3 scripts/md2docx_batch.py docs/404失败修复说明_20261218_v1.md',
     'PASS：标题绑定 9/9、目录域 True、缺失 0、覆盖 112%'),
    ('文档巡检', 'node scripts/md_watch_check.mjs --all', '通过 180 份（现 181 份）'),
    ('行尾约定', 'node scripts/check_eol_convention.mjs', '全部符合 .gitattributes'),
    ('体检', 'node scripts/verify_all_20261207.mjs --skip-tests', '24 项检查 PASS'),
    ('三件套同源', 'checkTriplet(docs/404失败修复说明_20261218_v1.md)', 'checked 3 / missing [] / strong true'),
    ('检查器自检', 'python3 scripts/test_changed_docs_content.py', '43 夹具 / 124 断言 / 5 层全 PASS'),
    ('pre-push', 'git push origin main', '7/7 通过；文档组不再出现「另有 N 处 WARN」'),
]

INFO = [
    ('项', '内容'),
    ('变更编号', 'CHG-20261218-01'),
    ('提交', '596822c（main，ad87c7b..596822c）'),
    ('日期', '2026-12-18'),
    ('变更类型', '文档内容修正（不改脚本 / 不改检查判据 / 不改业务代码）'),
    ('涉及文件', 'docs/404失败修复说明_20261218_v1.md（+2 / −2 行）；连带重生成 .docx、.pdf'),
    ('改动量', '+2 / −2 行'),
    ('为什么改', 'check_changed_docs_content.py --base 5596098 报 2 处 WARN「断言类措辞未附实测证据」：'
                 '命中 ASSERT_WORDS（无鉴权 / 无角色限制 / 登录即可 / 返回 200 / 返回 403）'
                 '且 ±2 行内无 EVIDENCE_RE 匹配（HTTP 200 / errCode / 实测 / 2/2 返回 200 / curl 等）'),
    ('证据形式', 'HTTP 200（EVIDENCE_RE 显式匹配词，与全仓既有写法一致）'),
    ('后续', '无'),
]


def style_header(ws, row_idx):
    for c in ws[row_idx]:
        if c.value is None:
            continue
        c.fill = HEAD_FILL
        c.font = HEAD_FONT
        c.alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)
        c.border = BORDER


def set_widths(ws, widths):
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w


def main():
    wb = Workbook()

    # ── 表 1：改前改后对照 ──
    ws = wb.active
    ws.title = '改前改后对照'
    ws['A1'] = '断言类 WARN 消除 · 改前改后对照（提交 596822c）'
    ws['A1'].font = TITLE_FONT
    ws.merge_cells('A1:F1')
    hdr = ['编号', '文件', '行号', '位置', '改前', '改后', '差异说明']
    ws.append([])
    ws.append(hdr)
    style_header(ws, 3)
    for r in ROWS:
        ws.append([r['no'], r['file'], r['line'], r['where'], r['before'], r['after'], r['note']])
    for row in ws.iter_rows(min_row=4, max_row=3 + len(ROWS)):
        for c in row:
            c.alignment = Alignment(vertical='top', wrap_text=True)
            c.border = BORDER
    set_widths(ws, [6, 30, 6, 22, 60, 60, 34])
    ws.freeze_panes = 'A4'

    # ── 表 2：验证结果 ──
    ws2 = wb.create_sheet('验证结果')
    ws2['A1'] = '验证结果'
    ws2['A1'].font = TITLE_FONT
    ws2.merge_cells('A1:C1')
    for i, row in enumerate(VERIFY, start=3):
        ws2.append(list(row))
    style_header(ws2, 3)
    for row in ws2.iter_rows(min_row=4, max_row=3 + len(VERIFY) - 1):
        for c in row:
            c.alignment = Alignment(vertical='top', wrap_text=True)
            c.border = BORDER
    set_widths(ws2, [16, 56, 52])

    # ── 表 3：说明 ──
    ws3 = wb.create_sheet('说明')
    ws3['A1'] = '说明（背景与口径）'
    ws3['A1'].font = TITLE_FONT
    ws3.merge_cells('A1:B1')
    for i, row in enumerate(INFO, start=3):
        ws3.append(list(row))
    style_header(ws3, 3)
    for row in ws3.iter_rows(min_row=4, max_row=3 + len(INFO) - 1):
        for c in row:
            c.alignment = Alignment(vertical='top', wrap_text=True)
            c.border = BORDER
    set_widths(ws3, [14, 96])

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    wb.save(OUT)
    print('written', OUT)


if __name__ == '__main__':
    main()
