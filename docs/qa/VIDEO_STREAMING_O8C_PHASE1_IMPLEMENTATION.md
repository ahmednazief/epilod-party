# O8-C Phase 1 — Capability-Gated 8-bit SDR AV1 SmartRemux Implementation Report

- **Date:** 2026-12-31
- **Mode:** Local, uncommitted implementation strictly scoped to [stream_host.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs).
- **AV1 Default Status:** Remains **dormant opt-in** (un-gated `can_smart_remux` still rejects `"av1"`, `HevcNvenc` remains the default encoder, `CAP_VIEWER_AV1` stays `false` until verified by runtime probe).

## 1. Exact Changed Files & Implementation Details

Modified file: **`src-tauri/src/stream_host.rs`** only (zero changes to `fmp4.rs`, `stream_viewer.rs`, `p2p_stream.rs`, Worker, TURN, O16a, O9, or protocol formats).

1. **Capability-gated eligibility (`can_smart_remux_for_peers`):**
   - Permits `"av1"` SmartRemux **only** when:
     - `has_video == true`, `!is_dovi_p5 && !is_hdr10 && !is_hlg` (8-bit SDR only)
     - `pix_fmt == Some("yuv420p")`
     - container extension in `mp4|mkv|mov|m4v`
     - `total_bitrate_kbps` in `1..=target_kbps.saturating_add(120)`
     - `!direct_peers.is_empty()` (**fail-closed** on empty peer set)
     - `peer_caps.all_support_av1(direct_peers, now_ms, max_silent_ms)`
   - Delegates non-AV1 codecs (`hevc`, `h264`, etc.) verbatim to existing `can_smart_remux`.
   - Keeps un-gated `can_smart_remux` rejecting `"av1"` so `prewarm_next_episode` and callers without `PeerCapsRegistry` cannot accidentally start AV1 SmartRemux.
2. **Lifecycle wiring (`should_activate_av1_gate`):**
   - Returns `true` for `effective_encoder == StreamEncoderKind::Av1Nvenc` OR `matches!(mode, HostEncodeMode::SmartRemux) && video_codec == Some("av1")`.
   - Wired into `start_internal` right beside `self.is_var_gop_remux.store(...)`.
3. **AV1 SmartRemux fallback (`begin_av1_mode_fallback_transition` + `fallback_av1_to_hevc`):**
   - Supports both `StreamEncoderKind::Av1Nvenc` transcode and `HostEncodeMode::SmartRemux` with `video_codec == Some("av1")`.
   - Transitions AV1 SmartRemux → `HostEncodeMode::Transcode` (and swaps `Av1Nvenc` → `HevcNvenc` if applicable) via `seek_internal` (new epoch, `emit_init = true`).
   - Clears `session.remux_keyframes` and `session.remux_durations` on success so stale AV1 GOP metadata cannot leak into Transcode.
   - Rolls back `session.mode`, `session.fallback_encoder`, and `av1_fallback_state` on `seek_internal` failure.
   - Preserves `av1_session_gen` stale-generation protection.

## 2. Audio Compatibility Evidence

- Isolated bundled-FFmpeg smoke check (`%TEMP%\epilod_o8c_phase1\av1_plus_aac.fmp4`):
  - Muxed real `valorant_real_750k_av1_nvenc.mp4` + `96 kbps` AAC-LC (`48 kHz`) and stream-copied both video and audio into Epilod fMP4 (`-c:v copy -c:a copy -avoid_negative_ts make_zero -flags +global_header -f mp4 -movflags frag_keyframe+empty_moov+default_base_moof`).
  - Result: **`AV1_AAC_FMP4_RC=0`** (`video:937KiB audio:115KiB`, zero re-encode).
- Unit test verifies `build_ffmpeg_args` for AV1 SmartRemux emits `-c:v copy -c:a copy` and **never** emits `hevc_metadata`.

## 3. Tests & Exact Validation Results

- **Focused tests (10/10 PASS, `0.41s`):**
  `cargo test -p epilod-party --lib -- --nocapture o8c_phase1_ o16b_ can_smart_remux o9_abr_cold_start_tracker_ dual_tier_exit_hysteresis_ b3_2_`
  - Includes new `o8c_phase1_av1_smart_remux_capability_gate_and_fallback_work` covering: un-gated rejection, empty/unknown/stale/mixed-capability fail-closed, all-AV1 allow (`mp4`/`mkv`), rejection of `.webm`/10-bit/HDR10/HLG/DoVi/over-bitrate, `should_activate_av1_gate`, AV1 SmartRemux fallback claim & rollback info, non-AV1 rejection, and `build_ffmpeg_args` (no `hevc_metadata`, `-c:v copy -c:a copy`).
- **Full non-E2E `epilod-party` lib suite:**
  `cargo test -p epilod-party --lib -- --skip stream_e2e::`
  → **345 passed; 0 failed; 6 ignored** (`38.90s`).
- **`cargo check -p epilod-core -p epilod-party --tests`:** **`RC=0`** (only the 3 pre-existing dead-code warnings).
- **`git -c core.whitespace=cr-at-eol diff --check -- src-tauri/src/stream_host.rs`:** **`RC=0`**.

## 4. Remaining Limitations (P1 / P2)

- **P1 — Not yet wired into live `start_internal`:** Because `peer_caps` lives inside the P2P task (not directly on `StreamHostController`), `start_internal` does not yet call `can_smart_remux_for_peers` automatically — keeping AV1 SmartRemux safely dormant opt-in until a follow-up wires a `PeerCaps` snapshot into `start_p2p_stream`.
- **P1 — Single-PC live AV1 SmartRemux HLS E2E:** Not executed (no AV1 SmartRemux E2E scenario in `stream_e2e.rs` yet; `extract_remux_keyframes` on real AV1 MKV/MP4 also remains a follow-up test).
- **P2 — Deferred:** 10-bit SDR AV1 and HDR10/HLG AV1 (`av1_metadata` BSF).

## 5. Verdict

**`PASS WITH LIMITATIONS`** — all building blocks, fail-closed capability gating, `is_av1_active` wiring, `SmartRemux -> Transcode` fallback + rollback, AV1+AAC fMP4 smoke check, and unit/regression tests passed cleanly (`345/345`). AV1 remains safely dormant by default.
