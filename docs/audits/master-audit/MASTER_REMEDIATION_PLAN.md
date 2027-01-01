# EPILOD PARTY — MASTER COMPREHENSIVE REMEDIATION PLAN (`v0.4.3`)

**Source Baseline:** `docs/audits/master-audit/MASTER_DEFECT_REGISTER.md` (`36` Confirmed Defects: `0` P0 | `8` P1 | `11` P2 | `15` P3 | `2` P4)  
**Target State:** Zero open `P0`/`P1`/`P2` defects, complete regression coverage (including new `oauth.test.js`, `squad.test.js`, `dmCrypto` tests, and Rust unit tests), zero regressions in existing suites, and full visual re-verification of UI fixes.  
**Hard Operational Guardrails (Preserved Throughout Remediation):**
- All edits are **LOCAL CODE + LOCAL TESTS ONLY**.
- **NEVER** deploy Cloudflare Workers (`wrangler deploy`), rotate/change production secrets, publish releases, rebuild the frozen production installer, touch `%APPDATA%\EpilodParty` real user data/identities/Friend Tags, or create extra Windows accounts without explicit user approval after remediation verification.
- Every single defect fix MUST include a **reproducing test** (fails before fix, passes after fix) and a **cross-feature Regression Gate** before moving to the next Wave.

---

## 1. Key Design Decisions Requiring Your Confirmation (4 Quick Choices)

Before executing Wave 1–3, please confirm (or adjust) these 4 product/architecture decisions — each has a recommended default already selected:

| # | Defect(s) | Decision Needed | Recommended Default |
| --- | --- | --- | --- |
| **D1** | `DEF-004` (OAuth Cloud Vault Encryption) | How should the Ed25519 identity vault be encrypted before leaving Rust for `/oauth/exchange` & `/oauth/sync`? | **(Recommended)** User-chosen Recovery Passphrase (Argon2id + ChaCha20-Poly1305 inside Rust via `backup_crypto.rs`) — server never sees plaintext `ed25519_seed_hex`. *(Alternative: deterministic key derived from user recovery code shown once on link.)* |
| **D2** | `DEF-001` (DM E2EE v1 Fallback) | What should happen when sending a DM to a friend whose signed ECDH public key hasn't been received yet? | **(Recommended)** Persist signed ECDH public keys in `PresenceDO` `presence_meta` (fetched automatically on friend load/ready!) so friends *always* have each other's signed ECDH key even offline, and **remove** public-key-only v1 *encryption* completely (keep v1 *decrypt-only* for reading old pre-`v0.4.3` history). |
| **D3** | `DEF-039` (`PB-001` `aspectMode` Regression) | Should video `aspectMode` (`auto`, `16:9`, `4:3`, `fill`) be a **global saved user preference** OR **per-video transient** (reset to `"auto"` on every file)? | **(Recommended)** Keep `aspectMode` as a **global saved preference** (`ep.player.aspectMode`), remove `setAspectMode("auto")` from `playbackResetStore.ts` & `playbackReset.ts`, and re-apply the user's saved `aspectMode` on `onMpvFileLoaded`. |
| **D4** | `DEF-029` (Custom Sync Server URL) & `DEF-017` (Google OAuth UI) | (a) Keep Epilod Cloud intentionally locked (remove dead `setServerEndpoint` arg) or expose custom server input? (b) Expose Google OAuth button alongside Discord in `SettingsModal` or keep Discord-only UI & disable Google route until wanted? | **(Recommended)** (a) Keep Epilod Cloud locked by design and clean up the dead setter parameter; (b) Make `SettingsModal` dynamically show any provider enabled by `/oauth/config` (`googleEnabled` / `discordEnabled`) and fix `"Discord unlinked."` + `"0.1.5"` fallback! |

---

## 2. Mandatory Per-Wave Verification & Regression Gate (`WRG-1`..`WRG-6`)

No Wave is declared complete until all 6 gates pass with saved logs in `docs/audits/master-audit/evidence/remediation/`:
1. **`WRG-1` TypeScript & Build Check:** `npx tsc --noEmit`, `npx tsc -p installer/tsconfig.json --noEmit`, `npx vite build`.
2. **`WRG-2` Full Frontend Suites:** `node --test tests/*.test.ts` & `node --test src/lib/*.test.mjs` — `0` failures.
3. **`WRG-3` Full Cloudflare Worker Suite:** `npm --prefix server/epilod-sync test` — `0` failures (including brand-new `oauth.test.js` & `squad.test.js`).
4. **`WRG-4` Full Rust Workspace Suite:** `cargo test --workspace -- --test-threads=4` — `0` failures.
5. **`WRG-5` Defect-Specific Regression Proof:** Every fixed `DEF-xxx` has at least one dedicated test verifying the exact exploit/bug path is closed.
6. **`WRG-6` Zero Production/User-Data Side Effects:** Verify no deploy, no secret change, no `%APPDATA%\EpilodParty` mutation, and update `MASTER_DEFECT_REGISTER.md` status column (`FIXED & VERIFIED`).

---

## 3. Complete 3-Wave Defect-by-Defect Remediation Blueprint

### WAVE 1 — Critical Security & Broken Production Flows (`8` `P1` Defects + Tightly Coupled `P2` Co-Fixes)
*Execution order is carefully sequenced so coupled Worker + Rust + Frontend contracts land atomically without breaking each other.*

#### Track 1A — Watch Squads Full Repair (`DEF-003`, `DEF-008`, `DEF-021` + `DEF-011` `squad.test.js`)
| Defect | Exact Files to Modify | Engineering Fix | Required Regression Tests |
| --- | --- | --- | --- |
| **`DEF-008`** (`P1`) | `server/epilod-sync/src/index.js`, `server/epilod-sync/src/squad.js` | Handle `OPTIONS /squad` in `index.js` returning allowlisted `Access-Control-Allow-Origin` (`isAllowedWsOrigin`), `Access-Control-Allow-Methods: GET, POST, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, X-Squad-Token, Authorization`. Add matching allowlisted `ACAO` header in `squad.js` `jsonResp()`. Move squad tokens to DPAPI-backed storage (or scoped helper) instead of raw `localStorage`. | `server/epilod-sync/test/squad.test.js`: verify `OPTIONS /squad` returns `204` with `X-Squad-Token` for `https://tauri.localhost` and rejects evil origins. |
| **`DEF-003`** (`P1`) | `server/epilod-sync/src/squad.js`, `src-tauri/src/presence.rs`, `src-tauri/src/lib.rs`, `src/store/useSquadsStore.ts` | Require Ed25519 ownership proof (`watcherId`, `pubkey`, `ts`, `sig` over `epilod-squad-v1:<action>:<squadId>:<watcherId>:<ts>`, verified against `PresenceDO` or Ed25519 pubkey binding + `watcherId` match) on `create`/`join`, AND forbid `action: "join"` from overwriting an existing member's `member_token_hash` (use `INSERT` only for new members; reject hijack with `409`/`403`). | `squad.test.js`: attacker holding `inviteCode` attempts `join` with owner's `watcherId` → must return `403`, and owner's `memberToken` MUST remain valid. |
| **`DEF-021`** (`P1`) | `src/store/useSquadsStore.ts`, `src/components/ui/WatchSquadsModal.tsx`, `server/epilod-sync/src/squad.js` | (1) Persist `inviteCode` returned by `createSquad` and copy/parse a unified `squadId:inviteCode` invite code in `WatchSquadsModal`. (2) Add `leaveSquad(squadId)` in `useSquadsStore` + "Leave Squad" button in `WatchSquadsModal`. (3) In `squad.js` `leave`, reassign `owner_id` to the earliest remaining member, or delete `squad_meta` & `squad_messages` if 0 members remain. (4) Surface user-visible error toasts on `create`/`join`/`send`/`leave` failure, and replace `Math.random()` room code generation with `crypto.getRandomValues`. | `squad.test.js`: full `create → join with invite → send → leave → owner transfer → empty cleanup` lifecycle + missing/wrong `inviteCode` rejection. |

#### Track 1B — OAuth Cloud Recovery Security, CORS & Atomic Restore (`DEF-004`, `DEF-009`, `DEF-015` + coupled `DEF-005`, `DEF-006`, `DEF-016` + `oauth.test.js`)
| Defect | Exact Files to Modify | Engineering Fix | Required Regression Tests |
| --- | --- | --- | --- |
| **`DEF-009`** (`P1`) & **`DEF-005`** (`P2`) | `server/epilod-sync/src/index.js`, `src/lib/oauthRecovery.ts` | Replace global `"Access-Control-Allow-Origin": "*"` in `jsonResponse()` with allowlisted origin reflection for `/oauth/*` & `/squad` (and omit CORS on `/diag/admin/*`). Add `X-Epilod-OAuth-Token` to `OPTIONS /oauth/*` `Access-Control-Allow-Headers`. In `unlinkLinkedAccount()`, remove silent `.catch(() => undefined)` so server unlink errors are surfaced to the user (with explicit "Force local disconnect" option only on 401/404). | `server/epilod-sync/test/oauth.test.js`: verify `OPTIONS /oauth/sync` & `/oauth/unlink` allow `X-Epilod-OAuth-Token` for `https://tauri.localhost` and reject untrusted origins; verify `/diag/admin/*` sends no `ACAO`. |
| **`DEF-004`** (`P1`) & **`DEF-006`** (`P2`) | `src-tauri/src/lib.rs`, `src-tauri/src/presence.rs`, `src/lib/oauthRecovery.ts`, `server/epilod-sync/src/index.js` | (1) Replace ungated `presence_get_exportable_vault_identity` with Rust-side passphrase-encrypted export (`presence_export_encrypted_cloud_vault(passphrase)` using `backup_crypto::encrypt_envelope`) so raw `ed25519_seed_hex` **NEVER** enters WebView2 JS or leaves the device unencrypted! (2) Encrypt `backupPayload` with the same envelope before upload. (3) Require Ed25519 signature proof of `watcherId` on `/oauth/exchange` (`link`/`switch`). (4) Enforce explicit byte caps (e.g., `1 MB` max) & schema validation on `/oauth/exchange` & `/oauth/sync`, and add per-IP rate limiting + strike lockout on `/diag/admin/*`. (5) Store `syncToken` in Rust DPAPI instead of `localStorage`. | Rust `presence::tests`: prove `ed25519_seed_hex` is never serialized unencrypted; `oauth.test.js`: reject oversized payloads (`413`), reject missing Ed25519 ownership proof, verify `/diag/admin/*` rate-limits brute force (`429`). |
| **`DEF-015`** (`P1`) & **`DEF-016`** (`P2`) | `src/lib/oauthRecovery.ts`, `src-tauri/src/presence.rs`, `server/epilod-sync/src/index.js` | (1) On `mode: "restore"`: decrypt & validate BOTH `vaultPayload` and `backupPayload` completely *before* touching disk; create an automatic pre-restore snapshot (`storage_create_snapshot("pre-oauth-restore")`); disconnect active Watch Room & Voice cleanly; wipe previous account's `localStorage` keys (`ep.dmEcdh.v1`, `ep.peerEcdhPub.v1`, `ep.dmDrafts.v1`, `ep.dmOutbox.v1`, `ep.dmBookmarks.v1`, `ep.watchSquads.v1`, `ep.watchSquadTokens.v1`); commit vault & backup transactionally with rollback of previous vault on any error. (2) Replace scalar `syncTokenHash` in `PresenceDO` `oauthBinding` with a bounded per-device token map (max 8 devices) so restoring on Device B does not break Device A. | `oauth.test.js`: multi-device restore keeps Device A's `syncToken` valid; unit test simulating corrupt `backupPayload` proves previous DPAPI vault is never overwritten. |

#### Track 1C — Direct Messages E2EE Overhaul (`DEF-001`, `DEF-002` + coupled `DEF-019`)
| Defect | Exact Files to Modify | Engineering Fix | Required Regression Tests |
| --- | --- | --- | --- |
| **`DEF-001`** (`P1`), **`DEF-002`** (`P1`), **`DEF-019`** (`P2`) | `src/lib/dmCrypto.ts`, `src-tauri/src/presence.rs`, `src-tauri/src/lib.rs`, `server/epilod-sync/src/presence.js`, `src/store/useFriendsStore.ts` | (1) Move DM P-256 ECDH private key generation/storage into Rust DPAPI vault (or non-extractable key) — remove raw private JWK from `localStorage["ep.dmEcdh.v1"]`. (2) Sign the local ECDH public key with the user's Ed25519 identity key (`epilod-dm-ecdh-v2:<watcherId>:<x>:<y>`), store the signed ECDH public key bundle in `PresenceDO` `presence_meta` (delivered automatically to friends on `presence://ready` and friend add, eliminating `DEF-019` offline stall!), and verify the Ed25519 signature before trusting any peer's ECDH key (closing the silent server MITM). (3) Remove `encryptDmForPeer()`'s public-key-only v1 send fallback completely (keep `decryptDmText` read-only for legacy history messages only). (4) Clear `ecdhKeySentToPeers` on reconnect, peer online transition, and OAuth account switch. | `tests/security_audit.test.ts` + `room.test.js`: (a) sending DM without verified signed ECDH key NEVER falls back to public-key-only v1; (b) forged/unsigned ECDH key from server is rejected; (c) offline friend receives signed ECDH key automatically upon connecting; (d) `localStorage` contains no `priv` JWK. |

---

### WAVE 2 — Backend Hardening, Concurrency, Lifecycle & Test Infrastructure (`Remaining P2` Defects)

| Defect | Exact Files to Modify | Engineering Fix | Required Regression Tests |
| --- | --- | --- | --- |
| **`DEF-010`** (`P2`) & **`DEF-023`** (`P3`) | `src-tauri/src/cloud_sync/mod.rs`, `src-tauri/src/presence.rs`, `src/components/WatchRoom.tsx`, `src/lib/verifiedUsers.ts` | Sign room watcher cards (`~EP2:WT:`) with the sender's Ed25519 private key (`epilod-room-wc-v1:<room>:<username>:<watcherId>:<ts>`) and include `pubkeyHex` + `sigHex`; verify signature + `watcherId` derivation + freshness window in `cloud_sync/mod.rs` before emitting `sync://peer-watcher` to `peerWatcherIds` (`VerifiedBadge` & `useVoiceStore` per-peer volume promotion). | Rust `cloud_sync` unit test: unsigned or spoofed `watcherId` card is dropped; valid Ed25519-signed card is accepted. |
| **`DEF-020`** (`P2`) | `server/epilod-sync/src/presence.js:3863,3944` | Replace direct `this.ctx.storage.setAlarm(sentAt + ...)` in `deliverDirectMessage` and `deliverDirectMedia` with `await this.scheduleNextAlarm(sentAt)` so the earliest pending alarm (`reconcileAcceptingRequests`, 30m voice media expiry, or 14d inbox) is preserved. | `server/epilod-sync/test/reliability.test.js`: enqueue 30m voice media + 15s accepting retry, then deliver offline DM → verify DO alarm stays at `<= 15s`, not `+14d`. |
| **`DEF-022`** (`P2`) | `server/epilod-sync/src/room.js:1224-1263` | Enforce a persistent per-IP-hash (`X-Epilod-Client`) `turnCreds` rate limit in `RoomDO` SQLite `room_rate_limits` (e.g., max 12 grants/hr per IP hash) before invoking `quotaStub.consumeTurnQuota()`. | `server/epilod-sync/test/room.test.js`: reconnect 2 sockets repeatedly from the same IP hash → confirm 13th `requestTurnCredentials` is rejected with `rateLimited` without burning quota. |
| **`DEF-012`** (`P2`) | `src-tauri/src/lib.rs` (`save_chat_image_file`, `dpapi_unprotect_secret`, `read_clipboard_text`), `src-tauri/src/storage.rs` | (1) Apply `storage.rs`'s full path validator (`is_absolute`, no `ParentDir`, parent & target symlink/reparse-point check, `write_atomic`) to `save_chat_image_file`. (2) Add domain-specific entropy (`"epilod-room-pw-v1"` / `"epilod-os-key-v1"`) to `dpapi_protect_secret`/`dpapi_unprotect_secret` (with legacy fallback migration for existing blobs) so arbitrary OS DPAPI blobs cannot be decrypted. (3) Gate `read_clipboard_text` with rate limit and explicit paste context check. | Rust unit tests in `storage.rs`/`lib.rs`: symlink/`..` target rejected on `save_chat_image_file`; wrong-domain DPAPI blob rejected. |
| **`DEF-030`** (`P2`) | `src-tauri/src/lib.rs` (new `power.rs` module), `src-tauri/src/presence.rs`, `src-tauri/src/cloud_sync/mod.rs`, `src-tauri/src/voice.rs` | Register a lightweight Windows `WM_POWERBROADCAST` listener (`PBT_APMRESUMEAUTOMATIC` / `PBT_APMRESUMESUSPEND`) emitting an internal resume trigger that proactively calls `presence.reconnect()`, `sync.reconnect()`, TURN refresh, and WASAPI device re-probe. | Rust unit test for resume dispatch debounce + manual sleep/wake verification checklist. |
| **`DEF-039`** (`P2` — `PB-001` Regression) | `src/components/WatchRoom.tsx:1465-1471`, `src/lib/playbackResetStore.ts`, `src/lib/playbackReset.ts`, `tests/playback_sync_audit.test.ts` | Per Decision **D3**: remove `setAspectMode("auto")` from `resetTransientStorePlaybackDefaults` and `resetMpvPlaybackDefaults`, and re-apply the persisted `usePlayerStore.getState().aspectMode` to `mpv` on `onMpvFileLoaded`. | Update `tests/playback_sync_audit.test.ts`: switching video resets `speed`, `looping`, `audioDelay`, `subDelay` while preserving `ep.player.aspectMode`. |
| **`DEF-011`** (`P2` — Test Infrastructure) | `server/epilod-sync/test/{oauth,squad,room}.test.js`, `tests/*.test.ts` | Add `oauth.test.js`, `squad.test.js`, and missing `RoomDO`/`PresenceDO` Vitest cases (`releaseHost`, `GHOST_IDLE_TIMEOUT_MS`, `EMPTY_CLEANUP_ALARM_MS`, `dmTyping`, `dmRead`, `revokeRoomTokens`, 7-day `decline` cooldown — closing `BLK-008` & `BLK-009`). Convert top priority `SOURCE_REGEX_ONLY` tests (`friendsAndDm`, `chat`, `voice`) to real store/module runtime tests. | All new suites pass with `0` failures and zero Vitest teardown warnings. |

---

### WAVE 3 — Functional Edge Cases, Accessibility, Performance & UI Polish (`14` Remaining `P3` + `2` `P4` Defects)

| Defect | Sev | Exact Files to Modify | Engineering Fix & Regression Test |
| --- | --- | --- | --- |
| **`DEF-013`** | `P3` | `src-tauri/src/oauth.rs:28-33,138-176` | Loop `listener.accept()` until `/auth/callback` arrives (ignoring `/favicon.ico` & stray probes within 180s deadline); strictly parse authorize URL syntax before `ShellExecuteW`. Add unit test sending `/favicon.ico` before `/auth/callback`. |
| **`DEF-014`** | `P3` | `server/epilod-sync/package.json`, `package-lock.json` | Update `@cloudflare/vitest-pool-workers` & `wrangler` devDependencies so `npm audit` reports `0` high vulnerabilities while all Worker tests remain green. |
| **`DEF-017`** | `P3` | `src/components/SettingsModal.tsx:2388-2620` | Render Google/Discord OAuth controls dynamically from `/oauth/config`, show provider-accurate unlink toast (`"${providerLabel} unlinked."`), and replace stale `"0.1.5"` fallback with `import.meta.env` / package version. |
| **`DEF-024`** | `P3` | `src/store/useChatStore.ts:441` | Enforce `editedAt - m.timestampMs <= CHAT_EDIT_WINDOW_MS` for remote peer `chatEdit` events as well as self edits. Add unit test rejecting remote edit older than 5m. |
| **`DEF-025`** | `P3` | `src-tauri/src/lib.rs` (`mpv_load_stream_url`), `crates/epilod-core/src/validation.rs` | Resolve stream hostname via `tokio::net::lookup_host` and block private/loopback/CGNAT/link-local IPs (matching `dm_extras.rs`) before passing URL to `mpv`. |
| **`DEF-026`** | `P3` | `src-tauri/src/lib.rs` (`WindowEvent::Destroyed`) | Call `mpv_for_destroy.stop_and_clear()` explicitly in `WindowEvent::Destroyed` before relying on `KILL_JOB`. |
| **`DEF-027`** | `P3` | `src-tauri/src/storage.rs:114-146` | Return `Err("Domain JSON corrupted in both primary and backup".into())` (instead of falling through to raw corrupt text) when neither primary nor `.json.bak` parses as JSON. Add Rust unit test. |
| **`DEF-028`** | `P3` | `src-tauri/src/lib.rs`, `src-tauri/src/storage.rs` | Persist validated window `width`, `height`, `x`, `y`, `maximized` (clamped to available monitor work area and `>= 1024×640`) on close/resize and restore on startup. |
| **`DEF-029`** | `P3` | `src/store/useAppStore.ts:601-604` | Clean up unused `_endpoint` parameter per Decision **D4** (or wire behind Advanced toggle if desired). |
| **`DEF-032`** | `P3` | `src/lib/soundEffects.ts:1250-1256` | Route `playReactionSoundCue` through `shouldPlaySoundCueWithPrefs(...)` so quiet/notification prefs are consistently respected. Add unit test. |
| **`DEF-034`** | `P3` | `src/components/ui/WatchSquadsModal.tsx`, `src/components/ui/QuickSwitcherModal.tsx` | Add `useModalFocusTrap`, `Escape` dismissal, `role="dialog"`, `aria-modal="true"`, and `aria-label="Close Watch Squads"` on the close button; dismiss triggering hover tooltip on open. |
| **`DEF-036`** | `P3` | `src/components/HomeScreen.tsx` | Prevent top-banner `Viewer` / `Friends` overlap below `1024px` (responsive wrap/compact pill) and re-capture `800×600` screenshot to verify visually. |
| **`DEF-037`** | `P3` | `src/components/ui/WatchSquadsModal.tsx:34` | Replace broad `const app = useAppStore();` with granular selectors (`username`, `avatarId`, `enterRoom`). |
| **`DEF-038`** | `P3` | `qa-kit/Run-EpilodQa.ps1`, `qa-kit/README.md` | Parameterize version/hash check cleanly for `v0.4.3` (without rebuilding the frozen installer). |
| **`DEF-033`** | `P4` | `src/components/SettingsModal.tsx:1231-1240` | Remove extra `pr-3` around `ComfortSwitchRow` so `"Seekbar thumbnail previews"` switch aligns flush with switches above it; re-verify via screenshot. |
| **`DEF-035`** | `P4` | `src/components/HomeScreen.tsx:3327` | Set `maxLength={24}` (matching `MAX_DISPLAY_NAME_LENGTH`) and `dir="auto"` on the Display Name `<input>`. |

---

## 4. Separate Owner-Only Production Checklist (Executed ONLY After All 3 Waves Pass & With Your Explicit Approval)

1. **Rotate Cloudflare TURN credentials (`H14` from `docs/qa/SECURITY_AUDIT_REPORT.md`):** Generate new TURN key/token in Cloudflare Dashboard and run `wrangler secret put`.
2. **Deploy Hardened Worker (`server/epilod-sync`):** Only AFTER Wave 1 + Wave 2 pass `npm test`, deploy updated Worker (`wrangler deploy`) so `SquadDO`, `/oauth/*` CORS, `PresenceDO` alarm fix, and `RoomDO` SQLite TURN rate limiting go live together.
3. **Commit & Build Release:** Commit verified fixes, build with `--features require-signed-updates` and `EPILOD_UPDATE_PUBKEY`, and execute live 2-PC / staging TURN / clean-VM SFX acceptance tests (`BLK-001`..`BLK-005`).

---

## 5. Ready-to-Use `/goal` Commands (Run One Wave at a Time)

### Wave 1 `/goal` Prompt (All `8` `P1` Defects + Coupled `P2` Co-Fixes)
```text
/goal Execute Wave 1 of docs/audits/master-audit/MASTER_REMEDIATION_PLAN.md (Track 1A Squads: DEF-003, DEF-008, DEF-021; Track 1B OAuth: DEF-004, DEF-005, DEF-006, DEF-009, DEF-015, DEF-016; Track 1C DM E2EE: DEF-001, DEF-002, DEF-019). Apply fixes locally only — NEVER deploy Workers, change production secrets, publish releases, rebuild the frozen installer, or touch %APPDATA%\EpilodParty. Write full reproducing regression tests (including server/epilod-sync/test/squad.test.js and oauth.test.js), pass all 6 Wave Verification Gates (WRG-1..WRG-6), update MASTER_DEFECT_REGISTER.md with verified status, and stop after Wave 1 for review.
```

### Wave 2 `/goal` Prompt (Remaining `P2` Hardening & `PB-001` Regression)
```text
/goal Execute Wave 2 of docs/audits/master-audit/MASTER_REMEDIATION_PLAN.md (DEF-010, DEF-023, DEF-020, DEF-022, DEF-012, DEF-030, DEF-039, and DEF-011 missing Worker/runtime tests). Apply fixes locally only — zero production deploys, secret changes, or real user data mutations. Write reproducing regression tests for every defect, pass WRG-1..WRG-6 (tsc, vite build, all Node tests, Worker Vitest, full cargo test --workspace), update MASTER_DEFECT_REGISTER.md, and stop after Wave 2 for review.
```

### Wave 3 `/goal` Prompt (`P3` & `P4` Polish + Visual Re-Verification)
```text
/goal Execute Wave 3 of docs/audits/master-audit/MASTER_REMEDIATION_PLAN.md (DEF-013, DEF-014, DEF-017, DEF-024, DEF-025, DEF-026, DEF-027, DEF-028, DEF-029, DEF-032, DEF-033, DEF-034, DEF-035, DEF-036, DEF-037, DEF-038). Apply fixes locally only — zero production deploys or frozen installer rebuilds. Write unit tests for logic fixes, capture updated local Vite screenshots verifying DEF-033, DEF-034, DEF-035, and DEF-036 visually, pass WRG-1..WRG-6 across all suites, update MASTER_DEFECT_REGISTER.md, and present the Final Remediation Acceptance Summary.
```
