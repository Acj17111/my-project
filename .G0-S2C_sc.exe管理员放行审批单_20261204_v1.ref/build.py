try:
    import openpyxl
except ImportError:
    import subprocess, sys
    subprocess.check_call([sys.executable, "-m", "pip", "install", "--quiet", "openpyxl>=3.1.0"])
    import openpyxl

from openpyxl import Workbook
from openpyxl.styles import Font, Alignment, Border, Side, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation

def xl_color(css_hex: str) -> str:
    value = css_hex.removeprefix("#").upper()
    if len(value) != 6:
        raise ValueError(f"Expected #RRGGBB, got: {css_hex}")
    return "FF" + value

XL_PRIMARY = xl_color("#1F4E79")
XL_HEADER_BG = xl_color("#EEF3F8")
XL_INPUT_BG = xl_color("#F7FAFD")
XL_MULTI_BG = xl_color("#FFF7E6")
XL_BORDER = xl_color("#A9BCCD")
XL_TEXT = xl_color("#202020")
XL_MUTED = xl_color("#595959")

OUTPUT = "D:/workbuddy/2026-11-13-19-31-51/G0-S2C_sc.exe管理员放行审批单_20261204_v1.xlsx"

wb = Workbook()
wb.properties.title = "G0-S2C sc.exe 管理员放行审批单"
ws = wb.active
ws.title = "放行审批单"

ws.column_dimensions['A'].width = 20
ws.column_dimensions['B'].width = 82

thin = Side(style="thin", color=XL_BORDER)
border = Border(left=thin, right=thin, top=thin, bottom=thin)

def cell_style(cell, *, bold=False, size=11, color=XL_TEXT, bg=None,
               align="left", wrap=True, valign="center"):
    cell.font = Font(name="宋体", size=size, bold=bold, color=color)
    cell.alignment = Alignment(horizontal=align, vertical=valign, wrap_text=wrap)
    cell.border = border
    if bg:
        cell.fill = PatternFill(fill_type="solid", fgColor=bg)

# ---- 标题区（合并）----
ws.merge_cells('A1:B1')
c = ws['A1']
c.value = "sc.exe 程序黑名单放行审批单"
c.font = Font(name="黑体", size=16, bold=True, color=XL_PRIMARY)
c.alignment = Alignment(horizontal="center", vertical="center")
ws.row_dimensions[1].height = 32

ws.merge_cells('A2:B2')
c = ws['A2']
c.value = "适用事项：G0 / S2-C PostgreSQL 17 服务故障恢复配置　｜　版本：V1　｜　日期：2026-12-04"
c.font = Font(name="宋体", size=10.5, color=XL_MUTED)
c.alignment = Alignment(horizontal="center", vertical="center")
ws.row_dimensions[2].height = 22

ws.merge_cells('A3:B3')
c = ws['A3']
c.value = "填写说明：表中留白处由申请人或审批人填写；审批意见为可多选下拉，逐项勾选后须在“意见说明”中补充，不得留空。"
c.font = Font(name="宋体", size=10.5, color=XL_MUTED)
c.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
ws.row_dimensions[3].height = 24

# ---- 表头行 ----
HEADER_ROW = 4
for col, text in (('A', "字段"), ('B', "填写内容")):
    cell = ws[f'{col}{HEADER_ROW}']
    cell.value = text
    cell_style(cell, bold=True, size=11, color=XL_PRIMARY, bg=XL_HEADER_BG, align="center")
ws.row_dimensions[HEADER_ROW].height = 24

# ---- 前 12 个字段（原模板顺序与说明文字）----
FIELDS = [
    ("申请单号", ""),
    ("申请人", "姓名：　　　　　　　　　　　　所属部门：　　　　　　　　　　　　"),
    ("申请时间", "　　　　　年　　　　月　　　　日　　　　时　　　　分（GMT+8）"),
    ("联系方式", "电话：　　　　　　　　　　　　邮箱：　　　　　　　　　　　　　　　　　"),
    ("目标主机", ""),
    ("放行对象", "C:\\Windows\\System32\\sc.exe（如调用链中的其他程序需一并放行，请在此列明：　　　　　　　　　　）"),
    ("放行类型", "☐ 移出程序黑名单　　☐ 加入受控白名单　　☐ 其他：　　　　　　　　　"),
    ("放行范围", "仅主机：　　　　　　　　仅账号/组：　　　　　　　　仅时段：　　　　　　　"),
    ("放行有效期", "自审批通过之时起至　　　　年　　　月　　　日　　　时（GMT+8）止；窗口提前结束则以验证完成后立即恢复为先"),
    ("放行理由", "　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　\n　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　\n　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　　"),
    ("用途与影响", "仅用于查询与配置 postgresql-17 服务故障恢复参数；不修改数据库数据、不调整防火墙、不影响其他服务。变更前保存原策略备份，失败可回滚。"),
    ("配套材料", "脚本全文、SHA-256 校验值、AdminGuide、执行清单（随单附后）"),
]

DATA_START = HEADER_ROW + 1
for i, (field, content) in enumerate(FIELDS):
    r = DATA_START + i
    a = ws[f'A{r}']
    a.value = field
    cell_style(a, bold=True, size=11, bg=XL_HEADER_BG, align="center")
    b = ws[f'B{r}']
    b.value = content
    cell_style(b, size=11, bg=XL_INPUT_BG, align="left")
    if field == "放行理由":
        ws.row_dimensions[r].height = 58
    elif field in ("用途与影响", "放行有效期", "放行对象"):
        ws.row_dimensions[r].height = 38
    else:
        ws.row_dimensions[r].height = 26

LAST_FIELD_ROW = DATA_START + len(FIELDS) - 1  # 16

# ---- 审批意见：可多选下拉勾选框区 ----
OPINION_TITLE = LAST_FIELD_ROW + 1  # 17
a = ws[f'A{OPINION_TITLE}']
a.value = "审批意见"
cell_style(a, bold=True, size=11, bg=XL_HEADER_BG, align="center")
b = ws[f'B{OPINION_TITLE}']
b.value = "可多选：请在下方逐项下拉勾选（☐ 未选 / ☑ 勾选），并在“意见说明”中补充。"
cell_style(b, size=11, bg=XL_HEADER_BG, align="left")
ws.row_dimensions[OPINION_TITLE].height = 28

OPTIONS = ["同意", "不同意", "有条件同意", "需补充材料", "退回补充"]
OPT_START = OPINION_TITLE + 1  # 18
dv = DataValidation(type="list", formula1='"☐,☑"', allow_blank=True, showDropDown=False)
dv.error = "请从下拉列表中选择 ☐（未选）或 ☑（勾选）"
dv.errorTitle = "选项无效"
dv.prompt = "下拉选择：☐ 未选，☑ 勾选；各行可独立勾选多项"
dv.promptTitle = "审批意见（可多选）"
dv.showErrorMessage = True
dv.showInputMessage = True
ws.add_data_validation(dv)

for j, opt in enumerate(OPTIONS):
    r = OPT_START + j
    a = ws[f'A{r}']
    a.value = "　" + opt
    cell_style(a, size=11, bg=XL_INPUT_BG, align="left")
    b = ws[f'B{r}']
    b.value = "☐"
    cell_style(b, size=11, bg=XL_MULTI_BG, align="center")
    dv.add(b)
    ws.row_dimensions[r].height = 24

NOTE_ROW = OPT_START + len(OPTIONS)  # 23
a = ws[f'A{NOTE_ROW}']
a.value = "　意见说明"
cell_style(a, size=11, bg=XL_INPUT_BG, align="left")
b = ws[f'B{NOTE_ROW}']
b.value = ""
cell_style(b, size=11, bg=XL_INPUT_BG, align="left")
ws.row_dimensions[NOTE_ROW].height = 40

# ---- 后续字段 ----
TAIL_FIELDS = [
    ("审批人签名", ""),
    ("审批日期", "　　　　　年　　　　月　　　　日"),
    ("执行确认", "实际放行时间：　　　　　　　　操作人：　　　　　　　　\n恢复原策略时间：　　　　　　　　"),
]
TAIL_START = NOTE_ROW + 1  # 24
for i, (field, content) in enumerate(TAIL_FIELDS):
    r = TAIL_START + i
    a = ws[f'A{r}']
    a.value = field
    cell_style(a, bold=True, size=11, bg=XL_HEADER_BG, align="center")
    b = ws[f'B{r}']
    b.value = content
    cell_style(b, size=11, bg=XL_INPUT_BG, align="left")
    ws.row_dimensions[r].height = 40 if field == "执行确认" else 26

LAST_TAIL = TAIL_START + len(TAIL_FIELDS) - 1  # 26

# ---- 归档要求 ----
ARCH_ROW = LAST_TAIL + 2  # 28
ws.merge_cells(start_row=ARCH_ROW, start_column=1, end_row=ARCH_ROW, end_column=2)
c = ws.cell(row=ARCH_ROW, column=1)
c.value = "归档要求"
c.font = Font(name="黑体", size=12, bold=True, color=XL_PRIMARY)
c.alignment = Alignment(horizontal="left", vertical="center")
ws.row_dimensions[ARCH_ROW].height = 26

ARCH_ITEMS = [
    "1. 审批单原件、放行前后策略截图、只读验证输出随变更单归档。",
    "2. 执行结果报告 S2-C-failure-recovery-result.json 与原策略备份 JSON 一并留存。",
    "3. 临时放行须在窗口结束后恢复；未恢复前不得关闭变更单。",
    "4. 本单不替代 S2-C 验收结论；放行通过仅表示执行前提具备。",
]
for j, text in enumerate(ARCH_ITEMS):
    r = ARCH_ROW + 1 + j
    ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=2)
    c = ws.cell(row=r, column=1)
    c.value = text
    cell_style(c, size=10.5, align="left")
    ws.row_dimensions[r].height = 22

LAST_ROW = ARCH_ROW + len(ARCH_ITEMS)  # 32

# ---- 打印设置 ----
ws.page_setup.orientation = "portrait"
ws.page_setup.paperSize = ws.PAPERSIZE_A4
ws.page_setup.fitToWidth = 1
ws.page_setup.fitToHeight = 1
ws.sheet_properties.pageSetUpPr.fitToPage = True
ws.print_area = f"A1:B{LAST_ROW}"
ws.print_options.horizontalCentered = True
ws.page_margins.left = 0.5
ws.page_margins.right = 0.5
ws.page_margins.top = 0.6
ws.page_margins.bottom = 0.6

wb.save(OUTPUT)
print(f"saved: {OUTPUT}")
print(f"anchors: title1-3, header {HEADER_ROW}, fields {DATA_START}-{LAST_FIELD_ROW}, opinion {OPINION_TITLE}, options {OPT_START}-{NOTE_ROW-1}, note {NOTE_ROW}, tail {TAIL_START}-{LAST_TAIL}, archive {ARCH_ROW}-{LAST_ROW}")
