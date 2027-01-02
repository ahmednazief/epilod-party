import {
  streamExtractEmbeddedSubtitles,
  streamHostStart,
  streamProbeUpload,
  streamSetAllowViewerQuality,
  type ExtractedSubtitleDto,
} from "./mpv";
import { playSoundCue } from "./soundEffects";
import { resolveEffectiveUsername } from "./syncController";
import { syncShareSubtitle } from "./syncplay";
import { useAppStore } from "../store/useAppStore";
import { useNotificationStore } from "../store/useNotificationStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useSyncStore } from "../store/useSyncStore";
import {
  STREAM_QUALITY_PROFILES,
  useStreamStore,
  type StreamQualityPreset,
} from "../store/useStreamStore";

let hostStreamActionInFlight = false;

/**
 * Shares extracted embedded subtitles in reverse priority order so that after
 * viewer-side prepending in `useSubtitleStore.addSharedSubtitle`, Arabic and
 * English tracks appear at the top of "Shared in Room".
 */
export async function shareExtractedStreamSubtitles(
  subs: ExtractedSubtitleDto[],
  isStillActive?: () => boolean,
): Promise<number> {
  let sharedCount = 0;
  for (const sub of [...subs].reverse()) {
    if (isStillActive && !isStillActive()) return sharedCount;
    try {
      await syncShareSubtitle({
        path: sub.path,
        displayName: sub.title || sub.fileName,
        lang: sub.lang ?? null,
      });
      sharedCount += 1;
    } catch {
      // Decoupled subtitle sharing never disrupts active stream.
    }
  }
  return sharedCount;
}

export async function startOrUpdateHostStream(
  preset: StreamQualityPreset,
  replace: boolean,
  subtitlesToastText: string,
): Promise<void> {
  if (hostStreamActionInFlight) return;
  const { selectedFilePath, selectedFileName, roomCode, username } = useAppStore.getState();
  if (!selectedFilePath) return;

  hostStreamActionInFlight = true;
  try {
    const startFilePath = selectedFilePath;
    const startRoomCode = roomCode;
    const streamStore = useStreamStore.getState();
    let targetKbps = STREAM_QUALITY_PROFILES.medium.targetKbps;
    let maxHeight = STREAM_QUALITY_PROFILES.medium.maxHeight;
    if (preset === "auto") {
      try {
        const probe = await streamProbeUpload(streamStore.dataSaver);
        targetKbps = probe.recommendedKbps;
        maxHeight = probe.recommendedHeight;
      } catch {
        targetKbps = streamStore.dataSaver ? 280 : 420;
        maxHeight = streamStore.dataSaver ? 360 : 480;
      }
      const afterProbe = useAppStore.getState();
      if (
        afterProbe.selectedFilePath !== startFilePath ||
        afterProbe.roomCode !== startRoomCode
      ) {
        return;
      }
    } else {
      const profile = STREAM_QUALITY_PROFILES[preset];
      targetKbps = profile.targetKbps;
      maxHeight = profile.maxHeight;
    }

    void streamSetAllowViewerQuality(streamStore.allowViewerQualityControl).catch(() => undefined);
    const res = await streamHostStart({
      filePath: startFilePath,
      targetKbps,
      maxHeight,
      replace,
      startSecs: usePlayerStore.getState().positionSecs || 0,
    });

    if (!replace) {
      streamStore.setRole("host");
    }
    const hostUsername = resolveEffectiveUsername(useSyncStore.getState().status, username);
    streamStore.setStreamRequestFrom(null);
    streamStore.setBitrateKbps(targetKbps);
    streamStore.setActiveStream({
      sessionId: res.sessionId,
      hostUsername,
      mode: res.mode,
      mediaName: selectedFileName || "Stream",
      durationSecs: res.durationSecs,
      segDurationMs: res.segDurationMs,
      bitrateKbps: targetKbps,
      hasHdr: res.hasHdr,
    });

    if (!replace) {
      playSoundCue("streamStarted");
      const hostFilePath = startFilePath;
      const sessionId = res.sessionId;
      void streamExtractEmbeddedSubtitles(hostFilePath)
        .then(async (subs) => {
          const isStillActive = () => {
            const st = useStreamStore.getState();
            return (
              st.role === "host" &&
              st.activeStream?.sessionId === sessionId &&
              useAppStore.getState().selectedFilePath === hostFilePath
            );
          };
          if (!isStillActive()) return;
          const sharedCount = await shareExtractedStreamSubtitles(subs, isStillActive);
          if (sharedCount > 0 && isStillActive()) {
            useNotificationStore.getState().push("info", subtitlesToastText);
          }
        })
        .catch(() => undefined);
    }
  } finally {
    hostStreamActionInFlight = false;
  }
}
