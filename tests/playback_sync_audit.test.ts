import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { resetTransientStorePlaybackDefaults } from "../src/lib/playbackResetStore.ts";

test("PB-001: resetTransientStorePlaybackDefaults clears stale speed, loop, aspect, and delays across file switches", () => {
  const state = {
    speed: 1.75,
    looping: true,
    aspectMode: "21:9" as "auto" | "16:9" | "4:3" | "21:9" | "fill",
    audioDelaySecs: 0.45,
    subDelaySecs: -1.25,
    volume: 72,
  };

  resetTransientStorePlaybackDefaults({
    setSpeed: (v) => { state.speed = v; },
    setLooping: (v) => { state.looping = v; },
    setAspectMode: (v) => { state.aspectMode = v; },
    setAudioDelaySecs: (v) => { state.audioDelaySecs = v; },
    setSubDelaySecs: (v) => { state.subDelaySecs = v; },
  });

  assert.equal(state.speed, 1.0);
  assert.equal(state.looping, false);
  assert.equal(state.audioDelaySecs, 0);
  assert.equal(state.subDelaySecs, 0);
  // Global user volume and aspectMode preferences must remain intact across file switches (DEF-039)
  assert.equal(state.aspectMode, "21:9");
  assert.equal(state.volume, 72);

  const watchRoomSrc = fs.readFileSync(
    path.join(process.cwd(), "src", "components", "WatchRoom.tsx"),
    "utf8",
  );
  assert.ok(
    watchRoomSrc.includes("resetTransientStorePlaybackDefaults("),
    "WatchRoom loadVideoPath must invoke resetTransientStorePlaybackDefaults",
  );
});

test("PB-002: SubtitlePanel handleDownloadOnline guards against episode/file switches while downloading", () => {
  const subtitlePanelSrc = fs.readFileSync(
    path.join(process.cwd(), "src", "components", "SubtitlePanel.tsx"),
    "utf8",
  );
  const idx = subtitlePanelSrc.indexOf("await subtitleDownloadOnline(");
  assert.ok(idx > 0, "SubtitlePanel must call subtitleDownloadOnline");
  const after = subtitlePanelSrc.slice(idx, idx + 450);
  assert.ok(
    after.includes("sessionGen !== startGen") && after.includes("selectedFilePath !== startVideoPath"),
    "SubtitlePanel must abort applying downloaded subtitle if sessionGen or selectedFilePath changed",
  );
});
