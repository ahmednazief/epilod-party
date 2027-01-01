# O14 Phase 1: FFmpeg Audio Bitrate Parser Fix

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Final Verdict:** **`PASS`** *(narrowly scoped parser fix verified by unit tests + live AV1 SmartRemux AAC pass-through E2E + full regressions; unrelated rare 1-chunk fallback transition race documented separately)*

---

## 1. Root Cause & Exact Fix (`src-tauri/src/stream_host.rs`)

**Root cause:** `parse_ffmpeg_probe_stderr` (`L1796`) previously matched audio bitrates using `fl.strip_suffix(" kb/s")`. Real FFmpeg stderr lines append stream disposition tags after the unit, e.g.:
```text
Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, mono, fltp, 95 kb/s (default)
```
Because `kb/s` was not the final suffix, `audio_bitrate_kbps` remained `None`, causing `SmartRemux` (`unwrap_or(256)`) to force unnecessary lossy AAC/Opus → `libopus` transcoding on default tracks `<= 128 kbps`.

**Exact change:**
1. Extracted pure helper `parse_ffmpeg_audio_bitrate_kbps(field: &str) -> Option<u32>`:
   - Trims whitespace and strips trailing non-empty parenthesized disposition tags (`(default)`, `(forced)`, `(comment)`, etc.).
   - Requires the remaining field to end with `" kb/s"` (case-insensitive).
   - Parses the immediately preceding ASCII-digit integer and requires `> 0`.
   - Rejects empty strings, empty `()`, unclosed `(`, missing units, decimals, `0`, non-numeric tokens, unrelated fields (`48000 Hz`, `stereo`), and non-parenthesized trailing text.
2. Replaced the inline `strip_suffix(" kb/s")` loop in `parse_ffmpeg_probe_stderr` with `parse_ffmpeg_audio_bitrate_kbps(f)`.
3. Added unit test `o14_phase1_audio_bitrate_parser_and_smart_remux_copy_decision` verifying both parser cases **and** the end-to-end `parse_ffmpeg_probe_stderr` → `build_ffmpeg_args(SmartRemux)` decision (`-c:a copy` emitted, no `libopus`).

**Unchanged by scope:** `24k / 36k / 48k / 64k` ladder, `96k` `AudioOnly`, no `32k` tier, `compression_level 10`, `Transcode` mode audio behavior, codec selection, wire protocol, O15, O16b, and bundled FFmpeg resources.

---

## 2. Live Proof That `SmartRemux` Audio Pass-Through Now Activates

`o8c_phase1_4_live_av1_smart_remux_media_seek_and_eof` (real 6s AV1 + 64k AAC `(default)` fixture, encrypted UDP, bundled `mpv.exe`):

| Metric | Before O14 Phase 1 | After O14 Phase 1 |
| --- | --- | --- |
| `init.mp4` audio sample entry | `mp4a=false Opus=true` (`1228 B`) | **`mp4a=true Opus=false` (`1263 B`)** |
| Segment sizes (`0 / 1 / 2`) | `178,135 / 158,527 / 151,346 B` | **`174,899 / 154,676 / 145,239 B` (`-13.2 KB`, `-2.7%`)** |
| `mpv` `audio_codec` | `Some("opus")` | **`Some("aac")`** |
| Seek (`3.0s`) / EOF / `decode_errs` | `5.965s` / `true` / `0` | **`5.980s` / `true` / `0`** |

---

## 3. Verification Results

- `stream_host::tests` — **`RC=0`**, **60 passed; 0 failed** (`1.38s`; includes new `o14_phase1_audio_bitrate_parser_and_smart_remux_copy_decision`)
- `o8c_phase1_` — first run: **7 passed; 1 failed** (`o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back` saw `charlie_av1_init_chunks=1`, `charlie_av1_adverts=0`, `charlie_ep1_metas=0`, `charlie_ep1_blocks=0`); isolated re-run: **`RC=0`**, **1 passed; 0 failed** (`7.93s`, `charlie_av1_init_chunks=0`).
  - *Note (unrelated pre-existing race, documented honestly):* When `fallback_av1_to_hevc` flips `is_av1_active` to `false` slightly before the P2P task processes the new epoch-2 `HostP2pEvent::Init`, a sub-millisecond window exists where the old epoch-1 `cached_init` could be dispatched if the P2P tick wakes in between. Not introduced by O14 Phase 1.
- `o15_phase3_1_cuda_runtime_failure_injection_and_session_reset` — **`RC=0`**, **1 passed; 0 failed** (`4.97s`)
- `cargo check -p epilod-core -p epilod-party --tests` — **`RC=0`** (4 pre-existing dead-code warnings only)
- `git -c core.whitespace=cr-at-eol diff --check -- src-tauri/src/stream_host.rs` — **`RC=0`**

---

## 4. Files Changed & Safety Confirmation
- Modified: `src-tauri/src/stream_host.rs` (only `parse_ffmpeg_audio_bitrate_kbps`, its call site in `parse_ffmpeg_probe_stderr`, and its unit test).
- Created: `docs/qa/VIDEO_STREAMING_O14_PHASE1_AUDIO_BITRATE_PARSER_FIX.md` (original O14 audit report left untouched).
- No staging, commits, push, deploy, release, reset, clean, checkout, or stash performed.
- All unrelated dirty/untracked files and bundled resources preserved untouched; AV1 remains opt-in and dormant.
