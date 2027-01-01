# O8-C Production-Path Regression Test for Stale `cached_init` Race

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `32f9132d279d21a495a00ab28da909e97b94e928`
**Status:** **`PASS`** *(unstaged & uncommitted)*

---

## 1. Extracted Shared Production Helper (`src-tauri/src/stream_host.rs`)

No duplicate test-only logic was created; the synchronous state-transition portion of `HostP2pEvent::Init` was extracted directly into a shared production helper:

1. **`apply_host_init_event_state(...) -> bool`:**
   - Called verbatim from the real `HostP2pEvent::Init` handler inside `spawn_host_p2p_pump`.
   - Rejects incoming init events when `!is_cached_init_fresh(incoming_epoch, latest_active_epoch)` — leaving `current_sid`, `peer_caps`, `last_use_swarm`, `init_sent_to`, and `relay_init_sent_to` untouched.
   - Clears `peer_caps` and `last_use_swarm` on `session_id` change (not on same-session epoch bump).
   - Updates `current_sid` and clears `init_sent_to` / `relay_init_sent_to` on fresh acceptance.
2. **`get_fresh_cached_init(...)`:**
   - Checks `sid == expected_sid && is_cached_init_fresh(*ep, latest_active_epoch)` mirroring the `cached_init` send-path guard.

---

## 2. Deterministic Scenarios Covered (`o8c_delayed_init_event_and_epoch_transitions_production_path`)

Zero sleeps; deterministic state transitions only:
- **A.** Accept epoch-1 AV1 `Init` in `sid_a`; populate `peer_caps`, `init_sent_to`, `relay_init_sent_to`, and `cached_init`.
- **B.** Advance `active_epoch` to `2` while old AV1 `cached_init` remains in memory → `get_fresh_cached_init` returns `None`.
- **C & D.** Deliver delayed epoch-1 `Init` through `apply_host_init_event_state` → returns `false`; `init_sent_to`, `relay_init_sent_to`, `peer_caps`, and `cached_init` remain untouched.
- **E & F.** Deliver epoch-2 HEVC `Init` → returns `true`; sent sets cleared; `peer_caps` preserved; `get_fresh_cached_init` serves epoch-2 HEVC bytes.
- **Multiple transitions (`1 → 2 → 3`):** Delayed epoch-1 and epoch-2 `Init` events rejected at epoch `3`; epoch-3 H.264 `Init` accepted and served.
- **Session boundary (`sid_a → sid_b`):** Old `sid_a` `cached_init` rejected for `sid_b`; `apply_host_init_event_state` for `sid_b` clears `peer_caps` and `last_use_swarm`.

---

## 3. Verification Results

- `stream_host::tests` — **`RC=0`**, **62 passed; 0 failed** (includes `o8c_delayed_init_event_and_epoch_transitions_production_path` and `o8c_cached_init_epoch_freshness_prevents_stale_av1_leak`)
- `o8c_phase1_` — **`RC=0`**, **8 passed; 0 failed** (`19.64s`)
- `o16b` — **`RC=0`**, **5 passed; 0 failed** (`0.42s`; bundled probe `ok=true`, `422ms`)
- `cargo check -p epilod-core -p epilod-party --tests` — **`RC=0`** (note: minor non-blocking `dead_code` warning on test-exercised `get_fresh_cached_init` and `unused_assignments` warning on `let mut cached_init = None` in the new test)
- `git -c core.whitespace=cr-at-eol diff --check -- src-tauri/src/stream_host.rs` — **`RC=0`**

---

## 4. Remaining Testability Limitations & Git State
- The async `spawn_host_p2p_pump` `tokio::select!` task itself is not directly spun up in a unit test (covered live by `o8c_phase1_4_mid_session_non_av1_peer_blocks_and_falls_back`); the synchronous state transition inside its `HostP2pEvent::Init` arm is now directly exercised by the unit test with zero code duplication.
- **Modified (unstaged):** `src-tauri/src/stream_host.rs` only.
- **Created (unstaged):** `docs/qa/VIDEO_STREAMING_O8C_PRODUCTION_PATH_REGRESSION_TEST.md`.
- Zero staging, commits, pushes, deployments, or destructive Git operations. All unrelated dirty/untracked files preserved untouched.
