# Epilod Party — Post-Merge Comprehensive Engineering Audit

- **Date:** 2027-01-01
- **Authoritative Baseline:** `main` @ `dcb0f9ef3825c42fd33311172144fa7da615e2c9` *(code tree inspected read-only via `fb25a2b28089064af15b1bdc57bcaf645102a498`, identical `server/epilod-sync` tree `111a3010...` and PR #1+#2 merged code)*
- **Production Worker:** `epilod-sync` **v101** (`1f08687b-4baf-420d-ac78-6b2330a369b3`, `100%`, message `dcb0f9ef3825c42fd33311172144fa7da615e2c9`)
- **Mode:** **STRICTLY READ-ONLY** (zero source, Git, or Cloudflare mutations; dirty workspace preserved untouched)

---

## Executive Summary

**Overall quality:** **Strong, clean, and CI-green** — zero critical (`P0`) regressions were found across PR #1 (`9b17d1e4...`) and PR #2 (`dcb0f9ef...`), zero `TODO`/`FIXME`/`HACK`/`XXX` comments exist in committed production source, and both pre- and post-merge Windows CI passed 100% on `rustc 1.101.0` (`53136088460`, `53142922409`).

**Real headroom remaining:** The streaming engine is **already near its practical single-PC architecture limit**, with a small set of high-ROI surgical improvements left (`InitChunk` pacing on weak uplinks, preserving `global_cap_kbps` during ABR downgrade, `libopus` `compression_level`, `pending_epoch_reload` `seg_start_secs()`, `OnceLock` env caching in `stream_viewer.rs`, and wiring the already-built `prewarmNextEpisode`). What is *genuinely missing* before claiming full production maturity is **external field validation** (real WAN/CGNAT, multi-viewer loss/jitter, non-RTX-5060Ti GPUs, weak CPUs, live multi-hop relay).

---

## 1. Post-Merge Regression Audit (PR #1 & PR #2)

| Severity | Status | Finding & Exact Location |
| --- | --- | --- |
| **P0** | None | No critical regressions, security bypasses, or data-loss bugs identified. |
| **P1** | **VERIFIED** | **Unpaced `InitChunk` bursts** (`stream_host.rs:3443–3467, 4599–4623, 5261–5275`): sending up to `256 KiB` (`~238` UDP packets) directly via `transport.send_packet` bypasses `HostUplinkCoordinator` / LEDBAT token buckets. Risks tail-drop on `250–700 kbps` uplinks at startup/epoch switch. |
| **P1** | **VERIFIED** | **`UpdateTargetKbps` resets `global_cap_kbps` upward** (`stream_host.rs:5314–5321`, `p2p_stream.rs:2918–2923`): `coord.update_target_cap_kbps((target * 3.0).max(2_500.0))` unconditionally overwrites `global_cap_kbps`, wiping out active correlated global backoff when downgrading to e.g. `280 kbps` (~9× target). |
| **P2** | **VERIFIED** | **`pending_epoch_reload` uses uniform `seg_idx * seg_dur`** (`stream_viewer.rs:2580, 2756`): ignores `dynamic_seg_durations` / `seg_durations_override` during variable-GOP (O7-B) SmartRemux, risking seek offset drift on epoch reload. |
| **P2** | **VERIFIED** | **Older desktop clients & `selfBadge`** (`server/epilod-sync/src/presence.js:1926`): explicit `none` row emits `{ tier: "none", label: "", explicit: true }` instead of `null`. Safe degradation (dynamic badge ignored), but older clients still fall back to legacy `verifiedUsers.ts` until updated. |
| **P3** | **VERIFIED** | **`enable_hevc_low_aq` checks `spec.encoder` instead of `eff_encoder`** (`stream_host.rs:1361`) and `AudioOnly` hardcodes `-b:a 96k` (`stream_host.rs:1137`) vs. `24k..=64k` in transcode `append_opus_audio_args` (`stream_host.rs:1583–1591`). |
| **P3** | **VERIFIED** | **CI Node.js 20 deprecation annotation** (`.github/workflows/windows-ci.yml:18, 21`): `actions/checkout@v4` and `actions/setup-node@v4` emit a non-blocking warning on GitHub runners. |

**Confirmed clean from PR #1 / PR #2:** O8-C epoch-safe `cached_init` (`apply_host_init_event_state` + `get_fresh_cached_init` at all 6 read sites), `RoomDO` 15s RTT attachment cooldown, `voiceTransportLabel()` shared EN/AR helper, OAuth vault escrow/PKCE/disclosure, `og_beta` `Object.hasOwn` allow-list + cold-DO reload persistence.

---

## 2. Dead Code & Code Health (`fb25a2b` Committed Baseline)

- **`TODO` / `FIXME` / `HACK` / `XXX` count:** **`0`** across `crates/`, `src-tauri/`, `src/`, `server/epilod-sync/src/`.
- **Genuine dormant / disconnected code:**
  1. **VERIFIED — `prewarm_next_episode` / `prewarmNextEpisode`** (`stream_host.rs:6902`, `lib.rs:1142, 4902`, `src/lib/mpv.ts:1225`): fully implemented, IPC-registered, and E2E-tested (`stream_e2e.rs:328`), **but has zero call sites in `src/`**. High-value quick wire-up for Auto-Next binge UX.
  2. **VERIFIED — `should_fallback_var_gop_to_transcode`** (`stream_host.rs:873`, `#[allow(dead_code)]`): unit-test only.
  3. **VERIFIED — `Av1Nvenc` hardware transcode path** (`stream_host.rs:2161–2166, 1337–1347`): probed into `available`, but `selected` always remains `HevcNvenc` (dormant by design; only AV1 *SmartRemux* activates `is_av1_active`).
  4. **VERIFIED — `PeerSession::test_drop_direct`** (`p2p.rs:1842`, `#[allow(dead_code)]`): test-only field.
- **Not dead code (intentionally gated/test-scoped):**
  - 5 `#[cfg_attr(not(test), allow(dead_code))]` helpers in `stream_host.rs:344, 454, 499, 512, 525` and 1 in `stream_viewer.rs:4069` (test-support).
  - `voice.rs:1990` `Cpal(#[allow(dead_code)] cpal::Stream)` (RAII lifetime guard).
  - `Cargo.toml` features: only `custom-protocol` and `require-signed-updates` (invalid `aec` already removed in `38c059b`).
- **Duplicate logic:**
  - **VERIFIED — XOR FEC recovery duplicated** (`p2p_stream.rs:1969–2032` vs. `2042–2113`): `resolve_pending_fec` uses an `O(N^2)` worst-case loop over `Vec`.
  - **VERIFIED — Minor doc drift** (`p2p_stream.rs:3949`): comment says `260 kbps @ 360p` while `DATA_SAVER_TARGET_RUNG` is `280 kbps @ 360p` (line `3936`).

---

## 3. Streaming Pipeline Deep Review

### Strengths
- Disjoint wire tags (`0x80..=0xBF`), directional ChaCha20-Poly1305 AEAD + post-AEAD `ReplayWindow1024`, Ed25519-signed init/segment/relay metadata.
- `STREAM_BLOCK_PAYLOAD_BYTES = 1100` (`1187 B` IPv4 / `1207 B` IPv6 wire, safely below 1280B IPv6 MTU) with exact L3 wire-byte accounting.
- `PerPeerLedbatPacer` (60s sliding min-RTT, voice reserve `48 kbps`, low-rate gentle backoff `<= 300 kbps`), correlated `HostUplinkCoordinator` (`>= 2` peers & `>= 50%`), adaptive interleaved XOR FEC, strict 1-hop `RelayForward` cap (`MAX_RELAYED_VIEWERS_PER_HELPER = 2`).
- Fail-closed `can_smart_remux_for_peers`, conservative O15 CUDA zero-copy with runtime fallback, single-process `-f tee` `AudioOnly` fallback, bounded `120 MiB` viewer RAM.

### Concrete Bottlenecks & Overhead
- **High:** Unpaced `InitChunk` bursts (§1), `UpdateTargetKbps` backoff reset (§1), `libopus -compression_level 10` (`stream_host.rs:1605–1606` — slowest mode on SW-encode hosts), per-packet double allocation in `StreamCrypto::seal()` (`p2p_stream.rs:398–419`) & `Vec::with_capacity(64)` in `StreamPacket::encode()` (`p2p_stream.rs:922–923`), uncached `std::env::var_os` in `stream_viewer.rs:2317, 2452, 2548, 2724`.
- **Medium:** `O(N)` `build_hls_playlist()` (no sliding window; ~2,400 entries/poll for a 2h movie at 3s) and `seg_start_secs()` linear scan (`stream_viewer.rs:473–490, 555–584`); `me.has_segment().await` lock per ignored orphan block (`stream_viewer.rs:2599–2601, 2636–2638`); `should_use_cuda_scale` excludes 10-bit SDR (`yuv420p10le`) and `target_k <= 300` (`stream_host.rs:1012–1022`).
- **Suspected:** `STREAM_ABR_LADDER` lowest rungs (`80`, `110 kbps`) sit below `STREAM_MIN_BITRATE_KBPS` (`120.0 kbps`) (`p2p_stream.rs:82, 3893–3900`).

---

## 4. Deferred Roadmap Reconciliation (O1–O16)

| ID | Disposition | Why Deferred / Rejected | Blocker Still Exists? | Reopen? | Benefit / Cost | Necessity |
| --- | --- | --- | --- | --- | --- | --- |
| **O1, O3, O4, O6-A, O7-A, O7-B, O8-A, O8-B, O10, O13, O14, O16a, ABR B3.x** | **ACCEPTED / CLOSED** | Completed & checkpointed (`d6b0f9d` → `1f815a1`) | — | No | — | Core |
| **O2** *(2-hop partial-mesh tree)* | **DEFERRED** *(1-hop `PKT_PEER_CAPS` CLOSED)* | Complexity & amplification risk for >2-hop fan-out | Architectural complexity | No (until >10-viewer demand) | High scale / High cost | Optional |
| **O5** *(`hevc_d3d12va`)* | **DEFERRED** | Upstream FFmpeg / driver failure | **Yes** | No | Low–Med (NVENC/QSV/AMF exist) / Med | Optional |
| **O6-B** *(adaptive scenecut GOP)* | **NO-GO** | Isolated A/B benchmark rejected `-no-scenecut 0` | **Yes** | No | Negative/unreliable / Low | Not needed |
| **O8-C** *(AV1 SmartRemux)* | **EXTERNAL VALIDATION** *(code CLOSED, dormant)* | Needs live multi-hop relay & mixed-client check | External test hardware | No (test only) | Med bandwidth / Low | Optional |
| **O9** *(warm-overlap ABR)* | **NO-GO** *(P1 diag retained)* | 30-trial live bench: spawn `4–6ms`, NVENC `244–293ms`, `27/27` ready before `ENQ` | **Yes** (no problem to solve) | No | Negligible / High | Not needed |
| **O11** *(compact `Block` header)* | **DEFERRED** | Option A `13 B` = NO-GO; A-Prime `17 B` saves only `1.18%` | Low ROI + compat break | No | Tiny (`1.18%`) / High | Optional |
| **O12** *(PMTUD `1,350 B`)* | **NO-GO** | Exceeds `1,280 B` IPv6 min MTU for `1.28%` gain | **Yes** | No | Tiny (`1.28%`) / High risk | Not needed |
| **O15** *(CUDA `scale_cuda`)* | **EXTERNAL VALIDATION** *(RTX 5060 Ti PASS)* | Only tested on 1 GPU (`-82.9%` / `-54.0%` CPU) | Non-5060Ti GPU needed | No (test only) | High CPU win / Low | Core polish |
| **O16b** *(dormant `av1_nvenc`)* | **EXTERNAL VALIDATION** *(dormant opt-in)* | Needs multi-GPU & mixed-viewer AV1 validation | External test hardware | No (test only) | High BW / Med | Optional |

---

## 5. Test Coverage vs. Unverified Real-World Scenarios

| Proven (Verified Evidence) | Unverified (Cannot Claim Yet) |
| --- | --- |
| **Unit / integration:** `epilod-core` `319/319`, `epilod-installer-core` `32/32`, `epilod-party` `367/367` (`6` ignored), Node `297 + 75`, Worker Vitest `119/119`, `verifiedBadge` `6/6`. | **WAN & CGNAT:** Real ISP NAT traversal, TURN-heavy paths, PPPoE/WireGuard/IPv6 MTU. |
| **CI (`rustc 1.101.0`):** `53140832193` (PR #2) & `53142922409` (`main`) 100% green including `fmt`, `clippy -D warnings`, release `cargo check`. | **Packet loss / jitter / reorder** on real consumer routers and Wi-Fi. |
| **Single-PC E2E:** Real `ffmpeg.exe` + encrypted UDP + `mpv.exe`, ABR handoff, SmartRemux (8/10-bit/HDR/AV1), O14 parser, O15 failure injection, `WM_CLOSE` lifecycle & DPAPI persistence. | **Multiple simultaneous viewers** across separate devices & **relay-heavy topologies**. |
| **Live production:** Worker `v101` (`dcb0f9ef`) `/health` `200`, `/oauth/config` `200`, `100%` traffic, identical 12 bindings. | **Mixed GPU vendors** (Pascal/Turing/QSV/AMF), **weak CPUs / thermal throttling**, **long multi-hour sessions**, **A/V sync under real network stress**. |

---

## 6. Top Remaining Improvements (Ranked by Impact vs. Cost)

1. **Fix `UpdateTargetKbps` backoff reset** (`stream_host.rs:5316`) — High stability / Low cost.
2. **Fix `pending_epoch_reload` `start_secs` via `seg_start_secs()`** (`stream_viewer.rs:2580, 2756`) — High correctness / Very low cost.
3. **Lower `libopus -compression_level` `10` → `5`** (`stream_host.rs:1606`) — High SW-host CPU win / Trivial cost.
4. **Pace `InitChunk` bursts** through the send queue (`stream_host.rs:3443, 4599, 5261`) — High weak-link startup reliability / Medium cost.
5. **Wire `prewarmNextEpisode`** in Auto-Next countdown (`src/components/WatchRoom.tsx`) — High binge UX win / Low cost.
6. **Cache `EPILOD_*_FORENSICS` env vars with `OnceLock<bool>`** in `stream_viewer.rs` — Low–Med / Trivial cost.
7. **Eliminate double allocation in `StreamCrypto::seal()` & pre-size `StreamPacket::encode()`** (`p2p_stream.rs:398, 923`) — Medium / Low–Med cost.
8. **Run real 2-PC LAN + WAN/CGNAT + non-RTX-5060Ti field validation** — Highest confidence unlock before declaring full maturity.

**Operational follow-ups outside code:** Rotate Cloudflare TURN credentials (`H14`), upgrade CI `actions/checkout@v4` / `setup-node@v4` when convenient, and note `v0.6.5+` live GUI updater E2E remains deferred until a release is intentionally cut.

---

## 7. What Should Be Frozen (Do NOT Change)

- Wire header prefix (`0x80..=0xBF`), packet type IDs (`0x01..=0x16`), and `STREAM_BLOCK_PAYLOAD_BYTES = 1100`.
- `StreamCrypto` KDF labels, Ed25519 canonical messages, and post-AEAD `ReplayWindow1024` commit order.
- Strict 1-hop `RelayForward` restriction and `PeerCaps` sanitization.
- Fail-closed `can_smart_remux_for_peers` (DoVi P5, HDR conflict, AV1 gate) and O15 `cuda_disabled` fallback.
- Asymmetric mirror hysteresis (`10s`/`3s` promote, `5s` demote, `2.5s` disconnect) and correlated backoff (`>= 2` peers & `>= 50%`).
- `StreamViewerBuffer` dynamic-duration retention on byte eviction (`stream_viewer.rs:468–469`).

---

## 8. Is Streaming Near Its Practical Potential?

**Yes, architecturally** — the protocol, encryption, smart remux, hardware fallbacks, FEC, and LEDBAT foundations are cohesive and well-bounded. The **4–6 targeted fixes** in §6 extract the last clear software/stability wins without rewriting the architecture. **Before claiming true field-proven peak quality**, the missing evidence is exclusively **multi-device LAN/WAN/CGNAT, mixed-GPU, weak-CPU, and long-session telemetry** (§5).
