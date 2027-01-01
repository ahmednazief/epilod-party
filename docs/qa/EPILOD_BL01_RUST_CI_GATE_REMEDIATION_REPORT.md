# Epilod Party — BL-01 Rust Formatting & Clippy CI Gate Remediation Report

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `efba96d997fc88425e632cf624875af3ce8592ac` (unchanged; nothing staged or committed)
**Target:** `BL-01` only (`cargo fmt --all -- --check` + 4 confirmed `dead_code` warnings in `epilod-party`)
**Status:** **`PARTIALLY RESOLVED`** — Both targeted items (`cargo fmt --all -- --check` and all 4 `dead_code` warnings) are **CLOSED** (`RC=0`, `0` release warnings). However, `cargo clippy --all-targets -- -D warnings` remains **`OPEN`** (`RC=101`) due to **pre-existing out-of-scope Clippy lints** in `epilod-core` and `epilod-party` that were intentionally left untouched per strict scope.

---

## 1. Original Inventory

### A. Formatting (`cargo fmt --all -- --check` — 15 files, 0 overlap with unstaged files)
- `crates/epilod-core/src/cloud_sync.rs`
- `crates/epilod-core/src/intro_detect.rs`
- `crates/epilod-core/src/p2p_stream.rs`
- `crates/epilod-core/src/voice_dsp.rs`
- `src-tauri/src/cloud_sync/mod.rs`
- `src-tauri/src/lib.rs`
- `src-tauri/src/mpv/ipc.rs`
- `src-tauri/src/p2p.rs`
- `src-tauri/src/stream_e2e.rs`
- `src-tauri/src/stream_host.rs`
- `src-tauri/src/stream_soak.rs`
- `src-tauri/src/stream_viewer.rs`
- `src-tauri/src/syncplay/mod.rs`
- `src-tauri/src/turn.rs`
- `src-tauri/src/voice.rs`

### B. The 4 Confirmed `dead_code` Warnings in `epilod-party` (All Fixed, Zero `#[allow(dead_code)]`)
| Warning | Location | Exact Fix |
| --- | --- | --- |
| `HostBufferHoldEvent::{ManualPause, AutoRecover}` never constructed | `src-tauri/src/cloud_sync/mod.rs:4651-4652` | Wired `resolve_host_buffer_hold_transition(..., HostBufferHoldEvent::AutoRecover)` at line `~1582` and `HostBufferHoldEvent::ManualPause` in `SyncCommand::UserPause` at line `~3773` (preserving exact existing behavior; `UserPlay` and `UserSeek` left untouched). |
| `can_start_av1_smart_remux` never used | `src-tauri/src/stream_host.rs:8268` | Added `#[cfg(test)]` (called only by tests at `stream_host.rs:11670, 11677, 11714, 11719`). |
| `bound_upload_probe_acked_bytes` never used | `src-tauri/src/stream_host.rs:9547` | Added `#[cfg(test)]` (called only by tests at `stream_host.rs:13535-13540`). |
| `BlockNackTracker::clear` never used | `src-tauri/src/stream_viewer.rs:106` | Added `#[cfg(test)]` (called only by test at `stream_viewer.rs:4972`, matching `#[cfg(test)] pub(crate) fn len(&self)` right below it). |

---

## 2. Out-of-Scope Pre-Existing Clippy Lints Surfaced (`RC=101`)

`cargo clippy --all-targets -- -D warnings` exited `101` before reaching `epilod-party` due to **6 pre-existing Clippy lints in `epilod-core`** (`clippy 1.97.0`):
- `crates/epilod-core/src/fmp4.rs:1062, 1065` — `clippy::manual_saturating_arithmetic` (2)
- `crates/epilod-core/src/p2p_stream.rs:3255, 4019, 4020` (reformatted line numbers) — `clippy::doc_lazy_continuation` (3)
- `crates/epilod-core/src/p2p_stream.rs:6599` (reformatted line `7027`) — `clippy::assertions_on_constants` (1, lib test)

Additionally, a non-`-D warnings` scan (`cargo clippy --all-targets`) surfaced pre-existing non-`dead_code` warnings in `epilod-party`:
- **Lib (25 non-`dead_code` warnings):** `type_complexity`, `too_many_arguments`, `large_enum_variant`, `let_underscore_future`, `unnecessary_cast`, `collapsible_if`, `collapsible_match`, `manual_clamp`, `manual_range_contains`, `needless_return`, `map_entry`, `single_match`, `unnecessary_map_or` across `p2p.rs`, `stream_host.rs`, `stream_viewer.rs`, `turn.rs`, and `lib.rs`.
- **Lib test (19 additional warnings):** `field_reassign_with_default`, `while_let_loop`, `len_gt_zero` / length comparison to 1, `ptr_arg` (`&PathBuf`), `identical_blocks`, `assertions_on_constants`, `useless_vec`, etc. across `stream_e2e.rs`, `stream_host.rs`, etc.

None of these out-of-scope lints were modified in this strictly scoped BL-01 pass.

---

## 3. Validation Results (Exact Exit Codes & Counts)

| Command | Exit Code | Result |
| --- | ---: | --- |
| `cargo fmt --all -- --check` | **`0`** | **PASS** (all 15 `.rs` files clean) |
| `cargo check --manifest-path src-tauri/Cargo.toml --release` | **`0`** | **PASS** (**0 warnings** — all 4 `dead_code` warnings eliminated) |
| `cargo check --manifest-path src-installer/Cargo.toml --release` | **`0`** | **PASS** (**0 warnings**) |
| `cargo test -p epilod-core --quiet` | **`0`** | **318 + 1 = 319 passed, 0 failed, 0 ignored** *(note: one transient `voice_dsp` `p95=25ms` flake occurred earlier under parallel compiler load and passed cleanly sequentially)* |
| `cargo test -p epilod-installer-core --quiet` | **`0`** | **32 passed, 0 failed, 0 ignored** |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib cloud_sync::tests --quiet` | **`0`** | **15 passed, 0 failed** |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib stream_host::tests --quiet` | **`0`** | **62 passed, 0 failed** |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib stream_viewer::tests --quiet` | **`0`** | **16 passed, 0 failed** |
| `git -c core.whitespace=cr-at-eol diff --check` | **`0`** | **PASS** |
| `cargo clippy --all-targets -- -D warnings` | **`101`** | **OPEN** (blocked by pre-existing out-of-scope Clippy lints listed in Section 2) |

---

## 4. Final Git Safety Check
- **Branch:** `ai-bridge/setup`
- **HEAD:** `efba96d997fc88425e632cf624875af3ce8592ac` (unchanged)
- **Staged:** `0` (empty)
- **Unstaged:** `44` (`29` prior unrelated non-Rust files preserved untouched + `15` formatted `.rs` files including the 3 `dead_code` fix files)
- **Untracked:** `92` prior + this report (`93` total)
- Zero commits, pushes, deployments, releases, tags, resets, restores, stashes, or cleans performed.
- Did **not** proceed to `BL-02` or `BL-03`.
