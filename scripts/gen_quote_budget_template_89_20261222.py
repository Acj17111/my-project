# -*- coding: utf-8 -*-
"""生成 89㎡ 家装报价/预算模板 xlsx（按空间+工序分类，含规格、工艺、可调区间）。
依赖：output/家装模板_89㎡小三房_20261221/89㎡小三房_三档报价清单.xlsx
"""
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
from collections import defaultdict

SRC = 'output/家装模板_89㎡小三房_20261221/89㎡小三房_三档报价清单.xlsx'
OUT = 'output/家装模板_89㎡小三房_20261221/89㎡小三房_家装报价预算模板_20261222_v1.xlsx'

wb0 = openpyxl.load_workbook(SRC)
ws0 = wb0['三档报价清单']
tiers = {}
for r in range(2, ws0.max_row + 1):
    tier = ws0.cell(row=r, column=1).value
    lst = ws0.cell(row=r, column=2).value
    name = ws0.cell(row=r, column=4).value
    unit = ws0.cell(row=r, column=5).value
    qty = ws0.cell(row=r, column=6).value
    up = ws0.cell(row=r, column=7).value
    amt = float(ws0.cell(row=r, column=8).value or 0)
    if not tier or not lst:
        continue
    tiers.setdefault((lst, name), {})[tier] = dict(unit=unit, qty=qty, up=up, amt=amt)

SPEC = {  # lint: allow-nonascii-keys — 中文项目名即数据（查表键）
    '石膏板吊顶': ('9.5mm 纸面石膏板 + 轻钢龙骨', '龙骨间距≤400mm，自攻钉防锈，接缝贴绷带防裂'),
    '轻钢龙骨': ('U 型/挂件轻钢龙骨 0.6mm', '主龙骨间距≤1200mm，边龙骨固定牢固'),
    '墙面乳胶漆': ('乳胶漆（奶白 #EFE9DD 哑光）', '一底两面，腻子打磨后涂刷，墙面平整度≤3mm/2m'),
    '地面瓷砖': ('750×1500 柔光砖（燕麦色）', '干硬性水泥砂浆 1:3 铺贴，留缝 1.5mm，含损耗 8%'),
    '厨卫墙砖': ('300×600 奶白墙砖', '浸水阴干，满浆铺贴，阳角 45°倒角或阳角条'),
    '木地板': ('橡木人字拼 E0 级', '地面找平含水率≤12%，踢脚收口'),
    '门套': ('室内门套 4 樘 + 入户门套 1 樘', '门洞方正、垂直度≤2mm；门套线与墙面贴合'),
    '踢脚线': ('奶白实木踢脚线', '同墙色；与地面交接密实'),
    '石膏线': ('奶白石膏线', '阴阳角顺直，接缝砂纸打磨'),
    '集成吊顶': ('厨卫集成吊顶（铝扣板）', '收边条固定，检修口预留'),
    '防水涂料': ('JS 复合防水涂料', '涂刷 2 遍并做闭水试验 24h，墙面上返 1.8m'),
    '墙固': ('墙面界面剂/墙固', '滚涂一遍，增强腻子附着力'),
    '地固': ('地面界面剂/地固', '满涂一遍，防起砂'),
    '瓷砖胶': ('C1 级瓷砖胶', '薄贴法，齿刮 6mm，粘结满涂率≥90%'),
    '美缝剂': ('瓷砖美缝剂', '清缝后填缝，压实抹平'),
    '阳角条': ('PVC/铝合金阳角条', '护角顺直，与砖面齐平'),
    '腻子粉': ('耐水腻子粉', '批刮 2-3 遍，打磨平整，阴阳角方正'),
    '砂纸': ('砂纸', '逐级打磨，无砂痕'),
    '底漆': ('抗碱底漆', '一遍，均匀不漏底'),
    '面漆': ('乳胶漆面漆（奶白）', '两遍，色调一致无接痕'),
    '电线': ('BV 2.5/4 平方国标电线', '管内不得接头，强弱电分管，间距≥150mm'),
    '线管': ('PVC 阻燃线管', '横平竖直，弯头≤90°，固定间距≤1m'),
    '底盒': ('86 型底盒', '同一水平标高，误差≤2mm'),
    '配电箱': ('配电箱', '回路清晰，标示齐全'),
    '断路器': ('断路器（空开）', '按回路配置，漏保齐全'),
    '弱电箱': ('弱电箱', '网线/电视线分离'),
    '网线': ('超五类网线', '弱电专线，穿管敷设'),
    'PPR给水管': ('PPR 给水管', '热熔连接，打压 0.8MPa 稳压 30min 无渗漏'),
    'PVC排水管': ('PVC 排水管', '坡度 1-2%，接口密封'),
    '弯头': ('PPR/PVC 弯头', '连接牢固，走向顺直'),
    '三通': ('PPR/PVC 三通', '分支位置居中，接口无渗漏'),
    '角阀': ('角阀', '接口缠绕生料带，启闭灵活'),
    '地漏': ('防臭地漏', '低于地面 2-3mm，排水顺畅'),
    '龙头': ('龙头', '安装牢固，接口无渗水'),
    '洗手台': ('浴室柜 + 岩板台面', '下水存水弯，柜体与墙面缝隙打胶'),
    '马桶': ('壁挂马桶（水箱入墙）', '水箱支架承重验收，排污坡度达标'),
    '淋浴花洒': ('花洒 + 玻璃隔断（干湿分离）', '冷热混水阀居中，玻璃 3C 认证'),
    '阳台洗衣柜': ('定制洗衣柜（含洗衣机位）', '预留上下水与插座位置'),
    '厨房橱柜': ('奶白哑光柜门 + 木纹台面（L 型 3.6m）', '柜体与墙面贴合，五金顺滑；吊柜 2.2m'),
    '石英石台面': ('石英石台面', '台面接缝打磨，挡水条打胶'),
    '燃气热水器': ('燃气热水器', '强排式，排烟管穿墙密封'),
    '油烟机': ('嵌入式油烟机', '烟管止逆阀，安装高度符合说明'),
    '灶具': ('嵌入式灶具', '与台面开孔贴合，燃气接口检漏'),
    '净水器': ('净水器', '接口无渗漏，滤芯老化提示'),
    '晾衣架': ('电动晾衣架', '承重校核，电源预留'),
    '窗帘盒': ('窗帘盒（木作/石膏板）', '预留轨道宽度与灯带位置'),
    '水泥': ('P.O 42.5 普通硅酸盐水泥', '按配比拌合，随拌随用'),
    '黄沙': ('中砂', '含泥量≤3%，过筛后使用'),
    '砖块': ('轻质砖/红砖（砌筑用）', '错缝砌筑，灰缝饱满'),
    '钉枪钉': ('气钉/F25 枪钉', '按木作厚度选钉长'),
    '膨胀螺栓': ('膨胀螺栓/膨胀管', '按基层材质选用规格'),
    '其他辅料': ('胶带、保护膜、扎带等', '按需领用'),
    '界面剂': ('界面剂', '基层处理，增强粘结'),
    '网格布': ('耐碱网格布', '墙面挂网防裂'),
}
LABOR_DOC = {  # lint: allow-nonascii-keys — 中文项目名即数据（查表键）
    '水电开槽': ('墙面/地面开槽（强电+弱电+水路）', '开槽横平竖直，槽深≤管径+10mm；承重墙不得横开槽>30cm'),
    '水路改造': ('全屋给排水改造', 'PPR 热熔，打压 0.8MPa 30min；冷热左热右冷'),
    '电路改造': ('全屋布线（强电）', '强电分路：照明/插座/空调/厨卫独立回路；线管内无接头'),
    '防水施工': ('厨卫+阳台防水', '基层清理→2 遍防水→闭水 24h；墙面上返 1.8m'),
    '贴砖人工': ('地面/墙面瓷砖铺贴', '基层湿润，干硬性砂浆 1:3；空鼓率≤5%，平整度≤3mm'),
    '木工吊顶': ('石膏板吊顶（含弧形造型）', '轻钢龙骨主龙骨≤1200mm；转角 L 型整板防裂'),
    '油工批灰': ('墙面基层处理+批灰', '基层清理→墙固→腻子 2-3 遍→打磨（2m 靠尺≤3mm）'),
    '乳胶漆涂刷': ('乳胶漆一底两面', '底漆一遍、面漆两遍；同批次防色差'),
    '地砖铺贴': ('地面瓷砖铺贴', '干硬性砂浆，留缝 1.5mm；起铺点预先弹线'),
    '墙砖铺贴': ('厨卫墙砖铺贴', '从下往上，阳角 45°倒角；空鼓率≤5%'),
    '瓷砖美缝': ('瓷砖清缝美缝', '清缝深度 2-3mm，填缝压实，24h 内不得踩踏'),
    '门套安装': ('门套/门安装', '门洞校正垂直，门扇开合顺畅，五金对位'),
    '踢脚线安装': ('踢脚线安装', '上口平直，阴阳角 45°拼接'),
    '开关面板安装': ('开关/插座面板安装', '同一平面标高一致，接线牢固（左零右火）'),
    '灯具安装': ('灯具安装', '定位放线，接线绝缘处理，试验通电'),
    '保洁清运': ('竣工保洁与垃圾清运', '成品保护后清洁，垃圾分类清运'),
    '橱柜安装': ('橱柜安装（地柜 3.6m + 吊柜 2.2m）', '柜体水平度≤2mm，门缝均匀'),
    '热水器安装': ('燃气热水器安装', '强排管密封，燃气连接检漏'),
    '油烟机安装': ('油烟机安装', '固定牢固，止逆阀密封'),
    '成品保护': ('成品保护（地面/门窗/柜体）', '覆盖面层，交房前拆除'),
}
CONSTRUCTION = {  # lint: allow-nonascii-keys — 中文项目名即数据（查表键）
    '水电开槽': '拆改/水电', '水路改造': '水电', '电路改造': '水电', '防水施工': '水电/防水',
    '贴砖人工': '泥瓦', '木工吊顶': '木工', '油工批灰': '油漆', '乳胶漆涂刷': '油漆',
    '地砖铺贴': '泥瓦', '墙砖铺贴': '泥瓦', '瓷砖美缝': '泥瓦', '门套安装': '安装',
    '踢脚线安装': '安装', '开关面板安装': '安装（水电）', '灯具安装': '安装', '保洁清运': '收尾',
    '橱柜安装': '安装', '热水器安装': '安装', '油烟机安装': '安装', '成品保护': '收尾',
    '石膏板吊顶': '木工', '轻钢龙骨': '木工', '墙面乳胶漆': '油漆', '地面瓷砖': '泥瓦',
    '厨卫墙砖': '泥瓦', '木地板': '泥瓦/地板', '门套': '安装', '踢脚线': '安装',
    '石膏线': '木工', '集成吊顶': '安装', '防水涂料': '防水', '墙固': '油漆', '地固': '油漆',
    '瓷砖胶': '泥瓦', '美缝剂': '泥瓦', '阳角条': '泥瓦', '腻子粉': '油漆', '砂纸': '油漆',
    '底漆': '油漆', '面漆': '油漆', '电线': '水电', '线管': '水电', '底盒': '水电',
    '配电箱': '水电', '断路器': '水电', '弱电箱': '水电', '网线': '水电', 'PPR给水管': '水电',
    'PVC排水管': '水电', '弯头': '水电', '三通': '水电', '角阀': '水电', '地漏': '水电',
    '龙头': '安装', '洗手台': '安装', '马桶': '安装', '淋浴花洒': '安装', '阳台洗衣柜': '安装',
    '厨房橱柜': '安装', '石英石台面': '安装', '燃气热水器': '安装', '油烟机': '安装', '灶具': '安装',
    '净水器': '安装', '晾衣架': '安装', '窗帘盒': '安装', '水泥': '泥瓦', '黄沙': '泥瓦',
    '砖块': '拆改', '钉枪钉': '木工', '膨胀螺栓': '安装', '其他辅料': '其他',
    '界面剂': '油漆', '网格布': '油漆',
}
# lint: allow-nonascii-keys — 中文项目名即数据（查表键）
AUX_MAT = {'瓷砖胶', '美缝剂', '阳角条', '腻子粉', '砂纸', '底漆', '面漆', '墙固', '地固', '防水涂料', '钉枪钉'}

# lint: allow-nonascii-keys — 工序名即数据（排序键）
ORDER = {'拆改': 0, '拆改/水电': 1, '水电': 2, '水电/防水': 3, '防水': 4, '泥瓦': 5, '泥瓦/地板': 6,
         '木工': 7, '油漆': 8, '安装': 9, '安装（水电）': 10, '收尾': 11, '其他': 12}


def interval(v):
    lo = v.get('标准档'); hi = v.get('奢华档'); mid = v.get('精致档')
    a = lo['amt'] if lo else (mid['amt'] if mid else hi['amt'])
    b = hi['amt'] if hi else (mid['amt'] if mid else lo['amt'])
    return a, b


rows = []
for (lst, name), v in tiers.items():
    lo, hi = interval(v)
    ref = v.get('精致档') or v.get('标准档') or v.get('奢华档')
    cat_key = CONSTRUCTION.get(name, '其他')
    if lst == '材料清单':
        cat = '辅材' if name in AUX_MAT else '主材'
        spec, craft = SPEC.get(name, ('—', '—'))
        rows.append((cat_key, lst, cat, name, spec, craft, ref['unit'], ref['qty'], ref['up'], round(lo), round(hi), ''))
    elif lst == '辅材清单':
        spec, craft = SPEC.get(name, ('—', '—'))
        rows.append((cat_key, lst, '辅材', name, spec, craft, ref['unit'], ref['qty'], ref['up'], round(lo), round(hi), ''))
    else:
        doc, craft = LABOR_DOC.get(name, ('—', '—'))
        rows.append((cat_key, lst, '劳务', name, doc, craft, ref['unit'], ref['qty'], ref['up'], round(lo), round(hi), ''))

rows.sort(key=lambda x: (ORDER.get(x[0], 99), x[3]))

wb = openpyxl.Workbook()
thin = Side(style='thin', color='BFBFBF'); border = Border(left=thin, right=thin, top=thin, bottom=thin)
hf = PatternFill('solid', fgColor='1F4E79'); hfont = Font(bold=True, color='FFFFFF', sz=11)
body = Font(sz=9); bold = Font(bold=True, sz=9)
center = Alignment(horizontal='center', vertical='center', wrap_text=True); left = Alignment(horizontal='left', vertical='center', wrap_text=True)
hl = PatternFill('solid', fgColor='FFF7E6'); key = PatternFill('solid', fgColor='EEF4FB')

ws = wb.active; ws.title = '报价预算模板'
ws['A1'] = '89㎡ 小三房 · 家装报价 / 预算模板（按空间+工序分类 · 含规格 · 工艺 · 可调区间）'
ws['A1'].font = Font(bold=True, sz=13, color='1F4E79'); ws.merge_cells('A1:L1')
ws['A2'] = '说明：数量/单价为 89㎡ 推算参考值（精致档为参考基准）；金额下限/上限 = 标准档~奢华档三档金额区间；正式报价须按实测复尺与当地询价替换。'
ws['A2'].font = Font(sz=9, color='5A5A5A'); ws.merge_cells('A2:L2')

hdr = ['工序类别', '清单', '类别', '项目', '规格/材质', '工序描述 / 施工工艺要求', '单位', '数量(参考)', '单价(元,参考)', '金额下限(元)', '金额上限(元)', '备注']
hr = 4
for i, h in enumerate(hdr, 1):
    x = ws.cell(row=hr, column=i, value=h); x.fill = hf; x.font = hfont; x.alignment = center; x.border = border
ws.row_dimensions[hr].height = 32
for i, r in enumerate(rows, 1):
    rr = hr + i
    for c, v in enumerate(r, 1):
        x = ws.cell(row=rr, column=c, value=v); x.font = body; x.border = border
        x.alignment = left if c in (4, 5, 6) else center
        if c == 8: x.number_format = '#,##0.0'
        elif c in (9,): x.number_format = '#,##0.00'
        elif c in (10, 11): x.number_format = '#,##0'
    ws.cell(row=rr, column=11).font = bold; ws.cell(row=rr, column=11).fill = hl
    ws.cell(row=rr, column=1).font = Font(sz=9, bold=True, color='1F4E79')
tot_r = hr + len(rows) + 1
ws.cell(row=tot_r, column=1, value='合计').font = bold
ws.cell(row=tot_r, column=1).fill = key
ws.cell(row=tot_r, column=10, value=f'=SUM(J{hr+1}:J{hr+len(rows)})').number_format = '#,##0'
ws.cell(row=tot_r, column=11, value=f'=SUM(K{hr+1}:K{hr+len(rows)})').number_format = '#,##0'
for c in range(1, 13):
    x = ws.cell(row=tot_r, column=c); x.border = border
    if c in (1, 10, 11): x.font = bold; x.alignment = center
widths = [14, 10, 8, 16, 30, 34, 8, 10, 12, 12, 12, 14]
for i, w in enumerate(widths, 1):
    ws.column_dimensions[get_column_letter(i)].width = w
ws.freeze_panes = 'A5'
ws.auto_filter.ref = f'A{hr}:L{hr + len(rows)}'

# 说明
ws2 = wb.create_sheet('说明')
rows2 = [
    ('报价预算模板说明', ''),
    ('项目', '89㎡ 小三房（两厅·三卧·一厨·一卫·一阳台，套内约 76㎡）'),
    ('风格/档位', 'M3 奶油·侘寂（现代简约）· 三档 920 / 1720 / 2300 元/㎡'),
    ('依据', '89㎡小三房_三档报价清单（材料/劳务/辅材三清单）+ 设计施工清单（空间/做法/数量）'),
    ('', ''),
    ('一、模板字段', ''),
    ('工序类别', '拆改 / 水电 / 防水 / 泥瓦 / 木工 / 油漆 / 安装 / 收尾（材料按工序归类）'),
    ('类别', '主材 / 辅材 / 劳务（纯人工）'),
    ('规格/材质', '主材与辅材的规格型号（如 9.5mm 纸面石膏板、750×1500 柔光砖、BV2.5 国标线等）'),
    ('工序描述 / 工艺', '劳务项的工序描述＋工艺标准（开槽横平竖直、防水闭水 24h、打压 0.8MPa 等）'),
    ('数量(参考)', '89㎡ 按面积比例推算值（非实测，正式报价须复尺）；精致档为参考基准'),
    ('单价(元,参考)', '模板市场单价（非定额价），正式报价须套定额/询价'),
    ('金额下限/上限', '标准档（920 元/㎡）~ 奢华档（2300 元/㎡）三档金额区间，可作预算浮动区间'),
    ('', ''),
    ('二、可调区间', ''),
    ('下限', '标准档：920 元/㎡ × 89㎡ = 81,880 元（直接成本口径）'),
    ('上限', '奢华档：2300 元/㎡ × 89㎡ = 204,700 元'),
    ('参考', '精致档：1720 元/㎡ × 89㎡ = 153,080 元（模板基准）'),
    ('含取费', 'grandTotal：101,598 / 189,943 / 253,992（管理5% 利润7% 规费2% 税金9%）'),
    ('', ''),
    ('三、口径限制', ''),
    ('1', '数量为等比缩放推算值，须按现场实测复尺替换'),
    ('2', '单价来自业务确认的市场模板价，非定额价，须套定额/询价复核'),
    ('3', '费率为设计稿默认建议值（5/7/2/9%），待业务确认'),
    ('4', '未含：设计费、管理费（另一口径）、软装家电（按项目另计）'),
    ('', ''),
    ('四、来源文件', ''),
    ('报价明细', '89㎡小三房_三档报价清单_20261221_v1.md / .xlsx'),
    ('设计做法', '89㎡小三房_设计施工清单_20261221_v1.md'),
    ('取费口径', '89㎡小三房_三档含取费报价_20261221_v1.md / shared/budget_fee.js'),
]
for i, (a, b) in enumerate(rows2, 1):
    ws2.cell(row=i, column=1, value=a)
    if i == 1:
        ws2.cell(row=i, column=1).font = Font(bold=True, sz=12, color='1F4E79')
    if b:
        ws2.cell(row=i, column=2, value=b).alignment = left
ws2.column_dimensions['A'].width = 26
ws2.column_dimensions['B'].width = 90

# 按工序汇总
ws3 = wb.create_sheet('按工序汇总')
ws3.append(['工序类别', '项数', '金额下限(元)', '金额上限(元)'])
agg = defaultdict(lambda: [0, 0, 0])
for r in rows:
    agg[r[0]][0] += 1; agg[r[0]][1] += r[9]; agg[r[0]][2] += r[10]
for k in sorted(agg, key=lambda x: ORDER.get(x, 99)):
    v = agg[k]; ws3.append([k, v[0], v[1], v[2]])
ws3.append(['合计', sum(v[0] for v in agg.values()), sum(v[1] for v in agg.values()), sum(v[2] for v in agg.values())])
for c in range(1, 5):
    x = ws3.cell(row=1, column=c); x.fill = hf; x.font = hfont; x.alignment = center; x.border = border
for r in range(2, ws3.max_row + 1):
    for c in range(1, 5):
        x = ws3.cell(row=r, column=c); x.font = body; x.border = border
        x.alignment = left if c == 1 else center
        if c >= 3: x.number_format = '#,##0'
ws3.column_dimensions['A'].width = 16
ws3.column_dimensions['B'].width = 8
ws3.column_dimensions['C'].width = 14
ws3.column_dimensions['D'].width = 14

wb.save(OUT)
print('saved', OUT, 'rows', len(rows))
