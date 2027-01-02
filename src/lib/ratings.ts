import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isDesktop, safeInvoke } from "./bridge";
import { getLocale } from "../i18n";

export interface RatingVoteEntry {
  username: string;
  avatarId?: string;
  score: number; // 1..10
  hearted?: boolean;
  updatedAt: number;
}

export interface SyncRatingVotePayload {
  username: string;
  avatarId?: string;
  key: string;
  score: number;
  hearted?: boolean;
  via: "syncplay" | "cloud";
}

export interface SyncOutroHintPayload {
  username: string;
  key: string;
  startSecs: number;
  endSecs: number;
  via: "syncplay" | "cloud";
}

export interface RatingSummary {
  totalVotes: number;
  average: number;
  distribution: number[]; // length 10, index 0 => score 1 .. index 9 => score 10
  majorityScore: number | null;
  majorityCount: number;
  voters: RatingVoteEntry[];
}

export interface PartyEpisodeRatingSummary {
  average: number;
  totalVotes: number;
  voters: RatingVoteEntry[];
  updatedAt: number;
}

export type RatingTier = "low" | "mid" | "high" | "masterpiece";

export function normalizeRatingScore(raw: number): number {
  if (!Number.isFinite(raw)) return 1;
  const clamped = Math.max(1, Math.min(10, raw));
  return Math.round(clamped * 2) / 2;
}

export function normalizeOptionalRatingScore(raw: number): number {
  if (!Number.isFinite(raw) || raw < 0.75) return 0;
  return normalizeRatingScore(raw);
}

export function formatRatingScore(score: number): string {
  const norm = normalizeRatingScore(score);
  return Number.isInteger(norm) ? String(norm) : norm.toFixed(1);
}

export function getRatingTier(score: number): RatingTier {
  const s = Math.round(normalizeRatingScore(score));
  if (s >= 10) return "masterpiece";
  if (s >= 8) return "high";
  if (s >= 5) return "mid";
  return "low";
}

const SCORE_COLOR_STOPS: ReadonlyArray<{ score: number; rgb: [number, number, number] }> = [
  { score: 1.0, rgb: [244, 63, 94] },   // Rose Crimson
  { score: 3.5, rgb: [249, 115, 22] },  // Warm Tangerine
  { score: 5.5, rgb: [245, 158, 11] },  // Amber Gold
  { score: 7.5, rgb: [16, 185, 129] },  // Emerald Mint
  { score: 9.0, rgb: [6, 182, 212] },   // Electric Cyan
  { score: 10.0, rgb: [168, 85, 247] }, // Royal Amethyst
];

/**
 * Computes a smooth, continuous Liquid Glass color palette across 1.0..10.0
 * so every score step shifts hue naturally without hard borders.
 */
export function getRatingScorePalette(score: number): {
  top: string;
  bottom: string;
  rgb: string;
  glow: string;
  text: string;
  tintBg: string;
} {
  const s = normalizeRatingScore(score);
  let lo = SCORE_COLOR_STOPS[0];
  let hi = SCORE_COLOR_STOPS[SCORE_COLOR_STOPS.length - 1];
  for (let i = 0; i < SCORE_COLOR_STOPS.length - 1; i += 1) {
    if (s >= SCORE_COLOR_STOPS[i].score && s <= SCORE_COLOR_STOPS[i + 1].score) {
      lo = SCORE_COLOR_STOPS[i];
      hi = SCORE_COLOR_STOPS[i + 1];
      break;
    }
  }
  const span = Math.max(0.001, hi.score - lo.score);
  const t = Math.max(0, Math.min(1, (s - lo.score) / span));
  const r = Math.round(lo.rgb[0] + (hi.rgb[0] - lo.rgb[0]) * t);
  const g = Math.round(lo.rgb[1] + (hi.rgb[1] - lo.rgb[1]) * t);
  const b = Math.round(lo.rgb[2] + (hi.rgb[2] - lo.rgb[2]) * t);
  const lr = Math.min(255, Math.round(r + (255 - r) * 0.28));
  const lg = Math.min(255, Math.round(g + (255 - g) * 0.28));
  const lb = Math.min(255, Math.round(b + (255 - b) * 0.28));
  return {
    top: `rgba(${lr}, ${lg}, ${lb}, 0.60)`,
    bottom: `rgba(${r}, ${g}, ${b}, 0.46)`,
    rgb: `${r}, ${g}, ${b}`,
    glow: `rgba(${r}, ${g}, ${b}, 0.62)`,
    text: `rgb(${lr}, ${lg}, ${lb})`,
    tintBg: `rgba(${r}, ${g}, ${b}, 0.16)`,
  };
}

export function computeConsensusBadge(voters: RatingVoteEntry[]): {
  label: string;
  tone: "consensus" | "split" | "neutral";
} {
  const isAr = getLocale() === "ar";
  if (voters.length < 2) {
    return { label: isAr ? "تقييم الغرفة" : "Party Score", tone: "neutral" };
  }
  let min = 10;
  let max = 1;
  for (const v of voters) {
    if (v.score < min) min = v.score;
    if (v.score > max) max = v.score;
  }
  const spread = max - min;
  if (spread <= 1) {
    return { label: isAr ? "إجماع" : "Consensus", tone: "consensus" };
  }
  if (spread >= 4) {
    return { label: isAr ? "آراء متباينة" : "Split Opinions", tone: "split" };
  }
  return { label: isAr ? "تقييم الغرفة" : "Party Score", tone: "neutral" };
}

export const RATING_LABELS: Record<number, string> = {
  1: "Unwatchable",
  2: "Awful",
  3: "Poor",
  4: "Weak",
  5: "Mixed",
  6: "Decent",
  7: "Good",
  8: "Great",
  9: "Amazing",
  10: "Masterpiece",
};

const RATING_LABELS_AR: Record<number, string> = {
  1: "سيء جداً",
  2: "مخيب",
  3: "ضعيف",
  4: "متواضع",
  5: "متوسط",
  6: "مقبول",
  7: "جيد",
  8: "رائع",
  9: "ممتاز",
  10: "تحفة فنية",
};

export function getRatingLabel(score: number): string {
  const s = normalizeRatingScore(score);
  const base = Math.max(1, Math.min(10, Math.floor(s)));
  if (getLocale() === "ar") {
    return RATING_LABELS_AR[base] ?? "جيد جداً";
  }
  return RATING_LABELS[base] ?? "Good";
}

const GENERIC_MEDIA_STEMS: ReadonlySet<string> = new Set([
  "stream",
  "video",
  "movie",
  "film",
  "media",
  "clip",
  "file",
  "index",
  "master",
  "playlist",
  "download",
  "videoplayback",
  "untitled",
  "temp",
  "test",
  "sample",
  "watch",
  "episode",
  "ep",
  "faselhd",
  "egybest",
  "mycima",
  "wecima",
  "cimanow",
  "cima4u",
  "arabseed",
  "akwam",
  "shahed4u",
  "shahid",
  "topcinema",
  "aflam",
  "فيلم",
  "فيديو",
  "حلقة",
  "مسلسل",
]);

function isGenericStem(stem: string): boolean {
  const clean = stem.trim().toLowerCase();
  if (!clean) return true;
  if (/^\d+$/.test(clean)) return true;
  return GENERIC_MEDIA_STEMS.has(clean);
}

const RELEASE_TAG_RE =
  /\b(2160p|1080p|720p|480p|4k|uhd|hdr10?|dv|bluray|bdrip|brrip|web[-.\s]?dl|webrip|hdtv|dvdrip|remux|x264|x265|h\.?264|h\.?265|hevc|av1|10bit|8bit|aac|ac3|eac3|dts(?:-hd)?|truehd|atmos|flac|proper|repack)\b/g;

function normalizeMediaStem(fileName: string | null | undefined): string {
  const cleanName = (fileName ?? "").trim();
  if (!cleanName) return "";
  const withoutExt = cleanName.replace(/\.[^.]+$/, "").toLowerCase();
  const stripped = withoutExt
    // Strip common release/codec/resolution tags so 1080p vs 720p encodes match
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
    .replace(RELEASE_TAG_RE, " ")
    .replace(/[._-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!isGenericStem(stripped)) {
    return stripped;
  }
  // If stripping brackets collapsed a site-branded or numbered title
  // (e.g. "FaselHD [Inception] 1080p.mp4" or "videoplayback (2).mp4"),
  // keep the bracket contents so distinct movies never collide.
  const preserved = withoutExt
    .replace(/[[\]()]/g, " ")
    .replace(RELEASE_TAG_RE, " ")
    .replace(/[._-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return preserved || stripped;
}

export function isGenericRatingMediaName(fileName: string | null | undefined): boolean {
  return isGenericStem(normalizeMediaStem(fileName));
}

export function extractDurationBucketFromRatingKey(key: string | null | undefined): number | null {
  if (!key) return null;
  const match = key.match(/_(\d+)$/);
  if (!match) return null;
  const bucket = Number(match[1]);
  if (!Number.isFinite(bucket) || bucket <= 0 || !Number.isInteger(bucket)) return null;
  return bucket;
}

export function isSavedRatingDurationCompatible(
  savedDurationSecs: number | undefined,
  currentDurationSecs: number | null | undefined,
): boolean {
  if (
    typeof savedDurationSecs !== "number" ||
    !Number.isFinite(savedDurationSecs) ||
    savedDurationSecs <= 0 ||
    typeof currentDurationSecs !== "number" ||
    !Number.isFinite(currentDurationSecs) ||
    currentDurationSecs <= 0
  ) {
    return true;
  }
  const tolerance = Math.max(180, currentDurationSecs * 0.15);
  return Math.abs(savedDurationSecs - currentDurationSecs) <= tolerance;
}

/**
 * Builds a deterministic ID for persisting personal episode/movie ratings locally.
 * Normal titled media remains duration-free for backward compatibility with saved ratings;
 * generic/placeholder names (e.g. "Stream", "video.mp4") are bucketed by duration so
 * unrelated videos never collide.
 */
export function buildEpisodeRatingId(
  fileName: string | null | undefined,
  durationSecs?: number | null,
): string | null {
  const rawStem = normalizeMediaStem(fileName);
  if (!rawStem) return null;
  const epMatch = rawStem.match(/^(.+?\bs\d{1,2}e\d{1,3})\b/i);
  const stem = epMatch ? epMatch[1].trim() : rawStem;
  const slug = stem
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 34);
  let hash = 0x811c9dc5;
  for (let i = 0; i < stem.length; i += 1) {
    hash ^= stem.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const hex = (hash >>> 0).toString(36);
  if (isGenericStem(rawStem)) {
    if (typeof durationSecs === "number" && Number.isFinite(durationSecs) && durationSecs >= 30) {
      const durBucket = Math.round(durationSecs / 30);
      return `${slug || "media"}_${hex}_d${durBucket}`.slice(0, 48);
    }
    return null;
  }
  return `${slug || "media"}_${hex}`.slice(0, 48);
}

export function resolveEffectiveRatingMedia(params: {
  streamRole: "idle" | "host" | "viewer";
  activeStream: {
    hostUsername?: string | null;
    mediaName?: string | null;
    durationSecs?: number | null;
  } | null;
  selectedFileName: string | null;
  durationSecs: number;
  participants?: ReadonlyArray<{
    username: string;
    fileName?: string | null;
    fileDuration?: number | null;
  }>;
}): { fileName: string | null; durationSecs: number } {
  if (params.streamRole === "viewer") {
    const hostLower = params.activeStream?.hostUsername?.trim().toLowerCase() ?? "";
    const hostPeer = hostLower
      ? params.participants?.find((p) => p.username.trim().toLowerCase() === hostLower)
      : undefined;
    const fileName =
      params.activeStream?.mediaName?.trim() ||
      hostPeer?.fileName?.trim() ||
      params.selectedFileName?.trim() ||
      null;
    const candidates = [
      params.activeStream?.durationSecs,
      hostPeer?.fileDuration,
      params.durationSecs,
    ];
    let durationSecs = 0;
    for (const c of candidates) {
      if (typeof c === "number" && Number.isFinite(c) && c > 0) {
        durationSecs = c;
        break;
      }
    }
    return { fileName, durationSecs };
  }
  return {
    fileName: params.selectedFileName,
    durationSecs: params.durationSecs,
  };
}

/**
 * Builds a deterministic, ASCII-safe key (<= 48 chars) from the media filename
 * and rounded duration so peers watching the same episode/movie share a key.
 */
export function buildRatingKey(
  fileName: string | null | undefined,
  durationSecs: number,
): string | null {
  if (!Number.isFinite(durationSecs) || durationSecs < 30) {
    return null;
  }
  const stem = normalizeMediaStem(fileName);
  if (!stem) return null;
  const slug = stem
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 26);
  // 32-bit FNV-1a hash handles non-ASCII (e.g. Arabic) titles cleanly.
  let hash = 0x811c9dc5;
  for (let i = 0; i < stem.length; i += 1) {
    hash ^= stem.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const durBucket = Math.round(durationSecs / 30);
  const hex = (hash >>> 0).toString(36);
  const raw = `${slug || "media"}_${hex}_${durBucket}`.slice(0, 48);
  return raw;
}

/**
 * Computes average, 1..10 distribution, and majority (mode; ties favor higher score).
 */
export function computeRatingSummary(
  votes: Record<string, RatingVoteEntry>,
): RatingSummary {
  const distribution = new Array<number>(10).fill(0);
  const valid: RatingVoteEntry[] = [];
  let sum = 0;

  for (const entry of Object.values(votes)) {
    if (typeof entry.score !== "number" || !Number.isFinite(entry.score)) continue;
    if (entry.score < 0.75 || entry.score > 10.25) continue;
    const s = normalizeRatingScore(entry.score);
    valid.push({ ...entry, score: s });
    const bucket = Math.max(0, Math.min(9, Math.floor(s) - 1));
    distribution[bucket] += 1;
    sum += s;
  }

  let majorityScore: number | null = null;
  let majorityCount = 0;
  for (let i = 9; i >= 0; i -= 1) {
    if (distribution[i] > majorityCount) {
      majorityCount = distribution[i];
      majorityScore = i + 1;
    }
  }

  valid.sort((a, b) => b.score - a.score || a.username.localeCompare(b.username));

  return {
    totalVotes: valid.length,
    average: valid.length > 0 ? Math.round((sum / valid.length) * 10) / 10 : 0,
    distribution,
    majorityScore,
    majorityCount,
    voters: valid,
  };
}

export async function syncSendRatingVote(
  key: string,
  score: number,
  avatarId?: string,
  hearted = false,
): Promise<void> {
  if (!isDesktop()) return;
  await safeInvoke("sync_send_rating_vote", {
    key,
    score: normalizeOptionalRatingScore(score),
    avatarId: avatarId || null,
    hearted: Boolean(hearted),
  });
}

export async function onSyncRatingVote(
  cb: (payload: SyncRatingVotePayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return () => {};
  return listen<SyncRatingVotePayload>("sync://rating-vote", (e) => {
    if (e.payload) cb(e.payload);
  });
}

export async function syncSendOutroHint(
  key: string,
  startSecs: number,
  endSecs = 0,
): Promise<void> {
  if (!isDesktop()) return;
  if (!Number.isFinite(startSecs) || startSecs < 0 || startSecs > 86_400) return;
  const cleanEnd =
    Number.isFinite(endSecs) && endSecs >= 0 && endSecs <= 86_400 ? endSecs : 0;
  await safeInvoke("sync_send_outro_hint", {
    key,
    startSecs,
    endSecs: cleanEnd,
  });
}

export async function onSyncOutroHint(
  cb: (payload: SyncOutroHintPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return () => {};
  return listen<SyncOutroHintPayload>("sync://outro-hint", (e) => {
    if (e.payload) cb(e.payload);
  });
}
