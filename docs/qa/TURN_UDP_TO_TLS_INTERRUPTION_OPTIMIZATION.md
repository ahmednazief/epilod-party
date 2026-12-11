# TURN UDP-to-TLS Mid-Session Interruption Optimization

**Date:** 2026-12-11  
**Scope:** Stage-by-stage latency breakdown and safe optimization of mid-session TURN UDP blackhole → TURN TLS (`:443`) failover in `src-tauri/src/p2p.rs` and `src-tauri/src/turn.rs`.

---

## 1. Stage-by-Stage Interruption Breakdown (Before vs. After)

| Stage | Before (ms) | After (ms) | Notes / Source |
| :--- | :--- | :--- | :--- |
| **1. Idle-before-probe window** | `1,200 ms` | `600 ms` | `poll_udp_health` in `src-tauri/src/p2p.rs` (`idle_before_probe`). |
| **2. Authenticated `Refresh(600)` probe misses (`max_misses = 2`)** | `2 × 700 = 1,400 ms` | `2 × 420 = 840 ms` | `probe_timeout` lowered to `420 ms` while still tolerating `<= 420 ms` WAN RTT/jitter and 1 isolated packet drop. |
| **3. 120 ms actor tick quantization** | `0–120 ms` | `0–120 ms` | Measured total detection in `turn_udp_blackhole_triggers_tls_fallback_diagnostics_within_3s`: **`1,560 ms`** (down from `~2,600–2,720 ms`). |
| **4. Dead UDP `Refresh(0)` teardown** | `0–80 ms` (serial) | `0 ms` (off critical path) | `dead_alloc.refresh(0)` moved to a detached background `tokio::spawn` after `turn_alloc.take()` and after `allocate_turn_tls` is spawned. |
| **5. TLS `:443` connect + `Allocate` + `ChannelBind` (`0x0109`)** | `~310 ms` | `~310 ms` | Measured in live Cloudflare TURN canary: TLS Allocate `253 ms` + `ChannelBind` `57 ms`. |
| **6. First TLS media frame + jitter-buffer decode** | `~20–60 ms` | `~20–60 ms` | Preserves existing Opus encoder/decoder, X25519 keys, and `tx_seq` (0 ms mic/DSP restart). |
| **Total Expected End-to-End Interruption** | **`~2.9–3.1 s` (up to `3.5 s`)** | **`~1.8–1.95 s`** | **~1.16 s reduction** without permanent dual allocations or duplicate media. |

---

## 2. Evaluated Optimizations & Trade-Offs

1. **Implemented — Faster Bounded Authenticated Health Probing (`600 ms` idle, `420 ms` timeout, `2` misses):**
   - Cuts detection from `2,600 ms` to **`1,560 ms`** measured on the production `run_p2p_actor_inner` path.
   - Zero extra TURN quota grants (reuses the active allocation via authenticated `Refresh(600)`).
   - Zero traffic during Direct P2P (`turn_alloc` is `None`).
   - Still requires 2 consecutive missed authenticated `0x0104` replies, avoiding false positives on single-packet drops or normal jitter (`<= 420 ms`).
2. **Implemented — Non-Blocking Dead UDP `Refresh(0)` Cleanup:**
   - `turn_alloc.take()` clears the dead UDP allocation atomically, spawns `allocate_turn_tls` immediately, and runs `dead_alloc.refresh(0)` asynchronously in the background so UDP teardown never delays TLS startup.
3. **Rejected — Permanent Standby Dual TLS Allocation:**
   - Keeping a second live TLS `TurnAllocation` open whenever TURN UDP is active would double TURN port/allocation usage, double keepalive traffic, and complicate `turn_rx` / `TurnRelay` state for a rare mid-session UDP-only blackhole. Not justified.

---

## 3. Verification Results

- `cargo test --manifest-path src-tauri/Cargo.toml --lib turn_udp_blackhole_triggers_tls_fallback_diagnostics_within_3s -- --nocapture`: **PASS** (`turn_udp_dead_detected_ms=1560`, asserted `<= 2000 ms`).
- Full `epilod_party_lib`, `epilod-core`, and `server/epilod-sync` suites re-run after the optimization with **0 failures**.
- Live Cloudflare mid-session UDP→TLS `:443` media swap on two physical devices remains unverified (TLS `:443` Allocate + `ChannelBind` + `ChannelData` were verified independently in the live Cloudflare canary).
