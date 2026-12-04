# 附件 A：脚本全文与 SHA-256 校验材料

> 配合《申请将 sc.exe 移出程序黑名单》一并提供，供安全策略审批与完整性核验使用。

| 项目 | 内容 |
| --- | --- |
| 变更编号 | G0 / S2-C（PostgreSQL 17 服务故障自动恢复策略配置） |
| 脚本文件 | `D:\workbuddy\2026-11-13-19-31-51\apply-s2c-failure-recovery.ps1` |
| 脚本用途 | 备份原故障恢复策略 → 配置 sc.exe failure postgresql-17 → 复核 → 失败自动回滚 |
| 生成日期 | 2026-12-04 07:16 (GMT+8) |
| 附件版本 | v1 |

---

## 1. 哈希值

| 项目 | 值 |
| --- | --- |
| 算法 | SHA-256 |
| SHA-256（大写，Get-FileHash 显示格式） | `B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5` |
| SHA-256（小写，sha256sum 格式） | `b04ca192d6535006e02f81a3b9dd998e3b007da8a5fa9cd79f6125e1a3d90da5` |
| 被校验对象 | **原 `.ps1` 文件的全部原始字节** |
| 文件字节数 | 11140 |
| 行数 | 317 行内容 + 末尾 1 个 LF（末尾换行会使部分编辑器把第 318 行显示为空行，非额外代码行） |
| 编码 | UTF-8，**无 BOM**（前 3 字节 `5B-43-6D` 即 `[Cm`） |
| 换行符 | LF，无 CRLF |
| 末尾字节 | `0x0A`（以单个 LF 结束） |

管理员可直接复核：

```powershell
(Get-FileHash -Algorithm SHA256 -LiteralPath 'D:\workbuddy\2026-11-13-19-31-51\apply-s2c-failure-recovery.ps1').Hash
# 预期输出：B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5
```

或 Git Bash / Linux：

```bash
sha256sum apply-s2c-failure-recovery.ps1
# 预期输出：b04ca192d6535006e02f81a3b9dd998e3b007da8a5fa9cd79f6125e1a3d90da5  apply-s2c-failure-recovery.ps1
```

两种工具的结果已交叉验证一致。

---

## 2. 哈希计算范围说明（请重点确认）

**结论：包含文件头部，覆盖整个文件，未做任何剥离或规范化。**

1. **计算对象**是磁盘上 `apply-s2c-failure-recovery.ps1` 的 11140 个原始字节，从第 1 个字节 `0x5B`（`[`）到最后一个字节 `0x0A`，一字不漏。不是对字符串、不是对代码块、也不是对本附件计算。
2. **「文件头部」已计入**。本文件无 BOM、无 shebang、无独立的许可证或版本头注释块；所谓头部即第 1 行 `[CmdletBinding(...)]` 及紧随的 `param(...)` 参数声明块，这些行**全部计入**哈希。
3. 同时计入的还有：所有注释行（含 `# Pure preview` 等）、空行、缩进空格、行尾 LF 以及文件末尾换行。**未做**去注释、去空行、去头部、统一换行、去 BOM、重新编码等任何处理。
4. **本附件第 4 节的代码块是逐字转录，仅供人工阅读**；哈希值不针对附件内容。若把代码块另存为 `.ps1` 再计算，只有在编码（UTF-8 无 BOM）与换行（LF）与原文件完全一致时才会得到同一哈希。注意：Windows PowerShell 5.1 的 `Set-Content -Encoding UTF8` 会写入 BOM，默认也可能产出 CRLF，二者都会使哈希改变。
5. **不提供「仅脚本内容（去掉头部）」口径的哈希**：本文件没有可剥离的头部注释块，剥离范围需另行约定；为避免审批时出现两个不同哈希产生歧义，本附件只给出上述唯一口径。
6. 脚本一旦有任何改动（含注释、空格、换行），哈希即失效，须重新计算并递增附件版本号。

---

## 3. 附件格式与命名规范

### 3.1 格式

| 项 | 规范 |
| --- | --- |
| 主格式 | **Markdown `.md`**，UTF-8 无 BOM、LF 换行、纯文本；便于邮件正文引用、代码评审与版本控制 |
| 归档格式 | 如需打印/归档，可另导出同名 `.pdf`，内容须与 `.md` 一致，并保留同一哈希前缀 |
| 原始脚本 | 以原文件名 `apply-s2c-failure-recovery.ps1` **单独随附，不改名、不重新编码**；管理员直接对它执行 `Get-FileHash` 校验。本附件不替代原文件 |
| 可选校验清单 | 同名 `.sha256` 文件，单行格式 `b04ca192d6535006e02f81a3b9dd998e3b007da8a5fa9cd79f6125e1a3d90da5  apply-s2c-failure-recovery.ps1`，兼容 `sha256sum -c` |
| 禁止项 | 不把脚本打包进压缩包、不改扩展名、不做 Base64 编码，以免绕过内容检查或产生二次哈希歧义 |

### 3.2 命名规范

```
<变更编号>_<材料类型>_<脚本名去扩展名>_<SHA256前8位>_<YYYYMMDD>_v<版本号>.<扩展名>
```

| 字段 | 含义 | 本例 |
| --- | --- | --- |
| 变更编号 | 项目/变更标识，连字符分隔 | `G0-S2C` |
| 材料类型 | 材料用途，连字符分隔 | `ScriptFullText-SHA256` |
| 脚本名去扩展名 | 原脚本文件名去掉 `.ps1` | `apply-s2c-failure-recovery` |
| SHA256 前 8 位 | 小写，一眼识别对应版本 | `b04ca192` |
| YYYYMMDD | 生成日期 | `20261204` |
| 版本号 | `v1` 起 | `v1` |

**本附件实际文件名：**

```
G0-S2C_ScriptFullText-SHA256_apply-s2c-failure-recovery_b04ca192_20261204_v1.md
```

约束：仅使用 ASCII 字母、数字、连字符与下划线，不含空格与中文（避免邮件网关或跨平台转码）；总长控制在 100 字符内（规避 Windows 260 字符路径限制）；脚本或附件内容任一变更即递增版本号并更新哈希前缀，**哈希前缀不同即视为不同材料**，不得复用旧版申请。

---

## 4. 脚本全文（逐字转录，共 317 行）

```powershell
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [string]$ServiceName = 'postgresql-17',
    [int]$ResetSeconds = 86400,
    [string]$Actions = 'restart/5000/restart/10000/restart/30000',
    [string]$BackupDir = 'D:\workbuddy\2026-11-13-19-31-51',
    [string]$ReportPath = 'D:\workbuddy\2026-11-13-19-31-51\S2-C-failure-recovery-result.json',
    [switch]$Apply,
    [switch]$VerifyOnly,
    [string]$RollbackFile = ''
)

$ErrorActionPreference = 'Stop'
$ScExePath = Join-Path $env:WINDIR 'System32\sc.exe'

function Write-Line {
    param([string]$Text)
    Write-Host $Text
}

function Test-Administrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Invoke-Sc {
    param([string[]]$ScArguments)

    $previous = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $raw = & $ScExePath @ScArguments 2>&1
        $exitCode = $LASTEXITCODE
        $text = ($raw | ForEach-Object { $_.ToString() }) -join "`n"
        return [pscustomobject]@{
            ExitCode = $exitCode
            Output = $text
        }
    } finally {
        $ErrorActionPreference = $previous
    }
}

function Get-FailureRecovery {
    $result = Invoke-Sc -ScArguments @('qfailure', $ServiceName)
    if ($result.ExitCode -ne 0) {
        throw "sc.exe qfailure failed (exit $($result.ExitCode)): $($result.Output)"
    }

    $reset = $null
    $resetMatch = [regex]::Match($result.Output, '(?im)^\s*RESET_PERIOD[^0-9]*(\d+)')
    if (-not $resetMatch.Success) {
        $resetMatch = [regex]::Match($result.Output, '(?i)(?:reset|period)[^0-9]{0,40}(\d+)')
    }
    if ($resetMatch.Success) {
        $reset = [int]$resetMatch.Groups[1].Value
    }

    $actionMatches = [regex]::Matches(
        $result.Output,
        '(?i)(RESTART|REBOOT|RUN|NONE)\s*--\s*(?:Delay|延迟|延遲)\s*=\s*(\d+)\s*(?:milliseconds|毫秒|ms)?'
    )
    if ($actionMatches.Count -eq 0) {
        $actionMatches = [regex]::Matches(
            $result.Output,
            '(?i)(?:Delay|延迟|延遲)\s*=\s*(\d+)\s*(?:milliseconds|毫秒|ms)?'
        )
        $kinds = @()
        $delays = @()
        foreach ($m in $actionMatches) {
            $kinds += 'UNKNOWN'
            $delays += [int]$m.Groups[1].Value
        }
    } else {
        $kinds = @()
        $delays = @()
        foreach ($m in $actionMatches) {
            $kinds += $m.Groups[1].Value.ToUpperInvariant()
            $delays += [int]$m.Groups[2].Value
        }
    }

    $restorable = $false
    $reason = ''
    $rollbackActions = ''
    if ($null -eq $reset) {
        $reason = 'Original reset period could not be parsed; manual rollback is required from the saved raw output.'
    } elseif ($delays.Count -eq 0) {
        $reason = 'No original failure actions were parsed; manual rollback is required from the saved raw output.'
    } elseif (@($kinds | Where-Object { $_ -notin @('RESTART', 'UNKNOWN') }).Count -gt 0) {
        $reason = 'Original recovery contains a non-RESTART action; automatic rollback is intentionally disabled.'
    } else {
        $restorable = $true
        $rollbackActions = (($delays | ForEach-Object { 'restart/' + $_ }) -join '/')
    }

    return [pscustomobject]@{
        ServiceName = $ServiceName
        CapturedAt = (Get-Date).ToString('o')
        Raw = $result.Output
        ExitCode = $result.ExitCode
        ResetPeriod = $reset
        ActionKinds = $kinds
        Delays = $delays
        Restorable = $restorable
        RollbackActions = $rollbackActions
        Reason = $reason
    }
}

function Save-Json {
    param([object]$Value, [string]$Path)
    $dir = Split-Path -Parent $Path
    if ($dir -and -not (Test-Path -LiteralPath $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
    $Value | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $Path -Encoding UTF8
}

function Test-ExpectedRecovery {
    param([string]$Raw)

    $hasReset = [bool]([regex]::IsMatch($Raw, '(?m)\b' + [regex]::Escape([string]$ResetSeconds) + '\b'))
    $expectedDelays = @([regex]::Matches($Actions, 'restart/(\d+)') | ForEach-Object { [int]$_.Groups[1].Value })
    $delayMatches = [regex]::Matches(
        $Raw,
        '(?i)(?:Delay|延迟|延遲)\s*=\s*(\d+)\s*(?:milliseconds|毫秒|ms)?'
    )
    $actualDelays = @($delayMatches | ForEach-Object { [int]$_.Groups[1].Value })

    $delayOk = $false
    if ($actualDelays.Count -ge $expectedDelays.Count) {
        $tail = @($actualDelays | Select-Object -Last $expectedDelays.Count)
        $delayOk = (($tail -join ',') -eq ($expectedDelays -join ','))
    }

    return [pscustomobject]@{
        ResetVisible = $hasReset
        ExpectedDelays = $expectedDelays
        ActualDelays = $actualDelays
        DelaysMatched = $delayOk
        Passed = ($hasReset -and $delayOk)
    }
}

# Pure preview: never invoke sc.exe and never write a report.
if ($WhatIfPreference) {
    Write-Line '[WHATIF] S2-C failure recovery configuration preview'
    Write-Line ("Service      : " + $ServiceName)
    Write-Line ("Target reset : " + $ResetSeconds)
    Write-Line ("Target actions: " + $Actions)
    Write-Line '[WHATIF] Would query current policy with: sc.exe qfailure <service>'
    Write-Line '[WHATIF] Would save the original policy to a timestamped JSON backup.'
    Write-Line '[WHATIF] Would apply: sc.exe failure <service> reset= <seconds> actions= <actions>'
    Write-Line '[WHATIF] Would re-query and verify reset period and three restart delays.'
    Write-Line '[WHATIF] Would roll back to the captured original policy if application or verification fails.'
    Write-Line '[WHATIF] No external command is invoked and no file is written.'
    return
}

if (-not (Test-Path -LiteralPath $ScExePath -PathType Leaf)) {
    throw "sc.exe not found: $ScExePath"
}

$service = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'" -ErrorAction SilentlyContinue
if (-not $service) {
    throw "Service not found: $ServiceName"
}
Write-Line ("SERVICE=" + $service.State + "/" + $service.StartMode + " PID=" + $service.ProcessId)

if ($VerifyOnly) {
    Write-Line '=== VERIFY ONLY ==='
    $current = Get-FailureRecovery
    Write-Line $current.Raw
    $verification = Test-ExpectedRecovery -Raw $current.Raw
    Write-Line ("RESET_VISIBLE=" + $verification.ResetVisible)
    Write-Line ("DELAYS_MATCHED=" + $verification.DelaysMatched)
    if ($verification.Passed) {
        Write-Line 'VERIFY=PASS'
        exit 0
    }
    Write-Line 'VERIFY=FAIL'
    exit 1
}

if (-not [string]::IsNullOrWhiteSpace($RollbackFile)) {
    if (-not (Test-Path -LiteralPath $RollbackFile -PathType Leaf)) {
        throw "Rollback file not found: $RollbackFile"
    }
    if (-not (Test-Administrator)) {
        throw 'Rollback requires an elevated Administrator PowerShell session.'
    }
    $backup = Get-Content -LiteralPath $RollbackFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $backup.Restorable) {
        throw "Backup is not automatically restorable: $($backup.Reason)"
    }
    $restore = Invoke-Sc -ScArguments @(
        'failure', $ServiceName,
        'reset=', [string]$backup.ResetPeriod,
        'actions=', [string]$backup.RollbackActions
    )
    Write-Line $restore.Output
    Write-Line ("ROLLBACK_EXIT=" + $restore.ExitCode)
    $after = Get-FailureRecovery
    Write-Line '=== POLICY AFTER ROLLBACK ==='
    Write-Line $after.Raw
    exit $restore.ExitCode
}

if (-not $Apply) {
    Write-Line 'No action selected. Use one of:'
    Write-Line '  -WhatIf                 Pure preview (no sc.exe, no file writes)'
    Write-Line '  -VerifyOnly             Read-only policy verification'
    Write-Line '  -Apply                  Capture backup, configure S2-C, verify, auto-rollback on failure'
    Write-Line '  -RollbackFile <path>    Restore a previously saved JSON backup'
    exit 0
}

if (-not (Test-Administrator)) {
    throw 'Applying S2-C requires an elevated Administrator PowerShell session.'
}
if ($service.StartMode -ne 'Auto') {
    throw "Refusing S2-C: service StartMode is $($service.StartMode), expected Auto."
}
if ($service.State -ne 'Running') {
    throw "Refusing S2-C: service State is $($service.State), expected Running."
}

$original = Get-FailureRecovery
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupPath = Join-Path $BackupDir ("postgresql-17-qfailure-before-$stamp.json")
Save-Json -Value $original -Path $backupPath
Write-Line ("BACKUP_FILE=" + $backupPath)
Write-Line ("ORIGINAL_RESTORABLE=" + $original.Restorable)
if (-not $original.Restorable) {
    Write-Line ("ORIGINAL_RESTORE_NOTE=" + $original.Reason)
}

$apply = Invoke-Sc -ScArguments @(
    'failure', $ServiceName,
    'reset=', [string]$ResetSeconds,
    'actions=', $Actions
)
Write-Line $apply.Output
Write-Line ("APPLY_EXIT=" + $apply.ExitCode)

$after = Get-FailureRecovery
$verification = Test-ExpectedRecovery -Raw $after.Raw
$rollbackAttempted = $false
$rollbackExit = $null
$rollbackOutput = ''

if ($apply.ExitCode -ne 0 -or -not $verification.Passed) {
    $failureReason = if ($apply.ExitCode -ne 0) {
        "sc.exe failure exit $($apply.ExitCode)"
    } else {
        'post-apply verification failed'
    }
    Write-Line ("FAILURE_REASON=" + $failureReason)

    if ($original.Restorable) {
        $rollbackAttempted = $true
        $rollback = Invoke-Sc -ScArguments @(
            'failure', $ServiceName,
            'reset=', [string]$original.ResetPeriod,
            'actions=', [string]$original.RollbackActions
        )
        $rollbackExit = $rollback.ExitCode
        $rollbackOutput = $rollback.Output
        Write-Line $rollbackOutput
        Write-Line ("ROLLBACK_EXIT=" + $rollbackExit)
    } else {
        Write-Line 'AUTO_ROLLBACK_UNAVAILABLE=manual restore required from backup raw output'
    }
}

Write-Line '=== POLICY AFTER APPLY ==='
Write-Line $after.Raw

$result = [ordered]@{
    GeneratedAt = (Get-Date).ToString('o')
    ServiceName = $ServiceName
    Requested = [pscustomobject]@{
        ResetSeconds = $ResetSeconds
        Actions = $Actions
    }
    Service = [pscustomobject]@{
        State = [string]$service.State
        StartMode = [string]$service.StartMode
        StartName = [string]$service.StartName
        ProcessId = [int]$service.ProcessId
        PathName = [string]$service.PathName
    }
    BackupFile = $backupPath
    Original = $original
    Apply = [pscustomobject]@{
        ExitCode = $apply.ExitCode
        Output = $apply.Output
    }
    Verification = $verification
    Rollback = [pscustomobject]@{
        Attempted = $rollbackAttempted
        ExitCode = $rollbackExit
        Output = $rollbackOutput
    }
    Passed = ($apply.ExitCode -eq 0 -and $verification.Passed)
}
Save-Json -Value $result -Path $ReportPath
Write-Line ("REPORT=" + $ReportPath)

if ($result.Passed) {
    Write-Line '=== S2-C RESULT: PASSED ==='
    exit 0
}
Write-Line '=== S2-C RESULT: FAILED ==='
exit 1
```

---

## 5. 声明

- 本附件仅为申请材料，生成过程**未执行该脚本、未调用 sc.exe、未修改服务配置或安全策略**。
- `sc.exe` 目前仍被安全策略拦截（PROGRAM BLOCKED BY SECURITY POLICY），S2-C 配置尚未生效，需管理员放行后另行执行。
- 如需补充操作日志、执行时间窗口或变更审批单，可随时提供。