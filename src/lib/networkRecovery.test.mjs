import test from "node:test";
import assert from "node:assert/strict";
import {
  createNetworkWakeRecovery,
  createRoomRetryController,
  createTargetSocketManager,
  registerActiveRoomRetryHandler,
  shouldTriggerRoomWakeRecovery,
  triggerActiveRoomRetry,
} from "./networkRecovery.ts";
import { createRoomEventFilter, createSingleFlightGuard } from "./roomSessionLogic.ts";

function createTestSerialQueue() {
  let tail = Promise.resolve();
  return (fn) => {
    const run = tail.then(fn, fn);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

test("NET-09: initial syncConnect rejection followed by successful Retry uses fresh syncConnect and updates roomEventFilter", async () => {
  const filter = createRoomEventFilter();
  const guard = createSingleFlightGuard();
  const enqueue = createTestSerialQueue();
  let syncState = "error";
  let connectCalls = 0;
  let reconnectCalls = 0;

  // Simulate initial syncConnect failure -> filter is disconnected
  filter.beginSession("482915");
  filter.beginDisconnect();
  assert.equal(filter.isSessionOpen(), false);

  const controller = createRoomRetryController({
    enqueueSyncLifecycle: enqueue,
    isRoomTransitionBusy: () => guard.isBusy(),
    isMounted: () => true,
    getRoomSnapshot: () => ({
      inRoom: true,
      roomCode: "482915",
      endpoint: "wss://sync.epilod.com",
      username: "Alice",
      literalRoom: false,
      password: null,
      hostOnly: false,
      claimEmpty: true,
    }),
    roomEventFilter: filter,
    syncReconnect: async () => {
      reconnectCalls += 1;
      return 99;
    },
    syncConnect: async (params) => {
      connectCalls += 1;
      assert.equal(params.roomCode, "482915");
      assert.equal(params.claimEmpty, true);
      // Must NOT falsely be connected before server confirmation
      assert.notEqual(syncState, "connected");
      return 7;
    },
    onBeforeFreshConnect: () => {
      syncState = "disconnected";
    },
  });

  const ok = await controller.retry("482915");
  assert.equal(ok, true);
  assert.equal(connectCalls, 1);
  assert.equal(reconnectCalls, 0);
  assert.equal(filter.getState().phase, "awaiting_connect");
  assert.equal(filter.getState().activeSessionGen, 7);
  assert.equal(filter.acceptStatus("connecting", 7), true);
  assert.equal(filter.acceptStatus("connected", 7), true);
  assert.equal(filter.getState().phase, "active");
});

test("NET-09: Retry when runtime already exists uses syncReconnect, and rapid clicks coalesce", async () => {
  const filter = createRoomEventFilter();
  const guard = createSingleFlightGuard();
  const enqueue = createTestSerialQueue();
  filter.beginSession("482915");
  filter.bindSessionGen(3);
  filter.acceptStatus("connected", 3);

  let reconnectCalls = 0;
  let releaseReconnect;
  const controller = createRoomRetryController({
    enqueueSyncLifecycle: enqueue,
    isRoomTransitionBusy: () => guard.isBusy(),
    isMounted: () => true,
    getRoomSnapshot: () => ({
      inRoom: true,
      roomCode: "482915",
      endpoint: "wss://sync.epilod.com",
      username: "Alice",
      literalRoom: false,
      password: null,
      hostOnly: false,
      claimEmpty: false,
    }),
    roomEventFilter: filter,
    syncReconnect: () =>
      new Promise((resolve) => {
        reconnectCalls += 1;
        releaseReconnect = () => resolve(3);
      }),
    syncConnect: async () => {
      throw new Error("should not call syncConnect when runtime exists");
    },
  });

  const p1 = controller.retry("482915");
  const p2 = controller.retry("482915");
  const p3 = controller.retry("482915");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(reconnectCalls, 1);
  releaseReconnect();
  assert.deepEqual(await Promise.all([p1, p2, p3]), [true, true, true]);
});

test("NET-09: Retry aborts during roomTransitionGuard or after switching rooms", async () => {
  const filter = createRoomEventFilter();
  const guard = createSingleFlightGuard();
  const enqueue = createTestSerialQueue();
  let currentRoom = "482915";
  let connectCalls = 0;

  const controller = createRoomRetryController({
    enqueueSyncLifecycle: enqueue,
    isRoomTransitionBusy: () => guard.isBusy(),
    isMounted: () => true,
    getRoomSnapshot: () => ({
      inRoom: true,
      roomCode: currentRoom,
      endpoint: "wss://sync.epilod.com",
      username: "Alice",
      literalRoom: false,
      password: null,
      hostOnly: false,
      claimEmpty: false,
    }),
    roomEventFilter: filter,
    syncReconnect: async () => 1,
    syncConnect: async () => {
      connectCalls += 1;
      return 1;
    },
  });

  // 1. Blocked while roomTransitionGuard is busy
  const release = guard.tryAcquire();
  assert.equal(await controller.retry("482915"), false);
  release();
  assert.equal(connectCalls, 0);

  // 2. Blocked when room switched to another room
  currentRoom = "991122";
  assert.equal(await controller.retry("482915"), false);
  assert.equal(connectCalls, 0);
});

test("NET-09: failed retry leaves recoverable error state and subsequent retry succeeds; shared UI entry points use same handler", async () => {
  const filter = createRoomEventFilter();
  const guard = createSingleFlightGuard();
  const enqueue = createTestSerialQueue();
  let attempt = 0;
  let uiStatus = "error";

  const controller = createRoomRetryController({
    enqueueSyncLifecycle: enqueue,
    isRoomTransitionBusy: () => guard.isBusy(),
    isMounted: () => true,
    getRoomSnapshot: () => ({
      inRoom: true,
      roomCode: "482915",
      endpoint: "sync.example.com:8999",
      username: "Alice",
      literalRoom: false,
      password: null,
      hostOnly: false,
      claimEmpty: false,
    }),
    roomEventFilter: filter,
    syncReconnect: async () => {
      throw new Error("No active room session to retry.");
    },
    syncConnect: async () => {
      attempt += 1;
      if (attempt === 1) {
        throw new Error("DNS failure");
      }
      return 12;
    },
    onError: () => {
      uiStatus = "error";
    },
  });

  const unregister = registerActiveRoomRetryHandler((code) => controller.retry(code));
  try {
    // First retry via ChatSidebar/RoomPanel shared trigger fails cleanly
    assert.equal(await triggerActiveRoomRetry("482915"), false);
    assert.equal(uiStatus, "error");
    assert.equal(filter.isSessionOpen(), false);

    // Second retry succeeds
    assert.equal(await triggerActiveRoomRetry("482915"), true);
    assert.equal(filter.getState().activeSessionGen, 12);
  } finally {
    unregister();
  }
});

test("NET-10: online/focus/visibility recovery coalesces, respects cooldown, manual disconnect, and room switch", async () => {
  let clock = 10_000;
  let online = false;
  let hidden = false;
  let inRoom = true;
  let roomCode = "482915";
  let manualDisconnect = false;
  let syncState = "error";
  let presenceState = "offline";
  let roomRecoveries = 0;
  let presenceRecoveries = 0;

  const recovery = createNetworkWakeRecovery({
    cooldownMs: 5_000,
    now: () => clock,
    isOnline: () => online,
    isDocumentHidden: () => hidden,
    shouldRecoverRoom: () =>
      shouldTriggerRoomWakeRecovery({
        inRoom,
        roomCode,
        manualDisconnect,
        roomTransitionBusy: false,
        syncState,
      }),
    recoverRoom: async () => {
      roomRecoveries += 1;
    },
    shouldRecoverPresence: () => presenceState === "offline",
    recoverPresence: async () => {
      presenceRecoveries += 1;
    },
  });

  // 1. Offline while connected/error does not trigger recovery
  recovery.onOffline();
  assert.equal(await recovery.onFocus(), false);
  assert.equal(roomRecoveries, 0);

  // 2. Network restored after circuitOpen + simultaneous focus/visibility -> coalesced to 1
  online = true;
  const [r1, r2, r3] = await Promise.all([
    recovery.onOnline(),
    recovery.onFocus(),
    recovery.onVisibilityChange(false),
  ]);
  assert.equal(r1, true);
  assert.equal(r2, false);
  assert.equal(r3, false);
  assert.equal(roomRecoveries, 1);
  assert.equal(presenceRecoveries, 1);

  // 3. Repeated visibility changes within cooldown do not spam
  hidden = true;
  await recovery.onVisibilityChange(true);
  hidden = false;
  clock += 1_000;
  assert.equal(await recovery.onVisibilityChange(false), false);
  assert.equal(roomRecoveries, 1);

  // 4. Server recovers after cooldown -> succeeds
  clock += 5_000;
  assert.equal(await recovery.onOnline(), true);
  assert.equal(roomRecoveries, 2);

  // 5. Manual disconnect / room leave prevents recovery on online
  manualDisconnect = true;
  inRoom = false;
  clock += 6_000;
  assert.equal(await recovery.onOnline(), true); // presence still offline -> recovers presence only
  assert.equal(roomRecoveries, 2);
  assert.equal(presenceRecoveries, 3);

  // 6. Dispose cancels further recovery
  recovery.dispose();
  clock += 10_000;
  assert.equal(await recovery.onOnline(), false);
  assert.equal(presenceRecoveries, 3);
});

test("NET-10: openTargetSocket constructor throw schedules reconnect and dispose cancels pending timer", () => {
  let visible = true;
  let attempt = 0;
  let nextTimerId = 1;
  const timers = new Map();
  const createdSockets = [];

  const manager = createTargetSocketManager({
    isVisible: () => visible,
    onMessage: () => {},
    retryDelayMs: 2_500,
    setTimeoutFn: (cb) => {
      const id = nextTimerId++;
      timers.set(id, cb);
      return id;
    },
    clearTimeoutFn: (id) => {
      timers.delete(id);
    },
    setIntervalFn: () => 999,
    clearIntervalFn: () => {},
    createSocket: () => {
      attempt += 1;
      if (attempt === 1) {
        throw new Error("transient network error");
      }
      const sock = {
        readyState: 1,
        send: () => {},
        close: () => {},
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
      };
      createdSockets.push(sock);
      return sock;
    },
  });

  // 1. First attempt throws synchronously -> must schedule reconnect timer
  manager.openTargetSocket("room-1", "wss://sync.epilod.com/watch");
  assert.equal(manager.hasPendingRetry("room-1"), true);
  assert.equal(createdSockets.length, 0);

  // 2. Fire scheduled timer -> succeeds
  const firstCb = Array.from(timers.values())[0];
  timers.clear();
  firstCb();
  assert.equal(createdSockets.length, 1);
  assert.equal(manager.hasPendingRetry("room-1"), false);

  // 3. Socket closes -> schedules reconnect, then dispose cancels pending timer
  createdSockets[0].onclose?.();
  assert.equal(manager.hasPendingRetry("room-1"), true);
  manager.dispose();
  assert.equal(manager.hasPendingRetry("room-1"), false);
  assert.equal(timers.size, 0);
});

test("NET-11: createTargetSocketManager uses exponential backoff and resets only after sustained open", () => {
  let now = 1_000;
  let nextTimerId = 1;
  const scheduled = [];
  const timers = new Map();
  const sockets = [];

  const manager = createTargetSocketManager({
    isVisible: () => true,
    onMessage: () => {},
    retryDelayMs: 3_000,
    maxRetryDelayMs: 120_000,
    sustainedOpenMs: 10_000,
    nowFn: () => now,
    randomFn: () => 0.5, // jitterFactor === 1.0 (exact exponential steps)
    setTimeoutFn: (cb, ms) => {
      const id = nextTimerId++;
      scheduled.push(ms);
      timers.set(id, cb);
      return id;
    },
    clearTimeoutFn: (id) => {
      timers.delete(id);
    },
    setIntervalFn: () => 999,
    clearIntervalFn: () => {},
    createSocket: () => {
      const sock = {
        readyState: 1,
        send: () => {},
        close: () => {},
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
      };
      sockets.push(sock);
      return sock;
    },
  });

  manager.openTargetSocket("room-1", "wss://sync.epilod.com/watch");
  // Instant open -> immediate close (e.g. quota error) must NOT reset backoff
  sockets[0].onopen?.();
  now += 200;
  sockets[0].onclose?.();
  assert.equal(scheduled[0], 3_000);

  Array.from(timers.values())[0]();
  timers.clear();
  sockets[1].onopen?.();
  now += 500;
  sockets[1].onclose?.();
  assert.equal(scheduled[1], 6_000);

  Array.from(timers.values())[0]();
  timers.clear();
  sockets[2].onopen?.();
  now += 1_000;
  sockets[2].onclose?.();
  assert.equal(scheduled[2], 12_000);

  // Sustained open (>= 10s) must reset backoff back to 3_000
  Array.from(timers.values())[0]();
  timers.clear();
  sockets[3].onopen?.();
  now += 15_000;
  sockets[3].onclose?.();
  assert.equal(scheduled[3], 3_000);

  manager.dispose();
});
