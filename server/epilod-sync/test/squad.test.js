import { describe, it, expect } from "vitest";
import { SELF } from "cloudflare:test";

function bytesToHex(bytes) {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function makeIdentity() {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const pubkey = bytesToHex(pubRaw);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", pubRaw));
  const watcherId = `w_${bytesToHex(digest.slice(0, 12))}`;
  return { kp, pubkey, watcherId };
}

async function signSquad(kp, action, squadId, watcherId, ts) {
  const msg = new TextEncoder().encode(`epilod-squad-v1:${action}:${squadId}:${watcherId}:${ts}`);
  const sig = await crypto.subtle.sign("Ed25519", kp.privateKey, msg);
  return bytesToHex(sig);
}

describe("SquadDO security, CORS & lifecycle (DEF-003, DEF-008, DEF-021)", () => {
  it("OPTIONS /squad allows tauri.localhost with X-Squad-Token and rejects evil origin", async () => {
    const okRes = await SELF.fetch("https://epilod.test/squad", {
      method: "OPTIONS",
      headers: { Origin: "https://tauri.localhost" },
    });
    expect(okRes.status).toBe(204);
    expect(okRes.headers.get("Access-Control-Allow-Origin")).toBe("https://tauri.localhost");
    expect(okRes.headers.get("Access-Control-Allow-Headers") || "").toMatch(/X-Squad-Token/i);

    const badRes = await SELF.fetch("https://epilod.test/squad", {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example.com" },
    });
    expect(badRes.status).toBe(403);
  });

  it("blocks member/owner impersonation via inviteCode and completes create -> join -> send -> leave lifecycle", async () => {
    const owner = await makeIdentity();
    const peer = await makeIdentity();
    const squadId = `sq_test_${Date.now().toString(36)}`;
    const ts = Date.now();

    const badCreate = await SELF.fetch(`https://epilod.test/squad?id=${squadId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://tauri.localhost" },
      body: JSON.stringify({
        action: "create",
        name: "Movie Crew",
        watcherId: owner.watcherId,
        username: "Owner",
        pubkey: owner.pubkey,
        sig: "0".repeat(128),
        ts,
      }),
    });
    expect(badCreate.status).toBe(403);

    const createSig = await signSquad(owner.kp, "create", squadId, owner.watcherId, ts);
    const createRes = await SELF.fetch(`https://epilod.test/squad?id=${squadId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://tauri.localhost" },
      body: JSON.stringify({
        action: "create",
        name: "Movie Crew",
        watcherId: owner.watcherId,
        username: "Owner",
        pubkey: owner.pubkey,
        sig: createSig,
        ts,
      }),
    });
    expect(createRes.status).toBe(200);
    expect(createRes.headers.get("Access-Control-Allow-Origin")).toBe("https://tauri.localhost");
    const created = await createRes.json();
    expect(created.ok).toBe(true);
    expect(typeof created.memberToken).toBe("string");
    expect(typeof created.inviteCode).toBe("string");

    // Attacker with inviteCode CANNOT hijack owner's watcherId (DEF-003)
    const hijackSig = await signSquad(peer.kp, "join", squadId, owner.watcherId, ts);
    const hijackRes = await SELF.fetch(`https://epilod.test/squad?id=${squadId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "join",
        inviteCode: created.inviteCode,
        watcherId: owner.watcherId,
        username: "Attacker",
        pubkey: peer.pubkey,
        sig: hijackSig,
        ts,
      }),
    });
    expect(hijackRes.status).toBe(403);

    // Legitimate peer joins with own watcherId + inviteCode
    const joinSig = await signSquad(peer.kp, "join", squadId, peer.watcherId, ts);
    const joinRes = await SELF.fetch(`https://epilod.test/squad?id=${squadId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "join",
        inviteCode: created.inviteCode,
        watcherId: peer.watcherId,
        username: "Peer",
        pubkey: peer.pubkey,
        sig: joinSig,
        ts,
      }),
    });
    expect(joinRes.status).toBe(200);
    const joined = await joinRes.json();
    expect(joined.ok).toBe(true);

    // Owner's original token still works
    const sendRes = await SELF.fetch(`https://epilod.test/squad?id=${squadId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Squad-Token": created.memberToken },
      body: JSON.stringify({
        action: "send",
        watcherId: owner.watcherId,
        username: "Owner",
        text: "Starting room",
        roomCode: "123456",
      }),
    });
    expect(sendRes.status).toBe(200);

    // Owner leaves -> peer becomes owner
    const leaveOwner = await SELF.fetch(`https://epilod.test/squad?id=${squadId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Squad-Token": created.memberToken },
      body: JSON.stringify({ action: "leave", watcherId: owner.watcherId }),
    });
    expect(leaveOwner.status).toBe(200);

    const getPeer = await SELF.fetch(`https://epilod.test/squad?id=${squadId}`, {
      headers: { "X-Squad-Token": joined.memberToken },
    });
    const stateAfter = await getPeer.json();
    expect(stateAfter.ownerId).toBe(peer.watcherId);
    expect(stateAfter.members.length).toBe(1);

    // Final member leaves -> squad_meta cleaned up, join returns 404
    const leavePeer = await SELF.fetch(`https://epilod.test/squad?id=${squadId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Squad-Token": joined.memberToken },
      body: JSON.stringify({ action: "leave", watcherId: peer.watcherId }),
    });
    expect(leavePeer.status).toBe(200);

    const joinGone = await SELF.fetch(`https://epilod.test/squad?id=${squadId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "join",
        inviteCode: created.inviteCode,
        watcherId: peer.watcherId,
        username: "Peer",
        pubkey: peer.pubkey,
        sig: joinSig,
        ts,
      }),
    });
    expect(joinGone.status).toBe(404);
  });
});
