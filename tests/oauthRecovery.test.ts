import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

async function loadOAuthRecoveryWithStubs() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "epilod-oauth-test-"));
  const outFile = path.join(tmpDir, "oauthRecovery.mjs");

  const tauriCoreStub = path.join(tmpDir, "tauri-core.js");
  fs.writeFileSync(
    tauriCoreStub,
    `export async function invoke(cmd, args) {
      if (globalThis.__testInvoke) return globalThis.__testInvoke(cmd, args);
      throw new Error("unexpected invoke: " + cmd);
    }`,
  );

  const i18nStub = path.join(tmpDir, "i18n.js");
  fs.writeFileSync(
    i18nStub,
    `export function getLocale() { return "en"; }
     export function t(key) { return String(key); }`,
  );

  const backupStub = path.join(tmpDir, "backup.js");
  fs.writeFileSync(
    backupStub,
    `export function buildBackupEnvelopeJson() { return JSON.stringify({ v: 1 }); }
     export function parseAndValidateBackup() { return { ok: true, envelope: { v: 1 } }; }
     export function applyBackupEnvelope() { return { applied: true }; }`,
  );

  const presenceStub = path.join(tmpDir, "presence.js");
  fs.writeFileSync(
    presenceStub,
    `export function initWatcherIdentity() { return Promise.resolve({ watcherId: "w_0123456789abcdef01234567" }); }
     export function hasPresenceBootstrapCredentials() { return false; }
     export function presenceConfigure() { return Promise.resolve(); }
     export function presenceReconnect() { return Promise.resolve(); }
     export function resetCachedWatcherIdentity() {}
     export function resolvePresenceEndpoint(ep) { return ep; }`,
  );

  await build({
    entryPoints: [path.join(REPO_ROOT, "src/lib/oauthRecovery.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile: outFile,
    plugins: [
      {
        name: "oauth-test-stubs",
        setup(build) {
          build.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: tauriCoreStub }));
          build.onResolve({ filter: /^\.\.\/i18n$/ }, () => ({ path: i18nStub }));
          build.onResolve({ filter: /^\.\/dataBackup$/ }, () => ({ path: backupStub }));
          build.onResolve({ filter: /^\.\/presence$/ }, () => ({ path: presenceStub }));
        },
      },
    ],
  });

  const mod = await import(pathToFileURL(outFile).href);
  return { mod, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

test("oauthRecovery passphrase mode rejects missing/short passphrase without mutating storage or leaking key", async () => {
  const { mod, cleanup } = await loadOAuthRecoveryWithStubs();
  const prevStorage = globalThis.localStorage;
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevFetch = globalThis.fetch;
  const storage = makeMemoryStorage();
  globalThis.localStorage = storage;
  (globalThis as Record<string, unknown>).window = {
    __TAURI_INTERNALS__: {
      invoke: (cmd: string, args: unknown) =>
        (globalThis as Record<string, unknown>).__testInvoke
          ? ((globalThis as Record<string, unknown>).__testInvoke as (c: string, a: unknown) => Promise<unknown>)(cmd, args)
          : Promise.reject(new Error(`unexpected invoke: ${cmd}`)),
    },
  };

  try {
    const pending = {
      provider: "discord" as const,
      subject: "sub-1",
      displayHint: "User1",
      watcherId: "w_0123456789abcdef01234567",
      syncToken: "tok-1",
      encryptedVaultJson: "{\"v\":1}",
      backupPayload: null,
      updatedAt: 1000,
    };

    // Missing / short passphrase rejected safely before any backend invoke
    await assert.rejects(
      () => mod.completePassphraseRestore(pending, "   ", "https://epilod.test", "0.6.4"),
      /at least 6 characters/i,
    );
    await assert.rejects(
      () => mod.completePassphraseRestore(pending, "12345", "https://epilod.test", "0.6.4"),
      /at least 6 characters/i,
    );
    assert.equal(storage.getItem("ep.linkedAccount.v1"), null);

    // Invalid passphrase fails without exposing passphrase in error or writing linked account
    const wrongPass = "super-secret-wrong-passphrase-999";
    (globalThis as Record<string, unknown>).__testInvoke = async (cmd: string) => {
      if (cmd === "presence_decrypt_cloud_vault") {
        throw new Error("Decryption failed");
      }
      throw new Error(`unexpected invoke: ${cmd}`);
    };
    await assert.rejects(
      () => mod.completePassphraseRestore(pending, wrongPass, "https://epilod.test", "0.6.4"),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.ok(!msg.includes(wrongPass), "error must not leak passphrase");
        return true;
      },
    );
    assert.equal(storage.getItem("ep.linkedAccount.v1"), null);

    // syncLinkedAccountBackup with missing passphrase throws OAUTH_NEEDS_PASSPHRASE_CODE
    storage.setItem(
      "ep.linkedAccount.v1",
      JSON.stringify({
        provider: "discord",
        subject: "sub-1",
        displayHint: "User1",
        watcherId: "w_0123456789abcdef01234567",
        syncToken: "tok-1",
        keyMode: "passphrase",
        updatedAt: 1000,
      }),
    );
    await assert.rejects(
      () => mod.syncLinkedAccountBackup("https://epilod.test", "0.6.4", ""),
      (err: unknown) => err instanceof Error && err.message === mod.OAUTH_NEEDS_PASSPHRASE_CODE,
    );

    // syncLinkedAccountBackup in passphrase mode NEVER sends vaultKey; auto mode DOES send vaultKey
    const sentBodies: Array<Record<string, unknown>> = [];
    (globalThis as Record<string, unknown>).__testInvoke = async (cmd: string) => {
      if (cmd === "presence_export_encrypted_cloud_vault") {
        return { watcherId: "w_0123456789abcdef01234567", encryptedVaultJson: "{\"v\":1}" };
      }
      if (cmd === "backup_encrypt_envelope") {
        return "enc-envelope";
      }
      if (cmd === "dpapi_protect_secret" || cmd === "dpapi_unprotect_secret") {
        return "";
      }
      throw new Error(`unexpected invoke: ${cmd}`);
    };
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(JSON.stringify({ ok: true, updatedAt: 2000 }), { status: 200 });
    }) as typeof fetch;

    await mod.syncLinkedAccountBackup("https://epilod.test", "0.6.4", "my-passphrase-123");
    assert.equal(sentBodies.length, 1);
    assert.equal("vaultKey" in sentBodies[0], false, "passphrase mode must never transmit vaultKey");

    const autoKey = "a1".repeat(32);
    storage.setItem(
      "ep.linkedAccount.v1",
      JSON.stringify({
        provider: "discord",
        subject: "sub-1",
        displayHint: "User1",
        watcherId: "w_0123456789abcdef01234567",
        syncToken: "tok-1",
        vaultKey: autoKey,
        keyMode: "auto",
        updatedAt: 1000,
      }),
    );
    await mod.syncLinkedAccountBackup("https://epilod.test", "0.6.4");
    assert.equal(sentBodies.length, 2);
    assert.equal(sentBodies[1].vaultKey, autoKey, "auto mode must transmit vaultKey as designed");
  } finally {
    globalThis.localStorage = prevStorage;
    (globalThis as Record<string, unknown>).window = prevWindow;
    globalThis.fetch = prevFetch;
    delete (globalThis as Record<string, unknown>).__testInvoke;
    cleanup();
  }
});
