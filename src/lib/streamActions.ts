import {
  streamExtractEmbeddedSubtitles,
  streamHostStart,
  streamProbeUpload,
} from "./mpv";
import { playSoundCue } from "./soundEffects";
import { syncShareSubtitle } from "./syncplay";
import { useAppStore } from "../store/useAppStore";
import { useNotificationStore } from "../store/useNotificationStore";
import { usePlayerStore } from "../store/usePlayerStore";
import {
  STREAM_QUALITY_PROFILES,
  useStreamStore,
  type StreamQualityPreset,
} from "../store/useStreamStore";

export async function startOrUpdateHostStream(
  preset: StreamQualityPreset,
  replace: boolean,
  subtitlesToastText: string,
): Promise<void> {
  const { selectedFilePath, selectedFileName, username } = useAppStore.getState();
  if (!selectedFilePath) return;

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
  } else {
    const profile = STREAM_QUALITY_PROFILES[preset];
    targetKbps = profile.targetKbps;
    maxHeight = profile.maxHeight;
  }

  const res = await streamHostStart({
    filePath: selectedFilePath,
    targetKbps,
    maxHeight,
    replace,
    startSecs: usePlayerStore.getState().positionSecs || 0,
  });

  if (!replace) {
    streamStore.setRole("host");
  }
  streamStore.setStreamRequestFrom(null);
  streamStore.setBitrateKbps(targetKbps);
  streamStore.setActiveStream({
    sessionId: res.sessionId,
    hostUsername: username,
    mode: res.mode,
    mediaName: selectedFileName || "Stream",
    durationSecs: res.durationSecs,
    segDurationMs: res.segDurationMs,
    bitrateKbps: targetKbps,
    hasHdr: res.hasHdr,
  });

  if (!replace) {
    playSoundCue("streamStarted");
    const hostFilePath = selectedFilePath;
    void streamExtractEmbeddedSubtitles(hostFilePath)
      .then(async (subs) => {
        let sharedCount = 0;
        for (const sub of subs) {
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
        if (sharedCount > 0) {
          useNotificationStore.getState().push("info", subtitlesToastText);
        }
      })
      .catch(() => undefined);
  }
}
