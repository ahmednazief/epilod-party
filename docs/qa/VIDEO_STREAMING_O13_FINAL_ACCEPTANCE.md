# Epilod Party — O13 Final Acceptance Report

**Date:** 2026-12-30  
**Branch:** `ai-bridge/setup`  
**HEAD:** `97d984cbac184f6883d5ef7998bcb9c804ad6aa9` (unchanged; staging area empty)  
**Verdict:** **REJECTED** — Acceptance gate **failed on Batch 3 (`9/10`, `RC=101`)** with `MIXED-SPEED` (`931ms` across `2` events). Stopped immediately without retrying.

---

## 1. Change Verified

Minimal O13 TTL correction in `crates/epilod-core/src/p2p_stream.rs`:
- `DIRECT_SWARM_ADVERT_INTERVAL_MS`: `3_000` → **`2_000`**
- Added explicit invariant assertion referencing the production constant:
  ```rust
  assert!(
      DIRECT_SWARM_ADVERT_INTERVAL_MS < MIRROR_DISCONNECT_DEMOTE_MS,
      "DIRECT_SWARM_ADVERT_INTERVAL_MS ({DIRECT_SWARM_ADVERT_INTERVAL_MS}) must be < MIRROR_DISCONNECT_DEMOTE_MS ({MIRROR_DISCONNECT_DEMOTE_MS})"
  );
  ```
- Updated unit test boundary assertions from `3_000ms` to `2_000ms` (`2_999` throttled, `3_000` emitted from `last_ts = 1_000`; `2_200` throttled, `3_200` emitted from `last_ts = 1_200`).
- Preserved all other O13 behavior unchanged (`stream_host.rs` `+24/-3`, `stream_viewer.rs` `+18/-3`).
- `MIXED-SPEED` root-cause classification from `docs/qa/VIDEO_STREAMING_O13_MIXED_SPEED_ROOT_CAUSE.md` preserved as previously recorded (nondeterministic E2E timing/loss variance in the initial `3_000ms` run — **not** rewritten retroactively).

---

## 2. Unit Test Results

| Suite | Result | Duration | Exit Code |
| --- | --- | ---: | ---: |
| `epilod-core::p2p_stream::tests::o13_should_emit_direct_swarm_advert_throttles_only_steady_single_peer` | **1/1 PASS** | `0.00s` | `0` |
| `epilod-core::fmp4` | **9/9 PASS** | `0.01s` | `0` |
| `stream_host::tests` | **41/41 PASS** | `1.30s` | `0` |
| `stream_viewer::tests` | **14/14 PASS** | `1.38s` | `0` |

---

## 3. Unfiltered `stream_e2e` Results (Post-Fix `2_000ms`)

| Run | Log | Result | Duration | Exit Code | Notes |
| --- | --- | --- | ---: | ---: | --- |
| Initial | `scratch/o13_v2_e2e_run_1.log` | **10/10 PASS** | `170.08s` | `0` | `MIXED-A`: `buf_2500=13687ms`, `0/0ms` (`Dual-Tier Simulcast started` logged twice; `VA seg0=14247ms`) |
| Accept 1 | `scratch/o13_accept_run_1.log` | **10/10 PASS** | `177.39s` | `0` | `MIXED-A`: `buf_2500=5582ms`, `0/0ms` |
| Accept 2 | `scratch/o13_accept_run_2.log` | **10/10 PASS** | `167.14s` | `0` | `MIXED-A`: `buf_2500=6728ms`, `0/0ms` |
| Accept 3 | `scratch/o13_accept_run_3.log` | **9/10 FAIL** | `182.89s` | **`101`** | **Stopped immediately.** `MIXED-A` failed: `931ms` across `2` events |

### Batch 3 Failure Detail (`scratch/o13_accept_run_3.log`)
```text
[E2E MIXED-A] buf_2500=6845ms, fwd_sent=1229, fwd_dropped=86 (7.0%), segs=8, file_loaded=1, max_time=10.01s,
rebuffers=2, rebuffer_ms=931, decode_errs=0
[E2E MIXED-B] init=true, fwd_sent=1096, fwd_dropped=199 (18.2%), segs=3, have_bm=00000111
  [H] stream.host: Started P2P stream (mode=transcode, encoder=HevcNvenc, kbps=750, start=0.0s, direct_peers=2)
  [H] stream.host: First inbound stream packet from viewer_a via 127.0.0.1:64929
  [H] stream.host: Dual-Tier Simulcast started (epoch=1, start_seg=0, low=80k/240p)
  [H] stream.host: ABR adapted stream: 750k/720p -> 180k/360p at 0.0s
  [H] stream.host: ABR seamless continuation (same epoch=1, handoff_seg=1, handoff_secs=3.00s)
  [H] stream.host: ABR adapted stream: 180k/360p -> 80k/240p at 0.0s
  [H] stream.host: ABR skipped restart near EOF (handoff_seg=8, handoff_secs=24.02s)
  [VA] stream.viewer: Joined P2P stream (host=host, direct_peers=1, has_ed25519=true)
  [VA] stream.viewer: Received verified init.mp4 (1336 bytes, elapsed=1421ms)
  [VA] stream.viewer: First segment complete (seg=0, bytes=344437, elapsed=6921ms)
  [VB] stream.viewer: Joined P2P stream (host=host, direct_peers=1, has_ed25519=true)
  [VB] stream.viewer: Received verified init.mp4 (1336 bytes, elapsed=4278ms)
  [VB] stream.viewer: First segment complete (seg=0, bytes=344437, elapsed=30657ms)

panicked at src-tauri\src\stream_e2e.rs:1966:5:
Viewer A must not starve due to slow Viewer B (got 931ms across 2 events)
```

---

## 4. Honest Statistical Signal

- **Pre-O13 `MIXED-SPEED` (preserved logs):** `1/25` failed (`4%`, `o6a_e2e_run_1.log`, `1/658ms`).
- **O13 `MIXED-SPEED` (all 5 runs, `3_000ms` + `2_000ms`):** **`2/5` failed (`40%`)** — `o13_e2e_run_1.log` (`2/1441ms`) and `o13_accept_run_3.log` (`2/931ms`).
- Both O13 failures occurred with `ABR=750k/720p -> 180k/360p -> 80k/240p` and `rebuffers=2`.
- All other 9 scenarios passed `4/4` (`36/36`) in the post-fix `2_000ms` runs, including `ADSL-700k` (`4/4`), `HOST-250k-UL` (`4/4`), `DUAL-TIER` (`4/4`), `O7B-F3` (`4/4`), `WIDE-VARGOP` (`4/4`), and `VARGOP` (`4/4`).

Because `MIXED-SPEED` now has a **2/5 (`40%`)** failure rate under O13 (including 1 failure in the 3-run acceptance gate after lowering to `2_000ms`), O13 **cannot be accepted** as-is.

---

## 5. Recommended Next Step

Do **not** commit O13 yet. Perform either:
1. A controlled **HEAD (`97d984c`) vs. O13 (`2_000ms`)** A/B test on `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e` to establish whether Viewer-side `SwarmAdvert` throttling genuinely raises `MIXED-SPEED` stall probability; **or**
2. Scope O13 to **Host-only** `SwarmAdvert` throttling (reverting the `stream_viewer.rs` hunk) and re-run the 3×10 acceptance gate.

---

## 6. Git State

- **Branch:** `ai-bridge/setup`
- **`HEAD`:** `97d984cbac184f6883d5ef7998bcb9c804ad6aa9` (unchanged)
- **Staging area:** empty
- **Unstaged O13 files (3):** `crates/epilod-core/src/p2p_stream.rs`, `src-tauri/src/stream_host.rs`, `src-tauri/src/stream_viewer.rs`
- **No staging, commit, push, deployment, release, amend, reset, clean, checkout, stash, or discard performed.**
