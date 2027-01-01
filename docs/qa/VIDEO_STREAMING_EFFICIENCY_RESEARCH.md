# Epilod Party — Phase 2 Video Streaming Efficiency Research Report

> **Scope:** Strictly read-only technical investigation validating and quantifying video streaming optimization opportunities for Epilod Party.
> **No source code, configuration, dependencies, FFmpeg binaries, or Cloudflare infrastructure were modified.**
> **Preceding report:** [`docs/qa/VIDEO_STREAMING_ARCHITECTURE_DEEP_DIVE.md`](VIDEO_STREAMING_ARCHITECTURE_DEEP_DIVE.md)
> **Measurement Labels Used Throughout:**
> - **`[Measured]`** — Observed directly via local execution of the bundled `src-tauri/resources/mpv/ffmpeg.exe` on the test host (**NVIDIA GeForce RTX 5060 Ti**, driver `32.0.16.1742`; **Intel Core Ultra 7 265KF**, 20 cores / 20 threads). Synthetic inputs are explicitly flagged.
> - **`[Calculated from code]`** — Derived deterministically from exact constants, packet layouts, and loop cadences in Rust source files.
> - **`[Estimate / Hypothesis]`** — Engineering projection pending empirical real-movie VMAF or real-network validation (Experiments E1–E7).
> - **`[Cannot currently be determined]`** — Requires hardware, network topology, or benchmark data not present in this investigation.

---

## 1. Executive Summary

Phase 2 independently verified the Phase 1 architectural findings directly against `src-tauri/src/p2p.rs`, `src-tauri/src/stream_host.rs`, `src-tauri/src/stream_viewer.rs`, `crates/epilod-core/src/fmp4.rs`, and `crates/epilod-core/src/p2p_stream.rs`, audited the bundled `ffmpeg.exe` (`N-128766-gcd4e96eb3`) and `mpv.exe` (`v0.42.0-38-gbcde6b93c`), measured actual fMP4 container overhead, and ran a zero-disk micro-benchmark across 11 encoder configurations on local Windows hardware.

**All 9 critical findings from Investigation G are CONFIRMED.** In addition, Phase 2 uncovered **2 new high-severity root causes** that were not isolated in Phase 1:

1. **`*_d3d12va` hardware encoders are dead code in `stream_host.rs`:** `hevc_d3d12va` and `h264_d3d12va` only accept `d3d12` hardware surfaces, but both `test_encoder_available` (`stream_host.rs:1133-1134`) and `build_ffmpeg_args` (`stream_host.rs:552`) pass software `nv12` frames without `-init_hw_device d3d12va` + `-filter_hw_device` + `hwupload`. Measured failure on RTX 5060 Ti: `Invalid argument` in `22–23 ms`.
2. **Variable-GOP Smart Remux support already exists half-wired in `stream_viewer.rs`:** `StreamViewerBuffer` already implements `seg_durations_override: Option<Vec<f64>>` (`stream_viewer.rs:35, 84-141, 221-243, 288-317`) and `SegmentMeta` already transmits `duration_ms: u32` (`p2p_stream.rs:538`), **yet** `start_p2p_viewer` hardcodes `seg_durations_override: None` (`stream_viewer.rs:737`) and `AssembleResult::Complete` (`stream_viewer.rs:1760, 1895, 2060`) discards `duration_ms`.

### The 3 Highest-Impact Levers

1. **Encoding Efficiency & Codec Modernization** *(largest 1-viewer and multi-viewer byte lever)*: Enabling scene-cut, adaptive GOP, B-frames, larger VBV buffers, constrained VBR / capped-CQ, and validating HEVC/AV1/10-bit via real-movie VMAF BD-Rate testing.
2. **Variable-GOP & 10-bit/HDR/AV1/VP9 Smart Remux**: Wiring the already-present `duration_ms` / `seg_durations_override` path so compatible movie files stream bit-for-bit with zero transcoding quality loss and zero GPU/CPU encode load.
3. **P0 Transport & Swarm Bug Fixes**: Fixing the 120 ms `est_upload_kbps` clobber (`p2p.rs:8160-8163`), gating proactive peer forwarding (`stream_viewer.rs:1839-1887`) to stop `O(N²)` duplicate floods in star/partial-mesh rooms, and correcting the `3.3–4.9%` LEDBAT wire-byte undercount.

### Key Verified Quantitative Summary

| Metric | Value | Basis | Source / Caveat |
|---|---|---|---|
| Bundled `ffmpeg.exe` version | `N-128766-gcd4e96eb3` (`108,471,296 B`) | `[Measured]` | `shinchiro/mpv-winbuild-cmake`; **lacks `libvmaf`** |
| Bundled `mpv.exe` version | `v0.42.0-38-gbcde6b93c` (`121,794,560 B`) | `[Measured]` | Includes `libplacebo v7.391.0` |
| fMP4 container overhead at `750k` (720p, 3s GOP) | `2,954 B / 6s` = **`0.47%`** (`~3.9 kbps`) | `[Measured]` | `~1.5 KB` per 3s segment |
| fMP4 container overhead at `280k` (360p, 3s GOP) | `3,025 B / 6s` = **`1.34%`** (`~4.0 kbps`) | `[Measured]` | Fixed per-segment cost, not percentage |
| `Block(1100B)` exact wire size (IPv4 / IPv6) | **`1,187 B`** / **`1,207 B`** | `[Calculated from code]` | `31B` inner + `28B` AEAD + `28B/48B` IP/UDP |
| LEDBAT `Block` undercount (vs `chunk.len() + 48 = 1,148 B`) | **`39 B` (`3.3%`) IPv4 / `59 B` (`4.9%`) IPv6** | `[Calculated from code]` | Oversends wire ceiling on tight ADSL |
| Single-viewer control + dup metadata overhead | **`~6.1 kbps/peer`** (`~2.7 MB/hr`) | `[Calculated from code]` | Host `SwarmAdvert` is **2 Hz** (`1.54 kbps`), not 1 Hz |
| Proactive peer forwarding worst-case flood | **`+100%` to `+200%`** viewer traffic | `[Calculated from code]` | Star fallback / overlapping holders |
| `est_upload_kbps` clobber interval | Every **`120 ms`** | `[Calculated from code]` | Corrupts all 11 `local_upload_kbps()` call sites |
| Encoder peak RAM (`testsrc2` 720p24) | `45 MB` (`libx264`) – `458 MB` (`av1_nvenc` 10-bit) | `[Measured]` | RTX 5060 Ti + Core Ultra 7 265KF |
| Codec BD-Rate savings (H.264 → HEVC/AV1) | Pending Experiment E1 | `[Cannot currently be determined]` | Synthetic `testsrc2` run cannot prove cinema savings |

---

## 2. Verified Findings (Investigation G)

Every reported issue was independently traced directly in the repository source code.

### 2.1 `est_upload_kbps` Clobber Every 120 ms — **CONFIRMED**

- **Exact references:** `src-tauri/src/p2p.rs:149-150, 176-177, 195-209, 8160-8163, 8571`; `src-tauri/src/stream_host.rs:2026, 2731, 2782, 5355, 5408, 5497, 5569`; `src-tauri/src/stream_viewer.rs:612, 895, 997, 1028, 1471, 1535, 1854`; `crates/epilod-core/src/p2p_stream.rs:2720-2725, 2755-2775`.
- **Verified mechanism:**
  - `set_measured_upload_kbps` (`p2p.rs:201-205`) writes **both** `self.measured_upload_kbps` and `self.est_upload_kbps`.
  - Every `120 ms`, the background tick at `p2p.rs:8160-8163` unconditionally executes:
    ```rust
    voice_handle.stream.est_upload_kbps.store(
        voice_handle.est_upload_kbps.load(Ordering::Relaxed),
        Ordering::Relaxed,
    );
    ```
  - `voice_handle.est_upload_kbps` initializes to `1000` kbps (`UplinkBandwidthTracker::INITIAL_KBPS`) and is only updated during active voice calls (`p2p.rs:8571`, capped at `2400`).
  - Only **2 startup call sites** read `measured_upload_kbps()` (`stream_host.rs:2026, 5569`). **All 11 runtime call sites of `local_upload_kbps()`** (`stream_host.rs:2731, 2782, 5355, 5408, 5497`; `stream_viewer.rs:612, 895, 997, 1028, 1471, 1535, 1854`) receive the clobbered voice tracker value within `120 ms`.
- **Real-world impact:**
  1. A `300 kbps` ADSL viewer with voice OFF advertises **`1000 kbps`** in `SwarmAdvert`, falsely clearing both the `>= 400 kbps` healthy-seeder threshold and the `>= 600 kbps` mirror-eligibility threshold.
  2. Weak-host fast mirror promotion (`host_upload_kbps > 0 && host_upload_kbps < 900` → `3 s` instead of `10 s`, `p2p_stream.rs:2720-2725`) never triggers when voice is OFF.
  3. `recommend_better_host` (`p2p_stream.rs:2755-2775`) compares peers against `1000 kbps` (or the voice cap) rather than real host uplink.
  4. Viewer relay pacing (`push_cap = local_upload_kbps * 0.75`, `stream_viewer.rs:1854`) overcommits slow viewer uplinks to `750 kbps`, inducing bufferbloat and packet loss on voice/video.

### 2.2 LEDBAT Packet-Size Undercount — **CONFIRMED**

- **Exact references:** `src-tauri/src/stream_host.rs:2226, 2236, 2244, 2426, 2585, 2607, 2620, 4415, 4499, 4588`; `crates/epilod-core/src/p2p_stream.rs:13-17, 766-773`.
- **Verified mechanism:**
  - Exact wire framing of a full `Block` (`STREAM_BLOCK_PAYLOAD_BYTES = 1,100 B`):
    - `31 B` inner `Block` header (`type`, `session_id[16]`, `epoch[4]`, `seg_idx[4]`, `block_idx[2]`, `total_blocks[2]`, `len[2]`)
    - `12 B` outer stream header (`STREAM_TAG_BYTES = 4` + `STREAM_SEQ_BYTES = 8`)
    - `16 B` ChaCha20-Poly1305 AEAD tag
    - `28 B` IPv4/UDP header (`48 B` IPv6/UDP; add `14 B` Ethernet or `22 B` PPPoE on L2)
    - **Total:** `1,159 B` UDP payload, **`1,187 B` IPv4 wire**, **`1,207 B` IPv6 wire**.
  - `stream_host.rs:2226` (and parallel queue sites) charges `approx_bytes: chunk.len() + 48` = `1,148 B`.
  - Undercount on `Block`: `11 B` (`0.95%`) vs UDP payload, **`39 B` (`3.3%`) vs IPv4 wire**, **`59 B` (`4.9%`) vs IPv6 wire**.
  - Undercount on `FecBlock`: charges `g.data.len() + 56` (`stream_host.rs:2244`) vs actual `35 + 28 + 28 = +91 B` IPv4 (**`35 B` undercount** per parity packet).
  - Undercount on `SegmentMeta`: charges `180 B` (`stream_host.rs:2236`) vs `187 B` IPv4 / `207 B` IPv6.
- **Real-world impact:** The LEDBAT token bucket systematically transmits `3.3–5.5%` more wire bitrate than its computed target ceiling, repeatedly pushing tight `250–700 kbps` ADSL uplinks past the `75 ms` (`40 ms` with voice) queue target and triggering self-inflicted RTT spikes and loss backoffs.

### 2.3 FFmpeg Restart During ABR — **CONFIRMED**

- **Exact references:** `src-tauri/src/stream_host.rs:5132-5337` (`adapt_bitrate_in_place_with_actor`), `:5166-5174` (SmartRemux → Transcode), `:5225` (`kill_child_and_pump`), `:5273` (respawn), `:3529-3554` (`TruncateUnsentFrom`).
- **Verified mechanism:**
  - Every tier change calls `Self::kill_child_and_pump` (`:5225`) and spawns a brand-new `ffmpeg.exe` starting at `handoff_seg` (`:5273`).
  - Transcode-to-transcode switches preserve the current `epoch` (avoiding `mpv` playlist reload), and `TruncateUnsentFrom` (`:3529-3554`) drops unsent cached segments `>= handoff_seg`.
  - Dropping from `SmartRemux` to `Transcode` (`:5166-5174`) sets `was_transcode = false`, forcing a full `seek_internal` epoch bump and `mpv` reload.
- **Real-world impact:** Wastes up to `MAX_ENCODED_AHEAD_SECS = 120 s` (`stream_host.rs:32`) of already-encoded CPU/GPU work, incurs process spawn + hardware encoder init latency (`[Measured]` `172–217 ms` NVENC probe startup on RTX 5060 Ti; higher on cold driver wake), and prevents smooth intra-segment rate steering.

### 2.4 Unconditional Metadata Duplication — **CONFIRMED**

- **Exact references:** `src-tauri/src/stream_host.rs:2156-2184, 2231-2241, 2518-2564, 2601-2632, 2786-2804, 3329-3343, 3371-3372, 3602-3603`; `src-tauri/src/stream_viewer.rs:559-560`.
- **Verified mechanism:**
  - `InitChunk` is sent **2× back-to-back** per chunk on every initial send (`:2175-2176, 2537-2538, 2799-2800, 3339-3340`).
  - `SegmentMeta` is sent immediately (`:2181`, **2× back-to-back** on the first segment of an epoch `:2182-2184`) **and** unconditionally pushed a second time after block `4` (`:2231-2241, 2601-2632`), regardless of observed packet loss.
  - `QualityNotice` (`:3371-3372, 3602-3603`) and `QualityRequest` (`stream_viewer.rs:559-560`) are also sent **2× back-to-back**.
- **Real-world impact:** Modest byte cost (`187 B / 3 s = 0.50 kbps/peer` for `SegmentMeta` dup, `~2–4 KB/epoch` for `InitChunk`), so it is **not** a major bandwidth leak — however, back-to-back identical packets share correlated burst loss and offer weak recovery compared with spaced or NACK-driven retransmission.

### 2.5 Proactive Peer Forwarding Duplication — **CONFIRMED**

- **Exact references:** `src-tauri/src/stream_viewer.rs:1839-1887`.
- **Verified mechanism:**
  - Whenever a viewer receives a `Block` directly from `host_lower`, if `!DataSaver && !on_battery`, it **immediately** forwards that block to **every** other direct peer whose `SwarmAdvert` does not yet mark the *entire segment* complete (`!has_segment(seg_idx)`).
  - The forwarder does **not** check: (a) whether the host is currently striping (`use_swarm == true`) vs running star-topology fallback (`use_swarm == false`), (b) whether another peer already received/forwarded that same block, or (c) whether the target peer is in `AudioOnly` mode (`stream_viewer.rs:1856-1868`).
- **Real-world impact (HIGH):**
  - **Star fallback with partial P2P reachability (`use_swarm == false`):** Host uploads `100%` of blocks to every direct viewer, *and* viewers simultaneously push `100%` of those same blocks to every other reachable viewer — producing **`O(N²)` duplicate traffic** (up to `2×` viewer download for `N=2`, `3×` for `N=3`).
  - **Swarm striping (`use_swarm == true`):** Because `SwarmAdvert` only tracks *completed* segments (not individual blocks), any multi-holder partial-mesh block or recovery/endgame block gets pushed redundantly by multiple peers, and video blocks can be pushed to `AudioOnly` peers.

### 2.6 Smart Remux Restrictions — **CONFIRMED (with Deeper Root Cause)**

- **Exact references:** `src-tauri/src/stream_host.rs:276-339` (`can_smart_remux`), `:5905-5922` (`are_remux_durations_p2p_safe`); `src-tauri/src/stream_viewer.rs:35, 84-141, 221-243, 288-317, 737, 1642, 1732, 1760-1765, 1895, 2060`; `crates/epilod-core/src/fmp4.rs:558-1048`; `crates/epilod-core/src/p2p_stream.rs:538`.
- **Verified mechanism:**
  - `can_smart_remux` rejects HDR10, HLG, Dolby Vision P5, 10-bit pixel formats (`yuv420p10le` — rejecting most modern x265 anime and movie encodes), AV1, VP9, containers outside `{mp4, mkv, mov, m4v}`, and files with `total_bitrate_kbps > target_kbps + 120`.
  - `are_remux_durations_p2p_safe` rejects variable GOPs (`max - min > 0.60 s`, any segment `> 4.25 s`, or `|avg - 3.0 s| > 0.60 s`).
  - **Critical Phase 2 Discovery:** `StreamViewerBuffer` **already implements** variable-duration support via `seg_durations_override: Option<Vec<f64>>` (`stream_viewer.rs:35, 84-141, 221-243, 288-317`), and `SegmentMeta` **already transmits** `duration_ms: u32` (`p2p_stream.rs:538`). However, `start_p2p_viewer` hardcodes `seg_durations_override: None` (`stream_viewer.rs:737`) and `AssembleResult::Complete` (`stream_viewer.rs:1760, 1895, 2060`) **throws away `duration_ms`**.
  - Additionally, `fmp4.rs` computes MP4 keyframe times from `stts` (DTS) without applying `ctts` (PTS offset), and `extract_mkv_cues_times` only scans the first `256 KiB` for `SeekHead` → `Cues`, failing on MKV files whose `Cues` sit at EOF without a leading `SeekHead`.
- **Real-world impact:** Forces full lossy transcoding (plus GPU/CPU load and generational quality loss) on the vast majority of real-world MP4/MKV movie and anime files whose bitrate would otherwise fit over the link.

### 2.7 Fixed GOP and Disabled Scene-Cut Behavior — **CONFIRMED**

- **Exact references:** `src-tauri/src/stream_host.rs:568-578, 610-611, 622-623, 632-633, 657-658, 669-670, 683-684, 735-736`.
- **Verified mechanism:** Hardcodes `-fps_mode cfr`, `-g 72/75/90`, `-keyint_min 72/75/90`, NVENC `-no-scenecut 1`, and `libx264 -sc_threshold 0` purely to keep HLS segment durations locked to `3.0 s`.
- **Real-world impact:** Forces expensive IDR keyframes mid-scene (often `5–15×` larger than P/B frames) and forbids keyframes at actual scene cuts (causing bitrate spikes or blocky recovery frames after every cut).

### 2.8 HDR-to-SDR Conversion — **CONFIRMED**

- **Exact references:** `src-tauri/src/stream_host.rs:277, 532-566`.
- **Verified mechanism:** Smart Remux unconditionally rejects HDR10/HLG/DV-P5 (`:277`). Transcode always tone-maps to 8-bit SDR `nv12` BT.709 via `libplacebo` (Vulkan) or slow CPU `zscale` → `gbrpf32le` → `tonemap=hable` → `nv12`.
- **Real-world impact:** Discards HDR dynamic range and 10-bit precision (even SDR viewers benefit from 10-bit coding's reduced banding at low bitrates), while imposing heavy filter CPU/GPU cost on the host.

### 2.9 Multi-Viewer Star-Topology Fallback — **CONFIRMED**

- **Exact references:** `src-tauri/src/stream_host.rs:2359-2365`; `crates/epilod-core/src/p2p_stream.rs:2695-2710` (`has_healthy_mesh`).
- **Verified mechanism:** `use_swarm = peers.len() >= 2 && sched.has_healthy_mesh(host_mask, now_f)`. If symmetric CGNAT prevents viewer-to-viewer hole punching, or if no direct viewer satisfies `is_healthy_seeder` (`upload >= 400k`, `loss <= 4%`, not battery/DataSaver, fresh), `use_swarm` evaluates to `false` and the host loops `feed_peer_if_idle!(peer)` for every viewer.
- **Real-world impact:** Host upload scales linearly as `N × stream_rate`, saturating residential uplinks at `N = 2–4` viewers (and interacting disastrously with Finding 2.5 when *partial* P2P reachability exists).

### 2.10 [New Discovery] `*_d3d12va` Hardware Encoders Are Dead Code

- **Exact references:** `src-tauri/src/stream_host.rs:152, 156, 552, 1133-1134`.
- **Verified mechanism:** Bundled `ffmpeg.exe -h encoder=hevc_d3d12va` reports **`Supported pixel formats: d3d12` ONLY** (no `nv12`). Both `test_encoder_available` (`:1133-1134`, `-pix_fmt nv12`) and `build_ffmpeg_args` (`:552`, `format=nv12`) pass software `nv12` frames without `-init_hw_device d3d12va`, `-filter_hw_device`, and `hwupload`.
- **Measured verification:** On RTX 5060 Ti, `hevc_d3d12va` with `-pix_fmt nv12` fails immediately in `22–23 ms` with `Could not open encoder before EOF / Invalid argument`. Thus `hevc_d3d12va` and `h264_d3d12va` can never be selected on any Windows GPU today.

### 2.11 [New Discovery] `MAX_FEC_GROUPS_PER_SEGMENT = 64` Silent Coverage Ceiling

- **Exact references:** `crates/epilod-core/src/p2p_stream.rs:1647`; `src-tauri/src/stream_host.rs:2195`.
- **Verified mechanism:** With `stride = 4` and `group_sz = 6` (`nack_ratio > 0.06`), a 3s segment larger than `64 × 6 × 1,100 B = 422,400 B` (`~1.13 Mbps`) produces more than `64` XOR parity groups. The viewer assembler caps stored pending groups at `64`, silently dropping trailing parity coverage for higher-bitrate streams on lossy links.

---

## 3. Codec Benchmarking Plan (Investigation A)

### 3.1 Bundled Binary Audit `[Measured]`

- **`src-tauri/resources/mpv/ffmpeg.exe`:** `N-128766-gcd4e96eb3`, `108,471,296 bytes` (static `shinchiro/mpv-winbuild-cmake`).
- **`src-tauri/resources/mpv/mpv.exe`:** `v0.42.0-38-gbcde6b93c`, `121,794,560 bytes` (includes `libplacebo v7.391.0`).
- **Compiled-in hardware accelerations:** `cuda`, `vaapi`, `dxva2`, `qsv`, `d3d11va`, `vulkan`, `d3d12va`, `amf`.
- **Compiled-in encoders NOT currently probed in `StreamEncoderKind` (`stream_host.rs:148-158`):** `av1_nvenc`, `av1_qsv`, `av1_amf`, `av1_d3d12va`, `av1_mf`, `av1_vulkan`, `libsvtav1`, `libaom-av1`, `libx265`, `hevc_mf`, `hevc_vulkan`, `h264_mf`, `h264_vulkan`, `libvpx-vp9`, `vp9_qsv`, `libopus`.
- **Compiled-in GPU filters NOT currently used:** `scale_cuda`, `scale_d3d11`, `scale_qsv`, `bwdif_cuda`, `yadif_cuda`, `libplacebo` (only `libplacebo` is used for HDR tone-mapping).
- **Critical Gap — `libvmaf` is NOT compiled into the bundled `ffmpeg.exe`** (`--enable-libvmaf` is absent). The bundled binary *does* include `ssim`, `psnr`, `xpsnr`, `vmafmotion`, `scdet`, and `sendcmd`. Running VMAF requires an external VMAF-enabled `ffmpeg` or standalone `vmaf.exe`.

### 3.2 Hardware & Codec Feasibility Matrix

| Encoder | Supported Hardware (Windows) | Key Pixel Formats (`-h encoder`) | fMP4 Pipe (`frag_keyframe`) | Encode Speed | Viewer Decode Requirement | Latency / Battery Impact |
|---|---|---|---|---|---|---|
| `h264_nvenc` / `qsv` / `amf` | Almost all NVIDIA/Intel/AMD GPUs (2014+) | `nv12`, `cuda`/`qsv`/`d3d11` | Verified `[Measured]` (`nvenc`) | Very fast (`12×+` 720p) | Universal HW decode | Lowest latency; low GPU wattage |
| `hevc_nvenc` | GTX 950+ (B-frames: Turing+, **excl. GTX 1650 TU117**) | `nv12`, `p010le`, `cuda`, `d3d11` | Verified `[Measured]` | Very fast (`13–14×` 720p) | Broad HW decode (post-2016) | Low latency; low GPU wattage |
| `hevc_qsv` / `hevc_amf` | Intel Skylake+ / AMD Polaris+ | `nv12`, `p010le`, `qsv`/`d3d11` | `[Cannot currently be determined]` (no local iGPU/AMD) | Fast (HW) | Broad HW decode | Low latency; low battery drain |
| `libx265` | Any CPU (software fallback) | `yuv420p`, `yuv420p10le` | Verified `[Measured]` | Moderate (`10×` 720p `veryfast` on 20C CPU) | Broad HW decode | Higher CPU/battery than HW; **far lower RAM** (`83.5 MB`) than NVENC |
| `av1_nvenc` | RTX 4000+ (Ada) / RTX 5000+ (Blackwell) | `nv12`, `p010le`, `cuda`, `d3d11` | Verified `[Measured]` (8-bit & 10-bit) | Very fast (`11×` 720p) | HW decode: RTX 30+/RX 6000+/Intel 11th+; older CPUs use `dav1d` SW | Low encode latency; **risk of high viewer SW decode battery** |
| `av1_qsv` / `av1_amf` | Intel Arc & Core Ultra / AMD RX 7000+ | `nv12`, `p010le`, `qsv`/`d3d11` | `[Cannot currently be determined]` (no local Arc/RDNA3) | Fast (HW) | Same as `av1_nvenc` | Low encode latency; viewer SW risk |
| `libsvtav1` | Modern 6+ core CPUs (SW) | `yuv420p`, `yuv420p10le` | Verified `[Measured]` | `12.5×` (`p8`) / `20×` (`p10`) on 20C CPU | Same as `av1_nvenc` | High CPU/battery on laptops; high RAM (`246–310 MB`) |

### 3.3 Local Zero-Disk Synthetic Micro-Benchmark `[Measured]`

- **Hardware:** NVIDIA GeForce RTX 5060 Ti (driver `32.0.16.1742`), Intel Core Ultra 7 265KF (20C/20T).
- **Command input:** Synthetic `testsrc2=s=1280x720:r=24:d=6`, target bitrate `750k`, piped purely in memory (`-f mp4 -movflags frag_keyframe+empty_moov+default_base_moof pipe:1`), zero disk writes.
- **Methodological Warning:** `testsrc2` is a sharp synthetic test pattern (no film grain, no natural motion, no dark shadow gradients). **These numbers validate pipe compatibility, speed, peak RAM, and rate-control behavior — they must NOT be cited as real-movie compression savings.**

| Config | Key Flags | Bytes (6s) | Achieved kbps | Speed | Peak RAM (`MB`) | SSIM | PSNR (`dB`) |
|---|---|---:|---:|---:|---:|---:|---:|
| `h264_nvenc_current` | `p5`, `vbr`, `cq 0`, `no-scenecut 1`, `maxrate 810k`, `bufsize 525k`, `g 72`, no bf | `599,749` | `799.7` | `11.93x` | `294.2` | `0.982423` | `37.78` |
| `hevc_nvenc_current` | Same Epilod flags on HEVC | `610,442` | `813.9` | `14.37x` | `289.3` | `0.983742` | `38.35` |
| `hevc_nvenc_tuned8` | `bf 2`, `b_ref_mode middle`, `temporal-aq 1`, `rc-lookahead 32`, scenecut ON, `maxrate 1125k`, `bufsize 1875k`, `g 120` | `610,025` | `813.4` | `13.31x` | `342.0` | `0.983718` | `38.42` |
| `hevc_nvenc_tuned10` | Same tuned flags + `p010le` (10-bit) | `608,583` | `811.4` | `12.77x` | `449.3` | `0.983432` | `38.41` |
| `av1_nvenc_tuned8` | Tuned AV1 8-bit | `640,976` | `854.6` *(overshoot)* | `10.86x` | `342.7` | `0.979686` | `38.05` |
| `av1_nvenc_tuned10` | Tuned AV1 `p010le` (10-bit) | `639,992` | `853.3` *(overshoot)* | `11.26x` | `457.8` | `0.980214` | `38.15` |
| `libx264_current` | `veryfast`, `crf 24`, `sc_threshold 0`, `bf 2`, `rc-lookahead 4`, `maxrate 810k`, `bufsize 525k`, `g 72` | `587,002` | `782.7` | `33.83x` | **`45.0`** | `0.977658` | `36.22` |
| `libx265_veryfast` | `veryfast`, `b:v 750k`, `maxrate 1125k`, `bufsize 1875k`, `g 120` | `576,034` | `768.0` | `10.08x` | `83.5` | `0.979509` | `36.78` |
| `libsvtav1_p8_vbr` | `-preset 8 -b:v 750k` | `838,805` | `1118.4` *(overshoot)* | `12.49x` | `301.8` | `0.983694` | `37.49` |
| `libsvtav1_p10_vbr` | `-preset 10 -b:v 750k` | `979,471` | `1306.0` *(overshoot)* | `20.05x` | `245.6` | `0.977850` | `36.08` |
| `libsvtav1_p8_crf` | `-preset 8 -crf 36` | `1,796,246` | `2395.0` | `11.00x` | `310.4` | `0.991698` | `42.39` |

**Key empirical observations:**
- **`libx265` vs `libx264_current`:** Even on synthetic content, `libx265_veryfast` achieved higher SSIM (`+0.00185`) and PSNR (`+0.56 dB`) at a *lower* achieved bitrate (`768.0` vs `782.7 kbps`) and only `83.5 MB` RAM.
- **10-bit NVENC RAM overhead:** Moving from `nv12` to `p010le` added **`+107 MB` to `+160 MB`** peak working set (`hevc_nvenc`: `289.3` / `342.0` → `449.3 MB`; `av1_nvenc`: `342.7` → `457.8 MB`).
- **Rate-control overshoot:** Both `av1_nvenc` (`+14%` above `750k`) and `libsvtav1` VBR (`+49%` to `+74%` above `750k`) significantly overshot target bitrate without tight VBV caps. This confirms why real-movie, bitrate-matched (`±3%`) BD-Rate benchmarking is mandatory before selecting AV1.

### 3.4 Reproducible Real-Movie Benchmarking Methodology

1. **Source Corpus (5 diverse 60-second clips, lossless or high-bitrate master):**
   - Clip 1: Dark/low-light cinema (tests shadow banding & 10-bit benefit).
   - Clip 2: High-motion action with film grain (tests rate control & VBV).
   - Clip 3: Dialogue/static drama (tests constrained-VBR savings).
   - Clip 4: 2D cel anime (tests flat regions, sharp lines, & ringing).
   - Clip 5: HDR10 master (tests tone-mapped SDR vs HDR pass-through).
2. **Bitrate Ladder:** `280k` (360p), `420k` (480p), `750k` (720p), `1100k` (720p), `1450k` (1080p), `2500k` (1080p). Enforce **`±3%` achieved-bitrate matching** before plotting curves.
3. **Metrics:**
   - **VMAF** (`vmaf_v0.6.1` harmonic mean + **10th-percentile tail VMAF** + `NEG` model to avoid sharpening bias) via an external VMAF-enabled `ffmpeg` or `vmaf.exe`.
   - **SSIM, PSNR, XPSNR** directly via the bundled `ffmpeg.exe`.
   - **BD-Rate** (Bjøntegaard Delta Rate) computed across each 4–6 point curve per clip.
4. **Telemetry Captured per Run:** Encode speed (`x`), wall-clock time-to-first-segment, `PeakWorkingSet64` RAM, GPU utilization & board wattage (`nvidia-smi` / vendor CLI), and viewer-side CPU decode % (including `dav1d` SW decode for AV1).

---

## 4. Smart Remux Improvements (Investigation B)

Smart Remux (`-c:v copy`) is the **ideal** streaming path whenever the source file's bitrate fits the link: zero generational quality loss, near-zero GPU/CPU encode usage, and minimal battery drain.

### 4.1 Current Rejection Gates vs. Proposed Fixes

| Current Gate (`stream_host.rs` / `fmp4.rs`) | Why It Rejects Real Movies | Safe Proposed Fix |
|---|---|---|
| `are_remux_durations_p2p_safe` (`:5905-5922`) rejects `max-min > 0.60 s`, seg `> 4.25 s`, `\|avg-3.0\| > 0.60 s` | Most real encodes use variable GOPs (`2–8 s` scene-cut keyframes). | Wire `SegmentMeta.duration_ms` → `AssembleResult::Complete` → `StreamViewerBuffer.seg_durations_override` (`stream_viewer.rs:35, 737, 1760, 1895, 2060`). Set HLS `#EXT-X-TARGETDURATION` to `ceil(max_seg_dur)` and emit true `#EXTINF` per segment. Reject only oversized GOPs exceeding `MAX_STREAM_SEGMENT_BYTES` (`4 MiB`) or `> 10 s`. |
| Rejects 10-bit (`yuv420p10le`), HDR10, HLG (`:277`) | Rejects most modern x265 movie/anime releases. | `mpv v0.42.0` + `libplacebo v7.391.0` natively decodes and tone-maps 10-bit HEVC, HDR10, and HLG in fMP4 (`hev1`). Pass through directly; keep rejecting Dolby Vision Profile 5 unless the viewer advertises DV tone-map support. |
| Rejects AV1 & VP9 | Blocks efficient modern YouTube/web/AV1 rips from zero-loss remux. | Allow `av01` and `vp09` pass-through gated on viewer capability flag (`SWARM_FLAG_AV1_CAPABLE` / VP9 check). |
| Rejects containers outside `{mp4, mkv, mov, m4v}` | Excludes `.webm` and `.ts` files. | Add WebM (EBML/Matroska subset) and MPEG-TS probing. |
| `extract_mp4_keyframe_times` uses `stts` (DTS) without `ctts` (`fmp4.rs:558-760`) | Misaligns B-frame PTS seek timestamps in MP4. | Apply `ctts` composition-time offset when extracting sync-sample timestamps. |
| `extract_mkv_cues_times` scans only first `256 KiB` (`fmp4.rs:845-1048`) | Misses `Cues` placed at EOF without a leading `SeekHead`. | Add tail scan (last `1–4 MiB`) fallback for EOF `SeekHead`/`Cues`. |
| Audio always transcoded to `libopus` (`stream_host.rs:762-764`) | Unnecessary re-encode when source is already Opus or low-bitrate AAC. | Stream-copy stereo Opus (`<= 96k`) or AAC (`<= 128k`); still transcode heavy DTS/TrueHD/AC3/FLAC/5.1 tracks to `libopus` (`48–64k`). |
| VFR forced onto CFR grid math | Miscomputes durations on variable-frame-rate anime/screen captures. | Rely on native container `tfdt`/`trun` sample durations in copy mode instead of `compute_transcode_grid`. |

### 4.2 Impact of Variable Segment Durations

- **Startup latency:** Wait for the first keyframe-aligned GOP (`2–8 s` of media, typically downloaded fast if source bitrate fits).
- **Seek granularity:** Exact keyframe snap via transmitted keyframe timestamp map; no more mid-GOP decode corruption.
- **Swarm bitmap window:** `have_seg_bitmap` is `64` bits. With `5 s` average variable segments, the advertised window expands from `192 s` (`64 × 3 s`) to **`320 s`** — *benefiting* swarm caching.
- **ABR fallback:** Dropping from Smart Remux to Transcode still requires an epoch bump (`mpv` reload) because codec/timescale may change; keep a clean transition threshold so transient dips do not thrash between Remux and Transcode.

---

## 5. Adaptive Encoding Research (Investigation C)

### 5.1 Can `ffmpeg.exe` CLI Adapt Dynamically Without Restart?

**NO `[Verified]`.** Inspection of bundled `ffmpeg.exe -filters` confirms `sendcmd` and `asendcmd` only target **AVFilter** graph parameters — they cannot modify `AVCodecContext` or hardware encoder handles (`NVENC`, `QSV`, `AMF`, `libx264`). `ffmpeg.exe` exposes no IPC or stdin control protocol for runtime bitrate, QP, or resolution updates.

### 5.2 Feasibility of Dynamic Adaptation Mechanisms

| Mechanism | Via `ffmpeg.exe` CLI | Via Custom `libavcodec` / Vendor SDK | Notes |
|---|---|---|---|
| **Runtime bitrate / dynamic QP** | No | Yes (`nvEncReconfigureEncoder`, `x264_encoder_reconfig`, QSV `MFXVideoENCODE_Reset`, AMF dynamic props) | `libx265` & `libsvtav1` have limited/no live reconfig without reinit. |
| **Dynamic resolution** | Via warm-overlap restart | Yes (requires IDR + SPS/PPS/VPS) | Epilod already emits `avc3`/`hev1` + `dump_extra=freq=keyframe` (`stream_host.rs:751-759`), so same-epoch switches work when IDR-aligned & timescale matches (`24000`). |
| **Constrained VBR / larger VBV / capped-CQ** | **YES (Today!)** | Yes | Biggest immediate win: relax `maxrate` from `1.08×` → `1.5–1.8×` and `bufsize` from `0.7×` → `2.0–3.0×` so static/dark scenes drop far below target kbps while action bursts retain quality. |
| **Scene-cut detection & adaptive GOP** | **YES (after Sec. 4 variable-dur wiring)** | Yes | Remove `-no-scenecut 1` / `-sc_threshold 0`; set `-g 144 -keyint_min 24` so keyframes land on actual scene cuts. |
| **Content-aware AQ / lookahead / B-frames** | **YES (Today!)** | Yes | Enable `spatial-aq 1`, `temporal-aq 1`, `rc-lookahead 24–32`, `bf 2`, `b_ref_mode middle` (where GPU supports it). |

### 5.3 Warm-Overlap Subprocess Handoff vs. Custom `libavcodec`

```mermaid
flowchart LR
    subgraph Current["Current Kill-Restart ABR"]
        A1["Kill ffmpeg.exe"] --> A2["170-350ms Gap + Discard up to 120s"] --> A3["Spawn new ffmpeg.exe at handoff_seg"]
    end
    subgraph Overlap["Warm-Overlap Subprocess (Recommended Near-Term)"]
        B1["Old ffmpeg finishes handoff_seg - 1"] --> B2["New ffmpeg pre-warms at handoff_seg in parallel"]
        B2 --> B3["Atomic swap into Fmp4StreamSplitter (same epoch)"]
    end
    subgraph Native["Custom libavcodec / Vendor SDK (Long-Term Option)"]
        C1["In-process encoder handle"] --> C2["Live nvEncReconfigureEncoder / x264_reconfig"]
        C2 --> C3["Same tfdt / Ed25519 / seg_cache pipeline"]
    end
```

- **Warm-Overlap Subprocess Handoff** keeps crash isolation (`JobObject`, `BELOW_NORMAL_PRIORITY_CLASS`), preserves the existing `Fmp4StreamSplitter`, dual-`traf` `tfdt` shifter, Ed25519 signing, `seg_cache`, and epoch handling, and eliminates the `170–350 ms` spawn/init gap at **Low–Medium complexity**.
- **Custom `libavcodec` / direct SDK C-FFI** eliminates process startup entirely and enables sub-second intra-GOP bitrate steering, **but** carries **Very High complexity** (cross-platform ABI/build packaging, LGPL/GPL licensing review, in-process crash risk, custom muxer replacing `ffmpeg`'s fMP4 muxer). It should be deferred unless Warm-Overlap + constrained VBR proves insufficient.

---

## 6. Network Efficiency Opportunities (Investigation D)

### 6.1 Quantified Overhead Breakdown (Per Viewer, 1 Hour = 3,600 s = 1,200 Segments @ 3 s)

| Overhead Component | Measurement Basis | At `280 kbps` (360p) | At `750 kbps` (720p) | At `1,450 kbps` (1080p) |
|---|---|---:|---:|---:|
| **fMP4 container (`moof`/`sidx`/`mdat`)** | `[Measured]` (`~1.5 KB/seg`) | `4.0 kbps` (`1.34%`, `1.8 MB/hr`) | `3.9 kbps` (`0.47%`, `1.8 MB/hr`) | `~4.0 kbps` (`~0.28%`, `1.8 MB/hr`) |
| **IPv4/UDP + AEAD + `Block` header (`87 B / 1,100 B`)** | `[Calculated from code]` (`7.91%`) | `22.1 kbps` (`10.0 MB/hr`) | `59.3 kbps` (`26.7 MB/hr`) | `114.7 kbps` (`51.6 MB/hr`) |
| **IPv6/UDP + AEAD + `Block` header (`107 B / 1,100 B`)** | `[Calculated from code]` (`9.73%`) | `27.2 kbps` (`12.3 MB/hr`) | `73.0 kbps` (`32.8 MB/hr`) | `141.1 kbps` (`63.5 MB/hr`) |
| **Audio (`libopus`, embedded in media rate)** | `[Calculated from code]` | `48 kbps` (`17.1%`, `21.6 MB/hr`) | `64 kbps` (`8.5%`, `28.8 MB/hr`) | `64 kbps` (`4.4%`, `28.8 MB/hr`) |
| **Duplicate `InitChunk` (2× back-to-back)** | `[Calculated from code]` | `~2–4 KB/epoch` | `~2–4 KB/epoch` | `~2–4 KB/epoch` |
| **Duplicate `SegmentMeta` (2×/seg)** | `[Calculated from code]` | `0.50 kbps` (`0.22 MB/hr`) | `0.50 kbps` (`0.22 MB/hr`) | `0.50 kbps` (`0.22 MB/hr`) |
| **Control (`SwarmAdvert` Host 2 Hz + Viewer 1 Hz + `Ping`/`Pong` 2 Hz + `Status` 2 Hz)** | `[Calculated from code]` | `~6.1 kbps` (`2.7 MB/hr`) | `~6.1 kbps` (`2.7 MB/hr`) | `~6.1 kbps` (`2.7 MB/hr`) |
| **Adaptive XOR FEC (`<=1.5%` / `1.5–6%` / `>6%` loss)** | `[Calculated from code]` | `0` / `35` / `47 kbps` | `0` / `94` / `125 kbps` | `0` / `181` / `242 kbps` *(hits 64-group cap!)* |
| **NACK / Pull Retransmissions (`~loss × rate`)** | `[Calculated from code]` | `~2.8 kbps` @ 1% loss | `~7.5 kbps` @ 1% loss | `~14.5 kbps` @ 1% loss |
| **Proactive Peer Forwarding Flood (worst case)** | `[Calculated from code]` | Up to **`+280–560 kbps`** | Up to **`+750–1500 kbps`** | Up to **`+1450–2900 kbps`** |

> **Note:** Phase 1 listed Host `SwarmAdvert` as `1 Hz`; direct inspection of `stream_host.rs:2729, 2766-2805` confirms it fires on `ping_tick` at **`2 Hz` (`500 ms`) = `1.54 kbps/peer`**.

### 6.2 Protocol & Framing Optimizations

1. **Compact `Block` header (`-16 B/pkt`):** Drop the repeated 16-byte `session_id` inside every `Block` datagram because the 4-byte outer `stream_tag` already cryptographically binds `(session, direction)`. Saves **`1.35%`** of IPv4 wire bytes (`~10.1 kbps` at `750k`, `~4.5 MB/hr`).
2. **PMTUD-gated `STREAM_BLOCK_PAYLOAD_BYTES` (`1,100 B` → `1,350 B`):** On clean 1500-byte MTU IPv4 paths, raises payload efficiency from `7.91%` overhead to **`6.44%`** (saving **`1.47%`** wire bytes, `~11 kbps` at `750k`). Must fall back to `1,100–1,200 B` on WireGuard (`1420 B`), PPPoE (`1492 B`), and IPv6 (`1280 B` minimum MTU).
3. **Remove unconditional metadata duplication:** Replace 2× back-to-back `InitChunk`/`SegmentMeta` with spaced or NACK-driven retransmission triggered only when loss `> 0%`.
4. **UDP batching & micro-burst pacing:** Use Windows `WSASendMsg` / `UDP_SEND_MSG_SIZE` (GSO) or send `2–4` packets per wake cycle to reduce syscall/CPU overhead without increasing queuing delay.
5. **Adaptive Opus curve:** Use `32k` at `<= 360p`, `48k` up to `900 kbps`, and `64k` only `>= 1,200 kbps` (or music-heavy content), saving `16 kbps` (`2.1%` at `750k`, `7.2 MB/hr`).

---

## 7. Multi-Viewer Optimization (Investigation E)

> **Accounting Rule:** P2P redistribution shifts upload **from the Host to Viewers** — it does **NOT** make total network bytes disappear. Every viewer still downloads `>= 1.0×` stream + framing overhead. Total network traffic only drops when *duplicate transfers* are eliminated or *codec/framing efficiency* improves.

```mermaid
flowchart TD
    subgraph Curr["Current Star Fallback + Proactive Flood"]
        H1["Host (N x rate)"] -->|"100%"| V1["Viewer 1"]
        H1 -->|"100%"| V2["Viewer 2"]
        H1 -->|"100%"| V3["Viewer 3"]
        V1 -.->|"100% duplicate!"| V2
        V2 -.->|"100% duplicate!"| V3
    end
    subgraph Opt["Optimized Deterministic Swarm"]
        H2["Host (~1.05-1.15x)"] -->|"Stripe A"| S1["Mirror 1"]
        H2 -->|"Stripe B"| S2["Mirror 2"]
        S1 -->|"A"| S2
        S2 -->|"B"| S1
        S1 -->|"A+B"| L1["Leaf / Weak Viewer"]
    end
```

### 7.1 Concrete `SwarmScheduler` Improvements

1. **Fix `est_upload_kbps` clobber (`P0`):** Unlocks real upload-weighted striping, fast `3 s` mirror promotion (`< 900k`), accurate `recommend_better_host`, and safe viewer relay caps.
2. **Gate proactive peer forwarding (`P0`):** Add a `host_striping` flag in `SwarmAdvert`. Only proactively push when `host_striping == true`, never push video blocks to `AudioOnly` peers, and track explicit target sets / block-level bitmasks so multi-holder duplicates cannot occur.
3. **Sub-segment / block-level availability signaling:** `SwarmAdvert` currently advertises only *completed* segments (creating up to `3 s` forwarding lag before peers can pull). Adding a compact in-flight block-stripe bitmask cuts multi-hop latency and eliminates premature duplicate pulls.
4. **Degree-aware mirror & relay selection:** Rank mirrors and 1-hop relay helpers (`plan_relay_helper`, currently capped at `MAX_RELAYED_VIEWERS_PER_HELPER = 2`) by a composite score of real `measured_upload_kbps`, `reachable_peers_mask` fan-out degree, RTT, and loss.
5. **Partial-mesh & symmetric CGNAT strategy:**
   - Extend 1-hop viewer relay via any cone-NAT helper to cover inter-viewer edges, not just host-unreachable peers.
   - Keep Dual-Tier / `AudioOnly` isolation for severely bottlenecked viewers so they never drag down fast viewers.
   - Note on central SFU/TURN: Cloudflare TURN costs **`\$0.05/GB` egress** — violating Epilod's zero-server-cost design mandate if used for video fan-out. Zero-cost P2P stays primary.

### 7.2 Theoretical Host Upload vs. Total Network Traffic (`[Calculated from code]` / `[Estimate]`)

*(Expressed as multiples of the media stream rate `R`, excluding minor control/framing overhead.)*

| Viewers (`N`) | Current Star Fallback (Host / Total) | Current Star + P2P Flood (Host / Total) | Optimized Swarm Full Mesh (Host / Total) | Optimized Swarm Partial Mesh (Host / Total) | Host Upload Saving (vs Star) |
|---:|---:|---:|---:|---:|---:|
| **1** | `1.00×` / `1.00×` | `1.00×` / `1.00×` | `1.00×` / `1.00×` | `1.00×` / `1.00×` | `0%` *(single-viewer levers apply)* |
| **2** | `2.00×` / `2.00×` | `2.00×` / **`4.00×`** | `~1.05×` / `~2.05×` | `~1.30–1.50×` / `~2.10×` | **`~47%`** *(full mesh)* |
| **3** | `3.00×` / `3.00×` | `3.00×` / **`6.00–9.00×`** | `~1.08×` / `~3.08×` | `~1.35–1.60×` / `~3.20×` | **`~64%`** *(full mesh)* |
| **5** | `5.00×` / `5.00×` | `5.00×` / `>10.0×` | `~1.10×` / `~5.10×` | `~1.40–1.80×` / `~5.30×` | **`~78%`** *(full mesh)* |
| **10** | `10.00×` / `10.00×` | Saturated | `~1.15×` / `~10.15×` | `~1.60–2.50×` / `~10.5×` | **`~89%`** *(full mesh)* |

---

## 8. Single-Viewer Optimization (Investigation F)

In the most common 1-to-1 watch party (`peers.len() == 1`, `is_direct_fast_mode() == true`), every byte saved reduces **both** host upload and viewer download 1:1.

1. **Direct-mode control-plane trimming (`~4.0–4.5 kbps` saved):** Suppress periodic `SwarmAdvert` on both Host (currently `2 Hz = 1.54 kbps`) and Viewer (`1 Hz + 150 ms quick ≈ 1.0 kbps`) when `peers.len() == 1` — send only on epoch/capability change. Reduce `DelayPing`/`SwarmStatus` to `1 Hz` on stable links.
2. **Adaptive lookahead banking (cuts seek/stop waste):** `compute_per_peer_lookahead_segs` (`stream_host.rs:68-86`) currently pre-uploads up to `40 segs (120 s)` playing / `60 segs (180 s)` paused (`11–17 MB` at `750k` discarded on a seek or early stop!). Use `15–24 s` on stable low-variance links, expanding to `60–120 s` only when loss/RTT variance rises or Quality-First mode is enabled.
3. **Codec + Constrained VBR + Scene-Cut + 10-bit + Smart Remux:** Primary lever (requires Experiment E1 for exact BD-Rate numbers).
4. **Compact header (`-16 B/pkt`) + PMTUD `1,350 B` payload + `48k` Opus:** Combined **`~4.9%`** wire reduction at `750k` (`~37 kbps`, `~16.6 MB/hr`) `[Calculated from code]`.
5. **Host GPU zero-copy decode/scale pipeline:** Bundled `ffmpeg.exe` already compiles in `scale_cuda` and `scale_d3d11`. Pairing `-hwaccel d3d11va -hwaccel_output_format d3d11` with GPU scaling avoids GPU → CPU → GPU PCIe copies (`stream_host.rs` currently downloads frames to RAM for software `scale` + `format=nv12`), cutting CPU and battery draw.

### Theoretical Minimum Transfer Bounds `[Estimate / Hypothesis — Pending Experiment E1]`

*(Literature-informed target ranges for live-action movie content; NOT measured Epilod results.)*

| Target Perceptual Quality | Current H.264 Fixed-GOP (`est.`) | Tuned HEVC 10-bit VBR (`hyp.`) | Tuned AV1 10-bit VBR (`hyp.`) | 2-Hour Movie Size (`est. / hyp.`) |
|---|---|---|---|---|
| **720p24 (~VMAF 90)** | `900–1,400 kbps` | `550–850 kbps` | `450–700 kbps` | `0.81–1.26 GB` → **`0.41–0.63 GB`** |
| **1080p24 (~VMAF 93)** | `2,200–3,500 kbps` | `1,300–2,100 kbps` | `1,000–1,700 kbps` | `1.98–3.15 GB` → **`0.90–1.53 GB`** |

---

## 9. Expected Bandwidth Savings

Master classification table for all proposed optimizations (**O1–O16**):

| ID | Optimization | Expected BW Reduction (Host Up / Viewer Down) | Quality Impact | CPU / GPU Cost | Complexity | Compat Risk | Confidence |
|---|---|---|---|---|---|---|---|
| **O1** | Fix `est_upload_kbps` 120 ms clobber (`p2p.rs:8160`) | **Swarm:** enables `50–89%` host offload / `0%` excess relay bloat | Improves (fewer stalls) | None | Low | Very Low | `[Calculated from code]` |
| **O2** | Gate proactive peer forwarding + `AudioOnly` check | **Swarm/Partial:** `-100% to -200%` dup flood | Improves (less congestion) | Lower | Low–Med | Low (flag-gated) | `[Calculated from code]` |
| **O3** | Fix LEDBAT wire-byte accounting (`+39–59 B` Block, `+35 B` FEC) | Prevents `3.3–5.5%` oversend on tight uplinks | Improves (fewer RTT spikes) | None | Low | Very Low | `[Calculated from code]` |
| **O4** | Fix `MAX_FEC_GROUPS_PER_SEGMENT` (>64 cap) | `0%` (protects existing FEC on `>1.13 Mbps`) | Improves (loss recovery) | Negligible | Low | Very Low | `[Calculated from code]` |
| **O5** | Fix `*_d3d12va` dead-code HW encoder probe | `0%` direct (unlocks HEVC on GPUs lacking NVENC/QSV/AMF) | Improves (HEVC vs x264) | Lower CPU | Medium | Medium | `[Measured]` (failure verified) |
| **O6** | Constrained VBR + larger VBV + AQ + B-frames | **`-10% to -25%`** both `[hyp.]` (or higher VMAF at same rate) | **Improves strongly** | Minimal HW / low SW | Low–Med | Medium (TU117 B-frames) | `[Estimate / Hypothesis]` |
| **O7** | Wire `duration_ms` → `seg_durations_override` (Variable-GOP Remux + Scene-Cut) | **Remux:** zero re-encode waste; **Transcode:** **`-5% to -15%`** `[hyp.]` | **Improves strongly** | Lower (Remux) | Medium | Low–Med (`mpv` HLS test) | `[Calculated]` (wiring verified) / `[Hyp.]` |
| **O8** | Expand Smart Remux (10-bit HEVC, HDR10/HLG, AV1/VP9, `ctts`, EOF `Cues`, WebM) | Avoids bloat when source fits; **0% generational loss** | **Improves strongly** | Massive CPU/GPU savings | Medium | Medium (DV-P5/AV1 cap) | `[Calculated from code]` |
| **O9** | Warm-Overlap Subprocess ABR handoff | Avoids wasted encode work on tier switches | Improves (no gap) | Brief 2× encode burst | Low–Med | Low | `[Measured]` (`172–217ms` init) |
| **O10** | Remove unconditional `InitChunk`/`SegmentMeta` 2× dup | `-0.5 kbps/peer` + `-2–4 KB/epoch` | Neutral (use NACK) | None | Low | Very Low | `[Calculated from code]` |
| **O11** | Compact `Block` header (drop 16 B `session_id`) | **`-1.35%`** wire bytes (both) | Neutral | None | Low | Med (version gate) | `[Calculated from code]` |
| **O12** | PMTUD-gated `1,350 B` block payload | **`-1.47%`** wire bytes (both) on 1500 MTU IPv4 | Neutral | Lower syscall/pkt rate | Medium | Med (VPN/IPv6 MTU) | `[Calculated from code]` |
| **O13** | Direct-mode control-plane trimming (`peers == 1`) | **`-4.0 to -4.5 kbps`** both | Neutral | Lower wakeups | Low | Very Low | `[Calculated from code]` |
| **O14** | Adaptive Opus curve (`32k`/`48k`/`64k`) + audio copy | **`-16 to -32 kbps`** (`2–11%` at 280–750k) | Slight risk `<48k` music | Lower (if copied) | Low | Very Low | `[Calculated from code]` |
| **O15** | GPU zero-copy pipeline (`d3d11va` + `scale_d3d11`/`scale_cuda`) | `0%` wire | Neutral | **Lower CPU/battery** | Medium | Medium (driver matrix) | `[Measured]` (filters exist) |
| **O16** | AV1 HW (`av1_nvenc`/`qsv`/`amf`) + `libsvtav1` / `libx265` | Pending E1 (`-15% to -35%` `[hyp.]` vs H.264) | High at low kbps (if tuned) | High RAM / viewer SW risk | High | High (HW decode) | `[Cannot currently be determined]` |

### Cumulative Non-Overlapping Scenarios *(illustrative)*

- **1-Viewer `750 kbps` Transcode (protocol + audio only, verified):** `O11 + O12 + O13 + O14` = `~4.9%` framing/audio/control saving (`~37 kbps` / `~16.6 MB/hr`) `[Calculated from code]`. Adding `O6 + O7 + O16` *(pending E1)* could reach **`~25–50%`** total byte reduction `[Estimate / Hypothesis]`.
- **5-Viewer Full-Mesh Room:** `O1 + O2` alone cuts Host upload from **`5.0×` → `~1.10×` (`-78%`)** and eliminates `>5.0×` duplicate flood traffic `[Calculated from code]`.

---

## 10. Quality Impact

- **Strictly Quality-Improving (at equal or lower bitrate):**
  - Scene-cut + adaptive GOP (**O7**) stops wasting mid-scene IDR bits and cleans up hard cuts.
  - Constrained VBR + larger VBV + AQ + B-frames (**O6**) reallocates bits from static black frames to faces, motion, and fine detail.
  - 10-bit encoding / Smart Remux pass-through (**O8**) visibly reduces color banding in dark gradients even on 8-bit SDR displays.
  - HDR10/HLG pass-through (**O8**) preserves full dynamic range via `mpv` + `libplacebo`.
  - Fixing LEDBAT undercount (**O3**) and `est_upload_kbps` (**O1**) reduces stalls and self-induced packet loss.
- **Quality-Risk Items Requiring Guardrails:**
  - Lowering Opus below `48k` (**O14**) can introduce audible pre-echo/smearing on orchestral scores or action SFX — restrict `32k` to `<= 360p` / low-bandwidth tiers.
  - AV1 / `libsvtav1` rate-control overshoot (**O16**) observed in Section 3.3 (`+14%` to `+74%` above `750k`) can starve tight links and trigger ABR oscillation unless strict VBV caps are validated.
  - Long variable GOPs (`> 8–10 s`) (**O7**) increase seek snap latency and initial join wait.

---

## 11. CPU / GPU / RAM Impact

Grounded in the `[Measured]` local micro-benchmark (`testsrc2` 720p24, RTX 5060 Ti + Core Ultra 7 265KF):

- **Peak Encoder RAM (`PeakWorkingSet64`):**
  - `libx264_current`: **`45.0 MB`** (`33.83x`) — lowest RAM footprint, ideal for ultra-low-RAM systems.
  - `libx265_veryfast`: **`83.5 MB`** (`10.08x`) — strong RAM efficiency vs HW encoders.
  - `hevc_nvenc` 8-bit: **`289.3–342.0 MB`** (`13.31–14.37x`).
  - `hevc_nvenc` 10-bit (`p010le`): **`449.3 MB`** (`12.77x`) — **`+107–160 MB`** over 8-bit.
  - `av1_nvenc` 8-bit: **`342.7 MB`** (`10.86x`); 10-bit (`p010le`): **`457.8 MB`** (`11.26x`).
  - `libsvtav1`: **`245.6–310.4 MB`** (`12.49–20.05x`).
- **GPU Zero-Copy (**O15**):** Keeping decoded frames on GPU (`d3d11va` → `scale_d3d11`/`scale_cuda`) eliminates system-RAM copies and lowers host CPU utilization and laptop battery drain.
- **Smart Remux (**O8**):** Drops encode GPU/CPU load to near zero (`~1–3%` single-core demux/mux).
- **Viewer-Side Decode Cost (**O16**):** H.264 and HEVC enjoy near-universal hardware decode on post-2016 Windows GPUs. AV1 lacks hardware decode on pre-RTX 30 / pre-RX 6000 / pre-Intel 11th-gen laptops, falling back to `dav1d` software decode with significantly higher CPU/battery usage at 1080p60.

---

## 12. Implementation Complexity

| Tier | Optimizations | Exact Files Touched | Wire-Compat / Gate Notes |
|---|---|---|---|
| **Low** | **O1, O3, O4, O10, O13, O14** | `src-tauri/src/p2p.rs`, `stream_host.rs`, `stream_viewer.rs`, `crates/epilod-core/src/p2p_stream.rs` | Wire-compatible with existing peers; no new `SWARM_FLAG_*` needed. |
| **Low–Medium** | **O2, O6, O9** | `stream_host.rs`, `stream_viewer.rs`, `p2p_stream.rs` | **O2** adds a `host_striping` bit in `SwarmAdvert.flags` (backward-compatible default). |
| **Medium** | **O5, O7, O8, O11, O12, O15** | `stream_host.rs`, `stream_viewer.rs`, `crates/epilod-core/src/fmp4.rs`, `p2p_stream.rs` | **O11/O12** require capability negotiation for mixed-version rooms. **Must preserve `cargo check -p epilod-core --no-default-features` CI gate.** |
| **High** | **O16** (AV1 + `libx265` + viewer cap) | `stream_host.rs`, `stream_viewer.rs`, `p2p_stream.rs` | Must gate AV1 on viewer HW-decode/capability flag in `SwarmAdvert`. |
| **Very High** | Custom `libavcodec` / vendor SDK C-FFI | New Rust FFI crate + build pipeline | Deferred; requires full LGPL/GPL licensing review and cross-vendor SDK testing. |

---

## 13. Compatibility Risks

1. **NVIDIA Pascal / GTX 1650 (Turing TU117):** Lacks HEVC B-frame hardware support. `NvencQualityTier` probing must dynamically test `-bf 2` and `b_ref_mode middle` and fall back gracefully.
2. **Intel QSV & AMD AMF driver quirks:** Varying support for `p010le`, lookahead, B-frames, and rate-control flags across driver versions — must be validated on actual Intel/AMD hardware before enabling by default.
3. **`*_d3d12va` surface requirement:** Requires explicit `-init_hw_device d3d12va`, `-filter_hw_device`, and `hwupload` (`d3d12` pixel format only).
4. **AV1 viewer software decode (`dav1d`):** Older dual/quad-core laptops may drop frames or drain battery rapidly on 1080p AV1. **Mitigation:** negotiate AV1 strictly via a viewer capability flag (defaulting to HW-AV1 decode only, or 720p24 max for SW).
5. **Variable-`#EXTINF` HLS stability in `mpv v0.42.0`:** Must verify smooth seeks, A/V sync, and no stall on `EXT-X-TARGETDURATION` updates across varied GOP lengths (Experiment E2).
6. **MTU fragmentation (O12):** Increasing block payload to `1,350 B` risks IP fragmentation/blackholing on WireGuard (`1420 B`), PPPoE (`1492 B`), or IPv6 (`1280 B` min). **Mitigation:** active PMTUD probe with automatic fallback to `1,100–1,200 B`.
7. **Mixed-version rooms:** Older clients expect fixed 31-byte `Block` headers and fixed 3s durations; gate compact headers (**O11**), larger payloads (**O12**), `host_striping` (**O2**), and AV1 (**O16**) behind `SWARM_FLAG_*` bits.
8. **`epilod-core` `no-default-features` gate:** Any changes in `crates/epilod-core/src/{fmp4,p2p_stream}.rs` must compile with `--no-default-features`.

---

## 14. Recommended Technical Experiments

Execute in order before committing to major architectural or codec changes:

| ID | Experiment | Goal / Output | Gate For |
|---|---|---|---|
| **E1** | **Real-Movie BD-Rate Codec & Flag Benchmark** | 5 real clips × 6 matched bitrates (`±3%`) across `h264_nvenc`, `hevc_nvenc` (current vs tuned 8/10-bit), `av1_nvenc` (8/10-bit), `libx264`, `libx265`, `libsvtav1` using external VMAF (`vmaf_v0.6.1` + 10th-pct + NEG) + bundled `ssim`/`psnr`/`xpsnr`. | **O6, O16** |
| **E2** | **Variable-GOP Smart Remux `mpv` Stress Test** | Verify `seg_durations_override` + variable `#EXTINF` playback, rapid seeking, and A/V sync in `mpv v0.42.0` on MP4, MKV (EOF `Cues`), 10-bit HEVC, HDR10, and AV1 files. | **O7, O8** |
| **E3** | **GPU Zero-Copy Pipeline Benchmark** | Measure CPU%, encode speed, RAM, and wattage for `-hwaccel d3d11va -hwaccel_output_format d3d11` + `scale_d3d11`/`scale_cuda` vs current RAM-copy pipeline. | **O15** |
| **E4** | **Loopback Packet-Loss & Tight-ADSL Test** | Using `clumsy`/netem at `350k`/`750k` and `0%/2%/8%` loss, measure queue delay, stalls, and recovery with LEDBAT wire-byte fix (**O3**), FEC cap fix (**O4**), and metadata dup removal (**O10**). | **O3, O4, O10** |
| **E5** | **3-to-5 Peer Swarm Simulation** | Deterministic `epilod-core` harness + loopback peers quantifying `est_upload_kbps` fix (**O1**), `host_striping`-gated forwarding (**O2**), and sub-segment block availability signaling. | **O1, O2** |
| **E6** | **AV1 Viewer Decode Power/CPU Profiling** | Measure `dav1d` SW decode CPU%, dropped frames, and battery draw on non-HW-AV1 laptops at 720p24, 1080p24, and 1080p60. | **O16** |
| **E7** | **PMTUD Safe Payload Sweep** | Test `1,100`, `1,200`, and `1,350 B` block payloads across standard IPv4, IPv6, PPPoE, and WireGuard tunnels for zero fragmentation. | **O12** |

---

## 15. Prioritized Optimization Roadmap

### Phase P0 — Critical Bug Fixes *(Immediate; Zero Risk; Unlocks Correct Behavior)*
1. **O1 — Fix `est_upload_kbps` 120 ms clobber** (`p2p.rs:8160-8163`)
   - *Classification:* BW: enables `50–89%` swarm host offload | Quality: Improves | CPU/GPU: None | Complexity: Low | Risk: Very Low | Confidence: `[Calculated from code]` | Gate: E5.
2. **O2 — Gate proactive peer forwarding + `AudioOnly` check** (`stream_viewer.rs:1839-1887`)
   - *Classification:* BW: `-100% to -200%` dup flood | Quality: Improves | CPU/GPU: Lower | Complexity: Low–Med | Risk: Low | Confidence: `[Calculated from code]` | Gate: E5.
3. **O3 — Fix LEDBAT wire-byte accounting** (`stream_host.rs:2226, 2236, 2244...`)
   - *Classification:* BW: prevents `3.3–5.5%` oversend | Quality: Improves | CPU/GPU: None | Complexity: Low | Risk: Very Low | Confidence: `[Calculated from code]` | Gate: E4.
4. **O4 — Fix `MAX_FEC_GROUPS_PER_SEGMENT` cap** (`p2p_stream.rs:1647`)
   - *Classification:* BW: `0%` (protects existing FEC) | Quality: Improves | CPU/GPU: Negligible | Complexity: Low | Risk: Very Low | Confidence: `[Calculated from code]` | Gate: E4.

### Phase P1 — High-ROI Encoder & Smart Remux Wins *(Highest 1-Viewer & Quality Gains)*
5. **O6 — Constrained VBR + larger VBV + AQ + B-frames** (`stream_host.rs`)
   - *Classification:* BW: `-10% to -25%` `[hyp.]` | Quality: Improves strongly | CPU/GPU: Minimal | Complexity: Low–Med | Risk: Medium | Confidence: `[Estimate / Hypothesis]` | Gate: **E1**.
6. **O7 — Wire `duration_ms` → `seg_durations_override` (Variable-GOP + Scene-Cut)**
   - *Classification:* BW: `-5% to -15%` transcode `[hyp.]` | Quality: Improves strongly | CPU/GPU: Lower (Remux) | Complexity: Medium | Risk: Low–Med | Confidence: `[Calculated]`/`[Hyp.]` | Gate: **E2**.
7. **O8 — Expand Smart Remux (10-bit HEVC, HDR10/HLG, AV1/VP9, `ctts`, EOF `Cues`, WebM)**
   - *Classification:* BW: zero re-encode waste | Quality: Improves strongly | CPU/GPU: Massive savings | Complexity: Medium | Risk: Medium | Confidence: `[Calculated from code]` | Gate: **E2**.
8. **O5 — Fix `*_d3d12va` HW encoder probe** (`stream_host.rs:552, 1133-1134`)
   - *Classification:* BW: `0%` direct (enables HW HEVC) | Quality: Improves | CPU/GPU: Lower CPU | Complexity: Medium | Risk: Medium | Confidence: `[Measured]` | Gate: Local D3D12 test.
9. **O9 — Warm-Overlap Subprocess ABR handoff** (`stream_host.rs:5132-5337`)
   - *Classification:* BW: avoids wasted ABR encode work | Quality: Improves (no gap) | CPU/GPU: Brief 2× burst | Complexity: Low–Med | Risk: Low | Confidence: `[Measured]` | Gate: Loopback ABR test.

### Phase P2 — Protocol, Audio & Single-Viewer Polish *(Guaranteed Deterministic Savings)*
10. **O13 — Direct-mode control-plane trimming (`peers == 1`)**
    - *Classification:* BW: `-4.0 to -4.5 kbps` | Quality: Neutral | CPU/GPU: Lower | Complexity: Low | Risk: Very Low | Confidence: `[Calculated from code]`.
11. **O10 — Remove unconditional `InitChunk`/`SegmentMeta` 2× dup**
    - *Classification:* BW: `-0.5 kbps/peer` | Quality: Neutral | CPU/GPU: None | Complexity: Low | Risk: Very Low | Confidence: `[Calculated from code]` | Gate: E4.
12. **O14 — Adaptive Opus curve (`32k`/`48k`/`64k`) + audio stream copy**
    - *Classification:* BW: `-16 to -32 kbps` | Quality: Slight risk `<48k` | CPU/GPU: Lower | Complexity: Low | Risk: Very Low | Confidence: `[Calculated from code]`.
13. **O11 — Compact `Block` header (drop 16 B `session_id`)**
    - *Classification:* BW: `-1.35%` wire | Quality: Neutral | CPU/GPU: None | Complexity: Low | Risk: Medium (version gate) | Confidence: `[Calculated from code]`.
14. **O12 — PMTUD-gated `1,350 B` block payload**
    - *Classification:* BW: `-1.47%` wire | Quality: Neutral | CPU/GPU: Lower syscalls | Complexity: Medium | Risk: Medium (MTU) | Confidence: `[Calculated from code]` | Gate: **E7**.
15. **O15 — GPU zero-copy pipeline (`d3d11va` + `scale_d3d11`/`scale_cuda`)**
    - *Classification:* BW: `0%` wire | Quality: Neutral | CPU/GPU: Lower CPU/battery | Complexity: Medium | Risk: Medium | Confidence: `[Measured]` | Gate: **E3**.

### Phase P3 — Next-Gen Codec & Advanced Swarm/Adaptive Architecture *(Long-Term)*
16. **O16 — Capability-negotiated AV1 (`av1_nvenc`/`qsv`/`amf`) & `libx265` SW fallback**
    - *Classification:* BW: pending E1 (`-15% to -35%` `[hyp.]` vs H.264) | Quality: High at low kbps | CPU/GPU: High RAM / viewer SW risk | Complexity: High | Risk: High | Confidence: `[Cannot currently be determined]` | Gate: **E1, E6**.
17. **Sub-segment block-level swarm availability + extended 1-hop CGNAT relay**
    - *Classification:* BW: reduces partial-mesh host upload & pulls | Quality: Improves (lower latency) | CPU/GPU: Negligible | Complexity: High | Risk: Medium | Confidence: `[Estimate / Hypothesis]` | Gate: **E5**.
18. **Optional future evaluation: Custom `libavcodec` / vendor SDK C-FFI**
    - *Classification:* BW: enables intra-GOP steering | Quality: Improves slightly over O9 | CPU/GPU: Lower spawn overhead | Complexity: Very High | Risk: High (LGPL/crash isolation) | Confidence: `[Estimate / Hypothesis]` | Gate: Re-evaluate only if O6 + O7 + O9 leave measurable ABR deficits.

---

*End of Phase 2 Efficiency Research Report — strictly read-only investigation.*
