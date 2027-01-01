# Epilod Party — OAuth Recovery Security Hardening Report (Phase 5)

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa` (unchanged; nothing staged or committed)
**Source Review:** [EPILOD_OAUTH_VAULT_SECURITY_REVIEW.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/qa/EPILOD_OAUTH_VAULT_SECURITY_REVIEW.md) (`ACCEPTABLE WITH DISCLOSURE`)
**Verdict:** **`PASS`** — transparent EN/AR disclosure added, `sanitizeOAuthVaultKey` hoisted to module scope, and OAuth security regression coverage expanded with zero authorization or crypto regressions.

---

## 1. User-Facing Disclosure Added (`src/components/SettingsModal.tsx:2791-2797`)

Placed directly beneath the Account Linking card header and **above** the Connect / Restore action row (visible both before linking and while linked), styled with quiet unboxed inline typography (`ps-[46px] text-[10.5px] leading-relaxed text-white/55 text-start`):

- **English:**
  > Automatic recovery stores your encrypted vault and recovery key on Epilod's server, protected by your linked Google/Discord sign-in and server authorization checks. It is not zero-knowledge: server infrastructure with access to both values could decrypt it. Passphrase recovery keeps your decryption key on your device and never sends it to the server.
- **Arabic:**
  > تحفظ الاستعادة التلقائية خزنتك المشفّرة ومفتاح الاستعادة على خادم Epilod، وتحميهما بحساب Google/Discord المرتبط وفحوصات الصلاحية. هذا الوضع ليس عديم المعرفة (zero-knowledge): إذ يمكن للبنية التحتية للخادم التي تصل إلى القيمتين فك التشفير. أما الاستعادة بعبارة المرور فتبقي مفتاح فك التشفير على جهازك ولا ترسله إلى الخادم أبداً.

---

## 2. Exact Source Changes

1. **`src/components/SettingsModal.tsx` (`+7 / -0`):**
   - Added the concise EN/AR automatic-recovery vs. passphrase-recovery disclosure above the action row.
2. **`server/epilod-sync/src/index.js` (`+8 / -8` net):**
   - Hoisted and exported `sanitizeOAuthVaultKey(raw)` to module scope alongside `verifyOAuthEd25519` (exact validation behavior preserved: string, trimmed length `32..=128`, no whitespace).
   - Fixed indentation of `if (url.pathname === "/oauth/exchange" && request.method === "POST")`.
   - Zero changes to authorization, PKCE, token handling, response shapes, or restore semantics.
3. **`server/epilod-sync/test/oauth.test.js` (`+131 / -0`, now `8/8` passing):**
   - `sanitizeOAuthVaultKey validates length, type, and whitespace strictly`: valid 64-hex, trimmed valid, `null`, `undefined`, number, 31-char short, 129-char oversized, embedded whitespace.
   - `blocks unauthorized restore, cross-account access, and invalidates credentials after unlink`:
     - Restore without PKCE fails `400` and never returns `vaultKey`.
     - Cross-account `/oauth/sync` and `/oauth/unlink` with account A's token against account B's `watcherId` fail `403` and leave binding intact.
     - Missing token fails `401` on `/oauth/sync`; wrong token fails `403` on `/oauth/unlink`.
     - Valid `/oauth/unlink` returns `200` and deletes `oauthBinding` (`null`).
     - Replaying the revoked `syncToken` after unlink fails `403`.
   - `passphrase-mode /oauth/sync never stores a server-side vaultKey`: confirms `vaultKey` remains `null` after syncing a `keyMode: "passphrase"` payload.

---

## 3. Preserved Cryptographic & Authorization Invariants
- `keyMode: "passphrase"` never transmits `vaultKey` to the server (`src/lib/oauthRecovery.ts:578, 666, 720, 735`).
- `keyMode: "auto"` preserves the existing one-click OAuth recovery workflow.
- Client validates/decrypts recovered payloads before accepting them (covered by existing `backupSecurity.test.ts` / `oauthRecovery.ts`).
- Ed25519 identity binding (`verifyOAuthEd25519` + `getBoundPubkey()`) and constant-time `syncToken` hash checks remain untouched.
- OAuth PKCE verification remains strictly server-side; client-supplied `subject` cannot override verified OAuth identity.
- Plaintext `ed25519_seed_hex` / `ed25519SeedHex` rejection (`400`) remains intact.

---

## 4. Validation Results

| Check / Suite | Command | Result |
| --- | --- | --- |
| Full Worker Vitest suite | `npm --prefix server/epilod-sync test` | **PASS** (`9/9` files, **118/118 tests**, `13.27s`, `RC=0`) |
| OAuth Worker tests | `oauth.test.js` (included above) | **PASS** (**8/8 tests**, `159ms`) |
| Full frontend suite | `npm test` | **PASS** (`tests/*.test.ts`: **290/290**, `src/lib/*.test.mjs`: **75/75**, total **365/365**, `RC=0`) |
| TypeScript check | `npx tsc --noEmit` | **PASS** (`RC=0`) |
| Whitespace check | `git -c core.whitespace=cr-at-eol diff --check -- src/components/SettingsModal.tsx server/epilod-sync/src/index.js server/epilod-sync/test/oauth.test.js` | **PASS** (`RC=0`) |

*(Note: Phases 1–3 files — `.github/workflows/windows-ci.yml`, `scripts/windows-verify.ps1`, `src/components/RoomPanel.tsx`, `server/epilod-sync/src/room.js`, `server/epilod-sync/test/room.test.js` — confirmed intact.)*

---

## 5. Remaining Security Limitations (Non-Blocking, Previously Documented)
- `keyMode: "auto"` remains server-escrowed (disclosed clearly in UI).
- No automatic TTL/expiration on `oauthBinding` or individual `syncTokenHashes`, and no per-device token revocation endpoint.
- No monotonic version counter against stale `backupPayload` replay by a compromised `syncToken` holder.

---

## 6. Final Git State
- **Branch:** `ai-bridge/setup`
- **HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa`
- **Staged:** `0`
- **Modified in Phase 5 (all already in unstaged set):** `src/components/SettingsModal.tsx`, `server/epilod-sync/src/index.js`, `server/epilod-sync/test/oauth.test.js`
- **New report:** `docs/qa/EPILOD_OAUTH_SECURITY_HARDENING_REPORT.md`
- No staging, commits, push, deploy, secret changes, stash, reset, or clean performed.
