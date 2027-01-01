# Epilod Party — O13 Implementation & Verification Report

**Date:** 2026-12-30  
**Branch:** `ai-bridge/setup`  
**Baseline HEAD:** `97d984cbac184f6883d5ef7998bcb9c804ad6aa9` (unchanged; nothing staged or committed)  
**Variant:** **Host-only O13** with extracted `HostAdvertThrottle` state machine  
**Verdict:** **ACCEPTED** — all deterministic feature tests (cases **A–K**), production-constant TTL invariant (`2_000ms < 2_500ms`), unit suites, compile/whitespace checks, and the single complete unfiltered `stream_e2e` regression pass (`10/10`) succeeded with `RC=0`.

---

## 1. Exact Files Changed

| File | Diff Stat | Summary |
| --- | --- | --- |
| `crates/epilod-core/src/p2p_stream.rs` | `+71` | `DIRECT_SWARM_ADVERT_INTERVAL_MS = 2_000`, `should_emit_direct_swarm_advert`, and unit test asserting `DIRECT_SWARM_ADVERT_INTERVAL_MS < MIRROR_DISCONNECT_DEMOTE_MS` |
| `src-tauri/src/stream_host.rs` | `+140 / -3` (see `git diff --stat`) | Extracted `HostAdvertThrottle` state machine (used directly inside `ping_tick` of `spawn_host_p2p_pump`), replacing inline `last_host_advert` / `last_host_advert_base`, plus deterministic test `o13_host_advert_throttle_deterministic_cases_a_through_k` |
| `src-tauri/src/stream_viewer.rs` | `0` (identical to `HEAD`) | Unchanged from `HEAD` (`97d984cbac184f6883d5ef7998bcb9c804ad6aa9`) |

---

## 2. Production Usage & Behavioral Equivalence

- `spawn_host_p2p_pump` creates `let mut host_advert_throttle = HostAdvertThrottle::new();` and calls `host_advert_throttle.should_emit(now, peers.len(), !relay_routes.is_empty(), all_have_init_sent, current_epoch, advert_flags, advert_base)` at the sole Host `SwarmAdvert` send site.
- **Behavioral differences from pre-refactor implementation:** **None.** Evaluation order, short-circuit on `last_base != Some(advert_base)`, `direct_peer_count > 0` guard on state updates, `saturating_sub`, `DelayPing`, `InitChunk` / `AudioInitChunk` recovery, and Viewer quick-advert behavior are all preserved identically.

---

## 3. Deterministic Cases (`o13_host_advert_throttle_deterministic_cases_a_through_k`)

All executed with injected `now_ms` timestamps and zero real sleeps:
- **A.** First eligible advert emits immediately (`t=1_000`, `last_sent=Some((1_000, 1, 0x05))`, `last_base=Some(0)`) — PASS
- **B.** Suppressed at `+1_000ms` (`2_000`) and `+1_999ms` (`2_999`) — PASS
- **C.** Emits at exact `+2_000ms` (`3_000`) — PASS
- **D.** Two direct peers bypass throttling and update state — PASS
- **E.** Active relay route bypasses throttling and updates state — PASS
- **F.** Unconfirmed init / recovery (`all_have_init_sent=false`) bypasses throttling and updates state — PASS
- **G.** Epoch change (`1 -> 2`) emits immediately — PASS
- **H.** Flags change (`0x05 -> 0x07`) emits immediately — PASS
- **I.** Segment-base change (`0 -> 1`) emits immediately — PASS
- **J.** Bypass sends update state (verified on transition back to 1 eligible peer), and `direct_peer_count == 0` emits `true` without mutating `last_sent` / `last_base` — PASS
- **K.** Backwards timestamp (`9_000 < 10_800`) saturates safely via `saturating_sub` without panic or spurious emit — PASS

---

## 4. Verification Results

| Suite / Check | Result | Duration | Exit Code |
| --- | --- | ---: | ---: |
| `o13_should_emit_direct_swarm_advert...` | **1/1 PASS** | `0.00s` | `0` |
| `epilod-core::fmp4` | **9/9 PASS** | `0.01s` | `0` |
| `o13_host_advert_throttle_deterministic_cases_a_through_k` | **1/1 PASS** | `0.00s` | `0` |
| `stream_host::tests` | **42/42 PASS** | `1.30s` | `0` |
| `stream_viewer::tests` | **14/14 PASS** | `1.38s` | `0` |
| `cargo check --manifest-path src-tauri/Cargo.toml --tests` | **PASS** (3 pre-existing dead-code warnings) | `48.49s` | `0` |
| `git -c core.whitespace=cr-at-eol diff --check` (2 O13 files) | **PASS** | — | `0` |
| Single unfiltered `stream_e2e` (`scratch/o13_host_only_final_e2e.log`) | **10/10 PASS** | `171.94s` | `0` |

See [VIDEO_STREAMING_O13_FINAL_ACCEPTANCE.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/VIDEO_STREAMING_O13_FINAL_ACCEPTANCE.md) for the distinction between deterministic O13 feature validation and broad regression testing, plus the separate `DUAL-TIER` observation.

---

## 5. Git State

- **Branch:** `ai-bridge/setup`
- **`HEAD`:** `97d984cbac184f6883d5ef7998bcb9c804ad6aa9` (unchanged)
- **Staging area:** empty
- **No staging, commit, push, deployment, release, amend, reset, clean, checkout, stash, or discard performed.**
