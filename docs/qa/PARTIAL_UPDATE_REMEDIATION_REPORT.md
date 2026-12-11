# Epilod Party Partial-Update Remediation Report

**Date:** 2026-12-11  
**Scope:** Narrowly scoped remediation of P1 findings from `docs/qa/PARTIAL_UPDATE_SYSTEM_AUDIT.md`.  
**Updated Verdict:** **PASS WITH LIMITATIONS** (all code-level P1 findings resolved and verified by automated tests; real Windows Release E2E `build-installer.ps1` + `CoreUpdate.exe --update` execution remains pending).

---

## 1. Exact Code Changes

### 1.1 Authoritative Partial-Update Eligibility (`src-tauri/src/updater.rs`)
- **Function:** `is_patch_eligible_with_dir(release: &ReleaseManifest, install_dir: Option<&Path>) -> bool`
- **Before:** Only checked `INSTALL_RECEIPT_FILENAME` existence and `mpv.exe` existence.
- **After:**
  - Validates `epilod-install-manifest.json` parses cleanly via `read_receipt(dir)` with `schema_version >= 1` and non-empty `managed_files`.
  - Verifies `mpv.exe` (`resources/mpv/mpv.exe` or `mpv.exe`) is a regular file.
  - Verifies `ffmpeg.exe` (`resources/mpv/ffmpeg.exe` or `ffmpeg.exe`) is a regular file.
  - Verifies `resources/fonts` is a directory (`is_dir()`) containing `Inter-Regular.ttf`, `Inter-Bold.ttf`, `NotoSansArabic-Regular.ttf`, and `NotoSansArabic-Bold.ttf`.
  - Leaves optional components (such as `Syncplay`) optional so legitimate installations without them are not rejected.
  - Falls back to full `Epilod.Party.Setup.exe` whenever any check fails.

### 1.2 Windows Reparse-Point / Junction Hardening (`crates/epilod-installer-core/src/engine.rs`)
- **Functions:** `is_reparse_point_or_symlink(path: &Path)` and `validate_no_reparse_points(target_dir: &Path)`
- **Before:** `run_install_pipeline` validated archive entry paths (`sanitize_relative_path`) but did not inspect `target_dir`, its ancestors, or subdirectories for Windows symlinks/junctions (`FILE_ATTRIBUTE_REPARSE_POINT`) before mutating files.
- **After:**
  - Before `recover_interrupted_transaction` or any file write/delete, `validate_no_reparse_points(&target_dir)` inspects `target_dir`, all existing ancestors, and critical subdirectories (`.epilod-staging`, `.epilod-backup`, `resources`, `resources/mpv`, `resources/fonts`) using `fs::symlink_metadata` + `FILE_ATTRIBUTE_REPARSE_POINT` (`0x0400`).
  - Rejects any reparse point/symlink/junction with a clear error before any installation mutation occurs.

### 1.3 P2/P3 Review
- `publish-release.ps1`: Static non-Core path list is backed by `-ForceFullUpgradeOnly` and `-PatchMinVersion` overrides; no defect found.
- `src/lib/updater.ts`: Preview-mode defaults (`isPatchUpdate: false`) are intentional for non-Tauri browser preview; no defect found.

---

## 2. New Regression Tests & Observed Results

- `cargo test -p epilod-core updater`: **6 passed, 0 failed**
- `cargo test -p epilod-installer-core`: **31 passed, 0 failed**
  - Added `engine::tests::windows_reparse_point_and_junction_targets_are_rejected_before_mutation` (verifies Windows `mklink /J` junction on target dir, ancestor dir, and `resources` subdirectory are all rejected before any file mutation).
- `cargo test -p epilod-party updater`: **3 passed, 0 failed**
  - Added `updater::tests::patch_eligibility_validates_complete_baseline_and_falls_back_on_missing_or_malformed_components` (verifies valid baseline without optional syncplay, missing `mpv.exe`, missing `ffmpeg.exe`, missing `fonts/`, `fonts` as a file, missing/malformed receipt, and fallback to full `Setup.exe`).
- `node --test tests/updaterUi.test.ts`: **6 passed, 0 failed**
- `npx tsc --noEmit`: **0 errors**

---

## 3. Real Windows E2E Status & Remaining Limitations

- **Real Windows E2E (`build-installer.ps1` + `CoreUpdate.exe --update`):** Not executed in this session to avoid modifying Release build outputs or frozen release artifacts.
- **Remaining Manual Validation:** Run `scripts/build-installer.ps1` locally and test `Epilod Party CoreUpdate.exe --update --dir <isolated_test_dir> --silent` against an isolated synthetic installation.
