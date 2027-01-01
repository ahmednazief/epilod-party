# Epilod Party — O6-A v3 Final Acceptance Report

**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**Baseline HEAD:** `b87501a801ec5cdda998f20fcdc461ba8112a3d9` (unchanged; nothing staged or committed)
**Verdict:** **ACCEPTED — `30/30 PASS` across 3 consecutive complete, unfiltered `stream_e2e` batches**

---

## 1. 3-Batch Unfiltered `stream_e2e` Matrix

Zero retries, zero filters, zero exclusions, zero threshold changes, zero source modifications.

| Batch | Log | Exit / Result | Duration | `ADSL-700k` | `HOST-250k-UL` | `O7B-F3` Late-Join & Fallback |
| --- | --- | --- | --- | --- | --- | --- |
| **Run 1** | `scratch/o6a_v3_accept_run_1.log` | **10/10 PASS** (`RC=0`) | `183.91s` | `buf=6017ms`, `fwd=872/46 (5.3%)`, `segs=8`, **`0ms` / `0` events**, `decode_errs=0` | `buf=20939ms`, `fwd=901/86 (9.5%)`, `segs=7`, **`0ms` / `0` events**, `decode_errs=0` | `fallback_observed=true`, `aligned=(3, 8.5)`, `settled=8.500s`, `rem=5500ms`, `first_pos=Some(8.5)`, `eof_seen=true` |
| **Run 2** | `scratch/o6a_v3_accept_run_2.log` | **10/10 PASS** (`RC=0`) | `187.44s` | `buf=5508ms`, `fwd=1098/57 (5.2%)`, `segs=8`, **`0ms` / `0` events**, `decode_errs=0` | `buf=17134ms`, `fwd=922/82 (8.9%)`, `segs=8`, **`0ms` / `0` events**, `decode_errs=0` | `fallback_observed=true`, `aligned=(3, 8.5)`, `settled=8.500s`, `rem=5500ms`, `first_pos=Some(8.5)`, `eof_seen=true` |
| **Run 3** | `scratch/o6a_v3_accept_run_3.log` | **10/10 PASS** (`RC=0`) | `184.32s` | `buf=6387ms`, `fwd=1257/64 (5.1%)`, `segs=7`, **`0ms` / `0` events**, `decode_errs=0` | `buf=16160ms`, `fwd=878/80 (9.1%)`, `segs=7`, **`0ms` / `0` events**, `decode_errs=0` | `fallback_observed=true`, `aligned=(3, 8.5)`, `settled=8.500s`, `rem=5500ms`, `first_pos=Some(8.5)`, `eof_seen=true` |

Additional scenarios verified **3/3 PASS with `0ms` rebuffering and `0` decode errors**:
- `DUAL-TIER-A`: Run 1 `buf=2566ms, segs=8, 0ms`; Run 2 `buf=3385ms, segs=8, 0ms`; Run 3 `buf=3395ms, segs=8, 0ms`.
- `MIXED-A`: Run 1 `buf=5065ms, segs=8, 0ms`; Run 2 `buf=5357ms, segs=8, 0ms`; Run 3 `buf=4717ms, segs=8, 0ms`.
- `WIDE-VARGOP`: 3/3 `target=6, extinfs=[1.833, 4.167, 2.5, 5.5], ahead_ms=14000, rebuffers=0, decode_errs=0, eof_seen=true`.
- `VARGOP`: 3/3 `max_time=13.76s, rebuffers=0, decode_errs=0, eof_seen=true`.
- `live_e2e_ffmpeg_encrypted_udp_mpv_seek_shaders_audio_only_and_subtitles`: 3/3 PASS.
- `live_e2e_seamless_mid_stream_abr_zero_reload`: 3/3 PASS.
- `regression_host_no_loopback_mid_movie_start_and_seek_if_needed`: 3/3 PASS.

---

## 2. Unit Suites (Unchanged Since Passing Run)

- `stream_host::tests`: **40/40 PASS** (`1.21s`).
- `stream_viewer::tests`: **14/14 PASS** (`0.31s`).

---

## 3. Scope & Git Safety

- **Changed O6-A v3 source/test files (uncommitted):**
  - `src-tauri/src/stream_host.rs` (`+222 / -24`)
  - `src-tauri/src/stream_e2e.rs` (`+1`)
- **`HEAD`:** `b87501a801ec5cdda998f20fcdc461ba8112a3d9` (unchanged)
- **Staging area:** empty
- **No commits, pushes, deployments, releases, or resets performed.**
- All unrelated modified and untracked files preserved intact.
- Ready for O6-A v3 local commit preparation whenever requested.
