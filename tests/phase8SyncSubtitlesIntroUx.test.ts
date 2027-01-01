import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function setupMockLocalStorage(): Map<string, string> {
  const backing = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return backing.size;
    },
    clear() {
      backing.clear();
    },
    getItem(k: string) {
      return backing.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(backing.keys())[i] ?? null;
    },
    removeItem(k: string) {
      backing.delete(k);
    },
    setItem(k: string, v: string) {
      backing.set(k, String(v));
    },
  };
  return backing;
}

interface BundledPhase8Modules {
  introActions: typeof import("../src/lib/introActions");
  introStore: typeof import("../src/store/useIntroStore");
  appStore: typeof import("../src/store/useAppStore");
  playerStore: typeof import("../src/store/usePlayerStore");
  syncStore: typeof import("../src/store/useSyncStore");
}

async function loadBundledPhase8Modules(): Promise<BundledPhase8Modules> {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-phase8-test-"));
  try {
    const entryFile = path.join(outDir, "entry.ts");
    const outFile = path.join(outDir, "bundle.mjs");
    fs.writeFileSync(
      entryFile,
      [
        `export * as introActions from ${JSON.stringify(path.join(REPO_ROOT, "src/lib/introActions.ts"))};`,
        `export * as introStore from ${JSON.stringify(path.join(REPO_ROOT, "src/store/useIntroStore.ts"))};`,
        `export * as appStore from ${JSON.stringify(path.join(REPO_ROOT, "src/store/useAppStore.ts"))};`,
        `export * as playerStore from ${JSON.stringify(path.join(REPO_ROOT, "src/store/usePlayerStore.ts"))};`,
        `export * as syncStore from ${JSON.stringify(path.join(REPO_ROOT, "src/store/useSyncStore.ts"))};`,
      ].join("\n"),
      "utf8",
    );
    buildSync({
      entryPoints: [entryFile],
      outfile: outFile,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
    });
    return (await import(pathToFileURL(outFile).href)) as BundledPhase8Modules;
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

test("Phase 8: executeSkipIntro masks controller and host names when hideParticipants is enabled", async () => {
  setupMockLocalStorage();
  const { introActions, appStore, playerStore, syncStore } = await loadBundledPhase8Modules();

  const introSeg = {
    startSecs: 20,
    endSecs: 110,
    skipTargetSecs: 110,
    kind: "intro" as const,
    source: "chapter" as const,
    confidence: "high" as const,
    label: "Skip Intro",
    similarity: null,
    matchedEpisodes: 1,
  };

  playerStore.usePlayerStore.getState().setLoaded(true);
  playerStore.usePlayerStore.getState().setDurationSecs(1420);
  playerStore.usePlayerStore.getState().setPositionSecs(32);
  appStore.useAppStore.getState().setUsername("GuestUser");
  appStore.useAppStore.getState().setHideParticipants(true);
  syncStore.useSyncStore.getState().setAlignMode(false);
  syncStore.useSyncStore.getState().setStatus({
    state: "connected",
    endpoint: "syncplay.pl:8999",
    tls: true,
    username: "GuestUser",
  });
  syncStore.useSyncStore.getState().setParticipants([
    {
      username: "SecretHostName",
      room: "ep-1",
      position: 32,
      fileName: "Ep1.mkv",
      fileDuration: 1420,
      isReady: true,
      isController: true,
      fileMatch: "matched",
    },
    {
      username: "GuestUser",
      room: "ep-1",
      position: 32,
      fileName: "Ep1.mkv",
      fileDuration: 1420,
      isReady: true,
      isController: false,
      fileMatch: "matched",
    },
  ]);

  const blockedMasked = await introActions.executeSkipIntro(introSeg, { seekLocal: async () => undefined });
  assert.equal(blockedMasked, false);
  const maskedText = playerStore.usePlayerStore.getState().feedback?.text ?? "";
  assert.equal(maskedText.includes("SecretHostName"), false, "must mask controller username when hideParticipants is true");

  appStore.useAppStore.getState().setHideParticipants(false);
  const blockedVisible = await introActions.executeSkipIntro(introSeg, { seekLocal: async () => undefined });
  assert.equal(blockedVisible, false);
  const visibleText = playerStore.usePlayerStore.getState().feedback?.text ?? "";
  assert.match(visibleText, /Controlled by SecretHostName/);
});

test("Phase 8: useIntroStore.removeSkipVote removes a single voter case-insensitively and cleans empty keys", async () => {
  setupMockLocalStorage();
  const { introStore } = await loadBundledPhase8Modules();
  const store = introStore.useIntroStore.getState();

  store.clearSkipVotes();
  store.recordSkipVote("intro:2", "Alice");
  store.recordSkipVote("intro:2", "Bob");
  assert.deepEqual(introStore.useIntroStore.getState().skipVotesBySegKey["intro:2"], ["Alice", "Bob"]);

  store.removeSkipVote("intro:2", "  alice ");
  assert.deepEqual(introStore.useIntroStore.getState().skipVotesBySegKey["intro:2"], ["Bob"]);

  store.removeSkipVote("intro:2", "BOB");
  assert.equal("intro:2" in introStore.useIntroStore.getState().skipVotesBySegKey, false);
});

test("Phase 8: SkipIntroOverlay, SubtitlePanel, and subtitles.rs enforce rollback, RTL, and privacy fixes", () => {
  const skipOverlay = readRepoFile("src/components/SkipIntroOverlay.tsx");
  assert.match(skipOverlay, /Math\.max\(1,\s*participantCount,\s*voters\.length\)/);
  assert.match(skipOverlay, /removeSkipVote\(voteKey,\s*effectiveUsername\)/);
  assert.match(skipOverlay, /aria-label=\{\s*canVoteOnly\s*\?\s*pillLabel/);
  assert.doesNotMatch(skipOverlay, /transition-(colors|all|transform)/);

  const subPanel = readRepoFile("src/components/SubtitlePanel.tsx");
  assert.match(subPanel, /setEncodingHint\(prevHint\)/);
  const encIdx = subPanel.indexOf("const handleEncodingChange");
  const encSlice = subPanel.slice(encIdx, encIdx + 750);
  assert.ok(
    encSlice.indexOf("await mpvAddSubtitle(") < encSlice.indexOf("await mpvRemoveSubtitle("),
    "handleEncodingChange must add the new subtitle track before removing the old one",
  );
  assert.equal(subPanel.includes('overflow-x-hidden pr-1 space-y-1'), false);
  assert.match(subPanel, /dir="auto"[^>]*rtl:text-right[^>]*>\s*\{searchResult\.resolvedTitle\}/);
  assert.match(subPanel, /dir="auto"[^>]*rtl:text-right[^>]*>\s*\{item\.releaseName\}/);
  assert.match(subPanel, /dir="auto"[^>]*rtl:text-right[^>]*>\s*\{item\.fileName\}/);

  const rustSubs = readRepoFile("src-tauri/src/subtitles.rs");
  assert.match(rustSubs, /fn format_http_status_error\(/);
  assert.match(rustSubs, /fn should_use_hash_only_search\(/);
  assert.match(rustSubs, /tokio::fs::metadata\(&cached_dest_check\)\s*\.await/);
  assert.match(rustSubs, /if hash_only_mode \{\s*Vec::new\(\)\s*\}/);
});
