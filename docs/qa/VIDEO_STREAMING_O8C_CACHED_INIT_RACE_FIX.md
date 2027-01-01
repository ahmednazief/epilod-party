# O8-C `cached_init` Epoch-Aware Fix Report

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `c668639ca7c6346099b8e704d04ceae8ae9d1247`
**Status:** **`PASS` — Race closed at every `Init` and `cached_init` send boundary** *(unstaged & uncommitted)*

---

## 1. Root Cause

During `fallback_av1_to_hevc` (`src-tauri/src/stream_host.rs:8453–8498`), `seek_internal` bumped `active_epoch` (`1 → 2`) and returned before epoch-2 `HostP2pEvent::Init` was processed by the P2P task, then immediately set `self.is_av1_active.store(false, Ordering::Release)`. While `cached_init` still held epoch-1 AV1 `init.mp4` (`1,263 B`, 2 chunks), any P2P wake before epoch-2 `Init` could send both stale AV1 chunks to an incompatible peer (`charlie_av1_init_chunks=1`, `charlie_new_ep_inits=5`).

---

## 2. Exact Implementation (`src-tauri/src/stream_host.rs`)

1. **Authoritative epoch on `HostP2pEvent::Init`:**
   - Added `epoch: u32` to `HostP2pEvent::Init { session_id, epoch, bytes }`.
   - Populated from authoritative `epoch as u32` at the single producer (`HostP2pEvent::Init` emitter).
2. **Pure freshness helper:**
   ```rust
   #[inline]
   pub(crate) fn is_cached_init_fresh(init_epoch: u32, latest_epoch: u32) -> bool {
       init_epoch >= latest_epoch
   }
   ```
3. **Epoch-tagged `cached_init`:**
   - Changed `cached_init: Option<([u8; 16], u32, Vec<u8>, [u8; 64])>`.
4. **Delayed stale `Init` rejection:**
   - `HostP2pEvent::Init` handler rejects `epoch < active_epoch.load(Ordering::Acquire)` immediately, re-checks before each peer and before each chunk `.await`, and only stores `cached_init` / marks `init_sent_to` when still fresh.
5. **All 6 `cached_init` read sites gated:**
   - Direct feed (`feed_peer_if_idle!`), healthy-mesh swarm feed, periodic tick direct, periodic tick relay, inbound `SwarmAdvert (!HAS_INIT)`, and inbound `SwarmStatus` missing init.
   - Each site checks `is_cached_init_fresh(init_ep, active_epoch.load(Ordering::Acquire))` **both** before entering the chunk loop **and** immediately before sending every `InitChunk`, and only inserts into `init_sent_to` / `relay_init_sent_to` if all chunks completed without `active_epoch` advancing.
6. **Added deterministic unit test `o8c_cached_init_epoch_freshness_prevents_stale_av1_leak`:**
   - Covers `1 < 2` (stale AV1 after fallback), `1 < 3` / `2 < 3` (delayed stale `Init`), `1 == 1` / `2 == 2` / `3 >= 2` (fresh/newer), and epoch `0` edge cases.

---

## 3. Synchronization Guarantee & Honest Limit

- **Eliminated:** The entire cross-task window between `seek_internal` advancing `active_epoch` (`1 → 2`), `is_av1_active` flipping to `false`, and epoch-2 `HostP2pEvent::Init` overwriting `cached_init` — with **zero** global lock held across `.await` and **zero** async invalidation channel ordering risk.
- **Theoretical residual limit (standard lock-free atomic check):** Without a kernel-level transaction across `active_epoch` and UDP `sendto`, a concurrent `seek_internal` advancing `active_epoch` in the nanoseconds *between* the final `active_epoch.load(Acquire)` and the `transport.send_packet().await` syscall cannot be prevented without holding a mutex across socket I/O (explicitly avoided). Every practical multi-millisecond stale-`cached_init` window is closed.

---

## 4. Verification Results

- `stream_host::tests` — **`RC=0`**, **61 passed; 0 failed** (includes new `o8c_cached_init_epoch_freshness_prevents_stale_av1_leak`)
- `o8c_phase1_` — **`RC=0`**, **8 passed; 0 failed** (`19.87s`):
  - `o8c_phase1_4_live_av1_smart_remux_media_seek_and_eof` — **ok** (`mp4a=true`, `audio_codec=Some("aac")`, `seek 3.0s → 5.980s`, `eof_seen=true`, `decode_errs=0`)
  - `o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back` — **ok** (`charlie_av1_init_chunks=0`, `charlie_av1_adverts=0`, `charlie_ep1_metas=0`, `charlie_ep1_blocks=0`, `charlie_new_ep_inits=4`, `charlie_new_ep_metas=3`, `INIT-AFTER: epoch=2 bytes=1336 av01=false av1C=false hevc=true h264=false`)
- `o16b` — **`RC=0`**, **5 passed; 0 failed** (`0.42s`; bundled probe `ok=true`, `419ms`)
- `cargo check -p epilod-core -p epilod-party --tests` — **`RC=0`** (4 pre-existing dead-code warnings only)
- `git -c core.whitespace=cr-at-eol diff --check -- src-tauri/src/stream_host.rs` — **`RC=0`**

---

## 5. Git & Safety State
- **Modified (unstaged):** `src-tauri/src/stream_host.rs` only.
- **Created (unstaged):** `docs/qa/VIDEO_STREAMING_O8C_CACHED_INIT_RACE_FIX.md`.
- No staging, commits, push, deploy, release, reset, clean, stash, or discard performed.
- All unrelated dirty and untracked files preserved untouched; AV1 remains opt-in and dormant by default.
