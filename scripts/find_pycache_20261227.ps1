# find_pycache_20261227.ps1 · 一键排查 .pyc / __pycache__ 残留
#
# 用途（2026-12-27 新增）：
#   .pyc / __pycache__ 是 Python 字节码缓存，可随时删除、删了会自动重建，
#   清理项目、打包、换机器前用它一键扫一遍，看看有没有残留。
#
# 【2026-12-27 改】默认「发现即自动删」；只想看看不想删 → 加 -DryRun。
#
# 用法：
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/find_pycache_20261227.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/find_pycache_20261227.ps1 -DryRun        # 只报告、不删
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/find_pycache_20261227.ps1 -Roots "D:\cache","D:\workbuddy"
#
# 参数：
#   -Roots    要扫的根目录（默认：仓库根 D:\workbuddy\2026-11-13-19-31-51 + D:\cache）；
#             传 "." 表示当前目录。
#   -MaxDepth 最大递归深度（默认 8）。
#   -DryRun   只列不删（等价旧版无 -Delete 的行为）。
#   -Delete   保留兼容：显式写 -Delete 也是删（与默认一致）。
#   -Quiet    只输出汇总行。
#
# 退出码：0 = 没发现残留；1 = 发现残留且未删（-DryRun）；2 = 有残留且已删除；3 = 环境问题。
#
# 副作用声明：
#   ⚠️ 默认即删除（有实质性写副作用）：不加 -DryRun 时会对发现的 .pyc / __pycache__
#      执行 Remove-Item -Recurse -Force；-DryRun 只列表不删。
#   目标范围：-Roots 指定根目录下的 .pyc 文件与 __pycache__ 目录（默认仓库根
#      D:\workbuddy\2026-11-13-19-31-51 + D:\cache）；不碰源码/文档。
#   还原：无需还原 —— .pyc/__pycache__ 是 Python 字节码缓存，删了下次导入会自动重建；
#      未删时可先行备份目标目录（或先用 -DryRun 预览）。

[CmdletBinding()]
param(
    [string[]]$Roots = @(),
    [int]$MaxDepth = 8,
    [switch]$DryRun,
    [switch]$Delete,
    [switch]$Quiet
)

$ErrorActionPreference = 'SilentlyContinue'

if (-not $Roots -or $Roots.Count -eq 0) {
    $repo = Split-Path -Parent $PSScriptRoot
    $Roots = @($repo, 'D:\cache')
} else {
    $Roots = @($Roots | ForEach-Object { if ($_ -eq '.') { (Get-Location).Path } else { $_ } })
}

$skip = '\\(\.git|node_modules)\\'

$pycFiles = New-Object System.Collections.Generic.List[string]
$pycacheDirs = New-Object System.Collections.Generic.List[string]
$scanned = 0
$missingRoots = 0

foreach ($r in $Roots) {
    if (-not (Test-Path -LiteralPath $r)) { $missingRoots++; continue }
    $scanned++
    if (-not $Quiet) { Write-Output "[scan] $r" }
    $fs = Get-ChildItem -LiteralPath $r -Recurse -File -ErrorAction SilentlyContinue -Depth $MaxDepth |
          Where-Object { $_.Name -match '\.py[co]$' -and ($_.FullName -notmatch $skip) }
    foreach ($f in $fs) { $pycFiles.Add($f.FullName) }
    $ds = Get-ChildItem -LiteralPath $r -Recurse -Directory -ErrorAction SilentlyContinue -Depth $MaxDepth |
          Where-Object { $_.Name -eq '__pycache__' -and ($_.FullName -notmatch $skip) }
    foreach ($d in $ds) { $pycacheDirs.Add($d.FullName) }
    $od = Get-ChildItem -LiteralPath $r -Recurse -Directory -ErrorAction SilentlyContinue -Depth $MaxDepth |
          Where-Object { $_.Name -match 'pycache' -and $_.Name -ne '__pycache__' -and ($_.FullName -notmatch $skip) }
    foreach ($d in $od) { $pycacheDirs.Add($d.FullName) }
}

$pycacheDirs = @($pycacheDirs | Select-Object -Unique)
$pycFiles    = @($pycFiles)

if ($scanned -eq 0) {
    Write-Output '[find_pycache] 没有可扫描的根目录（检查 -Roots）'
    exit 3
}
if ($missingRoots -gt 0 -and -not $Quiet) {
    Write-Output "[find_pycache] 跳过 $missingRoots 个不存在的根目录"
}

$total = $pycFiles.Count + $pycacheDirs.Count
if ($total -eq 0) {
    Write-Output "[find_pycache] 未发现 .pyc / __pycache__ 残留（扫描 $scanned 个根目录）"
    exit 0
}

if (-not $Quiet) {
    Write-Output ''
    Write-Output "[find_pycache] 发现 $($pycFiles.Count) 个字节码文件、$($pycacheDirs.Count) 个 pycache 目录："
    $i = 0
    foreach ($f in $pycFiles)    { $i++; Write-Output ("  {0,4}. {1}" -f $i, $f) }
    $j = 0
    foreach ($d in $pycacheDirs) { $j++; Write-Output ("  [目录 {0}] {1}" -f $j, $d) }
}

# 默认即删除；只有 -DryRun 才只报告（-Delete 保留兼容，等价默认）
if ($DryRun -and -not $Delete) {
    Write-Output ''
    Write-Output '[find_pycache] -DryRun：只报告未删除。去掉 -DryRun 即自动删除（可安全删除，Python 会按需重建）。'
    exit 1
}

$delFiles = 0; $delDirs = 0; $left = 0
foreach ($f in $pycFiles) {
    Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path -LiteralPath $f)) { $delFiles++ } else { $left++ }
}
foreach ($d in $pycacheDirs) {
    Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path -LiteralPath $d)) { $delDirs++ } else { $left++ }
}

$dirsAfter  = @($pycacheDirs | Where-Object { Test-Path -LiteralPath $_ })
$filesAfter = @($pycFiles    | Where-Object { Test-Path -LiteralPath $_ })
$remaining  = $dirsAfter.Count + $filesAfter.Count

Write-Output "[find_pycache] 已删除：$delFiles 个 .pyc、$delDirs 个 pycache 目录（剩余 $remaining 个）"
if ($remaining -gt 0) {
    if (-not $Quiet) {
        foreach ($x in $filesAfter) { Write-Output "  残留文件: $x" }
        foreach ($x in $dirsAfter)  { Write-Output "  残留目录: $x" }
    }
    Write-Output '[find_pycache] 部分内容未能删除（可能被占用），请关闭占用进程后重试。'
    exit 3
}
exit 2
