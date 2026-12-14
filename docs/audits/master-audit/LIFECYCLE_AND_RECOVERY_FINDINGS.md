# Epilod Party — Phase 10 Application Lifecycle, Crash Recovery & Error Reporting Findings (`v0.4.3`)

**Audit Phase:** Phase 10 (Batch 2)  
**Domains Covered:** `D13` (Lifecycle: Startup, Runtime, Shutdown, Recovery), `D26` (Error Handling & Crash Reporting)  
**Baseline Commit:** `4f5b24c`  
**Raw Evidence Log:** [phase10-error-report-tests.txt](file:///d:/My%20Projects/Applications/Epilod-Party/docs/audits/master-audit/evidence/test-logs/phase10-error-report-tests.txt)  
*(Note: Phase 16 Installer & Updater findings will be appended to this document in Batch 4.)*

---

## 1. Layered Verification Summary (`D13`, `D26`)

| Lifecycle Stage | Inspected Modules | Executed Tests | Verdict | Notes |
| --- | --- | --- | --- | --- |
| **Startup & Single-Instance** | `lib.rs` (`setup`, 2s watchdog, 4s show fallback, deep-link pipe), `main.tsx` | `error_report::tests` (`6/6`), `job_object::tests` (`1/1`) | `PARTIAL` | Cold-start desktop launch & missing `mpv.exe`/`WebView2` failure paths require Windows desktop VM (`BLK-004`/`BLK-005`) |
| **Runtime & Error Handling** | `ErrorBoundary.tsx`, `main.tsx` (`unhandledrejection`), `error_report.rs`, `logger.ts` | `error_report::tests` (`6/6`), `diag.test.js` | `PARTIAL` | Bounded disk queue (`32`), 30s dedup, secret/user-path redaction verified |
| **Shutdown & Child Cleanup** | `App.tsx` (`WindowCloseFlushController`), `lib.rs` (`WindowEvent::Destroyed`), `job_object.rs` | `userdataSyncCoordinator.test.mjs` | `FAIL` (`DEF-026`) | Pending domain writes flush on `onCloseRequested`; `KILL_JOB` kills `mpv`/`ffmpeg`; `WindowEvent::Destroyed` skips `mpv.stop_and_clear()` (`DEF-026`) |
| **Sleep / Wake & Crash Recovery** | `lib.rs`, `presence.rs`, `cloud_sync/mod.rs`, `voice.rs`, `p2p.rs` | None (OS power event) | `FAIL` (`DEF-030`) | Zero `WM_POWERBROADCAST` / `PBT_APMRESUMEAUTOMATIC` handler in `src-tauri` (`DEF-030`) |

---

## 2. Confirmed Phase 10 Defects

### `DEF-030` [`P2` Medium — `D13` / `D06.6` / `D14`] No Windows Sleep/Wake (`WM_POWERBROADCAST`) Listener for Proactive Reconnect & Audio/TURN Recovery
- **Location:** [src-tauri/Cargo.toml](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/Cargo.toml#L44) (`Win32_System_Power` enabled), [src-tauri/src/lib.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/lib.rs)
- **Root Cause:** Although `Win32_System_Power` is enabled in `Cargo.toml`, no module registers a `WM_POWERBROADCAST` window-hook or power notification callback for `PBT_APMSUSPEND` / `PBT_APMRESUMEAUTOMATIC`. After Windows sleep/wake, WebSockets (`RoomDO`, `PresenceDO`), TURN allocations, and WASAPI audio streams wait passively for stale socket/heartbeat timeouts (up to 60–90s) before recovering.
- **Remediation:** Register a Windows power-state listener on the main HWND (or hidden message window) to proactively trigger `presence_reconnect`, `sync_reconnect`, TURN credential refresh, and WASAPI device re-probe on `PBT_APMRESUMEAUTOMATIC`.

#### Cross-Referenced Defect Affecting Phase 10
- **`DEF-026` (`P3`):** `WindowEvent::Destroyed` skips graceful `mpv.stop_and_clear()`, relying solely on `KILL_JOB`.

---

## 3. Phase 16 — Installation, Partial/Full Updates & Uninstallation (`D25`)

**Raw Evidence Log:** [phase16-installer-updater-tests.txt](file:///d:/My%20Projects/Applications/Epilod-Party/docs/audits/master-audit/evidence/test-logs/phase16-installer-updater-tests.txt) (`epilod-installer-core` `31/31` pass; `updater::tests` `4/4` pass; `src-installer` `4/4` pass in `phase01-cargo-tests.txt`).

### 3.1 Verified Hardening (`v0.4.3`)
- **Elevation TOCTOU Mitigated (`SEC-004`, `updater.rs:1295-1335`):** `updater.rs` now holds an exclusive-write `FILE_SHARE_READ_ONLY` handle across `ShellExecuteW("runas")`, runs the elevated process with `System32` as working directory, re-verifies SHA-256 + SFX payload + optional Authenticode immediately before launch, and self-heals by purging tampered cache files (`prepare_verified_updater_launch_purges_tampered_cached_installer` passes).
- **Release Ed25519 Fail-Closed (`epilod-core/src/updater.rs:369-428`):** Release builds (`#[cfg(not(debug_assertions))]`) fail closed if `EPILOD_UPDATE_PUBKEY` is missing; patch eligibility checks `install-receipt.json` and semver bounds.
- **Transactional Installer Engine (`epilod-installer-core`):** Per-entry SHA-256 verification, zip-slip/drive/reserved-name blocking, Windows NTFS junction/reparse-point rejection (`windows_reparse_point_and_junction_targets_are_rejected_before_mutation` passes), disk-budget preflight, `.epilod-backup` transactional rollback on failure, and manifest-scoped uninstall preserving user data.

### 3.2 Remaining Limitations & Blocked Items (`D25`)
- **`verify_authenticode_if_signed` (`updater.rs:381`):** Returns `Ok(())` if the PE has no Authenticode signature (relies on Ed25519 manifest signature when `EPILOD_UPDATE_PUBKEY` is embedded).
- **Live Elevated SFX Execution (`BLK-005`):** Live elevated install/upgrade/uninstall on Windows OS cannot be executed under read-only/frozen-installer rules (`PARTIAL` — unit-verified in temp sandboxes only).
