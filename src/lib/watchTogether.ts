export const WATCH_TOGETHER_STORAGE_KEY = "ep.watchTogether.v1";
export const MAX_WATCH_TOGETHER_ENTRIES = 250;
export const MAX_RECENT_TITLES = 64;
export const MAX_TICK_DELTA_SECS = 10;
export const SESSION_GAP_MS = 30 * 60 * 1000;
export const MAX_PLAUSIBLE_WATCH_SECONDS = 50_000 * 3600;

const WATCHER_ID_RE = /^w_[0-9a-f]{24}$/i;

export interface WatchTogetherRecord {
  watcherId: string;
  totalSeconds: number;
  sessionsCount: number;
  currentSessionSeconds: number;
  longestSessionSeconds: number;
  recentTitleKeys: string[];
  firstWatchedAt: number;
  lastWatchedAt: number;
  lastTickAt: number;
  lastRoomCode: string;
}

export interface WatchTogetherCardPayload {
  totalSeconds: number;
  sessionsCount: number;
  titlesCount: number;
  longestSessionSeconds: number;
  milestoneLabel: string;
}

export interface WatchTogetherMilestone {
  label: string;
  minSeconds: number;
}

const MILESTONES: readonly WatchTogetherMilestone[] = [
  { label: "Legendary Co-Watchers", minSeconds: 100 * 3600 },
  { label: "Cinema Soulmates", minSeconds: 40 * 3600 },
  { label: "Midnight Crew", minSeconds: 15 * 3600 },
  { label: "Binge Buddies", minSeconds: 5 * 3600 },
  { label: "Cozy Duo", minSeconds: 3600 },
  { label: "First Spark", minSeconds: 0 },
];

export function isValidCoWatcherId(id: string | null | undefined): id is string {
  return typeof id === "string" && WATCHER_ID_RE.test(id.trim());
}

const MILESTONES_AR: Record<string, string> = {
  "Legendary Co-Watchers": "أساطير السهرات",
  "Cinema Soulmates": "رفقاء السينما",
  "Midnight Crew": "عشاق سهرات الليل",
  "Binge Buddies": "رفقاء السهرات",
  "Cozy Duo": "ثنائي المشاهدة",
  "First Spark": "أول سهرة",
};

export function getWatchTogetherMilestone(totalSeconds: number): WatchTogetherMilestone {
  const safeSecs = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  const isAr = typeof document !== "undefined" && document.documentElement?.lang === "ar";
  for (const tier of MILESTONES) {
    if (safeSecs >= tier.minSeconds) {
      return isAr ? { ...tier, label: MILESTONES_AR[tier.label] ?? tier.label } : tier;
    }
  }
  const fallback = MILESTONES[MILESTONES.length - 1];
  return isAr ? { ...fallback, label: MILESTONES_AR[fallback.label] ?? fallback.label } : fallback;
}

export function formatWatchTogetherDuration(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  if (safe < 60) return `${safe}s`;
  const totalMinutes = Math.floor(safe / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

export function clampWatchDeltaSeconds(
  rawDeltaMs: number,
  maxDeltaSecs = MAX_TICK_DELTA_SECS,
): number {
  if (!Number.isFinite(rawDeltaMs) || rawDeltaMs <= 0) return 0;
  const secs = Math.round(rawDeltaMs / 1000);
  if (secs <= 0) return 0;
  return Math.min(maxDeltaSecs, secs);
}

export function sanitizeWatchTogetherCardPayload(
  raw: unknown,
): WatchTogetherCardPayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawTotal = Number(obj.totalSeconds);
  if (!Number.isFinite(rawTotal) || rawTotal < 0) return null;
  const totalSeconds = Math.min(MAX_PLAUSIBLE_WATCH_SECONDS, Math.floor(rawTotal));
  const sessionsCount = Math.max(
    1,
    Math.min(100_000, Math.floor(Number(obj.sessionsCount) || 1)),
  );
  const titlesCount = Math.max(
    1,
    Math.min(100_000, Math.floor(Number(obj.titlesCount) || 1)),
  );
  const longestSessionSeconds = Math.max(
    0,
    Math.min(totalSeconds, Math.floor(Number(obj.longestSessionSeconds) || 0)),
  );
  const milestoneLabel =
    typeof obj.milestoneLabel === "string" && obj.milestoneLabel.trim().length > 0
      ? obj.milestoneLabel.trim().slice(0, 40)
      : getWatchTogetherMilestone(totalSeconds).label;

  return {
    totalSeconds,
    sessionsCount,
    titlesCount,
    longestSessionSeconds,
    milestoneLabel,
  };
}

export function buildWatchTogetherCardPayload(
  record: WatchTogetherRecord,
): WatchTogetherCardPayload {
  const totalSeconds = Math.max(0, Math.floor(record.totalSeconds));
  return {
    totalSeconds,
    sessionsCount: Math.max(1, record.sessionsCount),
    titlesCount: Math.max(1, record.recentTitleKeys.length),
    longestSessionSeconds: Math.max(0, Math.min(totalSeconds, record.longestSessionSeconds)),
    milestoneLabel: getWatchTogetherMilestone(totalSeconds).label,
  };
}

export function sanitizeWatchTogetherMap(
  raw: unknown,
): Record<string, WatchTogetherRecord> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, WatchTogetherRecord> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const cleanId = k.trim().toLowerCase();
    if (!isValidCoWatcherId(cleanId) || !v || typeof v !== "object") continue;
    const obj = v as Partial<WatchTogetherRecord>;
    const totalSeconds = Math.max(
      0,
      Math.min(MAX_PLAUSIBLE_WATCH_SECONDS, Math.floor(Number(obj.totalSeconds) || 0)),
    );
    const sessionsCount = Math.max(1, Math.min(100_000, Math.floor(Number(obj.sessionsCount) || 1)));
    const currentSessionSeconds = Math.max(
      0,
      Math.min(totalSeconds, Math.floor(Number(obj.currentSessionSeconds) || 0)),
    );
    const longestSessionSeconds = Math.max(
      currentSessionSeconds,
      Math.min(totalSeconds, Math.floor(Number(obj.longestSessionSeconds) || 0)),
    );
    const recentTitleKeys = Array.isArray(obj.recentTitleKeys)
      ? Array.from(
          new Set(
            obj.recentTitleKeys
              .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
              .map((t) => t.trim().toLowerCase().slice(0, 96)),
          ),
        ).slice(-MAX_RECENT_TITLES)
      : [];
    const nowMs = Date.now();
    const firstWatchedAt =
      Number.isFinite(obj.firstWatchedAt) && Number(obj.firstWatchedAt) > 0
        ? Number(obj.firstWatchedAt)
        : nowMs;
    const lastWatchedAt =
      Number.isFinite(obj.lastWatchedAt) && Number(obj.lastWatchedAt) >= firstWatchedAt
        ? Number(obj.lastWatchedAt)
        : firstWatchedAt;
    const lastTickAt =
      Number.isFinite(obj.lastTickAt) && Number(obj.lastTickAt) > 0
        ? Number(obj.lastTickAt)
        : lastWatchedAt;

    out[cleanId] = {
      watcherId: cleanId,
      totalSeconds,
      sessionsCount,
      currentSessionSeconds,
      longestSessionSeconds,
      recentTitleKeys,
      firstWatchedAt,
      lastWatchedAt,
      lastTickAt,
      lastRoomCode: typeof obj.lastRoomCode === "string" ? obj.lastRoomCode.trim().slice(0, 64) : "",
    };
  }
  return out;
}

export function pruneWatchTogetherEntries(
  map: Record<string, WatchTogetherRecord>,
  friendIds: ReadonlySet<string>,
  maxEntries = MAX_WATCH_TOGETHER_ENTRIES,
): Record<string, WatchTogetherRecord> {
  const entries = Object.values(map);
  if (entries.length <= maxEntries) return map;

  // Keep all friends first, then sort non-friends by significance (totalSeconds + recency)
  const friends: WatchTogetherRecord[] = [];
  const nonFriends: WatchTogetherRecord[] = [];
  for (const entry of entries) {
    if (friendIds.has(entry.watcherId)) {
      friends.push(entry);
    } else {
      nonFriends.push(entry);
    }
  }

  nonFriends.sort((a, b) => {
    if (b.totalSeconds !== a.totalSeconds) return b.totalSeconds - a.totalSeconds;
    return b.lastWatchedAt - a.lastWatchedAt;
  });

  const keepNonFriends = Math.max(0, maxEntries - friends.length);
  const kept = [...friends, ...nonFriends.slice(0, keepNonFriends)];
  const next: Record<string, WatchTogetherRecord> = {};
  for (const item of kept) {
    next[item.watcherId] = item;
  }
  return next;
}

export interface RecordCoWatchTickInput {
  map: Record<string, WatchTogetherRecord>;
  localWatcherId: string | null | undefined;
  peerWatcherIds: readonly string[];
  deltaSecs: number;
  roomCode: string;
  titleKey: string;
  nowMs: number;
  friendIds?: ReadonlySet<string>;
}

export function recordCoWatchTick(
  input: RecordCoWatchTickInput,
): Record<string, WatchTogetherRecord> {
  const delta = Math.max(0, Math.min(MAX_TICK_DELTA_SECS, Math.floor(input.deltaSecs)));
  if (delta <= 0) return input.map;

  const selfId = input.localWatcherId?.trim().toLowerCase() ?? "";
  const cleanRoom = input.roomCode.trim().slice(0, 64);
  const cleanTitle = input.titleKey.trim().toLowerCase().slice(0, 96);

  const uniquePeers = Array.from(
    new Set(
      input.peerWatcherIds
        .map((id) => id.trim().toLowerCase())
        .filter((id) => isValidCoWatcherId(id) && id !== selfId),
    ),
  );
  if (uniquePeers.length === 0) return input.map;

  const next = { ...input.map };
  for (const peerId of uniquePeers) {
    const prev = next[peerId];
    if (!prev) {
      next[peerId] = {
        watcherId: peerId,
        totalSeconds: delta,
        sessionsCount: 1,
        currentSessionSeconds: delta,
        longestSessionSeconds: delta,
        recentTitleKeys: cleanTitle ? [cleanTitle] : [],
        firstWatchedAt: input.nowMs,
        lastWatchedAt: input.nowMs,
        lastTickAt: input.nowMs,
        lastRoomCode: cleanRoom,
      };
      continue;
    }

    const isNewSession =
      input.nowMs - prev.lastTickAt >= SESSION_GAP_MS ||
      (cleanRoom !== "" && prev.lastRoomCode !== "" && prev.lastRoomCode !== cleanRoom);

    const nextSessionSeconds = isNewSession ? delta : prev.currentSessionSeconds + delta;
    const nextTitles =
      cleanTitle && !prev.recentTitleKeys.includes(cleanTitle)
        ? [...prev.recentTitleKeys, cleanTitle].slice(-MAX_RECENT_TITLES)
        : prev.recentTitleKeys;

    next[peerId] = {
      ...prev,
      totalSeconds: Math.min(MAX_PLAUSIBLE_WATCH_SECONDS, prev.totalSeconds + delta),
      sessionsCount: isNewSession ? prev.sessionsCount + 1 : prev.sessionsCount,
      currentSessionSeconds: nextSessionSeconds,
      longestSessionSeconds: Math.max(prev.longestSessionSeconds, nextSessionSeconds),
      recentTitleKeys: nextTitles,
      lastWatchedAt: input.nowMs,
      lastTickAt: input.nowMs,
      lastRoomCode: cleanRoom || prev.lastRoomCode,
    };
  }

  return pruneWatchTogetherEntries(next, input.friendIds ?? new Set());
}

/**
 * Safely reconciles local watch-together stats with a card received from a peer,
 * adopting higher verified peer totals (e.g., after a fresh Windows install) within bounds.
 */
export function reconcileWatchTogetherStats(
  map: Record<string, WatchTogetherRecord>,
  peerWatcherId: string,
  card: WatchTogetherCardPayload,
  nowMs = Date.now(),
): Record<string, WatchTogetherRecord> {
  const cleanId = peerWatcherId.trim().toLowerCase();
  if (!isValidCoWatcherId(cleanId)) return map;
  const safeCard = sanitizeWatchTogetherCardPayload(card);
  if (!safeCard || safeCard.totalSeconds <= 0) return map;

  const prev = map[cleanId];
  if (!prev) {
    return {
      ...map,
      [cleanId]: {
        watcherId: cleanId,
        totalSeconds: safeCard.totalSeconds,
        sessionsCount: safeCard.sessionsCount,
        currentSessionSeconds: 0,
        longestSessionSeconds: safeCard.longestSessionSeconds,
        recentTitleKeys: [],
        firstWatchedAt: nowMs,
        lastWatchedAt: nowMs,
        lastTickAt: nowMs,
        lastRoomCode: "",
      },
    };
  }

  if (
    safeCard.totalSeconds <= prev.totalSeconds &&
    safeCard.sessionsCount <= prev.sessionsCount &&
    safeCard.longestSessionSeconds <= prev.longestSessionSeconds
  ) {
    return map;
  }

  return {
    ...map,
    [cleanId]: {
      ...prev,
      totalSeconds: Math.max(prev.totalSeconds, safeCard.totalSeconds),
      sessionsCount: Math.max(prev.sessionsCount, safeCard.sessionsCount),
      longestSessionSeconds: Math.max(
        prev.longestSessionSeconds,
        safeCard.longestSessionSeconds,
      ),
    },
  };
}

export interface WatchedTogetherSuggestionCandidate {
  watcherId: string;
  username: string;
  inviteCap?: string;
  lastSeenAt: number;
}

/**
 * Filters recent co-watchers for the "Watched together" Add-friend suggestions list,
 * excluding existing friends, blocked users, and incoming friend requests by both ID and username,
 * and deduplicating by username (keeping the most recently seen entry).
 */
export function filterWatchedTogetherSuggestions<T extends WatchedTogetherSuggestionCandidate>(input: {
  recentWatchers: readonly T[];
  friends: ReadonlyArray<{ watcherId: string; username: string }>;
  blockedUsers: ReadonlyArray<{ watcherId: string; username: string }>;
  incomingRequests: ReadonlyArray<{ fromWatcherId: string; fromUsername: string }>;
  limit?: number;
}): T[] {
  const friendIds = new Set(input.friends.map((f) => f.watcherId.trim().toLowerCase()));
  const friendNames = new Set(
    input.friends.map((f) => f.username.trim().toLowerCase()).filter(Boolean),
  );
  const blockedIds = new Set(input.blockedUsers.map((b) => b.watcherId.trim().toLowerCase()));
  const blockedNames = new Set(
    input.blockedUsers.map((b) => b.username.trim().toLowerCase()).filter(Boolean),
  );
  const reqIds = new Set(input.incomingRequests.map((r) => r.fromWatcherId.trim().toLowerCase()));
  const reqNames = new Set(
    input.incomingRequests.map((r) => r.fromUsername.trim().toLowerCase()).filter(Boolean),
  );

  const byName = new Map<string, T>();
  for (const w of input.recentWatchers) {
    const cleanId = w.watcherId.trim().toLowerCase();
    const nameKey = w.username.trim().toLowerCase();
    if (
      !cleanId ||
      !w.inviteCap ||
      friendIds.has(cleanId) ||
      (nameKey && friendNames.has(nameKey)) ||
      blockedIds.has(cleanId) ||
      (nameKey && blockedNames.has(nameKey)) ||
      reqIds.has(cleanId) ||
      (nameKey && reqNames.has(nameKey))
    ) {
      continue;
    }
    const key = nameKey || cleanId;
    const prev = byName.get(key);
    if (!prev || w.lastSeenAt > prev.lastSeenAt) {
      byName.set(key, w);
    }
  }

  return Array.from(byName.values())
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    .slice(0, input.limit ?? 4);
}
