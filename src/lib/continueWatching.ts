import { getLocale } from "../i18n";
import { getFileDisplayName } from "./fileDrop";
import {
  formatDisplayMediaTitle,
  formatEpisodeBadge,
  formatSeasonFolderTitle,
  parseEpisodeCode,
} from "./playlist";
import type { ResumeEntry } from "./resume";
import {
  extractParentFolderPath,
  isEpisodeCodeKey,
  isGenericMediaBucketFolder,
  isValidSeriesProgressEntry,
  normalizeFolderPath,
  type SeriesProgressEntry,
} from "./seriesProgress";
import type { RecentRoomEntry } from "../store/useRecentRoomsStore";

export interface ContinueWatchingItem {
  kind: "series" | "movie";
  id: string;
  title: string;
  showTitle: string;
  seasonLabel: string | null;
  badgeText: string | null;
  progressRatio: number | null;
  timeLeftLabel: string | null;
  updatedAt: number;
  seriesEntry?: SeriesProgressEntry;
  /** Other season keys belonging to the same show (collapsed into this entry). */
  relatedSeriesKeys?: string[];
  resumeKey?: string;
  resumeEntry?: ResumeEntry;
  thumbKey?: string;
  linkedRoom?: RecentRoomEntry;
}

export function formatTimeLeftShort(positionSecs: number, durationSecs: number): string | null {
  if (!Number.isFinite(positionSecs) || !Number.isFinite(durationSecs) || durationSecs <= 0) {
    return null;
  }
  const isAr = getLocale() === "ar";
  const rem = Math.max(0, Math.round(durationSecs - positionSecs));
  if (rem < 60) {
    return isAr ? `متبقٍ ${rem} ث` : `${rem}s left`;
  }
  const mins = Math.round(rem / 60);
  if (mins < 60) {
    return isAr ? `متبقٍ ${mins} د` : `${mins}m left`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (isAr) {
    return remMins > 0 ? `متبقٍ ${hrs} س ${remMins} د` : `متبقٍ ${hrs} س`;
  }
  return remMins > 0 ? `${hrs}h ${remMins}m left` : `${hrs}h left`;
}

function localizeSeasonLabel(label: string | null): string | null {
  if (!label || getLocale() !== "ar") return label;
  const m = label.match(/^Season\s+(\d+)$/i);
  return m ? `الموسم ${m[1]}` : label;
}

function splitShowAndSeasonTitle(
  formatted: string,
  episodeKey?: string | null,
): { showTitle: string; seasonLabel: string | null } {
  const splitMatch = formatted.match(/^(.*?)\s*·\s*(Season\s+\d+)$/i);
  if (splitMatch) {
    return {
      showTitle: splitMatch[1].trim() || formatted,
      seasonLabel: splitMatch[2].trim(),
    };
  }
  let seasonLabel: string | null = null;
  if (episodeKey) {
    const epMatch = episodeKey.trim().match(/^S0*(\d{1,2})E\d+/i);
    if (epMatch) {
      seasonLabel = `Season ${Number(epMatch[1])}`;
    }
  }
  return { showTitle: formatted, seasonLabel };
}

function extractSeriesContextFromPath(filePath: string): {
  showTitle: string | null;
  seasonLabel: string | null;
} {
  const parentPath = extractParentFolderPath(filePath);
  if (!parentPath) return { showTitle: null, seasonLabel: null };
  const parentName = getFileDisplayName(parentPath);
  if (!parentName || isGenericMediaBucketFolder(parentName)) {
    return { showTitle: null, seasonLabel: null };
  }
  const parentFormatted = formatSeasonFolderTitle(parentName);
  if (/^Season\s+\d+$/i.test(parentFormatted) || parentFormatted === "Season Queue") {
    const grandPath = extractParentFolderPath(parentPath);
    const grandName = grandPath ? getFileDisplayName(grandPath) : "";
    const grandFormatted =
      grandName && !isGenericMediaBucketFolder(grandName)
        ? formatSeasonFolderTitle(grandName)
        : "";
    const showTitle =
      grandFormatted &&
      grandFormatted !== "Season Queue" &&
      !/^Season\s+\d+$/i.test(grandFormatted)
        ? splitShowAndSeasonTitle(grandFormatted).showTitle
        : null;
    return {
      showTitle,
      seasonLabel: /^Season\s+\d+$/i.test(parentFormatted) ? parentFormatted : null,
    };
  }
  const split = splitShowAndSeasonTitle(parentFormatted);
  return {
    showTitle: split.showTitle || null,
    seasonLabel: split.seasonLabel,
  };
}

function formatSeriesContinueTitle(entry: SeriesProgressEntry): string {
  const formatted = formatSeasonFolderTitle(entry.folderName);
  if (/^Season\s+\d+$/i.test(formatted) || formatted === "Season Queue") {
    const parentPath = extractParentFolderPath(entry.folderPath);
    const parentName = parentPath ? getFileDisplayName(parentPath) : "";
    const parentFormatted = parentName ? formatSeasonFolderTitle(parentName) : "";
    if (
      parentFormatted &&
      parentFormatted !== "Season Queue" &&
      !isGenericMediaBucketFolder(parentName) &&
      !/^Season\s+\d+$/i.test(parentFormatted)
    ) {
      return formatted === "Season Queue" ? parentFormatted : `${parentFormatted} · ${formatted}`;
    }
  }
  return formatted || entry.folderName;
}

function findMatchingResumeForSeries(
  series: SeriesProgressEntry,
  resumeEntries: Record<string, ResumeEntry>,
): { key: string; entry: ResumeEntry } | null {
  const normSeriesFolder = normalizeFolderPath(series.folderPath);
  if (!normSeriesFolder) return null;

  let best: { key: string; entry: ResumeEntry } | null = null;
  for (const [key, entry] of Object.entries(resumeEntries)) {
    if (!entry.filePath) continue;
    const parentNorm = normalizeFolderPath(extractParentFolderPath(entry.filePath));
    if (parentNorm !== normSeriesFolder) continue;
    if (!best || entry.updatedAt > best.entry.updatedAt) {
      best = { key, entry };
    }
  }
  return best;
}

function deriveShowGroupKey(entry: SeriesProgressEntry): string {
  const formatted = formatSeasonFolderTitle(entry.folderName);
  const parentPath = extractParentFolderPath(entry.folderPath);
  const normParent = parentPath ? normalizeFolderPath(parentPath) : "";

  // Case 1: Nested season folder (e.g. ".../X-Files/Season 1" and ".../X-Files/Season 2")
  if (
    normParent &&
    (/^Season\s+\d+$/i.test(formatted) ||
      /^(?:season|s|cour|part|series)\s*0*\d+$/i.test(entry.folderName.trim()))
  ) {
    return `show-parent:${normParent}`;
  }

  // Case 2: Flat sibling season folders (e.g. ".../Series/X-Files Season 1" & ".../Series/X-Files Season 2")
  const strippedShow = formatted
    .replace(/[\s·._-]+(?:season|s|cour|part)\s*0*\d+$/i, "")
    .trim()
    .toLowerCase();
  if (strippedShow && strippedShow !== formatted.trim().toLowerCase()) {
    return `show-name:${normParent}::${strippedShow}`;
  }

  return `series:${entry.seriesKey}`;
}

export function buildContinueWatchingItems(
  seriesMap: Record<string, SeriesProgressEntry>,
  resumeEntries: Record<string, ResumeEntry>,
  recentRooms: readonly RecentRoomEntry[],
  maxItems = 4,
): ContinueWatchingItem[] {
  const items: ContinueWatchingItem[] = [];
  const coveredFolders = new Set<string>();
  const seriesByShowGroup = new Map<string, ContinueWatchingItem>();

  for (const entry of Object.values(seriesMap)) {
    if (!isValidSeriesProgressEntry(entry)) continue;
    const normFolder = normalizeFolderPath(entry.folderPath);
    if (normFolder) coveredFolders.add(normFolder);

    const linkedRoom = recentRooms.find((r) => r.seriesKey === entry.seriesKey);
    const activeResume = findMatchingResumeForSeries(entry, resumeEntries);
    // Continue Watching is strictly an offline/solo feature; exclude rooms & party-linked media.
    if (linkedRoom || activeResume?.entry.linkedRoomId) {
      continue;
    }
    const hasResume =
      activeResume &&
      activeResume.entry.durationSecs > 0 &&
      activeResume.entry.positionSecs > 0;

    const progressRatio = hasResume
      ? Math.max(0.02, Math.min(0.98, activeResume.entry.positionSecs / activeResume.entry.durationSecs))
      : null;
    const timeLeftLabel = hasResume
      ? formatTimeLeftShort(activeResume.entry.positionSecs, activeResume.entry.durationSecs)
      : null;

    const isAr = getLocale() === "ar";
    const lastEp = entry.lastEpisodeKey;
    const lastAlreadyWatched = Boolean(lastEp && entry.watchedKeys.includes(lastEp));
    const badgeText = hasResume
      ? lastEp
        ? (isAr ? `متابعة ${lastEp}` : `Resume ${lastEp}`)
        : (isAr ? "متابعة" : "Resume")
      : lastEp
        ? lastAlreadyWatched
          ? (isAr ? `بعد ${lastEp}` : `After ${lastEp}`)
          : lastEp
        : null;

    const { showTitle, seasonLabel } = splitShowAndSeasonTitle(
      formatSeriesContinueTitle(entry),
      lastEp,
    );

    const candidate: ContinueWatchingItem = {
      kind: "series",
      id: `series:${entry.seriesKey}`,
      title: showTitle,
      showTitle,
      seasonLabel: localizeSeasonLabel(seasonLabel),
      badgeText,
      progressRatio,
      timeLeftLabel,
      updatedAt: Math.max(entry.updatedAt, activeResume?.entry.updatedAt ?? 0),
      seriesEntry: entry,
      relatedSeriesKeys: [entry.seriesKey],
      thumbKey: activeResume?.key,
    };

    const groupKey = deriveShowGroupKey(entry);
    const existing = seriesByShowGroup.get(groupKey);
    if (!existing) {
      seriesByShowGroup.set(groupKey, candidate);
    } else if (candidate.updatedAt > existing.updatedAt) {
      candidate.relatedSeriesKeys = [
        ...(existing.relatedSeriesKeys ?? []),
        entry.seriesKey,
      ];
      seriesByShowGroup.set(groupKey, candidate);
    } else {
      existing.relatedSeriesKeys = [
        ...(existing.relatedSeriesKeys ?? []),
        entry.seriesKey,
      ];
    }
  }

  for (const groupedItem of seriesByShowGroup.values()) {
    items.push(groupedItem);
  }

  for (const [resumeKey, entry] of Object.entries(resumeEntries)) {
    if (!entry.filePath || !entry.fileName || entry.durationSecs <= 0) continue;
    if (entry.linkedRoomId) continue;
    const parentNorm = normalizeFolderPath(extractParentFolderPath(entry.filePath));
    if (parentNorm && coveredFolders.has(parentNorm)) {
      continue;
    }

    const fileName = getFileDisplayName(entry.fileName);
    const display = formatDisplayMediaTitle(fileName);
    const epCode = parseEpisodeCode(fileName);
    const progressRatio = Math.max(0.02, Math.min(0.98, entry.positionSecs / entry.durationSecs));
    const timeLeftLabel = formatTimeLeftShort(entry.positionSecs, entry.durationSecs);

    if (epCode) {
      const pathCtx = extractSeriesContextFromPath(entry.filePath);
      const cleanFallbackTitle = !isEpisodeCodeKey(display.title.replace(/\s+/g, ""))
        ? display.title
        : "";
      const showTitle =
        display.subtitle || pathCtx.showTitle || cleanFallbackTitle || fileName;
      const isAr = getLocale() === "ar";
      const seasonLabel =
        epCode.season !== null ? `Season ${epCode.season}` : pathCtx.seasonLabel;
      items.push({
        kind: "series",
        id: `series-resume:${resumeKey}`,
        title: showTitle,
        showTitle,
        seasonLabel: localizeSeasonLabel(seasonLabel),
        badgeText: isAr
          ? `متابعة ${formatEpisodeBadge(epCode)}`
          : `Resume ${formatEpisodeBadge(epCode)}`,
        progressRatio,
        timeLeftLabel,
        updatedAt: entry.updatedAt,
        resumeKey,
        resumeEntry: entry,
        thumbKey: resumeKey,
      });
      continue;
    }

    const title = display.title || fileName;
    items.push({
      kind: "movie",
      id: `movie:${resumeKey}`,
      title,
      showTitle: title,
      seasonLabel: null,
      badgeText: getLocale() === "ar" ? "فيلم" : "Movie",
      progressRatio,
      timeLeftLabel,
      updatedAt: entry.updatedAt,
      resumeKey,
      resumeEntry: entry,
      thumbKey: resumeKey,
    });
  }

  return items.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, maxItems);
}
