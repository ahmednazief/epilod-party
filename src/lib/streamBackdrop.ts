import { getFileDisplayName } from "./fileDrop";
import { isHashedFileName } from "./fileMismatch";
import { cleanPosterQuery, searchTvMazeShows } from "./mediaPoster";
import { formatDisplayMediaTitle, parseEpisodeCode } from "./playlist";

export type StreamBackdropSource = "tvmaze-bg" | "tvmaze-still" | "cinemeta-bg" | "wikidata-bg";

export interface StreamBackdropArtwork {
  url: string;
  fallbackUrls: string[];
  source: StreamBackdropSource;
}

interface CachedBackdropEntry {
  artwork: StreamBackdropArtwork | null;
  updatedAt: number;
}

const ALLOWED_ARTWORK_HOSTS = new Set([
  "images.metahub.space",
  "live.metahub.space",
  "static.tvmaze.com",
  "m.media-amazon.com",
]);

const MAX_CACHE_ENTRIES = 12;
const MAX_CANDIDATE_URLS = 3;
const HIT_TTL_MS = 20 * 60 * 1000;
const MISS_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 4_500;
const HD_MIN_WIDTH = 1200;
const ARABIC_CHAR_RE = /[\u0600-\u06FF]/;
const ARABIC_SERIES_TOKEN_TEST_RE = /(?:^|\s)(?:الحلقة|حلقة|الموسم|الجزء)\s*\d+/u;
const ARABIC_SERIES_TOKEN_STRIP_RE = /(?:^|\s)(?:الحلقة|حلقة|الموسم|الجزء)\s*\d+/gu;
const GENERIC_MEDIA_NAMES = new Set([
  "video",
  "movie",
  "film",
  "clip",
  "sample",
  "recording",
  "screen",
  "test",
  "final",
  "episode",
  "season",
  "part",
  "untitled",
  "download",
  "new",
  "media",
  "temp",
  "output",
  "vid",
  "img",
  "mov",
]);

function hasCredibleTitleMatch(targetNorm: string, candNorm: string): boolean {
  if (!targetNorm || !candNorm) return false;
  if (candNorm === targetNorm) return true;
  if (targetNorm.length >= 3 && candNorm.startsWith(targetNorm)) return true;
  if (targetNorm.length >= 3 && ` ${candNorm} `.includes(` ${targetNorm} `)) return true;
  const targetTokens = targetNorm.split(" ").filter(Boolean);
  if (targetTokens.length === 0) return false;
  const candTokens = new Set(candNorm.split(" ").filter(Boolean));
  let matched = 0;
  for (const tok of targetTokens) {
    if (candTokens.has(tok)) matched += 1;
  }
  return matched / targetTokens.length >= 0.5;
}

function isUsableBackdropQuery(cleanQuery: string, preferredYear: number | null): boolean {
  const compact = cleanQuery.replace(/\s+/g, "");
  if (compact.length < 2) return false;
  const norm = normalizeForMatch(cleanQuery);
  if (!norm) return false;
  if (GENERIC_MEDIA_NAMES.has(norm)) return false;
  const withoutTrailingDigits = norm.replace(/\s*\d+$/g, "").trim();
  if (withoutTrailingDigits && GENERIC_MEDIA_NAMES.has(withoutTrailingDigits)) return false;
  const hasArabic = ARABIC_CHAR_RE.test(cleanQuery);
  if (!hasArabic && preferredYear === null && /^[a-z\s]+$/i.test(cleanQuery) && compact.length < 3) {
    return false;
  }
  return true;
}

// Ephemeral in-memory LRU cache only — zero localStorage or disk persistence.
const backdropCache = new Map<string, CachedBackdropEntry>();
const inFlightBackdrops = new Map<string, Promise<StreamBackdropArtwork | null>>();
const preloadedImageUrls = new Set<string>();

function normalizeForMatch(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^the\s+/i, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function extractYearFromText(raw: string): number | null {
  const m = raw.match(/(?:^|[\s(\[.])((?:19[2-9]\d|20[0-3]\d))(?:$|[\s)\].])/);
  return m ? Number(m[1]) : null;
}

function sanitizeBackdropUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const upgraded = trimmed.startsWith("http://")
    ? `https://${trimmed.slice("http://".length)}`
    : trimmed;
  if (!upgraded.startsWith("https://")) return null;
  try {
    const parsed = new URL(upgraded);
    if (!ALLOWED_ARTWORK_HOSTS.has(parsed.hostname.toLowerCase())) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function dedupeUrls(urls: Array<string | null | undefined>, limit = MAX_CANDIDATE_URLS): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of urls) {
    const clean = sanitizeBackdropUrl(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

function buildArtwork(
  urls: Array<string | null | undefined>,
  source: StreamBackdropSource,
): StreamBackdropArtwork | null {
  const deduped = dedupeUrls(urls, MAX_CANDIDATE_URLS);
  if (deduped.length === 0) return null;
  return {
    url: deduped[0],
    fallbackUrls: deduped.slice(1),
    source,
  };
}

interface ParsedBackdropTarget {
  cacheKey: string;
  cleanQuery: string;
  preferredYear: number | null;
  season: number | null;
  episode: number | null;
  isSeries: boolean;
}

function parseMediaTarget(rawMediaName: string): ParsedBackdropTarget | null {
  const trimmed = rawMediaName?.trim();
  if (!trimmed) return null;
  const baseName = getFileDisplayName(trimmed);
  const stem = baseName.replace(/\.[^.]+$/, "");
  if (!baseName || isHashedFileName(baseName) || isHashedFileName(stem)) return null;

  const epCode = parseEpisodeCode(baseName);
  const disp = formatDisplayMediaTitle(baseName);
  const rawTitleBeforeArabicStrip = epCode ? disp.subtitle || disp.title : disp.title;
  const hasArabicSeriesHint =
    ARABIC_SERIES_TOKEN_TEST_RE.test(stem) || ARABIC_SERIES_TOKEN_TEST_RE.test(rawTitleBeforeArabicStrip);
  const rawTitle = rawTitleBeforeArabicStrip
    .replace(ARABIC_SERIES_TOKEN_STRIP_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cleanQuery = cleanPosterQuery(rawTitle);
  if (!cleanQuery) return null;

  const preferredYear = extractYearFromText(rawTitle) ?? extractYearFromText(baseName);
  if (!isUsableBackdropQuery(cleanQuery, preferredYear)) return null;
  const isSeries = epCode !== null || hasArabicSeriesHint;
  const season = epCode && epCode.season !== null && epCode.season > 0 ? epCode.season : null;
  const episode = epCode && epCode.episode > 0 ? epCode.episode : null;
  const epSuffix = isSeries ? `:s${season ?? 0}e${episode ?? 0}` : preferredYear ? `:${preferredYear}` : "";
  const cacheKey = `${isSeries ? "series" : "movie"}:${cleanQuery.toLowerCase()}${epSuffix}`;

  return {
    cacheKey,
    cleanQuery,
    preferredYear,
    season,
    episode,
    isSeries,
  };
}

function readCacheEntry(key: string): StreamBackdropArtwork | null | undefined {
  const entry = backdropCache.get(key);
  if (!entry) return undefined;
  const ttl = entry.artwork ? HIT_TTL_MS : MISS_TTL_MS;
  if (Date.now() - entry.updatedAt > ttl) {
    backdropCache.delete(key);
    return undefined;
  }
  // Refresh LRU order.
  backdropCache.delete(key);
  backdropCache.set(key, entry);
  return entry.artwork;
}

function writeCacheEntry(key: string, artwork: StreamBackdropArtwork | null): void {
  backdropCache.delete(key);
  backdropCache.set(key, { artwork, updatedAt: Date.now() });
  while (backdropCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = backdropCache.keys().next().value;
    if (oldestKey === undefined) break;
    backdropCache.delete(oldestKey);
  }
}

export function clearStreamBackdropCacheForTests(): void {
  backdropCache.clear();
  inFlightBackdrops.clear();
  preloadedImageUrls.clear();
}

/**
 * Low-priority pixel preload for idle lobby state only so the curtain opens instantaneously.
 * Keeps a tiny bounded in-memory set to avoid repeated decode calls and never persists to disk.
 */
export function preloadStreamBackdropImage(url: string | null | undefined): void {
  if (!url || typeof Image === "undefined") return;
  if (preloadedImageUrls.has(url)) return;
  preloadedImageUrls.add(url);
  if (preloadedImageUrls.size > MAX_CACHE_ENTRIES) {
    const oldest = preloadedImageUrls.values().next().value;
    if (oldest !== undefined) preloadedImageUrls.delete(oldest);
  }
  const img = new Image();
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  (img as HTMLImageElement & { fetchPriority?: string }).fetchPriority = "low";
  img.src = url;
  if (typeof img.decode === "function") {
    void img.decode().catch(() => undefined);
  }
}

export function getCachedStreamBackdrop(
  rawMediaName: string,
): StreamBackdropArtwork | null | undefined {
  const target = parseMediaTarget(rawMediaName);
  if (!target) return null;
  return readCacheEntry(target.cacheKey);
}

async function fetchJsonWithTimeout<T>(
  url: string,
  signal?: AbortSignal,
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener("abort", onParentAbort, { once: true });
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onParentAbort);
  }
}

interface TvMazeImageItem {
  type?: string;
  main?: boolean;
  resolutions?: {
    original?: { url?: string; width?: number; height?: number };
    medium?: { url?: string; width?: number; height?: number };
  };
}

interface TvMazeEpisodeItem {
  image?: { original?: string; medium?: string } | null;
}

interface CinemetaMetaItem {
  id?: string;
  imdb_id?: string;
  name?: string;
  releaseInfo?: string;
  year?: string | number;
  background?: string;
}

interface CinemetaCatalogResponse {
  metas?: CinemetaMetaItem[];
}

interface WikidataSearchResponse {
  search?: Array<{ id?: string }>;
}

interface WikidataEntitiesResponse {
  entities?: Record<
    string,
    {
      claims?: {
        P345?: Array<{
          mainsnak?: {
            datavalue?: {
              value?: string;
            };
          };
        }>;
      };
    }
  >;
}

function pickBestTvMazeShowId(
  hits: Awaited<ReturnType<typeof searchTvMazeShows>>,
  cleanQuery: string,
): number | null {
  if (!Array.isArray(hits) || hits.length === 0) return null;
  const targetNorm = normalizeForMatch(cleanQuery);
  const ranked = hits
    .map((hit) => {
      const show = hit.show;
      if (!show || typeof show.id !== "number") return null;
      const candNorm = normalizeForMatch(show.name ?? "");
      if (!hasCredibleTitleMatch(targetNorm, candNorm)) return null;
      const titleBoost =
        candNorm === targetNorm ? 1.2 : candNorm.startsWith(targetNorm) ? 0.45 : 0;
      const weightBoost = ((show.weight ?? 0) / 100) * 0.25;
      return { id: show.id, rank: (hit.score ?? 0) + titleBoost + weightBoost };
    })
    .filter((x): x is { id: number; rank: number } => Boolean(x))
    .sort((a, b) => b.rank - a.rank);

  return ranked[0]?.id ?? null;
}

async function fetchTvMazeBestBackgrounds(
  showId: number,
  signal?: AbortSignal,
): Promise<Array<{ url: string; width: number }>> {
  const images = await fetchJsonWithTimeout<TvMazeImageItem[]>(
    `https://api.tvmaze.com/shows/${showId}/images`,
    signal,
  );
  if (!Array.isArray(images) || images.length === 0) return [];

  const seen = new Set<string>();
  return images
    .filter((img) => img?.type === "background")
    .map((img) => {
      const orig = img.resolutions?.original;
      const url = sanitizeBackdropUrl(orig?.url);
      if (!url) return null;
      const w = typeof orig?.width === "number" ? orig.width : 0;
      const h = typeof orig?.height === "number" ? orig.height : 0;
      if (w > 0 && h > 0 && w < h * 1.2) {
        return null;
      }
      return { url, width: w, mainBoost: img.main ? 1 : 0 };
    })
    .filter((x): x is { url: string; width: number; mainBoost: number } => Boolean(x))
    .sort((a, b) => {
      if (b.width !== a.width) return b.width - a.width;
      return b.mainBoost - a.mainBoost;
    })
    .filter((x) => {
      if (seen.has(x.url)) return false;
      seen.add(x.url);
      return true;
    })
    .slice(0, 2)
    .map(({ url, width }) => ({ url, width }));
}

async function fetchTvMazeEpisodeStill(
  showId: number,
  season: number,
  episode: number,
  signal?: AbortSignal,
): Promise<string | null> {
  const ep = await fetchJsonWithTimeout<TvMazeEpisodeItem>(
    `https://api.tvmaze.com/shows/${showId}/episodebynumber?season=${season}&number=${episode}`,
    signal,
  );
  if (!ep?.image) return null;
  return sanitizeBackdropUrl(ep.image.original || ep.image.medium);
}

async function fetchCinemetaBackgrounds(
  cleanQuery: string,
  kind: "movie" | "series",
  preferredYear: number | null,
  signal?: AbortSignal,
): Promise<string[]> {
  const data = await fetchJsonWithTimeout<CinemetaCatalogResponse>(
    `https://v3-cinemeta.strem.io/catalog/${kind}/top/search=${encodeURIComponent(cleanQuery)}.json`,
    signal,
  );
  const metas = data?.metas;
  if (!Array.isArray(metas) || metas.length === 0) return [];

  const targetNorm = normalizeForMatch(cleanQuery);
  const ranked = metas
    .map((meta, idx) => {
      const explicitBg = sanitizeBackdropUrl(meta?.background);
      const rawImdb = (meta?.imdb_id || meta?.id || "").trim();
      const derivedBg = /^tt\d+$/i.test(rawImdb)
        ? sanitizeBackdropUrl(`https://images.metahub.space/background/medium/${rawImdb}/img`)
        : null;
      const bg = explicitBg || derivedBg;
      if (!bg) return null;
      const candNorm = normalizeForMatch(meta?.name ?? "");
      if (!hasCredibleTitleMatch(targetNorm, candNorm)) return null;
      const exactTitle = candNorm === targetNorm ? 2.0 : candNorm.startsWith(targetNorm) ? 0.8 : 0;
      const yearStr = String(meta?.releaseInfo ?? meta?.year ?? "");
      const yearMatch = preferredYear && yearStr.includes(String(preferredYear)) ? 1.0 : 0;
      return { bg, rank: exactTitle + yearMatch - idx * 0.05 };
    })
    .filter((x): x is { bg: string; rank: number } => Boolean(x))
    .sort((a, b) => b.rank - a.rank);

  return dedupeUrls(ranked.map((x) => x.bg), MAX_CANDIDATE_URLS);
}

async function fetchWikidataImdbBackdrops(
  cleanQuery: string,
  language: "ar" | "en",
  signal?: AbortSignal,
): Promise<string[]> {
  const searchData = await fetchJsonWithTimeout<WikidataSearchResponse>(
    `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(cleanQuery)}&language=${language}&format=json&limit=5&origin=*`,
    signal,
  );
  const ids = (searchData?.search ?? [])
    .map((item) => item?.id?.trim() ?? "")
    .filter((id) => /^Q\d+$/.test(id));
  if (ids.length === 0) return [];

  const entitiesData = await fetchJsonWithTimeout<WikidataEntitiesResponse>(
    `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${ids.join("|")}&props=claims&format=json&origin=*`,
    signal,
  );
  const entities = entitiesData?.entities;
  if (!entities) return [];

  const urls: string[] = [];
  for (const id of ids) {
    const imdb = entities[id]?.claims?.P345?.[0]?.mainsnak?.datavalue?.value?.trim() ?? "";
    if (/^tt\d+$/i.test(imdb)) {
      urls.push(`https://images.metahub.space/background/medium/${imdb}/img`);
    }
  }
  return dedupeUrls(urls, MAX_CANDIDATE_URLS);
}

async function resolveStreamBackdrop(
  target: ParsedBackdropTarget,
  signal?: AbortSignal,
): Promise<StreamBackdropArtwork | null> {
  const hasArabic = ARABIC_CHAR_RE.test(target.cleanQuery);
  if (hasArabic) {
    const wikiAr = await fetchWikidataImdbBackdrops(target.cleanQuery, "ar", signal);
    if (signal?.aborted) return null;
    if (wikiAr.length > 0) {
      return buildArtwork(wikiAr, "wikidata-bg");
    }
  }

  if (target.isSeries) {
    const [tvHits, cinemetaBgs] = await Promise.all([
      searchTvMazeShows(target.cleanQuery, signal).catch(() => []),
      fetchCinemetaBackgrounds(target.cleanQuery, "series", target.preferredYear, signal),
    ]);
    if (signal?.aborted) return null;

    const showId = pickBestTvMazeShowId(tvHits, target.cleanQuery);
    let tvBgs: Array<{ url: string; width: number }> = [];
    if (showId !== null) {
      tvBgs = await fetchTvMazeBestBackgrounds(showId, signal);
      if (signal?.aborted) return null;
    }

    const hdTvUrls = tvBgs.filter((x) => x.width >= HD_MIN_WIDTH).map((x) => x.url);
    const otherTvUrls = tvBgs.filter((x) => x.width < HD_MIN_WIDTH).map((x) => x.url);

    if (hdTvUrls.length > 0) {
      return buildArtwork([...hdTvUrls, ...cinemetaBgs, ...otherTvUrls], "tvmaze-bg");
    }
    if (cinemetaBgs.length > 0) {
      return buildArtwork([...cinemetaBgs, ...otherTvUrls], "cinemeta-bg");
    }
    if (otherTvUrls.length > 0) {
      return buildArtwork(otherTvUrls, "tvmaze-bg");
    }
    if (showId !== null && target.season !== null && target.episode !== null) {
      const stillUrl = await fetchTvMazeEpisodeStill(
        showId,
        target.season,
        target.episode,
        signal,
      );
      if (signal?.aborted) return null;
      if (stillUrl) {
        return buildArtwork([stillUrl], "tvmaze-still");
      }
    }
    if (!hasArabic) {
      const wikiEn = await fetchWikidataImdbBackdrops(target.cleanQuery, "en", signal);
      if (signal?.aborted) return null;
      if (wikiEn.length > 0) {
        return buildArtwork(wikiEn, "wikidata-bg");
      }
    }
    return null;
  }

  // Movie: Cinemeta HD movie backdrops (up to 3 ranked) -> series backdrop -> TVMaze -> Wikidata.
  const movieBgs = await fetchCinemetaBackgrounds(
    target.cleanQuery,
    "movie",
    target.preferredYear,
    signal,
  );
  if (signal?.aborted) return null;
  if (movieBgs.length >= 2) {
    return buildArtwork(movieBgs, "cinemeta-bg");
  }

  const seriesBgs = await fetchCinemetaBackgrounds(
    target.cleanQuery,
    "series",
    target.preferredYear,
    signal,
  );
  if (signal?.aborted) return null;
  if (movieBgs.length > 0) {
    return buildArtwork([...movieBgs, ...seriesBgs], "cinemeta-bg");
  }
  if (seriesBgs.length > 0) {
    return buildArtwork(seriesBgs, "cinemeta-bg");
  }

  const tvHits = await searchTvMazeShows(target.cleanQuery, signal).catch(() => []);
  if (signal?.aborted) return null;
  const showId = pickBestTvMazeShowId(tvHits, target.cleanQuery);
  if (showId !== null) {
    const tvBgs = await fetchTvMazeBestBackgrounds(showId, signal);
    if (signal?.aborted) return null;
    if (tvBgs.length > 0) {
      return buildArtwork(
        tvBgs.map((x) => x.url),
        "tvmaze-bg",
      );
    }
  }

  if (!hasArabic) {
    const wikiEn = await fetchWikidataImdbBackdrops(target.cleanQuery, "en", signal);
    if (signal?.aborted) return null;
    if (wikiEn.length > 0) {
      return buildArtwork(wikiEn, "wikidata-bg");
    }
  }
  return null;
}

function awaitWithOptionalSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T | null> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve(null);
  return new Promise<T | null>((resolve) => {
    const onAbort = () => resolve(null);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(signal.aborted ? null : value);
      },
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve(null);
      },
    );
  });
}

/**
 * Resolves a high-quality 16:9 landscape backdrop for the stream loading curtain.
 * Supports Arabic titles via Wikidata (`P345` -> Metahub HD) and returns ranked fallback URLs
 * so 404 or portrait responses fail over automatically. Stores results only in an ephemeral
 * in-memory LRU cache (12 entries max, short TTL, zero localStorage/disk writes).
 */
export async function fetchStreamBackdrop(
  rawMediaName: string,
  signal?: AbortSignal,
): Promise<StreamBackdropArtwork | null> {
  const target = parseMediaTarget(rawMediaName);
  if (!target || signal?.aborted) return null;

  const cached = readCacheEntry(target.cacheKey);
  if (cached !== undefined) return cached;

  let promise = inFlightBackdrops.get(target.cacheKey);
  if (!promise) {
    promise = (async () => {
      try {
        const result = await resolveStreamBackdrop(target);
        writeCacheEntry(target.cacheKey, result);
        return result;
      } finally {
        inFlightBackdrops.delete(target.cacheKey);
      }
    })();
    inFlightBackdrops.set(target.cacheKey, promise);
  }

  return awaitWithOptionalSignal(promise, signal);
}
