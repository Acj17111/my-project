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
    [switch]$VerifyOnly
)

$ErrorActionPreference = 'Stop'

function Get-ServiceState {
    return Get-Service -Name $ServiceName -ErrorAction Stop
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

    Write-Host 'RESULT=PASS (Automatic startup mode verified)'
    exit 0
}
catch {
    Write-Host ('RESULT=FAIL: ' + $_.Exception.Message)
    exit 1
}
