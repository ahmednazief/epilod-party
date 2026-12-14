# Epilod Party — Phase 20 Regression Audit Findings (`v0.4.3`)

**Audit Phase:** Phase 20 (Batch 4)  
**Domain Covered:** `D33` (Regression Testing Audit)  
**Baseline Commit:** `4f5b24c`

---

## 1. Historical Fix Verification (`v0.3.3-rc.1` → `v0.4.3`)

| Historical Item (`docs/qa/PRODUCT_FEATURE_INVENTORY.md`) | Current `v0.4.3` Status | Side Effects / Remaining Gaps |
| --- | --- | --- |
| **Friend Tag & `watcherId` Rotation Across Startups** (`presence.rs`, `presence.ts`, `presence.js`) | **VERIFIED FIXED** | `presence::tests` + `room.test.js` pass; `BLK-003` live EXE upgrade remains unrun |
| **`export_backup_file` / `import_backup_file` Arbitrary File R/W** (`storage.rs:435-560`) | **VERIFIED FIXED** | Enforces `.epilodbackup`, absolute paths, no `..`, and reparse-point checks; sibling `save_chat_image_file` still lacks reparse/`..` guard (`DEF-012`) |
| **Unsigned Update Manifests Accepted by Default** (`epilod-core/src/updater.rs:369-428`) | **VERIFIED FIXED** | Release builds (`#[cfg(not(debug_assertions))]`) fail closed when `EPILOD_UPDATE_PUBKEY` is absent; PE Authenticode still optional (`verify_authenticode_if_signed`) |
| **Updater Elevation TOCTOU (`SEC-004`)** (`updater.rs:1295-1335`) | **VERIFIED FIXED** | `FILE_SHARE_READ_ONLY` lock held across `ShellExecuteW("runas")` + `System32` working dir |
| **4 Pre-Existing Failing `tests/*.test.ts`** (`friendsAndDm`, `sourceAlignment`, `syncAndPlaylist`, `uxAndBundle`) | **VERIFIED FIXED** | `238/238` pass (`phase01-fe-tests.txt`), but `16/38` files remain `SOURCE_REGEX_ONLY` (`DEF-011`) |
| **`qa-kit` Version & SHA-256 Pin Drift** (`qa-kit/Run-EpilodQa.ps1`) | **REGRESSION / UNFIXED (`DEF-038`)** | Still pinned to `v0.3.2` SHA-256 while app is `v0.4.3` |
| **`WindowEvent::Destroyed` Skips `mpv.stop_and_clear()`** (`lib.rs`) | **UNFIXED (`DEF-026`)** | Relies solely on `KILL_JOB` |
| **Stream URL DNS Rebinding** (`validation.rs:373-411`) | **UNFIXED (`DEF-025`)** | Syntax-only check |
| **New Features & Historical Security Fixes (`SEC-001`, `SEC-002`, `SEC-003` in `docs/qa/SECURITY_AUDIT_REPORT.md`)** | **DIRECTLY INTRODUCED / LEFT OPEN `P1` REGRESSIONS** | `SEC-001` (`dmCrypto.ts`) left `DEF-001`, `DEF-002`, `DEF-019` open; `SEC-002` (`squad.js`) removed `ACAO` & required `inviteCode` without CORS `OPTIONS /squad` or UI wiring (`DEF-008`, `DEF-021`) and left `INSERT OR REPLACE` hijack (`DEF-003`); `SEC-003` (`/oauth/*`) added `X-Epilod-OAuth-Token` without allowing it in `OPTIONS /oauth/*` (`DEF-009`) |
| **Historical Persistence Fixes (`docs/qa/PERSISTENCE_CACHE_AUDIT.md`)** | **SUBTITLE STYLE FIXED; `aspectMode` REGRESSED BY UNCOMMITTED `PB-001`** | Subtitle style persistence (`ep.subStyle.v1` in `useSubtitleStore.ts`) verified fixed. **NEW REGRESSION (`DEF-039`):** Uncommitted working-tree `PB-001` (`WatchRoom.tsx:1468` + `playbackResetStore.ts:18`) calls `playerNow.setAspectMode("auto")` on every `loadVideoPath`, overwriting `localStorage["ep.player.aspectMode"]` back to `"auto"` and breaking saved aspect-mode persistence. |
| **Historical Owner Action (`H14` in `docs/qa/SECURITY_AUDIT_REPORT.md:54,73`)** | **STILL OPEN — OWNER ACTION REQUIRED** | Cloudflare TURN credentials exposed in a prior chat still require manual rotation in Cloudflare Dashboard + `wrangler secret put` (cannot be audited locally). |
