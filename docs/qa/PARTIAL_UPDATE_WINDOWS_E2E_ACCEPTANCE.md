# Epilod Party Partial-Update Windows E2E Acceptance Report

**Date:** 2026-12-11  
**Platform:** Windows (`win32`)  
**Verdict:** **PASS WITH LIMITATIONS** (All real Windows Release binary E2E scenarios executed locally in an isolated temp directory passed; live GitHub Releases HTTP download/publish was not executed per no-publish constraint).

---

## 1. Release Build Artifacts (`scripts/build-installer.ps1 -AllowUnsignedUpdates`)

- **Command:** `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-installer.ps1 -AllowUnsignedUpdates`
- **Exit Code:** `0` (Duration: 7m 58s)
- **Generated Artifacts:**
  - `target/release/Epilod Party Setup.exe`: **66,457,448 bytes (63.38 MB)**, 11 verified files, SHA-256 `867b3c92fe8d506130e2006fceedfeb5d7117a659cb73d558fd827f24d6e86c5`
  - `target/release/Epilod Party CoreUpdate.exe`: **30,409,360 bytes (29.00 MB)**, 1 verified file (`ComponentId::Core`), **54.2% smaller** than full `Setup.exe`
  - `target/release/epilod-update-manifest.json`: Generated and signed with Ed25519 public key `abfbd5876a34cc9ea15ebcbf011cb796173a7c76cd46d3bf659fee1a58b50310`

---

## 2. Isolated Windows E2E Execution Results (Real Production Binaries)

All scenarios below were executed in an isolated temporary directory (`%TEMP%\epilod_e2e_1797011097229`) without touching the user's actual installation or frozen release artifacts.

| Scenario | Binary & Command | Exit Code | Observed Result & Evidence |
| :--- | :--- | :---: | :--- |
| **1. Fresh Install** | `Epilod Party Setup.exe --install --dir <AppDir> --silent` | `0` | Installed `v0.3.9`, `managedFiles=11`, `Epilod Party.exe` SHA-256 `32240FF51B8127BE7EE84FE5BD002B6B3DA95D85BD112072EAD2F2E0911B2988`, `mpv.exe` SHA-256 `3EA89FE7A4284B25DFF3C72E1BDE83E27324C90CFC4A074FE679293D19EE7C85`. |
| **2. Valid Partial Update (`CoreUpdate`) + User-Data Preservation** | `Epilod Party CoreUpdate.exe --update --dir <AppDir> --silent` | `0` | Updated `v0.3.9` cleanly; `managedFiles=11` preserved; `mpv.exe` SHA-256 unchanged (`mpvUnchanged=True`); `Epilod Party.exe` SHA-256 verified (`exeValid=True`); synthetic user file `synthetic-user-note.txt` preserved (`userDataOk=True`). |
| **3. Partial Update on Empty Directory** | `Epilod Party CoreUpdate.exe --update --dir <EmptyDir> --silent` | `1` | Rejected with: `"This is a Core-only patch update and requires an existing Epilod Party installation. Please download and run the full Epilod.Party.Setup.exe installer."` `EmptyDir` remained empty (`0` files). |
| **4. NTFS Junction / Reparse-Point Rejection** | `Epilod Party Setup.exe --install --dir <JunctionDir> --silent` | `1` | Rejected with: `"Refusing installation: '...JunctionTarget' is a Windows symlink or junction (reparse point)."` `RealTarget` remained empty (`0` files). |

---

## 3. Scenarios Verified via Automated Integration Tests (Not Re-Run as Separate Manual Binaries)

- **Missing baseline component triggering full-update fallback:** Verified by `epilod-party` test `patch_eligibility_validates_complete_baseline_and_falls_back_on_missing_or_malformed_components` (**PASS**).
- **Interrupted update followed by retry & failed update rollback:** Verified by `epilod-installer-core` tests `interrupted_backup_recovery_restores_original_files`, `tx_journal_recovery_deletes_orphaned_new_files_and_reverts_integration`, and `transactional_rollback_restores_previous_version_on_integration_failure` (**PASS**).
- **Invalid signature & payload hash rejection:** Verified by `epilod-core` test `patch_manifest_signature_validates_independently_and_falls_back_on_tampering` and `epilod-party` test `prepare_verified_updater_launch_purges_tampered_cached_installer` (**PASS**).
- **Insufficient disk space:** Verified by `epilod-installer-core` test `preflight_budget_rejects_when_insufficient_space_for_staging_plus_uninstaller` (**PASS**).

---

## 4. Remaining Limitations

- **Live GitHub Releases Download:** Not executed in this acceptance run because publishing/uploading a release is prohibited by constraints.
