#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把「WPS 主链 8 提交清单」导出为 Excel（便于发群 / 贴进汇报）。

- 源：docs/WPS主链8提交清单_20261225_v1.md（2026-12-25）
- 输出：docs/WPS主链8提交清单_20261225_v1.xlsx
- 工作表：
    1. 主链8提交（含补录） —— 8 个实质提交 + 对应 CI 补录提交 + 结果
    2. 时间线             —— 逐对「实质 → 补录」顺序
    3. 结果演进           —— 全量 219 份从 3 PASS/216 WARN → 219 PASS/0 WARN/0 FAIL
    4. 复跑命令           —— 命令 + 说明
- 用法：python3 scripts/export_wps_main8_commits_excel_20261225.py

写入说明（副作用）：只写 `docs/` 下的一个 xlsx，不改 docs/*.md、不改代码、不碰云端；
重复运行覆盖同名文件，无其他副作用。
"""
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

OUT = 'docs/WPS主链8提交清单_20261225_v1.xlsx'

HEAD_FILL = PatternFill('solid', fgColor='4472C4')
HEAD_FONT = Font(color='FFFFFF', bold=True, size=11)
THIN = Side(style='thin', color='B0B0B0')
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
WRAP = Alignment(wrap_text=True, vertical='top')

# ── 1. 主链 8 提交（含补录） ─────────────────────────────────────────────
MAIN = [
    ('#', '实质提交', '内容', 'CI 补录提交', '补录结果'),
    (1, '71a5e82', 'chore(scripts): 新增 docx→WPS 兼容性检查清单（只读，8 项 C1–C8）', 'a9747ce', '6 PASS / 1 SKIP'),
    (2, 'a4cb1a9', 'docs(wps): 试转 3 份 docx 重生成（Heading 样式 + 固定列宽 + 目录/页脚）', 'c7de2f1', '5 PASS / 2 SKIP'),
    (3, '299c107', 'docs(wps): 批量重生成 210 份 docx（WPS 兼容：Heading 样式 + 固定列宽 + 目录/页脚）', '21f93a6', '5 PASS / 2 SKIP'),
    (4, 'ce867c9', 'fix(check-wps): C5 表格列宽判据放宽（tblLayout=fixed 即视为固定列宽）', '0f9ad42', '6 PASS / 1 SKIP'),
    (5, '61b2dd2', 'docs(wps): P3-14_背景段 md 首行补 # 标题并重生成 docx', '66eb2df', '7/7 通过'),
    (6, '69ef341', 'docs(wps): _angtest/_at 两个测试 docx 首段加 Heading 1 样式（_angtest 表格改固定布局）', 'd1d97cf', '5 PASS / 2 SKIP'),
    (7, '959a159', 'docs: 新增 WPS 迁移兼容检查报告（2026-12-25，三件套）', '13e376d', '7/7 通过'),
    (8, '341fd1e', 'docs: 新增 WPS 迁移兼容检查·复跑命令与提交链（2026-12-25，三件套）', 'a157cf6', '7/7 通过'),
]

# ── 2. 时间线 ─────────────────────────────────────────────────────────────
TIMELINE = [
    ('顺序', '实质提交', '补录提交'),
    (1, '71a5e82', 'a9747ce'),
    (2, 'a4cb1a9', 'c7de2f1'),
    (3, '299c107', '21f93a6'),
    (4, 'ce867c9', '0f9ad42'),
    (5, '61b2dd2', '66eb2df'),
    (6, '69ef341', 'd1d97cf'),
    (7, '959a159', '13e376d'),
    (8, '341fd1e', 'a157cf6'),
]

# ── 3. 结果演进 ───────────────────────────────────────────────────────────
EVOLVE = [
    ('提交', '阶段', '全量结果（219 份）'),
    ('（基线）', '初检', '3 PASS / 216 WARN / 0 FAIL'),
    ('71a5e82', '编写检查器', '基线同左'),
    ('a4cb1a9', '试转 3 份', '3 份 PASS（其余待处理）'),
    ('299c107', '批量 210 份', '127 PASS / 92 WARN'),
    ('ce867c9', 'C5 判据放宽', '216 PASS / 3 WARN'),
    ('61b2dd2', 'P3-14 补标题', '217 PASS / 2 WARN'),
    ('69ef341', '测试 docx 加 Heading 1', '219 PASS / 0 WARN / 0 FAIL'),
    ('959a159', '正式报告', '三件套入库；报告自身 8/8 PASS'),
    ('341fd1e', '复跑命令与提交链', '三件套入库'),
]

# ── 4. 复跑命令 ───────────────────────────────────────────────────────────
CMDS = [
    ('命令', '说明'),
    ('git log --oneline --reverse 71a5e82^..959a159', '看主链 7 提交顺序（到 959a159）'),
    ('git log --oneline --reverse 71a5e82^..341fd1e', '看主链 8 提交顺序（到 341fd1e）'),
    ('node scripts/check_wps_compat_20261225.mjs', '全量 WPS 兼容检查（219 份 docx）'),
    ('node scripts/verify_ci_backfill.mjs --all', '补录合规复核（当前 48/48）'),
]

SHEETS = [
    ('主链8提交', MAIN, [5, 11, 78, 11, 16]),
    ('时间线', TIMELINE, [8, 12, 12]),
    ('结果演进', EVOLVE, [12, 26, 36]),
    ('复跑命令', CMDS, [52, 44]),
]


def style_sheet(ws, rows, widths):
    ws.append(list(rows[0]))
    for c in range(1, len(rows[0]) + 1):
        cell = ws.cell(row=1, column=c)
        cell.fill = HEAD_FILL
        cell.font = HEAD_FONT
        cell.border = BORDER
        cell.alignment = Alignment(horizontal='center', vertical='center')
    for r in rows[1:]:
        ws.append(list(r))
        for c in range(1, len(r) + 1):
            cell = ws.cell(row=ws.max_row, column=c)
            cell.border = BORDER
            cell.alignment = WRAP
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = 'A2'


def main():
    wb = Workbook()
    wb.remove(wb.active)
    for name, rows, widths in SHEETS:
        ws = wb.create_sheet(title=name)
        style_sheet(ws, rows, widths)
    wb.save(OUT)
    print('written', OUT)


if __name__ == '__main__':
    main()
