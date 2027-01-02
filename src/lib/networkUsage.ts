import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { FALLBACK_APP_VERSION } from "./appVersion";
import { isDesktop } from "./bridge";
import { CLOUD_ENDPOINT } from "./syncStatusDisplay";
import { isTelemetryEnabled } from "./telemetry";

const WATCHER_IDENTITY_KEY = "ep.watcherIdentity.v1";
const MIN_REPORT_BYTES = 16_384;
const MIN_REPORT_DURATION_SECS = 5;

export interface RawNetworkUsageSnapshot {
  streamTxBytes: number;
  streamRxBytes: number;
  streamTxPackets: number;
  streamRxPackets: number;
  voiceDirectTxBytes: number;
  voiceDirectRxBytes: number;
  voiceTurnTxBytes: number;
  voiceTurnRxBytes: number;
  elapsedSecs: number;
}

export interface NetworkUsageMeta {
  role: "host" | "viewer" | "voice_only" | "solo";
  roomPeers?: number;
  streamMode?: string;
  encoder?: string;
  codec?: string;
}

export interface NetworkUsageReport {
  streamTxBytes: number;
  streamRxBytes: number;
  voiceDirectTxBytes: number;
  voiceDirectRxBytes: number;
  voiceTurnTxBytes: number;
  voiceTurnRxBytes: number;
  streamBytes: number;
  voiceDirectBytes: number;
  voiceTurnBytes: number;
  totalBytes: number;
  durationSecs: number;
  avgKbps: number;
  est2hMovieBytes: number;
  usedTurn: boolean;
  role: "host" | "viewer" | "voice_only" | "solo";
  roomPeers: number;
  streamMode: string;
  encoder: string;
  codec: string;
}

function resolveTelemetryBaseUrl(): string {
  return CLOUD_ENDPOINT.replace(/^wss:/i, "https:").replace(/^ws:/i, "http:").replace(/\/+$/, "");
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

async function resolveAppVersion(): Promise<string> {
  if (isDesktop()) {
    try {
      const v = await getVersion();
      if (v && v.trim()) return v.trim();
    } catch {
      // fallback below
    }
  }
  return FALLBACK_APP_VERSION;
}

function safeCount(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n);
}

export function buildNetworkUsageReport(
  raw: Partial<RawNetworkUsageSnapshot> | null | undefined,
  meta: NetworkUsageMeta,
): NetworkUsageReport | null {
  if (!raw) return null;
  const streamTxBytes = safeCount(raw.streamTxBytes);
  const streamRxBytes = safeCount(raw.streamRxBytes);
  const voiceDirectTxBytes = safeCount(raw.voiceDirectTxBytes);
  const voiceDirectRxBytes = safeCount(raw.voiceDirectRxBytes);
  const voiceTurnTxBytes = safeCount(raw.voiceTurnTxBytes);
  const voiceTurnRxBytes = safeCount(raw.voiceTurnRxBytes);
  const durationSecs = safeCount(raw.elapsedSecs);

  const streamBytes = streamTxBytes + streamRxBytes;
  const voiceDirectBytes = voiceDirectTxBytes + voiceDirectRxBytes;
  const voiceTurnBytes = voiceTurnTxBytes + voiceTurnRxBytes;
  const totalBytes = streamBytes + voiceDirectBytes + voiceTurnBytes;
  const avgKbps = durationSecs > 0 ? Math.round((totalBytes * 8) / durationSecs / 1000) : 0;
  const est2hMovieBytes = durationSecs > 0 ? Math.round((totalBytes / durationSecs) * 7200) : 0;
  const usedTurn = voiceTurnBytes > 0;
  const roomPeers = Math.max(1, Math.min(64, Math.round(meta.roomPeers || 1)));

  return {
    streamTxBytes,
    streamRxBytes,
    voiceDirectTxBytes,
    voiceDirectRxBytes,
    voiceTurnTxBytes,
    voiceTurnRxBytes,
    streamBytes,
    voiceDirectBytes,
    voiceTurnBytes,
    totalBytes,
    durationSecs,
    avgKbps,
    est2hMovieBytes,
    usedTurn,
    role: meta.role,
    roomPeers,
    streamMode: (meta.streamMode || "").slice(0, 32),
    encoder: (meta.encoder || "").slice(0, 32),
    codec: (meta.codec || "").slice(0, 24),
  };
}

export function formatBytes(bytes: number): string {
  const b = Math.max(0, Number(bytes) || 0);
  if (b >= 1024 * 1024 * 1024) return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${Math.round(b)} B`;
}

export function formatDurationShort(secs: number): string {
  const s = Math.max(0, Math.round(Number(secs) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

export async function fetchSessionNetworkUsage(): Promise<RawNetworkUsageSnapshot | null> {
  if (!isDesktop()) return null;
  try {
    return await invoke<RawNetworkUsageSnapshot>("get_session_network_usage");
  } catch {
    return null;
  }
}

export async function resetSessionNetworkUsage(): Promise<void> {
  if (!isDesktop()) return;
  try {
    await invoke("reset_session_network_usage");
  } catch {
    // Silent failure: telemetry must never impact user experience
  }
}

export async function reportSessionNetworkUsage(
  meta: NetworkUsageMeta,
  keepalive = false,
): Promise<boolean> {
  if (!isDesktop() || !isTelemetryEnabled()) return false;
  try {
    const raw = await fetchSessionNetworkUsage();
    const report = buildNetworkUsageReport(raw, meta);
    if (!report || report.totalBytes < MIN_REPORT_BYTES || report.durationSecs < MIN_REPORT_DURATION_SECS) {
      return false;
    }
    const [appVersion] = await Promise.all([resolveAppVersion()]);
    const identity = readWatcherMeta();
    const baseUrl = resolveTelemetryBaseUrl();
    const res = await fetch(`${baseUrl}/telemetry/network-session`, {
      method: "POST",
      keepalive,
      headers: {
        "Content-Type": "application/json",
        "X-Epilod-App": `EpilodParty/${appVersion}`,
      },
      body: JSON.stringify({
        watcherId: identity.watcherId,
        handle: identity.handle,
        appVersion,
        ...report,
      }),
      signal: keepalive || typeof AbortSignal.timeout !== "function" ? undefined : AbortSignal.timeout(5000),
    });
    if (res.ok) {
      await resetSessionNetworkUsage();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
