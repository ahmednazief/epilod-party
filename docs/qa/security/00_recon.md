# Wave 0 — Automated Recon & Attack Surface Inventory

**Date:** 2026-12-13  
**Scope:** Local workspace read-only recon (no live Worker, TURN, or GitHub targets touched).

## 1. Dependency & Static Tooling Checks

| Check / Tool | Status | Result |
|---|---|---|
| `npm --prefix server/epilod-sync audit --omit=dev` | Ran | `found 0 vulnerabilities` |
| `npm audit --omit=dev` | Ran | `found 0 vulnerabilities` |
| `cargo clippy --workspace --all-targets -- -D warnings` | Ran | Exit 1 (`epilod-installer-core/src/archive.rs:405` `unnecessary_lazy_evaluations` style lint) |
| `cargo-audit` | Not installed | `not installed` |
| `cargo-deny` | Not installed | `not installed` |
| `cargo-geiger` | Not installed | `not installed` |
| `semgrep` | Not installed | `not installed` |
| `gitleaks` | Not installed | `not installed` |

## 2. Tauri Capabilities & CSP

- **`src-tauri/capabilities/default.json`** (`windows: ["main"]`): `core:default`, `dialog:default`, `global-shortcut:default`, and window management (`allow-start-dragging`, `allow-minimize`, `allow-toggle-maximize`, `allow-maximize`, `allow-unmaximize`, `allow-close`, `allow-destroy`, `allow-set-always-on-top`, `allow-set-size`, `allow-set-min-size`, `allow-set-position`, `allow-inner-size`, `allow-outer-size`, `allow-show`, `allow-set-focus`). No `shell`, `fs`, or `http` plugin capabilities granted.
- **`src-tauri/capabilities/toast.json`** (`windows: ["epilod-toast"]`): `core:default`, `core:window:allow-hide`, `core:window:allow-show`.
- **`src-tauri/tauri.conf.json` `app.security.csp`**: `"default-src 'self'; connect-src ipc: http://ipc.localhost blob: data: https://epilod-sync.ahmednazief.workers.dev https://api.tvmaze.com https://v3-cinemeta.strem.io; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://static.tvmaze.com https://images.metahub.space https://live.metahub.space https://m.media-amazon.com; font-src 'self'"`.

## 3. Code Surface Inventory

- **Exposed `#[tauri::command]` count:** 162 commands across `src-tauri/src/*.rs`.
- **`unsafe` blocks in Rust:** `error_report.rs` (1), `job_object.rs` (2), `lib.rs` (6), `media_library.rs` (7), `oauth.rs` (1), `p2p.rs` (4), `updater.rs` (15), `voice.rs` (13), `webview_permissions.rs` (2), `win_toast.rs` (9), `hwnd.rs` (15), `mod.rs` (1), `room_code.rs` (1), `validation.rs` (1).
- **Frontend sink scan (`src/`):** 0 matches for `dangerouslySetInnerHTML`, `innerHTML=`, `eval(`, `new Function(`, `document.write`.
- **`Math.random()` scan (`src/lib/*.ts`, `src/store/*.ts`):** 13 occurrences. `presence.ts:279` is a non-browser fallback behind `crypto.getRandomValues`; `useFriendsStore.ts:2941` generates 6-digit `roomCode` (`100000..999999`), which has ~20 bits of entropy regardless of PRNG and is further audited in S3 (`H3`, `H12`).
- **`.gitignore`:** 0 explicit secret/env/key/pem ignore patterns.
- **`server/epilod-sync/wrangler.*`:** No plaintext `vars`/`ADMIN`/`TOKEN` secrets committed.
