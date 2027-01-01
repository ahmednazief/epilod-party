# BL-01 — Windows CI CRLF Line-Ending Fix Report

**Date:** 2027-01-01  
**Branch:** `ai-bridge/setup`  
**HEAD:** `68277e68268075c76ae86e61aaf16944d0c8593d`  
**Changed File:** `tests/roomBackdrop.test.ts` *(zero application/Rust/CI/Git-config changes)*  
**Final Verdict:** **`PASS`**

---

## 1. Exact Code Changes

Added `.replace(/\r\n/g, "\n")` immediately after all **8** `fs.readFileSync(..., "utf8")` calls in `tests/roomBackdrop.test.ts` (edit delta: `+24/-32` lines across the two affected tests):
- `src/hooks/usePlayerShortcuts.ts` (`1` site)
- `src/components/WatchRoom.tsx` (`2` sites)
- `src/components/RoomBackdropLayer.tsx` (`1` site)
- `src/components/PartyVoiceStage.tsx` (`2` sites)
- `src/components/PartyLoungeShared.tsx` (`1` site)
- `src/styles/globals.css` (`1` site)

All existing assertions and test intent remain 100% unchanged.

---

## 2. Why This Resolves the Windows CI Failure

On GitHub Actions `windows-latest`, `actions/checkout@v4` defaults to `core.autocrlf=true`, checking source files out with CRLF (`\r\n`). Normalizing `\r\n` → `\n` immediately on read ensures multi-line `.includes("...\n...")` assertions evaluate identically on both LF and CRLF checkouts without changing `.gitattributes`, `.gitconfig`, or CI workflow settings.

---

## 3. Validation Results

| Check | Command | Exit Code | Result |
| --- | --- | ---: | --- |
| Targeted suite (includes both previously failing tests) | `node --test tests/roomBackdrop.test.ts` | **`0`** | **`11/11` passed, `0` failed** (`249.4ms`) |
| Deterministic CRLF proof | Node script converting `usePlayerShortcuts.ts` & `WatchRoom.tsx` to CRLF | **`0`** | **`CRLF_PROOF=PASS` (`3/3` raw-CRLF fail, `3/3` normalized-CRLF pass)** |
| Full Node test suite | `npm test` | **`0`** | **PASS** (`src/lib/*.test.mjs` `75/75`, `tests/*.test.ts` passed) |
| Diff hygiene | `git -c core.whitespace=cr-at-eol diff --check -- tests/roomBackdrop.test.ts` | **`0`** | **PASS** |

---

## 4. Git State & Restrictions Check

- **Branch / `HEAD`:** `ai-bridge/setup` @ `68277e68268075c76ae86e61aaf16944d0c8593d` (unchanged).
- **Index:** `STAGED=0` (nothing staged).
- **Unstaged:** `29` (same count as before; note `tests/roomBackdrop.test.ts` already had pre-existing unstaged changes, so its total `git diff --stat` vs `HEAD` is `35 insertions, 28 deletions` including our `+24/-32` normalization edit — all prior edits preserved).
- **Untracked:** `109` prior + this report (`110`).
- **No app code, Rust files, `.gitattributes`, `.gitconfig`, or CI workflow files modified. No commit, push, or workflow dispatch performed.**

---

## 5. Final Verdict

**`PASS`** *(ready for clean isolated staging/commit of the CRLF normalization hunk when approved, followed by re-dispatching `windows-ci.yml`).*
