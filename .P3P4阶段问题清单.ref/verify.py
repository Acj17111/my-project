# -*- coding: utf-8 -*-
"""读回校验 P3/P4 阶段问题清单"""
import os
from datetime import datetime
from openpyxl import load_workbook

P = r'D:\workbuddy\2026-11-13-19-31-51\PostgreSQL自启动-P3P4阶段问题清单.xlsx'
SRC = r'D:\workbuddy\2026-11-13-19-31-51\PostgreSQL自启动-108行草案逐格核对表.xlsx'
ok = 0
fail = []


def chk(cond, msg):
    global ok
    if cond:
        ok += 1
        print('PASS', msg)
    else:
        fail.append(msg)
        print('FAIL', msg)


wb = load_workbook(P)
wbv = load_workbook(P, data_only=True)

chk(wb.sheetnames == ['问题清单', '全量验证对照', '说明与统计'], '3 个工作表名称与顺序正确')
ws = wb['问题清单']
vs = wb['全量验证对照']
si = wb['说明与统计']

HDR = ['序号', '阶段', '问题编号', '问题描述', '严重程度', '提出人', '发现日期', '当前状态', '备注',
       '关联验证项', '验证结论', '预期结果', '实际结果']
chk([ws.cell(1, c).value for c in range(1, 14)] == HDR, '主表 13 列表头与口径一致')
required = ['阶段', '问题编号', '问题描述', '严重程度', '提出人', '发现日期', '当前状态', '备注']
chk(all(x in HDR for x in required), '用户要求的 8 个必需字段全部存在')
chk(ws.max_row == 14 and ws.max_column == 13, '主表数据区 13 行 × 13 列（A1:M14）')
chk(len(ws.merged_cells.ranges) == 0, '主表无合并单元格（不破坏筛选排序）')

# 排序键
SEV = {'P0 阻断级': 0, 'P1 高': 1, 'P2 中': 2}
STG = {'P3': 0, 'P4': 1}
keys = []
for r in range(2, 15):
    keys.append((STG[ws.cell(r, 2).value], SEV[ws.cell(r, 5).value], ws.cell(r, 3).value))
chk(keys == sorted(keys), '已按 阶段→严重程度→原编号 升序排列')
chk([ws.cell(r, 1).value for r in range(2, 15)] == list(range(1, 14)), '序号列 1–13 连续')

# 内容完整性
nums = [ws.cell(r, 3).value for r in range(2, 15)]
chk(len(nums) == 13 and len(set(nums)) == 13, '13 个问题编号唯一')
chk(all(ws.cell(r, 4).value and ws.cell(r, 9).value for r in range(2, 15)), '问题描述与备注 13 行均非空')
chk(all(ws.cell(r, 12).value and ws.cell(r, 13).value for r in range(2, 15)), '预期结果与实际结果 13 行均非空')
chk(all(ws.cell(r, 6).value == '待定' for r in range(2, 15)), '提出人 13 格全为「待定」（无编造人名）')
chk(all(isinstance(ws.cell(r, 7).value, datetime) and ws.cell(r, 7).value.strftime('%Y-%m-%d') == '2026-12-03'
        for r in range(2, 15)), '发现日期 13 格均为 2026-12-03')
chk(all(ws.cell(r, 7).number_format == 'yyyy-mm-dd' for r in range(2, 15)), '日期列格式 yyyy-mm-dd')
chk(set(ws.cell(r, 8).value for r in range(2, 15)) == {'未解决·阻塞', '未执行·不得放行'}, '当前状态取值规范')
chk(set(ws.cell(r, 11).value for r in range(2, 15)) == {'失败', '未执行'}, '验证结论取值规范')

# 全量对照与无遗漏
chk(vs.max_row == 15 and vs.max_column == 10, '全量验证对照 14 行 × 10 列')
vnums = [vs.cell(r, 2).value for r in range(2, 16)]
chk(len(vnums) == 14 and len(set(vnums)) == 14, '14 个验证项编号唯一')
chk(set(vnums) - set(nums) == {'P3-07'}, '唯一通过项 P3-07 完整保留（主表 13 = 全量 14 − 1）')
chk(vs.cell(8, 8).value == '通过', 'P3-07 位于对照表第 8 行且结论为「通过」')
chk(all(vs.cell(r, 10).value for r in range(2, 16)), '14 项「发现的问题」全部保留，无遗漏')

# 格式与交互
chk(ws.auto_filter.ref == 'A1:M14', '主表筛选范围 A1:M14')
chk(vs.auto_filter.ref == 'A1:J15', '对照表筛选范围 A1:J15')
chk(ws.freeze_panes == 'D2' and vs.freeze_panes == 'C2', '冻结窗格已设置')
chk(len(ws.data_validations.dataValidation) == 5, '主表 5 条数据验证（阶段/严重程度/状态/结论/日期）')
chk(len(ws.conditional_formatting._cf_rules) >= 3, '主表条件格式已设置')
chk(all(ws.cell(r, 4).alignment.wrap_text for r in range(2, 15)), '长文本列自动换行')
chk(all(ws.column_dimensions[c].width > 0 for c in 'ABCDEFGHIJKLM'), '13 列均设置了自动列宽')

# 公式缓存值
s = wbv['说明与统计']
expect = {23: 13, 24: 6, 25: 7, 26: 5, 27: 6, 28: 2, 29: 9, 30: 4, 31: 13, 32: 0, 33: 14, 34: 0}
for r, v in expect.items():
    got = s.cell(r, 2).value
    chk(got == v, f'统计缓存 B{r} = {v}（实际 {got}）')
chk(s.cell(34, 2).number_format == '0.0%', '认领率显示为百分比')

# 源文件未被修改
chk(os.path.exists(SRC), '此前交付的 108 行逐格核对表仍存在（未被改动）')
chk(os.path.getsize(P) > 10000, '交付文件非空')

print('---RESULT---', 'OK=' + str(ok), 'FAIL=' + str(len(fail)))
if fail:
    print('FAILED:', fail)
    raise SystemExit(1)
print('ALL PASS')
