import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import esbuild from "esbuild";

const ROOT = process.cwd();

function readSrc(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function createMemoryStorage() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key) {
      store.delete(key);
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
  };
}

const recordedInvokes = [];
globalThis.window = { __TAURI_INTERNALS__: {} };
globalThis.__EPILOD_TEST_INVOKE__ = async (cmd, args) => {
  recordedInvokes.push({ cmd, args });
  return undefined;
};

async function loadStoreModule(entryRelPath) {
  const result = await esbuild.build({
    entryPoints: [path.join(ROOT, entryRelPath)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    plugins: [
      {
        name: "mock-tauri-core",
        setup(build) {
          build.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({
            path: "mock-tauri-core",
            namespace: "mock-tauri",
          }));
          build.onLoad({ filter: /.*/, namespace: "mock-tauri" }, () => ({
            contents: `
              export const invoke = (...args) => globalThis.__EPILOD_TEST_INVOKE__(...args);
              export const Channel = class {};
            `,
            loader: "js",
          }));
        },
      },
    ],
  });

  const code = result.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  return import(dataUrl);
}

// --- Static coverage check (distinct value: ensures backup manifest includes all voice keys) ---

test("static: all ep.voice.* keys written by useVoiceStore are included in dataBackup SETTINGS_STORAGE_KEYS", () => {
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

// --- Runtime tests: useVoiceStore.hydrateFromStorage() ---

test("runtime: useVoiceStore.hydrateFromStorage hydrates representative settings, defaults, malformed values, and legacy peer overrides", async () => {
  const storage = createMemoryStorage();
  globalThis.localStorage = storage;
  recordedInvokes.length = 0;

  const { useVoiceStore } = await loadStoreModule("src/store/useVoiceStore.ts");

  // 1. Representative persisted settings
  storage.setItem("ep.voice.enabled", "false");
  storage.setItem("ep.voice.inputDevice", "mic-usb-1");
  storage.setItem("ep.voice.outputDevice", "headphones-2");
  storage.setItem("ep.voice.inputMode", "ptt");
  storage.setItem("ep.voice.pttVk", "80");
  storage.setItem("ep.voice.pttMod", "3");
  storage.setItem("ep.voice.muteVk", "75");
  storage.setItem("ep.voice.muteMod", "2");
  storage.setItem("ep.voice.deafenVk", "76");
  storage.setItem("ep.voice.deafenMod", "4");
  storage.setItem("ep.voice.hotkeyScope", "focused");
  storage.setItem("ep.voice.sensitivityDb", "-42");
  storage.setItem("ep.voice.autoSensitivity", "false");
  storage.setItem("ep.voice.noiseMode", "strong");
  storage.setItem("ep.voice.compression", "false");
  storage.setItem("ep.voice.duckingMode", "off");
  storage.setItem("ep.voice.cinemaTightGate", "false");
  storage.setItem("ep.voice.noisyRoomMode", "true");
  storage.setItem("ep.voice.spatialPan", "true");
  storage.setItem("ep.voice.echoGuard", "false");
  storage.setItem("ep.voice.aecEnabled", "false");
  storage.setItem("ep.voice.engineMode", "classic");
  storage.setItem("ep.voice.useWindowsCommAec.v2", "false");
  storage.setItem("ep.voice.allowRelayForOthers", "false");
  storage.setItem("ep.voice.allowRelayedVoice", "false");
  storage.setItem("ep.voice.masterVolume", "1.35");
  storage.setItem(
    "ep.voice.peerVolumes",
    JSON.stringify({ "peer-1": { volume: 1.5, muted: true } }),
  );

  useVoiceStore.getState().hydrateFromStorage();
  let state = useVoiceStore.getState();

  assert.equal(state.voiceEnabled, false);
  assert.equal(state.inputDevice, "mic-usb-1");
  assert.equal(state.outputDevice, "headphones-2");
  assert.equal(state.inputMode, "ptt");
  assert.equal(state.pttVk, 80);
  assert.equal(state.pttMod, 3);
  assert.equal(state.muteVk, 75);
  assert.equal(state.muteMod, 2);
  assert.equal(state.deafenVk, 76);
  assert.equal(state.deafenMod, 4);
  assert.equal(state.hotkeyScope, "focused");
  assert.equal(state.sensitivityDb, -42);
  assert.equal(state.autoSensitivity, false);
  assert.equal(state.noiseMode, "strong");
  assert.equal(state.compressionEnabled, false);
  assert.equal(state.duckingMode, "off");
  assert.equal(state.cinemaTightGate, false);
  assert.equal(state.noisyRoomMode, true);
  assert.equal(state.spatialPan, true);
  assert.equal(state.echoGuardEnabled, false);
  assert.equal(state.aecEnabled, false);
  assert.equal(state.engineMode, "classic");
  assert.equal(state.useWindowsCommAec, false);
  assert.equal(state.allowRelayForOthers, false);
  assert.equal(state.allowRelayedVoice, false);
  assert.equal(state.masterVolume, 1.35);
  assert.deepEqual(state.peerOverrides, { "peer-1": { volume: 1.5, muted: true } });
  assert.equal(recordedInvokes.length, 0, "should not invoke backend when not joined");

  // 2. Missing keys -> defaults
  storage.clear();
  useVoiceStore.getState().hydrateFromStorage();
  state = useVoiceStore.getState();
  assert.equal(state.voiceEnabled, true);
  assert.equal(state.inputDevice, "default");
  assert.equal(state.inputMode, "vad");
  assert.equal(state.pttVk, 0x77);
  assert.equal(state.muteVk, 0x4d);
  assert.equal(state.muteMod, 5);
  assert.equal(state.deafenVk, 0x44);
  assert.equal(state.deafenMod, 5);
  assert.equal(state.sensitivityDb, -50);
  assert.equal(state.masterVolume, 1.0);
  assert.deepEqual(state.peerOverrides, {});

  // 3. Malformed and out-of-range values -> safe fallbacks
  storage.setItem("ep.voice.pttVk", "not-a-number");
  storage.setItem("ep.voice.sensitivityDb", "-999");
  storage.setItem("ep.voice.masterVolume", "9.9");
  storage.setItem("ep.voice.inputMode", "invalid-mode");
  storage.setItem("ep.voice.peerVolumes", "{bad-json");

  useVoiceStore.getState().hydrateFromStorage();
  state = useVoiceStore.getState();
  assert.equal(state.pttVk, 0x77);
  assert.equal(state.sensitivityDb, -75);
  assert.equal(state.masterVolume, 2.0);
  assert.equal(state.inputMode, "vad");
  assert.deepEqual(state.peerOverrides, {});

  // 4. Legacy username-keyed peerVolumes compatibility (vs watcherId-keyed)
  storage.clear();
  storage.setItem("ep.voice.peerVolumes", JSON.stringify({ "LegacyUser": { volume: 0.75, muted: false } }));
  useVoiceStore.getState().hydrateFromStorage();
  state = useVoiceStore.getState();
  assert.deepEqual(state.peerOverrides, { legacyuser: { volume: 0.75, muted: false } });
});

test("runtime: useVoiceStore.hydrateFromStorage preserves transient session fields and syncs backend when joined", async () => {
  const storage = createMemoryStorage();
  globalThis.localStorage = storage;
  recordedInvokes.length = 0;

  // Load useVoiceStore and useAppStore from a shared bundle so peerWatcherIds is populated on the same instance
  const shared = await esbuild.build({
    stdin: {
      contents: `
        export { useVoiceStore } from "./src/store/useVoiceStore.ts";
        export { useAppStore } from "./src/store/useAppStore.ts";
      `,
      resolveDir: ROOT,
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    plugins: [
      {
        name: "mock-tauri-core",
        setup(build) {
          build.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({
            path: "mock-tauri-core",
            namespace: "mock-tauri",
          }));
          build.onLoad({ filter: /.*/, namespace: "mock-tauri" }, () => ({
            contents: `
              export const invoke = (...args) => globalThis.__EPILOD_TEST_INVOKE__(...args);
              export const Channel = class {};
            `,
            loader: "js",
          }));
        },
      },
    ],
  });
  const sharedUrl = `data:text/javascript;base64,${Buffer.from(shared.outputFiles[0].text, "utf8").toString("base64")}`;
  const { useVoiceStore: sharedVoiceStore, useAppStore } = await import(sharedUrl);

  const watcherId = "w_0123456789abcdef01234567";
  storage.setItem("ep.voice.masterVolume", "1.25");
  storage.setItem("ep.voice.inputDevice", "mic-joined");
  storage.setItem("ep.voice.noiseMode", "strong");
  storage.setItem(
    "ep.voice.peerVolumes",
    JSON.stringify({ [watcherId]: { volume: 0.6, muted: true } }),
  );

  useAppStore.setState({
    peerWatcherIds: { ActiveUser: watcherId },
  });

  sharedVoiceStore.setState({
    joined: true,
    muted: true,
    deafened: true,
    streamStatus: "connected",
    roster: [{ peerId: "peer-a", displayName: "ActiveUser", muted: false, deafened: false, speaking: false }],
  });

  sharedVoiceStore.getState().hydrateFromStorage();
  const state = sharedVoiceStore.getState();

  // Transient session fields remain untouched
  assert.equal(state.joined, true);
  assert.equal(state.muted, true);
  assert.equal(state.deafened, true);
  assert.equal(state.streamStatus, "connected");
  assert.equal(state.roster.length, 1);
  assert.equal(state.roster[0].displayName, "ActiveUser");

  // Exact backend peer volume payload with watcherId -> active username resolution
  const peerVolCall = recordedInvokes.find((entry) => entry.cmd === "voice_set_peer_volume");
  assert.ok(peerVolCall, "expected voice_set_peer_volume invoke");
  assert.deepEqual(peerVolCall.args, {
    username: "ActiveUser",
    volume: 0.6,
    muted: true,
  });

  // Exact backend voice_set_config payload reflects newly hydrated values
  const configCall = recordedInvokes.find((entry) => entry.cmd === "voice_set_config");
  assert.ok(configCall, "expected voice_set_config invoke");
  assert.equal(configCall.args.config.masterVolume, 1.25);
  assert.equal(configCall.args.config.inputDevice, "mic-joined");
  assert.equal(configCall.args.config.noiseMode, "strong");
});

// --- Runtime tests: useNotificationPrefsStore.hydrateFromStorage() ---

test("runtime: useNotificationPrefsStore.hydrateFromStorage handles current, legacy, malformed, and default prefs without remote calls", async () => {
  const storage = createMemoryStorage();
  globalThis.localStorage = storage;
  recordedInvokes.length = 0;

  const {
    useNotificationPrefsStore,
    NOTIFICATION_PREFS_STORAGE_KEY,
  } = await loadStoreModule("src/store/useNotificationPrefsStore.ts");

  // 1. Current format
  storage.setItem(
    NOTIFICATION_PREFS_STORAGE_KEY,
    JSON.stringify({
      partyInvitations: false,
      directMessages: true,
      notificationSounds: false,
    }),
  );
  useNotificationPrefsStore.getState().hydrateFromStorage();
  assert.equal(useNotificationPrefsStore.getState().prefs.partyInvitations, false);
  assert.equal(useNotificationPrefsStore.getState().prefs.directMessages, true);
  assert.equal(useNotificationPrefsStore.getState().prefs.notificationSounds, false);

  // 2. Legacy fallback keys
  storage.clear();
  storage.setItem("ep.mutePartyInvites", "true");
  storage.setItem("ep.dmMuted", "1");
  useNotificationPrefsStore.getState().hydrateFromStorage();
  assert.equal(useNotificationPrefsStore.getState().prefs.partyInvitations, false);
  assert.equal(useNotificationPrefsStore.getState().prefs.directMessages, false);

  // 3. Malformed JSON -> defaults
  storage.clear();
  storage.setItem(NOTIFICATION_PREFS_STORAGE_KEY, "{not-valid-json");
  useNotificationPrefsStore.getState().hydrateFromStorage();
  assert.equal(useNotificationPrefsStore.getState().prefs.partyInvitations, true);
  assert.equal(useNotificationPrefsStore.getState().prefs.directMessages, true);

  // 4. No remote presenceSetNotificationPrefs call
  assert.equal(
    recordedInvokes.some((entry) => entry.cmd === "presence_set_notification_prefs"),
    false,
    "hydrateFromStorage must not invoke presence_set_notification_prefs",
  );
});
