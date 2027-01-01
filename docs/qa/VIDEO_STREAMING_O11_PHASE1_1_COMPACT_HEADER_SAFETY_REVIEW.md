# O11 Phase 1.1: Compact Block Header — Strict Read-Only Protocol Safety Review

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Mode:** **STRICT READ-ONLY** (no production source, test, protocol, or existing report edits)
**Verdict:** **`NO-GO` for Option A (`13 B`, `sid_tag: u16`, `epoch: u16`)** / **`CONDITIONAL GO` (Low Priority) for Safer Option A-Prime (`17 B`, `sid_tag: u32`, `epoch: u32`, no `data_len`)**

---

## 1. Exact AEAD Framing & Wire-Byte Verification

Verified verbatim against `crates/epilod-core/src/p2p_stream.rs`:
- `seal()` (`L398–419`): `header = tx_tag[4] || tx_seq.to_be_bytes()[8]` (`12 B`, passed as ChaCha20Poly1305 AAD), `nonce = nonce_from_seq(seq)`, appends `16 B` Poly1305 tag.
- `open()` (`L422–447`): enforces `len >= 12 + 16`, constant-time `ct_eq_4(tag)`, `replay.check(seq)` (`STREAM_REPLAY_WINDOW_PACKETS = 1024`), AEAD decrypt/verify, and calls `replay.commit(seq)` **only after** AEAD succeeds.
- Phase 1's byte accounting matches the implementation **with zero discrepancy**:
  - Current `PKT_BLOCK (0x03)` plaintext header: `31 B`
  - Encrypted UDP payload (full `1,100 B`): `4 + 8 + 31 + 1,100 + 16 =` **`1,159 B`**
  - L3 IPv4 datagram (`+28 B`): **`1,187 B`** *(IPv6 `+48 B`: **`1,207 B`**)*
  - `RelayForward` (`+5 B` header): **`1,192 B`** IPv4 / **`1,212 B`** IPv6

---

## 2. Critical Safety Review

### A. Session Tag Safety (`sid_tag: u16`) — **REJECT Option A's 16-bit tag**
- **Collision probability:** A 16-bit tag has a `1 / 65,536` (`~1.53e-5`) collision probability between two random sessions (`50%` birthday collision at `~301` sessions). It is **not** collision-safe.
- **What protects against forgery vs. accidental collision:**
  - *Forgery:* Prevented by directional ChaCha20Poly1305 AEAD (`seal`/`open`), per-peer `tx_tag`/`rx_tag`, and Ed25519 + SHA-256 verification of the assembled segment.
  - *Accidental cross-session collision (reconnect / rapid session restart on same peer pair):* A `1/65,536` collision could accept stale-session bytes into segment assembly, causing transient assembly corruption and a wasted segment until rejected by SHA-256.
  - *Relays:* For `RelayForward`, the helper does not parse the inner packet; the final receiver checks `sid_tag` on its own session state.
- **Safer replacement:** Use **`sid_tag: u32` (4 B)** (`1 / 4.29e9` random collision probability, still authenticated by AEAD + final SHA-256/Ed25519) OR keep full 16 B `session_id` (which leaves only `data_len` removable = `-2 B`).

### B. Epoch Truncation (`u32 → u16`) — **Retain `u32`**
- `StreamHostController` increments `epoch` as `u32` (`session.epoch.wrapping_add(1).max(1)` at `stream_host.rs:6673`, `8455`).
- `StreamSegmentHeader.epoch` is `u32` (`p2p_stream.rs:455`).
- Although `ViewerSessionMeta.epoch` is `u16` (`stream_viewer.rs`), truncating the **wire** field to `u16` introduces an unnecessary mismatch with `StreamSegmentHeader` and `StreamHostController` to save only `2 B`.
- **Recommendation:** Retain **`epoch: u32` (4 B)** on the wire.

### C. `data_len` Removal — **SAFE & Unambiguous**
- `StreamPacket::decode()` (`p2p_stream.rs:1341–1734`) operates strictly on AEAD-authenticated plaintext returned by `open()`.
- `decode()` rejects trailing bytes at `L1730` (`if !buf.is_empty() { return Err("trailing bytes in stream packet"); }`).
- For a compact block packet, consuming the fixed-size header and taking the remaining slice `data = buf.to_vec()` with strict bounds `1 <= data.len() <= STREAM_BLOCK_PAYLOAD_BYTES` (and for `RelayForward`, bounded by `plen`) is completely unambiguous — no truncated, oversized, or trailing-byte layout can be accepted.

### D. Negotiation & Fallback Rules
- Must add `CAP_VIEWER_COMPACT_BLOCK = 1 << 2` in `PEER_CAPS_VERSION_V1` and use a **new opcode** (`PKT_BLOCK_COMPACT = 0x17`). Never alter `PKT_BLOCK = 0x03`.
- Capability must be checked per **final destination peer** (for `RelayForward`, the resolved `target_slot`, never just the helper).
- Unknown, stale (`> 8,000ms`), missing, or legacy peers must always receive `PKT_BLOCK (0x03)`.
- On capability withdrawal or reconnect, the receiver remains able to decode **both** `0x03` and `0x17` so mixed transitions never misparse.

---

## 3. Recalculated Savings: Option A (`13 B`) vs. Safer Option A-Prime (`17 B`)

Safer **Option A-Prime (`PKT_BLOCK_COMPACT = 0x17`, `17 B` header):**
`opcode: u8 (1)` + `sid_tag: u32 (4)` + `epoch: u32 (4)` + `seg_idx: u32 (4)` + `block_idx: u16 (2)` + `total_blocks: u16 (2)` *(no `data_len`)*.

| Metric (Full `1,100 B` Payload) | Current (`0x03`, `31 B`) | Option A (`13 B`, rejected) | Option A-Prime (`17 B`, safer) |
| --- | ---: | ---: | ---: |
| Plaintext header | `31 B` | `13 B` (`-18 B`) | **`17 B` (`-14 B`, `-45.2%`)** |
| Encrypted UDP payload | `1,159 B` | `1,141 B` (`-1.55%`) | **`1,145 B` (`-14 B`, `-1.21%`)** |
| L3 IPv4 datagram (`+28 B`) | `1,187 B` | `1,169 B` (`-1.52%`) | **`1,173 B` (`-14 B`, `-1.18%`)** |
| L3 IPv6 datagram (`+48 B`) | `1,207 B` | `1,189 B` (`-1.49%`) | **`1,193 B` (`-14 B`, `-1.16%`)** |
| Savings @ **26 pkt/s** (`~250 kbps`) | — | `3.7 kbps` | **`2.9 kbps` (`0.36 KB/s`)** |
| Savings @ **74 pkt/s** (`~700 kbps`) | — | `10.7 kbps` | **`8.3 kbps` (`1.04 KB/s`)** |
| Savings @ **100 pkt/s** (`~950 kbps`) | — | `14.4 kbps` | **`11.2 kbps` (`1.40 KB/s`)** |
| Savings @ **250 pkt/s** (`~2.37 Mbps`) | — | `36.0 kbps` | **`28.0 kbps` (`3.50 KB/s`)** |
| Savings @ **500 pkt/s** (`~4.75 Mbps`) | — | `72.0 kbps` | **`56.0 kbps` (`7.00 KB/s`)** |

---

## 4. Verdict, Unresolved Assumptions, & Recommendation

- **Option A (`13 B`, `sid_tag: u16`, `epoch: u16`):** **`NO-GO`** (unnecessary `1/65,536` session-tag collision surface and `u32 → u16` wire epoch truncation for only `4 B`).
- **Safer Option A-Prime (`17 B`, `sid_tag: u32`, `epoch: u32`, no `data_len`):** **`CONDITIONAL GO` (Low Priority)**.
  - Protocol-safe, zero wire-epoch mismatch, clean `data_len` removal, brings IPv6 `RelayForward` from `1,212 B` → `1,198 B` (under `1,200 B`).
  - **Honest tradeoff:** Only **`1.18%` IPv4 reduction (`2.9–8.3 kbps` on weak links)** — recommend deferring O11 until higher-impact optimizations are completed.

**Unresolved assumptions (must be closed before any implementation):**
1. Exact `sid_tag: u32` derivation (e.g., first 4 bytes of `session_id` vs. folded hash) and unit test confirming mismatch rejection.
2. Live confirmation that no deployed path assumes `pkt[0] == PKT_BLOCK` without checking `PKT_BLOCK_COMPACT`.
3. Confirmation of whether `ViewerSessionMeta.epoch: u16` should stay `u16` or widen to `u32` separately (do not conflate with O11).

---

## 5. Constraints Confirmation
- Strict read-only review: zero source, test, protocol, or existing report modifications.
- Only this new report was created.
- No staging, commits, push, deploy, release, reset, clean, stash, checkout, or discard performed.
- All dirty/untracked files preserved untouched; AV1 remains opt-in and dormant.
