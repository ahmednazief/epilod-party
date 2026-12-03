import { describe, it, expect } from "vitest";
import { SELF, env, runDurableObjectAlarm } from "cloudflare:test";
import { pickLocationHint } from "../src/index.js";

async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function connect(room, headers = {}) {
  const resp = await SELF.fetch(`https://epilod.test/ws?v=1&room=${encodeURIComponent(room)}`, {
    headers: {
      Upgrade: "websocket",
      ...headers,
    },
  });
  if (resp.status !== 101 || !resp.webSocket) {
    return { status: resp.status, body: await resp.text().catch(() => ""), ws: null };
  }
  const ws = resp.webSocket;
  const queue = [];
  const waiters = [];
  ws.addEventListener("message", (ev) => {
    const data = typeof ev.data === "string" ? ev.data : "";
    if (data === "pong") {
      return;
    }
    let parsed = null;
    try {
      parsed = JSON.parse(data);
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
    nextMsg(type = null, timeoutMs = 2000) {
      const qIdx = queue.findIndex((m) => !type || m.type === type);
      if (qIdx !== -1) {
        return Promise.resolve(queue.splice(qIdx, 1)[0]);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.resolve === resolve);
          if (idx !== -1) waiters.splice(idx, 1);
          reject(new Error(`Timed out waiting for ${type || "any"} message`));
        }, timeoutMs);
        waiters.push({ type, resolve, reject, timer });
      });
    },
    close(code = 1000, reason = "bye") {
      try {
        ws.close(code, reason);
      } catch {}
    },
  };
}

async function connectWatch(room, proof = null) {
  const qs = `v=1&room=${encodeURIComponent(room)}${proof ? `&proof=${encodeURIComponent(proof)}` : ""}`;
  const resp = await SELF.fetch(`https://epilod.test/watch?${qs}`, {
    headers: { Upgrade: "websocket" },
  });
  if (resp.status !== 101 || !resp.webSocket) {
    return { status: resp.status, ws: null };
  }
  const ws = resp.webSocket;
  const queue = [];
  const waiters = [];
  ws.addEventListener("message", (ev) => {
    const data = typeof ev.data === "string" ? ev.data : "";
    if (data === "pong") return;
    let parsed = null;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    if (waiters.length > 0) {
      const w = waiters.shift();
      clearTimeout(w.timer);
      w.resolve(parsed);
      return;
    }
    queue.push(parsed);
  });
  ws.accept();
  return {
    status: 101,
    ws,
    nextMsg(timeoutMs = 2000) {
      if (queue.length > 0) {
        return Promise.resolve(queue.shift());
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.resolve === resolve);
          if (idx !== -1) waiters.splice(idx, 1);
          reject(new Error("Timed out waiting for watcher message"));
        }, timeoutMs);
        waiters.push({ resolve, reject, timer });
      });
    },
    close(code = 1000, reason = "bye") {
      try {
        ws.close(code, reason);
      } catch {}
    },
  };
}

async function hello(client, opts = {}) {
  client.send({
    type: "hello",
    username: opts.username || "Alice",
    claimEmpty: Boolean(opts.claimEmpty),
    hostOnly: Boolean(opts.hostOnly),
    passwordHash: opts.passwordHash || undefined,
    hostToken: opts.hostToken || undefined,
    isReady: opts.isReady ?? true,
    caps: opts.caps,
    clientVersion: opts.clientVersion,
    resume: opts.resume,
    peekProofHash: opts.peekProofHash,
    file: opts.file,
    clientId: opts.clientId,
  });
  return client.nextMsg("welcome");
}

describe("RoomDO baseline & hardening", () => {
  it("welcomes first joiner, increments seq, and handles legacy hello without caps", async () => {
    const room = `test-basic-${Math.random().toString(36).slice(2)}`;
    const a = await connect(room);
    expect(a.status).toBe(101);
    const w = await hello(a, { username: "Alice", claimEmpty: true });
    expect(w.username).toBe("Alice");
    expect(w.state.seq).toBe(0);
    expect(w.state.paused).toBe(true);
    expect(Array.isArray(w.serverCaps)).toBe(true);
    expect(w.retained).toBe(false);

    a.send({ type: "play", position: 12.5 });
    const s1 = await a.nextMsg("state");
    expect(s1.seq).toBe(1);
    expect(s1.paused).toBe(false);
    expect(s1.position).toBeCloseTo(12.5, 2);

    a.send({ type: "seek", position: 42.0 });
    const s2 = await a.nextMsg("state");
    expect(s2.seq).toBe(2);
    expect(s2.doSeek).toBe(true);
    expect(s2.position).toBeCloseTo(42.0, 2);

    a.send({ type: "pause", position: 43.0 });
    const s3 = await a.nextMsg("state");
    expect(s3.seq).toBe(3);
    expect(s3.paused).toBe(true);

    a.close();
  });

  it("retains state across empty window (T1.1) and seeds from resume when pristine", async () => {
    const room = `test-retain-${Math.random().toString(36).slice(2)}`;
    const a = await connect(room);
    await hello(a, { username: "Alice", claimEmpty: true });
    const b = await connect(room);
    await hello(b, { username: "Bob" });

    a.send({ type: "play", position: 600.0 });
    await a.nextMsg("state");
    await b.nextMsg("state");

    // Both drop simultaneously
    a.close();
    b.close();
    await new Promise((r) => setTimeout(r, 40));

    // Reconnect within grace window -> state retained near 600s, not 0
    const a2 = await connect(room);
    const wA2 = await hello(a2, { username: "Alice" });
    expect(wA2.retained).toBe(true);
    expect(wA2.state.position).toBeGreaterThanOrEqual(600.0);
    expect(wA2.state.paused).toBe(false);

    const b2 = await connect(room);
    const wB2 = await hello(b2, { username: "Bob" });
    expect(wB2.state.position).toBeGreaterThanOrEqual(600.0);
    a2.close();
    b2.close();
  });

  it("blocks password/host takeover during empty grace window (T1.2) and scopes lockout per IP (T1.6)", async () => {
    const room = `test-takeover-${Math.random().toString(36).slice(2)}`;
    const pwHash = "a".repeat(64);
    const host = await connect(room, { "CF-Connecting-IP": "1.1.1.1" });
    const wHost = await hello(host, {
      username: "Host",
      claimEmpty: true,
      hostOnly: true,
      passwordHash: pwHash,
    });
    host.close();
    await new Promise((r) => setTimeout(r, 40));

    // Stranger tries to join empty room within 65s without password -> BAD_PASSWORD
    const eve = await connect(room, { "CF-Connecting-IP": "2.2.2.2" });
    eve.send({
      type: "hello",
      username: "Eve",
      claimEmpty: false,
      hostOnly: true,
      isReady: true,
    });
    const err = await eve.nextMsg("error");
    expect(err.code).toBe("BAD_PASSWORD");
    eve.close();

    // Attacker fails 10 times from 3.3.3.3 -> locked out, but 4.4.4.4 can still join
    for (let i = 0; i < 10; i++) {
      const att = await connect(room, { "CF-Connecting-IP": "3.3.3.3" });
      att.send({ type: "hello", username: "Att", passwordHash: "c".repeat(64), isReady: true });
      await att.nextMsg("error");
      att.close();
    }
    const locked = await connect(room, { "CF-Connecting-IP": "3.3.3.3" });
    locked.send({ type: "hello", username: "Att", passwordHash: pwHash, isReady: true });
    const lockErr = await locked.nextMsg("error");
    expect(lockErr.code).toBe("RATE_LIMITED");
    locked.close();

    const legit = await connect(room, { "CF-Connecting-IP": "4.4.4.4" });
    const wLegit = await hello(legit, { username: "Bob", passwordHash: pwHash });
    expect(wLegit.username).toBe("Bob");
    expect(wLegit.roomControl.localIsHost).toBe(false);

    // Host reconnects with token
    const host2 = await connect(room, { "CF-Connecting-IP": "1.1.1.1" });
    const wHost2 = await hello(host2, {
      username: "Host",
      passwordHash: pwHash,
      hostToken: wHost.hostToken,
    });
    expect(wHost2.roomControl.localIsHost).toBe(true);

    legit.close();
    host2.close();
  });

  it("prevents guest impersonating absent host username during reconnect grace period", async () => {
    const room = `test-host-impersonation-${Math.random().toString(36).slice(2)}`;
    const host = await connect(room);
    const wHost = await hello(host, {
      username: "Alice",
      claimEmpty: true,
      hostOnly: true,
    });
    expect(wHost.roomControl.localIsHost).toBe(true);

    const bob = await connect(room);
    await hello(bob, { username: "Bob" });

    // Host temporarily disconnects (entering 60s grace window)
    host.close();
    await bob.nextMsg("peerLeft");

    // Attacker tries to join using the absent host's exact username without hostToken
    const eve = await connect(room);
    const wEve = await hello(eve, { username: "Alice" });
    expect(wEve.username).not.toBe("Alice");
    expect(wEve.roomControl.localIsHost).toBe(false);

    // Playback command from attacker is blocked
    eve.send({ type: "play", position: 99 });
    const blocked = await eve.nextMsg("roomControl");
    expect(blocked.notice?.kind).toBe("guestBlocked");

    // Real host reconnects with valid hostToken and keeps exact username + host control
    const host2 = await connect(room);
    const wHost2 = await hello(host2, {
      username: "Alice",
      hostToken: wHost.hostToken,
    });
    expect(wHost2.username).toBe("Alice");
    expect(wHost2.roomControl.localIsHost).toBe(true);

    bob.close();
    eve.close();
    host2.close();
  });

  it("enforces Ready-Play Gate server-side for readygate-capable clients (T1.4)", async () => {
    const room = `test-ready-${Math.random().toString(36).slice(2)}`;
    const a = await connect(room);
    await hello(a, { username: "Alice", claimEmpty: true, caps: ["readygate"] });
    const b = await connect(room);
    await hello(b, { username: "Bob", caps: ["readygate"] });

    b.send({ type: "ready", isReady: false, manual: true });
    await a.nextMsg("peerNotReady");

    a.send({ type: "play", position: 10 });
    const blocked = await a.nextMsg("playBlocked");
    expect(blocked.usernames).toContain("Bob");
    const st = await a.nextMsg("state");
    expect(st.paused).toBe(true);
    expect(st.reason).toBe("readyBlocked");

    b.send({ type: "ready", isReady: true, manual: true });
    await a.nextMsg("participants");

    a.send({ type: "play", position: 10 });
    const played = await a.nextMsg("state");
    expect(played.paused).toBe(false);

    a.close();
    b.close();
  });

  it("prevents concurrent claimEmpty race (T1.5)", async () => {
    const room = `test-race-${Math.random().toString(36).slice(2)}`;
    const c1 = await connect(room);
    const c2 = await connect(room);
    c1.send({ type: "hello", username: "A", claimEmpty: true, isReady: true });
    c2.send({ type: "hello", username: "B", claimEmpty: true, isReady: true });

    const r1 = await c1.nextMsg();
    const r2 = await c2.nextMsg();
    const types = [r1.type, r2.type].sort();
    expect(types).toEqual(["error", "welcome"]);
    c1.close();
    c2.close();
  });

  it("gives rateLimited feedback + authoritative state on playback burst (T1.7)", async () => {
    const room = `test-rl-${Math.random().toString(36).slice(2)}`;
    const a = await connect(room);
    await hello(a, { username: "Alice", claimEmpty: true });

    for (let i = 0; i < 16; i++) {
      a.send({ type: "seek", position: 10 + i });
    }
    const rl = await a.nextMsg("rateLimited");
    expect(rl.bucket).toBe("playback");
    const st = await a.nextMsg("state");
    expect(st.seq).toBeLessThanOrEqual(12);
    a.close();
  });

  it("returns 409 ROOM_FULL for 17th connection (T1.8)", async () => {
    const room = `test-full-${Math.random().toString(36).slice(2)}`;
    const clients = [];
    for (let i = 0; i < 16; i++) {
      const c = await connect(room);
      expect(c.status).toBe(101);
      await hello(c, { username: `User${i}` });
      clients.push(c);
    }
    const extra = await connect(room);
    expect(extra.status).toBe(409);

    // Reconnecting member with matching clientId can reclaim their slot even at 16/16 capacity
    const reconnRes = await SELF.fetch(
      `https://epilod-sync.test/ws?v=1&room=${encodeURIComponent(room)}&reconn=1`,
      { headers: { Upgrade: "websocket", "CF-Connecting-IP": "198.51.100.42" } }
    );
    expect(reconnRes.status).toBe(101);
    const reconnSock = reconnRes.webSocket;
    reconnSock.accept();
    const reconnQueue = [];
    reconnSock.addEventListener("message", (ev) => {
      try {
        reconnQueue.push(JSON.parse(ev.data));
      } catch {}
    });
    // Fake clientId on a full room is still rejected in handleHello with ROOM_FULL
    reconnSock.send(
      JSON.stringify({
        type: "hello",
        username: "Intruder",
        clientId: "ffff0000000000000000000000009999",
      })
    );
    const errMsg = await new Promise((resolve, reject) => {
      const start = Date.now();
      const poll = () => {
        const idx = reconnQueue.findIndex((m) => m.type === "error");
        if (idx !== -1) return resolve(reconnQueue.splice(idx, 1)[0]);
        if (Date.now() - start > 2000) return reject(new Error("Timed out waiting for ROOM_FULL"));
        setTimeout(poll, 10);
      };
      poll();
    });
    expect(errMsg.code).toBe("ROOM_FULL");
    reconnSock.close();

    for (const c of clients) c.close();
  });

  it("compensates sender latency with clientServerMs (T3.6)", async () => {
    const room = `test-ts-${Math.random().toString(36).slice(2)}`;
    const a = await connect(room);
    await hello(a, { username: "Alice", claimEmpty: true, caps: ["clientts"] });

    const sentAt = Date.now() - 250;
    a.send({ type: "play", position: 100.0, clientServerMs: sentAt });
    const st = await a.nextMsg("state");
    expect(st.serverTimeMs).toBeLessThan(Date.now() - 150);
    a.close();
  });

  it("tracks peer status/lag/buffering (T3.7) and hardens /peek (T4.1)", async () => {
    const room = `test-peek-${Math.random().toString(36).slice(2)}`;
    const proof = "secret-proof-123";
    const proofHash = await sha256Hex(proof);

    const a = await connect(room);
    await hello(a, {
      username: "Alice",
      claimEmpty: true,
      caps: ["status"],
      peekProofHash: proofHash,
      file: { name: "Pilot.mkv", size: 1000, duration: 2400 },
    });

    a.send({ type: "status", position: 0, buffering: true });
    const pMsg = await a.nextMsg("participants");
    expect(pMsg.participants[0].buffering).toBe(true);

    // Unauthenticated peek: counts only
    const unauthResp = await SELF.fetch(`https://epilod.test/peek?room=${encodeURIComponent(room)}`);
    const unauthJson = await unauthResp.json();
    expect(unauthJson.rooms[room].onlineCount).toBe(1);
    expect(unauthJson.rooms[room].usernamesPreview).toEqual([]);
    expect(unauthJson.rooms[room].activeMediaHint).toBeNull();

    // Authenticated peek: returns usernames & media
    const authResp = await SELF.fetch(
      `https://epilod.test/peek?room=${encodeURIComponent(room)}&proof=${encodeURIComponent(proof)}`
    );
    const authJson = await authResp.json();
    expect(authJson.rooms[room].onlineCount).toBe(1);
    expect(authJson.rooms[room].usernamesPreview).toEqual(["Alice"]);
    expect(authJson.rooms[room].activeMediaHint).toBe("Pilot.mkv");

    a.close();
  });

  it("handles forward-compat unknown messages without disconnecting newer clients (T4.5) and alarm cleanup", async () => {
    const room = `test-fwd-${Math.random().toString(36).slice(2)}`;
    const a = await connect(room);
    await hello(a, { username: "Alice", claimEmpty: true, clientVersion: "2.0.0" });
    a.send({ type: "futureFeatureXYZ" });
    const err = await a.nextMsg("error");
    expect(err.code).toBe("UNSUPPORTED");
    a.close();

    // Dynamic placement mapping (T4.2)
    expect(pickLocationHint({ cf: { continent: "NA" } })).toBe("enam");
    expect(pickLocationHint({ cf: { continent: "EU" } })).toBe("weur");
    expect(pickLocationHint({})).toBeUndefined();

    // Alarm helper runs cleanly on DO stub
    const id = env.ROOMS.idFromName(room);
    const stub = env.ROOMS.get(id);
    await runDurableObjectAlarm(stub);
  });

  it("delivers adminGranted/adminRevoked notices only to the target user", async () => {
    const room = `test-admin-notice-${Math.random().toString(36).slice(2)}`;
    const host = await connect(room);
    await hello(host, { username: "Alice", hostOnly: true, claimEmpty: true });
    const bob = await connect(room);
    await hello(bob, { username: "Bob" });
    const charlie = await connect(room);
    await hello(charlie, { username: "Charlie" });

    // Drain initial roomControl/participants
    host.send({ type: "setAdmin", username: "Bob", grant: true });
    const hostRc = await host.nextMsg("roomControl");
    const bobRc = await bob.nextMsg("roomControl");
    const charlieRc = await charlie.nextMsg("roomControl");
    expect(hostRc.notice).toBeNull();
    expect(charlieRc.notice).toBeNull();
    expect(bobRc.notice).toEqual({ kind: "adminGranted", actor: "Alice" });
    expect(bobRc.roomControl.localIsAdmin).toBe(true);

    host.close();
    bob.close();
    charlie.close();
  });

  it("evicts ghost socket across IP/VPN change when clientId matches, preventing Viewer (2) duplicates", async () => {
    const room = `test-vpn-reconn-${Math.random().toString(36).slice(2)}`;
    const watcher = await connect(room, { "CF-Connecting-IP": "198.51.100.1" });
    await hello(watcher, {
      username: "HostUser",
      claimEmpty: true,
      clientId: "aaaa1111bbbb2222cccc3333dddd4444",
    });

    const viewer = await connect(room, { "CF-Connecting-IP": "203.0.113.10" });
    const vWelcome1 = await hello(viewer, {
      username: "Viewer",
      clientId: "11112222333344445555666677778888",
    });
    expect(vWelcome1.username).toBe("Viewer");
    await watcher.nextMsg("participants");

    // Viewer turns on VPN / switches network (new IP) while old socket is still half-open
    const viewerReconnected = await connect(room, { "CF-Connecting-IP": "192.0.2.99" });
    const vWelcome2 = await hello(viewerReconnected, {
      username: "Viewer",
      clientId: "11112222333344445555666677778888",
    });
    expect(vWelcome2.username).toBe("Viewer");
    expect(vWelcome2.participants.map((p) => p.username).sort()).toEqual(["HostUser", "Viewer"]);

    const watcherUpdate = await watcher.nextMsg("participants");
    expect(watcherUpdate.participants.map((p) => p.username).sort()).toEqual(["HostUser", "Viewer"]);

    watcher.close();
    viewer.close();
    viewerReconnected.close();
  });

  it("preserves exact host username and control when host reconnects from new IP with clientId", async () => {
    const room = `test-host-vpn-${Math.random().toString(36).slice(2)}`;
    const host = await connect(room, { "CF-Connecting-IP": "203.0.113.1" });
    const hWelcome1 = await hello(host, {
      username: "Viewer",
      hostOnly: true,
      claimEmpty: true,
      clientId: "deadbeef111122223333444455556666",
    });
    expect(hWelcome1.username).toBe("Viewer");
    expect(hWelcome1.hostToken).toBeTruthy();

    const guest = await connect(room, { "CF-Connecting-IP": "198.51.100.2" });
    await hello(guest, { username: "Bob", clientId: "cafe0000111122223333444455556666" });
    await host.nextMsg("participants");

    // Host switches to VPN while old socket is still open
    const hostReconnected = await connect(room, { "CF-Connecting-IP": "192.0.2.50" });
    const hWelcome2 = await hello(hostReconnected, {
      username: "Viewer",
      hostToken: hWelcome1.hostToken,
      clientId: "deadbeef111122223333444455556666",
    });
    expect(hWelcome2.username).toBe("Viewer");
    expect(hWelcome2.roomControl.localIsHost).toBe(true);
    expect(hWelcome2.participants.map((p) => p.username).sort()).toEqual(["Bob", "Viewer"]);

    host.close();
    guest.close();
    hostReconnected.close();
  });

  it("keeps distinct Viewer and Viewer (2) users separate when their clientIds differ", async () => {
    const room = `test-two-viewers-${Math.random().toString(36).slice(2)}`;
    const v1 = await connect(room, { "CF-Connecting-IP": "203.0.113.1" });
    const w1 = await hello(v1, {
      username: "Viewer",
      claimEmpty: true,
      clientId: "aaaa0000000000000000000000000001",
    });
    expect(w1.username).toBe("Viewer");

    const v2 = await connect(room, { "CF-Connecting-IP": "203.0.113.2" });
    const w2 = await hello(v2, {
      username: "Viewer",
      clientId: "bbbb0000000000000000000000000002",
    });
    expect(w2.username).toBe("Viewer (2)");
    await v1.nextMsg("participants");

    // Second viewer reconnects from a new IP with their own clientId -> stays Viewer (2), doesn't evict v1 or become Viewer (3)
    const v2Reconnected = await connect(room, { "CF-Connecting-IP": "192.0.2.77" });
    const w2Reconn = await hello(v2Reconnected, {
      username: "Viewer",
      clientId: "bbbb0000000000000000000000000002",
    });
    expect(w2Reconn.username).toBe("Viewer (2)");
    expect(w2Reconn.participants.map((p) => p.username).sort()).toEqual(["Viewer", "Viewer (2)"]);

    // When Viewer (2) legitimately leaves while Viewer remains, Viewer receives peerLeft for Viewer (2)
    v2Reconnected.close();
    const leftMsg = await v1.nextMsg("peerLeft");
    expect(leftMsg.username).toBe("Viewer (2)");

    v1.close();
    v2.close();
  });

  it("preserves newlines, ZWNJ, and ZWJ emojis in chat/reactions while stripping control/bidi chars", async () => {
    const room = `test-unicode-${Math.random().toString(36).slice(2)}`;
    const a = await connect(room);
    await hello(a, { username: "Alice", claimEmpty: true });
    const b = await connect(room);
    await hello(b, { username: "Bob" });

    a.send({
      type: "chat",
      id: "m1",
      text: "line1\nline2\u202E\u200F ❤️‍🔥 👨‍👩‍👧‍👦 می\u200Cخواهم",
      avatarId: "luna",
    });
    const chatMsg = await b.nextMsg("chat");
    expect(chatMsg.text).toBe("line1\nline2 ❤️‍🔥 👨‍👩‍👧‍👦 می\u200Cخواهم");

    a.send({ type: "chatReact", targetMsgId: "m1", emoji: "❤️‍🔥" });
    const reactMsg = await b.nextMsg("chatReact");
    expect(reactMsg.emoji).toBe("❤️‍🔥");

    a.send({ type: "reaction", emoji: "🤦‍♂️", avatarId: "luna", count: 1 });
    const burstMsg = await b.nextMsg("reaction");
    expect(burstMsg.emoji).toBe("🤦‍♂️");

    a.close();
    b.close();
  });

  it("revokes admin when an admin disconnects so a new joiner with the same name cannot inherit admin", async () => {
    const room = `test-admin-leave-${Math.random().toString(36).slice(2)}`;
    const host = await connect(room);
    await hello(host, { username: "Alice", hostOnly: true, claimEmpty: true });
    const bob = await connect(room);
    await hello(bob, { username: "Bob" });

    host.send({ type: "setAdmin", username: "Bob", grant: true });
    await host.nextMsg("roomControl");
    const bobRc = await bob.nextMsg("roomControl");
    expect(bobRc.roomControl.localIsAdmin).toBe(true);

    // Bob disconnects cleanly
    bob.close();
    await host.nextMsg("peerLeft");
    await host.nextMsg("participants");

    // Different user joins with Bob's name
    const newBob = await connect(room);
    const wNewBob = await hello(newBob, { username: "Bob" });
    expect(wNewBob.roomControl.localIsAdmin).toBe(false);
    expect(wNewBob.roomControl.adminUsernames).not.toContain("Bob");

    host.close();
    newBob.close();
  });

  it("isolates avatar presence rate limits from p2pSignal and replays cached avatars to new joiners", async () => {
    const room = `test-avatar-replay-${Math.random().toString(36).slice(2)}`;
    const alice = await connect(room);
    await hello(alice, { username: "Alice", claimEmpty: true });
    const bob = await connect(room);
    await hello(bob, { username: "Bob" });
    await alice.nextMsg("participants");

    // 15 rapid avatar customization updates must not hit the 12/min p2pSignal limit
    for (let i = 0; i < 15; i += 1) {
      const code = i.toString(36);
      alice.send({
        type: "p2pSignal",
        payload: `~EP2:AV:c1-1234567890${code}0000`,
      });
    }

    let lastAvatarPayload = "";
    for (let i = 0; i < 15; i += 1) {
      const sig = await bob.nextMsg("p2pSignal");
      lastAvatarPayload = sig.payload;
    }
    expect(lastAvatarPayload).toBe(`~EP2:AV:c1-1234567890${(14).toString(36)}0000`);

    // A non-avatar p2pSignal beacon still succeeds immediately afterwards
    alice.send({ type: "p2pSignal", payload: "~EP2:BC:test-beacon" });
    const beaconSig = await bob.nextMsg("p2pSignal");
    expect(beaconSig.username).toBe("Alice");
    expect(beaconSig.payload).toBe("~EP2:BC:test-beacon");

    // A late joiner immediately receives Alice's latest cached avatar payload upon hello
    const charlie = await connect(room);
    const welcomeCharlie = await hello(charlie, { username: "Charlie" });
    expect(welcomeCharlie.type).toBe("welcome");
    const replayed = await charlie.nextMsg("p2pSignal");
    expect(replayed.username).toBe("Alice");
    expect(replayed.payload).toBe(`~EP2:AV:c1-1234567890${(14).toString(36)}0000`);

    alice.close();
    bob.close();
    charlie.close();
  });

  it("caches room name updates, replays to late joiners, and clears on reset", async () => {
    const room = `test-room-name-${Math.random().toString(36).slice(2)}`;
    const alice = await connect(room);
    await hello(alice, { username: "Alice", claimEmpty: true });
    const bob = await connect(room);
    await hello(bob, { username: "Bob" });
    await alice.nextMsg("participants");

    const encodedName = "~EPN:1:TW92aWUgTmlnaHQ";
    alice.send({ type: "chat", id: "rn-1", text: encodedName, avatarId: "" });
    const liveMsg = await bob.nextMsg("chat");
    expect(liveMsg.id).toBe("rn-1");
    expect(liveMsg.username).toBe("Alice");
    expect(liveMsg.text).toBe(encodedName);

    const charlie = await connect(room);
    await hello(charlie, { username: "Charlie" });
    const replayed = await charlie.nextMsg("chat");
    expect(replayed.id).toBe("rn-sync");
    expect(replayed.username).toBe("Alice");
    expect(replayed.text).toBe(encodedName);

    alice.send({ type: "chat", id: "rn-2", text: "~EPN:1:", avatarId: "" });
    const resetMsg = await bob.nextMsg("chat");
    expect(resetMsg.id).toBe("rn-2");
    expect(resetMsg.text).toBe("~EPN:1:");

    const dave = await connect(room);
    await hello(dave, { username: "Dave" });
    await expect(dave.nextMsg("chat", 200)).rejects.toThrow(/Timed out waiting for chat message/);

    alice.close();
    bob.close();
    charlie.close();
    dave.close();
  });

  it("returns up to 12 peersPreview entries with cached avatarIds when peek is authorized", async () => {
    const room = `test-peek-avatars-${Math.random().toString(36).slice(2)}`;
    const proof = "peek-secret-avatars";
    const proofHash = await sha256Hex(proof);

    const clients = [];
    for (let i = 0; i < 13; i += 1) {
      const c = await connect(room);
      await hello(c, {
        username: `Peer${i + 1}`,
        claimEmpty: i === 0,
        peekProofHash: i === 0 ? proofHash : undefined,
      });
      if (i >= 3 && i <= 5) {
        c.send({ type: "p2pSignal", payload: `~EP2:AV:nova-${i}` });
      }
      clients.push(c);
    }

    // Ensure the last p2pSignal was processed by the DO before peeking
    await clients[12].nextMsg("p2pSignal");

    const unauthResp = await SELF.fetch(`https://epilod.test/peek?room=${encodeURIComponent(room)}`);
    const unauthJson = await unauthResp.json();
    expect(unauthJson.rooms[room].onlineCount).toBe(13);
    expect(unauthJson.rooms[room].peersPreview).toEqual([]);

    const authResp = await SELF.fetch(
      `https://epilod.test/peek?room=${encodeURIComponent(room)}&proof=${encodeURIComponent(proof)}`
    );
    const authJson = await authResp.json();
    const info = authJson.rooms[room];
    expect(info.onlineCount).toBe(13);
    expect(info.usernamesPreview).toHaveLength(12);
    expect(info.peersPreview).toHaveLength(12);
    const byName = new Map(info.peersPreview.map((p) => [p.username, p.avatarId]));
    expect(byName.get("Peer4")).toBe("nova-3");
    expect(byName.get("Peer5")).toBe("nova-4");
    expect(byName.get("Peer6")).toBe("nova-5");
    expect(byName.get("Peer7")).toBeNull();

    for (const c of clients) c.close();
  });

  it("pushes instant occupancy updates to /watch sockets on join, avatar, file, and leave", async () => {
    const room = `test-watch-${Math.random().toString(36).slice(2)}`;
    const proof = "watch-secret-123";
    const proofHash = await sha256Hex(proof);

    const watcher = await connectWatch(room, proof);
    expect(watcher.status).toBe(101);
    const initial = await watcher.nextMsg();
    expect(initial.t).toBe("occupancy");
    expect(initial.onlineCount).toBe(0);

    const alice = await connect(room);
    await hello(alice, {
      username: "Alice",
      claimEmpty: true,
      peekProofHash: proofHash,
    });
    const afterJoin = await watcher.nextMsg();
    expect(afterJoin.t).toBe("occupancy");
    expect(afterJoin.onlineCount).toBe(1);
    expect(afterJoin.peersPreview).toEqual([{ username: "Alice", avatarId: null }]);

    alice.send({ type: "p2pSignal", payload: "~EP2:AV:maya" });
    const afterAvatar = await watcher.nextMsg();
    expect(afterAvatar.peersPreview).toEqual([{ username: "Alice", avatarId: "maya" }]);

    alice.send({ type: "file", file: { name: "Severance.S02E03.mkv", duration: 2400 } });
    const afterFile = await watcher.nextMsg();
    expect(afterFile.activeMediaHint).toBe("Severance.S02E03.mkv");

    alice.close();
    const afterLeave = await watcher.nextMsg();
    expect(afterLeave.onlineCount).toBe(0);
    expect(afterLeave.peersPreview).toEqual([]);

    watcher.close();
  });
});
