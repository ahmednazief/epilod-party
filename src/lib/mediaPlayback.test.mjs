import assert from "node:assert/strict";
import test from "node:test";

import {
  confirmClientSeekSeq,
  createMpvLoadLifecycleGuard,
  getAcceptedClientSeekSeq,
  nextClientSeekSeq,
  resetClientSeekSeqForTest,
  shouldAcceptMpvLoadEvent,
  shouldAcceptMpvTimeEvent,
} from "./seekCoalesce.ts";
import {
  closeFreezeFrameBitmap,
  getCachedCleanFreezeFrame,
  isFreezeFrameBitmapValid,
  onFreezeFrameInvalidated,
  setCachedCleanFreezeFrame,
} from "./freezeFrameLifecycle.ts";
import { localToRoomSecs, roomToLocalSecs } from "./sourceAlignment.ts";
import { resolveRatingWindow, resolveRatingWindowStart } from "./ratingWindow.ts";

test("MEDIA-02: failed/rate-limited seek never desynchronizes accepted clientSeekSeq", () => {
  resetClientSeekSeqForTest();

  // 1. Successful seek (seq 1)
  const s1 = nextClientSeekSeq();
  assert.equal(s1, 1);
  confirmClientSeekSeq(s1);
  assert.equal(getAcceptedClientSeekSeq(), 1);
  assert.equal(shouldAcceptMpvTimeEvent(1), true);
  assert.equal(shouldAcceptMpvTimeEvent(0), false);

  // 2. Rate-limited / IPC failure / player-unavailable seek (seq 2 not confirmed)
  const s2 = nextClientSeekSeq();
  assert.equal(s2, 2);
  // confirmClientSeekSeq is NOT called because mpv_seek rejected
  assert.equal(getAcceptedClientSeekSeq(), 1);
  // Valid mpv://time events carrying Rust's seq=1 MUST still be accepted
  assert.equal(shouldAcceptMpvTimeEvent(1), true);

  // 3. Subsequent rapid seeks: s3 fails, s4 succeeds
  const s3 = nextClientSeekSeq();
  assert.equal(s3, 3);
  assert.equal(shouldAcceptMpvTimeEvent(1), true);

  const s4 = nextClientSeekSeq();
  assert.equal(s4, 4);
  confirmClientSeekSeq(s4);
  assert.equal(getAcceptedClientSeekSeq(), 4);
  assert.equal(shouldAcceptMpvTimeEvent(1), false);
  assert.equal(shouldAcceptMpvTimeEvent(4), true);
});

test("MEDIA-11.4: freezeFrameLifecycle invalidates matching reference, prevents double-close, and preserves newer frame", () => {
  let closeCount1 = 0;
  let closeCount2 = 0;
  const bmp1 = {
    width: 1280,
    height: 720,
    close() {
      closeCount1 += 1;
      this.width = 0;
      this.height = 0;
    },
  };
  const bmp2 = {
    width: 1280,
    height: 720,
    close() {
      closeCount2 += 1;
      this.width = 0;
      this.height = 0;
    },
  };
  const frame1 = { width: 1280, height: 720, bitmap: bmp1 };
  const frame2 = { width: 1280, height: 720, bitmap: bmp2 };

  let storeRef = frame1;
  const unsub = onFreezeFrameInvalidated((closed) => {
    if (storeRef === closed || storeRef?.bitmap === closed.bitmap) {
      storeRef = null;
    }
  });

  setCachedCleanFreezeFrame(frame1);
  assert.equal(isFreezeFrameBitmapValid(frame1), true);
  assert.equal(getCachedCleanFreezeFrame(), frame1);

  // Replacing frame1 with frame2 invalidates frame1 and closes bmp1 once, keeping frame2 valid
  setCachedCleanFreezeFrame(frame2);
  assert.equal(closeCount1, 1);
  assert.equal(isFreezeFrameBitmapValid(frame1), false);
  assert.equal(storeRef, null);

  // Store now holds newer frame2; closing old bmp1 again is a no-op and does NOT clear frame2
  storeRef = frame2;
  closeFreezeFrameBitmap(frame1);
  assert.equal(closeCount1, 1);
  assert.equal(storeRef, frame2);
  assert.equal(isFreezeFrameBitmapValid(frame2), true);

  // Clearing frame2 invalidates matching storeRef and closes bmp2 once
  setCachedCleanFreezeFrame(null);
  assert.equal(closeCount2, 1);
  assert.equal(storeRef, null);
  assert.equal(isFreezeFrameBitmapValid(frame2), false);
  unsub();
});

test("MEDIA-08: shouldAcceptMpvLoadEvent rejects delayed or untagged events when backend loadGen > 0", () => {
  assert.equal(shouldAcceptMpvLoadEvent(1, 2), false);
  assert.equal(shouldAcceptMpvLoadEvent(2, 2), true);
  assert.equal(shouldAcceptMpvLoadEvent(undefined, 2), false);
  assert.equal(shouldAcceptMpvLoadEvent(undefined, 0), true);
});

test("MEDIA-08: createMpvLoadLifecycleGuard clears loading on closeMedia and preserves early error before mpvLoad resolves", () => {
  const guard = createMpvLoadLifecycleGuard();

  // 1. Close during active load with no terminal mpv event afterward
  const gen1 = guard.beginLoad();
  assert.equal(guard.getState().loading, true);
  guard.closeMedia();
  assert.equal(guard.getState().loading, false);
  assert.equal(guard.getState().mediaOpen, false);
  // Delayed mpvLoad(1) completion and stale file-loaded(1) must not restore loading or open state
  assert.equal(guard.noteBackendLoadGen(gen1, 1).active, false);
  assert.equal(guard.acceptEvent("file-loaded", 1), false);
  assert.equal(guard.getState().loading, false);

  // 2. Early mpv://error arriving before mpvLoad() resolves is preserved
  const gen2 = guard.beginLoad();
  assert.equal(guard.acceptEvent("error", 2, "Failed to open stream", gen2), true);
  assert.equal(guard.getState().loading, false);
  assert.equal(guard.getState().playerError, "Failed to open stream");
  const ack2 = guard.noteBackendLoadGen(gen2, 2);
  assert.equal(ack2.active, true);
  assert.equal(ack2.alreadyErrored, true);
  assert.equal(guard.getState().playerError, "Failed to open stream");
});

test("MEDIA-08 (A1 & F1): pre-IPC validation failure and stale previous-gen error isolation", () => {
  const guard = createMpvLoadLifecycleGuard();

  // 1. A is active with backend gen 1
  const genA = guard.beginLoad();
  assert.equal(guard.noteBackendLoadGen(genA, 1).active, true);
  assert.equal(guard.acceptEvent("file-loaded", 1, undefined, genA), true);
  assert.equal(guard.getState().loading, false);

  // 2. B begins and fails pre-IPC validation (no backend gen allocated)
  const genB = guard.beginLoad();
  assert.equal(guard.failPreDispatchLoad(genB, "File not found"), true);
  assert.equal(guard.getState().loading, false);
  assert.equal(guard.getState().mediaOpen, false);
  assert.equal(guard.getState().playerError, "File not found");

  // 3. A's delayed time/duration/paused/error events must NOT mutate player or relabel as B
  assert.equal(guard.acceptEvent("other", 1, undefined, genA), false);
  assert.equal(guard.acceptEvent("error", 1, "Late A error", genA), false);
  assert.equal(guard.getState().playerError, "File not found");

  // 4. C begins (backend gen will be >= 2); delayed A error(gen 1) arrives before C resolves -> rejected
  const genC = guard.beginLoad();
  assert.equal(guard.acceptEvent("error", 1, "Stale A error", genA), false);
  assert.equal(guard.getState().loading, true);
  assert.equal(guard.getState().playerError, null);

  // 5. C emits early error(gen 2) before mpvLoad(C) resolves -> preserved
  assert.equal(guard.acceptEvent("error", 2, "Early C error", genC), true);
  const ackC = guard.noteBackendLoadGen(genC, 2);
  assert.equal(ackC.active, true);
  assert.equal(ackC.alreadyErrored, true);
  assert.equal(guard.getState().playerError, "Early C error");

  // 6. D begins afterward and loads normally (gen 3)
  const genD = guard.beginLoad();
  assert.equal(guard.noteBackendLoadGen(genD, 3).active, true);
  assert.equal(guard.acceptEvent("file-loaded", 3, undefined, genD), true);
  assert.equal(guard.getState().loading, false);
  assert.equal(guard.getState().playerError, null);
});

test("MEDIA-08 (F1): superseded overlapping attempts cannot mutate current attempt UI", () => {
  const guard = createMpvLoadLifecycleGuard();

  // 1. A active at backend gen 1
  const genA = guard.beginLoad();
  assert.equal(guard.noteBackendLoadGen(genA, 1).active, true);
  assert.equal(guard.acceptEvent("file-loaded", 1, undefined, genA), true);

  // 2. B begins, then C begins BEFORE B's mpvLoad resolves
  const genB = guard.beginLoad();
  const genC = guard.beginLoad();
  // B resolves first with backend gen 2 -> superseded by C, so minAcceptableBackendGen advances to 3
  assert.equal(guard.noteBackendLoadGen(genB, 2).active, false);
  // B's file-loaded, error, ended-error, and other events at loadGen 2 MUST be rejected
  assert.equal(guard.acceptEvent("file-loaded", 2, undefined, genB), false);
  assert.equal(guard.acceptEvent("error", 2, "B failed", genB), false);
  assert.equal(guard.acceptEvent("ended-error", 2, "B ended", genB), false);
  assert.equal(guard.acceptEvent("other", 2, undefined, genB), false);
  assert.equal(guard.getState().loading, true);
  assert.equal(guard.getState().playerError, null);

  // 3. C emits early event (gen 3) before C's promise resolves -> accepted, then C resolves
  assert.equal(guard.acceptEvent("file-loaded", 3, undefined, genC), true);
  assert.equal(guard.getState().loading, false);
  assert.equal(guard.noteBackendLoadGen(genC, 3).active, true);

  // 4. B failing pre-dispatch after C superseded it cannot touch C
  assert.equal(guard.failPreDispatchLoad(genB, "Late B fail"), false);
  assert.equal(guard.getState().mediaOpen, true);
  assert.equal(guard.getState().playerError, null);

  // 5. Three overlapping attempts (D, E, F) with out-of-order resolution + backend restart jump
  const genD = guard.beginLoad();
  const genE = guard.beginLoad();
  const genF = guard.beginLoad();
  assert.equal(guard.noteBackendLoadGen(genE, 5).active, false);
  assert.equal(guard.noteBackendLoadGen(genD, 4).active, false);
  assert.equal(guard.acceptEvent("file-loaded", 4, undefined, genD), false);
  assert.equal(guard.acceptEvent("file-loaded", 5, undefined, genE), false);
  // Backend restarted during F so F gets jumped gen 9
  assert.equal(guard.noteBackendLoadGen(genF, 9).active, true);
  assert.equal(guard.acceptEvent("file-loaded", 9, undefined, genF), true);

  // 6. G fails while F/H pending: H begins, H fails -> stale G resolving cannot restore mediaOpen
  const genG = guard.beginLoad();
  const genH = guard.beginLoad();
  assert.equal(guard.failPreDispatchLoad(genH, "H failed"), true);
  assert.equal(guard.noteBackendLoadGen(genG, 10).active, false);
  assert.equal(guard.getState().mediaOpen, false);
  assert.equal(guard.getState().loading, false);
  assert.equal(guard.getState().playerError, "H failed");
});

test("MEDIA-08 (F1): event-before-promise race is blocked by frontendGen correlation", () => {
  const guard = createMpvLoadLifecycleGuard();

  // 1. A active at backend gen 1, frontend gen 1
  const genA = guard.beginLoad();
  assert.equal(guard.noteBackendLoadGen(genA, 1).active, true);
  assert.equal(guard.acceptEvent("file-loaded", 1, undefined, genA), true);

  // 2. B begins (genB), dispatches mpvLoad(B, genB), Promise NOT yet resolved; C begins (genC)
  const genB = guard.beginLoad();
  const genC = guard.beginLoad();

  // 3. B's file-loaded/error/ended/time/duration/paused/tracks/chapters arrive BEFORE B's Promise resolves
  assert.equal(guard.acceptEvent("file-loaded", 2, undefined, genB), false);
  assert.equal(guard.acceptEvent("error", 2, "B error", genB), false);
  assert.equal(guard.acceptEvent("ended-error", 2, "B ended", genB), false);
  assert.equal(guard.acceptEvent("other", 2, undefined, genB), false);
  assert.equal(guard.getState().loading, true);
  assert.equal(guard.getState().playerError, null);

  // 4. C's own early event arrives BEFORE C's Promise resolves -> accepted
  assert.equal(guard.acceptEvent("file-loaded", 3, undefined, genC), true);
  assert.equal(guard.getState().loading, false);

  // 5. B's Promise resolves late -> must NOT become current; C resolves -> current
  assert.equal(guard.noteBackendLoadGen(genB, 2).active, false);
  assert.equal(guard.noteBackendLoadGen(genC, 3).active, true);
});

test("MEDIA-08 (Pause): sync pause updates require current generation while stale/untagged pause events are rejected", () => {
  const guard = createMpvLoadLifecycleGuard();

  const genA = guard.beginLoad();
  assert.equal(guard.noteBackendLoadGen(genA, 1).active, true);
  assert.equal(guard.acceptEvent("file-loaded", 1, undefined, genA), true);

  // Legitimate Cloud Sync / Legacy Syncplay pause update tagged with current loadGen + frontendGen + source="sync"
  assert.equal(guard.acceptEvent("other", 1, undefined, genA, "sync"), true);

  // Missing-generation pause event MUST NOT silently pass the local load guard
  assert.equal(guard.acceptEvent("other", undefined, undefined, undefined), false);

  // Advance to load B -> stale local mpv pause event from A is rejected
  const genB = guard.beginLoad();
  assert.equal(guard.acceptEvent("other", 1, undefined, genA), false);
  assert.equal(guard.acceptEvent("other", 2, undefined, genB, "sync"), true);
  // Stale sync pause from A is also rejected when B is active
  assert.equal(guard.acceptEvent("other", 1, undefined, genA, "sync"), false);

  // Malformed, NaN, Infinity, -Infinity, fractional, null, or missing generation fields fail safely
  assert.equal(guard.acceptEvent("other", Number.NaN, undefined, genB), false);
  assert.equal(guard.acceptEvent("other", Number.POSITIVE_INFINITY, undefined, genB), false);
  assert.equal(guard.acceptEvent("other", Number.NEGATIVE_INFINITY, undefined, genB), false);
  assert.equal(guard.acceptEvent("other", 2.5, undefined, genB), false);
  assert.equal(guard.acceptEvent("other", null, undefined, genB), false);
  assert.equal(guard.acceptEvent("other", "2", undefined, genB), false);
  assert.equal(guard.acceptEvent("other", 2, undefined, null), false);
  assert.equal(guard.acceptEvent("other", 2, undefined, undefined), false);
  assert.equal(guard.acceptEvent("other", 2, undefined, Number.NaN), false);
  assert.equal(guard.acceptEvent("other", 2, undefined, Number.POSITIVE_INFINITY), false);
  assert.equal(guard.acceptEvent("other", 2, undefined, Number.NEGATIVE_INFINITY), false);
  assert.equal(guard.acceptEvent("other", 2, undefined, 2.5), false);
  assert.equal(guard.acceptEvent("other", 2, undefined, "bad"), false);

  // Untrusted future loadGen error (e.g. 999) is rejected and MUST NOT poison subsequent valid loads
  assert.equal(guard.acceptEvent("error", 999, "Spoofed future error", genB), false);
  assert.equal(guard.acceptEvent("error", 999, "Spoofed future error", 999), false);
  assert.equal(guard.getState().playerError, null);
  const genC = guard.beginLoad();
  const ackC = guard.noteBackendLoadGen(genC, 3);
  assert.equal(ackC.active, true);
  assert.equal(ackC.alreadyErrored, false);
  assert.equal(guard.acceptEvent("file-loaded", 3, undefined, genC), true);
  assert.equal(guard.getState().loading, false);
});

test("MEDIA-04: localToRoomSecs and roomToLocalSecs handle hold segments and 4500-4560 boundaries consistently", () => {
  const segments = [
    { roomStartSecs: 0, offsetSecs: 0, scale: 1 },
    { roomStartSecs: 4500, offsetSecs: 4500, scale: 1, holdRoomUntilSecs: 4560 },
    { roomStartSecs: 4560, offsetSecs: -60, scale: 1 },
  ];
  assert.equal(localToRoomSecs(4498.5, 0, 1, segments), 4498.5);
  assert.equal(localToRoomSecs(4499, 0, 1, segments), 4500);
  assert.equal(localToRoomSecs(4500, 0, 1, segments), 4500);
  assert.equal(localToRoomSecs(4501.25, 0, 1, segments), 4500);
  assert.equal(localToRoomSecs(4502, 0, 1, segments), 4562);
  assert.equal(localToRoomSecs(4505, 0, 1, segments), 4565);
  assert.equal(localToRoomSecs(100, 10, 1), 90);

  // Reverse mapping roomToLocalSecs across hold [4500, 4560] and post-cut
  assert.equal(roomToLocalSecs(4499, 0, 1, segments), 4499);
  assert.equal(roomToLocalSecs(4500, 0, 1, segments), 4500);
  assert.equal(roomToLocalSecs(4530, 0, 1, segments), 4500);
  assert.equal(roomToLocalSecs(4560, 0, 1, segments), 4500);
  assert.equal(roomToLocalSecs(4562, 0, 1, segments), 4502);
  assert.equal(roomToLocalSecs(100, -10, 1), 90);
});

test("MEDIA-11.4: compressImageToWebP rejects pre-invalidated bitmap and survives close during async yield", async () => {
  const { compressImageToWebP } = await import("./chatImages.ts");

  const origOffscreen = globalThis.OffscreenCanvas;
  const origCreateObjectURL = URL.createObjectURL;
  let closeDuringYield = null;

  globalThis.OffscreenCanvas = class MockOffscreenCanvas {
    constructor(w, h) {
      this.width = w;
      this.height = h;
    }
    getContext() {
      return {
        drawImage(src) {
          if (src && "width" in src && src.width === 0) {
            throw new DOMException("InvalidStateError", "InvalidStateError");
          }
        },
      };
    }
    async convertToBlob() {
      if (closeDuringYield) {
        closeDuringYield();
        closeDuringYield = null;
      }
      return new Blob([new Uint8Array(64)], { type: "image/webp" });
    }
  };
  URL.createObjectURL = () => "blob:mock-chat-image";

  try {
    // 1. Pre-invalidated bitmap fails cleanly
    const closedFrame = { width: 1280, height: 720, bitmap: { width: 0, height: 0, close() {} } };
    setCachedCleanFreezeFrame(closedFrame);
    await assert.rejects(compressImageToWebP(closedFrame), /no longer available/i);

    // 2. Valid bitmap snapped synchronously before async convertToBlob yield -> succeeds even when closed mid-yield
    const liveBmp = {
      width: 640,
      height: 360,
      close() {
        this.width = 0;
        this.height = 0;
      },
    };
    const liveFrame = { width: 640, height: 360, bitmap: liveBmp };
    setCachedCleanFreezeFrame(liveFrame);
    closeDuringYield = () => setCachedCleanFreezeFrame(null);

    const out = await compressImageToWebP(liveFrame);
    assert.equal(out.width, 640);
    assert.equal(out.height, 360);
    assert.equal(isFreezeFrameBitmapValid(liveFrame), false);
  } finally {
    globalThis.OffscreenCanvas = origOffscreen;
    URL.createObjectURL = origCreateObjectURL;
    setCachedCleanFreezeFrame(null);
  }
});

test("RatingOverlay window aligns with outro start and episode fallback window", () => {
  // 1. Detected outro: matches NextEpisodeOverlay's (startSecs - 1.0) trigger
  const withOutro = resolveRatingWindowStart({
    detectedOutro: { startSecs: 1200, endSecs: 1280, confidence: 0.9, source: "audio" },
    chapters: [],
    durationSecs: 1320,
  });
  assert.equal(withOutro, 1199);

  // 2. Fallback on 22m episode (1320s): Math.min(40, Math.round(1320 * 0.03)) = 40s tail -> 1280s
  const ep22m = resolveRatingWindowStart({
    detectedOutro: null,
    chapters: [],
    durationSecs: 1320,
  });
  assert.equal(ep22m, 1280);

  // 3. Fallback on 45m episode (2700s): 40s tail -> 2660s
  const ep45m = resolveRatingWindowStart({
    detectedOutro: null,
    chapters: [],
    durationSecs: 2700,
  });
  assert.equal(ep45m, 2660);

  // 4. Fallback on 2h movie (7200s): Math.round(7200 * 0.02) = 144s tail -> 7056s
  const movie2h = resolveRatingWindowStart({
    detectedOutro: null,
    chapters: [],
    durationSecs: 7200,
  });
  assert.equal(movie2h, 7056);

  // 4b. Confidence metadata + peer outro hint priority
  assert.deepEqual(
    resolveRatingWindow({
      detectedOutro: null,
      chapters: [],
      durationSecs: 7200,
    }),
    { startSecs: 7056, source: "fallback", confirmed: false },
  );
  assert.deepEqual(
    resolveRatingWindow({
      detectedOutro: null,
      chapters: [],
      durationSecs: 7200,
      peerOutroStartSecs: 6850,
    }),
    { startSecs: 6849, source: "peer-outro", confirmed: true },
  );
  // Both confirmed -> converge to earlier sane outro
  assert.deepEqual(
    resolveRatingWindow({
      detectedOutro: { startSecs: 6900, endSecs: 7180, confidence: 0.9, source: "audio" },
      chapters: [],
      durationSecs: 7200,
      peerOutroStartSecs: 6850,
      peerOutroConfirmed: true,
    }),
    { startSecs: 6849, source: "peer-outro", confirmed: true },
  );
  // Unconfirmed peer fallback syncs fallback window without flipping confirmed
  assert.deepEqual(
    resolveRatingWindow({
      detectedOutro: null,
      chapters: [],
      durationSecs: 7200,
      peerOutroStartSecs: 7020,
      peerOutroConfirmed: false,
    }),
    { startSecs: 7019, source: "fallback", confirmed: false },
  );

  // 5. Named movie credits chapter ("End Titles" / Arabic "النهاية")
  const namedMovie = resolveRatingWindowStart({
    detectedOutro: null,
    chapters: [
      { title: "The End of the Beginning", time: 900 },
      { title: "End Titles", time: 6500 },
    ],
    durationSecs: 7200,
  });
  assert.equal(namedMovie, 6499);

  // 6. Unnamed final movie chapter (~8m credits before end)
  const unnamedMovie = resolveRatingWindowStart({
    detectedOutro: null,
    chapters: [
      { title: "Chapter 1", time: 0 },
      { title: "", time: 6720 },
    ],
    durationSecs: 7200,
  });
  assert.equal(unnamedMovie, 6719);
});
