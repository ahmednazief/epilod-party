import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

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
  assert.match(chatStreamStrip, /text-bad[\s\S]*?t\("stream\.leaveShort"\)/);
  assert.equal(chatSidebar.includes("AppStreamBroadcastIcon"), true);
  assert.equal(mismatchBanner.includes("onRequestStream"), true);
  assert.match(roomPanel, /text-bad[\s\S]*?t\("stream\.leave"\)/);
  const viewportPlaceholder = fs.readFileSync(
    path.join(REPO_ROOT, "src/components/ViewportPlaceholder.tsx"),
    "utf8",
  );
  assert.equal(lobbyStage.includes("formatReadableMediaName"), true);
  assert.equal(viewportPlaceholder.includes("formatReadableMediaName"), true);
});
