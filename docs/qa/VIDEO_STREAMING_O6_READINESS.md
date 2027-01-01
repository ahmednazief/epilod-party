# Epilod Party — O6 Strict Read-Only Implementation Readiness Audit

**Audit Type:** Strict Read-Only (no source/test/config/existing-doc modifications; no Git mutations)
**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `b87501a801ec5cdda998f20fcdc461ba8112a3d9`

---

## 1. Current Encoder Settings vs. Phase 3 Experiment 3 (E3)

### 1.1 NVENC Settings Side-by-Side (`src-tauri/src/stream_host.rs`)

| Parameter | Current Production (`stream_host.rs`) | Phase 3 E3 Winning Recipe (NO-AQ) | Gap / Impact |
| --- | --- | --- | --- |
| `-spatial-aq` | **`1`** on `HqMultipass` (`lines 746, 793`), `Balanced` (`lines 760, 811`), and `Compat` `>650k` (`line 825`); probe also sets `1` (`lines 1360, 1368`) | **OMIT (`0`)** | **Active regression:** E3 measured **`-0.75` to `-4.47` VMAF** and **`-4.37%` to `-13.51%` bitrate regression** (Mode B) with AQ enabled blindly |
| `-aq-strength` | **`8`** on `HqMultipass` (`lines 748, 795`) and probe (`line 1360`) | **OMIT** | Paired with `-spatial-aq 1`; should be removed with it |
| `-maxrate` / `-bufsize` (VBV) | `<=300k`: `1.04× / 0.55×`; `<=500k`: `1.06× / 0.65×`; `>500k`: `1.08× / 0.70×` (`lines 531–539`) | **`1.5× / 2.5×`** (tested at `750k`) | Tight VBV leaves **`+0.52` to `+1.44` VMAF** on the table at `>=750k`; **do not widen blindly at `<=300k–650k`** (burst overshoot risk on `250k`/`700k` uplinks) |
| `-bf` / `-b_ref_mode` | **Omitted** (`line 731`: *"Never pass -bf 2 to NVENC (incompatible with Pascal/GTX 1650 GPUs)"*) | `-bf 2` (+ `b_ref_mode middle` where supported) | Must be **runtime-probed** per GPU/encoder before enabling; never hardcode |
| `-rc-lookahead` | **`20`** on `HqMultipass` (`lines 744, 791, 1360`), omitted on `Balanced`/`Compat` | **`32`** | Minor gain (`+0.00` to `+0.15` VMAF in E3); adds ~8 frames lookahead latency/VRAM |
| `-no-scenecut` | **`1`** everywhere on NVENC (`lines 750, 762, 772, 797, 809, 823, 1361, 1368`) | Scenecut enabled (`g=144`) | **Produces variable-GOP durations in Transcode mode** — must be gated behind `CAP_VIEWER_DYNAMIC_DURATIONS` + viewer dynamic duration accounting (O7-A/O7-B) |
| `QSV` / `AMF` / `Libx264` | `QSV`: `fast`, `global_quality 28` (`lines 833–842`); `AMF`: `vbr_latency`, `qp_i 26 / qp_p 28` (`lines 843–856`); `Libx264`: `veryfast`, `crf 24..32`, `-bf 2`, `-sc_threshold 0` (`lines 860–882`) | **Not measured in E3** | **Do not apply NVENC E3 findings blindly to QSV, AMF, or `libx264`** |

### 1.2 Documented Phase 3 E3 Evidence (RTX 5060 Ti, Nominal `750k`)

- **Mode A (VMAF Mean delta vs. `0_baseline`):**
  - `hevc_nvenc`: `dark_cinema` `66.33 → 65.64` (`-1.21` AQ-ON vs `+VBV`) vs **`67.98` (`+1.65` NO-AQ)**; `action_grain` `72.99 → 73.34` (`-0.75`) vs **`74.57` (`+1.58`)**; `static_dialogue` `74.17 → 74.33` (`-0.81`) vs **`75.42` (`+1.25`)**.
  - `h264_nvenc`: `dark_cinema` `64.86 → 60.61` (`-4.47`) vs **`66.09` (`+1.23`)**; `action_grain` `71.27 → 70.37` (`-2.34`) vs **`73.27` (`+2.00`)**; `static_dialogue` `70.65 → 68.99` (`-3.07`) vs **`72.11` (`+1.46`)**.
- **Mode B (Matched-VMAF Bitrate Savings, `hevc_nvenc`):**
  - `dark_cinema`: `707.24k` → **`616.06k` (`+12.89%` saved)** vs `782.76k` (`-4.37%` regression with AQ-ON).
  - `action_grain`: `647.58k` → **`604.47k` (`+6.66%` saved)** vs `687.13k` (AQ-ON worse than nominal).
  - `static_dialogue`: `776.51k` → **`750.10k` (`+3.40%` saved)** vs `851.32k` (`-13.51%` regression with AQ-ON).
- **Full-Curve BD-Rate (`280k–1450k`, E1):** `-21.02%` on `h264_nvenc`, `-16.89%` incremental on `hevc_nvenc` (`-21.79% → -38.68%` vs. H.264).
- **Hardware Caveat:** E3 measured **NVIDIA RTX 5060 Ti (Blackwell) only**. Older GPUs (Pascal/GTX 1650/TU117), Intel QSV, and AMD AMF were **not** benchmarked. Gains on non-Blackwell GPUs may be smaller and B-frame support varies by silicon.

---

## 2. O7-B Interaction & Variable-GOP Safety

- **Fixed-grid Transcode (`-no-scenecut 1`):** Completely safe for all viewers (legacy and new). Zero protocol or capability-gating changes required.
- **Variable-GOP Transcode (`-no-scenecut 0`):** **NOT automatically safe** even after O7-B, because O7-B's `is_var_gop_remux` flag and `var_gop_startup_grace` guard apply only to `HostEncodeMode::SmartRemux` (`stream_host.rs:6686–6692`). Enabling scenecut in Transcode requires extending capability gating (`CAP_VIEWER_DYNAMIC_DURATIONS`) and exact duration/fallback handling to Transcode mode.
- **Therefore:** Split O6 cleanly into:
  - **O6-A (Recommended Now — Minimal, Zero Wire Break):** Remove blind `-spatial-aq 1` / `-aq-strength 8`, widen VBV carefully for `>650k` VBR (keeping weak-uplink CBR tight at `<=650k`), and probe-gate `-bf 2` + optional `-rc-lookahead 32` while **keeping `-no-scenecut 1`**.
  - **O6-B (Optional Follow-up):** Capability-gated scenecut adaptive GOP (`-no-scenecut 0`, `g=144`) in Transcode mode for `CAP_VIEWER_DYNAMIC_DURATIONS` peers only.

---

## 3. Exact Minimal Changes Required for O6-A

1. **`src-tauri/src/stream_host.rs:744–829` (`build_ffmpeg_args`, NVENC branch):**
   - Remove `-spatial-aq 1` and `-aq-strength 8` from `HqMultipass`, `Balanced`, and `Compat` arms (both `<=650k` CBR and `>650k` VBR).
   - Keep `-no-scenecut 1` in O6-A (fixed 3s GOP grid, 100% legacy-safe).
   - Raise `-rc-lookahead` from `20` to `32` only on `HqMultipass` (or verify startup latency impact).
2. **`src-tauri/src/stream_host.rs:531–539` (VBV `maxrate` / `bufsize`):**
   - Keep strict weak-uplink bounds at `target_k <= 650` (`1.04–1.08×` / `0.55–0.70×`) so `250k` and `ADSL-700k` cannot overshoot into LEDBAT congestion.
   - Widen VBV only on `>650k` VBR (test `1.25×/2.0×` or `1.5×/2.5×` against E2E & Mode A/B VMAF before finalizing).
3. **`src-tauri/src/stream_host.rs:1358–1376` (`probe_nvenc_quality_tier`):**
   - Remove `-spatial-aq 1` / `-aq-strength 8` from probe args so probe matches production args.
   - Add a lightweight runtime probe for `-bf 2` (and optionally `-b_ref_mode middle`) rather than assuming support; store a boolean (e.g., `nvenc_bframes: bool`) on `EncoderProbeResult` / `FfmpegCommandSpec` so Pascal/GTX 1650 safely omits `-bf 2`.
4. **Update existing assertions in `src-tauri/src/stream_host.rs:8128, 8191–8212`:**
   - Replace `assert!(nvenc_args.contains("-spatial-aq 1"))` and `hq_low_args` expectation with `!contains("-spatial-aq")` and `!contains("-aq-strength")`.
   - Add assertions for VBV tiers (`<=650k` strict vs `>650k` wider) and probe-gated `-bf 2`.
5. **Untouched in O6-A:** `QSV`, `AMF`, `Libx264`, `SmartRemux`, `stream_viewer.rs`, `p2p_stream.rs`, Cloudflare Worker, frontend, and all E2E thresholds.

---

## 4. Test & Acceptance Plan

| Layer | Test / Check | Measurable Acceptance Criteria |
| --- | --- | --- |
| **Unit (`stream_host::tests`)** | `build_ffmpeg_args` across `Compat`/`Balanced`/`HqMultipass`, `80k`/`180k`/`420k`/`750k`/`1450k`, `nvenc_bframes = false/true`, `H264Nvenc`/`HevcNvenc`, 4K downstep | Zero `-spatial-aq` / `-aq-strength`; `-bf 2` emitted **only** when probed true; `-no-scenecut 1` preserved; `<=650k` stays CBR + tight VBV; `>650k` uses widened VBV; `40+/40+` pass |
| **Integration (real FFmpeg)** | `real_ffmpeg_universal_format_matrix_produces_valid_fmp4` + `real_ffmpeg_fmp4_pipe_silent_anamorphic_44100_and_tfdt_seek` | Valid fMP4 emitted for all formats with updated NVENC args; zero errors |
| **Single-PC Live Benchmark (before/after)** | Run Phase 3 E3 clips (`dark_cinema`, `action_grain`, `static_dialogue`) on local NVENC GPU at `750k` (`hevc_nvenc` + `h264_nvenc`) | Mean VMAF **strictly higher** than current `-spatial-aq 1` baseline on all 3 clips (expected `+1.0` to `+2.0` VMAF) and achieved bitrate within target tolerance (`<= +5%`) |
| **Single-PC E2E Gate** | **3 consecutive complete, unfiltered `stream_e2e` batches** (all `10` tests, no retries/filters/relaxed thresholds) | **30/30 PASS**; specifically confirm zero regression on `quarter_mbps_250k`, `ADSL-700k`, `dual_tier`, `mixed_speed`, `seamless_mid_stream_abr_zero_reload`, and `wide_vargop` |
| **Other Suites** | `stream_viewer::tests` | `14/14` pass |

---

## 5. Risks & Mitigations

- **GPU diversity risk (Pascal/GTX 1650/TU117):** Mitigated by keeping `-bf 2` strictly probe-gated and never touching `QSV`/`AMF`/`Libx264`.
- **Weak-uplink VBV burst overshoot:** Mitigated by keeping `target_k <= 650` on strict CBR + tight VBV and only widening VBV at `>650k` VBR.
- **Lookahead latency/VRAM:** If `-rc-lookahead 32` regresses startup time on `dual_tier` or `ABR`, fall back to `20` (E3 showed lookahead 20→32 was marginal compared to removing AQ + widening VBV).
- **Non-variable GOP safety:** Keeping `-no-scenecut 1` in O6-A eliminates any risk to legacy viewers.

---

## 6. Final Recommendation

**GO on O6-A** (minimal, zero-wire-break NVENC NO-AQ + tiered VBV + probe-gated `-bf 2`).
Defer **O6-B** (capability-gated Transcode scenecut) until after O6-A lands cleanly and passes the `30/30` unfiltered `stream_e2e` gate plus before/after VMAF verification.
