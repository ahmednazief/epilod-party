# Epilod Party — `og_beta` Badge Feature Git Checkpoint Plan

- **Date:** 2027-01-01
- **Repository:** `ahmednazief/epilod-party`
- **Branch:** `ai-bridge/setup`
- **Current `HEAD`:** `3f0653970693bff0069dde90c326d8b41d79a5b0` (matches `origin/ai-bridge/setup`)
- **Remote `main`:** `9b17d1e4619a7358a4726483d7e1274f6f305514`
- **Working-Tree State (before this plan):** `0` staged · `63` unstaged · `144` untracked (`145` after creating this plan)
- **Final Verdict:** **SAFE TO STAGE**

---

## 1. Exact 9-File Feature Inventory & Diff Totals

| # | Path | Mode | Insertions | Deletions | Scope |
| --- | --- | --- | ---: | ---: | --- |
| 1 | `server/epilod-sync/src/watcherModeration.js` | Whole file | `+41` | `-0` | `og_beta`, `BUILT_IN_DEFAULT_BADGES`, `getBuiltInDefaultBadge` |
| 2 | `server/epilod-sync/src/presence.js` | Whole file | `+40` | `-14` | `badgeExplicit`, cold-safe `readAdminControls`, `selfBadge` explicit state |
| 3 | `server/epilod-sync/src/adminUi.js` | Whole file | `+126` | `-28` | Gradient SVG badges, `og_beta` UI, drawer draft sync |
| 4 | `server/epilod-sync/test/admin.test.js` | Whole file | `+122` | `-1` | End-to-end Miniflare test + cold-DO reload assertion |
| 5 | `src/lib/presence.ts` | Whole file | `+3` | `-1` | `og_beta` type, `badgeExplicit?`, `selfBadge.explicit?` |
| 6 | `src/store/useFriendsStore.ts` | Whole file | `+15` | `-5` | `badgeExplicit` / `explicit` store propagation |
| 7 | `src/components/ui/VerifiedBadge.tsx` | Whole file | `+96` | `-21` | `og_beta` EN/AR, `explicit`/`badgeExplicit`, `resolveDynamicBadge` allow-list |
| 8 | `src/components/ui/AppIcons.tsx` | Whole file *(see §2)* | `+130` | `-17` | **Only** `AppDynamicBadgeIcon` (`og_beta` + gradient emblems) |
| 9 | `tests/verifiedBadge.test.ts` | Whole file (new) | `+130` | `-0` | `6` frontend regression tests via `esbuild` `transformSync` |
| | **Total (9 files)** | | **`+703`** | **`-87`** | |

---

## 2. `src/components/ui/AppIcons.tsx` Hunk Audit

Live inspection of `git diff -U0 -- src/components/ui/AppIcons.tsx` confirms **every single hunk** (10 zero-context sub-hunks spanning original lines `3439–3481` → new lines `3439–3594`, single unified hunk `@@ -3435,51 +3435,164 @@`) belongs exclusively to `AppDynamicBadgeIcon`:

- The earlier OAuth recovery icon hunks (`AppRecovery*Icon`) were already committed at `efba96d`.
- **No unrelated hunks remain in `src/components/ui/AppIcons.tsx`.**
- Whole-file staging of `src/components/ui/AppIcons.tsx` is therefore exact and clean (`+130 / -17`).

---

## 3. Dependency & Exclusion Verification

- **Internal dependencies:** All 9 files are self-contained and mutually consistent. `AppVerifiedSealIcon` (with `variant="og_beta"`) already exists at `HEAD` in `src/components/ui/AppIcons.tsx` line `3181`. `getPrimarySelfId()` already exists at `HEAD` in `server/epilod-sync/src/presence.js` line `864`.
- **Excluded files (MUST remain unstaged / untracked):**
  - The other `55` modified tracked files in the working tree (Rust files, unrelated UI/store/test files).
  - All `144` other untracked files, explicitly including:
    - `docs/qa/EPILOD_OG_BETA_BADGE_INTEGRATION_READINESS.md`
    - `docs/qa/EPILOD_OG_BETA_BADGE_REGRESSION_HARDENING.md`
    - `docs/qa/EPILOD_OG_BETA_BADGE_CHECKPOINT_PLAN.md`

---

## 4. Build & Test Confidence

All suites passed immediately prior to this plan with no edits since:
- `node --test --experimental-strip-types tests/verifiedBadge.test.ts` → **6/6 PASS** (`138ms`)
- `npm test` → **297/297 PASS** (`tests/*.test.ts`) + **75/75 PASS** (`src/lib/*.test.mjs`)
- `npm --prefix server/epilod-sync test` → **9/9 files, 119/119 PASS** (`28.70s`)
- `npm run build` → **PASS** (`tsc --noEmit`, Vite app + installer builds)

---

## 5. Exact Staging Commands *(Do NOT execute until approved)*

```powershell
git add -- `
  server/epilod-sync/src/watcherModeration.js `
  server/epilod-sync/src/presence.js `
  server/epilod-sync/src/adminUi.js `
  server/epilod-sync/test/admin.test.js `
  src/lib/presence.ts `
  src/store/useFriendsStore.ts `
  src/components/ui/VerifiedBadge.tsx `
  src/components/ui/AppIcons.tsx `
  tests/verifiedBadge.test.ts
```

Post-staging verification commands:
```powershell
git diff --cached --name-status
git diff --cached --stat
git -c core.whitespace=cr-at-eol diff --cached --check
```

Expected staged result: **`9 files changed, 703 insertions(+), 87 deletions(-)`** (with `tests/verifiedBadge.test.ts` as `A` and the other 8 as `M`).

---

## 6. Restrictions Observed

- Strictly read-only plan. Nothing was staged, committed, pushed, stashed, reset, checked out, merged, rebased, or deployed.
- All dirty files, untracked files, and QA reports remain untouched.

---

## 7. Final Verdict

**SAFE TO STAGE**
