# O8-C Phase 1.5: E2E Harness Coordination & Real `PeerCaps` Registration

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Status:** **PASS** (Phase 1.5 scope complete; unstaged & uncommitted; AV1 remains dormant/opt-in by default)

---

## 1. Phase A — Architecture Investigation & Dual Deadlock Found

Tracing `start_p2p_stream`, `start_internal`, `start_p2p_viewer`, and the Host P2P task revealed **two** independent ordering deadlocks that prevented any real `StreamPacket::PeerCaps` packet from registering during the bounded `1,000ms` AV1 SmartRemux capability wait:

1. **Harness ordering (`src-tauri/src/stream_e2e.rs`):**
   Every test awaited `start_p2p_stream(...)` to obtain `session_id` before calling `start_p2p_viewer(session_id, ...)`. The host's `1,000ms` capability wait therefore always expired before a Viewer could start.
2. **Production `current_sid` ordering (`src-tauri/src/stream_host.rs`):**
   - `PeerCaps` handling inside the P2P task strictly drops any packet where `psid != current_sid`.
   - `current_sid` starts initialized to `[0u8; 16]`.
   - Previously, `current_sid` was only updated from `[0u8; 16]` to the real session ID when `HostP2pEvent::Init` or `HostP2pEvent::Segment` arrived — which happens **only after** `start_internal` completes the `1,000ms` wait, commits `HostEncodeMode`, spawns FFmpeg, and emits `init.mp4`.
   - Therefore, even if a real Viewer knew `sid` early and transmitted a genuine `StreamPacket::PeerCaps`, the Host P2P task silently dropped it against `[0u8; 16]`.

---

## 2. Phase B — Minimal Safe Fix

### `src-tauri/src/stream_host.rs`
1. Added `HostP2pEvent::PrepareSession { session_id: [u8; 16] }`:
   - Updates `current_sid` on the Host P2P task (clearing stale `peer_caps` / `last_use_swarm` if the session ID changed) **before** `start_internal` enters `wait_for_av1_smart_remux_eligibility`.
   - When `HostP2pEvent::Init` later arrives with the same `session_id`, `peer_caps` is preserved.
2. Generated `id_bytes` in `start_p2p_stream_inner` right after spawning the P2P task, enqueued `PrepareSession`, optionally notified a `#[cfg(test)]` `oneshot::Sender<String>`, and passed `Some(id_bytes)` as `pre_session_id` to `start_internal`.
   - `start_p2p_stream` keeps its exact public signature and delegates with `sid_tx = None`.
   - `start_local_loopback` passes `pre_session_id = None`.
3. Added `#[cfg(test)] pub(crate) fn start_p2p_stream_with_sid_notify(...)` and `#[cfg(test)] pub(crate) fn is_av1_active_for_test(&self) -> bool`.

**Invariants preserved:**
- No direct `PeerCaps` injection.
- No forcing of `HostEncodeMode::SmartRemux` or `is_av1_active`.
- No wire-protocol, signature, Ed25519 auth, TTL (`8,000ms`), or timeout (`1,000ms`) changes.
- No changes to Worker, TURN, O16a, ABR, FEC, or O9.
- AV1 remains strictly opt-in and dormant by default.

---

## 3. Phase C — Deterministic 8-bit SDR AV1 + AAC Fixture

Added `make_av1_aac_test_mp4` in `src-tauri/src/stream_e2e.rs` using bundled `src-tauri/resources/mpv/ffmpeg.exe`:
- Video: `av1_nvenc`, `yuv420p`, `-tag:v av01`, `1280x720`, `24fps`, `6s`, `-g 48 -keyint_min 48 -no-scenecut 1`, `-b:v 500k -maxrate 600k -bufsize 1000k`.
- Audio: `aac`, `64k`, stereo, `48kHz`.
- Verified container contains `av01` and `av1C`, `ffmpeg -i` confirms `Video: av1`, `yuv420p`, `Audio: aac`, and `Duration: 00:00:06.00`.
- Cleanly skips (`Ok(false)`) if `av1_nvenc` is unavailable on the host.
- Actual generated fixture reported: `Duration: 00:00:06.00, start: 0.000000, bitrate: 635 kb/s` (comfortably below `750 + 120 = 870 kbps`).

*(Note: an initial `750k` video + `96k` AAC fixture on `testsrc2` exceeded the `750 + 120 = 870 kbps` bitrate ceiling and properly triggered `transcode` fallback; lowering the test fixture encode to `500k` video + `64k` AAC brought total bitrate to `635 kb/s`.)*

---

## 4. Phase D — Verification Evidence

### Focused Phase 1.5 Harness Test
Command:
```powershell
cargo test -p epilod-party --lib o8c_phase1_5_av1_smart_remux_harness_coordination_and_fail_closed -- --nocapture
```
Result: **`RC=0`**, **1 passed; 0 failed; 0 ignored** (`5.15s`):
```text
[O8C-P1.5 Fixture] Duration: 00:00:06.00, start: 0.000000, bitrate: 635 kb/s
[O8C-P1.5] Generated & verified 6s 8-bit SDR AV1 (av01/av1C) + AAC fixture
[O8C-P1.5 Case 1] sid_match=true mode=remux is_av1_active=true
[O8C-P1.5 Case 2 non-AV1 peer] mode=transcode is_av1_active=false
[O8C-P1.5 Case 3 timeout] mode=transcode elapsed_ms=1039 is_av1_active=false
test stream_e2e::o8c_phase1_5_av1_smart_remux_harness_coordination_and_fail_closed ... ok
```
Proven behaviors:
1. Host exposes `sid` while `start_p2p_stream` is still pending (`!host_task.is_finished()`).
2. Real Viewer connects via `start_p2p_viewer` over encrypted UDP.
3. Real bundled `probe_viewer_av1_decode_once` returns `true`, so Viewer advertises `CAP_VIEWER_AV1` genuinely.
4. `PeerCaps` arrives before the `1,000ms` deadline, passes the `current_sid` check via `PrepareSession`, and Host naturally selects `mode=remux`, `is_av1_active=true`.
5. Non-AV1 peer connecting during the wait fails closed to `mode=transcode`, `is_av1_active=false`.
6. Timeout / no peer waits `1039ms` and fails closed to `mode=transcode`, `is_av1_active=false`.
7. `RestoreAv1DormantGuard` resets `set_av1_decode_supported(false)` on exit/panic so AV1 remains dormant for all other tests.

### Focused O8-C & O16b Suites
```text
cargo test -p epilod-party --lib o8c  -> 4 passed; 0 failed; 0 ignored (5.20s)
cargo test -p epilod-party --lib o16b -> 5 passed; 0 failed; 0 ignored (0.41s)
```

### Whitespace Check
```text
git -c core.whitespace=cr-at-eol diff --check -- src-tauri/src/stream_host.rs src-tauri/src/stream_e2e.rs
diff_check_rc=0
```

---

## 5. Git & Safety State
- No files staged or committed.
- No push, deploy, release, reset, clean, stash, checkout, or discard performed.
- All pre-existing modified and untracked files and QA reports preserved untouched.
- Stopped after Phase 1.5 as requested; full media playback E2E (mpv decode/seek/audio/EOF over live AV1 SmartRemux UDP stream) is ready as the next explicit phase if requested.
