import { loadJson, saveJson, trimLruMap } from "./persist";
import { formatDisplayMediaTitle, formatSeasonFolderTitle } from "./playlist";
import { searchTvMazeShows } from "./mediaPoster";

export interface ShowOfficialRatings {
  showKey: string;
  showTitle: string;
  source: "tvmaze" | "cinemeta";
  showRating: number | null;
  /** Keyed by canonical badge like "S02E04" */
  episodes: Record<string, number>;
  /** Keyed by canonical badge like "S02E04" */
  episodeTitles?: Record<string, string>;
  /** Keyed by canonical badge like "S02E04" (CSP-whitelisted HTTPS image URLs) */
  episodeStills?: Record<string, string>;
  /** Keyed by canonical badge like "S02E04" (runtime in minutes) */
  episodeRuntimes?: Record<string, number>;
  /** Keyed by canonical badge like "S02E04" (ISO YYYY-MM-DD airdate) */
  episodeAirdates?: Record<string, string>;
  updatedAt: number;
  isMiss?: boolean;
}

export interface SeasonCatalogEpisode {
  badgeKey: string;
  season: number;
  episode: number;
  title: string | null;
  stillUrl: string | null;
  rating: number | null;
  runtimeMins: number | null;
  airdate: string | null;
  status: "upcoming" | "aired";
}

const CACHE_KEY = "officialRatingsV5";
const ALLOWED_STILL_PREFIXES = [
  "https://static.tvmaze.com/",
  "https://images.metahub.space/",
  "https://live.metahub.space/",
  "https://m.media-amazon.com/",
] as const;

function normalizeAllowedStillUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const upgraded = trimmed.startsWith("http://")
    ? `https://${trimmed.slice("http://".length)}`
    : trimmed;
  return ALLOWED_STILL_PREFIXES.some((prefix) => upgraded.startsWith(prefix))
    ? upgraded
    : null;
}
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ONGOING_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MISS_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_SHOWS = 80;
const DAY_MS = 24 * 60 * 60 * 1000;
const BADGE_PARSE_RE = /^S(\d{2})E(\d{2})$/;

function normalizeIsoDate(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
}

export function isOngoingShowRatings(
  entry: Pick<ShowOfficialRatings, "episodeAirdates">,
  nowMs = Date.now(),
): boolean {
  const airdates = entry.episodeAirdates;
  if (!airdates) return false;
  const windowStart = nowMs - 14 * DAY_MS;
  const windowEnd = nowMs + 30 * DAY_MS;
  for (const iso of Object.values(airdates)) {
    const clean = normalizeIsoDate(iso);
    if (!clean) continue;
    const ms = Date.parse(`${clean}T00:00:00Z`);
    if (Number.isFinite(ms) && ms >= windowStart && ms <= windowEnd) {
      return true;
    }
  }
  return false;
}

export function getSeasonCatalogEpisodes(
  ratings: ShowOfficialRatings | null,
  season: number,
  nowMs = Date.now(),
): SeasonCatalogEpisode[] {
  if (!ratings || !Number.isFinite(season) || season <= 0) return [];
  const targetSeason = Math.floor(season);
  const badgeSet = new Set<string>();
  const addKeys = (map: Record<string, unknown> | undefined) => {
    if (!map) return;
    for (const k of Object.keys(map)) {
      const m = BADGE_PARSE_RE.exec(k);
      if (m && Number(m[1]) === targetSeason) {
        badgeSet.add(k);
      }
    }
  };
  addKeys(ratings.episodeTitles);
  addKeys(ratings.episodeAirdates);
  addKeys(ratings.episodes);
  addKeys(ratings.episodeStills);
  addKeys(ratings.episodeRuntimes);

  const todayIso = new Date(nowMs).toISOString().slice(0, 10);
  const out: SeasonCatalogEpisode[] = [];
  for (const badgeKey of badgeSet) {
    const m = BADGE_PARSE_RE.exec(badgeKey);
    if (!m) continue;
    const epSeason = Number(m[1]);
    const epNum = Number(m[2]);
    if (epSeason <= 0 || epNum <= 0) continue;
    const airdate = normalizeIsoDate(ratings.episodeAirdates?.[badgeKey]);
    const status: "upcoming" | "aired" = airdate && airdate > todayIso ? "upcoming" : "aired";
    out.push({
      badgeKey,
      season: epSeason,
      episode: epNum,
      title: ratings.episodeTitles?.[badgeKey]?.trim() || null,
      stillUrl: ratings.episodeStills?.[badgeKey] ?? null,
      rating:
        typeof ratings.episodes?.[badgeKey] === "number" && ratings.episodes[badgeKey] > 0
          ? ratings.episodes[badgeKey]
          : null,
      runtimeMins:
        typeof ratings.episodeRuntimes?.[badgeKey] === "number" &&
        ratings.episodeRuntimes[badgeKey] > 0
          ? ratings.episodeRuntimes[badgeKey]
          : null,
      airdate,
      status,
    });
  }
  out.sort((a, b) => a.episode - b.episode);
  return out.slice(0, 60);
}

const inFlightRequests = new Map<string, Promise<ShowOfficialRatings | null>>();
let memoryRatingsCache: Record<string, ShowOfficialRatings> | null = null;
let legacyKeyCleaned = false;

function loadCache(): Record<string, ShowOfficialRatings> {
  if (!legacyKeyCleaned && typeof localStorage !== "undefined") {
    legacyKeyCleaned = true;
    try {
      localStorage.removeItem("epilod.v1.officialRatings");
    } catch {}
  }
  if (memoryRatingsCache !== null) return memoryRatingsCache;
  const raw = loadJson<unknown>(CACHE_KEY, {});
  memoryRatingsCache =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, ShowOfficialRatings>)
      : {};
  return memoryRatingsCache;
}

function saveCache(map: Record<string, ShowOfficialRatings>): void {
  const trimmed = trimLruMap(map, CACHE_MAX_SHOWS);
  memoryRatingsCache = trimmed;
  saveJson(CACHE_KEY, trimmed);
}

export function normalizeShowQuery(raw: string): string {
  return raw
    .replace(/\s*·\s*Season\s*\d+$/i, "")
    .replace(/\b(?:s|season)\s*\d+\b/gi, "")
    .replace(/\s*[\[(](?:19|20)\d{2}[\])]\s*$/g, "")
    .replace(/[\s\-–—]+$/g, "")
    .trim();
}

export function buildEpisodeBadgeKey(season: number | null | undefined, episode: number | null | undefined): string | null {
  if (!season || !episode || season <= 0 || episode <= 0) return null;
  return `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;
}

export function deriveShowTitleForRatings(
  folderName: string | null | undefined,
  firstFileName?: string | null,
): string {
  if (firstFileName) {
    const parsed = formatDisplayMediaTitle(firstFileName);
    if (parsed.subtitle) {
      const cleaned = normalizeShowQuery(parsed.subtitle);
      if (cleaned) return cleaned;
    }
  }
  if (folderName) {
    const cleaned = normalizeShowQuery(formatSeasonFolderTitle(folderName));
    if (cleaned && cleaned !== "Season Queue") return cleaned;
  }
  return "";
}

export function getCachedShowRatings(showTitle: string): ShowOfficialRatings | null | undefined {
  const key = showTitle.trim().toLowerCase();
  if (!key) return null;
  const cache = loadCache();
  const entry = cache[key];
  if (!entry) return undefined;
  const ttl = entry.isMiss
    ? MISS_TTL_MS
    : isOngoingShowRatings(entry)
      ? ONGOING_CACHE_TTL_MS
      : CACHE_TTL_MS;
  if (Date.now() - entry.updatedAt > ttl) return undefined;
  return entry.isMiss ? null : entry;
}

export function seedOfficialRatingsCache(entry: ShowOfficialRatings): void {
  const key = entry.showKey.trim().toLowerCase();
  if (!key) return;
  const cache = loadCache();
  cache[key] = { ...entry, showKey: key, updatedAt: Date.now() };
  saveCache(cache);
}

interface TvMazeEpisodeDto {
  season?: number;
  number?: number;
  name?: string;
  airdate?: string | null;
  runtime?: number | null;
  image?: { medium?: string | null; original?: string | null } | null;
  rating?: { average?: number | null };
}

interface TvMazeShowSummary {
  id: number;
  name?: string;
  weight?: number;
  rating?: { average?: number | null };
}

interface TvMazeSearchHit {
  score?: number;
  show?: TvMazeShowSummary;
}

function normalizeTitleForMatch(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^the\s+/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const RATINGS_FETCH_TIMEOUT_MS = 8_000;

async function fetchWithTimeout(url: string, signal?: AbortSignal, timeoutMs = RATINGS_FETCH_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener("abort", onParentAbort, { once: true });
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onParentAbort);
  }
}

async function fetchFromTvMaze(showTitle: string, signal?: AbortSignal): Promise<ShowOfficialRatings | null> {
  const hits = (await searchTvMazeShows(showTitle, signal)) as TvMazeSearchHit[];
  if (!Array.isArray(hits) || hits.length === 0) return null;

  const targetNorm = normalizeTitleForMatch(showTitle);
  const ranked = hits
    .filter((h): h is { score?: number; show: TvMazeShowSummary } => Boolean(h?.show?.id))
    .map((h) => {
      const show = h.show;
      const candNorm = normalizeTitleForMatch(show.name ?? "");
      const titleBoost = candNorm === targetNorm ? 1.0 : candNorm.startsWith(targetNorm) ? 0.35 : 0;
      const ratingBoost = typeof show.rating?.average === "number" && show.rating.average > 0 ? 0.45 : 0;
      const weightBoost = ((show.weight ?? 0) / 100) * 0.25;
      const score = (h.score ?? 0) + titleBoost + ratingBoost + weightBoost;
      return { show, rank: score };
    })
    .sort((a, b) => b.rank - a.rank);

  for (const { show } of ranked.slice(0, 3)) {
    const epUrl = `https://api.tvmaze.com/shows/${show.id}/episodes`;
    const epRes = await fetchWithTimeout(epUrl, signal);
    if (!epRes.ok) continue;
    const epList = (await epRes.json()) as TvMazeEpisodeDto[];
    if (!Array.isArray(epList)) continue;

    const episodes: Record<string, number> = {};
    const episodeTitles: Record<string, string> = {};
    const episodeStills: Record<string, string> = {};
    const episodeRuntimes: Record<string, number> = {};
    const episodeAirdates: Record<string, string> = {};
    for (const ep of epList) {
      const badge = buildEpisodeBadgeKey(ep.season, ep.number);
      const avg = ep.rating?.average;
      if (badge && typeof avg === "number" && Number.isFinite(avg) && avg > 0) {
        episodes[badge] = Math.round(avg * 10) / 10;
      }
      if (badge && typeof ep.name === "string" && ep.name.trim()) {
        episodeTitles[badge] = ep.name.trim();
      }
      if (badge) {
        const still = normalizeAllowedStillUrl(ep.image?.medium || ep.image?.original);
        if (still) {
          episodeStills[badge] = still;
        }
        if (typeof ep.runtime === "number" && Number.isFinite(ep.runtime) && ep.runtime > 0) {
          episodeRuntimes[badge] = Math.round(ep.runtime);
        }
        const airdate = normalizeIsoDate(ep.airdate);
        if (airdate) {
          episodeAirdates[badge] = airdate;
        }
      }
    }

    const showAvg =
      typeof show.rating?.average === "number" && Number.isFinite(show.rating.average) && show.rating.average > 0
        ? Math.round(show.rating.average * 10) / 10
        : null;

    if (
      Object.keys(episodes).length > 0 ||
      Object.keys(episodeTitles).length > 0 ||
      Object.keys(episodeStills).length > 0
    ) {
      return {
        showKey: showTitle.trim().toLowerCase(),
        showTitle: show.name?.trim() || showTitle,
        source: "tvmaze",
        showRating: showAvg,
        episodes,
        episodeTitles,
        episodeStills,
        episodeRuntimes,
        episodeAirdates,
        updatedAt: Date.now(),
      };
    }
  }

  return null;
}

async function fetchFromCinemeta(showTitle: string, signal?: AbortSignal): Promise<ShowOfficialRatings | null> {
  const url = `https://v3-cinemeta.strem.io/catalog/series/top/search=${encodeURIComponent(showTitle)}.json`;
  const res = await fetchWithTimeout(url, signal);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as {
    metas?: Array<{ id?: string; imdb_id?: string; name?: string; imdbRating?: string | number }>;
  };
  const first = data.metas?.[0];
  if (!first) return null;
  const parsed = Number(first.imdbRating);
  const showRating = Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 10) / 10 : null;

  const episodeTitles: Record<string, string> = {};
  const episodeStills: Record<string, string> = {};
  const episodeAirdates: Record<string, string> = {};
  const metaId = first.imdb_id || first.id;
  if (metaId) {
    try {
      const metaUrl = `https://v3-cinemeta.strem.io/meta/series/${encodeURIComponent(metaId)}.json`;
      const metaRes = await fetchWithTimeout(metaUrl, signal);
      if (metaRes.ok) {
        const metaData = (await metaRes.json()) as {
          meta?: {
            videos?: Array<{
              season?: number;
              episode?: number;
              name?: string;
              title?: string;
              thumbnail?: string;
              released?: string | null;
            }>;
          };
        };
        const videos = metaData.meta?.videos;
        if (Array.isArray(videos)) {
          for (const v of videos) {
            const badge = buildEpisodeBadgeKey(v.season, v.episode);
            const rawName = (v.name || v.title || "").trim();
            if (badge && rawName) {
              episodeTitles[badge] = rawName;
            }
            if (badge) {
              const still = normalizeAllowedStillUrl(v.thumbnail);
              if (still) {
                episodeStills[badge] = still;
              }
              const airdate = normalizeIsoDate(v.released);
              if (airdate) {
                episodeAirdates[badge] = airdate;
              }
            }
          }
        }
      }
    } catch {
      // keep show rating if meta endpoint fails
    }
  }

  if (
    showRating === null &&
    Object.keys(episodeTitles).length === 0 &&
    Object.keys(episodeStills).length === 0
  ) {
    return null;
  }
  return {
    showKey: showTitle.trim().toLowerCase(),
    showTitle: first.name?.trim() || showTitle,
    source: "cinemeta",
    showRating,
    episodes: {},
    episodeTitles,
    episodeStills,
    episodeAirdates,
    updatedAt: Date.now(),
  };
}

/**
 * Fetches official per-episode ratings from free public sources (TVmaze primary, Cinemeta fallback)
 * with a 7-day localStorage cache and in-flight deduplication.
 * Caller `AbortSignal` is intentionally not passed to the shared network request so React
 * StrictMode cleanup or transient unmounts cannot abort and poison a deduplicated fetch.
 */
export async function fetchShowOfficialRatings(
  showTitle: string,
  _signal?: AbortSignal,
  options?: { requireStills?: boolean },
): Promise<ShowOfficialRatings | null> {
  const cleanTitle = showTitle.trim();
  const key = cleanTitle.toLowerCase();
  if (!key) return null;

  const cached = getCachedShowRatings(cleanTitle);
  const needsBackfill = Boolean(
    options?.requireStills && cached && (!cached.episodeStills || !cached.episodeAirdates),
  );
  if (cached !== undefined && !needsBackfill) return cached;

  const existingPromise = inFlightRequests.get(key);
  if (existingPromise) return existingPromise;

  const mergeWithSeed = (fetched: ShowOfficialRatings): ShowOfficialRatings => {
    if (!cached) return fetched;
    return {
      ...cached,
      ...fetched,
      showRating: fetched.showRating ?? cached.showRating,
      episodes: { ...cached.episodes, ...fetched.episodes },
      episodeTitles: { ...cached.episodeTitles, ...fetched.episodeTitles },
      episodeStills: { ...cached.episodeStills, ...fetched.episodeStills },
      episodeRuntimes: { ...cached.episodeRuntimes, ...fetched.episodeRuntimes },
      episodeAirdates: { ...cached.episodeAirdates, ...fetched.episodeAirdates },
      updatedAt: Date.now(),
    };
  };

  const promise = (async () => {
    try {
      let tvMazeCleanMiss = false;
      let cinemetaCleanMiss = false;

      const tvmaze = await fetchFromTvMaze(cleanTitle)
        .then((res) => {
          if (!res) tvMazeCleanMiss = true;
          return res;
        })
        .catch(() => null);
      if (tvmaze) {
        let finalEntry = tvmaze;
        if (
          !finalEntry.episodeTitles ||
          Object.keys(finalEntry.episodeTitles).length === 0 ||
          !finalEntry.episodeStills ||
          Object.keys(finalEntry.episodeStills).length === 0
        ) {
          const cinemeta = await fetchFromCinemeta(cleanTitle).catch(() => null);
          if (cinemeta) {
            finalEntry = {
              ...finalEntry,
              episodeTitles:
                Object.keys(finalEntry.episodeTitles ?? {}).length > 0
                  ? finalEntry.episodeTitles
                  : cinemeta.episodeTitles,
              episodeStills:
                Object.keys(finalEntry.episodeStills ?? {}).length > 0
                  ? finalEntry.episodeStills
                  : cinemeta.episodeStills,
              episodeAirdates:
                Object.keys(finalEntry.episodeAirdates ?? {}).length > 0
                  ? finalEntry.episodeAirdates
                  : cinemeta.episodeAirdates,
            };
          }
        }
        const merged = mergeWithSeed(finalEntry);
        const cache = loadCache();
        cache[key] = merged;
        saveCache(cache);
        return merged;
      }
      const cinemeta = await fetchFromCinemeta(cleanTitle)
        .then((res) => {
          if (!res) cinemetaCleanMiss = true;
          return res;
        })
        .catch(() => null);
      if (cinemeta) {
        const merged = mergeWithSeed(cinemeta);
        const cache = loadCache();
        cache[key] = merged;
        saveCache(cache);
        return merged;
      }
      if (tvMazeCleanMiss && cinemetaCleanMiss && !cached) {
        const cache = loadCache();
        cache[key] = {
          showKey: key,
          showTitle: cleanTitle,
          source: "tvmaze",
          showRating: null,
          episodes: {},
          updatedAt: Date.now(),
          isMiss: true,
        };
        saveCache(cache);
      }
      return cached ?? null;
    } finally {
      inFlightRequests.delete(key);
    }
  })();

  inFlightRequests.set(key, promise);
  return promise;
}
