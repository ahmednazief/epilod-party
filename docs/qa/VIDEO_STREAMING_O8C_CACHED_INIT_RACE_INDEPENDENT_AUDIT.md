# O8-C `cached_init` Epoch-Aware Fix — Independent Read-Only Audit

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `c668639ca7c6346099b8e704d04ceae8ae9d1247`
**Mode:** **STRICT READ-ONLY** (no source, test, protocol, config, or existing report edits)
**Verdict:** **`PASS WITH LIMITATIONS`** *(no P0/P1 defects; every `Init` and `cached_init` path verified protected; minor P2/P3 observations documented below)*

---

## 1. Exact Diff & Git State Verification

- **Branch:** `ai-bridge/setup`
- **HEAD:** `c668639ca7c6346099b8e704d04ceae8ae9d1247` (`perf(stream): checkpoint accepted streaming optimizations`)
- **Staged:** `0` | **Unstaged:** `37` | **Untracked:** `71`
- **Target file diff:** `src-tauri/src/stream_host.rs` — `1 file changed, 144 insertions(+), 29 deletions(-)`
- **Whitespace check:** `git -c core.whitespace=cr-at-eol diff --check -- src-tauri/src/stream_host.rs` → **`RC=0`**

---

## 2. Independent Checklist Verification (Questions 1–10)

| # | Check | Result | Evidence (`src-tauri/src/stream_host.rs`) |
| --- | --- | --- | --- |
| 1 | Can a delayed old `Init` event overwrite a newer `cached_init`? | **No** | Rejected at `HostP2pEvent::Init` entry (`!is_cached_init_fresh(epoch, latest_ep)`) and re-checked immediately before `cached_init = Some(...)` |
| 2 | Can stale `cached_init` be advertised when chunks are rejected? | **No** | All 6 `cached_init` sites gate on `is_cached_init_fresh(init_ep, active_epoch.load(Ordering::Acquire))` before emitting any `InitChunk`; `SwarmAdvert` carries no init bytes/codec tag |
| 3 | Can `init_sent_to` / `relay_init_sent_to` be marked for an unsent/partial init? | **No** | `let mut completed = true;` flipped to `false; break;` on mid-loop epoch change; `.insert(...)` runs only `if completed` |
| 4 | Can a fresh check become stale between chunk iterations across `.await`? | **Mitigated** | Re-checked immediately before every single `InitChunk` `.await` (only the irreducible nanosecond gap between `Acquire` load and kernel `sendto` remains) |
| 5 | Can a peer receive mixed chunks from different init epochs? | **No** | Same `init_bytes` / `sig` are bound per loop; mid-loop abort stops immediately; viewer's `InitAssembler` validates `sig` + `total_len` + `total_chunks` |
| 6 | Can multiple peers observe inconsistent init state? | **No** | `HostP2pEvent::Init` checks freshness before each peer and before each chunk; peers skipped during transition receive the new epoch init once it arrives |
| 7 | Can a normal H.264/HEVC epoch transition be incorrectly rejected? | **No** | `epoch` is copied verbatim from `spawn_epoch_locked`'s authoritative `epoch as u32` matching `active_epoch` |
| 8 | Does session reset prevent old-session init leaking into a new session? | **Yes** | `stop_locked` / new session resets `active_epoch`, and `HostP2pEvent::Init` clears `peer_caps`/`last_use_swarm`/`init_sent_to`/`relay_init_sent_to` on `session_id` change |
| 9 | Are existing integrity/hash/Ed25519 signature semantics preserved? | **Yes** | Tuple extended cleanly from `(sid, bytes, sig)` to `(sid, epoch, bytes, sig)`; `sign_init_segment` unchanged |
| 10 | Are all 6 `cached_init` sites protected (incl. relay & healthy-mesh)? | **Yes** | All 6 verified in live diff: direct feed (`L3353`), healthy-mesh swarm feed (`L3820`), periodic tick direct (`L4395`), periodic tick relay (`L4494`), `SwarmAdvert !HAS_INIT` (`L5779`+), `SwarmStatus` missing init (`L5950`+) |

---

## 3. Defects & Limitations (P0–P3)

- **P0 / P1:** **None.**
- **P2 (Minor, non-blocking):**
  - If `active_epoch` advances *between* chunk `0` and chunk `1` of an in-progress `InitChunk` loop, chunk `0` is already on the wire while chunk `1` is suppressed. The incomplete fragment cannot be assembled as valid `init.mp4` and is discarded when the new epoch's `InitChunk`s arrive (zero corrupt init accepted).
- **P3 (Minor / pre-existing):**
  1. Periodic tick direct (`L4395`) and relay (`L4494`) sites do not also check `sid == current_sid` (pre-existing; safe because `cached_init` is only written for active `current_sid`).
  2. `o8c_cached_init_epoch_freshness_prevents_stale_av1_leak` tests the pure helper `is_cached_init_fresh` directly rather than injecting a delayed `HostP2pEvent::Init` through the P2P task channel; live transition behavior is covered by `o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back`.

---

## 4. Constraints Confirmation
- Strict read-only audit: zero source, test, protocol, config, or existing report edits.
- Only this new audit report was created.
- No staging, commits, push, deploy, release, reset, clean, stash, or discard performed.
- All unrelated dirty and untracked files preserved untouched.
