import { getFileDisplayName } from "./fileDrop";
import { cleanEpisodeTitle, formatEpisodeBadge, parseEpisodeCode, type PlaylistItem } from "./playlist";

export const SERIES_PROGRESS_MAX = 500;

export interface SeriesProgressEntry {
  seriesKey: string;
  folderPath: string;
  folderName: string;
  lastEpisodeKey: string | null;
  watchedKeys: string[];
  totalEpisodes?: number;
  updatedAt: number;
}

const GENERIC_MEDIA_BUCKET_FOLDERS = new Set([
  "movies",
  "movie",
  "films",
  "film",
  "series",
  "shows",
  "show",
  "tv",
  "tv shows",
  "anime",
  "videos",
  "video",
  "downloads",
  "download",
  "desktop",
  "documents",
  "media",
  "torrents",
  "completed",
  "new folder",
  "watch",
  "cinema",
  "aflam",
  "mosalsalat",
  "users",
  "home",
  "onedrive",
  "telegram",
  "telegram desktop",
  "whatsapp",
  "public",
  "temp",
  "tmp",
  "saved",
  "misc",
  "other",
]);

const MOVIE_RELEASE_TOKEN_RE =
  /\b(?:19|20)\d{2}\b|\b(?:720p|1080p|2160p|4k|uhd|bluray|blu-ray|web-?dl|webrip|hdr10|10bit|x264|x265|hevc|remastered|brrip|dvdrip)\b/i;

/** Returns true when `key` is a normalized episode code such as `S01E03` or `E05`. */
export function isEpisodeCodeKey(key: string | null | undefined): boolean {
  return Boolean(key && /^(?:S\d{1,3}E\d{1,4}|E\d{1,4})$/i.test(key.trim()));
}

/** Returns true when `folderName` is a generic library bucket folder rather than a specific show title. */
export function isGenericMediaBucketFolder(folderName: string | null | undefined): boolean {
  if (!folderName) return false;
  const normalized = folderName
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
  if (!normalized) return false;
  return GENERIC_MEDIA_BUCKET_FOLDERS.has(normalized);
}

/**
 * Returns true only when a scanned playlist represents a real series folder
 * rather than a single movie or a generic bucket folder (`Movies`, `Series`, `Downloads`, etc.).
 */
export function isLikelySeriesPlaylist(
  items: readonly Pick<PlaylistItem, "fileName" | "season" | "episode">[],
  folderName?: string | null,
): boolean {
  if (items.length === 0) return false;
  if (isGenericMediaBucketFolder(folderName)) return false;
  const hasEpisodeCodes = items.some(
    (it) =>
      (typeof it.episode === "number" && Number.isFinite(it.episode)) ||
      Boolean(parseEpisodeCode(getFileDisplayName(it.fileName))),
  );
  if (items.length === 1) {
    return hasEpisodeCodes;
  }
  return true;
}

/** Filters out legacy/polluted `SeriesProgressEntry` rows that actually represent loose movies. */
export function isValidSeriesProgressEntry(
  entry:
    | Pick<SeriesProgressEntry, "folderName" | "lastEpisodeKey" | "watchedKeys">
    | null
    | undefined,
): boolean {
  if (!entry) return false;
  if (isGenericMediaBucketFolder(entry.folderName)) return false;
  if (
    !entry.watchedKeys.some(isEpisodeCodeKey) &&
    entry.lastEpisodeKey &&
    !isEpisodeCodeKey(entry.lastEpisodeKey) &&
    MOVIE_RELEASE_TOKEN_RE.test(entry.lastEpisodeKey)
  ) {
    return false;
  }
  return true;
}

export function normalizeFolderPath(folderPath: string): string {
  return folderPath.trim().replace(/[\\/]+$/, "").toLowerCase();
}

export function extractParentFolderPath(filePath: string): string {
  const trimmed = filePath.trim();
  const lastSlash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (lastSlash <= 0) return "";
  return trimmed.slice(0, lastSlash);
}

/**
 * Deterministic 32-bit FNV-1a hash of the normalized folder path so seriesKey
 * can be stored in recent rooms without leaking local directory paths.
 */
export function buildSeriesKey(folderPath: string): string {
  const norm = normalizeFolderPath(folderPath);
  if (!norm) return "";
  let hash = 0x811c9dc5;
  for (let i = 0; i < norm.length; i++) {
    hash ^= norm.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `series_${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export function buildEpisodeKey(
  itemOrFileName: Pick<PlaylistItem, "fileName" | "season" | "episode"> | string,
): string {
  if (typeof itemOrFileName === "string") {
    const base = getFileDisplayName(itemOrFileName).trim();
    const code = parseEpisodeCode(base);
    if (code) {
      return formatEpisodeBadge(code);
    }
    return cleanEpisodeTitle(base).toLowerCase() || base.toLowerCase();
  }
  if (typeof itemOrFileName.episode === "number" && Number.isFinite(itemOrFileName.episode)) {
    return formatEpisodeBadge({
      season: itemOrFileName.season,
      episode: itemOrFileName.episode,
    });
  }
  const base = getFileDisplayName(itemOrFileName.fileName).trim();
  const code = parseEpisodeCode(base);
  if (code) {
    return formatEpisodeBadge(code);
  }
  return cleanEpisodeTitle(base).toLowerCase() || base.toLowerCase();
}

/**
 * Picks the next unwatched episode index after `currentIndex` (or from 0 when `currentIndex < 0`).
 * Returns `null` if there is no unwatched episode after `currentIndex`.
 */
export function pickNextUnwatchedIndex(
  items: readonly PlaylistItem[],
  currentIndex: number,
  watchedKeys: readonly string[],
): number | null {
  if (items.length === 0) return null;
  const watchedSet = new Set(watchedKeys);
  const start = currentIndex < 0 ? 0 : currentIndex + 1;
  for (let i = start; i < items.length; i++) {
    const key = buildEpisodeKey(items[i]);
    if (!watchedSet.has(key)) {
      return i;
    }
  }
  return null;
}

/**
 * Picks the best initial episode index when opening a series folder:
 * resumes `lastEpisodeKey` when still unwatched, advances past it when watched,
 * and falls back to the first unwatched episode or `0`.
 */
export function pickInitialSeriesIndex(
  items: readonly PlaylistItem[],
  entry: Pick<SeriesProgressEntry, "watchedKeys" | "lastEpisodeKey"> | null | undefined,
): number {
  if (items.length === 0) return -1;
  if (!entry) return 0;
  if (entry.lastEpisodeKey) {
    const lastIdx = items.findIndex((it) => buildEpisodeKey(it) === entry.lastEpisodeKey);
    if (lastIdx !== -1) {
      if (!entry.watchedKeys.includes(entry.lastEpisodeKey)) {
        return lastIdx;
      }
      return (
        pickNextUnwatchedIndex(items, lastIdx, entry.watchedKeys) ??
        pickNextUnwatchedIndex(items, -1, entry.watchedKeys) ??
        lastIdx
      );
    }
  }
  const firstUnwatched = pickNextUnwatchedIndex(items, -1, entry.watchedKeys);
  if (firstUnwatched !== null) {
    return firstUnwatched;
  }
  return 0;
}
