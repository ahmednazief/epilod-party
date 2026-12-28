import { create } from "zustand";
import { getLocale } from "../i18n";
import { loadJson, saveJson } from "../lib/persist";
import {
  buildEpisodeRatingId,
  computeRatingSummary,
  normalizeOptionalRatingScore,
  normalizeRatingScore,
  type PartyEpisodeRatingSummary,
  type RatingVoteEntry,
} from "../lib/ratings";
import { parseEpisodeCode } from "../lib/playlist";

export interface PersonalEpisodeRating {
  score: number;
  hearted?: boolean;
  updatedAt: number;
  title?: string;
  fileName?: string;
  seriesTitle?: string;
  season?: number;
  episode?: number;
  mediaKind?: "movie" | "episode";
}

export interface PeerOutroHint {
  startSecs: number;
  endSecs: number;
  from: string;
  updatedAt: number;
}

export function extractRatingMetadata(
  title?: string | null,
  fileName?: string | null,
): Pick<PersonalEpisodeRating, "title" | "fileName" | "seriesTitle" | "season" | "episode" | "mediaKind"> {
  const cleanFile = (fileName ?? "").trim() || undefined;
  const cleanTitle = (title ?? "").trim() || undefined;
  const source = cleanFile || cleanTitle || "";
  if (!source) return {};
  const ep = parseEpisodeCode(source);
  if (ep) {
    const rawBase = (cleanFile || source)
      .replace(/\.[^.]+$/, "")
      .replace(/[._]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const cutMatch = rawBase.match(/^(.*?)\s*\b(?:s\d{1,2}\s*e\d{1,3}|\d{1,2}x\d{1,3}|ep?\s*\d{1,3})\b/i);
    const seriesTitle = cutMatch?.[1]?.replace(/[-–—·:]+$/, "").trim() || undefined;
    return {
      title: cleanTitle,
      fileName: cleanFile,
      seriesTitle: seriesTitle || undefined,
      season: ep.season ?? undefined,
      episode: ep.episode ?? undefined,
      mediaKind: "episode",
    };
  }
  return {
    title: cleanTitle,
    fileName: cleanFile,
    mediaKind: "movie",
  };
}

export function humanizeRatingMediaId(mediaId: string): {
  title: string;
  seriesTitle?: string;
  season?: number;
  episode?: number;
  mediaKind: "movie" | "episode";
} {
  // Strip trailing FNV-1a base36 hash suffix (e.g. "_1a2b3c")
  const stripped = mediaId.replace(/_[0-9a-z]{5,8}$/i, "").replace(/_/g, " ").trim();
  const epMatch = stripped.match(/^(.*?)\s*s(\d{1,2})e(\d{1,3})$/i);
  if (epMatch) {
    const series = epMatch[1]
      .trim()
      .replace(/\b\w/g, (c) => c.toUpperCase());
    const season = Number(epMatch[2]);
    const episode = Number(epMatch[3]);
    const badge = `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;
    return {
      title: series ? `${series} · ${badge}` : badge,
      seriesTitle: series || undefined,
      season,
      episode,
      mediaKind: "episode",
    };
  }
  const movieTitle = stripped
    ? stripped.replace(/\b\w/g, (c) => c.toUpperCase())
    : getLocale() === "ar"
      ? "بدون عنوان"
      : "Untitled";
  return {
    title: movieTitle,
    mediaKind: "movie",
  };
}

const PERSONAL_RATINGS_STORAGE_KEY = "userEpisodeRatings";
const PARTY_RATINGS_STORAGE_KEY = "partyEpisodeRatings";
const MAX_STORED_PARTY_RATINGS = 250;

function loadPersonalRatings(): Record<string, PersonalEpisodeRating> {
  const raw = loadJson<unknown>(PERSONAL_RATINGS_STORAGE_KEY, {});
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Record<string, PersonalEpisodeRating> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    const rec = v as Partial<PersonalEpisodeRating>;
    if (typeof rec.score !== "number" || !Number.isFinite(rec.score)) continue;
    const entry: PersonalEpisodeRating = {
      score: normalizeOptionalRatingScore(rec.score),
      hearted: Boolean(rec.hearted),
      updatedAt: typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt) ? rec.updatedAt : 0,
    };
    if (typeof rec.title === "string" && rec.title.trim()) entry.title = rec.title.trim();
    if (typeof rec.fileName === "string" && rec.fileName.trim()) entry.fileName = rec.fileName.trim();
    if (typeof rec.seriesTitle === "string" && rec.seriesTitle.trim()) entry.seriesTitle = rec.seriesTitle.trim();
    if (typeof rec.season === "number" && Number.isFinite(rec.season)) entry.season = rec.season;
    if (typeof rec.episode === "number" && Number.isFinite(rec.episode)) entry.episode = rec.episode;
    if (rec.mediaKind === "movie" || rec.mediaKind === "episode") entry.mediaKind = rec.mediaKind;
    out[k] = entry;
  }
  return out;
}

function loadPartyRatings(): Record<string, PartyEpisodeRatingSummary> {
  const raw = loadJson<unknown>(PARTY_RATINGS_STORAGE_KEY, {});
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, PartyEpisodeRatingSummary> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    const rec = v as Partial<PartyEpisodeRatingSummary>;
    if (!Array.isArray(rec.voters) || rec.voters.length === 0) continue;
    const voters: RatingVoteEntry[] = [];
    for (const entry of rec.voters.slice(0, 16)) {
      if (!entry || typeof entry !== "object") continue;
      const e = entry as Partial<RatingVoteEntry>;
      if (typeof e.username !== "string" || typeof e.score !== "number" || !Number.isFinite(e.score)) {
        continue;
      }
      voters.push({
        username: e.username.trim() || (getLocale() === "ar" ? "عضو" : "Peer"),
        avatarId: typeof e.avatarId === "string" ? e.avatarId : undefined,
        score: normalizeRatingScore(e.score),
        hearted: Boolean(e.hearted),
        updatedAt: typeof e.updatedAt === "number" && Number.isFinite(e.updatedAt) ? e.updatedAt : 0,
      });
    }
    if (voters.length === 0) continue;
    const summary = computeRatingSummary(
      Object.fromEntries(voters.map((v) => [v.username.trim().toLowerCase() || "guest", v])),
    );
    out[k] = {
      average: summary.average,
      totalVotes: summary.totalVotes,
      voters: summary.voters,
      updatedAt: typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt) ? rec.updatedAt : 0,
    };
  }
  return out;
}

function trimPartyRatings(
  map: Record<string, PartyEpisodeRatingSummary>,
): Record<string, PartyEpisodeRatingSummary> {
  const entries = Object.entries(map);
  if (entries.length <= MAX_STORED_PARTY_RATINGS) return map;
  entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
  return Object.fromEntries(entries.slice(0, MAX_STORED_PARTY_RATINGS));
}

interface RatingState {
  activeKey: string | null;
  activeTitle: string | null;
  activeFileName: string | null;
  open: boolean;
  manualOpen: boolean;
  dismissedKeys: Record<string, true>;
  votesByKey: Record<string, Record<string, RatingVoteEntry>>;
  myScoreByKey: Record<string, number>;
  myHeartByKey: Record<string, boolean>;
  mediaIdByKey: Record<string, string>;
  peerOutroByKey: Record<string, PeerOutroHint>;
  personalByMediaId: Record<string, PersonalEpisodeRating>;
  partyByMediaId: Record<string, PartyEpisodeRatingSummary>;

  openForKey: (key: string, title: string, fileName?: string | null) => void;
  reopenForKey: (
    key: string,
    title: string,
    fileName?: string | null,
    localIdentity?: { username: string; avatarId?: string },
  ) => void;
  close: (dismiss?: boolean) => void;
  castLocalVote: (
    key: string,
    username: string,
    avatarId: string | undefined,
    score: number,
    fileName?: string | null,
    hearted?: boolean,
    title?: string | null,
  ) => void;
  updatePersonalRating: (
    mediaId: string,
    patch: { score?: number; hearted?: boolean },
  ) => void;
  deletePersonalRating: (mediaId: string) => PersonalEpisodeRating | null;
  restorePersonalRating: (mediaId: string, entry: PersonalEpisodeRating) => void;
  receivePeerVote: (
    key: string,
    username: string,
    avatarId: string | undefined,
    score: number,
    fileName?: string | null,
    hearted?: boolean,
  ) => void;
  receivePeerOutroHint: (
    key: string,
    startSecs: number,
    endSecs: number,
    from: string,
  ) => void;
  replacePersonalRatings: (map: Record<string, PersonalEpisodeRating>) => void;
  mergePersonalRatings: (map: Record<string, PersonalEpisodeRating>) => void;
  replacePartyRatings: (map: Record<string, PartyEpisodeRatingSummary>) => void;
  mergePartyRatings: (map: Record<string, PartyEpisodeRatingSummary>) => void;
  resetSession: () => void;
}

function normalizeVoterKey(username: string): string {
  return username.trim().toLowerCase() || "guest";
}

export const useRatingStore = create<RatingState>((set, get) => ({
  activeKey: null,
  activeTitle: null,
  activeFileName: null,
  open: false,
  manualOpen: false,
  dismissedKeys: {},
  votesByKey: {},
  myScoreByKey: {},
  myHeartByKey: {},
  mediaIdByKey: {},
  peerOutroByKey: {},
  personalByMediaId: loadPersonalRatings(),
  partyByMediaId: loadPartyRatings(),

  openForKey: (key, title, fileName) => {
    const state = get();
    if (state.dismissedKeys[key]) return;
    if (state.open && state.activeKey === key) return;
    const mediaId = buildEpisodeRatingId(fileName);
    set((s) => ({
      activeKey: key,
      activeTitle: title,
      activeFileName: fileName ?? s.activeFileName,
      open: true,
      manualOpen: false,
      mediaIdByKey: mediaId ? { ...s.mediaIdByKey, [key]: mediaId } : s.mediaIdByKey,
    }));
  },

  reopenForKey: (key, title, fileName, localIdentity) => {
    const state = get();
    const mediaId = buildEpisodeRatingId(fileName) ?? state.mediaIdByKey[key] ?? null;
    const savedPersonal = mediaId ? state.personalByMediaId[mediaId] : undefined;
    const savedParty = mediaId ? state.partyByMediaId[mediaId] : undefined;

    const existingVotes = state.votesByKey[key] ?? {};
    let nextVotes = existingVotes;
    if (Object.keys(existingVotes).length === 0 && savedParty?.voters?.length) {
      nextVotes = Object.fromEntries(
        savedParty.voters.map((v) => [normalizeVoterKey(v.username), v]),
      );
    }

    let nextMyScore: number | undefined = state.myScoreByKey[key];
    let nextMyHeart = state.myHeartByKey[key];
    if (nextMyScore == null && savedPersonal) {
      nextMyScore = savedPersonal.score > 0 ? savedPersonal.score : undefined;
      nextMyHeart = Boolean(savedPersonal.hearted);
      if (localIdentity?.username) {
        const voterKey = normalizeVoterKey(localIdentity.username);
        if (!nextVotes[voterKey]) {
          nextVotes = {
            ...nextVotes,
            [voterKey]: {
              username: localIdentity.username.trim() || (getLocale() === "ar" ? "أنت" : "You"),
              avatarId: localIdentity.avatarId,
              score: savedPersonal.score,
              hearted: Boolean(savedPersonal.hearted),
              updatedAt: savedPersonal.updatedAt || Date.now(),
            },
          };
        }
      }
    }

    const nextDismissed = { ...state.dismissedKeys };
    delete nextDismissed[key];

    set((s) => ({
      activeKey: key,
      activeTitle: title,
      activeFileName: fileName ?? null,
      open: true,
      manualOpen: true,
      dismissedKeys: nextDismissed,
      mediaIdByKey: mediaId ? { ...s.mediaIdByKey, [key]: mediaId } : s.mediaIdByKey,
      myScoreByKey:
        nextMyScore != null ? { ...s.myScoreByKey, [key]: nextMyScore } : s.myScoreByKey,
      myHeartByKey:
        nextMyHeart != null ? { ...s.myHeartByKey, [key]: nextMyHeart } : s.myHeartByKey,
      votesByKey:
        Object.keys(nextVotes).length > 0
          ? { ...s.votesByKey, [key]: nextVotes }
          : s.votesByKey,
    }));
  },

  close: (dismiss = true) => {
    const { activeKey, dismissedKeys } = get();
    set({
      open: false,
      manualOpen: false,
      dismissedKeys:
        dismiss && activeKey ? { ...dismissedKeys, [activeKey]: true } : dismissedKeys,
    });
  },

  castLocalVote: (key, username, avatarId, score, fileName, hearted, title) => {
    const cleanScore = normalizeOptionalRatingScore(score);
    const voterKey = normalizeVoterKey(username);
    const now = Date.now();
    set((s) => {
      const mediaId = buildEpisodeRatingId(fileName) ?? s.mediaIdByKey[key] ?? null;
      const existing = s.votesByKey[key] ?? {};
      const nextHearted =
        hearted !== undefined
          ? Boolean(hearted)
          : (s.myHeartByKey[key] ??
            (mediaId ? Boolean(s.personalByMediaId[mediaId]?.hearted) : false));
      const updatedVotes: Record<string, RatingVoteEntry> = {
        ...existing,
        [voterKey]: {
          username: username.trim() || (getLocale() === "ar" ? "أنت" : "You"),
          avatarId,
          score: cleanScore,
          hearted: nextHearted,
          updatedAt: now,
        },
      };
      let nextPersonal = s.personalByMediaId;
      let nextParty = s.partyByMediaId;
      if (mediaId) {
        const prevMeta = s.personalByMediaId[mediaId];
        const extracted = extractRatingMetadata(title ?? s.activeTitle, fileName ?? s.activeFileName);
        const mergedEntry: PersonalEpisodeRating = {
          ...prevMeta,
          score: cleanScore,
          hearted: nextHearted,
          updatedAt: now,
        };
        if (extracted.title) mergedEntry.title = extracted.title;
        if (extracted.fileName) mergedEntry.fileName = extracted.fileName;
        if (extracted.seriesTitle) mergedEntry.seriesTitle = extracted.seriesTitle;
        if (extracted.season != null) mergedEntry.season = extracted.season;
        if (extracted.episode != null) mergedEntry.episode = extracted.episode;
        if (extracted.mediaKind) mergedEntry.mediaKind = extracted.mediaKind;
        nextPersonal = {
          ...s.personalByMediaId,
          [mediaId]: mergedEntry,
        };
        saveJson(PERSONAL_RATINGS_STORAGE_KEY, nextPersonal);

        const summary = computeRatingSummary(updatedVotes);
        if (summary.totalVotes > 0) {
          nextParty = trimPartyRatings({
            ...s.partyByMediaId,
            [mediaId]: {
              average: summary.average,
              totalVotes: summary.totalVotes,
              voters: summary.voters.slice(0, 16),
              updatedAt: now,
            },
          });
          saveJson(PARTY_RATINGS_STORAGE_KEY, nextParty);
        }
      }
      const nextMyScoreByKey = { ...s.myScoreByKey };
      if (cleanScore > 0) {
        nextMyScoreByKey[key] = cleanScore;
      } else {
        delete nextMyScoreByKey[key];
      }
      return {
        myScoreByKey: nextMyScoreByKey,
        myHeartByKey: { ...s.myHeartByKey, [key]: nextHearted },
        mediaIdByKey: mediaId ? { ...s.mediaIdByKey, [key]: mediaId } : s.mediaIdByKey,
        personalByMediaId: nextPersonal,
        partyByMediaId: nextParty,
        votesByKey: {
          ...s.votesByKey,
          [key]: updatedVotes,
        },
      };
    });
  },

  receivePeerVote: (key, username, avatarId, score, fileName, hearted = false) => {
    const cleanScore = normalizeOptionalRatingScore(score);
    const voterKey = normalizeVoterKey(username);
    const now = Date.now();
    set((s) => {
      const mediaId = buildEpisodeRatingId(fileName) ?? s.mediaIdByKey[key] ?? null;
      const existing = s.votesByKey[key] ?? {};
      const updatedVotes: Record<string, RatingVoteEntry> = {
        ...existing,
        [voterKey]: {
          username: username.trim() || (getLocale() === "ar" ? "عضو" : "Peer"),
          avatarId,
          score: cleanScore,
          hearted: Boolean(hearted),
          updatedAt: now,
        },
      };
      let nextParty = s.partyByMediaId;
      if (mediaId) {
        const summary = computeRatingSummary(updatedVotes);
        if (summary.totalVotes > 0) {
          nextParty = trimPartyRatings({
            ...s.partyByMediaId,
            [mediaId]: {
              average: summary.average,
              totalVotes: summary.totalVotes,
              voters: summary.voters.slice(0, 16),
              updatedAt: now,
            },
          });
          saveJson(PARTY_RATINGS_STORAGE_KEY, nextParty);
        }
      }
      return {
        mediaIdByKey: mediaId ? { ...s.mediaIdByKey, [key]: mediaId } : s.mediaIdByKey,
        partyByMediaId: nextParty,
        votesByKey: {
          ...s.votesByKey,
          [key]: updatedVotes,
        },
      };
    });
  },

  updatePersonalRating: (mediaId, patch) => {
    set((s) => {
      const existing = s.personalByMediaId[mediaId];
      if (!existing) return s;
      const nextEntry: PersonalEpisodeRating = {
        ...existing,
        score:
          patch.score !== undefined
            ? normalizeOptionalRatingScore(patch.score)
            : existing.score,
        hearted: patch.hearted !== undefined ? Boolean(patch.hearted) : existing.hearted,
        updatedAt: Date.now(),
      };
      const nextPersonal = { ...s.personalByMediaId, [mediaId]: nextEntry };
      saveJson(PERSONAL_RATINGS_STORAGE_KEY, nextPersonal);
      return { personalByMediaId: nextPersonal };
    });
  },

  deletePersonalRating: (mediaId) => {
    const existing = get().personalByMediaId[mediaId] ?? null;
    if (!existing) return null;
    set((s) => {
      const nextPersonal = { ...s.personalByMediaId };
      delete nextPersonal[mediaId];
      saveJson(PERSONAL_RATINGS_STORAGE_KEY, nextPersonal);
      return { personalByMediaId: nextPersonal };
    });
    return existing;
  },

  restorePersonalRating: (mediaId, entry) => {
    set((s) => {
      const nextPersonal = { ...s.personalByMediaId, [mediaId]: entry };
      saveJson(PERSONAL_RATINGS_STORAGE_KEY, nextPersonal);
      return { personalByMediaId: nextPersonal };
    });
  },

  receivePeerOutroHint: (key, startSecs, endSecs, from) => {
    if (!key || !Number.isFinite(startSecs) || startSecs < 0 || startSecs > 86_400) return;
    const cleanEnd =
      Number.isFinite(endSecs) && endSecs >= 0 && endSecs <= 86_400 ? endSecs : 0;
    const cleanFrom = (from || "").trim() || (getLocale() === "ar" ? "عضو" : "Peer");
    set((s) => ({
      peerOutroByKey: {
        ...s.peerOutroByKey,
        [key]: {
          startSecs,
          endSecs: cleanEnd,
          from: cleanFrom,
          updatedAt: Date.now(),
        },
      },
    }));
  },

  replacePersonalRatings: (map) => {
    saveJson(PERSONAL_RATINGS_STORAGE_KEY, map);
    set({ personalByMediaId: map });
  },

  mergePersonalRatings: (map) => {
    set((s) => {
      const merged = { ...s.personalByMediaId };
      for (const [k, incoming] of Object.entries(map)) {
        const existing = merged[k];
        if (!existing || (incoming.updatedAt || 0) >= (existing.updatedAt || 0)) {
          merged[k] = incoming;
        }
      }
      saveJson(PERSONAL_RATINGS_STORAGE_KEY, merged);
      return { personalByMediaId: merged };
    });
  },

  replacePartyRatings: (map) => {
    const trimmed = trimPartyRatings(map);
    saveJson(PARTY_RATINGS_STORAGE_KEY, trimmed);
    set({ partyByMediaId: trimmed });
  },

  mergePartyRatings: (map) => {
    set((s) => {
      const merged = { ...s.partyByMediaId };
      for (const [k, incoming] of Object.entries(map)) {
        const existing = merged[k];
        if (!existing || (incoming.updatedAt || 0) >= (existing.updatedAt || 0)) {
          merged[k] = incoming;
        }
      }
      const trimmed = trimPartyRatings(merged);
      saveJson(PARTY_RATINGS_STORAGE_KEY, trimmed);
      return { partyByMediaId: trimmed };
    });
  },

  resetSession: () =>
    set({
      activeKey: null,
      activeTitle: null,
      activeFileName: null,
      open: false,
      manualOpen: false,
      dismissedKeys: {},
      votesByKey: {},
      myScoreByKey: {},
      myHeartByKey: {},
      mediaIdByKey: {},
      peerOutroByKey: {},
    }),
}));
