export interface TransientPlaybackStoreTargets<TAspect extends string = "auto" | "16:9" | "4:3" | "21:9" | "fill"> {
  setSpeed: (speed: number) => void;
  setLooping: (looping: boolean) => void;
  setAspectMode?: (aspect: TAspect) => void;
  setAudioDelaySecs: (delaySecs: number) => void;
  setSubDelaySecs: (delaySecs: number) => void;
}

/**
 * PB-001 / DEF-039: Reset transient per-video UI store state when switching to a different video file
 * so stale loop/speed/delay values do not bleed onto the next movie or episode.
 * aspectMode is a global saved user preference (ep.player.aspectMode) and is preserved.
 */
export function resetTransientStorePlaybackDefaults<TAspect extends string>(
  targets: TransientPlaybackStoreTargets<TAspect>,
): void {
  targets.setSpeed(1.0);
  targets.setLooping(false);
  targets.setAudioDelaySecs(0);
  targets.setSubDelaySecs(0);
}
