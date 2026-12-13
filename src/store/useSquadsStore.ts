import { create } from "zustand";
import { CLOUD_ENDPOINT } from "../lib/syncStatusDisplay";

export interface SquadMemberDto {
  watcherId: string;
  username: string;
  avatarId: string;
  joinedAt: number;
}

export interface SquadMessageDto {
  seq: number;
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  roomCode?: string;
  sentAt: number;
}

export interface SquadRecord {
  id: string;
  name: string;
  members: SquadMemberDto[];
  messages: SquadMessageDto[];
}

const SQUADS_STORAGE_KEY = "ep.watchSquads.v1";
const SQUAD_TOKENS_STORAGE_KEY = "ep.watchSquadTokens.v1";
const MAX_USER_SQUADS = 5;

function loadSquadTokens(): Record<string, string> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(SQUAD_TOKENS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function saveSquadToken(squadId: string, token: string): void {
  if (typeof localStorage === "undefined" || !token) return;
  try {
    const map = loadSquadTokens();
    map[squadId] = token;
    localStorage.setItem(SQUAD_TOKENS_STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

function loadSquadIds(): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(SQUADS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string").slice(0, MAX_USER_SQUADS)
      : [];
  } catch {
    return [];
  }
}

function saveSquadIds(ids: string[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(SQUADS_STORAGE_KEY, JSON.stringify(ids.slice(0, MAX_USER_SQUADS)));
  } catch {}
}

function squadBaseUrl(): string {
  const host = CLOUD_ENDPOINT.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  return `https://${host}/squad`;
}

const SQUAD_FETCH_TIMEOUT_MS = 10_000;

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SQUAD_FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export const useSquadsStore = create<{
  squadIds: string[];
  squadsById: Record<string, SquadRecord>;
  createSquad: (
    name: string,
    self: { watcherId: string; username: string; avatarId: string },
  ) => Promise<string | null>;
  joinSquad: (
    squadId: string,
    self: { watcherId: string; username: string; avatarId: string },
    inviteCode?: string,
  ) => Promise<boolean>;
  fetchSquad: (squadId: string) => Promise<void>;
  sendSquadMessage: (
    squadId: string,
    self: { watcherId: string; username: string },
    text: string,
    roomCode?: string,
  ) => Promise<boolean>;
}>((set, get) => ({
  squadIds: loadSquadIds(),
  squadsById: {},

  createSquad: async (name, self) => {
    if (get().squadIds.length >= MAX_USER_SQUADS) return null;
    const id = `sq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    try {
      const res = await fetchWithTimeout(`${squadBaseUrl()}?id=${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          name,
          watcherId: self.watcherId,
          username: self.username,
          avatarId: self.avatarId,
        }),
      });
      if (!res.ok) return null;
      const created = (await res.json().catch(() => null)) as { ok?: boolean; memberToken?: string } | null;
      if (created?.memberToken) {
        saveSquadToken(id, created.memberToken);
      }
      const nextIds = [id, ...get().squadIds].slice(0, MAX_USER_SQUADS);
      saveSquadIds(nextIds);
      set({ squadIds: nextIds });
      await get().fetchSquad(id);
      return id;
    } catch {
      return null;
    }
  },

  joinSquad: async (squadId, self, inviteCode = "") => {
    const clean = squadId.trim();
    if (!clean) return false;
    try {
      const res = await fetchWithTimeout(`${squadBaseUrl()}?id=${encodeURIComponent(clean)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "join",
          inviteCode: inviteCode.trim(),
          watcherId: self.watcherId,
          username: self.username,
          avatarId: self.avatarId,
        }),
      });
      if (!res.ok) return false;
      const joined = (await res.json().catch(() => null)) as { ok?: boolean; memberToken?: string } | null;
      if (joined?.memberToken) {
        saveSquadToken(clean, joined.memberToken);
      }
      const nextIds = Array.from(new Set([clean, ...get().squadIds])).slice(0, MAX_USER_SQUADS);
      saveSquadIds(nextIds);
      set({ squadIds: nextIds });
      await get().fetchSquad(clean);
      return true;
    } catch {
      return false;
    }
  },

  fetchSquad: async (squadId) => {
    try {
      const token = loadSquadTokens()[squadId] || "";
      const res = await fetchWithTimeout(`${squadBaseUrl()}?id=${encodeURIComponent(squadId)}`, {
        headers: token ? { "X-Squad-Token": token } : undefined,
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        name?: string;
        members?: SquadMemberDto[];
        messages?: SquadMessageDto[];
      };
      if (!data.ok) return;
      set((s) => ({
        squadsById: {
          ...s.squadsById,
          [squadId]: {
            id: squadId,
            name: data.name || "Watch Squad",
            members: data.members || [],
            messages: data.messages || [],
          },
        },
      }));
    } catch {}
  },

  sendSquadMessage: async (squadId, self, text, roomCode = "") => {
    try {
      const token = loadSquadTokens()[squadId] || "";
      const res = await fetchWithTimeout(`${squadBaseUrl()}?id=${encodeURIComponent(squadId)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { "X-Squad-Token": token } : {}),
        },
        body: JSON.stringify({
          action: "send",
          watcherId: self.watcherId,
          username: self.username,
          text,
          roomCode,
        }),
      });
      if (!res.ok) return false;
      await get().fetchSquad(squadId);
      return true;
    } catch {
      return false;
    }
  },
}));
