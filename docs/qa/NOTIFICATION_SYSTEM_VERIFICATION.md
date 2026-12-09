# Notification Management System — Verification & Remediation Report

**Date:** 2026-12-09  
**Scope:** Centralized Notification Management System (`SettingsModal` -> Notifications, `useNotificationPrefsStore`, `notificationPrefs.ts`, `useNotificationStore`, `soundEffects.ts`, `useFriendsStore`, `useRecentWatchersStore`, `FloatingChatPeeks`, `WatchRoom`, `App.tsx`, and Rust `presence.rs` / `win_toast.rs`).  
**Verdict:** **PASS WITH LIMITATIONS** *(all three confirmed defects fixed and regression-tested; live native Windows toast delivery and interactive browser UI rendering remain unverified at runtime)*

---

## 1. Defect Remediation Summary

### Defect #1 (P1) — Legacy `ep.dmMuted` / `ep.mutePartyInvites` Storage Value Mismatch
- **Status:** **FIXED**
- **Exact Files & Functions Changed:**
  - `src/lib/notificationPrefs.ts`: added `parseLegacyMuteFlag(raw)` accepting both `"true"`/`"1"` as `true` and `"false"`/`"0"`/missing as `false`.
  - `src/store/useNotificationPrefsStore.ts`: `readInitialNotificationPrefs()` now uses `parseLegacyMuteFlag` when migrating `ep.mutePartyInvites` and `ep.dmMuted`.
  - `src/store/useFriendsStore.ts`: `dmMuted` initializes directly from `useNotificationPrefsStore.getState().prefs` (`!(enabled && directMessages)`), `setPresencePrivacy` and `setDmMuted` derive `invitesMuted` from `useNotificationPrefsStore.getState().prefs`, and the `useNotificationPrefsStore.subscribe` handler writes `"true"`/`"false"` via `writeDmMutedToStorage(nextMuted)` instead of `"1"`/`"0"`.
  - `src/store/useRecentWatchersStore.ts`: `invitesMuted` initializes directly from `useNotificationPrefsStore.getState().prefs` (`!(enabled && partyInvitations)`), and the `useNotificationPrefsStore.subscribe` handler writes `"true"`/`"false"` via `writeMuteInvitesToStorage(nextMuted)` instead of `"1"`/`"0"`.
- **Regression Test:** `Fix #1: legacy mute flag parsing, consistent serialization, and restart hydration` (`src/lib/notificationPrefs.test.mjs`) — **PASS**.

### Defect #2 (P2) — Disabling `directMessages` Also Suppressed `friendRequests` and `friendUpdates`
- **Status:** **FIXED**
- **Exact Files & Functions Changed:**
  - `src/store/useFriendsStore.ts`:
    - `handlePresenceEvent` (`friendRequest` branch): removed `!state.dmMuted &&` so `friendRequest` DM peeks and `friendRequest` chimes are gated solely by `shouldShowDmPeek(prefs, "friendRequest")` (`enabled && friendRequests`) and `shouldPlaySoundCueWithPrefs("friendRequest", ...)`.
    - `handlePresenceEvent` (`friendAccepted` branch): removed `if (!state.dmMuted)` so `friendAccepted` chimes are gated by `shouldPlaySoundCueWithPrefs("friendAccepted", ...)` (`enabled && notificationSounds && friendUpdates`).
    - `sendFriendRequest` / `respondFriendRequest`: removed `!get().dmMuted` gating around `friendRequestSent`, `friendAccepted`, and `friendDeclined` sound cues so direct action feedback and `friendUpdates` remain independent of DM mute.
  - `src-tauri/src/presence.rs`:
    - `handle_incoming_presence_message` (`"friendRequest"` branch): removed `!dm_muted.load(Ordering::Acquire) &&` so Windows native friend-request toasts are gated by `should_show_native_toast(..., NativeToastCategory::FriendRequest)`.
- **Regression Tests:**
  - `Fix #2: independent friend request, friend update, and DM notification matrix` (`src/lib/notificationPrefs.test.mjs`) — **PASS**.
  - `presence::tests::native_toast_startup_sync_and_independent_friend_requests` (`src-tauri/src/presence.rs`) — **PASS**.

### Defect #3 (P2) — Startup Preference Synchronization Race
- **Status:** **FIXED**
- **Exact Files & Functions Changed:**
  - `src/App.tsx`: `useEffect` presence initialization now awaits `presenceSetNotificationPrefs(useNotificationPrefsStore.getState().prefs)` **before** calling `presenceConfigure(...)`.
  - `src-tauri/src/presence.rs`: added `notif_prefs_synced: Arc<AtomicBool>` (initialized `false` in `PresenceHandle::new()`, set to `true` in `PresenceHandle::set_notification_prefs`) and updated `should_show_native_toast` to fail closed (`return false`) whenever `!synced.load(Ordering::Acquire)`, preventing any native toast from firing with unsafe all-enabled defaults before preferences are synced or if sync fails.
- **Regression Tests:**
  - `Fix #3: startup waits for presenceSetNotificationPrefs before presenceConfigure` (`src/lib/notificationPrefs.test.mjs`) — **PASS**.
  - `presence::tests::native_toast_startup_sync_and_independent_friend_requests` & `presence::tests::native_toast_gating_respects_master_windows_and_category_flags` (`src-tauri/src/presence.rs`) — **PASS**.

---

## 2. Notification Categories & Delivery Channels Status

| Control / Channel | Owner & Storage | Gating Helper / Consumer | Status |
| :--- | :--- | :--- | :--- |
| **Master (`enabled`)** | `useNotificationPrefsStore` (`ep.notificationPrefs.v1`) | All UI/sound helpers + Rust `should_show_native_toast` (fails closed until synced) | **PASS** |
| **Friend Requests (`friendRequests`)** | `useNotificationPrefsStore` | `shouldShowDmPeek(..., "friendRequest")`, `shouldPlaySoundCueWithPrefs("friendRequest", ...)`, Rust `NativeToastCategory::FriendRequest` | **PASS** |
| **Friend Updates (`friendUpdates`)** | `useNotificationPrefsStore` | `shouldPlaySoundCueWithPrefs("friendAccepted", ...)` | **PASS** |
| **Direct Messages (`directMessages`)** | `useNotificationPrefsStore` + synced `ep.dmMuted` (`"true"`/`"false"`) | `shouldShowDmPeek(..., "dm" \| "knock")`, `shouldPlaySoundCueWithPrefs("dmReceived" \| "knockReceived", ...)`, Rust `NativeToastCategory::DirectMessage` | **PASS** |
| **Party Invitations (`partyInvitations`)** | `useNotificationPrefsStore` + synced `ep.mutePartyInvites` (`"true"`/`"false"`) | `shouldShowInviteNotification`, `shouldPlaySoundCueWithPrefs("inviteReceived" \| "inviteAccepted", ...)`, Rust `NativeToastCategory::PartyInvite` | **PASS** |
| **Room Events (`roomEvents`)** | `useNotificationPrefsStore` | `FloatingChatPeeks.tsx`, `WatchRoom.tsx`, `NOTIFICATION_CUE_CATEGORY` | **PASS** |
| **Playback Events (`playbackEvents`)** | `useNotificationPrefsStore` | `shouldShowInAppBanner` (`episode-switch`, `auto-subtitle`), `shouldPlaySoundCueWithPrefs("episodeChanged", ...)` | **PASS** |
| **Windows Desktop (`windowsDesktop`)** | `useNotificationPrefsStore` -> `presenceSetNotificationPrefs` | Rust `should_show_native_toast` (gated by `notif_prefs_synced`) | **PASS** (unit-tested; live OS toast unverified) |
| **Notification Sounds (`notificationSounds`)** | `useNotificationPrefsStore` | `soundEffects.ts` (`shouldPlaySoundCueWithPrefs`); general UI/voice/error SFX unaffected | **PASS** |
| **Operational Errors / Warnings** | `useNotificationStore` (`kind === "error" \| "warn"`) | `shouldShowInAppBanner` returns `true` even when `enabled === false` | **PASS** |

---

## 3. Tests Executed & Exact Results

| Check | Command | Result |
| :--- | :--- | :--- |
| Notification Preference & Regression Tests | `node --test src/lib/notificationPrefs.test.mjs` | **7 passed, 0 failed** |
| Full Frontend Unit Test Suites | `node --test src/lib/roomSessionLogic.test.mjs src/lib/mediaPlayback.test.mjs src/lib/networkRecovery.test.mjs src/lib/profileUx.test.mjs src/lib/voiceConnectivity.test.mjs src/lib/notificationPrefs.test.mjs src/lib/persistencePhase2.test.mjs` | **45 passed, 0 failed** *(run immediately prior to removing unused `readMuteInvitesFromStorage`; `notificationPrefs.test.mjs` re-run 7/7 pass after)* |
| Rust Presence & Native Toast Gating Tests | `cargo test --lib --jobs 2 --manifest-path src-tauri/Cargo.toml presence::tests` | **7 passed, 0 failed** |
| TypeScript & Vite Production Build | `npx tsc --noEmit` + `npx vite build` | **PASSED** (`exit code 0`, 209 modules) |
| Cloudflare Worker Tests | Not run | Not applicable (no Worker-side notification logic) |

---

## 4. Remaining Runtime Limitations

- **Live Windows Desktop Runtime:** Native Win32 toast overlay rendering (`src-tauri/src/win_toast.rs`) when the app is minimized/unfocused was verified at the Rust unit-test level (`should_show_native_toast`), not in a live `.exe` Windows desktop session.
- **Live Browser UI Inspection:** Interactive DOM rendering, hover/focus states, scrolling, and clipping in `SettingsModal` -> Notifications were verified by source inspection, not in a live Chromium browser session.
