# Epilod Party — PR1 Egyptian ADSL & Dual-Tier Failure Forensics Report

## Verdict: **FAIL** (No code changes made in this forensic pass; awaiting approval for targeted follow-up fixes)

> **Executive Summary:**
> Both remaining failures were reproduced and captured with full wall-clock block-level forensics (`EPILOD_ABR_FORENSICS=1 EPILOD_250K_FORENSICS=1`) in 91 seconds. **They do NOT share a root cause, and neither is caused by NVENC, ABR restart, `nack_tick=100ms`, `tail_ms`, or the `<= 300 kbps` LEDBAT fix.**
> - **Egyptian ADSL (`trace_adsl_run_3.log`, `330 ms` FAIL vs `250 ms` limit):** A single interior block (`seg=2 b=110/118`) was dropped **3 consecutive times** by the Gilbert-Elliott burst-loss proxy (`orig` + `drop_n=39` + `drop_n=40`), waiting `~407 ms` between retries (`nack_interval_ms=320 ms` when `ahead_secs >= 2.0`).
> - **Dual-Tier (`trace_dual_run_1.log`, `1,059 ms` FAIL vs `600 ms` limit):** On `viewer_a`, `seg=1` tail recovery dropped LEDBAT rate **`1,035 kbps → 673 kbps` (`-35%`) in `200 ms`**. With `seg=2` at `328,146 B` (`750 kbps` HD ≈ `945 kbps` wire), transmission stretched to **`3,488 ms`** (`> 3,000 ms` segment duration), causing `mpv` to stall `728 ms` before `seg=2 b=298/299` even sent. A tail burst drop (`b=297/299`, `b=298/299`) then added `+266 ms`, totaling **`1,059 ms`**.
> - **`quarter_mbps_250k` (`3/3 PASS`, `0 ms` rebuffer)** and **`mixed_speed` (`3/3 PASS`)** remain untouched and verified.

---

## 1. Separate Root-Cause Analyses

### A. Egyptian ADSL (`330 ms` in `trace_adsl_run_3.log`)
- **Cause:** Triple consecutive burst drop on a single block (`seg=2 b=110/118`) combined with `407 ms` retry cadence.
- **Not caused by:** LEDBAT collapse (`rate` stayed `579–802 kbps`, well above `<= 300 kbps`), ABR restart (`kill_ms=0, total_ms=0`), or Dual-Tier.

### B. Dual-Tier (`1,059 ms` in `trace_dual_run_1.log`)
- **Cause:** Rapid double LEDBAT backoff on `viewer_a` (`1,035 kbps → 673 kbps` at `1798565174614ms`) while transmitting HD `seg=2` (`328,146 B`, `299` blocks), followed by a 3-packet tail burst drop (`drop_n=23, 24, 25`).
- **Not caused by:** NVENC contention, Low-Tier encoder interference, tier handback, or the `<= 300 kbps` LEDBAT fix (`viewer_a` remained at `673–1,146 kbps` throughout).

---

## 2. Exact Timelines for Every Captured Failure Event

> **Transparency note:** `scratch/ledbat_fix_e2e_run_{1,2,3}.log` were run with forensics flags unset, so they contain only summary counters (`adsl` Run 2: `6,396 ms` across 4 events, `buf_2500=6,048 ms`, `fwd_dropped=60 (5.2%)`; `dual_tier` Run 3: `1,072 ms` across 1 event, `buf_4500=3,157 ms`, `fwd_dropped=39 (2.2%)`). Fresh traces were captured in `scratch/trace_adsl_run_{1..3}.log` and `scratch/trace_dual_run_1.log`.

### Egyptian ADSL (`trace_adsl_run_3.log`, `330 ms`, `ev=1`)

| Wall Timestamp (`ms`) | Actor | Event | State |
|---:|---|---|---|
| `1798565153727` | Host | `ENQ seg=2` (`128,705 B`, `118 blks`) | `rate=614k`, `nq=0`, `rq=0` |
| `1798565155315` | Host | `TX seg=2 b=117/118 rec=false` | `rate=802k`, `rtt=131ms` |
| `1798565155734` | Host | `TX seg=2 b=110/118 rec=true` (retx #1) | `rate=682k`, `rtt=140ms` |
| `1798565155735` | Proxy | `DROP kind=burst drop_n=39 sent=702 len=1159` | **retx #1 dropped** |
| `1798565156142` | Host | `TX seg=2 b=110/118 rec=true` (retx #2) | `+408 ms`, `rate=579k`, `rtt=151ms` |
| `1798565156142` | Proxy | `DROP kind=burst drop_n=40 sent=729 len=1159` | **retx #2 dropped** |
| `1798565156344` | `mpv` | **`REBUF-START`** (`max_time=2.34s`) | waiting for `seg=2 b=110` |
| `1798565156549` | Host | `TX seg=2 b=110/118 rec=true` (retx #3) | `+407 ms`, `rate=648k`, `rtt=141ms` |
| `1798565156627` | Viewer | `SEG-COMPLETE seg=2` (`128,705 B`) | `+78 ms` after retx #3 |
| `1798565156674` | `mpv` | **`REBUF-END`** (`dur_ms=330`, `max_time=2.38s`) | `+47 ms` resume |

### Dual-Tier (`trace_dual_run_1.log`, `1,059 ms`, `ev=1`)

| Wall Timestamp (`ms`) | Actor | Event | State |
|---:|---|---|---|
| `1798565171982` | Viewer A | `SEG-COMPLETE seg=0` (`342,948 B`) | `+2,711 ms` (`< 3.0s`) |
| `1798565172927` | Host | `ABR-START 750k/720p→280k/360p` | `kill_ms=0`, `total_ms=0`, `handoff_seg=3` |
| `1798565174413` | Host | `ENQ seg=2` (`328,146 B`, `299 blks`) | `rate=1,035k`, `rtt=98ms` |
| `1798565174614` | Host | `TX seg=1 b=290/294 rec=true` | **`rate` dropped to `673k` (`-35%`)** |
| `1798565174676` | Viewer A | `SEG-COMPLETE seg=1` (`322,906 B`) | `+2,694 ms` (`< 3.0s`) |
| `1798565177106` | `mpv` | **`REBUF-START`** (`max_time=2.34s`) | `744 ms` before `seg=2` finished normal TX |
| `1798565177834` | Proxy | `DROP kind=burst drop_n=23 sent=992 len=1159` | `b=297/299` dropped |
| `1798565177850` | Host | `TX seg=2 b=298/299 rec=false` | `rate=956k`, `rtt=93ms` |
| `1798565177850` | Proxy | `DROP kind=burst drop_n=24 sent=993 len=405` | `b=298/299` dropped |
| `1798565178116` | Host | `TX seg=2 b=297/299 & b=298/299 rec=true` | `+266 ms` recovery |
| `1798565178164` | Viewer A | `SEG-COMPLETE seg=2` (`328,146 B`) | `+3,488 ms` total (`> 3.0s`) |
| `1798565178165` | `mpv` | **`REBUF-END`** (`dur_ms=1,059`, `max_time=2.38s`) | `+1 ms` resume |

---

## 3. Passing-vs-Failing Comparisons

### Egyptian ADSL

| Run | `buf_2500` | `fwd_sent` | `fwd_dropped` | `segs` | `rebuffers` | `rebuffer_ms` |
|---|---:|---:|---:|---:|---:|---:|
| `trace_adsl_run_1.log` (PASS) | `8,921 ms` | `1,130` | `58 (5.1%)` | `8` | `0` | `0 ms` |
| `trace_adsl_run_2.log` (PASS) | `7,447 ms` | `1,104` | `57 (5.2%)` | `8` | `0` | `0 ms` |
| `trace_adsl_run_3.log` (FAIL) | `6,141 ms` | `1,264` | `64 (5.1%)` | `6` | `1` | `330 ms` |
| `ledbat_fix_e2e_run_2.log` (FAIL) | `6,048 ms` | `1,144` | `60 (5.2%)` | `6` | `4` | `6,396 ms` |

### Dual-Tier

| Run | `buf_4500` | `VA seg=2` size | `VA post_sizes avg` | `VB segs` | `VA rebuffer_ms` |
|---|---:|---:|---:|---:|---:|
| `ledbat_fix_e2e_run_1.log` (PASS) | `3,030 ms` | `328,334 B` | `234,579 B` | `4` | `340 ms` |
| `ledbat_fix_e2e_run_2.log` (PASS) | `3,142 ms` | `332,558 B` | `234,891 B` | `3` | `246 ms` |
| `ledbat_fix_e2e_run_3.log` (FAIL) | `3,157 ms` | `332,053 B` | `235,830 B` | `4` | `1,072 ms` |
| `trace_dual_run_1.log` (FAIL) | `3,362 ms` | `328,146 B` | `199,276 B` | `3` | `1,059 ms` |

---

## 4. Packet Loss & Recovery Evidence

- **ADSL `trace_adsl_run_3.log`:** `b=110/118` dropped 3 times in a row (original + `drop_n=39` + `drop_n=40`), with `~407 ms` retry cadence (`155,734 → 156,142 → 156,549 ms`).
- **Dual-Tier `trace_dual_run_1.log`:** `b=297/299` (`drop_n=23`) and `b=298/299` (`drop_n=24`) dropped together at `1798565177834–1798565177850 ms`; both recovered simultaneously at `1798565178116 ms` (`+266 ms`), proving the `100 ms` `nack_tick` / `tail_ms` fix works rapidly.

---

## 5. LEDBAT & Queue Measurements

- **ADSL:** `rate=579–802 kbps`, `rtt=131–151 ms`, `rq=0` at stall. No low-rate collapse.
- **Dual-Tier `viewer_a`:** `rate=1,035 kbps` → **`673 kbps`** at `1798565174614 ms` (`rtt=93–98 ms`), recovering to `956 kbps` by `1798565177850 ms`. That temporary `35%` dip pushed `seg=2` (`328 KB` HD) past `3.0 s` (`3,488 ms`).
- **Dual-Tier `viewer_b`:** `rate=159–292 kbps`, `rtt=650–689 ms`, `drop=31.6%` (`queue` drops at `pending_ms=467–507 ms`), completely isolated from `viewer_a`'s pacer and queue.

---

## 6. Encoder & Tier Lifecycle Measurements

- `ABR-START → ABR-SPAWN-DONE` took `kill_ms=0, total_ms=0` in `trace_dual_run_1.log`.
- `viewer_a` remained on `tier=main` throughout; `viewer_b` remained on `tier=low` throughout. No tier flapping or NVENC contention contributed to either stall.

---

## 7. Interactions Between Recent Fixes

- **`<= 300 kbps` LEDBAT fix:** Did NOT trigger on `adsl` (`579–802 kbps`) or `dual_tier` `viewer_a` (`673–1,146 kbps`). Preserves `quarter_mbps_250k` at **`3/3 PASS (0 ms)`**.
- **`nack_tick=100ms` + `tail_ms=100ms`:** Verified effective on both `dual_tier` (`+266 ms` tail burst recovery) and `250k` (`+344 ms` tail recovery).
- **`SegmentMeta` scoping + peer lifecycle cleanup:** No stale metadata errors observed in any trace.

---

## 8. Exact Files and Changes

- **Source/test code changes in this forensic pass:** **None** (strictly read-only diagnostic capture + report).
- **Artifact created:** `docs/qa/VIDEO_STREAMING_PR1_ADSL_DUAL_TIER_FORENSICS_REPORT.md`.
- **Logs saved:** `scratch/trace_adsl_run_{1..3}.log`, `scratch/trace_dual_run_1.log`.

---

## 9. Regression Tests Added

None in this read-only forensic pass. Existing tests from prior passes (`same_epoch_abr_replacement_triggers_meta_refresh_and_completes_sha256`, `ledbat_low_rate_gentle_backoff_prevents_sub_realtime_collapse`) remain intact.

---

## 10. Full Test Results (Latest Verified Baseline)

| Suite | Result |
|---|---|
| `cargo check -p epilod-core --no-default-features` | **PASS** (`0.11s`) |
| `cargo test -p epilod-core --quiet` | **PASS** (`313/313`, `3.90s`) + `epilod_voice_lab` (`1/1`, `0.22s`) |
| `stream_viewer::tests` | **PASS** (`9/9`, `1.38s`) |
| `stream_host::tests` | **PASS** (`37/37`, `1.36s`) |
| `p2p::tests::` | **PASS** (`83/83`, `2 ignored`, `38.15s`) |

---

## 11. Three Consecutive Unfiltered `stream_e2e` Results (Latest Unchanged Codebase)

| Run | Exit | Result | Duration | Failure |
|---|---:|---|---:|---|
| Run 1 | `0` | **`7/7 PASS`** | `123.90s` | None |
| Run 2 | `101` | **`6/7 FAIL`** | `133.39s` | `egyptian_adsl` (`6,396 ms`, 4 events) |
| Run 3 | `101` | **`6/7 FAIL`** | `141.22s` | `dual_tier` (`1,072 ms`, 1 event) |

---

## 12. Remaining Limitations & Recommended Next Steps

1. **ADSL repeated-loss retry cadence:** Lowering `nack_interval_ms` from `320 ms` when a segment is missing a previously NACKed block (while keeping `block_cooldown_ms` RTT-bounded) would cut multi-drop recovery from `~407 ms`/retry to `~250 ms`/retry without increasing healthy-link overhead.
2. **Dual-Tier high-rate LEDBAT backoff (`> 300 kbps`):** Consider a short per-peer loss-backoff cooldown (`~1 RTT` or `250 ms`, matching `LOSS_BACKOFF_COOLDOWN_MS`) on `viewer_a` so two blocks dropped in the same burst during `seg=1` tail recovery cannot halve/crush rate by `-35%` (`1,035k → 673k`) in a single `200 ms` window.

---

## 13. Explicit Verdict

**FAIL** — Both remaining failure mechanisms are now proven with block-level timestamps and are independent of each other and of the `250 kbps` fix. Because no code changes were applied in this forensic pass, PR1 remains **FAIL** until targeted, approved fixes achieve **3 consecutive unfiltered `stream_e2e` runs at `7/7`**.
