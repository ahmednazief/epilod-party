# Epilod Party — Master Project Closure Re-Audit (Full Application)

**Date:** 2027-01-01 *(updated post-BL-01 remote CI closure)*
**Repository Version (lockstep):** `0.6.4` (`package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `crates/epilod-core/Cargo.toml`, `crates/epilod-installer-core/Cargo.toml`, `src-installer/Cargo.toml`)
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `f354daa7ba94b046b9a9a0df3763ff7b87e975dc` *(pushed to `origin/ai-bridge/setup`)*
**Audit Mode:** **STRICT READ-ONLY** (zero source, test, config, or Git mutations; zero secrets exposed)

---

## 1. Executive Release Readiness Verdict

> **Overall Release Candidate Verdict: `CONDITIONALLY READY FOR RELEASE CANDIDATE`** *(updated 2027-01-01 after **BL-01** passed 100% of remote Windows CI gates on Rust `1.101.0` — see `EPILOD_BL01_FINAL_CI_VERIFICATION_REPORT.md` & `EPILOD_BL03_CLOSURE_RECONCILIATION.md`)*

Core application quality, automated tests, and remote Windows CI are now **all green** on `origin/ai-bridge/setup` @ `f354daa7ba94b046b9a9a0df3763ff7b87e975dc` (**Run `53070607087`**, Attempt `1`, `20m 59s`, **`0` errors, `0` warnings**).

### Original Blocker Status
1. **`BL-01` (P1 — Deterministic CI Gate Failure):** **`CLOSED`** — Pushed and verified green on GitHub Actions **Run `53070607087`** (`rustc 1.101.0 (4fe83d837 2026-12-22)`). Vite build, `npm test`, Worker Vitest, `cargo fmt --all -- --check`, `cargo test --workspace`, `cargo clippy --all-targets -- -D warnings` (**`18/18` diagnostics resolved, `0` warnings, `0` suppressions**), and `src-tauri`/`src-installer` release `cargo check` all passed.
2. **`BL-02` (P1-Ops — Backend Deployment & Credential Rotation):** **`CLOSED WITH OPERATIONAL GAPS`** — clean-`HEAD` `efba96d` deployed to production Worker `epilod-sync` as version **`1702980f-fe44-4e60-903d-59232416f6c7`** (`100%` traffic; `/health` `200`, `/oauth/config` `200`, `/diag/admin/summary` `503` fail-closed, rollback `88fa8b00` retained). Post-deploy TURN credential rotation (`H14`) and optional Cloudflare Observability UI log check remain ops follow-ups.
3. **`BL-03` (P1-QA — Native Windows & External Validation):** **`CLOSED WITH LIMITATIONS` (single-PC)** — `WM_CLOSE` clean exit (`522ms`, 7/7 WebView2 cleanup, 0 orphans), relaunch as `PID 348244` with TCP `443` reconnect, byte-for-byte DPAPI/device-ID persistence, and full `v0.6.4` updater readiness/patch eligibility (6/6 `.epcw` weights) passed. Visual DOM check is `NOT TESTABLE` headlessly; live GUI `CoreUpdate.exe --relaunch` is **`DEFERRED`** until a signed release `> 0.6.4` is published; 2-device cross-NAT/WAN & mixed-GPU validation remains **external**.

## BL-01 FINAL CLOSURE EVIDENCE

- **Verified SHA:** `f354daa7ba94b046b9a9a0df3763ff7b87e975dc` (local & `origin/ai-bridge/setup`)
- **Commit chain closing BL-01:**
  - `68277e6` — `chore(ci): checkpoint Rust formatting and Clippy remediation` (17 `.rs` files)
  - `de1340c` — `test(ci): normalize CRLF line endings in roomBackdrop source assertions` (`tests/roomBackdrop.test.ts` Group A only)
  - `9ea5c01` — `test(worker): prevent Miniflare Vitest timeouts on Windows CI` (3 files)
  - `b858988` — `fix(core): resolve Rust 1.101 Clippy lints` (5 diagnostics, 4 files)
  - `573a044` — `fix(installer): resolve needless_bool Clippy lint` (`plan.rs`)
  - `f354daa` — `fix(ci): resolve remaining Rust 1.101 Clippy lints` (12 diagnostics, 7 files)
- **GitHub Actions Run:** **`53070607087`** — https://github.com/ahmednazief/epilod-party/actions/runs/53070607087 (`workflow_dispatch`, Attempt `1`, `20m 59s`, `success`)
- **Rust Toolchain:** `rustc 1.101.0 (4fe83d837 2026-12-22)` (`stable-x86_64-pc-windows-msvc`)
- **Gates Passed:** Vite build (`27s`), `npm test` (`18s`), Worker Vitest (`93s`), `cargo fmt --all -- --check` (`2s`), `cargo test --workspace` (`14m 23s`), `cargo clippy --all-targets -- -D warnings` (`61s`, **`18/18` resolved, `0` errors, `0` warnings**), `src-tauri` release `cargo check` (`1m 34s`), `src-installer` release `cargo check` (`34.34s`).
- **Important distinction:** CI runs `cargo check --release` for `src-tauri` and `src-installer`; it does **not** build/sign the packaged Windows installer binaries (`Setup.exe` / `CoreUpdate.exe`). Full installer packaging remains part of the release process (`release-update`).

### Independent Dimension Verdicts

| Dimension | Verdict | Evidence Basis |
| --- | --- | --- |
| 1. Code completeness | **READY** *(core product)* | All core streaming, voice/TURN, sync, friends/DM, OAuth recovery, installer/updater features implemented and checkpointed; paid licensing/billing is explicitly **absent** (cosmetic badges only) |
| 2. Automated test readiness | **READY (`BL-01 CLOSED`)** | Remote CI **Run `53070607087`** passed 100% on `rustc 1.101.0` (`npm test`, Worker Vitest, `cargo fmt`, `cargo test --workspace`, `cargo clippy -D warnings` `0` warnings, release `cargo check`) |
| 3. Security readiness | **CONDITIONALLY READY** | Source-level P0–P3 & OAuth hardening verified; Worker `1702980f` deployed; post-deploy TURN credential rotation (`H14`) and optional Workers Observability UI check remain ops follow-ups |
| 4. Functional readiness | **READY (Single-PC)** | Clean-HEAD builds, `tsc`, and all live loopback `stream_e2e` + RoomDO + Voice/TURN actor tests pass |
| 5. Windows distribution readiness | **CONDITIONALLY READY** | `epilod-installer-core` `32/32` PASS, CI release `cargo check` PASS, single-PC `v0.6.4` close/relaunch & updater readiness PASS; full installer binary packaging (`Setup.exe`/`CoreUpdate.exe`) & live GUI `CoreUpdate.exe --relaunch` execute at `v0.6.5+` release |
| 6. Real-world network readiness | **EXTERNAL VALIDATION PENDING** | Zero real multi-device LAN, WAN/CGNAT, mixed-GPU, or physical headset hotplug runs |
| 7. Product scope readiness | **READY (Free/Cosmetic)** | Free watch-party scope complete; paid membership/subscriptions/entitlements are 0% implemented (`OUT OF SCOPE` unless planned) |
| 8. Overall Release Candidate readiness | **`CONDITIONALLY READY FOR RELEASE CANDIDATE`** | `BL-01` **CLOSED**, `BL-02` deployed (`CLOSED WITH OPS GAPS`), `BL-03` single-PC closed (`CLOSED WITH LIMITATIONS`) |

---

## 2. Verified Git Baseline & Five-Commit Checkpoint Audit

- **Branch:** `ai-bridge/setup`
- **HEAD:** `efba96d997fc88425e632cf624875af3ce8592ac`
- **Staged:** `0`
- **Unstaged tracked files:** `29` (pre-existing unrelated frontend/backend/ratings/badges/admin UI work; **0** diff on streaming, CI, RoomPanel, OAuth UI, or Worker room/index)
- **Untracked files:** `90` prior — **100% `docs/qa/*.md` reports** (0 untracked source/test files)

### Ancestry Verification of the 5 Recent Checkpoints (All Verified Intact)

| # | Hash | Subject | Scope Verified | Clean-HEAD Verified? |
| --- | --- | --- | --- | :---: |
| 1 | `38c059b` | `ci: remove invalid aec feature and run full test suites` | `.github/workflows/windows-ci.yml`, `scripts/windows-verify.ps1` | Yes |
| 2 | `78fcad5` | `fix(voice): display TURN Relay label via shared helper` | `PartyLoungeShared.tsx` (`+2` hunk only), `RoomPanel.tsx`, `tests/voiceTransportLabel.test.ts` | Yes |
| 3 | `b0fd839` | `fix(worker): persist rttMs across DO hibernation with 15s cooldown` | `server/epilod-sync/src/room.js`, `test/room.test.js` | Yes |
| 4 | `ac77a8f` | `feat(oauth): add validated auto vaultKey escrow and security tests` | `server/epilod-sync/src/index.js`, `test/oauth.test.js` | Yes |
| 5 | `efba96d` | `feat(oauth): add auto vault recovery UI, guide, disclosure, and PKCE tests` | `AppIcons.tsx` (`+146` isolated hunk only), `DiscordRecoveryGuide.tsx`, `oauthRecovery.ts`, `SettingsModal.tsx`, `DiscordLinkPromptToast.tsx`, `tests/oauthRecovery.test.ts`, `server/epilod-sync/test/oauth.test.js` | Yes |

### Cross-System Regression & Clean-HEAD Verification (`git archive HEAD` in `%TEMP%`)
Extracted a pristine copy of `HEAD` (`efba96d`) into `%TEMP%` (zero uncommitted files, zero `.git` mutation) and executed the real build and test pipelines:
- `npm run build` (`tsc --noEmit && vite build && installer:build`): **`RC=0`**
- `npm test` (post-build): **`tests/*.test.ts` 290/290 + `src/lib/*.test.mjs` 75/75 = 365/365 PASS (`RC=0`)**
- `server/epilod-sync` Vitest: **9/9 files, 118/118 PASS (`RC=0`)**
- **Conclusion:** Zero cross-system regressions, zero circular imports, zero broken IPC contracts, and **zero hidden dependencies** on any of the 29 remaining unstaged files. *(The 1 extra Node test `291` vs `290` and 1 extra Worker test `119` vs `118` in the working tree belong strictly to the unrelated unstaged `ratings.test.ts`/`admin.test.js` work.)*

---

## 3. Reassessment of Previous Critical Findings

| Previous Finding | Prior Status | Re-Audit Status | Verification Evidence |
| --- | --- | --- | --- |
| **P1 — Broken Windows CI `--features aec` + missing JS/Worker test suites** | OPEN | **FIXED AND VERIFIED** (`38c059b`) | Invalid flag removed; CI runs `npm test` + `server/epilod-sync` Vitest; `windows-verify.ps1` runs `npm test` |
| **P2 — DO RTT attachment write amplification (`>=20ms`)** | OPEN | **FIXED AND VERIFIED** (`b0fd839`) | `shouldPersistRttAttachment` gates `ping` & `status` on `20ms` delta + `15,000ms` cooldown against persisted `att.rttMs`; `room.test.js` `48/48` PASS |
| **P2 — OAuth `vaultKey` escrow disclosure, hoist & security tests** | OPEN | **FIXED AND VERIFIED** (`ac77a8f`, `efba96d`) | EN/AR disclosure in `SettingsModal.tsx:2791-2797` & `DiscordRecoveryGuide.tsx:210-214`; `sanitizeOAuthVaultKey` hoisted; `oauth.test.js` `9/9` (incl. mocked Discord PKCE `mode === "restore"`) + `tests/oauthRecovery.test.ts` `1/1` PASS |
| **P3 — Missing `turnRelayed` voice transport label** | OPEN | **FIXED AND VERIFIED** (`78fcad5`) | Single shared `voiceTransportLabel()` in `PartyLoungeShared.tsx` (`"TURN Relay"` / `"ترحيل عبر TURN"`); `RoomPanel.tsx` deduplicated; `voiceTransportLabel.test.ts` `3/3` PASS |
| **P1 — New Finding (`BL-01`): `cargo fmt --check` & 4 `dead_code` warnings vs CI `-D warnings`** | *(newly surfaced)* | **CONFIRMED OPEN** | `cargo fmt --all -- --check` failed (`cloud_sync.rs:2127` etc.); `cargo check --release` emitted 4 `dead_code` warnings in `epilod-party` |

---

## 4. Full System-by-System Inventory (A–M)

| Area | Status | Evidence & Notes |
| --- | --- | --- |
| **A. Core App & Lifecycle** | **READY (Single-PC) / EXT. PENDING** | Tauri 2 IPC, `RingLogger`, panic hook crash recovery, atomic JSON storage (`storage.rs`), `userdataSyncCoordinator` shutdown flush, `WindowEvent::Destroyed` `mpv.stop_and_clear()`, `ExitRequested` 800ms stream stop, Windows `JobObject` orphan cleanup. Live native `.exe` close/relaunch unverified (`BL-03`). |
| **B. Rooms & Playback Sync** | **READY (Single-PC)** | `RoomDO` (`room.test.js` `48/48`), Syncplay/CloudSync Rust tests passing inside `367/367`, `PB-001`/`PB-002` fixed, DO RTT attachment write amplification closed (`b0fd839`). Live multi-PC WAN & Skip Intro real-file timing unverified. |
| **C. Video Streaming (O1–O16)** | **COMPLETE — EXT. VALIDATION PENDING** | All O1–O4, O6-A v3, O7-A/B, O8-A/B, O8-C, O10, O13, O14, O15, O16a, O16b (dormant), ABR B3.x/Dual-Tier checkpointed (`d6b0f9d` → `1f815a1`). Rejected/deferred items (**O5**, **O6-B**, **O9**, **O11**, **O12**) remain closed. **Verified live in this re-audit:** all 6 `get_fresh_cached_init` sites (`stream_host.rs:3400, 3870, 4448, 4551, 5912, 6099`) and `apply_host_init_event_state` (`L5191`) intact; all live loopback `stream_e2e` tests passed inside `epilod_party_lib` (`367 passed, 0 failed, 6 ignored`). Real multi-device LAN/WAN/mixed-GPU/multi-hop relay validation remains external. |
| **D. Voice & TURN** | **READY WITH LIMITATIONS** | WASAPI/CPAL, AEC3, denoiser, AGC2, Opus `<=28 kbps` on TURN, Direct↔TURN UDP↔TURN TLS failover, generation-guarded cleanup, shared EN/AR `"TURN Relay"` label (`78fcad5`). All Rust `turn`/`voice`/`p2p` unit/actor tests passed inside `367/367`. Live 2-device cross-NAT failover, physical headset hotplug, and Windows sleep/resume remain external (`BL-03`). |
| **E. Friends, Identity & Presence** | **READY (Single-PC)** | Ed25519 challenge auth, DPAPI vault, Crockford friend codes, offline outbox, notification race fixes verified. Live Win32 toast (`win_toast.rs`) and 2nd Windows user profile DPAPI isolation remain manual. |
| **F. Chat & Social** | **READY (Single-PC)** | Room chat, E2EE DM (ECDH P-256 `SEC-001`), voice notes (`180k`, `30m` TTL, `5/min`), reactions, polls, ratings, `SocialToastStack`. Live mic DM voice-note capture remains manual; minor native `title=` tooltips (`P3`). |
| **G. OAuth Recovery & Security** | **READY WITH LIMITATIONS** | Checkpointed (`ac77a8f`, `efba96d`). Auto Vault EN/AR escrow disclosure in `SettingsModal.tsx` & `DiscordRecoveryGuide.tsx`; passphrase key verified client-only (`oauthRecovery.test.ts` `1/1`); mocked Discord PKCE `mode === "restore"`, cross-account isolation, and unlink replay prevention verified (`oauth.test.js` `9/9`). **Retained limitations:** Google PKCE branch not separately mocked; no automatic binding/token TTL or per-device revocation endpoint. |
| **H. Membership, Licensing & Payments** | **ABSENT / OUT OF SCOPE** | Zero paid subscriptions, license activation/revocation, payment integration, or backend entitlement enforcement exist. Only cosmetic identity badges (`WatcherBadgeTier`: `verified`, `og_beta`, `founder`, `vip`, `early_supporter`, `staff`) and DEV-only `showcaseMode.ts`. No paid feature is accidentally exposed because no paid tier exists. Does **not** block a free release; **would block** a monetized release. |
| **I. Worker & Backend** | **DEPLOYED (`1702980f`)** | `RoomDO`, `PresenceDO`, `SquadDO`, D1 `ANALYTICS_DB` (7 migrations), R2 `BUG_MEDIA`, `RL`/`RL_WS` rate limits. Deployed live from clean `efba96d` (`100%` traffic; rollback `88fa8b00` retained). Worker Vitest green in CI Run `53070607087`. |
| **J. Security & Privacy** | **CONDITIONALLY READY** | Source P0–P3 (`SEC-001`–`SEC-006`, `/diag/admin` XSS/auth/redaction, updater Ed25519 fail-closed + `FILE_SHARE_READ` lock, `SetDefaultDllDirectories`) verified. Post-deploy TURN rotation (`H14`) & optional Workers Observability log check remain. |
| **K. UI/UX & Accessibility** | **READY (MINOR P3)** | Zero Tailwind `backdrop-blur`, zero `<select>`, zero `alert(`, zero `documentElement.dir` mutations; EN/AR RTL clean. Minor P3: 1 inline `mask-image: linear-gradient(...)` in `AvatarCustomizerStudio.tsx:605`, remaining native `title=` buttons. |
| **L. Installer, Updater & Distribution** | **CONDITIONALLY READY** | Two-tier signed SFX (`Setup.exe` + `CoreUpdate.exe`), `epilod-installer-core` `32/32` PASS, CI release `cargo check` PASS, single-PC `v0.6.4` patch eligibility (6/6 `.epcw` weights) PASS. Full installer packaging & live GUI `CoreUpdate.exe --relaunch` execute on `v0.6.5+`. |
| **M. CI, Tests & QA** | **READY (`BL-01 CLOSED`)** | Remote CI **Run `53070607087`** passed 100% on `rustc 1.101.0` (`Vite`, `npm test`, Worker Vitest, `cargo fmt`, `cargo test --workspace`, `cargo clippy -D warnings`, release `cargo check`). |

---

## 5. Executed Test & Build Validation Matrix (Independently Run on `HEAD efba96d`)

| Suite / Check | Exact Command | Exit Code | Result | Source |
| --- | --- | ---: | --- | --- |
| Frontend full suite (WT) | `npm test` | `0` | **366 passed, 0 failed** (`tests/*.test.ts` `291/291`, `src/lib/*.test.mjs` `75/75`) | Executed live |
| Worker full Vitest (WT) | `npm --prefix server/epilod-sync test` | `0` | **9/9 files, 119/119 passed** (`room.test.js` `48/48`, `oauth.test.js` `9/9`) | Executed live |
| TypeScript (App + Installer) | `npx tsc --noEmit` & `npx tsc -p installer/tsconfig.json --noEmit` | `0` / `0` | **PASS** (0 errors) | Executed live |
| Vite production builds (to `%TEMP%`) | `npx vite build --outDir %TEMP%\...` (app & installer) | `0` / `0` | **PASS** (`269` & `44` modules) | Executed live |
| Rust `epilod-core` | `cargo test -p epilod-core --quiet` | `0` | **318 + 1 = 319 passed, 0 failed, 0 ignored** | Executed live |
| Rust `epilod-installer-core` | `cargo test -p epilod-installer-core --quiet` | `0` | **32 passed, 0 failed, 0 ignored** | Executed live |
| Rust `epilod_party_lib` (incl. live `stream_e2e`) | `cargo test --manifest-path src-tauri/Cargo.toml --lib --quiet` | `0` | **367 passed, 0 failed, 6 ignored** (`196.14s`) | Executed live |
| Rust release checks | `cargo check --manifest-path src-tauri/Cargo.toml --release` & `src-installer/Cargo.toml --release` | `0` / `0` | **PASS** (`4` pre-existing `dead_code` lib warnings in `epilod-party`; `0` in installer) | Executed live |
| Clean-HEAD build + Node + Worker (`git archive HEAD`) | `npm run build && npm test` + `vitest run` in `%TEMP%` | `0` / `0` / `0` | **PASS** (`290/290` + `75/75` = **365/365**; Worker **118/118**) | Executed live |
| Git whitespace check | `git -c core.whitespace=cr-at-eol diff --check` | `0` | **PASS** | Executed live |
| Rust formatting check | `cargo fmt --all -- --check` | `!= 0` | **FAIL** (pre-existing diffs, e.g. `crates/epilod-core/src/cloud_sync.rs:2127`) | Executed live |
| Skipped: `cargo clippy --all-targets -- -D warnings` | *(not executed; known to fail on the 4 verified `dead_code` warnings)* | — | **Known FAIL under `-D warnings`** | Deduced from `cargo check` output |
| Skipped: 6 `#[ignore]` Rust tests | *(15m/60m voice soaks, live OpenSubtitles network smoke, etc.)* | — | **Skipped (long-running / external network)** | Intentionally skipped |

---

## 6. Complete Open Issue Register (P0–P3)

| ID | Sev | Status | System | Evidence / Reference | Impact & Action | Release Blocker? |
| --- | :---: | --- | --- | --- | --- | :---: |
| `RA-001` (`BL-01`) | **P1** | **`CLOSED`** | CI / Rust | Remote CI **Run `53070607087`** (`f354daa`, `rustc 1.101.0`, Attempt `1`, `20m 59s`) — `cargo fmt`, `cargo test --workspace`, `cargo clippy -D warnings` (`0` errors / `0` warnings, `18/18` resolved), release `cargo check` all **`PASS`** | Closed cleanly. | **No** |
| `RA-002` (`BL-02`) | **P1** | **`CLOSED WITH OPS GAPS`** | Security / Worker | Worker `epilod-sync` deployed as `1702980f-fe44-4e60-903d-59232416f6c7` (`100%`, rollback `88fa8b00` retained). | Post-deploy TURN credential rotation (`H14`) and optional Cloudflare Observability UI log check remain ops follow-ups. | Ops follow-up |
| `RA-003` (`BL-03`) | **P1** | **`CLOSED WITH LIMITATIONS`** | Distribution / Voice / Lifecycle | `EPILOD_BL03_CLOSURE_RECONCILIATION.md` — single-PC `WM_CLOSE`/relaunch/DPAPI/`v0.6.4` patch eligibility passed; visual DOM `NOT TESTABLE`. | Live GUI `CoreUpdate.exe --relaunch` deferred to `v0.6.5+`; 2-device cross-NAT/WAN & mixed-GPU remain external. | External / release-triggered |
| `RA-004` | **P2** | **EXTERNAL VALIDATION REQUIRED** | Video Streaming (O8-C/O15/O16b) | `VIDEO_STREAMING_FINAL_ROADMAP_CLOSURE_AUDIT.md` | Validate O15 CUDA & O6-A v3 on non-RTX-5060Ti GPU, real WAN jitter/MTU, and live multi-hop AV1 relay (before enabling AV1 by default). | No (AV1 dormant) |
| `RA-005` | **P2** | **CONFIRMED OPEN** | OAuth Recovery | `server/epilod-sync/test/oauth.test.js`, `EPILOD_OAUTH_VAULT_SECURITY_REVIEW.md` | Google PKCE restore path not separately mocked; no binding/token TTL or per-device revocation endpoint. | No |
| `RA-006` | **P2** | **CONFIRMED OPEN** | Workspace Hygiene | `git status` (`29` unstaged tracked files: ratings, `og_beta` badges, `PartyLoungeShared` UI, `adminUi`) | Decide disposition (separate checkpoint or clean release branch) before tagging RC. | No (clean-HEAD builds cleanly) |
| `RA-007` | **P2** | **CONFIRMED OPEN** | Voice DSP | `VOICE_ARCHITECTURE_AND_RESILIENCE_AUDIT.md:314-323, 357` | Per-tick heap allocations in `run_mix_rx_thread` / `RxEchoSuppressor`. | No |
| `RA-008` | **P3** | **CONFIRMED OPEN** | UI / Invariants | `AvatarCustomizerStudio.tsx:605` (`mask-image: linear-gradient(...)`); native `title=` tooltips in 6 UI files; `DiscordLinkPromptToast.tsx:112` literal `"0.6.4"` fallback | Minor polish / `AGENTS.md` hygiene. | No |
| `RA-009` | **P3** | **OUT OF SCOPE** | Licensing / Payments | Entire repo search | Zero paid licensing/billing/entitlements implemented (free app with cosmetic badges). | No (free scope) |

---

## 7. Next Recommended Milestone
1. **Open/review PR `ai-bridge/setup` → `main` (from clean `f354daa`, excluding the 29 unstaged files):** Brings the green CI baseline (`Run 53070607087`), streaming optimizations, OAuth recovery, and BL-01 fixes to `main`.
2. **Complete `BL-02` ops follow-ups:** Rotate Cloudflare TURN credentials (`H14`) intentionally post-deploy and check Workers Observability UI for `epilod-sync`.
3. **Cut `v0.6.5` release (when ready):** Package & sign `Setup.exe` / `CoreUpdate.exe` (separate from CI `cargo check --release`), then run the deferred live GUI `CoreUpdate.exe --relaunch` E2E upgrade test from `v0.6.4`.
4. **Track post-RC / external items:** 2-device cross-NAT/WAN voice & streaming, mixed-GPU check, optional P3 main-app single-instance mutex, and workspace disposition for the 29 unstaged files.

---

## 8. Final Read-Only Safety Verification
- Branch: `ai-bridge/setup` | HEAD: `efba96d997fc88425e632cf624875af3ce8592ac` (unchanged)
- Index: `staged=0` (empty)
- Unstaged tracked files: `29` (all preserved untouched)
- Untracked files: `90` prior + the 2 new re-audit deliverables (`92` total)
- Zero source, test, config, or existing report edits; zero commits, pushes, deployments, or destructive Git operations.
