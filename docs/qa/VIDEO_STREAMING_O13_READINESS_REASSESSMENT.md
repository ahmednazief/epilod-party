# Epilod Party — O13 Strict Read-Only Readiness Reassessment

**Audit Type:** Strict Read-Only (no source/test/config/formatting edits; no Git mutations)
**Date:** 2026-12-30
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `97d984cbac184f6883d5ef7998bcb9c804ad6aa9` (PR1 `d6b0f9d` → O7-A `c015964` → O7-B `b87501a` → O6-A v3 `d0f87d9` → O8-A `b82063c` → O8-B `75bd117` → O10 `97d984c`)

---

## 1. Objective & Exact O13 Scope

Reduce steady-state `SwarmAdvert` control-plane traffic and timer wakeups when streaming in **direct 1-viewer mode** (`direct_peers.len() == 1`, `relay_routes.is_empty()`), **without** suppressing:
- **`PeerCaps` refresh** (`src-tauri/src/stream_host.rs:3217–3225`, every `2_000ms` — required by O7-B's `8_000ms` stale-peer fail-closed guard).
- **`DelayPing`** (`src-tauri/src/stream_host.rs:3339–3340` — required by LEDBAT RTT and queue-delay control).
- **`SwarmStatus`** (`src-tauri/src/stream_viewer.rs:1206, 1279–1295`, every `500ms` — drives ABR buffer/starvation feedback and urgent seeks).
- **Initial/unconfirmed `SwarmAdvert`s** while `!has_init` or when any state field changes.

---

## 2. Current Implementation State (Post-O10 `97d984c`)

| Path | Exact Location | Current Cadence | O13 Target Behavior |
| --- | --- | --- | --- |
| **Host `advert_tick` → `SwarmAdvert`** | `src-tauri/src/stream_host.rs:3299–3338` | Every tick unconditionally | At `peers.len() == 1 && relay_routes.is_empty()` and steady-state unchanged (`epoch`, `flags`, `init_sent_to`, `have_seg_base`), throttle to **`3_000ms`**; emit immediately on any change or `peers.len() >= 2` |
| **Host `PeerCaps` refresh** | `src-tauri/src/stream_host.rs:3217–3225` | Every `2_000ms` or `use_swarm_now` flip | **Keep untouched** (O7-B `8_000ms` stale timer) |
| **Host `DelayPing`** | `src-tauri/src/stream_host.rs:3339–3340` | Every tick | **Keep untouched** (LEDBAT delay control) |
| **Viewer `advert_tick` → `SwarmAdvert`** | `src-tauri/src/stream_viewer.rs:1205, 1322–1397` | Every **`1_000ms`** unconditionally | At `direct_peers.len() == 1 && has_init` and steady-state unchanged (`epoch`, `flags`, `want_audio`), throttle to **`3_000ms`**; emit immediately on any change or `direct_peers.len() >= 2` |
| **Viewer `send_quick_advert!`** | `src-tauri/src/stream_viewer.rs:1245–1276` | `>= 150ms` throttle | Only keep full cadence while `!has_init` or during `N >= 2` swarm playback |

---

## 3. O10 Compatibility Assessment

- **No conflict if gated on `has_init`:** O10 (`97d984c`) removed the 4 redundant immediate back-to-back `InitChunk` sends (`lines 2467, 2887, 3333, 3957`) and relies on the viewer's `SWARM_FLAG_HAS_INIT` flag in `SwarmAdvert` to trigger Host's `!has_init` retry (`line 4603`).
- **Mandatory invariant:** Both Host and Viewer **MUST keep full `1_000ms` `SwarmAdvert` cadence until `has_init` is confirmed** (and immediately emit on epoch change when `init_asm` resets). Throttling only *after* `has_init` guarantees O10 startup/loss recovery suffers **zero** added latency.

---

## 4. Risks & Subsystem Assessment

| Subsystem | Risk | Mitigation |
| --- | --- | --- |
| **Protocol / older peers** | None | Zero wire-format changes; older peers accept `3_000ms` `SwarmAdvert` identically |
| **`InitChunk` / `AudioInitChunk` recovery (O10)** | Low (only if throttled before `has_init`) | Strictly disable throttling whenever `!has_init` or on epoch bump |
| **FEC activation (`SWARM_FLAG_FEC_V1`)** | Low | First viewer `SwarmAdvert` always emits immediately; steady-state throttling only kicks in after `has_init` + first advert sent |
| **Late join & `N=1 → N=2` transition** | Low | Any change in `direct_peers.len()` immediately bypasses the throttle |
| **O7-B variable-GOP / `PeerCaps`** | None if `PeerCaps` untouched | Never modify `last_caps_refresh_ms` (`2_000ms`) or `prune_stale(now, 8_000)` |
| **ABR / LEDBAT / AV sync** | None if `SwarmStatus` & `DelayPing` untouched | Both remain on original cadence |
| **Memory & performance** | Positive | Only adds two small `Option<...>` last-advert-state trackers; cuts steady-state `SwarmAdvert` packets by ~67% at `N=1` |

---

## 5. Missing Coverage & Proposed Minimal Implementation Sequence

1. **Pure-function helper** (`should_emit_direct_swarm_advert(...)`) in `stream_host.rs` and/or shared helper in `crates/epilod-core/src/p2p_stream.rs` covering:
   - Immediate emit on: first advert, `peer_count != 1`, `!has_init`, `has_relay`, `epoch` change, `flags` change, `have_seg_base` jump (Host), or `elapsed >= 3_000ms`.
   - Suppress unchanged steady-state `N=1` adverts while `elapsed < 3_000ms`.
2. **Unit tests** covering every trigger/suppression transition above.
3. **Wire Host (`stream_host.rs:3299–3338`) and Viewer (`stream_viewer.rs:1385–1397`)** using the pure helper.
4. **Rollback boundary:** Single clean revertable commit touching only `stream_host.rs` and `stream_viewer.rs` (plus optional helper).

---

## 6. Explicit Acceptance Criteria

1. Unit tests verify immediate emission on `epoch`/`flags`/`has_init`/`N=1→2` changes and suppression of unchanged `N=1` adverts within `3_000ms`.
2. `epilod-core::fmp4` (`9/9`), `stream_host::tests` (`41+/41+`), and `stream_viewer::tests` (`14+/14+`) pass.
3. Complete unfiltered `stream_e2e` passes **3 consecutive batches (`30/30`)** with zero retries, filters, ignored tests, modified assertions, or relaxed timeouts.
4. `ADSL-700k` and `HOST-250k-UL` confirm `init.mp4` recovery and `SWARM_FLAG_FEC_V1` activation remain fast (`< 500ms`).
5. `O7-B` stale-peer fallback never false-triggers during steady-state `N=1` playback.

---

## 7. Final Verdict

**`CONDITIONAL GO`** — Safe to implement **steady-state `SwarmAdvert` throttling at `N=1` (`3_000ms`)** strictly **after** `has_init` is confirmed and state is unchanged, leaving `PeerCaps`, `DelayPing`, `SwarmStatus`, and all `!has_init` / `N >= 2` paths untouched.
