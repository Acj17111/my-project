# -*- coding: utf-8 -*-
"""生成《PostgreSQL自启动-108项待定单元格认领草案清单.xlsx》

背景：源资料只有「涉及相关方 / 建议主责」这类角色，没有真实姓名；
也没有任何已确认的处理日期。因此本清单是「认领草案」，不是已确认事实。
- 不修改当前预览的《...任务与阻塞问题跟进表.xlsx》，其 108 格仍保持「待定」。
- 逐格（108 行）给出建议负责人（角色）与建议处理日期（草案），并留「确认后填写」列。
- 按负责人分组（36 行），便于同一负责人的多个单元格成组核对。
"""
from datetime import date, timedelta
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.formatting.rule import CellIsRule

SRC = r"D:/workbuddy/2026-11-13-19-31-51/PostgreSQL自启动任务与阻塞问题跟进表.xlsx"
OUT = r"D:/workbuddy/2026-11-13-19-31-51/PostgreSQL自启动-108项待定单元格认领草案清单.xlsx"

GREEN, DARK, MUTED, WHITE = "2F9E6F", "1F2937", "5B6572", "FFFFFF"
GRID, TOFILL, TITLE_BG = "D9DEE5", "FFFEF5", "EAF3EE"
thin = Side(style="thin", color=GRID)
medium = Side(style="medium", color=GREEN)
BORDER_ALL = Border(left=thin, right=thin, top=thin, bottom=thin)
FONT_BODY = Font(name="微软雅黑", size=10, color=DARK)
FONT_HEAD = Font(name="微软雅黑", size=11, bold=True, color=WHITE)

# 建议主责：阻塞表按内容推导，任务表直接用源数据中的建议主责角色
OWNER_BLOCKERS = {
    "S2-1": "系统管理员", "S4-1": "系统管理员", "S4-2": "脚本维护人",
    "S2-2": "脚本维护人", "S2-3": "系统管理员", "S4-4": "后端负责人",
    "S2-4": "脚本维护人", "S2-5": "脚本维护人", "S4-3": "后端负责人",
}
ROLE_FILL = {
    "系统管理员": "E3F0FF", "脚本维护人": "FFF2E0", "后端负责人": "E7F5E9",
    "DBA / 运维": "E2F4F4", "测试 / 验收人": "F1E9FB",
    "运维验收人": "FCE9E9", "项目负责人": "EAF3EE",
}
# 建议窗口（草案）：以「管理员会话 / 维护窗口获批日」为基准 T0 = 2026-12-07
DATE_BASE = {
    "P0 阻断级": date(2026, 12, 7), "P1 高": date(2026, 12, 8),
    "P2 中": date(2026, 12, 9),
    "S0": date(2026, 12, 7), "S1": date(2026, 12, 8),
    "S2": date(2026, 12, 9), "S3": date(2026, 12, 9),
    "S4": date(2026, 12, 10), "S5": date(2026, 12, 10),
}

src = openpyxl.load_workbook(SRC, data_only=True)
items, rows = [], []
for sheet, last, kind in (("阻塞问题跟进表", 10, "blocker"),
                          ("S0-S5任务跟进表", 28, "task")):
    ws = src[sheet]
    for r in range(2, last + 1):
        tid = ws.cell(r, 2).value
        name = ws.cell(r, 3).value
        stage = ws.cell(r, 4).value
        level = ws.cell(r, 5).value
        party = ws.cell(r, 10).value
        owner = OWNER_BLOCKERS[tid] if kind == "blocker" else party
        base = DATE_BASE[level if kind == "blocker" else stage]
        items.append(dict(tid=tid, name=name, sheet=sheet, stage=stage,
                          level=level, owner=owner, base=base, row=r))
        for col, field in (("F", "负责人"), ("G", "计划开始时间"),
                           ("H", "计划完成时间")):
            planned = base if field != "计划完成时间" else base + timedelta(days=1)
            if field == "负责人":
                reason = "源数据 J 列建议主责角色；资料中无真实姓名，需相关方确认后填姓名"
            elif field == "计划开始时间":
                reason = ("按 S0→S5 依赖链 / P0→P1→P2 优先级推导的草案窗口日；"
                          "T0 = 管理员会话与维护窗口获批日（待定）")
            else:
                reason = "草案窗口次日；需维护窗口审批与相关方确认"
            rows.append([
                None, sheet, f"{col}{r}", tid, name, stage, field, "待定",
                owner, planned, "草案 · 待确认", reason, "待确认", None])
for i, row in enumerate(rows, start=1):
    row[0] = i
assert len(items) == 36 and len(rows) == 108

# ---------------------------------------------------------------------
# Sheet1 逐项核对清单（108 行 = 36 事项 × 3 字段）
# ---------------------------------------------------------------------
wb = openpyxl.Workbook()
s1 = wb.active
s1.title = "逐项核对清单"
s1.sheet_view.showGridLines = False
H1 = ["序号", "所属工作表", "单元格", "事项编号", "任务名称", "分类 / 阶段",
      "字段类型", "原值", "建议负责人（角色 · 待确认）", "建议处理日期（草案）",
      "值类型", "依据 / 推导说明", "确认状态", "确认后填写（真名 / 真实日期）"]
W1 = {"A": 8, "B": 20, "C": 11, "D": 12, "E": 34, "F": 12, "G": 16,
      "H": 10, "I": 26, "J": 20, "K": 16, "L": 56, "M": 13, "N": 30}
for c, h in enumerate(H1, start=1):
    cell = s1.cell(row=1, column=c, value=h)
    cell.fill = PatternFill("solid", fgColor=GREEN)
    cell.font = FONT_HEAD
    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    cell.border = BORDER_ALL
s1.row_dimensions[1].height = 34

prev_tid = None
for i, row in enumerate(rows, start=2):
    top = medium if row[3] != prev_tid else thin
    for c, v in enumerate(row, start=1):
        cell = s1.cell(row=i, column=c, value=v)
        cell.font = FONT_BODY
        cell.border = Border(left=thin, right=thin, top=top, bottom=thin)
        cell.alignment = Alignment(
            horizontal="left" if c in (5, 12, 14) else "center",
            vertical="center", wrap_text=c in (5, 12, 14))
        if c == 10:
            cell.number_format = "yyyy-mm-dd"
            cell.fill = PatternFill("solid", fgColor=TOFILL)
        elif c == 9:
            cell.fill = PatternFill("solid", fgColor=ROLE_FILL.get(v, WHITE))
        elif c == 11:
            cell.fill = PatternFill("solid", fgColor="FCF3CF")
        elif c == 14:
            cell.fill = PatternFill("solid", fgColor=TOFILL)
    s1.row_dimensions[i].height = 34
    prev_tid = row[3]
for col, w in W1.items():
    s1.column_dimensions[col].width = w
s1.auto_filter.ref = "A1:N109"
s1.freeze_panes = "E2"

dv_conf = DataValidation(type="list", formula1='"待确认,已确认,不适用"',
                         allow_blank=True)
s1.add_data_validation(dv_conf)
dv_conf.add("M2:M109")
dv_field = DataValidation(type="list",
                          formula1='"负责人,计划开始时间,计划完成时间"',
                          allow_blank=True)
s1.add_data_validation(dv_field)
dv_field.add("G2:G109")
for val, bg, fg in (("已确认", "C6EFCE", "006100"),
                    ("待确认", "FFEB9C", "9C6500")):
    s1.conditional_formatting.add("M2:M109", CellIsRule(
        operator="equal", formula=[f'"{val}"'],
        fill=PatternFill("solid", fgColor=bg),
        font=Font(name="微软雅黑", size=10, color=fg)))
s1.protection.sheet = False

# ---------------------------------------------------------------------
# Sheet2 按负责人分组（36 行，每事项一行，含 3 个单元格坐标）
# ---------------------------------------------------------------------
s2 = wb.create_sheet("按负责人分组")
s2.sheet_view.showGridLines = False
H2 = ["序号", "建议负责人（角色 · 待确认）", "事项编号", "任务名称",
      "所属工作表", "负责人单元格", "开始时间单元格", "完成时间单元格",
      "建议处理日期（草案）", "本事项单元格数", "确认状态"]
W2 = {"A": 8, "B": 28, "C": 12, "D": 36, "E": 20, "F": 16,
      "G": 18, "H": 18, "I": 20, "J": 16, "K": 13}
for c, h in enumerate(H2, start=1):
    cell = s2.cell(row=1, column=c, value=h)
    cell.fill = PatternFill("solid", fgColor=GREEN)
    cell.font = FONT_HEAD
    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    cell.border = BORDER_ALL
s2.row_dimensions[1].height = 34

ROLE_ORDER = ["系统管理员", "脚本维护人", "后端负责人", "DBA / 运维",
              "测试 / 验收人", "运维验收人", "项目负责人"]
grouped = sorted(items, key=lambda x: (ROLE_ORDER.index(x["owner"])
                                      if x["owner"] in ROLE_ORDER else 99,
                                      x["sheet"], x["row"]))
prev_owner = None
for i, it in enumerate(grouped, start=2):
    r = it["row"]
    vals = [i - 1, it["owner"], it["tid"], it["name"], it["sheet"],
            f"F{r}", f"G{r}", f"H{r}", it["base"], 3, "待确认"]
    top = medium if it["owner"] != prev_owner else thin
    for c, v in enumerate(vals, start=1):
        cell = s2.cell(row=i, column=c, value=v)
        cell.font = FONT_BODY
        cell.border = Border(left=thin, right=thin, top=top, bottom=thin)
        cell.alignment = Alignment(horizontal="left" if c == 4 else "center",
                                   vertical="center", wrap_text=c == 4)
        if c == 9:
            cell.number_format = "yyyy-mm-dd"
        if c == 2:
            cell.fill = PatternFill("solid", fgColor=ROLE_FILL.get(v, WHITE))
            cell.font = Font(name="微软雅黑", size=10, bold=True, color=DARK)
    s2.row_dimensions[i].height = 30
    prev_owner = it["owner"]
for col, w in W2.items():
    s2.column_dimensions[col].width = w
s2.auto_filter.ref = "A1:K37"
s2.freeze_panes = "D2"
s2.protection.sheet = False

# ---------------------------------------------------------------------
# Sheet3 说明与边界
# ---------------------------------------------------------------------
s3 = wb.create_sheet("说明与边界")
s3.sheet_view.showGridLines = False
for col, w in {"A": 20, "B": 18, "C": 46, "D": 46}.items():
    s3.column_dimensions[col].width = w


def section(row, text):
    s3.merge_cells(start_row=row, start_column=1, end_row=row, end_column=4)
    for c in range(1, 5):
        s3.cell(row=row, column=c).fill = PatternFill("solid", fgColor=GREEN)
    cell = s3.cell(row=row, column=1, value=text)
    cell.font = FONT_HEAD
    cell.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    s3.row_dimensions[row].height = 26


def note(row, text, height=30, bold=False):
    s3.merge_cells(start_row=row, start_column=1, end_row=row, end_column=4)
    cell = s3.cell(row=row, column=1, value=text)
    cell.font = Font(name="微软雅黑", size=10, bold=bold,
                     color=DARK if bold else MUTED)
    cell.alignment = Alignment(horizontal="left", vertical="center",
                               wrap_text=True, indent=1)
    s3.row_dimensions[row].height = height


section(1, "一、重要边界：本清单是「认领草案」，不是已确认事实")
note(2, "源资料中没有真实姓名，只有「涉及相关方 / 建议主责」这类角色；也没有任何已确认的处理日期，"
        "只有「待排期」。因此 I 列填的是建议角色（不是姓名），J 列填的是建议窗口日期（草案，不是事实）。"
        "所有 108 行的值类型均标注「草案 · 待确认」、确认状态均为「待确认」。", 44)
note(3, "为避免污染事实基线，本轮未修改当前预览的《PostgreSQL自启动任务与阻塞问题跟进表.xlsx》，"
        "其 F/G/H 三列 108 个单元格仍全部为「待定」。本清单是独立草案文件，供相关方逐项核对与认领。", 36)
note(4, "N 列「确认后填写」留空：负责人行请填真实姓名，日期行请填 yyyy-mm-dd 真实日期；"
        "确认后把 M 列改为「已确认」。全部确认后，可据此一键回填正式跟进表。", 32, bold=True)

section(6, "二、108 格的构成与逐项核对方法")
note(7, "108 = 36 个事项 × 3 个待定字段：F 列「负责人」36 格、G 列「计划开始时间」36 格、"
        "H 列「计划完成时间」36 格。Sheet1「逐项核对清单」共 108 行，每行对应一个真实单元格坐标"
        "（如 阻塞问题跟进表!F2），可直接在源文件里按坐标定位核对。", 36)
note(8, "Sheet2「按负责人分组」把 36 个事项按建议角色分成 7 组，每事项一行并列出其 F/G/H 三个单元格坐标，"
        "同一负责人的多个单元格连续排列，组首有分组线，便于成组认领。", 32)

section(10, "三、建议排期口径（全部为草案）")
note(11, "基准 T0 = 「允许修改服务的管理员会话 / 维护窗口获批日」，草案取 2026-12-07（周一），实际日期待审批。"
         "阻塞表：P0 → T0、P1 → T0+1、P2 → T0+2；任务表：S0 → T0、S1 → T0+1、S2/S3 → T0+2、"
         "S4/S5 → T0+3。G 列取阶段基准日，H 列取次日，同一草案窗口内完成。", 40)
note(12, "该排期只体现 G0 → S2 → S3 → S4 → S5 的依赖顺序与优先级，不代表已排期、已审批或已执行；"
         "S4 的真实重启还须业务方批准维护窗口。", 28)

section(14, "四、统计（公式自动引用 Sheet1，勿手工改动数值）")
for c, h in enumerate(["统计项", "数值", "口径"], start=1):
    cell = s3.cell(row=15, column=c, value=h)
    cell.fill = PatternFill("solid", fgColor="E3F0FF")
    cell.font = Font(name="微软雅黑", size=10, bold=True, color=DARK)
    cell.alignment = Alignment(horizontal="center", vertical="center")
    cell.border = BORDER_ALL
s3.row_dimensions[15].height = 24
PROG = [
    ("待定单元格总数", "=COUNTA('逐项核对清单'!$C$2:$C$109)", "108 = 36 × 3"),
    ("负责人字段", '=COUNTIF(\'逐项核对清单\'!$G$2:$G$109,"负责人")', "F 列 36 格"),
    ("计划开始时间字段", '=COUNTIF(\'逐项核对清单\'!$G$2:$G$109,"计划开始时间")', "G 列 36 格"),
    ("计划完成时间字段", '=COUNTIF(\'逐项核对清单\'!$G$2:$G$109,"计划完成时间")', "H 列 36 格"),
    ("日期字段合计", "=SUM(B18:B19)", "72 = 36 + 36"),
    ("待确认", '=COUNTIF(\'逐项核对清单\'!$M$2:$M$109,"待确认")', "全部 108 行"),
    ("已确认", '=COUNTIF(\'逐项核对清单\'!$M$2:$M$109,"已确认")', "初始 0"),
    ("确认率", "=IF(B16=0,0,B22/B16)", "已确认 / 总数"),
]
for i, (label, formula, desc) in enumerate(PROG, start=16):
    s3.cell(row=i, column=1, value=label)
    s3.cell(row=i, column=2, value=formula)
    s3.cell(row=i, column=3, value=desc)
    for c in range(1, 4):
        cell = s3.cell(row=i, column=c)
        cell.font = FONT_BODY
        cell.alignment = Alignment(horizontal="left" if c != 2 else "center",
                                   vertical="center", wrap_text=c == 3)
        cell.border = BORDER_ALL
    s3.row_dimensions[i].height = 24
s3.cell(row=23, column=2).number_format = "0.0%"

section(25, "五、放行条件与状态声明")
note(26, "P0 三项全部消解 → S2 一次调用完成 A→D → S3 业务验证通过 → S4 真实重启且不手工干预 → "
         "S5 -VerifyOnly 退出码 0 且日志 / SCM 事件复核通过，方可判定 G0 闭环；闭环后依次放行 "
         "P3 → 4A → 阶段 2/3 → P4。", 36)
note(27, "截至 2026-12-03 21:39：postgresql-17 仍 Stopped / Manual，S2 的 A→B→C→D 未执行，"
         "S4 真实重启未进行，G0 未闭环，P3 / P4 / 4A 均不得放行。填写建议负责人与草案日期"
         "既不等于已指派，也不等于变更已执行；本轮未执行任何系统变更。", 36)

wb.save(OUT)
print("SAVED:", OUT)
print("逐项清单行数:", len(rows), " 分组事项数:", len(grouped))
print("负责人分组:", {r: sum(1 for x in grouped if x["owner"] == r)
                 for r in ROLE_ORDER})
