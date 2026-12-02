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
          export * from "./src/lib/seriesProgress.ts";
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
      buildSeriesKey: typeof import("../src/lib/seriesProgress").buildSeriesKey;
      isLikelySeriesPlaylist: typeof import("../src/lib/seriesProgress").isLikelySeriesPlaylist;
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

test("buildContinueWatchingItems preserves linkedRoom when collapsing multi-season folders", async () => {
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
  assert.equal(items[0].linkedRoom?.roomName, "482915");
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
