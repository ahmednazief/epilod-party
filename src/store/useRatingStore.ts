import { create } from "zustand";
import { getLocale } from "../i18n";
import { loadJson, saveJson } from "../lib/persist";
import {
  buildEpisodeRatingId,
  computeRatingSummary,
  extractDurationBucketFromRatingKey,
  isSavedRatingDurationCompatible,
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
  durationSecs?: number;
}

export interface PeerOutroHint {
  startSecs: number;
  endSecs: number;
  from: string;
  confirmed: boolean;
  updatedAt: number;
}

export interface RoomOutroHint extends PeerOutroHint {
  key: string;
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
    if (typeof rec.durationSecs === "number" && Number.isFinite(rec.durationSecs) && rec.durationSecs > 0) {
      entry.durationSecs = Math.round(rec.durationSecs);
    }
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
  latestRoomOutro: RoomOutroHint | null;
  personalByMediaId: Record<string, PersonalEpisodeRating>;
  partyByMediaId: Record<string, PartyEpisodeRatingSummary>;

  openForKey: (
    key: string,
    title: string,
    fileName?: string | null,
    durationSecs?: number | null,
    stickyAfterEnd?: boolean,
  ) => void;
  reopenForKey: (
    key: string,
    title: string,
    fileName?: string | null,
    localIdentity?: { username: string; avatarId?: string },
    durationSecs?: number | null,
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
    durationSecs?: number | null,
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
    durationSecs?: number | null,
  ) => void;
  receivePeerOutroHint: (
    key: string,
    startSecs: number,
    endSecs: number,
    from: string,
    confirmed?: boolean,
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

function resolveEffectiveDurationSecs(
  durationSecs?: number | null,
  key?: string | null,
): number | null {
  if (typeof durationSecs === "number" && Number.isFinite(durationSecs) && durationSecs >= 30) {
    return Math.round(durationSecs);
  }
  const bucket = extractDurationBucketFromRatingKey(key);
  if (bucket !== null && bucket > 0) {
    return bucket * 30;
  }
  return null;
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
  latestRoomOutro: null,
  personalByMediaId: loadPersonalRatings(),
  partyByMediaId: loadPartyRatings(),

  openForKey: (key, title, fileName, durationSecs, stickyAfterEnd) => {
    const state = get();
    if (state.dismissedKeys[key]) return;
    if (state.open && state.activeKey === key) {
      if (stickyAfterEnd && !state.manualOpen) {
        set({ manualOpen: true });
      }
      return;
    }
    const resolvedDur = resolveEffectiveDurationSecs(durationSecs, key);
    const mediaId = buildEpisodeRatingId(fileName, resolvedDur);
    set((s) => ({
      activeKey: key,
      activeTitle: title,
      activeFileName: fileName ?? null,
      open: true,
      manualOpen: Boolean(stickyAfterEnd),
      mediaIdByKey: mediaId ? { ...s.mediaIdByKey, [key]: mediaId } : s.mediaIdByKey,
    }));
  },

  reopenForKey: (key, title, fileName, localIdentity, durationSecs) => {
    const state = get();
    const resolvedDur = resolveEffectiveDurationSecs(durationSecs, key);
    const mediaId = fileName
      ? buildEpisodeRatingId(fileName, resolvedDur)
      : (state.mediaIdByKey[key] ?? null);
    const rawSavedPersonal = mediaId ? state.personalByMediaId[mediaId] : undefined;
    const rawSavedParty = mediaId ? state.partyByMediaId[mediaId] : undefined;
    const durationMatches = isSavedRatingDurationCompatible(
      rawSavedPersonal?.durationSecs,
      resolvedDur,
    );
    const savedPersonal = durationMatches ? rawSavedPersonal : undefined;
    const savedParty = durationMatches ? rawSavedParty : undefined;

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

  castLocalVote: (key, username, avatarId, score, fileName, hearted, title, durationSecs) => {
    const cleanScore = normalizeOptionalRatingScore(score);
    const voterKey = normalizeVoterKey(username);
    const now = Date.now();
    set((s) => {
      const resolvedDur = resolveEffectiveDurationSecs(durationSecs, key);
      const mediaId = fileName
        ? buildEpisodeRatingId(fileName, resolvedDur)
        : (s.mediaIdByKey[key] ?? null);
      const existing = s.votesByKey[key] ?? {};
      const nextHearted =
        hearted !== undefined
          ? Boolean(hearted)
          : (s.myHeartByKey[key] ??
            (mediaId ? Boolean(s.personalByMediaId[mediaId]?.hearted) : false));
      const isCleared = cleanScore === 0 && !nextHearted;
      const updatedVotes: Record<string, RatingVoteEntry> = { ...existing };
      if (isCleared) {
        delete updatedVotes[voterKey];
      } else {
        updatedVotes[voterKey] = {
          username: username.trim() || (getLocale() === "ar" ? "أنت" : "You"),
          avatarId,
          score: cleanScore,
          hearted: nextHearted,
          updatedAt: now,
        };
      }
      let nextPersonal = s.personalByMediaId;
      let nextParty = s.partyByMediaId;
      if (mediaId) {
        if (isCleared) {
          if (s.personalByMediaId[mediaId]) {
            nextPersonal = { ...s.personalByMediaId };
            delete nextPersonal[mediaId];
            saveJson(PERSONAL_RATINGS_STORAGE_KEY, nextPersonal);
          }
        } else {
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
          if (resolvedDur != null) mergedEntry.durationSecs = resolvedDur;
          nextPersonal = {
            ...s.personalByMediaId,
            [mediaId]: mergedEntry,
          };
          saveJson(PERSONAL_RATINGS_STORAGE_KEY, nextPersonal);
        }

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
        } else if (s.partyByMediaId[mediaId]) {
          nextParty = { ...s.partyByMediaId };
          delete nextParty[mediaId];
          saveJson(PARTY_RATINGS_STORAGE_KEY, nextParty);
        }
      }
      const nextMyScoreByKey = { ...s.myScoreByKey };
      if (cleanScore > 0) {
        nextMyScoreByKey[key] = cleanScore;
      } else {
        delete nextMyScoreByKey[key];
      }
      const nextMyHeartByKey = { ...s.myHeartByKey };
      if (isCleared) {
        delete nextMyHeartByKey[key];
      } else {
        nextMyHeartByKey[key] = nextHearted;
      }
      const nextVotesByKey = { ...s.votesByKey };
      if (Object.keys(updatedVotes).length === 0) {
        delete nextVotesByKey[key];
      } else {
        nextVotesByKey[key] = updatedVotes;
      }
      return {
        myScoreByKey: nextMyScoreByKey,
        myHeartByKey: nextMyHeartByKey,
        mediaIdByKey: mediaId ? { ...s.mediaIdByKey, [key]: mediaId } : s.mediaIdByKey,
        personalByMediaId: nextPersonal,
        partyByMediaId: nextParty,
        votesByKey: nextVotesByKey,
      };
    });
  },

  receivePeerVote: (key, username, avatarId, score, fileName, hearted = false, durationSecs) => {
    const cleanScore = normalizeOptionalRatingScore(score);
    const voterKey = normalizeVoterKey(username);
    const now = Date.now();
    set((s) => {
      const resolvedDur = resolveEffectiveDurationSecs(durationSecs, key);
      const mediaId = fileName
        ? buildEpisodeRatingId(fileName, resolvedDur)
        : (s.mediaIdByKey[key] ?? null);
      const existing = s.votesByKey[key] ?? {};
      const isCleared = cleanScore === 0 && !Boolean(hearted);
      const updatedVotes: Record<string, RatingVoteEntry> = { ...existing };
      if (isCleared) {
        delete updatedVotes[voterKey];
      } else {
        updatedVotes[voterKey] = {
          username: username.trim() || (getLocale() === "ar" ? "عضو" : "Peer"),
          avatarId,
          score: cleanScore,
          hearted: Boolean(hearted),
          updatedAt: now,
        };
      }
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
        } else if (s.partyByMediaId[mediaId]) {
          nextParty = { ...s.partyByMediaId };
          delete nextParty[mediaId];
          saveJson(PARTY_RATINGS_STORAGE_KEY, nextParty);
        }
      }
      const nextVotesByKey = { ...s.votesByKey };
      if (Object.keys(updatedVotes).length === 0) {
        delete nextVotesByKey[key];
      } else {
        nextVotesByKey[key] = updatedVotes;
      }
      return {
        mediaIdByKey: mediaId ? { ...s.mediaIdByKey, [key]: mediaId } : s.mediaIdByKey,
        partyByMediaId: nextParty,
        votesByKey: nextVotesByKey,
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

  receivePeerOutroHint: (key, startSecs, endSecs, from, confirmed = true) => {
    if (!key || !Number.isFinite(startSecs) || startSecs < 0 || startSecs > 86_400) return;
    const cleanEnd =
      Number.isFinite(endSecs) && endSecs >= 0 && endSecs <= 86_400 ? endSecs : 0;
    const cleanFrom = (from || "").trim() || (getLocale() === "ar" ? "عضو" : "Peer");
    const incoming: PeerOutroHint = {
      startSecs,
      endSecs: cleanEnd,
      from: cleanFrom,
      confirmed: Boolean(confirmed),
      updatedAt: Date.now(),
    };
    const pickBest = (existing: PeerOutroHint | undefined | null): PeerOutroHint => {
      if (!existing) return incoming;
      if (existing.from.toLowerCase() === cleanFrom.toLowerCase()) return incoming;
      if (existing.confirmed && !incoming.confirmed) return existing;
      if (
        existing.confirmed === incoming.confirmed &&
        existing.startSecs < incoming.startSecs &&
        incoming.startSecs - existing.startSecs <= 240
      ) {
        return existing;
      }
      return incoming;
    };
    set((s) => {
      const chosenForKey = pickBest(s.peerOutroByKey[key]);
      const chosenLatest =
        s.latestRoomOutro && s.latestRoomOutro.key === key
          ? pickBest(s.latestRoomOutro)
          : incoming;
      return {
        peerOutroByKey: {
          ...s.peerOutroByKey,
          [key]: chosenForKey,
        },
        latestRoomOutro: {
          ...chosenLatest,
          key,
        },
      };
    });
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
      latestRoomOutro: null,
    }),
}));
