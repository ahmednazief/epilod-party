# Epilod Party — BL-01 Clippy CI Gate Remediation Report

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `efba96d997fc88425e632cf624875af3ce8592ac` (unchanged; nothing staged or committed)
**Target:** `BL-01` — exact CI `cargo clippy --all-targets -- -D warnings` gate
**Final BL-01 Status:** **`CLOSED`** — **`cargo fmt --all -- --check` (`RC=0`)**, **`cargo clippy --all-targets -- -D warnings` (`RC=0`)**, and **`cargo check --release` (`RC=0`, `0` warnings)** all pass cleanly across the entire Rust workspace.

---

## 1. Exact Files Changed (10 Clippy Files + Prior Formatting)
1. `crates/epilod-core/src/fmp4.rs` (2 warnings)
2. `crates/epilod-core/src/p2p_stream.rs` (4 warnings)
3. `src-tauri/src/lib.rs` (1 warning)
4. `src-tauri/src/power.rs` (2 warnings)
5. `src-tauri/src/turn.rs` (2 warnings)
6. `src-tauri/src/p2p.rs` (12 warnings)
7. `src-tauri/src/stream_host.rs` (11 warnings)
8. `src-tauri/src/stream_viewer.rs` (5 warnings)
9. `src-tauri/src/stream_e2e.rs` (5 warnings)
10. `src-tauri/src/stream_soak.rs` (2 warnings)

*(Existing BL-01 report `docs/qa/EPILOD_BL01_RUST_CI_GATE_REMEDIATION_REPORT.md` and all 29 unrelated pre-existing non-Rust files remain untouched. Prior `dead_code` and `rustfmt` fixes remain intact.)*

---

## 2. Complete Fix Summary (All 46 Unique Workspace Clippy Warnings Resolved)

### `epilod-core` (6 warnings)
- `fmp4.rs:1062, 1065` — `clippy::manual_saturating_arithmetic` → replaced `checked_add(...).unwrap_or(u64::MAX)` with `saturating_add(...)`.
- `p2p_stream.rs:3241, 4006-4007` — `clippy::doc_lazy_continuation` → inserted `///` blank doc paragraph separators.
- `p2p_stream.rs:7027` — `clippy::assertions_on_constants` → moved invariant into `const { assert!(...); }`.

### `epilod-party` Lib & Test Targets (40 warnings)
- `lib.rs:4592` — `clippy::needless_return` → `_ => {}`.
- `power.rs:106, 119` — `type PowerResumeCallback` alias; removed redundant `wparam as usize`.
- `turn.rs:688, 1217` — collapsed nested `if`; introduced `pub(crate) type TurnTlsIoHandles`.
- `p2p.rs` (12 warnings) — introduced `type StreamInboundTxSlot` (`pub struct StreamTransportHandle` visibility preserved); `Entry::Vacant` in `assign_or_get_slot`; boxed `InternalEvent::TurnAllocated.result` (unboxing at `handle_turn_allocated_event` call site); `drop(spawn_turn_allocation_task(...))` ×3; removed redundant `as u64`; single-pattern `match` → `if let P2pAppMessage::RoomVoiceNote { ... } = msg`; `OutboundProbeHealth` struct-update init; collapsed `0x0004` match guards ×2; `loop` → `while let Ok(n) = server_stream.read(...)`.
- `stream_host.rs` (11 warnings) — introduced `CachedInitEntry` & `FreshCachedInit<'a>` aliases; collapsed `QualityRequest` match guard; `target_kbps.clamp(1_450, 3_800)`; `const { assert!(...); }`; replaced 3 `vec![...]` test literals with array literals; 2 narrow `#[allow(clippy::too_many_arguments)]` suppressions (see Section 3).
- `stream_viewer.rs` (5 warnings) — `(0.5..=10.0).contains(&secs)`; `host_adv_base.is_none_or(...)`; collapsed `StreamEof` match guard; 2 narrow `#[allow(clippy::too_many_arguments)]` suppressions (see Section 3).
- `stream_e2e.rs` (5 warnings) — collapsed `back_events.len() < 20`; `!hi_segs.is_empty()`; `&PathBuf` → `&std::path::Path`; `(1..=3).contains(&phase)`; collapsed `StreamPacket::Block` match guard.
- `stream_soak.rs` (2 warnings) — `&PathBuf` → `&std::path::Path`; merged identical-body catchup-seek branches preserving exact short-circuit evaluation order.

---

## 3. Justified Narrow Suppressions (4 Item-Level Only, Zero Global/Crate Allows)
1. `src-tauri/src/stream_host.rs` (`select_host_abr_downgrade_target`): `#[allow(clippy::too_many_arguments)]` — preserves existing internal ABR helper signature shared across callers/tests.
2. `src-tauri/src/stream_host.rs` (`spawn_host_p2p_pump`): `#[allow(clippy::too_many_arguments)]` — preserves internal pump task launch signature without creating a throwaway struct.
3. `src-tauri/src/stream_viewer.rs` (`select_nack_bitmap`): `#[allow(clippy::too_many_arguments)]` — preserves internal NACK selector signature shared across viewer and tests.
4. `src-tauri/src/stream_viewer.rs` (`start_p2p_viewer_aligned`): `#[allow(clippy::too_many_arguments)]` — preserves public viewer startup signature used by commands and E2E tests.

---

## 4. Exact Validation Results

| Command | Exit Code | Result |
| --- | ---: | --- |
| `cargo fmt --all -- --check` | **`0`** | **PASS** |
| **`cargo clippy --all-targets -- -D warnings`** | **`0`** | **PASS (0 warnings, 0 errors across entire workspace)** |
| `cargo check --manifest-path src-tauri/Cargo.toml --release` | **`0`** | **PASS (0 warnings)** |
| `cargo check --manifest-path src-installer/Cargo.toml --release` | **`0`** | **PASS (0 warnings)** |
| `cargo test -p epilod-core --quiet` | **`0`** | **318 + 1 = 319 passed, 0 failed, 0 ignored** |
| `cargo test -p epilod-installer-core --quiet` | **`0`** | **32 passed, 0 failed, 0 ignored** |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib cloud_sync::tests --quiet` | **`0`** | **15 passed, 0 failed** |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib stream_host::tests --quiet` | **`0`** | **62 passed, 0 failed** |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib stream_viewer::tests --quiet` | **`0`** | **16 passed, 0 failed** |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib turn::tests --quiet` | **`0`** | **21 passed, 0 failed** |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib power::tests --quiet` | **`0`** | **3 passed, 0 failed** |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib p2p::tests --quiet` | **`0`** | **83 passed, 0 failed, 2 ignored** |
| `git -c core.whitespace=cr-at-eol diff --check` | **`0`** | **PASS** |

---

## 5. Final Git Safety Check
- **Branch:** `ai-bridge/setup`
- **HEAD:** `efba96d997fc88425e632cf624875af3ce8592ac` (unchanged)
- **Staged:** `0` (empty)
- **All 29 pre-existing unrelated non-Rust tracked files preserved untouched.**
- **Existing BL-01 report untouched.**
- Zero commits, pushes, deployments, releases, tags, resets, restores, stashes, or cleans performed.
- Did **not** proceed to `BL-02` or `BL-03`.
