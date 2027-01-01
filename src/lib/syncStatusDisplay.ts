import type { SyncStatusPayload } from "./syncplay";
import { getLocale } from "../i18n";

export const SYNCPLAY_ENDPOINT = "syncplay.pl:8999";
export const CLOUD_ENDPOINT = "wss://epilod-sync.ahmednazief.workers.dev";
// Flip to CLOUD_ENDPOINT to make Epilod Cloud (Cloudflare) the default.
export const DEFAULT_ENDPOINT = CLOUD_ENDPOINT;
export const BACKUP_ENDPOINT = "syncplay.pl:8998";

export function isCloudEndpoint(endpoint: string): boolean {
  const low = endpoint.trim().toLowerCase();
  return low.startsWith("wss://") || low.startsWith("ws://");
}

function stripEndpointUrlToHost(raw: string): string {
  const withoutScheme = raw.trim().replace(/^(?:wss?|https?):\/\//i, "");
  const slashIdx = withoutScheme.search(/[/?#]/);
  return (slashIdx >= 0 ? withoutScheme.slice(0, slashIdx) : withoutScheme).trim();
}

export function formatServerDisplayName(endpoint: string): string {
  const trimmed = endpoint.trim();
  if (!trimmed) return "Epilod Cloud";
  const hostOnly = stripEndpointUrlToHost(trimmed);
  const lowHost = hostOnly.toLowerCase();
  const cloudHost = stripEndpointUrlToHost(CLOUD_ENDPOINT).toLowerCase();
  if (
    lowHost === cloudHost ||
    lowHost.startsWith("epilod-sync.") ||
    lowHost.endsWith(".epilod.app")
  ) {
    return "Epilod Cloud";
  }
  if (lowHost === SYNCPLAY_ENDPOINT.toLowerCase()) {
    return "Syncplay Public";
  }
  if (lowHost === BACKUP_ENDPOINT.toLowerCase()) {
    return "Syncplay Backup (:8998)";
  }
  return hostOnly || trimmed;
}

/**
 * Strips raw WebSocket/HTTP/deep-link URLs and noisy low-level socket error text
 * so raw links never flash in status banners or toasts during a disconnect.
 */
export function sanitizeSyncStatusMessage(raw: string | null | undefined): string {
  const cleaned = (raw ?? "")
    .replace(/(?:wss?|https?|epilod):\/\/[^\s<>")'\]]+/gi, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  const isAr = getLocale() === "ar";
  if (!cleaned) {
    return isAr
      ? "انقطع الاتصال — يرجى التحقق من الشبكة والمحاولة مرة أخرى."
      : "Connection interrupted — please check your network and retry.";
  }
  const low = cleaned.toLowerCase();
  if (
    low.includes("without closing handshake") ||
    low.includes("server closed connection") ||
    low.includes("connection reset") ||
    low.includes("broken pipe") ||
    low.includes("forcibly closed")
  ) {
    return isAr
      ? "انقطع الاتصال — جارٍ إعادة الاتصال بالغرفة."
      : "Connection interrupted — reconnecting to room.";
  }
  if (
    low.includes("failed to lookup address") ||
    low.includes("no such host") ||
    low.includes("dns error")
  ) {
    return isAr
      ? "تعذّر الوصول إلى الخادم — تحقق من اتصالك بالإنترنت."
      : "Unable to reach server — check your internet connection.";
  }
  return cleaned;
}

export interface SyncDisplaySummary {
  activeEndpoint: string;
  isBackupServer: boolean;
  badgeText: string;
  detailText: string | null;
}

/**
 * Fix 04: Derive the displayed server endpoint directly from live backend sync state
 * (rather than saved preference) and warn clearly when switched to backup 8998.
 */
export function describeSyncEndpoint(
  status: SyncStatusPayload,
  configuredEndpoint: string,
): SyncDisplaySummary {
  const activeEndpoint =
    status.state === "disconnected" ? configuredEndpoint : status.endpoint || configuredEndpoint;
  const isBackupServer =
    activeEndpoint.trim().toLowerCase() === BACKUP_ENDPOINT;
  const isCloud = isCloudEndpoint(activeEndpoint);
  const displayLabel = formatServerDisplayName(activeEndpoint);

  const isAr = getLocale() === "ar";
  if (status.state === "connected") {
    return {
      activeEndpoint,
      isBackupServer,
      badgeText: isBackupServer
        ? isAr
          ? `${activeEndpoint} (احتياطي)`
          : `${activeEndpoint} (Backup)`
        : displayLabel,
      detailText: isBackupServer
        ? isAr
          ? "متصل بالخادم الاحتياطي (:8998). يجب أن يستخدم الجميع نفس الخادم لرؤية هذه الغرفة."
          : "Connected to backup server (:8998). Peers must also use the backup server to see this room."
        : null,
    };
  }
  if (status.state === "connecting") {
    return {
      activeEndpoint,
      isBackupServer,
      badgeText: isAr ? `جارٍ الاتصال بـ ${displayLabel}…` : `Connecting to ${displayLabel}…`,
      detailText: null,
    };
  }
  if (status.state === "reconnecting") {
    return {
      activeEndpoint,
      isBackupServer,
      badgeText: isAr
        ? `إعادة الاتصال (${displayLabel}) خلال ${status.retryInSecs}ث`
        : `Reconnecting (${displayLabel}) in ${status.retryInSecs}s`,
      detailText: status.suggestBackup
        ? isCloud
          ? isAr
            ? "Epilod Cloud مشغول مؤقتاً — جارٍ إعادة المحاولة تلقائياً."
            : "Epilod Cloud is temporarily busy — retrying automatically."
          : isAr
            ? "تعذّر الوصول إلى الخادم الرئيسي — يمكنك تجربة نقل الغرفة إلى الخادم الاحتياطي (:8998)."
            : "Primary server unreachable — you can try switching everyone in your room to the backup server (:8998)."
        : null,
    };
  }
  if (status.state === "error") {
    return {
      activeEndpoint,
      isBackupServer,
      badgeText: isAr
        ? `فشل الاتصال (${displayLabel})`
        : `Connection failed (${displayLabel})`,
      detailText: sanitizeSyncStatusMessage(status.message),
    };
  }
  return {
    activeEndpoint,
    isBackupServer,
    badgeText: isAr ? "غير متصل" : "Disconnected",
    detailText: null,
  };
}
