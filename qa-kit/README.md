# Epilod Party v0.3.2 — Native Windows QA Automation Kit

Self-contained native Windows QA scripts designed to run inside a **normal interactive Windows PowerShell session (`WinSta0\Default`)** under a dedicated standard Windows user (`epilod-qa`).

> **Important:** Do **not** run this kit inside the Antigravity sandbox desktop (`WinSta0\exebox-*`). The preflight gate (`QA-00`) intentionally blocks execution if `WinSta0\Default` is not active.

## Contents
- `Run-EpilodQa.ps1` — Main PowerShell entry-point script with safety gates, UI Automation checks, multi-resolution screenshots, log collection, and structured JSON/Markdown reporting.
- `lib\QaHelpers.ps1` — Win32 (`CopyFromScreen`, window sizing), `.NET UIAutomationClient`, isolated process launch, clean-exit checks, and `ffmpeg` synthetic multi-track media generator.

## One-Time Setup (Developer)
1. From an elevated Administrator PowerShell prompt, create a **standard** local Windows user `epilod-qa`:
   ```powershell
   $pw = Read-Host -AsSecureString "Enter password for epilod-qa"
   New-LocalUser -Name "epilod-qa" -Password $pw -FullName "Epilod QA"
   ```
2. Sign in interactively as `epilod-qa` (Switch User / local console / RDP).
3. Verify the frozen v0.3.2 installer SHA-256 (`084F1A5645ED590CA8FF8098934FC5C3B91916369D2D8E82E27747F97DCEFEC9`) and run the installer once inside `epilod-qa` so the app installs to `C:\Users\epilod-qa\AppData\Local\Epilod Party\Epilod Party.exe`.

## Running the QA Kit
Open a normal PowerShell window inside `epilod-qa`'s `WinSta0\Default` desktop and run:
```powershell
cd "D:\My Projects\Applications\Epilod-Party\qa-kit"
.\Run-EpilodQa.ps1
```

Optional flags:
- `-EvidenceRoot "C:\Users\Public\epilod-qa-evidence"` — write screenshots, logs, `results.json`, and `summary.md` to a shared folder readable by your primary profile.
- `-SkipMediaTests` — skip synthetic `ffmpeg` media generation.
- `-AllowNonQaUser` — override the `epilod-qa` username check (still enforces `LOCALAPPDATA`, `APPDATA`, and `WEBVIEW2_USER_DATA_FOLDER` isolation + primary AppData baseline diffing).

## Safety Guarantees
- Verifies frozen installer SHA-256 before and after execution.
- Refuses to run if an existing `Epilod Party` or `mpv` process is active.
- Tracks every launched `Epilod Party.exe` PID immediately upon creation and only cleans up tracked PIDs and their child `mpv.exe` processes inside a top-level `try/finally` block.
- Isolates `LOCALAPPDATA`, `APPDATA`, and `WEBVIEW2_USER_DATA_FOLDER` in `%TEMP%`. When running as `epilod-qa`, primary developer profile (`20183105`) isolation is enforced by the Windows user-profile boundary and explicitly reported as `NOT VERIFIED - protected by Windows user-profile isolation boundary` rather than requesting elevation or reading `20183105`'s files.
- Collects logs recursively with relative paths preserved and scans for panic/fatal/Crashpad dump indicators.
- Marks `QA-02B` (Settings persistence assertion), `QA-03` (native file-picker playback), and `QA-05` (concurrent two-instance P2P) as `BLOCKED` rather than faking `PASS`.
