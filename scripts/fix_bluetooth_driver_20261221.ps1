#Requires -Version 5.1
<#
.SYNOPSIS
    Windows 蓝牙适配器驱动排查 / 更新 / 重装 / 禁用 —— 自动化脚本

.DESCRIPTION
    面向 BTHUSB 报错（ID 5「HCI 事件未收到」）的蓝牙适配器（本机实测：Realtek Bluetooth Adapter，
    USB\VID_1358&PID_C123\00E04C000001，驱动 1.8.1053.3014 / 2020-09-22）。

    流程：定位蓝牙适配器 → 备份当前驱动（导出到 D:\drv-backup）→ 按开关执行
          （查看/检查、更新驱动、重装设备、禁用/启用适配器）→ 每步判断结果并给出提示。

    默认只做「只读」：不加任何 -*Action 参数时 = 只检查并报告，不修改任何东西。
    任何改动前都会打印计划并等待确认（可用 -Yes 跳过确认）。

.PARAMETER Check
    只检查并报告（默认行为，无需显式指定）。

.PARAMETER UpdateDriver
    尝试更新驱动：优先用 -DriverPath（本地 .inf 目录），否则走 pnputil 扫描/Windows 更新
    的可选更新。会先备份。

.PARAMETER Reinstall
    重装设备：卸载设备（可选删驱动）→ 扫描硬件改动 → 重新安装（需 -DriverPath 或已备份）。

.PARAMETER Disable
    禁用蓝牙适配器（用户确认“不常用”时用）。可随时用 -Enable 恢复。

.PARAMETER Enable
    重新启用已被禁用的蓝牙适配器。

.PARAMETER DriverPath
    本地驱动目录（含 .inf）。用于 Update/Reinstall 指定安装源。默认使用 D:\drv-backup。

.PARAMETER BackupDir
    备份目录，默认 D:\drv-backup。

.PARAMETER Yes
    跳过交互确认（用于无人值守 / 定时任务）。

.PARAMETER NoRestart
    需要重启时不自动重启（默认只是提示）。

副作用声明：
    ⚠️ 会变更系统设备/驱动状态（仅在显式传 -UpdateDriver / -Reinstall / -Disable / -Enable 时）：
       pnputil 导出/更新/删除驱动、禁用或启用蓝牙适配器、按需重启设备；默认无参数 = 只读检查。
       操作前会打印计划并要求确认（-Yes 跳过）。
    目标范围：本机 Realtek Bluetooth Adapter（USB\VID_1358&PID_C123\00E04C000001）驱动；
       驱动备份写到 D:\drv-backup；不写 docs/、data/。
    还原：驱动改动前已导出备份到 D:\drv-backup（pnputil /export-driver），
       可用 -DriverPath D:\drv-backup -UpdateDriver 回滚；-Disable 可用 -Enable 恢复；
       设备级改动可用「设备管理器 → 扫描硬件改动」恢复。

.EXAMPLE
    # 只检查（默认，只读）
    powershell -ExecutionPolicy Bypass -File .\scripts\fix_bluetooth_driver_20261221.ps1

.EXAMPLE
    # 备份当前驱动 + 尝试更新（用 D:\drv-backup 里的 INF）
    .\scripts\fix_bluetooth_driver_20261221.ps1 -UpdateDriver -DriverPath D:\drv-backup -Yes

.EXAMPLE
    # 蓝牙不常用：禁用（可随时 -Enable 恢复）
    .\scripts\fix_bluetooth_driver_20261221.ps1 -Disable -Yes
#>
param(
    [switch]$Check,
    [switch]$UpdateDriver,
    [switch]$Reinstall,
    [switch]$Disable,
    [switch]$Enable,
    [string]$DriverPath = "D:\drv-backup",
    [string]$BackupDir = "D:\drv-backup",
    [switch]$Yes,
    [switch]$NoRestart,
    [string]$LogFile = ""
)

$ErrorActionPreference = "Stop"
$script:Issues = @()
# 【2026-12-21 坑】脚本顶层 local==script 同作用域：`$script:LogFile = `$null 会把 param 的 `$LogFile 也清空。
# 改用 `$script:LogFile = `$LogFile（没有 -LogFile 时为 ''，Write-Log 显式判断）。
$script:LogFile = $LogFile

function Write-Step([string]$msg) { Write-Host "`n=== $msg ===" -ForegroundColor Cyan; Write-Log $msg }
function Write-Ok([string]$msg)   { Write-Host "  [OK]   $msg" -ForegroundColor Green;  Write-Log "OK   $msg" }
function Write-Info([string]$msg) { Write-Host "  [INFO] $msg"; Write-Log "INFO $msg" }
function Write-Warn2([string]$msg){ Write-Host "  [WARN] $msg" -ForegroundColor Yellow; Write-Log "WARN $msg" }
function Write-Err([string]$msg)  { Write-Host "  [ERR]  $msg" -ForegroundColor Red;    Write-Log "ERR  $msg"; $script:Issues += $msg }

function Write-Log([string]$msg) {
    if ($script:LogFile) {
        try { Add-Content -Path $script:LogFile -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $msg) -Encoding UTF8 } catch {}
    }
}

function Test-Admin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $p = New-Object Security.Principal.WindowsPrincipal($id)
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Confirm-Action([string]$Title) {
    if ($Yes) { return $true }
    Write-Host ""
    Write-Host "  即将执行: $Title" -ForegroundColor Yellow
    $r = Read-Host "  确认执行? (y/N)"
    return ($r -eq 'y' -or $r -eq 'Y')
}

function Get-BluetoothAdapter {
    # 优先按已知 Realtek 适配器，再退化为「Bluetooth 类里非 Microsoft 的那一个」
    $cands = @(Get-PnpDevice -Class Bluetooth -ErrorAction SilentlyContinue |
        Where-Object { $_.FriendlyName -notlike "*Microsoft*" -and $_.FriendlyName -notlike "*RFCOMM*" })
    if ($cands.Count -eq 0) { return $null }
    $realtek = $cands | Where-Object { $_.FriendlyName -like "*Realtek*" } | Select-Object -First 1
    if ($realtek) { return $realtek }
    return $cands[0]
}

function Get-AdapterDriverInfo($dev) {
    $info = [ordered]@{}
    try {
        $p = Get-PnpDeviceProperty -InstanceId $dev.InstanceId -KeyName `
            "DEVPKEY_Device_DriverVersion","DEVPKEY_Device_DriverDate","DEVPKEY_Device_DriverProvider","DEVPKEY_Device_ProblemCode" `
            -ErrorAction Stop
        foreach ($x in $p) { $info[$x.KeyName] = $x.Data }
    } catch { }
    return $info
}

function Get-BthErrorCount {
    # 统计近 24h 的 BTHUSB 错误（ID 5 为主）
    try {
        $ev = Get-WinEvent -FilterHashtable @{LogName='System'; ProviderName='BTHUSB'; StartTime=(Get-Date).AddHours(-24)} -ErrorAction SilentlyContinue
        return @($ev).Count
    } catch { return 0 }
}

# ---------- 主流程 ----------
$isAdmin = Test-Admin
Write-Host "=========================================================" -ForegroundColor DarkGray
Write-Host "  蓝牙适配器驱动排查脚本  $(Get-Date -Format 'yyyy-MM-dd HH:mm')" -ForegroundColor White
Write-Host "  管理员权限: $(if($isAdmin){'是'}else{'否（仅能只读检查）'})" -ForegroundColor $(if($isAdmin){'Green'}else{'Yellow'})
Write-Host "=========================================================" -ForegroundColor DarkGray

$logDir = Join-Path $env:TEMP "bt_fix_logs"
# 【2026-12-21】-LogFile 指定固定日志路径（开机自启计划任务用 <repo>\logs\bluetooth-enable-onboot.log，
# 避免计划任务里 `*>` 重定向在 SYSTEM 下写不出内容的问题）。未指定时仍写到 %TEMP%\bt_fix_logs\。
if ($LogFile) {
    $fa = Split-Path -Parent $LogFile
    if ($fa -and -not (Test-Path $fa)) { New-Item -ItemType Directory -Path $fa -Force | Out-Null }
    $script:LogFile = $LogFile
    Remove-Item $script:LogFile -ErrorAction SilentlyContinue
    try { Add-Content -Path $script:LogFile -Value ("===== bt_fix run {0} 参数: {1} =====" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), ($PSCommandPath)) -Encoding UTF8 } catch {}
} else {
    if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
    $script:LogFile = Join-Path $logDir ("bt_fix_{0}.log" -f (Get-Date -Format 'yyyyMMdd_HHmmss'))
}

# 1) 定位蓝牙适配器
Write-Step "1/5 定位蓝牙适配器"
$dev = Get-BluetoothAdapter
if (-not $dev) {
    Write-Err "未找到蓝牙适配器（Bluetooth 类下没有非 Microsoft 的设备）。"
    Write-Info "可能原因：蓝牙被禁用/未启用、BIOS 关闭、或适配器硬件未枚举。"
    Write-Info "可先在设备管理器确认“蓝牙”节点是否存在。"
    exit 2
}
Write-Ok ("适配器: {0}" -f $dev.FriendlyName)
Write-Info ("InstanceId: {0}" -f $dev.InstanceId)
Write-Info ("状态: {0}  (Problem={1})" -f $dev.Status, $dev.Problem)

$di = Get-AdapterDriverInfo $dev
if ($di.Count) {
    Write-Info ("驱动: {0} / {1} / {2}" -f `
        $di['DEVPKEY_Device_DriverProvider'], $di['DEVPKEY_Device_DriverVersion'], $di['DEVPKEY_Device_DriverDate'])
}

$bthCount = Get-BthErrorCount
Write-Info ("近 24h BTHUSB 错误数: {0}" -f $bthCount)
if ($bthCount -gt 0) { Write-Warn2 "BTHUSB 仍在报错 —— 建议更新驱动（-UpdateDriver）或核对硬件" }

# 2) 只读检查（未指定任何动作 → 到此结束）
$actions = @()
if ($UpdateDriver) { $actions += 'UpdateDriver' }
if ($Reinstall)    { $actions += 'Reinstall' }
if ($Disable)      { $actions += 'Disable' }
if ($Enable)       { $actions += 'Enable' }

if ($actions.Count -eq 0 -or $Check) {
    Write-Step "2/5 只读检查（未指定动作，不修改任何内容）"
    Write-Info "下一步可用参数："
    Write-Info "  -UpdateDriver  用 -DriverPath 里的 .inf 或 Windows 更新升级驱动"
    Write-Info "  -Reinstall     卸载设备后重装（建议先 -UpdateDriver）"
    Write-Info "  -Disable / -Enable  禁用 / 启用蓝牙适配器（蓝牙不常用时）"
    Write-Info "  -DriverPath <目录>   指定驱动包目录（默认 D:\drv-backup）"
    Write-Info "  -Yes           跳过交互确认"
    Write-Host "`n完成（只读检查，无改动）。日志: $script:LogFile" -ForegroundColor Green
    exit 0
}

if (-not $isAdmin) {
    Write-Err "当前不是管理员权限，无法修改驱动/设备。请用“管理员 PowerShell”重跑本脚本。"
    exit 2
}

# 3) 需要改动前：确认 + 备份
Write-Step "2/5 改动前确认"
$planLines = @()
if ($UpdateDriver) { $planLines += "更新驱动（源: $DriverPath）" }
if ($Reinstall)    { $planLines += "重装设备（卸载后重新枚举）" }
if ($Disable)      { $planLines += "禁用蓝牙适配器（可随时恢复）" }
if ($Enable)       { $planLines += "启用蓝牙适配器" }
$planLines | ForEach-Object { Write-Info ("计划: " + $_) }

if (-not (Confirm-Action ("对 {0} 执行: {1}" -f $dev.FriendlyName, ($planLines -join '；')))) {
    Write-Info "用户取消，未做任何修改。"
    exit 0
}

# 3.1 备份当前驱动（导出 driverstore 的 INF 包到 BackupDir）
Write-Step "3/5 备份当前驱动 -> $BackupDir"
try {
    if (-not (Test-Path $BackupDir)) { New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null }
    # 找到当前设备的原始 INF 名：从 pnputil /enum-drivers 里按 Realtek + 蓝牙匹配
    $pnp = & pnputil /enum-drivers 2>&1 | Out-String
    $inf = $null
    foreach ($m in [regex]::Matches($pnp, '发布名称:\s*(oem\d+\.inf)[\s\S]{0,200}?(Realtek)[\s\S]{0,200}?蓝牙|[发布名称:\s*(oem\d+\.inf)[\s\S]{0,120}?(Realtek)')) {
        $inf = if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[3].Value }; break
    }
    if (-not $inf) {
        # 退化：直接找 FriendlyName 相关的 oem*.inf（按 class=Bluetooth 的）
        $blk = [regex]::Match($pnp, '(?s)(发布名称:\s*oem\d+\.inf[\s\S]{0,300}?类名:\s*蓝牙)')
        if ($blk.Success) { $inf = [regex]::Match($blk.Value, '发布名称:\s*(oem\d+\.inf)').Groups[1].Value }
    }
    if ($inf) {
        Write-Info ("当前驱动包: {0}" -f $inf)
        & pnputil /export-driver $inf $BackupDir 2>&1 | Out-Null
        $cnt = @(Get-ChildItem $BackupDir -File -ErrorAction SilentlyContinue).Count
        if ($cnt -gt 0) { Write-Ok ("驱动已备份到 {0}（{1} 个文件）" -f $BackupDir, $cnt) }
        else { Write-Warn2 "pnputil 导出返回但目录为空，请检查 $BackupDir" }
    } else {
        Write-Warn2 "未能从 pnputil 列表识别蓝牙驱动包名，跳过备份（不影响后续步骤）"
    }
} catch {
    Write-Warn2 ("备份驱动失败: {0}" -f $_.Exception.Message)
}

# 4) 执行动作
Write-Step "4/5 执行动作"

if ($UpdateDriver) {
    $src = $DriverPath
    $hasInf = (Test-Path $src) -and (@(Get-ChildItem $src -Filter "*.inf" -ErrorAction SilentlyContinue).Count -gt 0)
    if ($hasInf) {
        Write-Info ("从本地驱动包安装: {0}" -f $src)
        $out = & pnputil /add-driver (Join-Path $src "*.inf") /install 2>&1 | Out-String
        Write-Info ($out.Trim() -replace "`r?`n", " | ")
        if ($LASTEXITCODE -eq 0) { Write-Ok "pnputil 安装驱动成功" } else { Write-Warn2 ("pnputil 返回码 {0} —— 可能已是最新/不适用，见上输出" -f $LASTEXITCODE) }
    } else {
        Write-Warn2 "未找到本地 .inf（$DriverPath），走 Windows 更新可选更新（需你手动确认）"
        Write-Info "请到: 设置 → 更新和安全 → Windows 更新 → 查看可选更新 → 勾选 Realtek Bluetooth"
        Write-Info "或设备管理器 → 右键 Realtek → 更新驱动程序 → 自动搜索"
        Write-Info "（脚本无法代替你点“可选更新”的确认框）"
    }
}

if ($Reinstall) {
    $hasInf = (Test-Path $DriverPath) -and (@(Get-ChildItem $DriverPath -Filter "*.inf" -ErrorAction SilentlyContinue).Count -gt 0)
    if (-not $hasInf) {
        Write-Err "重装需要本地驱动包（-DriverPath 里没有 .inf），已中止重装。"
    } else {
        Write-Info ("卸载设备: {0}（保留驱动包）" -f $dev.FriendlyName)
        $out = & pnputil /remove-device $dev.InstanceId 2>&1 | Out-String
        Write-Info ($out.Trim() -replace "`r?`n", " | ")
        Write-Info "扫描硬件改动（重新枚举设备）..."
        & pnputil /scan-devices 2>&1 | Out-Null
        Start-Sleep -Seconds 3
        $back = Get-BluetoothAdapter
        if ($back) { Write-Ok ("设备已重新枚举: {0}（Status={1}）" -f $back.FriendlyName, $back.Status) }
        else { Write-Warn2 "重新枚举后未找到适配器，请到设备管理器查看或重启" }
    }
}

if ($Disable) {
    Write-Info ("禁用适配器: {0}" -f $dev.InstanceId)
    & Disable-PnpDevice -InstanceId $dev.InstanceId -Confirm:$false -ErrorAction Stop
    Start-Sleep -Seconds 2
    $d2 = Get-PnpDevice -InstanceId $dev.InstanceId -ErrorAction SilentlyContinue
    if ($d2 -and $d2.Status -eq 'Error') { Write-Ok "已禁用（Status=Error 属于正常禁用状态），可用 -Enable 恢复" }
    else { Write-Info ("当前 Status={0}" -f $d2.Status) }
    Write-Warn2 "禁用后蓝牙外设（蓝牙鼠标/键盘/耳机等）无法使用；WiFi/USB 不受影响。"
}

if ($Enable) {
    Write-Info ("启用适配器: {0}" -f $dev.InstanceId)
    & Enable-PnpDevice -InstanceId $dev.InstanceId -Confirm:$false -ErrorAction Stop
    Start-Sleep -Seconds 2
    $e2 = Get-PnpDevice -InstanceId $dev.InstanceId -ErrorAction SilentlyContinue
    if ($e2 -and $e2.Status -eq 'OK') { Write-Ok "已启用（Status=OK）" } else { Write-Info ("当前 Status={0}" -f $e2.Status) }
}

# 5) 结果复核
Write-Step "5/5 结果复核"
Start-Sleep -Seconds 2
$after = Get-PnpDevice -InstanceId $dev.InstanceId -ErrorAction SilentlyContinue
if ($after) {
    Write-Info ("适配器状态: {0}  Problem={1}" -f $after.Status, $after.Problem)
    $adi = Get-AdapterDriverInfo $after
    if ($adi.Count) {
        Write-Info ("驱动: {0} / {1} / {2}" -f `
            $adi['DEVPKEY_Device_DriverProvider'], $adi['DEVPKEY_Device_DriverVersion'], $adi['DEVPKEY_Device_DriverDate'])
    }
}
$afterCount = Get-BthErrorCount
Write-Info ("近 24h BTHUSB 错误数: {0}  (改动前 {1})" -f $afterCount, $bthCount)
if ($afterCount -eq 0) { Write-Ok "BTHUSB 目前无错误 —— 观察 1 小时再看" }
else { Write-Info "BTHUSB 仍有错误 —— 建议重启后再观察；若持续，试 -Reinstall 或更换适配器" }

Write-Host ""
Write-Host "=========================================================" -ForegroundColor DarkGray
if ($script:Issues.Count -gt 0) {
    Write-Host ("  完成，但有 {0} 条 ERR（见上）" -f $script:Issues.Count) -ForegroundColor Yellow
} else {
    Write-Host "  完成。" -ForegroundColor Green
}
Write-Host ("  日志: {0}" -f $script:LogFile) -ForegroundColor DarkGray
Write-Host "=========================================================" -ForegroundColor DarkGray
