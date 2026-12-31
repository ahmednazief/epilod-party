import { describe, it, expect, vi } from "vitest";
import { env, SELF } from "cloudflare:test";
import { sanitizeOAuthVaultKey } from "../src/index.js";

async function sha256(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

describe("OAuth CORS, payload bounds, multi-device tokens & /diag/admin hardening (DEF-004..006, 009, 016)", () => {
  it("OPTIONS /oauth/* allows X-Epilod-OAuth-Token for tauri.localhost and blocks evil origins", async () => {
    const okRes = await SELF.fetch("https://epilod.test/oauth/sync", {
      method: "OPTIONS",
      headers: { Origin: "https://tauri.localhost" },
    });
    expect(okRes.status).toBe(204);
    expect(okRes.headers.get("Access-Control-Allow-Origin")).toBe("https://tauri.localhost");
    expect(okRes.headers.get("Access-Control-Allow-Headers") || "").toMatch(/X-Epilod-OAuth-Token/i);

    const badRes = await SELF.fetch("https://epilod.test/oauth/unlink", {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example.com" },
    });
    expect(badRes.status).toBe(403);
  });

  it("rejects oversized /oauth/sync payloads (413) and unencrypted ed25519_seed_hex (400)", async () => {
    const bigPayload = "x".repeat(1024 * 1024 + 128);
    const bigRes = await SELF.fetch("https://epilod.test/oauth/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Epilod-OAuth-Token": "tok" },
      body: JSON.stringify({
        provider: "discord",
        subject: "sub1",
        watcherId: "w_0123456789abcdef01234567",
        backupPayload: bigPayload,
      }),
    });
    expect(bigRes.status).toBe(413);

    const plainRes = await SELF.fetch("https://epilod.test/oauth/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Epilod-OAuth-Token": "tok" },
      body: JSON.stringify({
        provider: "discord",
        subject: "sub1",
        watcherId: "w_0123456789abcdef01234567",
        vaultPayload: { ed25519_seed_hex: "a".repeat(64) },
      }),
    });
    expect(plainRes.status).toBe(400);
  });

  it("supports multi-device syncTokenHashes in PresenceDO oauthBinding without breaking sibling devices", async () => {
    const wid = "w_11223344556677889900aabb";
    const stub = env.PRESENCE.getByName("oauth:discord:multi-dev-test");
    await stub.oauthSetBinding({
      provider: "discord",
      subject: "multi-dev-test",
      displayHint: "Tester",
      watcherId: wid,
      syncTokenHash: "11".repeat(32),
      syncTokenHashes: {
        devA: { hash: await sha256("token-device-a"), updatedAt: 1000 },
        devB: { hash: await sha256("token-device-b"), updatedAt: 2000 },
      },
      vaultPayload: { encryptedVaultJson: "{}" },
      updatedAt: 2000,
    });

    const syncA = await SELF.fetch("https://epilod.test/oauth/sync", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Epilod-OAuth-Token": "token-device-a",
      },
      body: JSON.stringify({
        provider: "discord",
        subject: "multi-dev-test",
        watcherId: wid,
      }),
    });
    expect(syncA.status).toBe(200);

    const syncB = await SELF.fetch("https://epilod.test/oauth/sync", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Epilod-OAuth-Token": "token-device-b",
      },
      body: JSON.stringify({
        provider: "discord",
        subject: "multi-dev-test",
        watcherId: wid,
      }),
    });
    expect(syncB.status).toBe(200);
  });

  it("/diag/admin/summary omits Access-Control-Allow-Origin", async () => {
    const res = await SELF.fetch("https://epilod.test/diag/admin/summary", {
      headers: { Origin: "https://evil.example.com" },
    });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("preserves and updates auto vaultKey on /oauth/sync while keeping unencrypted rejection intact", async () => {
    const wid = "w_aabbccddeeff001122334455";
    const initialKey = "a1".repeat(32);
    const rotatedKey = "b2".repeat(32);
    const stub = env.PRESENCE.getByName("oauth:discord:vault-key-test");
    await stub.oauthSetBinding({
      provider: "discord",
      subject: "vault-key-test",
      displayHint: "KeyTester",
      watcherId: wid,
      syncTokenHash: await sha256("tok-vault-1"),
      vaultPayload: { encryptedVaultJson: "{}", keyMode: "auto" },
      vaultKey: initialKey,
      updatedAt: 1000,
    });

    // Omitting vaultKey preserves existing key
    const keepRes = await SELF.fetch("https://epilod.test/oauth/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Epilod-OAuth-Token": "tok-vault-1" },
      body: JSON.stringify({
        provider: "discord",
        subject: "vault-key-test",
        watcherId: wid,
      }),
    });
    expect(keepRes.status).toBe(200);
    expect((await stub.oauthGetBinding()).vaultKey).toBe(initialKey);

    // Valid 64-hex vaultKey updates cleanly
    const rotateRes = await SELF.fetch("https://epilod.test/oauth/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Epilod-OAuth-Token": "tok-vault-1" },
      body: JSON.stringify({
        provider: "discord",
        subject: "vault-key-test",
        watcherId: wid,
        vaultKey: rotatedKey,
      }),
    });
    expect(rotateRes.status).toBe(200);
    expect((await stub.oauthGetBinding()).vaultKey).toBe(rotatedKey);

    // Plaintext ed25519_seed_hex is still rejected
    const rejectRes = await SELF.fetch("https://epilod.test/oauth/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Epilod-OAuth-Token": "tok-vault-1" },
      body: JSON.stringify({
        provider: "discord",
        subject: "vault-key-test",
        watcherId: wid,
        vaultPayload: { ed25519_seed_hex: "c".repeat(64) },
      }),
    });
    expect(rejectRes.status).toBe(400);
  });

  it("sanitizeOAuthVaultKey validates length, type, and whitespace strictly", () => {
    const valid = "ab".repeat(32);
    expect(sanitizeOAuthVaultKey(valid)).toBe(valid);
    expect(sanitizeOAuthVaultKey(`  ${valid}  `)).toBe(valid);
    expect(sanitizeOAuthVaultKey(null)).toBeNull();
    expect(sanitizeOAuthVaultKey(undefined)).toBeNull();
    expect(sanitizeOAuthVaultKey(12345)).toBeNull();
    expect(sanitizeOAuthVaultKey("a".repeat(31))).toBeNull();
    expect(sanitizeOAuthVaultKey("a".repeat(129))).toBeNull();
    expect(sanitizeOAuthVaultKey(`${"a".repeat(20)} ${"b".repeat(20)}`)).toBeNull();
  });

  it("blocks unauthorized restore, cross-account access, and invalidates credentials after unlink", async () => {
    const widA = "w_111111111111111111111111";
    const widB = "w_222222222222222222222222";
    const tokenA = "tok-sec-account-a";
    const keyA = "d4".repeat(32);
    const stubA = env.PRESENCE.getByName("oauth:discord:sec-acct-a");
    await stubA.oauthSetBinding({
      provider: "discord",
      subject: "sec-acct-a",
      displayHint: "AcctA",
      watcherId: widA,
      syncTokenHash: await sha256(tokenA),
      vaultPayload: { encryptedVaultJson: "{\"v\":1}", keyMode: "auto" },
      vaultKey: keyA,
      updatedAt: 1000,
    });

    // 1. Unauthorized restore without valid PKCE parameters cannot retrieve vaultKey
    const badRestore = await SELF.fetch("https://epilod.test/oauth/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "discord",
        mode: "restore",
        subject: "sec-acct-a",
        watcherId: widA,
      }),
    });
    expect(badRestore.status).toBe(400);
    const badRestoreBody = await badRestore.json();
    expect(badRestoreBody.vaultKey).toBeUndefined();

    // 2. Cross-account sync & unlink using account B watcherId fails with 403
    const crossSync = await SELF.fetch("https://epilod.test/oauth/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Epilod-OAuth-Token": tokenA },
      body: JSON.stringify({
        provider: "discord",
        subject: "sec-acct-a",
        watcherId: widB,
      }),
    });
    expect(crossSync.status).toBe(403);

    const crossUnlink = await SELF.fetch("https://epilod.test/oauth/unlink", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Epilod-OAuth-Token": tokenA },
      body: JSON.stringify({
        provider: "discord",
        subject: "sec-acct-a",
        watcherId: widB,
      }),
    });
    expect(crossUnlink.status).toBe(403);
    expect((await stubA.oauthGetBinding())?.vaultKey).toBe(keyA);

    // 3. Missing / wrong token rejected safely on sync and unlink
    const noTokSync = await SELF.fetch("https://epilod.test/oauth/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "discord", subject: "sec-acct-a", watcherId: widA }),
    });
    expect(noTokSync.status).toBe(401);

    const wrongTokUnlink = await SELF.fetch("https://epilod.test/oauth/unlink", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Epilod-OAuth-Token": "wrong-token" },
      body: JSON.stringify({ provider: "discord", subject: "sec-acct-a", watcherId: widA }),
    });
    expect(wrongTokUnlink.status).toBe(403);

    // 4. Legitimate unlink clears entire escrowed binding and revokes old syncToken
    const unlinkOk = await SELF.fetch("https://epilod.test/oauth/unlink", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Epilod-OAuth-Token": tokenA },
      body: JSON.stringify({ provider: "discord", subject: "sec-acct-a", watcherId: widA }),
    });
    expect(unlinkOk.status).toBe(200);
    expect(await stubA.oauthGetBinding()).toBeNull();

    // 5. Replayed old syncToken after unlink fails closed (403)
    const replayAfterUnlink = await SELF.fetch("https://epilod.test/oauth/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Epilod-OAuth-Token": tokenA },
      body: JSON.stringify({ provider: "discord", subject: "sec-acct-a", watcherId: widA }),
    });
    expect(replayAfterUnlink.status).toBe(403);
  });

  it("passphrase-mode /oauth/sync never stores a server-side vaultKey", async () => {
    const wid = "w_333333333333333333333333";
    const tok = "tok-passphrase-only";
    const stub = env.PRESENCE.getByName("oauth:discord:pass-only-test");
    await stub.oauthSetBinding({
      provider: "discord",
      subject: "pass-only-test",
      displayHint: "PassUser",
      watcherId: wid,
      syncTokenHash: await sha256(tok),
      vaultPayload: { encryptedVaultJson: "{\"v\":1}", keyMode: "passphrase" },
      vaultKey: null,
      updatedAt: 1000,
    });

    const syncRes = await SELF.fetch("https://epilod.test/oauth/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Epilod-OAuth-Token": tok },
      body: JSON.stringify({
        provider: "discord",
        subject: "pass-only-test",
        watcherId: wid,
        vaultPayload: { encryptedVaultJson: "{\"v\":2}", keyMode: "passphrase" },
      }),
    });
    expect(syncRes.status).toBe(200);
    expect((await stub.oauthGetBinding())?.vaultKey).toBeNull();
  });

  it("completes mocked Discord PKCE mode=restore round-trip and isolates accounts by verified subject", async () => {
    const widA = "w_444444444444444444444444";
    const keyA = "f1".repeat(32);
    const stubA = env.PRESENCE.getByName("oauth:discord:pkce-sub-a");
    await stubA.oauthSetBinding({
      provider: "discord",
      subject: "pkce-sub-a",
      displayHint: "Alice#0001",
      watcherId: widA,
      syncTokenHash: await sha256("old-tok-a"),
      vaultPayload: { encryptedVaultJson: "{\"v\":1}", keyMode: "auto" },
      vaultKey: keyA,
      updatedAt: 1000,
    });

    const prevClientId = env.DISCORD_OAUTH_CLIENT_ID;
    env.DISCORD_OAUTH_CLIENT_ID = "mock-discord-client-id";
    let currentMockSub = "pkce-sub-a";
    const origFetch = globalThis.fetch;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input?.url || "";
      if (url === "https://discord.com/api/oauth2/token") {
        const body = String(init?.body ?? "");
        if (!body.includes("code_verifier=valid-verifier-123")) {
          return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
        }
        return new Response(JSON.stringify({ access_token: "mock-access-token" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "https://discord.com/api/users/@me") {
        return new Response(JSON.stringify({ id: currentMockSub, username: "mockuser" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return origFetch(input, init);
    });

    try {
      // 1. Missing PKCE codeVerifier fails 400 without leaking vaultKey
      const noVerifier = await SELF.fetch("https://epilod.test/oauth/exchange", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "discord",
          mode: "restore",
          code: "auth-code-1",
          redirectUri: "http://127.0.0.1:45678/auth/callback",
        }),
      });
      expect(noVerifier.status).toBe(400);
      expect((await noVerifier.json()).vaultKey).toBeUndefined();

      // 2. Invalid/expired PKCE codeVerifier rejected by provider (401) without leaking vaultKey
      const badVerifier = await SELF.fetch("https://epilod.test/oauth/exchange", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "discord",
          mode: "restore",
          code: "auth-code-1",
          codeVerifier: "wrong-verifier",
          redirectUri: "http://127.0.0.1:45678/auth/callback",
        }),
      });
      expect(badVerifier.status).toBe(401);
      expect((await badVerifier.json()).vaultKey).toBeUndefined();

      // 3. Different verified Discord subject cannot restore account A even if passing widA/subject
      currentMockSub = "pkce-sub-b";
      const wrongSub = await SELF.fetch("https://epilod.test/oauth/exchange", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "discord",
          mode: "restore",
          code: "auth-code-1",
          codeVerifier: "valid-verifier-123",
          redirectUri: "http://127.0.0.1:45678/auth/callback",
          subject: "pkce-sub-a",
          watcherId: widA,
        }),
      });
      expect(wrongSub.status).toBe(404);
      expect((await wrongSub.json()).vaultKey).toBeUndefined();

      // 4. Legitimate PKCE restore for pkce-sub-a returns vaultKey and fresh syncToken
      currentMockSub = "pkce-sub-a";
      const okRestore = await SELF.fetch("https://epilod.test/oauth/exchange", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "discord",
          mode: "restore",
          code: "auth-code-1",
          codeVerifier: "valid-verifier-123",
          redirectUri: "http://127.0.0.1:45678/auth/callback",
        }),
      });
      expect(okRestore.status).toBe(200);
      const okBody = await okRestore.json();
      expect(okBody.ok).toBe(true);
      expect(okBody.restored).toBe(true);
      expect(okBody.watcherId).toBe(widA);
      expect(okBody.vaultKey).toBe(keyA);
      expect(typeof okBody.syncToken).toBe("string");
      expect(okBody.syncToken.length).toBe(64);

      // 5. Unlink clears binding and blocks subsequent restore & token replay
      const unlinkRes = await SELF.fetch("https://epilod.test/oauth/unlink", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Epilod-OAuth-Token": okBody.syncToken },
        body: JSON.stringify({ provider: "discord", subject: "pkce-sub-a", watcherId: widA }),
      });
      expect(unlinkRes.status).toBe(200);

      const postUnlinkRestore = await SELF.fetch("https://epilod.test/oauth/exchange", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "discord",
          mode: "restore",
          code: "auth-code-2",
          codeVerifier: "valid-verifier-123",
          redirectUri: "http://127.0.0.1:45678/auth/callback",
        }),
      });
      expect(postUnlinkRestore.status).toBe(404);
      expect((await postUnlinkRestore.json()).vaultKey).toBeUndefined();
    } finally {
      fetchSpy.mockRestore();
      env.DISCORD_OAUTH_CLIENT_ID = prevClientId;
    }
  });
});
