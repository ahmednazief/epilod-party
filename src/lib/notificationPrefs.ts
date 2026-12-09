export interface NotificationPreferences {
  /** Global master switch for all non-essential notifications across all channels. */
  enabled: boolean;
  friendRequests: boolean;
  friendUpdates: boolean;
  directMessages: boolean;
  partyInvitations: boolean;
  roomEvents: boolean;
  playbackEvents: boolean;
  windowsDesktop: boolean;
  notificationSounds: boolean;
  hideMessagePreview: boolean;
}

export type NotificationCategory =
  | "friendRequests"
  | "friendUpdates"
  | "directMessages"
  | "partyInvitations"
  | "roomEvents"
  | "playbackEvents";

export const DEFAULT_NOTIFICATION_PREFS: NotificationPreferences = {
  enabled: true,
  friendRequests: true,
  friendUpdates: true,
  directMessages: true,
  partyInvitations: true,
  roomEvents: true,
  playbackEvents: true,
  windowsDesktop: true,
  notificationSounds: true,
  hideMessagePreview: false,
};

export interface LegacyMuteFlags {
  invitesMuted?: boolean;
  dmMuted?: boolean;
}

/**
 * Parses legacy mute flags that may have been serialized as either `"true"`/`"false"`
 * or `"1"`/`"0"`.
 */
export function parseLegacyMuteFlag(raw: string | null | undefined): boolean {
  return raw === "true" || raw === "1";
}

/**
 * Safely normalizes persisted notification preferences from JSON/storage,
 * preserving defaults for missing or malformed fields and migrating legacy mute flags.
 */
export function sanitizeNotificationPrefs(
  raw: unknown,
  legacy?: LegacyMuteFlags,
): NotificationPreferences {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  const pickBool = (key: keyof NotificationPreferences, fallback: boolean): boolean => {
    const val = obj?.[key];
    return typeof val === "boolean" ? val : fallback;
  };

  if (!obj) {
    return {
      ...DEFAULT_NOTIFICATION_PREFS,
      partyInvitations: legacy?.invitesMuted ? false : true,
      directMessages: legacy?.dmMuted ? false : true,
    };
  }

  return {
    enabled: pickBool("enabled", DEFAULT_NOTIFICATION_PREFS.enabled),
    friendRequests: pickBool("friendRequests", DEFAULT_NOTIFICATION_PREFS.friendRequests),
    friendUpdates: pickBool("friendUpdates", DEFAULT_NOTIFICATION_PREFS.friendUpdates),
    directMessages: pickBool("directMessages", DEFAULT_NOTIFICATION_PREFS.directMessages),
    partyInvitations: pickBool("partyInvitations", DEFAULT_NOTIFICATION_PREFS.partyInvitations),
    roomEvents: pickBool("roomEvents", DEFAULT_NOTIFICATION_PREFS.roomEvents),
    playbackEvents: pickBool("playbackEvents", DEFAULT_NOTIFICATION_PREFS.playbackEvents),
    windowsDesktop: pickBool("windowsDesktop", DEFAULT_NOTIFICATION_PREFS.windowsDesktop),
    notificationSounds: pickBool(
      "notificationSounds",
      DEFAULT_NOTIFICATION_PREFS.notificationSounds,
    ),
    hideMessagePreview: pickBool(
      "hideMessagePreview",
      DEFAULT_NOTIFICATION_PREFS.hideMessagePreview,
    ),
  };
}

export function isCategoryEnabled(
  prefs: NotificationPreferences,
  category: NotificationCategory,
): boolean {
  return prefs.enabled && prefs[category];
}

export function shouldShowDmPeek(
  prefs: NotificationPreferences,
  kind: "dm" | "partyInvite" | "knock" | "friendRequest",
): boolean {
  if (!prefs.enabled) return false;
  if (kind === "partyInvite") return prefs.partyInvitations;
  return kind === "friendRequest" ? prefs.friendRequests : prefs.directMessages;
}

export function shouldShowInviteNotification(prefs: NotificationPreferences): boolean {
  return prefs.enabled && prefs.partyInvitations;
}

export function shouldShowRoomNotification(prefs: NotificationPreferences): boolean {
  return prefs.enabled && prefs.roomEvents;
}

export function shouldShowPlaybackNotification(prefs: NotificationPreferences): boolean {
  return prefs.enabled && prefs.playbackEvents;
}

export function shouldSendWindowsDesktopNotification(
  prefs: NotificationPreferences,
  category: NotificationCategory,
): boolean {
  return prefs.enabled && prefs.windowsDesktop && prefs[category];
}

/**
 * Determines whether an in-app NotificationStrip banner should be displayed.
 * Operational errors and warnings explaining why a user-initiated action failed
 * are NEVER suppressed.
 */
export function shouldShowInAppBanner(
  prefs: NotificationPreferences,
  kind: "info" | "success" | "warn" | "error",
  tag?: string,
): boolean {
  if (kind === "error" || kind === "warn") return true;
  if (!prefs.enabled) return false;
  if (tag === "episode-switch" || tag === "auto-subtitle") {
    return prefs.playbackEvents;
  }
  return true;
}

const NOTIFICATION_CUE_CATEGORY: Record<string, NotificationCategory | undefined> = {
  dmReceived: "directMessages",
  dmInThreadSoftPop: "directMessages",
  knockReceived: "directMessages",
  friendRequest: "friendRequests",
  friendAccepted: "friendUpdates",
  friendOnlineChime: "friendUpdates",
  inviteReceived: "partyInvitations",
  inviteAccepted: "partyInvitations",
  roomConnected: "roomEvents",
  peerJoined: "roomEvents",
  peerLeft: "roomEvents",
  peerReady: "roomEvents",
  allReady: "roomEvents",
  peerVoiceJoined: "roomEvents",
  peerVoiceLeft: "roomEvents",
  chatMessage: "roomEvents",
  episodeChanged: "playbackEvents",
};

export function isNotificationSoundCue(cue: string): boolean {
  return NOTIFICATION_CUE_CATEGORY[cue] !== undefined;
}

/**
 * Notification sounds are configurable independently from general application SFX
 * (`soundEffectsEnabled`). General UI/action SFX (mute, join/leave voice, reactions, errors)
 * are unaffected when notification sounds are disabled.
 */
export function shouldPlaySoundCueWithPrefs(
  cue: string,
  prefs: NotificationPreferences,
  generalSfxEnabled: boolean,
  forcePreview = false,
): boolean {
  if (forcePreview) return true;
  const category = NOTIFICATION_CUE_CATEGORY[cue];
  if (category !== undefined) {
    return prefs.enabled && prefs.notificationSounds && prefs[category];
  }
  return generalSfxEnabled;
}
