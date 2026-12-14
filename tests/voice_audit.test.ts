import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

test("VC-001: leaveVoiceSession and joinVoiceSession clear stale streamError, speaking, and micTestActive state", () => {
  const src = fs.readFileSync(
    path.join(process.cwd(), "src", "lib", "voiceActions.ts"),
    "utf8",
  );
  const joinIdx = src.indexOf("export async function joinVoiceSession");
  const leaveIdx = src.indexOf("export async function leaveVoiceSession");
  assert.ok(joinIdx > 0 && leaveIdx > joinIdx);

  const joinBody = src.slice(joinIdx, leaveIdx);
  const leaveBody = src.slice(leaveIdx, leaveIdx + 700);

  for (const field of ["micTestActive: false", "streamError: null", "bluetoothHfpDropped: false", "speakingPeers: []"]) {
    assert.ok(joinBody.includes(field), `joinVoiceSession must clear ${field}`);
  }
  for (const field of ['streamStatus: "idle"', "streamError: null", "bluetoothHfpDropped: false", "localSpeaking: false", "speakingPeers: []"]) {
    assert.ok(leaveBody.includes(field), `leaveVoiceSession must clear ${field}`);
  }
});
