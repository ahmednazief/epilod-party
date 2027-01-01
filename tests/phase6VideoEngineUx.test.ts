import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readRepo(rel: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
}

test("Phase 6 (P1-1): WatchRoom mpvResize calls use physical rects, never raw getBoundingClientRect", () => {
  const watch = readRepo("src/components/WatchRoom.tsx");
  const idx = watch.indexOf("reconcile:mpvResize");
  assert.ok(idx > 0, "Expected reconcile:mpvResize call site");
  const slice = watch.slice(Math.max(0, idx - 320), idx + 80);
  assert.equal(slice.includes("measurePhysicalRect(el)"), true);
  assert.equal(slice.includes("el.getBoundingClientRect()"), false);
  assert.equal(slice.includes("viewportTrackerRef.current.planResize"), true);
});

test("Phase 6 (P1-2): WatchRoom mpvStop calls serialize through enqueueMpvLifecycle", () => {
  const watch = readRepo("src/components/WatchRoom.tsx");
  const matches = [...watch.matchAll(/mpvStop\s*\(/g)];
  assert.ok(matches.length >= 4, `Expected >=4 mpvStop calls, got ${matches.length}`);
  for (const m of matches) {
    const start = Math.max(0, (m.index ?? 0) - 240);
    const context = watch.slice(start, (m.index ?? 0) + 40);
    if (context.includes("enqueueMpvLifecycle")) continue;
    assert.fail(`Found mpvStop() outside enqueueMpvLifecycle near:\n${context}`);
  }
});

test("Phase 6 (P2-6/P2-8/P3-2): P2P load rollback, fullscreen rollback, and margin reset", () => {
  const watch = readRepo("src/components/WatchRoom.tsx");
  const p2pStart = watch.indexOf("const loadP2pStreamIntoMpv =");
  const p2pEnd = watch.indexOf("loadP2pStreamIntoMpvRef.current =", p2pStart);
  const p2pSlice = watch.slice(p2pStart, p2pEnd);
  assert.equal(p2pSlice.includes("failPreDispatchLoad"), true);

  const fsStart = watch.indexOf("const toggleFullscreen =");
  const fsEnd = watch.indexOf("const hideChrome =", fsStart);
  const fsSlice = watch.slice(fsStart, fsEnd);
  assert.equal(fsSlice.includes("setIsFullscreen(prev)"), true);

  const startFnIdx = watch.indexOf("const ensureMpvStarted =");
  const startFnEnd = watch.indexOf("mpvStartPromiseRef.current = startPromise", startFnIdx);
  const startSlice = watch.slice(startFnIdx, startFnEnd);
  assert.equal(startSlice.includes("lastMarginRatioRef.current = -1"), true);
  assert.equal(startSlice.includes("lastLeftMarginRatioRef.current = -1"), true);
});

test("Phase 6 (P1-6/P2-4): runWithHiddenMpvSurface and WatchRoom modal blocking guards", () => {
  const actions = readRepo("src/lib/playerActions.ts");
  assert.equal(actions.includes("getLastCleanFreezeFrame()"), true);
  assert.equal(actions.includes("getLastCapturedBackdropFrame"), false);
  assert.equal(actions.includes("requestAnimationFrame"), true);
  assert.equal(actions.includes("skipRestoreIf"), true);
  assert.equal(actions.includes("overlayModalCount === 0"), true);

  const watch = readRepo("src/components/WatchRoom.tsx");
  assert.equal(watch.includes("nativeDialogOpen"), true);
  assert.equal(watch.includes("overlayModalCount > 0 || confirmDialogOpen"), true);
  assert.equal(watch.includes("modalsOpen: settingsOpen || shortcutsOpen || myRatingsOpen || overlayModalOpen"), true);
  assert.equal(watch.includes("!useAppStore.getState().myRatingsOpen"), true);
  assert.equal(watch.includes("releaseSeekbarThumbnailMemory()"), true);

  const app = readRepo("src/App.tsx");
  assert.equal(app.includes("incrementOverlayModal"), true);
  assert.equal(app.includes("decrementOverlayModal"), true);

  const bug = readRepo("src/components/BugReportOverlay.tsx");
  assert.equal(bug.includes("incrementOverlayModal"), true);
  assert.equal(bug.includes("decrementOverlayModal"), true);
});

test("Phase 6 (P2-1/P2-2/P3-3): VideoGlassBackdrop timer cleanup, rAF pointer hit-test, DPR listener, and time-delta luma", () => {
  const glass = readRepo("src/components/VideoGlassBackdrop.tsx");
  assert.equal(glass.includes("window.clearTimeout(resizeCaptureTimer)"), true);
  assert.equal(glass.includes("matchMedia(`(resolution: ${dpr}dppx)`)"), true);
  assert.equal(glass.includes("const lumaLerp = 1 - Math.exp(-dtMs / 360)"), true);

  const pmStart = glass.indexOf("const onPointerMove =");
  const pmEnd = glass.indexOf("window.addEventListener(\"pointermove\"", pmStart);
  const pmSlice = glass.slice(pmStart, pmEnd);
  const rafIdx = pmSlice.indexOf("window.requestAnimationFrame");
  const hitIdx = pmSlice.indexOf("isNearAnyGlassRegion");
  assert.ok(rafIdx > 0 && hitIdx > rafIdx, "isNearAnyGlassRegion must execute inside rAF callback");

  const attrIdx = glass.indexOf("attributeFilter:");
  const attrSlice = glass.slice(attrIdx, attrIdx + 240);
  assert.equal(attrSlice.includes('"style"'), false, "MutationObserver must not observe global style mutations");
});

test("Phase 6 (P1-3/P1-5/P2-2): Rust HWND capture scratch, ScaleFactorChanged, and sync exit stop", () => {
  const hwnd = readRepo("src-tauri/src/mpv/hwnd.rs");
  assert.equal(hwnd.includes("pub struct BackdropCaptureScratch"), true);
  assert.equal(hwnd.includes("scratch_slot: &Mutex<Option<BackdropCaptureScratch>>"), true);

  const mod = readRepo("src-tauri/src/mpv/mod.rs");
  assert.equal(mod.includes("pub capture_cancel: Arc<AtomicBool>"), true);
  assert.equal(mod.includes("pub fn stop_sync_for_exit(&self)"), true);
  assert.equal(mod.includes("pub fn invalidate_last_rect(&self)"), true);
  assert.equal(mod.includes("vo_nudge_in_flight_fb"), true);

  const lib = readRepo("src-tauri/src/lib.rs");
  assert.equal(lib.includes("tauri::WindowEvent::ScaleFactorChanged"), true);
  assert.equal(lib.includes("mpv_for_destroy.stop_sync_for_exit()"), true);
  assert.equal(lib.includes('"window://fullscreen"'), true);
});

test("Phase 6 (P1-7/P2-7): Thumbnail async offloading, cache-hit guard, and frontend release", () => {
  const rs = readRepo("src-tauri/src/thumbnails.rs");
  assert.equal(rs.includes("resume_sem: Semaphore"), true);
  assert.equal(rs.includes("resume_in_flight: Mutex<HashSet<String>>"), true);
  const cacheHitIdx = rs.indexOf("Serve from cache immediately");
  const genBumpIdx = rs.indexOf("let gen_id = self.generation.fetch_add(1");
  assert.ok(cacheHitIdx > 0 && genBumpIdx > cacheHitIdx, "Cache hit must return before bumping generation");

  const ts = readRepo("src/lib/thumbnails.ts");
  assert.equal(ts.includes("export function releaseSeekbarThumbnailMemory()"), true);
  assert.equal(ts.includes("lastResumeThumbCaptureAt.clear()"), true);
  assert.equal(ts.includes("lastResumeThumbCaptureAt.delete(key)"), true);
});
