# Epilod Party — Master Project Closure Audit (Full Application)

**Date:** 2026-12-31
**Repository Version (lockstep):** `0.6.4` (`package.json:4`, `src-tauri/tauri.conf.json:4`, `src-tauri/Cargo.toml:3`, `crates/epilod-core/Cargo.toml:3`, `crates/epilod-installer-core/Cargo.toml:3`, `src-installer/Cargo.toml:3`)
**Branch:** `ai-bridge/setup`
**HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa`
**Audit Mode:** **STRICT READ-ONLY** (no source, test, config, or existing report modified; no Git mutations)

> **Video Streaming Cross-Reference (Not Repeated):** The Video Streaming Optimization Roadmap (O1–O16) was audited separately at `HEAD 1f815a1` with verdict **`COMPLETE WITH EXTERNAL VALIDATION PENDING`** (0 uncommitted streaming diffs). See [VIDEO_STREAMING_FINAL_ROADMAP_CLOSURE_AUDIT.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/VIDEO_STREAMING_FINAL_ROADMAP_CLOSURE_AUDIT.md).

---

## 1. Executive Verdict

> **Verdict: `INCOMPLETE — RELEASE HARDENING & EXTERNAL VALIDATION PENDING`**
> **Overall Estimated Completion (non-streaming core product):** **~86%–90%** (feature-complete across core desktop/backend domains; held back from clean release closure by a **broken CI step**, **missing CI test coverage**, **36 unstaged non-streaming files pending review/test**, **unverified live multi-device / native Windows `.exe` checks**, and **explicit absence** of paid licensing/billing if planned).

Note on test-run honesty: this audit performed **read-only static inspection** of current source, configs, and existing QA reports. Previously recorded suite counts are explicitly labeled as historical QA runs rather than re-executed in this turn.

---

## 2. Master Subsystem Status Matrix (All 12 Non-Streaming Categories)

| # | Category | Status | Est. Complete | Highest Open Severity | Primary QA / Source References |
| --- | --- | --- | ---: | --- | --- |
| 1 | **Voice & TURN** | **READY WITH LIMITATIONS** | ~90% | P1 (unverified live HW/NAT) | `FINAL_VOICE_SYSTEM_ACCEPTANCE_REPORT.md`, `TURN_UDP_TO_TLS_FINAL_VERIFICATION.md`, `src-tauri/src/{voice,p2p,turn}.rs` |
| 2 | **Rooms & Playback Synchronization** | **SOLID / UNSTAGED DIFFS** | ~92% | P2 (DO write frequency in diff) | `PLAYBACK_SYNC_AUDIT_REPORT.md`, `server/epilod-sync/src/{room,watcherModeration}.js`, `src/lib/mediaPlayback.test.mjs` |
| 3 | **Friends, Identity & Presence** | **MATURE / DOC DRIFT** | ~92% | P2 (unverified live Win32 toast/OAuth) | `NOTIFICATION_SYSTEM_VERIFICATION.md`, `src/lib/{presence,oauthRecovery}.ts`, `src/store/useFriendsStore.ts` |
| 4 | **Chat & Social Features** | **SOLID / MINOR GAPS** | ~90% | P3 (`title=` tooltips, DO test gaps) | `FULL_APP_AUDIT_REPORT.md`, `src/components/{ChatVoiceStrip,PartyLoungeShared,RatingOverlay}.tsx`, `src/store/useRatingStore.ts` |
| 5 | **Membership, Licensing & Entitlements** | **UNKNOWN / ABSENT (for billing)** | 0% (billing) / 100% (cosmetic badges) | Gap if paid plans planned | `src/lib/presence.ts:66-73`, `src/components/ui/VerifiedBadge.tsx:26-51`, `src/lib/showcaseMode.ts` |
| 6 | **Cloudflare Worker & Backend Infra** | **ACTIVE DIFF / NEEDS REVIEW** | ~88% | P2 (`vaultKey` in `/oauth/exchange` diff) | `server/epilod-sync/{wrangler.jsonc,src/index.js,src/presence.js,src/adminUi.js,test/*.test.js}` |
| 7 | **Security & Privacy** | **PASS (SOURCE) / PARTIAL (OPS)** | ~88% | P1-Ops (rotate TURN creds, deploy Worker) | `SECURITY_AUDIT_REPORT.md`, `ERROR_REPORTING_SECURITY_REMEDIATION.md`, `src-tauri/tauri.conf.json:25-27` |
| 8 | **UI/UX & Accessibility** | **STRONG / MINOR INVARIANTS** | ~92% | P3 (1 mask gradient, `title=` hits) | `VISUAL_UX_AUDIT.md`, `src/components/ui/{SocialToastStack,avatar/AvatarCustomizerStudio}.tsx` |
| 9 | **mpv, FFmpeg & Media Compatibility** | **SOLID / MANUAL RUNTIME GAPS** | ~90% | P2 (live multi-PC `mpv`/Magic Sync) | `src-tauri/resources/{mpv,fonts,licenses}/`, `src-tauri/src/{stream_shaders,lib}.rs` |
| 10 | **Application Lifecycle & Local Data** | **PASS WITH LIMITATIONS** | ~90% | P1-QA (live `.exe` close/relaunch) | `PERSISTENCE_CACHE_AUDIT.md`, `src-tauri/src/{lib,storage,error_report}.rs`, `src/lib/userdataSyncCoordinator.ts` |
| 11 | **Installer, Updater & Release Pipeline** | **PASS WITH LIMITATIONS** | ~85% | P1-QA (live GUI `CoreUpdate --relaunch`) | `PARTIAL_UPDATE_*.md`, `FROZEN_V032_ARTIFACT_RECOVERABILITY.md`, `scripts/build-installer.ps1` |
| 12 | **Testing & QA Infrastructure** | **INCOMPLETE / CI DRIFT** | ~75% | **P1 (broken CI `--features aec`)** | `.github/workflows/windows-ci.yml`, `scripts/windows-verify.ps1`, `package.json:12` |

---

## 3. Detailed Subsystem Findings

### 3.1 Voice & TURN
- **Status:** **READY WITH LIMITATIONS**
- **Verified Architecture:**
  - `src-tauri/src/turn.rs`: `CHANNEL_BIND_MAX_ATTEMPTS = 3` (`:118`), `poll_pending_binds` (`:462`), `poll_udp_health` (`:648`), `allocate_turn_auto` (`:1008`, UDP immediate vs TLS +350ms), `spawn_turn_tls_io` (`:1211`, exits on `tx_in.closed()`), `drain_tls_turn_frame` (`:1268`), `verify_stun_message_integrity` (`:1776`).
  - `src-tauri/src/p2p.rs`: `rebuild_voice_routing` (`:2913`), `handle_turn_allocated_event` (`:7686, :9541`), `invalidate_turn_for_network_change` (`:7779, :7891, :9517`), `poll_udp_health(600ms, 420ms, 2)` (`:8508-8515`), `spawn_turn_allocation_task` (`:9487`, bounded 120ms `Refresh(0)` on late actor close).
  - `src-tauri/src/voice.rs`: WASAPI/CPAL capture, AEC3, denoiser, AGC2, Opus 20ms (`<= 28 kbps` on TURN), jitter buffer/mixer, watchdog, hotplug watcher.
- **Test Coverage (on disk / historical QA):** `turn.rs` (21 tests), `voice.rs` (26 tests), `p2p.rs` (85 tests, 2 long-soak ignored). Prior `TURN_UDP_TO_TLS_FINAL_VERIFICATION.md` recorded `epilod_party_lib` `230/0/3` and `epilod-core` `244+1/0`. Local UDP blackhole detection `1,638–1,708 ms`; separate live Cloudflare TLS `:443` canary `Allocate 253 ms` + `ChannelBind 57 ms`.
- **Open Findings:**
  - **P1 (Unverified Live):** No automated in-process `native_tls` handshake failover test; no live 2-device cross-NAT failover under mid-call firewall/UDP blackhole; no full-actor 3–4 peer simultaneous multi-peer TURN failover test; physical headset hotplug/sleep-resume unverified.
  - **P2:** Per-tick heap allocations remain in `run_mix_rx_thread` and `RxEchoSuppressor::process_20ms` (`VOICE_ARCHITECTURE_AND_RESILIENCE_AUDIT.md:314-323, 357`); full Tokio runtime drop can abort the detached 120ms `Refresh(0)` task; non-`438` `ChannelBind` errors retry up to 3 attempts.
  - **P3 (UI Bug — confirmed in live code):** `voiceTransportLabel()` in `src/components/PartyLoungeShared.tsx:42-60` and `src/components/RoomPanel.tsx:135-152` has no `case "turnRelayed":`, causing TURN-relayed peers to display `"Direct P2P"`.
  - **P3:** `512`-slot `rx_tx` / TURN channels (`<0.7s` @ 15×50 pkt/s); `allocate_turn_udp_dedicated` binds `0.0.0.0:0` only (IPv6-only clients fall back to TLS `:443`); shared-IP `turnCreds` rate limit (`12/hr`) can throttle >12 users behind one NAT.

### 3.2 Rooms & Playback Synchronization
- **Status:** **SOLID / ACTIVELY MODIFIED (unstaged diffs)**
- **Verified Implementation:**
  - `server/epilod-sync/src/room.js`: `MAX_ROOM_USERS = 16` (`:6`), `RATE_LIMITS` (`:25`), `RoomDO` (`:288`), SQLite `room_rate_limits` (`:417-485`), full WS action protocol (`ping`, `play/pause/seek`, `syncCheckpoint`, `setSpeed`, `resync`, `status`, `file`, `stream*`, `ready`, `setAdmin`, `releaseHost`, `setRoomLock`, `kickPeer`, `hostMutePeer`, `subDelaySync`, `voiceStatus`, `requestDiagToken`, `requestTurnCredentials`, `p2pSignal`, `chat*`, `roomVoiceNote`, `introSkipVote`, `reaction`, `typing`).
  - `server/epilod-sync/src/watcherModeration.js`: `VALID_BADGE_TIERS` (now includes `"og_beta"`), `BUILT_IN_DEFAULT_BADGES`.
  - `PLAYBACK_SYNC_AUDIT_REPORT.md` confirmed `PB-001` (P1 store playback defaults reset) and `PB-002` (P2 stale subtitle online download guard) fixed and verified.
- **Test Coverage (on disk):** `room.test.js` (47 tests), `reliability.test.js` (22 tests), `src/lib/mediaPlayback.test.mjs` (11 tests), `src-tauri/src/syncplay/mod.rs` (12 tests), `src-tauri/src/cloud_sync/mod.rs` (15 tests).
- **Open Findings:**
  - **P2 (Unstaged Diff Review):** `room.js:1137-1141, 1478-1490` persists `att.rttMs` via `saveAttachment()` on every `>=20ms` jitter swing — extra DO writes on jittery connections (bounded by ping/status rate limits).
  - **P3:** `BUILT_IN_DEFAULT_BADGES` in `watcherModeration.js:29-40` statically mirrors `src/lib/verifiedUsers.ts` (dual source of truth unless DB row overrides).
  - **Limitation:** Live multi-PC WAN playback & real video-file Skip Intro audio-match timing remain physically untested.

### 3.3 Friends, Identity & Presence
- **Status:** **MATURE / DOC DRIFT**
- **Verified Implementation:**
  - `NOTIFICATION_SYSTEM_VERIFICATION.md`: **PASS WITH LIMITATIONS** — all 3 notification defects fixed (legacy bool parsing, decoupling `friendRequests`/`friendUpdates` from `dmMuted`, awaiting `presenceSetNotificationPrefs` before `presenceConfigure` + `notif_prefs_synced` fail-closed guard).
  - `src/lib/presence.ts`: Ed25519 watcher identity (`w_<24hex>`), Crockford Base32 friend codes, `WatcherBadgeTier`, `PresenceReadyPayload` (incl. `selfDmEcdhKey`, `selfBadge`, `selfModeration`, `offlineMedia`).
  - `src/lib/oauthRecovery.ts`: Google & Discord PKCE OAuth linking, encrypted cloud vault backup/restore, DPAPI-wrapped `syncToken`/`vaultKey` (`ep.linkedAccount.v1`), pre-restore safety snapshot, rollback on failure.
  - `src/store/useFriendsStore.ts` (4,099 lines): drafts, bookmarks, offline outbox (30 items, 24h TTL), debounced read receipts, ECDH key publishing/advertising, anomalous single empty `ready.friends: []` guard.
  - `src/components/ui/DiscordLinkPromptToast.tsx` + untracked `DiscordRecoveryGuide.tsx`.
- **Open Findings:**
  - **P2 (Doc Drift):** `docs/qa/PRODUCT_FEATURE_INVENTORY.md` (Dec 8, `v0.3.3-rc.1`) still states OAuth/accounts are "UNSUPPORTED / NONEXISTENT".
  - **P2 (Unverified Runtime):** Live Win32 native toast rendering (`win_toast.rs`), 2nd Windows user profile DPAPI isolation, and live `.exe` OAuth/vault upgrade cycle remain unverified.
  - **P3:** `DiscordLinkPromptToast.tsx:112` falls back to literal `"0.6.4"` when `currentVersion` is empty (will drift on future bumps).

### 3.4 Chat & Social Features
- **Status:** **SOLID / MINOR GAPS**
- **Verified Implementation:**
  - `src/components/ChatVoiceStrip.tsx` (1,433 lines), `PartyLoungeShared.tsx` (1,553 lines), `RatingOverlay.tsx` (1,180 lines), `src/lib/ratings.ts`, `src/store/useRatingStore.ts` (continuous 1.0–10.0 palette, FNV-1a media keys with duration bucketing, live outro hint broadcasting, consensus badge).
  - Polls (`FloatingPollPill.tsx`, `PollCardSurface.tsx`, `pollArchive.ts`, `usePollStore.ts`), `SocialToastStack.tsx` (`aria-live="polite"`, `dir={dir}`), `StreamRequestToast.tsx` (coalesced, 20s auto-dismiss, 3m snooze), `PartyInviteToast.tsx`, `VerifiedBadge.tsx` + `verifiedUsers.ts`.
- **Open Findings:**
  - **P3 (Tooltip Invariant):** Native `title=` attributes remain on interactive buttons in `StreamRequestToast.tsx:170`, `DirectMessagePeekToast.tsx:364,453`, `DmMediaBubbles.tsx:146,343`, `PollCardSurface.tsx:199`, `RoomVoiceNoteBubble.tsx:155`, and `EmojiPickerTray.tsx:145` instead of `GlassHoverTip`.
  - **P3 (CSS Logical Property):** `SocialToastStack.tsx:18` uses physical `right:` instead of `inset-inline-end`.
  - **P3 (Missing Worker DO Tests):** `chatEdit`, `chatDelete`, `chatSeen`, `typing`, `PAYLOAD_TOO_LARGE`, `dmTyping`, `dmRead`, `revokeRoomTokens`, `decline` cooldown noted missing in `PRODUCT_FEATURE_INVENTORY.md`.
  - **Unverified Runtime:** Live desktop microphone recording for DM voice notes (WebView2 `MediaRecorder` / WASAPI).

### 3.5 Membership, Licensing & Entitlements
- **Status:** **ABSENT (paid licensing/billing/subscriptions)** / **PRESENT (cosmetic badges only)**
- **Evidence:** Explicit search across `src/`, `src-tauri/src/`, `server/epilod-sync/src/`, and `docs/qa/PRODUCT_FEATURE_INVENTORY.md` found **zero** licensing keys, paid plans, subscriptions, billing, trials, paywalls, or entitlement gating.
- Only cosmetic/identity badges exist (`WatcherBadgeTier = "none" | "verified" | "og_beta" | "founder" | "vip" | "early_supporter" | "staff"` in `src/lib/presence.ts:66-73`). `src/lib/showcaseMode.ts` is strictly a DEV-only (`import.meta.env.DEV`) UI preview harness.
- **Note:** If Epilod Party is intentionally free without paid tiers, mark this domain **N/A — NOT PLANNED**. If paid licensing/entitlements are planned, it is currently **0% implemented**.

### 3.6 Cloudflare Worker & Backend Infrastructure
- **Status:** **PRODUCTION-STRUCTURED / UNSTAGED DIFF NEEDS VERIFICATION**
- **Infrastructure (`server/epilod-sync/wrangler.jsonc`):**
  - Worker `epilod-sync`, `compatibility_date: "2026-01-01"`.
  - Durable Objects (SQLite-backed): `ROOMS` (`RoomDO`), `PRESENCE` (`PresenceDO`), `SQUAD` (`SquadDO`).
  - D1: `ANALYTICS_DB` (`epilod-analytics`, 7 migrations `0001`–`0007`).
  - R2: `BUG_MEDIA` (`epilod-bug-media`).
  - Rate Limits: `RL` (60/60s), `RL_WS` (120/60s).
- **Test Inventory (on disk):** **114 tests across 9 files** (`room`, `reliability`, `admin`, `security`, `diag`, `oauth`, `beta_observability`, `security_audit`, `squad`) + `k6-load.js`. *(Older QA docs cite 66–73 tests — stale.)*
- **Current Unstaged Diff (`server/epilod-sync/`, 8 files, `+429 / -44`):**
  - `src/index.js`, `src/room.js`, `src/watcherModeration.js`, `src/presence.js`, `src/adminUi.js`, plus `test/{admin,oauth,room}.test.js`.
- **Open Findings:**
  - **P2 (Security / Threat-Model Review):** Unstaged `server/epilod-sync/src/index.js:662-669` adds `sanitizeOAuthVaultKey(raw)`, stores `vaultKey`, and returns `existing.vaultKey` from `/oauth/exchange`. Confirm this aligns with the intended E2EE / zero-knowledge threat model for OAuth vault recovery before deploying.
  - **P3 (Code Hygiene):** `sanitizeOAuthVaultKey` is declared inline inside `fetch()` with broken indentation (`index.js:662-669`).
  - **P3 (Doc/Default Mismatch):** `presence.js:3970` defaults `consumeTurnQuota(monthKey, maxGrants = 10000)` whereas QA docs cite `20,000` (verify explicit cap passed by caller).
  - **Ops:** Unstaged Worker changes have not been re-run via `vitest` in this audit or deployed.

### 3.7 Security & Privacy
- **Status:** **PASS (source-level)** / **PARTIAL (deployment & ops)**
- **Verified Hardening:**
  - Strict Tauri CSP (`src-tauri/tauri.conf.json:25-27`), scoped `capabilities/{default,toast}.json`, WebView origin guard & permission handler (`src-tauri/src/lib.rs:4699-4708`).
  - `SECURITY_AUDIT_REPORT.md`: `SEC-001` (P0 ECDH P-256 DM crypto), `SEC-002` (P1 `SquadDO` auth), `SEC-003` (P1 `/oauth/sync` `syncToken`), `SEC-004` (P2 updater `FILE_SHARE_READ` lock), `SEC-005` (P2 release fail-closed pubkey), `SEC-006` (P3 `SetDefaultDllDirectories`) all fixed in source.
  - `ERROR_REPORTING_SECURITY_REMEDIATION.md`: `/diag/admin` DOM-safe rendering, mandatory signed `diagToken`, URL/key secret redaction, constant-time token compare, `X-Frame-Options: DENY`, `persist_queue_bounded()` on destroy.
  - OAuth Ed25519 proof (`epilod-oauth-v1`, 5m skew), updater Ed25519 manifest & patch verification + HTTPS GitHub host allowlist (`crates/epilod-core/src/updater.rs`).
- **Open Owner / Ops Actions:**
  - **P1-Ops (`H14`):** Confirm Cloudflare TURN credentials rotated if previously exposed in chat/logs.
  - **P1-Ops:** Confirm updated Worker (`server/epilod-sync`) deployed so `SEC-002`, `SEC-003`, `/diag/*` remediations, and security headers are live.
  - **P2 (Residual):** Authenticode code signing for release `.exe`/DLLs; client-side passphrase encryption for OAuth `vaultPayload`; live ECDH key advertisement transition off legacy DM `v1`; `cargo-audit`/`cargo-deny`/`gitleaks` in CI.
  - **P2 (Live Verify):** Live browser verification of deployed `/diag/admin`.

### 3.8 UI/UX & Accessibility
- **Status:** **STRONG / MINOR INVARIANTS**
- **Evidence:** `VISUAL_UX_AUDIT.md` (19 screens across `760×720`–`1920×1080`, P1 focus trap/restore & keyboard access fixed).
- **`AGENTS.md` Invariant Scan (`src/`):**
  - Tailwind `backdrop-blur`: **0** violations.
  - `<select>` in `.tsx`: **0** violations.
  - `alert(` in `src/`: **0** violations.
  - `document.documentElement.dir` mutations: **0** violations.
  - Raw CSS gradients in `.tsx`: **1 minor hit** — `src/components/ui/avatar/AvatarCustomizerStudio.tsx:605` (`[mask-image:linear-gradient(...)]`).
- **Open Findings:**
  - **P3:** Move `AvatarCustomizerStudio.tsx:605` mask-image gradient into `globals.css`.
  - **P3:** Replace remaining native `title=` tooltips (listed in 3.4) with `GlassHoverTip`.
  - **P3:** Deferred items from `VISUAL_UX_AUDIT.md:72` (`HomeScreen` header alignment, tinted hover-tip border, `id`/`name` on 3 form inputs).
  - **Blocked (Native Windows):** Live `mpv` HWND embedding/`FrozenVideoFrame`, Mini Mode drag-to-unmaximize, native OS dialogs, SFX ducking.

### 3.9 mpv, FFmpeg & Media Compatibility (Non-Streaming)
- **Status:** **SOLID / MANUAL RUNTIME GAPS**
- **Bundled Resources (`src-tauri/resources/`):**
  - `mpv/mpv.exe` (`121,794,560 B`), `mpv/ffmpeg.exe` (`108,471,296 B`).
  - `fonts/`: `Inter-Regular.ttf`, `Inter-Bold.ttf`, `NotoSansArabic-Regular.ttf`, `NotoSansArabic-Bold.ttf`.
  - `licenses/`: `GPL-3.0.txt`, `README.txt`, `SOURCE_OFFER.txt`.
- **Capabilities:** `stream_shaders.rs` embeds `cas_fsr.glsl` + `anime4k_lite.glsl`; Arabic punctuation fix + bundled Noto Sans Arabic; Magic Sync (`autosync.rs`); OpenSubtitles v3 (`subtitles.rs`).
- **Fixed Since Dec 8 Inventory:** `src-tauri/src/lib.rs:4672-4688` now calls `mpv_shutdown.stop_and_clear().await` in `WindowEvent::Destroyed`.
- **Open Findings:**
  - **P2 (Unverified Runtime):** Live multi-PC `mpv.exe` compatibility, `FrozenVideoFrame` transitions, live OpenSubtitles download (`#[ignore]`), and end-to-end Magic Sync audio-to-`mpv`.
  - **P3:** `src-tauri/src/mpv/process.rs` and `intro.rs` have 0 Rust unit tests.

### 3.10 Application Lifecycle & Local Data
- **Status:** **PASS WITH LIMITATIONS**
- **Verified Implementation:** Async `RingLogger` (`512 KiB`), global panic hook writing crash record, `load_pending_on_startup()` safe recovery, tray/close handling (`minimize_to_tray`, bounds clamping, floating toast cleanup), `ExitRequested` stops streaming with 800ms timeout, atomic `.tmp`+`rename` writes (`src-tauri/src/storage.rs:68-96`), `userdataSyncCoordinator.ts` single-flight shutdown flush.
- **`PERSISTENCE_CACHE_AUDIT.md`:** All 5 Phase 1 P1/P2 defects remediated (`watcherId`-keyed voice overrides, `ep.subStyle.v1`, notification pref 2-way sync, `aspectMode` restore, shutdown flush race).
- **Open Findings:**
  - **P1-QA (Unverified Live):** Live native Windows `.exe` close/relaunch cycle with real filesystem writes, `mpv`, and WASAPI remains unverified.

### 3.11 Installer, Updater & Release Pipeline
- **Status:** **PASS WITH LIMITATIONS**
- **Verified Implementation:** Two-tier signed SFX (`Epilod Party Setup.exe` full + `Epilod Party CoreUpdate.exe` patch). `scripts/build-installer.ps1` gates required binaries + 6 neural weight files (`crates/epilod-core/weights/*.epcw`), requires `EPILOD_UPDATE_PUBKEY` / `--features require-signed-updates` unless `-AllowUnsignedUpdates`, blocks `CoreUpdate` omitting `fonts`/`weights` when `-PatchMinVersion < 0.4.4`, and supports `-Mandatory` flags.
- **QA History:** `PARTIAL_UPDATE_WINDOWS_E2E_ACCEPTANCE.md` & `PARTIAL_UPDATE_FAILURE_RECOVERY_ACCEPTANCE.md` verified CLI E2E on `v0.3.9` (junction rejection, truncated SFX rejection, `os error 32` locked-file rollback, 6 synthetic user-data hashes preserved).
- **Open Findings:**
  - **P1-QA (Release Gate):** Live Tauri HTTP `check_for_updates` → `download_update` → `CoreUpdate.exe --relaunch` GUI upgrade cycle (with `v0.6.4` weights/schema) and mid-execution process-kill fault injection remain unverified.
  - **P2:** Static non-Core path list in `publish-release.ps1` requires manual maintenance or `-ForceFullUpgradeOnly`.
  - **P2:** `FROZEN_V032_ARTIFACT_RECOVERABILITY.md` documents 0 local copies of exact `v0.3.2` binary (`target/release/` gets overwritten; GitHub Release only).
  - **P3:** `src/lib/updater.ts` preview mock always sets `isPatchUpdate: false`.

### 3.12 Testing & QA Infrastructure
- **Status:** **INCOMPLETE / CI DRIFT (Active P1)**
- **Test Inventory on Disk:**
  - `tests/*.test.ts`: **42** files.
  - `src/lib/*.test.mjs`: **11** files (incl. `userdataSyncCoordinator`, `persistencePhase2`, `i18nAudit`, `mediaPlayback`).
  - `server/epilod-sync/test/*.test.js`: **9** files (**114 tests**) + `k6-load.js`.
  - Rust `#[cfg(test)]`: **75** modules across `src-tauri` (24 files), `epilod-core` (24 files), `epilod-installer-core` (5 files), `src-installer` (2 files).
- **Confirmed CI Bugs / Gaps:**
  1. **P1 (Broken CI Step):** `.github/workflows/windows-ci.yml:55` runs `cargo check --manifest-path src-tauri/Cargo.toml --release --features aec`, but **`aec` is NOT a feature** in `src-tauri/Cargo.toml:11-17` (only `custom-protocol` and `require-signed-updates` exist).
  2. **P2 (Missing JS Suites):** `.github/workflows/windows-ci.yml:41` and `scripts/windows-verify.ps1:34` run only `node --test tests/*.test.ts`, **omitting all 11 `src/lib/*.test.mjs` suites**.
  3. **P2 (Missing Worker Suite):** `.github/workflows/windows-ci.yml` never runs `npm --prefix server/epilod-sync test`.
  4. **P3:** CI runs `cargo check --release` without `--features custom-protocol` or `require-signed-updates`.

---

## 4. Top Release Blockers & Integration Gaps

1. **[P1 — CI Broken]** Fix invalid `--features aec` in `.github/workflows/windows-ci.yml:55`.
2. **[P2 — CI Blind Spot]** Run full `npm test` (including `src/lib/*.test.mjs`) and `npm --prefix server/epilod-sync test` in CI and `scripts/windows-verify.ps1`.
3. **[P2 — Unstaged Snapshot]** 36 unstaged tracked files (`server/epilod-sync/`, `src/`, `tests/`, `+3,052 / -1,436`) + untracked `DiscordRecoveryGuide.tsx` need review, test execution (`npm test` + `vitest`), and clean checkpoint commit — specifically review `sanitizeOAuthVaultKey` returning `vaultKey` in `server/epilod-sync/src/index.js:662-669` and DO `saveAttachment` jitter frequency in `room.js`.
4. **[P1-QA — Native Windows Release Acceptance]** Execute one live Windows `.exe` close/relaunch persistence check, one live Tauri `check_for_updates → download_update → CoreUpdate.exe --relaunch` GUI upgrade cycle (v0.6.4 weights/schema), and one live 2-device cross-NAT voice failover test.
5. **[P1-Ops — Backend / Security]** Confirm TURN credentials rotated (`H14`) and updated Cloudflare Worker deployed.
6. **[Product Decision]** Confirm whether paid membership/licensing/entitlements are intentionally out of scope (`N/A`).

---

## 5. Git State & Read-Only Confirmation
- **Branch:** `ai-bridge/setup`
- **HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa`
- **Staged:** `0`
- **Unstaged:** `36` (all preserved untouched; 0 streaming diffs)
- **Untracked:** `77` prior + the 2 new master closure reports (`79` after both files created)
- **No application source, config, test, or existing QA report modified; no Git mutations performed.**
