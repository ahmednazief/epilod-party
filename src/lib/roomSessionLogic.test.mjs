import test from "node:test";
import assert from "node:assert/strict";
import {
  createRoomEventFilter,
  createSingleFlightGuard,
  resolveJoinPasswordForHomeJoin,
  roomTransitionGuard,
  waitForConfirmedRoomConnection,
} from "./roomSessionLogic.ts";

test("ROOM-02: shared production roomTransitionGuard serializes async, sync, and tryAcquire flows without deadlock", async () => {
  // 1. Production roomTransitionGuard blocks concurrent runSync (e.g. Create Room) while async join is in flight
  let releaseJoin;
  const joinPromise = roomTransitionGuard.run(
    () =>
      new Promise((resolve) => {
        releaseJoin = resolve;
      }),
  );
  assert.equal(roomTransitionGuard.isBusy(), true);
  const createRan = roomTransitionGuard.runSync(() => {
    throw new Error("must not run while join is in flight");
  });
  assert.equal(createRan, false);

  releaseJoin("entered");
  assert.deepEqual(await joinPromise, { executed: true, value: "entered" });
  assert.equal(roomTransitionGuard.isBusy(), false);

  // 2. tryAcquire (used by handleAutoVerifyOtp / handlePasteJoin) blocks concurrent run/runSync and releases idempotently
  const releaseOtp = roomTransitionGuard.tryAcquire();
  assert.ok(releaseOtp);
  assert.equal(roomTransitionGuard.isBusy(), true);
  assert.deepEqual(await roomTransitionGuard.run(async () => "blocked"), { executed: false });
  releaseOtp();
  releaseOtp(); // idempotent double-release
  assert.equal(roomTransitionGuard.isBusy(), false);

  // 3. Isolated createSingleFlightGuard still releases on exception
  const guard = createSingleFlightGuard();
  await assert.rejects(
    () =>
      guard.run(async () => {
        throw new Error("probe failed");
      }),
    /probe failed/,
  );
  assert.equal(guard.isBusy(), false);
  assert.deepEqual(await guard.run(async () => "recovered"), {
    executed: true,
    value: "recovered",
  });
});

test("ROOM-05: waitForConfirmedRoomConnection waits for final rerolled roomCode and rejects error/cancel", async () => {
  let state = { inRoom: true, roomCode: "111111", syncState: "connecting" };
  const listeners = new Set();
  const notify = () => {
    for (const fn of listeners) fn();
  };

  const waitPromise = waitForConfirmedRoomConnection({
    getSnapshot: () => state,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    timeoutMs: 2000,
  });

  // Backend rerolls room code before connecting
  state = { inRoom: true, roomCode: "654321", syncState: "connecting" };
  notify();
  state = { inRoom: true, roomCode: "654321", syncState: "connected" };
  notify();

  const res = await waitPromise;
  assert.deepEqual(res, { ok: true, roomCode: "654321" });
  assert.equal(listeners.size, 0);

  // Connection error aborts without returning a provisional roomCode
  state = { inRoom: true, roomCode: "222222", syncState: "connecting" };
  const errWait = waitForConfirmedRoomConnection({
    getSnapshot: () => state,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    timeoutMs: 2000,
  });
  state = { inRoom: true, roomCode: "222222", syncState: "error" };
  notify();
  assert.deepEqual(await errWait, { ok: false, reason: "error" });

  // Leaving room cancels without sending invite
  state = { inRoom: true, roomCode: "333333", syncState: "connecting" };
  const cancelWait = waitForConfirmedRoomConnection({
    getSnapshot: () => state,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    timeoutMs: 2000,
  });
  state = { inRoom: false, roomCode: "", syncState: "disconnected" };
  notify();
  assert.deepEqual(await cancelWait, { ok: false, reason: "cancelled" });
});

test("ROOM-06 & ROOM-08: createRoomEventFilter isolates room switches and blocks stale disconnect/participants events", () => {
  const filter = createRoomEventFilter();

  // Room A starts and connects
  filter.beginSession("111111");
  assert.equal(filter.acceptStatus("connecting"), true);
  assert.equal(filter.acceptStatus("connected"), true);
  assert.equal(filter.acceptRoomScopedEvent(), true);

  // Switching directly to Room B without leaveRoom:
  // Prior room's syncDisconnect runs first -> beginDisconnect(), then Room B calls beginSession("222222")
  filter.beginDisconnect();
  assert.equal(filter.acceptRoomScopedEvent(), false);
  filter.beginSession("222222");

  // Delayed "disconnected" and stale participants/roomControl from Room A's teardown MUST be rejected
  assert.equal(filter.acceptStatus("disconnected"), false);
  assert.equal(filter.acceptRoomScopedEvent(), false);

  // Room B's "connecting" activates the new session; reroll preserves the active session
  assert.equal(filter.acceptStatus("connecting"), true);
  filter.onRerolled("333333");
  assert.equal(filter.getState().roomCode, "333333");
  assert.equal(filter.acceptStatus("connected"), true);
  assert.equal(filter.acceptRoomScopedEvent(), true);

  // Transient reconnecting keeps session active; terminal disconnect stops accepting room-scoped events
  assert.equal(filter.acceptStatus("reconnecting"), true);
  assert.equal(filter.acceptRoomScopedEvent(), true);
  filter.beginDisconnect();
  assert.equal(filter.acceptStatus("error"), false);
  assert.equal(filter.acceptRoomScopedEvent(), false);
  assert.equal(filter.isSessionOpen(), false);

  // Old "reconnecting" or "error" from Room A arriving during Room B's awaiting_connect MUST be rejected
  filter.beginSession("444444");
  assert.equal(filter.acceptStatus("reconnecting"), false);
  assert.equal(filter.acceptStatus("error"), false);
  assert.equal(filter.acceptRoomScopedEvent(), false);
  assert.equal(filter.isSessionOpen(), true);

  // syncConnect rejection transitions to disconnected; subsequent connection starts fresh
  filter.beginDisconnect();
  assert.equal(filter.isSessionOpen(), false);
  filter.beginSession("555555");
  assert.equal(filter.acceptStatus("connecting"), true);
  assert.equal(filter.acceptStatus("connected"), true);
  assert.equal(filter.acceptRoomScopedEvent(), true);
  filter.beginDisconnect();
});

test("ROOM-06: HomeScreen password isolation clears cancelled recent-room password for public room joins", () => {
  // User entered password for a password-protected recent room, then cancelled and joined a public room
  assert.equal(
    resolveJoinPasswordForHomeJoin({
      hasPendingRoom: false,
      showOptions: false,
      serverPassword: "stale-secret-password",
    }),
    "",
  );
  // Password intentionally supplied for pending recent room or options panel is preserved
  assert.equal(
    resolveJoinPasswordForHomeJoin({
      hasPendingRoom: true,
      showOptions: false,
      serverPassword: "room-secret-password",
    }),
    "room-secret-password",
  );
  assert.equal(
    resolveJoinPasswordForHomeJoin({
      hasPendingRoom: false,
      showOptions: true,
      serverPassword: "custom-room-password",
    }),
    "custom-room-password",
  );
});

test("ROOM-02: deep-link, friend-invite, and regular join flows share roomTransitionGuard without racing", async () => {
  let releaseDeepLink;
  const deepLinkPromise = roomTransitionGuard.run(
    () =>
      new Promise((resolve) => {
        releaseDeepLink = resolve;
      }),
  );
  // Friend-invite new-room creation and regular join cannot start while deep-link is in flight
  assert.equal(roomTransitionGuard.tryAcquire(), null);
  assert.deepEqual(await roomTransitionGuard.run(async () => "regular-join"), {
    executed: false,
  });
  releaseDeepLink("joined-via-deeplink");
  assert.deepEqual(await deepLinkPromise, {
    executed: true,
    value: "joined-via-deeplink",
  });
  assert.equal(roomTransitionGuard.isBusy(), false);
});

test("ROOM-06/ROOM-08: sessionGen rejects delayed Room A connected/rerolled during Room B awaiting_connect", () => {
  const filter = createRoomEventFilter();

  // Room A starts and binds sessionGen = 1
  filter.beginSession("111111");
  filter.bindSessionGen(1);
  assert.equal(filter.acceptStatus("connecting", 1), true);
  assert.equal(filter.acceptStatus("connected", 1), true);
  assert.equal(filter.acceptRoomScopedEvent(), true);

  // Room B starts: beginSession("222222") enters awaiting_connect before bindSessionGen(2)
  filter.beginDisconnect();
  filter.beginSession("222222");

  // Delayed Room A events with sessionGen=1 arrive while Room B is awaiting_connect -> MUST be rejected
  assert.equal(filter.acceptStatus("connected", 1), false);
  assert.equal(filter.acceptStatus("connecting", 1), false);
  assert.equal(filter.acceptStatus("reconnecting", 1), false);
  assert.equal(filter.acceptStatus("disconnected", 1), false);
  assert.equal(filter.acceptReroll(1), false);
  assert.equal(filter.acceptRoomScopedEvent(), false);
  assert.equal(filter.getState().phase, "awaiting_connect");

  // Room B binds sessionGen = 2 and receives its own events -> accepted
  filter.bindSessionGen(2);
  assert.equal(filter.acceptStatus("connecting", 2), true);
  assert.equal(filter.acceptReroll(2), true);
  filter.onRerolled("333333");
  assert.equal(filter.acceptStatus("connected", 2), true);
  assert.equal(filter.acceptRoomScopedEvent(), true);

  // Legitimate reconnect in Room B keeps sessionGen = 2 -> accepted
  assert.equal(filter.acceptStatus("reconnecting", 2), true);
  assert.equal(filter.acceptStatus("connecting", 2), true);
  assert.equal(filter.acceptStatus("connected", 2), true);

  // Late Room A event arriving even after Room B is active -> rejected
  assert.equal(filter.acceptStatus("disconnected", 1), false);
  assert.equal(filter.acceptReroll(1), false);
  assert.equal(filter.isSessionOpen(), true);
});

test("ROOM-02: linkedRoom folder-entry transition shares roomTransitionGuard", async () => {
  let releaseSeriesEntry;
  const seriesEntryPromise = roomTransitionGuard.run(
    () =>
      new Promise((resolve) => {
        releaseSeriesEntry = resolve;
      }),
  );
  // Concurrent join/invite cannot start while linkedRoom series-folder entry is in flight
  assert.equal(roomTransitionGuard.tryAcquire(), null);
  assert.deepEqual(await roomTransitionGuard.run(async () => "concurrent-join"), {
    executed: false,
  });
  releaseSeriesEntry("linked-room-entered");
  assert.deepEqual(await seriesEntryPromise, {
    executed: true,
    value: "linked-room-entered",
  });
  assert.equal(roomTransitionGuard.isBusy(), false);
});
