[CmdletBinding()]
param(
    [string]$ServiceName = 'postgresql-17',
    [int]$PgPort = 5432,
    [string]$PgIsReadyPath = 'C:\pgsql\pgsql\bin\pg_isready.exe',
    [string]$BackendDir = 'C:\Users\Administrator\Documents\Trae-CN\temp_20261202_01\backend',
    [string]$NodePath = 'C:\Users\Administrator\.workbuddy\binaries\node\versions\22.22.2-6\node.exe',
    [string]$AutostartScriptPath = 'C:\Users\Administrator\Documents\Trae-CN\temp_20261202_01\backend\scripts\configure-pg-autostart.ps1',
    [string]$ReportPath = 'D:\workbuddy\2026-11-13-19-31-51\G0-S4-S5-restart-verification.json',
    [int]$TimeoutSeconds = 180,
    [switch]$StartBackend
)

$ErrorActionPreference = 'Continue'

function Add-Line {
    param([string]$Text)
    Write-Host $Text
}

function Get-PgListener {
    return Get-NetTCPConnection -LocalPort $PgPort -State Listen -ErrorAction SilentlyContinue |
        Select-Object -First 1
}

function Get-BackendHealth {
    try {
        $response = Invoke-WebRequest -Uri 'http://127.0.0.1:8300/api/health' -UseBasicParsing -TimeoutSec 3
        return [pscustomobject]@{
            Reachable = $true
            StatusCode = [int]$response.StatusCode
            Content = [string]$response.Content
        }
    } catch {
        return [pscustomobject]@{
            Reachable = $false
            StatusCode = $null
            Content = $_.Exception.Message
        }
    }
}

$bootTime = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
$startedAt = Get-Date
$deadline = $startedAt.AddSeconds($TimeoutSeconds)
$lastService = $null
$lastListener = $null
$lastPgReadyText = ''
$lastPgReadyExit = $null

Add-Line '[S4/S5] Waiting for PostgreSQL automatic recovery after reboot...'
do {
    $lastService = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'" -ErrorAction SilentlyContinue
    $lastListener = Get-PgListener
    if ($lastService -and $lastService.State -eq 'Running' -and $lastListener -and (Test-Path -LiteralPath $PgIsReadyPath)) {
        $pgReadyOutput = & $PgIsReadyPath -h 127.0.0.1 -p $PgPort 2>&1
        $lastPgReadyExit = $LASTEXITCODE
        $lastPgReadyText = ($pgReadyOutput | ForEach-Object { $_.ToString() }) -join ' | '
    }
    if ($lastService -and $lastService.State -eq 'Running' -and $lastListener -and $lastPgReadyExit -eq 0) {
        break
    }
    Start-Sleep -Seconds 3
} while ((Get-Date) -lt $deadline)

$service = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'" -ErrorAction SilentlyContinue
$listener = Get-PgListener
$ownerProcess = $null
if ($listener) {
    $ownerProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)" -ErrorAction SilentlyContinue
}

$pgReadyOutput = & $PgIsReadyPath -h 127.0.0.1 -p $PgPort 2>&1
$pgReadyExit = $LASTEXITCODE
$pgReadyText = ($pgReadyOutput | ForEach-Object { $_.ToString() }) -join ' | '

$serviceProcess = $null
$serviceProcessStartedAfterBoot = $false
if ($service -and $service.ProcessId -and $service.ProcessId -ne 0) {
    $serviceProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$($service.ProcessId)" -ErrorAction SilentlyContinue
    if ($serviceProcess -and $serviceProcess.CreationDate) {
        $serviceProcessStartedAfterBoot = $serviceProcess.CreationDate -ge $bootTime
    }
}

$runServiceCommand = $false
if ($serviceProcess -and $serviceProcess.CommandLine) {
    $runServiceCommand = $serviceProcess.CommandLine -match '(?i)pg_ctl(?:\.exe)?"?\s+runservice'
}

$ownerIsPostgres = $false
if ($ownerProcess) {
    $ownerIsPostgres = $ownerProcess.Name -ieq 'postgres.exe'
}

$g0VerifyOutput = ''
$g0VerifyExit = $null
if (Test-Path -LiteralPath $AutostartScriptPath) {
    $raw = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $AutostartScriptPath -VerifyOnly 2>&1
    $g0VerifyExit = $LASTEXITCODE
    $g0VerifyOutput = ($raw | ForEach-Object { $_.ToString() }) -join "`n"
} else {
    $g0VerifyOutput = "Autostart script not found: $AutostartScriptPath"
    $g0VerifyExit = -1
}

$postgresEvents = @()
$scmEvents = @()
try {
    $postgresEvents = @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; StartTime = $bootTime } -ErrorAction SilentlyContinue |
        Where-Object { $_.ProviderName -match 'PostgreSQL' } |
        Select-Object -First 20 TimeCreated, Id, LevelDisplayName, ProviderName, Message)
} catch {
    $postgresEvents = @([pscustomobject]@{ Message = "Event query failed: $($_.Exception.Message)" })
}
try {
    $scmEvents = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; StartTime = $bootTime } -ErrorAction SilentlyContinue |
        Where-Object { $_.ProviderName -match 'Service Control Manager' -and $_.Message -match [regex]::Escape($ServiceName) } |
        Select-Object -First 20 TimeCreated, Id, LevelDisplayName, ProviderName, Message)
} catch {
    $scmEvents = @([pscustomobject]@{ Message = "Event query failed: $($_.Exception.Message)" })
}

$backendHealthBefore = Get-BackendHealth
$backendStartAttempted = $false
$backendStartError = ''
if ($StartBackend -and -not $backendHealthBefore.Reachable) {
    $backendStartAttempted = $true
    try {
        if (-not (Test-Path -LiteralPath $NodePath -PathType Leaf)) {
            throw "Node executable not found: $NodePath"
        }
        if (-not (Test-Path -LiteralPath (Join-Path $BackendDir 'src\server.js') -PathType Leaf)) {
            throw "Backend entry not found: $(Join-Path $BackendDir 'src\server.js')"
        }
        $logDir = Join-Path $BackendDir 'logs'
        New-Item -ItemType Directory -Path $logDir -Force | Out-Null
        $outLog = Join-Path $logDir 'backend-s4s5.out.log'
        $errLog = Join-Path $logDir 'backend-s4s5.err.log'
        $process = Start-Process -FilePath $NodePath -ArgumentList 'src/server.js' -WorkingDirectory $BackendDir -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru -WindowStyle Hidden
        Add-Line "[S4/S5] Backend start requested manually after PG verification; PID=$($process.Id)"
        $backendDeadline = (Get-Date).AddSeconds(60)
        do {
            Start-Sleep -Seconds 3
            $backendHealthBefore = Get-BackendHealth
        } while (-not $backendHealthBefore.Reachable -and (Get-Date) -lt $backendDeadline)
    } catch {
        $backendStartError = $_.Exception.Message
    }
}

$checks = [ordered]@{
    ServiceRegistered       = [bool]$service
    ServiceStartModeAuto     = [bool]($service -and $service.StartMode -eq 'Auto')
    ServiceRunning           = [bool]($service -and $service.State -eq 'Running')
    ServiceUsesRunService    = [bool]$runServiceCommand
    ServiceStartedAfterBoot  = [bool]$serviceProcessStartedAfterBoot
    Port5432Listening        = [bool]$listener
    PortOwnerIsPostgres      = [bool]$ownerIsPostgres
    PgIsReadyExitZero        = [bool]($pgReadyExit -eq 0)
    G0VerifyOnlyExitZero     = [bool]($g0VerifyExit -eq 0)
    BackendHealthReachable   = [bool]$backendHealthBefore.Reachable
}

$dbAutoRecoveryPassed = $checks.ServiceStartModeAuto -and $checks.ServiceRunning -and
    $checks.ServiceUsesRunService -and $checks.ServiceStartedAfterBoot -and
    $checks.Port5432Listening -and $checks.PortOwnerIsPostgres -and $checks.PgIsReadyExitZero

$overall = 'FAIL'
if ($dbAutoRecoveryPassed -and $checks.G0VerifyOnlyExitZero -and $checks.BackendHealthReachable) {
    $overall = 'S4_S5_CORE_PASS_S2C_PENDING'
}

$report = [ordered]@{
    GeneratedAt = (Get-Date).ToString('o')
    BootTime = $bootTime.ToString('o')
    Overall = $overall
    Note = 'S2-C failure recovery policy was not configured before this restart. This report does not declare full G0 closure.'
    Checks = $checks
    DatabaseAutoRecoveryPassed = $dbAutoRecoveryPassed
    Service = $service
    ServiceProcess = $serviceProcess
    PortListener = $listener
    PortOwnerProcess = $ownerProcess
    PgIsReady = [pscustomobject]@{ ExitCode = $pgReadyExit; Output = $pgReadyText }
    G0VerifyOnly = [pscustomobject]@{ ExitCode = $g0VerifyExit; Output = $g0VerifyOutput }
    Backend = [pscustomobject]@{
        Health = $backendHealthBefore
        StartAttempted = $backendStartAttempted
        StartError = $backendStartError
    }
    PostgreSQLEventsSinceBoot = $postgresEvents
    ScmEventsSinceBoot = $scmEvents
}

$reportDir = Split-Path -Parent $ReportPath
if ($reportDir) {
    New-Item -ItemType Directory -Path $reportDir -Force | Out-Null
}
$report | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $ReportPath -Encoding UTF8

Add-Line '[S4/S5] ===== RESULT ====='
Add-Line ("OVERALL=" + $overall)
Add-Line ("DB_AUTO_RECOVERY_PASSED=" + $dbAutoRecoveryPassed)
Add-Line ("SERVICE=" + $service.State + "/" + $service.StartMode + " PID=" + $service.ProcessId)
Add-Line ("PORT_OWNER=" + $ownerProcess.Name + " PID=" + $ownerProcess.ProcessId)
Add-Line ("PG_ISREADY_EXIT=" + $pgReadyExit)
Add-Line ("G0_VERIFY_EXIT=" + $g0VerifyExit)
Add-Line ("BACKEND_HEALTH=" + $backendHealthBefore.Reachable)
Add-Line ("REPORT=" + $ReportPath)

if ($overall -eq 'FAIL') { exit 1 }
exit 0
