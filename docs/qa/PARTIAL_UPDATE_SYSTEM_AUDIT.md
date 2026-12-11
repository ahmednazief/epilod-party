# Epilod Party Partial-Update & Application-Update System Audit

**Audit Date:** 2026-12-11  
**Scope:** Read-only, adversarial audit of the entire Epilod Party update and partial-update (`CoreUpdate`) pipeline across Rust, Tauri, TypeScript/React, installer engine, and release scripts.  
**Overall Verdict:** **PASS WITH LIMITATIONS**

---

## 1. Actual Architecture & Complete Update Flow

Epilod Party uses a two-tier signed self-extracting (SFX) installer architecture:
1. **Full Installer (`Epilod.Party.Setup.exe`):** Contains all 4 components (`Core`, `Mpv`, `Fonts`, `Syncplay`).
2. **Partial Core Patch (`Epilod.Party.CoreUpdate.exe`):** Contains only `ComponentId::Core` (`is_partial: true`, `included_components: [Core]`), produced by `epilod-pack --components core`.

### Lifecycle & State Machine
1. **Update Detection & Version Comparison:**
   - `src-tauri/src/lib.rs` (`update_check`) calls `src-tauri/src/updater.rs` (`check_for_updates`).
   - Fetches `https://github.com/ahmednazief/epilod-party/releases/latest/download/epilod-update-manifest.json` (with fallback to GitHub Releases API `DEFAULT_RELEASES_API_URL` on 404/transient error).
   - `crates/epilod-core/src/updater.rs` (`parse_and_validate_manifest_with_signature`) parses `ReleaseManifest`, validates SemVer (`compare_semver`), HTTPS allowlist (`ALLOWED_UPDATE_HOSTS`), SHA-256 format, size bounds (`MIN_INSTALLER_BYTES..=MAX_INSTALLER_BYTES`), and Ed25519 signature (`verify_manifest_signature_with_pubkey`).
   - Optional `patch: Option<PatchPackageManifest>` is validated independently via `verify_patch_signature_with_pubkey` (`epilod-update-manifest-patch-v1`). If `patch` fails validation or signature verification, `manifest.patch` is dropped (`None`) while keeping the main `ReleaseManifest` valid for full-Setup fallback.
2. **Package Selection (`CoreUpdate` vs `Setup`):**
   - `src-tauri/src/updater.rs` (`is_patch_eligible_with_dir`) checks:
     - `manifest.patch` is present and signature-verified.
     - `CURRENT_APP_VERSION >= patch.min_supported_version`.
     - `read_hkcu_install_location()` exists, contains `epilod-install-manifest.json` (`INSTALL_RECEIPT_FILENAME`), and contains `mpv.exe`.
   - `effective_status_metrics` reports `effective_size_bytes` and `is_patch_update` to the frontend (`AppUpdateStatusDto`).
3. **Download & Caching:**
   - `download_update` -> `download_update_inner` attempts `download_package_inner` for `CoreUpdate` (`Epilod Party CoreUpdate-<ver>.exe.part`) if eligible.
   - Supports resumable HTTP range downloads (`stream_https_download_resumable`) and Windows proxy fallback (`download_via_windows_proxy_fallback`).
   - On non-cancel failure (e.g., 404 or hash mismatch) of `CoreUpdate`, `download_update_inner` automatically falls back to `Epilod.Party.Setup.exe`.
   - Verifies exact byte size, SHA-256 (`verify_downloaded_installer`), and SFX payload version (`verify_sfx_payload_matches`) before renaming `.part` to final `.exe` and writing `update-ready-<ver>.json` (`CachedReadyMetadata`).
4. **Launch, Shutdown, Extraction, & Rollback:**
   - `update_apply_and_restart` (`src-tauri/src/lib.rs`) acquires `ApplyGuard`, calls `prepare_verified_updater_launch` (re-verifying SHA-256, SFX payload, optional Authenticode, disk space, and ACL writability).
   - Spawns `CoreUpdate.exe` or `Setup.exe` with `--update --dir <install_dir> --wait-pid <pid> --relaunch` (or elevated via `spawn_elevated_updater`).
   - Shuts down `autosync`, `intro_detect`, `voice`, `mpv`, and `sync`, then exits.
   - `epilod-installer-core` (`run_install_pipeline` in `engine.rs`) recovers any interrupted transaction, verifies existing files by SHA-256 (`ReusedVerified`), extracts changed files to `.epilod-staging`, backs up replaced/obsolete files to `.epilod-backup`, commits atomically, updates `epilod-install-manifest.json` (preserving non-included component records when `is_partial == true`), and cleans up backups.

### Source of Truth
- **Current Installed Version:** `CURRENT_APP_VERSION` (`env!("CARGO_PKG_VERSION")` in `epilod-core/src/updater.rs`).
- **Target Version & Compatibility:** `ReleaseManifest.version`, `min_supported_version`, and `PatchPackageManifest.min_supported_version`.
- **File Hashes & Sizes:** `PackageManifest.entries` inside the SFX archive + `epilod-install-manifest.json` (`InstallReceipt`) on disk.

---

## 2. Exact Files & Functions Responsible

| Stage | File | Key Functions / Symbols |
| :--- | :--- | :--- |
| Manifest & Crypto | `crates/epilod-core/src/updater.rs` | `ReleaseManifest`, `PatchPackageManifest`, `manifest_signing_message`, `patch_signing_message`, `parse_and_validate_manifest_with_signature` |
| Partial Packing | `crates/epilod-installer-core/src/archive.rs` | `classify_component`, `pack_directory_filtered`, `PackageManifest` (`is_partial`, `included_components`) |
| Pack CLI | `crates/epilod-installer-core/src/bin/epilod_pack.rs` | `--components`, `--attach-sfx`, `--write-update-manifest` (`--patch-exe`, `--patch-url`, `--patch-min-version`) |
| Install/Rollback Engine | `crates/epilod-installer-core/src/engine.rs` | `run_install_pipeline`, `recover_interrupted_transaction`, `tx_log.backup_and_remove`, `tx_log.rollback` |
| Install Receipt | `crates/epilod-installer-core/src/receipt.rs` | `InstallReceipt`, `read_receipt`, `write_receipt_atomic`, `build_receipt` |
| Desktop Updater | `src-tauri/src/updater.rs` | `check_for_updates`, `download_update`, `is_patch_eligible_with_dir`, `prepare_verified_updater_launch`, `spawn_downloaded_updater` |
| App Lifecycle | `src-tauri/src/lib.rs` | `update_check`, `update_download`, `update_apply_and_restart`, `resolve_update_target_dir` |
| Frontend UI | `src/lib/updater.ts`, `src/components/SettingsModal.tsx` | `AppUpdateStatus`, `PatchPackageManifest`, `effectiveSizeBytes`, `isPatchUpdate` |
| Build & Release | `scripts/build-installer.ps1`, `.agents/skills/release-update/scripts/publish-release.ps1` | `-PatchMinVersion`, `-ForceFullUpgradeOnly`, auto `git diff` check, ordered asset upload |

---

## 3. Component / File Update Matrix

| Component | Included in `Setup.exe` | Included in `CoreUpdate.exe` | Behavior During `CoreUpdate` |
| :--- | :--- | :--- | :--- |
| `ComponentId::Core` (`Epilod Party.exe`, etc.) | Yes | Yes | Replaced if hash differs; obsolete `Core` files retired; `Core` receipt entries updated |
| `ComponentId::Mpv` (`mpv.exe`) | Yes | No | Untouched on disk; receipt entries preserved from `previous_receipt` |
| `ComponentId::Fonts` (`ffmpeg.exe`, `fonts/`, `licenses/`) | Yes | No | Untouched on disk; receipt entries preserved from `previous_receipt` |
| `ComponentId::Syncplay` (`syncplay`, `tls`) | Yes | No | Untouched on disk; receipt entries preserved from `previous_receipt` |

---

## 4. Security Findings

- **Ed25519 Signature & Pinning:** `EMBEDDED_UPDATE_PUBKEY_HEX` pins the 32-byte Ed25519 public key at compile time (`require-signed-updates` feature). `v1` manifest signing (`manifest_signing_message`) is untouched for backward compatibility; `patch` metadata is signed independently (`patch_signing_message`).
- **HTTPS & Origin Allowlist:** `validate_https_url` enforces `https://` and restricts hosts to `ALLOWED_UPDATE_HOSTS` (GitHub domains only), blocking HTTP downgrades, credentials in URLs, and untrusted redirects.
- **Pre-Execution Verification:** `prepare_verified_updater_launch` re-verifies SHA-256, SFX payload version, and optional Authenticode right before spawning.
- **Path & Archive Safety:** `sanitize_relative_path` blocks `..` traversal, drive prefixes, and Windows reserved names; `build_manifest` and `validate_common` reject case-insensitive NTFS collisions.
- **Gap Identified (P1):** `engine.rs` does not explicitly check whether pre-existing target paths inside `install_dir` are Windows symlinks/junctions before writing.

---

## 5. Reliability, Atomicity & Recovery Findings

- **Interrupted Downloads:** `.part` files and `.part.meta.json` are isolated between `Setup` (`Epilod Party Setup-<ver>.exe.part`) and `CoreUpdate` (`Epilod Party CoreUpdate-<ver>.exe.part`), preventing cross-contamination.
- **Interrupted Installation / Crash / Power Loss:** `engine.rs` uses `.epilod-staging`, `.epilod-backup`, and `.epilod-tx-journal.json` with `recover_interrupted_transaction` on startup.
- **Partial Update on Fresh Machine:** `run_install_pipeline` rejects `is_partial == true` when `previous_receipt` is missing, preventing broken partial installs.
- **Fallback:** Any failure in `patch` signature, `patch` download, or missing `mpv.exe` falls back cleanly to `Epilod.Party.Setup.exe`.

---

## 6. Windows-Specific Findings

- **Process Shutdown & File Locking:** `spawn_downloaded_updater` passes `--wait-pid <pid>` so the installer waits for `Epilod Party.exe` to exit after `mpv.stop_and_clear().await`.
- **UAC / Program Files:** `prepare_verified_updater_launch` probes directory ACL writability (`check_directory_acl_writable`) and uses `spawn_elevated_updater` when needed.
- **Gap Identified (P1):** `is_patch_eligible_with_dir` checks `INSTALL_RECEIPT_FILENAME` and `mpv.exe`, but does not verify `ffmpeg.exe`, `Fonts`, or `Syncplay` files on disk.

---

## 7. User-Data & Identity Preservation

- **Verified Separation:** `src-tauri/src/storage.rs` stores persistent user data (DPAPI identity vault, `watcherId`, Ed25519 identity, friendships/DMs, settings, logs) under `%APPDATA%` (`userdata_root_dir`) and `%LOCALAPPDATA%\EpilodParty` (`local_epilod_root_dir`).
- **Update Isolation:** `run_install_pipeline` in `InstallMode::Update` only touches `install_dir` and never deletes `%APPDATA%` or `%LOCALAPPDATA%\EpilodParty` user data.

---

## 8. Compatibility Matrix

| Scenario | Expected Behavior | Verification Status |
| :--- | :--- | :--- |
| Fresh installation | Uses `Setup.exe`; `CoreUpdate.exe` rejected if run manually | Automated test (`partial_core_update_preserves_mpv_files_and_receipt_and_rejects_fresh_install`) |
| Update from compatible release (`>= patchMinVersion`) | Downloads & applies `CoreUpdate.exe`; preserves `Mpv`/`Fonts`/`Syncplay` | Automated test (core engine) + Static inspection (desktop) |
| Update from older release (`< patchMinVersion`) | Falls back to `Setup.exe` | Static inspection |
| Tampered `patch` manifest / signature | Drops `patch`, falls back to `Setup.exe` | Automated test (`patch_manifest_signature_validates_independently_and_falls_back_on_tampering`) |
| Missing `mpv.exe` or missing receipt | `is_patch_eligible_with_dir` returns `false`, falls back to `Setup.exe` | Static inspection |
| Downgrade attempt | Blocked by `compare_semver` unless `allow_downgrade` | Automated test (`manifest_validation_checks_semver_checksums_size_and_downgrade_prevention`) |
| Interrupted update + retry | `recover_interrupted_transaction` cleans/restores | Automated test (`interrupted_backup_recovery_restores_original_files`) |

---

## 9. Existing Test Results & Missing Coverage

### Executed & Observed
- `cargo test -p epilod-core updater`: **6 passed, 0 failed**
- `cargo test -p epilod-installer-core`: **31 passed, 0 failed** (includes `windows_reparse_point_and_junction_targets_are_rejected_before_mutation`)
- `cargo test -p epilod-party updater`: **3 passed, 0 failed** (includes `patch_eligibility_validates_complete_baseline_and_falls_back_on_missing_or_malformed_components`)
- `node --test tests/updaterUi.test.ts`: **6 passed, 0 failed**
- `npx tsc --noEmit`: **0 errors**
- PowerShell parser check on `scripts/build-installer.ps1` and `publish-release.ps1`: **Syntax OK**

### Missing Coverage
- Real Windows end-to-end `build-installer.ps1` execution producing `Epilod Party CoreUpdate.exe` and running `CoreUpdate.exe --update --silent` against an installed app.
- Unit tests in `src-tauri/src/updater.rs` directly exercising `is_patch_eligible_with_dir` and `download_update_inner` fallback.

---

## 10. Prioritized Findings List

- **P0 (Critical):** None observed.
- **P1 (High):**
  1. **Unverified Real Windows E2E `CoreUpdate.exe` Execution** (`scripts/build-installer.ps1`, `src-tauri/src/updater.rs`): Full `Release` build and live `--update` execution of `CoreUpdate.exe` have not been run end-to-end on Windows yet. *Status:* **Open (manual/native E2E required)**.
  2. **Incomplete Non-Core Integrity Check in `is_patch_eligible_with_dir`** (`src-tauri/src/updater.rs`): *Status:* **Resolved** — now verifies `InstallReceipt` parsing, `mpv.exe`, `ffmpeg.exe`, `resources/fonts/` directory, and required font files.
  3. **No Explicit Symlink/Junction Check on `target_dir` Files** (`crates/epilod-installer-core/src/engine.rs`): *Status:* **Resolved** — `validate_no_reparse_points` now rejects Windows symlinks/junctions on `target_dir`, existing ancestors, and critical subdirectories before any mutation.
- **P2 (Medium):**
  1. **Static Non-Core Path List in `publish-release.ps1`**: New non-Core directories added outside the watched list could inherit `patchMinVersion` unless `-ForceFullUpgradeOnly` is passed. *Fix:* Keep the watched list updated or derive it from `classify_component`.
- **P3 (Low):**
  1. **Mock Fallback in `src/lib/updater.ts`**: Preview mode always sets `isPatchUpdate: false`.

---

## 11. Concrete Remediation Plan (Ordered by Priority)

1. **(P1)** Execute a local `scripts/build-installer.ps1` build and test `Epilod Party CoreUpdate.exe --update --dir <test_dir> --silent` against a full v0.3.x installation.
2. **(P1)** Extend `is_patch_eligible_with_dir` in `src-tauri/src/updater.rs` to verify `ffmpeg.exe` and `resources/fonts/` existence.
3. **(P1)** Add a reparse-point/symlink guard in `crates/epilod-installer-core/src/engine.rs` before writing staged files.
4. **(P2)** Add unit tests in `src-tauri/src/updater.rs` for `is_patch_eligible_with_dir` and `effective_download_manifest`.
