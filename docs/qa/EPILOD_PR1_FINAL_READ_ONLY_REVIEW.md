# Epilod Party — PR #1 Final Read-Only Review

**Date:** 2027-01-01  
**Mode:** Strictly read-only (zero edits, zero staging, zero commits, zero pushes, zero merges, zero PR/GitHub modifications)  
**PR:** https://github.com/ahmednazief/epilod-party/pull/1 (`#1`: *Epilod Party: complete CI, voice, streaming, security, and installer hardening*)  
**Final Verdict:** **`NOT READY — BLOCKING FINDINGS`** *(PR-specific `pull_request` CI Run `53075585521` finished with **`conclusion: failure`** in Step 10 `cargo test --workspace`, skipping Steps 11–12 — do **not** merge until resolved/green)*

---

## 1. Exact PR State & SHA Verification

| Field | Value |
| --- | --- |
| State | **`OPEN`** (`isDraft: false`, `mergedAt: null`) |
| Base Branch / SHA | `main` @ **`7046ce4057c33e120e3ac0d9f8718fdaea7839c3`** |
| Head Branch / SHA | `ai-bridge/setup` @ **`f354daa7ba94b046b9a9a0df3763ff7b87e975dc`** *(exact match to expected)* |
| New commits after expected SHA? | **No (`0`)** |
| Mergeable / Status | **`MERGEABLE`** / `UNSTABLE` *(CI Run `53075585521` `failure`)* |
| Merge Conflicts | **None (`0`)** (`git merge-tree --write-tree` verified exit `0`) |
| PR Reviews / `reviewDecision` | `[]` (none) / `""` |
| PR Comments / Review Threads | `0` issue comments, `0` inline review comments, `0` unresolved threads |

---

## 2. CI Run `53075585521` Final Status (`pull_request`, Job `164353067440`)

- **URL:** https://github.com/ahmednazief/epilod-party/actions/runs/53075585521
- **Head SHA:** `f354daa7ba94b046b9a9a0df3763ff7b87e975dc` *(exact match)*
- **Overall Status / Conclusion:** **`completed` / `failure`** *(Attempt `1`, `24m 39s`)*

| Step # | Check | Status | Duration |
| --- | --- | --- | ---: |
| 1–5 | Setup job / Checkout / Node 22 / Rust MSVC / Cargo cache | **`PASS`** | `36s` |
| 6 | Vite production build (`npm ci && npm audit && npm run build`) | **`PASS`** | `48s` |
| 7 | Node UX, bundle, and reliability tests (`npm test`) | **`PASS`** | `23s` |
| 8 | Cloudflare Worker Vitest tests | **`PASS`** | `121s` |
| 9 | Rust formatting (`cargo fmt --all -- --check`) | **`PASS`** | `3s` |
| 10 | Full Rust workspace tests (`cargo test --workspace`) | **`FAIL`** | `20m 43s` |
| 11 | Clippy with warnings denied (`cargo clippy --all-targets -- -D warnings`) | **`NOT TESTABLE` (`skipped`)** | — |
| 12 | Release compilation (`src-tauri` & `src-installer` `cargo check --release`) | **`NOT TESTABLE` (`skipped`)** | — |

### Exact Step 10 Failure Evidence

```text
test voice_dsp::tests::strong_mode_suppresses_stationary_noise_deeper_than_balanced ... FAILED

thread 'voice_dsp::tests::strong_mode_suppresses_stationary_noise_deeper_than_balanced' (8648) panicked at crates\epilod-core\src\voice_dsp.rs:4266:9:
Strong mode must leave lower residual stationary noise than Balanced: strong=0.000000, balanced=0.000000

test result: FAILED. 317 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 11.69s
error: test failed, to rerun pass `-p epilod-core --lib`
```

- **Classification:** **Non-deterministic / edge-case test failure in `epilod-core::voice_dsp`** (strict `<` assertion `assert!(pow_s < pow_b)` fails when both `pow_s` and `pow_b` evaluate to `0.000000`).
- **Not a regression from recent BL-01 commits:** `f354daa` passed this exact test in `workflow_dispatch` Run **`53070607087`** (`14m 23s`, `0` failures) as well as locally (`319/319` passed). None of the recent BL-01 commits touched `strong_mode_suppresses_stationary_noise_deeper_than_balanced` or `VoiceDenoiser::new_aura()`.
- *(Prior `workflow_dispatch` Run **`53070607087`** on the exact same SHA `f354daa7ba94b046b9a9a0df3763ff7b87e975dc` passed **100%** including Steps 10–12 on `rustc 1.101.0`, but PR #1's own required check `53075585521` failed and must be green before merging.)*

---

## 3. Independent Code Review Findings (P0–P3)

| Severity | Finding | Location | Status / Notes |
| :---: | --- | --- | --- |
| **P0** | None | — | Zero P0 findings identified. |
| **P1** | PR-specific CI Run `53075585521` failed at Step 10 (`strong=0.000000, balanced=0.000000`) | `crates/epilod-core/src/voice_dsp.rs:4266` | Blocking PR check until rerun/investigated (skipped Steps 11–12). |
| **P2** | TURN credential rotation (`H14`) & optional Workers Observability check | Production Cloudflare ops (`BL-02`) | Worker `1702980f` deployed & healthy; rotate TURN credentials as post-deploy ops follow-up. |
| **P2** | Google PKCE restore path not separately mocked; no automatic OAuth binding TTL / per-device revocation | `server/epilod-sync/test/oauth.test.js`, `src/index.js` | Non-blocking; Discord PKCE restore & escrow disclosure are verified. |
| **P2** | Deferred live GUI `CoreUpdate.exe --relaunch` & external 2-device cross-NAT/WAN + mixed-GPU validation | `BL-03` | Cannot run until `v0.6.5+` release / second device. |
| **P3** | Main-app single-instance mutex absent (installer has `SingleInstanceGuard`) | `src-tauri/src/lib.rs` | Non-blocking defense-in-depth hardening. |
| **P3** | Historical QA file present in branch diff | `docs/qa/PLAYBACK_SYNC_AUDIT_REPORT.md` | Non-blocking; zero of the `129` local untracked QA reports are in PR #1. |
| **P3** | Minor UI literal fallbacks (`"0.1.5"`/`"0.1.0"`) when `updateStatus` is undefined | `src/components/SettingsModal.tsx:3226,3271,3434,4032` | Non-blocking polish. |

### Security, Scope & Subsystem Review Summary
- **Secrets / artifacts:** `0` secret matches, `0` `.env`/keys/build artifacts in `origin/main..origin/ai-bridge/setup`.
- **OAuth recovery:** `sanitizeOAuthVaultKey` (`server/epilod-sync/src/index.js:205-210`), Passphrase mode client-only key handling, EN/AR escrow disclosure, and DO isolation (`oauth:${provider}:${subject}`) verified.
- **Worker / DO persistence:** `shouldPersistRttAttachment` (`server/epilod-sync/src/room.js:25-42`, `1159-1171`, `1512-1534`) properly throttles attachment writes with `20ms` delta + `15_000ms` cooldown; no new DO/D1 migrations.
- **Voice / TURN / Streaming:** `voiceTransportLabel()` (`PartyLoungeShared.tsx`), `O8-C` epoch-aware `get_fresh_cached_init`, `O15` CUDA fallback, `O14` audio bitrate parser, and `O16a`/`O16b` (AV1 dormant) all verified intact with zero regressions.
- **Windows installer / updater:** Ed25519 + SHA-256 + SFX version + WinVerifyTrust Authenticode + `SEC-004` `FILE_SHARE_READ` lock + `.epilod-backup` transactional rollback verified.
- **Unrelated local files:** All `29` unstaged modified files and all untracked QA reports remain outside PR #1.

---

## 4. Local Git Working-Tree Verification

- Branch: `ai-bridge/setup`
- `HEAD`: `f354daa7ba94b046b9a9a0df3763ff7b87e975dc` (unchanged)
- `staged=0`
- `unstaged=29` (zero application files modified by this review)
- `untracked=129` prior + this report (`130`)

---

## 5. Final Verdict

**`NOT READY — BLOCKING FINDINGS`** — PR #1 has zero code merge conflicts, zero secret leaks, and zero review threads, **but PR-specific CI Run `53075585521` failed in Step 10** (`voice_dsp::tests::strong_mode_suppresses_stationary_noise_deeper_than_balanced`: `strong=0.000000, balanced=0.000000`), skipping Steps 11–12. **Do not merge yet.** Investigate why `process_10ms` returned zero power for both modes in that run (or rerun failed jobs of `53075585521` once diagnosed) so PR #1's own check is green.
