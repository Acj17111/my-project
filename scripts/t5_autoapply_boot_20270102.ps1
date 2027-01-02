#Requires -Version 5.1
<#
.SYNOPSIS
    注册「t5_autoapply 常驻守护」的开机自启计划任务（Windows 任务计划程序 · SYSTEM 开机触发）

.DESCRIPTION
    让 scripts\t5_autoapply_20270102.mjs 在**开机后自动常驻**（不需要登录）：它监听 %USERPROFILE%\.t5\hun.env（项目外目录）的修改时间，
    文件一变就自动跑一遍 P0 链（重启 4174 → 验 [T5] 注入 → 真冒烟 → 端点级）。

    做法：注册一个**当前用户**的计划任务（登录触发 AtLogOn + 延迟 30s），动作 =
      node.exe scripts\t5_autoapply_20270102.mjs --env-file %TEMP%\hun.env
    工作目录 = 项目根；日志 = logs\t5_autoapply.log（脚本自己写）。

.PARAMETER TaskName
    计划任务名，默认 T5-AutoApply。

.PARAMETER DelaySeconds
    开机后延迟多少秒启动（默认 60，等系统与网络就绪）。

.PARAMETER NodePath
    node.exe 路径（默认自动找：PATH 里的 node，或本机 WorkBuddy 自带 node）。

.PARAMETER Unregister
    删除已注册的任务（不动正在跑的守护进程）。

.PARAMETER Show
    只看当前任务状态（不注册）。

.PARAMETER Force
    覆盖注册（同名任务先删再建）。

副作用声明：
    ⚠️ 会变更系统计划任务：Register-ScheduledTask -Force 注册当前用户级计划任务
       「T5-AutoApply」（登录触发 + 延迟 30s，运行 t5_autoapply 守护，监听 %TEMP%\hun.env）。
       覆盖同名任务；-Show 只看、-Unregister 删除。
    目标范围：本机 Windows 任务计划程序（任务名 T5-AutoApply）；不写 docs/、data/，不碰其他计划任务。
    还原：powershell -ExecutionPolicy Bypass -File .\scripts\t5_autoapply_boot_20270102.ps1 -Unregister
       或 schtasks /Delete /TN "T5-AutoApply" /F
#>
param(
    [string]$TaskName = "T5-AutoApply",
    [int]$DelaySeconds = 60,
    [string]$EnvFile = "",
    [string]$NodePath = "",
    [switch]$Unregister,
    [switch]$Show,
    [switch]$Force,
    [bool]$NoCall = $true
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$script = Join-Path $root "scripts\t5_autoapply_20270102.mjs"
if (-not $EnvFile) { $EnvFile = Join-Path $env:USERPROFILE ".t5\hun.env" }
$EnvFile = [System.IO.Path]::GetFullPath($EnvFile)

# ---------- -Show：只看状态 ----------
if ($Show) {
    $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $t) { Write-Host "任务 [$TaskName] 不存在" -ForegroundColor Yellow; exit 1 }
    $t | Format-List TaskName, State, Description
    Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue |
        Format-List LastRunTime, LastTaskResult, NextRunTime
    exit 0
}

# ---------- -Unregister：删除 ----------
if ($Unregister) {
    $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $t) { Write-Host "任务 [$TaskName] 不存在（无需删除）" -ForegroundColor Yellow; exit 0 }
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "[OK] 已删除计划任务: $TaskName" -ForegroundColor Green
    exit 0
}

# ---------- 前置检查 ----------
if (-not (Test-Path $script)) { Write-Host "[ERR] 找不到 $script" -ForegroundColor Red; exit 1 }

if (-not $NodePath) {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { $NodePath = $cmd.Source }
}
if (-not $NodePath) {
    $cand = Join-Path $env:USERPROFILE ".workbuddy\binaries\node\versions\22.23.4-6\node.exe"
    if (Test-Path $cand) { $NodePath = $cand }
}
if (-not $NodePath -or -not (Test-Path $NodePath)) {
    Write-Host "[ERR] 找不到 node.exe（可通过 -NodePath 指定）" -ForegroundColor Red; exit 1
}
Write-Host "node  : $NodePath"
Write-Host "脚本  : $script"
Write-Host "env   : $EnvFile"

if (-not (Test-Path $EnvFile)) {
    Write-Host "[WARN] $EnvFile 不存在——守护仍会启动，但环境文件出现前不会触发（按设计）" -ForegroundColor Yellow
}

# ---------- 注册计划任务（当前用户，登录触发） ----------
$argLine = '"' + $script + '" --env-file "' + $EnvFile + '"' + $(if ($NoCall) { ' --no-call' } else { '' })
$action = New-ScheduledTaskAction -Execute $NodePath -Argument $argLine -WorkingDirectory $root

$trigger = New-ScheduledTaskTrigger -AtStartup
$trigger.Delay = "PT${DelaySeconds}S"

$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)

if ($Force) {
    $old = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($old) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false }
}

try {
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force -Description "T5 auto-apply 守护（SYSTEM 开机触发）：监听 %USERPROFILE%\.t5\hun.env，变化即跑 P0 链（t5_p0_run_20270102.mjs）。注册脚本 scripts\t5_autoapply_boot_20270102.ps1；删除用 -Unregister。" | Out-Null
    Write-Host "[OK] 已注册计划任务: $TaskName" -ForegroundColor Green
    Write-Host "  触发: 开机后延迟 ${DelaySeconds}s（SYSTEM，无需登录）" -ForegroundColor Gray
    Write-Host "  动作: $NodePath $argLine" -ForegroundColor Gray
    Write-Host "  查看: .\scripts\t5_autoapply_boot_20270102.ps1 -Show" -ForegroundColor Gray
    Write-Host "  删除: .\scripts\t5_autoapply_boot_20270102.ps1 -Unregister" -ForegroundColor Gray
} catch {
    Write-Host "[ERR] 注册失败: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
