# Epilod Party Video Streaming — Read-Only Git Checkpoint Plan

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `2aa17d1433532b0db676e9337678034c6467f515`
**Mode:** **STRICT READ-ONLY** (no staging, commits, push, reset, clean, stash, checkout, or edits to source/tests/existing reports)

---

## 1. Exact Git & Workspace Preflight

- **Branch:** `ai-bridge/setup`
- **HEAD:** `2aa17d1433532b0db676e9337678034c6467f515` (`perf(stream): throttle steady-state host swarm adverts`)
- **Staged files:** **`0`** (empty staging area)
- **Unstaged tracked files:** **`39`**
  - **`4` streaming files (in-scope):**
    - `crates/epilod-core/src/p2p_stream.rs` (`5` hunks, `+240`)
    - `src-tauri/src/stream_host.rs` (`143` hunks, `+3,824 / -...`)
    - `src-tauri/src/stream_viewer.rs` (`12` hunks, `+292 / -...`)
    - `src-tauri/src/stream_e2e.rs` (`1` contiguous hunk, `+1,187`)
  - **`35` unrelated files (must remain untouched):** `server/epilod-sync/*` (8), `src/components/*` (16), `src/lib/*` (6), `src/store/*` (3), `src/styles/globals.css`, `tests/*` (2).
- **Untracked files:** **`67`** (`63` `docs/qa/VIDEO_STREAMING_*.md` + `3` `docs/qa/PR1_*.md` + `1` `src/components/ui/DiscordRecoveryGuide.tsx`).
- **Safety scan:** Zero accidental generated binaries, secrets, credentials, or temp artifacts in the working tree.
- **Whitespace check on the 4 streaming files:**
  `git -c core.whitespace=cr-at-eol diff --check -- crates/epilod-core/src/p2p_stream.rs src-tauri/src/stream_host.rs src-tauri/src/stream_viewer.rs src-tauri/src/stream_e2e.rs` → **`RC=0`**.

---

## 2. File & Initiative Attribution

| File | Hunks | Initiatives Mixed Inside File | Independently Stageable? |
| --- | ---: | --- | --- |
| `crates/epilod-core/src/p2p_stream.rs` | `5` | Weak-Link ABR B1/B2/B3 (`abr_effective_throughput_kbps`, `abr_target_for_throughput_aware`, constants) + O16b (`CAP_VIEWER_AV1`) | Only via `git add -p` |
| `src-tauri/src/stream_viewer.rs` | `12` | O16b dormant viewer AV1 decode probe (`probe_viewer_av1_decode_once`, `VIEWER_AV1_WITHDRAWN`) + O8-C Phase 1.4 (`current_viewer_cap_bits()` fix) | Only via `git add -p` |
| `src-tauri/src/stream_e2e.rs` | `1` | O8-C Phase 1.4/1.5/1.6/1.8 live AV1 E2E tests + O15 Phase 3.1 failure-injection test | Single contiguous hunk (all-or-nothing or line-edit split) |
| `src-tauri/src/stream_host.rs` | `143` | **All 7 initiatives:** Weak-Link ABR B3/B3.2 + Dual-Tier hysteresis, O9 Phase 1 diag, O16a, O16b dormant, O8-C, O15 + `near_end` fix, O14 parser fix | **Not trivially separable** (requires 143-hunk interactive slicing + cross-file deps) |

---

## 3. Recommended Checkpoint Strategy

### Strategy A (RECOMMENDED — Lowest Risk, Zero Broken Intermediate States)
Create **one atomic local checkpoint commit** staging **only** the 4 verified streaming source files:
- `crates/epilod-core/src/p2p_stream.rs`
- `src-tauri/src/stream_host.rs`
- `src-tauri/src/stream_viewer.rs`
- `src-tauri/src/stream_e2e.rs`

**Why Strategy A is safest:**
1. The exact combined state of these 4 files is what was compiled and tested together (`60/60 stream_host::tests`, `8/8 o8c_phase1_`, `5/5 o16b`, `o15_phase3_1`, `live_e2e` A–I, `cargo check --tests` `RC=0`, `diff --check` `RC=0`).
2. Avoids splitting `143` interleaved hunks in `stream_host.rs` across interdependent compile boundaries (`CAP_VIEWER_AV1`, `ActiveHostSession` fields, `FfmpegCommandSpec`, `HostP2pEvent`).
3. Excludes all `66` QA reports and all `36` unrelated modified/untracked files cleanly.

**Recommended commit message (Strategy A):**
```text
feat(stream): checkpoint accepted O8-C, O14, O15, O16a/b, O9 diag, and ABR/Dual-Tier fixes
```

### Strategy B (Alternative — Multi-Commit Interactive Split via `git add -p`)
Only if granular history is strictly required; safest dependency order:
1. `fix(stream): weak-link ABR B3/B3.2 and dual-tier 3s exit hysteresis` (`p2p_stream.rs` ABR hunks + `stream_host.rs` ABR/hysteresis hunks)
2. `chore(stream): O9 Phase 1 ABR cold-start diagnostic instrumentation` (`stream_host.rs`)
3. `feat(stream): O16a guarded libx265 fallback and speed watchdog` (`stream_host.rs`)
4. `feat(stream): O16b dormant opt-in AV1 NVENC and CAP_VIEWER_AV1 probe` (`p2p_stream.rs` + `stream_viewer.rs` + `stream_host.rs`)
5. `feat(stream): O8-C capability-gated AV1 SmartRemux and relay target isolation` (`stream_host.rs` + `stream_viewer.rs` `current_viewer_cap_bits` + `stream_e2e.rs` O8-C tests)
6. `perf(stream): O15 guarded CUDA zero-copy scaling and startup-crash near_end fix` (`stream_host.rs` + `stream_e2e.rs` O15 test)
7. `fix(stream): O14 parse FFmpeg audio bitrate with trailing disposition suffixes` (`stream_host.rs`)

*Warning:* Every intermediate commit in Strategy B would need its own `cargo check --tests` + targeted test pass to avoid leaving a non-compiling intermediate commit.

---

## 4. Files That Must Remain Untouched & Unstaged
- All **`35` unrelated tracked files** (`server/epilod-sync/*`, `src/components/*`, `src/lib/*`, `src/store/*`, `src/styles/globals.css`, `tests/*`).
- Untracked UI file: `src/components/ui/DiscordRecoveryGuide.tsx`.
- All **`66` QA reports** (`docs/qa/VIDEO_STREAMING_*.md` + `docs/qa/PR1_*.md`) — do not stage into production code commits.

---

## 5. Constraints Confirmation
- Strict read-only audit: zero staging, commits, pushes, resets, clean, stash, checkout, or edits to source/tests/existing reports.
- Only this new checkpoint plan report was created.
- `HEAD` remains `2aa17d1433532b0db676e9337678034c6467f515`.
