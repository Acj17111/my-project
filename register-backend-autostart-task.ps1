#requires -Version 5.1
<#
.SYNOPSIS
  Register / remove a scheduled task that starts the backend at boot, so
  nobody has to run the launcher by hand.

.DESCRIPTION
  Counterpart of register-pg-autostart-task.ps1. Same structure, same
  verification style, different target: that task ensures the PostgreSQL
  service is up, this one ensures the node backend (port 4174) is up.

  Task name: Backend-HTTP-Autostart-Ensure

  Execution context, and why:
    - User SYSTEM with LogonType ServiceAccount and RunLevel Highest.
      The backend must be available before anyone logs in. A per-user task
      would only run after that user signed in, which defeats the purpose.
    - Boot trigger with a 45s delay. Longer than the PostgreSQL task's 30s
      because the backend loads the entire dataset from the cloud SDK at
      startup (about 6-7s in testing) and should not compete with service
      start-up for disk and network.

  Initialisation performed by the backend itself (the task only launches it):
    1. CloudStore.load()          loads all collections from the cloud SDK;
                                  failure throws, so the process exits rather
                                  than serving an empty database.
    2. OpsEngine()                builds in-memory indexes over the data.
    3. purgeExpiredArchives()     physically removes soft-deleted archives
                                  past the retention window, BEFORE listen,
                                  so no request ever sees a stale index.
    4. server.listen(4174)        binds the port.

  Dependency on PostgreSQL: none. The backend talks to the cloud SDK
  (config/cloud.json, mode=cloud), not to the local cluster. The task
  therefore declares no service dependency and does not wait for
  postgresql-17. Ordering between the two tasks is irrelevant.

  Failure handling:
    - RestartCount 3, RestartInterval 1 minute: cloud load can fail
      transiently (network, SDK throttling); one failure should not leave the
      platform down until someone notices.
    - ExecutionTimeLimit 5 minutes: the script itself gives up after 60s of
      health polling, so 5 minutes is a backstop against a wedged interpreter.
    - StartWhenAvailable: if the machine was off at trigger time, run later.

  Triggers (two, both required):
    1. Boot, delay PT45S  — start at machine startup.
    2. Time, every PT5M for P3650D — WATCHDOG. Re-runs the launcher every
       5 minutes; if /api/health is DOWN it starts the backend, if UP it
       exits immediately. Without it, a backend that crashes mid-run stays
       down until the next reboot.

    【2026-12-11 补第 2 个】原来本脚本只建 Boot 触发器，而线上那份任务
    其实是「Boot + 每 5 分钟巡检」——巡检是别人手工加的，脚本不知道。
    重跑本脚本（-Force 先 Unregister 再 Register）就把巡检静默抹掉了：
    任务照样 Ready、结果照样 0，但服务崩了不再自愈。
    实测 logs/backend-autostart-task.log 里 425 次 "already running" 巡检
    对应 4 次真正拉起 —— 巡检器的价值全在这份自愈能力上。
    现在两个触发器都由本脚本创建，且 Verify 段会断言巡检存在且间隔 PT5M。

.PARAMETER TargetScript
  Script to schedule. Default: start-backend-via-launcher.ps1 next to this file.
  
  【2026-12-11 改】原来是 start-backend-service.ps1 —— 那是旧机制：自己用
  cmd + WMI 拉 node，写 logs\backend-service.pid 与 backend-service.log，
  与手工启动的 start_service.mjs 各写一套 PID，stop_service.mjs 管不到开机
  自启的那个实例。包装脚本 start-backend-via-launcher.ps1 已改为全部委托
  start_service.mjs，共用 logs\service.pid。默认值必须跟着改，否则任何人
  重跑一次本注册脚本，就会把任务改回旧机制、冲掉统一成果。

.PARAMETER TaskName
  Scheduled task name. Default: Backend-HTTP-Autostart-Ensure

.PARAMETER Unregister
  Remove the task instead of creating it.

.PARAMETER Show
  Print the current task definition and last result, then exit.

.EXAMPLE
  Register (idempotent):
  powershell -NoProfile -ExecutionPolicy Bypass -File .\register-backend-autostart-task.ps1

.EXAMPLE
  Inspect:
  powershell -NoProfile -ExecutionPolicy Bypass -File .\register-backend-autostart-task.ps1 -Show

.EXAMPLE
  Remove:
  powershell -NoProfile -ExecutionPolicy Bypass -File .\register-backend-autostart-task.ps1 -Unregister
#>
[CmdletBinding()]
param(
    [string]$TargetScript,
    [string]$TaskName = 'Backend-HTTP-Autostart-Ensure',
    [switch]$Unregister,
    [switch]$Show
)

$ErrorActionPreference = 'Stop'

# $PSScriptRoot is empty while param() defaults are evaluated in Windows
# PowerShell 5.1, so resolve the directory after binding.
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = (Get-Location).Path }
if (-not $TargetScript) { $TargetScript = Join-Path $ScriptDir 'start-backend-via-launcher.ps1' }

$LogDir  = Join-Path $ScriptDir 'logs'
$LogFile = Join-Path $LogDir 'backend-autostart-task.log'

function Write-Section {
    param([string]$Text)
    Write-Host ''
    Write-Host ('=== ' + $Text + ' ===')
}

function Get-TaskResultText {
    param([long]$Code)
    switch ($Code) {
        0          { return '(success)' }
        267011     { return '(task has not yet run)' }
        267009     { return '(task is currently running)' }
        2147942401 { return '(0x80070001 incorrect function)' }
        2147942405 { return '(0x80070005 access denied)' }
        default    { return '' }
    }
}

# ----------------------------------------------------------------------
# Read-only inspection
# ----------------------------------------------------------------------
if ($Show) {
    Write-Section 'Current task'
    $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $t) {
        Write-Host ('Task not found: ' + $TaskName)
        Write-Host 'Run this script without -Show to create it.'
        exit 1
    }
    Write-Host ('TaskName   : ' + $t.TaskName)
    Write-Host ('State      : ' + $t.State)
    Write-Host ('UserId     : ' + $t.Principal.UserId)
    Write-Host ('RunLevel   : ' + $t.Principal.RunLevel)
    Write-Host ('LogonType  : ' + $t.Principal.LogonType)
    foreach ($a in $t.Actions) {
        Write-Host ('Action     : ' + $a.Execute)
        Write-Host ('Arguments  : ' + $a.Arguments)
        Write-Host ('WorkDir    : ' + $a.WorkingDirectory)
    }
    foreach ($tr in $t.Triggers) {
        Write-Host ('Trigger    : ' + $tr.CimClass.CimClassName + ' delay=' + $tr.Delay)
    }
    $i = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($i) {
        Write-Host ('LastRun    : ' + $i.LastRunTime)
        Write-Host ('LastResult : ' + $i.LastTaskResult + ' ' + (Get-TaskResultText $i.LastTaskResult))
    }
    exit 0
}

# ----------------------------------------------------------------------
# Remove
# ----------------------------------------------------------------------
if ($Unregister) {
    Write-Section 'Unregister'
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Host ('[REMOVED] ' + $TaskName)
    }
    else {
        Write-Host ('[SKIP] task did not exist: ' + $TaskName)
    }
    exit 0
}

# ----------------------------------------------------------------------
# Register
# ----------------------------------------------------------------------
Write-Section 'Preflight'

if (-not (Test-Path $TargetScript)) {
    throw ('Target script not found: ' + $TargetScript)
}
Write-Host ('Target script : ' + $TargetScript)

New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
Write-Host ('Log file      : ' + $LogFile)
Write-Host ('Task log      : ' + (Join-Path $LogDir 'backend-service.log'))

$workingDir = Split-Path -Parent $TargetScript
Write-Host ('Working dir   : ' + $workingDir)

$psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path $psExe)) {
    throw ('Windows PowerShell not found: ' + $psExe)
}
Write-Host ('Interpreter   : ' + $psExe)

Write-Section 'Register'

# -Command, not -File. Verified during testing: with -File the node process
# started by the script is torn down when the hosting interpreter exits, so
# the backend came up healthy and then vanished seconds later. -Command keeps
# the wrapper alive for the duration of the call and the detached child
# survives.
#
# -ExecutionPolicy Bypass is required: machine policy is Restricted.
#
# Output goes through Out-File -Encoding utf8 rather than *>>, because *>>
# writes UTF-16LE with a BOM and the log looks like garbage in tail/grep.
# The script writes its own backend stdout/stderr to logs\backend-service.log,
# so this task log captures only the script's own progress lines.
$logForTask = $LogFile

# Resolve node.exe at registration time and bake the absolute path into the
# task. A SYSTEM-context task has a system PATH that omits per-user tool
# directories, so Get-Command node fails there even though it works in an
# interactive shell. Passing -NodeExe explicitly removes that dependency
# entirely, and also keeps the task correct if PATH changes later.
$nodeExe = $null
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCmd) { $nodeExe = $nodeCmd.Source }
if (-not $nodeExe) {
    $hit = Get-ChildItem -Path (Join-Path $env:USERPROFILE '.workbuddy\binaries\node\versions') `
                         -Filter 'node.exe' -Recurse -ErrorAction SilentlyContinue |
           Sort-Object FullName -Descending | Select-Object -First 1
    if ($hit) { $nodeExe = $hit.FullName }
}
if (-not $nodeExe) {
    throw 'node.exe not found while registering. Pass a node path by editing $nodeExe.'
}
Write-Host ('Node exe      : ' + $nodeExe)

$nodeArg = " -NodeExe '$nodeExe'"
$argLine = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command " +
           "`"& '$TargetScript'$nodeArg *>&1 | Out-File -FilePath '$logForTask' -Encoding utf8 -Append; exit `$LASTEXITCODE`""

$action = New-ScheduledTaskAction -Execute $psExe -Argument $argLine -WorkingDirectory $workingDir

# 45s delay: the backend loads the whole dataset from the cloud at startup
# (about 6-7s in testing) and should not compete with service start-up.
$bootTrigger = New-ScheduledTaskTrigger -AtStartup
$bootTrigger.Delay = 'PT45S'

# 【2026-12-11 补 · 巡检触发器】原来只建 Boot 触发器，任务只在开机时跑一次。
# 而实际线上跑的这份任务**还有**一个每 5 分钟重复的 Time 触发器 —— 那是手工加的，
# 本脚本从来不知道它的存在。后果：任何人重跑一次本脚本（-Force 会先 Unregister
# 再 Register），巡检触发器就被静默抹掉，「开机自启」退化成「只在开机时启一次」，
# 服务中途崩了不会自愈。
#
# 实测依据（logs/backend-autostart-task.log）：425 次 "already running" 巡检
# 对应 4 次真正拉起 —— 巡检器的价值全在这 5 分钟一次的自愈上。
#
# repetition duration 3650 天：PowerShell 的 -RepetitionDuration 不接受无限，
# 取 10 年为事实上限（与手工加的那份一致）。到期后重跑本脚本即可续。
$watchTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date `
    -RepetitionInterval (New-TimeSpan -Minutes 5) `
    -RepetitionDuration (New-TimeSpan -Days 3650)

$trigger = @($bootTrigger, $watchTrigger)

$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest

$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 5) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1)

$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing) {
    Write-Host ('[UPDATE] task already exists, replacing: ' + $TaskName)
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}

Register-ScheduledTask -TaskName $TaskName `
    -Action $action `
    -Trigger $trigger `
    -Principal $principal `
    -Settings $settings `
    -Description 'Start the node backend (server/index.js, port 4174) at boot if it is not already healthy. Runs start-backend-via-launcher.ps1 once (delegates to scripts/start_service.mjs), no resident process.' `
    -Force | Out-Null

Write-Host ('[REGISTERED] ' + $TaskName)

# ----------------------------------------------------------------------
# Post-registration verification
# ----------------------------------------------------------------------
Write-Section 'Verify'

$t = Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop
$failures = @()

if ($t.Principal.UserId -ne 'SYSTEM') {
    $failures += ('UserId expected SYSTEM, actual ' + $t.Principal.UserId)
}
if ($t.Principal.RunLevel -ne 'Highest') {
    $failures += ('RunLevel expected Highest, actual ' + $t.Principal.RunLevel)
}
if ($t.Triggers.Count -eq 0 -or $t.Triggers[0].CimClass.CimClassName -notmatch 'BootTrigger') {
    $failures += 'Trigger is not a boot trigger'
}
# 【2026-12-11 补】必须同时有巡检触发器（Time + 每 5 分钟重复）。
# 只验 Boot 的话，「巡检被抹掉」这类回归验不出来 —— 而这正是本轮实际踩到的坑
# （重跑脚本后 Time 触发器消失，任务仍 Ready、结果仍 0，看起来一切正常）。
$watch = @($t.Triggers) | Where-Object { $_.CimClass.CimClassName -match 'TimeTrigger' }
if (-not $watch) {
    $failures += 'Missing watchdog (Time) trigger: service will not self-heal after a mid-run crash'
} elseif ($watch[0].Repetition.Interval -ne 'PT5M') {
    $failures += ('Watchdog repetition expected PT5M, actual ' + $watch[0].Repetition.Interval)
}
if ($t.Actions[0].Execute -notmatch 'powershell\.exe$') {
    $failures += ('Unexpected interpreter: ' + $t.Actions[0].Execute)
}
if ($t.Actions[0].Arguments -notmatch [regex]::Escape($TargetScript)) {
    $failures += 'Action does not reference the target script'
}
# Match the -File switch specifically. A plain '-File ' substring also hits
# Out-File's -FilePath parameter, which produced a false failure on the first
# run. Require a quote after the switch, which only the -File form has.
if ($t.Actions[0].Arguments -match '-File\s+[\"'']') {
    $failures += 'Action must use -Command, not -File: with -File the child node process dies with the wrapper'
}
if ($t.Actions[0].Arguments -notmatch 'Out-File') {
    $failures += 'Action must pipe output through Out-File; otherwise the log is empty or UTF-16'
}
if ($t.Actions[0].Arguments -notmatch 'utf8') {
    $failures += 'Action must write the log as utf8, not the default UTF-16'
}

Write-Host ('TaskName   : ' + $t.TaskName)
Write-Host ('State      : ' + $t.State)
Write-Host ('UserId     : ' + $t.Principal.UserId)
Write-Host ('RunLevel   : ' + $t.Principal.RunLevel)
foreach ($tr in $t.Triggers) {
    $rep = if ($tr.Repetition -and $tr.Repetition.Interval) { ' repeat=' + $tr.Repetition.Interval } else { '' }
    Write-Host ('Trigger    : ' + $tr.CimClass.CimClassName + ' delay=' + $tr.Delay + $rep)
}
Write-Host ('Action     : ' + $t.Actions[0].Execute)
Write-Host ('Arguments  : ' + $t.Actions[0].Arguments)

if ($failures.Count -gt 0) {
    Write-Host ''
    foreach ($f in $failures) { Write-Host ('  [FAIL] ' + $f) }
    Write-Host 'RESULT=FAIL (task registered but configuration is not as expected)'
    exit 1
}

Write-Host ''
Write-Host 'RESULT=PASS (boot task registered and verified)'
Write-Host ''
Write-Host 'Next: prove it actually runs.'
Write-Host ('  Start-ScheduledTask -TaskName ''' + $TaskName + '''')
Write-Host ('  Get-ScheduledTaskInfo -TaskName ''' + $TaskName + '''')
Write-Host ('  Get-Content ''' + $LogFile + ''' -Tail 20')
exit 0
