import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

test("VC-001: leaveVoiceSession and joinVoiceSession clear stale streamError, speaking, and micTestActive state", () => {
  const src = fs.readFileSync(
    path.join(process.cwd(), "src", "lib", "voiceActions.ts"),
    "utf8",
  );
  const joinIdx = src.indexOf("export function joinVoiceSession");
  const leaveIdx = src.indexOf("export function leaveVoiceSession");
  assert.ok(joinIdx > 0 && leaveIdx > joinIdx);
  assert.ok(src.includes("serializeVoiceAction"), "join/leave must be serialized");

  const joinBody = src.slice(joinIdx, leaveIdx);
  const leaveBody = src.slice(leaveIdx, leaveIdx + 900);

  for (const field of ["micTestActive: false", "streamError: null", "bluetoothHfpDropped: false", "speakingPeers: []"]) {
    assert.ok(joinBody.includes(field), `joinVoiceSession must clear ${field}`);
  }
  assert.ok(
    joinBody.indexOf("streamError: null") < joinBody.indexOf("await voiceJoin("),
    "joinVoiceSession must clear stale streamError before awaiting voiceJoin",
  );
  for (const field of ['streamStatus: "idle"', "streamError: null", "bluetoothHfpDropped: false", "localSpeaking: false", "speakingPeers: []"]) {
    assert.ok(leaveBody.includes(field), `leaveVoiceSession must clear ${field}`);
  }
});

test("VC-002: Hot-Mic preDeafenMuted syncs across UI clicks and Rust local-state", () => {
  const voiceStoreSrc = fs.readFileSync(
    path.join(process.cwd(), "src", "store", "useVoiceStore.ts"),
    "utf8",
  );
  assert.ok(
    voiceStoreSrc.includes("preDeafenMuted: clearingDeafen ? false : !s.deafened ? muted : s.preDeafenMuted"),
    "setMuted must keep preDeafenMuted updated when not deafened",
  );
  assert.ok(
    voiceStoreSrc.includes('typeof preDeafenMuted === "boolean"'),
    "applyLocalState must accept authoritative preDeafenMuted from Rust",
  );
  const appStoreSrc = fs.readFileSync(
    path.join(process.cwd(), "src", "store", "useAppStore.ts"),
    "utf8",
  );
  assert.ok(
    appStoreSrc.includes("const switchingRooms = Boolean(prev.roomCode && prev.roomCode !== cleaned);") &&
      appStoreSrc.includes("useVoiceStore.getState().resetSession();"),
    "enterRoom must reset voice session when switching rooms directly",
  );
});
