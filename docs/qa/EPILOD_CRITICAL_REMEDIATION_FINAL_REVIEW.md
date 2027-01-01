# Epilod Party — Independent Final Review of Critical Findings Remediation (Phases 1–5)

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa`
**Mode:** **STRICT READ-ONLY** (zero source, test, workflow, config, or existing report edits; zero Git mutations; zero secrets printed)

---

## Executive Verdict

> **Verdict: `PASS WITH LIMITATIONS — SAFE TO CHECKPOINT`**

All 4 verified findings across Phases 1, 2, 3, and 5 are accurately remediated in live source code with **zero P0 or P1 regressions**, clean `git diff --check` (`RC=0`), passing `npx tsc --noEmit` (`RC=0`), passing `npm test` (`365/365`), and passing Worker Vitest (`118/118`). Minor, non-blocking test/UX limitations are noted honestly below.

---

## 1. Git & Scope Audit (Remediation Files vs. Unrelated Changes)

- **Branch:** `ai-bridge/setup`
- **HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa`
- **Staged:** `0`
- **Unstaged tracked:** `39`
- **Untracked:** `86` prior + this report (`87` total)

### Exact Remediation Files
| Phase | File | Note on Scope Separation |
| --- | --- | --- |
| **Phase 1 (CI)** | `.github/workflows/windows-ci.yml` | Remediation-only (`+6 / -2`) |
| **Phase 1 (CI)** | `scripts/windows-verify.ps1` | Remediation-only (`+2 / -2`) |
| **Phase 2 (TURN Label)** | `src/components/PartyLoungeShared.tsx` | **Mixed:** contains pre-existing unstaged UI edits + `+2` `case "turnRelayed":` |
| **Phase 2 (TURN Label)** | `src/components/RoomPanel.tsx` | Remediation-only (`+2 / -21`) |
| **Phase 2 (TURN Label)** | `tests/voiceTransportLabel.test.ts` | Remediation-only (new untracked test) |
| **Phase 3 (DO RTT)** | `server/epilod-sync/src/room.js` | **Mixed:** contains pre-existing unstaged `att.rttMs` addition + Phase 3 cooldown helper (`shouldPersistRttAttachment`) |
| **Phase 3 (DO RTT)** | `server/epilod-sync/test/room.test.js` | **Mixed:** contains pre-existing hibernation test + Phase 3 cooldown regression test |
| **Phase 5 (OAuth)** | `src/components/SettingsModal.tsx` | **Mixed:** contains pre-existing unstaged UI edits + `+7` EN/AR disclosure |
| **Phase 5 (OAuth)** | `server/epilod-sync/src/index.js` | **Mixed:** contains pre-existing unstaged `vaultKey` wiring + Phase 5 hoist/export of `sanitizeOAuthVaultKey` |
| **Phase 5 (OAuth)** | `server/epilod-sync/test/oauth.test.js` | **Mixed:** contains pre-existing `vaultKey` test + Phase 5 security regression tests |

*All remaining `29` unstaged tracked files (unrelated frontend, backend, and test changes) are completely untouched by Phases 1–5.*

---

## 2. Phase-by-Phase Independent Verification

### Phase 1 — Windows CI (`PASS`)
- **Verified:**
  - `.github/workflows/windows-ci.yml:55`: invalid `--features aec` removed; remaining `cargo check --manifest-path src-tauri/Cargo.toml --release` and `src-installer/Cargo.toml --release` match actual Cargo manifests (`src-tauri/Cargo.toml:11-17`).
  - `.github/workflows/windows-ci.yml:41` and `scripts/windows-verify.ps1:34`: both now run `npm test` (`package.json:12` executes `node --test tests/*.test.ts && node --test src/lib/*.test.mjs`, running both groups with `&&` so neither can silently pass while skipping the other).
  - Worker CI step (`npm --prefix server/epilod-sync ci` + `npm --prefix server/epilod-sync test`) matches `server/epilod-sync/package.json:9` and committed `server/epilod-sync/package-lock.json`.
  - PowerShell script checks `$LASTEXITCODE -ne 0` immediately after `npm test`.
- **Remaining limitation (minor):** `npm --prefix server/epilod-sync ci` was not executed locally (to avoid mutating existing `node_modules`). CI line 54 omits `--features custom-protocol` / `require-signed-updates` (optional future hardening).

### Phase 2 — TURN Relay Label (`PASS`)
- **Verified:**
  - `src/components/PartyLoungeShared.tsx:51-53`: exports single `voiceTransportLabel()` with `case "turnRelayed": return isAr ? "ترحيل عبر TURN" : "TURN Relay";`. All other transport labels (`directLan`, `directIpv6`, `directWan`, `relayed`, `blocked`, `unavailable`, `default`) preserved verbatim.
  - `src/components/RoomPanel.tsx`: imports `voiceTransportLabel` alongside existing `useDebouncedUnavailablePeers` from `./PartyLoungeShared`; duplicate local definition and unused `getLocale` import removed. Zero circular imports (`PartyLoungeShared.tsx` does not import `RoomPanel`).
  - `ChatVoiceStrip.tsx:39` also imports the same shared helper.
  - `tests/voiceTransportLabel.test.ts` (3/3 passing) transforms and executes the **actual** exported `voiceTransportLabel` function from `PartyLoungeShared.tsx` in both `en` and `ar` (not just regex text matching).
- **Remaining risks:** None.

### Phase 3 — Durable Object Attachment Write Amplification (`PASS`)
- **Verified:**
  - `server/epilod-sync/src/room.js`: `shouldPersistRttAttachment` enforces `RTT_PERSIST_DELTA_MS = 20` and `RTT_PERSIST_COOLDOWN_MS = 15_000` in both `case "ping"` and `case "status"`.
  - Compares against **persisted `att.rttMs`** rather than volatile `metrics.rttMs`, so cumulative drift `>= 20ms` across a cooldown is guaranteed to persist on the first message after expiry even when the final step is `< 20ms`.
  - Unrelated writes (`prevBuf !== nextBuf` in `status`) still invoke `saveAttachment()` immediately and piggyback the latest `nextRtt` for free.
  - All other `saveAttachment()` call sites in `room.js` remain untouched.
  - `server/epilod-sync/test/room.test.js` (`48/48` passing) verifies both the pure helper edge cases and live `RoomDO` behavior (`ping`, `status`, cooldown suppression, buffering piggyback, post-cooldown persist, and hibernation recovery).
- **Remaining risks (negligible):** Uses wall-clock `Date.now()` (minor NTP jitter tolerance is fine for a 15s cooldown); `ping` and `status` share `metrics.lastRttPersistAt` intentionally inside single-threaded DO execution (no concurrent race).

### Phase 5 — OAuth Recovery Security Hardening (`PASS WITH LIMITATIONS`)
- **Verified:**
  - `src/components/SettingsModal.tsx:2791-2797`: concise, unboxed EN/AR disclosure visible both **before** linking and while linked, accurately explaining server escrow of `vaultPayload` + `vaultKey` in automatic mode (not zero-knowledge) vs. client-only passphrase recovery, without overstating risk to unauthorized users.
  - `server/epilod-sync/src/index.js`: `sanitizeOAuthVaultKey` hoisted and exported cleanly at module scope with identical validation (`string`, trimmed length `32..=128`, no whitespace). Zero changes to PKCE, Ed25519 binding, `syncToken` constant-time checks, or response shapes.
  - `src/lib/oauthRecovery.ts:578, 666, 720, 735`: `keyMode: "passphrase"` never sends `vaultKey` to the server.
  - `server/epilod-sync/test/oauth.test.js` (`8/8` passing) directly proves: strict `sanitizeOAuthVaultKey` validation; missing-PKCE `/oauth/exchange` returns `400` without `vaultKey`; cross-account `/oauth/sync` & `/oauth/unlink` return `403`; missing/wrong token returns `401`/`403`; valid `/oauth/unlink` deletes `oauthBinding` and invalidates old `syncToken` (`403`); `keyMode: "passphrase"` sync leaves `vaultKey === null`.
- **Remaining limitations (honest assessment):**
  1. **No mocked external Google/Discord `fetch` round-trip test:** `oauth.test.js` proves missing-PKCE rejection on `/oauth/exchange` and cross-account isolation on `/oauth/sync` + `/oauth/unlink`, but does not execute a full mocked `mode === "restore"` PKCE exchange returning `vaultKey` to an authorized user vs. another OAuth subject.
  2. **No `DiscordLinkPromptToast` disclosure repeat:** the one-click toast links to Settings; the full escrow disclosure lives in `SettingsModal.tsx` (acceptable, or add a short line if desired later).
  3. **No automatic TTL / per-device token revocation / monotonic backup version** (previously documented non-blocking Phase 4 limitations).

---

## 3. Regression Validation Results (Executed Independently)

| Command | Result | Exact Counts |
| --- | --- | --- |
| `npm test` | **PASS** (`RC=0`) | `tests/*.test.ts`: **290/290** (`8.21s`); `src/lib/*.test.mjs`: **75/75** (`0.81s`); total **365/365** |
| `npm --prefix server/epilod-sync test` | **PASS** (`RC=0`) | **9/9 files, 118/118 tests** (`13.05s`; `room.test.js` **48/48**, `oauth.test.js` **8/8**) |
| `npx tsc --noEmit` | **PASS** (`RC=0`, `11s`) | 0 errors |
| `git -c core.whitespace=cr-at-eol diff --check -- <9 remediation files>` | **PASS** (`RC=0`) | Clean |

*(Not re-run in this read-only review: Rust `cargo check --release` — already verified `TAURI_RC=0 INSTALLER_RC=0` in Phase 1 with zero Rust edits since; `npm --prefix server/epilod-sync ci` — skipped locally.)*

---

## 4. Checkpointing Guidance
- **Safe to checkpoint** the remediation-only files (`.github/workflows/windows-ci.yml`, `scripts/windows-verify.ps1`, `src/components/RoomPanel.tsx`, `tests/voiceTransportLabel.test.ts`).
- The 6 mixed files (`PartyLoungeShared.tsx`, `room.js`, `room.test.js`, `SettingsModal.tsx`, `index.js`, `oauth.test.js`) contain pre-existing unstaged changes alongside remediation hunks — review hunk-by-hunk before committing if separating remediation from prior work.
- **No staging, commits, push, deploy, secret changes, stash, reset, or clean performed.**
