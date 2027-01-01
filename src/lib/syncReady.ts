import type { Participant } from "./syncplay";
import { getLocale } from "../i18n";

export const NOT_READY_TAG_PREFIX = "not-ready:";
export const PLAY_BLOCKED_TAG = "not-ready:play-blocked";
export const PEER_LEFT_TAG_PREFIX = "peer-left:";
export const LOCAL_DISCONNECT_TAG = "sync:local-disconnect";

export function peerNotReadyTag(username: string): string {
  return `${NOT_READY_TAG_PREFIX}peer:${username.trim().toLowerCase()}`;
}

export function peerDisconnectedTag(username: string): string {
  return `${PEER_LEFT_TAG_PREFIX}${normalizePeerBaseKey(username)}`;
}

/**
 * Normalizes a username to its canonical reconnect base key by trimming, lowercasing,
 * and stripping server deduplication suffixes like `" (2)"` or `"_2"`.
 */
export function normalizePeerBaseKey(username: string): string {
  const clean = username.trim().toLowerCase();
  if (!clean) return "";
  return clean.replace(/(?:\s+\(\d+\)|_[2-9]|_1\d)$/, "").trim();
}

/**
 * Returns true if the departed peer (or a deduplicated reconnect socket for the same peer,
 * e.g. `"Omar"` -> `"Omar (2)"`) is currently present in the room's participant list.
 */
export function isPeerStillPresentInRoom(
  peerName: string,
  participants: readonly Participant[],
  localUsername: string,
): boolean {
  const targetExact = peerName.trim().toLowerCase();
  const targetBase = normalizePeerBaseKey(peerName);
  if (!targetExact || !targetBase) return false;
  const localExact = localUsername.trim().toLowerCase();
  return participants.some((p) => {
    const pExact = p.username.trim().toLowerCase();
    if (!pExact || pExact === localExact) return false;
    return pExact === targetExact || normalizePeerBaseKey(p.username) === targetBase;
  });
}

export function formatPeerDisconnectedNotice(username: string, didPause: boolean): string {
  const isAr = getLocale() === "ar";
  const clean = username.trim() || (isAr ? "شخص ما" : "Someone");
  if (isAr) {
    return didPause
      ? `انقطع اتصال ${clean} — تم إيقاف التشغيل مؤقتاً.`
      : `انقطع اتصال ${clean}.`;
  }
  return didPause ? `${clean} disconnected — playback paused.` : `${clean} disconnected.`;
}

export function formatPeerDisconnectedFeedback(username: string, didPause: boolean): string {
  const isAr = getLocale() === "ar";
  const clean = username.trim() || (isAr ? "شخص ما" : "Someone");
  if (isAr) {
    return didPause
      ? `تم الإيقاف · انقطع اتصال ${clean}`
      : `انقطع اتصال ${clean}`;
  }
  return didPause ? `Paused · ${clean} disconnected` : `${clean} disconnected`;
}

/**
 * Fix 08: Readiness gating & auto-ready transition helpers.
 */
export function canToggleReady(loaded: boolean): boolean {
  return loaded;
}

export function isStreamReadyToPlay(
  role: "idle" | "host" | "viewer",
  bufferedAheadMs: number,
  minBufferMs = 6000,
): boolean {
  if (role !== "viewer") return true;
  return Number.isFinite(bufferedAheadMs) && bufferedAheadMs >= minBufferMs;
}

export function computeStreamStartBufferMs(
  bitrateKbps: number | null | undefined,
  remainingMs: number,
  dataSaver = false,
): number {
  const safeRemain = Number.isFinite(remainingMs)
    ? Math.max(500, remainingMs - 500)
    : 6_000;
  const rate =
    typeof bitrateKbps === "number" && Number.isFinite(bitrateKbps) && bitrateKbps > 0
      ? bitrateKbps
      : 750;
  let desiredMs = 2_500;
  if (dataSaver || rate <= 450) {
    desiredMs = 5_500;
  } else if (rate < 900) {
    desiredMs = 4_000;
  }
  return Math.min(desiredMs, safeRemain);
}

export function resolveReadyToggleTarget(
  loaded: boolean,
  currentReady: boolean,
): boolean | null {
  if (!loaded) {
    return null;
  }
  return !currentReady;
}

export function shouldAutoReadyOnFileLoad(params: {
  syncConnected: boolean;
  loaded: boolean;
  alreadyAutoMarked: boolean;
}): boolean {
  return params.syncConnected && params.loaded && !params.alreadyAutoMarked;
}

export function getNotReadyPeers(
  syncConnected: boolean,
  participants: readonly Participant[],
  localUsername: string,
): Participant[] {
  if (!syncConnected || participants.length === 0) {
    return [];
  }
  const localKey = localUsername.trim().toLowerCase();
  return participants.filter(
    (p) => p.username.trim().toLowerCase() !== localKey && !p.isReady,
  );
}

function dedupeUsernames(usernames: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of usernames) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function formatNotReadyNames(usernames: readonly string[]): string {
  const isAr = getLocale() === "ar";
  const clean = dedupeUsernames(usernames);
  if (clean.length === 0) return isAr ? "شخص ما" : "Someone";
  if (clean.length === 1) return clean[0];
  if (clean.length === 2) return isAr ? `${clean[0]} و${clean[1]}` : `${clean[0]} and ${clean[1]}`;
  if (clean.length === 3) {
    return isAr
      ? `${clean[0]} و${clean[1]} و${clean[2]}`
      : `${clean[0]}, ${clean[1]}, and ${clean[2]}`;
  }
  const remaining = clean.length - 2;
  return isAr
    ? `${clean[0]} و${clean[1]} و${remaining === 1 ? "آخر" : remaining === 2 ? "آخران" : `${remaining} آخرين`}`
    : `${clean[0]}, ${clean[1]}, and ${remaining} ${remaining === 1 ? "other" : "others"}`;
}

export function formatPeerNotReadyNotice(username: string): string {
  const isAr = getLocale() === "ar";
  const clean = username.trim() || (isAr ? "شخص ما" : "Someone");
  return isAr ? `${clean} غير جاهز بعد.` : `${clean} is not ready.`;
}

export function formatPlayBlockedByNotReadyMessage(usernames: readonly string[]): string {
  const isAr = getLocale() === "ar";
  const clean = dedupeUsernames(usernames);
  if (isAr) {
    const notReadyAdj = clean.length === 1 ? "غير جاهز بعد" : "غير جاهزين بعد";
    return `لا يمكن التشغيل — ${formatNotReadyNames(clean)} ${notReadyAdj}.`;
  }
  const verb = clean.length > 1 ? "are" : "is";
  return `Cannot play — ${formatNotReadyNames(clean)} ${verb} not ready.`;
}

export function formatPlayBlockedFeedback(usernames: readonly string[]): string {
  const isAr = getLocale() === "ar";
  const clean = dedupeUsernames(usernames);
  if (isAr) {
    const notReadyAdj = clean.length === 1 ? "غير جاهز بعد" : "غير جاهزين بعد";
    return `${formatNotReadyNames(clean)} ${notReadyAdj}`;
  }
  const verb = clean.length > 1 ? "are" : "is";
  return `${formatNotReadyNames(clean)} ${verb} not ready`;
}

export function formatWaitingForNotReadyPill(
  usernames: readonly string[],
  hideParticipants = false,
): string {
  const isAr = getLocale() === "ar";
  if (hideParticipants) {
    return isAr ? "بانتظار جاهزية الجميع" : "Waiting for everyone to be ready";
  }
  return isAr
    ? `بانتظار · ${formatPlayBlockedFeedback(usernames)}`
    : `Waiting · ${formatPlayBlockedFeedback(usernames)}`;
}

export interface PlayBlockState {
  blocked: boolean;
  notReadyUsernames: string[];
  message: string | null;
  feedback: string | null;
}

export function getPlayBlockState(params: {
  syncConnected: boolean;
  participants: readonly Participant[];
  localUsername: string;
}): PlayBlockState {
  const peers = getNotReadyPeers(
    params.syncConnected,
    params.participants,
    params.localUsername,
  );
  if (peers.length === 0) {
    return {
      blocked: false,
      notReadyUsernames: [],
      message: null,
      feedback: null,
    };
  }
  const notReadyUsernames = peers.map((p) => p.username);
  return {
    blocked: true,
    notReadyUsernames,
    message: formatPlayBlockedByNotReadyMessage(notReadyUsernames),
    feedback: formatPlayBlockedFeedback(notReadyUsernames),
  };
}
