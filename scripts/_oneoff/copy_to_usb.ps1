# U 盘拷贝脚本：把仓库包复制到 E 盘并核验
#
# 用法：右键「使用 PowerShell 运行」，或
#       powershell -ExecutionPolicy Bypass -File scripts\_oneoff\copy_to_usb.ps1
#
# 做完三件事：
#   1. 检查源包与 E 盘空间
#   2. 拷贝（带进度）
#   3. 核验 MD5，不一致则失败

$ErrorActionPreference = 'Stop'

$Src = 'D:\workbuddy\2026-11-13-19-31-51_20261212_141621.tar.gz'
$DriveLetter = 'E'
$Dst = "${DriveLetter}:\2026-11-13-19-31-51_20261212_141621.tar.gz"
$ExpectMd5 = 'B4A4BBEBC82EA18CCB69F13470E2147E'

function Fail($msg) {
    Write-Host ""
    Write-Host "✗ $msg" -ForegroundColor Red
    exit 1
}

Write-Host ""
Write-Host "════ U 盘拷贝 ════" -ForegroundColor Cyan
Write-Host ""

# ── 1. 检查源文件 ───────────────────────────────────────
if (-not (Test-Path $Src)) { Fail "源文件不存在: $Src" }
$srcItem = Get-Item $Src
$srcMB = [math]::Round($srcItem.Length / 1MB, 1)
Write-Host "  源文件: $Src"
Write-Host "  大小:   $srcMB MB"

# ── 2. 检查目标盘 ───────────────────────────────────────
$vol = Get-Volume -DriveLetter $DriveLetter -ErrorAction SilentlyContinue
if ($null -eq $vol) { Fail "找不到 ${DriveLetter}: 盘，U 盘是否已插入？" }

$freeMB = [math]::Round($vol.SizeRemaining / 1MB, 1)
Write-Host "  目标盘: ${DriveLetter}:  ($($vol.FileSystem), 剩余 $freeMB MB)"

if ($vol.SizeRemaining -lt $srcItem.Length * 1.05) {
    Fail "U 盘空间不足：需要约 $([math]::Round($srcItem.Length/1MB*1.05,0)) MB，剩余 $freeMB MB"
}

# ── 3. 拷贝（带进度）────────────────────────────────────
Write-Host ""
Write-Host "── 拷贝中 ──" -ForegroundColor Yellow

$total = $srcItem.Length
$read = 0
$in = $null
$out = $null
try {
    $in = [System.IO.File]::OpenRead($Src)
    $out = [System.IO.File]::Create($Dst)
    $buf = New-Object byte[] 1048576
    while (($n = $in.Read($buf, 0, $buf.Length)) -gt 0) {
        $out.Write($buf, 0, $n)
        $read += $n
        $pct = [math]::Round($read / $total * 100, 1)
        Write-Progress -Activity "拷贝到 $DriveLetter`:" `
            -Status "$pct%  $([math]::Round($read/1MB,1)) / $srcMB MB" `
            -PercentComplete $pct
    }
} finally {
    if ($null -ne $in) { $in.Close() }
    if ($null -ne $out) { $out.Close() }
    Write-Progress -Activity "拷贝到 $DriveLetter`:" -Completed
}

Write-Host "  ✓ 拷贝完成" -ForegroundColor Green
Write-Host ""

# ── 4. 核验 MD5 ─────────────────────────────────────────
Write-Host "── 核验 MD5 ──" -ForegroundColor Yellow

$actualMd5 = (Get-FileHash $Dst -Algorithm MD5).Hash
Write-Host "  期望: $ExpectMd5"
Write-Host "  实际: $actualMd5"

if ($actualMd5 -ne $ExpectMd5) {
    Write-Host ""
    Write-Host "✗ MD5 不一致，U 盘写入可能损坏" -ForegroundColor Red
    Write-Host "  处理建议：" -ForegroundColor Yellow
    Write-Host "    1. 重新执行本脚本覆盖拷贝"
    Write-Host "    2. 仍不一致则换 U 盘或换 USB 口"
    Write-Host "    3. 不要使用这个包继续后续操作"
    exit 1
}

Write-Host "  ✓ MD5 一致" -ForegroundColor Green
Write-Host ""

# ── 5. 完成 ─────────────────────────────────────────────
Write-Host "════ 完成 ════" -ForegroundColor Cyan
Write-Host ""
Write-Host "  U 盘文件: $Dst"
Write-Host "  大小:     $srcMB MB"
Write-Host ""
Write-Host "下一步：" -ForegroundColor Yellow
Write-Host "  1. 安全弹出 U 盘（不要直接拔）"
Write-Host "  2. 到目标机器插入，先核验 MD5 再解压："
Write-Host ""
Write-Host "     Get-FileHash `"E:\2026-11-13-19-31-51_20261212_141621.tar.gz`" -Algorithm MD5"
Write-Host "     # 应为 $ExpectMd5"
Write-Host ""
Write-Host "     tar -xzf `"E:\2026-11-13-19-31-51_20261212_141621.tar.gz`" -C `"C:\work`""
Write-Host ""
Write-Host "  3. 解压后验证：git rev-list --count HEAD  (应为 542)"
Write-Host ""
