import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

type RoomBackdropModule = typeof import("../src/lib/roomBackdrop");
type ResumeModule = typeof import("../src/lib/resume");
type PlaylistModule = typeof import("../src/lib/playlist");
type OfficialRatingsModule = typeof import("../src/lib/officialRatings");

async function loadBundledModule<T>(relEntry: string): Promise<T> {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-test-mod-"));
  const outFile = path.join(outDir, "bundle.mjs");
  try {
    buildSync({
      entryPoints: [path.join(REPO_ROOT, relEntry)],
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

const {
  resolveBackdropPrewarmTarget,
  resolveCinemaLobbyLayout,
  resolveFolderSeriesTitle,
  resolveRoomBackdropContext,
  shouldShowPrePlayLounge,
} = await loadBundledModule<RoomBackdropModule>("src/lib/roomBackdrop.ts");
const { resolveSavedResumeSecsForFile } =
  await loadBundledModule<ResumeModule>("src/lib/resume.ts");
const { hasEpisodesDrawerAccess } =
  await loadBundledModule<PlaylistModule>("src/lib/playlist.ts");
const { getSeasonCatalogEpisodes, isOngoingShowRatings } =
  await loadBundledModule<OfficialRatingsModule>("src/lib/officialRatings.ts");

function makeParticipant(username: string, fileName: string | null) {
  return {
    username,
    isReady: true,
    isPaused: true,
    position: 0,
    fileName,
    fileDuration: fileName ? 2700 : null,
  };
}

test("resolveRoomBackdropContext follows priority: stream > local-ready > host peer > majority peer", () => {
  const participants = [
    makeParticipant("Alice", "Breaking.Bad.S01E01.mkv"),
    makeParticipant("HostBob", "The.X-Files.S03E02.1080p.mkv"),
    makeParticipant("Charlie", "Breaking.Bad.S01E01.mkv"),
  ];

  // 1. Active stream wins over everything.
  const streamCtx = resolveRoomBackdropContext({
    activeStreamMedia: "Interstellar.2014.1080p.mkv",
    activeStreamHost: "StreamerZ",
    localReadyFileName: "Dune.2021.mkv",
    participants,
    localUsername: "Me",
    hostUsername: "HostBob",
  });
  assert.equal(streamCtx?.sourceKind, "stream");
  assert.equal(streamCtx?.actorUsername, "StreamerZ");
  assert.equal(streamCtx?.mediaName, "Interstellar.2014.1080p.mkv");

  // 2. Local ready beats peers when no stream is active.
  const localCtx = resolveRoomBackdropContext({
    localReadyFileName: "The.X-Files.S03E02.1080p.mkv",
    participants,
    localUsername: "Me",
    hostUsername: "HostBob",
  });
  assert.equal(localCtx?.sourceKind, "local-ready");
  assert.equal(localCtx?.episodeBadge, "S03E02");
  assert.equal(localCtx?.actorUsername, null);
  assert.ok(localCtx && !localCtx.displayTitle.includes("S03E02"), "redundant badge should be stripped");

  // 3. Host peer wins over majority peer when no stream and no local ready file.
  const hostCtx = resolveRoomBackdropContext({
    participants,
    localUsername: "Me",
    hostUsername: "HostBob",
  });
  assert.equal(hostCtx?.sourceKind, "peer");
  assert.equal(hostCtx?.actorUsername, "HostBob");
  assert.equal(hostCtx?.episodeBadge, "S03E02");

  // 4. Without a host file, majority peer file wins.
  const majorityCtx = resolveRoomBackdropContext({
    participants: [
      makeParticipant("Solo", "Severance.S01E01.mkv"),
      makeParticipant("Peer1", "Breaking.Bad.S02E05.mkv"),
      makeParticipant("Peer2", "Breaking.Bad.S02E05.mkv"),
    ],
    localUsername: "Me",
    hostUsername: "MissingHost",
  });
  assert.equal(majorityCtx?.sourceKind, "peer");
  assert.equal(majorityCtx?.mediaName, "Breaking.Bad.S02E05.mkv");
  assert.equal(majorityCtx?.actorUsername, "Peer1");
});

test("resolveRoomBackdropContext ignores hashed peer filenames and redacts names in privacy mode", () => {
  const hashedOnly = resolveRoomBackdropContext({
    participants: [makeParticipant("Peer1", "a1b2c3d4e5f6.mkv")],
    localUsername: "Me",
  });
  assert.equal(hashedOnly, null);

  const privateStream = resolveRoomBackdropContext({
    activeStreamMedia: "The.X-Files.S03E02.mkv",
    activeStreamHost: "SecretHost",
    participants: [],
    localUsername: "Me",
    hideParticipants: true,
  });
  assert.equal(privateStream?.actorUsername, null);

  const privatePeer = resolveRoomBackdropContext({
    participants: [makeParticipant("SecretPeer", "The.X-Files.S03E02.mkv")],
    localUsername: "Me",
    hideParticipants: true,
  });
  assert.equal(privatePeer?.actorUsername, null);
});

test("resolveRoomBackdropContext uses folder-aware localReadyEpisodeBadge without duplicating it in title", () => {
  const folderEpisode = resolveRoomBackdropContext({
    localReadyFileName: "04 - Cancer Man.mkv",
    localReadyEpisodeBadge: "S03E04",
    participants: [],
    localUsername: "Me",
  });
  assert.equal(folderEpisode?.episodeBadge, "S03E04");

  const upgradedBadge = resolveRoomBackdropContext({
    localReadyFileName: "The X-Files - Ep 02.mkv",
    localReadyEpisodeBadge: "S03E02",
    participants: [],
    localUsername: "Me",
  });
  assert.equal(upgradedBadge?.episodeBadge, "S03E02");
  assert.ok(
    upgradedBadge && !upgradedBadge.displayTitle.includes("EP 02") && !upgradedBadge.displayTitle.includes("S03E02"),
    "neither old nor overridden badge should duplicate in displayTitle",
  );
});

test("shouldShowPrePlayLounge strictly enforces non-annoying entry-only rules", () => {
  const base = {
    roomCode: "123456",
    miniMode: false,
    loaded: true,
    paused: true,
    playerError: null,
    streamCurtainActive: false,
    joiningStream: false,
    entryPrePlayEligible: true,
    sessionHasPlayed: false,
    dismissed: false,
  };

  assert.equal(shouldShowPrePlayLounge(base), true);
  assert.equal(shouldShowPrePlayLounge({ ...base, roomCode: "" }), false, "solo mode");
  assert.equal(shouldShowPrePlayLounge({ ...base, miniMode: true }), false, "mini mode");
  assert.equal(shouldShowPrePlayLounge({ ...base, loaded: false }), false, "not loaded");
  assert.equal(shouldShowPrePlayLounge({ ...base, paused: false }), false, "already playing");
  assert.equal(shouldShowPrePlayLounge({ ...base, playerError: "err" }), false, "player error");
  assert.equal(shouldShowPrePlayLounge({ ...base, streamCurtainActive: true }), false, "stream curtain");
  assert.equal(shouldShowPrePlayLounge({ ...base, joiningStream: true }), false, "joining stream");
  assert.equal(shouldShowPrePlayLounge({ ...base, entryPrePlayEligible: false }), false, "manual pick");
  assert.equal(shouldShowPrePlayLounge({ ...base, sessionHasPlayed: true }), false, "already played once");
  assert.equal(shouldShowPrePlayLounge({ ...base, dismissed: true }), false, "dismissed by user");

  // Keeps Pre-Play Lounge active from t=0ms while auto-restored file finishes opening in mpv.
  assert.equal(
    shouldShowPrePlayLounge({ ...base, loaded: false, loadingAutoRestored: true }),
    true,
    "auto-restoring on entry",
  );
  assert.equal(
    shouldShowPrePlayLounge({
      ...base,
      loaded: false,
      loadingAutoRestored: true,
      entryPrePlayEligible: false,
    }),
    false,
    "auto-restoring denied when ineligible",
  );
  assert.equal(
    shouldShowPrePlayLounge({
      ...base,
      loaded: false,
      loadingAutoRestored: true,
      sessionHasPlayed: true,
    }),
    false,
    "auto-restoring denied after playback started",
  );
  assert.equal(
    shouldShowPrePlayLounge({
      ...base,
      loaded: false,
      loadingAutoRestored: true,
      dismissed: true,
    }),
    false,
    "auto-restoring denied when dismissed",
  );
  assert.equal(
    shouldShowPrePlayLounge({
      ...base,
      loaded: false,
      loadingAutoRestored: true,
      playerError: "err",
    }),
    false,
    "auto-restoring denied on player error",
  );
});

test("resolveCinemaLobbyLayout adapts cleanly across every stage width, height, chat state, and member count", () => {
  // Wide desktop without chat (1280x720) -> 8 full named chips dynamically
  const wide1280 = resolveCinemaLobbyLayout({
    stageWidth: 1280,
    stageHeight: 720,
    memberCount: 8,
    chatOpen: false,
  });
  assert.equal(wide1280.tier, "wide");
  assert.equal(wide1280.splitParticipants, true);
  assert.equal(wide1280.chipSize, "md");
  assert.equal(wide1280.maxParticipantSlots, 8);
  assert.equal(wide1280.actionSize, "full");
  assert.equal(wide1280.showFloatingChatBtn, true);
  assert.equal(wide1280.voiceMediaPlacement, "corner");
  assert.equal(wide1280.voiceDockCompact, false);

  // Ultra-wide (1920x1080) with 20 members caps generously at 12
  const wide1920 = resolveCinemaLobbyLayout({
    stageWidth: 1920,
    stageHeight: 1080,
    memberCount: 20,
    chatOpen: true,
  });
  assert.equal(wide1920.tier, "wide");
  assert.equal(wide1920.chipSize, "md");
  assert.equal(wide1920.maxParticipantSlots, 12);
  assert.equal(wide1920.showFloatingChatBtn, false);
  assert.equal(wide1920.voiceMediaPlacement, "corner");

  // 1024x720 no chat -> wide with 5 slots from pixel budget and header voice title
  const wide1024 = resolveCinemaLobbyLayout({
    stageWidth: 1024,
    stageHeight: 720,
    memberCount: 8,
    chatOpen: false,
  });
  assert.equal(wide1024.tier, "wide");
  assert.equal(wide1024.chipSize, "md");
  assert.equal(wide1024.maxParticipantSlots, 5);
  assert.equal(wide1024.voiceMediaPlacement, "header");

  // Medium (960 / 839) — e.g. 1280x720 with Chat open -> fills remaining space
  const med960 = resolveCinemaLobbyLayout({
    stageWidth: 960,
    stageHeight: 720,
    memberCount: 5,
    chatOpen: true,
  });
  assert.equal(med960.tier, "medium");
  assert.equal(med960.splitParticipants, true);
  assert.equal(med960.chipSize, "sm");
  assert.equal(med960.maxParticipantSlots, 5);
  assert.equal(med960.actionSize, "full");
  assert.equal(med960.showFloatingChatBtn, false);
  assert.equal(med960.voiceMediaPlacement, "header");

  const med840Short = resolveCinemaLobbyLayout({
    stageWidth: 839,
    stageHeight: 480,
    memberCount: 8,
    chatOpen: true,
  });
  assert.equal(med840Short.tier, "medium");
  assert.equal(med840Short.chipSize, "sm");
  assert.equal(med840Short.maxParticipantSlots, 5);
  assert.equal(med840Short.isShortHeight, true);
  assert.equal(med840Short.actionSize, "compact");

  // Compact (704) — e.g. 1024x640 with Chat open (320px) -> 6 named chips opposite title!
  const compact704 = resolveCinemaLobbyLayout({
    stageWidth: 704,
    stageHeight: 640,
    memberCount: 8,
    chatOpen: true,
  });
  assert.equal(compact704.tier, "compact");
  assert.equal(compact704.splitParticipants, false);
  assert.equal(compact704.chipSize, "sm");
  assert.equal(compact704.maxParticipantSlots, 6);
  assert.equal(compact704.actionSize, "compact");
  assert.equal(compact704.voiceDockCompact, false);

  // Compact below 680 turns Voice dock compact
  const compact640 = resolveCinemaLobbyLayout({
    stageWidth: 640,
    stageHeight: 640,
    memberCount: 1,
    chatOpen: true,
  });
  assert.equal(compact640.tier, "compact");
  assert.equal(compact640.maxParticipantSlots, 5);
  assert.equal(compact640.voiceDockCompact, true);

  // Ultra (584 and 480) — dynamic chips from actual remaining width
  const ultra584 = resolveCinemaLobbyLayout({
    stageWidth: 584,
    stageHeight: 640,
    memberCount: 20,
    chatOpen: true,
  });
  assert.equal(ultra584.tier, "ultra");
  assert.equal(ultra584.splitParticipants, false);
  assert.equal(ultra584.chipSize, "xs");
  assert.equal(ultra584.maxParticipantSlots, 6);
  assert.equal(ultra584.actionSize, "icon-secondary");
  assert.equal(ultra584.voiceDockCompact, true);
  assert.equal(ultra584.showFloatingChatBtn, false);
  assert.equal(ultra584.voiceMediaPlacement, "header");

  const ultra480 = resolveCinemaLobbyLayout({
    stageWidth: 480,
    stageHeight: 640,
    memberCount: 20,
    chatOpen: true,
  });
  assert.equal(ultra480.tier, "ultra");
  assert.equal(ultra480.maxParticipantSlots, 4);
  assert.equal(ultra480.actionSize, "icon-secondary");
});

test("resolveSavedResumeSecsForFile handles direct key, path, filename fallback, bounds, and opt-out", () => {
  const entries = {
    "x-files.s03e02.mkv::2700": {
      positionSecs: 860,
      durationSecs: 2700,
      updatedAt: 200,
      filePath: "D:\\Shows\\X-Files\\S03E02.mkv",
      fileName: "X-Files.S03E02.mkv",
    },
    "other-old": {
      positionSecs: 120,
      durationSecs: 2700,
      updatedAt: 100,
      fileName: "NoPath.S01E01.mkv",
    },
    "other-new": {
      positionSecs: 540,
      durationSecs: 2700,
      updatedAt: 300,
      fileName: "NoPath.S01E01.mkv",
    },
    "too-short": {
      positionSecs: 15,
      durationSecs: 2700,
      updatedAt: 400,
      filePath: "D:\\Shows\\Short.mkv",
      fileName: "Short.mkv",
    },
    "almost-done": {
      positionSecs: 2650,
      durationSecs: 2700,
      updatedAt: 500,
      filePath: "D:\\Shows\\Done.mkv",
      fileName: "Done.mkv",
    },
  };

  assert.equal(
    resolveSavedResumeSecsForFile({
      entries,
      fileName: "X-Files.S03E02.mkv",
      durationSecs: 2700,
      rememberPlaybackPosition: true,
    }),
    860,
    "exact buildMediaFileKey match",
  );
  assert.equal(
    resolveSavedResumeSecsForFile({
      entries,
      filePath: "d:\\shows\\x-files\\s03e02.mkv",
      fileName: "X-Files.S03E02.mkv",
      durationSecs: 0,
      rememberPlaybackPosition: true,
    }),
    860,
    "case-insensitive filePath match when duration not loaded yet",
  );
  assert.equal(
    resolveSavedResumeSecsForFile({
      entries,
      fileName: "C:\\AnyFolder\\NoPath.S01E01.mkv",
      durationSecs: 0,
      rememberPlaybackPosition: true,
    }),
    540,
    "normalized fileName fallback picks most recent updatedAt",
  );
  assert.equal(
    resolveSavedResumeSecsForFile({
      entries,
      filePath: "D:\\Shows\\Short.mkv",
      fileName: "Short.mkv",
      rememberPlaybackPosition: true,
    }),
    0,
    "below RESUME_MIN_SECS returns 0",
  );
  assert.equal(
    resolveSavedResumeSecsForFile({
      entries,
      filePath: "D:\\Shows\\Done.mkv",
      fileName: "Done.mkv",
      rememberPlaybackPosition: true,
    }),
    0,
    "above RESUME_COMPLETE_RATIO returns 0",
  );
  assert.equal(
    resolveSavedResumeSecsForFile({
      entries,
      filePath: "D:\\Shows\\X-Files\\S03E02.mkv",
      fileName: "X-Files.S03E02.mkv",
      durationSecs: 2700,
      rememberPlaybackPosition: false,
    }),
    0,
    "rememberPlaybackPosition=false returns 0",
  );
});

test("Pre-Play Lounge edge-case guards stay wired in shortcuts, WatchRoom, and RoomBackdropLayer", () => {
  const shortcutsSrc = fs
    .readFileSync(path.join(REPO_ROOT, "src/hooks/usePlayerShortcuts.ts"), "utf8")
    .replace(/\r\n/g, "\n");
  assert.ok(
    shortcutsSrc.includes("if (onStartPrePlayLounge?.())"),
    "Space/KeyK should trigger onStartPrePlayLounge while !player.loaded",
  );
  assert.ok(
    shortcutsSrc.includes("if (!ctrlLock.lockedForLocalUser) {\n          onDismissPrePlayLounge?.();"),
    "Space/KeyK must not dismiss Pre-Play Lounge when host-only locked",
  );
  const seekGuardIdx = shortcutsSrc.indexOf("if (ctrlLock.lockedForLocalUser && !aligning)");
  const seekDismissIdx = shortcutsSrc.indexOf("onDismissPrePlayLounge?.();", seekGuardIdx);
  assert.ok(
    seekGuardIdx > -1 && seekDismissIdx > seekGuardIdx,
    "seek shortcuts must check ctrlLock before calling onDismissPrePlayLounge",
  );

  const watchRoomSrc = fs
    .readFileSync(path.join(REPO_ROOT, "src/components/WatchRoom.tsx"), "utf8")
    .replace(/\r\n/g, "\n");
  assert.ok(
    watchRoomSrc.includes("roomEntryPrePlayEligible && !prePlayDismissed"),
    "lobbyStageActive must respect prePlayDismissed during auto-restore loading",
  );

  const backdropSrc = fs
    .readFileSync(path.join(REPO_ROOT, "src/components/RoomBackdropLayer.tsx"), "utf8")
    .replace(/\r\n/g, "\n");
  assert.ok(
    backdropSrc.includes("ep-backdrop-liquid-out"),
    "RoomBackdropLayer must fade out cleanly when clearing artwork",
  );
  assert.ok(
    backdropSrc.includes("animateEntryUrl === displayedUrl"),
    "RoomBackdropLayer must not re-run entry animation when switching back from voice stage",
  );

  const stageSrc = fs
    .readFileSync(path.join(REPO_ROOT, "src/components/PartyVoiceStage.tsx"), "utf8")
    .replace(/\r\n/g, "\n");
  assert.ok(
    stageSrc.includes('renderParticipantChip(entry, "watching", voicePresence.exiting)'),
    "extraWatchers chips in Mode B must use 'watching' hop zone so joining/leaving voice triggers parabolic hop",
  );
  assert.ok(
    stageSrc.includes("ep-cinema-bar-out") && stageSrc.includes("ep-voice-stage-out"),
    "PartyVoiceStage must use dedicated cinema-bar-out and voice-stage-out exit animations",
  );
  assert.ok(
    stageSrc.includes("prevRectsRef.current.clear()"),
    "PartyVoiceStage must clear stale FLIP rects when leaving Voice Stage",
  );

  const sharedSrc = fs
    .readFileSync(path.join(REPO_ROOT, "src/components/PartyLoungeShared.tsx"), "utf8")
    .replace(/\r\n/g, "\n");
  assert.ok(
    sharedSrc.includes('matchedSourceEl.style.visibility = "hidden"'),
    "useAvatarHopRef must hide the source avatar during the flying parabolic hop to prevent double avatars",
  );
  assert.ok(
    sharedSrc.includes("el.offsetWidth || toRect.width"),
    "useAvatarHopRef must compute clone base size from unscaled offsetWidth to prevent scale-snap",
  );
  assert.ok(
    sharedSrc.includes("ep-voice-tile-land"),
    "useAvatarHopRef must trigger destination card landing cushion on touchdown",
  );

  const chatSidebarSrc = fs
    .readFileSync(path.join(REPO_ROOT, "src/components/ChatSidebar.tsx"), "utf8")
    .replace(/\r\n/g, "\n");
  assert.ok(
    chatSidebarSrc.includes("const hasActiveVoice = voiceEnabled && (voiceJoined || voiceActiveCount > 0);"),
    "ChatSidebar must track active voice when any peer joins voice",
  );
  assert.ok(
    !chatSidebarSrc.includes('localStorage.getItem("ep.voiceStripExpanded")'),
    "ChatSidebar must not permanently suppress auto-expand via localStorage",
  );
  assert.ok(
    chatSidebarSrc.includes("hasActiveVoice && effectiveVoiceExpanded"),
    "ChatSidebar header must expose the collapse pill whenever voice cards are expanded",
  );

  const chatVoiceSrc = fs
    .readFileSync(path.join(REPO_ROOT, "src/components/ChatVoiceStrip.tsx"), "utf8")
    .replace(/\r\n/g, "\n");
  assert.ok(
    chatVoiceSrc.includes("const hasLiveVoice = voiceJoined || activeVoiceMemberCount > 0;"),
    "ChatVoiceStrip must support expanded voice cards when peers are in voice before local join",
  );
  assert.ok(
    chatVoiceSrc.includes("<VoiceHopAvatarSpan peerKey={meta.peerKey} active={effectiveExpanded && !exiting}>"),
    "ChatVoiceStrip expanded voice cards must wrap avatars in VoiceHopAvatarSpan",
  );
});

test("resolveFolderSeriesTitle and resolveRoomBackdropContext enrich folder-scoped episode names", () => {
  assert.equal(
    resolveFolderSeriesTitle("Season 3", "D:\\Series\\The X-Files\\Season 3\\04 - Cancer Man.mkv"),
    "The X-Files",
  );
  assert.equal(resolveFolderSeriesTitle("The X-Files - Season 3", null), "The X-Files");
  assert.equal(resolveFolderSeriesTitle("Movies", "D:\\Movies\\Fjord 2026.mkv"), null);
  // Never climb past generic bucket folders into Windows/Linux user profile dirs (e.g. 20183105 / engy1)
  assert.equal(resolveFolderSeriesTitle("Downloads", "C:\\Users\\20183105\\Downloads\\02.mkv"), null);
  assert.equal(
    resolveFolderSeriesTitle("Desktop", "C:\\Users\\20183105\\Desktop\\Harry.Potter.S01E02.mkv"),
    null,
  );
  assert.equal(resolveFolderSeriesTitle("20183105", "C:\\Users\\20183105\\02.mkv"), null);
  assert.equal(resolveFolderSeriesTitle("engy1", "C:\\Users\\engy1\\02.mkv"), null);
  assert.equal(resolveFolderSeriesTitle("Season 1", "C:\\Users\\20183105\\Season 1\\02.mkv"), null);

  const downloadsCtx = resolveRoomBackdropContext({
    localReadyFileName: "Harry.Potter.S01E02.mkv",
    localReadyEpisodeBadge: "S01E02",
    localReadyFolderName: "Downloads",
    localReadyFilePath: "C:\\Users\\20183105\\Downloads\\Harry.Potter.S01E02.mkv",
    participants: [],
    localUsername: "Mkawy",
  });
  assert.equal(downloadsCtx?.displayTitle, "Harry Potter");
  assert.equal(downloadsCtx?.mediaName, "Harry.Potter.S01E02.mkv");

  const folderCtx = resolveRoomBackdropContext({
    localReadyFileName: "04 - Cancer Man.mkv",
    localReadyEpisodeBadge: "S03E04",
    localReadyFolderName: "Season 3",
    localReadyFilePath: "D:\\Series\\The X-Files\\Season 3\\04 - Cancer Man.mkv",
    participants: [],
    localUsername: "Me",
  });
  assert.equal(folderCtx?.displayTitle, "The X-Files");
  assert.equal(folderCtx?.mediaName, "The X-Files S03E04");
  assert.equal(folderCtx?.episodeBadge, "S03E04");
  assert.equal(
    resolveBackdropPrewarmTarget(
      "04 - Cancer Man.mkv",
      "S03E04",
      "Season 3",
      "D:\\Series\\The X-Files\\Season 3\\04 - Cancer Man.mkv",
    ),
    "The X-Files S03E04",
  );

  // Explicit filename with show name is not overwritten
  const fullCtx = resolveRoomBackdropContext({
    localReadyFileName: "The.X-Files.S03E04.Cancer.Man.mkv",
    localReadyEpisodeBadge: "S03E04",
    localReadyFolderName: "Season 3",
    localReadyFilePath: "D:\\Series\\The X-Files\\Season 3\\The.X-Files.S03E04.Cancer.Man.mkv",
    participants: [],
    localUsername: "Me",
  });
  assert.equal(fullCtx?.mediaName, "The.X-Files.S03E04.Cancer.Man.mkv");

  // Explicit filename with show name is not overwritten even inside a random personal folder (e.g. "engy1")
  const personalFolderCtx = resolveRoomBackdropContext({
    localReadyFileName: "Harry.Potter.S01E01.The.Boy.Who.Lived.1080p.mkv",
    localReadyEpisodeBadge: "S01E01",
    localReadyFolderName: "engy1",
    localReadyFilePath: "D:\\engy1\\Harry.Potter.S01E01.The.Boy.Who.Lived.1080p.mkv",
    participants: [],
    localUsername: "Engy",
  });
  assert.equal(personalFolderCtx?.displayTitle, "Harry Potter — The Boy Who Lived");
  assert.equal(personalFolderCtx?.mediaName, "Harry.Potter.S01E01.The.Boy.Who.Lived.1080p.mkv");
  assert.equal(personalFolderCtx?.episodeBadge, "S01E01");

  const bareShowSxxExxCtx = resolveRoomBackdropContext({
    localReadyFileName: "Breaking.Bad.S01E01.mkv",
    localReadyEpisodeBadge: "S01E01",
    localReadyFolderName: "engy1",
    localReadyFilePath: "D:\\engy1\\Breaking.Bad.S01E01.mkv",
    participants: [],
    localUsername: "Engy",
  });
  assert.equal(bareShowSxxExxCtx?.displayTitle, "Breaking Bad");
  assert.equal(bareShowSxxExxCtx?.mediaName, "Breaking.Bad.S01E01.mkv");

  // Episode-only filename starting with S01E01 MUST still enrich from series folder
  const epFirstCtx = resolveRoomBackdropContext({
    localReadyFileName: "S01E01 - The Boy Who Lived.mkv",
    localReadyEpisodeBadge: "S01E01",
    localReadyFolderName: "Season 1",
    localReadyFilePath: "D:\\Series\\Harry Potter\\Season 1\\S01E01 - The Boy Who Lived.mkv",
    participants: [],
    localUsername: "Engy",
  });
  assert.equal(epFirstCtx?.displayTitle, "Harry Potter");
  assert.equal(epFirstCtx?.mediaName, "Harry Potter S01E01");

  // "Ep 02" and Arabic "الحلقة 1" with explicit show name MUST NOT be overwritten by "engy1"
  const epWordCtx = resolveRoomBackdropContext({
    localReadyFileName: "The X-Files - Ep 02.mkv",
    localReadyEpisodeBadge: "S03E02",
    localReadyFolderName: "engy1",
    localReadyFilePath: "D:\\engy1\\The X-Files - Ep 02.mkv",
    participants: [],
    localUsername: "Engy",
  });
  assert.equal(epWordCtx?.displayTitle, "The X-Files");
  assert.equal(epWordCtx?.mediaName, "The X-Files - Ep 02.mkv");

  const arabicEpCtx = resolveRoomBackdropContext({
    localReadyFileName: "هاري بوتر الحلقة 1.mkv",
    localReadyEpisodeBadge: "S01E01",
    localReadyFolderName: "engy1",
    localReadyFilePath: "D:\\engy1\\هاري بوتر الحلقة 1.mkv",
    participants: [],
    localUsername: "Engy",
  });
  assert.equal(arabicEpCtx?.displayTitle, "هاري بوتر الحلقة 1");
  assert.equal(arabicEpCtx?.mediaName, "هاري بوتر الحلقة 1.mkv");

  // Generic movie folder without episode badge is left untouched
  const movieCtx = resolveRoomBackdropContext({
    localReadyFileName: "Fjord.2026.1080p.mkv",
    localReadyFolderName: "Movies",
    localReadyFilePath: "D:\\Movies\\Fjord.2026.1080p.mkv",
    participants: [],
    localUsername: "Me",
  });
  assert.equal(movieCtx?.mediaName, "Fjord.2026.1080p.mkv");
});

test("WatchRoom and PartyVoiceStage preserve cinema exit backdrop, avoid fetch abort on load, and defer title card", () => {
  const watchRoomSrc = fs
    .readFileSync(path.join(REPO_ROOT, "src/components/WatchRoom.tsx"), "utf8")
    .replace(/\r\n/g, "\n");
  assert.ok(
    watchRoomSrc.includes("if (lobbyStagePresence.exiting) {\n        return;\n      }"),
    "WatchRoom must not clear streamBackdropUrls while lobbyStagePresence is exiting",
  );
  assert.ok(
    watchRoomSrc.includes(
      "[roomBackdropTargetMedia, skipBackdropFetch, lobbyStagePresence.exiting, streamRole]",
    ),
    "fetchStreamBackdrop effect must not depend on reactive loaded",
  );
  assert.ok(
    watchRoomSrc.includes("pendingDeferredTitleCardRef.current = displayName"),
    "WatchRoom must defer EpisodeTitleCard while Pre-Play Lounge is active",
  );
  assert.ok(
    watchRoomSrc.includes("!miniMode && !lobbyStageActive && (\n        <EpisodeTitleCard"),
    "EpisodeTitleCard must be hidden while lobbyStageActive is true",
  );

  const stageSrc = fs
    .readFileSync(path.join(REPO_ROOT, "src/components/PartyVoiceStage.tsx"), "utf8")
    .replace(/\r\n/g, "\n");
  assert.ok(
    stageSrc.includes("effectiveBackdropVisible\n            ? \"ep-room-cinema-out pointer-events-none\""),
    "PartyVoiceStage must latch effectiveBackdropVisible during exit so it uses ep-room-cinema-out",
  );

  const globalsCss = fs
    .readFileSync(path.join(REPO_ROOT, "src/styles/globals.css"), "utf8")
    .replace(/\r\n/g, "\n");
  const speakingBackdropMatch = globalsCss.match(
    /\[data-has-backdrop="true"\]\s+\.ep-voice-tile\[data-speaking="true"\]\s*\{([^}]*)\}/,
  );
  assert.ok(
    speakingBackdropMatch &&
      speakingBackdropMatch[1].includes(
        "border-color: rgba(var(--ep-tile-accent, 167, 139, 250), 0.92)",
      ),
    "Backdrop voice tiles must preserve the speaking accent border-color override",
  );
});

test("hasEpisodesDrawerAccess supports ongoing weekly series with a single episode while hiding for movies", () => {
  assert.equal(
    hasEpisodesDrawerAccess([{ episodeBadge: null, episode: null }], null, 0),
    false,
    "standalone movie without folder or queue",
  );
  assert.equal(
    hasEpisodesDrawerAccess([{ episodeBadge: "S01E01", episode: 1 }], null, 0),
    true,
    "single weekly episode with S01E01 badge",
  );
  assert.equal(
    hasEpisodesDrawerAccess([{ episodeBadge: null, episode: 2 }], null, 0),
    true,
    "single remaining episode after deleting earlier ones",
  );
  assert.equal(
    hasEpisodesDrawerAccess([{ episodeBadge: null, episode: null }], null, 1),
    true,
    "queued item keeps episodes drawer accessible",
  );
  assert.equal(
    hasEpisodesDrawerAccess([], "Season 1", 0),
    true,
    "explicit season folder keeps episodes drawer accessible",
  );
});

test("isOngoingShowRatings and getSeasonCatalogEpisodes handle weekly airing shows and upcoming episodes", () => {
  const nowMs = Date.parse("2026-12-28T12:00:00Z");
  const weeklyShow = {
    showKey: "harry potter",
    showTitle: "Harry Potter",
    source: "tvmaze" as const,
    showRating: 8.4,
    episodes: { S01E01: 8.6 },
    episodeTitles: {
      S01E01: "The Boy Who Lived",
      S01E02: "The Vanishing Glass",
      S01E03: "The Letters from No One",
      S02E01: "Later Season",
    },
    episodeStills: {
      S01E01: "https://static.tvmaze.com/uploads/images/medium_landscape/1/1.jpg",
    },
    episodeRuntimes: { S01E01: 58, S01E02: 55 },
    episodeAirdates: {
      S01E01: "2026-12-21",
      S01E02: "2026-12-29",
      S01E03: "2027-01-05",
      S02E01: "2028-01-01",
    },
    updatedAt: nowMs,
  };

  assert.equal(isOngoingShowRatings(weeklyShow, nowMs), true, "recent + upcoming show is ongoing");
  assert.equal(
    isOngoingShowRatings(
      { ...weeklyShow, episodeAirdates: { S01E01: "2010-01-01" } },
      nowMs,
    ),
    false,
    "old finished show uses normal 7-day cache",
  );

  const s1 = getSeasonCatalogEpisodes(weeklyShow, 1, nowMs);
  assert.equal(s1.length, 3, "filters to season 1 only");
  assert.equal(s1[0].badgeKey, "S01E01");
  assert.equal(s1[0].status, "aired");
  assert.equal(s1[0].rating, 8.6);
  assert.equal(s1[1].badgeKey, "S01E02");
  assert.equal(s1[1].status, "upcoming");
  assert.equal(s1[1].title, "The Vanishing Glass");
  assert.equal(s1[1].rating, null);
  assert.equal(s1[2].badgeKey, "S01E03");
  assert.equal(s1[2].status, "upcoming");
});
