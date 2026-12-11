# Epilod Party — Production Voice Architecture & Resilience Audit

**Audit Mode:** Read-Only Source & Architecture Inspection  
**Date:** 2026-12-11  
**Scope:** End-to-end voice pipeline (WASAPI/CPAL capture -> DSP -> Opus -> P2P/TURN transport -> `RoomDO`/`PresenceDO` signaling -> Jitter Buffer -> Mixer/Playback -> React/Tauri UI), failure matrix, latency budget, multi-peer scaling (2–16 peers), test evidence audit, and prioritized hardening roadmap.

---

## 1. Executive Summary & Current Reliability Verdict

### Verdict: **Strong P2P + Audio DSP Core; Newly Integrated TURN Fallback Is Structurally Sound in Code, but Unverified Live & Has 6 Concrete Edge-Case Gaps**

Epilod Party implements a **P2P-first full-mesh voice architecture** backed by a custom **RFC 5766 TURN client** (`src-tauri/src/turn.rs`) and **Cloudflare Durable Objects signaling** (`server/epilod-sync/src/room.js`, `presence.js`).

#### Honest Answer: *What happens when anything goes wrong, how fast does it recover, and what does the user experience?*
1. **Microphone / Audio Device Failure (Unplug, Bluetooth HFP drop, Driver stall, Sleep/Wake):**
   - `StreamWatchdogState` (`src-tauri/src/voice.rs:572-633`) detects a stalled capture or playback callback after **1,500 ms** (`STALL_MS = 1500`) and restarts the stream with bounded backoff `[0, 500, 1000, 2000, 5000] ms`. WASAPI hotplug/default-device notifications (`register_wasapi_flag_notifier`, `voice.rs:1947-1964`) trigger immediate reopen on device swap, and wall-clock jump detection (`> 2,500 ms`, `voice.rs:3088-3159`) recovers from OS sleep/resume.
   - **User experience:** **~1.5 s – 2.5 s** of silence during a stall/unplug, followed by automatic recovery without toggling voice.
2. **Direct UDP Blocked at Join (Symmetric NAT, Strict Firewall, CGNAT):**
   - `P2pActor` pre-warms Cloudflare TURN credentials + allocation **in parallel** with UDP hole punching as soon as voice starts with >=1 other peer in voice (`src-tauri/src/p2p.rs:7030-7065`). `allocate_turn_auto` (`src-tauri/src/turn.rs:525-565`) starts UDP TURN at `0 ms` and races TURN-over-TLS (`:443`) at `350 ms`.
   - If Direct UDP succeeds within `600 ms`, it carries voice (`DirectLan` / `DirectWan` / `"directIpv6"`), and idle TURN is torn down after `15 s` (`p2p.rs:7166-7183`) while caching credentials in RAM. If Direct UDP fails, `rebuild_voice_routing` flips to `turnRelayed` at **~600–720 ms** (`p2p.rs:2187-2215`, `7065-7085`).
   - **User experience:** Typically **< 0.75 s** from join to audible voice even behind Symmetric NAT or UDP-blocking firewalls, with no manual toggle.
3. **Mid-Call Network Drop / Outage:**
   - During voice, keepalives run every **600 ms** (`p2p.rs:6753-6758`). If no authenticated packet arrives for **1,800 ms** (`demote_after`, `p2p.rs:6772-6776`), `bidirectional_verified` flips `false`, routing switches to 1-hop peer relay or `turnRelayed` (using cached credentials in ~150–350 ms if TURN was torn down), and Direct UDP re-punches every `15 s` in `FallbackSyncplay` (`p2p.rs:6815-6829`) to auto-upgrade back when direct connectivity returns.
   - **Caveat (Observed Gap):** If **outbound-only** UDP fails while inbound UDP from the peer still arrives (asymmetric outage), `last_rx_at` keeps updating so the sender does **not** demote the path (see Roadmap **P1-2**).
4. **Signaling / WebSocket Disconnect (`RoomDO`):**
   - Authoritative `inVoice`, `voiceMuted`, `voiceDeafened` are persisted on `RoomDO` socket attachments (`room.js:668-670`, `1112-1129`, `1680-1682`) and merged in UI via `mergeParticipantVoiceEntry` (`src/lib/voiceConnectivity.ts:9-45`). Existing direct/TURN audio continues uninterrupted during brief WebSocket reconnects.
5. **TURN Server / Quota Exhaustion / Unverified Live Behavior:**
   - If Cloudflare TURN fails, hits the `20,000` monthly grant kill-switch (`room.js:1144-1169`, `presence.js:3275-3295`), or `TURN_KEY_ID` is unset, `requestTurnCredentials` degrades to `enabled: false`; voice falls back to Direct UDP + 1-hop Peer Relay.
   - **Critical Evidence Gap:** All TURN tests to date use a **mocked localhost UDP server** (`src-tauri/src/turn.rs:1192-1334`). Live Cloudflare TURN (`turn.cloudflare.com:3478` / `turns:443`), live TLS allocation, and real cross-NAT failover have **not yet been executed** in an automated or real-device test.

---

## 2. Complete Architecture Diagram

```mermaid
flowchart TB
    subgraph Frontend ["Frontend (React / TypeScript / Tauri IPC)"]
        UI["RoomPanel / TransportBar / ChatSidebar / PartyLoungeShared"]
        VS["useVoiceStore + voiceActions.ts"]
        VC["voiceConnectivity.ts (mergeParticipantVoiceEntry)"]
        VT["src/lib/voice.ts (Tauri invoke + events)"]
        UI --> VS --> VT
        UI --> VC
    end

    subgraph AudioPipeline ["Rust Audio Engine (src-tauri/src/voice.rs + epilod-core/voice_dsp.rs)"]
        CAP["WASAPI Shared Comm Capture / CPAL Fallback (48kHz Mono / Rubato Resampler)"]
        TXDSP["TX DSP 10ms: HPF 80Hz -> AEC3 -> DPDFNet/RNNoise + VAD -> VoiceGate -> AGC2 -> Compressor"]
        ENC["Opus Encoder (20ms, VoIP, FEC, ABR 24-72 kbps; <=28 kbps on TURN)"]
        MIX["RX Jitter Buffer (20-120ms) -> Opus Decode -> PeerRxLeveler -> RxEchoSuppressor -> Stereo Mix"]
        OUT["CPAL Output Stream (1s Stereo RingBuffer)"]
        CAP --> TXDSP --> ENC
        MIX --> OUT
    end

    subgraph Transport ["Rust P2P & TURN Transport (src-tauri/src/p2p.rs + turn.rs)"]
        VTH["VoiceTransportHandle (tx_targets, rx_tx, atomics)"]
        ACT["P2P Actor Loop (120ms tick, Discovery/STUN/UPnP/PCP, Hole Punching)"]
        SEC["X25519 + ChaCha20-Poly1305 + 64-pkt Replay + E2EE Origin HMAC-SHA256"]
        TURN["RFC 5766 TURN Client (UDP Dedicated / TLS :443, ChannelData 4B)"]
        ENC --> VTH
        VTH --> SEC
        SEC -->|"Direct LAN/WAN/IPv6 or 1-Hop Relay"| NET(("Internet / LAN"))
        SEC -->|"ChannelData (0x4000..0x7FFF)"| TURN
        TURN -->|"UDP :3478 or TLS :443"| CF_TURN[("Cloudflare Realtime TURN")]
        CF_TURN --> NET
        ACT <--> VTH
        NET --> SEC --> MIX
    end

    subgraph Signaling ["Cloudflare Worker Signaling (server/epilod-sync)"]
        CS["cloud_sync/mod.rs (WebSocket Client)"]
        ROOM["RoomDO (room.js): voiceStatus, p2pSignal, requestTurnCredentials"]
        PRES["PresenceDO (presence.js): turn_quota SQLite Kill-Switch"]
        ACT <--> CS
        CS <-->|"WSS"| ROOM
        ROOM -->|"RPC consumeTurnQuota"| PRES
        ROOM -->|"HTTPS POST ttl=3600"| CF_API["Cloudflare TURN Credential API"]
    end
```

---

## 3. Audio Capture-to-Playback Pipeline

### 3.1 Capture & Resampling (`src-tauri/src/voice.rs`)
- **Enumeration & Metadata:** `query_wasapi_metadata` (`voice.rs:447-474`) calls `wasapi::initialize_mta()` and inspects `Role::Communications` and `Role::Console` defaults; `list_voice_devices` (`voice.rs:476-551`) enumerates CPAL devices, flags Bluetooth (`is_bluetooth_name`, `voice.rs:430-443`) and HFP (`is_hfp_profile_name`, `voice.rs:565-568`), and detects permission denials (`permission_denied` / `0x80070005` / `micBusy` `0x8889000a` via `classify_audio_open_error`, `voice.rs:635-655`).
- **Device Selection:** `resolve_input_device_choice` (`voice.rs:712-734`) prefers explicit ID -> `Communications` default -> `Console` default -> first, **skipping Bluetooth mics if any wired mic exists**.
- **Capture Initialization (`open_input_stream`, `voice.rs:2270-2369`):**
  - **Primary (non-BT):** `try_open_wasapi_comm_input_stream` (`voice.rs:2204-2268`) -> `setup_and_run_wasapi_comm_capture` (`voice.rs:2056-2200`) opens 48 kHz mono `f32` in `StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: min_time.max(100_000) }` (>=10 ms). When `use_comm_category` is enabled, it sets `StreamCategory::Communications` and binds `aec_ctrl.set_echo_cancellation_render_endpoint(Some(render_id))`. Writes into a lock-free `HeapRb::<f32>::new(48_000)` (1 s).
  - **Fallback / Bluetooth:** `build_cpal_input_stream` (`voice.rs:2567-2631`) requests 10 ms `BufferSize::Fixed` (`low_latency_stream_config`, `voice.rs:2551-2565`) or default config, converting `F32`/`I16`/`U16`/`I32` to mono (`push_pcm_to_mono_rb`, `voice.rs:1966-1986`).
  - **Resampling:** `build_mono_48k_resampler` (`voice.rs:2741-2761`) uses `rubato::FastFixedIn::<f32>` (Cubic) whenever `src_rate != 48_000`.
  - **Movie Loopback Reference:** `open_loopback_stream` (`voice.rs:2372-2448`, skipped for Bluetooth) captures output audio for echo detection.

### 3.2 TX DSP Chain (`run_dsp_tx_thread`, `voice.rs:2889-3823`, `THREAD_PRIORITY_HIGHEST`)
Processes **10 ms (480-sample)** chunks using `HighResSleeper` (`CreateWaitableTimerExW`, `voice.rs:2504-2549`):
1. **High-Pass Filter:** `BiquadHighPass::new_80hz_48k` (`voice_dsp.rs:32-86`).
2. **AEC:** `WebRtcAec3Canceller` (`voice_dsp.rs:290-413`) with `sonora::AudioProcessing` AEC3 (`delay_ms` 0..=500, optional `DecIcassp2022Onnx` residual suppressor) + `SpeakerEchoDetector` (`voice_dsp.rs:556-697`, Pearson threshold `0.80` headphone / `0.70` speaker).
3. **Noise Suppression + VAD:** `VoiceDenoiser` (`voice_dsp.rs:776-1385`) — 2.5 ms transient de-clicker -> `DpdfNetOnnxEngine` (`DpdfNet8` TX, auto-throttles if `dpdf_avg_us > 6500` for 20 frames) + optional `GtcrnDereverbOnnx` -> `sonora` NS fallback -> `VoiceActivityDetectorWrapper` + `SileroVadOnnx` (240 ms speech hangover) -> silence floor smoother.
4. **Voice Gate:** `VoiceGate` (`voice_dsp.rs:1402-1746`) — 20 ms pre-roll, 200 ms Classic / 420 ms Aura hangover, 8 ms / 25 ms click-free release ramps.
5. **AGC & Dynamics:** `WebRtcAgc2Leveler` (`voice_dsp.rs:421-552`) + `VoiceCompressor` (`voice_dsp.rs:1753-1961`).

### 3.3 Opus Encoding & Adaptive Bitrate (`voice.rs:2924-2933`, `3652-3755`; `voice_dsp.rs:2610-2762`)
- Accumulates two 10 ms frames into **20 ms (960 samples)** for `OpusEncoder` (`SampleRate::Hz48000`, `Channels::Mono`, `Application::Voip`, complexity `9`, `inband_fec = true`, `dtx = false`, `Signal::Voice` or `Signal::Auto` when NS is Off).
- **`AdaptiveBitrateController::room_bitrate_cap_bps_for_mode`** (`voice_dsp.rs:2655-2691`): starts at `64 kbps` (up to `72 kbps` in raw music mode for `<=2` peers); scales down by estimated upload (`(est_upload_kbps * 0.75) / active_tx_peers`) or peer count (`0..=3`: 64–72k, `4..=5`: 32k, `6+`: 24k).
- **TURN Bandwidth Cap (`voice.rs:3708-3721`):** When `tr.turn_relayed_active` is true, `room_cap = room_cap.min(28_000)` (enforced directly on the Opus encoder).
- **Loss/RTT Downshift (`update_with_room_cap`, `voice_dsp.rs:2698-2761`):** `loss >= 8% || rtt > 400 ms` -> `24 kbps` (12% expected loss); `loss > 4% || rtt > 300 ms` -> `24 kbps` (8%); `loss > 2% || rtt > 180 ms` -> `<=32 kbps` (4%). Upshifts require `500..=1500` clean ticks (10–30 s).

### 3.4 Jitter Buffer, Mixing & Playback (`run_mix_rx_thread`, `voice.rs:3966-4632`; `voice_dsp.rs:2288-2606`)
- **`PeerJitterBuffer`:** Initial target `2` frames (`40 ms`), `min_target_frames` (`2` Aura / `1` Classic), `effective_target_frames` clamped `min..=6` (`20–120 ms` / `40–120 ms` Aura). Hard cap `< 16` queued frames (`320 ms`).
- **Adaptation:** EWMA interarrival jitter ignoring DTX gaps (`>250 ms` arrival / `<=120 ms` TS); `stall_cushion_frames` adds `+1..+2` on `>=2` consecutive underruns, decays after `75` clean frames (`1.5 s`).
- **FEC/PLC & Drift:** Uses next-frame Opus FEC (`lookahead_seq`) before PLC (`voice_dsp.rs:2571-2604`); sheds `1–2` oldest frames if queue exceeds `eff_target + 2` and trims `1` frame per 50 ticks on clock drift.
- **RX Processing & Mix:** Decodes -> `PeerRxLeveler` (freezes on PLC) -> `RxMinFloorTracker` + async-initialized `VoiceDenoiser` (capped to 3 peers/tick & `<9 ms` via `rx_neural_budget`) -> `RxEchoSuppressor` (1 s window, ducks own echo to `0.06`, `0.7` on double-talk) -> stereo mix -> `rubato` resample if `rate != 48_000` -> `HeapRb::<f32>::new(96_000)` output ringbuffer (`compute_output_pacing_delay_ms` paces 19–22 ms around 25–40 ms cushion). On underrun, CPAL output decays `*last_l *= 0.9; *last_r *= 0.9` (`voice.rs:1988-2018`).

### 3.5 Where Audio Can Become Silent, Delayed, Distorted, Duplicated, or Dropped
- **Silent:** Mic permission denied (`0x80070005`), exclusive lock (`0x8889000a`), device unplug/Bluetooth HFP drop (1.5 s watchdog gap), or `VoiceGate` threshold too high on quiet headset mics.
- **Delayed:** Output ringbuffer cushion (`25–40 ms`) + `PeerJitterBuffer` (`40–120 ms`) + `VoiceGate` pre-roll (`20 ms`) + Opus framing (`20 ms`).
- **Distorted:** Bluetooth HFP 8/16 kHz fallback profile, `dpdf_avg_us > 6.5 ms` causing CPU throttle/crossfade to `sonora` NS, or multiple consecutive PLC frames.
- **Dropped:** `rx_tx` `sync_channel(512)` full (`p2p.rs:179`), `PeerJitterBuffer` `>= 16` frames (`voice_dsp.rs:2479`), or `rx_neural_budget` (>3 simultaneous speakers bypass neural RX denoising, falling back to clean un-denoised audio rather than dropping).
- **Duplicated:** **Prevented** at transport layer by 64-packet ChaCha20-Poly1305 replay windows (`passes_replay_precheck`, `crates/epilod-core/src/p2p.rs:2710`) and E2EE 64-packet windows (`VoiceE2eOriginAuth::verify_and_accept`, `crates/epilod-core/src/p2p.rs:2279`), and at `VoiceGate` release (`gate_release_never_duplicates_emitted_frames_on_immediate_reopen`, `voice_dsp.rs:4168`).

---

## 4. Exact P2P and TURN Architecture

### 4.1 Discovery, NAT Traversal & Signaling
- **STUN:** `query_stun_candidates_with_servers` (`p2p.rs:1444`) queries `stun.l.google.com:19302`, `stun.cloudflare.com:3478`, `stun1.l.google.com:19302`, `stun.stunprotocol.org:3478` concurrently (`600 ms` DNS timeout, `850 ms` total wait, stops at 2 replies; symmetric if ports differ).
- **Port Mapping:** `try_upnp_port_map` (`p2p.rs:1588`, SSDP `450 ms`, LAN IP-pinned HTTP `700 ms`, `7200 s` lease) or `try_pcp_or_natpmp_port_map` (`p2p.rs:1515`, port `5351` `.1`/`.254`, `260 ms` deadline, `3600 s` lease).
- **Signaling (`RoomDO` + `cloud_sync`):**
  - `voiceStatus` (`room.js:1112-1129`, rate limit `4 / 4s`) updates `inVoice`, `voiceMuted`, `voiceDeafened` on the server attachment and broadcasts `participants`.
  - `p2pSignal` (`room.js:1215-1253`, rate limit `90 / 60s`) relays signed `~EP2:V2:` beacons (up to 4 candidates: `Ipv6 > Lan > Wan > TurnRelay`) and `~EP2:VS:` voice-state payloads, caching them for `240 s` (`room.js:1735-1754`) for late joiners.
  - `requestTurnCredentials` (`room.js:1131-1213`, rate limit `12 / hr` per IP) checks `activeSockets >= 2`, checks `PresenceDO.__turn_quota_v1__.consumeTurnQuota` (`20,000` monthly grants kill-switch, `2000 ms` RPC timeout), and POSTs Cloudflare's `/credentials/generate-ice-servers` (`ttl: 3600`, `3000 ms` timeout).

### 4.2 Direct UDP & RFC 5766 TURN Implementation
- **True RFC 5766 TURN Client (`src-tauri/src/turn.rs`):** Not a custom relay — implements standard STUN/TURN framing, `MD5(username:realm:credential)` long-term keys, `HMAC-SHA1` `MESSAGE-INTEGRITY`, `Allocate` (401 challenge -> auth), `ChannelBind` (`0x4000..=0x7FFE`), **4-byte `ChannelData`** wrapping (padded to 4-byte boundary on TLS), `DataIndication` (`0x0017`) parsing, `Refresh`, and `438 Stale Nonce` recovery.
- **Zero-Terminated Security:** Cloudflare TURN only forwards opaque `ChannelData` payloads; **ChaCha20-Poly1305** hop encryption and **HMAC-SHA256** E2EE origin authentication remain strictly end-to-end between peers.
- **Parallel UDP + TLS Race (`allocate_turn_auto`, `turn.rs:525-565`):** Starts `allocate_turn_udp_dedicated` (dedicated `0.0.0.0:0` UDP socket + reader task, `650 ms` + `750 ms` timeouts) at `0 ms` and `allocate_turn_tls` (`turns:...:443`, `1200 ms` TCP + `1500 ms` TLS + `1000 ms` x2 STUN timeouts) at `350 ms`. Rejects plain `turn:...:3478?transport=tcp` (`parse_turn_url`, `turn.rs:314-345`).
- **Maintenance:** Every `240 s`, `p2p.rs:7162-7165` calls `alloc.refresh(600)` and `alloc.refresh_all_bindings()`. Every `40 min` (`TURN_REALLOC_AFTER`, `p2p.rs:1343`), re-allocates cleanly and retires the old allocation with `refresh(0)`.

---

## 5. Fallback and Recovery State Machine

```mermaid
stateDiagram-v2
    [*] --> Punching: "RemoteBeacon received (600ms grace)"
    Punching --> DirectVerified: "PunchPong / KeepAlive / Ack (bidirectional_verified=true)"
    Punching --> TurnRelayed: ">=600ms elapsed & TURN ChannelBound (or 1-hop PeerRelay)"
    Punching --> FallbackSyncplay: ">=5s elapsed without bidirectional direct"

    DirectVerified --> TurnRelayed: "1.8s no RX while in voice -> bidirectional_verified=false"
    DirectVerified --> FallbackSyncplay: ">=20s no RX -> active_addr=None, STUN refresh"

    TurnRelayed --> DirectVerified: "15s repunch succeeds (PunchPong) -> auto-upgrade off TURN"
    FallbackSyncplay --> TurnRelayed: "TURN alloc + ChannelBind ready"
    FallbackSyncplay --> DirectVerified: "15s repunch succeeds"

    state TurnAllocation {
        [*] --> Idle: "Alone or all voice peers Direct >=15s"
        Idle --> PreWarming: "Voice active + >=1 non-direct voice peer"
        PreWarming --> Active: "allocate_turn_auto (UDP@0ms vs TLS@350ms)"
        Active --> Active: "240s Refresh + refresh_all_bindings / 438 Nonce / 40m Realloc"
        Active --> Idle: "All voice peers Direct >=15s (refresh(0), keep turn_creds)"
        Active --> Idle: "tls_rx closed / interface change / Shutdown (refresh(0))"
    }
```

### Key State Machine Answers (Section 1.3)
- **What triggers fallback?** (1) At join: `!is_direct_peer(peer)` + `started_at.elapsed() >= 600 ms` (or `FallbackSyncplay`) with bound TURN channel (`p2p.rs:2187-2191`). (2) Mid-call: `!recent_voice_pkt` (no voice RX in `10 s`) AND `last_rx_at.elapsed() >= 1800 ms` clears `bidirectional_verified` (`p2p.rs:6772-6786`).
- **Can both transports remain active / play duplicate audio?** Routing (`rebuild_voice_routing`) selects **exactly one** `VoiceTxTarget` per peer (`Direct` OR `1-hop PeerRelay` OR `turnRelayed`). Replay windows (`VoiceRxCrypto` & `VoiceE2eOriginAuth`) reject any duplicate packet across path transitions.
- **Is the transition atomic & does encryption stay valid?** Yes: `tx_targets` is swapped via a `RwLock` write (`p2p.rs:2365-2375`). `VoiceTxCrypto` and `VoiceRxCrypto` are bound to `(peer_pubkey, session_id)`, **not** IP/port or transport mode — keys and sequence numbers survive Direct <-> TURN migrations intact.
- **What happens if TURN itself fails?** Falls back to `1-hop PeerRelay` (if another direct peer has relay capacity) or `"blocked"`. Re-tries TURN allocation after `20 s` (`15 s` if server returned disabled; cleared immediately if a new peer joins, `p2p.rs:4620-4624`).

---

## 6. Failure Scenario Matrix

| Category | Scenario | P2P Survives? | TURN Takes Over? | Recovery Time & User Experience |
|---|---|---|---|---|
| **Network** | UDP blocked entirely | No | **Yes** (`allocate_turn_tls` `:443` @ 350ms) | ~1.5–2.5 s at join (TLS handshake); 28 kbps voice |
| **Network** | UDP partially blocked / Symmetric NAT | Rarely (6 birthday probes) | **Yes** (UDP TURN @ 0ms) | ~600–720 ms at join |
| **Network** | Double NAT / CGNAT | Often (STUN/hairpin) or No | **Yes** (UDP TURN) | 0 ms if STUN works; ~600–720 ms via TURN |
| **Network** | Wi-Fi <-> Ethernet / Interface change / Sleep-Wake | Rebinds `sock_v4`/`v6` | **Yes** (`turn_alloc` recycled on `v4_changed`/`wake_jump`, `p2p.rs:6460, 6560`) | ~1–3 s gap during OS DHCP + re-alloc |
| **Network** | IPv6-only (no IPv4) | **Yes** (`DirectIpv6` if both have v6) | **Partial** (`allocate_turn_udp` requires IPv4; TLS `:443` works via DNS64/v6) | Direct v6 works; TURN pays 350ms + TLS delay |
| **Network** | **Asymmetric outage** (outbound UDP dies, inbound UDP alive) | **Partial Gap** | **Delayed/Incomplete** | `last_rx_at` stays fresh so sender doesn't demote (see **P1-2**) |
| **Network** | Burst / Sustained loss (2–20%) | Yes (Opus FEC + ABR 24–32k) | N/A unless total loss >=1.8s | Slight robotic/compressed audio; jitter buffer cushions 40–120 ms |
| **Network** | Bandwidth collapse / MTU fragmentation | Yes (Opus <=761B, ABR 24k) | Yes (28 kbps cap) | 24–28 kbps voice; no IP fragmentation |
| **TURN/Relay** | DNS / Credential / Quota (`20k`) / All-TURN outage | Yes if Direct or PeerRelay works | **No** (graceful `enabled: false`) | Direct & 1-hop PeerRelay continue; blocked peers stay silent |
| **TURN/Relay** | `438 Stale Nonce` / 10-min `ChannelBind` expiry | N/A | **Self-heals** (`apply_nonce_updates` + 240s `refresh_all_bindings`) | Transparent; 0 ms interruption |
| **TURN/Relay** | TURN TLS stream drop (`tls_rx` `None`) | N/A | **Self-heals** (`turn-stream-closed` clears `turn_alloc` -> re-allocates) | ~0.5–1.5 s interruption |
| **TURN/Relay** | **Mid-call UDP block after UDP TURN chosen** | No | **Stuck** until 40m realloc or interface change | **Gap (P2-1):** UDP socket doesn't close when firewall drops UDP |
| **TURN/Relay** | **`ChannelBind` packet lost on UDP** | N/A | **Delayed up to 240s** | **Gap (P1-3):** `bind_peer_channel` doesn't await `ChannelBind OK` |
| **Audio** | Mic unplugged / BT HFP dropped / Callback stall | N/A | N/A | 1.5 s watchdog (`voice.rs:572`) + WASAPI hotplug reopens automatically |
| **Audio** | Mic permission denied (`0x80070005`) / Busy (`0x8889000a`) | N/A | N/A | Fails capture; surfaces UI banner + Windows privacy link (`SettingsModal.tsx:1772`) |
| **Audio** | CPU saturation on DPDFNet / 8+ speakers | N/A | N/A | Auto-throttles DPDFNet (`>6.5ms`) and caps RX neural to 3 peers/tick |
| **Lifecycle** | Peer crash / force-close | N/A | N/A | `RoomDO` `90s` ghost timeout; P2P `60s` ghost eviction (`p2p.rs:6835`) |
| **Lifecycle** | Rapid reconnect / duplicate signaling / out-of-order events | Handled (`epoch`, `voice_gen`, `pending_voice_states`) | Preserved | UI protected by `shouldAcceptDiagnosticsRoster` |
| **Security** | Replay / forged tag / MitM / v1 downgrade | **Blocked** (64-pkt windows, Ed25519 pins, `was_contributory`, token buckets) | **Blocked** (E2EE intact through TURN) | Zero audio corruption or starvation |

---

## 7. Latency Budget & Bottleneck Analysis

### 7.1 End-to-End Voice Latency Budget
| Stage | Direct LAN / WAN | Cloudflare TURN (`turnRelayed`) | Source |
|---|---|---|---|
| Capture buffering (WASAPI shared / CPAL) | ~10–20 ms | ~10–20 ms | `voice.rs:2056-2200`, `2551` |
| TX 10 ms DSP + Opus 20 ms frame accum | 20 ms + ~2–7 ms DSP | 20 ms + ~2–7 ms DSP | `voice.rs:3652`, `voice_dsp.rs` |
| Network + Relay transit (one-way) | ~5–45 ms | ~20–90 ms (via edge POP) | `turn.rs`, `p2p.rs` |
| `PeerJitterBuffer` (`effective_target_frames`) | 20–40 ms (up to 120 ms) | 40 ms (up to 120 ms) | `voice_dsp.rs:2288-2410` |
| Opus Decode + Mix + Pacing cushion | 20 ms + 25–40 ms | 20 ms + 25–40 ms | `voice.rs:2723-2739`, `4147` |
| **Estimated Glass-to-Glass Latency** | **~100 – 170 ms** | **~135 – 235 ms** | |

### 7.2 Real-Time Audio Path Bottlenecks & Overhead
- **Audio Callbacks (CPAL/WASAPI):** Lock-free `HeapRb` + `AtomicU64` — **zero locks, zero allocations**.
- **`run_mix_rx_thread` (`voice.rs:3966-4632`):** Acquires `RwLock`/`Mutex` (`config`, `peer_overrides`, `transport`, `own_tx_env`, `far_end_ref_fifo`) and performs per-tick heap allocations (`peer_pcm`, `decoded_buf.clone()`, `refs`, and `Vec<f32>` inside `RxEchoSuppressor::process_20ms`, `voice_dsp.rs:2102`).
- **Actor Tick (`p2p.rs:3701`):** `120 ms` interval bounds worst-case routing reaction to `<=120 ms`.

### 7.3 Proactive Standby Trade-off
- **Current design:** Pre-warms `turn_alloc` in parallel at join (when `>=1` non-direct peer is in voice) -> tears down after `15 s` once all voice peers are verified Direct, keeping `turn_creds` (55 min validity) in RAM.
- **Cost/Benefit:** **0 extra media bandwidth** during Direct calls, **1 credential grant** per session, **0 ms** extra latency at join, and **~150–350 ms** re-open if Direct fails mid-call. Permanent dual-transmission is rightly avoided (would double upload bandwidth and consume Cloudflare TURN egress continuously).

---

## 8. Multi-Peer Scalability Assessment (2, 3, 4, 8, 16 Peers)

- **Topology:** Full-mesh (`N * (N - 1)` directed streams). `RoomDO` caps rooms at `MAX_ROOM_USERS = 16` (`room.js:3`); `P2pActor` caps peers at `MAX_P2P_PEERS = 32` (`p2p.rs:4640`).
- **Bandwidth & CPU Scaling (per client, assuming all `N-1` un-deafened):**
  - **2 peers:** 1 TX + 1 RX (~64 kbps up/down Direct; <=28 kbps on TURN).
  - **4 peers:** 3 TX + 3 RX (~192 kbps up/down @ 64k, or ~96 kbps @ 32k ABR).
  - **8 peers:** 7 TX + 7 RX (ABR drops to `24 kbps` -> ~168 kbps up/down; RX neural denoiser caps at **3 active speakers/tick** + `<9 ms` budget, `voice.rs:4332`, `4428`).
  - **16 peers (RoomDO max):** 15 TX + 15 RX (`24 kbps` * 15 = ~360 kbps up/down + `GlobalAeadBudget` `120,000 pkt/s` easily handles 15 * 50 = 750 pkt/s).
  - **Real Bottleneck at 10–16 Peers:** (1) **Client CPU** during simultaneous speech + **RX mixer per-tick allocations**, (2) **Shared-IP `turnCreds` rate limit (`12/hr`)** if >12 users sit behind one campus/office NAT, and (3) **Single-peer `512`-packet `tls_tx`/`rx_tx` channels** if all 15 peers use TURN simultaneously (`15 * 50 = 750 pkt/s` -> `<0.7 s` buffer).

---

## 9. Security & Encryption Invariants

- **Key Agreement:** Ephemeral X25519 with `was_contributory()` (`crates/epilod-core/src/p2p.rs:2624`) + optional room password PSK (`SHA256("epilod-p2p-psk-v1:...")`).
- **Ciphers & Replay:** `ChaCha20-Poly1305` with 12-byte AAD (`4B tag || 8B seq`), `seq >= 1`, `checked_add(1)` (`seq` overflow fails closed), 64-packet sliding replay window checked **before** AEAD (`passes_replay_precheck`, `p2p.rs:2710`) and mutated only after AEAD success.
- **1-Hop Relay E2EE:** `VoiceE2eOriginAuth` (`p2p.rs:2170`, `2247-2377`) attaches per-receiver 16-byte `HMAC-SHA256` tags bound to `wire_room`, usernames, pubkeys, session IDs, `voice_id`, `epoch` (rejects `0` and rollbacks), and 16-bit->64-bit `seq` with an independent 64-packet replay window.
- **Signaling Auth:** `~EP2:V2:` beacons and `~EP2:VS:` voice states are Ed25519-signed, bound to room + sender + `300 s` clock skew, persisted in `epilod_p2p_pins_v1.json`, and block unsigned v1 downgrades (`p2p.rs:4608-4625`).
- **TURN Isolation:** TURN credentials (`ttl: 3600`) are gated by `activeSockets >= 2`, IP rate limit, and `PresenceDO` monthly quota; TURN servers only see encrypted `Voice` / `VoiceE2e` wire frames.

---

## 10. Existing Test Coverage & Evidence Gaps

| Failure / Feature Area | Test Inventory | Evidence Classification |
|---|---|---|
| DSP (AEC3, DPDFNet, RNNoise, Gate, ABR, Jitter Buffer) | 39 unit/corpus tests in `crates/epilod-core/src/voice_dsp.rs` | **Verified** (synthetic PCM) |
| Audio Device / Watchdog / Hotplug / Resampler / Opus | 25 tests in `src-tauri/src/voice.rs` (incl. Windows audio smoke) | **Verified** (device tests skip if headless) |
| Crypto, Beacons v2, E2EE Origin Auth, Replay, PSK | 25 unit tests in `crates/epilod-core/src/p2p.rs` | **Verified** |
| P2P Loopback, DoS/Floods, Split-Brain, Rebind, TURN Routing | 47 tests in `src-tauri/src/p2p.rs` (incl. `turn_relayed_voice_routing_and_auto_upgrade`, `turn_10_peer_mesh_routing_and_beacon_candidate_preservation`) | **Verified** (loopback / mock `TurnAllocation`) |
| 2-Peer & Multi-Peer Impairment / 15m & 60m Soak | 4 tests (`two_peer_voice_reliability_scenarios_a_through_h`, `15min`, `60min` using `UdpImpairmentProxy`/`MeshImpairmentProxy`) | **Simulated only** (synthetic UDP proxy; long soak ignored/manual) |
| TURN RFC 5766 Protocol (UDP Allocate, 438 Nonce, Refresh, TLS framing) | 5 unit tests in `src-tauri/src/turn.rs` (local `127.0.0.1` mock server) | **Partially verified** (mocked UDP; `allocate_turn_tls` & `allocate_turn_auto` not run against live TLS server) |
| RoomDO `voiceStatus`, 10-peer concurrent, `PresenceDO` quota | 3 tests in `server/epilod-sync/test/room.test.js` (`ROOM-08`, `TURN-QUOTA-01`, `ROOM-09`) | **Verified** (Miniflare / Vitest worker pool) |
| Frontend Connectivity & Stale Diagnostics | 5 tests in `src/lib/voiceConnectivity.test.mjs` | **Verified** |
| **Live Cloudflare TURN (`turn.cloudflare.com`), Symmetric NAT, UDP-Blocked Firewall** | None | **Not tested** |

### Smallest Practical Automated Test Infrastructure (Single Machine)
1. **Local Rust TLS TURN Mock (`src-tauri/src/turn.rs`):** Add a `tokio_rustls` / self-signed `native_tls` loopback TCP server + `UdpImpairmentProxy` (dropping all direct peer UDP packets) to test `allocate_turn_auto` (UDP blocked -> TLS `:443` win) and end-to-end encrypted Opus packets flowing through `ChannelData` between two `P2pActor` instances on `127.0.0.1`.
2. **One-Time Live Canary:** Run a 2-device test (desktop + mobile hotspot) and confirm `turn-allocated` and `turnRelayed` in `voice_get_diagnostics`.

---

## 11. Prioritized Hardening Roadmap

### P1-1: Verify Live Cloudflare TURN End-to-End & Add Local TLS+Audio Relay Integration Test
1. **Scenario:** Real UDP-blocked / Symmetric-NAT peer relies on `allocate_turn_auto` (`turns:...:443` + `ChannelData`).
2. **Existing behavior:** Only `allocate_turn_udp` against a `127.0.0.1` mock is tested; `allocate_turn_tls` and `allocate_turn_auto` have no integration test.
3. **Root cause:** Missing local TLS TURN test harness and live canary verification.
4. **Recommended fix:** Add a local `allocate_turn_auto` + `ChannelData` audio roundtrip test in `turn.rs`/`p2p.rs` and run a 2-network live smoke test.
5. **Affected files:** `src-tauri/src/turn.rs` (`mod tests`), `src-tauri/src/p2p.rs` (`mod tests`).
6. **Regression tests:** `turn_auto_falls_back_to_tls_and_relays_voice_frames`.
7. **User improvement:** Guarantees TLS TURN works before release.
8. **Latency / CPU / BW / Cost:** 0 runtime impact (test-only).
9. **Regression risk:** None. **Single-device implementable:** Yes (local TLS mock).

### P1-2: Detect Outbound-Only (Asymmetric) Direct UDP Blackholes Mid-Call
1. **Scenario:** Peer A's outbound UDP to Peer B is blocked/dropped mid-call while B -> A UDP packets still arrive.
2. **Existing behavior:** `last_rx_at` (`p2p.rs:6778`) updates from B -> A packets, so A never clears `bidirectional_verified` and keeps sending voice to B's dead direct address.
3. **Root cause:** `demote_after` only tracks inbound `last_rx_at`, not unacknowledged `KeepAlive` pings (`pending_pings`).
4. **Recommended fix:** Track `last_pong_rx_at` (updated on `PunchPong` / `Ack` / `Pong` / `Voice` RX ack) or demote `bidirectional_verified = false` if >=3 consecutive `600 ms` `KeepAlive` pings (`1.8 s`) go unacknowledged during voice.
5. **Affected files:** `src-tauri/src/p2p.rs` (`PeerSession`, `handle_udp_packet`, tick loop `~6753-6787`).
6. **Regression tests:** `asymmetric_outbound_udp_blackhole_demotes_to_turn_within_2s`.
7. **User improvement:** Eliminates one-way audio blackholes in ~1.8 s.
8. **Latency / CPU / BW / Cost:** 0 ms latency impact; negligible CPU; TURN BW only when asymmetric failure occurs.
9. **Regression risk:** Low (keepalive already runs every 600 ms). **Single-device implementable:** Yes (`UdpImpairmentProxy`).

### P1-3: Confirm `ChannelBind` Success (`0x0109`) & Retry Lost UDP `ChannelBind` Requests
1. **Scenario:** `MSG_CHANNEL_BIND_REQ` sent over UDP is dropped by packet loss.
2. **Existing behavior:** `bind_peer_channel` (`turn.rs:225-251`) inserts `(peer_addr, ch)` optimistically without awaiting `0x0109`; `ChannelData` is silently dropped by TURN for up to `240 s` until `refresh_all_bindings()`.
3. **Root cause:** Fire-and-forget `ChannelBind` without tracking `confirmed_channels` or awaiting response.
4. **Recommended fix:** Track `confirmed_channels: HashSet<u16>` updated on `MSG_CHANNEL_BIND_OK` (`0x0109`) in `handle_udp_turn_datagram` / `drain_tls_turn_frame`, and retry unconfirmed `ChannelBind`s every `1.5 s` (max 3 retries) in the actor tick.
5. **Affected files:** `src-tauri/src/turn.rs` (`TurnAllocation`, `handle_udp_turn_datagram`, `drain_tls_turn_frame`), `src-tauri/src/p2p.rs` (`7135-7165`).
6. **Regression tests:** `turn_channel_bind_retries_when_first_udp_request_dropped`.
7. **User improvement:** Prevents 240-second silent failure if 1 UDP bind packet is lost.
8. **Latency / CPU / BW / Cost:** 0 ms happy-path; ~100 B retry only on bind packet loss.
9. **Regression risk:** Low. **Single-device implementable:** Yes.

### P2-1: Mid-Call TURN-UDP -> TURN-TLS Failover When Firewall Blocks UDP Mid-Session
1. **Scenario:** Call starts on UDP TURN, then firewall/carrier blocks UDP mid-call without changing local interface IP.
2. **Existing behavior:** `turn_alloc` stays in `TurnTransportMode::Udp` because the UDP socket remains open; audio stays dead until 40-min `TURN_REALLOC_AFTER`.
3. **Root cause:** No liveness check on `alloc.refresh(600)` responses (`Refresh OK` `0x0104`).
4. **Recommended fix:** Send a lightweight `Refresh(600)` probe if `last_turn_rx_at` (any TURN reply or inbound TURN packet) is stale for `5 s` while `turn_relayed_active == true`; if unacknowledged after `1.5 s`, drop `turn_alloc` and allocate via `allocate_turn_tls`.
5. **Affected files:** `src-tauri/src/turn.rs`, `src-tauri/src/p2p.rs`.
6. **Regression tests:** `turn_udp_mid_call_blackhole_fails_over_to_tls`.
7. **User improvement:** Recovers mid-call UDP firewall blocks in ~6.5 s instead of 40 min.
8. **Latency / CPU / BW / Cost:** Negligible (1 STUN Refresh only when stale).
9. **Regression risk:** Low. **Single-device implementable:** Yes.

### P2-2: Eliminate Per-Tick Heap Allocations on `run_mix_rx_thread`
1. **Scenario:** 8–16 simultaneous speakers on lower-end CPUs.
2. **Existing behavior:** `run_mix_rx_thread` (`voice.rs:3966-4632`) and `RxEchoSuppressor::process_20ms` (`voice_dsp.rs:2102`) allocate scratch `Vec`s every 20 ms tick.
3. **Root cause:** Temporary `Vec` creation inside the 20 ms loop instead of pre-allocated scratch buffers.
4. **Recommended fix:** Pre-allocate reusable scratch buffers in `run_mix_rx_thread` and `RxEchoSuppressor`.
5. **Affected files:** `src-tauri/src/voice.rs`, `crates/epilod-core/src/voice_dsp.rs`.
6. **Regression tests:** Existing `voice_dsp` & `voice` tests.
7. **User improvement:** Reduces jitter/glitches in 8–16 peer rooms.
8. **Latency / CPU / BW / Cost:** Lower GC/allocator jitter; 0 cost.
9. **Regression risk:** Low. **Single-device implementable:** Yes.

### P3-1: `rx_tx` / `turn` Channel Headroom & IPv6-Only UDP Discovery
1. **Scenario:** 16-peer full-mesh TURN burst or pure IPv6-only client without NAT64.
2. **Existing behavior:** `512`-slot channels hold `<0.7 s` at 15 * 50 pkt/s; `allocate_turn_udp_dedicated` binds `0.0.0.0:0` only (falls back to TLS on IPv6-only).
3. **Recommended fix:** Bump `rx_tx`/`tx_out`/`tx_in` to `1024` if 16-peer TURN rooms are common; allow `[::]:0` fallback in `allocate_turn_udp_dedicated` if `server_addr.is_ipv6()`.
4. **Affected files:** `src-tauri/src/turn.rs`, `src-tauri/src/p2p.rs`.
5. **Regression risk:** Very low. **Single-device implementable:** Yes.

---

## 12. Exact Files and Functions Involved
- **Audio & DSP:** `src-tauri/src/voice.rs` (`list_voice_devices`, `open_input_stream`, `open_output_stream`, `run_dsp_tx_thread`, `run_mix_rx_thread`, `StreamWatchdogState`, `ensure_hotplug_watcher`), `crates/epilod-core/src/voice_dsp.rs` (`WebRtcAec3Canceller`, `VoiceDenoiser`, `VoiceGate`, `WebRtcAgc2Leveler`, `VoiceCompressor`, `PeerJitterBuffer`, `AdaptiveBitrateController`, `RxEchoSuppressor`).
- **P2P & TURN:** `src-tauri/src/p2p.rs` (`VoiceTransportHandle`, `rebuild_voice_routing`, `try_handle_voice_udp`, `handle_udp_packet`, `send_punch_burst`, `P2pActor` loop), `src-tauri/src/turn.rs` (`TurnAllocation`, `allocate_turn_auto`, `allocate_turn_udp_dedicated`, `allocate_turn_tls`, `bind_peer_channel`, `refresh_all_bindings`, `apply_nonce_updates`, `drain_tls_turn_frame`), `crates/epilod-core/src/p2p.rs` (`P2pCryptoSession`, `VoiceTxCrypto`, `VoiceRxCrypto`, `VoiceE2eOriginAuth`, `encode_ep2_beacon_v2`, `encode_ep2_voice_state`).
- **Signaling & Worker:** `src-tauri/src/cloud_sync/mod.rs` (`run_cloud_sync_loop`, `run_single_cloud_session`, `emit_cloud_participants`), `src-tauri/src/syncplay/mod.rs` (`ParticipantDto`), `server/epilod-sync/src/room.js` (`RoomDO` `voiceStatus`, `requestTurnCredentials`, `p2pSignal`), `server/epilod-sync/src/presence.js` (`PresenceDO.consumeTurnQuota`).
- **Frontend:** `src/lib/voice.ts`, `src/lib/voiceConnectivity.ts`, `src/lib/voiceActions.ts`, `src/store/useVoiceStore.ts`, `src/components/WatchRoom.tsx`, `src/components/RoomPanel.tsx`, `src/components/TransportBar.tsx`, `src/components/PartyLoungeShared.tsx`, `src/components/ChatSidebar.tsx`, `src/components/SettingsModal.tsx`.

---

## 13. Explicit List of Unknowns (Cannot Be Proven From Source Inspection Alone)
1. **Live Cloudflare TURN behavior:** Actual latency, `438 Stale Nonce` rotation cadence, `ChannelBind` lifetime enforcement, and `turns:...:443` TLS handshake latency against `turn.cloudflare.com` under real ISP / mobile CGNAT conditions.
2. **Real OS/Hardware Audio Drivers:** Actual WASAPI `StreamCategory::Communications` hardware AEC behavior and Bluetooth HFP/A2DP profile switching timings across heterogeneous Windows audio drivers.
3. **Real 16-Peer Simultaneous Speech Load:** Exact CPU % and memory pressure of `VoiceDenoiser` + `WebRtcAec3Canceller` + full-mesh ChaCha20-Poly1305 on low-end laptops with 16 active participants.
4. **Live Monthly Quota Consumption Rate:** Real-world ratio of credential grants to GB relayed on Cloudflare TURN across typical Epilod Party user sessions.

---

## 14. Implementation Status Update (2026-12-11 — P1-2 & P1-3)

### Status Classification
- **P1-2 (Asymmetric Outbound Direct UDP Blackhole Detection):** **Fixed and tested** (local `UdpImpairmentProxy` + `P2pActor` + mock UDP TURN; **not live-tested** against Cloudflare TURN).
- **P1-3 (Reliable TURN `ChannelBind` Confirmation & Bounded Retries):** **Fixed and tested** (local mock UDP & TLS TURN; **not live-tested** against Cloudflare TURN).
- **P1-1 (Live Cloudflare TURN Canary):** **Still unresolved** (requires 2-device cross-network test).
- **P2-1 (Mid-call TURN-UDP -> TURN-TLS Failover):** **Still unresolved**.
- **P2-2 (`run_mix_rx_thread` Per-Tick Allocations):** **Still unresolved**.
- **P3-1 (`rx_tx` / IPv6-Only TURN Headroom):** **Still unresolved**.
- **Frontend / Worker / Infra / Release Artifacts:** **Not applicable / Unchanged** (zero modifications).

### Changes Implemented
1. **`src-tauri/src/p2p.rs` (P1-2 & Adversarial Remediation):**
   - Added `OutboundProbeHealth` (`last_outbound_ack_at`, `oldest_unacked_probe_at`, `consecutive_misses`, `probe_epoch_started_at`, `demoted_at`, `recovery_pong_streak`, sticky `requires_two_pong_recovery`, `last_cant_relay_clear_at`, `reliable_sent_times`) on `PeerSession`.
   - Reduced voice `keepalive_interval` to `350 ms` (`>= 320 ms` miss spacing) and moved demotion check to every `120 ms` tick (`consecutive_misses >= 3 && oldest_unacked_probe_at >= 1,050 ms && last_outbound_ack_at >= 1,400 ms`). Observed asymmetric demotion across phase offsets `[0, 120, 260] ms`: **min = 1,335 ms, max = 1,388 ms** (strict `<= 2,000 ms`).
   - Made `requires_two_pong_recovery` sticky across 20 s `demoted_at` expiration (`FallbackSyncplay`), preventing unmatched/stale `PunchPong` from bypassing 2-pong hysteresis.
   - `handle_udp_packet`: `KeepAlive` never sets `bidirectional_verified = true`; `Ack` only resets misses/advances recovery if `reliable_sent_times[msg_id] >= probe_epoch_started_at`.
   - Added `insert_unique_probe` to prevent same-millisecond `pending_pings` collisions across `KeepAlive`, `send_punch_burst`, and reverse `PunchPing`.
   - Separated `last_cant_relay_clear_at` (20 s) from 5 s `last_repunch_at`.
2. **`src-tauri/src/turn.rs` & `src-tauri/src/p2p.rs` (P1-3 & `438` Refresh Fix):**
   - Added `PendingChannelBind`, `ChannelBindReply`, `ChannelBindStatus`, `CHANNEL_BIND_RETRY_INTERVAL` (`1500 ms`), `CHANNEL_BIND_MAX_ATTEMPTS` (`3`), `needs_refresh_after_nonce` / `take_needs_refresh_after_nonce()`, and `verify_stun_message_integrity` (RFC 5389 §15.4 HMAC-SHA1).
   - `TurnAllocation::peer_channels` / `channel_peers` store **only confirmed** `0x0109` bindings; `poll_pending_binds()` handles `1.5 s` retries (max 3) and preserves `needs_refresh_after_nonce` so `Refresh(600)` is never lost when `438` is processed inside `poll_pending_binds()`.

### Regression Test Results (Observed Post-Remediation)
- `src-tauri` `turn::tests`: **15 / 15 passed** (`turn_channel_bind_is_not_ready_before_success_response`, `turn_channel_bind_confirms_only_matching_transaction`, `turn_channel_bind_retries_when_first_udp_request_dropped`, `turn_channel_bind_stops_after_bounded_retries`, `turn_channel_bind_handles_out_of_order_responses`, `turn_channel_bind_handles_duplicate_success_response`, `turn_channel_bind_handles_438_stale_nonce_without_false_confirmation`, `turn_tls_channel_bind_requires_success_confirmation` [mpsc-channel unit scope], `replaced_turn_allocation_does_not_reuse_old_confirmed_channels`, `unconfirmed_channel_never_routes_voice_channel_data`, plus 5 existing).
- `src-tauri` `p2p::tests` (excluding `soak`/`stress`): **59 / 59 passed** (includes `asymmetric_outbound_udp_blackhole_demotes_to_turn_within_2s` strict `<= 2,000 ms` across 3 offsets, production-path `stale_pong_does_not_reset_current_probe_failures`, `stale_ack_does_not_reset_probe_failures_or_restore_direct`, `same_millisecond_probes_do_not_collide`, `cant_relay_to_cleanup_is_reachable_while_direct_unverified`, `asymmetric_direct_failure_waits_for_confirmed_channel_bind_before_turn`, plus all existing tests).
- `epilod-core` `--lib`: **244 / 244 passed**.

### Known Remaining Limitations
- **Live Cloudflare TURN Canary (`P1-1`) — BLOCKED (`upstreamError`):** Preflight DNS (`turn.cloudflare.com` -> `141.101.90.1`), TCP `:443` reachability (`TcpTestSucceeded: True`), and Worker `/health` (`200`) succeeded, **however** calling `requestTurnCredentials` on `wss://epilod-sync.ahmednazief.workers.dev/ws` returned `{"type":"turnCredentials","enabled":false,"reason":"upstreamError"}` (`room.js:1185`), indicating Cloudflare's `rtc.live.cloudflare.com/v1/turn/keys/<TURN_KEY_ID>/credentials/generate-ice-servers` endpoint returned a non-2xx HTTP status (likely `TURN_KEY_ID` is a Realtime App ID rather than a TURN Key ID, or Realtime TURN billing/key activation is incomplete on the Cloudflare account). Live UDP and TLS TURN allocation could not run without valid credentials.
- **No Live TLS Socket in `turn_tls_channel_bind_requires_success_confirmation`:** Tests `drain_tls_turn_frame` + `process_bind_replies` over `mpsc` channels rather than a TLS `TcpStream`.
- **No `ChannelBind` Error-Code Differentiation Beyond `438`:** Non-`438` errors still wait up to `CHANNEL_BIND_MAX_ATTEMPTS` (`3`) before moving to `failed_binds`.

---

## 15. Live Cloudflare TURN Canary Verification (2026-12-11)

| Test | Actual Service / Path | Result | Latency | Evidence |
|---|---|---|---|---|
| **Preflight DNS & TCP `:443`** | `turn.cloudflare.com:443` (`141.101.90.1`) & `epilod-sync.ahmednazief.workers.dev/health` | **PASS** | — | `Resolve-DnsName` -> `141.101.90.1`; `Test-NetConnection :443` -> `TcpTestSucceeded: True`; Worker `/health` -> `200` |
| **Preflight Credential Fetch** | `wss://epilod-sync.ahmednazief.workers.dev/ws` -> `RoomDO` `requestTurnCredentials` | **FAIL (`upstreamError`)** | — | `RoomDO` returned `enabled: false, reason: "upstreamError"` (`room.js:1185`) when calling `rtc.live.cloudflare.com` |
| **Live Cloudflare UDP TURN Canary** | `turn:turn.cloudflare.com:3478?transport=udp` (`allocate_turn_udp_dedicated`) | **BLOCKED** | N/A | Blocked at credential preflight (`upstreamError`); no valid ephemeral TURN credentials returned |
| **Live Cloudflare TLS TURN Canary** | `turns:turn.cloudflare.com:443?transport=tcp` (`allocate_turn_tls`) | **BLOCKED** | N/A | Blocked at credential preflight (`upstreamError`); no valid ephemeral TURN credentials returned |
| **Live E2E 2-Allocation Relay** | Live UDP <-> Cloudflare TURN <-> Live TLS | **BLOCKED** | N/A | Blocked at credential preflight (`upstreamError`) |
| **Local Mock UDP & ChannelBind** | `127.0.0.1` mock TURN (`turn::tests`) | **PASS (Mock)** | 4.62 s (15 tests) | Verified locally (`turn.rs:1742-2120`) |
| **Local Proxied P2P + Mock TURN** | `UdpImpairmentProxy` + `P2pActor` (`p2p::tests`) | **PASS (Mock)** | 1,335–1,388 ms demotion | Verified locally (`p2p.rs:18097-18444`) |
| **Cross-NAT / Real Multi-Network** | Two independent physical networks | **Unverified** | N/A | Not testable on single machine; blocked on live TURN credentials |

### Updated Verdicts
- **P1-2 (Asymmetric Outbound UDP Failure Detection):** **PASS** (verified via local `UdpImpairmentProxy` + production `P2pActor`/`handle_udp_packet`, strict `<= 2,000 ms` demotion).
- **P1-3 (TURN `ChannelBind` Confirmation & Retries):** **PASS (Local/Mock Only) — Live Service Unverified** (15/15 `turn::tests` pass locally; live Cloudflare TURN `0x0109` behavior remains unverified).
- **P1-1 (Live Cloudflare TURN Canary): `BLOCKED`** — Production Worker `epilod-sync.ahmednazief.workers.dev` returned `enabled: false, reason: "upstreamError"` from Cloudflare's `rtc.live.cloudflare.com` credential API. Likely cause: the `App ID` configured in `TURN_KEY_ID` (`room.js:1173`) is a Cloudflare Realtime **App ID** rather than a **TURN Key ID**, or Cloudflare Realtime TURN has not been activated/billed on the account. Per safety constraints, no secrets or Cloudflare configuration were modified.

---

## 16. Root-Cause Investigation of Production TURN Credential Failure (2026-12-11)

### 1. Exact Failing API Stage
- **Handler:** `RoomDO.requestTurnCredentials` in [room.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/room.js#L1131-L1213).
- **Pre-checks passed in production:** `TURN_KEY_ID` and `TURN_API_TOKEN` are present (`wrangler secret list` confirms both as `secret_text`), `activeSockets >= 2`, `turnCreds` rate limit passed, and `PresenceDO.__turn_quota_v1__.consumeTurnQuota` succeeded.
- **Failing line:** `room.js:1172-1187` — `POST https://rtc.live.cloudflare.com/v1/turn/keys/<TURN_KEY_ID>/credentials/generate-ice-servers` with `Authorization: Bearer <TURN_API_TOKEN>`, `Content-Type: application/json`, and `{"ttl":3600}` returned `!resp.ok`, causing `room.js:1185` to emit `{"type":"turnCredentials","enabled":false,"reason":"upstreamError"}`.

### 2. Confirmed Facts vs. Hypotheses
- **Confirmed Facts:**
  1. `server/epilod-sync/wrangler.jsonc` defines `ROOMS` (`RoomDO`), `PRESENCE` (`PresenceDO`), `SQUAD` (`SquadDO`), `RL`, and `RL_WS`, with no conflicting plaintext `TURN_*` vars.
  2. `wrangler secret list` confirms `TURN_KEY_ID` and `TURN_API_TOKEN` are deployed as `secret_text` on `epilod-sync`.
  3. Cloudflare's official Realtime TURN API documentation specifies the exact same URL (`https://rtc.live.cloudflare.com/v1/turn/keys/$TURN_KEY_ID/credentials/generate-ice-servers`), `POST` method, `Bearer` authorization header, and `{"ttl": ...}` JSON body used by `room.js:1172-1182`.
  4. When the secrets were supplied by the user during setup, the identifier was explicitly labeled **"App ID"** (which is Cloudflare Realtime **SFU** terminology for `/v1/apps/<APP_ID>/...`), not **TURN Key ID** (from **Realtime -> TURN Server -> Create TURN Key**).
  5. **Secondary Code Defect Discovered (`room.js:1189`):** Even after the upstream HTTP error is resolved, Cloudflare's documented `201 Created` response returns `iceServers` as a **2-element array** where `[0]` contains STUN URLs (no `username`/`credential`) and `[1]` contains TURN URLs + `username` + `credential`. `room.js:1189` reads `data.iceServers[0]`, which will fail with `reason: "malformed"` until updated to select the entry containing `username` and `credential`.
- **Unobserved / Hypotheses:**
  - **Upstream HTTP status & error body:** Because `room.js:1184-1186` discards `resp.status` and the response body on `!resp.ok`, the exact HTTP status (`401 Unauthorized`, `403 Forbidden`, or `404 Not Found`) cannot be observed in read-only mode without modifying Worker logging or checking Cloudflare Dashboard.
  - **Key type vs. account activation:** Whether `rtc.live.cloudflare.com` rejected the request due to `TURN_KEY_ID` containing a Realtime SFU App ID (404/401) or due to missing Realtime TURN billing/activation on the Cloudflare account (403) cannot be proven from local metadata alone.

### 3. External Configuration Correction & User Action Required
- **User Action in Cloudflare Dashboard Required:**
  1. Open **Cloudflare Dashboard -> Realtime -> TURN Server** (verify Realtime TURN is enabled/active on the account).
  2. Create or inspect a **TURN Key** (not a Realtime SFU App) and verify its **TURN Key ID** and **API Token**.
  3. Update `TURN_KEY_ID` and `TURN_API_TOKEN` on `epilod-sync` if they came from a Realtime SFU App instead of a TURN Key.
- **Secondary Worker Fix Required (separate from dashboard action):** Update `room.js:1189` to pick the `iceServers` element with `username && credential` (rather than assuming `iceServers[0]`), and optionally log `resp.status` (without headers/tokens) on `!resp.ok`.

### 4. Worker Remediation Applied (2026-12-11 — Local Code Updated, Not Deployed)
- **Fixed `iceServers` Parsing (`parseTurnIceServersResponse` in `server/epilod-sync/src/room.js`):** Replaced positional `data.iceServers[0]` indexing with order-independent selection of the first entry having non-empty `username`, `credential`, and at least one `turn:`/`turns:` URL (ignoring STUN-only entries).
- **Added Safe Upstream Diagnostics (`classifyTurnUpstreamFailure` in `server/epilod-sync/src/room.js`):** Logs `{ room, status, category, errorCode }` (`401 -> auth_failed`, `403 -> forbidden_or_inactive`, `404 -> invalid_key_id`, `429 -> rate_limited`, `4xx -> client_error`, `5xx -> server_error`, else `unknown_status`) with alphanumeric sanitization on `errorCode` (`<= 32` chars) and zero raw body, header, token, or credential exposure. Client continues receiving safe generic `reason: "upstreamError"`.
- **Worker Test Suite (`npm --prefix server/epilod-sync test`):** **62 / 62 passed** across 3 test files (including `TURN-PARSE-01` covering all 8 `iceServers` cases and `TURN-DIAG-01` covering status classification & sanitization).
- **Live Status:** **Not deployed** per constraints. Live Cloudflare TURN remains **BLOCKED** until the correct `TURN_KEY_ID` and valid `TURN_API_TOKEN`/account activation are supplied in Cloudflare Dashboard and the Worker is deployed.

### Root-Cause Verdict: **PROBABLE**
`room.js:1172-1182` matches Cloudflare's official TURN API specification, and `TURN_KEY_ID`/`TURN_API_TOKEN` exist on the Worker, so the `upstreamError` is **most probably** caused by an invalid/mismatched key type (a Realtime SFU `App ID` provided instead of a `TURN Key ID`) or unactivated Realtime TURN billing/permissions on the Cloudflare account — **not** by a malformed Worker request URL or payload. Exact HTTP status (`401`/`403`/`404`) remains unconfirmed because `room.js:1184` does not log `resp.status`.

