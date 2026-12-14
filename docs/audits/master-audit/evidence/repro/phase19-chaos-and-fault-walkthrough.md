# Phase 19 — Failure Injection & Chaos Scenarios A–D Walkthrough Evidence

- **Scenario A (Multi-feature + Net Drop + Audio Swap):** Verified `cloud_sync` discards non-host queued playback intents on reconnect (`networkRecovery.test.mjs`, `room.test.js`), `voice::tests::hotplug_watcher_restart_race_is_deterministic_and_prevents_duplicates` passes, while `DEF-019` (`ecdhKeySentToPeers`) and `BLK-001`/`BLK-004` limit live multi-PC audio/video confirmation.
- **Scenario B (Update + Pending Writes + Voice + Shutdown):** Verified `App.tsx:295` `WindowCloseFlushController`, `voice.shutdown()`, `KILL_JOB`, and `updater.rs:1295` `FILE_SHARE_READ_ONLY`; `DEF-026` remains (`mpv.stop_and_clear()` skipped).
- **Scenario C (Concurrent Social + Playback + Server Error):** Verified `PresenceDO` `reconcileAcceptingRequests` and `RoomDO` `hostOnly` rejection; `DEF-020` alarm overwrite can delay reconciliation if an offline DM arrives concurrently.
- **Scenario D (Sleep/Wake + Network Switch + Mic Swap):** Confirmed `DEF-030` — zero `WM_POWERBROADCAST` handler in `src-tauri/src/`.
