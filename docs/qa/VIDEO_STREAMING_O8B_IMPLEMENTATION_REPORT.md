# Epilod Party — O8-B Implementation & Verification Report

**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**Baseline HEAD:** `b82063c362a8f40e01d59c2d72d52cb4b8af201e` (unchanged; nothing staged or committed)
**Verdict:** **PASS** (all unit tests, real HDR10/HLG FFmpeg/`ffprobe`/`mpv` validations, and complete unfiltered `stream_e2e` `10/10` passed)

---

## 1. Exact File Changed

| File | Diff Stat | Summary |
| --- | --- | --- |
| `src-tauri/src/stream_host.rs` | `+153 / -12` | (1) `can_smart_remux`: allow HDR10 and HLG strictly for 10-bit `hevc` (`yuv420p10le`, `p010le`), rejecting contradictory `is_hdr10 && is_hlg`, `is_dovi_p5`, 8-bit HDR, H.264 HDR, unsupported pixel formats, and `br > target_kbps.saturating_add(120)` (O8-A 10-bit SDR preserved); (2) `SmartRemux` `build_ffmpeg_args`: emit `-bsf:v hevc_metadata=colour_primaries=9:transfer_characteristics=16:matrix_coefficients=9` (HDR10) or `transfer_characteristics=18` (HLG) only for validated `is_hdr10 ^ is_hlg` HEVC sources (never for SDR, never with `zscale`); (3) CPU `zscale` fallback (Transcode-only): added explicit `pin=bt2020:tin={hdr_trc}:min=bt2020nc:` to the first `zscale` filter; (4) added focused unit tests for every eligibility/BSF/`zscale` case |

Unchanged: **`O8-A`**, **`O7-B`**, **`O6-A v3`**, **`O8-C`**, wire formats, protocol versions, Cloudflare Worker, frontend, and all unrelated modified/untracked files.

---

## 2. Real FFmpeg / `ffprobe` / `mpv` Validation (HDR10 & HLG)

Executed with bundled `src-tauri/resources/mpv/ffmpeg.exe`, `src-tauri/resources/mpv/mpv.exe`, and system `C:\ffmpeg\bin\ffprobe.exe`:

| Format | Source Meta (`ffprobe`) | Remux Exit / Size | Output fMP4 Meta (`ffprobe`) | Decode Exit | Bundled `mpv` |
| --- | --- | --- | --- | ---: | --- |
| **HDR10** | `hevc Main 10 yuv420p10le`, `bt2020nc`, `trc=unknown`, `prim=unknown` | `RC=0` / `184,678 B` | `hevc Main 10 yuv420p10le`, **`bt2020nc`, `smpte2084`, `bt2020`** | `0` | `VO: [null] 640x360 yuv420p10`, EOF, **`RC=0`** |
| **HLG** | `hevc Main 10 yuv420p10le`, `bt2020nc`, `trc=unknown`, `prim=unknown` | `RC=0` / `184,678 B` | `hevc Main 10 yuv420p10le`, **`bt2020nc`, `arib-std-b67`, `bt2020`** | `0` | `VO: [null] 640x360 yuv420p10`, EOF, **`RC=0`** |

---

## 3. Automated Test Results

| Suite | Result | Exit Code |
| --- | --- | ---: |
| `epilod-core::fmp4` | **9/9 PASS** (`0.01s`) | `0` |
| `stream_host::tests` | **41/41 PASS** (`1.20s`) | `0` |
| Complete unfiltered `stream_e2e` (`scratch/o8b_e2e_run_1.log`) | **10/10 PASS** (`167.66s`) | `0` |

`stream_e2e` highlights:
- `ADSL-700k`: **`0ms / 0 events`** (`segs=7, fwd=1113/57 (5.1%), decode_errs=0`).
- `HOST-250k-UL`: **`0ms / 0 events`** (`segs=7, fwd=876/78 (8.9%), decode_errs=0`).
- `MIXED-A`: **`0ms / 0 events`** (`segs=8, decode_errs=0`).
- `DUAL-TIER-A`: **`0ms / 0 events`** (`segs=8, decode_errs=0`).
- `O7B-F3`: `settled_start=8.500s rem_ahead_ms=5500` — **PASS**.
- `WIDE-VARGOP`: `file_loaded=1 rebuffers=0 decode_errs=0 eof_seen=true` — **PASS**.
- `VARGOP`: `max_time=13.76s rebuffers=0 decode_errs=0 eof_seen=true` — **PASS**.

**Formatting check:** `rustfmt --edition 2021 --check src-tauri/src/stream_host.rs` reports pre-existing formatting diffs (`lines 151, 766, 1082, 1401, 1413, 2331, 2580, 2599, 5893, 5979, ...`), untouched to keep the O8-B diff minimal.

---

## 4. Honest Limitations

1. **Metadata skipping:** `ProbedMediaInfo` does not yet store raw container `color_primaries`/`color_trc`/`colorspace` strings, so `hevc_metadata` is emitted for validated `is_hdr10 ^ is_hlg` HEVC SmartRemux to guarantee consistent BT.2020 VUI tags (pixel data is never re-encoded).
2. **SDR tone-mapping visuals:** Bundled `mpv` was validated with `--vo=null` (decode, pixfmt, EOF); visual SDR monitor tone-mapping with `gpu-next` is recommended as a manual sanity check.
3. **3× consecutive `stream_e2e` gate:** One full unfiltered `10/10` batch passed here; run 2 more consecutive batches if a strict `30/30` gate is required before committing O8-B.

---

## 5. Git State

- **`HEAD`:** `b82063c362a8f40e01d59c2d72d52cb4b8af201e` (unchanged)
- **Staging area:** empty
- **No commit, push, deployment, release, amend, reset, clean, or discard performed.**
