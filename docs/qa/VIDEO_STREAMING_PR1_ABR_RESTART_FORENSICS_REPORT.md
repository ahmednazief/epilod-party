# Epilod Party — PR1 ABR Restart Latency Forensics & Targeted Remediation Report

## Verdict: **FAIL** (20/21 passed across 3 consecutive unfiltered `stream_e2e` runs; strict acceptance requires 3/3 runs at 7/7)

> **Summary of progress:**
> - **Pre-fix baseline (`forensics_e2e_run_{1,2,3}.log`):** `18/21` (`5/7`, `7/7`, `6/7`).
> - **Post-fix (`post_fix_e2e_run_{1,2,3}.log`):** `20/21` (`7/7`, `6/7`, `7/7`).
>   - `regression_egyptian_adsl_weak_net_zero_stall_live_e2e`: **3/3 PASS** (`0 ms`, `0 ms`, `0 ms` rebuffer; `segs=8, 8, 8`).
>   - `regression_dual_tier_simulcast_keeps_fast_viewer_hd_while_slow_viewer_stays_smooth_live_e2e`: **3/3 PASS** (`95 ms`, `581 ms`, `540 ms` rebuffer vs `600 ms` limit; `VB segs=3, 4, 4`).
>   - `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e`: **3/3 PASS** (`0 ms`, `0 ms`, `0 ms` rebuffer; `VB segs=3, 3, 3`).
>   - `regression_quarter_mbps_250k_host_uplink_smooth_movie_live_e2e`: **2/3 PASS** (`0 ms`, **`567 ms` FAIL vs `400 ms` limit**, `0 ms`).
> - Because Run 2 failed 1 test (`quarter_mbps_250k`, `567 ms` vs `400 ms` limit), PR1 remains **FAIL** under the strict 3×7/7 acceptance rule.

---

## 1. Exact Root Cause(s), with Evidence

### Proven Non-Cause: FFmpeg ABR Restart Latency
Contrary to the pre-investigation hypothesis, **FFmpeg process restart (`kill_child_and_pump` + `spawn_epoch_locked`) was NOT the cause of the rebuffer stalls.**

Measured via env-gated `EPILOD_ABR_FORENSICS=1` wall-clock timestamps (`scratch/abr_timeline_run.log`):

| Scenario | `ABR-START` → `ABR-SPAWN-DONE` | `kill_ms` | `total_ms` | Gap to next segment `ENQ` |
|---|---|---|---|---|
| `dual_tier` (750k→180k) | `1798562635969` → `1798562635969` | `0 ms` | `0 ms` | `54 ms` after `seg=0` last TX |
| `egyptian_adsl` (750k→280k) | `1798562675819` → `1798562675819` | `0 ms` | `0 ms` | `0 ms` after `seg=0` last TX |
| `quarter_mbps_250k` (750k→80k) | `1798562698014` → `1798562698014` | `0 ms` | `0 ms` | `0 ms` after `seg=0` last TX |

Because `seg=0` was still transmitting over the slow link (2–14 seconds) while the replacement encoder started and produced `seg=1`, every single segment (`1..7`) was ready and enqueued within `0–54 ms` of the preceding segment's final block TX.

### Proven Root Cause: Tail-Block Loss Recovery Latency
Captured directly in `scratch/abr_timeline_run.log` on `regression_egyptian_adsl_weak_net_zero_stall_live_e2e` (`766 ms` rebuffer, `1` event):

1. `wall=1798562682265ms`: Host transmits final normal block of `seg=2` (`b=118/119 rec=false`, `rate=567k`, `rtt=133ms`, `nq=0`, `rq=0`) and immediately enqueues `seg=3`.
2. Block `118/119` is dropped by the simulated `~5%` packet loss. Because no higher block index exists in `seg=2`, the Viewer cannot detect the loss via a frontier gap.
3. `wall=1798562682533ms` (`+268 ms`): `mpv` enters `paused-for-cache` (`REBUF-START`, `max_time=2.34s`).
4. `wall=1798562683050ms` (**`+785 ms` after last normal TX**): Host finally retransmits `seg=2 b=118/119 rec=true` (`rate=680k`, `rtt=128ms`).
5. `wall=1798562683142ms` (`+92 ms`): Viewer receives `b=118/119` and emits `SEG-COMPLETE seg=2 bytes=130597`.
6. `wall=1798562683300ms` (`+158 ms`): `mpv` resumes playback (`REBUF-END`, `dur_ms=766`).

**Mechanism in `src-tauri/src/stream_viewer.rs`:**
- `nack_tick` ran every `200 ms` (adding up to `200 ms` quantization latency).
- `tail_ms` was `220 ms` (`ahead_secs < 3.0`) or `480 ms` (`ahead_secs >= 3.0`), even when a newer segment (`> sidx`) was already in `in_flight_segs` (meaning the Host had already moved on and the older segment's tail block was almost certainly lost).
- Combined: `tail_ms` + `nack_tick` quantization + `133 ms` RTT = **`~785 ms`**, exceeding both the `250 ms` ADSL threshold and the `600 ms` Dual-Tier threshold on a single dropped tail block.

---

## 2. Per-Stage Timing Tables

### Measured Failing Event: `egyptian_adsl` (`abr_timeline_run.log`, `766 ms` rebuffer)

| Stage | Wall Timestamp (`ms`) | Delta from prior | Delta from `seg=2 b=118` TX |
|---|---:|---:|---:|
| `ABR-START` (`750k→280k`) | `1798562675819` | — | — |
| `ABR-SPAWN-DONE` (`handoff_seg=1`) | `1798562675819` | `0 ms` | — |
| `seg=0 b=311/312` TX | `1798562677952` | `2133 ms` | — |
| `seg=1 ENQ` (`137,903 B`, `126 blks`) | `1798562677952` | `0 ms` | — |
| `seg=1 b=125/126` TX | `1798562679880` | `1928 ms` | — |
| `seg=2 ENQ` (`130,597 B`, `119 blks`) | `1798562679880` | `0 ms` | — |
| `seg=2 b=0/119` TX | `1798562679896` | `16 ms` | — |
| `seg=2 b=118/119` TX (dropped) | `1798562682265` | `2369 ms` | `0 ms` |
| `seg=3 ENQ` (`135,828 B`, `124 blks`) | `1798562682265` | `0 ms` | `0 ms` |
| `MPV REBUF-START` (`max_time=2.34s`) | `1798562682533` | `268 ms` | `+268 ms` |
| `seg=2 b=118/119` **retx** (`rec=true`) | `1798562683050` | `517 ms` | **`+785 ms`** |
| `Viewer SEG-COMPLETE seg=2` | `1798562683142` | `92 ms` | `+877 ms` |
| `MPV REBUF-END` (`dur_ms=766`) | `1798562683300` | `158 ms` | `+1035 ms` |

---

## 3. Passing-vs-Failing Run Comparison

| Scenario | Pre-Fix Run 1 | Pre-Fix Run 2 | Pre-Fix Run 3 | Post-Fix Run 1 | Post-Fix Run 2 | Post-Fix Run 3 |
|---|---:|---:|---:|---:|---:|---:|
| `dual_tier` (VA rebuffer, limit `600ms`) | `0 ms` (PASS) | `450 ms` (PASS) | **`602 ms` (FAIL)** | `95 ms` (PASS) | `581 ms` (PASS) | `540 ms` (PASS) |
| `egyptian_adsl` (rebuffer, limit `250ms`) | **`2057 ms` (FAIL)** | `0 ms` (PASS) | `0 ms` (PASS) | `0 ms` (PASS) | `0 ms` (PASS) | `0 ms` (PASS) |
| `quarter_mbps_250k` (rebuffer, limit `400ms`) | **`1005 ms` (FAIL)** | `0 ms` (PASS) | `0 ms` (PASS) | `0 ms` (PASS) | **`567 ms` (FAIL)** | `0 ms` (PASS) |
| `mixed_speed` (VB segs) | `segs=3` (PASS) | `segs=3` (PASS) | `segs=3` (PASS) | `segs=3` (PASS) | `segs=3` (PASS) | `segs=3` (PASS) |

Notable observation on `quarter_mbps_250k` Run 2: `buf_4500=19969ms` and `First segment complete: elapsed=18748ms` (vs `14634–14760 ms` in passing Runs 1 & 3) because `seg=0` (`342,416 B` at `750k`) had to drain over a `250 kbps` simulated uplink under `9.2%` loss. That remaining single-event `567 ms` stall is likely a tail/loss-burst stall on the `250 kbps` link (`~38 ms/block` serialization + `150–170 ms` RTT).

---

## 4. Segment Continuity and Queue/Pacing Findings

- `adapt_bitrate_in_place_with_actor` (`src-tauri/src/stream_host.rs`) keeps segment indices monotonic within the same epoch (`handoff_seg=1` for `adsl`/`250k`, `handoff_seg=3` for `dual_tier`).
- No `ENQ` gap occurred across any ABR transition in the captured traces (`0 ms` on `adsl` and `250k`, `54 ms` on `dual_tier`).
- Recovery queue did not starve new segments (`rq=0` at the moment of the `adsl` tail-loss event; `nq` drained cleanly).
- Under `dual_tier` standalone forensics capture (`abr_timeline_run.log`), `viewer_b`'s initial high RTT (`662 ms`) caused ABR to fire (`750k→180k`) before Dual-Tier activated (`dual_tier_active=false`), dropping `post_sizes` to `91,898 B` (below `120 KB`). This did **not** occur in any of the 3 post-fix unfiltered batches, where `dual_tier_active=true` and `avg=233–234 KB` in **3/3 runs**.

---

## 5. `SegmentMeta` Remediation Review (Phase 4)

Audited every `last_meta_sha_sent` (Host) and `last_meta_refresh_ms` (Viewer) site:

| Check | Status | Action Taken |
|---|---|---|
| Scope by `(peer, epoch, seg)` | Hardened | Changed `last_meta_sha_sent` key from `(String, u32)` to `(String, u32, u32)` = `(peer_key, epoch, seg_idx)` in `src-tauri/src/stream_host.rs`. |
| Peer removal / re-addition | Fixed | Inside `drain_peer_caps_lifecycle!`, added `last_meta_sha_sent.retain(|(p, _, _), _| p != &gone)` (and `last_meta_sha_sent.clear()` on cursor overflow). |
| Queued vs sent update | Verified safe | `last_meta_sha_sent` is only updated immediately after direct `transport.send_packet(&peer_key, &meta).await` calls (normal enqueue, `SwarmAdvert` direct seed, `SwarmStatus` epoch-mismatch fast-heal, `PullRequest`, `NackBitmap`). Relayed `RelayForward` sends are intentionally NOT recorded. |
| `AudioSegmentMeta` isolation | Verified safe | `AudioSegmentMeta` does not touch `last_meta_sha_sent`. |
| Viewer `last_meta_refresh_ms` epoch reset | Fixed | Added `last_meta_refresh_ms.clear()` to all 3 epoch reset blocks in `src-tauri/src/stream_viewer.rs`. |
| Rate-limit indefinite suppression | Verified safe | `400 ms` per `(seg_idx, total_blocks)` retries on subsequent out-of-bounds blocks until resolved. |

---

## 6. Exact Files and Changes

Only the existing PR1 Rust files were modified (no frontend files, Workers, dependencies, configs, or secrets touched):

1. **`src-tauri/src/stream_host.rs`**
   - Added env-gated `abr_forensics_enabled()` and `abr_wall_ms()` (`EPILOD_ABR_FORENSICS`; zero output when unset).
   - Added `PerPeerSendQueues::len(&self) -> usize` for queue-depth forensics.
   - Added `EPILOD_ABR_FORENSICS` timing logs at `ENQ`, `TX` (first/last block), `ABR-START`, and `ABR-SPAWN-DONE`.
   - Scoped `last_meta_sha_sent` to `(String, u32, u32)` (`(peer_key, epoch, seg_idx)`), cleared entries on peer removal/overflow inside `drain_peer_caps_lifecycle!`, and updated `last_meta_sha_sent` on direct `SwarmAdvert` seed and `SwarmStatus` epoch-mismatch `SegmentMeta` sends.
2. **`src-tauri/src/stream_viewer.rs`**
   - Added env-gated `EPILOD_ABR_FORENSICS` `SEG-COMPLETE` wall-clock logging.
   - Lowered `nack_tick` interval from `200 ms` to `100 ms` (actual NACKs remain rate-limited by `last_seg_nack_ms`, zero extra wire traffic on healthy links).
   - Tightened `tail_ms` from `220/480 ms` to `100 ms` when a newer segment (`> sidx`) is already in `in_flight_segs` (`180/380 ms` otherwise).
   - Cleared `last_meta_refresh_ms` on all 3 epoch reset paths.
   - Added 7-step integration regression test `same_epoch_abr_replacement_triggers_meta_refresh_and_completes_sha256`.
3. **`src-tauri/src/stream_e2e.rs`**
   - Added env-gated `EPILOD_ABR_FORENSICS` `REBUF-START` / `REBUF-END` wall-clock logging in `run_mpv_weak_net_probe`.

---

## 7. Regression Tests Added

- **`stream_viewer::tests::same_epoch_abr_replacement_triggers_meta_refresh_and_completes_sha256`**:
  1. Host sends old signed `SegmentMeta` with `291` blocks (`seg=1, ep=1`).
  2. Host sends partial old block `0/291`.
  3. Same-epoch replacement generated with `43` blocks (`seg=1, ep=1`, new SHA-256).
  4. Host sends new block `1/43` prior to new `SegmentMeta`.
  5. Asserts Viewer emits meta-refresh `NackBitmap(seg_idx=1, start_block=0, bitmap=1)`.
  6. Host sends new `43`-block `SegmentMeta` + all `43` blocks.
  7. Asserts Viewer completes `seg=1` with exact length and matching SHA-256.

---

## 8. Full Test Commands and Results

| Command / Suite | Result | Notes |
|---|---|---|
| `cargo check -p epilod-core --no-default-features` | **PASS** (exit `0`, `0.12s`) | Clean |
| `cargo test -p epilod-core --quiet` | `311 passed; 1 failed` (`2.66s`) | Untouched `voice_dsp::tests::rx_denoiser_adaptive_budget_scales_for_1_to_12_simultaneous_speakers` spiked under parallel load (`p95=40575us` vs `20ms` deadline) |
| `cargo test -p epilod-core --lib voice_dsp::tests::rx_denoiser_adaptive_budget_scales_for_1_to_12_simultaneous_speakers -- --nocapture` | **PASS** (`1 passed; 0 failed`, `3.23s`) | Standalone `p95=6403us` (1 speaker) |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib "stream_viewer::tests"` | **PASS** (`9 passed; 0 failed`, `1.38s`) | Includes new 7-step meta-refresh integration test |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib "stream_host::tests"` | **PASS** (`37 passed; 0 failed`, `1.33s`) | All green |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib "p2p::tests::"` | **PASS** (`83 passed; 0 failed; 2 ignored`, `38.20s`) | Includes all voice reliability & lifecycle tests |

---

## 9. Three Consecutive Unfiltered `stream_e2e` Runs

Command (run with `EPILOD_ABR_FORENSICS` and `EPILOD_SEG_FORENSICS` unset, no filters, no retries, no weakened assertions):
```powershell
cargo test --manifest-path src-tauri/Cargo.toml --lib stream_e2e -- --nocapture
```

| Run | Exit | Result | Duration | Failures | Log |
|---|---:|---|---:|---|---|
| Run 1 | `0` | **`7 passed; 0 failed`** | `139.13s` | None | `scratch/post_fix_e2e_run_1.log` |
| Run 2 | `101` | **`6 passed; 1 failed`** | `138.79s` | `quarter_mbps_250k` (`567ms across 1 events` vs `<= 400ms` limit) | `scratch/post_fix_e2e_run_2.log` |
| Run 3 | `0` | **`7 passed; 0 failed`** | `129.32s` | None | `scratch/post_fix_e2e_run_3.log` |

**Per-test detail (post-fix):**
- `live_e2e_ffmpeg_encrypted_udp_mpv_seek_shaders_audio_only_and_subtitles`: **3/3 PASS**
- `live_e2e_seamless_mid_stream_abr_zero_reload`: **3/3 PASS**
- `regression_host_no_loopback_mid_movie_start_and_seek_if_needed`: **3/3 PASS**
- `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e`: **3/3 PASS** (`VB segs=3, 3, 3`, `VA rebuffer=0, 0, 0 ms`)
- `regression_egyptian_adsl_weak_net_zero_stall_live_e2e`: **3/3 PASS** (`0 ms, 0 ms, 0 ms`, `segs=8, 8, 8`)
- `regression_dual_tier_simulcast_keeps_fast_viewer_hd_while_slow_viewer_stays_smooth_live_e2e`: **3/3 PASS** (`95 ms, 581 ms, 540 ms`, `VB segs=3, 4, 4`, `dual_tier_active=true`)
- `regression_quarter_mbps_250k_host_uplink_smooth_movie_live_e2e`: **2/3 PASS** (`0 ms`, **`567 ms` FAIL**, `0 ms`, `segs=7, 7, 7`)

---

## 10. Remaining Limitations

1. **`quarter_mbps_250k` intermittent single-event rebuffer (`567 ms` vs `400 ms` limit):** On a `250 kbps` simulated uplink with `~9.2%` packet loss and `~150–170 ms` RTT, a tail-block or multi-block loss burst during playback can still take `>400 ms` to recover before `mpv` resumes. A small, bounded tail-block redundancy (e.g., duplicating `b = total_blocks - 1` or sending a trailing XOR parity group on segments with high loss) would eliminate single-tail-block drops on `250 kbps` links without raising steady-state overhead materially.
2. **`dual_tier` initial ABR race in standalone run:** Observed once during `abr_timeline_run.log` when `viewer_b` hit `rtt=662ms` on `seg=0` before Dual-Tier activated (`dual_tier_active=false`). Did not reproduce in any of the 3 post-fix unfiltered batches.
3. **CGNAT `AudioOnlyRequest` relay limitation:** Remains unchanged and out of scope for this pass.

---

## 11. Explicit Verdict

**FAIL** — Although the proven tail-block loss recovery root cause was fixed, `SegmentMeta` tracking was hardened and covered by a 7-step integration test, and batch stability improved from **18/21** (`5/7, 7/7, 6/7`) to **20/21** (`7/7, 6/7, 7/7`) with `egyptian_adsl`, `dual_tier`, and `mixed_speed` all **3/3 PASS**, Run 2 failed `regression_quarter_mbps_250k_host_uplink_smooth_movie_live_e2e` (`567 ms` vs strict `400 ms` limit). Under the acceptance requirement of **3 consecutive unfiltered runs at 7/7**, PR1 remains **FAIL**.
