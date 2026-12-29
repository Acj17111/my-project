# env-dup-guard.ps1
#
# 诊断 PowerShell 进程内「大小写重复的环境变量键」并提供去重方法。
#
# 背景（2026-12-04 实测结论）：
#   WorkBuddy 启动 PowerShell 子进程时会同时注入 HTTP_PROXY/http_proxy、
#   HTTPS_PROXY/https_proxy 两组同名不同大小写的变量，值相同、端口随会话变化。
#   Windows 环境块允许这种重复，但 PowerShell 和 .NET 的部分 API 不接受，导致：
#     - Get-ChildItem Env:      抛出「已添加了具有相同键的项」
#     - Start-Process 复制环境块时崩溃，子进程无法启动
#
# 已确认：
#   - 注册表 HKCU\Environment 与 HKLM 系统级 Environment 下没有任何 proxy 项，
#     说明不是持久化配置，改注册表无效。
#   - Python 与 Bash 侧没有重复（os.environ 244 键无冲突）。
#   - 仅 PowerShell 子进程内出现，共 2 组。
#   - 重复由 WorkBuddy-app.exe 经 sandbox-cli.exe 注入，重启客户端才会消失。
#
# 用法：
#   powershell -NoProfile -ExecutionPolicy Bypass -File env-dup-guard.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File env-dup-guard.ps1 -ExportPath out.env
#
# 在自己脚本里启动子进程前去重：
#   $psi.EnvironmentVariables.Clear()
#   foreach ($kv in (Get-CleanEnv)) { $psi.EnvironmentVariables[$kv.Key] = $kv.Value }
#
# 副作用声明（只读；仅 -ExportPath 时会写一个文件）：
#   - 默认只读：读当前进程环境变量并打印，不改注册表、不改环境变量、不启停任何进程。
#   - ⚠️ 传 -ExportPath 时会把「去重后的完整环境变量」写到该文件（Set-Content -Encoding UTF8）；
#     内容可能含 API Key / Token 等凭据 —— 仅供本机临时排查，用完立即删除，切勿提交或外发。
#   目标范围：本机当前 PowerShell 进程环境变量（HTTP_PROXY/HTTPS_PROXY 大小写重复键）；
#     只写 -ExportPath 指定的那个文件；不写 docs/、data/、日志。
#   还原：无需还原（只读）；若用过 -ExportPath，手动删除该导出文件即可。

[CmdletBinding()]
param(
    [string]$ExportPath
)

function Get-CleanEnv {
    # 返回去重后的环境哈希表，键统一大写，保留首次出现的值。
    # 不使用 Get-ChildItem Env:，因为它会抛异常。
    $src = [System.Environment]::GetEnvironmentVariables('Process')
    $clean = @{}
    foreach ($k in @($src.Keys)) {
        $up = ([string]$k).ToUpperInvariant()
        if (-not $clean.ContainsKey($up)) {
            $clean[$up] = [string]$src[$k]
        }
    }
    return $clean
}

function Get-DuplicateKeys {
    $src = [System.Environment]::GetEnvironmentVariables('Process')
    $groups = @{}
    foreach ($k in @($src.Keys)) {
        $low = ([string]$k).ToLowerInvariant()
        if (-not $groups.ContainsKey($low)) {
            $groups[$low] = New-Object System.Collections.ArrayList
        }
        [void]$groups[$low].Add([string]$k)
    }
    $result = @()
    foreach ($key in $groups.Keys) {
        if ($groups[$key].Count -gt 1) {
            $result += [PSCustomObject]@{ Key = $key; Names = $groups[$key] }
        }
    }
    return $result
}

$src = [System.Environment]::GetEnvironmentVariables('Process')
$total = @($src.Keys).Count
$dupes = @(Get-DuplicateKeys)

Write-Host ("环境变量总数: " + $total) -ForegroundColor Cyan

if ($dupes.Count -eq 0) {
    Write-Host "未发现大小写重复键" -ForegroundColor Green
    exit 0
}

Write-Host ("发现 " + $dupes.Count + " 组大小写重复键:") -ForegroundColor Yellow

foreach ($d in $dupes) {
    Write-Host ("  [" + $d.Key.ToUpper() + "]") -ForegroundColor Yellow
    $vals = @()
    foreach ($name in $d.Names) {
        $v = [string]$src[$name]
        $vals += $v
        $masked = $v
        if ($name -match '(?i)key|token|secret') { $masked = '****' }
        Write-Host ("    " + $name.PadRight(16) + " = " + $masked)
    }
    $unique = $vals | Sort-Object -Unique
    $sameText = '是'
    if (@($unique).Count -ne 1) { $sameText = '否，需人工确认保留哪个' }
    Write-Host ("    值是否一致: " + $sameText)
}

Write-Host ""
Write-Host "影响:" -ForegroundColor Yellow
Write-Host "  - Get-ChildItem Env: 抛「已添加了具有相同键的项」"
Write-Host "  - Start-Process 复制环境块时可能崩溃，子进程无法启动"
Write-Host "  - 注册表无 proxy 项，属运行时注入，改注册表无效"
Write-Host ""
Write-Host "规避:" -ForegroundColor Green
Write-Host "  - 读取环境改用 [System.Environment]::GetEnvironmentVariables('Process')"
Write-Host "  - 启动子进程前用 Get-CleanEnv 去重"
Write-Host "  - 彻底消除需重启 WorkBuddy 客户端"

if ($ExportPath) {
    Write-Host ""
    Write-Host "警告: 导出文件包含完整环境变量（可能含 API Key、Token 等凭据），" -ForegroundColor Red
    Write-Host "      仅供本机临时排查使用，用完后必须立即删除，切勿提交或外发。" -ForegroundColor Red
    $clean = Get-CleanEnv
    $lines = @()
    foreach ($kv in ($clean.GetEnumerator() | Sort-Object Name)) {
        $lines += ($kv.Key + '=' + $kv.Value)
    }
    $lines | Set-Content -Path $ExportPath -Encoding UTF8
    Write-Host ("已导出去重环境: " + $ExportPath) -ForegroundColor Green
}

exit 1
