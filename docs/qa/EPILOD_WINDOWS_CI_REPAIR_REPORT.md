# Epilod Party — Windows CI Repair Report (Phase 1)

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa` (unchanged; nothing staged or committed)
**Verdict:** **`PASS`** — invalid `--features aec` removed and missing automated test suites integrated into CI & local verification.

---

## 1. Root Cause
1. **P1 — Invalid Cargo feature flag:** `.github/workflows/windows-ci.yml:55` executed `cargo check --manifest-path src-tauri/Cargo.toml --release --features aec`, but `src-tauri/Cargo.toml:11-17` defines only `custom-protocol` and `require-signed-updates`. WebRTC AEC3 is compiled unconditionally; there is no `aec` feature.
2. **P2 — Missing frontend library tests (`src/lib/*.test.mjs`):** Both `.github/workflows/windows-ci.yml:41` and `scripts/windows-verify.ps1:34` ran only `node --test tests/*.test.ts`, skipping all 11 `src/lib/*.test.mjs` suites (75 tests), even though root `package.json:12` already defines `"test": "node --test tests/*.test.ts && node --test src/lib/*.test.mjs"`.
3. **P2 — Missing Cloudflare Worker Vitest tests:** `.github/workflows/windows-ci.yml` never installed dependencies or ran `npm --prefix server/epilod-sync test` (114 tests across 9 files), even though `server/epilod-sync/package-lock.json` and `"test": "vitest run"` are present.

---

## 2. Exact Changes Made

### `.github/workflows/windows-ci.yml` (`+6 / -2`)
- Replaced `node --test tests/*.test.ts` with `npm test` (reusing root `package.json:12`, no duplicate execution).
- Added step `Run Cloudflare Worker Vitest tests`:
  ```yaml
      - name: Run Cloudflare Worker Vitest tests
        run: |
          npm --prefix server/epilod-sync ci
          npm --prefix server/epilod-sync test
  ```
- Deleted the invalid `cargo check --manifest-path src-tauri/Cargo.toml --release --features aec` line, preserving both valid release checks (`src-tauri/Cargo.toml` and `src-installer/Cargo.toml`).

### `scripts/windows-verify.ps1` (`+2 / -2`)
- Replaced `node --test tests/*.test.ts` with `npm test` (preserving the existing `$LASTEXITCODE` check and script conventions).

No application source code, dependencies, lockfiles, tests, or unrelated files were modified.

---

## 3. Validation Results

| Check / Suite | Command | Result | Notes |
| --- | --- | --- | --- |
| Frontend + lib tests | `npm test` | **PASS** (`RC=0`) | `tests/*.test.ts`: **287 passed, 0 failed, 0 skipped** (`8.30s`); `src/lib/*.test.mjs`: **75 passed, 0 failed, 0 skipped** (`0.81s`); total **362/362** |
| Cloudflare Worker Vitest | `npm --prefix server/epilod-sync test` | **PASS** (`RC=0`) | **9/9 test files, 114/114 tests passed** (`13.00s`). *(Note: `npm ci` was not re-run locally because `server/epilod-sync/node_modules` is already installed; `package-lock.json` exists for CI.)* |
| Tauri release check | `cargo check --manifest-path src-tauri/Cargo.toml --release` | **PASS** (`RC=0`, `44.87s`) | 4 pre-existing unrelated `dead_code` lib warnings only (`HostBufferHoldEvent::{ManualPause, AutoRecover}`, `can_start_av1_smart_remux`, `bound_upload_probe_acked_bytes`, `BlockNackTracker::clear`) |
| Installer release check | `cargo check --manifest-path src-installer/Cargo.toml --release` | **PASS** (`RC=0`, `3.66s`) | 0 warnings |
| PowerShell AST syntax | `[System.Management.Automation.Language.Parser]::ParseFile(...)` | **PASS** (`PS1_SYNTAX=OK`) | `scripts/windows-verify.ps1` |
| YAML syntax | `yaml.safe_load('.github/workflows/windows-ci.yml')` | **PASS** (`YAML_SYNTAX=OK`) | `.github/workflows/windows-ci.yml` |
| Whitespace check | `git -c core.whitespace=cr-at-eol diff --check -- .github/workflows/windows-ci.yml scripts/windows-verify.ps1` | **PASS** (`RC=0`) | Clean |

### Tests Not Run In This Phase
- `npm --prefix server/epilod-sync ci`: skipped locally to avoid mutating existing `node_modules` (CI uses it against the committed `server/epilod-sync/package-lock.json`).
- Full `cargo test --workspace` / `cargo clippy` / `npm run build` / `scripts/windows-verify.ps1` end-to-end installer build: not run in this narrowly scoped CI-config repair phase.

---

## 4. Final Git State
- **Branch:** `ai-bridge/setup`
- **HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa`
- **Staged:** `0` (nothing staged or committed)
- **Modified in this phase (2):** `.github/workflows/windows-ci.yml`, `scripts/windows-verify.ps1`
- **Prior unstaged tracked files:** all `36` preserved untouched (total unstaged now `38`)
- **Untracked:** `80` prior + this report (`81` total)
- No commit, push, deploy, secret change, stash, reset, or clean performed.
