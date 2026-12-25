#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
导出「未跟踪 PNG 清单」三件套（xlsx / csv / txt）。

- 数据源：`git status --porcelain --ignored -uall` 里 status 为 `!!` 且以 .png 结尾的项
  （即被 .gitignore 忽略的 PNG；本仓当前 17 个，全部位于 docs/ 之外）。
- 输出：
    docs/未跟踪PNG清单_20261225_v1.xlsx   （Excel：冻结表头 + 筛选 + 合计行）
    docs/未跟踪PNG清单_20261225_v1.csv    （UTF-8 with BOM，CRLF，RFC4180）
    docs/未跟踪PNG清单_20261225_v1.txt    （tab 分隔，UTF-8 无 BOM，CRLF）
- 列：序号 / 路径 / 大小(B) / 分组 / 忽略规则 / 备注
- 用法：python3 scripts/export_untracked_png_list_20261225.py

写入说明（副作用）：只写 docs/ 下上述三个文件；只读 git status 与 png 文件大小，
不改任何源文件、不碰云端；重复运行覆盖同名文件。

还原：重新运行本脚本即可覆盖；如需恢复成「无这 3 个文件」的原始状态，删除 docs 下
这三个文件（`git rm --cached` / 直接删）即可回到未跟踪状态，不影响其余文件。
"""
import csv
import os
import subprocess

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = os.path.join(ROOT, 'docs', '未跟踪PNG清单_20261225_v1')
OUT_XLSX = BASE + '.xlsx'
OUT_CSV = BASE + '.csv'
OUT_TXT = BASE + '.txt'

HEADERS = ['排名', '序号', '路径', '大小(B)', '分组', '忽略规则', '备注']

# 备注映射：按路径前缀/目录给一句说明用途（无匹配用默认）
def note_of(path, group, rule):
    if path.startswith('archive/files/'):
        return '档案附件样例（16B 空壳占位），history 附件残留，绝不提交'
    if 'approval-screenshot' in path:
        return '审批勾选截图 / 勾选动画预览，可重生成的验收截图'
    if 'email-package' in path:
        return '邮件包分页预览（layout-check），由 md2pdf 重导'
    if 'execution-checklist' in path:
        return '执行清单 stage3 分页预览，可重生成'
    if 'formal-verification-rules' in path:
        return '核验规则 stage3 分页预览，可重生成'
    if 'integrity-report' in path:
        return '交付完整性报告 stage3 分页预览，可重生成'
    if rule.startswith('.gitignore:19'):
        return 'archive/ 历史快照残留，含敏感字段，绝不提交'
    return '被 .gitignore 忽略的归档产物，可重生成'


def ignored_rule(path):
    """取被忽略的规则出处（.gitignore:N 规则）。"""
    try:
        r = subprocess.run(['git', '-C', ROOT, 'check-ignore', '-v', path],
                           capture_output=True).stdout.decode('utf-8', 'ignore').strip()
    except Exception:
        r = ''
    if not r:
        return ''
    parts = r.split('\t')
    return parts[0] if parts else ''


def collect():
    raw = subprocess.run(['git', '-C', ROOT, '-c', 'core.quotepath=false',
                          'status', '--porcelain', '--ignored', '-uall'],
                         capture_output=True).stdout.decode('utf-8', 'ignore')
    paths = [l[3:].strip() for l in raw.splitlines()
             if l.startswith('!! ') and l.lower().endswith('.png')]
    rows = []
    for i, p in enumerate(sorted(paths), 1):
        fp = os.path.join(ROOT, p)
        size = os.path.getsize(fp) if os.path.exists(fp) else 0
        # 分组：archive/files 用「archive/files」；output-archive/... 取到具体 stage 目录
        segs = p.split('/')
        if p.startswith('output-archive/'):
            # 去掉文件名；日期目录 + 组名（如 output_20261207_1740/20261204-email-package）
            group = '/'.join(segs[1:-1]) if len(segs) >= 3 else '/'.join(segs[1:])
            if group.startswith('output_20261207_1740/') and group.count('/') == 1:
                # 只有「日期目录/组名」两级（组名即 20261204-xxx），保留；如果只有日期则保留日期
                pass
        else:
            group = '/'.join(segs[:2])
        rule = ignored_rule(p)
        rows.append([i, p, size, group, rule, note_of(p, group, rule)])
    # 按大小降序重排（大在前），排名 = 第几名；序号保留原字典序编号
    rows.sort(key=lambda r: (-r[2], r[1]))
    out = []
    for rank, r in enumerate(rows, 1):
        out.append([rank] + r)
    return out


def write_xlsx(rows):
    wb = Workbook()
    ws = wb.active
    ws.title = '未跟踪PNG清单'

    head_font = Font(color='FFFFFF', bold=True, size=11)
    head_fill = PatternFill('solid', fgColor='4472C4')
    thin = Side(style='thin', color='B0B0B0')
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    center = Alignment(horizontal='center', vertical='center', wrap_text=True)
    wrap = Alignment(wrap_text=True, vertical='center')
    right = Alignment(horizontal='right', vertical='center')

    ws.append(HEADERS)
    for c in range(1, len(HEADERS) + 1):
        cell = ws.cell(row=1, column=c)
        cell.font = head_font; cell.fill = head_fill; cell.border = border; cell.alignment = center

    for r in rows:
        ws.append(r)

    n = len(rows)
    total_row = n + 2  # 表头 1 行 + 数据
    ws.cell(row=total_row, column=1, value='合计')
    ws.cell(row=total_row, column=4, value=f'=SUM(D2:D{n + 1})')
    ws.cell(row=total_row, column=7, value=f'=COUNTA(A2:A{n + 1})&" 个文件 · 共 "&TEXT(D{total_row},"#,##0")&" B"')
    for c in range(1, len(HEADERS) + 1):
        cell = ws.cell(row=total_row, column=c)
        cell.font = Font(bold=True, color='2F5597')
        cell.fill = PatternFill('solid', fgColor='D9E2F3')
        cell.border = border
        cell.alignment = right if c == 4 else Alignment(vertical='center')

    note_row = total_row + 1
    note = ('17 个 PNG 全部位于 docs/ 之外，被 .gitignore 忽略，按设计不入库：'
            'archive/ 为历史数据快照与迁移残留（含 sensitive 字段绝不提交），'
            'output-archive/ 为旧 output/ 归档（可重生成）。docs/ 下 13 个 PNG 均已入库。')
    ws.cell(row=note_row, column=1, value='注')
    ws.cell(row=note_row, column=2, value=note)
    ws.cell(row=note_row, column=1).font = Font(color='6B7280', italic=True, size=10)
    ws.cell(row=note_row, column=2).font = Font(color='6B7280', italic=True, size=10)
    ws.merge_cells(start_row=note_row, start_column=2, end_row=note_row, end_column=len(HEADERS))
    ws.cell(row=note_row, column=2).alignment = Alignment(wrap_text=True, vertical='top')

    for r in range(2, total_row):
        for c in range(1, len(HEADERS) + 1):
            cell = ws.cell(row=r, column=c)
            cell.border = border
            if c in (1, 2):
                cell.alignment = center
            elif c == 4:
                cell.alignment = right; cell.number_format = '#,##0'
            else:
                cell.alignment = wrap

    for col, w in zip('ABCDEFG', [6, 6, 78, 11, 40, 20, 40]):
        ws.column_dimensions[col].width = w
    ws.freeze_panes = 'A2'
    ws.auto_filter.ref = f'A1:{get_column_letter(len(HEADERS))}{n + 1}'
    wb.calculation.fullCalcOnLoad = True
    wb.save(OUT_XLSX)


def write_csv(rows):
    with open(OUT_CSV, 'w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f, lineterminator='\r\n', quoting=csv.QUOTE_MINIMAL)
        w.writerow(HEADERS)
        for r in rows:
            w.writerow(r)


def write_txt(rows):
    with open(OUT_TXT, 'w', encoding='utf-8', newline='\r\n') as f:
        f.write('\t'.join(HEADERS) + '\n')
        for r in rows:
            f.write('\t'.join(str(x) for x in r) + '\n')
        f.write('\t'.join(['合计', '', '', str(sum(r[3] for r in rows)), '', '', str(len(rows)) + ' 个文件']) + '\n')


def main():
    rows = collect()
    assert len(rows) == 17, f'期望 17 个未跟踪 PNG，实际 {len(rows)}'
    write_xlsx(rows)
    write_csv(rows)
    write_txt(rows)
    total = sum(r[3] for r in rows)
    print(f'saved: {os.path.basename(OUT_XLSX)} / {os.path.basename(OUT_CSV)} / {os.path.basename(OUT_TXT)}')
    print(f'rows={len(rows)} total_bytes={total}')


if __name__ == '__main__':
    main()
