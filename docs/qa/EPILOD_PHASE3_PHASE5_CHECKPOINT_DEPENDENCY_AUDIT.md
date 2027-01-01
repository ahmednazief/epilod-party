# Epilod Party — Phase 3 & Phase 5 Checkpoint Dependency Audit

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `78fcad546ce9f88949bd0278724ed77f0d640185` (`fix(voice): display TURN Relay label via shared helper`)
**Mode:** **STRICT READ-ONLY** (no source, test, config, or existing report edits; no Git mutations)

---

## 1. Verified Git Baseline
- **Branch:** `ai-bridge/setup`
- **HEAD:** `78fcad546ce9f88949bd0278724ed77f0d640185`
- **Staged:** `0`
- **Unstaged tracked:** `36` (`5` in Phase 3/5 scope + `31` unrelated/other)
- **Untracked:** `87` prior + this report (`88` total)

---

## 2. Dependency Graph & File Analysis

```mermaid
flowchart TD
    subgraph P3["Phase 3 — Self-Contained (GO)"]
        ROOM_PARENT["room.js: att.rttMs hibernation persist"] --> ROOM_REM["room.js: shouldPersistRttAttachment 15s cooldown"]
        ROOM_REM --> ROOM_TEST["room.test.js: hibernation + cooldown tests (48/48)"]
    end

    subgraph P5B["Phase 5 Backend — Self-Contained (GO)"]
        IDX_PARENT["index.js: vaultKey escrow on /oauth/exchange & /oauth/sync"] --> IDX_REM["index.js: hoisted sanitizeOAuthVaultKey"]
        IDX_REM --> OAUTH_TEST["oauth.test.js: vaultKey + security tests (8/8)"]
    end

    subgraph P5U["Phase 5 UI — Cross-File Dependencies (NO-GO Standalone)"]
        GUIDE["untracked: DiscordRecoveryGuide.tsx"] --> SM["SettingsModal.tsx: redesigned Account Linking card + EN/AR disclosure"]
        OAUTH_CLIENT["unstaged: src/lib/oauthRecovery.ts"] --> SM
        SM_DISCLOSURE["SettingsModal.tsx: +7 EN/AR disclosure"] -.inside same hunk.-> SM
    end
```

### Detailed Cross-File Dependency Check
1. **Phase 3 (`server/epilod-sync/src/room.js` + `server/epilod-sync/test/room.test.js`):**
   - **Dependencies:** **None** on any other unstaged file.
   - **Why combined commit:** On `HEAD`, `room.js` has no `att.rttMs` persistence in `ping` or `status`; Phase 3's `shouldPersistRttAttachment` directly wraps that pre-existing unstaged feature, and both tests occupy the same `@@ -2699,2 +2703,151 @@` hunk in `room.test.js`.
   - **Independently buildable & testable?** **Yes** (`npm --prefix server/epilod-sync test` passes `118/118`).
2. **Phase 5 Backend (`server/epilod-sync/src/index.js` + `server/epilod-sync/test/oauth.test.js`):**
   - **Dependencies:** **None** on `presence.js` (verified: unstaged `presence.js` diff contains only `badgeExplicit` / `og_beta` changes, zero `vaultKey` changes). Backward-compatible with clients omitting `vaultKey`.
   - **Why combined commit:** `sanitizeOAuthVaultKey` (`@@ -202,6 +202,13 @@`) is only called by the pre-existing `vaultKey` wiring hunks (`:870`, `:937`), and `oauth.test.js` places all 4 `vaultKey`/security tests inside the same `@@ -104,2 +105,189 @@` hunk.
   - **Independently buildable & testable?** **Yes** (`oauth.test.js` passes `8/8`).
3. **Phase 5 UI (`src/components/SettingsModal.tsx`):**
   - **Dependencies (HARD):**
     - **Untracked** `src/components/ui/DiscordRecoveryGuide.tsx` (`import { DiscordRecoveryGuideModal } from "./ui/DiscordRecoveryGuide";`)
     - **Unstaged** `src/lib/oauthRecovery.ts` (`completePassphraseRestore`, `PendingPassphraseRestore`, `OAUTH_NEEDS_PASSPHRASE_CODE`, `keyMode: "auto"`)
   - **Can `SettingsModal.tsx` be committed standalone?** **NO** — committing it alone breaks TypeScript/Vite compilation because `DiscordRecoveryGuide.tsx` is untracked and `oauthRecovery.ts` is unstaged.

---

## 3. Test Coverage Review & Remaining Gaps

| Area | Status | Notes |
| --- | --- | --- |
| RTT persistence cooldown & cumulative drift | **Covered** | `room.test.js` (`shouldPersistRttAttachment` unit + live `RoomDO` test, `48/48`) |
| DO hibernation restoration | **Covered** | `persists rttMs on socket attachment across DO hibernation` (`room.test.js:2700`) |
| OAuth `sanitizeOAuthVaultKey` bounds/type/whitespace | **Covered** | `oauth.test.js` (`8/8`) |
| OAuth `keyMode: "auto"` & `keyMode: "passphrase"` sync | **Covered** | `oauth.test.js` (auto rotate/preserve; passphrase stays `vaultKey: null`) |
| Cross-account `/oauth/sync` & `/oauth/unlink` + unlink replay | **Covered** | `oauth.test.js` (`403`, deletes `oauthBinding`, post-unlink `403`) |
| Full mocked PKCE `mode === "restore"` round-trip | **Missing** | No mocked external Google/Discord `fetch` test yet (non-blocking) |

---

## 4. GO / NO-GO Decisions & Recommended Minimal-Risk Sequence

| Proposed Checkpoint | Decision | Files | Proposed Commit Subject |
| --- | :---: | --- | --- |
| **Checkpoint A — Phase 3 (Worker DO RTT)** | **`GO`** | `server/epilod-sync/src/room.js`, `server/epilod-sync/test/room.test.js` | `fix(worker): persist rttMs across DO hibernation with 15s cooldown` |
| **Checkpoint B — Phase 5 Backend (OAuth Vault)** | **`GO`** | `server/epilod-sync/src/index.js`, `server/epilod-sync/test/oauth.test.js` | `feat(oauth): add validated auto vaultKey escrow and security tests` |
| **Checkpoint C — Phase 5 UI (`SettingsModal.tsx` alone)** | **`NO-GO`** | `src/components/SettingsModal.tsx` alone | *Blocked by untracked `DiscordRecoveryGuide.tsx` + unstaged `src/lib/oauthRecovery.ts`; defer until reviewed together with the OAuth/UI batch.* |

---

## 5. Final Read-Only Safety Check
- Zero edits to source, tests, workflows, or existing reports.
- Zero staging, commits, push, deploy, reset, restore, stash, or clean performed.
- Git index remains empty (`staged=0`); all `36` unstaged tracked files and `87` prior untracked files preserved untouched.
- Only this new report (`docs/qa/EPILOD_PHASE3_PHASE5_CHECKPOINT_DEPENDENCY_AUDIT.md`) was created.
