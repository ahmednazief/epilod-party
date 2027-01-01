# Epilod Party — PR1 Corrective Remediation Report

**Date:** 2026-12-29  
**Predecessor Audit:** [VIDEO_STREAMING_PR1_POST_IMPLEMENTATION_VERIFICATION.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/VIDEO_STREAMING_PR1_POST_IMPLEMENTATION_VERIFICATION.md) (verdict: `FAIL`)  
**Reference Documents:**
- [VIDEO_STREAMING_PR1_IMPLEMENTATION_REPORT.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/VIDEO_STREAMING_PR1_IMPLEMENTATION_REPORT.md)
- [VIDEO_STREAMING_PR1_IMPLEMENTATION_READINESS.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/VIDEO_STREAMING_PR1_IMPLEMENTATION_READINESS.md)
- [VIDEO_STREAMING_PR1_FINAL_BLOCKER_RESOLUTION.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/VIDEO_STREAMING_PR1_FINAL_BLOCKER_RESOLUTION.md)

**Final Verdict:** **PASS WITH LIMITATIONS** (all P0 and P1 defects identified in the post-implementation verification are fixed and verified; full unfiltered `stream_e2e` passed **7/7** and `voice` passed **46/46**; remaining out-of-scope and single-host loopback limitations are documented in Sections 10–11).

> No commits, branches, pushes, deployments, secret changes, dependency updates, release publications, or Cloudflare Worker edits were made.

---

## 1. Every Defect Fixed

| Defect ID | Severity | Status | Root Fix Summary |
|---|---|---|---|
| **O2-1** | **HIGH (P0)** | **FIXED** | Added Host-signed, origin-preserving `PKT_PEER_CAPS_RELAY = 0x16` (`StreamPacket::PeerCapsRelay`). Host rebuilds `relay_routes` **before** emitting capabilities. Helper viewers forward `PeerCapsRelay` intact and **block** forwarding raw unsigned `PeerCaps` (`0x15`). Relayed Host state updates `host_lower`, never the helper's entry. |
| **O2-2** | **HIGH (P0)** | **FIXED** | Replaced global `peer_caps.host_star_unicast(...)` suppression with per-target `should_suppress_proactive_forward_to_target(...)`, which suppresses proactive forwarding to target `p` **only** when Host signals `STATE_HOST_STAR_UNICAST` **and** a fresh Host `SwarmAdvert` confirms Host directly reaches `p`'s slot. |
| **O2-3** | **HIGH (P0)** | **FIXED** | Removed mutable `origin_slot`-based `PeerCaps` decoding inside `RelayForward`. `PeerCapsRelay` carries explicit `origin_role` (`HOST`/`VIEWER`) and lowercase `origin_peer` signed by Host Ed25519 under domain `b"epilod-peer-caps-relay-v1"`. Viewers verify signature and reject `origin_peer == host_lower` for viewer role or non-empty `origin_peer` for host role. |
| **O1-ProbeReplay** | **MEDIUM (P1)** | **FIXED** | Added `UploadProbeTracker` with per-`seq` SHA-256-derived `probe_id`, `acked_seqs` deduplication, `target_peer` identity check, `acked_pkts += 1` (never trusting peer-reported `received_pkts > 1`), per-packet `sent_len` byte cap, and `effective_elapsed_ms` minimum duration floor (`50 ms`). |
| **B3-1** | **MEDIUM (P1)** | **FIXED** | Extracted `compute_video_host_mask!` in `stream_host.rs` and applied it consistently across all 4 Host sites (`feed_next_seg_if_idle!`, `ping_tick`, `SwarmAdvert` seed recovery, and `SwarmStatus` urgent-seek / isolated resync). `SwarmStatus` epoch-mismatch fast-heal also skips video `InitChunk`/`SegmentMeta` for `audio_only_requesters`. |
| **O2-4** | **MEDIUM (P1)** | **FIXED** | Added bounded peer lifecycle event log (`peer_lifecycle_seq` / `drain_peer_lifecycle_events_since`) on `StreamTransportHandle`, triggered on both `remove_peer` and `register_peer`. Host and Viewer drain events on every tick and inbound packet to immediately call `peer_caps.remove(&gone)`. Host also calls `peer_caps.clear()` on session ID change. Bounded `PeerCapsRegistry::upsert` to `MAX_PEER_CAPS_REGISTRY_ENTRIES` (`32`). |
| **O4-Test** | **MEDIUM (P1)** | **FIXED** | Rewrote `fec_immediate_recovery_succeeds_when_pending_buffer_is_at_exact_cap` to fill `fec_groups` to exact cap (`66` for `132` blocks), call **`insert_fec_block`** with a 1-missing-block `(130, 131)` group, verify block `130` recovers with exact bytes, verify `fec_groups.len() == 66` (no allocation), verify a 67th unresolvable group stays bounded at `66`, and verify malformed inputs still error. Removed dead `MAX_FEC_GROUPS_PER_SEGMENT` and redundant `resolve_pending_fec(seg)` call after `try_recover_fec_group_in_place` returned `None`. |
| **E2E-Batch** | **HIGH (P1)** | **FIXED** | Added `compute_abr_nack_ratio` so Main-Tier ABR ignores isolated `low_tier_peers` drops during Dual-Tier Simulcast; scoped `abr_any_starving` strictly to `abr_entries`; added clean queue/cursor/block-map teardown & `feed_peer_if_idle!` handback whenever a peer exits `low_tier_peers` (individual exit, full Dual-Tier stop, and `LowTierDisabled`). |
| **O3-BurstCap** | **LOW/MED (P1)** | **FIXED** | Raised `PerPeerLedbatPacer` initial tokens (`2,374 B` IPv4) and `min_burst` floor in `refill` to `2 * wire_bytes_block(STREAM_BLOCK_PAYLOAD_BYTES, self.ip_udp_overhead_bytes)` (`2,374 B` IPv4, `2,414 B` IPv6) so low-bitrate links (`<= ~390 kbps`) can burst 2 full wire-sized blocks while preserving voice reserve. |

---

## 2. Exact Source Files Changed

`git diff --stat` (cumulative PR1 + Remediation vs `HEAD`):

| File | Diff Stat | Changes in Remediation Pass |
|---|---|---|
| [p2p_stream.rs](file:///d:/My%20Projects/Applications/Epilod-Party/crates/epilod-core/src/p2p_stream.rs) | `1226` lines changed | `PKT_PEER_CAPS_RELAY = 0x16`, `sign_peer_caps_relay`, `verify_peer_caps_relay`, `should_suppress_proactive_forward_to_target`, `UploadProbeTracker`, bounded `PeerCapsRegistry`, `PerPeerLedbatPacer` 2-block wire burst floor, dead-code cleanup, 4 new/rewritten unit tests |
| [p2p.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/p2p.rs) | `104` lines changed | `peer_lifecycle_seq`, `peer_lifecycle_events` (capped at 128), `record_peer_lifecycle_event`, `current_peer_lifecycle_seq`, `drain_peer_lifecycle_events_since`, `peer_lifecycle_events_track_remove_and_reregister` test |
| [stream_host.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs) | `524` lines changed | `compute_abr_nack_ratio`, `compute_video_host_mask!`, `drain_peer_caps_lifecycle!`, `relay_routes` rebuilt before `PeerCapsRelay`, Host-signed `PeerCapsRelay` propagation, `UploadProbeTracker` integration in `probe_upload`, `abr_any_starving`, Dual-Tier exit handback, `dual_tier_main_tier_nack_ratio_isolates_slow_peer_drops` test |
| [stream_viewer.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_viewer.rs) | `414` lines changed | `peer_lifecycle_cursor` draining, `PeerCapsRelay` handler with Ed25519 + role/origin checks, blocked raw `PeerCaps` forwarding inside `RelayForward`, per-target `should_suppress_proactive_forward_to_target` gate, `mixed_version_peer_caps_relay_and_star_unicast_local_harness` test |

Total across the 4 files: **`4 files changed, 2176 insertions(+), 92 deletions(-)`**.  
Pre-existing dirty `src/` frontend files and prior `docs/qa/` reports were preserved untouched.

---

## 3. Protocol Compatibility Implications

- **`PKT_PEER_CAPS = 0x15`:** Unchanged for direct 1-hop AEAD-authenticated peers.
- **`PKT_PEER_CAPS_RELAY = 0x16` (new):**
  - Wire layout: `type(1) || session_id(16) || origin_role(1) || origin_len(1) || origin_peer(origin_len) || caps_version(1) || cap_bits(4) || state_bits(1) || host_sig(64)`.
  - `SwarmAdvert.flags` bit `0x80` remains **reserved**.
  - Old viewers silently ignore unknown packet type `0x16` (and `0x15`).
  - Old hosts never send `0x15` or `0x16`; new viewers default `host_star_unicast()` to `false` and preserve legacy proactive forwarding.
  - Helpers never forward raw unsigned `PeerCaps` (`0x15`), eliminating identity-stripping downgrades.
- **`UploadProbe` / `UploadProbeAck`:** Wire format **unchanged**. Existing responders already echo `UploadProbe.probe_id` verbatim in `UploadProbeAck.probe_id`, so per-`seq` `probe_id` binding is 100% backward-compatible with old viewers.

---

## 4. Tests Actually Executed and Exact Results

| Command / Suite | Exit | Result | Duration |
|---|---|---|---|
| `cargo check -p epilod-core --no-default-features` | `0` | Clean | `0.09 s` |
| `cargo test -p epilod-core --quiet` | `0` | **`308 passed; 0 failed`** (`epilod_voice_lab`: **`1 passed; 0 failed`**) | `3.58 s` + `0.20 s` |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib stream_host::tests --quiet` | `0` | **`37 passed; 0 failed`** | `1.12 s` |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib stream_viewer::tests --quiet` | `0` | **`8 passed; 0 failed`** | `1.31 s` |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib p2p::tests::measured_upload_kbps --quiet` | `0` | **`1 passed; 0 failed`** | `0.00 s` |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib p2p::tests::peer_lifecycle --quiet` | `0` | **`1 passed; 0 failed`** | `0.00 s` |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib stream_e2e` (unfiltered, `task-701`) | `0` | **`7 passed; 0 failed; 0 ignored`** | `134.07 s` |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib voice` (`task-706`) | `0` | **`46 passed; 0 failed; 2 ignored`** | `37.03 s` |

---

## 5. Mixed-Version Coverage Matrix

| Scenario | Test Coverage | Status |
|---|---|---|
| Old Host + New Viewer (no `PeerCaps`) | `star_unicast_per_peer_reachability_all_five_topologies` + `mixed_version_peer_caps_relay_and_star_unicast_local_harness` | **Unit / Local Harness Verified** |
| New Host + Old Viewer (ignores `0x15`/`0x16`) | Unknown packet types silently dropped in `open_from_addr`; wire format for `UploadProbeAck` preserved | **Code-Reviewed (no old-binary runner)** |
| Old Host + New Viewer in partial mesh | `star_unicast_per_peer_reachability_all_five_topologies` + `mixed_version_peer_caps_relay_and_star_unicast_local_harness` | **Verified** |
| Relayed Host `PeerCapsRelay` preserves helper state & rejects raw `PeerCaps` | `mixed_version_peer_caps_relay_and_star_unicast_local_harness` | **Verified (Live Loopback)** |
| Disconnect & rapid reconnect within `< 8 s` | `peer_lifecycle_events_track_remove_and_reregister` + `drain_peer_caps_lifecycle!` | **Unit Verified** |
| Host session replacement with stale `PeerCapsRelay` in flight | `mixed_version_peer_caps_relay_and_star_unicast_local_harness` (`stale_sid`) + Host `peer_caps.clear()` on `session_id` change | **Verified** |

---

## 6. Partial-Mesh Topology Results

Verified in `epilod-core::p2p_stream::tests::star_unicast_per_peer_reachability_all_five_topologies`:
1. **`Host <-> A <-> B` (Host cannot reach B):** Host suppresses A→none for A (Host reaches A), **continues** A→B forwarding.
2. **`Host <-> A`, `Host <-> B`, `A <-> C` (Host cannot reach C):** Suppresses A→B (both Host-reachable), **continues** A→C.
3. **Host loses B while A still reaches B:** Fresh Host `SwarmAdvert` drops B bit → A immediately **resumes** A→B forwarding.
4. **Host regains direct connectivity to B:** Fresh Host `SwarmAdvert` restores B bit → A **suppresses** redundant A→B forwarding.
5. **Dropped `PeerCaps` refresh / missing or stale Host `SwarmAdvert`:** Expires after `8,000 ms` TTL → **never** suppresses forwarding on stale or missing state.

---

## 7. Upload Probe Security Results

Verified in `epilod-core::p2p_stream::tests::upload_probe_tracker_anti_replay_and_bounds`:
1. Single ACK claiming `received_pkts = 32, received_bytes = 35,200` counted as **at most 1 packet & 1,100 B**.
2. Duplicate ACK for same `seq` **rejected**.
3. Replayed `probe_id` from previous probe or unknown `0xDEAD_BEEF` **rejected**.
4. Forged `received_bytes = u32::MAX` capped to `sent_len` (`1,100 B`).
5. ACK from unexpected peer (`"mallory"`) **rejected**.
6. Zero `received_pkts` / `received_bytes` **rejected**.
7. Legitimate partial reception (16/32 packets) tracked accurately (`17,600 B`, `is_complete() == false`).
8. `effective_elapsed_ms` enforces `>= 50 ms` minimum floor and caps `u64::MAX` to `u32::MAX`.

---

## 8. FEC Exact-Cap Test Results

Verified in `epilod-core::p2p_stream::tests::fec_immediate_recovery_succeeds_when_pending_buffer_is_at_exact_cap`:
- `total_blocks = 132` → `max_pending_fec_groups(132) = 66`.
- Filled `seg.fec_groups` to exact cap **`66`**.
- Invoked **`asm.insert_fec_block`** for valid 1-missing-block group `(130, 131)` → recovered block `130` with exact byte match while keeping `seg.fec_groups.len() == 66`.
- Invoked `insert_fec_block` with unresolvable 67th group `(1, 3)` → `seg.fec_groups.len()` remained bounded at **`66`**.
- Verified malformed inputs (`stride=0`, `count=1`, out-of-bounds `start_block=131`) still return `Err`.

---

## 9. Full E2E Batch Results (Unfiltered)

`cargo test --manifest-path src-tauri/Cargo.toml --lib stream_e2e` (`task-701`, **exit `0`**, `134.07 s`):
- `live_e2e_ffmpeg_encrypted_udp_mpv_seek_shaders_audio_only_and_subtitles`: **ok**
- `live_e2e_seamless_mid_stream_abr_zero_reload`: **ok**
- `regression_host_no_loopback_mid_movie_start_and_seek_if_needed`: **ok**
- `regression_dual_tier_simulcast_keeps_fast_viewer_hd_while_slow_viewer_stays_smooth_live_e2e`: **ok** (previously FAILED in `task-581`)
- `regression_egyptian_adsl_weak_net_zero_stall_live_e2e`: **ok**
- `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e`: **ok** (previously FAILED in `task-483` & `task-581`)
- `regression_quarter_mbps_250k_host_uplink_smooth_movie_live_e2e`: **ok**

**Summary:** **`7 passed; 0 failed; 0 ignored`**.

---

## 10. Remaining Limitations

1. **CGNAT `AudioOnlyRequest` relay path (out of scope for PR1):** Direct `AudioOnlyRequest` still lacks a 1-hop relay path when a viewer behind symmetric CGNAT cannot reach the Host directly.
2. **Viewer-side upload probing (out of scope for PR1):** Unprobed viewers still fall back to voice-mirrored `est_upload_kbps`.
3. **No OS network-interface-change event:** `clear_measured_upload_kbps()` fires on `set_sockets`, `set_sock_v4` rebinds, and active `StreamHostController::stop()`.
4. **Loopback vs real WAN/IPv6:** No two-machine real-WAN or IPv6-only live test was executed in this single-PC environment (IPv6 overhead and burst-cap math are unit-verified).
5. **Unpaced primary control/audio packets:** Primary `AudioBlock`, `AudioSegmentMeta`, `AudioInitChunk`, `InitChunk`, `SegmentMeta`, `PeerCaps`, and `PeerCapsRelay` bypass `coord.try_consume_send` (pre-existing architecture).

---

## 11. Flaky or Unverified Items & Final Verdict

- **Single post-fix `stream_e2e` batch run:** Although all `7/7` tests passed cleanly in `task-701` (`134.07 s`, zero retries), only one full post-fix batch run was executed in this session.
- **2 pre-existing `#[ignore]` voice soak tests** (`15min` and `60min`) were not executed.
- **No old-release binary interoperability test** was run (mixed-version protocol compatibility is verified via the local single-PC harness and codec/state tests).

**Final Verdict: PASS WITH LIMITATIONS** — all P0 correctness defects (`O2-1`, `O2-2`, `O2-3`) and P1 defects (`O1-ProbeReplay`, `B3-1`, `O2-4`, `O4-Test`, `E2E-Batch`, `O3-BurstCap`) are fixed and verified; remaining limitations are explicitly documented above.
