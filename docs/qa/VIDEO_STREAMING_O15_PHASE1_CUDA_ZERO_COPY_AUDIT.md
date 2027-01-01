# O15 Phase 1: NVIDIA CUDA + `scale_cuda` Zero-Copy Feasibility Audit

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Mode:** **STRICT READ-ONLY** (no source, test, protocol, or existing QA report edits)
**Verdict:** **`CONDITIONAL GO`** *(bundled FFmpeg already supports full GPU-resident `cuda → scale_cuda → nvenc` for SDR streams `> 300 kbps`; requires a small Phase 2 apples-to-apples benchmark and `scale_cuda` syntax verification before production wiring)*

---

## 1. Current Pipeline Map & CPU↔GPU Transfers

Verified directly from `src-tauri/src/stream_host.rs:1144–1255`:

```text
Input file
  → -hwaccel d3d11va (NO -hwaccel_output_format d3d11)
  → [TRANSFER #1 — GPU→CPU]: implicit hwdownload to system RAM on every frame
  → CPU bwdif=mode=0:parity=-1:deint=1                 (if is_interlaced)
  → CPU scale='min(max_w,...)'...:flags=lanczos,setsar=1
  → CPU hqdn3d=1.2:1.2:3:3                             (if target_k <= 300)
  → [HDR only] libplacebo (Vulkan) OR CPU setparams+zscale+tonemap
  → CPU format=nv12
  → [TRANSFER #2 — CPU→GPU]: implicit upload into hevc_nvenc / h264_nvenc
  → NVENC encode → fMP4 mux → pipe:1
```

On the dominant common case (SDR, progressive, `target_k > 300`, NVIDIA host), **every frame makes 2 unnecessary full-frame PCIe transfers** plus full CPU `lanczos` scaling.

---

## 2. Bundled FFmpeg Capabilities (`src-tauri/resources/mpv/ffmpeg.exe`)

Directly probed against the actual bundled binary (no external FFmpeg used):
- **Version:** `N-128766-gcd4e96eb3`, `clang 22.1.8` (`mpv-winbuild-cmake`).
- **Relevant build flags:** `--enable-cuda-llvm --enable-cuvid --enable-nvdec --enable-nvenc --enable-libplacebo --enable-libzimg --enable-amf --enable-libvpl`.
- **`-hwaccels`:** `cuda`, `vaapi`, `dxva2`, `qsv`, `d3d11va`, `vulkan`, `d3d12va`, `amf`.
- **CUDA filters available:** `scale_cuda`, `hwupload_cuda`, `colorspace_cuda`, `pad_cuda`, `bwdif_cuda`, `yadif_cuda`, `overlay_cuda`, `transpose_cuda`, `bilateral_cuda`, `chromakey_cuda`, `thumbnail_cuda`.
- **NVENC encoders available:** `av1_nvenc`, `h264_nvenc`, `hevc_nvenc`.
- **Notable absences:** No `tonemap_cuda` (only CPU `tonemap`, `tonemap_vaapi`, and Vulkan `libplacebo`); no `hqdn3d_cuda` / CUDA denoise equivalent.

---

## 3. Minimal Proposed CUDA Zero-Copy Path

**Eligibility gate (strictly SDR, progressive, `target_k > 300`, NVENC):**
- `eff_encoder` in `{HevcNvenc, H264Nvenc}` (and future `Av1Nvenc` when enabled).
- `!spec.media.is_hdr10 && !spec.media.is_hlg && !spec.media.is_dovi_p5` (HDR keeps existing `libplacebo`/CPU `zscale` path).
- `!spec.media.is_interlaced` (interlaced keeps CPU `bwdif` until `bwdif_cuda` is separately validated).
- `target_k > 300` (ultra-low bitrates keep CPU `hqdn3d`).
- `vcodec` in `{"h264", "hevc", "av1", "vp9"}` and supported NVDEC pixel format (start with 8-bit `yuv420p`; probe 10-bit `yuv420p10le`/`p010le` separately).

**Proposed FFmpeg args (true GPU-resident zero-copy):**
```text
-hwaccel cuda -hwaccel_output_format cuda
-vf "scale_cuda=w=...:h=...:force_original_aspect_ratio=decrease:interp_algo=lanczos:format=nv12,setsar=1"
-c:v hevc_nvenc ...
```
- **CPU↔GPU transfers:** **0** (`NVDEC → CUDA surface → scale_cuda → NVENC`, all VRAM-resident on the single implicit CUDA context created by `-hwaccel cuda`).
- **GPU→GPU VRAM write:** 1 normal resize write inside `scale_cuda`.
- **Syntax caveat to verify in Phase 2:** Unlike CPU `scale`, `scale_cuda` uses `interp_algo=lanczos` (not `flags=lanczos`) and may reject `trunc(oh*dar/2)*2` or `force_divisible_by=2`; computing even target dimensions in Rust from probed `width`, `height`, `max_w`, `max_h` avoids filter-expression surprises.

---

## 4. Compatibility, Fallback, & Regression Audit

| System / Case | Behavior |
| --- | --- |
| Supported NVIDIA GPU (SDR, `> 300k`) | Uses `cuda → scale_cuda → nvenc` |
| CUDA init / filter failure | Mirror existing `d3d11va_disabled: Arc<AtomicBool>` with `cuda_disabled: Arc<AtomicBool>`: retry immediately with existing `d3d11va`/CPU path |
| HDR10 / HLG / DoVi-P5 | Unchanged (`libplacebo` or CPU `zscale`) |
| Interlaced / `<= 300k` (`hqdn3d`) | Unchanged (existing `d3d11va`/CPU path) |
| Non-NVIDIA / QSV / AMF / `Libx265` / `Libx264` | Unchanged |
| O8-C AV1 SmartRemux (`-c:v copy`) | Unchanged |
| O16a `Libx265` watchdog & O16b dormant AV1 | Unchanged |
| Weak-Link ABR, NVENC presets/VBV/B-frames, timestamps | Unchanged |

---

## 5. Required Phase 2 Controlled Benchmark Design

Before any production wiring, run an isolated temp-dir A/B benchmark using bundled `src-tauri/resources/mpv/ffmpeg.exe` comparing:
- **Baseline:** `-hwaccel d3d11va` + CPU `scale=flags=lanczos,format=nv12` + `hevc_nvenc`
- **Candidate:** `-hwaccel cuda -hwaccel_output_format cuda` + `scale_cuda=interp_algo=lanczos:format=nv12` + `hevc_nvenc`

Measure on identical SDR `1080p → 720p` and `4K → 720p` inputs:
1. Encoding speed (`x` realtime) and wall-clock time.
2. Process CPU% and peak RAM.
3. GPU compute%, VRAM usage, and decode/encode engine utilization.
4. VMAF/SSIM parity (confirm `scale_cuda` `lanczos` matches or exceeds CPU `lanczos`).
5. Startup latency and closed-GOP segment duration stability.
6. Explicit negative test confirming fallback when CUDA is unavailable/forced to fail.

---

## 6. Final Verdict & Unresolved Assumptions

**Verdict: `CONDITIONAL GO`**

- Eliminates 2 full-frame PCIe transfers + CPU `lanczos` scaling per frame using features **already compiled into bundled `ffmpeg.exe`**.
- **Unresolved assumptions to close in Phase 2:**
  1. Exact bundled `scale_cuda` option syntax (`format=nv12`, `interp_algo=lanczos`, even-dimension handling, `setsar=1` compatibility on CUDA frames).
  2. Actual measured CPU/speed/VRAM/VMAF delta on this GPU (no claim made before benchmarking).
  3. Whether 10-bit SDR `yuv420p10le` → `scale_cuda=format=nv12` works cleanly on bundled FFmpeg + NVDEC.

---

## 7. Constraints Confirmation
- Strict read-only investigation: zero source, test, protocol, or existing QA report edits.
- Only this new report was created.
- No staging, commits, push, deploy, release, reset, clean, stash, checkout, or discard performed.
- All dirty and untracked files preserved untouched; AV1 remains opt-in and dormant.
