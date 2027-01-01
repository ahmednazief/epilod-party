import { create } from "zustand";
import { isDesktop } from "../lib/bridge";
import { dpapiProtectSecret, dpapiUnprotectSecret } from "../lib/localLibrary";
import {
  DEFAULT_AVATAR_ID,
  isValidAvatarId,
  resolveValidAvatarId,
  type AvatarId,
} from "../components/ui/ProfileAvatar";
import {
  DEFAULT_REACTION_EMOJIS,
  isValidReactionEmoji,
  reorderReactionPresets as moveReactionPreset,
  replaceReactionPresetAt,
  sanitizeReactionPresets,
} from "../lib/reactionPresets";
import {
  LOCAL_DISCONNECT_TAG,
  NOT_READY_TAG_PREFIX,
  PEER_LEFT_TAG_PREFIX,
} from "../lib/syncReady";
import { DEFAULT_ENDPOINT } from "../lib/syncStatusDisplay";
import { clampPartySidebarWidth, DEFAULT_PARTY_SIDEBAR_WIDTH } from "../lib/partyLayout";
import { useChatStore } from "./useChatStore";
import { usePollStore } from "./usePollStore";
import { useRatingStore } from "./useRatingStore";
import { useStreamStore } from "./useStreamStore";
import {
  sanitizeRoomCodeInput,
  sanitizeUsername,
  sanitizeUsernameDraft,
} from "../lib/webviewHardening";
import { useNotificationStore } from "./useNotificationStore";
import { useIntroStore } from "./useIntroStore";
import { usePlayerStore } from "./usePlayerStore";
import { usePlaylistStore } from "./usePlaylistStore";
import {
  clearAllChatDeliveryTimers,
  resetSeenThrottle,
  resetTypingThrottle,
} from "../lib/chat";
import { clearReactions } from "./useReactionStore";
import { clearPartyChat } from "./useChatStore";
import { useSubtitleStore } from "./useSubtitleStore";
import {
  VOICE_HEALTH_NOTE_TAG,
  VOICE_PEER_BLOCKED_NOTE_TAG,
  voiceLeave,
} from "../lib/voice";
import { useSyncStore } from "./useSyncStore";
import { useVoiceStore } from "./useVoiceStore";

function readStorage(key: string, fallback: string): string {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem(key) ?? fallback;
    }
  } catch {
    // Ignore storage read restrictions
  }
  return fallback;
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage write restrictions
  }
}

function applyReducedMotionAttribute(enabled: boolean): void {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.reducedMotion = enabled ? "true" : "false";
  }
}

function applyLowPowerModeAttribute(enabled: boolean): void {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.lowPower = enabled ? "true" : "false";
  }
}

export const DEFAULT_PLAY_BAR_OPACITY = 95;
const PLAY_BAR_MID_PIVOT = 60;

export function clampPlayBarOpacity(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_PLAY_BAR_OPACITY;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function interpolatePlayBarAlpha(opacity: number, atZero: number, atDefault: number, atSolid: number): string {
  const clamped = clampPlayBarOpacity(opacity);
  const val =
    clamped <= PLAY_BAR_MID_PIVOT
      ? atZero + (atDefault - atZero) * (clamped / PLAY_BAR_MID_PIVOT)
      : atDefault + (atSolid - atDefault) * ((clamped - PLAY_BAR_MID_PIVOT) / (100 - PLAY_BAR_MID_PIVOT));
  return val.toFixed(3);
}

export function computePlayBarCssVars(opacity: number): Record<string, string> {
  return {
    "--ep-playbar-capsule-bg": interpolatePlayBarAlpha(opacity, 0.04, 0.58, 0.98),
    "--ep-playbar-capsule-top": interpolatePlayBarAlpha(opacity, 0.03, 0.16, 0.24),
    "--ep-playbar-capsule-mid": interpolatePlayBarAlpha(opacity, 0.04, 0.24, 0.36),
    "--ep-playbar-capsule-bot": interpolatePlayBarAlpha(opacity, 0.06, 0.34, 0.52),
    "--ep-playbar-bar-bg": interpolatePlayBarAlpha(opacity, 0.05, 0.64, 0.98),
    "--ep-playbar-bar-top": interpolatePlayBarAlpha(opacity, 0.03, 0.18, 0.26),
    "--ep-playbar-bar-bot": interpolatePlayBarAlpha(opacity, 0.06, 0.38, 0.54),
  };
}

function applyPlayBarOpacityVariables(opacity: number): void {
  if (typeof document === "undefined") return;
  const rootStyle = document.documentElement.style;
  for (const [key, val] of Object.entries(computePlayBarCssVars(opacity))) {
    rootStyle.setProperty(key, val);
  }
}

export type AppScreen = "home" | "room";
export type SettingsTab =
  | "profile"
  | "appearance"
  | "playback"
  | "party"
  | "notifications"
  | "voice"
  | "storage"
  | "updates"
  | "server"
  | "logs";
export type SkipIntroMode = "off" | "manual" | "auto";
export type OutroNextMode = "off" | "manual" | "auto";
export type AutoFetchSubtitleMode = "missing" | "language" | "off";
export type ChatTriggerPlacement = "playbar" | "edge";
export type ChatEdgeTabMode = "hover" | "pinned" | "off";
export type ChatEdgeTabShape = "pill" | "circle";
export type PartyDisplayMode = "popover" | "sidebar";
export type ChatImageMode = "auto" | "tap" | "off";
export type ChatImageRetention = "30m" | "session";
export type PartyAutoOpenMode = "auto" | "ask";

interface AppState {
  screen: AppScreen;
  username: string;
  avatarId: AvatarId;
  peerAvatars: Record<string, AvatarId>;
  peerWatcherIds: Record<string, string>;
  roomCode: string;
  literalRoom: boolean;
  hostOnlyRoom: boolean;
  creatingRoom: boolean;
  serverEndpoint: string;
  // Fix 05: kept strictly in RAM for the current session (never persisted to localStorage)
  serverPassword: string;
  allowNetworkShares: boolean;
  customLibraryFolders: string[];
  hideParticipants: boolean;
  hashFilenames: boolean;
  partyAutoOpenMedia: PartyAutoOpenMode;
  autoFixFileMismatch: boolean;
  rememberPlaybackPosition: boolean;
  trackWatchedEpisodes: boolean;
  fixArabicPunctuation: boolean;
  alwaysOnTop: boolean;
  miniMode: boolean;
  autoMiniModeOnBlur: boolean;
  minimizeToTrayOnClose: boolean;
  discordRpcEnabled: boolean;
  discordRpcPrivacy: "full" | "private";
  discordRpcAllowJoin: boolean;
  globalShortcutsEnabled: boolean;
  osdEnabled: boolean;
  startWhenAllReady: boolean;
  pauseOnPeerDisconnect: boolean;
  reducedMotion: boolean;
  lowPowerMode: boolean;
  soundEffectsEnabled: boolean;
  skipIntroMode: SkipIntroMode;
  outroNextMode: OutroNextMode;
  autoFetchSubtitles: AutoFetchSubtitleMode;
  preferredSubtitleLangs: string;
  openSubtitlesApiKey: string;
  reactionsEnabled: boolean;
  chatPeeksEnabled: boolean;
  chatTriggerPlacement: ChatTriggerPlacement;
  chatEdgeTabMode: ChatEdgeTabMode;
  chatEdgeTabShape: ChatEdgeTabShape;
  chatImageMode: ChatImageMode;
  chatImageRetention: ChatImageRetention;
  saveChatHistory: boolean;
  partyDisplayMode: PartyDisplayMode;
  partySidebarOpen: boolean;
  partySidebarWidth: number;
  recentEmojis: string[];
  reactionPresets: string[];
  chatQuickReactions: string[];
  fullWidthPlayBar: boolean;
  playBarOpacity: number;
  autoCheckUpdates: boolean;
  autoDownloadUpdates: boolean;
  seekbarThumbnails: boolean;
  thumbCacheCapMb: number;
  outroRatingEnabled: boolean;
  locale: AppLocale;
  arabicHintSeen: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  shortcutsOpen: boolean;
  myRatingsOpen: boolean;
  overlayModalCount: number;
  selectedFilePath: string | null;
  selectedFileName: string | null;
  roomEntryPrePlayEligible: boolean;
  setRoomEntryPrePlayEligible: (eligible: boolean) => void;
  pendingDeepLinkPasswordRoomId: string | null;
  setPendingDeepLinkPasswordRoomId: (roomId: string | null) => void;
  setUsername: (name: string) => void;
  setUsernameDraft: (name: string) => void;
  commitUsername: () => void;
  setAvatarId: (avatarId: AvatarId) => void;
  setPeerAvatar: (username: string, avatarId: string) => void;
  setPeerWatcherId: (username: string, watcherId: string) => void;
  clearPeerAvatars: () => void;
  setRoomCode: (code: string) => void;
  setLocale: (locale: AppLocale) => void;
  markArabicHintSeen: () => void;
  setHostOnlyRoom: (hostOnly: boolean) => void;
  setCreatingRoom: (creating: boolean) => void;
  applyRerolledRoomCode: (code: string) => void;
  /**
   * Epilod Cloud endpoint is intentionally locked to DEFAULT_ENDPOINT by design (DEF-029).
   */
  setServerEndpoint: (endpoint?: string) => void;
  setServerPassword: (password: string) => void;
  setAllowNetworkShares: (allow: boolean) => void;
  addCustomLibraryFolder: (folderPath: string) => void;
  removeCustomLibraryFolder: (folderPath: string) => void;
  setHideParticipants: (hide: boolean) => void;
  setHashFilenames: (hash: boolean) => void;
  setPartyAutoOpenMedia: (mode: PartyAutoOpenMode) => void;
  setAutoFixFileMismatch: (enabled: boolean) => void;
  setRememberPlaybackPosition: (enabled: boolean) => void;
  setTrackWatchedEpisodes: (enabled: boolean) => void;
  setFixArabicPunctuation: (enabled: boolean) => void;
  setAlwaysOnTop: (enabled: boolean) => void;
  setMiniMode: (enabled: boolean) => void;
  setAutoMiniModeOnBlur: (enabled: boolean) => void;
  setMinimizeToTrayOnClose: (enabled: boolean) => void;
  setDiscordRpcEnabled: (enabled: boolean) => void;
  setDiscordRpcPrivacy: (mode: "full" | "private") => void;
  setDiscordRpcAllowJoin: (enabled: boolean) => void;
  setGlobalShortcutsEnabled: (enabled: boolean) => void;
  setOsdEnabled: (enabled: boolean) => void;
  setStartWhenAllReady: (enabled: boolean) => void;
  setPauseOnPeerDisconnect: (enabled: boolean) => void;
  setReducedMotion: (reduced: boolean) => void;
  setLowPowerMode: (lowPower: boolean) => void;
  setSoundEffectsEnabled: (enabled: boolean) => void;
  setSkipIntroMode: (mode: SkipIntroMode) => void;
  setOutroNextMode: (mode: OutroNextMode) => void;
  setAutoFetchSubtitles: (mode: AutoFetchSubtitleMode) => void;
  setPreferredSubtitleLangs: (langs: string) => void;
  setOpenSubtitlesApiKey: (apiKey: string) => void;
  setReactionsEnabled: (enabled: boolean) => void;
  setChatPeeksEnabled: (enabled: boolean) => void;
  setChatTriggerPlacement: (placement: ChatTriggerPlacement) => void;
  setChatEdgeTabMode: (mode: ChatEdgeTabMode) => void;
  setChatEdgeTabShape: (shape: ChatEdgeTabShape) => void;
  setChatImageMode: (mode: ChatImageMode) => void;
  setChatImageRetention: (retention: ChatImageRetention) => void;
  setSaveChatHistory: (enabled: boolean) => void;
  setPartyDisplayMode: (mode: PartyDisplayMode) => void;
  setPartySidebarOpen: (open: boolean) => void;
  setPartySidebarWidth: (width: number) => void;
  pushRecentEmoji: (emoji: string) => void;
  setReactionPresetAt: (index: number, emoji: string) => void;
  reorderReactionPresets: (fromIndex: number, toIndex: number) => void;
  resetReactionPresets: () => void;
  setChatQuickReactionAt: (index: number, emoji: string) => void;
  resetChatQuickReactions: () => void;
  setFullWidthPlayBar: (fullWidth: boolean) => void;
  setPlayBarOpacity: (opacity: number) => void;
  setAutoCheckUpdates: (autoCheck: boolean) => void;
  setAutoDownloadUpdates: (autoDownload: boolean) => void;
  setSeekbarThumbnails: (enabled: boolean) => void;
  setThumbCacheCapMb: (mb: number) => void;
  setOutroRatingEnabled: (enabled: boolean) => void;
  openSettings: (tab?: SettingsTab | "prefs") => void;
  setSettingsTab: (tab: SettingsTab | "prefs") => void;
  closeSettings: () => void;
  openShortcuts: () => void;
  closeShortcuts: () => void;
  openMyRatings: () => void;
  closeMyRatings: () => void;
  incrementOverlayModal: () => void;
  decrementOverlayModal: () => void;
  enterRoom: (
    code: string,
    literalRoom?: boolean,
    hostOnlyRoom?: boolean,
    creatingRoom?: boolean,
  ) => void;
  leaveParty: () => void;
  leaveRoom: () => void;
  setSelectedFile: (path: string | null, name: string | null) => void;
}

function readInitialUsername(): string {
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem("ep.username");
      if (raw === null) return "Viewer";
      return sanitizeUsername(raw);
    }
  } catch {
    // Ignore storage read restrictions
  }
  return "Viewer";
}

export type AppLocale = "en" | "ar";

function readInitialLocale(): AppLocale {
  try {
    if (typeof localStorage !== "undefined") {
      const saved = localStorage.getItem("ep.locale");
      if (saved === "ar" || saved === "en") return saved;
    }
  } catch {
    // Ignore storage read restrictions
  }
  try {
    if (typeof navigator !== "undefined" && typeof navigator.language === "string") {
      if (navigator.language.toLowerCase().startsWith("ar")) {
        return "ar";
      }
    }
  } catch {
    // Ignore navigator errors
  }
  return "en";
}

function applyLocaleDocumentAttributes(locale: AppLocale): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
    document.documentElement.dataset.locale = locale;
  }
}

const initialUsername = readInitialUsername();
const initialLocale = readInitialLocale();
applyLocaleDocumentAttributes(initialLocale);
const rawAvatarId = readStorage("ep.avatarId", DEFAULT_AVATAR_ID);
const initialAvatarId: AvatarId = isValidAvatarId(rawAvatarId) ? rawAvatarId : DEFAULT_AVATAR_ID;
const initialServer = DEFAULT_ENDPOINT;
const initialHideParticipants = readStorage("ep.hideViewers", "false") === "true";
const initialHashFilenames = readStorage("ep.hashFilenames", "false") === "true";
const initialPartyAutoOpenMedia: PartyAutoOpenMode =
  readStorage("ep.partyAutoOpenMedia", "auto") === "ask" ? "ask" : "auto";
const initialAutoFixFileMismatch = readStorage("ep.autoFixFileMismatch", "true") !== "false";
const initialRememberPlaybackPosition = readStorage("ep.rememberPlaybackPosition", "true") !== "false";
const initialTrackWatchedEpisodes = readStorage("ep.trackWatchedEpisodes", "true") !== "false";
const initialFixArabicPunctuation = readStorage("ep.fixArabicPunctuation", "true") !== "false";
const initialAlwaysOnTop = readStorage("ep.alwaysOnTop", "false") === "true";
const initialAutoMiniModeOnBlur = readStorage("ep.autoMiniModeOnBlur", "false") === "true";
const initialMinimizeToTrayOnClose = readStorage("ep.minimizeToTrayOnClose", "false") === "true";
const initialDiscordRpcEnabled = readStorage("ep.discordRpcEnabled", "true") !== "false";
const initialDiscordRpcPrivacy: "full" | "private" =
  readStorage("ep.discordRpcPrivacy", "full") === "private" ? "private" : "full";
const initialDiscordRpcAllowJoin = readStorage("ep.discordRpcAllowJoin", "true") !== "false";
const initialGlobalShortcutsEnabled = readStorage("ep.globalShortcutsEnabled", "false") === "true";
const initialOsdEnabled = readStorage("ep.osdEnabled", "true") !== "false";
const initialStartWhenAllReady = readStorage("ep.startWhenAllReady", "false") === "true";
const initialPauseOnPeerDisconnect = readStorage("ep.pauseOnPeerDisconnect", "true") !== "false";
const initialReducedMotion = readStorage("ep.reducedMotion", "false") === "true";
const initialLowPowerMode = readStorage("ep.lowPowerMode", "false") === "true";
const initialAllowShares = readStorage("ep.allowNetworkShares", "false") === "true";
const initialCustomLibraryFolders: string[] = (() => {
  try {
    const parsed = JSON.parse(readStorage("ep.customLibraryFolders", "[]"));
    if (Array.isArray(parsed)) {
      return parsed
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .map((x) => x.trim())
        .slice(0, 20);
    }
  } catch {
    // Ignore malformed custom library folders
  }
  return [];
})();
function readInitialSkipIntroMode(): SkipIntroMode {
  const saved = readStorage("ep.skipIntroMode", "");
  if (saved === "off" || saved === "manual" || saved === "auto") {
    return saved;
  }
  if (readStorage("ep.smartIntro", "true") === "false") {
    return "off";
  }
  if (readStorage("ep.autoSkipIntro", "false") === "true") {
    return "auto";
  }
  return "manual";
}

function readInitialOutroNextMode(): OutroNextMode {
  const saved = readStorage("ep.outroNextMode", "");
  if (saved === "off" || saved === "manual" || saved === "auto") {
    return saved;
  }
  return "manual";
}

const initialSoundEffectsEnabled = readStorage("ep.soundEffects", "true") !== "false";
const initialSkipIntroMode = readInitialSkipIntroMode();
const initialOutroNextMode = readInitialOutroNextMode();
const initialAutoFetchSubtitles: AutoFetchSubtitleMode = (() => {
  const saved = readStorage("ep.autoFetchSubs", "missing");
  if (saved === "missing" || saved === "language" || saved === "off") return saved;
  return "missing";
})();
const initialPreferredSubtitleLangs = readStorage("ep.preferredSubLangs", "eng") || "eng";
const initialOpenSubtitlesApiKey = readStorage("ep.osApiKey", "");
const initialReactionsEnabled = readStorage("ep.reactionsEnabled", "true") !== "false";
const initialChatPeeksEnabled = readStorage("ep.chatPeeksEnabled", "true") !== "false";
const initialChatTriggerPlacement: ChatTriggerPlacement =
  readStorage("ep.chatTriggerPlacement", "playbar") === "edge" ? "edge" : "playbar";
const initialChatEdgeTabMode: ChatEdgeTabMode = (() => {
  const saved = readStorage("ep.chatEdgeTabMode", "hover");
  if (saved === "pinned" || saved === "off" || saved === "hover") return saved;
  return "hover";
})();
const initialChatEdgeTabShape: ChatEdgeTabShape =
  readStorage("ep.chatEdgeTabShape", "pill") === "circle" ? "circle" : "pill";
const initialChatImageMode: ChatImageMode = (() => {
  const raw = readStorage("ep.chatImageMode", "auto");
  if (raw === "auto" || raw === "tap" || raw === "off") return raw;
  return "auto";
})();
const initialChatImageRetention: ChatImageRetention =
  readStorage("ep.chatImageRetention", "30m") === "session" ? "session" : "30m";
const initialSaveChatHistory: boolean =
  readStorage("ep.saveChatHistory.v1", "true") !== "false";
const initialPartyDisplayMode: PartyDisplayMode =
  readStorage("ep.partyDisplayMode.v1", "popover") === "sidebar" ? "sidebar" : "popover";
const initialPartySidebarWidth: number = (() => {
  const raw = Number(readStorage("ep.partyWidth.v1", String(DEFAULT_PARTY_SIDEBAR_WIDTH)));
  return Number.isFinite(raw) ? clampPartySidebarWidth(raw) : DEFAULT_PARTY_SIDEBAR_WIDTH;
})();
const initialRecentEmojis: string[] = (() => {
  try {
    const parsed = JSON.parse(readStorage("ep.recentEmojis", "[]"));
    if (Array.isArray(parsed)) {
      return parsed
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0 && x.length <= 24)
        .slice(0, 12);
    }
  } catch {
    // Ignore malformed stored recent emojis
  }
  return [];
})();
const initialReactionPresets: string[] = (() => {
  try {
    const raw = readStorage("ep.reactionPresets", "");
    if (!raw) return [...DEFAULT_REACTION_EMOJIS];
    return sanitizeReactionPresets(JSON.parse(raw));
  } catch {
    return [...DEFAULT_REACTION_EMOJIS];
  }
})();
const DEFAULT_CHAT_QUICK_REACTIONS = ["❤️", "😂", "🔥", "😱"] as const;
const initialChatQuickReactions: string[] = (() => {
  try {
    const raw = readStorage("ep.chatQuickReactions", "");
    if (!raw) return [...DEFAULT_CHAT_QUICK_REACTIONS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_CHAT_QUICK_REACTIONS];
    const clean = parsed
      .map((e) => (typeof e === "string" ? e.trim() : ""))
      .filter((e) => e.length > 0 && !/^[a-zA-Z0-9\s]+$/.test(e))
      .slice(0, 4);
    while (clean.length < 4) {
      clean.push(DEFAULT_CHAT_QUICK_REACTIONS[clean.length]!);
    }
    return clean;
  } catch {
    return [...DEFAULT_CHAT_QUICK_REACTIONS];
  }
})();

const initialFullWidthPlayBar = readStorage("ep.fullWidthPlayBar", "true") !== "false";
const initialPlayBarOpacity = (() => {
  const raw = readStorage("ep.playBarOpacity", String(DEFAULT_PLAY_BAR_OPACITY));
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? clampPlayBarOpacity(parsed) : DEFAULT_PLAY_BAR_OPACITY;
})();
const initialAutoCheckUpdates = readStorage("ep.autoCheckUpdates", "true") !== "false";
const initialAutoDownloadUpdates = readStorage("ep.autoDownloadUpdates", "true") !== "false";
const initialSeekbarThumbnails = readStorage("ep.seekbarThumbnails", "true") !== "false";
const initialThumbCacheCapMb = (() => {
  const n = Number(readStorage("ep.thumbCacheCapMb", "24"));
  if (!Number.isFinite(n)) return 24;
  return Math.max(8, Math.min(250, Math.round(n)));
})();
const initialOutroRatingEnabled = readStorage("ep.outroRatingEnabled", "true") !== "false";

applyReducedMotionAttribute(initialReducedMotion);
applyLowPowerModeAttribute(initialLowPowerMode);
applyPlayBarOpacityVariables(initialPlayBarOpacity);

export const useAppStore = create<AppState>((set) => ({
  screen: "home",
  username: initialUsername,
  avatarId: initialAvatarId,
  peerAvatars: {},
  peerWatcherIds: {},
  roomCode: "",
  literalRoom: false,
  hostOnlyRoom: false,
  creatingRoom: false,
  serverEndpoint: initialServer,
  serverPassword: "",
  allowNetworkShares: initialAllowShares,
  customLibraryFolders: initialCustomLibraryFolders,
  hideParticipants: initialHideParticipants,
  hashFilenames: initialHashFilenames,
  partyAutoOpenMedia: initialPartyAutoOpenMedia,
  autoFixFileMismatch: initialAutoFixFileMismatch,
  rememberPlaybackPosition: initialRememberPlaybackPosition,
  trackWatchedEpisodes: initialTrackWatchedEpisodes,
  fixArabicPunctuation: initialFixArabicPunctuation,
  alwaysOnTop: initialAlwaysOnTop,
  miniMode: false,
  autoMiniModeOnBlur: initialAutoMiniModeOnBlur,
  minimizeToTrayOnClose: initialMinimizeToTrayOnClose,
  discordRpcEnabled: initialDiscordRpcEnabled,
  discordRpcPrivacy: initialDiscordRpcPrivacy,
  discordRpcAllowJoin: initialDiscordRpcAllowJoin,
  globalShortcutsEnabled: initialGlobalShortcutsEnabled,
  osdEnabled: initialOsdEnabled,
  startWhenAllReady: initialStartWhenAllReady,
  pauseOnPeerDisconnect: initialPauseOnPeerDisconnect,
  reducedMotion: initialReducedMotion,
  lowPowerMode: initialLowPowerMode,
  soundEffectsEnabled: initialSoundEffectsEnabled,
  skipIntroMode: initialSkipIntroMode,
  outroNextMode: initialOutroNextMode,
  autoFetchSubtitles: initialAutoFetchSubtitles,
  preferredSubtitleLangs: initialPreferredSubtitleLangs,
  openSubtitlesApiKey: initialOpenSubtitlesApiKey,
  reactionsEnabled: initialReactionsEnabled,
  chatPeeksEnabled: initialChatPeeksEnabled,
  chatTriggerPlacement: initialChatTriggerPlacement,
  chatEdgeTabMode: initialChatEdgeTabMode,
  chatEdgeTabShape: initialChatEdgeTabShape,
  chatImageMode: initialChatImageMode,
  chatImageRetention: initialChatImageRetention,
  saveChatHistory: initialSaveChatHistory,
  partyDisplayMode: initialPartyDisplayMode,
  partySidebarOpen: initialPartyDisplayMode === "sidebar",
  partySidebarWidth: initialPartySidebarWidth,
  recentEmojis: initialRecentEmojis,
  reactionPresets: initialReactionPresets,
  chatQuickReactions: initialChatQuickReactions,
  fullWidthPlayBar: initialFullWidthPlayBar,
  playBarOpacity: initialPlayBarOpacity,
  autoCheckUpdates: initialAutoCheckUpdates,
  autoDownloadUpdates: initialAutoDownloadUpdates,
  seekbarThumbnails: initialSeekbarThumbnails,
  thumbCacheCapMb: initialThumbCacheCapMb,
  outroRatingEnabled: initialOutroRatingEnabled,
  locale: initialLocale,
  arabicHintSeen: readStorage("ep.arabicHintSeen.v1", "false") === "true",
  settingsOpen: false,
  settingsTab: "server",
  shortcutsOpen: false,
  myRatingsOpen: false,
  overlayModalCount: 0,
  selectedFilePath: null,
  selectedFileName: null,
  roomEntryPrePlayEligible: false,
  setRoomEntryPrePlayEligible: (roomEntryPrePlayEligible) => set({ roomEntryPrePlayEligible }),
  pendingDeepLinkPasswordRoomId: null,
  setPendingDeepLinkPasswordRoomId: (pendingDeepLinkPasswordRoomId) =>
    set({ pendingDeepLinkPasswordRoomId }),

  setUsername: (name) => {
    const clean = sanitizeUsername(name);
    writeStorage("ep.username", clean);
    set({ username: clean });
  },

  setLocale: (locale) => {
    const next: AppLocale = locale === "ar" ? "ar" : "en";
    writeStorage("ep.locale", next);
    applyLocaleDocumentAttributes(next);
    set({ locale: next });
  },

  markArabicHintSeen: () => {
    writeStorage("ep.arabicHintSeen.v1", "true");
    set({ arabicHintSeen: true });
  },

  setUsernameDraft: (name) => {
    const draft = sanitizeUsernameDraft(name);
    writeStorage("ep.username", sanitizeUsername(draft));
    set({ username: draft });
  },

  commitUsername: () => {
    set((s) => {
      const clean = sanitizeUsername(s.username);
      if (clean !== s.username) {
        writeStorage("ep.username", clean);
        return { username: clean };
      }
      return s;
    });
  },

  setAvatarId: (avatarId) => {
    const valid = resolveValidAvatarId(avatarId);
    writeStorage("ep.avatarId", valid);
    set({ avatarId: valid });
  },

  setPeerAvatar: (username, rawAvatarId) => {
    const cleanPeer = username.trim().toLowerCase();
    if (!cleanPeer || !isValidAvatarId(rawAvatarId)) return;
    set((s) => {
      if (s.peerAvatars[cleanPeer] === rawAvatarId) return s;
      return {
        peerAvatars: {
          ...s.peerAvatars,
          [cleanPeer]: rawAvatarId,
        },
      };
    });
  },

  setPeerWatcherId: (username, rawWatcherId) => {
    const cleanPeer = username.trim().toLowerCase();
    const cleanId = rawWatcherId.trim().toLowerCase();
    if (!cleanPeer || !cleanId) return;
    set((s) => {
      if (s.peerWatcherIds[cleanPeer] === cleanId) return s;
      return {
        peerWatcherIds: {
          ...s.peerWatcherIds,
          [cleanPeer]: cleanId,
        },
      };
    });
  },

  clearPeerAvatars: () => set({ peerAvatars: {}, peerWatcherIds: {} }),

  setRoomCode: (code) =>
    set((s) => {
      const cleaned = sanitizeRoomCodeInput(code, s.literalRoom);
      return {
        roomCode: cleaned,
        creatingRoom: cleaned ? s.creatingRoom : false,
        partySidebarOpen:
          cleaned && !s.roomCode && s.partyDisplayMode === "sidebar"
            ? true
            : s.partySidebarOpen,
      };
    }),

  setHostOnlyRoom: (hostOnlyRoom) => set({ hostOnlyRoom }),

  setCreatingRoom: (creatingRoom) => set({ creatingRoom }),

  applyRerolledRoomCode: (code) =>
    set({
      roomCode: sanitizeRoomCodeInput(code, false),
      creatingRoom: false,
    }),

  setServerEndpoint: () => {
    writeStorage("ep.server", DEFAULT_ENDPOINT);
    set({ serverEndpoint: DEFAULT_ENDPOINT });
  },

  setServerPassword: (serverPassword) => set({ serverPassword }),

  setAllowNetworkShares: (allowNetworkShares) => {
    writeStorage("ep.allowNetworkShares", allowNetworkShares ? "true" : "false");
    set({ allowNetworkShares });
  },

  addCustomLibraryFolder: (folderPath) =>
    set((s) => {
      const clean = folderPath.trim();
      if (!clean) return s;
      const lower = clean.toLowerCase();
      if (s.customLibraryFolders.some((p) => p.toLowerCase() === lower)) {
        return s;
      }
      const next = [...s.customLibraryFolders, clean].slice(0, 20);
      writeStorage("ep.customLibraryFolders", JSON.stringify(next));
      return { customLibraryFolders: next };
    }),

  removeCustomLibraryFolder: (folderPath) =>
    set((s) => {
      const lower = folderPath.trim().toLowerCase();
      const next = s.customLibraryFolders.filter((p) => p.toLowerCase() !== lower);
      writeStorage("ep.customLibraryFolders", JSON.stringify(next));
      return { customLibraryFolders: next };
    }),

  setHideParticipants: (hideParticipants) => {
    writeStorage("ep.hideViewers", hideParticipants ? "true" : "false");
    set({ hideParticipants });
  },

  setHashFilenames: (hashFilenames) => {
    writeStorage("ep.hashFilenames", hashFilenames ? "true" : "false");
    set({ hashFilenames });
  },

  setPartyAutoOpenMedia: (partyAutoOpenMedia) => {
    const clean: PartyAutoOpenMode = partyAutoOpenMedia === "ask" ? "ask" : "auto";
    writeStorage("ep.partyAutoOpenMedia", clean);
    set({ partyAutoOpenMedia: clean });
  },

  setAutoFixFileMismatch: (autoFixFileMismatch) => {
    writeStorage("ep.autoFixFileMismatch", autoFixFileMismatch ? "true" : "false");
    set({ autoFixFileMismatch });
  },

  setRememberPlaybackPosition: (rememberPlaybackPosition) => {
    writeStorage("ep.rememberPlaybackPosition", rememberPlaybackPosition ? "true" : "false");
    set({ rememberPlaybackPosition });
  },

  setTrackWatchedEpisodes: (trackWatchedEpisodes) => {
    writeStorage("ep.trackWatchedEpisodes", trackWatchedEpisodes ? "true" : "false");
    set({ trackWatchedEpisodes });
  },

  setFixArabicPunctuation: (fixArabicPunctuation) => {
    writeStorage("ep.fixArabicPunctuation", fixArabicPunctuation ? "true" : "false");
    set({ fixArabicPunctuation });
  },

  setAlwaysOnTop: (alwaysOnTop) => {
    writeStorage("ep.alwaysOnTop", alwaysOnTop ? "true" : "false");
    set({ alwaysOnTop });
  },

  setMiniMode: (miniMode) => set({ miniMode }),
  setAutoMiniModeOnBlur: (autoMiniModeOnBlur) => {
    writeStorage("ep.autoMiniModeOnBlur", autoMiniModeOnBlur ? "true" : "false");
    set({ autoMiniModeOnBlur });
  },
  setMinimizeToTrayOnClose: (minimizeToTrayOnClose) => {
    writeStorage("ep.minimizeToTrayOnClose", minimizeToTrayOnClose ? "true" : "false");
    set({ minimizeToTrayOnClose });
  },
  setDiscordRpcEnabled: (discordRpcEnabled) => {
    writeStorage("ep.discordRpcEnabled", discordRpcEnabled ? "true" : "false");
    set({ discordRpcEnabled });
  },
  setDiscordRpcPrivacy: (discordRpcPrivacy) => {
    writeStorage("ep.discordRpcPrivacy", discordRpcPrivacy);
    set({ discordRpcPrivacy });
  },
  setDiscordRpcAllowJoin: (discordRpcAllowJoin) => {
    writeStorage("ep.discordRpcAllowJoin", discordRpcAllowJoin ? "true" : "false");
    set({ discordRpcAllowJoin });
  },

  setGlobalShortcutsEnabled: (globalShortcutsEnabled) => {
    writeStorage("ep.globalShortcutsEnabled", globalShortcutsEnabled ? "true" : "false");
    set({ globalShortcutsEnabled });
  },

  setOsdEnabled: (osdEnabled) => {
    writeStorage("ep.osdEnabled", osdEnabled ? "true" : "false");
    set({ osdEnabled });
  },

  setStartWhenAllReady: (startWhenAllReady) => {
    writeStorage("ep.startWhenAllReady", startWhenAllReady ? "true" : "false");
    set({ startWhenAllReady });
  },
  setPauseOnPeerDisconnect: (pauseOnPeerDisconnect) => {
    writeStorage("ep.pauseOnPeerDisconnect", pauseOnPeerDisconnect ? "true" : "false");
    set({ pauseOnPeerDisconnect });
  },

  setReducedMotion: (reducedMotion) => {
    writeStorage("ep.reducedMotion", reducedMotion ? "true" : "false");
    applyReducedMotionAttribute(reducedMotion);
    set({ reducedMotion });
  },

  setLowPowerMode: (lowPowerMode) => {
    writeStorage("ep.lowPowerMode", lowPowerMode ? "true" : "false");
    applyLowPowerModeAttribute(lowPowerMode);
    set({ lowPowerMode });
  },

  setSoundEffectsEnabled: (soundEffectsEnabled) => {
    writeStorage("ep.soundEffects", soundEffectsEnabled ? "true" : "false");
    set({ soundEffectsEnabled });
  },
  setSkipIntroMode: (skipIntroMode) => {
    writeStorage("ep.skipIntroMode", skipIntroMode);
    set({ skipIntroMode });
  },
  setOutroNextMode: (outroNextMode) => {
    writeStorage("ep.outroNextMode", outroNextMode);
    set({ outroNextMode });
  },

  setAutoFetchSubtitles: (autoFetchSubtitles) => {
    writeStorage("ep.autoFetchSubs", autoFetchSubtitles);
    set({ autoFetchSubtitles });
  },

  setPreferredSubtitleLangs: (langs) => {
    const clean = langs.trim() || "eng";
    writeStorage("ep.preferredSubLangs", clean);
    set({ preferredSubtitleLangs: clean });
  },

  setOpenSubtitlesApiKey: (apiKey) => {
    const clean = apiKey.trim();
    set({ openSubtitlesApiKey: clean });
    if (isDesktop()) {
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.removeItem("ep.osApiKey");
          if (!clean) {
            localStorage.removeItem("ep.osApiKey.dpapi");
          }
        }
      } catch {
        // Ignore storage errors
      }
      if (clean) {
        void dpapiProtectSecret(clean)
          .then((enc) => {
            if (enc) writeStorage("ep.osApiKey.dpapi", enc);
          })
          .catch(() => {
            // Do not fall back to plaintext on desktop if DPAPI fails
          });
      }
    } else {
      writeStorage("ep.osApiKey", clean);
    }
  },

  setReactionsEnabled: (reactionsEnabled) => {
    writeStorage("ep.reactionsEnabled", reactionsEnabled ? "true" : "false");
    set({ reactionsEnabled });
  },

  setChatPeeksEnabled: (chatPeeksEnabled) => {
    writeStorage("ep.chatPeeksEnabled", chatPeeksEnabled ? "true" : "false");
    set({ chatPeeksEnabled });
  },

  setChatTriggerPlacement: (chatTriggerPlacement) => {
    writeStorage("ep.chatTriggerPlacement", chatTriggerPlacement);
    set({ chatTriggerPlacement });
  },

  setChatEdgeTabMode: (chatEdgeTabMode) => {
    writeStorage("ep.chatEdgeTabMode", chatEdgeTabMode);
    set({ chatEdgeTabMode });
  },

  setChatEdgeTabShape: (chatEdgeTabShape) => {
    writeStorage("ep.chatEdgeTabShape", chatEdgeTabShape);
    set({ chatEdgeTabShape });
  },

  setChatImageMode: (chatImageMode) => {
    writeStorage("ep.chatImageMode", chatImageMode);
    set({ chatImageMode });
  },

  setChatImageRetention: (chatImageRetention) => {
    writeStorage("ep.chatImageRetention", chatImageRetention);
    set({ chatImageRetention });
    useChatStore.getState().syncImageRetention(chatImageRetention);
  },

  setSaveChatHistory: (saveChatHistory) => {
    writeStorage("ep.saveChatHistory.v1", String(saveChatHistory));
    set({ saveChatHistory });
  },

  setPartyDisplayMode: (partyDisplayMode) => {
    writeStorage("ep.partyDisplayMode.v1", partyDisplayMode);
    set({
      partyDisplayMode,
      partySidebarOpen: partyDisplayMode === "sidebar",
    });
  },

  setPartySidebarOpen: (partySidebarOpen) => set({ partySidebarOpen }),

  setPartySidebarWidth: (width) => {
    const clamped = clampPartySidebarWidth(width);
    writeStorage("ep.partyWidth.v1", String(clamped));
    set({ partySidebarWidth: clamped });
  },

  pushRecentEmoji: (emoji) =>
    set((s) => {
      const clean = emoji.trim();
      if (!clean || clean.length > 24) return s;
      const next = [clean, ...s.recentEmojis.filter((e) => e !== clean)].slice(0, 12);
      writeStorage("ep.recentEmojis", JSON.stringify(next));
      return { recentEmojis: next };
    }),

  setReactionPresetAt: (index, emoji) =>
    set((s) => {
      const next = replaceReactionPresetAt(s.reactionPresets, index, emoji);
      writeStorage("ep.reactionPresets", JSON.stringify(next));
      return { reactionPresets: next };
    }),

  reorderReactionPresets: (fromIndex, toIndex) =>
    set((s) => {
      const next = moveReactionPreset(s.reactionPresets, fromIndex, toIndex);
      writeStorage("ep.reactionPresets", JSON.stringify(next));
      return { reactionPresets: next };
    }),

  resetReactionPresets: () => {
    const next = [...DEFAULT_REACTION_EMOJIS];
    writeStorage("ep.reactionPresets", JSON.stringify(next));
    set({ reactionPresets: next });
  },

  setChatQuickReactionAt: (index, emoji) =>
    set((s) => {
      const clean = emoji.trim();
      if (!clean || !isValidReactionEmoji(clean) || index < 0 || index >= 4) {
        return s;
      }
      const next = [...s.chatQuickReactions];
      while (next.length < 4) {
        next.push(DEFAULT_CHAT_QUICK_REACTIONS[next.length]!);
      }
      next[index] = clean;
      writeStorage("ep.chatQuickReactions", JSON.stringify(next));
      return { chatQuickReactions: next };
    }),

  resetChatQuickReactions: () => {
    const next = [...DEFAULT_CHAT_QUICK_REACTIONS];
    writeStorage("ep.chatQuickReactions", JSON.stringify(next));
    set({ chatQuickReactions: next });
  },

  setFullWidthPlayBar: (fullWidthPlayBar) => {
    writeStorage("ep.fullWidthPlayBar", fullWidthPlayBar ? "true" : "false");
    set({ fullWidthPlayBar });
  },

  setPlayBarOpacity: (opacity) => {
    const next = clampPlayBarOpacity(opacity);
    writeStorage("ep.playBarOpacity", String(next));
    applyPlayBarOpacityVariables(next);
    set({ playBarOpacity: next });
  },

  setOutroRatingEnabled: (outroRatingEnabled) => {
    writeStorage("ep.outroRatingEnabled", outroRatingEnabled ? "true" : "false");
    set({ outroRatingEnabled });
  },

  setSeekbarThumbnails: (seekbarThumbnails) => {
    writeStorage("ep.seekbarThumbnails", seekbarThumbnails ? "true" : "false");
    set({ seekbarThumbnails });
  },

  setThumbCacheCapMb: (mb) => {
    const clamped = Math.max(8, Math.min(250, Math.round(mb)));
    writeStorage("ep.thumbCacheCapMb", String(clamped));
    set({ thumbCacheCapMb: clamped });
  },

  setAutoCheckUpdates: (autoCheckUpdates) => {
    writeStorage("ep.autoCheckUpdates", autoCheckUpdates ? "true" : "false");
    set({ autoCheckUpdates });
  },

  setAutoDownloadUpdates: (autoDownloadUpdates) => {
    writeStorage("ep.autoDownloadUpdates", autoDownloadUpdates ? "true" : "false");
    if (autoDownloadUpdates) {
      writeStorage("ep.autoCheckUpdates", "true");
      set({ autoDownloadUpdates: true, autoCheckUpdates: true });
    } else {
      set({ autoDownloadUpdates: false });
    }
  },

  openSettings: (tab) =>
    set({
      settingsOpen: true,
      shortcutsOpen: false,
      myRatingsOpen: false,
  overlayModalCount: 0,
      settingsTab:
        tab === "prefs"
          ? "profile"
          : typeof tab === "string"
            ? tab
            : "server",
    }),
  setSettingsTab: (tab) => set({ settingsTab: tab === "prefs" ? "profile" : tab }),
  closeSettings: () => set({ settingsOpen: false }),
  openShortcuts: () => set({ shortcutsOpen: true, settingsOpen: false, myRatingsOpen: false }),
  closeShortcuts: () => set({ shortcutsOpen: false }),
  openMyRatings: () => set({ myRatingsOpen: true, settingsOpen: false, shortcutsOpen: false }),
  closeMyRatings: () => set({ myRatingsOpen: false }),
  incrementOverlayModal: () => set((s) => ({ overlayModalCount: s.overlayModalCount + 1 })),
  decrementOverlayModal: () =>
    set((s) => ({ overlayModalCount: Math.max(0, s.overlayModalCount - 1) })),

  enterRoom: (code, literalRoom, hostOnlyRoom, creatingRoom) => {
    const prev = useAppStore.getState();
    const lit = literalRoom ?? prev.literalRoom;
    const cleaned = sanitizeRoomCodeInput(code, lit);
    const switchingRooms = Boolean(prev.roomCode && prev.roomCode !== cleaned);
    if (switchingRooms) {
      const voiceState = useVoiceStore.getState();
      if (voiceState.joined || voiceState.joining) {
        void voiceLeave().catch(() => undefined);
      }
      const noteStore = useNotificationStore.getState();
      noteStore.dismissByTag(VOICE_HEALTH_NOTE_TAG);
      noteStore.dismissByTag(VOICE_PEER_BLOCKED_NOTE_TAG);
      useVoiceStore.getState().resetSession();
      useRatingStore.getState().resetSession();
      usePollStore.getState().resetSession();
      useStreamStore.getState().reset();
    }
    set((s) => ({
      screen: "room",
      roomCode: cleaned,
      literalRoom: lit,
      serverPassword: switchingRooms || creatingRoom ? "" : s.serverPassword,
      hostOnlyRoom: hostOnlyRoom ?? false,
      creatingRoom: Boolean(creatingRoom && !lit && cleaned),
      partySidebarOpen: s.partyDisplayMode === "sidebar",
      peerAvatars: {},
      peerWatcherIds: {},
      settingsOpen: false,
      shortcutsOpen: false,
      myRatingsOpen: false,
  overlayModalCount: 0,
    }));
  },

  leaveParty: () => {
    const voiceState = useVoiceStore.getState();
    if (voiceState.joined || voiceState.joining) {
      void voiceLeave().catch(() => undefined);
    }
    clearReactions();
    clearAllChatDeliveryTimers();
    resetTypingThrottle();
    resetSeenThrottle();
    clearPartyChat();
    useSyncStore.getState().reset();
    const noteStore = useNotificationStore.getState();
    noteStore.dismissByTagPrefix(NOT_READY_TAG_PREFIX);
    noteStore.dismissByTagPrefix(PEER_LEFT_TAG_PREFIX);
    noteStore.dismissByTag(LOCAL_DISCONNECT_TAG);
    noteStore.dismissByTag(VOICE_HEALTH_NOTE_TAG);
    noteStore.dismissByTag(VOICE_PEER_BLOCKED_NOTE_TAG);
    useSubtitleStore.getState().clearSharedSubtitles();
    useVoiceStore.getState().resetSession();
    useRatingStore.getState().resetSession();
    usePollStore.getState().resetSession();
    set({
      roomCode: "",
      literalRoom: false,
      serverPassword: "",
      hostOnlyRoom: false,
      creatingRoom: false,
      peerAvatars: {},
      peerWatcherIds: {},
      roomEntryPrePlayEligible: false,
    });
  },

  leaveRoom: () => {
    const voiceState = useVoiceStore.getState();
    if (voiceState.joined || voiceState.joining) {
      void voiceLeave().catch(() => undefined);
    }
    clearReactions();
    clearAllChatDeliveryTimers();
    resetTypingThrottle();
    resetSeenThrottle();
    clearPartyChat();
    usePlayerStore.getState().reset();
    useIntroStore.getState().resetForVideo(null);
    useSyncStore.getState().reset();
    const noteStore = useNotificationStore.getState();
    noteStore.dismissByTagPrefix(NOT_READY_TAG_PREFIX);
    noteStore.dismissByTagPrefix(PEER_LEFT_TAG_PREFIX);
    noteStore.dismissByTag(LOCAL_DISCONNECT_TAG);
    noteStore.dismissByTag(VOICE_HEALTH_NOTE_TAG);
    noteStore.dismissByTag(VOICE_PEER_BLOCKED_NOTE_TAG);
    useSubtitleStore.getState().clearLoadedTrack();
    useSubtitleStore.getState().clearSecondaryTrack();
    useSubtitleStore.getState().clearSharedSubtitles();
    usePlaylistStore.getState().clearPlaylist();
    useVoiceStore.getState().resetSession();
    useRatingStore.getState().resetSession();
    usePollStore.getState().resetSession();
    set({
      screen: "home",
      roomCode: "",
      literalRoom: false,
      serverPassword: "",
      hostOnlyRoom: false,
      creatingRoom: false,
      peerAvatars: {},
      peerWatcherIds: {},
      selectedFilePath: null,
      selectedFileName: null,
      roomEntryPrePlayEligible: false,
      settingsOpen: false,
      shortcutsOpen: false,
      myRatingsOpen: false,
  overlayModalCount: 0,
    });
  },

  setSelectedFile: (path, name) => {
    usePlayerStore.getState().resetForNewFile();
    useIntroStore.getState().resetForVideo(path);
    useSyncStore.getState().setLocalReady(false);
    useSyncStore.getState().resetTimelineAlignment();
    useSubtitleStore.getState().clearLoadedTrack();
    useSubtitleStore.getState().clearSecondaryTrack();
    set((s) => ({
      selectedFilePath: path,
      selectedFileName: name,
      roomEntryPrePlayEligible: path ? s.roomEntryPrePlayEligible : false,
    }));
  },
}));

// Hydrate DPAPI-encrypted OpenSubtitles API key on desktop startup and migrate any legacy plaintext key.
if (isDesktop() && typeof localStorage !== "undefined") {
  const encKey = readStorage("ep.osApiKey.dpapi", "");
  if (encKey) {
    void dpapiUnprotectSecret(encKey)
      .then((plain) => {
        if (plain && !useAppStore.getState().openSubtitlesApiKey) {
          useAppStore.setState({ openSubtitlesApiKey: plain.trim() });
        }
      })
      .catch(() => {});
  } else if (initialOpenSubtitlesApiKey) {
    void dpapiProtectSecret(initialOpenSubtitlesApiKey)
      .then((enc) => {
        if (enc) {
          writeStorage("ep.osApiKey.dpapi", enc);
          try {
            localStorage.removeItem("ep.osApiKey");
          } catch {
            // Ignore storage errors
          }
        }
      })
      .catch(() => {});
  }
}
