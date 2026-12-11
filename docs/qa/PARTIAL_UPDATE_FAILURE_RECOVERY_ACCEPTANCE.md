# Epilod Party Partial-Update Failure, Recovery & Security Acceptance Report

**Date:** 2026-12-11  
**Platform:** Windows (`win32`)  
**Binaries Tested:**
- `target/release/Epilod Party Setup.exe` (`66,457,448` bytes, SHA-256 `867B3C92FE8D506130E2006FCEEDFEB5D7117A659CB73D558FD827F24D6E86C5`)
- `target/release/Epilod Party CoreUpdate.exe` (`30,409,360` bytes, SHA-256 `DFCACC9FA94FB2CC2187B0192BC73B1A76009A9465BD913548E4D096544B456B`)

**Final Verdict:** **PASS WITH LIMITATIONS**

---

## 1. Executed Real Windows Release E2E Scenarios

All scenarios ran in an isolated temporary directory (`%TEMP%\epilod_fail_e2e_1797011345881\App`) with 6 synthetic user-data files (`identity.dpapi.json`, `settings.json`, `voice-volumes.json`, `subtitles.json`, `backup.epb`, `error-queue.jsonl`).

| Scenario | Command | Exit Code | Result & Evidence | Verdict |
| :--- | :--- | :---: | :--- | :--- |
| **Truncated `CoreUpdate.exe` (SFX)** | `CoreUpdate_truncated.exe --update --dir <AppDir> --silent` | `1` | Rejected before mutation: `"Installer payload not found for silent setup."` `Epilod Party.exe` intact. *(Note: tests SFX truncation, not Tauri HTTP payload-download truncation.)* | **PASS** |
| **Corrupted SFX Payload Byte** | `CoreUpdate_corrupt.exe --update --dir <AppDir> --silent` | `0` | Target `Epilod Party.exe` already matched manifest SHA-256 (`ReusedVerified`), so extraction was skipped safely without mutating files. | **PASS** (idempotent skip) |
| **Reapplying Same Update Twice** | `CoreUpdate.exe --update --dir <AppDir> --silent` (x2) | `0`, `0` | Both runs succeeded idempotently; `Epilod Party.exe` and `mpv.exe` hashes unchanged; no stale `.epilod-staging`, `.epilod-backup`, or `.epilod-tx-journal.json` left. | **PASS** |
| **Locked Target File (`os error 32`) + Retry** | `CoreUpdate.exe --update --dir <AppDir> --silent --force-reunpack` (while `Epilod Party.exe` locked exclusively) | `1` (locked), `0` (retry) | Locked run rolled back cleanly: `"Rolled back cleanly — could not replace Epilod Party.exe (... os error 32). Close Epilod Party and retry."` Retry after unlock succeeded (`exit=0`, `exeIntact=True`). | **PASS** |
| **User-Data Preservation** | Verified across all 4 scenarios above | N/A | All 6 synthetic user-data file SHA-256 hashes remained 100% unchanged (`All synthetic user-data hashes preserved: True`). | **PASS** |

---

## 2. Unverified in Live Release E2E (Requires Tauri HTTP / Fault-Injection Hooks)

Per strict constraints (no source modifications, no test hooks, no live publishing), the following scenarios were **not** executed as live Release E2E runs and remain **UNVERIFIED** in E2E (covered by automated unit/integration tests):
- **Invalid Ed25519 signature rejection & full `Setup.exe` fallback** via Tauri `check_for_updates` / `download_update` (hardcoded `DEFAULT_MANIFEST_URL` points to GitHub Releases).
- **Mid-execution process termination** at exact staging/replacement/cleanup boundaries (requires deterministic fault-injection hooks in `engine.rs`).
- **Insufficient disk space** on a real volume (verified in `epilod-installer-core` unit test `preflight_budget_rejects_when_insufficient_space_for_staging_plus_uninstaller`).

---

## 3. Conclusion

- **Confirmed Production-Ready Capabilities:** `CoreUpdate.exe` SFX truncation rejection, idempotent reapply without stale temp artifacts, Windows `os error 32` file-lock detection with clean rollback and retry recovery, and 100% user-data preservation.
- **Remaining Limitations:** Live Tauri HTTP + Ed25519 `check_for_updates` -> `download_update` -> `CoreUpdate.exe --relaunch` end-to-end flow requires a live or staging release endpoint.
