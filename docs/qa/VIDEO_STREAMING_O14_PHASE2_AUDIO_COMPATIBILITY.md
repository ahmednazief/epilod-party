# O14 Phase 2: SmartRemux Audio Pass-Through Compatibility Validation

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Mode:** **VALIDATION ONLY** (zero production source, test, protocol, or bundled resource edits; temp fixtures under `%TEMP%\epilod-o14-p2`)
**Recommendation:** **`GO`** *(current `SmartRemux` audio policy — copy `aac`/`opus` `<= 128 kbps`, transcode everything else to `libopus` — is verified compatible across fMP4 mux, seek, and bundled `mpv.exe` EOF; keep policy unchanged)*

---

## 1. Codec Compatibility Matrix (Bundled `ffmpeg.exe` + `mpv.exe`)

All fixtures are 6s `640×360` `24fps` H.264 (`-g 48`) + 48kHz stereo audio generated with bundled `src-tauri/resources/mpv/ffmpeg.exe` under `%TEMP%\epilod-o14-p2`:

| Fixture | FFmpeg Probe Line | Mode | `mux_rc` / `seek_rc` | Size / Seek Size (`B`) | fMP4 Boxes & Sample Entry | `mpv` Full / `--start=3.0` / Seek fMP4 |
| --- | --- | --- | ---: | --- | --- | --- |
| `aac_64k` (MKV) | `Audio: aac (LC), 48000 Hz, stereo, fltp` | `-c:a copy` | `0 / 0` | `473,491 / 282,983` | `ftyp/moov/moof/mdat`, **`mp4a=true`**, `Opus=false` | `0 / 0 / 0` (EOF) |
| `opus_64k` (MKV) | `Audio: opus, 48000 Hz, stereo, fltp` | `-c:a copy` | `0 / 0` | `487,270 / 292,599` | `ftyp/moov/moof/mdat`, `mp4a=false`, **`Opus=true`** | `0 / 0 / 0` (EOF) |
| `ac3_192k_fallback` (MKV) | `Audio: ac3, 48000 Hz, stereo, fltp, 192 kb/s` | `libopus 64k` | `0 / 0` | `486,703 / 290,496` | `ftyp/moov/moof/mdat`, `mp4a=false`, **`Opus=true`** | `0 / 0 / 0` (EOF) |
| `aac_192k_overcap` (MKV) | `Audio: aac (LC), 48000 Hz, stereo, fltp` | `libopus 64k` | `0 / 0` | `490,630 / 293,229` | `ftyp/moov/moof/mdat`, `mp4a=false`, **`Opus=true`** | `0 / 0 / 0` (EOF) |
| `no_audio` (MKV) | *(none)* | `-an` | `0 / 0` | `422,950 / 247,486` | `ftyp/moov/moof/mdat`, `mp4a=false`, `Opus=false` | `0 / 0 / 0` (EOF) |

*(Note: in the `mpv` PowerShell filter, the single matched line in `errs=1/1/1` was `"Exiting... (End of file)"`, with **zero** decode errors across all 15 runs. Every `SmartRemux` seek used exact production args: `-ss 3.050 -noaccurate_seek`.)*

---

## 2. Container Probing Observation (MKV vs MP4)

- **MP4 / M4V / MOV:** FFmpeg emits stream-level bitrates with disposition suffixes (e.g., `64 kb/s (default)`). Following the O14 Phase 1 parser fix, `SmartRemux` cleanly activates **`-c:a copy`** (`mp4a=true`, `audio_codec=Some("aac")`, `decode_errs=0`, `-13.2 KB` across 6s as verified live in `o8c_phase1_4_live_av1_smart_remux_media_seek_and_eof`).
- **MKV:** FFmpeg often omits per-stream `kb/s` for AAC and Opus (`Audio: aac (LC), 48000 Hz, stereo, fltp`). Per current fail-closed policy (`unwrap_or(256)`), `SmartRemux` safely falls back to `libopus` transcode — no invalid/oversized audio is ever accidentally copied.

---

## 3. Regression Results

- `cargo test -p epilod-party --lib o14_phase1_ -- --nocapture` — **`RC=0`**, **1 passed; 0 failed** (`0.00s`)
- `cargo test -p epilod-party --lib live_e2e_ffmpeg_encrypted_udp_mpv_seek_shaders_audio_only_and_subtitles -- --nocapture` — **`RC=0`**, **1 passed; 0 failed** (`11.02s`; Stages A–I PASSED including encrypted UDP, `mpv.exe`, shaders, seek, big seek epoch 2, audio-only `-f tee` epoch 3, subtitles)
- `git -c core.whitespace=cr-at-eol diff --check -- src-tauri/src/stream_host.rs src-tauri/src/stream_viewer.rs src-tauri/src/stream_e2e.rs` — **`RC=0`**
- *(Previous runs from this same unchanged tree: `stream_host::tests` **60/60 `RC=0`**, `o8c_phase1_4_live_av1_smart_remux_media_seek_and_eof` **`RC=0`**, `o15_phase3_1_cuda_runtime_failure_injection_and_session_reset` **`RC=0`**, `cargo check -p epilod-core -p epilod-party --tests` **`RC=0`**.)*

---

## 4. Limitations & Constraints Confirmation
- Single-PC validation only; no second physical device or `epilod-qa` account.
- MKV sources without per-stream `kb/s` remain safely transcoded to `libopus` (do not broaden pass-through without a reliable stream-size/bitrate probe).
- Zero production source, test, protocol, config, or bundled-resource edits in Phase 2.
- No staging, commits, push, deploy, release, reset, clean, checkout, or stash performed; all dirty/untracked files preserved untouched.
