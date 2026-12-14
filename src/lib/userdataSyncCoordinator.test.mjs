import assert from "node:assert/strict";
import test from "node:test";
import {
  createUserdataSyncCoordinator,
  createWindowCloseFlushController,
} from "./userdataSyncCoordinator.ts";

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeTimers() {
  let nextId = 1;
  const timers = new Map();
  return {
    setTimeoutFn: (fn, _ms) => {
      const id = nextId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeoutFn: (id) => {
      timers.delete(id);
    },
    activeCount: () => timers.size,
    fireNext: () => {
      const first = timers.entries().next();
      if (first.done) return false;
      const [id, fn] = first.value;
      timers.delete(id);
      fn();
      return true;
    },
  };
}

test("1 & 2: in-flight writes stay pending until all writes settle", async () => {
  const timers = createFakeTimers();
  const writeDeferred = createDeferred();
  let writeCalls = 0;

  const coord = createUserdataSyncCoordinator({
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    writeDomains: () => {
      writeCalls += 1;
      return writeDeferred.promise;
    },
  });

  assert.equal(coord.hasPendingState(), false);
  coord.schedule();
  assert.equal(coord.hasPendingState(), true);
  assert.equal(timers.activeCount(), 1);

  // Debounce timer fires -> write enters in-flight state
  assert.equal(timers.fireNext(), true);
  assert.equal(writeCalls, 1);
  assert.equal(timers.activeCount(), 0);
  assert.equal(coord.hasPendingState(), true);

  // Settle write -> pending clears only after settlement
  writeDeferred.resolve(true);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(coord.hasPendingState(), false);
});

test("3: two simultaneous flush calls share one single-flight synchronization operation", async () => {
  const timers = createFakeTimers();
  const writeDeferred = createDeferred();
  let writeCalls = 0;

  const coord = createUserdataSyncCoordinator({
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    writeDomains: () => {
      writeCalls += 1;
      return writeDeferred.promise;
    },
  });

  coord.schedule();
  const p1 = coord.flush();
  const p2 = coord.flush();

  assert.equal(writeCalls, 1);
  assert.equal(p1, p2);
  assert.equal(coord.hasPendingState(), true);

  writeDeferred.resolve(true);
  const [ok1, ok2] = await Promise.all([p1, p2]);
  assert.equal(ok1, true);
  assert.equal(ok2, true);
  assert.equal(coord.hasPendingState(), false);
});

test("4: a change arriving during an active flush is persisted by a subsequent pass", async () => {
  const timers = createFakeTimers();
  const firstWrite = createDeferred();
  const secondWrite = createDeferred();
  let writeCalls = 0;

  const coord = createUserdataSyncCoordinator({
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    writeDomains: () => {
      writeCalls += 1;
      return writeCalls === 1 ? firstWrite.promise : secondWrite.promise;
    },
  });

  coord.schedule();
  const flushPromise = coord.flush();
  assert.equal(writeCalls, 1);

  // Mutate while first write is still in flight
  coord.schedule();
  assert.equal(coord.hasPendingState(), true);

  firstWrite.resolve(true);
  await Promise.resolve();
  await Promise.resolve();

  // Coordinator automatically runs second pass for newer generation
  assert.equal(writeCalls, 2);
  assert.equal(coord.hasPendingState(), true);

  secondWrite.resolve(true);
  const ok = await flushPromise;
  assert.equal(ok, true);
  assert.equal(coord.hasPendingState(), false);
});

test("5: failed domain write keeps synchronization pending and allows retry", async () => {
  const timers = createFakeTimers();
  let shouldFail = true;

  const coord = createUserdataSyncCoordinator({
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    writeDomains: async () => !shouldFail,
  });

  coord.schedule();
  const firstOk = await coord.flush();
  assert.equal(firstOk, false);
  assert.equal(coord.hasPendingState(), true);

  shouldFail = false;
  const retryOk = await coord.flush();
  assert.equal(retryOk, true);
  assert.equal(coord.hasPendingState(), false);
});

test("6, 7 & 10: two close requests during one flush both prevent closing and authorize one clean final close", async () => {
  const timers = createFakeTimers();
  const writeDeferred = createDeferred();
  let flushCalls = 0;
  let closeCalls = 0;

  const coord = createUserdataSyncCoordinator({
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    writeDomains: () => {
      flushCalls += 1;
      return writeDeferred.promise;
    },
  });

  let controller;
  controller = createWindowCloseFlushController({
    hasPendingSync: coord.hasPendingState,
    flushSync: coord.flush,
    closeWindow: async () => {
      closeCalls += 1;
      // Simulate Tauri firing onCloseRequested again for the programmatic close()
      let finalPrevented = false;
      await controller.handleCloseRequested({
        preventDefault: () => {
          finalPrevented = true;
        },
      });
      assert.equal(finalPrevented, false);
    },
  });

  coord.schedule();

  let prevented1 = false;
  let prevented2 = false;
  const closeReq1 = controller.handleCloseRequested({
    preventDefault: () => {
      prevented1 = true;
    },
  });
  const closeReq2 = controller.handleCloseRequested({
    preventDefault: () => {
      prevented2 = true;
    },
  });

  assert.equal(prevented1, true);
  assert.equal(prevented2, true);
  assert.equal(flushCalls, 1);
  assert.equal(closeCalls, 0);
  assert.equal(controller.isFinalCloseAuthorized(), false);

  writeDeferred.resolve(true);
  await Promise.all([closeReq1, closeReq2]);

  assert.equal(closeCalls, 1);
  assert.equal(controller.isFinalCloseAuthorized(), true);
  assert.equal(coord.hasPendingState(), false);
});

test("8: slow write exceeding 1500ms does not cause premature closure", async () => {
  const timers = createFakeTimers();
  const slowWrite = createDeferred();
  let closeCalls = 0;

  const coord = createUserdataSyncCoordinator({
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    writeDomains: () => slowWrite.promise,
  });

  const controller = createWindowCloseFlushController({
    hasPendingSync: coord.hasPendingState,
    flushSync: coord.flush,
    closeWindow: async () => {
      closeCalls += 1;
    },
  });

  coord.schedule();
  let prevented = false;
  const closePromise = controller.handleCloseRequested({
    preventDefault: () => {
      prevented = true;
    },
  });

  assert.equal(prevented, true);
  // Even if any unrelated timers fire, window must NOT close before slowWrite settles
  while (timers.fireNext()) {
    // drain any scheduled timers
  }
  await Promise.resolve();
  assert.equal(closeCalls, 0);
  assert.equal(controller.isFinalCloseAuthorized(), false);

  slowWrite.resolve(true);
  await closePromise;
  assert.equal(closeCalls, 1);
  assert.equal(controller.isFinalCloseAuthorized(), true);
});

test("9: failed flush still authorizes bounded close, reports incomplete flush, and keeps pending state", async () => {
  const timers = createFakeTimers();
  let closeCalls = 0;
  let incompleteCalls = 0;

  const coord = createUserdataSyncCoordinator({
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    writeDomains: async () => false,
  });

  const controller = createWindowCloseFlushController({
    hasPendingSync: coord.hasPendingState,
    flushSync: coord.flush,
    closeWindow: async () => {
      closeCalls += 1;
    },
    onIncompleteFlush: () => {
      incompleteCalls += 1;
    },
  });

  coord.schedule();

  let prevented1 = false;
  await controller.handleCloseRequested({
    preventDefault: () => {
      prevented1 = true;
    },
  });
  assert.equal(prevented1, true);
  assert.equal(closeCalls, 1);
  assert.equal(incompleteCalls, 1);
  assert.equal(controller.isFinalCloseAuthorized(), true);
  assert.equal(coord.hasPendingState(), true);

  // Subsequent close request passes through without preventing default
  let prevented2 = false;
  await controller.handleCloseRequested({
    preventDefault: () => {
      prevented2 = true;
    },
  });
  assert.equal(prevented2, false);
});

test("11: close-flush timeout fires deterministically, calls onIncompleteFlush, authorizes final close, and preserves pending state", async () => {
  const coordTimers = createFakeTimers();
  const closeTimers = createFakeTimers();
  const stalledWrite = createDeferred();
  let closeCalls = 0;
  let incompleteCalls = 0;

  const coord = createUserdataSyncCoordinator({
    setTimeoutFn: coordTimers.setTimeoutFn,
    clearTimeoutFn: coordTimers.clearTimeoutFn,
    writeDomains: () => stalledWrite.promise,
  });

  const controller = createWindowCloseFlushController({
    hasPendingSync: coord.hasPendingState,
    flushSync: coord.flush,
    closeWindow: async () => {
      closeCalls += 1;
    },
    onIncompleteFlush: () => {
      incompleteCalls += 1;
    },
    flushTimeoutMs: 1500,
    setTimeoutFn: closeTimers.setTimeoutFn,
    clearTimeoutFn: closeTimers.clearTimeoutFn,
  });

  coord.schedule();

  let prevented = false;
  const closePromise = controller.handleCloseRequested({
    preventDefault: () => {
      prevented = true;
    },
  });

  // Yield microtasks so Promise.race registers the 1500ms timeout
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(prevented, true);
  assert.equal(closeCalls, 0);
  assert.equal(incompleteCalls, 0);
  assert.equal(controller.isFinalCloseAuthorized(), false);
  assert.equal(closeTimers.activeCount(), 1);

  // Fire the 1500ms close-flush timeout deterministically
  assert.equal(closeTimers.fireNext(), true);
  await closePromise;

  assert.equal(incompleteCalls, 1);
  assert.equal(closeCalls, 1);
  assert.equal(controller.isFinalCloseAuthorized(), true);
  assert.equal(coord.hasPendingState(), true);

  // If the still-pending flush later resolves, pending state clears and no duplicate close/incomplete occurs
  stalledWrite.resolve(true);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(coord.hasPendingState(), false);
  assert.equal(closeCalls, 1);
  assert.equal(incompleteCalls, 1);
});

test("12: close-flush controller handles flushSync rejection without unhandled rejection", async () => {
  let closeCalls = 0;
  let incompleteCalls = 0;

  const controller = createWindowCloseFlushController({
    hasPendingSync: () => true,
    flushSync: async () => {
      throw new Error("flush boom");
    },
    closeWindow: async () => {
      closeCalls += 1;
    },
    onIncompleteFlush: () => {
      incompleteCalls += 1;
    },
  });

  let prevented = false;
  await controller.handleCloseRequested({
    preventDefault: () => {
      prevented = true;
    },
  });

  assert.equal(prevented, true);
  assert.equal(incompleteCalls, 1);
  assert.equal(closeCalls, 1);
  assert.equal(controller.isFinalCloseAuthorized(), true);
});
