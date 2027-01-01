# O8-C Phase 1.2 — AV1 SmartRemux Startup & Deferred Activation Audit

- **Date:** 2026-12-31
- **Mode:** Strictly read-only audit (no source/test edits, no staging, no commits).
- **Verdict:** **`NEEDS IMPLEMENTATION`** *(if automatic P2P AV1 SmartRemux activation is desired; otherwise current Phase 1.1 state is safe and dormant under Option A).*

## 1. Exact Source Paths & Call Sites

- `start_p2p_stream` ([stream_host.rs:7245-7404](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs#L7245-L7404)): calls `self.stop().await`, spawns a fresh `spawn_host_p2p_pump` (new empty `PeerCapsRegistry`), then immediately calls `self.start_internal(...)`.
- `start_internal` ([stream_host.rs:7630-7726](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs#L7630-L7726)): evaluates SmartRemux eligibility **once** (`can_start_av1_smart_remux` at `L7694` for `"av1"`, `can_smart_remux` for HEVC/H.264).
- `CheckAv1SmartRemuxEligibility` handler ([stream_host.rs:4785](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs#L4785)): evaluates `can_smart_remux_for_peers` directly against the P2P task's authoritative `peer_caps` (`8_000ms` TTL).
- `should_activate_av1_gate` ([stream_host.rs:505](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs#L505)): sets `is_av1_active = true` only when `SmartRemux("av1")` or `Av1Nvenc` is actually selected.
- `av1_blocked_peers` send gate ([stream_host.rs:3742-3836](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/stream_host.rs#L3742-L3836)): blocks every normal/recovery/relay packet to peers without fresh `CAP_VIEWER_AV1` when `is_av1_active == true`.
- Mode transitions out of `SmartRemux`: `adapt_bitrate_in_place_with_actor` (`L6833`) and `fallback_av1_to_hevc` (`L7928`). **Zero transitions from `Transcode` → `SmartRemux` exist.**

## 2. Startup-to-Peer-Capability Lifecycle Diagram

```mermaid
sequenceDiagram
    participant Host as start_p2p_stream
    participant P2P as P2P Task (PeerCapsRegistry)
    participant Start as start_internal
    participant Viewer as Remote Viewer(s)

    Host->>Host: stop() (clears old state & is_av1_active)
    Host->>P2P: spawn_host_p2p_pump (empty PeerCapsRegistry)
    Host->>Start: start_internal() immediately (0ms wait)
    Start->>P2P: CheckAv1SmartRemuxEligibility (oneshot, 150ms)
    P2P-->>Start: false (empty registry!)
    Start->>Start: Permanently selects Transcode (is_av1_active=false)
    Viewer-->>P2P: PeerCaps(CAP_VIEWER_AV1) arrives later
    Note over P2P,Start: peer_caps.upsert() does NOT trigger mode reevaluation
```

## 3. Explicit Decision Semantics

- **Evaluated once or repeatedly?** **Exactly once** at `start_internal` (`L7694`).
- **Can `HostEncodeMode` change after startup?** Only **one-way** (`SmartRemux → Transcode`), never `Transcode → SmartRemux`.
- **Does a new `PeerCaps` registration trigger reevaluation?** **No.**
- **First peer connects after startup with `CAP_VIEWER_AV1`?** Session remains on `Transcode` permanently.
- **Second peer connects with different capabilities?** If already in `SmartRemux("av1")`, `av1_blocked_peers` immediately blocks it and triggers `fallback_av1_to_hevc`.
- **Can a temporarily empty registry cause a permanent non-AV1 decision?** **Yes — that is what happens on every normal new P2P session today.**
- **Can a stale snapshot authorize AV1?** **No** — `CheckAv1SmartRemuxEligibility` reads the authoritative registry with `8_000ms` TTL and fails closed.

## 4. Mid-Session `av1_blocked_peers` Gate Audit

When `is_av1_active == true`, every send path (`L3792`, `L3807`, `L3819`, `L3835`) checks `!av1_blocked_peers.contains(peer)`:
- New non-AV1 peer → blocked immediately + one-shot `FallbackEncoderToHevc`.
- Unknown / stale peer → held up to `4_500ms`, then triggers `FallbackEncoderToHevc`.
- Disconnect / reconnect without `CAP_VIEWER_AV1` → treated as explicit non-AV1 → immediate fallback.
- Empty active peer set → nothing sent; zero incompatible packets can escape.
- PeerCaps update racing with TX → checked on each send loop tick inside the same single-threaded P2P task (no cross-task race between `upsert` and `av1_blocked_peers`).

## 5. Option A / B / C Comparison

| Option | Startup Latency | Mid-Playback Epoch Bump | Complexity / Risk | Real-World AV1 Activation |
| :--- | :---: | :---: | :---: | :--- |
| **A. Keep Phase 1.1 as-is** | None (`0ms`) | None | Minimal | Only if peers already registered before `start_internal` (dormant in normal startup). |
| **B. Bounded `PeerCaps` wait before mode choice (AV1 SDR8 only)** | `+0..1,000ms` max when AV1 file & peers not yet registered | **None** | Low | **Yes** — activates `SmartRemux("av1")` cleanly from `seg=0` with no codec swap! |
| **C. Mid-session `Transcode → SmartRemux("av1")` upgrade** | None | **Yes (`emit_init=true`, splice/reload)** | High | Yes, but risks visible glitch & race with ABR/seek/audio branch. |

## 6. Findings & Smallest Safe Next Step

- **P1 (Architectural):** No deferred activation exists; normal P2P startups permanently fall back to `Transcode` because `PeerCapsRegistry` starts empty.
- **P2 (Operational):** Option C's mid-session codec upgrade adds unnecessary playback disruption and race surface relative to Option B.
- **Recommended smallest safe next step (if automatic activation is wanted):** Implement **Option B** — strictly for 8-bit SDR AV1 files, optionally wait up to a bounded window (e.g. `1_000ms`) for the first known peer `PeerCaps` before locking `start_internal`'s mode choice; on timeout/unknown/non-AV1/mixed peers, fail closed to `Transcode` with zero AV1 segments emitted. Otherwise keep Option A (dormant opt-in) until AV1 becomes a priority.
