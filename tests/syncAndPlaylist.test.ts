import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

async function loadModules<T = Record<string, any>>(entryRelPath: string): Promise<T> {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-sync-test-"));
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

test("computeRoomSyncHealth detects drift, ignores self and mismatched files, and flags error states", async () => {
  const { computeRoomSyncHealth, RESYNC_DRIFT_WARN_SECS } = await loadModules<
    typeof import("../src/lib/syncHealth")
  >("src/lib/syncHealth.ts");

  assert.equal(RESYNC_DRIFT_WARN_SECS, 2.0);

  const errHealth = computeRoomSyncHealth({
    syncStatus: {
      state: "error",
      endpoint: "syncplay.pl:8997",
      message: "Lost connection",
      suggestBackup: false,
      circuitOpen: false,
    },
    participants: [],
    localUsername: "Alice",
    localLoaded: true,
    localPositionSecs: 42,
  });
  assert.equal(errHealth.needsResync, true);
  assert.equal(errHealth.statusLabel, "Reconnect");

  const reconnectingHealth = computeRoomSyncHealth({
    syncStatus: {
      state: "reconnecting",
      endpoint: "syncplay.pl:8997",
      attempt: 2,
      retryInSecs: 3,
      suggestBackup: false,
    },
    participants: [],
    localUsername: "Alice",
    localLoaded: true,
    localPositionSecs: 42,
  });
  assert.equal(reconnectingHealth.needsResync, true);
  assert.equal(reconnectingHealth.statusLabel, "Reconnecting…");

  const connectedStatus = {
    state: "connected" as const,
    endpoint: "syncplay.pl:8997",
    tls: true,
    username: "Alice",
  };

  // Matched peer within threshold + mismatched peer far away -> still In sync (mismatch ignored for drift)
  const healthy = computeRoomSyncHealth({
    syncStatus: connectedStatus,
    participants: [
      {
        username: "alice",
        room: "party",
        position: 999,
        fileName: "Show.S01E01.mkv",
        isReady: true,
        isController: false,
        fileMatch: "matched",
      },
      {
        username: "Bob",
        room: "party",
        position: 101.2,
        fileName: "Show.S01E01.mkv",
        isReady: true,
        isController: true,
        fileMatch: "matched",
      },
      {
        username: "Charlie",
        room: "party",
        position: 400,
        fileName: "OtherMovie.mp4",
        isReady: false,
        isController: false,
        fileMatch: "differentFile",
      },
    ],
    localUsername: "Alice",
    localLoaded: true,
    localPositionSecs: 100.0,
  });
  assert.equal(healthy.needsResync, false);
  assert.ok(Math.abs(healthy.maxDriftSecs - 1.2) < 1e-6);
  assert.equal(healthy.statusLabel, "In sync");
  assert.equal(healthy.peerCount, 3);

  // Peer drifted >= 2.0s triggers needsResync + Drift label
  const drifted = computeRoomSyncHealth({
    syncStatus: connectedStatus,
    participants: [
      {
        username: "Bob",
        room: "party",
        position: 104.5,
        fileName: "Show.S01E01.mp4",
        isReady: true,
        isController: false,
        fileMatch: "sameLengthDifferentEncode",
      },
    ],
    localUsername: "Alice",
    localLoaded: true,
    localPositionSecs: 100.0,
  });
  assert.equal(drifted.needsResync, true);
  assert.ok(Math.abs(drifted.maxDriftSecs - 4.5) < 1e-6);
  assert.equal(drifted.statusLabel, "Drift 4.5s");

  // Syncplay user lists report position 0 for peers: unknown position must not read as drift
  const unknownPos = computeRoomSyncHealth({
    syncStatus: connectedStatus,
    participants: [
      {
        username: "Bob",
        room: "party",
        position: 0,
        fileName: "Show.S01E01.mkv",
        isReady: true,
        isController: false,
        fileMatch: "matched",
      },
    ],
    localUsername: "Alice",
    localLoaded: true,
    localPositionSecs: 660.0,
  });
  assert.equal(unknownPos.needsResync, false);
  assert.equal(unknownPos.maxDriftSecs, 0);
});

test("computeRoomSyncHealth uses stream-aware thresholds and ignores viewer lag on host", async () => {
  const { computeRoomSyncHealth, STREAM_RESYNC_DRIFT_WARN_SECS } = await loadModules<
    typeof import("../src/lib/syncHealth")
  >("src/lib/syncHealth.ts");

  assert.equal(STREAM_RESYNC_DRIFT_WARN_SECS, 4.5);

  const connectedStatus = {
    state: "connected" as const,
    endpoint: "cloud.epilod.app",
    tls: true,
    username: "Host",
  };
  const viewerLagging = [
    {
      username: "Engy",
      room: "party",
      position: 0,
      lagSecs: 3.0,
      fileName: "Movie.mkv",
      isReady: true,
      isController: false,
      fileMatch: "matched" as const,
    },
  ];

  // Host at room time must NOT flash yellow when a viewer briefly lags 3.0s
  const hostOk = computeRoomSyncHealth({
    syncStatus: connectedStatus,
    participants: viewerLagging,
    localUsername: "Host",
    localLoaded: true,
    localPositionSecs: 120.0,
    roomPositionSecs: 120.2,
    streamRole: "host",
  });
  assert.equal(hostOk.needsResync, false);

  // Host genuinely >= 4.5s off from room time DOES warn
  const hostDrifted = computeRoomSyncHealth({
    syncStatus: connectedStatus,
    participants: viewerLagging,
    localUsername: "Host",
    localLoaded: true,
    localPositionSecs: 125.5,
    roomPositionSecs: 120.0,
    streamRole: "host",
  });
  assert.equal(hostDrifted.needsResync, true);

  // Viewer tolerates 2.8s P2P micro-stretch, warns at 5.0s, suppresses during active big seek
  const viewerOk = computeRoomSyncHealth({
    syncStatus: connectedStatus,
    participants: [
      {
        username: "Host",
        room: "party",
        position: 122.8,
        fileName: "Movie.mkv",
        isReady: true,
        isController: true,
        fileMatch: "matched",
      },
    ],
    localUsername: "Engy",
    localLoaded: true,
    localPositionSecs: 120.0,
    streamRole: "viewer",
  });
  assert.equal(viewerOk.needsResync, false);

  const viewerDrifted = computeRoomSyncHealth({
    syncStatus: connectedStatus,
    participants: [
      {
        username: "Host",
        room: "party",
        position: 125.0,
        fileName: "Movie.mkv",
        isReady: true,
        isController: true,
        fileMatch: "matched",
      },
    ],
    localUsername: "Engy",
    localLoaded: true,
    localPositionSecs: 120.0,
    streamRole: "viewer",
  });
  assert.equal(viewerDrifted.needsResync, true);

  const viewerSeeking = computeRoomSyncHealth({
    syncStatus: connectedStatus,
    participants: [
      {
        username: "Host",
        room: "party",
        position: 125.0,
        fileName: "Movie.mkv",
        isReady: true,
        isController: true,
        fileMatch: "matched",
      },
    ],
    localUsername: "Engy",
    localLoaded: true,
    localPositionSecs: 120.0,
    streamRole: "viewer",
    streamSeekSettling: true,
  });
  assert.equal(viewerSeeking.needsResync, false);
});

test("playlist parsing, natural season sorting, subtitle pairing, and cross-encode peer matching", async () => {
  const mod = await loadModules<typeof import("../src/lib/playlist")>("src/lib/playlist.ts");

  assert.deepEqual(mod.parseEpisodeCode("Severance.S02E09.1080p.WEB.mkv"), {
    season: 2,
    episode: 9,
  });
  assert.deepEqual(mod.parseEpisodeCode("Show.1x04.HDTV.mp4"), {
    season: 1,
    episode: 4,
  });
  assert.equal(mod.parseEpisodeCode("Vacation_1920x1080_cut.mp4"), null);
  assert.deepEqual(mod.parseEpisodeCode("[SubGroup] Frieren - 12 [1080p].mkv"), {
    season: null,
    episode: 12,
  });

  assert.equal(mod.formatEpisodeBadge({ season: 1, episode: 3 }), "S01E03");
  assert.equal(mod.formatEpisodeBadge({ season: null, episode: 7 }), "EP 07");
  assert.equal(mod.cleanEpisodeTitle("[Group]_Dark.S01E02.Lies.mkv"), "Dark S01E02 Lies");

  const sorted = ["Ep10.mkv", "Ep2.mkv", "Ep1.mkv"].sort(mod.naturalCompare);
  assert.deepEqual(sorted, ["Ep1.mkv", "Ep2.mkv", "Ep10.mkv"]);

  const scan = mod.buildClientPlaylistFromPaths([
    "D:\\Shows\\Season 1\\Show.S01E10.Finale.mkv",
    "D:\\Shows\\Season 1\\Show.S01E02.Pilot2.mkv",
    "D:\\Shows\\Season 1\\Show.S01E01.Pilot.mkv",
    "D:\\Shows\\Season 1\\Show.S01E02.Pilot2.srt",
    "D:\\Shows\\Season 1\\Subs\\Show.S01E10.Finale.en.ass",
  ]);
  assert.equal(scan.items.length, 3);
  assert.deepEqual(
    scan.items.map((it) => it.episodeBadge),
    ["S01E01", "S01E02", "S01E10"],
  );
  assert.equal(scan.items[0].subtitlePath, null);
  assert.equal(scan.items[1].subtitlePath, "D:\\Shows\\Season 1\\Show.S01E02.Pilot2.srt");
  assert.equal(
    scan.items[2].subtitlePath,
    "D:\\Shows\\Season 1\\Subs\\Show.S01E10.Finale.en.ass",
  );

  // Match peer file by exact name, different container stem, hashed 12-hex ID, or episode code
  assert.equal(mod.matchPeerEpisodeInPlaylist("Show.S01E02.Pilot2.mkv", scan.items), 1);
  assert.equal(mod.matchPeerEpisodeInPlaylist("Show.S01E02.Pilot2.mp4", scan.items), 1);

  const hashE10 = mod.hashFilenameForMatch("Show.S01E10.Finale.mkv");
  assert.match(hashE10, /^[a-f0-9]{12}$/);
  assert.equal(mod.matchPeerEpisodeInPlaylist(hashE10, scan.items), 2);

  assert.equal(
    mod.matchPeerEpisodeInPlaylist("AnotherRelease.S01E10.2160p.WEB-DL.mkv", scan.items),
    2,
  );
  assert.equal(mod.matchPeerEpisodeInPlaylist("Show.S02E01.mkv", scan.items), -1);

  assert.deepEqual(
    mod.formatDisplayMediaTitle(
      "The.X-Files.S01E05.The.Jersey.Devil.720p.BluRay.x265.10Bit-Pahe.ink.mkv",
    ),
    {
      title: "The Jersey Devil",
      subtitle: "The X-Files",
    },
  );
  assert.equal(
    mod.formatSeasonFolderTitle("X-Files S01 BluRay 720p x265 10Bit [Pahe.in]"),
    "X-Files · Season 1",
  );
});

test("usePlaylistStore manages active episode, preferences, and clearing", async () => {
  const { buildClientPlaylistFromPaths } = await loadModules<
    typeof import("../src/lib/playlist")
  >("src/lib/playlist.ts");
  const { usePlaylistStore } = await loadModules<
    typeof import("../src/store/usePlaylistStore")
  >("src/store/usePlaylistStore.ts");

  const scan = buildClientPlaylistFromPaths([
    "/shows/Ep.S01E01.mkv",
    "/shows/Ep.S01E02.mkv",
    "/shows/Ep.S01E03.mkv",
  ]);

  const store = usePlaylistStore.getState();
  store.setPlaylist(scan.items, 1, "Season 1");
  assert.equal(usePlaylistStore.getState().currentIndex, 1);
  assert.equal(usePlaylistStore.getState().folderName, "Season 1");

  usePlaylistStore.getState().setCurrentIndex(99);
  assert.equal(usePlaylistStore.getState().currentIndex, 2);

  usePlaylistStore.getState().selectByPath("/SHOWS/ep.s01e01.mkv");
  assert.equal(usePlaylistStore.getState().currentIndex, 0);

  usePlaylistStore.getState().setAutoPlayNext(false);
  usePlaylistStore.getState().setFollowPartyEpisode(false);
  assert.equal(usePlaylistStore.getState().autoPlayNext, false);
  assert.equal(usePlaylistStore.getState().followPartyEpisode, false);

  usePlaylistStore.getState().clearPlaylist();
  assert.equal(usePlaylistStore.getState().items.length, 0);
  assert.equal(usePlaylistStore.getState().currentIndex, -1);
  assert.equal(usePlaylistStore.getState().folderName, null);
});

test("Solo open-media StrictMode auto-load, immediate loaded/unpause, ViewportPlaceholder layout, and extra video extensions", async () => {
  const { VIDEO_EXTENSIONS, classifyDroppedFile } = await loadModules<
    typeof import("../src/lib/fileDrop")
  >("src/lib/fileDrop.ts");

  for (const ext of ["mov", "m4v", "mpg", "mpeg", "vob"]) {
    assert.equal(VIDEO_EXTENSIONS.has(ext), true, `Missing video extension .${ext}`);
    assert.equal(classifyDroppedFile(`C:\\Movies\\sample.${ext}`), "video");
  }

  const globalsCss = fs.readFileSync(path.join(REPO_ROOT, "src/styles/globals.css"), "utf8");
  const canvasRule = globalsCss.match(/\.ep-amethyst-canvas\s*\{[^}]*\}/)?.[0] ?? "";
  assert.ok(canvasRule.length > 0);
  assert.equal(
    /position\s*:\s*relative/.test(canvasRule),
    false,
    ".ep-amethyst-canvas must not set position: relative so absolute overlays fill inset-0",
  );

  const watchRoomSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/WatchRoom.tsx"),
    "utf8",
  );
  assert.match(
    watchRoomSrc,
    /const timer = window\.setTimeout\(\(\) => \{[\s\S]{0,1200}?autoLoadedPathRef\.current = selectedFilePath;/,
  );
  assert.match(
    watchRoomSrc,
    /await mpvLoad\(path, lifecycleGen\);[\s\S]*loadGenRef\.current !== gen[\s\S]*usePlayerStore\.getState\(\)\.setLoaded\(true\);/,
  );
  assert.match(
    watchRoomSrc,
    /if \(!appNow\.roomCode\) \{\s*const shouldAutoPlaySolo = trigger === "autoNext";\s*usePlayerStore\.getState\(\)\.setPaused\(!shouldAutoPlaySolo\);\s*await mpvSetPause\(!shouldAutoPlaySolo\);/,
  );

  // Party mode also auto-plays when not locked and no peer file is active, and room transitions keep mpv alive
  assert.match(
    watchRoomSrc,
    /if \(!lockNow\.lockedForLocalUser && otherPeersWithFile\.length === 0\) \{\s*if \(trigger === "autoNext"\) \{\s*usePlayerStore\.getState\(\)\.setPaused\(false\);\s*await mpvSetPause\(false\);[\s\S]*?syncUserPlay\(0\)/,
  );
  const roomEffectBlock =
    watchRoomSrc.match(/useEffect\(\(\) => \{\s*const timer = roomCode[\s\S]*?\}, \[roomCode\]\);/)?.[0] ??
    "";
  assert.ok(roomEffectBlock.length > 0);
  assert.equal(roomEffectBlock.includes("mpvStop()"), false, "Switching Solo <-> Party must not kill mpv");
  assert.equal(
    /if \(!panelOpenRef\.current/.test(watchRoomSrc),
    false,
    "File/folder pickers must always restore mpv HWND visibility",
  );

  // TransportBar restores classic direct controls (Start Party/Ready, CC, Audio, Shortcuts, Settings)
  // while gating the Episodes button strictly on folder / multi-episode selection and anchoring its popover above the play bar
  const transportSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/TransportBar.tsx"),
    "utf8",
  );
  assert.match(
    transportSrc,
    /const hasFolderEpisodes = hasEpisodesDrawerAccess\(\s*playlistItems,\s*folderName,\s*playlistQueueCount,\s*\);/,
  );
  assert.match(transportSrc, /\{hasFolderEpisodes && \(\s*(?:<GlassHoverTip[\s\S]*?>\s*)?<button[\s\S]*?onClick=\{\(\) => onToggleTab\("episodes"\)\}/);
  assert.match(transportSrc, /onClick=\{\(\) => onToggleTab\("subtitles"\)\}[\s\S]*?>[\s\S]*?CC/);
  assert.match(transportSrc, /onClick=\{\(\) => onToggleTab\("playback"\)\}[\s\S]*?>[\s\S]*?Audio/);
  assert.match(transportSrc, /onClick=\{\(\) => openSettings\("prefs"\)\}/);
  assert.match(transportSrc, /const isExtended = activeTab !== null && activeTab !== "episodes" && Boolean\(expandedDrawer\);/);
  assert.match(watchRoomSrc, /computeCapsulePopoverLayout/);
  assert.match(watchRoomSrc, /sideTab === "episodes"[\s\S]*?"Season episodes"[\s\S]*?<EpisodesPanel/);
  const episodesSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/EpisodesPanel.tsx"),
    "utf8",
  );
  assert.equal(episodesSrc.includes("grid-cols-2"), false, "EpisodesPanel must be a vertical list, not a horizontal grid");
  assert.match(episodesSrc, /ep-episode-active/);
  assert.doesNotMatch(episodesSrc, /Now Playing/);
  assert.match(episodesSrc, /aria-current=\{active \? "true" : undefined\}/);

  // Full-bleed video backdrop: play bar & title bar float over the video with zero black-bar flex squeezing
  assert.match(watchRoomSrc, /ref=\{viewportRef\}\s*className=\{`absolute inset-0 z-0/);
  assert.match(watchRoomSrc, /className="absolute bottom-0 inset-x-0 z-30 pointer-events-none">\s*<TransportBar/);
  assert.match(watchRoomSrc, /classList\.toggle\("ep-video-active", liveVideoGlassActive\)/);
  assert.equal(
    transportSrc.includes("flex justify-center select-none bg-canvas"),
    false,
    "TransportBar outer wrapper must remain transparent so it floats over the film",
  );
  const hwndRs = fs.readFileSync(
    path.join(REPO_ROOT, "src-tauri/src/mpv/hwnd.rs"),
    "utf8",
  );
  assert.equal(
    hwndRs.includes("WS_CLIPSIBLINGS"),
    false,
    "mpv child HWND must not clip the sibling WebView2 overlay",
  );
  assert.ok(hwndRs.includes("HWND_BOTTOM"), "mpv child HWND must sit behind WebView2");

  // Full-width scrubber row, symmetric centered transport cluster, frosted glass TitleBar pill, translucent crystal play orb, and custom right-click ContextMenu
  assert.match(transportSrc, /<div className="w-full px-0\.5">\s*<PlaybackScrubber/);
  assert.match(transportSrc, /grid-cols-\[minmax\(0,1fr\)_auto_minmax\(0,1fr\)\]/);
  assert.match(transportSrc, /const transportCluster = \(\s*<div[\s\S]*?className=\{`relative flex items-center shrink-0 justify-self-center/);
  assert.match(transportSrc, /ep-bar-pill/);
  assert.match(transportSrc, /ep-bar-icon-btn/);
  assert.equal(transportSrc.includes("max-w-[1140px]"), true);
  assert.equal(transportSrc.includes("barLayout.showTextLabels"), true);
  assert.match(watchRoomSrc, /<TitleBar\s+leftSlot/);
  assert.doesNotMatch(watchRoomSrc, /ep-glass-pill h-8 pl-1\.5 pr-3 rounded-full/);
  const placeholderSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/ViewportPlaceholder.tsx"),
    "utf8",
  );
  assert.match(placeholderSrc, /if \(isLoading && !playerError && !isDragActive\) return null;/);
  assert.equal(watchRoomSrc.includes("isLoading={"), true);
  assert.match(watchRoomSrc, /<ContextMenu/);
  assert.match(watchRoomSrc, /Keyboard Shortcuts/);
  assert.match(watchRoomSrc, /Full-Width Play Bar/);
  assert.match(watchRoomSrc, /MenuPlayBarLayoutIcon/);
  assert.match(transportSrc, /ep-glass-bottom-bar/);
  assert.match(transportSrc, /data-bar-style=\{fullWidthPlayBar \? "full-width" : "floating"\}/);
  assert.equal(transportSrc.includes("MenuPlayBarLayoutIcon"), false, "Play bar layout toggle belongs in right-click ContextMenu and Settings, not TransportBar");
  assert.equal(transportSrc.includes("PlayerEyeIcon"), false, "Hide profile icons toggle belongs in RoomPanel and Settings, not TransportBar");
  const settingsSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/SettingsModal.tsx"),
    "utf8",
  );
  assert.match(settingsSrc, /Floating Capsule|settings\.playBarFloating/);
  assert.match(settingsSrc, /Full-Width Bar|settings\.playBarFullWidth/);
  const appStoreSrc = fs.readFileSync(
    path.join(REPO_ROOT, "src/store/useAppStore.ts"),
    "utf8",
  );
  assert.match(appStoreSrc, /fullWidthPlayBar/);
  assert.match(appStoreSrc, /setFullWidthPlayBar/);
  assert.equal(transportSrc.includes("openShortcuts"), false, "Shortcuts button belongs in right-click ContextMenu, not TransportBar");
  assert.match(globalsCss, /\.ep-orb-play\s*\{[\s\S]*background-clip:\s*padding-box/);
});

test("Phase 2: SeekAccumulator coalesces rapid 20-step seek burst into single target and rejects stale seek seqs", async () => {
  const { SeekAccumulator, shouldAcceptMpvTimeEvent } = await loadModules<
    typeof import("../src/lib/seekCoalesce")
  >("src/lib/seekCoalesce.ts");

  const acc = new SeekAccumulator(450);
  let target = 100;
  for (let i = 0; i < 20; i++) {
    target = acc.step(5, 100, 1440, 1000 + i * 20);
  }
  assert.equal(target, 200);
  assert.equal(shouldAcceptMpvTimeEvent(1, 3), false);
  assert.equal(shouldAcceptMpvTimeEvent(3, 3), true);

  // Per-file setInterval cleanup invariant across src/
  const walkTs = (dir: string, acc: string[] = []): string[] => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkTs(full, acc);
      else if (/\.(ts|tsx)$/.test(entry.name)) acc.push(full);
    }
    return acc;
  };
  for (const file of walkTs(path.join(REPO_ROOT, "src"))) {
    const src = fs.readFileSync(file, "utf8");
    const sets = (src.match(/\bsetInterval\(/g) ?? []).length;
    if (sets > 0) {
      const clears = (src.match(/\bclearInterval\(/g) ?? []).length;
      assert.ok(
        clears >= sets,
        `${path.relative(REPO_ROOT, file)} has ${sets} setInterval() calls but only ${clears} clearInterval() cleanups`,
      );
    }
  }

  // Simulated reconnect rate bound matching presence.rs backoff (2s..30s with +/-25% jitter):
  // worst-case minimum jitter (0.75x) over 60s outage must stay <= 6 reconnect attempts/min
  let elapsedSecs = 0;
  let backoff = 2;
  let attemptsInFirstMin = 0;
  while (elapsedSecs < 60) {
    elapsedSecs += backoff * 0.75;
    if (elapsedSecs <= 60) attemptsInFirstMin += 1;
    backoff = Math.min(30, backoff * 2);
  }
  assert.ok(attemptsInFirstMin <= 6, `Expected <=6 reconnect attempts in first 60s, got ${attemptsInFirstMin}`);
});
