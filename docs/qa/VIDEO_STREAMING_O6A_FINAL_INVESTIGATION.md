# Epilod Party — O6-A Final Read-Only Investigation Report

**Audit Type:** Strict Read-Only (no source/test edits; no Git mutations)
**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**HEAD:** `b87501a801ec5cdda998f20fcdc461ba8112a3d9` (O6-A uncommitted in `stream_host.rs` + 1 line in `stream_e2e.rs`)
**Status:** O6-A has **NOT** passed the strict `30/30` gate (`29/30` in `o6a_final_e2e_run_{1..3}.log`).

---

## 1. Benchmark Findings (`AQ=1` vs. `NO-AQ`, HEVC & H.264)

### 1.1 Availability of Original Phase 3 Movie Clips
- `scratch/phase3/` and the 5 downloaded FFV1 reference masters (`dark_cinema`, `action_grain`, `static_dialogue`, `anime`, `hdr10`) are **no longer present on disk**. Only `scratch/o6a_*.log` and `scratch/o7b_*.log` remain in the repo's `scratch/` folder.
- **Note on Phase 3 E3:** Phase 3 E3 tested `-spatial-aq 1 -temporal-aq 1` together on `750k` with widened `1.5×/2.5×` VBV — it did **not** isolate `spatial-aq 1` alone (without `temporal-aq`) on `hevc_nvenc` under tight `1.08×/0.70×` VBV.

### 1.2 Paired Measurement on Dark/Grainy 720p Clip (`mandelbrot + brightness=-0.18 + noise=8`, 6s, `C:\ffmpeg\bin\ffmpeg.exe` `libvmaf`)

| Case | Codec | Target / VBV / B-frames | Spatial AQ | Bytes | Achieved kbps | VMAF | SSIM (All) | PSNR (Avg) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| `hevc_750_aq1_tight` | `hevc_nvenc` | `750k`, `1.08/0.70`, no `bf` | **`1` (`str=8`)** | **`629,869`** | **`839.8`** | **`60.134`** | **`0.791568`** | **`30.828`** |
| `hevc_750_noaq_tight` | `hevc_nvenc` | `750k`, `1.08/0.70`, no `bf` | `0` | `644,795` (`+2.4%`) | `859.7` | `59.773` (`-0.360`) | `0.790187` | `30.803` |
| `h264_750_aq1_tight` | `h264_nvenc` | `750k`, `1.08/0.70`, no `bf` | `1` (`str=8`) | `634,970` | `846.6` | `53.626` | `0.784230` | `30.555` |
| `h264_750_noaq_tight` | `h264_nvenc` | `750k`, `1.08/0.70`, no `bf` | **`0`** | **`631,637` (`-0.5%`)** | **`842.2`** | **`55.216` (`+1.590`)** | **`0.785019`** | **`30.611`** |
| `hevc_1200_aq1_wide` | `hevc_nvenc` | `1200k`, `1.50/2.50`, `bf 2` | `1` (`str=8`) | `994,147` | `1325.5` | `64.610` | `0.796822` | `31.213` |
| `hevc_1200_noaq_wide` | `hevc_nvenc` | `1200k`, `1.50/2.50`, `bf 2` | **`0`** | `1,068,901` (`+7.5%`) | `1425.2` | **`66.248` (`+1.638`)** | **`0.797218`** | **`31.279`** |
| `h264_1200_aq1_wide` | `h264_nvenc` | `1200k`, `1.50/2.50`, `bf 2` | `1` (`str=8`) | `979,442` | `1305.9` | `59.666` | `0.792213` | `31.057` |
| `h264_1200_noaq_wide` | `h264_nvenc` | `1200k`, `1.50/2.50`, `bf 2` | **`0`** | `1,021,323` (`+4.3%`) | `1361.8` | **`63.063` (`+3.398`)** | **`0.794283`** | **`31.206`** |

**Interpretation:**
- On **`hevc_nvenc` at `750k` tight VBV**, `spatial-aq 1` (without `temporal-aq`) beat `NO-AQ` on **every** measured metric: `-14.9 KB` (`-2.4%`) smaller, `+0.360` VMAF, `+0.0014` SSIM, `+0.025 dB` PSNR.
- On **`h264_nvenc` at `750k` tight VBV**, `NO-AQ` beat `spatial-aq 1` on **every** measured metric: `-3.3 KB` smaller, `+1.590` VMAF, `+0.0008` SSIM, `+0.056 dB` PSNR.
- On **both codecs at `1200k` wide VBV (`1.50×/2.50×`) + `-bf 2`**, `NO-AQ` won strongly on quality (`hevc`: `+1.638` VMAF, `h264`: `+3.398` VMAF).

*(Caveat: Because the original 5 real-movie FFV1 masters are not on disk, re-verification on real movies is recommended before declaring final production BD-Rate gains.)*

---

## 2. `HOST-250k-UL` Run 3 Investigation (`632ms`, `1` event)

Side-by-side comparison across all 6 preserved logs:

| Run | `buf_4500` | `fwd_sent` | `fwd_dropped` | `segs` | `seg=0` bytes | `seg=0` elapsed | `rebuffers` / `ms` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `o7b_final_gate_run_1` (baseline) | `15,141ms` | `853` | `78 (9.1%)` | `7` | `344,069` | `14,519ms` | `0 / 0ms` |
| `o7b_final_gate_run_2` (baseline) | `16,839ms` | `903` | `78 (8.6%)` | `7` | `344,185` | `16,154ms` | **`1 / 350ms`** |
| `o7b_final_gate_run_3` (baseline) | `17,119ms` | `880` | `80 (9.1%)` | `7` | `345,747` | `15,960ms` | `0 / 0ms` |
| `o6a_final_e2e_run_1` (NO-AQ) | `15,754ms` | `885` | `82 (9.3%)` | `7` | **`357,673`** | `15,227ms` | `0 / 0ms` |
| `o6a_final_e2e_run_2` (NO-AQ) | `15,038ms` | `887` | `78 (8.8%)` | `8` | **`358,075`** | `14,449ms` | `0 / 0ms` |
| `o6a_final_e2e_run_3` (NO-AQ) | `16,088ms` | `862` | `80 (9.3%)` | `7` | **`356,678`** | `15,375ms` | **`1 / 632ms`** |

**Conclusion:**
- **`HOST-250k-UL` already exhibits baseline variance** (`o7b_final_gate_run_2`: `1 / 350ms`, just below the `400ms` limit).
- **However, `NO-AQ` deterministically increased `hevc_nvenc` `seg=0` size at `750k` by `+12.5 KB` (`+3.6%`) across all 3 O6-A runs** (`356.7–358.1 KB` vs. `344.1–345.7 KB`), matching our paired benchmark (`+2.4%` bytes, `-0.360` VMAF). That extra byte pressure slightly narrows the already-tight `250k` margin.

---

## 3. Regression Check

- **O7-B variable-GOP SmartRemux:** Passed **3/3** in `o6a_final_e2e_run_{1..3}.log` (`aligned=(3, 8.5)`, `settled_start=8.500s`, `rem_ahead_ms=5500`, `fallback_observed=true`, `eof_seen=true`, `decode_errs=0`).
- **`ADSL-700k`:** Passed **3/3** (`0ms`, `0` events across all 3 O6-A v2 runs).
- **`MIXED-A` & `DUAL-TIER-A`:** Passed **3/3** (`0ms`, `0` events across all 3 O6-A v2 runs).

---

## 4. Final Recommendation

**Restore `-spatial-aq 1` (and `-aq-strength 8` on `HqMultipass`) selectively ONLY for `HevcNvenc` at `target_k <= 900` (tight VBV, no `-bf 2`)**, while keeping:
- **`NO-AQ`** on **`H264Nvenc`** at **all** bitrates (`+1.59` VMAF at `750k`, `+3.40` VMAF at `1200k`).
- **`NO-AQ` + widened VBV (`1.50×/2.50×`) + probe-gated `-bf 2`** on **`HevcNvenc` strictly above `900k`** (`+1.64` VMAF at `1200k`).
- **`-no-scenecut 1`** everywhere (O6-B deferred).
- **`QSV`**, **`AMF`**, and **`Libx264`** untouched.

After applying this surgical change, re-run **3 consecutive complete, unfiltered `stream_e2e` batches (`30/30` required)** before committing O6-A.

*Note: Do not claim O6-A passed until `30/30` is achieved.*
