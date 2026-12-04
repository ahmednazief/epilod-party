import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function installLocalStorageMock() {
  const store = new Map<string, string>();
  const mock = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: mock,
    configurable: true,
    writable: true,
  });
  return mock;
}

async function loadBundle() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-party-invites-"));
  const outFile = path.join(outDir, "bundle.mjs");
  try {
    buildSync({
      stdin: {
        contents: `
          export * from "./src/lib/presence.ts";
          export * from "./src/store/useRecentWatchersStore.ts";
          export * from "./src/store/useAppStore.ts";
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
      getOrCreateWatcherIdentity: typeof import("../src/lib/presence").getOrCreateWatcherIdentity;
      isValidWatcherId: typeof import("../src/lib/presence").isValidWatcherId;
      isValidInviteCap: typeof import("../src/lib/presence").isValidInviteCap;
      MAX_RECENT_WATCHERS: typeof import("../src/store/useRecentWatchersStore").MAX_RECENT_WATCHERS;
      useRecentWatchersStore: typeof import("../src/store/useRecentWatchersStore").useRecentWatchersStore;
      useAppStore: typeof import("../src/store/useAppStore").useAppStore;
    };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

test("watcher identity format validation and persistence", async () => {
  const storage = installLocalStorageMock();
  const mod = await loadBundle();

  assert.equal(mod.isValidWatcherId("w_0123456789abcdef01234567"), true);
  assert.equal(mod.isValidWatcherId("w_short"), false);
  assert.equal(mod.isValidInviteCap("0123456789abcdef0123456789abcdef"), true);
  assert.equal(mod.isValidInviteCap("not-hex"), false);

  const first = mod.getOrCreateWatcherIdentity();
  assert.equal(mod.isValidWatcherId(first.watcherId), true);
  assert.equal(mod.isValidInviteCap(first.inviteCap), true);
  assert.match(first.secret, /^[0-9a-f]{64}$/);

  const stored = JSON.parse(storage.getItem("ep.watcherIdentity.v1") ?? "{}");
  assert.equal(stored.watcherId, first.watcherId);

  const reloaded = await loadBundle();
  const second = reloaded.getOrCreateWatcherIdentity();
  assert.deepEqual(second, first);
});

test("useRecentWatchersStore filters invalid/self entries, caps at 24, and manages invites", async () => {
  installLocalStorageMock();
  const mod = await loadBundle();
  const self = mod.getOrCreateWatcherIdentity();
  const store = mod.useRecentWatchersStore;

  // Reject self, bad id, bad cap, or empty username
  store.getState().upsertWatcher({
    watcherId: self.watcherId,
    inviteCap: self.inviteCap,
    username: "Myself",
  });
  store.getState().upsertWatcher({
    watcherId: "bad_id",
    inviteCap: "0123456789abcdef0123456789abcdef",
    username: "Bad",
  });
  store.getState().upsertWatcher({
    watcherId: "w_aaaaaaaaaaaaaaaaaaaaaaaa",
    inviteCap: "short",
    username: "BadCap",
  });
  store.getState().upsertWatcher({
    watcherId: "w_aaaaaaaaaaaaaaaaaaaaaaaa",
    inviteCap: "0123456789abcdef0123456789abcdef",
    username: "   ",
  });
  assert.equal(store.getState().watchers.length, 0);

  // Add > MAX_RECENT_WATCHERS entries and verify ordering + cap
  for (let i = 0; i < mod.MAX_RECENT_WATCHERS + 4; i++) {
    const suffix = i.toString(16).padStart(2, "0");
    store.getState().upsertWatcher({
      watcherId: `w_${suffix.repeat(12)}`,
      inviteCap: `${suffix.repeat(16)}`,
      username: `Friend ${i}`,
      avatarId: i === 27 ? "cat" : undefined,
      roomCode: `1000${i}`,
    });
  }
  assert.equal(store.getState().watchers.length, mod.MAX_RECENT_WATCHERS);
  assert.equal(store.getState().watchers[0]?.username, "Friend 27");

  // Updating without avatarId preserves existing avatarId
  store.getState().upsertWatcher({
    watcherId: store.getState().watchers[0]!.watcherId,
    inviteCap: store.getState().watchers[0]!.inviteCap,
    username: "Friend 27 Updated",
  });
  assert.equal(store.getState().watchers[0]?.avatarId, "cat");

  // Remove watcher
  const removedId = store.getState().watchers[0]!.watcherId;
  store.getState().removeWatcher(removedId);
  assert.equal(store.getState().watchers.length, mod.MAX_RECENT_WATCHERS - 1);

  // Incoming invite enqueue, dedupe, and dismiss
  store.getState().enqueueIncomingInvite({
    inviteId: "inv-1",
    fromWatcherId: "w_bbbbbbbbbbbbbbbbbbbbbbbb",
    fromUsername: "Mina",
    roomName: "482915",
    literalRoom: false,
    sentAt: Date.now(),
  });
  assert.equal(store.getState().incomingInvites.length, 1);

  // Duplicate invite from same sender & room within cooldown is ignored
  store.getState().enqueueIncomingInvite({
    inviteId: "inv-2",
    fromWatcherId: "w_bbbbbbbbbbbbbbbbbbbbbbbb",
    fromUsername: "Mina",
    roomName: "482915",
    literalRoom: false,
    sentAt: Date.now(),
  });
  assert.equal(store.getState().incomingInvites.length, 1);

  // Muted mode blocks new invites
  store.setState({ invitesMuted: true });
  store.getState().enqueueIncomingInvite({
    inviteId: "inv-3",
    fromWatcherId: "w_cccccccccccccccccccccccc",
    fromUsername: "Omar",
    roomName: "991122",
    literalRoom: false,
    sentAt: Date.now(),
  });
  assert.equal(store.getState().incomingInvites.length, 1);

  store.getState().dismissInvite("inv-1");
  assert.equal(store.getState().incomingInvites.length, 0);
});
