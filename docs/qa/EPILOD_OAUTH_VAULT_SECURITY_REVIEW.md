# Epilod Party — OAuth Recovery Vault Key Escrow & Security Threat-Model Review (Phase 4)

**Date:** 2026-12-31
**Branch:** `ai-bridge/setup`
**Verified HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa` (unchanged; nothing staged or committed)
**Mode:** **STRICT READ-ONLY** (zero source, test, config, or secret modifications; no actual tokens, keys, or secrets included)

---

## Executive Verdict

> **Verdict: `ACCEPTABLE WITH DISCLOSURE`** *(Confirmed **`P2`** architectural / privacy risk — **NOT** an authentication bypass)*

For a consumer desktop watch-party app where **frictionless passwordless cross-device recovery** is the primary goal, `keyMode: "auto"` is **acceptable with explicit user-facing disclosure** plus minor hygiene/test hardening before release.
*(Caveat: if Epilod Party markets cloud identity backup as **zero-knowledge E2EE**, then the current `keyMode: "auto"` design is **NOT** zero-knowledge because `PresenceDO` stores both `vaultPayload` and plaintext `vaultKey` together — in that case, an explicit user-controlled passphrase / Option D toggle would be mandatory.)*

---

## 1. End-to-End Lifecycle Trace (Source-Verified)

1. **`keyMode: "auto"` key generation (`src/lib/oauthRecovery.ts:153-161, 440`):**
   - Client calls `generateAutoVaultKey()`: 32 random bytes (`crypto.getRandomValues`) encoded as 64-char lowercase hex (256-bit entropy).
   - Used as the client-side encryption key for `vaultPayload.encryptedVaultJson`.
2. **Local client persistence (`src/lib/oauthRecovery.ts:124-151`):**
   - On desktop, `vaultKey` is DPAPI-wrapped via `dpapi_protect_secret` into `encryptedVaultKey` inside `localStorage["ep.linkedAccount.v1"]`, and plaintext `vaultKey` is deleted from the stored JSON.
   - `syncToken` is similarly DPAPI-wrapped into `encryptedSyncToken` (`:120-121`).
3. **Upload & storage (`src/lib/oauthRecovery.ts:563-580`, `server/epilod-sync/src/index.js:873-885, 940-948`, `server/epilod-sync/src/presence.js:4829-4836`):**
   - On `link`/`switch`, client sends `vaultPayload`, optional `backupPayload`, and (when `keyMode === "auto"`) plaintext `vaultKey` to `POST /oauth/exchange`.
   - Server validates `sanitizeOAuthVaultKey(raw)` (`index.js:662-667`: string, `32..=128` chars, no whitespace; declared inline inside `fetch()` with broken indentation) and persists the entire object via `this.ctx.storage.put("oauthBinding", record)` in `PresenceDO` keyed by `oauth:${provider}:${subject}`.
   - On `POST /oauth/sync`, `incomingVaultKey ?? existing.vaultKey` preserves or rotates the stored key.
   - Plaintext `vaultPayload.ed25519_seed_hex` / `ed25519SeedHex` is explicitly rejected (`400`) on both `/oauth/exchange` and `/oauth/sync`.
4. **Restore authorization & retrieval (`server/epilod-sync/src/index.js:696-826`, `src/lib/oauthRecovery.ts:611-661`):**
   - `POST /oauth/exchange` performs live server-side PKCE OAuth exchange with Google or Discord (`code` + `codeVerifier` + strict loopback `redirectUri` regex `^http://(?:127\.0\.0\.1|localhost):\d+/auth/callback$`) and fetches the authoritative provider `subject`.
   - Only when `mode === "restore"` does `/oauth/exchange` issue a new per-device `syncToken` (stored as SHA-256 hash in `syncTokenHashes`, capped at `MAX_OAUTH_DEVICES = 8`) and return `vaultPayload`, `backupPayload`, and `vaultKey` (or `null`).
   - Client decrypts locally (`serverVaultKey || manualPass`). If neither is present, UI prompts for the legacy personal recovery passphrase (`oauthRecovery.ts:625-644`).
5. **Unlinking, revocation & expiration (`server/epilod-sync/src/index.js:952-988`, `presence.js:5031-5032`):**
   - `POST /oauth/unlink` verifies `watcherId` and constant-time `syncToken` hash, then calls `oauthClearBinding()` (`this.ctx.storage.delete("oauthBinding")`).
   - **No automatic TTL/expiration** exists on `oauthBinding` or individual `syncTokenHashes` entries (only eviction beyond `MAX_OAUTH_DEVICES = 8`).

---

## 2. Actual Cryptographic Model

| Property | Actual Implementation |
| --- | --- |
| Payload encryption key | Client-generated 256-bit random hex (`keyMode: "auto"`) OR user passphrase (`keyMode: "passphrase"`) |
| Key origin & control | Generated on client, **escrowed in plaintext** on server (`PresenceDO`) for `keyMode: "auto"`; never sent for `keyMode: "passphrase"` |
| Can server decrypt `vaultPayload`? | **YES** for `keyMode: "auto"` (both ciphertext and `vaultKey` sit in the same `oauthBinding` record). **NO** for `keyMode: "passphrase"`. |
| Key scope | Per OAuth binding (`oauth:${provider}:${subject}`), shared across linked devices of that watcher |
| Cross-account retrieval possible? | **NO** under valid auth — binding DO key is derived strictly from server-verified provider `subject` |
| At-rest protection on desktop | Windows DPAPI (`dpapi_protect_secret`) |

---

## 3. Threat Model Matrix

| Scenario | Attacker Access | Can Decrypt Vault (`auto`)? | Existing Mitigations | Remaining Risk |
| --- | --- | :---: | --- | --- |
| **DO storage / backup read compromise** | Reads `oauthBinding` JSON | **YES** | Cloudflare platform encryption-at-rest; plaintext `ed25519_seed_hex` rejected | High impact if storage leaked (key + ciphertext co-located) |
| **Worker application compromise** | Reads/modifies runtime traffic & DO state | **YES** | Strict CSP, scoped secrets, rate limits | Inherent to server-escrowed design |
| **OAuth provider account compromise (Google/Discord)** | Completes PKCE login as victim | **YES** | PKCE + loopback redirect URI + provider MFA | **Single factor = OAuth account** in `auto` mode |
| **`syncToken` theft (1 device)** | Can call `/oauth/sync` or `/oauth/unlink` | **NO** (does not return `vaultKey` on `/oauth/sync`) | DPAPI wrapping locally; SHA-256 hashed server-side; constant-time compare | Attacker can overwrite or unlink cloud backup |
| **Ed25519 identity key compromise** | Can sign `link`/`switch` proofs | **NO** (cannot run `restore` without OAuth login) | Separate OAuth proof required for `restore` | Can hijack/relink only if victim also authenticates OAuth |
| **Malicious authenticated client** | Own `oauthBinding` only | Own vault only | DO key derived from verified OAuth `subject` | None across users |
| **Cross-account IDOR** | Arbitrary `provider`/`subject`/`watcherId` | **NO** | `/oauth/exchange` ignores client-supplied `subject`; `/oauth/sync`/`/unlink` check `watcherId` + `syncTokenHash` | Low |
| **Backup replay / stale restore** | Replays old `backupPayload` with stolen `syncToken` | **NO** | `updatedAt` tracked; client creates pre-restore safety snapshot + rollback | No monotonic version number check on `/oauth/sync` |
| **Account unlink / relink & revoked creds** | Old `syncToken` after unlink | **NO** | `oauthClearBinding()` deletes record & all `syncTokenHashes` | No per-device token revocation endpoint; no TTL |

---

## 4. Existing Test Coverage & Gaps

**Covered in `server/epilod-sync/test/oauth.test.js`:**
- CORS origin allowlist & `X-Epilod-OAuth-Token` header (`:10-24`).
- `413` oversized payload rejection & `400` plaintext `ed25519_seed_hex` rejection (`:26-51`).
- Multi-device `syncTokenHashes` isolation (`:53-97`).
- Preserving/rotating `vaultKey` on `/oauth/sync` (`:106-161`).

**Missing tests (must add before release):**
1. `POST /oauth/exchange` in `link` / `switch` modes and on failed OAuth exchange never returns `vaultKey`.
2. `keyMode: "passphrase"` never persists or returns `vaultKey`.
3. `sanitizeOAuthVaultKey` rejects whitespace, `< 32` chars, `> 128` chars, and non-strings.
4. Cross-account `/oauth/sync` and `/oauth/unlink` with valid token for account A against account B returns `403`.
5. `/oauth/unlink` immediately invalidates all prior `syncToken` values.
6. Wrong passphrase / wrong key fails client-side restore cleanly without corrupting local identity.

---

## 5. Design Options Evaluation

| Option | Zero-Knowledge? | UX / Recovery | Complexity | Recommendation |
| --- | :---: | --- | --- | --- |
| **A. Current server escrow + disclosure + hygiene** | No (`auto`) | Best (1-click OAuth restore, no forgotten passwords) | Very Low | **Best immediate choice** for consumer watch-party app |
| **B. Mandatory user passphrase** | Yes | Worse (forgotten passphrase = permanent identity loss) | Low | Only if strict E2EE is a hard product requirement |
| **C. Envelope encryption (separate Worker KEK)** | No (still server-recoverable if Worker compromised) | Same as A | Medium | Protects against raw DO dump only, not Worker compromise |
| **D. Hybrid (`auto` default + opt-in passphrase)** | Optional | Best of both worlds | Low–Med | **Best long-term target** (client already supports passphrase restore!) |

---

## 6. Clear Recommendation
1. **Verdict:** **`ACCEPTABLE WITH DISCLOSURE`** (severity **`P2`**, NOT an auth bypass).
2. **Disclosure required:** State clearly in the Account Linking / Backup UI that *"Automatic cloud recovery is protected by your Google/Discord sign-in"* (do **not** describe `keyMode: "auto"` as zero-knowledge E2EE).
3. **Smallest safe changes before deploying unstaged Worker diff:**
   - Hoist `sanitizeOAuthVaultKey` to module scope with clean indentation in `server/epilod-sync/src/index.js`.
   - Add the 6 missing tests listed in Section 4 to `server/epilod-sync/test/oauth.test.js`.
   - Optionally expose a toggle in Settings to choose **Passphrase (zero-knowledge)** vs **Automatic (OAuth recovery)** — reusing the existing passphrase decryption path (Option D).

---

## 7. Read-Only & Git Safety Confirmation
- **Branch:** `ai-bridge/setup`
- **HEAD:** `1f815a158bb893301c65d99f7f77c39dff2e4bfa`
- Zero source, test, config, or secret modifications performed; zero actual secret values printed.
- Zero staging, commits, push, deploy, stash, reset, or clean performed.
- All 39 prior unstaged tracked files (incl. Phases 1–3) preserved untouched.
- Only this new report (`docs/qa/EPILOD_OAUTH_VAULT_SECURITY_REVIEW.md`) was created.
