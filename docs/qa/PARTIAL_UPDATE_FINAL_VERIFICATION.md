# Epilod Party Partial-Update Final Verification Report

**Date:** 2026-12-11  
**Platform:** Windows (`win32` / PowerShell 5.1)  
**Scope:** Independent, read-only adversarial verification of the partial-updater remediation.

---

## 1. Invariant Verification Summary

| Invariant | Status | Evidence & Notes |
| :--- | :--- | :--- |
| **Partial-Update Eligibility (`is_patch_eligible_with_dir`)** | **PASS** | Verifies `epilod-install-manifest.json` via `read_receipt`, `schema_version >= 1`, non-empty `managed_files`, `mpv.exe`, `ffmpeg.exe`, `resources/fonts/` (`is_dir()`), and all 4 required font files (`Inter-Regular.ttf`, `Inter-Bold.ttf`, `NotoSansArabic-Regular.ttf`, `NotoSansArabic-Bold.ttf`). Optional components (`Syncplay`) remain optional. |
| **Fallback on Missing/Malformed Baseline** | **PASS** | `download_update_inner` and `effective_status_metrics` both gate on `is_patch_eligible` and fall back to full `Epilod.Party.Setup.exe` if eligibility fails or if `CoreUpdate` download/verification fails. |
| **Cryptographic & Integrity Chain** | **PASS** | `verify_patch_signature_with_pubkey` (`epilod-update-manifest-patch-v1`) and `verify_manifest_signature_with_pubkey` (`epilod-update-manifest-v1`) remain mandatory; `prepare_verified_updater_launch` re-verifies SHA-256, SFX payload, and optional Authenticode before spawning. |
| **Windows Reparse-Point Protection (`validate_no_reparse_points`)** | **PASS (with TOCTOU note)** | Uses `fs::symlink_metadata` + `FILE_ATTRIBUTE_REPARSE_POINT` (`0x0400`) on `target_dir`, all existing ancestors, and critical subdirectories (`.epilod-staging`, `.epilod-backup`, `resources`, `resources/mpv`, `resources/fonts`) before `recover_interrupted_transaction` or any mutation. *TOCTOU note:* Checked once at preflight, not via per-file `FILE_FLAG_OPEN_REPARSE_POINT` handles during commit. |
| **P2/P3 Findings Review** | **PASS** | `publish-release.ps1` non-Core path list is backed by `-ForceFullUpgradeOnly` and `-PatchMinVersion`; `src/lib/updater.ts` preview defaults (`isPatchUpdate: false`) are intentional. |
| **Real Windows Release E2E** | **PARTIAL / PENDING** | Not executed in this session to preserve frozen v0.3.2 / RC artifacts and avoid Release build mutations. |

---

## 2. Test Validity & Execution Evidence (Windows)

All tests below were **actually executed on Windows** and observed passing after the final remediation edits:

1. **Real Windows Filesystem Test:**
   - `engine::tests::windows_reparse_point_and_junction_targets_are_rejected_before_mutation` (`crates/epilod-installer-core/src/engine.rs`): **PASS** (within `cargo test -p epilod-installer-core`: **31/31 passed**).
   - Conditionally compiled with `#[cfg(windows)]`; creates real NTFS junctions via `cmd /c mklink /J` for `target_dir`, an ancestor directory, and `resources` subdirectory; exercises `run_install_pipeline` directly; asserts rejection (`"reparse point"`) and confirms no files were written.
2. **Cross-Platform / Desktop Unit Tests:**
   - `updater::tests::patch_eligibility_validates_complete_baseline_and_falls_back_on_missing_or_malformed_components` (`src-tauri/src/updater.rs`): **PASS** (within `cargo test -p epilod-party updater`: **3/3 passed**).
   - `cargo test -p epilod-core updater`: **6/6 passed**.
   - `node --test tests/updaterUi.test.ts`: **6/6 passed**.
   - `npx tsc --noEmit`: **0 errors**.

---

## 3. Conclusion

- **Safe to Close at Source Level:** **Yes** — all source-level P1 defects (incomplete baseline eligibility check and missing Windows reparse-point preflight guard) are resolved and verified by real Windows tests.
- **Mandatory Before Production Rollout:** Execute a local `scripts/build-installer.ps1` Release build and run `Epilod Party CoreUpdate.exe --update --dir <isolated_test_dir> --silent` against an isolated synthetic installation to complete real Windows E2E validation.
