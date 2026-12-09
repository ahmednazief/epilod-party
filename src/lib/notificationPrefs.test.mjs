import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_NOTIFICATION_PREFS,
  isCategoryEnabled,
  isNotificationSoundCue,
  parseLegacyMuteFlag,
  sanitizeNotificationPrefs,
  shouldPlaySoundCueWithPrefs,
  shouldSendWindowsDesktopNotification,
  shouldShowDmPeek,
  shouldShowInAppBanner,
  shouldShowInviteNotification,
  shouldShowPlaybackNotification,
  shouldShowRoomNotification,
} from "./notificationPrefs.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..", "..");

function readSource(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

test("Master toggle disables every non-essential notification channel while preserving error/warn feedback", () => {
  const disabled = { ...DEFAULT_NOTIFICATION_PREFS, enabled: false };

  assert.equal(shouldShowDmPeek(disabled, "dm"), false);
  assert.equal(shouldShowDmPeek(disabled, "knock"), false);
  assert.equal(shouldShowDmPeek(disabled, "friendRequest"), false);
  assert.equal(shouldShowInviteNotification(disabled), false);
  assert.equal(shouldShowRoomNotification(disabled), false);
  assert.equal(shouldShowPlaybackNotification(disabled), false);
  assert.equal(isCategoryEnabled(disabled, "friendUpdates"), false);
  assert.equal(shouldSendWindowsDesktopNotification(disabled, "directMessages"), false);
  assert.equal(shouldSendWindowsDesktopNotification(disabled, "friendRequests"), false);
  assert.equal(shouldSendWindowsDesktopNotification(disabled, "partyInvitations"), false);

  // Notification sounds muted when master is off
  assert.equal(shouldPlaySoundCueWithPrefs("dmReceived", disabled, true), false);
  assert.equal(shouldPlaySoundCueWithPrefs("inviteReceived", disabled, true), false);
  assert.equal(shouldPlaySoundCueWithPrefs("friendRequest", disabled, true), false);
  assert.equal(shouldPlaySoundCueWithPrefs("peerJoined", disabled, true), false);
  assert.equal(shouldPlaySoundCueWithPrefs("episodeChanged", disabled, true), false);

  // Unsolicited info/success banners suppressed, operational error/warn banners preserved
  assert.equal(shouldShowInAppBanner(disabled, "info", "episode-switch"), false);
  assert.equal(shouldShowInAppBanner(disabled, "success"), false);
  assert.equal(shouldShowInAppBanner(disabled, "error"), true);
  assert.equal(shouldShowInAppBanner(disabled, "warn", "sync-error"), true);

  // Re-enabling restores individually enabled categories
  const restored = { ...disabled, enabled: true };
  assert.equal(shouldShowDmPeek(restored, "dm"), true);
  assert.equal(shouldShowInviteNotification(restored), true);
  assert.equal(shouldPlaySoundCueWithPrefs("dmReceived", restored, true), true);
});

test("Individual category toggles suppress only their target notifications", () => {
  const noDm = { ...DEFAULT_NOTIFICATION_PREFS, directMessages: false };
  assert.equal(shouldShowDmPeek(noDm, "dm"), false);
  assert.equal(shouldShowDmPeek(noDm, "knock"), false);
  assert.equal(shouldShowDmPeek(noDm, "friendRequest"), true);
  assert.equal(shouldShowInviteNotification(noDm), true);
  assert.equal(shouldSendWindowsDesktopNotification(noDm, "directMessages"), false);
  assert.equal(shouldSendWindowsDesktopNotification(noDm, "friendRequests"), true);

  const noInvites = { ...DEFAULT_NOTIFICATION_PREFS, partyInvitations: false };
  assert.equal(shouldShowInviteNotification(noInvites), false);
  assert.equal(shouldPlaySoundCueWithPrefs("inviteReceived", noInvites, true), false);
  assert.equal(shouldSendWindowsDesktopNotification(noInvites, "partyInvitations"), false);
  assert.equal(shouldShowDmPeek(noInvites, "dm"), true);

  const noWin = { ...DEFAULT_NOTIFICATION_PREFS, windowsDesktop: false };
  assert.equal(shouldSendWindowsDesktopNotification(noWin, "directMessages"), false);
  assert.equal(shouldSendWindowsDesktopNotification(noWin, "friendRequests"), false);
  assert.equal(shouldSendWindowsDesktopNotification(noWin, "partyInvitations"), false);
  assert.equal(shouldShowDmPeek(noWin, "dm"), true);
  assert.equal(shouldShowInviteNotification(noWin), true);

  const noPlayback = { ...DEFAULT_NOTIFICATION_PREFS, playbackEvents: false };
  assert.equal(shouldShowInAppBanner(noPlayback, "info", "episode-switch"), false);
  assert.equal(shouldShowInAppBanner(noPlayback, "info", "auto-subtitle"), false);
  assert.equal(shouldShowInAppBanner(noPlayback, "error", "sync-error"), true);
});

test("Notification sounds are independent from general application SFX", () => {
  const noNotifSounds = { ...DEFAULT_NOTIFICATION_PREFS, notificationSounds: false };
  assert.equal(isNotificationSoundCue("dmReceived"), true);
  assert.equal(isNotificationSoundCue("voiceJoined"), false);

  // Notification cues blocked even when general SFX is enabled
  assert.equal(shouldPlaySoundCueWithPrefs("dmReceived", noNotifSounds, true), false);
  assert.equal(shouldPlaySoundCueWithPrefs("inviteReceived", noNotifSounds, true), false);
  assert.equal(shouldPlaySoundCueWithPrefs("peerJoined", noNotifSounds, true), false);

  // General UI / voice / error SFX remain functional when notification sounds are off
  assert.equal(shouldPlaySoundCueWithPrefs("voiceJoined", noNotifSounds, true), true);
  assert.equal(shouldPlaySoundCueWithPrefs("micMuted", noNotifSounds, true), true);
  assert.equal(shouldPlaySoundCueWithPrefs("codeCopied", noNotifSounds, true), true);
  assert.equal(shouldPlaySoundCueWithPrefs("errorTone", noNotifSounds, true), true);

  // Notification sounds still play if notificationSounds is on even when general SFX is off
  assert.equal(shouldPlaySoundCueWithPrefs("dmReceived", DEFAULT_NOTIFICATION_PREFS, false), true);
  assert.equal(shouldPlaySoundCueWithPrefs("voiceJoined", DEFAULT_NOTIFICATION_PREFS, false), false);
});

test("Preferences safely handle missing, malformed, partial JSON, and legacy mute flags", () => {
  assert.deepEqual(sanitizeNotificationPrefs(null), DEFAULT_NOTIFICATION_PREFS);
  assert.deepEqual(
    sanitizeNotificationPrefs(null, { invitesMuted: true, dmMuted: false }),
    { ...DEFAULT_NOTIFICATION_PREFS, partyInvitations: false },
  );
  assert.deepEqual(
    sanitizeNotificationPrefs({ enabled: false, directMessages: "bad-value", windowsDesktop: false }),
    { ...DEFAULT_NOTIFICATION_PREFS, enabled: false, directMessages: true, windowsDesktop: false },
  );
});

test("Fix #1: legacy mute flag parsing, consistent serialization, and restart hydration", () => {
  assert.equal(parseLegacyMuteFlag("true"), true);
  assert.equal(parseLegacyMuteFlag("1"), true);
  assert.equal(parseLegacyMuteFlag("false"), false);
  assert.equal(parseLegacyMuteFlag("0"), false);
  assert.equal(parseLegacyMuteFlag(null), false);
  assert.equal(parseLegacyMuteFlag(undefined), false);

  const migratedFromOne = sanitizeNotificationPrefs(null, {
    dmMuted: parseLegacyMuteFlag("1"),
    invitesMuted: parseLegacyMuteFlag("1"),
  });
  assert.equal(migratedFromOne.directMessages, false);
  assert.equal(migratedFromOne.partyInvitations, false);

  const prefsStoreSrc = readSource("src/store/useNotificationPrefsStore.ts");
  const friendsStoreSrc = readSource("src/store/useFriendsStore.ts");
  const recentWatchersSrc = readSource("src/store/useRecentWatchersStore.ts");

  assert.ok(prefsStoreSrc.includes("parseLegacyMuteFlag"));
  assert.ok(!friendsStoreSrc.includes('nextMuted ? "1" : "0"'));
  assert.ok(!recentWatchersSrc.includes('nextMuted ? "1" : "0"'));
  assert.ok(friendsStoreSrc.includes("writeDmMutedToStorage(nextMuted)"));
  assert.ok(recentWatchersSrc.includes("writeMuteInvitesToStorage(nextMuted)"));
});

test("Fix #2: independent friend request, friend update, and DM notification matrix", () => {
  // 1. DMs OFF, Friend Requests ON, Friend Updates ON
  const dmsOff = {
    ...DEFAULT_NOTIFICATION_PREFS,
    directMessages: false,
    friendRequests: true,
    friendUpdates: true,
  };
  assert.equal(shouldShowDmPeek(dmsOff, "dm"), false);
  assert.equal(shouldShowDmPeek(dmsOff, "knock"), false);
  assert.equal(shouldShowDmPeek(dmsOff, "friendRequest"), true);
  assert.equal(shouldPlaySoundCueWithPrefs("dmReceived", dmsOff, true), false);
  assert.equal(shouldPlaySoundCueWithPrefs("friendRequest", dmsOff, true), true);
  assert.equal(shouldPlaySoundCueWithPrefs("friendAccepted", dmsOff, true), true);
  assert.equal(shouldSendWindowsDesktopNotification(dmsOff, "directMessages"), false);
  assert.equal(shouldSendWindowsDesktopNotification(dmsOff, "friendRequests"), true);

  // 2. DMs ON, Friend Requests OFF, Friend Updates ON
  const freqOff = {
    ...DEFAULT_NOTIFICATION_PREFS,
    directMessages: true,
    friendRequests: false,
    friendUpdates: true,
  };
  assert.equal(shouldShowDmPeek(freqOff, "dm"), true);
  assert.equal(shouldShowDmPeek(freqOff, "friendRequest"), false);
  assert.equal(shouldPlaySoundCueWithPrefs("dmReceived", freqOff, true), true);
  assert.equal(shouldPlaySoundCueWithPrefs("friendRequest", freqOff, true), false);
  assert.equal(shouldPlaySoundCueWithPrefs("friendAccepted", freqOff, true), true);
  assert.equal(shouldSendWindowsDesktopNotification(freqOff, "directMessages"), true);
  assert.equal(shouldSendWindowsDesktopNotification(freqOff, "friendRequests"), false);

  // 3. DMs ON, Friend Requests ON, Friend Updates OFF
  const updatesOff = {
    ...DEFAULT_NOTIFICATION_PREFS,
    directMessages: true,
    friendRequests: true,
    friendUpdates: false,
  };
  assert.equal(shouldShowDmPeek(updatesOff, "dm"), true);
  assert.equal(shouldShowDmPeek(updatesOff, "friendRequest"), true);
  assert.equal(shouldPlaySoundCueWithPrefs("friendRequest", updatesOff, true), true);
  assert.equal(shouldPlaySoundCueWithPrefs("friendAccepted", updatesOff, true), false);

  // 4. Master notifications OFF
  const masterOff = { ...DEFAULT_NOTIFICATION_PREFS, enabled: false };
  assert.equal(shouldShowDmPeek(masterOff, "dm"), false);
  assert.equal(shouldShowDmPeek(masterOff, "friendRequest"), false);
  assert.equal(shouldPlaySoundCueWithPrefs("friendRequest", masterOff, true), false);
  assert.equal(shouldPlaySoundCueWithPrefs("friendAccepted", masterOff, true), false);
  assert.equal(shouldSendWindowsDesktopNotification(masterOff, "friendRequests"), false);

  // Ensure useFriendsStore does not gate friendRequest or friendAccepted on dmMuted
  const friendsStoreSrc = readSource("src/store/useFriendsStore.ts");
  assert.ok(!friendsStoreSrc.includes('!state.dmMuted &&\n        shouldShowDmPeek(useNotificationPrefsStore.getState().prefs, "friendRequest")'));
  assert.ok(!friendsStoreSrc.includes('!state.dmMuted) playSoundCue("friendAccepted"'));
});

test("Fix #3: startup waits for presenceSetNotificationPrefs before presenceConfigure", () => {
  const appSrc = readSource("src/App.tsx");
  const idxAwait = appSrc.indexOf("await presenceSetNotificationPrefs(");
  const idxConfigure = appSrc.indexOf("return presenceConfigure(");
  assert.ok(idxAwait !== -1, "App.tsx should await presenceSetNotificationPrefs");
  assert.ok(idxConfigure !== -1, "App.tsx should call presenceConfigure");
  assert.ok(idxAwait < idxConfigure, "presenceSetNotificationPrefs must be awaited before presenceConfigure");
});
