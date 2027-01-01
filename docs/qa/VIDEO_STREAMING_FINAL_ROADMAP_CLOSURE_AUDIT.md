# Epilod Party — Final Video Streaming Optimization Roadmap Closure Audit (O1–O16)

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa` (`fix(stream): harden O8-C cached init regression coverage`)
**Audit Mode:** **STRICT READ-ONLY** (no source, test, protocol, config, bundled-resource, or existing report edits; no Git mutations)

---

## 1. Executive Verdict

> **Verdict: `COMPLETE WITH EXTERNAL VALIDATION PENDING`**

All **in-scope engineering, protocol hardening, and single-PC verification** across the O1–O16 video streaming optimization roadmap are **complete and checkpointed in Git** (`d6b0f9d` → `1f815a1`, **zero** uncommitted diffs in the four streaming source files). Low-ROI or technically unsafe initiatives (**O5**, **O6-B**, **O9**, **O11**, **O12**) are formally closed with measured evidence. **O16b** (AV1 `av1_nvenc`) and **O8-C** (AV1 SmartRemux) remain safely **opt-in and dormant by default**; `HevcNvenc` remains the production default.

What prevents declaring full *production field closure* without caveat is strictly **external validation outside a single PC**: real multi-device LAN/Wi-Fi, real WAN/CGNAT/relay-hop, non-NVIDIA GPU hardware (`QSV`/`AMF`/GTX/RTX-pre-Ada), and multi-peer mixed-capability testing.

---

## 2. Verified Git & Workspace State

- **Branch:** `ai-bridge/setup`
- **HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa`
- **Staged:** `0`
- **Unstaged tracked files:** `36` (all unrelated to streaming; **0** diff in `crates/epilod-core/src/p2p_stream.rs`, `src-tauri/src/stream_host.rs`, `src-tauri/src/stream_viewer.rs`, `src-tauri/src/stream_e2e.rs`)
- **Untracked files:** `76` (prior QA reports + unrelated file; `77` including this report)

### Checkpointed Streaming Commit Chain
| Commit | Subject | Scope |
| --- | --- | --- |
| `d6b0f9d` | `fix(stream): PR1 transport correctness, swarm PeerCaps, per-block NACK, and ABR handoff` | O1, O2, O3, O4, `PKT_PEER_CAPS`, `BlockNackTracker` |
| `c015964` | `feat(stream): PR2 O7-A propagate authenticated variable segment durations and live mpv E2E` | O7-A |
| `b87501a` | `feat(stream): O7-B variable-GOP SmartRemux capability gating, late-join alignment, and timestamp fix` | O7-B |
| `d0f87d9` | `feat(stream): O6-A v3 selective HEVC spatial AQ, tiered VBV, and probe-gated NVENC B-frames` | O6-A v3 |
| `b82063c` | `feat(stream): O8-A bounded MKV Cues scanning and 10-bit SDR HEVC SmartRemux` | O8-A |
| `75bd117` | `feat(stream): O8-B HDR10/HLG 10-bit HEVC SmartRemux, hevc_metadata BSF, and zscale input pinning` | O8-B |
| `97d984c` | `perf(stream): O10 remove redundant immediate InitChunk duplicate sends` | O10 |
| `2aa17d1` | `perf(stream): throttle steady-state host swarm adverts` | O13 (Host-only) |
| `c668639` | `perf(stream): checkpoint accepted streaming optimizations` | B3.x / Dual-Tier hysteresis, O9 P1 diag, O16a, O16b dormant, O8-C P1–1.9, O15 P3/3.1, O14 P1–2 |
| `32f9132` | `fix(stream): reject stale cached init across epochs` | O8-C `cached_init` epoch race fix |
| `1f815a1` | `fix(stream): harden O8-C cached init regression coverage` | O8-C shared `apply_host_init_event_state` + `get_fresh_cached_init` at all 6 sites |

---

## 3. Complete O1–O16 Initiative Status Table

| ID | Sub-Phase / Scope | Classification | Code / Commit Evidence | Validation Tier Proven | Primary QA Evidence |
| --- | --- | --- | --- | --- | --- |
| **O1** | Separate `stream.measured_upload_kbps` from `voice.est_upload_kbps` | **ACCEPTED / CLOSED** | `d6b0f9d`; `src-tauri/src/p2p.rs:154–228` | Unit + single-PC loopback E2E | `VIDEO_STREAMING_PHASE3_ROADMAP_RECONCILIATION.md` |
| **O2** | `PKT_PEER_CAPS` (`0x15`/`0x16`), forwarding gate, `AudioOnly` filtering | **ACCEPTED / CLOSED** *(2-hop partial-mesh tree deferred)* | `d6b0f9d`; `crates/epilod-core/src/p2p_stream.rs:99–152` | Unit + single-PC loopback E2E | `VIDEO_STREAMING_PHASE3_ROADMAP_RECONCILIATION.md` |
| **O3** | LEDBAT IPv4/IPv6 wire-byte accounting | **ACCEPTED / CLOSED** | `d6b0f9d`; `p2p_stream.rs:2551–2719` | Unit + 30/30 single-PC E2E | `VIDEO_STREAMING_PHASE3_ROADMAP_RECONCILIATION.md` |
| **O4** | Bounded dynamic FEC group cap (`64..=192`) | **ACCEPTED / CLOSED** | `d6b0f9d`; `p2p_stream.rs:1951–1960` | Unit + single-PC loopback E2E | `VIDEO_STREAMING_PHASE3_ROADMAP_RECONCILIATION.md` |
| **O5** | `hevc_d3d12va` HW encoder probe | **DEFERRED** *(upstream FFmpeg/driver block)* | Enum stub remains `stream_host.rs:296` | Isolated probe (failed upstream) | `VIDEO_STREAMING_PHASE3_ROADMAP_RECONCILIATION.md` |
| **O6-A** | v3 selective HEVC spatial AQ, tiered VBV, probe-gated NVENC B-frames | **ACCEPTED / CLOSED** *(needs non-RTX-5060Ti GPU check)* | `d0f87d9`; `stream_host.rs:1348–1456` | Unit (`40/40`, `14/14`) + **30/30** unfiltered E2E | `VIDEO_STREAMING_O6A_V3_FINAL_ACCEPTANCE.md` |
| **O6-B** | Capability-gated transcode scenecut adaptive GOP (`-no-scenecut 0`) | **NO-GO** | `-no-scenecut 1` preserved (`stream_host.rs:1348–1456, 2028–2071`) | Isolated FFmpeg A/B benchmark | `VIDEO_STREAMING_OPTIMIZATION_ROADMAP_REVIEW.md` |
| **O7-A** | Authenticated variable segment duration propagation | **ACCEPTED / CLOSED** | `c015964` | Unit + live `mpv` E2E | `VIDEO_STREAMING_PHASE3_ROADMAP_RECONCILIATION.md` |
| **O7-B** | Variable-GOP SmartRemux capability gating (`CAP_VIEWER_DYNAMIC_DURATIONS = 1 << 0`), late-join alignment | **ACCEPTED / CLOSED** | `b87501a`; `p2p_stream.rs:109` | Unit + **30/30** E2E (`WIDE-VARGOP`, `O7B-F3`) | `VIDEO_STREAMING_PHASE3_ROADMAP_RECONCILIATION.md` |
| **O8-A** | Bounded MKV `Cues` tail scan + 10-bit SDR HEVC SmartRemux | **ACCEPTED / CLOSED** *(originally conditional on unrelated `ADSL-700k` flake; superseded by O8-B `30/30`)* | `b82063c`; `fmp4.rs` + `stream_host.rs` | Unit (`9/9`, `41/41`) + `mpv` `p010le` + O8-B `30/30` | `VIDEO_STREAMING_O8A_FINAL_ACCEPTANCE.md` |
| **O8-B** | HDR10/HLG 10-bit HEVC SmartRemux + `hevc_metadata` BSF + `zscale` pinning | **ACCEPTED / CLOSED** | `75bd117` | Unit + `ffprobe`/`mpv` HDR10/HLG + **30/30** unfiltered E2E | `VIDEO_STREAMING_O8B_FINAL_ACCEPTANCE.md` |
| **O8-C** | Capability-gated 8-bit SDR AV1 SmartRemux + direct/relay isolation + epoch-safe `cached_init` | **REQUIRES EXTERNAL VALIDATION** *(code ACCEPTED & CLOSED on single-PC; dormant opt-in)* | `c668639`, `32f9132`, `1f815a1`; `stream_host.rs:349–404, 754, 836–848, 2919–2959, 5191` | Unit (`8/8` `o8c_phase1_`, `62/62` `stream_host`) + live single-PC AV1 `mpv` seek/EOF & Phase C UDP E2E | `VIDEO_STREAMING_O8C_PHASE1_9_FINAL_ACCEPTANCE_AUDIT.md`, `VIDEO_STREAMING_O8C_PRODUCTION_PATH_REGRESSION_FINAL_REVIEW.md` |
| **O9** | Warm-overlap subprocess ABR handoff (P1 cold-start diag retained) | **NO-GO** | `c668639` (diag only; no warm-overlap) | 30-trial live measurement (`spawn 4–6ms`, NVENC `244–293ms`, `27/27` ready before `ENQ`) | `VIDEO_STREAMING_O9_PHASE1_MEASUREMENT.md` |
| **O10** | Remove 4 redundant immediate `InitChunk` duplicate sends | **ACCEPTED / CLOSED** | `97d984c` (`4 deletions(-)`) | Unit (`9/9`, `41/41`, `14/14`) + **30/30** unfiltered E2E | `VIDEO_STREAMING_O10_FINAL_ACCEPTANCE.md` |
| **O11** | Compact `Block` header (`0x03`, `31 B`) | **DEFERRED** *(Option A `13 B` = **NO-GO**; Option A-Prime `17 B` = low-priority `-1.18%`)* | Unimplemented; `STREAM_PKT_BLOCK_HEADER_BYTES = 31` (`p2p_stream.rs:24`) | Read-only protocol safety audit | `VIDEO_STREAMING_O11_PHASE1_1_COMPACT_HEADER_SAFETY_REVIEW.md` |
| **O12** | PMTUD-gated `1,350 B` block payload | **NO-GO** | Unimplemented; `STREAM_BLOCK_PAYLOAD_BYTES = 1100` (`p2p_stream.rs:13`) | Read-only audit (exceeds `1,280 B` IPv6 min MTU for `1.28%` gain) | `VIDEO_STREAMING_O12_PHASE1_PMTUD_1350B_AUDIT.md` |
| **O13** | Host-only steady-state single-peer `SwarmAdvert` throttle (`2,000ms`) | **ACCEPTED / CLOSED** *(initial Host+Viewer draft rejected; Host-only committed)* | `2aa17d1`; `p2p_stream.rs:117, 143` | Unit (`A–K`) + full E2E | `VIDEO_STREAMING_O13_FINAL_ACCEPTANCE.md` *(superseded by `2aa17d1`)* |
| **O14** | Audio pass-through `(default)` suffix parser fix (`parse_ffmpeg_audio_bitrate_kbps`); no `32k` tier | **ACCEPTED / CLOSED** *(with documented fixture/MKV limits)* | `c668639`; `stream_host.rs:1692, 1825` | Unit + live AAC `64k` UDP E2E + isolated Opus/AC-3/no-audio fixtures | `VIDEO_STREAMING_O14_FINAL_ACCEPTANCE.md` |
| **O15** | Guarded 8-bit SDR NVIDIA CUDA + `scale_cuda` zero-copy + `near_end` crash-as-EOF fix | **REQUIRES EXTERNAL VALIDATION** *(single-PC RTX 5060 Ti `PASS`)* | `c668639`; `stream_host.rs:1013, 1092, 1226` | Unit + A/B bench (`-82.9%` / `-54.0%` CPU) + live `ff_wrap.exe` 4-mode failure injection + reset | `VIDEO_STREAMING_O15_PHASE3_IMPLEMENTATION.md`, `VIDEO_STREAMING_O15_PHASE3_1_RUNTIME_FAILURE_VALIDATION.md` |
| **O16a** | Guarded `libx265` software HEVC fallback + speed watchdog | **ACCEPTED / CLOSED** *(needs real weak-CPU field check)* | `c668639` | Unit + 4-LP/6-LP Windows affinity bench | `VIDEO_STREAMING_OPTIMIZATION_ROADMAP_REVIEW.md` |
| **O16b** | Dormant opt-in `av1_nvenc` + `CAP_VIEWER_AV1 = 1 << 1` + background `mpv` AV1 decode probe | **REQUIRES EXTERNAL VALIDATION** *(dormant opt-in; ACCEPTED as dormant)* | `c668639`; `p2p_stream.rs:111`, `stream_viewer.rs:3968–4024`, `stream_host.rs:2140` | Unit (`5/5` `o16b`) + bundled `mpv` probe (`~404ms`) | `VIDEO_STREAMING_O8C_PHASE1_9_FINAL_ACCEPTANCE_AUDIT.md`, `VIDEO_STREAMING_OPTIMIZATION_ROADMAP_REVIEW.md` |
| **ABR B3 / B3.2 + Dual-Tier Hysteresis** | Loss-aware throughput, starvation protection, `has_seen_playable_buffer`, `3,000ms` exit dwell | **ACCEPTED / CLOSED** *(single-PC `30/30`)* | `c668639` | Unit + **30/30** E2E campaigns | `VIDEO_STREAMING_OPTIMIZATION_ROADMAP_REVIEW.md` |

---

## 4. Verification of Dormant / Opt-In Defaults

Direct inspection of `HEAD` (`1f815a1`) confirms all opt-in gates remain strictly fail-closed:
- **`VIEWER_AV1_DECODE_SUPPORTED` (`src-tauri/src/stream_viewer.rs:3968–3969`):** Initializes to `false`; only set via `apply_av1_probe_result_with_flags` (`ok && !withdrawn`) after actual bundled `mpv` decode verification.
- **`VIEWER_AV1_WITHDRAWN` (`stream_viewer.rs:3972–3973`):** Process-lifetime withdrawal latch; late `true` probe completion cannot override withdrawal.
- **`CAP_VIEWER_AV1` (`crates/epilod-core/src/p2p_stream.rs:111`):** Independent bit (`1 << 1`) from `CAP_VIEWER_DYNAMIC_DURATIONS` (`1 << 0`); all three `PeerCaps` emission sites in `stream_viewer.rs` route through `current_viewer_cap_bits()`.
- **Default encoder (`src-tauri/src/stream_host.rs:2140`):** `HevcNvenc` remains `selected` (default) until session peers confirm `CAP_VIEWER_AV1`.
- **AV1 SmartRemux (`stream_host.rs:754, 836–848`):** `can_smart_remux` continues to reject AV1 by default; AV1 SmartRemux requires explicit `can_smart_remux_for_peers` with 8-bit SDR `yuv420p`, approved container, non-empty direct peer set, and fresh `CAP_VIEWER_AV1` on every peer.
- **Epoch-safe `cached_init` (`stream_host.rs:2919–2959, 5191`):** `apply_host_init_event_state` and `get_fresh_cached_init` guard all 6 production `cached_init` read sites (including `sid == current_sid` on both periodic-tick sites).
- **Fixed `1,100 B` block payload & `31 B` block header (`p2p_stream.rs:13, 24`):** Unchanged (O11 deferred, O12 `NO-GO`).
- **Fixed-grid NVENC (`-no-scenecut 1`):** Unchanged (O6-B `NO-GO`).
- **`DIRECT_SWARM_ADVERT_INTERVAL_MS = 2_000` (`p2p_stream.rs:117`):** Verified `< MIRROR_DISCONNECT_DEMOTE_MS`.

---

## 5. Unresolved Findings (P0–P3)

- **P0:** **None.**
- **P1:** **None.** *(All prior P1s — `CAP_VIEWER_AV1` stripping, `RelayForward(Block)` target isolation, `near_end` startup crash-as-EOF, and `cached_init` cross-epoch leak — are fixed and committed.)*
- **P2 (Documented Limitations — no blocking code defect):**
  1. **Single-PC validation only** across O8-C, O14, O15, O16a, O16b, and ABR B3.x/Dual-Tier.
  2. **O8-C:** No live multi-hop relay E2E (relay-target isolation verified by deterministic unit tests); Phase C does not assert intra-window epoch-1 block arrivals between join and fallback completion; `pacing` credit consumed before late drop (negligible, zero isolation impact).
  3. **O14:** Opus/AC-3/no-audio verified via isolated `ffmpeg.exe` + `mpv.exe` fixtures rather than encrypted UDP; MKV without per-stream `kb/s` intentionally fails closed to `libopus`.
  4. **O15:** Only verified on RTX 5060 Ti (driver `621.47`, Ultra 7 265KF); mid-stream CUDA crash (`encoded_secs > 0.0`) not separately injected.
  5. **Dual-Tier:** Rare historical startup-entry miss (`DUAL-TIER` Run 03 in O9 P1 measurement) where `viewer_b` never entered low tier (`0/0ms` rebuffering, non-fatal for playback).
- **P3 (Minor / non-blocking):**
  - `stream_host.rs:1815–1829`: `parse_ffmpeg_probe_stderr` reads first audio stream only.
  - `stream_host.rs:1713`: Hypothetical malformed field with two `" kb/s"` tokens outside parens takes last integer.
  - `stream_viewer.rs:4022`: `set_av1_decode_supported(true)` clears `VIEWER_AV1_WITHDRAWN` (test/reset path only; no production caller passes `true` after withdrawal).
  - 4 pre-existing unrelated `dead_code` lib warnings (`HostBufferHoldEvent::{ManualPause, AutoRecover}`, `can_start_av1_smart_remux`, `bound_upload_probe_acked_bytes`, `BlockNackTracker::clear`).

---

## 6. Duplicate, Obsolete, or Superseded QA Reports

No files were modified or deleted. The following earlier reports are **superseded** by later commits/acceptances and should be read with their newer counterparts:
- `VIDEO_STREAMING_O8A_FINAL_ACCEPTANCE.md` (`CONDITIONAL PASS` due to unrelated `ADSL-700k` flake) → **superseded** by commit `b82063c` + `VIDEO_STREAMING_O8B_FINAL_ACCEPTANCE.md` (`30/30 PASS`).
- `VIDEO_STREAMING_O13_FINAL_ACCEPTANCE.md` (`REJECTED` on initial Host+Viewer throttling) → **superseded** by Host-only commit `2aa17d1`.
- `VIDEO_STREAMING_O15_PHASE3_IMPLEMENTATION.md` (`ACCEPTED WITH LIMITATIONS` pending failure injection) → **superseded** by `VIDEO_STREAMING_O15_PHASE3_1_RUNTIME_FAILURE_VALIDATION.md` (`PASS`).
- `VIDEO_STREAMING_O8C_CACHED_INIT_RACE_INVESTIGATION.md` & `VIDEO_STREAMING_O8C_PRODUCTION_PATH_REGRESSION_INDEPENDENT_AUDIT.md` → **closed** by commits `32f9132` and `1f815a1`.
- `VIDEO_STREAMING_PHASE3_ROADMAP_RECONCILIATION.md` (`2026-12-30` snapshot at `b87501a`) & `VIDEO_STREAMING_OPTIMIZATION_ROADMAP_REVIEW.md` (pre-checkpoint snapshot at `2aa17d1`) → **superseded** by this final closure audit at `1f815a1`.

---

## 7. What Single-PC Testing Does vs. Does Not Prove

| Validation Layer | Status | What It Proves |
| --- | --- | --- |
| **Unit / integration tests** | **Proven** | Packet encode/decode, AEAD framing, capability registries, AV1 direct/relay target isolation, epoch-aware `cached_init` state transitions, O14 bitrate parser, O15 CUDA eligibility, O16a watchdog, ABR/hysteresis logic. |
| **Single-PC loopback E2E** | **Proven** | Real `ffmpeg.exe` + encrypted UDP + `mpv.exe` playback, seek, EOF, ABR handoff, `SmartRemux` (8-bit, 10-bit SDR, HDR10/HLG, AV1+AAC), `AudioOnly` `-f tee`, O15 `ff_wrap.exe` startup-failure fallback, O8-C Phase C fallback. |
| **Real multi-device LAN validation** | **NOT proven** | Cross-machine firewall/NIC behavior, real GPU heterogeneity (older NVENC Pascal/Turing, Intel QSV, AMD AMF, integrated GPUs), real weak-CPU `libx265` thermal throttling, live 2-hop relay E2E. |
| **Real WAN / CGNAT validation** | **NOT proven** | Real ISP NAT traversal/TURN relay interaction, real burst-loss/jitter/reordering, real PPPoE/VPN/WireGuard/IPv6 path MTU behavior, cross-region `PeerCaps` propagation timing. |

---

## 8. Minimal Final Acceptance Checklist (For External Sign-Off)

To move from **`COMPLETE WITH EXTERNAL VALIDATION PENDING`** to **`COMPLETE`**:
1. **Two-PC LAN session:** Verify `HevcNvenc` transcode, `SmartRemux` (H.264/HEVC SDR + HDR10/HLG), seek, late-join, and audio pass-through end-to-end.
2. **Mixed-GPU check:** Verify O15 CUDA `scale_cuda` and O6-A v3 `-bf 2` probe on at least one non-RTX-5060Ti GPU (e.g., older NVIDIA or non-NVIDIA fallback to `QSV`/`AMF`/`Libx265`).
3. **Real WAN / CGNAT session:** Confirm stable playback under real ISP jitter/loss with zero unexplained stalls or MTU drops (`1,100 B` payload).
4. **Live multi-hop relay test (optional, required before enabling O8-C/AV1 by default):** Confirm a non-AV1 target behind an AV1-capable helper triggers safe isolation + epoch-2 HEVC fallback over real sockets.

---

## 9. Read-Only Confirmation
- Zero source, test, protocol, config, bundled-resource, or existing QA report files were modified.
- Only this new report (`docs/qa/VIDEO_STREAMING_FINAL_ROADMAP_CLOSURE_AUDIT.md`) was created.
- Zero Git mutations performed (no staging, commits, push, reset, stash, or clean).
- All 36 unrelated unstaged tracked files and all prior untracked files remain intact.
