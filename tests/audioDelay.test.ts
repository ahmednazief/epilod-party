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

async function loadAudioDelayBundle() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-audio-delay-"));
  const outFile = path.join(outDir, "bundle.mjs");
  try {
    buildSync({
      stdin: {
        contents: `
          export * from "./src/lib/audioDelay.ts";
          export { usePlayerStore } from "./src/store/usePlayerStore.ts";
        `,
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
      clampAudioDelaySecs: typeof import("../src/lib/audioDelay").clampAudioDelaySecs;
      formatAudioDelayMs: typeof import("../src/lib/audioDelay").formatAudioDelayMs;
      loadSavedAudioDelayForFile: typeof import("../src/lib/audioDelay").loadSavedAudioDelayForFile;
      saveAudioDelayForFile: typeof import("../src/lib/audioDelay").saveAudioDelayForFile;
      usePlayerStore: typeof import("../src/store/usePlayerStore")["usePlayerStore"];
    };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

test("audioDelay clamps, formats, persists per file, and resets on new file", async () => {
  installMockLocalStorage();
  const mod = await loadAudioDelayBundle();

  assert.equal(mod.clampAudioDelaySecs(5), 2);
  assert.equal(mod.clampAudioDelaySecs(-5), -2);
  assert.equal(mod.clampAudioDelaySecs(Number.NaN), 0);
  assert.equal(mod.formatAudioDelayMs(0), "0 ms");
  assert.equal(mod.formatAudioDelayMs(0.15), "+150 ms");
  assert.equal(mod.formatAudioDelayMs(-0.2), "-200 ms");

  mod.saveAudioDelayForFile("Movie.A.mkv", 5400, 0.25);
  mod.saveAudioDelayForFile("Movie.B.mkv", 3600, -0.15);
  assert.equal(mod.loadSavedAudioDelayForFile("Movie.A.mkv", 5400), 0.25);
  assert.equal(mod.loadSavedAudioDelayForFile("Movie.B.mkv", 3600), -0.15);

  // Saving 0 clears the stored entry
  mod.saveAudioDelayForFile("Movie.A.mkv", 5400, 0);
  assert.equal(mod.loadSavedAudioDelayForFile("Movie.A.mkv", 5400), 0);

  // usePlayerStore resets audioDelaySecs on resetForNewFile
  mod.usePlayerStore.getState().setAudioDelaySecs(0.35);
  assert.equal(mod.usePlayerStore.getState().audioDelaySecs, 0.35);
  mod.usePlayerStore.getState().resetForNewFile();
  assert.equal(mod.usePlayerStore.getState().audioDelaySecs, 0);
});
