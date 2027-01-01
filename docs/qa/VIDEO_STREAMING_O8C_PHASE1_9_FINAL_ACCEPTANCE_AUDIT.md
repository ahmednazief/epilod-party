# O8-C Phase 1.9: Final Read-Only Acceptance Audit (Post-Phase 1.8)

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Mode:** **STRICT READ-ONLY** (no source, test, configuration, or existing report edits)
**Final Verdict:** **`ACCEPTED WITH LIMITATIONS`**

*(AV1 remains strictly opt-in and dormant by default; zero files staged or committed.)*

---

## 1. Phase 1.7 P1 Closure Verification

The Phase 1.7 P1 finding (`RelayForward(Block)` enqueue and queue drain checked `helper_name` instead of `target_slot`) is **CLOSED** with direct source verification in `src-tauri/src/stream_host.rs`:

1. **Centralized helpers (`L368–434`):**
   - `is_peer_av1_blocked(is_av1_active, peer, peer_caps, now_ms, max_silent_ms)` — direct peers.
   - `is_relay_route_av1_blocked(is_av1_active, helper_name, target_peer, peer_caps, now_ms, max_silent_ms)` — checks both helper and resolved target; fails closed when `target_peer` is `None`.
   - `is_queued_item_av1_blocked(is_av1_active, item_peer, pkt, resolve_slot, peer_caps, now_ms, max_silent_ms)` — resolves `RelayForward.target_slot` at drain time and delegates to `is_relay_route_av1_blocked`; delegates non-relay items to `is_peer_av1_blocked`; immediately returns `false` when `is_av1_active == false`.
2. **Relay-only feed block enqueue (`L3550–3563`):** Checks `is_relay_route_av1_blocked(...)` using live `is_av1_active.load(Ordering::Acquire)`, `transport.peer_for_slot(*target_slot)`, and `peer_caps` before `normal_queue.push_back`.
3. **Healthy-mesh `spaced_dup_after` relay meta enqueue (`L3790–3803`):** Checks `is_relay_route_av1_blocked(...)` before `normal_queue.push_back`.
4. **Queue drain final send boundary (`L4014–4026`):** Immediately before `transport.send_packet(&item.peer, &item.pkt).await`, calls `is_queued_item_av1_blocked(...)` with live `is_av1_active.load(Ordering::Acquire)`, live `transport.peer_for_slot(slot)`, and live `peer_caps` at `now_tick`. A queued `RelayForward(Block)` whose target becomes incompatible (or unresolvable) after enqueue is dropped without sending or incrementing TX counters.
5. **Non-AV1 relay traffic:** When `is_av1_active == false`, all three helpers return `false` immediately — zero impact on non-AV1 streams.

---

## 2. Complete Send-Path Status Matrix

- **All direct AV1-exposing paths protected:** `InitChunk` (`L3163–3208`, `L3614–3649`, `L4152–4181`, `L4886–4904`, `L5563–5594`, `L5738–5791`), `SegmentMeta` (`L3163–3208`, `L3614–3649`, `L5604–5642`, `L5738–5791`, `L5830–5851`, `L6154–6174`, `L6361–6381`), `SwarmAdvert` (`L4152–4181`), and `Block`/`FecBlock` (`L3983–4027`).
- **All relay AV1-exposing paths protected:** `RelayForward(SegmentMeta)` (`L3507–3531`, `L3660–3677`, `L3790–3803`, `L5419–5452`), `RelayForward(InitChunk)` & `RelayForward(SwarmAdvert)` (`L4237–4276`), and `RelayForward(Block)` (`L3550–3563`, `L4014–4026`).
- **Non-AV1 control/audio/telemetry paths unaffected:** `AudioInitChunk`/`AudioSegmentMeta`/`AudioBlock`, `QualityNotice`, `PeerCaps`/`PeerCapsRelay`, `DelayPing`/`DelayPong`, `UploadProbe`/`UploadProbeAck`.
- **Single-owner concurrency:** `spawn_host_p2p_pump` owns `peer_caps`, `normal_queue`, `recovery_queue`, `init_sent_to`, and `epoch_first_meta_sent_to`. `L7365` outside the task sends only `UploadProbe` padding.

---

## 3. Critical Test Review & Initial `RC=101` Explanation

| Test | Type | What It Actually Proves |
| --- | --- | --- |
| `o8c_phase1_4_live_av1_smart_remux_media_seek_and_eof` | **Live single-PC E2E** | Real `PrepareSession`, real bundled `mpv` AV1 decode probe, real encrypted UDP `PeerCaps(CAP_VIEWER_AV1)`, `mode=remux`, `epoch=1`, `av01`/`av1C`/`Opus` `init.mp4` (`1228 B`), 3/3 valid `.m4s` (`moof`/`mdat`), live `mpv.exe` AV1+Opus playback, seek `3.0s` → `5.965s`, clean `eof_seen=true`, `decode_errs=0`. |
| `o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back` | **Live single-PC E2E (star topology)** | Active AV1 epoch 1 (`av01`/`av1C`) established with `bob` before `charlie` joins; `charlie` receives `0` AV1 `InitChunk`, `0` AV1 `SwarmAdvert`, `0` epoch-1 `SegmentMeta`, `0` epoch-1 `Block`; host falls back `epoch=1 → 2` (`hevc=true`, `1336 B`, `av01=false`, `av1C=false`); `charlie_new_ep_inits=4 (> 0)`, `charlie_new_ep_metas=2 (> 0)`; `viewer1` buffered in epoch 2. |
| `o8c_phase1_5_av1_smart_remux_harness_coordination_and_fail_closed` | **Live single-PC E2E** | Early `sid` notification while startup pending; AV1 peer → `remux`/`is_av1_active=true`; non-AV1 peer → `transcode`; timeout (`1039ms`) → `transcode`. |
| `o8c_phase1_8_queued_relay_target_isolation_and_boundaries` | **Pure helper / send-boundary unit test** *(NOT live relay E2E)* | Deterministic coverage of AV1→AV1, AV1→non-AV1, AV1→unknown slot, exact `8_000ms` vs `8_001ms` freshness boundary, stale helper→AV1, non-AV1 active passthrough, post-enqueue downgrade, and direct `Block`. |
| `o8c_phase1_6_av1_peer_and_relay_isolation_helper_works` | **Pure helper unit test** | Direct and relay helper combinations with fresh, non-AV1, unknown, and stale peers. |

**Explanation of initial Phase 1.8 `RC=101` runs:**
1. **Compile error (`E0425`/`E0433`):** Unqualified `StreamPacket` path in the new helper/test; resolved immediately by qualifying `epilod_core::p2p_stream::StreamPacket`.
2. **Test timing assertion failure:** The newly added `viewer1.has_init().await && viewer1.buffered_segment_count().await >= 1` check was initially placed right after `ep_now > ep_before` broke out of the fallback loop — *before* the loop waited for epoch-2's fresh `init.mp4` and first segment to arrive. Moving that assertion after the epoch-2 wait loop fixed the test timing without weakening any production or assertion logic.
3. **Final run:** `o8c_phase1_` **8/8 PASS** (`19.38s`), `o16b` **5/5 PASS** (`0.40s`), `cargo check -p epilod-core -p epilod-party --tests` **`RC=0`**, `git diff --check` **`RC=0`**.

---

## 4. Capability Lifecycle Review

- All three `StreamPacket::PeerCaps` emission sites in `src-tauri/src/stream_viewer.rs` (`L778`, `L1357`, `L2163`) route through `current_viewer_cap_bits()`.
- `apply_av1_probe_result_with_flags` (`L3989–3997`) prevents a late `true` probe completion from overriding an explicit withdrawal (`ok && !withdrawn`).
- `VIEWER_AV1_WITHDRAWN` is process-lifetime; `set_av1_decode_supported(true)` clears it (`L4022`), which is documented as test/reset behavior with no production caller passing `true` after withdrawal.

---

## 5. Remaining Limitations & Minor Findings

- **P0:** None.
- **P1:** None.
- **P2 (Limitations documented — reason for `ACCEPTED WITH LIMITATIONS`):**
  1. **No live multi-hop relay E2E:** Single-PC harness tests star-topology UDP peers; relay-target isolation is verified deterministically via `is_queued_item_av1_blocked` / `is_relay_route_av1_blocked` unit tests rather than a live relay E2E.
  2. **Single-PC / loopback only:** No second physical device, `epilod-qa` account, or WAN validation.
  3. **Phase C intra-window continuity:** `o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back` confirms `viewer1` buffered in epoch 2 after fallback, but does not assert additional epoch-1 block arrivals during the brief window between `charlie`'s join and fallback completion.
  4. **Pacing credit on drop (negligible):** `coord.try_consume_send_with_overhead` runs inside `pop_next_ready` before `is_queued_item_av1_blocked` drops a newly-blocked item (zero isolation/security impact).
  5. **`set_av1_decode_supported(true)` clears `VIEWER_AV1_WITHDRAWN`:** No production misuse, noted for future lifecycle hardening if per-session withdrawal is ever needed.

---

## 6. Final Verdict & Constraints

**Verdict: `ACCEPTED WITH LIMITATIONS`**

- Ready for local commit review when explicitly approved (AV1 remains opt-in and dormant by default).
- Strictly read-only audit: zero source, test, config, or existing report edits; no Git operations performed; all dirty and untracked files preserved untouched.
