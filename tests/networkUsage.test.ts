import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { transformSync } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8").replace(/\r\n/g, "\n");
}

function loadNetworkUsageHelpers() {
  const src = readRepoFile("src/lib/networkUsage.ts");
  const start = src.indexOf("function safeCount(");
  const end = src.indexOf("\nexport async function fetchSessionNetworkUsage(");
  assert.ok(start >= 0 && end > start, "Could not locate helper block in networkUsage.ts");
  const js = transformSync(src.slice(start, end).replace(/\bexport\s+/g, ""), {
    loader: "ts",
    target: "es2022",
  }).code;
  return new Function(`${js}\nreturn { buildNetworkUsageReport, formatBytes, formatDurationShort };`)();
}

test("buildNetworkUsageReport computes totals, avgKbps, est2hMovieBytes, and usedTurn accurately", () => {
  const { buildNetworkUsageReport, formatBytes, formatDurationShort } = loadNetworkUsageHelpers();

  const report = buildNetworkUsageReport(
    {
      streamTxBytes: 1_000_000,
      streamRxBytes: 249_000_000,
      streamTxPackets: 1000,
      streamRxPackets: 200_000,
      voiceDirectTxBytes: 2_000_000,
      voiceDirectRxBytes: 3_000_000,
      voiceTurnTxBytes: 500_000,
      voiceTurnRxBytes: 500_000,
      elapsedSecs: 1800,
    },
    { role: "viewer", roomPeers: 3, streamMode: "SmartRemux", encoder: "hevc_nvenc", codec: "hevc" },
  );

  assert.equal(report.totalBytes, 256_000_000);
  assert.equal(report.streamBytes, 250_000_000);
  assert.equal(report.voiceDirectBytes, 5_000_000);
  assert.equal(report.voiceTurnBytes, 1_000_000);
  assert.equal(report.usedTurn, true);
  assert.equal(report.avgKbps, Math.round((256_000_000 * 8) / 1800 / 1000));
  assert.equal(report.est2hMovieBytes, Math.round((256_000_000 / 1800) * 7200));
  assert.equal(formatBytes(1024 * 1024 * 1024 * 1.5), "1.50 GB");
  assert.equal(formatBytes(12.5 * 1024 * 1024), "12.5 MB");
  assert.equal(formatDurationShort(4380), "1h 13m");
  assert.equal(formatDurationShort(125), "2m 5s");

  assert.equal(buildNetworkUsageReport(null, { role: "viewer" }), null);
});

test("errorCapture attaches networkUsage context and WatchRoom reports/resets session usage silently", () => {
  const errSrc = readRepoFile("src/lib/errorCapture.ts");
  assert.match(errSrc, /fetchSessionNetworkUsage\(\)/);
  assert.match(errSrc, /baseContext\.networkUsage =/);

  const watchSrc = readRepoFile("src/components/WatchRoom.tsx");
  assert.match(watchSrc, /resetSessionNetworkUsage/);
  assert.match(watchSrc, /reportSessionNetworkUsage/);
});
