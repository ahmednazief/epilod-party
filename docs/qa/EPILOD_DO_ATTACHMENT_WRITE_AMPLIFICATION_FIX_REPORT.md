# Epilod Party — DO Attachment Write Amplification Fix Report (Phase 3)

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa` (unchanged; nothing staged or committed)
**Verdict:** **`PASS`** — RTT-driven `ws.serializeAttachment()` calls in both `ping` and `status` are now gated by a `15,000ms` per-socket cooldown against the persisted `att.rttMs` value, guaranteeing eventual persistence of the latest cumulative delta while preserving unrelated writes immediately.

---

## 1. Root Cause
- Both `case "ping"` (`server/epilod-sync/src/room.js`) and `case "status"` called `this.saveAttachment(ws, att)` (`ws.serializeAttachment(att)`) whenever `attRttPrev === null || rttDue/rttChanged || Math.abs(attRttPrev - nextRtt) >= 20`, bypassing the existing `15_000ms` cooldown (`metrics.lastRttBroadcastAt`).
- On a jittery connection swinging `>= 20ms`, that allowed up to `1.6` attachment serializations/sec per peer (`ping` `6/10s` + `status` `4/4s`) or `~25.6/sec` across a 16-peer room.
- Additionally, naively gating persistence solely on `rttDue`/`rttChanged` would have risked **losing** a cumulative delta (e.g. persisted `40ms` → during cooldown `100ms` → after cooldown `105ms`, where `|100 - 105| = 5 < 20` against volatile `metrics.rttMs` even though `|40 - 105| = 65 >= 20` against persisted `att.rttMs`).

---

## 2. Previous vs. New Persistence Decision Logic

### Previous
```js
if (attRttPrev === null || rttDue || Math.abs(attRttPrev - nextRtt) >= 20) {
  att.rttMs = nextRtt;
  this.saveAttachment(ws, att);
}
```

### New (`shouldPersistRttAttachment` in `server/epilod-sync/src/room.js`)
```js
const RTT_PERSIST_DELTA_MS = 20;
const RTT_PERSIST_COOLDOWN_MS = 15_000;

export function shouldPersistRttAttachment({
  persistedRttMs,
  nextRttMs,
  lastPersistedAtMs = 0,
  nowMs,
  forcePersist = false,
}) {
  if (typeof nextRttMs !== "number" || !Number.isFinite(nextRttMs) || nextRttMs < 0) {
    return false;
  }
  if (forcePersist || typeof persistedRttMs !== "number" || !Number.isFinite(persistedRttMs)) {
    return true;
  }
  if (Math.abs(persistedRttMs - nextRttMs) < RTT_PERSIST_DELTA_MS) {
    return false;
  }
  return nowMs - (lastPersistedAtMs || 0) >= RTT_PERSIST_COOLDOWN_MS;
}
```
- **Why eventual persistence is guaranteed:** Because `shouldPersistRttAttachment` compares `nextRttMs` against **`persistedRttMs` (`att.rttMs`)** rather than volatile `metrics.rttMs`, any cumulative drift `>= 20ms` persists on the very first `ping` or `status` after `15,000ms` expires — even if the final individual step was `< 20ms`.
- **Unrelated attachment writes untouched:** In `case "status"`, `prevBuf !== nextBuf` still calls `saveAttachment(ws, att)` immediately without cooldown, and piggybacks the latest `nextRtt` onto that write for free (updating `metrics.lastRttPersistAt`).
- **Broadcast coherence:** When `rttDue` (`ping`) or `rttChanged` (`status`) fires, `forcePersist: true` keeps persisted `att.rttMs` aligned with the broadcast.
- **Worst-case serialization rate under repeated RTT jitter:** drops from `1.6/s/peer` (`96/min/peer`) to **`<= 0.067/s/peer` (`4/min/peer`)** — a **~24× reduction** for RTT-only writes.
- **Real-time behavior unchanged:** `metrics.rttMs`, `pong` responses, and broadcast cooldown remain identical.

---

## 3. Validation Results

| Check / Suite | Command | Result |
| --- | --- | --- |
| Full Worker Vitest suite | `npm --prefix server/epilod-sync test` | **PASS** (`9/9` files, **115/115 tests**, `12.91s`, `RC=0`) |
| `room.test.js` (incl. hibernation & new cooldown test) | included above | **PASS** (**48/48 tests**) |
| New regression test | `throttles RTT attachment serialization to 15s cooldown while persisting latest cumulative delta` | **PASS** (covers initial persist, `<20ms` no-op, repeated `>=20ms` inside cooldown, cumulative delta after cooldown where final step `<20ms`, invalid RTT rejection, live `RoomDO` `ping`/`status` cooldown, immediate `buffering` write piggyback, and post-cooldown `190ms` persist) |
| Existing hibernation test | `persists rttMs on socket attachment across DO hibernation (ephemeralMetrics reset)` | **PASS** (no regression) |
| Whitespace check | `git -c core.whitespace=cr-at-eol diff --check -- server/epilod-sync/src/room.js server/epilod-sync/test/room.test.js` | **PASS** (`RC=0`) |

All other `saveAttachment()` call sites in `room.js` remain untouched.

---

## 4. Final Git State & Preserved Changes
- **Branch:** `ai-bridge/setup`
- **HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa`
- **Staged:** `0`
- **Modified in Phase 3 (already in unstaged set):** `server/epilod-sync/src/room.js`, `server/epilod-sync/test/room.test.js`
- **Phase 1 preserved:** `.github/workflows/windows-ci.yml`, `scripts/windows-verify.ps1`
- **Phase 2 preserved:** `src/components/PartyLoungeShared.tsx`, `src/components/RoomPanel.tsx`, `tests/voiceTransportLabel.test.ts`
- **New report:** `docs/qa/EPILOD_DO_ATTACHMENT_WRITE_AMPLIFICATION_FIX_REPORT.md`
- No staging, commits, push, deploy, secret changes, stash, reset, or clean performed.
