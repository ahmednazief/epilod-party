# EPILOD PARTY — MASTER COMPREHENSIVE SOFTWARE QUALITY & RELIABILITY AUDIT PLAN (`/goal` Blueprint)

**Target Application:** Epilod Party `v0.4.3` (Desktop Tauri 2.5 + React 19 + Rust + `epilod-core` + `epilod-installer-core` + Standalone Windows SFX Installer + Cloudflare Worker `epilod-sync`)  
**Audit Output Root:** `docs/audits/master-audit/`  
**Execution Mode:** Strictly **READ-ONLY** on application code, configs, user data, and production infrastructure.  
**Scope:** 40 Audit Domains × 21 Structured Phases (`Phase 00` – `Phase 20`) × 6 Verification Layers × Mandatory Per-Step Review Gates.

---

## 1. Mission & The 4 Non-Negotiable Rules

The goal is **NOT** to produce a "100% PASS" report. The goal is to uncover the **complete, unfiltered truth** about Epilod Party's quality, security, reliability, data integrity, performance, and UX — even if that surfaces hundreds of confirmed defects (`P0`–`P4`).

### Iron Rules
1. **Zero Fabricated Results:** Never mark anything `PASS` because code "looks right", a function exists, a mock passes, or an old report said `PASS`. Use only:
   - `PASS` — Behavior was actually executed and verified with reproducible evidence.
   - `FAIL` — Reproducible defect or vulnerability demonstrated with evidence.
   - `PARTIAL` — Only a subset of required scenarios/layers was tested (must state what was NOT tested).
   - `BLOCKED` — Could not execute due to a documented environment/safety/hardware constraint.
   - `NOT TESTED` — Not yet executed.
2. **Mandatory Per-Step Review & Regression Discipline:** Every phase ends with an explicit **Phase Review Gate**. During any later remediation phase (separate from this read-only audit), every fix must carry regression tests covering side effects across coupled subsystems.
3. **Zero Ignored Minor Defects:** Small UX, spacing, hover, animation, focus, sound-effect, and wording defects are tracked (`P3`/`P4`), never dismissed.
4. **Zero Destruction of Real User Data or Production State:**
   - **NEVER** modify application source code during the audit.
   - **NEVER** delete/reset real user local data, `%APPDATA%\EpilodParty` identity vaults, Friend Tags, linked accounts, or membership records.
   - **NEVER** create extra Windows user accounts.
   - **NEVER** deploy or mutate the production Cloudflare Worker, Durable Objects, or secrets.
   - **NEVER** rebuild or replace the frozen production installer, modify signing keys, or publish releases.
   - **NEVER** leak secrets, API keys, tokens, DPAPI blobs, or private keys in reports/logs.
   - Any scenario requiring **two physical devices**, **live production TURN**, **Windows 10 + 11 dual-OS**, or **destructive production migration** must be transparently marked `BLOCKED` or `PARTIAL` with exact rationale.

---

## 2. Baseline Reconciliation (`v0.3.3-rc.1` Historical vs. `v0.4.3` Actual)

The previous baseline (`docs/qa/PRODUCT_FEATURE_INVENTORY.md`) audited `v0.3.3-rc.1`. Direct repository inspection in Stage 00 revealed significant growth that MUST be fully absorbed into the traceability matrix so zero features fall through the cracks:

| Inventory Dimension | Historical (`v0.3.3-rc.1`) | Observed (`v0.4.3`) | Audit Impact |
| --- | --- | --- | --- |
| Feature Groups | 29 (Categories A–F) | **29 + New Groups** (OAuth Google/Discord, Watch Squads, Watch Together, Notification Prefs, Diagnostics/Error Reporting, Cloudflare TURN, DM Media/Stickers/Crypto) | Re-baseline full Feature Catalog (`F-01`..`F-NN`) in Phase 00 |
| Tauri Commands (`lib.rs`) | 135 | **162** (+27) | Audit every single one of the 162 commands for auth, validation, path safety, and frontend usage |
| Frontend Stores (`src/store/`) | 18 | **21** (+3: `useNotificationPrefsStore`, `useSquadsStore`, `useWatchTogetherStore`) | Map state ownership, persistence, and store-to-store races |
| Frontend Components (`src/components/`) | — | **72** (+ `2` hooks, `87` lib modules) | Full visual, state, accessibility, and dead-UI audit |
| Rust Modules (`src-tauri/src/`) | — | **28** (+ `24` in `epilod-core`, `7` in `epilod-installer-core`) | Module boundaries, concurrency, panics, unsafe/FFI, Win32 lifecycle |
| Cloudflare Worker & DOs | 2 DOs (`RoomDO`, `PresenceDO`) | **3 DOs** (`RoomDO`, `PresenceDO`, `SquadDO`) + `index.js` + `diag.js` | Full route, WS message, rate-limit, SQLite, and alarm audit |
| Automated Tests | — | **52 test files** (`38` in `tests/`, `9` in `src/lib/`, `5` in `server/epilod-sync/test/` + `k6-load.js` + `qa-kit`) | Audit test truthfulness (regex mocks vs real runtime paths) |

### Key Reality Check on Accounts & Membership (`v0.4.3`)
- **OAuth (Google & Discord)** is implemented in `v0.4.3` (`src-tauri/src/oauth.rs`, `src/lib/oauthRecovery.ts`, Worker `/oauth/config`, `/oauth/exchange`, `/oauth/sync`, `/oauth/unlink`).
- **Cloudflare TURN** is implemented (`src-tauri/src/turn.rs`, `src-tauri/src/p2p.rs`, `server/epilod-sync/src/room.js` `requestTurnCredentials`).
- **Diagnostics Server & Client** is implemented (`src-tauri/src/error_report.rs`, `server/epilod-sync/src/diag.js`, `/diag/report`, `/diag/admin/*`).
- **Membership / Migration surfaces in code:** Legacy `v1 → v2` Ed25519 identity migration (`presence.js`, `presence.rs`), OAuth account linking & vault migration (`oauthRecovery.ts`), Verified Watcher registry (`verifiedUsers.ts`), Watch Squad / Watch-Together session membership (`squad.js`, `presence.js`), and legacy preference migrations (`notificationPrefs.ts`, `voicePeerOverrides.ts`, `.epilodbackup`). Commercial licensing/billing (if absent from `v0.4.3` source) will be verified in Phase 02 and explicitly recorded as `N/A (Not Implemented)` rather than skipped or faked.

---

## 3. Unified Methodology (Applied to Every Phase)

### 3.1 The 6 Mandatory Verification Layers
Every phase evaluates its assigned features and domains across all 6 layers (documenting explicitly if a layer is `N/A` or `BLOCKED` for a specific item):
1. **Static Analysis:** Code structure, types (`tsc --noEmit`), clippy/compiler warnings, dependency audit, dead code, contract mismatches (FE ↔ Tauri ↔ Worker).
2. **Logic Analysis:** State machines, invariants, preconditions/postconditions, error handling, ownership rules, edge branches.
3. **Security Analysis:** Trust boundaries, authn/authz, crypto, input validation, XSS/injection, path traversal, rate limits, secret handling, privacy.
4. **Runtime Testing:** Executing real test suites (`cargo test`, `node --test`, Worker `vitest`, safe isolated local app runs — never mutating real user data).
5. **Edge Case Testing:** Boundary inputs, Unicode/Arabic/RTL, empty/huge payloads, malformed JSON, disconnects, timeouts, races.
6. **Integration Testing:** Cross-subsystem interactions (e.g., `mpv` ↔ `RoomDO` ↔ `FileMismatch`, `Voice` ↔ `TURN` ↔ `mpv` ducking, `PresenceDO` ↔ `RoomDO` ↔ `SquadDO`).

### 3.2 Defect Severity & Mandatory Record Schema
- **`P0` Critical:** Severe security compromise, catastrophic data/identity loss, or critical crash/hang blocking core use.
- **`P1` High:** Major feature broken, significant security weakness, or serious reliability/data-corruption bug.
- **`P2` Medium:** Meaningful functional degradation or vulnerability with partial mitigation/workaround.
- **`P3` Low:** Minor functional defect, edge-case annoyance, or limited impact.
- **`P4` Cosmetic:** Visual alignment, spacing, animation polish, wording, or minor UX friction.

Every confirmed defect in `MASTER_DEFECT_REGISTER.md` MUST include:
`Defect ID` | `Phase` | `Domains (D01–D40)` | `Feature ID` | `Severity (P0–P4)` | `Confidence` | `Reproducibility` | `Affected Users` | `Exploitability (if sec)` | `Root Cause (exact file:line)` | `Evidence (log/test/screenshot)` | `Impact` | `Recommended Remediation` | `Required Regression Tests`.

### 3.3 Four Separate Coverage Metrics (Never One Misleading %)
Every phase updates `TEST_COVERAGE_MATRIX.md` with four distinct percentages:
1. **Inventory Coverage (%)** — Items cataloged vs. total discovered items.
2. **Inspection Coverage (%)** — Items reviewed via Static/Logic/Security analysis.
3. **Test Execution Coverage (%)** — Items with at least one executed automated/runtime test.
4. **Verified Runtime Coverage (%)** — Items reaching genuine runtime `PASS` (excluding `PARTIAL`, `BLOCKED`, `FAIL`, and mock-only/regex-only checks).

---

## 4. Mandatory Per-Step Review Gate (Executed at the End of EVERY Phase)

No phase may be marked `COMPLETE` until all **7 Review Gate checks** are executed and recorded in `docs/audits/master-audit/PHASE_PROGRESS_LEDGER.md`:

| Gate # | Verification Check | Pass Criterion |
| --- | --- | --- |
| **RG-1** | **Read-Only Integrity Check** | Verify `git status --short` matches the **Pre-Audit Baseline Working Tree Snapshot** (Section 4.1) with **zero new changes** outside `docs/audits/master-audit/`. Zero changes to `src/`, `src-tauri/`, `crates/`, `server/`, `installer/`, `src-installer/`, or real user `%APPDATA%`. |
| **RG-2** | **Completeness Against Inventory** | Every Feature ID, Tauri command, Store, Worker route, and Taxonomy sub-item assigned to this phase is explicitly accounted for (none silently skipped). |
| **RG-3** | **Evidence Authenticity Check** | Every `PASS` verdict links to actual command output, test log, or screenshot saved under `docs/audits/master-audit/evidence/<phase>/`. Zero `PASS` verdicts derived solely from reading source code or regex mocks. |
| **RG-4** | **Honest Blocking Check** | Every unexecuted live/hardware/2-device/production test is logged in `BLOCKED_AND_UNTESTED_ITEMS.md` with exact cause and what would unblock it. |
| **RG-5** | **Defect Schema & Deduplication Check** | All newly confirmed defects are registered in `MASTER_DEFECT_REGISTER.md` with `file:line`, severity (`P0`–`P4`), root cause, reproduction steps, and regression test requirements. |
| **RG-6** | **Zero Secret Leakage Check** | Scan generated audit markdown and captured logs to guarantee no API keys, OAuth tokens, DPAPI secrets, private keys, or real personal identifiers leaked. |
| **RG-7** | **Coverage & Next-Phase Handoff** | Update `TEST_COVERAGE_MATRIX.md` (4 separate metrics) and note any cross-feature risks discovered for Phase 18 (Integration/Concurrency) or Phase 19 (Chaos/Stress). |

### 4.1 Pre-Audit Baseline Working Tree Snapshot (Recorded at `HEAD 4f5b24c`)
The following 9 pre-existing working-tree paths outside `docs/audits/` existed **before** the audit started and MUST remain completely untouched (no new edits, no staging, no revert) during the audit:
- ` M .agents/skills/release-update/scripts/publish-release.ps1`
- ` M src/components/SubtitlePanel.tsx`
- ` M src/components/WatchRoom.tsx`
- ` M src/lib/playbackReset.ts`
- ` M src/lib/voiceActions.ts`
- `?? docs/qa/PLAYBACK_SYNC_AUDIT_REPORT.md`
- `?? src/lib/playbackResetStore.ts`
- `?? tests/playback_sync_audit.test.ts`
- `?? tests/voice_audit.test.ts`

**RG-1 Verification Rule:** Any file outside `docs/audits/master-audit/` that is added, removed, or modified beyond this exact 9-file baseline is an immediate **RG-1 FAIL**.

### 4.2 Cross-Batch Session Continuity & Cold-Resume Protocol
Between batches, you may safely run `/compact` or open a brand-new conversation. Every batch is designed to cold-resume deterministically by reading these 4 state files first:
1. `docs/audits/master-audit/PHASE_PROGRESS_LEDGER.md` (last completed phase, RG-1..RG-7 statuses, open handoff risks)
2. `docs/audits/master-audit/MASTER_DEFECT_REGISTER.md` (next Defect ID, confirmed defects so far to prevent duplicates)
3. `docs/audits/master-audit/TEST_COVERAGE_MATRIX.md` (current 4 coverage metrics per domain/feature)
4. `docs/audits/master-audit/BLOCKED_AND_UNTESTED_ITEMS.md` (existing blocked/untested boundaries)

---

## 5. Complete 21-Phase Execution Plan (`Phase 00` – `Phase 20`)

### Directory & Deliverable Structure (`docs/audits/master-audit/`)
- Core 25 documents from Master Spec + `PHASE_PROGRESS_LEDGER.md` + `MASTER_AUDIT_GOAL_PLAN.md`
- Evidence folders: `evidence/screenshots/`, `evidence/test-logs/`, `evidence/runtime-traces/`, `evidence/performance/`, `evidence/repro/`

---

### **PHASE 00 — Deep Inventory, Architecture & Traceability Foundation**
- **Domains Covered:** `D34` (Architecture baseline), `D38` (Feature Completeness baseline)
- **Objective:** Upgrade Stage 00's high-level counts into an exhaustive, item-by-item catalog with Unique IDs (`F-xx`, `CMD-xxx`, `ST-xx`, `MOD-xx`, `EVT-xx`, `WS-xx`, `RT-xx`, `DO-xx`, `PERSIST-xx`, `CACHE-xx`, `CFG-xx`, `BG-xx`, `TMR-xx`, `DEP-xx`).
- **Concrete Actions:**
  1. Catalog all **29 historical + new `v0.4.3` feature groups**, every screen, modal, popup, and interactive control (`72` components).
  2. Catalog all **162 Tauri commands** (`src-tauri/src/lib.rs`), mapping FE callers (`safeInvoke`/`invoke`) vs unused commands.
  3. Catalog all **21 Zustand stores**, all FE/BE Tauri events (`emit`/`listen`), all Worker HTTP routes (`index.js`), all WebSocket message types (`room.js`, `presence.js`, `squad.js`), all `3` Durable Objects, all persistence/cache keys (`localStorage`, `%APPDATA%`, `%LOCALAPPDATA%`, SQLite DOs), all background tasks/timers/intervals, and all external dependencies (`package.json`, `Cargo.toml`, `server/epilod-sync/package.json`).
  4. Build the full cross-subsystem Dependency Map (Mermaid + interaction risk table).
  5. Initialize `AUDIT_TAXONOMY.md`, `TEST_COVERAGE_MATRIX.md`, `TEST_SCENARIO_CATALOG.md`, `MASTER_DEFECT_REGISTER.md`, and `BLOCKED_AND_UNTESTED_ITEMS.md`.
- **Deliverables:** `COMPLETE_FEATURE_INVENTORY.md` (full itemized), `COMPLETE_ARCHITECTURE_MAP.md`, `COMPONENT_DEPENDENCY_MAP.md`, `AUDIT_TAXONOMY.md`, `TEST_COVERAGE_MATRIX.md`, `TEST_SCENARIO_CATALOG.md`, `PHASE_PROGRESS_LEDGER.md`.
- **Review Gate:** RG-1..RG-7 + verify `162/162` commands and `21/21` stores mapped with zero orphans.

---

### **PHASE 01 — Existing Test Infrastructure, Historical Evidence & Security Baseline**
- **Domains Covered:** `D35` (Test Infrastructure), `D01` (Security — all 7 sub-areas 1.1–1.7), `D26` (Diagnostic server security)
- **Objective:** Independently execute all safe existing test suites, expose false-positive/regex-only/mocked tests, and run a deep full-stack security audit across all trust boundaries.
- **Concrete Actions:**
  1. **Run Existing Safe Suites (capture full raw logs to `evidence/test-logs/`):**
     - `npx tsc --noEmit` & `npx tsc -p installer/tsconfig.json --noEmit`
     - `node --test tests/*.test.ts` (or repo's exact Node test command) & `node --test src/lib/*.test.mjs`
     - `cargo test --workspace` (per-crate if needed)
     - Worker tests (`npm test` inside `server/epilod-sync/`)
     - Dependency vulnerability scans (read-only: `npm audit`, `cargo audit` if installed)
  2. **Audit Test Infrastructure (`D35`):** Classify all 52 test files by real-code vs regex-only vs mock-only; verify previously reported failures (`friendsAndDm`, `sourceAlignment`, `syncAndPlaylist`, `uxAndBundle`, `qa-kit`).
  3. **Full Security Audit (`D01`):**
     - Authn/Authz across `RoomDO`, `PresenceDO`, `SquadDO`, `/oauth/*`, `/diag/admin/*`, `/peek`, `/watch`, `/presence-peek`.
     - Ed25519 challenge-response, replay protection, DPAPI vault (`presence.rs`, `storage.rs`), `syncToken` in `localStorage` (`oauthRecovery.ts`), backup encryption (`backup_crypto.rs`).
     - WebView2 hardening (`webviewHardening.ts`, `webview_permissions.rs`), Tauri capabilities/ACL, XSS/DOM XSS/HTML injection in chat/DMs/link previews/notifications.
     - Path traversal & arbitrary file access across ALL file-taking commands (`export_backup_file`, `import_backup_file`, `mpv_load`, `save_chat_image_file`, `dm_media_cache_*`, `subtitles.rs`, `updater.rs`, `src-installer`).
     - SSRF (`mpv_load_stream_url`, `dm_fetch_link_preview`, OpenSubtitles, DNS rebinding), CSRF/Origin checks on Worker & loopback OAuth server (`oauth.rs`), DLL side-loading/hijacking, command injection (`mpv`/`ffmpeg` args, `ShellExecuteW`), supply chain & update signature enforcement.
     - Diagnostics security (`error_report.rs`, `diag.js`, `/diag/report`, `/diag/admin/*`, PII/secret redaction).
- **Deliverables:** `SECURITY_FINDINGS.md`, updates to `MASTER_DEFECT_REGISTER.md`, `TEST_COVERAGE_MATRIX.md`, `evidence/test-logs/phase01-*.txt`.
- **Review Gate:** RG-1..RG-7 + confirm every one of the 7 security sub-categories (1.1–1.7) has explicit findings or verified evidence.

---

### **PHASE 02 — Identity, Accounts (OAuth), Profiles, Membership & Legacy Migration**
- **Domains Covered:** `D02` (Identity & Accounts), `D03` (Membership & Licensing + Legacy Migration), `D39` (Ownership & Entitlement Business Logic)
- **Objective:** Audit the complete identity lifecycle, Google/Discord OAuth linking & recovery, profile sync, verified badges, squad/session membership, and all legacy migration paths.
- **Concrete Actions:**
  1. Trace identity creation, DPAPI persistence, v1→v2 atomic upgrade, corruption/lock recovery, Friend Tag rotation, and startup race conditions (`presence.ts`, `presence.rs`, `presence.js`).
  2. Trace Google & Discord OAuth loopback (`oauth.rs`, `oauthRecovery.ts`, `index.js` `/oauth/*`): PKCE, state validation, redirect URI binding, fixed Discord ports (`53682-53684`), token storage (`ep.linkedAccount.v1`), unlink/logout during active room/voice, account switching, multi-device conflicts.
  3. Trace Profile & Avatar sync (`HomeScreen`, `SettingsModal`, `AvatarCustomizerStudio`, `CustomAvatarRenderer`, `RoomDO` `~EP2:AV:`, `PresenceDO`).
  4. **Membership, Entitlements & Legacy Migration (`D03`):**
     - Audit all **5 actually implemented surfaces** in `v0.4.3`:
       1. Legacy `v1 → v2` Ed25519 identity migration (`presence.js`, `presence.rs`)
       2. Google/Discord OAuth account linking & cloud vault backup/restore migration (`oauthRecovery.ts`, `oauth.rs`, Worker `/oauth/*`, including `syncToken` storage in `localStorage`)
       3. `VERIFIED_WATCHER_IDS` badge registry (`verifiedUsers.ts` — client-side trust vs spoofing)
       4. Watch Squad & Watch-Together session membership (`squad.js`, `presence.js` `invalid_session_membership`)
       5. Legacy preference & `.epilodbackup` migrations (`notificationPrefs.ts`, `voicePeerOverrides.ts`, `backupIdentitySanitize.ts`, `backupTransactional.ts`)
     - Confirm whether any commercial subscription/license-key engine exists in `v0.4.3`; mark unimplemented commercial licensing sub-items as `N/A (Not Implemented in v0.4.3)` (never `PASS`).
     - Evaluate all 21 legacy migration edge cases (interrupted, partial, duplicate, rollback, offline, server unavailable, existing new identity conflict, reinstall, Friend Tag preservation) via logic analysis + isolated unit/Miniflare tests (NO production data touched).
     - Append a dedicated **Future Paid Membership & Legacy Migration Security Readiness Checklist** to `IDENTITY_AND_MEMBERSHIP_FINDINGS.md` covering server-signed entitlements bound to Ed25519 `watcherId`, atomic idempotent migration, anti-`localStorage` tampering, expiration/revocation verification, and multi-device conflict rules.
- **Deliverables:** `IDENTITY_AND_MEMBERSHIP_FINDINGS.md`, `evidence/test-logs/phase02-*.txt`.
- **Review Gate:** RG-1..RG-7 + verify real user `%APPDATA%\EpilodParty` untouched.

---

### **PHASE 03 — Friends System & Presence**
- **Domains Covered:** `D04` (Friends & Presence: 4.1–4.4), `D39` (Friend Rules)
- **Objective:** Audit the friend graph, requests, blocklist, Friend Tag directory shards, real-time presence, privacy modes, knocks, and invitations.
- **Concrete Actions:**
  1. Audit `FriendsDrawer.tsx`, `FriendProfileCardModal.tsx`, `InviteFriendsPopover.tsx`, `TopFriendsPill.tsx`, `useFriendsStore.ts`, `useRecentWatchersStore.ts`, `presence.ts`, `presence.rs`, `PresenceDO` (`presence.js`).
  2. Check limits, races, and edge cases: max 60 friends, 500 blocked, 20 incoming / 50 outbound requests, 7-day decline cooldown, concurrent accept/reject/cancel/remove, duplicate relationships, Friend Tag collisions & sharding (`hdir:<2hex>`), stale/ghost online presence, multi-device cursors (`MAX_WATCHER_CONNECTIONS = 8`), offline inbox (50 cap / 14d TTL / 180KB), presence after sleep/wake & reconnect, `/presence-peek`.
  3. Investigate `friendsAndDm.test.ts` and `PresenceDO` test gaps (`dmTyping`, `dmRead`, `revokeRoomTokens`, decline cooldown, `reconcileAcceptingRequests`).
- **Deliverables:** `FRIENDS_AND_ROOMS_FINDINGS.md` (Part 1: Friends & Presence), `evidence/test-logs/phase03-*.txt`.
- **Review Gate:** RG-1..RG-7.

---

### **PHASE 04 — Rooms, Watch Squads & Party Management**
- **Domains Covered:** `D05` (Rooms & Party Management), `D39` (Room/Squad Permission Rules)
- **Objective:** Audit room creation/join/leave/destruction, host authority, admin grants, Ready Gate, recent/pinned rooms, `/peek`, `/watch`, deep links, and **Watch Squads (`SquadDO`)**.
- **Concrete Actions:**
  1. Audit `HomeScreen.tsx`, `RoomPanel.tsx`, `PartyLoungeShared.tsx`, `PartyViewersStrip.tsx`, `WatchSquadsModal.tsx`, `WatchTogetherCard.tsx`, `useSyncStore.ts`, `useSquadsStore.ts`, `useWatchTogetherStore.ts`, `useRecentRoomsStore.ts`, `roomJoinHelper.ts`, `roomSessionLogic.ts`, `room.js`, `squad.js`.
  2. Test/analyze: room code collision (`claimEmpty`), room password brute-force lockout (`4029`), `hostOnly` + `hostToken` + `HOST_RECONNECT_GRACE_MS` (60s), `setAdmin`, `releaseHost`, ghost eviction (`GHOST_IDLE_TIMEOUT_MS = 90s`), `EMPTY_CLEANUP_ALARM_MS` (65s), capacity (`MAX_ROOM_USERS = 16`), simultaneous join/leave, server/DO hibernation & restart, `SquadDO` auth/state/lifecycle.
- **Deliverables:** `FRIENDS_AND_ROOMS_FINDINGS.md` (Part 2: Rooms & Squads), `evidence/test-logs/phase04-*.txt`.
- **Review Gate:** RG-1..RG-7.

---

### **PHASE 05 — Voice System, Audio DSP, P2P Mesh & Cloudflare TURN**
- **Domains Covered:** `D06` (Voice System: 6.1–6.7)
- **Objective:** Perform an end-to-end layered audit of the entire voice pipeline: WASAPI/cpal capture → resampling/DSP/AEC3/DPDFNet ONNX → Opus → ChaCha20-Poly1305 UDP P2P → Cloudflare TURN UDP/TLS fallback → jitter buffer/playout → UI controls.
- **Concrete Actions:**
  1. Audit `voice.rs`, `p2p.rs`, `turn.rs`, `crates/epilod-core/src/{voice_dsp,dpdfnet_onnx,speaker_isolation,p2p,wav_io}.rs`, `room.js` (`requestTurnCredentials`), `useVoiceStore.ts`, `voice.ts`, `voiceActions.ts`, `voiceConnectivity.ts`, `voicePeerOverrides.ts`, `PartyVoiceStage.tsx`, `VoiceQuickControls.tsx`, `VoiceQuickSettingsTray.tsx`, `StageSpeakerOverlay.tsx`.
  2. Run Rust voice/P2P/TURN test suites (`voice_dsp`, `p2p`, `voice`, `turn`) and log exact counts/results.
  3. Audit **Cloudflare TURN (6.4)** independently: credential generation/TTL/rate-limits/quota, UDP vs TLS allocation lifecycle, UDP-to-TLS fallback timing & recovery back to UDP/direct P2P, allocation leaks, keepalive/refresh/cleanup, audio interruption during transport switch, UI transport state accuracy.
  4. Audit **Audio Input/Processing/Controls (6.1, 6.2, 6.5–6.7)**: device hot-swap, Bluetooth HFP, sample-rate mismatch, clipping/underrun/overrun, per-peer mute/volume persistence, PTT/VAD, movie ducking, diagnostic WAV capture cleanup.
  5. Explicitly distinguish **local loopback / unit / mock TURN tests** from **live Cloudflare TURN & 2-device real-mic tests** (mark unexecuted live hardware/2-PC scenarios `BLOCKED` or `PARTIAL`).
- **Deliverables:** `VOICE_FINDINGS.md`, `evidence/test-logs/phase05-*.txt`.
- **Review Gate:** RG-1..RG-7 + strict enforcement that mock TURN tests NEVER yield live TURN `PASS`.

---

### **PHASE 06 — Text Chat, Direct Messages, Reactions, Polls & Ratings**
- **Domains Covered:** `D07` (Chat & Messaging: 7.1–7.5), `D28` (Unicode/Arabic/RTL/Emoji in messaging)
- **Objective:** Audit Room Chat, DMs (incl. `dmCrypto.ts`, `dmStickers.ts`, `dm_extras.rs`), ephemeral images, link previews, chat history JSONL storage, reactions, polls, and outro ratings.
- **Concrete Actions:**
  1. Audit `ChatSidebar.tsx`, `FloatingChatPeeks.tsx`, `DmMediaBubbles.tsx`, `DmPartyInviteCard.tsx`, `DirectMessagePeekToast.tsx`, `EmojiPickerTray.tsx`, `ReactionPopover.tsx`, `FloatingReactionsOverlay.tsx`, `RatingOverlay.tsx`, `useChatStore.ts`, `useReactionStore.ts`, `usePollStore.ts`, `useRatingStore.ts`, `chat.ts`, `chatHistory.ts`, `chatImages.ts`, `dmHistory.ts`, `dmCrypto.ts`, `chat_history.rs`, `dm_extras.rs`, `room.js`, `presence.js`.
  2. Verify delivery, dedup, ordering, edit (5m window), delete, reactions, read receipts, pagination, unread counters, auto-scroll, keyboard/focus/clipboard, Arabic/RTL/mixed BiDi/emoji/long messages, XSS/injection, payload caps (500 chars / 4096B), rate limits, image retention/object-URL leaks, DM encryption/key handling (`dmCrypto.ts`).
- **Deliverables:** `CHAT_FINDINGS.md`, `evidence/test-logs/phase06-*.txt`.
- **Review Gate:** RG-1..RG-7.

---

### **PHASE 07 — Video Synchronization & Embedded `mpv` Media Player**
- **Domains Covered:** `D08` (Video Sync: 8.1–8.6), `D09` (Media Player & Playback)
- **Objective:** Audit both the distributed synchronization engine AND the local `mpv` player subsystem separately.
- **Concrete Actions:**
  1. **Video Sync (`D08`):** Audit `cloud_sync/mod.rs`, `syncplay/mod.rs`, `sparse_align.rs`, `autosync.rs`, `epilod-core::{cloud_sync,syncplay,matching,media_align,subtitle_sync}`, `syncController.ts`, `syncFileAnnounce.ts`, `syncHealth.ts`, `syncReady.ts`, `syncSpeedGuard.ts`, `seekCoalesce.ts`, `sourceAlignment.ts`, `fileMismatch.ts`, `usePartyFileMismatch.ts`. Verify clock calibration, drift correction (soft speed vs hard seek), sync loops, command ordering/stale `seq`/`loadGen`, late join, host/guest disconnect/reconnect, different durations/FPS/versions, 1-anchor/2-anchor/P2P alignment, Ready Gate, subtitle sync (`Magic Sync` + shared subs).
  2. **Media Player (`D09`):** Audit `mpv/{mod,hwnd,ipc,process}.rs`, `media_library.rs`, `subtitles.rs`, `thumbnails.rs`, `intro.rs`, `WatchRoom.tsx`, `TransportBar.tsx`, `PlaybackPanel.tsx`, `SubtitlePanel.tsx`, `EpisodesPanel.tsx`, `Scrubber.tsx`, `FrozenVideoFrame.tsx`, `VideoGlassBackdrop.tsx`, `SkipIntroOverlay.tsx`, `NextEpisodeOverlay.tsx`. Check file open/drop/OS association, HW/SW decode, seek/volume/speed/loop/aspect/fullscreen/Mini Mode, Unicode/long/network-share paths, corrupt/missing tracks, `ffmpeg` thumbnail & intro cancellation, HWND resize/margin/punch-through, resource leaks.
- **Deliverables:** `VIDEO_SYNC_FINDINGS.md`, `FUNCTIONAL_FINDINGS.md` (Media Player section), `evidence/test-logs/phase07-*.txt`.
- **Review Gate:** RG-1..RG-7.

---

### **PHASE 08 — Data Integrity, Storage & File System**
- **Domains Covered:** `D10` (Data Integrity & Lifecycle), `D12` (Storage & File System)
- **Objective:** Audit every read/write path to disk, SQLite Durable Objects, DPAPI vaults, encrypted backups, snapshots, and JSONL logs.
- **Concrete Actions:**
  1. Audit `storage.rs`, `chat_history.rs`, `thumbnails.rs`, `media_library.rs`, `presence.rs`, `epilod-core::backup_crypto`, `storageBridge.ts`, `persist.ts`, `dataBackup.ts`, `backupTransactional.ts`, `userdataSyncCoordinator.ts`.
  2. Check atomic writes (temp+rename vs partial writes), concurrent write races, corruption handling, schema migrations, null/default/type coercion, timestamp consistency, Unicode/long/invalid paths, file locking/sharing violations, reparse points/junctions/symlinks, temp file leaks, disk exhaustion handling (in isolated temp dirs only), backup/restore/snapshot rollback.
- **Deliverables:** `DATA_AND_STORAGE_FINDINGS.md`, `evidence/test-logs/phase08-*.txt`.
- **Review Gate:** RG-1..RG-7.

---

### **PHASE 09 — Cache Management, Persistence & Settings**
- **Domains Covered:** `D11` (Cache Management & User Preferences Persistence), `D22` (Settings & Preferences)
- **Objective:** Audit every cache layer (memory, `localStorage`, disk, thumbnail LRU, DM media cache, intro/poster caches, friends cache) and every setting across all `SettingsModal` tabs.
- **Concrete Actions:**
  1. Explicitly audit persistence & reload parity for every required preference: **player volume**, **per-friend volume**, **per-friend mute**, **notification preferences**, **username**, **avatar**, **theme**, **audio devices**, **window dimensions/position**, subtitle/playback/voice/privacy/library settings.
  2. Check stale cache, invalidation, key collisions, cache/DB/server disagreement, unbounded growth, eviction bugs, settings reverting, cross-setting conflicts, settings ignored by Rust backend, and dead/stubbed settings (e.g., locked server URL).
- **Deliverables:** `CACHE_AND_PERSISTENCE_FINDINGS.md`, `FUNCTIONAL_FINDINGS.md` (Settings section), `evidence/test-logs/phase09-*.txt`.
- **Review Gate:** RG-1..RG-7.

---

### **PHASE 10 — Application Lifecycle, Crash Recovery & Error Handling**
- **Domains Covered:** `D13` (Startup, Runtime, Shutdown, Recovery), `D26` (Error Handling & Crash Reporting)
- **Objective:** Audit cold start, single-instance deep-link pipe, watchdogs, runtime panics/rejections, graceful vs forced shutdown, sleep/wake (`Win32_System_Power`), and error-reporting pipeline.
- **Concrete Actions:**
  1. Audit `src-tauri/src/{main.rs,lib.rs,job_object.rs,error_report.rs}`, `src/App.tsx`, `src/components/ErrorBoundary.tsx`, `src/lib/{logger.ts,errors.ts,networkRecovery.ts,playerLifecycle.ts,asyncGuard.ts}`.
  2. Check startup hangs/deadlocks, 2s watchdog / 4s show fallback, missing `mpv.exe`/`ffmpeg.exe`/WebView2 handling, `unwrap()`/`expect()` panic sites in Rust, unhandled promise rejections, `WindowEvent::Destroyed` cleanup (`mpv`, voice, sockets, audio handles, temp files, pending storage flush), zombie child processes (`KILL_JOB`), Windows sleep/wake recovery.
  3. Audit error classification, user feedback, retry loops, error state clearing, diagnostic rate/size limits, redaction, and offline error queuing.
- **Deliverables:** `LIFECYCLE_AND_RECOVERY_FINDINGS.md`, `evidence/test-logs/phase10-*.txt`.
- **Review Gate:** RG-1..RG-7.

---

### **PHASE 11 — Backend, Network & Cloudflare Worker Infrastructure**
- **Domains Covered:** `D14` (Network & Backend Infrastructure), `D40` (Production Readiness — backend/config/limits)
- **Objective:** Audit the Cloudflare Worker, all 3 SQLite Durable Objects, WebSocket lifecycles, heartbeats, backoff, rate limits, error handling, and production readiness.
- **Concrete Actions:**
  1. Deep line-by-line review + Miniflare/Vitest execution on `server/epilod-sync/src/{index.js,room.js,presence.js,squad.js,diag.js}` and `wrangler.jsonc`.
  2. Check HTTP status/malformed response handling, timeout & exponential backoff (client `cloud_sync`, `presence.rs`, `oauthRecovery.ts`, `updater.rs`), retry storms, WS reconnect loops, DO hibernation & alarm reliability, SQLite schema/concurrency, rate-limit bypass (`RL`, `RL_WS`, per-WS limits), debug/dev endpoints (`workers_dev: true`), health checks, operational limits, TURN quota enforcement.
- **Deliverables:** `NETWORK_AND_BACKEND_FINDINGS.md`, `evidence/test-logs/phase11-*.txt`.
- **Review Gate:** RG-1..RG-7 (zero production Worker calls/mutations).

---

### **PHASE 12 — Notifications & Sound Effects (Audio UX)**
- **Domains Covered:** `D15` (Notification System), `D16` (Sound Effects & Audio UX)
- **Objective:** Audit the Notification Management System (in-app + Windows Toast) and the Sound Effects subsystem independently from Voice.
- **Concrete Actions:**
  1. **Notifications (`D15`):** Audit `useNotificationPrefsStore.ts`, `useNotificationStore.ts`, `notificationPrefs.ts`, `NotificationStrip.tsx`, `SocialToastStack.tsx`, `DesktopToastWindow.tsx`, `PartyInviteToast.tsx`, `DirectMessagePeekToast.tsx`, `DiscordLinkPromptToast.tsx`, `StagePresencePopups.tsx`, `win_toast.rs`, `presence_set_notification_prefs`. Check disabled-still-firing, enabled-missing, category routing, quiet-while-playing, legacy pref migration, startup sync, stacking/timing/dismissal, unread counters.
  2. **Sound Effects (`D16`):** Audit `src/lib/soundEffects.ts` and every caller across `src/`, plus `tests/soundEffects.test.ts`. Check missing/wrong sounds, duplicate playback from React rerenders, volume/clipping/overlap, mute & notification-disabled respect, sounds firing after cancel/navigation/shutdown, routing conflicts with `mpv`/voice.
- **Deliverables:** `FUNCTIONAL_FINDINGS.md` (Notifications & SFX sections), `evidence/test-logs/phase12-*.txt`.
- **Review Gate:** RG-1..RG-7.

---

### **PHASE 13 — Animations, Visual UI & Product UX**
- **Domains Covered:** `D17` (Animations & Motion), `D18` (Visual UI: 18.1–18.5), `D20` (Interaction & Input), `D21` (Navigation & State Management), `D36` (UX & Product Logic), `D38` (Feature Completeness — dead buttons/incomplete workflows)
- **Objective:** Conduct an **actual visual & interactive audit** (screenshots + live UI inspection in safe local dev/preview mode, NOT CSS inspection alone) alongside React state/interaction analysis.
- **Concrete Actions:**
  1. Launch safe frontend dev/preview server (without modifying code or real user data) and capture screenshots via browser inspection across Home, WatchRoom, FriendsDrawer, ChatSidebar, SettingsModal (all tabs), AvatarCustomizerStudio, WatchSquadsModal, QuickSwitcherModal, ShortcutsModal, ContextMenus, Toasts/Modals.
  2. Inspect all component states (default, hover, active, pressed, focused, disabled, loading, error, empty, overflow, long usernames/tags/messages/Arabic/RTL) and all animations (`AnimatedCollapse`, `useAnimatedPresence`, `EpilodSpinner`, floating reactions, transitions, `prefers-reduced-motion`).
  3. Audit mouse/keyboard/shortcuts (`usePlayerShortcuts.ts`, `shortcuts.ts`, global shortcuts), double-click/duplicate submit, drag-and-drop, scroll/focus/Escape/Enter, context menus, clipboard, stale closures, uncleaned listeners/timers, dead buttons, and confusing UX flows.
- **Deliverables:** `VISUAL_AND_UX_FINDINGS.md`, `evidence/screenshots/phase13-*.png`.
- **Review Gate:** RG-1..RG-7 + confirm actual screenshots exist in `evidence/screenshots/` for every visually verified screen (any native-only WebView2/HWND overlay that cannot be captured in browser preview is marked `PARTIAL`/`BLOCKED`, never `PASS`).

---

### **PHASE 14 — Responsiveness, Window Management, Accessibility & Localization**
- **Domains Covered:** `D19` (Responsiveness & Window Management), `D27` (Accessibility), `D28` (Localization & i18n)
- **Objective:** Test UI layouts across all 7 required viewport sizes, inspect window management, keyboard/screen-reader accessibility, and Unicode/Arabic/RTL/locale behavior.
- **Concrete Actions:**
  1. Capture and inspect viewport screenshots at **`800×600`**, **`1024×768`**, **`1280×720`**, **`1366×768`**, **`1600×900`**, **`1920×1080`**, and **`2560×1440`** (documenting any native desktop DPI / multi-monitor constraints as `BLOCKED`/`PARTIAL`).
  2. Check minimum window dimensions (`tauri.conf.json`), sidebar/player/chat/friends/settings/modal/dropdown/tooltip/toast positioning, overflow, wrapping, `window_set_fullscreen`, `window_drag_from_maximized`, Mini Mode (`480×270`), `useViewportRect.ts`, `viewportSync.ts`.
  3. Audit **Accessibility (`D27`):** keyboard navigation, tab order, visible focus rings, `useModalFocusTrap.ts`, focus restoration, ARIA roles/labels, color contrast, reduced motion, color-only indicators.
  4. Audit **Localization (`D28`):** Arabic text, RTL/LTR mixing, emoji, special chars, long strings, date/time/timezone/number formatting, Windows regional settings, non-ASCII file paths.
- **Deliverables:** Updates to `VISUAL_AND_UX_FINDINGS.md` (Responsive, A11y, i18n sections), `evidence/screenshots/phase14-*.png`.
- **Review Gate:** RG-1..RG-7.

---

### **PHASE 15 — Performance, Resource Management & Long-Running Reliability**
- **Domains Covered:** `D23` (Performance: CPU/Memory/GPU/Latency), `D30` (Long-Run Reliability)
- **Objective:** Audit rendering bottlenecks, memory/handle/listener leaks, timers/intervals, background polling, startup/shutdown latency, and multi-hour session degradation risks.
- **Concrete Actions:**
  1. Static & profiling audit of React rerender hotspots (broad Zustand selectors, unmemoized lists in `ChatSidebar`, `FriendsDrawer`, `EpisodesPanel`, `PartyVoiceStage`), timers/intervals (`setInterval`/`setTimeout`), object URLs (`chatImages.ts`, thumbnails), `mpv` IPC polling, `p2p.rs`/`voice.rs` hot loops, and bundle sizes (`vite build` analysis — read-only or inspect existing `dist/`).
  2. Measure safe local performance benchmarks (startup time, store update latency, Rust DSP/align/crypto benchmarks if safe, memory footprint trajectory over a bounded observation window).
  3. Explicitly mark **1h / 3h / 6h continuous multi-peer soak tests** as `PARTIAL` or `BLOCKED` if time-bounded, while providing exact soak harnesses and documenting all statically confirmed leak vectors.
- **Deliverables:** `PERFORMANCE_FINDINGS.md`, `evidence/performance/phase15-*.txt`.
- **Review Gate:** RG-1..RG-7.

---

### **PHASE 16 — Installation, Partial/Full Updates & Uninstallation**
- **Domains Covered:** `D25` (Installation, Update & Uninstallation)
- **Objective:** Audit the standalone Windows SFX installer (`src-installer/`, `installer/`, `epilod-installer-core`) and the in-app updater (`updater.rs`, `epilod-core::updater`, `updater.ts`, `useUpdaterStore.ts`) without rebuilding or mutating the frozen production installer.
- **Concrete Actions:**
  1. Audit installation path validation, ACL `AccessCheck`, protected-dir block, reparse-point/junction/symlink defense, registry keys, shortcuts, running-process termination, uninstall scope & data preservation.
  2. Audit update manifest fetch, semver comparison, partial vs full patch eligibility, download pause/resume/cancel, SHA-256 + Ed25519 + Authenticode verification, TOCTOU window before `ShellExecuteW("runas")`, rollback/recovery, pre-update snapshot, offline behavior.
  3. Run safe unit tests (`epilod-installer-core`, `src-installer`, `updater`, `installerUi.test.ts`, `updaterUi.test.ts`) in isolated temp directories only.
- **Deliverables:** `LIFECYCLE_AND_RECOVERY_FINDINGS.md` (Installer & Updater section) + `SECURITY_FINDINGS.md` cross-refs, `evidence/test-logs/phase16-*.txt`.
- **Review Gate:** RG-1..RG-7 + verify frozen installer untouched.

---

### **PHASE 17 — Compatibility & Production Readiness**
- **Domains Covered:** `D24` (Compatibility), `D40` (Production Readiness)
- **Objective:** Audit OS/hardware/runtime/path/AV/firewall compatibility and end-to-end production readiness (version lockstep, debug exposure, release integrity, rollback, monitoring).
- **Concrete Actions:**
  1. Check Windows 10/11 API assumptions (`windows-sys`, `wasapi`, `win_toast`, `webview2-com`), GPU/CPU/codec/BT-HFP/non-ASCII profile & path handling, missing `mpv`/`ffmpeg`/WebView2 fallbacks, restricted-user permissions, firewall/NAT restrictions.
  2. Check version lockstep across `package.json`, `Cargo.toml`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `src-installer/Cargo.toml`, `src-installer/tauri.conf.json`, `server/epilod-sync/src/index.js`, `qa-kit/`.
  3. Check debug/dev hooks (`showcaseMode.ts`, `workers_dev`, `require-signed-updates`, logging verbosity), health checks, operational limits, and rollback readiness.
- **Deliverables:** `FUNCTIONAL_FINDINGS.md` (Compatibility & Prod Readiness), `BLOCKED_AND_UNTESTED_ITEMS.md` (hardware/OS matrix items requiring external machines).
- **Review Gate:** RG-1..RG-7.

---

### **PHASE 18 — Concurrency, Race Conditions & Cross-Subsystem Integration**
- **Domains Covered:** `D29` (Concurrency & Race Conditions), `D32` (Integration Testing — all 21+ required pairs), `D34` (Architecture & Code Quality)
- **Objective:** Hunt defects that ONLY appear when two or more subsystems interact concurrently.
- **Concrete Actions:**
  1. Audit all **21 mandatory integration pairs** plus newly discovered `v0.4.3` pairs (e.g., `OAuth ↔ Identity ↔ Friends`, `SquadDO ↔ RoomDO ↔ PresenceDO`, `DM Media ↔ Storage ↔ Notifications`, `Magic Sync ↔ Subtitle Sync ↔ mpv`).
  2. Audit Rust mutex/RwLock ordering (`deadlocks`, lock held across `.await`, poisoned locks), async task cancellation races, WebSocket event races, DB/cache concurrent write races, `loadGen` / `seq` / `rotateLock` / TURN allocation / shutdown races.
  3. Audit architectural quality (`D34`): tight coupling, circular deps, duplicated logic (FE vs Rust vs Worker), dead code, unused commands/events, contract drift.
- **Deliverables:** `INTEGRATION_FINDINGS.md`, `evidence/test-logs/phase18-*.txt`.
- **Review Gate:** RG-1..RG-7.

---

### **PHASE 19 — Failure Injection, Edge Cases & Chaos Multi-Feature Scenarios**
- **Domains Covered:** `D31` (Edge Cases & Failure Injection), `D37` (Cross-Feature Stress & Chaos Scenarios A, B, C, D)
- **Objective:** Evaluate system resilience under fault injection and realistic combined chaos scenarios (strictly isolated — never touching production or real user data).
- **Concrete Actions:**
  1. Trace and test (via isolated mocks/temp dirs/Miniflare/unit harnesses) all fault classes: internet loss/restore, DNS failure, high latency/packet loss, Worker 5xx/malformed/empty/oversized JSON, TURN unavailable, disk-full/permission-denied/corrupt local files (in temp sandbox), missing config, forced termination, device disconnect.
  2. Walk through & test **Chaos Scenarios A, B, C, D** step-by-step, mapping every state transition and documenting where automated verification ends and live multi-device/OS hardware testing is required (`BLOCKED`/`PARTIAL`).
- **Deliverables:** `INTEGRATION_FINDINGS.md` (Chaos & Failure Injection), `evidence/repro/phase19-*.md`.
- **Review Gate:** RG-1..RG-7.

---

### **PHASE 20 — Regression Audit, Full Traceability Closure & Final Executive Report**
- **Domains Covered:** `D33` (Regression Testing Audit), All 40 Domains Closure
- **Objective:** Verify whether past fixes introduced regressions, reconcile every single finding across all 25 documents, compute final honest 4-dimensional coverage metrics, and produce the prioritized remediation roadmap.
- **Concrete Actions:**
  1. Cross-check all historical fixes in `docs/qa/*.md` against current `v0.4.3` code to verify no regressions returned and no fix introduced side effects (`D33`).
  2. Reconcile `MASTER_DEFECT_REGISTER.md` (deduplicate, verify severities `P0`–`P4` without inflation, verify every defect has root cause + evidence + regression test requirement).
  3. Reconcile `TEST_COVERAGE_MATRIX.md` and `BLOCKED_AND_UNTESTED_ITEMS.md`.
  4. Write `REGRESSION_FINDINGS.md` and `FINAL_AUDIT_REPORT.md` answering all **17 mandatory Part-9 executive questions**, plus a sequenced, dependency-aware Remediation Roadmap (for user approval AFTER the read-only audit).
- **Deliverables:** `REGRESSION_FINDINGS.md`, `FINAL_AUDIT_REPORT.md`, finalized `MASTER_DEFECT_REGISTER.md`, `TEST_COVERAGE_MATRIX.md`, `BLOCKED_AND_UNTESTED_ITEMS.md`.
- **Final Audit Review Gate:** RG-1..RG-7 + verify all 25 required audit documents exist, are non-empty, internally consistent, and `git status` confirms zero application code modifications.

---

## 6. 40-Domain & 25-Document Coverage Verification

| Audit Domains | Assigned Phases | Primary Findings Document(s) |
| --- | --- | --- |
| `D01` Security (1.1–1.7) | Phase 01 (+ cross-checks 02, 05, 06, 08, 11, 16) | `SECURITY_FINDINGS.md` |
| `D02` Identity & Accounts, `D03` Membership & Migration | Phase 02 | `IDENTITY_AND_MEMBERSHIP_FINDINGS.md` |
| `D04` Friends & Presence, `D05` Rooms & Squads | Phase 03, Phase 04 | `FRIENDS_AND_ROOMS_FINDINGS.md` |
| `D06` Voice, P2P & TURN | Phase 05 | `VOICE_FINDINGS.md` |
| `D07` Chat & Messaging | Phase 06 | `CHAT_FINDINGS.md` |
| `D08` Video Sync, `D09` Media Player | Phase 07 | `VIDEO_SYNC_FINDINGS.md`, `FUNCTIONAL_FINDINGS.md` |
| `D10` Data Integrity, `D12` Storage & FS | Phase 08 | `DATA_AND_STORAGE_FINDINGS.md` |
| `D11` Cache, `D22` Settings | Phase 09 | `CACHE_AND_PERSISTENCE_FINDINGS.md` |
| `D13` Lifecycle, `D25` Install/Update, `D26` Error Reporting | Phase 10, Phase 16 | `LIFECYCLE_AND_RECOVERY_FINDINGS.md` |
| `D14` Network & Backend | Phase 11 | `NETWORK_AND_BACKEND_FINDINGS.md` |
| `D15` Notifications, `D16` SFX, `D24` Compat, `D38`–`D40` | Phase 00, 12, 17 | `FUNCTIONAL_FINDINGS.md` |
| `D17`–`D21`, `D27`–`D28`, `D36` Visual/UX/Resp/A11y/i18n | Phase 13, Phase 14 | `VISUAL_AND_UX_FINDINGS.md` |
| `D23` Performance, `D30` Long-Run Reliability | Phase 15 | `PERFORMANCE_FINDINGS.md` |
| `D29` Concurrency, `D31` Failure Injection, `D32` Integration, `D34` Arch, `D37` Chaos | Phase 18, Phase 19 | `INTEGRATION_FINDINGS.md` |
| `D33` Regression, `D35` Test Infrastructure | Phase 01, Phase 20 | `REGRESSION_FINDINGS.md`, `FINAL_AUDIT_REPORT.md` |

---

## 7. Approved 4-Batch Execution Structure & Ready-to-Use `/goal` Commands

The audit runs in **4 reviewable batches** so you can inspect findings, evidence, and defect counts between batches before proceeding.

### Approved Runtime & Scope Decisions
- **Visual & Responsive Testing (`Batch 3` — Phases 13–14):** Approved to run the local Vite dev/preview server and capture real browser screenshots across all 7 resolutions (`800×600` through `2560×1440`) and component states without touching real user data or installed binaries. Any Windows WebView2/HWND-specific behavior not reproducible in browser preview is transparently marked `PARTIAL`/`BLOCKED`.
- **Membership, Licensing & Legacy Migration (`Batch 1` — Phase 02):** Audit all 5 implemented surfaces (`v1 → v2` Ed25519 identity migration, Google/Discord OAuth account linking & cloud vault recovery, `VERIFIED_WATCHER_IDS` badge trust model, `SquadDO`/Watch-Together session membership, and legacy preference/`.epilodbackup` migrations). Mark commercial paid licensing/subscription checks as `N/A (Not Implemented in v0.4.3)` and include a concise **Future Membership Security & Migration Readiness Checklist** inside `IDENTITY_AND_MEMBERSHIP_FINDINGS.md`.

### Batch Overview
| Batch | Phases Included | Focus | Batch Checkpoint Deliverables |
| --- | --- | --- | --- |
| **Batch 1** | `Phase 00` – `Phase 04` | Deep Inventory, Test Infra, Security (1.1–1.7), Identity/OAuth/Migration, Friends/Presence, Rooms/Squads | `COMPLETE_FEATURE_INVENTORY.md`, `COMPLETE_ARCHITECTURE_MAP.md`, `COMPONENT_DEPENDENCY_MAP.md`, `AUDIT_TAXONOMY.md`, `TEST_COVERAGE_MATRIX.md`, `TEST_SCENARIO_CATALOG.md`, `SECURITY_FINDINGS.md`, `IDENTITY_AND_MEMBERSHIP_FINDINGS.md`, `FRIENDS_AND_ROOMS_FINDINGS.md`, `MASTER_DEFECT_REGISTER.md`, `BLOCKED_AND_UNTESTED_ITEMS.md`, `PHASE_PROGRESS_LEDGER.md` |
| **Batch 2** | `Phase 05` – `Phase 10` | Voice/P2P/TURN, Chat/DMs, Video Sync & `mpv`, Data Integrity & Storage, Cache & Settings, Lifecycle/Crash/Error Reporting | `VOICE_FINDINGS.md`, `CHAT_FINDINGS.md`, `VIDEO_SYNC_FINDINGS.md`, `DATA_AND_STORAGE_FINDINGS.md`, `CACHE_AND_PERSISTENCE_FINDINGS.md`, `LIFECYCLE_AND_RECOVERY_FINDINGS.md`, `FUNCTIONAL_FINDINGS.md` (partial) |
| **Batch 3** | `Phase 11` – `Phase 15` | Worker/DO Network, Notifications & SFX, Animations & Visual UI (screenshots), Responsiveness (7 viewports) & A11y/i18n, Performance & Long-Run | `NETWORK_AND_BACKEND_FINDINGS.md`, `VISUAL_AND_UX_FINDINGS.md`, `PERFORMANCE_FINDINGS.md`, `FUNCTIONAL_FINDINGS.md` (updated), `evidence/screenshots/` |
| **Batch 4** | `Phase 16` – `Phase 20` | Installer & Updater, Compatibility & Prod Readiness, Concurrency & Integration, Failure Injection & Chaos (A–D), Regression & Final Executive Report | `INTEGRATION_FINDINGS.md`, `REGRESSION_FINDINGS.md`, `FINAL_AUDIT_REPORT.md` (all 17 executive answers + prioritized remediation roadmap), finalized 25-doc package |

---

### Copy-Paste `/goal` Prompts (Run One Batch at a Time)

#### Batch 1 (`Phase 00` – `Phase 04`)
```text
/goal Execute Batch 1 (Phase 00 through Phase 04) of the Epilod Party Master Audit strictly following docs/audits/master-audit/MASTER_AUDIT_GOAL_PLAN.md in READ-ONLY mode. Never modify application source code, configs, real user data, production Workers, secrets, or the frozen installer (enforce the Section 4.1 baseline snapshot in RG-1). Complete every deliverable for Phases 00-04 (including Phase 02's 5 implemented migration/entitlement surfaces plus the Future Paid Membership Security Readiness Checklist), run all safe test suites and save raw outputs in docs/audits/master-audit/evidence/test-logs/, update MASTER_DEFECT_REGISTER.md, TEST_COVERAGE_MATRIX.md, and BLOCKED_AND_UNTESTED_ITEMS.md, and pass all 7 Review Gate checks (RG-1..RG-7) in PHASE_PROGRESS_LEDGER.md for every phase. Stop after Phase 04 and present a Batch 1 Review Summary before Batch 2.
```

#### Batch 2 (`Phase 05` – `Phase 10`)
```text
/goal Resume the Epilod Party Master Audit at Batch 2 (Phase 05 through Phase 10) strictly following docs/audits/master-audit/MASTER_AUDIT_GOAL_PLAN.md in READ-ONLY mode. First read PHASE_PROGRESS_LEDGER.md, MASTER_DEFECT_REGISTER.md, TEST_COVERAGE_MATRIX.md, and BLOCKED_AND_UNTESTED_ITEMS.md for full continuity. Never modify application source code, configs, real user data, production Workers, secrets, or the frozen installer (enforce the Section 4.1 baseline snapshot in RG-1). Apply all 6 verification layers across Voice/P2P/TURN, Chat/DMs, Video Sync/mpv, Data/Storage, Cache/Settings, and Lifecycle/Recovery. Save raw logs in docs/audits/master-audit/evidence/, never mark mock TURN or static review as live PASS, pass RG-1..RG-7 for every phase in PHASE_PROGRESS_LEDGER.md, and stop after Phase 10 with a Batch 2 Review Summary.
```

#### Batch 3 (`Phase 11` – `Phase 15`)
```text
/goal Resume the Epilod Party Master Audit at Batch 3 (Phase 11 through Phase 15) strictly following docs/audits/master-audit/MASTER_AUDIT_GOAL_PLAN.md in READ-ONLY mode. First read PHASE_PROGRESS_LEDGER.md, MASTER_DEFECT_REGISTER.md, TEST_COVERAGE_MATRIX.md, and BLOCKED_AND_UNTESTED_ITEMS.md for full continuity. Never modify application source code, configs, real user data, production Workers, secrets, or the frozen installer (enforce the Section 4.1 baseline snapshot in RG-1). Audit Backend/Worker, Notifications/SFX, Visual UI/Animations/UX, Responsiveness/A11y/i18n, and Performance/Long-Run. Run local Vite preview to capture real screenshots in docs/audits/master-audit/evidence/screenshots/ across screens, component states, and all 7 viewports (800x600 to 2560x1440). Pass RG-1..RG-7 for every phase and stop after Phase 15 with a Batch 3 Review Summary.
```

#### Batch 4 (`Phase 16` – `Phase 20`)
```text
/goal Resume the Epilod Party Master Audit at Batch 4 (Phase 16 through Phase 20) strictly following docs/audits/master-audit/MASTER_AUDIT_GOAL_PLAN.md in READ-ONLY mode. First read PHASE_PROGRESS_LEDGER.md, MASTER_DEFECT_REGISTER.md, TEST_COVERAGE_MATRIX.md, and BLOCKED_AND_UNTESTED_ITEMS.md for full continuity. Never modify application source code, configs, real user data, production Workers, secrets, or the frozen installer (enforce the Section 4.1 baseline snapshot in RG-1). Audit Installer/Updater, Compatibility/Prod Readiness, Concurrency/Integration (all 21+ pairs), Failure Injection/Chaos Scenarios A-D, and Regression. Reconcile all 25 audit documents, pass RG-1..RG-7 for every phase and the Final Audit Review Gate, and deliver FINAL_AUDIT_REPORT.md answering all 17 executive questions plus a prioritized remediation roadmap.
```
