#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把「output/md2docx 下 237 个已入库的 html」整理成 Excel 对照表，按文件类型分列。

- 源：git 已跟踪的 output/md2docx/*.html（237 个；18 个来自 07345cc 重转批次，219 个来自 3bccee1）
- 输出：docs/md2docx_html清单_20261225_v1.xlsx
- 工作表：
    1. 总览        —— 一行一个 html：序号 / 文件名 / 路径 / 类型 / 版本 / 入库批次 / 大小(B) / 日期(名内) / 对应docx
       「类型」按文件名里的关键词归类：变更说明 / 说明 / 清单 / 报告 / 任务卡 / 方案 / 设计 /
       立项 / 摘要 / 手册 / 对照表 / 记录 / 排查 / 分析 / 目录 / 其他 等
    2. 按类型分列  —— 每个类型一列（列头=类型，行=该类型下的文件名），横向铺开，方便按类型核对
- 用法：python3 scripts/export_md2docx_html_excel_20261225.py

写入说明（副作用）：只写 docs/ 下的一个 xlsx；只读 git ls-files 与文件 stat，不改任何 html、
不改代码、不碰云端；重复运行覆盖同名文件，无其他副作用。
"""
import os
import re
import subprocess
import datetime

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'docs', 'md2docx_html清单_20261225_v1.xlsx')

# 类型关键词（按「首次出现位置」取，且长词优先）；顺序即优先级（靠前先匹配到就归它）
KEYS = ['变更说明', '变更摘要', '变更对比', '变更材料', '变更', '测试报告', '验证报告',
        '核查报告', '检查报告', '问题清单', '判据规则', '说明', '报告', '清单', '任务卡',
        '评审', '总结', '目录', '规范', '方案', '设计', '排查', '核查', '复盘', '对照表',
        '申请', '立项', '摘要', '手册', '计划', '流程', '指南', '记录', '裁决', '纪要',
        '分析', '调研', '标准', '模板', '复盘']


def classify(name):
    """从文件名归类；去掉日期/版本尾巴后按关键词首次出现位置取类型。

    2026-12-25 补两条显式规则（原归「其他」）：
      · `*_diff展开`（如 47d5dea_推送diff展开、78514eb_diff展开、cc19d7b_diff展开）→ 「diff展开」
      · `T4T5*` 前缀（如 T4T5宿主注入接入验收步骤、T4T5注入验证…）→ 「T4T5」
    """
    base = re.sub(r'_?\d{8}(?:_v\d+)?$', '', name.replace('.html', ''))
    base = re.sub(r'_?\d{8}-\d+$', '', base)
    if 'diff展开' in base:
        return 'diff展开'
    if base.startswith('T4T5'):
        return 'T4T5'
    hits = [k for k in KEYS if k in base]
    if not hits:
        return '其他'
    return min(hits, key=lambda k: base.find(k))


def version_of(name):
    m = re.search(r'_v(\d+)', name)
    return 'v' + m.group(1) if m else '无版本'


def date_of(name):
    m = re.search(r'(20\d{2})(\d{2})(\d{2})', name)
    if not m:
        return ''
    return f'{m.group(1)}-{m.group(2)}-{m.group(3)}'


def list_html():
    raw = subprocess.run(['git', '-C', ROOT, '-c', 'core.quotepath=false', 'ls-files', '-z', '--', 'output/md2docx'],
                         capture_output=True).stdout.decode('utf-8')
    return sorted(p for p in raw.split('\0') if p.endswith('.html'))


def batch_map():
    """返回 {路径: 批次}：07345cc=第一批（18 个重转），3bccee1=第二批（219 个）。"""
    out = {}
    for commit, label in (('07345cc', '第一批(重转18)'), ('3bccee1', '第二批(219)')):
        r = subprocess.run(['git', '-C', ROOT, '-c', 'core.quotepath=false', 'show', '--numstat', '--format=', commit,
                            '--', 'output/md2docx'], capture_output=True, text=True, encoding='utf-8').stdout
        for l in r.splitlines():
            if l.strip():
                out[l.split('\t')[-1].strip()] = label
    return out


def main():
    files = list_html()
    batches = batch_map()
    assert len(files) == 237, f'期望 237 个 html，实际 {len(files)}'

    wb = Workbook()
    ws = wb.active
    ws.title = '总览'

    head_font = Font(color='FFFFFF', bold=True, size=11)
    head_fill = PatternFill('solid', fgColor='4472C4')
    thin = Side(style='thin', color='B0B0B0')
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    wrap = Alignment(wrap_text=True, vertical='center')
    center = Alignment(horizontal='center', vertical='center', wrap_text=True)
    right = Alignment(horizontal='right', vertical='center')

    headers = ['序号', '文件名', '路径', '类型', '版本', '入库批次', '大小(B)', '日期(名内)', '对应docx']
    ws.append(headers)
    for c in range(1, len(headers) + 1):
        cell = ws.cell(row=1, column=c)
        cell.font = head_font
        cell.fill = head_fill
        cell.border = border
        cell.alignment = center

    rows = []
    for i, path in enumerate(files, 1):
        name = os.path.basename(path)
        fp = os.path.join(ROOT, path)
        size = os.path.getsize(fp)
        typ = classify(name)
        ver = version_of(name)
        dt = date_of(name)
        docx = '有' if os.path.exists(os.path.join(ROOT, 'docs', name.replace('.html', '.docx'))) else '无'
        batch = batches.get(path, '')
        rows.append([i, name, path, typ, ver, batch, size, dt, docx])

    for r in rows:
        ws.append(r)

    total_row = len(files) + 2
    ws.cell(row=total_row, column=1, value='合计')
    ws.cell(row=total_row, column=7, value=f'=SUM(G2:G{total_row - 1})')
    ws.cell(row=total_row, column=9, value=f'=COUNTA(A2:A{total_row - 1})&" 个 html · 共 "&TEXT(G{total_row},"#,##0")&" B"')
    for c in range(1, len(headers) + 1):
        cell = ws.cell(row=total_row, column=c)
        cell.font = Font(bold=True, color='2F5597')
        cell.fill = PatternFill('solid', fgColor='D9E2F3')
        cell.border = border
        cell.alignment = right if c == 7 else Alignment(vertical='center')

    note_row = total_row + 1
    ws.cell(row=note_row, column=1, value='注')
    ws.cell(row=note_row, column=2, value='源：git 已跟踪 output/md2docx/*.html 共 237 个（第一批 18 个来自 07345cc 重转，'
                                          '第二批 219 个来自 3bccee1）；类型按文件名关键词归类；全部 CRLF 行尾。')
    ws.cell(row=note_row, column=1).font = Font(color='6B7280', italic=True, size=10)
    ws.cell(row=note_row, column=2).font = Font(color='6B7280', italic=True, size=10)
    ws.merge_cells(start_row=note_row, start_column=2, end_row=note_row, end_column=len(headers))
    ws.cell(row=note_row, column=2).alignment = Alignment(wrap_text=True, vertical='top')

    for r in range(2, total_row):
        for c in range(1, len(headers) + 1):
            cell = ws.cell(row=r, column=c)
            cell.border = border
            if c in (1, 4, 5, 6, 9):
                cell.alignment = center
            elif c == 7:
                cell.alignment = right
                cell.number_format = '#,##0'
            else:
                cell.alignment = wrap
        ws.cell(row=r, column=1).value = r - 1

    for col, w in {'A': 6, 'B': 46, 'C': 52, 'D': 12, 'E': 7, 'F': 13, 'G': 10, 'H': 11, 'I': 9}.items():
        ws.column_dimensions[col].width = w
    ws.freeze_panes = 'A2'
    ws.auto_filter.ref = f'A1:{get_column_letter(len(headers))}{total_row - 1}'
    wb.calculation.fullCalcOnLoad = True

    # ── 表2：按类型分列（每个类型一列，列头=类型，行=文件名） ──
    ws2 = wb.create_sheet('按类型分列')
    from collections import defaultdict
    groups = defaultdict(list)
    for path in files:
        name = os.path.basename(path)
        groups[classify(name)].append(name)
    # 按数量降序排类型
    order = sorted(groups.keys(), key=lambda k: (-len(groups[k]), k))
    maxlen = max(len(v) for v in groups.values())

    # 表头：类型名 + 数量
    for c, typ in enumerate(order, 1):
        cell = ws2.cell(row=1, column=c, value=f'{typ}\n({len(groups[typ])})')
        cell.font = head_font
        cell.fill = head_fill
        cell.border = border
        cell.alignment = center
        ws2.column_dimensions[get_column_letter(c)].width = 30

    for r in range(2, maxlen + 2):
        for c, typ in enumerate(order, 1):
            vals = groups[typ]
            cell = ws2.cell(row=r, column=c, value=vals[r - 2] if r - 2 < len(vals) else '')
            cell.border = border
            cell.alignment = Alignment(wrap_text=True, vertical='top')
    ws2.freeze_panes = 'A2'

    # ── 固定时间戳后比对字节：内容不变就不重写（根治「内容一致、仅重打包」的伪 diff） ──
    # 背景：openpyxl 的 save_workbook 会强制把 workbook.properties.modified 设成
    #   datetime.now()，DocumentProperties 的 created 默认也是 now；zip 条目的 date_time
    #   也是保存时刻 → 每次 save 的 core.xml 与 zip 头部都不同。
    # 根治：save 到内存后重打包，把 core.xml 的 created/modified 与 zip 条目的 date_time
    #   统一固定成同一个时间戳（FIXED_TS），这样同一份内容的字节完全稳定，之后的
    #   字节比对（new_bytes == 旧文件）才是可靠的。
    import io
    import zipfile

    # 固定值 = 这份清单「首次构建时间」（提交 10402c4，本地 2026-12-25 20:57:18 +0800
    # = UTC 12:57:18Z），而不是一次性基准；这样 core.xml 的 created/modified 与 zip 条目
    # 的 date_time 都是首次生成那一刻，且两者表示同一时刻（本地时间 vs UTC）。
    FIXED_TS = (2026, 12, 25, 20, 57, 18)     # zip 条目 date_time（本地时间）
    FIXED_ISO = '2026-12-25T12:57:18Z'        # core.xml 的 created/modified（UTC ISO）

    def _rebuild_stable_zips(data):
        """重打包 zip：core.xml 的 created/modified 固定、条目的 date_time 固定，
        使「同一内容」的字节输出完全一致。"""
        zin = zipfile.ZipFile(io.BytesIO(data))
        out = io.BytesIO()
        with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as zout:
            for n in zin.namelist():
                raw = zin.read(n)
                if n == 'docProps/core.xml':
                    s = raw.decode('utf-8')
                    s = re.sub(r'(<dcterms:created[^>]*>)[^<]*(</dcterms:created>)',
                               lambda m: m.group(1) + FIXED_ISO + m.group(2), s)
                    s = re.sub(r'(<dcterms:modified[^>]*>)[^<]*(</dcterms:modified>)',
                               lambda m: m.group(1) + FIXED_ISO + m.group(2), s)
                    raw = s.encode('utf-8')
                zi = zipfile.ZipInfo(n, date_time=FIXED_TS)
                zi.compress_type = zipfile.ZIP_DEFLATED
                zout.writestr(zi, raw)
        return out.getvalue()

    buf = io.BytesIO()
    wb.save(buf)
    new_bytes = _rebuild_stable_zips(buf.getvalue())

    if os.path.exists(OUT):
        with open(OUT, 'rb') as f:
            if f.read() == new_bytes:
                print(f'unchanged: {OUT}  ({len(files)} 行，{len(order)} 个类型) — 字节一致，未重写')
                return

    with open(OUT, 'wb') as f:
        f.write(new_bytes)
    print(f'saved: {OUT}  ({len(files)} 行，{len(order)} 个类型)')


if __name__ == '__main__':
    main()
