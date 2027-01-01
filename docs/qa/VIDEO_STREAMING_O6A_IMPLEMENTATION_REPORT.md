# Epilod Party — O6-A Implementation & Verification Report

**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**Baseline HEAD:** `b87501a801ec5cdda998f20fcdc461ba8112a3d9` (unchanged; nothing staged or committed)
**Verdict:** **29/30 E2E — STRICT `30/30` GATE NOT YET MET** (Run 1: `10/10`, Run 2: `10/10`, Run 3: `9/10` — `HOST-250k-UL` `632ms` across `1` event)

---

## 1. Exact Changed Files

| File | Changes |
| --- | --- |
| `src-tauri/src/stream_host.rs` | Removed `-spatial-aq 1` / `-aq-strength 8` from all 6 NVENC arms and `probe_nvenc_quality_tier`; preserved `-no-scenecut 1`; kept tight VBV (`1.04–1.08× / 0.55–0.70×`) for `<=900k` and non-NVENC; widened VBV (`1.50× / 2.50×`) + probe-gated `-bf 2` **together** strictly above `900k` NVENC VBR; added `probe_nvenc_bframes` (`-frames:v 6`) + `nvenc_bframes: bool` on `EncoderProbeResult` / `FfmpegCommandSpec` / `ActiveHostSession` with runtime step-down to `false` on early exit; updated/added unit tests |
| `src-tauri/src/stream_e2e.rs` | Added `nvenc_bframes: false,` to the single `FfmpegCommandSpec` initializer at line `1088` |

Unchanged as required: **`QSV`**, **`AMF`**, **`Libx264`**, **`SmartRemux`**, **`stream_viewer.rs`**, **`p2p_stream.rs`**, Cloudflare Worker, frontend, and all E2E assertions/thresholds.

---

## 2. Before / After VMAF Comparison (`750k`, `C:\ffmpeg\bin\ffmpeg.exe` `libvmaf`)

*(Note: Bundled `src-tauri/resources/mpv/ffmpeg.exe` lacks `libvmaf`; VMAF was measured with `C:\ffmpeg\bin\ffmpeg.exe`. Original Phase 3 movie clips are no longer present in `scratch/`, so two deterministic 6s 1280×720@24fps clips were used.)*

### 2.1 `testsrc2` (1280×720, 6s, `750k`)

| Config | `hevc_nvenc` Bytes | VMAF | `h264_nvenc` Bytes | VMAF |
| --- | ---: | ---: | ---: | ---: |
| Baseline (`AQ=1`, `1.08/0.70`, no `bf`) | `607,300` | `68.973` | `597,467` | `68.719` |
| `NO-AQ`, `1.50/2.50`, `bf 2` | `627,662` | **`69.000` (`+0.027`)** | `608,627` | **`68.986` (`+0.267`)** |

### 2.2 Dark/Grainy Moving Texture (`mandelbrot + brightness=-0.18 + noise=8`, 1280×720, 6s, `750k`)

| Config | `hevc_nvenc` Bytes | VMAF | `h264_nvenc` Bytes | VMAF |
| --- | ---: | ---: | ---: | ---: |
| Baseline (`AQ=1`, `1.08/0.70`, no `bf`) | `629,869` | `60.134` | `634,970` | `53.626` |
| `NO-AQ`, `1.08/0.70`, **`bf 2`** | `641,322` | `59.274` (`-0.860`) | `628,927` | **`51.201` (`-2.425`)** |
| `NO-AQ`, `1.08/0.70`, **no `bf`** | `644,795` | `59.773` (`-0.361`) | `631,637` | **`55.216` (`+1.590`)** |
| `NO-AQ`, **`1.50/2.50`, `bf 2`** | `661,682` | **`61.092` (`+0.958`)** | `664,005` | **`55.653` (`+2.027`)** |

**Key empirical discovery:**
1. **`-bf 2` under tight `0.70×` VBV hurts VMAF** (`hevc`: `-0.50`, `h264`: `-4.01`). B-frames must be paired with widened `1.50×/2.50×` VBV.
2. **Runtime probe verified:** `probe_nvenc_bframes` returned `RC=0` on both `hevc_nvenc` and `h264_nvenc`.

---

## 3. E2E Results & Iteration History

### 3.1 O6-A v1 (`>650k` wide VBV + `-bf 2`) — **8/10 FAIL** (`scratch/o6a_e2e_run_1.log`)
- Widening VBV at `750k` caused `seg=0` burst overshoot (`348–353 KB` vs baseline `343–346 KB`).
- `ADSL-700k`: **FAIL** (`5,506ms` across `3` events).
- `MIXED-A`: **FAIL** (`658ms` across `1` event).
- `HOST-250k-UL`: `buf_4500=20,033ms` (up from `15–17s`).
- **Action:** Moved widened VBV + probe-gated `-bf 2` together to **`target_k > 900`**.

### 3.2 O6-A v2 (Final: `NO-AQ` everywhere, `>900k` wide VBV + `-bf 2`)

- `stream_host::tests`: **40/40 PASS** (`1.20s`)
- `stream_viewer::tests`: **14/14 PASS**
- Unfiltered `stream_e2e` batches (**no retries, no filters, no relaxed assertions**):

| Batch | Log | Result | `ADSL-700k` | `MIXED-A` | `DUAL-TIER-A` | `HOST-250k-UL` | `O7B-F3` Late Join | `WIDE-VARGOP` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Run 1** | `scratch/o6a_final_e2e_run_1.log` | **10/10 PASS** (`197.25s`) | `0ms`, `segs=7` | `0ms`, `segs=8` | `0ms`, `segs=7` | `0ms`, `buf_4500=15754ms` | `settled=8.500s`, `rem=5500ms` | `eof_seen=true` |
| **Run 2** | `scratch/o6a_final_e2e_run_2.log` | **10/10 PASS** (`169.93s`) | `0ms`, `segs=8` | `0ms`, `segs=8` | `0ms`, `segs=8` | `0ms`, `buf_4500=15038ms` | `settled=8.500s`, `rem=5500ms` | `eof_seen=true` |
| **Run 3** | `scratch/o6a_final_e2e_run_3.log` | **9/10 FAIL** (`182.23s`, `RC=101`) | `0ms`, `segs=8` | `0ms`, `segs=8` | `0ms`, `segs=7` | **`632ms` (1 event), `segs=7`, `fwd_dropped=9.3%`** | `settled=8.500s`, `rem=5500ms` | `eof_seen=true` |

---

## 4. Remaining Limitations & Honest Risk Note

1. **Strict `30/30` gate not met (`29/30`).** Run 3 failed `regression_quarter_mbps_250k_host_uplink_smooth_movie_live_e2e` with `632ms` (1 event).
2. **`seg=0` size slightly increased at `750k` (`NO-AQ`):** Across all 3 runs, `hevc_nvenc` `seg=0` was **`355,843–359,349 B`** (vs pre-O6-A **`342,861–345,983 B`**, **`+3.8%`**). That matches the dark/grainy clip result (`hevc_noaq_tight_nobf` = `644,795 B` vs `629,869 B`, `-0.361` VMAF), suggesting `-spatial-aq 1` helped bit-budget stability slightly on `hevc_nvenc` at `750k` under tight `0.70×` VBV.
3. **Real movie clips unavailable:** VMAF was measured on synthetic clips; re-validation on the 5 real Phase 3 movie clips is recommended before committing O6-A.
4. **Hardware scope:** Only the local NVIDIA GPU was probed/tested; Pascal/GTX 1650/TU117 fallback relies on the runtime `probe_nvenc_bframes` + early-exit step-down.
5. **Recommended next step:** Decide whether to (a) keep `-spatial-aq 1` on `hevc_nvenc` `<=900k` tight-VBV while omitting it for `>900k` wide-VBV VBR / `h264_nvenc`, or (b) re-run the 3-batch `stream_e2e` gate as-is before deciding.
