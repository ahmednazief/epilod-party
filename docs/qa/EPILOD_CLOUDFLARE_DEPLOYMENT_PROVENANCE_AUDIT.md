# Epilod Party — Cloudflare Worker Deployment Provenance Audit

- **Date:** 2027-01-01
- **Repository:** `ahmednazief/epilod-party`
- **Worker:** `epilod-sync`
- **Previously Audited Deployment (v99):** `1702980f-fe44-4e60-903d-59232416f6c7`
- **Unexpected Newer Deployment (v100, LIVE):** `9ea7c06c-61fa-4083-99a3-58d85d91bde2`
- **Merged `main` Commit:** `9b17d1e4619a7358a4726483d7e1274f6f305514`
- **Final Verdict:** **UNKNOWN PROVENANCE**

---

## 1. Executive Summary

Cloudflare Worker version **#100** (`9ea7c06c-61fa-4083-99a3-58d85d91bde2`) is currently receiving **100%** of production traffic. It was uploaded and deployed via Wrangler by the account owner (`ahmednazief@gmail.com`) **3 hours 41 minutes after** the audited clean-`HEAD` deployment (`1702980f-fe44-4e60-903d-59232416f6c7`, tagged `efba96d997fc88425e632cf624875af3ce8592ac`) and **10 hours 43 minutes before** PR #1 merged into `main`.

Crucially, its script `etag` **differs** from version #99 (`2ff7ccf2...` vs `d3d867b5...`), proving the uploaded Worker bundle changed. However, version #100 carries **no `workers/message`, no tag, and no Git commit SHA**, and Cloudflare metadata does not expose downloadable source attribution. Therefore, **exact source provenance is `UNKNOWN`**.

This does **not** indicate malicious activity (same owner email, author ID, Wrangler source, identical bindings/runtime), nor does it prove a regression — it simply means production code cannot be cryptographically tied to a specific committed Git revision.

---

## 2. Deployment Timeline (UTC)

| Timestamp (UTC) | Event | Details |
| --- | --- | --- |
| `2026-12-28T21:15:23.684Z` | Worker v98 deployed | `88fa8b00-9480-4ec1-8379-481a2f6dcfad` (rollback target, unlabeled) |
| `2026-12-30T09:18–09:22Z` | Local dirty Worker files modified | `src/adminUi.js`, `src/presence.js`, `src/watcherModeration.js` (`+311 / -42` w/ `test/admin.test.js`) |
| `2026-12-31T21:42:52.662Z` | **Worker v99 deployed (audited)** | `1702980f-fe44-4e60-903d-59232416f6c7` · message: `efba96d997fc88425e632cf624875af3ce8592ac` |
| `2026-12-31T22:54:46Z` (`2027-01-01 00:54:46 +0200`) | Git commit `9ea5c017` | `test(worker): prevent Miniflare Vitest timeouts on Windows CI` (test/config only, no `src/` changes) |
| `2027-01-01T01:23:48.194Z` | **Worker v100 deployed (LIVE)** | `9ea7c06c-61fa-4083-99a3-58d85d91bde2` · **no message, no tag, no Git SHA** |
| `2027-01-01T12:06:33Z` | PR #1 merged into `main` | Merge commit `9b17d1e4619a7358a4726483d7e1274f6f305514` |
| `2027-01-01T12:32:37Z` | Post-merge `main` CI passed | Run `53136088460` (`SUCCESS`, `26m 0s`) |

---

## 3. Side-by-Side Provenance & Metadata Comparison

| Field | v99 (`1702980f-...`, audited) | v100 (`9ea7c06c-...`, LIVE) |
| --- | --- | --- |
| Traffic share | `0%` (superseded) | **`100%` (active production)** |
| Version number | `99` | `100` |
| Created on | `2026-12-31T21:42:51.342958Z` | `2027-01-01T01:23:46.790052Z` |
| Deployed on | `2026-12-31T21:42:52.662Z` | `2027-01-01T01:23:48.194Z` |
| Author email | `ahmednazief@gmail.com` | `ahmednazief@gmail.com` |
| Author ID | `6880b15a078b10dc96cdf6540abd4d96` | `6880b15a078b10dc96cdf6540abd4d96` |
| Deployment source | `wrangler` (`version_upload`) | `wrangler` (`version_upload`) |
| `workers/message` | `efba96d997fc88425e632cf624875af3ce8592ac` | ***(absent)*** |
| Tag | `-` | `-` |
| Script `etag` | `d3d867b51bb239b5ab94ae04e371c420bb11646e18ca664e6f515e3a693a7199` | `2ff7ccf2172c061ab4da87a351690e26f9bab6264cd0e1c4360d23437f7bcc64` |
| Git revision confidence | **HIGH** (explicitly tagged `efba96d`) | **UNKNOWN** (different `etag`, no commit metadata) |

---

## 4. Runtime, Handlers & Bindings Comparison

**All runtime settings, handlers, and binding names/IDs are identical between v99 and v100:**

- **Runtime:** `compatibility_date: "2026-01-01"`, `migration_tag: "v3"`, `usage_model: "standard"`
- **Handlers:** `fetch`
- **Named handlers:** `PresenceDO`, `RoomDO`, `SquadDO`, `_resetPeekCachesForTests`, `pickLocationHint`, `sanitizeOAuthVaultKey`
- **Bindings (12/12 identical — no secret values read or exposed):**
  - `ADMIN_INITIAL_PASSWORD` (`secret_text`)
  - `ANALYTICS_DB` (`d1`, `15859ab0-122a-4380-b837-26c098e3c699`)
  - `BUG_MEDIA` (`r2_bucket`, `epilod-bug-media`)
  - `DISCORD_OAUTH_CLIENT_ID` (`secret_text`)
  - `DISCORD_OAUTH_CLIENT_SECRET` (`secret_text`)
  - `PRESENCE` (`durable_object_namespace`, `PresenceDO`, `23559535f266461d800d17df93452701`)
  - `RL` (`ratelimit`, `4821`, `60 / 60s`)
  - `RL_WS` (`ratelimit`, `4822`, `120 / 60s`)
  - `ROOMS` (`durable_object_namespace`, `RoomDO`, `3a931102719a490e9d27fb1b00dae56b`)
  - `SQUAD` (`durable_object_namespace`, `SquadDO`, `7042ff4dabea4d45be0e424d7aa21cad`)
  - `TURN_API_TOKEN` (`secret_text`)
  - `TURN_KEY_ID` (`secret_text`)

Matches `server/epilod-sync/wrangler.jsonc`.

---

## 5. Why It Is Unlabeled & Source Correlation Analysis

- Historically, **all** versions `v91`–`v98` and `v100` omit `workers/message`; only `v99` (`1702980f-...`) included `--message <git-sha>` because it was deployed during the controlled `BL-02` run.
- Thus, omitting `workers/message` is consistent with a standard manual `wrangler deploy` without `--message`.
- No local QA report or repository file references `9ea7c06c` (only the newly written `EPILOD_POST_MERGE_VERIFICATION_REPORT.md` mentions it).
- Between `efba96d` (`v99`) and `2027-01-01T01:23:46Z`, the only committed change under `server/epilod-sync/` was `9ea5c017` (`test/reliability.test.js`, `test/room.test.js`, `vitest.config.js`), which does **not** alter `src/`.
- A plausible hypothesis is that a manual `wrangler deploy` ran from the local working tree containing uncommitted edits to `src/adminUi.js`, `src/presence.js`, and `src/watcherModeration.js` (last modified `2026-12-30`). **This hypothesis cannot be verified read-only** because Wrangler version metadata does not record local diff hashes or source archives.

---

## 6. Recommended Next Action

1. **Decide whether `v100` was intentional:** Confirm with the account owner whether a manual `wrangler deploy` was run at `2027-01-01T01:23:48Z` (`03:23:48 +0200`).
2. **To restore guaranteed commit-to-production parity (when explicitly approved):**
   - Either redeploy cleanly from merged `main` (`9b17d1e4619a7358a4726483d7e1274f6f305514`) with `--message 9b17d1e4619a7358a4726483d7e1274f6f305514` from an isolated clean checkout/worktree, **or**
   - Review/commit the 4 uncommitted Worker files (`src/adminUi.js`, `src/presence.js`, `src/watcherModeration.js`, `test/admin.test.js`) before deploying.
   - Rollback to `1702980f-fe44-4e60-903d-59232416f6c7` (`efba96d`) is also available if immediate revert to audited `BL-02` code is desired.
3. **Prevent recurrence:** Standardize future Worker deploys to always pass `--message $(git rev-parse HEAD)` from a clean checkout (or deploy via CI).

---

## 7. Restrictions Observed

- Strictly read-only investigation.
- No deployment, rollback, Worker config change, secret read/modification, Git mutation, commit, push, or workflow dispatch was performed.
- No secret values were exposed. All existing local changes and untracked files remain untouched.

---

## 8. Final Verdict

**UNKNOWN PROVENANCE**
