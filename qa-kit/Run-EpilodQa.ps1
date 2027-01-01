[CmdletBinding()]
param(
  [string]$InstallerPath = "",
  [string]$AppVersion = "0.5.0",
  [string]$ExpectedInstallerSha256 = "",
  [string]$ExePath = "",
  [string]$EvidenceRoot = "",
  [switch]$AllowNonQaUser,
  [switch]$SkipMediaTests
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $InstallerPath) {
  $InstallerPath = Join-Path (Split-Path -Parent $scriptDir) "target\release\Epilod Party Setup.exe"
}
. (Join-Path $scriptDir "lib\QaHelpers.ps1")

if (-not $ExePath) {
  $ExePath = Join-Path $env:LOCALAPPDATA "Epilod Party\Epilod Party.exe"
}

$ts = Get-Date -Format "yyyyMMdd-HHmmss"
if (-not $EvidenceRoot) {
  $EvidenceRoot = Join-Path $env:TEMP "epilod-qa-evidence-$ts"
}
$shotsDir = Join-Path $EvidenceRoot "screenshots"
$logsDir  = Join-Path $EvidenceRoot "logs"
$sandboxRoot = Join-Path $env:TEMP "epilod-qa-sandbox-$ts"
$qaLocal    = Join-Path $sandboxRoot "Local"
$qaRoaming  = Join-Path $sandboxRoot "Roaming"
$qaWebView  = Join-Path $sandboxRoot "WebView2"
$qaMedia    = Join-Path $sandboxRoot "Media"

New-Item -ItemType Directory -Path $EvidenceRoot, $shotsDir, $logsDir, $qaLocal, $qaRoaming, $qaWebView -Force | Out-Null

$results = New-Object System.Collections.Generic.List[object]
$abortReason = $null
$desktop = Get-DesktopContextInfo

$primaryProfileStatus = if ($env:USERNAME -eq "epilod-qa") {
  "NOT VERIFIED - protected by Windows user-profile isolation boundary."
} else {
  "Same-user run (-AllowNonQaUser); AppData baseline diffing active for '$($env:USERNAME)'."
}

$qaProfileAppDataDirs = @(
  (Join-Path $env:LOCALAPPDATA "com.epilod.party"),
  (Join-Path $env:LOCALAPPDATA "Epilod Party"),
  (Join-Path $env:LOCALAPPDATA "EpilodParty"),
  (Join-Path $env:APPDATA "Epilod Party"),
  (Join-Path $env:APPDATA "com.epilod.party")
)
$baselineBefore = Get-AppDataBaseline -Directories $qaProfileAppDataDirs

# --- PREFLIGHT SAFETY GATES ---
if (-not $desktop.IsDefaultDesktop) {
  $abortReason = "Not running in unlocked interactive WinSta0\Default desktop (WindowStation=$($desktop.WindowStation), Desktop=$($desktop.Desktop), ScreenLocked=$($desktop.ScreenLocked), UserInteractive=$($desktop.UserInteractive))."
}
elseif (($env:USERNAME -ne "epilod-qa") -and (-not $AllowNonQaUser)) {
  $abortReason = "Current user is '$($env:USERNAME)', not 'epilod-qa'. Re-run as 'epilod-qa' or pass -AllowNonQaUser."
}
elseif (Get-Process -Name "*epilod*","mpv" -ErrorAction SilentlyContinue) {
  $abortReason = "Existing Epilod Party or mpv process detected. Close all instances before running QA."
}
elseif (-not (Test-Path $InstallerPath)) {
  $abortReason = "Frozen installer not found at '$InstallerPath'."
}
elseif (-not (Test-Path $ExePath)) {
  $abortReason = "Installed executable not found at '$ExePath'."
}

$installerHashBefore = if (Test-Path $InstallerPath) { (Get-FileHash $InstallerPath -Algorithm SHA256).Hash } else { $null }
$exeHashBefore       = if (Test-Path $ExePath) { (Get-FileHash $ExePath -Algorithm SHA256).Hash } else { $null }

if (-not $abortReason -and $ExpectedInstallerSha256 -and $installerHashBefore -ne $ExpectedInstallerSha256) {
  $abortReason = "Frozen installer SHA-256 mismatch: expected $ExpectedInstallerSha256, got $installerHashBefore."
}

try {
  if ($abortReason) {
    $results.Add((New-QaResult -Id "QA-00" -Name "Preflight Safety Gate" -Status "BLOCKED" -Details $abortReason))
    $results.Add((New-QaResult -Id "QA-01" -Name "Cold Launch, UIA Readiness & Multi-Resolution Screenshots" -Status "NOT_EXECUTED" -Details "Blocked by QA-00."))
    $results.Add((New-QaResult -Id "QA-02A" -Name "Settings Modal Open & Clean Restart" -Status "NOT_EXECUTED" -Details "Blocked by QA-00."))
    $results.Add((New-QaResult -Id "QA-02B" -Name "Profile/Settings Persistence Verification" -Status "NOT_EXECUTED" -Details "Blocked by QA-00."))
    $results.Add((New-QaResult -Id "QA-03" -Name "Local Media Playback, Controls, Subtitles & Tracks" -Status "NOT_EXECUTED" -Details "Blocked by QA-00."))
    $results.Add((New-QaResult -Id "QA-04" -Name "Application Logs, Crash Inspection & Clean Exit" -Status "NOT_EXECUTED" -Details "Blocked by QA-00."))
    $results.Add((New-QaResult -Id "QA-05" -Name "Concurrent Two-Instance P2P Isolation" -Status "BLOCKED" -Details "Shared app_data_dir() epilod_p2p_pins_v1.json prevents safe concurrent P2P tests under one Windows user."))
  } else {
    $results.Add((New-QaResult -Id "QA-00" -Name "Preflight Safety Gate" -Status "PASS" -Details "Interactive WinSta0\Default verified; installer SHA-256=$installerHashBefore; exe SHA-256=$exeHashBefore. Primary profile: $primaryProfileStatus"))

    # --- QA-01: COLD LAUNCH, UIA READINESS & MULTI-RES SCREENSHOTS ---
    $sw01 = [System.Diagnostics.Stopwatch]::StartNew()
    $session = $null
    $timeoutShot01 = Join-Path $shotsDir "qa01-readiness-timeout.png"
    try {
      $session = Start-IsolatedEpilod -ExePath $ExePath -LocalDir $qaLocal -RoamingDir $qaRoaming -WebViewDir $qaWebView -TimeoutScreenshotPath $timeoutShot01
      Start-Sleep -Milliseconds 800
      $duringDiffs = Compare-AppDataBaseline -Before $baselineBefore -After (Get-AppDataBaseline -Directories $qaProfileAppDataDirs)
      if ($duringDiffs.Count -gt 0) {
        throw "Storage isolation failed! Current-user AppData modified: $(($duringDiffs | ConvertTo-Json -Compress))"
      }

      $shot1280 = Join-Path $shotsDir "qa01-launch-1280x720.png"
      $dim1280 = Capture-WindowScreenshot -Handle $session.Handle -OutPath $shot1280 -Width 1280 -Height 720
      $shot1024 = Join-Path $shotsDir "qa01-launch-1024x640.png"
      $dim1024 = Capture-WindowScreenshot -Handle $session.Handle -OutPath $shot1024 -Width 1024 -Height 640
      $btnNames = (Get-UiaButtonNames -Root $session.RootElement) -join " | "
      $sw01.Stop()

      $results.Add((New-QaResult -Id "QA-01" -Name "Cold Launch, UIA Readiness & Multi-Resolution Screenshots" -Status "PASS" `
        -Details "PID=$($session.Pid), MainWindowMs=$($session.WindowMs), UIReadyMs=$($session.UiReadyMs), ReadyControl='$($session.ReadyControl)', Buttons=$($session.ButtonCount) [$btnNames], Captures=$dim1280,$dim1024" `
        -DurationMs $sw01.ElapsedMilliseconds -Screenshots @($shot1280, $shot1024)))
    } catch {
      $sw01.Stop()
      $failShots = if (Test-Path $timeoutShot01) { @($timeoutShot01) } else { @() }
      $results.Add((New-QaResult -Id "QA-01" -Name "Cold Launch, UIA Readiness & Multi-Resolution Screenshots" -Status "FAIL" `
        -Details $_.Exception.Message -DurationMs $sw01.ElapsedMilliseconds -Screenshots $failShots))
    }

    # --- QA-02A & QA-02B: SETTINGS MODAL OPEN + RESTART VS PERSISTENCE ---
    $sw02 = [System.Diagnostics.Stopwatch]::StartNew()
    if ($session -and -not $session.Process.HasExited) {
      try {
        $clickedSettings = Invoke-UiaButton -Root $session.RootElement -NamePattern "Preferences|Settings|Open Settings"
        if (-not $clickedSettings) {
          throw "Could not locate Settings button via UIA."
        }
        Start-Sleep -Milliseconds 900
        $postClickButtons = Get-UiaButtonNames -Root $session.RootElement
        $settingsEvidence = @($postClickButtons | Where-Object { $_ -match "Done|Save|Reset|General|Audio|Video|Close Settings" })
        if ($settingsEvidence.Count -lt 2) {
          throw "Settings button clicked ($clickedSettings), but Settings-specific UIA controls did not appear (matched: $($settingsEvidence -join ', '))."
        }
        $shotSettings = Join-Path $shotsDir "qa02a-settings-open.png"
        [void](Capture-WindowScreenshot -Handle $session.Handle -OutPath $shotSettings)

        $exit1 = Stop-TrackedEpilodProcesses
        if (-not $exit1.ExitedCleanly -or $exit1.OrphanedMpvPids.Count -gt 0) {
          throw "Clean exit failed before restart (StillRunning=$($exit1.StillRunningPids -join ','), OrphanedMpv=$($exit1.OrphanedMpvPids -join ','))."
        }

        $session = Start-IsolatedEpilod -ExePath $ExePath -LocalDir $qaLocal -RoamingDir $qaRoaming -WebViewDir $qaWebView
        Start-Sleep -Milliseconds 600
        $shotRestart = Join-Path $shotsDir "qa02a-after-restart.png"
        [void](Capture-WindowScreenshot -Handle $session.Handle -OutPath $shotRestart)
        $sw02.Stop()

        $results.Add((New-QaResult -Id "QA-02A" -Name "Settings Modal Open & Clean Restart" -Status "PASS" `
          -Details "Opened Settings ($clickedSettings), verified Settings UIA controls ($($settingsEvidence -join ', ')), cleanly exited and relaunched PID=$($session.Pid) (ReadyControl='$($session.ReadyControl)', UIReadyMs=$($session.UiReadyMs))." `
          -DurationMs $sw02.ElapsedMilliseconds -Screenshots @($shotSettings, $shotRestart)))
        $results.Add((New-QaResult -Id "QA-02B" -Name "Profile/Settings Persistence Verification" -Status "BLOCKED" `
          -Details "Automated UIA editing and post-restart value assertion of WebView2 custom profile/settings controls is not implemented; verify manually."))
      } catch {
        $sw02.Stop()
        $results.Add((New-QaResult -Id "QA-02A" -Name "Settings Modal Open & Clean Restart" -Status "FAIL" `
          -Details $_.Exception.Message -DurationMs $sw02.ElapsedMilliseconds))
        $results.Add((New-QaResult -Id "QA-02B" -Name "Profile/Settings Persistence Verification" -Status "NOT_EXECUTED" `
          -Details "Skipped because QA-02A failed."))
      }
    } else {
      $results.Add((New-QaResult -Id "QA-02A" -Name "Settings Modal Open & Clean Restart" -Status "NOT_EXECUTED" -Details "Skipped because QA-01 did not leave an active window."))
      $results.Add((New-QaResult -Id "QA-02B" -Name "Profile/Settings Persistence Verification" -Status "NOT_EXECUTED" -Details "Skipped because QA-01 did not leave an active window."))
    }

    # --- QA-03: LOCAL MEDIA PLAYBACK, CONTROLS, SUBTITLES & TRACKS ---
    $ffmpegExe = Join-Path (Split-Path $ExePath) "resources\mpv\ffmpeg.exe"
    if (-not (Test-Path $ffmpegExe)) {
      $cmdFfmpeg = Get-Command ffmpeg -ErrorAction SilentlyContinue
      if ($cmdFfmpeg) { $ffmpegExe = $cmdFfmpeg.Source }
    }
    if ($SkipMediaTests) {
      $results.Add((New-QaResult -Id "QA-03" -Name "Local Media Playback, Controls, Subtitles & Tracks" -Status "NOT_EXECUTED" -Details "Skipped via -SkipMediaTests."))
    } elseif (-not $session -or $session.Process.HasExited) {
      $results.Add((New-QaResult -Id "QA-03" -Name "Local Media Playback, Controls, Subtitles & Tracks" -Status "NOT_EXECUTED" -Details "Skipped because no active application session is running."))
    } elseif (-not (Test-Path $ffmpegExe)) {
      $results.Add((New-QaResult -Id "QA-03" -Name "Local Media Playback, Controls, Subtitles & Tracks" -Status "BLOCKED" -Details "ffmpeg.exe not found to generate synthetic multi-track test media."))
    } else {
      $sw03 = [System.Diagnostics.Stopwatch]::StartNew()
      try {
        $media = New-DisposableTestMedia -FfmpegPath $ffmpegExe -MediaDir $qaMedia
        $sw03.Stop()
        $results.Add((New-QaResult -Id "QA-03" -Name "Local Media Playback, Controls, Subtitles & Tracks" -Status "BLOCKED" `
          -Details "Synthetic multi-track media generated at '$($media.MkvPath)' + '$($media.SrtPath)'. Native OS file-picker / Watch Room confirmation is not automated." `
          -DurationMs $sw03.ElapsedMilliseconds))
      } catch {
        $sw03.Stop()
        $results.Add((New-QaResult -Id "QA-03" -Name "Local Media Playback, Controls, Subtitles & Tracks" -Status "FAIL" `
          -Details $_.Exception.Message -DurationMs $sw03.ElapsedMilliseconds))
      }
    }

    # --- QA-04: LOGS, CRASH INSPECTION & CLEAN EXIT ---
    $sw04 = [System.Diagnostics.Stopwatch]::StartNew()
    try {
      $exitFinal = Stop-TrackedEpilodProcesses
      $copiedLogs = @()
      $skippedLockedLogs = @()
      $rootStatuses = @()
      $logRoots = @(
        @{ Label = "Local"; Path = $qaLocal },
        @{ Label = "Roaming"; Path = $qaRoaming },
        @{ Label = "WebView2"; Path = $qaWebView }
      )
      $crashHits = @()
      foreach ($lr in $logRoots) {
        if (-not (Test-Path $lr.Path)) {
          $rootStatuses += "$($lr.Label): missing/not initialized"
          continue
        }
        try {
          $rootNorm = (Resolve-Path $lr.Path).Path.TrimEnd('\')
          $files = @(Get-ChildItem -Path $lr.Path -Recurse -File -Include *.log,*.txt -ErrorAction Stop)
          if ($files.Count -eq 0) {
            $rootStatuses += "$($lr.Label): inspected (0 matching files)"
            continue
          }
          $rootCopied = 0
          foreach ($f in $files) {
            $rel = $f.FullName.Substring($rootNorm.Length).TrimStart('\')
            $dest = Join-Path $logsDir (Join-Path $lr.Label $rel)
            try {
              New-Item -ItemType Directory -Path (Split-Path $dest -Parent) -Force | Out-Null
              Copy-Item $f.FullName -Destination $dest -Force -ErrorAction Stop
              $copiedLogs += $dest
              $rootCopied++
              $hits = @(Select-String -Path $dest -Pattern "panic|panicked at|FATAL|Unhandled|EXCEPTION_ACCESS_VIOLATION" -ErrorAction Stop)
              foreach ($h in $hits) {
                $crashHits += "$($lr.Label)\$rel`:$($h.LineNumber)"
              }
            } catch {
              $skippedLockedLogs += "$($lr.Label)\$rel ($($_.Exception.Message))"
            }
          }
          $rootStatuses += "$($lr.Label): inspected ($rootCopied/$($files.Count) copied)"
        } catch {
          $rootStatuses += "$($lr.Label): inaccessible ($($_.Exception.Message))"
        }
      }

      $crashpadDir = Join-Path $qaWebView "Crashpad\reports"
      $dmpFiles = @()
      $crashpadInaccessible = $false
      $crashpadNote = if (Test-Path $crashpadDir) {
        try {
          $dmpFiles = @(Get-ChildItem -Path $crashpadDir -Filter "*.dmp" -File -ErrorAction Stop)
          "Crashpad('$crashpadDir'): $($dmpFiles.Count) .dmp file(s)"
        } catch {
          $crashpadInaccessible = $true
          "Crashpad('$crashpadDir'): inaccessible ($($_.Exception.Message))"
        }
      } else {
        "Crashpad('$crashpadDir'): directory not initialized"
      }

      $afterDiffs = Compare-AppDataBaseline -Before $baselineBefore -After (Get-AppDataBaseline -Directories $qaProfileAppDataDirs)
      $sw04.Stop()

      $incompleteRoots = @($rootStatuses | Where-Object { $_ -match "inaccessible" })
      if (-not $exitFinal.ExitedCleanly -or @($exitFinal.OrphanedMpvPids).Count -gt 0 -or $afterDiffs.Count -gt 0 -or @($crashHits).Count -gt 0 -or @($dmpFiles).Count -gt 0 -or @($skippedLockedLogs).Count -gt 0 -or @($incompleteRoots).Count -gt 0 -or $crashpadInaccessible) {
        throw "Exit/log/crash check failed or incomplete: Exited=$($exitFinal.ExitedCleanly), SkippedIdentity=$(@($exitFinal.SkippedIdentityPids) -join ';'), OrphanedMpv=$(@($exitFinal.OrphanedMpvPids) -join ','), AppDataDiffs=$($afterDiffs.Count), CrashHits=$(@($crashHits) -join ';'), Dumps=$(@($dmpFiles).Count), SkippedLocked=$(@($skippedLockedLogs) -join ';'), Roots=[$(@($rootStatuses) -join '; ')], $crashpadNote."
      }
      $results.Add((New-QaResult -Id "QA-04" -Name "Application Logs, Crash Inspection & Clean Exit" -Status "PASS" `
        -Details "Tracked PIDs exited cleanly; 0 orphaned child mpv.exe; Roots=[$(@($rootStatuses) -join '; ')]; $(@($copiedLogs).Count) log(s) scanned (0 crash patterns); $crashpadNote; current-user AppData diffs=0; primary profile: $primaryProfileStatus" `
        -DurationMs $sw04.ElapsedMilliseconds))
    } catch {
      $sw04.Stop()
      $results.Add((New-QaResult -Id "QA-04" -Name "Application Logs, Crash Inspection & Clean Exit" -Status "FAIL" `
        -Details $_.Exception.Message -DurationMs $sw04.ElapsedMilliseconds))
    }

    # --- QA-05: CONCURRENT TWO-INSTANCE P2P SAFETY GATE ---
    $results.Add((New-QaResult -Id "QA-05" -Name "Concurrent Two-Instance P2P Isolation" -Status "BLOCKED" `
      -Details "Blocked by design: p2p.rs app_data_dir() shares epilod_p2p_pins_v1.json across concurrent instances on the same Windows user profile."))
  }
} finally {
  # Guaranteed tracked-process cleanup even on terminating errors or Ctrl+C.
  $cleanupOutcome = Stop-TrackedEpilodProcesses -ForceOnTimeout
  $trackedLeft = @($cleanupOutcome.StillRunningPids) + @($cleanupOutcome.OrphanedMpvPids)
  $sandboxDeleted = $false
  $cleanupError = $null

  if ($trackedLeft.Count -eq 0 -and $cleanupOutcome.ForcedPids.Count -eq 0 -and $cleanupOutcome.SkippedIdentityPids.Count -eq 0) {
    try {
      if (Test-Path $sandboxRoot) {
        Remove-Item -Path $sandboxRoot -Recurse -Force
      }
      $sandboxDeleted = $true
    } catch {
      $cleanupError = "Failed removing disposable sandbox '$sandboxRoot': $($_.Exception.Message)"
    }
  } else {
    $cleanupError = "Cleanup issue: StillRunning=$($cleanupOutcome.StillRunningPids -join ','), Forced=$($cleanupOutcome.ForcedPids -join ','), SkippedIdentity=$($cleanupOutcome.SkippedIdentityPids -join ';'), OrphanedMpv=$($cleanupOutcome.OrphanedMpvPids -join ','). Sandbox '$sandboxRoot' preserved."
  }

  if ($cleanupError) {
    $results.Add((New-QaResult -Id "QA-CLEANUP" -Name "Tracked Process & Sandbox Cleanup" -Status "FAIL" -Details $cleanupError))
  }

  $installerHashAfter = if (Test-Path $InstallerPath) { (Get-FileHash $InstallerPath -Algorithm SHA256).Hash } else { $null }

  $reportObj = [PSCustomObject]@{
    generatedUtc            = (Get-Date).ToUniversalTime().ToString("o")
    desktopContext          = $desktop
    primaryProfileIsolation = $primaryProfileStatus
    installerPath           = $InstallerPath
    installerSha256Before   = $installerHashBefore
    installerSha256After    = $installerHashAfter
    exePath                 = $ExePath
    exeSha256               = $exeHashBefore
    trackedPids             = $cleanupOutcome.TrackedPids
    sandboxDeleted          = $sandboxDeleted
    evidenceDirectory       = $EvidenceRoot
    results                 = $results.ToArray()
  }

  $resultsJsonPath = Join-Path $EvidenceRoot "results.json"
  $summaryPath = Join-Path $EvidenceRoot "summary.md"

  $summaryLines = @(
    "# Epilod Party v$AppVersion — Native Windows QA Summary",
    "",
    "- **Generated (UTC):** $($reportObj.generatedUtc)",
    "- **User / Desktop:** $($desktop.Username) / $($desktop.WindowStation)\$($desktop.Desktop)",
    "- **Primary Profile Isolation:** $primaryProfileStatus",
    "- **Installer SHA-256 (Before / After):** ``$installerHashBefore`` / ``$installerHashAfter``",
    "- **Tracked PIDs:** $($cleanupOutcome.TrackedPids -join ', ')",
    "- **Evidence Directory:** ``$EvidenceRoot``",
    "",
    "| ID | Test | Status | Details |",
    "| :--- | :--- | :--- | :--- |"
  )
  foreach ($r in $results) {
    $summaryLines += "| $($r.id) | $($r.name) | **$($r.status)** | $($r.details -replace '\|', '/') |"
  }

  try {
    $reportObj | ConvertTo-Json -Depth 6 | Set-Content -Path $resultsJsonPath -Encoding UTF8 -ErrorAction Stop
    Write-Host "JSON:    $resultsJsonPath"
  } catch {
    Write-Warning "Failed writing results.json to '$resultsJsonPath': $($_.Exception.Message)"
    Write-Host "=== FALLBACK RESULTS ==="
    foreach ($r in $results) { Write-Host "$($r.id) | $($r.status) | $($r.details)" }
  }

  try {
    $summaryLines | Set-Content -Path $summaryPath -Encoding UTF8 -ErrorAction Stop
    Write-Host "Summary: $summaryPath"
  } catch {
    Write-Warning "Failed writing summary.md to '$summaryPath': $($_.Exception.Message)"
    Write-Host ($summaryLines -join "`n")
  }

  Write-Host "QA Evidence directory: $EvidenceRoot"
}
