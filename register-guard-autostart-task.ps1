#requires -Version 5.1
<#
.SYNOPSIS
  Register / remove a scheduled task that starts the editor_sdk guard watchdog
  (scripts/guard_editor_sdk.ps1 -Loop -Probe -IntervalSec 60) at boot.

.DESCRIPTION
  Makes the editor_sdk watchdog self-healing without a manual command after a
  reboot. Mirrors the structure of register-backend-autostart-task.ps1.

  Task name: EditorSdk-Guard-Autostart

  Why a scheduled task and not a manual -Loop:
    The guard is a long-lived PowerShell process. Previously it was only started
    by hand (or by the WorkBuddy sandbox session); after a reboot nobody started
    it again. This task starts it at boot, SYSTEM context, so it survives logoff.

  Action:
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File <guard_editor_sdk.ps1>
                    -Loop -Probe -IntervalSec 60
  Working dir: repo root (so guard writes logs\editor-sdk-guard.jsonl).

  Triggers:
    Boot (AtStartup) with 30s delay. No repeating trigger needed: the guard
    itself loops forever every IntervalSec.

  Settings:
    ExecutionTimeLimit = 0 (unlimited) because the guard is an intentionally
    resident process; StartWhenAvailable so a missed boot run is caught up.

.PARAMETER TaskName
  Scheduled task name. Default: EditorSdk-Guard-Autostart

.PARAMETER Unregister
  Remove the task instead of creating it.

.PARAMETER Show
  Print the current task definition and last result, then exit.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\register-guard-autostart-task.ps1

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\register-guard-autostart-task.ps1 -Show
#>
[CmdletBinding()]
param(
    [string]$TaskName = 'EditorSdk-Guard-Autostart',
    [switch]$Unregister,
    [switch]$Show
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = (Get-Location).Path }
$Root       = $ScriptDir
$Guard      = Join-Path $ScriptDir 'scripts\guard_editor_sdk.ps1'
$LogDir     = Join-Path $Root 'logs'
$LogFile    = Join-Path $LogDir 'editor-sdk-guard.jsonl'

function Write-Section { param([string]$Text); Write-Host ''; Write-Host ('=== ' + $Text + ' ===') }

# ----------------------------------------------------------------------
# Read-only inspection
# ----------------------------------------------------------------------
if ($Show) {
    Write-Section 'Current task'
    $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $t) { Write-Host ('Task not found: ' + $TaskName); exit 1 }
    Write-Host ('TaskName   : ' + $t.TaskName)
    Write-Host ('State      : ' + $t.State)
    Write-Host ('UserId     : ' + $t.Principal.UserId)
    Write-Host ('RunLevel   : ' + $t.Principal.RunLevel)
    foreach ($a in $t.Actions) {
        Write-Host ('Action     : ' + $a.Execute)
        Write-Host ('Arguments  : ' + $a.Arguments)
        Write-Host ('WorkDir    : ' + $a.WorkingDirectory)
    }
    foreach ($tr in $t.Triggers) { Write-Host ('Trigger    : ' + $tr.CimClass.CimClassName + ' delay=' + $tr.Delay) }
    $i = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($i) { Write-Host ('LastRun    : ' + $i.LastRunTime); Write-Host ('LastResult : ' + $i.LastTaskResult) }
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
    } else {
        Write-Host ('[SKIP] task did not exist: ' + $TaskName)
    }
    exit 0
}

# ----------------------------------------------------------------------
# Register
# ----------------------------------------------------------------------
Write-Section 'Preflight'
if (-not (Test-Path $Guard)) { throw ('Guard script not found: ' + $Guard) }
$psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path $psExe)) { throw ('Windows PowerShell not found: ' + $psExe) }
if (-not (Test-Path (Join-Path $ScriptDir 'scripts\check_editor_sdk.mjs'))) {
    throw 'check_editor_sdk.mjs not found next to guard_editor_sdk.ps1'
}
Write-Host ('Guard script : ' + $Guard)
Write-Host ('Interpreter  : ' + $psExe)

Write-Section 'Register'
$argLine = '-NoProfile -ExecutionPolicy Bypass -File "' + $Guard + '" -Loop -Probe -IntervalSec 60'
$action  = New-ScheduledTaskAction -Execute $psExe -Argument $argLine -WorkingDirectory $Root

$bootTrigger = New-ScheduledTaskTrigger -AtStartup
$bootTrigger.Delay = 'PT30S'

$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Seconds 0) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1)

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Write-Host ('[UPDATE] task already exists, replacing: ' + $TaskName)
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}

Register-ScheduledTask -TaskName $TaskName `
    -Action $action `
    -Trigger $bootTrigger `
    -Principal $principal `
    -Settings $settings `
    -Description 'editor_sdk 空转看门狗（guard_editor_sdk.ps1 -Loop -Probe -IntervalSec 60）：开机自启，每 60s 巡检（只检测不重启；2026-12-24 去掉 -Restart，重启会让 editor_sdk 掉线数分钟）。' `
    -Force | Out-Null
Write-Host ('[REGISTERED] ' + $TaskName)

# ----------------------------------------------------------------------
# Verify
# ----------------------------------------------------------------------
Write-Section 'Verify'
$t = Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop
$failures = @()
if ($t.Principal.UserId -ne 'SYSTEM') { $failures += ('UserId expected SYSTEM, actual ' + $t.Principal.UserId) }
if ($t.Principal.RunLevel -ne 'Highest') { $failures += ('RunLevel expected Highest, actual ' + $t.Principal.RunLevel) }
if ($t.State -ne 'Ready') { $failures += ('State expected Ready, actual ' + $t.State) }
if ($t.Actions.Count -lt 1) { $failures += 'no action' }
elseif ($t.Actions[0].Arguments -notmatch '-Loop' -or $t.Actions[0].Arguments -notmatch '-Probe') {
    $failures += ('action args missing -Loop/-Probe: ' + $t.Actions[0].Arguments)
} elseif ($t.Actions[0].Arguments -match '-Restart') {
    $failures += ('action args should NOT contain -Restart (只检测不重启): ' + $t.Actions[0].Arguments)
}
if ($t.Triggers.Count -lt 1) { $failures += 'no trigger' }
else { $cls = $t.Triggers[0].CimClass.CimClassName; if ($cls -notmatch 'Startup' -and $cls -notmatch 'Boot') { $failures += ('trigger expected boot, actual ' + $cls) } }
if ($t.Settings.ExecutionTimeLimit -ne 'PT0S') { $failures += ('ExecutionTimeLimit expected PT0S, actual ' + $t.Settings.ExecutionTimeLimit) }

Write-Host ('TaskName : ' + $t.TaskName)
Write-Host ('State    : ' + $t.State)
Write-Host ('UserId   : ' + $t.Principal.UserId)
Write-Host ('RunLevel : ' + $t.Principal.RunLevel)
foreach ($a in $t.Actions) { Write-Host ('Action   : ' + $a.Execute + ' ' + $a.Arguments) }
foreach ($tr in $t.Triggers) { Write-Host ('Trigger  : ' + $tr.CimClass.CimClassName + ' delay=' + $tr.Delay) }
Write-Host ('TimeLimit: ' + $t.Settings.ExecutionTimeLimit)

if ($failures.Count -gt 0) {
    Write-Host ''
    Write-Host ('[FAIL] verification found problems:')
    foreach ($f in $failures) { Write-Host ('  - ' + $f) }
    exit 1
}
Write-Host ''
Write-Host ('[OK] task registered and verified')
exit 0
