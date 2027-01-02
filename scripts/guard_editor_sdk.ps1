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
# 二、检测判据：主判据（线程空转）+ 辅判据（-Probe 探针）二选一命中
# ============================================================================
#   【主判据·线程空转】（始终启用）
#     ① 某个线程在采样窗口（-SampleMs，默认 1000ms）内 CPU 增量占比 ≥ 80%
#        （ratio = delta ÷ 采样秒数 × 100；100% = 整窗占满一核）
#        —— 代码只按 ratio 过滤；ThreadState 仅记录在命中的线程对象里，不作过滤条件。
#           （实测空转线程必为 Running；Wait 的线程不会持续吃满 CPU。见实测 24088/2424）
#     ② 该进程是 editor_sdk.exe（按名字找，不写死 PID；多个时取第一个）
#
#   【辅判据·探针失败】（-Probe 开启时才生效；默认关）
#     -Probe 时每轮额外跑一次 check_editor_sdk.mjs --json（只读）：
#       · 探针 ok=true  → 该判据不命中
#       · 探针 ok=false → **判命中**（result=probe-failed），即使本轮没采到空转线程
#         （防「空转发生在采样窗口外」漏检——如采样瞬间线程恰好被换出）
#       · 探针不可用（找不到 node 或 check_editor_sdk.mjs，或输出非 JSON）→ 该判据不命中，
#         probe 字段记 unavailable（不阻塞主判据）
#     注意：check_editor_sdk.mjs 自身已含 2 次短重试（150/300ms）+ 1 次长退避（3000ms），
#       单轮探针失败 ≈ 连续 1 次 + 3 次重试都失败（约 8s 窗口），不是一次抖动即判。
#
#   【关系】两条判据是「或」：任一命中即算本轮命中（走同一套 DryRun / 冷却 / 上限 / 重启流程）。
#     命中来源记在 jsonl 的 by 字段：thread / probe / thread+probe；
#     result 保持既有枚举：thread 命中 → busy-detected，仅 probe 命中 → probe-failed。
#     重启成功/失败行同样带 by 与 probe 字段，便于事后区分是「线程抓现行」还是「探针兜底」。
#
#   【误命中抑制 · 高 CPU 但探针 ok】（-Probe 开启时的例外，2026-12-19 补）
#     识别条件（三条全满足才抑制）：① -Probe 开 ② 线程忙（ratio ≥ 80）③ 探针 ok=true
#     触发特征：线程高占用（常见 80–110%，ThreadState 多为 Running，偶见 Wait 采样毛刺），
#       但 tools/list + get_pool_status 都 200 且 <1s → 工具调用路径没被锁死，更像正常重负载
#       （文档转换 / 排版 / 字体预热等短时重计算）。实测 19:00 两例：TID 24508 81.2% state=Wait
#       probe=ok、104.7% Running probe=ok。
#     需要排除的干扰：探针 FAIL（真卡死，不抑制）、探针 unavailable（拿不到「正常」证据，不抑制）、
#       未开 -Probe（无探针结论，不抑制）；仅探针命中的 probe-failed 与本规则无关。
#     判定结果：**不判命中、不重启**，result=busy-ignored（by=thread、probe=ok、busy 原文保留），退出码 0。
#
#   【-IgnoreTids 白名单】（2026-12-22 加）
#     背景：实测 editor_sdk PID 23608 的 TID 24340 长期占满近一核（累计 1882s CpuSec / 进程总 1899s，
#       状态 Running↔Wait 反复切换、WaitReason=Unknown），但 39099 一直 ok → 每轮回：healthy 22 次 / busy-ignored 8 次，
#       同一 TID 反复命中又在抑制后被丢弃，等于给日志造噪声、且容易被误读成「是不是要重启」。
#     规则：在**采样命中集合**里，把 Tid 属于白名单（-IgnoreTids 逗号分隔的整数列表）的线程剔除，
#       只对剩余线程判定主判据。剔除数记 jsonl 的 ignoredTids 字段（被剔除的 [Tid, Ratio] 列表），
#       剔除后集合为空 → 本轮走 healthy（result=healthy、busy=[]），不写 busy-detected，也不依赖 probe。
#     注意：① 白名单是**线程级**的：只免去「这个 TID 把窗口占满」这一条；若该进程还有别的线程占满
#              （或探针 FAIL），仍照常判命中/重启——白名单不会让人「整个进程免疫」。
#           ② 只影响「命中判定」的输入端；busy-ignored（抑制）与 restart 流程不变。
#           ③ 白名单是调用参数，不持久化进 state：换参数即换语义，便于每次巡检临时指定。
#     用法：-IgnoreTids 24340  或  -IgnoreTids "24340,3300"；不传 / 空 = 关闭（与改前行为一致）
#
#   ⚠️ 单线程空转可能是正常的短时计算（如文档转换/排版），所以还有冷却与上限：
#      · 同一个 PID 在 -CooldownMin（默认 10 分钟）内只重启一次
#      · 重启后必须观察到「新 PID 出现」才算成功（不过度确认忙线程是否消失）
#      · DryRun = 不加 -Restart 的默认行为（脚本没有 -DryRun 参数；只打印判定不杀进程）
#      · -MaxRestarts 只在同一次运行实例内生效（state.runId 必须等于本次 runId）
#      · -MaxRestarts 用完不是永久锁死：距上次重启超过 -MaxRestartsCooldownMin（默认 30 分钟）后放行一次（2026-12-29 兜底）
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
#   powershell -NoProfile -File scripts/guard_editor_sdk.ps1 -Probe -Restart -IgnoreTids 24340   # 把已知空转噪声线程排除在主判据外
#   powershell -NoProfile -File scripts/guard_editor_sdk.ps1 -SeedToken    # 把当前会话的 EDITOR_SDK_TOKEN + 端口落盘到 logs/engine-mcp.json
#
#   2026-12-25 · 计划任务环境（SYSTEM/S4U）跑不了探针的修法：
#     · node 不在 PATH → 按 %USERPROFILE%\.workbuddy\binaries\node\versions\<ver>\node.exe 找；
#     · EDITOR_SDK_TOKEN 只在 WorkBuddy 会话进程里 → 用 -SeedToken（或任何带 token 的运行）落盘到
#       logs/engine-mcp.json，探针优先读它；端口同理（tencent-docs-engine.port / recent-port）。
#     · -Probe 且 probe=unavailable 时，线程忙需「连续 2 轮」才判命中（busy-pending 首轮只记不杀）。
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
  [int]$MaxRestarts = 3,  # 单次运行内最多重启次数（防死循环；用完不是永久锁死，见 -MaxRestartsCooldownMin）
  [int]$MaxRestartsCooldownMin = 30, # 额度用完后，距上次重启超过该分钟数允许再放行一次（防永久锁死；0=关闭兜底）
  [int]$WaitSec = 60,     # 杀后等新 PID 出现的秒数（2026-12-22: 20→60。实测杀到新 PID 37s，20s 必误判 restart-failed）
  [switch]$Probe,         # 启用探针判据（辅判据）+ 误命中抑制：探针失败判命中；线程忙但探针 ok 时抑制命中（仅当 node 可用）
  [string[]]$IgnoreTids,  # 白名单：逗号分隔的 TID 列表（如 "24340" 或 "24340,3300"）；命中的这些线程从主判据剔除（2026-12-22 加）
  [int]$Port = 0,         # 探针端口显式覆盖（0=自动：持久化文件 → tencent-docs-engine.port → recent-port → 39099）
  [switch]$SeedToken      # 只做一件事：把当前会话的 EDITOR_SDK_TOKEN + 端口写入 logs/engine-mcp.json，供计划任务用（2026-12-25 加）
)

$ErrorActionPreference = 'Stop'

$HERE   = Split-Path -Parent $MyInvocation.MyCommand.Path
$ROOT   = Split-Path -Parent $HERE

# ── 2027-01-02 修：SYSTEM 计划任务里 $env:USERPROFILE 指向 C:\Windows\system32\config\systemprofile，
#    没有 .workbuddy\binaries\node → Resolve-NodeExe 恒返回 $null → 探针恒 unavailable（真因）。
#    这里把 HOME 定成「node 实际所在的用户目录」：$env:USERPROFILE 下有 node 就继续用它；
#    换计划任务身份(如改成 Administrator)时也能自动找到。$env:USERPROFILE 保持不动（其它路径不动）。
$script:NODE_HOME = $env:USERPROFILE
if (-not (Test-Path (Join-Path $script:NODE_HOME '.workbuddy\binaries\node\versions'))) {
  foreach ($cand in @((Join-Path ([Environment]::GetEnvironmentVariable('SystemDrive')) 'Users\Administrator'))) {
    if ($cand -and (Test-Path (Join-Path $cand '.workbuddy\binaries\node\versions'))) { $script:NODE_HOME = $cand; break }
  }
}
$LOGS   = Join-Path $ROOT 'logs'
$JSONL  = Join-Path $LOGS 'editor-sdk-guard.jsonl'
$STATEF = Join-Path $LOGS 'editor-sdk-guard-state.json'
if (-not (Test-Path $LOGS)) { New-Item -ItemType Directory -Path $LOGS | Out-Null }

# ── -IgnoreTids 解析：逗号分隔（也接受多次传参 / 分号），只留正整数；启动时校验并报错 ──
function Resolve-IgnoreTids {
  param($Raw)
  $list = @()
  foreach ($item in @($Raw)) {
    if ($null -eq $item) { continue }
    foreach ($p in ($item -split '[,;\s]+')) {
      $p = $p.Trim()
      if ($p -eq '') { continue }
      $n = 0
      if (-not [int]::TryParse($p, [ref]$n) -or $n -le 0) {
        throw "IgnoreTids 含非法值 '$p'（须为正整数 TID，逗号分隔）"
      }
      $list += [int]$n
    }
  }
  return @($list | Sort-Object -Unique)
}
$IGNORE_TIDS = Resolve-IgnoreTids -Raw $IgnoreTids
if ($IGNORE_TIDS.Count -gt 0) { Write-Host "[guard] IgnoreTids 白名单：$($IGNORE_TIDS -join ',')" }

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

# ── 探针运行时（2026-12-25 加）：SYSTEM / S4U / 计划任务等非交互环境里，
#    ① node 不在 PATH（装在 ~\.workbuddy\binaries\node\versions\<ver>\node.exe）；
#    ② 鉴权 token 只存在于 WorkBuddy 会话进程的环境变量（User/Machine 级都没有）。
#    所以探针要自带「node 绝对路径回退」和「从持久化文件读 port/token」；
#    持久化文件由 guard 自己写（见 Persist-EngineInfo）：guard 在带 token 的会话里跑一次就落盘一次。
#    文件位置在 logs/（.gitignore 已忽略 logs/，不进版本库）。
$PORT_FILE_DEFAULT = Join-Path $env:USERPROFILE '.workbuddy\tencent-docs-engine.port'
$MCP_FILE          = Join-Path $LOGS 'engine-mcp.json'   # 由 -SeedToken / 带 token 运行时写入

function Resolve-NodeExe {
  # 先 PATH（交互会话里直接可用）；找不到则扫 %USERPROFILE%\.workbuddy\binaries\node\versions\*\node.exe。
  $c = Get-Command node -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  $base = Join-Path $script:NODE_HOME '.workbuddy\binaries\node\versions'
  if (-not (Test-Path $base)) { return $null }
  $cands = Get-ChildItem -Path $base -Directory -ErrorAction SilentlyContinue |
    Where-Object { Test-Path (Join-Path $_.FullName 'node.exe') }
  $cur = 'current'
  $curPtr = Join-Path $base 'current'
  if (Test-Path $curPtr) {
    try { $v = (Get-Content $curPtr -Raw -Encoding ASCII).Trim(); if ($v) { $cur = $v } } catch { }
  }
  $pref = $cands | Where-Object { $_.Name -eq $cur } | Select-Object -First 1
  if ($pref) { return (Join-Path $pref.FullName 'node.exe') }
  $any = $cands | Sort-Object Name -Descending | Select-Object -First 1
  if ($any) { return (Join-Path $any.FullName 'node.exe') }
  return $null
}
# 2027-01-02：guard 里直接调 Resolve-NodeExe 的只有 Probe-Sdk；另有几个分支（Loop 起探针 / 状态输出）
#   做手工 node 回退。这里再兜一份：PATH 与 NODE_HOME 都找不到时，按固定后缀串匹配去扫
#   *.workbuddy\binaries\node\versions\*\node.exe（只扫浅层，避免全盘遍历）。

function Get-EngineEndpoint {
  # 返回 @{ port=; token= }；port 至少能读 tencent-docs-engine.port 或 recent-port；
  # token 读 logs/engine-mcp.json（guard 落盘的）→ 环境变量兜底。
  $port = $null; $token = ''
  try {
    if (Test-Path $MCP_FILE) {
      $j = Get-Content $MCP_FILE -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($j.port) { $port = [int]$j.port }
      if ($j.token) { $token = [string]$j.token }
    }
  } catch { }
  if (-not $port) {
    $pf = $env:TENCENT_DOCS_ENGINE_PORT_FILE
    if (-not $pf) { $pf = $PORT_FILE_DEFAULT }
    if ($pf -and (Test-Path $pf)) {
      try { $v = (Get-Content $pf -Raw).Trim(); if ($v) { $port = [int]$v } } catch { }
    }
  }
  if (-not $port) {
    $rp = Join-Path $env:USERPROFILE '.workbuddy\.editor-sdk-recent-port.json'
    if (Test-Path $rp) {
      try { $j = Get-Content $rp -Raw -Encoding UTF8 | ConvertFrom-Json; if ($j.port) { $port = [int]$j.port } } catch { }
    }
  }
  if (-not $token) {
    $token = $env:EDITOR_SDK_TOKEN
    if (-not $token) { $token = $env:editor_sdk_token }
  }
  if (-not $port) { $port = 39099 }
  return @{ port = $port; token = [string]$token }
}

function Persist-EngineInfo {
  # 把当前会话能看到的 port/token 落盘到 logs/engine-mcp.json（guard 自己用、下次计划任务可读）。
  # 只在能拿到 token 时写（否则写空 token 没意义）。文件在 logs/ 下（git 忽略）。
  $port = $null; $token = ''
  if ($env:EDITOR_SDK_TOKEN) { $token = $env:EDITOR_SDK_TOKEN }
  if ($env:editor_sdk_token) { $token = $env:editor_sdk_token }
  if ($env:EDITOR_SDK_PORT) { try { $port = [int]$env:EDITOR_SDK_PORT } catch { } }
  if (-not $port) {
    $pf = $env:TENCENT_DOCS_ENGINE_PORT_FILE
    if (-not $pf) { $pf = $PORT_FILE_DEFAULT }
    try { if ($pf -and (Test-Path $pf)) { $v = (Get-Content $pf -Raw).Trim(); if ($v) { $port = [int]$v } } } catch { }
  }
  if (-not $token) { return $false }
  if (-not $port) { $port = 39099 }
  try {
    (@{ port = $port; token = $token; updatedAt = (Get-Date).ToString('o') } | ConvertTo-Json -Compress) |
      Set-Content -Path $MCP_FILE -Encoding UTF8
    return $true
  } catch { return $false }
}

function Probe-Sdk {
  # 走 node check_editor_sdk.mjs，只读；返回 {ok, reason}；探针跑不了（无 node/无脚本/输出不可解析）返回 $null。
  # ⚠️ 探针失败时脚本会把重试日志写 stderr 并以非 0 退出：全局 $ErrorActionPreference='Stop' 下
  #    原生命令的 stderr 会变成终止错误（NativeCommandError），被 catch 吃掉 → 误判成 unavailable。
  #    所以这里局部降为 Continue，只认 stdout 的 JSON（stdout 为空/非 JSON 才返回 $null）。
  $node = Resolve-NodeExe
  if (-not $node) { return $null }
  $probe = Join-Path $HERE 'check_editor_sdk.mjs'
  if (-not (Test-Path $probe)) { return $null }
  # 端口/token：以持久化文件为准（计划任务环境里环境变量是空的）；并可通过 -Port 显式覆盖。
  $ep = Get-EngineEndpoint
  $raw = ''
  $eap = $ErrorActionPreference
  $prevEnc = $null
  $prevPort = $env:EDITOR_SDK_PORT
  $prevPort2 = $env:editor_sdk_port
  $prevTok = $env:EDITOR_SDK_TOKEN
  $prevTok2 = $env:editor_sdk_token
  try {
    $ErrorActionPreference = 'Continue'
    # node 输出 UTF-8；PS 5.1 默认按控制台代码页（GBK）解码会把 JSON 的中文拆坏导致引号被吞 → 解析失败。
    # 临时把控制台输出编码设为 UTF-8，读完即恢复。
    try { $prevEnc = [Console]::OutputEncoding; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
    $wantPort = if ($Port -gt 0) { $Port } else { $ep.port }
    $env:EDITOR_SDK_PORT = [string]$wantPort
    if ($ep.token) { $env:EDITOR_SDK_TOKEN = $ep.token }
    $env:editor_sdk_port = [string]$wantPort
    if ($ep.token) { $env:editor_sdk_token = $ep.token }
    $raw = (& $node $probe --json 2>$null | Out-String)
  } catch { return $null }
  finally {
    $ErrorActionPreference = $eap
    if ($null -ne $prevEnc) { try { [Console]::OutputEncoding = $prevEnc } catch { } }
    # 恢复环境变量（不要把探针用的 port/token 泄漏给后续代码）
    $env:EDITOR_SDK_PORT = $prevPort
    $env:editor_sdk_port = $prevPort2
    $env:EDITOR_SDK_TOKEN = $prevTok
    $env:editor_sdk_token = $prevTok2
  }
  $raw = ($raw -as [string]).Trim()
  if (-not $raw) { return $null }
  try {
    $o = $raw | ConvertFrom-Json
    if ($null -eq $o) { return $null }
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
    return $null
  }
  # 等新 PID 出现（daemon 守护会自动拉起）
  # 【2026-12-22 修】原循环**只轮询进程列表**：daemon 不会自己定时拉起（实测杀 21720 后等 60s
  #   都没新 PID，restart-failed）；我们手动杀那次能拉起，是因为随后调了 check_editor_sdk.mjs
  #   （对 39099 发 MCP 请求）—— 是那次探测触发了 daemon spawn。
  #   所以这里在等待期间**每轮主动探一次 39099**（调 Probe-Sdk → node check_editor_sdk.mjs --json），
  #   既触发 daemon 拉起，又能顺带确认新进程是否可用。
  # 返回新 PID（int）；失败返回 $null —— 调用方把新 PID 记进 jsonl（newPid 字段）。
  $deadline = (Get-Date).AddSeconds($WaitSec)
  $probeTick = 0
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    $now = Get-EditorSdk
    if ($now) {
      $newPid = ($now | Select-Object -First 1).ProcessId
      if ($newPid -ne $OldPid) {
        Write-Host "[guard] $(Now-Local) editor_sdk 已重启：新 PID $newPid"
        return [int]$newPid
      }
    }
    # 每 ~2 秒（4 个 500ms tick）主动探一次 39099 触发 daemon 拉起；探针失败不抛错（Probe-Sdk 返回 $null）
    $probeTick += 1
    if ($probeTick % 4 -eq 0) {
      $p = Probe-Sdk
      if ($p -and $p.ok) {
        Write-Host "[guard] $(Now-Local) editor_sdk 探测成功（探针 ok）—— 新进程在位"
      }
    }
  }
  Write-Host "[guard] $(Now-Local) 等待 $WaitSec s 未出现新 PID —— daemon 可能未自动拉起（需人工重启 WorkBuddy）"
  return $null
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
  $rawBusy = @(Get-BusyThreads -ProcId $proc.ProcessId -SampleMs $SampleMs)
  # -IgnoreTids 白名单：把命中集合里属于白名单的线程剔除，只对剩余线程判定主判据。
  #   被剔除的记进 $ignored（[Tid, Ratio] 列表）写进 jsonl 的 ignoredTids 字段，便于事后核对「白名单确实起作用」。
  $ignored = @()
  $busy = @()
  foreach ($b in $rawBusy) {
    if ($IGNORE_TIDS -contains [int]$b.Tid) { $ignored += ,@([int]$b.Tid, [double]$b.Ratio) }
    else { $busy += $b }
  }
  $ignoredField = @(); foreach ($ig0 in $ignored) { $ignoredField += [pscustomobject]@{ Tid = $ig0[0]; Ratio = $ig0[1] } }
  $ignoredDesc = @()
  foreach ($ig in $ignoredField) { $ignoredDesc += "TID $($ig.Tid) $($ig.Ratio)%" }
  $busyDesc = @()
  foreach ($b in $busy) { $busyDesc += "TID $($b.Tid) $($b.Ratio)% state=$($b.ThreadState)" }

  # 判据：主判据 = 线程空转（ratio ≥ 80%）；辅判据（-Probe，默认关）= 探针失败。
  #   -Probe 时探针 ok=false 即判命中（即使本轮没采到空转线程）——两判据为「或」关系，
  #   命中后走同一套 DryRun / 冷却 / 上限 / 重启流程；by 字段标明命中来源。
  $probeField = ''          # jsonl 的 probe 字段：'ok' / 'FAIL:<reason>' / 'unavailable' / ''(未开)
  $probeConsole = ''        # 控制台后缀
  $hitProbe = $false
  if ($Probe) {
    $pr = Probe-Sdk
    if ($pr) {
      $probeField = if ($pr.ok) { 'ok' } else { 'FAIL:' + $pr.reason }
      $hitProbe = -not $pr.ok
    } else {
      $probeField = 'unavailable'   # 探针跑不了（无 node / 无脚本 / 输出非 JSON）→ 不据此判命中
    }
    $probeConsole = " probe=$probeField"
  }

  $hitThread = $busy.Count -gt 0
  $ignoredConsole = if ($ignoredField.Count -gt 0) { " ignoredTids=$($ignoredDesc -join '; ')" } else { '' }
  # 本轮 healthy（不忙）→ 清掉 pending 计数（连续计数要求「中间不中断」）
  if (-not $hitThread) {
    $st0 = Read-State
    if (($st0.pendingBusyCount -as [int]) -gt 0) { $st0.pendingBusyCount = 0; $st0.pendingBusyPid = 0; Write-State $st0 }
  }
  if (-not $hitThread -and -not $hitProbe) {
    $row = [pscustomobject]@{ ts = (Now-Iso); local = (Now-Local); result = 'healthy'; pid = $proc.ProcessId; busy = @(); probe = $probeField }
    if (@($ignoredField).Count -gt 0) { Add-Member -InputObject $row -NotePropertyName ignoredTids -NotePropertyValue @($ignoredField) }
    Append-Jsonl $row
    Write-Host "[guard] $(Now-Local) editor_sdk PID $($proc.ProcessId) 无空转线程（healthy）$probeConsole$ignoredConsole"
    return 0
  }

  # 【误命中抑制 · 高 CPU 但探针 ok】-Probe 开启时，线程高占用**且探针 ok=true** → 视为正常重负载
  #   （文档转换/排版等短时重计算），不判命中、不重启、退出码 0；result=busy-ignored。
  #   识别条件（全部满足才抑制）：
  #     ① 开了 -Probe（$Probe 且 $probeField 非空）② 线程忙（$hitThread）③ 探针 ok（$probeField -eq 'ok'）
  #   不抑制（照旧判命中）：探针 FAIL（真卡死，by=thread+probe）、探针 unavailable（不能当「正常」的证
  #     据）、未开 -Probe（无探针结论）；仅探针命中的 probe-failed 与本规则无关。
  #   ⚠️ -IgnoreTids 已在判定前剔除：白名单线程不会进到本规则（也不会出现在 busy 里）。
  if ($hitThread -and ($probeField -eq 'ok')) {
    $row = [pscustomobject]@{ ts = (Now-Iso); local = (Now-Local); result = 'busy-ignored'; pid = $proc.ProcessId; by = 'thread'; busy = $busy; probe = $probeField }
    if (@($ignoredField).Count -gt 0) { Add-Member -InputObject $row -NotePropertyName ignoredTids -NotePropertyValue @($ignoredField) }
    Append-Jsonl $row
    Write-Host "[guard] $(Now-Local) 抑制命中：线程高占用（$($busyDesc -join '; ')）但探针 ok —— 视为正常重负载，不判命中$probeConsole$ignoredConsole"
    return 0
  }

  # 【兜底 · 探针 unavailable 时防误判】（2026-12-25 加，方案 C）
  #   背景：计划任务（SYSTEM）环境里扫不到 node / 没有 token → 探针恒 unavailable。此前这会
  #   让「抑制分支」永远失效，于是任何短时高 CPU（文档转换/排版）都被当 busy-detected 并重启。
  #   规则：当 -Probe 开启且 probe 为 unavailable 时，线程忙**不立即判命中**，要求**连续 2 轮**
  #   （同一 PID）都检出忙线程才判命中；中间一轮 healthy 就清零。首次命中只记 busy-pending、
  #   不重启；连续命中时沿用原有 by/result 流程（busy-detected → 重启）。
  #   注意：探针能跑（ok / FAIL）时本兜底不生效，行为与原来完全一致。
  if ($Probe -and ($probeField -eq 'unavailable') -and $hitThread) {
    $st = Read-State
    $prevPid = if ($null -ne $st.pendingBusyPid) { [int]$st.pendingBusyPid } else { 0 }
    $prevCnt = if ($null -ne $st.pendingBusyCount) { [int]$st.pendingBusyCount } else { 0 }
    if ($prevPid -eq $proc.ProcessId) { $prevCnt += 1 } else { $prevCnt = 1 }
    $st | Add-Member -NotePropertyName pendingBusyPid -NotePropertyValue $proc.ProcessId -Force
    $st | Add-Member -NotePropertyName pendingBusyCount -NotePropertyValue $prevCnt -Force
    Write-State $st
    if ($prevCnt -lt 2) {
      $row = [pscustomobject]@{ ts = (Now-Iso); local = (Now-Local); result = 'busy-pending'; pid = $proc.ProcessId; by = 'thread'; busy = $busy; probe = $probeField; pendingCount = $prevCnt }
      if (@($ignoredField).Count -gt 0) { Add-Member -InputObject $row -NotePropertyName ignoredTids -NotePropertyValue @($ignoredField) }
      Append-Jsonl $row
      Write-Host "[guard] $(Now-Local) 线程忙但探针 unavailable（第 $prevCnt/2 轮）—— 不立即判命中，继续观察$probeConsole$ignoredConsole"
      return 0
    }
    # 连续 2 轮命中 → 清零计数后按正常命中流程处理
    $st.pendingBusyCount = 0
    $st.pendingBusyPid = 0
    Write-State $st
  }

  # 命中（主判据或辅判据任一）：by = 命中来源，result 沿用既有枚举
  $by = if ($hitThread -and $hitProbe) { 'thread+probe' } elseif ($hitThread) { 'thread' } else { 'probe' }
  $hitResult = if ($hitThread) { 'busy-detected' } else { 'probe-failed' }
  $hitWhy = if ($hitThread) { "检出空转线程：$($busyDesc -join '; ')" } else { "探针失败（-Probe 辅判据）：$probeField" }
  Write-Host "[guard] $(Now-Local) 判定命中（by=$by）—— $hitWhy$probeConsole$ignoredConsole"
  $row = [pscustomobject]@{ ts = (Now-Iso); local = (Now-Local); result = $hitResult; pid = $proc.ProcessId; by = $by; busy = $busy; probe = $probeField }
  if (@($ignoredField).Count -gt 0) { Add-Member -InputObject $row -NotePropertyName ignoredTids -NotePropertyValue @($ignoredField) }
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
  # 【2026-12-23 修】原判据拿「累计 restarts」比 MaxRestarts：restarts 跨运行累计从不复位，
  #   state.runId 只在「重启成功」时写入；若某次运行启动时的 runId 恰好等于上次重启写入的
  #   runId 且累计 ≥ MaxRestarts → 整段运行被永久锁死、再卡也不重启（实测：-Loop 实例
  #   runId=3fb2d2e5 启动后累计 20 ≥ 3，18:09~18:15 多次 busy-detected 全部「不再重启」）。
  #   改为「本次运行内新增的重启数」：state 记 runStartRestarts（本 runId 起始累计值），
  #   本次已重启数 = restarts - runStartRestarts。
  # 【2026-12-29 兜底】2026-12-28 实测：额度（3 次）用完后整段运行被永久锁死——12-28 23:03
  #   最后一次重启后，12-29 00:00~06:41 连续 8 次 busy-detected + 探针 FAIL 全都「不再重启」，
  #   直到 06:41 人工发现（卡了 7 小时，54 份重转全部失败）。修复：额度用完不再永久锁死，
  #   距上次重启超过 -MaxRestartsCooldownMin（默认 30 分钟）后放行一次（重新给一轮额度），
  #   且仍受 -CooldownMin 冷却约束；-MaxRestartsCooldownMin 0 = 关闭兜底（恢复旧行为）。
  $runStart = if ($null -ne $state.runStartRestarts) { [int]$state.runStartRestarts } else { 0 }
  if ($state.runId -eq $script:runId -and (([int]$state.restarts - $runStart) -ge $MaxRestarts)) {
    $overdue = $false
    if ($MaxRestartsCooldownMin -gt 0) {
      $last = $null
      try { $last = [DateTime]::Parse($state.lastRestartAt) } catch { }
      if ($last -and ((Get-Date) - $last).TotalMinutes -ge $MaxRestartsCooldownMin) { $overdue = $true }
    }
    if ($overdue) {
      Write-Host "[guard] 本次运行已重启 $(([int]$state.restarts - $runStart)) 次（上限 $MaxRestarts），但距上次重启已超过 ${MaxRestartsCooldownMin} 分钟 —— 放行兜底重启（重新给一轮额度）"
      $state | Add-Member -NotePropertyName runStartRestarts -NotePropertyValue ([int]$state.restarts) -Force
    } else {
      Write-Host "[guard] 本次运行已重启 $(([int]$state.restarts - $runStart)) 次（上限 $MaxRestarts），不再重启（${MaxRestartsCooldownMin} 分钟后再放行兜底）"
      return 0
    }
  }

  $newPid = Restart-EditorSdk -OldPid $proc.ProcessId
  if ($newPid) {
    # 只有确认「新 PID 已出现」才写 state（记冷却 + 计数）。
    # 2026-12-22 修：此前 restart-failed 也写 state → 同 PID 被冷却 10 分钟挡住、
    # restarts 计数被白白消耗，等于一次误判就让看门狗失去对该 PID 的纠正能力。
    $state.lastRestartAt = (Get-Date).ToString('o')
    $state.lastRestartPid = $proc.ProcessId
    if ($state.runId -ne $script:runId) { $state | Add-Member -NotePropertyName runStartRestarts -NotePropertyValue ([int]$state.restarts) -Force }
    $state.restarts = [int]$state.restarts + 1
    $state.runId = $script:runId
    Write-State $state
    # 2026-12-22 加：jsonl 记「新 PID」（newPid）—— 便于事后核对「重启后新的 editor_sdk 是哪个」
    $row2 = [pscustomobject]@{ ts = (Now-Iso); local = (Now-Local); result = 'restarted'; pid = $proc.ProcessId; newPid = [int]$newPid; by = $by; busy = $busy; probe = $probeField }
    if (@($ignoredField).Count -gt 0) { Add-Member -InputObject $row2 -NotePropertyName ignoredTids -NotePropertyValue @($ignoredField) }
    Append-Jsonl $row2
    return 0
  }
  $row3 = [pscustomobject]@{ ts = (Now-Iso); local = (Now-Local); result = 'restart-failed'; pid = $proc.ProcessId; newPid = $null; by = $by; busy = $busy; probe = $probeField }
  if (@($ignoredField).Count -gt 0) { Add-Member -InputObject $row3 -NotePropertyName ignoredTids -NotePropertyValue @($ignoredField) }
  Append-Jsonl $row3
  return 2
}

# ── 入口 ──────────────────────────────────────────────────────────────────
$script:runId = [guid]::NewGuid().ToString('N').Substring(0, 8)

# -SeedToken：只把当前会话的 EDITOR_SDK_TOKEN + 端口落盘，不跑检测、不杀进程。
if ($SeedToken) {
  $ok = Persist-EngineInfo
  if ($ok) {
    $ep0 = Get-EngineEndpoint
    Write-Host ("[guard] 已写入 " + $MCP_FILE + "（port=" + $ep0.port + "，token 长度 " + $ep0.token.Length + "）")
    exit 0
  }
  Write-Host "[guard] 当前会话没有 EDITOR_SDK_TOKEN，无法落盘（-SeedToken 需在带 token 的会话里跑）"
  exit 2
}

# 带 token 的会话（例如手动跑、或 -Loop 从用户会话启动）顺手落盘一次；
# 计划任务环境里没有 token，此调用直接返回 false，不影响主流程。
$null = Persist-EngineInfo

if ($Status) {
  $procs = Get-EditorSdk
  if (-not $procs) { Write-Host 'editor_sdk：未运行'; exit 0 }
  foreach ($p in $procs) {
    $all = @(Get-BusyThreads -ProcId $p.ProcessId -SampleMs $SampleMs)
    $ign = @($all | Where-Object { $IGNORE_TIDS -contains [int]$_.Tid })
    $busy = @($all | Where-Object { -not ($IGNORE_TIDS -contains [int]$_.Tid) })
    $desc = if ($busy.Count) { ($busy | ForEach-Object { "TID $($_.Tid) $($_.Ratio)% $($_.ThreadState)" }) -join '; ' } else { 'healthy' }
    $ignDesc = if ($ign.Count) { '（白名单忽略：' + (($ign | ForEach-Object { "TID $($_.Tid) $($_.Ratio)%" }) -join '; ') + '）' } else { '' }
    Write-Host "editor_sdk PID $($p.ProcessId)（父 $($p.ParentProcessId)，启动 $($p.CreationDate)）：$desc$ignDesc"
  }
  $s = Read-State
  Write-Host "最近重启：$($s.lastRestartAt)  PID=$($s.lastRestartPid)  累计 $($s.restarts) 次"
  exit 0
}

if (-not $Loop) {
  $rc = Invoke-Round
  exit $rc
}

Write-Host "[guard] 启动循环：每 ${IntervalSec}s 一轮，Restart=$Restart，Cooldown=${CooldownMin}min，MaxRestarts=$MaxRestarts，IgnoreTids=$($IGNORE_TIDS -join ',')"
while ($true) {
  try { $null = Invoke-Round } catch { Write-Host "[guard] 本轮异常：$($_.Exception.Message)" }
  Start-Sleep -Seconds $IntervalSec
}
