# Epilod Party Partial-Update Artifact & E2E Gap Report

**Date:** 2026-12-11  
**Mode:** Strictly Read-Only Verification  
**Final Verdict:** **PASS WITH LIMITATIONS** (RC `0.3.3-rc.1` artifact is intact; `target/release/Epilod Party Setup.exe` was overwritten by the `0.3.9` build; core E2E installer CLI scenarios passed, while several failure/fallback/GUI-launch scenarios remain verified only by unit/integration tests).

---

## 1. Exact Artifact Hashes & Sizes

| Artifact Path | Expected Size / SHA-256 | Observed Size / SHA-256 | Status |
| :--- | :--- | :--- | :--- |
| `target/release/Epilod Party Setup.exe` | `66,264,583` bytes / `084F1A5645ED590CA8FF8098934FC5C3B91916369D2D8E82E27747F97DCEFEC9` (frozen v0.3.2) | `66,457,448` bytes / `867B3C92FE8D506130E2006FCEEDFEB5D7117A659CB73D558FD827F24D6E86C5` (v0.3.9) | **OVERWRITTEN** by `build-installer.ps1 -AllowUnsignedUpdates` |
| `target/release/rc/0.3.3-rc.1/Epilod Party Setup.exe` | `66,274,515` bytes / `37BB6D81D3F866ABC75DFB0027011525E84FD27C2BADB2421F5D96DB8DCB7F4A` | `66,274,515` bytes / `37BB6D81D3F866ABC75DFB0027011525E84FD27C2BADB2421F5D96DB8DCB7F4A` | **INTACT** |
| `target/release/Epilod Party CoreUpdate.exe` | N/A (new v0.3.9 artifact) | `30,409,360` bytes / `DFCACC9FA94FB2CC2187B0192BC73B1A76009A9465BD913548E4D096544B456B` | **PRESENT** |
| `target/release/epilod-update-manifest.json` | N/A (new v0.3.9 manifest) | `1,024` bytes / `1F75581AA94F323487762756A38E619064C8B500B34341C952248B27A3CEF209` | **PRESENT (SIGNED)** |

---

## 2. Signing Status & Verification Behavior

- **`epilod-update-manifest.json`:** Despite passing `-AllowUnsignedUpdates` to `build-installer.ps1`, `EPILOD_SIGNING_PRIVATE_KEY` was present in the environment, so `epilod-pack` **signed both** `signature` and `patch.signature` with Ed25519 public key `abfbd5876a34cc9ea15ebcbf011cb796173a7c76cd46d3bf659fee1a58b50310`.
- **Production Enforcement:** The Tauri updater (`crates/epilod-core/src/updater.rs`) enforces `EMBEDDED_UPDATE_PUBKEY_HEX` when compiled with `require-signed-updates`.
- **E2E Path Note:** The local E2E run invoked `Setup.exe --install` and `CoreUpdate.exe --update` directly via CLI, which tests the installer/SFX extraction engine rather than the Tauri HTTP + Ed25519 download path.

---

## 3. E2E Scenario Classification

| Scenario | Classification | Notes |
| :--- | :--- | :--- |
| Fresh installation (`Setup.exe --install --silent`) | **Executed and passed** | Real Windows Release binary, exit code `0`, 11 files. |
| Reapplying/updating `Core` (`CoreUpdate.exe --update --silent`) + user data | **Executed and passed** | Real Windows Release binary, exit code `0`, `mpv.exe` unchanged, user file preserved. |
| `CoreUpdate.exe --update` on empty directory | **Executed and passed** | Real Windows Release binary, exit code `1`, `0` files written. |
| NTFS junction rejection (`Setup.exe --install` on `mklink /J`) | **Executed and passed** | Real Windows Release binary, exit code `1`, `0` files written. |
| Interrupted installation followed by retry | **Not executed** (E2E) | Verified in `epilod-installer-core` unit tests only. |
| Failed update with exact rollback | **Not executed** (E2E) | Verified in `epilod-installer-core` unit tests only. |
| Invalid signature rejection before mutation | **Not executed** (E2E) | Verified in `epilod-core` unit tests only. |
| Payload hash mismatch rejection before mutation | **Not executed** (E2E) | Verified in `epilod-party` unit tests only. |
| Missing baseline component causing full `Setup.exe` fallback | **Not executed** (E2E) | Verified in `epilod-party` unit tests only. |
| Insufficient disk space or write failure | **Not executed** (E2E) | Verified in `epilod-installer-core` unit tests only. |
| Actual post-update GUI launch & health validation (`--relaunch`) | **Not executed** (E2E) | Silent CLI mode tested without GUI `--relaunch`. |

---

## 4. Remaining Production Acceptance Gaps

1. **Frozen v0.3.2 Artifact:** `target/release/Epilod Party Setup.exe` was overwritten by the `0.3.9` build (restore from git/release tag if needed).
2. **Full Tauri-to-CoreUpdate E2E:** Live `check_for_updates` -> `download_update` -> `update_apply_and_restart` -> `--relaunch` GUI validation has not been executed end-to-end.
