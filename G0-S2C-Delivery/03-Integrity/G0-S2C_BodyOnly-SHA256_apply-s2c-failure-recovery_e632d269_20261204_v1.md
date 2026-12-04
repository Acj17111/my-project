# 附件 B：脚本正文（去除头部）SHA-256 校验材料

> 与《附件 A：脚本全文与 SHA-256 校验材料》配套。附件 A 给出**整文件**哈希；本附件给出**仅脚本正文**的哈希，供按「内容比对」口径核验。两者口径不同、并存，互不替代。

| 项目 | 内容 |
| --- | --- |
| 变更编号 | G0 / S2-C |
| 源文件 | `D:\workbuddy\2026-11-13-19-31-51\apply-s2c-failure-recovery.ps1` |
| 生成日期 | 2026-12-04 07:24 (GMT+8) |
| 附件版本 | v1 |

---

## 1. 哈希值

| 项目 | 值 |
| --- | --- |
| 哈希算法 | SHA-256 |
| **正文哈希（大写）** | `E632D2694F657528E9A07702CF09C2E73D34C5CE4B1681F67F345B47CF0FCD4B` |
| 正文哈希（小写） | `e632d2694f657528e9a07702cf09c2e73d34c5ce4b1681f67f345b47cf0fcd4b` |
| 正文字节数 | 10683 |
| 正文行数 | 305 行内容 + 末尾 1 个 LF |
| 被移除的头部字节数 | 457 |
| 对照：整文件哈希（附件 A） | `B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5` |
| 编码 / 换行 | UTF-8 无 BOM / LF |

---

## 2. 头部界定与剥离规则（关键）

**本文件没有 shebang、没有文件级注释头、也没有独立的元数据注释块**，第 1 行就是声明语句。因此「文件头部」在本文件中只能界定为**脚本开头的声明区**，具体剥离范围如下：

| 行号 | 内容 | 处理 |
| --- | --- | --- |
| 第 1 行 | `[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]` | 移除 |
| 第 2–11 行 | `param(` … `)` 参数默认值声明块 | 移除 |
| 第 12 行 | 空行（声明区与正文之间的分隔行） | 移除 |
| 第 13–317 行 | 脚本正文（语句、函数定义、注释、空行） | **保留并参与哈希** |

为避免人工数行产生分歧，采用下列**机器可复现的判定规则**：

1. 把文件按 LF 分行；
2. 自首行向下扫描，取第一个「去除首尾空白后等于 `)`」的行，作为参数声明块的闭合行；
3. 头部 = 首行至该闭合行（含）；随后跳过其后所有连续空行；
4. 剩余部分直到文件末尾即为「脚本正文」。

本文件命中结果：闭合行 = 第 11 行，跳过第 12 行空行，正文自第 13 行 `$ErrorActionPreference = 'Stop'` 起，至第 317 行 `exit 1` 结束。

---

## 3. 哈希算法与计算范围

**算法**：SHA-256（NIST FIPS 180-4），输出 256 bit，表示为 64 位十六进制字符串；与附件 A 使用同一算法，便于对照。

**输入**：按第 2 节规则剥离后，正文以 UTF-8（无 BOM）编码得到的 10683 个原始字节。

**计入范围**：
- 正文第 13–317 行的**全部字符**：语句、函数定义、参数、字符串、正则、缩进空格、行内空格；
- 正文内部的注释行（如 `# Pure preview: never invoke sc.exe and never write a report.`）——它们属于脚本正文，不是「文件头部注释块」，故**保留**；
- 正文内部的空行；
- 每一行的行尾 LF，以及文件末尾的那个 LF。

**不计入范围**：
- 第 1–11 行声明区、第 12 行分隔空行（共 457 字节）；
- BOM（源文件本就无 BOM）、行号、任何后加的标记、代码块围栏、说明文字。

**未做的规范化**（重要）：不 trim 行首行尾空白、不删除注释、不合并空行、不统一缩进、不转换换行、不重新编码、不按语义重排、不做 Unicode 归一化。正文是原文件按字节精确截取，不是重新排版后的文本。

**哈希对象**：是「剥离后正文的字节序列」，**不是**本附件文件本身，也**不是**附件第 6 节代码块被另存后产生的文件（另存时若编码或换行不同，哈希会变）。

---

## 4. 复现方法

Python 3（跨平台，与附件生成逻辑一致）：

```python
import hashlib
raw = open('apply-s2c-failure-recovery.ps1', 'rb').read().decode('utf-8')
lines = raw.split('\n')
close = next(i for i, l in enumerate(lines) if l.strip() == ')')
start = close + 1
while start < len(lines) and lines[start].strip() == '':
    start += 1
body = '\n'.join(lines[start:])
print(hashlib.sha256(body.encode('utf-8')).hexdigest().upper())
# 预期输出：E632D2694F657528E9A07702CF09C2E73D34C5CE4B1681F67F345B47CF0FCD4B
```

等价校验：把正文按字节写回临时文件后，用 `Get-FileHash -Algorithm SHA256` 或 `sha256sum` 计算，结果应为 `e632d2694f657528e9a07702cf09c2e73d34c5ce4b1681f67f345b47cf0fcd4b`。

---

## 5. 口径对照与歧义提示

| 口径 | 剥离内容 | SHA-256 |
| --- | --- | --- |
| 整文件（附件 A，主校验口径） | 无 | `B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5` |
| **脚本正文（本附件）** | 第 1–11 行声明区 + 第 12 行空行 | `E632D2694F657528E9A07702CF09C2E73D34C5CE4B1681F67F345B47CF0FCD4B` |
| 严格「仅注释型头部」口径 | 本文件无 shebang / 注释头 / 元数据注释块，剥离 0 字节 | `B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5`（与整文件相同） |

提示：若审批方把「头部」严格理解为 shebang、许可证注释头或元数据注释块，则本文件**没有可剥离内容**，应直接采用附件 A 的整文件哈希。本附件的正文口径把 `CmdletBinding` 属性与 `param` 声明区也视作头部，是一个**额外、明确且可复现**的口径。请在提交审批时注明采用的是哪一个，避免两个值被混用。

---

## 6. 正文全文（逐字转录，共 305 行内容）

```text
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

## 7. 声明

- 本附件仅为申请材料，生成过程**未执行该脚本、未调用 sc.exe、未修改服务配置或安全策略**。
- `sc.exe` 仍被安全策略拦截，S2-C 配置尚未生效，需管理员放行后另行执行。
- 附件 A 与附件 B 均为同一源文件的不同口径校验材料，源文件本身未被改动。