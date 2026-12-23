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

const WATCH_TOGETHER_PERSIST_INTERVAL_MS = 30_000;
let lastPersistAtMs = 0;
let pendingPersistTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPersistData: Record<string, WatchTogetherRecord> | null = null;
let unloadHookAttached = false;

function writeWatchTogetherStorage(byWatcherId: Record<string, WatchTogetherRecord>): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(WATCH_TOGETHER_STORAGE_KEY, JSON.stringify(byWatcherId));
    lastPersistAtMs = Date.now();
  } catch {
    // ignore storage quota errors
  }
}

function flushPendingWatchTogether(): void {
  if (pendingPersistTimer !== null) {
    clearTimeout(pendingPersistTimer);
    pendingPersistTimer = null;
  }
  if (pendingPersistData !== null) {
    const snap = pendingPersistData;
    pendingPersistData = null;
    writeWatchTogetherStorage(snap);
  }
}

function scheduleWatchTogetherPersist(byWatcherId: Record<string, WatchTogetherRecord>): void {
  if (typeof window !== "undefined" && !unloadHookAttached) {
    unloadHookAttached = true;
    window.addEventListener("pagehide", flushPendingWatchTogether);
    window.addEventListener("beforeunload", flushPendingWatchTogether);
  }
  pendingPersistData = byWatcherId;
  const elapsed = Date.now() - lastPersistAtMs;
  if (lastPersistAtMs === 0 || elapsed >= WATCH_TOGETHER_PERSIST_INTERVAL_MS) {
    flushPendingWatchTogether();
    return;
  }
  if (pendingPersistTimer === null) {
    pendingPersistTimer = setTimeout(
      flushPendingWatchTogether,
      WATCH_TOGETHER_PERSIST_INTERVAL_MS - elapsed,
    );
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
    scheduleWatchTogetherPersist(next);
    set({ byWatcherId: next });
  },

  reconcileFromPeerCard: (peerWatcherId, card) => {
    const prev = get().byWatcherId;
    const next = reconcileWatchTogetherStats(prev, peerWatcherId, card);
    if (next === prev) return;
    scheduleWatchTogetherPersist(next);
    set({ byWatcherId: next });
  },

  hydrateFromStorage: () => {
    set({ byWatcherId: readInitialWatchTogether() });
  },
}));
