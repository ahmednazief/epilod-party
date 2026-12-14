import { SELF, env } from "cloudflare:test";
import { describe, it, expect } from "vitest";

const WATCHER_A = "w_111111111111111111111111";
const WATCHER_B = "w_222222222222222222222222";
const WATCHER_C = "w_333333333333333333333333";

function bytesToHex(bytes) {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function makeSquadSigner() {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pubkey = bytesToHex(await crypto.subtle.exportKey("raw", kp.publicKey));
  return { kp, pubkey };
}

async function signSquad(kp, action, squadId, watcherId, ts) {
  const msg = new TextEncoder().encode(`epilod-squad-v1:${action}:${squadId}:${watcherId}:${ts}`);
  return bytesToHex(await crypto.subtle.sign("Ed25519", kp.privateKey, msg));
}

describe("SEC-002: SquadDO authorization & anti-hijack", () => {
  it("blocks unauthenticated GET, hijack create, uninvited join, and cross-member spoofing", async () => {
    const squadId = "sq_sec_audit_01";
    const signerA = await makeSquadSigner();
    const signerB = await makeSquadSigner();
    const signerC = await makeSquadSigner();
    const ts = Date.now();

    // 1. Create squad
    const createRes = await SELF.fetch(`https://example.com/squad?id=${squadId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "create",
        name: "Alpha Squad",
        watcherId: WATCHER_A,
        username: "Alice",
        avatarId: "av1",
        pubkey: signerA.pubkey,
        sig: await signSquad(signerA.kp, "create", squadId, WATCHER_A, ts),
        ts,
      }),
    });
    expect(createRes.status).toBe(200);
    const created = await createRes.json();
    expect(created.ok).toBe(true);
    expect(typeof created.memberToken).toBe("string");
    expect(typeof created.inviteCode).toBe("string");

    // 2. Unauthenticated GET must fail (401)
    const unauthGet = await SELF.fetch(`https://example.com/squad?id=${squadId}`);
    expect(unauthGet.status).toBe(401);

    // 3. Attacker cannot overwrite/hijack existing squad via create (409)
    const hijackRes = await SELF.fetch(`https://example.com/squad?id=${squadId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "create",
        name: "Hijacked",
        watcherId: WATCHER_C,
        username: "Eve",
        pubkey: signerC.pubkey,
        sig: await signSquad(signerC.kp, "create", squadId, WATCHER_C, ts),
        ts,
      }),
    });
    expect(hijackRes.status).toBe(409);

    // 4. Attacker cannot join without inviteCode (403)
    const badJoin = await SELF.fetch(`https://example.com/squad?id=${squadId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "join",
        watcherId: WATCHER_C,
        username: "Eve",
        pubkey: signerC.pubkey,
        sig: await signSquad(signerC.kp, "join", squadId, WATCHER_C, ts),
        ts,
      }),
    });
    expect(badJoin.status).toBe(403);

    // 5. Bob joins with valid inviteCode
    const goodJoin = await SELF.fetch(`https://example.com/squad?id=${squadId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "join",
        inviteCode: created.inviteCode,
        watcherId: WATCHER_B,
        username: "Bob",
        pubkey: signerB.pubkey,
        sig: await signSquad(signerB.kp, "join", squadId, WATCHER_B, ts),
        ts,
      }),
    });
    expect(goodJoin.status).toBe(200);
    const joined = await goodJoin.json();
    expect(typeof joined.memberToken).toBe("string");

    // 6. Bob cannot spoof Alice's watcherId to send or kick Alice
    const spoofSend = await SELF.fetch(`https://example.com/squad?id=${squadId}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Squad-Token": joined.memberToken,
      },
      body: JSON.stringify({
        action: "send",
        watcherId: WATCHER_A,
        username: "Alice",
        text: "spoofed",
      }),
    });
    expect(spoofSend.status).toBe(403);

    const spoofLeave = await SELF.fetch(`https://example.com/squad?id=${squadId}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Squad-Token": joined.memberToken,
      },
      body: JSON.stringify({
        action: "leave",
        watcherId: WATCHER_A,
      }),
    });
    expect(spoofLeave.status).toBe(403);

    // 7. Authenticated member can send and GET
    const okSend = await SELF.fetch(`https://example.com/squad?id=${squadId}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Squad-Token": created.memberToken,
      },
      body: JSON.stringify({
        action: "send",
        watcherId: WATCHER_A,
        username: "Alice",
        text: "hello squad",
      }),
    });
    expect(okSend.status).toBe(200);

    const okGet = await SELF.fetch(`https://example.com/squad?id=${squadId}`, {
      headers: { "X-Squad-Token": joined.memberToken },
    });
    expect(okGet.status).toBe(200);
    const data = await okGet.json();
    expect(data.messages.length).toBe(1);
    expect(data.messages[0].text).toBe("hello squad");
  });
});

describe("SEC-003: /oauth/sync & /oauth/unlink require syncToken", () => {
  it("rejects missing or invalid syncToken and accepts valid syncToken", async () => {
    const subject = "discord_user_999";
    const stub = env.PRESENCE.get(env.PRESENCE.idFromName(`oauth:discord:${subject}`));
    const validToken = "a".repeat(64);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(validToken));
    const tokenHash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");

    await stub.oauthSetBinding({
      provider: "discord",
      subject,
      displayHint: "alice#0001",
      watcherId: WATCHER_A,
      syncTokenHash: tokenHash,
      vaultPayload: { v: 1 },
      backupPayload: null,
      updatedAt: Date.now(),
    });

    // Missing token -> 401
    const missingSync = await SELF.fetch("https://example.com/oauth/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "discord",
        subject,
        watcherId: WATCHER_A,
        vaultPayload: { hijacked: true },
      }),
    });
    expect(missingSync.status).toBe(401);

    // Wrong token -> 403
    const wrongUnlink = await SELF.fetch("https://example.com/oauth/unlink", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Epilod-OAuth-Token": "b".repeat(64),
      },
      body: JSON.stringify({
        provider: "discord",
        subject,
        watcherId: WATCHER_A,
      }),
    });
    expect(wrongUnlink.status).toBe(403);

    // Valid token -> 200
    const okSync = await SELF.fetch("https://example.com/oauth/sync", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Epilod-OAuth-Token": validToken,
      },
      body: JSON.stringify({
        provider: "discord",
        subject,
        watcherId: WATCHER_A,
        vaultPayload: { v: 2 },
      }),
    });
    expect(okSync.status).toBe(200);

    const okUnlink = await SELF.fetch("https://example.com/oauth/unlink", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Epilod-OAuth-Token": validToken,
      },
      body: JSON.stringify({
        provider: "discord",
        subject,
        watcherId: WATCHER_A,
      }),
    });
    expect(okUnlink.status).toBe(200);
  });
});
