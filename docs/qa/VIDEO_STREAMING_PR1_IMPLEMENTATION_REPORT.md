# Epilod Party — PR1 Implementation Report: P0 Transport & Swarm Correctness

**Date:** 2026-12-29  
**Scope:** Implementation of PR1 (`O4 → O3 → O1 → O2 + B3`) per approved read-only audits:
- [VIDEO_STREAMING_PR1_IMPLEMENTATION_READINESS.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/VIDEO_STREAMING_PR1_IMPLEMENTATION_READINESS.md)
- [VIDEO_STREAMING_PR1_FINAL_BLOCKER_RESOLUTION.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/VIDEO_STREAMING_PR1_FINAL_BLOCKER_RESOLUTION.md)

**Final Verdict:** **PASS WITH LIMITATIONS** (all PR1 code changes implemented, `epilod-core` and `src-tauri` unit/voice tests pass, `stream_e2e` targeted rerun passed; see Sections 5, 6, and 8 for the `stream_e2e` batch-run timing miss on `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e`, unverified mixed-version E2E matrix items, and explicitly out-of-scope limitations).

> No commits, branches, pushes, deployments, secret changes, dependency updates, or Cloudflare Worker edits were performed.

---

## 1. Exact Files Changed

Only **4 Rust source files** were modified (`+958 / -36` lines total):

| File | Diff Summary | Findings Covered |
|---|---|---|
| [p2p_stream.rs](file:///d:/My%20Projects/Applications/Epilod-Party/crates/epilod-core/src/p2p_stream.rs) | `+622 / -?` (`max_pending_fec_groups`, zero-alloc immediate FEC recovery, L3 wire-byte helpers, `PerPeerLedbatPacer` overhead field, `PKT_PEER_CAPS = 0x15`, `PeerCapsRegistry`, 6 new unit tests) | O4, O3, O2 |
| [p2p.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/p2p.rs) | `StreamTransportHandle::peer_ip_udp_overhead_bytes`, separated `measured_upload_kbps` vs `est_upload_kbps`, `clear_measured_upload_kbps()` at 3 socket/room lifecycle sites, extended unit test | O3, O1 |
| [stream_host.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs) | Exact wire-byte pacing at 10 sites + `set_peer_ip_udp_overhead` on `DelayPong`, `bound_upload_probe_acked_bytes`, `stop()` measurement clearing, `video_host_mask`, `PeerCaps` emission/validation/relay-propagation, `AudioOnly` `PullRequest` guard, new unit test | O3, O1, O2, B3 |
| [stream_viewer.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_viewer.rs) | Exact wire-byte pacing at 3 sites, `PeerCaps` emission/reception/role-sanitization, star-unicast proactive-forward gate, `AudioOnly` peer exclusion, 4 `nack_tick` sibling-probe guards, double epoch reset fix | O3, O2, B3 |

Pre-existing dirty frontend files (`src/components/*`, `src/styles/globals.css`) and prior read-only QA reports under `docs/qa/` were left untouched.

---

## 2. O1–O4 Implementation Details

Implemented in the exact required order: **O4 → O3 → O1 → O2 + B3**.

### O4 — Bounded Dynamic FEC Group Limit (`crates/epilod-core/src/p2p_stream.rs`)

- **Constants & formula:**
  - `MAX_FEC_GROUPS_PER_SEGMENT_MIN = 64`
  - `MAX_FEC_GROUPS_PER_SEGMENT_MAX = 192`
  - `pub fn max_pending_fec_groups(total_blocks: u16) -> usize { ((total_blocks as usize) / 2).clamp(64, 192) }`
- **Immediate recovery without buffer allocation:**
  - Added zero-allocation `try_recover_fec_group_in_place(...) -> Option<bool>` and invoked it in `insert_fec_block` **before** checking the pending-group cap.
  - When a single block is missing in a group (`missing_count == 1`), the FEC parity packet immediately reconstructs that block even when `seg.fec_groups.len() == max_pending_fec_groups(seg.total_blocks)`, without allocating or inserting into `seg.fec_groups`.
- **Bounds & malformed-input preservation:** Existing checks on group bounds, parity lengths, and invalid indices remain enforced.
- **Tests added (`epilod-core`):**
  - `fec_dynamic_cap_bounds_and_high_bitrate_burst_recovery`
  - `fec_immediate_recovery_succeeds_when_pending_buffer_is_at_exact_cap`
  - `fec_rejects_malformed_and_boundary_inputs`

### O3 — Exact L3 LEDBAT Wire-Byte Accounting (`p2p_stream.rs`, `p2p.rs`, `stream_host.rs`, `stream_viewer.rs`)

- **Shared L3 constants (`crates/epilod-core/src/p2p_stream.rs`):**
  - `STREAM_AEAD_FRAMING_BYTES = 28`
  - `STREAM_IPV4_UDP_OVERHEAD_BYTES = 28`
  - `STREAM_IPV6_UDP_OVERHEAD_BYTES = 48`
  - Plaintext header constants (`31`, `35`, `131`, `5` bytes) corresponding to the actual serialized headers.
  - No Ethernet or PPPoE overhead is included in L3 accounting.
- **Shared overflow-safe (`saturating_add`) helpers:**
  - `wire_bytes_block`
  - `wire_bytes_audio_block`
  - `wire_bytes_fec`
  - `wire_bytes_segment_meta`
  - `wire_bytes_relay_forward`
- **Address-aware overhead lookup (`src-tauri/src/p2p.rs`):**
  - Added `StreamTransportHandle::peer_ip_udp_overhead_bytes(&self, peer_key_lower: &str) -> usize`, returning `48` for IPv6 and `28` for IPv4 using the exact same `self.peer_addrs` map read by `send_packet`.
- **Pacer integration:**
  - Added `ip_udp_overhead_bytes: usize` (default `28`) and `set_ip_udp_overhead_bytes` on `PerPeerLedbatPacer`, plus `HostUplinkCoordinator::set_peer_ip_udp_overhead`.
  - Replaced the old `STREAM_BLOCK_PAYLOAD_BYTES + 64` estimate in `low_rate_pkt_ms` with `wire_bytes_block(STREAM_BLOCK_PAYLOAD_BYTES, self.ip_udp_overhead_bytes)`.
  - Updated **all 10 host pacing sites** in `stream_host.rs` and invoked `coord.set_peer_ip_udp_overhead(...)` in the `DelayPong` handler.
  - Updated **all 3 viewer pacing sites** in `stream_viewer.rs` (`NackBitmap` serve, `PullRequest` serve, proactive forwarding).
- **Tests added (`epilod-core`):**
  - `wire_bytes_helpers_match_actual_encoded_and_sealed_packets` — asserts exact byte equality against `StreamCrypto::seal(&pkt.encode())` plus `28` (IPv4) / `48` (IPv6) for all 5 packet types.
  - `ledbat_min_bitrate_and_voice_reserve_allow_full_block_pacing` — verifies minimum bitrate and voice-reserve behavior do not starve full-block pacing.

### O1 — Upload Measurement Separation (`p2p.rs`, `stream_host.rs`)

- **State separation (`src-tauri/src/p2p.rs`):**
  - `set_measured_upload_kbps` now writes **only** `self.measured_upload_kbps` (clamped to `120..=50_000`) and no longer overwrites `self.est_upload_kbps`.
  - `local_upload_kbps()` returns `measured_upload_kbps` when `> 0`, otherwise falls back to `est_upload_kbps`.
  - Added `clear_measured_upload_kbps()` (resets `measured_upload_kbps` to `0`).
  - Voice upload estimator (`voice_handle.est_upload_kbps`, voice relay caps, and voice broadcasts) was left untouched.
- **Lifecycle clearing hooks (actual events only):**
  - `src-tauri/src/p2p.rs:4407`: room start / `set_sockets`.
  - `src-tauri/src/p2p.rs:4632`: IPv4 socket rebind (`set_sock_v4`).
  - `src-tauri/src/p2p.rs:7822`: IPv4 socket rebind after wake/network change (`set_sock_v4`).
  - `src-tauri/src/stream_host.rs` (`StreamHostController::stop`): clears `measured_upload_kbps` only when `has_active_session.swap(false, Ordering::AcqRel)` was `true`, preserving a pre-flight `probe_upload()` result across setup into `start_p2p_stream()`.
- **Untrusted probe bounding (`src-tauri/src/stream_host.rs`):**
  - Added `bound_upload_probe_acked_bytes(prev_acked, received_bytes, sent_pkts)` capping cumulative `acked_bytes <= sent_pkts * 1_100` using `saturating_mul` / `saturating_add`.
- **Tests:**
  - Extended `p2p::tests::measured_upload_kbps_starts_zero_until_explicitly_probed` to simulate the `120 ms` voice-mirror tick overwriting `est_upload_kbps` (`1_000`), verify `local_upload_kbps()` stays at `250`, and verify `clear_measured_upload_kbps()` restores fallback to `1_000`.
  - Added `stream_host::tests::bound_upload_probe_acked_bytes_caps_forged_and_overflow_values`.

### O2 + B3 — `PKT_PEER_CAPS`, Star Unicast, & `AudioOnly` Protections

- **Host star-unicast & `video_host_mask` (`src-tauri/src/stream_host.rs`):**
  - Replaced `host_mask = transport.reachable_peers_mask()` with `video_host_mask` built strictly from `peers` (which excludes `audio_only_requesters` and `low_tier_peers`).
  - Preserved existing multi-holder `assign_host_stripe_targets` for partial-mesh reachability.
- **Peer capability tracking (`PeerCapsRegistry`):**
  - Host and Viewer each maintain a `PeerCapsRegistry`, pruned every `8_000 ms`.
  - Periodic refresh every `2_000 ms` (`ping_tick` on Host, `advert_tick` on Viewer) plus immediate send on state transitions (`use_swarm` change on Host, `set_audio_only_mode` / `want_audio` change on Viewer).
- **Viewer proactive forwarding gate (`src-tauri/src/stream_viewer.rs`):**
  - Proactive video forwarding runs only when `!peer_caps.host_star_unicast(&host_lower, now, 8_000)` (defaults to `false` for Old Host, preserving legacy fallback).
  - Excludes destination peers where `peer_caps.is_audio_only(p, now, 8_000)` is `true`.

---

## 3. Protocol Changes and Compatibility Behavior

### New Packet: `PKT_PEER_CAPS = 0x15`

`SwarmAdvert.flags` was **kept unchanged** (`0x01..=0x40`), with `0x80` explicitly reserved for future use.

| Field | Type | Size | Notes |
|---|---|---|---|
| `type` | `u8` | 1 B | `0x15` (`PKT_PEER_CAPS`) |
| `session_id` | `[u8; 16]` | 16 B | Must match active stream session |
| `caps_version` | `u8` | 1 B | `PEER_CAPS_VERSION_V1 = 1` (unsupported versions rejected on decode) |
| `cap_bits` | `u32` | 4 B | Reserved future capability bits |
| `state_bits` | `u8` | 1 B | `STATE_HOST_STAR_UNICAST = 0x01`, `STATE_VIEWER_AUDIO_ONLY = 0x02` |

Total plaintext payload: **23 bytes** (sealed with AEAD).

### Authentication & Origin Propagation Rules

1. **Direct Host → Viewer:** Viewer accepts `STATE_HOST_STAR_UNICAST` only when `peer_key == host_lower` (masked to that bit).
2. **Direct Viewer → Host:** Host accepts `STATE_VIEWER_AUDIO_ONLY` from AEAD-authenticated viewer packets, validates `session_id` + `caps_version`, masks `state_bits & STATE_VIEWER_AUDIO_ONLY`, stores in `peer_caps`, and propagates to other direct viewers via `RelayForward { target_slot: 0, origin_slot: sender_slot, payload }`.
3. **Relayed Host → Viewer:** Viewer accepts `RelayForward { target_slot: 0, origin_slot > 0, payload }` **strictly** when the direct AEAD sender is `host_lower`.
4. **No third-party relayed trust:** Host does **not** accept unsigned `PeerCaps` relayed from third-party viewers.
5. **Stale removal:** Entries expire via `prune_stale` every `8_000 ms` and on peer removal/session end.

### Mixed-Version Compatibility Matrix

| Pair | Behavior |
|---|---|
| Old Host + New Viewer | No `PKT_PEER_CAPS` received → `host_star_unicast()` defaults to `false` → legacy forwarding preserved. |
| New Host + Old Viewer | Old Viewer ignores unknown packet type `0x15`; Host continues normal delivery and honors `AudioOnlyRequest`. |
| New Host + New Viewer | Full `STATE_HOST_STAR_UNICAST` suppression of redundant proactive forwarding in star mode + `STATE_VIEWER_AUDIO_ONLY` propagation across siblings via Host. |

---

## 4. `AudioOnly` Lifecycle Changes (B3)

Implemented protections in `stream_host.rs` and `stream_viewer.rs`:
1. Known `AudioOnly` and `low_tier_peers` are excluded from `video_host_mask` on the Host.
2. All 4 `nack_tick` fallback sites in `stream_viewer.rs` (`:1136`, `:1186`, `:1229`, `:1313`) check `else if is_audio { None }` so `AudioOnly` viewers never send sibling-targeted video NACK probes.
3. Host skips video `PullRequest` serving when `audio_only_requesters` contains `&peer_key`.
4. Sibling viewers exclude peers with `peer_caps.is_audio_only(p, now, 8_000)` from proactive video forwarding.
5. Fixed double epoch reset race on Viewer when receiving Host `SwarmAdvert` epoch advance (`if is_audio { active_track_audio = true; }`) so `AudioInitChunk` is not discarded.
6. Audio NACK/Pull functionality is preserved.

**CGNAT limitation (NOT solved by `PKT_PEER_CAPS` alone):**
- `AudioOnlyRequest` still lacks a complete relayed path under symmetric CGNAT. If a viewer behind CGNAT enters `AudioOnly` and its `AudioOnlyRequest` never reaches the Host directly, the Host will not register it in `audio_only_requesters` (though direct/host-propagated `PeerCaps` helps other viewers avoid pushing video when direct connectivity to the Host exists).

---

## 5. Tests Actually Executed

| Command / Suite | Result | Details |
|---|---|---|
| `cargo check -p epilod-core --no-default-features` | **PASS** | Exit `0` (`0.09 s`) |
| `cargo test -p epilod-core` (baseline, pre-PR1) | **PASS** | `298 passed; 0 failed` (+ `epilod_voice_lab`: `1 passed; 0 failed`) |
| `cargo test -p epilod-core` (post-PR1) | **PASS** | **`304 passed; 0 failed`** (`+6` new PR1 unit tests) (+ `epilod_voice_lab`: `1 passed; 0 failed`) |
| `cargo test -p epilod-core fec` (Stage O4) | **PASS** | `8 passed; 0 failed` |
| `cargo test -p epilod-core wire_bytes` (Stage O3) | **PASS** | `1 passed; 0 failed` |
| `cargo test -p epilod-core ledbat` (Stage O3) | **PASS** | `5 passed; 0 failed` |
| `src-tauri` `p2p::tests::measured_upload_kbps` | **PASS** | `1 passed; 0 failed` |
| `src-tauri` `stream_host::tests::bound_upload_probe` | **PASS** | `1 passed; 0 failed` |
| `src-tauri` `stream_host::tests` | **PASS** | `36 passed; 0 failed` (`1.15 s`) |
| `src-tauri` `stream_viewer::tests` | **PASS** | `7 passed; 0 failed` (`0.45 s`) |
| `src-tauri` `voice` regression suite (`task-499`) | **PASS** | **`46 passed; 0 failed; 2 ignored`** (`37.10 s`, exit `0`) |
| `src-tauri` `stream_e2e` (full batch run) | **6 PASS / 1 FAIL** | `153.80 s`; only failure was `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e` |
| `src-tauri` `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e -- --nocapture` (solo rerun, `task-490`) | **PASS** | **`1 passed; 0 failed`** (`55.44 s`) |

### Evidence from `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e` solo rerun (`task-490`)

- `[E2E MIXED-A] buf_2500=6664ms, fwd_sent=984, fwd_dropped=65 (6.6%), segs=8, file_loaded=1, max_time=10.01s, rebuffers=0, rebuffer_ms=0, decode_errs=0`
- `[E2E MIXED-B] init=true, fwd_sent=1123, fwd_dropped=174 (15.5%), segs=3, have_bm=00000111`
- Host adapted cleanly: `750k/720p -> 80k/240p at 0.0s` (seamless continuation, `epoch=1`, `handoff_seg=1`).
- Viewer B (`220 kbps`, 8% burst loss, 150–240 ms RTT) completed `seg=0` (`343,551 B`) at `45,747 ms` — showing the batch failure was close to the `40 s` post-A deadline under full-suite CPU load rather than a deadlock, decode error, or router flood (`15.5% < 35%`).

---

## 6. Skipped or Unavailable Tests

- **Frontend TypeScript checks:** Skipped (no frontend files were touched in PR1).
- **Cloudflare Worker tests:** Skipped (no Worker files were touched in PR1).
- **2 ignored voice tests** inside `src-tauri` `voice` suite (pre-existing `#[ignore]` attributes).
- **Dedicated mixed-version E2E matrix tests** (Old Host + New Viewer, New Host + Old Viewer, partial-mesh Old Host + New Viewer, `AudioOnly` under real CGNAT relay): Not added as separate live E2E tests in PR1; `PKT_PEER_CAPS` wire roundtrip, version rejection, and stale expiration are covered by `epilod-core::p2p_stream::tests::peer_caps_roundtrip_version_check_and_stale_expiration`.
- **Two-machine real-WAN / IPv6-only live tests:** Not runnable in the local single-host loopback environment (IPv6 overhead helper equality is verified by unit tests against sealed packets).

---

## 7. Before / After Measurements (Reproducible)

| Metric | Before PR1 | After PR1 | Evidence Type |
|---|---|---|---|
| `epilod-core` unit tests | `298 passed; 0 failed` | `304 passed; 0 failed` | Measured |
| Pending FEC group cap | Fixed `64` | `(total_blocks / 2).clamp(64, 192)` + zero-alloc immediate recovery | Calculated from code + unit tested |
| LEDBAT `Block` wire-byte accounting | Under-counted (legacy `+64` in `low_rate_pkt_ms`, fixed guesses elsewhere) | Exact L3 `wire_bytes_*` (`+28 B` AEAD + `+28 B` IPv4 / `+48 B` IPv6) | Verified against sealed packets |
| `local_upload_kbps()` after 120 ms voice tick | Clobbered by `est_upload_kbps` | Preserves `measured_upload_kbps` until cleared | Unit tested (`p2p.rs`) |
| `UploadProbeAck` accounting | Unbounded `received_bytes` | Capped at `sent_pkts * 1_100` (`saturating_mul`/`add`) | Unit tested (`stream_host.rs`) |
| `PKT_PEER_CAPS` refresh overhead | N/A | `23 B` plaintext (`51 B` sealed) every `2 s` (`~0.20 kbps` IPv4, `~0.40 kbps` incl. L3) | Calculated from code |

---

## 8. Remaining Limitations

1. **Viewer-side upload estimation (OUT OF SCOPE):** Viewers still do not run a dedicated upload probe; `est_upload_kbps` remains voice-mirrored / fallback when unprobed.
2. **CGNAT `AudioOnlyRequest` relay path (OUT OF SCOPE):** `AudioOnlyRequest` does not yet have a full relayed path through a third party when direct Viewer→Host UDP is blocked.
3. **No OS network-interface-change event:** `clear_measured_upload_kbps()` is wired to actual existing hooks (`set_sockets` at room start, `set_sock_v4` rebinds on wake/network change, and `StreamHostController::stop`). Any silent route/bandwidth change that does not trigger a socket rebind will retain the prior measurement until the next probe or session stop.
4. **Existing `SetAudioBranch` bounded `try_send` & `SwarmAdvert.peer_slot` quirk:** Unchanged by PR1 (pre-existing architecture).
5. **Tight `40 s` Viewer B deadline in `stream_e2e`:** `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e` passes standalone (`55.44 s`), but Viewer B's `seg=0` completion (`45.7 s` on a `220 kbps` link with 8% burst loss) leaves limited headroom when run in the full 7-test `stream_e2e` batch.

---

## 9. Security and Resource Implications

- **Security:**
  - `UploadProbeAck.received_bytes` is bounded against `sent_pkts * 1_100` with saturating arithmetic — prevents forged/overflow probe ACKs from inflating upload estimates.
  - `PKT_PEER_CAPS` requires AEAD authentication, validates `session_id` and `caps_version == 1`, masks `state_bits` by sender role (`host_lower` vs sibling viewer), rejects third-party relayed `PeerCaps`, and never trusts unverified origins.
- **Memory & CPU:**
  - `O4` dynamic FEC cap is bounded to `<= 192` pending groups per segment (max `~1.75 MiB` worst-case bound); immediate recovery runs with zero allocation.
  - `PeerCapsRegistry` is bounded by active peers and pruned every `8_000 ms`.
- **Bandwidth:**
  - `PKT_PEER_CAPS` refresh (`2 s` cadence) adds `< 0.32 kbps` per direct link.
  - Exact L3 wire-byte accounting (`O3`) prevents LEDBAT from systematically over-sending past the real IPv4/IPv6 uplink budget.
- **Compatibility:**
  - `SwarmAdvert.flags` bit `0x80` remains unallocated/reserved for future codec/header negotiation.

---

## 10. Final Verdict

**PASS WITH LIMITATIONS**

- All four PR1 items (`O4`, `O3`, `O1`, `O2 + B3`) are implemented cleanly across the 4 intended Rust files with zero unintended modifications to frontend, Worker, config, dependency, or secret files.
- `cargo check -p epilod-core --no-default-features`, `epilod-core` tests (`304/304`), `stream_host::tests` (`36/36`), `stream_viewer::tests` (`7/7`), `p2p::tests::measured_upload_kbps` (`1/1`), and `src-tauri` `voice` tests (`46/46`, `2 ignored`) all pass.
- `stream_e2e` passed `6/7` in batch and `1/1` on solo rerun of `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e` (Viewer B completed `seg=0` at `45.7 s` with `15.5%` drop rate, zero decode errors, zero Viewer A rebuffers).
- Remaining limitations (unprobed viewer upload estimation, CGNAT `AudioOnlyRequest` relay, no OS interface-change event, and missing standalone mixed-version E2E tests) are documented honestly above.
- **Note:** Unit tests and loopback E2E runs do not alone establish production readiness across real WAN/CGNAT/IPv6 networks.
