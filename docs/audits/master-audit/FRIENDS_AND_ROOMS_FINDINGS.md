# Epilod Party — Phase 03 & 04 Friends, Presence, Rooms & Watch Squads Findings (`v0.4.3`)

**Audit Phases:** Phase 03 (Friends & Presence) & Phase 04 (Rooms, Watch Squads & Party Management) — Batch 1  
**Domains Covered:** `D04` (Friends 4.1–4.4), `D05` (Rooms & Party Management), `D39` (Business Logic & Permission Rules)  
**Baseline Commit:** `4f5b24c`  
**Executed Evidence:** Worker Vitest (`room.test.js` 39/39, `reliability.test.js` 13/13, `security.test.js`, `security_audit.test.js`), `tests/friendsAndDm.test.ts`, `tests/partyInvites.test.ts`, `tests/roomControl.test.ts`, `tests/readyPlayGate.test.ts`, `tests/recentRooms.test.ts`, `src/lib/roomSessionLogic.test.mjs`, `src/lib/watchTogether.test.mjs` (`phase01-*.txt`).

---

## Part 1 — Phase 03: Friends System & Presence (`D04`, `D39`)

### 1.1 Confirmed Phase 03 Defects

#### `DEF-019` [`P2` Medium — `D04.2` / `D07` / `D01.5`] `ecdhKeySentToPeers` Module-Level Set Never Clears on Peer Online/Reconnect or Account Switch, Trapping Offline Peers on Broken v1 DM Fallback
- **Location:** [useFriendsStore.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/store/useFriendsStore.ts#L44-L61), [presence.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/presence.js#L2886-L2910)
- **Root Cause:** `advertiseDmEcdhKeyToPeer(targetId)` inserts `targetId` into the module-level `ecdhKeySentToPeers` `Set` and sends an **ephemeral** `dmEcdhKey` message (`presenceSendEphemeral`), which is NOT stored in `offline_inbox`. If the friend is offline when the thread is first opened, `PresenceDO` drops the ephemeral message, yet `targetId` remains permanently in `ecdhKeySentToPeers` for the entire app session (and even across reconnects or OAuth account switches).
- **Impact:** The peer never receives the sender's P-256 ECDH public key after coming online and remains stuck on the broken public-key-only v1 DM fallback (`DEF-001`) until the sender restarts Epilod Party.
- **Remediation:** Clear `ecdhKeySentToPeers` on `presence://ready`, on peer offline→online transitions, and on OAuth account restore; ideally persist signed ECDH public keys in `PresenceDO` `presence_meta` so friends always fetch them reliably even offline.

#### `DEF-020` [`P2` Medium — `D04.1` / `D14` / `D29`] `PresenceDO` Offline DM / Media Delivery Unconditionally Overwrites Single DO Alarm, Starving Friend-Request Reconciliation & 30-Min Voice Expiry
- **Location:** [presence.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/presence.js#L3863), [presence.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/presence.js#L3944)
- **Root Cause:** `deliverDirectMessage()` calls `await this.ctx.storage.setAlarm(sentAt + OFFLINE_INBOX_TTL_MS)` (14 days!) and `deliverDirectMedia()` calls `await this.ctx.storage.setAlarm(sentAt + mediaTtlMs)` directly instead of calling `this.scheduleNextAlarm()` (which computes `Math.min(...)` across all pending alarms).
- **Impact:** Receiving a single offline DM while a friend-request `accepting` reconciliation retry (seconds/minutes away) or a 30-minute voice media expiration is pending pushes the single Durable Object alarm **14 days into the future**, delaying friend acceptance reconciliation and sensitive voice-note deletion!
- **Remediation:** Replace direct `this.ctx.storage.setAlarm(...)` calls in `deliverDirectMessage` and `deliverDirectMedia` with `await this.scheduleNextAlarm(sentAt)`.

### 1.2 Phase 03 Coverage & Blind Spots
- **Verified Strong:** `PresenceDO` enforces `MAX_FRIENDS = 60`, `MAX_BLOCKED = 500`, `DECLINE_COOLDOWN_MS = 7d`, `MAX_OFFLINE_INBOX = 60` (`15` per sender), `SENDER_COOLDOWN_MS` invite coalescing, blocked-user invite rejection (`deliverInvite`), room-token revocation on disconnect (`webSocketClose`), and `lastSeenAt` ordering (`NET-14` in `reliability.test.js`).
- **Remaining Gaps (Logged in `BLOCKED_AND_UNTESTED_ITEMS.md`):** `dmTyping`, `dmRead`, `revokeRoomTokens`, 7-day `decline` cooldown, and `PresenceDO` sleep/wake ghost presence transitions lack dedicated Vitest integration tests; `friendsAndDm.test.ts` is `SOURCE_REGEX_ONLY` (`DEF-011`) and does not exercise live Zustand store behavior.

---

## Part 2 — Phase 04: Rooms, Watch Squads & Party Management (`D05`, `D39`)

### 2.1 Confirmed Phase 04 Defects

#### `DEF-021` [`P1` High — `D05` / `D38` / `D36`] Watch Squads End-to-End Join Flow Is Unusable in UI (`inviteCode` Missing), Missing `leaveSquad` Action, Zero Error Feedback & Orphaned `SquadDO` Metadata
- **Location:** [WatchSquadsModal.tsx](file:///d:/My%20Projects/Applications/Epilod-Party/src/components/ui/WatchSquadsModal.tsx#L74-L88), [WatchSquadsModal.tsx](file:///d:/My%20Projects/Applications/Epilod-Party/src/components/ui/WatchSquadsModal.tsx#L160-L172), [useSquadsStore.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/store/useSquadsStore.ts#L112-L224), [squad.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/squad.js#L255-L258)
- **Root Cause (compounding `DEF-003` and `DEF-008`):**
  1. `SquadDO` requires a valid `inviteCode` on `action: "join"` (`squad.js:207-214`), returning `403 unauthorized` if omitted. However, `useSquadsStore.ts:128` **discards `created.inviteCode`** on creation, and `WatchSquadsModal.tsx:79,160-172` provides **no invite-code input field** and calls `joinSquad(joinCode.trim(), self)` with an empty `inviteCode`. No user can join another user's Watch Squad through the UI even if CORS (`DEF-008`) is fixed.
  2. `SquadDO` implements `action: "leave"`, but `useSquadsStore.ts` and `WatchSquadsModal.tsx` expose **no `leaveSquad` method or UI button** (users can never leave a squad or free one of their 5 squad slots!).
  3. On `squad.js:255-258`, when the squad owner or final member calls `leave`, `squad_meta` is never deleted and `owner_id` is never reassigned, leaving permanently orphaned squad records.
  4. `WatchSquadsModal.tsx` provides **zero error feedback** when `createSquad`, `joinSquad`, or `sendSquadMessage` fails, uses non-crypto `Math.random()` for room codes (`line 107`), and lacks Escape-key dismissal or modal focus trapping.
- **Remediation:** Fix CORS (`DEF-008`) & `SquadDO` Ed25519 membership auth (`DEF-003`), persist/copy a combined `squadId:inviteCode` invite string, add `leaveSquad` + owner reassignment / empty-squad cleanup in `SquadDO`, surface user-visible error toasts, and add a full Vitest integration test file `server/epilod-sync/test/squad.test.js`.

#### Cross-Referenced Phase 01 Defects Directly Affecting Phase 04
- **`DEF-003` (`P1`):** `SquadDO` `action: "join"` allows anyone with `inviteCode` to hijack/evict any member or the owner via `INSERT OR REPLACE` on arbitrary `watcherId`.
- **`DEF-008` (`P1`):** `OPTIONS /squad` returns `405` and `SquadDO` omits `Access-Control-Allow-Origin`, breaking all `/squad` calls from WebView2.
- **`DEF-010` (`P2`):** Unauthenticated room `~EP2:WT:` watcher cards allow spoofing Verified Badges and polluting peer co-watch records.

### 2.2 `RoomDO` Verification Summary (`room.js`)
- **Verified Strong (via 39/39 `room.test.js` + source audit):**
  - Room capacity (`MAX_ROOM_USERS = 16`), watcher cap (`MAX_WATCHERS = 32`), message cap (`4096 B`), strike decay (`10 / 60s`), persistent bad-password lockout (`4029`).
  - `hostOnly` authority with 32-byte SHA-256 `hostToken`, `HOST_RECONNECT_GRACE_MS` (60s) automatic unlock (`hostAbsentUnlocked`), explicit `releaseHost`, `setAdmin` host-only guard, admin revocation on disconnect.
  - Ghost eviction (`GHOST_IDLE_TIMEOUT_MS = 90s`), `HANDSHAKE_TIMEOUT_MS = 10s`, `EMPTY_CLEANUP_ALARM_MS = 65s` full SQLite cleanup (`room_state`, `room_rate_limits`).
  - `/peek` capability proof gating (`peersPreview` hidden without valid proof).
- **Remaining Test Gaps (`room.test.js`):** Explicit Vitest coverage is still missing for `releaseHost`, `GHOST_IDLE_TIMEOUT_MS` reaping, `EMPTY_CLEANUP_ALARM_MS` cleanup, and **zero** Vitest tests exist for `SquadDO` (`squad.js`).
