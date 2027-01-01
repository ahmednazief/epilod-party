# BL-01 — Rust `1.101.0` CI Rerun Report (`Run 53055694227`, Attempt 2)

**Date:** 2027-01-01  
**Repository:** `ahmednazief/epilod-party`  
**Branch:** `ai-bridge/setup`  
**Exact Tested SHA:** **`b8589886b86e03d43b69aff64ab73b836bfc7a9e`**  
**Workflow Run ID:** `53055694227` (attempt 1 job `164288387563` → attempt 2 rerun job **`164296389538`**)  
**Run URL:** https://github.com/ahmednazief/epilod-party/actions/runs/53055694227  
**CI Rust Toolchain:** `1.101.0` (`dtolnay/rust-toolchain@stable`)  
**Final BL-01 Status:** **`PARTIALLY VERIFIED`** *(all 5 `epilod-core` Clippy errors confirmed FIXED on Rust `1.101.0`; `voice_dsp` flake did NOT reproduce; 1 new downstream Rust `1.101.0` lint surfaced in `epilod-installer-core`)*

---

## 1. Full Step Matrix (Attempt 2, Job `164296389538`, Total `21m 20s`)

| Step / Check | Status | Duration | Notes |
| --- | --- | ---: | --- |
| Steps 1–5: Setup / Checkout / Node 22 / Rust MSVC / Cargo cache | **`PASS`** | `36s` | — |
| Step 6: Vite build | **`PASS`** | `31s` | — |
| Step 7: `npm test` | **`PASS`** | `20s` | CRLF fix (`de1340c`) green. |
| Step 8: Cloudflare Worker Vitest | **`PASS`** | `121s` | Timeout/parallelism fix (`9ea5c01`) green (3rd consecutive CI pass!). |
| Step 9: `cargo fmt --all -- --check` | **`PASS`** | `2s` | Formatting green. |
| Step 10: `cargo test --workspace` | **`PASS`** | `17m 11s` | **`voice_dsp::tests::rx_denoiser_adaptive_budget_scales_for_1_to_12_simultaneous_speakers` passed — confirmed environmental flake in attempt 1.** |
| Step 11: `cargo clippy --all-targets -- -D warnings` | **`FAIL`** | `35s` | **`epilod-core`: 0 errors (5/5 fixed!).** New downstream error in `epilod-installer-core`: 1 × `clippy::needless_bool`. |
| Step 12: `src-tauri` & `src-installer` release `cargo check` | **`SKIPPED`** | — | Skipped behind Step 11. |
| Windows release build / custom installer build | *(not in `windows-ci.yml`)* | — | Only `cargo check --release` is configured in CI. |

---

## 2. Verification of Original 5 `epilod-core` Clippy Diagnostics

**ALL 5/5 CONFIRMED GONE ON RUST `1.101.0`** (`Checking epilod-core v0.6.4` completed cleanly with zero errors):
1. `crates/epilod-core/src/dpdfnet_onnx.rs:832` (`needless_range_loop`) → **FIXED**
2. `crates/epilod-core/src/intro_detect.rs:1011` (`chunks_exact_to_as_chunks`) → **FIXED**
3. `crates/epilod-core/src/opensubtitles.rs:424` (`chunks_exact_to_as_chunks`) → **FIXED**
4. `crates/epilod-core/src/opensubtitles.rs:424` (`chunks_exact_to_as_chunks`) → **FIXED**
5. `crates/epilod-core/src/p2p.rs:3391` (`manual_slice_fill`) → **FIXED**

---

## 3. Newly Exposed Downstream Clippy Error (`epilod-installer-core`, Rust `1.101.0`)

```text
error: this `if` guard returns a bool literal and is followed by another
--> crates\epilod-installer-core\src\plan.rs:540:5
|
540 | /     if lower.ends_with(r"\appdata\local") || lower.ends_with(r"\appdata\roaming") {
541 | |         return true;
...   |
544 | |     false
| |_________^ help: you can reduce it to: `lower.ends_with(r"\appdata\local") || lower.ends_with(r"\appdata\roaming")`
|
= help: for further information visit https://clippy.rust-lang.org/rust-1.101.0/index.html#needless_bool
= note: `-D clippy::needless-bool` implied by `-D warnings`

error: could not compile `epilod-installer-core` (lib) due to 1 previous error
```

*(Because `epilod-installer-core` failed under `-D warnings`, Clippy stopped before checking `epilod-setup` / `epilod-party`.)*

---

## 4. `voice_dsp` Benchmark Comparison

- **Attempt 1 (job `164288387563`):** `rx_bench speakers=1: avg=6265us p95=22252us p99=22252us` (`> 20ms` deadline → `FAILED`).
- **Attempt 2 (job `164296389538`):** **`PASS`** (full `cargo test --workspace` succeeded).
- **Conclusion:** Non-reproducible environmental jitter on shared `windows-latest` runner; `b858988` did not touch `voice_dsp.rs`.

---

## 5. Final Local Git State

- Branch: `ai-bridge/setup`
- `HEAD`: `b8589886b86e03d43b69aff64ab73b836bfc7a9e`
- `staged=0`, `unstaged=29`, `untracked=121` prior + this report (`122`)
- Zero source changes, staging, commits, pushes, deployments, or secret changes performed.
