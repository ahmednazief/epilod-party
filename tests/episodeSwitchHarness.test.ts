import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

async function loadEpisodeBundle() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-ep-harness-"));
  const outFile = path.join(outDir, "bundle.mjs");
  try {
    buildSync({
      stdin: {
        contents: `
          export * from "./src/lib/autoNext.ts";
          export * from "./src/lib/fileMismatch.ts";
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
      resolveFollowPartyEpisode: typeof import("../src/lib/autoNext").resolveFollowPartyEpisode;
      canTriggerAutoNextOnEof: typeof import("../src/lib/autoNext").canTriggerAutoNextOnEof;
      resolveEpisodeLoadSyncPlan: typeof import("../src/lib/autoNext").resolveEpisodeLoadSyncPlan;
      resolveAutoOpenPartyMedia: typeof import("../src/lib/fileMismatch").resolveAutoOpenPartyMedia;
      analyzePartyFileMismatch: typeof import("../src/lib/fileMismatch").analyzePartyFileMismatch;
      updatePeerFileObservations: typeof import("../src/lib/fileMismatch").updatePeerFileObservations;
    };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

function makePlaylist(count = 5) {
  return Array.from({ length: count }, (_, i) => ({
    id: `ep-${i + 1}`,
    path: `D:\\Series\\Show.S01E0${i + 1}.mkv`,
    fileName: `Show.S01E0${i + 1}.mkv`,
    cleanTitle: `Show`,
    episodeBadge: `S01E0${i + 1}`,
    durationSecs: 1440,
  }));
}

interface SimClient {
  name: string;
  playlistIndex: number;
  loadInFlight: boolean;
  loadCompleteAtMs: number;
  pendingIndex: number | null;
  previousPeerFile: string | null;
  justAdvancedFromPath: string | null;
  recentLocalSwitches: Array<{ path: string; atMs: number; trigger: "manual" | "autoNext" | "follow" }>;
  recentFollowTimestamps: number[];
  peerFileObservations: Map<string, { fileName: string; observedAtMs: number }>;
  handledAutoOpenKeys: Set<string>;
  loads: number[];
}

function makeClient(name: string, initialIdx = 0): SimClient {
  return {
    name,
    playlistIndex: initialIdx,
    loadInFlight: false,
    loadCompleteAtMs: 0,
    pendingIndex: null,
    previousPeerFile: null,
    justAdvancedFromPath: null,
    recentLocalSwitches: [],
    recentFollowTimestamps: [],
    peerFileObservations: new Map(),
    handledAutoOpenKeys: new Set(),
    loads: [],
  };
}

test("Phase 1 (1.1, 1.3): 2-client episode switch converges in <=1 load per client even under 1500ms latency", async () => {
  const m = await loadEpisodeBundle();
  const playlist = makePlaylist(5);

  for (const netDelayMs of [0, 300, 1500]) {
    const a = makeClient("Alice", 0);
    const b = makeClient("Bob", 0);
    const roomBroadcastAt: Record<string, { fileName: string; atMs: number }> = {
      Alice: { fileName: playlist[0].fileName, atMs: 0 },
      Bob: { fileName: playlist[0].fileName, atMs: 0 },
    };

    const startSwitch = (c: SimClient, idx: number, trigger: "manual" | "autoNext" | "follow", nowMs: number) => {
      const prevPath = playlist[c.playlistIndex].path;
      if (prevPath !== playlist[idx].path) {
        c.justAdvancedFromPath = prevPath;
        c.recentLocalSwitches.push({ path: prevPath, atMs: nowMs, trigger });
      }
      c.recentLocalSwitches.push({ path: playlist[idx].path, atMs: nowMs, trigger });
      c.recentLocalSwitches = c.recentLocalSwitches.filter((sw) => nowMs - sw.atMs < 20_000).slice(-12);
      c.playlistIndex = idx;
      c.loadInFlight = true;
      c.pendingIndex = idx;
      c.loadCompleteAtMs = nowMs + 350;
      c.loads.push(idx);
    };

    // Alice triggers Auto-Next to Ep 2 at t=100ms
    startSwitch(a, 1, "autoNext", 100);

    for (let t = 100; t <= 12_000; t += 100) {
      for (const c of [a, b]) {
        if (c.loadInFlight && t >= c.loadCompleteAtMs) {
          c.loadInFlight = false;
          c.pendingIndex = null;
          roomBroadcastAt[c.name] = { fileName: playlist[c.playlistIndex].fileName, atMs: t + netDelayMs };
        }
      }

      const participants = [a, b].map((c) => {
        const bcast = roomBroadcastAt[c.name];
        const visibleFile = t >= bcast.atMs ? bcast.fileName : playlist[0].fileName;
        return {
          username: c.name,
          fileName: visibleFile,
          durationSecs: 1440,
          isReady: !c.loadInFlight,
          isController: false,
        };
      });

      for (const c of [a, b]) {
        c.peerFileObservations = m.updatePeerFileObservations(c.peerFileObservations, participants, c.name, t);
        const follow = m.resolveFollowPartyEpisode({
          syncConnected: true,
          followPartyEpisode: true,
          participants,
          localUsername: c.name,
          playlistItems: playlist,
          playlistIndex: c.playlistIndex,
          loadInFlight: c.loadInFlight,
          previousPeerFile: c.previousPeerFile,
          justAdvancedFromPath: c.justAdvancedFromPath,
          hasControllers: false,
          localIsController: false,
          recentLocalSwitches: c.recentLocalSwitches,
          recentFollowTimestamps: c.recentFollowTimestamps,
          nowMs: t,
        });
        c.previousPeerFile = follow.nextPeerFile;
        if (follow.action === "follow") {
          c.recentFollowTimestamps.push(t);
          startSwitch(c, follow.targetIndex, "follow", t);
          continue;
        }

        const mismatch = m.analyzePartyFileMismatch({
          syncConnected: true,
          localFileName: playlist[c.playlistIndex].fileName,
          localFilePath: playlist[c.playlistIndex].path,
          localDurationSecs: 1440,
          localLoaded: !c.loadInFlight,
          localLoading: c.loadInFlight,
          localUsername: c.name,
          participants,
          playlistItems: playlist,
          localMatches: [],
          searchingLocalMatches: false,
          roomControl: { mode: "free", host: null, controllers: [] } as never,
        });
        const latestSwitchAt =
          c.recentLocalSwitches.length > 0 ? c.recentLocalSwitches[c.recentLocalSwitches.length - 1].atMs : null;
        const autoOpen = m.resolveAutoOpenPartyMedia({
          mode: "auto",
          syncConnected: true,
          loadInFlight: c.loadInFlight,
          mismatch,
          localMatches: [],
          searchingLocalMatches: false,
          participants,
          localUsername: c.name,
          hostControlActive: false,
          localIsController: false,
          controllers: [],
          peerFileObservations: c.peerFileObservations,
          handledAutoOpenKeys: c.handledAutoOpenKeys,
          lastLocalManualOpenAtMs: latestSwitchAt,
          lastLocalCloseAtMs: null,
        });
        if (autoOpen.action === "openPlaylist") {
          const targetLower = playlist[autoOpen.index].path.toLowerCase();
          const recentlyVisited = c.recentLocalSwitches.some(
            (sw) => t - sw.atMs < 15_000 && sw.path.toLowerCase() === targetLower,
          );
          if (!recentlyVisited) {
            c.handledAutoOpenKeys.add(autoOpen.autoOpenKey);
            startSwitch(c, autoOpen.index, "follow", t);
          }
        }
      }
    }

    assert.equal(a.playlistIndex, 1, `netDelay=${netDelayMs}: Alice must settle on Ep 2`);
    assert.equal(b.playlistIndex, 1, `netDelay=${netDelayMs}: Bob must settle on Ep 2`);
    assert.deepEqual(a.loads, [1], `netDelay=${netDelayMs}: Alice must load Ep 2 exactly once`);
    assert.deepEqual(b.loads, [1], `netDelay=${netDelayMs}: Bob must load Ep 2 exactly once`);
  }
});

test("Phase 1 (1.6, 1.8): WatchRoom skips async introCancelDetect during episode transition and suppresses redundant switch toasts", () => {
  const watchRoom = fs.readFileSync(path.join(REPO_ROOT, "src/components/WatchRoom.tsx"), "utf8");
  assert.equal(
    watchRoom.includes("if (!segmentDetectEnabled || !selectedFilePath) {\n        void introCancelDetect();") ||
      watchRoom.includes("if (!segmentDetectEnabled || !selectedFilePath) {\r\n        void introCancelDetect();"),
    true,
  );
  assert.equal(watchRoom.includes('pushNote("info", `Up next:'), false);
  assert.equal(watchRoom.includes("Following ${decision.leaderUsername} to"), false);
});

test("Phase 1 (1.2): simultaneous switch (Alice->Ep2, Bob->Ep3 within 150ms) converges to deterministic winner without swap loop", async () => {
  const m = await loadEpisodeBundle();
  const playlist = makePlaylist(5);
  const a = makeClient("Alice", 0);
  const b = makeClient("Bob", 0);
  const roomBroadcastAt: Record<string, { fileName: string; atMs: number }> = {
    Alice: { fileName: playlist[0].fileName, atMs: 0 },
    Bob: { fileName: playlist[0].fileName, atMs: 0 },
  };
  const startSwitch = (c: SimClient, idx: number, trigger: "manual" | "autoNext" | "follow", nowMs: number) => {
    const prevPath = playlist[c.playlistIndex].path;
    if (prevPath !== playlist[idx].path) {
      c.justAdvancedFromPath = prevPath;
      c.recentLocalSwitches.push({ path: prevPath, atMs: nowMs, trigger });
    }
    c.recentLocalSwitches.push({ path: playlist[idx].path, atMs: nowMs, trigger });
    c.recentLocalSwitches = c.recentLocalSwitches.filter((sw) => nowMs - sw.atMs < 20_000).slice(-12);
    c.playlistIndex = idx;
    c.loadInFlight = true;
    c.loadCompleteAtMs = nowMs + 350;
    c.loads.push(idx);
  };

  startSwitch(a, 1, "manual", 100);
  startSwitch(b, 2, "manual", 250);

  for (let t = 100; t <= 15_000; t += 100) {
    for (const c of [a, b]) {
      if (c.loadInFlight && t >= c.loadCompleteAtMs) {
        c.loadInFlight = false;
        roomBroadcastAt[c.name] = { fileName: playlist[c.playlistIndex].fileName, atMs: t + 300 };
      }
    }
    const participants = [a, b].map((c) => {
      const bcast = roomBroadcastAt[c.name];
      const visibleFile = t >= bcast.atMs ? bcast.fileName : playlist[0].fileName;
      return { username: c.name, fileName: visibleFile, durationSecs: 1440, isReady: !c.loadInFlight, isController: false };
    });
    for (const c of [a, b]) {
      const follow = m.resolveFollowPartyEpisode({
        syncConnected: true,
        followPartyEpisode: true,
        participants,
        localUsername: c.name,
        playlistItems: playlist,
        playlistIndex: c.playlistIndex,
        loadInFlight: c.loadInFlight,
        previousPeerFile: c.previousPeerFile,
        justAdvancedFromPath: c.justAdvancedFromPath,
        hasControllers: false,
        localIsController: false,
        recentLocalSwitches: c.recentLocalSwitches,
        recentFollowTimestamps: c.recentFollowTimestamps,
        nowMs: t,
      });
      c.previousPeerFile = follow.nextPeerFile;
      if (follow.action === "follow") {
        c.recentFollowTimestamps.push(t);
        startSwitch(c, follow.targetIndex, "follow", t);
      }
    }
  }

  assert.equal(a.playlistIndex, b.playlistIndex, `Must converge to same episode (A=${a.playlistIndex}, B=${b.playlistIndex})`);
  assert.ok(a.loads.length <= 2 && b.loads.length <= 2, `Too many loads: A=${a.loads}, B=${b.loads}`);
});

test("Phase 1 (1.4): peer disconnect during loadInFlight and reconnect converges without snap-back", async () => {
  const m = await loadEpisodeBundle();
  const playlist = makePlaylist(5);
  const a = makeClient("Alice", 0);
  const b = makeClient("Bob", 0);

  a.playlistIndex = 1;
  a.loadInFlight = true;
  a.justAdvancedFromPath = playlist[0].path;
  a.recentLocalSwitches = [
    { path: playlist[0].path, atMs: 100, trigger: "manual" },
    { path: playlist[1].path, atMs: 100, trigger: "manual" },
  ];

  // Peer disconnects while Alice is loading Ep 2
  const dropRes = m.resolveFollowPartyEpisode({
    syncConnected: false,
    followPartyEpisode: true,
    participants: [],
    localUsername: "Alice",
    playlistItems: playlist,
    playlistIndex: a.playlistIndex,
    loadInFlight: a.loadInFlight,
    previousPeerFile: a.previousPeerFile,
    justAdvancedFromPath: a.justAdvancedFromPath,
    hasControllers: false,
    localIsController: false,
    recentLocalSwitches: a.recentLocalSwitches,
    nowMs: 300,
  });
  assert.equal(dropRes.action, "noop");
  a.previousPeerFile = dropRes.nextPeerFile;

  // Alice finishes loading Ep 2 and Bob reconnects still announcing Ep 1
  a.loadInFlight = false;
  const aliceAfterReconnect = m.resolveFollowPartyEpisode({
    syncConnected: true,
    followPartyEpisode: true,
    participants: [
      { username: "Alice", fileName: playlist[1].fileName, durationSecs: 1440, isReady: true, isController: false },
      { username: "Bob", fileName: playlist[0].fileName, durationSecs: 1440, isReady: true, isController: false },
    ],
    localUsername: "Alice",
    playlistItems: playlist,
    playlistIndex: a.playlistIndex,
    loadInFlight: false,
    previousPeerFile: a.previousPeerFile,
    justAdvancedFromPath: a.justAdvancedFromPath,
    hasControllers: false,
    localIsController: false,
    recentLocalSwitches: a.recentLocalSwitches,
    nowMs: 1800,
  });
  assert.equal(aliceAfterReconnect.action, "noop", "Alice must not snap back to Bob's stale Ep 1");

  // Bob follows Alice to Ep 2
  const bobFollow = m.resolveFollowPartyEpisode({
    syncConnected: true,
    followPartyEpisode: true,
    participants: [
      { username: "Alice", fileName: playlist[1].fileName, durationSecs: 1440, isReady: true, isController: false },
      { username: "Bob", fileName: playlist[0].fileName, durationSecs: 1440, isReady: true, isController: false },
    ],
    localUsername: "Bob",
    playlistItems: playlist,
    playlistIndex: b.playlistIndex,
    loadInFlight: false,
    previousPeerFile: b.previousPeerFile,
    hasControllers: false,
    localIsController: false,
    nowMs: 1800,
  });
  assert.equal(bobFollow.action, "follow");
  assert.equal(bobFollow.targetIndex, 1);
});

test("Phase 1 (1.5): rapid 10x next-episode burst settles cleanly on final episode", async () => {
  const m = await loadEpisodeBundle();
  const longPlaylist = makePlaylist(12);
  const a = makeClient("Alice", 0);
  const b = makeClient("Bob", 0);
  const bcast: Record<string, { fileName: string; atMs: number }> = {
    Alice: { fileName: longPlaylist[0].fileName, atMs: 0 },
    Bob: { fileName: longPlaylist[0].fileName, atMs: 0 },
  };

  for (let step = 1; step <= 10; step++) {
    const t = step * 100;
    const prevPath = longPlaylist[a.playlistIndex].path;
    a.justAdvancedFromPath = prevPath;
    a.recentLocalSwitches.push({ path: prevPath, atMs: t, trigger: "manual" });
    a.playlistIndex = step;
    a.recentLocalSwitches.push({ path: longPlaylist[step].path, atMs: t, trigger: "manual" });
    a.recentLocalSwitches = a.recentLocalSwitches.slice(-12);
    a.loadInFlight = true;
    a.loadCompleteAtMs = t + 250;
    a.loads.push(step);
  }

  for (let t = 1100; t <= 12_000; t += 100) {
    for (const c of [a, b]) {
      if (c.loadInFlight && t >= c.loadCompleteAtMs) {
        c.loadInFlight = false;
        bcast[c.name] = { fileName: longPlaylist[c.playlistIndex].fileName, atMs: t + 200 };
      }
    }
    const participants = [a, b].map((c) => ({
      username: c.name,
      fileName: t >= bcast[c.name].atMs ? bcast[c.name].fileName : longPlaylist[0].fileName,
      durationSecs: 1440,
      isReady: !c.loadInFlight,
      isController: false,
    }));
    for (const c of [a, b]) {
      const res = m.resolveFollowPartyEpisode({
        syncConnected: true,
        followPartyEpisode: true,
        participants,
        localUsername: c.name,
        playlistItems: longPlaylist,
        playlistIndex: c.playlistIndex,
        loadInFlight: c.loadInFlight,
        previousPeerFile: c.previousPeerFile,
        justAdvancedFromPath: c.justAdvancedFromPath,
        hasControllers: false,
        localIsController: false,
        recentLocalSwitches: c.recentLocalSwitches,
        recentFollowTimestamps: c.recentFollowTimestamps,
        nowMs: t,
      });
      c.previousPeerFile = res.nextPeerFile;
      if (res.action === "follow") {
        c.recentFollowTimestamps.push(t);
        c.playlistIndex = res.targetIndex;
        c.loadInFlight = true;
        c.loadCompleteAtMs = t + 250;
        c.loads.push(res.targetIndex);
      }
    }
  }

  assert.equal(a.playlistIndex, 10);
  assert.equal(b.playlistIndex, 10);
  assert.ok(b.loads.length <= 2, `Bob should settle in <=2 loads, got ${b.loads}`);
});

test("Phase 1 (1.7): EOF auto-next deduplicates bursts and resets room playhead once", async () => {
  const m = await loadEpisodeBundle();
  const playlist = makePlaylist(5);
  // First EOF accepted, immediate duplicate EOFs for same loadGen rejected
  assert.deepEqual(
    m.canTriggerAutoNextOnEof({
      autoPlayNext: true,
      currentIndex: 0,
      itemsLength: playlist.length,
      loadInFlight: false,
      eofHandledForGen: 0,
      currentLoadGen: 1,
      lockedForLocalUser: false,
      items: playlist,
    }),
    { advance: true, nextIndex: 1 },
  );
  assert.deepEqual(
    m.canTriggerAutoNextOnEof({
      autoPlayNext: true,
      currentIndex: 0,
      itemsLength: playlist.length,
      loadInFlight: false,
      eofHandledForGen: 1,
      currentLoadGen: 1,
      lockedForLocalUser: false,
      items: playlist,
    }),
    { advance: false, nextIndex: null },
  );
  // First arriver resets room playhead to 0, follower joins live peer
  const firstPlan = m.resolveEpisodeLoadSyncPlan({
    roomCode: "ROOM1",
    syncConnected: true,
    targetFileName: playlist[1].fileName,
    targetPath: playlist[1].path,
    targetDurationSecs: 1440,
    playlistItems: playlist,
    participants: [
      { username: "Alice", fileName: playlist[0].fileName, fileDuration: 1440, isReady: true, isController: false },
      { username: "Bob", fileName: playlist[0].fileName, fileDuration: 1440, isReady: true, isController: false },
    ],
    localUsername: "Alice",
    trigger: "autoNext",
    hadPreviousFile: true,
  });
  assert.equal(firstPlan.shouldResetRoomToZero, true);
  assert.equal(firstPlan.compatiblePeerCount, 0);

  const secondPlan = m.resolveEpisodeLoadSyncPlan({
    roomCode: "ROOM1",
    syncConnected: true,
    targetFileName: playlist[1].fileName,
    targetPath: playlist[1].path,
    targetDurationSecs: 1440,
    playlistItems: playlist,
    participants: [
      { username: "Alice", fileName: playlist[1].fileName, fileDuration: 1440, isReady: true, isController: false },
      { username: "Bob", fileName: playlist[0].fileName, fileDuration: 1440, isReady: true, isController: false },
    ],
    localUsername: "Bob",
    trigger: "follow",
    hadPreviousFile: true,
  });
  assert.equal(secondPlan.shouldResetRoomToZero, false);
  assert.equal(secondPlan.compatiblePeerCount, 1);
});
