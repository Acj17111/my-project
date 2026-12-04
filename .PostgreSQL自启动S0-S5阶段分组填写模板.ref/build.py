# -*- coding: utf-8 -*-
"""生成《PostgreSQL自启动S0-S5阶段分组填写模板.xlsx》

设计要点：
- 主表「任务填写表」：9 列表头 + 27 行空白可填骨架，按 S0→S5 排列。
  不合并单元格、不插空行、不插小计行，用「所属阶段」列 + 阶段色块 +
  阶段首行粗上边框做分组，因此自动筛选、排序、直接填写全部可用。
- 「阶段分组视图」：用合并单元格呈现阶段分组标题，满足「合并单元格 /
  分组标题分隔」的字面要求；纯展示与打印，不参与筛选。
- 「填写说明」：字段口径、下拉枚举、设计说明、阶段分布与填写进度公式。
"""
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.formatting.rule import CellIsRule
from openpyxl.utils import get_column_letter

OUT = r"D:/workbuddy/2026-11-13-19-31-51/PostgreSQL自启动S0-S5阶段分组填写模板.xlsx"

HEADERS = ["任务编号", "任务名称", "所属阶段", "优先级", "负责人",
           "开始日期", "截止日期", "状态", "备注"]

# (阶段代码, 阶段名称, 任务编号列表, 本阶段出口条件)
STAGES = [
    ("S0", "只读基线核对", ["S0-01", "S0-02", "S0-03"],
     "形成服务身份 / 启动命令 / 端口属主的对照基准，可回滚"),
    ("S1", "确认与回滚演练（含 S1b）",
     ["S1-01", "S1-02", "S1-03", "S1-04", "S1-05", "S1-06"],
     "拒绝路径退出码 1、服务回到 Manual / Stopped，双项逆序回滚可用"),
    ("S2", "正式配置 A→B→C→D",
     ["S2-01", "S2-02", "S2-03", "S2-04", "S2-05", "S2-06", "S2-07"],
     "Auto / Running、5432 监听且属主为 postgres.exe、失败恢复三档生效"),
    ("S3", "业务验证", ["S3-01", "S3-02", "S3-03"],
     "登录 200 并取得 token，/api/groups 读到 30 条，冒烟边界已界定"),
    ("S4", "受控系统重启", ["S4-01", "S4-02", "S4-03", "S4-04"],
     "重启后未手工执行 pg_ctl start，PG 由 SCM 自动恢复，8300 手工拉起"),
    ("S5", "重启后只读验收", ["S5-01", "S5-02", "S5-03", "S5-04"],
     "-VerifyOnly 退出码 0，pg.log / SCM 事件无新增启动失败，留证归档"),
]

# 27 条任务名称（源自既有《任务分组汇总表》，仅作填写参考，不写入主表）
TASK_NAMES = [
    ("S0-01", "确认管理员会话身份"), ("S0-02", "采集服务 / 端口 / 后端基线"),
    ("S0-03", "记录基线并留证"),
    ("S1-01", "运行 -Confirm 逐项确认演练"), ("S1-02", "验证拒绝路径与逆序回滚"),
    ("S1-03", "复核演练后状态复位"), ("S1-04", "[S1b] 制作故障注入脚本副本"),
    ("S1-05", "[S1b] 运行副本验证双项逆序回滚"), ("S1-06", "[S1b] 清理副本并确认状态复位"),
    ("S2-01", "一次调用执行正式配置"), ("S2-02", "内部前置校验与原值采集"),
    ("S2-03", "步骤 A：停止手工 PG 实例（条件触发）"), ("S2-04", "步骤 B：设置启动类型为自动"),
    ("S2-05", "步骤 C：配置服务失败自动重启"), ("S2-06", "步骤 D：由 SCM 启动服务并等待就绪"),
    ("S2-07", "确认 S2 最终状态与失败处置"),
    ("S3-01", "验证登录接口"), ("S3-02", "验证项目组读取"),
    ("S3-03", "界定冒烟测试范围边界"),
    ("S4-01", "确认重启前置条件"), ("S4-02", "执行受控系统重启"),
    ("S4-03", "重启后确认 PG 由 SCM 自动拉起"), ("S4-04", "手工拉起 8300 后端并确认健康"),
    ("S5-01", "运行重启后 -VerifyOnly 只读验收"), ("S5-02", "复核日志与 SCM 事件"),
    ("S5-03", "补验业务数据读取"), ("S5-04", "归档留证并放行下游"),
]
NAME_MAP = dict(TASK_NAMES)

# ---------- 样式常量 ----------
GREEN = "2F9E6F"          # 表头主色
DARK = "1F2937"           # 正文深色字
MUTED = "5B6572"
WHITE = "FFFFFF"
GRID = "D9DEE5"
TOFILL = "FFFEF5"         # 待填写淡黄底
TITLE_BG = "EAF3EE"

STAGE_FILL = {
    "S0": "E3F0FF", "S1": "E7F5E9", "S2": "FFF2E0",
    "S3": "F1E9FB", "S4": "E2F4F4", "S5": "FCE9E9",
}
STAGE_BAR = {
    "S0": "3B7DD8", "S1": "3E9E58", "S2": "D98B26",
    "S3": "8657C5", "S4": "2E9A9A", "S5": "C85C5C",
}

thin = Side(style="thin", color=GRID)
medium = Side(style="medium", color=GREEN)
BORDER_ALL = Border(left=thin, right=thin, top=thin, bottom=thin)


def set_merged_row(ws, row, text, fill_color, font, height, align_left=True,
                   start_col=1, end_col=9, wrap=False):
    """合并整行并给合并区域每个单元格上同样的样式，保证显示一致。"""
    ws.merge_cells(start_row=row, start_column=start_col,
                   end_row=row, end_column=end_col)
    for c in range(start_col, end_col + 1):
        cell = ws.cell(row=row, column=c)
        cell.fill = PatternFill("solid", fgColor=fill_color)
    cell = ws.cell(row=row, column=start_col)
    cell.value = text
    cell.font = font
    cell.alignment = Alignment(
        horizontal="left" if align_left else "center",
        vertical="center", wrap_text=wrap, indent=1 if align_left else 0)
    ws.row_dimensions[row].height = height
    # 合并区域下边框，形成分组分隔线
    for c in range(start_col, end_col + 1):
        ws.cell(row=row, column=c).border = Border(bottom=Side(style="thin", color=GRID))


wb = openpyxl.Workbook()

# =====================================================================
# Sheet 1 —— 任务填写表（主表：纯净、可筛选、可排序、可直接填写）
# =====================================================================
ws = wb.active
ws.title = "任务填写表"
ws.sheet_properties.pageSetUpPr.fitToPage = True
ws.page_setup.orientation = "landscape"
ws.page_setup.fitToWidth = 1
ws.page_setup.fitToHeight = 0
ws.print_title_rows = "1:1"

# 表头
for c, h in enumerate(HEADERS, start=1):
    cell = ws.cell(row=1, column=c, value=h)
    cell.fill = PatternFill("solid", fgColor=GREEN)
    cell.font = Font(name="微软雅黑", size=11, bold=True, color=WHITE)
    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    cell.border = BORDER_ALL
ws.row_dimensions[1].height = 30

FILL_COLS = {2, 4, 5, 6, 7, 8, 9}   # 需要人工填写的列
row = 2
stage_first_row = {}
for code, name, ids, _exit in STAGES:
    stage_first_row[code] = row
    for tid in ids:
        # 分组分隔线：每个阶段首行加粗上边框
        top_border = medium if row == stage_first_row[code] else thin
        for c in range(1, 10):
            cell = ws.cell(row=row, column=c)
            cell.border = Border(left=thin, right=thin, top=top_border, bottom=thin)
            cell.fill = PatternFill("solid", fgColor=TOFILL if c in FILL_COLS else WHITE)
            cell.font = Font(name="微软雅黑", size=10, color=DARK)
            cell.alignment = Alignment(
                horizontal="left" if c in (2, 9) else "center",
                vertical="center", wrap_text=c in (2, 9))
        # A 列：任务编号（骨架预填）
        a = ws.cell(row=row, column=1, value=tid)
        a.font = Font(name="微软雅黑", size=10, bold=True, color=DARK)
        a.alignment = Alignment(horizontal="center", vertical="center")
        a.number_format = "@"
        # C 列：所属阶段（骨架预填 + 阶段色块）
        cc = ws.cell(row=row, column=3, value=code)
        cc.fill = PatternFill("solid", fgColor=STAGE_FILL[code])
        cc.font = Font(name="微软雅黑", size=10, bold=True, color=STAGE_BAR[code])
        cc.alignment = Alignment(horizontal="center", vertical="center")
        # 日期列格式
        for c in (6, 7):
            ws.cell(row=row, column=c).number_format = "yyyy-mm-dd"
        ws.row_dimensions[row].height = 24
        row += 1

LAST = row - 1   # 28
assert LAST == 28, LAST

# 列宽（按内容自适应计算后取上限）
widths = {"A": 14, "B": 36, "C": 12, "D": 10, "E": 16,
          "F": 14, "G": 14, "H": 12, "I": 42}
for col, w in widths.items():
    ws.column_dimensions[col].width = w

# 自动筛选 + 冻结（保留表头与前三列，横向滚动不丢任务编号/名称/阶段）
ws.auto_filter.ref = f"A1:I{LAST}"
ws.freeze_panes = "D2"

# 数据验证（下拉 / 日期）
dv_stage = DataValidation(type="list", formula1='"S0,S1,S2,S3,S4,S5"', allow_blank=True)
dv_stage.error = "请从下拉中选择 S0–S5"
dv_stage.errorTitle = "阶段代码不合法"
dv_stage.showErrorMessage = True
dv_prio = DataValidation(type="list", formula1='"高,中,低"', allow_blank=True)
dv_prio.error = "请选择 高 / 中 / 低"
dv_prio.showErrorMessage = True
dv_status = DataValidation(type="list",
                           formula1='"未开始,进行中,已完成,阻塞,不适用"', allow_blank=True)
dv_status.error = "请选择：未开始 / 进行中 / 已完成 / 阻塞 / 不适用"
dv_status.errorTitle = "状态值不合法"
dv_status.showErrorMessage = True
dv_date = DataValidation(type="date", operator="between",
                         formula1="DATE(2026,1,1)", formula2="DATE(2030,12,31)",
                         allow_blank=True)
dv_date.error = "请按 yyyy-mm-dd 填写真实日期（可留空表示待排期）"
dv_date.errorTitle = "日期格式不正确"
dv_date.showErrorMessage = True
for dv, rng in ((dv_stage, f"C2:C{LAST}"), (dv_prio, f"D2:D{LAST}"),
                (dv_status, f"H2:H{LAST}"), (dv_date, f"F2:G{LAST}")):
    ws.add_data_validation(dv)
    dv.add(rng)

# 条件格式：状态列配色 + 高优先级标红
cf_rng = f"H2:H{LAST}"
for val, bg, fg in (("已完成", "C6EFCE", "006100"),
                    ("进行中", "FFEB9C", "9C6500"),
                    ("阻塞", "FFC7CE", "9C0006"),
                    ("未开始", "EDEFF2", "5B6572"),
                    ("不适用", "E7E6E6", "5B6572")):
    ws.conditional_formatting.add(cf_rng, CellIsRule(
        operator="equal", formula=[f'"{val}"'],
        fill=PatternFill("solid", fgColor=bg),
        font=Font(name="微软雅黑", size=10, color=fg)))
ws.conditional_formatting.add(f"D2:D{LAST}", CellIsRule(
    operator="equal", formula=['"高"'],
    fill=PatternFill("solid", fgColor="FDE9E9"),
    font=Font(name="微软雅黑", size=10, bold=True, color="9C0006")))

# 不启用工作表保护：所有空白单元格可直接录入
ws.protection.sheet = False
ws.sheet_view.showGridLines = False

# =====================================================================
# Sheet 2 —— 阶段分组视图（合并单元格分组标题，阅读 / 打印用）
# =====================================================================
wv = wb.create_sheet("阶段分组视图")
wv.sheet_view.showGridLines = False
for c in range(1, 10):
    wv.column_dimensions[get_column_letter(c)].width = 14
wv.page_setup.orientation = "landscape"
wv.sheet_properties.pageSetUpPr.fitToPage = True
wv.page_setup.fitToWidth = 1

set_merged_row(wv, 1, "PostgreSQL 自启动 · S0–S5 阶段分组视图",
               GREEN, Font(name="微软雅黑", size=14, bold=True, color=WHITE),
               34, align_left=False)
set_merged_row(wv, 2,
               "本表用「合并单元格」呈现阶段分组标题，仅用于阅读与打印；"
               "实际填写、筛选、排序请到「任务填写表」，避免合并单元格破坏筛选。",
               TITLE_BG, Font(name="微软雅黑", size=10, color=MUTED),
               30, wrap=True)

r = 4
for code, name, ids, exit_cond in STAGES:
    set_merged_row(
        wv, r,
        f"  {code}   ｜   {name}   ｜   {len(ids)} 项   ｜   出口：{exit_cond}",
        STAGE_BAR[code],
        Font(name="微软雅黑", size=11, bold=True, color=WHITE),
        28, wrap=True)
    detail = "；".join(f"{tid} {NAME_MAP[tid]}" for tid in ids)
    set_merged_row(
        wv, r + 1,
        f"  任务编号 / 名称参考：{detail}",
        STAGE_FILL[code],
        Font(name="微软雅黑", size=10, color=DARK),
        34 if len(ids) <= 4 else 46, wrap=True)
    r += 3   # 留一行空白作阶段间距

set_merged_row(wv, r,
               "  合计：6 个阶段 / 27 项任务   ｜   主表任务填写表 A2:I28 已按 S0→S5 预置好编号与阶段，"
               "其余 7 列全部留空待填。",
               TITLE_BG, Font(name="微软雅黑", size=10, bold=True, color=DARK),
               30, wrap=True)

# =====================================================================
# Sheet 3 —— 填写说明
# =====================================================================
wi = wb.create_sheet("填写说明")
wi.sheet_view.showGridLines = False
for col, w in {"A": 16, "B": 16, "C": 40, "D": 16, "E": 16,
               "F": 14, "G": 14, "H": 14, "I": 30}.items():
    wi.column_dimensions[col].width = w


def section(row, text):
    wi.merge_cells(start_row=row, start_column=1, end_row=row, end_column=9)
    for c in range(1, 10):
        wi.cell(row=row, column=c).fill = PatternFill("solid", fgColor=GREEN)
    cell = wi.cell(row=row, column=1, value=text)
    cell.font = Font(name="微软雅黑", size=11, bold=True, color=WHITE)
    cell.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    wi.row_dimensions[row].height = 26


def note(row, text, height=24, bold=False):
    wi.merge_cells(start_row=row, start_column=1, end_row=row, end_column=9)
    cell = wi.cell(row=row, column=1, value=text)
    cell.font = Font(name="微软雅黑", size=10, bold=bold, color=DARK if bold else MUTED)
    cell.alignment = Alignment(horizontal="left", vertical="center",
                               wrap_text=True, indent=1)
    wi.row_dimensions[row].height = height


section(1, "一、字段口径（主表共 9 列，A1:I28）")
hdr = ["列名", "是否预填", "填写要求", "示例 / 取值范围"]
for c, h in enumerate(hdr, start=1):
    cell = wi.cell(row=2, column=c, value=h)
    cell.fill = PatternFill("solid", fgColor=STAGE_FILL["S0"])
    cell.font = Font(name="微软雅黑", size=10, bold=True, color=DARK)
    cell.alignment = Alignment(horizontal="center", vertical="center")
    cell.border = BORDER_ALL
wi.row_dimensions[2].height = 24

field_rows = [
    ("任务编号", "已预填 27 个", "骨架列，可直接覆盖；建议保留 S0-01 形式便于引用", "S2-05"),
    ("任务名称", "留空", "填具体动作；可参考「阶段分组视图」的同名任务名称", "步骤 C：配置服务失败自动重启"),
    ("所属阶段", "已预填 S0–S5", "下拉选择；也是排序 / 筛选的分组依据", "S0 / S1 / S2 / S3 / S4 / S5"),
    ("优先级", "留空", "下拉选择；高优先级任务共 16 项（源自既有清单）", "高 / 中 / 低"),
    ("负责人", "留空", "填真实姓名，不要填角色占位；多人用「、」分隔", "张工"),
    ("开始日期", "留空", "yyyy-mm-dd；未排期可留空，不要写「待排期」文字", "2026-12-05"),
    ("截止日期", "留空", "yyyy-mm-dd；与开始日期同为日期格式，可参与排序", "2026-12-07"),
    ("状态", "留空", "下拉选择；条件格式会自动上色", "未开始 / 进行中 / 已完成 / 阻塞 / 不适用"),
    ("备注", "留空", "填前置依赖、验收标准、失败处置、留证路径", "依赖 S2 完成；失败则逆序回滚"),
]
for i, rowdata in enumerate(field_rows, start=3):
    for c, v in enumerate(rowdata, start=1):
        cell = wi.cell(row=i, column=c, value=v)
        cell.font = Font(name="微软雅黑", size=10, color=DARK)
        cell.alignment = Alignment(horizontal="left" if c in (3, 4) else "center",
                                   vertical="center", wrap_text=c in (3, 4))
        cell.border = BORDER_ALL
        if c == 1:
            cell.fill = PatternFill("solid", fgColor=STAGE_FILL["S2"])
    wi.row_dimensions[i].height = 30

note(13, "下拉与格式已内置：C / D / H 列为列表下拉，F / G 列为日期校验（2026-01-01 ~ 2030-12-31），"
         "所有空白单元格均未加保护，可直接录入。", 28)

section(15, "二、设计说明：为什么主表不用合并单元格")
note(16, "Excel 的自动筛选与排序要求数据区为连续矩形；合并单元格或插入空行 / 小计行会导致"
         "筛选范围错位、排序时行被拆散。因此两者不能同时存在于同一张填写表。", 30)
note(17, "本工作簿采用双表分工：①「任务填写表」为主表，9 列 27 行连续数据区，不合并、不插空行，"
         "用「所属阶段」列 + 阶段色块 + 阶段首行粗上边框实现分组，筛选 A1:I28、冻结 D2，可直接填写与排序；"
         "②「阶段分组视图」用合并单元格做阶段分组标题，满足阅读 / 打印时的分隔需求，不参与筛选。", 44)
note(18, "按阶段排序：主表已按 S0→S5 升序预置。若需重排，请通过筛选下拉排序，或整行选中 A:I 再排序，"
         "切勿只选单列，否则任务编号与阶段会错位。", 30, bold=True)

section(20, "三、阶段分布与填写进度（公式自动统计主表，勿手工改动数值）")
sum_hdr = ["阶段", "阶段名称", "骨架行数", "已填任务名称", "已填负责人", "已填状态", "填写进度"]
for c, h in enumerate(sum_hdr, start=1):
    cell = wi.cell(row=21, column=c, value=h)
    cell.fill = PatternFill("solid", fgColor=STAGE_FILL["S0"])
    cell.font = Font(name="微软雅黑", size=10, bold=True, color=DARK)
    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    cell.border = BORDER_ALL
wi.row_dimensions[21].height = 26

first_data, last_data = 2, 28
for i, (code, name, ids, _e) in enumerate(STAGES, start=22):
    wi.cell(row=i, column=1, value=code)
    wi.cell(row=i, column=2, value=name)
    wi.cell(row=i, column=3,
            value=f'=COUNTIF(\'任务填写表\'!$C${first_data}:$C${last_data},$A{i})')
    wi.cell(row=i, column=4,
            value=f'=COUNTIFS(\'任务填写表\'!$C${first_data}:$C${last_data},$A{i},'
                  f'\'任务填写表\'!$B${first_data}:$B${last_data},"<>")')
    wi.cell(row=i, column=5,
            value=f'=COUNTIFS(\'任务填写表\'!$C${first_data}:$C${last_data},$A{i},'
                  f'\'任务填写表\'!$E${first_data}:$E${last_data},"<>")')
    wi.cell(row=i, column=6,
            value=f'=COUNTIFS(\'任务填写表\'!$C${first_data}:$C${last_data},$A{i},'
                  f'\'任务填写表\'!$H${first_data}:$H${last_data},"<>")')
    wi.cell(row=i, column=7, value=f"=IF(C{i}=0,0,D{i}/C{i})")
    wi.cell(row=i, column=7).number_format = "0.0%"
    for c in range(1, 8):
        cell = wi.cell(row=i, column=c)
        cell.border = BORDER_ALL
        cell.font = Font(name="微软雅黑", size=10, color=DARK)
        cell.alignment = Alignment(horizontal="left" if c == 2 else "center",
                                   vertical="center")
        if c == 1:
            cell.fill = PatternFill("solid", fgColor=STAGE_FILL[code])
            cell.font = Font(name="微软雅黑", size=10, bold=True, color=STAGE_BAR[code])
    wi.row_dimensions[i].height = 24

total = 28
wi.cell(row=total, column=1, value="合计")
wi.cell(row=total, column=2, value="S0–S5 全部阶段")
for c in range(3, 7):
    L = get_column_letter(c)
    wi.cell(row=total, column=c, value=f"=SUM({L}22:{L}27)")
wi.cell(row=total, column=7, value="=IF(C28=0,0,D28/C28)")
wi.cell(row=total, column=7).number_format = "0.0%"
for c in range(1, 8):
    cell = wi.cell(row=total, column=c)
    cell.fill = PatternFill("solid", fgColor=TITLE_BG)
    cell.font = Font(name="微软雅黑", size=10, bold=True, color=DARK)
    cell.alignment = Alignment(horizontal="center", vertical="center")
    cell.border = BORDER_ALL
wi.row_dimensions[total].height = 26

note(30, "说明：填写进度 = 已填任务名称数 / 骨架行数。初始状态 27 行均已预置编号与阶段，"
         "任务名称等 7 列为空，因此进度为 0.0%；填写后由公式自动更新。", 28)

section(32, "四、执行约束（沿用既有补做清单口径）")
constraints = [
    "1. 本表仅为填写模板，不代表任何系统变更已执行；postgresql-17 当前仍为 Stopped / Manual，G0 未闭环。",
    "2. 所有配置变更必须在允许修改服务的管理员 PowerShell 会话中执行，按 S0→S5 顺序推进。",
    "3. 故障注入演练（S1b）必须在 S2 正式配置之前完成，服务已 Auto / Running 后注入会留下半完成态。",
    "4. 禁止手工拆开执行 A→B→C→D，必须一次调用 configure-pg-autostart.ps1 -AllowStopManualInstance -Confirm。",
    "5. S4 重启后不得手工执行 pg_ctl start，只手工拉起 8300 后端，用于证明 PG 由 SCM 自动恢复。",
    "6. 只有 S5 的 -VerifyOnly 退出码 0 且日志 / SCM 事件复核通过，才算闭环。",
    "7. 闭环前不得注册 P3 后端守护（否则每轮输出 GUARD=ABORT_PG_DOWN），也不得放行 4A / 阶段 2 / 阶段 3。",
    "8. 负责人请填真实姓名，开始 / 截止日期请在维护窗口排期后按 yyyy-mm-dd 补齐。",
]
for i, t in enumerate(constraints, start=33):
    note(i, t, 26)

wb.save(OUT)
print("SAVED:", OUT)
print("主表数据区: A1:I%d, 无合并单元格, 筛选=%s, 冻结=%s" %
      (LAST, ws.auto_filter.ref, ws.freeze_panes))
print("阶段分布:", [(c, len(ids)) for c, _n, ids, _e in STAGES])
