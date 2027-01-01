# Epilod Live P2P Swarm Streaming — Architecture & Implementation Plan

> **Status:** Design finalized (39 engineering reviews + cross-audit). Phases 1–4 implemented and verified.

This document is the single source of truth for adding zero-cost, low-upload-friendly, hybrid Watch Room streaming to **Epilod Party**.

---

## 0. Non-Negotiable Invariants

1. **Zero incremental hosting cost (\$0):**
   - Zero video/audio bytes transit Cloudflare Workers, Durable Objects, D1, R2, or TURN servers (`turn.rs`).
   - `RoomDO` (`server/epilod-sync/src/room.js`) remains WebSocket-hibernation-safe: only rare lifecycle messages (`stream_start`, `stream_seek`, `stream_stop`, `stream_request`) touch `RoomDO` — never bitfields, chunks, or heartbeats.
   - `activeStream` is persisted via `saveState` **only** on `stream_start` and `stream_stop` (~2 SQLite writes per 2-hour movie) so state survives DO hibernation and host IP/VPN ghost eviction.
2. **Hybrid Watch Room (single room flow):**
   - No separate Home screen button or duplicate room type. Users with the local file watch natively (and act as Hot-Standby Failover + optional Mirror Super-Seeder); users without the file stream live in the same room with the same voice chat, chat, reactions, and Syncplay controls.
3. **Voice & Sync QoS above video:**
   - Video processing runs on a dedicated task fed by bounded `mpsc::channel(512)` with non-blocking `try_send` — never inline in the `p2p.rs` `tokio::select!` loop.
   - Video decryption uses an isolated `stream_aead_bucket`, never consuming `GlobalAeadBudget` or `voice_reserved_bucket`.
   - Strict send priority: `Voice + Sync > StreamCtrl > StreamBlock`.
   - Per-Peer LEDBAT + correlated global host backoff protects routers from bufferbloat.
4. **Security without compromises:**
   - `DEF-025` SSRF protection in `mpv_load_stream_url` stays untouched. Local loopback URLs are constructed exclusively inside Rust via `mpv_load_p2p_stream`.
   - `access-references` and `http-header-fields` (`X-Epilod-Token`) are enabled only under `_load_guard` for P2P streams and reset immediately on `mpv_load`, `mpv_load_stream_url`, and `mpv_stop`.
   - `init.mp4` and every `SegmentHeader` are Ed25519-signed by the host with a 128-bit random `session_id` and `wire_room` domain separation.
   - `X-Epilod-Token` travels in an HTTP header (never in the URL) and is additionally redacted in `error_report.rs`.
   - Zero shell injection: `ffmpeg.exe` is spawned directly via `Command::new` + `OsStr` args.
5. **Epilod UI/UX craft (`tests/uxAndBundle.test.ts` & `tests/i18n.test.ts`):**
   - Zero `backdrop-blur`, zero `linear-gradient`/`radial-gradient`, zero `<select>`, zero `alert()`, zero nested card boxes inside `RoomPanel`, zero legacy amber (`#E5A93C`/`#F0B94E`).
   - Zero extra widgets breaking the 5 `PlayBarTier`s in `TransportBar`; fullscreen idle shows zero stream chrome.
   - All Latin technical values inside Arabic UI are wrapped in `<span dir="ltr" className="inline-block">`.
   - Full `en.ts` / `ar.ts` parity with 6 Arabic CLDR plural categories.

---

## 1. File Map

### Pure Logic (`crates/epilod-core/src/` — gated with `#[cfg(feature = "full")]`!)
> **Critical CI invariant:** `epilod-installer-core` compiles `epilod-core` with `default-features = false`. Any module depending on crypto or media helpers **must** be gated with `#[cfg(feature = "full")]`.

| File | Responsibility | Phase |
|---|---|---|
| `crates/epilod-core/src/fmp4.rs` | Streaming fMP4 box splitter (`pipe:1`), `size == 1` 64-bit largesize, `styp`/`sidx`/`free`/`mfra` handling, `init.mp4` `mdhd.timescale` parser, in-place dual-`traf` `tfdt` adder (v0/v1), pure-Rust MP4 `stss` & MKV `Cues` keyframe indexers, exact CFR GOP grid (`compute_transcode_grid` / `align_seek_to_grid`). | 1 |
| `crates/epilod-core/src/mpv_ipc.rs` | `MpvEvent::DecoderFrameDropCount(u64)`, `set_p2p_stream_mpv_props_cmds`, `reset_p2p_stream_mpv_props_cmds`, `set_glsl_shaders_cmd` (JSON array), `set_hwdec_cmd`. | 1 |
| `crates/epilod-core/src/p2p_stream.rs` | `StreamCrypto` (directional ChaCha20Poly1305 keys, 12B AAD, `0x80..0xBF` 4B tag, `[u64; 16]` 1,024-pkt replay window, 1,100B blocks), Ed25519 `init.mp4` & `SegmentHeader` signing, Direct 1-to-1 / 3-Zone Cooperative Scheduler, Urgent Endgame (`<= 6` blocks), `reachable_peers_mask: u16`, Mirror Super-Seeder hysteresis, Per-Peer LEDBAT + correlated global backoff, DoS caps. | 2–3 |
| `crates/epilod-core/src/cloud_sync.rs` | `"p2pstream1"` capability + `activeStream` inside `Welcome`. | 2 |

### Windows Rust Backend (`src-tauri/src/`)

| File | Responsibility | Phase |
|---|---|---|
| `src-tauri/src/stream_viewer.rs` | `StreamViewerBuffer` (120 MiB cap including in-flight bytes, `Arc<[u8]>` zero-disruption eviction, 2-min back-buffer), RFC 8216 `#EXT-X-VERSION:7` Virtual VOD / Event `.m3u8` generator, hardened `127.0.0.1:0` HTTP/1.1 Keep-Alive server (`X-Epilod-Token` constant-time, `403` on `Origin`/bad `Host`, `405` non-GET/HEAD, `Range`/`206`/`416`, `410 Gone` for `< epoch_start_seg`, 90s Notify long-poll, never `503`), `watch::Receiver` cancel on epoch/stop. | 1 |
| `src-tauri/src/stream_host.rs` | `ffmpeg.exe`-only probe (no `ffprobe.exe`), 50ms dry-run HW encoder + Vulkan `libplacebo` probe, Smart Remux / Capped-VBR Transcode / Audio-Only arg builder, `pipe:1` splitter + `tfdt` shifter, `120s` backpressure + `~2×` smooth pacing above `30s`, `BELOW_NORMAL_PRIORITY_CLASS | CREATE_NO_WINDOW`, `JobObject`, `KeepAwakeGuard`, `child.kill().await`, 1× crash retry w/ encoder fallback, `speed < 1.15x` monitoring, asymmetric hysteresis (`15s` down / `90s` up). | 1 (local) / 2–4 |
| `src-tauri/src/power.rs` | Ref-counted RAII `KeepAwakeGuard` (`SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)`). | 1 |
| `src-tauri/src/error_report.rs` | Redact `X-Epilod-Token:` and `127.0.0.1:<port>/...` stream tokens in `sanitize_text`. | 1 |
| `src-tauri/src/mpv/ipc.rs` | Observe property #10 `decoder-frame-drop-count`, emit `mpv://paused-for-cache` and `mpv://decoder-frame-drops`. | 1 |
| `src-tauri/src/lib.rs` & `tray.rs` | `mpv_load_p2p_stream` (`is_epoch_reload` support, `DEF-025` intact), reset props + stop viewer on `mpv_load`/`mpv_load_stream_url`/`mpv_stop`, rate-limit bucket `"p2p_stream"`, stop host & viewer on `tray_quit` & `RunEvent::ExitRequested`. | 1 |
| `src-tauri/src/p2p.rs` | `stream_rx_peers` in `admit_udp_packet`, isolated `stream_aead_bucket`, `0x80..0xBF` `O(1)` demux -> `mpsc::channel(512)` `try_send`, `Arc<RwLock<Option<Arc<UdpSocket>>>>` updated in every `recreate_udp_socket`, `SO_RCVBUF`/`SO_SNDBUF` raised to `2–4 MB`, `last_stream_rx_ms` liveness, NAT migration, instant key purge on `Kick`/`peerLeft`, strict block against `TurnTransportSink`. | 2 |
| `src-tauri/src/cloud_sync/mod.rs` | Intercept remote seeks outside viewer RAM buffer inside Rust (`stream://big-seek-start`, `local_ready = false`), drive `stream_host` seeks from authoritative `state`, gate `DriftAction::SetSpeed(> 1.0)` on `buffered_ahead_ms >= 9_000`, stop `stream_host` directly on terminal disconnect/kick. | 2 |

### Cloudflare Signaling (`server/epilod-sync/src/room.js`)
- Add `"p2pstream1"` to `SERVER_CAPS`.
- Add `activeStream: null` in `defaultRoomState()`, saved via `saveState` **only** on `stream_start` and `stream_stop` (and cleared on `EMPTY_CLEANUP_ALARM_MS`).
- All stream messages strictly `< 500 bytes` (well under `MAX_MESSAGE_BYTES = 4096`).
- Server-stamps `hostUsername = att.username`; supports `replace: true` for atomic Auto-Next episode transitions without flashing `ViewportPlaceholder`.
- `stream_stop` checks `msg.sessionId === state.activeStream.sessionId` and clears `att.file` for `isStreamViewer` peers so room-empty timeline reset works cleanly.
- Ghost eviction preserves `activeStream`.
- `RATE_LIMITS.streamCtrl = { max: 6, windowMs: 10_000 }`; `stream_request` limited to 1 per 30s per user.
- `watcher` sockets are strictly blocked from `stream_*` commands and receive only `isStreaming: boolean` in `notifyWatchers()` and authorized `/peek`.
- `Welcome` includes `activeStream` for `p2pstream1`-capable clients (zero extra round-trip).

### Frontend UI / UX / SFX / Animations (`src/`)
- `PlaybackSource::P2pStream` disables `fileMismatch`, `autosync`, `sparse_align`, `intro_detect`, `generateSeekbarThumbnails`, `loop-file`, and prevents saving `127.0.0.1` URLs in `useResumeStore` (while keeping clean movie title for Discord RPC and `useRatingStore`).
- `syncReady.ts`: `isReady = buffered_ahead_ms >= min(6_000, remaining_ms - 500) || eofReached`.
- `syncSpeedGuard.ts`: `catchUpSpeedOverride` bounded to `1.0..1.08×`.
- `syncFileAnnounce.ts`: announces `isStreamViewer: true` with host's clean film title.
- `playerActions.ts`: unified `dispatchUnifiedSeek` for all 4 seek entry points (`←/→`, Scrubber/SkipIntro/Chapters, `replaySeek`, `resetToZero`).
- `WatchRoom.tsx`: `closedStreamSessionId`, `stream_host_stop()` before `leaveRoom()`/`applyDeepLinkInvite`, `handlePlayerCrashSync` reopens `mpv_load_p2p_stream`, `PausedForCache` separated from `userPaused` (shown only after `400ms`), `resetMpvPlaybackDefaults` resets `glsl-shaders` only on `new_session` (not `epoch_reload`).
- `ViewportPlaceholder.tsx`: `ep-glass-sheet` with `PresenceAvatar`, clean title, `<span dir="ltr">720p • ~450 MB/hr</span>`, explicit consent CTA **"شاهد البث مباشرة"**, secondary local file picker (or **"اطلب البث"** nudge). Auto-enables `Data Saver` when `isNetworkMetered()` is true.
- `FileMismatchBanner.tsx`: quick fallback button to switch to the live host stream.
- `RoomPanel.tsx` (unboxed, Liquid Glass): `GlassSwitchTrack` (**بث الفيلم للغرفة**), `SegmentedTabs` for quality (`تلقائي / توفير داتا / جودة عالية`) and data mode (`متوازن / توفير الباقة / دعم كامل`), `AppSignalBarsIcon` summary with technical stats strictly inside `GlassHoverTip`.
- `PlaybackPanel.tsx`: `CAS/FSR` toggle, manual `Anime4K` toggle (never auto-guessed), `Audio + Subtitles Only` emergency toggle.
- `FrozenVideoFrame.tsx`: `captureCleanFrozenFrame` -> `setCachedCleanFreezeFrame` (auto-closes `ImageBitmap` on release) -> hide `mpv` HWND -> `ep-glass-sheet` transition pill (`جاري الانتقال إلى 42:15`).
- `Scrubber.tsx`: soft `scaleX` buffer indicator (2-min back + forward buffer).
- `soundEffects.ts`: 5 Velvet-Glass cues (`streamStarted`, `streamStopped`, `streamReadyLock`, `streamRequestNudge`, `streamSeekLanded`) respecting `shouldPlaySoundCueWithPrefs` & `moviePlaying` ducking; silence on quality switches, swarm churn, and buffered host blips.
- `globals.css`: GPU-only (`transform`/`opacity`) animations using `--spring-soft`, `--spring-fluid`, `--ease-glass`, `--ease-calm`, and `prefers-reduced-motion`.

---

## 2. Wire Protocol & Security Spec (Phases 2–3)

- **Key derivation:** `K_ab = SHA-256("epilod-stream-v1" || x25519_shared || pub_a || pub_b || sid_a || sid_b || dir_byte)`.
- **Tag:** 4 bytes, first byte forced to `0x80..0xBF` (`(tag[0] & 0x3F) | 0x80`) — disjoint from STUN (`0x00..0x3F`) and TURN ChannelData (`0x40..0x7F`); fallback disambiguation by `(tag, src_addr)`.
- **AEAD:** `ChaCha20Poly1305` with 12-byte header (`tag[4] || seq[8]`) as AAD; nonce derived from `seq`.
- **Anti-replay:** `[u64; 16]` (1,024-packet sliding window).
- **Block payload:** `1,100` bytes (`~1,186` bytes on IPv6 — safe under WireGuard/PPPoE/4G/5G MTU).
- **Ed25519 Signatures:**
  - `session_id`: 128-bit random `[u8; 16]`.
  - `init.mp4`: `b"epilod-stream-init-v1" || wire_room || session_id || epoch || track_kind || sha256(init)`.
  - `SegmentHeader`: `b"epilod-stream-seg-v1" || wire_room || session_id || epoch || seg_idx || pts_ms || duration_ms || byte_len || sha256(seg) || track_kind`.
- **Host identity binding:** Viewer verifies `stream_start.hostEd25519Pub` matches the `ed25519_pubkey` authenticated in `EP2:V2` beacon for `hostUsername`.
- **DoS bounds:** `init.mp4 <= 256 KiB`, `Segment <= 4 MiB`, `chapters <= 100`, `PullRequest <= 64` blocks, host max `4` in-flight segments/peer, viewer max `8` incomplete segments simultaneously, stale `(session_id, epoch)` packets dropped immediately.

---

## 3. Swarm, Congestion Control & NAT Spec (Phases 2–3)

- **Room size adaptation:**
  - 2 peers (`Host + 1 Viewer`): Direct 1-to-1 fast mode (zero bitfield/stripe overhead).
  - 3+ peers: 3-Zone Cooperative Deficit Scheduler (no BitTorrent Tit-for-Tat so `Data Saver` mobile peers are never starved):
    - `Urgent (T..T+10s)`: fastest reachable peer + Urgent Endgame duplicate request for `<= 6` missing blocks after `1.5×RTT + 60ms`.
    - `Swarm (T+10s..T+45s)`: host sends each stripe once weighted by peer upload & data mode; viewers exchange blocks.
    - `Opportunistic (T+45s..T+120s)`: pre-fills in lobby & during Pause.
- **Mirror Super-Seeder & Partial Mesh safety:**
  - Track `reachable_peers_mask: u16` (sufficient for `MAX_ROOM_USERS = 16`). Host never offloads viewer C to mirror B unless B's mask confirms direct reachability to C.
  - Excludes `on_battery == true` and `Data Saver` peers.
  - Hysteresis: 10s sustained stability to promote, 5s grace before demote (2.5s on disconnect).
- **Co-Seeding in Transcode mode:** Matching local-file peers do **not** independently transcode (different GPU encoders produce different SHA-256 hashes). They act as **Hot-Standby Failover Host** (taking over after >15s host drop) and **Mirror Super-Seeder** of the host's signed segments.
- **LEDBAT:** Per-peer delay tracking via monotonic `Instant` (`now_ms`). Throttle peer send rate 15% when `rtt_delta > +25ms`; throttle host global video rate only when a majority of peers show correlated `+25ms` delta simultaneously.
- **NAT traversal order:** `LAN Direct` -> `IPv6 Direct` -> `UPnP/NAT-PMP/PCP` -> `Birthday Hole-Punching` -> `Swarm Peer Relay` (never TURN). If only 2 peers exist and both are behind symmetric CGNAT with no IPv6, fail clearly after 6s timeout with actionable guidance.

---

## 4. `ffmpeg.exe` & `mpv v0.42.0` Exact Pipeline Spec

- **Bundled binaries:** `ffmpeg.exe` + `mpv.exe v0.42.0` (no `ffprobe.exe`). Media metadata from `mpv` + 30ms `ffmpeg -hide_banner -i <path>` for `pix_fmt`, HDR/DV profile, and bitrate.
- **Encoder probe order (50ms dry-run):**
  `hevc_nvenc -> hevc_qsv -> hevc_amf -> hevc_d3d12va -> h264_nvenc -> h264_qsv -> h264_amf -> h264_d3d12va -> libx264 (veryfast)`.
- **Per-encoder rate control (never `-crf` on GPU, never `-tune zerolatency` on x264):**
  - NVENC: `-rc vbr -cq 28 -preset p4 -no-scenecut 1`
  - QSV: `-global_quality 28 -preset fast`
  - AMF: `-rc vbr_latency -qp_i 26 -qp_p 28 -quality speed`
  - D3D12VA: `-b:v <target>k`
  - libx264: `-crf 24 -preset veryfast -sc_threshold 0`
  - All with `-b:v <target>k -maxrate <1.35x>k -bufsize <2.5x>k`.
- **Exact CFR GOP & `#EXTINF` (eliminates 7.2s drift on 23.976fps):**
  - `23.976 fps` (`24000/1001`): `-g 72 -keyint_min 72` -> `#EXTINF:3.003000,`
  - `24 / 25 / 30 fps`: `-g 72 / 75 / 90` -> `#EXTINF:3.000000,`
  - `29.97 fps` (`30000/1001`): `-g 90 -keyint_min 90` -> `#EXTINF:3.003000,`
  - `60 / 59.94 fps` clamped to `30 / 29.97`.
  - `#EXT-X-VERSION:7`, `#EXT-X-TARGETDURATION:<ceil(max_EXTINF)>` (`4` for `3.003s`).
- **Grid-aligned seek:** Host ALWAYS starts `ffmpeg` at `aligned_start_secs = seg_idx * seg_duration_secs` (never `-output_ts_offset`, which breaks `-force_key_frames`). Rust shifts every `traf/tfdt` in-place by `+aligned_start_ticks` using each track's `mdhd.timescale` (`-video_track_timescale 24000`, audio `48000`). Viewer sets `mpv` `start = target_secs.max(aligned_start_secs + 0.020)` so float rounding never hits `seg_{N-1}` (`410 Gone`).
- **Video/Audio normalization:**
  - Strip `\\?\` when path length `< 250`.
  - `-hwaccel d3d11va` (no `-hwaccel_output_format d3d11`) for decode, auto-fallback to CPU.
  - `-map 0:V:0` (skips `attached_pic` covers) + `-map 0:<audio_ff_index>?` (absolute `MpvTrack.ff_index`, silent-safe) + Audio-Only source fallback (`-vn -c:a libopus -ar 48000 -b:a 96k`).
  - Even-dimension anamorphic scale: `scale='min(<max_w>,trunc(oh*dar/2)*2)':'min(<max_h>,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,format=nv12`.
  - BT.709 color tags: `-color_primaries bt709 -color_trc bt709 -colorspace bt709 -color_range tv`.
  - HDR10 / Dolby Vision Profile 5: `libplacebo` Vulkan when verified available, else downscale-first `zscale/tonemap=hable` (with warning for DV Profile 5 if Vulkan unavailable).
  - Audio: `libopus -ar 48000 -b:a 64k -ac 2` + clean ITU-R BS.775 stereo downmix (`+1.5dB` center, no aggressive `dynaudnorm` so `mpvSetDialogueBoost` stays clean) + `-metadata:s:a:0`.
  - Smart Remux (`-c:v copy`): only `{mp4, mkv, mov, m4v}` + `{h264, hevc}` 8-bit `yuv420p` + bitrate `<= target` + valid `stss`/`Cues`; `-ss (kf - 0.050).max(0.0) -noaccurate_seek`.
- **`mpv v0.42.0` IPC properties (NOT `[file]`-scoped — set via `set_property` under `_load_guard`):**
  - Enter P2P stream: `access-references=true`, `http-header-fields=["X-Epilod-Token: <secret>"]`, `demuxer-readahead-secs=15`, `demuxer-max-bytes="40MiB"`, `demuxer-max-back-bytes="15MiB"`, `start="<secs>"`. Do **NOT** reset `start` immediately after async `loadfile`.
  - Leave P2P stream (`mpv_load`/`mpv_load_stream_url`/`mpv_stop`): stop viewer first, reset `access-references=false`, `http-header-fields=[]`, `demuxer-readahead-secs=1`, `demuxer-max-bytes="150MiB"`, `demuxer-max-back-bytes="50MiB"`, `start="none"`.
  - `epoch_reload`: never call `reset_for_new_file()`, never clear `loaded`, never call `resetMpvPlaybackDefaults()`; re-attach active external subtitle, delays, and shaders on `FileLoaded`.
  - Shaders (`glsl-shaders`) passed as JSON array `["<path>"]` stored in `%LOCALAPPDATA%\com.epilod.party\cache\stream\` via `include_str!` (zero installer/partial-updater changes; MIT notices in `THIRD_PARTY_NOTICES.md`).
  - Monitor `decoder-frame-drop-count`: `> 15%` drops in first 10s -> auto `hwdec=no`.
- **Subtitles:** External `.srt/.ass` sent immediately via `sharedSubtitles`. Embedded text tracks (`srt/ass/vtt/mov_text` only — skip PGS/VobSub) extracted in a separate low-priority `-c:s copy` task so subtitle failures never kill video.

---

## 5. Phased Implementation Roadmap & Verification

1. **Phase 1 — Local Host → Loopback HTTP/1.1 → `mpv` (No P2P / No Cloudflare / No UI changes):**
   - `epilod-core/src/fmp4.rs`, `mpv_ipc.rs`, `mpv/ipc.rs`, `power.rs` `KeepAwakeGuard`, `error_report.rs` redaction, `stream_viewer.rs`, `stream_host.rs`, `lib.rs` + `tray.rs` wiring.
   - Verify: `cargo fmt --check`, `cargo test -p epilod-core`, `cargo test --workspace` (incl. real `ffmpeg.exe` tests skipped gracefully when absent in CI), `cargo clippy --all-targets -- -D warnings`, `cargo check --release` for both `src-tauri` and `src-installer`, `npm test`.
2. **Phase 2 — Direct P2P + LEDBAT + `RoomDO` + Core UI (1-to-1 / 1-to-2):**
   - `epilod-core/src/p2p_stream.rs`, `p2p.rs` integration (`admit_udp_packet`, `stream_aead_bucket`, `mpsc(512)`, `SO_RCVBUF` 4MB in `recreate_udp_socket`, TURN block), `cloud_sync/mod.rs`, `server/epilod-sync/src/room.js`, React UI + SFX + animations + i18n.
   - Verify: `vitest` (`room.test.js`), `cargo test --workspace` (`0.8 Mbps` + 5% loss LEDBAT simulation), `npm test`, `npm run build`.
3. **Phase 3 — Full P2P Swarm (Scale-Independent):**
   - 3-Zone Cooperative Scheduler, Urgent Endgame, `reachable_peers_mask: u16`, Mirror Super-Seeder (`on_battery` + hysteresis), Swarm Peer Relay, Hot-Standby Failover, lobby/pause pre-seeding, 1.5s pre-flight probe.
   - Verify: 10-peer Swarm simulation proving host upload stays `~1.1x` under partial-mesh NAT, `Data Saver`, and churn.
4. **Phase 4 — Polish & Power Features:**
   - Embedded `CAS/FSR` & manual `Anime4K` GLSL shaders (`include_str!`), `Audio-Only` emergency `-f tee` branch (spawned only when requested, `TcpListener` opened before `spawn`), decoupled MKV text subtitle extractor, Auto-Next pre-warm, `THIRD_PARTY_NOTICES.md`.
   - Verify: full CI matrix + real Windows multi-instance E2E test.
