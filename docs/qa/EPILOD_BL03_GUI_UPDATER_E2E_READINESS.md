# BL-03 — GUI Updater E2E Readiness Audit (`Epilod Party v0.6.4`)

**Date:** 2026-12-31  
**Mode:** Strictly read-only (no download, no staging, no `CoreUpdate.exe` run, no app/data/Git/Cloudflare changes)  
**Recommendation:** **`NO-GO` (until a signed release `> 0.6.4` is published)**

---

## 1. Current vs. Published Target Version

| Field | Value |
| --- | --- |
| Installed Executable | `C:\Users\20183105\AppData\Local\Epilod Party\Epilod Party.exe` |
| Installed Version | **`0.6.4`** (`34,021,376` bytes, modified `2026-12-28T21:32:20.9332170Z`) |
| Published Manifest URL | `https://github.com/ahmednazief/epilod-party/releases/latest/download/epilod-update-manifest.json` |
| Published Manifest Version | **`0.6.4`** (`releasedAt: unix:1798493273`) |
| Newer Version Available? | **No** (`UpToDate` — `0.6.4 == 0.6.4`) |
| Full Installer in Manifest | `Epilod Party Setup.exe` (`66,886,701` bytes, `minSupportedVersion: "0.1.0"`, SHA-256 `6bab8a578ae35a3e386da8e5933b463fdc6f79d5a924c40e80`, Ed25519 signature present) |
| Patch Package in Manifest | `Epilod Party CoreUpdate.exe` (`11,930,794` bytes, `minSupportedVersion: "0.5.3"`, SHA-256 `d828933ad933f71bd60fae15c049b8c91986f679d9fc974b508f137098f5497a`, Ed25519 signature present) |
| Required `v0.6.4` Weights On Disk | **6/6 present** (`campplus_sv_16k.epcw`, `dec_icassp2022.epcw`, `dpdfnet2_48khz_hr.epcw`, `dpdfnet8_48khz_hr.epcw`, `gtcrn_dereverb.epcw`, `silero_vad.epcw`) |

---

## 2. End-to-End GUI Update Path Evidence

| Stage | Status | Source Evidence |
| --- | --- | --- |
| 1. Update check (`check_for_updates`) | **`PASS`** *(static + live read-only)* | `src-tauri/src/updater.rs:634` fetches `DEFAULT_MANIFEST_URL` (fallback `DEFAULT_RELEASES_API_URL`), validates official GitHub HTTPS host allowlist, semver, and Ed25519 signature. Live fetch returns `v0.6.4` (`UpToDate`). |
| 2. Download & staging (`download_update`) | **`PASS`** *(static)* | `src-tauri/src/updater.rs:876`: downloads into `%LOCALAPPDATA%\EpilodParty\updates\` with `.part` + `.meta.json` resume metadata and atomic `update-ready-<ver>.json` sidecar. |
| 3. Signature & hash verification | **`PASS`** *(static & unit)* | `crates/epilod-core/src/updater.rs:359-428`: verifies Ed25519 signature on manifest and patch manifest using embedded `EPILOD_UPDATE_PUBKEY` (`require-signed-updates` feature), exact file size, SHA-256, and SFX internal manifest version (`verify_sfx_payload_matches`, `lines 376-391`). |
| 4. Authenticode verification | **`PASS`** *(static)* | `src-tauri/src/updater.rs:395-426`: if PE contains a `WIN_CERTIFICATE` Authenticode table, runs WinVerifyTrust (`Get-AuthenticodeSignature`) and rejects non-`Valid` signatures. |
| 5. UAC / elevation & TOCTOU lock | **`PASS`** *(static)* | `src-tauri/src/updater.rs:1234`, `1303-1374`: checks directory ACL writability; when elevation is required, holds a read-only `FILE_SHARE_READ` handle across `ShellExecuteW("runas")` with `%SystemRoot%\System32` as working directory (`SEC-004`). |
| 6. Running-process coordination & `CoreUpdate.exe` launch | **`PASS`** *(static)* | `src-tauri/src/updater.rs:1239-1264`: passes `--update --dir "<install_dir>" --wait-pid <pid> --relaunch`; `epilod-setup` / `CoreUpdate` acquires `SingleInstanceGuard` (`CreateMutexW` + `5_000ms` handoff wait + `WAIT_ABANDONED` recovery). |
| 7. Old-process shutdown | **`PASS`** *(live Phase B verified)* | Normal `WM_CLOSE` exited `PID 259288` in `522ms` with `0` surviving WebView2/mpv/ffmpeg processes. |
| 8. Transactional replacement & automatic rollback | **`PASS`** *(static & unit)* | `crates/epilod-installer-core/src/engine.rs:190-193`, `507-611`: runs `recover_interrupted_transaction` on startup, creates `.epilod-backup`, backs up previous `epilod-install-manifest.json` and obsolete files, and executes `tx_log.rollback()` on any swap failure. |
| 9. Live GUI `v0.6.4 → v0.6.5+` E2E execution | **`FAIL` (prerequisite missing)** | No signed release newer than `0.6.4` is currently published on GitHub Releases. |

---

## 3. Prerequisites Checklist

| Prerequisite | Status | Notes |
| --- | --- | --- |
| Installed `v0.6.4` executable & receipt valid | **`PASS`** | `Epilod Party.exe` `0.6.4` + `epilod-install-manifest.json` (`schemaVersion=1`, `managedCount=17`). |
| All 6 `.epcw` weights, 4 fonts, `mpv.exe`, `ffmpeg.exe` present | **`PASS`** | Patch-eligible (`is_patch_eligible_with_dir`). |
| `EPILOD_UPDATE_PUBKEY` present in build environment | **`PASS`** | Confirmed `True` (boolean only; key never printed). |
| Signed release `> 0.6.4` published on GitHub Releases | **`FAIL`** | Latest published release is `v0.6.4` (`UpToDate`). |
| Clean backup / rollback path for `v0.6.4` | **`PASS`** | Official `v0.6.4` `Epilod Party Setup.exe` remains hosted on GitHub Releases; installer also maintains `.epilod-backup` transaction rollback. |
| Cloudflare Worker changes required? | **`PASS`** *(No)* | Updater fetches directly from GitHub Releases; **no** Cloudflare change is needed. |

---

## 4. Data-Preservation, Backup & Rollback Assessment

- **User data isolation:** Binaries live in `%LOCALAPPDATA%\Epilod Party\`. User identity (`identity.v2.dpapi`), `device_id.txt`, and update cache live separately in `%LOCALAPPDATA%\EpilodParty\`; settings/friends live in WebView2 user data. Partial `CoreUpdate` modifies only receipt-managed binaries and preserves `mpv`, weights, fonts, and user data.
- **Automatic rollback:** On any interrupted or failed swap, `engine.rs` runs `tx_log.rollback()` / `recover_interrupted_transaction` using `.epilod-backup`.
- **Manual fallback rollback procedure (if ever needed post-upgrade):**
  1. Close Epilod Party normally (verify zero `Epilod Party`/`mpv`/`ffmpeg` processes).
  2. Run the archived/downloaded official `v0.6.4` `Epilod.Party.Setup.exe` (`sha256: 6bab8a578ae35a3e386da8e5933b463fdc6f79d5a924c40e80`) to restore `v0.6.4` binaries over the install directory without deleting `%LOCALAPPDATA%\EpilodParty\`.

---

## 5. Risks & Mitigations

1. **No newer signed release yet (Blocker for live E2E):** Cutting a real signed `v0.6.5+` release via the standard release pipeline is required to test the live GUI path without spoofing manifests or disabling signature verification.
2. **Main-app dual-instance gap (P3):** Avoid manually launching a second `Epilod Party.exe` during an active update handoff.
3. **Production/GitHub/Cloudflare impact:** Testing requires publishing a **GitHub Release** (`v0.6.5+`, with signed `epilod-update-manifest.json` + `CoreUpdate.exe` + `Setup.exe`). **Zero Cloudflare Worker or secret changes are required.**

---

## 6. Recommendation

**`NO-GO` for running a live GUI updater E2E test right now.**

The updater architecture, `v0.6.4` on-disk patch prerequisites, signature verification, and transactional `.epilod-backup` rollback are all ready — the **only** missing prerequisite is a published signed release newer than `v0.6.4`. Do **not** bypass signature checks or spoof manifests; perform the live `CoreUpdate.exe --relaunch` E2E test directly during the next planned signed release (`v0.6.5+`).
