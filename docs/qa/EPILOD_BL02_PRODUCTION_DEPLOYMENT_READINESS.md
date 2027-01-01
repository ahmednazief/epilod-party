# BL-02 — Production Deployment Readiness Audit (`epilod-sync`)

**Date:** 2026-12-31  
**Mode:** Strictly read-only (NOT deployment authorization)  
**Target Worker:** `epilod-sync` (`server/epilod-sync/wrangler.jsonc`)  
**Verdict:** **`READY FOR EXPLICIT DEPLOYMENT APPROVAL`** *(with documented optional-secret decisions noted below)*

---

## 1. Baseline & Candidate HEAD Verification

| Field | Value |
| --- | --- |
| Branch | `ai-bridge/setup` |
| Actual `HEAD` | **`efba96d997fc88425e632cf624875af3ce8592ac`** |
| Note on prompt SHA | Prompt listed `efba96d997fc88425e632cf624ed77f0d640185` (typo combining `efba96d` prefix with `78fcad5`'s suffix). Actual `HEAD` is `efba96d997fc88425e632cf624875af3ce8592ac`. |
| Latest live deployment | `88fa8b00-9480-4ec1-8379-481a2f6dcfad` (`2026-12-28T21:15:23.684Z`, `100%` traffic) |
| Previous rollback deployment | `cfa7b9c9-b4c4-4061-838d-3370c470d8e6` (`2026-12-28T18:48:23.824Z`) |
| Working-tree state | `staged=0`, `unstaged=46`, `untracked=96` (before this report) |

### Excluded Unstaged Worker Files

These four unstaged files in the working tree are **explicitly excluded** from the deployment candidate and were **not** present in the clean `HEAD` export used for build and test verification:
- `server/epilod-sync/src/adminUi.js`
- `server/epilod-sync/src/presence.js`
- `server/epilod-sync/src/watcherModeration.js`
- `server/epilod-sync/test/admin.test.js`

---

## 2. Clean `HEAD` Source, Build & Test Verification

A clean export of `HEAD` was created outside the repository via:

```powershell
git archive --format=tar --output="$tmpDir\worker.tar" HEAD server/epilod-sync
tar -xf "$tmpDir\worker.tar" -C "$tmpDir"
```

Existing `node_modules` was linked temporarily via a Windows directory junction solely for offline tool execution, then unlinked and the temporary directory removed.

| Command (from clean `HEAD` `server/epilod-sync/`) | Exit Code | Result |
| --- | --- | --- |
| `npx --no-install wrangler deploy --dry-run --outdir "$env:TEMP\epilod-bl02-dryrun-out"` | **`0`** | Bundle built cleanly: `932.75 KiB / gzip: 177.44 KiB`. All 7 bindings match `wrangler.jsonc`. |
| `npx --no-install vitest run` | **`0`** | **9/9 test files passed, 118/118 tests passed** (`13.26s`). |

Key suite breakdown (clean `HEAD`, without the 4 excluded unstaged files):
- `test/oauth.test.js`: **9/9 passed** (`218ms`)
- `test/room.test.js`: **48/48 passed** (`9536ms`) — includes `rttMs` DO hibernation persistence, 15s cooldown throttling, and `O7-B` `startSegIdx` / `alignedStartSecs` validation
- `test/diag.test.js`: **7/7 passed**
- `test/squad.test.js`: **2/2 passed**
- `test/security_audit.test.js`: **2/2 passed**
- `test/beta_observability.test.js`: **3/3 passed**

Confirmed: **zero dependency** on the four excluded unstaged files.

---

## 3. Production Environment Compatibility Matrix

Only binding/secret **names and presence** were inspected. No secret values were retrieved or printed.

| Name | Type | Live on `88fa8b00` | Required at Startup? | Behavior When Missing | Deployment Blocker? |
| --- | --- | --- | --- | --- | --- |
| `ROOMS` (`RoomDO`) | DO Binding | Present | Yes | Matches `wrangler.jsonc` | No |
| `PRESENCE` (`PresenceDO`) | DO Binding | Present | Yes | Matches `wrangler.jsonc` | No |
| `SQUAD` (`SquadDO`) | DO Binding | Present | Yes | Matches `wrangler.jsonc` | No |
| `ANALYTICS_DB` (`epilod-analytics`) | D1 Binding | Present | Yes | Matches `wrangler.jsonc` | No |
| `BUG_MEDIA` (`epilod-bug-media`) | R2 Binding | Present | Optional (checked `if (!r2Key \|\| !env.BUG_MEDIA)`) | Matches `wrangler.jsonc` | No |
| `RL` (`60 req / 60s`) | Rate Limit | Present | Yes | Matches `wrangler.jsonc` | No |
| `RL_WS` (`120 req / 60s`) | Rate Limit | Present | Yes | Matches `wrangler.jsonc` | No |
| `TURN_KEY_ID` | Secret | **Present** | No (checked per request) | Returns `{ type: "turnCredentials", enabled: false }` | No |
| `TURN_API_TOKEN` | Secret | **Present** | No (checked per request) | Returns `{ type: "turnCredentials", enabled: false }` | No |
| `DISCORD_OAUTH_CLIENT_ID` | Secret | **Present** | No | `/oauth/config` returns `discordEnabled: false`; `/oauth/exchange` returns HTTP `501 not_configured` | No |
| `DISCORD_OAUTH_CLIENT_SECRET` | Secret | **Present** | No | Only used during Discord `/oauth/exchange` | No |
| `ADMIN_INITIAL_PASSWORD` | Secret | **Present** | No | Read with `typeof env?.ADMIN_INITIAL_PASSWORD === "string"` guard | No |
| `GOOGLE_OAUTH_CLIENT_ID` | Secret | **Missing** | No | `/oauth/config` returns `googleEnabled: false`; `/oauth/exchange` returns HTTP `501 not_configured` cleanly | No *(feature safely disabled)* |
| `GOOGLE_OAUTH_CLIENT_SECRET` | Secret | **Missing** | No | Only sent if present during Google token exchange | No *(feature safely disabled)* |
| `DIAG_ADMIN_TOKEN` | Secret | **Missing** | No | `/diag/admin/*` returns HTTP `503 "Admin dashboard not configured"` cleanly | No *(dashboard safely disabled)* |
| `DIAG_MAX_REPORTS` / `DIAG_RETENTION_DAYS` | Env var | **Missing** | No | Defaults to `5000` / `30` days (`src/index.js:1052-1053`) | No |
| `GITHUB_REPO` / `GITHUB_TOKEN` | Env / Secret | **Missing** | No | `GITHUB_REPO` defaults to `"ahmednazief/epilod-party"`; `GITHUB_TOKEN` header added only if set | No |
| `TURN_MONTHLY_MAX_GRANTS` | Env var | **Missing** | No | Defaults to `20000` (`src/room.js:2074-2075`) | No |

**Conclusion:** None of the missing optional secrets/vars break startup, deployment, or silently break routes. Missing features fail closed with explicit `501`/`503` responses or safe defaults.

---

## 4. OAuth Recovery Deployment Review

Committed diff (`3fadb0e..HEAD -- server/epilod-sync/src/index.js`) is strictly **13 lines added, 0 removed**:

- **`sanitizeOAuthVaultKey(raw)`:** Accepts only trimmed strings of length `32..128` with no whitespace; returns `null` otherwise.
- **`POST /oauth/exchange` (`mode: "restore"`):** Adds `vaultKey: typeof existing.vaultKey === "string" ? existing.vaultKey : null` to the JSON response. Existing linked users without a stored `vaultKey` receive `null` cleanly (backward-compatible).
- **`POST /oauth/exchange` (`mode: "link"` / `"switch"`):** Persists `vaultKey: incomingVaultKey` (`null` when omitted or invalid — **Passphrase mode** omits `vaultKey` so no key is escrowed or stored).
- **`POST /oauth/sync`:** Preserves existing `vaultKey` when `body?.vaultKey` is absent/invalid: `incomingVaultKey ?? (typeof existing.vaultKey === "string" ? existing.vaultKey : null)`.
- **`POST /oauth/unlink`:** Unchanged. Enforces `watcherId` binding match and `syncToken` verification.
- **PKCE & Account Isolation:** Unchanged. PKCE `code_verifier`, `redirectUri` loopback regex, `oauth:${provider}:${subject}` DO isolation, and Ed25519 verification remain intact.

**Backward compatibility:** Fully backward-compatible for existing linked users and stored `oauthBinding` records in `PresenceDO`.

---

## 5. Durable Object & Migration Compatibility

- **`server/epilod-sync/wrangler.jsonc`:** Zero changes since `3fadb0e`. Existing SQLite DO migrations (`v1: RoomDO`, `v2: PresenceDO`, `v3: SquadDO`) are unchanged.
- **`server/epilod-sync/migrations/` (D1):** Zero changes since `3fadb0e`.
- **`RoomDO` RTT attachment persistence (`src/room.js`):**
  - Adds pure helper `shouldPersistRttAttachment(...)` with `20ms` delta and `15_000ms` cooldown (`forcePersist` on `rttDue`/`rttChanged`).
  - Reuses the existing `att.rttMs` field on the socket attachment — **no schema change, no new storage key, no destructive transition**.
  - Existing attachments with or without `rttMs` remain readable (`typeof att.rttMs === "number" ? att.rttMs : null`).
- **`RoomDO` `O7-B` `sanitizeStreamInfo` (`src/room.js`):**
  - Optionally accepts paired `startSegIdx` and `alignedStartSecs` (rejects partial/invalid pairs). Existing clients omitting both fields behave identically.

---

## 6. TURN Compatibility

- Live secrets `TURN_KEY_ID` and `TURN_API_TOKEN` are **present** on production Worker `88fa8b00`.
- `RoomDO` (`requestTurnCredentials`) requires `>= 2` active sockets, enforces per-client + monthly quota (`20000` default via `__turn_quota_v1__` DO), requests `ttl: 3600` credentials from Cloudflare Calls/TURN, and refunds quota on upstream error/timeout/malformed response.
- **Rotation guidance:** No credential rotation is required *before* deploying `HEAD`. If rotation is desired as routine hygiene, rotate **after** deploying and verifying `epilod-sync` so any troubleshooting isolates code rollout from credential rollover.

---

## 7. Rollback Readiness

- **Technical availability:** Previous active version `88fa8b00-9480-4ec1-8379-481a2f6dcfad` (`2026-12-28T21:15:23.684Z`) remains available in Cloudflare's version history as the immediate rollback target after deploying `efba96d`. Prior version `cfa7b9c9-b4c4-4061-838d-3370c470d8e6` (`2026-12-28T18:48:23.824Z`) is also present.
- **DO data compatibility on rollback:** `att.rttMs` uses the existing field name and type; older Worker code reads it without error.
- **OAuth data compatibility on rollback:** `PresenceDO` stores `oauthBinding` as a plain JS object. If a user links with Auto mode on `HEAD` (writing `vaultKey`), rolling back to `88fa8b00` will simply **ignore** `vaultKey` (no crash or data loss). However, `vaultKey` would not be returned on restore until `HEAD` is re-deployed.
- **TURN compatibility on rollback:** Unchanged; existing `TURN_KEY_ID` / `TURN_API_TOKEN` remain compatible with both versions.

---

## 8. Recommended Deployment & Verification Sequence (Requires Explicit Approval)

When you explicitly approve deployment:

1. Create a clean temporary worktree or archive of `efba96d997fc88425e632cf624875af3ce8592ac` (never deploy from the dirty working tree).
2. Run `npx --no-install wrangler deploy --message "efba96d"` from the clean `server/epilod-sync/` directory (so future drift audits can prove exact commit provenance).
3. Verify:
   - `npx --no-install wrangler deployments list` shows the new version at `100%` with message `efba96d`.
   - Smoke check `GET /oauth/config` returns `ok: true`, `discordEnabled: true`, `googleEnabled: false`.
   - Confirm no error spike in `wrangler tail` or Workers Observability logs.
   - Verify rollback anchor `88fa8b00-9480-4ec1-8379-481a2f6dcfad` remains retained.
4. Decide intentionally (non-blocking) whether to configure `DIAG_ADMIN_TOKEN` (to enable `/diag/admin/*`) or `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` (to enable Google OAuth).

---

## 9. Final Verdict

**`READY FOR EXPLICIT DEPLOYMENT APPROVAL`**

- Zero code, build, test, migration, DO, OAuth, or TURN blockers were found for deploying clean `HEAD` (`efba96d997fc88425e632cf624875af3ce8592ac`).
- No deployment, secret change, TURN rotation, Cloudflare resource modification, or Git mutation occurred during this audit.
