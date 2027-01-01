# Epilod Party — PR1 Implementation-Readiness Audit (`O1`–`O4`)

> **Scope:** Strictly read-only implementation-readiness audit for **PR1: P0 Transport & Swarm Correctness**.
> **Zero source code, configurations, protocol definitions, dependencies, tests, binaries, or Cloudflare Workers were modified.** No branches or commits were created.
> **Note:** Describing a proposed minimal patch in this document does **not** mean any finding is fixed.
> **Source Baseline:** Verified directly against:
> - [`docs/qa/VIDEO_STREAMING_ARCHITECTURE_DEEP_DIVE.md`](VIDEO_STREAMING_ARCHITECTURE_DEEP_DIVE.md) (Phase 1)
> - [`docs/qa/VIDEO_STREAMING_EFFICIENCY_RESEARCH.md`](VIDEO_STREAMING_EFFICIENCY_RESEARCH.md) (Phase 2)
> - [`docs/qa/VIDEO_STREAMING_PHASE3_EXPERIMENTAL_VALIDATION.md`](VIDEO_STREAMING_PHASE3_EXPERIMENTAL_VALIDATION.md) (Phase 3)
> - Current repository source (`src-tauri/src/p2p.rs`, `src-tauri/src/stream_host.rs`, `src-tauri/src/stream_viewer.rs`, `src-tauri/src/stream_soak.rs`, `crates/epilod-core/src/p2p_stream.rs`).

---

## Executive Readiness Verdict

**Conditional GO — PR1 is safe to implement as ONE isolated change set once Blockers B1–B3 (in the final section) are explicitly signed off.**

| Finding | Readiness Status | Wire Change? | Biggest Audit Catch (Not in Phase 2/3) |
|---|---|---|---|
| **O1** — Upload Measurement Clobber | **Ready now** | No | `set_measured_upload_kbps` is called **only by the Host** (`stream_host.rs:5487`); viewers never probe upload, so O1 alone does not fix unprobed viewer `1000 kbps` adverts. |
| **O2** — Swarm Forwarding & `AudioOnly` | **Gated on B1 & B3** | **Yes** (`0x80` bit) | (1) `SWARM_FLAG_*` has **only 1 free bit (`0x80`) left**; (2) positive `host_striping` flag would **stall Old Host + New Viewer rooms** — must invert to `SWARM_FLAG_HOST_STAR_UNICAST = 0x80`; (3) Host `host_mask` (`stream_host.rs:2359`) fails to exclude `audio_only_requesters`/`low_tier_peers`, creating a live video-stripe blackhole bug. |
| **O3** — LEDBAT Wire-Byte Accounting | **Ready now** | No | **3 viewer-side `+ 48` pacing sites** (`stream_viewer.rs:1484, 1541, 1878`) and `p2p_stream.rs:2202` (`+ 64`) were missed in Phase 2/3; `FecBlock`/`SegmentMeta`/`RelayForward` each have distinct wire overhead (`+91`/`187`/`+61` IPv4). |
| **O4** — FEC Group Limit | **Ready now** | No | `resolve_pending_fec` runs on every block/FEC arrival and immediately `swap_remove`s groups with `<= 1` missing block, so the 64-group cap only triggers under **simultaneously unresolved** burst loss/reordering, not unconditionally at `1,450–2,000k`. |

---

## Finding O1 — Upload Measurement Clobber

### 1. Exact File / Function / Line References
- `src-tauri/src/p2p.rs:149-150` — `StreamTransportHandle::{est_upload_kbps, measured_upload_kbps}`
- `src-tauri/src/p2p.rs:176-177` — Initial values (`UplinkBandwidthTracker::INITIAL_KBPS = 1000` and `0`)
- `src-tauri/src/p2p.rs:195-209` — `local_upload_kbps()`, `set_measured_upload_kbps()`, `measured_upload_kbps()`
- `src-tauri/src/p2p.rs:590, 645, 746, 763-768` — Voice handle's separate `est_upload_kbps: AtomicU32`
- `src-tauri/src/p2p.rs:2611-2620, 2843-2844, 3486, 3563, 8571` — Voice relay cap, voice state broadcasts, and `UplinkBandwidthTracker::observe_network` write (reads/writes `voice_handle.est_upload_kbps` directly)
- `src-tauri/src/p2p.rs:8160-8163` — 120 ms mirror tick overwriting `voice_handle.stream.est_upload_kbps` from `voice_handle.est_upload_kbps`
- `src-tauri/src/p2p.rs:22908-22915` — Existing unit test `measured_upload_kbps_starts_zero_until_explicitly_probed`
- **Only writer to `set_measured_upload_kbps`:** `src-tauri/src/stream_host.rs:5487` (`StreamHostController::probe_upload`)
- **Readers of `measured_upload_kbps()`:** `src-tauri/src/stream_host.rs:2026, 5569` (2 startup sites)
- **Readers of `local_upload_kbps()` (12 runtime sites):**
  - Host (5): `src-tauri/src/stream_host.rs:2731, 2782, 5355, 5408, 5497`
  - Viewer (7): `src-tauri/src/stream_viewer.rs:612, 895, 997, 1028, 1471, 1535, 1854`
- **Direct field writes in soak tests:** `src-tauri/src/stream_soak.rs:1093, 1136` (`est_upload_kbps.store(...)`)

### 2. Current Behavior Verified from Source
- `set_measured_upload_kbps(kbps)` (`p2p.rs:201-205`) clamps `kbps` to `120..=50_000` and stores it into **both** `self.measured_upload_kbps` and `self.est_upload_kbps`.
- Every `120 ms`, `p2p.rs:8160-8163` unconditionally overwrites `voice_handle.stream.est_upload_kbps` with `voice_handle.est_upload_kbps`.
- When voice is OFF, `voice_handle.est_upload_kbps` stays at `1000` kbps (`UplinkBandwidthTracker::INITIAL_KBPS`), so within `120 ms` all 12 `local_upload_kbps()` call sites lose the probed stream value.
- Voice code (`compute_relay_stream_cap` at `:2843`, broadcasts at `:3486, :3563`, tracker update at `:8571`) reads/writes **`voice_handle.est_upload_kbps` directly** and never reads `voice_handle.stream.*`.

### 3. Phase 3 Experimental Evidence
- In Phase 3 Experiment 5 (`n5_asymmetric_clobber`, `e5/results.json`), advertising a clobbered `1000 kbps` falsely promoted all 5 peers to mirrors (`mir = 5`), whereas using true measured upload capacities properly excluded the `300 kbps` ADSL peer (`mir = 4`).

### 4. Root Cause
`StreamTransportHandle::local_upload_kbps()` reads `self.est_upload_kbps`, conflating the voice-mirrored fallback (overwritten every `120 ms`) with the stream-probed measurement (`self.measured_upload_kbps`).

### 5. Proposed Minimal Fix
- Leave `voice_handle.est_upload_kbps`, `p2p.rs:8571`, and the `120 ms` mirror at `p2p.rs:8160-8163` untouched (100% preserves voice behavior).
- In `set_measured_upload_kbps` (`p2p.rs:201-205`), write **only** `self.measured_upload_kbps` (remove the redundant store to `self.est_upload_kbps`).
- In `local_upload_kbps()` (`p2p.rs:195-199`), prefer `measured_upload_kbps` when non-zero, falling back to `est_upload_kbps`:
  ```rust
  let m = self.measured_upload_kbps.load(Ordering::Relaxed);
  let v = if m > 0 { m } else { self.est_upload_kbps.load(Ordering::Relaxed) };
  v.min(u16::MAX as u32) as u16
  ```
- Add `clear_measured_upload_kbps()` and invoke it on session stop / room leave / interface change so a stale fiber probe cannot persist after switching to a mobile hotspot.
- **Concurrency & ordering:** `AtomicU32` with `Ordering::Relaxed` is sufficient for a standalone scalar telemetry value; there is no lock or multi-field invariant.

### 6. Compatibility Implications
- Purely local Rust state fix. **Zero wire changes**; 100% compatible with older clients.
- Preserves existing `stream_soak.rs:1093, 1136` direct `est_upload_kbps.store(...)` tests (since `measured_upload_kbps == 0` in soak tests, `local_upload_kbps()` reads `est_upload_kbps` unchanged).

### 7. Security & Resource-Exhaustion Implications
- `clamp(120, 50_000)` prevents zero/overflow.
- **Hardening note:** In `stream_host.rs:5476`, `acked_bytes = acked_bytes.saturating_add(received_bytes)` trusts the peer-reported `UploadProbeAck.received_bytes`. A malicious peer could forge a large `received_bytes` value to inflate `measured_upload_kbps`; bounding `acked_bytes <= sent as u32 * 1_100` closes that vector cleanly.

### 8. Required Unit / Integration / Regression Tests
- Extend `p2p.rs:22908` (`measured_upload_kbps_starts_zero_until_explicitly_probed`) to confirm:
  1. `set_measured_upload_kbps(250)` survives a subsequent `th.est_upload_kbps.store(1_000, Ordering::Relaxed)` (simulating the `120 ms` voice tick).
  2. When `measured_upload_kbps == 0`, `local_upload_kbps()` falls back to `est_upload_kbps`.
  3. `clear_measured_upload_kbps()` resets to `0` and restores fallback.
  4. `compute_relay_stream_cap` / voice tests remain unaffected.

### 9. Acceptance Criteria
- Host `local_upload_kbps()` retains its probed value indefinitely across `120 ms` voice-mirror ticks.
- Unprobed nodes fall back cleanly to `est_upload_kbps` (never returning `0`).
- Zero regressions to voice relay caps or voice state broadcasts.

### 10. Disagreements Between Phase 2/3 Reports and Actual Source Code
- **CRITICAL DISAGREEMENT:** Phase 2 and Phase 3 claimed fixing O1 resolves `300 kbps` ADSL **viewers** advertising `1000 kbps` in `SwarmAdvert`. **Actual source shows `set_measured_upload_kbps` has only one call site (`stream_host.rs:5487`, host `probe_upload`). Viewers never call `probe_upload` or `set_measured_upload_kbps`.** Thus O1 alone fixes **Hosts** (host `SwarmAdvert`, `< 900k` fast mirror promotion, `recommend_better_host`, host stats DTO), **not** unprobed viewers. Viewer upload accuracy requires a dedicated viewer-side upload probe or sustained-egress EWMA in a follow-up PR (see **Blocker B2**).

---

## Finding O2 — Swarm Forwarding and `AudioOnly`

### 1. Exact File / Function / Line References
- `src-tauri/src/stream_viewer.rs:1827-1887` — `StreamPacket::Block` handler, `audio_only_mode` drop (`:1835-1837`), and unconditional proactive peer forwarding (`:1841-1887`)
- `src-tauri/src/stream_viewer.rs:863-903, 963-1002` — Viewer `SwarmAdvert` emission and `AudioOnlyRequest` (sent only to `host_lower`)
- `src-tauri/src/stream_viewer.rs:1330-1370` — Receiving `SwarmAdvert` from host and sibling peers
- `src-tauri/src/stream_host.rs:2344-2365` — `peers` filtering out `audio_only_requesters`/`low_tier_peers`, and **`host_mask = transport.reachable_peers_mask()` at `:2359` (does NOT exclude `audio_only_requesters` or `low_tier_peers`)**
- `src-tauri/src/stream_host.rs:2565-2600` — `assign_host_stripe_targets(sidx, total_blocks, host_mask)`
- `src-tauri/src/stream_host.rs:2761-2785` — Host `SwarmAdvert` (`peer_slot: 0`) flag construction
- `crates/epilod-core/src/p2p_stream.rs:41-47` — `SWARM_FLAG_*` bit allocations (**7 of 8 bits used; only `0x80` free**)
- `crates/epilod-core/src/p2p_stream.rs:2695-2710` — `SwarmScheduler::has_healthy_mesh`
- `crates/epilod-core/src/p2p_stream.rs:2825-2918` — `SwarmScheduler::assign_host_stripe_targets` (partial-mesh multi-holder coverage loop at `:2898-2915`)

### 2. Current Behavior Verified from Source
- Whenever a viewer receives a `Block` from `host_lower` (`!DataSaver && !on_battery`), it immediately forwards that block to **every** other direct peer whose `SwarmAdvert` does not yet mark the completed segment (`!has_segment(seg_idx)`), regardless of whether the Host is striping (`use_swarm == true`) or unicasting (`use_swarm == false`), and regardless of whether the target peer is in `AudioOnly` mode.
- **Hidden Host-Side Bug:** `stream_host.rs:2359` computes `host_mask = transport.reachable_peers_mask()` *without* excluding `audio_only_requesters` or `low_tier_peers`. Because `AudioOnly` viewers continue sending `SwarmAdvert` every `1 s` (`stream_viewer.rs:990-999`), the Host can still assign video stripes to an `AudioOnly` peer (which silently drops them at `stream_viewer.rs:1835-1837`), blackholing those stripes for the swarm until NACK timeout.
- In partial meshes, `assign_host_stripe_targets` (`p2p_stream.rs:2898-2915`) intentionally emits multiple direct targets `[primary, extra_1, ...]` so every direct viewer is within 1 hop of some holder.

### 3. Phase 3 Experimental Evidence
- Experiment 5 (`e5/results.json`) measured:
  - `star_with_leak` explodes total traffic as **`N²`**: `N=2: 4.00×`, `N=3: 9.00×`, `N=5: 25.00×`, `N=10: 100.00×`.
  - `n5_loss_5pct` triggers star fallback flood (`25.25×` → `5.25×`).
  - `n5_audio_only_peer` wasted `514` video blocks pushed to the `AudioOnly` peer (`0` when filtered).
  - Naive single-primary forwarding on partial meshes **increased Host upload** (`n5_partial_mesh: 2.00× → 3.00×`, `n10_partial_mesh: 4.72× → 8.00×`).

### 4. Root Cause
1. Viewers have no signal telling them whether the Host is currently in star unicast (`use_swarm == false`) vs mesh striping (`use_swarm == true`).
2. Viewers have no signal identifying which sibling peers are in `AudioOnly` mode.
3. Host `host_mask` does not filter out `audio_only_requesters` or `low_tier_peers`.
4. `SwarmAdvert.flags` is a `u8` with only `1` bit (`0x80`) unused.

### 5. Proposed Minimal Fix (Compatibility-Safe & Partial-Mesh-Safe)
- **Host side (`stream_host.rs`):**
  1. Build `video_host_mask` excluding `audio_only_requesters` and `low_tier_peers` before calling `has_healthy_mesh` (`:2360`) and `assign_host_stripe_targets` (`:2566`).
  2. **Invert flag polarity:** Define **`SWARM_FLAG_HOST_STAR_UNICAST = 0x80`** (set **only** on Host `SwarmAdvert` `peer_slot == 0` when `!use_swarm`, including `peers.len() <= 1`, CGNAT, or loss fallback).
- **Viewer side (`stream_viewer.rs`):**
  1. Track `host_star_unicast: bool` exclusively from authenticated `peer_key == host_lower` `SwarmAdvert` packets (bit `0x80`).
  2. When `host_star_unicast == true`, **suppress proactive forwarding completely** (eliminates `O(N²)` star/loss-fallback floods).
  3. When `host_star_unicast == false`, **preserve existing 1-hop proactive forwarding** — keeping `assign_host_stripe_targets`'s multi-holder partial-mesh coverage invariant intact (zero stalled viewers, zero host-upload inflation).
  4. **Role-scoped `AudioOnly` skip (requires Blocker B1 sign-off):** On viewer adverts (`peer_key != host_lower`), reuse `0x80` as `SWARM_FLAG_AUDIO_ONLY` so sibling viewers skip pushing video blocks to `AudioOnly` peers. (Also verify `nack_tick` skips video NACK/Pull when `audio_only_mode == true`; see **Blocker B3**.)

### 6. Compatibility Implications
- **New Host + Old Viewer:** Old viewer ignores unknown bit `0x80` without error; behavior is unchanged.
- **Old Host + New Viewer:** Old Host never sets `0x80` → `host_star_unicast == false` → new viewer keeps proactive forwarding → **zero stalls during Old Host striping**. *(Using a positive `host_striping` bit would have broken Old Host + New Viewer rooms.)*
- **New Host + New Viewer:** Zero `O(N²)` flood in star/loss fallback, full partial-mesh reachability during striping, zero video pushed to `AudioOnly` peers.

### 7. Security & Resource-Exhaustion Implications
- Eliminates `O(N²)` self-DDoS amplification on viewer uplinks (up to `100×` at `N=10`).
- `host_star_unicast` is accepted only from the AEAD-authenticated `peer_key == host_lower`, preventing spoofed shutdown of swarm forwarding.

### 8. Required Unit / Integration / Regression Tests
- Mixed-version matrix tests: Old Host + New Viewer (striping), New Host (star) + New Viewer, New Host + Old Viewer.
- `50%` partial-mesh ring test confirming `100%` block delivery with no Host upload regression.
- `AudioOnly` test confirming Host excludes `audio_only_requesters` from `video_host_mask` and viewers push `0` video blocks to `AudioOnly` peers.
- `cargo check -p epilod-core --no-default-features`.

### 9. Acceptance Criteria
- `star_with_leak` and `n5_loss_5pct` produce `0` duplicate proactive pushes (`total == N×`).
- Partial meshes maintain `100%` delivery with no Host upload increase.
- `AudioOnly` peers never receive striped video assignments or proactive video pushes.
- Old Host + New Viewer striping rooms experience zero stalls.

### 10. Disagreements Between Phase 2/3 Reports and Actual Source Code
1. **Flag polarity stall hazard:** Phase 2/3 proposed a positive `host_striping` bit; on Old Host + New Viewer rooms, that bit would be absent (`false`), disabling proactive forwarding during Old Host striping and stalling viewers up to `3 s` per segment. Must invert to `SWARM_FLAG_HOST_STAR_UNICAST`.
2. **`u8` flag bit exhaustion:** Phase 2/3 assumed ample free `SWARM_FLAG_*` bits; `p2p_stream.rs:41-47` shows **`7/8` bits are already allocated** (`0x01..=0x40`). Only `0x80` remains.
3. **Partial-mesh & Host `host_mask` catch:** Phase 3's E5 simulator restricted forwarding to `tlist[0]` only, breaking `assign_host_stripe_targets`'s multi-holder invariant and causing the `2× → 3×` host upload spike. Meanwhile, actual `stream_host.rs:2359` fails to exclude `audio_only_requesters`/`low_tier_peers` from `host_mask`, risking video-stripe blackholes.

---

## Finding O3 — LEDBAT Wire-Byte Accounting

### 1. Exact File / Function / Line References
- Transport: `src-tauri/src/p2p.rs:137` (`peer_addrs`), `:494-525` (`send_packet` — direct IPv4/IPv6 UDP only, never TURN).
- Wire framing (`crates/epilod-core/src/p2p_stream.rs`): `:13-17` (`STREAM_HEADER_BYTES = 12`, `STREAM_AEAD_TAG_BYTES = 16`), `:742-750` (`SegmentMeta = 131 B`), `:766-773` (`Block = 31 B + data`), `:889-893` (`RelayForward = 5 B + payload`), `:1004-1011` (`AudioBlock = 31 B + data`), `:1045-1055` (`FecBlock = 35 B + data`).
- **Host pacing sites (10):** `src-tauri/src/stream_host.rs:2226, 2236, 2244, 2426, 2585, 2607, 2620, 4415, 4499, 4588`.
- **Viewer pacing sites (3 — missed in Phase 2/3):** `src-tauri/src/stream_viewer.rs:1484, 1541, 1878`.
- Pacer & voice reserve (`crates/epilod-core/src/p2p_stream.rs`): `:2201-2206` (`low_rate_pkt_ms` uses `+ 64`), `:2245-2276` (`refill` / `try_consume`), `:2310-2320` (`set_voice_active` → `40 ms` target), `:2413-2421` (`try_consume_send` deducting `STREAM_VOICE_RESERVE_KBPS = 48.0`, floor `120.0`).

### 2. Current Behavior Verified from Source
Current code charges `chunk.len() + 48` (`Block`/`AudioBlock`), `g.data.len() + 56` (`FecBlock`), `payload.len() + 56` (`RelayForward`), and `180` (`SegmentMeta`), ignoring IPv4 vs IPv6 and undercounting even UDP payload (`+59 B` for `Block`, `+63 B` for `FecBlock`).

### 3. Phase 3 Experimental Evidence
- Experiment 6 (`e6/results.json`, `RTT = 80 ms`) showed fixing `+48 B → +87 B` IPv4 reduced max queue delay by **`-62.1%` (`106.3 → 40.3 ms` at `350k`)**, **`-87.6%` (`108.7 → 13.5 ms` at `750k`)**, and **`-93.6%` (`97.8 → 6.3 ms` at `1,500k`)**.

### 4. Root Cause
Hardcoded magic constants omitted plaintext headers, `28 B` AEAD (`12 + 16`), and `28 B` IPv4/UDP (`48 B` IPv6/UDP). Exact L3 wire sizes:

| Packet Type | Plaintext Overhead | Outer + AEAD | UDP Payload | **IPv4 Wire (`+28`)** | **IPv6 Wire (`+48`)** | Current Charged |
|---|---:|---:|---:|---:|---:|---:|
| `Block` / `AudioBlock` | `+31 B` | `+28 B` | `+59 B` | **`+87 B`** | **`+107 B`** | `+48 B` |
| `FecBlock` | `+35 B` | `+28 B` | `+63 B` | **`+91 B`** | **`+111 B`** | `+56 B` |
| `SegmentMeta` | `131 B` | `+28 B` | `159 B` | **`187 B`** | **`207 B`** | `180 B` |
| `RelayForward` | `+5 B` | `+28 B` | `+33 B` | **`+61 B`** | **`+81 B`** | `+56 B` |

*(L2 framing — `18 B` Ethernet+FCS / `+8 B` PPPoE — is intentionally excluded per RFC 6817 LEDBAT / RFC 9002 QUIC L3 convention; the delay loop absorbs residual 1–2% L2 variance.)*

### 5. Proposed Minimal Fix
- Add `pub fn peer_ip_udp_overhead_bytes(&self, peer_key_lower: &str) -> usize` on `StreamTransportHandle` returning `48` if `addr.is_ipv6()` else `28`.
- Add pure L3 wire-size helpers in `epilod_core::p2p_stream` (`wire_bytes_block`, `wire_bytes_fec`, `wire_bytes_segment_meta`, `wire_bytes_relay_forward`) using `saturating_add`.
- Update all **10 host sites** (`stream_host.rs`), all **3 viewer sites** (`stream_viewer.rs:1484, 1541, 1878`), and `p2p_stream.rs:2202` (`+ 64 → + 87`).
- **Under-utilization & voice:** At `STREAM_MIN_BITRATE_KBPS = 120.0`, net media payload moves from `115.0` → `111.2 kbps` IPv4 (`-3.3%`, still above `80k` video + `24k` audio = `104k`). On uncongested links LEDBAT ramps up `+12%/RTT` to full capacity — no under-utilization. Co-located voice (`48 kbps` reserve + `40 ms` target queue) is *better* protected because video stops oversending by `3.3–4.9%`.

### 6. Compatibility Implications
Purely local sender pacing math — **zero wire changes**, 100% compatible with existing peers.

### 7. Security & Resource-Exhaustion Implications
Reduces bufferbloat and router tail-drop risk; `saturating_add` eliminates overflow risk.

### 8. Required Unit / Integration / Regression Tests
- Exact byte-equality unit tests asserting every `wire_bytes_*` helper equals `StreamCrypto::seal(&pkt.encode()?).len() + 28` (IPv4) and `+ 48` (IPv6).
- Queue-delay regression test confirming no starvation at `STREAM_MIN_BITRATE_KBPS = 120.0` with `voice_active = true`.
- Verify existing `p2p_stream.rs:4252-4255` tests pass unchanged.

### 9. Acceptance Criteria
All 13 host+viewer call sites + `p2p_stream.rs:2202` use exact IPv4/IPv6 L3 wire bytes matching sealed packet length to the byte; `cargo check -p epilod-core --no-default-features` exits `0`.

### 10. Disagreements Between Phase 2/3 Reports and Actual Source Code
- Phase 2/3 missed **3 viewer-side `+ 48` pacing sites** (`stream_viewer.rs:1484, 1541, 1878`) and `p2p_stream.rs:2202` (`+ 64`).
- Phase 2/3 generalized `+87/+107 B` instead of distinct per-packet framing (`FecBlock` `+91/+111 B`, `SegmentMeta` `187/207 B`, `RelayForward` `+61/+81 B`).

---

## Finding O4 — FEC Group Limit

### 1. Exact File / Function / Line References
- `crates/epilod-core/src/p2p_stream.rs:25` (`MAX_IN_FLIGHT_SEGMENTS_PER_VIEWER = 8`), `:29` (`MAX_STREAM_SEGMENT_BYTES = 4 * 1024 * 1024`)
- `crates/epilod-core/src/p2p_stream.rs:1575-1645` (`generate_interleaved_xor_fec`, `select_fec_group_size`)
- `crates/epilod-core/src/p2p_stream.rs:1647` (`MAX_FEC_GROUPS_PER_SEGMENT = 64`)
- `crates/epilod-core/src/p2p_stream.rs:1657-1730` (`resolve_pending_fec`)
- `crates/epilod-core/src/p2p_stream.rs:1919-1921` (`insert_block` calls `resolve_pending_fec`)
- `crates/epilod-core/src/p2p_stream.rs:1940-2002` (`insert_fec_block` cap check at `:1978`)
- `src-tauri/src/stream_host.rs:2189-2204, 2242-2265` (interleaved FEC emission after each group's `last_block`)

### 2. Current Behavior Verified from Source
- `insert_fec_block` strictly validates `total_blocks`, `stride ∈ 1..=8`, `count ∈ 2..=16`, `last_covered < total_blocks`, `1 <= data.len() <= 1100`, and `xor_len <= 2047`.
- At `:1978`, when `!already_stored && seg.fec_groups.len() < 64`, it pushes `PendingFecGroup` and calls `resolve_pending_fec(seg)`.
- When `seg.fec_groups.len() >= 64`, it **silently ignores** the incoming FEC packet (`Ok(AssembleResult::Pending)`), even if that packet has `missing_count == 1` and could resolve immediately without being retained.

### 3. Phase 3 Experimental Evidence
- Experiment 6 (`o4_fec_cap`) confirmed `generate_interleaved_xor_fec` produces `84` groups at `1,450k` (`>6%` loss) and `116` groups at `2,000k` (`>6%` loss), and `88` groups at `2,000k` (`2%` loss).

### 4. Root Cause
The static `64`-group pending buffer cap is undersized for high-bitrate (`>= 1.4 Mbps`) or future variable-GOP Smart Remux segments during burst loss / heavy reordering, and the cap check runs *before* checking whether the incoming FEC packet can resolve immediately.

### 5. Proposed Minimal Fix
- Replace the static cap with a dynamically bounded limit:
  ```rust
  fn max_pending_fec_groups(total_blocks: u16) -> usize {
      (total_blocks as usize / 2).clamp(64, 192)
  }
  ```
- **Zero-allocation safeguard:** When `seg.fec_groups.len() >= cap`, still check if the incoming FEC block has `missing_count == 1`; if so, recover the missing block directly in place without pushing into `seg.fec_groups`.
- **Memory & CPU:** Worst-case RAM across all `8` in-flight segments at cap `192` is `8 × 192 × ~1,140 B ≈ 1.75 MiB` (`1.17 MiB` at `128`). Worst-case CPU per incoming block in `resolve_pending_fec` is `O(G × count)` ≤ `192 × 16 = 3,072` bool checks (`~2–3 µs`).
- **Overflow / bounds check:** `last_covered = (start_block as usize) + ((count as usize) - 1) * (stride as usize)` maxes at `65,655` (overflow-proof); `m_expected_len <= group.data.len()` and `copy_len = b_len.min(m_expected_len)` (`:1697-1711`) prevent out-of-bounds panics.

### 6. Compatibility Implications
Purely receiver-side assembler limit — **100% wire-compatible** with all existing hosts and viewers.

### 7. Security & Resource-Exhaustion Implications
`insert_fec_block` is reachable only after AEAD authentication (`StreamCrypto::open`) and Ed25519 segment metadata verification (`accept_meta`). `clamp(64, 192)` caps worst-case RAM to `<= 1.75 MiB` even on `4 MiB` authenticated segments.

### 8. Required Unit / Integration / Regression Tests
- Burst-loss / reordered-FEC test at `1,450k` and `2,000k` proving groups `64..116` recover missing blocks instead of dropping.
- Test confirming an immediately-resolvable (`missing_count == 1`) FEC packet still recovers when `seg.fec_groups.len() == cap`.
- Boundary/malformed-input test (`start_block = u16::MAX`, `stride = 8`, `count = 16`, `xor_len = 2048`, `data.len() = 0` or `1101`) asserting `Err(...)` with zero panics.
- `cargo check -p epilod-core --no-default-features`.

### 9. Acceptance Criteria
Zero silent drops of resolvable FEC groups up to `2,000k` under heavy burst reordering; worst-case RAM bounded `<= 1.75 MiB`; zero panics/overflows on malformed inputs.

### 10. Disagreements Between Phase 2/3 Reports and Actual Source Code
- **IMPORTANT DISAGREEMENT:** Phase 2 and Phase 3 (`o4_fec_cap`) treated every generated group above `64` (`20/84` at `1,450k`, `52/116` at `2,000k`) as unconditionally dropped. In actual source, `resolve_pending_fec(seg)` runs on **every block and FEC arrival** (`p2p_stream.rs:1919-1921, 1986`), immediately `swap_remove`ing resolved (`0` missing) and recovered (`1` missing) groups. Under normal in-order arrival with isolated single-block loss, `seg.fec_groups.len()` stays near `0`. The cap only fires when `>= 64` groups are **simultaneously unresolved** (`>= 2` missing blocks each, severe burst loss, or heavy reordering).

---

## Final PR1 Implementation Order, Dependencies, Risks & Blockers

### Recommended Implementation Order
1. **O4** (`crates/epilod-core/src/p2p_stream.rs` only — self-contained, zero protocol risk).
2. **O3** (`p2p_stream.rs` helpers + `p2p.rs` `peer_ip_udp_overhead_bytes` + all 10 `stream_host.rs` & 3 `stream_viewer.rs` sites).
3. **O1** (`p2p.rs` `StreamTransportHandle` separation + `clear_measured_upload_kbps` + `UploadProbeAck` byte bound).
4. **O2** (`p2p_stream.rs` `SWARM_FLAG_HOST_STAR_UNICAST = 0x80` + `stream_host.rs:2359` `video_host_mask` exclusion + `stream_viewer.rs` star-gate & `AudioOnly` filtering).

### Dependencies Between O1–O4
- **`O1 → O2`:** Accurate Host upload drives `update_mirrors_for_host_upload` (`< 900k` fast mirror promotion) and `use_swarm` decisions.
- **`O3 → O2`:** Viewer proactive forwarding (`stream_viewer.rs:1878`) shares `peer_pacer.try_consume` cost calculation with `O3`.
- **`O4`** is fully independent of `O1–O3`.

### Shared-State & Protocol Risks
- **`SwarmAdvert.flags: u8` bit exhaustion:** Allocating `0x80` consumes the **last remaining bit**, leaving `0` bits for PR3/PR4/PR6 features (AV1 capability, compact headers, variable GOP).
- **Soak test compatibility:** `stream_soak.rs:1093, 1136` writes `est_upload_kbps` directly; keeping `est_upload_kbps` as the `measured == 0` fallback preserves all soak tests.
- **Mixed-version stall hazard:** Must use inverted `SWARM_FLAG_HOST_STAR_UNICAST` polarity so Old Host + New Viewer rooms retain proactive forwarding.

### Explicit Pre-Coding Blockers (Resolve Before Writing Code)
1. **Blocker B1 (`SwarmAdvert.flags` bit `0x80` budget):** Decide whether PR1 consumes the final bit `0x80` as role-scoped (`HOST_STAR_UNICAST` on Host / `AUDIO_ONLY` on Viewer) — accepting that PR4/PR6 will require a new capability packet or extended advert — **or** reserve `0x80` as an extension/version indicator now.
2. **Blocker B2 (Viewer upload probe scope for O1):** Confirm PR1 accepts that unprobed viewers remain on the `est_upload_kbps` fallback (`1000 kbps` when voice is off) until a dedicated viewer-side upload probe or egress EWMA is scoped in a follow-up PR.
3. **Blocker B3 (`AudioOnly` viewer NACK/Pull audit):** Confirm `stream_viewer.rs` `nack_tick` skips video NACK/Pull requests whenever `audio_only_mode == true` before finalizing `O2`.

---

*End of PR1 Implementation-Readiness Audit — strictly read-only inspection.*
