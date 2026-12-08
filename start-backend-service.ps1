#requires -Version 5.1
<#
.SYNOPSIS
  Ensure the backend HTTP service (node server/index.js, default port 4174) is
  running. Idempotent: safe to run at every boot and at any time.

.DESCRIPTION
  Counterpart of set-postgresql17-autostart.ps1. That script handles the
  PostgreSQL Windows service; this one handles a plain node process that has
  no service wrapper.

  Why not a Windows service:
    Wrapping node in a service would need nssm or a custom shim, neither of
    which is present, and would add a supervisor that must itself stay
    healthy. A boot task that starts the process and exits leaves nothing
    resident, mirroring how the PostgreSQL task works.

  Startup order (must match what server/index.js actually does):
    1. Preflight  -- verify node.exe, server/index.js, port setting
    2. Already-up -- probe /api/health first; if healthy, do nothing
    3. Launch     -- start node detached, capture pid
    4. Wait       -- poll /api/health until 200 or timeout
    5. Report     -- log pid, port, store mode, health payload

  Order matters: the health probe runs BEFORE any launch attempt. Without it,
  a reboot task would start a second instance every boot and the second one
  would fail to bind port 4174.

  Initialisation done by the backend itself (this script only launches it):
    - CloudStore.load()  -- pulls the whole dataset from the cloud SDK
                            (config/cloud.json, mode=cloud). Failure throws,
                            so the process exits instead of serving an empty DB.
    - OpsEngine()        -- builds in-memory indexes over the loaded data.
    - purgeExpiredArchives() -- physically removes soft-deleted archives past
                            the retention window (default 90 days) BEFORE
                            listening, so the first request never sees a stale
                            index. Failure here is logged but does not abort.
    - server.listen()    -- binds PORT (default 4174).

  The backend does NOT depend on PostgreSQL: it talks to the cloud SDK, not to
  the local PG cluster. There is therefore no service dependency to declare,
  and this script does not wait for postgresql-17.

.PARAMETER Port
  Backend port. Default: 4174 (matches Number(process.env.PORT) || 4174).

.PARAMETER NodeExe
  Path to node.exe. Default: resolved via Get-Command, then a known location.

.PARAMETER ProjectDir
  Project root containing server/index.js. Default: the folder of this script.

.PARAMETER TimeoutSeconds
  How long to wait for /api/health after launching. Default: 60.
  Cloud mode loads the whole dataset at boot, so this is longer than a plain
  HTTP bind would need.

.PARAMETER VerifyOnly
  Read-only. Report whether the backend is healthy; exit 0 if UP, 1 otherwise.

.PARAMETER StopBackend
  Stop the instance tracked in the pid file. Does nothing if not running.

.EXAMPLE
  Ensure running (idempotent):
  powershell -NoProfile -ExecutionPolicy Bypass -File .\start-backend-service.ps1

.EXAMPLE
  Health only:
  powershell -NoProfile -ExecutionPolicy Bypass -File .\start-backend-service.ps1 -VerifyOnly

.EXAMPLE
  Stop the tracked instance:
  powershell -NoProfile -ExecutionPolicy Bypass -File .\start-backend-service.ps1 -StopBackend
#>
[CmdletBinding()]
param(
    [int]$Port = 4174,
    [string]$NodeExe,
    [string]$ProjectDir,
    [int]$TimeoutSeconds = 60,
    [switch]$VerifyOnly,
    [switch]$StopBackend
)

$ErrorActionPreference = 'Stop'

# $PSScriptRoot is not populated while param() defaults are evaluated in
# Windows PowerShell 5.1 (this bit us in register-pg-autostart-task.ps1).
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = (Get-Location).Path }
if (-not $ProjectDir) { $ProjectDir = $ScriptDir }

$ServerJs = Join-Path $ProjectDir 'server\index.js'
$LogDir   = Join-Path $ProjectDir 'logs'
$LogFile  = Join-Path $LogDir 'backend-service.log'
$PidFile  = Join-Path $LogDir 'backend-service.pid'

function Write-Step {
    param([string]$Text)
    Write-Host ('[BACKEND] ' + $Text)
}

function Get-Health {
    try {
        $r = Invoke-RestMethod -Uri ("http://127.0.0.1:$Port/api/health") -TimeoutSec 5 -ErrorAction Stop
        return $r
    }
    catch {
        return $null
    }
}

function Test-PortListening {
    $c = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    return [bool]$c
}

# ----------------------------------------------------------------------
# Preflight
# ----------------------------------------------------------------------
if (-not (Test-Path $ServerJs)) {
    throw ('server/index.js not found: ' + $ServerJs)
}

if (-not $NodeExe) {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) {
        $NodeExe = $cmd.Source
    }
    else {
        # Get-Command consults PATH. A scheduled task running as SYSTEM has a
        # system PATH that does not include per-user tool directories, so the
        # lookup fails there even though it works in an interactive shell.
        # That produced "node.exe not found. Pass -NodeExe explicitly." when
        # the task ran under SYSTEM while the same script worked by hand.
        # The candidates below cover the locations actually used on this
        # machine, plus the two standard installers.
        $candidates = @(
            (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'),
            (Join-Path $env:USERPROFILE '.workbuddy\binaries\node\versions\22.23.4-6\node.exe'),
            'C:\Program Files\nodejs\node.exe',
            'C:\Program Files (x86)\nodejs\node.exe'
        )
        foreach ($c in $candidates) { if ($c -and (Test-Path $c)) { $NodeExe = $c; break } }

        # Last resort: scan the WorkBuddy-managed node versions, which live
        # under a per-user folder with a version-numbered directory.
        if (-not $NodeExe) {
            foreach ($base in @('C:\Users\Administrator\.workbuddy\binaries\node\versions',
                                (Join-Path $env:USERPROFILE '.workbuddy\binaries\node\versions'))) {
                if ($NodeExe) { break }
                if (-not (Test-Path $base)) { continue }
                $hit = Get-ChildItem -Path $base -Filter 'node.exe' -Recurse -ErrorAction SilentlyContinue |
                       Sort-Object FullName -Descending | Select-Object -First 1
                if ($hit) { $NodeExe = $hit.FullName }
            }
        }
    }
}
if (-not $NodeExe) {
    throw 'node.exe not found. Pass -NodeExe explicitly.'
}

New-Item -ItemType Directory -Path $LogDir -Force | Out-Null

# ----------------------------------------------------------------------
# Health probe first -- never start a second instance on top of a healthy one
# ----------------------------------------------------------------------
$health = Get-Health
$listening = Test-PortListening

if ($VerifyOnly) {
    if ($health -and $health.ok) {
        Write-Step ('Verify: UP  status=' + $health.data.status + ' groups=' + $health.data.groups)
        Write-Host 'VERIFY=PASS (backend healthy)'
        exit 0
    }
    Write-Step 'Verify: DOWN'
    if ($listening) { Write-Step ('port ' + $Port + ' is listening but /api/health failed') }
    Write-Host 'VERIFY=FAIL (backend not healthy)'
    exit 1
}

if ($StopBackend) {
    $stopped = $false
    if (Test-Path $PidFile) {
        $trackedPid = (Get-Content $PidFile -Raw).Trim()
        $p = Get-Process -Id $trackedPid -ErrorAction SilentlyContinue
        if ($p) {
            Write-Step ('stopping tracked pid ' + $trackedPid)
            Stop-Process -Id $trackedPid -Force
            $stopped = $true
        }
        Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
    }
    if (-not $stopped) { Write-Step 'no tracked instance to stop' }
    exit 0
}

if ($health -and $health.ok) {
    Write-Step ('already UP, nothing to do. status=' + $health.data.status)
    Write-Step ('  groups=' + $health.data.groups + ' port=' + $Port)
    Write-Host 'RESULT=PASS (backend already running)'
    exit 0
}

if ($listening) {
    # Port held by something that is not answering health checks. Refuse to
    # launch: the new process would fail to bind and exit immediately, and the
    # log would show a confusing EADDRINUSE instead of the real problem.
    Write-Step ('port ' + $Port + ' is already listening but /api/health is not OK')
    Write-Step 'refusing to start a second instance; investigate the existing listener first'
    Write-Host 'RESULT=FAIL (port busy, backend not healthy)'
    exit 1
}

# ----------------------------------------------------------------------
# Launch
# ----------------------------------------------------------------------
Write-Step ('node      : ' + $NodeExe)
Write-Step ('server    : ' + $ServerJs)
Write-Step ('port      : ' + $Port)
Write-Step ('workingdir: ' + $ProjectDir)

# Launch detached via WMI, not Start-Process.
#
# Why: a process created by Start-Process stays inside the caller's job object.
# When the hosting interpreter exits -- which is exactly what happens for a
# scheduled task, and also when the script runs under a wrapper -- Windows
# tears down the whole job, children included. Testing showed the backend
# reaching RESULT=PASS with a healthy pid and then vanishing seconds later,
# with 4174 no longer listening.
#
# Win32_Process.Create starts the process outside that job, so it survives.
# The trade-off is that we cannot redirect the child's stdout through WMI,
# so the command line itself carries the redirection.
$errFile = $LogFile -replace '\.log$', '.err.log'
$cmdLine = 'cmd.exe /c ""' + $NodeExe + '" "server/index.js" >> "' + $LogFile + '" 2>> "' + $errFile + '""'

Write-Step ('launching detached via Win32_Process')

# Clear proxy variables before launching.
#
# Two separate problems, both observed on this machine:
#   1. The sandbox sets HTTP_PROXY/https_proxy to a local intercepting proxy.
#      The backend must reach the cloud SDK directly, so an inherited proxy
#      breaks data loading.
#   2. HTTP_PROXY and http_proxy (and the HTTPS pair) coexist with different
#      casing. Windows treats them as duplicate keys, and any enumeration such
#      as Get-ChildItem Env: throws "an item with the same key has already
#      been added". A child process inheriting that state fails in ways that
#      look unrelated to the real cause.
#
# SetEnvironmentVariable on the Process target removes the variable outright.
# It is used instead of Remove-Item Env: because the latter is exactly the
# enumeration that throws when duplicates are present.
foreach ($name in @('HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy')) {
    try { [Environment]::SetEnvironmentVariable($name, $null, 'Process') } catch { }
}

# WMI-created processes inherit the creator's environment block, so clearing
# it here is what keeps the child clean.

$created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine      = $cmdLine
    CurrentDirectory = $ProjectDir
}

if ($created.ReturnValue -ne 0) {
    Write-Step ('Win32_Process.Create failed, ReturnValue=' + $created.ReturnValue)
    Write-Host 'RESULT=FAIL (could not create the backend process)'
    exit 1
}

$childPid = [int]$created.ProcessId
Write-Step ('started pid ' + $childPid)
Set-Content -Path $PidFile -Value $childPid -Encoding ascii

# ----------------------------------------------------------------------
# Wait for health
# ----------------------------------------------------------------------
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$health = $null
while ($sw.Elapsed.TotalSeconds -lt $TimeoutSeconds) {
    # Track by pid: the process was created through WMI, so there is no
    # [System.Diagnostics.Process] handle to call Refresh() on.
    $alive = $null -ne (Get-Process -Id $childPid -ErrorAction SilentlyContinue)
    if (-not $alive) {
        $errTail = ''
        if (Test-Path $errFile) {
            $errTail = (Get-Content $errFile -Tail 5 -ErrorAction SilentlyContinue) -join ' | '
        }
        Write-Step ('process exited during startup, pid=' + $childPid)
        if ($errTail) { Write-Step ('stderr tail: ' + $errTail) }
        Write-Host 'RESULT=FAIL (backend exited before becoming healthy)'
        exit 1
    }
    $health = Get-Health
    if ($health -and $health.ok) { break }
    Start-Sleep -Milliseconds 700
}

if (-not ($health -and $health.ok)) {
    Write-Step ('no healthy response within ' + $TimeoutSeconds + 's; leaving process running pid=' + $childPid)
    Write-Host 'RESULT=FAIL (health check timed out)'
    exit 1
}

Write-Step ('healthy after ' + [math]::Round($sw.Elapsed.TotalSeconds, 1) + 's')
Write-Step ('  status    = ' + $health.data.status)
Write-Step ('  schema    = ' + $health.data.schemaVersion)
Write-Step ('  groups    = ' + $health.data.groups)
Write-Step ('  accounts  = ' + $(if ($health.data.accounts) { $health.data.accounts.total } else { '?' }))
Write-Step ('  archives  = ' + $health.data.archives)
Write-Step ('  users     = ' + $health.data.users)
Write-Host 'RESULT=PASS (backend running and healthy)'
exit 0
