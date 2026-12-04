# -*- coding: utf-8 -*-
"""读回校验《PostgreSQL自启动任务与阻塞问题跟进表.xlsx》"""
import os
import openpyxl

P = r"D:/workbuddy/2026-11-13-19-31-51/PostgreSQL自启动任务与阻塞问题跟进表.xlsx"
HEADERS = ["序号", "事项编号", "任务名称", "分类 / 阶段", "等级 / 优先级",
           "负责人", "计划开始时间", "计划完成时间", "状态",
           "涉及相关方 / 建议主责", "事项说明（具体表现 / 任务说明）",
           "期望解决方向 / 验收要点"]
LEVEL_ORDER = {"P0 阻断级": 0, "P1 高": 1, "P2 中": 2,
               "高": 0, "中": 1, "低": 2}
STAGE_ORDER = {s: i for i, s in enumerate(["S0", "S1", "S2", "S3", "S4", "S5"])}

wb = openpyxl.load_workbook(P, data_only=False)
wv = openpyxl.load_workbook(P, data_only=True)
ok, bad = [], []


def chk(cond, label):
    (ok if cond else bad).append(label)


chk(wb.sheetnames == ["阻塞问题跟进表", "S0-S5任务跟进表", "填写说明"],
    "工作表 = " + str(wb.sheetnames))
s1, s2 = wb["阻塞问题跟进表"], wb["S0-S5任务跟进表"]
for ws, n, expected_rows in ((s1, "阻塞问题跟进表", 9), (s2, "S0-S5任务跟进表", 27)):
    chk([ws.cell(1, c).value for c in range(1, 13)] == HEADERS,
        f"{n} 表头 12 列与另一张表完全一致")
    chk(ws.max_row == expected_rows + 1 and ws.max_column == 12,
        f"{n} 尺寸 = {ws.max_row} 行 x 12 列")
    chk(len(ws.merged_cells.ranges) == 0, f"{n} 合并单元格 = 0")
    chk(ws.auto_filter.ref == f"A1:L{expected_rows + 1}",
        f"{n} 筛选 = {ws.auto_filter.ref}")
    chk(ws.freeze_panes == "D2", f"{n} 冻结 = {ws.freeze_panes}")
    chk(ws.protection.sheet is False, f"{n} 未启用保护（可直接填写）")
    pending = sum(1 for r in range(2, expected_rows + 2) for c in (6, 7, 8)
                  if ws.cell(r, c).value == "待定")
    chk(pending == expected_rows * 3,
        f"{n} F/G/H 待定数 = {pending} / {expected_rows * 3}")
    chk(len(ws.data_validations.dataValidation) == 4,
        f"{n} 数据验证条数 = {len(ws.data_validations.dataValidation)}")
    # 排序稳定性：主排序键 H（计划完成时间）全为待定；
    # 阻塞表次键 等级→阶段→编号，任务表次键 阶段→编号→等级
    keys = []
    for r in range(2, expected_rows + 2):
        planned = str(ws.cell(r, 8).value)
        level = LEVEL_ORDER.get(ws.cell(r, 5).value, 9)
        stage = STAGE_ORDER.get(ws.cell(r, 4).value, 9)
        tid = ws.cell(r, 2).value
        if n == "阻塞问题跟进表":
            keys.append((planned != "待定", planned, level, stage, tid))
        else:
            keys.append((planned != "待定", planned, stage, tid, level))
    chk(keys == sorted(keys), f"{n} 已按 计划完成时间→稳定次序 排序")
    chk(all(ws.cell(r, 1).value == r - 1 for r in range(2, expected_rows + 2)),
        f"{n} 序号连续 1..{expected_rows}")

levels = [s1.cell(r, 5).value for r in range(2, 11)]
chk(levels == ["P0 阻断级"] * 3 + ["P1 高"] * 3 + ["P2 中"] * 3,
    "阻塞表等级顺序 P0×3 / P1×3 / P2×3 = " + str(levels))
stages = [s2.cell(r, 4).value for r in range(2, 29)]
chk([stages.count(s) for s in ["S0", "S1", "S2", "S3", "S4", "S5"]]
    == [3, 6, 7, 3, 4, 4], "任务表阶段分布 = " + str(
        [stages.count(s) for s in ["S0", "S1", "S2", "S3", "S4", "S5"]]))
chk(s2.cell(2, 2).value == "S0-01" and s2.cell(28, 2).value == "S5-04",
    "任务表首尾编号 = " + str(s2.cell(2, 2).value) + " ... " + str(s2.cell(28, 2).value))
chk(s1.cell(2, 2).value == "S2-1" and s1.cell(10, 2).value == "S4-3",
    "阻塞表首尾编号 = " + str(s1.cell(2, 2).value) + " ... " + str(s1.cell(10, 2).value))

i_f, i_v = wb["填写说明"], wv["填写说明"]
formulas = [i_f.cell(r, 2).value for r in range(23, 30)]
chk(all(isinstance(x, str) and x.startswith("=") for x in formulas),
    f"跟进进度公式数 = {sum(1 for x in formulas if isinstance(x, str) and x.startswith('='))}")
cached = [i_v.cell(r, 2).value for r in range(23, 30)]
chk(cached == [9, 27, 36, 36, 36, 0, 0], "进度缓存 = " + str(cached))
chk(i_v.cell(29, 2).number_format == "0.0%", "指派率为百分比格式")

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
