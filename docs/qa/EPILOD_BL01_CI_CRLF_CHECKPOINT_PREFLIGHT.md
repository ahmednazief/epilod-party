# BL-01 — CRLF Fix Checkpoint Preflight (`tests/roomBackdrop.test.ts`)

**Date:** 2027-01-01  
**Mode:** Strictly read-only (zero edits, zero staging, zero commits, zero pushes, zero workflow dispatches)  
**Branch:** `ai-bridge/setup`  
**HEAD:** `68277e68268075c76ae86e61aaf16944d0c8593d`  
**Target File:** `tests/roomBackdrop.test.ts`  
**Git State:** `staged=0`, `unstaged=29`, `untracked=110` (prior to this report)  
**Final Verdict:** **`SAFE AFTER ISOLATION`**

---

## 1. Exact Diff Accounting (`35 insertions, 28 deletions`)

Every single changed line in `tests/roomBackdrop.test.ts` (`index 8e65b07..0496ae1`) is 100% attributed:

| Group | Lines (`+ / -`) | Exact Hunks / Content | Disposition |
| --- | ---: | --- | --- |
| **A. CRLF normalization fix** | **`+21 / -28`** | 7 `.replace(/\r\n/g, "\n")` additions on existing `fs.readFileSync` calls:<br>1. `shortcutsSrc` (`src/hooks/usePlayerShortcuts.ts`, `@@ -456,10 +456,9 @@`)<br>2. `watchRoomSrc` (`src/components/WatchRoom.tsx`, `@@ -475,19 +474,17 @@`)<br>3. `backdropSrc` (`src/components/RoomBackdropLayer.tsx`, `@@ -475,19 +474,17 @@`)<br>4. `stageSrc` (`src/components/PartyVoiceStage.tsx`, `@@ -497,10 +494,9 @@`)<br>5. `sharedSrc` (`src/components/PartyLoungeShared.tsx`, `@@ -514,10 +510,9 @@`)<br>6. `watchRoomSrc` (`src/components/WatchRoom.tsx`, `@@ -655,10 +650,9 @@`)<br>7. `stageSrc` (`src/components/PartyVoiceStage.tsx`, first part of `@@ -678,14 +672,27 @@`) | **Include in commit** |
| **B. Pre-existing unrelated change** | **`+14 / -0`** | Added `globalsCss` read (with `.replace(/\r\n/g, "\n")`) and `speakingBackdropMatch` assertion checking `[data-has-backdrop="true"] .ep-voice-tile[data-speaking="true"]` `border-color` (second part of `@@ -678,14 +672,27 @@`). | **EXCLUDE — keep unstaged** *(depends on unrelated CSS work; must be preserved untouched in working tree)* |
| **C. Unknown origin** | **`0 / 0`** | None — 100% of `35+ / 28-` accounted for. | — |

---

## 2. Why Isolation Is Required (and 100% Safe)

- The final hunk (`@@ -678,14 +672,27 @@`) contains **both** the `stageSrc` CRLF normalization (Group A) **and** the pre-existing 14-line `globalsCss` speaking-border assertion (Group B).
- **Do NOT run `git add tests/roomBackdrop.test.ts` blindly** — doing so would accidentally stage the pre-existing `globalsCss` assertion, which is unrelated to the CI CRLF fix and may depend on unstaged changes in `src/styles/globals.css`.
- **Safe isolation method:** Build a minimal cached patch containing **only** the 7 Group A `.replace(/\r\n/g, "\n")` replacements (`+21 / -28`), apply it to the index with `git apply --cached` (never touching the working tree), verify `git diff --cached` shows exactly `+21 / -28` and `git diff` still holds exactly the `+14 / -0` Group B hunk, then commit.

---

## 3. Proposed Future Commit

- **File list (exact count: `1`):**
  - `tests/roomBackdrop.test.ts` *(Group A `+21 / -28` hunks only)*
- **Other files required?** **None.** Zero changes needed in any other file.
- **Excluded:** All 28 other unstaged files, the Group B `+14 / -0` hunk inside `tests/roomBackdrop.test.ts`, and all untracked QA reports.
- **Suggested subject:** `test(ci): normalize CRLF line endings in roomBackdrop source assertions`

---

## 4. Validation Evidence

- `node --test tests/roomBackdrop.test.ts` → **`EXIT=0`** (`11/11` passed).
- Deterministic CRLF proof (`usePlayerShortcuts.ts` + `WatchRoom.tsx` converted to `\r\n`) → **`EXIT=0`** (`3/3` raw-CRLF fail, `3/3` normalized-CRLF pass).
- Full `npm test` → **`EXIT=0`**.
- `git -c core.whitespace=cr-at-eol diff --check -- tests/roomBackdrop.test.ts` → **`EXIT=0`**.

---

## 5. Final Verdict

**`SAFE AFTER ISOLATION`** *(zero Git mutations performed in this preflight).*
