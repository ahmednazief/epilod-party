# Epilod Party — Phase 06 Text Chat, DMs, Reactions, Polls & Ratings Findings (`v0.4.3`)

**Audit Phase:** Phase 06 (Batch 2)  
**Domains Covered:** `D07` (Chat & Messaging 7.1–7.5), `D28` (Unicode/Arabic/RTL/Emoji in messaging)  
**Baseline Commit:** `4f5b24c`  
**Executed Evidence:** `chat_history::tests`, `dm_extras::tests`, `room.test.js`, `reliability.test.js`, `reactions.test.ts`, `newFeatures.test.ts`, `ratings.test.ts` (`phase01-*.txt`).

---

## 1. Layered Verification Summary (`D07`, `D28`)

| Surface | Inspected Files | Executed Tests | Verdict | Notes |
| --- | --- | --- | --- | --- |
| **Room Chat & History** | `ChatSidebar.tsx`, `useChatStore.ts`, `chat_history.rs`, `room.js` | `chat_history::tests`, `room.test.js` | `FAIL` (`DEF-024`) | `chat.test.ts` is `SOURCE_REGEX_ONLY` (`DEF-011`); remote `chatEdit` bypasses 5m window (`DEF-024`) |
| **Ephemeral Chat Images** | `chatImages.ts`, `useChatStore.ts`, `lib.rs` (`save_chat_image_file`) | None (canvas/WebP) | `PARTIAL` | `MAX_CACHED_CHAT_IMAGES=64` & `safeRevokeObjectUrl` bound memory; `save_chat_image_file` lacks reparse/`..` guard (`DEF-012`) |
| **Direct Messages (DMs) & E2EE** | `FriendsDrawer.tsx`, `dmCrypto.ts`, `dmHistory.ts`, `dm_extras.rs`, `presence.js` | `dm_extras::tests`, `reliability.test.js` | `FAIL` (`DEF-001, DEF-002, DEF-019, DEF-020`) | See Phase 01/03 for E2EE downgrade, MITM, `localStorage` privkey, and alarm bugs |
| **Reactions, Polls & Ratings** | `useReactionStore.ts`, `usePollStore.ts`, `useRatingStore.ts`, `p2p.rs` | `newFeatures.test.ts`, `ratings.test.ts` | `PARTIAL` | `usePollStore` enforces creator/host-only close & option bounds; `reactions.test.ts` is regex-only |
| **Arabic / RTL / Emoji / XSS** | `ChatSidebar.tsx`, `WatchSquadsModal.tsx`, `room.js` | `room.test.js` | `PARTIAL` | `dir="auto"` used on message text; React escapes all text; zero `innerHTML` sinks |

---

## 2. Confirmed Phase 06 Defects

### `DEF-024` [`P3` Low — `D07.2` / `D07.4` / `D39`] Remote `chatEdit` Bypasses the 5-Minute Edit Window Check
- **Location:** [useChatStore.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/store/useChatStore.ts#L441), [room.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/room.js#L1392-L1407)
- **Root Cause:** `applyMessageEdit` enforces `editedAt - m.timestampMs <= CHAT_EDIT_WINDOW_MS` (5 minutes) **only** when `options?.isSelf` is true (`line 441`), and `RoomDO` relays `chatEdit` without checking message age. Any remote peer can send `chatEdit` for an arbitrarily old `msgId` they sent earlier (including persisted history messages loaded in the room) and silently alter historical chat records.
- **Remediation:** Enforce `editedAt - m.timestampMs <= CHAT_EDIT_WINDOW_MS` for remote edits too (when `!options?.isSelf`), and reject edits on messages older than 5 minutes.

### Cross-Referenced Phase 01 & 03 Defects Directly Affecting Phase 06
- **`DEF-001` (`P1`):** Public-key-only v1 DM "E2EE" fallback.
- **`DEF-002` (`P1`):** Unauthenticated ECDH key exchange (MITM) & plaintext `ep.dmEcdh.v1` private key in `localStorage`.
- **`DEF-012` (`P2`):** `save_chat_image_file` missing symlink/reparse-point/`..` path guards.
- **`DEF-019` (`P2`):** `ecdhKeySentToPeers` never clears when peer comes online.
- **`DEF-020` (`P2`):** `PresenceDO` offline DM/media delivery overwrites single DO alarm with 14-day TTL.
