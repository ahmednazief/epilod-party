# Voice & TURN End-to-End Integration & Resilience Verification Report

**Date:** 2026-12-11  
**Scope:** Read-only end-to-end integration audit and baseline test verification of Epilod Party's voice transport (`src-tauri/src/voice.rs`, `src-tauri/src/p2p.rs`, `src-tauri/src/turn.rs`, `src-tauri/src/cloud_sync/mod.rs`, `src-tauri/src/presence.rs`, `src-tauri/src/lib.rs`, `src/`, and `server/epilod-sync/src/room.js`).  
**Constraint Status:** Strict read-only audit. No source files, tests, Worker code, credentials, quotas, or release artifacts were modified.

---

## 1. Confirmed Live Baseline (Established Prior to This Audit)

- `RoomDO` (`requestTurnCredentials`) generated valid ephemeral Cloudflare TURN credentials (`ttlSecs: 3600`, 6 URLs including `turn:3478?transport=udp` and `turns:443?transport=tcp`).
- Live Cloudflare TURN UDP allocation (`:3478`): **PASS** (`155 ms`, `relayed_port=46724`; one earlier attempt timed out before succeeding on retry).
- Live Cloudflare TURN TLS allocation (`:443` with certificate validation): **PASS** (`253 ms`, `relayed_port=40874`).
- Authenticated `ChannelBind` (`0x0109`): **PASS** (`46 ms` UDP, `57 ms` TLS, channel `0x4000`).
- Bidirectional `ChannelData` relay exchange (UDP <-> TLS): **PASS** (`56 ms` UDP->TLS, `47 ms` TLS->UDP, 24 bytes each).
- Clean allocation teardown (`Refresh(0)`): **PASS**.
- Worker deployment (`epilod-sync`, Version `3a6fc392-c05e-4239-babc-06f84fc1649e`, `GET /health` HTTP `200`): **PASS**.

---

## 2. Phase 1 — Read-Only Production Integration Trace

### 2.1 Actual Application Bridging Path

The frontend (`src/`) and `src-tauri/src/presence.rs` do **not** handle `requestTurnCredentials`, `turnCredentials`, or `p2pSignal` directly. Instead, the Rust room WebSocket client in `src-tauri/src/cloud_sync/mod.rs` bridges `p2p.rs` <-> `server/epilod-sync/src/room.js`:

1. **Channel Wiring**: `run_cloud_room` (`src-tauri/src/cloud_sync/mod.rs:748-784`) creates `(p2p_voice_status_tx, p2p_voice_status_rx)` and `(p2p_turn_req_tx, p2p_turn_req_rx)`, attaches them via `p2p.voice.set_cloud_channels(...)` (`src-tauri/src/p2p.rs:321-334`), and attaches `VoiceController` via `vc.attach_p2p(Arc::clone(&p2p.voice))` (`src-tauri/src/voice.rs:1059-1092`).
2. **Credential Request**: `p2p.rs` calls `voice_handle.request_turn_credentials()` (`src-tauri/src/p2p.rs:336-342`) -> `cloud_sync/mod.rs:1745-1751` sends `CloudClientMsg::RequestTurnCredentials` (`crates/epilod-core/src/cloud_sync.rs:877-878`).
3. **Worker Quota & Cloudflare API**: `server/epilod-sync/src/room.js:1186-1272` validates `TURN_KEY_ID` / `TURN_API_TOKEN`, `>= 2` active room sockets, `RATE_LIMITS.turnCreds` (`12/hr`), monthly quota via `PresenceDO.consumeTurnQuota` (`20,000` default cap, `server/epilod-sync/src/presence.js:3275-3295`), fetches `generate-ice-servers`, parses via `parseTurnIceServersResponse` (`room.js:135-164`), and replies with `turnCredentials`.
4. **Credential Delivery**: `cloud_sync/mod.rs:2638-2653` forwards `CloudServerMsg::TurnCredentials` via `P2pControlCmd::TurnCredentialsReady` (`src-tauri/src/p2p.rs:5109-5145`).

### 2.2 End-to-End Voice Lifecycle

1. **Microphone Capture (`src-tauri/src/voice.rs:2204-2372, 2889-3260`)**: `run_dsp_tx_thread` opens WASAPI Communications mode (or `cpal` fallback) + WASAPI render loopback for far-end AEC reference, resampling into `mono_48k_fifo`.
2. **DSP & Opus Encoding (`src-tauri/src/voice.rs:3280-3426, 3708-3769`)**: 10 ms frames (`480` samples) pass through `BiquadHighPass` (80 Hz) -> `SpeakerEchoDetector` -> `WebRtcAec3Canceller` -> `VoiceDenoiser` (Aura ONNX / Classic) -> `WebRtcAgc2Leveler` -> `VoiceGate` + `VoiceCompressor`, then 20 ms frames (`960` samples) are encoded by a single `OpusEncoder` (`48 kHz`, Mono, `Voip`). When `tr.turn_relayed_active` is `true`, `AdaptiveBitrateController` caps bitrate to `<= 28_000` bps (`voice.rs:3708-3721`).
3. **Direct P2P Establishment (`src-tauri/src/p2p.rs`)**: Peers exchange beacons via `room.js`, perform `PunchPing` / `PunchPong` hole-punching, establish X25519 directional `VoiceTxCrypto` / `VoiceRxCrypto`, and mark `bidirectional_verified = true`.
4. **TURN Credential Acquisition (`p2p.rs:7251-7289`)**: On the 120 ms actor tick, if `voice_active && !test_loopback && any_peer_in_voice && !all_voice_peers_direct`, `p2p.rs` requests credentials (8 s throttle) or uses cached fresh credentials (`TurnCredentials::is_fresh()`, `turn.rs:57-59`).
5. **TURN UDP/TLS Allocation (`turn.rs:818-858`)**: `allocate_turn_auto` races `allocate_turn_udp_dedicated` (immediate) against `allocate_turn_tls` (+350 ms delay); first `Ok` wins.
6. **Peer `ChannelBind` (`p2p.rs:6547, 7300-7309`, `turn.rs:280-435`)**: `request_bind_peer_channel` sends `ChannelBind` (`0x0009`) and stores `PendingChannelBind`. `poll_pending_binds` retries every `1.5 s` up to `CHANNEL_BIND_MAX_ATTEMPTS = 3`. `handle_bind_reply` promotes the channel to `peer_channels` / `channel_peers` **only** upon authenticated `0x0109` matching `tx_id`.
7. **Audio Packet Routing (`p2p.rs:446-560, 2120-2326`)**: `VoiceTransportHandle::send_voice_frame` AEAD-seals `P2pWireFrame::Voice` once and sends to `tx_targets` (Direct UDP, 1-hop PeerRelay, or `ChannelData` over TURN UDP/TLS). Incoming TURN packets arrive via `tls_rx` (`p2p.rs:3944-4097`), unwrap `ChannelData`, and enter `try_handle_voice_udp` (`p2p.rs:2485`).
8. **Direct-to-TURN Failover (`p2p.rs:6849-6952`)**: `KeepAlive` probes (`350 ms`) track `outbound_health` independently of inbound traffic. `3` consecutive misses + `oldest_unacked_probe_at >= 1050 ms` + `last_outbound_ack_at >= 1400 ms` (or inbound silence `>= 1800 ms`) sets `bidirectional_verified = false`, immediately triggering `rebuild_voice_routing` to switch to confirmed TURN without touching mic capture, DSP, or Opus.
9. **TURN-to-Direct Recovery (`p2p.rs:6901-6984, 8223-8325`)**: Periodic repunching continues (5 s while unverified Direct, 15 s in `FallbackSyncplay`). Recovery requires `requires_two_pong_recovery` to clear via `2` valid post-epoch (`sent_at >= probe_epoch_started_at`) responses. Once Direct is restored for `15 s`, `turn_alloc` tears down (`p2p.rs:7329-7334`).
10. **Peer Departure & Cleanup (`p2p.rs:4400-4426, 4882`)**: Absent peers have a 22 s grace period before session retirement (`retired_sessions`) and key/routing cleanup.

**UI Continuity:** `voice://status` (`src/components/WatchRoom.tsx:3851-3915`) tracks local audio device health only, and `voice://roster` (`WatchRoom.tsx:3717-3811`) only toasts if `transport === "blocked"` persists > 4 s. Direct <-> TURN transitions produce **zero** toast flickering. *(Minor UI note: `voiceTransportLabel` in `PartyLoungeShared.tsx:42-59` and `RoomPanel.tsx:113-129` lacks a `turnRelayed` case and displays `"Direct P2P"`.)*

---

## 3. Phase 2 & 3 — Controlled Scenario & Multi-Peer Matrix

Verified test suite runs during this audit:
- `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --nocapture`: **210 passed, 0 failed, 3 ignored** (`38.39s`).
- `cargo test -p epilod-core --quiet`: **244 passed, 0 failed** (lib) + **1 passed, 0 failed** (integration).

| Scenario | Status | Verified Coverage & Measured Evidence | Gaps / Unverified Aspects |
| :--- | :--- | :--- | :--- |
| **A. Normal Direct P2P** | **PASS** | `two_peer_voice_reliability_scenarios_a_through_h` (`15578`: `>=140/150` frames both ways); `healthy_bidirectional_direct_path_does_not_demote`. | Minor: `TurnCredentialsReady` (`p2p.rs:5130-5144`) spawns `allocate_turn_auto` without checking `any_peer_needs_turn`, causing a 15 s pre-warm if creds arrive after Direct succeeds. |
| **B. Direct Blocked Before Connection** | **PASS (Mock)** | `turn_relayed_voice_routing_and_auto_upgrade`, `asymmetric_direct_failure_waits_for_confirmed_channel_bind_before_turn`, plus live TURN canary. | No full-actor test with `TurnRelay`-only beacons + `allocate_turn_auto` blocking Direct from `t=0` end-to-end. |
| **C. Asymmetric UDP Failure** | **PASS** | `asymmetric_outbound_udp_blackhole_demotes_to_turn_within_2s` (`min=1355ms`, `max=1402ms` across 3 phase offsets), `inbound_packets_do_not_mask_outbound_probe_failures`, `delayed_pong_does_not_trigger_false_demotion`, `stale_pong_does_not_reset_current_probe_failures`, `stale_ack_does_not_reset_probe_failures_or_restore_direct`. | — |
| **D. Direct Failure During Active Voice** | **PASS** | `asymmetric_outbound_udp_blackhole_demotes_to_turn_within_2s`, `two_peer_voice_reliability_scenarios_a_through_h` (1/5/10% loss + 3s blackout recovery). | No real-audio-hardware interruption measurement during live Direct -> TURN transition. |
| **E. TURN UDP Failure -> TLS (:443)** | **PARTIAL** | Live Cloudflare TLS `:443` canary passed (`253 ms`); `drain_tls_turn_frame_handles_fragmented_stun_and_channel_data` and `turn_tls_channel_bind_requires_success_confirmation` passed. | **GAP**: `allocate_turn_auto` and `allocate_turn_tls` have no automated test; **mid-session** silent TURN UDP blackhole does not trigger TLS fallback until 40-min `TURN_REALLOC_AFTER` (`turn.rs:725-747`). |
| **F. Both Direct & TURN Unavailable** | **PARTIAL** | `rebuild_voice_routing` sets `"blocked"`; cooldowns (8 s req, 15 s disabled, 20 s alloc fail, 3x ChannelBind) verified in code. | **Defect**: `allocate_turn_tls` reader task (`turn.rs:953-977`) does not `select!` on `tx_in.closed()`. |
| **G. TURN-to-Direct Recovery** | **PASS** | `direct_path_recovers_after_asymmetric_blackhole_is_removed` (Direct -> TURN -> Direct). | **Minor**: `handle_udp_packet` (`p2p.rs:4059-4066, 8190-8300`) sets `DirectWan` if a control frame ever arrives via `turn_evt` (`tls_rx`). |
| **H. Peer Lifecycle & Leave Cleanup** | **PARTIAL** | `asymmetric_failure_does_not_reset_voice_crypto_or_sequence_state`, `replaced_turn_allocation_does_not_reuse_old_confirmed_channels`, `voice_rx_receiver_survives_monitor_stop_and_rejoin`. | **Defect (P1)**: `P2pSessionHandle::drop` + `biased;` `shutdown_fut` in `run_p2p_actor` (`p2p.rs:3779-3783`) skips `P2pControlCmd::Shutdown` (`p2p.rs:4257-4265`), leaking server TURN allocation (`refresh(0)` not called). |
| **Multi-Peer (2, 3, 4 Peers)** | **PARTIAL** | `loopback_4peer_impairment_and_fast_path_latency_under_chunk_load` (4-peer Direct under 100 KB chunk load) and `turn_10_peer_mesh_routing_and_beacon_candidate_preservation` (9 remote peers mixed Direct/TURN). | No full-actor 3-peer or 4-peer proxy test exercising mixed Direct + TURN or simultaneous multi-peer TURN failover against `turn.rs`. |

---

## 4. Phase 4 & 5 — Security, Concurrency & Latency Summary

- **Crypto & Sequence Continuity (`crates/epilod-core/src/p2p.rs:2152-2418`)**: X25519 directional `ChaCha20Poly1305` keys, 64-packet sliding replay window, and monotonic `tx_seq` are preserved across Direct <-> TURN transitions (`asymmetric_failure_does_not_reset_voice_crypto_or_sequence_state`).
- **Unconfirmed `ChannelBind` Guard**: Both `rebuild_voice_routing` (`p2p.rs:2243`) and `turn_evt` RX (`p2p.rs:4026`) strictly require confirmed `peer_channels` / `channel_peers` entries (`turn_channel_bind_is_not_ready_before_success_response`, `unconfirmed_channel_never_routes_voice_channel_data`).
- **Quota & Secret Hygiene**: No TURN credentials are logged anywhere in Rust, JS, or Worker logs. Rate limits (`12/hr`) and monthly quota (`20,000`) prevent runaway exhaustion.
- **Measured Latencies**:
  - Live Cloudflare TURN UDP `:3478` Allocate + Bind + Relay: `155 ms` + `46 ms` + `56 ms`.
  - Live Cloudflare TURN TLS `:443` Allocate + Bind + Relay: `253 ms` + `57 ms` + `47 ms`.
  - Asymmetric Direct -> TURN demotion (proxied actor): `1,355–1,402 ms` (target `<= 2,000 ms`).
  - Mic/DSP/Opus restart interruption on failover: `0 ms` (never restarted).

---

## 5. Phase 6 — Concrete Findings & Remediation Gate

### Finding 1 (P1): `P2pSessionHandle::drop` skips `TurnAllocation::refresh(0)` on room leave
- **File / Line:** `src-tauri/src/p2p.rs:1165-1171`, `src-tauri/src/p2p.rs:3779-3783`, `src-tauri/src/p2p.rs:7494-7522`.
- **Reproducible Scenario:** User leaves a room while a TURN allocation is active; `P2pSessionHandle` is dropped.
- **Root Cause:** `P2pSessionHandle::drop` sets `shutdown_flag = true` and notifies `shutdown_notify` at the same time as sending `P2pControlCmd::Shutdown`. `run_p2p_actor`'s `tokio::select!` uses `biased;` with `shutdown_fut` first, exiting the loop immediately before `P2pControlCmd::Shutdown` (`p2p.rs:4257-4265`) runs `alloc.refresh(0)`. Post-loop cleanup (`p2p.rs:7494-7522`) does not release `turn_alloc`.
- **Evidence:** Direct inspection of `p2p.rs:1165-1171, 3779-3783, 4257-4265, 7494-7522`.
- **Existing Coverage:** None for `refresh(0)` on `P2pSessionHandle::drop`.
- **Proposed Minimal Fix:** Call `if let Some(mut alloc) = turn_alloc.take() { let _ = tokio::time::timeout(Duration::from_millis(120), alloc.refresh(0)).await; }` in the post-loop cleanup block (`p2p.rs:7494-7522`).

### Finding 2 (P2): `allocate_turn_tls` reader task does not exit when `TurnAllocation` is dropped
- **File / Line:** `src-tauri/src/turn.rs:953-977` (contrast with `allocate_turn_udp_dedicated` at `turn.rs:728-747`).
- **Reproducible Scenario:** A TLS TURN allocation is dropped or replaced without `refresh(0)` or immediate TCP FIN from Cloudflare.
- **Root Cause:** The spawned TLS reader task awaits `rd.read(&mut tmp)` without `tokio::select!` on `tx_in.closed()`.
- **Evidence:** Direct inspection of `turn.rs:953-977`.
- **Existing Coverage:** None.
- **Proposed Minimal Fix:** Wrap `rd.read(&mut tmp)` in `tokio::select! { _ = tx_in.closed() => break, r = rd.read(&mut tmp) => ... }`.

### Finding 3 (P2): Mid-session silent TURN UDP blackhole does not fall back to TURN TLS (:443)
- **File / Line:** `src-tauri/src/turn.rs:725-747`, `src-tauri/src/p2p.rs:538-550, 7323-7325`.
- **Reproducible Scenario:** Initial TURN UDP `:3478` allocation succeeds, then UDP traffic to Cloudflare TURN is silently blocked mid-call while TCP `:443` remains reachable.
- **Root Cause:** `allocate_turn_udp_dedicated` only detects socket `recv_from` errors (and sleeps 20 ms without closing), and `p2p.rs` does not monitor TURN keepalive/refresh failures (`alloc.refresh(600)` is every 240 s and its `Result` is ignored with `let _ = ...` at `p2p.rs:7324`).
- **Evidence:** Direct inspection of `turn.rs:725-747` and `p2p.rs:7323-7325`.
- **Existing Coverage:** None.
- **Proposed Minimal Fix:** Track `refresh(600)` / `refresh_all_bindings()` failure or add a bounded TURN refresh/liveness probe that tears down a dead UDP `TurnAllocation` so `allocate_turn_auto` can race to TLS `:443`.

### Finding 4 (P3): Unnecessary TURN pre-warm when `TurnCredentialsReady` arrives after Direct succeeds
- **File / Line:** `src-tauri/src/p2p.rs:5130-5144`.
- **Reproducible Scenario:** Peer joins voice, requests TURN credentials, Direct P2P succeeds in < 200 ms, and `TurnCredentialsReady` arrives shortly after.
- **Root Cause:** `TurnCredentialsReady` spawns `allocate_turn_auto` whenever `voice_handle.in_voice` is `true`, without checking `any_peer_needs_turn`, creating an allocation that sits idle for 15 s before teardown.
- **Evidence:** Direct inspection of `p2p.rs:5130-5144`.
- **Proposed Minimal Fix:** Cache `turn_creds` unconditionally, but only spawn `allocate_turn_auto` inside `TurnCredentialsReady` if at least one `voice_in_call` peer is not yet `is_direct_peer && bidirectional_verified`.

### Finding 5 (P3): `handle_udp_packet` could misclassify a control frame arriving via TURN as `DirectWan`
- **File / Line:** `src-tauri/src/p2p.rs:4059-4066, 8190-8300`.
- **Reproducible Scenario:** A control frame (`KeepAlive`, `PunchPing`, etc.) arrives over `turn_evt` (`tls_rx`) and is passed to `handle_udp_packet`.
- **Root Cause:** `handle_udp_packet` unconditionally updates `peer.active_addr` / `peer.state = DirectWan` without distinguishing whether `src` arrived via direct UDP or `turn_evt`.
- **Evidence:** Direct inspection of `p2p.rs:4059-4066, 8190-8300`.
- **Proposed Minimal Fix:** Pass a `via_turn: bool` flag (or handle TURN-arriving control frames separately) so TURN-relayed control frames never promote `peer.state` to `DirectWan`.

---

## 6. Final Verdicts

| Area | Verdict | Rationale |
| :--- | :--- | :--- |
| **1. TURN service integration** | **PASS** | `turn.rs` is wired end-to-end into `p2p.rs`, `cloud_sync/mod.rs`, `voice.rs`, and `room.js`; live Cloudflare TURN canary passed. |
| **2. Direct-to-TURN failover** | **PASS** | Asymmetric and bidirectional Direct failures demote to confirmed TURN within `1,355–1,402 ms` without restarting mic/DSP/Opus or flickering UI. |
| **3. TURN UDP-to-TLS fallback** | **PARTIAL** | Initial allocation race (`allocate_turn_auto`) and live TLS `:443` work, but mid-session silent TURN UDP blackholes do not fall back to TLS before 40 min, and `allocate_turn_auto`/`allocate_turn_tls` lack automated tests. |
| **4. TURN-to-Direct recovery** | **PASS** | 2-pong epoch-gated hysteresis and automatic upgrade + 15 s idle teardown are verified (`direct_path_recovers_after_asymmetric_blackhole_is_removed`). |
| **5. Multi-peer reliability** | **PARTIAL** | Shared allocation + per-peer state/routing verified in 10-peer unit test and 4-peer Direct loopback test, but no 3–4 peer proxy test exercises mixed Direct + TURN or simultaneous TURN failover. |
| **6. Security and cleanup** | **PARTIAL** | E2EE keys, replay window, sequence continuity, unconfirmed-ChannelBind guard, and zero credential logging pass; however, P1 `refresh(0)` skip on `P2pSessionHandle::drop` and P2 TLS reader task park exist. |
| **7. Real-world hardware/network verification** | **NOT TESTED** | Single-host proxy/loopback and single-host live TURN canary passed; two-device cross-NAT calls with real audio hardware over real network transitions have not been run. |

---

*Awaiting user authorization before implementing any of Findings 1–5 or adding new multi-peer / TLS-fallback integration tests.*


---

## 7. Remediation Implementation & Verification Results (2026-12-11)

All five findings from Section 5 were implemented in `src-tauri/src/turn.rs` and `src-tauri/src/p2p.rs`, and verified with focused regression tests and the full Rust test suites.

### 7.1 Finding-by-Finding Implementation Summary

| Finding | Root Cause | Exact Implementation Change | Regression Test(s) | Result | Remaining Limitations |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Fix 1 (P1): Guaranteed TURN Allocation Cleanup** | `P2pSessionHandle::drop` triggers `shutdown_fut` in `biased;` `tokio::select!`, exiting `run_p2p_actor_inner` before `P2pControlCmd::Shutdown` runs `alloc.refresh(0)`. | Added bounded post-loop `turn_alloc.take()` + `timeout(120ms, alloc.refresh(0))` in `src-tauri/src/p2p.rs` right after the actor loop exits (deduplicated via `.take()`). | `p2p::tests::guaranteed_turn_cleanup_on_handle_drop_and_actor_exit` | **PASS** | Verified against local UDP mock TURN server; server-side release on live Cloudflare TURN was verified separately in the live canary (`refresh(0)`), not during a forced process kill. |
| **Fix 2 (P2): TLS Reader Task Cleanup** | `allocate_turn_tls` reader task awaited `rd.read` without `tokio::select!` on `tx_in.closed()`, leaving it parked if `TurnAllocation` was dropped before TCP EOF. | Extracted `spawn_turn_tls_io` in `src-tauri/src/turn.rs` with `tokio::select! { _ = tx_in.closed() => break, r = rd.read(&mut tmp) => ... }`. | `turn::tests::turn_tls_reader_exits_promptly_when_receiver_closed` | **PASS** | Tested over `tokio::io::duplex` stream exercising `spawn_turn_tls_io`; live `TlsStream` drop cleanup is inferred from the identical `AsyncRead + AsyncWrite` loop. |
| **Fix 3 (P2): Mid-Session TURN UDP Blackhole Fallback** | `TurnAllocation::refresh` did not verify `0x0104` replies, and `p2p.rs` ignored silent TURN UDP blackholes until 40-min `TURN_REALLOC_AFTER`. | Added `MSG_REFRESH_OK` (`0x0104`) integrity-verified forwarding, `note_server_activity()`, `send_health_probe()`, and `poll_udp_health(1200ms, 700ms, 2)` in `src-tauri/src/turn.rs`. Wired `poll_udp_health` into `p2p.rs` 120 ms tick (when a TLS URL exists) to tear down dead UDP TURN, set `turn_prefer_tls = true`, and spawn `allocate_turn_tls` without restarting mic/DSP/Opus or resetting crypto/seq. | `turn::tests::turn_udp_health_detects_silent_blackhole_and_tolerates_delayed_refresh`, `p2p::tests::turn_udp_blackhole_triggers_tls_fallback_diagnostics_within_3s` | **PASS** | Local actor test verifies `turn-udp-dead` detection (`<= 3.5s`) and `allocate_turn_tls` dispatch; end-to-end mid-session UDP->TLS media swap against a live TLS TURN server was not run (no self-signed cert in local test harness; live TLS `:443` was verified in the Cloudflare canary). |
| **Fix 4 (P3): Avoid Unnecessary TURN Allocation** | `TurnCredentialsReady` spawned `allocate_turn_auto` unconditionally whenever `in_voice` was true, even if all peers were already Direct. | Added `any_peer_requires_turn` helper used by `TurnCredentialsReady`, `InternalEvent::TurnAllocated` (releases immediately via `refresh(0)` if peers became Direct while in-flight), and the 120 ms tick. | `p2p::tests::turn_credentials_ready_skips_allocation_when_all_peers_direct` | **PASS** | — |
| **Fix 5 (P3): Correct Transport Classification** | `handle_udp_packet` inferred `DirectLan`/`DirectWan` and could set `bidirectional_verified` even for frames arriving over `turn_evt` (`tls_rx`). | Added `PacketProvenance::{DirectUdp, Turn(TurnTransportMode)}` and `handle_udp_packet_with_provenance` in `src-tauri/src/p2p.rs`; `turn_evt` passes `PacketProvenance::Turn(mode)` which never overwrites `active_addr`, promotes `DirectLan`/`DirectWan`, or satisfies `bidirectional_verified`. | `p2p::tests::control_frame_via_turn_provenance_does_not_promote_direct` | **PASS** | — |
| **Integration Expansion (4-Peer Mixed Direct + TURN)** | No 4-peer mixed Direct/TURN routing + recovery + clean departure test existed. | Added `mixed_4peer_direct_and_turn_isolation_and_recovery` verifying 4-peer mixed routing (`directLan` + `turnRelayed`), `N4` Direct recovery, and `N3` departure cleanup. | `p2p::tests::mixed_4peer_direct_and_turn_isolation_and_recovery` | **PASS** | Routing-level integration test with `TurnAllocation::new_for_test`; multi-peer live cross-NAT media over real Cloudflare TURN remains unverified. |

### 7.2 Full Rust Test Suite Results (Post-Remediation)

- `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --nocapture`: **217 passed; 0 failed; 3 ignored** (`38.43s`).
  - `asymmetric_outbound_udp_blackhole_demotes_to_turn_within_2s`: **PASS** (`min=1404ms`, `max=1503ms` across offsets `0, 120, 260 ms`).
- `cargo test -p epilod-core --quiet`: **244 passed; 0 failed** (lib) + **1 passed; 0 failed** (integration).

### 7.3 Updated Verdicts

- **Fix 1 (P1):** **PASS** (local actor + mock TURN verified).
- **Fix 2 (P2):** **PASS** (duplex `spawn_turn_tls_io` verified).
- **Fix 3 (P2):** **PASS (Local Simulation)** / **PARTIAL (End-to-End TLS Media Swap)** — UDP blackhole detection + TLS dispatch verified locally; live mid-session UDP->TLS swap not run against Cloudflare.
- **Fix 4 (P3):** **PASS**.
- **Fix 5 (P3):** **PASS**.
- **Real-world two-device / cross-NAT / hardware audio:** **NOT TESTED** (outside local single-host test scope).


---

## 8. Defect 3A & 3B Remediation (2026-12-11)

| Defect | Root Cause | Exact Fix | Regression Tests | Result | Remaining Limitations |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Defect 3A:** Inbound TURN traffic masked outbound TURN UDP blackholes | `TurnRxEvent::Pkt(p)` in `src-tauri/src/p2p.rs:4020-4024` called `alloc.note_server_activity()` unconditionally before AEAD/channel validation, and `BindReply` called it before `handle_bind_reply` confirmed `tx_id`. | Removed `note_server_activity()` from `TurnRxEvent::Pkt(p)` and moved it inside `if alloc.handle_bind_reply(reply)`. Outbound TURN UDP health is now confirmed **only** by authenticated `MSG_REFRESH_OK` (`0x0104`, matching `pending_health_probe` `tx_id` + `MESSAGE-INTEGRITY`) or confirmed `ChannelBind` `0x0109` replies. | `turn::tests::turn_refresh_ok_rejects_unsolicited_or_unauthenticated_and_restores_on_valid_reply`, `p2p::tests::inbound_turn_channel_data_does_not_mask_outbound_udp_blackhole` | **PASS** | Verified with local UDP mock TURN servers; live Cloudflare mid-session UDP->TLS media swap not run. |
| **Defect 3B:** `turn_prefer_tls` could remain stuck `true` after transient TLS failure or teardown | `turn_prefer_tls` was not reset on `TurnAllocated(Err)`, `should_teardown`, or `TurnRxEvent::Closed`, and async `TurnAllocated` lacked a generation ID. | Added `turn_alloc_gen` to `InternalEvent::TurnAllocated` (discarding and `refresh(0)`-releasing stale allocations) and reset `turn_prefer_tls = false` on `TurnAllocated(Err)`, `should_teardown`, and `TurnRxEvent::Closed`. | `p2p::tests::turn_prefer_tls_resets_after_tls_failure_for_udp_first_retry` | **PASS** | Verified with local UDP mock TURN server + unreachable TLS endpoint; live two-device cross-NAT verification remains **NOT TESTED**. |


---

## 9. IPv4 Path Change TURN Generation Hardening (2026-12-11)

- **Root Cause:** `send_path_lost_v4` (`src-tauri/src/p2p.rs:6693-6700`) and IPv4 interface rebind (`src-tauri/src/p2p.rs:6795-6802`) tore down `turn_alloc` and reset `turn_prefer_tls = false` without incrementing `turn_alloc_gen` or clearing `turn_alloc_in_flight` / `turn_alloc_failed_until`, allowing an in-flight allocation from the obsolete IPv4 path to install on the new interface.
- **Exact Fix:**
  - Added `invalidate_turn_for_network_change` in `src-tauri/src/p2p.rs`, called by both `send_path_lost_v4` and IPv4 interface rebind, which increments `turn_alloc_gen`, clears `turn_alloc_in_flight`, resets `turn_prefer_tls = false`, clears `turn_unused_since` and `turn_alloc_failed_until`, strips `TurnRelay` from `local_raw_beacon`, and tears down the previous `turn_alloc` with a 120 ms `Refresh(0)` timeout.
  - Extracted `handle_turn_allocated_event` in `src-tauri/src/p2p.rs` so stale `gen_id != turn_alloc_gen` results (both `Ok` UDP/TLS allocations and `Err` failures) send `Refresh(0)` on `Ok` and return without mutating `turn_alloc_in_flight`, `turn_prefer_tls`, `turn_alloc_failed_until`, or `turn_alloc`.
- **Regression Test:** `p2p::tests::ipv4_path_change_invalidates_stale_udp_and_tls_allocations_and_preserves_newer_attempt` (**PASS**).
- **Full Suite Results:** `cargo test --manifest-path src-tauri/Cargo.toml --lib`: **221 passed; 0 failed; 3 ignored** (`38.70s`); `cargo test -p epilod-core --quiet`: **244 + 1 passed; 0 failed**.
- **Remaining Limitations:** Real two-device cross-NAT Wi-Fi↔Ethernet / VPN interface switching with live Cloudflare TURN and real audio hardware remains **NOT TESTED**.
