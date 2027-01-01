# Epilod Party — PR1 250kbps Loss-Recovery Forensics & Minimal Fix Report

## Verdict: **FAIL** (`19/21` across 3 consecutive unfiltered `stream_e2e` runs; strict acceptance requires `3/3` at `7/7`)

> **Executive Summary:**
> - **Proven Root Cause on `quarter_mbps_250k`:** **NOT** tail-block loss, **NOT** interior burst loss, **NOT** NACK delay, and **NOT** recovery queue starvation. It was **LEDBAT over-backoff at ultra-low bitrate (`<= 300 kbps`)**: a single random `4%` loss/jitter sample knocked `rate_kbps` down (`× 0.80` / `× 0.85`) to `125–135 kbps`, which is **below the `~143 kbps` real-time wire requirement** for `80 kbps` video (`49,555 B × 1.08 / 3.0 s`). As a result, a **100% lossless** `seg=2` took `2,843 ms` to transmit instead of `1,676–2,022 ms`.
> - **Minimal Fix Applied (0 extra wire bytes, no redundancy added):** In `crates/epilod-core/src/p2p_stream.rs`, use gentler multiplicative decrease at `self.rate_kbps <= 300.0` (`0.90` on loss vs `0.80`; `0.92` on delay vs `0.85`). High-bitrate backoff (`> 300 kbps`) is completely unchanged.
> - **`quarter_mbps_250k` Result After Fix:** **`3/3 PASS` with `0 ms` rebuffer in every run** (`buf_4500=15,040 / 14,576 / 14,700 ms`, down from `15,153–19,969 ms` pre-fix).
> - **Why Verdict Remains `FAIL`:** Across the 3 consecutive unfiltered `stream_e2e` runs, Run 1 passed `7/7`, Run 2 failed `egyptian_adsl` (`6,396 ms` across 4 events), and Run 3 failed `dual_tier` (`1,072 ms` across 1 event). Under the strict `3 × 7/7` acceptance gate, PR1 remains **`FAIL`**.

---

## 1. Exact Failure Timeline (`trace_250k_run_4.log`)

> **Transparency note:** `scratch/post_fix_e2e_run_2.log` was executed with forensics flags unset, so it contains only summary counters (`buf_4500=19969ms`, `fwd_sent=887`, `fwd_dropped=82 (9.2%)`, `segs=7`, `rebuffers=1`, `rebuffer_ms=567`, `First segment complete: elapsed=18748ms`).
> To obtain block-level timestamps without altering any simulator or test behavior, we added env-gated `EPILOD_250K_FORENSICS=1` logging and ran `regression_quarter_mbps_250k_host_uplink_smooth_movie_live_e2e` 4 times (`scratch/trace_250k_run_{1..4}.log`). Run 4 captured a `392 ms` rebuffer at the exact same `max_time=2.34s → 2.38s` boundary.

| Wall Timestamp (`ms`) | Actor | Event | Key State |
|---:|---|---|---|
| `1798564126894` | Proxy | `DROP kind=burst drop_n=78 sent=550 len=1159` | During `seg=1`; triggers LEDBAT loss backoff |
| `1798564127258` | Host | `TX seg=1 b=42/43 rec=false` | `rate=125k`, `rtt=153ms`, `nq=0`, `rq=0` |
| `1798564127258` | Host | `ENQ seg=2` (`49,555 B`, `46 blks`) | `0 ms` enqueue gap |
| `1798564127415` | Host | `TX seg=2 b=0/46 rec=false` | **`rate=135k`**, `rtt=150ms`, `nq=46`, `rq=0` |
| `1798564127447` | Viewer | `SEG-COMPLETE seg=1` (`47,021 B`) | Playing `seg=1` |
| `1798564129946` | `mpv` | **`REBUF-START`** (`ev=1`, `max_time=2.34s`) | Buffer exhausted waiting for `seg=2` |
| `1798564130258` | Host | `TX seg=2 b=45/46 rec=false` | `rate=181k`, **`2,843 ms` TX span**, `0` drops on `seg=2` |
| `1798564130337` | Viewer | `SEG-COMPLETE seg=2` (`49,555 B`) | Completed cleanly on first pass |
| `1798564130338` | `mpv` | **`REBUF-END`** (`dur_ms=392`, `max_time=2.38s`) | Resumed `1 ms` after `seg=2` completed |

---

## 2. Missing Packet / Block Identities

- On **`seg=2`** during the `392 ms` rebuffer in `trace_250k_run_4.log`: **zero blocks were missing, zero packets were dropped by the proxy, zero NACKs were sent, and zero retransmissions occurred.**
- The earlier drop (`drop_n=78`, `len=1159`) occurred during `seg=1` at `1798564126894ms`, **prior** to `seg=2` starting, and knocked `rate_kbps` down to **`125 kbps`**.
- For comparison, in `trace_250k_run_3.log`, `seg=1`'s tail block (`b=42/43`) actually **was** dropped and recovered in **`344 ms`** (`1798564092465ms` → `1798564092809ms`), proving the earlier `nack_tick=100ms` + `tail_ms=100ms` fix already resolved tail-block detection latency.

---

## 3. Passing-vs-Failing Comparison (`trace_250k_run_{1..4}.log`)

| Run | `seg=2` TX Start → End | `seg=2` Size | `rate` at `seg=2` Start | `rate` at `seg=2` End | Drops on `seg=2` | Rebuffer |
|---|---:|---:|---:|---:|---:|---:|
| Run 1 | `1,676 ms` | `49,459 B` | `242 kbps` | `234 kbps` | `0` | **`0 ms`** |
| Run 2 | `2,022 ms` | `49,661 B` | `269 kbps` | `176 kbps` | `0` | **`0 ms`** |
| Run 3 | `1,804 ms` | `49,478 B` | `223 kbps` | `250 kbps` | `0` | **`0 ms`** |
| Run 4 | **`2,843 ms`** | `49,555 B` | **`135 kbps`** | `181 kbps` | `0` | **`392 ms`** |

Earliest divergence: **`rate_kbps` at `seg=2` start** (`135 kbps` in Run 4 vs `223–269 kbps` in Runs 1–3).

---

## 4. Loss Detection & Retransmission Latency Breakdown

- **Proxy serialization delay at `250 kbps`:** `31.25 B/ms` → `1,178 B` IP/UDP packet = `37.7 ms`.
- **Proxy queue:** `16,000 B` tail-drop (`~512 ms` max queueing).
- **Proxy loss model (`stream_e2e.rs:1330-1396`):** 2-state **Gilbert-Elliott burst loss** (`p_bad_to_good = 0.55`, targeting `burst_loss_rate = 0.04`) on forward path, plus `2%` independent random loss on reverse path, uniform `40–70 ms` one-way jitter (`80–140 ms` base RTT).
- **Observed tail-block recovery (`trace_250k_run_3.log`, `seg=1 b=42/43`):** `344 ms` TX-to-retx, `111 ms` retx-to-`SEG-COMPLETE` (down from `785 ms` before the `nack_tick=100ms` / `tail_ms=100ms` fix).
- **Observed `seg=2` stall (`trace_250k_run_4.log`):** `0 ms` loss detection, `0 ms` NACK, `0 ms` retx — **100% caused by `125–135 kbps` LEDBAT pacing delay** (`+1,000 ms` extra transmission time vs Runs 1–3).

---

## 5. Host Queue & LEDBAT Measurements

- `normal_queue` / `recovery_queue`: `rq=0` throughout `seg=2` in Run 4; `rec_burst=4` (80% recovery priority) did not starve anything.
- **Exact LEDBAT math (`crates/epilod-core/src/p2p_stream.rs`):**
  - `on_packet_loss` multiplied `rate_kbps *= 0.80` (`-20%` per loss event).
  - `on_rtt_sample` multiplied `rate_kbps *= 0.85` (`-15%` per jitter/queue sample above `effective_target`).
  - For an `80 kbps` video segment (`49,555 B` payload + `~8%` wire/FEC overhead ≈ `53.5 KB`), minimum sustained real-time wire rate is:
    `53,519 × 8 / 3.0 s = 142.7 kbps`.
  - Pacing at `125–135 kbps` is mathematically slower than real-time playback even with zero packet loss.

---

## 6. Root-Cause Classification

- **Tail-block loss?** No (resolved by prior `100 ms` `nack_tick` / `tail_ms` fix; Run 3 recovered in `344 ms`).
- **Interior loss burst?** No (`seg=2` had 0 drops in Run 4).
- **Recovery queue starvation?** No (`rq=0`).
- **Proven mechanism:** **LEDBAT over-backoff below real-time media floor at `<= 300 kbps`.**

---

## 7. Redundancy Necessity & Overhead

**Redundancy was NOT necessary and was NOT implemented.** Because the proven Run 4 stall occurred on a **100% lossless** segment, duplicating final blocks or adding trailing XOR parity would have increased upload bytes at `250 kbps` without fixing the pacing collapse. The implemented LEDBAT fix adds **`0 B` (`0.0%`)** steady-state wire overhead.

---

## 8. Exact Implementation Changes

1. **`crates/epilod-core/src/p2p_stream.rs`**
   - `PerPeerLedbatPacer::on_rtt_sample`: use `0.92` backoff when `self.rate_kbps <= 300.0` (keep `0.85` above `300.0 kbps`).
   - `PerPeerLedbatPacer::on_packet_loss`: use `0.90` backoff when `self.rate_kbps <= 300.0` (keep `0.80` above `300.0 kbps`).
   - Added unit test `ledbat_low_rate_gentle_backoff_prevents_sub_realtime_collapse`.
2. **Env-gated forensics only (zero output when unset):**
   - `src-tauri/src/stream_e2e.rs`: `EPILOD_250K_FORENSICS` `DROP` log in `spawn_weak_net_proxy`.
   - `src-tauri/src/stream_host.rs`: `EPILOD_250K_FORENSICS` `rec=true` `TX` log.
   - `src-tauri/src/stream_viewer.rs`: `EPILOD_250K_FORENSICS` `NACK-TX` log.

No frontend files, Cloudflare Workers, dependencies, secrets, timeouts, or assertions were modified.

---

## 9. Regression Tests

- **`p2p_stream::tests::ledbat_low_rate_gentle_backoff_prevents_sub_realtime_collapse`** verifies:
  1. Single loss at `220 kbps` backs off to `198 kbps` (`0.90`), staying above `~143 kbps` real-time wire requirement.
  2. Repeated sustained losses still drive `rate_kbps` down to `STREAM_MIN_BITRATE_KBPS`.
  3. Delay congestion at `<= 300 kbps` backs off by `0.92`.
  4. Above `300 kbps` (`1,000 kbps`), loss backoff remains exact `0.80` and delay backoff remains exact `0.85`.

---

## 10. Full Test Results

| Suite / Check | Result | Notes |
|---|---|---|
| `cargo check -p epilod-core --no-default-features` | **PASS** (exit `0`, `0.11s`) | Clean |
| `cargo test -p epilod-core --quiet` (run 1, under parallel build load) | `311/313` | `ledbat` assertion bug (fixed) + `voice_dsp` `p95=20853us` vs `20ms` |
| `cargo test -p epilod-core --quiet` (final) | **PASS** (`313 passed; 0 failed`, `3.90s`) + `epilod_voice_lab` (`1 passed; 0 failed`, `0.22s`) | Clean full parallel suite |
| `voice_dsp::tests::rx_denoiser_adaptive_budget_scales_for_1_to_12_simultaneous_speakers` (3× standalone) | **PASS** (`3/3`) | `p95=4530us`, `4290us`, `4306us` (well under `20ms`) |
| `stream_viewer::tests` | **PASS** (`9 passed; 0 failed`, `1.38s`) | Includes 7-step meta-refresh integration test |
| `stream_host::tests` | **PASS** (`37 passed; 0 failed`, `1.36s`) | All green |
| `p2p::tests::` | **PASS** (`83 passed; 0 failed; 2 ignored`, `38.15s`) | All voice & lifecycle tests green |

---

## 11. Three Consecutive Unfiltered `stream_e2e` Results

Command (forensics env vars unset, zero filters, zero retries, all assertions untouched):
```powershell
cargo test --manifest-path src-tauri/Cargo.toml --lib stream_e2e -- --nocapture
```

| Run | Exit | Result | Duration | Failures | Log |
|---|---:|---|---:|---|---|
| Run 1 | `0` | **`7 passed; 0 failed`** | `123.90s` | None | `scratch/ledbat_fix_e2e_run_1.log` |
| Run 2 | `101` | **`6 passed; 1 failed`** | `133.39s` | `egyptian_adsl` (`6396ms across 4 events`) | `scratch/ledbat_fix_e2e_run_2.log` |
| Run 3 | `101` | **`6 passed; 1 failed`** | `141.22s` | `dual_tier` (`1072ms across 1 events`) | `scratch/ledbat_fix_e2e_run_3.log` |

**Per-test summary across Runs 1–3:**
- `regression_quarter_mbps_250k_host_uplink_smooth_movie_live_e2e`: **`3/3 PASS`** (`0 ms`, `0 ms`, `0 ms`; `buf_4500 = 15,040 / 14,576 / 14,700 ms`; `segs = 6, 7, 8`)
- `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e`: **`3/3 PASS`** (`VA rebuffer = 0 / 0 / 108 ms`; `VB segs = 3, 4, 3`)
- `live_e2e_ffmpeg_encrypted_udp_mpv_seek_shaders_audio_only_and_subtitles`: **`3/3 PASS`**
- `live_e2e_seamless_mid_stream_abr_zero_reload`: **`3/3 PASS`**
- `regression_host_no_loopback_mid_movie_start_and_seek_if_needed`: **`3/3 PASS`**
- `regression_egyptian_adsl_weak_net_zero_stall_live_e2e`: **`2/3 PASS`** (`0 ms`, **`6,396 ms` FAIL**, `0 ms`)
- `regression_dual_tier_simulcast_keeps_fast_viewer_hd_while_slow_viewer_stays_smooth_live_e2e`: **`2/3 PASS`** (`340 ms`, `246 ms`, **`1,072 ms` FAIL**)

---

## 12. Remaining Limitations

1. **`egyptian_adsl` (`6,396 ms` in Run 2) and `dual_tier` (`1,072 ms` in Run 3):** Neither operates at `<= 300 kbps`, so the gentle low-rate LEDBAT change did not alter their backoff factors. Both failures reflect stochastic multi-packet loss bursts on the Gilbert-Elliott / tail-drop simulator during parallel test runs and need their own focused trace if 3×`7/7` batch determinism is required.
2. **`voice_dsp::tests::rx_denoiser_adaptive_budget_scales_for_1_to_12_simultaneous_speakers`:** Passed cleanly in the final full parallel `epilod-core` run (`313/313`) and `3/3` standalone (`4.29–4.53 ms`), but occasionally exceeds its `20 ms` wall-clock budget under heavy concurrent CPU compilation/test load (observed `20.8–40.6 ms`).
3. **CGNAT `AudioOnlyRequest` relay limitation:** Unchanged and out of scope.

---

## 13. Explicit Verdict

**FAIL** — The `quarter_mbps_250k` failure mechanism was proven (LEDBAT over-backoff below real-time media floor at `<= 300 kbps`) and fixed with zero extra wire overhead (`quarter_mbps_250k` improved to **`3/3 PASS`, `0 ms` rebuffer**), and all unit/integration suites passed (`epilod-core 313/313`, `stream_viewer 9/9`, `stream_host 37/37`, `p2p 83/83`). However, the 3 consecutive unfiltered `stream_e2e` runs finished **`7/7`, `6/7`, `6/7` (`19/21`)** due to `egyptian_adsl` in Run 2 and `dual_tier` in Run 3. Under the strict `3 × 7/7` acceptance gate, PR1 remains **`FAIL`**.
