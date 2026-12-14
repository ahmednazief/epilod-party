# Epilod Party — Phase 05 Voice System, Audio DSP, P2P Mesh & Cloudflare TURN Findings (`v0.4.3`)

**Audit Phase:** Phase 05 (Batch 2)  
**Domains Covered:** `D06` (Voice System 6.1–6.7)  
**Baseline Commit:** `4f5b24c`  
**Raw Evidence Log:** [phase05-voice-turn-tests.txt](file:///d:/My%20Projects/Applications/Epilod-Party/docs/audits/master-audit/evidence/test-logs/phase05-voice-turn-tests.txt)  
**Honest Boundary:** All executed tests (`turn::tests` 18/18, `voice::tests` 25/25, `voice_dsp::tests` 39/39, `p2p::tests` in `phase01-cargo-tests.txt`) are **unit / local loopback / mock TURN server** tests. **Live Cloudflare TURN** (`BLK-002`), **2-PC real-network voice** (`BLK-001`), **BT HFP hardware matrix** (`BLK-004`), and **15m/60m soak tests** (`BLK-006`) remain `BLOCKED` / `NOT TESTED`.

---

## 1. Layered Verification Summary (`D06` 6.1–6.7)

| Sub-Layer | Components Inspected | Executed Tests | Verdict | Notes |
| --- | --- | --- | --- | --- |
| **6.1 Audio Input & Device Hotplug** | `voice.rs` (`cpal`/WASAPI, BT HFP detection, device dirty flags) | `voice::tests` (25/25) | `PARTIAL` | BT HFP auto-skip & hotplug watcher race covered in unit tests; physical USB/BT unplug & multi-HW matrix blocked (`BLK-004`) |
| **6.2 Audio Processing & DSP** | `voice_dsp.rs`, `dpdfnet_onnx.rs`, `speaker_isolation.rs`, `audiopus`, `rubato` | `voice_dsp::tests` (39/39) | `PARTIAL` | AEC3, DPDFNet, compressor, gate, jitter buffer, ABR tested on synthetic/golden corpus; live mic acoustics require HW |
| **6.3 P2P Connectivity** | `p2p.rs` (ChaCha20-Poly1305 UDP mesh, candidate probing, NAT) | `p2p::tests` (loopback 8-peer mesh & DoS) | `PARTIAL` | 2-PC real-NAT traversal blocked (`BLK-001`) |
| **6.4 Cloudflare TURN Fallback** | `turn.rs`, `p2p.rs:5146-5182,7276-7370`, `room.js:1224-1309` | `turn::tests` (18/18 mock UDP/TLS) | `FAIL` (`DEF-022`) + `BLK-002` | Client `turn.rs` hardened (`native_tls` cert check, `438` nonce rotation, `Refresh(0)` teardown, UDP-vs-TLS 350ms race, blackhole probe); **`RoomDO` quota DoS (`DEF-022`)**; live CF TURN blocked (`BLK-002`) |
| **6.5–6.6 Voice Quality & Resilience** | `p2p.rs`, `voice.rs`, `voiceConnectivity.ts` | `voiceConnectivity.test.mjs` | `PARTIAL` | 15m/60m soak tests `#[ignore]`d (`BLK-006`); sleep/wake & live packet-loss deferred to Phase 10/19 |
| **6.7 Voice Controls & Persistence** | `useVoiceStore.ts`, `voiceActions.ts`, `voicePeerOverrides.ts`, `voice.rs` | `voice.rs` (`pre_deafen_mute_state`) | `PARTIAL` | Per-peer volume/mute & deafen state logic verified; `voice.test.ts` & `voice_audit.test.ts` are `SOURCE_REGEX_ONLY` (`DEF-011`) |

---

## 2. Confirmed Phase 05 Defects

### `DEF-022` [`P2` Medium — `D06.4` / `D01.3` / `D14`] `RoomDO` `requestTurnCredentials` Rate Limit Is Per-WebSocket Only, Allowing Global `TURN_MONTHLY_MAX_GRANTS` Exhaustion via Reconnects
- **Location:** [room.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/room.js#L1224-L1263) (`checkRateLimit(ws, "turnCreds")` vs `rateState = new WeakMap()`), [presence.js](file:///d:/My%20Projects/Applications/Epilod-Party/server/epilod-sync/src/presence.js) (`consumeTurnQuota`)
- **Root Cause:** `RoomDO` guards `requestTurnCredentials` with `this.checkRateLimit(ws, "turnCreds")` (12/hour), which is stored in `this.rateState` keyed by the ephemeral `ws` object. By opening 2 WebSocket connections to any room and reconnecting repeatedly, an attacker resets the `turnCreds` bucket on every socket and triggers `quotaStub.consumeTurnQuota(monthKey, monthlyCap)` + Cloudflare TURN REST API calls on every reconnect, exhausting the global `TURN_MONTHLY_MAX_GRANTS` (default `20,000`/month) for all Epilod Party users.
- **Remediation:** Enforce a persistent IP-hashed (`X-Epilod-Client`) cooldown/quota in `RoomDO` `room_rate_limits` SQLite (e.g., max 12 TURN credential grants per IP hash per hour per room, and bounded per-IP global quota) before calling `consumeTurnQuota`.

### `DEF-023` [`P3` Low — `D06.7` / `D11`] `useVoiceStore.setPeerVolume` / `syncPeerIdentity` Relies on Unauthenticated `peerWatcherIds` (`DEF-010`)
- **Location:** [useVoiceStore.ts](file:///d:/My%20Projects/Applications/Epilod-Party/src/store/useVoiceStore.ts#L494-L540)
- **Root Cause:** `setPeerVolume` and `syncPeerIdentity` promote legacy username-keyed overrides in `ep.voice.peerVolumes` to `watcherId` keys using `useAppStore.getState().peerWatcherIds`, which is populated from unauthenticated `~EP2:WT:` signals (`DEF-010`). A malicious peer claiming another user's `watcherId` inherits or overwrites their saved per-friend volume/mute override.
- **Remediation:** Resolves automatically once `DEF-010` signs room watcher cards with Ed25519.
