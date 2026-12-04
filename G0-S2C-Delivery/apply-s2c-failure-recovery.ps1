[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [string]$ServiceName = 'postgresql-17',
    [int]$ResetSeconds = 86400,
    [string]$Actions = 'restart/5000/restart/10000/restart/30000',
    [string]$BackupDir = 'D:\workbuddy\2026-11-13-19-31-51',
    [string]$ReportPath = 'D:\workbuddy\2026-11-13-19-31-51\S2-C-failure-recovery-result.json',
    [switch]$Apply,
    [switch]$VerifyOnly,
    [string]$RollbackFile = ''
)

$ErrorActionPreference = 'Stop'
$ScExePath = Join-Path $env:WINDIR 'System32\sc.exe'

function Write-Line {
    param([string]$Text)
    Write-Host $Text
}

function Test-Administrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Invoke-Sc {
    param([string[]]$ScArguments)

    $previous = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $raw = & $ScExePath @ScArguments 2>&1
        $exitCode = $LASTEXITCODE
        $text = ($raw | ForEach-Object { $_.ToString() }) -join "`n"
        return [pscustomobject]@{
            ExitCode = $exitCode
            Output = $text
        }
    } finally {
        $ErrorActionPreference = $previous
    }
}

function Get-FailureRecovery {
    $result = Invoke-Sc -ScArguments @('qfailure', $ServiceName)
    if ($result.ExitCode -ne 0) {
        throw "sc.exe qfailure failed (exit $($result.ExitCode)): $($result.Output)"
    }

    $reset = $null
    $resetMatch = [regex]::Match($result.Output, '(?im)^\s*RESET_PERIOD[^0-9]*(\d+)')
    if (-not $resetMatch.Success) {
        $resetMatch = [regex]::Match($result.Output, '(?i)(?:reset|period)[^0-9]{0,40}(\d+)')
    }
    if ($resetMatch.Success) {
        $reset = [int]$resetMatch.Groups[1].Value
    }

    $actionMatches = [regex]::Matches(
        $result.Output,
        '(?i)(RESTART|REBOOT|RUN|NONE)\s*--\s*(?:Delay|延迟|延遲)\s*=\s*(\d+)\s*(?:milliseconds|毫秒|ms)?'
    )
    if ($actionMatches.Count -eq 0) {
        $actionMatches = [regex]::Matches(
            $result.Output,
            '(?i)(?:Delay|延迟|延遲)\s*=\s*(\d+)\s*(?:milliseconds|毫秒|ms)?'
        )
        $kinds = @()
        $delays = @()
        foreach ($m in $actionMatches) {
            $kinds += 'UNKNOWN'
            $delays += [int]$m.Groups[1].Value
        }
    } else {
        $kinds = @()
        $delays = @()
        foreach ($m in $actionMatches) {
            $kinds += $m.Groups[1].Value.ToUpperInvariant()
            $delays += [int]$m.Groups[2].Value
        }
    }

    $restorable = $false
    $reason = ''
    $rollbackActions = ''
    if ($null -eq $reset) {
        $reason = 'Original reset period could not be parsed; manual rollback is required from the saved raw output.'
    } elseif ($delays.Count -eq 0) {
        $reason = 'No original failure actions were parsed; manual rollback is required from the saved raw output.'
    } elseif (@($kinds | Where-Object { $_ -notin @('RESTART', 'UNKNOWN') }).Count -gt 0) {
        $reason = 'Original recovery contains a non-RESTART action; automatic rollback is intentionally disabled.'
    } else {
        $restorable = $true
        $rollbackActions = (($delays | ForEach-Object { 'restart/' + $_ }) -join '/')
    }

    return [pscustomobject]@{
        ServiceName = $ServiceName
        CapturedAt = (Get-Date).ToString('o')
        Raw = $result.Output
        ExitCode = $result.ExitCode
        ResetPeriod = $reset
        ActionKinds = $kinds
        Delays = $delays
        Restorable = $restorable
        RollbackActions = $rollbackActions
        Reason = $reason
    }
}

function Save-Json {
    param([object]$Value, [string]$Path)
    $dir = Split-Path -Parent $Path
    if ($dir -and -not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
    $Value | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $Path -Encoding UTF8
}

function Test-ExpectedRecovery {
    param([string]$Raw)

    $hasReset = [bool]([regex]::IsMatch($Raw, '(?m)\b' + [regex]::Escape([string]$ResetSeconds) + '\b'))
    $expectedDelays = @([regex]::Matches($Actions, 'restart/(\d+)') | ForEach-Object { [int]$_.Groups[1].Value })
    $delayMatches = [regex]::Matches(
        $Raw,
        '(?i)(?:Delay|延迟|延遲)\s*=\s*(\d+)\s*(?:milliseconds|毫秒|ms)?'
    )
    $actualDelays = @($delayMatches | ForEach-Object { [int]$_.Groups[1].Value })

    $delayOk = $false
    if ($actualDelays.Count -ge $expectedDelays.Count) {
        $tail = @($actualDelays | Select-Object -Last $expectedDelays.Count)
        $delayOk = (($tail -join ',') -eq ($expectedDelays -join ','))
    }

    return [pscustomobject]@{
        ResetVisible = $hasReset
        ExpectedDelays = $expectedDelays
        ActualDelays = $actualDelays
        DelaysMatched = $delayOk
        Passed = ($hasReset -and $delayOk)
    }
}

# Pure preview: never invoke sc.exe and never write a report.
if ($WhatIfPreference) {
    Write-Line '[WHATIF] S2-C failure recovery configuration preview'
    Write-Line ("Service      : " + $ServiceName)
    Write-Line ("Target reset : " + $ResetSeconds)
    Write-Line ("Target actions: " + $Actions)
    Write-Line '[WHATIF] Would query current policy with: sc.exe qfailure <service>'
    Write-Line '[WHATIF] Would save the original policy to a timestamped JSON backup.'
    Write-Line '[WHATIF] Would apply: sc.exe failure <service> reset= <seconds> actions= <actions>'
    Write-Line '[WHATIF] Would re-query and verify reset period and three restart delays.'
    Write-Line '[WHATIF] Would roll back to the captured original policy if application or verification fails.'
    Write-Line '[WHATIF] No external command is invoked and no file is written.'
    return
}

if (-not (Test-Path -LiteralPath $ScExePath -PathType Leaf)) {
    throw "sc.exe not found: $ScExePath"
}

$service = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'" -ErrorAction SilentlyContinue
if (-not $service) {
    throw "Service not found: $ServiceName"
}
Write-Line ("SERVICE=" + $service.State + "/" + $service.StartMode + " PID=" + $service.ProcessId)

if ($VerifyOnly) {
    Write-Line '=== VERIFY ONLY ==='
    $current = Get-FailureRecovery
    Write-Line $current.Raw
    $verification = Test-ExpectedRecovery -Raw $current.Raw
    Write-Line ("RESET_VISIBLE=" + $verification.ResetVisible)
    Write-Line ("DELAYS_MATCHED=" + $verification.DelaysMatched)
    if ($verification.Passed) {
        Write-Line 'VERIFY=PASS'
        exit 0
    }
    Write-Line 'VERIFY=FAIL'
    exit 1
}

if (-not [string]::IsNullOrWhiteSpace($RollbackFile)) {
    if (-not (Test-Path -LiteralPath $RollbackFile -PathType Leaf)) {
        throw "Rollback file not found: $RollbackFile"
    }
    if (-not (Test-Administrator)) {
        throw 'Rollback requires an elevated Administrator PowerShell session.'
    }
    $backup = Get-Content -LiteralPath $RollbackFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $backup.Restorable) {
        throw "Backup is not automatically restorable: $($backup.Reason)"
    }
    $restore = Invoke-Sc -ScArguments @(
        'failure', $ServiceName,
        'reset=', [string]$backup.ResetPeriod,
        'actions=', [string]$backup.RollbackActions
    )
    Write-Line $restore.Output
    Write-Line ("ROLLBACK_EXIT=" + $restore.ExitCode)
    $after = Get-FailureRecovery
    Write-Line '=== POLICY AFTER ROLLBACK ==='
    Write-Line $after.Raw
    exit $restore.ExitCode
}

if (-not $Apply) {
    Write-Line 'No action selected. Use one of:'
    Write-Line '  -WhatIf                 Pure preview (no sc.exe, no file writes)'
    Write-Line '  -VerifyOnly             Read-only policy verification'
    Write-Line '  -Apply                  Capture backup, configure S2-C, verify, auto-rollback on failure'
    Write-Line '  -RollbackFile <path>    Restore a previously saved JSON backup'
    exit 0
}

if (-not (Test-Administrator)) {
    throw 'Applying S2-C requires an elevated Administrator PowerShell session.'
}
if ($service.StartMode -ne 'Auto') {
    throw "Refusing S2-C: service StartMode is $($service.StartMode), expected Auto."
}
if ($service.State -ne 'Running') {
    throw "Refusing S2-C: service State is $($service.State), expected Running."
}

$original = Get-FailureRecovery
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupPath = Join-Path $BackupDir ("postgresql-17-qfailure-before-$stamp.json")
Save-Json -Value $original -Path $backupPath
Write-Line ("BACKUP_FILE=" + $backupPath)
Write-Line ("ORIGINAL_RESTORABLE=" + $original.Restorable)
if (-not $original.Restorable) {
    Write-Line ("ORIGINAL_RESTORE_NOTE=" + $original.Reason)
}

$apply = Invoke-Sc -ScArguments @(
    'failure', $ServiceName,
    'reset=', [string]$ResetSeconds,
    'actions=', $Actions
)
Write-Line $apply.Output
Write-Line ("APPLY_EXIT=" + $apply.ExitCode)

$after = Get-FailureRecovery
$verification = Test-ExpectedRecovery -Raw $after.Raw
$rollbackAttempted = $false
$rollbackExit = $null
$rollbackOutput = ''

if ($apply.ExitCode -ne 0 -or -not $verification.Passed) {
    $failureReason = if ($apply.ExitCode -ne 0) {
        "sc.exe failure exit $($apply.ExitCode)"
    } else {
        'post-apply verification failed'
    }
    Write-Line ("FAILURE_REASON=" + $failureReason)

    if ($original.Restorable) {
        $rollbackAttempted = $true
        $rollback = Invoke-Sc -ScArguments @(
            'failure', $ServiceName,
            'reset=', [string]$original.ResetPeriod,
            'actions=', [string]$original.RollbackActions
        )
        $rollbackExit = $rollback.ExitCode
        $rollbackOutput = $rollback.Output
        Write-Line $rollbackOutput
        Write-Line ("ROLLBACK_EXIT=" + $rollbackExit)
    } else {
        Write-Line 'AUTO_ROLLBACK_UNAVAILABLE=manual restore required from backup raw output'
    }
}

Write-Line '=== POLICY AFTER APPLY ==='
Write-Line $after.Raw

$result = [ordered]@{
    GeneratedAt = (Get-Date).ToString('o')
    ServiceName = $ServiceName
    Requested = [pscustomobject]@{
        ResetSeconds = $ResetSeconds
        Actions = $Actions
    }
    Service = [pscustomobject]@{
        State = [string]$service.State
        StartMode = [string]$service.StartMode
        StartName = [string]$service.StartName
        ProcessId = [int]$service.ProcessId
        PathName = [string]$service.PathName
    }
    BackupFile = $backupPath
    Original = $original
    Apply = [pscustomobject]@{
        ExitCode = $apply.ExitCode
        Output = $apply.Output
    }
    Verification = $verification
    Rollback = [pscustomobject]@{
        Attempted = $rollbackAttempted
        ExitCode = $rollbackExit
        Output = $rollbackOutput
    }
    Passed = ($apply.ExitCode -eq 0 -and $verification.Passed)
}
Save-Json -Value $result -Path $ReportPath
Write-Line ("REPORT=" + $ReportPath)

if ($result.Passed) {
    Write-Line '=== S2-C RESULT: PASSED ==='
    exit 0
}
Write-Line '=== S2-C RESULT: FAILED ==='
exit 1
