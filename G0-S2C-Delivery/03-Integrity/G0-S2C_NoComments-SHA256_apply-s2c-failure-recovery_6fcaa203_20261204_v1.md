# 附件 C：去注释正文 SHA-256 校验材料

> 与附件 A（整文件哈希）、附件 B（正文哈希）配套。本附件按「只保留第 13 行之后的内容，并去除其中的注释」口径重算。

| 项目 | 内容 |
| --- | --- |
| 变更编号 | G0 / S2-C |
| 源文件 | `D:\workbuddy\2026-11-13-19-31-51\apply-s2c-failure-recovery.ps1` |
| 生成日期 | 2026-12-04 07:28 (GMT+8) |
| 附件版本 | v1 |
| 源文件状态 | 未改动 |

---

## 1. 先回答：第 13 行本身是否保留

**主口径 C1：保留第 13 行**，即取第 13–317 行。

理由：
1. 附件 B 已把「脚本正文」界定为第 13–317 行；本次要求是在该正文上「去除其中的注释」，「其中」即指这段正文，边界保持一致。
2. 第 13 行 `$ErrorActionPreference = 'Stop'` 是第一条可执行语句，属于正文而非头部；移除它会让结果不再是完整可运行的正文片段。
3. 中文「第 13 行之后」存在「含 / 不含第 13 行」两种读法，故本附件明确采用「含」，并在第 5 节给出「不含」的对照值 C2，避免审批时混用。

---

## 2. 哈希值（主口径 C1）

| 项目 | 值 |
| --- | --- |
| 哈希算法 | SHA-256 |
| **去注释正文哈希（大写）** | `6FCAA2034CB4217653730E9B608C0D12B322D08E704FFB75638DA22A85C326A6` |
| 去注释正文哈希（小写） | `6fcaa2034cb4217653730e9b608c0d12b322d08e704ffb75638da22a85c326a6` |
| 处理后字节数 | 10621 |
| 处理后行数 | 304 行内容 + 末尾 1 个 LF |
| 被移除的注释 | 1 行（原第 147 行），连同其 LF 共 62 字节 |
| 被移除的头部 | 第 1–12 行，共 457 字节 |
| 对照：附件 B（正文、含注释） | `E632D2694F657528E9A07702CF09C2E73D34C5CE4B1681F67F345B47CF0FCD4B` |
| 对照：附件 A（整文件） | `B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5` |

---

## 3. 具体处理规则

### 3.1 行范围

- 起点：**第 13 行（含）** = `$ErrorActionPreference = 'Stop'`
- 终点：第 317 行 = `exit 1`
- 第 1–12 行（`[CmdletBinding]` 属性、`param` 声明块、分隔空行）全部移除，与附件 B 一致。

### 3.2 去除注释

- **整行注释**：去除行首空白后以 `#` 开头的行，**整行删除并连同该行 LF 一起移除，不留占位空行**。
- **块注释** `<# … #>`：若存在则删除（本文件 0 处）。
- **行尾注释**：若存在，删除 `#` 起至行尾的内容（本文件 0 处）。
- **字符串内的 `#`**：出现在引号内的 `#` 不是注释，不删除（本文件 0 处）。
- **扫描结论**：全文仅 1 处 `#`，即原第 147 行 `# Pure preview: never invoke sc.exe and never write a report.`，为整行注释；无块注释标记（`<#` / `#>` 均 0 处）、无行尾注释、无字符串内 `#`。因此本次变换**等价于只删除这 1 行**。

### 3.3 未做的规范化

- 不 trim 行首或行尾空白（判定注释时的 `lstrip()` 仅用于判断，不写回）；
- 不删除或合并正文内的空行、不统一缩进、不重排语句；
- 不转换换行（保持 LF）、不重新编码（UTF-8 无 BOM）、不做 Unicode 归一化；
- 保留文件末尾 LF；不添加行号、围栏、标记或任何额外字符。

---

## 4. 计算范围

- **算法**：SHA-256（NIST FIPS 180-4），256 bit / 64 位十六进制；与附件 A、B 同算法。
- **输入**：按第 3 节规则处理后，以 UTF-8 无 BOM 编码得到的 10621 个原始字节。
- **计入**：第 13–317 行中除第 147 行外的全部字符 —— 语句、函数定义、参数、字符串、正则、缩进空格、行内空格、正文内空行、每行 LF、末尾 LF。
- **不计入**：第 1–12 行头部、第 147 行注释及其 LF、BOM、行号、代码块围栏、本附件的说明文字。
- **哈希对象**：处理后正文的字节序列；**不是**本附件文件本身，也**不是**第 7 节代码块另存后产生的文件（另存时编码/换行不同会得到不同值）。

---

## 5. 四种口径对照

| 口径 | 行范围 | 注释处理 | SHA-256 |
| --- | --- | --- | --- |
| A 整文件（附件 A） | 第 1–317 行 | 保留 | `B04CA192D6535006E02F81A3B9DD998E3B007DA8A5FA9CD79F6125E1A3D90DA5` |
| B 正文（附件 B） | 第 13–317 行 | 保留 | `E632D2694F657528E9A07702CF09C2E73D34C5CE4B1681F67F345B47CF0FCD4B` |
| **C1 去注释正文（本附件主口径）** | **第 13–317 行（含第 13 行）** | **删除第 147 行** | `6FCAA2034CB4217653730E9B608C0D12B322D08E704FFB75638DA22A85C326A6` |
| C2 去注释正文（不含第 13 行） | 第 14–317 行 | 删除第 147 行 | `D929086FC183220960533FC4B36E6AECD61B48A43EC410D71C77B01627CA2899` |

C2 说明：若按字面把「第 13 行之后」理解为严格大于 13，则第 13 行也被移除，哈希为 `D929086FC183220960533FC4B36E6AECD61B48A43EC410D71C77B01627CA2899`（303 行 / 10589 字节）。该行是首条可执行语句，移除后片段不再完整，故仅作对照，不作为提交值。

---

## 6. 复现方法

Python 3（与附件生成逻辑一致）：

```python
import hashlib
raw = open('apply-s2c-failure-recovery.ps1', 'rb').read().decode('utf-8')
lines = raw.split('\n')
keep = lines[12:]                      # 第 13 行起，含第 13 行
keep = [l for l in keep if not l.lstrip().startswith('#')]
body = '\n'.join(keep)
print(hashlib.sha256(body.encode('utf-8')).hexdigest().upper())
# 预期输出：6FCAA2034CB4217653730E9B608C0D12B322D08E704FFB75638DA22A85C326A6
```

C2 只需把 `lines[12:]` 改为 `lines[13:]`。等价校验：把 body 按字节写回临时文件后用 `sha256sum` / `Get-FileHash -Algorithm SHA256` 计算，结果应为 `6fcaa2034cb4217653730e9b608c0d12b322d08e704ffb75638da22a85c326a6`。

---

## 7. 处理后的正文全文（逐字转录，共 304 行内容）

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

## 8. 声明

- 本附件仅为申请材料，生成过程**未执行该脚本、未调用 sc.exe、未修改服务配置或安全策略**，源文件未被改动。
- `sc.exe` 仍被安全策略拦截，S2-C 配置尚未生效，需管理员放行后另行执行。
- 提交审批时请注明采用的是 C1 还是 C2，避免与附件 A / B 的哈希混用。