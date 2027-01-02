import { formatUserError } from "./errors";
import {
  mpvRemoveSubtitle,
  mpvSetSubDelay,
  mpvSetSubStyle,
  safeMpvCall,
} from "./mpv";
import { buildMediaFileKey } from "./resume";
import { savePerFileSubtitlePref } from "./subtitlePrefs";
import { applySharedSubtitle, syncPushSubDelay } from "./syncplay";
import { playSoundCue } from "./soundEffects";
import { getLocale, t as tr } from "../i18n";
import { formatPlural } from "../i18n/plural";
import { useAppStore } from "../store/useAppStore";
import { useNotificationStore } from "../store/useNotificationStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { buildSubStyleParams, useSubtitleStore } from "../store/useSubtitleStore";

export const SHARED_SUB_BATCH_TAG = "shared-sub-batch";
export const SHARED_SUB_BURST_WINDOW_MS = 4500;

export interface SharedSubtitleBurstState {
  sender: string;
  count: number;
  lastAtMs: number;
  firstId: string;
}

export interface SharedSubtitleToastPlan {
  nextState: SharedSubtitleBurstState;
  tag: string;
  message: string;
  actionKind: "apply" | "choose";
  actionLabel: string;
  subtitleId?: string;
  ttlMs: number;
}

/**
 * Coalesces rapid bursts of shared subtitles from the same sender into a single
 * in-place notification with a "Choose" button so the toast strip never floods
 * or jumps while a viewer picks a track.
 */
export function planSharedSubtitleToast(
  prev: SharedSubtitleBurstState | null,
  incoming: { id: string; sender: string; fileName: string },
  nowMs: number,
  isAr: boolean,
): SharedSubtitleToastPlan {
  const sameSender =
    prev !== null &&
    prev.sender.trim().toLowerCase() === incoming.sender.trim().toLowerCase();
  const withinWindow = prev !== null && nowMs - prev.lastAtMs <= SHARED_SUB_BURST_WINDOW_MS;

  if (prev && sameSender && withinWindow) {
    const count = prev.count + 1;
    const message = isAr
      ? `شارك ${incoming.sender} ${formatPlural("ar", count, {
          one: "ترجمة واحدة",
          two: "ترجمتين",
          few: "{count} ترجمات",
          many: "{count} ترجمة",
          other: "{count} ترجمة",
        })}`
      : `${incoming.sender} shared ${count} subtitles`;
    return {
      nextState: {
        sender: incoming.sender,
        count,
        lastAtMs: nowMs,
        firstId: prev.firstId,
      },
      tag: SHARED_SUB_BATCH_TAG,
      message,
      actionKind: "choose",
      actionLabel: isAr ? "اختيار" : "Choose",
      ttlMs: 12000,
    };
  }

  return {
    nextState: {
      sender: incoming.sender,
      count: 1,
      lastAtMs: nowMs,
      firstId: incoming.id,
    },
    tag: SHARED_SUB_BATCH_TAG,
    message: isAr
      ? `شارك ${incoming.sender} "${incoming.fileName}"`
      : `${incoming.sender} shared "${incoming.fileName}"`,
    actionKind: "apply",
    actionLabel: isAr ? "تطبيق" : "Apply",
    subtitleId: incoming.id,
    ttlMs: 10000,
  };
}

/**
 * Applies a room-shared subtitle stored in RAM by persisting it to the auto-pruned
 * shared subtitle cache and loading it into mpv.
 */
export async function applySharedRoomSubtitle(id: string): Promise<boolean> {
  const pushNote = useNotificationStore.getState().push;
  const playerNow = usePlayerStore.getState();
  const isAr = getLocale() === "ar";
  if (!playerNow.loaded) {
    pushNote(
      "info",
      isAr
        ? "افتح فيديو قبل تطبيق ترجمة مشتركة."
        : "Open a video before applying a shared subtitle.",
    );
    return false;
  }

  const subStore = useSubtitleStore.getState();
  const item = subStore.sharedSubtitles.find((s) => s.id === id);
  if (!item) {
    return false;
  }

  const fixRtl =
    typeof localStorage !== "undefined"
      ? localStorage.getItem("ep.fixArabicPunctuation") !== "false"
      : true;

  try {
    const activeSub = playerNow.tracks.find((t) => t.type === "sub" && t.selected);
    const savedPath = await applySharedSubtitle({
      id: item.id,
      fileName: item.fileName,
      ext: item.ext,
      content: item.content,
      fixRtl,
    });
    if (activeSub?.external) {
      await mpvRemoveSubtitle(activeSub.id).catch(() => undefined);
    }
    await mpvSetSubDelay(0);
    subStore.setDelaySecs(0);
    subStore.setLoadedTrack(savedPath, savedPath);
    subStore.markSharedSubtitleApplied(id);
    safeMpvCall(
      mpvSetSubStyle(buildSubStyleParams(useSubtitleStore.getState(), { visible: true })),
      "applySharedRoomSubtitle:mpvSetSubStyle",
    );

    const appNow = useAppStore.getState();
    const durNow = usePlayerStore.getState().durationSecs;
    savePerFileSubtitlePref(buildMediaFileKey(appNow.selectedFileName, durNow), {
      delaySecs: 0,
      subtitleFile: item.fileName,
      trackLang: item.lang ?? null,
    });

    const langClean = item.lang?.trim().toUpperCase();
    const langTag = langClean ? `${langClean} ` : "";
    pushNote(
      "success",
      isAr
        ? `تم تطبيق الترجمة${langClean ? ` (${langClean})` : ""}`
        : `${langTag}subtitle applied`.trim(),
    );
    return true;
  } catch (err) {
    pushNote(
      "error",
      formatUserError(
        err,
        isAr ? "تعذر تطبيق الترجمة المشتركة." : "Failed applying shared subtitle.",
      ),
    );
    return false;
  }
}

export function formatSubDelayTag(delaySecs: number): string {
  const rounded = Math.round(delaySecs * 100) / 100;
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${rounded.toFixed(Math.abs(rounded % 1) < 0.05 ? 1 : 2)}s`;
}

export async function pushSubtitleDelayToRoom(
  delaySecs: number,
  fromMagicSync = false,
): Promise<boolean> {
  const pushNote = useNotificationStore.getState().push;
  const appNow = useAppStore.getState();
  if (!appNow.roomCode) {
    pushNote("info", tr("sub.joinRoomFirst"));
    return false;
  }
  const durNow = usePlayerStore.getState().durationSecs;
  const fileKey = buildMediaFileKey(appNow.selectedFileName, durNow) ?? "";
  const rawSubPath = useSubtitleStore.getState().originalFilePath || useSubtitleStore.getState().loadedFilePath || "";
  const subFileName = rawSubPath.split(/[/\\]/).pop() || "";
  try {
    await syncPushSubDelay({
      delaySecs,
      fileKey,
      subFileName,
      fromMagicSync,
    });
    const p = usePlayerStore.getState();
    playSoundCue("subSyncPushed", { moviePlaying: p.loaded && !p.paused });
    pushNote("success", tr("sub.sharedTimingToast", { delay: formatSubDelayTag(delaySecs) }));
    return true;
  } catch (err) {
    pushNote(
      "error",
      formatUserError(
        err,
        getLocale() === "ar"
          ? "تعذر مشاركة توقيت الترجمة."
          : "Could not share subtitle timing.",
      ),
    );
    return false;
  }
}

export async function applyRoomSubtitleDelay(delaySecs: number): Promise<boolean> {
  const pushNote = useNotificationStore.getState().push;
  const playerNow = usePlayerStore.getState();
  if (!playerNow.loaded) {
    pushNote("info", tr("sub.openVideoFirst"));
    return false;
  }
  const clean = Math.max(-30, Math.min(30, Math.round(delaySecs * 100) / 100));
  try {
    await mpvSetSubDelay(clean);
    useSubtitleStore.getState().setDelaySecs(clean);
    const appNow = useAppStore.getState();
    savePerFileSubtitlePref(buildMediaFileKey(appNow.selectedFileName, playerNow.durationSecs), {
      delaySecs: clean,
    });
    playSoundCue("resyncSnap", { moviePlaying: playerNow.loaded && !playerNow.paused });
    pushNote("success", tr("sub.appliedTimingToast", { delay: formatSubDelayTag(clean) }));
    return true;
  } catch (err) {
    pushNote(
      "error",
      formatUserError(
        err,
        getLocale() === "ar"
          ? "تعذر تطبيق توقيت الترجمة."
          : "Failed applying subtitle timing.",
      ),
    );
    return false;
  }
}
