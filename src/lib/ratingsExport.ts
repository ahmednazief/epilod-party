import { cleanPosterQuery } from "./mediaPoster";
import { buildEpisodeBadgeKey, getCachedShowRatings } from "./officialRatings";
import {
  humanizeRatingMediaId,
  useRatingStore,
  type PersonalEpisodeRating,
} from "../store/useRatingStore";

export const RATINGS_EXPORT_FORMAT = "epilod-ratings" as const;
export const RATINGS_EXPORT_SCHEMA_VERSION = 1 as const;

export interface ExportedRatingItem {
  id: string;
  mediaKind: "movie" | "episode";
  title: string;
  seriesTitle?: string;
  season?: number;
  episode?: number;
  episodeCode?: string;
  episodeTitle?: string;
  score: number;
  hearted: boolean;
  ratedAt: string | null;
  updatedAt: number;
}

export interface RatingsExportEnvelope {
  format: typeof RATINGS_EXPORT_FORMAT;
  schemaVersion: typeof RATINGS_EXPORT_SCHEMA_VERSION;
  appVersion: string;
  exportedAt: string;
  stats: {
    total: number;
    movies: number;
    episodes: number;
    loved: number;
    averageScore: number | null;
  };
  ratings: ExportedRatingItem[];
}

function buildExportItem(mediaId: string, entry: PersonalEpisodeRating): ExportedRatingItem {
  const fallback = humanizeRatingMediaId(mediaId);
  const mediaKind = entry.mediaKind ?? fallback.mediaKind;
  const seriesTitle = entry.seriesTitle ?? fallback.seriesTitle;
  const season = entry.season ?? fallback.season;
  const episode = entry.episode ?? fallback.episode;
  const episodeCode =
    mediaKind === "episode" ? (buildEpisodeBadgeKey(season, episode) ?? undefined) : undefined;

  let episodeTitle: string | undefined;
  if (mediaKind === "episode" && seriesTitle && episodeCode) {
    const raw = (entry.title || "").trim();
    const escapedSeries = seriesTitle.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    let cleaned = raw;
    if (escapedSeries && cleaned) {
      cleaned = cleaned.replace(new RegExp(`^${escapedSeries}\\s*([·\\-—:]\\s*)?`, "i"), "").trim();
    }
    if (cleaned) {
      cleaned = cleaned.replace(/^S\d{1,2}E\d{1,3}\s*([·\\-—:]\s*)?/i, "").trim();
    }
    if (cleaned) {
      episodeTitle = cleaned;
    } else {
      const cached = getCachedShowRatings(cleanPosterQuery(seriesTitle));
      const official = cached?.episodeTitles?.[episodeCode]?.trim();
      if (official) episodeTitle = official;
    }
  }

  const title =
    (entry.title || "").trim() ||
    (mediaKind === "episode" && seriesTitle && episodeCode
      ? `${seriesTitle} · ${episodeCode}`
      : fallback.title);

  const updatedAt = Number.isFinite(entry.updatedAt) && entry.updatedAt > 0 ? entry.updatedAt : 0;

  return {
    id: mediaId,
    mediaKind,
    title,
    ...(seriesTitle ? { seriesTitle } : {}),
    ...(season != null ? { season } : {}),
    ...(episode != null ? { episode } : {}),
    ...(episodeCode ? { episodeCode } : {}),
    ...(episodeTitle ? { episodeTitle } : {}),
    score: entry.score,
    hearted: Boolean(entry.hearted),
    ratedAt: updatedAt > 0 ? new Date(updatedAt).toISOString() : null,
    updatedAt,
  };
}

/**
 * Builds a clean, portable JSON envelope containing ONLY the user's personal ratings
 * (zero identity keys, passwords, friends, or chat history) for future import into Epilod web.
 */
export function buildRatingsExportEnvelope(appVersion: string): RatingsExportEnvelope {
  const map = useRatingStore.getState().personalByMediaId;
  const ratings = Object.entries(map)
    .map(([mediaId, entry]) => buildExportItem(mediaId, entry))
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const scored = ratings.filter((r) => r.score >= 0.75);
  const averageScore =
    scored.length > 0
      ? Math.round((scored.reduce((acc, r) => acc + r.score, 0) / scored.length) * 100) / 100
      : null;

  return {
    format: RATINGS_EXPORT_FORMAT,
    schemaVersion: RATINGS_EXPORT_SCHEMA_VERSION,
    appVersion,
    exportedAt: new Date().toISOString(),
    stats: {
      total: ratings.length,
      movies: ratings.filter((r) => r.mediaKind === "movie").length,
      episodes: ratings.filter((r) => r.mediaKind === "episode").length,
      loved: ratings.filter((r) => r.hearted).length,
      averageScore,
    },
    ratings,
  };
}

export function buildRatingsExportJson(appVersion: string): string {
  return JSON.stringify(buildRatingsExportEnvelope(appVersion), null, 2);
}
