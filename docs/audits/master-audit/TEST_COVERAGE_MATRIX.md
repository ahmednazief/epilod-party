# Epilod Party — Central Traceability & Test Coverage Matrix (`v0.4.3`)

**Last Updated:** Audit Complete (`Phase 00` – `Phase 20`)  
**Coverage Policy:** Four separate metrics are reported at all times; inspection is NEVER conflated with runtime verification, and regex-only tests (`SOURCE_REGEX_ONLY`) do NOT count as verified runtime `PASS`.

---

## 1. Aggregate Coverage Dashboard (Final)

| Metric | Final Ratio | Final % | Notes |
| --- | --- | --- | --- |
| **Inventory Coverage** | `36 / 36` Feature Groups (`162/162` App Cmds, `9/9` Inst Cmds, `21/21` Stores, `3/3` DOs) | **100.0%** | Fully itemized in `COMPLETE_FEATURE_INVENTORY.md` |
| **Inspection Coverage** | `36 / 36` Feature Groups | **100.0%** | Static + Logic + Security inspected across all 21 phases (`Phase 00`–`Phase 20`) |
| **Test Execution Coverage** | `32 / 36` Feature Groups *(workspace suites + Phase 05/10/16 focused suites + live Vite 7-viewport visual audit)* | **88.9%** | `FG-05, FG-13, FG-16, FG-31` lack executed automated runtime tests |
| **Verified Runtime Coverage** | `0 / 36` full E2E `PASS` (`23 / 36 = 63.9%` unit/DO/visual `PARTIAL`; `11 / 36 = 30.6%` `FAIL`; `2 / 36 = 5.6%` `NOT TESTED`) | **0.0% full E2E** *(63.9% `PARTIAL`)* | Mechanically verified row tally (`0 + 23 + 11 + 2 = 36`); strict Iron Rule #1 enforcement |

---

## 2. Batch 1 Per-Feature Traceability (`FG-01` – `FG-14` + Phase 01 Cross-Cut)

| Feature ID | Feature Name | Domains | Phase | Static/Logic/Sec | Runtime Suites Executed | Verdict | Confirmed Defects / Limitations |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `FG-01` | Display Name & Profile | `D02, D11, D28` | 02 | Inspected | `profileUx.test.mjs`, `room.test.js` | `PARTIAL` | Unit/DO passed; live UI & visual/responsive pending Batch 3 |
| `FG-02` | Preset & Custom Avatar Studio | `D02, D18` | 02, 13 | Inspected (logic) | None (DOM) | `NOT TESTED` | Visual/DOM inspection scheduled in Phase 13 |
| `FG-03` | Cryptographic Watcher Identity & Friend Tag | `D01, D02, D10` | 01, 02 | Inspected | `presence::tests`, `security.test.js`, `room.test.js` | `PARTIAL` | `BLK-003` (live reinstall/upgrade blocked); v1 multi-device lockout |
| `FG-04` | Google & Discord OAuth Linking & Recovery | `D01, D02, D03` | 01, 02 | Inspected | `oauth.rs` (unit only); zero Worker/E2E | `FAIL` | `DEF-004`, `DEF-005`, `DEF-006`, `DEF-009`, `DEF-013`, `DEF-015`, `DEF-016`, `DEF-017` |
| `FG-05` | Verified Watcher Badges | `D01, D03, D39` | 02 | Inspected | None | `FAIL` | `DEF-010` (spoofable via `~EP2:WT:`) |
| `FG-06` | Encrypted Local Backups & Snapshots | `D01, D10, D12` | 01, 02, 08 | Inspected (sec/logic) | `backup_crypto`, `backupSecurity.test.ts`, `storage.rs` | `PARTIAL` | Unit/crypto passed & `storage.rs` reparse-hardened; disk-full/fs stress pending Phase 08 |
| `FG-07` | Create/Join/Leave Rooms & Deep Links | `D01, D05, D14` | 01, 04 | Inspected | `room.test.js` (39/39), `roomSessionLogic.test.mjs` | `PARTIAL` | DO/unit passed; multi-PC live E2E blocked (`BLK-001`) |
| `FG-08` | Participants, Late Joiners & Reconnection | `D05, D14, D29` | 04, 11 | Inspected | `room.test.js`, `reliability.test.js` (13/13), `networkRecovery.test.mjs` | `PARTIAL` | DO/unit passed; `GHOST_IDLE_TIMEOUT_MS` & `EMPTY_CLEANUP_ALARM_MS` tests missing (`BLK-009`) |
| `FG-09` | Host/Admin Authority & Ready Gate | `D01, D05, D39` | 01, 04 | Inspected | `room.test.js`, `room_control`, `readyPlayGate.test.ts` | `PARTIAL` | DO/unit passed; `releaseHost` lacks explicit Vitest case (`BLK-009`) |
| `FG-10` | Recent/Pinned Rooms & Live Peek | `D01, D05, D11` | 01, 04, 09 | Inspected | `room.test.js` (`/peek`), `recentRooms.test.ts` (mock) | `PARTIAL` | `/peek` DO passed; `recentRooms.test.ts` is mock-only; persistence/UI pending Phase 09/13 |
| `FG-11` | Friends Graph, Requests, Blocklist & Presence | `D01, D04, D39` | 01, 03 | Inspected | `room.test.js`, `reliability.test.js`, `presence.rs` | `FAIL` | `DEF-019` (`ecdhKeySentToPeers`), `DEF-020` (alarm overwrite); `friendsAndDm.test.ts` regex-only (`DEF-011`) |
| `FG-12` | Party Invites & Native Windows Toasts | `D04, D15, D24` | 03, 12 | Inspected (DO) | `partyInvites.test.ts` (mock), `room.test.js` | `PARTIAL` | Native `win_toast.rs` runtime pending Phase 12 |
| `FG-13` | Watch Squads (`SquadDO`) | `D01, D03, D05` | 01, 04 | Inspected | None (`BLK-008`) | `FAIL` | `DEF-003` (impersonation/hijack), `DEF-008` (CORS `405`/no `ACAO`), `DEF-021` (broken join UI & missing `leaveSquad`) |
| `FG-14` | Watch Together & Shared Watchlist | `D03, D05, D39` | 02, 04 | Inspected | `watchTogether.test.mjs` (7/7) | `PARTIAL` | Unit passed; relies on unauthenticated `peerWatcherIds` (`DEF-010`) in rooms & no UI E2E |
| `FG-35` | Error Reporting & Diagnostics Pipeline | `D01, D14, D26` | 01, 10 | Inspected | `diag.test.js`, `error_report::tests` (`6/6`) | `PARTIAL` | `DEF-005` (`ACAO: *`), `DEF-006` (no rate limit on `/diag/admin/*`); crash hook lifecycle in Phase 10 |
| `FG-15` | Open Local Media, Drag-Drop & OS Assoc | `D01, D09, D12` | 01, 07 | Inspected | `validation.rs`, `mediaLifecycleRegression.test.ts` | `PARTIAL` | Live `mpv.exe` / OS file picker blocked (`BLK-001`) |
| `FG-16` | HTTPS Stream URL Loading | `D01, D09` | 01, 07 | Inspected | `validation.rs` (unit only) | `FAIL` | `DEF-025` (DNS rebinding risk, no UI exposure) |
| `FG-17` | Embedded `mpv` Transport, Volume, Freeze Frame | `D09, D11, D13` | 07, 09, 10 | Inspected | `mpv_ipc`, `mpv` (`19`), `audioDelay`, `loopAndMute`, `mediaPlayback.test.mjs` | `FAIL` | `DEF-026` (`WindowEvent::Destroyed` skips `mpv.stop_and_clear()`), `mpv/process.rs` 0 tests |
| `FG-18` | Audio & Subtitle Tracks, Styling, Arabic Fix | `D09, D28` | 07, 14 | Inspected | `subtitlePrefs` | `PARTIAL` | Visual/RTL check in Phase 14 |
| `FG-19` | Magic Sync & OpenSubtitles | `D08, D09, D14` | 07 | Inspected | `subtitle_sync`, `autosync` (`14`), `subtitles` (`4`, 1 ignored) | `PARTIAL` | Live OpenSubtitles ignored (`BLK-007`); `onlineSubtitles` regex-only |
| `FG-20` | Seekbar Thumbnails, Posters & Continue Watching | `D09, D11, D12` | 07, 08, 09 | Inspected | `thumbnails` (`7`), `resume.test.ts` | `PARTIAL` | Visual scrubber check in Phase 13 |
| `FG-21` | File Matching, Auto-Open & Scene Alignment | `D08, D29, D32` | 07, 18 | Inspected | `matching`, `media_align`, `fileMismatch`, `autoNext` | `PARTIAL` | `sparse_align.rs` 0 tests; `sourceAlignment.test.ts` regex-only |
| `FG-22` | Playlist, Queue, Auto-Next & Follow Episode | `D08, D09, D22` | 07 | Inspected | `queue`, `autoNext`, `seriesProgress` | `PARTIAL` | `syncAndPlaylist.test.ts` regex-only |
| `FG-23` | Smart Intro Skip & Outro Detection | `D08, D09` | 07 | Inspected | `intro_detect`, `intro` (`2`) | `PARTIAL` | `skipIntro.test.ts` regex-only |
| `FG-24` | Distributed Playback Sync (NTP/Drift/P2P) | `D08, D14, D29` | 07, 11, 18 | Inspected | `cloud_sync`, `syncplay`, `playback_sync_audit.test.ts` | `PARTIAL` | 2-PC live sync blocked (`BLK-001`) |
| `FG-25` | Party Voice Chat, DSP & UDP P2P Mesh | `D01, D06, D23` | 05, 15 | Inspected | `voice_dsp` (`39`), `voice` (`25`), `p2p` | `PARTIAL` | 15m/60m soak ignored (`BLK-006`); 2-PC/HW blocked (`BLK-001`, `BLK-004`); `DEF-023` |
| `FG-26` | Cloudflare TURN Fallback (UDP & TLS) | `D01, D06, D14` | 05, 11 | Inspected | `turn::tests` (`18` mock UDP/TLS) | `FAIL` | `DEF-022` (`RoomDO` per-WS quota DoS); live CF TURN blocked (`BLK-002`) |
| `FG-27` | Voice Calibration & Diagnostic WAV Capture | `D06, D12, D26` | 05, 10 | Inspected | `voice` (`diag_capture_aligner`) | `PARTIAL` | Live mic calibration requires HW (`BLK-004`) |
| `FG-28` | Party Room Chat, Ephemeral Images & History | `D01, D07, D12, D28` | 01, 06, 08 | Inspected | `chat_history::tests`, `room.test.js` | `FAIL` | `DEF-012` (`save_chat_image_file`), `DEF-024` (remote `chatEdit` bypasses 5m window) |
| `FG-29` | Direct Messages (DMs), E2EE & Link Previews | `D01, D07` | 01, 06 | Inspected | `dm_extras.rs` (unit) | `FAIL` | `DEF-001`, `DEF-002`, `DEF-019`, `DEF-020` |
| `FG-30` | Live Floating Reactions & Hotspots | `D07, D17, D23` | 06, 13, 15 | Inspected | `reactions.test.ts` (regex-only) | `PARTIAL` | Animation/visual inspection in Phase 13 |
| `FG-31` | Quick Room Polls | `D07, D38` | 06 | Inspected | `newFeatures.test.ts` | `NOT TESTED` | Store-level poll UI unmounted (`BLK-008`) |
| `FG-32` | Outro Episode Ratings | `D07, D11` | 06, 09 | Inspected | `ratings.test.ts` (mock) | `PARTIAL` | Visual overlay in Phase 13 |
| `FG-33` | Notification Management & Sound Effects | `D15, D16, D22` | 12 | Inspected | `notificationPrefs.test.mjs`, `soundEffects.test.ts` | `FAIL` | `DEF-032` (`playReactionSoundCue` bypasses quiet/notification prefs); `win_toast` blocked (`BLK-004`) |
| `FG-34` | Settings, Storage Domains, WebView2 & Chrome | `D01, D11, D18-D22, D27` | 01, 08-14 | Inspected (Storage/Cache/Lifecycle) | `persist`, `persistencePhase2`, `userdataSyncCoordinator` | `FAIL` | `DEF-012, DEF-026, DEF-027, DEF-028, DEF-029, DEF-030`; visual/resp/a11y in Batch 3 |
| `FG-36` | Auto-Updater & Standalone Windows SFX Installer | `D01, D25, D40` | 01, 16, 17 | Inspected | `epilod-installer-core` (`31/31`), `src-installer` (`4/4`), `updater::tests` (`4/4`) | `PARTIAL` | `SEC-004` TOCTOU & reparse/rollback verified in temp sandbox; live elevated SFX blocked (`BLK-005`); `DEF-038` (`qa-kit`) |
