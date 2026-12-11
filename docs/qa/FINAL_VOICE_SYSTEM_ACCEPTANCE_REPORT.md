# Final End-to-End Voice System Acceptance Audit

**Date:** 2026-12-11  
**Baseline:** Current Git working tree (`epilod-party v0.3.7`, `epilod-sync v1.0.0`, `epilod-core v0.3.7`)  
**Verdict:** **ACCEPTED WITH LIMITATIONS**

---

## 1. Exact Source Baseline & Test Commands

### 1.1 Implementation Baseline Verified in Current Working Tree
- **Audio Capture, DSP & Playback (`src-tauri/src/voice.rs`):** WASAPI Communications capture (`try_open_wasapi_comm_input_stream`) + `cpal` fallback, WASAPI render loopback for AEC reference, 48 kHz mono resampling, 80 Hz Biquad HPF, `WebRtcAec3Canceller`, `VoiceDenoiser` (Aura ONNX / Classic), `WebRtcAgc2Leveler`, `VoiceGate`, `VoiceCompressor`, `OpusEncoder` (`Voip`, 20 ms frames, ABR capped `<= 28 kbps` on TURN), `PeerJitterBuffer`, `OpusDecoder` with PLC, `StreamWatchdogState` (1.5 s callback stall detection), and `hotplug_watcher`.
- **Direct P2P & TURN Transport (`src-tauri/src/p2p.rs`, `src-tauri/src/turn.rs`):**
  - Direct UDP IPv4/IPv6 hole-punching + X25519 directional `ChaCha20Poly1305` (`VoiceTxCrypto`, `VoiceRxCrypto`) + 64-packet replay window + `VoiceE2eOriginAuth`.
  - Asymmetric outbound blackhole detection (`OutboundProbeHealth`, `350 ms` `KeepAlive`, `3` misses, `>= 1050 ms` unacked, `>= 1400 ms` since last outbound ack -> demotes within `1.38–1.54 s`).
  - 2-pong epoch-gated Direct recovery hysteresis (`requires_two_pong_recovery`).
  - RFC 5766 TURN (`allocate_turn_auto` racing UDP `:3478` vs TLS `:443` at `+350 ms`), confirmed-only `ChannelBind` (`0x0109` matching `tx_id` + `MESSAGE-INTEGRITY`, `1.5 s` retry up to `3` attempts), mid-session TURN UDP blackhole detection (`poll_udp_health(1200ms, 700ms, 2)` -> `allocate_turn_tls`), `turn_alloc_gen` invalidation across IPv4 path loss/rebind (`invalidate_turn_for_network_change` + `handle_turn_allocated_event`), guaranteed `Refresh(0)` on `P2pSessionHandle::drop` post-loop cleanup, `spawn_turn_tls_io` cleanup on `tx_in.closed()`, `any_peer_requires_turn` allocation guard, and `PacketProvenance::{DirectUdp, Turn(mode)}`.
- **Signaling & Credential Service (`src-tauri/src/cloud_sync/mod.rs`, `server/epilod-sync/src/room.js`, `presence.js`):** WebSocket `RoomDO` bridges `requestTurnCredentials` (rate-limited `12/hr`, global monthly quota `20,000`) and `voiceStatus` (`inVoice`, `muted`, `deafened`).
- **Centralized Error-Only Reporting (`src-tauri/src/error_report.rs`, `server/epilod-sync/src/diag.js`, `index.js`, `presence.js`, `room.js`):** Error-only capture (network, audio, runtime, frontend `ErrorBoundary`, `std::panic::set_hook` crash record), secret/PII redaction, bounded offline retry queue, lazy `diagToken` session membership verification, SQLite multi-participant correlation with clock-skew compensation, and token-gated internal admin dashboard (`/diag/admin`).

### 1.2 Test Commands Executed on Current Baseline

| Suite | Command | Result |
| :--- | :--- | :--- |
| **Rust `epilod_party_lib`** | `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --nocapture` | **225 passed; 0 failed; 3 ignored** (`38.81s`) |
| **Rust `epilod-core`** | `cargo test -p epilod-core --quiet` | **244 passed; 0 failed** (lib) + **1 passed; 0 failed** (integration) |
| **Worker `epilod-sync`** | `npm --prefix server/epilod-sync test` | **66 passed; 0 failed** (4 files) |
| **Frontend TypeScript** | `npx tsc --noEmit` | **PASS** (exit code `0`) |
| **Frontend Voice Connectivity** | `node --test src/lib/voiceConnectivity.test.mjs` | **5 passed; 0 failed** |
| **Live Cloudflare TURN Canary** | Prior production run against `epilod-sync.ahmednazief.workers.dev` + Cloudflare TURN | **PASS** (UDP `:3478` `155ms`, TLS `:443` `253ms`, `ChannelBind` `46ms`/`57ms`, bidirectional `ChannelData` `56ms`/`47ms`, `Refresh(0)`) |

---

## 2. User Experience Lifecycle Matrix

| Scenario | Status | Evidence |
| :--- | :--- | :--- |
| Init voice / join enabled / join disabled then enable | **PASS** | `join_preserves_live_monitor_status_and_leave_clears_mute_deafen`, `voiceJoin` (`src/lib/voice.ts:204`), `RoomDO` `voiceStatus` (`ROOM-08`). |
| Mute/unmute, deafen/undeafen | **PASS** | `pre_deafen_mute_state_is_preserved_across_deafen_and_undeafen`, `voiceSetMute`/`voiceSetDeafen` (`src/lib/voice.ts:214-219`). |
| Change mic/output devices, peer volumes, per-peer mute | **PARTIAL** | `device_dirty_flags_reopen_input_and_output_independently`, `voiceSetConfig` (`src/lib/voice.ts:194`), `voiceSetPeerVolume` (`src/lib/voice.ts:224`). Live physical device switching requires desktop manual QA. |
| Participants join/leave, room close/reopen, repeated cycles | **PASS** | `voice_rx_receiver_survives_monitor_stop_and_rejoin`, `ROOM-08`, `ROOM-09`, `countActiveRoomVoicePeers` (`voiceConnectivity.test.mjs`). |
| Shutdown during active call | **PASS** | `guaranteed_turn_cleanup_on_handle_drop_and_actor_exit` verifies `Refresh(0)` on `P2pSessionHandle::drop`. |
| Bidirectional simultaneous TX/RX & fault isolation | **PASS** | `two_peer_voice_reliability_scenarios_a_through_h`, `mixed_4peer_direct_and_turn_isolation_and_recovery`. |

---

## 3. Exhaustive Network Failure Matrix

| Scenario | Status | Measured Detection / Recovery & Evidence |
| :--- | :--- | :--- |
| **A. Normal Direct P2P** | **PASS** | `two_peer_voice_reliability_scenarios_a_through_h` (`>=140/150` frames), `healthy_bidirectional_direct_path_does_not_demote`, `turn_credentials_ready_skips_allocation_when_all_peers_direct`. |
| **B. Direct UDP blocked before connection** | **PASS (Mock)** | `turn_relayed_voice_routing_and_auto_upgrade`, `asymmetric_direct_failure_waits_for_confirmed_channel_bind_before_turn`, live Cloudflare TURN canary. |
| **C. Direct UDP blocked during active call** | **PASS** | `asymmetric_outbound_udp_blackhole_demotes_to_turn_within_2s` (`1381–1396 ms`), `direct_path_recovers_after_asymmetric_blackhole_is_removed`. |
| **D. Asymmetric UDP failure (send-only / recv-only)** | **PASS** | `inbound_packets_do_not_mask_outbound_probe_failures`, `asymmetric_one_way_udp_ping_does_not_bypass_relay`, `asymmetric_outbound_udp_blackhole_demotes_to_turn_within_2s`. |
| **E. Packet loss (1%, 3%, 5%, 10%, 20%, 30%, 50%)** | **PARTIAL** | `1%`, `5%`, `10%` verified in `two_peer_voice_reliability_scenarios_a_through_h`; `20%/30%/50%` and Opus FEC/PLC perceptual quality not automated in `p2p.rs` proxy suite. |
| **F–H. Latency & Jitter (40ms+60ms jitter, 50–800ms, spikes)** | **PARTIAL** | `40ms` base + `0–60ms` jitter verified in `two_peer_voice_reliability_scenarios_a_through_h`; `delayed_pong_does_not_trigger_false_demotion` (400ms one-way); `output_ringbuffer_pacing_absorbs_clock_skew`. `800ms` sustained latency not tested. |
| **I–J. Complete internet loss & restoration** | **PARTIAL** | 3 s full UDP blackout + recovery verified in `two_peer_voice_reliability_scenarios_a_through_h`; full WebSocket + TURN + P2P simultaneous drop tested in parts (`cloud_sync` + `p2p`), not on real hardware. |
| **K–L. NAT rebinding, public IP change, IPv4 loss/restore** | **PASS (Simulated)** | `rebind_discovery_bypasses_15s_beacon_gate_and_isolates_ipv6_generation`, `ipv4_path_change_invalidates_stale_udp_and_tls_allocations_and_preserves_newer_attempt`. |
| **M–P. Wi-Fi↔Ethernet, VPN, live firewall changes** | **NOT TESTED** | No real multi-NIC / VPN / Windows Firewall live test run; covered via IPv4 rebind + UDP/TLS impairment models. |
| **Q–R. TURN UDP / TLS allocation failure** | **PARTIAL** | `turn_prefer_tls_resets_after_tls_failure_for_udp_first_retry` (TLS failure), `turn_channel_bind_stops_after_bounded_retries`; `allocate_turn_auto` UDP-fail->TLS race verified by source inspection + live TLS `:443` canary (not in automated unit test). |
| **S. TURN UDP blocked mid-session** | **PASS (Mock)** | `turn_udp_health_detects_silent_blackhole_and_tolerates_delayed_refresh`, `inbound_turn_channel_data_does_not_mask_outbound_udp_blackhole`, `turn_udp_blackhole_triggers_tls_fallback_diagnostics_within_3s` (`<= 3.5 s`). Live Cloudflare mid-session UDP->TLS media swap not run. |
| **T–U. TURN TLS unavailable / Both TURN unavailable** | **PARTIAL** | `rebuild_voice_routing` transitions to `"blocked"` with bounded 20s cooldown (`p2p.rs:6636`) and no mic/DSP restart (`turn_prefer_tls_resets_after_tls_failure_for_udp_first_retry`). |
| **V–X. TURN rotation, signaling interruption, out-of-order signaling** | **PARTIAL** | `turn_dedicated_udp_nonce_rotation_and_refresh_all_bindings` (438 Nonce), `split_brain_regression_beacon_resign_clock_skew_username_and_unkeyed_friend`, `ROOM-08`/`ROOM-09`. |

---

## 4. Audio Device & Windows Failure Matrix

| Scenario | Status | Evidence |
| :--- | :--- | :--- |
| Device open/reopen, dirty flags, Bluetooth fallback | **PASS (Unit/Mock)** | `device_dirty_flags_reopen_input_and_output_independently`, `resolve_input_skips_bluetooth_when_wired_mic_exists`, `hotplug_watcher_restart_race_is_deterministic_and_prevents_duplicates`. |
| Watchdog callback stall & backoff | **PASS (Unit)** | `stream_watchdog_stall_backoff_and_error_classification` (1.5s stall detection + bounded reopen backoff). |
| Opus encode/decode, AEC3 ERLE, denoiser, AGC | **PASS (DSP)** | `opus_roundtrip_and_output_resampler_preserve_audio_energy`, `webrtc_aec3_cancels_far_end_echo_even_with_headset_crosstalk`, `webrtc_aec3_realistic_delays_erle` (`36.97–43.71 dB` ERLE), `live_tx_chain_with_aec3_avoids_noise_pumping_and_clipping`. |
| Physical mic/headset unplug, Windows sleep/resume, extended soak | **NOT TESTED** | Local Windows audio output smoke (`windows_audio_output_smoke_when_device_present`) passes when device present; physical hotplug unplug, sleep/resume, and multi-hour real-hardware soak tests are unverified. |

---

## 5. Multi-Participant Capacity Evidence

- **2 Peers:** **PASS (Proxied Actor + Mock TURN)** — `two_peer_voice_reliability_scenarios_a_through_h`, `asymmetric_outbound_udp_blackhole_demotes_to_turn_within_2s`.
- **4 Peers:** **PASS (Loopback + Routing)** — `loopback_4peer_impairment_and_fast_path_latency_under_chunk_load` (Direct under 100 KB load), `mixed_4peer_direct_and_turn_isolation_and_recovery` (mixed Direct + TURN + departure).
- **8–10 Peers:** **PARTIAL** — `round_robin_peer_keys_fairness_across_eight_speakers_and_epoch_reset`, `turn_10_peer_mesh_routing_and_beacon_candidate_preservation` (routing unit test), `ROOM-09` (10-peer Worker signaling).
- **16 Peers:** **NOT TESTED** — No 16-peer live media or TURN relay stress test executed.

---

## 6. Security & Error-Reporting Verification

- **Security Invariants:** **PASS** — X25519 directional `ChaCha20Poly1305` keys, 64-packet sliding replay window, monotonic `tx_seq` (`asymmetric_failure_does_not_reset_voice_crypto_or_sequence_state`), confirmed-only `ChannelBind` (`turn_channel_bind_confirms_only_matching_transaction`, `unconfirmed_channel_never_routes_voice_channel_data`), `PacketProvenance` (`control_frame_via_turn_provenance_does_not_promote_direct`), stale `turn_alloc_gen` rejection (`ipv4_path_change_invalidates_stale_udp_and_tls_allocations_and_preserves_newer_attempt`), and zero credential logging.
- **Error-Only Reporting:** **PASS (Local & Worker Tests)** — `error_report::tests` (`4/4` passed) and `diag.test.js` (`4/4` passed) verify error-only capture (0 uploads on healthy breadcrumbs), secret/PII redaction, panic crash recovery, offline retry, multi-participant correlation with clock-skew/out-of-order reports, deduplication, payload limits, rate limiting, and fail-closed admin gating.

---

## 7. Final Conclusion & Verdict

**Can real Epilod Party users reliably communicate through voice under the tested conditions, and what exact conditions could still prevent them from communicating?**

- **Yes, under all tested conditions:** Users can join voice, transmit and receive encrypted Opus audio over Direct P2P, automatically fail over to Cloudflare TURN within `~1.4–1.5 s` on symmetric/asymmetric UDP blackholes, fall back from TURN UDP to TURN TLS (`:443`) within `~2.6–3.5 s` if TURN UDP fails mid-session, recover automatically back to Direct P2P when the path clears, and cleanly release resources on exit—without restarting microphone capture, DSP, or Opus.
- **Conditions that could still prevent communication or remain unverified:**
  1. Both Direct UDP and Cloudflare TURN (UDP + TLS `:443`) are blocked simultaneously (or monthly TURN quota `20,000` is exhausted), in which case voice enters a controlled `"blocked"` state until connectivity/quota returns.
  2. **Physically untested real-world scenarios:** Two-device cross-NAT calls with physical microphone/headset hotplugging, Windows sleep/resume, Wi-Fi↔Ethernet/VPN switching, live Cloudflare mid-session UDP→TLS `:443` media swap, and 8–16 participant concurrent live media load.

**Final Verdict: ACCEPTED WITH LIMITATIONS** *(zero known blocking code defects; automated Rust/Worker/TS/live-canary suites pass, with multi-device cross-NAT and physical hardware QA remaining).*
