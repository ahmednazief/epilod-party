# Epilod Party — PR1 Post-Implementation Verification Report (Strict Read-Only Audit)

**Date:** 2026-12-29  
**Mode:** Strict READ-ONLY independent verification (no source files, tests, configs, binaries, or Cloudflare Workers modified; no commits, pushes, or deployments).  
**Primary Report Audited:** [VIDEO_STREAMING_PR1_IMPLEMENTATION_REPORT.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/VIDEO_STREAMING_PR1_IMPLEMENTATION_REPORT.md)  
**Reference Audits:**
- [VIDEO_STREAMING_PR1_IMPLEMENTATION_READINESS.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/VIDEO_STREAMING_PR1_IMPLEMENTATION_READINESS.md)
- [VIDEO_STREAMING_PR1_FINAL_BLOCKER_RESOLUTION.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/VIDEO_STREAMING_PR1_FINAL_BLOCKER_RESOLUTION.md)

**Final Verdict:** **FAIL**

---

## 1. Actual Diff Verification

### Diff Scope (Verified Fact)

Inspected via `git status --short` and `git diff --stat`:

- Only **4 Rust source files** were modified by PR1 (`4 files changed, 958 insertions(+), 36 deletions(-)`):
  - [p2p_stream.rs](file:///d:/My%20Projects/Applications/Epilod-Party/crates/epilod-core/src/p2p_stream.rs) (`622` lines changed in prior stat)
  - [p2p.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/p2p.rs) (`44` lines changed in prior stat)
  - [stream_host.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs) (`211` lines changed in prior stat)
  - [stream_viewer.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_viewer.rs) (`117` lines changed in prior stat)
- Pre-existing dirty frontend files (`src/components/*`, `src/styles/globals.css`) are untouched by PR1.
- No Cloudflare Worker files, dependency manifests, secrets, or release configs were modified.

### Factual Discrepancies Between PR1 Implementation Report and Actual Source (Verified Facts)

| Report Claim | Actual Source / Log Reality | Impact |
|---|---|---|
| Report Section 3 item 5: `PeerCaps` entries are removed on "peer removal/session end" | **FALSE for peer removal.** `PeerCapsRegistry::remove` and `PeerCapsRegistry::clear` ([p2p_stream.rs:2830-2836](file:///d:/My%20Projects/Applications/Epilod-Party/crates/epilod-core/src/p2p_stream.rs)) have **zero** call sites in `stream_host.rs` or `stream_viewer.rs`. `p2p.rs:8220` only calls `voice_handle.stream.remove_peer(k)`. Entries persist up to `8_000 ms` until `prune_stale`. | Stale `PeerCaps` survives disconnect/reconnect within `8_000 ms`. |
| Report Section 2 (O4) & Section 5: `fec_immediate_recovery_succeeds_when_pending_buffer_is_at_exact_cap` verifies immediate recovery at exact cap | **FALSE.** In [p2p_stream.rs](file:///d:/My%20Projects/Applications/Epilod-Party/crates/epilod-core/src/p2p_stream.rs) lines `5050-5121` (diff lines `463-534`), the test fills `65` unresolved groups then calls `asm3.insert_block(&sid, 1, 2, 128, tb3, ...)`. That triggers `resolve_pending_fec` on an already-queued group; it **never** calls `insert_fec_block` with a 1-missing-block group when `seg.fec_groups.len() == max_pending_fec_groups(total_blocks)`. | The core O4 zero-alloc immediate-recovery-at-cap path has **zero** unit test coverage. |
| Report Section 7 (`~0.20 kbps` IPv4, `~0.40 kbps` incl. L3) vs Section 9 (`< 0.32 kbps` per direct link) | **Inconsistent bandwidth math.** At `2 s` refresh cadence: `23 B` plaintext + `28 B` AEAD = `51 B` UDP payload = `0.204 kbps`; `+28 B` IPv4/UDP = `79 B` L3 = `0.316 kbps`; `+48 B` IPv6/UDP = `99 B` L3 = `0.396 kbps` (exceeds `< 0.32 kbps` on IPv6). | Minor documentation inaccuracy; IPv6 overhead exceeds the stated `< 0.32 kbps` bound. |
| Report Section 5: `45,747 ms` Viewer B `seg=0` completion "shows the batch failure was close to the `40 s` post-A deadline" | **Unverified guess & timestamp conflation.** (1) `task-483.log` piped output through `Select-String -Pattern 'test result:|FAILED|error\['`, so the batch assertion failure message was **never captured**. (2) `45,747 ms` is measured from `vb_ctrl.start_p2p_viewer` (`stream_viewer.rs:841-842, 2016-2019`), **not** from `vb_deadline` (which starts `~18-20 s` later, after Viewer A finishes). | Masked the real failure mode — confirmed in Section 3 below when unfiltered batch run `task-581` failed on **Viewer A rebuffering**, not Viewer B's deadline. |

---

## 2. O1–O4 and B3 Findings

### O4 — Bounded Dynamic FEC Group Limit

**Verified Facts (`crates/epilod-core/src/p2p_stream.rs:1742-1832, 2117-2192`):**
- `max_pending_fec_groups(total_blocks: u16) -> usize` computes `((total_blocks as usize) / 2).clamp(64, 192)` and is applied consistently in `insert_fec_block` (`:2152, :2166`).
- `try_recover_fec_group_in_place` (`:1759-1824`) executes **before** the pending-group cap check (`:2154`), performs zero heap allocation, and calls `resolve_pending_fec(seg)` on `Some(true)` if `seg.fec_groups` is non-empty.
- All malformed/boundary validations run **before** `try_recover_fec_group_in_place` (`:2135-2151`): `total_blocks` match, `stride` in `1..=8`, `count` in `2..=16`, `start_block < total_blocks`, `last_covered < total_blocks`, `data.len()` in `1..=1100`, and `xor_len <= max_xor_len`. They cannot be bypassed.
- **Actual memory bound:** `MAX_IN_FLIGHT_SEGMENTS_PER_VIEWER = 8` (`:76`). `PendingFecGroup` (`:1826-1832`) = `32 B` struct + `<= 1,100 B` `Vec<u8>` data = `<= 1,132 B` per group. Across 8 segments at max cap `192`: `8 * 192 * 1,132 B = 1,738,752 B` (`~1.66 MiB`, or `~1.67 MiB` with `Vec` overhead). Viewer also holds `audio_seg_asm` (`stream_viewer.rs:833`), which never receives `FecBlock`.

**Verified Gaps:**
1. **O4-Test (MEDIUM):** `fec_immediate_recovery_succeeds_when_pending_buffer_is_at_exact_cap` does not call `insert_fec_block` with a 1-missing-block group at the exact cap (see Section 1).
2. Redundant `resolve_pending_fec(seg)` at `p2p_stream.rs:2174` runs right after inserting a group for which `try_recover_fec_group_in_place` already returned `None` (`>= 2` missing blocks). Harmless to correctness, minor wasted scan.
3. Dead code: `const MAX_FEC_GROUPS_PER_SEGMENT: usize = MAX_FEC_GROUPS_PER_SEGMENT_MIN;` (`:1744`) and `let _ = MAX_FEC_GROUPS_PER_SEGMENT;` (`:2153`).

### O3 — Exact L3 LEDBAT Wire-Byte Accounting

**Verified Facts (`p2p_stream.rs:18-68, 2315-2479, 2543-2546`, `p2p.rs:408-420`, `stream_host.rs` 10 sites + `:4315`, `stream_viewer.rs:1579, 1640, 1987`):**
- All 5 pure `saturating_add` helpers (`wire_bytes_block`, `wire_bytes_audio_block`, `wire_bytes_fec`, `wire_bytes_segment_meta`, `wire_bytes_relay_forward`) match exact `StreamCrypto::seal(&pkt.encode()).len() + (28 | 48)` (confirmed by passing `wire_bytes_helpers_match_actual_encoded_and_sealed_packets`).
- IPv4 (`28 B`) vs IPv6 (`48 B`) overhead is selected via `StreamTransportHandle::peer_ip_udp_overhead_bytes` (`p2p.rs:408-420`), reading the exact same `self.peer_addrs` map used by `send_packet`.
- Host calls `coord.set_peer_ip_udp_overhead(&peer_key, now, ...)` on `DelayPong` (`stream_host.rs:4315-4320`) before `coord.on_peer_rtt`.
- Viewer `peer_pacer` (`stream_viewer.rs:844`) is a single aggregate token bucket (never calls `on_rtt_sample`, so its `ip_udp_overhead_bytes` field is unused), and all 3 viewer pacing sites (`:1579, :1640, :1987`) pass exact per-destination `wire_bytes_block(len, t.peer_ip_udp_overhead_bytes(&target))` into `try_consume`.
- **Short final blocks are NOT overcharged** in token deduction: all 10 host sites and 3 viewer sites pass actual `chunk.len()`, `end - start`, `g.data.len()`, or `data.len()`. Only `low_rate_pkt_ms` (`p2p_stream.rs:2402`) uses fixed `STREAM_BLOCK_PAYLOAD_BYTES`, which computes a serialization-delay cushion for the LEDBAT queue target (not token deduction).

**Verified Gaps:**
1. **Unpaced primary control/audio sends (pre-existing design):** Primary `AudioBlock` (`stream_host.rs:3788-3805`), `AudioSegmentMeta` (`:3783`), `AudioInitChunk` (`:3778`), primary `InitChunk` (`:2178, :2562, :2891, :3431`), primary `SegmentMeta` (`:2184, :2422, :2568, :2583`), and `PeerCaps` (`:2813, :2823, :4459`) bypass `coord.try_consume_send`. Only audio recovery (`:4643`) and spaced duplicate `SegmentMeta` (`:2244, :2641, :2659`) are paced.
2. **O3-BurstCap (LOW/MEDIUM):** `PerPeerLedbatPacer` initial `tokens_bytes` (`p2p_stream.rs:2329`) and `burst_cap` floor (`:2465`) remain `(STREAM_BLOCK_PAYLOAD_BYTES * 2) as f64 = 2,200 B`. With exact L3 wire sizes (`1,187 B` IPv4, `1,207 B` IPv6), `2,200 B < 2 * 1,187 B (2,374 B)` and `< 2 * 1,207 B (2,414 B)` — allowing only **1** full block burst instead of 2 at low bitrates (`<= ~390 kbps`).

### O1 — Upload Measurement Separation

**Verified Facts (`p2p.rs:195-218, 4407, 4632, 7822, 8188-8189, 22936-22951`, `stream_host.rs:5607-5649, 5702-5733, 6207, 6278, 6315-6317, 6877-6886`):**
- The `120 ms` voice-mirror tick (`p2p.rs:8188-8189`) writes only `voice_handle.stream.est_upload_kbps` and cannot overwrite `measured_upload_kbps`.
- `local_upload_kbps()` prefers `measured_upload_kbps` when `> 0`, falling back to `est_upload_kbps`.
- Voice estimator (`voice_handle.est_upload_kbps`, `compute_relay_stream_cap`, `p2p.rs:2868, 3511, 3588, 8599`) is unchanged.
- All 4 `clear_measured_upload_kbps()` hooks exist: room start `set_sockets` (`p2p.rs:4407`), IPv4 socket rebinds (`p2p.rs:4632, 7822`), and `StreamHostController::stop` (`stream_host.rs:6315-6317`, gated on `had_active`).
- Pre-flight `probe_upload()` survives `start_p2p_stream()`: `start_p2p_stream` calls `self.stop().await` (`:5702`) while `has_active_session` is `false` → `had_active == false` → `measured_upload_kbps` is preserved and read at `:5724`; `has_active_session` becomes `true` only at `:6207`.

**Verified Gap:**
1. **O1-ProbeReplay (MEDIUM — Security/Accounting):** `bound_upload_probe_acked_bytes` (`stream_host.rs:6877-6886`) prevents `u32` overflow and caps cumulative `acked_bytes <= sent_pkts * 1_100` (`35,200 B` for 32 packets). However, `probe_id` is shared across all 32 packets with **no per-`seq` deduplication**, and `acked_pkts = acked_pkts.saturating_add(received_pkts.max(1))` (`:5626`) trusts peer-reported `received_pkts`. A malicious peer receiving a single probe packet can immediately send one forged `UploadProbeAck { probe_id, received_pkts: 32, received_bytes: 35_200 }`, terminating the loop at the `50 ms` floor (`:5640`) and inflating `measured_upload_kbps` up to `35_200 * 8 / 50 = 5,632 kbps`.

### O2 + B3 — `PKT_PEER_CAPS`, Star Unicast, & `AudioOnly`

**Verified Facts (`p2p_stream.rs:99-103, 145, 725-732, 1142-1156, 1504-1518, 2817-2863`, `stream_host.rs:2372-2379, 2591, 2775-2827, 4428-4473`, `stream_viewer.rs:509-521, 845-847, 974, 982-1000, 1136, 1186, 1229, 1313, 1421-1423, 1471-1520, 1945, 1967-1969`):**
- Direct sibling cannot impersonate Host via direct `PeerCaps`: `stream_viewer.rs:1485-1490` masks `STATE_HOST_STAR_UNICAST` strictly to `peer_key == host_lower`, and `:1495-1520` accepts relayed `PeerCaps` strictly from `peer_key == host_lower` masked to `STATE_VIEWER_AUDIO_ONLY`. Host (`stream_host.rs:4440-4442`) masks viewer `PeerCaps` to `STATE_VIEWER_AUDIO_ONLY` and rejects third-party relayed `PeerCaps`.
- Old Host + New Viewer defaults `host_star_unicast()` to `false` (legacy forwarding retained); New Host + Old Viewer relies on old decoders ignoring unknown packet type `0x15`.
- B3 protections verified: `video_host_mask` in `feed_next_seg_if_idle!` excludes `audio_only_requesters` and `low_tier_peers`; all 4 `nack_tick` fallback sites in `stream_viewer.rs` (`:1136, :1186, :1229, :1313`) return `None` when `is_audio`; Host skips video `PullRequest` when peer is in `audio_only_requesters` (`:4467-4473`); sibling viewers filter out `peer_caps.is_audio_only` in proactive forwarding (`:1967-1969`); double epoch reset fix present (`stream_viewer.rs:1421-1423`).

**Verified Real Defects (HIGH / MEDIUM):**
1. **Defect O2-1 (HIGH — Relayed Host `PeerCaps` is broken AND clobbers helper's `PeerCaps` on target viewer):**
   - Host wraps `host_caps_pkt` (`STATE_HOST_STAR_UNICAST`) in `RelayForward { target_slot, origin_slot: 0 }` (`stream_host.rs:2815-2826`).
   - Helper viewer (`stream_viewer.rs:1529-1536`) strips `RelayForward` and sends raw `PeerCaps` to `target_peer`.
   - Target viewer (`stream_viewer.rs:1485-1490`) sees `peer_key == helper_name != host_lower`, masks `STATE_HOST_STAR_UNICAST` to `0`, and upserts `0` under `helper_name` — **clobbering the helper viewer's own `STATE_VIEWER_AUDIO_ONLY` state** while never updating `host_lower`'s `PeerCaps`.
   - In addition, Host sends over `relay_routes` at `:2815` *before* rebuilding `relay_routes` at `:2829-2840` (1-tick stale routes).
2. **Defect O2-2 (HIGH — `STATE_HOST_STAR_UNICAST` suppresses forwarding to Host-unreachable CGNAT/partial-mesh peers):** Detailed in Section 5.
3. **Defect O2-3 (HIGH — Host-propagated viewer `PeerCaps` `origin_slot` misattribution & `host_lower` clobber):**
   - `stream_viewer.rs:1507-1516` resolves `origin_slot` via `t.peer_for_slot(origin_slot)` without verifying `origin_peer != host_lower`.
   - Canonical slots (`set_canonical_peer_slots`, `p2p.rs:264, 5142, 5277, 9334`) clear and renumber alphabetically (`by_peer.clear(); by_slot.clear();`) on participant join/leave. If slots are unsynced or mid-renumbering, Host-propagated `PeerCaps` can misattribute `STATE_VIEWER_AUDIO_ONLY` to an active video viewer OR overwrite `host_lower`'s `STATE_HOST_STAR_UNICAST` to `0`.
4. **Defect O2-4 (MEDIUM — Unused `PeerCapsRegistry::remove`/`clear`):** Disconnect/reconnect within `8_000 ms` retains stale `PeerCaps`.
5. **Defect B3-1 (MEDIUM — Two Host `in_healthy_swarm` checks still use `transport.reachable_peers_mask()`):**
   - `stream_host.rs:4085-4090` (`SwarmAdvert` seed recovery) and `stream_host.rs:4211-4212` (`SwarmStatus` urgent-seek / isolated resync) do not exclude `audio_only_requesters` or `low_tier_peers`, diverging from `feed_next_seg_if_idle!`.
6. **Unresolved CGNAT `AudioOnlyRequest` impact (documented limitation):**
   - Direct `AudioOnlyRequest` (`stream_viewer.rs:503, 1005`) fails silently when the Host is unreachable directly. Host never adds the peer to `audio_only_requesters` or spawns the audio branch, yet still relays full video via `relay_routes` (which the viewer drops at `stream_viewer.rs:1938` because `audio_only_mode == true`) — causing wasted Host + helper video upload and **zero audio playback** for the CGNAT `AudioOnly` viewer.

---

## 3. E2E Timing Contradiction and Root Cause

Investigated: `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e` ([stream_e2e.rs:1754-1964](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_e2e.rs)).

1. **What does the 40-second deadline measure?**  
   [stream_e2e.rs:1898-1904](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_e2e.rs) starts `vb_deadline = now + 40s` **after** Viewer A completes `va_buf` wait (`:1882-1890`) **and** finishes `run_mpv_weak_net_probe` (`:1894`, playing `10.0 s` of video). It measures how long *after Viewer A finishes* Viewer B has to reach `buffered_segment_count() >= 3`.

2. **What is the reference timestamp for `45,747 ms`?**  
   [stream_viewer.rs:841-842, 2016-2019](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_viewer.rs): `t0 = Instant::now()` created at `vb_ctrl.start_p2p_viewer(...)` (`stream_e2e.rs:1877`), **not** the start of `vb_deadline`. Because Viewer A takes `~6.7 s` (`va_buf_ms = 6,664 ms`) + `~11-13 s` (10.01 s playback probe) = `~18-20 s` before `vb_deadline` starts, the `40 s` post-A deadline actually expires at `~58-60 s` after `vb_ctrl.start_p2p_viewer`. Thus `45,747 ms` (`seg=0`) + `~6-7 s` (`seg=1..2` at 80k) ≈ `52-53 s` total (`~33 s` into the `40 s` post-A window) is **mathematically consistent** with the `55.44 s` standalone runtime (which also includes `~2-3 s` for `make_24s_test_mkv`).

3. **Which assertion failed in the batch run?**
   - **Original PR1 batch run (`task-483.log`, prior session):** `6 passed; 1 failed` (`153.80 s`). The exact panic line was **not recorded** because the command filtered stdout through `Select-String -Pattern 'test result:|FAILED|error\['`.
   - **Fresh unfiltered batch run in this audit (`task-581`):** **`5 passed; 2 failed`** (`156.93 s`). Both failures were **Viewer A rebuffering**, NOT Viewer B's `40 s` deadline (though Viewer B also had `segs=0` in `mixed_speed`):
     - `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e` panicked at `src-tauri/src/stream_e2e.rs:1938:5`: `Viewer A must not starve due to slow Viewer B (got 3187ms across 3 events)` (`[E2E MIXED-B] init=true, fwd_sent=1236, fwd_dropped=193 (15.6%), segs=0, have_bm=00000000`).
     - `regression_dual_tier_simulcast_keeps_fast_viewer_hd_while_slow_viewer_stays_smooth_live_e2e` panicked at `src-tauri/src/stream_e2e.rs:2314:5`: `Viewer A must not starve (got 1068ms across 1 events)` (Viewer A `1,200k` link, `2.3%` drop, `dual_tier_active=true`, ABR dropped `750k -> 420k`).

4. **Why did the standalone run (`task-490`, prior session) pass?**  
   In `task-490`, Dual-Tier Simulcast did **not** trigger; Host adapted directly `750k/720p -> 80k/240p` at `handoff_seg=1`, keeping Viewer A at `0` rebuffers (`max_time=10.01s`) and letting Viewer B finish `3` segments (`seg=0` at `45,747 ms`). In `task-581`, Dual-Tier Simulcast **did** trigger (`Dual-Tier Simulcast started (epoch=1, start_seg=0, low=80k/240p)`), spawning a second concurrent FFmpeg encoder and shifting main-tier ABR (`750k -> 180k -> 80k`), causing Viewer A to rebuffer `3,187 ms` across 3 events and Viewer B to complete `0` segments.

5. **Sensitivity to CPU contention or execution order?**  
   All 7 `stream_e2e` tests serialize on `LIVE_E2E_SERIAL.lock().await` (`stream_e2e.rs:40`), so they do not overlap inside the test binary, **but** lock acquisition order is non-deterministic and the tests depend on real-time FFmpeg/NVENC/mpv scheduling and `tokio::time::sleep_until` jitter (`spawn_weak_net_proxy`). Non-deterministic timing around the Dual-Tier vs single-tier ABR threshold causes completely different encoder regimes. Also note `spawn_weak_net_proxy` already accounts for `n + 28` L3 bytes (`stream_e2e.rs:1357`), so O3's exact `+87 B` wire accounting and unchanged `2,200 B` `burst_cap` floor tighten low-rate pacing margins. **Unverified:** Without a pre-PR1 multi-run baseline, we cannot isolate how much of the `5/7` batch failure rate is PR1-induced versus pre-existing.

6. **Does the standalone rerun validate the same acceptance condition?**  
   It runs the identical assertions, **but** because the test exhibited non-deterministic Dual-Tier branching and failed in **2 out of 2** full-batch runs (`task-483` and `task-581`), a single standalone pass does **not** clear the batch failure or demonstrate stability.

---

## 4. Mixed-Version Coverage Matrix

`epilod-core::p2p_stream::tests::peer_caps_roundtrip_version_check_and_stale_expiration` tests only wire codec roundtrip, version rejection, and standalone `PeerCapsRegistry` struct methods — it does **not** provide mixed-version protocol or E2E coverage.

| Scenario | Current Test Coverage | Verdict | Feasible in Single-PC Local Harness? |
|---|---|---|---|
| Old Host + New Viewer | None (only `PeerCapsRegistry` unit default) | **Unverified** | Yes (mock Host socket omitting `PKT_PEER_CAPS`) |
| New Host + Old Viewer | None | **Unverified** | Yes (mock Viewer ignoring `0x15`) |
| Old Host + New Viewer in partial mesh | None | **Unverified** | Yes (3 loopback sockets, asymmetric `peer_addrs`) |
| New Host + New Viewer with `AudioOnly` | None (live `stream_e2e` tests AudioOnly in single-viewer only) | **Unverified** | Yes (`StreamHostController` + 2 `StreamViewerController`s) |
| Stale `PeerCaps` after disconnect & reconnect | None (`PeerCapsRegistry::remove`/`clear` unused) | **Broken / Unverified** | Yes (disconnect + reconnect within `8 s`) |
| Host session replacement with old `PeerCaps` in flight | None (code checks `psid != sid_bytes`, untested) | **Code-Reviewed Only** | Yes (inject stale `session_id` `PeerCaps`) |

---

## 5. Host Star-Unicast Safety Assessment

**Core Architectural Flaw (Verified Fact):**  
Host computes `use_swarm_now` (`stream_host.rs:2795-2796`) solely from `video_mask_tick` (the Host's **direct** video peers), whereas Viewer (`stream_viewer.rs:1945`) gates proactive forwarding globally:
```rust
&& !peer_caps.host_star_unicast(&host_lower, now, 8_000)
```
ignoring whether the Host can actually reach each target sibling peer.

### Lifecycle Trace

| Transition | Observed Behavior | Safety Risk |
|---|---|---|
| Host enters star mode | Emits `STATE_HOST_STAR_UNICAST` to direct peers & (brokenly via raw unwrap) to `relay_routes`. | **HIGH:** Suppresses proactive forwarding to Host-unreachable peers. |
| Host exits star mode | Emits `state_bits = 0`; if packet is dropped, Viewer stays suppressed up to `2,000 ms` (next refresh) or `8,000 ms` (TTL). | **MEDIUM:** Temporary NACK-only recovery window while Host stripes blocks once. |
| Host loses reachability to B (A still reaches B) | `use_swarm_now` may flip `false` → emits `STATE_HOST_STAR_UNICAST` → A stops proactively pushing to B. | **HIGH:** Eliminates A→B path when Host needs it most. |
| Host gains reachability to B | Re-evaluates `use_swarm_now` on next `ping_tick` (`1 s`). | Safe once `state_bits = 0` arrives. |
| Viewer misses `PeerCaps` refresh | Retains last state until `8,000 ms` TTL, then defaults to `false` (legacy forwarding). | Safe fallback on total loss; up to `2-8 s` stale state on transient loss. |
| Viewer reconnects | Retains prior `peer_caps` entries until `8,000 ms` TTL or new packet (because `remove`/`clear` unused). | **MEDIUM:** Brief stale state on reconnect. |
| Partial-mesh forwarding continues | Broken for Host-unreachable siblings whenever `use_swarm_now == false`. | **HIGH:** See concrete topologies below. |

### Concrete Failure Topologies (Verified From Code)

1. **`Host <-> A <-> B` (B behind CGNAT; Host cannot reach B):** `video_peer_count == 1` → `use_swarm_now = false` → Host sends `STATE_HOST_STAR_UNICAST` to A → A suppresses proactive forwarding to B.
2. **`Host <-> A`, `Host <-> B`, `A <-> C` (no `A <-> B`, Host cannot reach C):** `has_healthy_mesh({A, B}) == false` → `use_swarm_now = false` → Host sends `STATE_HOST_STAR_UNICAST` to A → A suppresses proactive forwarding to Host-unreachable C.
3. **Host loses direct link to B while A still reaches B:** Same suppression triggers on A immediately when Host switches to star mode.

*(Read-only note — no edits made:)* A safe gate would suppress proactive forwarding from Viewer to target `p` only when `host_star_unicast` is true **and** the Host's latest `SwarmAdvert` confirms Host directly reaches `p`.

---

## 6. Newly Discovered Regressions / Defects

| ID | Severity | Location | Summary |
|---|---|---|---|
| **O2-1** | **HIGH** | `stream_host.rs:2815-2826`, `stream_viewer.rs:1485-1490, 1529-1536` | Relayed Host `PeerCaps` is unwrapped by helper and re-sent raw; target masks out `HOST_STAR_UNICAST` and overwrites helper's `VIEWER_AUDIO_ONLY` state with `0`. Also uses 1-tick stale `relay_routes`. |
| **O2-2** | **HIGH** | `stream_host.rs:2795-2796`, `stream_viewer.rs:1945` | `STATE_HOST_STAR_UNICAST` suppresses proactive forwarding globally, including to Host-unreachable CGNAT / partial-mesh siblings. |
| **O2-3** | **HIGH** | `stream_viewer.rs:1507-1516`, `p2p.rs:264, 9334` | Host-propagated viewer `PeerCaps` trusts `origin_slot` without checking `origin_peer != host_lower`; canonical slot renumbering on join/leave can misattribute `VIEWER_AUDIO_ONLY` or clobber `host_lower`. |
| **B3-1** | **MEDIUM** | `stream_host.rs:4085-4090, 4211-4212` | Two Host `in_healthy_swarm` checks still use `transport.reachable_peers_mask()` instead of `video_host_mask`. |
| **O2-4** | **MEDIUM** | `p2p_stream.rs:2830-2836` | `PeerCapsRegistry::remove`/`clear` have zero callers; stale entries survive disconnect/reconnect up to `8_000 ms`. |
| **O4-Test** | **MEDIUM** | `p2p_stream.rs:5050-5121` | `fec_immediate_recovery_succeeds_when_pending_buffer_is_at_exact_cap` tests `insert_block` cascade, not `insert_fec_block` immediate recovery at cap. |
| **O1-ProbeReplay** | **MEDIUM** | `stream_host.rs:5607-5642, 6877-6886` | `UploadProbeAck` lacks per-`seq` dedup and trusts peer-reported `received_pkts`; single forged ACK can report `35,200 B` at `50 ms` floor (`5,632 kbps`). |
| **O3-BurstCap** | **LOW/MED** | `p2p_stream.rs:2329, 2465` | `2,200 B` initial token / burst floor `< 2 * 1,187 B` (IPv4) / `< 2 * 1,207 B` (IPv6), allowing only 1 full block burst at low bitrates. |
| **E2E-Batch** | **HIGH** | `stream_e2e.rs:1938, 2314` | Unfiltered batch run `task-581` failed **2/7** tests (`regression_mixed_speed` and `regression_dual_tier`), both on Viewer A rebuffering under Dual-Tier Simulcast. |

---

## 7. Exact Commands and Test Results Actually Executed

### Commands Executed in This Verification Pass

| Command | Exit | Result |
|---|---|---|
| `git status --short` | `0` | Only 4 modified Rust files + 9 pre-existing dirty `src/` UI files + 6 `docs/qa/` reports |
| `git diff -- crates/epilod-core/src/p2p_stream.rs` / `src-tauri/src/stream_host.rs` / `src-tauri/src/stream_viewer.rs` | `0` | Full PR1 diff inspected |
| `cargo check -p epilod-core --no-default-features` | `0` | Clean (`2.65 s`) |
| `cargo test -p epilod-core --quiet` | `0` | **`304 passed; 0 failed`** (`3.57 s`) + `epilod_voice_lab`: **`1 passed; 0 failed`** (`0.19 s`) |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib stream_host::tests --quiet` | `0` | **`36 passed; 0 failed`** (`1.13 s`) |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib stream_viewer::tests --quiet` | `0` | **`7 passed; 0 failed`** (`0.45 s`) |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib p2p::tests::measured_upload_kbps --quiet` | `0` | **`1 passed; 0 failed`** (`0.00 s`) |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib stream_e2e` (`task-581`, unfiltered) | `1` | **`5 passed; 2 failed; 0 ignored`** (`156.93 s`): FAILED `regression_dual_tier_simulcast_keeps_fast_viewer_hd_while_slow_viewer_stays_smooth_live_e2e` (`stream_e2e.rs:2314:5`: `1068ms across 1 events`) and `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e` (`stream_e2e.rs:1938:5`: `3187ms across 3 events`, Viewer B `segs=0`). |

### Prior-Session Logs Inspected From Disk (Not Re-Run Here)

- `task-483.log`: `stream_e2e` batch `6 passed; 1 failed` (`153.80 s`, `Select-String` dropped panic details).
- `task-490.log`: standalone `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e -- --nocapture` → `1 passed; 0 failed` (`55.44 s`, Viewer B `seg=0` at `45,747 ms`).
- `task-499.log`: `src-tauri` `voice` tests → `46 passed; 0 failed; 2 ignored` (`37.10 s`, exit `0`).

---

## 8. Remaining Limitations

- Viewer-side upload probing remains unimplemented (out of scope for PR1).
- CGNAT `AudioOnlyRequest` still has no relay path (out of scope for PR1).
- No OS network-interface-change event beyond existing `set_sockets` / `set_sock_v4` rebinds.
- Primary `AudioBlock`, `AudioSegmentMeta`, `AudioInitChunk`, `InitChunk`, `SegmentMeta`, and `PeerCaps` remain unpaced.
- `stream_soak`, real-WAN, IPv6-only live, and mixed-version E2E harness runs were not executed.
- No pre-PR1 multi-run baseline exists to separate PR1 impact from pre-existing `stream_e2e` Dual-Tier timing flakiness.

---

## 9. Final Verdict

**FAIL**

PR1 cannot be signed off in its current state due to:
1. **Three HIGH-severity protocol/correctness defects in O2** (`O2-1` relayed Host `PeerCaps` clobbering helper `VIEWER_AUDIO_ONLY` state, `O2-2` global `STATE_HOST_STAR_UNICAST` suppressing forwarding to Host-unreachable CGNAT/partial-mesh siblings, and `O2-3` unguarded `origin_slot` misattribution / `host_lower` clobber on canonical slot renumbering).
2. **Two un-updated Host `reachable_peers_mask()` checks** (`B3-1`), **unused `PeerCapsRegistry::remove`/`clear`** (`O2-4`), and a **missing per-`seq` bound / trusted `received_pkts`** in `UploadProbeAck` (`O1-ProbeReplay`).
3. **Inaccurate claims in the prior PR1 report** (including `fec_immediate_recovery_succeeds_when_pending_buffer_is_at_exact_cap` not testing `insert_fec_block` at cap, and the unverified batch failure attribution).
4. **Unfiltered `stream_e2e` batch failure (`5 passed; 2 failed`)** in `task-581`, where both multi-viewer tests failed on Viewer A rebuffering under Dual-Tier Simulcast.

No source code or tests were modified during this verification pass.
