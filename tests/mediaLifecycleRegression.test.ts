import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import type { Participant } from "../src/lib/syncplay";
import type { LocalMatchCandidate } from "../src/lib/localLibrary";
import type { PlaylistItem } from "../src/lib/playlist";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

async function loadModules() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-media-reg-"));
  try {
    const entry = path.join(outDir, "entry.ts");
    fs.writeFileSync(
      entry,
      [
        `export * from ${JSON.stringify(path.join(REPO_ROOT, "src/lib/fileMismatch.ts"))};`,
        `export * from ${JSON.stringify(path.join(REPO_ROOT, "src/lib/autoNext.ts"))};`,
        `export * from ${JSON.stringify(path.join(REPO_ROOT, "src/lib/seekCoalesce.ts"))};`,
        `export * from ${JSON.stringify(path.join(REPO_ROOT, "src/lib/syncFileAnnounce.ts"))};`,
        `export * from ${JSON.stringify(path.join(REPO_ROOT, "src/lib/playlist.ts"))};`,
      ].join("\n"),
    );
    const outFile = path.join(outDir, "bundle.mjs");
    buildSync({
      entryPoints: [entry],
      outfile: outFile,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
    });
    return await import(pathToFileURL(outFile).href);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

function makePeer(
  username: string,
  fileName: string | null,
  overrides: Partial<Participant> = {},
): Participant {
  return {
    username,
    isReady: Boolean(fileName),
    isController: true,
    isHost: false,
    isAdmin: false,
    fileName,
    fileDuration: fileName ? 5400 : null,
    fileMatch: fileName ? "matched" : "noFile",
    sourceRelation: null,
    durationDeltaSecs: null,
    suggestedFpsScale: null,
    suggestedFpsLabel: null,
    position: 0,
    paused: true,
    buffering: false,
    rttMs: 25,
    ...overrides,
  };
}

function makeLocalMatch(fileName: string): LocalMatchCandidate {
  return {
    path: `C:/Media/${fileName}`,
    fileName,
    folderLabel: "Media",
    sizeBytes: 1_000_000_000,
    durationSecs: 5400,
    durationDeltaSecs: 0,
    score: 100,
    titleSimilarity: 1,
    confidence: "high",
    reason: "Exact filename match",
    isCloudPlaceholder: false,
  };
}

function makeEpisode(ep: number, title = "Show"): PlaylistItem {
  const badge = `S01E${String(ep).padStart(2, "0")}`;
  const fileName = `${title}.${badge}.1080p.mkv`;
  return {
    path: `C:/Media/${title}/${fileName}`,
    fileName,
    cleanTitle: `${title} ${badge}`,
    season: 1,
    episode: ep,
    episodeBadge: badge,
    subtitlePath: null,
  };
}

test("2-participant switch from Movie A to similar-duration Movie B resets room to 00:00 and auto-opens for peer", async () => {
  const m = await loadModules();

  // Alice switches from Movie A (5400s, at 2700s) to Movie B (5500s — within 300s/10%!)
  // while Bob still has Movie A open.
  const alicePlan = m.resolveEpisodeLoadSyncPlan({
    roomCode: "ROOM1",
    syncConnected: true,
    syncReconnectingOrError: false,
    lockedForLocalUser: false,
    participants: [
      makePeer("Alice", "Movie.A.2020.mkv", { isHost: true, fileDuration: 5400, position: 2700, paused: false }),
      makePeer("Bob", "Movie.A.2020.mkv", { fileDuration: 5400, position: 2700, paused: false }),
    ],
    localUsername: "Alice",
    targetFileName: "Movie.B.2024.mkv",
    targetDurationSecs: 5500,
    hadPreviousFile: true,
    trigger: "manual",
    wasPlayingBeforeLoad: true,
  });

  assert.equal(alicePlan.compatiblePeerCount, 0, "Movie B must not match Bob's Movie A by duration alone");
  assert.equal(alicePlan.shouldResetRoomToZero, true, "Switching to Movie B must reset room playhead to 00:00");
  assert.equal(alicePlan.shouldSendPauseToRoom, true);

  // Now Bob observes Alice's Movie B and auto-opens it.
  const bobParticipants = [
    makePeer("Alice", "Movie.B.2024.mkv", { isHost: true, fileDuration: 5500, fileMatch: "differentFile" }),
    makePeer("Bob", "Movie.A.2020.mkv", { fileDuration: 5400 }),
  ];
  const obs = m.updatePeerFileObservations(new Map(), bobParticipants, "Bob", 1000);
  const mismatch = m.analyzePartyFileMismatch({
    syncConnected: true,
    participants: bobParticipants,
    localUsername: "Bob",
    localLoaded: true,
    localFileName: "Movie.A.2020.mkv",
    localLoading: false,
    hasPlayerError: false,
  });
  assert.equal(mismatch?.kind, "differentFile");

  const decision = m.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch,
    localMatches: [makeLocalMatch("Movie.B.2024.mkv")],
    searchingLocalMatches: false,
    participants: bobParticipants,
    localUsername: "Bob",
    hostControlActive: false,
    localIsController: true,
    controllers: ["Alice", "Bob"],
    peerFileObservations: obs,
    handledAutoOpenKeys: new Set(),
    lastLocalManualOpenAtMs: 500,
    lastLocalCloseAtMs: null,
  });
  assert.equal(decision.action, "openLocalMatch");
  if (decision.action === "openLocalMatch") {
    assert.equal(decision.candidate.fileName, "Movie.B.2024.mkv");
  }
});

test("Selecting the same movie twice as two separate selections (A -> B -> A) auto-opens A on the second selection", async () => {
  const m = await loadModules();
  const handled = new Set<string>();

  // 1. Alice opens Movie A at t=1000, Bob auto-opens Movie A
  const pA = [
    makePeer("Alice", "Movie.A.mkv", { isHost: true, fileMatch: "differentFile" }),
    makePeer("Bob", "Movie.B.mkv"),
  ];
  let obs = m.updatePeerFileObservations(new Map(), pA, "Bob", 1000);
  const mismatchA1 = m.analyzePartyFileMismatch({
    syncConnected: true,
    participants: pA,
    localUsername: "Bob",
    localLoaded: true,
    localFileName: "Movie.B.mkv",
  });
  const d1 = m.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch: mismatchA1,
    localMatches: [makeLocalMatch("Movie.A.mkv")],
    searchingLocalMatches: false,
    participants: pA,
    localUsername: "Bob",
    hostControlActive: false,
    localIsController: true,
    controllers: ["Alice", "Bob"],
    peerFileObservations: obs,
    handledAutoOpenKeys: handled,
    lastLocalManualOpenAtMs: null,
    lastLocalCloseAtMs: null,
  });
  assert.equal(d1.action, "openLocalMatch");
  if (d1.action === "openLocalMatch") handled.add(d1.autoOpenKey);

  // 2. Alice switches to Movie B at t=2000, Bob auto-opens Movie B
  const pB = [
    makePeer("Alice", "Movie.B.mkv", { isHost: true, fileMatch: "differentFile" }),
    makePeer("Bob", "Movie.A.mkv"),
  ];
  obs = m.updatePeerFileObservations(obs, pB, "Bob", 2000);
  const mismatchB = m.analyzePartyFileMismatch({
    syncConnected: true,
    participants: pB,
    localUsername: "Bob",
    localLoaded: true,
    localFileName: "Movie.A.mkv",
  });
  const d2 = m.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch: mismatchB,
    localMatches: [makeLocalMatch("Movie.B.mkv")],
    searchingLocalMatches: false,
    participants: pB,
    localUsername: "Bob",
    hostControlActive: false,
    localIsController: true,
    controllers: ["Alice", "Bob"],
    peerFileObservations: obs,
    handledAutoOpenKeys: handled,
    lastLocalManualOpenAtMs: null,
    lastLocalCloseAtMs: null,
  });
  assert.equal(d2.action, "openLocalMatch");
  if (d2.action === "openLocalMatch") handled.add(d2.autoOpenKey);

  // 3. Alice switches BACK to Movie A at t=3000 -> Bob MUST auto-open Movie A again!
  const pA2 = [
    makePeer("Alice", "Movie.A.mkv", { isHost: true, fileMatch: "differentFile" }),
    makePeer("Bob", "Movie.B.mkv"),
  ];
  obs = m.updatePeerFileObservations(obs, pA2, "Bob", 3000);
  const mismatchA2 = m.analyzePartyFileMismatch({
    syncConnected: true,
    participants: pA2,
    localUsername: "Bob",
    localLoaded: true,
    localFileName: "Movie.B.mkv",
  });
  const d3 = m.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch: mismatchA2,
    localMatches: [makeLocalMatch("Movie.A.mkv")],
    searchingLocalMatches: false,
    participants: pA2,
    localUsername: "Bob",
    hostControlActive: false,
    localIsController: true,
    controllers: ["Alice", "Bob"],
    peerFileObservations: obs,
    handledAutoOpenKeys: handled,
    lastLocalManualOpenAtMs: null,
    lastLocalCloseAtMs: null,
  });
  assert.equal(d3.action, "openLocalMatch", "Second selection of Movie A must auto-open again");
});

test("Closing media does NOT reopen after peer blip or reconnect while peer still has same movie open", async () => {
  const m = await loadModules();
  const closedFileKeys = new Set<string>(["movie.a.mkv"]);

  // Alice still has Movie.A.mkv open, Bob closed Movie.A.mkv at t=1000.
  // Suppose Alice briefly blips out of participants at t=1500 and returns at t=2000.
  let obs = m.updatePeerFileObservations(
    new Map(),
    [makePeer("Alice", "Movie.A.mkv", { isHost: true })],
    "Bob",
    500,
  );
  obs = m.updatePeerFileObservations(obs, [], "Bob", 1500);
  obs = m.updatePeerFileObservations(
    obs,
    [makePeer("Alice", "Movie.A.mkv", { isHost: true })],
    "Bob",
    2000,
  );

  const peers = [
    makePeer("Alice", "Movie.A.mkv", { isHost: true }),
    makePeer("Bob", null),
  ];
  const mismatch = m.analyzePartyFileMismatch({
    syncConnected: true,
    participants: peers,
    localUsername: "Bob",
    localLoaded: false,
    localFileName: null,
    localLoading: false,
  });
  assert.equal(mismatch?.kind, "notOpenOnPc");

  const decision = m.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch,
    localMatches: [makeLocalMatch("Movie.A.mkv")],
    searchingLocalMatches: false,
    participants: peers,
    localUsername: "Bob",
    hostControlActive: false,
    localIsController: true,
    controllers: ["Alice", "Bob"],
    peerFileObservations: obs,
    handledAutoOpenKeys: new Set(),
    lastLocalManualOpenAtMs: null,
    lastLocalCloseAtMs: 1000,
    closedFileKeys,
  });
  assert.equal(decision.action, "none", "Closed movie must NOT reopen after peer blip or reconnect");
});

test("4 participants switching media & new selection while local loadInFlight waits then converges", async () => {
  const m = await loadModules();

  const peers = [
    makePeer("Alice", "Movie.C.mkv", { isHost: true, fileMatch: "differentFile" }),
    makePeer("Bob", "Movie.A.mkv", { fileMatch: "matched" }),
    makePeer("Charlie", "Movie.A.mkv", { fileMatch: "matched" }),
    makePeer("Dana", "Movie.A.mkv", { fileMatch: "matched" }),
  ];
  const obs = m.updatePeerFileObservations(new Map(), peers, "Bob", 4000);
  const mismatch = m.analyzePartyFileMismatch({
    syncConnected: true,
    participants: peers,
    localUsername: "Bob",
    localLoaded: true,
    localFileName: "Movie.A.mkv",
  });
  assert.equal(mismatch?.kind, "differentFile");
  assert.equal(mismatch?.targetPeerFileName, "Movie.C.mkv");

  // While Bob is still loading Movie.A, resolveAutoOpenPartyMedia must wait (not drop)
  const waiting = m.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: true,
    mismatch,
    localMatches: [makeLocalMatch("Movie.C.mkv")],
    searchingLocalMatches: false,
    participants: peers,
    localUsername: "Bob",
    hostControlActive: false,
    localIsController: true,
    controllers: ["Alice", "Bob", "Charlie", "Dana"],
    peerFileObservations: obs,
    handledAutoOpenKeys: new Set(),
    lastLocalManualOpenAtMs: 1000,
    lastLocalCloseAtMs: null,
  });
  assert.equal(waiting.action, "waiting");

  // Once loadInFlight finishes, it converges to Movie.C.mkv
  const ready = m.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch,
    localMatches: [makeLocalMatch("Movie.C.mkv")],
    searchingLocalMatches: false,
    participants: peers,
    localUsername: "Bob",
    hostControlActive: false,
    localIsController: true,
    controllers: ["Alice", "Bob", "Charlie", "Dana"],
    peerFileObservations: obs,
    handledAutoOpenKeys: new Set(),
    lastLocalManualOpenAtMs: 1000,
    lastLocalCloseAtMs: null,
  });
  assert.equal(ready.action, "openLocalMatch");
  if (ready.action === "openLocalMatch") {
    assert.equal(ready.candidate.fileName, "Movie.C.mkv");
  }
});

test("Rapidly switching between 12 media items rejects stale mpv events and converges on item 12", async () => {
  const m = await loadModules();
  const guard = m.createMpvLoadLifecycleGuard();

  const frontendGens: number[] = [];
  for (let i = 1; i <= 12; i += 1) {
    frontendGens.push(guard.beginLoad());
  }
  const latestFrontendGen = frontendGens[11];

  // Stale backend load gens 1..11 resolve out of order
  for (let i = 0; i < 11; i += 1) {
    const status = guard.noteBackendLoadGen(frontendGens[i], i + 1);
    assert.equal(status.active, false);
    assert.equal(guard.acceptEvent("file-loaded", i + 1, undefined, frontendGens[i]), false);
    assert.equal(guard.acceptEvent("other", i + 1, undefined, frontendGens[i]), false);
    assert.equal(guard.acceptEvent("error", i + 1, "stale error", frontendGens[i]), false);
  }

  // Latest item 12 resolves with backendGen 12
  const latestStatus = guard.noteBackendLoadGen(latestFrontendGen, 12);
  assert.equal(latestStatus.active, true);
  assert.equal(guard.acceptEvent("file-loaded", 12, undefined, latestFrontendGen), true);
  assert.equal(guard.acceptEvent("other", 12, undefined, latestFrontendGen), true);
  // Stale time/duration from item 11 still rejected
  assert.equal(guard.acceptEvent("other", 11, undefined, frontendGens[10]), false);
});

test("Close then out-of-order stale file-loaded / time events cannot resurrect closed media", async () => {
  const m = await loadModules();
  const guard = m.createMpvLoadLifecycleGuard();

  const fg1 = guard.beginLoad();
  guard.noteBackendLoadGen(fg1, 1);
  assert.equal(guard.acceptEvent("file-loaded", 1, undefined, fg1), true);

  // User closes media
  guard.closeMedia();

  // Delayed time, duration, file-loaded, and error events from loadGen 1 arrive after close
  assert.equal(guard.acceptEvent("other", 1, undefined, fg1), false);
  assert.equal(guard.acceptEvent("file-loaded", 1, undefined, fg1), false);
  assert.equal(guard.acceptEvent("error", 1, "delayed err", fg1), false);
});

test("Switching between TV episodes (S01E01 -> S01E02 -> S01E03) and local failure does not corrupt room", async () => {
  const m = await loadModules();
  const playlist = [makeEpisode(1), makeEpisode(2), makeEpisode(3)];

  // Alice advances to Ep 2 via autoNext while Bob is still on Ep 1
  const ep2Plan = m.resolveEpisodeLoadSyncPlan({
    roomCode: "SHOW1",
    syncConnected: true,
    syncReconnectingOrError: false,
    lockedForLocalUser: false,
    participants: [
      makePeer("Alice", playlist[0].fileName, { isHost: true, fileDuration: 2600, position: 2595 }),
      makePeer("Bob", playlist[0].fileName, { fileDuration: 2600, position: 2595 }),
    ],
    localUsername: "Alice",
    targetFileName: playlist[1].fileName,
    targetPath: playlist[1].path,
    targetDurationSecs: 2600,
    hadPreviousFile: true,
    playlistItems: playlist,
    trigger: "autoNext",
    wasPlayingBeforeLoad: true,
  });
  assert.equal(ep2Plan.compatiblePeerCount, 0);
  assert.equal(ep2Plan.shouldResetRoomToZero, true);
  assert.equal(ep2Plan.shouldAutoPlay, true);

  // Bob follows Alice to Ep 2
  const followEp2 = m.resolveFollowPartyEpisode({
    syncConnected: true,
    followPartyEpisode: true,
    participants: [
      makePeer("Alice", playlist[1].fileName, { isHost: true }),
      makePeer("Bob", playlist[0].fileName),
    ],
    localUsername: "Bob",
    playlistItems: playlist,
    playlistIndex: 0,
    loadInFlight: false,
    previousPeerFile: playlist[0].fileName,
  });
  assert.equal(followEp2.action, "follow");
  if (followEp2.action === "follow") {
    assert.equal(followEp2.targetIndex, 1);
  }

  // Charlie fails to resolve Ep 2 locally (empty localMatches) -> stays "none" without corrupting state
  const charliePeers = [
    makePeer("Alice", playlist[1].fileName, { isHost: true, fileMatch: "differentFile" }),
    makePeer("Charlie", null, { fileMatch: "noFile" }),
  ];
  const charlieObs = m.updatePeerFileObservations(new Map(), charliePeers, "Charlie", 5000);
  const charlieMismatch = m.analyzePartyFileMismatch({
    syncConnected: true,
    participants: charliePeers,
    localUsername: "Charlie",
    localLoaded: false,
    localFileName: null,
    localLoading: false,
    hasPlayerError: true,
  });
  const charlieDecision = m.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch: charlieMismatch,
    localMatches: [],
    searchingLocalMatches: false,
    participants: charliePeers,
    localUsername: "Charlie",
    hostControlActive: false,
    localIsController: true,
    controllers: ["Alice", "Charlie"],
    peerFileObservations: charlieObs,
    handledAutoOpenKeys: new Set(),
    lastLocalManualOpenAtMs: null,
    lastLocalCloseAtMs: null,
  });
  assert.equal(charlieDecision.action, "none");
  assert.equal(charlieDecision.suppressBanner, false);
});

test("Duplicated and delayed media-selection events do not re-trigger auto-open for the same selection", async () => {
  const m = await loadModules();
  const handled = new Set<string>();
  const peers = [
    makePeer("Alice", "Movie.X.mkv", { isHost: true, fileMatch: "differentFile" }),
    makePeer("Bob", "Movie.A.mkv"),
  ];
  // First observation at t=1000
  let obs = m.updatePeerFileObservations(new Map(), peers, "Bob", 1000);
  // Duplicate participant update at t=1200 with same file
  obs = m.updatePeerFileObservations(obs, peers, "Bob", 1200);
  assert.equal(obs.get("alice")?.seenAtMs, 1000);

  const mismatch = m.analyzePartyFileMismatch({
    syncConnected: true,
    participants: peers,
    localUsername: "Bob",
    localLoaded: true,
    localFileName: "Movie.A.mkv",
  });
  const d1 = m.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch,
    localMatches: [makeLocalMatch("Movie.X.mkv")],
    searchingLocalMatches: false,
    participants: peers,
    localUsername: "Bob",
    hostControlActive: false,
    localIsController: true,
    controllers: ["Alice", "Bob"],
    peerFileObservations: obs,
    handledAutoOpenKeys: handled,
    lastLocalManualOpenAtMs: null,
    lastLocalCloseAtMs: null,
  });
  assert.equal(d1.action, "openLocalMatch");
  if (d1.action === "openLocalMatch") handled.add(d1.autoOpenKey);

  // Duplicate event must be ignored
  const d2 = m.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch,
    localMatches: [makeLocalMatch("Movie.X.mkv")],
    searchingLocalMatches: false,
    participants: peers,
    localUsername: "Bob",
    hostControlActive: false,
    localIsController: true,
    controllers: ["Alice", "Bob"],
    peerFileObservations: obs,
    handledAutoOpenKeys: handled,
    lastLocalManualOpenAtMs: null,
    lastLocalCloseAtMs: null,
  });
  assert.equal(d2.action, "none");
});

test("createMpvLoadLifecycleGuard accepts early file-loaded/duration when Rust load_gen > activeBackendGen + frontendGen", async () => {
  const m = await loadModules();
  const guard = m.createMpvLoadLifecycleGuard();

  // Simulate session where Rust load_gen has already advanced to 5 from previous episodes
  const fg1 = guard.beginLoad(); // frontendGen = 1
  // mpv://file-loaded and mpv://duration arrive BEFORE mpvLoad() resolves noteBackendLoadGen(1, 5)
  assert.equal(guard.acceptEvent("file-loaded", 5, undefined, fg1), true);
  assert.equal(guard.acceptEvent("duration", 5, undefined, fg1), true);
  assert.equal(guard.acceptEvent("error", 5, "should be active", fg1), true);

  // Stale event from earlier backend gen (4) with old frontendGen (0) is still rejected
  assert.equal(guard.acceptEvent("file-loaded", 4, undefined, 0), false);

  // When mpvLoad() finally resolves with backendLoadGen = 5, it stays active and doesn't lose state
  const status = guard.noteBackendLoadGen(fg1, 5);
  assert.equal(status.active, true);
});
