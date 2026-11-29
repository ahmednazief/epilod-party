import { create } from "zustand";
import type { PlaylistItem } from "../lib/playlist";

export interface QueueEntry {
  id: string;
  path: string;
  fileName: string;
  addedAt: number;
}

const QUEUE_STORAGE_KEY = "ep.queue";

function readQueueStorage(): QueueEntry[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is QueueEntry =>
        Boolean(x) &&
        typeof x === "object" &&
        typeof (x as QueueEntry).id === "string" &&
        typeof (x as QueueEntry).path === "string" &&
        typeof (x as QueueEntry).fileName === "string",
    );
  } catch {
    return [];
  }
}

function writeQueueStorage(queue: QueueEntry[]): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(queue));
    }
  } catch {
    // Ignore storage write restrictions
  }
}

function readBoolStorage(key: string, fallback: boolean): boolean {
  try {
    if (typeof localStorage !== "undefined") {
      const val = localStorage.getItem(key);
      if (val === "true") return true;
      if (val === "false") return false;
    }
  } catch {
    // Ignore storage read restrictions
  }
  return fallback;
}

function writeBoolStorage(key: string, value: boolean): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value ? "true" : "false");
    }
  } catch {
    // Ignore storage write restrictions
  }
}

interface PlaylistState {
  items: PlaylistItem[];
  currentIndex: number;
  folderName: string | null;
  autoPlayNext: boolean;
  followPartyEpisode: boolean;
  queue: QueueEntry[];
  setPlaylist: (items: PlaylistItem[], activeIndex?: number, folderName?: string | null) => void;
  setCurrentIndex: (index: number) => void;
  selectByPath: (path: string) => void;
  setAutoPlayNext: (enabled: boolean) => void;
  setFollowPartyEpisode: (enabled: boolean) => void;
  clearPlaylist: () => void;
  enqueueFiles: (files: ReadonlyArray<{ path: string; fileName: string }>) => number;
  removeFromQueue: (id: string) => void;
  moveQueueItem: (id: string, dir: -1 | 1) => void;
  shiftQueue: () => QueueEntry | null;
  clearQueue: () => void;
  pruneMissingQueuePaths: (existingLowerPaths: ReadonlySet<string>) => void;
}

export const usePlaylistStore = create<PlaylistState>((set, get) => ({
  items: [],
  currentIndex: -1,
  folderName: null,
  autoPlayNext: readBoolStorage("ep.autoPlayNext", true),
  followPartyEpisode: readBoolStorage("ep.followPartyEpisode", true),
  queue: readQueueStorage(),

  setPlaylist: (items, activeIndex = 0, folderName = null) =>
    set({
      items,
      currentIndex:
        items.length === 0 ? -1 : Math.max(0, Math.min(items.length - 1, activeIndex)),
      folderName,
    }),

  setCurrentIndex: (index) =>
    set((s) => ({
      currentIndex:
        s.items.length === 0 ? -1 : Math.max(0, Math.min(s.items.length - 1, index)),
    })),

  selectByPath: (path) =>
    set((s) => {
      const idx = s.items.findIndex((it) => it.path.toLowerCase() === path.toLowerCase());
      return idx !== -1 ? { currentIndex: idx } : {};
    }),

  setAutoPlayNext: (autoPlayNext) => {
    writeBoolStorage("ep.autoPlayNext", autoPlayNext);
    set({ autoPlayNext });
  },

  setFollowPartyEpisode: (followPartyEpisode) => {
    writeBoolStorage("ep.followPartyEpisode", followPartyEpisode);
    set({ followPartyEpisode });
  },

  clearPlaylist: () =>
    set({
      items: [],
      currentIndex: -1,
      folderName: null,
    }),

  enqueueFiles: (files) => {
    let added = 0;
    set((s) => {
      const existing = new Set(s.queue.map((q) => q.path.trim().toLowerCase()));
      const next = [...s.queue];
      for (const f of files) {
        const cleanPath = f.path.trim();
        if (!cleanPath || existing.has(cleanPath.toLowerCase())) continue;
        existing.add(cleanPath.toLowerCase());
        next.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          path: cleanPath,
          fileName: f.fileName,
          addedAt: Date.now(),
        });
        added++;
      }
      if (added > 0) writeQueueStorage(next);
      return added > 0 ? { queue: next } : s;
    });
    return added;
  },

  removeFromQueue: (id) =>
    set((s) => {
      const next = s.queue.filter((q) => q.id !== id);
      if (next.length !== s.queue.length) writeQueueStorage(next);
      return { queue: next };
    }),

  moveQueueItem: (id, dir) =>
    set((s) => {
      const idx = s.queue.findIndex((q) => q.id === id);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= s.queue.length) return s;
      const next = [...s.queue];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      writeQueueStorage(next);
      return { queue: next };
    }),

  shiftQueue: () => {
    const cur = get().queue;
    if (cur.length === 0) return null;
    const [first, ...rest] = cur;
    writeQueueStorage(rest);
    set({ queue: rest });
    return first;
  },

  clearQueue: () => {
    writeQueueStorage([]);
    set({ queue: [] });
  },

  pruneMissingQueuePaths: (existingLowerPaths) =>
    set((s) => {
      const next = s.queue.filter((q) => existingLowerPaths.has(q.path.trim().toLowerCase()));
      if (next.length === s.queue.length) return s;
      writeQueueStorage(next);
      return { queue: next };
    }),
}));
