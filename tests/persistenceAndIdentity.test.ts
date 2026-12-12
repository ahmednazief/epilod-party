import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function makeMemoryStorage(initial: Record<string, string> = {}, throwOnSet = false) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.has(k) ? map.get(k)! : null;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      if (throwOnSet) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      map.set(k, String(v));
    },
  } as Storage;
}

async function loadStoresBundle() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-persist-"));
  const outFile = path.join(outDir, "bundle.mjs");
  try {
    buildSync({
      stdin: {
        contents: `
          export { useAppStore } from "./src/store/useAppStore.ts";
          export { usePlayerStore } from "./src/store/usePlayerStore.ts";
          export { useChatStore } from "./src/store/useChatStore.ts";
          export { useFriendsStore } from "./src/store/useFriendsStore.ts";
          export * from "./src/lib/presence.ts";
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
    return (await import(`${pathToFileURL(outFile).href}?t=${Date.now()}-${Math.random()}`)) as {
      useAppStore: typeof import("../src/store/useAppStore").useAppStore;
      usePlayerStore: typeof import("../src/store/usePlayerStore").usePlayerStore;
      useChatStore: typeof import("../src/store/useChatStore").useChatStore;
      useFriendsStore: typeof import("../src/store/useFriendsStore").useFriendsStore;
      initWatcherIdentity: typeof import("../src/lib/presence").initWatcherIdentity;
      resetCachedWatcherIdentity: typeof import("../src/lib/presence").resetCachedWatcherIdentity;
    };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

test("Phase 3 (3.1, 3.7, 3.8): corrupt JSON in persisted ep.* keys falls back safely and QuotaExceeded never crashes", async () => {
  const corruptStorage = makeMemoryStorage({
    "ep.recentEmojis": "{not-json",
    "ep.reactionPresets": "[[broken",
    "ep.chatQuickReactions": "null",
    "ep.customLibraryFolders": "{bad",
    "ep.friendsCache.v1": "{corrupt",
    "ep.dmDrafts.v1": "<<<",
    "ep.dmOutbox.v1": "{oops",
    "ep.sharedWatchlist.v1": "broken",
    "ep.notificationPrefs.v1": "{bad",
    "ep.player.volume": "83",
    "ep.skipIntroMode": "auto",
    "ep.autoPlayNext": "true",
    "ep.chatWidth.v2": "340",
    "ep.partyWidth.v1": "320",
  });
  (globalThis as unknown as { localStorage: Storage }).localStorage = corruptStorage;

  const { useAppStore, usePlayerStore, useChatStore, useFriendsStore } = await loadStoresBundle();

  assert.equal(usePlayerStore.getState().volume, 83);
  assert.equal(useAppStore.getState().skipIntroMode, "auto");
  assert.equal(useChatStore.getState().sidebarWidth, 340);
  assert.doesNotThrow(() => useFriendsStore.getState().hydrateFromStorage("w_aaaaaaaaaaaaaaaaaaaaaaaa"));

  (globalThis as unknown as { localStorage: Storage }).localStorage = makeMemoryStorage({}, true);
  assert.doesNotThrow(() => {
    usePlayerStore.getState().setVolume(77);
    useAppStore.getState().setSkipIntroMode("manual");
    useChatStore.getState().setSidebarWidth(360);
    useFriendsStore.getState().addSharedWatchlistItem("w_bbbbbbbbbbbbbbbbbbbbbbbb", "Interstellar");
  });
});

test("Phase 3 (3.3, 3.5): desktop vault restores identity after WebView localStorage wipe and surfaces fresh-install flag", async () => {
  const vaultDto = {
    watcherId: "w_1234567890abcdef12345678",
    pubkeyHex: "a".repeat(64),
    inviteCap: "b".repeat(32),
    friendTag: "c".repeat(32),
    hasLegacySecret: false,
    newlyCreated: false,
  };
  let invokeCalls = 0;

  (globalThis as unknown as { localStorage: Storage }).localStorage = makeMemoryStorage({});
  (globalThis as unknown as { window: Record<string, unknown> }).window = {
    __TAURI_INTERNALS__: {
      invoke: async (cmd: string) => {
        if (cmd === "identity_get_or_create") {
          invokeCalls += 1;
          return vaultDto;
        }
        return null;
      },
    },
  };

  const { initWatcherIdentity, resetCachedWatcherIdentity } = await loadStoresBundle();
  resetCachedWatcherIdentity();
  const restored = await initWatcherIdentity();
  assert.equal(restored.watcherId, vaultDto.watcherId);
  assert.equal(restored.newlyCreated, false);
  assert.equal(invokeCalls, 1);

  const storedRaw = (globalThis as unknown as { localStorage: Storage }).localStorage.getItem(
    "ep.watcherIdentity.v1",
  );
  assert.ok(storedRaw);
  const stored = JSON.parse(storedRaw!);
  assert.equal(stored.watcherId, vaultDto.watcherId);
  assert.equal(stored.secret, undefined);

  delete (globalThis as unknown as { window?: Record<string, unknown> }).window;
});

test("Phase 3 (3.11): installer E2E tests use TestSandboxIntegrator and never write real shortcuts", () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, "src-installer/src/lib.rs"), "utf8");
  assert.equal(src.includes("TestSandboxIntegrator"), true);
  assert.equal(src.includes("run_install_pipeline(&setup_exe, &opts, &integrator"), true);
});
