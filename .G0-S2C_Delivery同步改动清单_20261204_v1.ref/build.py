from pathlib import Path
from datetime import datetime
import math

try:
    import openpyxl
except ImportError:
    import subprocess, sys
    subprocess.check_call([sys.executable, "-m", "pip", "install", "--quiet", "openpyxl>=3.1.0"])
    import openpyxl

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Border, Side, Alignment
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.utils import get_column_letter

BASE = Path(r"D:\workbuddy\2026-11-13-19-31-51")
OUTPUT = BASE / "G0-S2C_Delivery同步改动清单_20261204_v1.xlsx"
TITLE = "G0 / S2-C 交付包同步改动清单"


def xl_color(css_hex: str) -> str:
    value = css_hex.removeprefix("#").upper()
    if len(value) != 6:
        raise ValueError(f"Expected #RRGGBB, got: {css_hex}")
    return "FF" + value


XL_PRIMARY = xl_color("#1F4E79")
XL_HEADER = xl_color("#4472C4")
XL_LIGHT = xl_color("#D9E2F3")
XL_PALE = xl_color("#F4F7FB")
XL_BORDER = xl_color("#AAB7C4")
XL_TEXT = xl_color("#20252B")
XL_MUTED = xl_color("#5B6470")
XL_WHITE = xl_color("#FFFFFF")

thin = Side(style="thin", color=XL_BORDER)
BORDER = Border(left=thin, right=thin, top=thin, bottom=thin)
FONT_BODY = Font(name="微软雅黑", size=10, color=XL_TEXT)
FONT_HEADER = Font(name="微软雅黑", size=10, bold=True, color=XL_WHITE)
FONT_TITLE = Font(name="微软雅黑", size=18, bold=True, color=XL_PRIMARY)
FONT_SUBTITLE = Font(name="微软雅黑", size=10, color=XL_MUTED)
FONT_SECTION = Font(name="微软雅黑", size=11, bold=True, color=XL_PRIMARY)
FILL_HEADER = PatternFill("solid", fgColor=XL_HEADER)
FILL_LIGHT = PatternFill("solid", fgColor=XL_LIGHT)
FILL_PALE = PatternFill("solid", fgColor=XL_PALE)
ALIGN_WRAP = Alignment(horizontal="left", vertical="top", wrap_text=True)
ALIGN_CENTER = Alignment(horizontal="center", vertical="center", wrap_text=True)

wb = Workbook()
wb.properties.title = TITLE
wb.properties.subject = "README 与 MANIFEST 同步改动、校验值及核验结论"
wb.properties.creator = "G0 / S2-C 变更申请方"
wb.properties.description = "由 Word 清单按原顺序整理，供管理员审阅。"


def setup_sheet(ws, widths, landscape=True):
    ws.sheet_view.showGridLines = False
    for idx, width in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(idx)].width = width
    ws.page_setup.orientation = "landscape" if landscape else "portrait"
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_margins.left = 0.25
    ws.page_margins.right = 0.25
    ws.page_margins.top = 0.45
    ws.page_margins.bottom = 0.45
    ws.oddHeader.center.text = TITLE
    ws.oddHeader.center.size = 9
    ws.oddHeader.center.font = "微软雅黑"
    ws.oddFooter.right.text = "第 &P 页 / 共 &N 页"
    ws.oddFooter.right.size = 9
    ws.oddFooter.right.font = "微软雅黑"


def title_block(ws, last_col, subtitle):
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=last_col)
    c = ws.cell(1, 1, TITLE)
    c.font = FONT_TITLE
    c.alignment = Alignment(horizontal="center", vertical="center")
    ws.row_dimensions[1].height = 32
    ws.merge_cells(start_row=2, start_column=1, end_row=2, end_column=last_col)
    c = ws.cell(2, 1, subtitle)
    c.font = FONT_SUBTITLE
    c.alignment = Alignment(horizontal="center", vertical="center")
    ws.row_dimensions[2].height = 22


def style_header(ws, row, start_col, end_col):
    for col in range(start_col, end_col + 1):
        c = ws.cell(row, col)
        c.font = FONT_HEADER
        c.fill = FILL_HEADER
        c.border = BORDER
        c.alignment = ALIGN_CENTER
    ws.row_dimensions[row].height = 28


def style_data(ws, start_row, end_row, start_col, end_col, center_cols=()):
    for r in range(start_row, end_row + 1):
        for col in range(start_col, end_col + 1):
            c = ws.cell(r, col)
            c.font = FONT_BODY
            c.border = BORDER
            c.fill = FILL_PALE if (r - start_row) % 2 else PatternFill(fill_type=None)
            c.alignment = ALIGN_CENTER if col in center_cols else ALIGN_WRAP


def estimate_height(values, widths, minimum=30, maximum=120):
    lines = 1
    for value, width in zip(values, widths):
        text = "" if value is None else str(value)
        # 中文按约 2 个字符宽度计，英文按 1 个；留出边距。
        units = sum(2 if ord(ch) > 127 else 1 for ch in text)
        lines = max(lines, math.ceil(units / max(width * 1.55, 1)))
    return min(max(minimum, lines * 15 + 8), maximum)


# Sheet 1：按原文档顺序保留 9 条改动记录。
ws = wb.active
ws.title = "01改动清单"
widths = [7, 18, 34, 25, 10, 52, 40]
setup_sheet(ws, widths)
title_block(ws, 7, "文件索引与完整性清单同步记录 · 2026-12-04")

metadata = [
    ("变更范围", "G0-S2C-Delivery/ 交付包目录索引与完整性清单"),
    ("同步时间", datetime(2026, 12, 4, 12, 27)),
    ("统计结果", "实际文件 22 个；MANIFEST 条目 21 项（不含清单自身）"),
    ("变动概况", "修改 2 个交付包文件；新增 1 个清单备份；无删除、无重命名"),
]
for r, (label, value) in enumerate(metadata, 4):
    ws.cell(r, 1, label)
    ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=2)
    ws.cell(r, 1).font = FONT_SECTION
    ws.cell(r, 1).fill = FILL_LIGHT
    ws.cell(r, 1).border = BORDER
    ws.cell(r, 1).alignment = ALIGN_WRAP
    ws.merge_cells(start_row=r, start_column=3, end_row=r, end_column=7)
    c = ws.cell(r, 3, value)
    c.font = FONT_BODY
    c.border = BORDER
    c.alignment = ALIGN_WRAP
    if isinstance(value, datetime):
        c.number_format = 'yyyy-mm-dd hh:mm "（GMT+8，UTC+08:00）"'
    ws.row_dimensions[r].height = 25

HEADER_ROW = 9
DATA_START = 10
headers = ["序号", "分组", "文件", "具体位置", "类型", "内容摘要", "原因"]
for col, name in enumerate(headers, 1):
    ws.cell(HEADER_ROW, col, name)
style_header(ws, HEADER_ROW, 1, 7)

rows = [
    [1, "一、交付包文档改动", "README.md", "顶部项目信息表", "修改", "文件总数由 21 改为 22；MANIFEST 条目由 20 改为 21；新增“目录索引同步时间”。", "匹配并入正式 Word 后的实际文件数量。"],
    [2, "一、交付包文档改动", "README.md", "第 1 节“目录结构”", "修改", "将省略文件名展开为完整路径；在 01-Application/ 下补充正式 Word 申请说明。", "准确反映当前目录层级，便于管理员定位文件。"],
    [3, "一、交付包文档改动", "README.md", "第 2 节“各文件归属与用途”", "修改", "表格由 21 项扩充为 22 项，新增 Word 文件及用途，后续编号顺延。", "保证每个实际文件均有索引和用途说明。"],
    [4, "一、交付包文档改动", "README.md", "第 3 节“最终交付物清单”", "修改", "“给管理员先看”由 2 份改为 3 份；补充正式 Word 申请说明；增加合计 22 份说明。", "同步申请材料数量与分发口径。"],
    [5, "一、交付包文档改动", "README.md", "第 4、5 节", "修改", "完整性校验预期与使用顺序中的“20 项”改为“21 项”；阅读材料补充正式 Word 申请说明。", "避免按旧数量判断校验结果或遗漏材料。"],
    [6, "一、交付包文档改动", "MANIFEST.sha256", "README.md 对应条目", "修改", "仅刷新 README 的 SHA-256，其余 20 个文件条目保持不变。", "README 内容已变化，必须重新登记哈希。"],
    [7, "一、交付包文档改动", "MANIFEST.sha256", "清单整体", "修改", "条目数保持 21 项；格式仍为 UTF-8 无 BOM、LF 换行。", "维持 sha256sum -c 可直接校验的兼容性。"],
    [8, "二、审计辅助文件", "output/manifest-backups/G0-S2C-Delivery_MANIFEST.before-readme-sync_20261204-1227.sha256", "文件整体", "新增", "保存更新前 MANIFEST 的原始字节。", "保留回滚与差异核对依据。"],
    [9, "二、审计辅助文件", ".workbuddy/memory/2026-12-04.md", "文件末尾", "修改", "追加本轮统计结果、哈希变化、备份路径及校验结论。", "供后续会话追溯；该记录不属于交付包内容。"],
]
DATA_END = DATA_START + len(rows) - 1
for r_idx, row in enumerate(rows, DATA_START):
    for c_idx, value in enumerate(row, 1):
        ws.cell(r_idx, c_idx, value)
style_data(ws, DATA_START, DATA_END, 1, 7, center_cols=(1, 5))
for r_idx, row in enumerate(rows, DATA_START):
    ws.row_dimensions[r_idx].height = estimate_height(row, widths)
ws.auto_filter.ref = f"A{HEADER_ROW}:G{DATA_END}"
ws.freeze_panes = f"D{DATA_START}"
ws.print_title_rows = f"1:{HEADER_ROW}"
ws.print_area = f"A1:G{DATA_END}"

# 类型字段下拉，便于后续维护；当前值保持原文。
dv = DataValidation(type="list", formula1='"新增,修改,删除"', allow_blank=False)
ws.add_data_validation(dv)
dv.add(f"E{DATA_START}:E{DATA_END}")

# Sheet 2：校验值变化。
ws2 = wb.create_sheet("02校验值")
widths2 = [8, 24, 18, 72, 44]
setup_sheet(ws2, widths2)
title_block(ws2, 5, "完整保留 README 与 MANIFEST 的 SHA-256 口径")
for col, name in enumerate(["序号", "对象", "阶段", "SHA-256", "说明"], 1):
    ws2.cell(4, col, name)
style_header(ws2, 4, 1, 5)
hash_rows = [
    [1, "README.md", "更新后", "c7a658c4e70e190955af8876b0fd08dc0e4c7ead8192d9c8abe494c74115f231", "README 同步后的完整文件哈希。"],
    [2, "MANIFEST.sha256", "更新前", "66abe9db1ffaeb973e2b6e6c28e766f5186983f10b19b6ca3a012c7bd6eb97dc", "仅新增 Word 条目、尚未同步 README 时的清单哈希。"],
    [3, "MANIFEST.sha256", "更新后", "c55398f48f222af15f79628250b5ab276ea1cedf2c1c1f13723a4fd760d2386f", "刷新 README 条目后的清单哈希。"],
]
for r_idx, row in enumerate(hash_rows, 5):
    for c_idx, value in enumerate(row, 1):
        ws2.cell(r_idx, c_idx, value)
style_data(ws2, 5, 7, 1, 5, center_cols=(1, 3))
for r in range(5, 8):
    ws2.cell(r, 4).font = Font(name="Consolas", size=10, color=XL_TEXT)
    ws2.row_dimensions[r].height = estimate_height(hash_rows[r - 5], widths2, minimum=42)
ws2.freeze_panes = "A5"
ws2.auto_filter.ref = "A4:E7"
ws2.print_title_rows = "1:4"
ws2.print_area = "A1:E7"

# Sheet 3：一致性核验结论与边界说明，保持原顺序。
ws3 = wb.create_sheet("03核验与边界")
widths3 = [8, 20, 108]
setup_sheet(ws3, widths3)
title_block(ws3, 3, "一致性核验结论与执行边界")
for col, name in enumerate(["序号", "类别", "内容"], 1):
    ws3.cell(4, col, name)
style_header(ws3, 4, 1, 3)
notes = [
    [1, "四、一致性核验结论", "实际磁盘文件：22 个。"],
    [2, "四、一致性核验结论", "README 目录树：22 个，与实际文件完全匹配。"],
    [3, "四、一致性核验结论", "README 文件归属表：22 项，与实际文件完全匹配。"],
    [4, "四、一致性核验结论", "MANIFEST：21 项，覆盖除清单自身外的全部文件。"],
    [5, "四、一致性核验结论", "缺失条目：0；多余条目：0。"],
    [6, "四、一致性核验结论", "sha256sum -c MANIFEST.sha256：21/21 全部 OK，退出码 0。"],
    [7, "五、边界说明", "本次未修改主脚本、申请材料、AdminGuide、附件 A–E 或校验工具。"],
    [8, "五、边界说明", "该目录没有 Git 元数据，无法通过提交历史核对重命名或删除记录；本次以当前实际文件为准。"],
    [9, "五、边界说明", "未执行主脚本、未调用 sc.exe、未修改服务配置或安全策略。"],
    [10, "五、边界说明", "sc.exe 仍处于黑名单拦截状态，S2-C 未生效；本清单仅记录文档索引与校验值同步工作。"],
]
for r_idx, row in enumerate(notes, 5):
    for c_idx, value in enumerate(row, 1):
        ws3.cell(r_idx, c_idx, value)
style_data(ws3, 5, 14, 1, 3, center_cols=(1,))
for r_idx, row in enumerate(notes, 5):
    ws3.row_dimensions[r_idx].height = estimate_height(row, widths3, minimum=30)
ws3.freeze_panes = "A5"
ws3.auto_filter.ref = "A4:C14"
ws3.print_title_rows = "1:4"
ws3.print_area = "A1:C14"

# 统一视图缩放与标签色。
for sheet in wb.worksheets:
    sheet.sheet_view.zoomScale = 85
    sheet.sheet_properties.tabColor = XL_PRIMARY

wb.save(OUTPUT)
print(f"OUTPUT={OUTPUT}")
print(f"SHEETS={wb.sheetnames}")
print(f"CHANGE_ROWS={len(rows)} HASH_ROWS={len(hash_rows)} NOTE_ROWS={len(notes)}")
