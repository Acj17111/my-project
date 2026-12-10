#Requires -Version 5.1
<#
============================================================================
 register-backend-supervisor.ps1 · 用 SYSTEM 计划任务托管后端服务
============================================================================

 用途
 ---------------------------------------------------------------------------
 把「后端服务由谁拉起」这件事统一交给 SYSTEM 计划任务，消除「手工启动」
 与「开机自启」两套机制并存的局面。

 与 register-backend-autostart-task.ps1 的区别（重要）
 ---------------------------------------------------------------------------
 旧脚本做的事：注册一个 **只在开机时跑一次** 的任务，拉起服务后退出。
               服务被杀死后，任务不会管。

 本脚本做的事：注册一个 **开机 + 每 5 分钟复查** 的任务。
               每次执行都走同一个包装脚本 start-backend-via-launcher.ps1，
               而该脚本第一件事是打 /api/health：
                 健康  → 直接退出 0（幂等，不重复启动）
                 不健康 → 调 start_service.mjs 拉起
               于是「服务被杀」会在 5 分钟内被自动修复。

 为什么用这个模式而不是「任务常驻守着 node」
 ---------------------------------------------------------------------------
 常驻模式要求任务进程一直活着，会撞上两个限制：
   · 任务默认有执行时限（ExecutionTimeLimit），超时会被强杀
   · 服务本身已经 detached，不需要再挂一个守卫

 「周期复查 + 幂等拉起」的模式下，任务每次只活几秒，天然避开时限问题，
 也不会产生常驻进程。代价是最坏有 5 分钟的检测空窗（可调）。

 任务配置
 ---------------------------------------------------------------------------
   执行账户   SYSTEM（ServiceAccount），RunLevel Highest
   触发器     BootTrigger + 延迟 45 秒
             ＋ 启动后每 5 分钟重复（Indefinitely）
   动作       包装脚本，绝对路径
   运行路径   D:\workbuddy\2026-11-13-19-31-51
   并发       MultipleInstances = IgnoreNew（上一次没跑完不叠加）
   失败重试   失败后每 1 分钟重试，最多 3 次
   执行时限   5 分钟（包装脚本实测 < 95 秒，余量充足）
   电源       AllowStartIfOnBatteries + DontStopIfGoingOnBatteries
   错过补跑   StartWhenAvailable（机器休眠错过触发时，唤醒后补一次）

 为什么 RunLevel Highest
 ---------------------------------------------------------------------------
 服务要 bind 0.0.0.0:4174、要读写 D:\workbuddy 下的 logs/ 与 data/。
 SYSTEM 本身权限足够，但显式 Highest 可避免某些组策略把 SYSTEM 降权后失败。

 日志
 ---------------------------------------------------------------------------
   任务自身输出   logs\backend-autostart-task.log（追加，UTF-8）
   服务 stdout    logs\service.out.log
   服务 stderr    logs\service.err.log
   服务 PID       logs\service.pid

 用法
 ---------------------------------------------------------------------------
   Register (idempotent):
     powershell -NoProfile -ExecutionPolicy Bypass -File .\register-backend-supervisor.ps1

   Inspect:
     powershell ... -File .\register-backend-supervisor.ps1 -Show

   Remove:
     powershell ... -File .\register-backend-supervisor.ps1 -Unregister

   Change check interval to 2 minutes:
     powershell ... -File .\register-backend-supervisor.ps1 -IntervalMinutes 2

 退出码
 ---------------------------------------------------------------------------
   0  注册/查看/注销成功
   1  前置检查或注册失败
============================================================================
#>
[CmdletBinding()]
param(
    [string]$TaskName = 'Backend-HTTP-Autostart-Ensure',
    [string]$TargetScript,
    [int]$IntervalMinutes = 5,
    [int]$BootDelaySeconds = 45,
    [switch]$Unregister,
    [switch]$Show
)

$ErrorActionPreference = 'Stop'

# $PSScriptRoot is not populated while param() defaults are evaluated in
# Windows PowerShell 5.1 —— 与其它脚本保持同样处理。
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
        267012     { return '(task was terminated)' }
        2147942401 { return '(0x80070001 incorrect function - usually a path problem)' }
        default    { return ('(code ' + $Code + ')') }
    }
}

# ----------------------------------------------------------------------
# -Show：打印当前定义后退出
# ----------------------------------------------------------------------
if ($Show) {
    $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $t) {
        Write-Host ('[NOT FOUND] ' + $TaskName)
        exit 1
    }
    $i = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue
    Write-Section 'Current task'
    Write-Host ('TaskName   : ' + $t.TaskName)
    Write-Host ('State      : ' + $t.State)
    Write-Host ('UserId     : ' + $t.Principal.UserId)
    Write-Host ('RunLevel   : ' + $t.Principal.RunLevel)
    Write-Host ('LogonType  : ' + $t.Principal.LogonType)
    Write-Host ('Action     : ' + $t.Actions[0].Execute)
    Write-Host ('Arguments  : ' + $t.Actions[0].Arguments)
    Write-Host ('WorkDir    : ' + $t.Actions[0].WorkingDirectory)
    foreach ($tr in $t.Triggers) {
        $line = 'Trigger    : ' + $tr.CimClass.CimClassName
        if ($tr.Delay) { $line += (' delay=' + $tr.Delay) }
        if ($tr.Repetition -and $tr.Repetition.Interval) {
            $line += (' repeat=' + $tr.Repetition.Interval)
            $line += (' duration=' + $tr.Repetition.Duration)
        }
        Write-Host $line
    }
    if ($t.Settings) {
        Write-Host ('MaxInst    : ' + $t.Settings.MultipleInstances)
        Write-Host ('Restart    : count=' + $t.Settings.RestartCount + ' interval=' + $t.Settings.RestartInterval)
        Write-Host ('TimeLimit  : ' + $t.Settings.ExecutionTimeLimit)
        Write-Host ('StartWhenAvailable : ' + $t.Settings.StartWhenAvailable)
    }
    if ($i) {
        Write-Host ('LastRun    : ' + $i.LastRunTime)
        Write-Host ('LastResult : ' + $i.LastTaskResult + ' ' + (Get-TaskResultText $i.LastTaskResult))
        Write-Host ('MissedRuns : ' + $i.NumberOfMissedRuns)
    }
    exit 0
}

# ----------------------------------------------------------------------
# -Unregister：注销后退出
# ----------------------------------------------------------------------
if ($Unregister) {
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Host ('[REMOVED] ' + $TaskName)
    } else {
        Write-Host ('[SKIP] task did not exist: ' + $TaskName)
    }
    exit 0
}

# ----------------------------------------------------------------------
# Preflight
# ----------------------------------------------------------------------
Write-Section 'Preflight'

if (-not (Test-Path $TargetScript)) {
    throw ('Target script not found: ' + $TargetScript)
}
# 【必须转成绝对路径】
# 2026-12-10 踩过：传相对路径 '.\start-backend-via-launcher.ps1' 时，
# 下面 Split-Path -Parent 会算出 WorkingDirectory='.'，
# 而开机时 SYSTEM 的工作目录不是项目目录，脚本必然找不到、任务静默失败。
$TargetScript = [System.IO.Path]::GetFullPath($TargetScript)
if (-not (Test-Path $TargetScript)) {
    throw ('Target script not found (after resolve): ' + $TargetScript)
}
Write-Host ('Target script : ' + $TargetScript)

New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
Write-Host ('Task log      : ' + $LogFile)

$WorkingDir = Split-Path -Parent $TargetScript
if (-not $WorkingDir -or $WorkingDir -eq '.') {
    throw ('WorkingDir resolved to an invalid path. Pass an absolute -TargetScript.')
}
Write-Host ('Working dir   : ' + $WorkingDir)

$psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path $psExe)) {
    throw ('Windows PowerShell not found: ' + $psExe)
}
Write-Host ('Interpreter   : ' + $psExe)

# node 路径在注册时解析成绝对路径烘焙进去。
# SYSTEM 上下文的 PATH 不含用户级 node 目录，Get-Command node 会失败。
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
    throw 'node.exe not found while registering. Install node or pass a known path.'
}
Write-Host ('Node exe      : ' + $nodeExe)

if ($IntervalMinutes -lt 1 -or $IntervalMinutes -gt 60) {
    throw ('IntervalMinutes must be between 1 and 60, got ' + $IntervalMinutes)
}
Write-Host ('Check interval: every ' + $IntervalMinutes + ' minute(s)')

# ----------------------------------------------------------------------
# Register
# ----------------------------------------------------------------------
Write-Section 'Register'

# -Command 而非 -File：-File 时宿主解释器退出会带走子进程（注册脚本里也记过）。
# -ExecutionPolicy Bypass：机器策略为 Restricted。
# Out-File 而非 *>>：*>> 写 UTF-16LE 带 BOM，tail/grep 看起来是乱码。
#
# 【必须先设 [Console]::OutputEncoding = UTF8】
# 2026-12-10 实测：node 输出 UTF-8（中 = 0xE4 0xB8 0xAD），但 PS 5.1 的管道
# 默认按系统 ANSI（GBK）解码，UTF-8 被当 GBK 读成「鈺斺晲鈺愨晲」这类乱码，
# 再以 UTF-8 写出 → 双重错乱。设 OutputEncoding 后 PS 才用 UTF-8 解码子进程输出。
$nodeArg  = " -NodeExe '$nodeExe'"
$argLine  = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command " +
            "`"[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; " +
            "& '$TargetScript'$nodeArg *>&1 | Out-File -FilePath '$LogFile' -Encoding utf8 -Append; exit `$LASTEXITCODE`""

$action = New-ScheduledTaskAction -Execute $psExe -Argument $argLine -WorkingDirectory $WorkingDir

# ----------------------------------------------------------------------
# 触发器：开机延迟启动 + 周期复查（双触发器）
#
# 【2026-12-10 重要修复】原实现在这里有个致命缺陷
#
# 旧写法：
#   $repetition = New-ScheduledTaskTrigger -Once -At <date> `
#       -RepetitionInterval (New-TimeSpan -Minutes $IntervalMinutes)
#   $trigger.Repetition = $repetition.Repetition
#
# **只给了 -RepetitionInterval，没给 -RepetitionDuration。**
# PowerShell 在缺 Duration 时把 Repetition.Duration 置为 null，
# BootTrigger 挂一个 Duration=null 的 Repetition，Windows 调度器
# 不会持续重复 —— 实测 104.6 分钟内应有 20 次触发，实际 0 次，
# NextRunTime 恒为空。托管完全失效，服务死后无人拉起。
#
# 当时第 258 行注释写「Duration 用 Indefinitely：不设截止」，
# 但代码从未设置 Duration。注释与实现不符是缺陷的直接来源。
#
# 现在改为：
#   ① TIME 触发器：StartBoundary=现在，Interval=N分钟，**Duration 显式给 10 年**
#   ② BOOT 触发器：开机延迟 45s 跑一次
# 两个触发器职责分离，不再让 BootTrigger 承载 Repetition。
#
# 【为什么 Duration 用 10 年而不是「无限」】
# PowerShell 没有 Indefinitely 常量。10 年（3650 天）远超机器寿命，
# 是「近似无限」的通行做法，且比「不设 Duration」正确得多。
# ----------------------------------------------------------------------
$repetitionDuration = New-TimeSpan -Days 3650
$repetitionInterval = New-TimeSpan -Minutes $IntervalMinutes

$timeTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date) `
    -RepetitionInterval $repetitionInterval `
    -RepetitionDuration $repetitionDuration

$bootTrigger = New-ScheduledTaskTrigger -AtStartup
$bootTrigger.Delay = ('PT' + $BootDelaySeconds + 'S')

# 构建后立刻自检：Duration 必须非空，否则后面注册出来还是废的
if (-not $timeTrigger.Repetition -or -not $timeTrigger.Repetition.Duration) {
    throw 'TIME trigger built without Repetition.Duration — refusing to register a broken supervisor'
}

$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest

# ExecutionTimeLimit 5 分钟：包装脚本实测最坏 < 95 秒（预检 + 健康等待 90s），
# 留 3 倍余量。若将来把 -TimeoutSeconds 调大，这里也要跟着放宽。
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
    -Trigger @($timeTrigger, $bootTrigger) `
    -Principal $principal `
    -Settings $settings `
    -Description ('Supervise the node backend (server/index.js, port 4174). TIME trigger every ' + $IntervalMinutes + ' minute(s) with explicit Duration; BOOT trigger fires once ' + $BootDelaySeconds + 's after startup. Starts it only when /api/health is not OK. No resident process.') `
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

# 【2026-12-10 修复】触发器断言改为双触发器 + Duration 非空 + NextRunTime 非空
#
# 旧断言只看 $t.Triggers[0] 的类型与 Repetition.Interval，
# **没检查 Duration** —— 这正是本次缺陷能溜过验证的原因：
# Interval 有值、类型是 BootTrigger，旧断言全过，但实际根本不重复。
$hasTime = $t.Triggers | Where-Object { $_.CimClass.CimClassName -match 'TimeTrigger' }
$hasBoot = $t.Triggers | Where-Object { $_.CimClass.CimClassName -match 'BootTrigger' }
if (-not $hasTime) { $failures += 'No TIME trigger present (repetition will not run)' }
if (-not $hasBoot) { $failures += 'No Boot trigger present' }

$timeRep = if ($hasTime) { $hasTime.Repetition } else { $null }
if (-not $timeRep -or -not $timeRep.Interval) {
    $failures += 'TIME trigger has no repetition interval (service would not be re-checked)'
}
if (-not $timeRep -or -not $timeRep.Duration) {
    $failures += 'TIME trigger Repetition.Duration is NULL — scheduler will NOT repeat (2026-12-10 defect)'
}

$taskInfo = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue
if ($taskInfo -and -not $taskInfo.NextRunTime) {
    $failures += 'NextRunTime is empty — scheduler has no pending run'
}

if ($t.Actions[0].WorkingDirectory -ne $WorkingDir) {
    $failures += ('WorkingDirectory mismatch: ' + $t.Actions[0].WorkingDirectory)
}
if ($t.Actions[0].Arguments -notmatch [regex]::Escape($TargetScript)) {
    $failures += 'Action arguments do not reference the target script path'
}

Write-Host ('TaskName   : ' + $t.TaskName)
Write-Host ('State      : ' + $t.State)
Write-Host ('UserId     : ' + $t.Principal.UserId)
Write-Host ('RunLevel   : ' + $t.Principal.RunLevel)
Write-Host ('Triggers   : ' + $t.Triggers.Count)
foreach ($tr in $t.Triggers) {
    $iv = if ($tr.Repetition) { $tr.Repetition.Interval } else { $null }
    $du = if ($tr.Repetition) { $tr.Repetition.Duration } else { $null }
    Write-Host ('  ' + $tr.CimClass.CimClassName +
                ' delay=' + $tr.Delay +
                ' repeat=' + $(if ($iv) { $iv.ToString() } else { '<null>' }) +
                ' duration=' + $(if ($du) { $du.ToString() } else { '<null>' }))
}
if ($taskInfo) {
    Write-Host ('NextRun    : ' + $(if ($taskInfo.NextRunTime) { $taskInfo.NextRunTime } else { '<EMPTY>' }))
}
Write-Host ('Action     : ' + $t.Actions[0].Execute)
Write-Host ('Arguments  : ' + $t.Actions[0].Arguments)
Write-Host ('WorkDir    : ' + $t.Actions[0].WorkingDirectory)
Write-Host ('MaxInst    : ' + $t.Settings.MultipleInstances)
Write-Host ('Restart    : count=' + $t.Settings.RestartCount + ' interval=' + $t.Settings.RestartInterval)
Write-Host ('TimeLimit  : ' + $t.Settings.ExecutionTimeLimit)

if ($failures.Count -gt 0) {
    Write-Host ''
    foreach ($f in $failures) { Write-Host ('  [FAIL] ' + $f) }
    Write-Host ''
    Write-Host 'RESULT=FAIL (task registered but verification found problems)'
    exit 1
}

Write-Host ''
Write-Host 'RESULT=PASS (supervisor task registered and verified)'
Write-Host ''
Write-Host 'Next: prove it actually supervises.'
Write-Host ('  Start-ScheduledTask -TaskName ''' + $TaskName + '''')
Write-Host ('  Get-ScheduledTaskInfo -TaskName ''' + $TaskName + '''')
Write-Host ('  Get-Content ''' + $LogFile + ''' -Tail 20')
exit 0
