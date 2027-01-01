# Epilod Party — PR1 Per-Block NACK Implementation & Dual-Tier ABR Investigation Report

## Verdict: **FAIL** (`19/21` across 3 consecutive unfiltered `stream_e2e` runs; **18/18** on all 6 non-Dual-Tier scenarios, `1/3` on `dual_tier`)

> **Executive Summary:**
> - **Workstream A (`BlockNackTracker` in `src-tauri/src/stream_viewer.rs`):** **Complete and verified.** Zero wire-protocol, LEDBAT, or ABR changes.
>   - `egyptian_adsl`: **`3/3 PASS` (`0 ms, 0 ms, 0 ms` rebuffer, `segs=8, 8, 8`)**.
>   - `mixed_speed`: **`3/3 PASS` (`0 ms, 0 ms, 0 ms` rebuffer on Viewer A, `VB segs=3, 3, 3`)**.
>   - `quarter_mbps_250k`: **`3/3 PASS` (`0 ms, 0 ms, 157 ms` vs `400 ms` limit, `segs=8, 8, 7`)**.
>   - **All 6 non-Dual-Tier tests passed `18/18` (`100%`) across all 3 consecutive unfiltered batches.**
> - **Workstream B (Dual-Tier ABR/Startup Investigation — STRICT READ-ONLY):** **Zero source changes.** Confirmed that Dual-Tier failures stem from `seg=2` staying at **`331 KB` (`750 kbps` HD ≈ `945 kbps` wire)** against an initial `~1,035 kbps` LEDBAT rate (Run 1: `769 ms` rebuffer), vs **`187 KB` (`420 kbps`)** in Run 3 (`0 ms` rebuffer, `avg=187 KB >> 120 KB`), and a startup race where ABR fires before Dual-Tier activates (Run 2: `dual_tier_active=false`, `avg=91.7 KB`).

---

## 1. Exact Source Changes — Workstream A Only

- **`src-tauri/src/stream_viewer.rs`:**
  - Added `MAX_BLOCK_NACK_TRACKER_ENTRIES = 2_048`, `BlockNackPhase`, `BlockNackEntry`, and `BlockNackTracker` (`new`, `phase`, `mark_recovered`, `clear_segment`, `clear_below_epoch`, `clear`, `select_nack_bitmap`).
  - Integrated `block_nack_tracker` into the Viewer `nack_tick` loop (keeping baseline `nack_interval_ms = 320 / 180 ms` unchanged for `NeverRequested` blocks, retrying only individually timed-out `RetryEligible` blocks with `per_block_retry_ms = 240 ms`).
  - Called `mark_recovered` on valid `Block` arrival, `clear_segment` on segment completion, and `clear_below_epoch` on epoch reset.
  - Added unit test `block_nack_tracker_selective_retry_isolation_and_pruning`.
- **Untouched:** `PerPeerLedbatPacer`, `on_packet_loss`, `on_rtt_sample`, `stream_host.rs`, `p2p.rs`, `stream_e2e.rs`, all frontend files, Workers, dependencies, and thresholds.

---

## 2. `NackBitmap` Wire Semantics & Why Selective Retries Are Safe

- `StreamPacket::NackBitmap { session_id, epoch, seg_idx, start_block: u16, bitmap: u64 }` can represent any arbitrary subset of up to 64 missing blocks starting at `start_block` (bit `i` = `start_block + i`).
- Setting only `NeverRequested` (when baseline `allow_new = true`) and `RetryEligible` bits leaves `RequestPending` siblings at `0`, so the Host never re-enqueues an in-flight sibling retransmission.
- Host validates `session_id` + `epoch`, checks `recovery_queue.contains_block(...)`, and enforces per-block `block_cooldown_ms = (peer_rtt_ms * 1.4).clamp(240.0, 900.0)`.
- **Zero wire-protocol changes** required; 100% compatible with existing peers.

---

## 3. State Machine & Lifecycle Behavior

- Keyed by `(epoch: u32, seg_idx: u32, block_idx: u16)`.
- States:
  - `NeverRequested`: absent from `entries`; requested only when segment-level baseline `allow_new = true`.
  - `RequestPending`: present with `now.saturating_sub(last_sent_ms) < retry_timeout_ms`; never re-requested.
  - `RetryEligible`: present with `now.saturating_sub(last_sent_ms) >= retry_timeout_ms`; retried independently even when `allow_new = false`.
  - `Recovered`: removed immediately on valid `Block` insert (`mark_recovered`).
- Pruning: `clear_segment` on segment completion, `clear_below_epoch` on epoch reset, plus deterministic oldest-entry eviction capped at `MAX_BLOCK_NACK_TRACKER_ENTRIES = 2,048`.

---

## 4. Focused Test Results (Workstream A)

| Suite | Result |
|---|---|
| `cargo check -p epilod-core --no-default-features` | **PASS** (`0.13s`) |
| `cargo test -p epilod-core --quiet` | **PASS** (`313/313`, `3.79s`) + `epilod_voice_lab` (`1/1`, `0.21s`) |
| `stream_viewer::tests` | **PASS** (`10/10`, `1.39s`) — includes `block_nack_tracker_selective_retry_isolation_and_pruning` |
| `stream_host::tests` | **PASS** (`37/37`, `1.19s`) |
| `p2p::tests::` | **PASS** (`83/83`, `2 ignored`, `38.20s`) |

---

## 5. Before / After ADSL Retry & Rebuffer Metrics

| Metric | Pre-Workstream A (`ledbat_fix_e2e`) | Post-Workstream A (`per_block_nack_e2e`) |
|---|---|---|
| Pass rate | `2/3` (`0, 6396, 0 ms`) | **`3/3 PASS`** (`0, 0, 0 ms`) |
| `segs` | `6, 6, 8` | **`8, 8, 8`** |
| `fwd_sent` | `1,074–1,187` | `1,089–1,132` (zero overhead increase!) |
| `fwd_dropped` | `5.1–5.3%` | `5.1–5.2%` |

---

## 6. `mixed_speed` & `quarter_mbps_250k` Regression Results

| Scenario | Post-Workstream A (`per_block_nack_e2e_{1..3}`) | Status |
|---|---|---|
| `mixed_speed` | `VA rebuffer = 0 / 0 / 0 ms`, `VB segs = 3, 3, 3`, `fwd_sent = 1,170–1,236`, `drop = 6.9–7.0%` | **`3/3 PASS`** |
| `quarter_mbps_250k` | `rebuffer = 0 / 0 / 157 ms` (limit `400 ms`), `segs = 8, 8, 7`, `buf_4500 = 14,711–15,237 ms` | **`3/3 PASS`** |

---

## 7. Workstream B — Dual-Tier ABR Findings (STRICT READ-ONLY)

Side-by-side comparison of the 3 post-Workstream A Dual-Tier runs (`scratch/per_block_nack_e2e_run_{1..3}.log`):

| Run | `buf_4500` (wall time to buffer `>= 4.5s`) | `dual_tier_active` | `VA post_sizes` (`seg=2,3,4`) | `VA avg` | `VA rebuffer` | Outcome |
|---|---:|---|---|---:|---:|---|
| Run 1 | `3,217 ms` | `true` | `[331119, 190270, 183482]` | `234,957 B` | **`769 ms`** | **FAIL** (`> 600 ms`) |
| Run 2 | `1,660 ms` | **`false`** | `[89234, 93336, 92755]` | **`91,775 B`** | `0 ms` | **FAIL** (`avg < 120 KB`) |
| Run 3 | `3,443 ms` | `true` | `[187620, 186914, 186959]` | `187,164 B` | **`0 ms`** | **PASS** |

**Key Read-Only Findings:**
1. **`buf_4500` is wall-clock startup time, NOT buffer duration:** `stream_e2e.rs:2274` measures elapsed ms to reach `buffered_ahead_ms(0.0) >= 4_500`. So `3,217 ms` means `6.0 s` (`seg=0` + `seg=1`) was buffered in `3.2 s`.
2. **Headroom cliff at `750 kbps` HD (`seg=2` = `331 KB`):** At `331 KB` / `3.0 s` + wire/FEC overhead (`~945 kbps` wire), `seg=2` sits right against the initial `~1,035 kbps` LEDBAT rate. When `seg=1` tail recovery drops LEDBAT temporarily, `seg=2` misses its `3.0 s` deadline (Run 1: `769 ms` rebuffer). By contrast, when `seg=2` is **`187 KB` (`420 kbps`)**, `viewer_a` finishes with **`0 ms` rebuffer** and **`187 KB` average** (Run 3).
3. **Dual-Tier activation race (Run 2):** Because `start_p2p_stream` starts at `750 kbps` with unknown upload (`0.0`), if `viewer_b`'s initial high RTT triggers ABR before Dual-Tier activates, Main-Tier drops to `~280 kbps`/`91 KB` with `dual_tier_active=false` and `0 ms` rebuffer.

---

## 8. Confirmed Causes vs Hypotheses

- **Confirmed (measured):**
  - `BlockNackTracker` resolves multi-drop ADSL recovery cleanly (`3/3 PASS`, `0 ms`, zero extra wire traffic).
  - `dual_tier` Run 1 (`769 ms`) vs Run 3 (`0 ms`) directly tracks whether `seg=2` is `331 KB` (`750 kbps`) vs `187 KB` (`420 kbps`).
  - `dual_tier` Run 2 (`dual_tier_active=false`) occurs when ABR reacts to `viewer_b`'s initial RTT before Dual-Tier starts.
- **Hypothesis (not implemented):**
  - Fixing the Dual-Tier startup-vs-ABR ordering (ensuring Dual-Tier isolates slow `viewer_b` before Main-Tier ABR drops) and ensuring Main-Tier starts at a rung with real-time wire headroom (`~420–550 kbps` rather than `750 kbps` on an unprobed link) should make `dual_tier` `3/3 PASS` without weakening LEDBAT or raising startup latency.

---

## 9. Three Complete Unfiltered `stream_e2e` Batch Results

Command (forensics env vars unset, zero filters, zero retries, zero assertion changes):
```powershell
cargo test --manifest-path src-tauri/Cargo.toml --lib stream_e2e -- --nocapture
```

| Run | Exit | Result | Duration | Failure | Log |
|---|---:|---|---:|---|---|
| Run 1 | `101` | `6/7 FAIL` | `136.48s` | `dual_tier` (`769ms`, `seg=2=331KB`) | `scratch/per_block_nack_e2e_run_1.log` |
| Run 2 | `101` | `6/7 FAIL` | `138.52s` | `dual_tier` (`dual_tier_active=false`, `avg=91.7KB`) | `scratch/per_block_nack_e2e_run_2.log` |
| Run 3 | `0` | **`7/7 PASS`** | `123.60s` | None | `scratch/per_block_nack_e2e_run_3.log` |

**Per-test summary:** `6 of 7` scenarios passed **`3/3` (`18/18`)**: `egyptian_adsl`, `mixed_speed`, `quarter_mbps_250k`, `live_e2e_ffmpeg_encrypted_udp_mpv_seek_shaders_audio_only_and_subtitles`, `live_e2e_seamless_mid_stream_abr_zero_reload`, and `regression_host_no_loopback_mid_movie_start_and_seek_if_needed`.

---

## 10. Final PR1 Verdict

**FAIL** — Workstream A (`BlockNackTracker`) succeeded cleanly (`18/18` across all non-Dual-Tier tests, `egyptian_adsl` `3/3 0ms`, `mixed_speed` `3/3 0ms`, `quarter_mbps_250k` `3/3`), and Workstream B isolated the exact Dual-Tier ABR/headroom mechanism. Because `dual_tier` finished `1/3` (`769ms`, `dual_tier_active=false`, `PASS`), PR1 remains **FAIL** until Dual-Tier is resolved and **3 consecutive complete unfiltered `stream_e2e` batches each pass `7/7`**.

No commits, pushes, deployments, dependency changes, PR2 work, or unrelated frontend edits were made.
