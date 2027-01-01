# Epilod Party — Independent Critical Findings Verification

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa`
**Source Audit:** [EPILOD_PARTY_MASTER_PROJECT_CLOSURE_AUDIT.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/EPILOD_PARTY_MASTER_PROJECT_CLOSURE_AUDIT.md)
**Mode:** **STRICT READ-ONLY** (zero source, test, workflow, config, or secret changes; zero Git mutations)

---

## Executive Summary

| # | Finding | Verification Verdict | Confirmed Severity | Fix Complexity |
| --- | --- | --- | --- | --- |
| 1 | Broken Windows CI feature flag (`--features aec`) | **VERIFIED** | **P1** | Trivial (1 line) |
| 2 | OAuth `vaultKey` storage & return on `/oauth/exchange` | **VERIFIED** *(intentional `keyMode: "auto"` design; NOT an auth bypass)* | **P2** *(zero-knowledge / threat-model risk)* | Low–Med (design decision) |
| 3 | Durable Object attachment write amplification on RTT `>=20ms` | **VERIFIED** | **P2** | Trivial (2 conditions) |
| 4 | Missing `turnRelayed` case in `voiceTransportLabel` | **VERIFIED** | **P3** | Trivial (2 switches / deduplicate) |

All 4 findings from the Master Project Closure Audit are **reproduced directly from current live source code**. No false positives were found.

---

## 1. P1 — Broken Windows CI Feature Flag

- **Verdict:** **`VERIFIED`**
- **Confirmed Severity:** **`P1`** (hard CI failure on every push/PR to `main` and `workflow_dispatch`)
- **Exact Source References:**
  - `.github/workflows/windows-ci.yml:52-56` (job `windows-verify`, step *"Verify release compilation of Tauri Windows app & custom installer"*):
    ```yaml
    cargo check --manifest-path src-tauri/Cargo.toml --release
    cargo check --manifest-path src-tauri/Cargo.toml --release --features aec
    cargo check --manifest-path src-installer/Cargo.toml --release
    ```
  - `src-tauri/Cargo.toml:11-17` defines **only two** features:
    ```toml
    [features]
    custom-protocol = ["tauri/custom-protocol"]
    require-signed-updates = ["epilod-core/require-signed-updates"]
    ```
- **Analysis:**
  - `aec` is genuinely invalid — Cargo cannot resolve `--features aec` and fails unconditionally with a missing-feature error.
  - Removing line 55 is completely safe; WebRTC AEC3 is already compiled unconditionally.
  - **Related workflow gaps confirmed simultaneously:**
    - `.github/workflows/windows-ci.yml:41` and `scripts/windows-verify.ps1:34` run only `node --test tests/*.test.ts`, omitting all 11 `src/lib/*.test.mjs` suites (`package.json:12` defines `npm test` to run both).
    - `.github/workflows/windows-ci.yml` never executes `npm --prefix server/epilod-sync test` (114 Vitest Worker tests across 9 files).
    - Line 54 runs `cargo check --release` without `--features custom-protocol` (optional check).
- **Recommended Minimal Fix:** Delete line 55 (`--features aec`). Optionally replace line 41 with `npm test` and add a step for `npm --prefix server/epilod-sync test`.
- **Dependencies / Regression Risk:** None for removing the invalid flag.

---

## 2. P2 — OAuth `vaultKey` Exposure / Threat-Model Risk

- **Verdict:** **`VERIFIED`** *(with important security nuance: **not** an unauthenticated/unauthorized caller bypass)*
- **Confirmed Severity:** **`P2`** (architectural / zero-knowledge threat-model risk for `keyMode: "auto"` + minor code hygiene)
- **Exact Source References:**
  - `server/epilod-sync/src/index.js:662-667`: `sanitizeOAuthVaultKey(raw)` (validates string, length `32..=128`, no whitespace; **note:** declared inline inside `fetch()` with broken indentation before line `669`).
  - `server/epilod-sync/src/index.js:813-825`: `POST /oauth/exchange` with `mode === "restore"` returns:
    ```json
    {
      "ok": true, "restored": true, "provider": "...", "subject": "...",
      "displayHint": "...", "watcherId": "...", "syncToken": "...",
      "vaultPayload": { ... }, "backupPayload": ...,
      "vaultKey": "<stored key or null>", "updatedAt": ...
    }
    ```
  - `server/epilod-sync/src/index.js:873-885`: `POST /oauth/exchange` (`link`/`switch`) stores `vaultKey: incomingVaultKey` alongside `vaultPayload`.
  - `server/epilod-sync/src/index.js:940-948`: `POST /oauth/sync` updates or preserves `existing.vaultKey`.
  - `src/lib/oauthRecovery.ts:124-130, 140-150, 440, 578, 623-624, 658-666, 717-735`: client-side `keyMode: "auto"` flow generates a random `vaultKey`, wraps it locally in DPAPI (`encryptedVaultKey`), and sends the plaintext `vaultKey` to the Worker for passwordless cross-device recovery.
- **Authorization & Caller Verification:**
  - **Unauthorized caller check:** `vaultKey` is **not** exposed publicly.
    - `/oauth/exchange` (`mode === "restore"`) performs real server-side Google/Discord OAuth PKCE token exchange (`code` + `codeVerifier` + strict loopback `redirectUri` regex at `index.js:696`) and resolves provider `subject` before reading `oauth:${provider}:${subject}` (`index.js:724-790`).
    - `/oauth/exchange` (`link`/`switch`) also requires Ed25519 watcher signature proof (`verifyOAuthEd25519`, `index.js:835-846`) and checks `getBoundPubkey()` (`index.js:848-851`).
    - `/oauth/sync` and `/oauth/unlink` enforce constant-time `syncToken` hash verification (`X-Epilod-OAuth-Token` header or body fallback, `index.js:918-985`).
- **Why It Is Still a Confirmed P2 Risk:**
  - For **`keyMode: "auto"`**, the server stores **both** the encrypted `vaultPayload` **and** its decryption key `vaultKey` inside the same `PresenceDO` record (`oauth:${provider}:${subject}`).
  - Consequently, **`keyMode: "auto"` is encrypted-in-transit / server-escrowed, NOT zero-knowledge E2EE**. A compromised Worker, DO storage backup/export, or compromised Google/Discord account alone allows decrypting the user's identity vault.
  - Conversely, `keyMode: "passphrase"` keeps the passphrase strictly client-side and passes `vaultKey: undefined`.
- **Existing Tests & Missing Security Tests:**
  - `server/epilod-sync/test/oauth.test.js:106-120` verifies preserving/updating `vaultKey` on `/oauth/sync` and rejecting unencrypted `ed25519_seed_hex`.
  - **Missing tests:**
    - Verifying `POST /oauth/exchange` does not return `vaultKey` in `link`/`switch` mode or on failed OAuth exchange.
    - Verifying `vaultKey` is never stored/returned when `keyMode === "passphrase"`.
    - Verifying `sanitizeOAuthVaultKey` rejects whitespace, short (`<32`), and oversized (`>128`) strings.
- **Recommended Minimal Fix / Decision:**
  1. Document `keyMode: "auto"` explicitly in user-facing copy as **OAuth-protected cloud recovery** (not zero-knowledge E2EE), and offer passphrase mode for users requiring zero-knowledge guarantees — **or** eliminate server-side `vaultKey` storage if zero-knowledge is a hard product requirement.
  2. Hoist `sanitizeOAuthVaultKey` to module scope with proper indentation in `server/epilod-sync/src/index.js`.
  3. Add the 3 missing unit tests in `server/epilod-sync/test/oauth.test.js`.
- **No actual secret values were inspected or included in this report.**

---

## 3. P2 — Durable Object Attachment Write Amplification

- **Verdict:** **`VERIFIED`**
- **Confirmed Severity:** **`P2`** (unnecessary serialization & DO attachment churn on jittery links; not a crash or correctness failure)
- **Exact Source References:**
  - `server/epilod-sync/src/room.js:331-335`: `saveAttachment(ws, att)` invokes `ws.serializeAttachment(att)`.
  - `server/epilod-sync/src/room.js:1134-1145` (`case "ping"`):
    ```js
    const rttDue =
      prevRtt === null ||
      (Math.abs(prevRtt - nextRtt) >= 20 && nowMs - (metrics.lastRttBroadcastAt || 0) >= 15_000);
    const attRttPrev = typeof att.rttMs === "number" ? att.rttMs : null;
    if (attRttPrev === null || rttDue || Math.abs(attRttPrev - nextRtt) >= 20) {
      att.rttMs = nextRtt;
      this.saveAttachment(ws, att);
    }
    ```
  - `server/epilod-sync/src/room.js:1472-1490` (`case "status"`): identical pattern using `rttChanged || Math.abs(attRttPrev - nextRtt) >= 20` to set `rttAttachmentDirty = true` and call `this.saveAttachment(ws, att)`.
- **Exact Write Frequency (Bounded by `RATE_LIMITS` in `room.js:31, 33`):**
  - `ping`: `max: 6` / `10_000ms` → up to **0.6 writes/sec per peer** (`36/min/peer`).
  - `status`: `max: 4` / `4_000ms` → up to **1.0 writes/sec per peer** (`60/min/peer`).
  - **Combined worst case (jittery link swinging `>=20ms`):** up to **1.6 `serializeAttachment` calls/sec per peer (`96/min/peer`)**, or **~25.6 calls/sec (`1,536/min`)** in a full 16-peer room (`MAX_ROOM_USERS = 16`, `room.js:6`).
  - **Cost / Latency Nuance:** `ws.serializeAttachment()` updates the WebSocket hibernation attachment (not a separate SQLite row `storage.put` call per ping), so direct D1/SQLite billing impact is lower than a row write, **but** it still bypasses the existing `15_000ms` cooldown and re-serializes the full attachment object unnecessarily on every transient jitter spike.
- **Recommended Minimal Fix:** Gate the `att.rttMs` write on the existing `rttDue` (`ping`) and `rttChanged` (`status`) booleans (removing `|| Math.abs(attRttPrev - nextRtt) >= 20`), keeping hibernation state aligned with the 15s broadcast cadence (max `0.067` writes/sec per peer — a **~24× reduction** in worst-case attachment writes).
- **Regression Risk:** Minimal — in-memory `metrics.rttMs` still updates on every message; worst-case hibernated `rttMs` staleness is capped at `15s` (or one `>=20ms` delta after cooldown).

---

## 4. P3 — TURN Transport Label (`turnRelayed`)

- **Verdict:** **`VERIFIED`**
- **Confirmed Severity:** **`P3`** (misleading UI diagnostic label; zero impact on voice transport/audio)
- **Exact Source References:**
  - `src/lib/voice.ts:81`: explicitly defines `"turnRelayed"` in the transport union type.
  - `src-tauri/src/p2p.rs:2758, 2796, 3049, 3106`: actively emits `"turnRelayed"` (and tested across 12+ assertions in `p2p.rs`).
  - `src/components/PartyLoungeShared.tsx:42-60`: `voiceTransportLabel()` handles `directLan`, `directIpv6`, `directWan`, `relayed`, `blocked`, `unavailable` — **no `case "turnRelayed":`**, falls through to `default:` → `"Direct P2P"` / `"P2P مباشر"`.
  - `src/components/RoomPanel.tsx:135-152`: duplicate `voiceTransportLabel()` with the exact same omission → falls through to `"Direct P2P"` / `"P2P مباشر"`.
- **Recommended Minimal Fix:** Add `case "turnRelayed":` returning `"TURN Relayed"` (EN) / `"وسيط TURN"` (AR) in `PartyLoungeShared.tsx`, and import that single shared helper into `RoomPanel.tsx` instead of maintaining two diverging copies.
- **Regression Risk:** None.

---

## 5. Recommended Implementation Order

1. **P1 — `.github/workflows/windows-ci.yml:55`:** Remove invalid `--features aec` (and optionally run `npm test` + `npm --prefix server/epilod-sync test`).
2. **P3 — `voiceTransportLabel`:** Add `case "turnRelayed":` and deduplicate `RoomPanel.tsx` → `PartyLoungeShared.tsx`.
3. **P2 — `server/epilod-sync/src/room.js`:** Gate `att.rttMs` `saveAttachment()` on `rttDue` / `rttChanged`.
4. **P2 — `server/epilod-sync/src/index.js` + `oauthRecovery.ts`:** Hoist `sanitizeOAuthVaultKey`, add missing negative/passphrase tests, and confirm/document `keyMode: "auto"` escrow vs. zero-knowledge product promise before deploying the unstaged Worker changes.

---

## 6. Read-Only & Git Safety Confirmation
- **Branch:** `ai-bridge/setup`
- **HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa`
- **Zero** source, test, workflow, config, or secret modifications performed.
- **Zero** staging, commits, push, deploy, reset, stash, rebase, or clean performed.
- All 36 existing unstaged tracked changes and all prior untracked files preserved untouched.
- Only this new report (`docs/qa/EPILOD_PARTY_CRITICAL_FINDINGS_VERIFICATION.md`) was created.
