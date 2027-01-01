# Epilod Party — PR1 Dual-Tier Startup Race & Main-Tier Headroom Fix Report

## Verdict: **FAIL** (`19/21` across 3 consecutive unfiltered `stream_e2e` batches; acceptance requires `3 × 7/7 = 21/21`)

> **Executive Summary:**
> - **Startup race (`dual_tier_active=false`) — FIXED:** Found and closed the **`321–380 kbps` dead zone** in `evaluate_dual_tier_split` (`src-tauri/src/stream_host.rs:112`). Scaling the slow-peer isolation threshold to `<= 380 kbps` when `current_target_kbps >= 600` (keeping `<= 320 kbps` below `600k`) made **`dual_tier_active=true` in `3/3` batches** (up from `1/3` in `per_block_nack_e2e`).
> - **`dual_tier` slow-viewer isolation improved:** `VB segs=4, 5, 5` (up from `3, 4, 4`).
> - **All unit/integration suites passed:** `epilod-core 313/313` (+ `epilod_voice_lab 1/1`), `stream_viewer 10/10`, `stream_host 37/37`, `p2p 83/83`.
> - **Why PR1 remains `FAIL` (`19/21`: `7/7, 6/7, 6/7`):**
>   - Run 2 failed `egyptian_adsl` (`4,085 ms` across 2 events).
>   - Run 3 failed `dual_tier` (`1,405 ms` across 1 event) — **the exact case where `seg=2` remained `326 KB` (`750 kbps`) instead of `186–190 KB` (`420 kbps`).**

---

## 1. Confirmed Root Causes vs Hypotheses

### Confirmed from Source & Logs
1. **Dual-Tier startup dead zone (`stream_host.rs:112`):**
   - `evaluate_dual_tier_split` previously required `*rate_kbps <= 320.0` to isolate a slow viewer, while `has_fast` required `*rate_kbps >= 450.0`.
   - In `per_block_nack_e2e_run_2.log`, when `viewer_b` dropped through `321–380 kbps` before hitting `320.0`, `evaluate_dual_tier_split` returned `vec![]`, so `use_main_tier_only = false` and `viewer_b` forced Main-Tier from `750k → 180k` (`< 280k`), permanently disabling Dual-Tier (`dual_tier_active=false`, `avg=91,775 B`).
   - **Verified fixed:** With `slow_thresh_kbps = 380.0` at `current_target_kbps >= 600`, `dual_tier_active=true` in **`3/3` post-fix batches**.
2. **`seg=2` size threshold in Dual-Tier:**
   - Every post-fix run where `seg=2` was **`186–190 KB` (`420 kbps`)** passed with `0–253 ms` rebuffer (`Run 1: 0 ms`, `Run 2: 253 ms`).
   - Every run where `seg=2` was **`326–331 KB` (`750 kbps`)** rebuffered `769–1,428 ms` (`Run 3: 1,405 ms`), because `750 kbps` HD + wire/FEC overhead (`~945 kbps`) has almost zero headroom above the initial LEDBAT pacing rate.
3. **`buf_4500` semantics:** `stream_e2e.rs:2274` measures wall-clock time to reach `buffered_ahead_ms(0.0) >= 4_500`, not buffer duration.

### Hypotheses (Not Implemented)
- A principled cold-start rung/ramp policy for unprobed (`upload_kbps == 0.0`) transcode streams could start below `750 kbps` and probe upward once sustained LEDBAT headroom is confirmed — left unimplemented here to avoid silently overriding explicit caller bitrate targets (`750 kbps`) in `start_p2p_stream`.

---

## 2. Exact Source Files and Changes

- **`src-tauri/src/stream_host.rs`:**
  - Updated `evaluate_dual_tier_split` to use `slow_thresh_kbps = 380.0` when `current_target_kbps >= 600` (keeping `320.0` below `600k`).
  - Added startup dead-zone regression assertions to `stream_host::tests::evaluate_dual_tier_split_isolates_slow_peer_only_when_host_healthy`.
- **Preserved untouched:** `BlockNackTracker`, `PerPeerLedbatPacer`, NACK timing, wire protocol, E2E assertions/thresholds/timeouts, frontend files, Workers, and dependencies.

---

## 3. Tests Added & Results

| Suite / Test | Result | Notes |
|---|---|---|
| `cargo check -p epilod-core --no-default-features` | **PASS** (`0.12s`) | Clean |
| `cargo test -p epilod-core --quiet` | **PASS** (`313/313`, `3.80s`) + `epilod_voice_lab` (`1/1`, `0.20s`) | Clean |
| `stream_viewer::tests` | **PASS** (`10/10`, `1.39s`) | Preserves `BlockNackTracker` & meta-refresh tests |
| `stream_host::tests` | **PASS** (`37/37`, `1.21s`) | Includes new `360 kbps` dead-zone regression assertions |
| `p2p::tests::` | **PASS** (`83/83`, `2 ignored`, `38.28s`) | Voice & lifecycle green |

---

## 4. Before / After Metrics

### Dual-Tier Startup Race (`dual_tier_active`)

| Metric | Pre-Fix (`per_block_nack_e2e_{1..3}`) | Post-Fix (`dual_tier_fix_e2e_{1..3}`) |
|---|---|---|
| `dual_tier_active=true` | `2/3` (`true, false, true`) | **`3/3`** (`true, true, true`) |
| `VA post_sizes avg` | `234K, 91.7K (FAIL), 187K` | **`185.9K, 187.4K, 233.8K`** |
| `VB segs` | `4, 3, 4` | **`4, 5, 5`** |
| `VA rebuffer` | `769 ms (FAIL), 0 ms, 0 ms` | **`0 ms, 253 ms, 1,405 ms (FAIL)`** |
| Pass rate | `1/3` | **`2/3`** |

### Non-Dual-Tier Stability

| Scenario | Post-Fix (`dual_tier_fix_e2e_{1..3}`) | Status |
|---|---|---|
| `quarter_mbps_250k` | `0 ms, 0 ms, 272 ms` (limit `400 ms`), `segs=7, 7, 7` | **`3/3 PASS`** |
| `mixed_speed` | `30 ms, 0 ms, 0 ms`, `VB segs=3, 3, 3` | **`3/3 PASS`** |
| `egyptian_adsl` | `0 ms, 4,085 ms (FAIL), 0 ms`, `segs=8, 6, 8` | `2/3 PASS` |

---

## 5. Three Complete Unfiltered `stream_e2e` Batch Results

Command (exact, unfiltered, forensics env vars unset, no retries):
```powershell
cargo test --manifest-path src-tauri/Cargo.toml --lib stream_e2e -- --nocapture
```

| Run | Exit | Result | Duration | Failure | Log |
|---|---:|---|---:|---|---|
| Run 1 | `0` | **`7/7 PASS`** | `129.84s` | None | `scratch/dual_tier_fix_e2e_run_1.log` |
| Run 2 | `101` | `6/7 FAIL` | `141.21s` | `egyptian_adsl` (`4,085 ms`, 2 events) | `scratch/dual_tier_fix_e2e_run_2.log` |
| Run 3 | `101` | `6/7 FAIL` | `128.60s` | `dual_tier` (`1,405 ms`, `seg=2=326 KB`) | `scratch/dual_tier_fix_e2e_run_3.log` |

---

## 6. Remaining Risks & Limitations

1. **Dual-Tier `seg=2 = 326–331 KB` (`750 kbps` HD) headroom cliff:** When ABR transitions after `seg=2` is already encoded/enqueued at `750 kbps`, `viewer_a` faces a `~945 kbps` wire requirement and stalls (`1,405 ms` in Run 3). When `seg=2` is `186–190 KB` (`420 kbps`), `viewer_a` passes smoothly (`0–253 ms`).
2. **Egyptian ADSL rare multi-drop burst (`4,085 ms` in Run 2):** Under `5%` Gilbert-Elliott burst loss and `80–140 ms` base RTT, occasional multi-packet bursts during `seg=0..2` can still exceed the strict `250 ms` ceiling even with `BlockNackTracker` active.
3. **CGNAT `AudioOnlyRequest` relay limitation:** Unchanged and out of scope.

---

## 7. Explicit PR1 Verdict

**FAIL** — The Dual-Tier startup dead-zone race is fixed (`dual_tier_active=true` in **`3/3`** runs, `dual_tier` improved `1/3 → 2/3`, `quarter_mbps_250k` **`3/3`**, `mixed_speed` **`3/3`**), and all unit/integration suites are green. Because the 3 consecutive unfiltered `stream_e2e` batches finished **`7/7`, `6/7`, `6/7` (`19/21`)**, PR1 remains **FAIL** under the strict `21/21` acceptance requirement.

No commits, pushes, deployments, PR2 work, or unrelated frontend edits were made.
