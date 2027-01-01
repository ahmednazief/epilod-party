import { getVersion } from "@tauri-apps/api/app";
import { FALLBACK_APP_VERSION } from "./appVersion";
import { isDesktop } from "./bridge";
import { CLOUD_ENDPOINT } from "./syncStatusDisplay";
import { useAppStore } from "../store/useAppStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSyncStore } from "../store/useSyncStore";
import { useVoiceStore } from "../store/useVoiceStore";
import { useFriendsStore } from "../store/useFriendsStore";

const INSTALL_ID_KEY = "epilod.telemetry.installId.v1";
const TELEMETRY_ENABLED_KEY = "epilod.telemetry.enabled.v1";
const WATCHER_IDENTITY_KEY = "ep.watcherIdentity.v1";
const HEARTBEAT_INTERVAL_MS = 15 * 60_000;
const INITIAL_DELAY_MS = 5_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const WATCHER_ID_RE = /^w_[0-9a-f]{24}$/i;

function readStoredWatcherId(): string {
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(WATCHER_IDENTITY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { watcherId?: unknown };
        if (typeof parsed?.watcherId === "string" && WATCHER_ID_RE.test(parsed.watcherId.trim())) {
          return parsed.watcherId.trim().toLowerCase();
        }
      }
    }
  } catch {
    // Ignore storage parse restrictions
  }
  return "";
}

function resolveTelemetryBaseUrl(): string {
  return CLOUD_ENDPOINT.replace(/^wss:/i, "https:").replace(/^ws:/i, "http:").replace(/\/+$/, "");
}

function getOrCreateInstallId(): string {
  try {
    if (typeof localStorage !== "undefined") {
      const existing = localStorage.getItem(INSTALL_ID_KEY);
      if (existing && UUID_RE.test(existing)) {
        return existing;
      }
      const next =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `00000000-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`;
      localStorage.setItem(INSTALL_ID_KEY, next);
      return next;
    }
  } catch {
    // Ignore storage restrictions
  }
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : "00000000-0000-4000-8000-000000000000";
}

export function isTelemetryEnabled(): boolean {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem(TELEMETRY_ENABLED_KEY) !== "false";
    }
  } catch {
    // Ignore storage restrictions
  }
  return true;
}

export function setTelemetryEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(TELEMETRY_ENABLED_KEY, enabled ? "true" : "false");
    }
  } catch {
    // Ignore storage restrictions
  }
}

let cachedOsLabel: string | null = null;
async function detectOsLabel(): Promise<string> {
  if (cachedOsLabel) return cachedOsLabel;
  try {
    const uaData = (
      navigator as Navigator & {
        userAgentData?: {
          platform?: string;
          getHighEntropyValues?: (hints: string[]) => Promise<{ platformVersion?: string }>;
        };
      }
    ).userAgentData;
    if (uaData?.getHighEntropyValues) {
      const info = await uaData.getHighEntropyValues(["platformVersion"]);
      const isWin = !uaData.platform || /win/i.test(uaData.platform);
      if (isWin) {
        const major = parseInt(String(info.platformVersion || "0").split(".")[0] || "0", 10);
        if (major >= 13) {
          cachedOsLabel = "Windows 11";
          return cachedOsLabel;
        }
        if (major > 0) {
          cachedOsLabel = "Windows 10";
          return cachedOsLabel;
        }
      }
    }
  } catch {
    // Fallback below
  }
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/Mac/i.test(ua)) cachedOsLabel = "macOS";
  else if (/Linux/i.test(ua)) cachedOsLabel = "Linux";
  else cachedOsLabel = "Windows";
  return cachedOsLabel;
}

let cachedVersion: string | null = null;
async function resolveAppVersion(): Promise<string> {
  if (cachedVersion) return cachedVersion;
  if (isDesktop()) {
    try {
      const v = await getVersion();
      if (v && v.trim()) {
        cachedVersion = v.trim();
        return cachedVersion;
      }
    } catch {
      // Fallback below
    }
  }
  cachedVersion = FALLBACK_APP_VERSION;
  return cachedVersion;
}

function buildSnapshot() {
  const app = useAppStore.getState();
  const sync = useSyncStore.getState();
  const player = usePlayerStore.getState();
  const voice = useVoiceStore.getState();

  const inRoom = Boolean(app.screen === "room" && app.roomCode && sync.status?.state === "connected");
  const activity = inRoom ? "in_room" : player.loaded ? "solo" : "idle";
  const roomSize = inRoom ? Math.max(1, sync.participants.length) : 0;
  const voiceActive = Boolean(voice.joined);
  const subtitlesActive = Boolean(player.tracks.some((t) => t.type === "sub" && t.selected));
  const username = typeof app.username === "string" ? app.username.trim().slice(0, 32) : "";
  const avatarId = typeof app.avatarId === "string" ? app.avatarId.trim().slice(0, 48) : "";

  return { activity, roomSize, voiceActive, subtitlesActive, username, avatarId };
}

export function startTelemetry(): () => void {
  if (import.meta.env.DEV || !isDesktop()) {
    return () => {};
  }

  const installId = getOrCreateInstallId();
  const sessionId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const baseUrl = resolveTelemetryBaseUrl();

  let stopped = false;
  let sessionEndSent = false;
  let initialTimer: number | null = null;
  let intervalTimer: number | null = null;

  const sendEvent = async (endpoint: "/telemetry/heartbeat" | "/telemetry/session-end", keepalive = false) => {
    if (stopped && !keepalive) return;
    if (!isTelemetryEnabled()) return;
    if (endpoint === "/telemetry/session-end") {
      if (sessionEndSent) return;
      sessionEndSent = true;
    }

    try {
      const [appVersion, os] = await Promise.all([resolveAppVersion(), detectOsLabel()]);
      const snap = buildSnapshot();
      const watcherId = readStoredWatcherId();
      await fetch(`${baseUrl}${endpoint}`, {
        method: "POST",
        keepalive,
        headers: {
          "Content-Type": "application/json",
          "X-Epilod-App": `EpilodParty/${appVersion}`,
        },
        body: JSON.stringify({
          installId,
          ...(watcherId ? { watcherId } : {}),
          sessionId,
          appVersion,
          os,
          ...(snap.username ? { username: snap.username } : {}),
          ...(snap.avatarId ? { avatarId: snap.avatarId } : {}),
          activity: snap.activity,
          roomSize: snap.roomSize,
          voiceActive: snap.voiceActive,
          subtitlesActive: snap.subtitlesActive,
        }),
        signal: keepalive || typeof AbortSignal.timeout !== "function" ? undefined : AbortSignal.timeout(5000),
      });
    } catch {
      // Silent failure: telemetry must never impact user experience
    }
  };

  const onUnload = () => {
    void sendEvent("/telemetry/session-end", true);
  };

  initialTimer = window.setTimeout(() => {
    void sendEvent("/telemetry/heartbeat", false);
  }, INITIAL_DELAY_MS);

  intervalTimer = window.setInterval(() => {
    if (useFriendsStore.getState().presenceConnectionState === "connected") return;
    void sendEvent("/telemetry/heartbeat", false);
  }, HEARTBEAT_INTERVAL_MS);

  window.addEventListener("pagehide", onUnload);
  window.addEventListener("beforeunload", onUnload);

  return () => {
    if (stopped) return;
    stopped = true;
    if (initialTimer !== null) window.clearTimeout(initialTimer);
    if (intervalTimer !== null) window.clearInterval(intervalTimer);
    window.removeEventListener("pagehide", onUnload);
    window.removeEventListener("beforeunload", onUnload);
    void sendEvent("/telemetry/session-end", true);
  };
}
