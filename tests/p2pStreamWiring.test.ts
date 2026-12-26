import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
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
