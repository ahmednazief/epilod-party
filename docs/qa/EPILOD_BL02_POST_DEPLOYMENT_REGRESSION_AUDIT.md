# BL-02 — Post-Deployment Regression Audit (`epilod-sync`)

**Date:** 2026-12-31  
**Mode:** Strictly read-only (no deploy, no Cloudflare mutations, no secret changes, no TURN rotation/allocation, no OAuth mutations, no Git mutations)  
**Target Worker:** `epilod-sync` (`https://epilod-sync.ahmednazief.workers.dev`)  
**Active Deployment / Version ID:** `1702980f-fe44-4e60-903d-59232416f6c7` (`2026-12-31T21:42:52.662Z`)  
**Source HEAD:** `efba96d997fc88425e632cf624875af3ce8592ac`  
**Final Verdict:** **`PRODUCTION HEALTHY WITH OPERATIONAL GAPS`**

---

## Check-by-Check Summary

| # | Check | Status | Key Evidence |
| --- | --- | --- | --- |
| 1 | Production deployment at 100% traffic | **`PASS`** | `wrangler deployments list` (`EXIT=0`) confirms `1702980f-fe44-4e60-903d-59232416f6c7` receives `(100%)` traffic with message `efba96d997fc88425e632cf624875af3ce8592ac`. |
| 2 | `/health` and `/oauth/config` return expected results | **`PASS`** | `GET /health` → `200` `{"ok":true,"service":"epilod-sync","version":1}`; `GET /oauth/config` → `200` `{"ok":true,"googleEnabled":false,"discordEnabled":true,"googleClientId":"","discordClientId":"1580187889004978178"}`. |
| 3 | Discord OAuth config & callback behavior match committed code | **`PASS`** | Live `/oauth/config` confirms `discordEnabled: true`; `DISCORD_OAUTH_CLIENT_ID` & `DISCORD_OAUTH_CLIENT_SECRET` present on `1702980f`. Non-mutating negative test `POST /oauth/exchange` with `{}` → `400` `{"ok":false,"error":"Missing OAuth parameters"}`; malformed JSON → `400` `{"ok":false,"error":"Invalid JSON payload"}`. No real account link/unlink executed. |
| 4 | OAuth `vaultKey` sanitization, sync isolation & backward compatibility | **`PASS`** | Verified at deployed `HEAD` (`src/index.js:205-210`, `823`, `873`, `883`, `940`, `945-946`) and clean-`HEAD` `test/oauth.test.js` (`9/9` passed). `sanitizeOAuthVaultKey` enforces trimmed length `32..128` with no whitespace; Passphrase mode stores `null`; `/oauth/sync` preserves existing `vaultKey` when omitted; legacy bindings without `vaultKey` return `null`. |
| 5 | RTT persistence logic & attachment compatibility *(note: in `RoomDO`, not `PresenceDO`)* | **`PASS`** | Verified at deployed `HEAD`: `shouldPersistRttAttachment` lives in **`server/epilod-sync/src/room.js`** (`lines 25-42`, call sites `1159-1171` & `1512-1534`), **not** `src/presence.js` (`PRESENCE_RTT_MATCHES=0`). Uses `20ms` delta, `15_000ms` cooldown, and reuses existing `att.rttMs` field — fully compatible with existing stored attachments. |
| 6 | TURN credential availability & allocation config (no test allocation) | **`PASS`** | `TURN_KEY_ID` and `TURN_API_TOKEN` secret names are present on `1702980f`. `RoomDO` (`src/room.js:2056-2160`) enforces `>= 2` sockets, per-client + monthly quota (`20000` default), `ttl: 3600`, `3000ms` timeout, and quota refund on errors. No test credentials allocated. |
| 7 | Production logs & metrics for deployment-related exceptions | **`NOT TESTABLE`** | Non-interactive read-only MCP `workers_analytics_search` returned an empty body for `2026-12-31T21:40:00Z`–`21:50:00Z`. Live `wrangler tail` is streaming-only and requires active traffic. No exception count could be retrieved via non-interactive read-only tooling; verify in Cloudflare Workers Observability UI if historical traces are needed. |
| 8 | `/diag/admin/summary` HTTP `503` confirmation | **`PASS`** | `GET /diag/admin/summary` → `503` `{"ok":false,"error":"Admin dashboard not configured"}`. Matches `src/index.js:1106-1109` exactly (`DIAG_ADMIN_TOKEN` is intentionally unset on `1702980f`). To enable it later (not done here), set a strong random secret named `DIAG_ADMIN_TOKEN` via `wrangler secret put DIAG_ADMIN_TOKEN` and pass it in `X-Epilod-Diag-Admin` or `Authorization: Bearer <token>`. |
| 9 | Previous deployment retained for rollback | **`PASS`** | `88fa8b00-9480-4ec1-8379-481a2f6dcfad` (`2026-12-28T21:15:23.684Z`) remains visible and available in `wrangler deployments list`. |

---

## Live Bindings & Secret Names Check (`1702980f-fe44-4e60-903d-59232416f6c7`)

Verified via `wrangler versions view 1702980f-fe44-4e60-903d-59232416f6c7` (`EXIT=0`):
- **Bindings (7/7 unchanged):** `PRESENCE`, `ROOMS`, `SQUAD`, `ANALYTICS_DB`, `BUG_MEDIA`, `RL` (`60/60s`), `RL_WS` (`120/60s`).
- **Secret names (5/5 unchanged; zero values accessed):** `ADMIN_INITIAL_PASSWORD`, `DISCORD_OAUTH_CLIENT_ID`, `DISCORD_OAUTH_CLIENT_SECRET`, `TURN_API_TOKEN`, `TURN_KEY_ID`.

---

## Operational Gaps (Non-Regression)

1. **Historical Workers exception logs/metrics (`Check #7`):** Empty result from read-only `workers_analytics_search`; check Cloudflare Dashboard → Workers Observability for `epilod-sync` if post-rollout exception rate graphs are required.
2. **Optional features intentionally unconfigured:** `DIAG_ADMIN_TOKEN` (`/diag/admin/*` returns `503`) and `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` (`googleEnabled: false`, `/oauth/exchange` returns `501`).

---

## Final Verdict

**`PRODUCTION HEALTHY WITH OPERATIONAL GAPS`**

- Zero regressions detected.
- All endpoints, OAuth guards, `RoomDO` RTT persistence, TURN config, secret presence, and rollback anchor passed verification.
- No deployment, Cloudflare mutation, secret change, TURN rotation/allocation, OAuth mutation, or Git mutation occurred.
