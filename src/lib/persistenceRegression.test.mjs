import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

function readSrc(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

test("all ep.voice.* keys written by useVoiceStore are included in dataBackup SETTINGS_STORAGE_KEYS", () => {
  const voiceSrc = readSrc("src/store/useVoiceStore.ts");
  const backupSrc = readSrc("src/lib/dataBackup.ts");

  const keyMatches = [...voiceSrc.matchAll(/"(ep\.voice\.[a-zA-Z0-9_.]+)"/g)].map((m) => m[1]);
  const uniqueVoiceKeys = [...new Set(keyMatches)];
  assert.ok(uniqueVoiceKeys.length >= 25, `Expected at least 25 ep.voice.* keys, found ${uniqueVoiceKeys.length}`);

  for (const key of uniqueVoiceKeys) {
    assert.ok(
      backupSrc.includes(`"${key}"`),
      `Missing voice key ${key} in dataBackup.ts SETTINGS_STORAGE_KEYS`,
    );
  }
});

test("useVoiceStore.hydrateFromStorage restores all persisted voice config fields", () => {
  const voiceSrc = readSrc("src/store/useVoiceStore.ts");
  const hydrateIdx = voiceSrc.indexOf("hydrateFromStorage: () => {");
  assert.ok(hydrateIdx !== -1, "hydrateFromStorage not found in useVoiceStore.ts");
  const hydrateBlock = voiceSrc.slice(hydrateIdx, hydrateIdx + 3000);

  const expectedFields = [
    "voiceEnabled",
    "inputDevice",
    "outputDevice",
    "inputMode",
    "pttVk",
    "pttMod",
    "muteVk",
    "muteMod",
    "deafenVk",
    "deafenMod",
    "hotkeyScope",
    "sensitivityDb",
    "autoSensitivity",
    "noiseMode",
    "compressionEnabled",
    "duckingMode",
    "cinemaTightGate",
    "noisyRoomMode",
    "spatialPan",
    "echoGuardEnabled",
    "aecEnabled",
    "engineMode",
    "useWindowsCommAec",
    "allowRelayForOthers",
    "allowRelayedVoice",
    "masterVolume",
    "peerOverrides",
  ];

  for (const field of expectedFields) {
    assert.ok(
      hydrateBlock.includes(`${field}:`),
      `useVoiceStore.hydrateFromStorage() is missing field ${field}`,
    );
  }
});

test("useNotificationPrefsStore exposes hydrateFromStorage and dataBackup invokes it", () => {
  const notifStoreSrc = readSrc("src/store/useNotificationPrefsStore.ts");
  const backupSrc = readSrc("src/lib/dataBackup.ts");

  assert.ok(notifStoreSrc.includes("hydrateFromStorage: () => void;"));
  assert.ok(notifStoreSrc.includes("hydrateFromStorage: () => {"));
  assert.ok(backupSrc.includes("useNotificationPrefsStore.getState().hydrateFromStorage()"));
});

test("usePlayerStore resetForNewFile and reset do not overwrite volume or muted", () => {
  const playerSrc = readSrc("src/store/usePlayerStore.ts");
  const resetNewFileIdx = playerSrc.indexOf("resetForNewFile: () => {");
  const resetIdx = playerSrc.indexOf("reset: () => {");
  assert.ok(resetNewFileIdx !== -1 && resetIdx !== -1);

  const resetNewFileBlock = playerSrc.slice(resetNewFileIdx, resetIdx);
  const resetBlock = playerSrc.slice(resetIdx, resetIdx + 700);

  assert.ok(!resetNewFileBlock.includes("volume:"), "resetForNewFile must not reset volume");
  assert.ok(!resetNewFileBlock.includes("muted:"), "resetForNewFile must not reset muted");
  assert.ok(!resetBlock.includes("volume:"), "reset must not reset volume");
  assert.ok(!resetBlock.includes("muted:"), "reset must not reset muted");
});
