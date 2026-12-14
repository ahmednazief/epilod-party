# Epilod Party — Phase 01 Security & Test Infrastructure Audit Findings (`v0.4.3`)

**Audit Phase:** Phase 01 (Batch 1)  
**Domains Covered:** `D01` (Security 1.1–1.7), `D26` (Diagnostics Security), `D35` (Automated Testing & QA Infrastructure)  
**Baseline Commit:** `4f5b24c`  
**Raw Evidence Logs:**
- [phase01-tsc.txt](file:///d:/My%20Projects/Applications/Epilod-Party/docs/audits/master-audit/evidence/test-logs/phase01-tsc.txt)
- [phase01-fe-tests.txt](file:///d:/My%20Projects/Applications/Epilod-Party/docs/audits/master-audit/evidence/test-logs/phase01-fe-tests.txt)
- [phase01-lib-tests.txt](file:///d:/My%20Projects/Applications/Epilod-Party/docs/audits/master-audit/evidence/test-logs/phase01-lib-tests.txt)
- [phase01-worker-tests.txt](file:///d:/My%20Projects/Applications/Epilod-Party/docs/audits/master-audit/evidence/test-logs/phase01-worker-tests.txt)
- [phase01-cargo-tests.txt](file:///d:/My%20Projects/Applications/Epilod-Party/docs/audits/master-audit/evidence/test-logs/phase01-cargo-tests.txt)
- [phase01-npm-audit.txt](file:///d:/My Projects/Applications/Epilod-Party/docs/audits/master-audit/evidence/test-logs/phase01-npm-audit.txt)
- [phase01-worker-npm-audit.txt](file:///d:/My Projects/Applications/Epilod-Party/docs/audits/master-audit/evidence/test-logs/phase01-worker-npm-audit.txt)

---

## 1. Automated Test Execution & Test Infrastructure Audit (`D35`)

### 1.1 Executed Test Suites (Independent Verification)
| Suite | Command | Result | Exact Counts | Verdict |
| --- | --- | --- | --- | --- |
| Main TypeScript | `npx tsc --noEmit` | Exit `0` | 0 errors | `PASS` |
| Installer TypeScript | `npx tsc -p installer/tsconfig.json --noEmit` | Exit `0` | 0 errors | `PASS` |
| Frontend Tests (`tests/*.test.ts`) | `node --test tests/*.test.ts` (38 files) | Exit `0` | `238` pass, `0` fail, `0` skipped | `PARTIAL` *(16/38 files are regex-only!)* |
| Frontend Lib Tests (`src/lib/*.test.mjs`) | `node --test src/lib/*.test.mjs` (9 files) | Exit `0` | `67` pass, `0` fail | `PASS` |
| Cloudflare Worker (`server/epilod-sync`) | `npm test` (Vitest Miniflare, 5 files) | Exit `0` | `73` pass, `0` fail *(emits teardown RPC warning)* | `PASS` |
| Rust Workspace (`cargo test --workspace`) | `cargo test --workspace -- --test-threads=4` | Exit `0` | `515` pass (`246` core, `31` inst-core, `234` tauri, `4` installer), `0` fail, **`3` ignored** | `PARTIAL` *(3 long-run/live tests ignored)* |
| Root `npm audit` | `npm audit` | Exit `0` | `0` vulnerabilities | `PASS` |
| Worker `npm audit` | `npm audit` (`server/epilod-sync`) | Exit `1` | **`7` high severity** (`undici`, `ws`, `zod` in devDeps) | `FAIL` *(devDeps only)* |

### 1.2 Test Infrastructure Quality Defects (`D35`)
- **`DEF-011` (`P2` / `D35` — Over-Reliance on Source-Regex Tests & Zero Mounted React DOM / E2E Harness):**
  - Classification of all **38** `tests/*.test.ts` files:
    - **`16 / 38` (`42.1%`) `SOURCE_REGEX_ONLY`** (`chat`, `episodeSwitchHarness`, `friendsAndDm`, `installerUi`, `menuIconsAndSubmenus`, `onlineSubtitles`, `persistenceAndIdentity`, `reactions`, `reliabilityFixes`, `skipIntro`, `sourceAlignment`, `syncAndPlaylist`, `updaterUi`, `uxAndBundle`, `voice`, `voice_audit`). These read source files via `readFileSync` and match regexes; they do **not** execute React components, Zustand stores, or runtime IPC!
    - **`10 / 38` (`26.3%`) `STANDALONE_OR_MOCK`** (`audioDelay`, `inviteAndContinue`, `partyDisconnectAndAutoOpen`, `partyInvites`, `queue`, `ratings`, `recentRooms`, `resume`, `roomControl`, `seriesProgress`).
    - **`8 / 38` (`21.1%`) `HYBRID_SRC_AND_REGEX`**, **`4 / 38` (`10.5%`) `REAL_SRC_IMPORT`**.
  - **Consequence:** A `238/238` green run in `tests/*.test.ts` creates false confidence — for example, broken CORS preflights on `/squad` and `/oauth/sync` (`DEF-008`, `DEF-009`), broken `inviteCode` handling in `useSquadsStore`, and broken `dmCrypto.ts` v1 E2EE all escaped undetected!
  - **Ignored Rust Tests (3):** `p2p::tests::two_peer_voice_15min_soak_test`, `p2p::tests::voice_60min_multi_peer_stress_test`, `subtitles::tests::live_search_and_download_movie_and_series_subtitles`.
  - **Vitest Teardown Warning:** `server/epilod-sync` emits `EnvironmentTeardownError: [vitest-worker]: Closing rpc while "resolve" was pending` after all 73 tests pass (`phase01-worker-tests.txt`).

---

## 2. Confirmed Security Defects (`D01` 1.1–1.7 & `D26`)

### `DEF-001` [`P1` High — `D01.5` Cryptography / `D07`] Silent Downgrade to Broken "E2EE" v1 Derived Only from Public Keys
- **Location:** [dmCrypto.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/lib/dmCrypto.ts#L202-L214), [dmCrypto.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/lib/dmCrypto.ts#L268-L286)
- **Root Cause:** `encryptDmForPeer()` silently falls back to `derivePairAesKey(myEdPubHex, peerEdPubHex, "epilod-e2ee-pair-v1")` whenever `peerEcdh` is not yet cached locally. `derivePairAesKey` hashes **only the two public Ed25519 keys + a hardcoded string** into an AES-GCM key.
- **Exploitability & Impact:** High. `PresenceDO` (and any peer or observer knowing both public keys) can deterministically derive the exact AES-GCM key and decrypt all v1 DMs. Moreover, a malicious server can trivially force permanent downgrade to v1 by suppressing `dmEcdhKey` messages.
- **Remediation:** Remove the public-key-only v1 encryption fallback completely (retain decrypt-only for historical messages if needed, or require authenticated ECDH key exchange before sending E2EE DMs; clearly show unencrypted state if no ECDH key exists).

### `DEF-002` [`P1` High — `D01.5` / `D01.2` / `D01.6`] Unauthenticated ECDH Key Exchange (Silent MITM) & Plaintext ECDH Private Key in `localStorage`
- **Location:** [dmCrypto.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/lib/dmCrypto.ts#L134-L170), [dmCrypto.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/lib/dmCrypto.ts#L246-L266)
- **Root Cause:**
  1. `getOrCreateLocalDmEcdhKeyPair()` generates an extractable P-256 ECDH keypair (`extractable: true`), exports the raw private key JWK (`priv`), and writes it in **plaintext** to `localStorage` (`ep.dmEcdh.v1`).
  2. `rememberPeerEcdhPublicKey()` accepts peer ECDH public keys relayed by `PresenceDO` with **no Ed25519 signature binding** them to the peer's identity key, while `computeSafetyNumber()` hashes ONLY Ed25519 public keys (not ECDH keys).
- **Exploitability & Impact:** High. (a) Any XSS or local `localStorage` reader obtains the user's long-term DM decryption private key. (b) A compromised `PresenceDO` server can replace peer ECDH public keys to perform a full active MITM on v2 DMs without changing either user's Safety Number!
- **Remediation:** Move DM ECDH private key storage to Rust DPAPI vault (or non-extractable IndexedDB key); sign every published ECDH public key with the user's Ed25519 identity key (domain-separated) and verify the Ed25519 signature before trusting any peer's ECDH key; include signed ECDH key fingerprint or Ed25519-signed prekeys in Safety Number verification.

### `DEF-003` [`P1` High — `D01.1` / `D01.2` / `D05`] `SquadDO` Member Impersonation & Owner/Member Token Hijacking
- **Location:** [squad.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/squad.js#L200-L237)
- **Root Cause:** `POST /squad` with `action: "join"` validates only the shared `inviteCode` and never verifies cryptographic ownership of `body.watcherId`. It then runs `INSERT OR REPLACE INTO squad_members (watcher_id, ..., member_token_hash, ...)`, overwriting any existing member's (including the squad owner's!) `member_token_hash` and returning the newly issued `memberToken` to the caller.
- **Exploitability & Impact:** High. Anyone holding a squad's `inviteCode` can pass another member's or the owner's `watcherId` in `join`, immediately **revoking the victim's token** and gaining full ability to impersonate that `watcherId` (`send`, `leave`, `GET`).
- **Remediation:** Require Ed25519 proof-of-possession for `watcherId` on `create`/`join` (or disallow `INSERT OR REPLACE` overwriting an existing `watcher_id` without valid existing `memberToken`).

### `DEF-004` [`P1` High — `D01.2` / `D01.5` / `D01.6`] Plaintext Ed25519 Master Private Key Exported to WebView JS & Stored Unencrypted on Server via OAuth Vault
- **Location:** [lib.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/lib.rs#L1715-L1718), [presence.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/presence.rs) (`VaultWatcherIdentity`), [oauthRecovery.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/lib/oauthRecovery.ts#L219-L243), [index.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/index.js#L534-L543), [presence.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/presence.js) (`oauthSetBinding`)
- **Root Cause:**
  1. `presence_get_exportable_vault_identity` is an ungated Tauri command that exports the **raw plaintext `ed25519_seed_hex`** (and `legacy_secret_hex`) directly into WebView2 JS — completely undermining the DPAPI vault isolation boundary designed to keep the private key out of JS!
  2. `oauthRecovery.ts` uploads that unencrypted `ed25519_seed_hex` AND unencrypted `backupPayload` (`buildBackupEnvelopeJson`) to `/oauth/exchange` and `/oauth/sync`, where `PresenceDO` stores them **unencrypted** in `oauthBinding`.
  3. Furthermore, `/oauth/exchange` never requires an Ed25519 signature proving ownership of `watcherId`, has no payload size limit on `vaultPayload`/`backupPayload`, and stores the bearer `syncToken` in plaintext `localStorage` (`ep.linkedAccount.v1`).
- **Exploitability & Impact:** High. Any WebView XSS can call `presence_get_exportable_vault_identity` and permanently steal the user's cryptographic identity; any server/DO compromise exposes every OAuth-linked user's Ed25519 private key and full backup data in plaintext.
- **Remediation:** Never expose raw `ed25519_seed_hex` to WebView JS without client-side user-passphrase encryption (`backup_encrypt_envelope` performed inside Rust), require Ed25519 signature proof of `watcherId` on `/oauth/exchange` (`link`/`switch`), enforce strict byte caps & schema validation on `vaultPayload`/`backupPayload`, and store `syncToken` in Rust DPAPI instead of `localStorage`.

### `DEF-005` [`P2` Medium — `D01.3` Network Security / CORS] Wildcard `Access-Control-Allow-Origin: *` on Sensitive Worker Endpoints
- **Location:** [index.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/index.js#L89-L101), [index.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/index.js#L186-L195)
- **Root Cause:** `jsonResponse()` attaches `"Access-Control-Allow-Origin": "*"` globally to every JSON response — including `/oauth/exchange`, `/oauth/sync`, `/oauth/unlink`, `/diag/admin/summary`, `/diag/admin/incidents`, `/diag/admin/incident`, and `/diag/admin/prune` — unlike WebSockets which enforce `isAllowedWsOrigin`.
- **Impact:** Any arbitrary third-party web page can read cross-origin JSON responses from sensitive OAuth and diagnostic admin endpoints if a token or auth code is obtained, relaxing browser origin isolation unnecessarily.
- **Remediation:** Restrict CORS `Access-Control-Allow-Origin` on `/oauth/*` and `/squad` to the exact Tauri/dev allowlist (`isAllowedWsOrigin`), and omit CORS headers entirely on `/diag/admin/*` (same-origin only).

### `DEF-006` [`P2` Medium — `D01.3` / `D26` Diagnostics Security] Zero Rate Limiting on `/diag/admin/*` Auth Check & Unbounded OAuth Payload Sizes
- **Location:** [index.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/index.js#L721-L758), [index.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/index.js#L371-L598)
- **Root Cause:**
  1. `/diag/admin/*` routes verify `DIAG_ADMIN_TOKEN` without calling `isRateLimited(request, env, "peek")` or tracking failed auth strikes, allowing unlimited online brute-force guesses against the admin token.
  2. `/oauth/exchange` and `/oauth/sync` call `await request.json()` without checking request byte size or validating `vaultPayload`/`backupPayload` size before writing to `PresenceDO` storage (`oauthSetBinding`).
- **Remediation:** Enforce strict per-IP rate limiting + exponential strike lockout on `/diag/admin/*`; enforce explicit byte caps (e.g., 256 KB–2 MB) and strict field schemas on `/oauth/exchange` and `/oauth/sync`.

### `DEF-008` [`P1` High — `D01.3` / `D05` / `D38`] Watch Squads `/squad` Fails CORS Preflight in Production & Discards `inviteCode`
- **Location:** [index.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/index.js#L186-L207), [squad.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/squad.js#L12-L22), [useSquadsStore.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/store/useSquadsStore.ts#L112-L223)
- **Root Cause:** `useSquadsStore.ts` calls `fetch("https://.../squad?id=...")` from the WebView origin (`https://tauri.localhost`) with `"Content-Type": "application/json"` and `"X-Squad-Token"`. However, `index.js:186` only responds to `OPTIONS` for `/oauth/*` (so `OPTIONS /squad` returns `405 Method Not Allowed`), and `squad.js` `jsonResp()` sends **no `Access-Control-Allow-Origin`** header at all! Additionally, `createSquad()` discards `created.inviteCode` returned by `SquadDO`, and stores `memberToken` in plaintext `localStorage` (`ep.watchSquadTokens.v1`).
- **Impact:** Watch Squads HTTP API calls from the desktop WebView are blocked by browser CORS preflight in production, and even bypassing CORS, newly created squads discard their `inviteCode`.

### `DEF-009` [`P1` High — `D01.3` / `D02`] `/oauth/sync` & `/oauth/unlink` Fail CORS Preflight Due to Missing `X-Epilod-OAuth-Token` in `Access-Control-Allow-Headers`
- **Location:** [index.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/index.js#L186-L195), [oauthRecovery.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/lib/oauthRecovery.ts#L329-L370)
- **Root Cause:** `oauthRecovery.ts` sends custom header `"X-Epilod-OAuth-Token": linked.syncToken` on `POST /oauth/sync` and `POST /oauth/unlink`. Worker `OPTIONS /oauth/*` returns only `"Access-Control-Allow-Headers": "Content-Type"`. WebView2 rejects the preflight and aborts both requests. In `unlinkLinkedAccount()`, `.catch(() => undefined)` swallows the CORS failure and clears local state while leaving the user's cloud vault binding permanently active on the server!
- **Remediation:** Add `X-Epilod-OAuth-Token` to `Access-Control-Allow-Headers` on `OPTIONS /oauth/*` (with strict allowlisted origin), and fail/surface errors in `unlinkLinkedAccount` instead of swallowing failures silently.

### `DEF-010` [`P2` Medium — `D01.2` / `D03` / `D05`] Unauthenticated Room Watcher Cards Allow Spoofing `VerifiedBadge` & Polluting Peer Co-Watch History
- **Location:** [cloud_sync/mod.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/cloud_sync/mod.rs#L2413-L2436), [WatchRoom.tsx](file:///d:/My%20Projects/Applications/Epilod-Party/src/components/WatchRoom.tsx#L3544), [verifiedUsers.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/lib/verifiedUsers.ts#L6-L55), [VerifiedBadge.tsx](file:///d:/My%20Projects/Applications/Epilod-Party/src/components/ui/VerifiedBadge.tsx#L29-L49)
- **Root Cause:** `~EP2:WT:<wid>:<cap>:<av>` signals relayed via `RoomDO` undergo syntax validation only (`w_<24hex>`) with zero Ed25519 signature verification. Receiving clients trust the self-asserted `watcherId`, update `peerWatcherIds[username]`, and render `<VerifiedBadge />` whenever `wid` matches any ID in the hardcoded public `VERIFIED_WATCHER_IDS` set.
- **Remediation:** Sign room watcher cards with the sender's Ed25519 private key (binding `roomCode + username + watcherId + timestamp`) or verify via `PresenceDO` before trusting `peerWatcherIds` for verification seals or watch-together tracking.

### `DEF-012` [`P2` Medium — `D01.4` / `D12`] `save_chat_image_file` Lacks Symlink/Reparse-Point & `..` Traversal Guards + Ungated `dpapi_unprotect_secret` & `read_clipboard_text`
- **Location:** [lib.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/lib.rs) (`save_chat_image_file`, `dpapi_unprotect_secret`, `read_clipboard_text`)
- **Root Cause:**
  1. `save_chat_image_file` checks `validate_local_path_syntax` + image extension, but unlike `storage.rs::export_backup_file` it does **not** reject `Component::ParentDir`, non-absolute paths, or symlink/reparse-point targets/parents, and writes directly with `fs::create_dir_all` + `fs::write`.
  2. `dpapi_unprotect_secret` exposes a generic DPAPI decryption oracle to WebView JS without application-specific entropy or domain scoping.
  3. `read_clipboard_text` reads up to 16 KB of OS clipboard directly via Win32, bypassing `webview_permissions.rs` clipboard permission prompts.
- **Remediation:** Apply `storage.rs`'s full path/reparse-point/atomic-write hardening to `save_chat_image_file`; bind DPAPI helper to explicit app-scoped entropy/purposes (e.g., room-password / os-api-key namespaces only); gate `read_clipboard_text` to explicit user-initiated paste flows.

### `DEF-013` [`P3` Low — `D01.3` / `D02`] Local Loopback OAuth Listener Single-Accept DoS & Minimal URL Validation
- **Location:** [oauth.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/oauth.rs#L28-L33), [oauth.rs](file:///d:/My%20Projects/Applications/Epilod-Party/src-tauri/src/oauth.rs#L138-L176)
- **Root Cause:** `await_callback()` calls `listener.accept()` exactly once; any stray request (e.g., browser pre-connect, `/favicon.ico`, or local probe on fixed Discord ports `53682–53684`) terminates the OAuth flow with a false "Connected" page and state mismatch. Additionally, `is_allowed_oauth_authorize_url()` checks only prefix without rejecting whitespace/control characters before `ShellExecuteW`.
- **Remediation:** Loop `accept()` until a request targeting `/auth/callback` arrives (within the 180s deadline), ignore `/favicon.ico`, and strictly parse/validate URL syntax before `ShellExecuteW`.

### `DEF-014` [`P3` Low — `D01.7` Supply Chain] 7 High-Severity Vulnerabilities in Worker DevDependencies (`undici`, `ws`, `zod`)
- **Location:** [server/epilod-sync/package-lock.json](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/package-lock.json)
- **Evidence:** `phase01-worker-npm-audit.txt` (`7 high severity vulnerabilities`: `undici`, `ws 8.0.0-8.22.2` GHSA-37g9-w4hg-h9qr, `zod <4.6.6` GHSA-mrhx-c7xc-m3w5 via `@cloudflare/vitest-pool-workers` / `wrangler`).
- **Impact:** Limited to local developer/CI test environment (Cloudflare Worker production bundle has zero runtime npm dependencies).
- **Remediation:** Upgrade `@cloudflare/vitest-pool-workers` and `wrangler` lockfile versions when compatible.

---

## 3. Security Areas Independently Verified as Hardened in `v0.4.3`
1. **`storage.rs` Backup Export/Import (`export_backup_file` / `import_backup_file`):** Confirmed FIXED since `v0.3.3-rc.1` — enforces absolute paths, no `..`, `.epilodbackup` extension, parent/target symlink & reparse-point checks, and `FILE_FLAG_OPEN_REPARSE_POINT` handle validation.
2. **Release Update Signature Verification (`crates/epilod-core/src/updater.rs:369-428`):** Confirmed FIXED for release builds (`#[cfg(not(debug_assertions))]` now fails closed if `EPILOD_UPDATE_PUBKEY` is missing). *(Note: Authenticode on PE & TOCTOU before `ShellExecuteW("runas")` will be audited further in Phase 16.)*
3. **DM Link Preview SSRF Guard (`src-tauri/src/dm_extras.rs:19-250`):** Allowlists 11 hosts, resolves DNS and blocks private/loopback/CGNAT/link-local IPs before TCP connect, no redirect following, 64 KB cap, 2.5s timeout.
4. **Diagnostics Ingestion & Admin XSS (`server/epilod-sync/src/diag.js` + `presence.js`):** Requires HMAC-SHA256 `diagToken` bound to `sessionId + watcherId + expMs`, enforces 12 req/60s per-IP DO rate limit, sanitizes secrets/emails/user-paths, serves `/diag/admin` with strict CSP (`default-src 'none'; script-src 'self'`), and uses zero `innerHTML` sinks.
5. **Frontend DOM XSS Surface (`src/` & `installer/src/`):** Zero `dangerouslySetInnerHTML`, `innerHTML`, `eval()`, or `new Function()` calls found.
6. **Stream URL DNS Rebinding (`crates/epilod-core/src/validation.rs`):** Remains a syntax-only IP check (`PARTIAL` — deferred to Phase 07 for full `mpv_load_stream_url` runtime review).
