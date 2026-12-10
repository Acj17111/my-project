# ============================================================================
#  watch-service-death.ps1 · 服务死亡瞬间自动取证
# ============================================================================
#
#  为什么需要这个脚本
#  ---------------------------------------------------------------------------
#  2026-12-10 服务反复消失 11+ 次，4689 实锤是「外部强制终止」
#  （退出码 0x0 / 0x1，无任何自退日志），但查不到是谁干的。
#
#  已排除的方向：
#    · 应用崩溃 —— service.err.log 0 条 stack / 0 条 OOM
#    · 内存泄漏 —— 死亡前 70.4→71.0MB、handles 恒定 260
#    · 端口冲突 —— 全日志仅 1 条 EADDRINUSE（早期）
#    · 计划任务误杀 —— 任务无 kill 分支
#    · Job 连带终止（H1）—— 用户实测 detached 子进程能存活，已否决
#
#  关键线索：近 3 小时 4688 里 **零 taskkill 进程创建**。
#  taskkill 会留下 4688，没有 → 说明终止不是 taskkill 干的。
#  剩下的可能：WMI Win32_Process.Terminate、Job Object、或驱动级终止。
#  前两者分别会在 WMI-Activity 与 4688(kill 类)留下痕迹。
#
#  所以本脚本三路并查：
#    ① 4689  进程终止（死因 + 退出码）
#    ② 4688  进程创建（谁创建了 kill 类进程 + 父进程链）
#    ③ 4104  PowerShell 脚本块（若有人用 PS 执行终止，这里能看到代码）
#
#  用法
#  ---------------------------------------------------------------------------
#   Start-Watch (阻塞，Ctrl+C 停止):
#     powershell -NoProfile -ExecutionPolicy Bypass -File .\watch-service-death.ps1
#
#   Watch with custom service entry:
#     powershell ... -File .\watch-service-death.ps1 -ServiceEntry 'server\index.js'
#
#   One-shot analysis (不等，直接分析已有的死亡记录):
#     powershell ... -File .\watch-service-death.ps1 -Analyze
#
#   Analyze a specific time window:
#     powershell ... -File .\watch-service-death.ps1 -Analyze -Hours 3
#
#  退出码
#  ---------------------------------------------------------------------------
#   0  正常结束 / 分析完成
#   2  前置检查失败（非管理员、日志不可读）
# ============================================================================

[CmdletBinding()]
param(
    [string]$ServiceEntry = 'server\index.js',
    [int]$PollSeconds = 5,
    [switch]$Analyze,
    [int]$Hours = 3,
    [string]$LogFile
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ScriptDir) { $ScriptDir = (Get-Location).Path }
if (-not $LogFile) { $LogFile = Join-Path $ScriptDir 'logs\service-death-forensics.log' }

function Write-Section { param([string]$T) Write-Host ''; Write-Host ('=' * 70); Write-Host $T; Write-Host ('=' * 70) }
function Write-Out { param([string]$T, [string]$Color = 'Gray')
    Write-Host $T -ForegroundColor $Color
    try { Add-Content -Path $LogFile -Value $T -Encoding utf8 } catch { }
}

# ---------------------------------------------------------------------------
# 前置检查
# ---------------------------------------------------------------------------
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host '[FAIL] 需要管理员权限读取 Security 日志' -ForegroundColor Red
    exit 2
}

New-Item -ItemType Directory -Path (Split-Path -Parent $LogFile) -Force | Out-Null

# ---------------------------------------------------------------------------
# 工具函数
# ---------------------------------------------------------------------------

# 从 4689 消息里提取字段（中文系统）
function Parse-4689 {
    param($Evt)
    $m = $Evt.Message
    $procName = [regex]::Match($m, '进程名称:\s*(.+)').Groups[1].Value.Trim()
    $pidHex = [regex]::Match($m, '进程 ID:\s*(0x[0-9a-fA-F]+)').Groups[1].Value.Trim()
    $statusHex = [regex]::Match($m, '退出状态:\s*(0x[0-9a-fA-F]+)').Groups[1].Value.Trim()
    $pidDec = if ($pidHex) { [Convert]::ToInt32($pidHex, 16) } else { 0 }
    [pscustomobject]@{
        Time = $Evt.TimeCreated
        ProcessName = $procName
        Pid = $pidDec
        PidHex = $pidHex
        ExitStatus = $statusHex
    }
}

# 从 4688 消息里提取字段
#
# 【2026-12-10 修正：为什么不能再用单行正则】
# 初版用 `[regex]::Match($m, '进程命令行:\s*(.+)')` 直接对整段 Message 匹配。
# 但 Windows 事件消息里的「进程命令行」会**按字符宽度折行**，例如：
#
#     进程命令行:     \\?\C:\Windows\system32\conhost.exe --headless --width 8
#     0 --height 30 --signal 0x49c --server 0x498
#
# `.+` 默认不跨行，所以只拿到第一段；更糟的是当命令行本身很简短、
# 而消息后面还有大段说明文字（「令牌提升类型表示…」）时，
# `\s*` 会跨过换行把**说明文字**吞进来，导致：
#     命令行 = "令牌提升类型"表示根据用户帐户控制策略分配给新进程的令牌类型。
# 这就是之前 PID→命令行映射全部失效的原因。
#
# 修正做法：
#   ① 先按行拆分
#   ② 找到「进程命令行:」那一行，取其冒号后内容
#   ③ 若后续行是「继续折行的命令」（首行不以中文说明起始、且不是已知字段名），拼接
#   ④ 遇到「令牌提升类型」说明段或空行即停止拼接
function Parse-4688 {
    param($Evt)
    $m = $Evt.Message
    $lines = $m -split "`r?`n"

    # 已知的「字段名」前缀，用于判断续行是否已经进入下一字段
    $fieldPrefixes = @('安全 ID', '帐户名', '帐户域', '登录 ID', '新进程 ID', '新进程名称',
                       '令牌提升类型', '强制性标签', '创建者进程 ID', '创建者进程名称', '进程命令行')
    # 说明文字起始标志（中文引号开头的那段解释）
    $isExplanation = { param($s) $s -match '^[\u201c\u201d"]' -or $s -match '^\s*$' -or $s -match '^类型\s*\d' }

    $getOneLine = {
        param([string]$key)
        foreach ($ln in $lines) {
            if ($ln -match ([regex]::Escape($key) + ':\s*(.*)$')) {
                return $Matches[1].Trim()
            }
        }
        return ''
    }

    # 命令行：需要拼接续行
    $cmdLine = ''
    $cmdIdx = -1
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -match '进程命令行:\s*(.*)$') {
            $cmdLine = $Matches[1].Trim()
            $cmdIdx = $i
            break
        }
    }
    if ($cmdIdx -ge 0) {
        for ($j = $cmdIdx + 1; $j -lt $lines.Count; $j++) {
            $next = $lines[$j]
            # 停止条件：空行 / 说明段 / 命中下一个字段名
            if (& $isExplanation $next) { break }
            $hitField = $false
            foreach ($fp in $fieldPrefixes) {
                if ($next -match ([regex]::Escape($fp) + ':')) { $hitField = $true; break }
            }
            if ($hitField) { break }
            # 续行：去掉首尾空白后直接拼接（命令行折行处通常无空格，但保险起见加一个）
            $piece = $next.Trim()
            if ($piece) {
                if ($cmdLine -and -not $cmdLine.EndsWith(' ')) { $cmdLine += ' ' }
                $cmdLine += $piece
            }
        }
    }

    [pscustomobject]@{
        Time = $Evt.TimeCreated
        CreatorAccount = (& $getOneLine '帐户名')
        NewPidHex = (& $getOneLine '新进程 ID')
        NewProcess = (& $getOneLine '新进程名称')
        CreatorPidHex = (& $getOneLine '创建者进程 ID')
        CreatorProcess = (& $getOneLine '创建者进程名称')
        CommandLine = $cmdLine
    }
}

# 判断该 4688 是否「可疑终止者」
function Test-Suspicious {
    param($Rec)
    $cmd = "$($Rec.CommandLine) $($Rec.NewProcess)"
    if ($cmd -match 'taskkill') { return 'taskkill' }
    if ($cmd -match 'Stop-Process|kill\b') { return 'Stop-Process' }
    if ($cmd -match 'Terminate') { return 'Terminate' }
    if ($cmd -match 'sc\.exe\s+stop|net\s+stop') { return 'service-stop' }
    if ($cmd -match 'wmic.*(call|delete|terminate)') { return 'wmic-terminate' }
    if ($cmd -match 'cscript|wscript') { return 'script-host' }
    if ($cmd -match 'wpr|procdump|dbgview') { return 'tracing-tool' }
    return $null
}

# ---------------------------------------------------------------------------
# 核心：对一次服务死亡做三路取证
# ---------------------------------------------------------------------------
function Invoke-Forensics {
    param([datetime]$AroundTime, [int]$TargetPid = 0, [string]$PidHex = '')

    $from = $AroundTime.AddSeconds(-30)
    $to = $AroundTime.AddSeconds(30)

    Write-Section ("取证窗口: {0:HH:mm:ss} ~ {1:HH:mm:ss}" -f $from, $to)
    Write-Out ("目标: PID={0} ({1})" -f $TargetPid, $PidHex) 'Cyan'

    # ---- ① 4689 终止记录 ----
    Write-Out ''
    Write-Out '--- ① 4689 进程终止记录 ---' 'Yellow'
    try {
        $e4689 = Get-WinEvent -FilterHashtable @{LogName='Security';Id=4689;StartTime=$from;EndTime=$to} -EA SilentlyContinue
        if ($e4689) {
            $parsed = $e4689 | ForEach-Object { Parse-4689 $_ }
            $target = if ($TargetPid -gt 0) { $parsed | Where-Object { $_.Pid -eq $TargetPid } } else { $parsed }
            if ($target) {
                foreach ($t in $target) {
                    Write-Out ("  {0:HH:mm:ss}  {1}  PID={2}  退出码={3}" -f $t.Time, $t.ProcessName, $t.Pid, $t.ExitStatus) 'Red'
                }
            } else {
                Write-Out ("  窗口内 {0} 条 4689，但无 PID={1}" -f $e4689.Count, $TargetPid) 'Yellow'
                foreach ($p in $parsed) {
                    Write-Out ("    {0:HH:mm:ss}  {1}  PID={2}  退出码={3}" -f $p.Time, $p.ProcessName, $p.Pid, $p.ExitStatus)
                }
            }
        } else {
            Write-Out '  窗口内无 4689（可能审计延迟，稍后重查）' 'Yellow'
        }
    } catch {
        Write-Out ("  读取 4689 失败: {0}" -f $_.Exception.Message) 'Red'
    }

    # ---- ② 4688 进程创建（找可疑终止者）----
    Write-Out ''
    Write-Out '--- ② 4688 进程创建（可疑终止者）---' 'Yellow'
    try {
        $e4688 = Get-WinEvent -FilterHashtable @{LogName='Security';Id=4688;StartTime=$from;EndTime=$to} -EA SilentlyContinue
        if ($e4688) {
            $hits = @()
            foreach ($e in $e4688) {
                $rec = Parse-4688 $e
                $why = Test-Suspicious $rec
                if ($why) {
                    $rec | Add-Member -NotePropertyName Suspicion -NotePropertyValue $why -Force
                    $hits += $rec
                }
            }
            if ($hits.Count -gt 0) {
                Write-Out ("  ⚠ 发现 {0} 个可疑进程创建" -f $hits.Count) 'Red'
                foreach ($h in $hits) {
                    Write-Out ("  {0:HH:mm:ss}  [{1}]" -f $h.Time, $h.Suspicion) 'Red'
                    Write-Out ("    命令: {0}" -f $h.CommandLine) 'Red'
                    Write-Out ("    创建者: {0} (PID {1})" -f $h.CreatorProcess, $h.CreatorPidHex) 'Red'
                    Write-Out ("    账户: {0}" -f $h.CreatorAccount) 'Red'
                }
            } else {
                Write-Out ("  窗口内 {0} 条 4688，无 taskkill/Stop-Process/Terminate 类" -f $e4688.Count) 'Yellow'
                Write-Out '  → 说明终止不是通过常规 kill 命令发起的' 'Yellow'
                Write-Out '  → 指向 WMI Terminate / Job Object / 驱动级' 'Yellow'
                # 列出窗口内所有进程创建，便于人工看
                Write-Out ''
                Write-Out '  窗口内全部进程创建:' 'Gray'
                foreach ($e in $e4688) {
                    $r = Parse-4688 $e
                    Write-Out ("    {0:HH:mm:ss}  {1}" -f $r.Time, (Split-Path -Leaf $r.NewProcess)) 'DarkGray'
                    Write-Out ("        父: {0}" -f (Split-Path -Leaf $r.CreatorProcess)) 'DarkGray'
                }
            }
        } else {
            Write-Out '  窗口内无 4688' 'Yellow'
        }
    } catch {
        Write-Out ("  读取 4688 失败: {0}" -f $_.Exception.Message) 'Red'
    }

    # ---- ③ WMI-Activity（WMI Terminate 会在这里留痕）----
    Write-Out ''
    Write-Out '--- ③ WMI-Activity（WMI 终止痕迹）---' 'Yellow'
    try {
        $wmi = Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-WMI-Activity/Operational';StartTime=$from;EndTime=$to} -EA SilentlyContinue
        if ($wmi) {
            $term = $wmi | Where-Object { $_.Message -match 'Terminate|DeleteInstance|Win32_Process' }
            if ($term) {
                Write-Out ("  ⚠ 发现 {0} 条 WMI 终止相关记录" -f $term.Count) 'Red'
                foreach ($t in $term) {
                    $cid = [regex]::Match($t.Message, 'ClientProcessId\s*=\s*(\d+)').Groups[1].Value
                    $user = [regex]::Match($t.Message, '用户\s*=\s*([^;]+)').Groups[1].Value.Trim()
                    $op = [regex]::Match($t.Message, '操作\s*=\s*([^;]+)').Groups[1].Value.Trim()
                    Write-Out ("  {0:HH:mm:ss}  ClientPID={1}  用户={2}" -f $t.TimeCreated, $cid, $user) 'Red'
                    Write-Out ("    操作: {0}" -f $op) 'Red'
                }
            } else {
                Write-Out ("  窗口内 {0} 条 WMI 记录，无 Terminate/DeleteInstance 相关" -f $wmi.Count) 'Yellow'
            }
        } else {
            Write-Out '  窗口内无 WMI-Activity 记录' 'Yellow'
        }
    } catch {
        Write-Out ("  读取 WMI-Activity 失败: {0}" -f $_.Exception.Message) 'Yellow'
    }

    # ---- ④ PowerShell 脚本块（若 terminating 用 PS 执行）----
    Write-Out ''
    Write-Out '--- ④ PowerShell 脚本块（4104）---' 'Yellow'
    try {
        $ps = Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-PowerShell/Operational';Id=4104;StartTime=$from;EndTime=$to} -EA SilentlyContinue
        if ($ps) {
            $kill = $ps | Where-Object { $_.Message -match 'Stop-Process|taskkill|Terminate|kill' }
            if ($kill) {
                Write-Out ("  ⚠ 发现 {0} 个含终止命令的脚本块" -f $kill.Count) 'Red'
                foreach ($k in $kill) {
                    Write-Out ("  {0:HH:mm:ss}" -f $k.TimeCreated) 'Red'
                    Write-Out ("    {0}" -f $k.Message.Substring(0, [Math]::Min(500, $k.Message.Length))) 'Red'
                }
            } else {
                Write-Out ("  窗口内 {0} 个脚本块，无终止命令" -f $ps.Count) 'Yellow'
            }
        } else {
            Write-Out '  窗口内无 4104（可能脚本块日志未开启）' 'Yellow'
        }
    } catch {
        Write-Out ("  读取 4104 失败: {0}" -f $_.Exception.Message) 'Yellow'
    }

    # ---- 结论 ----
    Write-Out ''
    Write-Out '--- 结论 ---' 'Cyan'
    Write-Out '  若 ② 无 kill 类 4688、③ 有 WMI Terminate → WMI 终止，看 ClientPID' 'Cyan'
    Write-Out '  若 ②③ 都无痕迹 → Job Object 或驱动级，需 Process Monitor 抓' 'Cyan'
    Write-Out '  若有 ② 的 taskkill → 看「创建者进程」链，那就是凶手' 'Cyan'
}

# ---------------------------------------------------------------------------
# 模式 A：一次性分析已有记录
# ---------------------------------------------------------------------------
if ($Analyze) {
    Write-Section ("一次性分析 · 最近 {0} 小时" -f $Hours)
    $from = (Get-Date).AddHours(-$Hours)

    # ---------------------------------------------------------------------
    # 【关键过滤】4689 里 node.exe 的终止记录有几百条，绝大多数是
    # `node --test` / `node --check` 之类短命进程，会把真正的服务死亡淹没。
    #
    # 实测：3 小时内有 817 条 node.exe 终止，但真正的服务只有 6 次。
    # 所以必须**用 4688 反查命令行**，只留命令行里含 `server\index.js`
    # 或 `start_service` 的那些 PID。
    #
    # 为什么不用「按进程名+时间窗」猜：服务 PID 与测试 PID 没有可区分的时间特征，
    # 只能靠命令行。而 4689 不含命令行，所以必须借 4688 建立 PID→命令行映射。
    # ---------------------------------------------------------------------
    Write-Out '正在用 4688 建立 PID→命令行映射（用于过滤测试进程）...' 'Gray'
    $pidMap = @{}
    try {
        $e4688All = Get-WinEvent -FilterHashtable @{LogName='Security';Id=4688;StartTime=$from} -EA SilentlyContinue
        foreach ($e in $e4688All) {
            $r = Parse-4688 $e
            if ($r.NewPidHex -and $r.CommandLine) {
                $dec = [Convert]::ToInt32($r.NewPidHex, 16)
                $pidMap[$dec] = $r.CommandLine
            }
        }
        Write-Out ("  映射建立完成：{0} 条" -f $pidMap.Count) 'Gray'
    } catch {
        Write-Out ("  建立映射失败: {0}" -f $_.Exception.Message) 'Yellow'
    }

    # 判断某 PID 是否「真正的服务进程」
    #
    # 【2026-12-10 实测踩到的坑】
    # 初版只匹配 'server\index.js'。但有两种情况会让它失效：
    #   ① 服务是在「命令行审计开启之前」启动的 —— 那条 4688 的 CommandLine 为空，
    #      映射里根本没有这个 PID，导致刚启动的老服务查不到。
    #   ② 服务由 start-backend-via-launcher.ps1 派生 —— node 的命令行仍是
    #      `node.exe <path>\server\index.js`，能匹配；但 launcher 本身是 powershell，
    #      若有人误把 launcher 当服务进程，会漏掉真正的 node。
    #
    # 所以这里改为「三层判定」：
    #   a) 命令行含 server\index.js 或 server/index.js → 是服务
    #   b) 命令行含 start_service → 是启动器拉起的服务
    #   c) PID 在映射里查不到（老进程，审计开启前启动）→ 无法判定，标记为 unknown
    #      由调用方决定是否纳入（默认纳入，因为宁多勿漏）
    function Get-PidKind {
        param([int]$P)
        if (-not $pidMap.ContainsKey($P)) { return 'unknown' }   # 命令行未知
        $cl = $pidMap[$P]
        if ($cl -match 'server\\index\.js' -or $cl -match 'server/index\.js') { return 'service' }
        if ($cl -match 'start_service') { return 'service' }
        if ($cl -match '--test|--check|node_modules\\.bin') { return 'test' }
        return 'other'
    }
    function Test-ServicePid {
        param([int]$P)
        $k = Get-PidKind $P
        return ($k -eq 'service' -or $k -eq 'unknown')
    }

    # 找所有 node.exe 的 4689，再按服务命令行过滤
    $e4689 = Get-WinEvent -FilterHashtable @{LogName='Security';Id=4689;StartTime=$from} -EA SilentlyContinue |
             Where-Object { $_.Message -match 'node\.exe' } |
             Sort-Object TimeCreated

    if (-not $e4689) {
        Write-Out ("最近 {0} 小时无 node.exe 终止记录" -f $Hours) 'Yellow'
        exit 0
    }

    $allParsed = $e4689 | ForEach-Object { Parse-4689 $_ }
    $serviceDeaths = @($allParsed | Where-Object { Test-ServicePid $_.Pid })

    Write-Out ''
    Write-Out ("node.exe 终止总数 : {0}" -f $allParsed.Count) 'Gray'
    Write-Out ("其中真正的服务进程: {0}" -f $serviceDeaths.Count) 'Cyan'
    Write-Out ''

    if ($serviceDeaths.Count -eq 0) {
        Write-Out '未识别出服务进程的终止记录。' 'Yellow'
        Write-Out '可能原因：① 时间窗内服务没死过  ② 4688 里没有服务启动记录（审计开启前启动的）' 'Yellow'
        Write-Out '建议：用实时监控模式（去掉 -Analyze）等下一次死亡。' 'Yellow'
        exit 0
    }

    Write-Out '=== 服务进程终止记录 ===' 'Cyan'
    Write-Out '（unknown = 该 PID 启动于命令行审计开启之前，无法确认是否为服务，宁多勿漏）' 'Gray'
    foreach ($p in $serviceDeaths) {
        $kind = Get-PidKind $p.Pid
        $cmd = if ($pidMap.ContainsKey($p.Pid)) { Split-Path -Leaf $pidMap[$p.Pid] } else { '<命令行未知>' }
        $color = if ($kind -eq 'service') { 'Red' } else { 'Yellow' }
        Write-Out ("  {0:HH:mm:ss}  PID={1,-6} 退出码={2,-10} [{3}] {4}" -f $p.Time, $p.Pid, $p.ExitStatus, $kind, $cmd) $color
    }

    Write-Out ''
    Write-Out '对每个死亡时刻做三路取证（取最近 3 次）：' 'Cyan'
    $recent = $serviceDeaths | Select-Object -Last 3
    foreach ($r in $recent) {
        Invoke-Forensics -AroundTime $r.Time -TargetPid $r.Pid -PidHex $r.PidHex
    }

    Write-Out ''
    Write-Out ("取证报告已写入: {0}" -f $LogFile) 'Green'
    exit 0
}

# ---------------------------------------------------------------------------
# 模式 B：实时监控（等下一个死亡）
# ---------------------------------------------------------------------------
Write-Section '实时监控模式'
Write-Out ("监控目标: {0}" -f $ServiceEntry)
Write-Out ("轮询间隔: {0} 秒" -f $PollSeconds)
Write-Out ("取证报告: {0}" -f $LogFile)
Write-Out ''
Write-Out 'Ctrl+C 停止。等待服务死亡...' 'Cyan'

# 记录监控开始前已有的 4689 最大时间戳，避免重复处理历史
$baseline = (Get-Date)
$watchedPids = @{}
$handled = @{}

# 初始化：把当前存活的 node 进程登记（含其创建时间）
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -EA SilentlyContinue | ForEach-Object {
    $watchedPids[[int]$_.ProcessId] = $_.CreationDate
}
Write-Out ("初始登记 {0} 个 node 进程: {1}" -f $watchedPids.Count, ($watchedPids.Keys -join ', ')) 'Gray'

while ($true) {
    try {
        # 1. 检查已登记的 PID 是否还活着
        $aliveNow = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -EA SilentlyContinue | ForEach-Object { [int]$_.ProcessId })

        foreach ($procId in @($watchedPids.Keys)) {
            if ($aliveNow -notcontains $procId -and -not $handled.ContainsKey($procId)) {
                $deathTime = Get-Date
                $handled[$procId] = $deathTime
                Write-Out ''
                Write-Out ('!' * 70) 'Red'
                Write-Out ("检测到死亡: PID {0}（{1:HH:mm:ss}）" -f $procId, $deathTime) 'Red'
                Write-Out ('!' * 70) 'Red'

                # 等 3 秒让审计日志落盘
                Start-Sleep -Seconds 3
                Invoke-Forensics -AroundTime $deathTime -TargetPid $procId -PidHex ('0x{0:x}' -f $procId)
                Write-Out ''
                Write-Out '继续监控...' 'Cyan'
            }
        }

        # 2. 登记新出现的 node 进程
        foreach ($p in (Get-CimInstance Win32_Process -Filter "Name='node.exe'" -EA SilentlyContinue)) {
            $npid = [int]$p.ProcessId
            if (-not $watchedPids.ContainsKey($npid)) {
                $watchedPids[$npid] = $p.CreationDate
                Write-Out ("新进程: PID {0}  启动于 {1}" -f $npid, $p.CreationDate) 'Green'
            }
        }

        # 3. 清理已处理且不再存在的
        foreach ($k in @($handled.Keys)) {
            if ($aliveNow -notcontains $k) { $watchedPids.Remove($k) }
        }

        Start-Sleep -Seconds $PollSeconds
    } catch {
        Write-Out ("[监控循环异常] {0}" -f $_.Exception.Message) 'Red'
        Start-Sleep -Seconds 10
    }
}
