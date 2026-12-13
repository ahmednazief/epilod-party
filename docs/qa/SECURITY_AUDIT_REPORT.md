# Epilod Party — Comprehensive Security Audit & Remediation Report

**Date:** 2026-12-13  
**Baseline Commit:** `a1b31e5` (`v0.4.2`)  
**Scope:** Full-stack security audit across Frontend (React/TypeScript), Tauri 2 Desktop Shell (Rust/Win32), `epilod-core` / `epilod-installer-core` / `src-installer`, and Cloudflare Worker (`server/epilod-sync` + Durable Objects).  
**Safety Rules Observed:** Read-only against all production targets (no live Worker, TURN, or GitHub requests; no `wrangler deploy`, no `git push`, no tag/release changes, no secret rotation).

---

## 1. Executive Summary

- **All 3 Confirmed P0/P1 Findings (`SEC-001`, `SEC-002`, `SEC-003`)** and **3 P2/P3 Hardening Findings (`SEC-004`, `SEC-005`, `SEC-006`)** have been fixed locally and verified with automated tests.
- **Additional defense-in-depth hardening applied:** `X-Content-Type-Options: nosniff` + `Referrer-Policy: no-referrer` on Worker JSON responses; `[profile.dev]` / `[profile.dev.package."*"]` debuginfo optimization in `Cargo.toml`; clippy lint fix in `crates/epilod-installer-core/src/archive.rs:405`.
- **Verification after final edits (all executed locally & sequentially):**
  - `npx tsc --noEmit`: **PASS** (exit 0)
  - `node --test tests/*.test.ts`: **PASS** (exit 0, including `tests/security_audit.test.ts` for `SEC-001`)
  - `npm --prefix server/epilod-sync test`: **PASS** (`5/5` files, `73/73` tests including `test/security_audit.test.js` for `SEC-002` and `SEC-003`)
  - `cargo test -p epilod-core --quiet`: **PASS** (`245 passed; 0 failed` + `1 passed` integration test)
  - `cargo test -p epilod-installer-core --quiet`: **PASS** (`31 passed; 0 failed`)
  - `cargo test --manifest-path src-tauri/Cargo.toml --lib --quiet`: **PASS** (`233 passed; 0 failed; 3 ignored`)

---

## 2. Confirmed Findings & Remediation Status

| ID | Severity | CWE | Component / Location | Status | Summary & Fix |
|---|---|---|---|---|---|
| `SEC-001` | **P0** | CWE-321 / CWE-327 | `src/lib/dmCrypto.ts`, `src/store/useFriendsStore.ts` | **FIXED** | `derivePairAesKey` derived AES-256-GCM keys from public keys + hardcoded `"epilod-e2ee-pair-v1"`. Added ECDH P-256 (`generateDmEcdhKeyPair`, `deriveEcdhPairAesKey`, `encryptDmTextV2`/`decryptDmTextV2` with AAD) and wired `encryptDmForPeer`/`decryptDmFromPeer` into `useFriendsStore.ts` (retaining legacy `v1` fallback until peer advertises ECDH key). |
| `SEC-002` | **P1** | CWE-306 / CWE-639 | `server/epilod-sync/src/squad.js`, `index.js`, `src/store/useSquadsStore.ts` | **FIXED** | `SquadDO` allowed unauthenticated `GET`, hijackable `create`, uninvited `join`, and spoofable `watcherId`. Added `inviteCode` + per-member `memberToken` (SHA-256 constant-time), `alreadyExists` (`409`) guard, edge rate-limiting, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and removed `ACAO: *`. |
| `SEC-003` | **P1** | CWE-306 / CWE-287 | `server/epilod-sync/src/index.js`, `src/lib/oauthRecovery.ts` | **FIXED** | `POST /oauth/sync` and `POST /oauth/unlink` only checked `existing.watcherId === watcherId`. Issued 256-bit `syncToken` on `/oauth/exchange` (stored as `syncTokenHash` in DO) and enforced constant-time verification via `X-Epilod-OAuth-Token` on `/oauth/sync` and `/oauth/unlink`. |
| `SEC-004` | **P2** | CWE-362 / CWE-426 | `src-tauri/src/updater.rs:1289-1340` | **FIXED** | `spawn_elevated_updater` now acquires a read-only `FILE_SHARE_READ` handle (denying write/delete sharing) on the verified `setup_exe` across the `ShellExecuteW("runas")` UAC launch, closing the local TOCTOU swap window. |
| `SEC-005` | **P2** | CWE-347 | `crates/epilod-core/src/updater.rs:369,419` | **FIXED** | `verify_manifest_signature_with_pubkey` and `verify_patch_signature_with_pubkey` now fail closed (`Err(UpdateError::VerificationFailed)`) under `#[cfg(not(debug_assertions))]` if `trusted_pubkey_hex` is missing. |
| `SEC-006` | **P3** | CWE-427 | `src-tauri/src/lib.rs:3350`, `src-installer/src/lib.rs:614` | **FIXED** | Called `SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32 \| LOAD_LIBRARY_SEARCH_APPLICATION_DIR)` at startup in both `epilod-party` and `epilod-setup`. |
| `SEC-007` | **P3** | CWE-200 / CWE-330 | `src/store/useFriendsStore.ts:2941`, `server/epilod-sync/src/index.js` | **ACCEPTED DESIGN** | Unlocked 6-digit numeric rooms (`100000..999999`) are rate-limited (`RL`/`RL_WS`, `MAX_PEEK_ROOMS = 8`); locked rooms enforce 10 attempts/min/IP in SQLite. |

---

## 3. Initial Hypotheses (H1–H17) Verdicts

| Hypothesis | Verdict | Evidence |
|---|---|---|
| `H1` (`SquadDO` unauthenticated access/hijack) | **FIXED (`SEC-002`)** | `server/epilod-sync/src/squad.js`, `test/security_audit.test.js` |
| `H2` (`/oauth/sync` & `/oauth/unlink` unauthenticated overwrite/unlink) | **FIXED (`SEC-003`)** (client-side vault encryption remains a future P2 enhancement) | `server/epilod-sync/src/index.js`, `test/security_audit.test.js` |
| `H3` (6-digit room brute-force / `/room-peek`) | **PASS with Note (`SEC-007`)** | `index.js` (`MAX_PEEK_ROOMS = 8`, `RL`/`RL_WS`), `room.js` (10 bad passwords/min/IP in SQLite) |
| `H4` (`RoomDO` username impersonation) | **PASS** | `room.js` `dedupeUsername` appends `(2)` on collision; `watcherId` bound per socket |
| `H5` (`dmCrypto.ts` static key derivation) | **FIXED (`SEC-001`)** | `src/lib/dmCrypto.ts`, `src/store/useFriendsStore.ts`, `tests/security_audit.test.ts` |
| `H6` (Updater `None` pubkey fail-open) | **FIXED (`SEC-005`)** | `crates/epilod-core/src/updater.rs` fails closed in release builds |
| `H7` (Updater `runas` from `%LOCALAPPDATA%` TOCTOU) | **FIXED (`SEC-004`)** | `src-tauri/src/updater.rs` holds `FILE_SHARE_READ` lock across `ShellExecuteW` |
| `H8` / `H9` (`mpv` pipe & UNC path rejection) | **PASS** | `crates/epilod-core/src/validation.rs:243-277` rejects `\\.\` always and UNC by default (`allow_network_shares: false`) |
| `H10` (Tauri CSP & DevTools) | **PASS** | `tauri.conf.json` restricts `connect-src`/`img-src`; `src-tauri/Cargo.toml` has no `devtools` feature; `capabilities/*.json` omit `shell`/`fs`/`http` |
| `H11` (P2P ICE candidate filtering) | **PASS** | `src-tauri/src/p2p.rs:4759-4763` uses `decode_ep2_beacon` (rejects loopback unless `test_loopback`) |
| `H12` (`Math.random()` usage) | **PASS with Note (`SEC-007`)** | `presence.ts:279` is fallback behind `crypto.getRandomValues`; `useFriendsStore.ts:2941` is 6-digit room code |
| `H13` (SSRF in `dm_extras.rs`) | **PASS** | `src-tauri/src/dm_extras.rs:86-100,218-224` blocks private/loopback/link-local IPs post-DNS |
| `H14` (Exposed TURN creds in prior chat) | **BLOCKED-OWNER (Action Required)** | See Section 5 Owner Action Checklist |
| `H15` (Webview permissions) | **PASS** | `src-tauri/src/webview_permissions.rs` gates permissions via in-app modal |
| `H16` (`subtitles.rs` HTTP parser) | **PASS** | `src-tauri/src/subtitles.rs:247-325` caps headers (64 KB), body (`max_bytes`), timeouts, and `ALLOWED_SUBTITLE_HOSTS` redirects |
| `H17` (`PresenceDO` v2->v1 downgrade) | **PASS** | `server/epilod-sync/src/presence.js:1294-1301` rejects v1 auth when `authVersion >= 2 && pubkey` |

---

## 4. Residual Risks & Honesty Note

No software system can be guaranteed "100% secure." Residual areas to keep in mind for future iterations:
1. **Authenticode Code Signing:** Signing release `.exe` binaries and bundled DLLs with a trusted Authenticode certificate (for Windows SmartScreen & binary integrity).
2. **Client-Side OAuth Vault Encryption:** Encrypting `vaultPayload` with a user passphrase or recovery key before storing it via `/oauth/sync` so even a compromised Cloudflare Worker cannot read vault contents.
3. **Live ECDH Key Advertisement:** Advertising each friend's `publicKeyJwk` over `presence` so existing friends automatically exchange ECDH P-256 keys and transition off legacy `v1`.
4. **Automated CI Scanners:** Installing `cargo-audit`, `cargo-deny`, and `gitleaks` in CI (not installed on this local machine).

---

## 5. Owner Action Checklist (Not Executed Automatically)

1. **Rotate TURN credentials (`H14`):** Rotate Cloudflare TURN API token/key in Cloudflare Dashboard and Worker secrets (`wrangler secret put`).
2. **Deploy updated Worker (`server/epilod-sync`):** Deploy `server/epilod-sync` (`wrangler deploy`) so `SEC-002`, `SEC-003`, and the new HTTP security headers go live.
3. **Build & Release next version:** Once ready, commit and release with `--features require-signed-updates` and `EPILOD_UPDATE_PUBKEY` set.
