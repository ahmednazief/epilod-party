# Epilod Party — Phase 07 Video Synchronization & Media Player Findings (`v0.4.3`)

**Audit Phase:** Phase 07 (Batch 2)  
**Domains Covered:** `D08` (Video Sync 8.1–8.6), `D09` (Media Player & Playback)  
**Baseline Commit:** `4f5b24c`  
**Executed Evidence:** `epilod-core` (`syncplay`, `cloud_sync`, `matching`, `media_align`, `subtitle_sync`, `intro_detect`, `mpv_ipc`), `epilod-party` (`mpv::tests`, `autosync`, `subtitles`, `thumbnails`, `intro`, `cloud_sync`), `playback_sync_audit.test.ts`, `mediaLifecycleRegression.test.ts`, `fileMismatch.test.ts`, `autoNext.test.ts`, `mediaPlayback.test.mjs` (`phase01-*.txt`).  
**Blocked / Partial Scope:** Live 2-PC `mpv.exe` video sync (`BLK-001`), `subtitles::tests::live_search_and_download_movie_and_series_subtitles` (`BLK-007`), and mounted `WatchRoom.tsx` DOM/HWND E2E (`BLK-008`).

---

## 1. Layered Verification Summary (`D08`, `D09`)

| Subsystem | Inspected Modules | Executed Unit/Reg Tests | Verdict | Notes |
| --- | --- | --- | --- | --- |
| **Distributed Sync (`D08`)** | `cloud_sync/mod.rs`, `syncplay/mod.rs`, `epilod-core::{cloud_sync,syncplay}` | `cloud_sync` + `syncplay` + `playback_sync_audit.test.ts` | `PARTIAL` | NTP clock, drift controller, `loadGen`, `needs_initial_media_sync` verified in unit tests; 2-PC live sync blocked (`BLK-001`) |
| **File Match, Auto-Open & Scene Align (`D08`)** | `sparse_align.rs`, `matching.rs`, `media_align.rs`, `usePartyFileMismatch.ts`, `fileMismatch.ts` | `matching`, `media_align`, `mediaLifecycleRegression`, `fileMismatch`, `autoNext` | `PARTIAL` | `sparse_align.rs` has **0** Rust unit tests; `sourceAlignment.test.ts` is `SOURCE_REGEX_ONLY` (`DEF-011`) |
| **Embedded `mpv` Player (`D09`)** | `mpv/{mod,hwnd,ipc,process}.rs`, `WatchRoom.tsx`, `TransportBar.tsx`, `PlaybackPanel.tsx` | `mpv_ipc` + `mpv` (`19` tests in `mod`/`ipc`/`hwnd`) + `audioDelay`, `loopAndMute`, `mediaPlayback.test.mjs` | `FAIL` (`DEF-025, DEF-026`) | `mpv/process.rs` has **0** unit tests; `mpv_load_stream_url` lacks DNS-rebinding check (`DEF-025`); `WindowEvent::Destroyed` skips `mpv.stop_and_clear()` (`DEF-026`) |
| **Subtitles, Magic Sync & OpenSubtitles (`D08, D09`)** | `subtitles.rs`, `autosync.rs`, `opensubtitles.rs`, `SubtitlePanel.tsx` | `subtitle_sync` + `autosync` (`14`) + `subtitles` (`4`, 1 ignored) | `PARTIAL` | Live OpenSubtitles network test ignored (`BLK-007`); `onlineSubtitles.test.ts` regex-only |
| **Thumbnails, Intro Skip & Resume (`D09`)** | `thumbnails.rs`, `intro.rs`, `resume.ts` | `thumbnails` (`7`), `intro` (`2`), `intro_detect` | `PARTIAL` | `ffmpeg` assigned to `KILL_JOB` (`job_object.rs`); `skipIntro.test.ts` regex-only |

---

## 2. Confirmed Phase 07 Defects

### `DEF-025` [`P3` Low — `D01.3` / `D09`] `mpv_load_stream_url` Validates Stream Host Syntactically Only (DNS Rebinding Risk) & Has No UI Exposure
- **Location:** [validation.rs](file:///d:/My%20Projects/Applications/Epilod-Party/crates/epilod-core/src/validation.rs#L373-L411), [lib.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/lib.rs) (`mpv_load_stream_url`), [mpv.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/lib/mpv.ts)
- **Root Cause:** Unlike `dm_extras.rs::fetch_link_preview` (which resolves DNS and rejects private/loopback/link-local IPs before connecting), `validate_stream_url()` only checks literal IP syntax and `.local`/`.internal` suffixes before passing the URL to `mpv`. A compromised WebView or DNS-rebinding hostname resolving to `127.0.0.1` / `169.254.169.254` is not blocked.
- **Remediation:** Resolve hostname A/AAAA records in Rust before `loadfile` (or keep internal-only behind a feature flag if unused in UI).

### `DEF-026` [`P3` Low — `D09` / `D13`] `WindowEvent::Destroyed` Skips Graceful `mpv.stop_and_clear()`, Relying on `KILL_JOB`
- **Location:** [lib.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/lib.rs) (`tauri::WindowEvent::Destroyed`)
- **Root Cause:** Window destruction stops voice, persists error reports, and spawns `sync_shutdown.disconnect()`, but never calls `mpv.stop_and_clear()`. While `KILL_JOB` (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) terminates `mpv.exe` on main process exit, any hang before process exit leaves `mpv` unstopped and bypasses clean IPC quit.
- **Remediation:** Call `mpv.stop_and_clear()` explicitly in `WindowEvent::Destroyed`.
