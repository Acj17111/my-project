# -*- coding: utf-8 -*-
"""生成《PostgreSQL自启动任务与阻塞问题跟进表.xlsx》

覆盖「这个」的两种指向：
- Sheet1「阻塞问题跟进表」：上一轮整理的 9 项 S2/S4 阻塞问题清单
- Sheet2「S0-S5任务跟进表」：此前整理的 27 条 S0–S5 任务清单（从既有汇总表读回）

两张数据表共用同一套 12 列表头与格式；负责人 / 计划开始时间 / 计划完成时间
在源内容中均无明确姓名与日期，统一标注「待定」，并按「计划完成时间」排序
（全部为待定时退化为 等级/阶段 → 编号 的稳定次序）。
"""
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.formatting.rule import CellIsRule
from openpyxl.utils import get_column_letter

SRC = r"D:/workbuddy/2026-11-13-19-31-51/PostgreSQL自启动S0-S5任务分组汇总表.xlsx"
OUT = r"D:/workbuddy/2026-11-13-19-31-51/PostgreSQL自启动任务与阻塞问题跟进表.xlsx"

HEADERS = ["序号", "事项编号", "任务名称", "分类 / 阶段", "等级 / 优先级",
           "负责人", "计划开始时间", "计划完成时间", "状态",
           "涉及相关方 / 建议主责", "事项说明（具体表现 / 任务说明）",
           "期望解决方向 / 验收要点"]

GREEN, DARK, MUTED, WHITE = "2F9E6F", "1F2937", "5B6572", "FFFFFF"
GRID, TOFILL, TITLE_BG = "D9DEE5", "FFFEF5", "EAF3EE"
STAGE_FILL = {"S0": "E3F0FF", "S1": "E7F5E9", "S2": "FFF2E0",
              "S3": "F1E9FB", "S4": "E2F4F4", "S5": "FCE9E9"}
LEVEL_FILL = {"P0 阻断级": "FADBD8", "P1 高": "FDEBD0", "P2 中": "FCF3CF",
              "高": "FADBD8", "中": "FCF3CF", "低": "E7F5E9"}
thin = Side(style="thin", color=GRID)
medium = Side(style="medium", color=GREEN)
BORDER_ALL = Border(left=thin, right=thin, top=thin, bottom=thin)
FONT_BODY = Font(name="微软雅黑", size=10, color=DARK)
FONT_HEAD = Font(name="微软雅黑", size=11, bold=True, color=WHITE)

# ---------------------------------------------------------------------
# Sheet1 数据：9 项 S2 / S4 阻塞问题（源自上一轮《问题清单》）
# 字段: 编号, 任务名称, 阶段, 等级, 相关方, 具体表现, 期望解决方向
# ---------------------------------------------------------------------
BLOCKERS = [
    ("S2-1", "会话权限与服务修改被拦截", "S2", "P0 阻断级",
     "系统管理员（允许修改服务的管理员会话）、Windows SCM、服务身份 NT AUTHORITY\\NetworkService 与 C:\\pgsql\\data 权限、脚本维护人",
     "Set-Service / sc.exe failure / Start-Service 在当前会话被安全策略与程序黑名单拒绝；postgresql-17 仍 Stopped / Manual，S2 的 A→B→C→D 一次都没执行。",
     "在合规管理员会话内按 S0→S1→S2 顺序一次调用 configure-pg-autostart.ps1 -AllowStopManualInstance -Confirm；不绕过黑名单、不手工单步改服务。"),
    ("S4-1", "真实 Restart-Computer 未进行", "S4", "P0 阻断级",
     "系统管理员、维护窗口审批人、业务方（接受短暂中断）、SCM、8300 后端",
     "未做真实系统重启，也没有「重启后未手工 pg_ctl start」的留证；现有验证均为会话内 -VerifyOnly / 健康检查，只证明「当前可用」，不证明「开机自启」。",
     "S2 与 S3 通过后在维护窗口执行真实重启；重启后不手工 pg_ctl start，记录「未手工干预」证据，再进入 S5 验收。"),
    ("S4-2", "S2 未达成即排重启窗口（顺序依赖）", "S4", "P0 阻断级",
     "脚本维护人、系统管理员、运维验收人（S3 结论）、维护窗口审批人",
     "S2 尚未取得 Auto / Running + 5432 属主 postgres.exe + pg_isready 返回 0；此时重启必然失败，且会把「配置未做」误判为「自启动不生效」。",
     "把 S2 出口状态设为 S4 硬准入条件，未达标不排窗口；避免假阴性结论触发不必要回滚。"),
    ("S2-2", "A→B→C→D 被手工拆分的风险", "S2", "P1 高",
     "脚本维护人、系统管理员、S1 演练结论提供方",
     "单独执行 Set-Service / sc.exe failure、跳过 -Confirm、或把 pg_ctl stop 与 Start-Service 拆到不同会话，会绕过 R03 身份校验、R05/R06 误停保护、R09/R10 原值备份、R14 逆序回滚，易留下半完成态。",
     "S2 只做一次调用并逐项 -Confirm；把补做清单的「禁止手工拆分」列为执行前确认项。"),
    ("S2-3", "手工 PG 实例与 SCM 实例冲突", "S2", "P1 高",
     "系统管理员、PG 实例 / 5432 端口属主、后台任务调度、ensure-backend.ps1 的 GUARD=ABORT_PG_DOWN 维护人",
     "5432 曾由手工 pg_ctl start && sleep 3600 保活实例占用（PID 18528），SCM 服务却 Stopped；直接 Start-Service 会争用数据目录与端口。后台保活任务 nq6iBK 已结束，环境时有时无。",
     "S0 先采集端口属主基线；S2 由脚本条件触发 A 步骤（-AllowStopManualInstance + PID/端口归属校验），不手工 pg_ctl stop；S4 重启后不手工拉起 PG。"),
    ("S4-4", "会话级保活导致基线不稳定", "S4", "P1 高",
     "后台任务调度方、会话生命周期管理方、后端负责人、尚未注册的 P3 守护、运维验收人",
     "保活任务到期即 5432 停止，登录 / 写入 / 合同 / AI 接口一律 500，而 /api/health 仍返回 200，形成「进程活着但服务不可用」误判；有监听 ≠ 已持久化。",
     "G0 闭环后注册 P3 DecorCloudBackendGuard，再进 P4 备份 / 监控 / 恢复演练；闭环前保留 GUARD 拒绝盲目重启，不以「现在能连上」判定恢复。"),
    ("S2-4", "S1 回滚演练与故障注入未完成", "S2", "P2 中",
     "脚本维护人、管理员会话操作人、Invoke-Rollback 与原值备份",
     "未取得「-Confirm 选 N → 退出码 1、服务回到 Manual / Stopped」及 S1b 脚本副本 INJECTED FAILURE 双项逆序回滚的演练证据，S2 中途失败时无法证明能恢复原状。",
     "S2 之前先跑 S1 拒绝路径、再跑 S1b 副本注入，确认状态复位并留证后才放行 S2。"),
    ("S2-5", "原值 / 恢复策略备份依赖 sc.exe", "S2", "P2 中",
     "脚本维护人、sc.exe qc/qfailure、Invoke-Native、会话黑名单策略管理方",
     "-WhatIf 已改为纯预览（不调用外部程序、显式 Write-WhatIf），但 Set-Service 原值与 sc.exe qfailure 原策略需在真实执行时采集；若管理员会话仍禁用 sc.exe，R10 回滚依据缺失。",
     "在允许 sc.exe 的会话执行，确认 Get-OriginalFailureRecovery 成功后再进入 B/C；否则暂停 S2 并补充等价采集方案。"),
    ("S4-3", "8300 未服务化导致验收假阴性", "S4", "P2 中",
     "后端负责人、8300 进程、ensure-backend.ps1 维护人、运维验收人",
     "8300 未注册为 Windows 服务，重启后不会自动恢复；-VerifyOnly 与 ensure-backend.ps1 探测 8300 时会因 health 不可达误判 PG 验收失败（/api/health 本身不验证数据库）。",
     "重启后按「确认 PG 由 SCM 拉起 → 手工拉起 8300 → 运行 S5」顺序分别留证；长期在 P3 中将 8300 纳入守护或服务化。"),
]

# ---------------------------------------------------------------------
# Sheet2 数据：27 条 S0–S5 任务（从既有汇总表读回，不编造）
# ---------------------------------------------------------------------
src_wb = openpyxl.load_workbook(SRC, data_only=True)
src_ws = src_wb["任务分组清单"]
TASKS = []
for r in range(2, 29):
    TASKS.append({
        "id": src_ws.cell(r, 3).value,
        "name": src_ws.cell(r, 4).value,
        "stage": src_ws.cell(r, 2).value,
        "prio": src_ws.cell(r, 9).value,
        "status": src_ws.cell(r, 8).value,
        "role": src_ws.cell(r, 6).value,
        "desc": src_ws.cell(r, 5).value,
        "accept": src_ws.cell(r, 11).value,
    })
assert len(TASKS) == 27

# ---------------------------------------------------------------------
# 构造两张数据表的行（统一 12 列）；主排序键 = 计划完成时间（H 列）
# ---------------------------------------------------------------------
rows_blockers = []
for i, (bid, name, stage, level, party, desc, direction) in enumerate(BLOCKERS, start=1):
    rows_blockers.append([
        i, bid, name, stage, level, "待定", "待定", "待定", "未开始",
        party, desc, direction])

rows_tasks = []
for i, t in enumerate(TASKS, start=1):
    rows_tasks.append([
        i, t["id"], t["name"], t["stage"], t["prio"], "待定", "待定", "待定",
        t["status"], t["role"], t["desc"], t["accept"]])

# 按「计划完成时间」为主键排序；全部为「待定」时退化为 等级/阶段 → 编号 稳定次序
LEVEL_ORDER = {"P0 阻断级": 0, "P1 高": 1, "P2 中": 2,
               "高": 0, "中": 1, "低": 2}
STAGE_ORDER = {s: i for i, s in enumerate(["S0", "S1", "S2", "S3", "S4", "S5"])}


def make_sort_key(mode):
    """两张表主排序键均为 H 列（计划完成时间）；全部待定时用不同次键保持稳定次序。"""
    def key(row):
        planned = row[7]
        base = (planned != "待定", str(planned))
        if mode == "blocker":
            # 阻塞表：P0→P1→P2，组内按阶段 + 编号
            return base + (LEVEL_ORDER.get(row[4], 9),
                           STAGE_ORDER.get(row[3], 9), row[1])
        # 任务表：S0→S5 阶段升序 + 事项编号升序
        return base + (STAGE_ORDER.get(row[3], 9), row[1],
                       LEVEL_ORDER.get(row[4], 9))
    return key


rows_blockers.sort(key=make_sort_key("blocker"))
rows_tasks.sort(key=make_sort_key("task"))
for idx, row in enumerate(rows_blockers, start=1):
    row[0] = idx
for idx, row in enumerate(rows_tasks, start=1):
    row[0] = idx

WIDTHS = {"A": 8, "B": 12, "C": 34, "D": 12, "E": 15, "F": 12,
          "G": 16, "H": 16, "I": 12, "J": 34, "K": 54, "L": 58}


def build_sheet(wb, title, rows, level_choices, note_text):
    ws = wb.create_sheet(title)
    ws.sheet_view.showGridLines = False
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.print_title_rows = "1:1"

    for c, h in enumerate(HEADERS, start=1):
        cell = ws.cell(row=1, column=c, value=h)
        cell.fill = PatternFill("solid", fgColor=GREEN)
        cell.font = FONT_HEAD
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = BORDER_ALL
    ws.row_dimensions[1].height = 32

    prev_group = None
    for i, row in enumerate(rows, start=2):
        group = row[3] if title == "S0-S5任务跟进表" else row[4]
        top = medium if group != prev_group else thin
        for c, v in enumerate(row, start=1):
            cell = ws.cell(row=i, column=c, value=v)
            cell.font = FONT_BODY
            cell.border = Border(left=thin, right=thin, top=top, bottom=thin)
            cell.alignment = Alignment(
                horizontal="left" if c in (3, 10, 11, 12) else "center",
                vertical="center", wrap_text=c in (3, 10, 11, 12))
            if c in (6, 7, 8):
                cell.fill = PatternFill("solid", fgColor=TOFILL)
                cell.font = Font(name="微软雅黑", size=10, bold=True, color="9C6500")
            elif c == 4:
                cell.fill = PatternFill("solid", fgColor=STAGE_FILL.get(v, WHITE))
            elif c == 5:
                cell.fill = PatternFill("solid", fgColor=LEVEL_FILL.get(v, WHITE))
                cell.font = Font(name="微软雅黑", size=10, bold=True, color=DARK)
        ws.row_dimensions[i].height = 62
        prev_group = group

    last = len(rows) + 1
    for col, w in WIDTHS.items():
        ws.column_dimensions[col].width = w
    ws.auto_filter.ref = f"A1:L{last}"
    ws.freeze_panes = "D2"

    dv_status = DataValidation(type="list",
                               formula1='"未开始,进行中,已完成,阻塞,不适用"',
                               allow_blank=True)
    dv_status.error = "请选择：未开始 / 进行中 / 已完成 / 阻塞 / 不适用"
    dv_status.showErrorMessage = True
    dv_level = DataValidation(type="list", formula1='"' + ",".join(level_choices) + '"',
                              allow_blank=True)
    dv_owner = DataValidation(type="custom", formula1='OR(F2="待定",LEN(F2)>0)',
                              allow_blank=True)
    dv_owner.promptTitle = "负责人填写规则"
    dv_owner.prompt = "填真实姓名；未指派请保留「待定」，不要填角色占位。"
    dv_owner.showInputMessage = True
    dv_date = DataValidation(type="custom", formula1='OR(G2="待定",ISNUMBER(G2))',
                             allow_blank=True)
    dv_date.promptTitle = "计划时间填写规则"
    dv_date.prompt = "填 yyyy-mm-dd 真实日期；未排期请保留「待定」。"
    dv_date.showInputMessage = True
    for dv, rng in ((dv_status, f"I2:I{last}"), (dv_level, f"E2:E{last}"),
                    (dv_owner, f"F2:F{last}"), (dv_date, f"G2:H{last}")):
        ws.add_data_validation(dv)
        dv.add(rng)

    for val, bg, fg in (("已完成", "C6EFCE", "006100"),
                        ("进行中", "FFEB9C", "9C6500"),
                        ("阻塞", "FFC7CE", "9C0006"),
                        ("未开始", "EDEFF2", "5B6572")):
        ws.conditional_formatting.add(f"I2:I{last}", CellIsRule(
            operator="equal", formula=[f'"{val}"'],
            fill=PatternFill("solid", fgColor=bg),
            font=Font(name="微软雅黑", size=10, color=fg)))
    ws.protection.sheet = False
    return ws, last


wb = openpyxl.Workbook()
wb.remove(wb.active)
ws1, last1 = build_sheet(wb, "阻塞问题跟进表", rows_blockers,
                         ["P0 阻断级", "P1 高", "P2 中"], "")
ws2, last2 = build_sheet(wb, "S0-S5任务跟进表", rows_tasks,
                         ["高", "中", "低"], "")

# ---------------------------------------------------------------------
# Sheet3 填写说明
# ---------------------------------------------------------------------
wi = wb.create_sheet("填写说明")
wi.sheet_view.showGridLines = False
for col, w in {"A": 16, "B": 14, "C": 44, "D": 34, "E": 14, "F": 14,
               "G": 14, "H": 14, "I": 14, "J": 20, "K": 30, "L": 30}.items():
    wi.column_dimensions[col].width = w


def section(row, text):
    wi.merge_cells(start_row=row, start_column=1, end_row=row, end_column=12)
    for c in range(1, 13):
        wi.cell(row=row, column=c).fill = PatternFill("solid", fgColor=GREEN)
    cell = wi.cell(row=row, column=1, value=text)
    cell.font = FONT_HEAD
    cell.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    wi.row_dimensions[row].height = 26


def note(row, text, height=26, bold=False):
    wi.merge_cells(start_row=row, start_column=1, end_row=row, end_column=12)
    cell = wi.cell(row=row, column=1, value=text)
    cell.font = Font(name="微软雅黑", size=10, bold=bold, color=DARK if bold else MUTED)
    cell.alignment = Alignment(horizontal="left", vertical="center",
                               wrap_text=True, indent=1)
    wi.row_dimensions[row].height = height


section(1, "一、各列填写规则（两张数据表共用同一套 12 列表头）")
rule_hdr = ["列名", "是否预填", "填写规则", "示例 / 取值"]
for c, h in enumerate(rule_hdr, start=1):
    cell = wi.cell(row=2, column=c, value=h)
    cell.fill = PatternFill("solid", fgColor=STAGE_FILL["S0"])
    cell.font = Font(name="微软雅黑", size=10, bold=True, color=DARK)
    cell.alignment = Alignment(horizontal="center", vertical="center")
    cell.border = BORDER_ALL
wi.row_dimensions[2].height = 24

RULES = [
    ("序号", "已预填", "按当前排序连续编号；重排后可重新连续编号", "1、2、3 …"),
    ("事项编号", "已预填", "沿用源清单编号，不改写，便于回溯原文", "S2-1 / S0-01"),
    ("任务名称", "已预填", "沿用源清单原名；如需细化可在事项说明中补充", "真实 Restart-Computer 未进行"),
    ("分类 / 阶段", "已预填", "S2 / S4 阻塞项填阶段；27 条任务填 S0–S5；可按此列筛选", "S2、S4、S0 … S5"),
    ("等级 / 优先级", "已预填", "阻塞表：P0 阻断级 / P1 高 / P2 中；任务表：高 / 中 / 低；均为下拉", "P0 阻断级、高"),
    ("负责人", "待定", "填真实姓名；未指派一律保留「待定」，不要填角色占位", "张工 / 待定"),
    ("计划开始时间", "待定", "填 yyyy-mm-dd 真实日期；未排期保留「待定」", "2026-12-05 / 待定"),
    ("计划完成时间", "待定", "填 yyyy-mm-dd 真实日期；本列为主排序键，回填后按本列升序重排", "2026-12-07 / 待定"),
    ("状态", "已预填", "统一「未开始」；下拉可选 进行中 / 已完成 / 阻塞 / 不适用，条件格式自动上色", "未开始"),
    ("涉及相关方 / 建议主责", "已预填", "源内容中的角色清单，仅供认领参考，不等于已指派负责人", "系统管理员、脚本维护人"),
    ("事项说明（具体表现 / 任务说明）", "已预填", "阻塞表为具体表现，任务表为任务说明；原文保留", "—"),
    ("期望解决方向 / 验收要点", "已预填", "阻塞表为解决方向，任务表为关键命令 / 验收；原文保留", "—"),
]
for i, rowdata in enumerate(RULES, start=3):
    for c, v in enumerate(rowdata, start=1):
        cell = wi.cell(row=i, column=c, value=v)
        cell.font = FONT_BODY
        cell.alignment = Alignment(horizontal="left" if c in (3, 4) else "center",
                                   vertical="center", wrap_text=c in (3, 4))
        cell.border = BORDER_ALL
        if c == 1:
            cell.fill = PatternFill("solid", fgColor=STAGE_FILL["S2"])
    wi.row_dimensions[i].height = 32

section(16, "二、「待定」标注规则与排序规则")
note(17, "待定规则：源内容只给出「涉及相关方 / 建议主责」这类角色，没有明确指定负责人姓名；"
         "也没有任何计划开始或完成日期。因此 F / G / H 三列共 36×3 = 108 个单元格全部标注「待定」，"
         "不编造人名、不编造日期。角色信息保留在 J 列供认领，认领后再把 F 列改为真实姓名。", 34)
note(18, "排序规则：以 H「计划完成时间」为主排序键。当前该列全部为「待定」，主排序键无区分度，"
         "因此退化为稳定次序——阻塞表按 P0→P1→P2，任务表按 S0→S5 阶段升序 + 事项编号升序。"
         "两张表均已按此排好，且未插入空行 / 小计行 / 合并单元格。", 34)
note(19, "回填后重排：把「待定」替换为 yyyy-mm-dd 真实日期后，选中数据区按 H 列升序重排即可；"
         "Excel 中文本「待定」会排在日期之后，尚未排期的行自动集中到末尾。请整行选中 A:L 再排序，"
         "或使用筛选下拉排序，勿只选单列。", 32, bold=True)

section(21, "三、跟进进度（公式自动统计，勿手工改动数值）")
prog_hdr = ["统计项", "数值", "口径"]
for c, h in enumerate(prog_hdr, start=1):
    cell = wi.cell(row=22, column=c, value=h)
    cell.fill = PatternFill("solid", fgColor=STAGE_FILL["S0"])
    cell.font = Font(name="微软雅黑", size=10, bold=True, color=DARK)
    cell.alignment = Alignment(horizontal="center", vertical="center")
    cell.border = BORDER_ALL
wi.row_dimensions[22].height = 24

PROG = [
    ("S2 / S4 阻塞问题数", "=COUNTA('阻塞问题跟进表'!$B$2:$B$10)", "Sheet1 事项编号非空计数"),
    ("S0–S5 任务数", "=COUNTA('S0-S5任务跟进表'!$B$2:$B$28)", "Sheet2 事项编号非空计数"),
    ("合计跟进事项数", "=SUM(B23:B24)", "9 + 27"),
    ("负责人仍为「待定」", '=COUNTIF(\'阻塞问题跟进表\'!$F$2:$F$10,"待定")'
     '+COUNTIF(\'S0-S5任务跟进表\'!$F$2:$F$28,"待定")', "两表 F 列待定计数"),
    ("计划完成时间仍为「待定」", '=COUNTIF(\'阻塞问题跟进表\'!$H$2:$H$10,"待定")'
     '+COUNTIF(\'S0-S5任务跟进表\'!$H$2:$H$28,"待定")', "两表 H 列待定计数"),
    ("已指定负责人", "=B25-B26", "合计 - 待定"),
    ("负责人指派率", "=IF(B25=0,0,B28/B25)", "已指定 / 合计"),
]
for i, (label, formula, desc) in enumerate(PROG, start=23):
    wi.cell(row=i, column=1, value=label)
    wi.cell(row=i, column=2, value=formula)
    wi.cell(row=i, column=3, value=desc)
    for c in range(1, 4):
        cell = wi.cell(row=i, column=c)
        cell.font = FONT_BODY
        cell.alignment = Alignment(horizontal="left" if c != 2 else "center",
                                   vertical="center", wrap_text=c == 3)
        cell.border = BORDER_ALL
    wi.row_dimensions[i].height = 24
wi.cell(row=29, column=2).number_format = "0.0%"

section(31, "四、统一放行条件与边界声明")
note(32, "放行条件：P0 三项全部消解 → S2 一次调用完成 A→D → S3 业务验证通过（登录 200、取 token、"
         "/api/groups 30 条）→ S4 真实重启且不手工干预 → S5 -VerifyOnly 退出码 0 且 pg.log / SCM 事件复核通过，"
         "方可判定 G0 闭环；闭环后依次放行 P3 → 4A → 阶段 2/3 → P4。", 36)
note(33, "数据来源：Sheet1 取自上一轮《S2 / S4 阻塞问题清单》（9 项）；Sheet2 从既有"
         "《PostgreSQL自启动S0-S5任务分组汇总表.xlsx》读回 27 条原文，未改写任务名称与说明。", 30)
note(34, "边界声明：截至 2026-12-03 21:28，postgresql-17 仍 Stopped / Manual，S2 的 A→B→C→D 未执行，"
         "S4 真实重启未进行，G0 未闭环，P3 / P4 / 4A 均不得放行。本工作簿为跟进载体，"
         "填写负责人与计划时间不等于变更已执行；本轮未执行任何系统变更。", 34)

wb.save(OUT)
print("SAVED:", OUT)
print("Sheet1 阻塞问题:", len(rows_blockers), "行, 筛选", ws1.auto_filter.ref)
print("Sheet2 S0-S5任务:", len(rows_tasks), "行, 筛选", ws2.auto_filter.ref)
print("F/G/H 待定计数:", sum(1 for r in rows_blockers + rows_tasks
                            for c in (5, 6, 7) if r[c] == "待定"))
