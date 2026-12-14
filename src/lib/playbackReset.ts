import {
  mpvSetAudioDelay,
  mpvSetLoop,
  mpvSetSpeed,
  mpvSetSubDelay,
} from "./mpv";

/**
 * Fix 12 / DEF-039: Reset transient per-video settings when switching to a different video file.
 * aspectMode is a global saved preference and is re-applied on file load instead of reset.
 */
export async function resetMpvPlaybackDefaults(_syncConnected?: boolean): Promise<void> {
  const tasks: Promise<void>[] = [
    mpvSetLoop(false),
    mpvSetSubDelay(0),
    mpvSetAudioDelay(0),
    mpvSetSpeed(1.0),
  ];
  await Promise.allSettled(tasks);
}
