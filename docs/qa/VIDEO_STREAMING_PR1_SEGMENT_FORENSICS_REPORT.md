# Epilod Party — PR1 Deep Segment Completion Forensics Report

**Date:** 2026-12-29  
**Predecessor Report:** [VIDEO_STREAMING_PR1_FINAL_CORRECTIVE_REPORT.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/VIDEO_STREAMING_PR1_FINAL_CORRECTIVE_REPORT.md) (`FAIL`)  
**Final Verdict:** **FAIL** *(the primary `Viewer B` `segs=0` / `262× BLK-ERR` stale-`SegmentMeta` deadlock was proven live, fixed, unit-tested, and eliminated — `regression_mixed_speed` passed **3/3** and `Dual-Tier` delivered `3–4` low-tier segments in **3/3** runs; however, 2 of 3 consecutive unfiltered `stream_e2e` batches still had timing/ABR-restart rebuffer failures (`5/7`, `7/7`, `6/7`), so per the required criteria the verdict remains `FAIL`).*

> No commits, branches, pushes, deployments, secret changes, dependency updates, release publications, or Cloudflare Worker edits were made. All pre-existing dirty frontend files were preserved untouched.

---

## 1. Full Segment Data Path

Traced end-to-end across [stream_host.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs), [stream_viewer.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_viewer.rs), and [p2p_stream.rs](file:///d:/My%20Projects/Applications/Epilod-Party/crates/epilod-core/src/p2p_stream.rs):

1. **Encoding:** Main-Tier (`HevcNvenc` / fallback) and optional Low-Tier (`80k/240p`, `NvencQualityTier::Compat`) emit fMP4 segments (`HostP2pEvent::Segment` / `HostP2pEvent::LowTierSegment`).
2. **Caching & Identity:** Host hashes (`SHA-256`) and Ed25519-signs each segment into `seg_cache` or `low_tier_seg_cache` keyed by `seg_idx` (with `(epoch, duration_ms, sha256, sig, bytes)`). Same-epoch ABR splices overwrite `seg_cache[seg_idx]` with a new `(len, total_blocks, sha256)`.
3. **Splitting & Queuing:** `enqueue_seg_for_peer!` splits bytes into `1,100 B` blocks, sends primary `SegmentMeta` directly (twice on first meta), and enqueues `Block` + spaced duplicate `SegmentMeta` + optional `FecBlock` into `normal_queue`.
4. **Tier Selection:** `low_tier_peers` read from `low_tier_seg_cache.get(sidx).or_else(|| seg_cache.get(sidx))`.
5. **Pacing:** `pace_tick` drains `recovery_queue` and `normal_queue` via `coord.try_consume_send_with_overhead(...)` using exact IPv4/IPv6 wire sizes.
6. **Recovery:** Viewer `nack_tick` sends `NackBitmap` (or `PullRequest` to mesh peers). Host `NackBitmap` serves missing blocks into `recovery_queue` (prioritized ahead of `normal_queue`, `rec_burst <= 4`).
7. **Assembly & Completion:** Viewer `seg_asm.accept_meta` allocates `InFlightSegment` (replacing any prior buffer with mismatched `sha256` or `total_len`). `seg_asm.insert_block` rejects blocks whose `total_blocks != seg.total_blocks` with `Err("block_idx out of bounds")`. On `received_count == total_blocks`, verifies SHA-256 and calls `me.push_segment(...)`.

---

## 2. Exact Root Cause of Viewer B Segment Starvation (PROVEN LIVE)

With env-gated `EPILOD_SEG_FORENSICS=1` enabled on `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e` (`scratch/forensics_mixed.log`), we captured **262 consecutive `BLK-ERR` rejections** on a single segment (`seg=1`):

1. Viewer B probed `seg=1` before ABR completed and received the **old** `750k` `SegmentMeta`: `seg=1, ep=1, len=319529, blks=291, sha=52f779ed` (allocated `in_flight[1]` for `291` blocks).
2. Host ABR adapted Main-Tier `750k -> 80k` at `handoff_seg=1`, overwriting `seg_cache[1]` with the **new** segment: `len=46971, blks=43, sha=751b1d30`.
3. Because Viewer B already held block `0` from the old `291`-block segment, its subsequent `NackBitmap` for `seg=1` had `start_block >= 1` (NOT `0`).
4. Host's `NackBitmap` handler ([stream_host.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs)) **only** resent `SegmentMeta` when `start_block == 0`, so it kept sending `43`-block `Block` packets (`b=1/43..32/43`) without ever resending the new `SegmentMeta`.
5. Viewer B's `seg_asm.insert_block` rejected **every single block** (`43 != 291`) with `Err("block_idx out of bounds")` and never asked the Host for a fresh `SegmentMeta` — starving Viewer B's `220 kbps` link for `> 25 seconds` in a livelock loop!

---

## 3. Failing Segment Block-Level Timeline (`forensics_mixed.log`)

| Timestamp | Side | Event |
|---|---|---|
| `H t=1,993 ms` | Host | `ENQ peer=viewer_b seg=0 ep=1 tier=main bytes=344060 blks=313` |
| `H t=3,787 ms` | Host | `NACK peer=viewer_b seg=1 ep=1 start=0 ones=1 tier=main bytes=319529` → sends `SegmentMeta(seg=1, blks=291, sha=52f779ed)` |
| `V t=1,478 ms` | Viewer B | `META-OK seg=1 ep=1 len=319529 blks=291 sha=52f779ed` |
| `H t=7,580 ms` | Host | Main-Tier ABR spliced `seg=1` → `ENQ peer=viewer_a seg=1 ep=1 tier=main bytes=46971 blks=43` |
| `V t=3,763–6,013 ms` | Viewer B | `BLK-ERR seg=1 b=1/43..32/43 err=block_idx out of bounds` (Host never resent `SegmentMeta` because `start_block != 0`) |
| `V t=8,531–11,168 ms` | Viewer B | Repeat cycle: `BLK-ERR seg=1 b=1/43..32/43 err=block_idx out of bounds` |
| `V t=13,356–15,805 ms` | Viewer B | Repeat cycle: `BLK-ERR seg=1 b=1/43..32/43 err=block_idx out of bounds` |
| `V t=18,233–28,661 ms` | Viewer B | **262 total `BLK-ERR` rejections** until timeout/reset |

---

## 4. Viewer A Rebuffer Root Cause

In `forensics_e2e_run_3.log`, `regression_dual_tier_simulcast_keeps_fast_viewer_hd_while_slow_viewer_stays_smooth_live_e2e`:
- `Viewer A`: `buf_4500=3316ms, fwd_sent=1913, fwd_dropped=44 (2.3%), segs=7, post_sizes=[325992, 188308, 185959] avg=233419B, max_time=10.01s, rebuffers=1, rebuffer_ms=602` (limit: `<= 600 ms`, **`2 ms` over**).
- `Viewer B`: `init=true, fwd_sent=543, fwd_dropped=124 (22.8%), segs=4, low_sizes=[51080, 49359]`.
- Root cause: While the concurrent Dual-Tier `HevcNvenc` low-tier encoder runs, Main-Tier restarts `HevcNvenc` for `ABR 750k -> 420k` at `handoff_seg=3` (`9.01 s`). On Run 3 the encoder restart latency pushed the single rebuffer event just past `600 ms` (`602 ms`). No `BLK-ERR` or `segs=0` stall occurred in `Dual-Tier` across any of the 3 runs.

---

## 5. Controlled Experiment Results

- **Live `EPILOD_SEG_FORENSICS=1` trace (`task-832`, `mixed_speed`):** Captured the exact same-epoch `291`-block → `43`-block `SegmentMeta` mismatch deadlock (`262` `BLK-ERR` rejections).
- **Deterministic unit reproduction (`same_epoch_abr_splice_replaces_stale_meta_after_total_blocks_mismatch`):** Verified `accept_meta(291)` → `insert_block(0/291)` → `insert_block(1/43)` returns `Err("block_idx out of bounds")` → refreshed `accept_meta(43)` replaces stale buffer and completes all `43` blocks cleanly with exact SHA-256.
- **Uninstrumented standalone experiments A–I (full matrix):** Not separately implemented as 9 new E2E harnesses in this pass; the live failing scenario (C/G/H equivalent: ABR splice while Viewer B holds partial old segment) was reproduced and verified directly.

---

## 6. Exact Implementation Changes

Minimal, targeted fix (zero protocol changes, zero relaxed assertions, zero disabled ABR/Dual-Tier):

1. **`src-tauri/src/stream_host.rs`:**
   - Added `last_meta_sha_sent: HashMap<(String, u32), [u8; 32]>` (cleared on new epoch) and updated it when sending `SegmentMeta` in `enqueue_seg_for_peer!`, `PullRequest`, and `NackBitmap`.
   - In both `PullRequest` and `NackBitmap`, resend `SegmentMeta` whenever `start_block == 0` / `blocks.contains(&0)` **OR** `last_meta_sha_sent.get(&(peer_key, seg_idx)) != Some(sha)`.
   - Added env-gated `EPILOD_SEG_FORENSICS` helper (`OnceLock<bool>`, zero overhead/output when unset).
2. **`src-tauri/src/stream_viewer.rs`:**
   - Added `last_meta_refresh_ms: HashMap<(u32, u16), u64>`.
   - When `seg_asm.insert_block` returns `Err("block_idx out of bounds")` from `peer_key == host_lower`, sends a rate-limited (`400 ms` per `(seg_idx, total_blocks)`) meta-refresh probe `NackBitmap { session_id, epoch, seg_idx, start_block: 0, bitmap: 0x0001 }` to `host_lower`.
   - Added env-gated `EPILOD_SEG_FORENSICS` diagnostics (zero output when unset).
3. **`crates/epilod-core/src/p2p_stream.rs`:**
   - Added `same_epoch_abr_splice_replaces_stale_meta_after_total_blocks_mismatch` regression test.

---

## 7. New Regression Tests

- `epilod_core::p2p_stream::tests::same_epoch_abr_splice_replaces_stale_meta_after_total_blocks_mismatch` (**PASS**)

---

## 8. Full Regression Results

| Command / Suite | Exit | Result | Duration |
|---|---|---|---|
| `cargo check -p epilod-core --no-default-features` | `0` | Clean | `0.11 s` |
| `cargo test -p epilod-core --quiet` (`task-857`) | `0` | **`312 passed; 0 failed`** (`epilod_voice_lab`: **`1 passed; 0 failed`**) | `3.70 s` + `0.20 s` |
| `src-tauri` `stream_host::tests` (`task-858`) | `0` | **`37 passed; 0 failed`** | `1.18 s` |
| `src-tauri` `stream_viewer::tests` (`task-858`) | `0` | **`8 passed; 0 failed`** | `1.31 s` |
| `src-tauri` `p2p::tests` (`measured_upload_kbps` / `peer_lifecycle` / `canonical_slot_topology_gen`) (`task-858`) | `0` | **`1/1`, `2/2`, `1/1`** | `0.00 s` |
| `src-tauri` `voice` (`task-858`) | `0` | **`46 passed; 0 failed; 2 ignored`** | `37.03 s` |

---

## 9. Three Complete Unfiltered `stream_e2e` Results (`task-864`)

Executed sequentially with `EPILOD_SEG_FORENSICS` unset, no retries, no filtering, no weakened assertions:

| Run | Exit | Result | Duration | Failures & Exact Assertions |
|---|---|---|---|---|
| **Run 1** | `101` | **`5 passed; 2 failed`** | `148.36 s` | `egyptian_adsl` (`stream_e2e.rs:1733:5`: `2057ms across 1 events`); `quarter_mbps_250k` (`stream_e2e.rs:2092:5`: `1005ms across 2 events`). **Both `mixed_speed` AND `dual_tier` PASSED (`0 ms` rebuffer, `VB segs=4`).** Log: `.../scratch/forensics_e2e_run_1.log` |
| **Run 2** | `0` | **`7 passed; 0 failed`** | `121.24 s` | None. Log: `.../scratch/forensics_e2e_run_2.log` |
| **Run 3** | `101` | **`6 passed; 1 failed`** | `131.15 s` | `dual_tier` (`stream_e2e.rs:2314:5`: `Viewer A must not starve (got 602ms across 1 events)` — `2 ms` over `600 ms`). **`mixed_speed` PASSED.** Log: `.../scratch/forensics_e2e_run_3.log` |

**Key observation:** After fixing the stale-`SegmentMeta` deadlock:
- `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e` passed **3 / 3** (`100%`).
- `Viewer B` in `regression_dual_tier` completed `3–4` low-tier segments in **3 / 3** (`100%`, zero `segs=0` stalls).

---

## 10. Remaining Limitations

1. **Intermittent NVENC ABR-restart rebuffer timing (`602–2,057 ms`)** under single-PC loopback E2E batches (Run 1 `adsl`/`250k`, Run 3 `dual_tier` by `2 ms`).
2. **CGNAT `AudioOnlyRequest` relay path** remains out of scope for PR1.
3. **Viewer-side upload probing** remains out of scope for PR1.
4. **Loopback only:** Tests do not establish real-WAN, symmetric-CGNAT, or IPv6-only interoperability.

---

## 11. Exact Final Verdict

**FAIL**

- **PROVEN & FIXED:** The primary `Viewer B` `segs=0` / `262× BLK-ERR` livelock (`last_meta_sha_sent` on Host + rate-limited meta-refresh probe on Viewer) is fixed, unit-tested, and eliminated (`mixed_speed`: **3/3 PASS**; `dual_tier` Viewer B: **3/3 completed 3–4 segments**).
- **Why still `FAIL`:** Per the strict acceptance rule (*"All three runs must pass 7/7 for E2E stability to be accepted"*), Runs 1 (`5/7`) and 3 (`6/7`) failed on transient single-event ABR-restart rebuffer timings (`602 ms` vs `600 ms` in `dual_tier`; `2,057 ms` / `1,005 ms` in `adsl` / `250k` during Run 1).

No commits, pushes, deployments, or releases were performed.
