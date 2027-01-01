# BL-03 — Windows Lifecycle, GUI Updater & Installer Compatibility Audit

**Date:** 2026-12-31  
**Mode:** Strictly read-only (no install/uninstall/update, no identity/DPAPI/settings modification, no Git mutations)  
**Installed App Observed (Read-Only):** `Epilod Party v0.6.4` at `C:\Users\20183105\AppData\Local\Epilod Party\Epilod Party.exe` (currently running, `PID 259288` — untouched)  
**Repo Version Alignment:** `0.6.4` across `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-installer/Cargo.toml`, `src-installer/tauri.conf.json`, `crates/epilod-core/Cargo.toml`, and `crates/epilod-installer-core/Cargo.toml`  
**Final Verdict:** **`READY FOR CONTROLLED LIVE VALIDATION`**

---

## 1. Native Windows Application Lifecycle

| Check | Status | Evidence & Notes |
| --- | --- | --- |
| Close & clean subsystem shutdown (`voice`, `sync`, `mpv`, `toast`) | **`PASS`** *(static)* / **`REQUIRES CONTROLLED LIVE TEST`** *(GUI)* | `src-tauri/src/lib.rs:4637-4692` handles `WindowEvent::CloseRequested`, `WindowEvent::Destroyed` (destroys toast window, calls `voice_for_destroy.shutdown()`, shuts down `sync` and `mpv`), and `RunEvent::ExitRequested` (`line 5086`). Live close/relaunch timing and zero-orphan-process exit require a controlled GUI test. |
| Relaunch persistence (identity, friends, settings, room state) | **`REQUIRES CONTROLLED LIVE TEST`** | Source stores DPAPI identity vault under `%LOCALAPPDATA%\EpilodParty\identity.v2.dpapi` and device ID under `device_id.txt` (`src-tauri/src/presence.rs:27-52`). Real close → relaunch verification of WebView2 `localStorage` + friends/settings/room state cannot be proven by unit tests alone. |
| DPAPI identity storage, validation & atomic commit | **`PASS`** *(automated & static)* | `src-tauri/src/presence.rs:97-229`: retries read 3× (`25ms`), decrypts via `CryptUnprotectData` (`CRYPTPROTECT_UI_FORBIDDEN`, entropy `epilod-dpapi-secret-v2`, `media_library.rs:1625-1689`), validates Ed25519 seed-to-pubkey derivation, writes to `.dpapi.tmp` with `sync_all()`, and atomically renames. Corrupt vault returns explicit error instead of silently regenerating a new identity. Unit test `dpapi_roundtrip_protects_and_restores_password` passes. |
| Main-app single-instance lock | **`NOT TESTABLE` / Design Gap** | `src-installer` (`epilod-setup`/`CoreUpdate`) implements `SingleInstanceGuard` (`CreateMutexW` + `WAIT_ABANDONED` recovery, `src-installer/src/windows_install.rs:124-184`). **No `CreateMutexW` / single-instance plugin was found in `src-tauri/src/lib.rs`.** Double-launch contention behavior should be noted as a low-to-medium hardening gap for post-RC or verified manually. |
| Process cleanup on exit | **`REQUIRES CONTROLLED LIVE TEST`** | Verify in Task Manager / `Get-Process` that `Epilod Party.exe`, `mpv.exe`, and any `ffmpeg.exe` child terminate cleanly after closing the window. |

---

## 2. GUI Updater Pipeline Audit

Full traced production path:
`check_for_updates` (`src-tauri/src/updater.rs:634`) → `download_update` (`line 876`) → SHA-256 + Ed25519 + SFX manifest + optional WinVerifyTrust Authenticode verification (`lines 376-426`, `1200-1210`) → `spawn_downloaded_updater` / `spawn_elevated_updater` (`lines 1239-1374`) with `--update --dir "<install_dir>" --wait-pid <pid> --relaunch` → `CoreUpdate.exe` / `Setup.exe` applies update and relaunches.

| Check | Status | Evidence & Notes |
| --- | --- | --- |
| Release manifest HTTPS host allowlist & Ed25519 signature enforcement | **`PASS`** *(static & unit)* | `crates/epilod-core/src/updater.rs:14-37`, `359-428`: strict `ALLOWED_UPDATE_HOSTS` (GitHub official hosts only), `require-signed-updates` feature enforces compile-time `EPILOD_UPDATE_PUBKEY` (`EPILOD_UPDATE_PUBKEY_SET=True` verified in current shell env, boolean only), Ed25519 signature verified on both full manifest and patch manifest. |
| Downloaded binary integrity & Authenticode guard | **`PASS`** *(static)* | Verifies SHA-256 & exact byte length, SFX internal archive non-empty & `pkg_manifest.version >= expected_version` (`verify_sfx_payload_matches`, `lines 376-391`), and runs WinVerifyTrust (`Get-AuthenticodeSignature`) if a PE `WIN_CERTIFICATE` table is present (`lines 395-426`). |
| Elevation TOCTOU lock (`SEC-004`) | **`PASS`** *(static)* | `spawn_elevated_updater` (`lines 1303-1319`) holds a read-only `FILE_SHARE_READ` handle across `ShellExecuteW("runas")` and uses `%SystemRoot%\System32` as `lpDirectory`. |
| `v0.6.4` patch weight & receipt compatibility | **`PASS`** *(live read-only)* | Inspected `C:\Users\20183105\AppData\Local\Epilod Party\`: `epilod-install-manifest.json` (`schemaVersion=1`, `version=0.6.4`, `managedCount=17`), `resources/mpv/mpv.exe` & `ffmpeg.exe` present, all 4 required fonts present, and **all 6/6** `REQUIRED_WEIGHT_FILES` present (`campplus_sv_16k.epcw`, `dec_icassp2022.epcw`, `dpdfnet2_48khz_hr.epcw`, `dpdfnet8_48khz_hr.epcw`, `gtcrn_dereverb.epcw`, `silero_vad.epcw`). Matches `is_patch_eligible_with_dir` (`src-tauri/src/updater.rs:238-311`). |
| Cache cleanup & corrupt-cache purge | **`PASS`** *(static)* | Corrupt/mismatched downloads trigger `purge_corrupt_cache()` (`lines 1200-1210`); startup cleanup runs asynchronously after `1500ms` (`lines 191-202`). |
| Live `check_for_updates` / download / `CoreUpdate.exe --relaunch` end-to-end | **`REQUIRES CONTROLLED LIVE TEST`** | Cannot be executed without a real newer release artifact and replacing the installed app (strictly prohibited in this read-only audit). |

---

## 3. Installer & Application Compatibility

| Check | Status | Evidence & Notes |
| --- | --- | --- |
| Installed version vs repo manifests | **`PASS`** | Registry `DisplayVersion=0.6.4` and `epilod-install-manifest.json` `version=0.6.4` match all 7 repo manifests (`0.6.4`). |
| Installer single-instance & handoff lock | **`PASS`** *(static)* | `SingleInstanceGuard` (`src-installer/src/windows_install.rs:124-184`) uses `CreateMutexW`, waits `5_000ms` in silent/update mode, and recovers `WAIT_ABANDONED` after crashed prior runs. |
| Disk-space & ACL pre-checks before apply | **`PASS`** *(static)* | `src-tauri/src/updater.rs:1223-1234` requires `size_bytes + 64 MB` free disk space and checks directory ACL writability to decide `needs_elevation`. |
| User-data safety during update | **`PASS`** *(design)* | App binaries live in `%LOCALAPPDATA%\Epilod Party\`; user identity (`identity.v2.dpapi`), device ID, and update cache live separately in `%LOCALAPPDATA%\EpilodParty\`. Installer updates only receipt-managed files and preserves user data. |
| Actual file-lock / `--wait-pid` / `--relaunch` recovery under live execution | **`REQUIRES CONTROLLED LIVE TEST`** | Requires testing against an actual update package when next release (`> 0.6.4`) is cut. |

---

## 4. Test Coverage Separation

- **Verified by automated tests (prior passing runs, no re-run required here):**
  - `epilod-core`: `319/319` (includes semver, URL validation, manifest/signature parsing, SHA-256 verification, cache cleanup).
  - `epilod-installer-core`: `32/32` (includes partial `CoreUpdate` rejecting fresh install, preserving `mpv` + receipt on upgrade, `--relaunch` CLI parsing).
  - `src-tauri` unit tests (`cloud_sync` `15/15`, `stream_host` `62/62`, `stream_viewer` `16/16`, `turn` `21/21`, `power` `3/3`, `p2p` `83/83` + 2 ignored, `dpapi` roundtrip).
- **NOT verified by unit tests (requires controlled single-PC live check):**
  - GUI close → zero-orphan-process check → relaunch persistence of identity, friends, settings, and room state.
  - Live `check_for_updates` HTTP fetch against GitHub Releases (safe read-only check when user opens Settings → Updates).
  - Live `CoreUpdate.exe --update --dir ... --wait-pid ... --relaunch` swap and relaunch recovery (requires a `> 0.6.4` test release).

---

## 5. Prioritized Remaining Release Blockers / Gaps

1. **P2 — Controlled Single-PC Lifecycle Smoke Test (no second PC or `epilod-qa` account needed):** Close the running `v0.6.4` app cleanly, confirm zero lingering `Epilod Party`/`mpv`/`ffmpeg` processes, relaunch, and verify identity, friends, settings, and room connection persist against the newly deployed `epilod-sync` (`1702980f`).
2. **P2 — Controlled Updater Dry-Check:** From Settings → About/Updates in the running `v0.6.4` GUI, click **Check for updates** (read-only) to confirm GitHub Releases manifest fetch succeeds cleanly without TLS/redirect/JSON errors.
3. **P3 — Main-App Single-Instance Guard (post-RC hardening candidate):** `epilod-party` does not currently hold a single-instance mutex (unlike `epilod-setup`). Confirm whether preventing dual-instance launches is desired in a future release.
4. **P3 — Full `CoreUpdate.exe --relaunch` E2E:** Naturally validated when cutting the next release (`v0.6.5+`) and upgrading from `v0.6.4` (all 6 `.epcw` weights, 4 fonts, `mpv.exe`, `ffmpeg.exe`, and `epilod-install-manifest.json` are already in place).

---

## 6. Safe Single-PC Validation Plan

1. **Lifecycle & production sync check (5 min, zero data risk):**
   - Note current identity/friend tag, settings, and friend list in the running `Epilod Party v0.6.4`.
   - Close Epilod Party via the window close button.
   - Run `Get-Process | ? { $_.ProcessName -match 'epilod|mpv|ffmpeg' }` — confirm empty within ~5 seconds.
   - Relaunch from Start Menu / desktop shortcut.
   - Confirm same identity/friend tag, friends online state, and settings persist cleanly.
2. **Read-only updater check (1 min, zero install risk):**
   - Open Settings → Updates → Check for Updates.
   - Confirm it reports `Up to date (v0.6.4)` cleanly with zero network/signature errors.
3. **Do NOT install an unverified patch over the daily app.** Validate `CoreUpdate.exe --relaunch` once the next signed release (`> 0.6.4`) is staged.

---

## 7. Final Verdict

**`READY FOR CONTROLLED LIVE VALIDATION`**

- Zero code blockers or incompatible `v0.6.4` install artifacts were found on this PC.
- All 6/6 `.epcw` weights, 4/4 fonts, `mpv.exe`, `ffmpeg.exe`, and `epilod-install-manifest.json` (`schemaVersion=1`, `version=0.6.4`) match current updater patch-eligibility rules.
- No app install/uninstall/update, identity/DPAPI/settings modification, Cloudflare change, or Git mutation occurred.
