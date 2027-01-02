import { getVersion } from "@tauri-apps/api/app";
import { FALLBACK_APP_VERSION } from "./appVersion";
import { isDesktop } from "./bridge";
import { buildNetworkUsageReport, fetchSessionNetworkUsage } from "./networkUsage";
import { CLOUD_ENDPOINT } from "./syncStatusDisplay";
import { useAppStore } from "../store/useAppStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSyncStore } from "../store/useSyncStore";
import { useVoiceStore } from "../store/useVoiceStore";

export const OPEN_BUG_REPORT_EVENT = "epilod:open-bug-report";

const WATCHER_IDENTITY_KEY = "ep.watcherIdentity.v1";
const LOCAL_DEDUP_MS = 5 * 60_000;
const MAX_RECENT_FINGERPRINTS = 200;
const VISUAL_WATCH_INTERVAL_MS = 15_000;
const MAX_BREADCRUMBS = 40;

export type BetaIssueKind = "auto_error" | "user_bug" | "visual_anomaly" | "server_error";
export type BetaIssueCategory = "functional" | "visual" | "voice" | "sync" | "chat" | "server" | "other";
export type BetaIssueSeverity = "info" | "warn" | "error" | "critical";

export interface BetaBreadcrumb {
  tsMs?: number;
  ts_ms?: number;
  event: string;
  detail: string;
}

export interface BetaReportPayload {
  kind: BetaIssueKind;
  category: BetaIssueCategory;
  severity: BetaIssueSeverity;
  title: string;
  description?: string;
  stackTrace?: string;
  screenshotBase64?: string;
  appVersion?: string;
  osLabel?: string;
  watcherId?: string;
  handle?: string;
  context?: Record<string, unknown>;
  breadcrumbs?: BetaBreadcrumb[];
}

let started = false;
let cachedVersion: string | null = null;
const recentFingerprints = new Map<string, number>();
const breadcrumbBuffer: BetaBreadcrumb[] = [];

export function recordFrontendBreadcrumb(event: string, detail = ""): void {
  const cleanEvent = event.trim().slice(0, 64);
  if (!cleanEvent) return;
  breadcrumbBuffer.push({
    tsMs: Date.now(),
    event: cleanEvent,
    detail: detail.trim().slice(0, 240),
  });
  if (breadcrumbBuffer.length > MAX_BREADCRUMBS) {
    breadcrumbBuffer.splice(0, breadcrumbBuffer.length - MAX_BREADCRUMBS);
  }
}

export function getFrontendBreadcrumbs(): BetaBreadcrumb[] {
  return [...breadcrumbBuffer];
}

function resolveApiBaseUrl(): string {
  return CLOUD_ENDPOINT.replace(/^wss:/i, "https:").replace(/^ws:/i, "http:").replace(/\/+$/, "");
}

async function resolveAppVersion(): Promise<string> {
  if (cachedVersion) return cachedVersion;
  if (isDesktop()) {
    try {
      cachedVersion = await getVersion();
      return cachedVersion;
    } catch {
      // Fallback below
    }
  }
  cachedVersion = FALLBACK_APP_VERSION;
  return cachedVersion;
}

function readWatcherMeta(): { watcherId: string; handle: string } {
  try {
    if (typeof localStorage === "undefined") return { watcherId: "", handle: "" };
    const raw = localStorage.getItem(WATCHER_IDENTITY_KEY);
    if (!raw) return { watcherId: "", handle: "" };
    const parsed = JSON.parse(raw) as { watcherId?: unknown; handle?: unknown };
    return {
      watcherId: typeof parsed?.watcherId === "string" ? parsed.watcherId.trim() : "",
      handle: typeof parsed?.handle === "string" ? parsed.handle.trim() : "",
    };
  } catch {
    return { watcherId: "", handle: "" };
  }
}

export function getAppDiagnosticContext(): Record<string, unknown> {
  const app = useAppStore.getState();
  const player = usePlayerStore.getState();
  const sync = useSyncStore.getState();
  const voice = useVoiceStore.getState();
  return {
    screen: app.screen,
    roomCode: app.roomCode || "",
    syncState: sync.status?.state || "",
    peerCount: sync.participants.length,
    movieLoaded: Boolean(player.loaded),
    paused: player.paused,
    positionSec: Math.round(player.positionSecs || 0),
    durationSec: Math.round(player.durationSecs || 0),
    voiceJoined: voice.joined,
    voiceMuted: voice.muted,
    viewport: typeof window !== "undefined" ? `${window.innerWidth}x${window.innerHeight}` : "",
    dpr: typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
  };
}

function shouldSendLocally(key: string): boolean {
  const now = Date.now();
  const last = recentFingerprints.get(key) ?? 0;
  if (now - last < LOCAL_DEDUP_MS) return false;
  recentFingerprints.set(key, now);
  if (recentFingerprints.size > 120) {
    for (const [k, ts] of recentFingerprints) {
      if (now - ts >= LOCAL_DEDUP_MS) recentFingerprints.delete(k);
    }
  }
  while (recentFingerprints.size > MAX_RECENT_FINGERPRINTS) {
    const oldest = recentFingerprints.keys().next().value;
    if (oldest === undefined) break;
    recentFingerprints.delete(oldest);
  }
  return true;
}

export function openBugReport(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_BUG_REPORT_EVENT));
}

export async function submitBetaReport(
  payload: BetaReportPayload,
): Promise<{ ok: boolean; id?: string; error?: string }> {
  try {
    const version = payload.appVersion || (await resolveAppVersion());
    const meta = readWatcherMeta();
    const base = resolveApiBaseUrl();
    const baseContext = payload.context ? { ...payload.context } : getAppDiagnosticContext();
    if (isDesktop() && baseContext.networkUsage === undefined) {
      try {
        const rawUsage = await Promise.race([
          fetchSessionNetworkUsage(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 350)),
        ]);
        const role =
          baseContext.voiceJoined && !baseContext.movieLoaded ? "voice_only" : "viewer";
        const report = buildNetworkUsageReport(rawUsage, {
          role,
          roomPeers: Number(baseContext.peerCount || 1),
        });
        if (report && report.totalBytes > 0) {
          baseContext.networkUsage = {
            streamTxBytes: report.streamTxBytes,
            streamRxBytes: report.streamRxBytes,
            voiceDirectBytes: report.voiceDirectBytes,
            voiceTurnBytes: report.voiceTurnBytes,
            totalBytes: report.totalBytes,
            durationSecs: report.durationSecs,
            avgKbps: report.avgKbps,
            est2hMovieBytes: report.est2hMovieBytes,
            usedTurn: report.usedTurn,
            role: report.role,
          };
        }
      } catch {
        // Never block bug reporting on telemetry lookup
      }
    }
    const res = await fetch(`${base}/beta/report`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Epilod-App": `EpilodParty/${version}`,
      },
      body: JSON.stringify({
        ...payload,
        appVersion: version,
        osLabel: payload.osLabel || (isDesktop() ? "Windows" : "Web"),
        watcherId: payload.watcherId || meta.watcherId,
        handle: payload.handle || meta.handle,
        context: baseContext,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; id?: string; error?: string };
    if (!res.ok) {
      return { ok: false, error: data.error || `HTTP ${res.status}` };
    }
    return { ok: true, id: data.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

function sendAutoError(
  kind: BetaIssueKind,
  category: BetaIssueCategory,
  title: string,
  stackTrace = "",
  extraContext: Record<string, unknown> = {},
): void {
  if (import.meta.env.DEV || !isDesktop()) return;
  const cleanTitle = title.trim().slice(0, 200);
  if (!cleanTitle) return;
  const dedupKey = `${kind}|${category}|${cleanTitle}`;
  if (!shouldSendLocally(dedupKey)) return;
  void submitBetaReport({
    kind,
    category,
    severity: kind === "visual_anomaly" ? "warn" : "error",
    title: cleanTitle,
    stackTrace: stackTrace.slice(0, 4000),
    breadcrumbs: getFrontendBreadcrumbs(),
    context: {
      ...getAppDiagnosticContext(),
      ...extraContext,
    },
  });
}

function runVisualAnomalyChecks(): void {
  if (typeof document === "undefined" || document.hidden || document.visibilityState !== "visible") {
    return;
  }
  const app = useAppStore.getState();
  if (app.screen !== "room") return;

  // Check horizontal overflow on the main transport bar
  const bar = document.querySelector("[data-transport-bar]");
  if (bar instanceof HTMLElement && bar.clientWidth > 0 && bar.scrollWidth > bar.clientWidth + 12) {
    sendAutoError(
      "visual_anomaly",
      "visual",
      `TransportBar horizontal overflow (${bar.scrollWidth}px > ${bar.clientWidth}px)`,
      "",
      { scrollWidth: bar.scrollWidth, clientWidth: bar.clientWidth },
    );
  }
}

export function startErrorCapture(): () => void {
  if (started || typeof window === "undefined") return () => {};
  started = true;

  const onError = (event: ErrorEvent) => {
    const msg = event.message || event.error?.message || "Uncaught window error";
    const stack =
      event.error instanceof Error && event.error.stack
        ? event.error.stack
        : event.filename
          ? `${event.filename}:${event.lineno}:${event.colno}`
          : "";
    recordFrontendBreadcrumb("ui.window_error", msg);
    sendAutoError("auto_error", "functional", msg, stack);
  };

  const onRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    const msg =
      reason instanceof Error
        ? reason.message || reason.name
        : typeof reason === "string"
          ? reason
          : "Unhandled promise rejection";
    const stack = reason instanceof Error && reason.stack ? reason.stack : "";
    recordFrontendBreadcrumb("ui.unhandled_rejection", msg);
    sendAutoError("auto_error", "functional", `Unhandled rejection: ${msg}`, stack);
  };

  const initApp = useAppStore.getState();
  recordFrontendBreadcrumb("app.start", `screen=${initApp.screen} room=${initApp.roomCode || "-"}`);

  let prevScreen = initApp.screen;
  let prevRoom = initApp.roomCode || "";
  const unsubApp = useAppStore.subscribe((st) => {
    if (st.screen !== prevScreen || (st.roomCode || "") !== prevRoom) {
      prevScreen = st.screen;
      prevRoom = st.roomCode || "";
      recordFrontendBreadcrumb("nav.screen", `screen=${prevScreen} room=${prevRoom || "-"}`);
    }
  });

  const initPlayer = usePlayerStore.getState();
  let prevLoaded = initPlayer.loaded;
  let prevPaused = initPlayer.paused;
  const unsubPlayer = usePlayerStore.subscribe((st) => {
    if (st.loaded !== prevLoaded) {
      prevLoaded = st.loaded;
      prevPaused = st.paused;
      recordFrontendBreadcrumb("player.loaded", `loaded=${st.loaded} paused=${st.paused}`);
    } else if (st.paused !== prevPaused) {
      prevPaused = st.paused;
      recordFrontendBreadcrumb("player.playback", st.paused ? "paused" : "playing");
    }
  });

  const initSync = useSyncStore.getState();
  let prevSyncState = initSync.status?.state || "";
  const unsubSync = useSyncStore.subscribe((st) => {
    const nextState = st.status?.state || "";
    if (nextState !== prevSyncState) {
      prevSyncState = nextState;
      recordFrontendBreadcrumb("sync.state", nextState || "unknown");
    }
  });

  const initVoice = useVoiceStore.getState();
  let prevVoiceJoined = initVoice.joined;
  const unsubVoice = useVoiceStore.subscribe((st) => {
    if (st.joined !== prevVoiceJoined) {
      prevVoiceJoined = st.joined;
      recordFrontendBreadcrumb("voice.membership", st.joined ? "joined" : "left");
    }
  });

  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  const timer = window.setInterval(runVisualAnomalyChecks, VISUAL_WATCH_INTERVAL_MS);

  return () => {
    started = false;
    unsubApp();
    unsubPlayer();
    unsubSync();
    unsubVoice();
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
    window.clearInterval(timer);
  };
}
