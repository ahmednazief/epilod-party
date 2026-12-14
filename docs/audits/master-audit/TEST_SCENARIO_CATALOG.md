# Epilod Party — Master Test Scenario Catalog (`v0.4.3`)

**Audit Phase:** Phase 00 (Batch 1)  
**Purpose:** Central index of concrete verification scenarios mapped across Phases 01–20.

## Batch 1 Scenarios (`Phase 01` – `Phase 04`)
- **`TS-01.1` Test Infrastructure Truthfulness (`D35`):** Execute all 52 automated test files + Cargo workspace + `tsc`; classify regex-only, mock-only, flaky, and failing tests.
- **`TS-01.2` Security Authn/Authz & Trust Boundaries (`D01.1–1.2`):** Audit `RoomDO`, `PresenceDO`, `SquadDO`, `/oauth/*`, `/diag/admin/*`, `/peek`, `/watch`, `/presence-peek`, Ed25519 challenge-response, replay & downgrade protections.
- **`TS-01.3` App, Network, Crypto, Privacy & Supply-Chain Security (`D01.3–1.7`):** Audit arbitrary file R/W (`storage.rs`), SSRF (`mpv_load_stream_url`, `dm_fetch_link_preview`), CSP & WebView2 hardening, OAuth loopback (`oauth.rs`), `localStorage` plaintext secrets (`ep.dmEcdh.v1`, `ep.linkedAccount.v1`, `ep.watchSquadTokens.v1`, `ep.osApiKey`), XSS in chat/DMs, updater signing, dependency CVEs, and diagnostics PII redaction.
- **`TS-02.1` Identity Lifecycle & Corruption Safety (`D02`):** Verify DPAPI vault creation, transient lock retry, corrupt-vault non-overwrite, Friend Tag immutability, rotation lock.
- **`TS-02.2` OAuth Account Linking, Recovery & Unlink (`D02, D03`):** Verify Google/Discord PKCE, `state` validation, redirect URI enforcement, cloud vault upload/restore, unlink during active room/voice, multi-device conflict.
- **`TS-02.3` Membership, Verified Badges & Legacy Migration (`D03, D39`):** Verify `v1→v2` atomic migration, `.epilodbackup` sanitization/rollback, `VERIFIED_WATCHER_IDS` spoofing surface, `SquadDO`/WatchTogether membership, and all 21 legacy migration edge cases; document `N/A` commercial licensing + Future Security Readiness Checklist.
- **`TS-03.1` Friends Graph, Presence & Invitations (`D04`):** Verify request/accept/reject/cancel/block/unblock limits & races, 7-day decline cooldown, Friend Tag sharding (`hdir`), ghost presence, offline inbox, privacy modes, knocks, invites, and `friendsAndDm.test.ts` failure root cause.
- **`TS-04.1` Rooms, Host Control, Ready Gate & Watch Squads (`D05, D39`):** Verify room creation/collision reroll, password lockout (`4029`), `hostOnly`/`hostToken`/`HOST_RECONNECT_GRACE_MS`, `setAdmin`, `releaseHost`, ghost eviction, `EMPTY_CLEANUP_ALARM_MS`, capacity (`16`), `/peek`/`/watch` proof gating, and `SquadDO` create/join/leave/send authorization & persistence.

## Batch 2–4 Scenario Stubs (Expanded in Each Batch)
- **`TS-05.*`** Voice Input/DSP/Opus/UDP P2P/Cloudflare TURN UDP↔TLS fallback & quotas (`Phase 05`).
- **`TS-06.*`** Room Chat, DMs E2EE (`dmCrypto`), Media/Stickers, JSONL history, Arabic/RTL, Reactions, Polls, Ratings (`Phase 06`).
- **`TS-07.*`** NTP/Drift Sync, File Mismatch/Auto-Open, Alignment, Magic Sync, `mpv` HWND/IPC/Tracks/Thumbnails/Intro (`Phase 07`).
- **`TS-08.*`** Atomic writes, Reparse/Junction safety, Backup/Snapshots, Corrupt files (`Phase 08`).
- **`TS-09.*`** All 136 `localStorage` keys & User Preferences persistence parity + Settings conflicts (`Phase 09`).
- **`TS-10.*`** Startup/Watchdog/Deep-link/Shutdown/`KILL_JOB`/Sleep-Wake/Error Reporting (`Phase 10`).
- **`TS-11.*`** Worker/DO hibernation, alarms, rate limits, retries, backoff, malformed responses (`Phase 11`).
- **`TS-12.*`** Notification prefs, `win_toast`, quiet mode, `soundEffects.ts` (`Phase 12`).
- **`TS-13.*`** Live screenshot visual UI audit, component states, animations, shortcuts, dead buttons (`Phase 13`).
- **`TS-14.*`** 7 viewport resolutions (`800×600`..`2560×1440`), Mini Mode, A11y, Arabic/RTL (`Phase 14`).
- **`TS-15.*`** CPU/Memory/GPU/Rerender/Leak audit & bounded performance profiling (`Phase 15`).
- **`TS-16.*`** Installer ACL/reparse/upgrade/uninstall & Updater partial/full/TOCTOU/signing (`Phase 16`).
- **`TS-17.*`** Windows 10/11 compatibility, version lockstep & production readiness (`Phase 17`).
- **`TS-18.*`** All 22 integration pairs & Rust/JS concurrency race audit (`Phase 18`).
- **`TS-19.*`** Isolated failure injection & Chaos Scenarios A, B, C, D (`Phase 19`).
- **`TS-20.*`** Historical fix regression audit & Final Executive Acceptance (`Phase 20`).
