import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function installMockLocalStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(k: string) {
      return store.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null;
    },
    removeItem(k: string) {
      store.delete(k);
    },
    setItem(k: string, v: string) {
      store.set(k, v);
    },
  };
  return store;
}

async function loadPlaylistStore() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-queue-"));
  const outFile = path.join(outDir, "bundle.mjs");
  try {
    buildSync({
      stdin: {
        contents: `export { usePlaylistStore } from "./src/store/usePlaylistStore.ts";`,
        resolveDir: REPO_ROOT,
        loader: "ts",
      },
      outfile: outFile,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
      logLevel: "silent",
    });
    return (await import(`${pathToFileURL(outFile).href}?t=${Date.now()}`)) as {
      usePlaylistStore: typeof import("../src/store/usePlaylistStore")["usePlaylistStore"];
    };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

test("Watch Queue deduplicates, reorders, shifts, prunes, and persists cleanly", async () => {
  const storage = installMockLocalStorage();
  const { usePlaylistStore } = await loadPlaylistStore();
  const st = usePlaylistStore.getState();

  const added = st.enqueueFiles([
    { path: "D:\\Movies\\A.mkv", fileName: "A.mkv" },
    { path: "d:\\movies\\a.mkv", fileName: "A.mkv" }, // duplicate case-insensitive
    { path: "D:\\Movies\\B.mkv", fileName: "B.mkv" },
    { path: "D:\\Movies\\C.mkv", fileName: "C.mkv" },
  ]);
  assert.equal(added, 3);
  assert.equal(usePlaylistStore.getState().queue.length, 3);
  assert.ok(storage.get("ep.queue"));

  const secondId = usePlaylistStore.getState().queue[1].id;
  usePlaylistStore.getState().moveQueueItem(secondId, -1);
  assert.equal(usePlaylistStore.getState().queue[0].fileName, "B.mkv");

  const popped = usePlaylistStore.getState().shiftQueue();
  assert.equal(popped?.fileName, "B.mkv");
  assert.equal(usePlaylistStore.getState().queue.length, 2);

  usePlaylistStore.getState().pruneMissingQueuePaths(new Set(["d:\\movies\\c.mkv"]));
  assert.equal(usePlaylistStore.getState().queue.length, 1);
  assert.equal(usePlaylistStore.getState().queue[0].fileName, "C.mkv");

  usePlaylistStore.getState().clearQueue();
  assert.equal(usePlaylistStore.getState().queue.length, 0);
});
