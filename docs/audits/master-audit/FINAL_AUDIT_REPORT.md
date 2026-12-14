# Epilod Party — Final Master Comprehensive Software Audit Report (`v0.4.3`)

**Audit Scope:** All 40 Taxonomy Domains (`D01`–`D40`) across 21 Phases (`Phase 00` – `Phase 20`) in 4 Batches  
**Execution Mode:** Strictly **READ-ONLY** (Zero modifications to application code, configs, user data, production Workers, secrets, or frozen installers)  
**Baseline Commit:** `4f5b24c`  
**Audit Date:** 2026-12-14

---

## Executive Coverage Metrics (4 Separate Dimensions)

| Metric | Final Ratio | Final % |
| --- | --- | --- |
| **Inventory Coverage** | `36 / 36` Feature Groups (`162/162` App Cmds, `9/9` Inst Cmds, `21/21` Stores, `3/3` DOs) | **100.0%** |
| **Inspection Coverage** | `36 / 36` Feature Groups (Static + Logic + Security) | **100.0%** |
| **Test Execution Coverage** | `32 / 36` Feature Groups | **88.9%** |
| **Verified Runtime Coverage** | `0 / 36` full E2E `PASS` (`23 / 36 = 63.9%` unit/DO/visual `PARTIAL`, `11 / 36 = 30.6%` `FAIL`, `2 / 36 = 5.6%` `NOT TESTED`) | **0.0% full E2E** *(63.9% `PARTIAL`)* |

---

## Mandatory Part-9 Executive Questions (1–17)

### 1. What was actually inspected?
All **36** feature groups (`FG-01`–`FG-36`), **162** App Tauri commands + **9** Installer Tauri commands, **21** Zustand stores, **72** React components, **28** `src-tauri` modules, **24** `epilod-core` modules, **7** `epilod-installer-core` modules, **5** Cloudflare Worker modules (`index.js`, `room.js`, `presence.js`, `squad.js`, `diag.js`), **3** SQLite Durable Objects (`RoomDO`, `PresenceDO`, `SquadDO`), and **52** test files (`38` `tests/*.test.ts`, `9` `src/lib/*.test.mjs`, `5` Worker Vitest files).

### 2. What was actually tested?
- `npx tsc --noEmit` (main & installer) — `0` errors
- `node --test tests/*.test.ts` (`38` files): `238` pass, `0` fail *(16/38 regex-only)*
- `node --test src/lib/*.test.mjs` (`9` files): `67` pass, `0` fail
- `server/epilod-sync` Vitest (`5` files): `73` pass, `0` fail
- `cargo test --workspace`: `515` pass, `0` fail, `3` ignored + focused Phase 05 (`turn` 18, `voice` 25, `voice_dsp` 39), Phase 10 (`error_report` 6), Phase 16 (`epilod-installer-core` 31, `updater` 4)
- `npm audit`: Root `0` vulns; Worker devDeps `7` high (`DEF-014`)
- Live Vite preview (`http://localhost:1420/`): `0` console/page errors across `HomeScreen`, Profile Popover, `AvatarCustomizerStudio`, `FriendsDrawer`, `WatchSquadsModal`, `SettingsModal` (9 tabs), `ShortcutsModal`, `QuickSwitcherModal`, and all **7 viewport sizes** (`800×600`..`2560×1440`), with **14 screenshots** saved.

### 3. What passed?
- TypeScript compilation (main & installer), all `515` non-ignored Rust tests, all `73` Worker Miniflare DO tests, all `67` `src/lib/*.test.mjs` tests, root `npm audit`, and `1024×768`–`2560×1440` HomeScreen/Settings responsiveness + `prefers-reduced-motion`.
- Previously reported `v0.3.3-rc.1` defects **verified fixed** in `v0.4.3`: `storage.rs` backup path/reparse hardening, release Ed25519 manifest fail-closed signing, `SEC-004` updater `FILE_SHARE_READ_ONLY` TOCTOU lock, Friend Tag rotation fix, and the 4 broken `tests/*.test.ts`.
- *Note:* Per Iron Rule #1, individual feature groups with passing unit/DO/visual suites that still have blocked E2E/2-PC/hardware surfaces are conservatively recorded as `PARTIAL` rather than `PASS`.

### 4. What failed?
**36 confirmed defects** (`0` P0 | `8` P1 | `11` P2 | `15` P3 | `2` P4) documented in [MASTER_DEFECT_REGISTER.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/audits/master-audit/MASTER_DEFECT_REGISTER.md).

### 5. What was only partially tested?
`23 / 36` feature groups (`63.9%`) — unit/DO/mock or single-viewport checks passed, while live 2-PC, live Cloudflare TURN, OS-level power/disk faults, or in-room `mpv` HWND rendering remain unexecuted.

### 6. What was blocked?
Logged in [BLOCKED_AND_UNTESTED_ITEMS.md](file:///d:/My%20Projects/Applications/Epilod-Party/docs/audits/master-audit/BLOCKED_AND_UNTESTED_ITEMS.md) (`BLK-001`–`BLK-010`): 2-PC live P2P/video sync (`BLK-001`), live Cloudflare TURN (`BLK-002`), destructive migration on real `%APPDATA%`/OAuth (`BLK-003`), Win10/11 + BT HFP + multi-monitor HW (`BLK-004`), live elevated SFX installer (`BLK-005`), and live `mpv` HWND in browser mode (`BLK-010`).

### 7. What remains untested?
- `FG-05` (`VerifiedBadge`), `FG-13` (`SquadDO` — zero automated tests), `FG-16` (`mpv_load_stream_url` runtime), `FG-31` (poll UI DOM), Worker `/oauth/*` integration tests (`BLK-008`), `PresenceDO`/`RoomDO` edge ops (`BLK-009`), and 15m/60m `#[ignore]`d voice soaks (`BLK-006`) + live OpenSubtitles (`BLK-007`).

### 8. How many confirmed defects exist?
**36 confirmed defects.**

### 9. How many P0 / P1 / P2 / P3 / P4 defects exist?
- **`P0` Critical:** **0**
- **`P1` High:** **8** (`DEF-001`, `DEF-002`, `DEF-003`, `DEF-004`, `DEF-008`, `DEF-009`, `DEF-015`, `DEF-021`)
- **`P2` Medium:** **11** (`DEF-005`, `DEF-006`, `DEF-010`, `DEF-011`, `DEF-012`, `DEF-016`, `DEF-019`, `DEF-020`, `DEF-022`, `DEF-030`, `DEF-039` — *`DEF-031` retracted as false positive; `DEF-039` added from uncommitted `PB-001` review*)
- **`P3` Low:** **15** (`DEF-013`, `DEF-014`, `DEF-017`, `DEF-023`, `DEF-024`, `DEF-025`, `DEF-026`, `DEF-027`, `DEF-028`, `DEF-029`, `DEF-032`, `DEF-034`, `DEF-036`, `DEF-037`, `DEF-038`)
- **`P4` Cosmetic:** **2** (`DEF-033`, `DEF-035`)

### 10. What are the most dangerous architectural weaknesses?
1. **Unencrypted/Plaintext Secret Leakage Across Trust Boundaries:** `presence_get_exportable_vault_identity` leaks raw `ed25519_seed_hex` into WebView JS (`DEF-004`), `ep.dmEcdh.v1` stores raw ECDH private JWKs in `localStorage` (`DEF-002`), and `ep.linkedAccount.v1` / `ep.watchSquadTokens.v1` store bearer tokens in `localStorage`.
2. **Newly Shipped Features (`SquadDO` & OAuth) Bypassed Integration & CORS Testing:** `DEF-003`, `DEF-008`, `DEF-009`, `DEF-021` shipped broken in production WebView2 because neither `/oauth/*` nor `/squad` had Worker integration tests (`DEF-011`).
3. **Reliance on `SOURCE_REGEX_ONLY` Tests (`42.1%` of `tests/*.test.ts`):** Creates false-green CI runs while real runtime/CORS/state bugs go undetected.

### 11. What are the most dangerous security weaknesses?
1. **`DEF-001` & `DEF-002` (`P1` — DM E2EE):** Public-key-only v1 DM fallback + unauthenticated ECDH key exchange (silent server MITM without changing Safety Number) + plaintext ECDH private key in `localStorage`.
2. **`DEF-004` (`P1` — OAuth Cloud Vault):** Raw `ed25519_seed_hex` and unencrypted `backupPayload` uploaded to `PresenceDO` with no Ed25519 proof of `watcherId` on `/oauth/exchange`.
3. **`DEF-003` (`P1` — `SquadDO`):** Anyone with a squad `inviteCode` can hijack/evict the owner or any member via `INSERT OR REPLACE` on arbitrary `watcherId`.
4. **`DEF-022` (`P2` — Worker TURN Quota DoS) & Old `H14` (Owner Action):** Per-WS `turnCreds` rate limit allows global `TURN_MONTHLY_MAX_GRANTS` exhaustion; additionally, historical `H14` (`docs/qa/SECURITY_AUDIT_REPORT.md:54,73`) still requires owner rotation of previously exposed Cloudflare TURN credentials in Cloudflare Dashboard + `wrangler secret put`.
5. **Do NOT Deploy `server/epilod-sync` Before Wave 1 Fixes:** The local Worker code contains `SEC-002` & `SEC-003` changes that will break `/squad`, `/oauth/sync`, and `/oauth/unlink` in production WebView2 via CORS (`DEF-008`, `DEF-009`) until fixed!

### 12. Which features have insufficient testing?
Watch Squads (`FG-13`), Google/Discord OAuth (`FG-04`), Verified Badges (`FG-05`), Polls (`FG-31`), Stream URLs (`FG-16`), and all `SOURCE_REGEX_ONLY` UI flows (`WatchRoom`, `ChatSidebar`, `FriendsDrawer`, `SettingsModal`).

### 13. Which subsystems have incomplete runtime verification?
Live 2-PC P2P voice & `mpv` video sync (`BLK-001`), live Cloudflare TURN (`BLK-002`), multi-hour voice soaks (`BLK-006`), Windows Sleep/Wake (`DEF-030`), and live elevated SFX installer (`BLK-005`).

### 14. Which visual areas were actually inspected?
`HomeScreen`, Profile Popover, `AvatarCustomizerStudio`, `FriendsDrawer`, `WatchSquadsModal`, `SettingsModal` (all 9 tabs), `ShortcutsModal`, `QuickSwitcherModal`, and all 7 viewports (`800×600`..`2560×1440`) via 14 captured screenshots. In-room `WatchRoom` + `mpv` HWND could not be inspected in browser-only mode (`BLK-010`).

### 15. Which scenarios require two physical devices?
Live NAT-traversal P2P voice (`FG-25`), multi-peer `mpv` timeline/drift sync (`FG-24`), file-mismatch auto-open (`FG-21`), and live Chaos Scenario A (`BLK-001`).

### 16. Which issues require external infrastructure?
Live Cloudflare TURN UDP/TLS quota & relay (`BLK-002`), live Google/Discord OAuth token exchange (`BLK-003`), live OpenSubtitles (`BLK-007`), and Win10/11 + BT HFP hardware matrix (`BLK-004`).

### 17. Recommended Remediation Order (Prioritized Roadmap)

| Priority Wave | Target Defects | Why This Order |
| --- | --- | --- |
| **Wave 1 — Critical Security & Broken Prod Flows (`P1`)** | `DEF-003, DEF-008, DEF-021` (Squads auth + CORS + UI), `DEF-004, DEF-009, DEF-015` (OAuth vault encryption + CORS + atomic restore), `DEF-001, DEF-002` (DM E2EE signed ECDH + DPAPI key storage) | Eliminates active impersonation, plaintext private-key exposure, silent MITM, and non-functional CORS/UI flows. |
| **Wave 2 — Backend Hardening, Identity & Reliability (`P2`)** | `DEF-022, DEF-020, DEF-005, DEF-006` (Worker SQLite RL, alarm preservation, CORS tightening), `DEF-010, DEF-019, DEF-016` (signed watcher cards, ECDH retry, multi-device OAuth), `DEF-012, DEF-030, DEF-039` (reparse/DPAPI guards, `WM_POWERBROADCAST`, `PB-001` `aspectMode` fix), `DEF-011` (add `oauth.test.js` & `squad.test.js`) | Hardens Durable Objects against abuse, resolves the uncommitted `PB-001` persistence regression, and closes key concurrency/recovery gaps. |
| **Wave 3 — Functional, A11y, Perf & Polish (`P3` / `P4`)** | `DEF-013, DEF-014, DEF-017, DEF-023..029, DEF-032, DEF-034, DEF-036..038`, `DEF-033, DEF-035` | Fixes remaining edge cases, accessibility traps, window persistence, `qa-kit` pin, and cosmetic UI alignment. |
