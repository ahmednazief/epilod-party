export type PosterMediaKind = "series" | "movie";

interface CachedPosterRecord {
  posterUrl: string | null;
  updatedAt: number;
}

const POSTER_CACHE_KEY = "ep.mediaPosters.v1";
const HIT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 80;

const inFlightPosters = new Map<string, Promise<string | null>>();

function extractYearFromTitle(rawTitle: string): number | null {
  const m = rawTitle.match(/(?:^|[\s(\[])((?:19[2-9]\d|20[0-3]\d))(?:\s*[)\]])?(?:\s*$)/);
  return m ? Number(m[1]) : null;
}

export function cleanPosterQuery(rawTitle: string): string {
  return rawTitle
    .replace(/\s*·\s*(?:Season|Part|Cour|Series)\s*\d+\b.*$/i, "")
    .replace(/\s+(?:Season|S)\s*0*\d{1,2}\s*$/i, "")
    .replace(/[\[(]\s*(?:19[2-9]\d|20[0-3]\d)\s*[\])]/g, " ")
    .replace(/\s+(?:19[2-9]\d|20[0-3]\d)\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeForMatch(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^the\s+/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normalizePosterUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("https://")) return trimmed;
  if (trimmed.startsWith("http://")) return `https://${trimmed.slice("http://".length)}`;
  return null;
}

function buildCacheKey(cleanQuery: string, kind: PosterMediaKind): string {
  return `${kind}:${cleanQuery.toLowerCase()}`;
}

let memoryPosterCache: Record<string, CachedPosterRecord> | null = null;

function loadCache(): Record<string, CachedPosterRecord> {
  if (memoryPosterCache !== null) return memoryPosterCache;
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(POSTER_CACHE_KEY);
    if (!raw) {
      memoryPosterCache = {};
      return memoryPosterCache;
    }
    const parsed = JSON.parse(raw) as unknown;
    memoryPosterCache =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, CachedPosterRecord>)
        : {};
    return memoryPosterCache;
  } catch {
    memoryPosterCache = {};
    return memoryPosterCache;
  }
}

function saveCache(cache: Record<string, CachedPosterRecord>): void {
  const entries = Object.entries(cache)
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, MAX_CACHE_ENTRIES);
  const trimmed = Object.fromEntries(entries);
  memoryPosterCache = trimmed;
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(POSTER_CACHE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

export function getCachedMediaPoster(
  title: string,
  kind: PosterMediaKind,
): string | null | undefined {
  const cleanQuery = cleanPosterQuery(title);
  if (!cleanQuery) return null;
  const key = buildCacheKey(cleanQuery, kind);
  const rec = loadCache()[key];
  if (!rec) return undefined;
  const ttl = rec.posterUrl ? HIT_TTL_MS : MISS_TTL_MS;
  if (Date.now() - rec.updatedAt > ttl) return undefined;
  return rec.posterUrl;
}

const POSTER_FETCH_TIMEOUT_MS = 8_000;

export interface TvMazeSharedSearchHit {
  score?: number;
  show?: {
    id?: number;
    name?: string;
    weight?: number;
    rating?: { average?: number | null };
    image?: { medium?: string; original?: string };
  };
}

const TVMAZE_SEARCH_CACHE_TTL_MS = 5 * 60_000;
const TVMAZE_SEARCH_CACHE_MAX = 50;
const tvMazeSearchResultCache = new Map<string, { at: number; hits: TvMazeSharedSearchHit[] }>();
const tvMazeSearchInFlight = new Map<string, Promise<TvMazeSharedSearchHit[]>>();

export async function searchTvMazeShows(
  cleanQuery: string,
  signal?: AbortSignal,
): Promise<TvMazeSharedSearchHit[]> {
  const key = cleanQuery.trim().toLowerCase();
  if (!key) return [];
  const cached = tvMazeSearchResultCache.get(key);
  if (cached && Date.now() - cached.at < TVMAZE_SEARCH_CACHE_TTL_MS) {
    return cached.hits;
  }
  const existing = tvMazeSearchInFlight.get(key);
  if (existing && !signal) {
    return existing;
  }
  const req = (async () => {
    const url = `https://api.tvmaze.com/search/shows?q=${encodeURIComponent(cleanQuery)}`;
    const res = await fetchWithTimeout(url, POSTER_FETCH_TIMEOUT_MS, signal);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const hits = (await res.json()) as TvMazeSharedSearchHit[];
    const safeHits = Array.isArray(hits) ? hits : [];
    tvMazeSearchResultCache.set(key, { at: Date.now(), hits: safeHits });
    if (tvMazeSearchResultCache.size > TVMAZE_SEARCH_CACHE_MAX) {
      const oldestKey = tvMazeSearchResultCache.keys().next().value;
      if (oldestKey !== undefined) tvMazeSearchResultCache.delete(oldestKey);
    }
    return safeHits;
  })();
  if (!signal) {
    tvMazeSearchInFlight.set(key, req);
    try {
      return await req;
    } finally {
      tvMazeSearchInFlight.delete(key);
    }
  }
  return req;
}

async function fetchWithTimeout(
  url: string,
  timeoutMs = POSTER_FETCH_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<Response> {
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

async function fetchTvMazeSeriesPoster(cleanQuery: string): Promise<string | null> {
  const hits = await searchTvMazeShows(cleanQuery).catch(() => null);
  if (!Array.isArray(hits) || hits.length === 0) return null;

  const targetNorm = normalizeForMatch(cleanQuery);
  const ranked = hits
    .map((hit) => {
      const show = hit.show;
      const poster = normalizePosterUrl(show?.image?.medium || show?.image?.original);
      if (!show || !poster) return null;
      const candNorm = normalizeForMatch(show.name ?? "");
      const titleBoost =
        candNorm === targetNorm ? 1.2 : candNorm.startsWith(targetNorm) ? 0.45 : 0;
      const weightBoost = ((show.weight ?? 0) / 100) * 0.25;
      return { poster, rank: (hit.score ?? 0) + titleBoost + weightBoost };
    })
    .filter((x): x is { poster: string; rank: number } => Boolean(x))
    .sort((a, b) => b.rank - a.rank);

  return ranked[0]?.poster ?? null;
}

async function fetchCinemetaPoster(
  cleanQuery: string,
  kind: PosterMediaKind,
  preferredYear: number | null,
): Promise<string | null> {
  const url = `https://v3-cinemeta.strem.io/catalog/${kind}/top/search=${encodeURIComponent(cleanQuery)}.json`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) return null;

  const data = (await res.json()) as {
    metas?: Array<{ name?: string; releaseInfo?: string; year?: string | number; poster?: string }>;
  };
  const metas = data.metas;
  if (!Array.isArray(metas) || metas.length === 0) return null;

  const targetNorm = normalizeForMatch(cleanQuery);
  const ranked = metas
    .map((meta, idx) => {
      const poster = normalizePosterUrl(meta.poster);
      if (!poster) return null;
      const candNorm = normalizeForMatch(meta.name ?? "");
      const exactTitle = candNorm === targetNorm ? 2.0 : candNorm.startsWith(targetNorm) ? 0.8 : 0;
      const yearStr = String(meta.releaseInfo ?? meta.year ?? "");
      const yearMatch = preferredYear && yearStr.includes(String(preferredYear)) ? 1.0 : 0;
      return { poster, rank: exactTitle + yearMatch - idx * 0.05 };
    })
    .filter((x): x is { poster: string; rank: number } => Boolean(x))
    .sort((a, b) => b.rank - a.rank);

  return ranked[0]?.poster ?? null;
}

/**
 * Fetches an official show or movie poster from TVMaze / Cinemeta with localStorage caching
 * and in-flight deduplication so repeat renders and strict-mode mounts do zero duplicate calls.
 */
export async function fetchMediaPoster(
  title: string,
  kind: PosterMediaKind,
): Promise<string | null> {
  const cleanQuery = cleanPosterQuery(title);
  if (!cleanQuery) return null;

  const cached = getCachedMediaPoster(title, kind);
  if (cached !== undefined) return cached;

  const key = buildCacheKey(cleanQuery, kind);
  const pending = inFlightPosters.get(key);
  if (pending) return pending;

  const preferredYear = extractYearFromTitle(title);
  const promise = (async () => {
    try {
      let posterUrl: string | null = null;
      if (kind === "series") {
        posterUrl = await fetchTvMazeSeriesPoster(cleanQuery).catch(() => null);
        if (!posterUrl) {
          posterUrl = await fetchCinemetaPoster(cleanQuery, "series", preferredYear).catch(
            () => null,
          );
        }
      } else {
        posterUrl = await fetchCinemetaPoster(cleanQuery, "movie", preferredYear).catch(() => null);
      }

      const cache = loadCache();
      cache[key] = { posterUrl, updatedAt: Date.now() };
      saveCache(cache);
      return posterUrl;
    } finally {
      inFlightPosters.delete(key);
    }
  })();

  inFlightPosters.set(key, promise);
  return promise;
}
