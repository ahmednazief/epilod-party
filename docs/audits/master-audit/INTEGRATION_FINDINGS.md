# Epilod Party — Phase 18 & 19 Concurrency, Integration, Failure Injection & Chaos Findings (`v0.4.3`)

**Audit Phases:** Phase 18 (Concurrency & Cross-Subsystem Integration) & Phase 19 (Failure Injection & Chaos Scenarios A–D) — Batch 4  
**Domains Covered:** `D29` (Concurrency & Race Conditions), `D31` (Failure Injection), `D32` (Integration), `D34` (Architecture), `D37` (Chaos Scenarios)  
**Baseline Commit:** `4f5b24c`  
**Walkthrough Evidence:** [phase19-chaos-and-fault-walkthrough.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/audits/master-audit/evidence/repro/phase19-chaos-and-fault-walkthrough.md)

---

## 1. Phase 18 — Mandatory 22-Pair Integration Matrix (`D32`, `D29`, `D34`)

| Pair ID | Subsystems | Verdict | Findings & Observed Behavior |
| --- | --- | --- | --- |
| `INT-01` | Friends ↔ Presence | `PARTIAL` | `PresenceDO` `lastSeenAt` ordering verified (`reliability.test.js`); sleep/wake proactive reconnect missing (`DEF-030`) |
| `INT-02` | Friends ↔ DM Chat | `FAIL` | `DEF-001` (v1 fallback), `DEF-002` (unauth ECDH + `localStorage` privkey), `DEF-019` (`ecdhKeySentToPeers` stall), `DEF-020` (alarm overwrite) |
| `INT-03` | Friends ↔ Voice | `FAIL` | `DEF-023` (per-peer volume promotion trusts unauthenticated `peerWatcherIds` from `DEF-010`) |
| `INT-04` | Friends ↔ Rooms | `PARTIAL` | Invite tickets & `PresenceDO` delivery tested; cross-DO race during rapid leave/invite relies on 4.5s timeout |
| `INT-05` | Rooms ↔ Voice | `PARTIAL` | `RoomDO` `voiceStatus` & `p2p.rs` 8-peer mesh verified in unit tests; live 2-PC blocked (`BLK-001`) |
| `INT-06` | Rooms ↔ Video Sync | `PARTIAL` | `loadGen` + `needs_initial_media_sync` + `RoomDO` `seq` verified; 2-PC live sync blocked (`BLK-001`) |
| `INT-07` | Voice ↔ Cloudflare TURN | `FAIL` | `DEF-022` (per-WS `turnCreds` quota DoS); client `turn.rs` hardened (`18/18` mock); live CF TURN blocked (`BLK-002`) |
| `INT-08` | Voice ↔ Sleep/Wake | `FAIL` | `DEF-030` (missing `WM_POWERBROADCAST` handler; passive 60–90s timeout recovery) |
| `INT-09` | Chat/DMs ↔ Notifications | `PARTIAL` | `useNotificationStore` dedup & `notificationPrefs` verified; native `win_toast` blocked (`BLK-004`) |
| `INT-10` | Notifications ↔ Settings & SFX | `FAIL` | `DEF-032` (`playReactionSoundCue` bypasses quiet/notification prefs) |
| `INT-11` | Identity ↔ Friends | `PARTIAL` | `presence.rs` lock-retry & `presence.js` `oldTag` preservation verified (`v0.4.3`); live reinstall blocked (`BLK-003`) |
| `INT-12` | Identity ↔ OAuth / Recovery | `FAIL` | `DEF-004`, `DEF-009`, `DEF-015`, `DEF-016` (raw seed exposure, CORS preflight fail, non-atomic restore, multi-device token rotation) |
| `INT-13` | Identity ↔ Membership / Squads | `FAIL` | `DEF-003`, `DEF-008`, `DEF-010`, `DEF-021` (`SquadDO` join hijack, CORS 405, broken UI, `VerifiedBadge` spoofing) |
| `INT-14` | Cache ↔ Persistence | `FAIL` | `DEF-027` (double-corrupt domain fallback), `DEF-028` (window geometry not persisted) |
| `INT-15` | Cache ↔ Backend | `PARTIAL` | `probe_pinned_rooms` & `friendsCacheOwner` verified |
| `INT-16` | Player (`mpv`) ↔ Video Sync | `PARTIAL` | `mpv_ipc` load tracker & `cloud_sync` verified; live `mpv.exe` E2E blocked (`BLK-001`, `BLK-010`) |
| `INT-17` | Player (`mpv`) ↔ Audio Devices & Voice | `PARTIAL` | Movie ducking hysteresis & AEC3 loopback verified in `voice::tests` (`25/25`); physical BT HFP blocked (`BLK-004`) |
| `INT-18` | Updater ↔ Local Data & Installer | `PARTIAL` | `SEC-004` `FILE_SHARE_READ_ONLY` lock + pre-update snapshot verified; live elevated SFX blocked (`BLK-005`) |
| `INT-19` | Shutdown ↔ Active Voice & `mpv` | `FAIL` | `DEF-026` (`WindowEvent::Destroyed` skips `mpv.stop_and_clear()`, relying on `KILL_JOB`) |
| `INT-20` | Shutdown ↔ Pending Storage Writes | `PARTIAL` | `WindowCloseFlushController` wired to `onCloseRequested` (`App.tsx:295-303`) |
| `INT-21` | Crash Recovery ↔ Identity & Session | `PARTIAL` | `ErrorReporter::persist_queue_bounded` + atomic `.dpapi.tmp` vault writes; forced-kill OS test not run |
| `INT-22` | Room ↔ Diagnostics | `PARTIAL` | `diagToken` HMAC binding verified (`diag.test.js`); `/diag/admin/*` lacks rate limit (`DEF-006`) |

---

## 2. Phase 19 — Failure Injection & Chaos Scenarios A–D (`D31`, `D37`)

| Scenario | Execution Scope | Outcome & Key Risk |
| --- | --- | --- |
| **Fault Injection (Unit/DO)** | Worker `reliability.test.js` (`13/13`), `cloud_sync`, `turn::tests`, `storage.rs`, `updater.rs` | `PARTIAL` — Reconnects, malformed payloads, mock UDP blackhole (`poll_udp_health`), corrupt `.epkg`, and tampered SFX cache self-heal all pass in isolation. Disk-full / OS permission-denied on live `%APPDATA%` remains `BLOCKED` (`BLK-003`). |
| **Chaos A** (Room + Video + Voice + 5 Friends + Chat + Net Drop + Audio Swap) | Walkthrough + layer-by-layer unit evidence | `PARTIAL` — `cloud_sync` discards non-host offline intents on reconnect; `voice` hotplug watcher restarts cleanly; `ecdhKeySentToPeers` (`DEF-019`) & live 5-peer HW interaction (`BLK-001`, `BLK-004`) remain gaps. |
| **Chaos B** (Update Prep + Pending Writes + Active Voice + Shutdown) | Walkthrough + `App.tsx` + `updater.rs` + `lib.rs` | `PARTIAL` — `WindowCloseFlushController` flushes pending writes, `voice.shutdown()` releases audio, `KILL_JOB` terminates children, `FILE_SHARE_READ_ONLY` protects SFX launch; `DEF-026` skips graceful `mpv.stop_and_clear()`. |
| **Chaos C** (Room Join + Friend Accept + Chat + Mute + Volume + Seek + Server Error) | Walkthrough + `PresenceDO` / `RoomDO` | `PARTIAL` — Concurrent `PresenceDO` friend accept reconciliation works unless delayed 14 days by `DEF-020`; `RoomDO` rejects unauthorized seeks cleanly. |
| **Chaos D** (Windows Sleep/Wake + Wi-Fi Change + Mic Swap + Expired Session) | Walkthrough + `lib.rs` + `voice.rs` | `FAIL` (`DEF-030`) — No `WM_POWERBROADCAST` listener; recovery waits 60–90s for passive socket/TURN timeouts. |
