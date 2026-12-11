# Error Reporting System — Security Remediation Report

**Date:** 2026-12-11  
**Verdict:** **PASS**  
**Baseline Review:** `docs/qa/ERROR_REPORTING_SECURITY_REVIEW.md`

---

## 1. Remediated Findings

| Severity | Finding | Root Cause | Fix Implemented | Regression Test(s) |
| :--- | :--- | :--- | :--- | :--- |
| **P0** | Admin Dashboard DOM XSS (`/diag/admin`) | `renderDiagAdminDashboardHtml()` interpolated untrusted fields (`incident_id`, `session_id`, `subsystem`, etc.) into `innerHTML` and inline `onclick` handlers. | Replaced `innerHTML` and inline handlers with `renderDiagAdminAppJs()` served at `/diag/admin/app.js`, building DOM nodes via `document.createElement`, `textContent`, and `addEventListener`. | `diag.test.js`: `P0/P2: admin dashboard HTML/JS avoids innerHTML/inline handlers and sets strict CSP headers` |
| **P1** | Unauthenticated `crashReport` Bypass | `ingestDiagBatch()` in `presence.js` skipped `verifyDiagToken` when `isStartupCrash` was true, allowing unauthenticated injection into any `sessionId`/`watcherId`. | Removed the `isStartupCrash` bypass completely. Every report (including `crashReport: true`) now requires a valid `diagToken` bound to `sessionId` and `watcherId`. Startup crash reports are queued locally via `load_pending_on_startup()`, and uploaded after the client connects to a room and receives a valid `diagToken` (`take_diag_token_request_needed()`). | `diag.test.js`: `P1/P2: rejects unauthenticated crashReport, expired token, and cross-watcher token substitution` |
| **P1** | Client & Server Secret Redaction Gaps | `redact_key_value_secrets` required `k_idx == 0` (missing prefixed keys like `turn_api_token`), missed JSON-quoted/escaped secrets, and missed URL query parameters (`?token=`, `?code=`, `&client_secret=`). | Added `redact_url_query_secrets` and rewrote `redact_key_value_secrets` (`is_secret_key_name`) in `src-tauri/src/error_report.rs`, and added matching URL query and JSON-escaped secret redaction in `sanitizeDiagText` (`server/epilod-sync/src/diag.js`). | `error_report::tests::strengthened_redaction_covers_prefixed_json_url_and_multiline_secrets`, `error_report::tests::secret_and_stack_trace_redaction` |
| **P2** | Non-Constant-Time Admin Auth & Missing CSP | `/diag/admin/*` used `!==` for `DIAG_ADMIN_TOKEN`, and `/diag/admin` lacked CSP and framing headers. | Exported `constantTimeEqual` from `diag.js`, applied it to `/diag/admin/*` in `index.js`, and added `Content-Security-Policy: default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'`, `X-Frame-Options: DENY`, and `X-Content-Type-Options: nosniff`. | `diag.test.js`: `P0/P2: admin dashboard HTML/JS avoids innerHTML/inline handlers and sets strict CSP headers` |
| **P2** | Client Dedup Omitted `peer_ref` & Shutdown Persistence | `dedup_key` omitted `peer_ref`, hiding simultaneous failures on different peers; `persist_queue_bounded()` was not called on graceful window destroy; `cloud_sync` passed empty `watcher_id`; crash writes were not atomic. | Added `peer_ref` to `dedup_key`; made `write_crash_record` and `persist_queue_bounded` write `.tmp` + `rename`; wired `persist_queue_bounded()` in `tauri::WindowEvent::Destroyed` (`src-tauri/src/lib.rs`); wired `export_dpapi_identity_for_cloud().map(\|v\| v.watcher_id)` into `set_session_context` (`src-tauri/src/cloud_sync/mod.rs`). | `error_report::tests::dedup_distinguishes_peers_and_sessions_and_handles_corrupt_startup_files`, `error_report::tests::crash_record_write_and_startup_recovery` |
| **P2** | Incident Correlation Poisoning & Cross-Subsystem Merge | Client-supplied `incidentId` was trusted when no recent incident existed, and all subsystems in a room merged into one incident within 30s. | `sanitizeAndValidateReport` ignores client `incidentId`; `ingestDiagReports` derives `incident_id` server-side and scopes correlation by `(session_id, subsystem_group)` (`"voice"` vs `"runtime"`) and per-`watcherId` for `"startup"`. | `diag.test.js`: `P2/P3: isolates correlation by subsystem group, ignores client incidentId, and reconciles partial prune` |
| **P3** | Partial Prune `summary_json` Staleness | Deleting a subset of `error_reports` by age or `maxStored` left stale `report_count` / `summary_json` on the parent `error_incidents` row. | Added `reconcilePrunedIncidents(sql, affectedIncidentIds)` in `pruneDiagReports` and `ingestDiagReports` to delete empty incidents and recompute `report_count`, `first_ts_ms`, `last_ts_ms`, `max_severity`, `origin_classification`, and `summary_json` for partially pruned incidents. | `diag.test.js`: `P2/P3: isolates correlation by subsystem group, ignores client incidentId, and reconciles partial prune` |

---

## 2. Files Modified

- `server/epilod-sync/src/diag.js`
- `server/epilod-sync/src/presence.js`
- `server/epilod-sync/src/index.js`
- `server/epilod-sync/test/diag.test.js`
- `src-tauri/src/error_report.rs`
- `src-tauri/src/lib.rs`
- `src-tauri/src/cloud_sync/mod.rs`
- `docs/qa/ERROR_REPORTING_SECURITY_REVIEW.md`
- `docs/qa/ERROR_REPORTING_SECURITY_REMEDIATION.md`

---

## 3. Verification Results (Post-Final-Edit)

| Suite | Command | Result | Notes |
| :--- | :--- | :--- | :--- |
| Cloudflare Worker | `npm --prefix server/epilod-sync test` | **69 passed, 0 failed** (4 test files) | Includes `test/diag.test.js` (7/7), `test/room.test.js` (39/39), `test/reliability.test.js` (11/11), and 12 remaining tests. |
| Rust Desktop Lib | `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --nocapture` | **227 passed, 0 failed, 3 ignored** | Includes all 6 `error_report::tests::*`, P2P/TURN, and voice tests. |
| Rust Core (`epilod-core`) | `cargo test -p epilod-core --quiet` | **244 + 1 passed, 0 failed** | Run standalone without parallel Cargo CPU contention. |
| TypeScript Check | `npx tsc --noEmit` | **Exit code 0** | Zero type errors. |
| Frontend Voice Unit Tests | `node --test src/lib/voiceConnectivity.test.mjs` | **5 passed, 0 failed** | All assertions green. |

---

## 4. Operational Notes & Remaining Limitations

- **No Production Deployment Performed:** Per strict constraints, the updated Worker (`server/epilod-sync`) was **not** deployed (`wrangler deploy` not run) and no secrets/quotas/installers were modified.
- **Startup Crash Upload Timing:** Because unauthenticated crash uploads are no longer accepted, a startup crash recorded to `crash-pending.json` is retained locally and uploaded automatically as soon as the user connects to a room and receives a signed `diagToken`.
- **Admin Dashboard Live Browser Execution:** CSP, DOM-construction JS (`/diag/admin/app.js`), and header enforcement were verified via Vitest `SELF.fetch` and source inspection; live browser rendering against a deployed Worker was not run since deployment was prohibited.
