# Operator tool. Default is a read-only preview. Run from Joe's elevated PowerShell only for -Apply.
#   .\scripts\repair-oracle-weekly.ps1 -DisableClosed
#   .\scripts\repair-oracle-weekly.ps1 -DisableClosed -Apply
# Omit -DisableClosed to repair only the Friday report. Never starts or stops a process.
[CmdletBinding(SupportsShouldProcess)]
param([switch]$Apply, [switch]$DisableClosed)
$ErrorActionPreference = 'Stop'
$write = $Apply -and -not $WhatIfPreference
$who = [Security.Principal.WindowsIdentity]::GetCurrent()
if ($write -and -not ([Security.Principal.WindowsPrincipal]$who).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Only the operator can apply these changes from an administrator PowerShell. Omit -Apply to preview.'
}
$repo = Split-Path -Parent $PSScriptRoot
$hostExe = Join-Path $env:SystemRoot 'System32\conhost.exe'
$node = 'C:\Program Files\nodejs\node.exe'
$report = 'OracleTrader-CullGate'
$old = '--headless "cmd.exe" /c if not exist data\cull-gate mkdir data\cull-gate & "C:\Program Files\nodejs\node.exe" scripts/cull-gate.mjs > data\cull-gate\report-%DATE:~10,4%%DATE:~4,2%%DATE:~7,2%.txt 2>&1'
$new = '--headless "C:\Program Files\nodejs\node.exe" "scripts\cull-gate.mjs" --report'
$expected = [ordered]@{ 'OracleTrader-CullGate' = $old }
if ($DisableClosed) {
    $expected['OracleTrader-LateGame'] = '--headless "C:\Program Files\nodejs\node.exe" "scripts\lategame-shadow.mjs"'
    $expected['OracleTrader-NewMarkets'] = '--headless "C:\Program Files\nodejs\node.exe" "scripts\newmarket-shadow.mjs"'
    $expected['OracleTrader-PolyConsensus'] = '--headless "C:\Python314\python.exe" "scripts\polymarket_consensus.py"'
}
foreach ($path in @($hostExe, $node, (Join-Path $PSScriptRoot 'cull-gate.mjs'), (Join-Path $PSScriptRoot 'lib\cull-settlements.mjs'))) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Missing $path" }
}
function Read-OracleTaskXml([string]$TaskName) {
    # The identical on-disk source is used for preview, apply, backup and verification.
    # Scheduler exports can substitute an account name for the SID or omit defaults.
    return [IO.File]::ReadAllText((Join-Path $env:SystemRoot "System32\Tasks\$TaskName"))
}

# Task Scheduler omits defaults and reorders elements after Disable-ScheduledTask.
# Parse in memory so the scheduler itself resolves account privilege and equivalence.
# These definitions are never registered. Only the task cmdlets below write changes.
$service = New-Object -ComObject 'Schedule.Service'
$service.Connect()
function ConvertTo-OracleDefinition([string]$source) {
    $task = $service.NewTask(0)
    $task.XmlText = $source
    return $task
}
function Assert-OracleTaskDefinition($definition, [string]$taskName) {
    $effective = ConvertTo-OracleDefinition $definition.OwnerDocument.OuterXml
    $principal = $definition.Principals.Principal
    $actualId = [string]$principal.UserId
    if ($actualId -notmatch '^S-1-') {
        try { $actualId = ([Security.Principal.NTAccount]$actualId).Translate([Security.Principal.SecurityIdentifier]).Value }
        catch { throw "$taskName account name cannot be resolved to a Windows SID. No change." }
    }
    $checks = [ordered]@{
        'task URI' = $definition.RegistrationInfo.URI -eq "\$taskName"
        'single action' = @($definition.Actions.SelectNodes('*')).Count -eq 1
        'executable' = $definition.Actions.Exec.Command -eq $hostExe
        'working directory' = $definition.Actions.Exec.WorkingDirectory -eq $repo
        'account SID (run elevated as the task owner)' = $actualId -eq $who.User.Value
        'interactive token' = $principal.LogonType -eq 'InteractiveToken'
        'least privilege' = $null -ne $effective.Principal.RunLevel -and $effective.Principal.RunLevel -eq 0
    }
    $failed = @($checks.Keys | Where-Object { -not $checks[$_] })
    if ($failed.Count) { throw "$taskName failed checks: $($failed -join ', '). Stopping." }
}

function Assert-OracleTaskUpdate([string]$taskName, [string]$original, [string]$updated) {
    Assert-OracleTaskDefinition ([xml]$updated).Task $taskName
    $expectedDef = ConvertTo-OracleDefinition $original
    $installedDef = ConvertTo-OracleDefinition $updated
    if ($taskName -eq $report) { $expectedDef.Actions.Item(1).Arguments = $new }
    else { $expectedDef.Settings.Enabled = $false }
    $before = ([xml]$expectedDef.XmlText).Task
    $after = ([xml]$installedDef.XmlText).Task
    foreach ($section in 'Principals','Triggers','Settings','Actions') {
        if ($after.$section.OuterXml -cne $before.$section.OuterXml) {
            throw "$taskName has unexpected $section. Check the saved XML before proceeding."
        }
    }
}

$plan = [ordered]@{}
foreach ($name in $expected.Keys) {
    $xml = Read-OracleTaskXml $name
    $t = ([xml]$xml).Task
    Assert-OracleTaskDefinition $t $name
    $arg = $t.Actions.Exec.Arguments
    if ($name -eq $report) {
        $current = ConvertTo-OracleDefinition $xml
        if (!$current.Settings.Enabled -or $current.Triggers.Count -ne 1 -or !$current.Triggers.Item(1).Enabled -or
            $t.Triggers.CalendarTrigger.ScheduleByWeek.WeeksInterval -ne '1' -or
            $null -eq $t.Triggers.CalendarTrigger.ScheduleByWeek.DaysOfWeek.Friday) {
            throw "$name is not enabled as a weekly Friday task. Inspect its schedule first."
        }
        if ($arg -eq $new) { Write-Output "$name already repaired"; continue }
        if ($write -and (Get-ScheduledTask -TaskName $name -TaskPath '\').State -eq 'Running') {
            throw 'The Friday report is running. Wait until it exits before editing its action.'
        }
    }
    if ($arg -ne $expected[$name]) { throw "$name has a different action. Stopping before edits." }
    if ($name -ne $report -and $t.Settings.Enabled -eq 'false') { Write-Output "$name already disabled"; continue }
    $plan[$name] = $xml
    if ($name -eq $report) { Write-Output "$name will keep its trigger and run $hostExe $new" }
    else { Write-Output "$name will be disabled. Existing processes will finish or stop separately." }
}
if (-not $write) { Write-Output 'Preview only. Nothing changed.'; return }
if (-not $plan.Count) { Write-Output 'Nothing to change.'; return }
if (-not $PSCmdlet.ShouldProcess(($plan.Keys -join ', '), 'Back up XML and apply only the changes listed above')) { return }

$backup = Join-Path $repo ('data\task-backups\' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
New-Item -ItemType Directory -Path $backup | Out-Null
foreach ($name in $plan.Keys) {
    $file = Join-Path $backup "$name.xml"
    [IO.File]::WriteAllText($file, $plan[$name], [Text.Encoding]::Unicode)
    if ([IO.File]::ReadAllText($file) -cne $plan[$name]) { throw "Could not verify $file" }
}
Write-Output "Verified original task XML in $backup"
foreach ($name in $plan.Keys) {
    if ((Read-OracleTaskXml $name) -cne $plan[$name]) { throw "$name changed since preview. No further edits." }
    if ($name -eq $report) {
        $action = New-ScheduledTaskAction -Execute $hostExe -Argument $new -WorkingDirectory $repo
        Set-ScheduledTask -TaskName $name -TaskPath '\' -Action $action | Out-Null
    } else {
        Disable-ScheduledTask -TaskName $name -TaskPath '\' | Out-Null
    }
    Assert-OracleTaskUpdate $name $plan[$name] (Read-OracleTaskXml $name)
    Write-Output "Verified $name"
}
