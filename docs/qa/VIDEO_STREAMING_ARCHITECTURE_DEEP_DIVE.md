# Epilod Party — Video Streaming Architecture Deep Dive

> **Investigation Mode:** READ-ONLY reverse engineering of the actual codebase as of `2026-12-29` (no implementation, refactoring, or optimization performed).
>
> **Scope:** Complete end-to-end engineering analysis of Epilod Party's live video streaming system across Rust (`crates/epilod-core`, `src-tauri`), Cloudflare Workers / Durable Objects (`server/epilod-sync`), `mpv` / `ffmpeg` subprocesses, and the React/TypeScript frontend (`src/`).
>
> **Evidence Discipline:** Every quantitative figure in this report is explicitly tagged as one of:
> - **Measured in tests** — values asserted by repository tests or returned directly by tool inspection of bundled binaries.
> - **Calculated from code** — exact byte lengths, overheads, bitrates, timeouts, and caps derived algebraically from source constants.
> - **Inferred from architecture** — analytical scaling curves, latency components, and expected overhead ranges.
> - **Cannot currently be determined** — metrics requiring live WAN, real-GPU, or perceptual-quality instrumentation not present in the repo.

---

## 1. Executive Summary

Epilod Party's live video streaming feature is a **zero-incremental-hosting-cost (\$0), direct-UDP, encrypted fragmented-MP4 (fMP4) P2P Swarm** paired with a **hardened local loopback HTTP/1.1 HLS v7 Virtual VOD server feeding `mpv.exe`**.

### Core Architectural Facts (Verified from Source)
- **Host encoding:** Spawns bundled `ffmpeg.exe` (`N-128766-gcd4e96eb3`, 108,471,296 bytes) directly without a shell, outputting fragmented MP4 (`frag_keyframe+empty_moov+default_base_moof`) over `stdout` (`pipe:1`) with **zero temporary video files on disk**. Uses **Smart Remux** (`-c:v copy`) only when container, codec, 8-bit `yuv420p`/`nv12`, bitrate, and keyframe-interval uniformity checks all pass; otherwise performs **Transcode** with exact CFR GOP grids (~3.000s / 3.003s) and a 9-encoder probe ladder (`hevc_nvenc -> hevc_qsv -> hevc_amf -> hevc_d3d12va -> h264_nvenc -> h264_qsv -> h264_amf -> h264_d3d12va -> libx264`).
- **Transport isolation:** **Zero video/audio bytes, fMP4 segments, block bitfields, or stream heartbeats touch Cloudflare Workers, Durable Objects, D1, R2, or TURN.** `StreamTransportHandle` holds only direct `sock_v4`/`sock_v6` UDP sockets. All stream packets are encrypted hop-by-hop with directional `ChaCha20-Poly1305` (`0x80..=0xBF` 4-byte wire tags, 12-byte AAD, 1,024-packet replay window) and authenticated end-to-end with host `Ed25519` signatures over `init.mp4` and every `StreamSegmentHeader`.
- **Cloudflare `RoomDO` signaling:** Carries **only 3 stream message types** (`streamStart`, `streamStop`, `streamRequest`) — strictly `< 500` bytes metadata — plus existing Syncplay transport (`play`, `pause`, `seek`, `state`, `file`) and `p2pSignal` beacons (`~EP2:V2:`).
- **Viewer playback:** Reassembles `1,100`-byte UDP blocks (with optional interleaved XOR FEC `stride = 4`, orphan buffer, and NACK/PullRequest recovery) into a **120 MiB bounded RAM ring (`StreamViewerBuffer`)**, exposes an authenticated `127.0.0.1:0` HTTP/1.1 Keep-Alive RFC 8216 HLS v7 Virtual VOD server (`X-Epilod-Token`, `Notify` long-poll up to 90s), and feeds `mpv.exe` (`v0.42.0-38-gbcde6b93c`, 121,794,560 bytes) embedded in a Win32 child `HWND`.
- **Multi-viewer topology:** Direct 1-to-1 fast path for 2 peers; conditional 3-zone Cooperative Swarm with weighted host striping, Mirror Super-Seeders, and 1-hop Peer Relay (`MAX_RELAYED_VIEWERS_PER_HELPER = 2`) when a healthy mesh exists (`has_healthy_mesh`). Falls back to linear star unicast when peers are behind symmetric CGNAT / cannot reach each other.
- **Adaptation:** 10-rung ABR ladder (`80 kbps / 240p` to `3,800 kbps / 1,080p`), LEDBAT delay-based per-peer pacing (`75ms` target queue, `40ms` + `48 kbps` reserve when voice is active), optional **Dual-Tier Simulcast** (spawns a 2nd `80 kbps / 240p` `ffmpeg.exe` branch for isolated slow viewers), and emergency **Audio-Only** (`-f tee` TCP loopback branch at `96k` Opus).

### Major Code-vs-Design-Doc Discrepancies Found
Existing documentation (`docs/P2P_STREAMING_ARCHITECTURE.md`) is out of sync with actual source in several critical places:

| Area | Claim in `docs/P2P_STREAMING_ARCHITECTURE.md` / Comments | Actual Implementation in Code |
|---|---|---|
| VBV `maxrate` / `bufsize` | `1.35x` / `2.5x` (`docs/P2P_STREAMING_ARCHITECTURE.md:135`) | `1.04x/0.55x` (`<=300k`), `1.06x/0.65x` (`<=500k`), `1.08x/0.70x` (`>500k`) (`src-tauri/src/stream_host.rs:396-404`) |
| `NVENC` rate control | `-rc vbr -cq 28 -preset p4` (`docs/P2P_STREAMING_ARCHITECTURE.md:130`) | 3 probed tiers (`HqMultipass`/`Balanced`/`Compat`); `-rc cbr` at `<=650k`, `-rc vbr -cq 0` above `650k` (`src-tauri/src/stream_host.rs:583-692`) |
| `d3d11va` HW decode | General decode with CPU fallback (`docs/P2P_STREAMING_ARCHITECTURE.md:145`) | Disabled for `<=1080p` H.264/HEVC, 10-bit `<=2048px`, and 4:2:2/4:4:4 chroma (`src-tauri/src/stream_host.rs:358-376`) |
| `RoomDO` `stream_seek` | Lists `stream_seek` message (`docs/P2P_STREAMING_ARCHITECTURE.md:13`) | **Does not exist** in `server/epilod-sync/src/room.js`; only `streamStart`, `streamStop`, `streamRequest` exist |
| `DriftAction::SetSpeed(>1.0)` gate | `buffered_ahead_ms >= 9_000` (`docs/P2P_STREAMING_ARCHITECTURE.md:59`) | `>= 4_500` ms (`src-tauri/src/cloud_sync/mod.rs:1984-1992`) |
| Cloud keepalive interval | Comment says `every 20s` (`src-tauri/src/cloud_sync/mod.rs:1348`) | `KEEPALIVE_INTERVAL = Duration::from_secs(8)` (`src-tauri/src/cloud_sync/mod.rs:48`) |
| Canonical swarm slot `1..=15` | Comment says "15 non-host slots" (`src-tauri/src/p2p.rs:232,252-255`) | `build_canonical_stream_slots` (`src-tauri/src/p2p.rs:9306-9322`) includes **all** participants including host, leaving max 14 viewers before slot-1 collision (`p2p.rs:233`) |
| `TURN` UDP docstrings | Comments say shared `sock_v4` & `SendIndication` fallback (`src-tauri/src/turn.rs:697,747`) | Production uses `allocate_turn_udp_dedicated` (separate socket) and always calls `bind_peer_channel` + `ChannelData` (`turn.rs:704-711,886`) |

---

## 2. Complete Architecture Overview

Epilod Party separates **signaling/sync** (Cloudflare Durable Objects), **media delivery** (direct encrypted P2P UDP), **voice fallback** (optional Cloudflare TURN, strictly isolated from video), and **local playback** (loopback HTTP/1.1 HLS v7 into `mpv.exe`).

```mermaid
flowchart TD
    subgraph HOST["Host Machine (Windows)"]
        HFILE["Local Video File (MP4/MKV/MOV/M4V/etc.)"]
        HFF["ffmpeg.exe (pipe:1 fMP4) + optional 2nd Dual-Tier / -f tee Audio"]
        HSPLIT["Fmp4StreamSplitter + shift_moof_tfdt_in_place"]
        HCTRL["StreamHostController (seg_cache: 80, LEDBAT, SwarmScheduler)"]
        HTRANS["StreamTransportHandle (ChaCha20Poly1305, 0x80..0xBF, direct only)"]
        HSOCK["UDP sock_v4 / sock_v6 (4 MiB SO_RCVBUF / SO_SNDBUF)"]
        HSUB["stream_subtitles.rs (-c:s copy / srt)"]
        HFILE --> HFF
        HFF -->|"stdout pipe"| HSPLIT
        HFF -.->|"optional tee TCP 127.0.0.1:0"| HCTRL
        HSPLIT --> HCTRL
        HCTRL --> HTRANS
        HTRANS --> HSOCK
        HFILE -.-> HSUB
    end

    subgraph CF["Cloudflare Workers / Durable Objects ($0 media)"]
        ROOMDO["RoomDO (SQLite activeStream, streamStart/Stop/Request, Syncplay, p2pSignal)"]
        TURN["Cloudflare TURN (Voice/Control fallback ONLY - NO video)"]
    end

    subgraph VIEWER["Viewer Machine (Windows)"]
        VSOCK["UDP sock_v4 / sock_v6 (4 MiB SO_RCVBUF / SO_SNDBUF)"]
        VTRANS["StreamTransportHandle (open_from_addr, ReplayWindow1024)"]
        VCTRL["StreamViewerController (SegmentAssembler, XOR FEC, OrphanBuf)"]
        VBUF["StreamViewerBuffer (120 MiB RAM ring, 40-seg back-buffer)"]
        VHTTP["Loopback HTTP/1.1 HLS v7 (127.0.0.1:0, X-Epilod-Token)"]
        VMPV["mpv.exe v0.42.0 (HWND + GLSL shaders + hwdec)"]
        VUI["React/TS UI (WatchRoom, StreamPanel, LoadingCurtain, FrozenFrame)"]
        VSOCK -->|"mpsc(512) try_send"| VTRANS
        VTRANS --> VCTRL
        VCTRL --> VBUF
        VBUF --> VHTTP
        VHTTP -->|"GET /{epoch}/stream.m3u8, init.mp4, seg_*.m4s"| VMPV
        VCTRL -.->|"Tauri events"| VUI
        VMPV -.->|"IPC events"| VUI
    end

    HSOCK <==>|"Direct Encrypted UDP (IPv6 / LAN / WAN / 1-hop Peer Relay)"| VSOCK
    HCTRL -.->|"JSON metadata < 500B (WSS)"| ROOMDO
    ROOMDO -.->|"JSON metadata + Welcome + Syncplay (WSS)"| VUI
    HSUB -.->|"sharedSubtitles (P2P/Sync)"| VUI
    TURN -.->|"Isolated (voice_rx_peers / turn_evt blocks stream tags)"| VSOCK
```

### Voice P2P/TURN vs. Video Streaming Boundary

| Dimension | Voice / Room Control P2P | Video Streaming (`p2p_stream`) |
|---|---|---|
| **UDP Sockets** | Shared `sock_v4` / `sock_v6` (`src-tauri/src/p2p.rs:4332-4381`) | Shared `sock_v4` / `sock_v6` (`src-tauri/src/p2p.rs:4371-4381`) |
| **NAT Traversal & Beacons** | Shared STUN/UPnP/PCP/NAT-PMP/IPv6/Birthday hole-punch & `~EP2:V2:` beacons | Reuses `is_direct_peer(p)` addresses synced every 120ms tick (`p2p.rs:8164-8172`) |
| **Crypto & Wire Tags** | Separate `P2pCrypto` / voice cipher | Separate `StreamCrypto` with 4B tag masked to `0x80..=0xBF` (`epilod-core/src/p2p_stream.rs:20-21,217-284`) |
| **AEAD Rate Budget** | Per-peer `voice_reserved_bucket` / `control_reserved_bucket` + `GlobalAeadBudget` | Isolated single global `stream_aead_bucket` (`6000` burst, `3000/s`) (`p2p.rs:145,168-172`) |
| **TURN Relay** | Supported (`turn.rs`, UDP dedicated + TLS `:443`, voice capped at 28 kbps) | **Strictly excluded** from TX (`send_packet` has no TURN sink) and `turn_evt` RX (`p2p.rs:4830-4841`); legacy `sock_v4` unwrap gap noted in §6.4 |
| **1-Hop Peer Relay** | `VoiceRelayForward` / chat `ttl = 1 -> 0` | `StreamPacket::RelayForward` (`MAX_RELAYED_VIEWERS_PER_HELPER = 2`) |

---

## 3. Component Inventory

Every verified component participating in video streaming is cataloged below with all 7 required engineering attributes.

### 3.1 Pure-Rust Core (`crates/epilod-core/src/`)

| Component / File | 1. Responsibility | 2. Inputs & Outputs | 3. Dependencies | 4. Communication | 5. Lifecycle | 6. Failure Handling | 7. Resource Implications |
|---|---|---|---|---|---|---|---|
| `fmp4.rs` (`Fmp4StreamSplitter`, `shift_moof_tfdt_in_place`, `compute_transcode_grid`, keyframe indexers) | Incremental fMP4 box parsing (`pipe:1`), `tfdt` timestamp shifting, CFR GOP grid math, MP4 `stss`/`stts` & MKV `Cues` keyframe indexing. | **In:** Raw fMP4 byte slices, file paths, fps ratios. **Out:** `Fmp4Chunk::Init`/`Segment`, shifted PTS, `TranscodeGrid`, keyframe vectors. | Pure `std` only (`#[cfg(feature = "full")]`). | Direct synchronous function calls. | Per-epoch stateful splitter (`Fmp4StreamSplitter`). | Rejects boxes `> 4 MiB`, init `> 256 KiB`, `size == 0` unbounded boxes, missing `stss`/`Cues`; returns `Err(String)`. | Zero subprocesses; single in-place mutation of `tfdt` keeps `trun.data_offset` intact. Keyframe index read capped at `16 MiB`. |
| `p2p_stream.rs` (`StreamCrypto`, `StreamPacket`, `InitSegmentAssembler`, `StreamSegmentAssembler`, `PerPeerLedbatPacer`, `HostUplinkCoordinator`, `SwarmScheduler`, `FailoverCoordinator`, XOR FEC, ABR ladder) | Wire framing (20 packet types), directional AEAD crypto, 1,024-pkt replay window, Ed25519 init/seg signing, interleaved XOR FEC, LEDBAT congestion control, 3-zone swarm scheduling, ABR ladder. | **In:** Plaintext/ciphertext packets, RTT/loss samples, `SwarmAdvert`/`SwarmStatus`. **Out:** Sealed datagrams, `AssembleResult`, pacing decisions, stripe targets, ABR rungs. | `chacha20poly1305`, `sha2`, internal `ed25519`. | In-process synchronous calls from host/viewer async tasks. | Created per peer (`StreamCrypto`), per session (`HostUplinkCoordinator`, `SwarmScheduler`), per epoch (`StreamSegmentAssembler`). | Drops stale `(session_id, epoch)`, bad tags/replays/SHA-256; rejects nested `RelayForward`; enforces caps (`8` in-flight segs/viewer, `256 KiB` init, `4 MiB` seg). | Heap-allocates segment reassembly buffers up to `8 × 4 MiB` worst case; `[u64; 16]` replay window = 128B/peer. |
| `p2p.rs` (`~EP2:V2:`, `P2pIdentity::try_establish_stream_with_psk`, `compute_birthday_probe_ports`) | Signed peer beacon encoding/verification, X25519 DH + optional room PSK derivation of `StreamCrypto`, candidate priority & birthday port math. | **In:** Room code, username, X25519/Ed25519 keys, candidates, timestamps. **Out:** Signed beacons, `StreamCrypto`, probe port lists. | `x25519-dalek`, `sha2`, `ed25519`. | Synchronous calls from `src-tauri/src/p2p.rs`. | Session-scoped identity, periodic beacons. | Rejects non-contributory X25519 keys, bad Ed25519 sigs, clock skew `> 300s`, invalid IPs. | Minimal CPU/RAM (one-time DH per peer session). |
| `cloud_sync.rs` (`CloudStreamInfo`, `CloudClientMsg`, `CloudServerMsg`, `ClockSyncEstimator`, `DriftController`, `update_stream_micro_stretch`) | Wire schemas for room signaling, NTP 4-timestamp clock sync, cloud-resilient drift control, viewer micro-stretch hysteresis. | **In:** JSON frames, RTT/position/buffer samples. **Out:** Typed enums, `DriftAction`, micro-stretch bool. | `serde`. | Direct calls from `src-tauri/src/cloud_sync/mod.rs`. | Per cloud session. | Pure serde deserialization (no custom `CloudStreamInfo` sanitization; relies on server). | Negligible (16-sample clock ring). |
| `mpv_ipc.rs` (`set_p2p_stream_mpv_props_cmds`, `reset_p2p_stream_mpv_props_cmds`, `set_p2p_cinema_restore_cmds`, `set_glsl_shaders_cmd`, `set_hwdec_cmd`, `launch_args_with_fonts`, `MpvIpcLoadTracker`, `PendingSeekTracker`) | Generates `mpv` JSON IPC commands and CLI launch args; parses events including `decoder-frame-drop-count` and `paused-for-cache`. | **In:** Token, URL, shaders, `hwdec`, raw IPC JSON lines. **Out:** JSON IPC command payloads, typed `MpvEvent`s. | `serde_json`. | Direct calls from `lib.rs` and `mpv/{mod,ipc}.rs`. | Per `mpv` process / per load. | `MpvIpcLoadTracker` fails closed on ambiguous overlapping replies without `playlist_entry_id`. | Negligible. |

### 3.2 Windows Rust Backend (`src-tauri/src/`)

| Component / File | 1. Responsibility | 2. Inputs & Outputs | 3. Dependencies | 4. Communication | 5. Lifecycle | 6. Failure Handling | 7. Resource Implications |
|---|---|---|---|---|---|---|---|
| `stream_host.rs` (`StreamHostController`, `spawn_host_p2p_pump`, `build_ffmpeg_args`, `probe_encoders_cached`, `probe_media_file`, `PerPeerSendQueues`) | Manages host `ffmpeg.exe` lifecycle (Smart Remux, Transcode, Audio-Only, Dual-Tier Simulcast), probes encoders/media, shifts `tfdt`, signs & caches segments, paces outbound UDP via LEDBAT + ABR + FEC + Swarm. | **In:** Local file path, quality target, `HostP2pEvent`, inbound `StreamPacket`s. **Out:** Encrypted UDP stream packets, `stream://bitrate-adapted` events, `StreamSwarmStatsDto`. | `epilod-core`, `p2p.rs`, `power.rs`, `job_object.rs`, `ffmpeg.exe`, `tokio`. | `mpsc(64)` `HostP2pEvent`, `mpsc(512)` inbound UDP, `mpsc(16)` `HostControlReq`, `RwLock<Option<Arc<StreamTransportHandle>>>`. | Hosted singleton in `AppState`; active session created on `start_p2p_stream`, restarted on seek/ABR/audio-branch, torn down on `stop()` / `ExitRequested` / terminal cloud disconnect. | 7-attempt fallback (`d3d11va -> libplacebo -> zscale -> bypass HDR -> NVENC Compat -> encoder.fallback()`), `kill_on_drop`, `JobObject`, `child.kill().await`, `LowTierDisabled` fallback. | High host CPU/GPU during transcode (2× FFmpeg in Dual-Tier); up to 80 main + 80 low-tier + 40 audio cached segments in RAM; `KeepAwakeGuard` holds system awake. |
| `stream_viewer.rs` (`StreamViewerController`, `StreamViewerBuffer`, `handle_http_connection`) | Joins P2P stream, reassembles blocks (XOR FEC + orphan buffer + NACK/PullRequest), serves hardened `127.0.0.1:0` HTTP/1.1 HLS v7 Virtual VOD with `Notify` long-poll, forwards 1-hop swarm blocks. | **In:** Inbound UDP `StreamPacket`s, HTTP `GET`/`HEAD` requests from `mpv.exe`. **Out:** HTTP/1.1 HLS playlist/init/segments, `stream://big-seek-ready`, `stream://epoch-reload`, `stream://nat-blocked`, `stream://failover-promote`. | `epilod-core`, `p2p.rs`, `tokio::net`. | `mpsc(512)` inbound UDP, `Arc<RwLock<StreamViewerBuffer>>`, `Notify`, `watch::channel<u64>`, Tauri `Emitter`. | Singleton in `AppState`; server bound on `start_session`, aborted on `stop()` / `mpv_load` / `mpv_stop` / `ExitRequested`. | Constant-time `X-Epilod-Token`, `403` on `Origin`/bad `Host`, `405` non-GET/HEAD, `410 Gone` + `300ms` grace on stale epoch, `90s`/`45s` long-poll timeouts (never `503`). | Bounded `MAX_VIEWER_RAM_BYTES = 120 MiB` (`Arc<[u8]>`, 40-seg back-buffer), `MAX_ORPHAN_BYTES = 512 KiB`, `MAX_HTTP_HEADER_BYTES = 8 KiB`. |
| `stream_subtitles.rs` | Extracts up to 4 embedded text subtitle tracks (Arabic -> English -> order) in a separate low-priority `ffmpeg.exe` process. | **In:** Media file path. **Out:** `Vec<ExtractedSubtitleDto>` in `%LOCALAPPDATA%\com.epilod.party\cache\stream\subs`. | `ffmpeg.exe`, `job_object.rs`, `stream_host::normalize_ffmpeg_input_path`. | Async Tauri command `stream_extract_embedded_subtitles`. | One-shot per stream start / auto-next episode. | `8s` probe / `20s` extract timeout; skips bitmap codecs (PGS/VobSub/DVB); deletes failed/`>2 MiB`/0-byte outputs; never affects video. | Low priority (`BELOW_NORMAL_PRIORITY_CLASS`), max `2 MiB/track`, keeps max `20` cached files. |
| `stream_shaders.rs` + `shaders/{cas_fsr,anime4k_lite}.glsl` | Clean-room GLSL shaders embedded via `include_str!` and materialized lazily when enabled. | **In:** `cas_fsr`, `anime4k` bools. **Out:** Ordered file paths `[cas_fsr?, anime4k?]`. | `storage::write_atomic`. | Called by `mpv_set_stream_shaders`. | Lazy on-demand disk write. | Returns empty `Vec` with zero I/O when both disabled. | Tiny disk footprint; GPU shader cost during `mpv` render (5-tap CAS/FSR, 9-tap Anime4K Lite). |
| `p2p.rs` (`StreamTransportHandle`, P2P actor loop) | Owns direct `sock_v4`/`sock_v6` UDP sockets (`4 MiB` buffers), NAT traversal, `~EP2:V2:` verification & pinning, `StreamCrypto` registry, canonical slot mapping, packet demux & `dispatch_inbound`. | **In:** UDP datagrams, `P2pControlCmd`, `StreamPacket`s. **Out:** Encrypted UDP datagrams, `mpsc(512)` handoff to stream tasks. | `epilod-core`, `turn.rs`, Windows Winsock `setsockopt`/`WSAIoctl`. | `tokio::select! { biased; }`, `RwLock`, `mpsc(512)` `inbound_tx`. | Per room session; hoisted outside transient WS reconnects. | Socket recreate on path-lost WSA errors / IP change / wake jump; 22s absent-peer grace; explicit TURN `turn_evt` stream block. | `4 MiB` RX + `4 MiB` TX buffers per socket (v4 & v6); single global `stream_aead_bucket` (`6000` burst, `3000/s`). |
| `turn.rs` | RFC 5766 TURN relay over dedicated UDP or TLS `:443` **for voice & room control only**. | **In:** TURN credentials, peer relay addresses. **Out:** Relayed voice/control frames (`turn_evt`). | `tokio-native-tls`, `hmac`, `md5`, `sha1`. | `mpsc(512)` `tls_rx`/`tx_out`. | Allocated lazily only when voice active & peers not direct; `40 min` preemptive realloc. | UDP blackhole probe (`600ms`/`420ms`/2 misses) flips to TLS; `Refresh(0)` on teardown. | Completely isolated from video stream TX and `turn_evt` RX. |
| `cloud_sync/mod.rs` | WebSocket client to `RoomDO`, clock sync, 500ms drift loop, forwards `streamStart`/`streamStop`/`streamRequest`, intercepts unbuffered viewer seeks, drives host seek & auto-buffer-hold. | **In:** `CloudServerMsg`, `SyncCommand`, `MpvController`/`Stream*Controller` state. **Out:** `CloudClientMsg`, Tauri events (`stream://*`), `mpv` pause/speed/seek. | `tokio-tungstenite`, `epilod-core`, `p2p.rs`, `stream_host.rs`, `stream_viewer.rs`. | Async tasks, `mpsc`, Tauri `Emitter`. | Per room connection (reconnecting inner loop; hoisted P2P outer loop). | Terminal disconnect/kick stops `stream_host` + `stream_viewer` + `p2p`; `5` claim rerolls on collision. | Very low CPU/bandwidth (500ms local drift timer; WS keepalive every 8s). |
| `lib.rs` & `tray.rs` | Registers 31 streaming/mpv Tauri commands, rate-limit buckets (`CommandRateGuard`), `DEF-025` SSRF validation, `mpv_load_p2p_stream`, `reset_p2p_stream_props`, shutdown hooks. | **In:** Frontend `invoke()` calls, tray actions, window events. **Out:** Command results, events. | All backend modules. | Tauri IPC, `AppState`, `.manage(Arc<Stream*Controller>)`. | App lifetime. | `RunEvent::ExitRequested` waits up to `800ms` to stop host+viewer. | Negligible. |
| `mpv/{mod,ipc,process,hwnd}.rs` | Spawns hardened `mpv.exe`, embeds child Win32 `HWND`, manages Windows named pipe JSON IPC, observes 10 properties (incl. `paused-for-cache`, `decoder-frame-drop-count`). | **In:** IPC commands, load/seek calls. **Out:** Rendered video in `HWND`, `mpv://*` events, JPEG freeze frames, RGBA backdrops. | `windows-sys`, `job_object.rs`, `epilod-core::mpv_ipc`. | Named pipe `\\.\pipe\epilod-mpv-{pid}-{seq}-{64bit_rand}`, `mpsc(256)` outbound. | Spawned on `mpv_start`, quit on `mpv_stop` / `WindowEvent::Destroyed`. | `5s` IPC connect retry (200×25ms), `8 MiB` line cap, `250ms` quit + `250ms` kill on shutdown, `350ms` freeze-frame timeout. | ~122 MB bundled binary; `40 MiB` fwd / `15 MiB` back demuxer during P2P stream (`150 MiB` / `50 MiB` normal). |
| `power.rs` | RAII `KeepAwakeGuard` (`SetThreadExecutionState`), `WM_POWERBROADCAST` resume monitor, COM `INetworkCostManager` metered check. | **In:** Guard acquire/drop, OS power events. **Out:** `app://power-resume`, `network_is_metered` bool. | `windows-sys` (Power, COM). | Atomic refcount, hidden `WS_OVERLAPPED` window thread, 30s cached COM probe. | App lifetime / per host session (`KeepAwakeGuard`). | `5s` resume debouncer; graceful `false` fallback on COM failure. | Dedicated message-loop thread; COM probe runs off audio thread. |
| `job_object.rs` | Global anonymous Windows Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`. | **In:** Child PID (`mpv.exe`, `ffmpeg.exe`). **Out:** OS-enforced cleanup on parent death. | `windows-sys` JobObjects. | Direct call post-spawn. | Process lifetime (`OnceLock`). | Silently ignores assign failures (e.g., restricted parent job). | Zero steady-state overhead. |
| `error_report.rs` | Diagnostics uploader with `sanitize_text` redacting `X-Epilod-Token`, loopback hex URLs, secrets, emails, user paths. | **In:** Error logs/breadcrumbs. **Out:** Redacted HTTPS batch to `/diag/report`. | `tokio-native-tls`. | In-memory queue (64) + disk queue (32). | App lifetime. | `2.5s` connect/TLS/read timeout, exp backoff. | Low; disk JSON persisted atomically. |

### 3.3 Cloudflare Signaling (`server/epilod-sync/src/`)

| Component / File | 1. Responsibility | 2. Inputs & Outputs | 3. Dependencies | 4. Communication | 5. Lifecycle | 6. Failure Handling | 7. Resource Implications |
|---|---|---|---|---|---|---|---|
| `room.js` (`RoomDO`) | Authoritative room state, `activeStream` lock & persistence, relays `streamStart`/`streamStop`/`streamRequest`, enforces capability gating (`p2pstream1`), watcher isolation, `/peek` `isStreaming`. | **In:** WSS JSON messages, `/peek` proof. **Out:** Broadcast JSON frames, SQLite `room_state` row. | Cloudflare SQLite DO storage, `PresenceDO` (TURN quota only). | WebSocket Hibernation API (`ping`/`pong` auto-response). | Hibernated when idle; deleted `65s` after empty (`EMPTY_CLEANUP_ALARM_MS`). | `BAD_STREAM_INFO`, `STREAM_ACTIVE`, `FORBIDDEN`, strike counter (`10` max -> close `1008`), `60s` host-absent grace. | ~2 SQLite writes per 2h movie (`streamStart` + `streamStop`) + 1 write per `isStreamViewer` file clear on stop. Zero media bytes. |
| `index.js` | Edge router for `/ws`, `/watch`, `/peek` with `peekCache` (`15s` TTL, max 500 entries). | **In:** HTTPS/WSS requests. **Out:** Routed DO responses / cached `/peek`. | `RL` (60/60s), `RL_WS` (120/60s). | Cloudflare Worker fetch. | Stateless isolate + in-memory LRU cache. | Error fallback omits `isStreaming` (`index.js:474-483`). | Negligible. |

### 3.4 React/TypeScript Frontend (`src/`)

| Component / File | 1. Responsibility | 2. Inputs & Outputs | 3. Dependencies | 4. Communication | 5. Lifecycle | 6. Failure Handling | 7. Resource Implications |
|---|---|---|---|---|---|---|---|
| `store/useStreamStore.ts` | Central Zustand store for role, `activeStream`, `swarmStats`, quality preset, data mode, shaders, `audioOnlyEmergency`, `hwdecFallbackActive`, request queues/snoozes. | **In:** Tauri events, user actions. **Out:** Reactive UI selectors. | `zustand`. | In-memory store; shallow equality on `setSwarmStats`. | App lifetime; `reset()` clears session state while keeping user prefs. | Caps requester queue at `8`; snooze `180s`; auto-dismiss `20s`. | Minimal RAM. |
| `lib/streamActions.ts` | Shared `startOrUpdateHostStream` helper: runs `streamProbeUpload` (if `auto`), calls `streamHostStart`, extracts & shares embedded subtitles. | **In:** Preset, `replace`, toast text. **Out:** IPC calls, store updates. | `mpv.ts`, `useStreamStore`, `sharedSubtitleActions`. | Async helper. | Per user action. | Falls back to `280k/360p` (saver) or `420k/480p` on probe failure. | Zero idle overhead. |
| `lib/useStreamRequestState.ts` | Manages 90s Request-to-Auto-Join window and 30s cooldown timer for viewer request buttons. | **In:** Store timestamps. **Out:** `isPending`, `cooldownSecs`, `cancelPending`. | `useStreamStore`. | React hook. | Mounted with CTA buttons. | Single timeout + 1Hz interval only during cooldown. | Zero idle timers. |
| `lib/mpv.ts` & `mpvPayload.ts` | Typed Tauri `invoke` wrappers & `listen` event bindings for all stream commands/events; `parseMpvPausedForCachePayload`. | **In:** TS args, Tauri event payloads. **Out:** Promises, typed callbacks. | `@tauri-apps/api`. | Tauri IPC. | Per app / listener mount. | Non-desktop mock for `streamProbeUpload`. | Negligible. |
| `lib/syncReady.ts`, `syncSpeedGuard.ts`, `syncHealth.ts`, `syncFileAnnounce.ts` | Dynamic start buffer (`computeStreamStartBufferMs`: `5500/4000/2500ms`), speed clamp (`1.0..1.08×`), drift warn (`4.5s` for streaming), `|sv` file-key suffix. | **In:** Bitrate, remaining ms, buffer, drift. **Out:** Readiness/speed/health decisions. | Pure TS. | Direct calls. | Pure functions. | Safe defaults on non-finite inputs. | Zero overhead. |
| `lib/streamBackdrop.ts` | Resolves clean 16:9 artwork URLs (TVMaze, Cinemeta, Wikidata `P345` -> Metahub) with privacy & CSP gates. | **In:** Media title/type. **Out:** Up to 3 ranked HTTPS URLs. | `fetch` (abort-safe). | HTTPS API calls (skipped in Data Saver). | In-memory LRU (`12` entries, `20m` hit / `5m` miss TTL). | `4.5s` timeout; rejects hashed/generic/short titles & untrusted hosts. | Zero disk/localStorage persistence. |
| `components/WatchRoom.tsx` | Orchestrates encoder pre-probe, auto-next pre-warm (45s before EOF) & seamless episode continue, viewer join/consent/auto-join, `epoch-reload`, `big-seek`, `hwdec` >36 drops/10s fallback, 900ms/400ms buffering overlay, 7.5s audio-only suggestion, metered network auto-saver, 2-in-20s error reload, resume guard. | **In:** All `stream://*` & `mpv://*` events, user interactions. **Out:** Commands to Rust backend, child component props. | All stream stores/libs/components. | React effects + refs (`streamActionInFlightRef`). | Room view lifetime. | Serialized join/leave, transition error suppression (`3.5s`), 1.5s big-seek failsafe. | Polls `streamGetSwarmStats()` every `650ms` (viewer) / `2000ms` (host). |
| `StreamPanel.tsx`, `RoomPanel.tsx`, `ChatStreamStrip.tsx`, `StreamRequestToast.tsx`, `StreamLoadingCurtain.tsx`, `FrozenVideoFrame.tsx`, `ViewportPlaceholder.tsx`, `FileMismatchBanner.tsx`, `PlaybackPanel.tsx`, `TransportBar.tsx`, `Scrubber.tsx` | UI controls for starting/stopping stream, quality & data mode selection, Dual-Tier toggle, shaders, audio-only switch, request/consent CTAs, artwork curtain, frozen seek canvas, scrubber buffer bar, swarm stats tooltip. | **In:** Store & props. **Out:** Stream actions. | UI primitives, `i18n`, `soundEffects.ts`. | Props & Zustand. | Mounted per view. | Note: `RoomPanel.tsx` duplicates `streamHostStart` inline without `streamHostSetQuality` seamless switch or probe error fallback. | GPU-composited `scaleX` buffer bar, `ImageBitmap` auto-closed on release. |

---

## 4. Actual End-to-End Data Flow

```mermaid
sequenceDiagram
    autonumber
    participant HUI as Host UI (WatchRoom)
    participant HBE as Host Rust (stream_host + p2p)
    participant HFF as Host ffmpeg.exe
    participant DO as Cloudflare RoomDO
    participant VBE as Viewer Rust (p2p + stream_viewer)
    participant VMPV as Viewer mpv.exe
    participant VUI as Viewer UI (WatchRoom)

    HUI->>HBE: streamProbeEncoders() (background on room join)
    HUI->>HBE: streamProbeUpload() (if preset=auto)
    HUI->>HBE: streamHostStart(filePath, targetKbps, maxHeight, startSecs)
    HBE->>HFF: ffmpeg -hide_banner -i filePath (probe stderr)
    HBE->>HFF: Spawn pipe:1 fMP4 (SmartRemux / Transcode / AudioOnly)
    HBE->>DO: WSS streamStart { sessionId, mode, mediaName, dur, segMs, kbps, hasHdr }
    DO-->>VUI: WSS streamStart (only p2pstream1 caps)
    HUI->>HBE: streamExtractEmbeddedSubtitles() -> sharedSubtitles
    VUI->>VBE: streamViewerJoin(sessionId, host, startSecs) (after consent or 90s auto-join)
    Note over VBE: Wait up to 1.2s boot settle for init + seg0
    HFF-->>HBE: stdout fMP4 boxes (Init, moof+mdat segments)
    HBE->>HBE: Fmp4StreamSplitter + shift_moof_tfdt_in_place + Ed25519 sign
    HBE->>VBE: Direct UDP (ChaCha20Poly1305, 0x80..0xBF, 1100B blocks, 2x Init/Meta)
    VBE->>VBE: Verify Ed25519 + SHA-256 + optional XOR FEC -> StreamViewerBuffer (120 MiB)
    VUI->>VBE: mpvLoadP2pStream(sessionId, epoch, startSecs, isEpochReload)
    VBE->>VMPV: IPC set_property (access-references, X-Epilod-Token, readahead=15s, start) + loadfile
    VMPV->>VBE: HTTP/1.1 GET /{epoch}/stream.m3u8, init.mp4, seg_XXXXX.m4s (90s long-poll)
    VBE-->>VMPV: 200 OK / 206 Partial Content (Arc<[u8]> RAM)
    VUI->>DO: Ready when bufferedAheadMs >= 2.5s / 4.0s / 5.5s
    VBE->>HBE: SwarmStatus (500ms) + DelayPong + NackBitmap/PullRequest (200ms)
```

### A. Host Side Lifecycle
1. **Background encoder pre-probe:** On `syncStatus.state === "connected" && loaded && selectedFilePath && streamRole === "idle"`, `WatchRoom.tsx:1875-1887` calls `streamProbeEncoders()` once per session (`CACHED_PROBE: OnceLock<EncoderProbeResult>` in `stream_host.rs:1238`).
2. **Quality resolution:** `startOrUpdateHostStream` (`src/lib/streamActions.ts:17-91`) uses `STREAM_QUALITY_PROFILES[preset]` (`low`: `380k/480p`, `medium`: `750k/720p`, `high`: `1450k/1080p`, `audio`: `64k/240p`) or calls `streamProbeUpload(dataSaver)` for `auto` (fallback `280k/360p` saver or `420k/480p`).
3. **File validation & media probe:** `stream_host_start` (`src-tauri/src/lib.rs:772-834`) validates the path **synchronously on the async executor** (potential Tokio worker block on slow UNC/NAS shares). `StreamHostController::start_internal` (`stream_host.rs:5856-6054`) reuses `PrewarmedEpisode` if `<120s` old and matching path/`target_kbps`, otherwise runs `probe_media_file` (`ffmpeg.exe -hide_banner -nostdin -i <path>`, `8s` timeout).
4. **Mode selection:**
   - `AudioOnly` if no video track or `target_kbps <= 64` (`is_audio_only_target_kbps`, `stream_host.rs:1506-1508`).
   - `SmartRemux` (`-c:v copy`) only if container ∈ `{mp4, mkv, mov, m4v}`, codec ∈ `{h264, hevc}`, `pix_fmt` ∈ `{yuv420p, nv12}`, no HDR/HLG/DV-P5, `total_bitrate_kbps <= target_kbps + 120`, valid `stss`/`Cues` keyframes, and `are_remux_durations_p2p_safe` passes (every segment `0.25..=4.25s`, spread `<=0.60s`, avg within `0.60s` of CFR grid, last `<=4.5s`).
   - `Transcode` otherwise.
5. **Direct file read & fMP4 piping:** `ffmpeg.exe` reads the original file directly (with `-ss` seeking on restarts; `\\?\` stripped if `<250` chars) and outputs fMP4 to `pipe:1` (`stdout`). Read in `32 KiB` chunks (`stream_host.rs:6462`), split incrementally by `Fmp4StreamSplitter::push` into `Init` and `Segment` (`moof+mdat` + optional `styp`/`sidx`).
6. **Timestamp shifting & backpressure:** On seeks (`attempt_start > 0.001`), `shift_moof_tfdt_in_place` shifts each track's `tfdt.baseMediaDecodeTime` in-place using its `mdhd.timescale` (preserving exact box lengths so `trun.data_offset` stays valid). Pipe reading enforces backpressure against `min(host_playhead, viewer_playhead)`:
   - Playing: soft pace `30s` (60ms sleep), hard pause `120s` (250ms sleep).
   - Room paused: soft `90s`, hard `180s` (banks 3 min into viewer RAM).
   - Data Saver: soft `20s`, hard `45s`.
7. **P2P caching & pacing:** Host passes `viewer = None` in production (`lib.rs:804`) so it does **not** allocate a redundant 120 MiB viewer buffer. Each chunk is sent over `mpsc(64)` (`HostP2pEvent`) to `spawn_host_p2p_pump` (`stream_host.rs:1986-4610`), SHA-256 hashed, Ed25519 signed, stored in `seg_cache` (max `80` segments, ~4 min at 3s), and fed on-demand to `PerPeerSendQueues` drained every `4ms` (up to `24` packets/tick) subject to `HostUplinkCoordinator` LEDBAT token buckets.
8. **Separate audio / dual-tier paths:** Normally audio (Opus 24k–64k, or stream-copied AAC/Opus `<=128k` in Smart Remux) is **muxed inside the same fMP4 segment**. Separate paths exist only on demand:
   - **Audio-Only Emergency Branch:** When a viewer sends `AudioOnlyRequest(true)`, host restarts the epoch with `-f tee` outputting video+audio to `pipe:1` and audio-only (`select=a`, `frag_duration=3000000`) to a loopback `tcp://127.0.0.1:<port>` listener bound *before* spawn (`stream_host.rs:6270-6362`). Sent directly over UDP via `AudioInitChunk`/`AudioSegmentMeta`/`AudioBlock` **without** passing through `PerPeerSendQueues` or LEDBAT token gating (`stream_host.rs:3673-3713`).
   - **Dual-Tier Simulcast Branch:** When `evaluate_dual_tier_split` isolates slow viewer(s) on a healthy host uplink, host spawns a **second `ffmpeg.exe`** at `80 kbps / 240p` (`426x240`, `NvencQualityTier::Compat`), caching up to 80 segments in `low_tier_seg_cache` (`stream_host.rs:4819-5058`).
9. **Subtitles:** Decoupled `streamExtractEmbeddedSubtitles` extracts up to 4 text tracks (`-c:s copy` or `mov_text -> srt`) and sends them via `sharedSubtitles` (`src/lib/streamActions.ts:70-89`).

### B. Network Transmission Breakdown

| Transport Layer | Carries Actual Video Data? | Direct Peer-to-Peer? | Server Relay? | Encryption | Retransmissions / Loss Handling | Congestion Control / Backpressure | Bandwidth Limits |
|---|---|---|---|---|---|---|---|
| **Raw UDP (`sock_v4` / `sock_v6`)** | **Yes** (video+audio fMP4 blocks, Audio-Only blocks, Dual-Tier blocks, FEC, stream ctrl) | **Yes** (or 1-hop `RelayForward` via another viewer) | **No** | `ChaCha20-Poly1305` (directional X25519+PSK keys, 12B AAD, 1,024-pkt replay) + host `Ed25519` sigs | Application-level: 2× Init/Meta, frontier `NackBitmap` + `PullRequest`, Urgent Endgame (`<=6` blocks), optional interleaved XOR FEC (`stride=4`) | `PerPeerLedbatPacer` (`75ms` / `40ms` voice target), correlated global backoff, `4ms` pacer tick, `120s` pipe backpressure | `120 kbps` min – `8,000 kbps` max/peer (`STREAM_ABR_LADDER`: `80..3,800 kbps`) |
| **Cloudflare `RoomDO` WebSocket (`wss://`)** | **No** (metadata `<500B` only) | No | Yes (signaling only) | TLS (WSS) | TCP/WSS | `MAX_MESSAGE_BYTES = 4096`, `streamCtrl = 6/10s`, `streamRequest = 1/30s` + `10s` room cooldown | Tiny JSON only |
| **Cloudflare TURN (`turn.rs`, UDP/TLS `:443`)** | **No** (blocked on `turn_evt` & absent from `StreamTransportHandle`) | No | Voice/ctrl only | TLS (on `:443`) + inner voice crypto | None for video (blocked) | Voice capped at `28 kbps` on TURN | N/A for video |
| **Host Loopback TCP (`127.0.0.1:0`, `-f tee`)** | Audio-only branch fMP4 (local IPC) | Localhost only | No | None (loopback, ephemeral port) | TCP | Local pipe/socket | N/A |
| **Viewer Loopback TCP (`127.0.0.1:0`, HLS v7)** | **Yes** (assembled fMP4 to `mpv.exe`) | Localhost only | No | `X-Epilod-Token` (256-bit constant-time) + `Origin`/`Host` checks + CSP block | TCP Keep-Alive | `Notify` long-poll (`90s` seg / `45s` init); `120 MiB` viewer ring + `40 MiB` mpv demuxer | Loopback speed |

### C. Viewer Side Lifecycle
1. **Discovery & consent:** `Welcome` (`room.js:2768`) or `streamStart` (`room.js:1549`) delivers `activeStream` only to `p2pstream1` clients. Viewer is **never** auto-forced into playback unless they clicked **Request Stream** within `90s` (`STREAM_REQUEST_AUTO_JOIN_MS`) or are seamlessly replacing an already-watched stream (`isSeamlessReplace`, `WatchRoom.tsx:1360-1388`).
2. **Join & boot settle:** `stream_viewer_join` (`lib.rs:862-908`) binds `127.0.0.1:0` HTTP server, registers `LocalFileMeta { is_stream_viewer: true }`, resets sync readiness, spawns viewer P2P task (`mpsc(512)`), and waits up to **`1,200ms`** (`stream_viewer.rs:2293`) for `init.mp4` + first segment so `mpv` opens the host's real `(epoch, start_seg)`.
3. **Packet ingress & reassembly:** `StreamTransportHandle::dispatch_inbound` checks `0x80..=0xBF` + `rx_tags` -> global `stream_aead_bucket` -> non-blocking `try_send` to `mpsc(512)`. Viewer task decrypts (`open_from_addr`), feeds `InitSegmentAssembler` / `StreamSegmentAssembler` (`MAX_IN_FLIGHT_SEGMENTS_PER_VIEWER = 8`), resolves XOR FEC in 0ms (`resolve_pending_fec`), parks out-of-order pre-meta blocks in `orphan_blocks` (max `2` segs / `512 KiB`), verifies Ed25519 signature + SHA-256, and inserts `Arc<[u8]>` into `StreamViewerBuffer` (`120 MiB` cap, `BACK_BUFFER_SEGMENTS = 40`).
4. **Proactive relay & recovery:** On direct host blocks, healthy non-DataSaver/AC viewers immediately push each block 1-hop to reachable mesh peers missing that segment (`forwarded_blocks` set >2048 pruned; `stream_viewer.rs:1841-1887`). Every `200ms`, `nack_tick` runs active hole detection, quiet-wire probing (`500ms`/`900ms`), and frontier-aware `PullRequest`/`NackBitmap` (`320ms` healthy / `180ms` low buffer).
5. **Playback start:** `mpv_load_p2p_stream` sets 6 global properties (`access-references=true`, `http-header-fields=["X-Epilod-Token: ..."]`, `demuxer-readahead-secs=15`, `demuxer-max-bytes="40MiB"`, `demuxer-max-back-bytes="15MiB"`, `start="<safe_start>"`) and loads `http://127.0.0.1:{port}/{epoch}/stream.m3u8`. `WatchRoom.tsx:1838-1868` polls `streamGetSwarmStats()` every `650ms` and marks `localReady = true` when `bufferedAheadMs >= computeStreamStartBufferMs(...)` (`5,500ms` saver/`<=450k`, `4,000ms` `<900k`, `2,500ms` `>=900k`).
6. **Pause / Resume / Seek:**
   - **Pause/Resume:** Standard Syncplay `pause`/`play`; host pauses FFmpeg lookahead only at `180s` (banks buffer while paused). Viewer refuses to unpause mpv if `buffered_ahead_ms < 1,200ms && !eof`.
   - **Buffered seek:** Dispatched directly to `mpv` (served from `40 MiB`/`15 MiB` demuxer or `StreamViewerBuffer` `40`-seg back-buffer).
   - **Unbuffered big seek:** Intercepted by `lib.rs:588-604` (local) or `cloud_sync/mod.rs:4670-4695` (`viewer_hold_if_unbuffered`). Calls `notify_urgent_seek`, pauses mpv, emits `stream://big-seek-start` (captures clean JPEG `FrozenVideoFrame`), sends `SwarmStatus` with `SWARM_STATUS_FLAG_URGENT_SEEK`. Host serves from `seg_cache` or kills & restarts FFmpeg on a new epoch (`seek_internal`). Once target segment buffers, viewer emits `stream://big-seek-ready` (reloads epoch if `gapSkipped`, else `mpvSeek`; `1.5s` failsafe).
7. **Buffering interruptions:** `mpv://paused-for-cache` debounced `900ms` show / `400ms` min dwell. If stalled `7.5s` after overlay shows (`8.4s` total) and `bitrateKbps <= 140`, prompts 1-click Audio-Only switch.

---

## 5. Host-Side Implementation

### 5.1 Media Probing & Smart Remux Gate (`src-tauri/src/stream_host.rs`)
- **No `ffprobe.exe` bundled:** `probe_media_file` (`stream_host.rs:1089-1120`) invokes `ffmpeg.exe -hide_banner -nostdin -i <normalized_path>` (`8s` timeout) and parses `stderr` via `parse_ffmpeg_probe_stderr` (`:909-1033`) for duration, total bitrate, video codec/pix_fmt/resolution/fps/interlace/HDR10 (`smpte2084`)/HLG (`arib-std-b67`)/DV-P5, and multi-track audio codecs/channels/bitrates.
- **Path normalization (`:266-274`):** Strips Windows `\\?\` prefix when path length `< 250` and not `UNC\`.
- **`d3d11va` decode gate (`should_use_d3d11va_for_media`, `:358-376`):**
  - Disables `d3d11va` for `422`/`444`/`rgb`/`bgr`/`gbr`/`gray`/`pal`/`ya` chroma.
  - Disables `d3d11va` for 10/12/16-bit formats when `width <= 2048`.
  - For `h264`/`hevc`: enabled **only for `> 1080p`** (`width > 1920 || height > 1080`). Enabled for all supported `av1`/`vp9` resolutions.
  - Never uses `-hwaccel_output_format d3d11` so CPU filters (`scale`, `hqdn3d`, `zscale`) remain valid.
- **Smart Remux gate (`can_smart_remux`, `:276-300`; `are_remux_durations_p2p_safe`, `:306-339`):**
  - Requires: video present, SDR (not HDR10/HLG/DV-P5), ext ∈ `{mp4, mkv, mov, m4v}`, codec ∈ `{h264, hevc}`, `pix_fmt` ∈ `{yuv420p, nv12}`, `total_bitrate_kbps <= target_kbps + 120`.
  - For P2P streams, also requires uniform short GOPs aligned to `grid_seg_secs` (~3.0s): every non-final segment `0.25..=4.25s`, `max - min <= 0.60s`, `|avg - grid| <= 0.60s`, every segment within `avg * 0.15 + 0.15`, final segment `<= 4.5s`. Real-world x265/x264 movie encodes with variable 5–10s scene-cut GOPs are therefore **almost always transcoded**.
  - When remuxing, audio is stream-copied (`-c:a copy`) only if `aac`/`opus` and `<= 128 kbps`; otherwise re-encoded to Opus.

### 5.2 Encoder Probe & Exact `build_ffmpeg_args` Matrix (`stream_host.rs:392-868, 1122-1287`)
- **`probe_encoders_cached` (`:1240-1287`):** Probes a 256×144 black lavfi frame (`2s` timeout each) in order: `hevc_nvenc`, `hevc_qsv`, `hevc_amf`, `hevc_d3d12va`, `h264_nvenc`, `h264_qsv`, `h264_amf`, `h264_d3d12va`, `libx264`. Stops after finding the first working HW encoder + its direct fallback + `libx264`. Also probes `libplacebo` Vulkan filter (`:1153-1180`) and NVENC quality tier (`probe_nvenc_quality_tier`, `:1182-1236`).
- **CFR GOP Grid (`crates/epilod-core/src/fmp4.rs:496-525`):**
  - `23.976 fps` -> `24000/1001`, `-g 72 -keyint_min 72` (`3.003s` segs)
  - `24 fps` -> `24/1`, `-g 72` (`3.000s`)
  - `25 fps` -> `25/1`, `-g 75` (`3.000s`)
  - `29.97 / 59.94 fps` -> `30000/1001`, `-g 90` (`3.003s`)
  - `30 / >30 fps` -> `30/1`, `-g 90` (`3.000s`)
  - `effective_stream_fps` (`stream_host.rs:1512-1518`): halves `>35 fps` sources ONLY at startup when `target_kbps <= 500` so `gop_frames`/`init.mp4` remain invariant across ABR.
- **Video Filter Graph (`stream_host.rs:519-554`):**
  - Optional `bwdif=mode=0:parity=-1:deint=1` (if interlaced).
  - Anamorphic-safe Lanczos downscale (never upscales): `scale='min(max_w,trunc(oh*dar/2)*2)':'min(max_h,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,setsar=1`.
  - Optional `hqdn3d=1.2:1.2:3:3` when `target_kbps <= 300` (strips grain stealing ~30% of ultra-low bitrates).
  - HDR10/HLG/DV-P5: `libplacebo=tonemapping=hable:colorspace=bt709:...` if Vulkan available, else CPU `setparams -> zscale=t=linear:npl=100 -> gbrpf32le -> zscale=p=bt709 -> tonemap=hable:desat=0 -> zscale=t=bt709:m=bt709:r=tv -> nv12` (downscale runs *before* CPU tone-map).
  - Explicit BT.709 color tags (`bt709` primaries/trc/colorspace, `tv` range), `-video_track_timescale 24000`, `-tag:v hev1|avc3`, `-bsf:v dump_extra=freq=keyframe`.
- **VBV Rate Control (`stream_host.rs:395-404, 744-748`):** Tight CBR-like VBV caps:
  - `target_k <= 300`: `maxrate = 1.04x`, `bufsize = 0.55x`
  - `target_k <= 500`: `maxrate = 1.06x`, `bufsize = 0.65x`
  - `target_k > 500`: `maxrate = 1.08x`, `bufsize = 0.70x`
- **Crash/Fallback Cascade (`stream_host.rs:6264-6708`):** Up to **7 attempts** (`0..=6`), resuming from `aligned_start_secs + encoded_secs`: (1) disable `d3d11va` -> (2) `libplacebo` -> CPU `zscale` -> (3) bypass HDR tone-map -> (4) NVENC tier -> `Compat` -> (5) `encoder.fallback()` (e.g. `hevc_nvenc -> h264_nvenc -> libx264`).
- **Process hygiene:** Spawned with `CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS`, `kill_on_drop(true)`, registered in `job_object::assign_pid_to_kill_job(pid)`, protected by `KeepAwakeGuard`.
- **Pre-warm (`prewarm_next_episode`, `:4663-4705`):** Triggered 45s before EOF; caches probe + remux keyframes for `120s`.
- **Frontend inconsistency:** `RoomPanel.tsx:2828-2902, 3010-3063` duplicates `streamHostStart` inline instead of calling `startOrUpdateHostStream`, omitting the `streamProbeUpload` error fallback (`280k`/`420k`) and always doing a full `replace: true` restart instead of trying `streamHostSetQuality` first.

---

## 6. Network Transport Architecture

### 6.1 Wire Protocol & Cryptography (`crates/epilod-core/src/p2p_stream.rs`, `crates/epilod-core/src/p2p.rs`)
- **Key exchange:** Established from verified `~EP2:V2:` signed beacons (`decode_and_verify_ep2_beacon_v2`, `epilod-core/src/p2p.rs:244-361`; Ed25519 signature over room + username + X25519 pubkey + `session_id` + `issued_at_ms` + candidates, clock skew `<= 300s`). `try_establish_stream_with_psk` (`epilod-core/src/p2p.rs:2764-2794`) performs X25519 DH (rejects non-contributory keys), mixes optional `room_psk`, and calls `StreamCrypto::derive` (`epilod-core/src/p2p_stream.rs:217-284`).
- **Framing & AEAD:**
  - Outer header: `tag[4] || seq[8]` = **`12` bytes** (`STREAM_HEADER_BYTES`). First byte forced to `(digest[0] & 0x3F) | 0x80` (`0x80..=0xBF`), disjoint from STUN (`0x00..=0x3F`) and TURN ChannelData (`0x40..=0x7F`).
  - Cipher: `ChaCha20-Poly1305` with 12-byte header as AAD and nonce derived from `seq[8]`. Tag = **`16` bytes** (`STREAM_AEAD_TAG_BYTES`).
  - Anti-replay: `ReplayWindow1024` (`[u64; 16]`, 128 bytes/peer). `commit(seq)` runs **only** after AEAD verification succeeds (`p2p_stream.rs:344`).
  - Block payload cap: `STREAM_BLOCK_PAYLOAD_BYTES = 1,100` bytes (safe under WireGuard/PPPoE/4G/5G MTU on both IPv4 and IPv6).
- **Ed25519 end-to-end signatures:**
  - `init.mp4`: `b"epilod-stream-init-v1" || wire_room || session_id[16] || sha256(init) || byte_len || [track_kind if audio_only]` (`p2p_stream.rs:367-386`).
  - `SegmentHeader`: `b"epilod-stream-seg-v1" || wire_room || session_id[16] || epoch || seg_idx || byte_len || duration_ms || sha256(seg) || [track_kind if audio_only]` (`p2p_stream.rs:388-403`).
- **All 20 `StreamPacket` variants (`epilod-core/src/p2p_stream.rs:69-88, 524-668`):**

| Opcode | Variant | Inner Header Overhead (bytes) | Role |
|---|---|---|---|
| `0x01` | `InitChunk` | 91B (+ payload `<=1100B`) | Signed `init.mp4` chunks (sent 2× by host) |
| `0x02` | `SegmentMeta` | 131B | Signed segment metadata (SHA-256 + Ed25519 sig; sent 2× first/spaced) |
| `0x03` | `Block` | 31B (+ payload `<=1100B`) | Primary video+audio fMP4 block |
| `0x04` | `PullRequest` | 26B + `2×N` (`N<=64`) | Viewer block pull across swarm peers |
| `0x05` | `NackBitmap` | 35B | 64-block missing bitmap (also `start=0, bm=1` meta probe) |
| `0x06` | `DelayPing` | 9B | LEDBAT RTT probe (every 500ms) |
| `0x07` | `DelayPong` | 13B | LEDBAT RTT echo |
| `0x08` | `StreamEof` | 25B | End-of-stream notice |
| `0x09` | `SwarmStatus` | 30B | Viewer buffer ahead / playhead / flags (every 500ms + urgent seek) |
| `0x0A` | `SwarmAdvert` | 40B | Peer slot, `reachable_peers_mask: u16`, 64-seg bitmap, `upload_kbps`, flags (every 1s + quick 150ms) |
| `0x0B` | `RelayForward` | 5B (+ inner packet) | Strictly 1-hop CGNAT relay wrapper (nested rejected) |
| `0x0C` | `UploadProbe` | 13B (+ padding) | Pre-flight upload probe packet (32 pkts, 1100B) |
| `0x0D` | `UploadProbeAck` | 19B | Probe acknowledgment |
| `0x0E` | `AudioOnlyRequest` | 18B | Viewer emergency audio-only toggle |
| `0x0F` | `AudioInitChunk` | 91B (+ payload) | Audio-only `init.mp4` chunks |
| `0x10` | `AudioSegmentMeta` | 131B | Audio-only signed segment metadata |
| `0x11` | `AudioBlock` | 31B (+ payload) | Audio-only fMP4 block |
| `0x12` | `FecBlock` | 35B (+ parity `<=1100B`) | Interleaved XOR FEC parity (`stride 1..=8`, `count 2..=16`) |
| `0x13` | `QualityRequest` | 21B | Viewer quality lock/auto (`0,0` = auto) |
| `0x14` | `QualityNotice` | 21B | Host active bitrate/height notice |

### 6.2 P2P Actor, Sockets, NAT Traversal & Event-Loop Priority (`src-tauri/src/p2p.rs`)
- **Sockets & OS buffers (`p2p.rs:3804-3818, 4332-4381`):** Binds `0.0.0.0:0` (`sock_v4`) and `[::]:0` (`sock_v6`). Applies `SIO_UDP_CONNRESET = 0` (`WSAIoctl`) and sets **`SO_RCVBUF = 4 MiB` and `SO_SNDBUF = 4 MiB`** (Windows Winsock; return value ignored). Recreates socket on path-lost WSA errors (`10052/10053/10058/10038` immediate; `10050/10051/10065` after 3-error streak), interface IP change (5s poll), or sleep/wake jump (`>4s`), updating `StreamTransportHandle` in every recreate path.
- **Event loop priority (`p2p.rs:4564-8663`):** Uses `tokio::select! { biased; ... }`:
  1. `shutdown_fut` -> 2. `sock_v4.recv_from` -> 3. `turn_evt` -> 4. `sock_v6.recv_from` -> 5. `cmd_rx` (`128`) -> 6. `internal_rx` (`32`) -> 7. `120ms` tick (`MissedTickBehavior::Skip`).
  - Inside both `sock_v4` (`:4666-4736`) and `sock_v6` (`:5016-5087`), `voice_handle.stream.dispatch_inbound` runs **before** `try_handle_voice_udp` and `handle_udp_packet`.
- **NAT Traversal pipeline (`p2p.rs:3585-3711, 9250-9281`):**
  - Concurrent: LAN IPv4 probe, global IPv6 (`2000::/3`) probe, and STUN across 4 servers (`stun.l.google.com:19302`, `stun.cloudflare.com:3478`, `stun1.l.google.com:19302`, `stun.stunprotocol.org:3478`; 600ms DNS, 850ms wait). Symmetric NAT detected if 2 mapped ports differ.
  - Sequential port mapping: UPnP IGD (SSDP 450ms, HTTP 700ms, 7200s lease, SSRF-pinned to RFC1918 responder) -> else PCP/NAT-PMP (260ms, 3600s lease).
  - Hole punching: Priority `Ipv6 (3) > Lan (2) > Wan (1) > TurnRelay (0)`. Birthday probing sends 6 extra port probes when either peer is symmetric and `punch_attempts >= 2`. Direct link requires bidirectional `PunchPong`/`Ack`; `FallbackSyncplay` after `5s`, repunch backoff `15s -> 30s -> 60s`.
- **Cloudflare `RoomDO` (`server/epilod-sync/src/room.js`):**
  - `SERVER_CAPS`: `["readygate", "clientts", "status", "outbox", "peekproof", "p2pstream1"]`.
  - Stream messages: `streamStart` (overwrites `hostUsername`, `< 500B`, `replace: true` lock), `streamStop` (matches `sessionId`, clears `isStreamViewer` files), `streamRequest` (`1/30s` per user + `10s` room cooldown; silently ignored if stream active). `streamCtrl` rate limit: `6 / 10s`.
  - Persistence: `activeStream` stored in `room_state` JSON row (SQLite write on `streamStart` and `streamStop` only — ~2 writes per 2h movie; survives DO hibernation and ghost eviction; cleared on `EMPTY_CLEANUP_ALARM_MS = 65s` or `HOST_RECONNECT_GRACE_MS = 60s` expiry).
  - Watchers (`/watch`, `/peek`): strictly isolated; authorized `/peek` receives only `isStreaming: boolean`.

### 6.3 TURN Isolation (`src-tauri/src/turn.rs`)
- **Voice/control only:** RFC 5766 TURN over dedicated UDP socket (`allocate_turn_udp_dedicated`, `:886-934`, OS default socket buffers) raced against TLS `:443` (`+350ms` delay). Allocated **only** when `voice_active && any_peer_in_voice && !all_voice_peers_direct` (`p2p.rs:9553-9561`). Always uses `ChannelData` (`0x4000..=0x7FFE`), `Refresh(600)` every `180s`, `40 min` preemptive realloc.
- **Video TX isolation:** `StreamTransportHandle` holds zero TURN handles; `send_packet` can only send to `peer_addrs` (populated solely when `is_direct_peer(p)` is true at `p2p.rs:8164-8172`).
- **Video RX isolation:** `turn_evt` explicitly drops registered stream datagrams (`p2p.rs:4830-4836`) and passes `stream_handle = None` to `admit_udp_packet` (`:4841`).

### 6.4 Verified Transport-Layer Bugs & Architectural Gaps
1. **120ms `est_upload_kbps` Clobber Bug (`src-tauri/src/p2p.rs:201-205` vs `:8160-8163`):** `set_measured_upload_kbps` writes both `measured_upload_kbps` and `est_upload_kbps`, **but every 120ms the P2P actor overwrites `stream.est_upload_kbps` with `voice_handle.est_upload_kbps`** (default `1000` kbps, updated only during voice calls and capped at `2400` kbps). Every reader of `local_upload_kbps()` (`stream_host.rs:2782,5497`, `stream_viewer.rs:612,895,997,1028,1471,1535,1854`) therefore sees a clobbered value within 120ms of probing!
2. **Global Pre-AEAD `stream_aead_bucket` (`p2p.rs:145, 168-172, 549-571`):** Single shared bucket (`6000` burst, `3000/s`) checked *before* AEAD decryption, replay check, or source-IP check. A spoofed flood matching any peer's 4B `rx_tag` can starve all stream peers or overflow the `mpsc(512)` queue.
3. **`UpdateParticipants` Key/Addr Leak (`p2p.rs:5270-5277`):** Drops peers expired past 22s grace from `peers` and `absent_peers` *without* calling `voice_handle.stream.remove_peer(k)`, leaking `peer_cryptos`, `rx_tags`, `tag_to_peer`, `peer_addrs`, and `peer_ed25519`.
4. **Actor Shutdown Leaves Stream Sockets/Keys Live (`p2p.rs:8677-8696`):** Clears `voice_handle.sock_v4`/`sock_v6` and `tx_targets`, but never calls `voice_handle.stream.set_sockets(None, None)` or clears stream peer maps.
5. **Legacy `sock_v4` TURN Unwrap Gap (`p2p.rs:4641-4681`):** Unlike `turn_evt`, `sock_v4`'s legacy `if src == ta.server_addr` unwrap does not guard `dispatch_inbound` with `turn_unwrapped.is_none()`.
6. **Canonical Slot Host Inclusion & Overflow Collision (`p2p.rs:233, 9306-9322`):** `build_canonical_stream_slots` includes `local_username` + host in slots `1..=15`, leaving max 14 viewers before `assign_or_get_slot` silently collides overflow peers onto slot `1`.
7. **Dead `last_stream_rx_ms` & Unpropagated Send Errors (`p2p.rs:146, 531-533, 561`):** `last_stream_rx_ms` is written on every inbound stream packet but never read anywhere. `send_packet` discards `std::io::Error` (never signals `send_path_lost_v4`/`v6` or `udp_would_block_events`).
8. **`voice_active` Desync Risk (`lib.rs:3433, 3440`):** Only toggled by `voice_join`/`voice_leave` Tauri commands, not synced from `voice_handle.in_voice` in `p2p.rs`.
9. **Viewer `UploadProbeAck` Hardcoded Stub (`stream_viewer.rs:1445-1454`, `stream_host.rs:4321-4330`):** Replies to every single `UploadProbe` packet with hardcoded `received_pkts: 1, elapsed_ms: 1, min_rtt_ms: 20, max_rtt_ms: 40` (host's probe computes wall-clock elapsed time across all acked bytes, which works, though `min_rtt`/`max_rtt` are fake).
10. **RoomDO Stream Ownership Hijack (`room.js:1519-1545`) & `expireAbsentHostIfNeeded` (`room.js:645-676`):** Same-`sessionId` `streamStart` bypasses the active-stream lock and overwrites `hostUsername`. `expireAbsentHostIfNeeded` unconditionally clears `activeStream` even if a non-host peer was streaming, and double-broadcasts `participants`.

---

## 7. Viewer-Side Implementation

### 7.1 Bounded RAM Ring & Virtual VOD HLS v7 (`src-tauri/src/stream_viewer.rs`)
- **`StreamViewerBuffer` (`stream_viewer.rs:41-318`):**
  - Hard cap: `MAX_VIEWER_RAM_BYTES = 120 * 1024 * 1024` (120 MiB, including `in_flight_bytes`).
  - Stores immutable `Arc<[u8]>` chunks in a `BTreeMap<u32, Arc<[u8]>>` for zero-disruption reads during eviction.
  - Back-buffer: `BACK_BUFFER_SEGMENTS = 40` (~2 min at 3s segs). Evicts oldest segments `< playhead_seg - 40`, then oldest `< playhead_seg` if still over 120 MiB.
  - Adjusts `epoch_tfdt_offset_secs` when actual `moof/tfdt` differs from nominal index by `>0.25s` (`stream_viewer.rs:160-176`).
- **RFC 8216 HLS v7 Playlist (`build_hls_playlist`, `:288-317`):**
  - Emits `#EXTM3U`, `#EXT-X-VERSION:7`, `#EXT-X-TARGETDURATION:<ceil(max_dur)>`, `#EXT-X-MEDIA-SEQUENCE:0`, `#EXT-X-PLAYLIST-TYPE:VOD` (when duration known), `#EXT-X-MAP:URI="/{epoch}/init.mp4"`, `#EXTINF:{dur:.6},`, `/{epoch}/seg_{idx:05}.m4s`, and `#EXT-X-ENDLIST` (VOD or EOF).
- **Hardened Loopback HTTP/1.1 Server (`handle_http_connection`, `:2949-3265`):**
  - Binds strictly to `127.0.0.1:0` (avoids Windows Firewall prompt) with `TCP_NODELAY`.
  - Per-session 256-bit `X-Epilod-Token` compared in constant time (`constant_time_eq`, `:2734-2743`).
  - Rejects `Origin` header (`403`), mismatched `Host` (`403`), non-`GET`/`HEAD` (`405`), headers `>= 8 KiB` or `> 5s` read timeout.
  - Supports HTTP `Range` (`206 Partial Content` / `416 Range Not Satisfiable`) and `Connection: keep-alive`.
  - Never returns `503`: missing segments long-poll on `Notify` up to **`90s`** (`SEGMENT_LONG_POLL_TIMEOUT`); missing `init.mp4` long-polls up to **`45s`** (`INIT_LONG_POLL_TIMEOUT`). Stale epoch or `seg_idx < epoch_start_seg` returns **`410 Gone`** (with `STALE_EPOCH_GRACE = 300ms` so `mpv` doesn't spin on epoch switches).

### 7.2 `mpv.exe` Integration, Hardening & Epoch Reload (`src-tauri/src/mpv/`, `crates/epilod-core/src/mpv_ipc.rs`, `src-tauri/src/lib.rs`)
- **Pinned binary:** `mpv v0.42.0-38-gbcde6b93c` (built Nov 11 2026, `libplacebo v7.391.0`, `121,794,560` bytes).
- **Child HWND hosting (`mpv/hwnd.rs`):** `WS_CHILD | WS_CLIPCHILDREN` Win32 class `"EpilodMpvSurface"` placed at `HWND_BOTTOM` behind transparent WebView2; coalesced `SWP_ASYNCWINDOWPOS | SWP_NOCOPYBITS` resizes; off-thread `PrintWindow` RGBA backdrops (`64..=480` × `36..=270`).
- **Hardened CLI flags (`mpv_ipc.rs:655-708`):** `--no-config`, `--load-scripts=no`, `--ytdl=no`, `--access-references=no`, `--hwdec=auto-safe`, `--osc=no`, `--osd-level=0`, `--keep-open=yes`, `--audio-pitch-correction=yes`, `--demuxer-max-bytes=150MiB`, `--demuxer-max-back-bytes=50MiB`, `--sub-font=Noto Sans Arabic` + bundled Inter/Noto Arabic fonts.
- **IPC pipe & observed properties (`mpv/ipc.rs:133-168`):** `\\.\pipe\epilod-mpv-{pid}-{seq}-{64bit_rand}`, `8 MiB` line cap, `256`-slot outbound queue. Observes 10 properties: `time-pos`, `duration`, `pause`, `track-list`, `eof-reached`, `chapter-list`, `seeking`, `vo-configured`, `paused-for-cache`, and `decoder-frame-drop-count`.
- **P2P stream property mutations (`mpv_ipc.rs:315-357`, `lib.rs:611-669`):**
  - Enter: `access-references=true`, `http-header-fields=["X-Epilod-Token: <secret>"]` (sent via IPC, never CLI), `demuxer-readahead-secs=15.0`, `demuxer-max-bytes="40MiB"`, `demuxer-max-back-bytes="15MiB"`, `start="<safe_start>"` (`+20ms` nudge via `safe_mpv_epoch_start_secs`).
  - Leave (`reset_p2p_stream_props`, `lib.rs:312-325`): resets those 6 properties + cinema restore (`deband=false`, `scale="spline36"`). **Gap:** does **not** reset `glsl-shaders` (`[]`) or `hwdec` (`"auto-safe"`), which persist into subsequent local/URL playback until cleared or `mpv` restarts.
  - **Minor ID race:** `reset_p2p_stream_props`, `mpv_load_p2p_stream`, and `mpv_set_stream_cinema_restore` loop `next_request_id()` instead of atomic `next_request_id_range(n)`.
- **`is_epoch_reload`:** Cancels stale HTTP long-polls, skips `pause=true`, skips `set_media_loaded(false)`, and skips clearing `sync.local_media_path` so the video surface stays visible with zero black flash.
- **Decoder drop fallback & shaders (`WatchRoom.tsx:1693-1710, 2595-2615`, `stream_shaders.rs`):**
  - If `decoder-frame-drop-count` increases by **`> 36` frames in the first `10s`**, calls `mpvSetHwdec("no")`.
  - Auto-enables clean-room 5-tap `cas_fsr.glsl` when `bitrateKbps <= 450` (unless user overrode) and `cinema restore` (`deband=true`, `deband-iterations=2`, `scale="spline36"`) when `bitrateKbps <= 500` / `maxHeight <= 480`. Manual 9-tap `anime4k_lite.glsl` toggle never auto-guessed.
- **Loading curtain & artwork (`StreamLoadingCurtain.tsx`, `streamBackdrop.ts`):** Amethyst backdrop + 16:9 artwork (TVMaze/Cinemeta/Wikidata `P345` -> Metahub, strictly in-memory 12-entry LRU, CSP-restricted to 4 hosts, skipped in Data Saver); `420ms` exit transition; suppressed on same-media seamless replaces.

---

## 8. Codec and Compression Analysis

### 8.1 Current Input/Output Support & Encoder Parameters

| Aspect | Actual Current Implementation |
|---|---|
| **Supported Input Codecs** | Anything bundled `ffmpeg.exe N-128766` decodes (H.264, HEVC, AV1, VP9, MPEG-2/4, etc.); `d3d11va` HW decode limited to `>1080p` 8-bit H.264/HEVC or any 8-bit/4K AV1/VP9 (`stream_host.rs:358-376`). |
| **Supported Output Codecs** | **Transcode:** HEVC (`hev1`) or H.264 (`avc3`) ONLY. **Smart Remux:** H.264 or HEVC copy only (`{mp4,mkv,mov,m4v}`, 8-bit `yuv420p`/`nv12`, short uniform GOP). **Audio:** `libopus` stereo (`48 kHz`, `24k/36k/48k/64k/96k`, VBR, `-compression_level 10`), or stream-copied `aac`/`opus <=128k` in Smart Remux. |
| **Hardware Encoding** | Probed in order: `hevc_nvenc -> hevc_qsv -> hevc_amf -> hevc_d3d12va -> h264_nvenc -> h264_qsv -> h264_amf -> h264_d3d12va -> libx264`. |
| **NVENC (`HqMultipass` / `Balanced` / `Compat`)** | `<=650k`: `-rc cbr` (`p5+hq+qres+lookahead=20+spatial-aq` / `p4+spatial-aq` / `p2`). `>650k`: `-rc vbr -cq 0` (same presets). No `-bf 2` (Pascal/GTX 1650 safety). `width >= 3200` caps `HqMultipass -> Balanced`. |
| **QSV / AMF / D3D12VA** | QSV: `-preset fast -global_quality 28 -b:v <k>`. AMF: `-rc vbr_latency -qp_i 26 -qp_p 28 -quality speed -b:v <k>`. D3D12VA: `-b:v <k>` only. |
| **`libx264` (CPU fallback)** | `-preset veryfast -sc_threshold 0 -bf 2 -rc-lookahead 4` + adaptive `-crf` (`32` `<=150k`, `29` `<=280k`, `26` `<=500k`, `24` `>500k`). No `-tune zerolatency`. |
| **Lossy vs Lossless** | Always lossy in Transcode; bit-exact copy in Smart Remux. |
| **Dynamic Resolution / FPS / Bitrate** | **No seamless in-encoder dynamic change.** ABR kills and restarts `ffmpeg.exe` (seamless same-epoch `handoff_seg` avoids `mpv` reload for transcode). FPS only halved at startup (`>35fps` -> half when `<=500k`). |
| **Keyframes** | Forced fixed CFR `-g 72/75/90 -keyint_min 72/75/90` with `-no-scenecut 1` / `-sc_threshold 0`. **Note:** disabling scenecut sacrifices compression efficiency on hard cuts to keep GOPs uniform for HLS/P2P index math! |
| **HDR & Color Info** | Transcode always tone-maps HDR10/HLG/DV-P5 down to **8-bit SDR BT.709 `nv12` `tv`**. HDR metadata is **not preserved** end-to-end. Smart Remux rejects HDR entirely. |
| **Subtitles** | Never burned in. Extracted separately (`-c:s copy` / `mov_text -> srt`, max 4 text tracks, max 2 MiB each) and rendered locally by `mpv`/libass; PGS/VobSub bitmap subs dropped. |

### 8.2 Bundled `ffmpeg.exe` Latent Capabilities (Verified via Tool Output)
Bundled `ffmpeg.exe N-128766-gcd4e96eb3` (`108,471,296` bytes) **already compiles in** the following encoders that `stream_host.rs` does **not** currently probe or use:
- **AV1:** `av1_nvenc`, `av1_qsv`, `av1_amf`, `av1_d3d12va`, `av1_mf`, `av1_vulkan`, `libsvtav1`, `libaom-av1`
- **HEVC:** `libx265`, `hevc_mf`, `hevc_vulkan`
- **VP9:** `libvpx-vp9`, `vp9_qsv`
- **H.264:** `h264_mf`, `h264_vulkan`

### 8.3 Feasibility & Engineering Trade-Offs of Next-Gen Codecs & Techniques
*(Note: No codec benchmark exists in this repo — quality/savings comparisons below are architectural properties, labeled accordingly; actual savings on Epilod's target movies **cannot currently be determined** without VMAF/SSIM testing.)*

| Codec / Technique | Compatibility in Epilod (`mpv v0.42.0` + bundled `ffmpeg`) | CPU/GPU Encode Cost & Latency | Decode Support | Key Trade-Offs for Epilod |
|---|---|---|---|---|
| **H.264 (`avc3`)** | Universal (all GPUs + `libx264`) | Lowest CPU/GPU; mature HW | Universal HW | Highest bitrate required per unit perceptual quality (especially at `<=750k` 720p / `<=1450k` 1080p). |
| **H.265 / HEVC (`hev1`)** | Already #1 probe priority (NVENC/QSV/AMF/D3D12VA). `libx265` bundled but **not used**. | Low with HW; `libx265` slower than `libx264` on weak CPUs | Widely HW-decoded on 2016+ GPUs/iGPUs; `mpv` SW decode works | **Biggest current gap:** CPU-only hosts fall straight from `hevc_d3d12va` to `libx264` instead of fast `libx265` preset, and QSV/AMF/D3D12VA lack modern rate-control tuning. |
| **AV1** | Encoders **already bundled** (`av1_nvenc`, `av1_qsv`, `av1_amf`, `av1_d3d12va`, `libsvtav1`). `libdav1d` SW decode compiled into `mpv`. | HW encode requires RTX 40xx / Intel Arc / RX 7000+; `libsvtav1` preset 8–10 viable on modern CPUs (higher RAM/latency) | `libdav1d` fast SW decode + HW on 2020+ GPUs | Highest potential upload savings at low bitrates (`280k–1450k`), **but** needs host/viewer capability negotiation (not currently in `~EP2:V2:` or `streamStart`) and latency/CPU benchmarking. |
| **VP9** | `libvpx-vp9` / `vp9_qsv` bundled | `libvpx-vp9` very slow for real-time on CPU; `vp9_qsv` Intel-only | Good HW/SW | Generally superseded by HEVC (mature HW) and AV1 (superior efficiency) for desktop P2P. |
| **Hardware Encoding** | Already used for H.264/HEVC | Near-zero CPU, very low power | N/A | **Quality-per-bit pitfall:** Current tight CBR (`maxrate 1.04–1.08x`, `bufsize 0.55–0.70x`) + `-no-scenecut 1` + missing B-frames on NVENC (`-bf 2` omitted for GTX 1650 compat) + AMF fixed `qp_i=26/qp_p=28` leave substantial perceptual efficiency on the table. |
| **ABR & Content-Aware / VBR** | Current ABR restarts `ffmpeg` with fixed GOP and tight VBV | Restart adds startup/freeze risk | Smooth on same `init.mp4` | Epilod already has **120s deep banking** and **2.5–5.5s start buffer** — meaning it does *not* need WebRTC-style 50ms CBR VBV. Allowing looser VBV (`bufsize 2–4×`, `maxrate 1.5–2.0×`) + scenecut keyframes + 2-pass/lookahead/VBR CQ would dramatically improve visual quality per bit without stalling! |
| **Perceptual Optimization** | Currently only `hqdn3d` (`<=300k`), NVENC `spatial-aq`, and viewer `cas_fsr`/`anime4k_lite` | Moderate if tuned per genre (film grain vs anime) | Zero extra on viewer | Current pipeline cannot distinguish anime vs live-action grain, has no `temporal-aq`, no `psy-rd` tuning, and strips HDR instead of passing 10-bit PQ to HDR-capable viewers. |

---

## 9. Bandwidth Consumption Analysis

### 9.1 Exact Per-Packet Wire Overhead (Calculated from Code)
For a full `StreamPacket::Block` payload (`1,100` bytes):
- `StreamPacket::Block` inner header (`epilod-core/src/p2p_stream.rs:766-773`): `1` (opcode) + `16` (`session_id`) + `4` (`epoch`) + `4` (`seg_idx`) + `2` (`block_idx`) + `2` (`total_blocks`) + `2` (`data_len`) = **`31` bytes** (plaintext = `1,131` bytes).
- `StreamCrypto` AEAD framing (`p2p_stream.rs:14-17`): `12` (`tag[4] || seq[8]`) + `16` (Poly1305 tag) = **`28` bytes** (UDP payload = `1,159` bytes).
- L3/L4 headers:
  - **IPv4 + UDP:** `20 + 8 = 28` bytes -> **`1,187` bytes total** = **`87` bytes overhead / `1,100` payload (`+7.91%`)**.
  - **IPv6 + UDP:** `40 + 8 = 48` bytes -> **`1,207` bytes total** = **`107` bytes overhead / `1,100` payload (`+9.73%`)**.
- **Pacer accounting discrepancy (Calculated from code):** `stream_host.rs:2226` charges `approx_bytes = chunk.len() + 48` (`1,148` bytes) to `PerPeerLedbatPacer`, undercounting actual IPv4 wire size (`1,187` bytes) by **`39` bytes/packet (`3.3%`)** and IPv6 (`1,207` bytes) by **`59` bytes/packet (`4.9%`)**.

### 9.2 Control, Signaling & Metadata Overhead (Calculated from Code, per Direct Peer)
- **`SegmentMeta`:** `131` inner + `28` AEAD + `28` IPv4/UDP = `187` bytes. Sent **2×** per 3s segment (initial + spaced dup after block 4; `stream_host.rs:2231-2240`) -> **`~1.00 kbps/peer`** (`374B / 3s`).
- **`InitChunk`:** ~1.5–4 KiB `init.mp4` (`2–4` chunks × `~1.2 KB`), sent **2×** per peer per epoch (`stream_host.rs:2175-2176`) -> **`~5–20 KB` burst/epoch** (amortized `< 0.1 kbps` over a movie).
- **Periodic P2P Stream Control:**
  - Host TX per peer: `SwarmAdvert` (`96B` wire, 1 Hz = `0.77 kbps`) + `DelayPing` (`65B` wire, 2 Hz = `1.04 kbps`) + `DelayPong` (`69B`, echo) ≈ **`~1.8–2.4 kbps/peer`**.
  - Viewer TX to Host: `SwarmStatus` (`86B` wire, 2 Hz = `1.38 kbps`) + `DelayPong` (`69B`, 2 Hz = `1.10 kbps`) + `SwarmAdvert` (`96B`, 1 Hz = `0.77 kbps`) ≈ **`~3.25 kbps/viewer`**.
- **Cloudflare WS Signaling:** `streamStart` (`<500B` once), `streamStop` (`~80B` once), `8s` edge `ping`/`pong` -> **`< 0.1 kbps` amortized** (zero media).

### 9.3 Per-Rung Single-Viewer Wire Bandwidth Table (Calculated from Code)
Assumptions clearly labeled: **fMP4 container muxing overhead estimated at `+1.5%` (Inferred from architecture)**; **IPv4/UDP Block overhead = `+7.91%` (Calculated from code)**; **Control + Meta = `+3.0 kbps` (Calculated from code)**; **FEC overhead** uses `select_fec_group_size` (`p2p_stream.rs:1630-1645`): `0%` clean, `+12.5%` (`group=8` at `1.5–6%` loss), `+16.7%` (`group=6` at `>6%` loss).

| ABR Rung / Mode | Target Video (kbps) | Opus Audio (kbps) | Est. fMP4 Payload (kbps) | IPv4 Wire — Clean Link (kbps) | IPv4 Wire — w/ FEC g=8 (kbps) | Clean MB / hour | Clean GB / 2-hr Movie |
|---|---:|---:|---:|---:|---:|---:|---:|
| Audio-Only (`<=64k`) | 0 | 96 | 97.5 | **108.2** | 121.3 | 48.7 MB | 0.10 GB |
| `80k / 240p` | 80 | 24 | 105.6 | **117.0** | 131.2 | 52.6 MB | 0.10 GB |
| `110k / 240p` | 110 | 24 | 136.0 | **149.8** | 168.1 | 67.4 MB | 0.13 GB |
| `180k / 360p` | 180 | 36 | 219.2 | **239.6** | 269.2 | 107.8 MB | 0.21 GB |
| `280k / 360p` (Saver) | 280 | 48 | 332.9 | **362.3** | 407.2 | 163.0 MB | 0.32 GB |
| `420k / 480p` (Auto Start) | 420 | 48 | 475.0 | **515.6** | 579.7 | 232.0 MB | 0.45 GB |
| `650k / 720p` | 650 | 64 | 724.7 | **785.0** | 882.8 | 353.3 MB | 0.69 GB |
| `950k / 720p` | 950 | 64 | 1,029.2 | **1,113.6** | 1,252.4 | 501.1 MB | 0.98 GB |
| `1,450k / 1,080p` (High) | 1,450 | 64 | 1,536.7 | **1,661.2** | 1,868.5 | 747.5 MB | 1.46 GB |
| `2,400k / 1,080p` | 2,400 | 64 | 2,500.9 | **2,701.8** | 3,039.1 | 1,215.8 MB | 2.37 GB |
| `3,800k / 1,080p` (Max) | 3,800 | 64 | 3,921.9 | **4,235.2** | 4,764.2 | 1,905.8 MB | 3.72 GB |

### 9.4 Measured vs. Unknown Bandwidth Factors
- **Measured in tests:** Only loopback `UploadProbe` (`measured_kbps > 0`), `soak_8peer` host cap (`1,500 kbps` total egress, `upload_multiplier <= 1.85x`), and `swarm_10_peer` unit simulation (`multiplier <= 1.25x`).
- **Cannot currently be determined:** Real-world average/peak bitrate overshoot of QSV/AMF/NVENC/x264 on diverse movies, actual WAN retransmission ratio, actual `fMP4` box overhead across codecs, and peak ABR switch waste.

### 9.5 Duplicated / Unnecessary Network Transfers Identified in Code
1. **Unconditional 2× `InitChunk` + 2× `SegmentMeta` (`stream_host.rs:2175-2184, 2231-2240`):** Every peer receives every `init.mp4` chunk twice and every segment's `SegmentMeta` twice (even on clean LAN/fiber with 0% loss).
2. **Proactive viewer block push duplication (`stream_viewer.rs:1841-1887`):** Every healthy non-DataSaver/AC viewer immediately pushes every block received directly from the host to *all* reachable direct peers that haven't advertised having that segment yet. In a 4-peer mesh with 2 seeders, both can push overlapping blocks before `SwarmAdvert` (1 Hz / 150ms quick advert) updates peer bitmaps — causing avoidable duplicate traffic.
3. **Dual-Tier Simulcast second stream (`stream_host.rs:4819-5058`):** Adds `+117 kbps` clean IPv4 upload per isolated slow viewer while main stream keeps running.
4. **Unpaced Audio-Only branch (`stream_host.rs:3673-3713`):** Sends `AudioBlock` packets directly via `transport.send_packet` bypassing `PerPeerSendQueues` and LEDBAT pacing.
5. **Wasted pre-encoded/queued bytes on seek & ABR restart:** Killing FFmpeg or triggering `TruncateUnsentFrom` discards already-transferred in-flight segments/blocks.
6. **Suboptimal `upload_kbps` clobber (`p2p.rs:8160-8163`):** Misinforms `SwarmScheduler` mirror promotion/weighting and `recommend_better_host` (`stream_host.rs:2750`).

### 9.6 What Bandwidth Depends On
Directly scales with: **target ABR rung** (not original file bitrate in Transcode mode; **original bitrate** in Smart Remux), **audio track mode**, **codec efficiency**, **viewer count & mesh reachability** (linear `N×` in star/CGNAT, `~1.05–1.85×` in healthy swarm), **network loss** (FEC `+12.5–16.7%` + NACK retries), **buffer/pause policy** (bursts up to 180s ahead on pause), and **protocol framing** (`+7.91%` IPv4 / `+9.73%` IPv6).

---

## 10. Multi-Viewer Scaling Analysis

### 10.1 Actual Multi-Viewer Mechanisms (`crates/epilod-core/src/p2p_stream.rs`, `src-tauri/src/stream_host.rs`)
- **Direct 1-to-1 fast mode (`peers.len() <= 1`):** Host sends 100% of blocks directly; zero striping overhead.
- **Mesh gate (`SwarmScheduler::has_healthy_mesh`, `p2p_stream.rs:2695-2710`):** Swarm striping activates **ONLY** when `>= 2` directly-reachable peers exist AND at least one healthy seeder (`upload >= 400 kbps`, `loss <= 4%`, not battery/DataSaver, fresh) can directly reach another direct peer. Otherwise, host falls back to **independent per-peer unicast (`N×` upload)**.
- **Weighted striping (`assign_host_stripe_targets`, `p2p_stream.rs:2825-2918`):** Builds a weighted ring preferring full-coverage healthy seeders (`weight = 1` Balanced, `3` FullSupport, `+2/+3` if Mirror Super-Seeder; `0` if battery/DataSaver). Sends each block once to its primary seeder, adding extra direct targets for any viewer not covered by a healthy holder (partial-mesh safety).
- **3-Zone Cooperative Scheduler (`SwarmZone`, `p2p_stream.rs:2483-2499`):**
  - `Urgent (0..10s)`: lowest-RTT reachable peer + Urgent Endgame duplicate pull when `<= 6` blocks remain past `1.5×RTT + 60ms`.
  - `Swarm (10..45s)`: prefers mirrors/FullSupport peers over Host.
  - `Opportunistic (45..120s)`: pre-fills during lobby & pause.
- **Mirror Super-Seeder hysteresis (`p2p_stream.rs:2720-2751`):** Promotes after `10s` stable eligibility (`upload >= 600k`, `RTT <= 120ms`, `loss <= 2%`, not battery/DataSaver, reachable > 0) — dropped to **`3s`** if host upload `< 900 kbps`. Demotes after `5s` degradation grace or `2.5s` silence.
- **1-Hop Peer Relay (`plan_relay_helper`, `p2p_stream.rs:2788-2818`):** Relays viewers unreachable directly by host through an AC, non-DataSaver helper (`MAX_RELAYED_VIEWERS_PER_HELPER = 2`).
- **Central distribution / multicast / local-file co-seeding:** **None.** Matching local-file peers do *not* independently transcode (different GPU encoders produce different SHA-256 hashes); they act only as Hot-Standby Failover (>15s host drop) and Mirror Super-Seeders of host-signed segments.
- **Canonical slot ceiling:** `MAX_SWARM_PEERS = 16`, but `build_canonical_stream_slots` includes the host (`p2p.rs:9306-9322`), limiting reliable slot addressing to **14 viewers** before slot-1 collision.

### 10.2 Theoretical Host Upload Scaling (Calculated / Inferred — Clean IPv4, Zero FEC)

| Viewers (`N`) | Topology / Scenario | Multiplier (est.) | `420k/480p` (`516k` wire) | `750k/720p` (`~893k` wire) | `1,450k/1,080p` (`1,661k` wire) |
|---:|---|---:|---:|---:|---:|
| **1** | Direct 1-to-1 fast path | `1.00×` | 0.52 Mbps | 0.89 Mbps | 1.66 Mbps |
| **2** | Healthy Mesh (incl. mirror) | `~1.05×` | 0.54 Mbps | 0.94 Mbps | 1.74 Mbps |
| **2** | Star / CGNAT worst case | `2.00×` | 1.03 Mbps | 1.79 Mbps | 3.32 Mbps |
| **3** | Healthy Mesh (3 seeders) | `~1.10×` | 0.57 Mbps | 0.98 Mbps | 1.83 Mbps |
| **3** | Star / CGNAT worst case | `3.00×` | 1.55 Mbps | 2.68 Mbps | 4.98 Mbps |
| **5** | Healthy Mesh | `~1.15×` | 0.59 Mbps | 1.03 Mbps | 1.91 Mbps |
| **5** | Star / CGNAT worst case | `5.00×` | 2.58 Mbps | 4.47 Mbps | 8.31 Mbps |
| **10** | Healthy Mesh (ideal) | `~1.20–1.25×` | 0.62–0.65 Mbps | 1.07–1.12 Mbps | 1.99–2.08 Mbps |
| **10** | Star / CGNAT worst case | `10.00×` | 5.16 Mbps | 8.93 Mbps | 16.61 Mbps |

> **Comparison to Measured Loopback Simulation Tests:**
> - `swarm_10_peer_partial_mesh_churn_and_data_saver_simulation` (`epilod-core/src/p2p_stream.rs:4002-4106`, unit-level scheduler simulation): asserted **`multiplier <= 1.25×`**.
> - `soak_8peer_swarm_1_5mbps_host_and_mirror_churn` (`src-tauri/src/stream_soak.rs:1075-1375`, `#[ignore]`, real loopback UDP + 1.5 Mbps host cap + mirror kill at t=22s): asserted **`upload_multiplier <= 1.85×`**.
> - Real-world WAN scaling with heterogeneous ISPs and symmetric CGNAT **cannot currently be determined**.

---

## 11. Synchronization Architecture

### 11.1 Clock Sync & Timestamp Foundation
- **Cloud Clock Sync (`crates/epilod-core/src/cloud_sync.rs:150-339`, `src-tauri/src/cloud_sync/mod.rs:48-50, 1348-1366, 2094-2186`):**
  - 4-timestamp NTP estimator (`ClockSyncEstimator`, 5-min window, max 16 samples, rejects RTT `>15s`, prefers samples within `best_rtt + 15ms`).
  - Edge WebSocket auto-response `"ping"/"pong"` every **`8s`** (`KEEPALIVE_INTERVAL`, note stale comment says `20s` at `mod.rs:1348`), dead at `6s`.
  - JSON clock calibration: immediate sample on `Welcome` + 2 warm pings -> `15s` fast calibration until `>= 3` samples (or `>= 8` when `best_rtt > 220ms`) -> `180s` steady state.
- **Media Timestamp Alignment (`crates/epilod-core/src/fmp4.rs:260-383, 496-550`):**
  - Exact CFR GOP math (`24000/1001` × `72` = `3.003s` eliminates ~7.2s drift on 23.976fps movies over 2 hours).
  - Host shifts every `traf/tfdt` in-place by `aligned_start_secs * timescale` on seeks (never `-output_ts_offset`).
  - Viewer sets `mpv` `start = target.max(epoch_start + 0.020)` (+20ms nudge).
- **A/V Sync:** Video and Opus/AAC audio are **muxed together in the same fMP4 segment** using distinct `mdhd.timescale`s (`24000` video / `48000` audio), both shifted identically by `shift_moof_tfdt_in_place` — `mpv` maintains frame-accurate A/V sync locally. In Audio-Only `-f tee` mode, only audio plays.

### 11.2 Runtime Drift Control, Micro-Stretch & Buffer-Hold (`cloud_sync/mod.rs:1456-2092`, `src/lib/{syncReady,syncSpeedGuard,syncHealth}.ts`)
- **500ms Local Drift Loop (`local_drift_tick`):** Runs entirely locally with zero `RoomDO` wakeups.
  - `DriftController::cloud_resilient()` (`epilod-core/src/cloud_sync.rs:399-453`): jitter-adaptive deadband `0.18..0.65s`, seek threshold `2.50..4.00s`, speed gain `0.12`, max delta `±0.05` (`0.95×..=1.05×`).
  - **Viewer Micro-Stretch (`update_stream_micro_stretch`, `cloud_sync.rs:341-366`):** When playing, `!buffering`, `!in_post_seek_settle` (`1.5s`), and `remaining >= 12s`, slows viewer subtly to **`0.96×`** if `400ms < buffered_ahead_ms < 3,200ms`; exits at `>= 5,500ms`.
  - **`DriftAction::SetSpeed(>1.0)` Buffer Gate (`cloud_sync/mod.rs:1984-1992`):** Suppresses catch-up speedups for viewers unless `buffered_ahead_ms >= 4,500ms` (slowdowns always allowed). Frontend `syncSpeedGuard.ts` clamps override to **`1.0..=1.08×`**.
  - **Viewer Unpause Buffer Floor (`mod.rs:1646-1651, 1748-1778, 2883-2896`):** Refuses to unpause viewer `mpv` while `buffered_ahead_ms < 1,200ms && !eof`. Unpauses in 1 tick (`500ms`) once healthy.
  - **Host Auto-Pause Buffer Hold (`mod.rs:1529-1631`, `stream_host.rs:130-144, 1494-1495`):**
    - Host pauses room when viewer(s) starve (`buffered_ahead_ms < 800ms` or `BUFFERING` flag for `>= 2,500ms`). Releases when all recover to `>= 4,500ms`, or after `18s` max (`6s` cooldown).
    - Smart fairness (`evaluate_room_buffer_hold`): `<=3` viewers holds for *any* starving peer; `>=4` viewers ignores a single chronic dead link (`strikes >= 2`) unless another viewer also starves.
    - **Dead-code bug (`cloud_sync/mod.rs:3647-3655` vs `3704-3718`):** `UserPlay` clears `auto_paused_for_viewer_buffer = false` with a `6s` cooldown *before* checking `locked_out`/`blocked_users`, making the intended `12s` `ManualPlay` cooldown at lines `3704-3718` unreachable.
  - **Host Anti-Rewind Guards (`mod.rs:4581-4599`):** Prevents host's own Play/Pause echo or backward drift timestamp from snapping host `mpv` backwards.
  - **Drift Warning Threshold (`syncHealth.ts:12-13`):** `4.5s` for streaming (vs `2.0s` local), confirmed over `3.5s` in `TransportBar.tsx:585-596`; suppressed during `bigSeekPendingSecs`.
  - **Dynamic Start Buffer Readiness (`syncReady.ts:85-104`):** `5,500ms` (`dataSaver` or `<=450k`), `4,000ms` (`<900k`), `2,500ms` (`>=900k`), clamped to `remaining_ms - 500`.

---

## 12. Network Adaptation and Reliability

### 12.1 Existing Mechanisms
- **Pre-flight 1.5s `UploadProbe` (`stream_host.rs:5382-5516`):** Sends 32 × 1,100B UDP packets (batches of 8, 15ms sleep) when idle; recommends `70%` headroom capped at `420k` (Data Saver) or `3,800k`. *(Affected by `p2p.rs:8160-8163` clobber bug after 120ms.)*
- **Per-Peer LEDBAT (`PerPeerLedbatPacer`, `epilod-core/src/p2p_stream.rs:2113-2277`):**
  - 2-bucket 60s sliding min-RTT window (recovers after ISP route shifts).
  - Jitter-adaptive target queue: `target_queue_ms + min(rtt_var*0.45, 14ms) + low_rate_pkt_ms`.
  - Base target: **`75ms`** normal, **`40ms`** + **`48 kbps`** reserve when `voice_active`.
  - Backoff: `-15%` on queue delay exceed, `-20%` on confirmed NACK loss, `-35%` on ping timeout (`>=2` missed 500ms pings), gentle recovery floor on blackout end (`>=4` missed pings).
  - Correlated global host backoff (`HostUplinkCoordinator`, `:2282-2433`): slashes `global_cap_kbps` by `15%` **only** when `>= 2` peers AND `>= 50%` jump within `500ms`. Recovers `+50 kbps` per clean RTT after `2s` cooldown.
- **10-Rung ABR + Anti-Ping-Pong (`p2p_stream.rs:3111-3260`, `stream_host.rs:1496-1528, 3140-3310`):**
  - Buffer-protected: ignores congestion when `min_buf_ms >= 10s` (`6s` in Quality-First mode).
  - One-shot jump-down (`78%` of measured throughput minus audio+22k) and jump-up (`1.35x/1.50x/1.65x` headroom).
  - Downgrade triggers: `2.5s` streak / `10s` cooldown normal; `1.5s` / `4s` emergency (`min_buf < 500ms`).
  - Upgrade backoff strikes: `12s/12s/1.35x` -> `25s/25s/1.50x` -> `45s/45s/1.65x` (resets after `60s` healthy).
  - Seamless same-epoch handoff: kills/restarts FFmpeg at `handoff_seg` inside the **same epoch** (zero `mpv` reload; verified in `stream_e2e.rs`).
- **Interleaved XOR FEC (`p2p_stream.rs:1573-1730`):** `stride = 4` (repairs up to 4 consecutive lost packets in 0ms). Adaptive group size: `None` (`<=1.5%` loss or congestion streak `>=1.5s`), `8` (`12` saver) at `1.5–6%` loss, `6` (`10` saver) at `>6%` loss.
- **Loss Recovery & Probes (`stream_viewer.rs:1086-1295`, `stream_host.rs:4331-4600`):** Frontier-aware NACK/PullRequest (2-packet reorder margin), active hole detector, quiet-wire probe (`500ms`/`900ms`), `RECOVERY_SEG_DEDUP_MS = 150ms`, `MAX_RECOVERY_BLOCKS_PER_REQ = 40`, `MAX_QUEUED_RECOVERY_BLOCKS = 640`, Urgent Endgame (`<=6` blocks).
- **Resilience Features:** Dual-Tier Simulcast (`80k/240p` 2nd branch), Quality-First (`420k` floor until 6s emergency), Hot-Standby Failover (`>15s` host silence), NAT dead-end detection (`6s`, 2-peer symmetric CGNAT), Audio-Only emergency switch (`8.4s` auto-prompt when `<=140k`), `mpv` error auto-reload (`2` attempts / `20s`).

### 12.2 Missing Capabilities
1. **No in-process dynamic encoder reconfiguration** (every ABR step kills and respawns `ffmpeg.exe`).
2. **No multi-bitrate ladder / SVC** beyond the single optional `80k/240p` Dual-Tier branch.
3. **No sub-millisecond packet pacing** (4ms Tokio interval fires bursts of up to `24` packets).
4. **No relay/TURN fallback for 2-peer symmetric CGNAT** (only `stream://nat-blocked` error after `6s`).
5. **No automatic WS reconnect stream reconciliation** (`Welcome` with `active_stream: None` does not stop a running viewer; non-`hostOnly` host does not re-announce `streamStart`).
6. **No codec negotiation** (cannot pick AV1/HEVC dynamically based on viewer HW decode capability).
7. **No content-aware bitrate/complexity adaptation** (same kbps target for static dialogue vs. action/grain).

---

## 13. Security and Privacy Analysis

### 13.1 Existing Protections
- **Encryption in transit:** X25519 DH (non-contributory rejected) + optional room PSK -> directional `ChaCha20-Poly1305` with 12-byte AAD and `ReplayWindow1024` (`p2p_stream.rs:217-346`).
- **Identity & segment authentication:** `~EP2:V2:` Ed25519 beacons verified against `trusted_ed25519` -> `TrustedFriendsStore` -> session TOFU -> persisted `epilod_p2p_pins_v1.json` (max 256). Host signs `init.mp4` and every `SegmentHeader` with `Ed25519` bound to `wire_room` + 128-bit `session_id` + `track_kind`.
- **Cloudflare / third-party isolation:** Zero video/audio bytes or bitfields ever touch Cloudflare Workers, Durable Objects, or TURN.
- **Disk / temp files:** Zero temporary video files created. Shaders written lazily and extracted text subs (max 4 tracks, max 2 MiB, max 20 cached files) reside in `%LOCALAPPDATA%\com.epilod.party\cache\stream\`.
- **Loopback HTTP & WebView2 isolation:** Binds `127.0.0.1:0`, constant-time 256-bit `X-Epilod-Token`, rejects `Origin`/`Host` mismatch (`403`) & non-GET/HEAD (`405`), `8 KiB` header cap / `5s` timeout. `tauri.conf.json:26` CSP **omits `http://127.0.0.1:*`** from `connect-src`, blocking WebView2 JS from probing the HLS server.
- **`mpv` & subprocess hardening:** `--no-config`, `--load-scripts=no`, `--ytdl=no`, `--access-references=no` (enabled only while P2P stream active and cleared on leave/load), zero shell execution (`Command::new` + args), `SetDefaultDllDirectories(SYSTEM32 | APPLICATION_DIR)`.
- **Redaction & privacy:** `error_report.rs::sanitize_text` redacts `X-Epilod-Token:`, `127.0.0.1:<port>/<16+ hex>`, query/kv secrets, emails, and user paths. `useResumeStore` strictly refuses to persist `isStreamViewer` or `http://127.0.0.1` entries. `streamBackdrop.ts` never persists to disk/`localStorage`, forces `referrerPolicy="no-referrer"`, rejects hashed/generic/short filenames, and enforces a 4-host HTTPS allowlist.

### 13.2 Verified Security & Privacy Gaps (No Weakening Recommended)
1. **`RoomDO` same-`sessionId` stream hijack (`server/epilod-sync/src/room.js:1519-1545`):** Lock checks `cur.sessionId !== info.sessionId`. Because `sessionId` is broadcast to all `p2pstream1` peers, any member can send `streamStart` with the same `sessionId` to overwrite `hostUsername` and then `streamStop` it.
2. **Global unauthenticated pre-AEAD `stream_aead_bucket` (`src-tauri/src/p2p.rs:553-560`):** Spoofed flood knowing a 4B `rx_tag` can starve all peers' inbound stream traffic.
3. **`UpdateParticipants` peer key leak (`p2p.rs:5270-5277`) & actor shutdown retention (`p2p.rs:8677-8696`):** Old peer cryptos/addrs/sockets are not deterministically cleared on those paths.
4. **Legacy `sock_v4` TURN unwrap (`p2p.rs:4641-4681`):** Does not check `turn_unwrapped.is_none()` before `dispatch_inbound`.
5. **`DEF-025` SSRF bypass vectors (`lib.rs:492-543`, `dm_extras.rs:86-106`, `validation.rs:342-371`):** External `mpv_load_stream_url` (not P2P) is vulnerable to DNS rebinding TOCTOU, HTTP 3xx redirects, and IPv4-mapped IPv6 literals (`[::ffff:127.0.0.1]`).
6. **`RingLogger` redaction asymmetry (`crates/epilod-core/src/logging.rs:101-118`):** `epilod-party.log` / `get_logs_snapshot` does not use `error_report::sanitize_text` (misses `X-Epilod-Token:`, `Bearer`, loopback hex tokens, Windows user paths, and only replaces the first occurrence).
7. **Unsigned v1 beacon `ed_pk = None` (`p2p.rs:5554-5582, 5813-5818`):** Unknown non-friends connecting via v1 leave `peer_ed25519` as `None` (no Ed25519 signature verification possible), and same-session upgrades do not refresh `peer_ed25519`.
8. **Subtitle cache cleanup split (`stream_subtitles.rs` vs `lib.rs:4281-4300`):** Startup orphan cleanup only prunes `%LOCALAPPDATA%\EpilodParty\cache\subs`, not `%LOCALAPPDATA%\com.epilod.party\cache\stream\subs`.

---

## 14. CPU/GPU/RAM Performance Analysis

### 14.1 Compute Pipeline (CPU / GPU / Battery)
- **Host decode:** Because `should_use_d3d11va_for_media` (`stream_host.rs:358-376`) disables `d3d11va` for `<=1080p` H.264/HEVC and 10-bit `<=2048px`, **the vast majority of 1080p movies use CPU software decoding** even on systems with modern GPUs.
- **Host filters:** Lanczos `scale`, `bwdif` (interlaced), `hqdn3d` (`<=300k`), and fallback `zscale`/`tonemap=hable` all run on **CPU** (no `-hwaccel_output_format d3d11` GPU filter pipeline).
- **Host encode:** GPU HW encode when probed (`hevc_nvenc`/`qsv`/`amf`/`d3d12va`, `h264_*`), else CPU `libx264 veryfast`. Dual-Tier Simulcast runs a **second `ffmpeg.exe` process** concurrently (`426x240`, `Compat`).
- **Host crypto/hashing:** Every segment is SHA-256 hashed + Ed25519 signed once; every `1,100B` block is `ChaCha20-Poly1305` encrypted per target peer.
- **Viewer decode & shaders:** `mpv` uses `--hwdec=auto-safe` (falls back to `"no"` after `>36` drops in `10s`). Optional 5-tap `cas_fsr.glsl` and 9-tap `anime4k_lite.glsl` add minor GPU fragment shader load.
- **Battery:** `KeepAwakeGuard` (`power.rs:6-57`) holds `ES_CONTINUOUS | ES_SYSTEM_REQUIRED` during hosting. **Bug:** Win32 `SetThreadExecutionState` is *per-thread*, not process-wide — because `acquire()` and `Drop` can execute on different Tokio worker threads, `ES_SYSTEM_REQUIRED` may leak until process exit, preventing idle sleep.

### 14.2 Memory Budgets (Calculated from Code)

| Component | Exact Configured Cap | Notes |
|---|---|---|
| **Host `seg_cache`** | `80` segments (`stream_host.rs:1493`) | At `1,450k` (~575 KB/seg) ≈ `~46 MiB`; theoretical cap `80 × 4 MiB = 320 MiB` |
| **Host `low_tier_seg_cache`** | `80` segments (`stream_host.rs:3576`) | Only when Dual-Tier active (`80k/240p` ≈ `~3–4 MiB`) |
| **Host `audio_seg_cache`** | `40` segments (`stream_host.rs:3663`) | Only when Audio-Only branch active (`96k` ≈ `~1.4 MiB`) |
| **Host `PerPeerSendQueues` / recovery** | `MAX_QUEUED_RECOVERY_BLOCKS = 640`/peer | ~`0.7 MiB`/peer recovery; `normal_queue` unbounded per fed seg |
| **Host `StreamViewerBuffer`** | **0 bytes** (`viewer = None`, `lib.rs:804`) | Avoids duplicating 120 MiB buffer on host |
| **Viewer `StreamViewerBuffer`** | **`120 MiB`** (`stream_viewer.rs:21`) | Includes `in_flight_bytes`; `Arc<[u8]>`, 40-seg back-buffer |
| **Viewer `StreamSegmentAssembler`** | `8` in-flight segs (`p2p_stream.rs:25`) | Theoretical max `32 MiB`; typical `1–5 MiB` |
| **Viewer `orphan_blocks`** | **`512 KiB`** / `2` segs (`stream_viewer.rs:848-849`) | Pre-meta out-of-order block parking |
| **Viewer `mpv` demuxer** | **`40 MiB`** fwd / **`15 MiB`** back (`mpv_ipc.rs:333-336`) | Separate from `StreamViewerBuffer` (double-buffered in RAM) |
| **P2P UDP OS buffers (each side)** | **`4 MiB` RX + `4 MiB` TX** per socket (`p2p.rs:3809`) | IPv4 + IPv6 = up to `16 MiB` kernel budget |

### 14.3 Disk I/O, Startup Time & Latency Breakdown
- **Disk I/O:** Sequential reads of original movie file on host (zero video temp writes). Viewer writes **zero** video bytes to disk (pure RAM).
- **Startup Time Components (Calculated/Inferred):** Media probe (30–300ms cached/warm, up to 8s timeout) + encoder probe (pre-cached on room join) + `ffmpeg.exe` startup & first 3s GOP + network transfer + viewer `1.2s` boot settle + `2.5–5.5s` start buffer readiness gate ≈ **~4–10s typical cold start (Inferred; not measured end-to-end over WAN)**.
- **Steady-State Live Latency Floor (Calculated from Code):** Fixed `3.000s / 3.003s` segment duration (cannot emit partial fragments) + network RTT + `2.5–5.5s` start buffer + `mpv` decode ≈ **~5.5–9s** behind host encode frontier (hidden from room viewers via Syncplay pause/ready gate so everyone watches the same timestamp together).

---

## 15. Failure Handling (Actual Code Behavior)

| # | Failure Scenario | Actual Behavior in Code | Key Source Lines |
|---|---|---|---|
| 1 | **Host loses internet** | P2P links fail inbound silence (`1.8s` voice / `12s` non-voice -> `bidirectional_verified = false`, `20s` -> `FallbackSyncplay` + `remove_peer_addr`). `RoomDO` holds `activeStream` for `60s` (`HOST_RECONNECT_GRACE_MS`) only if `wasHost && state.hostOnly`; otherwise clears `activeStream` and stops viewers immediately. After `15s` host silence, eligible local-file peer emits `stream://failover-promote` and takes over with `replace: true`. | `p2p.rs:7993-8033,8164-8172`; `room.js:632-680,2890-2934`; `stream_viewer.rs:1023-1040`; `WatchRoom.tsx:1541-1587` |
| 2 | **Viewer loses internet** | `StreamViewerBuffer` plays banked RAM (up to 120 MiB / 40+ segs). Long-polls wait up to `90s` (`45s` init). Host `viewer_status` pruned after `6s` silence; host does not indefinitely stall room for a vanished viewer. If WS disconnects transiently, `Welcome` with `active_stream: None` fails to stop orphaned `StreamViewerController`. | `stream_viewer.rs:24-25,3171-3208`; `stream_host.rs:2941`; `cloud_sync/mod.rs:2479-2481` |
| 3 | **Upload bandwidth drops suddenly** | LEDBAT backs off `-15%` per RTT spike (`-35%` on 2 missed pings). Correlated global backoff fires when `>=50% && >=2` peers jump within `500ms`. After `2.5s` (`1.5s` emergency) congestion streak, ABR jumps straight down to `78%` of measured throughput (same-epoch `handoff_seg`, zero `mpv` reload). At `<=140k` + `8.4s` stall, viewer gets 1-click Audio-Only prompt. | `p2p_stream.rs:2209-2234,2391-2394,3183-3215`; `stream_host.rs:3144-3270`; `WatchRoom.tsx:1757-1790` |
| 4 | **Download bandwidth drops suddenly** | That peer's LEDBAT pacer backs off independently without shrinking `global_cap_kbps`. In multi-viewer rooms with healthy host uplink, Dual-Tier Simulcast isolates slow viewer(s) onto `80k/240p` 2nd branch. Host auto-pause buffer-hold pauses room after `2.5s` starve (`>=4` viewers: 2-strike rule stops holding for chronic dead link). | `p2p_stream.rs:2363-2398`; `stream_host.rs:99-144,3014-3106` |
| 5 | **Packet loss increases** | Interleaved XOR FEC (`stride=4`, group `8`/`6`) activates when `nack_ratio > 1.5%` / `6%` (disabled if congestion streak `>=1.5s`). Frontier `NackBitmap`/`PullRequest` runs every `200ms` (`180ms` low buf / `320ms` healthy); Urgent Endgame duplicates `<=6` missing blocks. `on_peer_loss` cuts peer LEDBAT `-20%`. | `p2p_stream.rs:1630-1645,2224-2227,2976-2990`; `stream_viewer.rs:1205-1295` |
| 6 | **Host pauses or seeks** | **Pause:** `room_paused = true` expands host lookahead banking to `90s` soft / `180s` hard (20s/45s saver). **Seek inside cache:** `PrioritizeSeg` re-feeds without killing FFmpeg. **Seek outside cache:** `seek_internal` kills FFmpeg, bumps `epoch`, restarts at grid/keyframe boundary; viewer drops old epoch (`410 Gone` + `300ms` grace), emits `stream://big-seek-ready` (`gapSkipped` -> `is_epoch_reload: true`). | `stream_host.rs:37-45,5774-5832,6064-6120`; `stream_viewer.rs:2549-2582`; `WatchRoom.tsx:1451-1540` |
| 7 | **Viewer joins ongoing stream** | `Welcome` supplies `activeStream`. `stream_viewer_join` seeds `initial_start_seg` from `liveRoomPositionSecs`. Host detects `st_epoch < current_epoch` or `SwarmAdvert` mismatch and fast-heals `InitChunk` + current `SegmentMeta`; viewer waits up to `1.2s` boot settle before calling `mpv_load_p2p_stream` at real `(epoch, start_seg)`. | `room.js:2768`; `stream_viewer.rs:719-730,2290-2305`; `stream_host.rs:4066-4115` |
| 8 | **Host closes app** | Window `X` minimizes to tray if `minimize_to_tray && !force_quit` (stream keeps running). `tray_quit` -> `RunEvent::ExitRequested` synchronously runs `host.stop().await; viewer.stop().await;` (`800ms` timeout). Hard crash triggers OS `JobObject` (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) to kill `ffmpeg.exe` and `mpv.exe`. | `lib.rs:4598-4658,5046-5060`; `tray.rs:118-125`; `job_object.rs:18-56` |
| 9 | **Viewer disconnects unexpectedly** | `RoomDO` clears viewer's `isStreamViewer` file on `streamStop`. P2P actor keeps peer for `22s` grace (`absent_peers`) then calls `stream.remove_peer(k)` — **unless** evicted via `UpdateParticipants` (leaks keys, §6.4). Host `viewer_status` expires after `6s`. | `p2p.rs:5251-5277,8173-8202`; `stream_host.rs:2941` |
| 10 | **Video file becomes unavailable** | `ffmpeg.exe` exits early mid-stream. Host retries up to **7 attempts** (`0..=6`) stepping down `d3d11va` -> `libplacebo` -> `zscale` -> NVENC `Compat` -> `encoder.fallback()`, then breaks silently with `log_host(Warn)`. **No terminal `stream_stop` or user error toast is emitted to viewers** — viewers long-poll until `90s` timeout (`404 Not Found`). | `stream_host.rs:6264-6708`; `stream_viewer.rs:3172,3204-3206` |
| 11 | **Encoder or decoder fails** | **Host encoder:** 7-attempt cascade ending at `libx264`. Dual-Tier exit emits `LowTierDisabled` and falls back to single-tier ABR. **Viewer decoder:** `>36` dropped frames in first `10s` switches `mpv` to `hwdec="no"`; `onMpvEnded` error triggers up to `2` auto-reloads per `20s`. | `stream_host.rs:5043-5055,6618-6708`; `WatchRoom.tsx:1693-1710,4439-4489` |
| 12 | **Connection becomes unstable** | Blackout recovery restores LEDBAT floor after `>=4` missed pings (`220–500 kbps`). 2-peer double-symmetric-CGNAT emits `stream://nat-blocked` after `6s` and leaves stream. Rapid seeks coalesce via `pending_urgent_seek` (`400ms` settle, `800ms` cache / `1,200ms` global cooldown). | `p2p_stream.rs:2236-2243,3009-3015`; `stream_host.rs:1500-1502,2896-2938`; `stream_viewer.rs:1008-1022` |

---

## 16. Existing Tests and Their Coverage

### 16.1 Inventory of Existing Tests
- **`crates/epilod-core/src/fmp4.rs` (inline unit tests, `L1050-L1295`):** 8 tests covering partial box reads, `styp`/`sidx`/`free`/`mfra`, 64-bit `largesize`, dual-`traf` & single-track `tfdt` shifting, `parse_moof_first_tfdt_secs`, `23.976fps` CFR grid math, synthetic MP4 `stss`/`stts`, and MKV `Cues`.
- **`crates/epilod-core/src/p2p_stream.rs` (inline unit tests, `L3262-L4726`):** 18+ tests covering `StreamCrypto` roundtrip/AAD/1,024-pkt replay, Ed25519 cross-room/forged/oversized rejection, all `StreamPacket` codecs & nested `RelayForward` rejection, assembler bounds/SHA-256/cap/prune/ABR-supersede, LEDBAT single-bad-peer isolation & correlated global backoff & windowed min-RTT & voice-active reserve & jitter-adaptive target, mirror hysteresis & 3s weak-host promotion, `recommend_better_host`, Urgent Endgame, Hot-Standby Failover, upload probe math, ABR ladder, interleaved XOR FEC (incl. 4 consecutive losses + lazy recovery), `select_fec_group_size`, frontier NACK, `has_healthy_mesh`, full-coverage seeder preference, and 10-peer partial-mesh swarm simulation (`multiplier <= 1.25×`).
- **`src-tauri/src/stream_host.rs` (inline tests, `L6716-L8225`):** ~35 tests including real `ffmpeg.exe` tests (`real_ffmpeg_fmp4_pipe_silent_anamorphic_44100_and_tfdt_seek`, `real_ffmpeg_fmp4_tee_audio_only_branch_tcp_listener_before_spawn`, `real_ffmpeg_universal_format_matrix_produces_valid_fmp4`) plus arg builder, probe stderr, Dual-Tier split, Quality-First floor, `d3d11va` gate, and `PerPeerSendQueues` tests.
- **`src-tauri/src/stream_viewer.rs` (inline tests, `L3267-L3582`):** 7 async/unit tests covering RFC 8216 HLS v7 playlist, loopback HTTP security (`403`/`405`/`Range`/`410`), long-poll wake/cancel, VOD segment growth, `tfdt` offset, `pending_big_seek`, and `buffered_ahead_ms`.
- **`src-tauri/src/stream_subtitles.rs` (`L302-L442`) & `stream_shaders.rs` (`L72-L118`):** 3 subtitle tests (incl. real `ffmpeg.exe` MKV SRT extract) and 2 shader tests.
- **`src-tauri/src/stream_e2e.rs` (7 live `#[tokio::test]`s with real `ffmpeg.exe` + loopback UDP + headless `mpv.exe --vo=null --ao=null`):**
  1. `live_e2e_ffmpeg_encrypted_udp_mpv_seek_shaders_audio_only_and_subtitles` (`L121-L608`)
  2. `regression_host_no_loopback_mid_movie_start_and_seek_if_needed` (`L610-L804`)
  3. `live_e2e_seamless_mid_stream_abr_zero_reload` (`L806-L1262`)
  4. `regression_egyptian_adsl_weak_net_zero_stall_live_e2e` (`L1607-L1751`, 700k / 5% burst loss)
  5. `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e` (`L1753-L1964`, star CGNAT)
  6. `regression_quarter_mbps_250k_host_uplink_smooth_movie_live_e2e` (`L1966-L2109`, 250k uplink)
  7. `regression_dual_tier_simulcast_keeps_fast_viewer_hd_while_slow_viewer_stays_smooth_live_e2e` (`L2111-L2348`)
- **`src-tauri/src/stream_soak.rs` (3 `#[ignore]` chaos tests — NOT run in default `cargo test`):**
  1. `soak_2peer_1mbps_2min_pause_blackout_seek_frame_drops` (`L533-L732`)
  2. `soak_3peer_mixed_pause_play_hold_and_resync` (`L734-L1073`)
  3. `soak_8peer_swarm_1_5mbps_host_and_mirror_churn` (`L1075-L1375`, `upload_multiplier <= 1.85×`)
- **`server/epilod-sync/test/room.test.js`:** `P2P-STREAM-01` (`L2453-L2607`) — covers `p2pstream1` cap gating, watcher isolation, `hostUsername` stamping, `STREAM_ACTIVE` lock, DO hibernation persistence, `replace: true`, `streamRequest` 1/30s + 10s room anti-flood, viewer file cleanup, and disconnect stop.
- **Frontend (`tests/`):** `p2pStreamWiring.test.ts` (static regex check + `parseMpvPausedForCachePayload`), `streamBackdrop.test.ts` (11 runtime tests), `readyPlayGate.test.ts` (`computeStreamStartBufferMs`), `syncAndPlaylist.test.ts` (`STREAM_RESYNC_DRIFT_WARN_SECS`), `roomBackdrop.test.ts`.

### 16.2 Coverage Gaps & Blind Spots
1. **Zero real-WAN / real-NAT / real-ISP tests** (all E2E/soak tests use `127.0.0.1` loopback + synthetic proxies).
2. **Zero hardware encoder (`NVENC`/`QSV`/`AMF`/`D3D12VA`) or Vulkan `libplacebo` live E2E tests** (all E2E/soak tests run `libx264` with `d3d11va = false, vulkan_libplacebo = false`).
3. **Zero real GPU rendering / shader / `hwdec` drop tests** (all `mpv.exe` tests run `--vo=null --ao=null`).
4. **Zero codec variety or visual quality tests** (no HEVC/AV1/VP9/HDR/5.1/VFR/Remux E2E; no VMAF/PSNR/SSIM).
5. **Zero CPU/RAM/battery/bandwidth profiling benchmarks**, and all 3 `stream_soak.rs` tests are `#[ignore]`.
6. **Zero React runtime tests** for `useStreamStore`, `StreamPanel`, `RoomPanel`, `WatchRoom` stream effects, `useStreamRequestState`, or `useResumeStore`'s `isStreamViewer` guard.
7. **Zero regression test** for `RoomDO` same-`sessionId` `streamStart` hijack, `p2p.rs` `est_upload_kbps` 120ms clobber, or `UpdateParticipants` peer leak.

---

## 17. Architectural Bottlenecks

Ranked by real-world impact on bandwidth efficiency, visual quality per bit, latency, reliability, and CPU/GPU:

1. **Forced fixed-GOP, `-no-scenecut 1`, tight CBR/VBV encoding without modern codecs (`stream_host.rs:395-404, 570-743`):**
   - Disables scenecut, sets `maxrate 1.04–1.08×` / `bufsize 0.55–0.70×` despite having a **120s banking buffer**, omits `-bf 2` on NVENC, leaves QSV/AMF/D3D12VA on crude presets, never uses bundled `libx265` / `av1_*` / `libsvtav1`, and forces 1080p HDR -> 8-bit SDR. This is the single largest limiter of **visual quality per bit**.
2. **Smart Remux rejects nearly all real-world movies (`stream_host.rs:276-339`):**
   - Requires uniform short GOPs aligned to ~3.0s (`max - min <= 0.60s`), `<= target_kbps + 120`, and SDR 8-bit `yuv420p` — forcing unnecessary lossy re-encoding even when a source movie is already low-bitrate H.264/HEVC.
3. **120ms `est_upload_kbps` clobber bug (`src-tauri/src/p2p.rs:201-205, 8160-8163`):**
   - Silently wipes out `UploadProbe`'s measured bandwidth back to `1,000 kbps` (or voice estimate) every 120ms, corrupting `SwarmScheduler` weights, mirror promotion, `recommend_better_host`, and viewer relay caps.
4. **Star-topology linear `N×` upload under symmetric CGNAT / partial meshes (`p2p_stream.rs:2695-2710`):**
   - Whenever peers cannot directly hole-punch to each other, swarm striping turns off and the host uploads `N` full copies.
5. **Redundant packet copies & coarse 4ms pacer (`stream_host.rs:2175-2240, 2655`, `stream_viewer.rs:1841-1887`):**
   - Unconditional 2× `InitChunk` + 2× `SegmentMeta`, uncoordinated viewer proactive block pushes before `SwarmAdvert` propagates, `4ms` bursty token-bucket drains (up to 24 pkts), LEDBAT undercounting IPv4/IPv6 headers by 39–59B/pkt, and unpaced Audio-Only branch.
6. **FFmpeg process kill/respawn on ABR & seek (`stream_host.rs:5225, 6074`):**
   - Adds startup latency, discards in-flight/banked segments, and prevents fluid millisecond-level rate adaptation.
7. **1080p CPU decode + CPU filter bottleneck (`stream_host.rs:358-376, 519-554`):**
   - Most 1080p H.264/HEVC files decode on CPU, and all scaling/denoise/fallback tone-mapping copies frames through CPU memory.
8. **Transport loop starvation & single global `stream_aead_bucket` (`p2p.rs:145, 4564-4697`):**
   - `tokio::select! { biased; }` + stream-before-voice demux + single pre-AEAD bucket expose both voice jitter and cross-peer stream starvation under high load or spoofed floods.
9. **Double RAM buffering on viewer (`120 MiB` `StreamViewerBuffer` + `40/15 MiB` `mpv` demuxer):**
   - Two independent in-memory copies of active segments plus `3.0s` fixed segment latency floor.

---

## 18. Missing Measurements

Before redesigning the next-generation streaming architecture, these empirical measurements **do not exist** and must be collected:

1. **Per-codec VMAF / SSIM / BD-rate curves** on representative Epilod content (live-action dark scenes, film grain, action, anime, 1080p/720p/480p) comparing: `h264_nvenc`/`qsv`/`amf`/`libx264` vs `hevc_*`/`libx265` vs `av1_*`/`libsvtav1` at `280k`, `420k`, `650k`, `950k`, `1,450k`.
2. **Real-world VBV tightness impact:** Quantify bitrate overshoot vs. VMAF gain comparing current `1.04–1.08× / 0.55–0.70×` tight CBR vs. `1.5–2.0× / 2.0–4.0×` looser VBR with scenecut enabled.
3. **Real host CPU / GPU / RAM / Wattage** across 1080p/4K H.264/HEVC/AV1 sources with CPU vs `d3d11va` decode and single-tier vs Dual-Tier Simulcast.
4. **Real WAN upload/download overhead:** Actual `%` of bytes spent on NACK retransmissions, FEC parity, 2× Init/Meta, proactive viewer push duplicates, and fMP4 muxing across real residential ADSL/cable/4G/CGNAT links.
5. **Real-world NAT hole-punch success rate** & partial-mesh frequency across target user ISPs (to know how often multi-viewer rooms actually hit `has_healthy_mesh` vs. falling back to `N×` star).
6. **Actual `ffmpeg.exe` restart / first-segment latency** for seeks, ABR switches, and `libplacebo` vs `zscale` HDR tone-mapping on mid-range & low-end Windows laptops.
7. **Voice MOS / jitter / packet-loss impact** while streaming `1.5–3.8 Mbps` IPv4 video inside the `biased;` P2P actor loop.

---

## 19. Dependencies and Constraints

- **Bundled binaries (`scripts/mpv.lock`, `src-tauri/resources/mpv/`):**
  - `ffmpeg.exe`: `N-128766-gcd4e96eb3` (`108,471,296` bytes; static `shinchiro/mpv-winbuild-cmake`, built with `libx264`, `libx265`, `libsvtav1`, `libaom-av1`, `libvpx-vp9`, `libopus`, `nvenc`, `amf`, `libvpl`, `d3d12va`, `libplacebo`, `libzimg`, **no `ffprobe.exe`**).
  - `mpv.exe`: `v0.42.0-38-gbcde6b93c` (`121,794,560` bytes; `libplacebo v7.391.0`, `libdav1d`).
- **Licensing:** GPL-3.0-only (`src-tauri/Cargo.toml`).
- **Platform:** Windows-only Win32 APIs (`HWND`, `PrintWindow`, `WSAIoctl`/`setsockopt`, `JobObject`, `SetThreadExecutionState`, COM `INetworkCostManager`, named pipes).
- **CI crate-feature invariant:** `epilod-installer-core` compiles `epilod-core` with `default-features = false` — all media/crypto modules (`fmp4`, `p2p_stream`) **must** remain gated under `#[cfg(feature = "full")]`.
- **Cloudflare \$0 invariant:** `RoomDO` uses SQLite WebSocket Hibernation API; no incremental video/audio egress budget on Workers, DO, R2, or TURN.
- **Security boundary:** WebView2 CSP blocks `http://127.0.0.1:*`; `mpv_load_stream_url` `DEF-025` SSRF checks remain enforced for external URLs.
- **MTU constraint:** `1,100`-byte UDP block payload keeps IPv6 encrypted datagrams (`1,207B`) safely below WireGuard/PPPoE/cellular MTUs.
- **Room size:** `MAX_ROOM_USERS = 16`, `MAX_SWARM_PEERS = 16` (effectively 14 viewers due to host slot inclusion bug).

---

## 20. Complete File and Function Reference

| File | Key Structs / Functions / Components | Lines |
|---|---|---|
| `crates/epilod-core/src/fmp4.rs` | `parse_box_header`, `Fmp4StreamSplitter`, `parse_init_track_timescales`, `shift_moof_tfdt_in_place`, `parse_moof_first_tfdt_secs`, `compute_transcode_grid`, `align_seek_to_grid`, `safe_mpv_epoch_start_secs`, `extract_mp4_keyframe_times`, `extract_mkv_cues_times` | `1-1295` |
| `crates/epilod-core/src/p2p_stream.rs` | `ReplayWindow1024`, `StreamCrypto`, `sign_init_segment_for_track`, `sign_segment_header_for_track`, `StreamPacket` (20 opcodes), `InitSegmentAssembler`, `generate_interleaved_xor_fec`, `select_fec_group_size`, `StreamSegmentAssembler`, `PerPeerLedbatPacer`, `HostUplinkCoordinator`, `SwarmScheduler`, `FailoverCoordinator`, `recommend_profile_from_probe`, `STREAM_ABR_LADDER`, `abr_step_down`, `abr_target_for_throughput`, `abr_target_up_for_throughput` | `1-4726` |
| `crates/epilod-core/src/p2p.rs` | `EP2_V2_BEACON_PREFIX`, `candidate_priority`, `encode_ep2_beacon_v2`, `decode_and_verify_ep2_beacon_v2`, `compute_birthday_probe_ports`, `P2pIdentity::try_establish_stream_with_psk` | `12, 134-141, 181-361, 2096-2126, 2652-2794` |
| `crates/epilod-core/src/cloud_sync.rs` | `ClockSyncEstimator`, `update_stream_micro_stretch`, `DriftController::cloud_resilient`, `CloudStreamInfo`, `CloudClientMsg`, `CloudServerMsg` | `150-471, 781-1245` |
| `crates/epilod-core/src/mpv_ipc.rs` | `set_p2p_stream_mpv_props_cmds`, `reset_p2p_stream_mpv_props_cmds`, `set_p2p_cinema_restore_cmds`, `set_glsl_shaders_cmd`, `set_hwdec_cmd`, `launch_args_with_fonts`, `MpvIpcLoadTracker` | `311-385, 655-708, 993-1218` |
| `crates/epilod-core/src/logging.rs` | `RingLogger`, `redact_secrets` (asymmetry gap vs `error_report.rs`) | `101-118` |
| `src-tauri/src/stream_host.rs` | `compute_lookahead_limits`, `compute_per_peer_lookahead_segs_with_priority`, `evaluate_dual_tier_split`, `evaluate_room_buffer_hold`, `StreamEncoderKind`, `can_smart_remux`, `are_remux_durations_p2p_safe`, `should_use_d3d11va_for_media`, `build_ffmpeg_args`, `parse_ffmpeg_probe_stderr`, `probe_encoders_cached`, `probe_nvenc_quality_tier`, `PerPeerSendQueues`, `spawn_host_p2p_pump`, `StreamHostController` (`prewarm_next_episode`, `set_audio_only_branch`, `set_low_tier_branch`, `adapt_bitrate_in_place_with_actor`, `probe_upload`, `start_p2p_stream`, `spawn_seek_p2p_stream_if_needed`, `spawn_epoch_locked`) | `1-8225` |
| `src-tauri/src/stream_viewer.rs` | `StreamViewerBuffer` (`MAX_VIEWER_RAM_BYTES`, `BACK_BUFFER_SEGMENTS`, `build_hls_playlist`), `StreamViewerController` (`start_p2p_viewer`, `start_session`, `push_segment`, `take_ready_big_seek`, `begin_new_epoch`), `constant_time_eq`, `parse_range_header`, `handle_http_connection` | `1-3582` |
| `src-tauri/src/stream_subtitles.rs` | `parse_embedded_text_subtitles`, `build_subtitle_extract_args`, `extract_embedded_text_subtitles` | `1-442` |
| `src-tauri/src/stream_shaders.rs` | `CAS_FSR_GLSL`, `ANIME4K_LITE_GLSL`, `ensure_stream_shader_paths_in` | `1-118` |
| `src-tauri/src/p2p.rs` | `StreamTransportHandle`, `admit_udp_packet`, `configure_udp_stream_buffers`, `recreate_udp_socket`, `spawn_network_discovery`, main `tokio::select! { biased; }` loop, `RemoteBeacon`, `UpdateParticipants`, `send_punch_burst`, `build_canonical_stream_slots`, 120ms tick | `132-572, 2138-2160, 3585-3821, 4332-4381, 4564-5088, 5248-5818, 7873-8696, 9250-9322` |
| `src-tauri/src/turn.rs` | `allocate_turn_auto`, `allocate_turn_udp_dedicated`, `allocate_turn_tls_single`, `send_to_peer`, UDP blackhole probe | `58-120, 648-711, 886-1266` |
| `src-tauri/src/cloud_sync/mod.rs` | `run_cloud_sync_loop`, `local_drift_tick`, `viewer_hold_if_unbuffered`, `StreamStart`/`StreamStop`/`StreamRequest` handlers, `UserPlay`/`UserPause`, `KEEPALIVE_INTERVAL` | `48, 261-270, 726-1176, 1345-2186, 2479-2491, 2868-2967, 3448-3474, 3527-3987, 4413-4427, 4670-4695` |
| `src-tauri/src/lib.rs` & `tray.rs` | `reset_p2p_stream_props`, `mpv_load`, `mpv_load_stream_url` (`DEF-025`), `mpv_seek`, `mpv_load_p2p_stream`, all `stream_*` commands, `tray_quit`, `ExitRequested` | `lib.rs:312-1138, 1685-1689, 3426-3444, 4598-4658, 5046-5060`; `tray.rs:50-137` |
| `src-tauri/src/mpv/{mod,ipc,process,hwnd}.rs` | `MpvController`, `resolve_mpv_exe`/`resolve_ffmpeg_exe`, 10 observed props, child `HWND`, `PrintWindow` backdrop | `process.rs:42-120`; `hwnd.rs:61-621`; `ipc.rs:20-430`; `mod.rs:250-1274` |
| `src-tauri/src/power.rs`, `job_object.rs`, `error_report.rs` | `KeepAwakeGuard`, `spawn_power_resume_listener`, `is_connection_metered_blocking`, `assign_pid_to_kill_job`, `sanitize_text` | `power.rs:1-385`; `job_object.rs:1-72`; `error_report.rs:12-492` |
| `server/epilod-sync/src/room.js` & `index.js` | `SERVER_CAPS`, `sanitizeStreamInfo`, `streamStart`, `streamStop`, `streamRequest`, `expireAbsentHostIfNeeded`, `peek`, `notifyWatchers`, `handleDisconnect`, `peekCache` | `room.js:20-39, 127-174, 632-680, 826-903, 1506-1637, 2599-2769, 2835-2943`; `index.js:94-97, 427-497` |
| `src/store/useStreamStore.ts` | `STREAM_QUALITY_PROFILES`, request timers, `useStreamStore` | `1-270` |
| `src/lib/{streamActions,useStreamRequestState,mpv,mpvPayload,syncReady,syncSpeedGuard,syncHealth,streamBackdrop}.ts` | `startOrUpdateHostStream`, request hooks, IPC wrappers, `computeStreamStartBufferMs`, speed clamp, `4.5s` drift warn, artwork resolver | Full files |
| `src/components/{WatchRoom,StreamPanel,RoomPanel,ChatStreamStrip,StreamRequestToast,StreamLoadingCurtain,FrozenVideoFrame,ViewportPlaceholder,FileMismatchBanner,PlaybackPanel,TransportBar,Scrubber}.tsx` | UI orchestration, quality/data/shader/audio-only controls, CTAs, loading curtain, frozen seek canvas, buffer scrubber | Targeted stream regions cited throughout |
| `src-tauri/src/stream_e2e.rs`, `stream_soak.rs`, `tests/p2pStreamWiring.test.ts`, `tests/streamBackdrop.test.ts`, `server/epilod-sync/test/room.test.js` | Live loopback E2E (7), `#[ignore]` chaos soak (3), static wiring (2), backdrop (11), `P2P-STREAM-01` | Cited in §16 |

---

## Final Assessment

### A. What We Already Have
Epilod Party already has a **remarkably complete, security-conscious, zero-hosting-cost (\$0) P2P streaming engine** in production:
- Direct encrypted UDP (`ChaCha20-Poly1305`, `0x80..=0xBF` tags, `ReplayWindow1024`) with end-to-end host `Ed25519` authentication over `init.mp4` and every segment.
- Complete structural separation from Cloudflare Workers/DO/TURN (only 3 tiny JSON metadata messages hit `RoomDO`, ~2 SQLite writes per 2h movie; zero media bytes relayed on Cloudflare).
- Hardened loopback HTTP/1.1 HLS v7 Virtual VOD server (`127.0.0.1:0`, constant-time `X-Epilod-Token`, CSP-isolated from WebView2, `Notify` long-poll, 120 MiB RAM ring with zero disk writes).
- Mature reliability machinery: exact CFR GOP math, dual-`traf` `tfdt` seeking, 10-rung ABR with seamless same-epoch handoff, LEDBAT with voice-priority QoS (`40ms` / `48 kbps` reserve), adaptive interleaved XOR FEC (`stride = 4`), frontier NACK + Urgent Endgame, Dual-Tier Simulcast (`80k/240p`), Audio-Only emergency branch, decoupled text subtitle extraction, lazy clean-room GLSL shaders (`cas_fsr`, `anime4k_lite`), Hot-Standby Failover, and auto-next pre-warming.
- Strong unit and loopback E2E simulation coverage proving the protocol functions end-to-end on synthetic `libx264` streams under simulated ADSL/CGNAT/churn conditions.

### B. What Is Limiting Efficiency
1. **Encoder compression efficiency:** Tight CBR-like VBV (`maxrate 1.04–1.08×`, `bufsize 0.55–0.70×`), disabled scenecut, missing NVENC B-frames, crude QSV/AMF/D3D12VA configs, no `libx265` / `AV1` usage (despite being **already bundled** in `ffmpeg.exe`), and forced 1080p HDR -> 8-bit SDR down-conversion waste substantial upload bandwidth for a given visual quality.
2. **Overly rigid Smart Remux gate:** Rejects most real-world H.264/HEVC files with variable GOPs or slightly higher bitrate, forcing avoidable lossy transcoding.
3. **Transport bugs eroding efficiency & stability:** `est_upload_kbps` 120ms clobber (`p2p.rs:8160-8163`), LEDBAT `39–59B/pkt` header undercount, unconditional 2× `InitChunk`/`SegmentMeta`, uncoordinated viewer proactive push duplication, unpaced Audio-Only branch, `biased;` loop stream-before-voice starvation risk, global pre-AEAD `stream_aead_bucket`, and canonical slot host inclusion (capping at 14 viewers).
4. **Multi-viewer scaling cliff:** Healthy meshes scale well (`~1.05–1.85×` in simulation), but symmetric CGNAT / partial-mesh rooms drop straight to linear `N×` host upload, and 2-peer double-symmetric-CGNAT hard-fails after `6s`.
5. **Compute & startup overhead:** `d3d11va` disabled for `<=1080p` H.264/HEVC (CPU decode by default), CPU filter pipeline, FFmpeg kill/respawn on ABR/seek, double viewer RAM buffering (`120 MiB` + `40/15 MiB`), and `KeepAwakeGuard` per-thread `SetThreadExecutionState` bug.
6. **Correctness/security edges:** `RoomDO` same-`sessionId` hijack, `UpdateParticipants` peer leak, shutdown socket retention, legacy `sock_v4` TURN unwrap gap, dead-code `ManualPlay` buffer-hold cooldown, `RoomPanel` inline host-start divergence, and silent host exit on missing/unreadable source file.

### C. What Needs Further Investigation
1. **Real-world codec & rate-control benchmarking:** Measure VMAF/SSIM/bitrate/CPU/encode-time on real movies for `hevc_*`, `libx265`, `av1_*`, and `libsvtav1` in the bundled `ffmpeg.exe`, plus looser VBV (`bufsize 2–4×`) with scenecut enabled.
2. **Empirical NAT & ISP topology telemetry:** What percentage of real Epilod room pairs achieve direct UDP P2P, what percentage form healthy multi-viewer meshes, and how often does double-symmetric-CGNAT block streaming?
3. **Non-restart ABR / dynamic bitrate feasibility:** Can `ffmpeg` (or a direct `libavcodec`/NVENC/libsvtav1 integration) change bitrate/QP dynamically on segment boundaries without killing and respawning the process?
4. **Adaptive GOP / variable-duration segmenting:** What changes in `fmp4.rs`, `stream_host.rs`, `stream_viewer.rs`, and `SwarmScheduler` are needed to support scenecut keyframes and Smart Remux of real-world variable-GOP H.264/HEVC/AV1 files?
5. **Live GPU hardware-decode & HDR passthrough profiling:** Measure actual CPU/GPU/battery wattage on representative Windows laptops (Intel iGPU, GTX 1650/RTX, AMD) when enabling `d3d11va` for `<=1080p` and preserving 10-bit PQ HDR for HDR displays.
6. **True WAN voice+video coexistence test:** Quantify voice jitter/MOS under real residential upload saturation to evaluate moving away from `biased;` select and the single global `stream_aead_bucket`.
7. **Viewer capability negotiation design:** Define how peers advertise hardware HEVC/AV1 decode & HDR display support in `~EP2:V2:` / `SwarmAdvert` before selecting next-gen codecs.
