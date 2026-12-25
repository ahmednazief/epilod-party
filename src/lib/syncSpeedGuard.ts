/**
 * Fix 09: Prevent playback speed drift across synced peers (preserving calibrated FPS scale).
 */
export function canChangePlaybackSpeed(
  syncConnected: boolean,
  speed: number,
  targetSpeed = 1.0,
  catchUpSpeedOverride?: number,
): boolean {
  if (!syncConnected) {
    return true;
  }
  if (
    typeof catchUpSpeedOverride === "number" &&
    Number.isFinite(catchUpSpeedOverride) &&
    catchUpSpeedOverride >= 1.0 &&
    catchUpSpeedOverride <= 1.08 &&
    Math.abs(speed - catchUpSpeedOverride) < 0.001
  ) {
    return true;
  }
  const safeTarget = Number.isFinite(targetSpeed) && targetSpeed > 0 ? targetSpeed : 1.0;
  return Math.abs(speed - safeTarget) < 0.001;
}

export function getLockedPlaybackSpeed(
  syncConnected: boolean,
  desiredSpeed: number,
  targetSpeed = 1.0,
  catchUpSpeedOverride?: number,
): number {
  if (
    syncConnected &&
    typeof catchUpSpeedOverride === "number" &&
    Number.isFinite(catchUpSpeedOverride) &&
    catchUpSpeedOverride >= 1.0 &&
    catchUpSpeedOverride <= 1.08
  ) {
    return catchUpSpeedOverride;
  }
  const safeTarget = Number.isFinite(targetSpeed) && targetSpeed > 0 ? targetSpeed : 1.0;
  return syncConnected ? safeTarget : desiredSpeed;
}

export function shouldResetSpeedForSync(
  syncConnected: boolean,
  currentSpeed: number,
  targetSpeed = 1.0,
  catchUpSpeedOverride?: number,
): boolean {
  if (
    syncConnected &&
    typeof catchUpSpeedOverride === "number" &&
    Number.isFinite(catchUpSpeedOverride) &&
    catchUpSpeedOverride >= 1.0 &&
    catchUpSpeedOverride <= 1.08 &&
    Math.abs(currentSpeed - catchUpSpeedOverride) < 0.001
  ) {
    return false;
  }
  const safeTarget = Number.isFinite(targetSpeed) && targetSpeed > 0 ? targetSpeed : 1.0;
  return syncConnected && Math.abs(currentSpeed - safeTarget) >= 0.001;
}
