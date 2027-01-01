# Epilod Party — Component Dependency Map & Risk Matrix (`v0.4.3`)

**Audit Phase:** Phase 00 (Batch 1)

---

## 1. Cross-Subsystem Dependency Graph

```mermaid
flowchart TD
  Identity["FG-03 Identity (DPAPI Ed25519)"] --> OAuth["FG-04 OAuth Recovery (Google/Discord)"]
  Identity --> Presence["FG-11 PresenceDO (/presence)"]
  Identity --> Verified["FG-05 Verified Watcher Registry"]
  OAuth --> Backup["FG-06 Encrypted Backups & Storage"]
  Presence --> Friends["FG-11 Friends & Blocklist"]
  Presence --> DMs["FG-29 Direct Messages & E2EE"]
  Presence --> Invites["FG-12 Party Invites & WinToast"]
  Presence --> WatchTogether["FG-14 Watch Together"]
  Identity --> Squads["FG-13 Watch Squads (SquadDO)"]
  Invites --> Rooms["FG-07..10 Rooms (RoomDO)"]
  Squads --> Rooms
  Rooms --> PlaybackSync["FG-24 Playback Sync (cloud_sync/syncplay)"]
  Rooms --> Voice["FG-25 Voice & UDP P2P Mesh"]
  Rooms --> TURN["FG-26 Cloudflare TURN Fallback"]
  Rooms --> RoomChat["FG-28 Room Chat, Polls & Reactions"]
  Rooms --> Diag["FG-35 Diagnostics (requestDiagToken -> /diag/report)"]
  LocalMedia["FG-15 Local Media & Library"] --> Mpv["FG-17 Embedded mpv (HWND/IPC)"]
  LocalMedia --> FileMatch["FG-21 File Mismatch & Auto-Open"]
  FileMatch --> Rooms
  Mpv --> PlaybackSync
  Mpv --> Subs["FG-18..19 Subtitles & Magic Sync"]
  Mpv --> Thumbs["FG-20 Thumbnails & Resume"]
  Mpv --> Intro["FG-23 Intro Skip & Outro Rating"]
  Mpv --> Voice
  PlaybackSync --> Playlist["FG-22 Playlist & Auto-Next"]
  Friends --> Notif["FG-33 Notifications & Sound Effects"]
  RoomChat --> Notif
  DMs --> Notif
  Backup --> Updater["FG-36 Updater & Windows SFX Installer"]
```

---

## 2. Critical Integration Pairs (Mapped to Phase 18 & Phase 19)

| Pair ID | Interacting Subsystems | Shared State / Contract | Primary Failure Mode to Audit |
| --- | --- | --- | --- |
| `INT-01` | Friends ↔ Presence | `PresenceDO` WS + `ep.friendsCache.v1` | Ghost online users, stale presence after sleep/wake, cache owner mismatch |
| `INT-02` | Friends ↔ DM Chat | `PresenceDO` RPC + `dmCrypto.ts` + `dmHistory.ts` | E2EE key desync, offline inbox drops/dupes, blocked user message leakage |
| `INT-03` | Friends ↔ Voice | `useFriendsStore` + `useVoiceStore` + `ep.voice.peerVolumes` | Per-friend mute/volume lost on rename or reconnect |
| `INT-04` | Friends ↔ Rooms | `PresenceDO` invites + `RoomDO` join | Expired/replayed invite tickets, cross-DO race |
| `INT-05` | Rooms ↔ Voice | `RoomDO` `voiceStatus`/`p2pSignal` + `p2p.rs` | Ghost voice peer after room leave, stale UDP peer entries |
| `INT-06` | Rooms ↔ Video Sync | `RoomDO` `state`/`seq` + `cloud_sync` + `loadGen` | Out-of-order play/pause/seek, non-host yanking room on reconnect |
| `INT-07` | Voice ↔ Cloudflare TURN | `p2p.rs` + `turn.rs` + `RoomDO` `requestTurnCredentials` | Allocation leak, stuck TLS fallback, audio gap on switch, quota exhaustion |
| `INT-08` | Voice ↔ Sleep/Wake | `voice.rs` WASAPI + `p2p.rs` + `Win32_System_Power` | Dead audio stream or stale socket after resume |
| `INT-09` | Chat/DMs ↔ Notifications | `useChatStore`/`useFriendsStore` + `useNotificationPrefsStore` + `win_toast.rs` | Disabled notifications still firing, quiet-while-playing ignored |
| `INT-10` | Notifications ↔ Settings & SFX | `notificationPrefs.ts` + `soundEffects.ts` + `presence_set_notification_prefs` | Rerender duplicate sounds, startup preference desync |
| `INT-11` | Identity ↔ Friends | `identity.v2.dpapi` + `PresenceDO` `hdir` shards | Identity rotation breaking friend graph or wiping vault on transient lock |
| `INT-12` | Identity ↔ OAuth / Recovery | `presence.rs` + `oauthRecovery.ts` + `/oauth/*` | Vault overwrite on restore, `syncToken` theft, unlink during active room |
| `INT-13` | Identity ↔ Membership / Squads | `verifiedUsers.ts` + `SquadDO` + `PresenceDO` | Spoofed verified badge, orphaned squad membership on identity change |
| `INT-14` | Cache ↔ Persistence | `localStorage` (`136` keys) + `storage.rs` domains | Stale cache overwriting newer disk domain or vice versa |
| `INT-15` | Cache ↔ Backend | `friendsCache`, `recentRooms`, `PresenceDO`/`RoomDO` | Stale occupancy/profile persisting after remote mutation |
| `INT-16` | Player (`mpv`) ↔ Video Sync | `mpv/ipc.rs` + `cloud_sync/mod.rs` + `WatchRoom.tsx` | `mpv_load` completion race, seek feedback loop, EOF auto-next race |
| `INT-17` | Player (`mpv`) ↔ Audio Devices & Voice | `mpv` audio + `voice.rs` ducking + BT HFP | Movie ducking stuck, AEC loopback breakdown, BT device switch |
| `INT-18` | Updater ↔ Local Data & Installer | `updater.rs` + `storage_create_snapshot` + `src-installer` | Pre-update snapshot failure, elevation TOCTOU, partial update corruption |
| `INT-19` | Shutdown ↔ Active Voice & `mpv` | `WindowEvent::Destroyed` + `voice.shutdown` + `KILL_JOB` | Audio device held, `mpv` unclean exit, zombie `ffmpeg` |
| `INT-20` | Shutdown ↔ Pending Storage Writes | `storageBridge.ts` + `storage.rs` + `chat_history.rs` | Lost debounced writes or truncated JSONL on exit |
| `INT-21` | Crash Recovery ↔ Identity & Session | `identity.v2.dpapi` + `resume.ts` + `ErrorBoundary` | Corrupted vault/resume state after forced kill |
| `INT-22` | **NEW (`v0.4.3`)** Room ↔ Diagnostics | `RoomDO` `requestDiagToken` + `error_report.rs` + `diag.js` | Unauthenticated/spoofed report flood, PII leak in crash bundle |
