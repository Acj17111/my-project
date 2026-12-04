# -*- coding: utf-8 -*-
"""导出《PostgreSQL自启动-108行草案逐格核对表.xlsx》

把《108项待定单元格认领草案清单》Sheet1 的 108 行原样、按原顺序导出，
每行每字段独占一格，新增行号列与 4 个可填写的核对标注列，便于逐行逐格比对。
"""
from copy import copy
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.formatting.rule import CellIsRule

SRC = r"D:/workbuddy/2026-11-13-19-31-51/PostgreSQL自启动-108项待定单元格认领草案清单.xlsx"
OUT = r"D:/workbuddy/2026-11-13-19-31-51/PostgreSQL自启动-108行草案逐格核对表.xlsx"

GREEN, DARK, MUTED, WHITE = "2F9E6F", "1F2937", "5B6572", "FFFFFF"
GRID, TOFILL, TITLE_BG = "D9DEE5", "FFFEF5", "EAF3EE"
ZEBRA = "F7F9FB"
thin = Side(style="thin", color=GRID)
medium = Side(style="medium", color=GREEN)
BORDER_ALL = Border(left=thin, right=thin, top=thin, bottom=thin)
FONT_BODY = Font(name="微软雅黑", size=10, color=DARK)
FONT_HEAD = Font(name="微软雅黑", size=11, bold=True, color=WHITE)

HDR = ["行号", "对应草案清单行号", "所属工作表", "单元格坐标", "事项编号",
       "任务名称", "分类 / 阶段", "字段类型", "原值",
       "建议负责人（角色 · 待确认）", "建议处理日期（草案）", "值类型",
       "依据 / 推导说明", "确认状态", "确认后填写（真名 / 真实日期）",
       "核对结果", "核对备注", "核对人"]
W = {"A": 8, "B": 18, "C": 20, "D": 13, "E": 12, "F": 34, "G": 12,
     "H": 16, "I": 10, "J": 26, "K": 20, "L": 16, "M": 56, "N": 13,
     "O": 30, "P": 14, "Q": 32, "R": 14}

src = openpyxl.load_workbook(SRC, data_only=True)
sws = src["逐项核对清单"]
source_rows = [[sws.cell(r, c).value for c in range(1, 15)]
               for r in range(2, 110)]
assert len(source_rows) == 108
assert [x[0] for x in source_rows] == list(range(1, 109)), "原顺序须为 1..108"

wb = openpyxl.Workbook()
ws = wb.active
ws.title = "逐行逐格核对表"
ws.sheet_view.showGridLines = False
ws.sheet_properties.pageSetUpPr.fitToPage = True
ws.page_setup.orientation = "landscape"
ws.page_setup.fitToWidth = 1
ws.page_setup.fitToHeight = 0
ws.print_title_rows = "1:1"

# 表头
for c, h in enumerate(HDR, start=1):
    cell = ws.cell(row=1, column=c, value=h)
    cell.fill = PatternFill("solid", fgColor=GREEN)
    cell.font = FONT_HEAD
    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    cell.border = BORDER_ALL
ws.row_dimensions[1].height = 38

# 数据：A 行号、B 源行号、C..N = 源清单 B..M、O = 源清单 N、P/Q/R 新增空列
for idx, s in enumerate(source_rows):
    r = idx + 2
    group_start = (idx % 3 == 0)          # 每 3 行（一个事项的 F/G/H）一组
    zebra = WHITE if (idx // 3) % 2 == 0 else ZEBRA
    vals = [s[0], idx + 2] + s[1:] + [None, None, None]
    for c, v in enumerate(vals, start=1):
        cell = ws.cell(row=r, column=c, value=v)
        cell.font = FONT_BODY
        cell.border = Border(left=thin, right=thin,
                             top=medium if group_start else thin, bottom=thin)
        cell.alignment = Alignment(
            horizontal="left" if c in (6, 13, 15, 17) else "center",
            vertical="center", wrap_text=c in (6, 13, 15, 17))
        cell.fill = PatternFill("solid", fgColor=zebra)
        if c == 11:
            cell.number_format = "yyyy-mm-dd"
        if c in (15, 16, 17, 18):        # 可填写的核对标注列
            cell.fill = PatternFill("solid", fgColor=TOFILL)
    ws.row_dimensions[r].height = 34

for col, w in W.items():
    ws.column_dimensions[col].width = w
ws.auto_filter.ref = "A1:R109"
ws.freeze_panes = "E2"

dv_conf = DataValidation(type="list", formula1='"待确认,已确认,不适用"',
                         allow_blank=True)
dv_result = DataValidation(type="list", formula1='"通过,需修改,待补充"',
                           allow_blank=True)
dv_result.promptTitle = "逐格核对结果"
dv_result.prompt = "比对源文件对应单元格后选择：通过 / 需修改 / 待补充。"
dv_result.showInputMessage = True
for dv, rng in ((dv_conf, "N2:N109"), (dv_result, "P2:P109")):
    ws.add_data_validation(dv)
    dv.add(rng)

for val, bg, fg in (("已确认", "C6EFCE", "006100"), ("待确认", "FFEB9C", "9C6500")):
    ws.conditional_formatting.add("N2:N109", CellIsRule(
        operator="equal", formula=[f'"{val}"'],
        fill=PatternFill("solid", fgColor=bg),
        font=Font(name="微软雅黑", size=10, color=fg)))
for val, bg, fg in (("通过", "C6EFCE", "006100"),
                    ("需修改", "FFC7CE", "9C0006"),
                    ("待补充", "FFEB9C", "9C6500")):
    ws.conditional_formatting.add("P2:P109", CellIsRule(
        operator="equal", formula=[f'"{val}"'],
        fill=PatternFill("solid", fgColor=bg),
        font=Font(name="微软雅黑", size=10, color=fg)))
ws.protection.sheet = False

# ---------------------------------------------------------------------
# Sheet2 字段说明与核对规则
# ---------------------------------------------------------------------
wi = wb.create_sheet("字段说明与核对规则")
wi.sheet_view.showGridLines = False
for col, w in {"A": 24, "B": 18, "C": 52, "D": 42}.items():
    wi.column_dimensions[col].width = w


def section(row, text):
    wi.merge_cells(start_row=row, start_column=1, end_row=row, end_column=4)
    for c in range(1, 5):
        wi.cell(row=row, column=c).fill = PatternFill("solid", fgColor=GREEN)
    cell = wi.cell(row=row, column=1, value=text)
    cell.font = FONT_HEAD
    cell.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    wi.row_dimensions[row].height = 26


def note(row, text, height=30, bold=False):
    wi.merge_cells(start_row=row, start_column=1, end_row=row, end_column=4)
    cell = wi.cell(row=row, column=1, value=text)
    cell.font = Font(name="微软雅黑", size=10, bold=bold,
                     color=DARK if bold else MUTED)
    cell.alignment = Alignment(horizontal="left", vertical="center",
                               wrap_text=True, indent=1)
    wi.row_dimensions[row].height = height


section(1, "一、18 列字段口径（表头已标明各字段）")
for c, h in enumerate(["列名", "来源", "含义 / 填写规则", "示例"], start=1):
    cell = wi.cell(row=2, column=c, value=h)
    cell.fill = PatternFill("solid", fgColor="E3F0FF")
    cell.font = Font(name="微软雅黑", size=10, bold=True, color=DARK)
    cell.alignment = Alignment(horizontal="center", vertical="center")
    cell.border = BORDER_ALL
wi.row_dimensions[2].height = 24

RULES = [
    ("行号", "新增", "本表 1–108，按原始顺序连续编号；不重排", "1、2、3 … 108"),
    ("对应草案清单行号", "新增", "对应《108项认领草案清单》Sheet1 的 Excel 行号 2–109，便于回查", "2、3、4 … 109"),
    ("所属工作表", "原样", "该单元格所属的源跟进表", "阻塞问题跟进表 / S0-S5任务跟进表"),
    ("单元格坐标", "原样", "源跟进表中的真实单元格坐标，按此定位比对", "F2、G2、H2 … H28"),
    ("事项编号", "原样", "源清单事项编号", "S2-1 / S0-01"),
    ("任务名称", "原样", "源清单任务名称", "真实 Restart-Computer 未进行"),
    ("分类 / 阶段", "原样", "S2/S4 或 S0–S5，可按此列筛选", "S2、S4、S0 … S5"),
    ("字段类型", "原样", "负责人 / 计划开始时间 / 计划完成时间，各 36 格", "负责人"),
    ("原值", "原样", "源跟进表中该单元格的当前值，统一「待定」", "待定"),
    ("建议负责人（角色 · 待确认）", "原样", "草案角色，不是真实姓名；确认后在 O 列填姓名", "系统管理员 / 脚本维护人"),
    ("建议处理日期（草案）", "原样", "草案窗口日期，yyyy-mm-dd；不是已确认排期", "2026-12-07"),
    ("值类型", "原样", "统一「草案 · 待确认」", "草案 · 待确认"),
    ("依据 / 推导说明", "原样", "该草案值的推导依据", "源数据 J 列建议主责角色 …"),
    ("确认状态", "原样", "统一「待确认」；下拉可选 已确认 / 不适用", "待确认"),
    ("确认后填写（真名 / 真实日期）", "原样·留空", "负责人行填真实姓名，日期行填 yyyy-mm-dd 真实日期", "（空，待填）"),
    ("核对结果", "新增·留空", "逐格比对后下拉选择 通过 / 需修改 / 待补充，自动上色", "（空，待填）"),
    ("核对备注", "新增·留空", "记录差异、需修改内容或补充说明", "（空，待填）"),
    ("核对人", "新增·留空", "填核对人姓名", "（空，待填）"),
]
for i, rowdata in enumerate(RULES, start=3):
    for c, v in enumerate(rowdata, start=1):
        cell = wi.cell(row=i, column=c, value=v)
        cell.font = FONT_BODY
        cell.alignment = Alignment(horizontal="left" if c in (3, 4) else "center",
                                   vertical="center", wrap_text=c in (3, 4))
        cell.border = BORDER_ALL
        if c == 1:
            cell.fill = PatternFill("solid", fgColor=TITLE_BG)
    wi.row_dimensions[i].height = 30

section(22, "二、逐行逐格比对与标注流程")
note(23, "1）按 C 列「所属工作表」+ D 列「单元格坐标」到源跟进表定位该单元格，核对 I 列「原值」是否仍为「待定」。", 26)
note(24, "2）核对 J/K 列草案值：是否认领该负责人角色、是否同意该建议日期；确认后在 O 列填真名 / 真实日期，并把 N 列改为「已确认」。", 30)
note(25, "3）在 P 列选择核对结果，Q 列记录差异或意见，R 列填核对人；三列均为淡黄底、可直接录入。", 26)
note(26, "4）每 3 行（同一事项的 F/G/H）为一组，组首有粗上边框、组内斑马纹；冻结 E2、筛选 A1:R109，横向滚动时行号与坐标始终可见。", 30, bold=True)

section(28, "三、统计（公式自动引用核对表，勿手工改动数值）")
for c, h in enumerate(["统计项", "数值", "口径"], start=1):
    cell = wi.cell(row=29, column=c, value=h)
    cell.fill = PatternFill("solid", fgColor="E3F0FF")
    cell.font = Font(name="微软雅黑", size=10, bold=True, color=DARK)
    cell.alignment = Alignment(horizontal="center", vertical="center")
    cell.border = BORDER_ALL
wi.row_dimensions[29].height = 24
PROG = [
    ("导出行数", "=COUNTA('逐行逐格核对表'!$A$2:$A$109)", "108，保留原始顺序"),
    ("负责人字段", '=COUNTIF(\'逐行逐格核对表\'!$H$2:$H$109,"负责人")', "36"),
    ("计划开始时间字段", '=COUNTIF(\'逐行逐格核对表\'!$H$2:$H$109,"计划开始时间")', "36"),
    ("计划完成时间字段", '=COUNTIF(\'逐行逐格核对表\'!$H$2:$H$109,"计划完成时间")', "36"),
    ("待确认", '=COUNTIF(\'逐行逐格核对表\'!$N$2:$N$109,"待确认")', "初始 108"),
    ("已确认", '=COUNTIF(\'逐行逐格核对表\'!$N$2:$N$109,"已确认")', "初始 0"),
    ("已完成核对格数", "=COUNTA('逐行逐格核对表'!$P$2:$P$109)", "P 列非空格数，初始 0"),
    ("核对完成率", "=IF(B30=0,0,B36/B30)", "已完成核对 / 导出行数"),
]
for i, (label, formula, desc) in enumerate(PROG, start=30):
    wi.cell(row=i, column=1, value=label)
    wi.cell(row=i, column=2, value=formula)
    wi.cell(row=i, column=3, value=desc)
    for c in range(1, 4):
        cell = wi.cell(row=i, column=c)
        cell.font = FONT_BODY
        cell.alignment = Alignment(horizontal="left" if c != 2 else "center",
                                   vertical="center", wrap_text=c == 3)
        cell.border = BORDER_ALL
    wi.row_dimensions[i].height = 24
wi.cell(row=37, column=2).number_format = "0.0%"

section(39, "四、边界声明")
note(40, "本表是《108项待定单元格认领草案清单》的原样导出，内容全部为「草案 · 待确认」："
         "源资料没有真实姓名与已确认日期，J 列是建议角色、K 列是草案日期，不代表已指派或已排期。", 34)
note(41, "导出未修改任何源文件；源跟进表的 108 格仍为「待定」，认领草案清单也保持原状。"
         "全部核对确认后再统一回填。截至 2026-12-03 21:46，G0 仍未闭环，P3 / P4 / 4A 不得放行。", 32)

wb.save(OUT)
print("SAVED:", OUT)
print("导出数据行:", len(source_rows), " 列数:", len(HDR))
