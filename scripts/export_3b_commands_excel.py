#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
从 3b 操作手册抽取命令清单，生成结构化 Excel。

设计要点
--------
1. **命令原文完整保留**：代码块内容逐行原样写入，不裁剪、不改写。
   多行命令（如 python3 -c "..." 跨行）整块保留在同一个单元格，靠 wrap_text 显示。
2. **统一表头**：序号 / 阶段 / 命令名称 / 命令内容 / 作用 / 执行位置 / 运行前提 / 预期输出 / 备注
3. **顺序与手册一致**：按代码块在 md 中的出现顺序编号，不重排。
4. **两个工作表**：
   - 「命令清单」  20 条可执行命令
   - 「输出示例」  4 段 text 块（预期输出，非命令，单独放便于对照）

用法
----
    python3 scripts/export_3b_commands_excel.py
"""

import io
import os
import re

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

SRC = 'docs/操作手册_三件套时效性验证3b_20261209_v1.md'
OUT = 'output/三件套时效性验证3b_命令清单_20261209_v1.xlsx'

# 手工标注：键为代码块起始行号，值为该命令的元信息。
# 自动从 md 提取的标题不够精确（如「运行前提」下有多条不同用途的命令），
# 故逐条人工核定名称、作用与前提。
META = {
    35: dict(
        stage='0 前提',
        name='进入项目根目录',
        purpose='切换到项目根目录，后续所有命令都以此为基准',
        location='任意位置（本命令自身负责切换）',
        pre='无',
        expect='无输出',
        note='项目根为 D:\\workbuddy\\2026-11-13-19-31-51',
    ),
    44: dict(
        stage='0 前提',
        name='确认工作区干净',
        purpose='确认无未提交改动，避免「版本库干净度」这项 FAIL 混入',
        location='项目根目录',
        pre='已进入项目根',
        expect='git status 无输出；体检结论 PASS，三件套时效性为 ✓',
        note='有输出则先 git stash 或提交，否则后续判断会被干扰',
    ),
    60: dict(
        stage='1 记录基线',
        name='查看三件套时间戳',
        purpose='记录当前 md/docx/pdf 的修改时间，作为基线',
        location='项目根目录',
        pre='工作区干净',
        expect='三行输出，md 时间早于或等于 docx/pdf',
        note='若 md 已是最新，说明上次实验未还原，先跳到步骤 6 恢复',
    ),
    86: dict(
        stage='2 备份',
        name='备份源文件',
        purpose='把源 md 复制到 output/3b_backup，作为安全网',
        location='项目根目录',
        pre='已完成步骤 1',
        expect='无输出',
        note='output/ 在 .gitignore 内，不污染版本库',
    ),
    95: dict(
        stage='2 备份',
        name='验证备份成功',
        purpose='确认备份文件存在且大小正常',
        location='项目根目录',
        pre='已执行备份命令',
        expect='能看到判据规则_盖章版判定_20261208_v6.md，约 6364 字节',
        note='字节数不是关键，存在即可；失败时后续改坏了还能从这里恢复',
    ),
    109: dict(
        stage='3 触发 FAIL',
        name='制造交付件过期',
        purpose='把源 md 的修改时间改到 docx/pdf 之后，触发时效性 FAIL',
        location='项目根目录',
        pre='备份完成',
        expect='sleep 无输出；touch 无输出',
        note='用 touch 只改 mtime 不改内容，git status 保持干净，失败数稳定为 1',
    ),
    125: dict(
        stage='3 触发 FAIL',
        name='验证触发成功',
        purpose='确认 md 比 docx 新的秒数已超过 2 秒阈值',
        location='项目根目录',
        pre='已执行 touch',
        expect='md 比 docx 新 3.x 秒 + 触发条件满足',
        note='阈值是代码里的 2 秒容差，差小于等于 2 秒不报',
    ),
    146: dict(
        stage='4 确认 FAIL',
        name='只查看目标项',
        purpose='只过滤出「三件套时效性」与总结论两行，避免其它输出干扰',
        location='项目根目录',
        pre='已触发过期',
        expect='✗ 三件套时效性 ... 2 个交付件早于源 md ...（早 N 秒）；结论：FAIL ... 失败 1',
        note='--no-save 表示不写留档；此处失败数应为 1',
    ),
    168: dict(
        stage='4 确认 FAIL',
        name='确认退出码为 1',
        purpose='验证 CLI 退出码随 FAIL 变为 1，供 CI 判断用',
        location='项目根目录',
        pre='已触发过期',
        expect='退出码=1',
        note='/dev/null 丢弃 stdout，只看退出码',
    ),
    176: dict(
        stage='4 确认 FAIL',
        name='查看完整输出与修复建议',
        purpose='带出失败行下方的修复提示（└ 开头那行）',
        location='项目根目录',
        pre='已触发过期',
        expect='失败行 + 下一行为修复建议（md 改过但 docx/pdf 未重生成）',
        note='-A1 表示连同后 1 行一起输出',
    ),
    192: dict(
        stage='5 定位原因',
        name='判断是真过期还是只改时间',
        purpose='区分「内容真改了」与「只 touch 过 mtime」，决定后续处理',
        location='项目根目录',
        pre='已确认 FAIL',
        expect='空输出 = 内容未变（用 touch 时应为此种）；有 file changed = 内容真改',
        note='本手册用 touch，此处应为空',
    ),
    207: dict(
        stage='5 定位原因',
        name='逐文件核对时间差',
        purpose='列出每个文件的差值并标注 OK / STALE',
        location='项目根目录',
        pre='已确认 FAIL',
        expect='md 自身 OK 差 0；docx 与 pdf 显示 STALE',
        note='OK 与 STALE 由脚本按 2 秒容差判定，与检查器同口径',
    ),
    224: dict(
        stage='5 定位原因',
        name='从留档读取该项结果',
        purpose='从 output/verify/latest.json 读「三件套时效性」的记录',
        location='项目根目录',
        pre='必须先跑一次不带 --no-save 的体检，否则读到的是更早的留档',
        expect='FAIL | 2 个交付件早于源 md：...',
        note='第一行命令的作用是刷新留档；第二条才是读取',
    ),
    248: dict(
        stage='6 恢复',
        name='重建 docx（方案 A）',
        purpose='重新生成 docx，使其时间追上 md',
        location='项目根目录',
        pre='已完成定位',
        expect='缺失 0',
        note='若缺失数大于 0，说明 md 里有裸尖括号被当标签吞掉，需先修 md',
    ),
    254: dict(
        stage='6 恢复',
        name='重建 pdf（方案 A）',
        purpose='重新生成 pdf，使其时间追上 md',
        location='项目根目录',
        pre='docx 已重建',
        expect='生成: docs/判据规则_盖章版判定_20261208_v6.pdf',
        note='第三个参数是 PDF 内页标题',
    ),
    265: dict(
        stage='6 恢复',
        name='直接还原（方案 B）',
        purpose='把 docs/ 下改动还原到 git 版本，丢弃实验痕迹',
        location='项目根目录',
        pre='确认只是 touch，未改内容',
        expect='无输出',
        note='若用 echo 追加过内容，此命令会一并丢掉，那本就是实验垃圾',
    ),
    273: dict(
        stage='6 恢复',
        name='恢复后验证',
        purpose='确认时效性检查已回到 PASS',
        location='项目根目录',
        pre='已执行恢复（方案 A 或 B）',
        expect='✓ 三件套时效性　172 个交付件均不早于源 md；结论：PASS　16 项检查　失败 0',
        note='若仍 FAIL，回到步骤 5 重新定位',
    ),
    288: dict(
        stage='7 清理',
        name='删除备份目录',
        purpose='清理步骤 2 建立的临时备份',
        location='项目根目录',
        pre='已确认恢复成功',
        expect='无输出',
        note='备份删了就没了；但此时实验已结束，源文件在 git 里有版本，不影响恢复',
    ),
    297: dict(
        stage='7 清理',
        name='还原重建产生的改动',
        purpose='方案 A 重建会让 docx/pdf 字节变化，还原以避免污染工作区',
        location='项目根目录',
        pre='曾用方案 A 重建过',
        expect='无输出；随后 git status 应干净',
        note='若希望保留重建结果，改用 git add 并提交',
    ),
    306: dict(
        stage='8 速查',
        name='一页速查（整段）',
        purpose='把前面所有步骤串成一段，可直接整段复制执行',
        location='项目根目录',
        pre='无（但建议先读完前面各步）',
        expect='依次输出各步结果，最后回到 PASS',
        note='含注释行（# 开头），复制执行时注释不生效',
    ),
}


def extract_blocks(path):
    """按出现顺序抽取代码块。"""
    s = io.open(path, encoding='utf-8').read()
    lines = s.split('\n')

    blocks = []
    cur_h2, cur_h34 = '', ''
    i = 0
    while i < len(lines):
        ln = lines[i]
        m2 = re.match(r'^##\s+(.*)', ln)
        m34 = re.match(r'^#{3,4}\s+(.*)', ln)
        if m2:
            cur_h2 = m2.group(1).strip()
            cur_h34 = ''
        elif m34:
            cur_h34 = m34.group(1).strip()

        if ln.strip().startswith('```'):
            lang = ln.strip()[3:].strip()
            j = i + 1
            body = []
            while j < len(lines) and not lines[j].strip().startswith('```'):
                body.append(lines[j])
                j += 1
            blocks.append({
                'lang': lang or 'text',
                'body': '\n'.join(body).strip('\n'),
                'h2': cur_h2,
                'h34': cur_h34,
                'line': i + 1,
            })
            i = j + 1
            continue
        i += 1
    return blocks


HEADERS_CMD = ['序号', '阶段', '命令名称', '命令内容', '作用', '执行位置', '运行前提', '预期输出', '备注']
HEADERS_OUT = ['序号', '所属步骤', '输出内容', '说明']

C_HEAD_BG = '1F4E79'
C_HEAD_FG = 'FFFFFF'
C_STRIPE = 'F2F6FA'
C_ALT = 'FFFFFF'


def style_header(ws, ncols):
    for c in range(1, ncols + 1):
        cell = ws.cell(row=1, column=c)
        cell.font = Font(bold=True, color=C_HEAD_FG, size=10.5, name='微软雅黑')
        cell.fill = PatternFill('solid', fgColor=C_HEAD_BG)
        cell.alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)
        cell.border = Border(*([Side(style='thin', color='BFBFBF')] * 4))
    ws.row_dimensions[1].height = 26
    ws.freeze_panes = 'A2'


def main():
    blocks = extract_blocks(SRC)
    cmds = [b for b in blocks if b['lang'] in ('bash', 'sh', 'shell', 'console')]
    outs = [b for b in blocks if b['lang'] not in ('bash', 'sh', 'shell', 'console')]

    wb = Workbook()

    # ── 工作表 1：命令清单 ──────────────────────────────
    ws = wb.active
    ws.title = '命令清单'
    ws.append(HEADERS_CMD)

    for idx, b in enumerate(cmds, 1):
        meta = META.get(b['line'], {})
        ws.append([
            idx,
            meta.get('stage', b['h2']),
            meta.get('name', b['h34'] or f'步骤 {idx}'),
            b['body'],
            meta.get('purpose', ''),
            meta.get('location', '项目根目录'),
            meta.get('pre', ''),
            meta.get('expect', ''),
            meta.get('note', ''),
        ])

    widths = [6, 12, 22, 62, 34, 16, 26, 34, 32]
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    style_header(ws, len(HEADERS_CMD))

    for r in range(2, ws.max_row + 1):
        bg = C_STRIPE if r % 2 == 0 else C_ALT
        for c in range(1, len(HEADERS_CMD) + 1):
            cell = ws.cell(row=r, column=c)
            cell.border = Border(*([Side(style='thin', color='D9D9D9')] * 4))
            cell.fill = PatternFill('solid', fgColor=bg)
            if c == 4:  # 命令内容
                cell.font = Font(name='Consolas', size=9)
                cell.alignment = Alignment(vertical='top', wrap_text=True)
            elif c == 1:
                cell.font = Font(name='微软雅黑', size=10)
                cell.alignment = Alignment(horizontal='center', vertical='center')
            else:
                cell.font = Font(name='微软雅黑', size=9.5)
                cell.alignment = Alignment(vertical='top', wrap_text=True)
        # 行高按命令内容行数估算，最少 30
        nlines = ws.cell(row=r, column=4).value.count('\n') + 1
        ws.row_dimensions[r].height = max(30, min(200, 15 * nlines + 12))

    ws.auto_filter.ref = f'A1:{get_column_letter(len(HEADERS_CMD))}{ws.max_row}'

    # ── 工作表 2：输出示例 ──────────────────────────────
    ws2 = wb.create_sheet('输出示例')
    ws2.append(HEADERS_OUT)
    for idx, b in enumerate(outs, 1):
        step = b['h34'] or b['h2']
        ws2.append([idx, step, b['body'], '预期输出（非命令），用于与实跑结果对照'])
    for i, w in enumerate([6, 28, 88, 34], 1):
        ws2.column_dimensions[get_column_letter(i)].width = w
    style_header(ws2, len(HEADERS_OUT))
    for r in range(2, ws2.max_row + 1):
        for c in range(1, len(HEADERS_OUT) + 1):
            cell = ws2.cell(row=r, column=c)
            cell.border = Border(*([Side(style='thin', color='D9D9D9')] * 4))
            cell.fill = PatternFill('solid', fgColor=C_STRIPE if r % 2 == 0 else C_ALT)
            if c == 3:
                cell.font = Font(name='Consolas', size=9)
                cell.alignment = Alignment(vertical='top', wrap_text=True)
            elif c == 1:
                cell.alignment = Alignment(horizontal='center', vertical='center')
                cell.font = Font(name='微软雅黑', size=10)
            else:
                cell.font = Font(name='微软雅黑', size=9.5)
                cell.alignment = Alignment(vertical='top', wrap_text=True)
        nlines = ws2.cell(row=r, column=3).value.count('\n') + 1
        ws2.row_dimensions[r].height = max(28, min(160, 14 * nlines + 10))

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    wb.save(OUT)
    print(f'已生成: {OUT}')
    print(f'  命令清单: {len(cmds)} 条')
    print(f'  输出示例: {len(outs)} 段')


if __name__ == '__main__':
    main()
