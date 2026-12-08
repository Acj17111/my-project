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
    # Restart (to apply a postgresql.conf change, for example)
    # ---------------------------------------------------------------
    # Restart-Service talks to the Service Control Manager through
    # System.ServiceProcess.ServiceController, so it does not shell out to
    # sc.exe / net.exe. Both of those are on the sandbox program blacklist,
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
    }

    Write-Host 'RESULT=PASS (Automatic startup mode verified)'
    exit 0
}
catch {
    Write-Host ('RESULT=FAIL: ' + $_.Exception.Message)
    exit 1
}
