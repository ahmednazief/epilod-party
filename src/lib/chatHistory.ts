import { isDesktop, safeInvoke } from "./bridge";
import { logFrontendEvent } from "./logger";
import { useAppStore } from "../store/useAppStore";
import {
  isInternalWireChatPayload,
  useChatStore,
  type ChatMessage,
  type ChatPollSnapshot,
  type ChatTransportVia,
} from "../store/useChatStore";
import {
  buildRecentRoomId,
  normalizeRecentServerHost,
  useRecentRoomsStore,
} from "../store/useRecentRoomsStore";

export interface ChatRoomMetaInput {
  roomId: string;
  roomName: string;
  serverHost: string;
  literalRoom: boolean;
  nickname?: string | null;
}

export interface ChatRoomStorageInfo {
  roomHash: string;
  roomId: string;
  roomName: string;
  serverHost: string;
  literalRoom: boolean;
  nickname: string | null;
  updatedAtMs: number;
  sizeBytes: number;
}

interface PersistedImageMetaDto {
  width: number;
  height: number;
  byteLen: number;
  spoiler: boolean;
}

interface PersistedChatMessageDto {
  id: string;
  sender: string;
  avatarId: string;
  text: string;
  replyToId?: string | null;
  isSelf: boolean;
  timestampMs: number;
  editedAtMs?: number | null;
  reactions?: Record<string, string[]>;
  via: string;
  imageMeta?: PersistedImageMetaDto | null;
}

interface ChatHistoryPageDto {
  messages: PersistedChatMessageDto[];
  hasMore: boolean;
  totalCount: number;
}

type ChatHistoryWireEvent =
  | {
      t: "msg";
      id: string;
      sender: string;
      avatarId: string;
      text: string;
      replyToId: string | null;
      isSelf: boolean;
      timestampMs: number;
      editedAtMs: number | null;
      reactions: Record<string, string[]>;
      via: string;
      imageMeta?: PersistedImageMetaDto | null;
    }
  | {
      t: "edit";
      id: string;
      text: string;
      editedAtMs: number;
    }
  | {
      t: "del";
      id: string;
    }
  | {
      t: "react";
      id: string;
      emoji: string;
      username: string;
      added: boolean;
    };

let writeQueue: Promise<void> = Promise.resolve();

function enqueueHistoryWrite(task: () => Promise<void>): void {
  writeQueue = writeQueue.then(task, task).catch(() => undefined);
}

function sanitizeTransportVia(raw: string): ChatTransportVia {
  if (
    raw === "local" ||
    raw === "p2p" ||
    raw === "p2pRelay" ||
    raw === "syncplay" ||
    raw === "system"
  ) {
    return raw;
  }
  return "syncplay";
}

const POLL_RESULT_PREFIX = "~EPPOLL1:";

function encodePollResultText(msg: ChatMessage): string {
  if (!msg.pollResult) return msg.text;
  try {
    return POLL_RESULT_PREFIX + JSON.stringify({ s: msg.pollResult, t: msg.text });
  } catch {
    return msg.text;
  }
}

function decodePollResultText(
  raw: string,
): { text: string; pollResult?: ChatPollSnapshot } {
  if (!raw.startsWith(POLL_RESULT_PREFIX)) return { text: raw };
  try {
    const parsed = JSON.parse(raw.slice(POLL_RESULT_PREFIX.length)) as {
      s?: ChatPollSnapshot;
      t?: string;
    };
    if (parsed?.s && typeof parsed.s.id === "string" && Array.isArray(parsed.s.options)) {
      return { text: typeof parsed.t === "string" ? parsed.t : "", pollResult: parsed.s };
    }
  } catch {
    // fall through
  }
  return { text: "" };
}

function dtoToChatMessage(dto: PersistedChatMessageDto): ChatMessage {
  const decoded = decodePollResultText(dto.text);
  return {
    id: dto.id,
    kind: "message",
    sender: dto.sender,
    avatarId: dto.avatarId,
    text: decoded.text,
    ...(decoded.pollResult ? { pollResult: decoded.pollResult } : {}),
    replyToId: dto.replyToId ?? null,
    isSelf: dto.isSelf,
    timestampMs: dto.timestampMs,
    editedAtMs: dto.editedAtMs ?? null,
    reactions: dto.reactions ?? {},
    via: sanitizeTransportVia(dto.via),
    deliveryStatus: dto.isSelf ? "delivered" : undefined,
    image: dto.imageMeta
      ? {
          id: dto.id,
          width: dto.imageMeta.width,
          height: dto.imageMeta.height,
          byteLen: dto.imageMeta.byteLen,
          spoiler: dto.imageMeta.spoiler,
          revealed: !dto.imageMeta.spoiler,
          status: "expired",
          objectUrl: null,
          receivedAtMs: dto.timestampMs,
          expiresAtMs: null,
        }
      : undefined,
  };
}

export function getCurrentRoomHistoryContext(): ChatRoomMetaInput | null {
  const app = useAppStore.getState();
  const cleanRoom = app.roomCode.trim();
  if (!cleanRoom) return null;
  const serverHost = normalizeRecentServerHost(app.serverEndpoint);
  if (!serverHost) return null;
  const roomId = buildRecentRoomId(cleanRoom, serverHost, app.literalRoom);
  const savedRoom = useRecentRoomsStore.getState().rooms.find((r) => r.id === roomId);
  return {
    roomId,
    roomName: cleanRoom,
    serverHost,
    literalRoom: app.literalRoom,
    nickname: savedRoom?.nickname ?? null,
  };
}

function appendEventFireAndForget(roomMeta: ChatRoomMetaInput, event: ChatHistoryWireEvent): void {
  if (!isDesktop()) return;
  enqueueHistoryWrite(async () => {
    try {
      await safeInvoke<void>("chat_history_append_event", { roomMeta, event });
    } catch (err) {
      void logFrontendEvent("warn", "chatHistory", `Failed persisting chat event: ${String(err)}`);
    }
  });
}

export function persistChatMessage(msg: ChatMessage): void {
  if (!isDesktop()) return;
  if (!useAppStore.getState().saveChatHistory) return;
  if (msg.kind !== "message") return;
  if (msg.text && isInternalWireChatPayload(msg.text)) return;
  const roomMeta = getCurrentRoomHistoryContext();
  if (!roomMeta) return;

  const imageMeta: PersistedImageMetaDto | null = msg.image
    ? {
        width: msg.image.width,
        height: msg.image.height,
        byteLen: msg.image.byteLen,
        spoiler: msg.image.spoiler,
      }
    : null;

  appendEventFireAndForget(roomMeta, {
    t: "msg",
    id: msg.id,
    sender: msg.sender,
    avatarId: msg.avatarId,
    text: encodePollResultText(msg),
    replyToId: msg.replyToId ?? null,
    isSelf: msg.isSelf,
    timestampMs: msg.timestampMs,
    editedAtMs: msg.editedAtMs ?? null,
    reactions: msg.reactions ?? {},
    via: msg.via,
    ...(imageMeta ? { imageMeta } : {}),
  });
}

export function persistChatEdit(id: string, text: string, editedAtMs: number): void {
  if (!isDesktop()) return;
  if (!useAppStore.getState().saveChatHistory) return;
  if (!text || isInternalWireChatPayload(text)) return;
  const roomMeta = getCurrentRoomHistoryContext();
  if (!roomMeta) return;

  appendEventFireAndForget(roomMeta, {
    t: "edit",
    id,
    text,
    editedAtMs,
  });
}

export function persistChatDelete(id: string): void {
  if (!isDesktop()) return;
  if (!useAppStore.getState().saveChatHistory) return;
  const roomMeta = getCurrentRoomHistoryContext();
  if (!roomMeta) return;

  appendEventFireAndForget(roomMeta, {
    t: "del",
    id,
  });
}

export function persistChatReaction(
  id: string,
  emoji: string,
  username: string,
  added: boolean,
): void {
  if (!isDesktop()) return;
  if (!useAppStore.getState().saveChatHistory) return;
  const roomMeta = getCurrentRoomHistoryContext();
  if (!roomMeta) return;

  appendEventFireAndForget(roomMeta, {
    t: "react",
    id,
    emoji,
    username,
    added,
  });
}

export async function loadChatHistoryPage(
  roomId: string,
  beforeTsMs?: number | null,
  limit = 80,
): Promise<{ messages: ChatMessage[]; hasMore: boolean; totalCount: number }> {
  if (!isDesktop() || !roomId.trim()) {
    return { messages: [], hasMore: false, totalCount: 0 };
  }
  try {
    await writeQueue;
    const res = await safeInvoke<ChatHistoryPageDto>("chat_history_load_page", {
      roomId,
      beforeTsMs: beforeTsMs ?? null,
      limit,
    });
    return {
      messages: Array.isArray(res?.messages) ? res.messages.map(dtoToChatMessage) : [],
      hasMore: Boolean(res?.hasMore),
      totalCount: typeof res?.totalCount === "number" ? res.totalCount : 0,
    };
  } catch (err) {
    void logFrontendEvent("warn", "chatHistory", `Failed loading chat history: ${String(err)}`);
    return { messages: [], hasMore: false, totalCount: 0 };
  }
}

export async function searchChatHistory(
  roomId: string,
  query: string,
  limit = 40,
): Promise<ChatMessage[]> {
  if (!isDesktop() || !roomId.trim() || !query.trim()) {
    return [];
  }
  try {
    await writeQueue;
    const rows = await safeInvoke<PersistedChatMessageDto[]>("chat_history_search", {
      roomId: roomId.trim(),
      query: query.trim(),
      limit,
    });
    return Array.isArray(rows) ? rows.map(dtoToChatMessage) : [];
  } catch (err) {
    void logFrontendEvent("warn", "chatHistory", `Failed searching chat history: ${String(err)}`);
    return [];
  }
}

export async function listChatHistoryRooms(): Promise<ChatRoomStorageInfo[]> {
  if (!isDesktop()) return [];
  try {
    await writeQueue;
    const rooms = await safeInvoke<ChatRoomStorageInfo[]>("chat_history_list_rooms");
    return Array.isArray(rooms) ? rooms : [];
  } catch (err) {
    void logFrontendEvent("warn", "chatHistory", `Failed listing chat history rooms: ${String(err)}`);
    return [];
  }
}

export async function deleteChatHistoryRoom(
  roomHash: string,
  roomId?: string,
): Promise<number> {
  if (!isDesktop()) return 0;
  await writeQueue;
  const freed = await safeInvoke<number>("chat_history_delete_room", { roomHash });
  if (roomId) {
    useChatStore.getState().clearLoadedHistory(roomId);
  }
  return freed;
}

export async function clearAllChatHistory(): Promise<number> {
  if (!isDesktop()) return 0;
  await writeQueue;
  const freed = await safeInvoke<number>("chat_history_clear_all");
  useChatStore.getState().clearLoadedHistory();
  return freed;
}

export async function updateChatHistoryRoomNickname(
  roomId: string,
  nickname: string,
): Promise<void> {
  if (!isDesktop() || !roomId.trim()) return;
  try {
    await writeQueue;
    await safeInvoke<void>("chat_history_set_nickname", {
      roomId,
      nickname: nickname.trim() || null,
    });
  } catch (err) {
    void logFrontendEvent("warn", "chatHistory", `Failed updating room nickname: ${String(err)}`);
  }
}
