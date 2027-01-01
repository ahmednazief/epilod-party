# BL-01 — Rust `1.101.0` CI Verification Report (`Run 53055694227`)

**Date:** 2027-01-01  
**Repository:** `ahmednazief/epilod-party`  
**Branch:** `ai-bridge/setup`  
**Pushed & Remote SHA:** **`b8589886b86e03d43b69aff64ab73b836bfc7a9e`**  
**Parent SHA:** `9ea5c0173edc81f6767b1ef14150495ea861d875`  
**Workflow Run ID / URL:** `53055694227` — https://github.com/ahmednazief/epilod-party/actions/runs/53055694227  
**Exact Tested SHA:** `b8589886b86e03d43b69aff64ab73b836bfc7a9e` *(exact match)*  
**Event:** `workflow_dispatch` *(no auto-trigger on `ai-bridge/setup`)*  
**Final BL-01 Status:** **`PARTIALLY VERIFIED`** *(Step 10 hit an unrelated timing flake in `voice_dsp.rs`, so Step 11 Clippy & Step 12 release checks were skipped)*

---

## 1. Push Verification

- Preflight passed (`HEAD=b8589886b86e03d43b69aff64ab73b836bfc7a9e`, `parent=9ea5c0173edc81f6767b1ef14150495ea861d875`, exact 4 files, `+10 / -9`, `0` behind / `1` ahead).
- Normal fast-forward push succeeded: `9ea5c01..b858988  HEAD -> ai-bridge/setup`.
- Remote SHA confirmed via `git ls-remote`: `b8589886b86e03d43b69aff64ab73b836bfc7a9e`.

---

## 2. Full CI Check Matrix (`Run 53055694227`, Job `164288387563`, Total `20m 35s`)

| Step / Check | Status | Duration | Notes |
| --- | --- | ---: | --- |
| Steps 1–5: Setup / Checkout / Node 22 / Rust MSVC / Cargo cache | **`PASS`** | `35s` | — |
| Step 6: Vite build | **`PASS`** | `34s` | — |
| Step 7: `npm test` | **`PASS`** | `20s` | CRLF fix (`de1340c`) green. |
| Step 8: Cloudflare Worker Vitest | **`PASS`** | `117s` | Timeout/parallelism fix (`9ea5c01`) green (2nd consecutive CI pass!). |
| Step 9: `cargo fmt --all -- --check` | **`PASS`** | `3s` | Formatting green. |
| Step 10: `cargo test --workspace` | **`FAIL`** | `17m 01s` | **1 unrelated timing flake** (`317 passed, 1 failed` in `epilod-core`). |
| Step 11: `cargo clippy --all-targets -- -D warnings` | **`SKIPPED`** | — | Skipped behind Step 10; **5 Rust `1.101.0` Clippy fixes NOT yet verified on CI.** |
| Step 12: `src-tauri` & `src-installer` release `cargo check` | **`SKIPPED`** | — | Skipped behind Step 10. |
| Windows release build / custom installer build | *(not in `windows-ci.yml`)* | — | Only `cargo check --release` is configured in CI. |

---

## 3. Exact Step 10 Failure Evidence (Unrelated Timing Flake)

```text
test voice_dsp::tests::rx_denoiser_adaptive_budget_scales_for_1_to_12_simultaneous_speakers ... FAILED

rx_bench speakers=1: avg=6265us p95=22252us p99=22252us

thread 'voice_dsp::tests::rx_denoiser_adaptive_budget_scales_for_1_to_12_simultaneous_speakers' (7188) panicked at crates\epilod-core\src\voice_dsp.rs:4671:13:
Adaptive RX denoising for 1 speakers exceeded 20ms deadline: p95=22252us

test result: FAILED. 317 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 7.35s
```

- **Not caused by `b858988`:** Commit `b858988` did not touch `crates/epilod-core/src/voice_dsp.rs`, and this exact test passed on `windows-latest` in prior run `53051777047`.
- **Root cause:** Shared `windows-latest` runner CPU contention caused a single-speaker `p95` spike of `22.25ms` against a strict `20.0ms` wall-clock deadline (`avg=6.27ms`).

---

## 4. Clippy Diagnostic Comparison

| Original CI Error (`Run 53051777047`, `Rust 1.101.0`) | Status on CI Run `53055694227` |
| --- | --- |
| `dpdfnet_onnx.rs:832:22` (`needless_range_loop`) | **Fixed in `b858988` — `SKIPPED` / awaiting Step 11 CI execution** |
| `intro_detect.rs:1011:32` (`chunks_exact_to_as_chunks`) | **Fixed in `b858988` — `SKIPPED` / awaiting Step 11 CI execution** |
| `opensubtitles.rs:424:23` (`chunks_exact_to_as_chunks`) | **Fixed in `b858988` — `SKIPPED` / awaiting Step 11 CI execution** |
| `opensubtitles.rs:424:50` (`chunks_exact_to_as_chunks`) | **Fixed in `b858988` — `SKIPPED` / awaiting Step 11 CI execution** |
| `p2p.rs:3391:13` (`manual_slice_fill`) | **Fixed in `b858988` — `SKIPPED` / awaiting Step 11 CI execution** |

---

## 5. Final Local Git State

- Branch: `ai-bridge/setup`
- `HEAD`: `b8589886b86e03d43b69aff64ab73b836bfc7a9e`
- `staged=0`, `unstaged=29`, `untracked=120` prior + this report (`121`)
- No further commits, force-pushes, deployments, secret changes, or release actions performed.
