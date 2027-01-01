# Epilod Party — Git Checkpoint Preparation Audit (Phases 1–5)

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa`
**Mode:** **STRICT READ-ONLY** (no `git add`, `reset`, `restore`, `stash`, `clean`, `commit`, `push`, or source/test/workflow edits)

---

## 1. Verified Git State & 10-File Inventory Correction

- **Branch:** `ai-bridge/setup`
- **HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa`
- **Staged:** `0`
- **Unstaged tracked:** `39` (`9` in remediation inventory + `30` unrelated)
- **Untracked:** `87` prior + this report (`88` total; includes the 10th remediation file `tests/voiceTransportLabel.test.ts`)

**Why the previous final review said "9 files":**
`git diff --check -- <9 tracked files>` only enumerated the **9 tracked** files and omitted the **1 untracked** new test file (`tests/voiceTransportLabel.test.ts`). The true Phase 1–5 inventory is **10 files** (`9` tracked + `1` untracked).

---

## 2. File-by-File Staging Manifest

| # | Path | Phase | Classification | Remediation Hunks to Include | Pre-Existing Hunks to Exclude | Staging Method | Risk |
| --- | --- | :---: | --- | --- | --- | --- | :---: |
| 1 | `.github/workflows/windows-ci.yml` | P1 | **REMEDIATION ONLY** | Whole file (`+6 / -2`) | None | Explicit `git add --` | Low |
| 2 | `scripts/windows-verify.ps1` | P1 | **REMEDIATION ONLY** | Whole file (`+2 / -2`) | None | Explicit `git add --` | Low |
| 3 | `src/components/RoomPanel.tsx` | P2 | **REMEDIATION ONLY** | Whole file (`+2 / -21`) | None | Explicit `git add --` | Low |
| 4 | `tests/voiceTransportLabel.test.ts` | P2 | **REMEDIATION ONLY** | Whole new file (untracked) | None | Explicit `git add --` | Low |
| 5 | `src/components/PartyLoungeShared.tsx` | P2 | **MIXED BUT CLEANLY SEPARABLE** | **Only** `@@ -55,2 +52,4 @@` (`+2` `case "turnRelayed":`) | All other 25 UI hunks (`+449 / -450`) | `git add -p` (hunk `@@ -55,2 +52,4 @@` only) | Low |
| 6 | `src/components/SettingsModal.tsx` | P5 | **MIXED AND NOT SAFELY SEPARABLE** | EN/AR disclosure (`+7`) inside `@@ -2724,92 +2737,152 @@` | Entire redesigned Account Linking card (`+628 / -...`) | **Leave unstaged** | High |
| 7 | `server/epilod-sync/src/index.js` | P5 | **MIXED AND NOT SAFELY SEPARABLE** | `sanitizeOAuthVaultKey` hoist (`@@ -202,6 +202,13 @@`) | Pre-existing `vaultKey` wiring hunks (`@@ -813,6 @@`, `@@ -862,6 @@`, `@@ -871,6 @@`, `@@ -927,10 @@`) | **Leave unstaged** | Med–High |
| 8 | `server/epilod-sync/test/oauth.test.js` | P5 | **MIXED AND NOT SAFELY SEPARABLE** | 3 Phase 5 tests inside `@@ -104,2 +105,189 @@` + import `@@ -2,2 +2,3 @@` | Pre-existing `preserves and updates auto vaultKey` test | **Leave unstaged** | Med–High |
| 9 | `server/epilod-sync/src/room.js` | P3 | **MIXED AND NOT SAFELY SEPARABLE** | `shouldPersistRttAttachment` + cooldown gate | Builds directly on pre-existing unstaged `att.rttMs` feature (absent on `HEAD`) | **Leave unstaged** | Med |
| 10 | `server/epilod-sync/test/room.test.js` | P3 | **MIXED AND NOT SAFELY SEPARABLE** | `shouldPersistRttAttachment` import + cooldown test in `@@ -2699,2 +2703,151 @@` | Pre-existing `persists rttMs on socket attachment` test | **Leave unstaged** | Med |

---

## 3. Mixed-Hunk Dependency Analysis

1. **`src/components/PartyLoungeShared.tsx` (Safe to split):**
   - `@@ -55,2 +52,4 @@` is a pure 2-line addition inside `voiceTransportLabel()` with **zero** dependencies on any of the other 25 pre-existing hunks (`MemberActionMenuPortal`, `computeMemberCardCoords`, etc.).
   - Required dependency: must be committed **together with** `src/components/RoomPanel.tsx` and `tests/voiceTransportLabel.test.ts` so `RoomPanel.tsx` receives the updated `turnRelayed` label and the new test passes cleanly against `HEAD`.
2. **`src/components/SettingsModal.tsx` (Unsafe to split):**
   - The 7-line EN/AR disclosure sits directly inside the large pre-existing hunk `@@ -2724,92 +2737,152 @@` rewriting the Discord Account Linking card. Staging it independently requires manually editing the patch against `HEAD` context where the enclosing container does not exist.
3. **`server/epilod-sync/src/index.js` & `server/epilod-sync/test/oauth.test.js` (Unsafe to split):**
   - `sanitizeOAuthVaultKey` (`@@ -202,6 +202,13 @@`) is only called by the pre-existing `vaultKey` wiring hunks (`:870`, `:937`). On `HEAD`, `sanitizeOAuthVaultKey` does not exist at all — hoisting it without the callers leaves dead code, and staging the callers pulls in uncheckpointed pre-existing `vaultKey` feature work.
   - `oauth.test.js` places all 3 Phase 5 tests inside the same `@@ -104,2 +105,189 @@` hunk as the pre-existing `vaultKey` test, and depends on the `index.js` export.
4. **`server/epilod-sync/src/room.js` & `server/epilod-sync/test/room.test.js` (Unsafe to split):**
   - On `HEAD`, `room.js` does **not** persist `att.rttMs` in `ping` or `status` at all; Phase 3's cooldown gate (`shouldPersistRttAttachment`) modifies that pre-existing unstaged feature directly. Checkpoint Phase 3 together with the pre-existing Worker/UI batch when ready.

---

## 4. Explicit Exclusion List (Do NOT Stage)
- All `docs/qa/*.md` reports (including master audit, closure, review, and checkpoint reports).
- All `30` unrelated unstaged tracked files (`src/components/ChatVoiceStrip.tsx`, `RatingOverlay.tsx`, `VideoGlassBackdrop.tsx`, `WatchRoom.tsx`, `src/components/ui/*`, `src/lib/*`, `src/store/*`, `src/styles/globals.css`, `tests/ratings.test.ts`, `tests/roomBackdrop.test.ts`, `server/epilod-sync/src/{adminUi,presence,watcherModeration}.js`, `server/epilod-sync/test/admin.test.js`, etc.).
- Untracked `src/components/ui/DiscordRecoveryGuide.tsx`.
- All 5 mixed-and-inseparable remediation files listed above (leave unstaged until their parent feature work is reviewed and checkpointed as a coherent unit).

---

## 5. Recommended Checkpoint Strategy (Two Small, Zero-Risk Commits)

### Commit 1 — Phase 1 (Windows CI Repair)
- **Files (whole-file explicit paths):**
  - `.github/workflows/windows-ci.yml`
  - `scripts/windows-verify.ps1`
- **Proposed subject:** `ci: remove invalid aec feature and run full test suites`

### Commit 2 — Phase 2 (TURN Relay Transport Label)
- **Files:**
  - `src/components/PartyLoungeShared.tsx` *(hunk `@@ -55,2 +52,4 @@` only via `git add -p`)*
  - `src/components/RoomPanel.tsx` *(whole file)*
  - `tests/voiceTransportLabel.test.ts` *(new file)*
- **Proposed subject:** `fix(voice): display TURN Relay label via shared helper`

### Deferred (Keep Unstaged for Combined Feature Checkpoint)
- Phase 3 (`server/epilod-sync/src/room.js`, `server/epilod-sync/test/room.test.js`) and Phase 5 (`src/components/SettingsModal.tsx`, `server/epilod-sync/src/index.js`, `server/epilod-sync/test/oauth.test.js`) — commit together with the pre-existing unstaged `server/epilod-sync` & `SettingsModal` changes once those are explicitly reviewed and approved.

---

## 6. Final Read-Only Safety Check
- Zero `git add`, `reset`, `restore`, `stash`, `clean`, `commit`, or `push` commands executed.
- Zero source, test, workflow, or existing report files edited.
- Only this new report (`docs/qa/EPILOD_CHECKPOINT_PREPARATION_REPORT.md`) was created.
- Index remains empty (`staged=0`); all `39` unstaged tracked files and `87` prior untracked files preserved verbatim.
