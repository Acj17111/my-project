# -*- coding: utf-8 -*-
"""生成《PostgreSQL自启动-P3P4阶段问题清单.xlsx》"""
import os
from datetime import date
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.formatting.rule import FormulaRule

OUT = r'D:\workbuddy\2026-11-13-19-31-51\PostgreSQL自启动-P3P4阶段问题清单.xlsx'

FONT = '微软雅黑'
HDR_FILL = PatternFill('solid', fgColor='217346')
HDR_FONT = Font(name=FONT, size=10, bold=True, color='FFFFFF')
BODY_FONT = Font(name=FONT, size=10, color='222222')
MUTED_FONT = Font(name=FONT, size=10, color='5F5E5A')
THIN = Side(style='thin', color='D9D9D9')
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
GROUP_TOP = Side(style='medium', color='217346')
PENDING_FILL = PatternFill('solid', fgColor='FFF7E0')
STAGE_FILL = {'P3': PatternFill('solid', fgColor='E6F1FB'),
              'P4': PatternFill('solid', fgColor='EEEDFE')}
SEV_FILL = {'P0 阻断级': PatternFill('solid', fgColor='FCEBEB'),
            'P1 高': PatternFill('solid', fgColor='FAEEDA'),
            'P2 中': PatternFill('solid', fgColor='F1EFE8')}
SEV_FONT = {'P0 阻断级': Font(name=FONT, size=10, bold=True, color='A32D2D'),
            'P1 高': Font(name=FONT, size=10, color='854F0B'),
            'P2 中': Font(name=FONT, size=10, color='5F5E5A')}
STATUS_FILL = {'未解决·阻塞': PatternFill('solid', fgColor='FCEBEB'),
               '未执行·不得放行': PatternFill('solid', fgColor='FAEEDA'),
               '处理中': PatternFill('solid', fgColor='E6F1FB'),
               '已关闭': PatternFill('solid', fgColor='EAF3DE')}
CONC_FILL = {'失败': PatternFill('solid', fgColor='FCEBEB'),
             '未执行': PatternFill('solid', fgColor='FAEEDA'),
             '通过': PatternFill('solid', fgColor='EAF3DE')}
FOUND = date(2026, 12, 3)

# ---------------- 主清单：13 条问题（14 项验证 - 1 项通过） ----------------
# (阶段, 编号, 问题描述, 严重程度, 提出人, 发现日期, 当前状态, 备注,
#  关联验证项, 验证结论, 预期结果, 实际结果)
ISSUES = [
 ('P3','P3-01',
  'G0 出口 6 项判据无一满足：postgresql-17 仍 Stopped / Manual、5432 不通、configure-pg-autostart.ps1 -VerifyOnly 退出码 1（第 266 行 StartMode 断言）、无真实重启记录。按《部署约束清单》1.4「任一项不成立不得注册 P3」，P3 硬前置不成立。',
  'P0 阻断级','待定',FOUND,'未解决·阻塞',
  '来源：《部署约束与遗留风险清单》1.4、上一轮 S2 -VerifyOnly 实测。\n建议提出人角色：系统管理员。\n依赖：S0→S1/S1b→S2→S3→S4→S5 全链。\n放行条件：G0 闭环（含真实重启未手工干预）后方可注册 P3。',
  'P3-01 G0 前置门槛','失败',
  'Auto/Running + 5432 属主 postgres.exe + pg_isready 0 + 真实重启未手工干预 + 登录 200/groups 30 + -VerifyOnly 码 0',
  'Stopped / Manual；5432 NOT LISTENING；-VerifyOnly 码 1（StartMode is Manual）；无真实重启记录'),
 ('P3','P3-02',
  'ensure-backend.ps1 -VerifyOnly 从 P2 出口的 VERIFY=PASS 退化为 VERIFY=FAIL（退出码 1）。5 个布尔中唯一失败项为 PG port 5432 listening: False，其余 4 项（8300 监听 / health / Frontend served / owner PID 19440）均 True。唯一变化是 PG 后台保活任务结束，精确印证「P2 是止血、不是持久化」。',
  'P0 阻断级','待定',FOUND,'未解决·阻塞',
  '来源：《4B运维收尾方案》P2 出口第 135 行、本轮 P3-V 实测。\n建议提出人角色：后端负责人。\n性质：与 P1「外部依赖未就绪」同类，非脚本缺陷；失败集中在数据库层。',
  'P3-02 守护只读体检','失败',
  '5 项全 True → VERIFY=PASS，退出码 0（P2 出口曾达到该状态）',
  '8300 True / health True / Frontend True / owner True(PID 19440) / PG 5432 False → VERIFY=FAIL，退出码 1'),
 ('P3','P3-06',
  '真实系统重启后「未手工干预即自动恢复」未验证：S4 未做，8300 未服务化，重启后不会自动起；该项同时是《4B运维收尾方案》5.4 判定 4B 完成的必要留证。',
  'P0 阻断级','待定',FOUND,'未执行·不得放行',
  '来源：《4B运维收尾方案》4.4 末段、5.4、《部署约束清单》遗留风险第 4 项。\n建议提出人角色：系统管理员。\n性质：属变更类操作，须维护窗口 + G0 闭环；重启后不得手工 pg_ctl start。',
  'P3-06 真实重启自愈','未执行',
  '重启后 8300 与 5432 均自动恢复，且无手工启动记录',
  '未执行；S4 真实重启未进行；8300 未注册为 Windows 服务'),
 ('P3','P3-03',
  '计划任务 DecorCloudBackendGuard 未注册（Get-ScheduledTask 返回 NOT REGISTERED），8300 无开机自启与崩溃自愈能力；需允许修改系统任务的管理员会话，且 G0 未完成前禁止注册。',
  'P1 高','待定',FOUND,'未解决·阻塞',
  '来源：《4B运维收尾方案》4.3/4.4、《部署约束清单》遗留风险第 1 项。\n建议提出人角色：系统管理员。\n依赖：P3-01；出口判据 Get-ScheduledTaskInfo.LastTaskResult=0。',
  'P3-03 计划任务注册','失败',
  '任务存在且 State=Ready，含 AtStartup + 5 分钟重复触发器、RunLevel Highest / SYSTEM',
  'NOT REGISTERED'),
 ('P3','P3-05',
  '故障注入验证未执行：未手工 Stop-Process 掉 8300 后验证 5 分钟内自动恢复；backend/logs 与 guard.log 均不存在。当前 5432 不通时守护必然输出 GUARD=ABORT_PG_DOWN 并拒绝重启后端。',
  'P1 高','待定',FOUND,'未执行·不得放行',
  '来源：《4B运维收尾方案》4.4 故障注入段。\n建议提出人角色：后端负责人。\n性质：属变更类操作；保护分支（脚本 94–100 行）已静态核查存在，不得为「自愈」删除 PG 前置检查。',
  'P3-05 故障注入自愈','未执行',
  '端口 5 分钟内自动恢复、VERIFY=PASS、guard.log 有 Started backend PID / Backend recovered 记录',
  '未执行；backend/logs 不存在、guard.log 不存在；5432 未监听'),
 ('P3','P3-04',
  'Get-ScheduledTaskInfo 的 LastTaskResult 无法取得（任务不存在），P3 出口判据 LastTaskResult=0 连锁失败。',
  'P2 中','待定',FOUND,'未解决·阻塞',
  '来源：《4B运维收尾方案》4.4。\n建议提出人角色：运维验收人。\n依赖：P3-03；属连锁失败，不单独处置。',
  'P3-04 任务执行结果','失败',
  'LastTaskResult = 0',
  '任务不存在，值不可用'),
 ('P4','P4-01',
  'backup-pg.ps1 -VerifyOnly 返回 VERIFY=FAIL、退出码 1：pg_dump/pg_isready 存在、备份父目录存在，但 PG 5432 未监听、PGPASSWORD 未设、pg_isready exit 2 (no response)。对比文档第 230 行当时仅因 PGPASSWORD 未设而 FAIL（5432 还通、pg_isready exit 0），本次又新增 2 项失败，环境进一步退化。',
  'P0 阻断级','待定',FOUND,'未解决·阻塞',
  '来源：《4B运维收尾方案》5.1 第 230 行、本轮 P4-V 实测。\n建议提出人角色：DBA / 运维。\n性质：PGPASSWORD 缺失是文档已注明的按设计提醒，不是脚本缺陷；5432 不通才是新增阻断。',
  'P4-01 备份只读预检','失败',
  'VERIFY=PASS 退出码 0；工具齐、5432 监听、父目录存在、PGPASSWORD 已设、pg_isready exit 0',
  'pg_dump True / pg_isready True / 父目录 True；5432 False、PGPASSWORD False、pg_isready exit 2 → VERIFY=FAIL，退出码 1'),
 ('P4','P4-06',
  '最终验收清单 8 项逐条留证无一达标：第 1 项 PG 失败、第 2 项守护失败、第 3 项业务仅 health/首页/SPA/静态资源/API 404 可用（login/groups 因 5432 不通不可用）、第 5–6 项失败、第 7–8 项未执行；上游 G0/P3 全断，验收无法启动。',
  'P0 阻断级','待定',FOUND,'未解决·阻塞',
  '来源：《4B运维收尾方案》5.3 / 5.4。\n建议提出人角色：运维验收人。\n注：第 4 项回归测试历史 21/21 通过，本轮未重跑，不重复计入问题。',
  'P4-06 最终验收 8 项','失败',
  '8 项全通过，其中第 1、2 项必须含真实重启后未手工干预记录',
  '第 1/2/5/6 项失败、第 3 项部分失败、第 7/8 项未执行；4B 完成判据不成立'),
 ('P4','P4-02',
  '未生成任何实际备份产物：备份目录 C:\\Users\\Administrator\\Documents\\Trae-CN\\backups 不存在、decor_cloud_*.sql 文件 0 个，无可恢复的数据基线。',
  'P1 高','待定',FOUND,'未解决·阻塞',
  '来源：《4B运维收尾方案》5.1、《部署约束清单》遗留风险第 2 项。\n建议提出人角色：DBA / 运维。\n已排除：pg_dump.exe / psql.exe 均存在，工具链不是瓶颈；缺 PGPASSWORD + 5432 就绪。',
  'P4-02 实际备份产物','失败',
  'BACKUP_OK + decor_cloud_<时间戳>.sql 且大小 > 1 KB',
  'BackupDir 不存在，备份文件 0 个；实际 pg_dump 未执行'),
 ('P4','P4-04',
  '每日 02:00 备份计划任务未注册：只读枚举仅见系统自带任务（MareBackup / Backup / BackupNonMaintenance / RegIdleBackup），无指向 backup-pg.ps1 -RetentionDays 14 的 DecorCloud 备份任务。',
  'P1 高','待定',FOUND,'未解决·阻塞',
  '来源：《4B运维收尾方案》5.1 末段。\n建议提出人角色：系统管理员。\n约束：PGPASSWORD 须经受保护凭据/任务环境变量提供，不得写入脚本或提交仓库。',
  'P4-04 备份计划任务','失败',
  '存在 Daily -At 02:00 且动作指向 backup-pg.ps1 -RetentionDays 14 的任务',
  '只读枚举无 DecorCloud 备份任务'),
 ('P4','P4-05',
  '监控与日志链路完全空白：backend/logs 目录不存在、guard.log 不存在；C:\\pgsql\\pg.log 末行停在 19:43:36 手工实例 ready，之后无 SCM 启动记录。health 200 不验证数据库，存在「进程活着但服务不可用」误判风险。',
  'P1 高','待定',FOUND,'未解决·阻塞',
  '来源：《4B运维收尾方案》5.2、本轮只读核查。\n建议提出人角色：运维验收人。\n约束：日志中不得记录 PGPASSWORD / JWT_SECRET / e签宝 Secret。',
  'P4-05 监控与日志','失败',
  'guard.log 连续可用、健康检查连续可用、pg.log 无新增启动失败记录',
  'backend/logs 不存在、guard.log 不存在；pg.log 无 SCM 启动记录'),
 ('P4','P4-07',
  '安全前置 4A 未执行：默认口令、开发 JWT_SECRET、数据库凭证均未轮换；.env 仅含 5 个键（未读取任何值），PGPASSWORD 未设置。该项是公网开放前的硬门槛。',
  'P1 高','待定',FOUND,'未执行·不得放行',
  '来源：《部署推进计划》阶段 4A、《4B运维收尾方案》5.3 第 7 项。\n建议提出人角色：项目负责人。\n本轮未读取或输出任何密钥值；公网开放前必须完成轮换。',
  'P4-07 安全前置 4A','未执行',
  '默认口令 / JWT_SECRET / 数据库凭证已轮换，且密钥不入库不入日志',
  '无轮换证据；PGPASSWORD 未设置'),
 ('P4','P4-03',
  '恢复演练未执行：依赖 P4-02 先产出备份；psql.exe 虽存在，但无备份文件可还原至临时库 decor_cloud_restore_test。',
  'P2 中','待定',FOUND,'未执行·不得放行',
  '来源：《4B运维收尾方案》5.1 恢复演练段、《部署约束清单》遗留风险第 3 项。\n建议提出人角色：DBA / 运维。\n依赖：P4-02；属变更类操作，须维护窗口。',
  'P4-03 恢复演练','未执行',
  '备份成功还原至 decor_cloud_restore_test 并 DROP 清理临时库',
  '未执行；无备份文件可还原'),
]

# ---------------- 全量验证对照：14 项（含唯一通过项 P3-07） ----------------
ALL_VERIFY = [
 ('P3','P3-01','核查 G0 出口（Get-Service / 5432 / -VerifyOnly / 重启记录）',
  'Auto/Running + 5432 属主 postgres.exe + pg_isready 0 + 真实重启未手工干预 + 登录 200/groups 30 + -VerifyOnly 码 0',
  'Get-Service postgresql-17；Get-NetTCPConnection -LocalPort 5432；上一轮 S2 验证结论',
  '6 项全满足','Stopped/Manual；5432 不通；-VerifyOnly 码 1；无重启记录','失败','P0 阻断级',
  'G0 未闭环，P3 硬前置不成立，按 1.4 不得注册 P3'),
 ('P3','P3-02','ensure-backend.ps1 -VerifyOnly 只读体检',
  'VERIFY=PASS + 退出码 0，5 个布尔全 True','-VerifyOnly，端口 8300/5432，默认 BackendDir',
  '5 项 True → PASS（P2 出口曾达到）',
  '8300/health/Frontend/owner 均 True；PG 5432 False → VERIFY=FAIL 码 1','失败','P0 阻断级',
  '唯一失败项是 PG 端口；对比 P2 的 PASS，唯一变化是保活任务结束，印证 P2 是止血非持久化'),
 ('P3','P3-03','Get-ScheduledTask -TaskName DecorCloudBackendGuard',
  '任务存在，含 AtStartup + 5 分钟重复触发器、RunLevel Highest/SYSTEM','任务名',
  '已注册且 State=Ready','NOT REGISTERED','失败','P1 高',
  '需管理员会话；G0 未完成前禁止注册'),
 ('P3','P3-04','Get-ScheduledTaskInfo 读取 LastTaskResult','LastTaskResult = 0','同上',
  '0','任务不存在，值不可用','失败','P2 中','依赖 P3-03，属连锁失败'),
 ('P3','P3-05','Start-ScheduledTask + 故障注入（杀 8300 后 ≤5 分钟恢复）',
  '端口自动恢复、VERIFY=PASS、guard.log 有 Started backend PID','8300 PID、guard.log',
  '5 分钟内自愈','未执行；backend/logs 与 guard.log 均不存在','未执行','P1 高',
  '属变更类；5432 不通时守护必然 GUARD=ABORT_PG_DOWN，需维护窗口 + G0 闭环'),
 ('P3','P3-06','真实 Restart-Computer 后未手工干预','重启后 8300 与 5432 均自动恢复且无手工启动记录','系统重启',
  '自动恢复','未执行','未执行','P0 阻断级','S4 未做；8300 未服务化，重启后不会自动起'),
 ('P3','P3-07','静态核查 GUARD=ABORT_PG_DOWN 保护分支',
  '脚本第 94–100 行存在该分支，PG 未监听时拒绝重启后端','脚本源码、5432 状态',
  '分支存在、条件具备','第 94–100 行确有该分支；5432 未监听','通过','P3 观察',
  '唯一通过项（静态）：保护逻辑正确，但此刻若注册守护每轮只会 ABORT 而不拉起后端'),
 ('P4','P4-01','backup-pg.ps1 -VerifyOnly 只读预检',
  'VERIFY=PASS 码 0；工具齐、5432 监听、父目录存在、PGPASSWORD 已设、pg_isready exit 0',
  '-VerifyOnly，默认 BackupDir / -Port 5432','全满足',
  'pg_dump/pg_isready/父目录 True；5432 False、PGPASSWORD False、pg_isready exit 2 → VERIFY=FAIL 码 1','失败','P0 阻断级',
  '两处缺口：PG 未运行 + 口令未提供；对比文档第 230 行当时仅缺口令，现新增 2 项失败'),
 ('P4','P4-02','实际 pg_dump 备份产物','BACKUP_OK + decor_cloud_<时间戳>.sql 且 > 1 KB','-RetentionDays 14、PGPASSWORD',
  '非空备份文件','备份目录不存在，0 个文件','失败','P1 高',
  '需 PGPASSWORD + 5432 就绪；工具链已就绪，不是缺 pg_dump'),
 ('P4','P4-03','恢复演练（临时库还原后 DROP）','还原至 decor_cloud_restore_test 并清理','备份文件、psql.exe',
  '还原成功且清理','未执行','未执行','P2 中','依赖 P4-02；psql.exe 存在但无备份可还原'),
 ('P4','P4-04','每日 02:00 备份计划任务','存在指向 backup-pg.ps1 -RetentionDays 14 的 Daily 任务','计划任务只读枚举',
  '已注册','仅见系统自带任务，无 DecorCloud 备份任务','失败','P1 高',
  '未注册；口令须经受保护凭据提供'),
 ('P4','P4-05','监控与日志（5.2）','guard.log 连续可用、健康检查连续可用、pg.log 无新增启动失败','backend/logs、C:\\pgsql\\pg.log',
  '监控链路就绪','backend/logs 与 guard.log 不存在；pg.log 无 SCM 启动记录','失败','P1 高',
  '监控完全空白；health 200 不验证数据库，易误判'),
 ('P4','P4-06','最终验收清单 8 项逐条留证（5.3/5.4）','8 项全通过，第 1、2 项含真实重启未手工干预记录','5.3 的 8 个验收项',
  '8/8 通过','第 1/2/5/6 项失败、第 3 项部分失败、第 7/8 项未执行；第 4 项历史 21/21 未重跑','失败','P0 阻断级',
  '无一达标；上游 G0/P3 全断，验收无法启动'),
 ('P4','P4-07','安全前置 4A（默认口令 / JWT_SECRET / 数据库凭证轮换）','已轮换且密钥不入库不入日志','.env 键名（未读值）',
  '已完成轮换','无轮换证据；PGPASSWORD 未设置','未执行','P1 高',
  '公网开放前硬门槛；本轮未读取或输出任何密钥值'),
]

HEADERS = ['序号','阶段','问题编号','问题描述','严重程度','提出人','发现日期','当前状态','备注',
           '关联验证项','验证结论','预期结果','实际结果']
V_HEADERS = ['阶段','验证项编号','验证步骤','判定标准','输入数据','预期结果','实际结果',
             '验证结论','严重程度','发现的问题']

SEV_ORDER = {'P0 阻断级': 0, 'P1 高': 1, 'P2 中': 2, 'P3 观察': 3}
STATUS_ORDER = {'未解决·阻塞': 0, '未执行·不得放行': 1, '处理中': 2, '已关闭': 3}
STAGE_ORDER = {'P3': 0, 'P4': 1}


def cw(text, cap=60):
    """按中文 2 字符宽估算列宽"""
    if text is None:
        return 10
    s = str(text).split('\n')[0]
    w = sum(2 if ord(ch) > 127 else 1 for ch in s) + 2
    return min(max(w, 10), cap)


def set_header(ws, headers, ncol, row=1):
    for c, h in enumerate(headers, 1):
        cell = ws.cell(row, c, h)
        cell.fill = HDR_FILL
        cell.font = HDR_FONT
        cell.alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)
        cell.border = BORDER
    ws.row_dimensions[row].height = 30


def style_body(ws, r, ncol, wrap_cols=()):
    for c in range(1, ncol + 1):
        cell = ws.cell(r, c)
        cell.font = BODY_FONT
        cell.border = BORDER
        cell.alignment = Alignment(vertical='top', wrap_text=(c in wrap_cols),
                                   horizontal='center' if c in (1, 2, 3, 5, 6, 7, 8, 11) else 'left')


wb = Workbook()

# ============ Sheet 1: 问题清单 ============
ws = wb.active
ws.title = '问题清单'
set_header(ws, HEADERS, len(HEADERS))

rows = sorted(ISSUES, key=lambda x: (STAGE_ORDER[x[0]], SEV_ORDER[x[3]], x[1]))
for i, it in enumerate(rows, 1):
    r = i + 1
    stage, num, desc, sev, owner, found, status, note, rel, conc, exp, act = it
    values = [i, stage, num, desc, sev, owner, found, status, note, rel, conc, exp, act]
    for c, v in enumerate(values, 1):
        ws.cell(r, c, v)
    style_body(ws, r, len(HEADERS), wrap_cols=(4, 9, 10, 12, 13))
    ws.cell(r, 7).number_format = 'yyyy-mm-dd'
    ws.cell(r, 2).fill = STAGE_FILL[stage]
    ws.cell(r, 5).fill = SEV_FILL[sev]
    ws.cell(r, 5).font = SEV_FONT[sev]
    ws.cell(r, 6).fill = PENDING_FILL
    ws.cell(r, 8).fill = STATUS_FILL[status]
    ws.cell(r, 11).fill = CONC_FILL[conc]
    # 阶段分组上边框
    if i == 1 or rows[i - 2][0] != stage:
        for c in range(1, len(HEADERS) + 1):
            ws.cell(r, c).border = Border(left=THIN, right=THIN, top=GROUP_TOP, bottom=THIN)
    ws.row_dimensions[r].height = 78

widths = [6, 8, 11, 58, 13, 10, 13, 17, 52, 22, 11, 46, 46]
for c, w in enumerate(widths, 1):
    ws.column_dimensions[get_column_letter(c)].width = w

ws.auto_filter.ref = f'A1:M{len(rows) + 1}'
ws.freeze_panes = 'D2'

dv_stage = DataValidation(type='list', formula1='"P3,P4"', allow_blank=False)
dv_sev = DataValidation(type='list', formula1='"P0 阻断级,P1 高,P2 中"', allow_blank=False)
dv_status = DataValidation(type='list', formula1='"未解决·阻塞,未执行·不得放行,处理中,已关闭"', allow_blank=False)
dv_conc = DataValidation(type='list', formula1='"失败,未执行,通过"', allow_blank=False)
dv_date = DataValidation(type='date', operator='between',
                         formula1='DATE(2026,1,1)', formula2='DATE(2030,12,31)', allow_blank=False)
for dv, rng in ((dv_stage, 'B2:B14'), (dv_sev, 'E2:E14'), (dv_status, 'H2:H14'),
                (dv_conc, 'K2:K14'), (dv_date, 'G2:G14')):
    ws.add_data_validation(dv)
    dv.add(rng)

# 条件格式：提出人待定、状态、严重程度（兜底，手动改值也上色）
ws.conditional_formatting.add('F2:F14', FormulaRule(formula=['$F2="待定"'], fill=PENDING_FILL))
for val, fill in STATUS_FILL.items():
    ws.conditional_formatting.add('H2:H14', FormulaRule(formula=[f'$H2="{val}"'], fill=fill))
for val, fill in SEV_FILL.items():
    ws.conditional_formatting.add('E2:E14', FormulaRule(formula=[f'$E2="{val}"'], fill=fill))

# ============ Sheet 2: 全量验证对照 ============
vs = wb.create_sheet('全量验证对照')
set_header(vs, V_HEADERS, len(V_HEADERS))
for i, row in enumerate(ALL_VERIFY, 1):
    r = i + 1
    for c, v in enumerate(row, 1):
        vs.cell(r, c, v)
    style_body(vs, r, len(V_HEADERS), wrap_cols=(3, 4, 5, 6, 7, 10))
    vs.cell(r, 1).fill = STAGE_FILL[row[0]]
    vs.cell(r, 8).fill = CONC_FILL.get(row[7], PatternFill('solid', fgColor='EAF3DE'))
    if row[7] == '通过':
        vs.cell(r, 8).fill = PatternFill('solid', fgColor='EAF3DE')
    if i == 1 or ALL_VERIFY[i - 2][0] != row[0]:
        for c in range(1, len(V_HEADERS) + 1):
            vs.cell(r, c).border = Border(left=THIN, right=THIN, top=GROUP_TOP, bottom=THIN)
    vs.row_dimensions[r].height = 64

v_widths = [8, 13, 40, 46, 40, 40, 46, 11, 13, 52]
for c, w in enumerate(v_widths, 1):
    vs.column_dimensions[get_column_letter(c)].width = w
vs.auto_filter.ref = f'A1:J{len(ALL_VERIFY) + 1}'
vs.freeze_panes = 'C2'
for val, fill in CONC_FILL.items():
    vs.conditional_formatting.add('H2:H15', FormulaRule(formula=[f'$H2="{val}"'], fill=fill))

# ============ Sheet 3: 说明与统计 ============
si = wb.create_sheet('说明与统计')
si.column_dimensions['A'].width = 30
si.column_dimensions['B'].width = 18
si.column_dimensions['C'].width = 84


def title_row(r, text):
    c = si.cell(r, 1, text)
    c.font = Font(name=FONT, size=11, bold=True, color='FFFFFF')
    c.fill = HDR_FILL
    c.alignment = Alignment(vertical='center')
    si.merge_cells(start_row=r, start_column=1, end_row=r, end_column=3)
    si.row_dimensions[r].height = 24


def line(r, a, b, c, h=30):
    for col, v in enumerate((a, b, c), 1):
        cell = si.cell(r, col, v)
        cell.font = BODY_FONT if col != 1 else MUTED_FONT
        cell.alignment = Alignment(vertical='top', wrap_text=True)
        cell.border = BORDER
    si.row_dimensions[r].height = h


title_row(1, '一、文件定位与数据源')
line(2, '文件', 'P3/P4 阶段问题清单', '把上一轮 P3/P4 逐项验证（14 项）中未通过的 13 项整理为可跟踪问题清单；14 项全量记录见「全量验证对照」表。')
line(3, '数据源', '上一轮只读验证', 'P3 7 项 + P4 7 项验证结果；配套文档《4B运维收尾方案》《部署约束与遗留风险清单》《部署推进计划》。')
line(4, '无遗漏声明', '13 + 1', '主表 13 条问题 = 14 项验证 − 1 项通过（P3-07 静态核查）；通过项已完整保留在「全量验证对照」第 8 行，未丢弃任何验证项或「发现的问题」。')
line(5, '事实基线', '2026-12-03 22:08', 'postgresql-17 = Stopped / Manual；5432 不通；8300 PID 19440 health 200；PGPASSWORD 未设；备份目录与 guard.log 不存在。')

title_row(7, '二、字段填写口径')
line(8, '阶段 / 问题编号', '已预填', '阶段 P3/P4；编号沿用上一轮验证编号（P3-01…P4-07），不改写，便于回溯。')
line(9, '问题描述', '已预填', '按「现象 + 实测值 + 影响」整理，含命令输出、退出码与前后对比。')
line(10, '严重程度', '已预填', '沿用项目既有三级口径：P0 阻断级（不解决则 G0 无法闭环、下游全停摆）／P1 高（半完成态或基线不可靠）／P2 中（连锁失败或依赖缺口）。')
line(11, '提出人', '待定', '源资料无任何真实姓名，故统一标「待定」，不编造人名；备注列给出建议角色（系统管理员／后端负责人／DBA 运维／运维验收人／项目负责人），认领后替换为真实姓名。')
line(12, '发现日期', '已预填', '2026-12-03，即本轮只读验证执行日；已设 yyyy-mm-dd 日期格式与 2026–2030 日期校验。')
line(13, '当前状态', '已预填', '「未解决·阻塞」= 已实测失败；「未执行·不得放行」= 属变更类且 G0 未闭环，按设计不得执行。下拉可选 处理中 / 已关闭。')
line(14, '备注', '已预填', '来源依据、建议提出人角色、依赖关系、性质说明、放行条件。')
line(15, '补充列', '已预填', '关联验证项、验证结论、预期结果、实际结果，保留上一轮的「预期 vs 实际」对比，便于复核。')

title_row(17, '三、排序规则')
line(18, '主排序键', '阶段', 'P3 → P4 升序。')
line(19, '次排序键', '严重程度', 'P0 阻断级 → P1 高 → P2 中 升序；同级内按原问题编号升序。')
line(20, '说明', '序号列', 'A 列为排序后的连续序号 1–13；原「问题编号」保持不变。回填状态或改严重程度后，请整行选中 A:M 按 B/E 列重排，勿只选单列。')

title_row(22, '四、统计（公式自动引用主表）')
stat = [
 ('问题总数', "=COUNTA('问题清单'!$C$2:$C$14)", '主表 13 条问题'),
 ('P3 问题数', '=COUNTIF(\'问题清单\'!$B$2:$B$14,"P3")', '阶段 P3'),
 ('P4 问题数', '=COUNTIF(\'问题清单\'!$B$2:$B$14,"P4")', '阶段 P4'),
 ('P0 阻断级', '=COUNTIF(\'问题清单\'!$E$2:$E$14,"P0 阻断级")', '严重程度'),
 ('P1 高', '=COUNTIF(\'问题清单\'!$E$2:$E$14,"P1 高")', '严重程度'),
 ('P2 中', '=COUNTIF(\'问题清单\'!$E$2:$E$14,"P2 中")', '严重程度'),
 ('未解决·阻塞', '=COUNTIF(\'问题清单\'!$H$2:$H$14,"未解决·阻塞")', '当前状态'),
 ('未执行·不得放行', '=COUNTIF(\'问题清单\'!$H$2:$H$14,"未执行·不得放行")', '当前状态'),
 ('提出人待定', '=COUNTIF(\'问题清单\'!$F$2:$F$14,"待定")', '待认领'),
 ('已关闭 / 处理中', '=COUNTIF(\'问题清单\'!$H$2:$H$14,"已关闭")+COUNTIF(\'问题清单\'!$H$2:$H$14,"处理中")', '进度跟踪'),
 ('全量验证项', "=COUNTA('全量验证对照'!$B$2:$B$15)", '14 项，含 1 项通过'),
 ('认领率', '=IF(B23=0,0,(B23-B31)/B23)', '（总数 − 待定）/ 总数，初始 0.0%'),
]
for i, (a, b, c) in enumerate(stat, start=23):
    line(i, a, b, c, h=22)
    si.cell(i, 2).font = Font(name=FONT, size=10, bold=True, color='217346')
si.cell(34, 2).number_format = '0.0%'

title_row(36, '五、共性问题归类（上一轮「问题归类」5 条，全部覆盖）')
line(37, '1 单一根因·阻断级', 'G0 未闭环', 'postgresql-17 = Stopped/Manual、5432 不通；同时是 P3-01、P3-02 的唯一失败项与 P4-01 的主要缺口，其余失败多为连锁结果。')
line(38, '2 按设计不得放行', '非缺陷', '计划任务未注册、故障注入/真实重启未做、备份与恢复演练未做、4A 未轮换；文档第 6 行已声明需管理员会话。')
line(39, '3 环境缺失', '待补齐', 'PGPASSWORD 未设、备份目录不存在、backend/logs 与 guard.log 不存在、无备份计划任务。')
line(40, '4 已排除（P1 风格）', '非问题', '工具链齐全（pg_dump / pg_isready / psql 均存在）；两个 VERIFY=FAIL 均为按设计的门槛检查；8300 自身 health/静态托管/端口属主 3 项全 True。')
line(41, '5 误判风险', '需警惕', '8300 health 200 且 Frontend served True，但 PG 不通时登录/写入必 500；/api/health 不验证数据库。')

title_row(43, '六、放行顺序与边界')
line(44, '放行顺序', '不可倒置', 'S0→S1/S1b→S2→S3→S4→S5（G0 闭环）→ 注册 P3 + 故障注入验证 → P4 备份 + 恢复演练 + 监控 + 8 项最终验收 → 4A 凭证轮换 → 阶段 3 公网验收。')
line(45, '当前结论', 'G0 未闭环', 'P3 / P4 / 4A 均不得放行；本清单 13 条问题无一条已关闭。')
line(46, '本轮边界', '只读', '仅执行两个 -VerifyOnly 与只读枚举/文件探测：未注册任何计划任务、未执行备份/恢复演练/故障注入/真实重启/服务配置变更，未修改任何源表、未读取或输出任何密钥值。')
line(47, '使用提示', '可直接填写', '主表未启用工作表保护；筛选 A1:M14、冻结 D2；改状态或严重程度后统计公式自动刷新。填写「提出人」真实姓名不等于变更已执行。')

wb.save(OUT)
print('SAVED', OUT)
print('ISSUES', len(ISSUES), 'VERIFY', len(ALL_VERIFY))
for r in rows:
    print(r[0], r[1], r[3])
