try:
    import openpyxl
except ImportError:
    import subprocess, sys
    subprocess.check_call([sys.executable, "-m", "pip", "install", "--quiet", "openpyxl>=3.1.0"])
    import openpyxl

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Border, Side, Alignment
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.formatting.rule import FormulaRule, CellIsRule
from openpyxl.worksheet.page import PageMargins

OUTPUT = r"D:\workbuddy\2026-11-13-19-31-51\PostgreSQL自启动S0-S5任务分组汇总表.xlsx"
TITLE = "PostgreSQL自启动S0-S5任务分组汇总表"


def xl_color(css_hex: str) -> str:
    value = css_hex.removeprefix("#").upper()
    if len(value) != 6:
        raise ValueError(f"Expected #RRGGBB, got: {css_hex}")
    return "FF" + value


XL_HEADER_BG = xl_color("#70AD47")
XL_HEADER_FG = xl_color("#FFFFFF")
XL_LIGHT = xl_color("#E2EFDA")
XL_ACCENT = xl_color("#548235")
XL_BORDER = xl_color("#BFBFBF")
XL_TEXT = xl_color("#1A1A1A")
XL_WHITE = xl_color("#FFFFFF")
XL_GREEN_FILL = xl_color("#C6EFCE")
XL_GREEN_TEXT = xl_color("#006100")
XL_YELLOW_FILL = xl_color("#FFEB9C")
XL_YELLOW_TEXT = xl_color("#9C6500")
XL_RED_FILL = xl_color("#FFC7CE")
XL_RED_TEXT = xl_color("#9C0006")
XL_NOTE_BG = xl_color("#F7FAF5")

thin = Side(style="thin", color=XL_BORDER)
medium = Side(style="medium", color=XL_ACCENT)
BORDER_ALL = Border(left=thin, right=thin, top=thin, bottom=thin)
BORDER_GROUP = Border(left=thin, right=thin, top=medium, bottom=thin)

# 内容依据：sheet-agent 对《PostgreSQL自启动S0-S5执行清单.xlsx》「执行清单」A1:L28 的只读分析结果
# 每条 11 项：阶段、任务编号、任务名称、执行内容/命令、负责人、截止时间、状态、优先级、前置依赖、验收标准、备注
SRC = [
    ["S0", "S0-01", "确认管理员会话身份",
     "$identity = [Security.Principal.WindowsIdentity]::GetCurrent(); WindowsPrincipal.IsInRole(Administrator)",
     "系统管理员", "待排期", "未开始", "高", "无",
     "IsAdministrator=True",
     "非管理员会话下 Set-Service / sc.exe 一律「拒绝访问」，须重新以管理员身份打开；本项是全部阶段的硬前置。"],
    ["S0", "S0-02", "采集服务 / 端口 / 后端基线",
     "Get-CimInstance Win32_Service -Filter \"Name='postgresql-17'\"; Get-NetTCPConnection -LocalPort 5432 -State Listen; Invoke-RestMethod /api/health",
     "系统管理员", "待排期", "未开始", "高", "S0-01",
     "State=Stopped、StartMode=Manual、StartName=NT AUTHORITY\\NetworkService、PathName 含 pg_ctl.exe runservice；5432 未监听；health ok=True/status=UP",
     "以执行时实测为准：2026-12-03 复核时 5432 由手工 postgres.exe 监听，服务仍 Stopped/Manual —— 有监听 ≠ 已持久化，须据此判定是否需要停手工实例。"],
    ["S0", "S0-03", "记录基线并留证",
     "保存 S0 全部输出（截图 / 文本日志），作为后续回滚与验收的对照基准",
     "系统管理员", "待排期", "未开始", "中", "S0-02",
     "形成可追溯的基线记录",
     "S0 为零变更只读步骤；健康检查失败时先恢复 8300 后端再继续。"],
    ["S1", "S1-01", "运行 -Confirm 逐项确认演练",
     "powershell -ExecutionPolicy Bypass -File $script -Confirm；第 1 提示选 Y，第 2 提示选 N",
     "系统管理员", "待排期", "未开始", "中", "S0 全部完成",
     "共出现 2 次确认（当前无手工实例，不含 pg_ctl stop 提示）",
     "$script 指向 configure-pg-autostart.ps1 绝对路径；-WhatIf 与 -Confirm 不要同时传入。"],
    ["S1", "S1-02", "验证拒绝路径与逆序回滚",
     "观察 Operation declined → catch → Rolling back applied changes (reverse order)",
     "系统管理员", "待排期", "未开始", "中", "S1-01",
     "输出 Rolled back: service startup type.；Restore-StartupType 用 CIM 复核 StartMode 回到 Manual；退出码 1；末尾 Autostart configuration failed",
     "变体：第 1 个提示就选 N 时输出 No system changes were applied; nothing to roll back.，只验证确认路径、不验证回滚，不能替代本项。"],
    ["S1", "S1-03", "复核演练后状态复位",
     "Get-CimInstance Win32_Service 复核 State/StartMode；确认 5432 未监听",
     "系统管理员", "待排期", "未开始", "高", "S1-02",
     "Manual / Stopped、5432 未监听，与 S0 基线一致",
     "若 StartMode 仍为 Auto，先手工执行 Set-Service postgresql-17 -StartupType Manual 恢复，再排查 Restore-StartupType（第 403–414 行），不得进入 S2。"],
    ["S1", "S1-04", "[S1b] 制作故障注入脚本副本",
     "Copy-Item $script .\\configure-pg-autostart.inject.ps1；在第 679 行 ChangesApplied.Add('FailureRecovery') 之后插入 throw 'INJECTED FAILURE FOR ROLLBACK TEST'",
     "脚本维护人", "待排期", "未开始", "中", "S1-03",
     "副本存在，且注入点位于 C 步写入之后",
     "注入点必须在 FailureRecovery 进入变更清单之后；放在 C 步写入前只能回滚一项，达不到验证目的。"],
    ["S1", "S1-05", "[S1b] 运行副本验证双项逆序回滚",
     "powershell -ExecutionPolicy Bypass -File $inject（不带 -Confirm）；记录 $LASTEXITCODE",
     "脚本维护人", "待排期", "未开始", "中", "S1-04",
     "输出 Configuration failed: INJECTED FAILURE FOR ROLLBACK TEST；先 FailureRecovery 再 StartupType 两条 Rolled back；退出码 1；finally 打印服务状态 / pg.log / SCM 事件",
     "Restorable=$false 分支属 R10 设计行为：脚本打印人工还原命令而非猜测空 actions=，计入 RollbackIssues，需按人工处置清单处理。"],
    ["S1", "S1-06", "[S1b] 清理副本并确认状态复位",
     "Get-CimInstance Win32_Service 复核；Remove-Item $inject -Force",
     "脚本维护人", "待排期", "未开始", "高", "S1-05",
     "Manual / Stopped、5432 未监听、副本已删除",
     "任何一项未还原都先手工恢复，不要带着残留状态进入 S2；故障注入必须在 S2 之前完成，否则会留下半完成态。"],
    ["S2", "S2-01", "一次调用执行正式配置",
     "powershell -ExecutionPolicy Bypass -File $script -AllowStopManualInstance -Confirm（全部选 Y）；记录 ExitCode",
     "系统管理员", "待排期", "未开始", "高", "S1/S1b 全部通过，服务已回 Manual/Stopped",
     "退出码 0；输出 Autostart configuration completed.",
     "禁止手工拆分执行 A→B→C→D 四条命令，否则绕过 R03/R05/R06/R09/R10/R14 的身份校验、误停保护、原值备份与逆序回滚；-VerifyOnly 不与配置参数混用。"],
    ["S2", "S2-02", "内部前置校验与原值采集",
     "R03 服务身份校验、RPCSS 依赖检查、R09/R10 原值采集（含 sc.exe qfailure 原策略）",
     "系统管理员", "待排期", "未开始", "高", "S2-01 触发",
     "Service identity verified；Original StartMode=Manual, State=Stopped",
     "原值用于失败时逆序回滚；sc.exe 在当前 Agent 会话被列入黑名单、服务修改被安全策略拦截，必须在允许修改服务的管理员会话执行，不要绕过。"],
    ["S2", "S2-03", "步骤 A：停止手工 PG 实例（条件触发）",
     "pg_ctl -D 'C:\\pgsql\\data' -m fast stop（脚本内条件触发，需 -AllowStopManualInstance）",
     "系统管理员", "待排期", "未开始", "中", "S2-02",
     "当前 5432 无监听时不触发，输出 No process is listening on port 5432；触发时输出 Manual PostgreSQL instance stopped. + Port 5432 has been released.",
     "执行前核对端口属主为 postgres.exe 且 PID 与 pg_ctl status 一致；不带 -AllowStopManualInstance 时脚本在第 624–626 行抛错退出，属保护行为。"],
    ["S2", "S2-04", "步骤 B：设置启动类型为自动",
     "Set-Service postgresql-17 -StartupType Automatic",
     "系统管理员", "待排期", "未开始", "高", "S2-03",
     "Startup type set to Automatic.；StartMode=Auto",
     "对应 8 项需求第 1 项；禁止选「自动(延迟启动)」，否则 PG 晚于后端就绪，重启后 8300 会连不上库。"],
    ["S2", "S2-05", "步骤 C：配置服务失败自动重启",
     "sc.exe failure postgresql-17 reset= 86400 actions= restart/5000/restart/10000/restart/30000",
     "系统管理员", "待排期", "未开始", "高", "S2-04",
     "Failure recovery configured.，退出码 0；sc.exe qfailure 输出新恢复策略",
     "PowerShell 5.1 中 sc 是 Set-Content 别名，一律写 sc.exe；start= / reset= / actions= 等号后必须有一个空格。"],
    ["S2", "S2-06", "步骤 D：由 SCM 启动服务并等待就绪",
     "Start-Service postgresql-17；等待 pg_isready；Verify-Autostart",
     "系统管理员", "待排期", "未开始", "高", "S2-05",
     "Start-Service command completed.；State=Running；PostgreSQL is accepting connections.；health status=UP, ok=True",
     "若服务启动后立即停止，多为手工实例未停导致端口 / 数据目录冲突，回 S2-03 排查 pg.log 与 postmaster.pid（勿手工删除）。"],
    ["S2", "S2-07", "确认 S2 最终状态与失败处置",
     "复核 Get-CimInstance / Get-NetTCPConnection / pg_isready / /api/health",
     "DBA / 运维", "待排期", "未开始", "高", "S2-06",
     "Auto / Running；127.0.0.1:5432 属主 postgres.exe；pg_isready 退出码 0；/api/health 200",
     "退出码非 0 时脚本已自动逆序回滚启动类型与恢复策略；按人工处置清单处理 ManualInstanceStopped / ServiceStarted 两类不可自动回滚项，并检查 pg.log 与 SCM 事件后再重试。"],
    ["S3", "S3-01", "验证登录接口",
     "POST /api/auth/login（admin + 现有测试账号口令）；检查 token",
     "后端负责人", "待排期", "未开始", "中", "S2 退出码 0",
     "HTTP 200 且取得 token",
     "仅用于连通性验证，使用现有测试账号；公网开放前必须完成阶段 4A 的默认口令 / JWT_SECRET / 数据库凭证轮换。"],
    ["S3", "S3-02", "验证项目组读取",
     "GET /api/groups（带 Bearer token）；检查 total",
     "后端负责人", "待排期", "未开始", "中", "S3-01",
     "HTTP 200，total=30（或数组长度 30）",
     "/api/health 返回 200 不代表数据库可用，必须用登录与业务读取验证。"],
    ["S3", "S3-03", "界定冒烟测试范围边界",
     "登记日报写入读回、AI 金额闭合、合同状态机等为后续独立任务",
     "测试 / 验收人", "待排期", "未开始", "中", "S3-02",
     "在跟踪表中登记为阶段①「PG 环境冒烟测试」待办",
     "这些属于《部署推进计划》阶段①范围，应在 S3 之后、公网开放之前单独补做，本清单不展开。"],
    ["S4", "S4-01", "确认重启前置条件",
     "保存所有工作、确认维护窗口、确认 S2/S3 全部通过",
     "项目负责人", "待排期", "未开始", "高", "S2 + S3 全通过",
     "形成维护窗口确认记录",
     "Restart-Computer 会中断当前 8300 服务与所有后台任务，执行前确认无其他工作依赖本机服务。"],
    ["S4", "S4-02", "执行受控系统重启",
     "Restart-Computer",
     "系统管理员", "待排期", "未开始", "高", "S4-01",
     "系统正常重启完成",
     "制造真实开机场景，验证「无需手工干预即自动启动」；这是唯一能证明 Automatic 生效的动作。"],
    ["S4", "S4-03", "重启后确认 PG 由 SCM 自动拉起",
     "Get-CimInstance Win32_Service；Get-NetTCPConnection -LocalPort 5432 -State Listen",
     "系统管理员", "待排期", "未开始", "高", "S4-02",
     "State=Running、StartMode=Auto、5432 监听且属主为 postgres.exe",
     "严禁手工执行 pg_ctl start（会与 SCM 托管实例冲突，且使验证无效）；重启后未手工干预 PG 是闭环判定条件之一。"],
    ["S4", "S4-04", "手工拉起 8300 后端并确认健康",
     "Start-Process node src/server.js（WorkingDirectory 指向 backend）；Invoke-RestMethod /api/health",
     "后端负责人", "待排期", "未开始", "高", "S4-03",
     "/api/health 恢复 ok=True / status=UP",
     "最容易漏掉的一步：后端当前是手动 node 进程，未服务化、无开机自启；-VerifyOnly 内部调用 health，失败会抛错并被误判为自启动未生效。长期方案是补做阶段 4B 进程守护。"],
    ["S5", "S5-01", "运行重启后 -VerifyOnly 只读验收",
     "powershell -ExecutionPolicy Bypass -File $script -VerifyOnly；记录 ExitCode",
     "运维验收人", "待排期", "未开始", "高", "S4 全部完成",
     "Service identity verified；PostgreSQL is registered, automatic, running, and accepting connections.；Backend health status=UP；退出码 0",
     "-VerifyOnly 全程只读，不停止 / 启动 / 修改服务，可重复运行；StartMode is Manual 说明配置未持久化，not accepting connections 查 pg.log，Backend health check failed 回到 S4-04。"],
    ["S5", "S5-02", "复核日志与 SCM 事件",
     "检查 C:\\pgsql\\pg.log 最近 20 行与 SCM 最近事件；用 analyze-pg-log.mjs / filter-pg-log.mjs --level ERROR 复核",
     "运维验收人", "待排期", "未开始", "中", "S5-01",
     "出现 database system is ready to accept connections；含事件 ID 7036；无新增 FATAL / ERROR",
     "补足三层验证的第 3 层日志佐证；-VerifyOnly 本身会打印 pg.log 最近 20 行与 SCM 最近事件。"],
    ["S5", "S5-03", "补验业务数据读取",
     "GET /api/groups（复用 S3 的 Bearer token）；复验登录",
     "运维验收人", "待排期", "未开始", "中", "S5-01",
     "登录 200；/api/groups 返回 30 条",
     "-VerifyOnly 不覆盖业务数据读取，必须单独补验，避免只看 health 200 就判定上线成功。"],
    ["S5", "S5-04", "归档留证并放行下游",
     "归档 8 项操作逐条记录；将 G0 标记为闭环；登记 P3 为下一步",
     "项目负责人", "待排期", "未开始", "高", "S5-01 / S5-02 / S5-03 全部通过",
     "8 项逐条留证；含一次真实系统重启后未手工干预的记录；-VerifyOnly 退出码 0",
     "只有 S5 通过才算闭环；S2 成功只证明「配置写入并启动成功」。闭环后才可注册 P3 DecorCloudBackendGuard，随后依次推进 4A、阶段 2/3、P4。"],
]

# 新增「任务说明」：描述性整理，融合做什么 + 关键动作 + 验收要点（不改动原始命令与备注）
NOTES = [
    "以管理员身份打开 PowerShell，通过 WindowsIdentity / WindowsPrincipal 校验 IsInRole(Administrator) 为 True；非管理员会话下所有服务变更命令都会被拒绝，是全部阶段的硬前置。",
    "只读核查 postgresql-17 的 State、StartMode、StartName、PathName，检查 5432 监听与 8300 /api/health，记录变更前状态作为后续回滚与验收的对照基准。",
    "把 S0 全部输出保存为截图或文本日志，形成可追溯记录；本步骤零变更，健康检查失败时先恢复 8300 再继续。",
    "带 -Confirm 运行配置脚本，第 1 个提示选 Y、第 2 个提示选 N，验证 ShouldProcess 逐项确认路径；当前无手工实例时共出现 2 次确认。",
    "观察 Operation declined 后进入 catch 并逆序回滚，确认 StartupType 被还原为 Manual、退出码 1、末尾输出 Autostart configuration failed。",
    "复核服务回到 Manual / Stopped、5432 未监听且与 S0 基线一致；若 StartMode 仍为 Auto 必须先手工恢复并排查回滚逻辑，不得进入 S2。",
    "复制配置脚本为 .inject.ps1，在第 679 行 FailureRecovery 进入变更清单之后插入 throw，用于触发双项回滚；注入点必须位于 C 步写入之后。",
    "不带 -Confirm 运行副本，确认先回滚 FailureRecovery 再回滚 StartupType、退出码 1、finally 打印诊断信息；Restorable=$false 时按人工还原命令处置。",
    "复核 Manual / Stopped、5432 未监听后删除注入副本；任何残留未还原都不得进入 S2，且故障注入必须在 S2 之前完成。",
    "带 -AllowStopManualInstance -Confirm 一次调用配置脚本并全部选 Y，让脚本内部完成 A→B→C→D；退出码 0 且输出 Autostart configuration completed.。",
    "执行 R03 服务身份校验、RPCSS 依赖检查、R09/R10 原值采集（含 sc.exe qfailure 原策略），为失败时的逆序回滚提供基准。",
    "5432 无监听时不触发；若存在手工实例，核对端口属主与 PID 一致后以 pg_ctl -m fast stop 停止，避免与 SCM 托管实例争用端口和数据目录。",
    "用 Set-Service 把 postgresql-17 设为 Automatic，使 SCM 在开机时托管启动；禁止选择「自动(延迟启动)」，否则 PG 晚于后端就绪。",
    "用 sc.exe failure 配置三档梯度重启策略（reset= 86400，restart/5000/10000/30000），并用 sc.exe qfailure 复核写入结果。",
    "Start-Service 后等待 pg_isready 与 Verify-Autostart，确认服务 Running、PG 接受连接、后端健康检查 UP；启动后立即停止多因手工实例冲突。",
    "复核 Auto / Running、5432 属主 postgres.exe、pg_isready 退出码 0、health 200；失败时按人工处置清单处理两类不可自动回滚项并检查日志后重试。",
    "用现有测试账号 POST /api/auth/login 并检查返回 token，确认数据库恢复后认证链路可用；仅为连通性验证，公网开放前需完成 4A 凭证轮换。",
    "带 Bearer token 读取 /api/groups，确认 200 且 total=30；health 200 不验证数据库，必须用业务读取验证。",
    "登记日报写入读回、AI 金额闭合、合同状态机等为阶段①「PG 环境冒烟测试」独立待办，在 S3 之后、公网开放前另行补做。",
    "保存所有工作、确认维护窗口、确认 S2/S3 全部通过；重启会中断 8300 与所有后台任务，需确认无其他工作依赖本机服务。",
    "执行 Restart-Computer 制造真实开机场景，这是唯一能证明 Automatic 启动类型生效的动作。",
    "重启后复核 Auto / Running 与 5432 监听属主；严禁手工执行 pg_ctl start，否则与 SCM 实例冲突且使验证无效。",
    "后端当前是手动 node 进程、无开机自启，需手工启动并确认 /api/health 恢复 UP；否则 -VerifyOnly 会因健康检查失败给出假阴性。",
    "带 -VerifyOnly 运行配置脚本，确认输出 automatic, running, and accepting connections、健康检查 UP、退出码 0；全程只读，可重复运行。",
    "检查 pg.log 最近 20 行含 ready to accept connections、SCM 事件含 7036、无新增 FATAL / ERROR，并用日志分析脚本复核。",
    "复用 S3 的 token 复验登录 200 与 /api/groups 返回 30 条，补上 -VerifyOnly 不覆盖的业务数据读取验证。",
    "归档 8 项操作逐条记录（含真实重启后未手工干预的证据），将 G0 标记为闭环并登记 P3 为下一步；只有 S5 通过才算闭环。",
]

HEADERS = ["序号", "阶段", "任务编号", "任务名称", "任务说明", "负责人", "起止时间",
           "状态", "优先级", "前置依赖", "关键命令 / 验收", "备注"]

ROWS = []
for i, (s, note) in enumerate(zip(SRC, NOTES), 1):
    stage, tid, name, cmd, owner, _deadline, status, prio, dep, accept, remark = s
    ROWS.append([i, stage, tid, name, note, owner, "待排期", status, prio, dep,
                 cmd + " ｜ 验收：" + accept, remark])

STAGE_META = {
    "S0": ("只读基线核对", "系统管理员", "IsAdministrator=True；服务 / 端口 / 后端基线已留证"),
    "S1": ("确认与回滚演练（含 S1b）", "系统管理员 / 脚本维护人", "演练退出码 1；服务回 Manual / Stopped；副本已清理"),
    "S2": ("正式配置 A→B→C→D", "系统管理员 / DBA / 运维", "退出码 0；Auto / Running；pg_isready 0；health 200"),
    "S3": ("业务验证", "后端负责人 / 测试 / 验收人", "登录 200 且取得 token；/api/groups 读到 30 条"),
    "S4": ("受控系统重启", "系统管理员 / 项目负责人 / 后端负责人", "重启后未手工 pg_ctl start；Auto / Running；5432 监听"),
    "S5": ("重启后只读验收", "运维验收人 / 项目负责人", "-VerifyOnly 退出码 0；业务复验通过；日志与 SCM 无新增失败"),
}

wb = Workbook()
wb.properties.title = TITLE
wb.properties.subject = "S0–S5 任务按阶段分组整理与汇总"
wb.properties.creator = "WorkBuddy"


def disp_len(value) -> int:
    return sum(2 if ord(ch) > 127 else 1 for ch in str(value))


def fit_columns(ws, headers, rows, mins, maxs):
    for idx, head in enumerate(headers, 1):
        letter = get_column_letter(idx)
        longest = max([disp_len(head)] + [disp_len(r[idx - 1]) for r in rows])
        ws.column_dimensions[letter].width = min(max(longest + 2, mins.get(letter, 8)), maxs.get(letter, 40))


def style_header(ws, row, ncols):
    for c in range(1, ncols + 1):
        cell = ws.cell(row=row, column=c)
        cell.font = Font(name="微软雅黑", size=10, bold=True, color=XL_HEADER_FG)
        cell.fill = PatternFill("solid", fgColor=XL_HEADER_BG)
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = BORDER_ALL
    ws.row_dimensions[row].height = 30


def setup_print(ws, last_row, ncols):
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.print_title_rows = "1:1"
    ws.print_area = f"A1:{get_column_letter(ncols)}{last_row}"
    ws.page_margins = PageMargins(left=0.3, right=0.3, top=0.5, bottom=0.5, header=0.2, footer=0.2)


# ---------------- Sheet 1：任务分组清单（按 S0→S5 排序，阶段分组） ----------------
ws = wb.active
ws.title = "任务分组清单"
ws.sheet_properties.tabColor = XL_HEADER_BG
for col, head in enumerate(HEADERS, 1):
    ws.cell(row=1, column=col, value=head)
style_header(ws, 1, len(HEADERS))

FIRST = 2
LAST = FIRST + len(ROWS) - 1
prev = None
for i, item in enumerate(ROWS):
    r = FIRST + i
    for col, value in enumerate(item, 1):
        cell = ws.cell(row=r, column=col, value=value)
        cell.font = Font(name="微软雅黑", size=10, color=XL_TEXT)
        cell.border = BORDER_GROUP if item[1] != prev else BORDER_ALL
        cell.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)
    for col in (1, 2, 3, 7, 8, 9):
        ws.cell(row=r, column=col).alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    stage_cell = ws.cell(row=r, column=2)
    stage_cell.fill = PatternFill("solid", fgColor=XL_LIGHT)
    stage_cell.font = Font(name="微软雅黑", size=10, bold=True, color=XL_ACCENT)
    prev = item[1]

fit_columns(ws, HEADERS, ROWS,
            mins={"A": 6, "B": 8, "C": 11, "D": 26, "E": 40, "F": 14, "G": 12,
                  "H": 10, "I": 9, "J": 22, "K": 40, "L": 40},
            maxs={"A": 7, "B": 9, "C": 13, "D": 32, "E": 52, "F": 18, "G": 14,
                  "H": 12, "I": 10, "J": 26, "K": 54, "L": 54})
ws.auto_filter.ref = f"A1:L{LAST}"
ws.freeze_panes = "E2"

dv_stage = DataValidation(type="list", formula1='"S0,S1,S2,S3,S4,S5"', allow_blank=True)
dv_status = DataValidation(type="list", formula1='"未开始,进行中,已完成,阻塞,不适用"', allow_blank=True)
dv_priority = DataValidation(type="list", formula1='"高,中,低"', allow_blank=True)
for dv, ref in ((dv_stage, f"B{FIRST}:B{LAST}"), (dv_status, f"H{FIRST}:H{LAST}"),
                (dv_priority, f"I{FIRST}:I{LAST}")):
    dv.showDropDown = False
    dv.error = "请从下拉列表中选择"
    dv.errorTitle = "取值不在允许范围内"
    ws.add_data_validation(dv)
    dv.add(ref)

for text, fill, font in (("已完成", XL_GREEN_FILL, XL_GREEN_TEXT),
                         ("进行中", XL_YELLOW_FILL, XL_YELLOW_TEXT),
                         ("阻塞", XL_RED_FILL, XL_RED_TEXT)):
    ws.conditional_formatting.add(
        f"H{FIRST}:H{LAST}",
        FormulaRule(formula=[f'$H{FIRST}="{text}"'],
                    fill=PatternFill("solid", fgColor=fill),
                    font=Font(name="微软雅黑", size=10, bold=True, color=font)))
setup_print(ws, LAST, len(HEADERS))

# ---------------- Sheet 2：阶段汇总（公式引用主表） ----------------
sm = wb.create_sheet("阶段汇总")
sm.sheet_properties.tabColor = XL_ACCENT
SM_HEADERS = ["阶段", "阶段名称", "任务数", "未开始", "进行中", "已完成", "阻塞", "完成率",
              "主要负责人", "起止时间", "关键出口条件", "阶段状态"]
for col, head in enumerate(SM_HEADERS, 1):
    sm.cell(row=1, column=col, value=head)
style_header(sm, 1, len(SM_HEADERS))

SM_FIRST = 2
SM_LAST = SM_FIRST + len(STAGE_META) - 1
for i, (stage, meta) in enumerate(STAGE_META.items()):
    r = SM_FIRST + i
    name, owners, exit_cond = meta
    sm.cell(row=r, column=1, value=stage)
    sm.cell(row=r, column=2, value=name)
    sm.cell(row=r, column=3, value=f"=COUNTIF('任务分组清单'!$B${FIRST}:$B${LAST},$A{r})")
    for col, status in ((4, "未开始"), (5, "进行中"), (6, "已完成"), (7, "阻塞")):
        letter = get_column_letter(col)
        sm.cell(row=r, column=col,
                value=f'=COUNTIFS(\'任务分组清单\'!$B${FIRST}:$B${LAST},$A{r},\'任务分组清单\'!$H${FIRST}:$H${LAST},"{status}")')
        sm.cell(row=r, column=col).number_format = "0"
    sm.cell(row=r, column=8, value=f'=IF(OR($C{r}="",$C{r}=0),"",$F{r}/$C{r})')
    sm.cell(row=r, column=9, value=owners)
    sm.cell(row=r, column=10, value="待排期")
    sm.cell(row=r, column=11, value=exit_cond)
    sm.cell(row=r, column=12, value="未开始")
    for c in range(1, len(SM_HEADERS) + 1):
        cell = sm.cell(row=r, column=c)
        cell.font = Font(name="微软雅黑", size=10, color=XL_TEXT)
        cell.border = BORDER_GROUP if i == 0 else BORDER_ALL
        cell.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)
    for c in (1, 3, 4, 5, 6, 7, 8, 10, 12):
        sm.cell(row=r, column=c).alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    sm.cell(row=r, column=1).font = Font(name="微软雅黑", size=10, bold=True, color=XL_ACCENT)
    sm.cell(row=r, column=1).fill = PatternFill("solid", fgColor=XL_LIGHT)
    sm.cell(row=r, column=8).number_format = "0.0%"
    sm.cell(row=r, column=3).number_format = "0"

SUM_ROW = SM_LAST + 1
sm.cell(row=SUM_ROW, column=1, value="合计")
sm.cell(row=SUM_ROW, column=2, value="S0–S5 全部阶段")
for col in range(3, 8):
    letter = get_column_letter(col)
    sm.cell(row=SUM_ROW, column=col, value=f"=SUM({letter}{SM_FIRST}:{letter}{SM_LAST})")
sm.cell(row=SUM_ROW, column=8, value=f'=IF(OR($C{SUM_ROW}="",$C{SUM_ROW}=0),"",$F{SUM_ROW}/$C{SUM_ROW})')
sm.cell(row=SUM_ROW, column=9, value="—")
sm.cell(row=SUM_ROW, column=10, value="待排期")
sm.cell(row=SUM_ROW, column=11, value="-VerifyOnly 退出码 0 且真实重启后未手工干预 PG")
sm.cell(row=SUM_ROW, column=12, value="未开始")
for c in range(1, len(SM_HEADERS) + 1):
    cell = sm.cell(row=SUM_ROW, column=c)
    cell.font = Font(name="微软雅黑", size=10, bold=True, color=XL_WHITE)
    cell.fill = PatternFill("solid", fgColor=XL_ACCENT)
    cell.border = BORDER_ALL
    cell.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
for c in (1, 3, 4, 5, 6, 7, 8, 10, 12):
    sm.cell(row=SUM_ROW, column=c).alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
sm.cell(row=SUM_ROW, column=8).number_format = "0.0%"

SM_WIDTH_ROWS = [[k, v[0], 3, 3, 0, 0, 0, 0.0, v[1], "待排期", v[2], "未开始"]
                 for k, v in STAGE_META.items()]
fit_columns(sm, SM_HEADERS, SM_WIDTH_ROWS,
            mins={"A": 8, "B": 26, "C": 10, "D": 10, "E": 10, "F": 10, "G": 9,
                  "H": 11, "I": 32, "J": 12, "K": 42, "L": 12},
            maxs={"A": 9, "B": 30, "C": 11, "D": 11, "E": 11, "F": 11, "G": 10,
                  "H": 12, "I": 40, "J": 14, "K": 50, "L": 13})
sm.auto_filter.ref = f"A1:L{SM_LAST}"
sm.freeze_panes = "C2"
sm.conditional_formatting.add(
    f"H{SM_FIRST}:H{SM_LAST}",
    CellIsRule(operator="greaterThanOrEqual", formula=["1"],
               fill=PatternFill("solid", fgColor=XL_GREEN_FILL),
               font=Font(name="微软雅黑", size=10, bold=True, color=XL_GREEN_TEXT)))
sm.conditional_formatting.add(
    f"H{SM_FIRST}:H{SM_LAST}",
    CellIsRule(operator="lessThan", formula=["0.5"],
               fill=PatternFill("solid", fgColor=XL_RED_FILL),
               font=Font(name="微软雅黑", size=10, bold=True, color=XL_RED_TEXT)))
setup_print(sm, SUM_ROW, len(SM_HEADERS))

# ---------------- Sheet 3：填写说明与汇总结论 ----------------
info = wb.create_sheet("填写说明")
info.sheet_properties.tabColor = XL_BORDER
info.column_dimensions["A"].width = 24
info.column_dimensions["B"].width = 64
info.column_dimensions["C"].width = 54
for col, head in enumerate(["条目", "内容", "说明 / 口径"], 1):
    info.cell(row=1, column=col, value=head)
style_header(info, 1, 3)

INFO = [
    ("SECTION", "一、文档信息", ""),
    ("文档名称", TITLE, "由《PostgreSQL自启动S0-S5执行清单.xlsx》27 条任务按阶段重新分组整理而成"),
    ("生成时间", "2026-12-03", "内容依据为源表只读核查结果；源表 27 条状态均为「未开始」，无用户改动"),
    ("数据来源", "源表「执行清单」A1:L28 + 《PostgreSQL自启动管理员会话补做清单》S0–S5", "任务说明为描述性整理；关键命令 / 验收、备注保留源表原文"),
    ("SECTION", "二、字段口径", ""),
    ("阶段", "S0 / S1 / S2 / S3 / S4 / S5 六组", "主表已按此升序排列；按本列筛选即可分组查看；每阶段首行有分组线与阶段色块"),
    ("任务名称 / 任务说明", "名称保留原文；说明为「做什么 + 关键动作 + 验收要点」的整理", "任务说明是新增列，不替代「关键命令 / 验收」中的原始命令与输出"),
    ("负责人", "系统管理员 / 脚本维护人 / DBA / 后端负责人 / 测试 / 运维验收人 / 项目负责人", "为建议角色，非已指派人员；请在跟踪会上确认到具体姓名后替换"),
    ("起止时间", "待排期", "源表只有「截止时间 = 待排期」，没有开始时间字段，故不编造日期；需按维护窗口统一排期后填入，必要时拆为开始 / 结束两列"),
    ("状态", "未开始 / 进行中 / 已完成 / 阻塞 / 不适用", "已设下拉与条件格式；27 项当前均为「未开始」"),
    ("其他列", "序号、任务编号、优先级、前置依赖、关键命令 / 验收、备注", "保留源表全部信息，便于逐条执行与留证"),
    ("SECTION", "三、汇总信息口径", ""),
    ("阶段汇总", "按阶段统计任务数、未开始 / 进行中 / 已完成 / 阻塞、完成率", "COUNTIF / COUNTIFS 引用「任务分组清单」，改状态后自动更新"),
    ("完成率", "已完成数 ÷ 任务数", "公式为 IF(OR(任务数=\"\",任务数=0),\"\",已完成数/任务数)，含分母空值与 0 值保护"),
    ("合计行", "SUM 汇总 6 个阶段，完成率同样带除零保护", "完成率 ≥100% 绿、<50% 红"),
    ("SECTION", "四、当前汇总结论", ""),
    ("阶段分布", "S0 3 项 / S1 6 项 / S2 7 项 / S3 3 项 / S4 4 项 / S5 4 项 = 27 项", "S1 含 S1b 故障注入 3 项"),
    ("状态汇总", "未开始 27、已完成 0、完成率 0.0%", "源表核查确认无用户改动过的状态值"),
    ("优先级", "高 16 项 / 中 11 项 / 低 0 项", "上游门槛与闭环判定项标为「高」"),
    ("负责人分布", "系统管理员 14、脚本维护人 3、后端负责人 3、运维验收人 3、项目负责人 2、DBA/运维 1、测试/验收人 1", "同一阶段可能涉及多角色，阶段汇总中列出主要角色"),
    ("起止时间", "27 项均为「待排期」", "尚无具体日期，不影响按阶段排序与状态汇总"),
    ("总体结论", "G0 未闭环；P3 计划任务守护与 P4 备份验收不得放行", "8 项管理员系统变更实际未执行；postgresql-17 仍 Stopped / Manual"),
    ("SECTION", "五、关键执行约束", ""),
    ("约束 1", "必须在允许修改服务的管理员 PowerShell 会话执行", "当前 Agent 会话把 sc.exe 列入黑名单、服务修改被安全策略拦截，不要绕过"),
    ("约束 2", "禁止手工拆分执行 S2 内部 A→B→C→D", "会绕过身份校验、误停保护、原值备份与逆序回滚"),
    ("约束 3", "故障注入（S1 / S1b）必须放在 S2 之前", "服务已 Auto / Running 后注入会留下半完成态"),
    ("约束 4", "S4 重启后严禁手工 pg_ctl start，且必须先手工拉起 8300 后端", "前者使验证无效，后者避免 -VerifyOnly 健康检查假阴性"),
    ("约束 5", "不用 /api/health 200 代替登录与业务读取验证", "health 不验证数据库"),
    ("约束 6", "只有 S5 通过才算 G0 闭环", "S2 成功只证明配置写入并启动成功；须有真实重启且未手工干预 PG 的记录"),
    ("约束 7", "公网开放前完成阶段 4A 凭证轮换", "默认口令、JWT_SECRET、数据库凭证不得在公网暴露后才更换"),
    ("SECTION", "六、闭环后的放行顺序", ""),
    ("顺序", "P3 计划任务 DecorCloudBackendGuard → 4A 凭证轮换 → 阶段 2/3 e签宝与命名隧道 → P4 备份 / 恢复演练 / 最终验收", "严格按 G0 → P3 → 4A → 阶段 2/3 → P4 推进"),
]

r = 2
for item in INFO:
    if item[0] == "SECTION":
        info.merge_cells(start_row=r, start_column=1, end_row=r, end_column=3)
        cell = info.cell(row=r, column=1, value=item[1])
        cell.font = Font(name="微软雅黑", size=10, bold=True, color=XL_ACCENT)
        cell.fill = PatternFill("solid", fgColor=XL_LIGHT)
        cell.alignment = Alignment(horizontal="left", vertical="center")
        cell.border = BORDER_ALL
        info.row_dimensions[r].height = 24
    else:
        for c, value in enumerate(item, 1):
            cell = info.cell(row=r, column=c, value=value)
            cell.font = Font(name="微软雅黑", size=10, color=XL_TEXT)
            cell.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)
            cell.border = BORDER_ALL
            if r % 2 == 0:
                cell.fill = PatternFill("solid", fgColor=XL_NOTE_BG)
    r += 1

info.freeze_panes = "A2"
info.page_setup.orientation = "landscape"
info.page_setup.fitToWidth = 1
info.sheet_properties.pageSetUpPr.fitToPage = True
info.print_title_rows = "1:1"

wb.save(OUTPUT)
print("SAVED=" + OUTPUT)
print("SHEETS=" + ",".join(wb.sheetnames))
print("TASKS=" + str(len(ROWS)))
print("MAIN_FILTER=A1:L" + str(LAST))
print("SUMMARY_FILTER=A1:L" + str(SM_LAST))
