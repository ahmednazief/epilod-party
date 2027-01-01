# O8-C Phase 0 — AV1 SmartRemux Smoke Validation Report

- **Date:** 2026-12-31
- **Mode:** Strictly non-invasive Phase 0 validation (no source edits, no staging, no commits, AV1 remains disabled by default).
- **Bundled tools:**
  - `src-tauri/resources/mpv/ffmpeg.exe` (`108,471,296` bytes)
  - `src-tauri/resources/mpv/mpv.exe` (`121,794,560` bytes)
- **Isolated output dir:** `%TEMP%\epilod_o8c_phase0\`

## 1. Test Inputs & Metadata

- **Existing MP4 fixture:** `C:\Users\20183105\AppData\Local\Temp\epilod-o16b-ab-1798641685\valorant_real_750k_av1_nvenc.mp4` (`961,543` bytes)
  - `av1 (Main) (av01 / 0x31307661)`, `yuv420p(tv, bt709, progressive)`, `1280x720`, `23.98 fps`, `24k tbn`, `782 kb/s`, `00:00:09.80`, video-only (no audio track).
- **MKV fixture:** No pre-existing `.mkv` AV1 fixture was found on disk. Created an isolated pure stream-copy `.mkv` (`-c copy`, zero re-encode, `MKV_COPY_RC=0`) at `%TEMP%\epilod_o8c_phase0\valorant_real_750k_av1_copy.mkv` (`937 KiB` video, `1k tbn`).

## 2. Stream-Copy Remux Results (Exact Epilod SmartRemux fMP4 Flags)

Command shape:
```text
ffmpeg -hide_banner -y [-ss 3.050 -noaccurate_seek] -i <src>
  -map 0:V:0 -map 0:a:0? -map_chapters -1 -sn -dn
  -c:v copy -c:a copy -avoid_negative_ts make_zero -flags +global_header
  -f mp4 -movflags frag_keyframe+empty_moov+default_base_moof <out.fmp4>
```

| Output | FFmpeg RC | Size | `top` boxes | `moof` / `mdat` | `av01` | `av1C` | `tfdt` progression |
| :--- | :-: | --: | :--- | :-: | :-: | :--- | :--- |
| `from_mp4.fmp4` | **`0`** | `961,543 B` | `ftyp, moov, moof, mdat, ...` | `4 / 4` | `True` | `size=28 ver=1 marker=1 profile=0 level=5 bitdepth=8 config_obu_bytes=16` | `[0, 72072, 144144, 216216]` (`24k tbn` = `3.003s/seg`) |
| `from_mkv.fmp4` | **`0`** | `962,463 B` | `ftyp, moov, moof, mdat, ...` | `4 / 4` | `True` | `size=28 ver=1 marker=1 profile=0 level=5 bitdepth=8 config_obu_bytes=16` | `[0, 48048, 96096, 144144]` (`16k tbn` = `3.003s/seg`) |
| `from_mkv_seek3.fmp4` | **`0`** | `637,243 B` | `ftyp, moov, moof, mdat, ...` | `3 / 3` | `True` | `size=28 ver=1 marker=1 profile=0 level=5 bitdepth=8 config_obu_bytes=16` | `[0, 48048, 96096]` (`16k tbn` = `3.003s/seg`) |

All three preserved `937 KiB` / `620 KiB` AV1 video packets verbatim with zero video re-encoding and valid `av1C` (`ver=1, marker=1, profile=0 [Main], level=5, bitdepth=8, config_obu_bytes=16`).

## 3. Application-Specific Parsing Status

- `can_smart_remux` (`src-tauri/src/stream_host.rs:647-688`): intentionally rejects `"av1"` today (Phase 1 work).
- `epilod-core::fmp4` (`Fmp4StreamSplitter`, `parse_init_track_timescales`, `shift_moof_tfdt_in_place`): strictly ISO BMFF box-based (`moov`/`moof`/`traf`/`tfdt`/`mdat`); verified structurally compatible with the generated `ftyp`/`moov`/`moof`/`mdat` layouts and `tfdt` values above.
- `extract_remux_keyframes`: not directly executed on a standalone Rust test binary in Phase 0 (no source edits allowed); `-ss 3.050 -noaccurate_seek` landed cleanly on the exact 2nd keyframe (`3/4` fragments, `0`-based `tfdt`).

## 4. Bundled `mpv` Playback & Seek to EOF

Command: `mpv --no-config --vo=null --ao=null --msg-level=all=error [--start=3.0] <file>` *(standalone mpv smoke test, distinct from full Tauri HLS SmartRemux E2E)*.

| File | Full Play → EOF | Seek `3.0s` → EOF |
| :--- | :-: | :-: |
| `from_mp4.fmp4` | **`RC=0`** | **`RC=0`** |
| `from_mkv.fmp4` | **`RC=0`** | **`RC=0`** |
| `from_mkv_seek3.fmp4` | **`RC=0`** | **`RC=0`** |

## 5. Limitations & Untested Items

- No pre-existing third-party `.mkv` AV1 fixture was on disk (tested with a stream-copied `.mkv` of the real MP4 fixture).
- Tested fixture is **video-only** (audio-track copy/Opus muxing alongside AV1 SmartRemux remains to be verified in Phase 1).
- 10-bit SDR AV1 and HDR10/HLG AV1 (`av1_metadata`) were intentionally not tested (deferred past Phase 1).
- Standalone `mpv` smoke test does not replace a full Host → UDP → Viewer HLS E2E test.

## 6. Verdict

**`PASS` (for 8-bit SDR AV1 `.mp4` and `.mkv` stream-copy compatibility).**

**Phase 1 is justified**, strictly scoped to:
1. Gating AV1 SmartRemux startup on `all_support_av1` (`CAP_VIEWER_AV1`) and wiring `is_av1_active`.
2. Extending `fallback_av1_to_hevc` to transition `HostEncodeMode::SmartRemux(av1) -> Transcode(HevcNvenc/H264Nvenc)` in a new epoch (`emit_init = true`).
3. Allowing 8-bit SDR AV1 (`yuv420p`) only in `.mp4`/`.mkv`/`.mov`/`.m4v`.
