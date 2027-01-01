import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

test("Phase 11: mandatory updates stay resilient during active sessions and uphold modal/a11y/RTL craft", () => {
  const app = readRepoFile("src/App.tsx");
  assert.match(app, /import\s*\{[^}]*isUpdateMandatory[^}]*\}\s*from\s*"\.\/lib\/updater"/);
  assert.match(app, /isDownloadingUpdate\s*&&\s*!isUpdateMandatory\(updateStatus\)/);

  const modal = readRepoFile("src/components/ui/MandatoryUpdateModal.tsx");
  assert.match(modal, /useAppStore\.getState\(\)\.incrementOverlayModal\(\)/);
  assert.match(modal, /useAppStore\.getState\(\)\.decrementOverlayModal\(\)/);
  assert.match(modal, /else if \(isPaused\) buttonLabel =/);
  assert.match(modal, /item\.segments\.map\(/);
  assert.match(modal, /role="progressbar"/);
  assert.match(modal, /dir="auto"[^>]*rtl:text-right/);
  assert.equal(modal.includes("violet-"), false, "MandatoryUpdateModal should use semantic accent tokens instead of hardcoded violet-");

  const store = readRepoFile("src/store/useUpdaterStore.ts");
  assert.match(store, /flushUserdataSync/);
  assert.match(store, /totalBytes:\s*current\.status\?\.effectiveSizeBytes\s*\|\|\s*manifest\.sizeBytes/);
  const applyIdx = store.indexOf("applyAndRestart: async");
  const applySlice = store.slice(applyIdx, applyIdx + 900);
  assert.ok(
    applySlice.indexOf("flushUserdataSync()") < applySlice.indexOf("applyAndRestartUpdate()"),
    "applyAndRestart must flush pending userdata sync before restarting",
  );
});
