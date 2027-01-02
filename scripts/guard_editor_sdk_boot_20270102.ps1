#Requires -Version 5.1
<#
.SYNOPSIS
    注册「editor_sdk 空转看门狗」开机自启计划任务（EditorSdkGuard · SYSTEM 开机触发）

.DESCRIPTION
    让 scripts\guard_editor_sdk.ps1 在**开机后自动常驻**（不需要登录）：
    每 60s 采样 editor_sdk.exe 的线程 CPU，检测「空转线程」→ 命中就 Stop-Process，
    由 WorkBuddy daemon 自动拉起新 PID（新 PID 就绪后再跑探针确认 tools/list+get_pool_status 都 200）。

    为什么需要：editor_sdk 卡死的典型形态是「进程活着、某线程 100% 空转、tools/call 全超时」
    （2027-01-02 实测 TID 5488 106.2% → 导致 md2docx convert_doc 全部失败）。

    做法：注册一个 SYSTEM 计划任务（AtStartup + 延迟 60s），动作 =
      powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\guard_editor_sdk.ps1
          -Loop -Restart -Probe -IntervalSec 60
    工作目录 = 项目根；日志 = logs\editor-sdk-guard.jsonl / logs\editor-sdk-guard.out.log。

    计划任务环境注意（2026-12-25 已内置）：SYSTEM 下没有 EDITOR_SDK_TOKEN，
    guard 会从 logs\engine-mcp.json（由 -SeedToken / 带 token 会话运行时落盘）读 token；
    端口从 ~\.workbuddy\tencent-docs-engine.port / .editor-sdk-recent-port.json 读。
    所以注册后请在本会话带 token 的状态下跑一次 `-SeedToken`。

.PARAMETER TaskName
    计划任务名，默认 EditorSdkGuard。

.PARAMETER DelaySeconds
    开机后延迟多少秒启动（默认 60，等 WorkBuddy daemon 把 editor_sdk 拉起）。

.PARAMETER IntervalSec
    guard 轮询间隔秒（默认 60）。

.PARAMETER Unregister
    删除已注册的任务（不动正在跑的 guard 循环进程）。

.PARAMETER Show
    只看当前任务状态（不注册）。

.PARAMETER Force
    覆盖注册（同名任务先删再建）。

副作用声明：
    ⚠️ 会变更系统计划任务：Register-ScheduledTask -Force 注册 SYSTEM 级计划任务
       「EditorSdkGuard」（开机触发 + 延迟 60s，以 SYSTEM 运行 editor_sdk 看门狗 -Loop -Restart -Probe）。
       覆盖同名任务；-Show 只看、-Unregister 删除。
    目标范围：本机 Windows 任务计划程序（任务名 EditorSdkGuard）；不写 docs/、data/，不碰其他计划任务。
    还原：powershell -ExecutionPolicy Bypass -File .\scripts\guard_editor_sdk_boot_20270102.ps1 -Unregister
       或 schtasks /Delete /TN "EditorSdkGuard" /F
#>
param(
    [string]$TaskName = "EditorSdkGuard",
    [int]$DelaySeconds = 60,
    [int]$IntervalSec = 60,
    [switch]$Unregister,
    [switch]$Show,
    [switch]$Force
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$script = Join-Path $root "scripts\guard_editor_sdk.ps1"

# ---------- -Show：只看状态 ----------
if ($Show) {
    $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $t) { Write-Host "任务 [$TaskName] 不存在" -ForegroundColor Yellow; exit 1 }
    $t | Format-List TaskName, State, Description
    $t.Actions | Format-List Execute, Arguments, WorkingDirectory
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
Write-Host "脚本  : $script"
Write-Host "动作  : powershell -NoProfile -ExecutionPolicy Bypass -File `"$script`" -Loop -Restart -Probe -IntervalSec $IntervalSec"

# ---------- 注册计划任务（SYSTEM · 开机触发） ----------
$argLine = '-NoProfile -ExecutionPolicy Bypass -File "' + $script + '" -Loop -Restart -Probe -IntervalSec ' + $IntervalSec
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $argLine -WorkingDirectory $root

$trigger = New-ScheduledTaskTrigger -AtStartup
$trigger.Delay = "PT${DelaySeconds}S"

$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)

if ($Force) {
    $old = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($old) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false }
}

try {
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force -Description "editor_sdk 空转看门狗（SYSTEM 开机触发）：每 ${IntervalSec}s 采样线程 CPU，命中空转即 Stop-Process 由 daemon 拉起新 PID。注册脚本 scripts\guard_editor_sdk_boot_20270102.ps1；删除用 -Unregister。" | Out-Null
    Write-Host "[OK] 已注册计划任务: $TaskName" -ForegroundColor Green
    Write-Host "  触发: 开机后延迟 ${DelaySeconds}s（SYSTEM，无需登录）" -ForegroundColor Gray
    Write-Host "  动作: powershell.exe $argLine" -ForegroundColor Gray
    Write-Host "  查看: .\scripts\guard_editor_sdk_boot_20270102.ps1 -Show" -ForegroundColor Gray
    Write-Host "  删除: .\scripts\guard_editor_sdk_boot_20270102.ps1 -Unregister" -ForegroundColor Gray
    Write-Host "  提示: 计划任务环境没有 EDITOR_SDK_TOKEN → 先在本会话跑一次 guards/guard_editor_sdk.ps1 -SeedToken 落盘 logs\engine-mcp.json" -ForegroundColor Yellow
} catch {
    Write-Host "[ERR] 注册失败: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
