# Epilod Party — Phase 02 Identity, OAuth Accounts, Membership & Legacy Migration Findings (`v0.4.3`)

**Audit Phase:** Phase 02 (Batch 1)  
**Domains Covered:** `D02` (Identity, Accounts & Profiles), `D03` (Membership, Licensing & Legacy Migration), `D39` (Ownership & Entitlement Rules)  
**Baseline Commit:** `4f5b24c`  
**Constraint Verification:** Strictly READ-ONLY; zero modifications to `%APPDATA%\EpilodParty`, real identities, Friend Tags, or production Cloudflare DOs.

---

## 1. Executive Summary of Implemented vs. `N/A` Surfaces (`v0.4.3`)

| Surface | Status in `v0.4.3` | Runtime/Unit Test Status | Verdict |
| --- | --- | --- | --- |
| Local DPAPI Ed25519 Watcher Identity (`identity.v2.dpapi`) & Friend Tag | Implemented (`presence.rs`, `presence.ts`, `presence.js`) | `presence::tests` + `friendsAndDm.test.ts` + `room.test.js` passed (`phase01-*.txt`) | `PARTIAL` *(live EXE upgrade & OS-reinstall blocked per `BLK-003`)* |
| Legacy `v1 → v2` Ed25519 Identity Migration | Implemented (`presence.js:1303-1346`, `presence.rs`) | Verified in `security.test.js` & `presence::tests` | `PARTIAL` *(multi-device v1 client lockout gap)* |
| Google & Discord OAuth Account Linking & Cloud Vault Recovery | Implemented (`oauth.rs`, `oauthRecovery.ts`, `/oauth/*`) | `oauth.rs` unit tests only; **ZERO** Worker `/oauth/*` or E2E CORS tests! | `FAIL` (`DEF-004`, `DEF-009`, `DEF-013`, `DEF-015`, `DEF-016`, `DEF-017`) |
| `VERIFIED_WATCHER_IDS` Verification Badge Registry | Implemented (`verifiedUsers.ts`, `VerifiedBadge.tsx`) | Zero tests | `FAIL` (`DEF-010`: spoofable via room `~EP2:WT:` watcher cards) |
| Watch Squad & Watch-Together Session Membership | Implemented (`squad.js`, `useSquadsStore.ts`, `watchTogether.ts`, `presence.js`) | `watchTogether.test.mjs` passed (`7/7`); **ZERO** `SquadDO` tests | `FAIL` (`DEF-003`, `DEF-008`) |
| Encrypted Local Backup (`.epilodbackup`) & Legacy Pref Migrations | Implemented (`dataBackup.ts`, `backupIdentitySanitize.ts`, `backupTransactional.ts`, `notificationPrefs.ts`, `voicePeerOverrides.ts`) | `backupSecurity.test.ts`, `notificationPrefs.test.mjs`, `backup_crypto` passed | `PARTIAL` *(OAuth restore bypasses transactional wrapper for vault)* |
| Commercial Paid Membership / Subscription / License Keys | **Not Implemented in `v0.4.3`** (verified zero billing/Stripe/Paddle/license-key/entitlement-tier code across entire repo) | `N/A` | `N/A` *(See Section 4 Pre-Implementation Security Readiness Checklist)* |

---

## 2. Confirmed Phase 02 Defects

### `DEF-015` [`P1` High — `D02` / `D03` / `D10`] Non-Atomic OAuth Restore Overwrites DPAPI Vault Before Validation, Without Rollback, Room Disconnect, or Account-Scoped State Wipe
- **Location:** [oauthRecovery.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/lib/oauthRecovery.ts#L269-L311), [presence.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/presence.rs) (`restore_dpapi_identity_from_backup`)
- **Root Cause:**
  1. `runOAuthAccountAction` (`mode: "restore"`) invokes `presence_restore_vault_identity` (immediately overwriting `%APPDATA%\EpilodParty\identity.v2.dpapi` on disk) **before** validating `exJson.backupPayload` via `parseAndValidateBackup` and applying `applyBackupEnvelope`. If backup parsing or restore throws, the user's previous local identity vault has already been destroyed with zero rollback and no pre-restore `storage_create_snapshot`.
  2. Restoring an account while inside an active Watch Room or Voice session does **not** disconnect `RoomDO`/`p2p`/`voice`, leaving Room/Voice running on the previous identity while `PresenceDO` switches to the restored identity.
  3. Account switching/restoring does **not** clear account-bound `localStorage` keys excluded from `SETTINGS_STORAGE_KEYS` (`ep.dmEcdh.v1`, `ep.peerEcdhPub.v1`, `ep.dmDrafts.v1`, `ep.dmOutbox.v1`, `ep.dmBookmarks.v1`, `ep.watchSquads.v1`, `ep.watchSquadTokens.v1`), causing cross-account secret and data leakage on the same Windows machine.
- **Remediation:** Validate `vaultPayload` AND `backupPayload` completely first; create an automatic pre-restore snapshot (including previous vault backup in RAM/temp for rollback); disconnect active Room/Voice cleanly; clear all non-migrated account-scoped keys (`dmEcdh`, `dmDrafts`, `dmOutbox`, `watchSquadTokens`); only commit the new vault atomically with rollback on failure.

### `DEF-016` [`P2` Medium — `D02` / `D03`] Multi-Device OAuth Restore Rotates Single `syncTokenHash`, Silently Breaking Sync/Unlink on Previously Linked Devices
- **Location:** [index.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/index.js#L495-L500), [oauthRecovery.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/lib/oauthRecovery.ts#L318-L371)
- **Root Cause:** `PresenceDO` stores a single scalar `syncTokenHash` on `oauthBinding`. When Device B executes `mode: "restore"`, `/oauth/exchange` replaces `syncTokenHash` with a new token. Device A retains the old `syncToken` in `ep.linkedAccount.v1`, causing all future `/oauth/sync` and `/oauth/unlink` calls from Device A to fail with `403 Invalid OAuth sync token`.
- **Remediation:** Maintain a bounded per-device token map (keyed by `deviceId`, capped at e.g. 8 devices) with explicit per-device revocation, or authenticate `/oauth/sync` via Ed25519 signature of the bound `watcherId`.

### `DEF-017` [`P3` Low — `D02` / `D38`] Partial Google OAuth UI Exposure, Hardcoded `"Discord unlinked."` Copy, and Stale `"0.1.5"` Fallback Version
- **Location:** [SettingsModal.tsx](file:///d:/My%20Projects/Applications/Epilod-Party/src/components/SettingsModal.tsx#L2437-L2620)
- **Root Cause:** Backend (`index.js`, `oauth.rs`) and `oauthRecovery.ts` fully implement Google OAuth, but `SettingsModal.tsx` only wires Discord UI actions, unconditionally displays `"Discord unlinked."` on unlink regardless of `linkedAccount.provider`, and falls back to hardcoded `"0.1.5"` instead of the actual build version (`0.4.3`) when `updateStatus?.currentVersion` is unavailable.

### Cross-Referenced Phase 01 Defects Directly Affecting Phase 02
- **`DEF-004` (`P1`):** Plaintext `ed25519_seed_hex` exported to WebView JS & stored unencrypted on server in OAuth binding; unencrypted `backupPayload` uploaded; no Ed25519 ownership proof on `/oauth/exchange`.
- **`DEF-009` (`P1`):** `/oauth/sync` & `/oauth/unlink` blocked by CORS preflight (`X-Epilod-OAuth-Token` missing from `Access-Control-Allow-Headers`); `unlinkLinkedAccount` swallows errors and leaves server binding orphaned.
- **`DEF-010` (`P2`):** `VerifiedBadge` spoofable in rooms via unauthenticated `~EP2:WT:` watcher cards.
- **`DEF-013` (`P3`):** Loopback OAuth single-accept DoS on `127.0.0.1` ports `53682–53684`.

---

## 3. Legacy Migration Edge-Case Evaluation (21-Point Checklist)

Evaluated across the implemented migration paths (`v1 → v2` Ed25519 upgrade, OAuth cloud restore, `.epilodbackup` merge/replace, and legacy pref migrations):

| # | Migration Edge Case | Implemented Path Behavior | Status |
| --- | --- | --- | --- |
| 1 | Legacy identity detection | `presence.rs` detects v1 vault/legacy secret; `presence.js:1303` detects `authVersion < 2` | `PASS` (unit/DO) |
| 2 | Atomic old-to-new mapping | `presence.js:1330-1345` upgrades `auth_version = 2` and clears `secret_hash` in one SQL statement | `PASS` (DO) |
| 3 | Friend Tag preservation across upgrade/rename | `presence.js:659-666` preserves `oldTag` on transient shard errors; `presence.rs` retries transient file locks (`3×25ms`) | `PASS` (unit/DO) |
| 4 | Interrupted / partial migration | `.epilodbackup` uses `runTransactionalRestore`; **OAuth restore does NOT** (`DEF-015`) | `FAIL` (`DEF-015`) |
| 5 | Migration rollback | `applyBackupEnvelope` rolls back `localStorage`/stores; **OAuth restore cannot roll back DPAPI vault** (`DEF-015`) | `FAIL` (`DEF-015`) |
| 6 | Duplicate / repeated migration (idempotency) | `v1→v2` rejects subsequent v1 auth (`4003`); OAuth `link` checks `existing.watcherId !== watcherId` (`409 conflict`) | `PARTIAL` |
| 7 | Existing new identity conflict | OAuth returns `409 conflict` unless `mode: "switch"` (`index.js:518-529`); `SettingsModal` offers restore vs overwrite | `PARTIAL` *(no runtime E2E)* |
| 8 | Multi-device migration | Upgrading Device A to v2 locks out Device B on v1; OAuth restore on Device B breaks Device A `syncToken` (`DEF-016`) | `FAIL` (`DEF-016`) |
| 9 | Migration after reinstall / clearing local data | Requires `.epilodbackup` or OAuth restore (cannot test live reinstall under `BLK-003`) | `BLOCKED` (`BLK-003`) |
| 10 | Offline / server-unavailable migration | `oauthRecovery.ts` fails cleanly on 10s timeout; `v1→v2` waits for next online connect without wiping local vault | `PARTIAL` |
| 11 | Legacy preference migrations | `notificationPrefs.ts` & `voicePeerOverrides.ts` tested in `notificationPrefs.test.mjs` | `PASS` (unit) |
| 12 | Paid membership ownership / expiration / revocation / license replay / forgery | Commercial paid membership/licensing is not implemented in `v0.4.3` | `N/A` |

---

## 4. Future Paid Membership & Legacy Migration Security Readiness Checklist

When Epilod Party introduces commercial memberships or licensing in a future release, enforce these non-negotiable architectural controls from day one:
1. **Server-Authoritative Entitlements Only:** Never store mutable membership tiers or verified status in `localStorage` or client-side hardcoded sets (unlike `VERIFIED_WATCHER_IDS`). Issue short-lived, server-signed Ed25519 entitlement tokens bound to `watcherId` + `exp` + `tier` + `jti`.
2. **Cryptographic Ownership Proof on Migration:** Legacy-to-new membership migration MUST require cryptographic proof of BOTH the legacy identity (e.g., legacy secret/key or verified receipt) AND the destination Ed25519 `watcherId` (signed challenge).
3. **Atomic Idempotent Ledger:** Record migrations in a single Durable Object / D1 transaction keyed by `legacy_id` with unique constraint + state machine (`pending → committed`), guaranteeing zero duplicate grants, zero lost expiration dates, and safe retries on network failure.
4. **Preserve Expiration & Audit Trail:** Copy exact UTC `expires_at_ms` without extending or truncating; maintain immutable revocation/migration audit records; support multi-device entitlement refresh via Ed25519-authenticated `PresenceDO` session without revoking sibling devices.
5. **Graceful Offline Cache Window:** Allow signed entitlement tokens with a bounded offline grace period (e.g., 24–72h) verified against an embedded server public key, failing closed cleanly after expiration.
