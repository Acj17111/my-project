#requires -Version 5.0
<#
verify_guard_maxrestarts_fallback_20261229.ps1
------------------------------------------------
验证 guard_editor_sdk.ps1 的「MaxRestarts 30 分钟兜底」是否真的生效。

背景（2026-12-28 事故）：
  - MaxRestarts=3 在单次 -Loop 实例内用完后，脚本直接 return（不再重启），
    导致 12-28 23:03 → 12-29 06:41 连续 7 小时卡死无人重启（54 份重转全部失败）。
  - 2026-12-29 3cafcb4 修复：额度用完后，距上次重启超过 -MaxRestartsCooldownMin
    （默认 30 分钟）则放行一次兜底重启（runStartRestarts 重置，重新给一轮额度）。

本脚本做三层验证：
  1. 静态检查：参数默认值、判定块关键逻辑存在。
  2. 逻辑验证（从 guard 源码即时提取判定块执行，防漂移）：8 个用例 + 1 个状态断言。
  3. 真机冒烟：-Status 只读调用 + PowerShell 语法解析。

用法：
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify_guard_maxrestarts_fallback_20261229.ps1
退出码：0 = 全部通过；1 = 有失败。

副作用声明（只读，无副作用）：
  - 本脚本只读 guard_editor_sdk.ps1 源码、logs/editor-sdk-guard-state.json 与
    editor_sdk 进程/端口状态；只调用 guard 的 -Status（只读分支，不杀进程、不改 state）。
  - 不写 data/、不写 docs/、不写 logs/、不注册计划任务。
  - 目标范围：本机 scripts/guard_editor_sdk.ps1 与其 -Status 输出（端口 39099/39150）。
  - 还原：无需还原（只读，未修改任何文件/进程/状态）。
#>

$ErrorActionPreference = 'Continue'
$Root   = Split-Path -Parent $PSScriptRoot
$Guard  = Join-Path $Root 'scripts\guard_editor_sdk.ps1'
$ok = 0; $fail = 0
function Pass($m) { Write-Host "[PASS] $m"; $script:ok++ }
function Fail($m) { Write-Host "[FAIL] $m"; $script:fail++ }

Write-Host "== verify guard MaxRestarts fallback =="
Write-Host "guard: $Guard"
Write-Host ""

if (-not (Test-Path $Guard)) { Fail "guard script not found: $Guard"; exit 1 }

# ── 1) 静态检查 ──────────────────────────────────────────────────────────
Write-Host "---- 1) static checks ----"
$src = Get-Content $Guard -Raw -Encoding UTF8

# 1a) 语法可解析
$errs = $null; $tok = $null
[System.Management.Automation.Language.Parser]::ParseFile($Guard, [ref]$tok, [ref]$errs) | Out-Null
if (-not $errs -or $errs.Count -eq 0) { Pass 'guard syntax parse OK' }
else { Fail ("guard syntax errors: " + $errs.Count) }

# 1b) 参数默认值 30
if ($src -match '\[int\]\$MaxRestartsCooldownMin\s*=\s*30') { Pass 'param -MaxRestartsCooldownMin default = 30' }
else { Fail 'param -MaxRestartsCooldownMin default = 30 NOT found' }

# 1c) 判定块含兜底
if ($src -match '\$overdue\s*=\s*\$true') { Pass 'fallback branch ($overdue) exists in source' }
else { Fail 'fallback branch ($overdue) NOT found in source' }

# 1d) overdue 时重置 runStartRestarts（重新给一轮额度）
if ($src -match 'runStartRestarts' -and $src -match 'Add-Member -NotePropertyName runStartRestarts') { Pass 'overdue resets runStartRestarts (new quota round)' }
else { Fail 'overdue reset of runStartRestarts NOT found' }

# 1e) 0 = 关闭兜底
if ($src -match '\$MaxRestartsCooldownMin\s*-gt\s*0') { Pass 'cooldown=0 disables fallback (guard: -gt 0)' }
else { Fail 'cooldown=0 disable branch NOT found' }

# 1f) 距上次重启的时间判定用 lastRestartAt
if ($src -match '\[DateTime\]::Parse\(\$state\.lastRestartAt\)' -and $src -match 'TotalMinutes\s*-ge\s*\$MaxRestartsCooldownMin') { Pass 'overdue computed from lastRestartAt >= MaxRestartsCooldownMin' }
else { Fail 'overdue time comparison NOT found' }

# ── 2) 逻辑验证：从源码提取判定块执行 ──────────────────────────────────
Write-Host ""
Write-Host "---- 2) logic tests (block extracted from source) ----"

# 提取：从 $runStart = ... 到额度 if 块的结尾（含闭括号），到 "$newPid = Restart-EditorSdk" 之前
$startIdx = $src.IndexOf('$runStart = if ($null -ne $state.runStartRestarts)')
$endIdx   = $src.IndexOf('$newPid = Restart-EditorSdk')
if ($startIdx -lt 0 -or $endIdx -lt 0 -or $endIdx -le $startIdx) {
  Fail 'could not extract judgement block from guard source'
  exit 1
}
$block = $src.Substring($startIdx, $endIdx - $startIdx)

# 把提取块包成函数：参数 $state / $runId / $MaxRestarts / $MaxRestartsCooldownMin
#   - 若块内 return（拦）→ 返回 'blocked'
#   - 若块后继续走到末尾（放行）→ 返回 'allowed'
#   用 6>&1 捕获 Write-Host 信息流来判断「是否走了 overdue 放行」
$fnSrc = @"
function Invoke-Judgement {
  param(`$state, `$runId, `$MaxRestarts, `$MaxRestartsCooldownMin)
  `$script:runId = `$runId
  `$script:lastMsg = ''
  try {
    `$out = & {
      ${block}
      'ALLOWED'
    } 6>&1
    `$msg = (`$out | Where-Object { `$_ -is [System.Management.Automation.InformationRecord] } | Out-String)
    `$script:lastMsg = `$msg
    if (`$out -contains 'ALLOWED') { return 'allowed' }
    return 'blocked'
  } catch {
    return ('error:' + `$_.Exception.Message)
  }
}
"@
Invoke-Expression $fnSrc

function New-State([string]$runId, [int]$restarts, [int]$runStart, [string]$lastAt) {
  return [pscustomobject]@{ runId = $runId; restarts = $restarts; runStartRestarts = $runStart; lastRestartAt = $lastAt }
}
$now = Get-Date
$cases = @(
  @{ name = 'quota full + last restart 40 min ago -> ALLOW (fallback)';       st = (New-State 'r1' 492 489 $now.AddMinutes(-40).ToString('o')); rid = 'r1'; max = 3; cd = 30; expect = 'allowed' },
  @{ name = 'quota full + last restart 5 min ago  -> BLOCK';                  st = (New-State 'r1' 492 489 $now.AddMinutes(-5).ToString('o'));  rid = 'r1'; max = 3; cd = 30; expect = 'blocked' },
  @{ name = 'quota NOT full (1 of 3) -> ALLOW';                              st = (New-State 'r1' 490 489 $now.AddMinutes(-40).ToString('o')); rid = 'r1'; max = 3; cd = 30; expect = 'allowed' },
  @{ name = 'quota full + fallback disabled (cd=0) -> BLOCK';                st = (New-State 'r1' 492 489 $now.AddMinutes(-40).ToString('o')); rid = 'r1'; max = 3; cd = 0;  expect = 'blocked' },
  @{ name = 'different runId (fresh loop instance) -> ALLOW (quota resets)'; st = (New-State 'other' 999 0 $now.AddMinutes(-40).ToString('o')); rid = 'r1'; max = 3; cd = 30; expect = 'allowed' },
  @{ name = 'quota full + lastRestartAt missing -> BLOCK (safe)';            st = (New-State 'r1' 492 489 $null);                                rid = 'r1'; max = 3; cd = 30; expect = 'blocked' },
  @{ name = 'quota full + boundary exactly 30 min -> ALLOW';                 st = (New-State 'r1' 492 489 $now.AddMinutes(-30.05).ToString('o')); rid = 'r1'; max = 3; cd = 30; expect = 'allowed' },
  @{ name = 'quota full + boundary 29.5 min -> BLOCK';                       st = (New-State 'r1' 492 489 $now.AddMinutes(-29.5).ToString('o'));  rid = 'r1'; max = 3; cd = 30; expect = 'blocked' }
)
foreach ($c in $cases) {
  $got = Invoke-Judgement $c.st $c.rid $c.max $c.cd
  if ($got -eq $c.expect) { Pass ($c.name + " -> $got") } else { Fail ($c.name + " -> got=$got expect=$($c.expect)") }
}

# 额外断言：overdue 放行时确实重置了 runStartRestarts（重新给额度）
$tmp = New-State 'r1' 492 489 $now.AddMinutes(-40).ToString('o')
$null = Invoke-Judgement $tmp 'r1' 3 30
# Invoke-Judgement 内的 $state 是同一对象引用（pscustomobject 传引用），overdue 分支会 Add-Member 重置 runStartRestarts
if ($tmp.runStartRestarts -eq 492) { Pass 'overdue resets runStartRestarts to current restarts (new quota round)' }
else { Fail ("overdue reset check: runStartRestarts=" + $tmp.runStartRestarts + " (expected 492)") }

# ── 3) 真机冒烟：-Status 只读调用 ────────────────────────────────────────
Write-Host ""
Write-Host "---- 3) live smoke (-Status, read-only) ----"
$out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $Guard -Status 2>&1 | Out-String
if ($LASTEXITCODE -eq 0 -and $out -match 'editor_sdk') { Pass '-Status runs OK' }
else { Fail ('-Status failed (exit ' + $LASTEXITCODE + ')') }
if ($out -match '最近重启') { Pass '-Status output has restart info' } else { Fail '-Status output missing restart info' }

Write-Host ""
Write-Host "========================================"
Write-Host ("RESULT: " + $(if ($fail -eq 0) { 'ALL PASS' } else { "FAILED ($fail)" }) + "  (pass=$ok fail=$fail)")
Write-Host "========================================"
exit $(if ($fail -eq 0) { 0 } else { 1 })
