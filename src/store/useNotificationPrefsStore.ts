import { create } from "zustand";
import {
  DEFAULT_NOTIFICATION_PREFS,
  parseLegacyMuteFlag,
  sanitizeNotificationPrefs,
  type NotificationPreferences,
} from "../lib/notificationPrefs";
import { presenceSetNotificationPrefs } from "../lib/presence";

export const NOTIFICATION_PREFS_STORAGE_KEY = "ep.notificationPrefs.v1";

function readInitialNotificationPrefs(): NotificationPreferences {
  if (typeof localStorage === "undefined") {
    return { ...DEFAULT_NOTIFICATION_PREFS };
  }
  try {
    const raw = localStorage.getItem(NOTIFICATION_PREFS_STORAGE_KEY);
    if (raw) {
      return sanitizeNotificationPrefs(JSON.parse(raw));
    }
    const legacyInvitesMuted = parseLegacyMuteFlag(localStorage.getItem("ep.mutePartyInvites"));
    const legacyDmMuted = parseLegacyMuteFlag(localStorage.getItem("ep.dmMuted"));
    return sanitizeNotificationPrefs(null, {
      invitesMuted: legacyInvitesMuted,
      dmMuted: legacyDmMuted,
    });
  } catch {
    return { ...DEFAULT_NOTIFICATION_PREFS };
  }
}

function writeNotificationPrefsToStorage(prefs: NotificationPreferences): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(NOTIFICATION_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

interface NotificationPrefsState {
  prefs: NotificationPreferences;
  setPref: <K extends keyof NotificationPreferences>(
    key: K,
    value: NotificationPreferences[K],
  ) => void;
  setAllPrefs: (next: Partial<NotificationPreferences>) => void;
  resetDefaults: () => void;
  hydrateFromStorage: () => void;
}

export const useNotificationPrefsStore = create<NotificationPrefsState>((set, get) => ({
  prefs: readInitialNotificationPrefs(),

  setPref: (key, value) => {
    const next: NotificationPreferences = { ...get().prefs, [key]: value };
    writeNotificationPrefsToStorage(next);
    set({ prefs: next });
    void presenceSetNotificationPrefs(next).catch(() => undefined);
  },

  setAllPrefs: (partial) => {
    const next = sanitizeNotificationPrefs({ ...get().prefs, ...partial });
    writeNotificationPrefsToStorage(next);
    set({ prefs: next });
    void presenceSetNotificationPrefs(next).catch(() => undefined);
  },

  resetDefaults: () => {
    const next = { ...DEFAULT_NOTIFICATION_PREFS };
    writeNotificationPrefsToStorage(next);
    set({ prefs: next });
    void presenceSetNotificationPrefs(next).catch(() => undefined);
  },

  hydrateFromStorage: () => {
    set({ prefs: readInitialNotificationPrefs() });
  },
}));
