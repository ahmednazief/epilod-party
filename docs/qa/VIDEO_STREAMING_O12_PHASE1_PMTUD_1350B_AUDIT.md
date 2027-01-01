# O12 Phase 1: PMTUD-Gated 1350B Payload — Strict Read-Only Investigation

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Mode:** **STRICT READ-ONLY** (no production source, test, protocol, or existing report edits)
**Verdict:** **`NO-GO`** *(high protocol/socket/swarm complexity and real MTU black-hole risk for only **`1.28%`** theoretical bandwidth gain)*

---

## 1. Current Implementation Map & Architectural Constraints

Searching `crates/epilod-core/src` and `src-tauri/src` confirms:
- **Zero PMTUD infrastructure exists:** No `IP_DONTFRAGMENT`, `IPV6_DONTFRAG`, `WSAEMSGSIZE` (`10040`), or RFC 8899 DPLPMTUD probing code is present anywhere in the codebase.
- **Global fixed `STREAM_BLOCK_PAYLOAD_BYTES = 1100`** (`crates/epilod-core/src/p2p_stream.rs:13`) is deeply baked into every layer:
  - `StreamPacket::encode` / `decode` rejects `data.len() > 1100` (`InitChunk`, `Block`, `AudioInitChunk`, `AudioBlock`, `FecBlock`, `UploadProbe`).
  - `RelayForward` rejects inner `payload.len() > 1100 + 128` (`1228 B`, `L1104`, `L1501`).
  - `expected_block_count()` (`L1741`) divides by the compile-time constant `1100`.
  - `InitAssembler` (`L1803`, `L1817–1818`), `FecBlock` XOR builder (`L1882–1913`), and `SegmentAssembler` (`L1994–2090+`) all compute byte offsets as `block_idx * STREAM_BLOCK_PAYLOAD_BYTES`.
- **Swarm sharing invariant:** Because `SegmentMeta.total_blocks`, `NackBitmap`, `FecBlock`, and peer-to-peer `Block` relay all index blocks by `block_idx * BLOCK_SIZE`, **per-peer variable block sizes cannot coexist inside the same segment** without redesigning segment indexing or clamping the entire swarm to `min(peer_pmtu)`.

---

## 2. Exact Byte Accounting Across Candidate Payload Sizes

Fixed `PKT_BLOCK (0x03)` overhead (verified from `p2p_stream.rs`):
- Plaintext header: **`31 B`** (`STREAM_PKT_BLOCK_HEADER_BYTES`)
- AEAD framing (`tag[4] + seq[8] + Poly1305[16]`): **`28 B`** (`STREAM_AEAD_FRAMING_BYTES`)
- L3/L4 header: **`28 B` (IPv4+UDP)** / **`48 B` (IPv6+UDP)**
- Direct L3 overhead: **`87 B` (IPv4)** / **`107 B` (IPv6)**
- `RelayForward` (`+5 B`) L3 overhead: **`92 B` (IPv4)** / **`112 B` (IPv6)**

| Payload | IPv4 Direct | IPv6 Direct | IPv4 Relay | IPv6 Relay | Overhead % (IPv4) | Saved vs `1100 B` (IPv4) | Pkts/s @ `1 Mbps` | Pkts/s @ `700 kbps` |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **`1,100 B` (current)** | `1,187 B` | `1,207 B` | `1,192 B` | `1,212 B` | **`7.33%`** | baseline | `113.6` | `79.5` |
| `1,200 B` | `1,287 B` | **`1,307 B`** *(>1280)* | `1,292 B` | **`1,312 B`** *(>1280)* | `6.76%` | `-0.57%` (`5.7 kbps/Mbps`) | `104.2` | `72.9` |
| `1,250 B` | `1,337 B` | **`1,357 B`** *(>1280)* | `1,342 B` | **`1,362 B`** *(>1280)* | `6.51%` | `-0.82%` (`8.2 kbps/Mbps`) | `100.0` | `70.0` |
| `1,300 B` | `1,387 B` | **`1,407 B`** *(>1280)* | `1,392 B` | **`1,412 B`** *(>1280)* | `6.27%` | `-1.06%` (`10.6 kbps/Mbps`) | `96.2` | `67.3` |
| **`1,350 B`** | `1,437 B` | **`1,457 B`** *(>1280)* | `1,442 B` | **`1,462 B`** *(>1280)* | **`6.05%`** | **`-1.28%` (`12.8 kbps/Mbps`)** | `92.6` | `64.8` |

*(All values above are exact calculations from code constants, not live WAN measurements.)*

---

## 3. PMTUD Feasibility & MTU Black-Hole Risk

1. **Guaranteed IPv6 minimum MTU wall (`1,280 B`, RFC 8200):**
   - Current `1,100 B` payload keeps **every** mode under `1,280 B` (`1,187 B` IPv4 / `1,207 B` IPv6 / `1,212 B` IPv6 Relay).
   - Every candidate `>= 1,200 B` exceeds `1,280 B` on IPv6 (direct and relay).
   - `1,350 B` IPv6 Relay (`1,462 B`) exceeds common VPN/WireGuard (`1,420 B`), DS-Lite/CGNAT (`1,400–1,460 B`), and approaches PPPoE (`1,492 B`) limits.
2. **Windows UDP PMTUD constraints:**
   - Reliable end-to-end discovery cannot rely on ICMP errors (frequently filtered on consumer routers/ISPs) or local `send_to` success.
   - Safe discovery requires **RFC 8899 DPLPMTUD**: setting `IP_DONTFRAGMENT` / `IPV6_DONTFRAG` via raw socket options, sending authenticated variable-size probe packets, waiting for peer ACKs, tracking per-route (direct + relay hop) PMTU, and black-hole fallback on repeated probe loss.
   - Relay paths require end-to-end confirmation across **both** legs (`Host → Helper` and `Helper → Target`), and any single constrained peer forces a swarm-wide downgrade (or breaks shared block indexing).

---

## 4. Interaction & Regression Audit

Implementing adaptive `1,350 B` payloads would require coordinated changes across:
- `StreamPacket::encode`/`decode` bounds (`p2p_stream.rs`)
- `SegmentMeta` (wire-visible block size field or new capability + versioned opcode)
- `SegmentAssembler`, `InitAssembler`, and `FecBlock` XOR builder (dynamic stride per segment)
- `RelayForward` payload limit (`STREAM_BLOCK_PAYLOAD_BYTES + 128`)
- `wire_bytes_*` LEDBAT pacing formulas
- Windows DF-flag socket options and DPLPMTUD probe/timer/black-hole state machine

No interaction benefit exists for O8-C AV1 SmartRemux, O16a Libx265, O16b, Weak-Link ABR, or FEC; instead, every one of those systems inherits regression surface from variable block sizes.

---

## 5. Final Verdict & Unresolved Assumptions

**Verdict: `NO-GO`**

- **Current `1,100 B` payload is already in the optimal safety/efficiency window** (`1,187 B` IPv4, `1,207 B` IPv6, `1,212 B` IPv6 Relay — strictly under `1,280 B` IPv6 min MTU and safe across PPPoE, WireGuard, CGNAT, and mobile networks).
- **Upside of `1,350 B` (`1.28%` = `~9 kbps` @ 700 kbps ADSL, `~12.8 kbps` per Mbps)** does not justify a DPLPMTUD stack + swarm-wide block-size redesign + MTU black-hole risk.
- **Unresolved assumption (only relevant if ever revisited):** Actual real-world ISP/VPN path MTU distribution across Epilod users (cannot be measured on single-PC loopback).

---

## 6. Constraints Confirmation
- Strict read-only investigation: zero source, test, protocol, or existing QA report edits.
- Only this new report was created.
- No staging, commits, push, deploy, release, reset, clean, stash, checkout, or discard performed.
- All dirty and untracked files preserved untouched; AV1 remains opt-in and dormant.
