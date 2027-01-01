# O8-C Phase 1.1 — AV1 SmartRemux Runtime Capability Gate Report

- **Date:** 2026-12-31
- **Mode:** Local, uncommitted implementation strictly in [stream_host.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs).
- **AV1 Default Status:** Remains **dormant opt-in**; un-gated `can_smart_remux` still rejects `"av1"`, `HevcNvenc` remains default, and zero wire-protocol/PeerCaps/Worker/O16a/O9 changes were made.

## 1. Actual Runtime Selection Path

1. `start_p2p_stream` tears down any prior session (`self.stop().await`), spawns the P2P task (`spawn_host_p2p_pump`) owning the **authoritative** `PeerCapsRegistry`, then calls `start_internal`.
2. Inside `start_internal`, when `media.video_codec.as_deref() == Some("av1")`, it calls `self.can_start_av1_smart_remux(&file_path, &media, target_kbps).await` instead of `can_smart_remux`.
3. `can_start_av1_smart_remux` sends `HostP2pEvent::CheckAv1SmartRemuxEligibility` with a `oneshot::Sender<bool>` (bounded `150ms` timeout) to the P2P task.
4. The P2P task evaluates `can_smart_remux_for_peers(&path, &media, target_kbps, &transport.list_direct_peers(), &peer_caps, now_ms(), 8_000)` directly against its own authoritative `peer_caps` (zero duplicated cache, zero drift, exact `8_000ms` TTL).
5. The cached `prewarm_next_episode` branch also guards `p.media.video_codec.as_deref() != Some("av1")` so a cached prewarm can never bypass the live AV1 capability gate.
6. If the P2P task is absent, closed, times out, has zero direct peers, or has any unknown/stale/non-AV1 peer, `can_start_av1_smart_remux` fails closed (`false`) and selects `HostEncodeMode::Transcode` (`is_av1_active == false`).

## 2. Runtime Capability Changes & Lifecycle Correctness

- **Non-AV1 peer joins during active AV1 SmartRemux:** Existing P2P `av1_blocked_peers` gate triggers immediate one-shot `FallbackEncoderToHevc` → `fallback_av1_to_hevc` → `HostEncodeMode::Transcode` in a new epoch (`emit_init = true`), clears `remux_keyframes`/`remux_durations`, clears `is_av1_active`.
- **Unknown/stale peer:** Held up to `4_500ms`, then triggers `FallbackEncoderToHevc`.
- **AV1-capable peer disconnects:** Remaining peers continue checked against `peer_caps`; if the last peer leaves, no AV1 segments are transmitted.
- **Peer reconnects without `CAP_VIEWER_AV1`:** Treated as explicit non-AV1 → immediate fallback.
- **Stop / failed startup:** `self.stop().await` clears `is_av1_active` and tears down `p2p_tx`/`p2p_task`.

## 3. Exact Validation Results

- **Focused tests (11/11 PASS, `0.41s`):**
  `cargo test -p epilod-party --lib -- --nocapture o8c_phase1 o16b_ can_smart_remux o9_abr_cold_start_tracker_ dual_tier_exit_hysteresis_ b3_2_`
  - Includes new `o8c_phase1_1_runtime_gate_queries_authoritative_registry_and_fails_closed` verifying: no P2P task, dropped receiver, empty peer set, all-AV1 peer, mixed-capability peer join, non-AV1 peer disconnect, stale expiry, reconnect without/with AV1, HEVC unaffected, and `stop()` clearing `is_av1_active`.
- **Full non-E2E `epilod-party` lib suite:**
  `cargo test -p epilod-party --lib -- --skip stream_e2e::`
  → **346 passed; 0 failed; 6 ignored** (`38.89s`).
- **`cargo check -p epilod-core -p epilod-party --tests`:** **`RC=0`** (only the 3 pre-existing dead-code warnings).
- **`git -c core.whitespace=cr-at-eol diff --check -- src-tauri/src/stream_host.rs`:** **`RC=0`**.

## 4. Remaining Limitations

- Live single-PC AV1 SmartRemux HLS E2E (start → seek → EOF + live mid-session non-AV1 peer join fallback) has not yet been added to `stream_e2e.rs`.
- On brand-new session startup before any remote peer sends `PeerCaps`, the authoritative registry is empty so `can_start_av1_smart_remux` intentionally fails closed to `Transcode` (safe default; no AV1 while waiting).
- 10-bit SDR AV1 and HDR10/HLG AV1 (`av1_metadata`) remain deferred to Phase 2.

## 5. Verdict

**`PASS WITH LIMITATIONS`** — runtime gate is cleanly wired to the authoritative `PeerCapsRegistry` with zero duplicate cache, strict fail-closed semantics, and full non-E2E regression pass (`346/346`).
