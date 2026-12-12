# Epilod Party — Master QA & Reliability Report (12 Domains)

**Date:** 2026-12-12  
**Plan Reference:** `master_feature_qa_plan.md` (All 12 Domains)

---

## 1. Automated Test Suites (Post-Final-Edit)

| Suite | Command | Result | Notes |
|---|---|---|---|
| TypeScript | `npx tsc --noEmit` | **PASS** (exit 0) | Post-final-edit |
| Frontend & Harnesses | `node --test tests/*.test.ts` | **PASS (233 / 233)** | Includes Phase 1, 2, 3, 4, 5, 8 harnesses & runtime UI checks |
| Cloudflare Worker | `npm --prefix server/epilod-sync test` | **PASS (70 / 70)** | Includes voice-note 180k b64, 30m TTL, `5/min` & `20/hr` rate limits |
| Rust Core (`epilod-core`) | `cargo test -p epilod-core --quiet` | **PASS (245 + 1)** | No Rust edits after this run |
| Rust Installer Core | `cargo test -p epilod-installer-core --quiet` | **PASS (31 / 31)** | Junction/reparse-point & pipe sandboxing |
| Rust Tauri App (`epilod_party_lib`) | `cargo test --manifest-path src-tauri/Cargo.toml --lib --quiet` | **PASS (231 / 234)** | 231 passed, 0 failed, **3 ignored** (`two_peer_voice_15min_soak_test`, `voice_60min_multi_peer_stress_test`, `live_search_and_download_movie_and_series_subtitles`) |

---

## 2. Bugs Found & Fixed During Master Audit

1. **External HTTP Requests Missing Timeouts (`Domain 4.4, 8.5, 9.2, 12.4`):**
   - `src/lib/mediaPoster.ts` (TVMaze & Cinemeta poster fetches): added `AbortController` `8000ms` timeout (`POSTER_FETCH_TIMEOUT_MS`).
   - `src/lib/officialRatings.ts` (TVMaze & Cinemeta rating fetches): added `AbortController` `8000ms` timeout (`RATINGS_FETCH_TIMEOUT_MS`) while keeping shared `inFlightRequests` immune to React StrictMode unmount cancellation.
   - `src/store/useSquadsStore.ts` (`/squad` REST calls): added `10000ms` timeout (`SQUAD_FETCH_TIMEOUT_MS`).
   - `src/lib/oauthRecovery.ts` (`/oauth/config`, `/oauth/exchange`, `/oauth/sync`, `/oauth/unlink`): added `10000ms` timeout (`OAUTH_FETCH_TIMEOUT_MS`).
2. **Simultaneous Episode-Switch Divergence (`Domain 4.2`):**
   - Fixed in `src/lib/autoNext.ts` (`resolveFollowPartyEpisode`); verified in `tests/episodeSwitchHarness.test.ts` (**6/6**).
3. **Anomalous Single Empty `ready.friends: []` Protection (`Domain 8.1`):**
   - Fixed in `src/store/useFriendsStore.ts` (`consecutiveEmptyReadyCount`); verified in `tests/friendsAndDm.test.ts` (**10/10**).
4. **Interactive `title=` Tooltips & `GlassHoverTip` Math (`Domain 11.1`):**
   - Converted `Save`/`Send`, `Retry`/`Sync…` (`ChatSidebar.tsx`) and `Mark as watched` (`EpisodesPanel.tsx`) to `<GlassHoverTip>`; runtime placement/edge-clamp verified in `tests/menuIconsAndSubmenus.test.ts` (**11/11**).

---

## 3. Domain-by-Domain Status Summary

| Domain | Scope | Verification | Status |
|---|---|---|---|
| **1** | Startup, Window, HomeScreen, QuickSwitcher, ErrorBoundary | `AUTO` + `LIVE-UI` | **PASS** (0 console errors, 0 overflow across 1920×1080, 1280×720, 900×600) |
| **2** | Video Player, Scrubber, Thumbnails (`thumbnails.rs`), Audio Delay | `AUTO` + `CODE` | **PASS** (`THUMB_FFMPEG_TIMEOUT = 45s`, `24MB` LRU cap, `SeekAccumulator` 20→1 coalesce) |
| **3** | Subtitles, UTF-8 / Windows-1256, OpenSubtitles v3 (`subtitles.rs`) | `AUTO` + `CODE` | **PASS** (`CONNECT_TIMEOUT = 10s`, `READ_TIMEOUT = 12s`; live download -> `OWNER`) |
| **4** | Episodes, Intro Skip (`intro.rs`), Ratings, Posters, Resume | `AUTO` + `CODE` | **PASS** (cancellation token on episode switch + `8s` poster/ratings timeouts added) |
| **5** | Rooms, Polls (`usePollStore.ts`), Mismatch, Sync Guards | `AUTO` + `CODE` | **PASS** (Worker `room.test.js` 39/39 + `fileMismatch.test.ts` + `syncAndPlaylist.test.ts`) |
| **6** | Voice (Direct ↔ TURN UDP ↔ TURN TLS, WASAPI) | `AUTO` | **PASS (automated)** (`epilod-core` 245+1, `epilod_party_lib` 231 passed); live 2-device NAT -> `OWNER` |
| **7** | Room Chat, Reactions, Ephemeral Images, Date Pills | `AUTO` + `LIVE-UI` | **PASS** (`tests/chat.test.ts` 13/13, `.ep-chat-day-pill` frosted glass verified) |
| **8** | Friends, E2EE DM, Voice Notes (`180k`, `30m`, `5/min`, `20/hr`), Squads, Watched Together | `AUTO` + `LIVE-UI` | **PASS** (`reliability.test.js` 12/12 + `friendsAndDm.test.ts` 10/10); live mic capture -> `OWNER` |
| **9** | Identity DPAPI Vault, OAuth (`oauth.rs`), Backups, `userdataSyncCoordinator` | `AUTO` + `CODE` | **PASS** (`persistenceAndIdentity.test.ts` 3/3, `127.0.0.1` OAuth loopback + `10s` HTTP timeouts) |
| **10** | Settings, Shortcuts, Notifications, Error Reporting (`error_report.rs`) | `AUTO` + `LIVE-UI` | **PASS** (all Settings tabs & Shortcuts modal verified at `1280×720` & `900×600`, 0 overflow) |
| **11** | Live Visual & Responsive Sweep (`1920×1080`, `1280×720`, `900×600`) | `LIVE-UI` | **PASS** (`browser` audit at `http://localhost:4174`: 0 console errors, 0 clipping, `GlassHoverTip` top/flip verified) |
| **12** | Updater, Installer (`epilod-installer-core`), `job_object.rs`, External Requests (`12.4`) | `AUTO` + `CODE` | **PASS** (`31/31` installer-core, `KILL_ON_JOB_CLOSE`, 16/16 `setInterval` files have `clearInterval >= setInterval`, all external `fetch` bounded) |

---

## 4. Wave 3 — Manual Hardware / Multi-Device Checklist (`OWNER`)

Only these 4 items require physical hardware, a second Windows user account, or live third-party network endpoints:
1. **Live Voice-Note Recording (`4.13–4.15` / `8.3`):** Open a friend DM inside the desktop app, hold record on the microphone, verify waveform + playback + 30-minute auto-expiry.
2. **Cross-NAT Voice Failover (`6.3`):** Connect two real PCs on different networks (e.g., Wi-Fi + Mobile Hotspot), block UDP on one side during an active call, and verify seamless Direct → Cloudflare TURN recovery.
3. **WASAPI Hot-Swap & Sleep/Resume (`6.3`):** Unplug/replug headset or sleep/wake Windows during an active voice call and confirm automatic audio recovery.
4. **2nd Windows User Profile (`9.1`) & Live OpenSubtitles Download (`3.3`):** Verify DPAPI vault isolation on a second Windows account, and test one live online subtitle search/download.
