import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import type { Participant } from "../src/lib/syncplay";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

async function loadWatchSyncUxBundle() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-watch-sync-ux-"));
  const outFile = path.join(outDir, "bundle.mjs");
  try {
    await build({
      stdin: {
        contents: `
          export { analyzePartyFileMismatch } from "./src/lib/fileMismatch.ts";
          export { maskPeerDisplayName } from "./src/lib/syncController.ts";
          export { formatWaitingForNotReadyPill } from "./src/lib/syncReady.ts";
          export { useAppStore } from "./src/store/useAppStore.ts";
        `,
        resolveDir: REPO_ROOT,
        loader: "ts",
      },
      outfile: outFile,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
      plugins: [
        {
          name: "stub-react-dom",
          setup(build) {
            build.onResolve({ filter: /^react-dom$/ }, () => ({
              path: "react-dom",
              namespace: "react-stub",
            }));
            build.onLoad({ filter: /.*/, namespace: "react-stub" }, () => ({
              contents: "export const createPortal = (x) => x; export const flushSync = (fn) => fn(); export default { createPortal, flushSync };",
              loader: "js",
            }));
          },
        },
      ],
    });
    return (await import(pathToFileURL(outFile).href)) as {
      analyzePartyFileMismatch: typeof import("../src/lib/fileMismatch").analyzePartyFileMismatch;
      maskPeerDisplayName: typeof import("../src/lib/syncController").maskPeerDisplayName;
      formatWaitingForNotReadyPill: typeof import("../src/lib/syncReady").formatWaitingForNotReadyPill;
      useAppStore: typeof import("../src/store/useAppStore")["useAppStore"];
    };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

function makeParticipant(overrides: Partial<Participant> & { username: string }): Participant {
  return {
    room: "party",
    position: 0,
    fileName: null,
    fileDuration: null,
    isReady: true,
    isController: false,
    fileMatch: "matched",
    ...overrides,
  };
}

test("maskPeerDisplayName, waiting pill, and file mismatch respect hideParticipants in EN/AR", async () => {
  const { analyzePartyFileMismatch, maskPeerDisplayName, formatWaitingForNotReadyPill, useAppStore } =
    await loadWatchSyncUxBundle();
  const setLocale = (loc: "en" | "ar") => useAppStore.getState().setLocale(loc);

  assert.equal(maskPeerDisplayName("Alice", false, false, "Bob"), "Alice");
  assert.equal(maskPeerDisplayName("Bob", false, true, "Bob"), "Bob");
  assert.equal(maskPeerDisplayName("Alice", true, false, "Bob"), "Friend");
  assert.equal(maskPeerDisplayName("Alice", true, true, "Bob"), "صديق");
  assert.equal(maskPeerDisplayName("Bob", true, false, "bob"), "You");
  assert.equal(maskPeerDisplayName("Bob", true, true, "bob"), "أنت");

  setLocale("en");
  assert.equal(formatWaitingForNotReadyPill(["Alice"], false), "Waiting · Alice is not ready");
  assert.equal(formatWaitingForNotReadyPill(["Alice"], true), "Waiting for everyone to be ready");
  setLocale("ar");
  assert.equal(formatWaitingForNotReadyPill(["Alice"], true), "بانتظار جاهزية الجميع");

  setLocale("en");
  const diffMismatch = analyzePartyFileMismatch({
    syncConnected: true,
    localUsername: "Me",
    localLoaded: true,
    localFileName: "Movie.A.mkv",
    hideParticipants: true,
    participants: [
      makeParticipant({ username: "Me", isController: true, fileName: "Movie.A.mkv", fileDuration: 7200 }),
      makeParticipant({ username: "SecretPeer", fileName: "Movie.B.mkv", fileDuration: 7200, fileMatch: "differentFile" }),
    ],
  });
  assert.ok(diffMismatch);
  assert.equal(diffMismatch.message.includes("SecretPeer"), false);
  assert.equal(diffMismatch.peerChipOwner, "Friend");

  setLocale("ar");
  const notOpenMismatch = analyzePartyFileMismatch({
    syncConnected: true,
    localUsername: "Me",
    localLoaded: false,
    localFileName: null,
    hideParticipants: true,
    participants: [
      makeParticipant({ username: "SecretPeer", isController: true, fileName: "Episode.S01E01.mkv", fileDuration: 1440 }),
    ],
  });
  assert.ok(notOpenMismatch);
  assert.equal(notOpenMismatch.message.includes("SecretPeer"), false);
  setLocale("en");
});
