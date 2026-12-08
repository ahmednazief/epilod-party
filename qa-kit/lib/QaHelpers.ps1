Set-StrictMode -Version Latest

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms

if (-not ([System.Management.Automation.PSTypeName]'EpilodQaWin32').Type) {
  Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class EpilodQaWin32 {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  public sealed class WindowCandidate {
    public IntPtr Handle;
    public uint OwningPid;
    public string Title;
    public int Width;
    public int Height;
    public bool IsVisible;
    public bool IsToolWindow;
  }

  [DllImport("user32.dll")] public static extern IntPtr GetProcessWindowStation();
  [DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(uint dwThreadId);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool GetUserObjectInformation(IntPtr hObj, int nIndex, StringBuilder pvInfo, int nLength, out int lpnLengthNeeded);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }

  public static string GetObjectName(IntPtr handle) {
    var sb = new StringBuilder(256);
    int needed;
    return GetUserObjectInformation(handle, 2, sb, sb.Capacity * 2, out needed)
      ? sb.ToString()
      : ("ERR_" + Marshal.GetLastWin32Error());
  }

  public static uint GetWindowOwningPid(IntPtr hWnd) {
    uint pid;
    GetWindowThreadProcessId(hWnd, out pid);
    return pid;
  }

  public static WindowCandidate[] GetTopLevelWindowsForPid(uint targetPid) {
    var list = new List<WindowCandidate>();
    EnumWindows((hWnd, lParam) => {
      uint pid;
      GetWindowThreadProcessId(hWnd, out pid);
      if (pid != targetPid) return true;

      int len = GetWindowTextLength(hWnd);
      var sb = new StringBuilder(len + 1);
      if (len > 0) GetWindowText(hWnd, sb, sb.Capacity);

      RECT r;
      GetWindowRect(hWnd, out r);
      int exStyle = GetWindowLong(hWnd, -20); // GWL_EXSTYLE
      bool isTool = (exStyle & 0x00000080) != 0; // WS_EX_TOOLWINDOW

      list.Add(new WindowCandidate {
        Handle = hWnd,
        OwningPid = pid,
        Title = sb.ToString(),
        Width = Math.Max(0, r.Right - r.Left),
        Height = Math.Max(0, r.Bottom - r.Top),
        IsVisible = IsWindowVisible(hWnd),
        IsToolWindow = isTool
      });
      return true;
    }, IntPtr.Zero);
    return list.ToArray();
  }
}
"@
}

function Get-DesktopContextInfo {
  $ws = [EpilodQaWin32]::GetObjectName([EpilodQaWin32]::GetProcessWindowStation())
  $dt = [EpilodQaWin32]::GetObjectName([EpilodQaWin32]::GetThreadDesktop([EpilodQaWin32]::GetCurrentThreadId()))
  $proc = [System.Diagnostics.Process]::GetCurrentProcess()
  $logonUi = [bool](Get-Process -Name "LogonUI" -ErrorAction SilentlyContinue)
  return [PSCustomObject]@{
    Username        = $env:USERNAME
    SessionId       = $proc.SessionId
    UserInteractive = [Environment]::UserInteractive
    WindowStation   = $ws
    Desktop         = $dt
    ScreenLocked    = $logonUi
    IsDefaultDesktop = ($ws -eq "WinSta0" -and $dt -eq "Default" -and -not $logonUi -and [Environment]::UserInteractive)
  }
}

function Get-AppDataBaseline {
  param([string[]]$Directories)
  $result = @()
  foreach ($d in $Directories) {
    if (Test-Path $d) {
      $files = @(Get-ChildItem -Path $d -Recurse -File -Force -ErrorAction SilentlyContinue)
      $maxWrite = ($files | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1).LastWriteTimeUtc
      $result += [PSCustomObject]@{
        Path             = $d
        Exists           = $true
        FileCount        = $files.Count
        MaxLastWriteUtc  = if ($maxWrite) { $maxWrite.ToString("o") } else { $null }
      }
    } else {
      $result += [PSCustomObject]@{
        Path             = $d
        Exists           = $false
        FileCount        = 0
        MaxLastWriteUtc  = $null
      }
    }
  }
  return ,$result
}

function Compare-AppDataBaseline {
  param(
    [object[]]$Before,
    [object[]]$After
  )
  if ($null -eq $Before -or $null -eq $After) {
    throw "Compare-AppDataBaseline received null baseline input (BeforeNull=$($null -eq $Before), AfterNull=$($null -eq $After))."
  }
  $beforeArr = @($Before)
  $afterArr  = @($After)
  if ($beforeArr.Count -ne $afterArr.Count -or $beforeArr.Count -eq 0) {
    throw "Compare-AppDataBaseline count mismatch (Before=$($beforeArr.Count), After=$($afterArr.Count))."
  }
  $diffs = @()
  for ($i = 0; $i -lt $beforeArr.Count; $i++) {
    $b = $beforeArr[$i]
    $a = $afterArr[$i]
    if ($b.Exists -ne $a.Exists -or $b.FileCount -ne $a.FileCount -or $b.MaxLastWriteUtc -ne $a.MaxLastWriteUtc) {
      $diffs += [PSCustomObject]@{
        Path        = $b.Path
        BeforeFiles = $b.FileCount
        AfterFiles  = $a.FileCount
        BeforeWrite = $b.MaxLastWriteUtc
        AfterWrite  = $a.MaxLastWriteUtc
      }
    }
  }
  return ,$diffs
}

function New-QaResult {
  param(
    [string]$Id,
    [string]$Name,
    [ValidateSet("PASS", "FAIL", "BLOCKED", "NOT_EXECUTED")]
    [string]$Status,
    [string]$Details,
    [long]$DurationMs = 0,
    [string[]]$Screenshots = @()
  )
  return [PSCustomObject]@{
    id           = $Id
    name         = $Name
    status       = $Status
    details      = $Details
    durationMs   = $DurationMs
    screenshots  = $Screenshots
    timestampUtc = (Get-Date).ToUniversalTime().ToString("o")
  }
}

$script:TrackedEpilodProcesses = New-Object System.Collections.Generic.List[object]

function Get-TrackedEpilodPids {
  return @($script:TrackedEpilodProcesses.ToArray() | ForEach-Object { $_.Pid })
}

function Test-TrackedProcessIdentity {
  param([object]$Entry)
  $p = Get-Process -Id $Entry.Pid -ErrorAction SilentlyContinue
  if (-not $p) {
    return [PSCustomObject]@{ Exists = $false; Verified = $false; Process = $null; Reason = "Exited" }
  }
  if ($p.ProcessName -ne $Entry.ProcessName) {
    return [PSCustomObject]@{ Exists = $true; Verified = $false; Process = $null; Reason = "ProcessName mismatch (expected '$($Entry.ProcessName)', got '$($p.ProcessName)')" }
  }
  $actualStartUtc = $null
  try { $actualStartUtc = $p.StartTime.ToUniversalTime() } catch { $actualStartUtc = $null }
  if (-not $Entry.StartTimeUtc -or -not $actualStartUtc -or ($actualStartUtc -ne $Entry.StartTimeUtc)) {
    return [PSCustomObject]@{ Exists = $true; Verified = $false; Process = $null; Reason = "StartTime mismatch or unavailable" }
  }
  return [PSCustomObject]@{ Exists = $true; Verified = $true; Process = $p; Reason = "Verified" }
}

function Get-TrackedChildMpvPids {
  param([object[]]$ParentEntries)
  if (-not $ParentEntries -or $ParentEntries.Count -eq 0) { return @() }
  $mpvProcs = @(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'mpv.exe'" -ErrorAction SilentlyContinue)
  $matched = @()
  foreach ($m in $mpvProcs) {
    $parent = $ParentEntries | Where-Object { $_.Pid -eq [int]$m.ParentProcessId } | Select-Object -First 1
    if ($parent -and $parent.StartTimeUtc -and $m.CreationDate) {
      if ($m.CreationDate.ToUniversalTime() -ge $parent.StartTimeUtc) {
        $matched += [int]$m.ProcessId
      }
    }
  }
  return $matched
}

function Get-UiaControlsSnapshot {
  param(
    [System.Windows.Automation.AutomationElement]$Root,
    [int]$MaxItems = 30
  )
  if (-not $Root) { return ,@() }
  $all = $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  $items = @()
  if ($all) {
    foreach ($el in $all) {
      if ($items.Count -ge $MaxItems) { break }
      $name = $el.Current.Name
      $ct = $el.Current.ControlType.ProgrammaticName
      if ($name -or ($ct -eq "ControlType.Edit")) {
        $items += "$ct`:'$name'"
      }
    }
  }
  return ,$items
}

function Select-AppWindowCandidates {
  param(
    [object[]]$Windows,
    [uint32]$ExpectedPid,
    [string]$ExpectedTitle = "Epilod Party",
    [int]$MinWidth = 400,
    [int]$MinHeight = 300
  )
  if ($null -eq $Windows) { return ,@() }
  $matched = @($Windows | Where-Object {
    [uint32]$_.OwningPid -eq $ExpectedPid -and
    $_.IsVisible -eq $true -and
    $_.IsToolWindow -eq $false -and
    $_.Title -eq $ExpectedTitle -and
    $_.Width -ge $MinWidth -and
    $_.Height -ge $MinHeight
  } | Sort-Object { $_.Width * $_.Height } -Descending)
  return ,$matched
}

function Test-WindowOwnership {
  param(
    [IntPtr]$Handle,
    [int]$ExpectedPid
  )
  if ($Handle -eq [IntPtr]::Zero) { return $false }
  if (-not [EpilodQaWin32]::IsWindow($Handle)) { return $false }
  $owner = [EpilodQaWin32]::GetWindowOwningPid($Handle)
  return ([int]$owner -eq $ExpectedPid)
}

function Start-IsolatedEpilod {
  param(
    [string]$ExePath,
    [string]$LocalDir,
    [string]$RoamingDir,
    [string]$WebViewDir,
    [int]$WindowTimeoutSec = 25,
    [int]$UiaTimeoutSec = 25,
    [string]$ExpectedTitle = "Epilod Party",
    [string]$ReadyButtonPattern = "Preferences|Create Room|Join with code|Friends & Direct Messages|Edit profile and avatar|Settings|Open Settings",
    [string]$ReadyEditPattern = "Your display name|Syncplay Room Name",
    [string]$TimeoutScreenshotPath = ""
  )

  New-Item -ItemType Directory -Path $LocalDir, $RoamingDir, $WebViewDir -Force | Out-Null

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $ExePath
  $psi.WorkingDirectory = Split-Path $ExePath
  $psi.UseShellExecute = $false
  $psi.EnvironmentVariables["LOCALAPPDATA"] = $LocalDir
  $psi.EnvironmentVariables["APPDATA"] = $RoamingDir
  $psi.EnvironmentVariables["WEBVIEW2_USER_DATA_FOLDER"] = $WebViewDir

  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $proc = [System.Diagnostics.Process]::Start($psi)
  if (-not $proc) {
    throw "Failed to start '$ExePath'."
  }
  # Register full process identity immediately after creation.
  $startUtc = $null
  try { $startUtc = $proc.StartTime.ToUniversalTime() } catch { $startUtc = $null }
  $trackedEntry = $script:TrackedEpilodProcesses | Where-Object { $_.Pid -eq [int]$proc.Id } | Select-Object -First 1
  if (-not $trackedEntry) {
    $trackedEntry = [PSCustomObject]@{
      Pid          = [int]$proc.Id
      ProcessName  = "Epilod Party"
      StartTimeUtc = $startUtc
      WindowHandle = [IntPtr]::Zero
    }
    [void]$script:TrackedEpilodProcesses.Add($trackedEntry)
  }

  $btnCond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Button
  )
  $editCond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Edit
  )

  $hwnd = [IntPtr]::Zero
  $rootEl = $null
  $buttons = $null
  $readyControl = $null
  $windowMs = $null
  $maxLoops = ([Math]::Max($WindowTimeoutSec, $UiaTimeoutSec)) * 5

  for ($i = 0; $i -lt $maxLoops; $i++) {
    $proc.Refresh()
    if ($proc.HasExited) {
      throw "Epilod Party (PID $($proc.Id)) exited prematurely with code $($proc.ExitCode)."
    }

    $allWins = [EpilodQaWin32]::GetTopLevelWindowsForPid([uint32]$proc.Id)
    $candidates = Select-AppWindowCandidates -Windows $allWins -ExpectedPid ([uint32]$proc.Id) -ExpectedTitle $ExpectedTitle -MinWidth 400 -MinHeight 300
    if ($candidates.Count -gt 0 -and $null -eq $windowMs) {
      $windowMs = $sw.ElapsedMilliseconds
    }

    foreach ($cand in $candidates) {
      try {
        $candEl = [System.Windows.Automation.AutomationElement]::FromHandle($cand.Handle)
        if (-not $candEl) { continue }
        $candBtns = $candEl.FindAll([System.Windows.Automation.TreeScope]::Descendants, $btnCond)
        if ($candBtns) {
          foreach ($b in $candBtns) {
            if ($b.Current.Name -and ($b.Current.Name -match $ReadyButtonPattern)) {
              $readyControl = "Button:$($b.Current.Name)"
              $hwnd = $cand.Handle
              $rootEl = $candEl
              $buttons = $candBtns
              break
            }
          }
        }
        if (-not $readyControl) {
          $candEdits = $candEl.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCond)
          if ($candEdits) {
            foreach ($ed in $candEdits) {
              if ($ed.Current.Name -and ($ed.Current.Name -match $ReadyEditPattern)) {
                $readyControl = "Edit:$($ed.Current.Name)"
                $hwnd = $cand.Handle
                $rootEl = $candEl
                $buttons = $candBtns
                break
              }
            }
          }
        }
        if ($readyControl) { break }
      } catch {
        # Candidate window may still be initializing; continue polling.
      }
    }

    if ($readyControl) { break }
    Start-Sleep -Milliseconds 200
  }

  $uiReadyMs = $sw.ElapsedMilliseconds
  if (-not $readyControl -or $hwnd -eq [IntPtr]::Zero) {
    $allWins = [EpilodQaWin32]::GetTopLevelWindowsForPid([uint32]$proc.Id)
    $winDesc = @($allWins | ForEach-Object { "HWND=$($_.Handle):$($_.Width)x$($_.Height):Vis=$($_.IsVisible):Tool=$($_.IsToolWindow):Title='$($_.Title)'" })
    $largeCandidates = Select-AppWindowCandidates -Windows $allWins -ExpectedPid ([uint32]$proc.Id) -ExpectedTitle $ExpectedTitle -MinWidth 400 -MinHeight 300
    $snap = @()
    $shotInfo = "none"
    if ($largeCandidates.Count -gt 0) {
      $diagHwnd = $largeCandidates[0].Handle
      try {
        $diagEl = [System.Windows.Automation.AutomationElement]::FromHandle($diagHwnd)
        $snap = Get-UiaControlsSnapshot -Root $diagEl -MaxItems 25
      } catch {
        $snap = @("UIA_ERR:$($_.Exception.Message)")
      }
      if ($TimeoutScreenshotPath) {
        try {
          $dim = Capture-WindowScreenshot -Handle $diagHwnd -OutPath $TimeoutScreenshotPath
          $shotInfo = "$TimeoutScreenshotPath ($dim)"
        } catch {
          $shotInfo = "capture failed: $($_.Exception.Message)"
        }
      }
    } else {
      $shotInfo = "skipped (no visible non-tool >=400x300 '$ExpectedTitle' window found; refused 16x16 helper fallback)"
    }
    throw "React UI readiness timed out after ${UiaTimeoutSec}s (PID=$($proc.Id), Windows=[$($winDesc -join '; ')], Controls=[$($snap -join '; ')], TimeoutScreenshot=$shotInfo)."
  }

  $trackedEntry.WindowHandle = $hwnd

  return [PSCustomObject]@{
    Process      = $proc
    Pid          = $proc.Id
    Handle       = $hwnd
    RootElement  = $rootEl
    WindowMs     = if ($null -ne $windowMs) { $windowMs } else { $uiReadyMs }
    UiReadyMs    = $uiReadyMs
    ReadyControl = $readyControl
    ButtonCount  = if ($buttons) { $buttons.Count } else { 0 }
  }
}

function Stop-TrackedEpilodProcesses {
  param(
    [int]$TimeoutMs = 10000,
    [switch]$ForceOnTimeout
  )
  $trackedEntries = $script:TrackedEpilodProcesses.ToArray()
  $trackedPids = @($trackedEntries | ForEach-Object { $_.Pid })
  $stillRunning = @()
  $forcedPids = @()
  $skippedIdentity = @()
  $exitCodes = @{}

  foreach ($entry in $trackedEntries) {
    try {
      $check = Test-TrackedProcessIdentity -Entry $entry
      if (-not $check.Exists) { continue }
      if (-not $check.Verified) {
        $skippedIdentity += "$($entry.Pid) ($($check.Reason))"
        continue
      }

      $p = $check.Process
      if (-not $p.HasExited) {
        if (Test-WindowOwnership -Handle $entry.WindowHandle -ExpectedPid $entry.Pid) {
          [void][EpilodQaWin32]::PostMessage($entry.WindowHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
          $exited = $p.WaitForExit($TimeoutMs)
        } else {
          $exited = $false
        }
        if (-not $exited -and $ForceOnTimeout) {
          $recheck = Test-TrackedProcessIdentity -Entry $entry
          if ($recheck.Verified) {
            Stop-Process -Id $entry.Pid -Force -ErrorAction SilentlyContinue
            Start-Sleep -Milliseconds 300
            $forcedPids += $entry.Pid
          } elseif ($recheck.Exists) {
            $skippedIdentity += "$($entry.Pid) ($($recheck.Reason))"
          }
        }
      }

      $after = Test-TrackedProcessIdentity -Entry $entry
      if ($after.Exists -and $after.Verified -and -not $after.Process.HasExited) {
        $stillRunning += $entry.Pid
      } elseif ($after.Exists -and $after.Verified) {
        $exitCodes["$($entry.Pid)"] = $after.Process.ExitCode
      }
    } catch {
      $skippedIdentity += "$($entry.Pid) (Cleanup error: $($_.Exception.Message))"
    }
  }

  Start-Sleep -Milliseconds 500
  $orphanedMpv = @(Get-TrackedChildMpvPids -ParentEntries $trackedEntries)
  if ($orphanedMpv.Count -gt 0 -and $ForceOnTimeout) {
    foreach ($mpvPid in $orphanedMpv) {
      $mp = Get-Process -Id $mpvPid -ErrorAction SilentlyContinue
      if ($mp -and $mp.ProcessName -eq "mpv") {
        Stop-Process -Id $mpvPid -Force -ErrorAction SilentlyContinue
      }
    }
    Start-Sleep -Milliseconds 300
    $orphanedMpv = @(Get-TrackedChildMpvPids -ParentEntries $trackedEntries)
  }

  return [PSCustomObject]@{
    TrackedPids         = $trackedPids
    ExitedCleanly       = ($stillRunning.Count -eq 0 -and $forcedPids.Count -eq 0 -and $skippedIdentity.Count -eq 0)
    StillRunningPids    = $stillRunning
    ForcedPids          = $forcedPids
    SkippedIdentityPids = $skippedIdentity
    ExitCodes           = $exitCodes
    OrphanedMpvPids     = $orphanedMpv
  }
}

function Capture-WindowScreenshot {
  param(
    [IntPtr]$Handle,
    [string]$OutPath,
    [int]$Width = 0,
    [int]$Height = 0
  )
  [EpilodQaWin32]::ShowWindow($Handle, 9) | Out-Null
  [EpilodQaWin32]::SetForegroundWindow($Handle) | Out-Null
  if ($Width -gt 0 -and $Height -gt 0) {
    [EpilodQaWin32]::MoveWindow($Handle, 40, 40, $Width, $Height, $true) | Out-Null
  }
  Start-Sleep -Milliseconds 400
  $rect = New-Object EpilodQaWin32+RECT
  [EpilodQaWin32]::GetWindowRect($Handle, [ref]$rect) | Out-Null
  $w = [Math]::Max(1, $rect.Right - $rect.Left)
  $h = [Math]::Max(1, $rect.Bottom - $rect.Top)
  $bmp = New-Object System.Drawing.Bitmap($w, $h)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($rect.Left, $rect.Top, 0, 0, (New-Object System.Drawing.Size($w, $h)))
  $bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose()
  $bmp.Dispose()
  return "${w}x${h}"
}

function Get-UiaButtonNames {
  param([System.Windows.Automation.AutomationElement]$Root)
  $cond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Button
  )
  $items = $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
  $names = @()
  foreach ($item in $items) {
    if ($item.Current.Name) { $names += $item.Current.Name }
  }
  return $names
}

function Invoke-UiaButton {
  param(
    [System.Windows.Automation.AutomationElement]$Root,
    [string]$NamePattern
  )
  $cond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Button
  )
  $items = $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
  foreach ($item in $items) {
    if ($item.Current.Name -match $NamePattern) {
      try {
        $inv = $item.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
        $inv.Invoke()
        return "InvokePattern:$($item.Current.Name)"
      } catch {
        $br = $item.Current.BoundingRectangle
        if ($br.Width -gt 0 -and $br.Height -gt 0) {
          $cx = [int]($br.Left + $br.Width / 2)
          $cy = [int]($br.Top + $br.Height / 2)
          [EpilodQaWin32]::SetCursorPos($cx, $cy) | Out-Null
          [EpilodQaWin32]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
          [EpilodQaWin32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
          return "MouseClick:$($item.Current.Name)@${cx},${cy}"
        }
      }
    }
  }
  return $null
}

function New-DisposableTestMedia {
  param(
    [string]$FfmpegPath,
    [string]$MediaDir
  )
  New-Item -ItemType Directory -Path $MediaDir -Force | Out-Null
  $srtPath = Join-Path $MediaDir "qa-sample.srt"
  $mkvPath = Join-Path $MediaDir "qa-sample-multitrack.mkv"

  @"
1
00:00:00,200 --> 00:00:04,500
Epilod QA Subtitle Track 1

2
00:00:04,700 --> 00:00:09,500
Seek and Track Verification
"@ | Set-Content -Path $srtPath -Encoding UTF8

  $args = @(
    "-y",
    "-f", "lavfi", "-i", "testsrc=size=640x360:rate=24:duration=10",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=10",
    "-f", "lavfi", "-i", "sine=frequency=660:duration=10",
    "-i", $srtPath,
    "-map", "0:v", "-map", "1:a", "-map", "2:a", "-map", "3:s",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-c:s", "srt",
    "-metadata:s:a:0", "title=Audio 440Hz", "-metadata:s:a:1", "title=Audio 660Hz",
    "-metadata:s:s:0", "title=English QA",
    $mkvPath
  )
  $proc = Start-Process -FilePath $FfmpegPath -ArgumentList $args -NoNewWindow -Wait -PassThru
  if ($proc.ExitCode -ne 0 -or -not (Test-Path $mkvPath)) {
    throw "ffmpeg failed to generate disposable test media (exit $($proc.ExitCode))."
  }
  return [PSCustomObject]@{
    MkvPath = $mkvPath
    SrtPath = $srtPath
  }
}
