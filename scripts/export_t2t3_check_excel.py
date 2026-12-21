#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把「T2 / T3 原文与证据核对清单」导出为 Excel 对照表（2026-12-21）。

- 源：docs/T2T3原文与证据核对清单_20261221_v1.md（提交 6232f7f）
- 输出：output/T2T3原文与证据核对清单_20261221_v1.xlsx
- 四个工作表：
    1. 总览         —— T2 / T3 一行结论
    2. 原文摘录     —— 四份文档里逐条回写原文（文档 / 位置 / 原文）
    3. 落地证据     —— 每条证据的命令/来源与实测结果
    4. 说明         —— 口径、基线、核对方式

用法：
    python3 scripts/export_t2t3_check_excel.py

写入说明（副作用）：只写 `output/` 下的一个 xlsx（OUT），不改 docs/、不改代码、不碰云端；
重复运行覆盖同名文件，无其他副作用。
"""

import os

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

OUT = 'output/T2T3原文与证据核对清单_20261221_v1.xlsx'

HEAD_FILL = PatternFill('solid', fgColor='4472C4')
HEAD_FONT = Font(color='FFFFFF', bold=True, size=11)
TITLE_FONT = Font(bold=True, size=14)
NOTE_FONT = Font(color='666666', size=10)
THIN = Side(style='thin', color='B0B0B0')
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
WRAP = Alignment(wrap_text=True, vertical='top')

# ── 数据 ────────────────────────────────────────────────────────────────
OVERVIEW = [
    {
        'no': 1,
        'task': 'T2',
        'name': '取费设计稿 docx 补齐',
        'deliverable': 'docs/预算取费设计稿_20261220_v1.docx（19,140 字节）',
        'commit': 'b2e0ee7',
        'status': '文件在、字节数对得上、自该提交后未改动',
        'result': '一致',
    },
    {
        'no': 2,
        'task': 'T3',
        'name': '取费 rateBasis 复核关闭',
        'deliverable': 'FEE_BASE_BASIS 常量 + rateBasis 四项回传 + 设计稿 §4.2 同步',
        'commit': 'ac24a89',
        'status': '代码在（shared/budget_fee.js:69）、测试 10/10 通过、自该提交后未改动 —— T3 已交付',
        'result': '一致',
    },
]

# 原文摘录：文档 / 位置 / 原文
QUOTES = [
    ('docs/AI预算员边界复核立项_20261220_v1.md', '§三 裁决记录「补充（2026-12-21）」表 · T2 行',
     '| T2 | 取费设计稿 docx 补齐 | 已提前闭环（b2e0ee7）| **已交付**（docx 保留原样）| 用户（项目主理人）|'),
    ('docs/AI预算员边界复核立项_20261220_v1.md', '§三 表下注',
     'T2 **已交付**（b2e0ee7，docx 保持原样、不改动）、T3 **已交付**（ac24a89，FEE_BASE_BASIS 保持原样）——**均不是回滚**。'),
    ('docs/AI预算员边界复核立项_20261220_v1.md', '§三「补充（2026-12-21）」表 · T3 行',
     '| T3 | 取费 rateBasis 复核关闭 | 已提前闭环（ac24a89）| **已交付**（FEE_BASE_BASIS 保留原样）| 用户（项目主理人）|'),
    ('docs/待人工确认清单_T4T5T6裁决_20261221_v1.md', '§三 补充确认表 · T2 行',
     '| T2 | 取费设计稿 docx 补齐 | 已提前闭环（b2e0ee7）| **已交付** | 用户（项目主理人） | docx 19,140 字节已交付，保留原样 |'),
    ('docs/待人工确认清单_T4T5T6裁决_20261221_v1.md', '§三 补充确认表 · T3 行',
     '| T3 | 取费 rateBasis 复核关闭 | 已提前闭环（ac24a89）| **已交付** | 用户（项目主理人） | FEE_BASE_BASIS 已落地，保留原样 |'),
    ('docs/待人工确认清单_T4T5T6裁决_20261221_v1.md', '§四 变更边界 · T2 行',
     '| T2 取费设计稿 docx | ✅ 已交付 | 上一阶段已闭环（b2e0ee7）；docx 保留原样 |'),
    ('docs/待人工确认清单_T4T5T6裁决_20261221_v1.md', '§四 变更边界 · T3 行',
     '| T3 取费 rateBasis | ✅ 已交付 | 上一阶段已闭环（ac24a89）；FEE_BASE_BASIS 保留原样 |'),
    ('docs/AI预算员现阶段及后续工作计划_20261220_v1.md', '§4 汇总表 · T2 当前状态',
     '✅ **已交付**（docx 已交付保留）'),
    ('docs/AI预算员现阶段及后续工作计划_20261220_v1.md', '§4 汇总表 · T3 当前状态',
     '✅ **已交付**（FEE_BASE_BASIS 已落地保留）'),
    ('docs/AI预算员计划_进度总结_T1-T6_20261221_v1.md', '§一 总表 · T2 行',
     '| T2 | 取费设计稿 docx 补齐（等 editor_sdk） | ✅ **已交付** | docx 已交付（19,140 字节），保留原样 | `b2e0ee7` | — |'),
    ('docs/AI预算员计划_进度总结_T1-T6_20261221_v1.md', '§一 总表 · T3 行',
     '| T3 | 取费 `rateBasis` 复核关闭 | ✅ **已交付** | `FEE_BASE_BASIS` 常量 + 设计稿 §4.2 同步，保留原样 | `ac24a89` | 取费 10 测 |'),
    ('docs/AI预算员计划_进度总结_T1-T6_20261221_v1.md', '§三 注（第 85 行）',
     '> **2026-12-21 确认**：T2 已交付（`b2e0ee7`，docx 保留原样）、T3 已交付（`ac24a89`，`FEE_BASE_BASIS` 保留原样）——**均不是回滚**。'),
    ('docs/AI预算员现阶段及后续工作计划_20261220_v1.md', '§4 表下注（第 127 行）',
     '> **2026-12-21 确认**：三条裁决记录**统一改为「已交付」**（对应 T4/T5/T6 只读卡片已交付，≠批准执行）；**T2、T3 已交付** → 无需再立项、无需任何后续动作。回写见 `docs/AI预算员边界复核立项_20261220_v1.md` §三 与 `docs/待人工确认清单_T4T5T6裁决_20261221_v1.md` §三。'),
]

# 落地证据：任务 / 证据 / 命令或来源 / 实测结果
EVIDENCE = [
    ('T2', 'docx 存在与大小', 'ls -la docs/预算取费设计稿_20261220_v1.docx', '19,140 字节（与文档写的 19,140 一致）—— T2 已交付'),
    ('T2', '配套两件（三件套齐）', 'ls -la …md / …pdf', 'md 10,760 字节；pdf 272,353 字节'),
    ('T2', '落地提交', 'git log --oneline -1 -- docs/预算取费设计稿_20261220_v1.docx', 'b2e0ee7 docs: 补 3 个 docx（editor_sdk 恢复后由等待脚本自动生成…）'),
    ('T2', '提交内容', 'git show --stat b2e0ee7', '仅 3 个 docx 新增（含本件 19,140 字节），无任何删除/改动既有文件'),
    ('T2', '之后未再改动', 'git status --porcelain（当前）', '输出为空 → 工作区干净，docx 未被修改'),
    ('T2', '与 git 一致', 'git log -1', 'HEAD = origin/main = 221c13c，该 docx 自 b2e0ee7 起无新提交涉及'),
    ('T3', '常量定义', 'grep -n FEE_BASE_BASIS shared/budget_fee.js', "L69：export const FEE_BASE_BASIS = { management:'direct_cost', profit:'direct_cost', fee:'direct_cost', tax:'direct_plus_overhead' }；文件 117 行"),
    ('T3', 'rateBasis 四项回传', 'shared/budget_fee.js:110-115', 'rateBasis: { management: FEE_BASE_BASIS.management, profit: …, fee: …, tax: … }（注释：值取自 FEE_BASE_BASIS，与计算逻辑同源）'),
    ('T3', '设计稿 §4.2 同步', 'grep -n rateBasis docs/预算取费设计稿_20261220_v1.md', 'L118：feeBreakdown.rateBasis 为 object 四项标注；L122：「rateBasis 的四个值来自常量 FEE_BASE_BASIS（shared/budget_fee.js）」'),
    ('T3', '测试断言', 'grep -n FEE_BASE_BASIS tests/test_budget_fee_v2.mjs', 'L104：assert.deepEqual(r.rateBasis, FEE_BASE_BASIS)'),
    ('T3', '测试结果', 'node tests/test_budget_fee_v2.mjs', 'pass 10 / fail 0（含 rateBasis 值与常量同源的断言）'),
    ('T3', '落地提交', 'git show --stat ac24a89', '仅 3 个文件：设计稿 md 3 行 + shared/budget_fee.js 26 行 + tests/test_budget_fee_v2.mjs 20 行（+44/-5）'),
    ('T3', '之后未再改动', 'git log --oneline -1 -- shared/budget_fee.js', '最新仍是 ac24a89 → 此后无改动'),
    ('T3', '工作区', 'git status --porcelain', '输出为空 → 干净'),
]

NOTES = [
    ('核对日期', '2026-12-21'),
    ('基线', '核对时 HEAD = origin/main = 221c13c（2026-12-21 07:57 时点）；工作区干净。后续 6232f7f（新增本文档）/ e5a9b70（新增导出脚本）未触及 T2/T3 相关文件，结论不受影响'),
    ('核对范围', 'T2（取费设计稿 docx 补齐）+ T3（取费 rateBasis 复核关闭）两项「交付保留」的回写原文与落地证据'),
    ('核对结论', '原文表述与仓库实物一致；docx（b2e0ee7）与 FEE_BASE_BASIS（ac24a89）均未改动 → 不是回滚'),
    ('口径', '「已交付」= 对应只读卡片（T4/T5/T6）已交付、可查看（≠批准执行）；T2/T3 已交付；「已交付」不是回滚'),
    ('核对方式', '只读：grep / git show / git log / 文件字节数 / 单测运行；未修改任何文件、未产生新提交'),
    ('摘录口径', '「原文摘录」表全部为逐字摘录（含反引号与表格竖线原样保留），不做压缩转述；必要时按行拆条'),
    ('结论 1', 'T2：docx 19,140 字节在 b2e0ee7 入库，此后未被改动；2026-12-21 复核确认 T2 为「已交付」（docx 保留原样）'),
    ('结论 2', 'T3：FEE_BASE_BASIS（shared/budget_fee.js:69）与 rateBasis 四项回传（:110-115）均在 ac24a89 落地，测试 10/10 通过，此后未被改动；2026-12-21 复核确认 T3 为「已交付」'),
    ('结论 3', '口径：T2、T3 均为「已交付」（T2 docx / T3 FEE_BASE_BASIS 保留原样）；三条裁决记录亦改「已交付」（≠批准执行）——不是回滚——已在立项 §三、清单 §三 两处显式写明'),
    ('源文档', 'docs/T2T3原文与证据核对清单_20261221_v1.md（提交 6232f7f）'),
]


def style_sheet(ws, headers, rows, widths, title):
    ws.append([title])
    ws.cell(row=1, column=1).font = TITLE_FONT
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=len(headers))
    ws.append([])
    ws.append(headers)
    hr = ws.max_row
    for c in range(1, len(headers) + 1):
        cell = ws.cell(row=hr, column=c)
        cell.fill = HEAD_FILL
        cell.font = HEAD_FONT
        cell.border = BORDER
        cell.alignment = WRAP
    for r in rows:
        ws.append(r)
        rr = ws.max_row
        for c in range(1, len(headers) + 1):
            cell = ws.cell(row=rr, column=c)
            cell.border = BORDER
            cell.alignment = WRAP
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = f'A{hr + 1}'


def main():
    wb = Workbook()

    ws = wb.active
    ws.title = '总览'
    style_sheet(
        ws,
        ['#', '任务', '名称', '交付物', '落地提交', '现状', '核对结果'],
        [[o['no'], o['task'], o['name'], o['deliverable'], o['commit'], o['status'], o['result']] for o in OVERVIEW],
        [5, 8, 26, 44, 12, 46, 10],
        'T2 / T3 原文与证据核对清单 · 总览（2026-12-21）',
    )

    ws = wb.create_sheet('原文摘录')
    style_sheet(
        ws,
        ['#', '文档', '位置', '原文'],
        [[i + 1, q[0], q[1], q[2]] for i, q in enumerate(QUOTES)],
        [5, 46, 30, 90],
        'T2 / T3 回写原文摘录（逐条）',
    )

    ws = wb.create_sheet('落地证据')
    style_sheet(
        ws,
        ['#', '任务', '证据', '命令 / 来源', '实测结果'],
        [[i + 1, e[0], e[1], e[2], e[3]] for i, e in enumerate(EVIDENCE)],
        [5, 8, 22, 52, 70],
        'T2 / T3 落地证据（命令 / 来源 → 实测结果）',
    )

    ws = wb.create_sheet('说明')
    ws.append(['说明（口径 / 基线 / 核对方式）'])
    ws.cell(row=1, column=1).font = TITLE_FONT
    ws.append([])
    ws.append(['项', '内容'])
    hr = ws.max_row
    for c in range(1, 3):
        cell = ws.cell(row=hr, column=c)
        cell.fill = HEAD_FILL
        cell.font = HEAD_FONT
        cell.border = BORDER
        cell.alignment = WRAP
    for k, v in NOTES:
        ws.append([k, v])
        rr = ws.max_row
        for c in range(1, 3):
            cell = ws.cell(row=rr, column=c)
            cell.border = BORDER
            cell.alignment = WRAP
    ws.column_dimensions['A'].width = 14
    ws.column_dimensions['B'].width = 110
    ws.freeze_panes = f'A{hr + 1}'

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    wb.save(OUT)
    size = os.path.getsize(OUT)
    print(f'生成: {OUT}（{size} 字节）')
    print(f'工作表: {wb.sheetnames}')


if __name__ == '__main__':
    main()
