# BL-03 — Windows Live Validation Report (`Epilod Party v0.6.4`)

**Date:** 2026-12-31  
**Mode:** Controlled single-PC live validation (Phase A, Phase B, and Phase C completed)  
**Installed Executable:** `C:\Users\20183105\AppData\Local\Epilod Party\Epilod Party.exe` (`v0.6.4`; old `PID 259288` → new **`PID 348244`**)  
**Overall Status:** **Phase A `PASS` · Phase B `LIFECYCLE VALIDATION PASS WITH LIMITATIONS` · Phase C `Defense-in-depth gap`**

---

## 1. Phase A — Non-Disruptive Checks

### 1.1 Running Process & Tree Inspection (`PASS`)

| Process | PID | Parent PID | Executable Path | Version | Started |
| --- | --- | --- | --- | --- | --- |
| `Epilod Party.exe` | **`259288`** | `13400` | `C:\Users\20183105\AppData\Local\Epilod Party\Epilod Party.exe` | `FileVersion=0.6.4` / `ProductVersion=0.6.4` | `2026-12-31 04:39:17` |
| `msedgewebview2.exe` | `260708` | `259288` | `...\EdgeWebView\Application\159.0.4402.78\msedgewebview2.exe` | — | `2026-12-31 04:39:17` |
| `msedgewebview2.exe` (×6 sub-children) | `257764`, `256964`, `85744`, `259120`, `260352`, `259400` | `260708` | WebView2 runtime | — | `2026-12-31 04:39:17–34` |

- **Orphan processes:** **None detected.**
- **Active `mpv.exe` / `ffmpeg.exe` processes:** **None running** (`NO_MPV_OR_FFMPEG_RUNNING`).

### 1.2 Updater UI Inspection (`PASS` with minor P3 fallback note)

- `src/components/SettingsModal.tsx` binds `updateStatus = useUpdaterStore((s) => s.status)` and `checkForUpdates = useUpdaterStore((s) => s.checkForUpdates)`.
- Calling `check_for_updates` (`src-tauri/src/updater.rs:634`) fetches `DEFAULT_MANIFEST_URL` over HTTPS (with fallback to `DEFAULT_RELEASES_API_URL`), validates JSON/semver/signature, updates in-memory `last_checked_unix` / `latest_release`, and does **not** download, stage, or modify user data or installed binaries.
- **Minor cosmetic note (P3):** A few fallback strings in `SettingsModal.tsx` still read `"0.1.5"` (`lines 3226, 3271, 3434`) or `"0.1.0"` (`line 4032`) when `updateStatus?.currentVersion` is undefined (newer sites already use `"0.6.4"`).

### 1.3 Read-Only Update Check (`PASS` — Up to Date)

Direct read-only HTTPS GET of the exact manifest URL used by `check_for_updates` (no installer downloaded, staged, or applied):

```text
GET https://github.com/ahmednazief/epilod-party/releases/latest/download/epilod-update-manifest.json
→ 302 Found → https://github.com/ahmednazief/epilod-party/releases/download/v0.6.4/epilod-update-manifest.json
→ 200 OK (1,671 bytes, Last-Modified: Mon, 28 Dec 2026 21:30:25 GMT)
```

| Field | Value |
| --- | --- |
| Update Channel | GitHub Releases `latest` |
| Installed Version | `0.6.4` |
| Latest Manifest Version | **`0.6.4`** (`UpToDate` — no newer version available) |
| Full Installer Listed | `Epilod Party Setup.exe` (`66,886,701` bytes, `minSupportedVersion: "0.1.0"`, Ed25519 signature present) |
| Patch Updater Listed | `Epilod Party CoreUpdate.exe` (`11,930,794` bytes, `minSupportedVersion: "0.5.3"`) |
| App Data / Install Dir Modified? | **No** |

---

## 2. Phase B — Controlled Lifecycle Test (`LIFECYCLE VALIDATION PASS WITH LIMITATIONS`)

Executed after explicit user authorization. **No `Stop-Process`, `taskkill`, `TerminateProcess`, installer, updater, or data modification was used.**

### 2.1 Pre-Close Safety Checks (`PASS`)

- Re-verified `PID 259288` = `C:\Users\20183105\AppData\Local\Epilod Party\Epilod Party.exe`, `FileVersion=0.6.4`, `ProductVersion=0.6.4`, `MAIN_WINDOW_HANDLE=31853516`, `RESPONDING=True`.
- Recorded child tree: 1 direct `msedgewebview2.exe` (`PID 260708`) + 6 sub-children (`257764`, `256964`, `85744`, `259120`, `260352`, `259400`).
- Active media/updater check: `OTHER_MEDIA_OR_UPDATER_COUNT=0` (no `mpv.exe`, `ffmpeg.exe`, `CoreUpdate`, or `epilod-setup`).
- Network baseline: `1` established TCP connection (`PID 259288` → port `443`, Presence WebSocket).
- Persistence baseline (metadata only; zero contents printed):
  - `identity.v2.dpapi`: `SIZE=691`, `MTIME=2026-12-08T21:52:46.7458562Z`, SHA-256 prefix `40E3EA09`
  - `device_id.txt`: `SIZE=28`, `MTIME=2026-12-08T21:52:46.3990996Z`, SHA-256 prefix `844D89FC`

### 2.2 Normal Application Closure & Cleanup (`PASS`)

- Sent standard window close (`CloseMainWindow()` / `WM_CLOSE`): `WM_CLOSE_SENT=True`.
- Main process exited naturally: **`MAIN_EXITED=True`** in **`522 ms`**.
- Old child process cleanup: **`SURVIVING_OLD_CHILDREN_COUNT=0`** (all 7 `msedgewebview2.exe` children exited cleanly).
- Orphan check: **`REMAINING_EPILOD_OR_MEDIA_COUNT=0`** (zero `Epilod Party`, `mpv.exe`, or `ffmpeg.exe`).

### 2.3 Relaunch & Post-Relaunch Process Tree (`PASS`)

- Relaunched exact installed executable: `C:\Users\20183105\AppData\Local\Epilod Party\Epilod Party.exe`.
- **`MAIN_PROCESS_COUNT=1`**, new **`PID 348244`**, `FILE_VERSION=0.6.4`, `RESPONDING=True`, `WINDOW_TITLE=Epilod Party`.
- New child tree: `1` direct `msedgewebview2.exe` (`PID 257500`) + `5` sub-children.
- Orphan media check: **`MEDIA_ORPHAN_COUNT=0`**.
- Presence connection re-established: **`NEW_MAIN_TCP_CONNS=1`** (`PID 348244` → port `443` `Established`).

### 2.4 Persistence Verification (`PASS` on disk integrity / `NOT TESTABLE` for visual UI items)

| Persistence Check | Status | Evidence |
| --- | --- | --- |
| `identity.v2.dpapi` preserved untouched (no first-run/regeneration) | **`PASS`** | Exact match: `SIZE=691`, `MTIME=2026-12-08T21:52:46.7458562Z`, SHA-256 prefix `40E3EA09`. |
| `device_id.txt` preserved untouched | **`PASS`** | Exact match: `SIZE=28`, `MTIME=2026-12-08T21:52:46.3990996Z`, SHA-256 prefix `844D89FC`. |
| Friends list, avatar/profile state & UI settings rendered intact | **`NOT TESTABLE`** *(visual)* | Cannot inspect inside WebView2 DOM headlessly from CLI; confirmed live window (`RESPONDING=True`, Presence TCP `443` re-established) and zero data modification. Quick visual glance in the relaunched window recommended. |

### 2.5 Visual Persistence Verification Addendum (2026-12-31, Read-Only)

- **Process re-check:** `PID 348244` is no longer running (`PID_348244_RUNNING=false`, `EPILOD_PROC_COUNT=0`, `MEDIA_COUNT=0`). Per strict constraint, the application was **not** restarted or relaunched.
- **Visual-inspection capability:** No native desktop/WebView2 GUI screenshot or DOM inspection tool is available in this environment (and screenshots could expose private identity/friend data).
- **Results (honest — never inferred from disk state):**

| Visual Check | Status | Reason |
| --- | --- | --- |
| Existing friends list & friend entries | **`NOT TESTABLE`** | `PID 348244` is no longer running; no native GUI visual inspection tool available. |
| Avatar & profile state | **`NOT TESTABLE`** | `PID 348244` is no longer running; no native GUI visual inspection tool available. |
| Application settings & preferences | **`NOT TESTABLE`** | `PID 348244` is no longer running; no native GUI visual inspection tool available. |
| Normal startup without first-run / recovery prompts | **`NOT TESTABLE`** | `PID 348244` is no longer running; relaunch window was not visually inspected. |

### 2.6 Phase B Final Verdict

**`LIFECYCLE VALIDATION PASS WITH LIMITATIONS`**

*(Unchanged: graceful `WM_CLOSE`, `522ms` exit, 7/7 WebView2 cleanup, zero orphans, clean relaunch as `PID 348244`, Presence TCP `443` reconnect, and byte-for-byte DPAPI/device-ID persistence all passed; visual GUI confirmation of friends/avatar/settings/prompts remains `NOT TESTABLE` and requires a quick manual glance when you next open Epilod Party.)*

---

## 3. Phase C — Single-Instance Investigation (Read-Only)

- **Classification:** **`Defense-in-depth gap`**
- **Can a second instance launch today?** **Yes.** No `tauri-plugin-single-instance`, `CreateMutexW`, or existing-window focus/handoff mechanism exists for the main `epilod-party` app (`src-tauri/src/lib.rs`, `src-tauri/src/main.rs`). Only `epilod-setup` / `CoreUpdate` implements `SingleInstanceGuard` (`src-installer/src/windows_install.rs:124-184`).
- **Possible user-visible consequences of accidental double-launch:**
  1. Duplicate WebSocket connections to `PresenceDO` / `RoomDO` sharing the same `device_id.txt` and `watcher_id`.
  2. Potential voice capture/playback device contention if both windows join a voice room.
  3. Last-writer-wins races on WebView2 `localStorage` preferences.
  4. Rare rename contention if both instances ever wrote `identity.v2.dpapi` simultaneously (atomic `.dpapi.tmp` rename minimizes corruption risk).
- **Existing mitigation:** None for the main GUI app (`src-tauri`); `src-installer` protects installer/updater execution only.
- **No code modified.**

---

## 4. Results Matrix

| Area | Status | Notes |
| --- | --- | --- |
| Updater UI | **`PASS`** | Wired to `check_for_updates`; minor P3 hardcoded fallback strings (`"0.1.5"`/`"0.1.0"`) noted. |
| Read-only update check | **`PASS`** | GitHub `latest` manifest returns `v0.6.4` (`UpToDate`); no download/install performed. |
| Process tree / orphan check (pre-close) | **`PASS`** | `PID 259288` + 7 WebView2 children; zero `mpv`/`ffmpeg`/orphans. |
| Process lifecycle (close & relaunch) | **`PASS`** | `PID 259288` exited in `522ms` via `WM_CLOSE`; 7/7 WebView2 children exited; relaunched cleanly as `PID 348244` (`v0.6.4`, `RESPONDING=True`, TCP `443` re-established). |
| Persistence across relaunch | **`PASS`** *(disk)* / **`NOT TESTABLE`** *(visual)* | `identity.v2.dpapi` and `device_id.txt` byte-for-byte identical (same size, mtime, SHA-256 prefix); visual friends/avatar/settings glance remains manual. |
| Single-instance behavior | **`Defense-in-depth gap`** | Second launch possible; no main-app mutex in `src-tauri`. |

Git working tree preserved untouched (`staged=0`, `unstaged=46`; no update install, deployment, release, commit, push, or destructive operation).
