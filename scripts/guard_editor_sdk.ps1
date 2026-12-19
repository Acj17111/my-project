# guard_editor_sdk.ps1 · editor_sdk 空转看门狗：检测到「空转线程」后自动重启 editor_sdk
#
# ============================================================================
# 一、为什么需要它（2026-12-19 实测）
# ============================================================================
# editor_sdk 卡死的经典形态不是「进程挂了」，而是：
#   · editor_sdk.exe（PID 固定，如 19272）里 **某一个线程 100% 空转**（实测 TID 24088，
#     ThreadState=Running、CPU 秒数≈存活秒数、日志里 0 行 —— 从不写日志）
#   · HTTP 层活着：tools/list 200 / initialize 200 / 未知工具 -32602 都秒回
#   · 但**所有已知工具的 tools/call 全卡**（get_pool_status / doc_get_version /
#     doc_get_outline 3 秒内 0 字节返回），因为工具处理路径的锁被空转线程占死
#   · 重试/退避/换工具都救不了；唯一解是重启进程
# 本脚本每分钟做一次「空转检测」，命中即重启 editor_sdk，使其自愈。
#
# ============================================================================
# 二、检测判据（实现口径，2026-12-19 以代码为准对齐）
# ============================================================================
#   ① 某个线程在采样窗口（-SampleMs，默认 1000ms）内 CPU 增量占比 ≥ 80%
#      （ratio = delta ÷ 采样秒数 × 100；100% = 整窗占满一核）
#      —— 代码只按 ratio 过滤；ThreadState 仅记录在命中的线程对象里，不作过滤条件。
#         （实测空转线程必为 Running；Wait 的线程不会持续吃满 CPU。见实测 24088/2424）
#   ② 该进程是 editor_sdk.exe（按名字找，不写死 PID；多个时取第一个）
#
#   可选复核（-Probe，默认关）：追加调用 check_editor_sdk.mjs --json 记录探针结果到
#      控制台输出（healthy 行同时写入 jsonl 的 probe 字段）。
#      ⚠️ 它不参与判定：busy 为空时仍判 healthy 返回 0，探针失败不会触发重启。
#      （若需要「探针超时也判卡死」的兜底，当前实现没有；watch_md2docx 的探针才是那条路）
#
#   ⚠️ 单线程空转可能是正常的短时计算（如文档转换/排版），所以还有冷却与上限：
#      · 同一个 PID 在 -CooldownMin（默认 10 分钟）内只重启一次
#      · 重启后必须观察到「新 PID 出现」才算成功（不过度确认忙线程是否消失）
#      · DryRun = 不加 -Restart 的默认行为（脚本没有 -DryRun 参数；只打印判定不杀进程）
#      · -MaxRestarts 只在同一次运行实例内生效（state.runId 必须等于本次 runId）
#
# ============================================================================
# 三、重启方式（重要：只杀 editor_sdk，不杀 WorkBuddy 主进程）
# ============================================================================
#   WorkBuddy 的 daemon（TencentDocsEngine）守护 editor_sdk：
#      spawn 记录见 ~/.workbuddy/logs/daemon.old.log 的「spawning editor_sdk ... port=39150」
#      → 杀掉 editor_sdk.exe 后 daemon 会自动重新拉起（实测重启主进程后 20:57:13 自动拉起）
#   所以本脚本 **只停止 editor_sdk.exe**，由 daemon 自动重启（最轻量、不丢会话）。
#   若杀后 --WaitSec 秒内没有新 PID 出现 → 记录「daemon 未拉起」，并**不会**去杀主进程
#   （杀主进程会丢当前会话，需要人工批准；脚本只告警并退出）。
#
# ============================================================================
# 四、副作用与还原（⚠️ 会重启编辑器进程，属有副作用）
# ============================================================================
#   ⚠️ 会变更运行中的 editor_sdk 进程：Stop-Process 后会由 WorkBuddy daemon 自动拉起新进程。
#      正在编辑的文档（打开的文档池 / 未保存改动）会丢失 —— 仅对「已空转卡死、任何工具都调不动」
#      的进程做此操作；卡死期间它本来也无法保存。
#   目标范围：本机 editor_sdk.exe 进程（编辑器引擎，端口 39150/39099）；不碰数据文件、
#      不写 docs/ 或 data/、不杀 WorkBuddy 主进程（WorkBuddy-app.exe）。
#   还原：无需还原 —— 重启即恢复。本脚本不会自己注册计划任务（当前是手动调用）；
#      若用户另行创建过名为 EditorSdkGuard 的计划任务，可用以下命令删除（本环境 schtasks 受策略限制无法查询）：
#      schtasks /Delete /TN "EditorSdkGuard" /F
#   日志：logs/editor-sdk-guard.jsonl（每次判定一行）与 logs/editor-sdk-guard.out.log
#      放在项目 logs/（.gitignore 已忽略，不进版本库）。
#
# ============================================================================
# 五、用法
# ============================================================================
#   powershell -NoProfile -File scripts/guard_editor_sdk.ps1              # 跑一轮检测（默认不杀 = DryRun；脚本无 -DryRun 参数）
#   powershell -NoProfile -File scripts/guard_editor_sdk.ps1 -Loop         # 常驻：每 60s 一轮
#   powershell -NoProfile -File scripts/guard_editor_sdk.ps1 -Restart      # 真杀（先确认 DryRun 输出）
#   powershell -NoProfile -File scripts/guard_editor_sdk.ps1 -Status       # 只看当前状态
#   powershell -NoProfile -File scripts/guard_editor_sdk.ps1 -Loop -Restart -IntervalSec 60
#
#   退出码：0 正常（无需重启/已重启成功） / 1 判定命中但未执行（DryRun） / 2 环境问题
# ============================================================================

param(
  [switch]$Loop,          # 常驻模式：每 IntervalSec 跑一轮
  [switch]$Restart,       # 允许真的 Stop-Process（默认只 DryRun）
  [switch]$Status,        # 只看状态，退出
  [int]$IntervalSec = 60, # 轮询间隔（秒）
  [int]$SampleMs = 1000,  # 线程 CPU 采样窗口（毫秒）
  [int]$CooldownMin = 10, # 同一 PID 两次重启的最小间隔（分钟）
  [int]$MaxRestarts = 3,  # 单次运行内最多重启次数（防死循环）
  [int]$WaitSec = 20,     # 杀后等新 PID 出现的秒数
  [switch]$Probe          # 追加 tools/call 阻塞判据（走 check_editor_sdk.mjs，仅当 node 可用）
)

$ErrorActionPreference = 'Stop'

$HERE   = Split-Path -Parent $MyInvocation.MyCommand.Path
$ROOT   = Split-Path -Parent $HERE
$LOGS   = Join-Path $ROOT 'logs'
$JSONL  = Join-Path $LOGS 'editor-sdk-guard.jsonl'
$STATEF = Join-Path $LOGS 'editor-sdk-guard-state.json'
if (-not (Test-Path $LOGS)) { New-Item -ItemType Directory -Path $LOGS | Out-Null }

# ── 小工具 ────────────────────────────────────────────────────────────────
function Now-Local { return (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') }
function Now-Iso   { return ([DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')) }

function Get-EditorSdk {
  Get-CimInstance Win32_Process -Filter "Name='editor_sdk.exe'" | Select-Object ProcessId, ParentProcessId, Name, CreationDate
}

function Get-BusyThreads {
  param([int]$ProcId, [int]$SampleMs = 1000)
  # 采样前后各取一次线程 CPU，找出 delta 接近采样窗口的线程（100% 空转）
  $p0 = Get-Process -Id $ProcId -ErrorAction SilentlyContinue
  if (-not $p0) { return @() }
  $before = @{}
  foreach ($t in $p0.Threads) { $before[$t.Id] = $t.TotalProcessorTime.TotalSeconds }
  Start-Sleep -Milliseconds $SampleMs
  $p1 = Get-Process -Id $ProcId -ErrorAction SilentlyContinue
  if (-not $p1) { return @() }
  $out = @()
  foreach ($t in $p1.Threads) {
    if ($before.ContainsKey($t.Id)) {
      $delta = $t.TotalProcessorTime.TotalSeconds - $before[$t.Id]
      $ratio = [math]::Round($delta / ($SampleMs / 1000.0) * 100, 1)
      if ($ratio -ge 80) {
        $out += [pscustomobject]@{
          Pid = $ProcId; Tid = $t.Id; ThreadState = $t.ThreadState
          CpuDeltaSec = [math]::Round($delta, 2); Ratio = $ratio
        }
      }
    }
  }
  return $out
}

function Read-State {
  try {
    if (Test-Path $STATEF) { return Get-Content $STATEF -Raw -Encoding UTF8 | ConvertFrom-Json }
  } catch { }
  return [pscustomobject]@{ lastRestartAt = $null; lastRestartPid = $null; restarts = 0; runId = $null }
}

function Write-State {
  param($s)
  try { ($s | ConvertTo-Json -Depth 6) | Set-Content $STATEF -Encoding UTF8 } catch { }
}

function Append-Jsonl {
  param($obj)
  try { ($obj | ConvertTo-Json -Depth 6 -Compress) | Add-Content $JSONL -Encoding UTF8 } catch { }
}

function Probe-Sdk {
  # 走 node check_editor_sdk.mjs，只读；返回 {ok, reason}
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { return $null }
  $probe = Join-Path $HERE 'check_editor_sdk.mjs'
  if (-not (Test-Path $probe)) { return $null }
  try {
    $raw = & node $probe --json 2>$null | Out-String
    $o = $raw | ConvertFrom-Json
    return [pscustomobject]@{ ok = [bool]$o.ok; reason = [string]$o.reason }
  } catch { return $null }
}

function Restart-EditorSdk {
  param([int]$OldPid)
  Write-Host "[guard] $(Now-Local) 重启 editor_sdk（旧 PID $OldPid）..."
  try {
    Stop-Process -Id $OldPid -Force -ErrorAction Stop
  } catch {
    Write-Host "[guard] Stop-Process 失败：$($_.Exception.Message)"
    return $false
  }
  # 等新 PID 出现（daemon 守护会自动拉起）
  $deadline = (Get-Date).AddSeconds($WaitSec)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    $now = Get-EditorSdk
    if ($now) {
      $newPid = ($now | Select-Object -First 1).ProcessId
      if ($newPid -ne $OldPid) {
        Write-Host "[guard] $(Now-Local) editor_sdk 已重启：新 PID $newPid"
        return $true
      }
    }
  }
  Write-Host "[guard] $(Now-Local) 等待 $WaitSec s 未出现新 PID —— daemon 可能未自动拉起（需人工重启 WorkBuddy）"
  return $false
}

# ── 主体：跑一轮 ──────────────────────────────────────────────────────────
function Invoke-Round {
  $procs = Get-EditorSdk
  if (-not $procs) {
    $row = [pscustomobject]@{ ts = (Now-Iso); local = (Now-Local); result = 'no-editor-sdk'; pid = $null; busy = @() }
    Append-Jsonl $row
    Write-Host "[guard] $(Now-Local) 未发现 editor_sdk.exe（可能未启动）"
    return 0
  }
  $proc = $procs | Select-Object -First 1
  $busy = @(Get-BusyThreads -ProcId $proc.ProcessId -SampleMs $SampleMs)
  $busyDesc = @()
  foreach ($b in $busy) { $busyDesc += "TID $($b.Tid) $($b.Ratio)% state=$($b.ThreadState)" }

  $probeLine = ''
  if ($Probe) {
    $pr = Probe-Sdk
    if ($pr) { $probeLine = " probe=$(if ($pr.ok) {'ok'} else {'FAIL:' + $pr.reason})" }
  }

  if ($busy.Count -eq 0) {
    $row = [pscustomobject]@{ ts = (Now-Iso); local = (Now-Local); result = 'healthy'; pid = $proc.ProcessId; busy = @(); probe = $probeLine }
    Append-Jsonl $row
    Write-Host "[guard] $(Now-Local) editor_sdk PID $($proc.ProcessId) 无空转线程（healthy）$probeLine"
    return 0
  }

  # 命中空转判据
  Write-Host "[guard] $(Now-Local) 检出空转线程：$($busyDesc -join '; ')$probeLine"
  $row = [pscustomobject]@{ ts = (Now-Iso); local = (Now-Local); result = 'busy-detected'; pid = $proc.ProcessId; busy = $busy }
  Append-Jsonl $row

  if (-not $Restart) {
    Write-Host "[guard] DryRun（未加 -Restart）—— 判定命中但不杀进程。加 -Restart 才会真重启。"
    return 1
  }

  # 冷却：同一 PID 在 CooldownMin 内不重复重启
  $state = Read-State
  if ($state.lastRestartPid -eq $proc.ProcessId) {
    $last = $null
    try { $last = [DateTime]::Parse($state.lastRestartAt) } catch { }
    if ($last -and ((Get-Date) - $last).TotalMinutes -lt $CooldownMin) {
      Write-Host "[guard] ${CooldownMin} 分钟内已重启过 PID $($proc.ProcessId)，跳过（冷却中）"
      return 0
    }
  }

  # 单次运行内重启次数上限（防死循环）
  if ($state.restarts -ge $MaxRestarts -and $state.runId -eq $script:runId) {
    Write-Host "[guard] 本次运行已重启 $($state.restarts) 次（上限 $MaxRestarts），不再重启"
    return 0
  }

  $ok = Restart-EditorSdk -OldPid $proc.ProcessId
  $state.lastRestartAt = (Get-Date).ToString('o')
  $state.lastRestartPid = $proc.ProcessId
  $state.restarts = [int]$state.restarts + 1
  $state.runId = $script:runId
  Write-State $state

  if ($ok) {
    $row2 = [pscustomobject]@{ ts = (Now-Iso); local = (Now-Local); result = 'restarted'; pid = $proc.ProcessId; busy = $busy }
    Append-Jsonl $row2
    return 0
  }
  $row3 = [pscustomobject]@{ ts = (Now-Iso); local = (Now-Local); result = 'restart-failed'; pid = $proc.ProcessId; busy = $busy }
  Append-Jsonl $row3
  return 2
}

# ── 入口 ──────────────────────────────────────────────────────────────────
$script:runId = [guid]::NewGuid().ToString('N').Substring(0, 8)

if ($Status) {
  $procs = Get-EditorSdk
  if (-not $procs) { Write-Host 'editor_sdk：未运行'; exit 0 }
  foreach ($p in $procs) {
    $busy = @(Get-BusyThreads -ProcId $p.ProcessId -SampleMs $SampleMs)
    $desc = if ($busy.Count) { ($busy | ForEach-Object { "TID $($_.Tid) $($_.Ratio)% $($_.ThreadState)" }) -join '; ' } else { 'healthy' }
    Write-Host "editor_sdk PID $($p.ProcessId)（父 $($p.ParentProcessId)，启动 $($p.CreationDate)）：$desc"
  }
  $s = Read-State
  Write-Host "最近重启：$($s.lastRestartAt)  PID=$($s.lastRestartPid)  累计 $($s.restarts) 次"
  exit 0
}

if (-not $Loop) {
  $rc = Invoke-Round
  exit $rc
}

Write-Host "[guard] 启动循环：每 ${IntervalSec}s 一轮，Restart=$Restart，Cooldown=${CooldownMin}min，MaxRestarts=$MaxRestarts"
while ($true) {
  try { $null = Invoke-Round } catch { Write-Host "[guard] 本轮异常：$($_.Exception.Message)" }
  Start-Sleep -Seconds $IntervalSec
}
