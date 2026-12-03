import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

async function loadBundle() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-invite-continue-"));
  const outFile = path.join(outDir, "bundle.mjs");
  try {
    buildSync({
      stdin: {
        contents: `
          export * from "./src/lib/inviteLinks.ts";
          export * from "./src/lib/continueWatching.ts";
          export * from "./src/lib/mediaPoster.ts";
          export * from "./src/lib/roomNames.ts";
          export * from "./src/lib/seriesProgress.ts";
          export * from "./src/store/useRecentRoomsStore.ts";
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
      formatInviteLink: typeof import("../src/lib/inviteLinks").formatInviteLink;
      formatInviteClipboardText: typeof import("../src/lib/inviteLinks").formatInviteClipboardText;
      parseInviteLink: typeof import("../src/lib/inviteLinks").parseInviteLink;
      buildContinueWatchingItems: typeof import("../src/lib/continueWatching").buildContinueWatchingItems;
      formatTimeLeftShort: typeof import("../src/lib/continueWatching").formatTimeLeftShort;
      cleanPosterQuery: typeof import("../src/lib/mediaPoster").cleanPosterQuery;
      FUNNY_ROOM_NAMES: typeof import("../src/lib/roomNames").FUNNY_ROOM_NAMES;
      generateRandomRoomName: typeof import("../src/lib/roomNames").generateRandomRoomName;
      buildSeriesKey: typeof import("../src/lib/seriesProgress").buildSeriesKey;
      isLikelySeriesPlaylist: typeof import("../src/lib/seriesProgress").isLikelySeriesPlaylist;
      getRecentRoomMediaLabel: typeof import("../src/store/useRecentRoomsStore").getRecentRoomMediaLabel;
    };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

test("inviteLinks formats, extracts from pasted text, and rejects invalid URIs", async () => {
  const mod = await loadBundle();

  const link = mod.formatInviteLink("482 915", false, "wss://epilod-sync.ahmednazief.workers.dev");
  assert.equal(link, "epilod://join/482915");

  const clip = mod.formatInviteClipboardText("482915", false, "wss://epilod-sync.ahmednazief.workers.dev");
  assert.equal(clip, "482 915 · epilod://join/482915");

  const parsedFromClip = mod.parseInviteLink(`Come join! ${clip}`);
  assert.deepEqual(parsedFromClip, {
    uri: "epilod://join/482915",
    roomName: "482915",
    literalRoom: false,
    serverHost: null,
  });

  const syncplayLink = mod.formatInviteLink("482 915", false, "syncplay.pl:8999");
  assert.equal(syncplayLink, "epilod://join/482915?host=syncplay.pl%3A8999");
  assert.equal(mod.parseInviteLink(syncplayLink!)?.serverHost, "syncplay.pl:8999");

  const customLink = mod.formatInviteLink("Friday Anime", true, "party.example.com:9000");
  assert.equal(
    customLink,
    "epilod://join/Friday%20Anime?literal=1&host=party.example.com%3A9000",
  );
  const parsedCustom = mod.parseInviteLink(customLink!);
  assert.deepEqual(parsedCustom, {
    uri: customLink!,
    roomName: "Friday Anime",
    literalRoom: true,
    serverHost: "party.example.com:9000",
  });

  assert.equal(mod.parseInviteLink("epilod://join/../../bad"), null);
  assert.equal(mod.parseInviteLink("epilod://join/notacode"), null);
  assert.equal(mod.parseInviteLink("https://example.com/join/482915"), null);
});

test("buildContinueWatchingItems combines series resume progress and standalone movies without duplicates", async () => {
  const mod = await loadBundle();
  const seriesFolder = "D:\\Shows\\Severance";
  const seriesKey = mod.buildSeriesKey(seriesFolder);

  const items = mod.buildContinueWatchingItems(
    {
      [seriesKey]: {
        seriesKey,
        folderPath: seriesFolder,
        folderName: "Severance",
        lastEpisodeKey: "S01E03",
        watchedKeys: ["S01E01", "S01E02"],
        updatedAt: 1000,
      },
    },
    {
      // Inside Severance folder -> should enrich the series row, NOT create a duplicate movie row
      "sev3::1800": {
        positionSecs: 900,
        durationSecs: 2700,
        updatedAt: 2000,
        filePath: "D:\\Shows\\Severance\\Severance.S01E03.mkv",
        fileName: "Severance.S01E03.mkv",
      },
      // Standalone movie -> should appear as its own Movie row
      "dune2::9960": {
        positionSecs: 3600,
        durationSecs: 9960,
        updatedAt: 3000,
        filePath: "D:\\Movies\\Dune.Part.Two.2024.1080p.mkv",
        fileName: "Dune.Part.Two.2024.1080p.mkv",
      },
    },
    [],
    4,
  );

  assert.equal(items.length, 2);
  assert.equal(items[0].kind, "movie");
  assert.equal(items[0].title, "Dune Part Two 2024");
  assert.equal(items[0].timeLeftLabel, "1h 46m left");
  assert.ok((items[0].progressRatio ?? 0) > 0.35 && (items[0].progressRatio ?? 0) < 0.37);

  assert.equal(items[1].kind, "series");
  assert.equal(items[1].title, "Severance");
  assert.equal(items[1].badgeText, "Resume S01E03");
  assert.equal(items[1].timeLeftLabel, "30m left");
});

test("buildContinueWatchingItems excludes online room-linked series and collapses offline seasons", async () => {
  const mod = await loadBundle();
  const s1Folder = "D:\\Shows\\Severance\\Season 1";
  const s2Folder = "D:\\Shows\\Severance\\Season 2";
  const s1Key = mod.buildSeriesKey(s1Folder);
  const s2Key = mod.buildSeriesKey(s2Folder);

  const items = mod.buildContinueWatchingItems(
    {
      [s1Key]: {
        seriesKey: s1Key,
        folderPath: s1Folder,
        folderName: "Season 1",
        lastEpisodeKey: "S01E09",
        watchedKeys: ["S01E01"],
        updatedAt: 1000,
      },
      [s2Key]: {
        seriesKey: s2Key,
        folderPath: s2Folder,
        folderName: "Season 2",
        lastEpisodeKey: "S02E01",
        watchedKeys: [],
        updatedAt: 2000,
      },
    },
    {},
    [
      {
        id: "wss://sync.epilod.app::482915::0",
        roomName: "482915",
        serverHost: "wss://sync.epilod.app",
        literalRoom: false,
        hasPassword: false,
        seriesKey: s1Key,
        lastJoinedAt: 1500,
        pinned: false,
      },
    ],
    4,
  );

  assert.equal(items.length, 1);
  assert.equal(items[0].seasonLabel, "Season 2");
  assert.equal(items[0].linkedRoom, undefined);
});

test("buildContinueWatchingItems skips polluted generic folder series entries and isLikelySeriesPlaylist rejects movies", async () => {
  const mod = await loadBundle();
  const seriesBucketPath = "D:\\Series";
  const moviesBucketPath = "D:\\Movies";
  const seriesBucketKey = mod.buildSeriesKey(seriesBucketPath);
  const moviesBucketKey = mod.buildSeriesKey(moviesBucketPath);

  const items = mod.buildContinueWatchingItems(
    {
      [seriesBucketKey]: {
        seriesKey: seriesBucketKey,
        folderPath: seriesBucketPath,
        folderName: "Series",
        lastEpisodeKey: "heat 1995 remastered 720p bluray x264-pahe in",
        watchedKeys: [],
        updatedAt: 3000,
      },
      [moviesBucketKey]: {
        seriesKey: moviesBucketKey,
        folderPath: moviesBucketPath,
        folderName: "Movies",
        lastEpisodeKey: "the prestige 2006 1080p uhd bluray x265 hdr 10bit pahe in",
        watchedKeys: [],
        updatedAt: 2500,
      },
    },
    {
      "heat::10200": {
        positionSecs: 6840,
        durationSecs: 10200,
        updatedAt: 3100,
        filePath: "D:\\Series\\Heat.1995.Remastered.720p.BluRay.x264-Pahe.in.mkv",
        fileName: "Heat.1995.Remastered.720p.BluRay.x264-Pahe.in.mkv",
      },
      "prestige::7800": {
        positionSecs: 6000,
        durationSecs: 7800,
        updatedAt: 2600,
        filePath: "D:\\Movies\\The.Prestige.2006.1080p.UHD.BluRay.x265.HDR.10Bit.Pahe.in.mkv",
        fileName: "The.Prestige.2006.1080p.UHD.BluRay.x265.HDR.10Bit.Pahe.in.mkv",
      },
    },
    [],
    4,
  );

  assert.equal(items.length, 2);
  assert.equal(items[0].kind, "movie");
  assert.equal(items[0].title, "Heat 1995");
  assert.equal(items[1].kind, "movie");
  assert.equal(items[1].title, "The Prestige 2006");

  const dedicatedMovieFolder = "D:\\Films\\Heat (1995)";
  const dedicatedMovieKey = mod.buildSeriesKey(dedicatedMovieFolder);
  const legacyCompletedItems = mod.buildContinueWatchingItems(
    {
      [dedicatedMovieKey]: {
        seriesKey: dedicatedMovieKey,
        folderPath: dedicatedMovieFolder,
        folderName: "Heat (1995)",
        lastEpisodeKey: "heat 1995 remastered 720p bluray x264-pahe in",
        watchedKeys: ["heat 1995 remastered 720p bluray x264-pahe in"],
        updatedAt: 4000,
      },
    },
    {
      "heat-legacy::10200": {
        positionSecs: 9300,
        durationSecs: 10200,
        updatedAt: 4100,
        filePath: `${dedicatedMovieFolder}\\Heat.1995.Remastered.720p.BluRay.x264-Pahe.in.mkv`,
        fileName: "Heat.1995.Remastered.720p.BluRay.x264-Pahe.in.mkv",
      },
    },
    [],
    4,
  );
  assert.equal(legacyCompletedItems.length, 1);
  assert.equal(legacyCompletedItems[0].kind, "movie");
  assert.equal(legacyCompletedItems[0].title, "Heat 1995");

  assert.equal(
    mod.isLikelySeriesPlaylist(
      [
        { fileName: "Heat.1995.Remastered.720p.BluRay.x264-Pahe.in.mkv" },
        { fileName: "The.Prestige.2006.1080p.mkv" },
      ],
      "Movies",
    ),
    false,
  );
  assert.equal(
    mod.isLikelySeriesPlaylist(
      [{ fileName: "Heat.1995.Remastered.720p.BluRay.x264-Pahe.in.mkv" }],
      "Heat (1995)",
    ),
    false,
  );
  assert.equal(
    mod.isLikelySeriesPlaylist(
      [{ fileName: "Severance.S01E01.mkv", season: 1, episode: 1 }],
      "Severance",
    ),
    true,
  );
  assert.equal(
    mod.isLikelySeriesPlaylist(
      [{ fileName: "Ep 01.mkv" }, { fileName: "Ep 02.mkv" }],
      "Severance",
    ),
    true,
  );
});

test("buildContinueWatchingItems and getRecentRoomMediaLabel resolve series title and season for standalone episodes and cleanPosterQuery strips season/year noise", async () => {
  const mod = await loadBundle();

  assert.equal(mod.cleanPosterQuery("Severance · Season 2"), "Severance");
  assert.equal(mod.cleanPosterQuery("Dune Part Two (2024)"), "Dune Part Two");
  assert.equal(mod.cleanPosterQuery("The Prestige 2006"), "The Prestige");

  const linkedRoom = {
    id: "wss://epilod-sync.ahmednazief.workers.dev::482915::0",
    roomName: "482915",
    serverHost: "wss://epilod-sync.ahmednazief.workers.dev",
    literalRoom: false,
    hasPassword: false,
    nickname: "Series Night",
    lastFilePath: "D:\\Shows\\Breaking Bad\\Season 1\\S01E05 - Gray Matter.mkv",
    lastJoinedAt: 5000,
    pinned: false,
  };

  const items = mod.buildContinueWatchingItems(
    {},
    {
      "sev-s2e3::2800": {
        positionSecs: 900,
        durationSecs: 2800,
        updatedAt: 5200,
        filePath: "D:\\Downloads\\Severance.S02E03.Who.Is.Alive.mkv",
        fileName: "Severance.S02E03.Who.Is.Alive.mkv",
      },
      "bb-s1e5::2900": {
        positionSecs: 1100,
        durationSecs: 2900,
        updatedAt: 5100,
        filePath: "D:\\Shows\\Breaking Bad\\Season 1\\S01E05 - Gray Matter.mkv",
        fileName: "S01E05 - Gray Matter.mkv",
        linkedRoomId: linkedRoom.id,
      },
    },
    [linkedRoom],
    4,
  );

  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "series");
  assert.equal(items[0].title, "Severance");
  assert.equal(items[0].showTitle, "Severance");
  assert.equal(items[0].seasonLabel, "Season 2");
  assert.equal(items[0].badgeText, "Resume S02E03");
  assert.equal(items[0].linkedRoom, undefined);

  const roomLabel = mod.getRecentRoomMediaLabel(linkedRoom, {}, null);
  assert.equal(roomLabel, "Breaking Bad · S01E05");
});

test("generateRandomRoomName picks non-empty funny names within length limit and avoids excluded names", async () => {
  const mod = await loadBundle();

  assert.ok(mod.FUNNY_ROOM_NAMES.includes("Zinger Sandwich"));
  assert.ok(mod.FUNNY_ROOM_NAMES.includes("Banana"));
  for (const name of mod.FUNNY_ROOM_NAMES) {
    assert.ok(name.trim().length > 0 && name.trim().length <= 40, `Invalid length for ${name}`);
  }

  const excluded = mod.FUNNY_ROOM_NAMES.slice(0, mod.FUNNY_ROOM_NAMES.length - 1);
  const lastRemaining = mod.FUNNY_ROOM_NAMES[mod.FUNNY_ROOM_NAMES.length - 1];
  assert.equal(mod.generateRandomRoomName(excluded), lastRemaining);

  const fallbackPick = mod.generateRandomRoomName(mod.FUNNY_ROOM_NAMES);
  assert.ok(mod.FUNNY_ROOM_NAMES.includes(fallbackPick));
});
