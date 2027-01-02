import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getLocale } from "../i18n";
import { isDesktop, safeInvoke } from "./bridge";
import { dpapiProtectSecret, dpapiUnprotectSecret } from "./localLibrary";
import { CLOUD_ENDPOINT } from "./syncStatusDisplay";
import type { WatchTogetherCardPayload } from "./watchTogether";

export type PresenceConnectionState = "connecting" | "connected" | "offline";

export function resolvePresenceEndpoint(endpoint?: string | null): string {
  const clean = (endpoint ?? "").trim();
  const low = clean.toLowerCase();
  if (
    low.startsWith("wss://") ||
    low.startsWith("https://") ||
    low.startsWith("ws://") ||
    low.startsWith("http://")
  ) {
    return clean;
  }
  return CLOUD_ENDPOINT;
}

export interface WatcherIdentity {
  watcherId: string;
  secret: string;
  inviteCap: string;
  friendTag: string;
  pubkeyHex?: string;
  newlyCreated?: boolean;
}

export interface PresencePeekEntry {
  online: boolean;
  inRoom: boolean;
}

export interface PresenceInviteResult {
  delivered: boolean;
  reason?: string | null;
}

export interface IncomingPresenceInvite {
  inviteId: string;
  fromWatcherId: string;
  fromUsername: string;
  fromAvatarId?: string;
  roomName: string;
  roomNickname?: string;
  literalRoom: boolean;
  serverHost?: string;
  mediaTitle?: string;
  roomPassword?: string;
  sentAt: number;
}

export interface PeerWatcherCardEvent {
  username: string;
  watcherId: string;
  inviteCap: string;
  avatarId: string;
  pubkey?: string;
  pubkeyVerified?: boolean;
}

export type WatcherBadgeTier =
  | "none"
  | "verified"
  | "og_beta"
  | "founder"
  | "vip"
  | "early_supporter"
  | "staff";

export interface FriendPresenceRecord {
  watcherId: string;
  username: string;
  avatarId: string;
  pubkey?: string;
  dmEcdhKey?: { jwk: JsonWebKey; sig: string } | null;
  online: boolean;
  inRoom: boolean;
  mediaLabel: string;
  availability?: "online" | "dnd" | "idle" | "offline";
  customStatus?: string;
  badgeTier?: WatcherBadgeTier;
  badgeLabel?: string;
  badgeExplicit?: boolean;
  lastSeenAt: number;
  isCloseFriend?: boolean;
  peerMarkedCloseFriend?: boolean;
  sharedWatchlist?: string[];
}

export interface FriendRequestRecord {
  fromWatcherId: string;
  fromUsername: string;
  fromAvatarId: string;
  sentAt: number;
}

export interface OutboundFriendRequestRecord {
  targetWatcherId: string;
  targetUsername: string;
  targetAvatarId: string;
  sentAt: number;
}

export interface DmPartyInviteTicket {
  roomName: string;
  roomNickname?: string;
  literalRoom: boolean;
  serverHost?: string;
  mediaTitle?: string;
  roomPassword?: string;
}

export interface IncomingDirectMessagePayload {
  seq?: number;
  msgId: string;
  fromWatcherId: string;
  fromUsername: string;
  fromAvatarId?: string;
  text: string;
  replyToId?: string | null;
  kind?: "text" | "partyInvite" | "watchTogetherCard";
  invite?: DmPartyInviteTicket | null;
  watchCard?: WatchTogetherCardPayload | null;
  sentAt: number;
}

export interface BlockedUserRecord {
  watcherId: string;
  username: string;
  blockedAt: number;
}

export interface OfflineMutationPayload {
  seq: number;
  type: "dmEdit" | "dmDelete" | "dmReaction" | "dmRead";
  fromWatcherId: string;
  msgId?: string;
  text?: string;
  emoji?: string;
  added?: boolean;
  sentAt: number;
}

export interface DirectMediaMeta {
  width?: number;
  height?: number;
  durationMs?: number;
  spoiler?: boolean;
  replyToId?: string | null;
  waveform?: number[];
}

export interface OfflineMediaPayload {
  mediaId: string;
  fromWatcherId: string;
  fromUsername: string;
  fromAvatarId?: string;
  kind: "image" | "voice";
  mime: string;
  dataB64: string;
  meta?: DirectMediaMeta;
  sentAt: number;
}

export interface PresenceReadyPayload {
  serverTimeMs: number;
  myHandle?: string;
  selfDmEcdhKey?: { jwk: JsonWebKey; sig: string } | null;
  selfBadge?: { tier: WatcherBadgeTier; label?: string; explicit?: boolean } | null;
  selfModeration?: { voiceMuted: boolean; chatMuted: boolean };
  friends: FriendPresenceRecord[];
  requests: FriendRequestRecord[];
  outboundRequests?: OutboundFriendRequestRecord[];
  blocked?: BlockedUserRecord[];
  inbox: IncomingDirectMessagePayload[];
  mutations?: OfflineMutationPayload[];
  offlineMedia?: OfflineMediaPayload[];
}

export type PresenceEventPayload =
  | ({ type: "friendPresence" } & FriendPresenceRecord)
  | ({ type: "friendRequest" } & FriendRequestRecord)
  | { type: "friendRequestCancelled"; fromWatcherId: string }
  | { type: "outboundRequestCancelled"; targetWatcherId: string }
  | { type: "friendAccepted"; friend: FriendPresenceRecord }
  | { type: "friendRemoved"; watcherId: string }
  | { type: "friendCloseFriend"; watcherId: string; peerMarkedCloseFriend: boolean }
  | { type: "selfCloseFriendSync"; watcherId: string; isCloseFriend: boolean }
  | {
      type: "sharedWatchlistUpdated";
      watcherId: string;
      items: string[];
      actor?: "peer" | "self";
      action?: "add" | "remove";
      title?: string;
    }
  | { type: "handleUpdated"; handle: string }
  | { type: "keyChanged"; watcherId: string }
  | ({ type: "directMessage" } & IncomingDirectMessagePayload)
  | {
      type: "selfDirectMessageEcho";
      targetId: string;
      msgId: string;
      text: string;
      replyToId?: string | null;
      kind?: "text" | "partyInvite" | "watchTogetherCard";
      invite?: DmPartyInviteTicket | null;
      watchCard?: WatchTogetherCardPayload | null;
      delivery?: "delivered" | "queued";
      sentAt: number;
    }
  | {
      type: "selfDmMutationEcho";
      mutationType: "dmEdit" | "dmDelete" | "dmReaction" | "dmRead";
      targetId: string;
      msgId?: string;
      text?: string;
      emoji?: string;
      added?: boolean;
      upToTs?: number;
      sentAt: number;
    }
  | { type: "dmTyping"; fromWatcherId: string; isTyping: boolean; sentAt: number }
  | { type: "dmRead"; fromWatcherId: string; upToTs: number; sentAt: number }
  | {
      type: "dmReaction";
      fromWatcherId: string;
      msgId: string;
      emoji: string;
      added: boolean;
      sentAt: number;
    }
  | {
      type: "dmEdit";
      fromWatcherId: string;
      msgId: string;
      text: string;
      editedAtMs: number;
    }
  | {
      type: "dmDelete";
      fromWatcherId: string;
      msgId: string;
    }
  | {
      type: "dmKnock";
      fromWatcherId: string;
      fromUsername?: string;
      fromAvatarId?: string;
      sentAt: number;
    }
  | {
      type: "dmEcdhKey";
      fromWatcherId: string;
      jwk: JsonWebKey;
      sig?: string;
      sentAt: number;
    }
  | ({ type: "directMedia" } & OfflineMediaPayload)
  | {
      type: "selfDirectMediaEcho";
      targetId: string;
      mediaId: string;
      kind: "image" | "voice";
      mime: string;
      dataB64: string;
      meta?: DirectMediaMeta;
      delivery?: "delivered" | "queued";
      sentAt: number;
    }
  | {
      type: "adminNotice";
      title?: string;
      message: string;
      severity?: "info" | "warning";
      sentAt?: number;
    }
  | {
      type: "adminStatus";
      badgeTier: WatcherBadgeTier;
      badgeLabel?: string;
      voiceMuted: boolean;
      chatMuted: boolean;
    }
  | {
      type: "adminRestriction";
      status: "banned" | "suspended";
      reason?: string;
      expiresAtMs?: number | null;
    }
  | {
      type: "adminKick";
      reason?: string;
    }
  | {
      type: "adminProfileReset";
      resetName?: boolean;
      resetAvatar?: boolean;
      username?: string;
      avatarId?: string;
    };

const IDENTITY_STORAGE_KEY = "ep.watcherIdentity.v1";
const WATCHER_ID_RE = /^w_[0-9a-f]{24}$/i;
const HEX32_RE = /^[0-9a-f]{32}$/i;
const HEX64_RE = /^[0-9a-f]{64}$/i;
const HEX6_RE = /^[0-9a-f]{6}$/i;
const FRIEND_TAG_RE = /^(?:[0-9a-f]{6}|[0-9a-f]{32})$/i;

const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CROCKFORD_LOOKUP: Record<string, number> = (() => {
  const map: Record<string, number> = {};
  for (let i = 0; i < CROCKFORD_ALPHABET.length; i++) {
    map[CROCKFORD_ALPHABET[i]] = i;
  }
  map.O = 0;
  map.I = 1;
  map.L = 1;
  return map;
})();

export function isValidWatcherId(raw: string | null | undefined): boolean {
  return typeof raw === "string" && WATCHER_ID_RE.test(raw.trim());
}

export function isValidInviteCap(raw: string | null | undefined): boolean {
  return typeof raw === "string" && HEX32_RE.test(raw.trim());
}

export function isValidFriendTag(raw: string | null | undefined): boolean {
  return typeof raw === "string" && FRIEND_TAG_RE.test(raw.trim());
}

function randomHexBytes(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteCount; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export { normalizeFriendHandle } from "./webviewHardening";
import type { NotificationPreferences } from "./notificationPrefs";

export function encodeFriendCode(watcherId: string, friendTag: string): string {
  const cleanId = watcherId.trim().toLowerCase();
  const cleanTag = friendTag.trim().toLowerCase();
  if (!WATCHER_ID_RE.test(cleanId) || !HEX6_RE.test(cleanTag)) return "";
  const hex = `${cleanId.slice(2)}${cleanTag}`;
  const bytes = new Uint8Array(15);
  for (let i = 0; i < 15; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  let bits = 0;
  let value = 0;
  let encoded = "";
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      encoded += CROCKFORD_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return `EP-${encoded.slice(0, 4)}-${encoded.slice(4, 8)}-${encoded.slice(8, 12)}-${encoded.slice(12, 16)}-${encoded.slice(16, 20)}-${encoded.slice(20, 24)}`;
}

export function decodeFriendCode(
  raw: string | null | undefined,
): { watcherId: string; friendTag: string } | null {
  if (typeof raw !== "string") return null;
  let text = raw.trim();
  const deepPrefix = "epilod://friend/";
  const lowIdx = text.toLowerCase().indexOf(deepPrefix);
  if (lowIdx >= 0) {
    text = text.slice(lowIdx + deepPrefix.length);
  }
  text = text.toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (text.startsWith("EP") && text.length === 26) {
    text = text.slice(2);
  }
  if (text.length !== 24) return null;

  const bytes = new Uint8Array(15);
  let bits = 0;
  let value = 0;
  let outIdx = 0;
  for (let i = 0; i < text.length; i++) {
    const n = CROCKFORD_LOOKUP[text[i]];
    if (n === undefined) return null;
    value = (value << 5) | n;
    bits += 5;
    if (bits >= 8) {
      bytes[outIdx++] = (value >>> (bits - 8)) & 0xff;
      bits -= 8;
    }
  }
  if (outIdx !== 15) return null;

  let hex = "";
  for (let i = 0; i < 15; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  const watcherId = `w_${hex.slice(0, 24)}`;
  const friendTag = hex.slice(24, 30);
  if (!WATCHER_ID_RE.test(watcherId) || !HEX6_RE.test(friendTag)) return null;
  return { watcherId, friendTag };
}

interface StoredWatcherIdentity {
  watcherId?: string;
  secret?: string;
  encryptedSecret?: string;
  inviteCap?: string;
  friendTag?: string;
  pubkeyHex?: string;
}

interface PublicIdentityDto {
  watcherId: string;
  pubkeyHex: string;
  inviteCap: string;
  friendTag: string;
  hasLegacySecret: boolean;
  newlyCreated?: boolean;
}

let cachedIdentity: WatcherIdentity | null = null;
let pendingInitPromise: Promise<WatcherIdentity> | null = null;

function persistIdentityToStorage(
  identity: WatcherIdentity,
  encryptedSecret?: string,
): void {
  if (typeof localStorage === "undefined") return;
  try {
    const payload: StoredWatcherIdentity = encryptedSecret
      ? {
          watcherId: identity.watcherId,
          encryptedSecret,
          inviteCap: identity.inviteCap,
          friendTag: identity.friendTag,
        }
      : {
          watcherId: identity.watcherId,
          secret: identity.secret,
          inviteCap: identity.inviteCap,
          friendTag: identity.friendTag,
        };
    localStorage.setItem(IDENTITY_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function getOrCreateWatcherIdentity(): WatcherIdentity {
  if (cachedIdentity && (cachedIdentity.secret || cachedIdentity.pubkeyHex)) {
    return cachedIdentity;
  }

  let existingEncryptedSecret = "";
  if (typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(IDENTITY_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as StoredWatcherIdentity | null;
        const watcherId = parsed?.watcherId?.trim().toLowerCase() ?? "";
        const secret = parsed?.secret?.trim().toLowerCase() ?? "";
        const enc = typeof parsed?.encryptedSecret === "string" ? parsed.encryptedSecret.trim() : "";
        const inviteCap = parsed?.inviteCap?.trim().toLowerCase() ?? "";
        const pubkeyHex = typeof parsed?.pubkeyHex === "string" ? parsed.pubkeyHex.trim().toLowerCase() : "";
        let friendTag = parsed?.friendTag?.trim().toLowerCase() ?? "";
        const tagWasMissing = !FRIEND_TAG_RE.test(friendTag);
        if (tagWasMissing && !HEX64_RE.test(pubkeyHex)) {
          friendTag = randomHexBytes(3);
        }

        if (WATCHER_ID_RE.test(watcherId) && HEX32_RE.test(inviteCap)) {
          if (HEX64_RE.test(pubkeyHex)) {
            const loaded: WatcherIdentity = {
              watcherId,
              secret: "",
              inviteCap,
              friendTag,
              pubkeyHex,
            };
            cachedIdentity = loaded;
            return loaded;
          }
          if (HEX64_RE.test(secret)) {
            const loaded: WatcherIdentity = { watcherId, secret, inviteCap, friendTag };
            cachedIdentity = loaded;
            if (tagWasMissing) {
              persistIdentityToStorage(loaded);
            }
            return loaded;
          }
          if (enc) {
            // Preserve existing watcherId & friendTag until async DPAPI unlock completes.
            existingEncryptedSecret = enc;
            return { watcherId, secret: "", inviteCap, friendTag };
          }
        }
      }
    } catch {
      // Fall through only when non-desktop or no stored identity exists
    }
  }

  if (existingEncryptedSecret || isDesktop()) {
    return cachedIdentity ?? {
      watcherId: "",
      secret: "",
      inviteCap: "",
      friendTag: "",
    };
  }

  const created: WatcherIdentity = {
    watcherId: `w_${randomHexBytes(12)}`,
    secret: randomHexBytes(32),
    inviteCap: randomHexBytes(16),
    friendTag: randomHexBytes(3),
  };
  cachedIdentity = created;
  persistIdentityToStorage(created);
  return created;
}

export function getExportableWatcherIdentityJson(): string | null {
  if (cachedIdentity && HEX64_RE.test(cachedIdentity.secret)) {
    return JSON.stringify(cachedIdentity);
  }
  if (typeof localStorage === "undefined") return null;
  return localStorage.getItem(IDENTITY_STORAGE_KEY);
}

function persistPublicIdentityToStorage(identity: WatcherIdentity): void {
  if (typeof localStorage === "undefined") return;
  try {
    const payload: StoredWatcherIdentity = {
      watcherId: identity.watcherId,
      inviteCap: identity.inviteCap,
      friendTag: identity.friendTag,
      pubkeyHex: identity.pubkeyHex || "",
    };
    localStorage.setItem(IDENTITY_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function hasPresenceBootstrapCredentials(
  identity: Pick<WatcherIdentity, "secret" | "pubkeyHex"> | null | undefined,
): boolean {
  return Boolean(identity && (identity.secret || identity.pubkeyHex));
}

export function resetCachedWatcherIdentity(): void {
  cachedIdentity = null;
  pendingInitPromise = null;
}

export async function initWatcherIdentity(): Promise<WatcherIdentity> {
  if (
    cachedIdentity &&
    (Boolean(cachedIdentity.pubkeyHex) || (!isDesktop() && HEX64_RE.test(cachedIdentity.secret)))
  ) {
    return cachedIdentity;
  }
  if (pendingInitPromise) return pendingInitPromise;

  pendingInitPromise = (async () => {
    try {
      if (isDesktop()) {
        let legId: string | undefined;
        let legSecret: string | undefined;
        let legEncSecret: string | undefined;
        let legCap: string | undefined;
        let legTag: string | undefined;
        if (typeof localStorage !== "undefined") {
          try {
            const raw = localStorage.getItem(IDENTITY_STORAGE_KEY);
            if (raw) {
              const parsed = JSON.parse(raw) as StoredWatcherIdentity | null;
              legId = parsed?.watcherId?.trim().toLowerCase() || undefined;
              legCap = parsed?.inviteCap?.trim().toLowerCase() || undefined;
              legTag = parsed?.friendTag?.trim().toLowerCase() || undefined;
              const plainSec = parsed?.secret?.trim().toLowerCase() || "";
              const enc = typeof parsed?.encryptedSecret === "string" ? parsed.encryptedSecret.trim() : "";
              if (enc) legEncSecret = enc;
              if (HEX64_RE.test(plainSec)) {
                legSecret = plainSec;
              } else if (enc) {
                const dec = (await dpapiUnprotectSecret(enc).catch(() => "")).trim().toLowerCase();
                if (HEX64_RE.test(dec)) legSecret = dec;
              }
            }
          } catch {
            // Ignore malformed localStorage
          }
        }
        try {
          const dto = await safeInvoke<PublicIdentityDto>("identity_get_or_create", {
            legacyWatcherId: legId ?? null,
            legacySecret: legSecret ?? null,
            legacyEncryptedSecret: legEncSecret ?? null,
            legacyInviteCap: legCap ?? null,
            legacyFriendTag: legTag ?? null,
          });
          if (dto && WATCHER_ID_RE.test(dto.watcherId)) {
            const vaultBacked: WatcherIdentity = {
              watcherId: dto.watcherId,
              secret: "",
              inviteCap: dto.inviteCap,
              friendTag: dto.friendTag,
              pubkeyHex: dto.pubkeyHex,
              newlyCreated: Boolean(dto.newlyCreated),
            };
            cachedIdentity = vaultBacked;
            // Strip any legacy plaintext/DPAPI secret from localStorage once vaulted in Rust DPAPI.
            persistPublicIdentityToStorage(vaultBacked);
            return vaultBacked;
          }
          throw new Error(
            getLocale() === "ar"
              ? "أعادت خزنة الهوية بيانات غير صالحة."
              : "Desktop identity vault returned an invalid identity payload.",
          );
        } catch (err) {
          // Never wipe localStorage or silently generate a replacement identity on desktop vault failure.
          if (legId && WATCHER_ID_RE.test(legId) && legSecret && HEX64_RE.test(legSecret)) {
            const fallbackId: WatcherIdentity = {
              watcherId: legId,
              secret: legSecret,
              inviteCap: legCap || "",
              friendTag: legTag || "",
            };
            cachedIdentity = fallbackId;
            return fallbackId;
          }
          throw err instanceof Error
            ? err
            : new Error(
                getLocale() === "ar"
                  ? "تعذّر تحميل خزنة هوية Epilod."
                  : "Failed to load Epilod identity vault.",
              );
        }
      }

      let id = getOrCreateWatcherIdentity();
      if (!HEX64_RE.test(id.secret)) {
        cachedIdentity = null;
        if (typeof localStorage !== "undefined") {
          localStorage.removeItem(IDENTITY_STORAGE_KEY);
        }
        id = getOrCreateWatcherIdentity();
      }
      if (isDesktop() && HEX64_RE.test(id.secret)) {
        const encrypted = await dpapiProtectSecret(id.secret).catch(() => "");
        if (encrypted) {
          persistIdentityToStorage(id, encrypted);
        }
      }
      return id;
    } finally {
      pendingInitPromise = null;
    }
  })();

  return pendingInitPromise;
}

export async function updateStoredFriendTag(friendTag: string): Promise<WatcherIdentity> {
  const clean = friendTag.trim().toLowerCase();
  const base = await initWatcherIdentity();
  if (!FRIEND_TAG_RE.test(clean)) return base;
  if (isDesktop() && base.pubkeyHex) {
    try {
      const dto = await safeInvoke<PublicIdentityDto>("identity_rotate_friend_tag", {
        newTag: clean,
      });
      const nextVault: WatcherIdentity = {
        ...base,
        friendTag: dto.friendTag,
      };
      cachedIdentity = nextVault;
      persistPublicIdentityToStorage(nextVault);
      return nextVault;
    } catch {
      // Fallback below
    }
  }
  const next: WatcherIdentity = {
    ...base,
    friendTag: clean,
  };
  cachedIdentity = next;
  if (isDesktop()) {
    const encrypted = await dpapiProtectSecret(next.secret).catch(() => "");
    persistIdentityToStorage(next, encrypted || undefined);
  } else {
    persistIdentityToStorage(next);
  }
  return next;
}

export async function rotateFriendTag(): Promise<WatcherIdentity> {
  return updateStoredFriendTag(randomHexBytes(16));
}

export async function syncSendWatcherCard(
  watcherId: string,
  inviteCap: string,
  avatarId: string,
): Promise<void> {
  if (!isDesktop()) return;
  await safeInvoke("sync_send_watcher_card", {
    watcherId,
    inviteCap,
    avatarId,
  });
}

export async function presenceIssueRoomToken(roomHash: string): Promise<string> {
  if (!isDesktop()) return "";
  try {
    const res = await presenceRpc<{ ok?: boolean; roomToken?: string }>({
      type: "issueRoomToken",
      roomHash: roomHash.slice(0, 64),
    });
    return res?.ok && typeof res.roomToken === "string" ? res.roomToken : "";
  } catch {
    return "";
  }
}

export async function presenceRevokeRoomTokens(): Promise<void> {
  if (!isDesktop()) return;
  try {
    await presenceSendEphemeral({ type: "revokeRoomTokens" });
  } catch {
    // Ignore when offline
  }
}

export async function presenceConfigure(params: {
  endpoint: string;
  watcherId: string;
  secret?: string;
  cap: string;
  friendTag?: string;
  username?: string;
  avatarId?: string;
  inRoom: boolean;
  invisible?: boolean;
  mediaLabel?: string;
  availability?: "online" | "dnd" | "idle";
  customStatus?: string;
  muted: boolean;
  dmMuted?: boolean;
}): Promise<void> {
  if (!isDesktop()) return;
  await safeInvoke("presence_configure", params);
}

export async function presenceReconnect(): Promise<void> {
  if (!isDesktop()) return;
  await safeInvoke("presence_reconnect");
}

export async function presenceSetNotificationPrefs(
  prefs: NotificationPreferences,
): Promise<void> {
  if (!isDesktop()) return;
  try {
    await safeInvoke("presence_set_notification_prefs", {
      enabled: prefs.enabled,
      windowsDesktop: prefs.windowsDesktop,
      directMessages: prefs.directMessages,
      friendRequests: prefs.friendRequests,
      partyInvitations: prefs.partyInvitations,
      hideMessagePreview: prefs.hideMessagePreview,
    });
  } catch {
    // Ignore when presence runtime isn't active
  }
}

export async function presenceSetState(
  inRoom: boolean,
  muted: boolean,
  opts?: {
    invisible?: boolean;
    mediaLabel?: string;
    availability?: "online" | "dnd" | "idle";
    customStatus?: string;
    username?: string;
    avatarId?: string;
    dmMuted?: boolean;
  },
): Promise<void> {
  if (!isDesktop()) return;
  await safeInvoke("presence_set_state", {
    inRoom,
    invisible: opts?.invisible,
    muted,
    mediaLabel: opts?.mediaLabel,
    availability: opts?.availability,
    customStatus: opts?.customStatus,
    username: opts?.username,
    avatarId: opts?.avatarId,
    dmMuted: opts?.dmMuted,
  });
}

export async function presencePeek(
  endpoint: string,
  peers: Array<[string, string]>,
): Promise<Record<string, PresencePeekEntry>> {
  if (!isDesktop() || peers.length === 0) return {};
  return safeInvoke<Record<string, PresencePeekEntry>>("presence_peek", {
    endpoint,
    peers,
  });
}

export async function presenceSendInvite(args: {
  targetId: string;
  targetCap: string;
  fromWatcherId: string;
  fromUsername: string;
  fromAvatarId: string;
  roomName: string;
  roomNickname: string;
  literalRoom: boolean;
  serverHost: string;
  mediaTitle: string;
  roomPassword: string;
}): Promise<PresenceInviteResult> {
  if (!isDesktop()) {
    return { delivered: false, reason: "offline" };
  }
  return safeInvoke<PresenceInviteResult>("presence_send_invite", { args });
}

export async function presenceRpc<T = Record<string, unknown>>(
  payload: Record<string, unknown>,
): Promise<T> {
  if (!isDesktop()) {
    throw new Error(
      getLocale() === "ar"
        ? "قناة التواجد متاحة فقط في تطبيق سطح المكتب."
        : "Presence channel is only available on the desktop app.",
    );
  }
  return safeInvoke<T>("presence_rpc", { payload });
}

export async function presenceSendEphemeral(
  payload: Record<string, unknown>,
): Promise<void> {
  if (!isDesktop()) return;
  await safeInvoke("presence_send_ephemeral", { payload });
}

export async function presenceAckMedia(mediaIds: string[]): Promise<void> {
  if (!isDesktop() || mediaIds.length === 0) return;
  await presenceSendEphemeral({ type: "ackMedia", mediaIds });
}

function noopUnlisten(): UnlistenFn {
  return () => undefined;
}

export async function onSyncPeerWatcher(
  cb: (card: PeerWatcherCardEvent) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<PeerWatcherCardEvent>("sync://peer-watcher", (e) => cb(e.payload));
}

export async function onPresenceInvite(
  cb: (invite: IncomingPresenceInvite) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<IncomingPresenceInvite>("presence://invite", (e) => cb(e.payload));
}

export async function onPresenceToastClicked(
  cb: (inviteId: string) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<string>("presence://toast-clicked", (e) => cb(e.payload));
}

export async function onPresenceReady(
  cb: (payload: PresenceReadyPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<PresenceReadyPayload>("presence://ready", (e) => cb(e.payload));
}

export async function onPresenceEvent(
  cb: (payload: PresenceEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<PresenceEventPayload>("presence://event", (e) => cb(e.payload));
}

export async function onPresenceStatus(
  cb: (state: PresenceConnectionState) => void,
): Promise<UnlistenFn> {
  if (!isDesktop()) return noopUnlisten();
  return listen<{ state?: string }>("presence://status", (e) => {
    const st = e.payload?.state;
    if (st === "connecting" || st === "connected" || st === "offline") {
      cb(st);
    }
  });
}
