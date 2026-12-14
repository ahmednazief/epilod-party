export interface UserdataSyncCoordinatorOptions {
  writeDomains: () => Promise<boolean>;
  debounceMs?: number;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
  onBeforeSchedule?: () => void;
}

export interface UserdataSyncCoordinator {
  hasPendingState: () => boolean;
  schedule: () => void;
  flush: () => Promise<boolean>;
  forceSyncNow: () => Promise<boolean>;
}

/**
 * Single-flight, generation-tracked persistence coordinator.
 * Ensures in-flight writes are always reported as pending, failed writes remain
 * retryable, and mutations arriving during an active write pass trigger a follow-up pass.
 */
export function createUserdataSyncCoordinator(
  options: UserdataSyncCoordinatorOptions,
): UserdataSyncCoordinator {
  const debounceMs = options.debounceMs ?? 1200;
  const setTimer = options.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimeoutFn ?? ((id) => clearTimeout(id));

  let syncTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingGeneration = 0;
  let syncedGeneration = 0;
  let inFlightFlush: Promise<boolean> | null = null;

  const hasPendingState = (): boolean =>
    syncTimer !== null || inFlightFlush !== null || pendingGeneration > syncedGeneration;

  const runFlushLoop = (): Promise<boolean> => {
    if (inFlightFlush !== null) {
      return inFlightFlush;
    }
    inFlightFlush = (async () => {
      try {
        while (pendingGeneration > syncedGeneration) {
          if (syncTimer !== null) {
            clearTimer(syncTimer);
            syncTimer = null;
          }
          const targetGeneration = pendingGeneration;
          let ok = false;
          try {
            ok = await options.writeDomains();
          } catch {
            ok = false;
          }
          if (!ok) {
            // Leave pendingGeneration > syncedGeneration so hasPendingState() remains true.
            return false;
          }
          syncedGeneration = targetGeneration;
        }
        return true;
      } finally {
        inFlightFlush = null;
      }
    })();
    return inFlightFlush;
  };

  const flush = (): Promise<boolean> => {
    if (syncTimer !== null) {
      clearTimer(syncTimer);
      syncTimer = null;
    }
    if (inFlightFlush !== null) {
      return inFlightFlush;
    }
    if (pendingGeneration <= syncedGeneration) {
      return Promise.resolve(true);
    }
    return runFlushLoop();
  };

  const forceSyncNow = (): Promise<boolean> => {
    if (syncTimer !== null) {
      clearTimer(syncTimer);
      syncTimer = null;
    }
    if (pendingGeneration <= syncedGeneration) {
      pendingGeneration += 1;
    }
    return runFlushLoop();
  };

  const schedule = (): void => {
    pendingGeneration += 1;
    options.onBeforeSchedule?.();
    if (syncTimer !== null) {
      clearTimer(syncTimer);
    }
    syncTimer = setTimer(() => {
      syncTimer = null;
      void runFlushLoop();
    }, debounceMs);
  };

  return {
    hasPendingState,
    schedule,
    flush,
    forceSyncNow,
  };
}

export interface WindowCloseFlushControllerOptions {
  hasPendingSync: () => boolean;
  flushSync: () => Promise<boolean>;
  closeWindow: () => Promise<void>;
  flushTimeoutMs?: number;
  onIncompleteFlush?: () => void;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
}

export interface WindowCloseFlushController {
  handleCloseRequested: (event: { preventDefault: () => void }) => Promise<void>;
  isFinalCloseAuthorized: () => boolean;
}

/**
 * Coordinates Tauri window close requests with single-flight userdata flushing.
 * Attempts a bounded flush while pending persistence exists, then authorizes and
 * triggers final window closure so failed or slow writes never trap the user.
 */
export function createWindowCloseFlushController(
  options: WindowCloseFlushControllerOptions,
): WindowCloseFlushController {
  let authorizedFinalClose = false;
  let activeCloseFlush: Promise<void> | null = null;
  const flushTimeoutMs = options.flushTimeoutMs ?? 1500;
  const setTimeoutFn = options.setTimeoutFn ?? setTimeout;
  const clearTimeoutFn = options.clearTimeoutFn ?? clearTimeout;

  const handleCloseRequested = async (event: {
    preventDefault: () => void;
  }): Promise<void> => {
    if (authorizedFinalClose) {
      return;
    }
    if (!options.hasPendingSync() && activeCloseFlush === null) {
      return;
    }

    event.preventDefault();

    if (activeCloseFlush === null) {
      activeCloseFlush = (async () => {
        let timerId: ReturnType<typeof setTimeout> | null = null;
        try {
          const ok = await Promise.race([
            options.flushSync().catch(() => false),
            new Promise<boolean>((resolve) => {
              timerId = setTimeoutFn(() => resolve(false), flushTimeoutMs);
            }),
          ]);
          if (!ok || options.hasPendingSync()) {
            options.onIncompleteFlush?.();
          }
        } catch {
          options.onIncompleteFlush?.();
        } finally {
          if (timerId !== null) {
            clearTimeoutFn(timerId);
          }
          authorizedFinalClose = true;
          activeCloseFlush = null;
          await options.closeWindow().catch(() => undefined);
        }
      })();
    }

    await activeCloseFlush;
  };

  return {
    handleCloseRequested,
    isFinalCloseAuthorized: () => authorizedFinalClose,
  };
}
