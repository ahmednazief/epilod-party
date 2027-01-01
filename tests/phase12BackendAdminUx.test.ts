import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

test("Phase 12: Admin UI handles network/401 errors and confirms destructive actions; Worker hardens avatar/ID validation", () => {
  const adminUi = readRepoFile("server/epilod-sync/src/adminUi.js");
  assert.match(adminUi, /Network error — check your connection and try again\./);
  assert.match(adminUi, /res\.status === 401 && path !== "\/admin\/api\/login"/);
  assert.match(adminUi, /broadcastConfirmEnd/);
  assert.match(adminUi, /Confirm End\?/);
  assert.match(adminUi, /bugConfirmDeleteId/);
  assert.match(adminUi, /e\.stopPropagation\(\);/);
  assert.match(adminUi, /Bug report deleted/);

  const worker = readRepoFile("server/epilod-sync/src/index.js");
  assert.match(worker, /"Content-Security-Policy":\s*"sandbox"/);
  assert.match(worker, /Invalid broadcast ID/);
  assert.match(worker, /Invalid IP hash/);
  assert.match(worker, /Invalid bug ID/);
});
