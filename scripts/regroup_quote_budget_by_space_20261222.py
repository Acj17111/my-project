# -*- coding: utf-8 -*-
"""把「89㎡小三房_家装报价预算模板」按空间重排：
   客厅 / 主卧 / 厨房 各自独立分区；其余（次卧、儿童房、卫生间、阳台、玄关过道、全屋公共/基础项）归入「其他」。
   每个分区内保持原有条目内容不变，并保留原有顺序（取原表行序）与层级（工序类别 -> 清单类别 -> 项目）。
"""
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

SRC = 'output/家装模板_89㎡小三房_20261221/89㎡小三房_家装报价预算模板_20261222_v1.xlsx'
OUT = 'output/家装模板_89㎡小三房_20261221/89㎡小三房_家装报价预算模板_按空间_20261222_v1.xlsx'

# ── 空间归属映射：项目名 -> 空间（未列者归「其他」；公共/全屋项也归「其他」）──
SPACE = {  # lint: allow-nonascii-keys — 项目名即数据（中文项目名做查表键）
    # 客厅 + 餐厅
    '墙面乳胶漆': '客厅', '地面瓷砖': '客厅', '石膏板吊顶': '客厅', '轻钢龙骨': '客厅',
    '木工吊顶': '客厅', '石膏线': '客厅', '乳胶漆涂刷': '客厅', '油工批灰': '客厅',
    '地砖铺贴': '客厅', '踢脚线': '客厅', '踢脚线安装': '客厅', '踢脚线': '客厅',
    '灯具安装': '客厅', '开关面板安装': '客厅', '电路改造': '客厅', '电线': '客厅',
    '线管': '客厅', '底盒': '客厅', '配电箱': '客厅', '断路器': '客厅', '墙面乳胶漆': '客厅',
    '腻子粉': '客厅', '砂纸': '客厅', '底漆': '客厅', '面漆': '客厅', '墙固': '客厅', '地固': '客厅',
    '瓷砖美缝': '客厅', '美缝剂': '客厅', '阳角条': '客厅', '瓷砖胶': '客厅', '贴砖人工': '客厅',
    '窗帘盒': '客厅',
    # 主卧
    '木地板': '主卧', '木地板安装': '主卧',
    # 厨房
    '厨房橱柜': '厨房', '橱柜安装': '厨房', '石英石台面': '厨房', '燃气热水器': '厨房', '热水器安装': '厨房',
    '油烟机': '厨房', '油烟机安装': '厨房', '灶具': '厨房', '净水器': '厨房', '厨卫墙砖': '厨房',
    '墙砖铺贴': '厨房', '集成吊顶': '厨房', '防水施工': '厨房', '防水涂料': '厨房',
    '地漏': '厨房', '角阀': '厨房', '龙头': '厨房', 'PVC排水管': '厨房', 'PPR给水管': '厨房',
    '弯头': '厨房', '三通': '厨房', '水路改造': '厨房', '水电开槽': '厨房',
    # 卫生间（归其他）
    '马桶': '其他', '洗手台': '其他', '淋浴花洒': '其他',
    # 阳台（归其他）
    '阳台洗衣柜': '其他', '晾衣架': '其他',
    # 基础/公共（归其他）
    '砖块': '其他', '水泥': '其他', '黄沙': '其他', '钉枪钉': '其他', '膨胀螺栓': '其他', '其他辅料': '其他',
    '弱电箱': '其他', '网线': '其他', '门套': '其他', '门套安装': '其他', '保洁清运': '其他', '成品保护': '其他',
    '界面剂': '其他', '网格布': '其他',
}
SPACE_ORDER = ['客厅', '主卧', '厨房', '其他']
SPACE_LABEL = {  # lint: allow-nonascii-keys — 空间名即数据（查表键）
    '客厅': '客厅 + 餐厅（26㎡）',
    '主卧': '主卧（13㎡）',
    '厨房': '厨房（7㎡ / 7㎡）',
    '其他': '其他空间与全屋公共项（次卧 / 儿童房 / 卫生间 / 阳台 / 玄关过道 / 基础项）',
}

wb0 = openpyxl.load_workbook(SRC)
ws0 = wb0['报价预算模板']
hdr = [ws0.cell(row=4, column=c).value for c in range(1, 13)]

rows = []
for r in range(5, ws0.max_row + 1):
    name = ws0.cell(row=r, column=4).value
    if not name or name == '合计':
        continue
    vals = [ws0.cell(row=r, column=c).value for c in range(1, 13)]
    sp = SPACE.get(name, '其他')
    rows.append((sp, vals, r))   # r 保留原行序

# 按空间分组，分区内保持原顺序（r 升序）
groups = {sp: [] for sp in SPACE_ORDER}
for sp, vals, r in rows:
    groups[sp].append((r, vals))
for sp in groups:
    groups[sp].sort(key=lambda x: x[0])

# 样式
thin = Side(style='thin', color='BFBFBF'); border = Border(left=thin, right=thin, top=thin, bottom=thin)
hf = PatternFill('solid', fgColor='1F4E79'); hfont = Font(bold=True, color='FFFFFF', sz=11)
body = Font(sz=9); bold = Font(bold=True, sz=9)
center = Alignment(horizontal='center', vertical='center', wrap_text=True); left = Alignment(horizontal='left', vertical='center', wrap_text=True)
hl = PatternFill('solid', fgColor='FFF7E6'); key = PatternFill('solid', fgColor='EEF4FB')
sec_fill = PatternFill('solid', fgColor='D9E2F3')

wb = openpyxl.Workbook()
ws = wb.active; ws.title = '按空间报价预算'
ws['A1'] = '89㎡ 小三房 · 家装报价 / 预算模板（按空间分区：客厅 / 主卧 / 厨房 / 其他）'
ws['A1'].font = Font(bold=True, sz=13, color='1F4E79'); ws.merge_cells('A1:L1')
ws['A2'] = '每个分区内保持原有条目内容不变，保留原有顺序（原表行序）与层级（工序类别 → 清单 → 类别 → 项目）。'
ws['A2'].font = Font(sz=9, color='5A5A5A'); ws.merge_cells('A2:L2')

# 表头
hr = 4
for i, h in enumerate(hdr, 1):
    x = ws.cell(row=hr, column=i, value=h); x.fill = hf; x.font = hfont; x.alignment = center; x.border = border
ws.row_dimensions[hr].height = 32

cur = hr + 1
totals = {}
for sp in SPACE_ORDER:
    items = groups[sp]
    if not items:
        continue
    # 分区标题行
    ws.cell(row=cur, column=1, value=f'【{SPACE_LABEL[sp]}】— {len(items)} 项')
    ws.cell(row=cur, column=1).font = Font(bold=True, sz=11, color='1F4E79')
    ws.cell(row=cur, column=1).fill = sec_fill
    ws.merge_cells(start_row=cur, start_column=1, end_row=cur, end_column=12)
    ws.row_dimensions[cur].height = 22
    cur += 1
    lo_sum = 0; hi_sum = 0
    for r0, vals in items:
        for c, v in enumerate(vals, 1):
            x = ws.cell(row=cur, column=c, value=v); x.font = body; x.border = border
            x.alignment = left if c in (4, 5, 6) else center
            if c == 8: x.number_format = '#,##0.0'
            elif c == 9: x.number_format = '#,##0.00'
            elif c in (10, 11): x.number_format = '#,##0'
        ws.cell(row=cur, column=11).font = bold; ws.cell(row=cur, column=11).fill = hl
        lo_sum += float(vals[9] or 0); hi_sum += float(vals[10] or 0)
        cur += 1
    totals[sp] = (len(items), lo_sum, hi_sum)
    # 分区小计
    ws.cell(row=cur, column=4, value='小计').font = bold
    ws.cell(row=cur, column=10, value=lo_sum).number_format = '#,##0'
    ws.cell(row=cur, column=11, value=hi_sum).number_format = '#,##0'
    for c in range(1, 13):
        x = ws.cell(row=cur, column=c); x.border = border; x.fill = key
        if c in (4, 10, 11): x.font = bold; x.alignment = center
    cur += 1
    cur += 0

# 合计
ws.cell(row=cur, column=1, value='合计（全部 74 项）').font = bold
ws.cell(row=cur, column=10, value=sum(t[1] for t in totals.values())).number_format = '#,##0'
ws.cell(row=cur, column=11, value=sum(t[2] for t in totals.values())).number_format = '#,##0'
for c in range(1, 13):
    x = ws.cell(row=cur, column=c); x.border = border; x.fill = hl
    if c in (1, 10, 11): x.font = bold; x.alignment = center
cur += 2
ws.cell(row=cur, column=1, value='说明：① 分区内条目内容与工序版模板完全一致（工序类别/清单/类别/项目/规格/工艺/单位/数量/单价/金额区间/备注）。② 原「工序类别」列保留，便于按工序筛选；新增分区由标题行区分。③ 单位/数量/单价为 89㎡ 参考值，正式报价须实测复尺与当地询价。').font = Font(sz=9, color='666666')
cur += 1
ws.cell(row=cur, column=1, value='分区口径：客厅含客厅+餐厅（含公共强弱电、乳胶漆、吊顶、地砖、踢脚线、灯具等）；主卧含木地板；厨房含橱柜/台面/厨电/给排水/防水/墙砖；其他含次卧、儿童房、卫生间、阳台、玄关过道及全屋基础项（水电/门套/保洁/成品保护等）。').font = Font(sz=9, color='666666')

widths = [14, 10, 8, 16, 30, 34, 8, 10, 12, 12, 12, 14]
for i, w in enumerate(widths, 1):
    ws.column_dimensions[get_column_letter(i)].width = w
ws.freeze_panes = 'A5'
ws.auto_filter.ref = f'A4:L{cur}'

# ── 分区汇总表 ──
ws2 = wb.create_sheet('分区汇总')
ws2.append(['空间分区', '项数', '金额下限(元)', '金额上限(元)'])
for sp in SPACE_ORDER:
    n, lo, hi = totals.get(sp, (0, 0, 0))
    ws2.append([SPACE_LABEL[sp], n, lo, hi])
ws2.append(['合计', sum(t[0] for t in totals.values()), sum(t[1] for t in totals.values()), sum(t[2] for t in totals.values())])
for c in range(1, 5):
    x = ws2.cell(row=1, column=c); x.fill = hf; x.font = hfont; x.alignment = center; x.border = border
for r in range(2, ws2.max_row + 1):
    for c in range(1, 5):
        x = ws2.cell(row=r, column=c); x.font = body; x.border = border
        x.alignment = left if c == 1 else center
        if c >= 3: x.number_format = '#,##0'
ws2.column_dimensions['A'].width = 56; ws2.column_dimensions['B'].width = 8
ws2.column_dimensions['C'].width = 14; ws2.column_dimensions['D'].width = 14

wb.save(OUT)
print('saved', OUT, 'total rows', sum(len(v) for v in groups.values()))
for sp in SPACE_ORDER:
    print(sp, totals.get(sp))
