# Epilod Party — PR1 Final Baseline Audit (STRICT READ-ONLY)

## Verdict: **PR1 CONFIRMED PASS (`21/21`) — READY FOR PR2** (after committing/isolating PR1 cleanly)

---

## 1. Git State & Exact Modified Files

- **Branch:** `ai-bridge/setup`
- **HEAD:** `7d07054 chore(release): v0.6.4`
- **Recent history:**
  - `7d07054 chore(release): v0.6.4`
  - `3fadb0e fix: presence ghost-socket reaping, ongoing weekly shows, frosted glass popups, and poll/friends UI`
  - `1880614 chore(release): v0.6.3`
  - `933e7ac fix: never leak Windows user profile or personal folder names into room lobby title and backdrop`
  - `ab5f17f chore(release): v0.6.2`
- **Commit state:** **All PR1 changes remain uncommitted** in the working tree (zero commits, pushes, stashes, or resets performed).

### PR1-Modified Rust Files (5 files, verified SHA-256)

| File | Diff Stat vs HEAD | SHA-256 Prefix (16 hex) |
|---|---|---|
| `crates/epilod-core/src/p2p_stream.rs` | `+1563 / -113` | `6D87E436DF68DE4A` |
| `src-tauri/src/p2p.rs` | `206` lines | `6DA46A95A3BE8111` |
| `src-tauri/src/stream_host.rs` | `826` lines | `4DF6D8D14B376BFA` |
| `src-tauri/src/stream_viewer.rs` | `996` lines | `BA5C99A097BE0403` |
| `src-tauri/src/stream_e2e.rs` | `33` lines | `BE580A25A41EF6F6` |

### Pre-Existing Unrelated Dirty Files (9 frontend files, preserved untouched)
- `src/components/VideoGlassBackdrop.tsx` (`13`), `src/components/WatchRoom.tsx` (`2`), `src/components/ui/DirectMessagePeekToast.tsx` (`8`), `src/components/ui/GlassHoverTip.tsx` (`8`), `src/components/ui/NotificationStrip.tsx` (`8`), `src/components/ui/PartyInviteToast.tsx` (`8`), `src/components/ui/StagePresencePopups.tsx` (`11`), `src/components/ui/StreamRequestToast.tsx` (`9`), `src/styles/globals.css` (`483`).

### Untracked Documentation
- 20 QA/research reports under `docs/qa/` (all PR1 forensic, readiness, remediation, and verification reports).

---

## 2. Independent Implementation Review

| Component | File | Verified Behavior |
|---|---|---|
| **`BlockNackTracker`** | `src-tauri/src/stream_viewer.rs` | Bounded at `MAX_BLOCK_NACK_TRACKER_ENTRIES = 2_048`, keyed by `(epoch, seg_idx, block_idx)`. Keeps baseline `nack_interval_ms = 320 / 180 ms` for `NeverRequested` blocks, suppresses `RequestPending` siblings, retries only individually timed-out `RetryEligible` blocks (`per_block_retry_ms = 240 ms`), prunes on `mark_recovered`, `clear_segment`, and `clear_below_epoch`. Zero wire changes. |
| **Dual-Tier `380 kbps` threshold** | `src-tauri/src/stream_host.rs:99-125` | Scales `slow_thresh_kbps` to `380.0` when `current_target_kbps >= 600` (keeping `320.0` below `600k`). Clean `70 kbps` separation below `has_fast >= 450.0` and `80 kbps` hysteresis (`380 → 460 kbps`). Data Saver, congested-host, and single-viewer guards intact. |
| **`compute_abr_handoff_seg`** | `src-tauri/src/stream_host.rs` | Pure helper called identically by both `pre_handoff` and `handoff_seg` inside `adapt_bitrate_in_place_with_actor`. On first downgrade (`last_abr_handoff_seg == 0 && is_downgrade`) with `unsent_next == 2`, replaces unsent `seg=2` immediately instead of bumping to `3`; preserves `+1` cushion everywhere else and guarantees strict monotonicity on repeated ABR transitions. |
| **Low-rate LEDBAT backoff** | `crates/epilod-core/src/p2p_stream.rs` | Gentle decrease (`0.90` loss / `0.92` delay) at `<= 300 kbps` only; high-rate `0.80` / `0.85` unchanged; zero extra wire bytes. |
| **Unit & Integration Tests** | `epilod-core`, `stream_viewer`, `stream_host`, `p2p` | Verified green: `epilod-core 313/313` (+ `epilod_voice_lab 1/1`), `stream_viewer 10/10`, `stream_host 38/38`, `p2p 83/83` (`2 ignored`). |

---

## 3. Acceptance Log Verification (`scratch/handoff_fix_e2e_run_{1,2,3}.log`)

All three logs were independently read in full:

| Check | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| Suite size | `running 7 tests` (`329 filtered out`) | `running 7 tests` (`329 filtered out`) | `running 7 tests` (`329 filtered out`) |
| Result line | `ok. 7 passed; 0 failed; 0 ignored` | `ok. 7 passed; 0 failed; 0 ignored` | `ok. 7 passed; 0 failed; 0 ignored` |
| Duration | `124.80s` | `131.34s` | `155.71s` |
| Exit status | `0` (verified in batch summary) | `0` (verified in batch summary) | `0` (verified in batch summary) |
| Forensics env vars unset? | **Yes** (0 `[ABR-H]`/`[250K-*]` lines) | **Yes** (0 `[ABR-H]`/`[250K-*]` lines) | **Yes** (0 `[ABR-H]`/`[250K-*]` lines) |
| Dual-Tier `handoff_seg` / `seg=2` | `handoff_seg=2`, `189,169 B`, **`0 ms`** | `handoff_seg=1`, `187,533 B`, **`0 ms`** | `handoff_seg=2`, `192,352 B`, **`0 ms`** |
| `dual_tier_active` / `VB segs` | `true` / `5` | `true` / `4` | `true` / `4` |
| `quarter_mbps_250k` | **`0 ms`**, `segs=8` | **`0 ms`**, `segs=7` | **`0 ms`**, `segs=7` |
| `egyptian_adsl` | **`0 ms`**, `segs=8` | **`152 ms`**, `segs=8` | **`0 ms`**, `segs=6` |
| `mixed_speed` | **`0 ms`**, `VB segs=3` | **`0 ms`**, `VB segs=3` | **`579 ms`**, `VB segs=3` |

---

## 4. Baseline Risks Classification

| Risk | Observed Evidence | Classification |
|---|---|---|
| **`mixed_speed` `579 ms` vs `600 ms` limit (Run 3)** | `handoff_fix_e2e_run_3.log` lines 57–77: `buf_2500=14,069 ms`, `VA seg=0=13,881 ms`, `Dual-Tier Simulcast started` logged 4 times during startup oscillation before `ABR` settled (`750k → 280k → 180k → 80k`). | **Follow-up investigation** (passed 3/3, but narrow `21 ms` margin and 4× Dual-Tier restart logs warrant hysteresis check in future work). |
| **Egyptian ADSL recovery latency** | `0 ms, 152 ms, 0 ms` (limit `250 ms`). Occasional multi-packet Gilbert-Elliott burst drops can still induce `150–200 ms` recovery spikes. | **Accepted limitation** (healthy margin, `BlockNackTracker` active, zero wire overhead). |
| **`380 kbps` Dual-Tier threshold** | Uses LEDBAT's `peer_rate_kbps` (not EWMA), guarded by `buffered_ahead_ms < 4_500 \|\| buffering`, `70 kbps` gap below `has_fast >= 450 kbps`, and `80 kbps` exit hysteresis (`380 → 460 kbps`). | **Accepted limitation** (verified safe; `dual_tier_active=true` 3/3). |
| **ABR handoff cursor assumption** | `compute_abr_handoff_seg` relies on `next_send_seg_atomic` being strictly monotonic `MAX` of `peer_next_seg` + `relay_next_seg`. Only replaces `seg=2` on first downgrade (`last_abr_handoff_seg == 0 && is_downgrade`). | **Accepted limitation** (invariant enforced by `sync_next_send_seg_atomic!`, unit-tested). |
| **CGNAT `AudioOnlyRequest` relay limitation** | Pre-existing documented limitation: `AudioOnlyRequest` lacks a complete relayed path when symmetric CGNAT prevents direct Host-to-Viewer reachability. | **Follow-up investigation** (known limitation; explicitly out of PR1 scope, not a PR1 regression). |

---

## 5. Confirmed PR1 Status

- **PR1 Status: CONFIRMED PASS (`21/21`).**
- Evidence is complete, consistent, unfiltered, and independently verified against both source code and raw acceptance logs. No reruns were required.

---

## 6. Readiness for PR2

- **Ready to begin PR2** from the technical baseline once the user explicitly chooses to commit or snapshot the 5 PR1 Rust files (while keeping the 9 unrelated dirty `src/` frontend files separate).
- **Recommended pre-PR2 hygiene (user action, not performed here):** Commit the 5 PR1 Rust files independently so PR2 diffs remain cleanly isolated from PR1.

*No source files, tests, configs, frontend files, Workers, dependencies, or git history were modified.*
