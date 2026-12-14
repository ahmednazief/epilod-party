# Epilod Party — Phase 08 Data Integrity, Storage & File System Findings (`v0.4.3`)

**Audit Phase:** Phase 08 (Batch 2)  
**Domains Covered:** `D10` (Data Integrity & Management), `D12` (Storage & File System)  
**Baseline Commit:** `4f5b24c`  
**Executed Evidence:** `storage::tests`, `chat_history::tests`, `dm_extras::tests`, `thumbnails::tests`, `backup_crypto::tests`, `userdataSyncCoordinator.test.mjs`, `persistencePhase2.test.mjs`, `backupSecurity.test.ts` (`phase01-*.txt`).

---

## 1. Layered Verification Summary (`D10`, `D12`)

| Storage / FS Layer | Inspected Modules | Executed Tests | Verdict | Notes |
| --- | --- | --- | --- | --- |
| **Domain JSON & Atomic Writes** | `storage.rs` (`write_atomic`, `write_userdata_domain_in`), `userdataSyncCoordinator.ts` | `storage::tests`, `userdataSyncCoordinator.test.mjs` | `PARTIAL` | `write_atomic` uses PID+seq temp + `rename` + safe copy fallback; `.json.bak` fallback on corrupt JSON; `read_userdata_domain_in:143` returns raw corrupt string if both primary & `.bak` are corrupt (`DEF-027`) |
| **Encrypted Backups & Snapshots** | `storage.rs`, `backup_crypto.rs`, `dataBackup.ts`, `backupTransactional.ts` | `backup_crypto`, `backupSecurity.test.ts` | `PARTIAL` | `.epilodbackup` export/import hardened against `..` & reparse points; OAuth restore lacks pre-restore vault rollback (`DEF-015`) |
| **DPAPI Vault & Secrets** | `presence.rs`, `media_library.rs`, `lib.rs` | `presence::tests` | `FAIL` | `dpapi_unprotect_secret` lacks app entropy/domain scoping (`DEF-012`); `presence_get_exportable_vault_identity` exposes raw seed (`DEF-004`) |
| **Chat JSONL & DM Media Cache** | `chat_history.rs`, `dm_extras.rs`, `lib.rs` (`save_chat_image_file`) | `chat_history::tests`, `dm_extras::tests` | `PARTIAL` | JSONL compacts & caps at 25 MB; `save_chat_image_file` missing reparse-point/`..` guard (`DEF-012`) |
| **Disk-Full / Restricted FS Permissions** | `storage.rs`, `thumbnails.rs` | None (isolated OS FS fault injection) | `NOT TESTED` | Scheduled for isolated temp-sandbox testing in Phase 19 |

---

## 2. Confirmed Phase 08 Defects

### `DEF-027` [`P3` Low — `D10` / `D12`] `read_userdata_domain_in` Returns Corrupt JSON String When Both Primary and `.json.bak` Are Corrupted
- **Location:** [storage.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/storage.rs#L114-L146)
- **Root Cause:** Lines 123–138 validate `serde_json::from_str::<Value>` on primary and `.json.bak` and return early if valid. If both files exist and are corrupted (non-JSON), execution falls through to `lines 140–145` and returns `Ok(Some(corrupt_content))` instead of returning an error or `Ok(None)`.
- **Remediation:** Return `Err("Corrupted domain JSON in both primary and backup".into())` (or `Ok(None)` after logging) if neither primary nor `.json.bak` parses as valid JSON.
