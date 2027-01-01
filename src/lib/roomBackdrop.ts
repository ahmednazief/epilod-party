import { getFileDisplayName } from "./fileDrop";
import { formatReadableMediaName, isHashedFileName } from "./fileMismatch";
import { formatSeasonFolderTitle } from "./playlist";
import { isGenericMediaBucketFolder } from "./seriesProgress";
import type { Participant } from "./syncplay";

export type RoomBackdropSourceKind = "stream" | "local-ready" | "peer";

export interface RoomBackdropContext {
  mediaName: string;
  displayTitle: string;
  episodeBadge: string | null;
  sourceKind: RoomBackdropSourceKind;
  actorUsername: string | null;
}

const PURE_SEASON_LABEL_RE = /^(?:season|s|series|الموسم|الجزء)\s*\d+$/iu;
const EPISODE_TOKEN_RE =
  /(?:^|[\s._\-\[\(])(s\d{1,2}[\s._-]*e\d{1,3}|\d{1,2}x\d{1,3}|(?:episode|ep)\s*\d{1,3}|(?:الحلقة|حلقة)\s*\d{1,3})(?=$|[\s._\-\]\)])/iu;
const BARE_EPISODE_TITLE_RE = /^(?:e|ep|episode|part|pt|الحلقة|حلقة)?\s*\d+$/iu;

function filenameContainsSeriesTitle(rawMediaName: string): boolean {
  const baseName = getFileDisplayName(rawMediaName)
    .replace(/\.[^.]+$/, "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/[._]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const match = EPISODE_TOKEN_RE.exec(baseName);
  if (!match || match.index === undefined) return false;
  const before = baseName
    .slice(0, match.index)
    .replace(/[\s\-–—:]+$/u, "")
    .trim();
  return Boolean(before && !BARE_EPISODE_TITLE_RE.test(before));
}

function normalizeTitleForContains(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^the\s+/i, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function cleanSeriesSegment(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (/^[a-z]:$/i.test(trimmed)) return null;
  if (/^\d{5,}$/.test(trimmed)) return null;
  if (PURE_SEASON_LABEL_RE.test(trimmed)) return null;
  if (isGenericMediaBucketFolder(trimmed)) return null;

  const formatted = formatSeasonFolderTitle(trimmed)
    .replace(/\s*·\s*Season\s+\d+$/i, "")
    .replace(/\s*(?:الموسم|الجزء)\s*\d+$/u, "")
    .trim();

  if (!formatted || formatted === "Season Queue") return null;
  if (/^\d{5,}$/.test(formatted)) return null;
  if (PURE_SEASON_LABEL_RE.test(formatted)) return null;
  if (isGenericMediaBucketFolder(formatted)) return null;
  return formatted;
}

function isUserProfileDir(dirs: readonly string[], idx: number): boolean {
  return idx >= 1 && /^(?:users|home)$/i.test(dirs[idx - 1]);
}

export function resolveFolderSeriesTitle(
  folderName?: string | null,
  filePath?: string | null,
): string | null {
  if (filePath) {
    const parts = filePath.split(/[/\\]+/).filter(Boolean);
    const dirParts = parts.length > 1 ? parts.slice(0, -1) : [];
    if (dirParts.length > 0) {
      const lastIdx = dirParts.length - 1;
      const immediate = dirParts[lastIdx];
      if (isUserProfileDir(dirParts, lastIdx)) return null;
      if (isGenericMediaBucketFolder(immediate)) return null;
      if (PURE_SEASON_LABEL_RE.test(immediate.trim())) {
        const grandIdx = lastIdx - 1;
        if (grandIdx >= 0 && !isUserProfileDir(dirParts, grandIdx)) {
          return cleanSeriesSegment(dirParts[grandIdx]);
        }
        return null;
      }
      return cleanSeriesSegment(immediate);
    }
  }
  return cleanSeriesSegment(folderName);
}

export function resolveBackdropPrewarmTarget(
  fileName: string,
  episodeBadge?: string | null,
  folderName?: string | null,
  filePath?: string | null,
): string {
  const folderSeriesTitle = resolveFolderSeriesTitle(folderName, filePath);
  const ctx = buildContext(fileName, "local-ready", null, episodeBadge, folderSeriesTitle);
  return ctx.mediaName;
}

function stripRedundantEpisodeBadge(title: string, badge: string | null): string {
  if (!badge) return title;
  const escaped = badge.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return title
    .replace(new RegExp(`\\s*·\\s*${escaped}\\b`, "i"), "")
    .replace(new RegExp(`\\b${escaped}\\s*·\\s*`, "i"), "")
    .replace(/\s+/g, " ")
    .trim();
}

function buildContext(
  rawMediaName: string,
  sourceKind: RoomBackdropSourceKind,
  actorUsername: string | null,
  overrideEpisodeBadge?: string | null,
  folderSeriesTitle?: string | null,
): RoomBackdropContext {
  const readable = formatReadableMediaName(rawMediaName);
  const episodeBadge = overrideEpisodeBadge?.trim() || readable.badge;
  const rawDisplayTitle = readable.label || rawMediaName;
  let displayTitle = stripRedundantEpisodeBadge(rawDisplayTitle, readable.badge);
  if (episodeBadge && episodeBadge.toLowerCase() !== readable.badge?.toLowerCase()) {
    displayTitle = stripRedundantEpisodeBadge(displayTitle, episodeBadge);
  }
  let mediaName = rawMediaName;
  const cleanSeries = folderSeriesTitle?.trim() || null;
  if (episodeBadge && cleanSeries) {
    const normTitle = normalizeTitleForContains(displayTitle);
    const normSeries = normalizeTitleForContains(cleanSeries);
    const fileHasOwnSeriesName = filenameContainsSeriesTitle(rawMediaName);
    if (normSeries && !fileHasOwnSeriesName && (!normTitle || !normTitle.includes(normSeries))) {
      displayTitle = cleanSeries;
      mediaName = `${cleanSeries} ${episodeBadge}`;
    }
  }
  return {
    mediaName,
    displayTitle: displayTitle || rawDisplayTitle,
    episodeBadge,
    sourceKind,
    actorUsername,
  };
}

function isUsablePeerFileName(raw: string | null | undefined): raw is string {
  if (!raw || typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const baseName = getFileDisplayName(trimmed);
  const stem = baseName.replace(/\.[^.]+$/, "");
  if (!baseName || isHashedFileName(baseName) || isHashedFileName(stem)) return false;
  return true;
}

export function resolveRoomBackdropContext(input: {
  activeStreamMedia?: string | null;
  activeStreamHost?: string | null;
  localReadyFileName?: string | null;
  localReadyEpisodeBadge?: string | null;
  localReadyFolderName?: string | null;
  localReadyFilePath?: string | null;
  participants: readonly Participant[];
  localUsername: string;
  hostUsername?: string | null;
  hideParticipants?: boolean;
}): RoomBackdropContext | null {
  const hide = Boolean(input.hideParticipants);

  const streamMedia = input.activeStreamMedia?.trim();
  if (streamMedia) {
    const actor = hide ? null : input.activeStreamHost?.trim() || null;
    return buildContext(streamMedia, "stream", actor);
  }

  const localReady = input.localReadyFileName?.trim();
  if (localReady) {
    const folderSeriesTitle = resolveFolderSeriesTitle(
      input.localReadyFolderName,
      input.localReadyFilePath,
    );
    return buildContext(
      localReady,
      "local-ready",
      null,
      input.localReadyEpisodeBadge,
      folderSeriesTitle,
    );
  }

  const localKey = input.localUsername.trim().toLowerCase();
  const hostKey = input.hostUsername?.trim().toLowerCase() || "";
  const peersWithFiles = input.participants.filter((p) => {
    const pKey = p.username.trim().toLowerCase();
    if (localKey && pKey === localKey) return false;
    return isUsablePeerFileName(p.fileName);
  });

  if (peersWithFiles.length === 0) return null;

  const hostPeer = hostKey
    ? peersWithFiles.find((p) => p.username.trim().toLowerCase() === hostKey)
    : undefined;
  if (hostPeer && hostPeer.fileName) {
    return buildContext(hostPeer.fileName.trim(), "peer", hide ? null : hostPeer.username.trim() || null);
  }

  // Pick the most frequently loaded file among peers; break ties by first participant order.
  const counts = new Map<string, { count: number; firstPeer: Participant }>();
  for (const peer of peersWithFiles) {
    const fileName = peer.fileName!.trim();
    const norm = fileName.toLowerCase();
    const existing = counts.get(norm);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(norm, { count: 1, firstPeer: peer });
    }
  }

  let best: { count: number; firstPeer: Participant } | null = null;
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) {
      best = entry;
    }
  }

  if (!best || !best.firstPeer.fileName) return null;
  return buildContext(
    best.firstPeer.fileName.trim(),
    "peer",
    hide ? null : best.firstPeer.username.trim() || null,
  );
}

export function shouldShowPrePlayLounge(input: {
  roomCode: string;
  miniMode: boolean;
  loaded: boolean;
  loadingAutoRestored?: boolean;
  paused: boolean;
  playerError: string | null;
  streamCurtainActive: boolean;
  joiningStream: boolean;
  entryPrePlayEligible: boolean;
  sessionHasPlayed: boolean;
  dismissed: boolean;
}): boolean {
  return (
    Boolean(input.roomCode.trim()) &&
    !input.miniMode &&
    (input.loaded || Boolean(input.loadingAutoRestored)) &&
    input.paused &&
    !input.playerError &&
    !input.streamCurtainActive &&
    !input.joiningStream &&
    input.entryPrePlayEligible &&
    !input.sessionHasPlayed &&
    !input.dismissed
  );
}

export type CinemaLobbyTier = "wide" | "medium" | "compact" | "ultra";
export type CinemaParticipantChipSize = "md" | "sm" | "xs";

export interface CinemaLobbyLayout {
  tier: CinemaLobbyTier;
  isShortHeight: boolean;
  splitParticipants: boolean;
  chipSize: CinemaParticipantChipSize;
  maxParticipantSlots: number;
  actionSize: "full" | "compact" | "icon-secondary";
  showFloatingChatBtn: boolean;
  voiceMediaPlacement: "corner" | "header";
  voiceDockCompact: boolean;
}

export function resolveCinemaLobbyLayout(input: {
  stageWidth: number;
  stageHeight: number;
  memberCount: number;
  chatOpen: boolean;
}): CinemaLobbyLayout {
  const w = Number.isFinite(input.stageWidth) && input.stageWidth > 0 ? input.stageWidth : 1280;
  const h = Number.isFinite(input.stageHeight) && input.stageHeight > 0 ? input.stageHeight : 720;
  const isShortHeight = h < 520;
  const chatBtnReserve = input.chatOpen ? 0 : 48;
  const tier: CinemaLobbyTier =
    w >= 1020 ? "wide" : w >= 760 ? "medium" : w >= 600 ? "compact" : "ultra";

  if (tier === "wide") {
    const actionSize = isShortHeight ? "compact" : "full";
    const reserved = 80 + (isShortHeight ? 440 : 500) + 24 + chatBtnReserve;
    return {
      tier,
      isShortHeight,
      splitParticipants: true,
      chipSize: "md",
      maxParticipantSlots: Math.max(3, Math.min(12, Math.floor((w - reserved) / 74))),
      actionSize,
      showFloatingChatBtn: !input.chatOpen,
      voiceMediaPlacement: w >= 1160 ? "corner" : "header",
      voiceDockCompact: false,
    };
  }

  if (tier === "medium") {
    const actionSize = w < 860 || isShortHeight ? "compact" : "full";
    const reserved = 64 + (actionSize === "compact" ? 430 : 495) + 20 + chatBtnReserve;
    return {
      tier,
      isShortHeight,
      splitParticipants: true,
      chipSize: "sm",
      maxParticipantSlots: Math.max(3, Math.min(8, Math.floor((w - reserved) / 64))),
      actionSize,
      showFloatingChatBtn: !input.chatOpen,
      voiceMediaPlacement: "header",
      voiceDockCompact: false,
    };
  }

  if (tier === "compact") {
    const reserved = 48 + 240 + 16;
    return {
      tier,
      isShortHeight,
      splitParticipants: false,
      chipSize: "sm",
      maxParticipantSlots: Math.max(3, Math.min(8, Math.floor((w - reserved) / 62))),
      actionSize: "compact",
      showFloatingChatBtn: !input.chatOpen,
      voiceMediaPlacement: "header",
      voiceDockCompact: w < 680,
    };
  }

  const reserved = 40 + 200 + 12;
  return {
    tier,
    isShortHeight,
    splitParticipants: false,
    chipSize: "xs",
    maxParticipantSlots: Math.max(2, Math.min(6, Math.floor((w - reserved) / 54))),
    actionSize: "icon-secondary",
    showFloatingChatBtn: !input.chatOpen,
    voiceMediaPlacement: "header",
    voiceDockCompact: true,
  };
}
