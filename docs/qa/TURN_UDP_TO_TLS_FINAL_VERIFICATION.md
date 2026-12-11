# TURN UDP-to-TLS Failover Optimization — Final Adversarial Verification & Remediation

**Date:** 2026-12-11  
**Primary Sources Verified & Updated:** `src-tauri/src/turn.rs`, `src-tauri/src/p2p.rs`, `docs/qa/TURN_UDP_TO_TLS_INTERRUPTION_OPTIMIZATION.md`

---

## Executive Summary

| Invariant | Verdict | Summary |
| :--- | :--- | :--- |
| **1. Health detection correctness** | **PASS** | Only authenticated `MSG_REFRESH_OK` (`0x0104`) replies matching `pending_health_probe` `tx_id` (and verified `0x0109` `ChannelBind` replies) call `note_server_activity()`. Inbound `ChannelData`/`DataIndication` cannot mask outbound UDP blackholes. |
| **2. Allocation lifecycle and concurrency** | **PASS** | **Remediated:** Extracted `spawn_turn_allocation_task` (`src-tauri/src/p2p.rs`) across all 3 allocation spawn sites. When `internal_rx` closes before `tx_clone.send(...)` delivers `Ok(late_alloc)`, the task executes a bounded `120 ms` `late_alloc.refresh(0)` before dropping it. Old cleanup tasks cannot mutate `turn_alloc`, `turn_alloc_gen`, or `turn_prefer_tls`. |
| **3. TLS fallback correctness** | **PASS** | `rebuild_voice_routing` enforces a single `TurnAllocation` and inserts each peer into `tx_keys` at most once, preventing duplicate UDP+TLS media transmission. Failed TLS allocations reset `turn_prefer_tls = false` with a 20 s backoff. |
| **4. Actual interruption measurement** | **PASS WITH LIMITATIONS** | Added `turn_udp_to_tls_media_failover_measures_all_stages_without_duplicates` measuring UDP media → `poll_udp_health` blackhole detection (`1,638 ms` full-suite / `1,639 ms` focused) → `handle_turn_allocated_event` → authenticated `0x0109` `ChannelBind` → first `ChannelData` delivery over simulated TLS duplex transport (`+0–1 ms` in-memory `tokio::io::duplex`) with zero duplicate UDP packets. **Limitation:** `native_tls::TlsConnector::new()` TCP+TLS handshake against a local mock server is not executed in unit tests (no cert-generation dependency or OS cert store mutation); TLS transport I/O is exercised via `spawn_turn_tls_io` over `tokio::io::duplex`. Real mid-session TLS recovery and first audio delivery remain unmeasured. |
| **5. Regression and resource impact** | **PASS** | Healthy UDP allocations in `allocate_turn_auto` return before the 350 ms TLS race delay opens a TCP socket. Probe traffic during active TURN UDP is ~1.67 req/s (`Refresh(600)` every 600 ms); zero TURN traffic occurs during Direct P2P. |

---

## 1. Health Detection Correctness — **PASS**

### Verified Behavior
- **Authenticated `Refresh(600)` Matching (`src-tauri/src/turn.rs:566-632`, `909-917`):**
  - `send_health_probe()` generates a 96-bit random `tx_id` (`random_tx_id()`), sends an authenticated `MSG_REFRESH_REQ` (`0x0004`, `ATTR_LIFETIME = 600`), and records `self.pending_health_probe = Some((tx_id, Instant::now()))`.
  - `handle_udp_turn_datagram()` verifies `MESSAGE-INTEGRITY` (`verify_stun_message_integrity(buf, k)`) on `MSG_REFRESH_OK` (`0x0104`) before forwarding `parsed.tx_id` to `refresh_ok_tx`.
  - `poll_udp_health()` only sets `matched_probe = true` when a received `tx_id` equals `self.pending_health_probe`'s `pending_id`, and only then calls `self.note_server_activity()`.
- **Inbound TURN Traffic Cannot Mask Outbound Blackholes (`turn.rs:867-880`):**
  - Inbound `ChannelData` (`0x40..`) and `MSG_DATA_IND` (`0x0017`) only forward payloads to `tx_in` and never call `note_server_activity()`.
  - `p2p.rs:4002-4003` calls `alloc.note_server_activity()` only when `alloc.handle_bind_reply(reply)` returns `true` (an authenticated `0x0109` matching a `pending_binds` `tx_id`).
- **Timeouts, Stale/Duplicate Replies, and Jitter (`turn.rs:609-630`):**
  - With `idle_before_probe = 600 ms`, `probe_timeout = 420 ms`, and `max_misses = 2` (`p2p.rs:7351-7355`), stale probe #1 replies, duplicate `0x0104` replies, and single isolated packet drops do not cause false fallback.
- **Supporting Tests:**
  - `turn::tests::turn_udp_health_detects_silent_blackhole_and_tolerates_delayed_refresh`
  - `turn::tests::turn_refresh_ok_rejects_unsolicited_or_unauthenticated_and_restores_on_valid_reply`
  - `p2p::tests::inbound_turn_channel_data_does_not_mask_outbound_udp_blackhole`

---

## 2. Allocation Lifecycle and Concurrency — **PASS**

### Verified Behavior & Remediation
- **Late Allocation Cleanup (`spawn_turn_allocation_task` in `src-tauri/src/p2p.rs`):**
  - All three TURN allocation spawn sites (`TurnCredentialsReady`, periodic `any_peer_needs_turn`, and `dead_udp_turn` immediate TLS fallback) now call `spawn_turn_allocation_task(&internal_tx, gen_id, creds, prefer_tls)`.
  - If the P2P actor exits and `internal_rx` is closed before `allocate_turn_auto` or `allocate_turn_tls` completes, `tx_clone.send(InternalEvent::TurnAllocated { .. })` returns `Err(SendError(...))`, and the spawned task runs `tokio::time::timeout(Duration::from_millis(120), late_alloc.refresh(0)).await` before dropping `late_alloc`.
  - Cleanup runs in the background task and never blocks actor shutdown, audio capture, DSP, or Opus. *(Runtime shutdown note: if the entire Tokio runtime is dropped before the `120 ms` `Refresh(0)` future completes, Tokio aborts background tasks; local sockets/channels still drop cleanly.)*
- **Atomic Detach & Non-Blocking Dead UDP Cleanup (`src-tauri/src/p2p.rs`):**
  - `let dead_alloc_opt = turn_alloc.take();` atomically removes the dead UDP `TurnAllocation` before `turn_prefer_tls = true` and `spawn_turn_allocation_task(..., true)`.
  - `dead_alloc.refresh(0)` runs inside a detached `80 ms`-bounded `tokio::spawn` holding no references to `turn_alloc`, `turn_alloc_gen`, or `turn_prefer_tls`.
- **Generation, Network-Change, and Shutdown Guards:**
  - `invalidate_turn_for_network_change()` increments `turn_alloc_gen`, clears `turn_alloc_in_flight` and `turn_prefer_tls`, and returns `turn_alloc.take()` for bounded `Refresh(0)` cleanup.
  - `handle_turn_allocated_event()` rejects stale `gen_id != *turn_alloc_gen` and `!any_peer_requires_turn(...)` results with bounded `120 ms` `Refresh(0)` cleanup.
  - Both `P2pControlCmd::Shutdown` and post-loop actor exit execute bounded `120 ms` `alloc.refresh(0)` on `turn_alloc.take()`.
- **Supporting Tests:**
  - `p2p::tests::late_turn_allocation_sends_refresh_zero_when_actor_receiver_closed` (**NEW**)
  - `p2p::tests::late_turn_allocation_cleanup_is_bounded_when_server_unresponsive` (**NEW**)
  - `p2p::tests::guaranteed_turn_cleanup_on_handle_drop_and_actor_exit`
  - `p2p::tests::turn_alloc_gen_ignores_stale_results_across_ipv4_path_loss_and_rebind`

---

## 3. TLS Fallback Correctness — **PASS**

### Verified Behavior
- **Confirmed-Only Routing & Single Active Transport (`src-tauri/src/p2p.rs:2176-2293`):**
  - `rebuild_voice_routing()` operates on a single `turn_alloc: Option<&TurnAllocation>` and deduplicates per peer via `tx_keys.insert(key.clone())`. Only peers with a confirmed `turn.channel_for(peer_turn_addr)` receive `transport = "turnRelayed"` with either `turn_tls_tx = Some(...)` (TLS) or `turn_udp_sock = Some(...)` (UDP), never both.
- **Recoverability & `turn_prefer_tls` Reset:**
  - `turn_prefer_tls` resets to `false` on TLS allocation failure (with 20 s `turn_alloc_failed_until` backoff), 40-minute `TURN_REALLOC_AFTER`, teardown after Direct recovery / voice leave, `TurnRxEvent::Closed`, IPv4 path loss/rebind, and unnecessary allocation when all peers became Direct.
- **Supporting Tests:**
  - `p2p::tests::turn_prefer_tls_resets_after_tls_failure_for_udp_first_retry`
  - `turn::tests::turn_tls_channel_bind_requires_success_confirmation`
  - `turn::tests::unconfirmed_channel_never_routes_voice_channel_data`

---

## 4. Actual Interruption Measurement — **PASS WITH LIMITATIONS**

### Measured Timings vs. Unmeasured Stages & Combined Estimate
1. **Measured Local UDP Failure Detection & Simulated TLS Duplex Routing Transition (`p2p::tests::turn_udp_to_tls_media_failover_measures_all_stages_without_duplicates`):**
   - Exercises real UDP `TurnAllocation` media TX → `poll_udp_health(600ms, 420ms, 2)` → `dead_alloc.refresh(0)` → `spawn_turn_tls_io` over `tokio::io::duplex` (simulated TLS duplex transport; no TCP/TLS handshake) → `handle_turn_allocated_event` → authenticated `0x0109` `ChannelBind` → `rebuild_voice_routing` → first `ChannelData` delivery over simulated TLS duplex transport (`udp_media_after_blackhole == 0`) → `Refresh(0)`.
   - **Observed timestamps (focused run):**
     - `last_udp_media_ms=0`
     - `udp_dead_detected_ms=1639` *(measured local UDP failure detection)*
     - `tls_alloc_done_ms=1639` *(in-memory `tokio::io::duplex` creation)*
     - `channel_bind_ok_ms=1640` *(simulated TLS duplex `0x0109`)*
     - `first_tls_media_ms=1640` *(first `ChannelData` delivery over simulated TLS duplex transport)*
   - **Observed timestamps (full `epilod_party_lib` suite run):**
     - `last_udp_media_ms=0`, `udp_dead_detected_ms=1638`, `tls_alloc_done_ms=1638`, `channel_bind_ok_ms=1638`, `first_tls_media_ms=1638`.
   - `p2p::tests::turn_udp_blackhole_triggers_tls_fallback_diagnostics_within_3s`: `turn_udp_dead_detected_ms=1708` *(measured local UDP failure detection, asserted `<= 2000 ms`)*.
2. **Separate Live Cloudflare TLS Canary (Prior Standalone Measurement):**
   - Live Cloudflare TLS `:443` `Allocate`: `253 ms`; `ChannelBind`: `57 ms` (~`310 ms` combined).
3. **Unmeasured Real Mid-Session TLS Recovery & Arithmetic Estimate:**
   - `allocate_turn_tls()` uses `native_tls::TlsConnector::new()` (Windows Schannel system trust store). `src-tauri/Cargo.toml` has no certificate-generation dependency (`rcgen`/`openssl`), and weakening TLS validation or mutating the OS trust store is prohibited.
   - Consequently, real mid-session TCP/TLS handshake recovery and first live TLS audio delivery are **unmeasured**.
   - Any combined figure is strictly an **arithmetic estimate** derived from separate measurements — **not** an established or measured end-to-end recovery time:
     - Measured local failure detection / routing transition: `~1,638–1,708 ms`
     - Separate live Cloudflare TLS `Allocate` + `ChannelBind` canary: `~310 ms`
     - Combined arithmetic estimate range: **`~1,948–2,018 ms`** (excluding jitter-buffer decode; obtained from separate runs, never in one continuous failover session).

---

## 5. Regression and Resource Impact — **PASS**

- `allocate_turn_auto()` (`turn.rs:932-972`) delays `allocate_turn_tls()` by `350 ms`, so healthy UDP allocations never open TCP/TLS connections.
- Active TURN UDP sessions send `Refresh(600)` every `600 ms` (~1.67 req/s; zero during Direct P2P). Sustained WAN RTT `> 420 ms` across two consecutive probes will trigger TLS fallback.
- Microphone capture, WASAPI/CPAL, DSP/AEC3, Opus encoding/decoding, X25519/ChaCha20Poly1305 keys, `tx_seq`, and Direct P2P paths remain untouched.

---

## Test Verification Results (Post-Final-Edit)

| Suite | Command | Result |
| :--- | :--- | :--- |
| **Rust Desktop Lib (`epilod_party_lib`)** | `cargo test --manifest-path src-tauri/Cargo.toml --lib -- --nocapture` | **230 passed, 0 failed, 3 ignored** |
| **Rust Core (`epilod-core`)** | `cargo test -p epilod-core --quiet` | **244 + 1 passed, 0 failed** |

## What Remains Unverified
1. **In-process `native_tls` TCP/TLS handshake and first live TLS audio delivery during mid-session failover** (blocked in unit tests by Schannel root-store trust without adding a cert-gen dependency; TLS `Allocate` + `ChannelBind` + `ChannelData` were verified independently against live Cloudflare TURN).
2. **Real two-device cross-NAT hardware failover** under a live mid-call firewall/UDP blackhole.
3. **Full Tokio runtime shutdown mid-cleanup:** If the entire Tokio runtime is dropped before a background `120 ms` `Refresh(0)` completes, Tokio aborts the task (local sockets still drop cleanly, though the server-side `Refresh(0)` may not flush).
