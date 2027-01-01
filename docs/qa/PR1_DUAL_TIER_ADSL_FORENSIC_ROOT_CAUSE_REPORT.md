# Epilod Party — PR1 Dual-Tier & ADSL Forensic Root-Cause Report

## Verdict: **FAIL** (STRICT READ-ONLY investigation — zero source/test/config modifications; latest unfiltered batches: `7/7, 6/7, 6/7` = `19/21`)

---

## 1. Investigation A — Egyptian ADSL Failure Timeline (`scratch/dual_tier_fix_e2e_run_2.log`)

> **Evidence boundary (strict honesty):** `scratch/dual_tier_fix_e2e_run_2.log` was executed with forensics env flags (`EPILOD_ABR_FORENSICS`, `EPILOD_250K_FORENSICS`) **unset**, per the acceptance-batch protocol. Therefore, per-block drop/NACK/retx timestamps do **not** exist in that log file. Only summary and lifecycle events are directly recorded below; block-level causal detail is corroborated from our earlier env-gated capture (`scratch/trace_adsl_run_3.log`).

### Directly Recorded Facts from `dual_tier_fix_e2e_run_2.log`
- `Started P2P stream (mode=transcode, encoder=HevcNvenc, kbps=750, start=0.0s, direct_peers=1)`
- `Received verified init.mp4 (1336 bytes, elapsed=273ms)`
- `ABR adapted stream: 750k/720p -> 180k/360p at 0.0s`
- `ABR seamless continuation (same epoch=1, handoff_seg=1, handoff_secs=3.00s)`
- `First segment complete (seg=0, bytes=344133, elapsed=5367ms)`
- Summary: `buf_2500=5309ms, fwd_sent=953, fwd_dropped=46 (4.8%), segs=6, file_loaded=1, max_time=12.01s, rebuffers=2, rebuffer_ms=4085, cached_seek=Some(0)ms, decode_errs=0`.
- Notice **`buf_2500=5,309 ms`** and **`First segment complete: elapsed=5,367 ms`** — the **lowest startup buffer margin** of all 3 runs (`Run 1: 7,443 ms / 5,770 ms`, `Run 3: 5,885 ms / 5,876 ms`), AND **`fwd_sent=953`** (lower than passing `Run 1: 1,118` and `Run 3: 1,010`), consistent with LEDBAT throttling/pausing mid-playback during the 2 stall events (`segs=6` vs `8` in Run 1).

### Block-Level Corroboration (`scratch/trace_adsl_run_3.log`, `330 ms`)
- In the captured failing ADSL trace, `seg=2 b=110/118` was dropped 3 consecutive times (original + `drop_n=39` + `drop_n=40`) by Gilbert-Elliott burst loss while `rate` stayed `579–802 kbps` (`rtt=131–151 ms`).
- **Missing per-block data for Run 2's `4,085 ms` event:** Reconstructing the exact 2 events of `4,085 ms` (and whether `BlockNackTracker` retried the right block cleanly) requires a fresh `EPILOD_ABR_FORENSICS=1 EPILOD_250K_FORENSICS=1` capture that also logs `BlockNackTracker` transitions (`mark_recovered`, `select_nack_bitmap` emitted bits & `attempts`).

---

## 2. Investigation B — Dual-Tier Run 3 Timeline (`scratch/dual_tier_fix_e2e_run_3.log`)

### Smoking-Gun Difference: `handoff_seg=3` vs `handoff_seg=1`

| Metric / Lifecycle Event | Run 1 (`0 ms`, **PASS**) | Run 2 (`253 ms`, **PASS**) | Run 3 (`1,405 ms`, **FAIL**) |
|---|---|---|---|
| `dual_tier_active` | `true` | `true` | `true` |
| `ABR adapted` | `750k → 420k/480p` | `750k → 420k/480p` | `750k → 420k/480p` |
| **`ABR seamless continuation`** | **`handoff_seg=1 (3.00s)`** | **`handoff_seg=1 (3.00s)`** | **`handoff_seg=3 (9.01s)`** |
| `VA First segment complete` | `343,194 B (3,627 ms)` | `342,594 B (3,198 ms)` | `341,620 B (3,004 ms)` |
| `VA buf_4500` | `2,833 ms` | `3,082 ms` | `3,538 ms` |
| `VA post_sizes` (`seg=2,3,4`) | **`[189093, 186785, 181950]`** | **`[189957, 186975, 185175]`** | **`[326091, 189069, 186385]`** |
| `VA rebuffer_ms` | **`0 ms`** | **`253 ms`** | **`1,405 ms` (FAIL)** |
| `VB segs` | `4` | `5` | `5` |

### Source-Level Root Cause of `handoff_seg=3` (`src-tauri/src/stream_host.rs:5683-5694`)
- In Run 3, `viewer_a` completed `seg=0` slightly faster (`3,004 ms` vs `3,198–3,627 ms`), so `next_send_seg_atomic` (`unsent_next`) had **already advanced to `2`** when ABR `750k → 420k` fired!
- `adapt_bitrate_in_place_with_actor` (`stream_host.rs:5687-5688`) explicitly applies:
  ```rust
  if unsent_next >= 2 && unsent_next < encoded_next {
      unsent_next.saturating_add(1)
  } else {
      unsent_next
  }
  ```
  So `unsent_next = 2` became **`handoff_seg = 3`**!
- That **kept `seg=2` immutable at `750 kbps` (`326,091 B`, `297` blocks ≈ `945 kbps` wire)** instead of replacing it with `420 kbps` (`~187 KB`)!
- Meanwhile, `seg=2` hit the exact headroom cliff against `viewer_a`'s LEDBAT rate during `seg=1` tail recovery (documented in `trace_dual_run_1.log`), missing its `3.0 s` playback deadline and rebuffering **`1,405 ms`**.
- Note: **NOT** an encoder restart issue (`kill_ms=0, total_ms=0`), **NOT** a Dual-Tier activation issue (`dual_tier_active=true`), and **NOT** a `BlockNackTracker` issue.

---

## 3. Confirmed Root Causes vs Hypotheses

### Confirmed (Verified from Source + Logs)
1. **Dual-Tier `handoff_seg=3` lock-in (`stream_host.rs:5687-5688`):** When `unsent_next == 2`, the `+1` cushion rule promotes `handoff_seg` to `3`, forcing `viewer_a` to finish downloading an already-encoded `326 KB` (`750 kbps`) `seg=2` while ABR has already decided the link only supports `420 kbps`.
2. **All 3 `dual_tier` runs with `handoff_seg=1` passed** (`0 ms`, `253 ms`, and prior `per_block_nack_e2e_run_3.log` `0 ms`).
3. **All runs with `handoff_seg=3` and `seg=2 ≈ 326–331 KB` failed** (`769 ms`, `1,059 ms`, `1,405 ms`, `1,428 ms`).
4. **`380 kbps` Dual-Tier threshold eliminated `dual_tier_active=false`** (`3/3 true` across all 3 post-fix batches).

### Hypotheses (Require Additional Instrumentation to Confirm)
1. Why `dual_tier_fix_e2e_run_2.log`'s ADSL run hit `4,085 ms` across 2 events (exact `seg`/block IDs and whether `BlockNackTracker` sent timely retries or whether `per_block_retry_ms = 240 ms` interacted with a multi-packet loss burst during `seg=0..2`).

---

## 4. `BlockNackTracker` State-Machine Behavior During ADSL Failure

- **Verified by unit tests (`10/10`):** Selective bitmap construction, `RequestPending` suppression, `RetryEligible` per-block timeout, sibling isolation, `mark_recovered`, and pruning on `clear_segment` / `clear_below_epoch`.
- **Unobserved in `dual_tier_fix_e2e_run_2.log`:** Because `EPILOD_250K_FORENSICS` was unset during the acceptance batch, exact runtime state transitions in that specific `4,085 ms` run were not logged.
- **Note on `per_block_retry_ms = 240 ms`:** In `stream_viewer.rs`, `per_block_retry_ms` is currently a fixed constant `240u64` (not dynamically scaled to RTT). On a `130–150 ms` ADSL link this is safe (`1.6–1.8 × RTT`), and `stream_host.rs`'s `block_cooldown_ms = (rtt * 1.4).clamp(240, 900)` provides secondary protection on the Host.

---

## 5. Assessment of the `380 kbps` Dual-Tier Threshold (`stream_host.rs:106-125`)

| Check | Verdict | Evidence |
|---|---|---|
| Overlap/conflict with `has_fast >= 450 kbps` | **Safe (no overlap)** | `380.0 < 450.0` leaves a `70 kbps` dead-band; no peer can match both `is_low` and `has_fast`. |
| Instantaneous vs stable rate estimate | **Acceptable caveat** | Uses `coord.peer_rate_kbps(k)` (LEDBAT controller output, not an EWMA), mitigated by requiring `buffered_ahead_ms < 4_500 || buffering`. |
| Transient false isolation | **Low risk** | Requires both low rate (`<= 380 kbps`) AND low/buffering state (`< 4.5s`). |
| Multiple slow peers | **Safe** | `low_peers` collects all slow peers; if `has_fast == false` (all peers slow), returns `vec![]` and falls back to normal Main-Tier ABR. |
| Host-health checks | **Safe** | `data_saver \|\| host_uplink_congested \|\| peers.len() < 2 \|\| current_target_kbps < 280` disables Dual-Tier when the Host uplink itself is congested. |
| Tier flapping | **Safe** | `380 → 460 kbps` hysteresis (`80 kbps` gap) prevents oscillation. |

---

## 6. Comparison Against Earlier Passing Runs

| Test | `per_block_nack_e2e` (Pre-380k) | `dual_tier_fix_e2e` (Post-380k) |
|---|---|---|
| `dual_tier` | `1/3` (`769 ms`, `dual_tier_active=false`, `0 ms`) | **`2/3`** (`0 ms`, `253 ms`, `1,405 ms`; `dual_tier_active=true` **`3/3`**) |
| `egyptian_adsl` | **`3/3`** (`0, 0, 0 ms`, `segs=8,8,8`) | `2/3` (`0 ms`, `4,085 ms`, `0 ms`, `segs=8,6,8`) |
| `mixed_speed` | **`3/3`** (`0, 0, 0 ms`) | **`3/3`** (`30, 0, 0 ms`) |
| `quarter_mbps_250k` | **`3/3`** (`0, 0, 157 ms`) | **`3/3`** (`0, 0, 272 ms`) |
| Overall | `19/21` | `19/21` |

---

## 7. Smallest Evidence-Backed Correction Candidates (Ranked by Risk)

| Rank | Candidate | Target Issue | Risk | Scope |
|---|---|---|---|---|
| **1 (Lowest risk, highest certainty)** | **Do not apply the `+1` cushion bump (`unsent_next.saturating_add(1)`) on the very first ABR downgrade from `750k` when `unsent_next == 2` and `seg=2` has not started transmitting yet.** Replace `seg=2` at `420 kbps` instead of locking `326 KB` in flight. | Dual-Tier `handoff_seg=3` (`1,405 ms`) | **Low** | 1 condition in `stream_host.rs:5687-5688` |
| **2 (Medium risk)** | Add `EPILOD_250K_FORENSICS`-gated `BlockNackTracker` transition logging (`select_nack_bitmap` emitted bits & `attempts`), reproduce ADSL `4,085 ms` with full trace, then design any fix strictly from that evidence. | Egyptian ADSL `4,085 ms` | **Low (read-only diag)** | `stream_viewer.rs` env-gated log |
| **3 (Higher risk — do not rush)** | Start unprobed (`upload_kbps == 0.0`) transcode streams on a lower rung (`420k`) and ramp up after confirmed throughput. | Dual-Tier cold-start headroom | **Medium** | Changes startup quality & explicit caller target semantics |

---

## 8. Exact Source Locations

- Candidate 1 (Dual-Tier `handoff_seg=3` cushion): `src-tauri/src/stream_host.rs:5683-5694` (and pre-check mirror at `5649-5657`).
- Candidate 2 (ADSL `BlockNackTracker` env-gated diagnostics): `src-tauri/src/stream_viewer.rs` (`BlockNackTracker::select_nack_bitmap` and `nack_tick`).
- `380 kbps` threshold under review: `src-tauri/src/stream_host.rs:99-125`.

---

## 9. Required Regression Tests for Each Candidate

- **Candidate 1:**
  - Unit test verifying `handoff_seg` selection when `unsent_next == 2` and ABR downgrades from `750k` (chooses `seg=2` when `seg=2` hasn't started transmitting, preserves `unsent_next + 1` once `seg=2` is already in flight on the wire).
  - Full 3× consecutive unfiltered `stream_e2e` batches (`21/21`).
- **Candidate 2:**
  - Capture a failing ADSL run with `BlockNackTracker` env-gated trace before proposing any runtime change.

---

## Final Recommendation — Which Issue to Address First and Why

**Address Dual-Tier Candidate 1 (`handoff_seg=3` cushion at `stream_host.rs:5687-5688`) FIRST.**

Why:
1. It has a **100% proven, deterministic source-level mechanism** (`handoff_seg=3` locked `seg=2` at `326 KB` / `750 kbps` in Run 3, whereas **every single** `handoff_seg=1` run passed).
2. It is a **tiny, low-risk, surgical change** with zero effect on LEDBAT, NACK, wire protocol, or `BlockNackTracker`.
3. By contrast, `egyptian_adsl` Run 2 (`4,085 ms`) lacks block-level timestamps and should be traced with env-gated `BlockNackTracker` diagnostics **before** making any runtime change.

**PR1 remains FAIL.** No source, test, config, frontend, or Worker files were modified, and no commits, pushes, deployments, or PR2 work were started.
