#requires -Version 5.1
<#
.SYNOPSIS
  Register / remove a scheduled task that starts the editor_sdk guard watchdog
  (scripts/guard_editor_sdk.ps1 -Loop -Restart -Probe -IntervalSec 60) at boot.

.DESCRIPTION
  Makes the editor_sdk watchdog self-healing without a manual command after a
  reboot. Mirrors the structure of register-backend-autostart-task.ps1.

  Task name: EditorSdk-Guard-Autostart

  Why a scheduled task and not a manual -Loop:
    The guard is a long-lived PowerShell process. Previously it was only started
    by hand (or by the WorkBuddy sandbox session); after a reboot nobody started
    it again. This task starts it at boot, as the current user with S4U
    (no password, no interactive session, survives logoff).

  2026-12-25 change (SYSTEM -> current user / S4U):
    The SYSTEM task could not run the -Probe check: `Get-Command node` fails
    (node lives under ~\.workbuddy\binaries\node) and EDITOR_SDK_TOKEN is only
    present in the WorkBuddy session env (verified: SYSTEM / S4U / Interactive
    all report TOKENLEN=0). With probe = unavailable the busy-ignore branch
    never fired, so short CPU spikes were treated as hangs and editor_sdk was
    restarted again and again (114 busy-detected / 3 restarted since 16:06).
    Fixes in guard_editor_sdk.ps1: node resolved by absolute path, port/token
    read from logs\engine-mcp.json (written by `-SeedToken` from a session that
    has the token), and a 2-round confirmation when probe is unavailable.
    S4U is kept for the task principal so it still runs without an interactive
    login (it writes logs\engine-mcp.json only when the session has a token,
    which the task itself does not - run `-SeedToken` once from WorkBuddy).

  Action:
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File <guard_editor_sdk.ps1>
                    -Loop -Restart -Probe -IntervalSec 60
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
    [switch]$Show,
    [string]$RunAsUser = ''   # 任务运行身份；空 = 当前登录用户（DOMAIN\User）。2026-12-25 起不用 SYSTEM。
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = (Get-Location).Path }
$Root       = $ScriptDir
$Guard      = Join-Path $ScriptDir 'scripts\guard_editor_sdk.ps1'
$LogDir     = Join-Path $Root 'logs'
$LogFile    = Join-Path $LogDir 'editor-sdk-guard.jsonl'

# 2026-12-25：运行身份由 SYSTEM 改为「当前登录用户 + S4U」。
#   原因：SYSTEM / S4U / Interactive 三种身份实测都拿不到 EDITOR_SDK_TOKEN（它只存在于
#   WorkBuddy 会话进程环境里），但 S4U（不以 SYSTEM 身份）至少能用到「持久化 token 文件」
#   与「node 绝对路径」这两条探针回退；而且不依赖交互登录、不改用户密码。
#   仍保留 -RunAsUser 便于显式指定别的账号。
if (-not $RunAsUser) { $RunAsUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name }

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
    Write-Host ('LogonType  : ' + $t.Principal.LogonType)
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
$argLine = '-NoProfile -ExecutionPolicy Bypass -File "' + $Guard + '" -Loop -Restart -Probe -IntervalSec 60'
$action  = New-ScheduledTaskAction -Execute $psExe -Argument $argLine -WorkingDirectory $Root

$bootTrigger = New-ScheduledTaskTrigger -AtStartup
$bootTrigger.Delay = 'PT30S'

# 2026-12-25：SYSTEM → 当前用户（S4U）。S4U = 用登录用户的令牌但不需密码、不占交互会话，
#   启动时同样以 Highest 运行。见上方 -RunAsUser 处的说明。
$principal = New-ScheduledTaskPrincipal -UserId $RunAsUser -LogonType S4U -RunLevel Highest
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
    -Description 'editor_sdk 空转看门狗（guard_editor_sdk.ps1 -Loop -Restart -Probe -IntervalSec 60）：开机自启，每 60s 巡检，卡死自动重启 editor_sdk（-Restart）。' `
    -Force | Out-Null
Write-Host ('[REGISTERED] ' + $TaskName)

# ----------------------------------------------------------------------
# Verify
# ----------------------------------------------------------------------
Write-Section 'Verify'
$t = Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop
$failures = @()
# ScheduledTasks 会把 "DOMAIN\User" 规范化为裸用户名（如 "Administrator"），比较时只看最后一段
$wantLeaf = ($RunAsUser -split '\\')[-1]
if (($t.Principal.UserId -split '\\')[-1] -ne $wantLeaf) { $failures += ('UserId expected ' + $RunAsUser + ', actual ' + $t.Principal.UserId) }
if ($t.Principal.LogonType -ne 'S4U') { $failures += ('LogonType expected S4U, actual ' + $t.Principal.LogonType) }
if ($t.Principal.RunLevel -ne 'Highest') { $failures += ('RunLevel expected Highest, actual ' + $t.Principal.RunLevel) }
if ($t.State -ne 'Ready') { $failures += ('State expected Ready, actual ' + $t.State) }
if ($t.Actions.Count -lt 1) { $failures += 'no action' }
elseif ($t.Actions[0].Arguments -notmatch '-Loop' -or $t.Actions[0].Arguments -notmatch '-Restart' -or $t.Actions[0].Arguments -notmatch '-Probe') {
    $failures += ('action args missing -Loop/-Restart/-Probe: ' + $t.Actions[0].Arguments)
}
if ($t.Triggers.Count -lt 1) { $failures += 'no trigger' }
else { $cls = $t.Triggers[0].CimClass.CimClassName; if ($cls -notmatch 'Startup' -and $cls -notmatch 'Boot') { $failures += ('trigger expected boot, actual ' + $cls) } }
if ($t.Settings.ExecutionTimeLimit -ne 'PT0S') { $failures += ('ExecutionTimeLimit expected PT0S, actual ' + $t.Settings.ExecutionTimeLimit) }

Write-Host ('TaskName : ' + $t.TaskName)
Write-Host ('State    : ' + $t.State)
Write-Host ('UserId   : ' + $t.Principal.UserId)
Write-Host ('LogonType: ' + $t.Principal.LogonType)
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
