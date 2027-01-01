# O8-C Phase 1.8: Relay-Target `RelayForward(Block)` Isolation Fix

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Verdict:** **`PASS`** *(P1 relay-target gap closed at both enqueue and final send boundaries; single-PC scope limitations noted below)*

*(AV1 remains strictly opt-in and dormant by default; zero files staged or committed.)*

---

## 1. Root Cause & Exact Code Locations

The Phase 1.7 independent audit identified a real **P1** gap in `src-tauri/src/stream_host.rs`:
1. **Relay-only feed block enqueue (`L3515–3538`):** While `RelayForward(SegmentMeta)` was guarded with `is_relay_route_av1_blocked(...)`, the `normal_queue.push_back` loop for `RelayForward(Block)` did **not** check the destination `target_slot`.
2. **Healthy-mesh `spaced_dup_after` relay meta enqueue (`L3741–3755`):** Did not check `is_relay_route_av1_blocked(...)` before pushing `RelayForward(SegmentMeta)` to `normal_queue`.
3. **Queue drain send boundary (`L3896–3954`):** Only checked `!av1_blocked_peers.contains(peer)` where `peer` is `item.peer` (`helper_name`), **not** the resolved inner `RelayForward.target_slot`.

---

## 2. Exact Production Changes (`src-tauri/src/stream_host.rs`)

1. **Added pure helper `is_queued_item_av1_blocked(...)`:**
   - Returns `false` (allow) whenever `is_av1_active == false`.
   - For `StreamPacket::RelayForward { target_slot, .. }`: resolves `target_slot` via `transport.peer_for_slot(slot)` and delegates to `is_relay_route_av1_blocked(...)` — failing closed if either the helper or resolved target lacks fresh `CAP_VIEWER_AV1`, or if `target_slot` cannot be resolved.
   - For direct `Block` / `FecBlock` / other packets: delegates to `is_peer_av1_blocked(true, item_peer, ...)`.
2. **Guarded relay-only `RelayForward(Block)` enqueue** with `is_relay_route_av1_blocked(...)`.
3. **Guarded healthy-mesh `spaced_dup_after` `RelayForward(SegmentMeta)` enqueue** with `is_relay_route_av1_blocked(...)`.
4. **Guarded final send boundary in the queue drain loop** immediately before `transport.send_packet(&item.peer, &item.pkt).await`: calls `is_queued_item_av1_blocked(...)` using live `is_av1_active.load(Ordering::Acquire)`, live `transport.peer_for_slot(slot)`, and live `peer_caps` at `now_tick` — so even an item enqueued before a target became incompatible (or before its slot mapping changed) is dropped without sending or incrementing TX counters.

---

## 3. Before vs. After Relay Behavior

| Scenario (AV1 Active) | Before Phase 1.8 | After Phase 1.8 |
| --- | --- | --- |
| AV1 helper → AV1 target | Allowed | **Allowed** |
| AV1 helper → non-AV1 target (`RelayForward(Block)`) | Enqueued **and** drained (only meta/init blocked) | **Blocked at enqueue AND drain** |
| AV1 helper → unknown/unresolved `target_slot` | Enqueued **and** drained | **Fail-closed at enqueue AND drain** |
| Target becomes non-AV1 **after** enqueue | Drained via AV1 helper | **Dropped at drain send boundary** |
| Stale helper (`8_001ms`) → AV1 target | Blocked for meta/init, leaked at drain | **Blocked at enqueue AND drain** |
| Non-AV1 active stream (`is_av1_active == false`) | Allowed | **Allowed (unchanged)** |

---

## 4. Disposition of Every Phase 1.7 Finding

| Phase 1.7 ID | Item | Disposition |
| --- | --- | --- |
| **P1** | `RelayForward(Block)` enqueue & drain checked `helper_name` instead of `target_slot` | **FIXED** via enqueue guards + `is_queued_item_av1_blocked` at drain send boundary; covered by deterministic unit test `o8c_phase1_8_queued_relay_target_isolation_and_boundaries` |
| **P2** | `av1_blocked_peers` snapshotted once before `while sent_this_tick < 24` | **MITIGATED**: final send boundary now re-checks live `is_av1_active` + `peer_caps` + `transport.peer_for_slot(slot)` per popped item |
| **P2** | Phase C test didn't explicitly assert `charlie_new_ep_inits > 0`, `charlie_new_ep_metas > 0`, or compatible `viewer1` buffered continuity after fallback | **FIXED** in `src-tauri/src/stream_e2e.rs` (explicit assertions added and passing) |
| **P2** | `set_av1_decode_supported(true)` clears `VIEWER_AV1_WITHDRAWN` | **DOCUMENTED (unchanged by design)**: no production caller passes `true` after withdrawal; `apply_av1_probe_result_with_flags` (`L3989–3997`) prevents any late probe result from undoing an explicit withdrawal |
| **P2** | Missing exact `8_000ms` / `8_001ms` freshness boundary and stale-helper unit tests | **FIXED** in `o8c_phase1_8_queued_relay_target_isolation_and_boundaries` |
| **P2** | No live multi-hop relay-topology E2E test | **LIMITATION (documented)**: current single-PC harness tests star-topology UDP peers; relay-target isolation is proven deterministically via the production `is_queued_item_av1_blocked` + `is_relay_route_av1_blocked` helpers rather than a synthetic/faked relay E2E |

---

## 5. Verification Evidence

- `cargo test -p epilod-party --lib o8c_phase1_ -- --nocapture --test-threads=1` — **`RC=0`**, **8 passed; 0 failed** (`19.38s`):
  - `o8c_phase1_4_live_av1_smart_remux_media_seek_and_eof` — **ok** (`epoch=1`, `av01=true`, `av1C=true`, `Opus=true`, 3/3 `.m4s`, `mpv` AV1+Opus, seek `3.0s` → `5.965s`, `eof_seen=true`, `decode_errs=0`)
  - `o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back` — **ok** (`charlie_av1_init_chunks=0`, `charlie_av1_adverts=0`, `charlie_ep1_metas=0`, `charlie_ep1_blocks=0`, `charlie_new_ep_inits=4`, `charlie_new_ep_metas=2`, `INIT-AFTER: epoch=2 bytes=1336 av01=false av1C=false hevc=true h264=false`, `viewer1` buffered in epoch 2)
  - `o8c_phase1_5_av1_smart_remux_harness_coordination_and_fail_closed` — **ok** (`Case 1: remux/is_av1_active=true`, `Case 2: transcode`, `Case 3: transcode elapsed_ms=1039`)
  - `o8c_phase1_8_queued_relay_target_isolation_and_boundaries` — **ok** (8 sub-cases: AV1→AV1, AV1→non-AV1, AV1→unknown slot, `8_000ms`/`8_001ms` boundary, stale helper→AV1, non-AV1 active passthrough, post-enqueue downgrade, direct `Block`)
  - `o8c_phase1_6_av1_peer_and_relay_isolation_helper_works` — **ok**
  - `o8c_phase1_3_bounded_capability_wait_handles_late_caps_cancel_and_races` — **ok**
  - `o8c_phase1_1_runtime_gate_queries_authoritative_registry_and_fails_closed` — **ok**
  - `o8c_phase1_av1_smart_remux_capability_gate_and_fallback_work` — **ok**
- `cargo test -p epilod-party --lib o16b -- --nocapture` — **`RC=0`**, **5 passed; 0 failed** (`0.40s`; bundled probe `ok=true`, `403ms`)
- `cargo check -p epilod-core -p epilod-party --tests` — **`RC=0`** (4 pre-existing dead-code warnings only)
- `git -c core.whitespace=cr-at-eol diff --check -- src-tauri/src/stream_host.rs src-tauri/src/stream_viewer.rs src-tauri/src/stream_e2e.rs` — **`RC=0`**

---

## 6. Remaining Limitations & Constraints
- Single-PC loopback testing only; no second physical device, `epilod-qa` account, or WAN multi-hop relay claim.
- No live multi-hop relay E2E test (covered deterministically by unit/send-boundary tests).
- AV1 remains opt-in and dormant by default; no 10-bit SDR, HDR10, or HLG enabled.
- No changes to O16a, O16b, ABR, FEC, TURN, Worker, or unrelated systems.
- No staging, commits, push, deploy, release, reset, clean, stash, checkout, or discard performed. All existing reports and unrelated dirty/untracked files preserved untouched.
