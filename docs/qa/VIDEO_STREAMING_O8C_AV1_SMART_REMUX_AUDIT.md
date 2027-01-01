# O8-C — Capability-Gated AV1 SmartRemux Feasibility Audit

- **Date:** 2026-12-31
- **Mode:** STRICT READ-ONLY source audit (no source edits, no staging, no commits).
- **Baseline:** O16a/O16b dormant opt-in AV1 infrastructure present locally; `CAP_VIEWER_AV1` negotiated via `PeerCaps`; O9 closed (`NO-GO` for warm-overlap).

## 1. Executive Summary

AV1 SmartRemux is **technically feasible and low-risk in the container/Viewer layers**, because `epilod-core::fmp4` and `stream_viewer.rs` are already codec-agnostic ISO BMFF pipelines. However, **enabling `"av1"` in `can_smart_remux` alone is unsafe (P0)**: the existing `CAP_VIEWER_AV1` hold/fallback gate and `fallback_av1_to_hevc` assume `Av1Nvenc` transcode mode and would fail to protect non-AV1/unknown peers or transition an AV1 SmartRemux session to `HevcNvenc`/`H264Nvenc` transcode.

**Verdict: `CONDITIONAL GO`** — implement strictly as a small, **capability-gated, 8-bit SDR AV1 (`yuv420p`)** phase after proving FFmpeg `-c:v copy` `av01`/`av1C` fMP4 output and `extract_remux_keyframes` accuracy on real AV1 `.mp4` and `.mkv` fixtures.

## 2. Exact Source Locations & Call Paths

- **Eligibility:** [stream_host.rs:647-688](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs#L647-L688) (`can_smart_remux`) — rejects `is_dovi_p5`, conflicting `is_hdr10 && is_hlg`, extensions outside `mp4|mkv|mov|m4v`, codecs outside `h264|hevc`, incompatible `pix_fmt`, and `total_bitrate_kbps > target_kbps + 120`.
- **SmartRemux callers:** [stream_host.rs:6205](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs#L6205) (audio branch switch / restart), [stream_host.rs:7560](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs#L7560) (`start_p2p_stream`).
- **FFmpeg SmartRemux command builder:** [stream_host.rs:915-975](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs#L915-L975) — `-ss (aligned_start_secs + 0.050) -noaccurate_seek`, `-c:v copy`, optional `hevc_metadata` (guarded by `video_codec == "hevc"`), Opus/copy audio, `-avoid_negative_ts make_zero -flags +global_header`, `append_fmp4_or_tee_output`.
- **fMP4 parsing & `tfdt` shifting:** [fmp4.rs:92-435](file:///d:/My%20Projects/Applications/Epilod-Party/crates/epilod-core/src/fmp4.rs#L92-L435) (`Fmp4StreamSplitter`, `parse_init_track_timescales`, `shift_moof_tfdt_in_place`, `parse_moof_first_tfdt_secs`).
- **AV1 capability gate:** [stream_host.rs:3658-3695](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs#L3658-L3695) (`is_av1_active`, `peer_caps.supports_av1(p, now, 8_000)`, `4_500ms` unknown hold, `FallbackEncoderToHevc`).
- **AV1 fallback transition:** [stream_host.rs:7670-7722](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs#L7670-L7722) (`fallback_av1_to_hevc` -> `begin_av1_fallback_transition(session.encoder, &mut fb)` -> `seek_internal`).
- **Viewer capability probe & advertisement:** [stream_viewer.rs:1354-1360, 3970, 4119](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_viewer.rs#L1354-L1360) (`CAP_VIEWER_AV1`, real FFmpeg + mpv AV1 decode probe, default `false`).

## 3. Compatibility Matrix

| Source | Container | Bit Depth / Range | Safe for O8-C Scope 1? | Notes |
| :--- | :---: | :---: | :---: | :--- |
| **AV1 8-bit SDR (`yuv420p`)** | `.mp4` / `.m4v` | 8-bit SDR | **YES (after fixture proof)** | Primary target; verify `av01`/`av1C` & `stss` keyframes. |
| **AV1 8-bit SDR (`yuv420p`)** | `.mkv` | 8-bit SDR | **YES (after fixture proof)** | Verify MKV `Cues` & `-ss +0.050 -noaccurate_seek`. |
| **AV1 10-bit SDR (`yuv420p10le`)** | `.mp4` / `.mkv` | 10-bit SDR | **DEFER (Phase 2)** | Verify bundled mpv SW/HW decode + `av1C` profile/bitdepth. |
| **AV1 HDR10 / HLG** | `.mp4` / `.mkv` | 10-bit HDR | **NO (Phase 2+)** | `hevc_metadata` incompatible; requires `av1_metadata` BSF verification. |
| **AV1 DoVi / unsupported chroma / 4:2:2 / 4:4:4** | Any | Any | **NO (reject)** | Keep rejected; fall back to transcode. |
| **AV1 in `.webm` / `.avi` / other** | Other | Any | **NO (reject)** | Outside `mp4|mkv|mov|m4v` SmartRemux allowlist. |

## 4. Codec-Specific Assumptions Inventory

| Location | Assumption | Classification |
| :--- | :--- | :--- |
| `fmp4.rs` (`Fmp4StreamSplitter`, `parse_init_track_timescales`, `shift_moof_tfdt_in_place`, `parse_moof_first_tfdt_secs`) | ISO BMFF box headers only (`moov`/`moof`/`traf`/`tfdt`/`mdat`) | **Generic and reusable** |
| `stream_host.rs:924-938, 965-971` | `-c:v copy`, `-flags +global_header`, `-avoid_negative_ts make_zero` | **Generic and reusable** |
| `stream_host.rs:941-955` | `hevc_metadata` BSF (already gated on `video_codec == "hevc"`) | **Generic-safe (skipped for AV1)** |
| `stream_host.rs:665-680` (`can_smart_remux`) | `matches!(codec, "h264" \| "hevc")` | **Requires AV1 extension** |
| `stream_host.rs:3658-3695` (`is_av1_active` gate) | Assumes `Av1Nvenc` transcode session | **Requires AV1 SmartRemux wiring** |
| `stream_host.rs:7670-7722` (`fallback_av1_to_hevc`) | `begin_av1_fallback_transition(session.encoder, &mut fb)` checks `Av1Nvenc` | **Incompatible with SmartRemux mode — must extend** |
| `stream_host.rs:337-345` (`codec_tag_for_encoder`) | Already returns `"av01"` for `Av1Nvenc` | **Generic and reusable** |
| `stream_host.rs:983` | D3D11VA decode allowlist already includes `"av1"` | **Generic and reusable** |
| `stream_viewer.rs` | Local HLS server serves FFmpeg `init.mp4` + `.m4s` verbatim | **Generic and reusable** |

## 5. Mixed-Capability Safety Analysis

- **Required fail-closed rule:** AV1 SmartRemux may only start when **every** connected peer has a fresh `CAP_VIEWER_AV1` advertisement (same fail-closed policy as `Av1Nvenc`).
- **Mid-session join of non-AV1 / unknown / stale peer:**
  - Must hold only the unverified peer (`av1_blocked_peers`, up to `4_500ms` for unknown/stale, immediate for explicit non-AV1).
  - Must trigger a **one-shot new-epoch fallback from `SmartRemux(AV1)` → `Transcode(HevcNvenc/H264Nvenc)`** with fresh `init.mp4` (`emit_init = true`).
- **Existing HEVC/H.264 paths:** Completely unchanged when `media.video_codec != "av1"`.
- **Late joiners:** Receive current epoch's `init.mp4` (`av01`/`av1C`) + opening `SegmentMeta`, provided `CAP_VIEWER_AV1` is present.

## 6. Blockers & Risks Ranked P0–P2

- **P0 — `fallback_av1_to_hevc` does not switch `HostEncodeMode::SmartRemux` → `Transcode`:** Currently only swaps `fallback_encoder` when `session.encoder == Av1Nvenc`.
- **P0 — `is_av1_active` is not wired for AV1 SmartRemux startup/exit:** Without wiring it (and gating `start_p2p_stream` on `all_support_av1`), non-AV1 Viewers would receive unplayable `av01` fragments.
- **P1 — Unverified FFmpeg `-c:v copy` `av01`/`av1C` fMP4 output & `extract_remux_keyframes` on real AV1 MKV/MP4 fixtures:** Must be proven empirically before production wiring.
- **P1 — HDR10/HLG metadata preservation:** Requires `av1_metadata` BSF testing; keep deferred from Phase 1.
- **P2 — Variable-GOP AV1 sources:** Must satisfy existing O7-B `VAR_GOP_MIN_SEG_SECS` (`0.50s`) / `VAR_GOP_MAX_SEG_SECS` (`6.50s`) + `CAP_VIEWER_DYNAMIC_DURATIONS` gating.

## 7. Required Implementation Phases

1. **Phase 0 (Smoke proof):** Real AV1 8-bit SDR `.mp4` and `.mkv` `-c:v copy` into exact Epilod fMP4 args -> `ffprobe` (`av1`/`av01`/`av1C`/`yuv420p`) + `extract_remux_keyframes` + bundled `mpv` seek/EOF.
2. **Phase 1 (Minimal safe scope):**
   - Extend `can_smart_remux` via capability-gated parameter/helper for **8-bit SDR AV1 (`yuv420p`) only** in `.mp4`/`.mkv`/`.mov`/`.m4v`.
   - Set `is_av1_active = true` on AV1 SmartRemux startup and clear it on stop/fallback/epoch exit.
   - Extend `fallback_av1_to_hevc` to transition `HostEncodeMode::SmartRemux(av1)` → `HostEncodeMode::Transcode(HevcNvenc/H264Nvenc)` in a new epoch (`emit_init = true`).
   - Add deterministic unit tests and one single-PC live E2E test (AV1 SmartRemux + non-AV1 peer fallback).
3. **Phase 2 (Deferred):** 10-bit SDR AV1 and HDR10/HLG `av1_metadata` BSF.

## 8. Deterministic Test Plan

- `can_smart_remux` accepts 8-bit SDR AV1 only when all peers support `CAP_VIEWER_AV1`; rejects 10-bit, HDR10/HLG, DoVi, `.webm`, and over-bitrate AV1 in Phase 1.
- `build_ffmpeg_args` for AV1 SmartRemux emits `-c:v copy` and **never** emits `hevc_metadata`.
- `fallback_av1_to_hevc` transitions AV1 SmartRemux → Transcode with fresh epoch, `init.mp4`, and `is_av1_active == false`.
- Mixed-capability peer-caps test: non-AV1/unknown peer is held and triggers fallback; never receives `av01` segments.
- Single-PC live `mpv` test (when real AV1 fixture exists): start → seek → EOF with `0` decode errors.

## 9. Smallest Safe Implementation Scope

- `src-tauri/src/stream_host.rs` only (`can_smart_remux` / capability-aware wrapper, `start_p2p_stream` `is_av1_active` wiring, `fallback_av1_to_hevc` SmartRemux→Transcode branch, unit tests).
- **Zero** changes to `epilod-core::fmp4`, `stream_viewer.rs`, `PeerCaps`, wire format, Worker, O16a/O16b defaults, or O9.

## 10. Final Recommendation

**`CONDITIONAL GO`** — worth implementing **only** as Phase 1 (**8-bit SDR AV1 `.mp4`/`.mkv`**, strictly gated on `CAP_VIEWER_AV1` with the `SmartRemux -> Transcode` fallback wired) **after** Phase 0 proves FFmpeg `-c:v copy` produces valid `av01`/`av1C` fMP4 + accurate keyframe extraction on real AV1 source fixtures. Keeps AV1 dormant for non-AV1 Viewers and delivers zero-CPU/GPU-encode streaming for AV1-capable rooms.
