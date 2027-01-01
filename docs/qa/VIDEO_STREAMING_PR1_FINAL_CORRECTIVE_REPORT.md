# Epilod Party — PR1 Final Corrective Pass Report

**Date:** 2026-12-29  
**Predecessor Verification:** [VIDEO_STREAMING_PR1_REMEDIATION_INDEPENDENT_VERIFICATION.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/VIDEO_STREAMING_PR1_REMEDIATION_INDEPENDENT_VERIFICATION.md) (`FAIL`)  
**Final Verdict:** **FAIL** *(all 4 implementation/unit defects — `SLOT-RENUMBER-SUPPRESS`, `LIFECYCLE-OVERFLOW`, `LEDBAT-V6-INIT-BURST`, `REGISTRY-NON-DET-EVICT` — are fixed and unit-verified; however, the 3 consecutive unfiltered `stream_e2e` runs failed **3/3** (`4/7`, `6/7`, `6/7`), so E2E stability is **NOT** verified and the verdict remains `FAIL` per the required acceptance criteria).*

> No commits, branches, pushes, deployments, secret changes, dependency updates, release publications, or Cloudflare Worker edits were made. All pre-existing dirty frontend files were preserved untouched.

---

## 1. Exact Source Files Changed

Only the **4 PR1 Rust source files** were modified in this corrective pass (plus prior PR1 changes):

| File | Summary of Changes in Final Corrective Pass |
|---|---|
| [p2p_stream.rs](file:///d:/My%20Projects/Applications/Epilod-Party/crates/epilod-core/src/p2p_stream.rs) | `PerPeerLedbatPacer::new_with_overhead`, `overhead_reconciled`, bounded `set_ip_udp_overhead_bytes` `+40 B` delta top-up, `HostUplinkCoordinator::ensure_peer_with_overhead` & `try_consume_send_with_overhead`, `SwarmScheduler::clear_all_reachability_masks`, deterministic `PeerCapsRegistry::upsert_with_active` (`(ts, peer_key)` tie-break, prefers inactive peers), 3 new unit tests |
| [p2p.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/p2p.rs) | `PeerLifecycleDrain { overflowed, peers }`, cursor-gap overflow detection in `drain_peer_lifecycle_events_since`, `slot_topology_gen: AtomicU64` bumped in `set_canonical_peer_slots` only when mapping changes, 2 new unit tests |
| [stream_host.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs) | `drain_peer_caps_lifecycle!` clears `peer_caps` on overflow, all 4 `pace_tick` `pop_next_ready` sites use `coord.try_consume_send_with_overhead(...)`, Dual-Tier exit/teardown clears/rewinds `prev_lp` only when `low_tier_switched_peers` actually switched it |
| [stream_viewer.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_viewer.rs) | `last_slot_topo_gen` / `host_advert_topo_gen` tracking, `sync_slot_topology!` macro clearing cached reachability masks on topology change, `drain_peer_caps_lifecycle!` clearing `peer_caps` on overflow, fail-open `host_slot = None` when `host_advert_topo_gen != Some(last_slot_topo_gen)` |

---

## 2. Root Cause of Each Defect

1. **`SLOT-RENUMBER-SUPPRESS` (P0):** `set_canonical_peer_slots` (`p2p.rs`) clears and renumbers peers alphabetically on join/leave. Cached Host `SwarmAdvert.reachable_peers_mask` bits on the Viewer were still interpreted under the *new* slot numbers until the next Host advert (`~1 s`), allowing a shifted slot to inherit another peer's reachability bit and falsely suppress proactive forwarding.
2. **`LIFECYCLE-OVERFLOW` (P1):** `peer_lifecycle_events` retains at most `128` entries. `drain_peer_lifecycle_events_since` skipped evicted entries silently without signaling that the consumer cursor fell behind `oldest_seq`.
3. **`LEDBAT-V6-INIT-BURST` (P1):** `PerPeerLedbatPacer::new()` hardcoded initial `tokens_bytes` to `2 * 1,187 = 2,374 B` (IPv4), `40 B` short of two full IPv6 wire blocks (`2 * 1,207 = 2,414 B`). Even after `DelayPong` called `set_ip_udp_overhead_bytes(48)`, initial tokens were not reconciled.
4. **`REGISTRY-NON-DET-EVICT` (P2):** `PeerCapsRegistry::upsert` used `HashMap::iter().min_by_key(ts)`, whose tie-breaking order depends on randomized SipHash iteration order.
5. **`E2E-Flaky` (P0):** Multi-viewer tests under Dual-Tier Simulcast + ABR experienced both Viewer A rebuffering (`504–1,037 ms` vs `<= 600 ms` limit) and a recurring Viewer B stall (`fwd_sent = 1,160–1,171`, `~14%` drops, **`segs=0`**).

---

## 3. Implementation Details

- **`SLOT-RENUMBER-SUPPRESS`:**
  - `StreamTransportHandle::set_canonical_peer_slots` compares `*by_peer != new_by_peer` and increments `slot_topology_gen` whenever the mapping changes.
  - Viewer runs `sync_slot_topology!` on `advert_tick`, inbound packet handling, and right before proactive forwarding: on mismatch, it calls `sched.clear_all_reachability_masks()` and clears `host_advert_topo_gen = None`.
  - Host `SwarmAdvert` stamps `host_advert_topo_gen = Some(last_slot_topo_gen)`. Proactive forwarding passes `host_slot = None` (fails open — continues forwarding) whenever `host_advert_topo_gen != Some(last_slot_topo_gen)`.
- **`LIFECYCLE-OVERFLOW`:**
  - `drain_peer_lifecycle_events_since` returns `PeerLifecycleDrain { overflowed, peers }`, setting `overflowed = true` whenever `events.front().0 > cursor.saturating_add(1)`, and advances `*cursor` to the newest retained `seq`.
  - Both Host and Viewer call `peer_caps.clear()` on `overflowed == true`, or `peer_caps.remove(&gone)` otherwise.
- **`LEDBAT-V6-INIT-BURST`:**
  - Added `PerPeerLedbatPacer::new_with_overhead` initializing `tokens_bytes` to `2 * wire_bytes_block(1_100, oh)` (`2,374 B` IPv4, `2,414 B` IPv6).
  - `set_ip_udp_overhead_bytes` reconciles `tokens_bytes` upward by the bounded 2-block delta (max `+40 B`, capped at `new_2blk`) when transitioning from default/IPv4 to IPv6.
  - Host `pace_tick` uses `coord.try_consume_send_with_overhead(peer, now_tick, bytes, transport.peer_ip_udp_overhead_bytes(peer))` at all 4 `pop_next_ready` sites so IPv6 peers get `2,414 B` immediately even before the first `DelayPong`.
- **`REGISTRY-NON-DET-EVICT`:**
  - `PeerCapsRegistry::upsert_with_active` evicts deterministically by `(timestamp, peer_key)` ascending, preferring inactive peers outside `active_peers`. `upsert` delegates to the same deterministic comparator.

---

## 4. Slot-Renumbering Regression Coverage

Verified by:
- `p2p::tests::canonical_slot_topology_gen_increments_only_on_mapping_change` (**PASS**): confirms generation increments on join/leave shifts and stays unchanged on identical re-assignments.
- `epilod_core::p2p_stream::tests::slot_renumber_invalidates_cached_reachability_masks_and_fails_open` (**PASS**): covers peer join shift, peer leave shift, Host unreachable after shift, Host reachable after fresh advert, repeated topology changes, and advert before topology update (`host_slot = None`).

---

## 5. Lifecycle Overflow Coverage

Verified by `p2p::tests::peer_lifecycle_events_detect_overflow_and_preserve_subsequent_events` (**PASS**):
- Exactly `128` events → `overflowed == false`, all `128` drained.
- `129` events → `overflowed == true`, newest `128` retained, cursor advanced safely.
- `350` events burst → `overflowed == true`, cursor catches up to `burst_349`.
- Subsequent event (`after_overflow`) after overflow → `overflowed == false`, delivered cleanly.
- Independent second consumer cursor detects overflow and catches up independently.

---

## 6. IPv4 / IPv6 Initial Burst Measurements

Verified by `epilod_core::p2p_stream::tests::ledbat_initial_burst_ipv4_ipv6_pre_pong_and_voice_reserve` (**PASS**):
- **IPv4 full block:** `1,187 B` → initial `tokens_bytes = 2,374.0 B` → **2 blocks sent immediately at `t = 0`**, `0.0 B` remaining, 3rd blocked.
- **IPv6 full block (before first `DelayPong`):** `1,207 B` → initial `tokens_bytes = 2,414.0 B` via `try_consume_send_with_overhead` → **2 blocks sent immediately at `t = 0`**, `0.0 B` remaining, 3rd blocked.
- **Default (`28 B`) → IPv6 (`48 B`) transition:** tops up `2,374.0 B → 2,414.0 B` (`+40.0 B` exact, bounded).
- **IPv4 → IPv6 mid-stream transition:** after consuming `1,187 B` (`1,187.0 B` left), reconciling adds `+40.0 B` → `1,227.0 B`; sending `1,207 B` leaves `20.0 B`.
- **Voice reserve:** `STREAM_VOICE_RESERVE_KBPS = 48.0` remains subtracted from `global_cap_kbps` whenever `voice_active == true`.

---

## 7. Deterministic Registry Eviction Results

Verified by `epilod_core::p2p_stream::tests::peer_caps_registry_eviction_is_deterministic_and_preserves_active_peers` (**PASS**):
- `16` active peers + `16` stale peers at identical timestamp `1_000` (cap `32`).
- Inserting `new_00` (`1_001`) and `new_01` (`1_002`) deterministically evicts `stale_00` then `stale_01`; all `16` active peers remain intact.
- Remove + re-register clears old `STATE_VIEWER_AUDIO_ONLY` state cleanly.
- Inserting keys in forward vs reverse order at identical timestamp `500` evicts the exact same key (`peer_00`).

---

## 8. E2E Root-Cause Investigation

In addition to fixing the unconditional Dual-Tier queue-discard/rewind on `low_tier_peers` exit when `!low_tier_switched_peers.contains(prev_lp)`, we ran 3 consecutive unfiltered `stream_e2e` batches (`task-801`, full logs preserved in scratch dir). Key findings:

1. **Viewer B `segs=0` stall after `~1,160–1,171` forwarded packets (`~14%` drops):**
   - Occurred in **Run 1 (`DUAL-TIER-B`: `fwd_sent=1171, fwd_dropped=171 (14.6%), segs=0`)**, **Run 1 (`MIXED-B`: `segs=0`)**, and **Run 3 (`MIXED-B`: `fwd_sent=1160, fwd_dropped=162 (14.0%), segs=0, have_bm=00000000`)**.
   - `1,160` packets is `~3.4×` the byte size of `seg=0` (`~343 KB`), yet `VB` never completed even `seg=0`. This strongly points to a **still-unresolved interaction between `Dual-Tier` start/teardown, `seg=0` retransmission/tail recovery, and `low_tier_switched_peers` / `peer_next_seg`**, NOT merely FFmpeg CPU load.
2. **Viewer A rebuffering (`917 ms` Run 1, `1,037 ms` Run 2) in `regression_dual_tier`:**
   - Dual-Tier spawns a second concurrent `HevcNvenc` encoder while Main-Tier also restarts for `ABR 750k -> 420k` at `handoff_seg=3` (`9.01 s`). In Run 1, Main-Tier also upgraded `420k -> 1450k -> 2400k` after `handoff_seg=3`.
3. **Run 1 `regression_egyptian_adsl_weak_net_zero_stall_live_e2e` (`4,362 ms` rebuffer across 4 events):**
   - Passed in Runs 2 and 3 (`0 ms` rebuffer); indicates occasional single-viewer weak-net ABR/NVENC contention during Run 1 (`197.05 s` total batch duration vs `126–152 s` in Runs 2–3).

---

## 9. Three Complete Unfiltered `stream_e2e` Batch Results

Executed sequentially via PowerShell loop (`cargo test --manifest-path src-tauri/Cargo.toml --lib stream_e2e -- --nocapture`, no retries, no filtering, no weakened assertions):

| Run | Exit | Result | Duration | Failures & Exact Assertions |
|---|---|---|---|---|
| **Run 1** | `101` | **`4 passed; 3 failed`** | `197.05 s` | `dual_tier` (`stream_e2e.rs:2314:5`: `917ms across 1 events`, `VB segs=0`); `egyptian_adsl` (`stream_e2e.rs:1733:5`: `4362ms across 4 events`); `mixed_speed` (`VB segs=0`). Log: `.../scratch/final_e2e_run_1.log` |
| **Run 2** | `101` | **`6 passed; 1 failed`** | `126.12 s` | `dual_tier` (`stream_e2e.rs:2314:5`: `1037ms across 1 events`, `VB segs=3`). Log: `.../scratch/final_e2e_run_2.log` |
| **Run 3** | `101` | **`6 passed; 1 failed`** | `152.11 s` | `mixed_speed` (`stream_e2e.rs:1948:5`: `Viewer B should receive >= 3 segments without stalling (got 0)`, `fwd_sent=1160, fwd_dropped=162 (14.0%)`). Log: `.../scratch/final_e2e_run_3.log` |

---

## 10. Full Regression Test Results

| Command / Suite | Exit | Result | Duration |
|---|---|---|---|
| `cargo check -p epilod-core --no-default-features` | `0` | Clean | `0.11 s` |
| `cargo test -p epilod-core --quiet` (`task-792`) | `0` | **`311 passed; 0 failed`** (`epilod_voice_lab`: **`1 passed; 0 failed`**) | `4.07 s` + `0.20 s` |
| `src-tauri` `stream_host::tests` (`task-787`) | `0` | **`37 passed; 0 failed`** | `1.28 s` |
| `src-tauri` `stream_viewer::tests` (`task-787`) | `0` | **`8 passed; 0 failed`** | `1.31 s` |
| `src-tauri` `p2p::tests::measured_upload_kbps` (`task-787`) | `0` | **`1 passed; 0 failed`** | `0.00 s` |
| `src-tauri` `p2p::tests::peer_lifecycle` (`task-787`) | `0` | **`2 passed; 0 failed`** | `0.00 s` |
| `src-tauri` `p2p::tests::canonical_slot_topology_gen` (`task-787`) | `0` | **`1 passed; 0 failed`** | `0.00 s` |
| `src-tauri` `voice` regression (`task-801`) | `0` | **`46 passed; 0 failed; 2 ignored`** | `37.04 s` |
| `src-tauri` `stream_e2e` × 3 unfiltered (`task-801`) | `101/101/101` | **`4/7`, `6/7`, `6/7`** | `197.05 / 126.12 / 152.11 s` |

---

## 11. Remaining Limitations

1. **Unresolved `E2E-Flaky` / `Dual-Tier` Viewer B `segs=0` defect** (requires dedicated per-block/per-segment E2E instrumentation in `stream_e2e.rs` and `stream_host.rs` to trace why `1,160–1,171` packets fail to complete `seg=0` under Dual-Tier + ABR).
2. **CGNAT `AudioOnlyRequest` relay path** remains out of scope for PR1.
3. **Viewer-side upload probing** remains out of scope for PR1.
4. **No OS network-interface-change event** beyond existing `set_sockets` / `set_sock_v4` rebinds.
5. **Loopback only:** Tests do not establish real-WAN, symmetric-CGNAT, or IPv6-only interoperability.

---

## 12. Exact Verdict

**FAIL**

All four targeted PR1 correctness/lifecycle/pacing defects are **fixed and unit-verified**:
- `SLOT-RENUMBER-SUPPRESS` (P0): fixed & tested (`canonical_slot_topology_gen` + `slot_renumber_invalidates_cached_reachability_masks_and_fails_open`).
- `LIFECYCLE-OVERFLOW` (P1): fixed & tested (`peer_lifecycle_events_detect_overflow_and_preserve_subsequent_events`).
- `LEDBAT-V6-INIT-BURST` (P1): fixed & tested (`ledbat_initial_burst_ipv4_ipv6_pre_pong_and_voice_reserve`).
- `REGISTRY-NON-DET-EVICT` (P2): fixed & tested (`peer_caps_registry_eviction_is_deterministic_and_preserves_active_peers`).

However, the **three consecutive unfiltered `stream_e2e` runs failed 3/3 (`4/7`, `6/7`, `6/7`)** with reproducible multi-viewer Dual-Tier / `seg=0` stall failures (`fwd_sent=1,160–1,171, segs=0` and Viewer A rebuffers of `917–1,037 ms`). Per the strict acceptance rules, the overall verdict remains **`FAIL`**.

No commits, pushes, deployments, or releases were performed.
