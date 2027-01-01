import { getLocale } from "../i18n";
import { FALLBACK_APP_VERSION } from "./appVersion";
import { useAppStore } from "../store/useAppStore";
import { useCustomAvatarsStore } from "../store/useCustomAvatarsStore";
import { sanitizeWatcherIdentityForStorage } from "./backupIdentitySanitize";
import { runTransactionalRestore } from "./backupTransactional";
import { getExportableWatcherIdentityJson } from "./presence";
import { useFriendsStore } from "../store/useFriendsStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useRatingStore, type PersonalEpisodeRating } from "../store/useRatingStore";
import type { PartyEpisodeRatingSummary } from "./ratings";
import { useRecentRoomsStore, type RecentRoomEntry } from "../store/useRecentRoomsStore";
import { useResumeStore } from "../store/useResumeStore";
import { useSeriesProgressStore } from "../store/useSeriesProgressStore";
import { useSubtitleStore } from "../store/useSubtitleStore";
import { useVoiceStore } from "../store/useVoiceStore";
import { useNotificationPrefsStore } from "../store/useNotificationPrefsStore";
import type { ResumeEntry } from "./resume";
import type { SeriesProgressEntry } from "./seriesProgress";
import {
  storageCreateSnapshot,
  storageReadAllDomains,
  storageSetThumbCapMb,
  storageWriteDomain,
  type StorageDomain,
} from "./storageBridge";
import { createUserdataSyncCoordinator } from "./userdataSyncCoordinator";

export const BACKUP_FORMAT = "epilod-backup" as const;
export const BACKUP_SCHEMA_VERSION = 1 as const;

const WEEKLY_SNAPSHOT_KEY = "ep.lastAutoSnapshotAt";
const WEEKLY_SNAPSHOT_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Keys explicitly included in the settings domain (Tier 2).
 * Excluded on purpose: ep.osApiKey, ep.osApiKey.dpapi, serverPassword,
 * ep.introCache.v1, ep.manualIntroCache.v1, epilod.v1.officialRatings.
 */
const SETTINGS_STORAGE_KEYS = [
  "ep.username",
  "ep.avatarId",
  "ep.customAvatars",
  "ep.watcherIdentity.v1",
  "ep.recentWatchers.v1",
  "ep.mutePartyInvites",
  "ep.friendsCache.v1",
  "ep.friendsCacheOwner.v1",
  "ep.myHandle.v1",
  "ep.friendPrefs.v1",
  "ep.sharedWatchlist.v1",
  "ep.presencePrivacy.v1",
  "ep.muteDmNotifications",
  "ep.server",
  "ep.hideViewers",
  "ep.hashFilenames",
  "ep.partyAutoOpenMedia",
  "ep.autoFixFileMismatch",
  "ep.rememberPlaybackPosition",
  "ep.trackWatchedEpisodes",
  "ep.fixArabicPunctuation",
  "ep.alwaysOnTop",
  "ep.globalShortcutsEnabled",
  "ep.osdEnabled",
  "ep.startWhenAllReady",
  "ep.reducedMotion",
  "ep.lowPowerMode",
  "ep.locale",
  "ep.arabicHintSeen.v1",
  "ep.allowNetworkShares",
  "ep.customLibraryFolders",
  "ep.skipIntroMode",
  "ep.outroNextMode",
  "ep.soundEffects",
  "ep.autoFetchSubs",
  "ep.preferredSubLangs",
  "ep.reactionsEnabled",
  "ep.chatPeeksEnabled",
  "ep.chatTriggerPlacement",
  "ep.chatEdgeTabMode",
  "ep.chatEdgeTabShape",
  "ep.chatImageMode",
  "ep.chatImageRetention",
  "ep.saveChatHistory.v1",
  "ep.recentEmojis",
  "ep.reactionPresets",
  "ep.fullWidthPlayBar",
  "ep.playBarOpacity",
  "ep.autoCheckUpdates",
  "ep.autoDownloadUpdates",
  "ep.seekbarThumbnails",
  "ep.thumbCacheCapMb",
  "ep.outroRatingEnabled",
  "ep.chatWidth.v2",
  "ep.dialogueBoost",
  "ep.subBold",
  "ep.subSize",
  "ep.subPos",
  "ep.subColor",
  "ep.subFont",
  "ep.subShadow",
  "ep.subOutline",
  "ep.subBgOpacity",
  "ep.autoPlayNext",
  "ep.followPartyEpisode",
  "ep.voiceEnabled",
  "ep.voiceMode",
  "ep.voiceHotkey",
  "ep.voiceInputDevice",
  "ep.voiceOutputDevice",
  "ep.voiceInputGain",
  "ep.voiceOutputGain",
  "ep.voiceNoiseMode",
  "ep.voiceVadSensitivity",
  "ep.voiceDuckingMode",
  "ep.voiceSelfMonitor",
  "ep.voice.enabled",
  "ep.voice.inputDevice",
  "ep.voice.outputDevice",
  "ep.voice.inputMode",
  "ep.voice.pttVk",
  "ep.voice.pttMod",
  "ep.voice.muteVk",
  "ep.voice.muteMod",
  "ep.voice.deafenVk",
  "ep.voice.deafenMod",
  "ep.voice.hotkeyScope",
  "ep.voice.sensitivityDb",
  "ep.voice.autoSensitivity",
  "ep.voice.noiseMode",
  "ep.voice.compression",
  "ep.voice.duckingMode",
  "ep.voice.cinemaTightGate",
  "ep.voice.noisyRoomMode",
  "ep.voice.spatialPan",
  "ep.voice.echoGuard",
  "ep.voice.aecEnabled",
  "ep.voice.engineMode",
  "ep.voice.useWindowsCommAec.v2",
  "ep.voice.allowRelayForOthers",
  "ep.voice.allowRelayedVoice",
  "ep.voice.dataSaverMode",
  "ep.voice.peerVolumes",
  "ep.voice.masterVolume",
  "ep.player.volume",
  "ep.player.muted",
  "ep.player.aspectMode",
  "ep.subStyle.v1",
  "ep.notificationPrefs.v1",
  "ep.watchTogether.v1",
] as const;

export interface BackupDataPayload {
  settings: Record<string, string>;
  progress: {
    series: Record<string, SeriesProgressEntry>;
    resume: Record<string, ResumeEntry>;
  };
  ratings: Record<string, PersonalEpisodeRating>;
  partyRatings?: Record<string, PartyEpisodeRatingSummary>;
  prefs: {
    subtitlePrefs: Record<string, unknown>;
    seriesTrackPrefs: Record<string, unknown>;
    sourceAlignments: Record<string, unknown>;
  };
  rooms: RecentRoomEntry[];
}

export interface EpilodBackupEnvelope {
  format: typeof BACKUP_FORMAT;
  schema: number;
  appVersion: string;
  createdAt: number;
  checksum: string;
  data: BackupDataPayload;
}

export interface BackupPreviewSummary {
  envelope: EpilodBackupEnvelope;
  seriesCount: number;
  ratingsCount: number;
  resumeCount: number;
  roomsCount: number;
  settingsCount: number;
}

function safeReadLocalJson<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage === "undefined") return fallback;
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as unknown;
    return parsed !== null && parsed !== undefined ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function safeWriteLocalJson(key: string, value: unknown): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota/storage errors
  }
}

function stripResumeFilePaths(
  entries: Record<string, ResumeEntry>,
): Record<string, ResumeEntry> {
  const compact: Record<string, ResumeEntry> = {};
  for (const [k, entry] of Object.entries(entries)) {
    if (!entry || typeof entry !== "object") continue;
    compact[k] = {
      positionSecs: entry.positionSecs,
      durationSecs: entry.durationSecs,
      updatedAt: entry.updatedAt,
      ...(entry.fileName ? { fileName: entry.fileName } : {}),
      ...(entry.linkedRoomId ? { linkedRoomId: entry.linkedRoomId } : {}),
    };
  }
  return compact;
}

function sanitizeRoomsForBackup(rooms: RecentRoomEntry[]): RecentRoomEntry[] {
  return rooms.map((r) => {
    const { encryptedPassword: _stripSecret, ...safe } = r;
    return safe;
  });
}

export function computeBackupChecksum(data: BackupDataPayload): string {
  const raw = JSON.stringify(data);
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function collectBackupData(stripPaths = true): BackupDataPayload {
  const settings: Record<string, string> = {};
  if (typeof localStorage !== "undefined") {
    for (const key of SETTINGS_STORAGE_KEYS) {
      if (key === "ep.watcherIdentity.v1") {
        const portable = getExportableWatcherIdentityJson();
        if (portable !== null) {
          const sanitized = sanitizeWatcherIdentityForStorage(portable);
          if (sanitized !== null) settings[key] = sanitized;
        }
        continue;
      }
      const val = localStorage.getItem(key);
      if (val !== null) settings[key] = val;
    }
  }

  const series = useSeriesProgressStore.getState().series;
  const rawResume = useResumeStore.getState().entries;
  const resume = stripPaths ? stripResumeFilePaths(rawResume) : rawResume;
  const ratings = useRatingStore.getState().personalByMediaId;
  const partyRatings = useRatingStore.getState().partyByMediaId;
  const rooms = sanitizeRoomsForBackup(useRecentRoomsStore.getState().rooms);

  return {
    settings,
    progress: { series, resume },
    ratings,
    partyRatings,
    prefs: {
      subtitlePrefs: safeReadLocalJson<Record<string, unknown>>("epilod.v1.subtitlePrefs", {}),
      seriesTrackPrefs: safeReadLocalJson<Record<string, unknown>>("epilod.v1.seriesTrackPrefs", {}),
      sourceAlignments: safeReadLocalJson<Record<string, unknown>>("ep.sourceAlignments.v1", {}),
    },
    rooms,
  };
}

export function buildBackupEnvelopeJson(appVersion = FALLBACK_APP_VERSION): string {
  const data = collectBackupData();
  const envelope: EpilodBackupEnvelope = {
    format: BACKUP_FORMAT,
    schema: BACKUP_SCHEMA_VERSION,
    appVersion,
    createdAt: Date.now(),
    checksum: computeBackupChecksum(data),
    data,
  };
  return JSON.stringify(envelope);
}

export function parseAndValidateBackup(rawJson: string): BackupPreviewSummary {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error(
      getLocale() === "ar" ? "هذا الملف ليس بتنسيق JSON صالح." : "This file is not valid JSON.",
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(
      getLocale() === "ar" ? "بنية النسخة الاحتياطية غير صالحة." : "Invalid backup structure.",
    );
  }
  const env = parsed as Partial<EpilodBackupEnvelope>;
  if (env.format !== BACKUP_FORMAT || typeof env.schema !== "number" || !env.data) {
    throw new Error(
      getLocale() === "ar"
        ? "هذا الملف ليس نسخة احتياطية صالحة من Epilod Party."
        : "This is not a valid Epilod Party backup file.",
    );
  }
  if (env.schema > BACKUP_SCHEMA_VERSION) {
    throw new Error(
      getLocale() === "ar"
        ? `إصدار بنية النسخة الاحتياطية (v${env.schema}) أحدث من هذا الإصدار من Epilod Party.`
        : `Backup schema v${env.schema} is newer than this version of Epilod Party.`,
    );
  }

  const expected = computeBackupChecksum(env.data);
  if (typeof env.checksum !== "string" || !env.checksum || env.checksum !== expected) {
    throw new Error(
      getLocale() === "ar"
        ? "تحقّق السلامة غير مطابق — قد يكون الملف تالفاً أو تم تعديله."
        : "Backup checksum mismatch — the file may be corrupted or edited.",
    );
  }

  const data = env.data;
  const seriesCount = data.progress?.series ? Object.keys(data.progress.series).length : 0;
  const ratingsCount = data.ratings ? Object.keys(data.ratings).length : 0;
  const resumeCount = data.progress?.resume ? Object.keys(data.progress.resume).length : 0;
  const roomsCount = Array.isArray(data.rooms) ? data.rooms.length : 0;
  const settingsCount = data.settings ? Object.keys(data.settings).length : 0;

  return {
    envelope: env as EpilodBackupEnvelope,
    seriesCount,
    ratingsCount,
    resumeCount,
    roomsCount,
    settingsCount,
  };
}

function mergeTimestampedMaps<T extends { updatedAt?: number }>(
  current: Record<string, T>,
  incoming: Record<string, T>,
): Record<string, T> {
  const out = { ...current };
  for (const [k, item] of Object.entries(incoming)) {
    if (!item || typeof item !== "object") continue;
    const prev = out[k];
    if (!prev || (item.updatedAt ?? 0) >= (prev.updatedAt ?? 0)) {
      out[k] = item;
    }
  }
  return out;
}

function mergeSeriesMaps(
  current: Record<string, SeriesProgressEntry>,
  incoming: Record<string, SeriesProgressEntry>,
): Record<string, SeriesProgressEntry> {
  const out = { ...current };
  for (const [k, item] of Object.entries(incoming)) {
    if (!item || typeof item !== "object") continue;
    const prev = out[k];
    if (!prev) {
      out[k] = item;
      continue;
    }
    const unionKeys = Array.from(new Set([...(prev.watchedKeys ?? []), ...(item.watchedKeys ?? [])]));
    const newerIsIncoming = (item.updatedAt ?? 0) >= (prev.updatedAt ?? 0);
    out[k] = {
      ...prev,
      ...(newerIsIncoming ? item : {}),
      watchedKeys: unionKeys,
      updatedAt: Math.max(prev.updatedAt ?? 0, item.updatedAt ?? 0),
    };
  }
  return out;
}

function mergeRoomLists(current: RecentRoomEntry[], incoming: RecentRoomEntry[]): RecentRoomEntry[] {
  const byId = new Map<string, RecentRoomEntry>();
  for (const room of current) {
    byId.set(room.id, room);
  }
  for (const room of incoming) {
    const prev = byId.get(room.id);
    if (!prev) {
      byId.set(room.id, room);
      continue;
    }
    byId.set(room.id, {
      ...prev,
      ...room,
      pinned: prev.pinned || room.pinned,
      encryptedPassword: prev.encryptedPassword,
      lastJoinedAt: Math.max(prev.lastJoinedAt ?? 0, room.lastJoinedAt ?? 0),
    });
  }
  return Array.from(byId.values());
}

function applySettingsToLocalAndStore(settings: Record<string, string>, mode: "merge" | "replace"): void {
  if (typeof localStorage === "undefined") return;

  if (mode === "replace") {
    for (const key of SETTINGS_STORAGE_KEYS) {
      if (!(key in settings)) {
        localStorage.removeItem(key);
      }
    }
  }

  for (const [key, val] of Object.entries(settings)) {
    if (SETTINGS_STORAGE_KEYS.includes(key as (typeof SETTINGS_STORAGE_KEYS)[number]) && typeof val === "string") {
      if (key === "ep.watcherIdentity.v1") {
        const sanitized = sanitizeWatcherIdentityForStorage(val);
        if (sanitized !== null) {
          localStorage.setItem(key, sanitized);
        }
        continue;
      }
      localStorage.setItem(key, val);
    }
  }

  // Hydrate key live settings into Zustand without requiring a hard reload
  const app = useAppStore.getState();
  if (typeof settings["ep.username"] === "string") app.setUsername(settings["ep.username"]);
  if (typeof settings["ep.avatarId"] === "string") {
    app.setAvatarId(settings["ep.avatarId"] as Parameters<typeof app.setAvatarId>[0]);
  }
  if (typeof settings["ep.server"] === "string") app.setServerEndpoint(settings["ep.server"]);
  if (typeof settings["ep.reducedMotion"] === "string") {
    app.setReducedMotion(settings["ep.reducedMotion"] === "true");
  }
  if (typeof settings["ep.lowPowerMode"] === "string") {
    app.setLowPowerMode(settings["ep.lowPowerMode"] === "true");
  }
  if (typeof settings["ep.soundEffects"] === "string") {
    app.setSoundEffectsEnabled(settings["ep.soundEffects"] !== "false");
  }
  if (typeof settings["ep.fullWidthPlayBar"] === "string") {
    app.setFullWidthPlayBar(settings["ep.fullWidthPlayBar"] !== "false");
  }
  if (typeof settings["ep.playBarOpacity"] === "string") {
    app.setPlayBarOpacity(Number(settings["ep.playBarOpacity"]));
  }
  if (typeof settings["ep.seekbarThumbnails"] === "string") {
    app.setSeekbarThumbnails(settings["ep.seekbarThumbnails"] !== "false");
  }
  if (typeof settings["ep.thumbCacheCapMb"] === "string") {
    const cap = Number(settings["ep.thumbCacheCapMb"]);
    if (Number.isFinite(cap) && cap > 0) {
      app.setThumbCacheCapMb?.(cap);
    }
  }
  if (typeof settings["ep.outroRatingEnabled"] === "string") {
    app.setOutroRatingEnabled(settings["ep.outroRatingEnabled"] !== "false");
  }
  if (typeof settings["ep.trackWatchedEpisodes"] === "string") {
    app.setTrackWatchedEpisodes(settings["ep.trackWatchedEpisodes"] !== "false");
  }
  if (typeof settings["ep.rememberPlaybackPosition"] === "string") {
    app.setRememberPlaybackPosition(settings["ep.rememberPlaybackPosition"] !== "false");
  }
  if (typeof settings["ep.saveChatHistory.v1"] === "string") {
    app.setSaveChatHistory(settings["ep.saveChatHistory.v1"] !== "false");
  }
  // Touch voice/subtitle/player/friends stores cleanly if hydrated from disk
  void useSubtitleStore.getState();
  usePlayerStore.getState().hydrateFromStorage();
  useVoiceStore.getState().hydrateFromStorage();
  useFriendsStore.getState().hydrateFromStorage();
  useNotificationPrefsStore.getState().hydrateFromStorage();
  useCustomAvatarsStore.getState().hydrateFromStorage();
}

const PREF_STORAGE_KEYS = [
  "epilod.v1.subtitlePrefs",
  "epilod.v1.seriesTrackPrefs",
  "ep.sourceAlignments.v1",
] as const;

export async function applyBackupEnvelope(
  envelope: EpilodBackupEnvelope,
  mode: "merge" | "replace" = "merge",
): Promise<void> {
  if (
    !envelope ||
    envelope.format !== BACKUP_FORMAT ||
    typeof envelope.schema !== "number" ||
    envelope.schema > BACKUP_SCHEMA_VERSION ||
    !envelope.data ||
    typeof envelope.data !== "object"
  ) {
    throw new Error(
      getLocale() === "ar" ? "ملف النسخة الاحتياطية غير صالح." : "Invalid backup envelope.",
    );
  }
  if (typeof envelope.checksum !== "string" || envelope.checksum !== computeBackupChecksum(envelope.data)) {
    throw new Error(
      getLocale() === "ar"
        ? "تحقّق السلامة غير مطابق — تم إلغاء الاستعادة."
        : "Backup checksum mismatch — restore aborted.",
    );
  }

  const { data } = envelope;

  // Stage & compute all next states before mutating localStorage or Zustand stores.
  const ratingStore = useRatingStore.getState();
  const nextPersonalRatings =
    data.ratings && typeof data.ratings === "object" ? data.ratings : null;
  const nextPartyRatings =
    data.partyRatings && typeof data.partyRatings === "object" ? data.partyRatings : null;

  const progressStore = useSeriesProgressStore.getState();
  const nextSeries =
    data.progress?.series && typeof data.progress.series === "object"
      ? mode === "replace"
        ? data.progress.series
        : mergeSeriesMaps(progressStore.series, data.progress.series)
      : null;

  const resumeStore = useResumeStore.getState();
  const nextResume =
    data.progress?.resume && typeof data.progress.resume === "object"
      ? mode === "replace"
        ? data.progress.resume
        : mergeTimestampedMaps(resumeStore.entries, data.progress.resume)
      : null;

  const roomsStore = useRecentRoomsStore.getState();
  const nextRooms = Array.isArray(data.rooms)
    ? mode === "replace"
      ? data.rooms
      : mergeRoomLists(roomsStore.rooms, data.rooms)
    : null;

  const nextPrefs = data.prefs
    ? {
        subPrefs:
          mode === "replace"
            ? data.prefs.subtitlePrefs ?? {}
            : mergeTimestampedMaps(
                safeReadLocalJson("epilod.v1.subtitlePrefs", {}),
                (data.prefs.subtitlePrefs ?? {}) as Record<string, { updatedAt?: number }>,
              ),
        trackPrefs:
          mode === "replace"
            ? data.prefs.seriesTrackPrefs ?? {}
            : mergeTimestampedMaps(
                safeReadLocalJson("epilod.v1.seriesTrackPrefs", {}),
                (data.prefs.seriesTrackPrefs ?? {}) as Record<string, { updatedAt?: number }>,
              ),
        alignments:
          mode === "replace"
            ? data.prefs.sourceAlignments ?? {}
            : mergeTimestampedMaps(
                safeReadLocalJson("ep.sourceAlignments.v1", {}),
                (data.prefs.sourceAlignments ?? {}) as Record<string, { updatedAt?: number }>,
              ),
      }
    : null;

  runTransactionalRestore(
    () => {
      const localSnapshot = new Map<string, string | null>();
      if (typeof localStorage !== "undefined") {
        for (const key of SETTINGS_STORAGE_KEYS) {
          localSnapshot.set(key, localStorage.getItem(key));
        }
        for (const key of PREF_STORAGE_KEYS) {
          localSnapshot.set(key, localStorage.getItem(key));
        }
      }
      const appState = useAppStore.getState();
      return {
        localSnapshot,
        personalRatings: ratingStore.personalByMediaId,
        partyRatings: ratingStore.partyByMediaId,
        series: progressStore.series,
        resume: resumeStore.entries,
        rooms: roomsStore.rooms,
        app: {
          username: appState.username,
          avatarId: appState.avatarId,
          serverEndpoint: appState.serverEndpoint,
          reducedMotion: appState.reducedMotion,
          lowPowerMode: appState.lowPowerMode,
          soundEffectsEnabled: appState.soundEffectsEnabled,
          fullWidthPlayBar: appState.fullWidthPlayBar,
          playBarOpacity: appState.playBarOpacity,
          seekbarThumbnails: appState.seekbarThumbnails,
          thumbCacheCapMb: appState.thumbCacheCapMb,
          outroRatingEnabled: appState.outroRatingEnabled,
          trackWatchedEpisodes: appState.trackWatchedEpisodes,
          rememberPlaybackPosition: appState.rememberPlaybackPosition,
          saveChatHistory: appState.saveChatHistory,
        },
      };
    },
    () => {
      applySettingsToLocalAndStore(data.settings ?? {}, mode);

      if (nextPersonalRatings) {
        if (mode === "replace") {
          ratingStore.replacePersonalRatings(nextPersonalRatings);
        } else {
          ratingStore.mergePersonalRatings(nextPersonalRatings);
        }
      }
      if (nextPartyRatings) {
        if (mode === "replace") {
          ratingStore.replacePartyRatings(nextPartyRatings);
        } else {
          ratingStore.mergePartyRatings(nextPartyRatings);
        }
      }
      if (nextSeries) {
        progressStore.hydrateSeriesMap(nextSeries);
      }
      if (nextResume) {
        resumeStore.hydrateEntries(nextResume);
      }
      if (nextRooms) {
        roomsStore.hydrateRooms(nextRooms);
      }
      if (nextPrefs) {
        safeWriteLocalJson("epilod.v1.subtitlePrefs", nextPrefs.subPrefs);
        safeWriteLocalJson("epilod.v1.seriesTrackPrefs", nextPrefs.trackPrefs);
        safeWriteLocalJson("ep.sourceAlignments.v1", nextPrefs.alignments);
      }
    },
    (snap) => {
      if (typeof localStorage !== "undefined") {
        for (const [key, prevVal] of snap.localSnapshot.entries()) {
          if (prevVal === null) {
            localStorage.removeItem(key);
          } else {
            localStorage.setItem(key, prevVal);
          }
        }
      }
      ratingStore.replacePersonalRatings(snap.personalRatings);
      ratingStore.replacePartyRatings(snap.partyRatings);
      progressStore.hydrateSeriesMap(snap.series);
      resumeStore.hydrateEntries(snap.resume);
      roomsStore.hydrateRooms(snap.rooms);
      const appState = useAppStore.getState();
      appState.setUsername(snap.app.username);
      appState.setAvatarId(snap.app.avatarId);
      appState.setServerEndpoint(snap.app.serverEndpoint);
      appState.setReducedMotion(snap.app.reducedMotion);
      appState.setLowPowerMode(snap.app.lowPowerMode);
      appState.setSoundEffectsEnabled(snap.app.soundEffectsEnabled);
      appState.setFullWidthPlayBar(snap.app.fullWidthPlayBar);
      appState.setPlayBarOpacity(snap.app.playBarOpacity);
      appState.setSeekbarThumbnails(snap.app.seekbarThumbnails);
      appState.setThumbCacheCapMb?.(snap.app.thumbCacheCapMb);
      appState.setOutroRatingEnabled(snap.app.outroRatingEnabled);
      appState.setTrackWatchedEpisodes(snap.app.trackWatchedEpisodes);
      appState.setRememberPlaybackPosition(snap.app.rememberPlaybackPosition);
      appState.setSaveChatHistory(snap.app.saveChatHistory);
    },
  );

  await syncAllUserdataDomainsNow();
}

let unloadListenerAttached = false;

let lastWrittenJsonByDomain: Partial<Record<StorageDomain, string>> = {};

async function writeAllUserdataDomainsOnce(): Promise<boolean> {
  const payload = collectBackupData(false);
  const domains: Record<StorageDomain, unknown> = {
    settings: payload.settings,
    progress: payload.progress,
    ratings: payload.ratings,
    prefs: payload.prefs,
    rooms: payload.rooms,
  };
  let allSucceeded = true;
  await Promise.all(
    (Object.entries(domains) as Array<[StorageDomain, unknown]>).map(([domain, val]) => {
      const json = JSON.stringify(val);
      if (lastWrittenJsonByDomain[domain] === json) {
        return Promise.resolve();
      }
      return storageWriteDomain(domain, json)
        .then(() => {
          lastWrittenJsonByDomain[domain] = json;
        })
        .catch(() => {
          allSucceeded = false;
        });
    }),
  );
  return allSucceeded;
}

const userdataSyncCoordinator = createUserdataSyncCoordinator({
  writeDomains: writeAllUserdataDomainsOnce,
  debounceMs: 1200,
  setTimeoutFn: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeoutFn: (id) => window.clearTimeout(id as unknown as number),
  onBeforeSchedule: () => {
    if (typeof window !== "undefined" && !unloadListenerAttached) {
      unloadListenerAttached = true;
      const onUnload = () => {
        if (userdataSyncCoordinator.hasPendingState()) {
          void userdataSyncCoordinator.flush();
        }
      };
      window.addEventListener("pagehide", onUnload);
      window.addEventListener("beforeunload", onUnload);
    }
  },
});

export function hasPendingUserdataSyncState(): boolean {
  return userdataSyncCoordinator.hasPendingState();
}

export async function syncAllUserdataDomainsNow(): Promise<boolean> {
  lastWrittenJsonByDomain = {};
  return userdataSyncCoordinator.forceSyncNow();
}

export async function flushUserdataSync(): Promise<boolean> {
  return userdataSyncCoordinator.flush();
}

export function scheduleUserdataSync(): void {
  if (typeof window === "undefined") return;
  userdataSyncCoordinator.schedule();
}

function hasAnyLocalUserdata(): boolean {
  if (Object.keys(useRatingStore.getState().personalByMediaId).length > 0) return true;
  if (Object.keys(useSeriesProgressStore.getState().series).length > 0) return true;
  if (Object.keys(useResumeStore.getState().entries).length > 0) return true;
  if (useRecentRoomsStore.getState().rooms.length > 0) return true;
  if (typeof localStorage !== "undefined" && localStorage.getItem("ep.username")) return true;
  return false;
}

let bootstrapPromise: Promise<void> | null = null;

function safeParseDomain<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function bootstrapUserdataStorage(appVersion = "0.1.5"): Promise<void> {
  if (bootstrapPromise) return bootstrapPromise;
  bootstrapPromise = (async () => {
    try {
      const capMb = useAppStore.getState().thumbCacheCapMb ?? 24;
      void storageSetThumbCapMb(capMb).catch(() => undefined);

      const diskDomains = await storageReadAllDomains();
      const hasDiskData = Object.values(diskDomains).some((v) => typeof v === "string" && v.length > 2);

      if (!hasAnyLocalUserdata() && hasDiskData) {
        // Auto-recover from %APPDATA%\Epilod Party\userdata after WebView reset or clean reinstall
        const parsedPayload: BackupDataPayload = {
          settings: safeParseDomain<Record<string, string>>(diskDomains.settings, {}),
          progress: safeParseDomain<BackupDataPayload["progress"]>(diskDomains.progress, {
            series: {},
            resume: {},
          }),
          ratings: safeParseDomain<Record<string, PersonalEpisodeRating>>(diskDomains.ratings, {}),
          prefs: safeParseDomain<BackupDataPayload["prefs"]>(diskDomains.prefs, {
            subtitlePrefs: {},
            seriesTrackPrefs: {},
            sourceAlignments: {},
          }),
          rooms: safeParseDomain<RecentRoomEntry[]>(diskDomains.rooms, []),
        };
        await applyBackupEnvelope(
          {
            format: BACKUP_FORMAT,
            schema: BACKUP_SCHEMA_VERSION,
            appVersion,
            createdAt: Date.now(),
            checksum: computeBackupChecksum(parsedPayload),
            data: parsedPayload,
          },
          "merge",
        );
      } else {
        // Even when core settings exist locally, recover friends cache keys from disk if missing/empty
        // (e.g., partial WebView reset or prior crash before cache persisted) without overwriting disk with [].
        if (hasDiskData && typeof localStorage !== "undefined") {
          const diskSettings = safeParseDomain<Record<string, string>>(diskDomains.settings, {});
          const localCacheRaw = localStorage.getItem("ep.friendsCache.v1");
          const localCacheEmpty = !localCacheRaw || localCacheRaw.trim() === "[]";
          const diskCacheRaw = diskSettings["ep.friendsCache.v1"];
          if (localCacheEmpty && typeof diskCacheRaw === "string" && diskCacheRaw.trim().length > 2) {
            const diskOwner = (diskSettings["ep.friendsCacheOwner.v1"] || "").trim().toLowerCase();
            let currentId = "";
            try {
              const idRaw = localStorage.getItem("ep.watcherIdentity.v1");
              if (idRaw) {
                const parsedId = JSON.parse(idRaw) as { watcherId?: string } | null;
                currentId = (parsedId?.watcherId || "").trim().toLowerCase();
              }
            } catch {}
            if (!diskOwner || !currentId || diskOwner === currentId) {
              for (const fk of [
                "ep.friendsCache.v1",
                "ep.friendsCacheOwner.v1",
                "ep.myHandle.v1",
                "ep.friendPrefs.v1",
                "ep.sharedWatchlist.v1",
                "ep.presencePrivacy.v1",
              ] as const) {
                if (typeof diskSettings[fk] === "string" && !localStorage.getItem(fk)) {
                  localStorage.setItem(fk, diskSettings[fk]);
                } else if (fk === "ep.friendsCache.v1") {
                  localStorage.setItem(fk, diskCacheRaw);
                }
              }
              useFriendsStore.getState().hydrateFromStorage();
            }
          }
          let recoveredAudio = false;
          for (const ak of [
            "ep.player.volume",
            "ep.player.muted",
            "ep.player.aspectMode",
            "ep.dialogueBoost",
            "ep.voice.masterVolume",
            "ep.voice.peerVolumes",
          ] as const) {
            if (!localStorage.getItem(ak) && typeof diskSettings[ak] === "string" && diskSettings[ak].length > 0) {
              localStorage.setItem(ak, diskSettings[ak]);
              recoveredAudio = true;
            }
          }
          if (recoveredAudio) {
            usePlayerStore.getState().hydrateFromStorage();
            useVoiceStore.getState().hydrateFromStorage();
            useNotificationPrefsStore.getState().hydrateFromStorage();
          }
        }
        await syncAllUserdataDomainsNow();
      }

      // Check weekly auto-snapshot schedule (mark timestamp before awaiting to avoid double triggers)
      if (typeof localStorage !== "undefined") {
        const lastAtRaw = localStorage.getItem(WEEKLY_SNAPSHOT_KEY);
        const lastAt = Number(lastAtRaw ?? "0");
        if (!Number.isFinite(lastAt) || Date.now() - lastAt >= WEEKLY_SNAPSHOT_INTERVAL_MS) {
          localStorage.setItem(WEEKLY_SNAPSHOT_KEY, String(Date.now()));
          const json = buildBackupEnvelopeJson(appVersion);
          await storageCreateSnapshot("weekly", json).catch(() => {
            if (lastAtRaw !== null) {
              localStorage.setItem(WEEKLY_SNAPSHOT_KEY, lastAtRaw);
            } else {
              localStorage.removeItem(WEEKLY_SNAPSHOT_KEY);
            }
          });
        }
      }
    } catch {
      // Non-fatal bootstrap guard
    }
  })();
  return bootstrapPromise;
}
