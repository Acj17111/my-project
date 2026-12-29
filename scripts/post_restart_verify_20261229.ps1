# post_restart_verify_20261229.ps1
# Post-WorkBuddy-restart verification (2026-12-29).
# Steps:
#   1) probe editor_sdk via node scripts/check_editor_sdk.mjs
#   2) show editor_sdk / WorkBuddy-app PIDs (expect new PIDs after restart)
#   3) show guard -Loop process + logs/editor-sdk-guard-state.json (runId generation)
#   4) if guard -Loop is gone (or runId still old b2c9b266) -> with -FixGuard start a new -Loop
#   5) try converting 1 doc (docs/48屏与API对照表_阶段0_20261204_v1.md) to confirm md2docx_batch works
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\post_restart_verify_20261229.ps1
#   powershell ... -FixGuard
#
# Side effects declaration:
#   WARNING: partially side-effecting.
#   - With -FixGuard: Start-Process starts a new guard -Loop (guard_editor_sdk.ps1 -Loop -Restart -Probe).
#   - Step 4 runs md2docx_batch.py --no-cache on 1 doc (docs/48屏与API对照表_阶段0_20261204_v1.md):
#     FORCE re-converts (bypasses the md2docx cache) -> rewrites docs/48屏与API对照表_阶段0_20261204_v1.docx,
#     output/md2docx/48屏与API对照表_阶段0_20261204_v1.html and D:\cache\md2docx_cache.json.
#     NOTE: the .docx is git-tracked, so each run leaves a modified docx in the working tree
#     (git diff shows it; commit or `git checkout -- <docx>` to discard).
#   - Without -FixGuard and without step 4 succeeding: read-only (probes + process list only).
#   Scope: local editor_sdk / WorkBuddy-app processes, scripts/guard_editor_sdk.ps1, 1 sample doc
#     under docs/ (48屏与API对照表_阶段0_20261204_v1); does not touch docs/*.md or data/.
#   Restore: git checkout -- docs/48屏与API对照表_阶段0_20261204_v1.docx output/md2docx/48屏与API对照表_阶段0_20261204_v1.html
#     (if step 4 changed them); stop the guard process if started (Stop-Process -Id <pid>).
param(
  [switch]$FixGuard,
  [string]$Root = 'D:\workbuddy\2026-11-13-19-31-51'
)
$ErrorActionPreference = 'Continue'
$ok = 0; $fail = 0
function Pass($m) { Write-Host "[PASS] $m"; $script:ok++ }
function Fail($m) { Write-Host "[FAIL] $m"; $script:fail++ }

# PowerShell 里 `python` 会解析到 WindowsApps 占位符（exit 9009），必须显式给绝对路径。
$PyExe = $null
$cand = @(
  'C:\Users\Administrator\.workbuddy\binaries\python\versions\3.13.12\python.exe',
  (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python313\python.exe'),
  'C:\Users\Administrator\AppData\Local\Programs\Python\Python313\python.exe'
)
foreach ($c in $cand) { if ($c -and (Test-Path $c)) { $PyExe = $c; break } }
if (-not $PyExe) {
  $w = (& where.exe python 2>$null | Select-Object -First 1)
  if ($w -and ($w -notmatch 'WindowsApps')) { $PyExe = $w }
}
if ($PyExe) { Write-Host ("python = " + $PyExe) } else { Write-Host "python not found (will fail step 4)" }

Write-Host "=== 1) editor_sdk probe ==="
# 用退出码判断（成功=0 / 失败=1），避免 PowerShell 控制台 GBK 下中文字符串匹配不可靠。
try {
  $probeOut = & node (Join-Path $Root 'scripts\check_editor_sdk.mjs') 2>&1 | Out-String
  $probeCode = $LASTEXITCODE
  if ($probeCode -eq 0) { Pass 'probe ok (exit 0)' }
  else { Fail ('probe failed (exit ' + $probeCode + '): ' + (($probeOut.Trim() -split "\r?\n" | Select-Object -Last 1))) }
} catch { Fail ('probe threw: ' + $_.Exception.Message) }

Write-Host ""
Write-Host "=== 2) process generation ==="
$ed = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'editor_sdk.exe' } | Select-Object -First 1
if ($ed) { Write-Host ("editor_sdk PID={0} Created={1}" -f $ed.ProcessId, $ed.CreationDate) } else { Write-Host "editor_sdk NOT FOUND" }
$wb = Get-CimInstance Win32_Process -Filter "Name='WorkBuddy-app.exe'" | Sort-Object CreationDate | Select-Object -First 1
if ($wb) { Write-Host ("WorkBuddy-app PID={0} Created={1}" -f $wb.ProcessId, $wb.CreationDate) } else { Write-Host "WorkBuddy-app NOT FOUND" }

Write-Host ""
Write-Host "=== 3) guard -Loop state ==="
$guards = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*guard_editor_sdk*' -and $_.CommandLine -like '*-Loop*' }
$statePath = Join-Path $Root 'logs\editor-sdk-guard-state.json'
$state = $null
if (Test-Path $statePath) {
  try { $state = (Get-Content $statePath -Raw | ConvertFrom-Json) } catch { $state = $null }
}
if ($guards) {
  foreach ($g in $guards) { Write-Host ("guard -Loop PID={0} Created={1}" -f $g.ProcessId, $g.CreationDate) }
  if ($state) { Write-Host ("state: runId={0} restarts={1} runStartRestarts={2} lastRestartAt={3}" -f $state.runId, $state.restarts, $state.runStartRestarts, $state.lastRestartAt) }
  if ($state -and ($state.runId -eq 'b2c9b266')) {
    Write-Host "note: guard runId is still the OLD value b2c9b266 (MaxRestarts quota likely exhausted) -> re-run with -FixGuard"
  } else {
    Pass "guard runId generation changed"
  }
} else {
  Write-Host "guard -Loop not running (may have been closed with WorkBuddy)"
  if ($FixGuard) {
    Write-Host "-> starting new guard -Loop ..."
    Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',(Join-Path $Root 'scripts\guard_editor_sdk.ps1'),'-Loop','-Restart','-Probe','-IntervalSec','60' -WindowStyle Hidden
    Start-Sleep -Seconds 3
    $g2 = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*guard_editor_sdk*' -and $_.CommandLine -like '*-Loop*' } | Select-Object -First 1
    if ($g2) { Pass ("guard -Loop started PID={0}" -f $g2.ProcessId) } else { Fail "guard -Loop failed to start" }
  } else {
    Write-Host "(no -FixGuard given; nothing started)"
  }
}

Write-Host ""
Write-Host "=== 4) convert 1 sample md ==="
# 用临时 python 脚本判定（避免 PowerShell 捕获中文输出时的编码/解析问题）。
# 注意：1) 不用 $env:TEMP（沙箱里可能为空）→ 放 $Root 下；
#       2) 不调 Remove-Item（触 safe-delete wrapper 的 missing path operand）→ 留着，下次覆盖；
#       3) 不靠 PS 传中文路径（PS→python 的中文参数编码不可靠）→ python 自己在 docs/ 里 glob；
#       4) 结果写 ASCII 文件再读（避开 PS 捕获 stdout 的编码坑）。
$tmpPy = Join-Path $Root '.tmp_prv_convert_check.py'
$resFile = Join-Path $Root '.tmp_prv_convert_check.txt'
$pySrc = @'
import sys, subprocess, glob, os
root = sys.argv[1]
res = sys.argv[2]
mds = sorted(glob.glob(os.path.join(root, "docs", "*.md")))
# 选一个非空且存在 docx 的 md（优先固定名）
pick = None
for m in mds:
    if os.path.basename(m).startswith("48"):
        pick = m
        break
if pick is None:
    pick = mds[0]
r = subprocess.run([sys.executable, os.path.join(root, "scripts", "md2docx_batch.py"), "--no-cache", pick],
                   capture_output=True, text=True, encoding="utf-8", errors="replace")
out = (r.stdout or "") + (r.stderr or "")
bad = ("\u8f6c\u6362\u5931\u8d25" in out) or ("convert_doc" in out and "\u5931\u8d25" in out)
with open(res, "w", encoding="utf-8") as f:
    f.write(("RESULT_%s rc=%d md=%s" % ("OK" if not bad else "FAILED", r.returncode, os.path.basename(pick))))
'@
Set-Content -Path $tmpPy -Value $pySrc -Encoding UTF8
if ($PyExe) { & $PyExe $tmpPy $Root $resFile 2>&1 | Out-Null }
else { Write-Host "python not found; step 4 skipped" }
$pyRes = if (Test-Path $resFile) { (Get-Content $resFile -Raw).Trim() } else { 'RESULT_FAILED no-result-file' }
if ($pyRes -match 'RESULT_OK') { Pass ("sample convert: " + $pyRes) }
else { Fail ("sample convert: " + $pyRes) }

Write-Host ""
Write-Host ("=== SUMMARY PASS={0} FAIL={1} ===" -f $ok, $fail)
if ($fail -eq 0) { Write-Host "OK: post-restart state looks fine; continue remaining conversions." }
else { Write-Host "NOT OK: $fail check(s) failed - handle above FAIL lines first." }
exit $fail
