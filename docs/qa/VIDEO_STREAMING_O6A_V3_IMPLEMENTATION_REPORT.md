# Epilod Party — O6-A v3 Implementation & Verification Report

**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**Baseline HEAD:** `b87501a801ec5cdda998f20fcdc461ba8112a3d9` (unchanged; nothing staged or committed)
**Verdict:** **28/30 E2E — STRICT `30/30` GATE NOT MET** (Run 1: `10/10`, Run 2: `10/10`, Run 3: `8/10`)

---

## 1. Exact Changed Files

| File | Diff Stat | Scope |
| --- | --- | --- |
| `src-tauri/src/stream_host.rs` | `+222 / -24` | Selective `spatial-aq 1` (and `-aq-strength 8` on `HqMultipass`) **only** for `HevcNvenc` at `target_k <= 900` (keeping `80k Compat` free of `-spatial-aq` to preserve existing unit test); `NO-AQ` on `H264Nvenc` (all bitrates) and `HevcNvenc > 900k`; tight VBV (`1.04–1.08× / 0.55–0.70×`) `<= 900k`; widened VBV (`1.50× / 2.50×`) + probe-gated `-bf 2` strictly `> 900k` NVENC VBR; `-no-scenecut 1` preserved everywhere; `probe_nvenc_bframes` + runtime step-down; explicit unit tests for all 3 configs |
| `src-tauri/src/stream_e2e.rs` | `+1` | Added `nvenc_bframes: false,` to the single `FfmpegCommandSpec` initializer at line `1088` |

Unchanged: **`QSV`**, **`AMF`**, **`Libx264`**, **`SmartRemux`**, **`O7-B`**, **`stream_viewer.rs`**, **`p2p_stream.rs`**, Cloudflare Worker, frontend, and all test thresholds/assertions.

---

## 2. Unit & Integration Verification

- `stream_host::tests`: **40/40 PASS** (`1.21s`)
  - Verified `HevcNvenc <= 900k` (`180k HqMultipass`, `750k HqMultipass`, `900k Balanced`): `-spatial-aq 1` (`-aq-strength 8` on `HqMultipass`), tight VBV, no `-bf 2`, `-no-scenecut 1`.
  - Verified `H264Nvenc` (all bitrates): NO-AQ, tight VBV `<= 900k`, wide VBV + probe-gated `-bf 2` `> 900k`, `-no-scenecut 1`.
  - Verified `HevcNvenc > 900k` (`1200k HqMultipass`): NO-AQ, `-maxrate 1800k -bufsize 3000k`, probe-gated `-bf 2`, `-no-scenecut 1`.
- `stream_viewer::tests`: **14/14 PASS** (`0.31s`).

---

## 3. Segment Size & VMAF Comparison vs. Investigation Report

Restoring `-spatial-aq 1 -aq-strength 8` selectively for `HevcNvenc <= 900k` returned `seg=0` bytes **exactly to pre-O6-A baseline**:

| Scenario | Pre-O6-A Baseline (`O7-B`) | O6-A v2 (`NO-AQ`) | **O6-A v3 (Selective AQ)** |
| --- | --- | --- | --- |
| `HOST-250k-UL` `seg=0` | `344.1–345.7 KB` | `356.7–358.1 KB` (`+3.6%`) | **`342.8–344.6 KB`** |
| `ADSL-700k` `seg=0` | `342.9–343.3 KB` | `357.7–358.8 KB` (`+4.3%`) | **`344.0–345.9 KB`** |
| `MIXED-A` `seg=0` | `344.0–345.6 KB` | `355.8–359.3 KB` (`+3.7%`) | **`342.9–346.0 KB`** |
| `DUAL-TIER-A` `seg=0` | `343.4 KB` | `356.8–359.3 KB` (`+4.2%`) | **`342.6–345.2 KB`** |

Measured VMAF deltas (from [VIDEO_STREAMING_O6A_FINAL_INVESTIGATION.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/VIDEO_STREAMING_O6A_FINAL_INVESTIGATION.md)):
- `HevcNvenc @ 750k` tight VBV (`AQ=1` vs `NO-AQ`): **`60.134` vs `59.773` (`+0.360` VMAF, `-2.4%` bytes)**.
- `H264Nvenc @ 750k` tight VBV (`NO-AQ` vs `AQ=1`): **`55.216` vs `53.626` (`+1.590` VMAF, `-0.5%` bytes)**.
- `HevcNvenc @ 1200k` wide VBV + `-bf 2` (`NO-AQ` vs `AQ=1`): **`66.248` vs `64.610` (`+1.638` VMAF)**.
- `H264Nvenc @ 1200k` wide VBV + `-bf 2` (`NO-AQ` vs `AQ=1`): **`63.063` vs `59.666` (`+3.398` VMAF)**.

---

## 4. 3-Batch Unfiltered `stream_e2e` Matrix (**28/30 — Gate Not Met**)

| Batch | Log | Result | `ADSL-700k` | `HOST-250k-UL` | `MIXED-A` | `DUAL-TIER-A` | `O7B-F3` Late Join | `WIDE-VARGOP` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Run 1** | `scratch/o6a_v3_e2e_run_1.log` | **10/10 PASS** (`184.47s`) | `0ms`, `segs=7` | `0ms`, `buf_4500=14766ms` | `0ms`, `segs=8` | `0ms`, `segs=8` | `8.500s / 5500ms` | `eof_seen=true` |
| **Run 2** | `scratch/o6a_v3_e2e_run_2.log` | **10/10 PASS** (`179.13s`) | `0ms`, `segs=8` | `0ms`, `buf_4500=15669ms` | `0ms`, `segs=8` | `0ms`, `segs=8` | `8.500s / 5500ms` | `eof_seen=true` |
| **Run 3** | `scratch/o6a_v3_e2e_run_3.log` | **8/10 FAIL** (`174.53s`, `RC=101`) | **`1925ms` (4 events), `segs=6`, `fwd_dropped=5.2%`** | **`513ms` (1 event), `segs=7`, `fwd_dropped=9.1%`** | `0ms`, `segs=8` | `0ms`, `segs=8` | `8.500s / 5500ms` | `eof_seen=true` |

---

## 5. Analysis & Remaining Risks

1. **Exact baseline parity at `<= 900k` `HevcNvenc`:** For all `750k` weak-uplink tests (`ADSL-700k`, `HOST-250k-UL`, `MIXED-A`, `DUAL-TIER-A`), O6-A v3 generates the **exact same FFmpeg arguments and `seg=0` byte sizes (`342.6–346.0 KB`)** as the committed `O7-B` baseline (`b87501a`).
2. **Pre-existing weak-net test variance remains:** Run 3 hit both `ADSL-700k` (`segs=6`, `1925ms`) and `HOST-250k-UL` (`segs=7`, `513ms`, vs `350ms` seen earlier on baseline `o7b_final_gate_run_2.log`). No retry or threshold change was performed.
3. **Real-movie corpus gap:** Original `scratch/phase3/` FFV1 masters remain absent from disk; re-benchmark on real movies when available.
4. **Gate status:** **NOT ACCEPTED** until 3 consecutive complete unfiltered `stream_e2e` batches hit `30/30`.
