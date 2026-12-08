#requires -Version 5.1
<#
.SYNOPSIS
  Register / remove a scheduled task that runs set-postgresql17-autostart.ps1
  at system startup, so nobody has to run it by hand.

.DESCRIPTION
  Creates a task named "PostgreSQL17-Autostart-Ensure" that runs the target
  script once at boot under the SYSTEM account.

  Why a scheduled task and not a service:
    The script adjusts *another* service (postgresql-17). Wrapping that in a
    service of its own would add a supervisor that must itself stay healthy.
    A boot-triggered task runs once, exits, and leaves nothing resident.

  Why NOT -RestartService in the task:
    Restarting on every boot is pointless and disruptive. The task runs the
    script in its idempotent form -- make the service Automatic and start it
    if stopped. That is safe to repeat any number of times.

  Why SYSTEM and not the current user:
    - postgresql-17 must be started before anyone logs in, otherwise the
      "automatic startup" guarantee depends on a human being present.
    - SYSTEM has the rights to change service configuration without UAC.
    The task therefore runs at boot regardless of who logs in.

  Retry policy:
    Three retries, one minute apart. PostgreSQL may still be initialising
    when the task fires, or a dependency may lag. Without retries a single
    transient failure leaves the platform down until someone notices.

.PARAMETER TargetScript
  Path to the script to schedule. Default: set-postgresql17-autostart.ps1
  next to this file.

.PARAMETER TaskName
  Name of the scheduled task. Default: PostgreSQL17-Autostart-Ensure

.PARAMETER Unregister
  Remove the task instead of creating it.

.PARAMETER Show
  Print the current task definition and exit. Read-only.

.EXAMPLE
  Register (idempotent -- overwrites an existing task with the same name):
  powershell -NoProfile -ExecutionPolicy Bypass -File .\register-pg-autostart-task.ps1

.EXAMPLE
  Inspect:
  powershell -NoProfile -ExecutionPolicy Bypass -File .\register-pg-autostart-task.ps1 -Show

.EXAMPLE
  Remove:
  powershell -NoProfile -ExecutionPolicy Bypass -File .\register-pg-autostart-task.ps1 -Unregister
#>
[CmdletBinding()]
param(
    [string]$TargetScript,
    [string]$TaskName = 'PostgreSQL17-Autostart-Ensure',
    [switch]$Unregister,
    [switch]$Show
)

$ErrorActionPreference = 'Stop'

# $PSScriptRoot is not populated yet while param() defaults are evaluated in
# Windows PowerShell 5.1, so resolve the script directory here instead of in
# the default. Using it in the default produced
# "Join-Path: cannot bind argument to parameter 'Path' because it is an empty string".
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = (Get-Location).Path }
if (-not $TargetScript) { $TargetScript = Join-Path $ScriptDir 'set-postgresql17-autostart.ps1' }

# Log file the task appends to. Kept next to the scripts so it is easy to
# find, and outside the PostgreSQL data directory so the database never
# mistakes it for a cluster file.
$LogDir  = Join-Path $ScriptDir 'logs'
$LogFile = Join-Path $LogDir 'pg-autostart-task.log'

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
        2147943712 { return '(0x80070420 service already running?)' }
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
        Write-Host ('Action     : ' + $a.Execute + ' ' + $a.Arguments)
        Write-Host ('WorkDir    : ' + $a.WorkingDirectory)
    }
    foreach ($tr in $t.Triggers) {
        Write-Host ('Trigger    : ' + $tr.CimClass.CimClassName)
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

# Both the script and its directory matter: the script reads files relative to
# its own location in some paths, and a wrong working directory is a classic
# cause of "works when I run it, fails from the scheduler".
$workingDir = Split-Path -Parent $TargetScript
Write-Host ('Working dir   : ' + $workingDir)

# PowerShell executable that will host the script. Use the built-in Windows
# PowerShell 5.1 rather than $PSHOME: the task must not depend on the
# location of whichever shell happened to register it.
$psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path $psExe)) {
    throw ('Windows PowerShell not found: ' + $psExe)
}
Write-Host ('Interpreter   : ' + $psExe)

Write-Section 'Register'

# -ExecutionPolicy Bypass is required: the machine policy is Restricted and
# would otherwise refuse to run the script from the scheduler as well.
#
# -StartService is MANDATORY here. Without it the target script only verifies
# that the start type is Automatic and then exits RESULT=PASS, even when the
# service is Stopped. A boot task that does not start a stopped service is
# pointless: during testing the task reported LastResult=0 while
# postgresql-17 stayed Stopped.
#
# -RestartService is deliberately absent. Restarting on every boot is
# needless disruption; making sure the service is running is the goal.
#
# Output redirection: -File alone sends everything to a console that the
# scheduler does not capture. During testing the task reported success
# (LastResult=0) while the log stayed empty. Wrapping the call in -Command
# with an explicit redirection is what persists output.
#
# Redirect via Out-File -Encoding utf8 rather than *>>. The *>> operator
# writes UTF-16LE with a BOM, which looks like garbage in every normal viewer
# (tail, grep, editors). Out-File -Encoding utf8 keeps the log plain text.
$logForTask = $LogFile
$argLine = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command " +
           "`"& '$TargetScript' -StartService *>&1 | Out-File -FilePath '$logForTask' -Encoding utf8 -Append; exit `$LASTEXITCODE`""

$action = New-ScheduledTaskAction -Execute $psExe -Argument $argLine -WorkingDirectory $workingDir

# Boot trigger. A small delay gives the service control manager and disk
# subsystem time to settle before we touch the service.
$trigger = New-ScheduledTaskTrigger -AtStartup
$trigger.Delay = 'PT30S'

$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest

# Settings that make the task behave like a one-shot maintenance job:
#   - StartWhenAvailable: if the machine was off at trigger time, run as soon
#     as it can
#   - DontStopOnIdleEnd / no idle requirement: never interrupted
#   - ExecutionTimeLimit: generous but bounded, so a hung run cannot linger
#   - RestartCount / RestartInterval: retry transient failures
#   - DisallowHardTerminate off: we want normal termination, not a kill
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 10) `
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
    -Description 'Ensure postgresql-17 is set to Automatic and running at boot. Runs set-postgresql17-autostart.ps1 once, no resident process.' `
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
if ($t.Actions[0].Execute -notmatch 'powershell\.exe$') {
    $failures += ('Unexpected interpreter: ' + $t.Actions[0].Execute)
}
if ($t.Actions[0].Arguments -notmatch [regex]::Escape($TargetScript)) {
    $failures += 'Action does not reference the target script'
}
if ($t.Actions[0].Arguments -match '-RestartService') {
    $failures += 'Action must not include -RestartService (would restart PG on every boot)'
}
if ($t.Actions[0].Arguments -notmatch 'Out-File') {
    $failures += 'Action must pipe output through Out-File; otherwise the log is empty or UTF-16'
}
if ($t.Actions[0].Arguments -notmatch 'utf8') {
    $failures += 'Action must write the log as utf8, not the default UTF-16'
}
if ($t.Actions[0].Arguments -notmatch '-StartService') {
    $failures += 'Action must pass -StartService, otherwise a Stopped service is never started'
}

Write-Host ('TaskName   : ' + $t.TaskName)
Write-Host ('State      : ' + $t.State)
Write-Host ('UserId     : ' + $t.Principal.UserId)
Write-Host ('RunLevel   : ' + $t.Principal.RunLevel)
Write-Host ('Trigger    : ' + $(if ($t.Triggers.Count) { $t.Triggers[0].CimClass.CimClassName + ' delay=' + $t.Triggers[0].Delay } else { '<none>' }))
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
Write-Host 'Next: prove it actually runs. Either reboot, or trigger it now:'
Write-Host ('  Start-ScheduledTask -TaskName ''' + $TaskName + '''')
Write-Host ('  Get-ScheduledTaskInfo -TaskName ''' + $TaskName + '''')
exit 0
