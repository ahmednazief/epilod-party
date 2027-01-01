# O8-C Phase 1.4: Live AV1 SmartRemux Media E2E & Mid-Session Fallback

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Final Verdict:** **`PASS WITH LIMITATIONS`**

*(AV1 remains strictly opt-in and dormant by default; zero files staged or committed.)*

---

## 1. Real P1 Production Bug Found & Fixed During Phase 1.4

On the first live run of `o8c_phase1_4_live_av1_smart_remux_media_seek_and_eof`, the Host started AV1 SmartRemux cleanly (`epoch=1`, `mode=remux`, `is_av1_active=true`), emitted AV1 `init.mp4`, and then **immediately fell back to `epoch=2` transcode** (`1336 B`, `av01=false`, `av1C=false`).

**Root cause in `src-tauri/src/stream_viewer.rs`:**
- Line `2163` (immediate `PeerCaps` re-emission on receiving verified `init.mp4`) hardcoded `cap_bits: CAP_VIEWER_DYNAMIC_DURATIONS` — **silently stripping `CAP_VIEWER_AV1`!**
- Line `778` (`set_audio_only_mode`) had the same hardcoded bug.
- The Host therefore interpreted the AV1-capable Viewer's post-init `PeerCaps` as an explicit non-AV1 peer and immediately triggered `FallbackEncoderToHevc`.

**Fix applied (`src-tauri/src/stream_viewer.rs`):**
- Extracted `fn current_viewer_cap_bits() -> u32` (`CAP_VIEWER_DYNAMIC_DURATIONS | if av1_decode_supported() { CAP_VIEWER_AV1 } else { 0 }`) and used it at **all three** `StreamPacket::PeerCaps` emission sites (`L778`, `L1357`, `L2163`).
- Also added `#[cfg(test)] pub(crate) fn clear_av1_withdrawn_for_test()` so consecutive test functions in the same binary can run the real `probe_viewer_av1_decode_once` without being masked by the previous test's `RestoreAv1DormantGuard` cleanup.

---

## 2. Stage-by-Stage Verification Matrix

| Stage | Result | Evidence |
| --- | --- | --- |
| **Runtime capability negotiation** | **PASS** | `PrepareSession` + early `sid` + real `probe_viewer_av1_decode_once` -> real encrypted UDP `PeerCaps(CAP_VIEWER_AV1)` accepted before `1,000ms` deadline |
| **SmartRemux selection** | **PASS** | `mode=remux`, `is_av1_active=true`, `sid_match=true` |
| **Actual AV1 fragment emission** | **PASS** | `epoch=1`, `init.mp4` (`1228 B`, `ftyp=true`, `moov=true`, `av01=true`, `av1C=true`, `Opus=true`), 3/3 segments (`178,135 B`, `158,527 B`, `151,346 B`, all `moof=true`, `mdat=true`) |
| **Viewer reception & parsing** | **PASS** | `seg_count=3`, `ahead_ms=6000`, `stream.m3u8` served 3 valid `.m4s` URLs (`EXTINF=2.000000` each) |
| **Actual playback (bundled `mpv.exe`)** | **PASS** | `file_loaded=true`, `init_epoch=1`, `final_epoch=1`, `video_codec="Alliance for Open Media AV1"`, `audio_codec="opus"`, `decode_errs=0` |
| **Non-zero seek & clean EOF** | **PASS** | `max_before_seek=0.840`, `seek_sent=true` (`3.0s`), `max_after_seek=5.965`, `eof_seen=true`, `decode_errs=0` |
| **Mid-session incompatible-peer fallback** | **PASS WITH LIMITATION** | `charlie_ep1_blocks=0`, `fallback_done=true`, `ep_before=1` -> `ep_after=2`, `is_av1_active_after=false`, `charlie_new_ep_inits=5`, `charlie_new_ep_metas=2` — **BUT** `charlie_av1_init_chunks=1` and `charlie_ep1_metas=2` leaked before fallback completed |
| **Negative cases (Phase 1.5)** | **PASS** | Non-AV1 peer -> `transcode` (`is_av1_active=false`); timeout -> `transcode` (`elapsed_ms=1036`, `is_av1_active=false`) |

*(Audio note: `stream_host.rs` SmartRemux transcoded the fixture's AAC track to Opus (`Opus=true`, `audio_codec="opus"`), which played coherently through `mpv` with seek and EOF.)*

---

## 3. Exact Phase C Limitation (Honest Finding)

Test `o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back` intentionally **remains failing** on its strict assertion `assert_eq!(charlie_av1_init_chunks, 0)` because it uncovered a real leak path:

```text
[O8C-P1.4C] ep_before=1 ep_after=2 is_av1_active_after=false fallback_done=true
  charlie_av1_init_chunks=1 charlie_ep1_metas=2 charlie_ep1_blocks=0
  charlie_new_ep_inits=5 charlie_new_ep_metas=2
```

- **What already works:** No epoch-1 AV1 media payload blocks (`StreamPacket::Block`) were sent to `charlie` (`charlie_ep1_blocks=0`). Fallback triggered automatically to a fresh epoch (`1 -> 2`), `is_av1_active_after=false`, and `charlie` received the new epoch's non-AV1 init (`5` chunks) and metadata (`2` metas).
- **What still needs hardening (follow-up):** The Host `InitChunk` / `SegmentMeta` send/advert paths do not check `!av1_blocked_peers.contains(peer)`, allowing `1` AV1 `InitChunk` and `2` epoch-1 `SegmentMeta` packets to reach a newly joined non-AV1 peer before the fallback completes.

---

## 4. Exact Test & Check Output

- `cargo test -p epilod-party --lib o8c_phase1_4_live_av1_smart_remux_media_seek_and_eof -- --nocapture`: **1 passed; 0 failed** (`9.37s`)
- `cargo test -p epilod-party --lib o8c_phase1_ -- --nocapture`: **5 passed; 1 failed** (`15.37s`)
  - `o8c_phase1_av1_smart_remux_capability_gate_and_fallback_work` — **ok**
  - `o8c_phase1_1_runtime_gate_queries_authoritative_registry_and_fails_closed` — **ok**
  - `o8c_phase1_3_bounded_capability_wait_handles_late_caps_cancel_and_races` — **ok**
  - `o8c_phase1_5_av1_smart_remux_harness_coordination_and_fail_closed` — **ok**
  - `o8c_phase1_4_live_av1_smart_remux_media_seek_and_eof` — **ok**
  - `o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back` — **FAILED** (expected strict finding: `charlie_av1_init_chunks=1`, `charlie_ep1_metas=2`)
- `git -c core.whitespace=cr-at-eol diff --check -- src-tauri/src/stream_host.rs src-tauri/src/stream_viewer.rs src-tauri/src/stream_e2e.rs`: **`RC=0`**
- `cargo test -p epilod-party --lib o16b -- --nocapture`: **5 passed; 0 failed** (`0.41s`; bundled probe `ok=true`, `411ms`)
- `cargo check -p epilod-core -p epilod-party --tests`: **`RC=0`** (4 pre-existing dead-code warnings only)

---

## 5. Constraints & Next Step
- Single-PC only; no second physical device or `epilod-qa` account.
- AV1 remains opt-in and dormant by default; no 10-bit SDR, HDR10, or HLG enabled.
- No changes to PeerCaps wire format, Worker, TURN, O16a, ABR, FEC, or O9.
- No staging, commits, push, deploy, release, reset, clean, stash, checkout, or discard.
- **Recommended next narrow fix (if approved):** Guard `InitChunk` / `SegmentMeta` send/advert paths in `stream_host.rs` with `!av1_blocked_peers.contains(peer)`, then re-run `o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back` to turn **PASS WITH LIMITATIONS** into full **PASS**.
