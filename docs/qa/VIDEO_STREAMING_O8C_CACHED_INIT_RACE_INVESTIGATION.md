# O8-C `charlie_av1_init_chunks=1` Race Investigation

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `c668639ca7c6346099b8e704d04ceae8ae9d1247`
**Mode:** **STRICT READ-ONLY** (no production code or test modifications)
**Verdict:** **`CONFIRMED PRODUCTION BUG`**

---

## 1. Executive Answers to All Required Questions

| Question | Answer |
| --- | --- |
| **Can an incompatible peer receive AV1 init data after downgrade?** | **Yes.** A real race window exists between `self.is_av1_active.store(false, Ordering::Release)` (`L8497`) and `HostP2pEvent::Init` overwriting `cached_init` (`L5111`). |
| **Can it receive AV1 media after fallback begins?** | No evidence of AV1 `Block` or `SegmentMeta` leakage (`charlie_ep1_metas=0`, `charlie_ep1_blocks=0`). Only stale `cached_init` (`InitChunk`) leaked. |
| **Is `charlie_av1_init_chunks=1` a real production violation?** | **Yes** — proven by the smoking-gun counter pair: passing runs had `charlie_av1_init_chunks=0, charlie_new_ep_inits=4`, while the failing run had `charlie_av1_init_chunks=1, charlie_new_ep_inits=5` (both chunks of the 2-chunk, `1,263 B` stale epoch-1 AV1 `cached_init`: chunk 0 contained `av01`/`av1C`, chunk 1 did not and was miscounted under `charlie_new_ep_inits` because `is_av1_active` was already `false`!). |
| **Exact event ordering explaining the observation?** | See Section 2 below (`T1 → T5`). |
| **Smallest safe fix?** | See Section 4 below (tag `cached_init` with `epoch` or `is_av1` and refuse to send stale `cached_init` when `init_epoch < active_epoch.load(Ordering::Acquire)`). |

---

## 2. Exact Event Ordering (`src-tauri/src/stream_host.rs`)

1. **`T1` (Active AV1 epoch 1):**
   - `is_av1_active == true`
   - `cached_init == Some((sid, AV1_INIT_1263B, sig))` (`2` chunks; chunk `0` holds `av01` + `av1C`; chunk `1` does not)
   - `init_sent_to == {"bob"}` (`"charlie"` is not present)
2. **`T2` (Non-AV1 `"charlie"` joins):**
   - P2P task detects missing `CAP_VIEWER_AV1`, queues `HostControlReq::FallbackEncoderToHevc`, and suppresses all AV1 sends to `"charlie"` while `is_av1_active == true`.
3. **`T3` (`watch_task` runs `fallback_av1_to_hevc`, `L8453–8498`):**
   - `L8488`: `self.seek_internal(resume_secs, viewer).await` spawns the epoch-2 HEVC FFmpeg process, increments `active_epoch` to `2`, and returns `Ok((2, aligned_secs))` **without waiting** for epoch-2 `HostP2pEvent::Init` to be processed on `evt_rx` (still pending in FFmpeg / `evt_rx`).
   - `L8497`: `self.is_av1_active.store(false, Ordering::Release);`
   - **Window opened:** `is_av1_active` is now **`false`**, `active_epoch` is **`2`**, **but `cached_init` inside the P2P task still holds the epoch-1 AV1 `init.mp4`!**
4. **`T4` (P2P task wakes before epoch-2 `HostP2pEvent::Init` arrives):**
   - On periodic tick (`L4355–4377`) — or on inbound `SwarmAdvert(!HAS_INIT)` (`L5779`) or `SwarmStatus` (`L5950`) — `is_peer_av1_blocked(is_av1_active.load(Acquire), "charlie", ...)` returns **`false`**.
   - `!init_sent_to.contains("charlie")` is **`true`**.
   - Host sends **both chunks** of the stale epoch-1 AV1 `cached_init` to `"charlie"`:
     - Chunk `0` (`av01`/`av1C`) → counted as `charlie_av1_init_chunks = 1`.
     - Chunk `1` (no `av01`/`av1C`, `is_av1_active == false`) → counted as `+1` in `charlie_new_ep_inits` (`4 + 1 = 5`).
5. **`T5` (Epoch-2 HEVC `HostP2pEvent::Init` arrives at `L5075–5111`):**
   - Overwrites `cached_init` with the real epoch-2 HEVC `init.mp4` (`1,336 B`), clears `init_sent_to`, and sends the real HEVC `InitChunk`s to `"charlie"`.

---

## 3. All `cached_init` Send Sites Affected

All in `src-tauri/src/stream_host.rs`:
- `L3347` (`feed_peer_if_idle!`)
- `L3801` (healthy-mesh swarm feed)
- `L4363` (periodic tick direct)
- `L4450` (periodic tick relay)
- `L5779` (inbound `SwarmAdvert` `!HAS_INIT`)
- `L5950` (inbound `SwarmStatus` missing init)
- Written only at `L5111` (`HostP2pEvent::Init`).

*(Also note: `HostP2pEvent::Init` (`L5075–5111`) does not carry an `epoch: u32` field today.)*

---

## 4. Proposed Smallest Safe Fix Scope (NOT Yet Implemented)

1. Add `epoch: u32` to `HostP2pEvent::Init` (populated from `epoch as u32` at the single `HostP2pEvent::Init` emitter).
2. Store `cached_init: Option<([u8; 16], u32, Vec<u8>, [u8; 64])>` (adding `init_epoch`).
3. Add a tiny pure helper:
   ```rust
   #[inline]
   pub(crate) fn is_cached_init_fresh(init_epoch: u32, latest_epoch: u32) -> bool {
       init_epoch >= latest_epoch
   }
   ```
4. At all 6 `cached_init` read sites (`L3347`, `L3801`, `L4363`, `L4450`, `L5779`, `L5950`), skip sending if `!is_cached_init_fresh(init_epoch, active_epoch.load(Ordering::Acquire))`.
5. **Why this beats an async `InvalidateInitCache` event:** Zero channel-ordering race with `watch_task` — the instant `seek_internal` bumps `active_epoch` from `1 → 2`, `active_epoch.load(Acquire)` is `2 > init_epoch (1)`, so stale epoch-1 `cached_init` can **never** be sent on **any** path, for **any** codec transition (not just AV1 → HEVC).
6. **Deterministic regression test (no sleeps):**
   - Pure unit test for `is_cached_init_fresh(1, 2) == false`, `is_cached_init_fresh(2, 2) == true`, `is_cached_init_fresh(3, 2) == true`.
   - Also optionally test the real `fallback_av1_to_hevc` ordering under `o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back` (verify `charlie_av1_init_chunks == 0` AND `charlie_new_ep_inits == 4` without stale chunk 1).

---

## 5. Constraints Confirmation
- Strict read-only investigation: zero production code or test modifications.
- Only this new investigation report was created.
- No staging, commits, push, deploy, release, reset, clean, checkout, or stash performed.
- All unrelated dirty and untracked files preserved untouched.
- Stopped before implementing the fix as instructed.
