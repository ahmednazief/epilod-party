import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { sanitizeWatcherIdentityForStorage } from "../src/lib/backupIdentitySanitize.ts";
import { runTransactionalRestore } from "../src/lib/backupTransactional.ts";

test("sanitizeWatcherIdentityForStorage strips plaintext secret and encryptedSecret from v1 backups", () => {
  const raw = JSON.stringify({
    watcherId: "w_111111111111111111111111",
    secret: "a".repeat(64),
    encryptedSecret: "dpapi-blob",
    inviteCap: "b".repeat(32),
    friendTag: "c".repeat(32),
  });

  const sanitized = sanitizeWatcherIdentityForStorage(raw);
  assert.ok(sanitized !== null);
  const parsed = JSON.parse(sanitized);
  assert.equal(parsed.watcherId, "w_111111111111111111111111");
  assert.equal(parsed.inviteCap, "b".repeat(32));
  assert.equal(parsed.friendTag, "c".repeat(32));
  assert.equal(parsed.secret, undefined);
  assert.equal(parsed.encryptedSecret, undefined);
  assert.equal(sanitizeWatcherIdentityForStorage("not-json"), null);
});

test("runTransactionalRestore rolls back localStorage and store state if mid-apply fails", () => {
  const mockLocal = new Map<string, string>([
    ["ep.username", "OriginalUser"],
    ["ep.server", "https://orig.example"],
  ]);
  const mockStore = { username: "OriginalUser", rooms: ["room-1"] };

  assert.throws(() => {
    runTransactionalRestore(
      () => ({
        local: new Map(mockLocal),
        store: { username: mockStore.username, rooms: [...mockStore.rooms] },
      }),
      () => {
        mockLocal.set("ep.username", "CorruptedMidApply");
        mockLocal.set("ep.newKey", "should-be-removed");
        mockStore.username = "CorruptedMidApply";
        throw new Error("Simulated QuotaExceededError mid-apply");
      },
      (snap) => {
        mockLocal.clear();
        for (const [k, v] of snap.local.entries()) mockLocal.set(k, v);
        mockStore.username = snap.store.username;
        mockStore.rooms = snap.store.rooms;
      },
    );
  }, /Simulated QuotaExceededError/);

  assert.equal(mockLocal.get("ep.username"), "OriginalUser");
  assert.equal(mockLocal.get("ep.server"), "https://orig.example");
  assert.equal(mockLocal.has("ep.newKey"), false);
  assert.equal(mockStore.username, "OriginalUser");
  assert.deepEqual(mockStore.rooms, ["room-1"]);
});

test("SettingsModal backup export/import dialogs enforce .epilodbackup consistently with Rust storage", () => {
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const settingsSrc = fs.readFileSync(
    path.join(repoRoot, "src/components/SettingsModal.tsx"),
    "utf8",
  );
  const storageSrc = fs.readFileSync(
    path.join(repoRoot, "src-tauri/src/storage.rs"),
    "utf8",
  );

  const exportDialogMatch = settingsSrc.match(
    /title:\s*(?:isAr\s*\?[^:]+:\s*)?"Export Epilod Party Backup"[\s\S]{0,300}filters:\s*\[\s*\{[^}]+\}/,
  );
  assert.ok(exportDialogMatch, "Export saveDialog filter must exist");
  assert.match(exportDialogMatch[0], /extensions:\s*\["epilodbackup"\]/);
  assert.doesNotMatch(exportDialogMatch[0], /"json"/);

  const importDialogMatch = settingsSrc.match(
    /title:\s*(?:isAr\s*\?[^:]+:\s*)?"Restore Epilod Party Backup"[\s\S]{0,300}filters:\s*\[\s*\{[^}]+\}/,
  );
  assert.ok(importDialogMatch, "Import openDialog filter must exist");
  assert.match(importDialogMatch[0], /extensions:\s*\["epilodbackup"\]/);
  assert.doesNotMatch(importDialogMatch[0], /"json"/);

  const browserAcceptMatch = settingsSrc.match(
    /id="ep-restore-backup-file"[\s\S]{0,160}accept="[^"]+"/,
  );
  assert.ok(browserAcceptMatch, "Browser backup input accept must exist");
  assert.match(browserAcceptMatch[0], /accept="\.epilodbackup"/);

  assert.match(storageSrc, /eq_ignore_ascii_case\("epilodbackup"\)/);
});
