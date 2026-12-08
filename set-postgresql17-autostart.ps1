#requires -Version 5.1
<#
.SYNOPSIS
  Idempotently set a Windows PostgreSQL service to Automatic startup.

.DESCRIPTION
  Default service: postgresql-17 (Windows PostgreSQL 17 installer service).
  The script only changes startup type. It does not start the service unless
  -StartService is explicitly supplied.

.PARAMETER ServiceName
  Windows service name. Default: postgresql-17

.PARAMETER StartService
  Also start the service if it is stopped.

.PARAMETER RestartService
  Restart the service even if it is already running. Use this to make a
  postgresql.conf change take effect. Restart is performed via
  Restart-Service (System.ServiceProcess.ServiceController), which does NOT
  depend on sc.exe or net.exe -- both are blocked by the sandbox.

  After restart the script verifies three things:
    1. Service state is Running / Automatic
    2. The postgres.exe process was re-created (creation time is newer than
       the moment the restart started)
    3. pg_isready reports "accepting connections" (exit code 0)

.PARAMETER SkipReadinessCheck
  Skip the pg_isready verification. Only use this when the PostgreSQL bin
  directory is not at the default C:\pgsql\pgsql\bin location.

.PARAMETER EnableLogging
  Turn on the PostgreSQL logging collector in postgresql.conf so that server
  startup and error messages are written to files on disk.

  Without it, postgresql.conf keeps logging_collector commented out (default
  off). PostgreSQL then writes to stderr only, the Windows service manager
  swallows it, and old evidence on disk (C:\pgsql\pg.log) never gets updated.
  That is why S5-02 could not be verified.

  The script sets exactly four keys and leaves every other line untouched:
    logging_collector = on
    log_destination   = 'stderr'
    log_directory     = 'log'
    log_filename      = 'postgresql-%Y-%m-%d_%H%M%S.log'

  Existing commented duplicates are uncommented in place rather than
  appended, so the file does not grow a second set of keys. A timestamped
  backup (postgresql.conf.bak-<yyyyMMdd-HHmmss>) is written before the first
  change. This option implies -RestartService, because logging_collector is
  marked "change requires restart" in postgresql.conf.

.PARAMETER DataDir
  PostgreSQL data directory. Default: C:\pgsql\data
  Only used when -EnableLogging is supplied.

.PARAMETER VerifyOnly
  Read-only check. Exit 0 when Automatic, exit 1 otherwise.

.EXAMPLE
  Preview:
  powershell -NoProfile -ExecutionPolicy Bypass -File .\set-postgresql17-autostart.ps1 -WhatIf

.EXAMPLE
  Set Automatic:
  powershell -NoProfile -ExecutionPolicy Bypass -File .\set-postgresql17-autostart.ps1

.EXAMPLE
  Set Automatic and start:
  powershell -NoProfile -ExecutionPolicy Bypass -File .\set-postgresql17-autostart.ps1 -StartService

.EXAMPLE
  Verify:
  powershell -NoProfile -ExecutionPolicy Bypass -File .\set-postgresql17-autostart.ps1 -VerifyOnly
#>
[CmdletBinding(SupportsShouldProcess=$true, ConfirmImpact='Medium')]
param(
    [string]$ServiceName = 'postgresql-17',
    [switch]$StartService,
    [switch]$RestartService,
    [switch]$SkipReadinessCheck,
    [switch]$EnableLogging,
    [string]$DataDir = 'C:\pgsql\data',
    [switch]$VerifyOnly
)

$ErrorActionPreference = 'Stop'

function Get-ServiceState {
    return Get-Service -Name $ServiceName -ErrorAction Stop
}

<#
  Return the creation time of the oldest postgres.exe process, or $null.
  Used to prove the service really restarted: after a restart the process is
  re-created, so its creation time must be newer than $Since.
#>
function Get-PostgresProcessStart {
    $p = Get-CimInstance Win32_Process -Filter "Name='postgres.exe'" -ErrorAction SilentlyContinue |
         Sort-Object CreationDate | Select-Object -First 1
    if ($p) { return $p.CreationDate }
    return $null
}

<#
  Run pg_isready and translate the result into a boolean plus message.
  Returns $true when the server accepts connections.
#>
function Test-PgReady {
    $exe = 'C:\pgsql\pgsql\bin\pg_isready.exe'
    if (-not (Test-Path $exe)) {
        Write-Host ('  [SKIP] pg_isready not found at ' + $exe)
        return $null
    }
    $out = & $exe -h 127.0.0.1 -p 5432 2>&1
    $code = $LASTEXITCODE
    Write-Host ('  pg_isready: ' + $out + ' (exit=' + $code + ')')
    return ($code -eq 0)
}

<#
  Set a single key in postgresql.conf to a target value.

  Handles the three shapes a key can appear in:
    key = value            -> already active, rewrite the value
    #key = value           -> commented, uncomment in place
    (absent)               -> append a new line

  Everything else in the file is preserved byte for byte. Only the matching
  line is replaced; comments and blank lines are left alone.

  Returns a hashtable describing what happened so the caller can report it.
#>
function Set-PgConfKey {
    param(
        [Parameter(Mandatory)][string]$Content,
        [Parameter(Mandatory)][string]$Key,
        [Parameter(Mandatory)][string]$Value
    )

    # Match an optional leading '#' (and surrounding spaces) then the key.
    # \b after the key prevents 'log_directory' from matching a prefix of
    # a longer key name.
    $pattern = '(?m)^[ \t]*(?<hash>#[ \t]*)?' + [regex]::Escape($Key) + '[ \t]*=[ \t]*(?<val>[^\r\n#]*)'
    $m = [regex]::Match($Content, $pattern)

    if ($m.Success) {
        $wasCommented = [bool]$m.Groups['hash'].Value
        $oldValue     = $m.Groups['val'].Value.Trim()
        $newLine      = "$Key = $Value"
        $Content      = $Content.Remove($m.Index, $m.Length).Insert($m.Index, $newLine)
        return @{
            Content      = $Content
            Action       = $(if ($wasCommented) { 'uncommented' } else { 'updated' })
            OldValue     = $oldValue
            Key          = $Key
            Value        = $Value
        }
    }

    # Not present at all: append under a small marker comment.
    $suffix = "`r`n# Added by set-postgresql17-autostart.ps1`r`n$Key = $Value`r`n"
    if (-not $Content.EndsWith("`n")) { $Content += "`r`n" }
    return @{
        Content  = $Content + $suffix
        Action   = 'appended'
        OldValue = '<absent>'
        Key      = $Key
        Value    = $Value
    }
}

<#
  Enable the logging collector. Returns the path of the log directory so the
  caller can verify a file actually appears there after the restart.
#>
function Enable-PgLogging {
    param([Parameter(Mandatory)][string]$Dir)

    $conf = Join-Path $Dir 'postgresql.conf'
    if (-not (Test-Path $conf)) {
        throw ('postgresql.conf not found at ' + $conf)
    }

    $original = Get-Content -Path $conf -Raw -Encoding UTF8

    # Backup once per run, before any modification, so the original is
    # always recoverable even if a later step fails.
    $stamp  = (Get-Date).ToString('yyyyMMdd-HHmmss')
    $backup = "$conf.bak-$stamp"
    Copy-Item -Path $conf -Destination $backup -Force
    Write-Host ('  [BACKUP] ' + $backup)

    $content = $original
    $results = @()

    # Order matters only for readability; each call is independent.
    $results += Set-PgConfKey -Content $content -Key 'logging_collector' -Value 'on'
    $content  = $results[-1].Content

    $results += Set-PgConfKey -Content $content -Key 'log_destination' -Value "'stderr'"
    $content  = $results[-1].Content

    $results += Set-PgConfKey -Content $content -Key 'log_directory' -Value "'log'"
    $content  = $results[-1].Content

    $results += Set-PgConfKey -Content $content -Key 'log_filename' -Value "'postgresql-%Y-%m-%d_%H%M%S.log'"
    $content  = $results[-1].Content

    foreach ($r in $results) {
        Write-Host ('  [CONF] {0,-17} {1,-12} {2} -> {3}' -f $r.Key, $r.Action, $r.OldValue, $r.Value)
    }

    if ($content -eq $original) {
        Write-Host '  [CONF] no change needed; file left untouched'
    }
    else {
        # Write without BOM: PostgreSQL rejects a BOM at the start of
        # postgresql.conf on some versions.
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($conf, $content, $utf8NoBom)
        Write-Host ('  [CONF] written to ' + $conf)
    }

    return (Join-Path $Dir 'log')
}

<#
  Confirm the collector really started writing.

  Waits for a *.log file to appear in the log directory and to contain a
  line proving the server logged something. Retries because PostgreSQL
  creates the file only after it finishes starting up.
#>
function Test-PgLogFile {
    param(
        [Parameter(Mandatory)][string]$LogDir,
        [int]$TimeoutSeconds = 30
    )

    # Success criterion is "a collector log file exists", not "it already has
    # content". PostgreSQL creates the file at startup but flushes through a
    # buffer, so length can legitimately be 0 for a while right after a
    # restart. Requiring Length > 0 produced a false negative in testing:
    # the file was there at 0 bytes while the check kept failing.
    $newest = $null
    for ($i = 0; $i -lt $TimeoutSeconds; $i++) {
        if (Test-Path $LogDir) {
            $f = Get-ChildItem -Path $LogDir -Filter '*.log' -File -ErrorAction SilentlyContinue |
                 Sort-Object LastWriteTime -Descending | Select-Object -First 1
            if ($f) {
                $newest = $f
                if ($f.Length -gt 0) { break }
            }
        }
        Start-Sleep -Seconds 1
    }

    if (-not $newest) { return $null }

    Write-Host ('  [LOG] ' + $newest.FullName)
    Write-Host ('        size=' + $newest.Length + ' bytes, lastWrite=' + $newest.LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss'))
    if ($newest.Length -gt 0) {
        $head = Get-Content -Path $newest.FullName -TotalCount 3 -Encoding UTF8 -ErrorAction SilentlyContinue
        foreach ($line in $head) { Write-Host ('        | ' + $line) }
    }
    else {
        Write-Host '        (file present, content not yet flushed)'
    }
    return $newest.FullName
}

try {
    if ($env:OS -ne 'Windows_NT') {
        throw 'This script is for Windows services only. On Linux, use systemd.'
    }

    $service = Get-ServiceState
    Write-Host ('ServiceName : ' + $service.Name)
    Write-Host ('DisplayName : ' + $service.DisplayName)
    Write-Host ('Status      : ' + $service.Status)
    Write-Host ('StartType   : ' + $service.StartType)

    if ($VerifyOnly) {
        if ($service.StartType -eq [System.ServiceProcess.ServiceStartMode]::Automatic) {
            Write-Host 'VERIFY=PASS (Automatic)'
            exit 0
        }
        Write-Host ('VERIFY=FAIL (expected Automatic, actual ' + $service.StartType + ')')
        exit 1
    }

    if ($service.StartType -ne [System.ServiceProcess.ServiceStartMode]::Automatic) {
        $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
        $principal = [System.Security.Principal.WindowsPrincipal]::new($identity)
        if (-not $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) {
            throw 'Administrator privileges are required to change service startup type.'
        }

        if ($PSCmdlet.ShouldProcess($ServiceName, 'Set startup type to Automatic')) {
            Set-Service -Name $ServiceName -StartupType Automatic -ErrorAction Stop
            Write-Host ('[CHANGED] ' + $ServiceName + ' -> Automatic')
        }
        else {
            Write-Host '[WHATIF] No change made.'
            exit 0
        }
    }
    else {
        Write-Host '[OK] Service is already Automatic; no change needed.'
    }

    $after = Get-ServiceState
    Write-Host ('StartType   : ' + $after.StartType)
    if ($after.StartType -ne [System.ServiceProcess.ServiceStartMode]::Automatic) {
        throw ('Verification failed: expected Automatic, actual ' + $after.StartType)
    }

    if ($StartService -and $after.Status -ne [System.ServiceProcess.ServiceControllerStatus]::Running) {
        if ($PSCmdlet.ShouldProcess($ServiceName, 'Start service')) {
            Start-Service -Name $ServiceName -ErrorAction Stop
            $after = Get-ServiceState
            Write-Host ('[STARTED] Status=' + $after.Status)
        }
    }

    # ---------------------------------------------------------------
    # Logging collector (must happen BEFORE the restart, since
    # logging_collector is flagged "change requires restart")
    # ---------------------------------------------------------------
    $logDir = $null
    if ($EnableLogging) {
        Write-Host ('[LOGGING] enabling collector in ' + (Join-Path $DataDir 'postgresql.conf'))
        if ($PSCmdlet.ShouldProcess($DataDir, 'Enable logging_collector')) {
            $logDir = Enable-PgLogging -Dir $DataDir
            Write-Host ('[LOGGING] log directory will be ' + $logDir)
        }
        # The collector only takes effect after a restart, so force one.
        $RestartService = $true
        Write-Host '[LOGGING] restart implied by -EnableLogging'
    }

    # ---------------------------------------------------------------
    # Restart (to apply a postgresql.conf change, for example)
    # ---------------------------------------------------------------
    # Restart-Service talks to the Service Control Manager through
    # System.ServiceProcess.ServiceController, so it does not shell out to
    # sc.exe / net.exe. Both of those are on the program blacklist,
    # which is why `sc.exe failure ...` cannot be used here.
    if ($RestartService) {
        $beforeStart = Get-PostgresProcessStart
        $restartAt   = Get-Date
        Write-Host ('[RESTART] Requesting restart at ' + $restartAt.ToString('yyyy-MM-dd HH:mm:ss'))
        Write-Host ('         previous postgres.exe start: ' + $(if ($beforeStart) { $beforeStart.ToString('yyyy-MM-dd HH:mm:ss') } else { '<none>' }))

        if ($PSCmdlet.ShouldProcess($ServiceName, 'Restart service')) {
            Restart-Service -Name $ServiceName -Force -ErrorAction Stop
            Write-Host '[RESTART] Restart-Service returned without error'
        }

        # ---- Verification 1: service state ----
        $after = Get-ServiceState
        Write-Host ('  [1/3] Status=' + $after.Status + ' StartType=' + $after.StartType)
        if ($after.Status -ne [System.ServiceProcess.ServiceControllerStatus]::Running) {
            throw ('Restart verification failed: expected Running, actual ' + $after.Status)
        }

        # ---- Verification 2: process was re-created ----
        # A service that only "looks" restarted would still carry the old
        # process start time. Comparing timestamps proves the process was
        # genuinely replaced.
        $afterStart = $null
        for ($i = 0; $i -lt 10; $i++) {
            $afterStart = Get-PostgresProcessStart
            if ($afterStart -and $afterStart -gt $beforeStart) { break }
            Start-Sleep -Milliseconds 500
        }
        Write-Host ('  [2/3] postgres.exe start now: ' + $(if ($afterStart) { $afterStart.ToString('yyyy-MM-dd HH:mm:ss') } else { '<none>' }))
        if (-not $afterStart) {
            throw 'Restart verification failed: no postgres.exe process found'
        }
        if ($beforeStart -and $afterStart -le $beforeStart) {
            throw ('Restart verification failed: process start time did not advance (' + $afterStart.ToString('HH:mm:ss') + ')')
        }

        # ---- Verification 3: server accepts connections ----
        if ($SkipReadinessCheck) {
            Write-Host '  [3/3] [SKIP] readiness check skipped by -SkipReadinessCheck'
        }
        else {
            $ready = $null
            for ($i = 0; $i -lt 15; $i++) {
                $ready = Test-PgReady
                if ($ready -eq $true) { break }
                Start-Sleep -Seconds 1
            }
            Write-Host ('  [3/3] accepting connections = ' + $ready)
            if ($ready -eq $false) {
                throw 'Restart verification failed: pg_isready did not report accepting connections'
            }
        }

        Write-Host '[RESTARTED] All restart checks passed'

        # ---- Verification 4 (only when logging was enabled) ----
        # Proves the collector is actually writing, not just configured.
        # Configuration alone is not evidence: the file only appears once
        # the server has started with logging_collector=on.
        if ($EnableLogging -and $logDir) {
            Write-Host ('  [4/4] checking for log files in ' + $logDir + ' (exists=' + (Test-Path $logDir) + ')')
            $logFile = Test-PgLogFile -LogDir $logDir -TimeoutSeconds 30
            Write-Host ('  [4/4] log file created = ' + [bool]$logFile)
            if (-not $logFile) {
                throw ('Logging verification failed: no *.log appeared in ' + $logDir + ' within 30s')
            }
        }
    }

    Write-Host 'RESULT=PASS (Automatic startup mode verified)'
    exit 0
}
catch {
    Write-Host ('RESULT=FAIL: ' + $_.Exception.Message)
    exit 1
}
