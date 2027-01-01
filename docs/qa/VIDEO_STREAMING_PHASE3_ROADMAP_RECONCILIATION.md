# Epilod Party — Phase 3 Video Streaming Roadmap Reconciliation Audit

**Audit Type:** Strict Read-Only Reconciliation (no source/test/config/existing-doc modifications; no Git mutations)
**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `b87501a801ec5cdda998f20fcdc461ba8112a3d9`

## Verified Recent Commit History

| Commit | Subject | Verified Scope |
| --- | --- | --- |
| `b87501a801ec5cdda998f20fcdc461ba8112a3d9` | `feat(stream): O7-B variable-GOP SmartRemux capability gating, late-join alignment, and timestamp fix` | `CAP_VIEWER_DYNAMIC_DURATIONS` (`1 << 0`), `CloudStreamInfo` alignment fields (`RoomDO` + frontend + Tauri), per-peer hold (`O7B-F2`), `active_max_height` (`O7B-F1`), `+0.050` `-ss` fix, `initial_tfdt_offset` guard, `var_gop_startup_grace`, `30/30` unfiltered `stream_e2e` |
| `c015964b92142295079be8447fdda04c10a41995` | `feat(stream): PR2 O7-A propagate authenticated variable segment durations and live mpv E2E` | Authenticated `duration_ms` propagation, bounded duration map + folded-prefix watermark, late-below-watermark rejection, `lower_epoch_start_seg` sync, live mpv var-GOP EOF E2E |
| `d6b0f9d30c0827e6f42a10b9e1b40b9d6a6dc653` | `fix(stream): PR1 transport correctness, swarm PeerCaps, per-block NACK, and ABR handoff` | O1 (`measured_upload_kbps`), O2 (`PeerCaps` + `STATE_HOST_STAR_UNICAST`/`STATE_VIEWER_AUDIO_ONLY`), O3 (LEDBAT IPv4/IPv6 wire-byte accounting), O4 (dynamic FEC group cap `64..=192`), `BlockNackTracker`, `compute_abr_handoff_seg` |

---

## 1. Complete Phase 3 Workstream Status Table (O1–O16)

| ID | Workstream | Status | Verified Code / Commit Evidence | Remaining Gap |
| --- | --- | --- | --- | --- |
| **O1** | Separate `stream.measured_upload_kbps` from `voice.est_upload_kbps` | **COMPLETE** | `src-tauri/src/p2p.rs:154–228` (`set_measured_upload_kbps`, `clear_measured_upload_kbps`, `measured_upload_kbps`); commit `d6b0f9d` | None |
| **O2** | Swarm forwarding gate + `AudioOnly` filtering + `PKT_PEER_CAPS` | **COMPLETE** (partial-mesh 2-hop deferred) | `crates/epilod-core/src/p2p_stream.rs:99–152` (`PKT_PEER_CAPS = 0x15`, `PKT_PEER_CAPS_RELAY = 0x16`, `STATE_HOST_STAR_UNICAST`, `STATE_VIEWER_AUDIO_ONLY`); commit `d6b0f9d` | 2-hop/degree-aware partial-mesh tree remains P3 long-term |
| **O3** | Accurate LEDBAT IPv4/IPv6 wire-byte accounting | **COMPLETE** | Committed in `d6b0f9d` (`PR1` post-verification + `21/21` and `30/30` E2E) | Loss-vs-congestion LEDBAT separation remains P3 |
| **O4** | Bounded dynamic FEC group limit (`64..=192`) | **COMPLETE** | `crates/epilod-core/src/p2p_stream.rs:1914–1923` (`MAX_FEC_GROUPS_PER_SEGMENT_MIN = 64`, `MAX = 192`); commit `d6b0f9d` | None |
| **O5** | Fix `hevc_d3d12va` dead-code HW encoder probe | **BLOCKED** | Enum exists (`stream_host.rs:217–253, 857, 1388–1392`); Phase 3 E7 proved both `nv12` (`Invalid argument`) and `hwupload` (`-22`) fail on RTX 5060 Ti / FFmpeg `N-128766` | Upstream FFmpeg / driver fix required — **SKIP for now** |
| **O6** | Constrained VBR + larger VBV + **NO-AQ** + B-frames (HW-probed) + lookahead 32 | **NOT STARTED** | `stream_host.rs:531–539` still uses `maxrate 1.04–1.08×`, `bufsize 0.55–0.70×`; `stream_host.rs:744–826` **still passes `-spatial-aq 1`** (and `-aq-strength 8` on `HqMultipass`), `-rc-lookahead 20`, `-no-scenecut 1`; line `731` omits `-bf 2` | **Highest verified ROI.** Remove blind `-spatial-aq 1` (proven `-0.75` to `-4.47` VMAF regression in E3), tune VBV, probe TU117/Pascal `-bf 2` + `b_ref middle`, raise lookahead |
| **O7** | Variable-GOP duration propagation (`O7-A`) + SmartRemux widening (`O7-B`) | **COMPLETE** (SmartRemux path) | `c015964` (`O7-A`) + `b87501a` (`O7-B`: `VAR_GOP_MIN_SEG_SECS=0.50`, `VAR_GOP_MAX_SEG_SECS=6.50`, `CAP_VIEWER_DYNAMIC_DURATIONS`, aligned late join, `+0.050` `-ss` fix); `30/30` unfiltered `stream_e2e` | Transcode scenecut adaptive GOP (`-no-scenecut 1` removed) naturally pairs with **O6** |
| **O8** | Expand Smart Remux (10-bit HEVC, HDR10/HLG, AV1/VP9, `ctts`, EOF `Cues`) | **NOT STARTED** | `stream_host.rs:341–365` (`can_smart_remux`) still rejects `is_hdr10 \|\| is_hlg \|\| is_dovi_p5`, non-`h264`/`hevc`, non-`yuv420p`/`nv12`; `zscale` (`line 688`) prepends `setparams` but lacks `pin=bt2020:tin=smpte2084:min=bt2020nc` | Needs capability gating (`PKT_PEER_CAPS`) for AV1/VP9/10-bit HDR10 pass-through + `hevc_metadata` BSF |
| **O9** | Warm-overlap subprocess ABR handoff | **NOT STARTED** | `adapt_bitrate_in_place_with_actor` replaces FFmpeg sequentially without overlapping spawn | Low–med risk UX polish; minor wire savings |
| **O10** | Remove unconditional `InitChunk` / `SegmentMeta` 2× duplication | **PARTIALLY COMPLETE** | `SegmentMeta` 2× dup is already gated to first meta per peer per epoch via `epoch_first_meta_sent_to` (`stream_host.rs:2350, 2375–2378, 2770, 2795–2798`); **`InitChunk` is still sent 2× unconditionally** (`lines 2369–2370, 2789–2790`) | Only `-0.5 kbps/peer` + `-2–4 KB/epoch` remaining; trivial follow-up |
| **O11** | Compact `Block` header (drop 16 B `session_id`) | **NOT STARTED** | `STREAM_PKT_BLOCK_HEADER_BYTES = 31` (`crates/epilod-core/src/p2p_stream.rs:24`) | Unblocked by `PKT_PEER_CAPS` (`0x15`), **only `-1.35%` wire savings**, requires version/capability negotiation + mixed-peer fallback |
| **O12** | PMTUD-gated `1,350 B` block payload | **NOT STARTED** | `STREAM_BLOCK_PAYLOAD_BYTES = 1100` (`crates/epilod-core/src/p2p_stream.rs:13`) | Unblocked by `PKT_PEER_CAPS` (`0x15`), **only `-1.47%` wire savings**, medium IPv6/VPN/PPPoE MTU blackhole risk |
| **O13** | Direct-mode control-plane trimming (`peers == 1`) | **NEEDS VERIFICATION / NOT STARTED** | No direct-mode control-plane trimming commit found in `d6b0f9d..b87501a` | `-4.0 to -4.5 kbps`, zero wire break; easy bundle with O10 |
| **O14** | Adaptive Opus curve (`24k/36k/48k/64k`) + audio copy | **PARTIALLY COMPLETE** | `append_opus_audio_args` (`stream_host.rs:943–972`) already scales `24k` (`<=150k`), `36k` (`<=220k`), `48k` (`<=450k`), `64k` (`>450k`) | Only audio pass-through / optional `32k` tuning remains |
| **O15** | GPU zero-copy pipeline (`cuda + scale_cuda` on NVIDIA) | **NOT STARTED** | `stream_host.rs` has no `scale_cuda` / `scale_d3d11` path; Phase 3 E7 refuted `d3d11va + scale_d3d11` (`Invalid argument`) | `0%` wire savings; `+13.5%` encode speed, `+166 MB` RAM |
| **O16** | Capability-negotiated AV1 HW (`av1_nvenc`/`qsv`/`amf`) + `libx265` SW fallback | **NOT STARTED** | `StreamEncoderKind` (`stream_host.rs:217–253`) contains no AV1 or `libx265` / `libsvtav1` variants | Split into **O16a** (`libx265` SW fallback, no wire break) and **O16b** (AV1, requires `PKT_PEER_CAPS` bit + viewer HW/dav1d probe) |

---

## 2. What PR1, O7-A, and O7-B Unlocked

1. **`PKT_PEER_CAPS` (`0x15`) + `PKT_PEER_CAPS_RELAY` (`0x16`) + `CAP_VIEWER_DYNAMIC_DURATIONS` (`1 << 0`):**
   We now have an authenticated, fail-closed, per-peer capability negotiation channel with live fallback and per-peer hold (`O7B-F2`). This **unblocks** every future capability-gated feature: **O8** (10-bit/HDR/AV1/VP9 remux), **O11** (compact header), **O12** (larger PMTUD payload), and **O16b** (AV1).
2. **Authenticated variable segment duration timeline (`O7-A` + `O7-B`):**
   `StreamViewerBuffer` and `StreamHostController` now handle variable GOP lengths `[0.50s, 6.50s]` end-to-end with exact keyframe alignment and EOF accuracy. This directly **unblocks O6's scene-cut adaptive GOP** (removing `-no-scenecut 1` on variable-GOP-capable sessions) without drifting viewer playlists!
3. **Accurate transport foundation (`O1–O4`):**
   LEDBAT delay accounting is clean, FEC covers high-bitrate segments up to `192` groups, and upload estimates are isolated from voice. Any bandwidth saved by **O6 / O8 / O16** immediately translates into lower real upload/download and smoother playback.

---

## 3. Dependency Graph

```mermaid
flowchart LR
    PR1["PR1: O1-O4 + PKT_PEER_CAPS (DONE)"] --> O7A["O7-A: Viewer Var-GOP (DONE)"]
    O7A --> O7B["O7-B: Host Var-GOP + Cap Gate (DONE)"]
    O7B --> O6["O6: NO-AQ NVENC + VBV + Scenecut"]
    O7B --> O8["O8: Expand Smart Remux"]
    PR1 --> O10_O13["O10 (InitChunk) + O13 (Direct Ctrl)"]
    PR1 --> O11["O11: Compact Block Header"]
    PR1 --> O12["O12: PMTUD 1350B Payload"]
    PR1 --> O16b["O16b: Cap-Gated AV1"]
    O6 --> O16a["O16a: libx265 SW Fallback"]
    O6 --> O9["O9: Warm-Overlap ABR"]
    O6 --> O15["O15: CUDA Zero-Copy"]
```

---

## 4. Ordering Trade-Offs (O9–O16, O6, O8)

| Workstream | Verified Wire Savings | Risk | Why Now or Later |
| --- | --- | --- | --- |
| **O6 (NO-AQ + VBV + B-frames + scenecut)** | **`-16.89%` incremental HEVC / `-21.02%` H.264 BD-Rate** (fixes active `-spatial-aq 1` regression) | Low–Med (probe `-bf 2` on older GPUs) | **Best ROI by >10×.** Zero wire break, unblocked by O7-B, immediately improves quality per MB for every transcoded stream. |
| **O8 (Expand Smart Remux)** | **0% generational loss**; huge host CPU/GPU drop | Medium (HDR/AV1/10-bit decode compatibility) | Second-highest ROI for remuxable movies; should follow O6 while preserving `can_smart_remux` safety. |
| **O16a (`libx265` SW fallback)** | **~`-20%` vs `libx264`** (`libx264` measured `+24.81%` worse) | Low–Med (CPU/RAM gate) | Strong win for GPU-less hosts; clean follow-up after O6. |
| **O10 + O13 (+ O14 polish)** | `-4.5 to -5.0 kbps` + `-2–4 KB/epoch` | Very Low | Tiny, safe, zero wire break; easy to batch into a small protocol-polish PR. |
| **O11 (Compact `Block` header)** | **`-1.35%`** | Medium (wire format + mixed-peer test) | Low ROI relative to protocol risk; **do NOT prioritize ahead of O6/O8**. |
| **O12 (PMTUD `1,350 B`)** | **`-1.47%`** | Medium (IPv6 / VPN / PPPoE blackholes) | Low ROI relative to MTU regression risk; **definitely NOT next**. |
| **O9 (Warm-overlap ABR)** | `0%` steady-state | Low–Med (brief 2× encode burst) | UX polish only; better after O6 fixes encoder parameters. |
| **O15 (CUDA zero-copy)** | `0%` wire | Medium (driver matrix, `+166 MB` RAM) | Battery/CPU optimization only; orthogonal to bandwidth. |
| **O16b (AV1 HW / `libsvtav1`)** | High at low kbps (if tuned) | High (HW decode coverage, RAM) | Best as final next-gen PR once O6/O8/O10+O13 are shipped. |
| **O5 (`hevc_d3d12va`)** | N/A | Broken upstream | **SKIP / defer** until FFmpeg/driver supports D3D12 upload. |

---

## 5. Recommended Execution Order

1. **NEXT — O6: Encoder Tuning (NO-AQ NVENC + VBV + HW-probed B-frames + Lookahead/Scenecut)** *(plus `zscale` explicit input params fix if kept minimal)*
2. **O8:** Smart Remux expansion (10-bit HEVC, HDR10/HLG with `hevc_metadata` BSF, AV1/VP9 capability-gated, EOF `Cues`)
3. **O10 (remaining `InitChunk` 2×) + O13 (direct-mode control trimming)** — low-risk protocol polish
4. **O16a:** `libx265` SW fallback for high-RAM hosts without HW HEVC
5. **O11 (compact header) + O12 (PMTUD-gated `1,350 B`)** — only after real-world ROI justifies wire changes
6. **O9 (warm-overlap ABR) & O15 (`cuda + scale_cuda` zero-copy)** — latency/CPU/battery polish
7. **O16b (capability-negotiated AV1)** — final next-gen codec tier
8. **O5 (`hevc_d3d12va`)** — **skip** (blocked upstream)

---

## 6. Recommended Next Workstream: **O6 (NO-AQ NVENC Rate-Control & VBV Tuning)**

### Why O6 and NOT O12
- `stream_host.rs:746–826` is **currently shipping `-spatial-aq 1`** in production, which Phase 3 Experiment 3 empirically measured as **hurting VMAF by `-0.75` to `-4.47` and regressing bitrate by `-4.37%` to `-13.51%`**.
- **O6** delivers **`-16.89%` to `-21.02%` BD-Rate** with **zero wire-protocol break**, vs **O12's `-1.47%`** with VPN/IPv6 MTU blackhole risk.
- **O7-B** just landed the variable-GOP capability gate and exact viewer timeline that makes scene-cut adaptive GOP safe for compatible peers.

### Exact Acceptance Criteria for O6
1. Remove blind `-spatial-aq 1` (and `-aq-strength 8`) from NVENC args in `build_ffmpeg_args` where Phase 3 E3 proved regressions; update affected unit tests.
2. Widen VBV (`maxrate` / `bufsize`) conservatively within LEDBAT/weak-uplink guardrails so `quarter_mbps_250k`, `mixed_speed`, `dual_tier`, and `ADSL-700k` do not regress.
3. Gate `-bf 2` / `-b_ref_mode middle` behind runtime/GPU probe (preserving Pascal/GTX 1650 safety documented at `stream_host.rs:731`).
4. Gate scenecut variable GOP (`-no-scenecut 0`) behind `CAP_VIEWER_DYNAMIC_DURATIONS` (keeping `-no-scenecut 1` for legacy peers / fixed-grid transcode).
5. Preserve `stream_host::tests`, `stream_viewer::tests`, and pass **3 consecutive complete, unfiltered `stream_e2e` batches (`30/30`)**.
6. Measure before/after quality-per-MB (VMAF/SSIM) and achieved bitrate on the Phase 3 benchmark clips confirming positive gain.

---

## 7. Final Recommendation

**GO on O6 (NO-AQ NVENC Rate-Control, VBV, and Scenecut Tuning).**
Do **NOT** start O12 next.
