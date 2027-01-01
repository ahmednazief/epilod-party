# Epilod Party — BL-02 Cloudflare Production Operations Preflight

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `efba96d997fc88425e632cf624875af3ce8592ac` (exact match; nothing staged or committed)
**Mode:** **STRICT READ-ONLY** (zero Cloudflare changes, zero secret rotations, zero deployments, zero secret values inspected or printed)

---

## Executive Readiness Classification

| BL-02 Item | Classification | Summary |
| --- | :---: | --- |
| **1. Worker Deployment (`epilod-sync`)** | **`READY FOR APPROVAL`** | `wrangler.jsonc` clean, `compatibility_date: "2026-01-01"`, DO migrations `v1–v3` unchanged, all accepted OAuth (`ac77a8f`) & RTT (`b0fd839`) fixes committed at `HEAD`, `119/119` Vitest passing. *(Note: config file is `wrangler.jsonc`, not `wrangler.toml`.)* |
| **2. TURN Credential Rotation (`H14`)** | **`READY FOR APPROVAL`** | Dynamic ephemeral credentials (`ttl: 3600`, `12/hr`); rotating `TURN_API_TOKEN` / `TURN_KEY_ID` via Cloudflare Dashboard + `wrangler secret put` will not break already-issued allocations immediately, though new allocations require the updated Worker secret. |
| **3. `/diag/admin` Browser Verification** | **`READY FOR APPROVAL`** | Strict CSP, `X-Frame-Options: DENY`, `nosniff`, `no-store`, rate-limited, DOM-safe `app.js`, constant-time `DIAG_ADMIN_TOKEN` check (`X-Epilod-Diag-Admin` or `Authorization: Bearer`). Safe to verify once Worker is deployed. |
| **4. Production Worker Version Drift** | **`NEEDS INVESTIGATION`** | Cannot confirm exact live deployed version without authenticated read-only `wrangler deployments list` (not executed in this local read-only preflight). |

---

## 1. Worker Deployment Inventory (`server/epilod-sync/`)

- **Configuration file:** `server/epilod-sync/wrangler.jsonc` *(note: prompt referenced `wrangler.toml`; actual file is `wrangler.jsonc`)*
- **Worker name:** `epilod-sync`
- **Entrypoint:** `src/index.js`
- **Compatibility date:** `2026-01-01`
- **Observability:** `enabled: true`
- **Durable Objects (SQLite-backed, migrations unchanged):**
  - `ROOMS` → `RoomDO` (`tag: v1`)
  - `PRESENCE` → `PresenceDO` (`tag: v2`)
  - `SQUAD` → `SquadDO` (`tag: v3`)
- **D1 Database:** `ANALYTICS_DB` (`epilod-analytics`, 7 migrations `0001`–`0007`)
- **R2 Bucket:** `BUG_MEDIA` (`epilod-bug-media`)
- **Rate Limiters:** `RL` (`60/60s`, ns `4821`), `RL_WS` (`120/60s`, ns `4822`)
- **Package scripts (`server/epilod-sync/package.json`):** `dev: wrangler dev`, `deploy: wrangler deploy`, `test: vitest run`
- **Exact future deployment command (do NOT run without explicit approval):**
  ```powershell
  npm --prefix server/epilod-sync run deploy
  ```
- **Compatibility impact:** **No** DO schema/migration changes in `b0fd839` or `ac77a8f`. `att.rttMs` is optional on existing WebSocket attachments; `vaultKey` is optional/backward-compatible on existing `oauthBinding` records.

---

## 2. Required Environment / Secret Variable Names (NAMES ONLY)

- **Bindings (defined in `wrangler.jsonc`):** `ROOMS`, `PRESENCE`, `SQUAD`, `ANALYTICS_DB`, `BUG_MEDIA`, `RL`, `RL_WS`
- **TURN secrets:** `TURN_KEY_ID`, `TURN_API_TOKEN`
- **OAuth secrets / config:** `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `DISCORD_OAUTH_CLIENT_ID`, `DISCORD_OAUTH_CLIENT_SECRET`
- **Diagnostics / admin:** `DIAG_ADMIN_TOKEN`, `DIAG_MAX_REPORTS`, `DIAG_RETENTION_DAYS`, `ADMIN_INITIAL_PASSWORD`
- **GitHub / bug sync:** `GITHUB_REPO`, `GITHUB_TOKEN`

*(Zero actual values were read, printed, or stored.)*

---

## 3. TURN Credential Rotation Readiness (`H14`)

- **Issuance flow (`server/epilod-sync/src/room.js:57, 2056-2153`):**
  - `RoomDO` handles `case "requestTurnCredentials"` (rate limit: `12` per `3_600_000ms`).
  - Checks `env.TURN_KEY_ID` and `env.TURN_API_TOKEN`.
  - Dynamically calls `POST https://rtc.live.cloudflare.com/v1/turn/keys/${TURN_KEY_ID}/credentials/generate-ice-servers` with `body: { ttl: 3600 }` (1-hour ephemeral credentials).
- **Rotation impact & recovery:**
  - **Existing active voice calls:** already-allocated TURN relay sessions continue until their 1-hour `ttl` expires (unless the old key is immediately revoked in Cloudflare Dashboard).
  - **New allocations / re-allocations:** immediately use the new `TURN_KEY_ID` + `TURN_API_TOKEN` once `wrangler secret put` updates the Worker.
  - **Client compatibility:** no desktop client update required; clients receive ephemeral ICE servers dynamically over WebSocket.
- **Safest zero-downtime rotation order:**
  1. Create a **new** TURN key in Cloudflare Dashboard (keeping the old key enabled briefly).
  2. Update `TURN_KEY_ID` and `TURN_API_TOKEN` on `epilod-sync` via `wrangler secret put`.
  3. Smoke-test one fresh `requestTurnCredentials` allocation.
  4. Revoke the **old** TURN key only after confirming new allocations succeed (and allow up to 1 hour if zero interruption to active calls is desired).

---

## 4. `/diag/admin` Verification Requirements (`server/epilod-sync/src/index.js:1077-1139`)

- **HTML shell (`GET /diag/admin`):** served with `Cache-Control: no-store`, strict CSP (`default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`.
- **Script (`GET /diag/admin/app.js`):** DOM-safe rendering (`createElement`/`textContent`, zero `innerHTML` sink).
- **API routes (`/diag/admin/summary`, `/incidents`, `/incident`, `/prune`):**
  - Rate-limited via `isRateLimited(request, env, "peek")`.
  - Fail closed with `503` if `env.DIAG_ADMIN_TOKEN` is unset.
  - Require `X-Epilod-Diag-Admin` header or `Authorization: Bearer <token>`, compared with `constantTimeEqual`.
- **Safe browser verification procedure (after deployment):**
  1. Confirm `GET /diag/admin/summary` with **no header** returns `403`.
  2. Open `https://<worker-host>/diag/admin` in a private browser window, authenticate with `DIAG_ADMIN_TOKEN` (never paste token into URL query string or screenshots).
  3. Confirm dashboard renders cleanly, zero console CSP/JS errors, and close the tab without sharing raw diagnostic payloads.

---

## 5. Rollback & Failure Analysis

| Failure Scenario | Reversible? | Rollback Action |
| --- | :---: | --- |
| **Worker deployment failure / runtime regression** | **Yes (fast)** | `wrangler rollback` (in `server/epilod-sync`) to previous Worker version ID recorded before deploy. |
| **TURN credential rotation failure** | **Yes (if old key kept active)** | Restore previous `TURN_KEY_ID` / `TURN_API_TOKEN` via `wrangler secret put` **before** revoking the old key. *(Irreversible once old key is deleted in Cloudflare Dashboard.)* |
| **Voice connectivity regression** | **Yes** | Roll back Worker and/or TURN key; direct P2P voice continues unaffected. |
| **OAuth regression** | **Yes** | `wrangler rollback` restores prior Worker logic; `vaultKey` field is additive and ignored by older code. |
| **DO compatibility issue** | **Low risk** | No new DO migrations (`v1–v3` unchanged); `wrangler rollback` reverts JS code cleanly without touching DO storage. |

---

## 6. Exact Future Operational Sequence (All Steps Require Explicit User Approval)
1. **Check live state (read-only):** `wrangler deployments list` (record current version ID for rollback).
2. **Deploy Worker:** `npm --prefix server/epilod-sync run deploy` *(note: verify whether unstaged `adminUi.js`, `presence.js`, `watcherModeration.js` should be deployed or excluded — deploy from a clean checkout of `HEAD` if excluding unstaged Worker edits!)*.
3. **Rotate TURN key (`H14`):** create new key → `wrangler secret put TURN_KEY_ID` & `TURN_API_TOKEN` → verify 1 allocation → revoke old key.
4. **Verify `/diag/admin`:** confirm `403` unauthenticated + clean browser render authenticated.
5. **Confirm D1/health:** check `GET /health` returns `200` and zero Worker exception spike in observability logs.

> **Important Deployment Caution:** Working tree currently has **3 unstaged Worker files** (`adminUi.js`, `presence.js`, `watcherModeration.js`) outside `HEAD`. Deploying directly from the dirty working tree would include them; deploying from a clean checkout of `HEAD` (`efba96d`) deploys **only** committed code!

---

## 7. Final Read-Only Safety Check
- **Branch:** `ai-bridge/setup` | **HEAD:** `efba96d997fc88425e632cf624875af3ce8592ac` (unchanged)
- **Staged:** `0` | **Unstaged:** `46` (all preserved untouched) | **Untracked:** `94` prior + this report (`95` total)
- Zero source/config edits, zero Cloudflare calls/changes, zero credential rotations, zero deployments, zero secret values printed.
