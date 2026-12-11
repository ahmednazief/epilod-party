export function clampSeekTarget(targetSecs: number, durationSecs: number): number {
  if (!Number.isFinite(targetSecs)) {
    return 0;
  }
  const ceiling = durationSecs > 0 && Number.isFinite(durationSecs) ? durationSecs : Number.POSITIVE_INFINITY;
  return Math.max(0, Math.min(ceiling, targetSecs));
}

/**
 * Fix 21: Rapid keyboard seek accumulator that adds deltas against any in-flight target
 * inside a short coalescing window rather than re-reading stale mpv position ticks.
 */
export class SeekAccumulator {
  private pendingTargetSecs: number | null = null;
  private lastDeltaAtMs = 0;
  private readonly windowMs: number;

  constructor(windowMs = 450) {
    this.windowMs = windowMs;
  }

  step(deltaSecs: number, reportedPosSecs: number, durationSecs: number, nowMs = Date.now()): number {
    const base =
      this.pendingTargetSecs !== null && nowMs - this.lastDeltaAtMs <= this.windowMs
        ? this.pendingTargetSecs
        : reportedPosSecs;

    const clamped = clampSeekTarget(base + deltaSecs, durationSecs);
    this.pendingTargetSecs = clamped;
    this.lastDeltaAtMs = nowMs;
    return clamped;
  }

  currentTarget(nowMs = Date.now()): number | null {
    if (this.pendingTargetSecs !== null && nowMs - this.lastDeltaAtMs <= this.windowMs) {
      return this.pendingTargetSecs;
    }
    return null;
  }

  clear(): void {
    this.pendingTargetSecs = null;
    this.lastDeltaAtMs = 0;
  }
}

let issuedClientSeekSeq = 0;
let acceptedClientSeekSeq = 0;

export function nextClientSeekSeq(): number {
  issuedClientSeekSeq += 1;
  return issuedClientSeekSeq;
}

/** Confirms that Rust accepted `seq` (called only after `mpv_seek` resolves). */
export function confirmClientSeekSeq(seq: number): void {
  if (typeof seq === "number" && Number.isFinite(seq) && seq > acceptedClientSeekSeq) {
    acceptedClientSeekSeq = seq;
  }
}

export function getAcceptedClientSeekSeq(): number {
  return acceptedClientSeekSeq;
}

export function resetClientSeekSeqForTest(): void {
  issuedClientSeekSeq = 0;
  acceptedClientSeekSeq = 0;
}

/** Rejects stale in-flight `mpv://time` events emitted before Rust observed our latest accepted seek. */
export function shouldAcceptMpvTimeEvent(
  eventSeekSeq: number | undefined,
  latestSeekSeq = acceptedClientSeekSeq,
): boolean {
  if (typeof eventSeekSeq !== "number" || !Number.isFinite(eventSeekSeq)) {
    return true;
  }
  return eventSeekSeq >= latestSeekSeq;
}

/** Rejects stale `mpv://file-loaded`, `mpv://duration`, `mpv://time`, `mpv://paused`, `mpv://tracks`, `mpv://chapters`, `mpv://ended`, and `mpv://error` events. */
export function shouldAcceptMpvLoadEvent(
  eventLoadGen: number | undefined,
  activeLoadGen: number,
): boolean {
  if (
    typeof eventLoadGen !== "number" ||
    !Number.isFinite(eventLoadGen) ||
    !Number.isInteger(eventLoadGen)
  ) {
    return activeLoadGen <= 0;
  }
  return eventLoadGen >= activeLoadGen;
}

export type MpvLoadLifecycleEventKind = "file-loaded" | "error" | "ended-error" | "other";

/**
 * Pure state guard for WatchRoom media load lifecycle:
 * - Tracks `mediaOpen` so `handleCloseMedia()` immediately clears loading state and rejects stale completions.
 * - Tracks `lastErrorFrontendGen` / `lastErrorBackendGen` so an early `mpv://error` arriving before
 *   `mpvLoad()` resolves is never overwritten, without allowing untrusted future `loadGen` values to poison later loads.
 */
export function createMpvLoadLifecycleGuard() {
  let frontendGen = 0;
  let activeBackendGen = 0;
  let minAcceptableBackendGen = 0;
  let lastErrorBackendGen = 0;
  let lastErrorFrontendGen = 0;
  const knownBackendByFrontend = new Map<number, number>();
  let mediaOpen = false;
  let loading = false;
  let playerError: string | null = null;

  return {
    beginLoad(): number {
      frontendGen += 1;
      mediaOpen = true;
      loading = true;
      playerError = null;
      // Immediately reject delayed events (e.g. errors) from any previous backend generation
      // while allowing early events from the newly requested load (which is >= activeBackendGen + 1).
      minAcceptableBackendGen = activeBackendGen + 1;
      return frontendGen;
    },
    noteBackendLoadGen(
      gen: number,
      backendLoadGen: number,
    ): { active: boolean; alreadyErrored: boolean } {
      knownBackendByFrontend.set(gen, backendLoadGen);
      if (knownBackendByFrontend.size > 64) {
        const oldest = knownBackendByFrontend.keys().next().value;
        if (oldest !== undefined) knownBackendByFrontend.delete(oldest);
      }
      if (backendLoadGen > activeBackendGen) {
        activeBackendGen = backendLoadGen;
      }
      if (gen < frontendGen) {
        // Superseded attempt B resolved with `backendLoadGen`: reject all events <= `backendLoadGen`
        // so B's delayed file-loaded/error events cannot mutate the newer attempt C.
        minAcceptableBackendGen = Math.max(minAcceptableBackendGen, backendLoadGen + 1);
      } else {
        minAcceptableBackendGen = Math.max(minAcceptableBackendGen, backendLoadGen);
      }
      return {
        active: mediaOpen && gen === frontendGen,
        alreadyErrored:
          lastErrorFrontendGen >= gen ||
          (backendLoadGen > 0 && lastErrorBackendGen === backendLoadGen),
      };
    },
    failPreDispatchLoad(gen: number, errorMessage?: string): boolean {
      if (gen !== frontendGen) {
        return false;
      }
      mediaOpen = false;
      loading = false;
      playerError = errorMessage ?? "Failed opening video file.";
      return true;
    },
    closeMedia(): number {
      frontendGen += 1;
      mediaOpen = false;
      loading = false;
      playerError = null;
      minAcceptableBackendGen = activeBackendGen + 1;
      return frontendGen;
    },
    acceptEvent(
      kind: MpvLoadLifecycleEventKind,
      eventLoadGen?: number,
      errorMessage?: string,
      eventFrontendGen?: number,
      source?: string,
    ): boolean {
      if (frontendGen > 0) {
        if (
          typeof eventFrontendGen !== "number" ||
          !Number.isFinite(eventFrontendGen) ||
          !Number.isInteger(eventFrontendGen) ||
          eventFrontendGen !== frontendGen
        ) {
          return false;
        }
      }
      if (!mediaOpen || !shouldAcceptMpvLoadEvent(eventLoadGen, minAcceptableBackendGen)) {
        return false;
      }
      // Reject events whose `loadGen` conflicts with the known backend mapping for this `frontendGen`.
      // If `mpv://file-loaded` (or another event) arrives before `mpvLoad()` resolves in JS,
      // `eventFrontendGen === frontendGen` already proves it belongs to this load even when
      // Rust's process-wide `load_gen` is > `activeBackendGen + frontendGen` (e.g. after room rejoin).
      if (typeof eventLoadGen === "number") {
        const mappedBackend = knownBackendByFrontend.get(frontendGen);
        if (mappedBackend !== undefined && eventLoadGen !== mappedBackend) {
          return false;
        }
        if (mappedBackend === undefined && frontendGen > 0 && eventLoadGen > 0) {
          knownBackendByFrontend.set(frontendGen, eventLoadGen);
          if (eventLoadGen > activeBackendGen) {
            activeBackendGen = eventLoadGen;
          }
          minAcceptableBackendGen = Math.max(minAcceptableBackendGen, eventLoadGen);
        }
      }
      // Explicit sync pause updates (`source === "sync"`) are tagged by `MpvController::apply_sync_pause_for_identity`
      // with current `loadGen` + `frontendGen`; untagged local-mpv events without valid generations
      // are rejected above whenever `frontendGen > 0`.
      void source;
      if (kind === "file-loaded") {
        loading = false;
        playerError = null;
      } else if (kind === "error" || kind === "ended-error") {
        loading = false;
        lastErrorFrontendGen = Math.max(lastErrorFrontendGen, frontendGen);
        if (typeof eventLoadGen === "number" && Number.isFinite(eventLoadGen)) {
          lastErrorBackendGen = Math.max(lastErrorBackendGen, eventLoadGen);
        }
        playerError = errorMessage ?? "Playback error";
      }
      return true;
    },
    getState() {
      return {
        frontendGen,
        activeBackendGen,
        minAcceptableBackendGen,
        lastErrorBackendGen,
        mediaOpen,
        loading,
        playerError,
      };
    },
  };
}

const sharedRelativeSeekAcc = new SeekAccumulator(450);

export function stepSharedRelativeSeek(
  deltaSecs: number,
  reportedPosSecs: number,
  durationSecs: number,
  nowMs = Date.now(),
): number {
  return sharedRelativeSeekAcc.step(deltaSecs, reportedPosSecs, durationSecs, nowMs);
}

export function resetSharedRelativeSeek(): void {
  sharedRelativeSeekAcc.clear();
}
