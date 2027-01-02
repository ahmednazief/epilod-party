import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function installMockLocalStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(k: string) {
      return store.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null;
    },
    removeItem(k: string) {
      store.delete(k);
    },
    setItem(k: string, v: string) {
      store.set(k, v);
    },
  };
  return store;
}

async function loadRatingModules() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-ratings-"));
  const outFile = path.join(outDir, "bundle.mjs");
  try {
    buildSync({
      stdin: {
        contents: `
          export * as ratings from "./src/lib/ratings.ts";
          export * as ratingWindow from "./src/lib/ratingWindow.ts";
          export {
            useRatingStore,
            extractRatingMetadata,
            humanizeRatingMediaId,
          } from "./src/store/useRatingStore.ts";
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
      ratings: typeof import("../src/lib/ratings");
      ratingWindow: typeof import("../src/lib/ratingWindow");
      useRatingStore: typeof import("../src/store/useRatingStore")["useRatingStore"];
    };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

test("Ratings 2.0: getRatingTier and computeConsensusBadge classify scores accurately", async () => {
  installMockLocalStorage();
  const m = await loadRatingModules();

  assert.equal(m.ratings.getRatingTier(1), "low");
  assert.equal(m.ratings.getRatingTier(4), "low");
  assert.equal(m.ratings.getRatingTier(5), "mid");
  assert.equal(m.ratings.getRatingTier(7), "mid");
  assert.equal(m.ratings.getRatingTier(8), "high");
  assert.equal(m.ratings.getRatingTier(9), "high");
  assert.equal(m.ratings.getRatingTier(10), "masterpiece");

  assert.equal(
    m.ratings.computeConsensusBadge([
      { username: "A", score: 9, updatedAt: 1 },
      { username: "B", score: 8, updatedAt: 2 },
    ]).tone,
    "consensus",
  );
  assert.equal(
    m.ratings.computeConsensusBadge([
      { username: "A", score: 9, updatedAt: 1 },
      { username: "B", score: 4, updatedAt: 2 },
    ]).tone,
    "split",
  );
  assert.equal(
    m.ratings.computeConsensusBadge([{ username: "A", score: 8, updatedAt: 1 }]).tone,
    "neutral",
  );
});

test("Ratings 2.0: reopenForKey bypasses dismiss, seeds saved votes, and persists partyByMediaId", async () => {
  const store = installMockLocalStorage();
  const m = await loadRatingModules();
  const rs = m.useRatingStore;

  const fileName = "Frieren.S01E05.1080p.mkv";
  const key = m.ratings.buildRatingKey(fileName, 1440)!;
  const mediaId = m.ratings.buildEpisodeRatingId(fileName)!;
  assert.ok(key);
  assert.ok(mediaId);

  rs.getState().openForKey(key, "Frieren S01E05", fileName);
  rs.getState().castLocalVote(key, "Ahmed", "fox", 9, fileName);
  rs.getState().receivePeerVote(key, "Sara", "luna", 8, fileName);
  rs.getState().close(true);

  assert.equal(rs.getState().open, false);
  // Auto openForKey respects dismiss
  rs.getState().openForKey(key, "Frieren S01E05", fileName);
  assert.equal(rs.getState().open, false);

  // Party summary persisted by mediaId
  const party = rs.getState().partyByMediaId[mediaId];
  assert.ok(party);
  assert.equal(party.totalVotes, 2);
  assert.equal(party.average, 8.5);
  assert.equal(party.voters.length, 2);

  // Reset session clears ephemeral session votes, keeps personal & party summaries
  rs.getState().resetSession();
  assert.equal(Object.keys(rs.getState().votesByKey).length, 0);
  assert.ok(rs.getState().partyByMediaId[mediaId]);
  assert.equal(rs.getState().personalByMediaId[mediaId]?.score, 9);

  // reopenForKey restores personal & party votes into the active rating bar
  rs.getState().reopenForKey(key, "Frieren S01E05", fileName, {
    username: "Ahmed",
    avatarId: "fox",
  });
  assert.equal(rs.getState().open, true);
  assert.equal(rs.getState().manualOpen, true);
  assert.equal(rs.getState().myScoreByKey[key], 9);
  assert.equal(Object.keys(rs.getState().votesByKey[key] ?? {}).length, 2);
  assert.ok(store.get("epilod.v1.partyEpisodeRatings"));
});

test("resolveRatingWindowStart opens 3s before outro, credits chapter, or proportional movie tail", async () => {
  installMockLocalStorage();
  const m = await loadRatingModules();

  // Short clip (< 60s) never auto-prompts
  assert.equal(
    m.ratingWindow.resolveRatingWindowStart({
      detectedOutro: null,
      chapters: [],
      durationSecs: 45,
    }),
    null,
  );

  // Detected outro opens exactly RATING_LEAD_SECS (1s) before startSecs
  assert.equal(
    m.ratingWindow.resolveRatingWindowStart({
      detectedOutro: {
        startSecs: 1320,
        endSecs: 1410,
        skipTargetSecs: 1410,
        source: "audioFingerprint",
        confidence: 0.9,
        kind: "outro",
        label: "Next Episode",
      },
      chapters: [],
      durationSecs: 1440,
    }),
    1319,
  );

  // Movie with named End Credits chapter opens 1s before chapter
  assert.equal(
    m.ratingWindow.resolveRatingWindowStart({
      detectedOutro: null,
      chapters: [
        { title: "Opening", time: 0 },
        { title: "End Credits", time: 6600 },
      ],
      durationSecs: 7200,
    }),
    6599,
  );

  // Tightened adaptive tail fallback:
  // - standard episodes: 15s..40s @ 3%
  // - long episodes (>48m): 40s..75s @ 2%
  // - movies (>75m): 60s..150s @ 2%
  assert.equal(
    m.ratingWindow.resolveRatingWindowStart({
      detectedOutro: null,
      chapters: [],
      durationSecs: 1320,
    }),
    1320 - 40,
  );
  assert.equal(
    m.ratingWindow.resolveRatingWindowStart({
      detectedOutro: null,
      chapters: [],
      durationSecs: 2700,
    }),
    2700 - 40,
  );
  assert.equal(
    m.ratingWindow.resolveRatingWindowStart({
      detectedOutro: null,
      chapters: [],
      durationSecs: 7200,
    }),
    7200 - 144,
  );
  // Fallback resolution reports confirmed: false
  const fallbackRes = m.ratingWindow.resolveRatingWindow({
    detectedOutro: null,
    chapters: [],
    durationSecs: 7200,
  });
  assert.deepEqual(fallbackRes, {
    startSecs: 7200 - 144,
    source: "fallback",
    confirmed: false,
  });
  // Peer/host outro hint overrides fallback with confirmed: true
  const peerRes = m.ratingWindow.resolveRatingWindow({
    detectedOutro: null,
    chapters: [],
    durationSecs: 7200,
    peerOutroStartSecs: 6800,
  });
  assert.deepEqual(peerRes, {
    startSecs: 6799,
    source: "peer-outro",
    confirmed: true,
  });
  // Store receives peer outro hint cleanly, keeps confirmed over unconfirmed, and tracks latestRoomOutro
  m.useRatingStore.getState().receivePeerOutroHint("movie_key_1", 6800, 7180, "HostUser", true);
  assert.equal(m.useRatingStore.getState().peerOutroByKey["movie_key_1"]?.startSecs, 6800);
  assert.equal(m.useRatingStore.getState().peerOutroByKey["movie_key_1"]?.from, "HostUser");
  assert.equal(m.useRatingStore.getState().peerOutroByKey["movie_key_1"]?.confirmed, true);
  assert.equal(m.useRatingStore.getState().latestRoomOutro?.key, "movie_key_1");

  // Unconfirmed hint from another peer does NOT overwrite confirmed hint
  m.useRatingStore.getState().receivePeerOutroHint("movie_key_1", 6750, 0, "GuestUser", false);
  assert.equal(m.useRatingStore.getState().peerOutroByKey["movie_key_1"]?.startSecs, 6800);
  assert.equal(m.useRatingStore.getState().peerOutroByKey["movie_key_1"]?.confirmed, true);

  // Earlier confirmed hint from another peer wins (within 240s)
  m.useRatingStore.getState().receivePeerOutroHint("movie_key_1", 6740, 7180, "GuestUser", true);
  assert.equal(m.useRatingStore.getState().peerOutroByKey["movie_key_1"]?.startSecs, 6740);

  // Both peers have confirmed outros -> converge to earlier sane peer outro
  assert.deepEqual(
    m.ratingWindow.resolveRatingWindow({
      detectedOutro: {
        startSecs: 6820,
        endSecs: 7180,
        skipTargetSecs: 7180,
        source: "audioFingerprint",
        confidence: 0.9,
        kind: "outro",
        label: "Next Episode",
      },
      chapters: [],
      durationSecs: 7200,
      peerOutroStartSecs: 6780,
      peerOutroConfirmed: true,
    }),
    { startSecs: 6779, source: "peer-outro", confirmed: true },
  );

  // Unconfirmed peer fallback hint syncs fallback start without marking confirmed
  assert.deepEqual(
    m.ratingWindow.resolveRatingWindow({
      detectedOutro: null,
      chapters: [],
      durationSecs: 7200,
      peerOutroStartSecs: 7020,
      peerOutroConfirmed: false,
    }),
    { startSecs: 7019, source: "fallback", confirmed: false },
  );

  // Continuous fallback curve has no cliff across 2890/2910 or 4490/4510
  const fb2890 = m.ratingWindow.resolveRatingWindowStart({
    detectedOutro: null,
    chapters: [],
    durationSecs: 2890,
  })!;
  const fb2910 = m.ratingWindow.resolveRatingWindowStart({
    detectedOutro: null,
    chapters: [],
    durationSecs: 2910,
  })!;
  assert.ok(Math.abs((2910 - fb2910) - (2890 - fb2890)) <= 2);

  const fb4490 = m.ratingWindow.resolveRatingWindowStart({
    detectedOutro: null,
    chapters: [],
    durationSecs: 4490,
  })!;
  const fb4510 = m.ratingWindow.resolveRatingWindowStart({
    detectedOutro: null,
    chapters: [],
    durationSecs: 4510,
  })!;
  assert.ok(Math.abs((4510 - fb4510) - (4490 - fb4490)) <= 2);
  // Unnamed final scene chapter at 85% does NOT trigger early; falls back to adaptive tail
  assert.equal(
    m.ratingWindow.resolveRatingWindowStart({
      detectedOutro: null,
      chapters: [
        { title: "Chapter 1", time: 0 },
        { title: "Chapter 12", time: 6120 },
      ],
      durationSecs: 7200,
    }),
    7200 - 144,
  );
  // 60-minute prestige episode (e.g. Harry Potter 2026 Ep 1): 2% tail = 72s before EOF
  assert.equal(
    m.ratingWindow.resolveRatingWindowStart({
      detectedOutro: null,
      chapters: [],
      durationSecs: 3600,
    }),
    3528,
  );
  // 60-minute prestige episode with unnamed final chapter at 3360s (93.3%, 240s tail) opens 1s before
  assert.equal(
    m.ratingWindow.resolveRatingWindowStart({
      detectedOutro: null,
      chapters: [
        { title: "Chapter 1", time: 0 },
        { title: "Chapter 6", time: 3360 },
      ],
      durationSecs: 3600,
    }),
    3359,
  );
});

test("Ratings 2.1: half-point scores (6.5, 7.5), normalization, summary, and 1..10 gradient palette", async () => {
  installMockLocalStorage();
  const m = await loadRatingModules();

  assert.equal(m.ratings.normalizeRatingScore(6.5), 6.5);
  assert.equal(m.ratings.normalizeRatingScore(7.5), 7.5);
  assert.equal(m.ratings.normalizeRatingScore(7.49), 7.5);
  assert.equal(m.ratings.normalizeRatingScore(0), 1);
  assert.equal(m.ratings.normalizeRatingScore(12), 10);

  assert.equal(m.ratings.formatRatingScore(6.5), "6.5");
  assert.equal(m.ratings.formatRatingScore(8), "8");
  assert.equal(m.ratings.getRatingLabel(6.5), "Decent");
  assert.equal(m.ratings.getRatingLabel(7.5), "Good");

  const p1 = m.ratings.getRatingScorePalette(1);
  const p65 = m.ratings.getRatingScorePalette(6.5);
  const p10 = m.ratings.getRatingScorePalette(10);
  assert.notEqual(p1.top, p65.top);
  assert.notEqual(p65.top, p10.top);
  assert.notEqual(p1.top, p10.top);

  const rs = m.useRatingStore;
  const fileName = "Solo.Leveling.S02E01.1080p.mkv";
  const key = m.ratings.buildRatingKey(fileName, 1440)!;
  rs.getState().openForKey(key, "Solo Leveling S02E01", fileName);
  rs.getState().castLocalVote(key, "Ahmed", "fox", 7.5, fileName);
  rs.getState().receivePeerVote(key, "Sara", "luna", 6.5, fileName);

  const summary = m.ratings.computeRatingSummary(rs.getState().votesByKey[key]);
  assert.equal(summary.totalVotes, 2);
  assert.equal(summary.average, 7);
  assert.equal(rs.getState().myScoreByKey[key], 7.5);
});

test("My Ratings archive: extractRatingMetadata, humanizeRatingMediaId, update, delete & restore", async () => {
  installMockLocalStorage();
  const m = await loadRatingModules();
  const {
    extractRatingMetadata,
    humanizeRatingMediaId,
    useRatingStore,
  } = m;

  // Episode metadata extraction
  const epMeta = extractRatingMetadata("Severance · S02E04", "Severance.S02E04.1080p.WEB-DL.mkv");
  assert.equal(epMeta.mediaKind, "episode");
  assert.equal(epMeta.seriesTitle, "Severance");
  assert.equal(epMeta.season, 2);
  assert.equal(epMeta.episode, 4);

  // Movie metadata extraction
  const mvMeta = extractRatingMetadata("Interstellar (2014)", "Interstellar.2014.1080p.BluRay.mkv");
  assert.equal(mvMeta.mediaKind, "movie");
  assert.equal(mvMeta.title, "Interstellar (2014)");

  // Legacy mediaId humanization
  const legacyEp = humanizeRatingMediaId("breaking_bad_s05e14_1a2b3c");
  assert.equal(legacyEp.mediaKind, "episode");
  assert.equal(legacyEp.seriesTitle, "Breaking Bad");
  assert.equal(legacyEp.season, 5);
  assert.equal(legacyEp.episode, 14);
  assert.equal(legacyEp.title, "Breaking Bad · S05E14");

  const legacyMovie = humanizeRatingMediaId("dune_part_two_2024_9z8y7x");
  assert.equal(legacyMovie.mediaKind, "movie");
  assert.equal(legacyMovie.title, "Dune Part Two 2024");

  // Store CRUD: save with metadata, update, delete, restore
  const rs = useRatingStore.getState();
  const fileName = "Dune.Part.Two.2024.1080p.mkv";
  const mediaId = m.ratings.buildEpisodeRatingId(fileName)!;
  const key = m.ratings.buildRatingKey(fileName, 9960)!;
  rs.openForKey(key, "Dune: Part Two", fileName);
  rs.castLocalVote(key, "Ahmed", "fox", 8.5, fileName, true, "Dune: Part Two");
  assert.equal(useRatingStore.getState().personalByMediaId[mediaId]?.title, "Dune: Part Two");
  assert.equal(useRatingStore.getState().personalByMediaId[mediaId]?.score, 8.5);
  assert.equal(useRatingStore.getState().personalByMediaId[mediaId]?.hearted, true);

  rs.updatePersonalRating(mediaId, { score: 9.5, hearted: false });
  assert.equal(useRatingStore.getState().personalByMediaId[mediaId]?.score, 9.5);
  assert.equal(useRatingStore.getState().personalByMediaId[mediaId]?.hearted, false);
  assert.equal(useRatingStore.getState().personalByMediaId[mediaId]?.title, "Dune: Part Two");

  const removed = rs.deletePersonalRating(mediaId);
  assert.ok(removed);
  assert.equal(useRatingStore.getState().personalByMediaId[mediaId], undefined);

  rs.restorePersonalRating(mediaId, removed!);
  assert.equal(useRatingStore.getState().personalByMediaId[mediaId]?.score, 9.5);
  assert.equal(useRatingStore.getState().personalByMediaId[mediaId]?.title, "Dune: Part Two");
});

test("Regression: ESC + reopenForKey never leaks ratings from another movie across rooms", async () => {
  installMockLocalStorage();
  const m = await loadRatingModules();
  const { ratings, useRatingStore } = m;

  // 1. Site-branded / bracketed movie names must produce distinct mediaIds
  const idFaselA = ratings.buildEpisodeRatingId("FaselHD [Inception] 1080p.mp4", 8880);
  const idFaselB = ratings.buildEpisodeRatingId("FaselHD [Interstellar] 1080p.mp4", 10140);
  assert.ok(idFaselA && idFaselB);
  assert.notEqual(idFaselA, idFaselB);

  const idEgyA = ratings.buildEpisodeRatingId("EgyBest (Movie A).mp4", 6000);
  const idEgyB = ratings.buildEpisodeRatingId("EgyBest (Movie B).mp4", 6200);
  assert.ok(idEgyA && idEgyB);
  assert.notEqual(idEgyA, idEgyB);

  const idVp1 = ratings.buildEpisodeRatingId("videoplayback (1).mp4", 5400);
  const idVp2 = ratings.buildEpisodeRatingId("videoplayback (2).mp4", 7200);
  assert.ok(idVp1 && idVp2);
  assert.notEqual(idVp1, idVp2);

  // Rate Movie A in Room 1
  const rs = useRatingStore.getState();
  const keyA = ratings.buildRatingKey("FaselHD [Inception] 1080p.mp4", 8880)!;
  rs.openForKey(keyA, "Inception", "FaselHD [Inception] 1080p.mp4", 8880);
  rs.castLocalVote(keyA, "Engy", "luna", 9, "FaselHD [Inception] 1080p.mp4", true, "Inception", 8880);

  // Switch to Room 2 (session reset) and watch Movie B
  rs.resetSession();
  const keyB = ratings.buildRatingKey("FaselHD [Interstellar] 1080p.mp4", 10140)!;
  rs.openForKey(keyB, "Interstellar", "FaselHD [Interstellar] 1080p.mp4", 10140);
  assert.equal(useRatingStore.getState().myScoreByKey[keyB], undefined);

  // Press ESC before voting, then reopen via right-click
  rs.close(true);
  rs.reopenForKey(
    keyB,
    "Interstellar",
    "FaselHD [Interstellar] 1080p.mp4",
    { username: "Engy", avatarId: "luna" },
    10140,
  );
  assert.equal(useRatingStore.getState().myScoreByKey[keyB], undefined);
  assert.equal(Object.keys(useRatingStore.getState().votesByKey[keyB] ?? {}).length, 0);

  // 2. Generic filenames ("Stream", "video.mp4", "movie.mp4") are duration-bucketed
  const genStreamA = ratings.buildEpisodeRatingId("Stream", 5400);
  const genStreamB = ratings.buildEpisodeRatingId("Stream", 7800);
  assert.ok(genStreamA && genStreamB);
  assert.notEqual(genStreamA, genStreamB);
  assert.equal(ratings.buildEpisodeRatingId("Stream"), null);
  assert.equal(ratings.buildEpisodeRatingId("video.mp4"), null);
  assert.equal(ratings.buildEpisodeRatingId("movie.mp4"), null);

  rs.resetSession();
  const sKeyA = ratings.buildRatingKey("video.mp4", 5400)!;
  rs.openForKey(sKeyA, "video", "video.mp4", 5400);
  rs.castLocalVote(sKeyA, "Engy", "luna", 7, "video.mp4", false, "video", 5400);

  rs.resetSession();
  const sKeyB = ratings.buildRatingKey("video.mp4", 7800)!;
  rs.openForKey(sKeyB, "video", "video.mp4", 7800);
  rs.close(true);
  rs.reopenForKey(sKeyB, "video", "video.mp4", { username: "Engy", avatarId: "luna" }, 7800);
  assert.equal(useRatingStore.getState().myScoreByKey[sKeyB], undefined);
  assert.equal(Object.keys(useRatingStore.getState().votesByKey[sKeyB] ?? {}).length, 0);

  // 3. Duration-mismatch guard protects even against an already-collided saved entry
  const collidedFile = "Collided.Title.mp4";
  const collidedId = ratings.buildEpisodeRatingId(collidedFile, 5400)!;
  useRatingStore.getState().replacePersonalRatings({
    ...useRatingStore.getState().personalByMediaId,
    [collidedId]: {
      score: 10,
      hearted: true,
      updatedAt: Date.now(),
      title: "Old Movie",
      fileName: collidedFile,
      mediaKind: "movie",
      durationSecs: 5400,
    },
  });
  const longKey = ratings.buildRatingKey(collidedFile, 7800)!;
  rs.resetSession();
  rs.reopenForKey(longKey, "New Movie", collidedFile, { username: "Engy", avatarId: "luna" }, 7800);
  assert.equal(useRatingStore.getState().myScoreByKey[longKey], undefined);
  assert.equal(useRatingStore.getState().myHeartByKey[longKey], undefined);

  // 4. Normal titled movies/episodes keep backward-compatible duration-free mediaIds
  assert.equal(
    ratings.buildEpisodeRatingId("Frieren.S01E05.1080p.mkv"),
    ratings.buildEpisodeRatingId("Frieren.S01E05.720p.WEB-DL.mkv", 1440),
  );
  assert.equal(
    ratings.buildEpisodeRatingId("[SubsPlease] Frieren - S01E05 (1080p).mkv"),
    ratings.buildEpisodeRatingId("Frieren.S01E05.1080p.mkv", 1440),
  );
});

test("Ratings toggle-to-cancel: clearing local and peer votes cleans votesByKey, personalByMediaId, and partyByMediaId", async () => {
  const store = installMockLocalStorage();
  const m = await loadRatingModules();
  const { ratings, useRatingStore } = m;

  const fileName = "Andor.S01E10.1080p.mkv";
  const key = ratings.buildRatingKey(fileName, 2700)!;
  const mediaId = ratings.buildEpisodeRatingId(fileName, 2700)!;

  // 1. Cast 8 then cancel (0, not hearted) -> removes local, personal, party, and persisted storage entries
  useRatingStore.getState().openForKey(key, "Andor S01E10", fileName, 2700);
  useRatingStore.getState().castLocalVote(key, "Ahmed", "fox", 8, fileName, false, "Andor S01E10", 2700);
  assert.equal(useRatingStore.getState().myScoreByKey[key], 8);
  assert.equal(useRatingStore.getState().personalByMediaId[mediaId]?.score, 8);
  assert.equal(useRatingStore.getState().partyByMediaId[mediaId]?.totalVotes, 1);

  useRatingStore.getState().castLocalVote(key, "Ahmed", "fox", 0, fileName, false, "Andor S01E10", 2700);
  assert.equal(useRatingStore.getState().myScoreByKey[key], undefined);
  assert.equal(useRatingStore.getState().myHeartByKey[key], undefined);
  assert.equal(useRatingStore.getState().votesByKey[key], undefined);
  assert.equal(useRatingStore.getState().personalByMediaId[mediaId], undefined);
  assert.equal(useRatingStore.getState().partyByMediaId[mediaId], undefined);
  assert.equal(
    JSON.parse(store.get("epilod.v1.userEpisodeRatings") || "{}")[mediaId],
    undefined,
  );
  assert.equal(
    JSON.parse(store.get("epilod.v1.partyEpisodeRatings") || "{}")[mediaId],
    undefined,
  );

  // 2. Heart + numeric score: cancelling score keeps heart, then removing heart deletes everything
  useRatingStore.getState().castLocalVote(key, "Ahmed", "fox", 8, fileName, true, "Andor S01E10", 2700);
  useRatingStore.getState().castLocalVote(key, "Ahmed", "fox", 0, fileName, true, "Andor S01E10", 2700);
  assert.equal(useRatingStore.getState().myScoreByKey[key], undefined);
  assert.equal(useRatingStore.getState().myHeartByKey[key], true);
  assert.equal(useRatingStore.getState().personalByMediaId[mediaId]?.score, 0);
  assert.equal(useRatingStore.getState().personalByMediaId[mediaId]?.hearted, true);
  assert.equal(useRatingStore.getState().partyByMediaId[mediaId], undefined);

  useRatingStore.getState().castLocalVote(key, "Ahmed", "fox", 0, fileName, false, "Andor S01E10", 2700);
  assert.equal(useRatingStore.getState().myHeartByKey[key], undefined);
  assert.equal(useRatingStore.getState().personalByMediaId[mediaId], undefined);
  assert.equal(useRatingStore.getState().votesByKey[key], undefined);

  // 3. Multi-voter room: cancelling Ahmed keeps Sara, then Sara cancelling clears party summary
  useRatingStore.getState().castLocalVote(key, "Ahmed", "fox", 8, fileName, false, "Andor S01E10", 2700);
  useRatingStore.getState().receivePeerVote(key, "Sara", "luna", 6, fileName, false, 2700);
  assert.equal(useRatingStore.getState().partyByMediaId[mediaId]?.totalVotes, 2);
  assert.equal(useRatingStore.getState().partyByMediaId[mediaId]?.average, 7);

  useRatingStore.getState().castLocalVote(key, "Ahmed", "fox", 0, fileName, false, "Andor S01E10", 2700);
  assert.equal(Object.keys(useRatingStore.getState().votesByKey[key] ?? {}).length, 1);
  assert.equal(useRatingStore.getState().partyByMediaId[mediaId]?.totalVotes, 1);
  assert.equal(useRatingStore.getState().partyByMediaId[mediaId]?.average, 6);

  useRatingStore.getState().receivePeerVote(key, "Sara", "luna", 0, fileName, false, 2700);
  assert.equal(useRatingStore.getState().votesByKey[key], undefined);
  assert.equal(useRatingStore.getState().partyByMediaId[mediaId], undefined);
});

test("Stream viewer rating sync: resolveEffectiveRatingMedia fallback, top-level menu placement, and auto-close guard", async () => {
  installMockLocalStorage();
  const { ratings } = await loadRatingModules();

  // 1. Viewer with activeStream metadata prefers activeStream
  assert.deepEqual(
    ratings.resolveEffectiveRatingMedia({
      streamRole: "viewer",
      activeStream: {
        hostUsername: "Ahmed",
        mediaName: "Inception.1080p.mkv",
        durationSecs: 8880,
      },
      selectedFileName: null,
      durationSecs: 120,
      participants: [{ username: "Ahmed", fileName: "Other.mkv", fileDuration: 1000 }],
    }),
    { fileName: "Inception.1080p.mkv", durationSecs: 8880 },
  );

  // 2. Viewer falls back to host participant fileName/fileDuration when activeStream lacks them
  assert.deepEqual(
    ratings.resolveEffectiveRatingMedia({
      streamRole: "viewer",
      activeStream: {
        hostUsername: "Ahmed",
        mediaName: "",
        durationSecs: null,
      },
      selectedFileName: null,
      durationSecs: 0,
      participants: [{ username: "ahmed", fileName: "Interstellar.mkv", fileDuration: 10140 }],
    }),
    { fileName: "Interstellar.mkv", durationSecs: 10140 },
  );

  // 3. Host / idle uses local file directly
  assert.deepEqual(
    ratings.resolveEffectiveRatingMedia({
      streamRole: "host",
      activeStream: { hostUsername: "Ahmed", mediaName: "Stream.mkv", durationSecs: 500 },
      selectedFileName: "Local.mkv",
      durationSecs: 5400,
    }),
    { fileName: "Local.mkv", durationSecs: 5400 },
  );

  // 4. Source invariants
  const watchRoom = fs.readFileSync(path.join(REPO_ROOT, "src/components/WatchRoom.tsx"), "utf8");
  const ratingOverlay = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/RatingOverlay.tsx"),
    "utf8",
  );

  const partyToolsStart = watchRoom.indexOf("const partySubmenuTools: ContextMenuEntry[]");
  const partyToolsEnd = watchRoom.indexOf("const contextMenuEntries: ContextMenuEntry[]");
  assert.ok(partyToolsStart > 0 && partyToolsEnd > partyToolsStart);
  assert.equal(
    watchRoom.slice(partyToolsStart, partyToolsEnd).includes("rateCurrentWatchEntry"),
    false,
    "rateCurrentWatchEntry must not be buried inside partySubmenuTools",
  );
  assert.match(
    watchRoom,
    /children:\s*subtitleSubmenuEntries,\s*\},\s*\.\.\.\(rateCurrentWatchEntry \? \[rateCurrentWatchEntry\] : \[\]\),\s*\{\s*type:\s*"divider",\s*id:\s*"div-media-party"/,
  );
  assert.match(watchRoom, /onSyncRatingVote\([\s\S]*?isStreamHost/);
  assert.match(ratingOverlay, /!inOutroWindow && myScore === null && !myHearted && !hasAnyVotes/);
  assert.match(ratingOverlay, /isStreamHost \? 4 \* 60 \* 60_000 : 10 \* 60_000/);
});

test("Stream viewer full parity: sticky post-stream rating open, post-stream vote broadcast, title card, header, Discord RPC, Watch Together, and Friends presence", async () => {
  installMockLocalStorage();
  const { ratings, useRatingStore } = await loadRatingModules();

  const fileName = "Dune.Part.Two.2024.1080p.mkv";
  const key = ratings.buildRatingKey(fileName, 9960)!;

  // 1. openForKey with stickyAfterEnd sets manualOpen=true
  useRatingStore.getState().resetSession();
  useRatingStore.getState().openForKey(key, "Dune Part Two", fileName, 9960, false);
  assert.equal(useRatingStore.getState().open, true);
  assert.equal(useRatingStore.getState().manualOpen, false);

  // Upgrading an already-open bar to stickyAfterEnd promotes manualOpen=true
  useRatingStore.getState().openForKey(key, "Dune Part Two", fileName, 9960, true);
  assert.equal(useRatingStore.getState().open, true);
  assert.equal(useRatingStore.getState().manualOpen, true);

  // Respects Esc dismissal even when stickyAfterEnd=true
  useRatingStore.getState().close(true);
  useRatingStore.getState().openForKey(key, "Dune Part Two", fileName, 9960, true);
  assert.equal(useRatingStore.getState().open, false);

  // Fresh open with stickyAfterEnd=true sets manualOpen=true
  const key2 = ratings.buildRatingKey("Arrival.2016.1080p.mkv", 6960)!;
  useRatingStore.getState().openForKey(key2, "Arrival", "Arrival.2016.1080p.mkv", 6960, true);
  assert.equal(useRatingStore.getState().open, true);
  assert.equal(useRatingStore.getState().manualOpen, true);

  // 2. Source invariants across WatchRoom, RatingOverlay, and App
  const watchRoom = fs.readFileSync(path.join(REPO_ROOT, "src/components/WatchRoom.tsx"), "utf8");
  const ratingOverlay = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/RatingOverlay.tsx"),
    "utf8",
  );
  const appSrc = fs.readFileSync(path.join(REPO_ROOT, "src/App.tsx"), "utf8");

  assert.match(ratingOverlay, /syncStatus\.state === "connected" && \(!currentKey \|\| activeKey === currentKey\)/);
  assert.match(watchRoom, /shouldKeepOrOpenPostStreamRating/);
  assert.match(watchRoom, /openForKey\(leaveKey, displayTitle, leaveMedia\.fileName, leaveMedia\.durationSecs, true\)/);
  assert.match(watchRoom, /effectiveHeaderFileName/);
  assert.match(watchRoom, /headerEpisodeBadge/);
  assert.match(watchRoom, /showEpisodeTitleCard\(activeStream\.mediaName\)/);
  assert.match(watchRoom, /const rpcMedia = resolveEffectiveRatingMedia\(/);
  assert.match(watchRoom, /const \{ fileName: effWatchName \} = resolveEffectiveRatingMedia\(/);
  assert.match(appSrc, /const effectivePresenceFileName =/);
});
