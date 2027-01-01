import test from "node:test";
import assert from "node:assert/strict";
import {
  mergeParticipantVoiceEntry,
  resolveVoiceConnectivity,
  countActiveRoomVoicePeers,
  shouldAcceptDiagnosticsRoster,
} from "./voiceConnectivity.ts";

test("inVoice=true with transport=blocked keeps peerInVoice=true but peerVoiceUsable=false", () => {
  const state = resolveVoiceConnectivity({ inVoice: true, transport: "blocked" });
  assert.equal(state.peerInVoice, true);
  assert.equal(state.peerVoiceBlocked, true);
  assert.equal(state.peerVoiceUsable, false);

  const unavail = resolveVoiceConnectivity({ inVoice: true, transport: "unavailable" });
  assert.equal(unavail.peerInVoice, true);
  assert.equal(unavail.peerVoiceBlocked, true);
  assert.equal(unavail.peerVoiceUsable, false);
});

test("muted/silent participant with direct/relayed transport remains peerInVoice=true and peerVoiceUsable=true", () => {
  const direct = resolveVoiceConnectivity({ inVoice: true, transport: "directWan" });
  assert.equal(direct.peerInVoice, true);
  assert.equal(direct.peerVoiceBlocked, false);
  assert.equal(direct.peerVoiceUsable, true);

  const relayed = resolveVoiceConnectivity({ inVoice: true, transport: "relayed" });
  assert.equal(relayed.peerInVoice, true);
  assert.equal(relayed.peerVoiceBlocked, false);
  assert.equal(relayed.peerVoiceUsable, true);
});

test("countActiveRoomVoicePeers excludes stale roster entries for peers who left the room", () => {
  const roster = [
    { username: "Alice", inVoice: true },
    { username: "GhostPeer", inVoice: true },
    { username: "Bob", inVoice: false },
  ];
  const participants = [{ username: "SelfUser" }, { username: "Alice" }, { username: "Bob" }];
  assert.equal(countActiveRoomVoicePeers(roster, participants, "SelfUser", true), 2);
  assert.equal(countActiveRoomVoicePeers(roster, participants, "SelfUser", false), 1);

  // Unexpected Syncplay disconnect clears roster -> count reflects only local joined state
  assert.equal(countActiveRoomVoicePeers([], participants, "SelfUser", true), 1);
  assert.equal(countActiveRoomVoicePeers([], participants, "SelfUser", false), 0);
});

test("shouldAcceptDiagnosticsRoster rejects stale diagnostics across disconnect, roster push, reconnect, and unmount", () => {
  const base = {
    mounted: true,
    requestSeq: 2,
    latestRequestSeq: 2,
    requestRosterGen: 5,
    currentRosterGen: 5,
    requestRoomCode: "ROOM1",
    currentRoomCode: "ROOM1",
    syncState: "connected",
  };
  assert.equal(shouldAcceptDiagnosticsRoster(base), true);

  // Slow diagnostics arriving after disconnect / clearRoster
  assert.equal(
    shouldAcceptDiagnosticsRoster({ ...base, syncState: "disconnected", currentRosterGen: 6 }),
    false,
  );
  // Slow diagnostics arriving after a newer voice://roster event
  assert.equal(shouldAcceptDiagnosticsRoster({ ...base, currentRosterGen: 6 }), false);
  // Reconnect while an earlier request is still pending
  assert.equal(shouldAcceptDiagnosticsRoster({ ...base, latestRequestSeq: 3 }), false);
  // Component unmount with an outstanding request
  assert.equal(shouldAcceptDiagnosticsRoster({ ...base, mounted: false }), false);
  // Room changed while request was in flight
  assert.equal(shouldAcceptDiagnosticsRoster({ ...base, currentRoomCode: "ROOM2" }), false);
});

test("RoomDO authoritative inVoice merges cleanly and turnRelayed is usable", () => {
  const merged = mergeParticipantVoiceEntry(
    { username: "Omar", inVoice: true, voiceMuted: true, voiceDeafened: false },
    null,
  );
  assert.equal(merged?.inVoice, true);
  assert.equal(merged?.muted, true);
  assert.equal(merged?.deafened, false);

  const turnState = resolveVoiceConnectivity({ inVoice: true, transport: "turnRelayed" });
  assert.equal(turnState.peerInVoice, true);
  assert.equal(turnState.peerVoiceBlocked, false);
  assert.equal(turnState.peerVoiceUsable, true);
});

test("explicit inVoice=false clears stale P2P entry while undefined preserves Syncplay fallback", () => {
  const stale = {
    username: "Omar",
    voiceId: 1,
    epoch: 1,
    inVoice: true,
    muted: false,
    deafened: false,
    transport: "directWan",
    relayVia: null,
    rttMs: 25,
    lossPct: 0,
    jitterMs: 2,
    bitrateKbps: 32,
    qualityBars: 4,
    healthReason: null,
    healthFix: null,
  };
  assert.equal(
    mergeParticipantVoiceEntry({ username: "Omar", inVoice: false }, stale),
    null,
  );
  assert.deepEqual(
    mergeParticipantVoiceEntry({ username: "Omar", inVoice: undefined }, stale),
    stale,
  );
});

test("remote peer in voice is not flagged blocked when local user has not joined voice", () => {
  const state = resolveVoiceConnectivity(
    { inVoice: true, transport: "unavailable" },
    { localJoined: false },
  );
  assert.equal(state.peerInVoice, true);
  assert.equal(state.peerVoiceBlocked, false);
  assert.equal(state.peerVoiceUsable, false);
});
