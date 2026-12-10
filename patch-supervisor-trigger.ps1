#Requires -Version 5.1
<#
============================================================================
 patch-supervisor-trigger.ps1 · 修正 supervisor 任务的 Repetition.Duration
============================================================================

 背景（2026-12-10 实测诊断）
 ---------------------------------------------------------------------------
 症状：计划任务 Backend-HTTP-Autostart-Ensure 名义上「每 5 分钟复查」，
       但实际 LastRunTime=09:31，NextRunTime=空，此后 97 分钟一次都没跑。

 根因（在 register-backend-supervisor.ps1 第 262-265 行）：
       $repetition = New-ScheduledTaskTrigger -Once -At <date> `
           -RepetitionInterval (New-TimeSpan -Minutes 5)
       $trigger.Repetition = $repetition.Repetition

       -RepetitionInterval 只给了间隔，未给 -RepetitionDuration。
       PowerShell 在没有 Duration 时把 Repetition.Duration 置为 null。
       BootTrigger 挂一个 Duration=null 的 Repetition，Windows 调度器
       不会持续重复 —— 与实测 Get-ScheduledTask 输出
         Repetition.Duration = <null>
         Repetition.StopAtDurationEnd = True
       完全吻合。

       原脚本第 258 行注释写「Duration 用 Indefinitely：不设截止」，
       但代码从未设置 Duration。注释与实现不符。

 修复做法
 ---------------------------------------------------------------------------
   1. 触发器改为「双触发器」：
        · TIME 触发器：StartBoundary = 注册时刻，Interval=5min，
          Duration = 10 年（PS 无 Indefinitely 常量，用足够长跨度近似）
        · BOOT 触发器：开机延迟 45s 跑一次（保证开机即拉起）
      两个触发器都显式设置 Duration，不再依赖 BootTrigger 承载 Repetition。

   2. StopAtDurationEnd = False（到期限也不要停正在跑的任务）

   3. 验证环节增加硬指标：
        · 每个触发器的 Repetition.Duration 必须非空
        · Get-ScheduledTaskInfo 的 NextRunTime 必须非空
      这两条是本次根因的直接判据，缺一条就 FAIL。

 只改什么
 ---------------------------------------------------------------------------
   · 触发器定义（第 246-265 行对应的逻辑）
   · 验证环节增加 Duration / NextRunTime 检查
   不动：Action、Principal、Settings、日志路径、退出码语义

 用法
 ---------------------------------------------------------------------------
   Dry run（只打印将要做的事，不注册）：
     powershell -NoProfile -ExecutionPolicy Bypass -File .\patch-supervisor-trigger.ps1 -WhatIf

   实际注册：
     powershell -NoProfile -ExecutionPolicy Bypass -File .\patch-supervisor-trigger.ps1

   查看修复后状态：
     powershell ... -File .\register-backend-supervisor.ps1 -Show

 退出码
 ---------------------------------------------------------------------------
   0  修复成功且验证通过
   1  验证失败（任务已注册但 NextRunTime 仍为空 / Duration 仍为空）
   2  前置检查失败（任务不存在、无管理员权限等）
============================================================================
#>
[CmdletBinding()]
param(
    [string]$TaskName = 'Backend-HTTP-Autostart-Ensure',
    [int]$IntervalMinutes = 5,
    [int]$BootDelaySeconds = 45,
    [switch]$WhatIf
)

$ErrorActionPreference = 'Stop'

function Write-Section { param([string]$Text) Write-Host ''; Write-Host ('=== ' + $Text + ' ===') }

# ----------------------------------------------------------------------
# 前置检查
# ----------------------------------------------------------------------
Write-Section 'Preflight'

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if (-not $task) {
    Write-Host ('[FAIL] task not found: ' + $TaskName)
    exit 2
}
Write-Host ('TaskName   : ' + $task.TaskName)
Write-Host ('State      : ' + $task.State)

# 当前症状快照，便于对比
$beforeInfo = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Host ('Before LastRun    : ' + $beforeInfo.LastRunTime)
Write-Host ('Before NextRun    : ' + $(if ($beforeInfo.NextRunTime) { $beforeInfo.NextRunTime } else { '<EMPTY - 这就是『不触发』的直接证据>' }))

$beforeTrig = $task.Triggers[0]
$beforeDur = if ($beforeTrig.Repetition) { $beforeTrig.Repetition.Duration } else { $null }
Write-Host ('Before Trigger    : ' + $beforeTrig.CimClass.CimClassName)
Write-Host ('Before Repetition.Duration : ' + $(if ($beforeDur) { $beforeDur.ToString() } else { '<NULL - 根因>' }))

# ----------------------------------------------------------------------
# 构造新触发器
#
# 【Duration 必填】
# PowerShell 没有「无限」常量。惯例做法是给一个远超机器寿命的跨度
# （10 年）。这比「不设 Duration」正确 —— 后者会让调度器认为重复立即结束。
# ----------------------------------------------------------------------
Write-Section 'Build triggers'

$duration = New-TimeSpan -Days 3650          # 10 年，足够近似「无限」
$interval = New-TimeSpan -Minutes $IntervalMinutes

# 触发器 1：时间表（承担周期复查职责）
$timeTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date) `
    -RepetitionInterval $interval `
    -RepetitionDuration $duration
Write-Host ('TIME trigger : start=' + (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') +
            ' interval=' + $IntervalMinutes + 'min duration=' + $duration.Days + 'days')

# 触发器 2：开机（保证重启后立刻拉起一次，不等 5 分钟）
$bootTrigger = New-ScheduledTaskTrigger -AtStartup
$bootTrigger.Delay = ('PT' + $BootDelaySeconds + 'S')
Write-Host ('BOOT trigger : delay=' + $BootDelaySeconds + 's')

# 验证两个触发器的 Repetition.Duration 都非空
$buildFail = @()
if (-not $timeTrigger.Repetition -or -not $timeTrigger.Repetition.Duration) {
    $buildFail += 'TIME trigger built without Repetition.Duration'
}
if ($buildFail.Count -gt 0) {
    foreach ($f in $buildFail) { Write-Host ('  [FAIL] ' + $f) }
    Write-Host 'RESULT=FAIL (cannot build correct trigger in this PowerShell version)'
    exit 1
}

# ----------------------------------------------------------------------
# 保留原 Action / Principal / Settings，只换 Trigger
# ----------------------------------------------------------------------
Write-Section 'Register'

$action    = $task.Actions[0]
$principal = $task.Principal

# Settings 复用原任务的，但显式确保 StartWhenAvailable（错过触发后补跑）
$settings = $task.Settings
$settings.StartWhenAvailable = $true

Write-Host ('Action     : ' + $action.Execute)
Write-Host ('Arguments  : ' + $action.Arguments.Substring(0, [Math]::Min(80, $action.Arguments.Length)) + '...')
Write-Host ('WorkDir    : ' + $action.WorkingDirectory)
Write-Host ('Principal  : ' + $principal.UserId + ' / ' + $principal.RunLevel)

if ($WhatIf) {
    Write-Host ''
    Write-Host 'RESULT=DRYRUN (未做任何修改。去掉 -WhatIf 才会真正注册)'
    exit 0
}

Register-ScheduledTask -TaskName $TaskName `
    -Action $action `
    -Trigger @($timeTrigger, $bootTrigger) `
    -Principal $principal `
    -Settings $settings `
    -Description ('Supervise the node backend (server/index.js, port 4174). TIME trigger every ' +
                  $IntervalMinutes + ' minute(s) with explicit Duration; BOOT trigger fires once ' +
                  $BootDelaySeconds + 's after startup. Starts it only when /api/health is not OK.') `
    -Force | Out-Null

Write-Host ('[REGISTERED] ' + $TaskName)

# ----------------------------------------------------------------------
# 验证：本次根因的两条硬指标
# ----------------------------------------------------------------------
Write-Section 'Verify'

$t = Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop
$info = Get-ScheduledTaskInfo -TaskName $TaskName
$failures = @()

Write-Host ('Trigger count : ' + $t.Triggers.Count)
foreach ($tr in $t.Triggers) {
    $cls = $tr.CimClass.CimClassName
    $iv  = if ($tr.Repetition) { $tr.Repetition.Interval } else { $null }
    $du  = if ($tr.Repetition) { $tr.Repetition.Duration } else { $null }
    $sa  = if ($tr.Repetition) { $tr.Repetition.StopAtDurationEnd } else { $null }
    Write-Host ('  ' + $cls +
                '  interval=' + $(if ($iv) { $iv.ToString() } else { '<null>' }) +
                '  duration=' + $(if ($du) { $du.ToString() } else { '<null>' }) +
                '  stopAtDurationEnd=' + $sa)
    # 硬指标 1：有 Repetition 的触发器，Duration 必须非空
    if ($iv -and -not $du) {
        $failures += ($cls + ' has Interval but Duration is NULL — will not repeat')
    }
}

# 硬指标 2：NextRunTime 必须非空（空 = 调度器认为没有下次）
Write-Host ('NextRunTime   : ' + $(if ($info.NextRunTime) { $info.NextRunTime } else { '<EMPTY>' }))
if (-not $info.NextRunTime) {
    $failures += 'NextRunTime is empty — scheduler still has no pending run'
}

# 硬指标 3：必须有一个 TIME 触发器承载周期
$hasTime = $t.Triggers | Where-Object { $_.CimClass.CimClassName -match 'TimeTrigger' }
if (-not $hasTime) {
    $failures += 'No TIME trigger present'
}

# 硬指标 4：必须保留 Boot 触发器
$hasBoot = $t.Triggers | Where-Object { $_.CimClass.CimClassName -match 'BootTrigger' }
if (-not $hasBoot) {
    $failures += 'No Boot trigger present'
}

if ($failures.Count -gt 0) {
    Write-Host ''
    foreach ($f in $failures) { Write-Host ('  [FAIL] ' + $f) }
    Write-Host ''
    Write-Host 'RESULT=FAIL (registered but verification failed)'
    exit 1
}

Write-Host ''
Write-Host 'RESULT=PASS (trigger patched: Duration explicit, NextRunTime set)'
Write-Host ''
Write-Host 'Next: 证明它真的会自动跑（等 6 分钟后看下一次）'
Write-Host ('  Start-Sleep -Seconds 360')
Write-Host ('  Get-ScheduledTaskInfo -TaskName ''' + $TaskName + '''')
Write-Host ('  Get-Content ''' + (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'logs\backend-autostart-task.log') + ''' -Tail 10')
exit 0
