# BL-02 — Production Worker Deployment Drift Report (`epilod-sync`)

**Date:** 2026-12-31  
**Mode:** Strictly read-only (no deploy, no secret/env changes, no TURN rotation, no Cloudflare resource changes, no Git mutations)  
**Target Worker:** `epilod-sync` (`server/epilod-sync/wrangler.jsonc`)  
**Drift Verdict:** **`behind` (strong timestamp correlation — exact source commit `unknown` from Cloudflare metadata alone)**

---

## 1. Git Baseline Verification

| Field | Value |
| --- | --- |
| Branch | `ai-bridge/setup` |
| HEAD | `efba96d997fc88425e632cf624875af3ce8592ac` (exact match to expected) |
| Staged files | `0` |
| Unstaged tracked files | `46` (preserved untouched) |
| Untracked files (before this report) | `95` (preserved untouched) |
| Worker config file | `server/epilod-sync/wrangler.jsonc` (note: no `wrangler.toml` exists) |

Unstaged Worker files in the working tree (outside `HEAD`):
- `server/epilod-sync/src/adminUi.js`
- `server/epilod-sync/src/presence.js`
- `server/epilod-sync/src/watcherModeration.js`
- `server/epilod-sync/test/admin.test.js`

Combined unstaged Worker diff: `4 files changed, 311 insertions(+), 42 deletions(-)`.

---

## 2. Read-Only Wrangler Authentication Check

Command executed from `server/epilod-sync/`:

```powershell
npx --no-install wrangler whoami
```

| Field | Value |
| --- | --- |
| Exit code | `0` |
| Wrangler version | `4.166.0` (update available `4.177.0`) |
| Auth method | OAuth Token (credential file path present; token/email/account ID redacted) |
| Account access | Confirmed (1 account; `workers (read/write)`, `d1 (write)`, `workers_scripts (write)`, `workers_tail (read)` scopes present) |

> No tokens, secrets, email addresses, or account IDs are printed in this report.

---

## 3. Production Deployment & Version Inventory (Read-Only)

Commands executed from `server/epilod-sync/`:

```powershell
npx --no-install wrangler deployments list
npx --no-install wrangler versions list
npx --no-install wrangler versions view 88fa8b00-9480-4ec1-8379-481a2f6dcfad
```

All three commands exited with code `0`.

### Latest Active Production Deployment

| Field | Value |
| --- | --- |
| Deployment Timestamp (UTC) | `2026-12-28T21:15:23.684Z` |
| Traffic Allocation | `100%` |
| Version ID | `88fa8b00-9480-4ec1-8379-481a2f6dcfad` |
| Version Created (UTC) | `2026-12-28T21:15:22.467Z` |
| Source Metadata | `Unknown (version_upload)` / `Unknown (deployment)` |
| Tag | `-` (none) |
| Message | `-` (none) |
| Handlers | `fetch` |
| Compatibility Date | `2026-01-01` |

### Previous Rollback Candidate Deployment

| Field | Value |
| --- | --- |
| Deployment Timestamp (UTC) | `2026-12-28T18:48:23.824Z` |
| Traffic Allocation | `100%` (prior active deployment) |
| Version ID | `cfa7b9c9-b4c4-4061-838d-3370c470d8e6` |
| Version Created (UTC) | `2026-12-28T18:48:22.592Z` |
| Tag / Message | `-` / `-` |

### Recent Deployment Timeline (Last 10 Deployments)

| Deployment Created (UTC) | Version ID | Version Created (UTC) | Tag / Message |
| --- | --- | --- | --- |
| `2026-12-28T21:15:23.684Z` | `88fa8b00-9480-4ec1-8379-481a2f6dcfad` | `2026-12-28T21:15:22.467Z` | `-` / `-` |
| `2026-12-28T18:48:23.824Z` | `cfa7b9c9-b4c4-4061-838d-3370c470d8e6` | `2026-12-28T18:48:22.592Z` | `-` / `-` |
| `2026-12-26T20:06:08.416Z` | `18b38ad8-1229-4e83-b7f5-06c2238844a3` | `2026-12-26T20:06:06.830Z` | `-` / `-` |
| `2026-12-26T05:16:49.648Z` | `eca5ab48-65f3-4981-8d5f-a182b049d736` | `2026-12-26T05:16:48.482Z` | `-` / `-` |
| `2026-12-25T17:44:58.759Z` | `210e2674-870d-41c1-a511-dea6544c8213` | `2026-12-25T17:44:56.944Z` | `-` / `-` |
| `2026-12-23T15:14:04.251Z` | `ed47353f-942e-40df-9721-420261452881` | `2026-12-23T15:14:02.955Z` | `-` / `-` |
| `2026-12-22T13:47:33.034Z` | `3bbe4086-77c7-4adf-95f7-091a8c9a456f` | `2026-12-22T13:47:31.681Z` | `-` / `-` |
| `2026-12-22T13:36:54.570Z` | `d0bb2a80-ab0c-4e3c-8282-d698c83df51b` | `2026-12-22T13:36:53.107Z` | `-` / `-` |
| `2026-12-20T15:11:39.186Z` | `58944329-9621-4bd3-8a3f-e1ac457c7031` | `2026-12-20T15:11:37.822Z` | `-` / `-` |
| `2026-12-20T14:50:30.907Z` | `e1346c16-3c60-4375-9e3d-c1725a4745fb` | `2026-12-20T14:50:29.512Z` | `-` / `-` |

### Live Bindings & Secret Names (`88fa8b00-9480-4ec1-8379-481a2f6dcfad`)

**Bindings** (all match `server/epilod-sync/wrangler.jsonc` verbatim):
- `env.PRESENCE` → Durable Object `PresenceDO`
- `env.ROOMS` → Durable Object `RoomDO`
- `env.SQUAD` → Durable Object `SquadDO`
- `env.ANALYTICS_DB` → D1 Database `15859ab0-122a-4380-b837-26c098e3c699`
- `env.BUG_MEDIA` → R2 Bucket `epilod-bug-media`
- `env.RL` → Rate Limit `60 requests/60s`
- `env.RL_WS` → Rate Limit `120 requests/60s`

**Live Secret Names** (names only; zero values inspected or printed):
- `ADMIN_INITIAL_PASSWORD`
- `DISCORD_OAUTH_CLIENT_ID`
- `DISCORD_OAUTH_CLIENT_SECRET`
- `TURN_API_TOKEN`
- `TURN_KEY_ID`

*(Not currently set on `88fa8b00`: `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `DIAG_ADMIN_TOKEN`, `DIAG_MAX_REPORTS`, `DIAG_RETENTION_DAYS`, `GITHUB_REPO`, `GITHUB_TOKEN`.)*

---

## 4. Correlation Against Git History & `HEAD` (`efba96d`)

Because Cloudflare version/deployment metadata carries **no Git SHA, tag, or message** (`Source: Unknown`, `Tag: -`, `Message: -`), exact source commit provenance **cannot be cryptographically proven** from Cloudflare metadata alone (**exact commit = `unknown`**).

However, UTC timestamp correlation across multiple deployments aligns tightly with local Git history:

| Git Commit | Commit Time (UTC) | Deployment Version | Deployment Time (UTC) | Delta |
| --- | --- | --- | --- | --- |
| `4f4509a` | `2026-12-25T17:45:05Z` | `210e2674` | `2026-12-25T17:44:58.759Z` | `-6s` |
| `4bc71bf` | `2026-12-26T05:16:13Z` | `eca5ab48` | `2026-12-26T05:16:49.648Z` | `+36s` |
| `2304515` | `2026-12-28T18:47:40Z` | `cfa7b9c9` | `2026-12-28T18:48:23.824Z` | `+43s` |
| `3fadb0e` | `2026-12-28T21:15:18Z` | **`88fa8b00` (live)** | `2026-12-28T21:15:23.684Z` | `+5s` |

### Worker Commits After `2026-12-28T21:15:23Z` (Not Present in Latest Deployment)

No Cloudflare deployment has been created since `2026-12-28T21:15:23.684Z`. Four subsequent commits on `ai-bridge/setup` touch `server/epilod-sync/`:

| Commit | Time (UTC) | Subject | Files Modified in `server/epilod-sync/` |
| --- | --- | --- | --- |
| `b87501a` | `2026-12-30T06:28:41Z` | `feat(stream): O7-B variable-GOP SmartRemux capability gating, late-join alignment, and timestamp fix` | `src/room.js`, `test/room.test.js` |
| `b0fd839` | `2026-12-31T20:48:57Z` | `fix(worker): persist rttMs across DO hibernation with 15s cooldown` | `src/room.js`, `test/room.test.js` |
| `ac77a8f` | `2026-12-31T20:49:03Z` | `feat(oauth): add validated auto vaultKey escrow and security tests` | `src/index.js`, `test/oauth.test.js` |
| `efba96d` (`HEAD`) | `2026-12-31T20:57:20Z` | `feat(oauth): add auto vault recovery UI, guide, disclosure, and PKCE tests` | `test/oauth.test.js` |

Total committed drift (`3fadb0e..HEAD -- server/epilod-sync`):
- `server/epilod-sync/src/index.js`: `+13`
- `server/epilod-sync/src/room.js`: `+77` / `-3`
- `server/epilod-sync/test/oauth.test.js`: `+327`
- `server/epilod-sync/test/room.test.js`: `+241`
- **Total:** `4 files changed, 655 insertions(+), 3 deletions(-)` (`2` runtime source files, `2` test files).

---

## 5. Drift Verdict & Remaining Uncertainty

- **Exact commit identity from Cloudflare metadata:** `unknown` (no Git SHA, tag, or message attached to `88fa8b00-9480-4ec1-8379-481a2f6dcfad`).
- **Operational drift assessment:** **`behind`** — the latest production deployment (`2026-12-28T21:15:23.684Z`) predates all four Worker commits from `2026-12-30`–`2026-12-31` (`b87501a`, `b0fd839`, `ac77a8f`, `efba96d`). Specifically, production does **not** yet have:
  1. `O7-B` variable-GOP / SmartRemux capability signaling updates in `src/room.js` (`b87501a`).
  2. `rttMs` DO hibernation persistence with 15s cooldown in `src/room.js` (`b0fd839`).
  3. Validated auto `vaultKey` escrow in `src/index.js` (`ac77a8f`).
- **Remaining uncertainty:** Because the Worker was uploaded with `Tag: -` and `Message: -`, we cannot rule out local uncommitted edits having been bundled into `88fa8b00` at upload time on `2026-12-28`. Future deployments should pass `--message <short-sha>` (or a version tag) so provenance is auditable.

---

## 6. Safest Deployment Source Recommendation

1. **Do NOT deploy from the current dirty working tree** unless the four unstaged Worker files (`adminUi.js`, `presence.js`, `watcherModeration.js`, `test/admin.test.js`) are explicitly reviewed, tested, and approved for production release.
2. **Recommended source when ready to deploy (requires explicit user approval):** Deploy `server/epilod-sync` from a **clean checkout / git worktree of `HEAD` (`efba96d997fc88425e632cf624875af3ce8592ac`)** with an explicit `--message "efba96d"` (or equivalent release tag).
3. **Rollback anchor:** `cfa7b9c9-b4c4-4061-838d-3370c470d8e6` (`2026-12-28T18:48:23.824Z`) is the prior deployment; `88fa8b00-9480-4ec1-8379-481a2f6dcfad` (`2026-12-28T21:15:23.684Z`) is the immediate rollback target after deploying `efba96d`.
4. **Secret reminder (names only):** `DIAG_ADMIN_TOKEN`, `GOOGLE_OAUTH_CLIENT_ID`, and `GOOGLE_OAUTH_CLIENT_SECRET` are not currently configured on live version `88fa8b00`; decide intentionally whether they should remain unset prior to any production rollout.
