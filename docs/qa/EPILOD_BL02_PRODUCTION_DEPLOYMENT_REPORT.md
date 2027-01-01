# BL-02 — Production Deployment Report (`epilod-sync`)

**Date:** 2026-12-31  
**Final Verdict:** **`DEPLOYED AND VERIFIED`**

---

## 1. Deployment Summary

| Field | Value |
| --- | --- |
| Authorized Source Branch | `ai-bridge/setup` |
| Authorized Source SHA | **`efba96d997fc88425e632cf624875af3ce8592ac`** |
| Worker Name | `epilod-sync` |
| Config File | `server/epilod-sync/wrangler.jsonc` (`workers_dev: true`, no `--env`) |
| Production URL | `https://epilod-sync.ahmednazief.workers.dev` |
| Production Account | Verified expected Cloudflare account (OAuth token; email & account ID redacted) |
| Previous Deployment / Version ID | `88fa8b00-9480-4ec1-8379-481a2f6dcfad` (`2026-12-28T21:15:23.684Z`) |
| **New Version ID** | **`1702980f-fe44-4e60-903d-59232416f6c7`** |
| Deployment Timestamp (UTC) | `2026-12-31T21:42:52.662Z` (version created `2026-12-31T21:42:51.342Z`) |
| Traffic Allocation | **`100%`** |
| Deployment / Version Message | `efba96d997fc88425e632cf624875af3ce8592ac` |
| Upload Size | `932.75 KiB` (`177.44 KiB` gzip) |
| Worker Startup Time | `2 ms` |
| **Rollback Deployment / Version ID** | **`88fa8b00-9480-4ec1-8379-481a2f6dcfad`** *(retained in Cloudflare history)* |

---

## 2. Phase 1 — Clean-Source Pre-Deployment Verification

- **Git baseline:** `ai-bridge/setup` at `efba96d997fc88425e632cf624875af3ce8592ac` (`staged=0`, `unstaged=46`, `untracked=98`).
- **Clean export verification:** Exported `efba96d997fc88425e632cf624875af3ce8592ac:server/epilod-sync` into a temporary directory via `git archive`. Compared against `git ls-tree`: `EXPECTED_COUNT=32 ACTUAL_COUNT=32`, **`EXPORT_CLEAN=true`**. None of the four uncommitted Worker files (`src/adminUi.js`, `src/presence.js`, `src/watcherModeration.js`, `test/admin.test.js`) were included.
- **Pre-deploy live state check:** Confirmed live production was still `88fa8b00-9480-4ec1-8379-481a2f6dcfad` (`100%`).
- **Dry-run build:** `npx --no-install wrangler deploy --dry-run` → **`DRYRUN_EXIT=0`**.

---

## 3. Phase 2 — Deployment Execution

Command executed from the clean temporary `server/epilod-sync/` export:

```powershell
npx --no-install wrangler deploy --message "efba96d997fc88425e632cf624875af3ce8592ac"
```

- Exit code: **`0`**
- Upload time: `11.78 sec`
- Trigger deploy time: `1.73 sec`
- No `--env` flag used.

---

## 4. Phase 3 — Post-Deployment Verification

### Cloudflare State & Metadata
- `wrangler deployments list` (`EXIT=0`): Confirmed `1702980f-fe44-4e60-903d-59232416f6c7` at **`100%`** with message `efba96d997fc88425e632cf624875af3ce8592ac`, and `88fa8b00-9480-4ec1-8379-481a2f6dcfad` retained immediately prior.
- `wrangler versions view 1702980f-fe44-4e60-903d-59232416f6c7` (`EXIT=0`):
  - **Bindings (7/7 unchanged):** `PRESENCE`, `ROOMS`, `SQUAD`, `ANALYTICS_DB`, `BUG_MEDIA`, `RL` (`60/60s`), `RL_WS` (`120/60s`).
  - **Secret names (5/5 unchanged, no values read):** `ADMIN_INITIAL_PASSWORD`, `DISCORD_OAUTH_CLIENT_ID`, `DISCORD_OAUTH_CLIENT_SECRET`, `TURN_API_TOKEN`, `TURN_KEY_ID`.
  - **Compatibility date:** `2026-01-01`.

### Non-Mutating HTTP Smoke Checks

| Endpoint | Expected | Actual | Result |
| --- | --- | --- | --- |
| `GET /health` | `200` | `200` `{"ok":true,"service":"epilod-sync","version":1}` | **PASS** |
| `GET /oauth/config` | `200` | `200` `{"ok":true,"googleEnabled":false,"discordEnabled":true,...}` | **PASS** |
| `GET /diag/admin/summary` | `503` (fail-closed) | `503` | **PASS** |

---

## 5. Boundary & Preservation Confirmations

- **No secrets modified or rotated:** Confirmed via `wrangler versions view` (exact same 5 secret names).
- **No TURN credentials rotated or revoked:** Confirmed.
- **No bindings, env vars, or migrations modified:** Confirmed.
- **No Git mutations:** No staging, commits, pushes, resets, stashes, or branch switches were performed; all 46 unstaged tracked files and 98 prior untracked files were preserved untouched.
- **Cleanup:** Temporary deployment directory and dry-run output directory were removed (`TEMP_CLEANED=true`); repository `node_modules` remains intact (`REPO_NM_EXISTS=True`).

---

## 6. Final Verdict

**`DEPLOYED AND VERIFIED`**
