# -*- coding: utf-8 -*-
<#
.SYNOPSIS
    一键推送本仓库到 GitHub（建 Private 仓库 + 推送 544 条提交 + 触发 CI）

.DESCRIPTION
    令牌不进入对话、不写死在脚本里。运行时从剪贴板读取。
    全程输出执行日志，令牌只显示长度和前 4 位，不泄露完整内容。

.USAGE
    1. 在 GitHub 页面点「复制」拿到 PAT（需 repo 权限）
    2. PowerShell 里执行：
         powershell -ExecutionPolicy Bypass -File D:\workbuddy\2026-11-13-19-31-51\scripts\_oneoff\push_to_github.ps1
    3. 看到 "ALL DONE" 即完成。把输出整段贴回对话（不含令牌）
#>

$ErrorActionPreference = 'Continue'
$RepoSrcDir = 'D:\workbuddy\2026-11-13-19-31-51'
$GhExe      = 'C:\Program Files\GitHub CLI\gh.exe'
$RepoName   = 'workbuddy-2026-11-13-19-31-51'

function Step($n, $msg) {
    Write-Host ''
    Write-Host ("=== [" + $n + "/7] " + $msg + " ===") -ForegroundColor Cyan
}
function Ok($msg)   { Write-Host ("  [OK] " + $msg) -ForegroundColor Green }
function Bad($msg)  { Write-Host ("  [FAIL] " + $msg) -ForegroundColor Red }
function Info($msg) { Write-Host ("  " + $msg) -ForegroundColor Gray }

Write-Host 'GitHub push helper' -ForegroundColor White
Write-Host ('Repo: ' + $RepoSrcDir) -ForegroundColor Gray

# ---------- 前置检查 ----------
if (-not (Test-Path $GhExe)) { Bad "gh.exe not found at $GhExe"; exit 1 }
if (-not (Test-Path (Join-Path $RepoSrcDir '.git'))) { Bad "not a git repo: $RepoSrcDir"; exit 1 }

# ---------- 1. 清代理并读剪贴板 ----------
Step 1 'Read token from clipboard'
$env:HTTP_PROXY=''; $env:HTTPS_PROXY=''; $env:ALL_PROXY=''
$env:http_proxy=''; $env:https_proxy=''; $env:all_proxy=''

$raw = Get-Clipboard -Raw -ErrorAction SilentlyContinue
if ([string]::IsNullOrWhiteSpace($raw)) { Bad 'clipboard is empty - copy your PAT first'; exit 2 }
$token = ($raw -replace '[\s\r\n]', '').Trim()

if ($token -match '^(ghp_|github_pat_)') {
    Ok ("token prefix ok, length=" + $token.Length)
} elseif ($token.Length -eq 36 -and $token -match '^[A-Za-z0-9]+$') {
    $token = 'ghp_' + $token
    Ok ("token had no prefix, prepended ghp_ , length=" + $token.Length)
} elseif ($token.Length -eq 40 -and $token -match '^[A-Za-z0-9]+$') {
    $token = 'ghp_' + $token.Substring(4)
    Ok ("token normalized, length=" + $token.Length)
} else {
    Bad ("clipboard is not a token. length=" + $token.Length + " head=" + $token.Substring(0,[Math]::Min(10,$token.Length)))
    exit 3
}

# ---------- 2. 认证 ----------
Step 2 'Authenticate gh with token'
$tokenFile = Join-Path $env:TEMP 'gh_pat_tmp.txt'
[System.IO.File]::WriteAllText($tokenFile, $token, (New-Object System.Text.UTF8Encoding($false)))
try {
    $out = & $GhExe auth login --hostname github.com --git-protocol https --with-token < $tokenFile 2>&1
    Info ($out | Out-String).Trim()
} finally {
    Remove-Item $tokenFile -Force -ErrorAction SilentlyContinue
}
$st = & $GhExe auth status 2>&1 | Out-String
if ($st -match 'Logged in to github.com') { Ok 'authenticated' } else { Bad 'auth failed'; Info $st; exit 4 }

# ---------- 3. 账户身份 ----------
Step 3 'Identify account'
$me = & $GhExe api user --jq '.login' 2>&1
if ($LASTEXITCODE -ne 0) { Bad 'cannot query account'; Info ($me | Out-String); exit 5 }
$me = ($me | Out-String).Trim()
Ok ("account = " + $me)

# ---------- 4. git 凭据 ----------
Step 4 'Wire git to use gh credentials'
& $GhExe auth setup-git 2>&1 | Out-Null
$h = (& git config --get credential.https://github.com.helper 2>&1 | Out-String).Trim()
Ok ("credential.helper for github.com = " + $h)

# ---------- 5. 仓库 ----------
Step 5 'Create repository (private)'
$exist = & $GhExe repo view "$me/$RepoName" --json name 2>&1
if ($LASTEXITCODE -eq 0) {
    Ok ("repo already exists: " + $me + "/" + $RepoName)
} else {
    $created = & $GhExe repo create $RepoName --private --description 'WorkBuddy project' 2>&1
    Info ($created | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) { Bad 'repo create failed'; exit 6 }
    Ok ("created: " + $me + "/" + $RepoName)
}

# ---------- 6. 推送 ----------
Step 6 'Push master'
Push-Location $RepoSrcDir
try {
    & git remote remove origin 2>&1 | Out-Null
    & git remote add origin ("https://github.com/" + $me + "/" + $RepoName + ".git") 2>&1 | Out-Null
    Ok ("remote = " + (& git remote get-url origin))
    $cnt = (& git rev-list --count HEAD | Out-String).Trim()
    Info ("commits to push = " + $cnt)
    $pushOut = & git push -u origin master 2>&1
    $pushCode = $LASTEXITCODE
    Info ($pushOut | Out-String).Trim()
    if ($pushCode -ne 0) { Bad ("push failed, exit=" + $pushCode); exit 7 }
    Ok 'push succeeded'
} finally { Pop-Location }

# ---------- 7. CI ----------
Step 7 'Check GitHub Actions'
Start-Sleep -Seconds 8
$runs = & $GhExe run list --repo "$me/$RepoName" --limit 5 2>&1
Info ($runs | Out-String).Trim()
if (($runs | Out-String) -match 'eol') { Ok 'workflow eol triggered' } else { Info 'no eol run yet (may take a few seconds)' }

Write-Host ''
Write-Host 'ALL DONE' -ForegroundColor Green
Write-Host ('Repo URL: https://github.com/' + $me + '/' + $RepoName) -ForegroundColor White
Write-Host 'IMPORTANT: revoke this PAT at https://github.com/settings/tokens after push' -ForegroundColor Yellow
