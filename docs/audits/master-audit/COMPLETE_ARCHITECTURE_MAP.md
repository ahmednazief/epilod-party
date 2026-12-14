# Epilod Party — Complete Architecture Map (`v0.4.3`)

**Audit Phase:** Phase 00 (Batch 1)  
**Baseline Commit:** `4f5b24c`

---

## 1. High-Level System Architecture

```mermaid
flowchart TB
  subgraph Desktop["Windows Desktop App (Tauri 2.5 — com.epilod.party)"]
    UI["WebView2 Frontend (React 19 + 21 Zustand Stores + 72 Components)"]
    IPC["Tauri IPC Bridge (162 Commands / 67 Events)"]
    Rust["Rust Backend (src-tauri — 28 Modules)"]
    Core["epilod-core (24 Modules: Crypto, DSP, Sync, Alignment, Validation)"]
    Mpv["Child Process: mpv.exe (Embedded HWND + Named Pipe IPC)"]
    Ffmpeg["Child Process: ffmpeg.exe (Thumbnails, Intro, Magic Sync)"]
    Job["Win32 Job Object (KILL_JOB)"]
    FS["Local Storage (%APPDATA% DPAPI Vault, JSONL, Snapshots, %LOCALAPPDATA% Caches)"]
    UI <--> IPC <--> Rust
    Rust --> Core
    Rust <--> Mpv
    Rust --> Ffmpeg
    Job -.-> Mpv
    Job -.-> Ffmpeg
    Rust <--> FS
  end

  subgraph Installer["Standalone Windows SFX Installer"]
    InstUI["installer/ (React + Vite)"]
    InstRust["src-installer/ (9 Tauri Commands + Win32 ACL/Registry)"]
    InstCore["epilod-installer-core (7 Modules: .epkg Archive/Engine/Receipt)"]
    InstUI <--> InstRust --> InstCore
  end

  subgraph Edge["Cloudflare Workers (server/epilod-sync)"]
    Router["Worker Router (index.js + RL / RL_WS Rate Limits)"]
    RoomDO["RoomDO (SQLite: Rooms, Sync, Chat, P2P Signaling, TURN, DiagToken)"]
    PresenceDO["PresenceDO (SQLite: Ed25519 Auth, Friends, DMs, Invites, OAuth Vault, Offline Inbox)"]
    SquadDO["SquadDO (SQLite: Watch Squads create/join/leave/send)"]
    Diag["Diagnostics Module (diag.js: /diag/report & /diag/admin/*)"]
    Router --> RoomDO
    Router --> PresenceDO
    Router --> SquadDO
    Router --> Diag
  end

  subgraph External["External Services & Peers"]
    Peers["Remote Peers (UDP ChaCha20-Poly1305 P2P Voice/Fast-Sync/Images)"]
    CFTurn["Cloudflare TURN (UDP & TLS Relays)"]
    OAuth["Google & Discord OAuth2 (Loopback 127.0.0.1)"]
    Meta["TVMaze / Cinemeta / OpenSubtitles / GitHub Releases"]
  end

  Rust <-->|WSS / HTTPS| Router
  Rust <-->|UDP P2P| Peers
  Rust <-->|TURN UDP/TLS| CFTurn
  RoomDO -->|TURN REST API| CFTurn
  UI -->|External Browser + Loopback| OAuth
  Router -->|OAuth Token Exchange| OAuth
  UI -->|CSP-allowed HTTPS| Meta
  Rust -->|HTTPS| Meta
```

---

## 2. Trust Boundaries

| Boundary ID | Crossing | Security Enforcement Mechanism | Key Audit Targets (Phase 01+) |
| --- | --- | --- | --- |
| `TB-01` | WebView2 JS → Rust Tauri IPC | Tauri ACL (`capabilities/`), CSP (`tauri.conf.json`), Rust path/URL validators | `storage_{export,import}_backup`, `dm_fetch_link_preview`, `mpv_load_stream_url`, `oauth_open_url`, `resolve_webview_permission` |
| `TB-02` | Desktop App → Cloudflare Worker (`RoomDO`, `PresenceDO`, `SquadDO`) | WSS/TLS, Ed25519 challenge-response (`PresenceDO`), `hostToken` / room password (`RoomDO`), Worker `RL`/`RL_WS` | Auth bypass, token replay, `SquadDO` auth model, `/diag/admin/*` auth, `/oauth/*` CORS & CSRF |
| `TB-03` | Desktop App → Local Loopback OAuth Listener (`127.0.0.1`) | `oauth.rs` one-shot listener + PKCE + `state` | Localhost hijacking, fixed Discord ports (`53682-53684`), unauthenticated callback spoofing |
| `TB-04` | Desktop App → Peer UDP P2P & Cloudflare TURN | ChaCha20-Poly1305 session keys, TURN ephemeral credentials | Amplification/DoS, peer identity spoofing, allocation leaks, credential expiry |
| `TB-05` | Desktop App → Local Disk / OS (`mpv`, `ffmpeg`, DPAPI, Updater) | DPAPI (`CryptProtectData`), path syntax validator, reparse-point checks, Ed25519/SHA-256/Authenticode | Arbitrary file read/write, updater elevation TOCTOU, unsigned update acceptance, `localStorage` plaintext secrets |
| `TB-06` | External Media / Metadata / Links → WebView2 DOM | CSP, React escaping, `webviewHardening.ts` | XSS via chat/DM/link preview/subtitle/filename, `connect-src` mismatch (`workers.dev` vs `sync.epilod.com`) |

---

## 3. State Ownership & Persistence Layers

1. **In-Memory UI State (`21` Zustand Stores):** Single-window React state; hydrated from `localStorage` and Rust `storage_read_all_domains`.
2. **Browser `localStorage` (`136` `ep.*` keys):** Synchronous persistence for preferences, caches, and (flagged!) sensitive keys (`ep.dmEcdh.v1`, `ep.linkedAccount.v1`, `ep.watchSquadTokens.v1`, legacy `ep.osApiKey`).
3. **Rust `%APPDATA%\EpilodParty\`:** DPAPI-encrypted Ed25519 identity vault (`identity.v2.dpapi`), domain JSON files (`storage.rs`), last 3 backup snapshots, compacted JSONL chat histories (`chat_history.rs`).
4. **Rust `%LOCALAPPDATA%\EpilodParty\`:** Seekbar thumbnail LRU cache, DM media cache, staged updater payloads (`updates/`).
5. **Cloudflare SQLite Durable Objects:**
   - `RoomDO`: Room control (`hostTokenHash`, `adminUsernames`), playback state (`position`, `paused`, `seq`), peer metadata, rate limits, TURN quota tracking.
   - `PresenceDO`: Watcher Ed25519 pubkey, Friend Tag claims (`hdir:<2hex>` shards), friends/requests/blocklist, offline inbox, room tokens, OAuth linked cloud backup vault.
   - `SquadDO`: Squad definitions, member lists, messages/tokens.
