# Epilod Party — O8-B Final Acceptance Verification Report

**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**Baseline HEAD:** `b82063c362a8f40e01d59c2d72d52cb4b8af201e` (unchanged; nothing staged or committed)
**FINAL VERDICT:** **ACCEPTED — `30/30 PASS` across 3 consecutive complete, unfiltered `stream_e2e` batches**

---

## 1. 3-Batch Unfiltered `stream_e2e` Matrix

Zero retries, zero filters, zero ignored tests, zero modified assertions, zero relaxed timeouts.

| Batch | Log | Result / Exit | Duration | `ADSL-700k` | `HOST-250k-UL` | `MIXED-A` | `DUAL-TIER-A` | `O7B-F3` Late-Join & Fallback |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Run 1** | `scratch/o8b_accept_run_1.log` | **10/10 PASS** (`RC=0`) | `195.49s` | `segs=7, fwd=1329/67 (5.0%),` **`0ms`** | `segs=8, fwd=884/82 (9.3%),` **`0ms`** | `segs=8,` **`0ms`** | `segs=8,` **`0ms`** | `fallback=true, settled=8.500s, rem=5500ms, eof_seen=true` |
| **Run 2** | `scratch/o8b_accept_run_2.log` | **10/10 PASS** (`RC=0`) | `174.11s` | `segs=6, fwd=1270/64 (5.0%),` **`0ms`** | `segs=8, fwd=890/86 (9.7%),` **`0ms`** | `segs=8,` **`0ms`** | `segs=8,` **`0ms`** | `fallback=true, settled=8.500s, rem=5500ms, eof_seen=true` |
| **Run 3** | `scratch/o8b_accept_run_3.log` | **10/10 PASS** (`RC=0`) | `177.97s` | `segs=7, fwd=1073/57 (5.3%),` **`0ms`** | `segs=8, fwd=885/86 (9.7%),` **`0ms`** | `segs=8,` **`0ms`** | `segs=7,` **`0ms`** | `fallback=true, settled=8.500s, rem=5500ms, eof_seen=true` |

Also **3/3 PASS with `0ms` rebuffering and `0` decode errors**:
- `WIDE-VARGOP`: `target=6, extinfs=[1.833, 4.167, 2.5, 5.5], ahead_ms=14000, eof_seen=true`.
- `VARGOP`: `max_time=13.76s, target=13.72s, eof_seen=true`.
- `live_e2e_ffmpeg_encrypted_udp_mpv_seek_shaders_audio_only_and_subtitles`.
- `live_e2e_seamless_mid_stream_abr_zero_reload`.
- `regression_host_no_loopback_mid_movie_start_and_seek_if_needed`.

---

## 2. HDR10 / HLG / SDR Regression Verification

| Path | `ffprobe` Output (`color_space / color_transfer / color_primaries`) | Decode | Bundled `mpv` |
| --- | --- | ---: | --- |
| **HDR10 SmartRemux** (`hevc_metadata=9:16:9`) | `bt2020nc / smpte2084 / bt2020` (`hevc Main 10 yuv420p10le`, `184,678 B`) | `RC=0` | `VO: [null] 640x360 yuv420p10`, EOF, `RC=0` |
| **HLG SmartRemux** (`hevc_metadata=9:18:9`) | `bt2020nc / arib-std-b67 / bt2020` (`hevc Main 10 yuv420p10le`, `184,678 B`) | `RC=0` | `VO: [null] 640x360 yuv420p10`, EOF, `RC=0` |
| **SDR 10-bit SmartRemux** (no BSF) | `unknown / unknown / unknown` (**zero HDR metadata stamped**) | `RC=0` | Verified in O8-A |

---

## 3. Safety & Formatting Verification

- `epilod-core::fmp4`: **9/9 PASS** (`CORE_FMP4_RC=0`).
- `stream_host::tests`: **41/41 PASS** (`HOST_RC=0`).
- Guards verified intact: DoVi-P5 rejected, contradictory HDR10+HLG rejected, 8-bit HDR rejected, H.264 HDR rejected, unsupported pixel formats rejected, `br <= target_kbps.saturating_add(120)` unchanged, O8-A 10-bit SDR HEVC preserved, O7-B and O6-A v3 untouched.
- **Formatting:** `rustfmt --edition 2021 --check src-tauri/src/stream_host.rs` produced **0 diffs in any O8-B modified line range**; all reported diffs are pre-existing outside O8-B.

---

## 4. Git State

- **`HEAD`:** `b82063c362a8f40e01d59c2d72d52cb4b8af201e` (unchanged)
- **Staging area:** empty
- **O8-B modified file (unstaged):** `src-tauri/src/stream_host.rs` (`+153 / -12`)
- **Unrelated modified files:** `31` (total modified incl. `stream_host.rs` = `32`)
- **Untracked `docs/qa/*.md` reports:** `33` (before this report; `34` including this file)
- **No commit, push, deployment, release, amend, reset, clean, or discard performed.**

**Ready for O8-B selective local commit whenever requested.**
