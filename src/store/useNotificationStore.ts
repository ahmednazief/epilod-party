import { create } from "zustand";
import { shouldShowInAppBanner } from "../lib/notificationPrefs";
import { playSoundCue } from "../lib/soundEffects";
import { useNotificationPrefsStore } from "./useNotificationPrefsStore";
import { usePlayerStore } from "./usePlayerStore";

export type NotificationKind = "info" | "success" | "warn" | "error";

export interface NotificationAction {
  label: string;
  onClick: () => void;
}

export interface NotificationItem {
  id: number;
  kind: NotificationKind;
  message: string;
  tag?: string;
  action?: NotificationAction;
  peerUsername?: string;
}

interface NotificationState {
  items: NotificationItem[];
  push: (
    kind: NotificationKind,
    message: string,
    ttlMs?: number,
    tag?: string,
    action?: NotificationAction,
    peerUsername?: string,
  ) => number;
  dismiss: (id: number) => void;
  pauseAutoDismiss: (id: number) => void;
  resumeAutoDismiss: (id: number) => void;
  dismissByTag: (tag: string) => void;
  dismissByTagPrefix: (prefix: string) => void;
  clearAll: () => void;
}

let nextId = 1;
let lastErrorToneAtMs = 0;
let lastDedupedPush: { key: string; atMs: number; id: number } | null = null;
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const timerMeta = new Map<number, { remainingMs: number; startedAt: number }>();

function sanitizeNotificationMessage(raw: string): string {
  const cleaned = String(raw ?? "")
    .replace(/^(?:Error|Invoke error|Uncaught Error|IPC error):\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) {
    return typeof document !== "undefined" && document.documentElement?.lang === "ar"
      ? "حدث خطأ غير متوقع."
      : "Something went wrong.";
  }
  return cleaned.length > 140 ? `${cleaned.slice(0, 137)}…` : cleaned;
}

function clearTimer(id: number): void {
  const handle = timers.get(id);
  if (handle) {
    clearTimeout(handle);
    timers.delete(id);
  }
}

export const useNotificationStore = create<NotificationState>((set, get) => {
  const dismissMatching = (predicate: (item: NotificationItem) => boolean) => {
    const items = get().items;
    const matchingIds = items.filter(predicate).map((item) => item.id);
    if (matchingIds.length === 0) return;
    for (const id of matchingIds) {
      clearTimer(id);
    }
    const idSet = new Set(matchingIds);
    set((state) => ({
      items: state.items.filter((item) => !idSet.has(item.id)),
    }));
  };

  return {
    items: [],
    push: (kind, rawMessage, ttlMs, tag, action, peerUsername) => {
      if (!shouldShowInAppBanner(useNotificationPrefsStore.getState().prefs, kind, tag)) {
        return 0;
      }
      const message = sanitizeNotificationMessage(rawMessage);
      const effectiveTtlMs =
        ttlMs ?? (kind === "warn" || kind === "error" ? 5000 : 3400);
      const nowMs = Date.now();
      const dedupKey = tag ? `tag:${tag}` : `${kind}:${message}`;
      const existing = get().items.find(
        (item) => (tag ? item.tag === tag : item.kind === kind && item.message === message),
      );
      if (
        !existing &&
        lastDedupedPush &&
        lastDedupedPush.key === dedupKey &&
        nowMs - lastDedupedPush.atMs < 1200
      ) {
        return lastDedupedPush.id;
      }
      const id = existing ? existing.id : nextId++;
      lastDedupedPush = { key: dedupKey, atMs: nowMs, id };
      if (existing) {
        clearTimer(id);
        set((state) => ({
          items: state.items.map((item) =>
            item.id === id ? { id, kind, message, tag, action, peerUsername } : item,
          ),
        }));
      } else {
        set((state) => {
          const prev = state.items;
          if (prev.length < 2) {
            return { items: [...prev, { id, kind, message, tag, action, peerUsername }] };
          }
          // Preserve an active error banner over low-priority info/success if strip is full
          if (kind !== "error" && prev[0].kind === "error" && prev[1].kind !== "error") {
            return { items: [prev[0], { id, kind, message, tag, action, peerUsername }] };
          }
          return { items: [...prev.slice(-1), { id, kind, message, tag, action, peerUsername }] };
        });
      }
      if (kind === "error") {
        if (nowMs - lastErrorToneAtMs >= 1500) {
          lastErrorToneAtMs = nowMs;
          const player = usePlayerStore.getState();
          playSoundCue("errorTone", { moviePlaying: player.loaded && !player.paused });
        }
      }
      if (effectiveTtlMs > 0) {
        timerMeta.set(id, { remainingMs: effectiveTtlMs, startedAt: Date.now() });
        const handle = setTimeout(() => {
          timers.delete(id);
          timerMeta.delete(id);
          set((state) => ({
            items: state.items.filter((item) => item.id !== id),
          }));
        }, effectiveTtlMs);
        timers.set(id, handle);
      } else {
        timerMeta.delete(id);
      }
      return id;
    },
    dismiss: (id) => {
      clearTimer(id);
      timerMeta.delete(id);
      set((state) => ({
        items: state.items.filter((item) => item.id !== id),
      }));
    },
    pauseAutoDismiss: (id) => {
      const handle = timers.get(id);
      if (handle === undefined) return;
      clearTimeout(handle);
      timers.delete(id);
      const meta = timerMeta.get(id);
      if (meta) {
        const elapsed = Date.now() - meta.startedAt;
        meta.remainingMs = Math.max(900, meta.remainingMs - elapsed);
      }
    },
    resumeAutoDismiss: (id) => {
      if (timers.has(id)) return;
      const meta = timerMeta.get(id);
      if (!meta || meta.remainingMs <= 0) return;
      meta.startedAt = Date.now();
      const handle = setTimeout(() => {
        timers.delete(id);
        timerMeta.delete(id);
        set((state) => ({
          items: state.items.filter((item) => item.id !== id),
        }));
      }, meta.remainingMs);
      timers.set(id, handle);
    },
    dismissByTag: (tag) => dismissMatching((item) => item.tag === tag),
    dismissByTagPrefix: (prefix) => dismissMatching((item) => Boolean(item.tag?.startsWith(prefix))),
    clearAll: () => {
      for (const handle of timers.values()) {
        clearTimeout(handle);
      }
      timers.clear();
      set({ items: [] });
    },
  };
});
