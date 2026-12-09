# Epilod Party — Persistence, Cache & User Preference Reliability Audit

**Date:** 2026-12-09  
**Scope:** Application-wide persistence, caching, state hydration, multi-user/multi-room scoping, and save/restore reliability (Phase 1 Read-Only Audit).  
**Verification Basis:** Source-level static verification across frontend TypeScript/Zustand stores, Tauri/Rust subsystems, and Cloudflare Worker Durable Objects. (Live Windows desktop restart & runtime `mpv`/WASAPI verification marked as requiring native Windows runtime execution.)

---

## 1. Complete Persistence Inventory

| Setting / State | Current Owner | Storage Location | Persistence Scope | Restore Mechanism | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Cryptographic Identity (`watcherId`, `ed25519` seed, `inviteCap`, `friendTag`) | `presence.rs` / `presence.ts` | Windows DPAPI vault + `localStorage["ep.watcherIdentity.v1"]` | Account / Device | `load_or_create_dpapi_identity` on startup | **OK** |
| Display Name (`username`) & Avatar (`avatarId`) | `useAppStore.ts` | `localStorage["ep.username"]`, `["ep.avatarId"]`, `userdata/settings.json` | Global / Account | `readInitialUsername()`, `readStorage("ep.avatarId")` | **OK** |
| Friends, Blocked Users, Outbound Requests, DM History | `PresenceDO` (`presence.js`) + `chat_history.rs` | Cloudflare DO SQLite + `userdata/chats/` + `ep.friendsCache.v1` | Account (`watcherId`) | `ready` WS payload + `loadDmHistoryPage` | **OK** |
| Room Password (`serverPassword`) | `useAppStore.ts` | RAM only | Session (ephemeral) | Intentionally cleared on leave/restart | **OK (Intentional)** |
| Player Volume, Muted, Dialogue Boost | `usePlayerStore.ts` | `localStorage["ep.player.volume"]`, `["ep.player.muted"]`, `["ep.dialogueBoost"]` | Global / Device | Read on store init; pushed to `mpv` at `WatchRoom.tsx:1331-1334` | **OK** |
| Player Aspect Mode (`aspectMode`) | `usePlayerStore.ts` | `localStorage["ep.player.aspectMode"]` | Global / Device | Read on store init; **NOT pushed to `mpv` on `mpvStart`** | **DEFECT (P2)** |
| Player Paused, Speed, Looping, Tracks | `usePlayerStore.ts` | RAM only | Per-file session | Intentionally reset in `resetForNewFile()` | **OK (Intentional)** |
| Per-Media Audio Delay | `audioDelay.ts` | `localStorage["ep.audioDelay.v1"]` | Per-media key | Loaded on media load | **OK** |
| Voice Global Config (devices, PTT, hotkeys, noise/AEC, masterVolume) | `useVoiceStore.ts` | `localStorage["ep.voice.*"]` + `userdata/settings.json` | Global / Device | Read on store init; pushed via `voiceSetConfig` at `WatchRoom.tsx:3849` | **OK** |
| Voice Per-Peer Volume & Mute (`peerOverrides`) | `useVoiceStore.ts` + `voice.rs` | `localStorage["ep.voice.peerVolumes"]` | **Keyed by mutable `username`!** | Read on init; synced at `WatchRoom.tsx:3850` | **DEFECT (P1)** |
| Notification Preferences (`enabled`, categories, `windowsDesktop`, `notificationSounds`) | `useNotificationPrefsStore.ts` | `localStorage["ep.notificationPrefs.v1"]` | Global / Device | Read on init; pushed to Rust at `App.tsx:414` | **SPLIT-BRAIN (P2)** |
| Legacy DM / Invite Mute Flags (`dmMuted`, `invitesMuted`) | `useFriendsStore.ts`, `useRecentWatchersStore.ts` | `localStorage["ep.dmMuted"]`, `["ep.mutePartyInvites"]` | Global / Device | Read independently from `useNotificationPrefsStore` | **DEFECT (P2)** |
| Subtitle `bold` (`ep.subBold`) | `useSubtitleStore.ts` | `localStorage["ep.subBold"]` | Global / Device | `readBoldStorage()` | **OK** |
| Subtitle Font, Size, Color, Border, Pos, ASS Override, Encoding | `useSubtitleStore.ts` | **RAM only (unpersisted!)** | Should be Global | Resets to defaults on every app restart | **DEFECT (P1)** |
| Subtitle Delay (`delaySecs`) | `useSubtitleStore.ts` | RAM only | Per-file session | Intentionally resets per video | **OK (Intentional)** |
| Per-Series Track / Subtitle Prefs & Source Alignment | `useSeriesProgressStore.ts`, `sourceAlignment.ts` | `localStorage` + `userdata/prefs.json` | Per-series / media | Loaded on series/file match | **OK** |
| Appearance (Play Bar layout/opacity, Reduced Motion, Low Power, Chat Edge/Peeks, SFX) | `useAppStore.ts` | `localStorage["ep.*"]` + `userdata/settings.json` | Global / Device | Read on store init | **OK** |
| Keyboard Shortcuts (Global Shortcuts enabled) | `useAppStore.ts` | `localStorage["ep.globalShortcuts"]` | Global / Device | Read on init + applied via Rust | **OK** |
| Mini Mode & Window Dimensions/Position | `useAppStore.ts` / `lib.rs` | RAM only | Session | Ephemeral by design | **OK (Intentional)** |
| Media Poster Cache (`ep.mediaPosters.v1`) | `mediaPoster.ts` | `localStorage` | Device cache (14d hit / 24h miss, max 80) | TTL checked in `getCachedMediaPoster` | **OK** |
| Userdata Disk Backup Sync (`settings.json`, `progress.json`, `rooms.json`, etc.) | `dataBackup.ts` + `storage.rs` | `%APPDATA%\Epilod Party\userdata\*.json` | Device backup | `bootstrapUserdataStorage()` on startup; `1200ms` debounced write | **DEFECT (P2 - no close flush)** |

---

## 2. Confirmed Defects

### [P1] Per-Peer Voice Volume & Mute Overrides Are Keyed by Mutable Display Name Instead of `watcherId`
- **File / Line:** [useVoiceStore.ts:495-517](file:///d:/My%20Projects/Applications/Epilod-Party/src/store/useVoiceStore.ts#L495-L517), [voice.rs:1444](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/voice.rs#L1444)
- **Reproduction:** Set a friend's voice volume to `40%` (or mute them). Have that friend change their display name, or join another room with a different user who happens to have the same display name.
- **Expected:** Per-peer volume and mute overrides follow the friend across display-name changes and never collide with another user sharing the same name.
- **Actual:** `ep.voice.peerVolumes` keys entries by `username.trim().toLowerCase()`. Renaming loses the override; duplicate names across rooms collide.
- **Root Cause:** Historical keying before `peerWatcherIds` was tracked in `useAppStore`.
- **Affects:** New and existing users (no permanent data loss, but preference loss/collision).
- **Minimal Fix:** Key new/updated overrides in `ep.voice.peerVolumes` by `watcherId` (when resolved via `peerWatcherIds` / `friends`), while keeping backward-compatible fallback lookup for legacy username-keyed entries, and resolve `watcherId -> active room username` when syncing to Rust `voiceSetPeerVolume`.

---

### [P1] Subtitle Appearance Preferences Reset on Every Restart (Only `bold` Persists)
- **File / Line:** [useSubtitleStore.ts:246-280](file:///d:/My%20Projects/Applications/Epilod-Party/src/store/useSubtitleStore.ts#L246-L280)
- **Reproduction:** Open a video, change subtitle font size (e.g. `56`), color (`Warm Gold`), border size, vertical position (`pos`), `overrideAssStyle`, or `encodingHint`, then restart Epilod Party.
- **Expected:** Subtitle styling and encoding preferences survive restarts just like `bold` (`ep.subBold`).
- **Actual:** Every field except `bold` resets to hardcoded defaults (`font: "Noto Sans Arabic"`, `fontSize: 44`, `color: "#FFFFFF"`, `borderSize: 2.5`, `pos: 95`, `overrideAssStyle: false`, `encodingHint: "auto"`).
- **Root Cause:** Only `ep.subBold` was wired to `localStorage`; the remaining styling setters only update Zustand RAM state.
- **Affects:** All users.
- **Minimal Fix:** Persist `ep.subStyle.v1` in `localStorage` inside `useSubtitleStore.ts` with strict clamping/validation on hydrate while preserving `ep.subBold`.

---

### [P2] Legacy `dmMuted` / `invitesMuted` Flags Out of Sync with `useNotificationPrefsStore`
- **File / Line:** [useFriendsStore.ts:188-200](file:///d:/My%20Projects/Applications/Epilod-Party/src/store/useFriendsStore.ts#L188-L200), [useRecentWatchersStore.ts:281-287](file:///d:/My%20Projects/Applications/Epilod-Party/src/store/useRecentWatchersStore.ts#L281-L287), [useNotificationPrefsStore.ts:15-26](file:///d:/My%20Projects/Applications/Epilod-Party/src/store/useNotificationPrefsStore.ts#L15-L26)
- **Reproduction:** Mute invites or DM chimes from `FriendsDrawer` / `HomeScreen` (`ep.mutePartyInvites` / `ep.dmMuted`), then re-enable `Party Invitations` or `Direct Messages` in `Settings -> Notifications`.
- **Expected:** Settings -> Notifications and quick mute toggles share one consistent state.
- **Actual:** `useRecentWatchersStore.invitesMuted` and `useFriendsStore.dmMuted` remain `true`, silently blocking notifications even after enabling them in `Settings -> Notifications`.
- **Root Cause:** `useNotificationPrefsStore` only read legacy flags on first-time init; neither store kept the other in sync.
- **Affects:** Existing users who used legacy mute toggles, and anyone using both UIs.
- **Minimal Fix:** Sync `useNotificationPrefsStore.setPref` / `resetDefaults` with `useFriendsStore.setDmMuted` (`directMessages`) and `useRecentWatchersStore.setInvitesMuted` (`partyInvitations`), and vice versa.

---

### [P2] Restored `player.aspectMode` Never Applied to `mpv` on Media Start
- **File / Line:** [WatchRoom.tsx:1330-1337](file:///d:/My%20Projects/Applications/Epilod-Party/src/components/WatchRoom.tsx#L1330-L1337), [usePlayerStore.ts:108-114](file:///d:/My%20Projects/Applications/Epilod-Party/src/store/usePlayerStore.ts#L108-L114)
- **Reproduction:** Change Aspect Mode to `16:9` or `fill`, restart the app, and load a video.
- **Expected:** `mpv` starts with the restored `aspectMode`.
- **Actual:** `WatchRoom.tsx:1331-1334` pushes `volume`, `muted`, and `dialogueBoost` to `mpv` on start, but omits `mpvSetAspectMode(playerNow.aspectMode)`. UI shows `16:9` while `mpv` renders `auto`.
- **Minimal Fix:** Call `mpvSetAspectMode(playerNow.aspectMode)` during `mpvStart` initialization when `playerNow.aspectMode !== "auto"`.

---

### [P2] Debounced `scheduleUserdataSync` (`1200ms`) Not Flushed on Window Unload
- **File / Line:** [dataBackup.ts:665-674](file:///d:/My%20Projects/Applications/Epilod-Party/src/lib/dataBackup.ts#L665-L674)
- **Reproduction:** Change a setting or playback progress and close the app within `1200ms`.
- **Expected:** Pending userdata domain sync flushes before exit.
- **Actual:** `syncTimer` is cancelled when the WebView unloads, leaving `userdata/settings.json` / `progress.json` up to 1.2s behind `localStorage`.
- **Minimal Fix:** Register a `pagehide` / `beforeunload` listener in `dataBackup.ts` that clears `syncTimer` and triggers `syncAllUserdataDomainsNow()` immediately when pending.

---

## 3. Prioritized Test Matrix & Verification Status

| Area | What Must Be Tested | Current Test Status |
| :--- | :--- | :--- |
| Player volume & mute | Set volume/mute -> restart -> verify `usePlayerStore` & `mpvSetVolume`/`mpvSetMute` call | Source-verified; unit test needed (`aspectMode` fix) |
| Per-peer voice volume & mute | Keyed by `watcherId`, survives rename & restart, fallback for legacy keys | **Missing unit test** (to be added in Phase 2) |
| Subtitle preferences | Set font/size/color/border/pos/encoding -> restart -> verify restored & applied | **Missing unit test** (to be added in Phase 2) |
| Notification prefs & legacy sync | Sync between `useNotificationPrefsStore` and `dmMuted`/`invitesMuted` | `notificationPrefs.test.mjs` passes; sync test to be added |
| `dataBackup` flush | Pending sync flushes on unload/explicit flush | Verified in `persistencePhase2.test.mjs` + `onCloseRequested` wiring |
| Live native Windows restart | Actual `.exe` + `mpv` + WASAPI restart | **Requires native Windows runtime verification** |

---

## 4. Phase 2 Remediation & Verification Results

All five confirmed P1/P2 findings from Phase 1 were implemented with minimal, backward-compatible changes. No `watcherId`, friendships, DMs, or frozen `v0.3.2` artifacts were modified, and no Worker deployment was performed.

### 4.1 Exact Fixes & Migration Behavior

1. **Fix #1 (P1) — Per-Peer Voice Volume & Mute Overrides Keyed by Immutable `watcherId`**
   - **Files:** `src/lib/voicePeerOverrides.ts`, `src/store/useVoiceStore.ts`, `src/lib/voiceActions.ts`, `src/components/PartyLoungeShared.tsx`, `src/components/RoomPanel.tsx`, `src/components/TransportBar.tsx`, `src/components/WatchRoom.tsx`.
   - **Behavior:** Overrides are stored under `watcherId` (`/^w_[0-9a-f]{24}$/i`) whenever known via `peerWatcherIds`, preventing collisions between duplicate display names and preserving overrides across peer renames and reconnects.
   - **Migration:** `resolvePeerVoiceOverride` checks `watcherId` first and falls back to legacy lowercased username keys. When a peer joins (`syncPeerIdentity` in `onSyncPeerWatcher`) or their volume/mute is updated (`setPeerVolume`), `migrateLegacyPeerOverride` / `setPeerVoiceOverrideEntry` promotes the legacy username entry to `watcherId` and deletes the old username key. `resolveBackendPeerSyncEntries` maps stored `watcherId` overrides back to live room usernames when pushing to the Rust `voiceSetPeerVolume` mixer.

2. **Fix #2 (P1) — Subtitle Style Preferences Persistence**
   - **Files:** `src/lib/subtitleStylePrefs.ts`, `src/store/useSubtitleStore.ts`.
   - **Behavior:** Persists `font`, `fontSize`, `color`, `borderSize`, `pos`, `overrideAssStyle`, and `encodingHint` under `localStorage["ep.subStyle.v1"]` alongside existing `localStorage["ep.subBold"]`, hydrating on store creation and writing on every setter and `resetDefaults`.
   - **Validation & Defaults:** `sanitizeSubtitleStylePrefs` safely handles missing, non-object, or malformed stored data (clamping `fontSize` to `16..96`, `borderSize` to `0..8` in `0.5` steps, `pos` to `5..100`, validating `#RRGGBB` colors, and validating allowed `encodingHint` values).

3. **Fix #3 (P2) — Notification Preferences Two-Way Legacy Synchronization**
   - **Files:** `src/store/useFriendsStore.ts`, `src/store/useRecentWatchersStore.ts`.
   - **Behavior:** `useFriendsStore.setDmMuted` and `useRecentWatchersStore.setInvitesMuted` forward updates to `useNotificationPrefsStore.getState().setPref(...)`, and both stores subscribe to `useNotificationPrefsStore` so changes to `enabled`, `directMessages`, or `partyInvitations` immediately update `dmMuted` / `invitesMuted` and their legacy `localStorage` keys without re-enabling disabled categories.

4. **Fix #4 (P2) — Restored Player `aspectMode` Applied on `mpvStart`**
   - **Files:** `src/components/WatchRoom.tsx`.
   - **Behavior:** When `mpvStart` launches media and the restored `usePlayerStore.getState().aspectMode` is not `"auto"`, `WatchRoom.tsx` invokes `mpvSetAspectMode(playerNow.aspectMode)` so the actual `mpv` video output matches the persisted UI state.

5. **Fix #5 (P2) — Reliable Userdata Sync Flush & Failure Retention**
   - **Files:** `src/lib/dataBackup.ts`, `src/App.tsx`.
   - **Behavior:** Added `ep.voice.peerVolumes`, `ep.subStyle.v1`, and `ep.notificationPrefs.v1` to `SETTINGS_KEYS`; subscribed `useSubtitleStore`, `useNotificationPrefsStore`, and `useVoiceStore` to `scheduleUserdataSync()`; exported `flushUserdataSync()` and `hasPendingUserdataSyncState()`; retained `pendingUserdataSync = true` if any `storageWriteDomain` fails; flushed on `pagehide` / `beforeunload`; and wired Tauri `getCurrentWindow().onCloseRequested(...)` in `src/App.tsx` to flush pending userdata (with a 1.5s safety timeout) before closing.

### 4.2 Checks Executed & Actual Results

- **TypeScript & Production Vite Build:** `npx tsc --noEmit` + `npx vite build` — **PASSED** (exit code `0`, 209 modules transformed, built in 2.43s).
- **Frontend Unit & Regression Suites (`node --test`):**
  `node --test src/lib/roomSessionLogic.test.mjs src/lib/mediaPlayback.test.mjs src/lib/networkRecovery.test.mjs src/lib/profileUx.test.mjs src/lib/voiceConnectivity.test.mjs src/lib/notificationPrefs.test.mjs src/lib/persistencePhase2.test.mjs` — **42 passed, 0 failed** (including 5 new tests in `src/lib/persistencePhase2.test.mjs`).
- **Rust Voice Unit Tests:** `cargo test --lib --jobs 2 --manifest-path src-tauri/Cargo.toml voice::tests` — **25 passed, 0 failed**.
- **Rust MPV Unit Tests:** `cargo test --lib --jobs 2 --manifest-path src-tauri/Cargo.toml mpv::tests` — **11 passed, 0 failed**.
- **Cloudflare Worker Tests:** Not run (no Worker code was modified in Phase 2).

### 4.3 Remaining Native-Runtime Limitations

- Automated checks verified TypeScript compilation, Vite bundling, store/helper serialization/migration logic, source-level IPC/lifecycle wiring, and Rust unit tests; a **live Windows `.exe` launch/close/relaunch cycle** with real `mpv` rendering, WASAPI audio devices, and `%APPDATA%` `userdata/*.json` persistence was **not** executed in this session and remains for manual Windows desktop smoke testing.

---

## 5. Shutdown Persistence Race Remediation

**Final Verdict:** **PASS WITH LIMITATIONS** *(all three shutdown race defects fixed and verified with deterministic deferred-Promise unit tests, TypeScript, and Vite production build; live native Windows shutdown runtime remains unverified)*

### 5.1 Defects Fixed & Exact Implementation Changes

1. **Defect #1 — In-flight flush invisible (`FIXED`)**
   - **Files:** `src/lib/userdataSyncCoordinator.ts` (`createUserdataSyncCoordinator`), `src/lib/dataBackup.ts` (`writeAllUserdataDomainsOnce`, `userdataSyncCoordinator`).
   - **Change:** Replaced boolean-only tracking with generation tracking (`pendingGeneration` vs `syncedGeneration`) plus a single-flight `inFlightFlush` Promise. `hasPendingUserdataSyncState()` now returns `true` whenever a debounce timer is active, `inFlightFlush !== null`, or `pendingGeneration > syncedGeneration`. `syncedGeneration` advances only after all five `storageWriteDomain` calls succeed, and changes arriving mid-flush automatically trigger a follow-up pass.

2. **Defect #2 — Concurrent close requests bypassing `event.preventDefault()` (`FIXED`)**
   - **Files:** `src/lib/userdataSyncCoordinator.ts` (`createWindowCloseFlushController`), `src/App.tsx`.
   - **Change:** Replaced the pre-flush `closingAfterFlush` boolean with `createWindowCloseFlushController`. Every `onCloseRequested` event calls `event.preventDefault()` while persistence is pending or `activeCloseFlush !== null`. Concurrent close requests share the single `activeCloseFlush` Promise, and `authorizedFinalClose` is set to `true` only after `flushSync()` succeeds and `!hasPendingSync()`, authorizing one final `getCurrentWindow().close()` without an infinite loop.

3. **Defect #3 — Unsafe 1.5-second timeout (`FIXED`)**
   - **Files:** `src/App.tsx`, `src/lib/userdataSyncCoordinator.ts`.
   - **Change:** Removed `Promise.race` with the 1500ms timeout. Slow writes keep the window open until `flushSync()` settles, and failed writes keep `authorizedFinalClose = false` and `hasPendingSync() === true` so subsequent close attempts retry cleanly.

### 5.2 Regression Tests Executed (`src/lib/userdataSyncCoordinator.test.mjs`)

- `1 & 2: in-flight writes stay pending until all writes settle` — **PASS**
- `3: two simultaneous flush calls share one single-flight synchronization operation` — **PASS**
- `4: a change arriving during an active flush is persisted by a subsequent pass` — **PASS**
- `5: failed domain write keeps synchronization pending and allows retry` — **PASS**
- `6, 7 & 10: two close requests during one flush both prevent closing and authorize one clean final close` — **PASS**
- `8: slow write exceeding 1500ms does not cause premature closure` — **PASS**
- `9: failed flush keeps window open and permits retry on next close request` — **PASS**

**Full Suite Run After Final Edit:**
- All 8 frontend `node --test` suites (`roomSessionLogic`, `mediaPlayback`, `networkRecovery`, `profileUx`, `voiceConnectivity`, `notificationPrefs`, `persistencePhase2`, `userdataSyncCoordinator`): **52 passed, 0 failed**.
- `npx tsc --noEmit` + `npx vite build`: **PASSED** (`exit code 0`, 210 modules).
- Rust tests: not re-run (no Rust files were modified).

### 5.3 Remaining Limitations

- Native Windows `.exe` close/relaunch testing with live `storage_write_domain` filesystem I/O was not executed in this session.
