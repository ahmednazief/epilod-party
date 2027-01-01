# Epilod Party — OAuth Recovery UI Dependency & Security Audit

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `ac77a8f0cbe346a3b6f8ba459c5f26c64d9963e6` (`feat(oauth): add validated auto vaultKey escrow and security tests`)
**Mode:** **STRICT READ-ONLY** (zero source, test, config, or existing report edits; zero Git mutations; zero secrets printed)

---

## Executive Verdict

> **Verdict: `NO-GO` for standalone `SettingsModal.tsx` commit — `GO` only as a coordinated 5-file OAuth UI feature checkpoint (after optional `AppIcons.tsx` hunk check & `DiscordRecoveryGuide.tsx` wording tweak).**

Auditing the real import graph uncovered a **hidden hard dependency** not visible from `SettingsModal.tsx` alone: `src/components/ui/DiscordRecoveryGuide.tsx` imports **4 new icon exports** from the unstaged `src/components/ui/AppIcons.tsx` (`AppRecoveryCloudRestoreIcon`, `AppRecoveryFriendsIcon`, `AppRecoveryProgressIcon`, `AppRecoveryRatingsIcon`) that do **not exist in `HEAD`**.

---

## 1. Verified Git Baseline
- **Branch:** `ai-bridge/setup`
- **HEAD:** `ac77a8f0cbe346a3b6f8ba459c5f26c64d9963e6`
- **Staged:** `0`
- **Unstaged tracked:** `32`
- **Untracked:** `88` prior + this report (`89` total)

---

## 2. Complete OAuth Recovery UI Dependency Graph

```mermaid
flowchart TD
    APPICONS["src/components/ui/AppIcons.tsx (unstaged, mixed)\n4 NEW icons NOT in HEAD:\nAppRecoveryCloudRestoreIcon\nAppRecoveryFriendsIcon\nAppRecoveryProgressIcon\nAppRecoveryRatingsIcon"]
    GUIDE["src/components/ui/DiscordRecoveryGuide.tsx\n(untracked, 289 lines)"]
    OAUTH_LIB["src/lib/oauthRecovery.ts\n(unstaged, +386/-...)\nkeyMode auto/passphrase, DPAPI wrap"]
    SM["src/components/SettingsModal.tsx\n(unstaged, mixed, +635/-...)\nAccount Linking card + Phase 5 EN/AR disclosure"]
    TOAST["src/components/ui/DiscordLinkPromptToast.tsx\n(unstaged, companion toast)"]

    APPICONS --> GUIDE
    GUIDE --> SM
    OAUTH_LIB --> SM
    TOAST -.companion UX.-> SM
```

**Exact path of `DiscordRecoveryGuide.tsx`:** `src/components/ui/DiscordRecoveryGuide.tsx` (untracked).

---

## 3. End-to-End Recovery Flow Analysis

### Auto Vault (`keyMode: "auto"`)
1. `generateAutoVaultKey()` (`src/lib/oauthRecovery.ts:153-161`) creates a 32-byte random hex key via `crypto.getRandomValues`.
2. Desktop wraps `vaultKey` and `syncToken` locally with Windows DPAPI (`dpapi_protect_secret` at `:120-132`) and deletes plaintext fields from `localStorage["ep.linkedAccount.v1"]`.
3. Client uploads encrypted `vaultPayload` + `vaultKey` to `/oauth/exchange` (`:563-580`, already committed on backend in `ac77a8f`).
4. On `restore`, server verifies PKCE and returns `vaultKey` (`mode === "restore"`), client decrypts locally and verifies before accepting (`:611-661`).

### Passphrase (`keyMode: "passphrase"`)
1. Client never transmits `vaultKey` (`oauthRecovery.ts:578, 666, 720, 735`).
2. When server returns no `vaultKey`, client enters `needsPassphrase` with `pendingRestore` (`:625-644`), and `SettingsModal.tsx:3118` invokes `completePassphraseRestore(...)`.
3. Legacy backups remain unlockable with the user's personal recovery code.

---

## 4. Security, UX & Localization Findings

| Check | Status | Notes |
| --- | :---: | --- |
| Passphrase key stays client-side | **PASS** | Verified at `oauthRecovery.ts:578, 666, 720, 735` |
| `SettingsModal.tsx` EN/AR escrow disclosure | **PASS** | Visible before linking & while linked (`SettingsModal.tsx:2791-2797`); accurately describes server escrow vs. passphrase without overstating ordinary attacker risk |
| `DiscordRecoveryGuide.tsx:210-214` wording | **Minor P3** | Says *"Encrypted automatically with no password to remember"* / *"تُشفّر نسختك تلقائيًا بدون أي كلمة سر تحتاج لحفظها"* — does not falsely claim zero-knowledge, though adding a 1-clause mention that the recovery key is protected by Discord keeps it fully aligned with `SettingsModal.tsx` |
| PKCE / cross-account / unlink backend invariants | **PASS** | Already committed & tested in `ac77a8f` (`oauth.test.js` `8/8`) |
| No plaintext secrets logged/exposed | **PASS** | DPAPI-wrapped locally; plaintext `ed25519_seed_hex` rejected (`400`) server-side |

---

## 5. Test Coverage & Remaining Gaps
- **Already passing (`ac77a8f` / `78fcad5`):** `oauth.test.js` (`8/8`), `npm test` (`365/365`), `npx tsc --noEmit` (`RC=0`).
- **Missing (non-blocking):**
  1. Mocked external Google/Discord `fetch` round-trip test for full `mode === "restore"` PKCE exchange.
  2. Focused frontend unit test for `oauthRecovery.ts` covering `keyMode === "passphrase"` omitting `vaultKey`, wrong passphrase error handling, and `needsPassphrase` transition without corrupting local state.

---

## 6. File-by-File Checkpoint Classification

| File | Classification | Why |
| --- | --- | --- |
| `src/lib/oauthRecovery.ts` | **SAFE WHOLE-FILE CHECKPOINT** *(with UI batch)* | Pure OAuth client module; matches committed backend `ac77a8f` |
| `src/components/ui/DiscordRecoveryGuide.tsx` | **DEPENDENT ON PARENT FEATURE** | New untracked file; hard-depends on 4 new `AppRecovery*Icon` exports in `AppIcons.tsx` |
| `src/components/ui/AppIcons.tsx` | **MIXED / UNSAFE TO SEPARATE** | Unstaged icons file contains the 4 new `AppRecovery*Icon` exports mixed with other UI icons |
| `src/components/SettingsModal.tsx` | **MIXED / UNSAFE TO SEPARATE** | Phase 5 disclosure lives inside the redesigned Account Linking card importing `DiscordRecoveryGuide.tsx` & `oauthRecovery.ts` |
| `src/components/ui/DiscordLinkPromptToast.tsx` | **DEPENDENT ON PARENT FEATURE** | Companion toast UX for the same Discord recovery flow |

---

## 7. Recommended Next Steps
1. **Optional tiny polish (before committing UI batch):** align the 1-line note in `src/components/ui/DiscordRecoveryGuide.tsx:210-214` with the `SettingsModal.tsx` escrow wording.
2. **Optional test addition:** add a focused unit test for `oauthRecovery.ts` (`passphrase` omits `vaultKey`, invalid passphrase rejects cleanly) and/or mocked `fetch` PKCE `mode === "restore"` test in `oauth.test.js`.
3. **Checkpoint sequence (only when explicitly approved):** commit `AppIcons.tsx` (at minimum the 4 `AppRecovery*Icon` hunks), `DiscordRecoveryGuide.tsx`, `oauthRecovery.ts`, `SettingsModal.tsx`, and `DiscordLinkPromptToast.tsx` together as one coherent OAuth Recovery UI feature commit (`feat(oauth): auto vault recovery UI, guide, and escrow disclosure`).

---

## 8. Final Read-Only Safety Check
- Zero source, test, config, or existing report edits.
- Zero staging, commits, push, deploy, reset, restore, stash, or clean performed.
- Git index remains empty (`staged=0`); all `32` unstaged tracked files and `88` prior untracked files preserved untouched.
- Only this new report (`docs/qa/EPILOD_OAUTH_RECOVERY_UI_DEPENDENCY_AUDIT.md`) was created.
