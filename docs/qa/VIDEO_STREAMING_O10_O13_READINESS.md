# Epilod Party — O10 & O13 Strict Read-Only Readiness Audit

**Audit Type:** Strict Read-Only (no source/test/config/formatting edits; no Git mutations)
**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `75bd1178bad64b782a5f2ad78bf9460c6bf87e96` (PR1 `d6b0f9d` → O7-A `c015964` → O7-B `b87501a` → O6-A v3 `d0f87d9` → O8-A `b82063c` → O8-B `75bd117`)

---

## 1. Executive Summary & Verdicts

| Workstream | Current State | Estimated Wire Savings | Risk | Verdict |
| --- | --- | --- | --- | --- |
| **O10** (Remove remaining `InitChunk` 2× back-to-back dup) | **PARTIALLY COMPLETE** (`SegmentMeta` dup already narrowed to 1st meta/epoch) | `~1.2–2.5 KB/epoch/peer` | **Very Low** | **GO (ship first)** |
| **O13** (Direct-mode control-plane trimming at `N=1`) | **NOT STARTED** | **`~2.0–4.5 kbps`** (mostly viewer/host control overhead) | **Low–Med** (must NOT suppress `PeerCaps`, `DelayPing`, or initial `SwarmAdvert` flags!) | **CONDITIONAL GO (throttle, do NOT disable)** |

**Recommendation:** Implement **O10 first**, then **O13 second** in two separate, minimal PRs (zero wire-protocol changes required for either).

---

## 2. O10 — Remove Unconditional `InitChunk` 2× Duplication

### 2.1 What Is Already Implemented
- **`SegmentMeta` 2× dup is already narrowed** to only the **first** `SegmentMeta` per peer per epoch via `epoch_first_meta_sent_to` (`src-tauri/src/stream_host.rs:2329, 2447, 2472–2475, 2867`) and `relay_first_meta_sent` (`lines 2331, 2737–2738, 2898–2899`), reset on epoch change (`lines 4036–4037`).

### 2.2 What Remains Incomplete
- `StreamPacket::InitChunk` is still sent **2× back-to-back** per chunk on initial delivery:
  - `src-tauri/src/stream_host.rs:2458–2468` (direct-send path)
  - `src-tauri/src/stream_host.rs:2878–2889` (swarm-send path)
  - `src-tauri/src/stream_host.rs:3324–3334` (periodic advert loop when `!init_sent_to`)
  - Additional `InitChunk` / `AudioInitChunk` send sites to audit during implementation: `lines 3396, 3948, 4127, 4331, 4570, 4595, 4740`.
- **Root cause:** Legacy startup-loss insurance added before `SWARM_FLAG_HAS_INIT`, `init_sent_to`, and viewer retry stabilized. Back-to-back identical packets suffer correlated burst loss and waste `~1.2–2.5 KB/epoch/peer`.

### 2.3 Safety & Compatibility Analysis
- **Backward compatible:** Zero wire-format change; older peers decode `1×` `InitChunk` identically.
- **Loss recovery:** Relies on `SWARM_FLAG_HAS_INIT` (`stream_viewer.rs:1382–1384`) and Host retry when `!has_init` (must be kept intact!).
- **Late join / O7-B / O8 / ABR:** Neutral (only removes redundant second identical copy).
- **Audio/video sync & FEC:** Unaffected (`InitChunk` carries `ftyp+moov` only; FEC operates on segment `Block`s).

---

## 3. O13 — Direct-Mode Control-Plane Trimming (`peers == 1`)

### 3.1 Intended Optimization
Reduce periodic `SwarmAdvert` wire traffic and wakeups when there is only **1 direct viewer** (`peers.len() == 1`, no relay routes, no swarm mesh). Phase 3 E4 measured `3_plus_ctrl_trim` reducing viewer uplink from **`3.2 → 1.2 kbps` (`-62.5%`)** and host downlink by **`~2.0 kbps`**.

### 3.2 Critical Safety Trap Found in Current Code
Unlike the simplified Phase 3 E4 harness, **production `SwarmAdvert` cannot simply be turned off unconditionally at `N=1`**:

| Packet / Field | Consumer | Why Blind Removal Breaks Production |
| --- | --- | --- |
| **Host `SwarmAdvert`** (`stream_host.rs:3299–3338`) | `stream_viewer.rs:1819–1822` | Delivers `epoch`, `have_seg_base`, `data_mode`, `upload_kbps`, and `reachable_peers_mask` (triggers `init_asm.reset()` / `seg_asm.reset_epoch` on epoch change and seeds reachability for a joining 2nd peer) |
| **Viewer `SwarmAdvert`** (`stream_viewer.rs:1385–1397`) | `stream_host.rs:4525+` | Delivers **`SWARM_FLAG_HAS_INIT`** (stops init resends) and **`SWARM_FLAG_FEC_V1`** (enables FEC for the viewer!) |
| **`PeerCaps` refresh** (`stream_host.rs:3219–3223`, every `2_000ms`) | O7-B `supports_dynamic_durations` (`8_000ms` stale window) | **MUST NOT be trimmed** — trimming beyond `8_000ms` would trigger false-positive one-shot `SmartRemux -> Transcode` fallback! |
| **`DelayPing`** (`stream_host.rs:3339–3340`) | LEDBAT delay controller | **MUST NOT be trimmed** — drives RTT and queue-delay congestion control |

### 3.3 Safe O13 Design (Throttle, Do NOT Suppress)
- Keep **`PeerCaps`** (`2_000ms`) and **`DelayPing`** completely untouched.
- When `direct_peers.len() == 1` (and `relay_routes.is_empty()`):
  - **Emit `SwarmAdvert` immediately** on any state change: `epoch`, `has_init`, `flags` (`data_mode`, `want_audio`, `FEC`), `have_seg_base` jump, or `peers.len()` changing (`1 ↔ 2+`).
  - **Throttle steady-state unchanged `SwarmAdvert`** (e.g., from current tick cadence to **`2_500–3_000ms`**) once `has_init` is confirmed.
  - Captures the bulk of E4's control-plane savings with **zero risk** to O7-B capability freshness, FEC activation, epoch sync, late join, or `N=1 → N=2` ramp-up.

---

## 4. Shared Paths, Ordering & Rollback Boundaries

- **Shared files:** `src-tauri/src/stream_host.rs` (both O10 & O13) and `src-tauri/src/stream_viewer.rs` (O13 only).
- **Order:**
  1. **O10** (`stream_host.rs` only) — remove 2nd immediate `InitChunk` copy in direct/swarm/advert sends while preserving loss recovery via `!has_init` retry.
  2. **O13** (`stream_host.rs` + `stream_viewer.rs`) — state-change-driven steady-state `SwarmAdvert` throttling at `N=1`, keeping `PeerCaps` and `DelayPing` untouched.
- **Rollback:** Independent single-commit reversals for O10 and O13.

---

## 5. Concrete Test Matrix & Acceptance Criteria

| Layer | O10 Test / Gate | O13 Test / Gate |
| --- | --- | --- |
| **Unit** | Count outbound `InitChunk` sends per chunk on initial direct/swarm/advert delivery → assert **`1×`** (not `2×`); verify dropped-init retry still recovers | Verify `SwarmAdvert` fires immediately on `epoch`/`has_init`/`flags`/`N=1→2` change; verify steady-state unchanged `N=1` throttles cleanly; verify `PeerCaps` still refreshes every `2_000ms` |
| **Integration / Weak-Net** | Verify viewer completes `init.mp4` under `5%` burst loss (`ADSL-700k`) with `0` hangs | Verify `FEC` activates (`SWARM_FLAG_FEC_V1`), `has_init` converges, and O7-B `8_000ms` stale-peer fallback never false-triggers at `N=1` |
| **E2E Gate** | Complete unfiltered `stream_e2e` (`10/10`, `30/30` for final acceptance) | Complete unfiltered `stream_e2e` (`10/10`, `30/30` for final acceptance) |

---

## 6. Final Verdicts

- **O10:** **GO** (small, isolated, zero protocol break — ship first).
- **O13:** **CONDITIONAL GO** (implement **steady-state `SwarmAdvert` throttling only** after O10; never suppress `PeerCaps`, `DelayPing`, or state-change `SwarmAdvert`s).
