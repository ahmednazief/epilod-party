Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$kitRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $kitRoot "lib\QaHelpers.ps1")

# 1. AST parse of all QA Kit scripts
foreach ($rel in @("lib\QaHelpers.ps1", "Run-EpilodQa.ps1", "tests\Run-UnitTests.ps1")) {
  $full = Join-Path $kitRoot $rel
  $tokens = $null; $errs = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile($full, [ref]$tokens, [ref]$errs)
  if ($errs.Count -ne 0) { throw "AST parse error in $rel" }
}
Write-Output "PASS: AST parse (0 errors)"

# 2. AppDataDiffs regression tests (0, 1, 2 diffs, no double-wrapping)
$b = Get-AppDataBaseline -Directories @("$env:TEMP\qa-unit-nonexistent-a", "$env:TEMP\qa-unit-nonexistent-b")
$a0 = Get-AppDataBaseline -Directories @("$env:TEMP\qa-unit-nonexistent-a", "$env:TEMP\qa-unit-nonexistent-b")
$d0 = Compare-AppDataBaseline -Before $b -After $a0
if ($null -eq $d0 -or $d0.Count -ne 0) { throw "Expected Count 0 for unchanged baseline, got $($d0.Count)" }

$a1 = @(
  [PSCustomObject]@{ Path = "$env:TEMP\qa-unit-nonexistent-a"; Exists = $true; FileCount = 1; MaxLastWriteUtc = "2026-12-08T00:00:00Z" },
  $b[1]
)
$d1 = Compare-AppDataBaseline -Before $b -After $a1
if ($d1.Count -ne 1) { throw "Expected Count 1 for single diff, got $($d1.Count)" }

$a2 = @(
  [PSCustomObject]@{ Path = "$env:TEMP\qa-unit-nonexistent-a"; Exists = $true; FileCount = 1; MaxLastWriteUtc = "2026-12-08T00:00:00Z" },
  [PSCustomObject]@{ Path = "$env:TEMP\qa-unit-nonexistent-b"; Exists = $true; FileCount = 3; MaxLastWriteUtc = "2026-12-08T00:00:00Z" }
)
$d2 = Compare-AppDataBaseline -Before $b -After $a2
if ($d2.Count -ne 2) { throw "Expected Count 2 for two diffs, got $($d2.Count)" }
Write-Output "PASS: Compare-AppDataBaseline (0->0, 1->1, 2->2, no nested array)"

# 3. Synthetic WindowCandidate filtering (excludes 16x16 helper, wrong PID, invisible, tool, wrong title)
$synthetic = @(
  [PSCustomObject]@{ Handle = [IntPtr]101; OwningPid = [uint32]4242; Title = "Epilod Party"; Width = 16;   Height = 16;  IsVisible = $true;  IsToolWindow = $false },
  [PSCustomObject]@{ Handle = [IntPtr]102; OwningPid = [uint32]9999; Title = "Epilod Party"; Width = 1360; Height = 820; IsVisible = $true;  IsToolWindow = $false },
  [PSCustomObject]@{ Handle = [IntPtr]103; OwningPid = [uint32]4242; Title = "Epilod Party"; Width = 1360; Height = 820; IsVisible = $false; IsToolWindow = $false },
  [PSCustomObject]@{ Handle = [IntPtr]104; OwningPid = [uint32]4242; Title = "Epilod Party"; Width = 1360; Height = 820; IsVisible = $true;  IsToolWindow = $true  },
  [PSCustomObject]@{ Handle = [IntPtr]105; OwningPid = [uint32]4242; Title = "Other Title";  Width = 1360; Height = 820; IsVisible = $true;  IsToolWindow = $false },
  [PSCustomObject]@{ Handle = [IntPtr]106; OwningPid = [uint32]4242; Title = "Epilod Party"; Width = 1360; Height = 820; IsVisible = $true;  IsToolWindow = $false }
)
$selected = Select-AppWindowCandidates -Windows $synthetic -ExpectedPid 4242 -ExpectedTitle "Epilod Party" -MinWidth 400 -MinHeight 300
if ($selected.Count -ne 1 -or $selected[0].Handle -ne [IntPtr]106) {
  throw "Expected only HWND 106, got Count=$($selected.Count)"
}
Write-Output "PASS: Select-AppWindowCandidates (excluded 16x16, wrong PID, hidden, tool, wrong title)"

# 4. Real Win32 EnumWindows + Test-WindowOwnership on a hidden synthetic WinForms Form owned by current PID
$form = New-Object System.Windows.Forms.Form
$form.Text = "Epilod QA Synthetic Test"
$form.Width = 500
$form.Height = 350
$null = $form.Handle
try {
  $ownOk = Test-WindowOwnership -Handle $form.Handle -ExpectedPid $PID
  $ownWrongPid = Test-WindowOwnership -Handle $form.Handle -ExpectedPid ($PID + 1)
  $ownStale = Test-WindowOwnership -Handle ([IntPtr]0x7FFFFFF) -ExpectedPid $PID
  $enumWins = [EpilodQaWin32]::GetTopLevelWindowsForPid([uint32]$PID)
  $foundForm = @($enumWins | Where-Object { $_.Handle -eq $form.Handle })
  if (-not $ownOk -or $ownWrongPid -or $ownStale -or $foundForm.Count -ne 1) {
    throw "Ownership/EnumWindows check failed: ownOk=$ownOk, ownWrongPid=$ownWrongPid, ownStale=$ownStale, foundForm=$($foundForm.Count)"
  }
  Write-Output "PASS: Win32 EnumWindows & Test-WindowOwnership (valid, wrong-PID, stale-HWND)"
} finally {
  $form.Dispose()
}

# 5. Cleanup identity mismatch protection test
$script:TrackedEpilodProcesses.Clear()
[void]$script:TrackedEpilodProcesses.Add([PSCustomObject]@{
  Pid = $PID; ProcessName = "Epilod Party"; StartTimeUtc = (Get-Date).ToUniversalTime(); WindowHandle = [IntPtr]::Zero
})
$cleanupRes = Stop-TrackedEpilodProcesses -ForceOnTimeout
if ($cleanupRes.ExitedCleanly -or $cleanupRes.SkippedIdentityPids.Count -ne 1) {
  throw "Expected skipped identity mismatch on self PID"
}
$script:TrackedEpilodProcesses.Clear()
Write-Output "PASS: Cleanup identity protection (rejected PID mismatch)"
