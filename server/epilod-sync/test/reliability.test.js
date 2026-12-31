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

let nextIpOctet = 20;
async function connectPresenceWs(id) {
  const ip = `198.51.100.${(nextIpOctet++ % 220) + 10}`;
  const resp = await SELF.fetch(`https://epilod.test/presence?v=1&id=${encodeURIComponent(id)}`, {
    headers: { Upgrade: "websocket", "CF-Connecting-IP": ip },
  });
  expect(resp.status).toBe(101);
  const ws = resp.webSocket;
  const queue = [];
  const waiters = [];
  ws.addEventListener("message", (ev) => {
    let data;
    try {
      data = JSON.parse(typeof ev.data === "string" ? ev.data : "");
    } catch {
      return;
    }
    const idx = waiters.findIndex((w) => !w.type || w.type === data.type);
    if (idx !== -1) {
      const w = waiters.splice(idx, 1)[0];
      clearTimeout(w.timer);
      w.resolve(data);
    } else {
      queue.push(data);
    }
  });
  ws.accept();
  return {
    ws,
    send: (obj) => ws.send(JSON.stringify(obj)),
    close: () => ws.close(),
    nextMsg: (type = null, timeoutMs = 10_000) => {
      const idx = queue.findIndex((m) => !type || m.type === type);
      if (idx !== -1) return Promise.resolve(queue.splice(idx, 1)[0]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const wIdx = waiters.findIndex((w) => w.resolve === resolve);
          if (wIdx !== -1) waiters.splice(wIdx, 1);
          reject(new Error(`Timed out waiting for presence ${type || "any"}`));
        }, timeoutMs);
        waiters.push({ type, resolve, reject, timer });
      });
    },
  };
}

async function authPresenceClient(id, ed, deviceId, username, extra = {}) {
  const client = await connectPresenceWs(id);
  const ch = await client.nextMsg("challenge");
  client.send({
    type: "hello",
    pubkey: ed.pubkeyHex,
    signature: await signChallenge(ed.privateKey, id, ch.nonce, ch.issuedAt),
    nonce: ch.nonce,
    cap: "a".repeat(32),
    friendTag: "b".repeat(32),
    deviceId,
    username,
    ...extra,
  });
  const ready = await client.nextMsg("ready");
  return { client, ready };
}

async function connectRoomWs(room, path = "/ws") {
  const ip = `203.0.113.${(nextIpOctet++ % 220) + 10}`;
  const resp = await SELF.fetch(`https://epilod.test${path}?v=1&room=${encodeURIComponent(room)}`, {
    headers: { Upgrade: "websocket", "CF-Connecting-IP": ip },
  });
  if (resp.status !== 101) {
    return { status: resp.status, resp };
  }
  const ws = resp.webSocket;
  const queue = [];
  const waiters = [];
  let closeCode = null;
  ws.addEventListener("close", (ev) => {
    closeCode = ev.code;
  });
  ws.addEventListener("message", (ev) => {
    let data;
    try {
      data = JSON.parse(typeof ev.data === "string" ? ev.data : "");
    } catch {
      return;
    }
    const idx = waiters.findIndex((w) => !w.type || w.type === (data.type || data.t));
    if (idx !== -1) {
      const w = waiters.splice(idx, 1)[0];
      clearTimeout(w.timer);
      w.resolve(data);
    } else {
      queue.push(data);
    }
  });
  ws.accept();
  return {
    status: 101,
    ws,
    send: (obj) => ws.send(JSON.stringify(obj)),
    close: () => ws.close(),
    getCloseCode: () => closeCode,
    drain: () => queue.splice(0, queue.length),
    nextMsg: (type = null, timeoutMs = 10_000) => {
      const idx = queue.findIndex((m) => !type || (m.type || m.t) === type);
      if (idx !== -1) return Promise.resolve(queue.splice(idx, 1)[0]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const wIdx = waiters.findIndex((w) => w.resolve === resolve);
          if (wIdx !== -1) waiters.splice(wIdx, 1);
          reject(new Error(`Timed out waiting for room ${type || "any"}`));
        }, timeoutMs);
        waiters.push({ type, resolve, reject, timer });
      });
    },
  };
}

describe("Worker Presence & RoomDO Network Reliability", () => {
  it("NET-02 & NET-03: handles multi-socket close, subPack hibernation migration, concurrent close, and fast-reconnect subscriber retention", async () => {
    const aliceEd = await generateEd25519Identity();
    const bobEd = await generateEd25519Identity();
    const aliceId = "w_" + "a1".repeat(12);
    const bobId = "w_" + "b2".repeat(12);

    const { client: a1 } = await authPresenceClient(aliceId, aliceEd, "dev_a1", "Alice", { inRoom: true });
    const { client: a2 } = await authPresenceClient(aliceId, aliceEd, "dev_a2", "Alice", { inRoom: false });
    const { client: bob } = await authPresenceClient(bobId, bobEd, "dev_b1", "Bob");

    bob.send({ type: "sendFriendRequest", reqId: "r1", targetId: aliceId, friendTag: "b".repeat(32) });
    await a1.nextMsg("friendRequest");
    a1.send({ type: "respondFriendRequest", reqId: "r2", fromWatcherId: bobId, action: "accept" });
    await a1.nextMsg("respondFriendResult");
    await bob.nextMsg("friendAccepted");

    // Issue a room token on a1
    a1.send({ type: "issueRoomToken", reqId: "rt1", roomHash: "h".repeat(64) });
    const tokRes = await a1.nextMsg("roomTokenIssued");
    expect(tokRes.ok).toBe(true);

    // NET-03: Closing primary authed[0] while a2 remains must migrate subPack and survive hibernation
    a1.close();
    const afterA1Close = await bob.nextMsg("friendPresence");
    expect(afterA1Close.online).toBe(true);
    expect(afterA1Close.inRoom).toBe(false);

    const aliceStub = env.PRESENCE.getByName(aliceId);
    await runInDurableObject(aliceStub, async (instance) => {
      // Room token must have been revoked when last inRoom socket closed
      const valid = await instance.hasValidRoomToken(tokRes.roomToken, null);
      expect(valid).toBe(false);

      // Simulate DO hibernation: wipe in-memory subscriber set and rehydrate from surviving a2's subPack
      instance.subscribersLoaded = false;
      instance.onlineSubscribers.clear();
      instance.ensureSubscribersHydrated();
      expect(instance.onlineSubscribers.has(bobId)).toBe(true);
    });

    // Sequential third socket -> close a2 -> close a3 concurrently
    const { client: a3 } = await authPresenceClient(aliceId, aliceEd, "dev_a3", "Alice");
    a2.close();
    await new Promise((r) => setTimeout(r, 40));
    while (await bob.nextMsg("friendPresence", 50).catch(() => null)) {
      // drain earlier online:true updates before testing concurrent close -> offline
    }

    // Verify a3 still holds subscriber state after hibernation
    await runInDurableObject(aliceStub, (instance) => {
      instance.subscribersLoaded = false;
      instance.onlineSubscribers.clear();
      instance.ensureSubscribersHydrated();
      expect(instance.onlineSubscribers.has(bobId)).toBe(true);
    });

    // Concurrent close of remaining sockets -> offline published cleanly
    const bobSeesOffline = bob.nextMsg("friendPresence");
    await runInDurableObject(aliceStub, async (instance) => {
      const socks = instance.getAuthedSockets().map((s) => s.ws);
      await Promise.all(socks.map((ws) => instance.webSocketClose(ws)));
      expect(instance.getAuthedSockets().length).toBe(0);
    });
    const offMsg = await bobSeesOffline;
    expect(offMsg.online).toBe(false);

    // Fast reconnect while webSocketClose awaits pushStateToOnlineSubscribers must not wipe new subscribers
    const { client: a4 } = await authPresenceClient(aliceId, aliceEd, "dev_a4", "Alice");
    await runInDurableObject(aliceStub, async (instance) => {
      const [sock] = instance.getAuthedSockets();
      const origPush = instance.pushStateToOnlineSubscribers.bind(instance);
      let releasePush;
      const pushStarted = new Promise((r) => (releasePush = r));
      let unblockPush;
      const pushGate = new Promise((r) => (unblockPush = r));
      instance.pushStateToOnlineSubscribers = async (snap, force) => {
        releasePush();
        await pushGate;
        return origPush(snap, force);
      };
      const closeProm = instance.webSocketClose(sock.ws);
      await pushStarted;
      // Simulate fast reconnect populating onlineSubscribers before close finishes
      const fakeNewWs = { serializeAttachment: () => {}, close: () => {} };
      instance.saveAttachment(fakeNewWs, { authed: true, selfId: aliceId, deviceId: "dev_fast" });
      instance.ctx.getWebSockets = () => [fakeNewWs];
      instance.onlineSubscribers.add(bobId);
      unblockPush();
      await closeProm;
      expect(instance.onlineSubscribers.has(bobId)).toBe(true);
    });

    a3.close();
    a4.close();
    bob.close();
  });

  it("NET-04: bounds alarm() backoff when countActiveFriends() >= MAX_FRIENDS without 100ms spin", async () => {
    const id = "w_" + "c4".repeat(12);
    const stub = env.PRESENCE.getByName(id);
    const nowMs = Date.now();

    await runInDurableObject(stub, async (instance) => {
      instance.ensureUserSchema();
      // Seed 61 (> MAX_FRIENDS=60) active friends
      for (let i = 0; i < 61; i++) {
        const fid = `w_${String(i).padStart(24, "0")}`;
        instance.ctx.storage.sql.exec(
          `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at)
           VALUES (?, ?, '', '', 'friend', ?, ?)`,
          fid,
          `Friend${i}`,
          nowMs,
          nowMs,
        );
      }
      const pendingPeer = "w_" + "f5".repeat(12);
      instance.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO friend_requests (from_id, from_username, from_avatar_id, status, retry_count, next_retry_at, created_at, updated_at)
         VALUES (?, 'Pending', '', 'accepting', 0, ?, ?, ?)`,
        pendingPeer,
        nowMs - 1000,
        nowMs - 5000,
        nowMs - 1000,
      );

      await instance.alarm();
      const row = instance.ctx.storage.sql
        .exec("SELECT retry_count, next_retry_at FROM friend_requests WHERE from_id = ?", pendingPeer)
        .toArray()[0];
      expect(Number(row.retry_count)).toBe(1);
      expect(Number(row.next_retry_at)).toBeGreaterThanOrEqual(nowMs + 5000);
      const nextAlarm = await instance.ctx.storage.getAlarm();
      expect(nextAlarm).toBeGreaterThanOrEqual(nowMs + 5000);

      // Expired request past REQUEST_TTL_MS is purged cleanly
      const oldPeer = "w_" + "e6".repeat(12);
      instance.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO friend_requests (from_id, from_username, from_avatar_id, status, retry_count, next_retry_at, created_at, updated_at)
         VALUES (?, 'Old', '', 'accepting', 2, ?, ?, ?)`,
        oldPeer,
        nowMs + 60_000,
        nowMs - 31 * 86_400_000,
        nowMs - 31 * 86_400_000,
      );
      await instance.alarm();
      const gone = instance.ctx.storage.sql
        .exec("SELECT 1 FROM friend_requests WHERE from_id = ?", oldPeer)
        .toArray();
      expect(gone.length).toBe(0);
    });
  });

  it("NET-11: evicted Presence sockets are immediately excluded from live snapshots and room_tokens", async () => {
    const ed = await generateEd25519Identity();
    const id = "w_" + "d7".repeat(12);
    const { client: c1 } = await authPresenceClient(id, ed, "dev_same", "Alice", { inRoom: true });
    c1.send({ type: "issueRoomToken", reqId: "rt-ev", roomHash: "r".repeat(64) });
    const tok = await c1.nextMsg("roomTokenIssued");
    expect(tok.ok).toBe(true);

    const stub = env.PRESENCE.getByName(id);
    await runInDurableObject(stub, async (instance) => {
      const [sock1] = instance.getAuthedSockets();
      expect(instance.buildLiveSnapshot().inRoom).toBe(true);
      instance.evictPresenceSocket(sock1.ws, 4002, "Duplicate device session");
      // Immediately excluded even before close handshake completes
      expect(instance.getAuthedSockets().length).toBe(0);
      expect(instance.buildLiveSnapshot().online).toBe(false);
      expect(instance.buildLiveSnapshot().inRoom).toBe(false);
    });
    c1.close();
  });

  it("NET-12: RoomDO prevents concurrent hello race across sha256Hex and clears helloInFlight on failure", async () => {
    const room = `test-net12-${Math.random().toString(36).slice(2)}`;
    const c1 = await connectRoomWs(room);
    // Two back-to-back hellos on one socket -> only one welcome, no 4009 close, no host overwrite
    c1.send({ type: "hello", username: "Host", claimEmpty: true, hostOnly: true });
    c1.send({ type: "hello", username: "Host", claimEmpty: true, hostOnly: true });

    const w1 = await c1.nextMsg("welcome");
    expect(w1.roomControl.localIsHost).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(c1.getCloseCode()).toBeNull();
    const leftover = c1.drain().filter((m) => m.type === "welcome" || m.type === "error");
    expect(leftover.length).toBe(0);

    // Failed helloInner must clear helloInFlight so a subsequent hello succeeds
    const pwRoom = `test-net12-pw-${Math.random().toString(36).slice(2)}`;
    const g = await connectRoomWs(pwRoom);
    const roomStub = env.ROOMS.get(env.ROOMS.idFromName(pwRoom));
    await runInDurableObject(roomStub, async (instance) => {
      const [ws] = instance.ctx.getWebSockets();
      const att = instance.getAttachment(ws);
      const origInner = instance.handleHelloInner.bind(instance);
      instance.handleHelloInner = async () => {
        throw new Error("transient failure");
      };
      await expect(instance.handleHello(ws, att, { type: "hello", username: "G" })).rejects.toThrow(
        "transient failure",
      );
      expect(instance.getAttachment(ws)?.helloInFlight).toBe(false);
      instance.handleHelloInner = origInner;
    });
    g.send({ type: "hello", username: "G", claimEmpty: true });
    const gw = await g.nextMsg("welcome");
    expect(gw.username).toBe("G");

    c1.close();
    g.close();
  });

  it("NET-13: PresenceDO reaps expired unauthed sockets without disconnecting authed idle users; RoomDO FIFO-evicts /watch at MAX_WATCHERS", async () => {
    // 1. PresenceDO: unauthed expired vs authed idle
    const ed = await generateEd25519Identity();
    const id = "w_" + "e8".repeat(12);
    const { client: authedClient } = await authPresenceClient(id, ed, "dev_idle", "IdleUser");
    const unauthedClient = await connectPresenceWs(id);
    await unauthedClient.nextMsg("challenge");

    let unauthedClosed = false;
    unauthedClient.ws.addEventListener("close", () => {
      unauthedClosed = true;
    });
    let authedClosed = false;
    authedClient.ws.addEventListener("close", () => {
      authedClosed = true;
    });

    const stub = env.PRESENCE.getByName(id);
    await runInDurableObject(stub, async (instance) => {
      for (const ws of instance.ctx.getWebSockets()) {
        const att = instance.getAttachment(ws);
        if (att && !att.authed) {
          att.challengeIssuedAt = Date.now() - 35_000;
          instance.saveAttachment(ws, att);
        }
      }
      await instance.alarm();
      expect(instance.getAuthedSockets().length).toBe(1);
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(unauthedClosed).toBe(true);
    expect(authedClosed).toBe(false);
    authedClient.close();

    // 2. RoomDO /watch FIFO eviction at MAX_WATCHERS (32) without disturbing joined participant
    const room = `test-net13-watch-${Math.random().toString(36).slice(2)}`;
    const host = await connectRoomWs(room);
    host.send({ type: "hello", username: "Host", claimEmpty: true });
    await host.nextMsg("welcome");

    const watchers = [];
    for (let i = 0; i < 32; i++) {
      const w = await connectRoomWs(room, "/watch");
      expect(w.status).toBe(101);
      await w.nextMsg("occupancy");
      watchers.push(w);
    }
    const w33 = await connectRoomWs(room, "/watch");
    expect(w33.status).toBe(101);
    await w33.nextMsg("occupancy");
    await new Promise((r) => setTimeout(r, 40));
    expect(watchers[0].getCloseCode()).toBe(4008);
    expect(host.getCloseCode()).toBeNull();

    for (const w of watchers) {
      try { w.close(); } catch {}
    }
    w33.close();
    host.close();
  });

  it("NET-14: pushFriendPresence enforces lastSeenAt ordering and pushStateToOnlineSubscribers bounds stalled RPCs", async () => {
    const aliceEd = await generateEd25519Identity();
    const bobEd = await generateEd25519Identity();
    const aliceId = "w_" + "f9".repeat(12);
    const bobId = "w_" + "0a".repeat(12);

    const { client: alice } = await authPresenceClient(aliceId, aliceEd, "dev_1", "Alice");
    const { client: bob } = await authPresenceClient(bobId, bobEd, "dev_2", "Bob");

    bob.send({ type: "sendFriendRequest", reqId: "r1", targetId: aliceId, friendTag: "b".repeat(32) });
    await alice.nextMsg("friendRequest");
    alice.send({ type: "respondFriendRequest", reqId: "r2", fromWatcherId: bobId, action: "accept" });
    await alice.nextMsg("respondFriendResult");
    await bob.nextMsg("friendAccepted");

    const aliceStub = env.PRESENCE.getByName(aliceId);
    await runInDurableObject(aliceStub, async (instance) => {
      const tNew = Date.now() + 5000;
      const tOld = tNew - 2000;
      // Newer online=true followed by older online=false -> older is ignored
      await instance.pushFriendPresence({
        watcherId: bobId,
        username: "Bob",
        avatarId: "",
        online: true,
        inRoom: true,
        mediaLabel: "M1",
        lastSeenAt: tNew,
      });
      expect(instance.onlineSubscribers.has(bobId)).toBe(true);

      const staleRes = await instance.pushFriendPresence({
        watcherId: bobId,
        username: "Bob",
        avatarId: "",
        online: false,
        inRoom: false,
        mediaLabel: "",
        lastSeenAt: tOld,
      });
      expect(staleRes.online).toBe(true);
      expect(instance.onlineSubscribers.has(bobId)).toBe(true);

      // Newer offline followed by older online -> older is ignored
      const tNewerOff = tNew + 1000;
      await instance.pushFriendPresence({
        watcherId: bobId,
        username: "Bob",
        avatarId: "",
        online: false,
        inRoom: false,
        mediaLabel: "",
        lastSeenAt: tNewerOff,
      });
      expect(instance.onlineSubscribers.has(bobId)).toBe(false);

      const staleOnline = await instance.pushFriendPresence({
        watcherId: bobId,
        username: "Bob",
        avatarId: "",
        online: true,
        inRoom: false,
        mediaLabel: "",
        lastSeenAt: tNew,
      });
      expect(staleOnline.online).toBe(false);
      expect(instance.onlineSubscribers.has(bobId)).toBe(false);

      // Stalled cross-DO RPC in pushStateToOnlineSubscribers does not hang or drop healthy deliveries
      const stalledPeer = "w_" + "9b".repeat(12);
      const healthyPeer = "w_" + "8c".repeat(12);
      instance.onlineSubscribers.add(stalledPeer);
      instance.onlineSubscribers.add(healthyPeer);
      const origGetByName = instance.env.PRESENCE.getByName.bind(instance.env.PRESENCE);
      const delivered = [];
      instance.env.PRESENCE.getByName = (peerId) => {
        if (peerId === stalledPeer) {
          return { pushFriendPresence: () => new Promise(() => {}) };
        }
        if (peerId === healthyPeer) {
          return {
            pushFriendPresence: async () => {
              delivered.push(peerId);
              return { online: true };
            },
          };
        }
        return origGetByName(peerId);
      };
      const t0 = Date.now();
      await instance.pushStateToOnlineSubscribers(
        { watcherId: aliceId, username: "Alice", online: true, lastSeenAt: Date.now() },
        true,
      );
      expect(Date.now() - t0).toBeLessThan(4000);
      expect(delivered).toEqual([healthyPeer]);
      expect(instance.onlineSubscribers.has(stalledPeer)).toBe(true);
    });

    alice.close();
    bob.close();
  });

  it("NET-04 capacity recovery: reconciles exhausted accepting requests on friend removal while continuously online without exceeding MAX_FRIENDS", async () => {
    const aliceEd = await generateEd25519Identity();
    const aliceId = "w_" + "ab".repeat(12);
    const { client: alice } = await authPresenceClient(aliceId, aliceEd, "dev_cap", "Alice");

    const peer1Ed = await generateEd25519Identity();
    const peer1Id = "w_" + "cd".repeat(12);
    const { client: peer1 } = await authPresenceClient(peer1Id, peer1Ed, "dev_p1", "PeerOne");

    const peer2Ed = await generateEd25519Identity();
    const peer2Id = "w_" + "ef".repeat(12);
    const { client: peer2 } = await authPresenceClient(peer2Id, peer2Ed, "dev_p2", "PeerTwo");

    // Seed outbound requests on peer1 and peer2 so finalizeFriendAccept succeeds cleanly
    peer1.send({ type: "sendFriendRequest", reqId: "r-p1", targetId: aliceId, friendTag: "b".repeat(32) });
    await alice.nextMsg("friendRequest");
    peer2.send({ type: "sendFriendRequest", reqId: "r-p2", targetId: aliceId, friendTag: "b".repeat(32) });
    await alice.nextMsg("friendRequest");

    const aliceStub = env.PRESENCE.getByName(aliceId);
    const nowMs = Date.now();
    const expiredPeer = "w_" + "99".repeat(12);
    const failingPeer = "w_" + "88".repeat(12);

    await runInDurableObject(aliceStub, async (instance) => {
      // Fill Alice to MAX_FRIENDS (60)
      for (let i = 0; i < 60; i++) {
        const fid = `w_${String(i).padStart(24, "0")}`;
        instance.ctx.storage.sql.exec(
          `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at)
           VALUES (?, ?, '', '', 'friend', ?, ?)`,
          fid,
          `Friend${i}`,
          nowMs,
          nowMs,
        );
      }
      // Mark peer1, peer2, and an expired peer as 'accepting' with exhausted retries (retry_count = 8)
      instance.ctx.storage.sql.exec(
        "UPDATE friend_requests SET status = 'accepting', retry_count = 8, next_retry_at = ?, updated_at = ? WHERE from_id = ?",
        nowMs - 1000,
        nowMs - 2000,
        peer1Id,
      );
      instance.ctx.storage.sql.exec(
        "UPDATE friend_requests SET status = 'accepting', retry_count = 8, next_retry_at = ?, updated_at = ? WHERE from_id = ?",
        nowMs - 1000,
        nowMs - 1000,
        peer2Id,
      );
      instance.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO friend_requests (from_id, from_username, from_avatar_id, status, retry_count, next_retry_at, created_at, updated_at)
         VALUES (?, 'Expired', '', 'accepting', 8, ?, ?, ?)`,
        expiredPeer,
        nowMs - 1000,
        nowMs - 31 * 86_400_000,
        nowMs - 31 * 86_400_000,
      );
      expect(instance.countActiveFriends()).toBe(60);
    });

    // 1. Remove one friend via WS while Alice stays continuously online -> peer1 (oldest updated_at) is reconciled and accepted
    alice.send({ type: "removeFriend", reqId: "rem-1", targetId: `w_${"0".padStart(24, "0")}` });
    const remRes = await alice.nextMsg("removeFriendResult");
    expect(remRes.ok).toBe(true);
    const acc1 = await alice.nextMsg("friendAccepted");
    expect(acc1.friend.watcherId).toBe(peer1Id);
    const p1Acc = await peer1.nextMsg("friendAccepted");
    expect(p1Acc.friend.watcherId).toBe(aliceId);

    await runInDurableObject(aliceStub, (instance) => {
      expect(instance.countActiveFriends()).toBe(60);
      // Expired peer was NOT accepted, and peer2 remains pending because capacity is full again
      const remReqs = instance.ctx.storage.sql
        .exec("SELECT from_id, status FROM friend_requests ORDER BY updated_at ASC")
        .toArray();
      expect(remReqs.some((r) => r.from_id === peer2Id && r.status === "accepting")).toBe(true);
      expect(
        instance.ctx.storage.sql
          .exec("SELECT 1 FROM friends WHERE peer_id = ?", expiredPeer)
          .toArray().length,
      ).toBe(0);
    });

    // 2. Concurrent removal + reconciliation cannot duplicate acceptance or exceed MAX_FRIENDS
    await runInDurableObject(aliceStub, async (instance) => {
      // Seed a failingPeer as well (will fail finalizeFriendAccept) to verify failed acceptance doesn't spin or lose row
      instance.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO friend_requests (from_id, from_username, from_avatar_id, status, retry_count, next_retry_at, created_at, updated_at)
         VALUES (?, 'Failing', '', 'accepting', 0, ?, ?, ?)`,
        failingPeer,
        nowMs - 1000,
        nowMs,
        nowMs,
      );
      const origGetByName = instance.env.PRESENCE.getByName.bind(instance.env.PRESENCE);
      instance.env.PRESENCE.getByName = (id) => {
        if (id === failingPeer) {
          return { finalizeFriendAccept: async () => null };
        }
        return origGetByName(id);
      };

      await Promise.all([
        instance.notifyFriendRemoved(`w_${"1".padStart(24, "0")}`),
        instance.triggerCapacityRecoveryReconcile(Date.now()),
        instance.triggerCapacityRecoveryReconcile(Date.now()),
      ]);

      expect(instance.countActiveFriends()).toBe(60);
      expect(
        instance.ctx.storage.sql
          .exec("SELECT 1 FROM friends WHERE peer_id = ? AND status = 'friend'", peer2Id)
          .toArray().length,
      ).toBe(1);
      // failingPeer request is preserved with bounded backoff (no alarm spin)
      const failRow = instance.ctx.storage.sql
        .exec("SELECT retry_count, next_retry_at FROM friend_requests WHERE from_id = ?", failingPeer)
        .toArray()[0];
      expect(Number(failRow.retry_count)).toBeGreaterThanOrEqual(1);
      expect(Number(failRow.next_retry_at)).toBeGreaterThan(Date.now() + 5000);
      const nextAlarm = await instance.ctx.storage.getAlarm();
      expect(nextAlarm).toBeGreaterThan(Date.now() + 5000);
    });

    alice.close();
    peer1.close();
    peer2.close();
  });
});

describe("Batch 3 Presence Sync & Multi-Device", () => {
  it("supports multi-device DM/mutation echo, offline mutations + ackInbox, per-sender inbox cap (15), and session management", async () => {
    const aliceId = `w_${"a3".repeat(12)}`;
    const bobId = `w_${"b3".repeat(12)}`;
    const aliceEd = await generateEd25519Identity();
    const bobEd = await generateEd25519Identity();

    const { client: aliceDev1 } = await authPresenceClient(aliceId, aliceEd, "dev-a1", "Alice");
    const { client: aliceDev2 } = await authPresenceClient(aliceId, aliceEd, "dev-a2", "Alice");
    const { client: bob } = await authPresenceClient(bobId, bobEd, "dev-b1", "Bob");

    // Seed friendship directly in both DOs so we focus on DM + sync flows cleanly
    const aliceStub = env.PRESENCE.getByName(aliceId);
    const bobStub = env.PRESENCE.getByName(bobId);
    const nowMs = Date.now();
    await runInDurableObject(aliceStub, (instance) => {
      instance.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at) VALUES (?, 'Bob', 'omar', ?, 'friend', ?, ?)`,
        bobId,
        bobEd.pubkeyHex,
        nowMs,
        nowMs,
      );
    });
    await runInDurableObject(bobStub, (instance) => {
      instance.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at) VALUES (?, 'Alice', 'leo', ?, 'friend', ?, ?)`,
        aliceId,
        aliceEd.pubkeyHex,
        nowMs,
        nowMs,
      );
    });

    // 1. Multi-device echo for DM + dmEdit + dmDelete when both devices are connected
    aliceDev1.send({
      type: "sendDirectMessage",
      reqId: "dm-echo-1",
      targetId: bobId,
      msgId: "msg-echo-1",
      text: "Hello from dev 1",
    });
    const dmRes = await aliceDev1.nextMsg("dmSendResult");
    expect(dmRes.delivered).toBe(true);
    const bobGot = await bob.nextMsg("directMessage");
    expect(bobGot.text).toBe("Hello from dev 1");
    const dev2Echo = await aliceDev2.nextMsg("selfDirectMessageEcho");
    expect(dev2Echo.targetId).toBe(bobId);
    expect(dev2Echo.msgId).toBe("msg-echo-1");

    aliceDev1.send({
      type: "dmEdit",
      reqId: "edit-1",
      targetId: bobId,
      msgId: "msg-echo-1",
      text: "Edited from dev 1",
    });
    const editRes = await aliceDev1.nextMsg("dmMutationResult");
    expect(editRes.ok).toBe(true);
    const bobEdit = await bob.nextMsg("dmEdit");
    expect(bobEdit.text).toBe("Edited from dev 1");
    const dev2EditEcho = await aliceDev2.nextMsg("selfDmMutationEcho");
    expect(dev2EditEcho.mutationType).toBe("dmEdit");

    // 2. Session listing + revoking other sessions
    aliceDev1.send({ type: "listSessions", reqId: "sess-1" });
    const sessRes = await aliceDev1.nextMsg("listSessionsResult");
    expect(sessRes.ok).toBe(true);
    expect(sessRes.sessions.length).toBe(2);

    aliceDev1.send({ type: "revokeOtherSessions", reqId: "rev-1" });
    const revRes = await aliceDev1.nextMsg("revokeOtherSessionsResult");
    expect(revRes.ok).toBe(true);
    expect(revRes.revokedCount).toBe(1);

    // 3. Offline mutations (dmEdit / dmReaction / dmRead) + per-sender cap (15) + ackInbox cleanup
    bob.close();
    await new Promise((r) => setTimeout(r, 50));

    // Send 17 offline DMs from Alice to Bob (should retain only newest 15 due to MAX_OFFLINE_INBOX_PER_SENDER = 15)
    for (let i = 1; i <= 17; i++) {
      aliceDev1.send({
        type: "sendDirectMessage",
        reqId: `off-${i}`,
        targetId: bobId,
        msgId: `off-msg-${i}`,
        text: `Offline ${i}`,
      });
      const r = await aliceDev1.nextMsg("dmSendResult");
      expect(r.delivered).toBe(true);
      expect(r.queued).toBe(true);
    }

    aliceDev1.send({
      type: "dmEdit",
      reqId: "off-edit-1",
      targetId: bobId,
      msgId: "off-msg-17",
      text: "Offline 17 edited",
    });
    const offEditRes = await aliceDev1.nextMsg("dmMutationResult");
    expect(offEditRes.ok).toBe(true);

    aliceDev1.send({
      type: "dmEdit",
      reqId: "off-edit-2",
      targetId: bobId,
      msgId: "msg-echo-1",
      text: "Delivered msg edited while offline",
    });
    const offEditRes2 = await aliceDev1.nextMsg("dmMutationResult");
    expect(offEditRes2.ok).toBe(true);

    aliceDev1.send({
      type: "dmReaction",
      targetId: bobId,
      msgId: "off-msg-17",
      emoji: "🔥",
      action: "add",
    });

    const { client: bobReconn, ready: bobReady } = await authPresenceClient(
      bobId,
      bobEd,
      "dev-b1",
      "Bob",
    );
    expect(bobReady.inbox.length).toBe(15);
    expect(bobReady.inbox[0].msgId).toBe("off-msg-3");
    expect(bobReady.inbox.find((m) => m.msgId === "off-msg-17")?.text).toBe("Offline 17 edited");
    expect(
      bobReady.mutations.some(
        (m) => m.type === "dmEdit" && m.text === "Delivered msg edited while offline",
      ),
    ).toBe(true);
    expect(bobReady.mutations.some((m) => m.type === "dmReaction" && m.emoji === "🔥")).toBe(true);

    const upToSeq = Math.max(...bobReady.inbox.map((m) => m.seq));
    const upToMutSeq = Math.max(...bobReady.mutations.map((m) => m.seq));
    bobReconn.send({ type: "ackInbox", upToSeq, upToMutSeq });
    await new Promise((r) => setTimeout(r, 50));

    await runInDurableObject(bobStub, (instance) => {
      const remInbox = instance.ctx.storage.sql.exec("SELECT COUNT(*) AS c FROM offline_inbox").one();
      const remMut = instance.ctx.storage.sql.exec("SELECT COUNT(*) AS c FROM offline_mutations").one();
      expect(Number(remInbox.c)).toBe(0);
      expect(Number(remMut.c)).toBe(0);
    });

    aliceDev1.close();
    aliceDev2.close();
    bobReconn.close();
  });
});

describe("Batch 4 Ephemeral DM Media", () => {
  it("relays online media with zero SQLite writes, caps offline media at 3 FIFO, and purges on ackMedia", async () => {
    const aliceId = `w_${"c4".repeat(12)}`;
    const bobId = `w_${"d4".repeat(12)}`;
    const aliceEd = await generateEd25519Identity();
    const bobEd = await generateEd25519Identity();

    const { client: alice } = await authPresenceClient(aliceId, aliceEd, "dev-c1", "Alice");
    const { client: bob } = await authPresenceClient(bobId, bobEd, "dev-d1", "Bob");

    const aliceStub = env.PRESENCE.getByName(aliceId);
    const bobStub = env.PRESENCE.getByName(bobId);
    const nowMs = Date.now();
    await runInDurableObject(aliceStub, (instance) => {
      instance.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at) VALUES (?, 'Bob', 'omar', ?, 'friend', ?, ?)`,
        bobId,
        bobEd.pubkeyHex,
        nowMs,
        nowMs,
      );
    });
    await runInDurableObject(bobStub, (instance) => {
      instance.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at) VALUES (?, 'Alice', 'leo', ?, 'friend', ?, ?)`,
        aliceId,
        aliceEd.pubkeyHex,
        nowMs,
        nowMs,
      );
    });

    // 1. Online peer -> pure WS relay, 0 rows in offline_media
    alice.send({
      type: "sendDirectMedia",
      reqId: "med-live-1",
      targetId: bobId,
      mediaId: "med-1",
      kind: "image",
      mime: "image/webp",
      dataB64: "UklGRg==",
      meta: { width: 100, height: 100, spoiler: true },
    });
    const liveRes = await alice.nextMsg("dmMediaSendResult");
    expect(liveRes.delivered).toBe(true);
    expect(liveRes.online).toBe(true);
    const bobGot = await bob.nextMsg("directMedia");
    expect(bobGot.mediaId).toBe("med-1");
    await runInDurableObject(bobStub, (instance) => {
      const cnt = instance.ctx.storage.sql.exec("SELECT COUNT(*) AS c FROM offline_media").one();
      expect(Number(cnt.c)).toBe(0);
    });

    // 2. Offline peer -> FIFO cap 3, then ackMedia clears immediately
    bob.close();
    await new Promise((r) => setTimeout(r, 50));
    for (let i = 1; i <= 4; i++) {
      alice.send({
        type: "sendDirectMedia",
        reqId: `med-off-${i}`,
        targetId: bobId,
        mediaId: `off-med-${i}`,
        kind: "image",
        mime: "image/webp",
        dataB64: "UklGRg==",
        meta: { width: 50, height: 50 },
      });
      const r = await alice.nextMsg("dmMediaSendResult");
      expect(r.delivered).toBe(true);
      expect(r.queued).toBe(true);
    }

    const { client: bobReconn, ready: bobReady } = await authPresenceClient(
      bobId,
      bobEd,
      "dev-d1",
      "Bob",
    );
    expect(bobReady.offlineMedia.length).toBe(3);
    expect(bobReady.offlineMedia.map((m) => m.mediaId)).toEqual(["off-med-2", "off-med-3", "off-med-4"]);

    bobReconn.send({ type: "ackMedia", mediaIds: ["off-med-2", "off-med-3", "off-med-4"] });
    await new Promise((r) => setTimeout(r, 50));
    await runInDurableObject(bobStub, (instance) => {
      const cnt = instance.ctx.storage.sql.exec("SELECT COUNT(*) AS c FROM offline_media").one();
      expect(Number(cnt.c)).toBe(0);
    });

    alice.close();
    bobReconn.close();
  });
});

describe("Batch 6 Watch Squads", () => {
  async function signSquadPayload(ed, action, squadId, watcherId) {
    const ts = Date.now();
    const msg = new TextEncoder().encode(`epilod-squad-v1:${action}:${squadId}:${watcherId}:${ts}`);
    const sig = bytesToHex(await crypto.subtle.sign("Ed25519", ed.privateKey, msg));
    return { pubkey: ed.pubkeyHex, sig, ts };
  }

  it("enforces SquadDO 6-member & 40-msg ring-buffer caps", async () => {
    const aliceId = `w_${"e6".repeat(12)}`;
    const aliceEd = await generateEd25519Identity();

    // SquadDO: create, join 6 members, 7th fails, 42 messages keep newest 40
    const squadId = `sq_test_${Date.now().toString(36)}`;
    const aliceAuth = await signSquadPayload(aliceEd, "create", squadId, aliceId);
    const cResp = await SELF.fetch(`https://epilod.test/squad?id=${squadId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create", name: "Friday Night", watcherId: aliceId, username: "Alice", ...aliceAuth }),
    });
    expect(cResp.status).toBe(200);
    const cData = await cResp.json();

    for (let i = 1; i <= 5; i++) {
      const uid = `w_${String(i).padStart(24, "0")}`;
      const uEd = await generateEd25519Identity();
      const uAuth = await signSquadPayload(uEd, "join", squadId, uid);
      const j = await SELF.fetch(`https://epilod.test/squad?id=${squadId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "join", inviteCode: cData.inviteCode, watcherId: uid, username: `User${i}`, ...uAuth }),
      });
      expect(j.status).toBe(200);
    }
    const extraId = `w_${"9".repeat(24)}`;
    const extraEd = await generateEd25519Identity();
    const extraAuth = await signSquadPayload(extraEd, "join", squadId, extraId);
    const extraJoin = await SELF.fetch(`https://epilod.test/squad?id=${squadId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "join", inviteCode: cData.inviteCode, watcherId: extraId, username: "Extra", ...extraAuth }),
    });
    expect(extraJoin.status).toBe(409);

    for (let m = 1; m <= 42; m++) {
      const s = await SELF.fetch(`https://epilod.test/squad?id=${squadId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Squad-Token": cData.memberToken },
        body: JSON.stringify({ action: "send", watcherId: aliceId, username: "Alice", msgId: `sqm-${m}`, text: `Msg ${m}` }),
      });
      expect(s.status).toBe(200);
    }
    const getResp = await SELF.fetch(`https://epilod.test/squad?id=${squadId}`, {
      headers: { "X-Squad-Token": cData.memberToken },
    });
    const squadData = await getResp.json();
    expect(squadData.members.length).toBe(6);
    expect(squadData.messages.length).toBe(40);
    expect(squadData.messages[0].id).toBe("sqm-3");
  });

  it("PresenceDO preserves Friend Tag across reconnects, profile renames, and transient shard errors", async () => {
    const selfId = `w_${"a7".repeat(12)}`;
    const ed = await generateEd25519Identity();
    const friendTag = "c9".repeat(16);

    const c1 = await authPresenceClient(selfId, ed, "dev_tag1", "Ahmed", { friendTag });
    const initialHandle = c1.ready.myHandle;
    expect(initialHandle).toMatch(/^Ahmed#\d{4}$/);
    const originalTag = initialHandle.split("#")[1];
    c1.client.close();

    // Reconnect preserves exact same Friend Tag
    const c2 = await authPresenceClient(selfId, ed, "dev_tag1", "Ahmed", { friendTag });
    expect(c2.ready.myHandle).toBe(initialHandle);

    // Profile rename preserves #NNNN tag
    c2.client.send({ type: "state", username: "Mkawy", avatarId: "leo" });
    const stub = env.PRESENCE.getByName(selfId);
    let renamedOk = false;
    for (let i = 0; i < 30 && !renamedOk; i++) {
      await runInDurableObject(stub, (instance) => {
        const meta = instance.readMeta();
        if (meta?.handleName === "Mkawy" && meta?.handleTag === originalTag) {
          renamedOk = true;
        }
      });
      if (!renamedOk) await new Promise((r) => setTimeout(r, 30));
    }
    expect(renamedOk).toBe(true);

    // Transient RPC failure in ensureUserHandle preserves existing tag instead of rotating
    await runInDurableObject(stub, async (instance) => {
      const origGetByName = instance.env.PRESENCE.getByName;
      instance.env.PRESENCE.getByName = () => {
        throw new Error("Simulated transient shard error");
      };
      try {
        const res = await instance.ensureUserHandle(selfId, "Mkawy", "ff".repeat(16), false);
        expect(res).toBe(`Mkawy#${originalTag}`);
      } finally {
        instance.env.PRESENCE.getByName = origGetByName;
      }
    });
    c2.client.close();
  });

  it("Phase 4 (4.16-4.19): enforces 180k b64 voice-note cap and 30-minute VOICE_MEDIA_TTL_MS expiry on offline delivery", async () => {
    const aliceId = `w_${"71".repeat(12)}`;
    const bobId = `w_${"72".repeat(12)}`;
    const edA = await generateEd25519Identity();
    const edB = await generateEd25519Identity();

    const { client: a } = await authPresenceClient(aliceId, edA, "dev_va1", "Alice");
    const { client: b } = await authPresenceClient(bobId, edB, "dev_vb1", "Bob");

    const aliceStub = env.PRESENCE.getByName(aliceId);
    const bobStub = env.PRESENCE.getByName(bobId);
    const nowMs = Date.now();
    await runInDurableObject(aliceStub, (inst) => {
      inst.ensureUserSchema();
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at) VALUES (?, 'Bob', '', ?, 'friend', ?, ?)",
        bobId,
        edB.pubkeyHex,
        nowMs,
        nowMs,
      );
    });
    await runInDurableObject(bobStub, (inst) => {
      inst.ensureUserSchema();
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at) VALUES (?, 'Alice', '', ?, 'friend', ?, ?)",
        aliceId,
        edA.pubkeyHex,
        nowMs,
        nowMs,
      );
    });
    b.close();
    await new Promise((r) => setTimeout(r, 50));

    // 1. Oversized voice note (> 180,000 b64 chars) is rejected
    a.send({
      type: "sendDirectMedia",
      reqId: "vn-big",
      targetId: bobId,
      mediaId: "vn-big",
      kind: "voice",
      mime: "audio/webm",
      dataB64: "A".repeat(180_001),
      meta: { durationMs: 5000 },
    });
    const bigRes = await a.nextMsg("dmMediaSendResult");
    expect(bigRes.delivered).toBe(false);

    // 2. Valid voice note (<= 180,000 b64 chars) queues for offline Bob
    a.send({
      type: "sendDirectMedia",
      reqId: "vn-ok",
      targetId: bobId,
      mediaId: "vn-ok",
      kind: "voice",
      mime: "audio/webm",
      dataB64: "QUJDRA==",
      meta: { durationMs: 2400 },
    });
    const okRes = await a.nextMsg("dmMediaSendResult");
    expect(okRes.delivered).toBe(true);
    expect(okRes.queued).toBe(true);

    // 3. Seed an expired voice note (> 30 min old) alongside the fresh one in Bob's offline_media
    await runInDurableObject(bobStub, (inst) => {
      const expiredAt = Date.now() - 31 * 60_000;
      inst.ctx.storage.sql.exec(
        `INSERT INTO offline_media (media_id, from_id, from_username, from_avatar_id, kind, mime, data_b64, meta_json, sent_at)
         VALUES (?, ?, 'Alice', '', 'voice', 'audio/webm', 'RVhQ', '{"durationMs":1000}', ?)`,
        "vn-expired",
        aliceId,
        expiredAt,
      );
    });

    // Bob reconnects -> receives vn-ok, while vn-expired is purged by 30-min TTL
    const b2 = await authPresenceClient(bobId, edB, "dev_vb1", "Bob");
    const delivered = Array.isArray(b2.ready.offlineMedia) ? b2.ready.offlineMedia : [];
    expect(delivered.some((m) => m.mediaId === "vn-ok")).toBe(true);
    expect(delivered.some((m) => m.mediaId === "vn-expired")).toBe(false);

    // 4.20: Voice-note per-minute rate limit (5/min) allows 4 more (total 5) and rejects the 6th as rateLimited
    for (let i = 2; i <= 5; i++) {
      a.send({
        type: "sendDirectMedia",
        reqId: `vn-rl-${i}`,
        targetId: bobId,
        mediaId: `vn-rl-${i}`,
        kind: "voice",
        mime: "audio/webm",
        dataB64: "QUJDRA==",
        meta: { durationMs: 1200 },
      });
      const r = await a.nextMsg("dmMediaSendResult");
      expect(r.delivered).toBe(true);
    }
    a.send({
      type: "sendDirectMedia",
      reqId: "vn-rl-6",
      targetId: bobId,
      mediaId: "vn-rl-6",
      kind: "voice",
      mime: "audio/webm",
      dataB64: "QUJDRA==",
      meta: { durationMs: 1200 },
    });
    const rl6 = await a.nextMsg("dmMediaSendResult");
    expect(rl6.delivered).toBe(false);
    expect(rl6.reason).toBe("rateLimited");

    a.close();
    b2.client.close();

    // 4.20b / 8.3: Hourly rate limit (20/hr) rejects the 21st voice note even when per-minute bucket is empty
    const carolId = `w_${"e3".repeat(12)}`;
    const edC = await generateEd25519Identity();
    const { client: c } = await authPresenceClient(carolId, edC, "dev_vc1", "Carol");
    const carolStub = env.PRESENCE.getByName(carolId);
    const hrNow = Date.now();
    await runInDurableObject(carolStub, (inst) => {
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at) VALUES (?, 'Bob', '', ?, 'friend', ?, ?)",
        bobId,
        edB.pubkeyHex,
        hrNow,
        hrNow,
      );
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO rate_limits (bucket, window_start, count) VALUES (?, ?, 20)",
        `dm-media-hr:${carolId}`,
        hrNow,
      );
      inst.persistentRlCache?.delete(`dm-media-hr:${carolId}`);
    });
    c.send({
      type: "sendDirectMedia",
      reqId: "vn-hr-21",
      targetId: bobId,
      mediaId: "vn-hr-21",
      kind: "voice",
      mime: "audio/webm",
      dataB64: "QUJDRA==",
      meta: { durationMs: 1200 },
    });
    const hrRes = await c.nextMsg("dmMediaSendResult");
    expect(hrRes.delivered).toBe(false);
    expect(hrRes.reason).toBe("rateLimited");
    c.close();
  });

  it("Close Friends: setCloseFriend syncs mutual state, persists across ready, rejects non-friends, and rate-limits spam", async () => {
    const aliceId = `w_${"f1".repeat(12)}`;
    const bobId = `w_${"f2".repeat(12)}`;
    const strangerId = `w_${"f9".repeat(12)}`;
    const edA = await generateEd25519Identity();
    const edB = await generateEd25519Identity();

    const { client: a } = await authPresenceClient(aliceId, edA, "dev_cfa", "Alice");
    const { client: b } = await authPresenceClient(bobId, edB, "dev_cfb", "Bob");

    const aliceStub = env.PRESENCE.getByName(aliceId);
    const bobStub = env.PRESENCE.getByName(bobId);
    const nowMs = Date.now();
    await runInDurableObject(aliceStub, (inst) => {
      inst.ensureUserSchema();
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at) VALUES (?, 'Bob', '', ?, 'friend', ?, ?)",
        bobId,
        edB.pubkeyHex,
        nowMs,
        nowMs,
      );
    });
    await runInDurableObject(bobStub, (inst) => {
      inst.ensureUserSchema();
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at) VALUES (?, 'Alice', '', ?, 'friend', ?, ?)",
        aliceId,
        edA.pubkeyHex,
        nowMs,
        nowMs,
      );
    });

    // 1. Non-friend rejected
    a.send({ type: "setCloseFriend", reqId: "cf-nf", targetId: strangerId, enabled: true });
    const nfRes = await a.nextMsg("setCloseFriendResult");
    expect(nfRes.ok).toBe(false);
    expect(nfRes.reason).toBe("notFriends");

    // 2. Alice marks Bob as Close Friend -> Bob receives live friendCloseFriend push
    a.send({ type: "setCloseFriend", reqId: "cf-1", targetId: bobId, enabled: true });
    const cfRes = await a.nextMsg("setCloseFriendResult");
    expect(cfRes.ok).toBe(true);
    expect(cfRes.enabled).toBe(true);
    const bobPush = await b.nextMsg("friendCloseFriend");
    expect(bobPush.watcherId).toBe(aliceId);
    expect(bobPush.peerMarkedCloseFriend).toBe(true);

    // 3. Reconnecting returns persisted isCloseFriend & peerMarkedCloseFriend in ready.friends
    b.close();
    const b2 = await authPresenceClient(bobId, edB, "dev_cfb", "Bob");
    const aliceInBobReady = b2.ready.friends.find((f) => f.watcherId === aliceId);
    expect(aliceInBobReady?.peerMarkedCloseFriend).toBe(true);
    expect(aliceInBobReady?.isCloseFriend).toBe(false);

    // 4. Bob removes or Alice clears -> silent false update, and rate limit caps > 15/min
    a.send({ type: "setCloseFriend", reqId: "cf-2", targetId: bobId, enabled: false });
    const cfOff = await a.nextMsg("setCloseFriendResult");
    expect(cfOff.ok).toBe(true);
    const bobOffPush = await b2.client.nextMsg("friendCloseFriend");
    expect(bobOffPush.peerMarkedCloseFriend).toBe(false);

    for (let i = 3; i <= 15; i++) {
      a.send({ type: "setCloseFriend", reqId: `cf-${i}`, targetId: bobId, enabled: i % 2 === 1 });
      const r = await a.nextMsg("setCloseFriendResult");
      expect(r.ok).toBe(true);
    }
    a.send({ type: "setCloseFriend", reqId: "cf-16", targetId: bobId, enabled: true });
    const rl = await a.nextMsg("setCloseFriendResult");
    expect(rl.ok).toBe(false);
    expect(rl.reason).toBe("rateLimited");

    a.close();
    b2.client.close();
  });

  it("DEF-020: deliverDirectMessage and deliverDirectMedia preserve earliest pending DO alarm", async () => {
    const targetId = `w_${"20".repeat(12)}`;
    const senderId = `w_${"21".repeat(12)}`;
    const stub = env.PRESENCE.get(env.PRESENCE.idFromName(targetId));
    const nowMs = Date.now();

    await runInDurableObject(stub, async (inst) => {
      inst.ensureUserSchema();
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at) VALUES (?, 'Sender', '', ?, 'friend', ?, ?)",
        senderId,
        "aa".repeat(32),
        nowMs,
        nowMs,
      );
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friend_requests (from_id, from_username, from_avatar_id, status, created_at, updated_at, retry_count, next_retry_at) VALUES (?, 'Pending', '', 'accepting', ?, ?, 0, ?)",
        `w_${"22".repeat(12)}`,
        nowMs,
        nowMs,
        nowMs + 15_000,
      );
      await inst.scheduleNextAlarm(nowMs);
    });

    // Deliver offline voice media (30m TTL) and offline DM (14d TTL) -> earliest 15s alarm must be preserved
    await stub.deliverDirectMedia({
      fromId: senderId,
      mediaId: "vm-20",
      kind: "voice",
      mime: "audio/webm",
      dataB64: "AAAA",
      sentAt: nowMs,
    });
    await stub.deliverDirectMessage({
      fromId: senderId,
      msgId: "dm-20",
      text: "hello offline",
      sentAt: nowMs,
    });

    const alarmMs = await runInDurableObject(stub, async (inst) => inst.ctx.storage.getAlarm());
    expect(alarmMs).toBeGreaterThan(nowMs);
    expect(alarmMs).toBeLessThanOrEqual(nowMs + 20_000);
  });

  it("DEF-011: PresenceDO enforces 7-day friend request decline cooldown", async () => {
    const targetId = `w_${"30".repeat(12)}`;
    const senderId = `w_${"31".repeat(12)}`;
    const edTarget = await generateEd25519Identity();
    const { client: targetClient } = await authPresenceClient(targetId, edTarget, "dev_dec", "Target");

    const targetStub = env.PRESENCE.get(env.PRESENCE.idFromName(targetId));
    const nowMs = Date.now();
    await runInDurableObject(targetStub, (inst) => {
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friend_requests (from_id, from_username, from_avatar_id, status, created_at, updated_at, retry_count, next_retry_at) VALUES (?, 'Spammer', '', 'pending', ?, ?, 0, 0)",
        senderId,
        nowMs,
        nowMs,
      );
    });

    targetClient.send({ type: "respondFriendRequest", reqId: "dec-1", fromWatcherId: senderId, action: "decline" });
    const decRes = await targetClient.nextMsg("respondFriendResult");
    expect(decRes.ok).toBe(true);
    expect(decRes.action).toBe("decline");

    const cooldownRes = await targetStub.deliverFriendRequest({
      fromId: senderId,
      fromUsername: "Spammer",
      fromAvatarId: "",
      fromPubkey: "bb".repeat(32),
      friendTag: "ff".repeat(16),
    });
    expect(cooldownRes.ok).toBe(false);
    expect(cooldownRes.reason).toBe("unavailable");

    targetClient.close();
  });

  it("W4-01: PresenceDO persists signed dmEcdhKey and delivers it in ready.friends while peer is offline", async () => {
    const aliceId = `w_${"41".repeat(12)}`;
    const bobId = `w_${"42".repeat(12)}`;
    const edA = await generateEd25519Identity();
    const edB = await generateEd25519Identity();

    const { client: a } = await authPresenceClient(aliceId, edA, "dev_ecdh_a", "Alice");
    const ecdh = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const jwk = await crypto.subtle.exportKey("jwk", ecdh.publicKey);
    const sigBytes = await crypto.subtle.sign(
      "Ed25519",
      edA.privateKey,
      new TextEncoder().encode(`epilod-dm-ecdh-v2:${aliceId}:${jwk.x}:${jwk.y}`),
    );
    const sigHex = bytesToHex(sigBytes);

    // Publish signed ECDH key, then Alice goes offline
    a.send({ type: "publishDmEcdhKey", jwk: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, sig: sigHex });
    const pubAck = await a.nextMsg("publishDmEcdhKeyResult");
    expect(pubAck.ok).toBe(true);
    a.close();

    // Wire mutual friendship, then Bob connects while Alice is offline
    const aliceStub = env.PRESENCE.get(env.PRESENCE.idFromName(aliceId));
    const bobStub = env.PRESENCE.get(env.PRESENCE.idFromName(bobId));
    const nowMs = Date.now();
    await runInDurableObject(aliceStub, (inst) => {
      inst.ensureUserSchema();
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at) VALUES (?, 'Bob', '', ?, 'friend', ?, ?)",
        bobId,
        edB.pubkeyHex,
        nowMs,
        nowMs,
      );
    });
    await runInDurableObject(bobStub, (inst) => {
      inst.ensureUserSchema();
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at) VALUES (?, 'Alice', '', ?, 'friend', ?, ?)",
        aliceId,
        edA.pubkeyHex,
        nowMs,
        nowMs,
      );
    });

    const b = await authPresenceClient(bobId, edB, "dev_ecdh_b", "Bob");
    const aliceInReady = b.ready.friends.find((f) => f.watcherId === aliceId);
    expect(aliceInReady?.dmEcdhKey?.jwk?.x).toBe(jwk.x);
    expect(aliceInReady?.dmEcdhKey?.sig).toBe(sigHex);

    // Also verify long E2EE v2 ciphertext (>1000 chars) is preserved without truncation
    const longCipher = `__EP_E2EE_V2__:${"A".repeat(2000)}`;
    await bobStub.deliverDirectMessage({
      fromId: aliceId,
      msgId: "dm-long-e2ee",
      text: longCipher,
      sentAt: Date.now(),
    });
    const received = await b.client.nextMsg("directMessage");
    expect(received.text.length).toBe(longCipher.length);
    b.client.close();
  });
});

describe("Quota & Caching Hardening", () => {
  it("caches /peek and /presence-peek for 15s and returns 503 Retry-After: 60 on DO quota errors", async () => {
    const mod = await import("../src/index.js");
    const worker = mod.default;
    mod._resetPeekCachesForTests();

    let roomPeekCalls = 0;
    let presencePeekCalls = 0;
    let throwQuota = false;
    const quotaErr = () => new Error("Exceeded allowed volume of requests in Durable Objects free tier.");

    const mockEnv = {
      ROOMS: {
        idFromName: (name) => name,
        getByName: (name) => mockEnv.ROOMS.get(name),
        get: () => ({
          peek: async () => {
            if (throwQuota) throw quotaErr();
            roomPeekCalls += 1;
            return {
              onlineCount: 2,
              usernamesPreview: ["A", "B"],
              peersPreview: [],
              activeMediaHint: "Movie.mkv",
              locked: false,
            };
          },
          fetch: async () => {
            if (throwQuota) throw quotaErr();
            return new Response("ok", { status: 200 });
          },
        }),
      },
      PRESENCE: {
        idFromName: (name) => name,
        getByName: (name) => mockEnv.PRESENCE.get(name),
        get: () => ({
          peekPresence: async () => {
            if (throwQuota) throw quotaErr();
            presencePeekCalls += 1;
            return { online: true, inRoom: false };
          },
          fetch: async () => {
            if (throwQuota) throw quotaErr();
            return new Response("ok", { status: 200 });
          },
        }),
      },
    };

    // 1. /peek caches for 15s
    const p1 = await worker.fetch(new Request("https://epilod.test/peek?room=ep-cachetest1"), mockEnv);
    expect(p1.status).toBe(200);
    const p2 = await worker.fetch(new Request("https://epilod.test/peek?room=ep-cachetest1"), mockEnv);
    expect(p2.status).toBe(200);
    expect(roomPeekCalls).toBe(1);

    // 2. /presence-peek caches for 15s
    const peerPair = `w_${"ab".repeat(12)}:${"cd".repeat(16)}`;
    const pp1 = await worker.fetch(new Request(`https://epilod.test/presence-peek?peers=${peerPair}`), mockEnv);
    expect(pp1.status).toBe(200);
    const pp2 = await worker.fetch(new Request(`https://epilod.test/presence-peek?peers=${peerPair}`), mockEnv);
    expect(pp2.status).toBe(200);
    expect(presencePeekCalls).toBe(1);

    // 3. DO quota errors return 503 + Retry-After: 60 across /peek, /presence-peek, /presence, /ws
    mod._resetPeekCachesForTests();
    throwQuota = true;

    const qPeek = await worker.fetch(new Request("https://epilod.test/peek?room=ep-cachetest2"), mockEnv);
    expect(qPeek.status).toBe(503);
    expect(qPeek.headers.get("Retry-After")).toBe("60");

    const qPresPeek = await worker.fetch(new Request(`https://epilod.test/presence-peek?peers=${peerPair}`), mockEnv);
    expect(qPresPeek.status).toBe(503);
    expect(qPresPeek.headers.get("Retry-After")).toBe("60");

    const wsHeaders = { Upgrade: "websocket", Origin: "https://tauri.localhost" };
    const qPres = await worker.fetch(
      new Request(`https://epilod.test/presence?v=1&id=w_${"ab".repeat(12)}`, { headers: wsHeaders }),
      mockEnv,
    );
    expect(qPres.status).toBe(503);
    expect(qPres.headers.get("Retry-After")).toBe("60");

    const qWs = await worker.fetch(
      new Request("https://epilod.test/ws?v=1&room=ep-cachetest2", { headers: wsHeaders }),
      mockEnv,
    );
    expect(qWs.status).toBe(503);
    expect(qWs.headers.get("Retry-After")).toBe("60");
  });

  it("skips dmTyping RPC to offline peers while delivering to online peers", async () => {
    const aliceId = `w_${"c1".repeat(12)}`;
    const bobId = `w_${"c2".repeat(12)}`;
    const edA = await generateEd25519Identity();
    const edB = await generateEd25519Identity();

    const aliceStub = env.PRESENCE.get(env.PRESENCE.idFromName(aliceId));
    const bobStub = env.PRESENCE.get(env.PRESENCE.idFromName(bobId));
    const nowMs = Date.now();
    await runInDurableObject(aliceStub, (inst) => {
      inst.ensureUserSchema();
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at) VALUES (?, 'Bob', '', ?, 'friend', ?, ?)",
        bobId,
        edB.pubkeyHex,
        nowMs,
        nowMs,
      );
    });
    await runInDurableObject(bobStub, (inst) => {
      inst.ensureUserSchema();
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at) VALUES (?, 'Alice', '', ?, 'friend', ?, ?)",
        aliceId,
        edA.pubkeyHex,
        nowMs,
        nowMs,
      );
    });

    const a = await authPresenceClient(aliceId, edA, "dev_typing_a", "Alice");

    // 1. Bob is offline (not in alice.onlineSubscribers) -> dmTyping must NOT set typingCooldowns or call Bob's DO
    a.client.send({ type: "dmTyping", targetId: bobId, isTyping: true });
    await new Promise((r) => setTimeout(r, 40));
    await runInDurableObject(aliceStub, (inst) => {
      expect(inst.typingCooldowns.has(bobId)).toBe(false);
    });

    // 2. Bob connects -> Alice's onlineSubscribers includes Bob -> dmTyping delivers cleanly
    const b = await authPresenceClient(bobId, edB, "dev_typing_b", "Bob");
    a.client.send({ type: "dmTyping", targetId: bobId, isTyping: true });
    const typingEvt = await b.client.nextMsg("dmTyping");
    expect(typingEvt.fromWatcherId).toBe(aliceId);
    expect(typingEvt.isTyping).toBe(true);

    a.client.close();
    b.client.close();
  });

  it("RoomDO.alarm skips pruning when room_rate_limits is confirmed empty and preserves active entries", async () => {
    const roomId = `ep-alarm-${Date.now().toString(36)}`;
    const stub = env.ROOMS.get(env.ROOMS.idFromName(roomId));
    // Connect a dummy WebSocket so active.length > 0 when alarm() runs
    const ws = await stub.fetch("https://epilod.test/ws?v=1&room=" + roomId, {
      headers: { Upgrade: "websocket" },
    });
    const sock = ws.webSocket;
    sock.accept();
    sock.send(JSON.stringify({ type: "hello", room: roomId, username: "Alice", expectEmpty: false }));
    await new Promise((r) => setTimeout(r, 40));

    await runInDurableObject(stub, async (inst) => {
      inst.ensureSchema();
      expect(inst.persistedRateLimitsState).toBe(false);

      // Simulate an active TURN limit row in SQLite
      const nowMs = Date.now();
      expect(inst.consumePersistedTurnRateLimit("client-1", nowMs)).toBe(true);
      expect(inst.persistedRateLimitsState).toBe(true);

      // Alarm with active row keeps persistedRateLimitsState = true and preserves row
      await inst.alarm();
      const rowsAfter = inst.ctx.storage.sql.exec("SELECT COUNT(*) AS cnt FROM room_rate_limits").toArray();
      expect(Number(rowsAfter[0].cnt)).toBe(1);
      expect(inst.persistedRateLimitsState).toBe(true);

      // Clear rows and run alarm once -> transitions persistedRateLimitsState to false (confirmed empty)
      inst.ctx.storage.sql.exec("DELETE FROM room_rate_limits");
      await inst.alarm();
      expect(inst.persistedRateLimitsState).toBe(false);
    });
    sock.close();
  });

  it("hydrates cached dm_ecdh_key_json for offline friends and includes selfDmEcdhKey in ready", async () => {
    const aliceId = `w_a${"1".repeat(23)}`;
    const bobOnlineId = `w_b${"2".repeat(23)}`;
    const charlieOfflineId = `w_b${"3".repeat(23)}`;
    const edA = await generateEd25519Identity();
    const edB = await generateEd25519Identity();
    const edC = await generateEd25519Identity();

    const aliceStub = env.PRESENCE.get(env.PRESENCE.idFromName(aliceId));
    const bobStub = env.PRESENCE.get(env.PRESENCE.idFromName(bobOnlineId));
    const nowMs = Date.now();
    const cachedKeyJson = JSON.stringify({
      jwk: { kty: "EC", crv: "P-256", x: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", y: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" },
      sig: "ab".repeat(64),
    });
    await runInDurableObject(bobStub, (inst) => {
      inst.ensureUserSchema();
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at, dm_ecdh_key_json) VALUES (?, 'Alice', '', ?, 'friend', ?, ?, '')",
        aliceId,
        edA.pubkeyHex,
        nowMs,
        nowMs,
      );
    });
    await runInDurableObject(aliceStub, (inst) => {
      inst.ensureUserSchema();
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at, dm_ecdh_key_json) VALUES (?, 'Bob', '', ?, 'friend', ?, ?, '')",
        bobOnlineId,
        edB.pubkeyHex,
        nowMs,
        nowMs,
      );
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at, dm_ecdh_key_json) VALUES (?, 'Charlie', '', ?, 'friend', ?, ?, ?)",
        charlieOfflineId,
        edC.pubkeyHex,
        nowMs,
        nowMs,
        cachedKeyJson,
      );
    });

    // Connect Bob (marks Bob online in __online_dir_b)
    const b = await authPresenceClient(bobOnlineId, edB, "dev_dir_b", "Bob");
    // Connect Alice -> Bob should be online, Charlie should be offline with cached dmEcdhKey
    const a = await authPresenceClient(aliceId, edA, "dev_dir_a", "Alice");
    const bobEntry = a.ready.friends.find((f) => f.watcherId === bobOnlineId);
    const charlieEntry = a.ready.friends.find((f) => f.watcherId === charlieOfflineId);
    expect(bobEntry?.online).toBe(true);
    expect(charlieEntry?.online).toBe(false);
    expect(charlieEntry?.dmEcdhKey?.sig).toBe("ab".repeat(64));

    a.client.close();
    b.client.close();
  });

  it("RoomDO exposes p2pSync/coordinatorUsername, deduplicates actionId, and authorizes syncCheckpoint", async () => {
    const roomId = `ep-p2psync-${Date.now().toString(36)}`;
    const joinRoom = async (username, caps) => {
      const resp = await SELF.fetch(`https://epilod.test/ws?v=1&room=${roomId}`, {
        headers: { Upgrade: "websocket", Origin: "https://tauri.localhost" },
      });
      const ws = resp.webSocket;
      ws.accept();
      const queue = [];
      ws.addEventListener("message", (ev) => {
        try {
          queue.push(JSON.parse(ev.data));
        } catch {}
      });
      const nextMsg = async (type) => {
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
          const idx = queue.findIndex((m) => m.type === type);
          if (idx >= 0) return queue.splice(idx, 1)[0];
          await new Promise((r) => setTimeout(r, 10));
        }
        throw new Error(`Timed out waiting for ${type}`);
      };
      ws.send(JSON.stringify({ type: "hello", room: roomId, username, claimEmpty: false, hostOnly: false, caps }));
      const welcome = await nextMsg("welcome");
      return { ws, welcome, nextMsg, queue };
    };

    const alice = await joinRoom("Alice", ["p2psync2", "clientts"]);
    expect(alice.welcome.serverCaps).not.toContain("p2psync2");
    expect(alice.welcome.serverCaps).not.toContain("p2psync");
    expect(alice.welcome.roomControl.coordinatorUsername).toBe("Alice");
    expect(alice.welcome.participants[0].p2pSync).toBe(false);

    let bob = await joinRoom("Bob", ["p2psync2", "clientts"]);
    expect(bob.welcome.roomControl.coordinatorUsername).toBe("Alice");

    // 1b. Legacy 2-part actionId ("Bob:1") reused across reconnect is scoped per connection and NOT dropped
    bob.ws.send(JSON.stringify({ type: "seek", position: 100, actionId: "Bob:1" }));
    const bobSeek1 = await alice.nextMsg("state");
    expect(bobSeek1.position).toBe(100);
    expect(bobSeek1.seq).toBe(1);
    const firstBobActionId = bobSeek1.actionId;

    bob.ws.close();
    await new Promise((r) => setTimeout(r, 30));
    bob = await joinRoom("Bob", ["p2psync2", "clientts"]);
    bob.ws.send(JSON.stringify({ type: "seek", position: 250, actionId: "Bob:1" }));
    const bobSeek2 = await alice.nextMsg("state");
    expect(bobSeek2.position).toBe(250);
    expect(bobSeek2.seq).toBe(2);
    expect(bobSeek2.actionId).not.toBe(firstBobActionId);
    await bob.nextMsg("state");

    const legacy = await joinRoom("Legacy", ["clientts"]);

    // 1. 3-part session-tagged actionId ("Alice:sess1a2b:1") is preserved verbatim & deduplicated on play
    alice.ws.send(JSON.stringify({ type: "play", position: 42.5, actionId: "Alice:sess1a2b:1" }));
    const st1 = await bob.nextMsg("state");
    expect(st1.seq).toBe(3);
    expect(st1.actionId).toBe("Alice:sess1a2b:1");
    await alice.nextMsg("state");
    await legacy.nextMsg("state");

    // Second play with same actionId must be ignored (seq stays 3)
    alice.ws.send(JSON.stringify({ type: "play", position: 42.5, actionId: "Alice:sess1a2b:1" }));
    await new Promise((r) => setTimeout(r, 40));
    expect(bob.queue.some((m) => m.type === "state")).toBe(false);

    // 2. Non-coordinator (Bob) cannot send syncCheckpoint
    bob.ws.send(JSON.stringify({ type: "syncCheckpoint", position: 999, paused: false, seq: 10 }));
    await new Promise((r) => setTimeout(r, 40));
    expect(alice.queue.some((m) => m.type === "state" && m.reason === "checkpoint")).toBe(false);

    // 3. Coordinator (Alice) syncCheckpoint saves state silently for p2psync peers,
    //    and broadcasts doSeek:false to legacy non-p2psync peers.
    alice.ws.send(JSON.stringify({ type: "syncCheckpoint", position: 1200, paused: true, seq: 999999999 }));
    const cpLegacy = await legacy.nextMsg("state");
    expect(cpLegacy.reason).toBe("checkpoint");
    expect(cpLegacy.doSeek).toBe(false);
    expect(cpLegacy.position).toBe(1200);
    expect(cpLegacy.paused).toBe(true);
    expect(cpLegacy.seq).toBe(10003);
    await new Promise((r) => setTimeout(r, 40));
    expect(bob.queue.some((m) => m.type === "state" && m.reason === "checkpoint")).toBe(false);

    // 4. Late-joining p2psync2 peer (Charlie) receives immediate syncCheckpoint (doSeek:true), while existing Bob gets nothing
    await new Promise((r) => setTimeout(r, 15));
    const charlie = await joinRoom("Charlie", ["p2psync2", "clientts"]);
    alice.ws.send(JSON.stringify({ type: "syncCheckpoint", position: 1215, paused: false, seq: 10004 }));
    const cpCharlie = await charlie.nextMsg("state");
    expect(cpCharlie.reason).toBe("checkpoint");
    expect(cpCharlie.doSeek).toBe(true);
    expect(cpCharlie.position).toBe(1215);
    await new Promise((r) => setTimeout(r, 40));
    expect(bob.queue.some((m) => m.type === "state" && m.reason === "checkpoint")).toBe(false);

    // 5. resync includes reason: "resync"
    bob.ws.send(JSON.stringify({ type: "resync" }));
    const resyncState = await bob.nextMsg("state");
    expect(resyncState.reason).toBe("resync");
    expect(resyncState.seq).toBe(10004);

    // 6. RoomDO setSpeed clamps to [0.5, 2.0] and propagates in state + welcome
    alice.ws.send(JSON.stringify({ type: "setSpeed", speed: 1.5, actionId: "sp-1" }));
    const spdState = await bob.nextMsg("state");
    expect(spdState.speed).toBe(1.5);
    const lateJoiner = await joinRoom("LateDave", ["p2psync2"]);
    expect(lateJoiner.welcome.state.speed).toBe(1.5);
    lateJoiner.ws.close();

    // 7. Coordinator transfer on disconnect broadcasts roomControl with new coordinator & bumped coordinatorEpoch
    const prevEpoch = bob.welcome.roomControl.coordinatorEpoch;
    alice.ws.close();
    const rc = await bob.nextMsg("roomControl");
    expect(rc.roomControl.coordinatorUsername).toBe("Bob");
    expect(rc.roomControl.coordinatorEpoch).toBeGreaterThan(prevEpoch);

    bob.ws.close();
    charlie.ws.close();
    legacy.ws.close();
  });

  it("PresenceDO reaps half-open ghost sockets via liveness alarm, notifies friends offline, and queues DMs", async () => {
    const aliceId = `w_${"6a".repeat(12)}`;
    const bobId = `w_${"6b".repeat(12)}`;
    const aliceEd = await generateEd25519Identity();
    const bobEd = await generateEd25519Identity();

    const { client: alice } = await authPresenceClient(aliceId, aliceEd, "dev_gh_a", "GhostAlice");
    const { client: bob } = await authPresenceClient(bobId, bobEd, "dev_gh_b", "GhostBob");

    const aliceStub = env.PRESENCE.get(env.PRESENCE.idFromName(aliceId));
    const bobStub = env.PRESENCE.get(env.PRESENCE.idFromName(bobId));
    const nowMs = Date.now();

    await runInDurableObject(aliceStub, async (inst) => {
      inst.ensureUserSchema();
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at) VALUES (?, 'GhostBob', '', ?, 'friend', ?, ?)",
        bobId,
        bobEd.pubkeyHex,
        nowMs,
        nowMs,
      );
      inst.onlineSubscribers.add(bobId);
      inst.flushSubscribersToAttachment();
    });
    await runInDurableObject(bobStub, async (inst) => {
      inst.ensureUserSchema();
      inst.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, pubkey, status, created_at, updated_at) VALUES (?, 'GhostAlice', '', ?, 'friend', ?, ?)",
        aliceId,
        aliceEd.pubkeyHex,
        nowMs,
        nowMs,
      );
      inst.onlineSubscribers.add(aliceId);
      inst.flushSubscribersToAttachment();
    });

    // Simulate Alice's internet dropping silently without a close frame (>40s idle).
    const bobSeesOffline = bob.nextMsg("friendPresence");
    await runInDurableObject(aliceStub, async (inst) => {
      const authed = inst.getAuthedSockets();
      expect(authed.length).toBe(1);
      const { ws, att } = authed[0];
      att.connectedAt = Date.now() - 45_000;
      inst.saveAttachment(ws, att);
      inst.socketLastMsgAt.delete(ws);
      await inst.alarm();
    });

    const offlineEvt = await bobSeesOffline;
    expect(offlineEvt.watcherId).toBe(aliceId);
    expect(offlineEvt.online).toBe(false);

    await runInDurableObject(aliceStub, async (inst) => {
      expect(inst.getAuthedSockets().length).toBe(0);
      expect(await inst.ctx.storage.getAlarm()).toBeNull();
    });

    // Sending a DM after Alice dropped should queue in offline_inbox rather than dropping into a ghost socket.
    const dmRes = await aliceStub.deliverDirectMessage({
      fromId: bobId,
      msgId: "dm-ghost-1",
      text: "are you still there?",
      sentAt: Date.now(),
    });
    expect(dmRes.delivered).toBe(true);
    expect(dmRes.online).toBe(false);
    expect(dmRes.queued).toBe(true);

    alice.close();
    bob.close();
  });
});
