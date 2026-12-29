#Requires -Version 5.1
<#
.SYNOPSIS
    开机自动启用蓝牙适配器（Realtek Bluetooth Adapter）—— 计划任务注册脚本

.DESCRIPTION
    背景：本机 Realtek 蓝牙适配器（USB\VID_1358&PID_C123\00E04C000001）驱动为 2020 年版
    1.8.1053.3014，全天报 BTHUSB ID 5（HCI 事件未收到）。用户决定「保持禁用」以停止错误，
    但若想开机后自动启用蓝牙，用本脚本注册「开机/登录后自动启用蓝牙」的计划任务。

    做法：注册一个 SYSTEM 计划任务，触发器 = 开机（AtStartup）+ 延迟 60 秒（等设备枚举完），
    动作 = 调用本目录下的 fix_bluetooth_driver_20261221.ps1 -Enable -Yes。
    并在任务描述里注明来源与回退方法。

    本脚本默认只做「注册/查看」，不立即启用蓝牙。要启用蓝牙请用 fix_bluetooth_driver 脚本。
    提供 -Unregister 删除该任务。

.PARAMETER TaskName
    计划任务名，默认 `Enable-Bluetooth-OnBoot`。

.PARAMETER DelaySeconds
    开机后延迟多少秒再执行（默认 60，等 USB 设备枚举完成）。

.PARAMETER Unregister
    删除已注册的任务（不启用/不碰蓝牙）。

.PARAMETER Show
    只查看当前任务状态（不注册）。

.PARAMETER Force
    强制重新注册（覆盖已有同名任务）。

副作用声明：
    ⚠️ 会变更系统计划任务：Register-ScheduledTask -Force 注册 SYSTEM 级计划任务
       「Enable-Bluetooth-OnBoot」（开机触发 + 延迟 60s，调用 fix_bluetooth_driver -Enable -Yes）。
       覆盖同名任务；不需要时会话外仍会在每次开机触发（-Show 只看、-Unregister 删除）。
    目标范围：本机 Windows 任务计划程序（任务名 Enable-Bluetooth-OnBoot ≤ 默认名）；不碰蓝牙设备本身、
       不写 docs/、data/。
    还原：.\scripts\enable_bluetooth_on_boot_20261221.ps1 -Unregister（删除该任务）；
       或 schtasks /Delete /TN "Enable-Bluetooth-OnBoot" /F。

.EXAMPLE
    # 注册（只需一次）
    powershell -ExecutionPolicy Bypass -File .\scripts\enable_bluetooth_on_boot_20261221.ps1

.EXAMPLE
    # 查看
    powershell -ExecutionPolicy Bypass -File .\scripts\enable_bluetooth_on_boot_20261221.ps1 -Show

.EXAMPLE
    # 撤销（删除任务，蓝牙保持现状）
    powershell -ExecutionPolicy Bypass -File .\scripts\enable_bluetooth_on_boot_20261221.ps1 -Unregister
#>
param(
    [string]$TaskName = "Enable-Bluetooth-OnBoot",
    [int]$DelaySeconds = 60,
    [switch]$Unregister,
    [switch]$Show,
    [switch]$Force
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$scriptPath = Join-Path $PSScriptRoot "fix_bluetooth_driver_20261221.ps1"
$powershell = "C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
$logPath = Join-Path $root "logs\bluetooth-enable-onboot.log"

function Test-Admin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# ---------- -Show：只看状态 ----------
if ($Show) {
    $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $t) { Write-Host "任务 [$TaskName] 不存在" -ForegroundColor Yellow; exit 1 }
    $t | Format-List TaskName, State, Description
    $t.Triggers | Format-List StartBoundary, Delay, Enabled
    $t.Actions | Format-List Execute, Arguments, WorkingDirectory
    Write-Host "最近运行:" -ForegroundColor Cyan
    Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue |
        Format-List LastRunTime, LastTaskResult, NextRunTime
    exit 0
}

# ---------- -Unregister：删除 ----------
if ($Unregister) {
    if (-not (Test-Admin)) { Write-Host "需要管理员权限" -ForegroundColor Red; exit 2 }
    try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop; Write-Host "[OK] 已删除任务 [$TaskName]" -ForegroundColor Green }
    catch { Write-Host "[ERR] 删除失败: $($_.Exception.Message)" -ForegroundColor Red; exit 1 }
    exit 0
}

if (-not (Test-Admin)) { Write-Host "需要管理员权限（右键 → 以管理员身份运行 PowerShell）" -ForegroundColor Red; exit 2 }
if (-not (Test-Path $scriptPath)) { Write-Host "找不到 $scriptPath" -ForegroundColor Red; exit 2 }

# 已存在且未加 Force → 提示
$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing -and -not $Force) {
    Write-Host "任务 [$TaskName] 已存在（State=$($existing.State)）。重注册请加 -Force；查看用 -Show" -ForegroundColor Yellow
    exit 0
}

# 组装：开机触发（延迟 DelaySeconds）→ 调 fix_bluetooth_driver.ps1 -Enable -Yes → 写日志
$arg = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$scriptPath`" -Enable -Yes *> `"$logPath`""
$desc = "开机后自动启用蓝牙适配器（Realtek USB\VID_1358&PID_C123）。由 enable_bluetooth_on_boot_20261221.ps1 注册；删除用同一脚本 -Unregister。"

# 【为什么用 XML 注册】实测 PowerShell 5.1 的 `New-ScheduledTaskTrigger -AtStartup -RandomDelay`
# 生成的 BootTrigger 在导出 XML 里是 `<BootTrigger />`——Delay 属性被丢掉（开机立刻跑，不等设备枚举）。
# 用 XML 明确写 `<BootTrigger><Delay>PT1M</Delay></BootTrigger>` 才能让延迟生效。
$xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>$($desc -replace '&','&amp;')</Description>
    <URI>\$TaskName</URI>
  </RegistrationInfo>
  <Principals>
    <Principal id="Author">
      <UserId>S-1-5-18</UserId>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT5M</ExecutionTimeLimit>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <StartWhenAvailable>true</StartWhenAvailable>
  </Settings>
  <Triggers>
    <BootTrigger>
      <Delay>PT${DelaySeconds}S</Delay>
      <Enabled>true</Enabled>
    </BootTrigger>
  </Triggers>
  <Actions Context="Author">
    <Exec>
      <Command>$powershell</Command>
      <Arguments>$arg</Arguments>
      <WorkingDirectory>$root</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"@

try {
    Register-ScheduledTask -TaskName $TaskName -Xml $xml -Force | Out-Null
    Write-Host "[OK] 已注册计划任务: $TaskName" -ForegroundColor Green
    Write-Host "  触发: 开机后延迟 ${DelaySeconds}s" -ForegroundColor Gray
    Write-Host "  动作: $powershell -File `"$scriptPath`" -Enable -Yes" -ForegroundColor Gray
    Write-Host "  日志: $logPath" -ForegroundColor Gray
    Write-Host "  查看: 本脚本 -Show ；删除: 本脚本 -Unregister" -ForegroundColor Gray
} catch {
    Write-Host "[ERR] 注册失败: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
