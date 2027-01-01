# Epilod Party — O13 `MIXED-SPEED` E2E Failure Root-Cause Investigation

**Date:** 2026-12-30  
**Branch:** `ai-bridge/setup`  
**HEAD:** `97d984cbac184f6883d5ef7998bcb9c804ad6aa9` (unchanged; staging area empty)  
**Mode:** STRICT READ-ONLY (no source edits, no test edits, no reruns, no staging/commits/pushes/deploys)  
**Failed Log:** `scratch/o13_e2e_run_1.log` (`9/10`, `RC=101`, `178.20s`)

---

## 1. Executive Verdict

**Root-cause classification for the `1,441ms` `MIXED-SPEED` failure:**
- **C. Unrelated / nondeterministic E2E timing & loss-link variance** — **HIGH confidence** (with a secondary note that **we cannot prove zero contribution from scheduling jitter without a targeted A/B rerun**, since no per-packet mpv stall timestamps are logged in `MIXED-SPEED`).
- **Is Viewer-side O13 `SwarmAdvert` throttling implicated in `MIXED-SPEED`?** **No direct causal path found** in `MIXED-SPEED` (`has_healthy_mesh` is always `false`, `SwarmStatus` is unthrottled at `500ms`, `maybe_send_quick_advert!` fires unthrottled on every segment completion, and Host `DelayPong` refreshes `sched.last_seen_ms` via `update_peer_metrics`).
- **Separate REAL latent defect discovered in O13 (NOT the cause of `MIXED-SPEED`):** `DIRECT_SWARM_ADVERT_INTERVAL_MS = 3_000` **exceeds** `MIRROR_DISCONNECT_DEMOTE_MS = 2_500`. This must be fixed before accepting O13.

---

## 2. Exact Failure Timeline & Evidence

From `scratch/o13_e2e_run_1.log`:
```text
[E2E MIXED-A] buf_2500=5092ms, fwd_sent=1209, fwd_dropped=78 (6.5%), segs=8, file_loaded=1, max_time=10.01s,
rebuffers=2, rebuffer_ms=1441, decode_errs=0
[E2E MIXED-B] init=true, fwd_sent=1009, fwd_dropped=180 (17.8%), segs=3, have_bm=00000111
  [H] stream.host: Started P2P stream (mode=transcode, encoder=HevcNvenc, kbps=750, start=0.0s, direct_peers=2)
  [H] stream.host: First inbound stream packet from viewer_a via 127.0.0.1:51982
  [H] stream.host: Dual-Tier Simulcast started (epoch=1, start_seg=0, low=80k/240p)
  [H] stream.host: ABR adapted stream: 750k/720p -> 180k/360p at 0.0s
  [H] stream.host: ABR seamless continuation (same epoch=1, handoff_seg=1, handoff_secs=3.00s)
  [H] stream.host: ABR adapted stream: 180k/360p -> 80k/240p at 0.0s
  [H] stream.host: ABR skipped restart near EOF (handoff_seg=8, handoff_secs=24.02s)
  [VA] stream.viewer: Joined P2P stream (host=host, direct_peers=1, has_ed25519=true)
  [VA] stream.viewer: Received verified init.mp4 (1336 bytes, elapsed=1401ms)
  [VA] stream.viewer: First segment complete (seg=0, bytes=344517, elapsed=5536ms)
  [VB] stream.viewer: Joined P2P stream (host=host, direct_peers=1, has_ed25519=true)
  [VB] stream.viewer: Received verified init.mp4 (1336 bytes, elapsed=1697ms)
  [VB] stream.viewer: First segment complete (seg=0, bytes=344517, elapsed=25571ms)

panicked at src-tauri\src\stream_e2e.rs:1966:5:
Viewer A must not starve due to slow Viewer B (got 1441ms across 2 events)
```

### Comparison Against Preserved Pre-O13 `MIXED-SPEED` Logs (26 total logs)

| Log | Result | `reb` | `buf_2500` | VA `sent/drop` | VB `sent/drop` | `ABR` | `VA seg0` | `VB first seg` |
| --- | --- | --- | ---: | --- | --- | --- | ---: | --- |
| **`o13_e2e_run_1.log`** | **FAIL** | **`2/1441ms`** | `5092ms` | `1209/78 (6.5%)` | `1009/180 (17.8%)` | `180k/360p` | `5536ms` | `s0=25571ms` |
| `o8b_accept_run_3.log` | ok | `0/0ms` | `5215ms` | `1218/84 (6.9%)` | `984/180 (18.3%)` | `180k/360p` | `5725ms` | `s0=24763ms` |
| `o10_accept_run_3.log` | ok | `0/0ms` | `4637ms` | `1217/78 (6.4%)` | `1106/198 (17.9%)` | `180k/360p` | `5513ms` | `s1=14198ms` |
| `o6a_v3_accept_run_1.log` | ok | `0/0ms` | `5065ms` | `1212/84 (6.9%)` | `977/179 (18.3%)` | `180k/360p` | `5594ms` | `s0=26093ms` |
| `o6a_v3_accept_run_2.log` | ok | `0/0ms` | `5357ms` | `1260/89 (7.1%)` | `1083/197 (18.2%)` | `180k/360p` | `5913ms` | `s0=30476ms` |
| `o6a_v3_accept_run_3.log` | ok | `0/0ms` | `4717ms` | `1226/86 (7.0%)` | `1074/185 (17.2%)` | `180k/360p` | `5467ms` | `s0=30783ms` |
| `o6a_e2e_run_1.log` (pre-O13) | **FAIL** | **`1/658ms`** | `5648ms` | `1318/90 (6.8%)` | `685/164 (23.9%)` | `280k/360p` | `5510ms` | `s0=13109ms` |

Key observation:
- **Aggregate counters in `o13_e2e_run_1.log` are nearly identical to passing runs** (especially `o8b_accept_run_3.log` and `o10_accept_run_3.log`).
- Across the 25 preserved pre-O13 logs, `MIXED-SPEED` had **24 passes (`0/0ms`) and 1 prior failure** (`o6a_e2e_run_1.log`, `1/658ms`).
- So the assertion *was* already capable of failing pre-O13 when Viewer A experienced a bad burst/timing window on its own `700kbps / 5% burst loss` link.

---

## 3. Code-Path Trace: Viewer Advert → Host

### A. Viewer Advert Path (`src-tauri/src/stream_viewer.rs`)
1. `advert_tick` runs every `1_000ms` (line `1206`, `1323`).
2. `should_emit_direct_swarm_advert(last_viewer_advert, now, direct_peers.len(), false, viewer_has_init, active_epoch as u32, flags)` (lines `1397–1406`).
   - In `MIXED-SPEED`, each Viewer has `direct_peers.len() == 1`, so after `viewer_has_init` becomes `true`, periodic `advert_tick` adverts are throttled to `3_000ms` when `epoch` and `flags` are unchanged.
3. **`maybe_send_quick_advert!(now)` is NOT throttled by O13** (lines `1238–1278`):
   - Fires on segment completion at all three `push_segment_with_duration` sites (lines `2384`, `2579`, `2755`).
   - Rate-limited only to `150ms` (active whenever not `DataSaver`, not on battery, and not audio-only).
   - Therefore, **segment completion `have_seg_bitmap` updates still go to Host immediately**.
4. **`SwarmStatus` is NOT throttled by O13** (lines `1207`, `1317–1322`):
   - Sent every `500ms` plus immediately on `urgent_status_notify`.
   - Carries `buffered_ahead_ms`, `playhead_seg`, `SWARM_STATUS_FLAG_BUFFERING`, and `SWARM_STATUS_FLAG_URGENT_SEEK`.
5. **`PeerCaps` is NOT throttled by O13** (lines `1342–1360`): refreshed every `2_000ms`.

### B. Host Receive & Scheduling Path (`src-tauri/src/stream_host.rs` & `crates/epilod-core/src/p2p_stream.rs`)
1. `StreamPacket::SwarmAdvert` handler (lines `4542–4689`):
   - Calls `sched.upsert_advert(...)` (lines `4553–4562`), updating `reachable_peers_mask`, `have_seg_base`, `have_seg_bitmap`, `upload_kbps`, `flags`, and `last_seen_ms`.
   - Re-sends init only when `SWARM_FLAG_HAS_INIT == 0` (already bypasses O13 throttling).
   - Initial seeding check `if have_seg_bitmap == 0 && !seg_cache.is_empty() && !meta_seeded_to.contains(&peer_key)` (line `4627`) fires once per peer before first segment (also unaffected once `has_init` / first segment exists).
2. **`use_swarm` in `MIXED-SPEED`:**
   - `stream_host.rs:2704`: `let use_swarm = peers.len() >= 2 && sched.has_healthy_mesh(video_host_mask, now_f);`
   - `stream_e2e.rs:1844`: Host ↔ A and Host ↔ B only (**NO A ↔ B direct mesh**).
   - `has_healthy_mesh` (`p2p_stream.rs:3457–3472`) requires a seeder that `can_reach(other.peer_slot)`. Since neither Viewer can reach the other, **`use_swarm` is ALWAYS `false`**.
   - Therefore, Host runs star unicast (`feed_peer_if_idle!(peer)`) and does **not** use `have_seg_bitmap` for A/B peer striping.
3. **Slow-viewer isolation & ABR starvation signals:**
   - Driven by `SwarmStatus` (`viewer_status` at lines `4690–4736`) and `DelayPing`/`DelayPong` (`unacked_pings`, `coord.on_peer_rtt`, lines `3357–3400`, `4902–4919`), **all untouched by O13**.

---

## 4. What the `MIXED-SPEED` Test Actually Measures

In `src-tauri/src/stream_e2e.rs:1966–1970`:
```rust
assert!(
    ma.total_rebuffer_ms <= 600 && ma.rebuffer_events <= 1,
    "Viewer A must not starve due to slow Viewer B (got {}ms across {} events)",
    ma.total_rebuffer_ms, ma.rebuffer_events
);
```
The test does **not** isolate whether a stall was caused by Viewer B vs. Viewer A's own `700kbps / 5% burst loss / 2% rev loss / 70–120ms RTT` Gilbert-Elliott proxy (`seed: 0xE10D_000A_0000_0002`). It observes only Viewer A's aggregate mpv rebuffer count/duration during the 10s window.

---

## 5. Separate Latent Defect Found in O13 (Confirmed by Source)

Independently of `MIXED-SPEED`, O13 introduces a real constant mismatch:
- `DIRECT_SWARM_ADVERT_INTERVAL_MS = 3_000` (`crates/epilod-core/src/p2p_stream.rs:113`)
- `MIRROR_DISCONNECT_DEMOTE_MS = 2_500` (`crates/epilod-core/src/p2p_stream.rs:154`)

Impact:
- `SwarmPeerState::is_healthy_seeder` (`p2p_stream.rs:3081`), `is_mirror_eligible` (`p2p_stream.rs:3091`), `update_mirrors_for_host_upload` (`p2p_stream.rs:3490`), and `recommend_better_host` (`p2p_stream.rs:3529`) all treat a peer as stale/disconnected after **`2_500ms`** without `last_seen_ms` refresh.
- On the **Host**, `sched.update_peer_metrics(...)` on `DelayPong` (`stream_host.rs:4918`) masks this under normal RTT, **but** any dropped/delayed `DelayPong` across `2.5s` allows the `3.0s` advert gap to prematurely trip `MIRROR_DISCONNECT_DEMOTE_MS`.
- On the **Viewer**, `stream_viewer.rs` does **not** call `update_peer_metrics` at all — its only `sched` maintenance call is `sched.update_mirrors(now)` (`stream_viewer.rs:1332`). When Host has `peers.len() == 1` and throttles `SwarmAdvert` to `3_000ms`, the Viewer's `sched` entry for `"host"` goes stale past `2_500ms` for ~`500ms` every `3s` cycle.

---

## 6. Minimal Corrective Recommendation

**Do NOT abandon O13.** Modify it minimally:
1. Lower `DIRECT_SWARM_ADVERT_INTERVAL_MS` from `3_000` to **`2_000`** (strictly below `MIRROR_DISCONNECT_DEMOTE_MS = 2_500`, still cutting steady-state direct `SwarmAdvert` traffic by 50% compared to `1_000ms`).
2. Update `o13_should_emit_direct_swarm_advert_throttles_only_steady_single_peer` to assert `DIRECT_SWARM_ADVERT_INTERVAL_MS < MIRROR_DISCONNECT_DEMOTE_MS` (invariant guard) and test the `2_000ms` boundary.
3. Also consider passing `have_seg_base` / `have_seg_bitmap` or keeping `maybe_send_quick_advert!` unthrottled (already unthrottled).
4. **Do NOT weaken `MIXED-SPEED` assertions or timeouts.** Re-run the complete 3×10 unfiltered `stream_e2e` acceptance gate after lowering the interval to `2_000ms`.

---

## 7. Git State Confirmation

- **Branch:** `ai-bridge/setup`
- **`HEAD`:** `97d984cbac184f6883d5ef7998bcb9c804ad6aa9` (unchanged)
- **Staging area:** empty
- **O13 source changes untouched** (`p2p_stream.rs`, `stream_host.rs`, `stream_viewer.rs`)
- **No source edits, test edits, formatting, staging, commits, pushes, deployments, resets, or cleanups performed.**
