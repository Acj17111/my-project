#Requires -Version 5.1
<#
============================================================================
 start-backend-via-launcher.ps1 · 开机自启用：把启动任务接到新启动器上
============================================================================

 用途
 ---------------------------------------------------------------------------
 计划任务 Backend-HTTP-Autostart-Ensure 的专用包装脚本。它的存在只为一件事：
 让「开机自启」与「手工启动」走同一套启动器（scripts/start_service.mjs），
 从而共用同一个 PID 文件与同一组日志。

 之前的机制是 start-backend-service.ps1：自己用 cmd + WMI 拉 node，
 写 logs\backend-service.pid 与 logs\backend-service.log。两套 PID 文件
 互不相认，stop_service.mjs 管不到开机自启的那个实例。

 本脚本**不自己起 node**，全部交给 start_service.mjs。它只做三件事：
   ① 打健康检查，已健康就跳过（与旧 ps1 同款保护，避免顶掉运行中的实例）
   ② 不健康就把 node scripts/start_service.mjs 拉起来，等它就绪
   ③ 把结果翻译成 RESULT=PASS / RESULT=FAIL 标记，供任务日志 grep

 绝对不做的事
 ---------------------------------------------------------------------------
 · 不调用 taskkill / Stop-Process —— 杀进程不是它的职责
 · 不自己 spawn node —— detached 逻辑统一由 start_service.mjs 负责
 · 不写任何 PID 文件 —— 由 start_service.mjs 写 logs\service.pid
 · 不查 PATH 找 node —— -NodeExe 由计划任务显式烘焙进来

 为什么不能用 npm run serve
 ---------------------------------------------------------------------------
 npm 在本项目是 shell 脚本（不是 .cmd/.exe），SYSTEM 账户下的 PATH 不含
 用户级 node 目录，Get-Command npm 会失败。所以任务动作必须直接调
 node.exe + start_service.mjs，绕开 npm 这一层。

 退出码契约
 ---------------------------------------------------------------------------
   0  已健康（跳过）或成功启动
   1  启动失败（启动器返回非 0，或超时后仍不健康）
   2  前置条件不满足（脚本/入口/node 不存在）

 用法
 ---------------------------------------------------------------------------
   powershell -NoProfile -ExecutionPolicy Bypass -File .\start-backend-via-launcher.ps1 `
       -NodeExe 'C:\path\to\node.exe'

   powershell ... -File .\start-backend-via-launcher.ps1 -VerifyOnly   # 只查不启动

   powershell ... -File .\start-backend-via-launcher.ps1 `
       -NodeExe '...' -Port 4174 -TimeoutSeconds 90
============================================================================
#>
[CmdletBinding()]
param(
    [int]$Port = 4174,
    [string]$NodeExe,
    [string]$ProjectDir,
    [int]$TimeoutSeconds = 90,
    [switch]$VerifyOnly
)

$ErrorActionPreference = 'Stop'

# $PSScriptRoot is not populated while param() defaults are evaluated in
# Windows PowerShell 5.1 —— 这一点在 start-backend-service.ps1 与
# register-pg-autostart-task.ps1 里都踩过，这里沿用同样的处理。
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = (Get-Location).Path }
if (-not $ProjectDir) { $ProjectDir = $ScriptDir }

$Launcher   = Join-Path $ProjectDir 'scripts\start_service.mjs'
$Entry      = Join-Path $ProjectDir 'server\index.js'
$HealthUrl  = "http://127.0.0.1:$Port/api/health"

function Write-Step {
    param([string]$Text)
    # 前缀与旧 ps1 保持一致，便于沿用既有的日志 grep 习惯
    Write-Host ('[BACKEND] ' + $Text)
}

function Write-Fail {
    param([string]$Text)
    Write-Host ('[BACKEND] ' + $Text)
    Write-Host 'RESULT=FAIL'
}

function Get-Health {
    try {
        $r = Invoke-RestMethod -Uri $HealthUrl -TimeoutSec 5 -ErrorAction Stop
        if ($r.ok -eq $true) { return $r }
        return $null
    }
    catch {
        return $null
    }
}

# ----------------------------------------------------------------------
# 前置检查：三件必需的东西都得在
# ----------------------------------------------------------------------
Write-Step ('launcher  : ' + $Launcher)
Write-Step ('entry     : ' + $Entry)
Write-Step ('port      : ' + $Port)
Write-Step ('workdir   : ' + $ProjectDir)

if (-not (Test-Path $Launcher)) {
    Write-Fail ('launcher not found: ' + $Launcher)
    exit 2
}
if (-not (Test-Path $Entry)) {
    Write-Fail ('entry not found: ' + $Entry)
    exit 2
}

# node 路径：任务会显式传 -NodeExe 烘焙好的绝对路径。
# 只在交互式调试时兜底查一次 PATH —— 但 SYSTEM 下查不到是正常的，不算错误。
if (-not $NodeExe) {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { $NodeExe = $cmd.Source }
}
if (-not $NodeExe -or -not (Test-Path $NodeExe)) {
    Write-Fail ('node.exe not found. Pass -NodeExe explicitly: ' + $NodeExe)
    exit 2
}
Write-Step ('node      : ' + $NodeExe)

# ----------------------------------------------------------------------
# ① 已健康则跳过
#     与 start-backend-service.ps1:203-208 同款保护。
#     任务 MultipleInstances=IgnoreNew 只防并发触发，不防「手工已启动的实例」，
#     所以这层判断必须保留，否则会起第二个实例抢 4174。
# ----------------------------------------------------------------------
$health = Get-Health
if ($health) {
    Write-Step ('already UP, nothing to do. status=' + $health.data.status)
    Write-Step ('  groups=' + $health.data.groups + ' archives=' + $health.data.archives + ' port=' + $Port)
    Write-Host 'RESULT=PASS (backend already running)'
    exit 0
}
Write-Step 'health check failed -> handing over to start_service.mjs'

if ($VerifyOnly) {
    Write-Step 'VerifyOnly: preflight passed, not starting'
    Write-Host 'RESULT=PASS (verify only)'
    exit 0
}

# ----------------------------------------------------------------------
# ② 交给启动器
#     用 -Command 而非 -File：与注册脚本里注释的原因是同一个 ——
#     -File 时宿主解释器退出可能带走子进程。这里虽然 start_service.mjs
#     自己会 detached，但调用层保持一致更稳。
#     stdout/stderr 由任务参数统一重定向到 backend-autostart-task.log，
#     服务自身的输出另有 service.out.log / service.err.log，互不干扰。
# ----------------------------------------------------------------------
$argList = @(
    ('"' + $Launcher + '"'),
    '--port', $Port,
    '--timeout', ($TimeoutSeconds * 1000)
)
Write-Step ('running: node ' + ($argList -join ' '))

$startedAt = Get-Date
& $NodeExe @argList
$exitCode = $LASTEXITCODE
$elapsed  = [math]::Round(((Get-Date) - $startedAt).TotalSeconds, 1)

Write-Step ('launcher exited with code ' + $exitCode + ' in ' + $elapsed + 's')

# ----------------------------------------------------------------------
# ③ 翻译结果
#     启动器退出码：0=成功 / 1=启动失败 / 2=拒绝启动 / 3=环境自检不通过
#     对任务而言，只有 0 算 PASS，其余都是 FAIL（但要在日志里区分原因，
#     否则事后只能看到一个 FAIL，不知道是端口被占还是配置坏了）。
# ----------------------------------------------------------------------
switch ($exitCode) {
    0 {
        $h = Get-Health
        if ($h) {
            Write-Step ('started and healthy. groups=' + $h.data.groups + ' archives=' + $h.data.archives)
            Write-Host 'RESULT=PASS (backend started via launcher)'
            exit 0
        }
        # 启动器说成功但健康检查不过 —— 极少见，通常是刚起来还没稳，或端口被别的东西接管
        Write-Fail 'launcher reported success but health check still failing'
        exit 1
    }
    3 {
        Write-Fail 'launcher exit 3 = environment preflight failed (config/deps). See service.err.log'
        exit 1
    }
    2 {
        Write-Fail 'launcher exit 2 = refused to start (already running / port busy / bad args). See service.out.log'
        exit 1
    }
    default {
        Write-Fail ('launcher exit ' + $exitCode + ' = startup failed. See logs\service.err.log')
        exit 1
    }
}
