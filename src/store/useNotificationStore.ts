import { create } from "zustand";
import { shouldShowInAppBanner } from "../lib/notificationPrefs";
import { playSoundCue, wasRecentSoundCuePlayed } from "../lib/soundEffects";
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
  count: number;
  repeatSeq: number;
  ttlMs: number;
  createdAtMs: number;
  paused?: boolean;
}

export const MAX_VISIBLE_NOTIFICATIONS = 2;
export const MAX_PENDING_NOTIFICATIONS = 3;

export function getNotificationPriority(
  item: Pick<NotificationItem, "kind" | "action">,
): number {
  if (item.kind === "error") return 4;
  if (item.kind === "warn") return 3;
  if (item.action) return 2;
  if (item.kind === "success") return 1;
  return 0;
}

function sortByPriority(list: NotificationItem[]): NotificationItem[] {
  return [...list].sort((a, b) => {
    const diff = getNotificationPriority(b) - getNotificationPriority(a);
    if (diff !== 0) return diff;
    return a.createdAtMs - b.createdAtMs;
  });
}

function defaultTtlMs(kind: NotificationKind, hasAction: boolean): number {
  if (kind === "error") return 6000;
  if (kind === "warn") return 5500;
  if (hasAction) return 7000;
  return 3600;
}

interface NotificationState {
  items: NotificationItem[];
  pending: NotificationItem[];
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
let lastWarnToneAtMs = 0;
let lastSuccessToneAtMs = 0;
let lastPromptToneAtMs = 0;
let lastDedupedPush: { key: string; atMs: number; id: number } | null = null;
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const timerMeta = new Map<number, { remainingMs: number; startedAt: number }>();

function sanitizeNotificationMessage(raw: string): string {
  const cleaned = String(raw ?? "")
    .replace(/^(?:TypeError|Error|Invoke error|Uncaught Error|IPC error):\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) {
    return typeof document !== "undefined" && document.documentElement?.lang === "ar"
      ? "حدث خطأ غير متوقع."
      : "Something went wrong.";
  }
  return cleaned.length > 220 ? `${cleaned.slice(0, 217)}…` : cleaned;
}

function clearTimer(id: number): void {
  const handle = timers.get(id);
  if (handle) {
    clearTimeout(handle);
    timers.delete(id);
  }
}

function maybePlayNotificationSfx(
  kind: NotificationKind,
  hasAction: boolean,
  nowMs: number,
): void {
  const player = usePlayerStore.getState();
  const moviePlaying = player.loaded && !player.paused;
  if (kind === "error") {
    if (nowMs - lastErrorToneAtMs >= 1800 && !wasRecentSoundCuePlayed(450)) {
      lastErrorToneAtMs = nowMs;
      playSoundCue("errorTone", { moviePlaying });
    }
    return;
  }
  if (kind === "warn") {
    if (nowMs - lastWarnToneAtMs >= 2000 && !wasRecentSoundCuePlayed(550)) {
      lastWarnToneAtMs = nowMs;
      playSoundCue("notifyWarn", { moviePlaying });
    }
    return;
  }
  if (kind === "success") {
    if (nowMs - lastSuccessToneAtMs >= 1500 && !wasRecentSoundCuePlayed(650)) {
      lastSuccessToneAtMs = nowMs;
      playSoundCue("notifySuccess", { moviePlaying });
    }
    return;
  }
  if (hasAction) {
    if (nowMs - lastPromptToneAtMs >= 1800 && !wasRecentSoundCuePlayed(650)) {
      lastPromptToneAtMs = nowMs;
      playSoundCue("notifyPrompt", { moviePlaying });
    }
  }
}

export const useNotificationStore = create<NotificationState>((set, get) => {
  const scheduleExpiry = (id: number, durationMs: number) => {
    clearTimer(id);
    if (durationMs <= 0) {
      timerMeta.delete(id);
      return;
    }
    timerMeta.set(id, { remainingMs: durationMs, startedAt: Date.now() });
    const handle = setTimeout(() => {
      timers.delete(id);
      timerMeta.delete(id);
      expireOrDismiss(id);
    }, durationMs);
    timers.set(id, handle);
  };

  const promotePendingIfNeeded = () => {
    const promoted: NotificationItem[] = [];
    set((state) => {
      if (state.items.length >= MAX_VISIBLE_NOTIFICATIONS || state.pending.length === 0) {
        return state;
      }
      const nextItems = [...state.items];
      const nextPending = sortByPriority(state.pending);
      while (nextItems.length < MAX_VISIBLE_NOTIFICATIONS && nextPending.length > 0) {
        const candidate = nextPending.shift()!;
        const fresh: NotificationItem = {
          ...candidate,
          createdAtMs: Date.now(),
          paused: false,
        };
        nextItems.push(fresh);
        promoted.push(fresh);
      }
      return {
        items: sortByPriority(nextItems),
        pending: nextPending,
      };
    });
    for (const item of promoted) {
      if (item.ttlMs > 0) {
        scheduleExpiry(item.id, item.ttlMs);
      }
    }
  };

  const expireOrDismiss = (id: number) => {
    clearTimer(id);
    timerMeta.delete(id);
    set((state) => ({
      items: state.items.filter((item) => item.id !== id),
      pending: state.pending.filter((item) => item.id !== id),
    }));
    promotePendingIfNeeded();
  };

  const dismissMatching = (predicate: (item: NotificationItem) => boolean) => {
    const state = get();
    const matchingIds = state.items.filter(predicate).map((item) => item.id);
    const matchingPending = state.pending.some(predicate);
    if (matchingIds.length === 0 && !matchingPending) return;
    for (const id of matchingIds) {
      clearTimer(id);
      timerMeta.delete(id);
    }
    const idSet = new Set(matchingIds);
    set((s) => ({
      items: s.items.filter((item) => !idSet.has(item.id)),
      pending: s.pending.filter((item) => !predicate(item)),
    }));
    promotePendingIfNeeded();
  };

  return {
    items: [],
    pending: [],
    push: (kind, rawMessage, ttlMs, tag, action, peerUsername) => {
      if (!shouldShowInAppBanner(useNotificationPrefsStore.getState().prefs, kind, tag)) {
        return 0;
      }
      const message = sanitizeNotificationMessage(rawMessage);
      const effectiveTtlMs = ttlMs ?? defaultTtlMs(kind, Boolean(action));
      const nowMs = Date.now();
      const dedupKey = tag ? `tag:${tag}:${message}` : `${kind}:${message}`;
      const matchFn = (item: NotificationItem) =>
        tag ? item.tag === tag : item.kind === kind && item.message === message;

      const existingVisible = get().items.find(matchFn);
      if (existingVisible) {
        const id = existingVisible.id;
        lastDedupedPush = { key: dedupKey, atMs: nowMs, id };
        clearTimer(id);
        set((state) => ({
          items: sortByPriority(
            state.items.map((item) => {
              if (item.id !== id) return item;
              const isSameMessage = item.message === message;
              return {
                ...item,
                kind,
                message,
                tag,
                action,
                peerUsername,
                count: isSameMessage ? item.count + 1 : 1,
                repeatSeq: isSameMessage ? item.repeatSeq + 1 : 0,
                ttlMs: effectiveTtlMs,
                createdAtMs: nowMs,
                paused: false,
              };
            }),
          ),
        }));
        scheduleExpiry(id, effectiveTtlMs);
        return id;
      }

      const existingPending = get().pending.find(matchFn);
      if (existingPending) {
        const id = existingPending.id;
        lastDedupedPush = { key: dedupKey, atMs: nowMs, id };
        set((state) => ({
          pending: sortByPriority(
            state.pending.map((item) => {
              if (item.id !== id) return item;
              const isSameMessage = item.message === message;
              return {
                ...item,
                kind,
                message,
                tag,
                action,
                peerUsername,
                count: isSameMessage ? item.count + 1 : 1,
                repeatSeq: isSameMessage ? item.repeatSeq + 1 : 0,
                ttlMs: effectiveTtlMs,
                createdAtMs: nowMs,
              };
            }),
          ),
        }));
        return id;
      }

      if (
        lastDedupedPush &&
        lastDedupedPush.key === dedupKey &&
        nowMs - lastDedupedPush.atMs < 1200
      ) {
        return lastDedupedPush.id;
      }

      const id = nextId++;
      lastDedupedPush = { key: dedupKey, atMs: nowMs, id };
      const incoming: NotificationItem = {
        id,
        kind,
        message,
        tag,
        action,
        peerUsername,
        count: 1,
        repeatSeq: 0,
        ttlMs: effectiveTtlMs,
        createdAtMs: nowMs,
        paused: false,
      };
      const incomingPriority = getNotificationPriority(incoming);
      let shownNow = false;
      let evictedId: number | null = null;

      set((state) => {
        const prev = state.items;
        if (prev.length < MAX_VISIBLE_NOTIFICATIONS) {
          shownNow = true;
          return { items: sortByPriority([...prev, incoming]) };
        }

        const allErrors = prev.every((item) => item.kind === "error");
        if (allErrors && kind !== "error") {
          if (incomingPriority >= 2 && state.pending.length < MAX_PENDING_NOTIFICATIONS) {
            return { pending: sortByPriority([...state.pending, incoming]) };
          }
          return state;
        }

        let lowestIdx = 0;
        let lowestPriority = getNotificationPriority(prev[0]);
        for (let i = 1; i < prev.length; i++) {
          const p = getNotificationPriority(prev[i]);
          if (
            p < lowestPriority ||
            (p === lowestPriority && prev[i].createdAtMs < prev[lowestIdx].createdAtMs)
          ) {
            lowestIdx = i;
            lowestPriority = p;
          }
        }

        if (incomingPriority > lowestPriority) {
          const evicted = prev[lowestIdx];
          evictedId = evicted.id;
          shownNow = true;
          const nextItems = prev.map((item, idx) => (idx === lowestIdx ? incoming : item));
          let nextPending = state.pending;
          if (
            getNotificationPriority(evicted) >= 3 &&
            nextPending.length < MAX_PENDING_NOTIFICATIONS
          ) {
            nextPending = sortByPriority([...nextPending, { ...evicted, paused: false }]);
          }
          return {
            items: sortByPriority(nextItems),
            pending: nextPending,
          };
        }

        if (incomingPriority >= 2 && state.pending.length < MAX_PENDING_NOTIFICATIONS) {
          return { pending: sortByPriority([...state.pending, incoming]) };
        }
        return state;
      });

      if (evictedId !== null) {
        clearTimer(evictedId);
        timerMeta.delete(evictedId);
      }

      if (shownNow) {
        scheduleExpiry(id, effectiveTtlMs);
      }

      maybePlayNotificationSfx(kind, Boolean(action), nowMs);
      return id;
    },
    dismiss: (id) => expireOrDismiss(id),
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
      set((state) => ({
        items: state.items.map((item) => (item.id === id ? { ...item, paused: true } : item)),
      }));
    },
    resumeAutoDismiss: (id) => {
      if (timers.has(id)) return;
      const meta = timerMeta.get(id);
      if (!meta || meta.remainingMs <= 0) return;
      meta.startedAt = Date.now();
      const handle = setTimeout(() => {
        timers.delete(id);
        timerMeta.delete(id);
        expireOrDismiss(id);
      }, meta.remainingMs);
      timers.set(id, handle);
      set((state) => ({
        items: state.items.map((item) => (item.id === id ? { ...item, paused: false } : item)),
      }));
    },
    dismissByTag: (tag) => dismissMatching((item) => item.tag === tag),
    dismissByTagPrefix: (prefix) => dismissMatching((item) => Boolean(item.tag?.startsWith(prefix))),
    clearAll: () => {
      for (const handle of timers.values()) {
        clearTimeout(handle);
      }
      timers.clear();
      timerMeta.clear();
      set({ items: [], pending: [] });
    },
  };
});
