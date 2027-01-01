# Epilod Party — O8 Strict Read-Only Implementation Readiness Audit

**Audit Type:** Strict Read-Only (no source/test/config edits; no Git mutations)
**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `d0f87d9790bceaa792476937a408530178bdedc1` (PR1 `d6b0f9d` → O7-A `c015964` → O7-B `b87501a` → O6-A v3 `d0f87d9`)

---

## 1. Exact O8 Scope & Intended Optimization

Expand **Smart Remux (`-c:v copy`)** eligibility so compatible movies bypass re-encoding entirely — achieving **0% generational quality loss** and massive host CPU/GPU/battery savings — without regressing weak-uplink playback, HDR color accuracy, or viewer compatibility:

1. **10-bit SDR HEVC (`yuv420p10le`)** pass-through.
2. **HDR10 / HLG** pass-through (keeping **Dolby Vision Profile 5 strictly excluded**).
3. **MKV EOF `Cues` tail-scan fallback** in pure Rust (`crates/epilod-core/src/fmp4.rs`) so multi-GB MKVs without a head `SeekHead -> Cues` entry can SmartRemux.
4. **WebM (`.webm`) / VP9** keyframe indexing + eligibility (capability-gated).
5. **AV1 (8-bit & 10-bit)** pass-through (capability-gated on viewer HW/SW decode).
6. **Optional hardening:** MP4 `ctts` awareness if non-zero edit-list offsets appear, and explicit `pin`/`tin`/`min` flags on CPU `zscale` fallback.

---

## 2. Current Implementation Status vs. Missing Components

| Component | Current Status at `d0f87d9` | Evidence | Gap |
| --- | --- | --- | --- |
| `can_smart_remux` container check | Allows only `mp4 \| mkv \| mov \| m4v` | `src-tauri/src/stream_host.rs:344–368` | Rejects `.webm` |
| `can_smart_remux` codec check | Allows only `h264 \| hevc` | `src-tauri/src/stream_host.rs:356–359` | Rejects `vp9` and `av1` |
| `can_smart_remux` pixel format check | Allows only `yuv420p \| nv12` | `src-tauri/src/stream_host.rs:360–363` | Rejects `yuv420p10le` (10-bit SDR/HDR) |
| `can_smart_remux` HDR check | Rejects `is_hdr10 \|\| is_hlg \|\| is_dovi_p5` | `src-tauri/src/stream_host.rs:345` | Rejects HDR10/HLG (`is_dovi_p5` must stay rejected) |
| `extract_remux_keyframes` | Maps `mp4\|mov\|m4v` and `mkv` only | `src-tauri/src/stream_host.rs:516–527` | Rejects `webm` |
| `extract_mkv_cues_times` | Reads only first **`256 KiB`** (`SeekHead -> Cues`) | `crates/epilod-core/src/fmp4.rs:851–992` | Fails on large MKVs with `Cues` at EOF and no head `SeekHead` |
| MP4 `ctts` parsing | Absent | `crates/epilod-core/src/fmp4.rs:558` | Phase 3 E2 passed `bframes_ctts.mp4` (`err=0.0s`); keep as follow-up unless real clips drift |
| Bitrate safety gate | `br > 0 && br <= target_kbps.saturating_add(120)` | `src-tauri/src/stream_host.rs:364–367` | **Keep unchanged** (protects `250k`/`700k` uplinks) |

---

## 3. Dependencies on PR1, O7-A, O7-B, and O6-A v3

- **PR1 (`d6b0f9d`):** Provides `PKT_PEER_CAPS` (`0x15`), `PKT_PEER_CAPS_RELAY` (`0x16`), `PeerCapsRegistry`, dynamic FEC cap (`64..=192`), and accurate LEDBAT accounting.
- **O7-A (`c015964`) & O7-B (`b87501a`):** Provide authenticated variable-GOP duration propagation (`[0.50s, 6.50s]`), late-join alignment (`+0.050` `-ss`), and live one-shot `SmartRemux -> Transcode` fallback.
- **O6-A v3 (`d0f87d9`):** Guarantees optimal NVENC fallback quality whenever O8 rejects a source or falls back on old/incapable peers.

---

## 4. Expected Impact (No Unverified Guarantees)

- **Quality:** **0% generational loss** for remux-eligible movies (exact source bitstream preserved).
- **Host CPU/GPU/Battery:** Large drop whenever a compatible 10-bit HEVC / HDR10 / VP9 / AV1 file avoids real-time transcoding.
- **Bandwidth:** Neutral-to-lower *when source bitrate fits* (`<= target_kbps + 120`); **zero forced bitrate increase** because `br <= target_kbps + 120` remains enforced.
- **Latency:** Slightly faster startup than transcode (no encoder init/lookahead).

---

## 5. Compatibility & Regressions / Rollback Strategy

- **Weak uplinks (`250k`, `ADSL-700k`):** Completely protected as long as `br <= target_kbps + 120` stays untouched.
- **ABR:** `SmartRemux -> Transcode` fallback (`compute_remux_handoff_secs`) already works cleanly with variable GOPs.
- **HDR / DoVi safety:**
  - `is_dovi_p5` **MUST remain rejected** (wrong colorspace without DV tone-mapping).
  - Phase 3 E2 verified `mpv.exe v0.42.0` plays `hevc_10bit`, `hdr10`, `hlg`, `av1_8bit`, `av1_10bit`, and `vp9.webm` with `0` errors.
  - Native HDR10/HLG pass-through preserves container tags; older non-HDR displays rely on `mpv` tone-mapping.
- **AV1/VP9 viewer risk:** Weak laptops without HW AV1 decode can drop frames under software `dav1d`. Therefore **AV1 (and ideally VP9) MUST be gated behind new `PKT_PEER_CAPS.cap_bits` flags** (reusing O7-B's exact per-peer hold + one-shot Transcode fallback pattern!).
- **Rollback strategy:** Purely additive gating in `can_smart_remux` + tail-scan fallback in `fmp4.rs`; rolling back simply flips the new eligibility branches off and falls back to O6-A v3 Transcode.

---

## 6. Recommended Phased Implementation (Minimal Changes)

### **O8-A (Recommended First — Zero Wire Break, Lowest Risk)**
1. **`crates/epilod-core/src/fmp4.rs`:** Add bounded MKV EOF `Cues` tail-scan fallback (e.g., last `512 KiB`–`1 MiB` scanning for EBML `Cues` ID `0x1C53BB6B` when head `SeekHead` misses it).
2. **`src-tauri/src/stream_host.rs` (`can_smart_remux`):** Allow 10-bit SDR HEVC (`pix_fmt` `yuv420p10le` / `p010le` when `!is_hdr10 && !is_hlg && !is_dovi_p5`), keeping `br <= target_kbps + 120` unchanged.
3. **Optional small safety add:** Unit-test `extract_mkv_cues_times` with a >`256 KiB` head gap forcing the EOF tail scan.

### **O8-B (Follow-up — HDR10/HLG Pass-Through)**
- Allow `is_hdr10 || is_hlg` (never `is_dovi_p5`) in `can_smart_remux` + verify `mpv` playback & tone-mapping + `SmartRemux -> Transcode` ABR fallback (`zscale` with explicit `pin=bt2020:tin=smpte2084:min=bt2020nc` and `hevc_metadata` BSF).

### **O8-C (Follow-up — Capability-Gated VP9 / AV1)**
- Add `CAP_VIEWER_VP9_REMUX` / `CAP_VIEWER_AV1_REMUX` to `PKT_PEER_CAPS.cap_bits` (`crates/epilod-core/src/p2p_stream.rs`), map `"webm"` in `extract_remux_keyframes`, and gate `vp9`/`av1` SmartRemux strictly on fresh viewer capability bits (same fail-closed fallback as O7-B).

---

## 7. Acceptance Criteria

| Layer | Check | Criteria |
| --- | --- | --- |
| **Unit (`epilod-core`)** | `extract_mkv_cues_times` EOF tail-scan | Finds valid `Cues` beyond `256 KiB` head window; rejects corrupt/missing `Cues` cleanly |
| **Unit (`stream_host`)** | `can_smart_remux` matrix | Accepts 8/10-bit SDR `h264`/`hevc` within `target_kbps + 120`; rejects `is_dovi_p5`, oversized bitrate, and ungated codecs |
| **Integration / E2E** | New live SmartRemux E2E for 10-bit HEVC (and EOF-`Cues` MKV) | `mode == "remux"`, `mpv` `file_loaded=1`, `decode_errs=0`, `eof_seen=true`, clean seek |
| **Regression Gate** | `stream_host`, `stream_viewer`, `epilod-core`, and **3 consecutive complete unfiltered `stream_e2e` batches** | **`30/30` (or `33/33` if 1 new E2E test is added)** with zero retries, filters, or relaxed assertions |

---

## 8. Final Recommendation

**GO on O8-A** (MKV EOF `Cues` tail-scan + 10-bit SDR HEVC SmartRemux — zero wire break, minimal surface, high real-movie hit-rate win).
Sequence: **O8-A → O8-B (HDR10/HLG) → O8-C (capability-gated VP9/AV1)**.
