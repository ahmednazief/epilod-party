# BL-03 — Closure Reconciliation (Windows Lifecycle, Updater & External Validation)

**Date:** 2026-12-31  
**Mode:** Strictly read-only reconciliation (zero source edits, zero Git mutations, zero app/Cloudflare/release operations)  
**Reconciled Reports:**
- `docs/qa/EPILOD_BL03_WINDOWS_LIFECYCLE_UPDATER_READINESS.md`
- `docs/qa/EPILOD_BL03_WINDOWS_LIVE_VALIDATION_REPORT.md`
- `docs/qa/EPILOD_BL03_GUI_UPDATER_E2E_READINESS.md`
- `docs/qa/EPILOD_PARTY_MASTER_PROJECT_CLOSURE_REAUDIT.md`
- `docs/qa/EPILOD_PARTY_MASTER_PROJECT_CLOSURE_REAUDIT_SUMMARY.md`

**Updated BL-03 Verdict:** **`CLOSED WITH LIMITATIONS`** *(single-PC scope closed; live updater upgrade deferred to next signed release `v0.6.5+`; external multi-device/WAN validation remains external)*

---

## 1. Item-by-Item Reconciliation Matrix

| BL-03 Item | Classification | Scope | Evidence Basis |
| --- | --- | --- | --- |
| Single-PC normal close & exit cleanup (`WM_CLOSE` → zero orphans) | **`CLOSED`** | Single-PC Live | `PID 259288` (`v0.6.4`) exited cleanly in **`522 ms`** via `CloseMainWindow()`; 7/7 `msedgewebview2.exe` children exited; `0` remaining `Epilod Party`/`mpv`/`ffmpeg` processes. |
| Single-PC relaunch & Presence reconnect | **`CLOSED`** | Single-PC Live | Relaunched same `v0.6.4` exe cleanly as `PID 348244` (`MAIN_PROCESS_COUNT=1`, `RESPONDING=True`, `WINDOW_TITLE=Epilod Party`, TCP `443` `Established`). |
| Disk-level DPAPI identity & device-ID persistence | **`CLOSED`** | Single-PC Live | `identity.v2.dpapi` (`691` bytes, `mtime 2026-12-08T21:52:46.7458562Z`, SHA-256 `40E3EA09`) and `device_id.txt` (`28` bytes, `mtime 2026-12-08T21:52:46.3990996Z`, SHA-256 `844D89FC`) byte-for-byte identical before and after relaunch; atomic `.dpapi.tmp` write + Ed25519 validation verified in code. |
| Visual UI persistence (friends list, avatar/profile, settings, no first-run prompts) | **`NOT TESTABLE`** | Single-PC GUI Visual | `PID 348244` was no longer running at addendum check and no native desktop/WebView2 visual-inspection tool is available. **Not** marked `PASS` based on disk state. Quick manual glance recommended when next opened. |
| GUI updater static & readiness verification (`v0.6.4` patch compatibility) | **`CLOSED`** | Static + Live Read-Only | Full path verified (`check_for_updates` → `download_update` → Ed25519 + SHA-256 + SFX + WinVerifyTrust → `SEC-004` `FILE_SHARE_READ` lock → `CoreUpdate.exe --update --dir ... --wait-pid ... --relaunch` → `.epilod-backup` transactional rollback). Live read-only GitHub manifest fetch returns `v0.6.4` (`UpToDate`). On-disk `epilod-install-manifest.json` (`schemaVersion=1`), `mpv.exe`, `ffmpeg.exe`, 4/4 fonts, and **6/6** `.epcw` weights verified. |
| Live GUI updater E2E (`v0.6.4 → v0.6.5+`) | **`DEFERRED`** | Release-Triggered Live | **No signed release newer than `v0.6.4` exists.** Cannot run without spoofing manifests or disabling signature verification. Execute when cutting `v0.6.5+`. |
| Main-app single-instance guard (`src-tauri`) | **`DEFERRED`** *(P3 Defense-in-depth gap)* | Optional Hardening | `epilod-setup`/`CoreUpdate` already has `SingleInstanceGuard`. Main app has no mutex; accidental double-launch could cause duplicate WebSocket/voice/localStorage contention. **Does not block release.** |
| Multi-device LAN / WAN / CGNAT voice & streaming, mixed-GPU, headset hotplug | **`OPEN`** *(External)* | External Multi-Device / WAN | Single-PC loopback E2E passes, but real 2-device cross-NAT voice failover, WAN jitter/MTU streaming, and non-RTX-5060Ti GPU paths require external hardware/network testing. |

---

## 2. Consolidated Remaining Release Blockers & Disposition Matrix

| Category | Item | Blocking Release? | Status / Next Step |
| --- | --- | :---: | --- |
| **Actual Blockers** | **Checkpoint BL-01 Rust fmt/Clippy fixes** (17 unstaged `.rs` files) | **Yes (before RC tag)** | Code & tests are **`CLOSED`** locally (`fmt RC=0`, `clippy -D warnings RC=0`, `release check RC=0`). Commit cleanly when approved so CI on `main` is green. |
| **Actual Blockers** | **TURN credential rotation (`H14`)** | **Ops-recommended** | Production Worker `1702980f` is deployed & healthy. Rotate Cloudflare TURN credentials intentionally as post-deploy security hygiene. |
| **Deferred Release-Triggered Tests** | Live GUI `check_for_updates → CoreUpdate.exe --relaunch` (`v0.6.4 → v0.6.5+`) | No (pre-release) / Yes (on `v0.6.5+` rollout) | Run when next signed release (`v0.6.5+`) is cut. |
| **External Validation Limitations** | 2-device cross-NAT voice/streaming, WAN jitter/MTU, non-RTX-5060Ti GPU, physical headset hotplug | External limitation | Schedule outside single-PC environment when second device is available. |
| **Manual Single-PC Visual Check** | Visual glance of friends/avatar/settings/prompts after next launch | No | User eyeball check (`NOT TESTABLE` headlessly). |
| **Optional Hardening** | Main-app single-instance mutex (`src-tauri`); `SettingsModal.tsx` fallback strings (`"0.1.5"`/`"0.1.0"`); `DIAG_ADMIN_TOKEN` / Google OAuth secrets; Workers Observability log check | No | Track as post-RC P3/ops items. |
| **Product-Scope Decisions** | Paid membership/licensing/billing (`0%` implemented); 29 pre-existing unstaged feature files (`ratings`, `og_beta`, `adminUi`, `presence`, etc.) | No (free scope) | Keep free scope or plan separately; branch RC cleanly from committed HEAD. |

---

## 3. Verdicts & Recommended Next Engineering Task

- **Updated BL-03 verdict:** **`CLOSED WITH LIMITATIONS`** *(single-PC lifecycle & updater readiness closed; visual DOM check `NOT TESTABLE`; live `CoreUpdate.exe --relaunch` deferred to `v0.6.5+`; multi-device/WAN remains external).*
- **Updated Master Project Closure verdict:** **`CONDITIONALLY READY FOR RELEASE CANDIDATE`** *(upgraded from `NOT READY — RELEASE BLOCKERS REMAIN` after closing `BL-01` locally, deploying `BL-02` Worker `1702980f`, and completing `BL-03` single-PC verification).*
- **Recommended next engineering task:** **Commit/checkpoint the verified `BL-01` Rust formatting and Clippy fixes** (17 `.rs` files) into a clean dedicated commit (explicit user approval required), keeping the 29 unrelated pre-existing unstaged files untouched — this turns Windows CI green at `HEAD` so the branch is ready to tag or cut `v0.6.5`.
