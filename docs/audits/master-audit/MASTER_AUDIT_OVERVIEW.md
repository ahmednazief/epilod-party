# Epilod Party — Master Comprehensive Software Audit Overview

**Audit Stage:** STAGE 00 — Repository Discovery & Complete Feature Inventory (Complete)
**Target Version:** `0.4.3` (`package.json`, `src-tauri/Cargo.toml`)
**Date:** 2026-12-14
**Mode:** Strictly READ-ONLY Investigation (no source, config, or production state modified)

---

## 1. Executive Summary (Stage 00)

Stage 00 reconstructed the actual repository structure and inventory from source files rather than relying on historical documentation (`docs/qa/PRODUCT_FEATURE_INVENTORY.md`, which was generated for `0.3.3-rc.1`).

### Key Recalculated Totals (v0.4.3)
| Metric | Historical Reference (`0.3.3-rc.1`) | Current Observed (`0.4.3`) | Delta |
| --- | --- | --- | --- |
| Frontend Store Files (`src/store/`) | 18 | **21** | +3 |
| Tauri Commands (`#[tauri::command]` in `src-tauri/src/`) | 135 | **162** | +27 |
| Frontend Components (`src/components/`) | — | **72** | — |
| Frontend Hooks (`src/hooks/`) | — | **2** | — |
| Frontend Lib Modules (`src/lib/`, excl. `.test.mjs`) | — | **87** | — |
| Rust Backend Modules (`src-tauri/src/`) | — | **28** | — |
| Core Library Modules (`crates/epilod-core/src/`) | — | **24** | — |
| Installer Core Modules (`crates/epilod-installer-core/src/`) | — | **7** | — |
| Worker Source Files (`server/epilod-sync/src/`) | — | **5** (`index.js`, `room.js`, `presence.js`, `squad.js`, `diag.js`) | — |
| Durable Objects (`wrangler.jsonc`) | 2 (`RoomDO`, `PresenceDO`) | **3** (`RoomDO`, `PresenceDO`, `SquadDO`) | +1 (`SquadDO`) |
| Test Files (`tests/*.test.ts`) | — | **38** | — |
| Worker Test Files (`server/epilod-sync/test/*.test.js`) | — | **5** (+ `k6-load.js`) | — |
| Lib Test Files (`src/lib/*.test.mjs`) | — | **9** | — |

---

## 2. Actual Repository Architecture

1. **Frontend (`src/`):** React 19 + TypeScript 5.8 + Vite 6.3 + Tailwind CSS v4 + Zustand v5 (`21` stores, `72` components, `2` hooks, `87` lib modules).
2. **Desktop Backend (`src-tauri/`):** Tauri 2.5 (Windows-targeted) + Tokio + `native-tls` / `tokio-tungstenite` + `audiopus` / `cpal` / `wasapi` / `rubato` + `webview2-com` (`28` Rust source files, `162` `#[tauri::command]` endpoints).
3. **Core Shared Crates (`crates/`):**
   - `epilod-core`: `24` Rust files covering Ed25519 identity, backup crypto, cloud sync, DPDFNet ONNX, intro detection, media alignment, MPV IPC, OpenSubtitles, P2P, playlist, rate limiting, room code/control, speaker isolation, subtitle sync, Syncplay, updater, validation, voice DSP, WAV I/O, and `epilod_voice_lab` CLI.
   - `epilod-installer-core`: `7` Rust files covering archive (`.epkg`), engine, plan, receipt, semver, and `epilod_pack` CLI.
4. **Standalone Installer (`src-installer/` & `installer/`):** Tauri-based Windows installer with its own React/Vite UI (`installer/src/`) and Rust backend (`src-installer/src/`).
5. **Cloudflare Worker & Durable Objects (`server/epilod-sync/`):**
   - `index.js` (Worker router & rate limiters `RL`, `RL_WS`)
   - `RoomDO` (`room.js`) — Watch party rooms, playback sync, chat, P2P signaling
   - `PresenceDO` (`presence.js`) — Watcher identity, friend graph, presence, invites, offline inbox
   - `SquadDO` (`squad.js`) — Watch squads (new since `0.3.3-rc.1`)
   - `diag.js` — Diagnostics / error reporting

---

## 3. Existing Test Infrastructure & Audit Blind Spots

- **Existing QA Docs (`docs/qa/`):** 24 markdown reports covering voice, TURN, partial updates, persistence/cache, playback sync, security, visual UX, and notifications. Most were written for earlier versions (`0.3.x`).
- **Test Suites:**
  - `tests/`: 38 `.test.ts` files
  - `src/lib/`: 9 `.test.mjs` files
  - `server/epilod-sync/test/`: 5 `.test.js` files + `k6-load.js`
  - `qa-kit/`: PowerShell QA runner (`Run-EpilodQa.ps1`) + `lib/` + `tests/`
- **Major Unknowns / Blind Spots:**
  1. `SquadDO` (`server/epilod-sync/src/squad.js`) and `useSquadsStore.ts` / `WatchSquadsModal.tsx` are not covered in the `0.3.3-rc.1` inventory.
  2. `27` new Tauri commands added since the `135`-command baseline need full parameter, auth, and validation auditing.
  3. Live TURN, multi-device P2P, and production Cloudflare Worker behavior cannot be destructively tested against production; local/mock boundaries must be clearly separated from live verification.
  4. Visual UI, responsiveness (800×600 through 2560×1440), and Windows installer upgrade/rollback paths require runtime/visual evidence.

---

## 4. Recommended Audit Execution Order

Proceed strictly in stage order as defined in the Master Audit plan:
- **STAGE 01:** Architecture and dependency mapping (`COMPLETE_ARCHITECTURE_MAP.md`, `COMPONENT_DEPENDENCY_MAP.md`).
- **STAGE 02:** Existing test infrastructure and previous evidence review (run safe non-destructive test suites, audit mocks vs real paths).
- **STAGE 03–04:** Security, identity, accounts, and membership migration.
- **STAGE 05–08:** Friends/presence/rooms/squads, Voice/P2P/TURN, Chat, Video sync & MPV player.
- **STAGE 09–12:** Data/storage/cache, Lifecycle/recovery, Backend/network, Notifications/SFX.
- **STAGE 13–17:** Animations/Visual UI/UX, Responsiveness/Accessibility, Performance/Long-run, Installer/Updater, Compatibility.
- **STAGE 18–20:** Concurrency/Integration, Chaos/Failure Injection, Regression & Final Acceptance.
