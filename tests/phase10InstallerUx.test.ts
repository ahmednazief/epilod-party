import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

test("Phase 10: installer guards close requests mid-operation and surfaces process-close failures", () => {
  const libRs = readRepoFile("src-installer/src/lib.rs");
  assert.match(libRs, /tauri::WindowEvent::CloseRequested/);
  assert.match(libRs, /api\.prevent_close\(\)/);
  assert.match(libRs, /state\.cancel_flag\.store\(true,\s*Ordering::SeqCst\)/);

  const chrome = readRepoFile("installer/src/components/WindowChrome.tsx");
  assert.match(chrome, /closeDisabled\?:\s*boolean/);
  assert.match(chrome, /onClose\?:\s*\(\)\s*=>\s*void/);
  assert.match(chrome, /disabled=\{Boolean\(closeDisabled\)\}/);

  const progress = readRepoFile("installer/src/components/ProgressView.tsx");
  assert.match(progress, /isCancelling\?:\s*boolean/);
  assert.match(progress, /role="progressbar"/);
  assert.match(progress, /aria-valuenow=\{pctRounded\}/);
  assert.match(progress, /disabled=\{isCancelling\}/);
  assert.match(progress, /isCancelling \? "Cancelling…" : "Cancel"/);

  const customize = readRepoFile("installer/src/components/CustomizePanel.tsx");
  assert.match(customize, /id="ep-install-dir"[\s\S]*?dir="ltr"/);
  assert.match(customize, /id="ep-install-dir"[\s\S]*?spellCheck=\{false\}/);
  assert.match(customize, /id="ep-install-dir"[\s\S]*?autoComplete="off"/);

  const app = readRepoFile("installer/src/App.tsx");
  assert.match(app, /const \[isCancelling, setIsCancelling\] = useState\(false\)/);
  assert.match(app, /closeDisabled=\{isRunning && isUninstallMode\}/);
  assert.match(app, /isCancelling=\{isCancelling\}/);
  assert.match(app, /Some Epilod Party processes are still running/);
});
