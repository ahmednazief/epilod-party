import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { transformSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8").replace(/\r\n/g, "\n");
}

function loadMeasurePhysicalRect(): (el: { getBoundingClientRect: () => DOMRect }) => {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const src = readRepoFile("src/lib/useViewportRect.ts");
  const start = src.indexOf("export function measurePhysicalRect(");
  const end = src.indexOf("\nexport function useViewportRect(");
  assert.ok(start >= 0 && end > start, "Could not locate measurePhysicalRect");
  const js = transformSync(src.slice(start, end).replace(/^export\s+/, ""), {
    loader: "ts",
    target: "es2022",
  }).code;
  return new Function(`${js}\nreturn measurePhysicalRect;`)();
}

test("P1-1: measurePhysicalRect converts fractional DPR rects to integer physical pixels and WatchRoom reconcile uses it", () => {
  const prevWindow = (globalThis as { window?: { devicePixelRatio?: number } }).window;
  try {
    (globalThis as { window?: { devicePixelRatio?: number } }).window = {
      devicePixelRatio: 1.25,
    };
    const measurePhysicalRect = loadMeasurePhysicalRect();
    const rect = measurePhysicalRect({
      getBoundingClientRect: () =>
        ({ left: 10.3, top: 20.6, width: 1000.4, height: 562.7 }) as DOMRect,
    });
    assert.deepEqual(rect, {
      x: Math.round(10.3 * 1.25),
      y: Math.round(20.6 * 1.25),
      width: Math.round(1000.4 * 1.25),
      height: Math.round(562.7 * 1.25),
    });
    for (const v of Object.values(rect)) {
      assert.equal(Number.isInteger(v), true);
    }
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: { devicePixelRatio?: number } }).window = prevWindow;
    }
  }

  const watchRoom = readRepoFile("src/components/WatchRoom.tsx");
  assert.match(
    watchRoom,
    /const r = measurePhysicalRect\(el\);\s*if \(r\.width > 1 && r\.height > 1\) \{\s*viewportTrackerRef\.current\.planResize\(r\);\s*await safeMpvCall\(mpvResize\(r, true\), "reconcile:mpvResize"\);/,
  );
});

test("P1-2: serialized error mpvStop cannot kill a newer active or started mpv session", async () => {
  let queue: Promise<void> = Promise.resolve();
  const enqueue = <T,>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  let mpvLifecycleActive = false;
  let mpvStarted = false;
  const events: string[] = [];

  // Simulate error path enqueueing guarded stop, followed by newer Retry Player start.
  const errStopPromise = enqueue(async () => {
    if (mpvLifecycleActive || mpvStarted) {
      events.push("errStop:skipped");
      return;
    }
    events.push("errStop:executed");
  });

  // Newer start succeeds concurrently after flipping lifecycle active first.
  const retryStartPromise = enqueue(async () => {
    mpvLifecycleActive = true;
    mpvStarted = true;
    events.push("retryStart:ok");
  });

  await Promise.all([errStopPromise, retryStartPromise]);
  assert.equal(mpvStarted, true);
  assert.deepEqual(events, ["errStop:executed", "retryStart:ok"]);

  // Now simulate when newer start already became active before queued error stop runs.
  events.length = 0;
  const lateErrStop = enqueue(async () => {
    if (mpvLifecycleActive || mpvStarted) {
      events.push("lateErrStop:skipped");
      return;
    }
    events.push("lateErrStop:executed");
  });
  await lateErrStop;
  assert.deepEqual(events, ["lateErrStop:skipped"]);
  assert.equal(mpvStarted, true);

  const watchRoom = readRepoFile("src/components/WatchRoom.tsx");
  assert.match(
    watchRoom,
    /void enqueueMpvLifecycle\(async \(\) => \{\s*if \(mpvLifecycleActiveRef\.current \|\| mpvStartedRef\.current\) return;\s*await mpvStop\(\)\.catch\(\(\) => \{\}\);\s*\}\);/,
  );
});

test("P2-6: loadP2pStreamIntoMpv calls failPreDispatchLoad only on pre-dispatch failure", async () => {
  const src = readRepoFile("src/lib/seekCoalesce.ts");
  const js = transformSync(src.replace(/\bexport\s+/g, ""), {
    loader: "ts",
    target: "es2022",
  }).code;
  const createGuard = new Function(`${js}\nreturn createMpvLoadLifecycleGuard;`)();

  const guard = createGuard();
  const gen = guard.beginLoad();
  assert.equal(guard.getState().loading, true);
  const failed = guard.failPreDispatchLoad(gen, "Failed starting stream.");
  assert.equal(failed, true);
  assert.equal(guard.getState().loading, false);
  assert.equal(guard.getState().mediaOpen, false);
  assert.equal(guard.getState().playerError, "Failed starting stream.");

  const watchRoom = readRepoFile("src/components/WatchRoom.tsx");
  assert.match(
    watchRoom,
    /backendLoadDispatched = true;[\s\S]*?if \(lifecycleGen !== null && !backendLoadDispatched\) \{[\s\S]*?loadLifecycleGuardRef\.current\.failPreDispatchLoad\(lifecycleGen, msg\);/,
  );
});
