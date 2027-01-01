# Epilod Party — Dirty Cloudflare Worker Changes Forensic Review

- **Date:** 2027-01-01
- **Repository:** `ahmednazief/epilod-party`
- **Active Production Deployment (v100):** `9ea7c06c-61fa-4083-99a3-58d85d91bde2` (`etag`: `2ff7ccf2172c061ab4da87a351690e26f9bab6264cd0e1c4360d23437f7bcc64`)
- **Previous Audited Deployment (v99):** `1702980f-fe44-4e60-903d-59232416f6c7` (`etag`: `d3d867b51bb239b5ab94ae04e371c420bb11646e18ca664e6f515e3a693a7199`, message `efba96d9...`)
- **Merged `main`:** `9b17d1e4619a7358a4726483d7e1274f6f305514` (local `HEAD` is `3f065397...`, which is identical to the merged PR #1 head for `server/epilod-sync/`)
- **Recommendation:** **Review and separately integrate the local Worker changes** *(and, once decided, deploy cleanly from a committed revision with `--message <sha>` — do **not** treat `v100` as proven equivalent until redeployed from Git).*

---

## 1. Phase 1 — Exact Dirty File Inventory (`server/epilod-sync/`)

From `git status --short -- server/epilod-sync` (0 untracked files under `server/epilod-sync/`):

| File | Status | Diff Stat | Role |
| --- | --- | --- | --- |
| `server/epilod-sync/src/watcherModeration.js` | Modified | `+41` | Production (`og_beta` tier, `BUILT_IN_DEFAULT_BADGES`, `getBuiltInDefaultBadge`) |
| `server/epilod-sync/src/presence.js` | Modified | `+54 / -10` (`+44` net) | Production (`badgeExplicit` flag, default badge fallback, `selfBadge` explicit state) |
| `server/epilod-sync/src/adminUi.js` | Modified | `+154 / -?` (`154` lines changed) | Production Admin Dashboard UI (gradient SVG badges, `og_beta` metadata, drawer draft sync) |
| `server/epilod-sync/test/admin.test.js` | Modified | `+104` | Test-only (end-to-end Miniflare test for `og_beta` + explicit override/removal) |

**Total diff:** `4 files changed, 311 insertions(+), 42 deletions(-)`

---

## 2. Phase 2 — Per-File Forensic Diff Analysis

### 2.1 `server/epilod-sync/src/watcherModeration.js` (`+41`)
- **Purpose:** Adds `"og_beta"` (`"Beta Verified"`) to `VALID_BADGE_TIERS` and `BADGE_DEFAULTS`. Defines frozen `BUILT_IN_DEFAULT_BADGES` mirroring 6 hardcoded watcher IDs (`verified` × 4, `og_beta` × 2) and exports `getBuiltInDefaultBadge(watcherId)`.
- **Behavior change:**
  - `getWatcherControls(db, watcherId, nowMs)`: When no D1 `watcher_controls` row exists, falls back to `getBuiltInDefaultBadge(cleanId)`. Explicit D1 rows (including `badge_tier = 'none'`) take precedence.
  - `getAllWatcherControlsMap(db, nowMs)`: Seeds missing built-in default badge entries into the returned map.
- **Security / auth / persistence:** No auth, moderation, ban, or schema changes. Pure read-time badge defaults; does not write to D1.
- **Dependencies:** Imported by `src/presence.js` (`getBuiltInDefaultBadge`).

### 2.2 `server/epilod-sync/src/presence.js` (`54` changed lines)
- **Purpose:** Integrates `getBuiltInDefaultBadge` and propagates `badgeExplicit: boolean` across live presence snapshots, friend list entries, peer peek/heartbeat payloads, and `selfBadge`.
- **Key changes:**
  - Imports `getBuiltInDefaultBadge` from `./watcherModeration.js`.
  - Updates `getCachedBadgeControls(nowMs, selfId)` to return `badgeExplicit: true` when `this.adminControlsCache` is present, otherwise falls back to `getBuiltInDefaultBadge(selfId || this.getPrimarySelfId())` with `badgeExplicit: false`. (`getPrimarySelfId()` is confirmed defined at line 864.)
  - Adds `badgeExplicit` to `buildLiveSnapshot`, friend-list hydration, peer online push, and peek responses.
  - Updates `selfBadge` construction (around line 1926): when `selfCtrl` exists, emits `{ tier: selfCtrl.badgeTier || "none", label: ..., explicit: true }` even if `badgeTier === "none"` (previously emitted `null`).
- **Compatibility note (P3):** Older desktop clients expecting `selfBadge === null` when a user has no badge now receive `{ tier: "none", label: "", explicit: true }` if an explicit `watcher_controls` row exists. Verify desktop client handling before releasing.
- **Security / auth / persistence:** No auth bypass, no new writes, no secret changes. Note: `getCachedBadgeControls` previously had a dead `if (raw.status === "suspended" && raw.banExpiresAtMs ...)` branch returning the exact same badge object, which was cleaned up.

### 2.3 `server/epilod-sync/src/adminUi.js` (`154` changed lines)
- **Purpose:** Visual upgrade of Admin Dashboard badge icons to gradient SVGs with CSS drop shadows, adds `og_beta` (`"Beta Verified"`, `#F59E0B`), and updates drawer open-state sync so freshly loaded `res.data.controls` updates `watcherDraftBadge`/`watcherDraftBadgeLabel` only if the admin hasn't already edited them.
- **Security / auth:** Uses `document.createElementNS` / `setAttribute` (no raw `innerHTML` injection). No auth or API route changes.
- **Unfinished / experimental code:** None observed. Note `makeGradientBadgeSvg` generates sequential `id="ep_bg_<n>"` gradient IDs cleanly.

### 2.4 `server/epilod-sync/test/admin.test.js` (`+104`)
- **Purpose:** Test-only. Verifies `og_beta` appears in `/admin/app.js`, Haneen/MAHMOUD receive default `og_beta` without D1 rows, `/history` returns `og_beta`, granting `og_beta` works, and setting `none` explicitly overrides the default in both D1 and `PresenceDO`.

---

## 3. Phase 3 — Comparison Against Production Evidence (`v99` vs `v100`)

| Question | Assessment |
| --- | --- |
| Could these changes explain the `v99` → `v100` script `etag` difference (`d3d867b5...` → `2ff7ccf2...`)? | **Yes — plausible and technically consistent.** All 3 source files change the bundled JS (`index.js` entry imports `presence.js`, `watcherModeration.js`, `adminUi.js`), while adding zero new bindings, handlers, DO classes, or migrations — matching `v100`'s identical 12 bindings, runtime, and named handlers. |
| Can the deployed bundle `v100` be reconstructed from local revisions? | **No (not proven).** Wrangler version metadata does not provide downloadable source or bundle hash input, and `v100` has no `workers/message` / Git SHA. |
| What remains impossible to prove read-only? | Whether `v100` was built from *exactly* this dirty tree (vs. a slightly different local edit or another machine) without checking live `/admin/app.js` / runtime behavior or redeploying from a known commit. |
| Could `v100` contain code absent from merged `main`? | **Yes — likely.** Neither `og_beta` nor `BUILT_IN_DEFAULT_BADGES` / `badgeExplicit` is in merged `main` (`9b17d1e4...`), because these 4 files were intentionally excluded from the `BL-02` deploy (`efba96d`) and PR #1. |

**Cross-workspace dependency note:** These Worker changes pair with pre-existing uncommitted desktop frontend changes (including `src/components/ui/AppIcons.tsx` `og_beta` hunks, `src/components/ui/VerifiedBadge.tsx`, and `src/lib/presence.ts`), which should be reviewed together when integrating.

---

## 4. Phase 4 — Risk Assessment

| ID | Severity | Finding |
| --- | --- | --- |
| F-01 | **P2 Medium** | Production `v100` (`9ea7c06c-...`) cannot be cryptographically attributed to a committed Git revision (`UNKNOWN PROVENANCE`), and likely contains uncommitted code absent from merged `main`. |
| F-02 | **P3 Low** | `selfBadge` now emits `{ tier: "none", label: "", explicit: true }` instead of `null` when an explicit `watcher_controls` row with `none` exists — confirm older desktop clients treat `tier: "none"` identically to `null`. |
| F-03 | **P3 Low** | `BUILT_IN_DEFAULT_BADGES` hardcodes 6 watcher IDs in Worker source; ensure any future badge changes use D1 `watcher_controls` rows rather than growing static lists. |
| F-04 | **Informational** | No security, authorization, moderation, encryption, rate-limit, or data-migration regressions were identified in any of the 4 diffs. |
| F-05 | **Informational** | `test/admin.test.js` covers the new Worker feature cleanly, though these 4 dirty files have not yet been committed or run together in `main` CI. |

**Confidence Level:** **High** on local diff semantics and risk classification; **Medium** on `v100` being deployed from this exact dirty tree (plausible, unprovable without source/bundle access).

---

## 5. Recommendation

**Review and separately integrate the local Worker changes** *(recommended over blind rollback or blind redeploy)*.

- If the `og_beta` / gradient badge feature is **wanted in production**: review these 4 Worker files alongside their matching frontend files (`AppIcons.tsx`, `VerifiedBadge.tsx`, `presence.ts`), verify `selfBadge` `{ tier: "none", explicit: true }` compatibility, run the Worker Vitest suite, commit cleanly, and redeploy with `--message $(git rev-parse HEAD)`.
- If production should strictly match **merged `main`** (`9b17d1e4...`) right now: deploy cleanly from a clean checkout of `main` with `--message 9b17d1e4619a7358a4726483d7e1274f6f305514` (or roll back to `v99` `1702980f-...`).

*No recommendation was executed.*

---

## 6. Restrictions Observed

- Strictly read-only. No deployment, rollback, staging, commit, push, stash, reset, checkout, rebase, Worker edit, or secret access was performed. All dirty and untracked files remain intact.
