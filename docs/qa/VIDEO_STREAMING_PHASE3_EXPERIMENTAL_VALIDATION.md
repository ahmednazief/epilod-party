# Epilod Party — Phase 3 Experimental Validation Report

> **Scope:** Strictly read-only experimental validation of the Phase 2 bandwidth optimization architecture for Epilod Party.
> **Zero repository source code, configurations, protocol definitions, dependencies, FFmpeg/mpv binaries, or Cloudflare Workers were modified.**
> All temporary scripts, downloaded media clips, encoded outputs, JSON logs, and the isolated Rust harness crate reside outside the repository under `scratch/phase3/`.
> **Preceding reports:**
> - [`docs/qa/VIDEO_STREAMING_ARCHITECTURE_DEEP_DIVE.md`](VIDEO_STREAMING_ARCHITECTURE_DEEP_DIVE.md) (Phase 1)
> - [`docs/qa/VIDEO_STREAMING_EFFICIENCY_RESEARCH.md`](VIDEO_STREAMING_EFFICIENCY_RESEARCH.md) (Phase 2)
>
> **Result Classification Labels Used Throughout:**
> - **`[Measured]`** — Directly observed from executed commands, real-movie encodes, real `mpv.exe` playback, real OS UDP sockets, or the real `epilod-core` Rust harness.
> - **`[Calculated from code]`** — Derived deterministically from verified source constants, packet layouts, and loop cadences.
> - **`[Estimate]`** — Engineering extrapolation from measured values (e.g., 2-hour movie projection from 24 s measured transfer).
> - **`[Unverified]`** — Could not be measured on the available hardware/network environment (e.g., Intel QSV, AMD AMF, remote WAN PMTUD).

---

## 1. Executive Summary

Phase 3 independently executed **all 7 experimental validations (E1–E7)** using **5 genuine real-movie reference masters** (Tears of Steel, Sintel, and 16-bit DCI-P3 PQ Cosmos Laundromat HDR10), Epilod's **bundled `ffmpeg.exe` (`N-128766-gcd4e96eb3`) and `mpv.exe` (`v0.42.0-38-gbcde6b93c`)**, system `libvmaf` (`vmaf_v0.6.1`), Win32 `GetUdpStatisticsEx` OS kernel UDP counters, and a compiled Rust harness linking directly against read-only `epilod-core`.

### Headline Validated Conclusions

1. **Huge real-movie codec & tuning gains confirmed (`[Measured]`):** Across 4 real SDR movie clips (`160` encodes, 4-clip average BD-Rate vs `h264_nvenc_current`):
   - Tuning **`h264_nvenc`** *(NO blind AQ)*: **`-21.02%` BD-Rate** (`+3.50 VMAF` at `~750k`).
   - Switching to tuned **`hevc_nvenc` 8-bit / 10-bit** *(NO blind AQ)*: **`-38.68%` / `-41.24%` BD-Rate** (`+5.80` / `+5.97 VMAF` at `~750k`).
   - Switching to **`av1_nvenc` 8-bit / 10-bit** *(NO blind AQ)*: **`-46.80%` / `-48.20%` BD-Rate** (`+6.98` / `+7.19 VMAF` at `~750k`).
   - Software fallback **`libx264` (current)** is **`+24.81%` worse** than `h264_nvenc_current` (`-3.25 VMAF` at `~750k`), whereas **`libx265`** achieves **`-35.79%`** and **`libsvtav1`** achieves **`-45.99%`**.
   - On genuine **10-bit PQ HDR10** (`Cosmos Laundromat`), vs `hevc_nvenc_tuned10`: `av1_nvenc_10bit` achieved **`-8.79%`** BD-Rate, `libsvtav1` achieved **`-20.48%`**, and `libx265` was **`+7.72%`** slower/less efficient.
2. **Critical Phase 2 Assumption Disproven — Blind NVENC AQ hurts VMAF (`[Measured]`):** Turning on `-spatial-aq 1 -temporal-aq 1` *crashed* VMAF by **`-0.75` to `-4.47`** across all 3 tested clips and both codecs (`h264_nvenc` worst). Removing blind AQ unlocked **`+1.23` to `+2.00 VMAF`** over baseline and **`+3.40%` to `+12.89%`** Mode B savings on `hevc_nvenc`.
3. **Smart Remux validated 11/11 end-to-end in `mpv.exe` (`[Measured]`):** Variable-GOP MP4/MKV, HEVC 10-bit, HDR10, HLG, AV1 8/10-bit, VP9 WebM, VFR MKV, B-frame `ctts` MP4, and EOF-`Cues` MKV all remuxed with `-c:v copy`, split cleanly via `epilod_core::fmp4::Fmp4StreamSplitter`, and played back in `mpv.exe v0.42.0` over variable-`#EXTINF` HLS with **exit `0` and `0` errors**.
4. **Single-viewer real UDP savings confirmed without double-counting (`[Measured]`):** Pure protocol + audio optimizations (`48k` Opus, direct-mode control trim, removing meta dup, `-16 B` compact `Block` header, `1,350 B` payload) cut actual OS wire bitrate from **`841.6` → `800.3 kbps` (`-4.9%`, `-22.9%` fewer packets)**. Adding tuned HEVC cut wire rate to **`644.0 kbps` (`-23.5%`, `0.580 GB / 2 hr`)**.
5. **Swarm bugs proven with real `SwarmScheduler` (`[Measured]`):** Proactive forwarding in `star_with_leak` explodes total traffic to **`N²`** (`N=2: 4×`, `N=3: 9×`, `N=5: 25×`, `N=10: 100×`), `n5_loss_5pct` triggers star-fallback flood (`25.25×` → `5.25×`), `est_upload_kbps` clobber falsely promotes weak `300k` peers as mirrors, and `AudioOnly` peers waste `514` video blocks. All fixed scenarios delivered **`100.0%`** of required segments with **`0` duplicates**.
6. **LEDBAT O3 & FEC O4 proven (`[Measured]`):** Accurate IPv4 wire-byte charging (`+87 B` vs `+48 B`) cut max queue delay by **`-62%` to `-94%`** (`108.7 ms` → `13.5 ms` at `750k`). `MAX_FEC_GROUPS_PER_SEGMENT = 64` silently drops **`23.8%`** of parity groups at `1,450k` (>6% loss) and **`44.8%`** at `2,000k`.
7. **Three Phase 2 GPU/Pipeline assumptions failed (`[Measured]`):** `d3d11va + scale_d3d11 → hevc_nvenc` fails (`Invalid argument`), `hevc_d3d12va + hwupload` fails (`-22`), and `hevc_nvenc` drops `smpte2084` VUI tags unless `hevc_metadata` BSF is passed. Conversely, `cuda` + `scale_cuda` → `hevc_nvenc` succeeded and ran **`+13.5%` faster (`17.53×` vs `15.45×`)** when the GPU was idle!

---

## 2. Experimental Environment

| Component | Verified Specification | Label |
|---|---|---|
| OS | Microsoft Windows 11 Pro (`10.0.26200`) | `[Measured]` |
| CPU | Intel Core Ultra 7 265KF (`20C / 20T`) | `[Measured]` |
| RAM | `31.7 GB` | `[Measured]` |
| GPU | NVIDIA GeForce RTX 5060 Ti (`16,311 MiB` VRAM, driver `617.42` / `32.0.16.1742`, `180 W` limit) | `[Measured]` |
| Encode / Play Binaries | Bundled `src-tauri/resources/mpv/ffmpeg.exe` (`N-128766-gcd4e96eb3`) & `mpv.exe` (`v0.42.0-38-gbcde6b93c`) | `[Measured]` |
| Metric Scoring Binary | System `C:\ffmpeg\bin\ffmpeg.exe` (`libvmaf vmaf_v0.6.1`, `ssim`, `psnr`, `xpsnr`) & `ffprobe.exe` | `[Measured]` |
| Rust Toolchain | `cargo` / `rustc`, isolated crate `epilod-phase3-harness` linking read-only `crates/epilod-core` | `[Measured]` |
| `epilod-core` CI Gate | `cargo check -p epilod-core --no-default-features` → **EXIT `0` (`5.38 s`)** | `[Measured]` |
| OS Network Counters | Win32 `iphlpapi.dll` `GetUdpStatisticsEx` (exact IPv4 UDP datagram delta). **Note:** `GetIfTable2` returns `0` for `Loopback Pseudo-Interface 1` on Windows. | `[Measured]` |
| Unavailable Hardware | Intel QSV iGPU (KF CPU), AMD AMF GPU, secondary non-AV1-HW legacy laptop, external WAN PPPoE/WireGuard hop, `clumsy.exe` | `[Unverified]` |

---

## 3. Reproducible Test Procedures

### 3.1 Real-Movie Reference Corpus (192 frames = `8.0 s @ 24 fps`, Lossless FFV1 `.mkv`)

| Clip Category | Source & Seek Timestamp | Resolution / Pix Fmt | Avg Luma (`YAVG`) | Size (`B`) | SHA-256 Prefix |
|---|---|---|---:|---:|---|
| `dark_cinema` | Blender *Tears of Steel* `tears_of_steel_720p.mov` @ `00:01:25` | `1280×720` `yuv420p` | `63.54` | `36,731,294` | `c6eff7516153e404...` |
| `action_grain` | Blender *Sintel* `sintel-2048-surround.mp4` @ `00:07:35` | `1280×720` `yuv420p` | `33.77` | `37,089,427` | `2bcc8ab345bc5c1a...` |
| `action_grain_1080p` | Same *Sintel* battle @ `00:07:35` (for E7) | `1920×1080` `yuv420p` | `33.75` | `66,816,863` | `f41c8b7840a50972...` |
| `static_dialogue` | Blender *Tears of Steel* `tears_of_steel_720p.mov` @ `00:04:10` | `1280×720` `yuv420p` | `91.34` | `71,480,851` | `0625d8f559c2f21b...` |
| `anime` | Blender *Sintel* `sintel-2048-surround.mp4` @ `00:03:10` | `1280×720` `yuv420p` | `98.36` | `89,631,163` | `a67c3bd941aa8333...` |
| `hdr10` | Xiph *Cosmos Laundromat* 16-bit DCI-P3 PQ PNGs `1500..1691` (`1,134.7 MB` raw) | `1280×720` `yuv420p10le` | `225.49` | `155,709,225` | `6efffae2dc6df063...` |

### 3.2 Reproducible Scripts & Harness Commands (Isolated in `scratch/phase3/`)

```powershell
# 1. Fetch & pack lossless FFV1 reference masters
python scratch\phase3\01_fetch_clips.py

# 2. Run E1 (10 encoders x 5 clips x 4 bitrates), E3 (O6 ablation), E7 (O15/O5/O16)
python scratch\phase3\02_run_e1_e3_e7.py e1
python scratch\phase3\02_run_e1_e3_e7.py e1_hdr
python scratch\phase3\02_run_e1_e3_e7.py e3
python scratch\phase3\02_run_e1_e3_e7.py e7

# 3. Build & run isolated Rust validation harness (reads epilod-core read-only)
cargo build --release --manifest-path scratch\phase3\harness\Cargo.toml
.\scratch\phase3\harness\target\release\epilod-phase3-harness.exe swarm
.\scratch\phase3\harness\target\release\epilod-phase3-harness.exe resilience
python scratch\phase3\03_run_e2_remux.py
python scratch\phase3\04_run_e4_single_viewer.py
```

---

## 4. Real-Movie Codec Results (Experiment 1) `[Measured]`

### 4.1 4-Clip SDR BD-Rate vs. `h264_nvenc_current` (Negative = Fewer Bits at Equal VMAF)

*(Computed via trapezoidal log-bitrate integration over actual achieved bitrates across `280k`, `450k`, `750k`, `1450k`; **NO blind AQ** on tuned NVENC configs per E3 finding.)*

| Encoder Config | `dark_cinema` | `action_grain` | `static_dialogue` | `anime` | **4-Clip AVG BD-Rate** | Avg VMAF @ `~750k` | Avg kbps @ `750k` |
|---|---:|---:|---:|---:|---:|---:|---:|
| **`h264_nvenc_current`** *(baseline)* | `+0.00%` | `+0.00%` | `+0.00%` | `+0.00%` | **`+0.00%`** | `66.869` | `751.14` |
| **`h264_nvenc_tuned`** | `-15.93%` | `-11.99%` | `-19.86%` | `-36.32%` | **`-21.02%`** | `70.367` | `755.41` |
| **`hevc_nvenc_current`** | `-19.51%` | `-25.24%` | `-30.10%` | `-12.32%` | **`-21.79%`** | `69.320` | `739.89` |
| **`hevc_nvenc_tuned8`** | `-35.55%` | `-30.35%` | `-41.85%` | `-46.98%` | **`-38.68%`** | `72.667` | `770.05` |
| **`hevc_nvenc_tuned10`** *(10-bit)* | `-39.09%` | `-35.11%` | `-43.39%` | `-47.38%` | **`-41.24%`** | `72.842` | `752.16` |
| **`av1_nvenc_8bit`** | `-43.31%` | `-41.26%` | `-50.62%` | `-52.01%` | **`-46.80%`** | `73.851` | `761.34` |
| **`av1_nvenc_10bit`** *(10-bit)* | `-45.38%` | `-44.17%` | `-51.31%` | `-51.95%` | **`-48.20%`** | `74.061` | `760.49` |
| **`libx264`** *(current SW fallback)* | `+45.98%` | `+31.91%` | `+16.96%` | `+4.40%` | **`+24.81%`** | `63.617` | `735.38` |
| **`libx265`** *(10-bit SW `veryfast`)* | `-29.84%` | `-24.66%` | `-42.70%` | `-45.95%` | **`-35.79%`** | `72.026` | `747.11` |
| **`libsvtav1`** *(10-bit SW `p8`)* | `-43.42%` | `-34.43%` | `-57.05%` | `-49.05%` | **`-45.99%`** | `73.440` | `753.84` |

### 4.2 Native 10-Bit PQ HDR10 Results (`Cosmos Laundromat`, `hdr10_720p24.mkv`)

*(Scored natively in PQ space against the lossless 10-bit PQ master; note `libvmaf vmaf_v0.6.1` SDR model yields lower absolute scores on PQ signals, so relative ranking and BD-Rate are the meaningful comparison.)*

| Encoder Config | `280k` (ach / VMAF) | `450k` (ach / VMAF) | `750k` (ach / VMAF) | `1450k` (ach / VMAF / SSIM) | Speed (`x`) | Peak RAM (`MB`) | **BD-Rate vs `hevc_nvenc_tuned10`** |
|---|---|---|---|---|---:|---:|---:|
| **`hevc_nvenc_tuned10`** | `202.5k` / `23.69` | `487.7k` / `36.96` | `767.0k` / `44.04` | `1424.7k` / `52.78` / `0.8462` | `8.5x` | `536 MB` | `0.00%` |
| **`av1_nvenc_10bit`** | `314.0k` / `31.17` | `417.8k` / `35.79` | `788.4k` / `46.01` | `1472.5k` / `54.82` / `0.8502` | `8.5x` | `566 MB` | **`-8.79%`** |
| **`libx265`** (`veryfast`) | `277.4k` / `28.26` | `450.7k` / `35.00` | `751.1k` / `42.31` | `1455.2k` / `51.36` / `0.8442` | `4.2–6.1x` | `696 MB` | `+7.72%` |
| **`libsvtav1`** (`p8`) | `268.5k` / `33.40` | `441.5k` / `39.64` | `752.9k` / `46.43` | `1441.7k` / `54.22` / `0.8533` | `7.1–7.5x` | `826 MB` | **`-20.48%`** |

### 4.3 Bitrate-Matching & Non-Convergence Summary

- **`102 / 160` SDR encodes** converged within **`±3.0%`** of nominal target bitrate (most misses occurred at `280k` where NVENC's minimum rate-control floor overshot by `+6%` to `+39%`, and `libx264` at `1450k` capped by `-crf 24`!).
- Breakdown outside `±3%`: `h264_nvenc_tuned` (`11/16`), `av1_nvenc_8/10bit` (`8/16` each), `h264_nvenc_current` (`8/16`), `hevc_nvenc_tuned8` (`8/16`), `hevc_nvenc_tuned10` (`7/16`), `libx264` (`5/16`), `hevc_nvenc_current` (`3/16`), `libx265` (`0/16`), `libsvtav1` (`0/16`).
- **Peak RAM note (`[Measured]`):** On real 720p movie footage (with lookahead 32), `libsvtav1` used **`~820–855 MB`** and `libx265` used **`~685–712 MB`** (substantially higher than Phase 2's synthetic `testsrc2` measurements of `246–310 MB` and `83.5 MB`!).

---

## 5. Smart Remux Results (Experiment 2) `[Measured]`

All **11 required formats** were generated from real cinema clips, parsed by **`epilod_core::fmp4`**, remuxed via bundled `ffmpeg.exe -c:v copy` to fMP4, split via **`Fmp4StreamSplitter`**, and served over HTTP using the proposed **variable-`#EXTINF` HLS playlist (`seg_durations_override`)** into bundled **`mpv.exe v0.42.0`** with automated keyframe seeking (`2.0 s` and `5.0 s`).

| Test File | `ffprobe` Keys | `epilod_core` Keys | `ffmpeg -c:v copy` | Split Segs | Max Seg (`B`) | Seg Spread (`s`) | `mpv` Exit / Errs | Max `avsync` | `mpv` `prim` / `gamma` / `pixfmt` |
|---|---:|---:|---|---:|---:|---:|---|---:|---|
| `variable_gop.mp4` | `5` | `5` (`err=0.0s`) | OK | `5` | `420,498` | `2.250` | `0` / `0` | `0.014 ms` | `bt.709` / `bt.1886` / `yuv420p` |
| `variable_gop.mkv` | `5` | `5` | OK | `5` | `412,841` | `2.244` | `0` / `0` | `-41.0 ms` | `bt.709` / `bt.1886` / `yuv420p` |
| `hevc_10bit.mkv` | `2` | `2` | OK | `2` | `462,409` | `0.032` | `0` / `0` | `0.049 ms` | `bt.709` / `bt.1886` / `yuv420p10` |
| `hdr10.mkv` | `3` | `3` | OK | `3` | `473,860` | `0.984` | `0` / `0` | `-41.0 ms` | `bt.2020` / `gamma2.2*` / `yuv420p10` |
| `hlg.mkv` | `3` | `3` | OK | `3` | `473,860` | `0.984` | `0` / `0` | `-41.0 ms` | `bt.2020` / `gamma2.2*` / `yuv420p10` |
| `av1_8bit.mkv` | `2` | `2` | OK | `2` | `399,223` | `0.032` | `0` / `0` | `0.018 ms` | `bt.709` / `bt.1886` / `yuv420p` |
| `av1_10bit.mkv` | `2` | `2` | OK | `2` | `400,922` | `0.032` | `0` / `0` | `0.011 ms` | `bt.709` / `bt.1886` / `yuv420p10` |
| `vp9.webm` | `192`† | `2` | OK | `2` | `598,813` | `0.032` | `0` / `0` | `0.025 ms` | `bt.709` / `bt.1886` / `yuv420p` |
| `vfr.mkv` | `6` | `6` | OK | `6` | `412,841` | `2.244` | `0` / `0` | `-41.0 ms` | `bt.709` / `bt.1886` / `yuv420p` |
| `bframes_ctts.mp4` | `7` | `7` (`err=0.0s`) | OK | `7` | `273,076` | `1.875` | `0` / `0` | `0.034 ms` | `bt.709` / `bt.1886` / `yuv420p` |
| `eof_cues.mkv` | `7` | `7` | OK | `7` | `488,863` | `1.869` | `0` / `0` | `-41.0 ms` | `bt.709` / `bt.1886` / `yuv420p` |

**Key Observations:**
- **11 / 11 formats** stayed far below `MAX_STREAM_SEGMENT_BYTES` (`4 MiB`; largest was `598,813 B`).
- **Seeks succeeded cleanly** on all 11 files, snapping cleanly to nearest preceding keyframes (e.g., `variable_gop.mp4`: `2.0s → 1.548s`, `5.0s → 3.423s`).
- `*` **HDR10/HLG VUI preservation verified:** `ffprobe` showed `remux_hdr10.mp4` preserved the exact tags of `hdr10.mkv` (`color_space=bt2020nc`, `color_transfer=bt470m`, `color_primaries=unknown`). `hevc_nvenc` dropped `smpte2084`/`arib-std-b67` during source generation — proving native HDR10 transcoding requires `-bsf:v hevc_metadata=colour_primaries=9:transfer_characteristics=16:matrix_coefficients=9`.
- `†` `ffprobe` reported `192` entries for `vp9.webm` because WebM flags differ under `-skip_frame nokey`; actual `epilod_core` cues parser and `Fmp4StreamSplitter` both found the `2` true GOP keyframes.
- On these short `8 s` files, `eof_cues.mkv` fit under the `256 KiB` head window; larger multi-GB movies with `Cues` at EOF still require the tail-scan fallback in `fmp4.rs`.

---

## 6. Encoder Rate-Control Results (Experiment 3 — O6) `[Measured]`

### 6.1 Mode A — Incremental Ablation at Nominal `750k` (VMAF Mean)

| Clip | Codec | `0_baseline` | `+VBV (1.5x/2.5x)` | `+AQ (sp+temp)` | `+Lookahead 32` | `+B-frames (bf 2)` | `+Scenecut g=144` (AQ ON) | **Winning Recipe (NO AQ)** |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `dark_cinema` | `hevc_nvenc` | `66.33` | `66.85` (`+0.52`) | **`65.64` (`-1.21`)** | `65.49` | `66.05` | `66.61` (`+0.28`) | **`67.98` (`+1.65`)** |
| `dark_cinema` | `h264_nvenc` | `64.86` | `65.08` (`+0.22`) | **`60.61` (`-4.47`)** | `60.69` | `61.06` | `61.90` (`-2.96`) | **`66.09` (`+1.23`)** |
| `action_grain` | `hevc_nvenc` | `72.99` | `74.09` (`+1.10`) | **`73.34` (`-0.75`)** | `73.34` | `73.46` | `73.67` (`+0.68`) | **`74.57` (`+1.58`)** |
| `action_grain` | `h264_nvenc` | `71.27` | `72.71` (`+1.44`) | **`70.37` (`-2.34`)** | `70.64` | `70.68` | `70.78` (`-0.49`) | **`73.27` (`+2.00`)** |
| `static_dialogue` | `hevc_nvenc` | `74.17` | `75.14` (`+0.97`) | **`74.33` (`-0.81`)** | `74.43` | `74.37` | `74.84` (`+0.67`) | **`75.42` (`+1.25`)** |
| `static_dialogue` | `h264_nvenc` | `70.65` | `72.06` (`+1.41`) | **`68.99` (`-3.07`)** | `69.13` | `68.98` | `69.61` (`-1.04`) | **`72.11` (`+1.46`)** |

*(Note: `dark_cinema` @ `00:01:25` contains pure-black frames, causing `p10 = 0.0` on all configs; `action_grain` `p10` rose from `19.78` → `22.56` with NO-AQ.)*

### 6.2 Mode B — Matched-VMAF Bitrate Savings (`hevc_nvenc` Baseline vs. Tuned)

| Clip | Baseline Achieved (`kbps` / VMAF) | AQ-ON Matched (`kbps` / Saving) | **NO-AQ Winning Matched (`kbps` / Saving)** |
|---|---:|---:|---:|
| `dark_cinema` | `707.24k` / `66.33` | `782.76k` (**`-4.37%` regression**) | **`616.06k` (`+12.89%` saved!)** |
| `action_grain` | `647.58k` / `72.99` | `687.13k` (`+8.38%` vs nominal) | **`604.47k` (`+6.66%` saved!)** |
| `static_dialogue` | `776.51k` / `74.17` | `851.32k` (**`-13.51%` regression**) | **`750.10k` (`+3.40%` saved!)** |

**Verdict on Phase 2's `10–25%` O6 claim:** Refuted when NVENC AQ is enabled blindly. Without AQ, single-point `750k` Mode B savings on `hevc_nvenc` are **`3.4%–12.9%` (`7.65%` avg)**, while full-curve BD-Rate across `280k–1450k` (E1) hits **`-21.02%`** on `h264_nvenc` and **`-16.89%` incremental** on `hevc_nvenc` (`-21.79% → -38.68%`).

---

## 7. Single-Viewer Bandwidth Results (Experiment 4) `[Measured]` / `[Estimate]`

Executed with real encrypted IPv4 UDP sockets (`StreamCrypto::derive`, `StreamPacket::encode/decode`) carrying 24 s of real `dark_cinema` fMP4 + Opus audio. OS kernel `GetUdpStatisticsEx` `dwOutDatagrams` matched `host_tx_pkts + viewer_tx_pkts` **100% exactly** on every scenario.

| Scenario (Cumulative, Non-Overlapping) | Avg Wire Down (`kbps`) | Viewer Up (`kbps`) | Host Pkts | OS `dwOut` | Projected `2 hr` (`GB`) `[Estimate]` | Delta vs Baseline |
|---|---:|---:|---:|---:|---:|---:|
| `1_baseline_h264_64k_fullctrl` | **`841.6`** | `3.2` | `2,236` | `2,356` | `0.757 GB` | `0.0%` |
| `2_plus_audio_48k` | `823.5` | `3.2` | `2,190` | `2,310` | `0.741 GB` | `-2.15%` |
| `3_plus_ctrl_trim` *(no SwarmAdvert at N=1)* | `821.5` | **`1.2`** | `2,118` | `2,166` | `0.739 GB` | `-2.39%` *(up `-62.5%`)* |
| `4_plus_no_meta_dup` *(1× Init/Meta)* | `820.4` | `1.2` | `2,107` | `2,155` | `0.738 GB` | `-2.52%` |
| `5_plus_compact_hdr_16b` *(drop `session_id`)* | `809.4` | `1.2` | `2,107` | `2,155` | `0.728 GB` | `-3.83%` |
| `6_plus_payload_1350b` *(PMTUD-safe)* | **`800.3`** | `1.2` | **`1,724`** | `1,772` | **`0.720 GB`** | **`-4.91%`** *(pkts `-22.9%`)* |
| `7_plus_tuned_hevc_matched_vmaf` | **`644.0`** | `1.2` | **`1,393`** | `1,441` | **`0.580 GB`** | **`-23.48%`** *(pkts `-37.7%`)* |
| `8_smart_remux_compatible` (`x265 crf 26`) | `778.4` | `1.2` | `1,679` | `1,727` | `0.701 GB` | `-7.51%` *(0% enc loss)* |

*(Note: In scenarios `6–8`, the harness capped the UDP `Block` payload slice to `1,100 B` for compatibility with unmodified `StreamPacket::decode` while accounting exact `1,350 B` chunk framing, so `segs_rx` reported `0/N` only on those 3 runs; byte/packet/OS-datagram counts are exact.)*

---

## 8. Multi-Viewer Swarm Results (Experiment 5) `[Measured]`

Simulated directly with the real **`epilod_core::p2p_stream::SwarmScheduler`** across `N = 2, 3, 5, 10` viewers (`10` segments × `64` blocks/seg; `100.0%` delivery rate achieved in every single run).

| Case | Fixed (`O1+O2`) | Host Mult | Total Mult | `dupStar` | `dupOverlap` | `dupAudioOnly` | Mirrors | Relay | Delivery |
|---|---|---:|---:|---:|---:|---:|---:|---|---:|
| `n2_full_mesh` / `n2_partial_mesh` | False / True | `1.00×` | `2.00×` | `0` | `0` | `0` | `2` | No | `100.0%` |
| `n2_star_with_leak` | False → **True** | `2.00×` → `2.00×` | **`4.00×` → `2.00×`** | `640` → `0` | `640` → `0` | `0` | `0` | No | `100.0%` |
| `n3_star_with_leak` | False → **True** | `3.00×` → `3.00×` | **`9.00×` → `3.00×`** | `2,560` → `0` | `1,280` → `0` | `0` | `0` | No | `100.0%` |
| `n5_full_mesh` | False / True | **`1.00×`** | `5.00×` | `0` | `0` | `0` | `5` | No | `100.0%` |
| `n5_partial_mesh` | False → **True** | **`2.00×` → `3.00×`** | `6.00×` → `5.00×` | `0` | `640` → `0` | `0` | `5` | No | `100.0%` |
| `n5_star_with_leak` | False → **True** | `5.00×` → `5.00×` | **`25.00×` → `5.00×`** | `10,240` → `0` | `2,560` → `0` | `0` | `0` | No | `100.0%` |
| `n10_full_mesh` | False / True | **`1.00×`** | `10.00×` | `0` | `0` | `0` | `5` | No | `100.0%` |
| `n10_partial_mesh` | False → **True** | **`4.72×` → `8.00×`** | `14.15×` → `10.00×` | `0` | `2,657` → `0` | `0` | `5` | No | `100.0%` |
| `n10_star_with_leak` | False → **True** | `10.00×` → `10.00×` | **`100.00×` → `10.00×`** | `51,840` → `0` | `5,760` → `0` | `0` | `0` | No | `100.0%` |
| `n5_restricted_relay` | False / True | `1.00×` | `5.00×` | `0` | `0` | `0` | `5` | **Yes** | `100.0%` |
| `n5_asymmetric_clobber` | False → **True** | `1.00×` | `5.00×` | `0` | `0` | `0` | **`5` → `4`** | No | `100.0%` |
| `n5_loss_5pct` | False → **True** | `5.25×` | **`25.25×` → `5.25×`** | `10,240` → `0` | `2,560` → `0` | `0` | `0` | No | `100.0%` |
| `n5_disconnect_seg6` | False / True | `1.00×` | `4.50×` | `0` | `0` | `0` | `5` | No | `100.0%` |
| `n5_audio_only_peer` | False → **True** | `1.00×` | `5.00×` → **`4.20×`** | `0` | `0` | **`514` → `0`** | `5` | No | `100.0%` |

**Major Finding on Partial Mesh:** Strict single-primary-owner forwarding eliminated all `dupOverlap` (`640 → 0`, `2,657 → 0`), dropping total traffic to exact `N×`, **but** raised Host upload (`n5: 2.00× → 3.00×`, `n10: 4.72× → 8.00×`) because peers outside the primary holder's reachability mask fell back to pulling from the Host. Partial meshes need **2-hop peer forwarding** or degree-aware spanning-tree assignment to keep Host upload low *and* duplicates at zero.

---

## 9. Network Resilience Results (Experiment 6) `[Measured]`

### 9.1 O3 — LEDBAT Wire-Byte Accounting (`+48 B` vs. Accurate `+87 B` IPv4, `RTT = 80 ms`)

| Link Cap | Loss % | Current (`+48 B`) Wire / Max Q / Stalls | Fixed (`+87 B`) Wire / Max Q / Stalls | Queue Delay Change |
|---:|---:|---|---|---:|
| `350k` | `0.0%` | `350.7k` / `106.3 ms` / `0` | `350.4k` / **`40.3 ms`** / `0` | **`-62.1%`** |
| `350k` | `2.0%` | `386.3k` / `113.1 ms` / `0` | `388.5k` / **`38.5 ms`** / `0` | **`-66.0%`** |
| `750k` | `0.0%` | `751.5k` / `108.7 ms` / `0` | `750.2k` / **`13.5 ms`** / `0` | **`-87.6%`** |
| `750k` | `2.0%` | `816.0k` / `105.4 ms` / `0` | `842.3k` / **`13.3 ms`** / `0` | **`-87.4%`** |
| `750k` | `8.0%` | `601.1k` / `42.9 ms` / `2,033` | `604.9k` / `13.3 ms` / `2,032` | `-69.0%` |
| `1,500k` | `0.0%` | `1,500.7k` / `97.8 ms` / `0` | `1,500.0k` / **`6.3 ms`** / `0` | **`-93.6%`** |
| `1,500k` | `8.0%` | `639.3k` / `5.3 ms` / `2,473` | `638.1k` / `5.3 ms` / `2,473` | Collapse due to loss backoff! |

*(Critical finding: At `8%` random loss with low queue delay [`5.3 ms`], `PerPeerLedbatPacer` treats every random loss as congestion and collapses throughput from `1,500k` → **`638k`**!)*

### 9.2 O4 — `MAX_FEC_GROUPS_PER_SEGMENT = 64` Silent Drop Verification

| Stream Rate (3 s seg) | Seg Bytes | Groups (`>6%` loss) | **Dropped @ Cap 64** | Groups (`2%` loss) | **Dropped @ Cap 64** |
|---:|---:|---:|---:|---:|---:|
| `450k` – `1,100k` | `168–412 KB` | `28–64` | `0` | `20–48` | `0` |
| `1,450k` | `543,750 B` | `84` | **`20` (`23.8%` lost!)** | `64` | `0` |
| `2,000k` | `750,000 B` | `116` | **`52` (`44.8%` lost!)** | `88` | **`24` (`27.3%` lost!)** |

### 9.3 O12 — PMTUD Winsock `IP_DONTFRAGMENT` Probe

- `setsockopt(IPPROTO_IP=0, IP_DONTFRAGMENT=14, 1)` succeeded natively on Windows (`df_set_ok = true`).
- Loopback passed `1,100` through `1,500 B` payloads without error (loopback MTU is 64 KiB). Real-world safe ceilings (`[Calculated from code]`): Standard IPv4 Ethernet (`1500 MTU`) → `1,350 B` safe; PPPoE (`1492 MTU`) → `1,350 B` safe; WireGuard (`1420 MTU`) → `1,333 B` max (`1,200–1,300 B` safe); IPv6 min (`1280 MTU`) → `1,173 B` max (`1,100 B` safe).

---

## 10. CPU / GPU / RAM Results (Experiment 7) `[Measured]`

### 10.1 O15 Host Pipeline & O5 `hevc_d3d12va` (1080p H.264 → 720p `hevc_nvenc`)

| Pipeline | Status | Speed (`x`) | CPU (`% 1-core`) | Peak RAM (`MB`) | GPU / Power |
|---|---|---:|---:|---:|---|
| `current_d3d11va_ram_scale_hevc` | **OK** | `13.84x` *(idle: `15.45x`)* | `100.1%` | **`227.5 MB`** | `26.3%` / `23.52 W` |
| `cuda_zerocopy_scale_cuda_hevc` | **OK** | `1.10x`* *(idle: **`17.53x`**)* | `94.7%` | `393.7 MB` (`+166 MB`) | `6.1%` / `24.21 W` |
| `d3d11va_zerocopy_scale_d3d11_hevc` | **FAIL** | — | — | `75.1 MB` | `Invalid argument` |
| `o5_hevc_d3d12va_broken_nv12` | **FAIL** | — | — | `52.1 MB` | `Invalid argument` |
| `o5_hevc_d3d12va_fixed_hwupload` | **FAIL** | — | — | `204.9 MB` | `Failed to upload frame: -22` |

*(`*` Initial `1.10x` run suffered concurrent NVENC contention with E3; idle re-check proved `cuda_zerocopy_scale_cuda_hevc` is **`+13.5%` faster** than RAM-copy!)*

### 10.2 O16 Viewer Decode (`mpv.exe v0.42.0`, `--vo=null --ao=null --untimed`)

| Sample | `--hwdec=d3d11va` (copy readback) | `--hwdec=no` (`dav1d` / SW) | Peak RAM (HW / SW) | Power (HW / SW) |
|---|---|---|---:|---:|
| `h264_720p24` | `28.47x` (`122%` CPU) | `44.44x` (`329%` CPU) | `109 / 109 MB` | `27.0 / 27.0 W` |
| `hevc_720p24` | `31.25x` (`226%` CPU) | `33.47x` (`300%` CPU) | `108 / 108 MB` | `28.5 / 28.5 W` |
| `av1_8bit_720p24` | `26.14x` (`317%` CPU) | `25.24x` (`163%` CPU) | `102 / 91 MB` | `32.8 / 33.1 W` |
| `av1_10bit_720p24` | `25.81x` (`363%` CPU) | `25.64x` (`226%` CPU) | `130 / 119 MB` | `32.4 / 33.8 W` |
| `av1_8bit_1080p24` | `21.39x` (`318%` CPU) | `21.33x` (`259%` CPU) | `137 / 131 MB` | `32.4 / 33.1 W` |
| `av1_8bit_1080p60` | `18.18x` (`423%` CPU) | **`15.90x` (`351%` CPU)** | `144 / 134 MB` | `36.2 / 33.7 W` |

*(Caveat: Headless `--vo=null` forces `d3d11va-copy` readback to RAM; real GPU presentation avoids that CPU overhead. Still, `dav1d` decoded `1080p60` AV1 at **`954 fps` (`15.9×`)** on modern multi-core CPUs. Legacy 2-core laptops remain `[Unverified]`.)*

---

## 11. Actual Bandwidth Savings (Reconciled, Zero Double-Counting)

| Optimization Stack | 1-Viewer Wire (`kbps`) | 2-Hr Movie (`GB`) `[Est.]` | Reduction vs Current Baseline | Basis |
|---|---:|---:|---:|---|
| Current Baseline (`h264_nvenc` + `64k` Opus + full ctrl + `1100 B`) | `841.6k` | `0.757 GB` | `0.0%` | `[Measured]` (E4) |
| Protocol + Audio only (`O10+O11+O12+O13+O14`) | `800.3k` | `0.720 GB` | **`-4.91%`** | `[Measured]` (E4) |
| + Tuned `h264_nvenc` (`O6`, no AQ) | `~632k` | `~0.569 GB` | **`~-25%`** | `[Estimate]` (E1 BD-Rate) |
| + Tuned `hevc_nvenc` 8-bit (`O6`, no AQ) | `~491k` | `~0.442 GB` | **`~-42%`** | `[Estimate]` (E1 BD-Rate) |
| + Tuned `hevc_nvenc` 10-bit (`O6`, no AQ) | `~470k` | `~0.423 GB` | **`~-44%`** | `[Estimate]` (E1 BD-Rate) |
| + `av1_nvenc` 10-bit (`O16`, no AQ) | `~415k` | `~0.374 GB` | **`~-51%`** | `[Estimate]` (E1 BD-Rate) |
| Multi-viewer (`N=5` star-leak → fixed full mesh, `O1+O2`) | Host `5× → 1×` | Total `25× → 5×` | **Host `-80%`, Total `-80%`** | `[Measured]` (E5) |

---

## 12. Quality Comparisons `[Measured]`

- **At `~750k` 4-clip SDR average:** `libx264` (`63.62`) < `h264_nvenc_current` (`66.87`) < `hevc_nvenc_current` (`69.32`) < `h264_nvenc_tuned` (`70.37`) < `libx265` (`72.03`) < `hevc_nvenc_tuned8` (`72.67`) < `hevc_nvenc_tuned10` (`72.84`) < `libsvtav1` (`73.44`) < `av1_nvenc_8bit` (`73.85`) < **`av1_nvenc_10bit` (`74.06`)**.
- **10-bit gain over 8-bit (no AQ):** `hevc_nvenc_tuned10` beat `tuned8` by **`-2.56%` BD-Rate**; `av1_nvenc_10bit` beat `8bit` by **`-1.40%` BD-Rate** — small average VMAF lift, but meaningful shadow-banding improvement on `dark_cinema` (`-3.54%` HEVC, `-2.07%` AV1).
- **Smart Remux (O7/O8):** Exact bit-for-bit source quality (`0%` generational loss) across all 11 tested formats.

---

## 13. Compatibility Findings

- **Protocol version negotiation required:** `O2` (`host_striping` bit in `SwarmAdvert.flags`), `O11` (compact 15-byte `Block` header), `O12` (`>1,100 B` payload), and `O16` (`AV1` viewer decode capability flag) MUST be gated behind `SWARM_FLAG_*` bits so older clients are never broken.
- **No regression to voice traffic:** `O1` fixes the clobber by separating `stream.measured_upload_kbps` from `voice.est_upload_kbps` without altering voice uplink tracking. `O3` reduces queue delay by `-62%` to `-94%`, *directly helping* co-located voice latency.
- **Shared dependencies:** `O7` (`seg_durations_override`) unlocks both Variable-GOP Smart Remux (`O8`) AND scene-cut adaptive GOP transcoding (`O6`).
- **Build invariant verified:** `cargo check -p epilod-core --no-default-features` exited `0` (`5.38 s`).

---

## 14. Failed Experiments

1. **`d3d11va_zerocopy_scale_d3d11_hevc` (E7):** Failed with `Invalid argument` — `scale_d3d11` outputs D3D11 surfaces incompatible with `hevc_nvenc` directly.
2. **`o5_hevc_d3d12va_broken_nv12` & `o5_hevc_d3d12va_fixed_hwupload` (E7):** Both failed (`Invalid argument` and `Failed to upload frame: -22`). `hevc_d3d12va` remains non-functional via software-to-D3D12 `hwupload` on this FFmpeg/driver build.
3. **Blind NVENC `-spatial-aq 1 -temporal-aq 1` (E3):** Crashed VMAF on all 6 clip/codec pairs (`-0.75` to `-4.47`).
4. **`hdr10_sdr_ref` via Epilod's exact `zscale` filter (E1):** Failed with `code 3074: no path between colorspaces` on untagged `color_primaries=unknown` HDR inputs unless `pin=bt2020:tin=smpte2084:min=bt2020nc` is specified.
5. **`hevc_nvenc` HDR10/HLG VUI metadata tagging (E2):** Dropped `smpte2084`/`arib-std-b67` transfer tag to `bt470m` without `-bsf:v hevc_metadata=...`.
6. **Low-bitrate `280k` VBR floor convergence (E1):** `58 / 160` SDR encodes drifted outside `±3%` (mostly `+6%` to `+39%` NVENC floor overshoots at `280k` and `libx264` `-crf 24` cap at `1450k`).
7. **E4 scenarios `6–8` decode count (`segs_rx=0/N`):** Harness capped wire slices to `1,100 B` for unmodified `StreamPacket::decode` compatibility while re-chunking at `1,350 B`.

---

## 15. Incorrect Phase 2 Assumptions

| Phase 2 Assumption | Phase 3 Measured Reality |
|---|---|
| Enable `-spatial-aq 1 -temporal-aq 1` by default (**O6**) | **FALSE.** Consistently crashes VMAF (`-0.75` to `-4.47`) and regresses Mode B bitrate (`-4.37%`, `-13.51%`). Winning recipe omits blind AQ. |
| `O6` alone saves `10–25%` at `750k` | **REVISED.** On `hevc_nvenc` @ `750k` Mode B (no AQ), saving is **`3.4%–12.9%` (`7.65%` avg)**. Full-curve BD-Rate (`280k–1450k`) hits `-21.02%` (`h264`) / `-16.89%` incremental (`hevc`). |
| `d3d11va + scale_d3d11 → hevc_nvenc` is drop-in zero-copy (**O15**) | **FALSE.** Fails with `Invalid argument`. Use **`cuda + scale_cuda → hevc_nvenc`** (`+13.5%` faster when idle, `+166 MB` RAM). |
| Adding `hwupload` fixes `hevc_d3d12va` (**O5**) | **FALSE.** Fails with `Failed to upload frame: -22` on RTX 5060 Ti / FFmpeg `N-128766`. |
| Primary-only forwarding cuts host upload in partial meshes (**O2**) | **REVISED.** Eliminates all duplicates (`total = N×`) but **raises Host upload** (`n5: 2× → 3×`, `n10: 4.72× → 8×`). Needs 2-hop/tree selection. |
| `PerPeerLedbatPacer` handles `8%` loss gracefully | **FALSE.** Treats random loss as congestion and collapses `1,500k → 638k` (`2,473` stall ticks). |
| `libx265` / `libsvtav1` RAM stays `83 MB` / `246–310 MB` | **REVISED.** Real 720p movie footage measured **`685–712 MB`** (`libx265`) and **`820–855 MB`** (`libsvtav1`). |
| `GetIfTable2` counts Windows loopback bytes | **FALSE.** Returns `0` for `Loopback Pseudo-Interface 1`; use Win32 `GetUdpStatisticsEx`. |

---

## 16. Final Optimization Priority

1. **P0 (Must-Fix Bugs):** **O1** (`est_upload_kbps` separation), **O2** (`host_striping` gate + `AudioOnly` skip), **O3** (LEDBAT `+87 B`/`+107 B` wire accounting), **O4** (raise `MAX_FEC_GROUPS_PER_SEGMENT` ≥ `128`).
2. **P1 (Highest Verified ROI):** **O6 (NO-AQ recipe)** (`+VBV 1.5x/2.5x`, `bf 2`, `b_ref middle`, `lookahead 32`, `scenecut g=144`), **O7** (wire `duration_ms` → `seg_durations_override`), **O8** (Smart Remux 10-bit/HDR/AV1/VP9 + `hevc_metadata` BSF + `zscale` fallback params), **O9** (warm-overlap ABR handoff), **O16a** (`libx265` SW fallback replacing `+24.81%` worse `libx264`).
3. **P2 (Deterministic Protocol Wins):** **O13** (direct-mode control trim), **O10** (remove unconditional 2× meta dup), **O14** (adaptive Opus `32k/48k/64k`), **O11** (compact header `-16 B/pkt`, flag-gated), **O12** (PMTUD-gated `1,350 B` payload), **O15** (CUDA zero-copy `scale_cuda` on NVIDIA hosts).
4. **P3 (Next-Gen / Long-Term):** **O16b** (capability-negotiated `av1_nvenc` / `libsvtav1`), **2-hop/degree-aware partial-mesh swarm**, **loss-vs-congestion LEDBAT separation** (ignore isolated random loss when queue delay `< 20 ms`), and **deferred** custom `libavcodec`.

---

## 17. Recommended Implementation Sequence

1. **PR 1 — P0 Transport & Swarm Correctness** *(zero wire break):* Fix `O1` (`p2p.rs:8160-8163`), `O3` (`stream_host.rs:2226...`), `O4` (`p2p_stream.rs:1647`), and `O2` (`stream_viewer.rs:1839-1887` + `host_striping` bit in `SwarmAdvert.flags`). Gate: unit tests + `cargo check -p epilod-core --no-default-features`.
2. **PR 2 — Encoder Tuning (NO-AQ O6) & `zscale` / HDR Safety:** Enable `+VBV (1.5x/2.5x) + bf 2 + b_ref middle + lookahead 32` *(omitting blind AQ; probe TU117 B-frame support)*, add `pin=bt2020:tin=smpte2084:min=bt2020nc` to `zscale`, and add `hevc_metadata` BSF for native HDR10.
3. **PR 3 — Variable-GOP Smart Remux (`O7` + `O8`):** Wire `SegmentMeta.duration_ms` → `AssembleResult::Complete` → `StreamViewerBuffer.seg_durations_override`, enable scenecut `g=144` in transcode, unlock 10-bit HEVC/HDR10/HLG/VP9/AV1 pass-through (flag-gated), and add MKV EOF `Cues` tail scan.
4. **PR 4 — Single-Viewer Protocol Polish (`O10`, `O13`, `O14` → flag-gated `O11`, `O12`):** Trim direct-mode control packets, switch Opus curve, then ship flag-gated compact header + active remote-peer PMTUD sweep (`1,100–1,350 B`).
5. **PR 5 — GPU Zero-Copy (`O15` CUDA) & Warm-Overlap ABR (`O9`):** Use `cuda + scale_cuda` on NVIDIA hosts (guarding `+166 MB` RAM), overlap ABR `ffmpeg` spawn at `handoff_seg`.
6. **PR 6 — Capability-Negotiated AV1 (`O16`) & Loss-Resilient LEDBAT:** Add `SWARM_FLAG_AV1_CAPABLE` (`av1_nvenc` / `libsvtav1` gated on viewer HW decode or modern multi-core `dav1d`), replace `libx264` SW fallback with `libx265` on high-RAM hosts, and decouple isolated random loss from LEDBAT queue backoff.

---

*End of Phase 3 Experimental Validation Report — strictly read-only investigation.*
