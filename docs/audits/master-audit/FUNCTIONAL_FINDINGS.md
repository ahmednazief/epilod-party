# Epilod Party — Functional Findings (`v0.4.3`)

**Audit Scope:** Phase 12 (Notifications & Sound Effects) — *Phase 17 Compatibility & Production Readiness appended in Batch 4*.  
**Baseline Commit:** `4f5b24c`  
**Executed Evidence:** `notificationPrefs.test.mjs`, `soundEffects.test.ts`, `partyInvites.test.ts` (`phase01-*.txt`).

---

## 1. Phase 12 — Notification System (`D15`)

- **Architecture Inspected:** `useNotificationPrefsStore.ts`, `notificationPrefs.ts`, `useNotificationStore.ts`, `NotificationStrip.tsx`, `SocialToastStack.tsx`, `DesktopToastWindow.tsx`, `PartyInviteToast.tsx`, `DirectMessagePeekToast.tsx`, `win_toast.rs`, `presence.ts` (`presence_set_notification_prefs`).
- **Verified Strengths:**
  - `useNotificationStore.ts` enforces a 2-banner strip cap, prioritizes `error` banners over `info`/`success`, deduplicates rapid repeats (`1200ms` window), and cleans up `timers` (`clearTimer`).
  - `notificationPrefs.ts` cleanly migrates legacy `ep.mutePartyInvites` and `ep.dmMuted` flags (`notificationPrefs.test.mjs` pass).
  - `useNotificationPrefsStore` syncs preferences to Rust via `presence_set_notification_prefs`.
- **Remaining Gaps:** Native `win_toast.rs` desktop toast rendering and click-to-join require live Windows desktop execution (`PARTIAL` — `BLK-004`).

---

## 2. Phase 12 — Sound Effects & Audio UX (`D16`)

- **Architecture Inspected:** `soundEffects.ts` (`sharedAudioCtx`, `createAmbienceBus`, `playSoundCue`, `playReactionSoundCue`, `RoomSoundTracker`).
- **Confirmed Defect (`DEF-032`):**
  - **`DEF-032` [`P3` Low — `D16` / `D15`] `playReactionSoundCue` Bypasses Notification/Quiet-While-Playing Preferences Checked by `playSoundCue`:**
    - **Location:** [soundEffects.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/lib/soundEffects.ts#L1161-L1168,L1250-L1256)
    - **Root Cause:** `playSoundCue()` gates audio via `shouldPlaySoundCueWithPrefs(...)` (respecting `soundEffectsEnabled` AND notification/quiet preferences), whereas `playReactionSoundCue()` only checks `useAppStore.getState().soundEffectsEnabled` directly. Additionally, `soundEffects.test.ts` is `HYBRID_SRC_AND_REGEX` and does not exercise live WebAudio `AudioContext` playback.
    - **Remediation:** Route `playReactionSoundCue()` through unified quiet/preference gating or document reaction SFX policy explicitly, and add unit coverage for `playReactionSoundCue` suppression.

---

## 3. Phase 17 — Compatibility & Production Readiness (`D24`, `D40`)

- **Version Lockstep (`D40`):** `0.4.3` is synchronized across `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `src-installer/Cargo.toml`, and `src-installer/tauri.conf.json`.
  - **Confirmed Drift (`DEF-038` [`P3` Low]):** `qa-kit/Run-EpilodQa.ps1:4,317` is still pinned to `v0.3.2` SHA-256 and `v0.3.2` report headers, and `SettingsModal.tsx` falls back to `"0.1.5"` (`DEF-017`).
- **Debug / Dev Exposure (`D40`):**
  - `showcaseMode.ts` activates only via explicit `?showcase=` URL query parameter.
  - `wrangler.jsonc` sets `"workers_dev": true` because `CLOUD_ENDPOINT` points directly to `epilod-sync.ahmednazief.workers.dev` (consistent with `tauri.conf.json` CSP).
  - Worker `npm audit` flags `7` high-severity devDependency advisories (`DEF-014`); root `npm audit` has `0` vulnerabilities.
- **Compatibility Matrix (`D24`):**
  - Non-ASCII / Unicode paths & usernames: protected by `error_report.rs` redaction, `validation.rs` BiDi/control stripping, and `epilod-installer-core` path checks.
  - Windows 10 vs 11, multi-GPU, Bluetooth HFP hardware, and restricted-user UAC prompts remain `BLOCKED` (`BLK-004`).
