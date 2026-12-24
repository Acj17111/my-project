#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把「注入验证 quick vs 完整模式」对照表导出为 Excel（便于贴进 CI）。

- 源：docs/T4T5注入验证_quick与完整模式输出对照_20261224_v1.md（2026-12-24）
- 输出：output/预览_注入验证_quick与完整模式对照_20261224_v1.xlsx
- 工作表：
    1. 检查项覆盖 —— 逐项：S1–S7，完整模式 / quick 是否跑
    2. 输出对照   —— 人读输出（完整 7 行 / quick 2 行）与 JSON results 长度
    3. 退出码     —— 0 / 1 / 2 两模式同口径
    4. 耗时       —— 实测
    5. 何时用哪个 —— 场景 → 用哪个
- 用法：python3 scripts/export_injection_quick_vs_full_excel.py

写入说明（副作用）：只写 `output/` 下的一个 xlsx，不改 docs/、不改代码、不碰云端；
重复运行覆盖同名文件，无其他副作用。
"""
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

OUT = 'output/预览_注入验证_quick与完整模式对照_20261224_v1.xlsx'

HEAD_FILL = PatternFill('solid', fgColor='4472C4')
HEAD_FONT = Font(color='FFFFFF', bold=True, size=11)
TITLE_FONT = Font(bold=True, size=14)
THIN = Side(style='thin', color='B0B0B0')
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
WRAP = Alignment(wrap_text=True, vertical='top')

# ── 1. 检查项覆盖 ───────────────────────────────────────────────────────
COVER = [
    ('检查项', '完整模式', '--quick'),
    ('S1 注入 runner 成功', '✓', '✓'),
    ('S2 注入 generator 成功', '✓', '✓'),
    ('S3 异步端点真 await（T4 算量）', '✓', '—'),
    ('S4 异步端点真 await（T5 生成）', '✓', '—'),
    ('S5 rejected Promise 不崩不落库', '✓', '—'),
    ('S7 注入 async 却忘声明（陷阱）', '✓', '—'),
    ('S6 回滚（清空注入）', '✓', '—'),
    ('输出项数', '7 行', '2 行'),
    ('覆盖端点 / 回滚 / 陷阱', '是', '否'),
]

# ── 2. 输出对照 ─────────────────────────────────────────────────────────
OUTPUT_CMP = [
    ('维度', '完整模式', '--quick'),
    ('人读输出行数', '7 行（S1–S7）', '2 行（S1、S2）'),
    ('结论行', '结论：✓ 注入已生效（全部 PASS）', '结论：✓ 注入已生效（全部 PASS）'),
    ('--json results 长度', '7', '2'),
    ('--json 项列表', 'S1, S2, S3, S4, S5, S7, S6', 'S1, S2'),
    ('--json ok 字段', '有（全 PASS 时 true）', '有（全 PASS 时 true）'),
]

# ── 3. 退出码 ───────────────────────────────────────────────────────────
EXIT_CMP = [
    ('退出码', '完整模式', '--quick'),
    ('0', 'S1–S7 全过', 'S1–S2 全过'),
    ('1', '任一检查 ✗（含端点没 await / rejected 崩 / 回滚失败 / 陷阱）', 'S1 或 S2 ✗（注入没生效 / 声明没记住）'),
    ('2', '环境问题（缺依赖 / 脚本异常）', '同'),
]

# ── 4. 耗时 ─────────────────────────────────────────────────────────────
TIME_CMP = [
    ('模式', '实测耗时', '说明'),
    ('完整模式', '~1.0–1.1 s', '含 Node 启动 + new OpsEngine 初始化'),
    ('--quick', '~0.9–1.1 s', '耗时与完整模式相近：差别在少 5 项检查、少 5 行输出，不是更快'),
]

# ── 5. 何时用哪个 ───────────────────────────────────────────────────────
WHEN = [
    ('场景', '用哪个'),
    ('刚注入完，只想确认「进槽了没、声明记住没」', '--quick（S1/S2，少看 5 行输出）'),
    ('接入后验收 / 上线前', '完整模式（S1–S7：含端点 await、rejected、回滚、陷阱）'),
    ('脚本化 / CI', '--json（quick 或完整）'),
]

SHEETS = [
    ('检查项覆盖', COVER, [34, 14, 14]),
    ('输出对照', OUTPUT_CMP, [24, 46, 46]),
    ('退出码', EXIT_CMP, [10, 60, 46]),
    ('耗时', TIME_CMP, [14, 16, 62]),
    ('何时用哪个', WHEN, [46, 52]),
]


def style_sheet(ws, rows, widths):
    ws.append([rows[0][0], rows[0][1], rows[0][2]] if len(rows[0]) == 3 else list(rows[0]))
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
