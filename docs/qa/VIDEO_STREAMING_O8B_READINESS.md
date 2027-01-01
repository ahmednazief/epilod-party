# Epilod Party — O8-B Strict Read-Only Implementation Readiness Audit

**Audit Type:** Strict Read-Only (no source/test/config edits; no Git mutations)
**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `b82063c362a8f40e01d59c2d72d52cb4b8af201e`

---

## 1. Exact O8-B Scope

Enable safe **HDR10** and **HLG** `HEVC` 10-bit `SmartRemux` (`-c:v copy`) pass-through with guaranteed color-space VUI signaling via `-bsf:v hevc_metadata`, while:
1. Keeping **Dolby Vision Profile 5 (`is_dovi_p5`) strictly rejected** (always Transcode tone-map).
2. Hardening the CPU `zscale` fallback with explicit `pin=bt2020:tin={hdr_trc}:min=bt2020nc` parameters.
3. Preserving all O8-A (`10-bit SDR HEVC`), O7-B (variable-GOP capability gate + late-join alignment), O6-A v3 (NVENC), and weak-uplink (`br <= target_kbps.saturating_add(120)`) invariants.

---

## 2. Current State at `b82063c` & Empirical Probe Results

| Area | Current Implementation | Verified Finding |
| --- | --- | --- |
| `can_smart_remux` (`stream_host.rs:344–375`) | Rejects `is_hdr10 \|\| is_hlg \|\| is_dovi_p5` (`line 345`); allows `hevc` + `yuv420p/nv12/yuv420p10le/p010le` (O8-A) | Minimal change: allow `(is_hdr10 \|\| is_hlg) && !is_dovi_p5` **only** when `codec == "hevc"` and `pix_fmt` is 10-bit (`yuv420p10le` / `p010le`) |
| `SmartRemux` `-bsf:v hevc_metadata` (`stream_host.rs:592–640`) | No `hevc_metadata` BSF emitted today | Bundled `ffmpeg.exe` **has `hevc_metadata`** (verified via `-bsfs`). Emitting `colour_primaries=9:transfer_characteristics=16:matrix_coefficients=9` (HDR10) or `transfer_characteristics=18` (HLG) guarantees correct BT.2020/PQ/HLG VUI even for sources missing SPS tags (as seen in Phase 3 E2 with `hevc_nvenc`) |
| CPU `zscale` fallback (`stream_host.rs:700–707`) | Uses `setparams=...` then `zscale=t=linear:npl=100,...` without explicit `pin`/`tin`/`min` | Adding `pin=bt2020:tin={hdr_trc}:min=bt2020nc` defensively hardens fallback tone-mapping |
| `has_hdr` signaling (`stream_host.rs:5457, 6521, 6526`) | Already computes `media.is_hdr10 \|\| media.is_hlg \|\| media.is_dovi_p5` for **both** `SmartRemux` and `Transcode` | Already wired end-to-end |
| HDR10 remux + `mpv` probe (bundled `ffmpeg.exe` + `mpv.exe`) | Tested real `libx265` HDR10 (`bt2020 / smpte2084 / bt2020nc`) MKV → fMP4 | `GEN_HDR10_RC=0`, `RAW COPY RC=0`, **`BSF COPY RC=0`** (`color_space=bt2020nc, color_transfer=smpte2084, color_primaries=bt2020`), **`MPV_HDR10_BSF_RC=0`** (`VO: [null] 640x360 yuv420p10`, EOF) |

*(Honest limitation: `--vo=null` verifies decode, pixel format, and EOF, not visual tone-mapping appearance on an SDR display via `gpu-next`. Real-display visual verification is recommended when practical.)*

---

## 3. Formats That MUST Remain on Transcode

- **Dolby Vision Profile 5 (`is_dovi_p5`):** strictly rejected (no non-DV tone-map fallback without re-encode).
- **8-bit HDR / H.264 HDR:** reject (only 10-bit `hevc` is eligible for O8-B).
- **Ambiguous / conflicting tags (`is_hdr10 && is_hlg`)**: conservatively reject or keep on Transcode.
- **High-bitrate HDR sources (`total_bitrate_kbps > target_kbps + 120`):** rejected by existing unchanged bitrate gate (protects `250k` and `ADSL-700k` uplinks).
- **VP9 / AV1 / `.webm`:** deferred to **O8-C** (capability-gated).

---

## 4. Interaction with O8-A, O7-B, O6-A v3, and ABR

- **O8-A:** Cleanly extends `can_smart_remux`'s existing 10-bit `hevc` branch without altering SDR behavior or MKV `Cues` tail scanning.
- **O7-B:** If an old viewer (`cap_bits == 0`) joins a wide-GOP HDR10 `SmartRemux` stream, existing one-shot `SmartRemux -> Transcode` fallback routes into the existing HDR tone-map Transcode pipeline (`libplacebo` → hardened `zscale` → bypass).
- **O6-A v3:** Completely untouched; fallback Transcode continues using O6-A v3 NVENC rules.
- **Weak uplinks (`250k`, `ADSL-700k`):** Unchanged (`br <= target_kbps.saturating_add(120)` untouched).

---

## 5. Exact Files & Minimal Implementation Sequence

Only **`src-tauri/src/stream_host.rs`** needs edits (zero wire-protocol changes, zero Worker/frontend changes):

1. **`can_smart_remux` (`lines 344–375`):**
   - Keep `if !media.has_video || media.is_dovi_p5 { return false; }`.
   - Allow `is_hdr10 || is_hlg` (excluding `is_hdr10 && is_hlg`) **only** when `codec == "hevc"` and `matches!(pix, "yuv420p10le" | "p010le")`.
2. **`build_ffmpeg_args` `SmartRemux` arm (`lines 618–620`):**
   - When `spec.media.is_hdr10 && !spec.media.is_hlg`, append `-bsf:v hevc_metadata=colour_primaries=9:transfer_characteristics=16:matrix_coefficients=9`.
   - When `spec.media.is_hlg && !spec.media.is_hdr10`, append `-bsf:v hevc_metadata=colour_primaries=9:transfer_characteristics=18:matrix_coefficients=9`.
3. **`build_ffmpeg_args` CPU `zscale` fallback (`line 706`):**
   - Add explicit `pin=bt2020:tin={hdr_trc}:min=bt2020nc:` to the first `zscale` filter.
4. **Tests in `src-tauri/src/stream_host.rs`:**
   - Extend `can_smart_remux` matrix for HDR10/HLG 10-bit HEVC accept, HDR10+HLG conflict reject, H.264 HDR reject, 8-bit HDR reject, and DoVi-P5 strict reject.
   - Verify `build_ffmpeg_args` emits the exact `hevc_metadata` BSF for HDR10 (`16`) and HLG (`18`) in `SmartRemux`, omits it for SDR, and emits explicit `pin`/`tin`/`min` in CPU `zscale`.
   - Run real bundled FFmpeg HDR10 & HLG `SmartRemux` → `ffprobe` VUI tag verification + `mpv` playback test.

---

## 6. Acceptance Criteria

1. Unit tests pass for `can_smart_remux`, `hevc_metadata` BSF args, and `zscale` `pin`/`tin`/`min` args (`stream_host::tests`).
2. Real FFmpeg HDR10 & HLG stream-copy into fMP4 preserves `color_primaries=bt2020`, `color_space=bt2020nc`, and `color_transfer=smpte2084` / `arib-std-b67` with `RC=0` and clean `mpv` EOF playback (`decode_errs=0`).
3. `is_dovi_p5`, 8-bit HDR, H.264 HDR, and `br > target_kbps + 120` remain strictly rejected.
4. Existing `epilod-core::fmp4` and `stream_host::tests` remain green, and complete unfiltered `stream_e2e` shows zero O8-B regressions.

---

## 7. Final Recommendation

**GO on O8-B** — single-file (`src-tauri/src/stream_host.rs`), zero wire-protocol break, empirically verified `hevc_metadata` BSF availability and HDR10 fMP4/`mpv` compatibility.
