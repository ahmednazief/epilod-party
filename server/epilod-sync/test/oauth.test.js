import { describe, it, expect } from "vitest";
import { env, SELF } from "cloudflare:test";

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
});
