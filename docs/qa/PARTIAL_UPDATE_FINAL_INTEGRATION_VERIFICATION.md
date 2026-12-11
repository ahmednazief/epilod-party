# Epilod Party Partial-Update Final Integration Verification Report

**Date:** 2026-12-11  
**Mode:** Strictly Read-Only Integration Verification  
**Final Verdict:** **PASS WITH LIMITATIONS**

---

## 1. Real Tauri-to-CoreUpdate Production Call Chain

1. **Discovery & Manifest Verification:** `src-tauri/src/lib.rs::update_check` -> `src-tauri/src/updater.rs::check_for_updates` -> fetches `DEFAULT_MANIFEST_URL` (`https://github.com/ahmednazief/epilod-party/releases/latest/download/epilod-update-manifest.json`) -> `epilod_core::updater::parse_and_validate_manifest_with_signature` (validates SemVer, `ALLOWED_UPDATE_HOSTS`, SHA-256, size bounds, Ed25519 `v1` signature, and independent `patch-v1` signature).
2. **Package Selection:** `is_patch_eligible_with_dir` verifies `InstallReceipt`, `mpv.exe`, `ffmpeg.exe`, `resources/fonts/` (`is_dir()`), and required font files; `effective_status_metrics` exposes `effective_size_bytes` and `is_patch_update`.
3. **Download & Integrity:** `update_download` -> `download_update` -> `download_update_inner` downloads `Epilod Party CoreUpdate-<ver>.exe.part` (or falls back to `Setup.exe`), verifies exact byte size, SHA-256 (`verify_downloaded_installer`), and SFX payload version (`verify_sfx_payload_matches`).
4. **Launch & Restart:** `update_apply_and_restart` -> `prepare_verified_updater_launch` (re-verifies SHA-256, SFX payload, Authenticode, disk space, ACLs) -> `spawn_downloaded_updater` (`--update --dir <install_dir> --wait-pid <pid> --relaunch`) -> shuts down `autosync`, `intro_detect`, `voice`, `mpv`, `sync`, and exits.

---

## 2. Invariant Classification

| Layer / Invariant | Classification | Evidence |
| :--- | :---: | :--- |
| **Source-Level Correctness** | **PASS** | `epilod-core` (6/6), `epilod-installer-core` (31/31), `epilod-party` (3/3), `tests/updaterUi.test.ts` (6/6), `tsc --noEmit` (0 errors). |
| **Installer / `CoreUpdate.exe` CLI E2E** | **PASS** | Real Windows Release `Setup.exe` & `CoreUpdate.exe` tested in isolated `%TEMP%`: fresh install, `CoreUpdate`, empty-dir rejection, NTFS junction rejection, truncated SFX rejection, idempotent reapply, `os error 32` locked-file rollback & retry, and user-data preservation. |
| **Actual Tauri Integration E2E (`check_for_updates` -> `download_update` -> `CoreUpdate.exe`)** | **UNVERIFIED** | `DEFAULT_MANIFEST_URL` and `ALLOWED_UPDATE_HOSTS` are hardcoded to GitHub Releases, and no `CoreUpdate`-enabled release (`v0.3.9+`) is published yet. |
| **Real Application Restart (`--relaunch`) & Post-Update GUI Health** | **UNVERIFIED** | Silent CLI mode (`--silent`) was tested without `--relaunch` GUI startup. |

---

## 3. Conclusion

- **Safe at Source & Installer CLI Level:** Yes.
- **Required Before Full Production Rollout:** Publish a `v0.3.9+` release (or staged GitHub Release) and run one live `check_for_updates` -> `download_update` -> `update_apply_and_restart` -> `--relaunch` GUI cycle on Windows.
