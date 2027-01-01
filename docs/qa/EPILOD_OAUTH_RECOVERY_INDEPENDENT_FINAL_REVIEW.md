# Epilod Party — Independent Final Review of OAuth Recovery

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `ac77a8f0cbe346a3b6f8ba459c5f26c64d9963e6` (`feat(oauth): add validated auto vaultKey escrow and security tests`)
**Mode:** **STRICT READ-ONLY** (zero edits, zero Git mutations, zero secrets printed)

---

## Executive Verdict

> **Verdict: `PASS WITH LIMITATIONS`** — **Safe to checkpoint** using the exact **7-file manifest** below (6 whole files + 1 cleanly isolated hunk in `AppIcons.tsx`).

**Important Correction to the Prior 5-File Assessment:**
1. `server/epilod-sync/src/index.js` has **zero unstaged diffs** (already committed in `ac77a8f`) → **`NOT REQUIRED`**.
2. `src/components/ui/AppIcons.tsx` is **cleanly separable by hunk**: its 4 new `AppRecovery*Icon` exports live in a single isolated bottom hunk (`@@ -3923 +4036,147 @@`), completely separate from the 6 unrelated `AppDynamicBadgeIcon` (`og_beta`) hunks (`@@ -3438..3478 @@`) which must be **excluded**.
3. `src/components/SettingsModal.tsx` contains **only** OAuth Account Linking, `DiscordRecoveryGuideModal`, and the Phase 5 EN/AR disclosure across all its hunks (zero unrelated edits).
4. The two new test files (`tests/oauthRecovery.test.ts` and `server/epilod-sync/test/oauth.test.js`) belong in the checkpoint (or a companion test commit).
5. **Clean-checkout safety verified:** Every store method, `Button` variant (`"discord"`), CSS utility class, and Tauri `safeInvoke` command referenced by these 7 files already exists on `HEAD` (`ac77a8f`).

---

## 1. Exact Dependency Graph

```mermaid
flowchart TD
    HEAD_IDX["COMMITTED (ac77a8f): server/epilod-sync/src/index.js"]
    APPICONS["PARTIAL HUNK ONLY: src/components/ui/AppIcons.tsx\n@@ -3923 +4036,147 @@ (4 AppRecovery*Icon exports)"]
    GUIDE["WHOLE FILE (untracked): src/components/ui/DiscordRecoveryGuide.tsx"]
    OAUTH_LIB["WHOLE FILE: src/lib/oauthRecovery.ts"]
    SM["WHOLE FILE: src/components/SettingsModal.tsx"]
    TOAST["WHOLE FILE: src/components/ui/DiscordLinkPromptToast.tsx"]
    T_CLIENT["WHOLE FILE (untracked): tests/oauthRecovery.test.ts"]
    T_WORKER["WHOLE FILE: server/epilod-sync/test/oauth.test.js"]

    APPICONS --> GUIDE
    GUIDE --> SM
    GUIDE --> TOAST
    OAUTH_LIB --> SM
    OAUTH_LIB --> TOAST
    OAUTH_LIB --> T_CLIENT
    HEAD_IDX --> T_WORKER
```

---

## 2. Independent Verification of Security & Functional Invariants

| Requirement | Verified Status | Exact Evidence |
| --- | :---: | --- |
| Required icons & exports exist | **PASS** | `AppDiscordBrandIcon` in `HEAD`; `AppRecoveryFriendsIcon`, `AppRecoveryRatingsIcon`, `AppRecoveryProgressIcon`, `AppRecoveryCloudRestoreIcon` in `AppIcons.tsx` (`@@ -3923 +4036,147 @@`) |
| EN/AR disclosure accuracy | **PASS** | `SettingsModal.tsx:2791-2797` & `DiscordRecoveryGuide.tsx:210-214` both accurately explain encrypted vault, Auto-mode server escrow protected by linked Google/Discord sign-in, not zero-knowledge, and client-only passphrase mode |
| Passphrase key never leaves client | **PASS** | Verified in source (`oauthRecovery.ts:578, 666, 720, 735`) and proven at runtime by `tests/oauthRecovery.test.ts` (`"vaultKey" in sentBodies[0] === false`) |
| Mocked PKCE `mode === "restore"` meaningfulness | **PASS** | `server/epilod-sync/test/oauth.test.js` runs through the real Worker `SELF.fetch("/oauth/exchange")` route, mocking only external `discord.com` endpoints (`token` + `@me`); exercises real verifier validation, real `PresenceDO` binding lookup by verified `subject`, real `syncToken` minting, cross-account isolation (`404` even with victim's `subject`/`watcherId`), and post-unlink restore blocking (`404`) |
| Cross-account isolation & replay prevention | **PASS** | Proven across `/oauth/exchange`, `/oauth/sync`, and `/oauth/unlink` in `oauth.test.js` (`9/9`) |
| Clean-checkout buildability | **PASS** | Zero dependencies on unstaged `useAppStore.ts`, `useFriendsStore.ts`, `useRatingStore.ts`, `globals.css`, or `AppDynamicBadgeIcon` hunks |

---

## 3. File-by-File Checkpoint Manifest

| # | Path | Classification | Exact Scope to Include | Scope to Exclude |
| --- | --- | --- | --- | --- |
| 1 | `src/components/ui/AppIcons.tsx` | **SAFE PARTIAL-HUNK** | **ONLY** `@@ -3923 +4036,147 @@` (4 `AppRecovery*Icon` exports) | First 6 hunks (`@@ -3438..3478 @@`, unrelated `AppDynamicBadgeIcon` / `og_beta` edits) |
| 2 | `src/components/ui/DiscordRecoveryGuide.tsx` | **SAFE WHOLE-FILE** | Entire new file (289 lines) | None |
| 3 | `src/lib/oauthRecovery.ts` | **SAFE WHOLE-FILE** | Entire diff (`+386 / -...`) | None |
| 4 | `src/components/SettingsModal.tsx` | **SAFE WHOLE-FILE** | Entire diff (Account Linking card + `DiscordRecoveryGuideModal` + Phase 5 EN/AR disclosure) | None |
| 5 | `src/components/ui/DiscordLinkPromptToast.tsx` | **SAFE WHOLE-FILE** | Entire diff (companion toast + `DiscordRecoveryGuideModal`) | None |
| 6 | `tests/oauthRecovery.test.ts` | **SAFE WHOLE-FILE** | Entire new frontend test file | None |
| 7 | `server/epilod-sync/test/oauth.test.js` | **SAFE WHOLE-FILE** | Entire diff (`+138 / -1`, mocked PKCE `mode === "restore"` test) | None |
| 8 | `server/epilod-sync/src/index.js` | **NOT REQUIRED** | Already committed in `ac77a8f` (0 unstaged diff) | N/A |

### Proposed Commit Subject(s)
- **Single atomic commit (recommended for the 7 items above):**
  `feat(oauth): add auto vault recovery UI, guide, disclosure, and PKCE tests`
- *(Or optionally split `server/epilod-sync/test/oauth.test.js` into a separate `test(oauth): add mocked Discord PKCE restore round-trip test` commit.)*

### Explicit Exclusion List
- `src/components/ui/AppIcons.tsx` hunks `@@ -3438..3478 @@` (`AppDynamicBadgeIcon` / `og_beta`).
- All `28` other unrelated unstaged tracked files (`PartyLoungeShared.tsx` remaining UI hunks, `RatingOverlay.tsx`, `WatchRoom.tsx`, `ChatVoiceStrip.tsx`, `VideoGlassBackdrop.tsx`, `VerifiedBadge.tsx`, `globals.css`, `useAppStore.ts`, `useFriendsStore.ts`, `useRatingStore.ts`, `server/epilod-sync/src/{adminUi,presence,watcherModeration}.js`, `admin.test.js`, `ratings.test.ts`, `roomBackdrop.test.ts`, etc.).
- All `docs/qa/*.md` reports.

---

## 4. Independent Validation Results (Re-Executed on Current Diffs)

| Check / Suite | Command | Result |
| --- | --- | --- |
| Focused client OAuth test | `node --test tests/oauthRecovery.test.ts` | **PASS** (`1/1`, `256ms`, `RC=0`) |
| Focused Worker OAuth test | `npx vitest run test/oauth.test.js` (in `server/epilod-sync`) | **PASS** (**9/9**, `1.03s`, `RC=0`) |
| TypeScript check | `npx tsc --noEmit` | **PASS** (`RC=0`) |
| Diff hygiene check | `git -c core.whitespace=cr-at-eol diff --check -- <5 tracked scope files>` | **PASS** (`RC=0`) |

*(Full suites `npm test` `366/366` and Worker `119/119` correspond directly to the current final diffs — zero files edited since those runs.)*

---

## 5. Remaining Limitations (Non-Blocking)
1. **Google PKCE provider branch:** `oauth.test.js` mocks the Discord PKCE restore path; Google uses the identical Worker flow (`index.js:725-752`) and is not separately mocked.
2. **No automatic binding/token TTL or per-device token revocation endpoint** (previously documented non-blocking Phase 4 limitations).
3. **`DiscordLinkPromptToast.tsx`** keeps the toast compact and delegates the detailed escrow explanation to `DiscordRecoveryGuideModal` and `SettingsModal.tsx`.

---

## 6. Final Read-Only Git State Verification
- **Branch:** `ai-bridge/setup`
- **HEAD:** `ac77a8f0cbe346a3b6f8ba459c5f26c64d9963e6`
- **Staged:** `0` | **Unstaged:** `33` | **Untracked:** `91` prior + this report (`92` total)
- Zero edits to source, tests, or existing reports; zero Git mutations performed.
