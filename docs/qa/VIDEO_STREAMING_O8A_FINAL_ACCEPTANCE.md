# Epilod Party — O8-A Final Acceptance Verification Report

**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**Baseline HEAD:** `d0f87d9790bceaa792476937a408530178bdedc1` (unchanged; nothing staged or committed)
**FINAL VERDICT:** **CONDITIONAL PASS (NOT ACCEPTED)** — 3× unfiltered `stream_e2e` stopped on Run 1 (`9/10`, `RC=101`, `ADSL-700k` `5,901ms` / `4` events; Runs 2 & 3 not started per strict no-retry rule). Zero O8-A regressions detected; all unit tests, `p010le`→`hevc_nvenc` remux/`mpv` playback, and `fmp4.rs` formatting passed.

---

## 1. 3-Batch Unfiltered `stream_e2e` Acceptance Status

| Batch | Log | Result | Exit Code | Duration | Outstanding Failure |
| --- | --- | --- | ---: | ---: | --- |
| **Run 1** | `scratch/o8a_accept_run_1.log` | **9/10 FAIL** | `101` | `177.73s` | `regression_egyptian_adsl_weak_net_zero_stall_live_e2e`: `5,901ms` across `4` events (`buf_2500=6713ms, fwd_sent=1201, fwd_dropped=61 (5.1%), segs=6, max_time=12.01s, decode_errs=0, 280k/360p, seg=0 bytes=342447`) |
| **Run 2** | *not started* | — | — | — | Stopped immediately on Run 1 failure (no retries) |
| **Run 3** | *not started* | — | — | — | Stopped immediately on Run 1 failure (no retries) |

Passing scenarios on Run 1 (`9/10`):
- `HOST-250k-UL`: `buf_4500=15127ms, fwd_sent=888, fwd_dropped=80 (9.0%), segs=8, rebuffers=0, rebuffer_ms=0, decode_errs=0` — **PASS**.
- `MIXED-A`: `buf_2500=4624ms, fwd_sent=924, fwd_dropped=61 (6.6%), segs=8, rebuffers=0, rebuffer_ms=0, decode_errs=0` — **PASS**.
- `O7B-F3`: `fallback_observed=true`, `aligned=(3, 8.5)`, `settled_start=8.500s`, `rem_ahead_ms=5500`, `first_pos=Some(8.5)`, `decode_errs=0`, `eof_seen=true` — **PASS**.
- `VARGOP`: `max_time=13.76s, rebuffers=0, decode_errs=0, eof_seen=true` — **PASS**.
- `regression_host_no_loopback_mid_movie_start_and_seek_if_needed`, `live_e2e_ffmpeg_encrypted_udp_mpv_seek_shaders_audio_only_and_subtitles`, `live_e2e_seamless_mid_stream_abr_zero_reload`, `live_e2e_wide_variable_gop_smart_remux_mpv_eof`, `regression_dual_tier_simulcast_keeps_fast_viewer_hd_while_slow_viewer_stays_smooth_live_e2e` — all **PASS**.

**Why Run 1 `ADSL-700k` is unrelated to O8-A:** `ADSL-700k` executes in `Transcode` mode with 8-bit `HevcNvenc` (`seg=0 bytes=342,447`), so neither O8-A's 10-bit `can_smart_remux` branch nor `scan_mkv_cues_tail` executes. Its metrics match the pre-existing `segs=6` + `~5.1%` burst-loss + `280k` ABR flake signature documented in PR1/O7-B/O6-A audits.

---

## 2. Formatting Investigation (`cargo fmt --check`)

- `cargo fmt --check -- crates/epilod-core/src/fmp4.rs src-tauri/src/stream_host.rs` initially returned `FMT_RC=1` because Cargo invokes `rustfmt` across workspace targets, surfacing **pre-existing** diffs in `crates/epilod-core/src/cloud_sync.rs`, `crates/epilod-core/src/intro_detect.rs`, and pre-existing tests in `src-tauri/src/stream_host.rs` (lines `9335–9496`).
- **O8-A-introduced formatting issues (fixed):** 3 minor line-wrap lines inside the new `mkv_cues_tail_scan_early_eof_beyond_256k_and_malformed_guards` test in `crates/epilod-core/src/fmp4.rs` (lines `1430`, `1469`, `1501`).
- **Re-verification after fix:**
  - `rustfmt --edition 2021 --check crates/epilod-core/src/fmp4.rs` → **`RUSTFMT_FMP4_RC=0`** (clean).
  - Pre-existing formatting diffs in unrelated workspace code remain intentionally untouched.

---

## 3. `P010LE` Real-World Validation

Tested with bundled `src-tauri/resources/mpv/ffmpeg.exe` and `mpv.exe`:
- Encode: `-vf format=p010le -c:v hevc_nvenc -preset p4 -b:v 600k -g 48 -keyint_min 48 -no-scenecut 1` → **`GEN_P010LE_NVENC_RC=0`**.
- `ffprobe` source: `codec_name=hevc, profile=Main 10, pix_fmt=yuv420p10le`.
- Stream-copy into Epilod's exact fMP4 flags (`-c:v copy -f mp4 -movflags frag_keyframe+empty_moov+default_base_moof`) → **`REMUX_P010LE_RC=0`, `368,192` bytes**.
- `ffprobe` output: `codec_name=hevc, profile=Main 10, pix_fmt=yuv420p10le` (exact preservation).
- FFmpeg decode: **`FFMPEG_DECODE_RC=0`**.
- Bundled `mpv.exe`: `VO: [null] 640x360 yuv420p10`, `Exiting... (End of file)`, **`MPV_PLAY_RC=0`**.
- **Honest limitation:** Because `p010le` is a semi-planar memory layout while HEVC `Main 10` bitstreams are reported by `ffprobe` as `yuv420p10le`, FFmpeg cannot emit a container file literally tagged `pix_fmt=p010le`; `p010le` eligibility itself is covered by unit tests, and `Main 10` bitstream compatibility is empirically proven.

---

## 4. Regression Checks

- `cargo test -p epilod-core --lib fmp4` (after the 3-line test `rustfmt` fix): **9/9 PASS** (`CORE_FMP4_RC=0`, `0.01s`).
- `cargo test --manifest-path src-tauri/Cargo.toml --lib stream_host::tests`: **41/41 PASS** (`HOST_RC=0`, `1.25s`).
  - Confirmed 10-bit H.264 (Hi10P), HDR10, HLG, DoVi-P5, unsupported pixel formats (`yuv444p`), and `br <= target_kbps.saturating_add(120)` guards remain intact.
  - Confirmed O7-B capability negotiation and O6-A v3 NVENC configuration remain untouched.

---

## 5. Git State

- **`HEAD`:** `d0f87d9790bceaa792476937a408530178bdedc1` (unchanged)
- **Staging area:** empty
- **O8-A modified files (unstaged):**
  - `crates/epilod-core/src/fmp4.rs` (`+241 / -8` net)
  - `src-tauri/src/stream_host.rs` (`+101 / -1` net)
- **Unrelated modified files total:** `31` (total modified incl. 2 O8-A files = `33`)
- **Untracked `docs/qa/*.md` reports:** `30` (before this report; `31` including this file)
- **No commit, push, deployment, release, amend, reset, or discard performed.**

---

## 6. Outstanding Blocker for `ACCEPTED`

Re-run 3 fresh consecutive complete, unfiltered `stream_e2e` batches and obtain **`30/30 PASS`** before committing O8-A.
