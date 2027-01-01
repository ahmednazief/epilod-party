# Epilod Party — O8-A Implementation & Verification Report

**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**Baseline HEAD:** `d0f87d9790bceaa792476937a408530178bdedc1` (unchanged; nothing staged or committed)
**Verdict:** **PASS** (all Rust unit tests and complete unfiltered `stream_e2e` suite `10/10` passed; `cargo fmt --check` exited `1` due to pre-existing formatting differences outside O8-A scope)

---

## 1. Exact Files Changed

| File | Diff Stat | Summary |
| --- | --- | --- |
| `crates/epilod-core/src/fmp4.rs` | `+233 / -8` (net) | Preserved `SeekHead -> Cues` fast path; added bounded `scan_mkv_cues_tail` fallback (`MKV_CUES_TAIL_SCAN_BYTES = 1 MiB`) when `Cues` is absent from the first `256 KiB`; added checked-arithmetic and truncation guards in `read_and_parse_mkv_cues_at` + strict structural validation in tail scan (`payload[0] == 0xBB`, full parse, finite/non-negative/monotonic timestamps); added comprehensive unit test `mkv_cues_tail_scan_early_eof_beyond_256k_and_malformed_guards` |
| `src-tauri/src/stream_host.rs` | `+101 / -1` (net) | Extended `can_smart_remux` to allow 10-bit SDR HEVC (`yuv420p10le`, `p010le`) while keeping 10-bit H.264 (Hi10P), `is_hdr10`, `is_hlg`, `is_dovi_p5`, unsupported pixel formats, and `br <= target_kbps.saturating_add(120)` strictly protected; added unit test `o8a_can_smart_remux_allows_10bit_sdr_hevc_and_rejects_hdr_dovi_and_bad_pixfmt` |

Unchanged as required: **`O6-A v3`**, **`O7-B`**, **`O8-B`**, **`O8-C`**, wire formats, protocol versions, Cloudflare Worker, frontend, and all unrelated modified/untracked files.

---

## 2. FFmpeg Stream-Copy Compatibility Verification

Verified directly with bundled `src-tauri/resources/mpv/ffmpeg.exe`:
- `libx265 -pix_fmt yuv420p10le` (`Main 10`, `hev1`, `640×360@24fps`, `4s`): `GEN_YUV420P10LE_RC=0`.
- Stream copy `-c:v copy -f mp4 -movflags frag_keyframe+empty_moov+default_base_moof`: **`REMUX_YUV420P10LE_RC=0` (`246,665` bytes)**.
- Decode verification: clean `hevc (Main 10) yuv420p10le`, zero errors.
- *(Note: `p010le` is the equivalent semi-planar 10-bit 4:2:0 format produced by some Windows/D3D11VA probes; no software encoder emits raw `p010le` into MKV directly, so eligibility is covered by unit tests.)*

---

## 3. Test Results & Exit Codes

| Suite | Command | Result | Exit Code |
| --- | --- | --- | ---: |
| `epilod-core::fmp4` | `cargo test -p epilod-core --lib fmp4` | **9/9 PASS** (`0.03s`, includes `mkv_cues_tail_scan_early_eof_beyond_256k_and_malformed_guards`) | `0` |
| `stream_host::tests` | `cargo test --manifest-path src-tauri/Cargo.toml --lib stream_host::tests` | **41/41 PASS** (`1.22s`, includes `o8a_can_smart_remux_allows_10bit_sdr_hevc_and_rejects_hdr_dovi_and_bad_pixfmt`) | `0` |
| `cargo fmt --check` | `cargo fmt --check -- crates/epilod-core/src/fmp4.rs src-tauri/src/stream_host.rs` | Pre-existing formatting diffs reported (no unrelated reformatting performed) | `1` |
| Complete unfiltered `stream_e2e` | `cargo test --manifest-path src-tauri/Cargo.toml --lib stream_e2e -- --nocapture` (`scratch/o8a_e2e_run_1.log`) | **10/10 PASS** (`168.65s`) | `0` |

Key `stream_e2e` highlights:
- `ADSL-700k`: `buf_2500=6802ms, fwd_sent=1425, fwd_dropped=75 (5.3%), segs=8, max_time=12.01s, decode_errs=0` — **PASS**.
- `HOST-250k-UL`: `buf_4500=14882ms, fwd_sent=855, fwd_dropped=84 (9.8%), segs=7, rebuffers=0, rebuffer_ms=0, decode_errs=0` — **PASS**.
- `O7B-F3`: `settled_start=8.500s rem_ahead_ms=5500` — **PASS**.
- `WIDE-VARGOP`: `file_loaded=1 rebuffers=0 decode_errs=0 eof_seen=true` — **PASS**.

---

## 4. Unsupported Formats & Remaining Limitations

- **Intentionally excluded (deferred to O8-B / O8-C or permanently rejected):** HDR10/HLG (O8-B), Dolby Vision P5 (permanently rejected), `.webm`/VP9 and AV1 (O8-C, capability-gated), 10-bit H.264 Hi10P, `yuv444p`.
- **MKV `Cues` tail window:** Bounded at `1 MiB`; files with `Cues` further than `1 MiB` from EOF and omitted from head `SeekHead` safely fall back to Transcode.
- **Formatting:** `cargo fmt --check` exited `1` due to pre-existing formatting differences (intentionally left untouched to keep the O8-A diff minimal).

---

## 5. Git State

- **`HEAD`:** `d0f87d9790bceaa792476937a408530178bdedc1` (unchanged)
- **Staging area:** empty
- **No commit, push, deployment, release, amend, reset, or discard performed.**
