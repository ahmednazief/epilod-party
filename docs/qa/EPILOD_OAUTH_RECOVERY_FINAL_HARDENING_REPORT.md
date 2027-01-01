# Epilod Party — OAuth Recovery Final Hardening Report

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `ac77a8f0cbe346a3b6f8ba459c5f26c64d9963e6` (unchanged; nothing staged or committed)
**Verdict:** **`GO`** — Wording aligned, focused `oauthRecovery.ts` unit test passing, and mocked Discord PKCE `mode === "restore"` round-trip test passing across the full stack.

---

## 1. Exact Files Changed (This Phase)
1. **`src/components/ui/DiscordRecoveryGuide.tsx` (`+2 / -2`):** aligned step-1 EN/AR copy with `SettingsModal.tsx:2791-2797`.
2. **`tests/oauthRecovery.test.ts` (new untracked):** focused frontend unit test exercising the real `src/lib/oauthRecovery.ts` module via `esbuild` + Tauri invoke/storage stubs.
3. **`server/epilod-sync/test/oauth.test.js` (`+138 / -1`):** added mocked Discord PKCE `mode === "restore"` round-trip & account-isolation test (`vi.spyOn(globalThis, "fetch")`).

*(No production code behavior changed in `oauthRecovery.ts`, `SettingsModal.tsx`, or `index.js`. Note: `server/epilod-sync/test/oauth.test.js` was clean on `HEAD` at `ac77a8f` before this phase's test addition.)*

---

## 2. Phase A — Wording Consistency (`src/components/ui/DiscordRecoveryGuide.tsx:210-214`)
- **EN:**
  > Encrypted automatically with no separate password to remember. In Auto mode, Epilod escrows the recovery key protected by your linked Discord account (not zero-knowledge).
- **AR:**
  > تُشفّر نسختك تلقائيًا دون كلمة سر تحفظها. في الوضع التلقائي يحفظ Epilod مفتاح الاستعادة محمياً بحساب Discord المرتبط (هذا الوضع ليس zero-knowledge).

---

## 3. New Test Coverage Added
1. **`tests/oauthRecovery.test.ts` (`1/1 PASS`):**
   - `completePassphraseRestore` rejects empty and `<6`-char passphrases before any backend invoke and without mutating `localStorage`.
   - `completePassphraseRestore` rejects invalid passphrase without leaking the passphrase string in the error or writing `ep.linkedAccount.v1`.
   - `syncLinkedAccountBackup` with missing passphrase in `keyMode: "passphrase"` throws `OAUTH_NEEDS_PASSPHRASE_CODE`.
   - `syncLinkedAccountBackup` in `keyMode: "passphrase"` omits `vaultKey` from the HTTP JSON body.
   - `syncLinkedAccountBackup` in `keyMode: "auto"` sends `vaultKey` as designed.
2. **`server/epilod-sync/test/oauth.test.js` (`9/9 PASS`, new mocked PKCE restore test):**
   - Missing `codeVerifier` fails `400` without leaking `vaultKey`.
   - Invalid/expired `codeVerifier` rejected by mocked Discord token endpoint (`401`) without leaking `vaultKey`.
   - Different verified Discord subject (`pkce-sub-b`) cannot restore account A (`404`, no `vaultKey`) even when passing account A's `subject` & `watcherId` in the request body.
   - Legitimate mocked PKCE restore for `pkce-sub-a` returns `200`, `restored: true`, `watcherId`, `vaultKey`, and a fresh 64-hex `syncToken`.
   - `POST /oauth/unlink` deletes the binding and blocks subsequent `mode === "restore"` (`404`, no `vaultKey`).

---

## 4. Validation Results

| Check / Suite | Command | Result |
| --- | --- | --- |
| Focused `oauthRecovery` test | `node --test tests/oauthRecovery.test.ts` | **PASS** (`1/1`, `253ms`, `RC=0`) |
| Full frontend suite | `npm test` | **PASS** (`tests/*.test.ts`: **291/291**, `src/lib/*.test.mjs`: **75/75**, total **366/366**, `RC=0`) |
| Full Worker Vitest suite | `npm --prefix server/epilod-sync test` | **PASS** (`9/9` files, **119/119 tests**, `12.89s`, `RC=0`; `oauth.test.js` **9/9**) |
| TypeScript check | `npx tsc --noEmit` | **PASS** (`RC=0`) |
| Whitespace check | `git -c core.whitespace=cr-at-eol diff --check -- server/epilod-sync/test/oauth.test.js` | **PASS** (`RC=0`) |

---

## 5. Updated Checkpoint Assessment & Final Git State
- **5-file OAuth UI checkpoint (`GO` when approved):** `src/components/ui/AppIcons.tsx` (contains the 4 `AppRecovery*Icon` exports), `src/components/ui/DiscordRecoveryGuide.tsx`, `src/lib/oauthRecovery.ts`, `src/components/SettingsModal.tsx`, `src/components/ui/DiscordLinkPromptToast.tsx`, **plus** the 2 new test files (`tests/oauthRecovery.test.ts`, `server/epilod-sync/test/oauth.test.js`).
- **Remaining non-blocking gaps:** Google OAuth mocked branch mirrors Discord identically (not separately mocked); no automatic TTL/per-device token revocation yet.
- **Git state:** `branch=ai-bridge/setup`, `HEAD=ac77a8f0cbe346a3b6f8ba459c5f26c64d9963e6`, `staged=0`, all unrelated tracked and untracked files preserved untouched.
- No staging, commits, push, deploy, tag, amend, reset, restore, stash, or clean performed.
