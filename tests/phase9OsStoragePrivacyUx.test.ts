import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

async function loadDiscordRpcModule(): Promise<typeof import("../src/lib/discordRpc")> {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-phase9-test-"));
  try {
    const outFile = path.join(outDir, "discordRpc.mjs");
    buildSync({
      entryPoints: [path.join(REPO_ROOT, "src/lib/discordRpc.ts")],
      outfile: outFile,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
    });
    return (await import(pathToFileURL(outFile).href)) as typeof import("../src/lib/discordRpc");
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

test("Phase 9: hashDiscordPartyId and buildDiscordPresencePayload never leak raw room codes", async () => {
  const { hashDiscordPartyId, buildDiscordPresencePayload } = await loadDiscordRpcModule();
  const roomCode = "482917";

  const idA = hashDiscordPartyId(roomCode);
  const idB = hashDiscordPartyId("  482917  ");
  assert.equal(idA, idB, "partyId must be deterministic across whitespace/case");
  assert.match(idA, /^ep-[0-9a-f]{16}$/);
  assert.equal(idA.includes(roomCode), false, "hashed partyId must not contain raw roomCode");

  const privatePayload = buildDiscordPresencePayload({
    enabled: true,
    privacy: "private",
    allowJoin: false,
    roomCode,
    hasPassword: false,
    roomLocked: false,
    participantCount: 3,
    fileName: "Private.Movie.2025.1080p.mkv",
    loaded: true,
    paused: false,
    positionSecs: 120,
    durationSecs: 5400,
  });
  assert.ok(privatePayload);
  assert.equal(privatePayload.partyId, idA);
  assert.equal(privatePayload.partyId?.includes(roomCode), false);
  assert.equal(privatePayload.joinSecret, undefined);
  assert.equal(privatePayload.details, "In a Watch Party");

  const fullNoFilePayload = buildDiscordPresencePayload({
    enabled: true,
    privacy: "full",
    allowJoin: true,
    roomCode,
    hasPassword: false,
    roomLocked: false,
    participantCount: 2,
    fileName: null,
    loaded: true,
    paused: false,
    positionSecs: 120,
    durationSecs: 5400,
  });
  assert.ok(fullNoFilePayload);
  assert.equal(fullNoFilePayload.partyId, idA);
  assert.equal(fullNoFilePayload.details, "In a Watch Party Lounge");
  assert.equal(fullNoFilePayload.joinSecret, `epilod-join:${roomCode}`);

  const lockedPayload = buildDiscordPresencePayload({
    enabled: true,
    privacy: "full",
    allowJoin: true,
    roomCode,
    hasPassword: true,
    roomLocked: false,
    participantCount: 2,
    fileName: "Movie.2025.mkv",
    loaded: true,
    paused: false,
    positionSecs: 120,
    durationSecs: 5400,
  });
  assert.equal(lockedPayload?.joinSecret, undefined);
});

test("Phase 9: WatchRoom, tray.rs, and power.rs enforce privacy, graceful tray shutdown, and single-thread keep-awake", () => {
  const watchRoom = readRepoFile("src/components/WatchRoom.tsx");
  assert.match(watchRoom, /fileName:\s*appNow\.hashFilenames\s*\?\s*null\s*:\s*(?:appNow\.selectedFileName|rpcMedia\.fileName)/);

  const trayRs = readRepoFile("src-tauri/src/tray.rs");
  assert.match(trayRs, /invalidate_last_rect\(\)/);
  assert.match(trayRs, /win\.emit\("window:\/\/restored"/);
  const quitIdx = trayRs.indexOf('"tray_quit" =>');
  assert.ok(quitIdx > 0, "tray.rs must handle tray_quit");
  const quitSlice = trayRs.slice(quitIdx, quitIdx + 2400);
  assert.match(quitSlice, /state\.voice\.shutdown\(\)/);
  assert.match(quitSlice, /state\.discord_rpc\.shutdown\(\)/);
  assert.match(quitSlice, /persist_queue_bounded\(\)/);
  assert.match(quitSlice, /state\.mpv\.stop_sync_for_exit\(\)/);
  assert.match(quitSlice, /TOAST_WINDOW_LABEL/);
  assert.ok(
    quitSlice.indexOf("state.mpv.stop_sync_for_exit()") < quitSlice.indexOf("handle.exit(0)"),
    "tray_quit must tear down mpv before calling handle.exit(0)",
  );

  const powerRs = readRepoFile("src-tauri/src/power.rs");
  assert.match(powerRs, /"epilod-keep-awake"/);
  assert.match(powerRs, /mpsc::channel::<bool>\(\)/);
});
