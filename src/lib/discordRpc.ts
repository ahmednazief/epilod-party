import { isDesktop, safeInvoke } from "./bridge";
import { formatCleanMediaLabel } from "./playlist";
import { CLOUD_ENDPOINT } from "./syncStatusDisplay";

const DISCORD_APP_ID_STORAGE_KEY = "ep.discordRpcAppId.v1";
const DISCORD_APP_ID_RE = /^\d{10,32}$/;

let hydratedAppId: string | null = null;
let hydrationPromise: Promise<boolean> | null = null;

function resolveHttpBase(serverEndpoint?: string | null): string {
  const raw = (serverEndpoint || CLOUD_ENDPOINT).trim().replace(/\/+$/, "");
  if (raw.startsWith("wss://")) return `https://${raw.slice("wss://".length)}`;
  if (raw.startsWith("ws://")) return `http://${raw.slice("ws://".length)}`;
  if (raw.startsWith("https://") || raw.startsWith("http://")) return raw;
  return `https://${CLOUD_ENDPOINT.slice("wss://".length)}`;
}

export async function ensureDiscordRpcAppId(serverEndpoint?: string | null): Promise<boolean> {
  if (!isDesktop()) return false;
  if (hydratedAppId && DISCORD_APP_ID_RE.test(hydratedAppId)) {
    return true;
  }
  if (hydrationPromise) return hydrationPromise;

  hydrationPromise = (async () => {
    try {
      // Apply cached App ID immediately for instant RPC connection on startup
      if (typeof localStorage !== "undefined") {
        const cached = (localStorage.getItem(DISCORD_APP_ID_STORAGE_KEY) || "").trim();
        if (DISCORD_APP_ID_RE.test(cached)) {
          await discordRpcSetAppId(cached);
          hydratedAppId = cached;
        }
      }

      const status = await getDiscordRpcStatus();
      if (status.configured && hydratedAppId) {
        return true;
      }
      if (status.configured) {
        return true;
      }

      // Fetch Discord Client ID from Epilod Cloud's existing /oauth/config endpoint
      const base = resolveHttpBase(serverEndpoint);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6_000);
      try {
        const res = await fetch(`${base}/oauth/config`, { signal: controller.signal });
        if (!res.ok) return Boolean(hydratedAppId);
        const cfg = (await res.json().catch(() => null)) as {
          ok?: boolean;
          discordClientId?: string;
        } | null;
        const clientId = typeof cfg?.discordClientId === "string" ? cfg.discordClientId.trim() : "";
        if (cfg?.ok && DISCORD_APP_ID_RE.test(clientId)) {
          await discordRpcSetAppId(clientId);
          hydratedAppId = clientId;
          if (typeof localStorage !== "undefined") {
            try {
              localStorage.setItem(DISCORD_APP_ID_STORAGE_KEY, clientId);
            } catch {
              // Ignore storage quota errors
            }
          }
          return true;
        }
      } finally {
        clearTimeout(timer);
      }
      return Boolean(hydratedAppId);
    } catch {
      return Boolean(hydratedAppId);
    } finally {
      hydrationPromise = null;
    }
  })();

  return hydrationPromise;
}

export type DiscordRpcPrivacy = "full" | "private";

export interface DiscordPresencePayload {
  details?: string | null;
  state?: string | null;
  startTimestamp?: number | null;
  endTimestamp?: number | null;
  partyId?: string | null;
  partySize?: number | null;
  partyMax?: number | null;
  joinSecret?: string | null;
  largeImage?: string | null;
  largeText?: string | null;
  smallImage?: string | null;
  smallText?: string | null;
}

export interface DiscordRpcStatus {
  connected: boolean;
  configured: boolean;
}

let lastSentSignature = "";
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

export async function discordRpcUpdate(
  payload: DiscordPresencePayload | null,
): Promise<DiscordRpcStatus> {
  if (!isDesktop()) return { connected: false, configured: false };
  try {
    return await safeInvoke<DiscordRpcStatus>("discord_rpc_update", { payload });
  } catch {
    return { connected: false, configured: false };
  }
}

export async function discordRpcClear(): Promise<void> {
  lastSentSignature = "";
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (!isDesktop()) return;
  try {
    await safeInvoke("discord_rpc_clear");
  } catch {
    // Silent when Discord is closed or unavailable
  }
}

export async function getDiscordRpcStatus(): Promise<DiscordRpcStatus> {
  if (!isDesktop()) return { connected: false, configured: false };
  try {
    return await safeInvoke<DiscordRpcStatus>("discord_rpc_status");
  } catch {
    return { connected: false, configured: false };
  }
}

export async function discordRpcSetAppId(appId: string): Promise<void> {
  if (!isDesktop()) return;
  try {
    await safeInvoke("discord_rpc_set_app_id", { appId });
  } catch {
    // Silent outside desktop runtime
  }
}

export function hashDiscordPartyId(roomCode: string): string {
  const normalized = roomCode.trim().toLowerCase();
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i << 3);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `ep-${part1}${part2}`;
}

export function buildDiscordPresencePayload(params: {
  enabled: boolean;
  privacy: DiscordRpcPrivacy;
  allowJoin: boolean;
  roomCode: string | null;
  hasPassword: boolean;
  roomLocked: boolean;
  participantCount: number;
  maxParticipants?: number;
  fileName: string | null;
  loaded: boolean;
  paused: boolean;
  positionSecs: number;
  durationSecs: number;
}): DiscordPresencePayload | null {
  if (!params.enabled) return null;
  const inRoom = Boolean(params.roomCode);
  const nowSec = Math.floor(Date.now() / 1000);

  if (params.privacy === "private") {
    return {
      details: inRoom ? "In a Watch Party" : params.loaded ? "Watching privately" : "In the Lobby",
      state: inRoom
        ? params.paused
          ? "Paused"
          : "Watching together"
        : params.loaded && params.paused
          ? "Paused"
          : undefined,
      partyId: inRoom && params.roomCode ? hashDiscordPartyId(params.roomCode) : undefined,
      partySize: inRoom ? Math.max(1, params.participantCount) : undefined,
      partyMax: inRoom ? params.maxParticipants ?? 16 : undefined,
      largeImage: "epilod_logo",
      largeText: "Epilod Party",
    };
  }

  const cleanTitle = params.fileName ? formatCleanMediaLabel(params.fileName) : "";
  const details = cleanTitle || (inRoom ? "In a Watch Party Lounge" : "Browsing Library");
  const state = params.loaded
    ? params.paused
      ? inRoom
        ? "Paused · Watch Party"
        : "Paused"
      : inRoom
        ? "Watching together"
        : "Watching solo"
    : inRoom
      ? "Waiting for video"
      : "Idle";

  let startTimestamp: number | undefined;
  let endTimestamp: number | undefined;
  if (params.loaded && !params.paused && params.durationSecs > 10) {
    startTimestamp = nowSec - Math.max(0, Math.floor(params.positionSecs));
    endTimestamp = startTimestamp + Math.floor(params.durationSecs);
  }

  const canJoin =
    inRoom &&
    params.allowJoin &&
    !params.hasPassword &&
    !params.roomLocked &&
    Boolean(params.roomCode);

  return {
    details,
    state,
    startTimestamp,
    endTimestamp,
    partyId: inRoom && params.roomCode ? hashDiscordPartyId(params.roomCode) : undefined,
    partySize: inRoom ? Math.max(1, params.participantCount) : undefined,
    partyMax: inRoom ? params.maxParticipants ?? 16 : undefined,
    joinSecret: canJoin && params.roomCode ? `epilod-join:${params.roomCode}` : undefined,
    largeImage: "epilod_logo",
    largeText: "Epilod Party",
    smallImage: params.loaded ? (params.paused ? "paused" : "playing") : undefined,
    smallText: params.loaded ? (params.paused ? "Paused" : "Playing") : undefined,
  };
}

export function scheduleDiscordRpcUpdate(
  payload: DiscordPresencePayload | null,
  serverEndpoint?: string | null,
): void {
  if (!isDesktop()) return;
  const sig = JSON.stringify({
    details: payload?.details ?? null,
    state: payload?.state ?? null,
    partyId: payload?.partyId ?? null,
    partySize: payload?.partySize ?? null,
    partyMax: payload?.partyMax ?? null,
    joinSecret: payload?.joinSecret ?? null,
    smallImage: payload?.smallImage ?? null,
    // Bucket endTimestamp to 10s so tiny drift doesn't spam IPC
    endBucket: payload?.endTimestamp ? Math.round(payload.endTimestamp / 10) : null,
  });
  if (sig === lastSentSignature) return;
  lastSentSignature = sig;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    void (async () => {
      if (payload !== null) {
        const configured = await ensureDiscordRpcAppId(serverEndpoint);
        if (!configured) return;
      }
      await discordRpcUpdate(payload);
    })();
  }, 600);
}
