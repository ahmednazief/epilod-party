# PR #1 — Independent Review of `voice_dsp` CI Test Fix

**Date:** 2027-01-01  
**Mode:** Strictly read-only (zero edits, zero staging, zero commits, zero pushes, zero CI triggers)  
**Repository:** `ahmednazief/epilod-party`  
**Branch:** `ai-bridge/setup`  
**HEAD:** `f354daa7ba94b046b9a9a0df3763ff7b87e975dc`  
**Related Failed CI Run:** `53075585521`  
**Files Reviewed:**
- `crates/epilod-core/src/voice_dsp.rs` (`+8 / -2` lines, test-only)
- `docs/qa/EPILOD_PR1_VOICE_DSP_CI_FAILURE_ROOT_CAUSE.md`

**Final Verdict:** **`PASS WITH RECOMMENDATIONS`**

---

## 1. Independent Verification of Root Cause

Confirmed directly in `crates/epilod-core/src/voice_dsp.rs`:
- `process_10ms_with_budget` (`lines 1158-1175, 1210-1219`) measures real wall-clock `t0.elapsed()` on every frame.
- When `self.dpdf_variant == Some(DpdfModelVariant::DpdfNet8)` and `self.dpdf_avg_us > 6500.0` for `20` consecutive frames (`dpdf_overbudget_streak >= 20`), it sets `downshift_to_dpdf2 = true` and replaces `self.dpdf_engine` with a brand-new, un-warmed `DpdfNet2` session (`self.dpdf_cpu_throttled = true`).
- In `strong_mode_suppresses_stationary_noise_deeper_than_balanced`:
  - `bal` (`Balanced`) runs `DpdfNet8` only.
  - `str_d` (`Strong`) runs `DpdfNet8` **plus** `GTCRN` dereverb (`voice_dsp.rs:1138-1146`).
  - Under shared `windows-latest` CI CPU contention, `str_d` is materially more likely than `bal` to exceed `6500 us` and downshift mid-test.
- **Formatting verification:** Measured local residuals (`pow_b = 1.328764e-9`, `pow_s = 5.598343e-10`) are both `< 1e-6`, so `{:.6}` **always** prints `0.000000` / `0.000000`.

### Honest Evidence Note
- Because CI Run `53075585521` did not log `bal.dpdf_variant` / `str_d.dpdf_variant` or scientific-notation powers, we **cannot** retrospectively rule out a sub-`1e-9` FP/scheduling difference on `windows-latest` — however, eliminating the wall-clock `DpdfNet8 → DpdfNet2` downshift inside the test **and** printing `{:.3e}` directly addresses both the primary nondeterminism and the diagnostic blind spot.

---

## 2. Critical Review of the Test-Only Fix

| Review Question | Assessment | Evidence |
| --- | --- | --- |
| 1. Correctly isolates stationary-noise quality comparison? | **Yes** | Keeps both `bal` and `str_d` on the exact same `DpdfNet8` model throughout all 100 frames. |
| 2. Bypasses behavior the test intended to validate? | **No** | The test name and contract compare `Strong` vs `Balanced` stationary-noise suppression. CPU-budget fallback is a separate behavior. |
| 3. Could it mask a genuine production DSP regression? | **No** | Zero production code changed; `dpdf_avg_us` / `dpdf_overbudget_streak` are **only** used in the `6500 us` / 20-frame downshift gate (`lines 1161-1173`, `1217`). |
| 4. Is `pow_b > 0.0 && pow_s < pow_b` sufficiently robust? | **Yes (with minor note)** | Strictly stronger than the original `pow_s < pow_b` (now also catches a genuinely muted/zeroed `Balanced` output). Note: because both residuals are `~1e-9` (`< -132 dBFS`), scientific notation `{pow_s:.3e}` / `{pow_b:.3e}` ensures any future failure reports meaningful digits. |
| 5. Any side effects from resetting those fields every frame? | **None** | Verified via repo-wide search in `voice_dsp.rs`: zero reads/writes of `dpdf_avg_us` or `dpdf_overbudget_streak` outside lines `779-780`, `919-920`, `1161-1173`, `1217`, and the 4 new test lines `4261-4264`. |

---

## 3. Smallest Viable Alternative (Optional Future Improvement — Not Implemented)

- The current 4-line per-frame reset is **completely safe and minimal** for PR #1.
- As an optional follow-up, a `#[cfg(test)]` field/option (or adding `assert_eq!(bal.dpdf_variant, str_d.dpdf_variant)`) would avoid relying on per-frame field mutation inside the loop and make the invariant self-documenting.

---

## 4. Scope, Evidence & Git State Verification

- **Production DSP changed?** **No** (`git diff` is exclusively inside `mod tests` of `crates/epilod-core/src/voice_dsp.rs`).
- **Pre-existing unrelated changes untouched?** **Yes** (`29` prior unstaged files + `voice_dsp.rs` = `30` unstaged).
- **Local vs PR CI accurately distinguished in root-cause report?** **Yes** (explicitly states PR #1 CI is not yet green).
- **Exact Git state:**
  - Branch: `ai-bridge/setup`
  - `HEAD`: `f354daa7ba94b046b9a9a0df3763ff7b87e975dc`
  - `staged=0`
  - `unstaged=30` (`29` prior unrelated + `crates/epilod-core/src/voice_dsp.rs`)
  - `untracked=131` prior + this review (`132`)

---

## 5. Final Verdict

**`PASS WITH RECOMMENDATIONS`** — Safe to checkpoint, push to `ai-bridge/setup`, and re-verify PR #1 CI.
