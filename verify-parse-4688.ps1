# 验证 Parse-4688 修正是否生效
#
# 【2026-12-10 修订：为什么改了断言】
# 初版断言是「命令行不得以引号开头」（-match '^[\u201c\u201d"]'），
# 结果把两条 bash.exe 判成 FAIL。但导出的真实命令行是：
#     "C:\Users\...\PortableGit\bin\bash.exe" -c "..."
# 这是**合法**的带引号可执行路径，不是说明文字 —— 是断言写错了，不是解析错了。
#
# 正确的判定标准只有一条：命令行里**不得出现 4688 消息尾部那段说明文字**，
# 具体标志串为「令牌提升类型」「根据用户帐户控制策略」。
# 另外要求命令行非空、且看起来像路径/命令（含 .exe 或 / 或 .js 等）。
#
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File .\verify-parse-4688.ps1
$ErrorActionPreference = 'Continue'

$src = Get-Content 'D:\workbuddy\2026-11-13-19-31-51\watch-service-death.ps1' -Raw -Encoding UTF8
$start = $src.IndexOf('function Parse-4688')
$end = $src.IndexOf('# 判断该 4688 是否「可疑终止者」')
if ($start -lt 0 -or $end -lt 0) { Write-Host '[FAIL] 找不到 Parse-4688 函数'; exit 2 }
Invoke-Expression $src.Substring($start, $end - $start)

Write-Host '=== 取真实 4688 事件测试解析（近 60 分钟，最多 30 条）===' -ForegroundColor Cyan
$from = (Get-Date).AddMinutes(-60).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.000Z')
$q = "*[System[(EventID=4688) and TimeCreated[@SystemTime>='" + $from + "']]]"
$events = Get-WinEvent -LogName Security -FilterXPath $q -MaxEvents 30 -EA SilentlyContinue
if (-not $events) { Write-Host '近60分钟无 4688' -ForegroundColor Yellow; exit 0 }

$ok = 0; $bad = 0
foreach ($e in $events) {
    $r = Parse-4688 $e
    $cl = [string]$r.CommandLine
    $leaf = Split-Path -Leaf $r.NewProcess

    # 打印截断到 110 字符，避免超长命令行刷屏
    $show = if ($cl.Length -gt 110) { $cl.Substring(0, 110) + '…' } else { $cl }
    Write-Host ''
    Write-Host ("--- {0:HH:mm:ss} {1} ---" -f $r.Time, $leaf)
    Write-Host ("  命令行   : {0}" -f $show)

    $fail = $false; $why = ''
    if ($cl -match '令牌提升类型' -or $cl -match '根据用户帐户控制策略') {
        $fail = $true; $why = '命令行混入了说明文字'
    } elseif ([string]::IsNullOrWhiteSpace($cl)) {
        $fail = $true; $why = '命令行为空'
    } elseif ($cl -notmatch '\.(exe|com|js|cmd|bat|ps1)' -and $cl -notmatch '[/\\]') {
        $fail = $true; $why = '命令行不像真实命令'
    }

    if ($fail) {
        Write-Host ("  [FAIL] {0}" -f $why) -ForegroundColor Red
        Write-Host ("         实际长度={0}" -f $cl.Length) -ForegroundColor Red
        $bad++
    } else {
        Write-Host '  [OK] 命令行解析正常' -ForegroundColor Green
        $ok++
    }
}

Write-Host ''
Write-Host ('=== 结果: OK={0} FAIL={1} ===' -f $ok, $bad) -ForegroundColor $(if ($bad -eq 0) { 'Green' } else { 'Red' })
if ($bad -gt 0) { exit 1 }
exit 0
