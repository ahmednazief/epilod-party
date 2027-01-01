# O15 Phase 3.1: CUDA Runtime Failure Injection & Recovery Validation

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Final Verdict:** **`PASS`** *(real production fallback handler exercised for all 4 injected CUDA failures + clean new-session reset + full regression suite all `RC=0`)*

---

## 1. Pre-Existing Production Bug Caught & Fixed

During the first run of `o15_phase3_1_cuda_runtime_failure_injection_and_session_reset`, injected `cuda_init` exited `rc=1` with `0` encoded bytes — **and `spawn_epoch_locked` exited the retry loop without calling the CUDA fallback handler** (`calls=1 segs=0`).

**Root cause in `src-tauri/src/stream_host.rs:9196–9198`:**
```rust
let near_end = expected_dur
    .map(|d| aligned_start_secs + encoded_secs >= (d - 6.0).max(0.0))
    .unwrap_or(exit_ok && encoded_secs > 0.0);
```
For any clip with `duration <= 6.0s` (or any seek within `6s` of EOF), `(d - 6.0).max(0.0) == 0.0`. A startup crash (`!exit_ok && encoded_secs == 0.0`) evaluated `0.0 >= 0.0` as `true` and was misclassified as `HostP2pEvent::Eof`, bypassing the **entire** `cuda → d3d11va → CPU → encoder` fallback ladder.

**Fix applied (`src-tauri/src/stream_host.rs:9196–9205`):**
```rust
let near_end = if !exit_ok && encoded_secs <= 0.0 {
    false
} else {
    expected_dur
        .map(|d| aligned_start_secs + encoded_secs >= (d - 6.0).max(0.0))
        .unwrap_or(exit_ok && encoded_secs > 0.0)
};
```

---

## 2. Failure-Injection Mechanism (No Bundled Resource Modification)

- Built a standalone temporary Rust wrapper under `%TEMP%\epilod-o15-p31\ff_wrap.exe` (never touching bundled `src-tauri/resources/mpv/ffmpeg.exe`).
- Generated a deterministic 6s `1920×1080` `24fps` 8-bit SDR H.264 + AAC fixture (`%TEMP%\epilod-o15-p31\in_1080p_sdr.mp4`, `2,226,433 B`).
- Drove the **real production `StreamHostController::start_local_loopback`** through `ff_wrap.exe`, logging every non-probe FFmpeg invocation and injecting realistic stderr + `exit(1)` when `-hwaccel cuda` is present and `fail_mode.txt` matches.
- Added repeatable test `o15_phase3_1_cuda_runtime_failure_injection_and_session_reset` in `src-tauri/src/stream_e2e.rs` (skips cleanly if temp wrapper is absent).

---

## 3. Exact Runtime Failure & Session Reset Results

| Scenario | FFmpeg Calls | Call 0 | Call 1 (Fallback) | Buffered Segs | Result |
| --- | ---: | --- | --- | ---: | --- |
| `cuda_init` | **`2`** | `-hwaccel cuda -hwaccel_output_format cuda` + `scale_cuda` + `-b:v 750k` (`rc=1`) | Non-CUDA `scale=` + `-b:v 750k` (no `scale_cuda`, no retry loop) | **`2`** | **PASS** |
| `scale_cuda` | **`2`** | `-hwaccel cuda -hwaccel_output_format cuda` + `scale_cuda` + `-b:v 750k` (`rc=1`) | Non-CUDA `scale=` + `-b:v 750k` | **`2`** | **PASS** |
| `nvenc_ctx` | **`2`** | `-hwaccel cuda -hwaccel_output_format cuda` + `scale_cuda` + `-b:v 750k` (`rc=1`) | Non-CUDA `scale=` + `-b:v 750k` | **`2`** | **PASS** |
| `early_exit` | **`2`** | `-hwaccel cuda -hwaccel_output_format cuda` + `scale_cuda` + `-b:v 750k` (`rc=1`) | Non-CUDA `scale=` + `-b:v 750k` | **`2`** | **PASS** |
| `session_reset` (normal CUDA after failure) | **`1`** | `-hwaccel cuda -hwaccel_output_format cuda` + `scale_cuda` + `-b:v 750k` (`rc=0`) | *(none needed)* | **`2`** | **PASS** |

- `o15_phase3_1_cuda_runtime_failure_injection_and_session_reset`: **`RC=0`**, **1 passed; 0 failed** (`4.83s`).
- Verified per-session `cuda_disabled` stays `true` for the failed session (zero retry loop), resets to `false` on the next session, and leaves `d3d11va_disabled` unchanged.

*(Note: on this 1080p H.264 test clip, `should_use_d3d11va_for_media` already kept `d3d11va` disabled on the fallback path, so call 1 fell back cleanly to CPU decode + CPU `scale=` + `hevc_nvenc` matching the pre-O15 baseline.)*

---

## 4. Full Regression Verification

- `stream_host::tests` — **`RC=0`**, **59 passed; 0 failed**
- `o8c_phase1_` — **`RC=0`**, **8 passed; 0 failed** (`19.85s`)
- `o16b` — **`RC=0`**, **5 passed; 0 failed** (`0.41s`; bundled probe `ok=true`, `404ms`)
- `live_e2e_ffmpeg_encrypted_udp_mpv_seek_shaders_audio_only_and_subtitles` — **`RC=0`**, **1 passed; 0 failed** (`10.96s`; Stages A–I PASSED)
- `cargo check -p epilod-core -p epilod-party --tests` — **`RC=0`** (4 pre-existing dead-code warnings only)
- `git -c core.whitespace=cr-at-eol diff --check -- src-tauri/src/stream_host.rs src-tauri/src/stream_e2e.rs` — **`RC=0`**

---

## 5. Remaining Limitations & Git State
- Single-PC testing only (RTX 5060 Ti, driver `621.47`, Ultra 7 265KF).
- Wrapper simulates `exit(1)` immediately on `-hwaccel cuda` startup; mid-stream CUDA hang/crash after `encoded_secs > 0.0` was not separately simulated (handled by the same `if attempt_use_cuda` branch once `encoded_secs` < `d - 6.0`).
- Zero files staged or committed; no push, deploy, release, reset, clean, checkout, or stash; bundled resources and all unrelated dirty/untracked files preserved untouched; AV1 remains opt-in and dormant.
