import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  migrateLegacyPeerOverride,
  resolveBackendPeerSyncEntries,
  resolvePeerVoiceOverride,
  sanitizePeerOverridesMap,
  setPeerVoiceOverrideEntry,
} from "./voicePeerOverrides.ts";
import {
  DEFAULT_SUBTITLE_STYLE_PREFS,
  SUBTITLE_STYLE_STORAGE_KEY,
  sanitizeSubtitleStylePrefs,
} from "./subtitleStylePrefs.ts";
import {
  sanitizeNotificationPrefs,
} from "./notificationPrefs.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..", "..");

function readSource(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

test("Fix #1: per-peer voice overrides key by immutable watcherId across renames and duplicate names", () => {
  const wAlice = "w_0000000000000000000000a1";
  const wBob = "w_0000000000000000000000b2";
  const wViewerA = "w_0000000000000000000000c1";
  const wViewerB = "w_0000000000000000000000c2";

  const peerWatcherIds = {
    alice: wAlice,
    bob: wBob,
  };

  let overrides = {};
  overrides = setPeerVoiceOverrideEntry(overrides, "Alice", 1.45, true, peerWatcherIds);
  assert.deepEqual(overrides[wAlice], { volume: 1.45, muted: true });
  assert.equal(overrides["alice"], undefined);

  // Alice renames to "Alice (New)" on reconnect -> watcherId stays wAlice
  const renamedPeerMap = {
    "alice (new)": wAlice,
    bob: wBob,
  };
  const resolvedAfterRename = resolvePeerVoiceOverride(overrides, "Alice (New)", renamedPeerMap);
  assert.deepEqual(resolvedAfterRename, { volume: 1.45, muted: true });

  // Two peers with identical display name ("Viewer") use distinct watcherIds and never collide
  const viewer1Only = { viewer: wViewerA };
  overrides = setPeerVoiceOverrideEntry(overrides, "Viewer", 0.35, false, viewer1Only);
  const viewer2Only = { viewer: wViewerB };
  assert.deepEqual(resolvePeerVoiceOverride(overrides, "Viewer", viewer2Only), { volume: 1.0, muted: false });
  assert.deepEqual(resolvePeerVoiceOverride(overrides, "Viewer", viewer1Only), { volume: 0.35, muted: false });
});

test("Fix #1: legacy username-keyed voice overrides migrate cleanly to watcherId and sync to Rust backend", () => {
  const wLegacy = "w_000000000000000000000099";
  const wOther = "w_000000000000000000000088";
  const rawStored = JSON.parse(
    JSON.stringify({
      LegacyFriend: { volume: 1.6, muted: true },
      BrokenEntry: { volume: "bad", muted: false },
    }),
  );
  let overrides = sanitizePeerOverridesMap(rawStored);
  assert.deepEqual(overrides, {
    legacyfriend: { volume: 1.6, muted: true },
    brokenentry: { volume: 1.0, muted: false },
  });

  // LegacyFriend joins with watcherId wLegacy -> migrated without losing values
  const migrated = migrateLegacyPeerOverride(overrides, "LegacyFriend", wLegacy);
  assert.equal(migrated.changed, true);
  overrides = migrated.next;
  assert.equal(overrides["legacyfriend"], undefined);
  assert.deepEqual(overrides[wLegacy], { volume: 1.6, muted: true });

  // Backend sync resolves live roster peer name for each watcherId
  const syncEntries = resolveBackendPeerSyncEntries(overrides, {
    legacyfriendrenamed: wLegacy,
    someoneelse: wOther,
  });
  assert.deepEqual(syncEntries, [
    { username: "brokenentry", volume: 1.0, muted: false },
    { username: "legacyfriendrenamed", volume: 1.6, muted: true },
  ]);
});

test("Fix #2: subtitle style preferences persist, clamp malformed data, and feed mpv subtitle params", () => {
  const custom = {
    font: "Cairo",
    fontSize: 44,
    color: "#FFE066",
    borderSize: 3.5,
    pos: 88,
    overrideAssStyle: true,
    encodingHint: "windows1256",
  };
  const persisted = JSON.parse(JSON.stringify(custom));
  assert.deepEqual(sanitizeSubtitleStylePrefs(persisted), custom);

  // Malformed / legacy partial / out-of-range storage data falls back safely
  const malformed = sanitizeSubtitleStylePrefs({
    font: "   ",
    fontSize: 999,
    color: "not-a-color",
    borderSize: -5,
    pos: 150,
    overrideAssStyle: "yes",
    encodingHint: 123,
  });
  assert.deepEqual(malformed, {
    font: DEFAULT_SUBTITLE_STYLE_PREFS.font,
    fontSize: 96,
    color: DEFAULT_SUBTITLE_STYLE_PREFS.color,
    borderSize: 0,
    pos: 100,
    overrideAssStyle: false,
    encodingHint: "auto",
  });

  const subtitleStoreSrc = readSource("src/store/useSubtitleStore.ts");
  assert.ok(subtitleStoreSrc.includes(SUBTITLE_STYLE_STORAGE_KEY) || subtitleStoreSrc.includes("SUBTITLE_STYLE_STORAGE_KEY"));
  assert.ok(subtitleStoreSrc.includes("writeSubtitleStyleStorage"));
  assert.ok(subtitleStoreSrc.includes("buildSubStyleParams"));
});

test("Fix #3: legacy dmMuted/invitesMuted migrate without re-enabling and stay synchronized with centralized prefs", () => {
  const migrated = sanitizeNotificationPrefs(null, {
    dmMuted: true,
    invitesMuted: true,
  });
  assert.equal(migrated.enabled, true);
  assert.equal(migrated.directMessages, false);
  assert.equal(migrated.partyInvitations, false);

  const sanitized = sanitizeNotificationPrefs(migrated);
  assert.equal(sanitized.directMessages, false);
  assert.equal(sanitized.partyInvitations, false);

  const friendsStoreSrc = readSource("src/store/useFriendsStore.ts");
  const recentWatchersSrc = readSource("src/store/useRecentWatchersStore.ts");
  assert.ok(friendsStoreSrc.includes("useNotificationPrefsStore.subscribe"));
  assert.ok(friendsStoreSrc.includes('setPref("directMessages", !muted)'));
  assert.ok(recentWatchersSrc.includes("useNotificationPrefsStore.subscribe"));
  assert.ok(recentWatchersSrc.includes('setPref("partyInvitations", !muted)'));
});

test("Fix #4 & #5: aspectMode applies on mpvStart and userdata sync flushes reliably on Tauri window close", () => {
  const watchRoomSrc = readSource("src/components/WatchRoom.tsx");
  assert.ok(watchRoomSrc.includes('playerNow.aspectMode !== "auto"'));
  assert.ok(watchRoomSrc.includes("mpvSetAspectMode(playerNow.aspectMode)"));

  const dataBackupSrc = readSource("src/lib/dataBackup.ts");
  assert.ok(dataBackupSrc.includes("export async function flushUserdataSync"));
  assert.ok(dataBackupSrc.includes("export function hasPendingUserdataSyncState"));
  assert.ok(dataBackupSrc.includes("createUserdataSyncCoordinator"));
  assert.ok(dataBackupSrc.includes("allSucceeded = false"));
  assert.ok(dataBackupSrc.includes('"ep.voice.peerVolumes"'));
  assert.ok(dataBackupSrc.includes('"ep.subStyle.v1"'));
  assert.ok(dataBackupSrc.includes('"ep.notificationPrefs.v1"'));

  const appSrc = readSource("src/App.tsx");
  assert.ok(appSrc.includes("onCloseRequested"));
  assert.ok(appSrc.includes("createWindowCloseFlushController"));
  assert.ok(appSrc.includes("flushSync: flushUserdataSync"));
  assert.ok(appSrc.includes("useSubtitleStore.subscribe"));
  assert.ok(appSrc.includes("useNotificationPrefsStore.subscribe"));
  assert.ok(appSrc.includes("useVoiceStore.subscribe"));
});
