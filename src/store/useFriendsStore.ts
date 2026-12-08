import { create } from "zustand";
import {
  loadDmHistoryPage,
  persistDirectMessage,
  persistDirectMessageDelete,
  persistDirectMessageEdit,
  persistDirectMessageReaction,
  type DirectMessageEntry,
} from "../lib/dmHistory";
import {
  decodeFriendCode,
  getOrCreateWatcherIdentity,
  isValidFriendTag,
  isValidWatcherId,
  normalizeFriendHandle,
  presenceRpc,
  presenceSendEphemeral,
  presenceSetState,
  rotateFriendTag,
  updateStoredFriendTag,
  type BlockedUserRecord,
  type DmPartyInviteTicket,
  type FriendPresenceRecord,
  type FriendRequestRecord,
  type IncomingDirectMessagePayload,
  type PresenceConnectionState,
  type PresenceEventPayload,
  type PresenceReadyPayload,
} from "../lib/presence";
import { playSoundCue } from "../lib/soundEffects";
import {
  roomTransitionGuard,
  waitForConfirmedRoomConnection,
} from "../lib/roomSessionLogic";
import { resolveEffectiveUsername } from "../lib/syncController";
import { CLOUD_ENDPOINT } from "../lib/syncStatusDisplay";
import { useAppStore } from "./useAppStore";
import { useChatStore } from "./useChatStore";
import { usePlayerStore } from "./usePlayerStore";
import { usePlaylistStore } from "./usePlaylistStore";
import {
  buildRecentRoomId,
  useRecentRoomsStore,
} from "./useRecentRoomsStore";
import { joinRoomFromInviteDetails } from "./useRecentWatchersStore";
import { useSyncStore } from "./useSyncStore";

const FRIENDS_CACHE_KEY = "ep.friendsCache.v1";
const MY_HANDLE_KEY = "ep.myHandle.v1";
const MUTE_DM_KEY = "ep.muteDmNotifications";
const PRIVACY_STORAGE_KEY = "ep.presencePrivacy.v1";
const QUIET_PLAYING_KEY = "ep.dmQuietWhilePlaying.v1";
const MAX_CACHED_FRIENDS = 60;
const MAX_THREAD_MESSAGES = 120;
const TYPING_THROTTLE_MS = 4_000;
const TYPING_EXPIRY_MS = 4_500;
const PEEK_TTL_MS = 6_000;
const BURST_COALESCE_WINDOW_MS = 15_000;
const pendingPartyInviteTargets = new Set<string>();
const KNOCK_COOLDOWN_MS = 20_000;

export type PresencePrivacyMode = "public" | "private" | "invisible";

export interface FriendItem {
  watcherId: string;
  username: string;
  avatarId: string;
  online: boolean;
  inRoom: boolean;
  mediaLabel: string;
  lastSeenAt: number;
  unreadCount: number;
  lastMessagePreview: string;
  lastMessageAt: number;
  peerReadUpToTs: number;
  typingAt: number | null;
}

export interface DmThreadState {
  messages: DirectMessageEntry[];
  hasMore: boolean;
  loaded: boolean;
  loadingMore: boolean;
}

export interface DmPeekItem {
  id: string;
  kind: "dm" | "friendRequest" | "knock";
  fromWatcherId: string;
  fromUsername: string;
  fromAvatarId: string;
  preview: string;
  createdAt: number;
}

interface CachedFriendShape {
  watcherId: string;
  username: string;
  avatarId: string;
  lastSeenAt: number;
  unreadCount: number;
  lastMessagePreview: string;
  lastMessageAt: number;
  peerReadUpToTs: number;
}

function readCachedFriends(): FriendItem[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(FRIENDS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: FriendItem[] = [];
    const seen = new Set<string>();
    for (const row of parsed) {
      if (!row || typeof row !== "object") continue;
      const wid = typeof row.watcherId === "string" ? row.watcherId.trim().toLowerCase() : "";
      if (!isValidWatcherId(wid) || seen.has(wid)) continue;
      seen.add(wid);
      out.push({
        watcherId: wid,
        username: typeof row.username === "string" ? row.username.trim().slice(0, 32) || "Friend" : "Friend",
        avatarId: typeof row.avatarId === "string" ? row.avatarId.slice(0, 48) : "",
        online: false,
        inRoom: false,
        mediaLabel: "",
        lastSeenAt: typeof row.lastSeenAt === "number" ? row.lastSeenAt : 0,
        unreadCount: typeof row.unreadCount === "number" && row.unreadCount > 0 ? Math.min(99, row.unreadCount) : 0,
        lastMessagePreview: typeof row.lastMessagePreview === "string" ? row.lastMessagePreview.slice(0, 120) : "",
        lastMessageAt: typeof row.lastMessageAt === "number" ? row.lastMessageAt : 0,
        peerReadUpToTs: typeof row.peerReadUpToTs === "number" ? row.peerReadUpToTs : 0,
        typingAt: null,
      });
      if (out.length >= MAX_CACHED_FRIENDS) break;
    }
    return out;
  } catch {
    return [];
  }
}

function writeCachedFriends(friends: FriendItem[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    const compact: CachedFriendShape[] = friends.slice(0, MAX_CACHED_FRIENDS).map((f) => ({
      watcherId: f.watcherId,
      username: f.username,
      avatarId: f.avatarId,
      lastSeenAt: f.lastSeenAt,
      unreadCount: f.unreadCount,
      lastMessagePreview: f.lastMessagePreview,
      lastMessageAt: f.lastMessageAt,
      peerReadUpToTs: f.peerReadUpToTs,
    }));
    localStorage.setItem(FRIENDS_CACHE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage quota restrictions
  }
}

function readCachedMyHandle(): string {
  if (typeof localStorage === "undefined") return "";
  try {
    return (localStorage.getItem(MY_HANDLE_KEY) || "").slice(0, 40);
  } catch {
    return "";
  }
}

function writeCachedMyHandle(handle: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    if (handle) localStorage.setItem(MY_HANDLE_KEY, handle.slice(0, 40));
    else localStorage.removeItem(MY_HANDLE_KEY);
  } catch {
    // Ignore storage restrictions
  }
}

function readDmMutedFromStorage(): boolean {
  if (typeof localStorage === "undefined") return false;
  try {
    return localStorage.getItem(MUTE_DM_KEY) === "true";
  } catch {
    return false;
  }
}

function writeDmMutedToStorage(muted: boolean): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(MUTE_DM_KEY, muted ? "true" : "false");
  } catch {
    // Ignore storage restrictions
  }
}

function formatMessagePreview(msg: {
  text: string;
  kind?: "text" | "partyInvite";
  invite?: DmPartyInviteTicket | null;
}): string {
  if (msg.kind === "partyInvite" && msg.invite?.roomName) {
    return msg.invite.mediaTitle
      ? `Watch Party · ${msg.invite.mediaTitle}`
      : `Watch Party · Room ${msg.invite.roomName}`;
  }
  return msg.text.replace(/\s+/g, " ").trim().slice(0, 96);
}

function syncFriendPreviewFromMessages(
  friends: FriendItem[],
  peerId: string,
  messages: DirectMessageEntry[],
): FriendItem[] {
  const last = messages.length > 0 ? messages[messages.length - 1] : null;
  const preview = last ? formatMessagePreview(last) : "";
  const lastAt = last ? last.timestampMs : 0;
  return friends.map((f) =>
    f.watcherId === peerId
      ? { ...f, lastMessagePreview: preview, lastMessageAt: lastAt }
      : f,
  );
}

const typingSentAtByPeer = new Map<string, number>();
const typingClearTimers = new Map<string, number>();
const lastDmCueAtByPeer = new Map<string, number>();
const liveTicketPasswords = new Map<string, string>();
let peekDismissTimer: number | null = null;

function readPrivacyFromStorage(): PresencePrivacyMode {
  if (typeof localStorage === "undefined") return "public";
  try {
    const raw = localStorage.getItem(PRIVACY_STORAGE_KEY);
    return raw === "private" || raw === "invisible" ? raw : "public";
  } catch {
    return "public";
  }
}

function writePrivacyToStorage(mode: PresencePrivacyMode): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(PRIVACY_STORAGE_KEY, mode);
  } catch {
    // Ignore storage restrictions
  }
}

function readQuietPlayingFromStorage(): boolean {
  if (typeof localStorage === "undefined") return false;
  try {
    return localStorage.getItem(QUIET_PLAYING_KEY) === "true";
  } catch {
    return false;
  }
}

function writeQuietPlayingToStorage(val: boolean): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(QUIET_PLAYING_KEY, val ? "true" : "false");
  } catch {
    // Ignore storage restrictions
  }
}

function isMoviePlayingNow(): boolean {
  const app = useAppStore.getState();
  const player = usePlayerStore.getState();
  return app.screen === "room" && Boolean(player.loaded && !player.paused);
}

function isViewingPeerThread(state: FriendsStoreState, peerId: string): boolean {
  const app = useAppStore.getState();
  const inRoomLounge =
    app.screen === "room" &&
    (Boolean(app.roomCode.trim())
      ? useChatStore.getState().chatOpen && state.sidebarMode === "friends"
      : state.soloLoungeOpen);
  const inHomeLounge = app.screen !== "room" && state.drawerOpen;
  return (inRoomLounge || inHomeLounge) && state.activeChatPeerId === peerId;
}

function scheduleTypingClear(peerId: string): void {
  if (typeof window === "undefined") return;
  const prev = typingClearTimers.get(peerId);
  if (prev !== undefined) window.clearTimeout(prev);
  const timer = window.setTimeout(() => {
    typingClearTimers.delete(peerId);
    useFriendsStore.setState((s) => ({
      friends: s.friends.map((f) =>
        f.watcherId === peerId ? { ...f, typingAt: null } : f,
      ),
    }));
  }, TYPING_EXPIRY_MS);
  typingClearTimers.set(peerId, timer);
}

function showDmPeek(item: DmPeekItem): void {
  useFriendsStore.setState({ activeDmPeek: item });
  if (typeof window !== "undefined") {
    if (peekDismissTimer !== null) window.clearTimeout(peekDismissTimer);
    peekDismissTimer = window.setTimeout(() => {
      peekDismissTimer = null;
      useFriendsStore.setState((s) =>
        s.activeDmPeek?.id === item.id ? { activeDmPeek: null } : s,
      );
    }, PEEK_TTL_MS);
  }
}

interface FriendsStoreState {
  friends: FriendItem[];
  blockedUsers: BlockedUserRecord[];
  incomingRequests: FriendRequestRecord[];
  outgoingPendingIds: Record<string, boolean>;
  threadsByPeer: Record<string, DmThreadState>;
  presenceConnectionState: PresenceConnectionState;
  myHandle: string;
  drawerOpen: boolean;
  sidebarMode: "party" | "friends";
  soloLoungeOpen: boolean;
  presencePrivacy: PresencePrivacyMode;
  quietWhilePlaying: boolean;
  firstUnreadMsgIdByPeer: Record<string, string>;
  knockSentAtByPeer: Record<string, number>;
  activeChatPeerId: string | null;
  dmMuted: boolean;
  activeDmPeek: DmPeekItem | null;

  openDrawer: (peerId?: string | null) => void;
  closeDrawer: () => void;
  toggleDrawer: () => void;
  setSidebarMode: (mode: "party" | "friends") => void;
  setSoloLoungeOpen: (open: boolean) => void;
  setPresencePrivacy: (mode: PresencePrivacyMode) => void;
  setQuietWhilePlaying: (quiet: boolean) => void;
  setPresenceConnectionState: (state: PresenceConnectionState) => void;
  sendKnock: (targetId: string) => boolean;
  openChat: (peerId: string | null) => void;
  loadOlderMessages: (peerId: string) => Promise<void>;
  dismissPeek: () => void;
  setDmMuted: (muted: boolean) => void;

  handlePresenceReady: (payload: PresenceReadyPayload) => void;
  handlePresenceEvent: (event: PresenceEventPayload) => void;

  rotateMyHandle: () => Promise<boolean>;
  sendFriendRequest: (input: {
    code?: string;
    watcherId?: string;
    friendTag?: string;
    inviteCap?: string;
  }) => Promise<{ ok: boolean; status?: string | null; reason?: string | null }>;
  respondFriendRequest: (
    fromWatcherId: string,
    action: "accept" | "decline" | "block",
  ) => Promise<boolean>;
  removeOrBlockFriend: (targetId: string, block?: boolean) => Promise<boolean>;
  unblockUser: (targetId: string) => Promise<boolean>;

  sendDirectMessage: (
    targetId: string,
    text: string,
    replyToId?: string | null,
  ) => Promise<boolean>;
  retryDirectMessage: (targetId: string, failedMsgId: string) => Promise<boolean>;
  sendPartyInviteInDm: (targetId: string) => Promise<boolean>;
  acceptDmPartyInvite: (invite: DmPartyInviteTicket, msgId?: string) => Promise<void>;
  toggleDmReaction: (peerId: string, msgId: string, emoji: string) => void;
  editDirectMessage: (peerId: string, msgId: string, newText: string) => boolean;
  deleteDirectMessage: (peerId: string, msgId: string) => boolean;
  notifyTyping: (peerId: string) => void;
  markThreadRead: (peerId: string) => void;
}

function appendMessageToThread(
  threadsByPeer: Record<string, DmThreadState>,
  peerId: string,
  entry: DirectMessageEntry,
): { nextThreads: Record<string, DmThreadState>; added: boolean } {
  const existing = threadsByPeer[peerId] ?? {
    messages: [],
    hasMore: false,
    loaded: false,
    loadingMore: false,
  };
  if (existing.messages.some((m) => m.id === entry.id)) {
    return { nextThreads: threadsByPeer, added: false };
  }
  const merged = [...existing.messages, entry].slice(-MAX_THREAD_MESSAGES);
  return {
    added: true,
    nextThreads: {
      ...threadsByPeer,
      [peerId]: {
        ...existing,
        messages: merged,
      },
    },
  };
}

function updateMessageDelivery(
  threadsByPeer: Record<string, DmThreadState>,
  peerId: string,
  msgId: string,
  delivery: DirectMessageEntry["delivery"],
): Record<string, DmThreadState> {
  const cur = threadsByPeer[peerId];
  if (!cur) return threadsByPeer;
  return {
    ...threadsByPeer,
    [peerId]: {
      ...cur,
      messages: cur.messages.map((m) => (m.id === msgId ? { ...m, delivery } : m)),
    },
  };
}

function buildIncomingDmEntry(msg: IncomingDirectMessagePayload): DirectMessageEntry {
  const kind = msg.kind === "partyInvite" ? "partyInvite" : "text";
  if (kind === "partyInvite" && msg.invite?.roomPassword) {
    if (liveTicketPasswords.size >= 50) {
      const oldestKey = liveTicketPasswords.keys().next().value;
      if (oldestKey) liveTicketPasswords.delete(oldestKey);
    }
    liveTicketPasswords.set(msg.msgId, msg.invite.roomPassword);
  }
  return {
    id: msg.msgId,
    sender: msg.fromUsername?.trim() || "Friend",
    avatarId: msg.fromAvatarId || "",
    text: msg.text || "",
    replyToId: msg.replyToId ?? null,
    isSelf: false,
    timestampMs: Number(msg.sentAt || Date.now()),
    reactions: {},
    kind,
    invite: msg.invite ?? null,
  };
}

export const useFriendsStore = create<FriendsStoreState>((set, get) => ({
  friends: readCachedFriends(),
  blockedUsers: [],
  incomingRequests: [],
  outgoingPendingIds: {},
  threadsByPeer: {},
  presenceConnectionState: "connecting",
  myHandle: readCachedMyHandle(),
  drawerOpen: false,
  sidebarMode: "party",
  soloLoungeOpen: false,
  presencePrivacy: readPrivacyFromStorage(),
  quietWhilePlaying: readQuietPlayingFromStorage(),
  firstUnreadMsgIdByPeer: {},
  knockSentAtByPeer: {},
  activeChatPeerId: null,
  dmMuted: readDmMutedFromStorage(),
  activeDmPeek: null,

  openDrawer: (peerId) => {
    const app = useAppStore.getState();
    const moviePlaying = isMoviePlayingNow();
    if (app.screen === "room") {
      if (app.roomCode.trim()) {
        set({ sidebarMode: "friends", drawerOpen: false, activeDmPeek: null });
        useChatStore.getState().setChatOpen(true);
      } else {
        set({ soloLoungeOpen: true, sidebarMode: "friends", drawerOpen: false, activeDmPeek: null });
      }
    } else {
      const wasOpen = get().drawerOpen;
      set({ drawerOpen: true, activeDmPeek: null });
      if (!wasOpen) playSoundCue("loungeOpen", { moviePlaying });
    }
    if (peerId !== undefined) {
      get().openChat(peerId);
    }
  },

  closeDrawer: () => {
    const app = useAppStore.getState();
    const moviePlaying = isMoviePlayingNow();
    const clearActiveDivider = (s: FriendsStoreState) => {
      if (!s.activeChatPeerId || !s.firstUnreadMsgIdByPeer[s.activeChatPeerId]) {
        return s.firstUnreadMsgIdByPeer;
      }
      const next = { ...s.firstUnreadMsgIdByPeer };
      delete next[s.activeChatPeerId];
      return next;
    };
    if (app.screen === "room") {
      if (!app.roomCode.trim()) {
        set((s) => ({ soloLoungeOpen: false, firstUnreadMsgIdByPeer: clearActiveDivider(s) }));
      } else {
        set((s) => ({ drawerOpen: false, firstUnreadMsgIdByPeer: clearActiveDivider(s) }));
      }
      return;
    }
    if (get().drawerOpen) {
      playSoundCue("loungeClose", { moviePlaying });
    }
    set((s) => ({ drawerOpen: false, firstUnreadMsgIdByPeer: clearActiveDivider(s) }));
  },

  toggleDrawer: () => {
    const app = useAppStore.getState();
    const s = get();
    if (app.screen === "room") {
      if (!app.roomCode.trim()) {
        if (s.soloLoungeOpen) {
          s.closeDrawer();
        } else {
          s.setSoloLoungeOpen(true);
        }
      } else {
        s.openDrawer();
      }
      return;
    }
    if (s.drawerOpen) {
      s.closeDrawer();
    } else {
      s.openDrawer();
    }
  },

  setSidebarMode: (mode) => {
    set({ sidebarMode: mode, activeDmPeek: null });
  },

  setSoloLoungeOpen: (open) => {
    set({ soloLoungeOpen: open, ...(open ? { sidebarMode: "friends", activeDmPeek: null } : {}) });
  },

  setPresencePrivacy: (mode) => {
    writePrivacyToStorage(mode);
    set({ presencePrivacy: mode });
    const app = useAppStore.getState();
    const invitesMuted = Boolean(
      typeof localStorage !== "undefined" &&
        localStorage.getItem("ep.mutePartyInvites") === "true",
    );
    const inRoom = mode === "public" && app.screen === "room" && Boolean(app.roomCode);
    const mediaLabel =
      inRoom && app.selectedFileName
        ? app.selectedFileName.replace(/\.[^.]+$/, "").trim().slice(0, 80)
        : "";
    void presenceSetState(inRoom, invitesMuted, {
      invisible: mode === "invisible",
      mediaLabel,
      dmMuted: get().dmMuted,
    }).catch(() => undefined);
  },

  setQuietWhilePlaying: (quiet) => {
    writeQuietPlayingToStorage(quiet);
    set({ quietWhilePlaying: quiet });
  },

  setPresenceConnectionState: (nextState) => {
    if (nextState === "offline") {
      if (typeof window !== "undefined") {
        for (const timer of typingClearTimers.values()) {
          window.clearTimeout(timer);
        }
      }
      typingClearTimers.clear();
      set((s) => ({
        presenceConnectionState: nextState,
        friends: s.friends.map((f) => ({
          ...f,
          online: false,
          inRoom: false,
          typingAt: null,
        })),
      }));
      return;
    }
    set({ presenceConnectionState: nextState });
  },

  sendKnock: (targetId) => {
    const cleanId = targetId.trim().toLowerCase();
    if (!isValidWatcherId(cleanId)) return false;
    const now = Date.now();
    const prev = get().knockSentAtByPeer[cleanId] ?? 0;
    if (now - prev < KNOCK_COOLDOWN_MS) return false;
    set((s) => ({
      knockSentAtByPeer: { ...s.knockSentAtByPeer, [cleanId]: now },
    }));
    void presenceSendEphemeral({ type: "dmKnock", targetId: cleanId }).catch(() => undefined);
    return true;
  },

  openChat: (peerId) => {
    const cleanId = peerId ? peerId.trim().toLowerCase() : null;
    if (!cleanId) {
      set((s) => {
        if (!s.activeChatPeerId || !s.firstUnreadMsgIdByPeer[s.activeChatPeerId]) {
          return { activeChatPeerId: null };
        }
        const nextUnread = { ...s.firstUnreadMsgIdByPeer };
        delete nextUnread[s.activeChatPeerId];
        return { activeChatPeerId: null, firstUnreadMsgIdByPeer: nextUnread };
      });
      return;
    }

    set((s) => {
      const nextFriends = s.friends.map((f) =>
        f.watcherId === cleanId ? { ...f, unreadCount: 0 } : f,
      );
      writeCachedFriends(nextFriends);
      const shouldClearPeek = s.activeDmPeek?.fromWatcherId === cleanId;
      let nextUnread = s.firstUnreadMsgIdByPeer;
      if (s.activeChatPeerId && s.activeChatPeerId !== cleanId && nextUnread[s.activeChatPeerId]) {
        nextUnread = { ...nextUnread };
        delete nextUnread[s.activeChatPeerId];
      }
      return {
        activeChatPeerId: cleanId,
        friends: nextFriends,
        firstUnreadMsgIdByPeer: nextUnread,
        ...(shouldClearPeek ? { activeDmPeek: null } : {}),
      };
    });

    const thread = get().threadsByPeer[cleanId];
    if (!thread || !thread.loaded) {
      void loadDmHistoryPage(cleanId, null, 60).then((res) => {
        set((s) => {
          const cur = s.threadsByPeer[cleanId] ?? {
            messages: [],
            hasMore: false,
            loaded: false,
            loadingMore: false,
          };
          const byId = new Map<string, DirectMessageEntry>();
          for (const m of res.messages) byId.set(m.id, m);
          for (const m of cur.messages) byId.set(m.id, m);
          const merged = Array.from(byId.values())
            .sort((a, b) => a.timestampMs - b.timestampMs)
            .slice(-MAX_THREAD_MESSAGES);
          return {
            threadsByPeer: {
              ...s.threadsByPeer,
              [cleanId]: {
                ...cur,
                messages: merged,
                hasMore: res.hasMore,
                loaded: true,
              },
            },
          };
        });
      });
    }

    get().markThreadRead(cleanId);
  },

  loadOlderMessages: async (peerId) => {
    const cleanId = peerId.trim().toLowerCase();
    const cur = get().threadsByPeer[cleanId];
    if (!cur || !cur.hasMore || cur.loadingMore || cur.messages.length === 0) return;
    const oldestTs = cur.messages[0].timestampMs;

    set((s) => ({
      threadsByPeer: {
        ...s.threadsByPeer,
        [cleanId]: { ...s.threadsByPeer[cleanId], loadingMore: true },
      },
    }));

    try {
      const res = await loadDmHistoryPage(cleanId, oldestTs, 60);
      set((s) => {
        const latest = s.threadsByPeer[cleanId];
        if (!latest) return s;
        const byId = new Map<string, DirectMessageEntry>();
        for (const m of res.messages) byId.set(m.id, m);
        for (const m of latest.messages) byId.set(m.id, m);
        const merged = Array.from(byId.values()).sort((a, b) => a.timestampMs - b.timestampMs);
        return {
          threadsByPeer: {
            ...s.threadsByPeer,
            [cleanId]: {
              ...latest,
              messages: merged,
              hasMore: res.hasMore,
              loadingMore: false,
            },
          },
        };
      });
    } catch {
      set((s) => {
        const latest = s.threadsByPeer[cleanId];
        if (!latest) return s;
        return {
          threadsByPeer: {
            ...s.threadsByPeer,
            [cleanId]: { ...latest, loadingMore: false },
          },
        };
      });
    }
  },

  dismissPeek: () => {
    if (peekDismissTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(peekDismissTimer);
      peekDismissTimer = null;
    }
    set({ activeDmPeek: null });
  },

  setDmMuted: (muted) => {
    writeDmMutedToStorage(muted);
    set({ dmMuted: muted });
    const app = useAppStore.getState();
    const invitesMuted = Boolean(
      typeof localStorage !== "undefined" &&
        localStorage.getItem("ep.mutePartyInvites") === "true",
    );
    void presenceSetState(app.screen === "room" && Boolean(app.roomCode), invitesMuted, {
      dmMuted: muted,
    }).catch(() => undefined);
  },

  handlePresenceReady: (payload) => {
    const state = get();
    const prevMap = new Map(state.friends.map((f) => [f.watcherId, f]));

    const nextFriends: FriendItem[] = Array.isArray(payload.friends)
      ? payload.friends
          .filter((f): f is FriendPresenceRecord => isValidWatcherId(f?.watcherId))
          .map((serverFriend) => {
            const wid = serverFriend.watcherId.trim().toLowerCase();
            const prev = prevMap.get(wid);
            return {
              watcherId: wid,
              username: serverFriend.username?.trim() || prev?.username || "Friend",
              avatarId: serverFriend.avatarId || prev?.avatarId || "",
              online: Boolean(serverFriend.online),
              inRoom: Boolean(serverFriend.inRoom),
              mediaLabel: serverFriend.mediaLabel || "",
              lastSeenAt: Number(serverFriend.lastSeenAt || prev?.lastSeenAt || 0),
              unreadCount: prev?.unreadCount ?? 0,
              lastMessagePreview: prev?.lastMessagePreview ?? "",
              lastMessageAt: prev?.lastMessageAt ?? 0,
              peerReadUpToTs: prev?.peerReadUpToTs ?? 0,
              typingAt: null,
            };
          })
      : state.friends.map((f) => ({ ...f, online: false, inRoom: false, typingAt: null }));

    const nextRequests: FriendRequestRecord[] = Array.isArray(payload.requests)
      ? payload.requests.filter((r) => isValidWatcherId(r?.fromWatcherId))
      : [];

    let nextThreads = { ...state.threadsByPeer };
    const nextFirstUnread = { ...state.firstUnreadMsgIdByPeer };
    let maxInboxSeq = 0;
    let playCue = false;
    const friendMap = new Map(nextFriends.map((f) => [f.watcherId, f]));

    if (Array.isArray(payload.inbox) && payload.inbox.length > 0) {
      for (const rawMsg of payload.inbox) {
        if (typeof rawMsg.seq === "number" && rawMsg.seq > maxInboxSeq) {
          maxInboxSeq = rawMsg.seq;
        }
        const fromId = rawMsg.fromWatcherId?.trim().toLowerCase();
        if (!fromId || !isValidWatcherId(fromId) || !rawMsg.msgId) continue;

        const entry = buildIncomingDmEntry(rawMsg);
        const { nextThreads: updatedThreads, added } = appendMessageToThread(
          nextThreads,
          fromId,
          entry,
        );
        nextThreads = updatedThreads;
        if (!added) continue;

        persistDirectMessage(fromId, entry.sender, entry);
        const isViewing = isViewingPeerThread(state, fromId);
        if (!isViewing && !nextFirstUnread[fromId]) {
          nextFirstUnread[fromId] = entry.id;
        }
        const target = friendMap.get(fromId);
        if (target) {
          friendMap.set(fromId, {
            ...target,
            username: entry.sender || target.username,
            avatarId: entry.avatarId || target.avatarId,
            unreadCount: isViewing ? 0 : Math.min(99, target.unreadCount + 1),
            lastMessagePreview: formatMessagePreview(entry),
            lastMessageAt: entry.timestampMs,
          });
        }
        if (!isViewing && !state.dmMuted) playCue = true;
      }
    }

    const reconciledFriends = Array.from(friendMap.values());
    writeCachedFriends(reconciledFriends);
    const nextBlocked: BlockedUserRecord[] = Array.isArray(payload.blocked)
      ? payload.blocked
          .filter((b) => isValidWatcherId(b?.watcherId))
          .map((b) => ({
            watcherId: b.watcherId.trim().toLowerCase(),
            username: b.username?.trim() || "User",
            blockedAt: Number(b.blockedAt || 0),
          }))
      : state.blockedUsers;

    const nextHandle = typeof payload.myHandle === "string" ? payload.myHandle.trim() : "";
    if (nextHandle) {
      writeCachedMyHandle(nextHandle);
    }

    set((s) => {
      const stillValidActive =
        s.activeChatPeerId && friendMap.has(s.activeChatPeerId) ? s.activeChatPeerId : null;
      return {
        presenceConnectionState: "connected",
        friends: reconciledFriends,
        blockedUsers: nextBlocked,
        incomingRequests: nextRequests,
        threadsByPeer: nextThreads,
        firstUnreadMsgIdByPeer: nextFirstUnread,
        activeChatPeerId: stillValidActive,
        ...(nextHandle ? { myHandle: nextHandle } : {}),
      };
    });

    if (maxInboxSeq > 0) {
      void presenceSendEphemeral({ type: "ackInbox", upToSeq: maxInboxSeq }).catch(() => undefined);
    }
    if (playCue && !(state.quietWhilePlaying && isMoviePlayingNow())) {
      playSoundCue("dmReceived", { moviePlaying: isMoviePlayingNow() });
    }
  },

  handlePresenceEvent: (event) => {
    const state = get();
    if (!event || typeof event !== "object") return;

    if (event.type === "handleUpdated") {
      const next = typeof event.handle === "string" ? event.handle.trim() : "";
      if (next) {
        writeCachedMyHandle(next);
        set({ myHandle: next });
      }
      return;
    }

    if (event.type === "friendPresence") {
      const wid = event.watcherId?.trim().toLowerCase();
      if (!isValidWatcherId(wid)) return;
      if (!event.online) {
        const timer = typingClearTimers.get(wid);
        if (timer !== undefined && typeof window !== "undefined") {
          window.clearTimeout(timer);
          typingClearTimers.delete(wid);
        }
      }
      set((s) => {
        const nextFriends = s.friends.map((f) =>
          f.watcherId === wid
            ? {
                ...f,
                username: event.username?.trim() || f.username,
                avatarId: event.avatarId || f.avatarId,
                online: Boolean(event.online),
                inRoom: Boolean(event.inRoom),
                mediaLabel: event.mediaLabel || "",
                lastSeenAt: Number(event.lastSeenAt || Date.now()),
                typingAt: event.online ? f.typingAt : null,
              }
            : f,
        );
        writeCachedFriends(nextFriends);
        return { friends: nextFriends };
      });
      return;
    }

    if (event.type === "friendRequest") {
      const fromId = event.fromWatcherId?.trim().toLowerCase();
      if (!isValidWatcherId(fromId)) return;
      const req: FriendRequestRecord = {
        fromWatcherId: fromId,
        fromUsername: event.fromUsername?.trim() || "Friend",
        fromAvatarId: event.fromAvatarId || "",
        sentAt: Number(event.sentAt || Date.now()),
      };
      set((s) => ({
        incomingRequests: [req, ...s.incomingRequests.filter((r) => r.fromWatcherId !== fromId)].slice(
          0,
          20,
        ),
      }));
      if (!state.dmMuted) {
        playSoundCue("friendRequest", { moviePlaying: isMoviePlayingNow() });
        if (!state.drawerOpen || state.activeChatPeerId !== null) {
          showDmPeek({
            id: `freq-${fromId}-${req.sentAt}`,
            kind: "friendRequest",
            fromWatcherId: fromId,
            fromUsername: req.fromUsername,
            fromAvatarId: req.fromAvatarId,
            preview: "Wants to add you as a friend",
            createdAt: Date.now(),
          });
        }
      }
      return;
    }

    if (event.type === "friendAccepted") {
      const rawF = event.friend;
      const wid = rawF?.watcherId?.trim().toLowerCase();
      if (!isValidWatcherId(wid)) return;
      set((s) => {
        const existing = s.friends.find((f) => f.watcherId === wid);
        const item: FriendItem = {
          watcherId: wid,
          username: rawF.username?.trim() || existing?.username || "Friend",
          avatarId: rawF.avatarId || existing?.avatarId || "",
          online: Boolean(rawF.online),
          inRoom: Boolean(rawF.inRoom),
          mediaLabel: rawF.mediaLabel || "",
          lastSeenAt: Number(rawF.lastSeenAt || Date.now()),
          unreadCount: existing?.unreadCount ?? 0,
          lastMessagePreview: existing?.lastMessagePreview ?? "",
          lastMessageAt: existing?.lastMessageAt ?? 0,
          peerReadUpToTs: existing?.peerReadUpToTs ?? 0,
          typingAt: null,
        };
        const nextFriends = [item, ...s.friends.filter((f) => f.watcherId !== wid)];
        writeCachedFriends(nextFriends);
        const nextOut = { ...s.outgoingPendingIds };
        delete nextOut[wid];
        return {
          friends: nextFriends,
          outgoingPendingIds: nextOut,
          incomingRequests: s.incomingRequests.filter((r) => r.fromWatcherId !== wid),
        };
      });
      if (!state.dmMuted) playSoundCue("friendAccepted", { moviePlaying: isMoviePlayingNow() });
      return;
    }

    if (event.type === "friendRemoved") {
      const wid = event.watcherId?.trim().toLowerCase();
      if (!isValidWatcherId(wid)) return;
      set((s) => {
        const nextFriends = s.friends.filter((f) => f.watcherId !== wid);
        writeCachedFriends(nextFriends);
        const nextUnread = { ...s.firstUnreadMsgIdByPeer };
        delete nextUnread[wid];
        return {
          friends: nextFriends,
          activeChatPeerId: s.activeChatPeerId === wid ? null : s.activeChatPeerId,
          firstUnreadMsgIdByPeer: nextUnread,
        };
      });
      return;
    }

    if (event.type === "directMessage") {
      const fromId = event.fromWatcherId?.trim().toLowerCase();
      if (!isValidWatcherId(fromId) || !event.msgId) return;
      const entry = buildIncomingDmEntry(event);
      const isViewing = isViewingPeerThread(state, fromId);
      let wasAdded = false;

      set((s) => {
        const { nextThreads, added } = appendMessageToThread(s.threadsByPeer, fromId, entry);
        wasAdded = added;
        if (!added) return s;
        const nextFriends = s.friends.map((f) =>
          f.watcherId === fromId
            ? {
                ...f,
                username: entry.sender || f.username,
                avatarId: entry.avatarId || f.avatarId,
                unreadCount: isViewing ? 0 : Math.min(99, f.unreadCount + 1),
                lastMessagePreview: formatMessagePreview(entry),
                lastMessageAt: entry.timestampMs,
                typingAt: null,
              }
            : f,
        );
        writeCachedFriends(nextFriends);
        const nextUnread =
          !isViewing && !s.firstUnreadMsgIdByPeer[fromId]
            ? { ...s.firstUnreadMsgIdByPeer, [fromId]: entry.id }
            : s.firstUnreadMsgIdByPeer;
        return { friends: nextFriends, threadsByPeer: nextThreads, firstUnreadMsgIdByPeer: nextUnread };
      });

      if (!wasAdded) return;
      persistDirectMessage(fromId, entry.sender, entry);
      if (isViewing) {
        get().markThreadRead(fromId);
      } else if (!state.dmMuted && !(state.quietWhilePlaying && isMoviePlayingNow())) {
        const now = Date.now();
        const prevCueAt = lastDmCueAtByPeer.get(fromId) ?? 0;
        if (now - prevCueAt >= BURST_COALESCE_WINDOW_MS) {
          lastDmCueAtByPeer.set(fromId, now);
          playSoundCue("dmReceived", { moviePlaying: isMoviePlayingNow() });
        }
        showDmPeek({
          id: `dm-peer-${fromId}`,
          kind: "dm",
          fromWatcherId: fromId,
          fromUsername: entry.sender,
          fromAvatarId: entry.avatarId,
          preview: formatMessagePreview(entry) || "Sent you a message",
          createdAt: now,
        });
      }
      return;
    }

    if (event.type === "dmKnock") {
      const fromId = event.fromWatcherId?.trim().toLowerCase();
      if (!isValidWatcherId(fromId)) return;
      const friend = state.friends.find((f) => f.watcherId === fromId);
      if (!friend) return;
      if (!state.dmMuted && !(state.quietWhilePlaying && isMoviePlayingNow())) {
        playSoundCue("knockReceived", { moviePlaying: isMoviePlayingNow() });
        showDmPeek({
          id: `knock-${fromId}`,
          kind: "knock",
          fromWatcherId: fromId,
          fromUsername: event.fromUsername?.trim() || friend.username,
          fromAvatarId: event.fromAvatarId || friend.avatarId,
          preview: "Wants to join your Watch Party",
          createdAt: Date.now(),
        });
      }
      return;
    }

    if (event.type === "dmTyping") {
      const fromId = event.fromWatcherId?.trim().toLowerCase();
      if (!isValidWatcherId(fromId)) return;
      set((s) => ({
        friends: s.friends.map((f) =>
          f.watcherId === fromId
            ? { ...f, typingAt: event.isTyping ? Date.now() : null }
            : f,
        ),
      }));
      if (event.isTyping) scheduleTypingClear(fromId);
      return;
    }

    if (event.type === "dmRead") {
      const fromId = event.fromWatcherId?.trim().toLowerCase();
      if (!isValidWatcherId(fromId)) return;
      const upToTs = Number(event.upToTs || 0);
      if (upToTs <= 0) return;
      set((s) => {
        const nextFriends = s.friends.map((f) =>
          f.watcherId === fromId
            ? { ...f, peerReadUpToTs: Math.max(f.peerReadUpToTs, upToTs) }
            : f,
        );
        const curThread = s.threadsByPeer[fromId];
        const nextThreads = curThread
          ? {
              ...s.threadsByPeer,
              [fromId]: {
                ...curThread,
                messages: curThread.messages.map((m) =>
                  m.isSelf && m.timestampMs <= upToTs && m.delivery !== "failed"
                    ? { ...m, delivery: "read" as const }
                    : m,
                ),
              },
            }
          : s.threadsByPeer;
        writeCachedFriends(nextFriends);
        return { friends: nextFriends, threadsByPeer: nextThreads };
      });
      return;
    }

    if (event.type === "dmReaction") {
      const fromId = event.fromWatcherId?.trim().toLowerCase();
      if (!isValidWatcherId(fromId) || !event.msgId || !event.emoji) return;
      const actor =
        state.friends.find((f) => f.watcherId === fromId)?.username || "Friend";
      set((s) => {
        const curThread = s.threadsByPeer[fromId];
        if (!curThread) return s;
        return {
          threadsByPeer: {
            ...s.threadsByPeer,
            [fromId]: {
              ...curThread,
              messages: curThread.messages.map((m) => {
                if (m.id !== event.msgId) return m;
                const existing = m.reactions[event.emoji] ?? [];
                const nextList = event.added
                  ? existing.includes(actor)
                    ? existing
                    : [...existing, actor]
                  : existing.filter((u) => u !== actor);
                const nextReactions = { ...m.reactions };
                if (nextList.length > 0) nextReactions[event.emoji] = nextList;
                else delete nextReactions[event.emoji];
                return { ...m, reactions: nextReactions };
              }),
            },
          },
        };
      });
      persistDirectMessageReaction(
        fromId,
        actor,
        event.msgId,
        event.emoji,
        actor,
        Boolean(event.added),
      );
      return;
    }

    if (event.type === "dmEdit") {
      const fromId = event.fromWatcherId?.trim().toLowerCase();
      const nextText = typeof event.text === "string" ? event.text.trim().slice(0, 1000) : "";
      if (!isValidWatcherId(fromId) || !event.msgId || !nextText) return;
      const actor =
        state.friends.find((f) => f.watcherId === fromId)?.username || "Friend";
      const editedAtMs = Number(event.editedAtMs || Date.now());
      const hadThreadInMemory = Boolean(state.threadsByPeer[fromId]?.loaded);
      let updated = false;
      set((s) => {
        const curThread = s.threadsByPeer[fromId];
        if (!curThread) return s;
        const nextMsgs = curThread.messages.map((m) => {
          if (m.id !== event.msgId || m.isSelf || m.kind !== "text") return m;
          updated = true;
          return { ...m, text: nextText, editedAtMs };
        });
        if (!updated) return s;
        const nextFriends = syncFriendPreviewFromMessages(s.friends, fromId, nextMsgs);
        writeCachedFriends(nextFriends);
        return {
          friends: nextFriends,
          threadsByPeer: {
            ...s.threadsByPeer,
            [fromId]: { ...curThread, messages: nextMsgs },
          },
        };
      });
      if (updated || !hadThreadInMemory) {
        persistDirectMessageEdit(fromId, actor, event.msgId, nextText, editedAtMs);
      }
      return;
    }

    if (event.type === "dmDelete") {
      const fromId = event.fromWatcherId?.trim().toLowerCase();
      if (!isValidWatcherId(fromId) || !event.msgId) return;
      const actor =
        state.friends.find((f) => f.watcherId === fromId)?.username || "Friend";
      const hadThreadInMemory = Boolean(state.threadsByPeer[fromId]?.loaded);
      let removed = false;
      set((s) => {
        const curThread = s.threadsByPeer[fromId];
        if (!curThread) return s;
        const nextMsgs = curThread.messages.filter((m) => {
          if (m.id === event.msgId && !m.isSelf) {
            removed = true;
            return false;
          }
          return true;
        });
        if (!removed) return s;
        const nextFriends = syncFriendPreviewFromMessages(s.friends, fromId, nextMsgs);
        writeCachedFriends(nextFriends);
        return {
          friends: nextFriends,
          threadsByPeer: {
            ...s.threadsByPeer,
            [fromId]: { ...curThread, messages: nextMsgs },
          },
        };
      });
      if (removed || !hadThreadInMemory) {
        persistDirectMessageDelete(fromId, actor, event.msgId);
      }
    }
  },

  rotateMyHandle: async () => {
    let prevTag = "";
    try {
      prevTag = getOrCreateWatcherIdentity().friendTag;
    } catch {
      prevTag = "";
    }
    try {
      const updatedIdentity = await rotateFriendTag();
      const res = await presenceRpc<{
        ok?: boolean;
        handle?: string;
        friendTag?: string;
      }>({
        type: "rotateHandle",
        friendTag: updatedIdentity.friendTag,
      });
      if (res?.ok && res.handle) {
        writeCachedMyHandle(res.handle);
        set({ myHandle: res.handle });
        if (
          res.friendTag &&
          isValidFriendTag(res.friendTag) &&
          res.friendTag !== updatedIdentity.friendTag
        ) {
          await updateStoredFriendTag(res.friendTag);
        }
        return true;
      }
      if (prevTag) {
        await updateStoredFriendTag(prevTag).catch(() => undefined);
      }
      return false;
    } catch {
      if (prevTag) {
        await updateStoredFriendTag(prevTag).catch(() => undefined);
      }
      return false;
    }
  },

  sendFriendRequest: async ({ code, watcherId, friendTag }) => {
    let targetId = watcherId?.trim().toLowerCase() ?? "";
    let tag = friendTag?.trim().toLowerCase() ?? "";
    let handleQuery = "";

    if (code) {
      const normalizedHandle = normalizeFriendHandle(code);
      if (normalizedHandle) {
        const myNormalized = normalizeFriendHandle(get().myHandle);
        if (myNormalized && myNormalized === normalizedHandle) {
          return { ok: false, reason: "cannotAddSelf" };
        }
        handleQuery = normalizedHandle;
      } else {
        const decoded = decodeFriendCode(code);
        if (!decoded) {
          return { ok: false, reason: "invalidCode" };
        }
        targetId = decoded.watcherId;
        tag = decoded.friendTag;
      }
    }

    if (!handleQuery) {
      if (!isValidWatcherId(targetId) || !isValidFriendTag(tag)) {
        return { ok: false, reason: "invalidCode" };
      }

      try {
        const self = getOrCreateWatcherIdentity();
        if (self.watcherId === targetId) {
          return { ok: false, reason: "cannotAddSelf" };
        }
      } catch {
        // Ignore in mocked test storage
      }
    }

    try {
      const res = await presenceRpc<{
        ok?: boolean;
        status?: string;
        reason?: string;
        targetId?: string;
        peer?: FriendPresenceRecord;
      }>(
        handleQuery
          ? { type: "sendFriendRequest", handle: handleQuery }
          : {
              type: "sendFriendRequest",
              targetId,
              ...(tag ? { friendTag: tag } : {}),
            },
      );

      const resolvedTargetId =
        typeof res?.targetId === "string" && isValidWatcherId(res.targetId)
          ? res.targetId.trim().toLowerCase()
          : targetId;

      if (res?.ok && (res.status === "accepted" || res.status === "alreadyFriends") && res.peer) {
        get().handlePresenceEvent({ type: "friendAccepted", friend: res.peer });
      } else if (res?.ok && resolvedTargetId) {
        set((s) => ({
          outgoingPendingIds: { ...s.outgoingPendingIds, [resolvedTargetId]: true },
        }));
        if (!get().dmMuted) {
          playSoundCue("friendRequestSent", { moviePlaying: isMoviePlayingNow() });
        }
      }
      return {
        ok: Boolean(res?.ok),
        status: res?.status ?? null,
        reason: res?.reason ?? null,
      };
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : "offline" };
    }
  },

  respondFriendRequest: async (fromWatcherId, action) => {
    const cleanId = fromWatcherId.trim().toLowerCase();
    if (!isValidWatcherId(cleanId)) return false;

    try {
      const prevReq = get().incomingRequests.find((r) => r.fromWatcherId === cleanId);
      const res = await presenceRpc<{
        ok?: boolean;
        action?: string;
        reason?: string;
        friend?: FriendPresenceRecord;
      }>({
        type: "respondFriendRequest",
        fromWatcherId: cleanId,
        action,
      });

      const shouldRemoveReq = Boolean(
        res?.ok || res?.reason === "notFound" || res?.reason === "blocked",
      );

      set((s) => {
        const nextReq = shouldRemoveReq
          ? s.incomingRequests.filter((r) => r.fromWatcherId !== cleanId)
          : s.incomingRequests;
        if (res?.ok && action === "accept" && res.friend) {
          const item: FriendItem = {
            watcherId: cleanId,
            username: res.friend.username?.trim() || "Friend",
            avatarId: res.friend.avatarId || "",
            online: Boolean(res.friend.online),
            inRoom: Boolean(res.friend.inRoom),
            mediaLabel: res.friend.mediaLabel || "",
            lastSeenAt: Number(res.friend.lastSeenAt || Date.now()),
            unreadCount: 0,
            lastMessagePreview: "",
            lastMessageAt: 0,
            peerReadUpToTs: 0,
            typingAt: null,
          };
          const nextFriends = [item, ...s.friends.filter((f) => f.watcherId !== cleanId)];
          writeCachedFriends(nextFriends);
          return { incomingRequests: nextReq, friends: nextFriends };
        }
        if (res?.ok && action === "block") {
          const entry: BlockedUserRecord = {
            watcherId: cleanId,
            username: prevReq?.fromUsername?.trim() || "User",
            blockedAt: Date.now(),
          };
          return {
            incomingRequests: nextReq,
            blockedUsers: [entry, ...s.blockedUsers.filter((b) => b.watcherId !== cleanId)],
          };
        }
        return { incomingRequests: nextReq };
      });
      if (res?.ok && !get().dmMuted) {
        if (action === "accept" && res.friend) {
          playSoundCue("friendAccepted", { moviePlaying: isMoviePlayingNow() });
        } else if (action === "decline" || action === "block") {
          playSoundCue("friendDeclined", { moviePlaying: isMoviePlayingNow() });
        }
      }
      return Boolean(res?.ok);
    } catch {
      return false;
    }
  },

  removeOrBlockFriend: async (targetId, block = false) => {
    const cleanId = targetId.trim().toLowerCase();
    if (!isValidWatcherId(cleanId)) return false;

    try {
      const prevFriend = get().friends.find((f) => f.watcherId === cleanId);
      const res = await presenceRpc<{ ok?: boolean }>({
        type: "removeFriend",
        targetId: cleanId,
        block,
      });
      if (!res?.ok) return false;
      set((s) => {
        const nextFriends = s.friends.filter((f) => f.watcherId !== cleanId);
        writeCachedFriends(nextFriends);
        const nextBlocked = block
          ? [
              {
                watcherId: cleanId,
                username: prevFriend?.username?.trim() || "User",
                blockedAt: Date.now(),
              },
              ...s.blockedUsers.filter((b) => b.watcherId !== cleanId),
            ]
          : s.blockedUsers;
        return {
          friends: nextFriends,
          blockedUsers: nextBlocked,
          activeChatPeerId: s.activeChatPeerId === cleanId ? null : s.activeChatPeerId,
        };
      });
      return true;
    } catch {
      return false;
    }
  },

  unblockUser: async (targetId) => {
    const cleanId = targetId.trim().toLowerCase();
    if (!isValidWatcherId(cleanId)) return false;
    try {
      const res = await presenceRpc<{ ok?: boolean }>({
        type: "unblockUser",
        targetId: cleanId,
      });
      if (!res?.ok) return false;
      set((s) => ({
        blockedUsers: s.blockedUsers.filter((b) => b.watcherId !== cleanId),
      }));
      return true;
    } catch {
      return false;
    }
  },

  sendDirectMessage: async (targetId, rawText, replyToId) => {
    const cleanId = targetId.trim().toLowerCase();
    const text = rawText.trim().slice(0, 1000);
    if (!isValidWatcherId(cleanId) || !text) return false;

    const app = useAppStore.getState();
    const sync = useSyncStore.getState();
    const selfName = resolveEffectiveUsername(sync.status, app.username);
    const friend = get().friends.find((f) => f.watcherId === cleanId);
    const msgId = `dm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const nowMs = Date.now();

    const optimistic: DirectMessageEntry = {
      id: msgId,
      sender: selfName,
      avatarId: app.avatarId,
      text,
      replyToId: replyToId ?? null,
      isSelf: true,
      timestampMs: nowMs,
      reactions: {},
      kind: "text",
      delivery: "sending",
    };

    set((s) => {
      const { nextThreads } = appendMessageToThread(s.threadsByPeer, cleanId, optimistic);
      const nextFriends = s.friends.map((f) =>
        f.watcherId === cleanId
          ? {
              ...f,
              lastMessagePreview: formatMessagePreview(optimistic),
              lastMessageAt: nowMs,
            }
          : f,
      );
      writeCachedFriends(nextFriends);
      return { threadsByPeer: nextThreads, friends: nextFriends };
    });

    try {
      const res = await presenceRpc<{
        delivered?: boolean;
        online?: boolean;
        queued?: boolean;
      }>({
        type: "sendDirectMessage",
        targetId: cleanId,
        msgId,
        text,
        replyToId: replyToId ?? undefined,
        kind: "text",
      });

      const finalStatus = res?.delivered
        ? res.online
          ? ("delivered" as const)
          : ("queued" as const)
        : ("failed" as const);

      set((s) => ({
        threadsByPeer: updateMessageDelivery(s.threadsByPeer, cleanId, msgId, finalStatus),
      }));

      if (res?.delivered) {
        playSoundCue("dmSent", { moviePlaying: isMoviePlayingNow() });
        persistDirectMessage(cleanId, friend?.username || "Friend", {
          ...optimistic,
          delivery: finalStatus,
        });
        return true;
      }
      return false;
    } catch {
      set((s) => ({
        threadsByPeer: updateMessageDelivery(s.threadsByPeer, cleanId, msgId, "failed"),
      }));
      return false;
    }
  },

  retryDirectMessage: async (targetId, failedMsgId) => {
    const cleanId = targetId.trim().toLowerCase();
    const cur = get().threadsByPeer[cleanId];
    const target = cur?.messages.find((m) => m.id === failedMsgId && m.delivery === "failed");
    if (!cur || !target) return false;
    set((s) => {
      const thread = s.threadsByPeer[cleanId];
      if (!thread) return s;
      return {
        threadsByPeer: {
          ...s.threadsByPeer,
          [cleanId]: {
            ...thread,
            messages: thread.messages.filter((m) => m.id !== failedMsgId),
          },
        },
      };
    });
    if (target.kind === "partyInvite") {
      return get().sendPartyInviteInDm(cleanId);
    }
    return get().sendDirectMessage(cleanId, target.text, target.replyToId);
  },

  sendPartyInviteInDm: async (targetId) => {
    const cleanId = targetId.trim().toLowerCase();
    if (!isValidWatcherId(cleanId)) return false;
    if (pendingPartyInviteTargets.has(cleanId)) return false;
    pendingPartyInviteTargets.add(cleanId);

    try {
      let app = useAppStore.getState();
      let roomCode = app.roomCode.trim();
      const createdNewRoom = app.screen !== "room" || !roomCode;
      let releaseTransition: (() => void) | null = null;
      let confirmed;
      try {
        if (createdNewRoom) {
          releaseTransition = roomTransitionGuard.tryAcquire();
          if (!releaseTransition) {
            return false;
          }
          roomCode = String(Math.floor(100000 + Math.random() * 900000));
          app.enterRoom(roomCode, false, false, true);
          set({ drawerOpen: false });
        }

        confirmed = await waitForConfirmedRoomConnection({
          getSnapshot: () => {
            const a = useAppStore.getState();
            const s = useSyncStore.getState();
            return {
              inRoom: a.screen === "room",
              roomCode: a.roomCode,
              syncState: s.status.state,
            };
          },
          subscribe: (listener) => {
            const unsubApp = useAppStore.subscribe(listener);
            const unsubSync = useSyncStore.subscribe(listener);
            return () => {
              unsubApp();
              unsubSync();
            };
          },
        });
      } finally {
        releaseTransition?.();
        releaseTransition = null;
      }
      if (!confirmed.ok) {
        return false;
      }

      app = useAppStore.getState();
      roomCode = confirmed.roomCode;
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
      const mediaTitle =
        (activeItem
          ? activeItem.episodeBadge
            ? `${activeItem.episodeBadge} · ${activeItem.cleanTitle}`
            : activeItem.cleanTitle.trim()
          : "") ||
        app.selectedFileName?.replace(/\.[^.]+$/, "").trim() ||
        "";
      const selfName = resolveEffectiveUsername(sync.status, app.username);
      const friend = get().friends.find((f) => f.watcherId === cleanId);

      const inviteTicket: DmPartyInviteTicket = {
        roomName: roomCode,
        roomNickname: recentRoom?.nickname?.trim() || "",
        literalRoom: app.literalRoom,
        serverHost: app.serverEndpoint || CLOUD_ENDPOINT,
        mediaTitle: mediaTitle.slice(0, 80),
        roomPassword: app.serverPassword || "",
      };

      const msgId = `dmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const nowMs = Date.now();
      const entry: DirectMessageEntry = {
        id: msgId,
        sender: selfName,
        avatarId: app.avatarId,
        text: "",
        isSelf: true,
        timestampMs: nowMs,
        reactions: {},
        kind: "partyInvite",
        invite: inviteTicket,
        delivery: "sending",
      };

      set((s) => {
        const { nextThreads } = appendMessageToThread(s.threadsByPeer, cleanId, entry);
        const nextFriends = s.friends.map((f) =>
          f.watcherId === cleanId
            ? {
                ...f,
                lastMessagePreview: formatMessagePreview(entry),
                lastMessageAt: nowMs,
              }
            : f,
        );
        writeCachedFriends(nextFriends);
        return { threadsByPeer: nextThreads, friends: nextFriends };
      });

      try {
        const res = await presenceRpc<{
          delivered?: boolean;
          online?: boolean;
        }>({
          type: "sendDirectMessage",
          targetId: cleanId,
          msgId,
          text: "",
          kind: "partyInvite",
          invite: inviteTicket,
        });

        const finalStatus = res?.delivered
          ? res.online
            ? ("delivered" as const)
            : ("queued" as const)
          : ("failed" as const);

        set((s) => ({
          threadsByPeer: updateMessageDelivery(s.threadsByPeer, cleanId, msgId, finalStatus),
        }));

        if (res?.delivered) {
          playSoundCue("inviteSent");
          persistDirectMessage(cleanId, friend?.username || "Friend", {
            ...entry,
            delivery: finalStatus,
          });
          return true;
        }
        return false;
      } catch {
        set((s) => ({
          threadsByPeer: updateMessageDelivery(s.threadsByPeer, cleanId, msgId, "failed"),
        }));
        return false;
      }
    } finally {
      pendingPartyInviteTargets.delete(cleanId);
    }
  },

  acceptDmPartyInvite: async (invite, msgId) => {
    if (!invite?.roomName) return;
    const ephemPassword =
      invite.roomPassword || (msgId ? liveTicketPasswords.get(msgId) : undefined);
    const joined = await joinRoomFromInviteDetails({
      roomName: invite.roomName,
      literalRoom: Boolean(invite.literalRoom),
      serverHost: invite.serverHost,
      roomPassword: ephemPassword,
    });
    if (joined) {
      if (msgId) liveTicketPasswords.delete(msgId);
      set({ drawerOpen: false, soloLoungeOpen: false, sidebarMode: "party" });
    }
  },

  toggleDmReaction: (peerId, msgId, emoji) => {
    const cleanId = peerId.trim().toLowerCase();
    const curThread = get().threadsByPeer[cleanId];
    if (!curThread) return;
    const app = useAppStore.getState();
    const selfName = resolveEffectiveUsername(useSyncStore.getState().status, app.username);
    const friendName =
      get().friends.find((f) => f.watcherId === cleanId)?.username || "Friend";
    let addedResult = true;

    set((s) => {
      const thread = s.threadsByPeer[cleanId];
      if (!thread) return s;
      return {
        threadsByPeer: {
          ...s.threadsByPeer,
          [cleanId]: {
            ...thread,
            messages: thread.messages.map((m) => {
              if (m.id !== msgId) return m;
              const existing = m.reactions[emoji] ?? [];
              const hasSelf = existing.includes(selfName);
              addedResult = !hasSelf;
              const nextList = hasSelf
                ? existing.filter((u) => u !== selfName)
                : [...existing, selfName];
              const nextReactions = { ...m.reactions };
              if (nextList.length > 0) nextReactions[emoji] = nextList;
              else delete nextReactions[emoji];
              return { ...m, reactions: nextReactions };
            }),
          },
        },
      };
    });

    persistDirectMessageReaction(cleanId, friendName, msgId, emoji, selfName, addedResult);
    void presenceSendEphemeral({
      type: "dmReaction",
      targetId: cleanId,
      msgId,
      emoji,
      added: addedResult,
    }).catch(() => undefined);
  },

  editDirectMessage: (peerId, msgId, newText) => {
    const cleanId = peerId.trim().toLowerCase();
    const cleanText = newText.replace(/\r\n?/g, "\n").trim().slice(0, 1000);
    if (!isValidWatcherId(cleanId) || !msgId || !cleanText) return false;
    const thread = get().threadsByPeer[cleanId];
    const target = thread?.messages.find(
      (m) => m.id === msgId && m.isSelf && m.kind === "text" && m.delivery !== "failed",
    );
    if (!target || target.text === cleanText) return false;

    const editedAtMs = Date.now();
    const friendName =
      get().friends.find((f) => f.watcherId === cleanId)?.username || "Friend";

    set((s) => {
      const cur = s.threadsByPeer[cleanId];
      if (!cur) return s;
      const nextMsgs = cur.messages.map((m) =>
        m.id === msgId ? { ...m, text: cleanText, editedAtMs } : m,
      );
      const nextFriends = syncFriendPreviewFromMessages(s.friends, cleanId, nextMsgs);
      writeCachedFriends(nextFriends);
      return {
        friends: nextFriends,
        threadsByPeer: {
          ...s.threadsByPeer,
          [cleanId]: { ...cur, messages: nextMsgs },
        },
      };
    });

    persistDirectMessageEdit(cleanId, friendName, msgId, cleanText, editedAtMs);
    void presenceSendEphemeral({
      type: "dmEdit",
      targetId: cleanId,
      msgId,
      text: cleanText,
    }).catch(() => undefined);
    return true;
  },

  deleteDirectMessage: (peerId, msgId) => {
    const cleanId = peerId.trim().toLowerCase();
    if (!isValidWatcherId(cleanId) || !msgId) return false;
    const thread = get().threadsByPeer[cleanId];
    const target = thread?.messages.find((m) => m.id === msgId && m.isSelf);
    if (!target) return false;

    const friendName =
      get().friends.find((f) => f.watcherId === cleanId)?.username || "Friend";

    set((s) => {
      const cur = s.threadsByPeer[cleanId];
      if (!cur) return s;
      const nextMsgs = cur.messages.filter((m) => m.id !== msgId);
      const nextFriends = syncFriendPreviewFromMessages(s.friends, cleanId, nextMsgs);
      writeCachedFriends(nextFriends);
      return {
        friends: nextFriends,
        threadsByPeer: {
          ...s.threadsByPeer,
          [cleanId]: { ...cur, messages: nextMsgs },
        },
      };
    });

    persistDirectMessageDelete(cleanId, friendName, msgId);
    if (target.delivery !== "failed") {
      void presenceSendEphemeral({
        type: "dmDelete",
        targetId: cleanId,
        msgId,
      }).catch(() => undefined);
    }
    return true;
  },

  notifyTyping: (peerId) => {
    const cleanId = peerId.trim().toLowerCase();
    const friend = get().friends.find((f) => f.watcherId === cleanId);
    if (!friend || !friend.online) return;
    const now = Date.now();
    const prev = typingSentAtByPeer.get(cleanId) ?? 0;
    if (now - prev < TYPING_THROTTLE_MS) return;
    typingSentAtByPeer.set(cleanId, now);
    void presenceSendEphemeral({
      type: "dmTyping",
      targetId: cleanId,
      isTyping: true,
    }).catch(() => undefined);
  },

  markThreadRead: (peerId) => {
    const cleanId = peerId.trim().toLowerCase();
    const friend = get().friends.find((f) => f.watcherId === cleanId);
    if (!friend || !friend.online) return;
    const thread = get().threadsByPeer[cleanId];
    const latestTs =
      thread && thread.messages.length > 0
        ? thread.messages[thread.messages.length - 1].timestampMs
        : Date.now();
    void presenceSendEphemeral({
      type: "dmRead",
      targetId: cleanId,
      upToTs: latestTs,
    }).catch(() => undefined);
  },
}));
