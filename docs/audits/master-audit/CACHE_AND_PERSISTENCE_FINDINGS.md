# Epilod Party — Phase 09 Cache Management, Persistence & Settings Findings (`v0.4.3`)

**Audit Phase:** Phase 09 (Batch 2)  
**Domains Covered:** `D11` (Cache Management & User Preferences Persistence), `D22` (Settings & Preferences)  
**Baseline Commit:** `4f5b24c`  
**Executed Evidence:** `persist.test.ts`, `persistencePhase2.test.mjs`, `userdataSyncCoordinator.test.mjs`, `thumbnails::tests`, `dm_extras::tests`, `notificationPrefs.test.mjs` (`phase01-*.txt`).

---

## 1. Explicit User Preferences Persistence Audit (`D11`)

| Preference | Storage Key(s) & Backend Sync | Included in `.epilodbackup`? | Persistence Status | Notes / Defects |
| --- | --- | --- | --- | --- |
| **Player Volume** | `ep.player.volume` (`0..130`, `usePlayerStore.ts`) | Yes (`SETTINGS_STORAGE_KEYS`) | `PARTIAL` (unit) | Clamped `0..130`; `hydrateFromStorage` wired |
| **Player Mute** | `ep.player.muted` (`usePlayerStore.ts`) | Yes | `PARTIAL` (unit) | Persisted & hydrated cleanly |
| **Per-Friend Volume & Mute** | `ep.voice.peerVolumes` (`useVoiceStore.ts` + `voicePeerOverrides.ts`) | Yes | `PARTIAL` | Keyed by `watcherId`; relies on unauthenticated `peerWatcherIds` (`DEF-010`, `DEF-023`) |
| **Notification Preferences** | `ep.notificationPrefs.v1` + `ep.mutePartyInvites` + `ep.muteDmNotifications` + `ep.dmQuietWhilePlaying.v1` | Yes | `PARTIAL` | Legacy migration tested in `notificationPrefs.test.mjs`; runtime toast parity in Phase 12 |
| **Username** | `ep.username` (`useAppStore.ts`) | Yes | `PARTIAL` | Sanitized (`MAX_DISPLAY_NAME_LENGTH = 24`); synced to Room & Presence |
| **Avatar** | `ep.avatarId`, `ep.customAvatars` (`useAppStore.ts`) | Yes | `PARTIAL` | Synced via `~EP2:AV:` & `PresenceDO` |
| **Audio Devices** | `ep.voice.inputDevice`, `ep.voice.outputDevice` (+ legacy keys) | Yes | `PARTIAL` | BT HFP auto-skip in `voice.rs` |
| **Theme** | Fixed dark glass UI (no theme toggle exists) | N/A | `N/A` | No theme switcher implemented in `v0.4.3` |
| **Window Dimensions & Position** | **NOT PERSISTED** (`tauri.conf.json` hardcodes `1360×820`) | No | `FAIL` (`DEF-028`) | Window size/position resets on every launch |

---

## 2. Cache Layers & Settings Integrity

- **Thumbnail Cache (`thumbnails.rs`):** Bounded by `ep.thumbCacheCapMb` (8–250 MB) with LRU eviction (`7/7` unit tests pass).
- **DM Media Cache (`dm_extras.rs`):** 25 MB cap, 24h image TTL, 30m voice TTL (`dm_media_cache_ttl_expiration` pass).
- **Chat Image Cache (`chatImages.ts`):** 64-entry LRU (`MAX_CACHED_CHAT_IMAGES = 64`), object URLs revoked on eviction/delete.
- **Intro / Poster Caches:** `ep.introCache.v1` (64 max), `ep.manualIntroCache.v1` (64 max), `ep.mediaPosters.v1`.
- **Sensitive Keys in `localStorage` (`D01.6` / `D11`):** `ep.dmEcdh.v1` (`DEF-002`), `ep.linkedAccount.v1` (`syncToken`, `DEF-004`), `ep.watchSquadTokens.v1` (`DEF-008`), and legacy `ep.osApiKey` (migrated to `ep.osApiKey.dpapi`).

---

## 3. Confirmed Phase 09 Defects

### `DEF-028` [`P3` Low — `D11` / `D19` / `D22`] Window Dimensions & Position Are Not Persisted Across Application Restarts
- **Location:** [tauri.conf.json](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/tauri.conf.json#L16-L19), [lib.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/lib.rs)
- **Root Cause:** Neither `src-tauri` nor `src/` saves/restores window `outer_size` / `outer_position` or maximized state; every cold launch opens at hardcoded `1360×820`.
- **Remediation:** Persist validated window bounds/maximized state (clamped to current monitor work area) on resize/move/destroy and restore on startup.

### `DEF-029` [`P3` Low — `D22` / `D38`] Custom Sync Server URL Setting Is Hardcoded/Stubbed (`setServerEndpoint` Ignores Input)
- **Location:** [useAppStore.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/store/useAppStore.ts#L601-L604), [SettingsModal.tsx](file:///d:/My%20Projects/Applications/Epilod-Party/src/components/SettingsModal.tsx#L3465-L3470)
- **Root Cause:** `useAppStore.setServerEndpoint` ignores its argument and forces `DEFAULT_ENDPOINT` (`wss://epilod-sync.ahmednazief.workers.dev`); `SettingsModal` displays static `"Epilod Cloud"` text with no edit capability even though Rust `sync_connect` accepts custom validated endpoints.
- **Remediation:** Either formally document Epilod Cloud as intentionally non-configurable (and remove dead `setServerEndpoint(_endpoint)` parameter) or expose validated custom server input behind an Advanced toggle.
