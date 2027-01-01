# Epilod Party — PR1 Corrective Remediation: Strict Read-Only Independent Verification

**Date:** 2026-12-29  
**Mode:** Strict READ-ONLY independent verification (zero source files, tests, configs, binaries, or Cloudflare Workers modified; zero commits, branches, pushes, or deployments).  
**Primary Report Verified:** [VIDEO_STREAMING_PR1_REMEDIATION_REPORT.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/VIDEO_STREAMING_PR1_REMEDIATION_REPORT.md) (`PASS WITH LIMITATIONS`)  
**Previous Failed Audit:** [VIDEO_STREAMING_PR1_POST_IMPLEMENTATION_VERIFICATION.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/VIDEO_STREAMING_PR1_POST_IMPLEMENTATION_VERIFICATION.md) (`FAIL`)

**Final Verdict:** **FAIL**

---

## 1. Exact Files and Diff Scope (Verified Facts)

Verified directly via `git status --short` and `git diff --stat HEAD`:

- **4 PR1/remediation Rust source files modified:**
  - [p2p_stream.rs](file:///d:/My%20Projects/Applications/Epilod-Party/crates/epilod-core/src/p2p_stream.rs): `1,226` changed lines
  - [p2p.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/p2p.rs): `104` changed lines
  - [stream_host.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs): `524` changed lines
  - [stream_viewer.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_viewer.rs): `414` changed lines
- **9 pre-existing dirty frontend files preserved untouched** (`src/components/VideoGlassBackdrop.tsx`, `src/components/WatchRoom.tsx`, `src/components/ui/*`, `src/styles/globals.css`).
- **Combined `git diff --stat HEAD`:** `13 files changed, 2466 insertions(+), 352 deletions(-)`.
- **8 untracked QA reports** under `docs/qa/`.
- No Cloudflare Worker files, dependency manifests, secrets, or release artifacts were modified.

---

## 2. Verified Fixes and Discrepancies

| Claimed Fix | Independent Verification Result | Discrepancy / Note |
|---|---|---|
| **O2-1 (`PKT_PEER_CAPS_RELAY = 0x16`)** | **VERIFIED FIXED** | Host rebuilds `relay_routes` at [stream_host.rs:2832-2843](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs) *before* emitting `PeerCapsRelay` (`:2848-2910`). Helper forwards `PeerCapsRelay` intact and blocks raw unsigned `PeerCaps` at [stream_viewer.rs:1580-1586](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_viewer.rs). |
| **O2-3 (Origin identity validation)** | **VERIFIED FIXED** | Mutable `origin_slot` decoding removed from `RelayForward`. `PeerCapsRelay` binds `wire_room`, `session_id`, `origin_role`, `origin_peer`, `caps_version`, `cap_bits`, `state_bits` under Ed25519 domain `b"epilod-peer-caps-relay-v1"`. Signature is verified **before** `peer_caps.upsert(...)` (`stream_viewer.rs:1517-1563`). |
| **O2-2 (Per-target star-unicast)** | **PARTIALLY FIXED (see defect `SLOT-RENUMBER-SUPPRESS`)** | Global suppression is gone; `should_suppress_proactive_forward_to_target` requires active Host `STATE_HOST_STAR_UNICAST` + fresh Host `SwarmAdvert` + `h.can_reach(target_slot)`. However, canonical slot renumbering on join/leave can misalign a cached Host `SwarmAdvert` bitmask for up to `~1 s` and falsely suppress a Host-unreachable peer. |
| **O1-ProbeReplay (`UploadProbeTracker`)** | **VERIFIED FIXED** | Per-`seq` SHA-256 `probe_id`, `acked_seqs` dedup, `sender_peer == self.target_peer`, `acked_pkts += 1`, `received_bytes.min(sent_len)`, `effective_elapsed_ms(..., 50)` verified in [p2p_stream.rs:3076-3175](file:///d:/My%20Projects/Applications/Epilod-Party/crates/epilod-core/src/p2p_stream.rs) and [stream_host.rs:5779-5865](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs). |
| **O2-4 (Lifecycle event log & registry cap)** | **INCOMPLETE (see defects `LIFECYCLE-OVERFLOW` & `REGISTRY-NON-DET-EVICT`)** | Event log drains on ticks and inbound packets, **but** silently drops events past `128` without signaling overflow to clear `peer_caps`. Registry cap `32` uses non-deterministic `HashMap::iter().min_by_key(...)`. |
| **O3-BurstCap (IPv4 & IPv6 initial burst)** | **PARTIALLY FIXED (see defect `LEDBAT-V6-INIT-BURST`)** | `min_burst` floor in `refill()` is dynamic per `self.ip_udp_overhead_bytes`, **but** `PerPeerLedbatPacer::new()` hardcodes initial `tokens_bytes` to `2,374.0 B` (IPv4), `40 B` short of two full IPv6 wire blocks (`2,414 B`). |
| **B3-1 (`video_host_mask`)** | **VERIFIED FIXED** | `compute_video_host_mask!` is used consistently across all 4 Host swarm checks; `SwarmStatus` epoch-mismatch fast-heal skips video `InitChunk`/`SegmentMeta` for `audio_only_requesters`. |
| **E2E-Batch (Multi-viewer Dual-Tier stability)** | **NOT STABLE (FAIL)** | 3 consecutive unfiltered runs produced **2 PASS (`7/7`), 1 FAIL (`5/7`)** — Run 3 failed both `regression_mixed_speed` and `regression_dual_tier` (Section 7). |

---

## 3. Security Findings (`PeerCapsRelay` & `UploadProbeTracker`)

### `PeerCapsRelay` Security Checklist (Verified From Production Paths)

1. **Helper cannot forge Host capabilities:** Verified when `host_pk` is `Some(pk)` — `verify_peer_caps_relay` runs **before** `peer_caps.upsert` ([stream_viewer.rs:1517-1563](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_viewer.rs)). When `host_pk` is `None`, only direct packets from `peer_key == host_lower` are accepted (`:1530`).
2. **Helper cannot change signed origin identity:** `origin_role` and `origin_peer` are inside the signed canonical message ([p2p_stream.rs:470-488](file:///d:/My%20Projects/Applications/Epilod-Party/crates/epilod-core/src/p2p_stream.rs)).
3. **Stale session relay packet cannot mutate current session state:** `psid != sid_bytes` is rejected at `stream_viewer.rs:1508` (and Host checks `psid != current_sid` at `stream_host.rs:4599`).
4. **Viewer cannot be represented as Host:** `PEER_CAPS_ORIGIN_HOST` requires `origin_peer.is_empty()` (`p2p_stream.rs:549`) and updates only `host_lower` masked to `STATE_HOST_STAR_UNICAST`; `PEER_CAPS_ORIGIN_VIEWER` rejects `origin_peer == host_lower` (`stream_viewer.rs:1550`) and masks to `STATE_VIEWER_AUDIO_ONLY`.
5. **Host capability cannot overwrite helper's own Viewer state:** Relayed Host state always upserts under `&host_lower` (`stream_viewer.rs:1542-1547`), never under `peer_key`. Raw unsigned `PeerCaps` inside `RelayForward` is dropped at `:1581-1583`.
6. **Invalid/malformed signatures rejected safely:** `validate_peer_caps_origin`, `caps_version != PEER_CAPS_VERSION_V1`, `origin_len > 64`, non-UTF8, non-lowercase, and bad Ed25519 signatures all return `Err` / `continue` before mutating state.
7. **Minor observation (non-exploit):** When `local_ed25519_seed` is `None`, Host still sends `PeerCapsRelay` with `host_sig: [0u8; 64]` to direct peers (`stream_host.rs:4638-4644`); viewers with `host_pk = Some(pk)` reject it cleanly.

### `UploadProbeTracker` Checklist (Verified From Production Paths)

- Per-`seq` SHA-256 `probe_id` bound to `seed || seq || attempt` with collision avoidance (`p2p_stream.rs:3110-3123`).
- `sender_peer != self.target_peer`, `received_pkts == 0`, `received_bytes == 0`, unknown `probe_id`, and duplicate `seq` are all rejected (`:3139-3147`).
- `acked_pkts` increments strictly by `1` (`:3148`), never trusting peer-reported `received_pkts > 1`.
- `received_bytes` is clamped to `sent_len` (`:3149`) and cumulative `acked_bytes` is clamped to `sent_bytes` (`:3150`).
- Incomplete probes (`acked_pkts < sent_pkts`) exit only at `deadline` (`900 ms`, [stream_host.rs:5829-5853](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs)); `acked_bytes == 0` does not update `measured_upload_kbps` (`:5855`).
- `effective_elapsed_ms` enforces `>= 50 ms` floor and saturates `u64::MAX` to `u32::MAX` (`p2p_stream.rs:3175`).

---

## 4. Protocol Compatibility Findings

- `PKT_PEER_CAPS = 0x15` remains unchanged for direct 1-hop AEAD-authenticated peers.
- `PKT_PEER_CAPS_RELAY = 0x16` is silently ignored by old decoders (`open_from_addr`).
- `SwarmAdvert.flags` bit `0x80` remains unallocated/reserved.
- `UploadProbe` / `UploadProbeAck` wire layout is unchanged; existing responders echo `probe_id` verbatim.
- **Unverified with real old binary:** Compatibility is verified by code review and single-PC mock-socket harness (`mixed_version_peer_caps_relay_and_star_unicast_local_harness`), not by running an older released binary.

---

## 5. IPv4 / IPv6 Pacing Calculations (Verified Fact)

| Metric | IPv4 (`28 B` IP+UDP) | IPv6 (`48 B` IP+UDP) |
|---|---|---|
| Full `Block` payload | `1,100 B` | `1,100 B` |
| Plaintext header (`31 B`) + AEAD (`28 B`) | `59 B` | `59 B` |
| Full `Block` L3 wire size | **`1,187 B`** | **`1,207 B`** |
| **2-block burst requirement** | **`2,374 B`** | **`2,414 B`** |
| `PerPeerLedbatPacer::new()` initial `tokens_bytes` ([p2p_stream.rs:2496-2499](file:///d:/My%20Projects/Applications/Epilod-Party/crates/epilod-core/src/p2p_stream.rs)) | **`2,374.0 B`** (OK: 2 blocks) | **`2,374.0 B`** (**short by `40 B`**) |
| `refill()` `min_burst` floor ([p2p_stream.rs:2635-2637](file:///d:/My%20Projects/Applications/Epilod-Party/crates/epilod-core/src/p2p_stream.rs)) | `2,374.0 B` | `2,414.0 B` (after `set_ip_udp_overhead_bytes(48)`) |

- **Confirmed discrepancy:** `PerPeerLedbatPacer::new()` does **not** accept `ip_udp_overhead_bytes` and hardcodes `STREAM_IPV4_UDP_OVERHEAD_BYTES`. An IPv6 peer cannot send its initial 2-block burst immediately at `t = 0` (`1,207` consumed → `1,167` left < `1,207`); at `120 kbps` (`15 B/ms`) it waits `ceil(40 / 15) = 3 ms` for refill. Furthermore, `set_ip_udp_overhead_bytes(48)` is only called on `DelayPong` (`stream_host.rs:4315`), so until the first `DelayPong` returns, `min_burst` also stays at `2,374 B`.
- **Voice reserve:** `try_consume_send` still subtracts `STREAM_VOICE_RESERVE_KBPS = 48.0` when `voice_active == true` (`p2p_stream.rs:2621-2625`); the `min_burst` floor changes only burst allowance (`+174 B` IPv4 / `+214 B` IPv6), not sustained refill rate.

---

## 6. Lifecycle Overflow and Registry Findings

1. **`LIFECYCLE-OVERFLOW` (MEDIUM — Verified Defect in [p2p.rs:390-420](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/p2p.rs)):**
   - `peer_lifecycle_events` retains at most `128` entries (`while events.len() > 128 { events.pop_front(); }`).
   - `drain_peer_lifecycle_events_since(cursor)` iterates retained entries and pushes any with `*seq > *cursor` — it **never checks whether `oldest_seq > *cursor + 1`**.
   - If `> 128` events occur before Host or Viewer drains, the evicted peer keys are silently lost, `*cursor` jumps forward, and stale `PeerCaps` entries persist until the `8_000 ms` TTL.
   - *(Read-only fix note: return an overflow flag so callers call `peer_caps.clear()` when `oldest_seq > cursor + 1`.)*
2. **`REGISTRY-NON-DET-EVICT` (LOW — Verified Observation in [p2p_stream.rs:3003-3018](file:///d:/My%20Projects/Applications/Epilod-Party/crates/epilod-core/src/p2p_stream.rs)):**
   - `MAX_PEER_CAPS_REGISTRY_ENTRIES = MAX_SWARM_PEERS * 2 = 32` (2× the `16`-peer swarm cap).
   - On overflow, eviction selects `min_by_key(|(_, &(_, _, ts))| ts)` over `HashMap::iter()`, which is **non-deterministic** when timestamps tie (randomized SipHash iteration order).
   - Under legitimate active rooms (`<= 16` peers), active peers are not evicted.
3. **`SLOT-RENUMBER-SUPPRESS` (MEDIUM — Verified Defect):**
   - `set_canonical_peer_slots` (`p2p.rs:264-282`) clears and renumbers peers alphabetically on join/leave.
   - `should_suppress_proactive_forward_to_target` checks `sched.get_peer(host_slot).can_reach(target_slot)` against the viewer's cached Host `SwarmAdvert`.
   - If a peer joins/leaves on Viewer before Host's next `SwarmAdvert` (~`1 s`), a shifted slot can inherit a previous peer's set bit in `reachable_peers_mask` and **falsely suppress** proactive forwarding to a Host-unreachable peer for up to `~1 s`.

---

## 7. Three Complete Unfiltered `stream_e2e` Batch Results

Executed sequentially via PowerShell loop (`cargo test --manifest-path src-tauri/Cargo.toml --lib stream_e2e -- --nocapture`, no retries, no filtering). Complete logs preserved in scratch dir:

| Run | Exit | Result | Duration | Log File |
|---|---|---|---|---|
| **Run 1** | `0` | **`7 passed; 0 failed`** | `133.29 s` | `.../scratch/e2e_run_1.log` |
| **Run 2** | `0` | **`7 passed; 0 failed`** | `126.26 s` | `.../scratch/e2e_run_2.log` |
| **Run 3** | `101` | **`5 passed; 2 failed`** | `151.88 s` | `.../scratch/e2e_run_3.log` |

### Exact Failures in Run 3 (`e2e_run_3.log`)

1. **`regression_mixed_speed_multi_viewer_zero_starvation_live_e2e` (`stream_e2e.rs:1948:5`):**
   - Panic: `Viewer B should receive >= 3 segments without stalling (got 1)`
   - `[E2E MIXED-A] buf_2500=4566ms, fwd_sent=1076, fwd_dropped=66 (6.1%), segs=8, file_loaded=1, max_time=10.01s, rebuffers=0, rebuffer_ms=0, decode_errs=0`
   - `[E2E MIXED-B] init=true, fwd_sent=1220, fwd_dropped=213 (17.5%), segs=1, have_bm=00000001`
   - `[VB]` `First segment complete (seg=0, bytes=342981, elapsed=53107ms)` (vs `22,091 ms` in Run 1 and `23,759 ms` in Run 2!).
   - Note: Dual-Tier started in all 3 runs (`Run 1: 750k->180k->80k`, `Run 2: 750k->80k`, `Run 3: 750k->110k->80k`). Run 3 was simply `~2.3×` slower delivering `seg=0` to Viewer B (`53.1 s` vs `22–24 s`).
2. **`regression_dual_tier_simulcast_keeps_fast_viewer_hd_while_slow_viewer_stays_smooth_live_e2e` (`stream_e2e.rs:2314:5`):**
   - Panic: `Viewer A must not starve (got 639ms across 1 events)` (threshold: `<= 600 ms`).
   - `[E2E DUAL-TIER-A] buf_4500=3341ms, fwd_sent=1968, fwd_dropped=44 (2.2%), segs=7, post_sizes=[331143, 187814, 184968] avg=234641B, file_loaded=1, max_time=10.01s, rebuffers=1, rebuffer_ms=639, decode_errs=0, dual_tier_active=true`
   - `[E2E DUAL-TIER-B] init=true, fwd_sent=482, fwd_dropped=120 (24.9%), segs=4, low_sizes=[51161, 49099]`

**Conclusion:** The remediation improved multi-viewer stability (2/3 full-batch passes vs 0/2 before remediation), **but** both multi-viewer E2E tests remain **intermittently flaky** (failed **1/3** consecutive unfiltered runs).

---

## 8. Remaining Limitations

- **CGNAT `AudioOnlyRequest` relay path** remains unimplemented (out of scope).
- **Viewer-side upload probing** remains unimplemented (out of scope).
- **No OS network-interface-change event** beyond existing `set_sockets` / `set_sock_v4` rebinds.
- **No real-WAN / two-PC / IPv6-only live test** and **no old-release binary interop run** were executed.
- **Test-gap observation:** `peer_lifecycle_events_track_remove_and_reregister` tests `drain_peer_lifecycle_events_since` directly without testing `> 128` overflow; `star_unicast_per_peer_reachability_all_five_topologies` tests the pure helper without simulating `set_canonical_peer_slots` renumbering races; `ledbat_burst_cap_allows_two_full_wire_blocks_ipv4_and_ipv6_with_voice_reserve` calls `refill` after idle for IPv6 rather than testing the `t = 0` initial IPv6 burst.

---

## 9. Defect Table

| ID | Severity | Location | Status / Evidence |
|---|---|---|---|
| **E2E-Flaky** | **HIGH** | `stream_e2e.rs:1948, 2314` | **OPEN:** Run 3 of 3 consecutive unfiltered batches failed `5/7` (`mixed_speed` `segs=1`, `dual_tier` `639 ms` rebuffer). |
| **LIFECYCLE-OVERFLOW** | **MEDIUM** | `p2p.rs:390-420` | **OPEN:** `peer_lifecycle_events` drops events past `128` without signaling overflow to clear `peer_caps`. |
| **SLOT-RENUMBER-SUPPRESS** | **MEDIUM** | `p2p.rs:264-282`, `stream_viewer.rs:2003-2027` | **OPEN:** Canonical slot renumbering on join/leave can misalign cached Host `SwarmAdvert` bitmasks for up to `~1 s`. |
| **LEDBAT-V6-INIT-BURST** | **LOW/MED** | `p2p_stream.rs:2496-2499`, `stream_host.rs:4315` | **OPEN:** `PerPeerLedbatPacer::new()` hardcodes `2,374 B` (IPv4) instead of `2,414 B` for IPv6 (`40 B` short at `t = 0` until `DelayPong` + refill). |
| **REGISTRY-NON-DET-EVICT** | **LOW** | `p2p_stream.rs:3003-3018` | **OPEN:** `HashMap::iter().min_by_key` tie-breaking is non-deterministic at cap `32`. |

---

## 10. Final Verdict

**FAIL**

While the critical **security and identity defects** (`O2-1`, `O2-3`, `O1-ProbeReplay`, `B3-1`, `O4-Test`) are genuinely fixed and verified from production paths, PR1 remediation **cannot receive PASS** because:
1. **3 consecutive unfiltered `stream_e2e` runs failed 1/3 (`5/7` in Run 3)** on both `regression_mixed_speed_multi_viewer_zero_starvation_live_e2e` (`segs=1`, `seg=0` took `53.1 s`) and `regression_dual_tier_simulcast_keeps_fast_viewer_hd_while_slow_viewer_stays_smooth_live_e2e` (`639 ms` rebuffer vs `600 ms` limit).
2. **Three concrete implementation defects remain open:** `LIFECYCLE-OVERFLOW` (silent missed events past `128`), `SLOT-RENUMBER-SUPPRESS` (transient false suppression on join/leave slot shift), and `LEDBAT-V6-INIT-BURST` (`2,374 B` hardcoded initial tokens vs `2,414 B` IPv6 requirement).

No source code, tests, configs, or Worker files were modified during this verification pass.
