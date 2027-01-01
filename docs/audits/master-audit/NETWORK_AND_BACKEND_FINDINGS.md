# Epilod Party — Phase 11 Backend, Network & Cloudflare Worker Findings (`v0.4.3`)

**Audit Phase:** Phase 11 (Batch 3)  
**Domains Covered:** `D14` (Network & Backend Infrastructure), `D40` (Production Readiness — backend/config)  
**Baseline Commit:** `4f5b24c`  
**Executed Evidence:** `server/epilod-sync` Vitest (`73/73` pass, `phase01-worker-tests.txt`), `cloud_sync` + `presence` Rust tests (`phase01-cargo-tests.txt`).

---

## 1. Layered Verification Summary (`D14`, `D40`)

| Component | Inspected Files | Executed Tests | Verdict | Notes |
| --- | --- | --- | --- | --- |
| **Worker Router & Edge RL** | `index.js`, `wrangler.jsonc` | `security.test.js`, `security_audit.test.js` | `FAIL` | `DEF-005` (`ACAO: *`), `DEF-006` (no RL on `/diag/admin/*`), `DEF-008` (`OPTIONS /squad` 405), `DEF-009` (`X-Epilod-OAuth-Token` CORS); `workers_dev: true` enabled (`CLOUD_ENDPOINT` points directly to `workers.dev`) |
| **RoomDO (`room.js`)** | `room.js` (SQLite, hibernation, alarms, `badPasswordMap`) | `room.test.js` (39/39), `reliability.test.js` (13/13) | `FAIL` | `DEF-022` (per-WS `turnCreds` quota DoS); `badPasswordMap` IS backed by SQLite `room_rate_limits` (`room.js:1613,1629` — verified in meta-review); `GHOST_IDLE_TIMEOUT_MS` & `EMPTY_CLEANUP_ALARM_MS` untested (`BLK-009`) |
| **PresenceDO (`presence.js`)** | `presence.js` (SQLite, alarms, `device_cursors`, `offline_inbox`) | `room.test.js`, `reliability.test.js`, `diag.test.js` | `FAIL` | `DEF-020` (offline DM/media delivery overwrites single DO alarm with 14d TTL) |
| **SquadDO (`squad.js`)** | `squad.js` (SQLite, alarm) | **Zero** (`BLK-008`) | `FAIL` | `DEF-003` (join hijack), `DEF-008` (CORS missing), `DEF-021` (no empty-squad cleanup) |
| **Client Backoff & Heartbeats** | `cloud_sync/mod.rs`, `presence.rs` | `cloud_sync`, `presence::tests` | `PARTIAL` | Jittered backoff (`0.75..1.25×`), bounded WS send/close timeouts (`10s`/`500ms`), quota retry backoff verified; sleep/wake proactive reconnect missing (`DEF-030`) |

---

## 2. Phase 11 Meta-Review Note (`DEF-031` Retracted)

- **`DEF-031` RETRACTED (False Positive Removed):** Initial Phase 11 grep saw `this.badPasswordMap = new Map()` (`room.js:199`) and flagged it as heap-only. Full line-by-line review of `room.js:1611-1640` proved `RoomDO` hydrates from and writes to SQLite (`getPersistedBadPassword`, `recordPersistedBadPassword`, `clearPersistedBadPassword`). `badPasswordMap` acts only as an in-memory hot cache over SQLite persistence.

### Cross-Referenced Batch 1–2 Defects Affecting Phase 11
- **`DEF-003` (`P1`):** `SquadDO` `join` impersonation/hijack.
- **`DEF-005` (`P2`):** Wildcard `ACAO: *` on `/oauth/*` & `/diag/admin/*`.
- **`DEF-006` (`P2`):** Missing rate limit on `/diag/admin/*` + unbounded `/oauth/*` payloads.
- **`DEF-008` (`P1`):** `OPTIONS /squad` `405` + missing `ACAO` in `squad.js`.
- **`DEF-009` (`P1`):** `OPTIONS /oauth/*` missing `X-Epilod-OAuth-Token`.
- **`DEF-020` (`P2`):** `PresenceDO` alarm overwrite on offline DM/media.
- **`DEF-022` (`P2`):** `RoomDO` per-WS `turnCreds` rate limit allows global quota exhaustion.
