# BL-01 — GitHub Actions CI Failure Root Cause (`Run 53048770868`)

**Date:** 2027-01-01  
**Mode:** Strictly read-only (zero source/test edits, zero Git mutations, zero workflow reruns)  
**Repository:** `ahmednazief/epilod-party`  
**Branch:** `ai-bridge/setup`  
**Exact Tested SHA:** `68277e68268075c76ae86e61aaf16944d0c8593d`  
**Event:** `workflow_dispatch`  
**Run ID / URL:** `53048770868` — https://github.com/ahmednazief/epilod-party/actions/runs/53048770868  
**Job:** `Windows MSVC Build & Test` (`164265776136`, conclusion: `failure`)  
**Final Verdict:** **`ROOT CAUSE IDENTIFIED`**

---

## 1. Exact Run & Failure Summary

- **Passed steps (1–6):** `Set up job`, `Checkout repository`, `Setup Node.js 22`, `Setup Rust stable (MSVC)`, `Cache Cargo dependencies`, `Install frontend dependencies & build Vite bundle` (`npm ci`, `npm audit`, `npm run build`).
- **Failed step (7):** `Run Node UX, bundle & reliability tests` (`npm test` → `290` tests, **`288` passed, `2` failed**, exit code `1`).
- **Both failing tests are in `tests/roomBackdrop.test.ts`:**
  1. `not ok 188` (`tests/roomBackdrop.test.ts:467`):
     - `AssertionError: Space/KeyK must not dismiss Pre-Play Lounge when host-only locked`
  2. `not ok 192` (`tests/roomBackdrop.test.ts:662`):
     - `AssertionError: WatchRoom must not clear streamBackdropUrls while lobbyStagePresence is exiting`

---

## 2. Exact Root Cause: CRLF vs. LF Line-Ending Mismatch on `windows-latest`

**This is NOT a BL-01 regression.** Commit `68277e6` modified only 17 `.rs` files and zero `.ts`/`.tsx` files.

### Evidence

1. **Hardcoded `\n` substring assertions in `tests/roomBackdrop.test.ts`:**
   - Line `468`:
     ```ts
     shortcutsSrc.includes("if (!ctrlLock.lockedForLocalUser) {\n          onDismissPrePlayLounge?.();")
     ```
   - Line `663`:
     ```ts
     watchRoomSrc.includes("if (lobbyStagePresence.exiting) {\n        return;\n      }")
     ```
   - *(Line `677` also contains a hardcoded `\n` assertion: `"!miniMode && !lobbyStageActive && (\n        <EpisodeTitleCard"`.)*
2. **Why it passes locally:**
   - Local `.git/config` sets **`core.autocrlf=false`** (overriding system `core.autocrlf=true`).
   - `git ls-files --eol -- src/components/WatchRoom.tsx tests/roomBackdrop.test.ts` reports **`i/lf w/lf`**.
   - Local run of `node --test tests/roomBackdrop.test.ts` passes **`11/11`**.
3. **Why it fails on GitHub Actions `windows-latest`:**
   - `actions/checkout@v4` on `windows-latest` uses the runner's default `core.autocrlf=true`, converting LF in the repository into **CRLF (`\r\n`)** in the working tree.
   - Raw `.includes("...\n...")` checks without `.replace(/\r\n/g, "\n")` therefore fail deterministically on every `windows-latest` CI run.

---

## 3. Classification & Warning Check

- **Classification:** **Pre-existing test/CI environment issue** (CRLF line-ending sensitivity in `tests/roomBackdrop.test.ts`, completely unrelated to BL-01).
- **Warnings in CI log:** Zero Node.js `DeprecationWarning` / `DEP0*` lines appeared in the failed-step log. The only warning present is an unrelated esbuild stub warning (`Import "flushSync" will always be undefined because there is no matching export in "react-stub:react-dom"`).

---

## 4. Skipped CI Steps Still Requiring Execution

Once `tests/roomBackdrop.test.ts` is fixed and pushed, these skipped steps in `windows-ci.yml` must execute to complete remote BL-01 verification:

1. Step 8: `Run Cloudflare Worker Vitest tests`
2. Step 9: `Check Rust formatting` (`cargo fmt --all -- --check`)
3. Step 10: `Run workspace tests (including Windows-only modules)` (`cargo test --workspace`)
4. Step 11: `Run Clippy across all Windows targets` (`cargo clippy --all-targets -- -D warnings`)
5. Step 12: `Verify release compilation of Tauri Windows app & custom installer`

---

## 5. Recommended Minimal Fix (Not Applied)

Normalize line endings when reading source files inside `tests/roomBackdrop.test.ts`:

```ts
const readNorm = (relPath: string) =>
  fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8").replace(/\r\n/g, "\n");
```

Use `readNorm(...)` for `shortcutsSrc` (`line 459`), `watchRoomSrc` (`lines 478, 658`), and any other multi-line `.includes("\n")` source assertions in `tests/roomBackdrop.test.ts`.

### Validation Plan After Fix
1. Run `node --test tests/roomBackdrop.test.ts` locally (expect `11/11` pass).
2. Test against simulated CRLF copy or push the 1-file fix to `ai-bridge/setup` and dispatch `windows-ci.yml`.
3. Confirm steps 7–12 all finish with `success`.

---

## 6. Final Verdict

**`ROOT CAUSE IDENTIFIED`** *(pre-existing CRLF/LF test assertion issue in `tests/roomBackdrop.test.ts`; zero BL-01 regression; no edits or Git mutations performed).*
