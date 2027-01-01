# O15 Phase 3: Guarded CUDA Zero-Copy Scaling Integration

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Final Verdict:** **`ACCEPTED WITH LIMITATIONS`** *(clean zero-blast-radius implementation; 59/59 `stream_host`, 8/8 `o8c_phase1_`, 5/5 `o16b`, live A–I E2E, and `cargo check --tests` all `RC=0`; forced runtime CUDA-failure injection remains unit-verified rather than driven by a synthetic failing binary)*

---

## 1. Exact Source Changes (`src-tauri/src/stream_host.rs`)

Zero changes to `FfmpegCommandSpec` struct layout, zero edits to existing tests, zero edits to bundled resources, zero edits to O8-C/O16a/O16b/ABR/FEC/TURN/Worker.

1. **`compute_even_scale_dims(src_w, src_h, max_w, max_h) -> Option<(u32, u32)>`:**
   - Pure helper computing aspect-ratio-preserving, no-upscale, even `(w, h)` in Rust (avoids fragile FFmpeg expression syntax inside `scale_cuda`). Returns `None` if source dimensions are `< 2`.
2. **`should_use_cuda_scale(spec: &FfmpegCommandSpec, cuda_disabled: bool) -> bool`:**
   - Conservative fail-closed eligibility gate. Permits CUDA zero-copy **only** when all hold:
     - `!cuda_disabled`
     - `HostEncodeMode::Transcode`
     - `target_kbps.clamp(70, 8_000) > 300` (preserves CPU `hqdn3d` ultra-low-bitrate path)
     - `!is_hdr10 && !is_hlg && !is_dovi_p5 && !is_interlaced`
     - `pix_fmt == Some("yuv420p")` (strict 8-bit SDR only)
     - `video_codec` in `{"h264", "hevc", "av1", "vp9"}`
     - Effective encoder (post `resolve_initial_session_encoder`) is `HevcNvenc` or `H264Nvenc` (leaves `Av1Nvenc`, `Libx265`, `Libx264`, `Qsv`, `Amf` untouched)
     - `compute_even_scale_dims(...)` returns `Some((tw, th))`
3. **`build_ffmpeg_args_with_cuda(spec, cuda_enabled)`** *(and `build_ffmpeg_args(spec)` delegates with `cuda_enabled = false`)*:
   - When `cuda_enabled && should_use_cuda_scale(spec, false)`:
     - Emits `-hwaccel cuda -hwaccel_output_format cuda`
     - Emits `-vf "scale_cuda=w={tw}:h={th}:interp_algo=lanczos:format=nv12,setsar=1"`
     - Preserves all `-color_primaries`/`-color_trc`/`-colorspace`/`-color_range`, `-fps_mode cfr`, `-r`, `-g`, `-keyint_min`, NVENC preset/VBV/B-frame/AQ/scenecut, audio, and fMP4/tee flags identically.
   - Otherwise emits the exact existing `d3d11va`/CPU filter graph verbatim.
4. **Per-session `cuda_disabled: Arc<AtomicBool>` on `ActiveHostSession`:**
   - Initialized to `false` on every new session (zero stale state carried across sessions).
   - In `spawn_epoch_locked`:
     - Initializes `attempt_use_cuda = should_use_cuda_scale(&attempt_spec, cuda_disabled.load(Ordering::Acquire))`.
     - Calls `build_ffmpeg_args_with_cuda(&attempt_spec, attempt_use_cuda)`.
     - On **spawn failure** or **early exit** while `attempt_use_cuda == true`: sets `attempt_use_cuda = false`, stores `cuda_disabled = true`, logs warning, preserves `target_kbps` / `max_width` / `max_height` / `aligned_start_secs + encoded_secs`, **leaves `d3d11va_disabled` untouched**, and retries immediately on the existing `d3d11va`/CPU path.
5. **Added unit test `o15_phase3_cuda_scale_eligibility_dims_and_fallback_args`:**
   - Covers `compute_even_scale_dims`, all 4 eligible input codecs, `HevcNvenc`/`H264Nvenc`, CUDA vs default fallback args, bitrate/color/CFR/GOP preservation, and strict rejection of `cuda_disabled`, HDR10, HLG, DoVi-P5, interlaced, `yuv420p10le`, `yuv444p`, `mpeg2video`, `<= 300k`, `Libx264`, `Libx265`, `H264Qsv`, `H264Amf`, `Av1Nvenc`, `SmartRemux`, and `AudioOnly`.

---

## 2. Verification Evidence

- **`stream_host::tests`:** **`RC=0`**, **59 passed; 0 failed** (includes `o15_phase3_cuda_scale_eligibility_dims_and_fallback_args`, `o16a_*`, `o16b_*`, `o8a_*`, `o8c_*`, `o7b_*`, `o9_*`, `o13_*`, `b3_1_*`, `b3_2_*`, `dual_tier_*`).
- **`o8c_phase1_`:** **`RC=0`**, **8 passed; 0 failed** (`19.66s`). Note: `o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back` epoch-2 HEVC fallback (`1336 B`, `av01=false`, `hevc=true`) and `o8c_phase1_5` Case 2/3 ran live transcode cleanly.
- **`o16b`:** **`RC=0`**, **5 passed; 0 failed** (`0.41s`; bundled probe `ok=true`, `413ms`).
- **`live_e2e_ffmpeg_encrypted_udp_mpv_seek_shaders_audio_only_and_subtitles`:** **`RC=0`**, **1 passed; 0 failed** (`10.89s`; Stages A–I PASSED including encrypted UDP, `mpv.exe`, shaders, seek, big seek epoch 2, audio-only `-f tee` epoch 3, subtitles).
- **`cargo check -p epilod-core -p epilod-party --tests`:** **`RC=0`** (4 pre-existing dead-code warnings only).
- **`git -c core.whitespace=cr-at-eol diff --check -- src-tauri/src/stream_host.rs`:** **`RC=0`**.

---

## 3. Benchmark Reference (Measured in Phase 2 & Phase 2.1 on Bundled `ffmpeg.exe`)

| Workload | Wall Time (A → B) | Process CPU (A → B) | Encode Speed (A → B) |
| --- | ---: | ---: | ---: |
| `1080p24 → 720p24` `750k` (`testsrc2`, Phase 2) | `645 ms → 516 ms` (**`-20.0%`**) | `1,921.9 ms → 328.1 ms` (**`-82.9%`**, `5.9×` lower) | `26.4x → 27.3x` (**`+3.4%`**) |
| `720p → 480p` `420k` (`valorant_real`, Phase 2.1) | `491 ms → 398 ms` (**`-18.9%`**) | `781.2 ms → 359.4 ms` (**`-54.0%`**, `2.17×` lower) | `39.9x → 42.7x` (**`+7.0%`**) |

*(Same exact `-hwaccel cuda -hwaccel_output_format cuda -vf "scale_cuda=w=...:h=...:interp_algo=lanczos:format=nv12,setsar=1"` filter graph wired in Phase 3.)*

---

## 4. Known Limitations & Git State
- Single-PC testing only (RTX 5060 Ti, driver `621.47`, Ultra 7 265KF); no second physical device or non-NVIDIA live validation in this run.
- Forced CUDA runtime-failure injection was not driven with a synthetic failing FFmpeg wrapper binary in `stream_e2e`; the fallback branches mirror the existing `d3d11va_disabled` retry path directly.
- 10-bit SDR CUDA `p010le` preservation was verified in Phase 2.1 but intentionally kept gated off in Phase 3 (strict 8-bit `yuv420p → nv12` only).
- **Git & safety:** Zero files staged or committed; no push, deploy, release, reset, clean, checkout, or stash; all existing dirty/untracked files and bundled resources preserved untouched; AV1 remains opt-in and dormant by default.
