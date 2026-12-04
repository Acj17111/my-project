# -*- coding: utf-8 -*-
"""读回校验《PostgreSQL自启动-108项待定单元格认领草案清单.xlsx》"""
import os
import openpyxl

P = r"D:/workbuddy/2026-11-13-19-31-51/PostgreSQL自启动-108项待定单元格认领草案清单.xlsx"
SRC = r"D:/workbuddy/2026-11-13-19-31-51/PostgreSQL自启动任务与阻塞问题跟进表.xlsx"
wb = openpyxl.load_workbook(P, data_only=False)
wv = openpyxl.load_workbook(P, data_only=True)
ok, bad = [], []


def chk(cond, label):
    (ok if cond else bad).append(label)


chk(wb.sheetnames == ["逐项核对清单", "按负责人分组", "说明与边界"],
    "工作表 = " + str(wb.sheetnames))
s1, s2, s3 = wb["逐项核对清单"], wb["按负责人分组"], wb["说明与边界"]
chk(s1.max_row == 109 and s1.max_column == 14,
    f"逐项清单尺寸 = {s1.max_row} 行 x 14 列")
chk(s2.max_row == 37 and s2.max_column == 11,
    f"分组表尺寸 = {s2.max_row} 行 x 11 列")
chk(len(s1.merged_cells.ranges) == 0 and len(s2.merged_cells.ranges) == 0,
    "两张数据表合并单元格 = 0（可筛选排序）")
chk(s1.auto_filter.ref == "A1:N109" and s2.auto_filter.ref == "A1:K37",
    "筛选 = " + str(s1.auto_filter.ref) + " / " + str(s2.auto_filter.ref))
chk(s1.freeze_panes == "E2" and s2.freeze_panes == "D2", "冻结窗格已设置")
chk(s1.protection.sheet is False and s2.protection.sheet is False,
    "两张数据表未启用保护（可填写）")

fields = [s1.cell(r, 7).value for r in range(2, 110)]
chk([fields.count(f) for f in ("负责人", "计划开始时间", "计划完成时间")]
    == [36, 36, 36], "字段分布 = " + str(
        [fields.count(f) for f in ("负责人", "计划开始时间", "计划完成时间")]))
refs = [s1.cell(r, 3).value for r in range(2, 110)]
pairs = [(s1.cell(r, 2).value, s1.cell(r, 3).value) for r in range(2, 110)]
chk(len(refs) == 108 and len(set(pairs)) == 108,
    "108 个「工作表 + 单元格」组合唯一（跨表同坐标不算重复）")
sheets = [s1.cell(r, 2).value for r in range(2, 110)]
chk(sheets.count("阻塞问题跟进表") == 27
    and sheets.count("S0-S5任务跟进表") == 81,
    "按工作表分布 = 阻塞 27 / 任务 81")
chk(all(s1.cell(r, 8).value == "待定" for r in range(2, 110)),
    "原值列全部为「待定」")
chk(all(s1.cell(r, 9).value for r in range(2, 110)),
    "108 行建议负责人（角色）均已填写")
chk(all(s1.cell(r, 10).value is not None for r in range(2, 110)),
    "108 行建议处理日期（草案）均已填写")
chk(all(s1.cell(r, 11).value == "草案 · 待确认" for r in range(2, 110)),
    "值类型全部标注「草案 · 待确认」")
chk(all(s1.cell(r, 13).value == "待确认" for r in range(2, 110)),
    "确认状态全部「待确认」")
chk(all(s1.cell(r, 14).value in (None, "") for r in range(2, 110)),
    "N 列「确认后填写」108 格全部留空")

# 坐标与源文件待定单元格一一对应
src = openpyxl.load_workbook(SRC, data_only=True)
mismatch = []
for r in range(2, 110):
    sheet, ref = s1.cell(r, 2).value, s1.cell(r, 3).value
    if src[sheet][ref].value != "待定":
        mismatch.append((sheet, ref, src[sheet][ref].value))
chk(not mismatch, "108 个坐标在源表中均仍为「待定」（源文件未被修改）"
    + ("" if not mismatch else " 异常=" + str(mismatch[:3])))

owners = [s2.cell(r, 2).value for r in range(2, 38)]
chk(len(set(owners)) == 7, "按负责人分组数 = " + str(len(set(owners))))
chk(owners == sorted(owners, key=lambda x: [
    "系统管理员", "脚本维护人", "后端负责人", "DBA / 运维",
    "测试 / 验收人", "运维验收人", "项目负责人"].index(x)),
    "同负责人的事项连续成组")
chk(all(s2.cell(r, 10).value == 3 for r in range(2, 38)),
    "每个事项 3 个单元格（F/G/H）")

i_f, i_v = wb["说明与边界"], wv["说明与边界"]
formulas = [i_f.cell(r, 2).value for r in range(16, 24)]
chk(all(isinstance(x, str) and x.startswith("=") for x in formulas),
    f"统计公式数 = {sum(1 for x in formulas if isinstance(x, str) and x.startswith('='))}")
cached = [i_v.cell(r, 2).value for r in range(16, 24)]
chk(cached == [108, 36, 36, 36, 72, 108, 0, 0], "统计缓存 = " + str(cached))
chk(i_v.cell(23, 2).number_format == "0.0%", "确认率为百分比格式")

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
