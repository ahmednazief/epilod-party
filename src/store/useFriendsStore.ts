import { create } from "zustand";
import { getLocale } from "../i18n";
import {
  clearDmHistory,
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
  presenceAckMedia,
  rotateFriendTag,
  updateStoredFriendTag,
  type BlockedUserRecord,
  type DirectMediaMeta,
  type DmPartyInviteTicket,
  type FriendPresenceRecord,
  type FriendRequestRecord,
  type IncomingDirectMessagePayload,
  type OutboundFriendRequestRecord,
  type PresenceConnectionState,
  type PresenceEventPayload,
  type PresenceReadyPayload,
  type WatcherBadgeTier,
} from "../lib/presence";
import { dmMediaCacheGet, dmMediaCachePut } from "../lib/chatImages";
import {
  decryptDmFromPeer,
  encryptDmForPeer,
  getOrCreateLocalDmEcdhKeyPair,
  getPeerEcdhPublicKey,
  isEncryptedDmText,
  rememberVerifiedPeerEcdhPublicKey,
  signLocalDmEcdhPublicKey,
} from "../lib/dmCrypto";

const ecdhKeySentToPeers = new Set<string>();

export function clearEcdhAdvertisementCache(): void {
  ecdhKeySentToPeers.clear();
  publishedDmEcdhSignature = "";
}

let publishedDmEcdhSignature = "";
export function publishLocalDmEcdhKey(): void {
  void (async () => {
    const id = await initWatcherIdentity().catch(() => null);
    if (!id?.watcherId) return;
    const kp = await getOrCreateLocalDmEcdhKeyPair().catch(() => null);
    if (!kp) return;
    const sig = await signLocalDmEcdhPublicKey(id.watcherId, kp.publicKeyJwk);
    if (!sig || sig === publishedDmEcdhSignature) return;
    publishedDmEcdhSignature = sig;
    await presenceSendEphemeral({
      type: "publishDmEcdhKey",
      jwk: kp.publicKeyJwk,
      sig,
    });
  })().catch(() => {
    publishedDmEcdhSignature = "";
  });
}

function advertiseDmEcdhKeyToPeer(targetId: string): void {
  const clean = targetId.trim().toLowerCase();
  if (!clean || ecdhKeySentToPeers.has(clean)) return;
  ecdhKeySentToPeers.add(clean);
  void (async () => {
    const id = await initWatcherIdentity().catch(() => null);
    const kp = await getOrCreateLocalDmEcdhKeyPair();
    const sig = id?.watcherId
      ? await signLocalDmEcdhPublicKey(id.watcherId, kp.publicKeyJwk)
      : null;
    if (!sig) {
      ecdhKeySentToPeers.delete(clean);
      return;
    }
    await presenceSendEphemeral({
      type: "dmEcdhKey",
      targetId: clean,
      jwk: kp.publicKeyJwk,
      sig,
    });
  })().catch(() => {
    ecdhKeySentToPeers.delete(clean);
  });
}
import { findDmSticker } from "../lib/dmStickers";
import { initWatcherIdentity } from "../lib/presence";
import { playSoundCue } from "../lib/soundEffects";
import { formatCleanMediaLabel } from "../lib/playlist";
import {
  buildWatchTogetherCardPayload,
  formatWatchTogetherDuration,
  sanitizeWatchTogetherCardPayload,
  type WatchTogetherCardPayload,
} from "../lib/watchTogether";
import { useWatchTogetherStore } from "./useWatchTogetherStore";
import {
  roomTransitionGuard,
  waitForConfirmedRoomConnection,
} from "../lib/roomSessionLogic";
import { resolveEffectiveUsername } from "../lib/syncController";
import { CLOUD_ENDPOINT } from "../lib/syncStatusDisplay";
import { useAppStore } from "./useAppStore";
import { useChatStore } from "./useChatStore";
import { useNotificationPrefsStore } from "./useNotificationPrefsStore";
import { useNotificationStore } from "./useNotificationStore";
import { shouldShowDmPeek } from "../lib/notificationPrefs";
import { usePlayerStore } from "./usePlayerStore";
import { usePlaylistStore } from "./usePlaylistStore";
import {
  buildRecentRoomId,
  useRecentRoomsStore,
} from "./useRecentRoomsStore";
import { joinRoomFromInviteDetails } from "./useRecentWatchersStore";
import { useSyncStore } from "./useSyncStore";

const FRIENDS_CACHE_KEY = "ep.friendsCache.v1";
const FRIENDS_CACHE_OWNER_KEY = "ep.friendsCacheOwner.v1";
const MY_HANDLE_KEY = "ep.myHandle.v1";
const MUTE_DM_KEY = "ep.muteDmNotifications";
const MUTE_DM_SOUNDS_KEY = "ep.dmSoundsMuted.v1";
const PRIVACY_STORAGE_KEY = "ep.presencePrivacy.v1";
const AVAILABILITY_STORAGE_KEY = "ep.presenceAvailability.v1";
const CUSTOM_STATUS_STORAGE_KEY = "ep.presenceCustomStatus.v1";
const QUIET_PLAYING_KEY = "ep.dmQuietWhilePlaying.v1";
const DM_DRAFTS_KEY = "ep.dmDrafts.v1";
const FRIEND_PREFS_KEY = "ep.friendPrefs.v1";
const DM_BOOKMARKS_KEY = "ep.dmBookmarks.v1";
const FIRST_UNREAD_KEY = "ep.firstUnreadByPeer.v1";
const DM_OUTBOX_KEY = "ep.dmOutbox.v1";
const MAX_OUTBOX_ITEMS = 30;
const OUTBOX_TTL_MS = 24 * 3_600_000;
const MAX_CACHED_FRIENDS = 60;
const MAX_THREAD_MESSAGES = 120;
const TYPING_THROTTLE_MS = 5_000;
const TYPING_EXPIRY_MS = 6_000;
const DM_READ_DEBOUNCE_MS = 1_200;
const BURST_COALESCE_WINDOW_MS = 15_000;
const pendingPartyInviteTargets = new Set<string>();
const pendingWatchCardTargets = new Set<string>();
const lastWatchCardSentAtByPeer = new Map<string, number>();
const WATCH_CARD_COOLDOWN_MS = 3000;
const lastSentReadTsByPeer = new Map<string, number>();
const pendingReadByPeer = new Map<string, { timer: number | null; upToTs: number }>();

function sendDmReadNow(cleanId: string, upToTs: number): void {
  const prevSent = lastSentReadTsByPeer.get(cleanId) ?? 0;
  if (upToTs <= prevSent) return;
  lastSentReadTsByPeer.set(cleanId, upToTs);
  void presenceSendEphemeral({
    type: "dmRead",
    targetId: cleanId,
    upToTs,
  }).catch(() => undefined);
}

export function flushPendingDmReads(peerId?: string): void {
  if (peerId) {
    const cleanId = peerId.trim().toLowerCase();
    const pending = pendingReadByPeer.get(cleanId);
    if (!pending) return;
    if (pending.timer !== null && typeof window !== "undefined") {
      window.clearTimeout(pending.timer);
    }
    pendingReadByPeer.delete(cleanId);
    sendDmReadNow(cleanId, pending.upToTs);
    return;
  }
  for (const [cleanId, pending] of Array.from(pendingReadByPeer.entries())) {
    if (pending.timer !== null && typeof window !== "undefined") {
      window.clearTimeout(pending.timer);
    }
    pendingReadByPeer.delete(cleanId);
    sendDmReadNow(cleanId, pending.upToTs);
  }
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("beforeunload", () => flushPendingDmReads());
  window.addEventListener("pagehide", () => flushPendingDmReads());
}
const KNOCK_COOLDOWN_MS = 20_000;

export type PresencePrivacyMode = "public" | "private" | "invisible";

export interface LocalFriendPrefs {
  pinned?: boolean;
  muted?: boolean;
  nickname?: string;
  notifyOnline?: boolean;
  closeFriend?: boolean;
  verifiedSafetyKey?: boolean;
}

function readDraftsFromStorage(): Record<string, string> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(DM_DRAFTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed).slice(0, 20)) {
      if (isValidWatcherId(k) && typeof v === "string" && v.length > 0) {
        out[k.toLowerCase()] = v.slice(0, 1000);
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeDraftsToStorage(drafts: Record<string, string>): void {
  if (typeof localStorage === "undefined") return;
  try {
    const compact: Record<string, string> = {};
    let count = 0;
    for (const [k, v] of Object.entries(drafts)) {
      if (!v) continue;
      compact[k] = v.slice(0, 1000);
      count++;
      if (count >= 20) break;
    }
    localStorage.setItem(DM_DRAFTS_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage quota restrictions
  }
}

function readFriendPrefsFromStorage(): Record<string, LocalFriendPrefs> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(FRIEND_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, LocalFriendPrefs> = {};
    for (const [k, v] of Object.entries(parsed).slice(0, MAX_CACHED_FRIENDS)) {
      if (!isValidWatcherId(k) || !v || typeof v !== "object") continue;
      const obj = v as Record<string, unknown>;
      out[k.toLowerCase()] = {
        pinned: Boolean(obj.pinned),
        muted: Boolean(obj.muted),
        nickname: typeof obj.nickname === "string" ? obj.nickname.slice(0, 32) : undefined,
        notifyOnline: Boolean(obj.notifyOnline),
        closeFriend: Boolean(obj.closeFriend),
        verifiedSafetyKey: Boolean(obj.verifiedSafetyKey),
      };
    }
    return out;
  } catch {
    return {};
  }
}

function writeFriendPrefsToStorage(prefs: Record<string, LocalFriendPrefs>): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(FRIEND_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota restrictions
  }
}

function readBookmarksFromStorage(): Record<string, string[]> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(DM_BOOKMARKS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed).slice(0, MAX_CACHED_FRIENDS)) {
      if (!isValidWatcherId(k) || !Array.isArray(v)) continue;
      const ids = v.filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, 50);
      if (ids.length > 0) out[k.toLowerCase()] = ids;
    }
    return out;
  } catch {
    return {};
  }
}

function writeBookmarksToStorage(bookmarks: Record<string, string[]>): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(DM_BOOKMARKS_KEY, JSON.stringify(bookmarks));
  } catch {
    // Ignore storage quota restrictions
  }
}

function readFirstUnreadFromStorage(): Record<string, string> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(FIRST_UNREAD_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed).slice(0, MAX_CACHED_FRIENDS)) {
      if (isValidWatcherId(k) && typeof v === "string" && v.length > 0) {
        out[k.toLowerCase()] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeFirstUnreadToStorage(map: Record<string, string>): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(FIRST_UNREAD_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage restrictions
  }
}

type OutboxItem =
  | {
      id: string;
      kind: "sendText";
      targetId: string;
      msgId: string;
      text: string;
      replyToId?: string | null;
      createdAt: number;
    }
  | {
      id: string;
      kind: "dmEdit";
      targetId: string;
      msgId: string;
      text: string;
      createdAt: number;
    }
  | {
      id: string;
      kind: "dmDelete";
      targetId: string;
      msgId: string;
      createdAt: number;
    }
  | {
      id: string;
      kind: "dmReaction";
      targetId: string;
      msgId: string;
      emoji: string;
      added: boolean;
      createdAt: number;
    };

function readOutboxFromStorage(): OutboxItem[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(DM_OUTBOX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - OUTBOX_TTL_MS;
    return parsed
      .filter((x) => x && typeof x === "object" && Number(x.createdAt || 0) >= cutoff)
      .slice(0, MAX_OUTBOX_ITEMS);
  } catch {
    return [];
  }
}

function writeOutboxToStorage(items: OutboxItem[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(DM_OUTBOX_KEY, JSON.stringify(items.slice(-MAX_OUTBOX_ITEMS)));
  } catch {
    // Ignore storage restrictions
  }
}

let clockOffsetMs = 0;
function serverNowMs(): number {
  return Date.now() + clockOffsetMs;
}
let outboxDraining = false;

function enqueueOutboxItem(item: OutboxItem): void {
  const cur = readOutboxFromStorage();
  const deduped = cur.filter((x) => x.id !== item.id);
  deduped.push(item);
  writeOutboxToStorage(deduped.slice(-MAX_OUTBOX_ITEMS));
}

async function drainOutboxQueue(): Promise<void> {
  if (outboxDraining) return;
  const items = readOutboxFromStorage();
  if (items.length === 0) return;
  outboxDraining = true;
  try {
    const remaining: OutboxItem[] = [];
    let failedStop = false;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (failedStop) {
        remaining.push(item);
        continue;
      }
      try {
        if (item.kind === "sendText") {
          const res = await presenceRpc<{ delivered?: boolean; online?: boolean; sentAt?: number }>({
            type: "sendDirectMessage",
            targetId: item.targetId,
            msgId: item.msgId,
            text: item.text,
            replyToId: item.replyToId ?? undefined,
            kind: "text",
          });
          const status = res?.delivered
            ? res.online
              ? ("delivered" as const)
              : ("queued" as const)
            : ("failed" as const);
          useFriendsStore.setState((s) => ({
            threadsByPeer: updateMessageDelivery(s.threadsByPeer, item.targetId, item.msgId, status),
          }));
        } else if (item.kind === "dmEdit") {
          await presenceRpc({
            type: "dmEdit",
            targetId: item.targetId,
            msgId: item.msgId,
            text: item.text,
          });
        } else if (item.kind === "dmDelete") {
          await presenceRpc({
            type: "dmDelete",
            targetId: item.targetId,
            msgId: item.msgId,
          });
        } else if (item.kind === "dmReaction") {
          await presenceSendEphemeral({
            type: "dmReaction",
            targetId: item.targetId,
            msgId: item.msgId,
            emoji: item.emoji,
            added: item.added,
          });
        }
      } catch (err) {
        const msg = String(err ?? "").toLowerCase();
        if (msg.includes("offline") || msg.includes("disconnected")) {
          failedStop = true;
          remaining.push(item);
        }
      }
    }
    writeOutboxToStorage(remaining);
  } finally {
    outboxDraining = false;
  }
}

export interface FriendItem {
  watcherId: string;
  username: string;
  formerlyKnownAs?: string;
  avatarId: string;
  pubkey?: string;
  online: boolean;
  inRoom: boolean;
  mediaLabel: string;
  availability?: "online" | "dnd" | "idle" | "offline";
  customStatus?: string;
  badgeTier?: WatcherBadgeTier;
  badgeLabel?: string;
  badgeExplicit?: boolean;
  lastSeenAt: number;
  unreadCount: number;
  lastMessagePreview: string;
  lastMessageAt: number;
  peerReadUpToTs: number;
  typingAt: number | null;
  isCloseFriend?: boolean;
  peerMarkedCloseFriend?: boolean;
}

export interface DmThreadState {
  messages: DirectMessageEntry[];
  hasMore: boolean;
  loaded: boolean;
  loadingMore: boolean;
}

export type { DmPartyInviteTicket };

export interface DmPeekItem {
  id: string;
  kind: "dm" | "partyInvite" | "friendRequest" | "knock";
  fromWatcherId: string;
  fromUsername: string;
  fromAvatarId: string;
  preview: string;
  createdAt: number;
  invite?: DmPartyInviteTicket;
  msgId?: string;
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
  isCloseFriend?: boolean;
  peerMarkedCloseFriend?: boolean;
}

function readCachedFriends(): FriendItem[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const owner = (localStorage.getItem(FRIENDS_CACHE_OWNER_KEY) || "").trim().toLowerCase();
    if (owner && isValidWatcherId(owner)) {
      const currentId = getOrCreateWatcherIdentity().watcherId.trim().toLowerCase();
      if (currentId && isValidWatcherId(currentId) && currentId !== owner) {
        return [];
      }
    }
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
        isCloseFriend: Boolean(row.isCloseFriend),
        peerMarkedCloseFriend: Boolean(row.peerMarkedCloseFriend),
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
      isCloseFriend: Boolean(f.isCloseFriend),
      peerMarkedCloseFriend: Boolean(f.peerMarkedCloseFriend),
    }));
    localStorage.setItem(FRIENDS_CACHE_KEY, JSON.stringify(compact));
    const currentId = getOrCreateWatcherIdentity().watcherId.trim().toLowerCase();
    if (isValidWatcherId(currentId)) {
      localStorage.setItem(FRIENDS_CACHE_OWNER_KEY, currentId);
    }
  } catch {
    // Ignore storage quota restrictions
  }
}

let pendingCachedFriends: FriendItem[] | null = null;
let cachedFriendsWriteTimer: ReturnType<typeof setTimeout> | null = null;
const closeFriendToastAtByPeer = new Map<string, number>();
const pendingCloseFriendSyncByPeer = new Map<string, boolean>();
const SHARED_WATCHLIST_KEY = "ep.sharedWatchlist.v1";
const SHARED_WATCHLIST_SYNCED_KEY = "ep.sharedWatchlist.synced.v1";
const MAX_SHARED_WATCHLIST = 15;
type PendingWatchlistOp = { action: "add" | "remove"; title: string };
const pendingWatchlistOpsByPeer = new Map<string, PendingWatchlistOp[]>();

function writeSharedWatchlistToStorage(map: Record<string, string[]>): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(SHARED_WATCHLIST_KEY, JSON.stringify(map));
  } catch {}
}

function sanitizeSharedWatchlistItems(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim().slice(0, 48);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= MAX_SHARED_WATCHLIST) break;
  }
  return out;
}

function applyLocalWatchlistOp(list: string[], op: PendingWatchlistOp): string[] {
  const cleanTitle = op.title.trim().slice(0, 48);
  if (!cleanTitle) return list;
  const key = cleanTitle.toLowerCase();
  if (op.action === "add") {
    if (list.some((t) => t.toLowerCase() === key)) return list;
    return [cleanTitle, ...list].slice(0, MAX_SHARED_WATCHLIST);
  }
  return list.filter((t) => t.toLowerCase() !== key);
}

function enqueuePendingWatchlistOp(peerId: string, op: PendingWatchlistOp): void {
  const key = op.title.trim().toLowerCase();
  if (!key) return;
  const cur = pendingWatchlistOpsByPeer.get(peerId) ?? [];
  const filtered = cur.filter((item) => item.title.trim().toLowerCase() !== key);
  filtered.push({ action: op.action, title: op.title.trim().slice(0, 48) });
  pendingWatchlistOpsByPeer.set(peerId, filtered);
}

function syncWatchlistOpToServer(targetId: string, action: "add" | "remove", title: string): void {
  const cleanTitle = title.trim().slice(0, 48);
  if (!cleanTitle) return;
  void presenceRpc<{ ok?: boolean; items?: string[]; reason?: string }>({
    type: "updateSharedWatchlist",
    targetId,
    action,
    title: cleanTitle,
  })
    .then((res) => {
      if (res && res.ok === false && res.reason !== "notFriends") {
        enqueuePendingWatchlistOp(targetId, { action, title: cleanTitle });
        return;
      }
      if (res?.ok && Array.isArray(res.items) && !pendingWatchlistOpsByPeer.has(targetId)) {
        const sanitized = sanitizeSharedWatchlistItems(res.items);
        useFriendsStore.setState((s) => {
          const nextMap = { ...s.sharedWatchlistByPeer, [targetId]: sanitized };
          writeSharedWatchlistToStorage(nextMap);
          return { sharedWatchlistByPeer: nextMap };
        });
      }
    })
    .catch(() => {
      enqueuePendingWatchlistOp(targetId, { action, title: cleanTitle });
    });
}

export function compareFriendNames(aName: string, bName: string, locale?: string): number {
  const aClean = (aName || "").trim();
  const bClean = (bName || "").trim();
  const tag = locale === "ar" ? "ar" : "en";
  const cmp = aClean.localeCompare(bClean, tag, { sensitivity: "base", numeric: true });
  if (cmp !== 0) return cmp;
  return aClean.localeCompare(bClean, tag);
}

export function sortFriendsForDisplay(
  friends: readonly FriendItem[],
  friendPrefsByPeer: Record<string, LocalFriendPrefs>,
  locale?: string,
): FriendItem[] {
  return [...friends].sort((a, b) => {
    const aPin = Boolean(friendPrefsByPeer[a.watcherId]?.pinned);
    const bPin = Boolean(friendPrefsByPeer[b.watcherId]?.pinned);
    if (aPin !== bPin) return aPin ? -1 : 1;
    const aUnread = a.unreadCount > 0;
    const bUnread = b.unreadCount > 0;
    if (aUnread !== bUnread) return aUnread ? -1 : 1;
    if (a.online !== b.online) return a.online ? -1 : 1;
    const aName = friendPrefsByPeer[a.watcherId]?.nickname?.trim() || a.username;
    const bName = friendPrefsByPeer[b.watcherId]?.nickname?.trim() || b.username;
    const nameCmp = compareFriendNames(aName, bName, locale);
    if (nameCmp !== 0) return nameCmp;
    return a.watcherId.localeCompare(b.watcherId);
  });
}

function syncCloseFriendToServer(targetId: string, enabled: boolean): void {
  pendingCloseFriendSyncByPeer.delete(targetId);
  void presenceRpc<{ ok?: boolean; reason?: string }>({
    type: "setCloseFriend",
    targetId,
    enabled,
  })
    .then((res) => {
      if (res && res.ok === false && res.reason !== "notFriends") {
        const latestEnabled = Boolean(useFriendsStore.getState().friendPrefsByPeer[targetId]?.closeFriend);
        if (latestEnabled === enabled) {
          pendingCloseFriendSyncByPeer.set(targetId, enabled);
        }
      }
    })
    .catch(() => {
      const latestEnabled = Boolean(useFriendsStore.getState().friendPrefsByPeer[targetId]?.closeFriend);
      if (latestEnabled === enabled) {
        pendingCloseFriendSyncByPeer.set(targetId, enabled);
      }
    });
}

export function flushCachedFriendsWrite(): void {
  if (cachedFriendsWriteTimer !== null) {
    clearTimeout(cachedFriendsWriteTimer);
    cachedFriendsWriteTimer = null;
  }
  if (pendingCachedFriends !== null) {
    const toWrite = pendingCachedFriends;
    pendingCachedFriends = null;
    writeCachedFriends(toWrite);
  }
}

export function scheduleWriteCachedFriends(friends: FriendItem[], delayMs = 1200): void {
  pendingCachedFriends = friends;
  if (cachedFriendsWriteTimer !== null) {
    clearTimeout(cachedFriendsWriteTimer);
  }
  cachedFriendsWriteTimer = setTimeout(() => {
    cachedFriendsWriteTimer = null;
    if (pendingCachedFriends !== null) {
      const toWrite = pendingCachedFriends;
      pendingCachedFriends = null;
      writeCachedFriends(toWrite);
    }
  }, delayMs);
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("beforeunload", flushCachedFriendsWrite);
  window.addEventListener("pagehide", flushCachedFriendsWrite);
}

function readSharedWatchlistFromStorage(): Record<string, string[]> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem("ep.sharedWatchlist.v1");
    return raw ? (JSON.parse(raw) as Record<string, string[]>) : {};
  } catch {
    return {};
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

function writeDmMutedToStorage(muted: boolean): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(MUTE_DM_KEY, muted ? "true" : "false");
  } catch {
    // Ignore storage restrictions
  }
}

function readDmSoundsMutedFromStorage(): boolean {
  if (typeof localStorage === "undefined") return false;
  try {
    return localStorage.getItem(MUTE_DM_SOUNDS_KEY) === "true";
  } catch {
    return false;
  }
}

function writeDmSoundsMutedToStorage(muted: boolean): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(MUTE_DM_SOUNDS_KEY, muted ? "true" : "false");
  } catch {
    // Ignore storage restrictions
  }
}

export function formatMessagePreview(msg: {
  text: string;
  kind?: DirectMessageEntry["kind"];
  invite?: DmPartyInviteTicket | null;
  watchCard?: WatchTogetherCardPayload | null;
  mediaMeta?: DirectMessageEntry["mediaMeta"];
  stickerId?: string | null;
}): string {
  const isAr = getLocale() === "ar";
  if (msg.kind === "partyInvite" && msg.invite?.roomName) {
    return msg.invite.mediaTitle
      ? isAr
        ? `جلسة مشاهدة · ${msg.invite.mediaTitle}`
        : `Watch Party · ${msg.invite.mediaTitle}`
      : isAr
        ? `جلسة مشاهدة · غرفة ${msg.invite.roomName}`
        : `Watch Party · Room ${msg.invite.roomName}`;
  }
  if (msg.kind === "watchTogetherCard" && msg.watchCard) {
    const dur = formatWatchTogetherDuration(msg.watchCard.totalSeconds);
    return isAr ? `شاهدتما ${dur} معاً` : `Watched ${dur} together`;
  }
  if (msg.kind === "image") {
    return msg.mediaMeta?.expired
      ? isAr
        ? "انتهت صلاحية الصورة"
        : "Photo expired"
      : isAr
        ? "أرسل صورة"
        : "Sent a photo";
  }
  if (msg.kind === "voice") {
    return isAr ? "رسالة صوتية" : "Sent a voice note";
  }
  if (msg.kind === "sticker") {
    const sticker = findDmSticker(msg.stickerId);
    if (sticker) {
      return `${sticker.emoji} ${isAr ? (sticker.labelAr ?? sticker.label) : sticker.label}`;
    }
    return isAr ? "أرسل ملصقاً" : "Sent a sticker";
  }
  if (isEncryptedDmText(msg.text)) {
    return isAr ? "رسالة مشفّرة" : "Encrypted message";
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

function readAvailabilityFromStorage(): "online" | "dnd" | "idle" {
  if (typeof localStorage === "undefined") return "online";
  try {
    const raw = localStorage.getItem(AVAILABILITY_STORAGE_KEY);
    return raw === "dnd" || raw === "idle" ? raw : "online";
  } catch {
    return "online";
  }
}

function writeAvailabilityToStorage(mode: "online" | "dnd" | "idle"): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(AVAILABILITY_STORAGE_KEY, mode);
  } catch {
    // Ignore storage restrictions
  }
}

function readCustomStatusFromStorage(): string {
  if (typeof localStorage === "undefined") return "";
  try {
    return (localStorage.getItem(CUSTOM_STATUS_STORAGE_KEY) ?? "").trim().slice(0, 48);
  } catch {
    return "";
  }
}

function writeCustomStatusToStorage(status: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(CUSTOM_STATUS_STORAGE_KEY, status.trim().slice(0, 48));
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
}

interface FriendsStoreState {
  friends: FriendItem[];
  blockedUsers: BlockedUserRecord[];
  incomingRequests: FriendRequestRecord[];
  outgoingRequests: OutboundFriendRequestRecord[];
  outgoingPendingIds: Record<string, boolean>;
  threadsByPeer: Record<string, DmThreadState>;
  presenceConnectionState: PresenceConnectionState;
  hasSyncedReadyOnce: boolean;
  myHandle: string;
  drawerOpen: boolean;
  pendingSquadsOpen: boolean;
  sidebarMode: "party" | "friends";
  soloLoungeOpen: boolean;
  presencePrivacy: PresencePrivacyMode;
  quietWhilePlaying: boolean;
  firstUnreadMsgIdByPeer: Record<string, string>;
  knockSentAtByPeer: Record<string, number>;
  activeChatPeerId: string | null;
  dmMuted: boolean;
  dmSoundsMuted: boolean;
  activeDmPeek: DmPeekItem | null;
  draftsByPeer: Record<string, string>;
  friendPrefsByPeer: Record<string, LocalFriendPrefs>;
  bookmarkedMsgIdsByPeer: Record<string, string[]>;
  removedPeerIds: Record<string, boolean>;
  consecutiveEmptyReadyCount: number;
  selfBadge: { tier: WatcherBadgeTier; label?: string; explicit?: boolean } | null;
  selfModeration: { voiceMuted: boolean; chatMuted: boolean };
  adminRestriction: { status: "banned" | "suspended"; reason?: string; expiresAtMs?: number | null } | null;

  openDrawer: (peerId?: string | null) => void;
  closeDrawer: () => void;
  toggleDrawer: () => void;
  requestOpenSquads: () => void;
  clearPendingSquadsOpen: () => void;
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
  setDmSoundsMuted: (muted: boolean) => void;

  handlePresenceReady: (payload: PresenceReadyPayload) => void;
  handlePresenceEvent: (event: PresenceEventPayload) => void;
  hydrateFromStorage: () => void;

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
  cancelOutgoingRequest: (targetWatcherId: string) => Promise<boolean>;
  removeOrBlockFriend: (targetId: string, block?: boolean) => Promise<boolean>;
  unblockUser: (targetId: string) => Promise<boolean>;

  sendDirectMessage: (
    targetId: string,
    text: string,
    replyToId?: string | null,
  ) => Promise<boolean>;
  sendDirectMedia: (
    targetId: string,
    payload: {
      kind: "image" | "voice";
      mime: string;
      dataB64: string;
      meta?: DirectMediaMeta;
    },
  ) => Promise<boolean>;
  sendMovieSticker: (
    targetId: string,
    stickerId: string,
    replyToId?: string | null,
  ) => Promise<boolean>;
  retryDirectMessage: (targetId: string, failedMsgId: string) => Promise<boolean>;
  discardFailedMessage: (targetId: string, failedMsgId: string) => void;
  sendPartyInviteInDm: (targetId: string) => Promise<boolean>;
  sendWatchTogetherCardInDm: (targetId: string) => Promise<boolean>;
  acceptDmPartyInvite: (invite: DmPartyInviteTicket, msgId?: string) => Promise<void>;
  toggleDmReaction: (peerId: string, msgId: string, emoji: string) => void;
  editDirectMessage: (peerId: string, msgId: string, newText: string) => boolean;
  deleteDirectMessage: (peerId: string, msgId: string) => boolean;
  notifyTyping: (peerId: string, isTyping?: boolean) => void;
  markThreadRead: (peerId: string) => void;
  markThreadUnread: (peerId: string, msgId?: string | null) => void;
  setDraft: (peerId: string, text: string) => void;
  setFriendPref: (peerId: string, patch: Partial<LocalFriendPrefs>) => void;
  toggleBookmark: (peerId: string, msgId: string) => void;
  clearFriendChat: (peerId: string) => void;
  trimThreadToRecent: (peerId: string) => void;
  availabilityMode: "online" | "dnd" | "idle";
  customStatus: string;
  setAvailabilityMode: (mode: "online" | "dnd" | "idle") => void;
  setCustomStatus: (status: string) => void;
  sharedWatchlistByPeer: Record<string, string[]>;
  addSharedWatchlistItem: (peerId: string, title: string) => void;
  removeSharedWatchlistItem: (peerId: string, title: string) => void;
}

function appendMessageToThread(
  threadsByPeer: Record<string, DmThreadState>,
  peerId: string,
  entry: DirectMessageEntry,
  trimToMax = false,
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
  const appended = [...existing.messages, entry];
  const merged = trimToMax ? appended.slice(-MAX_THREAD_MESSAGES) : appended;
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
  const safeWatchCard =
    msg.kind === "watchTogetherCard" ? sanitizeWatchTogetherCardPayload(msg.watchCard) : null;
  const rawText = msg.text || "";
  const stickerPrefix = "__EP_DM_STICKER__:";
  const parsedStickerId =
    rawText.startsWith(stickerPrefix) && findDmSticker(rawText.slice(stickerPrefix.length).trim())
      ? rawText.slice(stickerPrefix.length).trim()
      : null;
  const kind: DirectMessageEntry["kind"] =
    msg.kind === "partyInvite"
      ? "partyInvite"
      : msg.kind === "watchTogetherCard" && safeWatchCard
        ? "watchTogetherCard"
        : parsedStickerId
          ? "sticker"
          : "text";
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
    text: parsedStickerId ? "" : rawText,
    replyToId: msg.replyToId ?? null,
    isSelf: false,
    timestampMs: Number(msg.sentAt || Date.now()),
    reactions: {},
    kind,
    stickerId: parsedStickerId,
    invite: kind === "partyInvite" ? msg.invite ?? null : null,
    watchCard: safeWatchCard,
  };
}

export const useFriendsStore = create<FriendsStoreState>((set, get) => ({
  friends: readCachedFriends(),
  blockedUsers: [],
  incomingRequests: [],
  outgoingRequests: [],
  outgoingPendingIds: {},
  threadsByPeer: {},
  presenceConnectionState: "connecting",
  hasSyncedReadyOnce: false,
  myHandle: readCachedMyHandle(),
  selfBadge: null,
  selfModeration: { voiceMuted: false, chatMuted: false },
  adminRestriction: null,
  drawerOpen: false,
  pendingSquadsOpen: false,
  sidebarMode: "party",
  soloLoungeOpen: false,
  presencePrivacy: readPrivacyFromStorage(),
  quietWhilePlaying: readQuietPlayingFromStorage(),
  firstUnreadMsgIdByPeer: readFirstUnreadFromStorage(),
  availabilityMode: readAvailabilityFromStorage(),
  customStatus: readCustomStatusFromStorage(),
  sharedWatchlistByPeer: readSharedWatchlistFromStorage(),
  knockSentAtByPeer: {},
  activeChatPeerId: null,
  dmMuted: (() => {
    const prefs = useNotificationPrefsStore.getState().prefs;
    return !(prefs.enabled && prefs.directMessages);
  })(),
  dmSoundsMuted: readDmSoundsMutedFromStorage(),
  activeDmPeek: null,
  draftsByPeer: readDraftsFromStorage(),
  friendPrefsByPeer: readFriendPrefsFromStorage(),
  bookmarkedMsgIdsByPeer: readBookmarksFromStorage(),
  removedPeerIds: {},
  consecutiveEmptyReadyCount: 0,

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
  requestOpenSquads: () => {
    get().openDrawer(null);
    set({ pendingSquadsOpen: true });
  },
  clearPendingSquadsOpen: () => set({ pendingSquadsOpen: false }),

  closeDrawer: () => {
    flushPendingDmReads();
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
    const notifPrefs = useNotificationPrefsStore.getState().prefs;
    const invitesMuted = !(notifPrefs.enabled && notifPrefs.partyInvitations);
    const inRoom = mode === "public" && app.screen === "room" && Boolean(app.roomCode);
    const mediaLabel =
      inRoom && app.selectedFileName
        ? formatCleanMediaLabel(app.selectedFileName).trim().slice(0, 80)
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
    const prevActive = get().activeChatPeerId;
    const cleanId = peerId ? peerId.trim().toLowerCase() : null;
    if (prevActive && prevActive !== cleanId) {
      flushPendingDmReads(prevActive);
    }
    if (!cleanId) {
      flushPendingDmReads();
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
        if (get().activeChatPeerId === cleanId) {
          get().markThreadRead(cleanId);
        }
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
    set({ activeDmPeek: null });
  },

  setDmMuted: (muted) => {
    writeDmMutedToStorage(muted);
    set({ dmMuted: muted });
    if (useNotificationPrefsStore.getState().prefs.directMessages !== !muted) {
      useNotificationPrefsStore.getState().setPref("directMessages", !muted);
    }
    const app = useAppStore.getState();
    const notifPrefs = useNotificationPrefsStore.getState().prefs;
    const invitesMuted = !(notifPrefs.enabled && notifPrefs.partyInvitations);
    void presenceSetState(app.screen === "room" && Boolean(app.roomCode), invitesMuted, {
      dmMuted: muted,
    }).catch(() => undefined);
  },

  setDmSoundsMuted: (muted) => {
    writeDmSoundsMutedToStorage(muted);
    set({ dmSoundsMuted: muted });
  },

  hydrateFromStorage: () => {
    const cachedFriends = readCachedFriends();
    const cachedHandle = readCachedMyHandle();
    const cachedPrefs = readFriendPrefsFromStorage();
    const cachedWatchlist = readSharedWatchlistFromStorage();
    const cachedBookmarks = readBookmarksFromStorage();
    const cachedDrafts = readDraftsFromStorage();
    const cachedUnread = readFirstUnreadFromStorage();
    const cachedPrivacy = readPrivacyFromStorage();
    set((s) => ({
      ...(!s.hasSyncedReadyOnce && s.friends.length === 0 && cachedFriends.length > 0
        ? { friends: cachedFriends }
        : {}),
      ...(!s.myHandle && cachedHandle ? { myHandle: cachedHandle } : {}),
      ...(Object.keys(cachedPrefs).length > 0
        ? { friendPrefsByPeer: { ...cachedPrefs, ...s.friendPrefsByPeer } }
        : {}),
      ...(Object.keys(cachedWatchlist).length > 0
        ? { sharedWatchlistByPeer: { ...cachedWatchlist, ...s.sharedWatchlistByPeer } }
        : {}),
      ...(Object.keys(cachedBookmarks).length > 0
        ? { bookmarkedMsgIdsByPeer: { ...cachedBookmarks, ...s.bookmarkedMsgIdsByPeer } }
        : {}),
      ...(Object.keys(cachedDrafts).length > 0
        ? { draftsByPeer: { ...cachedDrafts, ...s.draftsByPeer } }
        : {}),
      ...(Object.keys(cachedUnread).length > 0
        ? { firstUnreadMsgIdByPeer: { ...cachedUnread, ...s.firstUnreadMsgIdByPeer } }
        : {}),
      presencePrivacy: cachedPrivacy,
    }));
  },

  handlePresenceReady: (payload) => {
    const state = get();
    if (typeof payload.serverTimeMs === "number" && Number.isFinite(payload.serverTimeMs) && payload.serverTimeMs > 0) {
      clockOffsetMs = payload.serverTimeMs - Date.now();
    }
    const prevMap = new Map(state.friends.map((f) => [f.watcherId, f]));

    const isSuspiciousSingleEmptyReady =
      Array.isArray(payload.friends) &&
      payload.friends.length === 0 &&
      state.friends.length > 0 &&
      state.consecutiveEmptyReadyCount === 0;
    const nextEmptyReadyCount =
      Array.isArray(payload.friends) && payload.friends.length === 0
        ? state.consecutiveEmptyReadyCount + 1
        : 0;

    const nextFriendPrefs: Record<string, LocalFriendPrefs> = { ...state.friendPrefsByPeer };
    let friendPrefsChanged = false;
    const pendingCloseFriendsToFlush: Array<{ targetId: string; enabled: boolean }> = [];
    const nextSharedWatchlist: Record<string, string[]> = { ...state.sharedWatchlistByPeer };
    let watchlistChanged = false;
    let sawServerWatchlist = false;
    const watchlistMigrated =
      typeof localStorage !== "undefined" && localStorage.getItem(SHARED_WATCHLIST_SYNCED_KEY) === "1";
    const pendingWatchlistToFlush: Array<{ targetId: string; action: "add" | "remove"; title: string }> = [];

    const nextFriends: FriendItem[] =
      Array.isArray(payload.friends) && !isSuspiciousSingleEmptyReady
        ? payload.friends
          .filter((f): f is FriendPresenceRecord => isValidWatcherId(f?.watcherId))
          .map((serverFriend) => {
            const wid = serverFriend.watcherId.trim().toLowerCase();
            const prev = prevMap.get(wid);
            const effPubkey = serverFriend.pubkey || prev?.pubkey || "";
            if (effPubkey && serverFriend.dmEcdhKey?.jwk && serverFriend.dmEcdhKey?.sig) {
              void rememberVerifiedPeerEcdhPublicKey({
                watcherId: wid,
                pubkeyHex: effPubkey,
                jwk: serverFriend.dmEcdhKey.jwk,
                sigHex: serverFriend.dmEcdhKey.sig,
              });
            }
            let resolvedCloseFriend: boolean;
            if (pendingCloseFriendSyncByPeer.has(wid)) {
              resolvedCloseFriend = Boolean(pendingCloseFriendSyncByPeer.get(wid));
              pendingCloseFriendsToFlush.push({ targetId: wid, enabled: resolvedCloseFriend });
            } else if (typeof serverFriend.isCloseFriend === "boolean") {
              resolvedCloseFriend = serverFriend.isCloseFriend;
              if (Boolean(nextFriendPrefs[wid]?.closeFriend) !== resolvedCloseFriend) {
                nextFriendPrefs[wid] = { ...(nextFriendPrefs[wid] ?? {}), closeFriend: resolvedCloseFriend };
                friendPrefsChanged = true;
              }
            } else {
              resolvedCloseFriend = Boolean(nextFriendPrefs[wid]?.closeFriend ?? prev?.isCloseFriend);
            }
            if (Array.isArray(serverFriend.sharedWatchlist)) {
              sawServerWatchlist = true;
              let resolvedList = sanitizeSharedWatchlistItems(serverFriend.sharedWatchlist);
              if (!watchlistMigrated && resolvedList.length === 0) {
                const legacyLocal = sanitizeSharedWatchlistItems(state.sharedWatchlistByPeer[wid]);
                if (legacyLocal.length > 0) {
                  for (const title of [...legacyLocal].reverse()) {
                    enqueuePendingWatchlistOp(wid, { action: "add", title });
                  }
                }
              }
              const queuedOps = pendingWatchlistOpsByPeer.get(wid);
              if (queuedOps && queuedOps.length > 0) {
                for (const op of queuedOps) {
                  resolvedList = applyLocalWatchlistOp(resolvedList, op);
                  pendingWatchlistToFlush.push({ targetId: wid, action: op.action, title: op.title });
                }
                pendingWatchlistOpsByPeer.delete(wid);
              }
              const prevLocal = nextSharedWatchlist[wid] ?? [];
              if (
                prevLocal.length !== resolvedList.length ||
                prevLocal.some((item, idx) => item !== resolvedList[idx])
              ) {
                nextSharedWatchlist[wid] = resolvedList;
                watchlistChanged = true;
              }
            }
            return {
              watcherId: wid,
              username: serverFriend.username?.trim() || prev?.username || "Friend",
              avatarId: serverFriend.avatarId || prev?.avatarId || "",
              pubkey: serverFriend.pubkey || prev?.pubkey || "",
              online: Boolean(serverFriend.online),
              inRoom: Boolean(serverFriend.inRoom),
              mediaLabel: serverFriend.mediaLabel || "",
              badgeTier: serverFriend.badgeTier ?? prev?.badgeTier ?? "none",
              badgeLabel: serverFriend.badgeLabel ?? prev?.badgeLabel ?? "",
              badgeExplicit:
                typeof serverFriend.badgeExplicit === "boolean"
                  ? serverFriend.badgeExplicit
                  : Boolean(prev?.badgeExplicit),
              lastSeenAt: Number(serverFriend.lastSeenAt || prev?.lastSeenAt || 0),
              unreadCount: prev?.unreadCount ?? 0,
              lastMessagePreview: prev?.lastMessagePreview ?? "",
              lastMessageAt: prev?.lastMessageAt ?? 0,
              peerReadUpToTs: prev?.peerReadUpToTs ?? 0,
              typingAt: null,
              isCloseFriend: resolvedCloseFriend,
              peerMarkedCloseFriend:
                typeof serverFriend.peerMarkedCloseFriend === "boolean"
                  ? serverFriend.peerMarkedCloseFriend
                  : Boolean(prev?.peerMarkedCloseFriend),
            };
          })
        : state.friends.map((f) => ({ ...f, online: false, inRoom: false, typingAt: null }));

    const nextRequests: FriendRequestRecord[] = Array.isArray(payload.requests)
      ? payload.requests.filter((r) => isValidWatcherId(r?.fromWatcherId))
      : [];
    const nextOutgoingRequests: OutboundFriendRequestRecord[] = Array.isArray(payload.outboundRequests)
      ? payload.outboundRequests
          .filter((o) => isValidWatcherId(o?.targetWatcherId))
          .map((o) => ({
            targetWatcherId: o.targetWatcherId.trim().toLowerCase(),
            targetUsername: o.targetUsername?.trim() || "Watcher",
            targetAvatarId: o.targetAvatarId || "",
            sentAt: Number(o.sentAt || 0),
          }))
      : state.outgoingRequests;
    const nextOutgoingPendingIds: Record<string, boolean> = {};
    for (const o of nextOutgoingRequests) {
      nextOutgoingPendingIds[o.targetWatcherId] = true;
    }

    let nextThreads = { ...state.threadsByPeer };
    const nextFirstUnread = { ...state.firstUnreadMsgIdByPeer };
    let maxInboxSeq = 0;
    let playCue = false;
    const friendMap = new Map(nextFriends.map((f) => [f.watcherId, f]));
    let maxMutSeq = 0;
    const inboxPersistPromises: Promise<unknown>[] = [];

    if (Array.isArray(payload.inbox) && payload.inbox.length > 0) {
      for (const rawMsg of payload.inbox) {
        if (typeof rawMsg.seq === "number" && rawMsg.seq > maxInboxSeq) {
          maxInboxSeq = rawMsg.seq;
        }
        const fromId = rawMsg.fromWatcherId?.trim().toLowerCase();
        if (!fromId || !isValidWatcherId(fromId) || !rawMsg.msgId) continue;

        const entry = buildIncomingDmEntry(rawMsg);
        if (entry.kind === "watchTogetherCard" && entry.watchCard) {
          useWatchTogetherStore.getState().reconcileFromPeerCard(fromId, entry.watchCard);
        }
        const { nextThreads: updatedThreads, added } = appendMessageToThread(
          nextThreads,
          fromId,
          entry,
        );
        nextThreads = updatedThreads;
        if (!added) continue;

        inboxPersistPromises.push(Promise.resolve(persistDirectMessage(fromId, entry.sender, entry)));
        const peerPub = friendMap.get(fromId)?.pubkey;
        if (isEncryptedDmText(entry.text) && peerPub) {
          void initWatcherIdentity().then(async (id) => {
            if (!id?.pubkeyHex) return;
            const plain = await decryptDmFromPeer({
              myId: id.watcherId,
              peerId: fromId,
              myEdPubHex: id.pubkeyHex,
              peerEdPubHex: peerPub,
              encoded: entry.text,
            });
            if (!plain) return;
            useFriendsStore.setState((s) => {
              const cur = s.threadsByPeer[fromId];
              if (!cur) return s;
              const nextMsgs = cur.messages.map((m) => (m.id === entry.id ? { ...m, text: plain } : m));
              const nextFriends = syncFriendPreviewFromMessages(s.friends, fromId, nextMsgs);
              writeCachedFriends(nextFriends);
              return {
                friends: nextFriends,
                threadsByPeer: { ...s.threadsByPeer, [fromId]: { ...cur, messages: nextMsgs } },
              };
            });
            persistDirectMessageEdit(fromId, entry.sender, entry.id, plain, 0);
          });
        }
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
    if (!isSuspiciousSingleEmptyReady) {
      writeCachedFriends(reconciledFriends);
    }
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

    if (friendPrefsChanged) {
      writeFriendPrefsToStorage(nextFriendPrefs);
    }
    if (watchlistChanged) {
      writeSharedWatchlistToStorage(nextSharedWatchlist);
    }
    if (sawServerWatchlist && !watchlistMigrated && typeof localStorage !== "undefined") {
      try {
        localStorage.setItem(SHARED_WATCHLIST_SYNCED_KEY, "1");
      } catch {}
    }
    writeFirstUnreadToStorage(nextFirstUnread);
    set((s) => {
      const stillValidActive =
        s.activeChatPeerId && (friendMap.has(s.activeChatPeerId) || s.removedPeerIds[s.activeChatPeerId])
          ? s.activeChatPeerId
          : null;
      return {
        presenceConnectionState: "connected",
        selfBadge: payload.selfBadge ?? null,
        selfModeration: payload.selfModeration ?? { voiceMuted: false, chatMuted: false },
        adminRestriction: null,
        hasSyncedReadyOnce:
          Array.isArray(payload.friends) && !isSuspiciousSingleEmptyReady ? true : s.hasSyncedReadyOnce,
        consecutiveEmptyReadyCount: nextEmptyReadyCount,
        friends: reconciledFriends,
        ...(friendPrefsChanged ? { friendPrefsByPeer: nextFriendPrefs } : {}),
        ...(watchlistChanged ? { sharedWatchlistByPeer: nextSharedWatchlist } : {}),
        blockedUsers: nextBlocked,
        incomingRequests: nextRequests,
        outgoingRequests: nextOutgoingRequests,
        outgoingPendingIds: nextOutgoingPendingIds,
        threadsByPeer: nextThreads,
        firstUnreadMsgIdByPeer: nextFirstUnread,
        activeChatPeerId: stillValidActive,
        ...(nextHandle ? { myHandle: nextHandle } : {}),
      };
    });

    clearEcdhAdvertisementCache();
    if (payload.selfDmEcdhKey?.sig) {
      publishedDmEcdhSignature = payload.selfDmEcdhKey.sig;
    }
    publishLocalDmEcdhKey();

    if (Array.isArray(payload.mutations) && payload.mutations.length > 0) {
      for (const mut of payload.mutations) {
        if (typeof mut.seq === "number" && mut.seq > maxMutSeq) {
          maxMutSeq = mut.seq;
        }
        const fromId = mut.fromWatcherId?.trim().toLowerCase();
        if (!isValidWatcherId(fromId)) continue;
        if (mut.type === "dmEdit" && mut.msgId && mut.text) {
          get().handlePresenceEvent({
            type: "dmEdit",
            fromWatcherId: fromId,
            msgId: mut.msgId,
            text: mut.text,
            editedAtMs: mut.sentAt,
          });
        } else if (mut.type === "dmDelete" && mut.msgId) {
          get().handlePresenceEvent({
            type: "dmDelete",
            fromWatcherId: fromId,
            msgId: mut.msgId,
          });
        } else if (mut.type === "dmReaction" && mut.msgId && mut.emoji) {
          get().handlePresenceEvent({
            type: "dmReaction",
            fromWatcherId: fromId,
            msgId: mut.msgId,
            emoji: mut.emoji,
            added: Boolean(mut.added),
            sentAt: mut.sentAt,
          });
        } else if (mut.type === "dmRead" && mut.text) {
          const upToTs = Number(mut.text);
          if (upToTs > 0) {
            get().handlePresenceEvent({
              type: "dmRead",
              fromWatcherId: fromId,
              upToTs,
              sentAt: mut.sentAt,
            });
          }
        }
      }
    }

    if (maxInboxSeq > 0 || maxMutSeq > 0) {
      void Promise.allSettled(inboxPersistPromises).then((results) => {
        const anyFailed = results.some((r) => r.status === "rejected" || r.value === false);
        if (anyFailed) return;
        void presenceSendEphemeral({
          type: "ackInbox",
          ...(maxInboxSeq > 0 ? { upToSeq: maxInboxSeq } : {}),
          ...(maxMutSeq > 0 ? { upToMutSeq: maxMutSeq } : {}),
        }).catch(() => undefined);
      });
    }
    if (Array.isArray(payload.offlineMedia) && payload.offlineMedia.length > 0) {
      const ackMediaIds: string[] = [];
      for (const m of payload.offlineMedia) {
        if (!m?.mediaId) continue;
        ackMediaIds.push(m.mediaId);
        get().handlePresenceEvent({ type: "directMedia", ...m });
      }
      if (ackMediaIds.length > 0) {
        void presenceAckMedia(ackMediaIds);
      }
    }
    for (const item of pendingCloseFriendsToFlush) {
      syncCloseFriendToServer(item.targetId, item.enabled);
    }
    for (const op of pendingWatchlistToFlush) {
      syncWatchlistOpToServer(op.targetId, op.action, op.title);
    }
    void drainOutboxQueue();
    if (playCue && !(state.quietWhilePlaying && isMoviePlayingNow())) {
      playSoundCue("dmReceived", { moviePlaying: isMoviePlayingNow() });
    }
  },

  handlePresenceEvent: (event) => {
    const state = get();
    if (!event || typeof event !== "object") return;

    if (event.type === "friendCloseFriend") {
      const wid = event.watcherId?.trim().toLowerCase();
      if (!isValidWatcherId(wid)) return;
      const marked = Boolean(event.peerMarkedCloseFriend);
      const prevFriend = state.friends.find((f) => f.watcherId === wid);
      const wasMarked = Boolean(prevFriend?.peerMarkedCloseFriend);
      set((s) => {
        const nextFriends = s.friends.map((f) =>
          f.watcherId === wid ? { ...f, peerMarkedCloseFriend: marked } : f,
        );
        scheduleWriteCachedFriends(nextFriends);
        return { friends: nextFriends };
      });
      if (marked && !wasMarked) {
        const now = Date.now();
        const lastNotified = closeFriendToastAtByPeer.get(wid) ?? 0;
        const isMuted = Boolean(state.dmMuted || state.friendPrefsByPeer[wid]?.muted);
        if (!isMuted && now - lastNotified >= 24 * 3600_000) {
          closeFriendToastAtByPeer.set(wid, now);
          const displayName =
            state.friendPrefsByPeer[wid]?.nickname?.trim() || prevFriend?.username || (getLocale() === "ar" ? "صديق" : "Friend");
          useNotificationStore
            .getState()
            .push(
              "info",
              getLocale() === "ar"
                ? `أضافك ${displayName} إلى الأصدقاء المقربين`
                : `${displayName} added you to Close Friends`,
            );
        }
      }
      return;
    }

    if (event.type === "selfCloseFriendSync") {
      const wid = event.watcherId?.trim().toLowerCase();
      if (!isValidWatcherId(wid)) return;
      const enabled = Boolean(event.isCloseFriend);
      set((s) => {
        const nextFriends = s.friends.map((f) =>
          f.watcherId === wid ? { ...f, isCloseFriend: enabled } : f,
        );
        const curPref = s.friendPrefsByPeer[wid] ?? {};
        const nextPrefs = {
          ...s.friendPrefsByPeer,
          [wid]: { ...curPref, closeFriend: enabled },
        };
        writeFriendPrefsToStorage(nextPrefs);
        scheduleWriteCachedFriends(nextFriends);
        return { friends: nextFriends, friendPrefsByPeer: nextPrefs };
      });
      return;
    }

    if (event.type === "sharedWatchlistUpdated") {
      const wid = event.watcherId?.trim().toLowerCase();
      if (!isValidWatcherId(wid)) return;
      const items = sanitizeSharedWatchlistItems(event.items);
      set((s) => {
        const nextMap = { ...s.sharedWatchlistByPeer, [wid]: items };
        writeSharedWatchlistToStorage(nextMap);
        return { sharedWatchlistByPeer: nextMap };
      });
      if (event.actor === "peer" && event.action === "add" && event.title?.trim()) {
        const isMuted = Boolean(state.dmMuted || state.friendPrefsByPeer[wid]?.muted);
        if (!isMuted) {
          const prevFriend = state.friends.find((f) => f.watcherId === wid);
          const displayName =
            state.friendPrefsByPeer[wid]?.nickname?.trim() ||
            prevFriend?.username ||
            (getLocale() === "ar" ? "صديق" : "Friend");
          const cleanTitle = event.title.trim().slice(0, 48);
          useNotificationStore
            .getState()
            .push(
              "info",
              getLocale() === "ar"
                ? `أضاف ${displayName} "${cleanTitle}" لقائمة المشاهدة المشتركة`
                : `${displayName} added "${cleanTitle}" to your shared watchlist`,
            );
        }
      }
      return;
    }

    if (event.type === "handleUpdated") {
      const next = typeof event.handle === "string" ? event.handle.trim() : "";
      if (next) {
        const prev = state.myHandle;
        const prevHash = prev.lastIndexOf("#");
        const nextHash = next.lastIndexOf("#");
        const prevTag = prevHash > 0 ? prev.slice(prevHash + 1) : "";
        const nextTag = nextHash > 0 ? next.slice(nextHash + 1) : "";
        const prevName = prevHash > 0 ? prev.slice(0, prevHash).toLowerCase() : "";
        const nextName = nextHash > 0 ? next.slice(0, nextHash).toLowerCase() : "";
        writeCachedMyHandle(next);
        set({ myHandle: next });
        if (prevTag && nextTag && prevTag !== nextTag && prevName !== nextName) {
          useNotificationStore
            .getState()
            .push(
              "info",
              getLocale() === "ar"
                ? `تم تحديث رمز صديقك إلى ${next} لأن الرمز السابق مستخدم.`
                : `Your friend tag updated to ${next} because the previous tag was taken.`,
            );
        }
      }
      return;
    }

    if (event.type === "adminNotice") {
      const msg = (event.message || "").trim();
      if (msg) {
        useNotificationStore.getState().push(
          event.severity === "warning" ? "warn" : "info",
          event.title ? `${event.title}: ${msg}` : msg,
          10_000,
          "admin-notice",
        );
      }
      return;
    }

    if (event.type === "adminStatus") {
      set({
        selfBadge: {
          tier: event.badgeTier || "none",
          label: event.badgeLabel || "",
          explicit: true,
        },
        selfModeration: {
          voiceMuted: Boolean(event.voiceMuted),
          chatMuted: Boolean(event.chatMuted),
        },
      });
      return;
    }

    if (event.type === "adminRestriction") {
      const restriction = {
        status: event.status,
        reason: event.reason || "",
        expiresAtMs: event.expiresAtMs ?? null,
      };
      set({ adminRestriction: restriction });
      if (useAppStore.getState().roomCode) {
        useAppStore.getState().leaveRoom();
      }
      const isAr = getLocale() === "ar";
      const base =
        event.status === "banned"
          ? isAr
            ? "تم حظر حسابك بشكل دائم."
            : "Your account has been permanently banned."
          : event.expiresAtMs
            ? isAr
              ? `تم تعليق حسابك حتى ${new Date(event.expiresAtMs).toLocaleString("ar-EG-u-nu-latn")}.`
              : `Your account is suspended until ${new Date(event.expiresAtMs).toLocaleString()}.`
            : isAr
              ? "تم تعليق حسابك مؤقتاً."
              : "Your account has been temporarily suspended.";
      useNotificationStore.getState().push(
        "error",
        event.reason
          ? isAr
            ? `${base} السبب: ${event.reason}`
            : `${base} Reason: ${event.reason}`
          : base,
        15_000,
        "admin-restriction",
      );
      return;
    }

    if (event.type === "adminKick") {
      if (useAppStore.getState().roomCode) {
        useAppStore.getState().leaveRoom();
      }
      const isAr = getLocale() === "ar";
      useNotificationStore.getState().push(
        "warn",
        event.reason
          ? isAr
            ? `تم قطع اتصالك بواسطة المشرف: ${event.reason}`
            : `Disconnected by an administrator: ${event.reason}`
          : isAr
            ? "تم قطع اتصالك بواسطة المشرف."
            : "You were disconnected by an administrator.",
        8_000,
        "admin-kick",
      );
      return;
    }

    if (event.type === "adminProfileReset") {
      if (event.resetName) {
        useAppStore.getState().setUsername("Watcher");
      }
      if (event.resetAvatar) {
        useAppStore.getState().setAvatarId("snoo-violet");
      }
      const isAr = getLocale() === "ar";
      const parts: string[] = [];
      if (event.resetName) parts.push(isAr ? "الاسم الظاهر" : "display name");
      if (event.resetAvatar) parts.push(isAr ? "الصورة الشخصية" : "avatar");
      useNotificationStore.getState().push(
        "warn",
        parts.length > 0
          ? isAr
            ? `تمت إعادة ضبط ${parts.join(" و ")} بواسطة المشرف.`
            : `Your ${parts.join(" and ")} was reset by an administrator.`
          : isAr
            ? "تمت إعادة ضبط ملفك الشخصي بواسطة المشرف."
            : "Your profile was reset by an administrator.",
        8_000,
        "admin-profile-reset",
      );
      return;
    }

    if (event.type === "friendPresence") {
      const wid = event.watcherId?.trim().toLowerCase();
      if (!isValidWatcherId(wid)) return;
      const prevFriend = state.friends.find((f) => f.watcherId === wid);
      const effPubkey = event.pubkey || prevFriend?.pubkey || "";
      if (effPubkey && event.dmEcdhKey?.jwk && event.dmEcdhKey?.sig) {
        void rememberVerifiedPeerEcdhPublicKey({
          watcherId: wid,
          pubkeyHex: effPubkey,
          jwk: event.dmEcdhKey.jwk,
          sigHex: event.dmEcdhKey.sig,
        });
      }
      const justCameOnline = Boolean(event.online) && Boolean(prevFriend && !prevFriend.online);
      if (event.online && !getPeerEcdhPublicKey(wid) && !event.dmEcdhKey) {
        advertiseDmEcdhKeyToPeer(wid);
      } else if (!event.online) {
        ecdhKeySentToPeers.delete(wid);
      }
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
                formerlyKnownAs:
                  event.username?.trim() &&
                  f.username &&
                  event.username.trim().toLowerCase() !== f.username.toLowerCase()
                    ? f.username
                    : f.formerlyKnownAs,
                avatarId: event.avatarId || f.avatarId,
                pubkey: event.pubkey || f.pubkey || "",
                online: Boolean(event.online),
                inRoom: Boolean(event.inRoom),
                mediaLabel: event.mediaLabel || "",
                availability: event.availability ?? (event.online ? "online" : "offline"),
                customStatus: event.customStatus ?? (event.online ? f.customStatus : ""),
                badgeTier: event.badgeTier ?? f.badgeTier ?? "none",
                badgeLabel: event.badgeLabel ?? f.badgeLabel ?? "",
                badgeExplicit:
                  typeof event.badgeExplicit === "boolean"
                    ? event.badgeExplicit
                    : Boolean(f.badgeExplicit),
                lastSeenAt: Number(event.lastSeenAt || Date.now()),
                typingAt: event.online ? f.typingAt : null,
              }
            : f,
        );
        scheduleWriteCachedFriends(nextFriends);
        return { friends: nextFriends };
      });
      if (
        justCameOnline &&
        state.friendPrefsByPeer[wid]?.notifyOnline &&
        !state.friendPrefsByPeer[wid]?.muted &&
        !(state.quietWhilePlaying && isMoviePlayingNow())
      ) {
        playSoundCue("friendOnlineChime", { moviePlaying: isMoviePlayingNow() });
        const displayName = state.friendPrefsByPeer[wid]?.nickname?.trim() || prevFriend?.username || (getLocale() === "ar" ? "صديق" : "Friend");
        useNotificationStore
          .getState()
          .push(
            "info",
            getLocale() === "ar"
              ? `${displayName} متصل الآن`
              : `${displayName} is now online`,
          );
      }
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
      if (shouldShowDmPeek(useNotificationPrefsStore.getState().prefs, "friendRequest")) {
        playSoundCue("friendRequest", { moviePlaying: isMoviePlayingNow() });
        if (!state.drawerOpen || state.activeChatPeerId !== null) {
          showDmPeek({
            id: `freq-${fromId}-${req.sentAt}`,
            kind: "friendRequest",
            fromWatcherId: fromId,
            fromUsername: req.fromUsername,
            fromAvatarId: req.fromAvatarId,
            preview:
              getLocale() === "ar"
                ? "أرسل لك طلب صداقة"
                : "Wants to add you as a friend",
            createdAt: Date.now(),
          });
        }
      }
      return;
    }

    if (event.type === "friendRequestCancelled") {
      const fromId = event.fromWatcherId?.trim().toLowerCase();
      if (!isValidWatcherId(fromId)) return;
      set((s) => ({
        incomingRequests: s.incomingRequests.filter((r) => r.fromWatcherId !== fromId),
      }));
      return;
    }

    if (event.type === "outboundRequestCancelled") {
      const targetId = event.targetWatcherId?.trim().toLowerCase();
      if (!isValidWatcherId(targetId)) return;
      set((s) => {
        const nextOut = { ...s.outgoingPendingIds };
        delete nextOut[targetId];
        return {
          outgoingPendingIds: nextOut,
          outgoingRequests: s.outgoingRequests.filter((o) => o.targetWatcherId !== targetId),
        };
      });
      return;
    }

    if (event.type === "friendAccepted") {
      const rawF = event.friend;
      const wid = rawF?.watcherId?.trim().toLowerCase();
      if (!isValidWatcherId(wid)) return;
      const effPubkey = rawF.pubkey || state.friends.find((f) => f.watcherId === wid)?.pubkey || "";
      if (effPubkey && rawF.dmEcdhKey?.jwk && rawF.dmEcdhKey?.sig) {
        void rememberVerifiedPeerEcdhPublicKey({
          watcherId: wid,
          pubkeyHex: effPubkey,
          jwk: rawF.dmEcdhKey.jwk,
          sigHex: rawF.dmEcdhKey.sig,
        });
      } else if (rawF.online) {
        advertiseDmEcdhKeyToPeer(wid);
      }
      set((s) => {
        const existing = s.friends.find((f) => f.watcherId === wid);
        const item: FriendItem = {
          watcherId: wid,
          username: rawF.username?.trim() || existing?.username || "Friend",
          avatarId: rawF.avatarId || existing?.avatarId || "",
          pubkey: rawF.pubkey || existing?.pubkey || "",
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
          outgoingRequests: s.outgoingRequests.filter((o) => o.targetWatcherId !== wid),
          incomingRequests: s.incomingRequests.filter((r) => r.fromWatcherId !== wid),
        };
      });
      playSoundCue("friendAccepted", { moviePlaying: isMoviePlayingNow() });
      return;
    }

    if (event.type === "keyChanged") {
      const wid = event.watcherId?.trim().toLowerCase();
      const isAr = getLocale() === "ar";
      const friendName =
        state.friends.find((f) => f.watcherId === wid)?.username || (isAr ? "أحد الأصدقاء" : "A friend");
      useNotificationStore
        .getState()
        .push(
          "warn",
          isAr
            ? `تغيّر مفتاح أمان ${friendName} (جهاز جديد أو إعادة تثبيت). تحقق معه قبل مشاركة أي معلومات خاصة.`
            : `${friendName}'s security key changed (new device or reinstall). Verify with them before sharing private info.`,
        );
      return;
    }

    if (event.type === "selfDirectMessageEcho") {
      const targetId = event.targetId?.trim().toLowerCase();
      if (!isValidWatcherId(targetId) || !event.msgId) return;
      const app = useAppStore.getState();
      const selfName = resolveEffectiveUsername(useSyncStore.getState().status, app.username);
      const targetFriend = state.friends.find((f) => f.watcherId === targetId);
      const friendName = targetFriend?.username || "Friend";
      const rawEchoText = event.text || "";
      const echoStickerPrefix = "__EP_DM_STICKER__:";
      const echoStickerId =
        rawEchoText.startsWith(echoStickerPrefix) &&
        findDmSticker(rawEchoText.slice(echoStickerPrefix.length).trim())
          ? rawEchoText.slice(echoStickerPrefix.length).trim()
          : null;
      const entry: DirectMessageEntry = {
        id: event.msgId,
        sender: selfName,
        avatarId: app.avatarId,
        text: echoStickerId ? "" : rawEchoText,
        replyToId: event.replyToId ?? null,
        isSelf: true,
        timestampMs: Number(event.sentAt || serverNowMs()),
        reactions: {},
        kind: echoStickerId ? "sticker" : event.kind || "text",
        stickerId: echoStickerId,
        invite: event.invite ?? null,
        watchCard: event.watchCard ?? null,
        delivery: event.delivery || "delivered",
      };
      if (isEncryptedDmText(entry.text) && targetFriend?.pubkey) {
        const peerPub = targetFriend.pubkey;
        void initWatcherIdentity().then(async (id) => {
          if (!id?.pubkeyHex) return;
          const plain = await decryptDmFromPeer({
            myId: id.watcherId,
            peerId: targetId,
            myEdPubHex: id.pubkeyHex,
            peerEdPubHex: peerPub,
            encoded: entry.text,
          });
          if (!plain) return;
          set((s) => {
            const cur = s.threadsByPeer[targetId];
            if (!cur) return s;
            const nextMsgs = cur.messages.map((m) => (m.id === entry.id ? { ...m, text: plain } : m));
            const nextFriends = syncFriendPreviewFromMessages(s.friends, targetId, nextMsgs);
            writeCachedFriends(nextFriends);
            return {
              friends: nextFriends,
              threadsByPeer: { ...s.threadsByPeer, [targetId]: { ...cur, messages: nextMsgs } },
            };
          });
          persistDirectMessageEdit(targetId, friendName, entry.id, plain, 0);
        });
      }
      let wasAdded = false;
      set((s) => {
        const { nextThreads, added } = appendMessageToThread(s.threadsByPeer, targetId, entry);
        wasAdded = added;
        if (!added) return s;
        const nextFriends = s.friends.map((f) =>
          f.watcherId === targetId
            ? {
                ...f,
                lastMessagePreview: formatMessagePreview(entry),
                lastMessageAt: entry.timestampMs,
              }
            : f,
        );
        writeCachedFriends(nextFriends);
        return { friends: nextFriends, threadsByPeer: nextThreads };
      });
      if (wasAdded) {
        persistDirectMessage(targetId, friendName, entry);
      }
      return;
    }

    if (event.type === "selfDmMutationEcho") {
      const targetId = event.targetId?.trim().toLowerCase();
      if (!isValidWatcherId(targetId)) return;
      const app = useAppStore.getState();
      const selfName = resolveEffectiveUsername(useSyncStore.getState().status, app.username);
      const friendName = state.friends.find((f) => f.watcherId === targetId)?.username || "Friend";
      if (event.mutationType === "dmEdit" && event.msgId && event.text) {
        const nextText = event.text;
        const editedAtMs = Number(event.sentAt || serverNowMs());
        set((s) => {
          const cur = s.threadsByPeer[targetId];
          if (!cur) return s;
          const nextMsgs = cur.messages.map((m) =>
            m.id === event.msgId ? { ...m, text: nextText, editedAtMs } : m,
          );
          const nextFriends = syncFriendPreviewFromMessages(s.friends, targetId, nextMsgs);
          writeCachedFriends(nextFriends);
          return {
            friends: nextFriends,
            threadsByPeer: { ...s.threadsByPeer, [targetId]: { ...cur, messages: nextMsgs } },
          };
        });
        persistDirectMessageEdit(targetId, friendName, event.msgId, nextText, editedAtMs);
      } else if (event.mutationType === "dmDelete" && event.msgId) {
        set((s) => {
          const cur = s.threadsByPeer[targetId];
          if (!cur) return s;
          const nextMsgs = cur.messages.filter((m) => m.id !== event.msgId);
          const nextFriends = syncFriendPreviewFromMessages(s.friends, targetId, nextMsgs);
          writeCachedFriends(nextFriends);
          return {
            friends: nextFriends,
            threadsByPeer: { ...s.threadsByPeer, [targetId]: { ...cur, messages: nextMsgs } },
          };
        });
        persistDirectMessageDelete(targetId, friendName, event.msgId);
      } else if (event.mutationType === "dmReaction" && event.msgId && event.emoji) {
        const emoji = event.emoji;
        const added = Boolean(event.added);
        set((s) => {
          const cur = s.threadsByPeer[targetId];
          if (!cur) return s;
          return {
            threadsByPeer: {
              ...s.threadsByPeer,
              [targetId]: {
                ...cur,
                messages: cur.messages.map((m) => {
                  if (m.id !== event.msgId) return m;
                  const existing = m.reactions[emoji] ?? [];
                  const nextList = added
                    ? existing.includes(selfName)
                      ? existing
                      : [...existing, selfName]
                    : existing.filter((u) => u !== selfName);
                  const nextReactions = { ...m.reactions };
                  if (nextList.length > 0) nextReactions[emoji] = nextList;
                  else delete nextReactions[emoji];
                  return { ...m, reactions: nextReactions };
                }),
              },
            },
          };
        });
        persistDirectMessageReaction(targetId, friendName, event.msgId, emoji, selfName, added);
      } else if (event.mutationType === "dmRead") {
        set((s) => {
          const nextFriends = s.friends.map((f) =>
            f.watcherId === targetId ? { ...f, unreadCount: 0 } : f,
          );
          writeCachedFriends(nextFriends);
          const nextUnread = { ...s.firstUnreadMsgIdByPeer };
          delete nextUnread[targetId];
          writeFirstUnreadToStorage(nextUnread);
          return { friends: nextFriends, firstUnreadMsgIdByPeer: nextUnread };
        });
      }
      return;
    }

    if (event.type === "directMedia" || event.type === "selfDirectMediaEcho") {
      const isEcho = event.type === "selfDirectMediaEcho";
      const peerId = (isEcho ? event.targetId : event.fromWatcherId)?.trim().toLowerCase();
      if (!isValidWatcherId(peerId) || !event.mediaId || !event.dataB64) return;
      const app = useAppStore.getState();
      const tsMs = Number(event.sentAt || serverNowMs());
      const dataUrl = `data:${event.mime};base64,${event.dataB64}`;
      void dmMediaCachePut(event.mediaId, event.mime, event.dataB64, tsMs);
      const friendName = isEcho
        ? state.friends.find((f) => f.watcherId === peerId)?.username || "Friend"
        : event.fromUsername || state.friends.find((f) => f.watcherId === peerId)?.username || "Friend";
      const senderName = isEcho
        ? resolveEffectiveUsername(useSyncStore.getState().status, app.username)
        : friendName;
      const senderAvatar = isEcho ? app.avatarId : event.fromAvatarId || "";
      const entry: DirectMessageEntry = {
        id: event.mediaId,
        sender: senderName,
        avatarId: senderAvatar,
        text: "",
        replyToId: event.meta?.replyToId ?? null,
        isSelf: isEcho,
        timestampMs: tsMs,
        reactions: {},
        kind: event.kind,
        mediaMeta: {
          mediaId: event.mediaId,
          kind: event.kind,
          mime: event.mime,
          width: event.meta?.width,
          height: event.meta?.height,
          durationMs: event.meta?.durationMs,
          spoiler: event.meta?.spoiler,
          waveform: event.meta?.waveform,
          dataUrl,
        },
        delivery: isEcho ? event.delivery || "delivered" : undefined,
      };
      const isViewing = isViewingPeerThread(state, peerId);
      let wasAdded = false;
      set((s) => {
        const { nextThreads, added } = appendMessageToThread(s.threadsByPeer, peerId, entry);
        wasAdded = added;
        if (!added) return s;
        const nextUnread = { ...s.firstUnreadMsgIdByPeer };
        if (!isEcho && !isViewing && !nextUnread[peerId]) {
          nextUnread[peerId] = entry.id;
          writeFirstUnreadToStorage(nextUnread);
        }
        const nextFriends = s.friends.map((f) =>
          f.watcherId === peerId
            ? {
                ...f,
                unreadCount: isEcho || isViewing ? 0 : Math.min(99, f.unreadCount + 1),
                lastMessagePreview: formatMessagePreview(entry),
                lastMessageAt: entry.timestampMs,
              }
            : f,
        );
        writeCachedFriends(nextFriends);
        return {
          threadsByPeer: nextThreads,
          friends: nextFriends,
          firstUnreadMsgIdByPeer: nextUnread,
        };
      });
      if (wasAdded) {
        persistDirectMessage(peerId, friendName, entry);
        if (!isEcho && isViewing) {
          get().markThreadRead(peerId);
        }
        if (!isEcho && isViewing && !state.dmSoundsMuted) {
          playSoundCue("dmInThreadSoftPop", { moviePlaying: isMoviePlayingNow() });
        } else if (
          !isEcho &&
          !isViewing &&
          !state.dmMuted &&
          !state.dmSoundsMuted &&
          !(state.quietWhilePlaying && isMoviePlayingNow())
        ) {
          playSoundCue("dmReceived", { moviePlaying: isMoviePlayingNow() });
        }
      }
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
        writeFirstUnreadToStorage(nextUnread);
        const keepReadOnly = s.activeChatPeerId === wid;
        const nextRemoved = keepReadOnly ? { ...s.removedPeerIds, [wid]: true } : s.removedPeerIds;
        return {
          friends: nextFriends,
          outgoingRequests: s.outgoingRequests.filter((o) => o.targetWatcherId !== wid),
          firstUnreadMsgIdByPeer: nextUnread,
          removedPeerIds: nextRemoved,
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
      if (entry.kind === "watchTogetherCard" && entry.watchCard) {
        useWatchTogetherStore.getState().reconcileFromPeerCard(fromId, entry.watchCard);
      }
      if (isEncryptedDmText(entry.text)) {
        const peerPub = state.friends.find((f) => f.watcherId === fromId)?.pubkey;
        if (peerPub) {
          void initWatcherIdentity().then(async (id) => {
            if (!id?.pubkeyHex) return;
            const plain = await decryptDmFromPeer({
              myId: id.watcherId,
              peerId: fromId,
              myEdPubHex: id.pubkeyHex,
              peerEdPubHex: peerPub,
              encoded: entry.text,
            });
            if (!plain) return;
            set((s) => {
              const cur = s.threadsByPeer[fromId];
              if (!cur) return s;
              const nextMsgs = cur.messages.map((m) =>
                m.id === entry.id ? { ...m, text: plain } : m,
              );
              const nextFriends = syncFriendPreviewFromMessages(s.friends, fromId, nextMsgs);
              writeCachedFriends(nextFriends);
              return {
                friends: nextFriends,
                threadsByPeer: { ...s.threadsByPeer, [fromId]: { ...cur, messages: nextMsgs } },
              };
            });
            persistDirectMessageEdit(fromId, entry.sender, entry.id, plain, 0);
          });
        }
      }
      persistDirectMessage(fromId, entry.sender, entry);
      const isPeerMuted = Boolean(state.friendPrefsByPeer[fromId]?.muted);
      const peekKind = entry.kind === "partyInvite" && entry.invite ? "partyInvite" : "dm";
      if (isViewing) {
        get().markThreadRead(fromId);
        if (
          !isPeerMuted &&
          !state.dmMuted &&
          !state.dmSoundsMuted &&
          !(state.quietWhilePlaying && isMoviePlayingNow())
        ) {
          playSoundCue("dmInThreadSoftPop", { moviePlaying: isMoviePlayingNow() });
        }
      } else if (
        !isPeerMuted &&
        !(peekKind === "dm" && state.dmMuted) &&
        !(state.quietWhilePlaying && isMoviePlayingNow()) &&
        shouldShowDmPeek(useNotificationPrefsStore.getState().prefs, peekKind)
      ) {
        const now = Date.now();
        if (peekKind === "partyInvite") {
          playSoundCue("inviteReceived", { moviePlaying: isMoviePlayingNow() });
        } else {
          const prevCueAt = lastDmCueAtByPeer.get(fromId) ?? 0;
          if (!state.dmSoundsMuted && now - prevCueAt >= BURST_COALESCE_WINDOW_MS) {
            lastDmCueAtByPeer.set(fromId, now);
            playSoundCue("dmReceived", { moviePlaying: isMoviePlayingNow() });
          }
        }
        showDmPeek({
          id: peekKind === "partyInvite" ? `dmp-peer-${entry.id}` : `dm-peer-${fromId}`,
          kind: peekKind,
          fromWatcherId: fromId,
          fromUsername: entry.sender,
          fromAvatarId: entry.avatarId,
          preview:
            formatMessagePreview(entry) ||
            (getLocale() === "ar" ? "أرسل لك رسالة" : "Sent you a message"),
          createdAt: now,
          invite: entry.invite ?? undefined,
          msgId: entry.id,
        });
      }
      return;
    }

    if (event.type === "dmEcdhKey") {
      const fromId = event.fromWatcherId?.trim().toLowerCase();
      if (!isValidWatcherId(fromId)) return;
      const friend = state.friends.find((f) => f.watcherId === fromId);
      if (!friend || !friend.pubkey || !event.jwk || !event.sig) return;
      void rememberVerifiedPeerEcdhPublicKey({
        watcherId: fromId,
        pubkeyHex: friend.pubkey,
        jwk: event.jwk,
        sigHex: event.sig,
      }).then((accepted) => {
        if (accepted) {
          advertiseDmEcdhKeyToPeer(fromId);
        }
      });
      return;
    }

    if (event.type === "dmKnock") {
      const fromId = event.fromWatcherId?.trim().toLowerCase();
      if (!isValidWatcherId(fromId)) return;
      const friend = state.friends.find((f) => f.watcherId === fromId);
      if (!friend) return;
      if (
        !state.friendPrefsByPeer[fromId]?.muted &&
        !state.dmMuted &&
        !(state.quietWhilePlaying && isMoviePlayingNow()) &&
        shouldShowDmPeek(useNotificationPrefsStore.getState().prefs, "knock")
      ) {
        if (!state.dmSoundsMuted) {
          playSoundCue("knockReceived", { moviePlaying: isMoviePlayingNow() });
        }
        showDmPeek({
          id: `knock-${fromId}`,
          kind: "knock",
          fromWatcherId: fromId,
          fromUsername: event.fromUsername?.trim() || friend.username,
          fromAvatarId: event.fromAvatarId || friend.avatarId,
          preview:
            getLocale() === "ar"
              ? "يريد الانضمام إلى جلستك"
              : "Wants to join your Watch Party",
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

    if (!handleQuery && targetId) {
      if (get().friends.some((f) => f.watcherId === targetId)) {
        return { ok: false, status: "alreadyFriends", reason: "alreadyFriends" };
      }
      if (get().outgoingRequests.some((o) => o.targetWatcherId === targetId)) {
        return { ok: false, status: "alreadyPending", reason: "alreadyPending" };
      }
    }

    try {
      const res = await presenceRpc<{
        ok?: boolean;
        status?: string;
        reason?: string;
        targetId?: string;
        target?: { watcherId?: string; username?: string; avatarId?: string };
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
        const entry: OutboundFriendRequestRecord = {
          targetWatcherId: resolvedTargetId,
          targetUsername:
            res.target?.username?.trim() ||
            (handleQuery ? handleQuery.split("#")[0] || "Watcher" : "Watcher"),
          targetAvatarId: res.target?.avatarId || "",
          sentAt: Date.now(),
        };
        set((s) => ({
          outgoingPendingIds: { ...s.outgoingPendingIds, [resolvedTargetId]: true },
          outgoingRequests: [
            entry,
            ...s.outgoingRequests.filter((o) => o.targetWatcherId !== resolvedTargetId),
          ],
        }));
        playSoundCue("friendRequestSent", { moviePlaying: isMoviePlayingNow() });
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
            pubkey: res.friend.pubkey || "",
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
      if (res?.ok) {
        if (action === "accept" && res.friend) {
          if (res.friend.pubkey && res.friend.dmEcdhKey?.jwk && res.friend.dmEcdhKey?.sig) {
            void rememberVerifiedPeerEcdhPublicKey({
              watcherId: cleanId,
              pubkeyHex: res.friend.pubkey,
              jwk: res.friend.dmEcdhKey.jwk,
              sigHex: res.friend.dmEcdhKey.sig,
            });
          } else if (res.friend.online) {
            advertiseDmEcdhKeyToPeer(cleanId);
          }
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

  cancelOutgoingRequest: async (targetWatcherId) => {
    const cleanId = targetWatcherId.trim().toLowerCase();
    if (!isValidWatcherId(cleanId)) return false;
    try {
      const res = await presenceRpc<{ ok?: boolean }>({
        type: "cancelFriendRequest",
        targetId: cleanId,
      });
      if (!res?.ok) return false;
      set((s) => {
        const nextOut = { ...s.outgoingPendingIds };
        delete nextOut[cleanId];
        return {
          outgoingPendingIds: nextOut,
          outgoingRequests: s.outgoingRequests.filter((o) => o.targetWatcherId !== cleanId),
        };
      });
      return true;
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
    const nowMs = serverNowMs();

    const stickerPrefix = "__EP_DM_STICKER__:";
    const parsedStickerId =
      text.startsWith(stickerPrefix) && findDmSticker(text.slice(stickerPrefix.length).trim())
        ? text.slice(stickerPrefix.length).trim()
        : null;

    const optimistic: DirectMessageEntry = {
      id: msgId,
      sender: selfName,
      avatarId: app.avatarId,
      text: parsedStickerId ? "" : text,
      replyToId: replyToId ?? null,
      isSelf: true,
      timestampMs: nowMs,
      reactions: {},
      kind: parsedStickerId ? "sticker" : "text",
      stickerId: parsedStickerId,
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

    let rpcText: string;
    try {
      rpcText = await (async () => {
        if (parsedStickerId || !friend?.pubkey) return text;
        if (!getPeerEcdhPublicKey(cleanId)) {
          advertiseDmEcdhKeyToPeer(cleanId);
        }
        const id = await initWatcherIdentity().catch(() => null);
        if (!id?.pubkeyHex) {
          throw new Error("Local identity key unavailable for E2EE direct message.");
        }
        return await encryptDmForPeer({
          myId: id.watcherId,
          peerId: cleanId,
          myEdPubHex: id.pubkeyHex,
          peerEdPubHex: friend.pubkey,
          plaintext: text,
        });
      })();
    } catch (err) {
      set((s) => ({
        threadsByPeer: updateMessageDelivery(s.threadsByPeer, cleanId, msgId, "failed"),
      }));
      const errMsg = String(err ?? "");
      const isAr = getLocale() === "ar";
      useNotificationStore
        .getState()
        .push(
          "warn",
          errMsg.includes("E2EE_PEER_KEY_REQUIRED")
            ? isAr
              ? "بانتظار تبادل مفتاح التشفير مع صديقك (يجب أن يكون متصلاً مرة واحدة)."
              : "Waiting for friend's encrypted key exchange (they must come online once)."
            : errMsg.includes("DM_ECDH_KEY_UNLOCK_FAILED")
              ? isAr
                ? "تعذر فتح مفتاح تشفير الرسائل الخاصة المحلي."
                : "Could not unlock your local DM encryption key."
              : isAr
                ? "تعذر تشفير الرسالة الخاصة."
                : "Could not encrypt direct message.",
          4500,
          "dm-e2ee-err",
        );
      return false;
    }

    const rpcPayload = {
      type: "sendDirectMessage",
      targetId: cleanId,
      msgId,
      text: rpcText,
      replyToId: replyToId ?? undefined,
      kind: "text",
    };

    const sendRpcWithReconnectRetry = async () => {
      try {
        return await presenceRpc<{
          delivered?: boolean;
          online?: boolean;
          queued?: boolean;
        }>(rpcPayload);
      } catch (err) {
        const msg = String(err ?? "").toLowerCase();
        if (msg.includes("offline") || msg.includes("disconnected")) {
          // Presence loop wakes immediately on RPC; wait briefly for reconnect handshake and retry once.
          await new Promise((resolve) => setTimeout(resolve, 1100));
          return await presenceRpc<{
            delivered?: boolean;
            online?: boolean;
            queued?: boolean;
          }>(rpcPayload);
        }
        throw err;
      }
    };

    if (get().presenceConnectionState === "offline") {
      enqueueOutboxItem({
        id: `out-${msgId}`,
        kind: "sendText",
        targetId: cleanId,
        msgId,
        text: rpcText,
        replyToId: replyToId ?? null,
        createdAt: Date.now(),
      });
      persistDirectMessage(cleanId, friend?.username || "Friend", {
        ...optimistic,
        delivery: "sending",
      });
      return true;
    }

    try {
      const res = await sendRpcWithReconnectRetry();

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
    } catch (err) {
      const errMsg = String(err ?? "").toLowerCase();
      if (errMsg.includes("offline") || errMsg.includes("disconnected") || errMsg.includes("timed out")) {
        enqueueOutboxItem({
          id: `out-${msgId}`,
          kind: "sendText",
          targetId: cleanId,
          msgId,
          text: rpcText,
          replyToId: replyToId ?? null,
          createdAt: Date.now(),
        });
        return true;
      }
      set((s) => ({
        threadsByPeer: updateMessageDelivery(s.threadsByPeer, cleanId, msgId, "failed"),
      }));
      return false;
    }
  },

  sendDirectMedia: async (targetId, payload) => {
    const cleanId = targetId.trim().toLowerCase();
    if (!isValidWatcherId(cleanId) || !payload.dataB64) return false;
    const app = useAppStore.getState();
    const sync = useSyncStore.getState();
    const selfName = resolveEffectiveUsername(sync.status, app.username);
    const friend = get().friends.find((f) => f.watcherId === cleanId);
    const mediaId = `med-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const nowMs = serverNowMs();
    const dataUrl = `data:${payload.mime};base64,${payload.dataB64}`;
    void dmMediaCachePut(mediaId, payload.mime, payload.dataB64, nowMs);

    const optimistic: DirectMessageEntry = {
      id: mediaId,
      sender: selfName,
      avatarId: app.avatarId,
      text: "",
      replyToId: payload.meta?.replyToId ?? null,
      isSelf: true,
      timestampMs: nowMs,
      reactions: {},
      kind: payload.kind,
      mediaMeta: {
        mediaId,
        kind: payload.kind,
        mime: payload.mime,
        width: payload.meta?.width,
        height: payload.meta?.height,
        durationMs: payload.meta?.durationMs,
        spoiler: payload.meta?.spoiler,
        waveform: payload.meta?.waveform,
        dataUrl,
      },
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
        reason?: string;
      }>({
        type: "sendDirectMedia",
        targetId: cleanId,
        mediaId,
        kind: payload.kind,
        mime: payload.mime,
        dataB64: payload.dataB64,
        meta: payload.meta ?? {},
      });
      const finalStatus = res?.delivered
        ? res.online
          ? ("delivered" as const)
          : ("queued" as const)
        : ("failed" as const);
      set((s) => ({
        threadsByPeer: updateMessageDelivery(s.threadsByPeer, cleanId, mediaId, finalStatus),
      }));
      persistDirectMessage(cleanId, friend?.username || "Friend", {
        ...optimistic,
        delivery: finalStatus,
      });
      if (res?.delivered) {
        playSoundCue(payload.kind === "image" ? "dmImageSnap" : "dmVoiceRecStop", {
          moviePlaying: isMoviePlayingNow(),
        });
      }
      return Boolean(res?.delivered);
    } catch {
      set((s) => ({
        threadsByPeer: updateMessageDelivery(s.threadsByPeer, cleanId, mediaId, "failed"),
      }));
      return false;
    }
  },

  sendMovieSticker: async (targetId, stickerId, replyToId) => {
    const cleanId = targetId.trim().toLowerCase();
    const sticker = findDmSticker(stickerId);
    if (!isValidWatcherId(cleanId) || !sticker) return false;
    return await get().sendDirectMessage(cleanId, `__EP_DM_STICKER__:${sticker.id}`, replyToId);
  },

  retryDirectMessage: async (targetId, failedMsgId) => {
    const cleanId = targetId.trim().toLowerCase();
    const cur = get().threadsByPeer[cleanId];
    const target = cur?.messages.find((m) => m.id === failedMsgId && m.delivery === "failed");
    if (!cur || !target) return false;

    let mediaRetryPayload: Parameters<ReturnType<typeof get>["sendDirectMedia"]>[1] | null = null;
    if ((target.kind === "voice" || target.kind === "image") && target.mediaMeta) {
      let dataB64 = "";
      let mime = target.mediaMeta.mime;
      const extractB64 = (url: string) => {
        const idx = url.indexOf(";base64,");
        return idx !== -1 ? url.slice(idx + ";base64,".length) : "";
      };
      dataB64 = extractB64(target.mediaMeta.dataUrl || "");
      if (!dataB64 && target.mediaMeta.mediaId) {
        const cached = await dmMediaCacheGet(target.mediaMeta.mediaId).catch(() => null);
        if (cached?.found && cached.dataUrl) {
          dataB64 = extractB64(cached.dataUrl);
          mime = cached.mime || mime;
        }
      }
      if (!dataB64) return false;
      mediaRetryPayload = {
        kind: target.mediaMeta.kind,
        mime,
        dataB64,
        meta: {
          width: target.mediaMeta.width,
          height: target.mediaMeta.height,
          durationMs: target.mediaMeta.durationMs,
          spoiler: target.mediaMeta.spoiler,
          waveform: target.mediaMeta.waveform,
          replyToId: target.replyToId,
        },
      };
    }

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
    if (target.kind === "watchTogetherCard") {
      return get().sendWatchTogetherCardInDm(cleanId);
    }
    if (target.kind === "sticker" && target.stickerId) {
      return get().sendMovieSticker(cleanId, target.stickerId, target.replyToId);
    }
    if (mediaRetryPayload) {
      return get().sendDirectMedia(cleanId, mediaRetryPayload);
    }
    return get().sendDirectMessage(cleanId, target.text, target.replyToId);
  },

  discardFailedMessage: (targetId, failedMsgId) => {
    const cleanId = targetId.trim().toLowerCase();
    set((s) => {
      const thread = s.threadsByPeer[cleanId];
      if (!thread) return s;
      const nextMsgs = thread.messages.filter((m) => m.id !== failedMsgId);
      const nextFriends = syncFriendPreviewFromMessages(s.friends, cleanId, nextMsgs);
      writeCachedFriends(nextFriends);
      return {
        friends: nextFriends,
        threadsByPeer: {
          ...s.threadsByPeer,
          [cleanId]: {
            ...thread,
            messages: nextMsgs,
          },
        },
      };
    });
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
      const nowMs = serverNowMs();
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

  sendWatchTogetherCardInDm: async (targetId) => {
    const cleanId = targetId.trim().toLowerCase();
    if (!isValidWatcherId(cleanId)) return false;
    if (pendingWatchCardTargets.has(cleanId)) return false;
    const nowCheck = Date.now();
    const lastSent = lastWatchCardSentAtByPeer.get(cleanId) ?? 0;
    if (nowCheck - lastSent < WATCH_CARD_COOLDOWN_MS) return false;

    const record = useWatchTogetherStore.getState().byWatcherId[cleanId];
    if (!record || record.totalSeconds < 60) return false;

    pendingWatchCardTargets.add(cleanId);
    try {
      const watchCard = buildWatchTogetherCardPayload(record);
      const app = useAppStore.getState();
      const sync = useSyncStore.getState();
      const sender = resolveEffectiveUsername(sync.status, app.username);
      const msgId = crypto.randomUUID ? crypto.randomUUID() : `wt-${Date.now()}`;
      const nowMs = serverNowMs();
      const dur = formatWatchTogetherDuration(watchCard.totalSeconds);
      const fallbackText =
        getLocale() === "ar"
          ? `شاهدتما ${dur} معاً على Epilod`
          : `Watched ${dur} together on Epilod`;
      const friend = get().friends.find((f) => f.watcherId === cleanId);

      const entry: DirectMessageEntry = {
        id: msgId,
        sender,
        avatarId: app.avatarId,
        text: fallbackText,
        replyToId: null,
        isSelf: true,
        timestampMs: nowMs,
        reactions: {},
        kind: "watchTogetherCard",
        invite: null,
        watchCard,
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
          text: fallbackText,
          kind: "watchTogetherCard",
          watchCard,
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
          lastWatchCardSentAtByPeer.set(cleanId, Date.now());
          const player = usePlayerStore.getState();
          playSoundCue("watchTogetherSend", { moviePlaying: player.loaded && !player.paused });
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
      pendingWatchCardTargets.delete(cleanId);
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
    playSoundCue("dmReactionPop", { moviePlaying: isMoviePlayingNow() });
    if (get().presenceConnectionState === "offline") {
      enqueueOutboxItem({
        id: `react-${msgId}-${emoji}`,
        kind: "dmReaction",
        targetId: cleanId,
        msgId,
        emoji,
        added: addedResult,
        createdAt: Date.now(),
      });
      return;
    }
    void presenceSendEphemeral({
      type: "dmReaction",
      targetId: cleanId,
      msgId,
      emoji,
      added: addedResult,
    }).catch(() => {
      enqueueOutboxItem({
        id: `react-${msgId}-${emoji}`,
        kind: "dmReaction",
        targetId: cleanId,
        msgId,
        emoji,
        added: addedResult,
        createdAt: Date.now(),
      });
    });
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
    playSoundCue("dmEditConfirm", { moviePlaying: isMoviePlayingNow() });
    if (get().presenceConnectionState === "offline") {
      enqueueOutboxItem({
        id: `edit-${msgId}`,
        kind: "dmEdit",
        targetId: cleanId,
        msgId,
        text: cleanText,
        createdAt: Date.now(),
      });
      return true;
    }
    void presenceRpc<{ ok?: boolean }>({
      type: "dmEdit",
      targetId: cleanId,
      msgId,
      text: cleanText,
    }).catch(() => {
      enqueueOutboxItem({
        id: `edit-${msgId}`,
        kind: "dmEdit",
        targetId: cleanId,
        msgId,
        text: cleanText,
        createdAt: Date.now(),
      });
    });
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
    playSoundCue("dmDeleteUndo", { moviePlaying: isMoviePlayingNow() });
    if (target.delivery !== "failed") {
      if (get().presenceConnectionState === "offline") {
        enqueueOutboxItem({
          id: `del-${msgId}`,
          kind: "dmDelete",
          targetId: cleanId,
          msgId,
          createdAt: Date.now(),
        });
        return true;
      }
      void presenceRpc<{ ok?: boolean }>({
        type: "dmDelete",
        targetId: cleanId,
        msgId,
      }).catch(() => {
        enqueueOutboxItem({
          id: `del-${msgId}`,
          kind: "dmDelete",
          targetId: cleanId,
          msgId,
          createdAt: Date.now(),
        });
      });
    }
    return true;
  },

  notifyTyping: (peerId, isTyping = true) => {
    const cleanId = peerId.trim().toLowerCase();
    const friend = get().friends.find((f) => f.watcherId === cleanId);
    if (!friend || !friend.online) return;
    const now = Date.now();
    if (isTyping) {
      const prev = typingSentAtByPeer.get(cleanId) ?? 0;
      if (now - prev < TYPING_THROTTLE_MS) return;
      typingSentAtByPeer.set(cleanId, now);
    } else {
      typingSentAtByPeer.delete(cleanId);
    }
    void presenceSendEphemeral({
      type: "dmTyping",
      targetId: cleanId,
      isTyping,
    }).catch(() => undefined);
  },

  markThreadRead: (peerId) => {
    const cleanId = peerId.trim().toLowerCase();
    const friend = get().friends.find((f) => f.watcherId === cleanId);
    if (!friend) return;
    if (friend.unreadCount > 0) {
      set((s) => {
        const nextFriends = s.friends.map((f) =>
          f.watcherId === cleanId ? { ...f, unreadCount: 0 } : f,
        );
        scheduleWriteCachedFriends(nextFriends);
        return { friends: nextFriends };
      });
    }
    const thread = get().threadsByPeer[cleanId];
    const latestTs =
      thread && thread.messages.length > 0
        ? thread.messages[thread.messages.length - 1].timestampMs
        : serverNowMs();
    const prevSent = lastSentReadTsByPeer.get(cleanId) ?? 0;
    const existingPending = pendingReadByPeer.get(cleanId);
    const maxKnown = Math.max(prevSent, existingPending?.upToTs ?? 0);
    if (latestTs <= maxKnown) return;
    if (existingPending?.timer !== null && existingPending?.timer !== undefined && typeof window !== "undefined") {
      window.clearTimeout(existingPending.timer);
    }
    if (typeof window === "undefined") {
      sendDmReadNow(cleanId, latestTs);
      return;
    }
    const timer = window.setTimeout(() => {
      pendingReadByPeer.delete(cleanId);
      sendDmReadNow(cleanId, latestTs);
    }, DM_READ_DEBOUNCE_MS);
    pendingReadByPeer.set(cleanId, { timer, upToTs: latestTs });
  },

  markThreadUnread: (peerId, msgId) => {
    const cleanId = peerId.trim().toLowerCase();
    if (!isValidWatcherId(cleanId)) return;
    set((s) => {
      const thread = s.threadsByPeer[cleanId];
      const fallbackMsgId =
        msgId ||
        (thread && thread.messages.length > 0
          ? thread.messages[thread.messages.length - 1].id
          : undefined);
      const nextFriends = s.friends.map((f) =>
        f.watcherId === cleanId ? { ...f, unreadCount: Math.max(1, f.unreadCount) } : f,
      );
      writeCachedFriends(nextFriends);
      const nextFirstUnread = fallbackMsgId
        ? { ...s.firstUnreadMsgIdByPeer, [cleanId]: fallbackMsgId }
        : s.firstUnreadMsgIdByPeer;
      return {
        friends: nextFriends,
        firstUnreadMsgIdByPeer: nextFirstUnread,
        activeChatPeerId: s.activeChatPeerId === cleanId ? null : s.activeChatPeerId,
      };
    });
  },

  setDraft: (peerId, text) => {
    const cleanId = peerId.trim().toLowerCase();
    if (!isValidWatcherId(cleanId)) return;
    const bounded = text.slice(0, 1000);
    set((s) => {
      const next = { ...s.draftsByPeer };
      if (bounded) next[cleanId] = bounded;
      else delete next[cleanId];
      writeDraftsToStorage(next);
      return { draftsByPeer: next };
    });
  },

  setFriendPref: (peerId, patch) => {
    const cleanId = peerId.trim().toLowerCase();
    if (!isValidWatcherId(cleanId)) return;
    set((s) => {
      const cur = s.friendPrefsByPeer[cleanId] ?? {};
      const merged: LocalFriendPrefs = { ...cur, ...patch };
      if (typeof merged.nickname === "string") {
        merged.nickname = merged.nickname.trim().slice(0, 32);
      }
      const next = { ...s.friendPrefsByPeer, [cleanId]: merged };
      writeFriendPrefsToStorage(next);
      if (patch.closeFriend !== undefined) {
        const enabled = Boolean(patch.closeFriend);
        const nextFriends = s.friends.map((f) =>
          f.watcherId === cleanId ? { ...f, isCloseFriend: enabled } : f,
        );
        scheduleWriteCachedFriends(nextFriends);
        return { friendPrefsByPeer: next, friends: nextFriends };
      }
      return { friendPrefsByPeer: next };
    });
    if (patch.closeFriend !== undefined) {
      const enabled = Boolean(patch.closeFriend);
      if (get().presenceConnectionState !== "connected") {
        pendingCloseFriendSyncByPeer.set(cleanId, enabled);
      } else {
        syncCloseFriendToServer(cleanId, enabled);
      }
    }
  },

  toggleBookmark: (peerId, msgId) => {
    const cleanId = peerId.trim().toLowerCase();
    if (!isValidWatcherId(cleanId) || !msgId) return;
    set((s) => {
      const cur = s.bookmarkedMsgIdsByPeer[cleanId] ?? [];
      const exists = cur.includes(msgId);
      const nextList = exists
        ? cur.filter((id) => id !== msgId)
        : [msgId, ...cur].slice(0, 50);
      const next = { ...s.bookmarkedMsgIdsByPeer };
      if (nextList.length > 0) next[cleanId] = nextList;
      else delete next[cleanId];
      writeBookmarksToStorage(next);
      return { bookmarkedMsgIdsByPeer: next };
    });
  },

  clearFriendChat: (peerId) => {
    const cleanId = peerId.trim().toLowerCase();
    if (!isValidWatcherId(cleanId)) return;
    set((s) => {
      const nextFriends = s.friends.map((f) =>
        f.watcherId === cleanId
          ? { ...f, lastMessagePreview: "", lastMessageAt: 0, unreadCount: 0 }
          : f,
      );
      writeCachedFriends(nextFriends);
      const nextBookmarks = { ...s.bookmarkedMsgIdsByPeer };
      delete nextBookmarks[cleanId];
      writeBookmarksToStorage(nextBookmarks);
      const nextUnread = { ...s.firstUnreadMsgIdByPeer };
      delete nextUnread[cleanId];
      return {
        friends: nextFriends,
        bookmarkedMsgIdsByPeer: nextBookmarks,
        firstUnreadMsgIdByPeer: nextUnread,
        threadsByPeer: {
          ...s.threadsByPeer,
          [cleanId]: { messages: [], hasMore: false, loaded: true, loadingMore: false },
        },
      };
    });
    clearDmHistory(cleanId);
  },

  trimThreadToRecent: (peerId) => {
    const cleanId = peerId.trim().toLowerCase();
    const thread = get().threadsByPeer[cleanId];
    if (!thread || thread.messages.length <= MAX_THREAD_MESSAGES) return;
    set((s) => {
      const cur = s.threadsByPeer[cleanId];
      if (!cur || cur.messages.length <= MAX_THREAD_MESSAGES) return s;
      return {
        threadsByPeer: {
          ...s.threadsByPeer,
          [cleanId]: {
            ...cur,
            messages: cur.messages.slice(-MAX_THREAD_MESSAGES),
            hasMore: true,
          },
        },
      };
    });
  },

  setAvailabilityMode: (mode) => {
    writeAvailabilityToStorage(mode);
    set({ availabilityMode: mode });
    const app = useAppStore.getState();
    const notifPrefs = useNotificationPrefsStore.getState().prefs;
    const invitesMuted = !(notifPrefs.enabled && notifPrefs.partyInvitations);
    void presenceSetState(
      get().presencePrivacy === "public" && app.screen === "room" && Boolean(app.roomCode),
      invitesMuted,
      {
        availability: mode,
        customStatus: get().customStatus,
      },
    ).catch(() => undefined);
  },

  setCustomStatus: (status) => {
    const clean = status.trim().slice(0, 48);
    writeCustomStatusToStorage(clean);
    set({ customStatus: clean });
    const app = useAppStore.getState();
    const notifPrefs = useNotificationPrefsStore.getState().prefs;
    const invitesMuted = !(notifPrefs.enabled && notifPrefs.partyInvitations);
    void presenceSetState(
      get().presencePrivacy === "public" && app.screen === "room" && Boolean(app.roomCode),
      invitesMuted,
      {
        availability: get().availabilityMode,
        customStatus: clean,
      },
    ).catch(() => undefined);
  },

  addSharedWatchlistItem: (peerId, title) => {
    const cleanId = peerId.trim().toLowerCase();
    const cleanTitle = title.trim().slice(0, 48);
    if (!isValidWatcherId(cleanId) || !cleanTitle) return;
    let added = false;
    set((s) => {
      const existing = s.sharedWatchlistByPeer[cleanId] ?? [];
      if (existing.some((t) => t.toLowerCase() === cleanTitle.toLowerCase())) return s;
      added = true;
      const nextList = [cleanTitle, ...existing].slice(0, MAX_SHARED_WATCHLIST);
      const nextMap = { ...s.sharedWatchlistByPeer, [cleanId]: nextList };
      writeSharedWatchlistToStorage(nextMap);
      return { sharedWatchlistByPeer: nextMap };
    });
    if (!added) return;
    if (get().presenceConnectionState === "connected") {
      syncWatchlistOpToServer(cleanId, "add", cleanTitle);
    } else {
      enqueuePendingWatchlistOp(cleanId, { action: "add", title: cleanTitle });
    }
  },

  removeSharedWatchlistItem: (peerId, title) => {
    const cleanId = peerId.trim().toLowerCase();
    const cleanTitle = title.trim().slice(0, 48);
    if (!isValidWatcherId(cleanId) || !cleanTitle) return;
    set((s) => {
      const existing = s.sharedWatchlistByPeer[cleanId] ?? [];
      const nextList = existing.filter((t) => t.toLowerCase() !== cleanTitle.toLowerCase());
      const nextMap = { ...s.sharedWatchlistByPeer, [cleanId]: nextList };
      writeSharedWatchlistToStorage(nextMap);
      return { sharedWatchlistByPeer: nextMap };
    });
    if (get().presenceConnectionState === "connected") {
      syncWatchlistOpToServer(cleanId, "remove", cleanTitle);
    } else {
      enqueuePendingWatchlistOp(cleanId, { action: "remove", title: cleanTitle });
    }
  },
}));

// Keep legacy dmMuted flag synchronized whenever centralized notification preferences change.
useNotificationPrefsStore.subscribe((state) => {
  const nextMuted = !(state.prefs.enabled && state.prefs.directMessages);
  writeDmMutedToStorage(nextMuted);
  if (useFriendsStore.getState().dmMuted !== nextMuted) {
    useFriendsStore.setState({ dmMuted: nextMuted });
  }
});
