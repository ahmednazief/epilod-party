# Epilod Party — PR1 Final Blocker-Resolution Audit (`B1`, `B2`, `B3`)

> **Scope:** Strictly read-only final blocker-resolution audit for **PR1 (`O1`–`O4`)**.
> **No source code, tests, configurations, protocol definitions, dependencies, binaries, existing documentation, or Cloudflare resources were modified.** No branches or commits were created.
> **Note:** No fix described in this document has been implemented.
> **Preceding report:** [`docs/qa/VIDEO_STREAMING_PR1_IMPLEMENTATION_READINESS.md`](VIDEO_STREAMING_PR1_IMPLEMENTATION_READINESS.md)

---

## 1. Executive Verdict

**Verdict: `GO`** — **PR1 (`O1`–`O4`) is ready to implement as ONE isolated change set** using the concrete resolutions for **B1**, **B2**, and **B3** below.

| Blocker | Resolution | PR1 Impact |
|---|---|---|
| **B1** — `SwarmAdvert` Flag Budget | **RESOLVED** — Freeze `SwarmAdvert.flags` at `0x01..=0x40` (keep `0x80` reserved). Add **`PKT_PEER_CAPS = 0x15`** (100% backward-compatible; old clients silently drop unknown packet types). | Eliminates bit exhaustion, shared-struct aliasing, and Old-Host stall hazard; gives PR3/PR4/PR6 a 32-bit capability field. |
| **B2** — Viewer Upload Estimation | **RESOLVED** — Accept existing `est_upload_kbps` fallback for unprobed viewers in PR1; defer viewer-side upload probe / egress EWMA to a follow-up PR. | Zero regression vs current `main`; strictly fixes Host upload clobber (`O1`) without risking N-peer room-join probe storms. |
| **B3** — `AudioOnly` NACK/Pull Audit | **RESOLVED** — Full lifecycle traced; **4 concrete defects + 3 transition races confirmed**. Minimal PR1 guards specified for `nack_tick`, Host `PullRequest`, Host `video_host_mask`, sibling push, and double epoch reset. | Eliminates `AudioOnly` video-stripe blackholing, sibling video-block probes, wasted pushes, and `AudioInitChunk` drop race. |

---

## 2. Blocker B1 — `SwarmAdvert` Flag Budget & Protocol Extensibility

### Exact Source References
- `crates/epilod-core/src/p2p_stream.rs:41-47` — `SWARM_FLAG_DATA_SAVER = 0x01` through `SWARM_FLAG_FEC_V1 = 0x40` (7 of 8 bits allocated; only `0x80` unused).
- `crates/epilod-core/src/p2p_stream.rs:849-871` — `SwarmAdvert::encode`.
- `crates/epilod-core/src/p2p_stream.rs:1214-1231` — `SwarmAdvert::decode`.
- `crates/epilod-core/src/p2p_stream.rs:1424-1428` — `_ => return Err("unknown stream packet type")` and `if !buf.is_empty() { return Err("trailing bytes in stream packet"); }`.
- `crates/epilod-core/src/p2p_stream.rs:2461-2478` (`SwarmDataMode::to_flags`), `:2502-2608` (`SwarmPeerState`).
- `src-tauri/src/p2p.rs:453-492` — `open_from_addr` (AEAD-verifies per-peer `StreamCrypto` key → `peer_key`, then `StreamPacket::decode(&pt).ok()?` **silently drops unknown packet types** with zero error or crash).
- `src-tauri/src/stream_host.rs:2761-2785` (Host advert send, `peer_slot: 0`), `:3749-3781` (1-hop relayed viewer advert receive), `:3871-3905` (direct viewer advert receive).
- `src-tauri/src/stream_viewer.rs:883-900, 985-1002` (viewer advert send), `:1305-1370` (viewer advert receive inserting **both** Host and Viewers into the **same** `SwarmScheduler`).

### Evaluation of the 5 Required Questions

1. **Can `0x80` safely represent `HOST_STAR_UNICAST` (Host) and `AUDIO_ONLY` (Viewer)?**
   **NO — unsafe.** Although AEAD authentication identifies the sender at receive time, `stream_viewer.rs:1317` stores **both** Host and Viewer adverts inside the same `SwarmScheduler` (`SwarmPeerState.flags`). Any shared helper reading `0x80` without also checking `peer_slot != host_slot` would misclassify a star-unicast Host as `AudioOnly` (e.g., excluding the Host from `plan_viewer_pulls`). It also permanently exhausts the final bit of `flags: u8`.
2. **Is sender role always reliably identifiable before interpreting flags?**
   **YES at packet receipt** (direct adverts via per-peer AEAD `peer_key == host_lower`; relayed adverts on Host via `origin_slot > 0`), **NO inside `SwarmPeerState`** once inserted into `SwarmScheduler` without explicit role metadata.
3. **Could existing or future code interpret the same bit inconsistently?**
   **YES.** `SwarmPeerState` is shared across Host and Viewers, and `stream_viewer.rs:1341-1360` forwards neighbor adverts to the Host. Role-scoped bit overloading invites silent misclassification bugs.
4. **Is an extension/version mechanism preferable to consuming `0x80`?**
   **YES — decisively.** Appending trailing bytes to `SwarmAdvert` **breaks old clients** (`p2p_stream.rs:1426-1428` rejects trailing bytes). By contrast, adding a **new packet type `PKT_PEER_CAPS = 0x15`** is **100% backward-compatible** because old clients silently drop unknown packet types at `p2p_stream.rs:1424` + `p2p.rs:490`.
5. **Mixed-version compatibility across `PKT_PEER_CAPS = 0x15`:**
   - **Old Host + New Viewer:** Old Host never sends `0x15` → New Viewer defaults `host_star_unicast = false` → preserves legacy proactive forwarding → **zero stalls when Old Host stripes**. Old Host silently drops New Viewer's `0x15` at `p2p.rs:490`.
   - **New Host + Old Viewer:** Old Viewer silently drops New Host's `0x15` at `p2p.rs:490` → zero errors, behavior identical to today.
   - **New Host + New Viewer:** New Host sets `STATE_HOST_STAR_UNICAST = 0x01` when `!use_swarm` (suppressing `O(N²)` flood) and clears it when `use_swarm` (preserving 100% partial-mesh forwarding); New Viewers advertise `STATE_VIEWER_AUDIO_ONLY = 0x02` so sibling viewers push `0` video blocks to them.

### Recommended Final Protocol Decision
- **Freeze `SwarmAdvert.flags` at `0x01..=0x40`** (leave `0x80` reserved).
- **Add `PKT_PEER_CAPS = 0x15`** carrying:
  - `session_id: [u8; 16]`
  - `caps_version: u8` (`1`)
  - `cap_bits: u32` (future feature negotiation: PR3 `CAP_VAR_GOP`, PR4 `CAP_COMPACT_BLOCK_HDR` / `CAP_PMTUD`, PR6 `CAP_AV1_HW` / `CAP_AV1_SW`)
  - `state_bits: u8` (`STATE_HOST_STAR_UNICAST = 0x01`, `STATE_VIEWER_AUDIO_ONLY = 0x02`)
- **Cadence & Wire Cost:** Sent on state change + low-cadence `0.2–0.5 Hz` soft-state refresh (`23 B` inner + `28 B` AEAD + `28 B` IPv4/UDP = **`79 B` IPv4** → `< 0.32 kbps`, `< 0.04%` of `750k`).

---

## 3. Blocker B2 — Viewer Upload Estimation

### Answers & Exact Source References

1. **Do viewers currently perform any upload probe?**
   **NO `[Confirmed]`.** `probe_upload` exists only on `StreamHostController` (`stream_host.rs:5382-5516`, exposed via `lib.rs:967`). Viewers only *reply* to incoming `UploadProbe` packets (`stream_viewer.rs:1445-1454`). `set_measured_upload_kbps` has **exactly 1 call site** in the repository (`stream_host.rs:5487`).
2. **Is `est_upload_kbps` initialized or updated when voice is disabled?**
   **Initialized to `1000` kbps, NEVER updated when `!voice_active` `[Confirmed]`.** Initialized at `p2p.rs:176, 645` (`UplinkBandwidthTracker::INITIAL_KBPS = 1000`). Updated solely inside `if last_uplink_eval_at.elapsed() >= Duration::from_secs(2) && voice_active` (`p2p.rs:8538-8571`). `update_power_and_upload` (`p2p.rs:763`) is test-only (`p2p.rs:11819-11820`).
3. **Do viewer upload estimates affect mirror promotion, swarm assignment, or peer selection?**
   **YES `[Confirmed]`** at 6 sites: `is_healthy_seeder` (`>= 400`, `p2p_stream.rs:2584`), `is_mirror_eligible` (`>= 600`, `:2592`), `assign_host_stripe_targets` (`>= 400` / `>= 1200` weight boost, `:2858, 2874, 2879, 2908`), `plan_relay_helper` (`:2814`), `recommend_better_host` (`:2763, 2771`), and viewer `push_cap` (`stream_viewer.rs:1471, 1535, 1854`).
4. **Could accepting the existing fallback in PR1 cause incorrect swarm decisions?**
   **YES on `< 400–600 kbps` ADSL viewers with voice OFF `[Confirmed]`** — they advertise `1000 kbps`, passing seeder/mirror gates and setting `push_cap = 750 kbps`. However, dynamic loss/RTT guards (`PerPeerLedbatPacer`, `loss <= 2% / 4%`, `rtt <= 120 ms`, `MIRROR_DEMOTE_GRACE_MS = 5 s`) provide backstop demotion, and **PR1 causes zero regression relative to current `main`** while strictly fixing Hosts.
5. **Should viewer probe or sustained-egress EWMA be a separate follow-up?**
   **YES `[Recommended]`.** Viewer probing introduces N-peer probe-storm and `DataSaver`/battery policy complexity. Keep PR1 strictly scoped to `StreamTransportHandle` separation (`measured > 0 ? measured : est`) + `clear_measured_upload_kbps()` + `UploadProbeAck` byte bound (`acked_bytes <= sent * 1_100`).

---

## 4. Blocker B3 — `AudioOnly` NACK/Pull Lifecycle Audit

### Complete Lifecycle References
- Viewer: `stream_viewer.rs:482-521` (`set_audio_only_mode`), `:863-903` (`maybe_send_quick_advert`), `:948-1002` (`advert_tick` retry + `have_bm = 0`), `:1063-1295` (`nack_tick`), `:1372-1398` (Host `SwarmAdvert` epoch advance), `:1462-1555` (serving sibling `NackBitmap`/`PullRequest`), `:1571, 1647-1655, 1835-1887, 2040-2102` (video drops + proactive forward), `:2111-2255` (`AudioInitChunk`/`AudioSegmentMeta`/`AudioBlock`).
- Host: `stream_host.rs:2277, 2344-2365, 2565-2600` (`video` peer filter + **buggy `host_mask`**), `:3782-3817` (relayed `NackBitmap` probe → **`seg_cache` VIDEO**), `:3900, 4280-4320` (`AudioOnlyRequest` handler), `:4331-4428` (`PullRequest` handler), `:4439-4470` (`NackBitmap` handler with `is_audio_peer` check), `:4707-4785` (`set_audio_only_branch`).

### Explicit Answers to the 6 Required Questions

1. **Can an `AudioOnly` viewer send video NACK requests?**
   **YES — CONFIRMED BUG (`stream_viewer.rs:1089-1204`).** When `is_audio == true && active_track_audio == true`, execution passes `:1064` and runs all 3 probe loops (`:1089-1113`, `:1116-1164`, `:1172-1204`). If the viewer is **not** direct to `host_lower` (CGNAT/relayed), `nack_target` falls back to `t.list_direct_peers().into_iter().next()` (`:1101, :1149, :1190`), sending `NackBitmap { start_block: 0, bitmap: 0x0001 }` to a **sibling video viewer**, which either serves **VIDEO `Block 0`** (`:1469-1499`) or relays to Host (`:1500-1522`), where Host (`stream_host.rs:3782-3817`) reads **`seg_cache` (VIDEO `SegmentMeta`)** instead of `audio_seg_cache`. *(Direct-to-Host `AudioOnly` viewers hit `stream_host.rs:4439`, which safely branches into `audio_seg_cache`.)*
2. **Can it send `PullRequest` messages for video blocks?**
   **NO in steady state `[Confirmed]`** (`stream_viewer.rs:1216-1234` branches on `if is_audio`, queries `audio_seg_asm`, sends `NackBitmap` only to `&host_lower`, and `continue`s past `:1235-1294`). However, Host's `PullRequest` handler (`stream_host.rs:4331-4428`) does **not** check `audio_only_requesters`, so any in-flight `PullRequest` emitted right before toggling `AudioOnly` still elicits video blocks.
3. **Can it retain pending video requests or retry them after switching to `AudioOnly`?**
   **Retained during transition, NOT retried `[Confirmed]`.** While `is_audio != active_track_audio`, `:1064-1068` clears `orphan_blocks` and `continue`s; `seg_asm` and `in_flight_segs` are cleared on the first `AudioSegmentMeta` (`:2170-2176`).
4. **Can it receive video stripes from the Host?**
   **YES — CONFIRMED BUG (`stream_host.rs:2359, 2566`).** `host_mask = transport.reachable_peers_mask()` does not exclude `audio_only_requesters` or `low_tier_peers`; `assign_host_stripe_targets` can pick an `AudioOnly` viewer as a video seeder, and the viewer drops those blocks at `stream_viewer.rs:1835-1837` — **blackholing video stripes for the entire swarm**.
5. **Can sibling viewers proactively push video blocks to it?**
   **YES — CONFIRMED BUG (`stream_viewer.rs:1856-1884`).** Because `AudioOnly` viewers advertise `have_seg_bitmap = 0` (`:980-981`), `!st.has_segment(seg_idx)` is always `true`, causing sibling viewers to push 100% of host video blocks to them.
6. **Are there race conditions during transitions into or out of `AudioOnly` mode?**
   **YES — 3 CONFIRMED RACES:**
   - **Race 1 — Double epoch reset dropping `AudioInitChunk` (`stream_viewer.rs:1372-1398` + `:2164-2177`):** Host `SwarmAdvert` with bumped `adv_epoch` triggers `me.begin_new_epoch` at `:1389` without setting `active_track_audio = true`; when `AudioSegmentMeta` arrives at `:2164`, `!active_track_audio` triggers a *second* `begin_new_epoch` + `audio_init_asm.reset()`, discarding any `AudioInitChunk` received in between.
   - **Race 2 — Unreliable single-shot `AudioOnlyRequest` & no CGNAT relay (`stream_viewer.rs:499-508, 965-975`):** `set_audio_only_mode` sends once only to `&host_lower` (unlike `request_quality` at `:558-571`), so relayed/CGNAT viewers cannot enter `AudioOnly` mode, and a lost datagram waits up to `1,000 ms` (`advert_tick`) for retry.
   - **Race 3 — Bounded `try_send` drop on `HostControlReq::SetAudioBranch` (`stream_host.rs:4306-4312`):** If `ctrl_req_tx` is full, `try_send` logs failure without retrying, leaving `peer_key` in `audio_only_requesters` while `audio_only_branch_enabled` remains `false`.

### Concrete Minimal PR1 Corrections for B3
1. `stream_viewer.rs:1089-1204`: When `is_audio == true`, restrict `nack_target` to `t.peer_addrs_contains(&host_lower).then(|| host_lower.clone())` (never fall back to sibling video viewers).
2. `stream_host.rs:2359`: Compute `video_host_mask` excluding `audio_only_requesters` and `low_tier_peers` before `has_healthy_mesh` and `assign_host_stripe_targets`.
3. `stream_host.rs:4331`: Ignore video `PullRequest` when `audio_only_requesters` contains `&peer_key`.
4. `stream_viewer.rs:1856-1868`: Exclude peers advertising `STATE_VIEWER_AUDIO_ONLY` (via `PKT_PEER_CAPS`) from `push_targets`.
5. `stream_viewer.rs:1376-1389`: When `is_audio` is true during Host `SwarmAdvert` epoch advance, set `active_track_audio = true` (avoiding the double-reset race dropping `AudioInitChunk`).

---

## 5. Mixed-Version Compatibility, Security & Resource Implications

| Pair | `O1` | `O2` (`PKT_PEER_CAPS = 0x15`) | `O3` | `O4` | Result |
|---|---|---|---|---|---|
| Old Host + New Viewer | N/A | Defaults `host_star_unicast = false` (keeps proactive fwd); Host drops `0x15` | Local pacing | Local cap | **Zero stalls; 100% compatible** |
| New Host + Old Viewer | Host fixed | Old Viewer drops `0x15`; behaves as today | Local pacing | Local cap | **Zero errors; 100% compatible** |
| New Host + New Viewer | Host fixed | Star flood stopped; `AudioOnly` skipped; full partial-mesh fwd kept | Exact IPv4/IPv6 | Burst-safe | **Full PR1 benefit** |

- **Security:** `PKT_PEER_CAPS` is AEAD-authenticated inside `StreamCrypto`, carries `session_id`, and is replay-protected by `ReplayWindow1024`. `STATE_HOST_STAR_UNICAST` is trusted strictly from `peer_key == host_lower`. `UploadProbeAck.received_bytes` gets bounded to `sent * 1_100`.
- **Resource cost:** `PKT_PEER_CAPS` adds `< 0.32 kbps` (`79 B` IPv4 @ `0.2–0.5 Hz`). `O4` (`clamp(64, 192)`) caps worst-case FEC RAM at `<= 1.75 MiB` across all `8` in-flight segments.

---

## 6. Newly Discovered Findings (Non-Blocking Follow-Ups)

1. **Viewer `SwarmAdvert.peer_slot` quirk (`stream_viewer.rs:891, 993`):** Viewers currently write `t.assign_or_get_slot(&host_lower)` into `advert.peer_slot`. Benign today because receivers ignore `advert.peer_slot`, but should be noted before any future refactor reads it.
2. **CGNAT/relayed `AudioOnlyRequest` gap (`stream_viewer.rs:499-508`, `stream_host.rs:3750-3869`):** Relayed viewers lack a `RelayForward` path for `AudioOnlyRequest` (unlike `QualityRequest`). Track as a follow-up, not a PR1 blocker.
3. **`HostControlReq::SetAudioBranch` `try_send` drop (`stream_host.rs:4307-4309`):** Track retry logic as a minor hardening follow-up.

---

## 7. Explicit PR1 Scope Boundaries & Final Implementation Checklist

### Scope Boundaries
- **In Scope (PR1):** `O4`, `O3`, `O1` (with `clear_measured_upload_kbps` + `UploadProbeAck` bound), `O2` (`PKT_PEER_CAPS = 0x15`, Host `video_host_mask`, B3 `AudioOnly` NACK/Pull/double-reset guards).
- **Out of Scope (Deferred):** Viewer upload probe / egress EWMA (follow-up PR), 2-hop partial-mesh tree routing (PR3+), CGNAT relayed `AudioOnlyRequest` (follow-up), encoder/Smart Remux/AV1/PMTUD changes (PR2–PR6).

### Final Implementation Checklist (`O4 → O3 → O1 → O2`)
- [ ] **O4 (`crates/epilod-core/src/p2p_stream.rs`):** Replace static `64` cap with `max_pending_fec_groups(total_blocks) = (total_blocks as usize / 2).clamp(64, 192)`, plus zero-alloc immediate recovery when `missing_count == 1`. Add burst-reordering & malformed-input unit tests.
- [ ] **O3 (`p2p_stream.rs`, `p2p.rs`, `stream_host.rs`, `stream_viewer.rs`):** Add `wire_bytes_*` helpers + `peer_ip_udp_overhead_bytes` (`28`/`48`); update all **10 host sites**, all **3 viewer sites** (`:1484, 1541, 1878`), and `p2p_stream.rs:2202` (`+ 64 → + 87`). Assert exact equality against `StreamCrypto::seal(&pkt.encode()?).len() + ip_udp`.
- [ ] **O1 (`p2p.rs`, `stream_host.rs`):** Stop writing `est_upload_kbps` in `set_measured_upload_kbps`; prefer `measured_upload_kbps` when `> 0` in `local_upload_kbps()`; add `clear_measured_upload_kbps()`; bound `UploadProbeAck.received_bytes <= sent * 1_100`. Extend `p2p.rs:22908` unit test.
- [ ] **O2 + B3 (`p2p_stream.rs`, `stream_host.rs`, `stream_viewer.rs`):** Add `PKT_PEER_CAPS = 0x15` (`STATE_HOST_STAR_UNICAST = 0x01`, `STATE_VIEWER_AUDIO_ONLY = 0x02`); compute `video_host_mask` excluding `audio_only_requesters`/`low_tier_peers`; skip proactive forwarding when `host_star_unicast == true` or target has `STATE_VIEWER_AUDIO_ONLY`; guard `AudioOnly` `nack_tick` probes, Host `PullRequest`, and `stream_viewer.rs:1376-1389` double epoch reset. Add mixed-version & `AudioOnly` regression tests.
- [ ] **Gate:** Verify `cargo check -p epilod-core --no-default-features` and existing voice/swarm/soak tests pass cleanly.

---

*End of Final Blocker-Resolution Audit — strictly read-only inspection.*
