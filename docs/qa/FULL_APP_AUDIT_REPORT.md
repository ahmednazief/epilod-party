# Epilod Party — Full Application QA, Bug-Hunt & Efficiency Audit Report

**Audit Date:** 2026-12-12  
**Plan Reference:** `full_app_qa_plan.md` (Phases 1–8) & `qa_remediation_plan.md`  
**Scope:** End-to-end reliability, episode-switch convergence, identity/persistence safety, friends/Watched Together integrity, chat & voice notes, server/network efficiency, update lifecycle, and UI sweeps.

---

## 1. Executive Summary & Verification Matrix

| Suite | Command | Result | Notes |
|---|---|---|---|
| TypeScript | `npx tsc --noEmit` | **PASS** (exit 0) | Post-final-edit |
| Frontend & Harness | `node --test tests/*.test.ts` | **PASS (233 / 233)** | Includes `persistenceAndIdentity.test.ts`, `episodeSwitchHarness.test.ts`, `friendsAndDm.test.ts`, `chat.test.ts`, `syncAndPlaylist.test.ts`, `menuIconsAndSubmenus.test.ts` |
| Cloudflare Worker | `npm --prefix server/epilod-sync test` | **PASS (70 / 70)** | 4 test files (`diag`, `room`, `reliability`, `security`), including voice-note 180k b64 & 30-min TTL test |
| Rust Core (`epilod-core`) | `cargo test -p epilod-core --quiet` | **PASS (245 + 1)** | 0 failed, 0 ignored (no Rust files edited after this run) |
| Rust Installer Core | `cargo test -p epilod-installer-core --quiet` | **PASS (31 / 31)** | Junction/reparse-point & pipe sandboxing |
| Rust Tauri App (`epilod_party_lib`) | `cargo test --manifest-path src-tauri/Cargo.toml --lib --quiet` | **PASS (231 / 234)** | 231 passed, 0 failed, **3 ignored** (run standalone; see Phase 6 for exact ignored test names) |

---

## 2. Confirmed Bugs Fixed & Regressions Added

### Bug 1 (P1) — Simultaneous Episode Switch Permanent Divergence
- **Location:** `src/lib/autoNext.ts` (`resolveFollowPartyEpisode`)
- **Root Cause:** When two non-controller clients switched episodes within `LOCAL_SWITCH_GRACE_MS` (`5000 ms`) of each other (e.g., Alice -> Ep 2 at `t=100ms`, Bob -> Ep 3 at `t=250ms`), `withinLocalGrace` returned `{ action: "noop", nextPeerFile: peerFile }`. Recording `peerFile` as `previousPeerFile` while ignoring it caused `peerFile === input.previousPeerFile` to return `noop` permanently once the 5-second grace window expired, leaving the room stuck on different episodes. Furthermore, without a deterministic tie-breaker, simultaneous non-controller switches could swap episodes back and forth.
- **Fix:**
  1. Return `nextPeerFile: input.previousPeerFile` while `withinLocalGrace` is active so deferred peer switches are re-evaluated after local grace expires.
  2. Added a deterministic tie-breaker when `!input.hasControllers` and the local client has a recent `manual`/`autoNext` switch within `RECENT_EPISODE_GUARD_MS`: the higher `playlistIndex` holds (`noop`) while the lower index yields and follows.
- **Verification:** `tests/episodeSwitchHarness.test.ts` — Test `Phase 1 (1.2)` (reproduced failure before fix, passes after fix) plus `1.1`, `1.3`, `1.4`, `1.5`, `1.6`, `1.7`, `1.8` (**6/6 passed**).

### Bug 2 (P2) — Silent Fresh-Identity Minting & Swallowed DPAPI Vault Read Errors
- **Locations:** `src-tauri/src/presence.rs` (`PublicIdentityDto`), `src/lib/presence.ts` (`WatcherIdentity`, `initWatcherIdentity`), `src/App.tsx`
- **Root Cause:** Fresh identity creation and DPAPI vault read/decryption errors were indistinguishable from normal startup in the UI, risking silent identity resets without notifying the user.
- **Fix:** Propagated `newly_created` / `newlyCreated` from Rust DPAPI vault loading to `App.tsx`, displaying a non-blocking `identity:fresh-install` notice on unlinked fresh installs and an `identity:vault-error` warning toast when DPAPI vault decryption/reading fails.
- **Verification:** `tests/persistenceAndIdentity.test.ts` (**3/3 passed**) and `cargo test --manifest-path src-tauri/Cargo.toml --lib presence` (**8/8 passed**).

### Bug 3 (P3) — Raw Inline SVG in WatchTogetherCard
- **Locations:** `src/components/ui/WatchTogetherCard.tsx`, `src/components/ui/AppIcons.tsx`
- **Fix:** Extracted the inline `<svg>` celebration star into `AppCelebrationStarIcon` in `AppIcons.tsx` to preserve the zero-raw-SVG UI invariant.
- **Verification:** `tests/menuIconsAndSubmenus.test.ts` (**11/11 passed**).

### Improvement (Phase 5 & 8 Hardening)
- **`filterWatchedTogetherSuggestions`** (`src/lib/watchTogether.ts`, `src/components/FriendsDrawer.tsx`): extracted from `FriendsDrawer.tsx` into a pure unit-tested function.
- **Empty `ready.friends` Guard (`5.6`)** (`src/store/useFriendsStore.ts`): added `consecutiveEmptyReadyCount` so a single anomalous `friends: []` payload does not wipe `friends` or `ep.friendsCache.v1`; a second consecutive `friends: []` authoritatively clears the list, and any non-empty `friends` resets the counter.
- **`GlassHoverTip` Placement Math & Native `title=` Cleanup (`8.1`)** (`src/components/ui/GlassHoverTip.tsx`, `src/components/ChatSidebar.tsx`, `src/components/EpisodesPanel.tsx`): extracted `computeGlassHoverTipCoords` & `computeGlassHoverTipNudgeX` with runtime unit tests, and converted interactive `Save`/`Send`, `Retry`/`Sync…`, and `Mark as watched` buttons from native `title=` to `<GlassHoverTip>`.

---

## 3. Phase-by-Phase Test Coverage & Status

### Phase 1 — Multi-Client Episode-Switch Harness (`tests/episodeSwitchHarness.test.ts`, `tests/autoNext.test.ts`, `tests/mediaLifecycleRegression.test.ts`)
| ID | Scenario | Status | Evidence |
|---|---|---|---|
| 1.1, 1.3 | 2-client switch under 0/300/1500ms latency | **PASS (tested)** | `tests/episodeSwitchHarness.test.ts` — converges in `<= 1` load per client |
| 1.2 | Simultaneous switch (Alice->Ep2, Bob->Ep3 within 150ms) | **PASS (tested)** | Fixed in `resolveFollowPartyEpisode`; converges deterministically |
| 1.4 | Peer drop & reconnect during `loadInFlight` | **PASS (tested)** | No snap-back to stale episode |
| 1.5 | Rapid 10× next-episode burst | **PASS (tested)** | Settles on Ep 10 cleanly |
| 1.6, 1.8 | Skipped async `introCancelDetect` on `!loaded` & suppressed redundant switch toasts | **PASS (tested)** | Verified in `tests/episodeSwitchHarness.test.ts` |
| 1.7 | EOF `canTriggerAutoNextOnEof` deduplication + `resolveEpisodeLoadSyncPlan` | **PASS (tested)** | First arriver resets playhead to 0; follower joins live peer |

### Phase 2 — Server & Network Efficiency Audit
| Component | Configured Constant / Mechanism | Measured / Verified Behavior | Source / Test Reference |
|---|---|---|---|
| Room WebSocket Keepalive | `WebSocketRequestResponsePair("ping", "pong")`, `RATE_LIMITS.ping = 6 / 10s` | **Configured** (`0` Worker compute on edge ping/pong) | `server/epilod-sync/src/room.js` |
| Presence WebSocket Keepalive | `PRESENCE_PING_INTERVAL = 10s`, `PRESENCE_PONG_DEADLINE = 12s` | **Configured** (`6` pings/min) | `src-tauri/src/presence.rs` |
| Presence Reconnect Backoff | `jittered_backoff_duration` (`2s..30s`, `120s` quota-limited, `±25%` jitter) | **PASS (tested & measured)**: `net07_jittered_backoff_duration_stays_within_bounds` + `tests/syncAndPlaylist.test.ts` (`<= 6` attempts in first 60s under min 0.75× jitter) | `src-tauri/src/presence.rs`, `tests/syncAndPlaylist.test.ts` |
| Relative Seek Coalescing | `SeekAccumulator(450)` + `shouldAcceptMpvTimeEvent` | **PASS (measured)**: 20 rapid seek steps in 400ms coalesce into single target `200`; stale seq `1 < 3` rejected | `src/lib/seekCoalesce.ts`, `tests/syncAndPlaylist.test.ts` |
| Room & DM Payload Caps | `MAX_MESSAGE_BYTES = 4096`, `MAX_DM_MEDIA_B64_LEN = 180_000`, `VOICE_MEDIA_TTL_MS = 30 * 60_000`, `MEDIA_MIN_RATE_LIMIT = 5/min` | **PASS (tested)** on DM voice media (`180,001` rejected, `31 min` purged, 6th send in 1 min rejected as `rateLimited`) | `server/epilod-sync/src/presence.js`, `test/reliability.test.js` |
| Frontend `setInterval` Cleanup | All 16 `src/` files with `setInterval(` | **PASS (tested)**: per-file invariant in `tests/syncAndPlaylist.test.ts` proves `clearInterval >= setInterval` in every file | `src/`, `tests/syncAndPlaylist.test.ts` |

### Phase 3 — Persistence, Identity & Isolation (`tests/persistenceAndIdentity.test.ts`, `presence` Rust tests)
- **PASS (tested):**
  - `Phase 3 (3.1, 3.7, 3.8)`: corrupt JSON in persisted `ep.*` keys falls back safely; `QuotaExceededError` handled cleanly.
  - `Phase 3 (3.3, 3.5)`: DPAPI vault restores identity after WebView `localStorage` wipe and surfaces fresh-install / vault-error states without silent overwrite (`cargo test --lib presence`: 8/8 passed).
  - `Phase 3 (3.11)`: installer E2E tests use `TestSandboxIntegrator` and never touch real shortcuts.
  - `MonitorFromWindow` / `GetMonitorInfoW` monitor bounds clamping verified in `src-tauri/src/lib.rs` (**SOURCE-REVIEWED**).
- **BLOCKED — needs owner:** Multi-account Windows user profile switch (requires 2nd Windows user session).

### Phase 4 — Chat & Voice Notes
- **PASS (tested):**
  - **4.1–4.12:** `tests/chat.test.ts` (**13/13 passed**) verifies idempotent `appendLocalMessage`/`receiveRemoteMessage` deduplication, `applyMessageDelete` winning over late edit races, `formatChatDayLabel` (`Today` / `Yesterday` / older), RTL Arabic text with `parseChatTokens`, 5-minute edit window, reactions, and image cache cleanup.
  - **4.16–4.20:** `server/epilod-sync/test/reliability.test.js` (**70/70** Worker tests) proves `sendDirectMedia` (`kind: "voice"`) rejects `dataB64.length > 180_000`, queues valid offline voice notes, delivers fresh notes on `ready`, purges `> 30 min` (`VOICE_MEDIA_TTL_MS`) notes, and enforces the `5/min` rate limit (`reason: "rateLimited"` on the 6th voice note); `dm_extras::tests::dm_media_cache_ttl_expiration` (**3/3** passed) verifies Rust local cache TTL expiry.
- **BLOCKED — needs owner:** **4.13–4.15** (live microphone capture & WebView2 `MediaRecorder` / WASAPI voice-note recording).

### Phase 5 — Friends, Requests, Blocking & Watched Together (`tests/friendsAndDm.test.ts`)
- **PASS (tested — 10/10):**
  - **5.2:** Crossing friend requests & `friendAccepted` reconciliation clears pending request state.
  - **5.4, 5.10:** `removedPeerIds` read-only chat retention & `ep.friendsCacheOwner.v1` cross-account cache isolation.
  - **5.6:** `handlePresenceReady` with omitted `friends` OR a single anomalous `friends: []` preserves `state.friends` and `ep.friendsCache.v1` (second consecutive `friends: []` authoritatively clears).
  - **5.11:** `filterWatchedTogetherSuggestions` excludes friends (by `watcherId` and `username`), blocked users, and incoming requests, and deduplicates by username keeping latest `lastSeenAt`.
  - **5.12:** `recordCoWatchTick`, `reconcileWatchTogetherStats`, and `formatWatchTogetherDuration` accumulate co-watch time, increment `sessionsCount` across session gaps, and adopt higher verified peer totals.

### Phase 6 — Voice Transport & Failover
- **PASS (automated):**
  - `epilod-core`: **245 + 1** passed.
  - `epilod_party_lib`: **231 passed, 0 failed, 3 ignored**, including:
    - `asymmetric_outbound_udp_blackhole_demotes_to_turn_within_2s`
    - `direct_path_recovers_after_asymmetric_blackhole_is_removed`
    - `turn_udp_blackhole_triggers_tls_fallback_diagnostics_within_3s`
    - `inbound_turn_channel_data_does_not_mask_outbound_udp_blackhole`
    - `turn_udp_to_tls_media_failover_measures_all_stages_without_duplicates`
    - `rebind_discovery_bypasses_15s_beacon_gate_and_isolates_ipv6_generation`
  - **3 Ignored Rust Tests (explicitly documented):**
    1. `p2p::tests::two_peer_voice_15min_soak_test` (`#[ignore = "15-minute long-running voice soak test; run explicitly with --ignored"]`)
    2. `p2p::tests::voice_60min_multi_peer_stress_test` (`#[ignore = "60-minute continuous multi-peer voice reliability stress test; run explicitly with --ignored"]`)
    3. `subtitles::tests::live_search_and_download_movie_and_series_subtitles` (`#[ignore = "live network smoke test for Stremio OpenSubtitles v3 pipeline"]`)
- **BLOCKED — needs owner:** Live 2-device cross-NAT / cellular-hotspot P2P <-> Cloudflare TURN failover verification.

### Phase 7 — Update & Installer Lifecycle
- **PASS (tested):** `epilod-installer-core` (**31/31 passed**), validating junction/reparse-point safety and pipe sandboxing without touching any live install directory, shortcuts, or registry keys.

### Phase 8 — UI Consistency Sweeps (`tests/menuIconsAndSubmenus.test.ts`, `tests/uxAndBundle.test.ts`)
- **PASS (tested — 11/11 + 30/30):**
  - **8.1:** Runtime unit tests of `computeGlassHoverTipCoords` & `computeGlassHoverTipNudgeX` verify default `"top"` placement, top-edge flip (`r.top < 26`), and left/right viewport clamping (`nudgeX`); only `TitleBar.tsx` (top window edge) sets `placement="bottom"`, and interactive `Save`/`Send`, `Retry`/`Sync…`, and `Mark as watched` buttons use `<GlassHoverTip>` instead of native `title=`.
  - **8.2:** `FriendsDrawer.tsx` peer menu uses 3 distinct icons: `<AppTrashIcon />` (`Clear chat`), `<AppUserRemoveIcon />` (`Remove friend`), and `<AppShieldBlockIcon />` (`Block user`).
  - **8.3:** Both `ChatSidebar.tsx` and `FriendsDrawer.tsx` render `formatChatDayLabel(dayGroup.dayTimestampMs)` inside `.ep-chat-day-pill`, backed in `src/styles/globals.css` by `rgba(18, 16, 28, 0.72)` and `backdrop-filter: blur(14px) saturate(160%)`.

---

## Addendum — Phase 6 Video Engine UX Closure (2027-01-01)

**Status:** **`CLOSED`** *(all actionable local code findings resolved or verified obsolete; original historical findings above preserved unchanged).*

- **Resolved code findings (Batch 1 + Batch 2):**
  - `tests/updaterUi.test.ts`: Updated stale startup-check assertion to reflect global startup update checking in `src/App.tsx`.
  - **P1-1** (`src/components/WatchRoom.tsx:2811–2822`): Replaced raw `el.getBoundingClientRect()` passed to `mpvResize` with `measurePhysicalRect(el)` and kept `viewportTrackerRef.current.planResize(r)` synchronized. *(Remaining `getBoundingClientRect()` calls at `2250–2251` compute dimensionless margin ratios only.)*
  - **P1-2** (`src/components/WatchRoom.tsx:4559–4563`): Routed error-path `mpvStop()` through `enqueueMpvLifecycle(...)` with an active/started session guard so a delayed stop cannot kill a newer `mpvStart()`.
  - **P2-6** (`src/components/WatchRoom.tsx:2610–2660`): Tracked `lifecycleGen` and `backendLoadDispatched` in `loadP2pStreamIntoMpv` and called `failPreDispatchLoad()` on pre-dispatch failures only.
  - **P1-3 cleanup** (`src-tauri/src/mpv/hwnd.rs`): Confirmed obsolete `ScopedDc` and `ScopedGdiObj` structs are removed (zero `dead_code` warnings).
  - Remaining Phase 6 findings (`P1-5, P1-6, P1-7, P2-1, P2-2, P2-4, P2-7, P2-8, P3-2, P3-3`) verified green.
- **Automated verification results (`EXIT=0` for all):**
  - `npm test`: **`421/421` PASS** (`tests/*.test.ts`: `346/346`, `src/lib/*.test.mjs`: `75/75`)
  - `npx tsc --noEmit`: **PASS**
  - `node --test tests/phase6VideoEngineUx.test.ts`: **`7/7` PASS**
  - `cargo test -p epilod-party --lib mpv:: --quiet`: **`21/21` PASS** (`0` warnings)
  - `cargo test -p epilod-party --lib thumbnails:: --quiet`: **`8/8` PASS** (`0` warnings)
  - `cargo clippy -p epilod-party --all-targets -- -D warnings`: **PASS** (`0` warnings, `0` errors)
- **Remaining external validation limitations (not open local code defects):**
  - Live 2-device cross-NAT / WAN / CGNAT failover verification.
  - Real multi-monitor / multi-device fractional DPI visual validation.
