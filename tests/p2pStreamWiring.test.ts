import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { parseMpvPausedForCachePayload } from "../src/lib/mpvPayload.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

test("WatchRoom and RoomPanel uphold P2P stream lifecycle, readiness, and big-seek invariants", () => {
  const watchRoom = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/WatchRoom.tsx"),
    "utf8",
  );
  const roomPanel = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/RoomPanel.tsx"),
    "utf8",
  );
  const libRs = fs.readFileSync(
    path.join(REPO_ROOT, "src-tauri/src/lib.rs"),
    "utf8",
  );
  const mpvIpc = fs.readFileSync(
    path.join(REPO_ROOT, "src-tauri/src/mpv/ipc.rs"),
    "utf8",
  );
  const cloudSync = fs.readFileSync(
    path.join(REPO_ROOT, "src-tauri/src/cloud_sync/mod.rs"),
    "utf8",
  );

  // 1. Unified loadP2pStreamIntoMpv calls ensureMpvStarted + real lifecycleGen (zero hardcoded frontendGen: 1)
  assert.equal(watchRoom.includes("frontendGen: 1"), false, "Hardcoded frontendGen: 1 found in WatchRoom.tsx");
  assert.equal(watchRoom.includes("loadP2pStreamIntoMpv"), true);
  assert.match(watchRoom, /const loadP2pStreamIntoMpv = useCallback\([\s\S]*?await ensureMpvStarted\(\);[\s\S]*?loadLifecycleGuardRef\.current\.beginLoad\(\)/);
  assert.equal(watchRoom.includes("noteBackendLoadGen(lifecycleGen, backendLoadGen)"), true);

  // 2. RoomPanel delegates viewer join to WatchRoom's onWatchStream and passes startSecs on host start
  assert.equal(roomPanel.includes("mpvLoadP2pStream"), false, "RoomPanel must delegate viewer loads to WatchRoom");
  assert.equal(roomPanel.includes("onWatchStream"), true);
  assert.equal(roomPanel.includes("startSecs: usePlayerStore.getState().positionSecs || 0"), true);

  // 3. bufferedAheadMs + isStreamReadyToPlay + streamReadyLock + streamSeekLanded + big-seek pill wired
  assert.equal(watchRoom.includes("setBufferedAheadMs("), true);
  assert.equal(watchRoom.includes("isStreamReadyToPlay("), true);
  assert.equal(watchRoom.includes("streamReadyLock"), true);
  assert.equal(watchRoom.includes("streamSeekLanded"), true);
  assert.equal(watchRoom.includes("setBigSeekPendingSecs(null)"), true);
  assert.equal(watchRoom.includes('tr("stream.bigSeekLabel"'), true);

  // 4. Rust backend preserves is_stream_viewer metadata, updates live playhead, and intercepts unbuffered seeks
  const mpvLoadP2pBlock = libRs.slice(
    libRs.indexOf("async fn mpv_load_p2p_stream"),
    libRs.indexOf("async fn stream_probe_encoders"),
  );
  assert.equal(mpvLoadP2pBlock.includes("set_local_file(None)"), false, "mpv_load_p2p_stream must not clear LocalFileMeta");
  assert.equal(mpvLoadP2pBlock.includes("reset_for_new_file()"), false, "mpv_load_p2p_stream must not wipe viewer LocalFileMeta");
  const viewerJoinBlock = libRs.slice(
    libRs.indexOf("async fn stream_viewer_join"),
    libRs.indexOf("async fn stream_viewer_leave"),
  );
  const resetIdx = viewerJoinBlock.indexOf("reset_for_new_file()");
  const setFileIdx = viewerJoinBlock.indexOf("set_local_file(Some(");
  assert.equal(resetIdx >= 0 && setFileIdx > resetIdx, true, "stream_viewer_join must reset before setting is_stream_viewer file");
  assert.equal(mpvIpc.includes("set_playhead_secs_sync(pos)"), true);
  assert.equal(mpvIpc.includes("set_playhead_secs(pos)"), true);
  assert.equal(cloudSync.includes("seek_p2p_stream_if_needed"), true);
  assert.equal(cloudSync.includes("set_has_local_file"), true);
  assert.equal(cloudSync.includes("set_room_paused"), true);

  // 5. Second-audit regressions: viewer leave cleanup, host quality restart, StreamStop host cleanup, playhead seed
  assert.equal(roomPanel.includes("onLeaveStream"), true);
  assert.equal(roomPanel.includes("replace: true"), true);
  assert.equal(watchRoom.includes("handleLeaveActiveStream"), true);
  assert.equal(mpvLoadP2pBlock.includes("set_playhead_secs(safe_start)"), true);
  const streamStopBlock = cloudSync.slice(
    cloudSync.indexOf("CloudServerMsg::StreamStop"),
    cloudSync.indexOf("CloudServerMsg::StreamRequest"),
  );
  assert.equal(streamStopBlock.includes("sh.stop().await"), true);

  // 6. UI/UX restraint & Liquid Glass motion invariants
  const lobbyStage = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/PartyVoiceStage.tsx"),
    "utf8",
  );
  const mismatchBanner = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/FileMismatchBanner.tsx"),
    "utf8",
  );
  const chatSidebar = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/ChatSidebar.tsx"),
    "utf8",
  );
  const playbackPanel = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/PlaybackPanel.tsx"),
    "utf8",
  );
  const globalsCss = fs.readFileSync(
    path.join(REPO_ROOT, "src/styles/globals.css"),
    "utf8",
  );
  assert.equal(lobbyStage.includes("onWatchStream"), true);
  assert.equal(watchRoom.includes("ep-stream-pill-in"), true);
  assert.equal(watchRoom.includes('data-glass-region="true"'), true);
  assert.equal(watchRoom.includes("streamActionInFlightRef"), true);
  assert.equal(mismatchBanner.includes("ep-glass-stream-pill"), true);
  assert.equal(chatSidebar.includes("<ChatStreamStrip"), true);
  assert.equal(chatSidebar.includes("onWatchStream"), true);
  assert.equal(chatSidebar.includes("onLeaveStream"), true);
  assert.equal(playbackPanel.includes('className="block w-full"'), true);
  assert.equal(globalsCss.includes(".ep-glass-stream-pill"), true);
  assert.equal(globalsCss.includes(".ep-chat-stream-strip"), true);
  const chatStreamStrip = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/ChatStreamStrip.tsx"),
    "utf8",
  );
  assert.equal(chatStreamStrip.includes("ep-chat-stream-strip"), true);
  assert.equal(chatStreamStrip.includes("streamRequestFrom"), true);
  assert.equal(chatStreamStrip.includes("!selectedFilePath"), true);
  assert.equal(chatStreamStrip.includes("border-white/[0.07]"), false);
  const streamPanel = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/StreamPanel.tsx"),
    "utf8",
  );
  assert.equal(streamPanel.includes("startOrUpdateHostStream"), true);
  assert.match(streamPanel, /text-bad[\s\S]*?t\("stream\.leave"\)/);
  assert.equal(chatSidebar.includes("AppStreamBroadcastIcon"), true);
  assert.equal(mismatchBanner.includes("onRequestStream"), true);
  assert.match(roomPanel, /text-bad[\s\S]*?t\("stream\.leave"\)/);
  const viewportPlaceholder = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/ViewportPlaceholder.tsx"),
    "utf8",
  );
  assert.equal(lobbyStage.includes("formatReadableMediaName"), true);
  assert.equal(viewportPlaceholder.includes("formatReadableMediaName"), true);
  assert.equal(lobbyStage.includes("bg-emerald-400"), false, "PartyVoiceStage stream hero must not render a green status dot");
  assert.equal(viewportPlaceholder.includes("is streaming"), false, "ViewportPlaceholder must not use 'is streaming' copy");
  const mismatchHook = fs.readFileSync(
    path.join(REPO_ROOT, "src/hooks/usePartyFileMismatch.ts"),
    "utf8",
  );
  assert.equal(mismatchHook.includes('streamRole === "viewer"'), true, "usePartyFileMismatch must suppress banner while watching a stream");
  const transportBar = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/TransportBar.tsx"),
    "utf8",
  );
  assert.equal(transportBar.includes('data-capsule-anchor="stream"'), true, "TransportBar must anchor StreamPanel popover");
  assert.equal(transportBar.includes("AppStreamBroadcastIcon"), true, "TransportBar must render stream broadcast icon");
  assert.equal(transportBar.includes("startOrUpdateHostStream"), false, "TransportBar must stay uncluttered during idle playback");

  // 7. Stream viewer transition guard in WatchRoom onMpvEnded
  assert.equal(watchRoom.includes("streamEpochReloadAtRef"), true);
  assert.equal(watchRoom.includes('streamSt.role === "viewer" && streamSt.activeStream'), true);
  assert.equal(watchRoom.includes("player.ended.stream_transition"), true);
  assert.equal(watchRoom.includes("player.ended.stream_recover"), true);

  // 8. Auto-join on requested stream start, StreamPanel popover, & StreamRequestToast
  assert.equal(watchRoom.includes("markStreamRequestPending"), true);
  assert.equal(watchRoom.includes("shouldAutoJoinRequested"), true);
  assert.equal(watchRoom.includes("handleWatchActiveStreamRef.current?.()"), true);
  assert.equal(watchRoom.includes("expireStreamRequest()"), true);
  assert.equal(watchRoom.includes("recordIncomingStreamRequest"), true);
  assert.equal(watchRoom.includes("<StreamPanel"), true);
  assert.equal(watchRoom.includes("startOrUpdateHostStream"), true);
  assert.equal(chatStreamStrip.includes("rounded-full"), true);
  assert.equal(chatStreamStrip.includes("border-white/[0.07]"), false);
  assert.equal(chatStreamStrip.includes("dismissStreamRequest()"), true);
  assert.equal(chatStreamStrip.includes("STREAM_REQUEST_AUTO_DISMISS_MS"), true);
  const requestToast = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/ui/StreamRequestToast.tsx"),
    "utf8",
  );
  assert.equal(requestToast.includes("dismissStreamRequest()"), true);
  assert.equal(requestToast.includes("STREAM_REQUEST_AUTO_DISMISS_MS"), true);
  assert.equal(requestToast.includes("streamRequestRequesters"), true);
  const streamStore = fs.readFileSync(
    path.join(REPO_ROOT, "src/store/useStreamStore.ts"),
    "utf8",
  );
  assert.equal(streamStore.includes("STREAM_REQUEST_SNOOZE_MS"), true);
  assert.equal(streamStore.includes("STREAM_REQUEST_CHIME_THROTTLE_MS"), true);

  // 8. Short unbuffered big-seek auto-unfreeze, sync parity, and evicted host cache floor
  assert.equal(watchRoom.includes("onStreamBigSeekReady"), true);
  assert.equal(cloudSync.includes("viewer_hold_if_unbuffered"), true);
  assert.equal(cloudSync.includes("stream://big-seek-ready"), true);
  const streamHost = fs.readFileSync(
    path.join(REPO_ROOT, "src-tauri/src/stream_host.rs"),
    "utf8",
  );
  assert.equal(streamHost.includes("oldest_cached_seg"), true);

  // 9. Auto-next host stream continuation must NOT be trapped inside otherPeersWithFile.length === 0
  const autoNextStreamIdx = watchRoom.indexOf('tr("stream.autoNextSeamlessToast")');
  const peersEmptyIdx = watchRoom.indexOf("otherPeersWithFile.length === 0");
  assert.equal(
    peersEmptyIdx >= 0 && autoNextStreamIdx > peersEmptyIdx,
    true,
    "autoNext streamHostStart must run after sync branches",
  );
  const autoNextGuard = watchRoom.slice(autoNextStreamIdx - 1400, autoNextStreamIdx);
  assert.equal(
    autoNextGuard.includes('trigger === "autoNext" &&') &&
      autoNextGuard.includes('useStreamStore.getState().role === "host"'),
    true,
    "autoNext streamHostStart must be guarded directly by trigger === autoNext and host role",
  );
});

test("parseMpvPausedForCachePayload handles backend object and legacy boolean payloads", () => {
  assert.deepEqual(
    parseMpvPausedForCachePayload({ buffering: false, loadGen: 1, frontendGen: 1 }),
    { buffering: false, loadGen: 1, frontendGen: 1 },
  );
  assert.deepEqual(
    parseMpvPausedForCachePayload({ buffering: true, loadGen: 4, frontendGen: 2 }),
    { buffering: true, loadGen: 4, frontendGen: 2 },
  );
  assert.deepEqual(parseMpvPausedForCachePayload(false), { buffering: false });
  assert.deepEqual(parseMpvPausedForCachePayload(true), { buffering: true });
  assert.deepEqual(parseMpvPausedForCachePayload(null), { buffering: false });
  assert.deepEqual(parseMpvPausedForCachePayload(undefined), { buffering: false });
});

test("viewer leave preserves activeStream, allows rejoin, and Voice dock exposes Request Stream", async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-stream-wiring-"));
  const outFile = path.join(outDir, "bundle.mjs");
  const prevStorage = (globalThis as unknown as { localStorage?: Storage }).localStorage;
  const mem = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return mem.size;
    },
    clear() {
      mem.clear();
    },
    getItem(k: string) {
      return mem.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(mem.keys())[i] ?? null;
    },
    removeItem(k: string) {
      mem.delete(k);
    },
    setItem(k: string, v: string) {
      mem.set(k, v);
    },
  };
  let useStreamStore: typeof import("../src/store/useStreamStore").useStreamStore;
  let useRecentRoomsStore: typeof import("../src/store/useRecentRoomsStore").useRecentRoomsStore;
  try {
    buildSync({
      stdin: {
        contents: `
          export { useStreamStore } from "./src/store/useStreamStore.ts";
          export { useRecentRoomsStore } from "./src/store/useRecentRoomsStore.ts";
        `,
        resolveDir: REPO_ROOT,
        loader: "ts",
      },
      bundle: true,
      format: "esm",
      platform: "neutral",
      outfile: outFile,
    });
    const mod = (await import(`${pathToFileURL(outFile).href}?t=${Date.now()}`)) as {
      useStreamStore: typeof import("../src/store/useStreamStore").useStreamStore;
      useRecentRoomsStore: typeof import("../src/store/useRecentRoomsStore").useRecentRoomsStore;
    };
    useStreamStore = mod.useStreamStore;
    useRecentRoomsStore = mod.useRecentRoomsStore;
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }

  try {
    const sampleStream = {
      sessionId: "abcdef0123456789abcdef0123456789",
      hostUsername: "HostUser",
      mode: "transcode" as const,
      mediaName: "Inception.2010.mkv",
      durationSecs: 8880,
      segDurationMs: 3000,
      bitrateKbps: 750,
      hasHdr: false,
    };

    useStreamStore.getState().reset();
    useStreamStore.getState().setActiveStream(sampleStream);
    useStreamStore.getState().setRole("viewer");
    useStreamStore.getState().setBufferedAheadMs(4200);
    useStreamStore.getState().setIsBufferingOverlay(true);
    useStreamStore.getState().setAudioOnlyEmergency(true);
    useStreamStore.getState().setHwdecFallbackActive(true);
    useStreamStore.getState().setBigSeekPendingSecs(120);
    useStreamStore.getState().setBitrateKbps(750);

    // leaveViewer resets transient viewer playback state while preserving activeStream so viewer can rejoin
    useStreamStore.getState().leaveViewer();
    const afterLeave = useStreamStore.getState();
    assert.equal(afterLeave.role, "idle");
    assert.deepEqual(afterLeave.activeStream, sampleStream);
    assert.equal(afterLeave.bufferedAheadMs, 0);
    assert.equal(afterLeave.isBufferingOverlay, false);
    assert.equal(afterLeave.audioOnlyEmergency, false);
    assert.equal(afterLeave.hwdecFallbackActive, false);
    assert.equal(afterLeave.bigSeekPendingSecs, null);
    assert.equal(afterLeave.bitrateKbps, 750);

    // reset() still clears activeStream on full room leave / host stop
    useStreamStore.getState().reset();
    assert.equal(useStreamStore.getState().activeStream, null);

    // clearLastFilePath removes stale lastFilePath cleanly
    useRecentRoomsStore.getState().clearAll();
    useRecentRoomsStore.getState().recordJoin({
      roomName: "123456",
      serverHost: "https://sync.epilod.com",
      literalRoom: false,
      hasPassword: false,
      lastFilePath: "D:\\Movies\\OldMovie.mkv",
    });
    const room = useRecentRoomsStore.getState().rooms[0];
    assert.ok(room);
    assert.equal(room.lastFilePath, "D:\\Movies\\OldMovie.mkv");
    useRecentRoomsStore.getState().clearLastFilePath(room.id);
    assert.equal(useRecentRoomsStore.getState().rooms[0]?.lastFilePath, undefined);
    useRecentRoomsStore.getState().clearAll();
  } finally {
    if (prevStorage === undefined) {
      delete (globalThis as unknown as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as unknown as { localStorage: Storage }).localStorage = prevStorage;
    }
  }

  // Source wiring checks for WatchRoom, RoomPanel, StreamPanel, and PartyVoiceStage
  const watchRoom = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/WatchRoom.tsx"),
    "utf8",
  );
  const roomPanel = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/RoomPanel.tsx"),
    "utf8",
  );
  const streamPanel = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/StreamPanel.tsx"),
    "utf8",
  );
  const voiceStage = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/PartyVoiceStage.tsx"),
    "utf8",
  );

  assert.equal(watchRoom.includes("useStreamStore.getState().leaveViewer()"), true);
  assert.equal(
    watchRoom.includes("handleLeaveActiveStreamRef.current?.({ force: true, clearActiveStream: true })"),
    true,
  );
  assert.equal(roomPanel.includes("useStreamStore.getState().leaveViewer()"), true);
  assert.equal(streamPanel.includes("useStreamStore.getState().leaveViewer()"), true);
  assert.equal(watchRoom.includes("resolveRecentRoomAutoRestoreAction"), true);
  assert.equal(voiceStage.includes("showVoiceDockRequest"), true);
  assert.match(voiceStage, /showVoiceDockRequest[\s\S]*?onRequestStream[\s\S]*?ep-glass-stream-soft/);
});

test("StreamModeRail is compact & stroke-free, and viewer quality control requires host approval by default", async () => {
  const globalsCss = fs.readFileSync(
    path.join(REPO_ROOT, "src/styles/globals.css"),
    "utf8",
  );
  const qualityRailSlice = globalsCss.slice(
    globalsCss.indexOf(".ep-stream-quality-rail {"),
    globalsCss.indexOf(".ep-stream-mode-rail {"),
  );
  assert.equal(qualityRailSlice.includes("inset 0 0 0 1px"), false, "StreamQualityRail/lens must not have inset 1px stroke");
  const railSlice = globalsCss.slice(
    globalsCss.indexOf(".ep-stream-mode-rail {"),
    globalsCss.indexOf(".ep-stream-mode-tile[aria-selected="),
  );
  assert.equal(railSlice.includes("inset 0 0 0 1px"), false, "StreamModeRail/lens must not have inset 1px stroke");
  const tileHeightMatch = railSlice.match(/\.ep-stream-mode-tile\s*\{[\s\S]*?height:\s*(\d+)px;/);
  assert.ok(tileHeightMatch && Number(tileHeightMatch[1]) <= 26, "StreamModeRail tiles must stay compact (<= 26px)");

  const streamPanel = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/StreamPanel.tsx"),
    "utf8",
  );
  assert.equal(streamPanel.includes("<StreamQualityRail"), true);
  const watchRoom = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/WatchRoom.tsx"),
    "utf8",
  );
  assert.equal(streamPanel.includes('t("stream.allowViewerQuality")'), true);
  assert.equal(streamPanel.includes("streamSetAllowViewerQuality"), true);
  assert.equal(watchRoom.includes("onStreamQualityRequest"), true);
  assert.equal(watchRoom.includes('"stream:quality-req"'), true);

  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-stream-qperm-"));
  const outFile = path.join(outDir, "bundle.mjs");
  try {
    buildSync({
      stdin: {
        contents: `export { useStreamStore } from "./src/store/useStreamStore.ts";`,
        resolveDir: REPO_ROOT,
        loader: "ts",
      },
      bundle: true,
      format: "esm",
      platform: "neutral",
      outfile: outFile,
    });
    const { useStreamStore } = (await import(`${pathToFileURL(outFile).href}?t=${Date.now()}`)) as {
      useStreamStore: typeof import("../src/store/useStreamStore").useStreamStore;
    };
    assert.equal(useStreamStore.getState().allowViewerQualityControl, false);
    useStreamStore.getState().setAllowViewerQualityControl(true);
    useStreamStore.getState().leaveViewer();
    assert.equal(useStreamStore.getState().allowViewerQualityControl, true);
    useStreamStore.getState().reset();
    assert.equal(useStreamStore.getState().allowViewerQualityControl, true);
    useStreamStore.getState().setAllowViewerQualityControl(false);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});
