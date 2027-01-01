import type { RoomConnectionSyncState, RoomEventFilter } from "./roomSessionLogic";
import type { SyncConnectParams } from "./syncplay";

export interface RoomRetrySnapshot {
  inRoom: boolean;
  roomCode: string;
  endpoint: string;
  username: string;
  literalRoom: boolean;
  password: string | null;
  hostOnly: boolean;
  claimEmpty: boolean;
}

export interface RoomRetryDeps {
  enqueueSyncLifecycle: <T>(fn: () => Promise<T>) => Promise<T>;
  isRoomTransitionBusy: () => boolean;
  isMounted: () => boolean;
  getRoomSnapshot: () => RoomRetrySnapshot;
  roomEventFilter: Pick<
    RoomEventFilter,
    "isSessionOpen" | "beginSession" | "bindSessionGen" | "beginDisconnect"
  >;
  syncReconnect: () => Promise<number>;
  syncConnect: (params: SyncConnectParams) => Promise<number>;
  onBeforeFreshConnect?: () => void;
  onConnectSucceeded?: (sessionGen: number) => void;
  onError?: (err: unknown, endpoint: string, isFreshConnect: boolean) => void;
}

export interface RoomRetryController {
  retry: (expectedRoomCode?: string) => Promise<boolean>;
  isInFlight: () => boolean;
}

function isMissingRuntimeReconnectError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /no active room session to retry/i.test(msg);
}

export function createRoomRetryController(deps: RoomRetryDeps): RoomRetryController {
  let activeRetryPromise: Promise<boolean> | null = null;
  let activeRetryRoomCode = "";

  const retry = (expectedRoomCode?: string): Promise<boolean> => {
    const initialSnap = deps.getRoomSnapshot();
    const targetRoomCode = (expectedRoomCode ?? initialSnap.roomCode).trim();
    if (!initialSnap.inRoom || !targetRoomCode || initialSnap.roomCode.trim() !== targetRoomCode) {
      return Promise.resolve(false);
    }

    if (activeRetryPromise && activeRetryRoomCode === targetRoomCode) {
      return activeRetryPromise;
    }

    activeRetryRoomCode = targetRoomCode;
    const runPromise = deps
      .enqueueSyncLifecycle(async () => {
        if (!deps.isMounted() || deps.isRoomTransitionBusy()) {
          return false;
        }
        const snap = deps.getRoomSnapshot();
        if (!snap.inRoom || snap.roomCode.trim() !== targetRoomCode) {
          return false;
        }

        const runFreshConnect = async (): Promise<boolean> => {
          deps.onBeforeFreshConnect?.();
          deps.roomEventFilter.beginSession(targetRoomCode);
          try {
            const sessionGen = await deps.syncConnect({
              endpoint: snap.endpoint,
              username: snap.username,
              roomCode: targetRoomCode,
              literalRoom: snap.literalRoom,
              password: snap.password,
              hostOnly: snap.hostOnly,
              claimEmpty: snap.claimEmpty,
            });
            if (typeof sessionGen === "number" && sessionGen > 0) {
              deps.roomEventFilter.bindSessionGen(sessionGen);
            }
            deps.onConnectSucceeded?.(sessionGen);
            return true;
          } catch (err) {
            deps.roomEventFilter.beginDisconnect();
            deps.onError?.(err, snap.endpoint, true);
            return false;
          }
        };

        if (deps.roomEventFilter.isSessionOpen()) {
          try {
            await deps.syncReconnect();
            return true;
          } catch (err) {
            if (isMissingRuntimeReconnectError(err)) {
              const latest = deps.getRoomSnapshot();
              if (!deps.isMounted() || deps.isRoomTransitionBusy() || !latest.inRoom || latest.roomCode.trim() !== targetRoomCode) {
                return false;
              }
              return runFreshConnect();
            }
            deps.onError?.(err, snap.endpoint, false);
            return false;
          }
        }

        return runFreshConnect();
      })
      .finally(() => {
        if (activeRetryPromise === runPromise) {
          activeRetryPromise = null;
          activeRetryRoomCode = "";
        }
      });

    activeRetryPromise = runPromise;
    return runPromise;
  };

  return {
    retry,
    isInFlight: () => activeRetryPromise !== null,
  };
}

let registeredRoomRetry: ((expectedRoomCode?: string) => Promise<boolean>) | null = null;

export function registerActiveRoomRetryHandler(
  handler: ((expectedRoomCode?: string) => Promise<boolean>) | null,
): () => void {
  registeredRoomRetry = handler;
  return () => {
    if (registeredRoomRetry === handler) {
      registeredRoomRetry = null;
    }
  };
}

export async function triggerActiveRoomRetry(expectedRoomCode?: string): Promise<boolean> {
  if (!registeredRoomRetry) return false;
  return registeredRoomRetry(expectedRoomCode);
}

export type RecoveryTriggerSource = "online" | "visibility" | "focus";

export interface NetworkWakeRecoveryDeps {
  cooldownMs?: number;
  now?: () => number;
  isOnline?: () => boolean;
  isDocumentHidden?: () => boolean;
  shouldRecoverRoom?: () => boolean;
  recoverRoom?: (source: RecoveryTriggerSource) => Promise<unknown>;
  shouldRecoverPresence?: () => boolean;
  recoverPresence?: (source: RecoveryTriggerSource) => Promise<unknown>;
}

export interface NetworkWakeRecoveryController {
  onOffline: () => void;
  onOnline: () => Promise<boolean>;
  onVisibilityChange: (hidden?: boolean) => Promise<boolean>;
  onFocus: () => Promise<boolean>;
  dispose: () => void;
  isDisposed: () => boolean;
}

export function shouldTriggerRoomWakeRecovery(opts: {
  inRoom: boolean;
  roomCode: string;
  manualDisconnect: boolean;
  roomTransitionBusy: boolean;
  syncState: RoomConnectionSyncState;
}): boolean {
  if (!opts.inRoom || !opts.roomCode.trim()) return false;
  if (opts.manualDisconnect || opts.roomTransitionBusy) return false;
  return opts.syncState === "error" || opts.syncState === "disconnected";
}

export function createNetworkWakeRecovery(
  deps: NetworkWakeRecoveryDeps,
): NetworkWakeRecoveryController {
  const cooldownMs = deps.cooldownMs ?? 5_000;
  const now = deps.now ?? (() => Date.now());
  const isOnline =
    deps.isOnline ??
    (() => (typeof navigator !== "undefined" ? navigator.onLine !== false : true));
  const isDocumentHidden =
    deps.isDocumentHidden ??
    (() => (typeof document !== "undefined" ? document.visibilityState !== "visible" : false));

  let disposed = false;
  let sawOffline = false;
  let sawHidden = false;
  let inFlight = false;
  let lastRecoveryAt = Number.NEGATIVE_INFINITY;

  const tryRecover = async (source: RecoveryTriggerSource, forceBypassWakeGate: boolean): Promise<boolean> => {
    if (disposed || inFlight || !isOnline()) {
      return false;
    }
    const roomNeeds = deps.shouldRecoverRoom?.() ?? false;
    const presenceNeeds = deps.shouldRecoverPresence?.() ?? false;
    if (!roomNeeds && !presenceNeeds) {
      sawHidden = false;
      sawOffline = false;
      return false;
    }
    if (!forceBypassWakeGate && !sawHidden && !sawOffline && !roomNeeds && !presenceNeeds) {
      return false;
    }
    const ts = now();
    if (ts - lastRecoveryAt < cooldownMs) {
      return false;
    }

    inFlight = true;
    lastRecoveryAt = ts;
    sawHidden = false;
    sawOffline = false;

    try {
      const tasks: Array<Promise<unknown>> = [];
      if (roomNeeds && deps.recoverRoom) {
        tasks.push(deps.recoverRoom(source).catch(() => undefined));
      }
      if (presenceNeeds && deps.recoverPresence) {
        tasks.push(deps.recoverPresence(source).catch(() => undefined));
      }
      if (tasks.length > 0) {
        await Promise.all(tasks);
      }
      return tasks.length > 0;
    } finally {
      inFlight = false;
    }
  };

  return {
    onOffline: () => {
      if (disposed) return;
      sawOffline = true;
    },
    onOnline: () => {
      if (disposed) return Promise.resolve(false);
      sawOffline = false;
      return tryRecover("online", true);
    },
    onVisibilityChange: (hiddenArg?: boolean) => {
      if (disposed) return Promise.resolve(false);
      const hidden = hiddenArg ?? isDocumentHidden();
      if (hidden) {
        sawHidden = true;
        return Promise.resolve(false);
      }
      if (!sawHidden && !(deps.shouldRecoverRoom?.() || deps.shouldRecoverPresence?.())) {
        return Promise.resolve(false);
      }
      return tryRecover("visibility", false);
    },
    onFocus: () => {
      if (disposed) return Promise.resolve(false);
      if (isDocumentHidden()) return Promise.resolve(false);
      if (!sawHidden && !sawOffline && !(deps.shouldRecoverRoom?.() || deps.shouldRecoverPresence?.())) {
        return Promise.resolve(false);
      }
      return tryRecover("focus", false);
    },
    dispose: () => {
      disposed = true;
    },
    isDisposed: () => disposed,
  };
}

export interface WatchSocketLike {
  readyState: number;
  send: (data: string) => void;
  close: () => void;
  onopen: ((ev: any) => void) | null;
  onmessage: ((ev: any) => void) | null;
  onclose: ((ev: any) => void) | null;
  onerror: ((ev: any) => void) | null;
}

export interface TargetSocketSchedulerDeps {
  createSocket: (wsUrl: string) => WatchSocketLike;
  isVisible: () => boolean;
  onMessage: (id: string, data: unknown) => void;
  onOpenCountChange?: (openCount: number) => void;
  retryDelayMs?: number;
  maxRetryDelayMs?: number;
  sustainedOpenMs?: number;
  pingIntervalMs?: number;
  nowFn?: () => number;
  randomFn?: () => number;
  setTimeoutFn?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
  setIntervalFn?: (cb: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void;
}

export function createTargetSocketManager(deps: TargetSocketSchedulerDeps) {
  const baseRetryDelayMs = Math.max(250, deps.retryDelayMs ?? 3_000);
  const maxRetryDelayMs = Math.max(baseRetryDelayMs, deps.maxRetryDelayMs ?? 120_000);
  const sustainedOpenMs = Math.max(0, deps.sustainedOpenMs ?? 10_000);
  const pingIntervalMs = deps.pingIntervalMs ?? 25_000;
  const nowFn = deps.nowFn ?? (() => Date.now());
  const randomFn = deps.randomFn ?? (() => Math.random());
  const setTimeoutFn = deps.setTimeoutFn ?? ((cb, ms) => window.setTimeout(cb, ms));
  const clearTimeoutFn = deps.clearTimeoutFn ?? ((id) => window.clearTimeout(id));
  const setIntervalFn = deps.setIntervalFn ?? ((cb, ms) => window.setInterval(cb, ms));
  const clearIntervalFn = deps.clearIntervalFn ?? ((id) => window.clearInterval(id));

  let disposed = false;
  const sockets = new Map<string, WatchSocketLike>();
  const pingTimers = new Map<string, ReturnType<typeof setInterval>>();
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const retryAttempts = new Map<string, number>();
  const openedAtMap = new Map<string, number>();

  const computeBackoffDelayMs = (attempt: number) => {
    const exp = Math.min(maxRetryDelayMs, baseRetryDelayMs * Math.pow(2, Math.max(0, attempt)));
    const jitterFactor = 0.75 + Math.max(0, Math.min(1, randomFn())) * 0.5;
    return Math.round(exp * jitterFactor);
  };

  const updateWatchCount = () => {
    let openCount = 0;
    for (const sock of sockets.values()) {
      if (sock.readyState === 1) {
        openCount += 1;
      }
    }
    deps.onOpenCountChange?.(openCount);
  };

  const clearSocketResources = (id: string) => {
    const pingId = pingTimers.get(id);
    if (pingId !== undefined) {
      clearIntervalFn(pingId);
      pingTimers.delete(id);
    }
    const retryId = retryTimers.get(id);
    if (retryId !== undefined) {
      clearTimeoutFn(retryId);
      retryTimers.delete(id);
    }
    const sock = sockets.get(id);
    if (sock) {
      sockets.delete(id);
      sock.onopen = null;
      sock.onmessage = null;
      sock.onclose = null;
      sock.onerror = null;
      try {
        sock.close();
      } catch {
        // Ignore close error
      }
    }
    updateWatchCount();
  };

  const closeAllSockets = () => {
    for (const id of [...sockets.keys(), ...retryTimers.keys(), ...pingTimers.keys()]) {
      clearSocketResources(id);
      openedAtMap.delete(id);
    }
    deps.onOpenCountChange?.(0);
  };

  const openTargetSocket = (id: string, wsUrl: string) => {
    if (disposed || !deps.isVisible()) return;
    clearSocketResources(id);

    const scheduleReconnect = () => {
      const openedAt = openedAtMap.get(id);
      openedAtMap.delete(id);
      if (openedAt !== undefined && nowFn() - openedAt >= sustainedOpenMs) {
        retryAttempts.set(id, 0);
      }
      clearSocketResources(id);
      if (disposed || !deps.isVisible()) return;
      if (retryTimers.has(id)) return;
      const attempt = retryAttempts.get(id) ?? 0;
      retryAttempts.set(id, Math.min(attempt + 1, 10));
      const delayMs = computeBackoffDelayMs(attempt);
      const retryId = setTimeoutFn(() => {
        retryTimers.delete(id);
        openTargetSocket(id, wsUrl);
      }, delayMs);
      retryTimers.set(id, retryId);
    };

    try {
      const ws = deps.createSocket(wsUrl);
      sockets.set(id, ws);

      ws.onopen = () => {
        if (disposed) return;
        openedAtMap.set(id, nowFn());
        updateWatchCount();
        const timer = setIntervalFn(() => {
          if (ws.readyState === 1) {
            try {
              ws.send("ping");
            } catch {
              // Ignore send errors
            }
          }
        }, pingIntervalMs);
        pingTimers.set(id, timer);
      };

      ws.onmessage = (ev) => {
        if (disposed) return;
        deps.onMessage(id, ev.data);
      };

      ws.onclose = scheduleReconnect;
      ws.onerror = scheduleReconnect;
    } catch {
      updateWatchCount();
      scheduleReconnect();
    }
  };

  return {
    openTargetSocket,
    closeAllSockets,
    clearSocketResources,
    hasPendingRetry: (id: string) => retryTimers.has(id),
    dispose: () => {
      disposed = true;
      closeAllSockets();
    },
  };
}
