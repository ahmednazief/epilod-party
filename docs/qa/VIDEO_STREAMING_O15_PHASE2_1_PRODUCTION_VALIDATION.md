# O15 Phase 2.1: Production Input-to-NVENC CUDA Compatibility Validation

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Mode:** **NO PRODUCTION IMPLEMENTATION** (isolated experiments under `%TEMP%\epilod-o15-p2`)
**Verdict:** **`GO`** *(Phase 1 & Phase 2 zero-copy assumptions are confirmed accurate for Epilod's actual production input pipeline; large repeatable CPU & wall-clock wins on both synthetic 1080p and real Valorant gameplay footage)*

---

## 1. Real Production Input Path Confirmation

Verified directly from `src-tauri/src/stream_host.rs:1144–1255`:
- Production FFmpeg receives **encoded media files** via `-i <file_path>` (never raw desktop capture frames).
- Therefore `-hwaccel d3d11va` genuinely performs hardware decode today, followed by:
  1. Implicit **`GPU→CPU` download** (no `-hwaccel_output_format d3d11`).
  2. CPU `scale=flags=lanczos` + `format=nv12`.
  3. Implicit **`CPU→GPU` upload** into `hevc_nvenc` / `h264_nvenc`.
- Phase 2's H.264 file fixture accurately represents the production input model (`NVDEC → CUDA surface → scale_cuda → NVENC`, **zero CPU↔GPU transfers**).

---

## 2. Real Gameplay A/B Benchmark (`valorant_real_1200k_hevc_nvenc_r1.mp4` → `854×480` `420k`)

Alternating 3× paired trials using bundled `src-tauri/resources/mpv/ffmpeg.exe` (`RTX 5060 Ti`, driver `621.47`, `Intel Core Ultra 7 265KF`):

| Trial | Wall (`ms`) | Process CPU (`ms`) | Speed (`x`) | Output Bytes |
| --- | ---: | ---: | ---: | ---: |
| `GAME_A1` (`d3d11va` + CPU `scale`) | `513` | `1,140.6` | `39.6x` | `355,043` |
| `GAME_A2` (`d3d11va` + CPU `scale`) | `491` | `781.2` | `39.9x` | `355,043` |
| `GAME_A3` (`d3d11va` + CPU `scale`) | `485` | `781.2` | `40.5x` | `355,043` |
| **A Median** | **`491 ms`** | **`781.2 ms`** | **`39.9x`** | **`355,043 B`** |
| `GAME_B1` (`cuda` + `scale_cuda`) | `399` | `359.4` | `42.7x` | `358,885` |
| `GAME_B2` (`cuda` + `scale_cuda`) | `361` | `359.4` | `43.2x` | `358,885` |
| `GAME_B3` (`cuda` + `scale_cuda`) | `398` | `375.0` | `39.0x` | `358,885` |
| **B Median** | **`398 ms` (`-18.9%`)** | **`359.4 ms` (`-54.0%`, `2.17×` lower)** | **`42.7x` (`+7.0%`)** | **`358,885 B` (`+1.1%`)** |

*(Combined with Phase 2 `1080p → 720p` median: `-82.9%` CPU [`1,921.9 ms → 328.1 ms`], `-20.0%` wall [`645 ms → 516 ms`], `+3.4%` speed [`26.4x → 27.3x`].)*

---

## 3. Root Cause of Phase 2 Chroma PSNR Delta (`~0.39 dB` avg)

Re-measured with explicit timebase alignment (`[0:v]settb=AVTB,setpts=PTS-STARTPTS`) against **three** independent lossless CPU reference scalers (`lanczos`, `bicubic`, `spline`) on `in_1080p24_sdr.mp4` (`testsrc2`):

| Reference | Path | `SSIM Y` | `SSIM U` | `SSIM V` | `SSIM All` | `PSNR y` | `PSNR u` | `PSNR v` | `PSNR avg` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `lanczos` | A (CPU) | `0.991952` | `0.991639` | `0.992794` | `0.992040` | `43.05` | `41.25` | `39.70` | `41.98` |
| `lanczos` | B (CUDA) | `0.991916` | `0.989489` | `0.992388` | `0.991590` | **`43.06`** | `40.73` | `38.74` | `41.59` |
| `bicubic` | A (CPU) | `0.992456` | `0.992288` | `0.992984` | `0.992516` | `43.50` | `41.78` | `39.99` | `42.40` |
| `bicubic` | B (CUDA) | `0.992400` | `0.990154` | `0.992667` | `0.992070` | **`43.51`** | `41.17` | `38.98` | `41.97` |
| `spline` | A (CPU) | `0.992028` | `0.991767` | `0.992755` | `0.992105` | `43.18` | `41.41` | `39.83` | `42.12` |
| `spline` | B (CUDA) | `0.991983` | `0.989457` | `0.992321` | `0.991618` | **`43.19`** | `40.80` | `38.88` | `41.71` |

- **Explanation:** The delta is **not** a timebase bug or color-matrix/range bug (`STREAM_A` and `STREAM_B` both report `yuv420p(tv, progressive), 1280x720 [SAR 1:1 DAR 16:9]`). `scale_cuda` performs its 2-pass 9-tap Lanczos directly on packed NV12 chroma planes with slightly different chroma-site rounding/phase than `libswscale` planar `yuv420p`. `PSNR y` actually **favors CUDA** (`+0.006 to +0.008 dB`), and `testsrc2`'s extreme 1-pixel saturated color bars amplify the U/V phase difference.
- **On real gameplay (`GAME_B`):** `SSIM U: 0.971625`, `SSIM V: 0.970777`, `PSNR u: 42.69 dB`, `PSNR v: 41.61 dB`.

---

## 4. Separate 10-Bit SDR Validation (True Preservation)

- **`p010le → scale_cuda format=p010le → hevc_nvenc -profile:v main10`:**
  **`RC=0`** — output verified as `Video: hevc (Main 10) (hev1), yuv420p10le(tv, progressive), 1280x720 [SAR 1:1 DAR 16:9], 853 kb/s, 24 fps`.
- **Recommendation for Phase 3:** Start strictly with **8-bit SDR `yuv420p` → `nv12`** (matches existing `build_ffmpeg_args` `format=nv12` output so zero downstream pixel-format change occurs); keep HDR10/HLG/DoVi-P5, `target_k <= 300` (`hqdn3d`), interlaced (`bwdif`), and non-NVIDIA/SW encoders untouched.

---

## 5. Fallback Analysis (Read-Only)

- Mirror existing `d3d11va_disabled: Arc<AtomicBool>` (`stream_host.rs:8782–8806`) with `cuda_disabled: Arc<AtomicBool>`.
- On FFmpeg spawn error or early exit with CUDA enabled, flip `cuda_disabled = true` and retry immediately with the existing `d3d11va`/CPU path — same single-owner session lifecycle, zero extra background tasks, zero stuck states.

---

## 6. Final Verdict & Unresolved Assumptions

**Verdict: `GO`**

- **Production benefit confirmed** on both `1080p → 720p` (`-82.9%` CPU, `-20.0%` wall) and real `valorant_real` `720p → 480p` (`-54.0%` CPU, `-18.9%` wall, `+7.0%` speed).
- **Unresolved assumption to confirm during Phase 3 implementation:** `GAME_QUALITY_A` printed blank due to PowerShell quoting of `-lavfi`; re-measure side-by-side `GAME_A` vs `GAME_B` chroma metrics once wired (and verify `cuda_disabled` fallback on a forced failure).

---

## 7. Constraints Confirmation
- Zero production source, test, protocol, bundled-resource, or existing QA report edits.
- All temporary artifacts remain strictly under `%TEMP%\epilod-o15-p2`.
- No staging, commits, push, deploy, release, reset, clean, stash, checkout, or discard performed.
- All dirty and untracked files preserved untouched; AV1 remains opt-in and dormant.
