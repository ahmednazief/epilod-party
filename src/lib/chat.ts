import { playSoundCue } from "./soundEffects";
import { getLocale } from "../i18n";
import {
  persistChatDelete,
  persistChatEdit,
  persistChatMessage,
  persistChatReaction,
} from "./chatHistory";
import { resolveEffectiveUsername } from "./syncController";
import {
  syncRequestChatImage,
  syncSendChat,
  syncSendChatDelete,
  syncSendChatEdit,
  syncSendChatImage,
  syncSendChatReact,
  syncSendChatSeen,
  syncSendChatTyping,
  syncSendRoomVoiceNote,
} from "./syncplay";
import { useAppStore } from "../store/useAppStore";
import { useChatStore, type ChatMessage } from "../store/useChatStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSyncStore } from "../store/useSyncStore";

export const MAX_CHAT_MESSAGE_CHARS = 500;
const CHAT_ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const GROUP_WINDOW_MS = 2 * 60 * 1000;

let idSeq = 0;

/** Generates a compact 12-char alphanumeric ID matching Rust `sanitize_chat_id` and `~EPT:` headers. */
export function generateChatMessageId(): string {
  idSeq = (idSeq + 1) % 1296;
  const timePart = Date.now().toString(36).slice(-7).padStart(7, "0");
  const seqPart = idSeq.toString(36).padStart(2, "0");
  let randPart = "";
  for (let i = 0; i < 2; i++) {
    randPart += CHAT_ID_ALPHABET[Math.floor(Math.random() * CHAT_ID_ALPHABET.length)];
  }
  return `m${timePart}${seqPart}${randPart}`.slice(0, 12);
}

export function sanitizeChatDraft(raw: string): string | null {
  const normalized = raw.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n");
  const trimmed = normalized.trim();
  if (!trimmed) return null;
  const chars = Array.from(trimmed);
  if (chars.length <= MAX_CHAT_MESSAGE_CHARS) {
    return trimmed;
  }
  return chars.slice(0, MAX_CHAT_MESSAGE_CHARS).join("").trim() || null;
}

const DELIVERY_TIMEOUT_MS = 8500;
const pendingDeliveryTimers = new Map<string, number>();
const pendingImageRequestTimers = new Map<string, number>();
const pendingFailedImagePayloads = new Map<
  string,
  {
    caption: string | null;
    spoiler: boolean;
    width: number;
    height: number;
    dataB64: string;
    replyToId: string | null;
  }
>();
const pendingFailedVoiceNotePayloads = new Map<
  string,
  {
    avatarId: string;
    durationMs: number;
    dataB64: string;
    waveform: number[];
  }
>();

export function clearAllChatDeliveryTimers(): void {
  for (const timer of pendingDeliveryTimers.values()) {
    if (typeof window !== "undefined") {
      window.clearTimeout(timer);
    }
  }
  pendingDeliveryTimers.clear();
  for (const timer of pendingImageRequestTimers.values()) {
    if (typeof window !== "undefined") {
      window.clearTimeout(timer);
    }
  }
  pendingImageRequestTimers.clear();
  pendingFailedImagePayloads.clear();
  pendingFailedVoiceNotePayloads.clear();
}

export function clearChatDeliveryTimer(id: string): void {
  const existing = pendingDeliveryTimers.get(id);
  if (existing !== undefined) {
    if (typeof window !== "undefined") {
      window.clearTimeout(existing);
    }
    pendingDeliveryTimers.delete(id);
  }
}

function scheduleDeliveryTimeout(id: string): void {
  clearChatDeliveryTimer(id);
  if (typeof window === "undefined") return;
  const timer = window.setTimeout(() => {
    pendingDeliveryTimers.delete(id);
    const msg = useChatStore.getState().messages.find((m) => m.id === id && m.isSelf);
    if (msg && msg.deliveryStatus === "sending") {
      useChatStore
        .getState()
        .setMessageDeliveryStatus(
          id,
          "failed",
          getLocale() === "ar"
            ? "انتهت مهلة التسليم — اضغط لإعادة المحاولة."
            : "Delivery timed out — click to retry.",
        );
    }
  }, DELIVERY_TIMEOUT_MS);
  pendingDeliveryTimers.set(id, timer);
}

export function sendPartyChatMessage(rawText: string, replyToId?: string | null): boolean {
  const cleanText = sanitizeChatDraft(rawText);
  if (!cleanText) return false;

  const app = useAppStore.getState();
  if (!app.roomCode) return false;
  const sync = useSyncStore.getState();
  const sender = resolveEffectiveUsername(sync.status, app.username);
  const avatarId = app.avatarId;
  const id = generateChatMessageId();
  const cleanReply = replyToId ? replyToId.trim().slice(0, 24) || null : null;

  useChatStore.getState().appendLocalMessage({
    id,
    sender,
    avatarId,
    text: cleanText,
    replyToId: cleanReply,
  });
  const appendedMsg = useChatStore
    .getState()
    .messages.find((m) => m.id === id && m.isSelf);
  if (appendedMsg) {
    persistChatMessage(appendedMsg);
  }

  if (sync.status.state === "connected") {
    const peerCount = sync.participants.filter(
      (p) => p.username.trim().toLowerCase() !== sender.trim().toLowerCase(),
    ).length;
    if (peerCount === 0) {
      useChatStore.getState().setMessageDeliveryStatus(id, "delivered");
    } else {
      scheduleDeliveryTimeout(id);
    }
    void syncSendChat(id, cleanText, avatarId, cleanReply).catch(() => {
      clearChatDeliveryTimer(id);
      useChatStore
        .getState()
        .setMessageDeliveryStatus(
          id,
          "failed",
          getLocale() === "ar"
            ? "تعذّر إرسال الرسالة — اضغط لإعادة المحاولة."
            : "Failed to send message — click to retry.",
        );
    });
    void syncSendChatTyping(false);
  } else {
    useChatStore
      .getState()
      .setMessageDeliveryStatus(
        id,
        "failed",
        getLocale() === "ar"
          ? "غير متصل بالغرفة — اضغط لإعادة المحاولة."
          : "Not connected to room — click to retry.",
      );
  }
  return true;
}

export function retryPartyChatMessage(id: string): boolean {
  const app = useAppStore.getState();
  if (!app.roomCode) return false;
  const msg = useChatStore.getState().messages.find((m) => m.id === id && m.isSelf);
  if (!msg) return false;

  const sync = useSyncStore.getState();
  if (sync.status.state !== "connected") {
    useChatStore
      .getState()
      .setMessageDeliveryStatus(
        id,
        "failed",
        getLocale() === "ar"
          ? "غير متصل بالغرفة — اضغط لإعادة المحاولة."
          : "Not connected to room — click to retry.",
      );
    return false;
  }

  const failedImage = pendingFailedImagePayloads.get(id);
  if (msg.image && failedImage) {
    useChatStore.getState().setMessageDeliveryStatus(id, "sending");
    void syncSendChatImage({
      id: msg.id,
      avatarId: app.avatarId,
      caption: failedImage.caption,
      spoiler: failedImage.spoiler,
      width: failedImage.width,
      height: failedImage.height,
      dataB64: failedImage.dataB64,
      replyToId: failedImage.replyToId,
    })
      .then(() => {
        pendingFailedImagePayloads.delete(id);
        useChatStore.getState().setMessageDeliveryStatus(id, "delivered");
      })
      .catch(() => {
        useChatStore
          .getState()
          .setMessageDeliveryStatus(
            id,
            "failed",
            getLocale() === "ar"
              ? "تعذّر إرسال الصورة — اضغط لإعادة المحاولة."
              : "Failed to send photo — click to retry.",
          );
      });
    return true;
  }

  const failedVoiceNote = pendingFailedVoiceNotePayloads.get(id);
  if (msg.voiceNote && failedVoiceNote) {
    useChatStore.getState().setMessageDeliveryStatus(id, "sending");
    void syncSendRoomVoiceNote({
      id: msg.id,
      avatarId: failedVoiceNote.avatarId || app.avatarId,
      durationMs: failedVoiceNote.durationMs,
      dataB64: failedVoiceNote.dataB64,
      waveform: failedVoiceNote.waveform,
    })
      .then(() => {
        pendingFailedVoiceNotePayloads.delete(id);
        useChatStore.getState().setMessageDeliveryStatus(id, "delivered");
      })
      .catch(() => {
        useChatStore
          .getState()
          .setMessageDeliveryStatus(
            id,
            "failed",
            getLocale() === "ar"
              ? "تعذّر إرسال الرسالة الصوتية — اضغط لإعادة المحاولة."
              : "Failed to send voice note — click to retry.",
          );
      });
    return true;
  }

  if (!msg.text) return false;

  useChatStore.getState().setMessageDeliveryStatus(id, "sending");
  scheduleDeliveryTimeout(id);
  void syncSendChat(msg.id, msg.text, app.avatarId, msg.replyToId).catch(() => {
    clearChatDeliveryTimer(msg.id);
    useChatStore
      .getState()
      .setMessageDeliveryStatus(
        msg.id,
        "failed",
        getLocale() === "ar"
          ? "تعذّر إرسال الرسالة — اضغط لإعادة المحاولة."
          : "Failed to send message — click to retry.",
      );
  });
  return true;
}

export function sendPartyChatEdit(targetMsgId: string, rawText: string): boolean {
  const cleanText = sanitizeChatDraft(rawText);
  if (!cleanText) return false;

  const app = useAppStore.getState();
  if (!app.roomCode) return false;

  const existing = useChatStore
    .getState()
    .messages.find((m) => m.kind === "message" && m.id === targetMsgId);
  if (!existing || !existing.isSelf) return false;
  if (existing.text === cleanText) {
    useChatStore.getState().setEditingMsgId(null);
    return true;
  }

  const sync = useSyncStore.getState();
  const sender = resolveEffectiveUsername(sync.status, app.username);
  const editedAtMs = Date.now();

  const ok = useChatStore.getState().applyMessageEdit(targetMsgId, sender, cleanText, {
    isSelf: true,
    editedAtMs,
  });
  if (!ok) return false;
  persistChatEdit(targetMsgId, cleanText, editedAtMs);

  if (sync.status.state === "connected") {
    void syncSendChatEdit(targetMsgId, cleanText).catch(() => undefined);
    void syncSendChatTyping(false);
  }
  return true;
}

export function sendPartyChatDelete(targetMsgId: string): boolean {
  const app = useAppStore.getState();
  if (!app.roomCode) return false;
  const sync = useSyncStore.getState();
  const sender = resolveEffectiveUsername(sync.status, app.username);

  clearChatDeliveryTimer(targetMsgId);
  pendingFailedImagePayloads.delete(targetMsgId);
  pendingFailedVoiceNotePayloads.delete(targetMsgId);
  const ok = useChatStore.getState().applyMessageDelete(targetMsgId, sender, {
    isSelf: true,
  });
  if (!ok) return false;
  persistChatDelete(targetMsgId);

  if (sync.status.state === "connected") {
    void syncSendChatDelete(targetMsgId).catch(() => undefined);
  }
  return true;
}

export function togglePartyChatReaction(targetMsgId: string, emoji: string): boolean {
  const app = useAppStore.getState();
  if (!app.roomCode) return false;
  const sync = useSyncStore.getState();
  const sender = resolveEffectiveUsername(sync.status, app.username);
  const chatStore = useChatStore.getState();
  const prevMsg = chatStore.messages.find((m) => m.id === targetMsgId);
  const senderNorm = sender.trim().toLowerCase();
  const wasReacted = Boolean(
    prevMsg?.reactions[emoji]?.some((u) => u.trim().toLowerCase() === senderNorm),
  );

  const ok = chatStore.toggleMessageReaction(targetMsgId, sender, emoji);
  if (!ok) return false;
  persistChatReaction(targetMsgId, emoji, sender, !wasReacted);

  if (!wasReacted) {
    const player = usePlayerStore.getState();
    playSoundCue("reactionPop", { moviePlaying: player.loaded && !player.paused });
  }

  if (sync.status.state === "connected") {
    void syncSendChatReact(targetMsgId, emoji).catch(() => undefined);
  }
  return true;
}

let lastTypingSentAt = 0;
let lastTypingState = false;

export function notifyPartyChatTyping(isTyping: boolean): void {
  const sync = useSyncStore.getState();
  if (sync.status.state !== "connected") return;
  const now = Date.now();
  if (!isTyping) {
    if (!lastTypingState) return;
    lastTypingState = false;
    lastTypingSentAt = now;
    void syncSendChatTyping(false);
    return;
  }
  if (lastTypingState && now - lastTypingSentAt < 2200) {
    return;
  }
  lastTypingState = true;
  lastTypingSentAt = now;
  void syncSendChatTyping(true);
}

export function resetTypingThrottle(): void {
  lastTypingSentAt = 0;
  lastTypingState = false;
}

let seenSentAtMs = 0;
let lastSeenSentId = "";
let seenPendingTimer: ReturnType<typeof setTimeout> | null = null;

export function notifyPartyChatSeen(lastMsgId: string): void {
  const cleanId = lastMsgId.trim();
  if (!cleanId || cleanId === lastSeenSentId) return;
  const app = useAppStore.getState();
  const sync = useSyncStore.getState();
  if (!app.roomCode || sync.status.state !== "connected") return;

  const now = Date.now();
  const elapsed = now - seenSentAtMs;
  if (elapsed >= 1500) {
    lastSeenSentId = cleanId;
    seenSentAtMs = now;
    if (seenPendingTimer) {
      clearTimeout(seenPendingTimer);
      seenPendingTimer = null;
    }
    void syncSendChatSeen(cleanId).catch(() => undefined);
  } else {
    if (seenPendingTimer) clearTimeout(seenPendingTimer);
    seenPendingTimer = setTimeout(() => {
      seenPendingTimer = null;
      const appNow = useAppStore.getState();
      const syncNow = useSyncStore.getState();
      if (!appNow.roomCode || syncNow.status.state !== "connected") return;
      if (cleanId !== lastSeenSentId) {
        lastSeenSentId = cleanId;
        seenSentAtMs = Date.now();
        void syncSendChatSeen(cleanId).catch(() => undefined);
      }
    }, 1500 - elapsed);
  }
}

export function resetSeenThrottle(): void {
  lastSeenSentId = "";
  seenSentAtMs = 0;
  if (seenPendingTimer) {
    clearTimeout(seenPendingTimer);
    seenPendingTimer = null;
  }
}

export async function sendPartyChatImage(params: {
  caption?: string;
  spoiler: boolean;
  width: number;
  height: number;
  byteLen: number;
  dataB64: string;
  objectUrl: string;
  replyToId?: string | null;
}): Promise<boolean> {
  const app = useAppStore.getState();
  if (!app.roomCode) {
    if (typeof URL !== "undefined") {
      try {
        URL.revokeObjectURL(params.objectUrl);
      } catch {
        // Ignore blob URL revoke errors
      }
    }
    return false;
  }
  const sync = useSyncStore.getState();
  const sender = resolveEffectiveUsername(sync.status, app.username);
  const avatarId = app.avatarId;
  const id = generateChatMessageId();
  const cleanCaption = sanitizeChatDraft(params.caption ?? "") ?? "";
  const cleanReply = params.replyToId ? params.replyToId.trim().slice(0, 24) || null : null;

  useChatStore.getState().appendLocalImageMessage({
    id,
    sender,
    avatarId,
    caption: cleanCaption,
    width: params.width,
    height: params.height,
    byteLen: params.byteLen,
    spoiler: params.spoiler,
    objectUrl: params.objectUrl,
    retention: app.chatImageRetention,
    replyToId: cleanReply,
  });
  const appendedImgMsg = useChatStore
    .getState()
    .messages.find((m) => m.id === id && m.isSelf);
  if (appendedImgMsg) {
    persistChatMessage(appendedImgMsg);
  }

  if (sync.status.state === "connected") {
    try {
      await syncSendChatImage({
        id,
        avatarId,
        caption: cleanCaption || null,
        spoiler: params.spoiler,
        width: params.width,
        height: params.height,
        dataB64: params.dataB64,
        replyToId: cleanReply,
      });
      pendingFailedImagePayloads.delete(id);
      useChatStore.getState().setMessageDeliveryStatus(id, "delivered");
      void syncSendChatTyping(false);
    } catch {
      pendingFailedImagePayloads.set(id, {
        caption: cleanCaption || null,
        spoiler: params.spoiler,
        width: params.width,
        height: params.height,
        dataB64: params.dataB64,
        replyToId: cleanReply,
      });
      useChatStore
        .getState()
        .setMessageDeliveryStatus(
          id,
          "failed",
          getLocale() === "ar"
            ? "تعذّر إرسال الصورة — اضغط لإعادة المحاولة."
            : "Failed to send photo — click to retry.",
        );
      return false;
    }
  } else {
    pendingFailedImagePayloads.set(id, {
      caption: cleanCaption || null,
      spoiler: params.spoiler,
      width: params.width,
      height: params.height,
      dataB64: params.dataB64,
      replyToId: cleanReply,
    });
    useChatStore
      .getState()
      .setMessageDeliveryStatus(
        id,
        "failed",
        getLocale() === "ar"
          ? "غير متصل بالغرفة — اضغط لإعادة المحاولة."
          : "Not connected to room — click to retry.",
      );
    return false;
  }
  return true;
}

export function requestPartyChatImage(id: string, sender: string): void {
  const prevTimer = pendingImageRequestTimers.get(id);
  if (prevTimer !== undefined && typeof window !== "undefined") {
    window.clearTimeout(prevTimer);
    pendingImageRequestTimers.delete(id);
  }
  useChatStore.getState().markImageLoading(id);
  if (typeof window !== "undefined") {
    const timeoutId = window.setTimeout(() => {
      pendingImageRequestTimers.delete(id);
      const msg = useChatStore
        .getState()
        .messages.find((m) => m.image?.id === id);
      if (msg?.image?.status === "loading") {
        useChatStore.getState().markImageFailed(id);
      }
    }, 12_000);
    pendingImageRequestTimers.set(id, timeoutId);
  }
  void syncRequestChatImage(id, sender).catch(() => {
    const t = pendingImageRequestTimers.get(id);
    if (t !== undefined && typeof window !== "undefined") {
      window.clearTimeout(t);
      pendingImageRequestTimers.delete(id);
    }
    useChatStore.getState().markImageFailed(id);
  });
}

export async function sendPartyChatVoiceNote(params: {
  durationMs: number;
  dataB64: string;
  waveform: number[];
}): Promise<boolean> {
  const app = useAppStore.getState();
  if (!app.roomCode || !params.dataB64) return false;
  const sync = useSyncStore.getState();
  const sender = resolveEffectiveUsername(sync.status, app.username);
  const avatarId = app.avatarId || "popcorn";
  const id = `vn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  useChatStore.getState().appendVoiceNoteMessage({
    id,
    sender,
    avatarId,
    durationMs: params.durationMs,
    dataB64: params.dataB64,
    waveform: params.waveform,
    isSelf: true,
    via: sync.status.state === "connected" ? "p2p" : "local",
    deliveryStatus: "sending",
  });

  if (sync.status.state === "connected") {
    try {
      await syncSendRoomVoiceNote({
        id,
        avatarId,
        durationMs: params.durationMs,
        dataB64: params.dataB64,
        waveform: params.waveform,
      });
      pendingFailedVoiceNotePayloads.delete(id);
      useChatStore.getState().setMessageDeliveryStatus(id, "delivered");
      return true;
    } catch {
      pendingFailedVoiceNotePayloads.set(id, {
        avatarId,
        durationMs: params.durationMs,
        dataB64: params.dataB64,
        waveform: params.waveform,
      });
      useChatStore
        .getState()
        .setMessageDeliveryStatus(
          id,
          "failed",
          getLocale() === "ar"
            ? "تعذّر إرسال الرسالة الصوتية — اضغط لإعادة المحاولة."
            : "Failed to send voice note — click to retry.",
        );
      return false;
    }
  }

  pendingFailedVoiceNotePayloads.set(id, {
    avatarId,
    durationMs: params.durationMs,
    dataB64: params.dataB64,
    waveform: params.waveform,
  });
  useChatStore
    .getState()
    .setMessageDeliveryStatus(
      id,
      "failed",
      getLocale() === "ar"
        ? "غير متصل بالغرفة — اضغط لإعادة المحاولة."
        : "Not connected to room — click to retry.",
    );
  return false;
}

export function formatChatReplyPreview(
  msg: Pick<ChatMessage, "text" | "image" | "voiceNote" | "pollResult">,
  isAr: boolean,
): string {
  if (msg.voiceNote) {
    const secs = Math.max(1, Math.round(msg.voiceNote.durationMs / 1000));
    return isAr ? `🎤 رسالة صوتية (${secs}ث)` : `🎤 Voice note (${secs}s)`;
  }
  if (msg.pollResult) {
    return isAr
      ? `📊 تصويت: ${msg.pollResult.question}`
      : `📊 Poll: ${msg.pollResult.question}`;
  }
  if (msg.image) {
    const caption = msg.text.trim();
    return caption ? `📷 ${caption}` : isAr ? "📷 صورة" : "📷 Photo";
  }
  return msg.text;
}

export type ChatBubblePosition = "solo" | "first" | "middle" | "last";

export function computeMessageGroupPosition(
  messages: readonly ChatMessage[],
  index: number,
): ChatBubblePosition {
  const cur = messages[index];
  if (!cur || cur.kind === "system" || cur.pollResult) return "solo";
  const prev = index > 0 ? messages[index - 1] : null;
  const next = index + 1 < messages.length ? messages[index + 1] : null;

  const sameAsPrev =
    prev !== null &&
    prev.kind === "message" &&
    !prev.pollResult &&
    prev.isSelf === cur.isSelf &&
    prev.sender.trim().toLowerCase() === cur.sender.trim().toLowerCase() &&
    isSameCalendarDay(prev.timestampMs, cur.timestampMs) &&
    cur.timestampMs - prev.timestampMs <= GROUP_WINDOW_MS;

  const sameAsNext =
    next !== null &&
    next.kind === "message" &&
    !next.pollResult &&
    next.isSelf === cur.isSelf &&
    next.sender.trim().toLowerCase() === cur.sender.trim().toLowerCase() &&
    isSameCalendarDay(cur.timestampMs, next.timestampMs) &&
    next.timestampMs - cur.timestampMs <= GROUP_WINDOW_MS;

  if (!sameAsPrev && !sameAsNext) return "solo";
  if (!sameAsPrev && sameAsNext) return "first";
  if (sameAsPrev && sameAsNext) return "middle";
  return "last";
}

export function formatChatClock(timestampMs: number): string {
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) return "";
  const isAr = getLocale() === "ar";
  return d.toLocaleTimeString(isAr ? "ar-EG-u-nu-latn" : [], { hour: "2-digit", minute: "2-digit" });
}

export function isSameCalendarDay(aMs: number, bMs: number): boolean {
  const a = new Date(aMs);
  const b = new Date(bMs);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return true;
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function formatChatDayLabel(timestampMs: number, nowMs = Date.now()): string {
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) return "";
  const isAr = getLocale() === "ar";
  if (isSameCalendarDay(timestampMs, nowMs)) return isAr ? "اليوم" : "Today";
  const yesterday = new Date(nowMs);
  yesterday.setDate(yesterday.getDate() - 1);
  if (isSameCalendarDay(timestampMs, yesterday.getTime())) return isAr ? "أمس" : "Yesterday";
  const now = new Date(nowMs);
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString(isAr ? "ar" : [], {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

export function formatChatFullDate(timestampMs: number): string {
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) return "";
  const isAr = getLocale() === "ar";
  return d.toLocaleDateString(isAr ? "ar-EG-u-nu-latn" : [], {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function formatChatDateTime(timestampMs: number, nowMs = Date.now()): string {
  const day = formatChatDayLabel(timestampMs, nowMs);
  const clock = formatChatClock(timestampMs);
  if (!day) return clock;
  if (!clock) return day;
  return `${day} · ${clock}`;
}

export function formatChatFullDateTime(timestampMs: number): string {
  const date = formatChatFullDate(timestampMs);
  const clock = formatChatClock(timestampMs);
  if (!date) return clock;
  if (!clock) return date;
  return `${date} · ${clock}`;
}

export function formatMediaTimestamp(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return "0:00";
  const whole = Math.floor(secs);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

export type ChatTextToken =
  | { type: "text"; value: string }
  | { type: "timestamp"; label: string; secs: number }
  | { type: "mention"; username: string }
  | { type: "url"; href: string; label: string }
  | { type: "spoiler"; value: string };

const INLINE_SEGMENT_RE =
  /(https?:\/\/[^\s<>"']+|(?:\b\d{1,2}:[0-5]\d:[0-5]\d\b|\b\d{1,2}:[0-5]\d\b)|(?:^|(?<=\s))@[\p{L}\p{N}_.-]{2,24}(?=$|[\s.,!?;:،؛؟)\]}])|\|\|[^\n]+?\|\|)/gu;

export function parseChatTokens(text: string): ChatTextToken[] {
  if (!text) return [];
  const out: ChatTextToken[] = [];
  let lastIdx = 0;
  INLINE_SEGMENT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = INLINE_SEGMENT_RE.exec(text)) !== null) {
    if (match.index > lastIdx) {
      out.push({ type: "text", value: text.slice(lastIdx, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith("http://") || raw.startsWith("https://")) {
      const cleaned = raw.replace(/[.,!?;:)]+$/, "");
      const trailing = raw.slice(cleaned.length);
      out.push({ type: "url", href: cleaned, label: cleaned });
      if (trailing) {
        out.push({ type: "text", value: trailing });
      }
    } else if (raw.startsWith("||") && raw.endsWith("||") && raw.length > 4) {
      out.push({ type: "spoiler", value: raw.slice(2, -2) });
    } else if (raw.startsWith("@")) {
      out.push({ type: "mention", username: raw.slice(1) });
    } else {
      const parts = raw.split(":").map((n) => Number.parseInt(n, 10));
      let secs = 0;
      if (parts.length === 2) {
        secs = parts[0] * 60 + parts[1];
      } else if (parts.length === 3) {
        secs = parts[0] * 3600 + parts[1] * 60 + parts[2];
      }
      out.push({ type: "timestamp", label: raw, secs });
    }
    lastIdx = match.index + raw.length;
  }
  if (lastIdx < text.length) {
    out.push({ type: "text", value: text.slice(lastIdx) });
  }
  return out;
}

const PURE_EMOJI_SEGMENT_RE =
  /^(?:\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3)$/u;

const PEER_NAME_TINTS = [
  "text-[#C4B5FD]", // lavender
  "text-[#7DD3FC]", // sky ice
  "text-[#6EE7B7]", // mint jade
  "text-[#FDBA74]", // warm amber
  "text-[#FDA4AF]", // soft rose
  "text-[#A5B4FC]", // periwinkle
] as const;

export function resolvePeerNameTint(sender: string): string {
  const clean = sender.trim().toLowerCase();
  if (!clean) return PEER_NAME_TINTS[0];
  let hash = 2166136261;
  for (let i = 0; i < clean.length; i++) {
    hash ^= clean.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return PEER_NAME_TINTS[Math.abs(hash) % PEER_NAME_TINTS.length];
}

export function isPureEmojiMessage(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const compact = trimmed.replace(/\s+/g, "");
  if (!compact || compact.length > 36) return false;

  const segments: string[] =
    typeof Intl !== "undefined" && "Segmenter" in Intl
      ? Array.from(
          new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(compact),
          (s) => s.segment,
        )
      : Array.from(compact);

  return segments.length >= 1 && segments.length <= 3 && segments.every((seg) => PURE_EMOJI_SEGMENT_RE.test(seg));
}

export interface ChatDayGroup<T extends { timestampMs: number }> {
  dayKey: string;
  dayTimestampMs: number;
  items: { msg: T; index: number }[];
}

export function groupMessagesByDay<T extends { timestampMs: number }>(
  messages: readonly T[],
): ChatDayGroup<T>[] {
  const groups: ChatDayGroup<T>[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const d = new Date(msg.timestampMs);
    const dayKey = Number.isNaN(d.getTime())
      ? "unknown"
      : `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    const last = groups[groups.length - 1];
    if (last && last.dayKey === dayKey) {
      last.items.push({ msg, index: i });
    } else {
      groups.push({
        dayKey,
        dayTimestampMs: msg.timestampMs,
        items: [{ msg, index: i }],
      });
    }
  }
  return groups;
}

export function shouldShowDayDivider(
  messages: readonly ChatMessage[],
  index: number,
): boolean {
  const cur = messages[index];
  if (!cur || cur.kind === "system") return false;
  for (let i = index - 1; i >= 0; i--) {
    const prev = messages[i];
    if (prev.kind === "system") continue;
    return !isSameCalendarDay(prev.timestampMs, cur.timestampMs);
  }
  return true;
}

export function shouldShowTimeDivider(
  messages: readonly ChatMessage[],
  index: number,
  gapMs = 4 * 60_000,
): boolean {
  const cur = messages[index];
  if (!cur || cur.kind === "system") return false;
  for (let i = index - 1; i >= 0; i--) {
    const prev = messages[i];
    if (prev.kind === "system") continue;
    return cur.timestampMs - prev.timestampMs >= gapMs;
  }
  return true;
}

export function textMentionsUsername(text: string, username: string): boolean {
  const clean = username.trim();
  if (!clean) return false;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|\\s)@${escaped}(?=$|[\\s.,!?;:،؛؟)\\]}])`, "i").test(text);
}
