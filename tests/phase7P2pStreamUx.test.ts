import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readRepo(rel: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
}

test("Phase 7: ChatStreamStrip and StreamPanel mask peer names and use proper Arabic pluralization", () => {
  const strip = readRepo("src/components/ChatStreamStrip.tsx");
  assert.equal(strip.includes("hideParticipants"), true);
  assert.equal(strip.includes("maskPeerDisplayName(activeStream.hostUsername, hideParticipants, isAr)"), true);
  assert.equal(strip.includes("formatPlural("), true);
  assert.equal(strip.includes("٣ دقائق"), false);

  const panel = readRepo("src/components/StreamPanel.tsx");
  assert.equal(
    panel.includes("maskPeerDisplayName(streamSwarmStats.betterHostPeer, hideParticipants, isAr)"),
    true,
  );
});

test("Phase 7: StreamPanel rolls back failed changes and reports stop/leave errors", () => {
  const panel = readRepo("src/components/StreamPanel.tsx");
  assert.equal(panel.includes("setStreamDataMode(prevMode)"), true);
  assert.equal(panel.includes("setQualityPriority(prevPriority)"), true);
  assert.equal(panel.includes("setAudioOnlyEmergency(prevAudioOnly)"), true);
  assert.equal(panel.includes("Could not stop the stream"), true);
  assert.equal(panel.includes("Could not leave the stream"), true);
});

test("Phase 7: StreamLoadingCurtain supports mixed LTR/RTL titles", () => {
  const curtain = readRepo("src/components/StreamLoadingCurtain.tsx");
  assert.equal(curtain.includes('dir="auto"'), true);
  assert.equal(curtain.includes("rtl:text-right"), true);
});

test("Phase 7: streamActions guards single-flight start, post-probe validity, username, and subtitles", () => {
  const src = readRepo("src/lib/streamActions.ts");
  assert.equal(src.includes("let hostStreamActionInFlight = false;"), true);
  assert.equal(src.includes("afterProbe.selectedFilePath !== startFilePath"), true);
  assert.equal(src.includes("resolveEffectiveUsername"), true);
  assert.equal(src.includes("st.activeStream?.sessionId === sessionId"), true);
});

test("Phase 7: WatchRoom P2P join/leave cleanup, forced NAT-blocked abort, and failover guards", () => {
  const watch = readRepo("src/components/WatchRoom.tsx");
  assert.equal(watch.includes("streamJoinAbortRef"), true);
  assert.equal(watch.includes("handleLeaveActiveStreamRef.current?.(true)"), true);
  assert.equal(watch.includes("let viewerJoined = false;"), true);

  const leaveStart = watch.indexOf("const handleLeaveActiveStream =");
  const leaveEnd = watch.indexOf("handleLeaveActiveStreamRef.current =", leaveStart);
  const leaveSlice = watch.slice(leaveStart, leaveEnd);
  assert.equal(leaveSlice.includes("mpvLifecycleActiveRef.current = false"), true);
  assert.equal(leaveSlice.includes("mpvStartedRef.current = false"), true);
  assert.equal(leaveSlice.includes("mpvStartPromiseRef.current = null"), true);
  assert.equal(leaveSlice.includes("resetForNewFile()"), true);

  const failStart = watch.indexOf("onStreamFailoverPromote(");
  const failEnd = watch.indexOf("onStreamNatBlocked(", failStart);
  const failSlice = watch.slice(failStart, failEnd);
  assert.equal(failSlice.includes("resolveEffectiveUsername("), true);
  assert.equal(failSlice.includes('cur.activeStream?.sessionId === sessionId'), true);
  assert.equal(failSlice.includes('pushNote("error", tr("stream.errorStart"))'), true);
});

test("Phase 7: stream_subtitles offloads blocking filesystem calls", () => {
  const rs = readRepo("src-tauri/src/stream_subtitles.rs");
  const fnStart = rs.indexOf("pub async fn extract_embedded_text_subtitles(");
  const fnEnd = rs.indexOf("#[cfg(test)]", fnStart);
  const fnSlice = rs.slice(fnStart, fnEnd > fnStart ? fnEnd : rs.length);
  assert.equal(fnSlice.includes("tokio::task::spawn_blocking"), true);
  assert.equal(fnSlice.includes("tokio::fs::metadata"), true);
  assert.equal(fnSlice.includes("tokio::fs::remove_file"), true);
});
