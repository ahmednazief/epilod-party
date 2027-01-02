import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

async function loadModules<T = Record<string, any>>(entryRelPath: string): Promise<T> {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-test-"));
  try {
    const outFile = path.join(outDir, "bundle.mjs");
    buildSync({
      entryPoints: [path.join(REPO_ROOT, entryRelPath)],
      outfile: outFile,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
    });
    return (await import(pathToFileURL(outFile).href)) as T;
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

test("Peer disconnect guard ignores stale socket closes when peer is still in room or deduplicated", async () => {
  const ready = await loadModules<typeof import("../src/lib/syncReady")>("src/lib/syncReady.ts");
  assert.equal(ready.normalizePeerBaseKey("Omar (2)"), "omar");
  assert.equal(ready.normalizePeerBaseKey("Omar_3"), "omar");
  assert.equal(ready.normalizePeerBaseKey("  Ahmed  "), "ahmed");

  const participants = [
    {
      username: "Ahmed",
      isReady: true,
      isController: true,
      isHost: true,
      isAdmin: false,
      fileName: "Interstellar.mkv",
      fileDuration: 10140,
      fileSize: 2_000_000_000,
      fileMatch: "matched" as const,
      sourceRelation: "sameFile" as const,
      durationDeltaSecs: 0,
      suggestedFpsScale: null,
      suggestedFpsLabel: null,
    },
    {
      username: "Omar (2)",
      isReady: true,
      isController: false,
      isHost: false,
      isAdmin: false,
      fileName: "Interstellar.mkv",
      fileDuration: 10140,
      fileSize: 2_000_000_000,
      fileMatch: "matched" as const,
      sourceRelation: "sameFile" as const,
      durationDeltaSecs: 0,
      suggestedFpsScale: null,
      suggestedFpsLabel: null,
    },
  ];

  // Stale socket "Omar" closing after Omar reconnected as "Omar (2)" must see Omar still present!
  assert.equal(ready.isPeerStillPresentInRoom("Omar", participants, "Ahmed"), true);
  // Self must never count as a remote peer presence match
  assert.equal(ready.isPeerStillPresentInRoom("Ahmed", participants, "Ahmed"), false);
  // Truly departed peer returns false
  assert.equal(ready.isPeerStillPresentInRoom("Karim", participants, "Ahmed"), false);
});

test("handlePeerDisconnected and SyncDisconnectTracker suppress false pauses during active presence & fast blips", async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-test-"));
  try {
    const entry = path.join(outDir, "entry.ts");
    fs.writeFileSync(
      entry,
      `
      export * from ${JSON.stringify(path.join(REPO_ROOT, "src/lib/playerActions.ts"))};
      export { useAppStore } from ${JSON.stringify(path.join(REPO_ROOT, "src/store/useAppStore.ts"))};
      export { usePlayerStore } from ${JSON.stringify(path.join(REPO_ROOT, "src/store/usePlayerStore.ts"))};
      export { useSyncStore } from ${JSON.stringify(path.join(REPO_ROOT, "src/store/useSyncStore.ts"))};
      export { useNotificationStore } from ${JSON.stringify(path.join(REPO_ROOT, "src/store/useNotificationStore.ts"))};
    `,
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
    const mod = await import(pathToFileURL(outFile).href);

    // Default setting check: partyAutoOpenMedia defaults to "auto"
    assert.equal(mod.useAppStore.getState().partyAutoOpenMedia, "auto");
    mod.useAppStore.getState().setPartyAutoOpenMedia("ask");
    assert.equal(mod.useAppStore.getState().partyAutoOpenMedia, "ask");
    mod.useAppStore.getState().setPartyAutoOpenMedia("auto");
    assert.equal(mod.useAppStore.getState().partyAutoOpenMedia, "auto");

    mod.useAppStore.getState().setUsername("Ahmed");
    mod.usePlayerStore.setState({ loaded: true, paused: false, positionSecs: 120 });
    mod.useSyncStore.getState().setStatus({
      state: "connected",
      endpoint: "wss://epilod-sync.ahmednazief.workers.dev",
      tls: true,
      username: "Ahmed",
    });
    mod.useSyncStore.getState().setParticipants([
      {
        username: "Ahmed",
        isReady: true,
        isController: false,
        fileName: "Movie.mkv",
        fileMatch: "matched",
      },
      {
        username: "Omar (2)",
        isReady: true,
        isController: false,
        fileName: "Movie.mkv",
        fileMatch: "matched",
      },
    ]);
    mod.useNotificationStore.setState({ items: [] });

    // Stale "Omar" peerLeft arrives while "Omar (2)" is still in the room -> MUST NOT pause or push notice!
    const didPauseStale = mod.handlePeerDisconnected("Omar");
    assert.equal(didPauseStale, false);
    assert.equal(mod.usePlayerStore.getState().paused, false);
    assert.equal(mod.useNotificationStore.getState().items.length, 0);

    // Sub-second attempt 1 reconnect blip -> MUST NOT pause local playback!
    const tracker = new mod.SyncDisconnectTracker();
    const pausedOnAttempt1 = tracker.onStatus(
      {
        state: "reconnecting",
        endpoint: "wss://epilod-sync.ahmednazief.workers.dev",
        attempt: 1,
        retryInSecs: 1,
        suggestBackup: false,
      },
      true,
    );
    assert.equal(pausedOnAttempt1, false);
    assert.equal(mod.usePlayerStore.getState().paused, false);

    // Sustained outage (attempt 2) -> pauses cleanly once
    const pausedOnAttempt2 = tracker.onStatus(
      {
        state: "reconnecting",
        endpoint: "wss://epilod-sync.ahmednazief.workers.dev",
        attempt: 2,
        retryInSecs: 2,
        suggestBackup: false,
      },
      true,
    );
    assert.equal(pausedOnAttempt2, true);
    assert.equal(mod.usePlayerStore.getState().paused, true);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("Disconnect UI sanitizes raw wss:// and epilod:// links and blocks ~EP wire chat payloads", async () => {
  const statusMod = await loadModules<typeof import("../src/lib/syncStatusDisplay")>(
    "src/lib/syncStatusDisplay.ts",
  );
  assert.equal(
    statusMod.formatServerDisplayName(
      "wss://epilod-sync.ahmednazief.workers.dev/ws?room=epilod-123456",
    ),
    "Epilod Cloud",
  );
  assert.equal(
    statusMod.formatServerDisplayName("wss://custom.sync-worker.example.com/ws?room=abc"),
    "custom.sync-worker.example.com",
  );

  const sanitized = statusMod.sanitizeSyncStatusMessage(
    "WebSocket protocol error (wss://epilod-sync.ahmednazief.workers.dev/ws?room=123): Connection reset without closing handshake",
  );
  assert.equal(sanitized.includes("wss://"), false);
  assert.equal(sanitized.includes("workers.dev"), false);
  assert.match(sanitized, /Connection interrupted/i);

  const chatMod = await loadModules<typeof import("../src/store/useChatStore")>(
    "src/store/useChatStore.ts",
  );
  chatMod.useChatStore.getState().clearChat();
  assert.equal(
    chatMod.useChatStore.getState().receiveRemoteMessage({
      id: "wire-1",
      sender: "Omar",
      avatarId: "cat",
      text: "~EP2:eyJhbGciOiJIUzI1NiJ9.abcdef",
      via: "syncplay",
    }),
    false,
  );
  assert.equal(chatMod.useChatStore.getState().messages.length, 0);
  assert.equal(chatMod.useChatStore.getState().peeks.length, 0);
});

test("resolveAutoOpenPartyMedia opens matched video automatically in auto mode and shows button in ask mode", async () => {
  const fm = await loadModules<typeof import("../src/lib/fileMismatch")>(
    "src/lib/fileMismatch.ts",
  );

  const participants = [
    {
      username: "Ahmed",
      isReady: true,
      isController: true,
      isHost: true,
      isAdmin: false,
      fileName: "Dune.Part.Two.2024.1080p.mkv",
      fileDuration: 9960,
      fileSize: 4_200_000_000,
      fileMatch: "differentFile" as const,
      sourceRelation: "differentMedia" as const,
      durationDeltaSecs: null,
      suggestedFpsScale: null,
      suggestedFpsLabel: null,
    },
    {
      username: "Omar",
      isReady: false,
      isController: false,
      isHost: false,
      isAdmin: false,
      fileName: null,
      fileDuration: null,
      fileSize: null,
      fileMatch: "noLocalFile" as const,
      sourceRelation: null,
      durationDeltaSecs: null,
      suggestedFpsScale: null,
      suggestedFpsLabel: null,
    },
  ];

  const mismatchNotOpen = fm.analyzePartyFileMismatch({
    syncConnected: true,
    participants,
    localUsername: "Omar",
    localLoaded: false,
    localFileName: null,
  });
  assert.ok(mismatchNotOpen);
  assert.equal(mismatchNotOpen!.kind, "notOpenOnPc");

  const candidate = {
    path: "D:\\Movies\\Dune.Part.Two.2024.1080p.mkv",
    fileName: "Dune.Part.Two.2024.1080p.mkv",
    folderLabel: "Movies",
    score: 96,
    titleSimilarity: 1.0,
    confidence: "high" as const,
    reason: "Exact filename match",
    isCloudPlaceholder: false,
    sizeBytes: 4_200_000_000,
    durationSecs: 9960,
    durationDeltaSecs: 0,
  };

  let obs = fm.updatePeerFileObservations(new Map(), participants, "Omar", 1_000);

  // While scanning disk in "auto" mode -> suppress banner so it doesn't flash before opening
  const whileSearching = fm.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch: mismatchNotOpen,
    localMatches: [],
    searchingLocalMatches: true,
    participants,
    localUsername: "Omar",
    hostControlActive: false,
    localIsController: false,
    controllers: [],
    peerFileObservations: obs,
    handledAutoOpenKeys: new Set(),
    lastLocalManualOpenAtMs: null,
  });
  assert.equal(whileSearching.action, "waiting");
  assert.equal(whileSearching.suppressBanner, true);

  // Once candidate resolves in "auto" mode -> opens automatically!
  const autoDecision = fm.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch: mismatchNotOpen,
    localMatches: [candidate],
    searchingLocalMatches: false,
    participants,
    localUsername: "Omar",
    hostControlActive: false,
    localIsController: false,
    controllers: [],
    peerFileObservations: obs,
    handledAutoOpenKeys: new Set(),
    lastLocalManualOpenAtMs: null,
  });
  assert.equal(autoDecision.action, "openLocalMatch");
  if (autoDecision.action === "openLocalMatch") {
    assert.equal(autoDecision.candidate.path, candidate.path);
    assert.equal(autoDecision.leaderUsername, "Ahmed");
  }

  // In "ask" mode -> does NOT auto-open and keeps banner visible so user clicks the button!
  const askDecision = fm.resolveAutoOpenPartyMedia({
    mode: "ask",
    syncConnected: true,
    loadInFlight: false,
    mismatch: mismatchNotOpen,
    localMatches: [candidate],
    searchingLocalMatches: false,
    participants,
    localUsername: "Omar",
    hostControlActive: false,
    localIsController: false,
    controllers: [],
    peerFileObservations: obs,
    handledAutoOpenKeys: new Set(),
    lastLocalManualOpenAtMs: null,
  });
  assert.equal(askDecision.action, "none");
  assert.equal(askDecision.suppressBanner, false);

  // Anti-revert guard: if Omar manually opened a NEW movie at t=5000 while Ahmed still had Dune from t=1000,
  // Omar's PC must NOT revert back to Ahmed's older movie!
  const mismatchDiff = fm.analyzePartyFileMismatch({
    syncConnected: true,
    participants,
    localUsername: "Omar",
    localLoaded: true,
    localFileName: "Blade.Runner.2049.mkv",
  });
  assert.ok(mismatchDiff);
  assert.equal(mismatchDiff!.kind, "differentFile");

  const manualOverrideDecision = fm.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch: mismatchDiff,
    localMatches: [candidate],
    searchingLocalMatches: false,
    participants,
    localUsername: "Omar",
    hostControlActive: false,
    localIsController: false,
    controllers: [],
    peerFileObservations: obs, // Ahmed seen at t=1000
    handledAutoOpenKeys: new Set(),
    lastLocalManualOpenAtMs: 5_000, // Omar manually opened Blade Runner at t=5000
  });
  assert.equal(manualOverrideDecision.action, "none");

  // Conversely, when Ahmed subsequently opens a brand new movie at t=9000 (> 5000), Omar follows automatically!
  const nextParticipants = [
    {
      ...participants[0],
      fileName: "Arrival.2016.1080p.mkv",
    },
    participants[1],
  ];
  obs = fm.updatePeerFileObservations(obs, nextParticipants, "Omar", 9_000);
  const mismatchNext = fm.analyzePartyFileMismatch({
    syncConnected: true,
    participants: nextParticipants,
    localUsername: "Omar",
    localLoaded: true,
    localFileName: "Blade.Runner.2049.mkv",
  });
  const arrivalCandidate = {
    ...candidate,
    path: "D:\\Movies\\Arrival.2016.1080p.mkv",
    fileName: "Arrival.2016.1080p.mkv",
  };
  const followNewPeerMovie = fm.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch: mismatchNext,
    localMatches: [arrivalCandidate],
    searchingLocalMatches: false,
    participants: nextParticipants,
    localUsername: "Omar",
    hostControlActive: false,
    localIsController: false,
    controllers: [],
    peerFileObservations: obs, // Ahmed updated at t=9000 > 5000
    handledAutoOpenKeys: new Set(),
    lastLocalManualOpenAtMs: 5_000,
  });
  assert.equal(followNewPeerMovie.action, "openLocalMatch");
});

test("resolveAutoOpenPartyMedia does not reopen after explicit local close until peer opens a newer video", async () => {
  const fm = await loadModules<typeof import("../src/lib/fileMismatch")>(
    "src/lib/fileMismatch.ts",
  );

  const oldSeriesParticipants = [
    {
      username: "Ahmed",
      isReady: true,
      isController: true,
      isHost: true,
      isAdmin: false,
      fileName: "Severance.S01E04.1080p.mkv",
      fileDuration: 2800,
      fileSize: 1_500_000_000,
      fileMatch: "noLocalFile" as const,
      sourceRelation: null,
      durationDeltaSecs: null,
      suggestedFpsScale: null,
      suggestedFpsLabel: null,
    },
    {
      username: "Omar",
      isReady: false,
      isController: false,
      isHost: false,
      isAdmin: false,
      fileName: null,
      fileDuration: null,
      fileSize: null,
      fileMatch: "noLocalFile" as const,
      sourceRelation: null,
      durationDeltaSecs: null,
      suggestedFpsScale: null,
      suggestedFpsLabel: null,
    },
  ];

  const seriesCandidate = {
    path: "D:\\Series\\Severance\\Severance.S01E04.1080p.mkv",
    fileName: "Severance.S01E04.1080p.mkv",
    folderLabel: "Severance",
    score: 96,
    titleSimilarity: 1.0,
    confidence: "high" as const,
    reason: "Exact filename match",
    isCloudPlaceholder: false,
    sizeBytes: 1_500_000_000,
    durationSecs: 2800,
    durationDeltaSecs: 0,
  };

  let obs = fm.updatePeerFileObservations(new Map(), oldSeriesParticipants, "Omar", 1_000);

  const mismatchAfterClose = fm.analyzePartyFileMismatch({
    syncConnected: true,
    participants: oldSeriesParticipants,
    localUsername: "Omar",
    localLoaded: false,
    localFileName: null,
  });
  assert.ok(mismatchAfterClose);
  assert.equal(mismatchAfterClose!.kind, "notOpenOnPc");

  // Omar explicitly closed at t=5000 while Ahmed still had S01E04 open since t=1000 -> MUST NOT reopen!
  const blockedReopen = fm.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch: mismatchAfterClose,
    localMatches: [seriesCandidate],
    searchingLocalMatches: false,
    participants: oldSeriesParticipants,
    localUsername: "Omar",
    hostControlActive: false,
    localIsController: false,
    controllers: [],
    peerFileObservations: obs,
    handledAutoOpenKeys: new Set(),
    lastLocalManualOpenAtMs: null,
    lastLocalCloseAtMs: 5_000,
  });
  assert.equal(blockedReopen.action, "none");
  assert.equal(blockedReopen.suppressBanner, false);

  // Ahmed subsequently opens a brand-new movie at t=9000 (> 5000) -> Omar auto-opens the movie!
  const movieParticipants = [
    {
      ...oldSeriesParticipants[0],
      fileName: "Inception.2010.1080p.mkv",
      fileDuration: 8880,
    },
    oldSeriesParticipants[1],
  ];
  obs = fm.updatePeerFileObservations(obs, movieParticipants, "Omar", 9_000);
  const mismatchNewMovie = fm.analyzePartyFileMismatch({
    syncConnected: true,
    participants: movieParticipants,
    localUsername: "Omar",
    localLoaded: false,
    localFileName: null,
  });
  assert.ok(mismatchNewMovie);
  assert.equal(mismatchNewMovie!.kind, "notOpenOnPc");

  const movieCandidate = {
    ...seriesCandidate,
    path: "D:\\Movies\\Inception.2010.1080p.mkv",
    fileName: "Inception.2010.1080p.mkv",
    folderLabel: "Movies",
    durationSecs: 8880,
  };
  const autoOpenMovie = fm.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch: mismatchNewMovie,
    localMatches: [movieCandidate],
    searchingLocalMatches: false,
    participants: movieParticipants,
    localUsername: "Omar",
    hostControlActive: false,
    localIsController: false,
    controllers: [],
    peerFileObservations: obs,
    handledAutoOpenKeys: new Set(),
    lastLocalManualOpenAtMs: null,
    lastLocalCloseAtMs: 5_000,
  });
  assert.equal(autoOpenMovie.action, "openLocalMatch");
  if (autoOpenMovie.action === "openLocalMatch") {
    assert.equal(autoOpenMovie.candidate.path, movieCandidate.path);
  }
});

test("resolveAutoOpenPartyMedia requires high confidence and falls back to banner for medium matches", async () => {
  const fm = await loadModules<typeof import("../src/lib/fileMismatch")>(
    "src/lib/fileMismatch.ts",
  );

  const participants = [
    {
      username: "Ahmed",
      isReady: true,
      isController: true,
      isHost: true,
      isAdmin: false,
      fileName: "Inception.2010.1080p.mkv",
      fileDuration: 8880,
      fileSize: 4_000_000_000,
      fileMatch: "noLocalFile" as const,
      sourceRelation: null,
      durationDeltaSecs: null,
      suggestedFpsScale: null,
      suggestedFpsLabel: null,
    },
    {
      username: "Omar",
      isReady: false,
      isController: false,
      isHost: false,
      isAdmin: false,
      fileName: null,
      fileDuration: null,
      fileSize: null,
      fileMatch: "noLocalFile" as const,
      sourceRelation: null,
      durationDeltaSecs: null,
      suggestedFpsScale: null,
      suggestedFpsLabel: null,
    },
  ];

  const mismatch = fm.analyzePartyFileMismatch({
    syncConnected: true,
    participants,
    localUsername: "Omar",
    localLoaded: false,
    localFileName: null,
  });
  assert.ok(mismatch);
  const obs = fm.updatePeerFileObservations(new Map(), participants, "Omar", 1_000);

  const mediumCandidate = {
    path: "D:\\Movies\\فيلم.mkv",
    fileName: "فيلم.mkv",
    folderLabel: "Movies",
    score: 70,
    titleSimilarity: 0,
    confidence: "medium" as const,
    reason: "Exact runtime match",
    isCloudPlaceholder: false,
    sizeBytes: 3_500_000_000,
    durationSecs: 8880.2,
    durationDeltaSecs: 0.2,
  };

  const mediumDecision = fm.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch,
    localMatches: [mediumCandidate],
    searchingLocalMatches: false,
    participants,
    localUsername: "Omar",
    hostControlActive: false,
    localIsController: false,
    controllers: [],
    peerFileObservations: obs,
    handledAutoOpenKeys: new Set(),
    lastLocalManualOpenAtMs: null,
    lastLocalCloseAtMs: null,
  });
  assert.equal(mediumDecision.action, "none");
  assert.equal(mediumDecision.suppressBanner, false);

  const highCandidate = {
    ...mediumCandidate,
    path: "D:\\Movies\\Inception.2010.1080p.mkv",
    fileName: "Inception.2010.1080p.mkv",
    score: 125,
    titleSimilarity: 1,
    confidence: "high" as const,
  };

  const highDecision = fm.resolveAutoOpenPartyMedia({
    mode: "auto",
    syncConnected: true,
    loadInFlight: false,
    mismatch,
    localMatches: [mediumCandidate, highCandidate],
    searchingLocalMatches: false,
    participants,
    localUsername: "Omar",
    hostControlActive: false,
    localIsController: false,
    controllers: [],
    peerFileObservations: obs,
    handledAutoOpenKeys: new Set(),
    lastLocalManualOpenAtMs: null,
    lastLocalCloseAtMs: null,
  });
  assert.equal(highDecision.action, "openLocalMatch");
  if (highDecision.action === "openLocalMatch") {
    assert.equal(highDecision.candidate.path, highCandidate.path);
  }
});

test("resolveAutoOpenPartyMedia ignores peer file changes while hosting or watching a stream", async () => {
  const fm = await loadModules<typeof import("../src/lib/fileMismatch")>(
    "src/lib/fileMismatch.ts",
  );
  const participants = [
    {
      username: "Viewer",
      isReady: true,
      isController: false,
      isHost: false,
      isAdmin: false,
      fileName: "Old.Movie.2020.mkv",
      fileDuration: 5400,
      fileSize: 1_000_000_000,
      fileMatch: "differentFile" as const,
      sourceRelation: "differentMedia" as const,
    },
    {
      username: "Host",
      isReady: true,
      isController: true,
      isHost: true,
      isAdmin: false,
      fileName: "New.Movie.2025.mkv",
      fileDuration: 6000,
      fileSize: 1_500_000_000,
      fileMatch: "matched" as const,
    },
  ];
  const obs = fm.updatePeerFileObservations(new Map(), participants, "Host", 2_000);
  const mismatch = fm.analyzePartyFileMismatch({
    syncConnected: true,
    participants,
    localUsername: "Host",
    localLoaded: true,
    localFileName: "New.Movie.2025.mkv",
  });
  const candidate = {
    path: "D:\\Movies\\Old.Movie.2020.mkv",
    fileName: "Old.Movie.2020.mkv",
    score: 120,
    titleSimilarity: 1,
    confidence: "high" as const,
    sizeBytes: 1_000_000_000,
    isCloudPlaceholder: false,
    reason: "exact",
  };

  for (const streamRole of ["host", "viewer"] as const) {
    const decision = fm.resolveAutoOpenPartyMedia({
      mode: "auto",
      syncConnected: true,
      loadInFlight: false,
      mismatch,
      localMatches: [candidate],
      searchingLocalMatches: false,
      participants,
      localUsername: "Host",
      hostControlActive: false,
      localIsController: true,
      controllers: ["Host"],
      peerFileObservations: obs,
      handledAutoOpenKeys: new Set(),
      lastLocalManualOpenAtMs: 1_000,
      streamRole,
    });
    assert.equal(decision.action, "none");
    assert.equal(decision.suppressBanner, false);
  }
});

test("resolveRecentRoomAutoRestoreAction gates stale lastFilePath on room sync state and active stream", async () => {
  const fm = await loadModules<typeof import("../src/lib/fileMismatch")>(
    "src/lib/fileMismatch.ts",
  );
  const hostWithNewMovie = [
    {
      username: "Host",
      isReady: true,
      isController: true,
      isHost: true,
      isAdmin: false,
      fileName: "Dune.Part.Two.2024.mkv",
      fileDuration: 9900,
      fileSize: 2_000_000_000,
      fileMatch: "noLocalFile" as const,
    },
  ];
  const hostWithNoFile = [
    {
      username: "Host",
      isReady: false,
      isController: true,
      isHost: true,
      isAdmin: false,
      fileName: null,
      fileDuration: 0,
      fileSize: null,
      fileMatch: "noLocalFile" as const,
    },
  ];

  // 1. Solo mode or non-auto-restore loads immediately
  assert.equal(
    fm.resolveRecentRoomAutoRestoreAction({
      inPartyRoom: false,
      roomEntryPrePlayEligible: true,
      selectedFileName: "Old.Movie.mkv",
      syncState: "disconnected",
      hasActiveStream: false,
      participants: [],
      localUsername: "Me",
    }),
    "load",
  );
  assert.equal(
    fm.resolveRecentRoomAutoRestoreAction({
      inPartyRoom: true,
      roomEntryPrePlayEligible: false,
      selectedFileName: "Old.Movie.mkv",
      syncState: "connecting",
      hasActiveStream: false,
      participants: [],
      localUsername: "Me",
    }),
    "load",
  );

  // 2. Auto-restored recent room waits until sync connects
  assert.equal(
    fm.resolveRecentRoomAutoRestoreAction({
      inPartyRoom: true,
      roomEntryPrePlayEligible: true,
      selectedFileName: "Old.Movie.mkv",
      syncState: "connecting",
      hasActiveStream: false,
      participants: [],
      localUsername: "Me",
    }),
    "wait",
  );

  // 3. Discards when a live stream is active for different or unspecified media
  assert.equal(
    fm.resolveRecentRoomAutoRestoreAction({
      inPartyRoom: true,
      roomEntryPrePlayEligible: true,
      selectedFileName: "Old.Movie.mkv",
      syncState: "connected",
      hasActiveStream: true,
      activeStreamMediaName: "Dune.Part.Two.2024.mkv",
      participants: hostWithNewMovie,
      localUsername: "Me",
    }),
    "discard",
  );
  assert.equal(
    fm.resolveRecentRoomAutoRestoreAction({
      inPartyRoom: true,
      roomEntryPrePlayEligible: true,
      selectedFileName: "Old.Movie.mkv",
      syncState: "connected",
      hasActiveStream: true,
      activeStreamMediaName: null,
      participants: hostWithNewMovie,
      localUsername: "Me",
    }),
    "discard",
  );

  // 4. Discards when a remote peer already has a different movie open
  assert.equal(
    fm.resolveRecentRoomAutoRestoreAction({
      inPartyRoom: true,
      roomEntryPrePlayEligible: true,
      selectedFileName: "Old.Movie.mkv",
      syncState: "connected",
      hasActiveStream: false,
      participants: hostWithNewMovie,
      localUsername: "Me",
    }),
    "discard",
  );

  // 5. Loads when room is empty, peers have no file, or peer has the same movie open
  assert.equal(
    fm.resolveRecentRoomAutoRestoreAction({
      inPartyRoom: true,
      roomEntryPrePlayEligible: true,
      selectedFileName: "Old.Movie.mkv",
      syncState: "connected",
      hasActiveStream: false,
      participants: [],
      localUsername: "Me",
    }),
    "load",
  );
  assert.equal(
    fm.resolveRecentRoomAutoRestoreAction({
      inPartyRoom: true,
      roomEntryPrePlayEligible: true,
      selectedFileName: "Old.Movie.mkv",
      syncState: "connected",
      hasActiveStream: false,
      participants: hostWithNoFile,
      localUsername: "Me",
    }),
    "load",
  );
  assert.equal(
    fm.resolveRecentRoomAutoRestoreAction({
      inPartyRoom: true,
      roomEntryPrePlayEligible: true,
      selectedFileName: "Dune.Part.Two.2024.mkv",
      syncState: "connected",
      hasActiveStream: false,
      participants: hostWithNewMovie,
      localUsername: "Me",
    }),
    "load",
  );
});
