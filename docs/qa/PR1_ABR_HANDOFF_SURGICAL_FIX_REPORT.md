# Epilod Party — PR1 Surgical ABR Handoff Correction Report

## Verdict: **PASS** (**`21/21`** — 3 consecutive complete, unfiltered `stream_e2e` batches each passed **`7/7`**, exit `0`)

> **Executive Summary:**
> - **Surgical Fix (`compute_abr_handoff_seg` in `src-tauri/src/stream_host.rs`):** Replaced both duplicated inline handoff calculations (`pre_handoff` and `handoff_seg`) with a single pure, unit-tested helper. On the very first ABR downgrade (`last_abr_handoff_seg == 0 && is_downgrade`) while `unsent_next == 2`, unsent `seg=2` is replaced immediately at the new bitrate (`handoff_seg = 2`) instead of bumping to `handoff_seg = 3` and locking an oversized `326 KB` / `750 kbps` segment into the pipeline.
> - **Directly observed live in production E2E:** Both Run 1 and Run 3 executed **`ABR seamless continuation (same epoch=1, handoff_seg=2, handoff_secs=6.01s)`**, keeping `seg=2` at `189–192 KB` (`420 kbps`) with **`0 ms` rebuffer in all 3 Dual-Tier runs**.
> - **All unit & integration suites passed:** `epilod-core 313/313` (+ `epilod_voice_lab 1/1`), `stream_viewer 10/10`, `stream_host 38/38`, `p2p 83/83`.
> - **All 3 consecutive unfiltered `stream_e2e` batches passed `7/7` (`21/21` total, exit `0`, zero retries, zero filters, zero assertion/timeout changes).**

---

## 1. Exact Source Changes

- **`src-tauri/src/stream_host.rs`:**
  - Added pure helper `pub(crate) fn compute_abr_handoff_seg(encoded_next: u32, unsent_next: u32, last_abr_handoff_seg: u32, is_downgrade: bool) -> u32`.
  - Updated both `pre_handoff` and `handoff_seg` inside `adapt_bitrate_in_place_with_actor` to call `compute_abr_handoff_seg` consistently.
  - Added unit test `stream_host::tests::compute_abr_handoff_seg_replaces_unsent_seg2_on_first_downgrade`.
- **Completely untouched:** `BlockNackTracker`, `PerPeerLedbatPacer`, NACK timing/retry policy, the `380 kbps` Dual-Tier threshold, wire protocol, E2E assertions/thresholds/timeouts, frontend files, Workers, dependencies, and secrets.

---

## 2. How Transmission State Is Determined

Authoritative state is `next_send_seg_atomic`, maintained exclusively by `sync_next_send_seg_atomic!` (`src-tauri/src/stream_host.rs:2174-2186`):
- `next_send_seg_atomic` stores the `MAX` `peer_next_seg` cursor across all active peers (plus `relay_next_seg`).
- Any segment index `>= unsent_next` has **not yet been enqueued or transmitted to any peer**.
- The moment `enqueue_seg_for_peer!(peer, 2)` executes, `peer_next_seg` advances to `3` and `unsent_next` becomes `3`.
- Therefore:
  - `unsent_next == 2` proves `seg=2` is **encoded only** (not yet enqueued/transmitted) and `seg=1` is already queued/in-flight as the playback cushion — safe to replace at `420 kbps`.
  - `unsent_next >= 3` proves `seg=2` is **already enqueued or partially/fully transmitted** — preserves the existing `+1` cushion (`unsent_next + 1`).

---

## 3. Tests Added & Unit/Integration Results

- **`stream_host::tests::compute_abr_handoff_seg_replaces_unsent_seg2_on_first_downgrade`:**
  1. `unsent_next=2`, first downgrade (`last_abr_handoff_seg=0, is_downgrade=true`) → replaces `seg=2`.
  2. `unsent_next=3` (`seg=2` already enqueued/partially transmitted) → preserves `+1` cushion (`4`).
  3. Upgrade (`is_downgrade=false`) at `unsent_next=2` → preserves `+1` cushion (`3`).
  4. Existing `handoff_seg=1` behavior unchanged (`1`).
  5. Repeated ABR transitions stay strictly monotonic (`> last_abr_handoff_seg`).
  6. Out-of-range fallback (`unsent_next == 0` or `> encoded_next`) uses `encoded_next`.

| Suite | Result | Duration |
|---|---|---:|
| `cargo check -p epilod-core --no-default-features` | **PASS** (exit `0`) | `0.11s` |
| `cargo test -p epilod-core --quiet` | **PASS** (`313 passed; 0 failed`) + `epilod_voice_lab` (`1/1`) | `3.61s` |
| `stream_viewer::tests` | **PASS** (`10 passed; 0 failed`) | `1.39s` |
| `stream_host::tests` | **PASS** (`38 passed; 0 failed`) | `1.20s` |
| `p2p::tests::` | **PASS** (`83 passed; 0 failed; 2 ignored`) | `38.26s` |

---

## 4. Before / After `handoff_seg` & `seg=2` Sizes (Dual-Tier)

| Run | Before (`dual_tier_fix_e2e_{1..3}`) | After (`handoff_fix_e2e_{1..3}`) |
|---|---|---|
| Run 1 | `handoff_seg=1`, `seg=2=189,093 B`, `0 ms` (PASS) | **`handoff_seg=2`**, `seg=2=189,169 B`, **`0 ms` (PASS)**, `VB segs=5` |
| Run 2 | `handoff_seg=1`, `seg=2=189,957 B`, `253 ms` (PASS) | `handoff_seg=1`, `seg=2=187,533 B`, **`0 ms` (PASS)**, `VB segs=4` |
| Run 3 | **`handoff_seg=3`**, **`seg=2=326,091 B`**, **`1,405 ms` (FAIL)** | **`handoff_seg=2`**, `seg=2=192,352 B`, **`0 ms` (PASS)**, `VB segs=4` |
| `dual_tier_active` | `3/3 true` | **`3/3 true`** |
| `VA rebuffer` | `0 / 253 / 1,405 ms` (`2/3`) | **`0 / 0 / 0 ms` (`3/3 PASS`)** |

---

## 5. Three Complete Unfiltered `stream_e2e` Batch Results

Command (forensics env vars unset, zero filters, zero retries, zero assertion/timeout changes):
```powershell
cargo test --manifest-path src-tauri/Cargo.toml --lib stream_e2e -- --nocapture
```

| Batch | Exit | Result | Duration | Log |
|---|---:|---|---:|---|
| Run 1 | **`0`** | **`7 passed; 0 failed`** | `124.80s` | `scratch/handoff_fix_e2e_run_1.log` |
| Run 2 | **`0`** | **`7 passed; 0 failed`** | `131.34s` | `scratch/handoff_fix_e2e_run_2.log` |
| Run 3 | **`0`** | **`7 passed; 0 failed`** | `155.71s` | `scratch/handoff_fix_e2e_run_3.log` |

**Per-scenario across all 3 runs (`21/21`):**
- `regression_dual_tier_simulcast_keeps_fast_viewer_hd_while_slow_viewer_stays_smooth_live_e2e`: **`3/3 PASS`** (`0, 0, 0 ms`, `VB segs=5, 4, 4`, `dual_tier_active=true 3/3`)
- `regression_quarter_mbps_250k_host_uplink_smooth_movie_live_e2e`: **`3/3 PASS`** (`0, 0, 0 ms`, `segs=8, 7, 7`)
- `regression_egyptian_adsl_weak_net_zero_stall_live_e2e`: **`3/3 PASS`** (`0, 152, 0 ms`, `segs=8, 8, 6`)
- `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e`: **`3/3 PASS`** (`0, 0, 579 ms`, `VB segs=3, 3, 3`)
- `live_e2e_ffmpeg_encrypted_udp_mpv_seek_shaders_audio_only_and_subtitles`: **`3/3 PASS`**
- `live_e2e_seamless_mid_stream_abr_zero_reload`: **`3/3 PASS`**
- `regression_host_no_loopback_mid_movie_start_and_seek_if_needed`: **`3/3 PASS`**

---

## 6. Remaining Notes / Non-Blocking Limitations

- **Egyptian ADSL:** Passed `3/3` (`0, 152, 0 ms`); under sustained Gilbert-Elliott burst loss, occasional single-event recovery latency up to `~150–200 ms` remains possible.
- **`mixed_speed` Run 3 (`579 ms` vs `600 ms` limit):** Passed all 3 batches (`0, 0, 579 ms`) with `VB segs=3` in every run; Run 3 experienced slower startup (`buf_2500=14,069 ms` vs `4,561–5,307 ms`).
- **CGNAT `AudioOnlyRequest` relay limitation:** Unchanged and explicitly out of PR1 scope.

---

## 7. Explicit PR1 Verdict

**PASS** — All unit/integration suites are green (`epilod-core 313/313`, `epilod_voice_lab 1/1`, `stream_viewer 10/10`, `stream_host 38/38`, `p2p 83/83`), `cargo check -p epilod-core --no-default-features` exited `0`, and **all 3 consecutive complete, unfiltered `stream_e2e` batches passed `7/7` (`21/21`, `run_1=0, run_2=0, run_3=0`)**.

No commits, pushes, deployments, releases, PR2 work, dependency changes, or unrelated frontend edits were made.
