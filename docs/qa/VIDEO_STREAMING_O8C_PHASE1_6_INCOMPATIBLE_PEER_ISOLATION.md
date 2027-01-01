# O8-C Phase 1.6: Incompatible Peer Isolation

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Final Verdict:** **`PASS`**

*(AV1 remains strictly opt-in and dormant by default; zero files staged or committed.)*

---

## 1. Phase A — Complete Host Send-Path Audit

All `StreamPacket::InitChunk`, `AudioInitChunk`, `SegmentMeta`, `SwarmAdvert`, and `RelayForward` send sites in `src-tauri/src/stream_host.rs` were audited:

| # | Path / Location | Packet(s) | Trigger | Before Fix | After Fix |
| --- | --- | --- | --- | --- | --- |
| 1 | Direct feed (`feed_peer_if_idle!`, ~`L3125–3163`) | `InitChunk`, `SegmentMeta` (incl. dup) | Idle peer feeder | **Unchecked** | Guarded via `is_peer_av1_blocked(...)` before marking `init_sent_to` / `epoch_first_meta_sent_to` |
| 2 | Relay-only feed (~`L3414–3437`) | `SegmentMeta` (incl. dup) via `RelayForward` | Relay feeder | **Unchecked** | Guarded via `is_relay_route_av1_blocked(...)` |
| 3 | Healthy-mesh swarm feed (~`L3543–3599`) | `InitChunk`, `SegmentMeta` (incl. dup), relay `SegmentMeta` | Swarm feeder | **Unchecked** | Guarded direct peers via `is_peer_av1_blocked(...)` and relay routes via `is_relay_route_av1_blocked(...)` |
| 4 | Periodic timer tick (~`L4069–4089`) | `InitChunk`, `SwarmAdvert` | Periodic tick | **Unchecked** | Guarded via `is_peer_av1_blocked(...)` (`DelayPing` still sent for RTT/congestion) |
| 5 | Periodic timer tick relay (~`L4140–4174`) | `InitChunk`, `SwarmAdvert` via `RelayForward` | Periodic tick (relay) | **Unchecked** | Guarded via `is_relay_route_av1_blocked(...)` |
| 6 | `HostP2pEvent::Init` broadcast (~`L4781–4795`) | `InitChunk` | New epoch init | **Unchecked** | Guarded via `is_peer_av1_blocked(...)` |
| 7 | Relayed NACK bitmap (~`L5304–5332`) | `SegmentMeta` via `RelayForward` | Inbound relayed NACK | **Unchecked** | Guarded via `is_relay_route_av1_blocked(...)` |
| 8 | Inbound `SwarmAdvert` (`!HAS_INIT`, ~`L5444–5470`) | `InitChunk` | Late-join / init retry | **Unchecked** | Guarded via `is_peer_av1_blocked(...)` |
| 9 | Inbound `SwarmAdvert` (`have_seg_bitmap == 0`, ~`L5471–5508`) | `SegmentMeta` | Seed meta on join | **Unchecked** | Guarded via `is_peer_av1_blocked(...)` |
| 10 | Inbound `SwarmStatus` missing init (~`L5601–5648`) | `InitChunk`, `SegmentMeta` | Late-join / resync | **Unchecked** | Guarded via `is_peer_av1_blocked(...)` |
| 11 | Urgent seek in healthy swarm (~`L5687–5700`) | `SegmentMeta` | Urgent seek | **Unchecked** | Guarded via `is_peer_av1_blocked(...)` |
| 12 | Inbound `Nack` & `NackBitmap` (~`L6000–6013`, `L6198–6211`) | `SegmentMeta` | Block-0 / SHA-change meta resend | **Unchecked** | Guarded via `is_peer_av1_blocked(...)` |
| — | Queue drain loop (~`L3815–3859`) | `Block`, `FecBlock`, `RelayForward` | Media drain | Already checked `av1_blocked_peers` | Preserved |
| — | Audio-only track (`L4987`, `L5192`, `L5431`) | `AudioInitChunk` | `STREAM_TRACK_AUDIO_ONLY` | N/A (Opus/AAC only, no AV1 data) | Preserved |

---

## 2. Root Cause & Exact Production Changes

**Root cause:** Only the media queue drain loop checked `av1_blocked_peers`. When a non-AV1 peer (`charlie`) joined during active AV1 epoch 1, the periodic tick sent `InitChunk` and the feeder sent `SegmentMeta` (including the first-meta dup = 2 packets) before fallback completed.

**Fix in `src-tauri/src/stream_host.rs`:**
1. Added two pure, centralized helpers:
   - `is_peer_av1_blocked(is_av1_active, peer, peer_caps, now_ms, max_silent_ms) -> bool`
   - `is_relay_route_av1_blocked(is_av1_active, helper_name, target_peer, peer_caps, now_ms, max_silent_ms) -> bool` (fails closed if either helper or target lacks fresh `CAP_VIEWER_AV1`, or if target identity cannot be resolved).
2. Guarded all 12 send paths above using fresh `is_av1_active.load(Ordering::Acquire)` and live `peer_caps` lookup at the exact point of send.
3. Suppressed peers are **not** inserted into `init_sent_to` or `epoch_first_meta_sent_to`, so once fallback flips `is_av1_active` to `false` (epoch 2), they immediately receive the fresh non-AV1 `InitChunk` + `SegmentMeta`.
4. Added deterministic unit test `o8c_phase1_6_av1_peer_and_relay_isolation_helper_works`.

**Race analysis:**
- All 12 send paths execute inside the single-threaded `spawn_host_p2p_pump` `tokio::select!` task that owns `peer_caps`.
- Reading `is_av1_active.load(Ordering::Acquire)` and `peer_caps.supports_av1(peer, now_ms(), 8_000)` immediately before each send eliminates stale tick-cached `HashSet` windows.
- Because `charlie` starts unknown (not yet in `peer_caps`), `supports_av1` fails closed (`false`) from the very first moment `charlie` is registered on `transport`, before `charlie`'s `PeerCaps` even arrives.

---

## 3. Before vs. After Packet Evidence (`o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back`)

| Metric | Before Phase 1.6 | After Phase 1.6 |
| --- | --- | --- |
| `charlie_av1_init_chunks` | `1` (FAIL) | **`0` (PASS)** |
| `charlie_av1_adverts` | not counted | **`0` (PASS)** |
| `charlie_ep1_metas` | `2` | **`0` (PASS)** |
| `charlie_ep1_blocks` | `0` | **`0` (PASS)** |
| `fallback_done` / epochs | `true` (`1 → 2`) | **`true` (`1 → 2`)** |
| `is_av1_active_after` | `false` | **`false`** |
| `charlie_new_ep_inits` | `5` | **`4`** |
| `charlie_new_ep_metas` | `2` | **`2`** |
| `INIT-AFTER` codec | non-AV1 | **`epoch=2 bytes=1336 av01=false av1C=false hevc=true h264=false`** |

---

## 4. Verification Results

- `cargo test -p epilod-party --lib o8c_phase1_ -- --nocapture --test-threads=1` — **`RC=0`**, **7 passed; 0 failed** (`16.15s`):
  - `o8c_phase1_4_live_av1_smart_remux_media_seek_and_eof` — **ok** (`epoch=1`, `av01=true`, `av1C=true`, `Opus=true`, 3/3 `.m4s`, `mpv` AV1+Opus, seek `3.0s` → `5.965s`, `eof_seen=true`, `decode_errs=0`)
  - `o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back` — **ok** (zero AV1 init/advert/meta/block leaked to `charlie`; clean epoch `1 → 2` HEVC fallback)
  - `o8c_phase1_5_av1_smart_remux_harness_coordination_and_fail_closed` — **ok**
  - `o8c_phase1_6_av1_peer_and_relay_isolation_helper_works` — **ok**
  - `o8c_phase1_3_bounded_capability_wait_handles_late_caps_cancel_and_races` — **ok**
  - `o8c_phase1_1_runtime_gate_queries_authoritative_registry_and_fails_closed` — **ok**
  - `o8c_phase1_av1_smart_remux_capability_gate_and_fallback_work` — **ok**
- `cargo test -p epilod-party --lib o16b -- --nocapture` — **`RC=0`**, **5 passed; 0 failed** (`0.42s`; bundled probe `ok=true`, `416ms`)
- `cargo check -p epilod-core -p epilod-party --tests` — **`RC=0`** (4 pre-existing dead-code warnings only)
- `git -c core.whitespace=cr-at-eol diff --check -- src-tauri/src/stream_host.rs src-tauri/src/stream_viewer.rs src-tauri/src/stream_e2e.rs` — **`RC=0`**

---

## 5. Remaining Limitations & Constraints
- Single-PC testing only; no second physical device or `epilod-qa` account.
- AV1 remains opt-in and dormant by default; no 10-bit SDR, HDR10, or HLG enabled.
- No changes to PeerCaps wire format, Worker, TURN, O16a, ABR, FEC, or O9.
- No staging, commits, push, deploy, release, reset, clean, stash, checkout, or discard performed.
- All existing QA reports and unrelated dirty/untracked files preserved untouched.
