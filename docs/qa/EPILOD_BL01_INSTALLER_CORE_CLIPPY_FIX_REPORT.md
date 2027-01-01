# BL-01 — `epilod-installer-core` Rust `1.101.0` Clippy Fix Report

**Date:** 2027-01-01  
**Repository:** `ahmednazief/epilod-party`  
**Branch:** `ai-bridge/setup`  
**HEAD:** `b8589886b86e03d43b69aff64ab73b836bfc7a9e`  
**Source CI Evidence:** Run `53055694227`, Attempt 2 (`https://github.com/ahmednazief/epilod-party/actions/runs/53055694227`)  
**Status:** **`IMPLEMENTED & LOCALLY VALIDATED (AWAITING REVIEW BEFORE COMMIT/PUSH; RUST 1.101.0 VERIFICATION REQUIRES CI)`**

---

## 1. Exact Diagnostic & Fix

- **File:** `crates/epilod-installer-core/src/plan.rs:540:5` (`is_unsafe_system_or_root_path`)
- **Diagnostic (`Rust 1.101.0`):** `clippy::needless_bool` (`this if guard returns a bool literal and is followed by another`)
- **Pre-existing modifications on `plan.rs`:** None (`PLAN_DIRTY=0`).
- **Lint suppressions added:** None (`0`).

```diff
diff --git a/crates/epilod-installer-core/src/plan.rs b/crates/epilod-installer-core/src/plan.rs
index 60709df..e139b03 100644
--- a/crates/epilod-installer-core/src/plan.rs
+++ b/crates/epilod-installer-core/src/plan.rs
@@ -537,11 +537,7 @@ fn is_unsafe_system_or_root_path(normalized: &str) -> bool {
     }
 
     // Reject installing directly into bare AppData\Local without an app subfolder
-    if lower.ends_with(r"\appdata\local") || lower.ends_with(r"\appdata\roaming") {
-        return true;
-    }
-
-    false
+    lower.ends_with(r"\appdata\local") || lower.ends_with(r"\appdata\roaming")
 }
```

- **Semantic equivalence:** Identical boolean expression, exact same `lower.ends_with(...)` checks, case handling, and ordering. No other lines or files modified.

---

## 2. Validation Results & Toolchain Limitation

- **Local Rust toolchain:** `rustc 1.97.0 (2d8144b78 2026-07-07)` (`stable-x86_64-pc-windows-msvc`).
- **Limitation:** Rust `1.101.0` is **not** installed locally, so passing Clippy on `1.97.0` does **not** prove full Rust `1.101.0` compatibility (including downstream `epilod-setup` and `epilod-party`). A follow-up GitHub Actions run after checkpointing and pushing is required to confirm Step 11 & Step 12 pass.

| Command | Exit Code | Result |
| --- | ---: | --- |
| `cargo fmt --all -- --check` | **`0`** | **PASS** |
| `cargo clippy --all-targets -- -D warnings` *(local `rustc 1.97.0`)* | **`0`** | **PASS** (`7.42s`, 0 warnings, 0 errors) |
| `cargo test -p epilod-installer-core --quiet` | **`0`** | **`32 passed, 0 failed, 0 ignored`** (`0.74s`) |
| `git -c core.whitespace=cr-at-eol diff --check -- crates/epilod-installer-core/src/plan.rs` | **`0`** | **PASS** |

---

## 3. Git State Preservation

- Branch: `ai-bridge/setup`
- `HEAD`: `b8589886b86e03d43b69aff64ab73b836bfc7a9e`
- `staged=0`
- `unstaged=30` (`29` prior unrelated files + `crates/epilod-installer-core/src/plan.rs`)
- `untracked=122` prior + this report (`123`)
- Stopped before staging, committing, pushing, or dispatching CI.
