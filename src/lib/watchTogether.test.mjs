import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_RECENT_TITLES,
  MAX_TICK_DELTA_SECS,
  MAX_WATCH_TOGETHER_ENTRIES,
  SESSION_GAP_MS,
  buildWatchTogetherCardPayload,
  clampWatchDeltaSeconds,
  formatWatchTogetherDuration,
  getWatchTogetherMilestone,
  isValidCoWatcherId,
  pruneWatchTogetherEntries,
  recordCoWatchTick,
  reconcileWatchTogetherStats,
  sanitizeWatchTogetherCardPayload,
  sanitizeWatchTogetherMap,
} from "./watchTogether.ts";

const MY_ID = "w_000000000000000000000001";
const PEER_ID = "w_000000000000000000000002";

test("WT-01: isValidCoWatcherId validates 24-hex watcher IDs", () => {
  assert.equal(isValidCoWatcherId(""), false);
  assert.equal(isValidCoWatcherId(null), false);
  assert.equal(isValidCoWatcherId("abc"), false);
  assert.equal(isValidCoWatcherId("w_12345"), false);
  assert.equal(isValidCoWatcherId(PEER_ID), true);
});

test("WT-02: clampWatchDeltaSeconds caps sleep spikes and rejects non-positive deltas", () => {
  assert.equal(clampWatchDeltaSeconds(0), 0);
  assert.equal(clampWatchDeltaSeconds(-5000), 0);
  assert.equal(clampWatchDeltaSeconds(5000), 5);
  assert.equal(clampWatchDeltaSeconds(3_600_000), MAX_TICK_DELTA_SECS);
});

test("WT-03: recordCoWatchTick ignores self and tracks pre-friend co-watching", () => {
  const selfIgnored = recordCoWatchTick({
    map: {},
    localWatcherId: MY_ID,
    peerWatcherIds: [MY_ID, "bad"],
    deltaSecs: 5,
    roomCode: "room-1",
    titleKey: "inception",
    nowMs: 1_000_000,
  });
  assert.deepEqual(selfIgnored, {});

  const afterTick = recordCoWatchTick({
    map: {},
    localWatcherId: MY_ID,
    peerWatcherIds: [PEER_ID],
    deltaSecs: 5,
    roomCode: "room-1",
    titleKey: "inception",
    nowMs: 1_000_000,
  });
  assert.equal(afterTick[PEER_ID].totalSeconds, 5);
  assert.equal(afterTick[PEER_ID].sessionsCount, 1);
  assert.equal(afterTick[PEER_ID].longestSessionSeconds, 5);
  assert.deepEqual(afterTick[PEER_ID].recentTitleKeys, ["inception"]);
});

test("WT-04: recordCoWatchTick starts new session after 30m gap or room change", () => {
  const t0 = 1_000_000;

  let map = recordCoWatchTick({
    map: {},
    localWatcherId: MY_ID,
    peerWatcherIds: [PEER_ID],
    deltaSecs: 5,
    roomCode: "room-1",
    titleKey: "ep1",
    nowMs: t0,
  });
  map = recordCoWatchTick({
    map,
    localWatcherId: MY_ID,
    peerWatcherIds: [PEER_ID],
    deltaSecs: 5,
    roomCode: "room-1",
    titleKey: "ep1",
    nowMs: t0 + 5_000,
  });
  assert.equal(map[PEER_ID].sessionsCount, 1);
  assert.equal(map[PEER_ID].totalSeconds, 10);
  assert.equal(map[PEER_ID].longestSessionSeconds, 10);

  // Gap >= SESSION_GAP_MS starts session 2
  map = recordCoWatchTick({
    map,
    localWatcherId: MY_ID,
    peerWatcherIds: [PEER_ID],
    deltaSecs: 5,
    roomCode: "room-1",
    titleKey: "ep2",
    nowMs: t0 + 5_000 + SESSION_GAP_MS + 1000,
  });
  assert.equal(map[PEER_ID].sessionsCount, 2);
  assert.equal(map[PEER_ID].currentSessionSeconds, 5);
  assert.equal(map[PEER_ID].longestSessionSeconds, 10);

  // Different room starts session 3
  map = recordCoWatchTick({
    map,
    localWatcherId: MY_ID,
    peerWatcherIds: [PEER_ID],
    deltaSecs: 5,
    roomCode: "room-2",
    titleKey: "ep2",
    nowMs: t0 + 5_000 + SESSION_GAP_MS + 6000,
  });
  assert.equal(map[PEER_ID].sessionsCount, 3);
  assert.deepEqual(map[PEER_ID].recentTitleKeys, ["ep1", "ep2"]);
});

test("WT-05: recentTitleKeys caps at MAX_RECENT_TITLES", () => {
  let map = {};
  for (let i = 0; i < MAX_RECENT_TITLES + 10; i++) {
    map = recordCoWatchTick({
      map,
      localWatcherId: MY_ID,
      peerWatcherIds: [PEER_ID],
      deltaSecs: 1,
      roomCode: "room-1",
      titleKey: `movie-${i}`,
      nowMs: 1_000_000 + i * 1000,
    });
  }
  assert.equal(map[PEER_ID].recentTitleKeys.length, MAX_RECENT_TITLES);
  assert.equal(
    map[PEER_ID].recentTitleKeys[MAX_RECENT_TITLES - 1],
    `movie-${MAX_RECENT_TITLES + 9}`,
  );
});

test("WT-06: pruneWatchTogetherEntries preserves friends first when exceeding 250", () => {
  const map = {};
  for (let i = 0; i < MAX_WATCH_TOGETHER_ENTRIES + 15; i++) {
    const id = `w_${i.toString(16).padStart(24, "0")}`;
    map[id] = {
      watcherId: id,
      totalSeconds: 100 + i,
      sessionsCount: 1,
      longestSessionSeconds: 100,
      currentSessionSeconds: 100,
      firstWatchedAt: 1000,
      lastWatchedAt: 1000 + i,
      lastTickAt: 1000 + i,
      lastRoomCode: "r",
      recentTitleKeys: [],
    };
  }
  const friendIds = new Set([MY_ID, PEER_ID]);
  const pruned = pruneWatchTogetherEntries(map, friendIds);
  assert.equal(Object.keys(pruned).length, MAX_WATCH_TOGETHER_ENTRIES);
  assert.ok(pruned[MY_ID]);
  assert.ok(pruned[PEER_ID]);
});

test("WT-07: formatting, milestones, card sanitization, and reconciliation", () => {
  assert.equal(formatWatchTogetherDuration(45), "45s");
  assert.equal(formatWatchTogetherDuration(3600 + 25 * 60), "1h 25m");
  assert.equal(getWatchTogetherMilestone(600).label, "First Spark");
  assert.equal(getWatchTogetherMilestone(3600).label, "Cozy Duo");
  assert.equal(getWatchTogetherMilestone(15 * 3600).label, "Midnight Crew");
  assert.equal(getWatchTogetherMilestone(100 * 3600).label, "Legendary Co-Watchers");

  const card = buildWatchTogetherCardPayload({
    watcherId: PEER_ID,
    totalSeconds: 7200,
    sessionsCount: 4,
    longestSessionSeconds: 3600,
    currentSessionSeconds: 1200,
    firstWatchedAt: 1000,
    lastWatchedAt: 5000,
    lastTickAt: 5000,
    lastRoomCode: "room-1",
    recentTitleKeys: ["a", "b"],
  });
  assert.equal(card.titlesCount, 2);
  assert.equal(card.milestoneLabel, "Cozy Duo");
  assert.equal(sanitizeWatchTogetherCardPayload(null), null);
  assert.equal(sanitizeWatchTogetherCardPayload({ totalSeconds: -5 }), null);

  const sanitized = sanitizeWatchTogetherMap({
    [PEER_ID]: {
      totalSeconds: 120,
      sessionsCount: 1,
      longestSessionSeconds: 120,
      currentSessionSeconds: 120,
      firstWatchedAt: 1000,
      lastWatchedAt: 2000,
      lastTickAt: 2000,
      lastRoomCode: "r1",
      recentTitleKeys: ["x"],
    },
    invalid: { totalSeconds: 999 },
  });
  assert.ok(sanitized[PEER_ID]);
  assert.equal(sanitized["invalid"], undefined);

  const reconciled = reconcileWatchTogetherStats(sanitized, PEER_ID, card, 9000);
  assert.equal(reconciled[PEER_ID].totalSeconds, 7200);
  assert.equal(reconciled[PEER_ID].sessionsCount, 4);
  assert.equal(reconciled[PEER_ID].longestSessionSeconds, 3600);
});
