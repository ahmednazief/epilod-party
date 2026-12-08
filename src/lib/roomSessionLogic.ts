export type RoomConnectionSyncState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "error";

export interface RoomConnectionSnapshot {
  inRoom: boolean;
  roomCode: string;
  syncState: RoomConnectionSyncState;
}

export type ConfirmedRoomWaitResult =
  | { ok: true; roomCode: string }
  | { ok: false; reason: "error" | "cancelled" | "timeout" };

export interface SingleFlightGuard {
  isBusy: () => boolean;
  tryAcquire: () => (() => void) | null;
  run: <T>(fn: () => Promise<T>) => Promise<{ executed: true; value: T } | { executed: false }>;
  runSync: (fn: () => void) => boolean;
}

export function createSingleFlightGuard(): SingleFlightGuard {
  let busy = false;
  const tryAcquire = () => {
    if (busy) return null;
    busy = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      busy = false;
    };
  };
  return {
    isBusy: () => busy,
    tryAcquire,
    run: async <T>(fn: () => Promise<T>) => {
      const release = tryAcquire();
      if (!release) return { executed: false as const };
      try {
        const value = await fn();
        return { executed: true as const, value };
      } finally {
        release();
      }
    },
    runSync: (fn: () => void) => {
      const release = tryAcquire();
      if (!release) return false;
      try {
        fn();
        return true;
      } finally {
        release();
      }
    },
  };
}

export const roomTransitionGuard = createSingleFlightGuard();

export function waitForConfirmedRoomConnection(opts: {
  getSnapshot: () => RoomConnectionSnapshot;
  subscribe: (listener: () => void) => () => void;
  timeoutMs?: number;
}): Promise<ConfirmedRoomWaitResult> {
  const { getSnapshot, subscribe, timeoutMs = 15_000 } = opts;

  const checkImmediate = (snap: RoomConnectionSnapshot): ConfirmedRoomWaitResult | null => {
    if (!snap.inRoom || !snap.roomCode.trim()) {
      return { ok: false, reason: "cancelled" };
    }
    if (snap.syncState === "error") {
      return { ok: false, reason: "error" };
    }
    if (snap.syncState === "connected") {
      return { ok: true, roomCode: snap.roomCode.trim() };
    }
    return null;
  };

  const initial = checkImmediate(getSnapshot());
  if (initial) {
    return Promise.resolve(initial);
  }

  return new Promise<ConfirmedRoomWaitResult>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsub: (() => void) | null = null;

    const finish = (result: ConfirmedRoomWaitResult) => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (unsub) {
        unsub();
        unsub = null;
      }
      resolve(result);
    };

    unsub = subscribe(() => {
      const res = checkImmediate(getSnapshot());
      if (res) {
        finish(res);
      }
    });

    timer = setTimeout(() => {
      finish({ ok: false, reason: "timeout" });
    }, timeoutMs);

    // Re-check after subscribing in case state transitioned before subscribe returned
    const afterSub = checkImmediate(getSnapshot());
    if (afterSub) {
      finish(afterSub);
    }
  });
}

export interface RoomEventFilter {
  beginSession: (roomCode: string) => number;
  bindSessionGen: (sessionGen: number) => void;
  beginDisconnect: () => void;
  onRerolled: (nextRoomCode: string) => void;
  acceptStatus: (state: RoomConnectionSyncState, sessionGen?: number) => boolean;
  acceptReroll: (sessionGen?: number) => boolean;
  acceptRoomScopedEvent: () => boolean;
  isSessionOpen: () => boolean;
  getState: () => {
    epoch: number;
    phase: "disconnected" | "awaiting_connect" | "active";
    roomCode: string;
    activeSessionGen: number | null;
    maxSeenSessionGen: number;
  };
}

export function createRoomEventFilter(): RoomEventFilter {
  let epoch = 0;
  let phase: "disconnected" | "awaiting_connect" | "active" = "disconnected";
  let roomCode = "";
  let activeSessionGen: number | null = null;
  let maxSeenSessionGen = 0;

  return {
    beginSession: (nextRoomCode: string) => {
      epoch += 1;
      phase = "awaiting_connect";
      roomCode = nextRoomCode;
      activeSessionGen = null;
      return epoch;
    },
    bindSessionGen: (sessionGen: number) => {
      if (phase === "disconnected" || !Number.isFinite(sessionGen) || sessionGen <= 0) {
        return;
      }
      activeSessionGen = sessionGen;
      if (sessionGen > maxSeenSessionGen) {
        maxSeenSessionGen = sessionGen;
      }
    },
    beginDisconnect: () => {
      epoch += 1;
      phase = "disconnected";
      roomCode = "";
      activeSessionGen = null;
    },
    onRerolled: (nextRoomCode: string) => {
      if (phase !== "disconnected") {
        roomCode = nextRoomCode;
      }
    },
    acceptStatus: (state: RoomConnectionSyncState, sessionGen?: number) => {
      if (phase === "disconnected") {
        return false;
      }
      const hasGen = typeof sessionGen === "number" && Number.isFinite(sessionGen) && sessionGen > 0;
      if (phase === "awaiting_connect") {
        if (state !== "connecting" && state !== "connected") {
          return false;
        }
        if (hasGen) {
          if (activeSessionGen !== null) {
            if (sessionGen !== activeSessionGen) {
              return false;
            }
          } else if (sessionGen <= maxSeenSessionGen) {
            // Delayed connecting/connected event from an earlier session generation
            return false;
          }
          activeSessionGen = sessionGen;
          if (sessionGen > maxSeenSessionGen) {
            maxSeenSessionGen = sessionGen;
          }
        }
        phase = "active";
        return true;
      }
      if (hasGen && activeSessionGen !== null && sessionGen !== activeSessionGen) {
        return false;
      }
      if (hasGen && activeSessionGen === null) {
        if (sessionGen <= maxSeenSessionGen) {
          return false;
        }
        activeSessionGen = sessionGen;
        maxSeenSessionGen = sessionGen;
      }
      return true;
    },
    acceptReroll: (sessionGen?: number) => {
      if (phase === "disconnected") {
        return false;
      }
      const hasGen = typeof sessionGen === "number" && Number.isFinite(sessionGen) && sessionGen > 0;
      if (hasGen) {
        if (activeSessionGen !== null) {
          return sessionGen === activeSessionGen;
        }
        if (sessionGen <= maxSeenSessionGen) {
          return false;
        }
        activeSessionGen = sessionGen;
        maxSeenSessionGen = sessionGen;
      }
      return true;
    },
    acceptRoomScopedEvent: () => phase === "active",
    isSessionOpen: () => phase !== "disconnected",
    getState: () => ({ epoch, phase, roomCode, activeSessionGen, maxSeenSessionGen }),
  };
}

export function resolveJoinPasswordForHomeJoin(opts: {
  hasPendingRoom: boolean;
  showOptions: boolean;
  serverPassword: string;
}): string {
  if (opts.hasPendingRoom || opts.showOptions) {
    return opts.serverPassword;
  }
  return "";
}
