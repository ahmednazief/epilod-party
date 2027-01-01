# O8-C Production-Path Regression Test — Independent Read-Only Audit

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `32f9132d279d21a495a00ab28da909e97b94e928`
**Mode:** **STRICT READ-ONLY** (no source, test, protocol, config, or existing report edits)
**Verdict:** **`PASS WITH LIMITATIONS`** *(no P0/P1/P2 defects; genuine extraction of `apply_host_init_event_state` with zero behavior change; minor P3 notes on test-only `get_fresh_cached_init`)*

---

## 1. Exact Git State

- **Branch:** `ai-bridge/setup`
- **HEAD:** `32f9132d279d21a495a00ab28da909e97b94e928` (`fix(stream): reject stale cached init across epochs`)
- **Staged:** `0` | **Unstaged:** `37` | **Untracked:** `73`
- **Target diff:** `src-tauri/src/stream_host.rs` — `160 insertions(+), 9 deletions(-)`, `diff --check RC=0`.

---

## 2. Independent Verification of Audit Objectives

| # | Objective | Result | Evidence |
| --- | --- | --- | --- |
| 1–3 | `apply_host_init_event_state` genuinely extracted & zero behavior change? | **Yes** | Called directly inside the production `HostP2pEvent::Init` arm; exact same guard (`!is_cached_init_fresh`), `peer_caps.clear()`/`last_use_swarm = None` on `sid` change, `current_sid` update, and `init_sent_to`/`relay_init_sent_to` clear |
| 4 | Does `get_fresh_cached_init` match production send paths? | **Yes (with P3 note)** | Exact match for the 4 `sid == current_sid && is_cached_init_fresh` sites; slightly stricter than the 2 periodic-tick sites (which omit `sid == current_sid`); **not** called in production yet |
| 5 | Does the test exercise the original bug ordering? | **Yes** | Deterministic A–F sequence: epoch-1 AV1 init stored → `active_epoch` bumped to `2` → stale `cached_init` rejected → delayed epoch-1 `Init` rejected without mutating state → epoch-2 HEVC `Init` accepted, sent sets cleared, fresh bytes served |
| 6–7 | Session reset, `peer_caps` preservation, sent-tracking resets, stale immutability? | **Yes** | Asserts `init_sent_to.contains("bob")`, `relay_init_sent_to.contains(&2)`, `peer_caps.supports_av1`, and `cached_init.1 == 1` unchanged after stale event; asserts `sid_a → sid_b` clears `peer_caps` and `last_use_swarm` |
| 8 | Multi-epoch & session boundaries? | **Yes** | Covers `1 → 2 → 3` (H.264) rejecting stale `1` and `2`, plus `sid_a → sid_b` |
| 9 | Unexercised production branches? | **Documented** | Async `spawn_host_p2p_pump` `tokio::select!` task receive & per-chunk `.await` abort loop (covered live by `o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back`) |

---

## 3. Defects / Notes (P0–P3)

- **P0 / P1 / P2:** **None.**
- **P3 (Minor, non-blocking):**
  1. `get_fresh_cached_init` is currently exercised only by the unit test (not wired into the 6 production sites), producing one `dead_code` warning during non-test `cargo check`.
  2. Minor `unused_assignments` warning on initial `let mut cached_init = None;` in `o8c_delayed_init_event_and_epoch_transitions_production_path`.

---

## 4. Constraints Confirmation
- Strict read-only audit: zero source, test, protocol, config, or existing report edits.
- Only this new audit report was created.
- No staging, commits, push, deploy, release, reset, clean, stash, or discard performed.
- All unrelated dirty and untracked files preserved untouched.
