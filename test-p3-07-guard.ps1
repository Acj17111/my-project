#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$GuardScriptPath = 'C:\Users\Administrator\Documents\Trae-CN\temp_20261202_01\backend\scripts\ensure-backend.ps1',
    [string]$ReportPath = '',
    [int]$CustomPgPort = 16432
)

$ErrorActionPreference = 'Stop'

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw $Message }
}

function Get-TraceLines {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return @() }
    return @(Get-Content -LiteralPath $Path -Encoding UTF8 | Where-Object { $_ -ne '' })
}

if (-not (Test-Path -LiteralPath $GuardScriptPath -PathType Leaf)) {
    throw "Guard script not found: $GuardScriptPath"
}
$GuardScriptPath = (Resolve-Path -LiteralPath $GuardScriptPath).Path
$sourceHash = (Get-FileHash -LiteralPath $GuardScriptPath -Algorithm SHA256).Hash

# Parse the real script and extract only the P3-07 assignment + guard branch.
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($GuardScriptPath, [ref]$tokens, [ref]$parseErrors)
Assert-True ($parseErrors.Count -eq 0) ('Source parse failed: ' + ($parseErrors -join '; '))

$matches = @($ast.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.IfStatementAst] -and
    $node.Extent.Text -match 'GUARD=ABORT_PG_DOWN'
}, $true))
Assert-True ($matches.Count -eq 1) ('Expected exactly one P3-07 branch, found ' + $matches.Count)

$guardIf = $matches[0]
$statementBlock = $guardIf.Parent
$statements = @($statementBlock.Statements)
$guardIndex = -1
for ($i = 0; $i -lt $statements.Count; $i++) {
    if ([object]::ReferenceEquals($statements[$i], $guardIf)) { $guardIndex = $i; break }
}
Assert-True ($guardIndex -gt 0) 'P3-07 assignment statement was not found immediately before the branch.'
$assignment = $statements[$guardIndex - 1]
Assert-True ($assignment -is [System.Management.Automation.Language.AssignmentStatementAst]) 'P3-07 preceding statement is not an assignment.'
Assert-True ($assignment.Extent.Text -match 'Get-PortListener\s+\$PgPort') 'P3-07 preceding assignment does not probe $PgPort.'

$snippet = $assignment.Extent.Text + "`r`n" + $guardIf.Extent.Text
Assert-True ($snippet -match 'if\s*\(\s*-not\s+\$pg\s*\)') 'P3-07 null/false guard condition is missing.'
Assert-True ($snippet -match 'GUARD=ABORT_PG_DOWN') 'P3-07 abort marker is missing.'
Assert-True ($snippet -match 'exit\s+1') 'P3-07 failure exit is missing.'
$unsafeCommands = @([regex]::Matches($snippet, '\b(Stop-Process|Start-Process|Restart-Computer|Set-Service|Start-Service|Stop-Service)\b') | ForEach-Object { $_.Value })
Assert-True ($unsafeCommands.Count -eq 0) ('Unsafe command found in extracted P3-07 code: ' + ($unsafeCommands -join ', '))

Write-Host '=== P3-07 isolated protection-logic test ==='
Write-Host ('Source          : ' + $GuardScriptPath)
Write-Host ('Source SHA256   : ' + $sourceHash)
Write-Host ('Extracted lines : ' + $assignment.Extent.StartLineNumber + '-' + $guardIf.Extent.EndLineNumber)
Write-Host 'Safety preflight: PASS (no process/service mutation commands in extracted code)'
Write-Host ''

$tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ('p3-07-tests-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempDir | Out-Null
$runnerPath = Join-Path $tempDir 'case-runner.ps1'

$runnerTemplate = @'
param(
    [ValidateSet('Missing','Present','EmptyArray','FalseValue','ZeroValue','Throw')][string]$PgMode,
    [int]$PgPort,
    [string]$TracePath
)
$ErrorActionPreference = 'Stop'
function Write-Trace([string]$line) {
    Add-Content -LiteralPath $TracePath -Value $line -Encoding UTF8
}
function Get-PortListener([int]$targetPort) {
    Write-Trace ('PROBE|' + $targetPort)
    switch ($PgMode) {
        'Missing'    { return $null }
        'Present'    { return [pscustomobject]@{ LocalPort = $targetPort; OwningProcess = 4242 } }
        'EmptyArray' { return @() }
        'FalseValue' { return $false }
        'ZeroValue'  { return 0 }
        'Throw'      { throw 'Injected Get-PortListener failure' }
        default      { throw 'Unsupported test mode' }
    }
}
function Write-Log([string]$message) {
    Write-Trace ('LOG|' + $message)
    [Console]::WriteLine('LOG=' + $message)
}
function Write-Host {
    param([Parameter(ValueFromRemainingArguments=$true)][object[]]$Object)
    $text = ($Object -join ' ')
    Write-Trace ('HOST|' + $text)
    [Console]::WriteLine($text)
}
__SNIPPET__
Write-Trace 'CONTINUED|TRUE'
[Console]::WriteLine('CONTINUED=TRUE')
exit 0
'@
$runnerText = $runnerTemplate.Replace('__SNIPPET__', $snippet)
[System.IO.File]::WriteAllText($runnerPath, $runnerText, [System.Text.UTF8Encoding]::new($false))

$cases = @(
    [pscustomobject]@{
        Id='T01'; Category='Normal trigger'; Mode='Missing'; PgPort=15432; ExpectedExit=1;
        ExpectedMarker='GUARD=ABORT_PG_DOWN'; ExpectedContinued=$false;
        ExpectedLog='PostgreSQL is not listening on 15432'; ExpectedError=''; ExpectedProbeCount=1;
        Input='PostgreSQL probe returns $null'; Purpose='PG down must abort before backend recovery.'
    },
    [pscustomobject]@{
        Id='T02'; Category='Normal pass-through'; Mode='Present'; PgPort=15432; ExpectedExit=0;
        ExpectedMarker=''; ExpectedContinued=$true;
        ExpectedLog=''; ExpectedError=''; ExpectedProbeCount=1;
        Input='PostgreSQL probe returns a listener object'; Purpose='PG up must allow execution to continue.'
    },
    [pscustomobject]@{
        Id='T03'; Category='Boundary: empty collection'; Mode='EmptyArray'; PgPort=15432; ExpectedExit=1;
        ExpectedMarker='GUARD=ABORT_PG_DOWN'; ExpectedContinued=$false;
        ExpectedLog='PostgreSQL is not listening on 15432'; ExpectedError=''; ExpectedProbeCount=1;
        Input='PostgreSQL probe returns @()'; Purpose='An empty listener collection must be treated as unavailable.'
    },
    [pscustomobject]@{
        Id='T04'; Category='Boundary: false value'; Mode='FalseValue'; PgPort=15432; ExpectedExit=1;
        ExpectedMarker='GUARD=ABORT_PG_DOWN'; ExpectedContinued=$false;
        ExpectedLog='PostgreSQL is not listening on 15432'; ExpectedError=''; ExpectedProbeCount=1;
        Input='PostgreSQL probe returns $false'; Purpose='A false probe result must abort.'
    },
    [pscustomobject]@{
        Id='T05'; Category='Boundary: zero value'; Mode='ZeroValue'; PgPort=15432; ExpectedExit=1;
        ExpectedMarker='GUARD=ABORT_PG_DOWN'; ExpectedContinued=$false;
        ExpectedLog='PostgreSQL is not listening on 15432'; ExpectedError=''; ExpectedProbeCount=1;
        Input='PostgreSQL probe returns 0'; Purpose='A numeric zero must not be treated as a valid listener.'
    },
    [pscustomobject]@{
        Id='T06'; Category='Exception input'; Mode='Throw'; PgPort=15432; ExpectedExit=1;
        ExpectedMarker=''; ExpectedContinued=$false;
        ExpectedLog=''; ExpectedError='Injected Get-PortListener failure'; ExpectedProbeCount=1;
        Input='Get-PortListener throws an exception'; Purpose='A probe exception must fail closed and must not continue to recovery.'
    },
    [pscustomobject]@{
        Id='T07'; Category='Parameter forwarding'; Mode='Missing'; PgPort=$CustomPgPort; ExpectedExit=1;
        ExpectedMarker='GUARD=ABORT_PG_DOWN'; ExpectedContinued=$false;
        ExpectedLog=('PostgreSQL is not listening on ' + $CustomPgPort); ExpectedError=''; ExpectedProbeCount=1;
        Input=('PG port parameter = ' + $CustomPgPort); Purpose='The guard must use the supplied PgPort, not a hard-coded 5432.'
    }
)

$results = @()
try {
    foreach ($case in $cases) {
        $tracePath = Join-Path $tempDir ($case.Id + '.trace')
        New-Item -ItemType File -Path $tracePath | Out-Null

        $psi = [System.Diagnostics.ProcessStartInfo]::new()
        $psi.FileName = 'powershell.exe'
        $psi.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $runnerPath + '" -PgMode ' + $case.Mode + ' -PgPort ' + $case.PgPort + ' -TracePath "' + $tracePath + '"'
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true

        $process = [System.Diagnostics.Process]::new()
        $process.StartInfo = $psi
        $null = $process.Start()
        $stdoutTask = $process.StandardOutput.ReadToEndAsync()
        $stderrTask = $process.StandardError.ReadToEndAsync()
        $process.WaitForExit()
        $stdout = $stdoutTask.Result
        $stderr = $stderrTask.Result
        $actualExit = $process.ExitCode
        $process.Dispose()

        $trace = @(Get-TraceLines -Path $tracePath)
        $actualMarker = (@($trace | Where-Object { $_ -like 'HOST|GUARD=ABORT_PG_DOWN' }) -join "`n")
        if ($actualMarker) { $actualMarker = 'GUARD=ABORT_PG_DOWN' }
        $actualContinued = (@($trace | Where-Object { $_ -eq 'CONTINUED|TRUE' }).Count -gt 0)
        $actualProbeCount = @($trace | Where-Object { $_ -like 'PROBE|*' }).Count
        $actualLog = (@($trace | Where-Object { $_ -like 'LOG|*' }) -join "`n")
        $abortLogFound = ($actualLog -match [regex]::Escape($case.ExpectedLog)) -or ($case.ExpectedLog -eq '' -and $actualLog -notmatch 'ABORT:')
        $errorOk = $true
        if ($case.ExpectedError -ne '') { $errorOk = ($stderr + "`n" + $stdout) -match [regex]::Escape($case.ExpectedError) }

        $checks = [ordered]@{
            ExitCode        = ($actualExit -eq $case.ExpectedExit)
            Marker          = ($actualMarker -eq $case.ExpectedMarker)
            Continued       = ($actualContinued -eq $case.ExpectedContinued)
            Log             = $abortLogFound
            Error           = $errorOk
            ProbeCount      = ($actualProbeCount -eq $case.ExpectedProbeCount)
        }
        $passed = @($checks.Values) -notcontains $false
        $result = [pscustomobject]@{
            Id=$case.Id; Category=$case.Category; Input=$case.Input; Purpose=$case.Purpose
            ExpectedExit=$case.ExpectedExit; ActualExit=$actualExit
            ExpectedMarker=$case.ExpectedMarker; ActualMarker=$actualMarker
            ExpectedContinued=$case.ExpectedContinued; ActualContinued=$actualContinued
            ExpectedLog=$case.ExpectedLog; ActualLog=$actualLog
            ExpectedError=$case.ExpectedError; ActualError=($stderr.Trim())
            ExpectedProbeCount=$case.ExpectedProbeCount; ActualProbeCount=$actualProbeCount
            StandardOutput=$stdout.Trim(); StandardError=$stderr.Trim(); Checks=$checks
            Verdict=$(if ($passed) { 'PASS' } else { 'FAIL' })
        }
        $results += $result

        Write-Host ('--- ' + $case.Id + ' [' + $case.Category + '] ---')
        Write-Host ('Input          : ' + $case.Input)
        Write-Host ('Expected       : exit=' + $case.ExpectedExit + ', marker=' + $(if ($case.ExpectedMarker) { $case.ExpectedMarker } else { '<none>' }) + ', continued=' + $case.ExpectedContinued + ', probes=' + $case.ExpectedProbeCount)
        Write-Host ('Actual         : exit=' + $actualExit + ', marker=' + $(if ($actualMarker) { $actualMarker } else { '<none>' }) + ', continued=' + $actualContinued + ', probes=' + $actualProbeCount)
        Write-Host ('Expected log   : ' + $(if ($case.ExpectedLog) { $case.ExpectedLog } else { '<no abort log>' }))
        Write-Host ('Actual log     : ' + $(if ($actualLog) { $actualLog } else { '<none>' }))
        if ($case.ExpectedError -ne '' -or $stderr.Trim() -ne '') {
            Write-Host ('Expected error : ' + $(if ($case.ExpectedError) { $case.ExpectedError } else { '<none>' }))
            Write-Host ('Actual error   : ' + $(if ($stderr.Trim()) { $stderr.Trim() } else { '<none>' }))
        }
        Write-Host ('Actual output  : ' + $(if ($stdout.Trim()) { $stdout.Trim() } else { '<none>' }))
        Write-Host ('Check details  : ' + (($checks.GetEnumerator() | ForEach-Object { $_.Key + '=' + $_.Value }) -join ', '))
        Write-Host ('Verdict        : ' + $result.Verdict)
        Write-Host ''
    }
}
finally {
    if (Test-Path -LiteralPath $runnerPath) { Remove-Item -LiteralPath $runnerPath -Force }
    Get-ChildItem -LiteralPath $tempDir -File -ErrorAction SilentlyContinue | ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force }
    if (Test-Path -LiteralPath $tempDir) { Remove-Item -LiteralPath $tempDir -Force }
}

$passCount = @($results | Where-Object { $_.Verdict -eq 'PASS' }).Count
$failCount = @($results | Where-Object { $_.Verdict -eq 'FAIL' }).Count
$summary = [pscustomobject]@{
    Source=$GuardScriptPath
    SourceSha256=$sourceHash
    ExtractedSourceLines=($assignment.Extent.StartLineNumber.ToString() + '-' + $guardIf.Extent.EndLineNumber.ToString())
    SafetyPreflight='PASS'
    Total=$results.Count
    Passed=$passCount
    Failed=$failCount
    Overall=$(if ($failCount -eq 0) { 'PASS' } else { 'FAIL' })
    Results=$results
}

Write-Host '=== SUMMARY ==='
$results | Select-Object Id, Category, Verdict, ExpectedExit, ActualExit, ExpectedMarker, ActualMarker, ExpectedContinued, ActualContinued | Format-Table -AutoSize
Write-Host ('TOTAL=' + $results.Count + ' PASS=' + $passCount + ' FAIL=' + $failCount + ' OVERALL=' + $summary.Overall)

if ($ReportPath) {
    $ReportPath = [System.IO.Path]::GetFullPath($ReportPath)
    $summary | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $ReportPath -Encoding UTF8
    Write-Host ('Report written : ' + $ReportPath)
}

if ($failCount -gt 0) { exit 1 }
exit 0
