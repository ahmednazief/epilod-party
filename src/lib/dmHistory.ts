import { isDesktop, safeInvoke } from "./bridge";
import { logFrontendEvent } from "./logger";
import type { DmPartyInviteTicket } from "./presence";

export interface DirectMessageEntry {
  id: string;
  sender: string;
  avatarId: string;
  text: string;
  replyToId?: string | null;
  isSelf: boolean;
  timestampMs: number;
  editedAtMs?: number | null;
  reactions: Record<string, string[]>;
  kind: "text" | "partyInvite";
  invite?: DmPartyInviteTicket | null;
  delivery?: "sending" | "delivered" | "queued" | "read" | "failed";
}

interface PersistedChatMessageDto {
  id: string;
  sender: string;
  avatar_id?: string;
  avatarId?: string;
  text: string;
  replyToId?: string | null;
  isSelf: boolean;
  timestampMs: number;
  editedAtMs?: number | null;
  reactions?: Record<string, string[]>;
  via: string;
}

interface ChatHistoryPageDto {
  messages: PersistedChatMessageDto[];
  hasMore: boolean;
  totalCount: number;
}

const DM_TICKET_PREFIX = "__EP_DM_TICKET__:";

let dmWriteQueue: Promise<void> = Promise.resolve();

function enqueueDmWrite(task: () => Promise<void>): void {
  dmWriteQueue = dmWriteQueue.then(task, task).catch(() => undefined);
}

export function buildDmRoomId(peerWatcherId: string): string {
  return `dm:${peerWatcherId.trim().toLowerCase()}`;
}

function buildDmRoomMeta(peerWatcherId: string, peerUsername: string) {
  const cleanName = peerUsername.trim() || "Friend";
  return {
    roomId: buildDmRoomId(peerWatcherId),
    roomName: cleanName,
    serverHost: "Direct Message",
    literalRoom: true,
    nickname: cleanName,
  };
}

function enqueueDmHistoryEvent(
  peerWatcherId: string,
  peerUsername: string,
  event: Record<string, unknown>,
  errorContext: string | null = null,
): void {
  if (!isDesktop()) return;
  const cleanPeer = peerWatcherId.trim().toLowerCase();
  if (!cleanPeer) return;
  const roomMeta = buildDmRoomMeta(cleanPeer, peerUsername);

  enqueueDmWrite(async () => {
    try {
      await safeInvoke<void>("chat_history_append_event", { roomMeta, event });
    } catch (err) {
      if (errorContext) {
        void logFrontendEvent("warn", "dmHistory", `${errorContext}: ${String(err)}`);
      }
    }
  });
}

function encodeDmStorageText(msg: DirectMessageEntry): string {
  if (msg.kind === "partyInvite" && msg.invite?.roomName) {
    const { roomPassword: _stripPass, ...safeInvite } = msg.invite;
    return `${DM_TICKET_PREFIX}${JSON.stringify(safeInvite)}\n${msg.text || ""}`;
  }
  return msg.text;
}

function decodeDmStorageText(
  rawText: string,
): { text: string; kind: "text" | "partyInvite"; invite: DmPartyInviteTicket | null } {
  if (rawText.startsWith(DM_TICKET_PREFIX)) {
    const nl = rawText.indexOf("\n");
    const jsonPart =
      nl >= 0 ? rawText.slice(DM_TICKET_PREFIX.length, nl) : rawText.slice(DM_TICKET_PREFIX.length);
    const restText = nl >= 0 ? rawText.slice(nl + 1) : "";
    try {
      const parsed = JSON.parse(jsonPart) as DmPartyInviteTicket;
      if (parsed && typeof parsed.roomName === "string" && parsed.roomName.trim()) {
        return { text: restText, kind: "partyInvite", invite: parsed };
      }
    } catch {
      // Fall through as plain text
    }
  }
  return { text: rawText, kind: "text", invite: null };
}

export function persistDirectMessage(
  peerWatcherId: string,
  peerUsername: string,
  msg: DirectMessageEntry,
): void {
  enqueueDmHistoryEvent(
    peerWatcherId,
    peerUsername,
    {
      t: "msg",
      id: msg.id,
      sender: msg.sender,
      avatarId: msg.avatarId,
      text: encodeDmStorageText(msg),
      replyToId: msg.replyToId ?? null,
      isSelf: msg.isSelf,
      timestampMs: msg.timestampMs,
      editedAtMs: msg.editedAtMs ?? null,
      reactions: msg.reactions ?? {},
      via: "syncplay",
    },
    "Failed persisting DM",
  );
}

export function persistDirectMessageEdit(
  peerWatcherId: string,
  peerUsername: string,
  msgId: string,
  text: string,
  editedAtMs: number,
): void {
  enqueueDmHistoryEvent(peerWatcherId, peerUsername, {
    t: "edit",
    id: msgId,
    text,
    editedAtMs,
  });
}

export function persistDirectMessageDelete(
  peerWatcherId: string,
  peerUsername: string,
  msgId: string,
): void {
  enqueueDmHistoryEvent(peerWatcherId, peerUsername, {
    t: "del",
    id: msgId,
  });
}

export function persistDirectMessageReaction(
  peerWatcherId: string,
  peerUsername: string,
  msgId: string,
  emoji: string,
  actorName: string,
  added: boolean,
): void {
  enqueueDmHistoryEvent(peerWatcherId, peerUsername, {
    t: "react",
    id: msgId,
    emoji,
    username: actorName,
    added,
  });
}

export async function loadDmHistoryPage(
  peerWatcherId: string,
  beforeTsMs?: number | null,
  limit = 60,
): Promise<{ messages: DirectMessageEntry[]; hasMore: boolean; totalCount: number }> {
  const cleanPeer = peerWatcherId.trim().toLowerCase();
  if (!isDesktop() || !cleanPeer) {
    return { messages: [], hasMore: false, totalCount: 0 };
  }
  try {
    await dmWriteQueue;
    const res = await safeInvoke<ChatHistoryPageDto>("chat_history_load_page", {
      roomId: buildDmRoomId(cleanPeer),
      beforeTsMs: beforeTsMs ?? null,
      limit,
    });
    const messages: DirectMessageEntry[] = Array.isArray(res?.messages)
      ? res.messages.map((dto) => {
          const decoded = decodeDmStorageText(dto.text || "");
          return {
            id: dto.id,
            sender: dto.sender,
            avatarId: dto.avatarId ?? dto.avatar_id ?? "",
            text: decoded.text,
            replyToId: dto.replyToId ?? null,
            isSelf: dto.isSelf,
            timestampMs: dto.timestampMs,
            editedAtMs: dto.editedAtMs ?? null,
            reactions: dto.reactions ?? {},
            kind: decoded.kind,
            invite: decoded.invite,
            delivery: dto.isSelf ? "delivered" : undefined,
          };
        })
      : [];
    return {
      messages,
      hasMore: Boolean(res?.hasMore),
      totalCount: typeof res?.totalCount === "number" ? res.totalCount : 0,
    };
  } catch (err) {
    void logFrontendEvent("warn", "dmHistory", `Failed loading DM history: ${String(err)}`);
    return { messages: [], hasMore: false, totalCount: 0 };
  }
}
