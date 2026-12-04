# -*- coding: utf-8 -*-
"""读回校验《PostgreSQL自启动-108行草案逐格核对表.xlsx》"""
import os
import openpyxl

P = r"D:/workbuddy/2026-11-13-19-31-51/PostgreSQL自启动-108行草案逐格核对表.xlsx"
SRC = r"D:/workbuddy/2026-11-13-19-31-51/PostgreSQL自启动-108项待定单元格认领草案清单.xlsx"
FOLLOW = r"D:/workbuddy/2026-11-13-19-31-51/PostgreSQL自启动任务与阻塞问题跟进表.xlsx"
HDR = ["行号", "对应草案清单行号", "所属工作表", "单元格坐标", "事项编号",
       "任务名称", "分类 / 阶段", "字段类型", "原值",
       "建议负责人（角色 · 待确认）", "建议处理日期（草案）", "值类型",
       "依据 / 推导说明", "确认状态", "确认后填写（真名 / 真实日期）",
       "核对结果", "核对备注", "核对人"]

wb = openpyxl.load_workbook(P, data_only=False)
wv = openpyxl.load_workbook(P, data_only=True)
src = openpyxl.load_workbook(SRC, data_only=True)
ok, bad = [], []


def chk(cond, label):
    (ok if cond else bad).append(label)


chk(wb.sheetnames == ["逐行逐格核对表", "字段说明与核对规则"],
    "工作表 = " + str(wb.sheetnames))
ws = wb["逐行逐格核对表"]
chk(ws.max_row == 109 and ws.max_column == 18,
    f"尺寸 = {ws.max_row} 行 x 18 列")
chk([ws.cell(1, c).value for c in range(1, 19)] == HDR, "表头 18 列表明各字段")
chk(len(ws.merged_cells.ranges) == 0, "合并单元格 = 0（每字段独占一格）")
chk(ws.auto_filter.ref == "A1:R109", "筛选 = " + str(ws.auto_filter.ref))
chk(ws.freeze_panes == "E2", "冻结 = " + str(ws.freeze_panes))
chk(ws.protection.sheet is False, "未启用保护（可直接标注）")

line_no = [ws.cell(r, 1).value for r in range(2, 110)]
src_line = [ws.cell(r, 2).value for r in range(2, 110)]
chk(line_no == list(range(1, 109)), "行号列 = 1..108 连续且保留原始顺序")
chk(src_line == list(range(2, 110)), "对应草案清单行号 = 2..109")

# 逐格比对：新表 C..O 应等于草案清单 B..N（13 列 × 108 行 = 1404 格）
sws = src["逐项核对清单"]
diff = []
for r in range(2, 110):
    for c in range(3, 16):
        if ws.cell(r, c).value != sws.cell(r, c - 1).value:
            diff.append((r, c, ws.cell(r, c).value, sws.cell(r, c - 1).value))
chk(not diff, "C..O 共 13 列 × 108 行逐格与草案清单一致"
    + ("" if not diff else " 差异=" + str(diff[:3])))
chk(all(ws.cell(r, 11).number_format == "yyyy-mm-dd" for r in range(2, 110)),
    "建议处理日期均为 yyyy-mm-dd 格式")
chk(all(ws.cell(r, c).value in (None, "") for r in range(2, 110)
       for c in (16, 17, 18)), "P/Q/R 核对标注列 324 格全部留空")
chk(all(ws.cell(r, 15).value in (None, "") for r in range(2, 110)),
    "O 列确认后填写 108 格全部留空")
chk(all(ws.cell(r, c).fill.fgColor.rgb in ("00FFFEF5", "FFFFFEF5")
       for r in range(2, 110) for c in (15, 16, 17, 18)),
    "4 个可填写列均为淡黄底标识")
# 每 3 行一组的分组上边框
chk(all(ws.cell(r, 1).border.top.style == "medium" for r in range(2, 110, 3)),
    "每 3 行（同一事项 F/G/H）组首有粗上边框")
chk(len(ws.data_validations.dataValidation) == 2, "确认状态 / 核对结果下拉已设置")

# 源文件未被修改
follow = openpyxl.load_workbook(FOLLOW, data_only=True)
still_pending = all(follow[s][ref].value == "待定"
                    for r in range(2, 110)
                    for s, ref in [(sws.cell(r, 2).value, sws.cell(r, 3).value)])
chk(still_pending, "源跟进表 108 格仍全部为「待定」（未被修改）")

i_f, i_v = wb["字段说明与核对规则"], wv["字段说明与核对规则"]
formulas = [i_f.cell(r, 2).value for r in range(30, 38)]
chk(all(isinstance(x, str) and x.startswith("=") for x in formulas),
    f"统计公式数 = {sum(1 for x in formulas if isinstance(x, str) and x.startswith('='))}")
cached = [i_v.cell(r, 2).value for r in range(30, 38)]
chk(cached == [108, 36, 36, 36, 108, 0, 0, 0], "统计缓存 = " + str(cached))
chk(i_v.cell(37, 2).number_format == "0.0%", "核对完成率为百分比格式")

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
