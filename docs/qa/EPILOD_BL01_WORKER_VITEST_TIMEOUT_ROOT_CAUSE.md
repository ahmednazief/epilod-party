# BL-01 — Worker Vitest CI Timeout Root Cause & Minimal Fix (`Run 53050344683`)

**Date:** 2027-01-01  
**Repository:** `ahmednazief/epilod-party`  
**Branch:** `ai-bridge/setup`  
**HEAD:** `de1340cb19891fb524446ccb0411c7c6771aabfa`  
**Failed CI Run:** `53050344683` — https://github.com/ahmednazief/epilod-party/actions/runs/53050344683  
**Step:** Step 8 `Run Cloudflare Worker Vitest tests` (`npm --prefix server/epilod-sync test`)  
**Status:** **`ROOT CAUSE IDENTIFIED — MINIMAL FIX APPLIED LOCALLY (NOT YET VERIFIED ON REMOTE CI)`**

---

## 1. Complete Failure Classification (`32` Failed / `86` Passed / `118` Total)

**Zero assertion failures. Zero hook timeouts.** Every single failure in Run `53050344683` was a timeout:

| Timeout Category | Count | Share |
| --- | ---: | ---: |
| Vitest default `testTimeout` (`Error: Test timed out in 5000ms.`) | **`28`** | `87.5%` |
| Explicit helper wait (`Error: Timed out waiting for presence ready`, `timeoutMs = 2000`) | **`3`** | `9.4%` |
| Explicit helper wait (`Error: Timed out waiting for turnCredentials message`, `timeoutMs = 2000`) | **`1`** | `3.1%` |
| Assertion failures / hook timeouts / other errors | **`0`** | `0%` |

### Per-File CI Timing (`Duration: 134.88s`, summed test CPU `330.06s`)

| File | Result | CI Duration |
| --- | --- | ---: |
| `test/room.test.js` | **14 failed** / 34 passed (48 total) | `129,798 ms` |
| `test/security.test.js` | **9 failed** / 3 passed (12 total) | `85,820 ms` |
| `test/reliability.test.js` | **6 failed** / 16 passed (22 total) | `68,561 ms` |
| `test/admin.test.js` | **3 failed** / 10 passed (13 total) | `31,940 ms` |
| `test/beta_observability.test.js` | 3 passed | `4,463 ms` |
| `test/oauth.test.js` | 9 passed | `3,364 ms` |
| `test/security_audit.test.js` | 2 passed | `2,865 ms` |
| `test/diag.test.js` | 7 passed | `1,965 ms` |
| `test/squad.test.js` | 2 passed | `1,282 ms` |

### Complete Inventory of All 32 Failed Tests

| # | File | Test Name | Exact Error / Location |
| ---: | --- | --- | --- |
| 1 | `test/admin.test.js` | renders Epilod preset and Studio custom avatars server-side... | `Test timed out in 5000ms.` (`:765`) |
| 2 | `test/admin.test.js` | supports per-watcher verification badges, bans/suspensions... | `Test timed out in 5000ms.` (`:997`) |
| 3 | `test/admin.test.js` | enforces edge IP bans on /presence and /ws and supports global broadcast lifecycle | `Test timed out in 5000ms.` (`:1155`) |
| 4 | `test/reliability.test.js` | relays online media with zero SQLite writes, caps offline media at 3 FIFO... | `Timed out waiting for presence ready` (`:61`) |
| 5 | `test/reliability.test.js` | enforces SquadDO 6-member & 40-msg ring-buffer caps | `Test timed out in 5000ms.` (`:906`) |
| 6 | `test/reliability.test.js` | PresenceDO preserves Friend Tag across reconnects... | `Test timed out in 5000ms.` (`:959`) |
| 7 | `test/reliability.test.js` | Phase 4 (4.16-4.19): enforces 180k b64 voice-note cap and 30-minute VOICE_MEDIA_TTL_MS... | `Test timed out in 5000ms.` (`:1005`) |
| 8 | `test/reliability.test.js` | Close Friends: setCloseFriend syncs mutual state... | `Test timed out in 5000ms.` (`:1156`) |
| 9 | `test/reliability.test.js` | RoomDO exposes p2pSync/coordinatorUsername, deduplicates actionId... | `Test timed out in 5000ms.` (`:1616`) |
| 10 | `test/room.test.js` | returns 409 ROOM_FULL for 17th connection (T1.8) | `Test timed out in 5000ms.` (`:376`) |
| 11 | `test/room.test.js` | tracks peer status/lag/buffering (T3.7) and hardens /peek (T4.1) | `Test timed out in 5000ms.` (`:438`) |
| 12 | `test/room.test.js` | delivers adminGranted/adminRevoked notices only to the target user | `Test timed out in 5000ms.` (`:495`) |
| 13 | `test/room.test.js` | evicts ghost socket across IP/VPN change when clientId matches... | `Test timed out in 5000ms.` (`:519`) |
| 14 | `test/room.test.js` | isolates avatar presence rate limits from p2pSignal... | `Test timed out in 5000ms.` (`:676`) |
| 15 | `test/room.test.js` | caches room name updates, replays to late joiners, and clears on reset | `Test timed out in 5000ms.` (`:719`) |
| 16 | `test/room.test.js` | returns up to 12 peersPreview entries with cached avatarIds... | `Test timed out in 5000ms.` (`:756`) |
| 17 | `test/room.test.js` | supports PresenceDO auth, capability peek, and cross-watcher invites | `Timed out waiting for presence ready` (`:897`) |
| 18 | `test/room.test.js` | supports mutual friend requests, push presence, live/offline DMs... | `Timed out waiting for presence ready` (`:1039`) |
| 19 | `test/room.test.js` | assigns Name#1234 friend handles on hello... | `Test timed out in 5000ms.` (`:1419`) |
| 20 | `test/room.test.js` | rejects self-invites, keeps rotated handle/tag consistent... | `Test timed out in 5000ms.` (`:1560`) |
| 21 | `test/room.test.js` | ROOM-04: blocks guest file:null playback reset... | `Test timed out in 5000ms.` (`:1816`) |
| 22 | `test/room.test.js` | ROOM-07: evaluates expired host grace during handleHello... | `Test timed out in 5000ms.` (`:1922`) |
| 23 | `test/room.test.js` | ROOM-09: 10-peer concurrent voiceStatus & shared-IP requestTurnCredentials... | `Timed out waiting for turnCredentials message` (`:69`) |
| 24 | `test/security.test.js` | Load benchmark (isolated Miniflare): 100 concurrent room joins... | `Test timed out in 5000ms.` (`:328`) |
| 25 | `test/security.test.js` | Phase 3: enforces roomToken room_hash scope... | `Test timed out in 5000ms.` (`:391`) |
| 26 | `test/security.test.js` | Phase 1 & 2: preserves all blocked users at MAX_BLOCKED=500... | `Test timed out in 5000ms.` (`:465`) |
| 27 | `test/security.test.js` | Phase 5 & 6: serializes concurrent rotateHandle... | `Test timed out in 5000ms.` (`:552`) |
| 28 | `test/security.test.js` | Area 2, 3, 4 & 5: recovers cross-DO partial friend acceptance... | `Test timed out in 5000ms.` (`:674`) |
| 29 | `test/security.test.js` | Area 2 & 3 (Remediation): automatic alarm() saga recovery... | `Test timed out in 5000ms.` (`:828`) |
| 30 | `test/security.test.js` | distributes verified Ed25519 pubkey for w_<24hex> friends... | `Test timed out in 5000ms.` (`:999`) |
| 31 | `test/security.test.js` | handles 24-codepoint emoji/Arabic handles... | `Test timed out in 5000ms.` (`:1079`) |
| 32 | `test/security.test.js` | enforces identical 24-codepoint effective username... | `Test timed out in 5000ms.` (`:1204`) |

---

## 2. Root Cause Decision Analysis

| Option | Verdict | Evidence |
| --- | --- | --- |
| A. Increase `testTimeout` (`5s → 30s`) | **YES (required)** | 28/32 failures were `Error: Test timed out in 5000ms.` |
| B. Increase `hookTimeout` | **NO (not needed)** | 0/32 failures were hook timeouts. |
| C. Increase explicit `nextMsg()` helper default (`2s → 10s`) | **YES (required)** | 4/32 failures were explicit `timeoutMs = 2000` helper waits in `reliability.test.js` and `room.test.js`. |
| D. Disable parallel file execution (`fileParallelism: false`) | **YES (justified)** | All 5 small files passed; all 4 multi-DO/WS files contended heavily across 9 concurrent Miniflare/`workerd` pools on `windows-latest` (`330.06s` summed test time / `134.88s` wall-clock). |
| E. Production race / logic defect | **NO** | Zero assertion failures; same code passes `118/118` clean-HEAD and `119/119` working-tree locally. |

- **Environment comparison:**
  - Local: Node `v25.8.0`, Vitest `4.1.12`.
  - CI: Node `22`, Vitest `4.1.12` (`windows-latest`).
  - Both execute the exact same command: `npm --prefix server/epilod-sync test` (`vitest run`).

---

## 3. Minimal Fix Applied (3 Clean Files Only)

1. **`server/epilod-sync/vitest.config.js`** (`+4/-0`): added `test: { testTimeout: 30_000, fileParallelism: false }`.
2. **`server/epilod-sync/test/reliability.test.js`** (`+2/-2`): raised `nextMsg` default `timeoutMs = 2000` → `10_000` (2 helper definitions).
3. **`server/epilod-sync/test/room.test.js`** (`+5/-5`): raised `nextMsg` default `timeoutMs = 2000` → `10_000` (5 helper definitions).

- Zero production Worker code changes.
- Zero test assertions weakened or disabled.
- Zero `hookTimeout` change (not indicated by evidence).
- Zero pre-existing dirty files touched (`admin.test.js`, `adminUi.js`, `presence.js`, `watcherModeration.js`, and Group B in `tests/roomBackdrop.test.ts` all preserved untouched).

---

## 4. Local Validation Results (Exact CI Command)

Command: `npm --prefix server/epilod-sync test`

| Run | Exit Code | Test Files | Tests | Wall Duration | Test Duration |
| --- | ---: | --- | --- | ---: | ---: |
| **Run 1** | **`0`** | `9/9` passed | **`119/119` passed** | `29.12s` | `22.48s` |
| **Run 2** | **`0`** | `9/9` passed | **`119/119` passed** | `29.06s` | `22.40s` |

- `git -c core.whitespace=cr-at-eol diff --check -- server/epilod-sync/vitest.config.js server/epilod-sync/test/reliability.test.js server/epilod-sync/test/room.test.js` → **`EXIT=0`**.
- Note: **Windows CI is NOT yet claimed fixed** until a new commit containing these 3 files is pushed and verified green in GitHub Actions.

---

## 5. Remaining Uncertainty

- Whether `fileParallelism: false` + `testTimeout: 30_000` + `nextMsg = 10_000` keeps the slowest single test in `room.test.js`/`security.test.js` comfortably under 30s on GitHub Actions `windows-latest` (expected yes, since removing 9-way Miniflare contention drastically reduces tail latency; confirm on the next CI run).
