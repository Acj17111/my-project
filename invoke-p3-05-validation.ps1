#requires -Version 5.1
<#
.SYNOPSIS
  One-click P3-05 backend-guard fault-injection validation.

.DESCRIPTION
  Preconditions: G0 closed, DecorCloudBackendGuard registered, baseline healthy.
  The script records the real 8300 owner PID, verifies node/src/server.js identity,
  stops only that PID, waits up to 5 minutes for scheduled-task recovery, then
  checks port, health, ensure-backend.ps1 -VerifyOnly, task result and guard.log.

  It does NOT register the scheduled task, change PostgreSQL, or restart Windows.

.PARAMETER EmergencyRecovery
  If validation fails after the backend is stopped, run the guard once manually
  to reduce outage time. The validation verdict remains FAILED.

.EXAMPLE
  Preview only (no process is stopped):
  powershell -NoProfile -ExecutionPolicy Bypass -File .\invoke-p3-05-validation.ps1 -WhatIf

.EXAMPLE
  Default one-click run (no confirmation prompt):
  powershell -NoProfile -ExecutionPolicy Bypass -File .\invoke-p3-05-validation.ps1

.EXAMPLE
  Optional interactive run (prompts before stopping the backend):
  powershell -NoProfile -ExecutionPolicy Bypass -File .\invoke-p3-05-validation.ps1 -RequireConfirmation
#>
[CmdletBinding(SupportsShouldProcess=$true, ConfirmImpact='High')]
param(
    [string]$GuardScriptPath = 'C:\Users\Administrator\Documents\Trae-CN\temp_20261202_01\backend\scripts\ensure-backend.ps1',
    [string]$AutostartScriptPath = 'C:\Users\Administrator\Documents\Trae-CN\temp_20261202_01\backend\scripts\configure-pg-autostart.ps1',
    [string]$TaskName = 'DecorCloudBackendGuard',
    [string]$BackendDir = 'C:\Users\Administrator\Documents\Trae-CN\temp_20261202_01\backend',
    [int]$BackendPort = 8300,
    [int]$PgPort = 5432,
    [string]$ExpectedCommandPattern = 'src/server.js',
    [string]$LogPath = '',
    [int]$RecoveryTimeoutSeconds = 300,
    [int]$PollIntervalSeconds = 5,
    [int]$GuardWaitSeconds = 60,
    [switch]$RequireConfirmation,
    [switch]$NoEmergencyRecovery,
    [string]$ReportPath = ''
)

$ErrorActionPreference = 'Stop'
$startedAt = Get-Date
if (-not $LogPath) { $LogPath = Join-Path $BackendDir 'logs\guard.log' }
if (-not $ReportPath) {
    $ReportPath = Join-Path $PSScriptRoot ('P3-05-validation-' + $startedAt.ToString('yyyyMMdd-HHmmss') + '.json')
}

$result = [ordered]@{
    Status = 'RUNNING'
    StartedAt = $startedAt.ToString('o')
    FinishedAt = $null
    ComputerName = $env:COMPUTERNAME
    TaskName = $TaskName
    BackendPort = $BackendPort
    PgPort = $PgPort
    GuardScriptPath = $GuardScriptPath
    AutostartScriptPath = $AutostartScriptPath
    LogPath = $LogPath
    OriginalPid = $null
    NewPid = $null
    ElapsedSeconds = $null
    EmergencyRecoveryAttempted = $false
    Error = $null
    Output = @()
}
$exitCode = 1
$originalPid = $null
$stopInitiated = $false

function Add-Output {
    param([string]$Text)
    $result.Output += $Text
    Write-Host $Text
}

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw $Message }
}

function Invoke-ChildScript {
    param(
        [Parameter(Mandatory=$true)][string]$Path,
        [string[]]$Arguments = @()
    )
    $previousEap = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $output = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $Path @Arguments 2>&1
        $code = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previousEap
    }
    return [pscustomobject]@{
        ExitCode = $code
        Text = (($output | ForEach-Object { $_.ToString() }) -join "`n")
    }
}

function Get-Listener {
    param([int]$Port)
    return Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
        Select-Object -First 1
}

function Test-Health {
    try {
        $response = Invoke-RestMethod ("http://127.0.0.1:{0}/api/health" -f $BackendPort) -TimeoutSec 5
        return ($response.ok -eq $true -and $response.status -eq 'UP')
    } catch {
        return $false
    }
}

function Get-GuardLogTail {
    param([int]$BaselineCount)
    if (-not (Test-Path -LiteralPath $LogPath -PathType Leaf)) { return '' }
    $lines = @(Get-Content -LiteralPath $LogPath -Encoding UTF8)
    if ($lines.Count -le $BaselineCount) { return '' }
    if ($BaselineCount -gt 0 -and $BaselineCount -le $lines.Count) {
        return (($lines[$BaselineCount..($lines.Count - 1)]) -join "`n")
    }
    return (($lines | Select-Object -Last 200) -join "`n")
}

try {
    Add-Output ('=== P3-05 validation started at ' + $startedAt.ToString('yyyy-MM-dd HH:mm:ss') + ' ===')

    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [System.Security.Principal.WindowsPrincipal]::new($identity)
    Assert-True ($principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) 'Administrator privileges are required.'
    Add-Output '[PREFLIGHT] Administrator check: PASS'

    Assert-True (Test-Path -LiteralPath $GuardScriptPath -PathType Leaf) "Guard script not found: $GuardScriptPath"
    Assert-True (Test-Path -LiteralPath $AutostartScriptPath -PathType Leaf) "Autostart script not found: $AutostartScriptPath"
    Assert-True (Test-Path -LiteralPath (Join-Path $BackendDir 'src\server.js') -PathType Leaf) "Backend entry not found under: $BackendDir"
    $GuardScriptPath = (Resolve-Path -LiteralPath $GuardScriptPath).Path
    $AutostartScriptPath = (Resolve-Path -LiteralPath $AutostartScriptPath).Path
    Add-Output '[PREFLIGHT] Script paths and backend entry: PASS'

    $g0 = Invoke-ChildScript -Path $AutostartScriptPath -Arguments @('-VerifyOnly')
    Add-Output ('[G0] ExitCode=' + $g0.ExitCode)
    Add-Output $g0.Text
    Assert-True ($g0.ExitCode -eq 0) 'G0 -VerifyOnly failed. Complete S2/S3/S4/S5 before P3-05.'
    Assert-True ($g0.Text -match 'automatic, running, and accepting connections') 'G0 output did not confirm automatic/running/accepting state.'
    Add-Output '[PREFLIGHT] G0 closed-state check: PASS'

    $baselineVerify = Invoke-ChildScript -Path $GuardScriptPath -Arguments @('-VerifyOnly')
    Add-Output ('[BASELINE] ExitCode=' + $baselineVerify.ExitCode)
    Add-Output $baselineVerify.Text
    Assert-True ($baselineVerify.ExitCode -eq 0 -and $baselineVerify.Text -match 'VERIFY=PASS') 'Baseline ensure-backend.ps1 -VerifyOnly did not pass.'
    Add-Output '[PREFLIGHT] Backend baseline health: PASS'

    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Assert-True ($null -ne $task) "Scheduled task not found: $TaskName"
    Assert-True ($task.State -ne 'Disabled') "Scheduled task is disabled: $TaskName"
    $matchingActions = @($task.Actions | Where-Object { $_.Arguments -match [regex]::Escape((Split-Path -Leaf $GuardScriptPath)) })
    Assert-True ($matchingActions.Count -gt 0) 'Scheduled task action does not reference the expected guard script.'
    $repeatIntervals = @($task.Triggers | Where-Object { $null -ne $_.Repetition } | ForEach-Object { $_.Repetition.Interval })
    Assert-True ($repeatIntervals.Count -gt 0) 'Scheduled task has no repetition trigger.'
    Assert-True (@($repeatIntervals | Where-Object { $_ -le [TimeSpan]::FromMinutes(5) }).Count -gt 0) 'No repetition trigger is 5 minutes or faster.'
    Add-Output ('[PREFLIGHT] Scheduled task: PASS (state=' + $task.State + ')')

    $pgListener = Get-Listener -Port $PgPort
    Assert-True ($null -ne $pgListener) "PostgreSQL port $PgPort is not listening."
    Add-Output ('[PREFLIGHT] PostgreSQL listener: PASS (PID=' + $pgListener.OwningProcess + ')')

    $listeners = @(Get-NetTCPConnection -LocalPort $BackendPort -State Listen -ErrorAction SilentlyContinue)
    Assert-True ($listeners.Count -eq 1) "Expected exactly one listener on port $BackendPort, found $($listeners.Count)."
    $originalPid = [int]$listeners[0].OwningProcess
    $result.OriginalPid = $originalPid
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$originalPid" -ErrorAction Stop
    Assert-True ($process.Name -eq 'node.exe') "Port $BackendPort owner is not node.exe (PID=$originalPid, Name=$($process.Name))."
    Assert-True ($process.CommandLine -match [regex]::Escape($ExpectedCommandPattern)) "Port $BackendPort owner command line does not match '$ExpectedCommandPattern'."
    Add-Output ('[PREFLIGHT] Backend owner identity: PASS (PID=' + $originalPid + ')')
    Add-Output ('[PREFLIGHT] CommandLine=' + $process.CommandLine)

    $baselineLogCount = 0
    if (Test-Path -LiteralPath $LogPath -PathType Leaf) {
        $baselineLogCount = @(Get-Content -LiteralPath $LogPath -Encoding UTF8).Count
    }

    $target = "$env:COMPUTERNAME backend PID $originalPid on port $BackendPort"
    if ($RequireConfirmation) {
        $confirmed = $PSCmdlet.ShouldProcess($target, 'Stop backend process for P3-05 fault injection')
    }
    else {
        $confirmed = -not $WhatIfPreference
        Add-Output '[CONFIRM] Confirmation skipped by default; use -RequireConfirmation to enable the prompt.'
    }
    if (-not $confirmed) {
        $result.Status = 'SKIPPED_WHATIF'
        $exitCode = 0
        Add-Output '[WHATIF] No process was stopped. P3-05 mutation skipped.'
        return
    }

    $stopInitiated = $true
    $injectionAt = Get-Date
    Add-Output ('[INJECT] Stopping verified backend PID ' + $originalPid + ' at ' + $injectionAt.ToString('yyyy-MM-dd HH:mm:ss'))
    Stop-Process -Id $originalPid -Force -ErrorAction Stop

    $releaseDeadline = (Get-Date).AddSeconds(30)
    do {
        Start-Sleep -Seconds 1
        $remaining = Get-Listener -Port $BackendPort
    } while ($null -ne $remaining -and (Get-Date) -lt $releaseDeadline)
    Assert-True ($null -eq $remaining) 'Backend port did not get released after Stop-Process.'

    $deadline = (Get-Date).AddSeconds($RecoveryTimeoutSeconds)
    $recovered = $false
    while ((Get-Date) -lt $deadline) {
        $candidate = Get-Listener -Port $BackendPort
        if ($null -ne $candidate -and [int]$candidate.OwningProcess -ne $originalPid) {
            $candidatePid = [int]$candidate.OwningProcess
            if (Test-Health) {
                $verify = Invoke-ChildScript -Path $GuardScriptPath -Arguments @('-VerifyOnly')
                if ($verify.ExitCode -eq 0 -and $verify.Text -match 'VERIFY=PASS') {
                    $newLog = Get-GuardLogTail -BaselineCount $baselineLogCount
                    if ($newLog -match 'Started backend PID' -and $newLog -match 'Backend recovered') {
                        $result.NewPid = $candidatePid
                        $recovered = $true
                        Add-Output ('[RECOVERY] New backend PID=' + $candidatePid)
                        Add-Output ('[RECOVERY] Health: ' + (Invoke-RestMethod ("http://127.0.0.1:{0}/api/health" -f $BackendPort) -TimeoutSec 5 | ConvertTo-Json -Compress))
                        Add-Output ('[RECOVERY] ensure-backend.ps1 -VerifyOnly: PASS')
                        Add-Output '[RECOVERY] New guard.log lines:'
                        Add-Output $newLog
                        break
                    }
                }
            }
        }
        Start-Sleep -Seconds $PollIntervalSeconds
    }

    Assert-True $recovered "Backend did not recover within $RecoveryTimeoutSeconds seconds."
    $result.ElapsedSeconds = [Math]::Round(((Get-Date) - $injectionAt).TotalSeconds, 1)
    Assert-True ($result.ElapsedSeconds -le $RecoveryTimeoutSeconds) 'Recovery exceeded the allowed timeout.'

    $taskDeadline = (Get-Date).AddSeconds(30)
    do {
        $taskState = (Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop).State
        $taskInfo = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction Stop
        if ($taskState -ne 'Running' -and $taskInfo.LastTaskResult -eq 0) { break }
        Start-Sleep -Seconds 2
    } while ((Get-Date) -lt $taskDeadline)
    Assert-True ($taskState -ne 'Running' -and $taskInfo.LastTaskResult -eq 0) ('Scheduled task did not finish cleanly. State=' + $taskState + ', LastTaskResult=' + $taskInfo.LastTaskResult)

    $result.Status = 'PASSED'
    $exitCode = 0
    Add-Output ('[PASS] P3-05 completed in ' + $result.ElapsedSeconds + ' seconds.')
    Add-Output ('[PASS] OriginalPID=' + $result.OriginalPid + ', NewPID=' + $result.NewPid + ', LastTaskResult=0')
}
catch {
    $result.Status = 'FAILED'
    $result.Error = $_.Exception.Message
    Add-Output ('[FAIL] ' + $_.Exception.Message)

    if ($stopInitiated -and -not $NoEmergencyRecovery) {
        try {
            $current = Get-Listener -Port $BackendPort
            if ($null -eq $current -or -not (Test-Health)) {
                Add-Output '[EMERGENCY] Backend is still unavailable; attempting one manual guard recovery.'
                $emergencyConfirmed = $true
                if ($RequireConfirmation) {
                    $emergencyConfirmed = $PSCmdlet.ShouldProcess("$env:COMPUTERNAME backend port $BackendPort", 'Run guard once for emergency recovery')
                }
                if ($emergencyConfirmed) {
                    $result.EmergencyRecoveryAttempted = $true
                    $emergency = Invoke-ChildScript -Path $GuardScriptPath -Arguments @('-WaitSeconds', [string]$GuardWaitSeconds)
                    Add-Output ('[EMERGENCY] Guard ExitCode=' + $emergency.ExitCode)
                    Add-Output $emergency.Text
                }
            }
        } catch {
            Add-Output ('[EMERGENCY] Recovery attempt error: ' + $_.Exception.Message)
        }
    }
    $exitCode = 1
}
finally {
    $result.FinishedAt = (Get-Date).ToString('o')
    if ($null -eq $result.ElapsedSeconds -and $stopInitiated) {
        $result.ElapsedSeconds = [Math]::Round(((Get-Date) - $startedAt).TotalSeconds, 1)
    }
    $reportDir = Split-Path -Parent $ReportPath
    if ($reportDir -and -not (Test-Path -LiteralPath $reportDir)) {
        New-Item -ItemType Directory -Path $reportDir -Force | Out-Null
    }
    if ($WhatIfPreference) {
        Add-Output ('[WHATIF] Report not written; would be: ' + $ReportPath)
    }
    else {
        $result | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $ReportPath -Encoding UTF8
        Add-Output ('[REPORT] ' + $ReportPath)
    }
    Add-Output ('=== P3-05 RESULT: ' + $result.Status + ' ===')
}

exit $exitCode
