# Epilod Party — O10 Final Acceptance Verification Report

**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**Baseline HEAD:** `75bd1178bad64b782a5f2ad78bf9460c6bf87e96` (unchanged; staging empty)
**FINAL VERDICT:** **ACCEPTED — `30/30 PASS` across 3 consecutive complete, unfiltered `stream_e2e` batches**

---

## 1. Exact Source Diff Verification

- Modified file: `src-tauri/src/stream_host.rs` (`1 file changed, 4 deletions(-)`).
- Exactly 4 redundant back-to-back `let _ = transport.send_packet(..., &pkt).await;` duplicate lines deleted (`lines 2467, 2887, 3333, 3957` — direct, swarm, periodic advert, and `InitReady` paths).
- Preserved untouched:
  - Single-send `InitChunk` relay (`3410`), `!has_init` retry/recovery (`4603`), and on-demand hint (`4748`).
  - All 3 `AudioInitChunk` sites (`4135`, `4339`, `4578`).
  - `SegmentMeta` first-send-per-peer-per-epoch (`epoch_first_meta_sent_to`, `relay_first_meta_sent`).
  - All O13 code (`SwarmAdvert`, `PeerCaps`, `DelayPing`).
  - All wire formats and protocol versions.

---

## 2. Focused Regression Suites

| Suite | Result | Exit Code |
| --- | --- | ---: |
| `epilod-core::fmp4` | **9/9 PASS** (`0.01s`) | `0` |
| `stream_host::tests` | **41/41 PASS** (`1.28s` / `0.29s`) | `0` |
| `stream_viewer::tests` | **14/14 PASS** (`1.38s`) | `0` |

---

## 3. 3-Batch Unfiltered `stream_e2e` Acceptance Matrix

Zero retries, zero filters, zero ignored tests, zero modified assertions, zero relaxed timeouts.

| Batch | Log | Result / Exit | Duration | `ADSL-700k` | `HOST-250k-UL` | `MIXED-A` | `DUAL-TIER-A` | `O7B-F3` Late-Join & Fallback |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Run 1** | `scratch/o10_accept_run_1.log` | **10/10 PASS** (`RC=0`) | `185.80s` | `segs=8,` **`0ms`**, `init=276ms` | `segs=8,` **`0ms`**, `init=320ms` | `segs=8,` **`0ms`** | `segs=7,` **`0ms`** | `fallback=true, settled=8.500s, rem=5500ms, eof=true` |
| **Run 2** | `scratch/o10_accept_run_2.log` | **10/10 PASS** (`RC=0`) | `170.53s` | `segs=7,` **`0ms`**, `init=279ms` | `segs=7, 1/273ms`, `init=323ms` | `segs=8,` **`0ms`** | `segs=8,` **`0ms`** | `fallback=true, settled=8.500s, rem=5500ms, eof=true` |
| **Run 3** | `scratch/o10_accept_run_3.log` | **10/10 PASS** (`RC=0`) | `186.37s` | `segs=8,` **`0ms`**, `init=278ms` | `segs=7,` **`0ms`**, `init=324ms` | `segs=8,` **`0ms`** | `segs=8,` **`0ms`** | `fallback=true, settled=8.500s, rem=5500ms, eof=true` |

All other scenarios (`WIDE-VARGOP` `init=31–32ms / eof_seen=true`, `VARGOP` `eof_seen=true`, `live_e2e_ffmpeg_encrypted_udp_mpv_seek_shaders_audio_only_and_subtitles`, `live_e2e_seamless_mid_stream_abr_zero_reload`, `regression_host_no_loopback_mid_movie_start_and_seek_if_needed`) passed **3/3**.

---

## 4. Git Safety

- **`HEAD`:** `75bd1178bad64b782a5f2ad78bf9460c6bf87e96` (unchanged)
- **Staging area:** empty
- **Unstaged O10 file:** `src-tauri/src/stream_host.rs` (`4 deletions(-)`)
- **Unrelated modified files:** `31` intact and untouched (total modified incl. `stream_host.rs` = `32`)
- **Untracked `docs/qa/*.md` reports:** `36` intact before this report (`37` including this file)
- **No staging, commit, push, deployment, release, amend, reset, clean, checkout, stash, or discard performed.**
