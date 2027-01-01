import {
  mpvSetAudioDelay,
  mpvSetLoop,
  mpvSetSpeed,
  mpvSetStreamShaders,
  mpvSetSubDelay,
} from "./mpv";

/**
 * Fix 12 / DEF-039: Reset transient per-video settings when switching to a different video file.
 * aspectMode is a global saved preference and is re-applied on file load instead of reset.
 */
export async function resetMpvPlaybackDefaults(
  _syncConnected?: boolean,
  mode: "new_session" | "epoch_reload" = "new_session",
): Promise<void> {
  if (mode === "epoch_reload") {
    return;
  }
  const tasks: Promise<unknown>[] = [
    mpvSetLoop(false),
    mpvSetSubDelay(0),
    mpvSetAudioDelay(0),
    mpvSetSpeed(1.0),
    mpvSetStreamShaders(false, false),
  ];
  await Promise.allSettled(tasks);
}
