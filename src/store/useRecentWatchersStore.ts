import { create } from "zustand";
import { getLocale } from "../i18n";
import { mpvStop, streamHostStop, streamViewerLeave } from "../lib/mpv";
import {
  getOrCreateWatcherIdentity,
  isValidInviteCap,
  isValidWatcherId,
  presencePeek,
  presenceSendInvite,
  presenceSetState,
  resolvePresenceEndpoint,
  type IncomingPresenceInvite,
  type PresencePeekEntry,
} from "../lib/presence";
import { loadMediaForRecentRoom, resolveSavedRoomPassword } from "../lib/roomJoinHelper";
import { roomTransitionGuard } from "../lib/roomSessionLogic";
import { playSoundCue } from "../lib/soundEffects";
import { resolveEffectiveUsername } from "../lib/syncController";
import { syncDisconnect } from "../lib/syncplay";
import { CLOUD_ENDPOINT } from "../lib/syncStatusDisplay";
import type { AvatarId } from "../components/ui/ProfileAvatar";
import { shouldShowInviteNotification } from "../lib/notificationPrefs";
import { useAppStore } from "./useAppStore";
import { requestConfirm } from "./useConfirmStore";
import { useNotificationPrefsStore } from "./useNotificationPrefsStore";
import { useNotificationStore } from "./useNotificationStore";
import { usePlaylistStore } from "./usePlaylistStore";
import {
  buildRecentRoomId,
  normalizeRecentServerHost,
  useRecentRoomsStore,
} from "./useRecentRoomsStore";
import { useSyncStore } from "./useSyncStore";
import { useStreamStore } from "./useStreamStore";

export const MAX_RECENT_WATCHERS = 24;
export const INCOMING_INVITE_TTL_MS = 25_000;
const WATCHERS_STORAGE_KEY = "ep.recentWatchers.v1";
const MUTE_INVITES_KEY = "ep.mutePartyInvites";

export interface RecentWatcherEntry {
  watcherId: string;
  inviteCap: string;
  username: string;
  avatarId: AvatarId | string;
  lastSeenAt: number;
  lastRoomCode: string;
}

export interface IncomingPartyInvite extends IncomingPresenceInvite {
  receivedAt: number;
  expiresAt: number;
}

export type InviteSendStatus = "idle" | "sending" | "sent" | "offline" | "error";

function readWatchersFromStorage(): RecentWatcherEntry[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(WATCHERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: RecentWatcherEntry[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const wid = typeof item.watcherId === "string" ? item.watcherId.trim().toLowerCase() : "";
      const cap = typeof item.inviteCap === "string" ? item.inviteCap.trim().toLowerCase() : "";
      const username = typeof item.username === "string" ? item.username.trim().slice(0, 32) : "";
      if (!isValidWatcherId(wid) || !isValidInviteCap(cap) || !username || seen.has(wid)) {
        continue;
      }
      seen.add(wid);
      valid.push({
        watcherId: wid,
        inviteCap: cap,
        username,
        avatarId: typeof item.avatarId === "string" ? item.avatarId.slice(0, 48) : "",
        lastSeenAt: typeof item.lastSeenAt === "number" && Number.isFinite(item.lastSeenAt) ? item.lastSeenAt : 0,
        lastRoomCode: typeof item.lastRoomCode === "string" ? item.lastRoomCode.slice(0, 64) : "",
      });
      if (valid.length >= MAX_RECENT_WATCHERS) break;
    }
    return valid;
  } catch {
    return [];
  }
}

function writeWatchersToStorage(watchers: RecentWatcherEntry[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(WATCHERS_STORAGE_KEY, JSON.stringify(watchers));
  } catch {
    // Ignore storage quota errors
  }
}

function writeMuteInvitesToStorage(muted: boolean): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(MUTE_INVITES_KEY, muted ? "true" : "false");
  } catch {
    // Ignore storage quota errors
  }
}

const sendResetTimers = new Map<string, number>();
const inviteExpiryTimers = new Map<string, number>();
const inviteTimerMeta = new Map<string, { remainingMs: number; startedAt: number }>();
const recentInvitesCache = new Map<string, IncomingPartyInvite>();

function scheduleSendStateReset(watcherId: string, ms: number): void {
  const prev = sendResetTimers.get(watcherId);
  if (prev !== undefined) window.clearTimeout(prev);
  const timer = window.setTimeout(() => {
    sendResetTimers.delete(watcherId);
    useRecentWatchersStore.setState((s) => {
      if (!s.sendStateByWatcher[watcherId] || s.sendStateByWatcher[watcherId] === "idle") {
        return s;
      }
      const next = { ...s.sendStateByWatcher };
      delete next[watcherId];
      return { sendStateByWatcher: next };
    });
  }, ms);
  sendResetTimers.set(watcherId, timer);
}

interface RecentWatchersState {
  watchers: RecentWatcherEntry[];
  onlineMap: Record<string, PresencePeekEntry>;
  lastPeekedAt: number | null;
  peeking: boolean;
  sendStateByWatcher: Record<string, InviteSendStatus>;
  invitesMuted: boolean;
  incomingInvites: IncomingPartyInvite[];
  upsertWatcher: (entry: {
    watcherId: string;
    inviteCap: string;
    username: string;
    avatarId?: string;
    roomCode?: string;
  }) => void;
  removeWatcher: (watcherId: string) => void;
  setInvitesMuted: (muted: boolean) => void;
  refreshOnlineStatuses: (endpoint?: string) => Promise<void>;
  sendInviteToWatcher: (watcherId: string, fallbackCap?: string) => Promise<boolean>;
  enqueueIncomingInvite: (invite: IncomingPresenceInvite) => void;
  pauseInviteExpiry: (inviteId: string) => void;
  resumeInviteExpiry: (inviteId: string) => void;
  dismissInvite: (inviteId: string) => void;
  acceptInvite: (inviteId: string) => Promise<void>;
}

export async function joinRoomFromInviteDetails(invite: {
  roomName: string;
  literalRoom: boolean;
  serverHost?: string;
  roomPassword?: string;
}): Promise<boolean> {
  const res = await roomTransitionGuard.run(async () => {
    const app = useAppStore.getState();
    const targetEndpoint = invite.serverHost?.trim() || CLOUD_ENDPOINT;
    const targetId = buildRecentRoomId(invite.roomName, targetEndpoint, invite.literalRoom);
    const currentId =
      app.screen === "room" && app.roomCode
        ? buildRecentRoomId(app.roomCode, app.serverEndpoint || CLOUD_ENDPOINT, app.literalRoom)
        : null;

    if (currentId && currentId === targetId) {
      useNotificationStore
        .getState()
        .push(
          "info",
          getLocale() === "ar"
            ? "أنت موجود بالفعل في هذه الغرفة."
            : "Already in this Watch Party room.",
        );
      return false;
    }

    if (app.screen === "room" && Boolean(app.roomCode) && typeof document !== "undefined") {
      const isAr = getLocale() === "ar";
      const ok = await requestConfirm({
        title: isAr ? "الانتقال إلى غرفة أخرى" : "Switch Watch Party Room",
        message: isAr
          ? "أنت حالياً في جلسة مشاهدة. هل تريد مغادرتها والانتقال إلى هذه الغرفة؟"
          : "You are currently in a Watch Party. Leave your current room and switch to this one?",
        confirmLabel: isAr ? "انتقال" : "Switch",
        cancelLabel: isAr ? "إلغاء" : "Cancel",
      });
      if (!ok) {
        return false;
      }
    }

    if (app.screen === "room") {
      const streamState = useStreamStore.getState();
      if (streamState.role === "host") {
        await streamHostStop().catch(() => undefined);
      } else if (streamState.role === "viewer") {
        await streamViewerLeave().catch(() => undefined);
      }
      streamState.reset();
      await syncDisconnect().catch(() => undefined);
      app.leaveRoom();
      await mpvStop().catch(() => undefined);
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    }

    const recent = useRecentRoomsStore.getState().rooms.find((r) => r.id === targetId);
    const hostOnly = Boolean(recent?.hostOnly);
    useAppStore.getState().setServerEndpoint(normalizeRecentServerHost(targetEndpoint));

    if (invite.roomPassword && invite.roomPassword.trim()) {
      useAppStore.getState().setServerPassword(invite.roomPassword);
    } else if (recent?.hasPassword) {
      const savedPass = await resolveSavedRoomPassword(recent);
      if (savedPass) {
        useAppStore.getState().setServerPassword(savedPass);
      } else {
        useAppStore.getState().setServerPassword("");
        useAppStore.getState().setPendingDeepLinkPasswordRoomId(recent.id);
        useNotificationStore
          .getState()
          .push(
            "info",
            getLocale() === "ar"
              ? "أدخل كلمة مرور الغرفة للانضمام إلى السهرة."
              : "Enter the room password to join this Watch Party.",
          );
        return false;
      }
    } else {
      useAppStore.getState().setServerPassword("");
    }

    if (recent) {
      const loaded = await loadMediaForRecentRoom(recent);
      if (!loaded) {
        usePlaylistStore.getState().clearPlaylist();
        useAppStore.getState().setSelectedFile(null, null);
      }
    }

    useAppStore
      .getState()
      .enterRoom(invite.roomName, invite.literalRoom, hostOnly, false);
    return true;
  });
  return res.executed ? res.value : false;
}

export const useRecentWatchersStore = create<RecentWatchersState>((set, get) => ({
  watchers: readWatchersFromStorage(),
  onlineMap: {},
  lastPeekedAt: null,
  peeking: false,
  sendStateByWatcher: {},
  invitesMuted: (() => {
    const prefs = useNotificationPrefsStore.getState().prefs;
    return !(prefs.enabled && prefs.partyInvitations);
  })(),
  incomingInvites: [],

  upsertWatcher: ({ watcherId, inviteCap, username, avatarId, roomCode }) => {
    const cleanId = watcherId.trim().toLowerCase();
    const cleanCap = inviteCap.trim().toLowerCase();
    const cleanName = username.trim().slice(0, 32);
    if (!isValidWatcherId(cleanId) || !isValidInviteCap(cleanCap) || !cleanName) return;

    try {
      const self = getOrCreateWatcherIdentity();
      if (cleanId === self.watcherId) return;
    } catch {
      // Ignore in test environments without storage
    }

    set((s) => {
      const prev = s.watchers.find((w) => w.watcherId === cleanId);
      const updated: RecentWatcherEntry = {
        watcherId: cleanId,
        inviteCap: cleanCap,
        username: cleanName,
        avatarId: avatarId && avatarId.trim() ? avatarId.trim().slice(0, 48) : prev?.avatarId ?? "",
        lastSeenAt: Date.now(),
        lastRoomCode: roomCode?.trim() || prev?.lastRoomCode || "",
      };
      const next = [updated, ...s.watchers.filter((w) => w.watcherId !== cleanId)].slice(
        0,
        MAX_RECENT_WATCHERS,
      );
      writeWatchersToStorage(next);
      return { watchers: next };
    });
  },

  removeWatcher: (watcherId) => {
    const cleanId = watcherId.trim().toLowerCase();
    set((s) => {
      const next = s.watchers.filter((w) => w.watcherId !== cleanId);
      writeWatchersToStorage(next);
      const nextOnline = { ...s.onlineMap };
      delete nextOnline[cleanId];
      const nextSend = { ...s.sendStateByWatcher };
      delete nextSend[cleanId];
      return {
        watchers: next,
        onlineMap: nextOnline,
        sendStateByWatcher: nextSend,
      };
    });
  },

  setInvitesMuted: (muted) => {
    writeMuteInvitesToStorage(muted);
    set({ invitesMuted: muted });
    if (useNotificationPrefsStore.getState().prefs.partyInvitations !== !muted) {
      useNotificationPrefsStore.getState().setPref("partyInvitations", !muted);
    }
    const app = useAppStore.getState();
    void presenceSetState(app.screen === "room" && Boolean(app.roomCode), muted).catch(
      () => undefined,
    );
  },

  refreshOnlineStatuses: async (endpoint) => {
    const watchers = get().watchers;
    if (watchers.length === 0) {
      set({ peeking: false, onlineMap: {}, lastPeekedAt: Date.now() });
      return;
    }
    set({ peeking: true });
    const targetEndpoint = resolvePresenceEndpoint(endpoint || useAppStore.getState().serverEndpoint);
    const pairs: Array<[string, string]> = watchers
      .slice(0, 16)
      .map((w) => [w.watcherId, w.inviteCap]);
    try {
      const result = await presencePeek(targetEndpoint, pairs);
      set({
        onlineMap: result,
        lastPeekedAt: Date.now(),
        peeking: false,
      });
    } catch {
      set({ peeking: false });
    }
  },

  sendInviteToWatcher: async (watcherId, fallbackCap) => {
    const cleanId = watcherId.trim().toLowerCase();
    const target = get().watchers.find((w) => w.watcherId === cleanId);
    if (!target && fallbackCap === undefined) return false;

    const app = useAppStore.getState();
    const roomCode = app.roomCode.trim();
    if (!roomCode) return false;

    const sync = useSyncStore.getState();
    const playlist = usePlaylistStore.getState();
    const activeItem =
      playlist.currentIndex >= 0 && playlist.currentIndex < playlist.items.length
        ? playlist.items[playlist.currentIndex]
        : null;
    const roomId = buildRecentRoomId(
      roomCode,
      app.serverEndpoint || CLOUD_ENDPOINT,
      app.literalRoom,
    );
    const recentRoom = useRecentRoomsStore.getState().rooms.find((r) => r.id === roomId);
    const fromUsername = resolveEffectiveUsername(sync.status, app.username);
    const mediaTitle =
      (activeItem
        ? activeItem.episodeBadge
          ? `${activeItem.episodeBadge} · ${activeItem.cleanTitle}`
          : activeItem.cleanTitle.trim()
        : "") ||
      app.selectedFileName?.replace(/\.[^.]+$/, "").trim() ||
      "";
    const identity = getOrCreateWatcherIdentity();

    set((s) => ({
      sendStateByWatcher: { ...s.sendStateByWatcher, [cleanId]: "sending" },
    }));

    try {
      const res = await presenceSendInvite({
        targetId: target?.watcherId ?? cleanId,
        targetCap: target?.inviteCap ?? fallbackCap ?? "",
        fromWatcherId: identity.watcherId,
        fromUsername,
        fromAvatarId: app.avatarId,
        roomName: roomCode,
        roomNickname: recentRoom?.nickname?.trim() || "",
        literalRoom: app.literalRoom,
        serverHost: app.serverEndpoint || CLOUD_ENDPOINT,
        mediaTitle: mediaTitle.slice(0, 80),
        roomPassword: app.serverPassword || "",
      });

      if (res.delivered) {
        set((s) => ({
          sendStateByWatcher: { ...s.sendStateByWatcher, [cleanId]: "sent" },
          onlineMap: {
            ...s.onlineMap,
            [cleanId]: { online: true, inRoom: s.onlineMap[cleanId]?.inRoom ?? false },
          },
        }));
        playSoundCue("inviteSent");
        scheduleSendStateReset(cleanId, 3200);
        return true;
      }

      const failStatus: InviteSendStatus = res.reason === "offline" ? "offline" : "error";
      set((s) => ({
        sendStateByWatcher: { ...s.sendStateByWatcher, [cleanId]: failStatus },
        onlineMap:
          failStatus === "offline"
            ? { ...s.onlineMap, [cleanId]: { online: false, inRoom: false } }
            : s.onlineMap,
      }));
      scheduleSendStateReset(cleanId, 3400);
      return false;
    } catch {
      set((s) => ({
        sendStateByWatcher: { ...s.sendStateByWatcher, [cleanId]: "error" },
      }));
      scheduleSendStateReset(cleanId, 3400);
      return false;
    }
  },

  enqueueIncomingInvite: (raw) => {
    const state = get();
    if (
      state.invitesMuted ||
      !shouldShowInviteNotification(useNotificationPrefsStore.getState().prefs)
    ) {
      return;
    }
    const inviteId = raw.inviteId?.trim();
    const roomName = raw.roomName?.trim();
    const fromWatcherId = raw.fromWatcherId?.trim().toLowerCase();
    if (!inviteId || !roomName || !isValidWatcherId(fromWatcherId)) return;

    const app = useAppStore.getState();
    const targetEndpoint = raw.serverHost?.trim() || CLOUD_ENDPOINT;
    const targetId = buildRecentRoomId(roomName, targetEndpoint, Boolean(raw.literalRoom));
    const currentId =
      app.screen === "room" && app.roomCode
        ? buildRecentRoomId(app.roomCode, app.serverEndpoint || CLOUD_ENDPOINT, app.literalRoom)
        : null;
    if (currentId && currentId === targetId) return;

    const now = Date.now();
    const isDuplicate = state.incomingInvites.some(
      (item) =>
        item.inviteId === inviteId ||
        (item.fromWatcherId === fromWatcherId &&
          item.roomName === roomName &&
          now - item.receivedAt < 10_000),
    );
    if (isDuplicate) return;

    const entry: IncomingPartyInvite = {
      ...raw,
      fromWatcherId,
      fromUsername: raw.fromUsername?.trim() || (getLocale() === "ar" ? "صديق" : "A friend"),
      roomName,
      literalRoom: Boolean(raw.literalRoom),
      receivedAt: now,
      expiresAt: now + INCOMING_INVITE_TTL_MS,
    };

    recentInvitesCache.set(inviteId, entry);
    if (recentInvitesCache.size > 12) {
      const oldestKey = recentInvitesCache.keys().next().value;
      if (oldestKey) recentInvitesCache.delete(oldestKey);
    }

    if (typeof window !== "undefined") {
      const existingTimer = inviteExpiryTimers.get(inviteId);
      if (existingTimer !== undefined) window.clearTimeout(existingTimer);
      inviteTimerMeta.set(inviteId, { remainingMs: INCOMING_INVITE_TTL_MS, startedAt: Date.now() });
      const timer = window.setTimeout(() => {
        inviteExpiryTimers.delete(inviteId);
        inviteTimerMeta.delete(inviteId);
        useRecentWatchersStore.getState().dismissInvite(inviteId);
      }, INCOMING_INVITE_TTL_MS);
      inviteExpiryTimers.set(inviteId, timer);
    }

    set((s) => ({
      incomingInvites: [entry, ...s.incomingInvites].slice(0, 3),
    }));
    playSoundCue("inviteReceived");
  },

  pauseInviteExpiry: (inviteId) => {
    const timer = inviteExpiryTimers.get(inviteId);
    if (timer === undefined || typeof window === "undefined") return;
    window.clearTimeout(timer);
    inviteExpiryTimers.delete(inviteId);
    const meta = inviteTimerMeta.get(inviteId);
    if (meta) {
      const elapsed = Date.now() - meta.startedAt;
      meta.remainingMs = Math.max(2500, meta.remainingMs - elapsed);
    }
  },

  resumeInviteExpiry: (inviteId) => {
    if (typeof window === "undefined" || inviteExpiryTimers.has(inviteId)) return;
    const meta = inviteTimerMeta.get(inviteId);
    if (!meta || meta.remainingMs <= 0) return;
    meta.startedAt = Date.now();
    const timer = window.setTimeout(() => {
      inviteExpiryTimers.delete(inviteId);
      inviteTimerMeta.delete(inviteId);
      useRecentWatchersStore.getState().dismissInvite(inviteId);
    }, meta.remainingMs);
    inviteExpiryTimers.set(inviteId, timer);
  },

  dismissInvite: (inviteId) => {
    const timer = inviteExpiryTimers.get(inviteId);
    if (timer !== undefined && typeof window !== "undefined") {
      window.clearTimeout(timer);
      inviteExpiryTimers.delete(inviteId);
    }
    inviteTimerMeta.delete(inviteId);
    set((s) => {
      if (!s.incomingInvites.some((i) => i.inviteId === inviteId)) return s;
      return {
        incomingInvites: s.incomingInvites.filter((i) => i.inviteId !== inviteId),
      };
    });
  },

  acceptInvite: async (inviteId) => {
    const invite =
      get().incomingInvites.find((i) => i.inviteId === inviteId) ??
      recentInvitesCache.get(inviteId);
    if (!invite) return;

    playSoundCue("inviteAccepted");
    get().dismissInvite(inviteId);
    recentInvitesCache.delete(inviteId);
    await joinRoomFromInviteDetails(invite);
  },
}));

// Keep legacy invitesMuted flag synchronized whenever centralized notification preferences change.
useNotificationPrefsStore.subscribe((state) => {
  const nextMuted = !(state.prefs.enabled && state.prefs.partyInvitations);
  writeMuteInvitesToStorage(nextMuted);
  if (useRecentWatchersStore.getState().invitesMuted !== nextMuted) {
    useRecentWatchersStore.setState({ invitesMuted: nextMuted });
  }
});
