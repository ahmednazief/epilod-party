# Epilod Party — TURN Relay Transport Label Fix Report (Phase 2)

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa` (unchanged; nothing staged or committed)
**Verdict:** **`PASS`** — single shared `voiceTransportLabel()` now explicitly handles `"turnRelayed"` in English and Arabic with zero duplicate implementations.

---

## 1. Root Cause
- `src/lib/voice.ts:81` and `src-tauri/src/p2p.rs:3049` actively emit `"turnRelayed"` for TURN-relayed voice peers.
- Both `src/components/PartyLoungeShared.tsx:42-60` (exported, already used by `ChatVoiceStrip.tsx:39`) and a duplicate local copy in `src/components/RoomPanel.tsx:135-152` lacked `case "turnRelayed":`, causing both to fall through to `default:` and display `"Direct P2P"` / `"P2P مباشر"`.

---

## 2. Exact Changes Made
1. **`src/components/PartyLoungeShared.tsx` (`+2 / -0`):**
   - Added explicit case inside the exported `voiceTransportLabel()` switch:
     ```ts
     case "turnRelayed":
       return isAr ? "ترحيل عبر TURN" : "TURN Relay";
     ```
   - Preserved all existing transport labels and fallback behavior verbatim (`directLan`, `directIpv6`, `directWan`, `relayed`, `blocked`, `unavailable`, `default`).
2. **`src/components/RoomPanel.tsx` (`+2 / -21`):**
   - Imported `voiceTransportLabel` alongside the existing `useDebouncedUnavailablePeers` import from `./PartyLoungeShared` (zero circular imports — `PartyLoungeShared.tsx` does not import `RoomPanel`).
   - Removed the duplicate local `voiceTransportLabel()` definition and the resulting unused `getLocale` import (`TS6133` caught by `npx tsc --noEmit`).
3. **`tests/voiceTransportLabel.test.ts` (new, 3 tests):**
   - Tests the exact production `voiceTransportLabel` function extracted from `PartyLoungeShared.tsx` in both `en` and `ar` for `"turnRelayed"`, `"directWan"`, `"directLan"`, `"directIpv6"`, `"relayed"`, `"blocked"`, `"unavailable"`, unknown strings, and `undefined`.
   - Asserts both `RoomPanel.tsx` and `ChatVoiceStrip.tsx` import `voiceTransportLabel` from `./PartyLoungeShared` and that `RoomPanel.tsx` defines no duplicate local copy.

No voice transport logic, signaling, TURN configuration, or Rust code was modified. Phase 1 files (`.github/workflows/windows-ci.yml`, `scripts/windows-verify.ps1`) remain untouched from Phase 1.

---

## 3. Validation Results

| Check / Suite | Command | Result |
| --- | --- | --- |
| Focused label tests | `node --test tests/voiceTransportLabel.test.ts` | **PASS** (**3/3**, `124.7ms`, `RC=0`) |
| Voice connectivity tests | `node --test src/lib/voiceConnectivity.test.mjs` | **PASS** (**7/7**, `83.9ms`, `RC=0`) |
| Full frontend suite | `npm test` | **PASS** (`tests/*.test.ts`: **290/290**, `src/lib/*.test.mjs`: **75/75**, total **365/365**, `RC=0`) |
| TypeScript check | `npx tsc --noEmit` | **PASS** (`RC=0`) |
| Whitespace check | `git -c core.whitespace=cr-at-eol diff --check -- src/components/PartyLoungeShared.tsx src/components/RoomPanel.tsx` | **PASS** (`RC=0`) |

---

## 4. Final Git State
- **Branch:** `ai-bridge/setup`
- **HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa`
- **Staged:** `0`
- **Phase 1 files preserved:** `.github/workflows/windows-ci.yml` (`+6/-2`), `scripts/windows-verify.ps1` (`+2/-2`)
- **Phase 2 modified tracked files:** `src/components/PartyLoungeShared.tsx` (added `+2` for `turnRelayed`), `src/components/RoomPanel.tsx` (newly modified, `+2/-21`)
- **Phase 2 new untracked files:** `tests/voiceTransportLabel.test.ts`, `docs/qa/EPILOD_TURN_RELAY_LABEL_FIX_REPORT.md`
- **Total counts:** `staged=0`, `unstaged=39`, `untracked=83`
- No staging, commits, push, deploy, stash, reset, or clean performed.
