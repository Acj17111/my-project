# -*- coding: utf-8 -*-
"""读回校验《PostgreSQL自启动S0-S5阶段分组填写模板.xlsx》"""
import os
import openpyxl

P = r"D:/workbuddy/2026-11-13-19-31-51/PostgreSQL自启动S0-S5阶段分组填写模板.xlsx"
HEADERS = ["任务编号", "任务名称", "所属阶段", "优先级", "负责人",
           "开始日期", "截止日期", "状态", "备注"]
EXPECT_IDS = (
    ["S0-01", "S0-02", "S0-03"]
    + ["S1-01", "S1-02", "S1-03", "S1-04", "S1-05", "S1-06"]
    + ["S2-01", "S2-02", "S2-03", "S2-04", "S2-05", "S2-06", "S2-07"]
    + ["S3-01", "S3-02", "S3-03"]
    + ["S4-01", "S4-02", "S4-03", "S4-04"]
    + ["S5-01", "S5-02", "S5-03", "S5-04"]
)
EXPECT_STAGE = ["S0"] * 3 + ["S1"] * 6 + ["S2"] * 7 + ["S3"] * 3 + ["S4"] * 4 + ["S5"] * 4

wb = openpyxl.load_workbook(P, data_only=False)
wv = openpyxl.load_workbook(P, data_only=True)
ok, bad = [], []


def chk(cond, label):
    (ok if cond else bad).append(label)


chk(wb.sheetnames == ["任务填写表", "阶段分组视图", "填写说明"],
    "工作表 = " + str(wb.sheetnames))
ws = wb["任务填写表"]
chk(ws.max_row == 28 and ws.max_column == 9,
    f"主表尺寸 = {ws.max_row} 行 x {ws.max_column} 列")
chk([ws.cell(1, c).value for c in range(1, 10)] == HEADERS,
    "表头 9 列 = " + " / ".join(HEADERS))
chk(len(ws.merged_cells.ranges) == 0,
    f"主表合并单元格数 = {len(ws.merged_cells.ranges)}（须为 0）")
chk(ws.auto_filter.ref == "A1:I28", "筛选范围 = " + str(ws.auto_filter.ref))
chk(ws.freeze_panes == "D2", "冻结 = " + str(ws.freeze_panes))
chk(ws.protection.sheet is False, "工作表未启用保护（可直接填写）")

ids = [ws.cell(r, 1).value for r in range(2, 29)]
stages = [ws.cell(r, 3).value for r in range(2, 29)]
chk(ids == EXPECT_IDS, "27 个任务编号按 S0→S5 顺序 = " + ", ".join(ids[:3]) + " ... " + ids[-1])
chk(stages == EXPECT_STAGE, "阶段顺序 = " + " / ".join(
    f"{s}:{stages.count(s)}" for s in ["S0", "S1", "S2", "S3", "S4", "S5"]))

blank_cols = [2, 4, 5, 6, 7, 8, 9]
empty = sum(1 for r in range(2, 29) for c in blank_cols
            if ws.cell(r, c).value in (None, ""))
chk(empty == 27 * 7, f"待填单元格空白数 = {empty} / {27 * 7}")
chk(all(ws.cell(r, 6).number_format == "yyyy-mm-dd"
        and ws.cell(r, 7).number_format == "yyyy-mm-dd" for r in range(2, 29)),
    "开始日期 / 截止日期均为 yyyy-mm-dd 格式")

dvs = list(ws.data_validations.dataValidation)
chk(len(dvs) == 4, f"数据验证条数 = {len(dvs)}")
dv_types = sorted((d.type, str(d.sqref)) for d in dvs)
chk(any("C2:C28" in s for _t, s in dv_types)
    and any("D2:D28" in s for _t, s in dv_types)
    and any("H2:H28" in s for _t, s in dv_types)
    and any("F2:G28" in s for _t, s in dv_types),
    "下拉/日期校验覆盖 C / D / H / F:G = " + str(dv_types))
chk(len(ws.conditional_formatting._cf_rules) >= 2,
    f"条件格式区域数 = {len(ws.conditional_formatting._cf_rules)}")

vws = wb["阶段分组视图"]
chk(len(vws.merged_cells.ranges) >= 13,
    f"阶段分组视图合并单元格数 = {len(vws.merged_cells.ranges)}（分组标题）")

i_f = wb["填写说明"]
i_v = wv["填写说明"]
formulas = [i_f.cell(r, c).value for r in range(22, 29) for c in range(3, 8)]
chk(all(isinstance(x, str) and x.startswith("=") for x in formulas),
    f"阶段分布公式数 = {sum(1 for x in formulas if isinstance(x, str) and x.startswith('='))}")
counts = [i_v.cell(r, 3).value for r in range(22, 28)]
filled = [i_v.cell(r, 4).value for r in range(22, 28)]
chk(counts == [3, 6, 7, 3, 4, 4], "各阶段骨架行数缓存 = " + str(counts))
chk(filled == [0] * 6, "各阶段已填任务名称缓存 = " + str(filled))
chk(i_v.cell(28, 3).value == 27 and i_v.cell(28, 4).value == 0,
    f"合计行缓存 = 骨架 {i_v.cell(28, 3).value} / 已填 {i_v.cell(28, 4).value}")
chk(i_v.cell(28, 7).value == 0, "整体填写进度缓存 = " + str(i_v.cell(28, 7).value))

print("FILE_SIZE =", os.path.getsize(P), "bytes")
print("\n[PASS] %d 项" % len(ok))
for x in ok:
    print("  OK  ", x)
if bad:
    print("\n[FAIL] %d 项" % len(bad))
    for x in bad:
        print("  FAIL", x)
    raise SystemExit(1)
print("\nALL CHECKS PASSED")
