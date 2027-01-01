# O11 Phase 1: Compact Block Header — Investigation & Measurement Audit

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Mode:** **STRICT READ-ONLY** (investigation and measurement only; no source, test, or protocol edits)
**Verdict:** **`CONDITIONAL GO`** *(safe and straightforward, but modest **`1.52%`** IPv4 bandwidth savings — lower priority than codec/ABR/FEC optimizations)*

---

## 1. Current `PKT_BLOCK` (`0x03`) Exact Wire Layout

Derived directly from `crates/epilod-core/src/p2p_stream.rs` (`L13–68`, `L170–189`, `L974–996`, `L1397–1419`):

| Layer / Field | Type / Constant | Bytes | Essential? / Notes |
| --- | --- | ---: | --- |
| IPv4 + UDP header | `STREAM_IPV4_UDP_OVERHEAD_BYTES` | **28** *(IPv6: 48)* | Fixed OS/network overhead |
| Stream demux tag | `STREAM_TAG_BYTES` (`0x80..=0xBF`) | **4** | Essential (disjoint from STUN `0x00..=0x3F` & TURN `0x40..=0x7F`) |
| AEAD nonce / seq | `STREAM_SEQ_BYTES` (`u64`) | **8** | Essential (ChaCha20Poly1305 nonce + 1024-pkt replay window) |
| Packet opcode | `PKT_BLOCK = 0x03` (`u8`) | **1** | Essential |
| `session_id` | `[u8; 16]` | **16** | **Redundant inside an active authenticated peer stream** (can shrink to a `2 B` tag `sid_tag` to reject accidental stale-session packets) |
| `epoch` | `u32` | **4** | **Partially redundant** (`ViewerSessionMeta.epoch` is already `u16`, covering 65,535 epochs → `2 B` suffices) |
| `seg_idx` | `u32` | **4** | Keep `4 B` to eliminate wrap risk on long live/VOD streams |
| `block_idx` | `u16` | **2** | Essential (up to 4 MiB max segment = ~3,813 blocks) |
| `total_blocks` | `u16` | **2** | Essential for out-of-order block-before-`SegmentMeta` arrival |
| `data_len` | `u16` | **2** | **Completely redundant** (AEAD already authenticates exact `buf.len()`; `RelayForward` carries `plen: u16`) |
| Video payload | `STREAM_BLOCK_PAYLOAD_BYTES` max | **1,100** | Payload |
| AEAD Poly1305 tag | `STREAM_AEAD_TAG_BYTES` | **16** | Essential for integrity & authenticity |

- **Current plaintext header (`STREAM_PKT_BLOCK_HEADER_BYTES`):** **`31 B`** (`1 + 16 + 4 + 4 + 2 + 2 + 2`)
- **Current encrypted UDP payload (full `1,100 B` block):** `4 + 8 + 31 + 1,100 + 16 =` **`1,159 B`**
- **Current L3 datagram (IPv4):** **`1,187 B`** *(IPv6: **`1,207 B`**)*
- **With `RelayForward` (`+5 B` header):** **`1,192 B`** IPv4 / **`1,212 B`** IPv6 *(slightly over `1,200 B` conservative path MTU, safely under `1,280 B` IPv6 min MTU)*

---

## 2. Field-by-Field Savings & Representative Rates

### Candidate Formats
- **Option A (Recommended — `PKT_BLOCK_COMPACT = 0x17`, `13 B` header):**
  `opcode: u8 (1)` + `sid_tag: u16 (2)` + `epoch: u16 (2)` + `seg_idx: u32 (4)` + `block_idx: u16 (2)` + `total_blocks: u16 (2)` *(no `data_len`, derived from `buf.len()`)*.
  - Preserves out-of-order block-before-`SegmentMeta` reassembly.
  - Preserves stale-session rejection via 16-bit `sid_tag` (first 2 bytes of `session_id` or folded XOR tag) inside an already AEAD-authenticated peer channel.
- **Option B (Aggressive — `9 B` header):**
  `opcode: u8 (1)` + `epoch: u16 (2)` + `seg_idx: u32 (4)` + `block_idx: u16 (2)`.
  - Drops `sid_tag` and `total_blocks`; requires `SegmentMeta` before accepting any block (adds stall/drop risk under UDP reordering).

| Metric (Full `1,100 B` Payload) | Current (`0x03`) | Option A (`13 B`) | Option B (`9 B`) |
| --- | ---: | ---: | ---: |
| Plaintext header bytes | `31 B` | **`13 B`** (`-18 B`, **`-58.1%`**) | **`9 B`** (`-22 B`, **`-71.0%`**) |
| Encrypted UDP payload | `1,159 B` | `1,141 B` (`-18 B`, `-1.55%`) | `1,137 B` (`-22 B`, `-1.90%`) |
| Total L3 IPv4 datagram (`+28 B`) | `1,187 B` | `1,169 B` (`-18 B`, **`-1.52%`**) | `1,165 B` (`-22 B`, **`-1.85%`**) |
| Total L3 IPv6 datagram (`+48 B`) | `1,207 B` | `1,189 B` (`-18 B`, **`-1.49%`**) | `1,185 B` (`-22 B`, **`-1.82%`**) |
| Savings @ **26 pkt/s** (`~250 kbps` weak UL) | — | `0.47 KB/s` (**`3.7 kbps`**) | `0.57 KB/s` (**`4.6 kbps`**) |
| Savings @ **74 pkt/s** (`~700 kbps` ADSL UL) | — | `1.33 KB/s` (**`10.7 kbps`**) | `1.63 KB/s` (**`13.0 kbps`**) |
| Savings @ **100 pkt/s** (`~950 kbps`) | — | `1.80 KB/s` (**`14.4 kbps`**) | `2.20 KB/s` (**`17.6 kbps`**) |
| Savings @ **250 pkt/s** (`~2.37 Mbps`) | — | `4.50 KB/s` (**`36.0 kbps`**) | `5.50 KB/s` (**`44.0 kbps`**) |
| Savings @ **500 pkt/s** (`~4.75 Mbps`) | — | `9.00 KB/s` (**`72.0 kbps`**) | `11.00 KB/s` (**`88.0 kbps`**) |

*(Same analysis applies identically to `PKT_AUDIO_BLOCK = 0x11` which shares `STREAM_PKT_BLOCK_HEADER_BYTES = 31 B`, and analogously to `PKT_FEC_BLOCK = 0x12` at `35 B`.)*

---

## 3. Compatibility, Security, FEC, & Relay Analysis

1. **Versioning & capability negotiation:**
   - Add `CAP_VIEWER_COMPACT_BLOCK: u32 = 1 << 2` in existing `PEER_CAPS_VERSION_V1` (no wire-protocol bump needed).
   - Introduce a new opcode `PKT_BLOCK_COMPACT = 0x17` (never repurpose `PKT_BLOCK = 0x03`).
   - Emit `PKT_BLOCK_COMPACT` **only** to peers holding fresh `CAP_VIEWER_COMPACT_BLOCK`; fall back seamlessly to `PKT_BLOCK (0x03)` for unknown, stale, or legacy peers.
2. **Security & replay protection:**
   - Unchanged. Directional ChaCha20Poly1305 AEAD, `STREAM_SEQ_BYTES = 8` nonce, `STREAM_REPLAY_WINDOW_PACKETS = 1024`, and Ed25519 `SegmentMeta` signatures remain completely intact.
   - `data_len` removal is safe because `decode()` operates exclusively on AEAD-authenticated plaintext bytes.
   - `sid_tag: u16` catches accidental cross-session packets; receiver still binds compact blocks strictly to `current_sid` (and rejects when `current_sid == [0u8; 16]`).
3. **Coexistence with O8-C, O16b, ABR, and FEC:**
   - Orthogonal to codec/encoder selection (HEVC/H.264/AV1 SmartRemux or Transcode).
   - **Relay forwarding:** `RelayForward` wraps the encoded inner packet verbatim (`plen: u16` <= `STREAM_BLOCK_PAYLOAD_BYTES + 128`). For `RelayForward`, Host must emit `PKT_BLOCK_COMPACT` **only** when the resolved `target_slot` advertises `CAP_VIEWER_COMPACT_BLOCK` (helper does not decode inner payload).
   - **Pacing / LEDBAT accounting:** Add `wire_bytes_block_compact(payload_len, ip_udp_overhead)` (`13 B` instead of `31 B`) so pacing matches exact wire bytes.
   - **Alignment / CPU:** All fields are integer byte slices with `to_be_bytes()` / `from_be_bytes()` — identical CPU profile (slightly cheaper: 18 fewer bytes copied/encrypted per packet).

---

## 4. Verdict & Minimal Implementation Plan

**Verdict: `CONDITIONAL GO`** (defer if higher-impact video/FEC work is prioritized).

- **Real gain:** `-18 B` per block (`-1.52%` total IPv4 datagram; `3.7–10.7 kbps` on weak uplinks, `36–72 kbps` on high-bitrate streams) plus cleaner MTU headroom on IPv6 + `RelayForward`.
- **Smallest safe plan (Option A only):**
  1. Add `CAP_VIEWER_COMPACT_BLOCK = 1 << 2`, `PKT_BLOCK_COMPACT = 0x17`, `STREAM_PKT_BLOCK_COMPACT_HEADER_BYTES = 13`, `wire_bytes_block_compact`, and `StreamPacket::BlockCompact` encode/decode in `crates/epilod-core/src/p2p_stream.rs` with strict bounds checks (`total_blocks > 0`, `block_idx < total_blocks`, `1 <= data.len() <= STREAM_BLOCK_PAYLOAD_BYTES`, `sid_tag` match).
  2. Advertise `CAP_VIEWER_COMPACT_BLOCK` from `current_viewer_cap_bits()` in `src-tauri/src/stream_viewer.rs` and decode `BlockCompact` into the exact same segment assembler path as `Block` (validating `sid_tag` against active `sid_bytes`).
  3. On Host (`src-tauri/src/stream_host.rs`), encode `BlockCompact` only when destination peer (or resolved relay `target_slot`) has fresh `CAP_VIEWER_COMPACT_BLOCK`; otherwise emit `PKT_BLOCK (0x03)`.
  4. Unit tests: round-trip, bounds rejection, `sid_tag` mismatch rejection, mixed old/new peer selection, and exact `wire_bytes_block_compact` byte equality.

---

## 5. Constraints Confirmation
- Strict read-only investigation: zero production source, test, or protocol edits.
- Only this new QA report was created.
- No staging, commits, push, deploy, release, reset, clean, stash, checkout, or discard performed.
- All dirty and untracked files preserved untouched; AV1 remains opt-in and dormant.
