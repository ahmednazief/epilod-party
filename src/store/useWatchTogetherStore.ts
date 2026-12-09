import { create } from "zustand";
import {
  WATCH_TOGETHER_STORAGE_KEY,
  reconcileWatchTogetherStats,
  recordCoWatchTick,
  sanitizeWatchTogetherMap,
  type WatchTogetherCardPayload,
  type WatchTogetherRecord,
} from "../lib/watchTogether";

function readInitialWatchTogether(): Record<string, WatchTogetherRecord> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(WATCH_TOGETHER_STORAGE_KEY);
    if (!raw) return {};
    return sanitizeWatchTogetherMap(JSON.parse(raw));
  } catch {
    return {};
  }
}

function writeWatchTogetherStorage(byWatcherId: Record<string, WatchTogetherRecord>): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(WATCH_TOGETHER_STORAGE_KEY, JSON.stringify(byWatcherId));
  } catch {
    // ignore storage quota errors
  }
}

interface WatchTogetherState {
  byWatcherId: Record<string, WatchTogetherRecord>;
  recordTick: (params: {
    localWatcherId: string | null | undefined;
    peerWatcherIds: readonly string[];
    deltaSecs: number;
    roomCode: string;
    titleKey: string;
    nowMs?: number;
    friendIds?: ReadonlySet<string>;
  }) => void;
  reconcileFromPeerCard: (peerWatcherId: string, card: WatchTogetherCardPayload) => void;
  hydrateFromStorage: () => void;
}

export const useWatchTogetherStore = create<WatchTogetherState>((set, get) => ({
  byWatcherId: readInitialWatchTogether(),

  recordTick: ({
    localWatcherId,
    peerWatcherIds,
    deltaSecs,
    roomCode,
    titleKey,
    nowMs = Date.now(),
    friendIds,
  }) => {
    const prev = get().byWatcherId;
    const next = recordCoWatchTick({
      map: prev,
      localWatcherId,
      peerWatcherIds,
      deltaSecs,
      roomCode,
      titleKey,
      nowMs,
      friendIds,
    });
    if (next === prev) return;
    writeWatchTogetherStorage(next);
    set({ byWatcherId: next });
  },

  reconcileFromPeerCard: (peerWatcherId, card) => {
    const prev = get().byWatcherId;
    const next = reconcileWatchTogetherStats(prev, peerWatcherId, card);
    if (next === prev) return;
    writeWatchTogetherStorage(next);
    set({ byWatcherId: next });
  },

  hydrateFromStorage: () => {
    set({ byWatcherId: readInitialWatchTogether() });
  },
}));
