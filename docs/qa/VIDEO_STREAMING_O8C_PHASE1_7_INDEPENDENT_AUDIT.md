# O8-C Phase 1.7: Independent Read-Only Audit (Post-Phase 1.6)

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Mode:** **STRICT READ-ONLY** (no source, test, configuration, or existing report modifications)
**Verdict:** **`PASS WITH LIMITATIONS`**

> **Direct AV1 isolation (single-hop star topology) is confirmed clean.**
> **One real P1 relay-topology media-payload gap remains** (`RelayForward(Block)` enqueue & drain check `helper_name` rather than `target_slot`).

---

## 1. Confirmed Findings Summary

| Severity | Location | Finding | Impact |
| --- | --- | --- | --- |
| **P1** | `src-tauri/src/stream_host.rs:3515–3538`, `3896–3954` | Relay-only feed guards `RelayForward(SegmentMeta)` (`L3478`) with `is_relay_route_av1_blocked(...)`, **but does NOT guard `normal_queue.push_back` for `RelayForward(Block)` (`L3516–3537`)**. The queue drain loop (`L3896–3954`) only checks `!av1_blocked_peers.contains(peer)` where `peer == item.peer` (`helper_name`), **not** the inner `RelayForward.target_slot`. | If `helper_name` is AV1-capable and `target_slot` is non-AV1 (or unknown/stale), raw AV1 `Block` payloads are still enqueued and sent via `helper_name` to `target_slot` even though `InitChunk` and `SegmentMeta` were suppressed. |
| **P2** | `src-tauri/src/stream_host.rs:3848–3954` | `av1_blocked_peers` is snapshotted once before `while sent_this_tick < 24` rather than queried per drained item. | Low risk in the single-threaded P2P task (since `peer_caps` cannot mutate mid-loop), though `is_av1_active` is an `AtomicBool` written by the control task (only flips `true → false`, which is the safe direction). |
| **P2** | `src-tauri/src/stream_e2e.rs` (`o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back`) | Test verifies `charlie` receives `0` AV1 `InitChunk`/`SwarmAdvert`/`SegmentMeta`/`Block` packets and valid epoch-2 HEVC `init.mp4`, **but** does not explicitly assert `charlie_new_ep_inits > 0`, `charlie_new_ep_metas > 0`, or that compatible `bob` continued receiving AV1 segments during the blocked window before fallback. | Test relies on manual inspection of logged counters for post-fallback `charlie` delivery and compatible-peer continuity. |
| **P2** | `src-tauri/src/stream_viewer.rs:4018–4025` | `set_av1_decode_supported(true)` clears the process-lifetime `VIEWER_AV1_WITHDRAWN` flag (`L4022`). | `apply_av1_probe_result_with_flags` (`L3989–3997`) properly prevents a late `true` probe from undoing withdrawal, and no production path calls `set_av1_decode_supported(true)` after withdrawal, but the public helper itself can re-enable AV1 if misused. |
| **P2** | Missing E2E coverage | No E2E test exercises relay-route AV1 isolation (`helper_name` AV1-capable, `target_slot` non-AV1). Only pure unit tests (`o8c_phase1_6_av1_peer_and_relay_isolation_helper_works`) cover `is_relay_route_av1_blocked`. | Would have directly caught the P1 finding above in live relay traffic. |

---

## 2. Independent Host Send-Path Audit (`src-tauri/src/stream_host.rs`)

Every `transport.send_packet(...)` call in `src-tauri/src/stream_host.rs` was enumerated independently:

| Function / Line(s) | Packet(s) | AV1 Active Checked? | Dest Caps Checked? | At Send Boundary? | Notes |
| --- | --- | --- | --- | --- | --- |
| `L3163–3208` (`feed_peer_if_idle!`) | `InitChunk`, `SegmentMeta` (+ dup) | Yes | Yes (`peer_ref`) | Yes | Direct peer skipped cleanly; not added to `init_sent_to` / `epoch_first_meta_sent_to` |
| `L3478–3495` (relay-only feed meta) | `RelayForward(SegmentMeta)` (+ dup) | Yes | Yes (helper + `target_slot`) | Yes | Fail-closed if `target_slot` unresolved |
| **`L3515–3538` (relay-only feed blocks)** | **`RelayForward(Block)` enqueue** | **NO** | **NO (`target_slot`)** | **NO** | **P1 finding: enqueued without checking `is_relay_route_av1_blocked`** |
| `L3614–3649` (healthy-mesh swarm feed direct) | `InitChunk`, `SegmentMeta` (+ dup) | Yes | Yes (`peer`) | Yes | Direct peer skipped cleanly |
| `L3660–3677` (healthy-mesh swarm feed relay meta) | `RelayForward(SegmentMeta)` (+ dup) | Yes | Yes (helper + `target_slot`) | Yes | Fail-closed |
| **`L3896–3954` (queue drain loop)** | `Block`, `FecBlock`, `RelayForward(Block)` | Yes (`av1_blocked_peers` snapshot) | **Next-hop only (`item.peer`)** | Tick-start snapshot | **P1 finding for `RelayForward`: checks `helper_name`, not `target_slot`** |
| `L4056`, `L4095` (host `PeerCaps` / `PeerCapsRelay`) | `PeerCaps`, `PeerCapsRelay` | N/A | N/A | N/A | Control signaling only (`cap_bits=0`, `STATE_HOST_STAR_UNICAST`); contains no AV1 media/metadata |
| `L4152–4181` (periodic tick direct) | `InitChunk`, `SwarmAdvert`, `DelayPing` | Yes | Yes (`peer`) | Yes | `InitChunk` and `SwarmAdvert` suppressed; `DelayPing` continues for RTT/congestion |
| `L4237–4276` (periodic tick relay) | `RelayForward(InitChunk)`, `RelayForward(SwarmAdvert)` | Yes | Yes (helper + `target_slot`) | Yes | Fail-closed |
| `L4487`, `L4541`, `L4960–4972`, `L5207` | `QualityNotice` | N/A | N/A | N/A | Bitrate/height notice only; no AV1 init/payload |
| `L4886–4904` (`HostP2pEvent::Init`) | `InitChunk` | Yes | Yes (`peer`) | Yes | Direct peer skipped cleanly |
| `L5072`, `L5108`, `L5313–5338` | `AudioInitChunk`, `AudioSegmentMeta`, `AudioBlock` | N/A | N/A | N/A | Audio-only track (`STREAM_TRACK_AUDIO_ONLY`, Opus/AAC); zero AV1 data |
| `L5419–5452` (relayed NACK bitmap) | `RelayForward(SegmentMeta)` | Yes | Yes (helper + `origin_slot`) | Yes | Fail-closed |
| `L5563–5594` (inbound `SwarmAdvert`, `!HAS_INIT`) | `InitChunk` | Yes | Yes (`peer_key`) | Yes | Audio-only branch untouched (`L5563`) |
| `L5604–5642` (inbound `SwarmAdvert`, `have_seg_bitmap==0`) | `SegmentMeta` | Yes | Yes (`peer_key`) | Yes | Suppressed cleanly |
| `L5738–5791` (inbound `SwarmStatus`, missing init) | `InitChunk`, `SegmentMeta` | Yes | Yes (`peer_key`) | Yes | Early `continue` prevents both init and hint meta |
| `L5830–5851` (urgent seek in healthy swarm) | `SegmentMeta` | Yes | Yes (`peer_key`) | Yes | Suppressed cleanly |
| `L5904`, `L6017` | `DelayPong`, `UploadProbeAck` | N/A | N/A | N/A | Telemetry only |
| `L6075`, `L6093` | `PeerCapsRelay` | N/A | N/A | N/A | Authenticated peer capability relay |
| `L6154–6174` (`Nack`) | `SegmentMeta` | Yes | Yes (`peer_key`) | Yes | Early `continue` blocks meta resend & recovery enqueue |
| `L6361–6381` (`NackBitmap`) | `SegmentMeta` | Yes | Yes (`peer_key`) | Yes | Early `continue` blocks meta resend & recovery enqueue |
| `L7365` (`probe_upload`, outside P2P task) | `UploadProbe` | N/A | N/A | N/A | Pre-flight padding probe only; zero AV1 data |

---

## 3. Concurrency & Ownership Verification

- **Sole owner of stream media/init/meta/advert sends:** Confirmed. Every stream `InitChunk`, `SegmentMeta`, `SwarmAdvert`, `Block`, `FecBlock`, and `RelayForward` send executes inside the single-threaded `spawn_host_p2p_pump` `tokio::select!` task that owns `peer_caps`, `normal_queue`, `recovery_queue`, `init_sent_to`, and `epoch_first_meta_sent_to`.
- **Outside-task `send_packet`:** Only `L7365` (`UploadProbe`), which carries zero AV1 stream info.
- **Check-then-send mutation:** Because `peer_caps` is local to `spawn_host_p2p_pump` and never shared across tasks, `peer_caps` cannot change between `is_peer_av1_blocked(...)` and `transport.send_packet(...).await` on the same event arm.
- **Non-AV1 traffic safety:** When `is_av1_active == false`, both `is_peer_av1_blocked` and `is_relay_route_av1_blocked` immediately return `false`. Zero valid non-AV1 direct or relay traffic is blocked.

---

## 4. `stream_viewer.rs` `PeerCaps` & Withdrawal Audit

- All three `StreamPacket::PeerCaps` emission sites (`L778` `set_audio_only_mode`, `L1357` periodic/change refresh, `L2163` post-`init.mp4` confirmation) call `current_viewer_cap_bits()` (`L4000–4007`). Confirmed **zero** remaining hardcoded `CAP_VIEWER_DYNAMIC_DURATIONS`-only strips.
- `apply_av1_probe_result_with_flags` (`L3989–3997`) computes `ok && !withdrawn.load(Acquire)` and prevents a late `true` probe completion from undoing an explicit withdrawal.
- `VIEWER_AV1_WITHDRAWN` is process-lifetime (note P2 above: `set_av1_decode_supported(true)` clears it).

---

## 5. Phase 1.6 Helper Unit Test Coverage Review

`o8c_phase1_6_av1_peer_and_relay_isolation_helper_works` covers:
- `is_av1_active == false`: non-AV1, unknown, and relay with `None` target all allowed.
- `is_av1_active == true`: fresh AV1 allowed; explicit non-AV1, unknown, and stale (`> 8,000ms`) blocked.
- Relay fail-closed: `(av1, Some(av1))` allowed; `(non_av1, Some(av1))`, `(av1, Some(non_av1))`, `(av1, Some(stale))`, `(av1, None)` all blocked.

**Missing unit test cases (minor):**
- Exact TTL boundary (`now - updated == 8_000` vs `8_001`).
- Helper stale with compatible target (`(av1_stale, Some(av1_ok))`).

---

## 6. Constraints Confirmation
- **Read-only audit only:** Zero source, test, config, or existing QA report files edited.
- No staging, commits, push, deploy, release, reset, clean, stash, checkout, or discard performed.
- No tests were executed during this read-only audit; all existing dirty/untracked files preserved untouched.
- AV1 remains opt-in and dormant by default.
