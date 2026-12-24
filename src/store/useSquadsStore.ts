import { create } from "zustand";
import { getLocale } from "../i18n";
import { isDesktop, safeInvoke } from "../lib/bridge";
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
  ownerId?: string;
  inviteCode?: string;
  members: SquadMemberDto[];
  messages: SquadMessageDto[];
}

const SQUADS_STORAGE_KEY = "ep.watchSquads.v1";
const SQUAD_TOKENS_STORAGE_KEY = "ep.watchSquadTokens.v1";
const SQUAD_INVITES_STORAGE_KEY = "ep.watchSquadInvites.v1";
const MAX_USER_SQUADS = 5;

let squadTokenMemoryCache: Record<string, string> = {};

export function resetSquadsSessionState(): void {
  squadTokenMemoryCache = {};
  useSquadsStore.setState({ squadIds: [], squadsById: {}, lastError: null });
}

function loadSquadTokensSyncRaw(): Record<string, string> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(SQUAD_TOKENS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

async function resolveSquadToken(squadId: string): Promise<string> {
  if (squadTokenMemoryCache[squadId]) return squadTokenMemoryCache[squadId];
  const map = loadSquadTokensSyncRaw();
  const entry = map[squadId];
  if (!entry) return "";
  if (entry.startsWith("dpapi:") && isDesktop()) {
    const plain = await safeInvoke<string>("dpapi_unprotect_secret", {
      encoded: entry.slice(6),
    }).catch(() => "");
    if (plain) squadTokenMemoryCache[squadId] = plain;
    return plain;
  }
  return entry;
}

function saveSquadToken(squadId: string, token: string): void {
  if (!token) return;
  squadTokenMemoryCache[squadId] = token;
  if (typeof localStorage === "undefined") return;
  const writeMap = (storedVal: string) => {
    try {
      const map = loadSquadTokensSyncRaw();
      map[squadId] = storedVal;
      localStorage.setItem(SQUAD_TOKENS_STORAGE_KEY, JSON.stringify(map));
    } catch {}
  };
  if (isDesktop()) {
    void safeInvoke<string>("dpapi_protect_secret", { plaintext: token })
      .then((enc) => writeMap(enc ? `dpapi:${enc}` : token))
      .catch(() => writeMap(token));
  } else {
    writeMap(token);
  }
}

function removeSquadLocalCreds(squadId: string): void {
  delete squadTokenMemoryCache[squadId];
  if (typeof localStorage === "undefined") return;
  try {
    const tokens = loadSquadTokensSyncRaw();
    delete tokens[squadId];
    localStorage.setItem(SQUAD_TOKENS_STORAGE_KEY, JSON.stringify(tokens));
    const invites = loadSquadInvites();
    delete invites[squadId];
    localStorage.setItem(SQUAD_INVITES_STORAGE_KEY, JSON.stringify(invites));
  } catch {}
}

function loadSquadInvites(): Record<string, string> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(SQUAD_INVITES_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function saveSquadInvite(squadId: string, inviteCode: string): void {
  if (typeof localStorage === "undefined" || !inviteCode) return;
  try {
    const map = loadSquadInvites();
    map[squadId] = inviteCode;
    localStorage.setItem(SQUAD_INVITES_STORAGE_KEY, JSON.stringify(map));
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

export function parseSquadJoinInput(raw: string): { squadId: string; inviteCode: string } {
  const trimmed = raw.trim();
  const sep = trimmed.indexOf(":");
  if (sep > 0) {
    return {
      squadId: trimmed.slice(0, sep).trim(),
      inviteCode: trimmed.slice(sep + 1).trim(),
    };
  }
  return { squadId: trimmed, inviteCode: "" };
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

async function signSquadAction(
  action: "create" | "join",
  squadId: string,
  watcherId: string,
): Promise<{ pubkey: string; sig: string; ts: number } | null> {
  if (!isDesktop()) return null;
  const ts = Date.now();
  const payload = `epilod-squad-v1:${action}:${squadId}:${watcherId.trim().toLowerCase()}:${ts}`;
  try {
    const res = await safeInvoke<{ watcherId: string; pubkeyHex: string; sigHex: string }>(
      "presence_sign_payload",
      { payload },
    );
    return { pubkey: res.pubkeyHex, sig: res.sigHex, ts };
  } catch {
    return null;
  }
}

export const useSquadsStore = create<{
  squadIds: string[];
  squadsById: Record<string, SquadRecord>;
  lastError: string | null;
  clearError: () => void;
  createSquad: (
    name: string,
    self: { watcherId: string; username: string; avatarId: string },
  ) => Promise<string | null>;
  joinSquad: (
    squadIdOrCombined: string,
    self: { watcherId: string; username: string; avatarId: string },
    inviteCode?: string,
  ) => Promise<string | null>;
  leaveSquad: (squadId: string, watcherId: string) => Promise<boolean>;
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
  lastError: null,
  clearError: () => set({ lastError: null }),

  createSquad: async (name, self) => {
    const isAr = getLocale() === "ar";
    set({ lastError: null });
    if (get().squadIds.length >= MAX_USER_SQUADS) {
      set({
        lastError: isAr
          ? `يمكنك الانضمام إلى ${MAX_USER_SQUADS} مجموعات مشاهدة كحد أقصى.`
          : `You can join at most ${MAX_USER_SQUADS} Watch Squads.`,
      });
      return null;
    }
    const id = `sq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const proof = await signSquadAction("create", id, self.watcherId);
    if (!proof) {
      set({
        lastError: isAr
          ? "مجموعات المشاهدة تتطلب تطبيق سطح المكتب."
          : "Watch Squads require the desktop watcher identity.",
      });
      return null;
    }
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
          pubkey: proof.pubkey,
          sig: proof.sig,
          ts: proof.ts,
        }),
      });
      const created = (await res.json().catch(() => null)) as {
        ok?: boolean;
        name?: string;
        ownerId?: string;
        members?: SquadMemberDto[];
        messages?: SquadMessageDto[];
        memberToken?: string;
        inviteCode?: string;
        reason?: string;
      } | null;
      if (!res.ok || !created?.ok) {
        set({
          lastError: isAr
            ? `تعذر إنشاء المجموعة (${created?.reason || res.status}).`
            : `Could not create squad (${created?.reason || res.status}).`,
        });
        return null;
      }
      if (created.memberToken) {
        saveSquadToken(id, created.memberToken);
      }
      if (created.inviteCode) {
        saveSquadInvite(id, created.inviteCode);
      }
      const nextIds = [id, ...get().squadIds].slice(0, MAX_USER_SQUADS);
      saveSquadIds(nextIds);
      if (Array.isArray(created.members) && Array.isArray(created.messages)) {
        set((s) => ({
          squadIds: nextIds,
          squadsById: {
            ...s.squadsById,
            [id]: {
              id,
              name: created.name || name || "Watch Squad",
              ownerId: created.ownerId,
              inviteCode: created.inviteCode,
              members: created.members!,
              messages: created.messages!,
            },
          },
        }));
      } else {
        set({ squadIds: nextIds });
        await get().fetchSquad(id);
      }
      return id;
    } catch {
      set({
        lastError: isAr
          ? "خطأ في الشبكة أثناء إنشاء المجموعة."
          : "Network error creating Watch Squad.",
      });
      return null;
    }
  },

  joinSquad: async (squadIdOrCombined, self, explicitInvite = "") => {
    const isAr = getLocale() === "ar";
    set({ lastError: null });
    const parsed = parseSquadJoinInput(squadIdOrCombined);
    const clean = parsed.squadId;
    const inviteCode = explicitInvite.trim() || parsed.inviteCode;
    if (!clean || !inviteCode) {
      set({
        lastError: isAr
          ? "أدخل رمز دعوة المجموعة (معرّف:رمز_الدعوة) للانضمام."
          : "Enter a Squad Invite (squadId:inviteCode) to join.",
      });
      return null;
    }
    const proof = await signSquadAction("join", clean, self.watcherId);
    if (!proof) {
      set({
        lastError: isAr
          ? "مجموعات المشاهدة تتطلب تطبيق سطح المكتب."
          : "Watch Squads require the desktop watcher identity.",
      });
      return null;
    }
    try {
      const res = await fetchWithTimeout(`${squadBaseUrl()}?id=${encodeURIComponent(clean)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "join",
          inviteCode,
          watcherId: self.watcherId,
          username: self.username,
          avatarId: self.avatarId,
          pubkey: proof.pubkey,
          sig: proof.sig,
          ts: proof.ts,
        }),
      });
      const joined = (await res.json().catch(() => null)) as {
        ok?: boolean;
        name?: string;
        ownerId?: string;
        members?: SquadMemberDto[];
        messages?: SquadMessageDto[];
        memberToken?: string;
        reason?: string;
      } | null;
      if (!res.ok || !joined?.ok) {
        set({
          lastError:
            joined?.reason === "unauthorized"
              ? isAr
                ? "رمز دعوة المجموعة غير صحيح."
                : "Invalid squad invite code."
              : joined?.reason === "squadFull"
                ? isAr
                  ? "هذه المجموعة ممتلئة (6/6)."
                  : "This Watch Squad is full (6/6)."
                : isAr
                  ? `تعذر الانضمام إلى المجموعة (${joined?.reason || res.status}).`
                  : `Could not join squad (${joined?.reason || res.status}).`,
        });
        return null;
      }
      if (joined.memberToken) {
        saveSquadToken(clean, joined.memberToken);
      }
      saveSquadInvite(clean, inviteCode);
      const nextIds = Array.from(new Set([clean, ...get().squadIds])).slice(0, MAX_USER_SQUADS);
      saveSquadIds(nextIds);
      if (Array.isArray(joined.members) && Array.isArray(joined.messages)) {
        set((s) => ({
          squadIds: nextIds,
          squadsById: {
            ...s.squadsById,
            [clean]: {
              id: clean,
              name: joined.name || "Watch Squad",
              ownerId: joined.ownerId,
              inviteCode,
              members: joined.members!,
              messages: joined.messages!,
            },
          },
        }));
      } else {
        set({ squadIds: nextIds });
        await get().fetchSquad(clean);
      }
      return clean;
    } catch {
      set({
        lastError: isAr
          ? "خطأ في الشبكة أثناء الانضمام إلى المجموعة."
          : "Network error joining Watch Squad.",
      });
      return null;
    }
  },

  leaveSquad: async (squadId, watcherId) => {
    const isAr = getLocale() === "ar";
    set({ lastError: null });
    try {
      const token = await resolveSquadToken(squadId);
      if (token && watcherId) {
        const res = await fetchWithTimeout(`${squadBaseUrl()}?id=${encodeURIComponent(squadId)}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Squad-Token": token,
          },
          body: JSON.stringify({
            action: "leave",
            watcherId,
          }),
        });
        if (!res.ok && res.status !== 401 && res.status !== 403 && res.status !== 404) {
          set({
            lastError: isAr
              ? `تعذر مغادرة المجموعة على الخادم (HTTP ${res.status}).`
              : `Could not leave Watch Squad on server (HTTP ${res.status}).`,
          });
          return false;
        }
      }
      removeSquadLocalCreds(squadId);
      const nextIds = get().squadIds.filter((id) => id !== squadId);
      saveSquadIds(nextIds);
      set((s) => {
        const nextById = { ...s.squadsById };
        delete nextById[squadId];
        return { squadIds: nextIds, squadsById: nextById };
      });
      return true;
    } catch {
      set({
        lastError: isAr
          ? "خطأ في الشبكة أثناء مغادرة المجموعة؛ حاول مرة أخرى."
          : "Network error leaving Watch Squad; please retry.",
      });
      return false;
    }
  },

  fetchSquad: async (squadId) => {
    try {
      const token = await resolveSquadToken(squadId);
      const inviteCode = loadSquadInvites()[squadId];
      const res = await fetchWithTimeout(`${squadBaseUrl()}?id=${encodeURIComponent(squadId)}`, {
        headers: token ? { "X-Squad-Token": token } : undefined,
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        name?: string;
        ownerId?: string;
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
            ownerId: data.ownerId,
            inviteCode,
            members: data.members || [],
            messages: data.messages || [],
          },
        },
      }));
    } catch {}
  },

  sendSquadMessage: async (squadId, self, text, roomCode = "") => {
    const isAr = getLocale() === "ar";
    set({ lastError: null });
    try {
      const token = await resolveSquadToken(squadId);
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
      if (!res.ok) {
        set({
          lastError: isAr
            ? "تعذر إرسال رسالة المجموعة."
            : "Could not send squad message.",
        });
        return false;
      }
      const sent = (await res.json().catch(() => null)) as {
        ok?: boolean;
        name?: string;
        ownerId?: string;
        members?: SquadMemberDto[];
        messages?: SquadMessageDto[];
      } | null;
      if (sent?.ok && Array.isArray(sent.members) && Array.isArray(sent.messages)) {
        const inviteCode = loadSquadInvites()[squadId];
        set((s) => ({
          squadsById: {
            ...s.squadsById,
            [squadId]: {
              id: squadId,
              name: sent.name || s.squadsById[squadId]?.name || "Watch Squad",
              ownerId: sent.ownerId ?? s.squadsById[squadId]?.ownerId,
              inviteCode: inviteCode ?? s.squadsById[squadId]?.inviteCode,
              members: sent.members!,
              messages: sent.messages!,
            },
          },
        }));
      } else {
        await get().fetchSquad(squadId);
      }
      return true;
    } catch {
      set({
        lastError: isAr
          ? "خطأ في الشبكة أثناء إرسال الرسالة."
          : "Network error sending squad message.",
      });
      return false;
    }
  },
}));
