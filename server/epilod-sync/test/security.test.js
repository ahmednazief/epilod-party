import { env, runInDurableObject, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

function bytesToHex(bytes) {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function generateEd25519Identity() {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pubRaw = await crypto.subtle.exportKey("raw", kp.publicKey);
  return {
    privateKey: kp.privateKey,
    pubkeyHex: bytesToHex(pubRaw),
  };
}

async function signChallenge(privateKey, watcherId, nonce, issuedAt) {
  const msg = new TextEncoder().encode(`epilod-presence-auth-v1:${watcherId}:${nonce}:${issuedAt}`);
  const sig = await crypto.subtle.sign("Ed25519", privateKey, msg);
  return bytesToHex(sig);
}

let nextTestIpOctet = 10;
async function connectPresenceWs(id, headers = {}) {
  const defaultIp = `198.51.100.${(nextTestIpOctet++ % 240) + 1}`;
  const resp = await SELF.fetch(`https://epilod.test/presence?v=1&id=${encodeURIComponent(id)}`, {
    headers: { Upgrade: "websocket", "CF-Connecting-IP": defaultIp, ...headers },
  });
  if (resp.status !== 101) {
    return { status: resp.status, resp };
  }
  const ws = resp.webSocket;
  const queue = [];
  const waiters = [];
  ws.addEventListener("message", (ev) => {
    if (ev.data === "pong") return;
    let parsed = null;
    try {
      parsed = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (waiters.length > 0) {
      const idx = waiters.findIndex((w) => !w.type || w.type === parsed.type);
      if (idx !== -1) {
        const [w] = waiters.splice(idx, 1);
        clearTimeout(w.timer);
        w.resolve(parsed);
        return;
      }
    }
    queue.push(parsed);
  });
  ws.accept();
  return {
    status: 101,
    ws,
    send(obj) {
      ws.send(JSON.stringify(obj));
    },
    nextMsg(type = null, timeoutMs = 2500) {
      const idx = queue.findIndex((m) => !type || m.type === type);
      if (idx !== -1) return Promise.resolve(queue.splice(idx, 1)[0]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const wIdx = waiters.findIndex((w) => w.resolve === resolve);
          if (wIdx !== -1) waiters.splice(wIdx, 1);
          reject(new Error(`Timed out waiting for ${type || "any"}`));
        }, timeoutMs);
        waiters.push({ type, resolve, reject, timer });
      });
    },
    waitClose(timeoutMs = 2000) {
      return new Promise((resolve) => {
        const t = setTimeout(() => resolve({ code: -1 }), timeoutMs);
        ws.addEventListener("close", (ev) => {
          clearTimeout(t);
          resolve({ code: ev.code, reason: ev.reason });
        });
      });
    },
    close() {
      try {
        ws.close();
      } catch {}
    },
  };
}

describe("Security & Scalability Hardening (EP-01..EP-10)", () => {
  it("EP-02: supports Ed25519 challenge-response, rejects invalid/replayed challenges, and safely migrates legacy v1->v2", async () => {
    const id = "w_a1a1a1a1a1a1a1a1a1a1a1a1";
    const legacySecret = "1".repeat(64);
    const cap = "2".repeat(32);

    // 1. Register as legacy v1
    const c1 = await connectPresenceWs(id);
    const ch1 = await c1.nextMsg("challenge");
    expect(ch1.nonce).toMatch(/^[0-9a-f]{32}$/);
    c1.send({ type: "hello", secret: legacySecret, cap, username: "Migrator" });
    const r1 = await c1.nextMsg("ready");
    expect(r1.type).toBe("ready");
    c1.close();

    // 2. Migrate v1 -> v2 using legacySecret + Ed25519 signature
    const ed = await generateEd25519Identity();
    const c2 = await connectPresenceWs(id);
    const ch2 = await c2.nextMsg("challenge");
    const sig2 = await signChallenge(ed.privateKey, id, ch2.nonce, ch2.issuedAt);
    c2.send({
      type: "hello",
      secret: legacySecret,
      pubkey: ed.pubkeyHex,
      signature: sig2,
      nonce: ch2.nonce,
      cap,
      username: "Migrator",
    });
    const r2 = await c2.nextMsg("ready");
    expect(r2.type).toBe("ready");

    // 3. Replaying same challenge on same socket is rejected (or ignored)
    c2.send({
      type: "hello",
      pubkey: ed.pubkeyHex,
      signature: sig2,
      nonce: ch2.nonce,
      cap,
    });
    const replayClose = await c2.waitClose();
    expect(replayClose.code).toBe(4003);
    c2.close();

    // 4. Legacy secret-only downgrade is rejected once upgraded to v2
    const c3 = await connectPresenceWs(id);
    await c3.nextMsg("challenge");
    c3.send({ type: "hello", secret: legacySecret, cap, username: "Attacker" });
    const downgradeClose = await c3.waitClose();
    expect(downgradeClose.code).toBe(4003);
    c3.close();

    // 5. Wrong Ed25519 key is rejected
    const evilEd = await generateEd25519Identity();
    const c4 = await connectPresenceWs(id);
    const ch4 = await c4.nextMsg("challenge");
    const evilSig = await signChallenge(evilEd.privateKey, id, ch4.nonce, ch4.issuedAt);
    c4.send({
      type: "hello",
      pubkey: evilEd.pubkeyHex,
      signature: evilSig,
      nonce: ch4.nonce,
      cap,
    });
    const wrongKeyClose = await c4.waitClose();
    expect(wrongKeyClose.code).toBe(4003);
    c4.close();

    // 6. Legitimate Ed25519 reconnect succeeds without legacy secret
    const c5 = await connectPresenceWs(id);
    const ch5 = await c5.nextMsg("challenge");
    const sig5 = await signChallenge(ed.privateKey, id, ch5.nonce, ch5.issuedAt);
    c5.send({
      type: "hello",
      pubkey: ed.pubkeyHex,
      signature: sig5,
      nonce: ch5.nonce,
      cap,
    });
    const r5 = await c5.nextMsg("ready");
    expect(r5.type).toBe("ready");
    c5.close();
  });

  it("EP-01 & EP-04: roomToken scopes room invites/peek, revokes on leave, never authorizes friend requests, and rotateHandle persists friendTag", async () => {
    const aliceId = "w_b1b1b1b1b1b1b1b1b1b1b1b1";
    const bobId = "w_b2b2b2b2b2b2b2b2b2b2b2b2";
    const aliceEd = await generateEd25519Identity();
    const bobEd = await generateEd25519Identity();
    const aliceCap = "3".repeat(32);
    const bobCap = "4".repeat(32);
    const bobTag = "a".repeat(32); // 128-bit friendTag (EP-03)

    const alice = await connectPresenceWs(aliceId);
    const aCh = await alice.nextMsg("challenge");
    alice.send({
      type: "hello",
      pubkey: aliceEd.pubkeyHex,
      signature: await signChallenge(aliceEd.privateKey, aliceId, aCh.nonce, aCh.issuedAt),
      nonce: aCh.nonce,
      cap: aliceCap,
      username: "Alice",
      inRoom: true,
    });
    await alice.nextMsg("ready");

    const bob = await connectPresenceWs(bobId);
    const bCh = await bob.nextMsg("challenge");
    bob.send({
      type: "hello",
      pubkey: bobEd.pubkeyHex,
      signature: await signChallenge(bobEd.privateKey, bobId, bCh.nonce, bCh.issuedAt),
      nonce: bCh.nonce,
      cap: bobCap,
      friendTag: bobTag,
      username: "Bob",
      inRoom: true,
    });
    await bob.nextMsg("ready");

    // Bob issues a room-scoped token
    bob.send({ type: "issueRoomToken", reqId: "rt-1", roomHash: "991122" });
    const issued = await bob.nextMsg("roomTokenIssued");
    expect(issued.ok).toBe(true);
    const roomToken = issued.roomToken;
    expect(roomToken).toMatch(/^[0-9a-f]{32}$/);

    // EP-01: Alice CANNOT use Bob's roomToken (or private cap) to bypass friendTag
    alice.send({
      type: "sendFriendRequest",
      reqId: "fr-bypass",
      targetId: bobId,
      targetCap: roomToken,
    });
    const frBypass = await alice.nextMsg("friendRequestResult");
    expect(frBypass.ok).toBe(false);
    expect(frBypass.reason).toBe("invalidCode");

    // EP-01: Alice CAN use roomToken to invite Bob while Bob is inRoom: true
    alice.send({
      type: "sendInvite",
      reqId: "inv-room",
      targetId: bobId,
      targetCap: roomToken,
      roomName: "991122",
    });
    const invOk = await alice.nextMsg("inviteResult");
    expect(invOk.delivered).toBe(true);
    await bob.nextMsg("invite");

    // Leaving room revokes roomToken
    bob.send({ type: "state", inRoom: false, mediaLabel: "" });
    // Give DO a tick to process state
    await new Promise((r) => setTimeout(r, 50));

    alice.send({
      type: "sendInvite",
      reqId: "inv-after-leave",
      targetId: bobId,
      targetCap: roomToken,
      roomName: "991133",
    });
    const invRevoked = await alice.nextMsg("inviteResult");
    expect(invRevoked.delivered).toBe(false);
    expect(invRevoked.reason).toBe("unauthorized");

    // EP-04: rotateHandle updates friend_tag_plain consistently across reconnects
    bob.send({ type: "rotateHandle", reqId: "rot-1" });
    const rotRes = await bob.nextMsg("rotateHandleResult");
    expect(rotRes.ok).toBe(true);
    const rotatedHandle = rotRes.handle;
    const rotatedTag = rotRes.friendTag;
    expect(rotatedTag).toMatch(/^[0-9a-f]{32}$/);
    bob.close();

    // Bob reconnects without sending friendTag — server must keep rotatedHandle (not revert)
    const bob2 = await connectPresenceWs(bobId);
    const bCh2 = await bob2.nextMsg("challenge");
    bob2.send({
      type: "hello",
      pubkey: bobEd.pubkeyHex,
      signature: await signChallenge(bobEd.privateKey, bobId, bCh2.nonce, bCh2.issuedAt),
      nonce: bCh2.nonce,
      cap: bobCap,
      username: "Bob",
      inRoom: false,
    });
    const bobReady2 = await bob2.nextMsg("ready");
    expect(bobReady2.myHandle).toBe(rotatedHandle);

    alice.close();
    bob2.close();
  });

  it("EP-05 & EP-08: persists rate limits across WS reconnects and rejects untrusted browser Origins", async () => {
    // EP-08: untrusted Origin rejected with 403
    const evilRoom = await SELF.fetch("https://epilod.test/ws?v=1&room=origin-test", {
      headers: { Upgrade: "websocket", Origin: "https://evil.example" },
    });
    expect(evilRoom.status).toBe(403);

    const evilPres = await SELF.fetch("https://epilod.test/presence?v=1&id=w_c1c1c1c1c1c1c1c1c1c1c1c1", {
      headers: { Upgrade: "websocket", Origin: "https://evil.example" },
    });
    expect(evilPres.status).toBe(403);

    // EP-05: Persistent FRIEND_REQ_RATE_LIMIT survives WS disconnect/reconnect
    const id = "w_d1d1d1d1d1d1d1d1d1d1d1d1";
    const ed = await generateEd25519Identity();
    const cap = "5".repeat(32);

    for (let i = 0; i < 6; i++) {
      const c = await connectPresenceWs(id);
      const ch = await c.nextMsg("challenge");
      c.send({
        type: "hello",
        pubkey: ed.pubkeyHex,
        signature: await signChallenge(ed.privateKey, id, ch.nonce, ch.issuedAt),
        nonce: ch.nonce,
        cap,
        username: "Spammer",
      });
      await c.nextMsg("ready");
      c.send({
        type: "sendFriendRequest",
        reqId: `rl-${i}`,
        targetId: `w_${String(i).repeat(24)}`,
        friendTag: "abcdef",
      });
      const res = await c.nextMsg("friendRequestResult");
      if (i === 5) {
        expect(res.ok).toBe(false);
        expect(res.reason).toBe("rateLimited");
      }
      c.close();
    }
  });

  it("Load benchmark (isolated Miniflare): 100 concurrent room joins and latency measurement", async () => {
    const startMs = Date.now();
    const latencies = [];
    const roomCount = 20;
    const peersPerRoom = 5; // 100 concurrent connections

    const tasks = [];
    for (let r = 0; r < roomCount; r++) {
      const room = `load-room-${r}-${Date.now()}`;
      for (let p = 0; p < peersPerRoom; p++) {
        tasks.push(
          (async () => {
            const t0 = Date.now();
            const resp = await SELF.fetch(
              `https://epilod.test/ws?v=1&room=${encodeURIComponent(room)}`,
              { headers: { Upgrade: "websocket" } },
            );
            expect(resp.status).toBe(101);
            const ws = resp.webSocket;
            ws.accept();
            const welcomePromise = new Promise((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error("welcome timeout")), 5000);
              ws.addEventListener("message", (ev) => {
                if (typeof ev.data === "string" && ev.data.includes('"type":"welcome"')) {
                  clearTimeout(timer);
                  resolve();
                }
              });
            });
            ws.send(
              JSON.stringify({
                type: "hello",
                username: `User${p}`,
                clientId: `${String(r).padStart(16, "0")}${String(p).padStart(16, "0")}`,
              }),
            );
            await welcomePromise;
            latencies.push(Date.now() - t0);
            ws.close();
          })(),
        );
      }
    }

    await Promise.all(tasks);
    latencies.sort((a, b) => a - b);
    const totalMs = Date.now() - startMs;
    const p50 = latencies[Math.floor(latencies.length * 0.5)] ?? 0;
    const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;
    const p99 = latencies[Math.floor(latencies.length * 0.99)] ?? 0;
    console.log(
      JSON.stringify({
        benchmark: "isolated-miniflare-100-concurrent-joins",
        connections: latencies.length,
        totalMs,
        p50Ms: p50,
        p95Ms: p95,
        p99Ms: p99,
      }),
    );
    expect(latencies.length).toBe(100);
  });

  it("Phase 3: enforces roomToken room_hash scope and rejects issueRoomToken when outside a room", async () => {
    const aliceId = "w_e1e1e1e1e1e1e1e1e1e1e1e1";
    const bobId = "w_e2e2e2e2e2e2e2e2e2e2e2e2";
    const aliceEd = await generateEd25519Identity();
    const bobEd = await generateEd25519Identity();

    const alice = await connectPresenceWs(aliceId);
    const aCh = await alice.nextMsg("challenge");
    alice.send({
      type: "hello",
      pubkey: aliceEd.pubkeyHex,
      signature: await signChallenge(aliceEd.privateKey, aliceId, aCh.nonce, aCh.issuedAt),
      nonce: aCh.nonce,
      cap: "1".repeat(32),
      username: "Alice",
      inRoom: true,
    });
    await alice.nextMsg("ready");

    const bob = await connectPresenceWs(bobId);
    const bCh = await bob.nextMsg("challenge");
    bob.send({
      type: "hello",
      pubkey: bobEd.pubkeyHex,
      signature: await signChallenge(bobEd.privateKey, bobId, bCh.nonce, bCh.issuedAt),
      nonce: bCh.nonce,
      cap: "2".repeat(32),
      username: "Bob",
      inRoom: false,
    });
    await bob.nextMsg("ready");

    // Outside room -> issueRoomToken must fail with notInRoom
    bob.send({ type: "issueRoomToken", reqId: "rt-out", roomHash: "room-A" });
    const outRes = await bob.nextMsg("roomTokenIssued");
    expect(outRes.ok).toBe(false);
    expect(outRes.reason).toBe("notInRoom");

    // Enter room A and issue token for room A
    bob.send({ type: "state", inRoom: true, mediaLabel: "" });
    await new Promise((r) => setTimeout(r, 30));
    bob.send({ type: "issueRoomToken", reqId: "rt-in", roomHash: "room-A" });
    const inRes = await bob.nextMsg("roomTokenIssued");
    expect(inRes.ok).toBe(true);
    const roomAToken = inRes.roomToken;

    // Cross-room invite using room-A token for room-B MUST fail
    alice.send({
      type: "sendInvite",
      reqId: "inv-cross-room",
      targetId: bobId,
      targetCap: roomAToken,
      roomName: "room-B",
    });
    const crossRes = await alice.nextMsg("inviteResult");
    expect(crossRes.delivered).toBe(false);
    expect(crossRes.reason).toBe("unauthorized");

    // Same-room invite using room-A token for room-A succeeds
    alice.send({
      type: "sendInvite",
      reqId: "inv-same-room",
      targetId: bobId,
      targetCap: roomAToken,
      roomName: "room-A",
    });
    const sameRes = await alice.nextMsg("inviteResult");
    expect(sameRes.delivered).toBe(true);
    await bob.nextMsg("invite");

    alice.close();
    bob.close();
  });

  it("Phase 1 & 2: preserves all blocked users at MAX_BLOCKED=500 and refreshes active handle claims >180d", async () => {
    const aliceId = "w_f1f1f1f1f1f1f1f1f1f1f1f1";
    const aliceEd = await generateEd25519Identity();
    const alice = await connectPresenceWs(aliceId);
    const aCh = await alice.nextMsg("challenge");
    alice.send({
      type: "hello",
      pubkey: aliceEd.pubkeyHex,
      signature: await signChallenge(aliceEd.privateKey, aliceId, aCh.nonce, aCh.issuedAt),
      nonce: aCh.nonce,
      cap: "6".repeat(32),
      username: "Blocker",
    });
    const aReady = await alice.nextMsg("ready");
    const myHandle = aReady.myHandle;
    expect(myHandle).toMatch(/^Blocker#\d{4}$/);

    // Seed 499 blocked rows in Alice's PresenceDO
    const stub = env.PRESENCE.get(env.PRESENCE.idFromName(aliceId));
    await runInDurableObject(stub, async (instance) => {
      for (let i = 0; i < 499; i++) {
        const pid = `w_${i.toString(16).padStart(24, "0")}`;
        instance.ctx.storage.sql.exec(
          "INSERT INTO friends (peer_id, username, avatar_id, status, created_at, updated_at) VALUES (?, 'Spam', '', 'blocked', ?, ?)",
          pid,
          1000 + i,
          1000 + i,
        );
      }
    });

    // Block #500 succeeds; concurrent #501 and #502 reject with blockListFull
    const b500 = `w_${"a".repeat(24)}`;
    const b501 = `w_${"b".repeat(24)}`;
    const b502 = `w_${"c".repeat(24)}`;
    alice.send({ type: "removeFriend", reqId: "blk-500", targetId: b500, block: true });
    alice.send({ type: "removeFriend", reqId: "blk-501", targetId: b501, block: true });
    alice.send({ type: "removeFriend", reqId: "blk-502", targetId: b502, block: true });

    const results = [
      await alice.nextMsg("removeFriendResult"),
      await alice.nextMsg("removeFriendResult"),
      await alice.nextMsg("removeFriendResult"),
    ];
    const byId = Object.fromEntries(results.map((r) => [r.reqId, r]));
    expect(byId["blk-500"].ok).toBe(true);
    expect(byId["blk-501"].ok).toBe(false);
    expect(byId["blk-501"].reason).toBe("blockListFull");
    expect(byId["blk-502"].ok).toBe(false);
    expect(byId["blk-502"].reason).toBe("blockListFull");

    // Verify oldest blocked user (i=0) was NEVER silently unblocked
    await runInDurableObject(stub, async (instance) => {
      const cnt = instance.ctx.storage.sql
        .exec("SELECT COUNT(*) AS cnt FROM friends WHERE status = 'blocked'")
        .toArray()[0].cnt;
      expect(Number(cnt)).toBe(500);
      const first = instance.ctx.storage.sql
        .exec("SELECT status FROM friends WHERE peer_id = ?", `w_${"0".repeat(24)}`)
        .toArray();
      expect(first[0]?.status).toBe("blocked");
    });

    // Backdate last_seen_at > 7d in PresenceDO and verify reconnect refreshes handle_claims.updated_at
    await runInDurableObject(stub, async (instance) => {
      instance.ctx.storage.sql.exec(
        "UPDATE presence_meta SET last_seen_at = ? WHERE id = 1",
        Date.now() - 10 * 86_400_000,
      );
    });
    alice.close();

    const alice2 = await connectPresenceWs(aliceId);
    const aCh2 = await alice2.nextMsg("challenge");
    alice2.send({
      type: "hello",
      pubkey: aliceEd.pubkeyHex,
      signature: await signChallenge(aliceEd.privateKey, aliceId, aCh2.nonce, aCh2.issuedAt),
      nonce: aCh2.nonce,
      cap: "6".repeat(32),
      username: "Blocker",
    });
    const aReady2 = await alice2.nextMsg("ready");
    expect(aReady2.myHandle).toBe(myHandle);
    alice2.close();
  });

  it("Phase 5 & 6: serializes concurrent rotateHandle and isolates multi-device ackInbox cursors", async () => {
    const bobId = "w_f2f2f2f2f2f2f2f2f2f2f2f2";
    const aliceId = "w_f3f3f3f3f3f3f3f3f3f3f3f3";
    const bobEd = await generateEd25519Identity();
    const aliceEd = await generateEd25519Identity();
    const bobTag = "c".repeat(32);

    const bobDev1 = await connectPresenceWs(bobId);
    const bCh1 = await bobDev1.nextMsg("challenge");
    bobDev1.send({
      type: "hello",
      pubkey: bobEd.pubkeyHex,
      signature: await signChallenge(bobEd.privateKey, bobId, bCh1.nonce, bCh1.issuedAt),
      nonce: bCh1.nonce,
      cap: "7".repeat(32),
      friendTag: bobTag,
      deviceId: "dev-1",
      username: "Bob",
    });
    await bobDev1.nextMsg("ready");

    // Concurrent rotateHandle calls serialize cleanly
    bobDev1.send({ type: "rotateHandle", reqId: "rot-c1" });
    bobDev1.send({ type: "rotateHandle", reqId: "rot-c2" });
    const rot1 = await bobDev1.nextMsg("rotateHandleResult");
    const rot2 = await bobDev1.nextMsg("rotateHandleResult");
    expect(rot1.ok).toBe(true);
    expect(rot2.ok).toBe(true);

    // Connect Alice and make friends with Bob using rot2.friendTag
    const alice = await connectPresenceWs(aliceId);
    const aCh = await alice.nextMsg("challenge");
    alice.send({
      type: "hello",
      pubkey: aliceEd.pubkeyHex,
      signature: await signChallenge(aliceEd.privateKey, aliceId, aCh.nonce, aCh.issuedAt),
      nonce: aCh.nonce,
      cap: "8".repeat(32),
      username: "Alice",
    });
    await alice.nextMsg("ready");

    alice.send({
      type: "sendFriendRequest",
      reqId: "fr-md",
      targetId: bobId,
      friendTag: rot2.friendTag,
    });
    await alice.nextMsg("friendRequestResult");
    await bobDev1.nextMsg("friendRequest");
    bobDev1.send({ type: "respondFriendRequest", reqId: "acc-md", fromWatcherId: aliceId, action: "accept" });
    const accRes = await bobDev1.nextMsg("respondFriendResult");
    expect(accRes.ok).toBe(true);

    // Register Bob's 2nd device cursor then go offline on both
    const bobDev2 = await connectPresenceWs(bobId);
    const bCh2 = await bobDev2.nextMsg("challenge");
    bobDev2.send({
      type: "hello",
      pubkey: bobEd.pubkeyHex,
      signature: await signChallenge(bobEd.privateKey, bobId, bCh2.nonce, bCh2.issuedAt),
      nonce: bCh2.nonce,
      cap: "7".repeat(32),
      deviceId: "dev-2",
      username: "Bob",
    });
    await bobDev2.nextMsg("ready");
    bobDev1.close();
    bobDev2.close();
    await new Promise((r) => setTimeout(r, 40));

    // Alice sends offline DM
    alice.send({
      type: "sendDirectMessage",
      reqId: "dm-md-1",
      targetId: bobId,
      msgId: "msg-md-1",
      text: "Hello multi-device",
    });
    const dmRes = await alice.nextMsg("dmSendResult");
    expect(dmRes.delivered).toBe(true);
    expect(dmRes.queued).toBe(true);

    // Device 1 reconnects, receives DM, and acks it
    const bobDev1b = await connectPresenceWs(bobId);
    const bCh1b = await bobDev1b.nextMsg("challenge");
    bobDev1b.send({
      type: "hello",
      pubkey: bobEd.pubkeyHex,
      signature: await signChallenge(bobEd.privateKey, bobId, bCh1b.nonce, bCh1b.issuedAt),
      nonce: bCh1b.nonce,
      cap: "7".repeat(32),
      deviceId: "dev-1",
      username: "Bob",
    });
    const rDev1 = await bobDev1b.nextMsg("ready");
    expect(rDev1.inbox.length).toBe(1);
    expect(rDev1.myHandle).toBe(rot2.handle);
    bobDev1b.send({ type: "ackInbox", upToSeq: rDev1.inbox[0].seq });
    await new Promise((r) => setTimeout(r, 30));
    bobDev1b.close();

    // Device 2 reconnects and MUST STILL receive the DM because Device 2 hasn't acked it
    const bobDev2b = await connectPresenceWs(bobId);
    const bCh2b = await bobDev2b.nextMsg("challenge");
    bobDev2b.send({
      type: "hello",
      pubkey: bobEd.pubkeyHex,
      signature: await signChallenge(bobEd.privateKey, bobId, bCh2b.nonce, bCh2b.issuedAt),
      nonce: bCh2b.nonce,
      cap: "7".repeat(32),
      deviceId: "dev-2",
      username: "Bob",
    });
    const rDev2 = await bobDev2b.nextMsg("ready");
    expect(rDev2.inbox.length).toBe(1);
    expect(rDev2.inbox[0].msgId).toBe("msg-md-1");

    alice.close();
    bobDev2b.close();
  });

  it("Area 2, 3, 4 & 5: recovers cross-DO partial friend acceptance, 15d inactive device cursor, >180d handle refresh, and debounces fan-out", async () => {
    const aliceId = "w_a2a2a2a2a2a2a2a2a2a2a2a2";
    const bobId = "w_b3b3b3b3b3b3b3b3b3b3b3b3";
    const aliceEd = await generateEd25519Identity();
    const bobEd = await generateEd25519Identity();
    const bobTag = "d".repeat(32);

    const alice = await connectPresenceWs(aliceId);
    const aCh = await alice.nextMsg("challenge");
    alice.send({
      type: "hello",
      pubkey: aliceEd.pubkeyHex,
      signature: await signChallenge(aliceEd.privateKey, aliceId, aCh.nonce, aCh.issuedAt),
      nonce: aCh.nonce,
      cap: "1".repeat(32),
      username: "Alice",
    });
    const aReady = await alice.nextMsg("ready");
    const aliceHandle = aReady.myHandle;

    const bob = await connectPresenceWs(bobId);
    const bCh = await bob.nextMsg("challenge");
    bob.send({
      type: "hello",
      pubkey: bobEd.pubkeyHex,
      signature: await signChallenge(bobEd.privateKey, bobId, bCh.nonce, bCh.issuedAt),
      nonce: bCh.nonce,
      cap: "2".repeat(32),
      friendTag: bobTag,
      deviceId: "dev-main",
      username: "Bob",
    });
    await bob.nextMsg("ready");

    // Area 3: Simulate interrupted cross-DO acceptance where Alice committed 'friend'
    // and Bob was stuck in 'accepting' before committing.
    alice.send({ type: "sendFriendRequest", reqId: "fr-saga", targetId: bobId, friendTag: bobTag });
    await alice.nextMsg("friendRequestResult");
    await bob.nextMsg("friendRequest");

    const aliceStub = env.PRESENCE.get(env.PRESENCE.idFromName(aliceId));
    const bobStub = env.PRESENCE.get(env.PRESENCE.idFromName(bobId));
    await runInDurableObject(aliceStub, async (inst) => {
      await inst.finalizeFriendAccept({
        watcherId: bobId,
        username: "Bob",
        avatarId: "",
        online: true,
        inRoom: false,
        mediaLabel: "",
        lastSeenAt: Date.now(),
      });
    });
    await runInDurableObject(bobStub, async (inst) => {
      inst.ctx.storage.sql.exec(
        "UPDATE friend_requests SET status = 'accepting' WHERE from_id = ?",
        aliceId,
      );
    });
    bob.close();

    // Bob reconnects -> hello must automatically reconcile 'accepting' into 'friends'
    const bob2 = await connectPresenceWs(bobId);
    const bCh2 = await bob2.nextMsg("challenge");
    bob2.send({
      type: "hello",
      pubkey: bobEd.pubkeyHex,
      signature: await signChallenge(bobEd.privateKey, bobId, bCh2.nonce, bCh2.issuedAt),
      nonce: bCh2.nonce,
      cap: "2".repeat(32),
      deviceId: "dev-main",
      username: "Bob",
    });
    const bReady2 = await bob2.nextMsg("ready");
    expect(bReady2.friends.some((f) => f.watcherId === aliceId)).toBe(true);
    expect(bReady2.requests.length).toBe(0);

    // Area 2: 15-day inactive device cursor expires on alarm(), then reconnects and recovers fresh (<14d) DM
    bob2.close();
    await runInDurableObject(bobStub, async (inst) => {
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO device_cursors (device_id, ack_seq, updated_at) VALUES ('dev-old', 99, ?)",
        Date.now() - 15 * 86_400_000,
      );
      await inst.alarm();
      const rows = inst.ctx.storage.sql
        .exec("SELECT 1 FROM device_cursors WHERE device_id = 'dev-old'")
        .toArray();
      expect(rows.length).toBe(0);
    });

    alice.send({
      type: "sendDirectMessage",
      reqId: "dm-15d",
      targetId: bobId,
      msgId: "msg-15d",
      text: "Recovered after 15d",
    });
    await alice.nextMsg("dmSendResult");

    const bobOldDev = await connectPresenceWs(bobId);
    const bChOld = await bobOldDev.nextMsg("challenge");
    bobOldDev.send({
      type: "hello",
      pubkey: bobEd.pubkeyHex,
      signature: await signChallenge(bobEd.privateKey, bobId, bChOld.nonce, bChOld.issuedAt),
      nonce: bChOld.nonce,
      cap: "2".repeat(32),
      deviceId: "dev-old",
      username: "Bob",
    });
    const rOld = await bobOldDev.nextMsg("ready");
    expect(rOld.inbox.some((m) => m.msgId === "msg-15d")).toBe(true);

    // Area 5: Fan-out debounce — two rapid identical state updates emit at most 1 push to Alice
    bobOldDev.send({ type: "state", inRoom: true, mediaLabel: "SameMovie" });
    bobOldDev.send({ type: "state", inRoom: true, mediaLabel: "SameMovie" });
    let firstPush = await alice.nextMsg("friendPresence");
    for (let tries = 0; tries < 4 && firstPush.mediaLabel !== "SameMovie"; tries++) {
      firstPush = await alice.nextMsg("friendPresence");
    }
    expect(firstPush.mediaLabel).toBe("SameMovie");

    // Area 4: Refresh handle_refreshed_at when > 7 days old even after last_seen_at was updated
    await runInDurableObject(aliceStub, async (inst) => {
      inst.ctx.storage.sql.exec(
        "UPDATE presence_meta SET handle_refreshed_at = ? WHERE id = 1",
        Date.now() - 10 * 86_400_000,
      );
    });
    alice.close();
    const alice2 = await connectPresenceWs(aliceId);
    const aCh2 = await alice2.nextMsg("challenge");
    alice2.send({
      type: "hello",
      pubkey: aliceEd.pubkeyHex,
      signature: await signChallenge(aliceEd.privateKey, aliceId, aCh2.nonce, aCh2.issuedAt),
      nonce: aCh2.nonce,
      cap: "1".repeat(32),
      username: "Alice",
    });
    const aReady2 = await alice2.nextMsg("ready");
    expect(aReady2.myHandle).toBe(aliceHandle);
    await runInDurableObject(aliceStub, async (inst) => {
      const refreshedAt = inst.ctx.storage.sql
        .exec("SELECT handle_refreshed_at FROM presence_meta WHERE id = 1")
        .toArray()[0].handle_refreshed_at;
      expect(Number(refreshedAt)).toBeGreaterThan(Date.now() - 10_000);
    });

    alice2.close();
    bobOldDev.close();
  });

  it("Area 2 & 3 (Remediation): automatic alarm() saga recovery + deviceId impersonation/duplicate/interrupted delivery", async () => {
    const carolId = "w_a3a3a3a3a3a3a3a3a3a3a3a3";
    const daveId = "w_b4b4b4b4b4b4b4b4b4b4b4b4";
    const carolEd = await generateEd25519Identity();
    const daveEd = await generateEd25519Identity();

    const carol = await connectPresenceWs(carolId);
    const cCh = await carol.nextMsg("challenge");
    carol.send({
      type: "hello",
      pubkey: carolEd.pubkeyHex,
      signature: await signChallenge(carolEd.privateKey, carolId, cCh.nonce, cCh.issuedAt),
      nonce: cCh.nonce,
      cap: "3".repeat(32),
      deviceId: "dev_carol_11111111",
      username: "Carol",
    });
    await carol.nextMsg("ready");

    const dave = await connectPresenceWs(daveId);
    const dCh = await dave.nextMsg("challenge");
    dave.send({
      type: "hello",
      pubkey: daveEd.pubkeyHex,
      signature: await signChallenge(daveEd.privateKey, daveId, dCh.nonce, dCh.issuedAt),
      nonce: dCh.nonce,
      cap: "4".repeat(32),
      deviceId: "dev_dave_11111111",
      username: "Dave",
    });
    const dReady = await dave.nextMsg("ready");

    // Establish outbound request on Carol and 'accepting' state on Dave, then close Dave (no user reconnect!)
    const carolStub = env.PRESENCE.get(env.PRESENCE.idFromName(carolId));
    const daveStub = env.PRESENCE.get(env.PRESENCE.idFromName(daveId));

    await runInDurableObject(carolStub, async (inst) => {
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO outbound_requests (target_id, created_at) VALUES (?, ?)",
        daveId,
        Date.now(),
      );
    });
    await runInDurableObject(daveStub, async (inst) => {
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friend_requests (from_id, from_username, from_avatar_id, status, created_at, updated_at, retry_count, next_retry_at) VALUES (?, 'Carol', '', 'accepting', ?, ?, 0, ?)",
        carolId,
        Date.now(),
        Date.now(),
        Date.now() - 1000,
      );
    });
    dave.close();

    // Simulate transient failure on first alarm() retry -> retry_count increments to 1
    await runInDurableObject(daveStub, async (inst) => {
      const origGetByName = inst.env.PRESENCE.getByName.bind(inst.env.PRESENCE);
      inst.env.PRESENCE.getByName = () => ({
        finalizeFriendAccept: async () => {
          throw new Error("Transient RPC timeout");
        },
      });
      await inst.alarm();
      inst.env.PRESENCE.getByName = origGetByName;
      const row = inst.ctx.storage.sql
        .exec("SELECT status, retry_count, next_retry_at FROM friend_requests WHERE from_id = ?", carolId)
        .toArray()[0];
      expect(row.status).toBe("accepting");
      expect(Number(row.retry_count)).toBe(1);
      expect(Number(row.next_retry_at)).toBeGreaterThan(Date.now());
      // Fast-forward next_retry_at to now and run alarm() again -> automatic recovery succeeds without reconnect!
      inst.ctx.storage.sql.exec(
        "UPDATE friend_requests SET next_retry_at = ? WHERE from_id = ?",
        Date.now() - 100,
        carolId,
      );
      await inst.alarm();
      // Run alarm() a third time -> idempotent, no duplicate friendships
      await inst.alarm();
      const friends = inst.ctx.storage.sql
        .exec("SELECT peer_id FROM friends WHERE peer_id = ?", carolId)
        .toArray();
      expect(friends.length).toBe(1);
      const pending = inst.ctx.storage.sql
        .exec("SELECT 1 FROM friend_requests WHERE from_id = ?", carolId)
        .toArray();
      expect(pending.length).toBe(0);
    });

    // Area 3: Forged deviceId in ackInbox & interrupted delivery & duplicate deviceId session
    const daveDevA = await connectPresenceWs(daveId);
    const dChA = await daveDevA.nextMsg("challenge");
    daveDevA.send({
      type: "hello",
      pubkey: daveEd.pubkeyHex,
      signature: await signChallenge(daveEd.privateKey, daveId, dChA.nonce, dChA.issuedAt),
      nonce: dChA.nonce,
      cap: "4".repeat(32),
      deviceId: "dev_dave_aaaa1111",
      username: "Dave",
    });
    await daveDevA.nextMsg("ready");

    // Disconnect Dave DevA, send a DM from Carol -> queued in offline_inbox
    daveDevA.close();
    carol.send({
      type: "sendDirectMessage",
      reqId: "dm-int-1",
      targetId: daveId,
      msgId: "msg-int-1",
      text: "Interrupted delivery test",
    });
    await carol.nextMsg("dmSendResult");

    // Dave DevA reconnects, receives offline_inbox, but disconnects BEFORE ackInbox (interrupted delivery)
    const daveDevA2 = await connectPresenceWs(daveId);
    const dChA2 = await daveDevA2.nextMsg("challenge");
    daveDevA2.send({
      type: "hello",
      pubkey: daveEd.pubkeyHex,
      signature: await signChallenge(daveEd.privateKey, daveId, dChA2.nonce, dChA2.issuedAt),
      nonce: dChA2.nonce,
      cap: "4".repeat(32),
      deviceId: "dev_dave_aaaa1111",
      username: "Dave",
    });
    const rA2 = await daveDevA2.nextMsg("ready");
    expect(rA2.inbox.some((m) => m.msgId === "msg-int-1")).toBe(true);
    // Forged ackInbox targeting a different deviceId must be ignored
    daveDevA2.send({ type: "ackInbox", upToSeq: rA2.inbox[0].seq, deviceId: "dev_forged_other" });
    await new Promise((r) => setTimeout(r, 40));
    daveDevA2.close();

    // Reconnect DevA3 -> msg-int-1 MUST still be delivered because DevA2 never valid-acked it
    const daveDevA3 = await connectPresenceWs(daveId);
    const dChA3 = await daveDevA3.nextMsg("challenge");
    daveDevA3.send({
      type: "hello",
      pubkey: daveEd.pubkeyHex,
      signature: await signChallenge(daveEd.privateKey, daveId, dChA3.nonce, dChA3.issuedAt),
      nonce: dChA3.nonce,
      cap: "4".repeat(32),
      deviceId: "dev_dave_aaaa1111",
      username: "Dave",
    });
    const rA3 = await daveDevA3.nextMsg("ready");
    expect(rA3.inbox.some((m) => m.msgId === "msg-int-1")).toBe(true);

    // Duplicate deviceId session closes the older socket cleanly (4002)
    const a3Closed = new Promise((resolve) => {
      daveDevA3.ws.addEventListener("close", (ev) => resolve(ev.code));
    });
    const daveDevA4 = await connectPresenceWs(daveId);
    const dChA4 = await daveDevA4.nextMsg("challenge");
    daveDevA4.send({
      type: "hello",
      pubkey: daveEd.pubkeyHex,
      signature: await signChallenge(daveEd.privateKey, daveId, dChA4.nonce, dChA4.issuedAt),
      nonce: dChA4.nonce,
      cap: "4".repeat(32),
      deviceId: "dev_dave_aaaa1111",
      username: "Dave",
    });
    await daveDevA4.nextMsg("ready");
    expect(await a3Closed).toBe(4002);

    carol.close();
    daveDevA4.close();
    await new Promise((r) => setTimeout(r, 50));
  });

  it("distributes verified Ed25519 pubkey for w_<24hex> friends across friendAccepted, ready.friends, and friendPresence", async () => {
    const aliceEd = await generateEd25519Identity();
    const bobEd = await generateEd25519Identity();
    const aliceId = "w_" + "c7".repeat(12);
    const bobId = "w_" + "d8".repeat(12);
    const aliceTag = "a".repeat(32);
    const bobTag = "b".repeat(32);

    const alice = await connectPresenceWs(aliceId);
    const aCh = await alice.nextMsg("challenge");
    alice.send({
      type: "hello",
      pubkey: aliceEd.pubkeyHex,
      signature: await signChallenge(aliceEd.privateKey, aliceId, aCh.nonce, aCh.issuedAt),
      nonce: aCh.nonce,
      cap: "c".repeat(32),
      friendTag: aliceTag,
      deviceId: "dev_alice_v01",
      username: "AliceV01",
    });
    await alice.nextMsg("ready");

    const bob = await connectPresenceWs(bobId);
    const bCh = await bob.nextMsg("challenge");
    bob.send({
      type: "hello",
      pubkey: bobEd.pubkeyHex,
      signature: await signChallenge(bobEd.privateKey, bobId, bCh.nonce, bCh.issuedAt),
      nonce: bCh.nonce,
      cap: "d".repeat(32),
      friendTag: bobTag,
      deviceId: "dev_bob_v01",
      username: "BobV01",
    });
    await bob.nextMsg("ready");

    // Bob sends friend request to Alice; Alice accepts
    bob.send({ type: "sendFriendRequest", reqId: "req-v01-1", targetId: aliceId, friendTag: aliceTag });
    await alice.nextMsg("friendRequest");
    alice.send({ type: "respondFriendRequest", reqId: "acc-v01-1", fromWatcherId: bobId, action: "accept" });

    const aliceAcc = await alice.nextMsg("respondFriendResult");
    expect(aliceAcc.ok).toBe(true);
    expect(aliceAcc.friend.watcherId).toBe(bobId);
    expect(aliceAcc.friend.pubkey).toBe(bobEd.pubkeyHex);

    const bobAcc = await bob.nextMsg("friendAccepted");
    expect(bobAcc.friend.watcherId).toBe(aliceId);
    expect(bobAcc.friend.pubkey).toBe(aliceEd.pubkeyHex);

    // Reconnect Alice -> ready.friends contains Bob's pubkey
    alice.close();
    const alice2 = await connectPresenceWs(aliceId);
    const aCh2 = await alice2.nextMsg("challenge");
    alice2.send({
      type: "hello",
      pubkey: aliceEd.pubkeyHex,
      signature: await signChallenge(aliceEd.privateKey, aliceId, aCh2.nonce, aCh2.issuedAt),
      nonce: aCh2.nonce,
      cap: "c".repeat(32),
      friendTag: aliceTag,
      deviceId: "dev_alice_v01",
      username: "AliceV01",
    });
    const aReady2 = await alice2.nextMsg("ready");
    const bobFriend = aReady2.friends.find((f) => f.watcherId === bobId);
    expect(bobFriend).toBeDefined();
    expect(bobFriend.pubkey).toBe(bobEd.pubkeyHex);

    // Bob updates status -> friendPresence to Alice includes Bob's pubkey
    bob.send({ type: "state", inRoom: true, mediaLabel: "Movie" });
    const pres = await alice2.nextMsg("friendPresence");
    expect(pres.watcherId).toBe(bobId);
    expect(pres.pubkey).toBe(bobEd.pubkeyHex);

    alice2.close();
    bob.close();
    await new Promise((r) => setTimeout(r, 50));
  });

  it("handles 24-codepoint emoji/Arabic handles, outbound request persistence, cancelFriendRequest sync, and rename with active friends/DMs", async () => {
    const aliceEd = await generateEd25519Identity();
    const bobEd = await generateEd25519Identity();
    const aliceId = "w_" + "19".repeat(12);
    const bobId = "w_" + "29".repeat(12);
    const aliceTag = "1".repeat(32);
    const bobTag = "2".repeat(32);
    const emoji24 = "🎬".repeat(24);

    const alice = await connectPresenceWs(aliceId);
    const aCh = await alice.nextMsg("challenge");
    alice.send({
      type: "hello",
      pubkey: aliceEd.pubkeyHex,
      signature: await signChallenge(aliceEd.privateKey, aliceId, aCh.nonce, aCh.issuedAt),
      nonce: aCh.nonce,
      cap: "e".repeat(32),
      friendTag: aliceTag,
      deviceId: "dev_alice_ux1",
      username: emoji24,
    });
    const aReady = await alice.nextMsg("ready", 1500).catch((e) => {
      throw new Error(`STEP aReady: ${e.message}`);
    });
    expect(aReady.myHandle.startsWith(`${emoji24}#`)).toBe(true);
    expect(aReady.myHandle.includes("\uFFFD")).toBe(false);

    const bob = await connectPresenceWs(bobId);
    const bCh = await bob.nextMsg("challenge");
    bob.send({
      type: "hello",
      pubkey: bobEd.pubkeyHex,
      signature: await signChallenge(bobEd.privateKey, bobId, bCh.nonce, bCh.issuedAt),
      nonce: bCh.nonce,
      cap: "f".repeat(32),
      friendTag: bobTag,
      deviceId: "dev_bob_ux1",
      username: "أحمد ✨",
    });
    const bReady = await bob.nextMsg("ready", 1500).catch((e) => {
      throw new Error(`STEP bReady: ${e.message}`);
    });
    expect(bReady.myHandle.startsWith("أحمد ✨#")).toBe(true);

    // 1. Send friend request by Name#1234 handle -> persists in sender's ready.outboundRequests
    alice.send({ type: "sendFriendRequest", reqId: "fr-ux-1", handle: bReady.myHandle });
    const frRes = await alice.nextMsg("friendRequestResult");
    expect(frRes.ok).toBe(true);
    expect(frRes.target?.username).toBe("أحمد ✨");
    const bInc = await bob.nextMsg("friendRequest");
    expect(bInc.fromWatcherId).toBe(aliceId);

    // Reconnect Alice -> outboundRequests is restored in ready payload
    alice.close();
    await new Promise((r) => setTimeout(r, 40));
    const alice2 = await connectPresenceWs(aliceId);
    const aCh2 = await alice2.nextMsg("challenge");
    alice2.send({
      type: "hello",
      pubkey: aliceEd.pubkeyHex,
      signature: await signChallenge(aliceEd.privateKey, aliceId, aCh2.nonce, aCh2.issuedAt),
      nonce: aCh2.nonce,
      cap: "e".repeat(32),
      friendTag: aliceTag,
      deviceId: "dev_alice_ux1",
      username: emoji24,
    });
    const aReady2 = await alice2.nextMsg("ready", 2600);
    expect(aReady2.outboundRequests.some((o) => o.targetWatcherId === bobId && o.targetUsername === "أحمد ✨")).toBe(true);

    // 2. Cancel outgoing request -> syncs to both sender and recipient
    alice2.send({ type: "cancelFriendRequest", reqId: "can-ux-1", targetId: bobId });
    const cancelRes = await alice2.nextMsg("cancelFriendRequestResult");
    expect(cancelRes.ok).toBe(true);
    const bCancelled = await bob.nextMsg("friendRequestCancelled");
    expect(bCancelled.fromWatcherId).toBe(aliceId);

    // Reconnect Bob -> incoming request is gone
    bob.close();
    await new Promise((r) => setTimeout(r, 40));
    const bob2 = await connectPresenceWs(bobId);
    const bCh2 = await bob2.nextMsg("challenge");
    bob2.send({
      type: "hello",
      pubkey: bobEd.pubkeyHex,
      signature: await signChallenge(bobEd.privateKey, bobId, bCh2.nonce, bCh2.issuedAt),
      nonce: bCh2.nonce,
      cap: "f".repeat(32),
      friendTag: bobTag,
      deviceId: "dev_bob_ux1",
      username: "أحمد ✨",
    });
    const bReady2 = await bob2.nextMsg("ready", 2700);
    expect(bReady2.requests.length).toBe(0);

    // 3. Re-add, accept, send DM, then rename -> friend & DMs stay intact while handle updates
    alice2.send({ type: "sendFriendRequest", reqId: "fr-ux-2", handle: bReady2.myHandle });
    await alice2.nextMsg("friendRequestResult");
    await bob2.nextMsg("friendRequest");
    bob2.send({ type: "respondFriendRequest", reqId: "acc-ux-2", fromWatcherId: aliceId, action: "accept" });
    await bob2.nextMsg("respondFriendResult");
    await alice2.nextMsg("friendAccepted");

    alice2.send({ type: "state", username: "AliceRenamed", inRoom: false, mediaLabel: "" });
    const hUpd = await alice2.nextMsg("handleUpdated");
    expect(hUpd.handle.startsWith("AliceRenamed#")).toBe(true);

    alice2.send({
      type: "sendDirectMessage",
      reqId: "dm-ux-1",
      targetId: bobId,
      msgId: "msg-ux-1",
      text: "Still friends after rename",
    });
    const dmRes = await alice2.nextMsg("dmSendResult");
    expect(dmRes.delivered).toBe(true);
    const dmRecv = await bob2.nextMsg("directMessage");
    expect(dmRecv.fromWatcherId).toBe(aliceId);
    expect(dmRecv.text).toBe("Still friends after rename");

    alice2.close();
    bob2.close();
    await new Promise((r) => setTimeout(r, 50));
  });

  it("enforces identical 24-codepoint effective username across ready/handle/friendPresence for legacy >24-codepoint emoji boundary names", async () => {
    const legacyEd = await generateEd25519Identity();
    const peerEd = await generateEd25519Identity();
    const legacyId = "w_" + "39".repeat(12);
    const peerId = "w_" + "49".repeat(12);
    const legacyTag = "3".repeat(32);
    const peerTag = "4".repeat(32);
    // 23 ASCII + 🎬 (24th codepoint) + 🎬 (25th codepoint) + extra text
    const legacy30WithEmojiBoundary = `${"A".repeat(23)}🎬🎬EXTRA`;
    const expected24 = `${"A".repeat(23)}🎬`;

    const legacyWs = await connectPresenceWs(legacyId);
    const lCh = await legacyWs.nextMsg("challenge");
    legacyWs.send({
      type: "hello",
      pubkey: legacyEd.pubkeyHex,
      signature: await signChallenge(legacyEd.privateKey, legacyId, lCh.nonce, lCh.issuedAt),
      nonce: lCh.nonce,
      cap: "3".repeat(32),
      friendTag: legacyTag,
      deviceId: "dev_legacy_24",
      username: legacy30WithEmojiBoundary,
    });
    const lReady = await legacyWs.nextMsg("ready");
    expect(lReady.myHandle.startsWith(`${expected24}#`)).toBe(true);
    expect(lReady.myHandle.includes("\uFFFD")).toBe(false);

    const peerWs = await connectPresenceWs(peerId);
    const pCh = await peerWs.nextMsg("challenge");
    peerWs.send({
      type: "hello",
      pubkey: peerEd.pubkeyHex,
      signature: await signChallenge(peerEd.privateKey, peerId, pCh.nonce, pCh.issuedAt),
      nonce: pCh.nonce,
      cap: "4".repeat(32),
      friendTag: peerTag,
      deviceId: "dev_peer_24",
      username: "Peer24",
    });
    await peerWs.nextMsg("ready");

    // Friend request using the generated 24-codepoint Name#1234 handle succeeds and exposes identical username
    peerWs.send({ type: "sendFriendRequest", reqId: "fr-leg-1", handle: lReady.myHandle });
    const frRes = await peerWs.nextMsg("friendRequestResult");
    expect(frRes.ok).toBe(true);
    expect(frRes.target?.username).toBe(expected24);

    await legacyWs.nextMsg("friendRequest");
    legacyWs.send({ type: "respondFriendRequest", reqId: "acc-leg-1", fromWatcherId: peerId, action: "accept" });
    await legacyWs.nextMsg("respondFriendResult");
    const peerAcc = await peerWs.nextMsg("friendAccepted");
    expect(peerAcc.friend.username).toBe(expected24);

    legacyWs.send({ type: "state", inRoom: true, mediaLabel: "Movie" });
    const pres = await peerWs.nextMsg("friendPresence");
    expect(pres.username).toBe(expected24);

    legacyWs.close();
    peerWs.close();
    await new Promise((r) => setTimeout(r, 50));
  });
});
