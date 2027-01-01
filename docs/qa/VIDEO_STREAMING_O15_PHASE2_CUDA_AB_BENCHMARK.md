# O15 Phase 2: Isolated CUDA Zero-Copy A/B Benchmark

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Mode:** **NO PRODUCTION IMPLEMENTATION** (isolated benchmark under `%TEMP%\epilod-o15-p2`)
**Verdict:** **`GO`** *(for SDR, progressive, `target_k > 300`, NVENC streams — behind a `cuda_disabled: Arc<AtomicBool>` runtime fallback to the existing `d3d11va`/CPU path)*

---

## 1. Benchmark Environment & Pre-Validation

- **FFmpeg binary:** bundled `src-tauri/resources/mpv/ffmpeg.exe` (`N-128766-gcd4e96eb3`, `clang 22.1.8`)
- **GPU:** `NVIDIA GeForce RTX 5060 Ti`, driver `621.47`, `16,311 MiB`
- **CPU:** `Intel(R) Core(TM) Ultra 7 265KF`
- **Quality filters available:** `ssim`, `psnr`, `xpsnr` (`libvmaf` is not compiled into bundled `ffmpeg.exe`).
- **Fixtures (in `%TEMP%\epilod-o15-p2`):**
  - 8-bit SDR H.264: `in_1080p24_sdr.mp4` (`1920x1080`, `24fps`, `10s`, `yuv420p`, `5,368,930 B`)
  - 10-bit SDR HEVC: `in_1080p24_10bit_sdr.mp4` (`1920x1080`, `24fps`, `6s`, `p010le`, `2,598,976 B`)
- **Input path confirmation:** Epilod's `stream_host.rs` feeds **encoded media files** to FFmpeg (`-i input_path`), NOT raw desktop frames. Therefore `-hwaccel d3d11va` genuinely performs hardware decode today (followed by implicit `GPU→CPU` download for CPU `scale` and `CPU→GPU` upload into `hevc_nvenc`).

---

## 2. Verified Zero-Copy Filter Graph (`-loglevel verbose`)

Command (8-bit SDR candidate):
```text
-hwaccel cuda -hwaccel_output_format cuda -i in_1080p24_sdr.mp4
-vf "scale_cuda=w=1280:h=720:force_original_aspect_ratio=decrease:interp_algo=lanczos:format=nv12,setsar=1"
-c:v hevc_nvenc -preset p5 -b:v 750k -maxrate 810k -bufsize 525k -g 48 -keyint_min 48 -no-scenecut 1
```
Confirmed verbose diagnostics:
- `Reinit context to 1920x1088, pix_fmt: cuda`
- `[Parsed_scale_cuda_0] w:1920 h:1080 fmt:nv12 -> w:1280 h:720 fmt:nv12` (`9 tap 'lanczos'`, `2 passes`)
- `[Parsed_setsar_1] w:1280 h:720 sar:1/1 dar:16/9 -> sar:1/1 dar:16/9`
- `Using input frames context (format cuda) with hevc_nvenc encoder.`
- `0 decode errors`; **zero** `auto_scale`, `hwdownload`, or `hwupload` inserted.
- **10-bit SDR check (`p010le → scale_cuda format=nv12 → hevc_nvenc`):** **`RC=0`**, `207,027 B` (`48` frames).
- **Odd dimension check (`w=1281:h=721`):** `RC=0` (FFmpeg auto-rounded/handled inside `scale_cuda`; computing even target dims in Rust remains recommended for strict predictability).

---

## 3. 3x Paired Alternating A/B Results (`10s 1080p24 → 720p24 hevc_nvenc 750k`)

| Trial | Wall (`ms`) | Process CPU (`ms`) | Speed (`x`) | Output Bytes |
| --- | ---: | ---: | ---: | ---: |
| A1 (`d3d11va` + CPU `scale`) | `812` | `1,921.9` | `26.8x` | `1,030,352` |
| A2 (`d3d11va` + CPU `scale`) | `632` | `2,125.0` | `26.4x` | `1,030,352` |
| A3 (`d3d11va` + CPU `scale`) | `645` | `1,765.6` | `26.1x` | `1,030,352` |
| **A Median** | **`645 ms`** | **`1,921.9 ms`** | **`26.4x`** | **`1,030,352 B`** |
| B1 (`cuda` + `scale_cuda`) | `513` | `250.0` | `27.4x` | `1,035,792` |
| B2 (`cuda` + `scale_cuda`) | `516` | `328.1` | `27.3x` | `1,035,792` |
| B3 (`cuda` + `scale_cuda`) | `521` | `468.8` | `27.0x` | `1,035,792` |
| **B Median** | **`516 ms` (`-20.0%`)** | **`328.1 ms` (`-82.9%`, `5.9x` lower)** | **`27.3x` (`+3.4%`)** | **`1,035,792 B` (`+0.5%`)** |

---

## 4. Quality Parity (`ssim` / `psnr` vs `720p` CPU Lanczos Reference)

| Metric | A (`d3d11va` + CPU Lanczos) | B (`cuda` + `scale_cuda` 9-tap Lanczos) | Delta (B − A) |
| --- | ---: | ---: | ---: |
| `SSIM Y` (luma) | `0.991952` | `0.991916` | **`-0.000036`** (parity) |
| `SSIM All` | `0.992040` | `0.991590` | `-0.000450` |
| `PSNR y` (luma) | `43.05 dB` | `43.06 dB` | **`+0.01 dB`** (parity) |
| `PSNR average` | `41.98 dB` | `41.59 dB` | `-0.39 dB` *(note: reference used CPU Lanczos, giving A a slight U/V self-bias)* |

*(Note: `testsrc2` synthetic footage was used; testing a real gameplay/film clip and confirming `cuda_disabled` fallback belong in Phase 3 implementation validation.)*

---

## 5. Final Verdict & Minimal Next Step

**Verdict: `GO`**

- **Huge, repeatable win:** **`-82.9%` host CPU time** (`1,921.9 ms → 328.1 ms` median), **`-20.0%` wall-clock**, **`+3.4%` encode speed**, **zero `hwdownload`/`hwupload`**, and **luma quality parity** (`SSIM Y` within `0.00004`, `PSNR y` `+0.01 dB`).
- **Keep unchanged:** HDR10/HLG/DoVi-P5 (`libplacebo`/CPU `zscale`), `target_k <= 300` (`hqdn3d`), interlaced (`bwdif`), QSV/AMF/`Libx265`/`Libx264`, and O8-C SmartRemux.
- **Next step (Phase 3, when approved):** Wire the minimal `cuda → scale_cuda → nvenc` path in `src-tauri/src/stream_host.rs` behind a `cuda_disabled: Arc<AtomicBool>` fallback mirroring `d3d11va_disabled`, with deterministic unit tests + full `stream_e2e` validation.

---

## 6. Constraints Confirmation
- Zero production source, test, protocol, bundled-resource, or existing QA report edits.
- All temporary benchmark artifacts live strictly under `%TEMP%\epilod-o15-p2`.
- No staging, commits, push, deploy, release, reset, clean, stash, checkout, or discard performed.
- All dirty and untracked files preserved untouched; AV1 remains opt-in and dormant.
