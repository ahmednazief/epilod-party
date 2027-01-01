# Epilod Party — Playback & Sync End-to-End Audit Report

**Date:** 2026-12-13  
**Baseline:** `v0.4.3` (`7046ce4`)  
**Verdict:** **PASS WITH LIMITATIONS** (all automated TypeScript, Node, Worker, and Rust test suites pass after final edits; live physical multi-PC WAN playback and real video-file Skip Intro timing remain physically untested in this automated pass).

---

## 1. Confirmed Bugs Found & Fixed

| ID | Severity | Area | Root Cause | Fix & Regression Test |
|---|---|---|---|---|
| `PB-001` | **P1** | `WatchRoom.tsx`, `playbackResetStore.ts` | `loadVideoPath` called `resetMpvPlaybackDefaults` (resetting `mpv` itself), but never reset `usePlayerStore` (`speed`, `looping`, `aspectMode`, `audioDelaySecs`) or `useSubtitleStore` (`delaySecs`). `onMpvFileLoaded` then read the stale `looping: true` and re-enabled loop on the new movie/episode, and UI speed/sub-delay desynced from `mpv`. | Added `resetTransientStorePlaybackDefaults` in `src/lib/playbackResetStore.ts`, wired into `WatchRoom.tsx` `loadVideoPath`, and verified in `tests/playback_sync_audit.test.ts`. |
| `PB-002` | **P2** | `SubtitlePanel.tsx` | `handleDownloadOnline` awaited `subtitleDownloadOnline` without checking `sessionGen` or `selectedFilePath`, allowing a slow download to attach an old episode's subtitle to a newly switched episode. | Captured `startGen` and `startVideoPath` before `await subtitleDownloadOnline(...)` and aborted if either changed; verified in `tests/playback_sync_audit.test.ts`. |

---

## 2. Hypotheses (`PB-H1` – `PB-H16`) Verdicts

| ID | Hypothesis | Verdict | Evidence |
|---|---|---|---|
| `PB-H1` | Stale `mpv` event bleed across switches | **PASS (VERIFIED)** | `loadLifecycleGuardRef` (`shouldAcceptMpvLoadEvent`) + `prepare_for_load_with_req_and_frontend_gen` reject stale `file-loaded`/`eof`/`time`/`ended` events. |
| `PB-H2` | Rapid file/episode spam race | **PASS (VERIFIED)** | `loadGenRef` + `enqueueMpvLifecycle` + `tests/autoNext.test.ts` / `Phase 1 (1.5)` rapid 10x switch convergence. |
| `PB-H3` | Movie ↔ Series / per-file state leak | **CONFIRMED & FIXED (`PB-001`)** | `src/lib/playbackResetStore.ts`, `src/components/WatchRoom.tsx`, `tests/playback_sync_audit.test.ts`. |
| `PB-H4` | Room playhead reset to `0:00` on late join / different encode | **PASS (VERIFIED)** | `resolveEpisodeLoadSyncPlan` in `src/lib/autoNext.ts` (`shouldResetRoomToZero: false` when `compatiblePeers.length > 0`). |
| `PB-H5` | Simultaneous peer episode switch ping-pong | **PASS (VERIFIED)** | `resolveFollowPartyEpisode` deterministic tie-break & burst breaker (`Phase 1 (1.2)` in `tests/`). |
| `PB-H6` | Skip Intro intermittent miss across episodes | **PASS (SOURCE-REVIEWED)** | `WatchRoom.tsx:2289-2363` + `IntroDetectController::begin_run()` atomically cancel prior runs and only lock `introCheckedSigRef` once `durationRounded > 0` or segments exist. Live multi-episode FFmpeg audio-match timing remains physically untested. |
| `PB-H7` | Rapid seek snap-back | **PASS (VERIFIED)** | `SeekAccumulator` + `clientSeekSeq` (`shouldAcceptMpvTimeEvent`) in `src/lib/seekCoalesce.ts`. |
| `PB-H8` | Speed vs drift correction conflict | **PASS (VERIFIED)** | `syncSpeedGuard.ts` locks speed when synced; `DriftController` in `cloud_sync.rs` bounds adjustments to `±5%`. |
| `PB-H9` | Reconnect desync / spurious `file: null` | **PASS (VERIFIED)** | `RoomDO` `room.test.js` (`T1.1`–`T1.6`, `ROOM-04`) + `Phase 1 (1.4)` reconnect convergence. |
| `PB-H10` | Continue Watching vs live room playhead | **PASS (SOURCE-REVIEWED)** | `WatchRoom.tsx:1568-1620, 5008-5018` only applies local resume when `otherPeersWithFile.length === 0` (`!otherPeerLoaded`). |
| `PB-H11` | Stale subtitle auto-sync / online download | **CONFIRMED & FIXED (`PB-002`)** | `subtitleAutoSync` already guarded `sessionGen`/`selectedFilePath`; `handleDownloadOnline` fixed in `SubtitlePanel.tsx`. |
| `PB-H12` | Thumbnail orphan / wrong-episode cache | **PASS (SOURCE-REVIEWED)** | `TransportBar.tsx:292,312` cancels `cancelSeekbarThumbnails()` on file change/unmount. |
| `PB-H13` | Video surface / freeze-frame / resize desync | **PASS (VERIFIED)** | `WatchRoom.tsx:1503-1535` surface reconciliation + `mpvGetSurfaceState` + `tests/ui*` punch-through checks. |
| `PB-H14` | Host-only / Ready-check deadlock | **PASS (VERIFIED)** | `room.test.js` (`ROOM-04`, `ROOM-08`) + `RoomDO` grace window & auto-handoff. |
| `PB-H15` | Corrupt / missing file recovery | **PASS (SOURCE-REVIEWED)** | `WatchRoom.tsx:1682-1698` clears `loadInFlightRef`, resets surface state, surfaces `playerError` + toast. |
| `PB-H16` | Orphan `mpv`/`ffmpeg` cleanup on exit | **PASS (SOURCE-REVIEWED)** | `job_object.rs` Windows Job Object + `WindowEvent::Destroyed` teardown. |

---

## 3. Verification Results After Final Edits

| Suite | Result |
|---|---|
| `npx tsc --noEmit` | **PASS** (exit 0) |
| `node --test tests/*.test.ts` | **PASS** (all tests, including `tests/playback_sync_audit.test.ts`) |
| `npm --prefix server/epilod-sync test` | **PASS** (`5/5` files, `73/73` tests) |
| `cargo test -p epilod-core --quiet` | **PASS** (`245 passed; 0 failed` + `1 passed` integration test; no Rust changes after run) |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib --quiet` | **PASS** (`234 passed; 0 failed; 3 ignored`; no Rust changes after run) |
