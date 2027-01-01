# Epilod Party — PR #1 Voice DSP Test Fix Checkpoint Readiness

- **Date:** 2027-01-01
- **Repository:** `ahmednazief/epilod-party`
- **Branch:** `ai-bridge/setup`
- **Current HEAD:** `f354daa7ba94b046b9a9a0df3763ff7b87e975dc`
- **PR:** `#1` (`https://github.com/ahmednazief/epilod-party/pull/1`, `ai-bridge/setup` -> `main`)
- **Failed CI Run:** `53075585521` (`epilod-core`: `voice_dsp::tests::strong_mode_suppresses_stationary_noise_deeper_than_balanced`)
- **Root-Cause Report:** `docs/qa/EPILOD_PR1_VOICE_DSP_CI_FAILURE_ROOT_CAUSE.md`
- **Independent Review:** `docs/qa/EPILOD_PR1_VOICE_DSP_FIX_INDEPENDENT_REVIEW.md`
- **Verdict:** **READY FOR ISOLATED CHECKPOINT**

---

## 1. Git State & Isolation Check

| Check | Value |
| --- | --- |
| Branch | `ai-bridge/setup` |
| HEAD | `f354daa7ba94b046b9a9a0df3763ff7b87e975dc` |
| Staged files | `0` |
| Unstaged modified files | `30` (`29` pre-existing unrelated files untouched + `crates/epilod-core/src/voice_dsp.rs`) |
| Untracked files (before this report) | `132` (`133` after adding this report) |
| Production DSP code modified | **No** (test-only change inside `mod tests`) |
| Commit / push / CI dispatch performed | **No** (awaiting explicit user approval) |

---

## 2. Optional Review Recommendation Evaluation

Reviewed recommendation from `docs/qa/EPILOD_PR1_VOICE_DSP_FIX_INDEPENDENT_REVIEW.md`:

```rust
assert_eq!(
    bal.dpdf_variant, str_d.dpdf_variant,
    "Balanced and Strong must compare the same neural model variant"
);
```

- **Decision:** **Added.**
- **Rationale:** Both `bal` and `str_d` are constructed identically via `VoiceDenoiser::new_aura()` and have their over-budget counters reset each frame so neither can downshift mid-test. Placing `assert_eq!(bal.dpdf_variant, str_d.dpdf_variant, ...)` immediately before the residual power assertion verifies both instances remained on the same variant whether that variant is `Some(DpdfNet8)` or `None`, with zero test-only APIs and zero production changes.

---

## 3. Exact Diff (`crates/epilod-core/src/voice_dsp.rs`)

Stat: `1 file changed, 12 insertions(+), 2 deletions(-)` (`index abc8bbd..a01aada`)

```diff
diff --git a/crates/epilod-core/src/voice_dsp.rs b/crates/epilod-core/src/voice_dsp.rs
index abc8bbd..a01aada 100644
--- a/crates/epilod-core/src/voice_dsp.rs
+++ b/crates/epilod-core/src/voice_dsp.rs
@@ -4256,6 +4256,12 @@ mod tests {
                 lp = lp * 0.80 + white * 0.20;
                 *s = lp * 0.06;
             }
+            // Keep both instances on the same neural model regardless of shared-runner CPU jitter
+            // so this deterministic comparison does not downshift mid-test to an unwarmed DPDFNet2.
+            bal.dpdf_avg_us = 0.0;
+            bal.dpdf_overbudget_streak = 0;
+            str_d.dpdf_avg_us = 0.0;
+            str_d.dpdf_overbudget_streak = 0;
             let _ = bal.process_10ms(NoiseSuppressionMode::Balanced, &nz, &mut out_b);
             let _ = str_d.process_10ms(NoiseSuppressionMode::Strong, &nz, &mut out_s);
             if i >= 50 {
@@ -4263,9 +4269,13 @@ mod tests {
                 pow_s += out_s.iter().map(|&x| (x as f64) * (x as f64)).sum::<f64>();
             }
         }
+        assert_eq!(
+            bal.dpdf_variant, str_d.dpdf_variant,
+            "Balanced and Strong must compare the same neural model variant"
+        );
         assert!(
-            pow_s < pow_b,
-            "Strong mode must leave lower residual stationary noise than Balanced: strong={pow_s:.6}, balanced={pow_b:.6}"
+            pow_b > 0.0 && pow_s < pow_b,
+            "Strong mode must leave lower residual stationary noise than Balanced: strong={pow_s:.3e}, balanced={pow_b:.3e}"
         );
     }
```

### Root-Cause Alignment
1. `process_10ms_with_budget` measures frame wall-clock time via `Instant::now()`; after `20` consecutive frames with `dpdf_avg_us > 6500.0`, it downshifts `dpdf_engine` to an un-warmed `DpdfNet2`. On contended `windows-latest` CI runners, `Strong` (`DpdfNet8` + `GTCRN`) can cross the budget while `Balanced` (`DpdfNet8` only) does not.
2. Resetting `dpdf_avg_us` and `dpdf_overbudget_streak` per frame inside the test has no DSP side effects — those fields are only read and written by the downshift gate.
3. The assertion now checks `pow_b > 0.0 && pow_s < pow_b` and formats residuals in scientific notation (`{pow_s:.3e}`, `{pow_b:.3e}`) instead of `{:.6}`, which previously rounded both sub-`1e-6` values (`~1.33e-9` and `~5.60e-10`) to `0.000000`.

---

## 4. Verification Results

- **Local toolchain:** `rustc 1.97.0 (2d8144b78 2026-07-07)`, `clippy 0.1.97 (2d8144b788 2026-07-07)`

| Verification Check | Result |
| --- | --- |
| Isolated test repeat 1 (`voice_dsp::tests::strong_mode_suppresses_stationary_noise_deeper_than_balanced --exact`) | **PASS** (`1.55s`) |
| Isolated test repeat 2 | **PASS** (`1.52s`) |
| Isolated test repeat 3 | **PASS** (`1.56s`) |
| Isolated test repeat 4 | **PASS** (`1.46s`) |
| Isolated test repeat 5 | **PASS** (`1.52s`) |
| `cargo test -p epilod-core --quiet` | **PASS** (`EXIT=0`, `319 passed, 0 failed, 0 ignored`: `318` unit + `1` doc/integration, `3.84s + 0.19s`) |
| `cargo fmt --all -- --check` | **PASS** (`EXIT=0`) |
| `cargo clippy -p epilod-core --all-targets -- -D warnings` | **PASS** (`EXIT=0`, `2.87s`) |
| `git -c core.whitespace=cr-at-eol diff --check -- crates/epilod-core/src/voice_dsp.rs` | **PASS** (`EXIT=0`) |

> **Toolchain & CI Note:** Local verification ran on `rustc 1.97.0`, whereas Windows CI runs `rustc 1.101.0`. PR #1 CI is **not** yet green — it remains blocked on the earlier Run `53075585521` failure until this checkpoint is explicitly approved, committed, pushed to `origin/ai-bridge/setup`, and verified by a fresh PR CI run.

---

## 5. Proposed Isolated Commit

- **File to stage (exact single path):** `crates/epilod-core/src/voice_dsp.rs`
- **Exclude:** All `29` pre-existing modified files and all untracked files (including QA reports).
- **Proposed commit subject:**

```text
test(core): stabilize strong_mode stationary noise test against CI CPU jitter
```

---

## 6. Final Verdict

**READY FOR ISOLATED CHECKPOINT**

No staging, commit, push, CI trigger, or PR merge was performed. Awaiting explicit user approval to create the isolated local commit.
