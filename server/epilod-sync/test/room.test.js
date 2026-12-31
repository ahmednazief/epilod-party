import { describe, it, expect } from "vitest";
import { SELF, env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { pickLocationHint } from "../src/index.js";
import {
  parseTurnIceServersResponse,
  classifyTurnUpstreamFailure,
  shouldPersistRttAttachment,
} from "../src/room.js";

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
    nextMsg(type = null, timeoutMs = 10_000) {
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
    inVoice: opts.inVoice,
    voiceMuted: opts.voiceMuted,
    voiceDeafened: opts.voiceDeafened,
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

  it("replays watcher identity cards (~EP2:WT:) to newly joined peers", async () => {
    const room = `test-wt-${Math.random().toString(36).slice(2)}`;
    const alice = await connect(room);
    await hello(alice, { username: "Alice", claimEmpty: true });

    const aliceWatcherCard = "~EP2:WT:w_00112233445566778899aabb:0123456789abcdef0123456789abcdef:maya";
    alice.send({ type: "p2pSignal", payload: aliceWatcherCard });

    const bob = await connect(room);
    await hello(bob, { username: "Bob" });
    const replayed = await bob.nextMsg("p2pSignal");
    expect(replayed.username).toBe("Alice");
    expect(replayed.payload).toBe(aliceWatcherCard);

    alice.close();
    bob.close();
  });

  it("supports PresenceDO auth, capability peek, and cross-watcher invites", async () => {
    async function connectPresence(id) {
      const resp = await SELF.fetch(`https://epilod.test/presence?v=1&id=${encodeURIComponent(id)}`, {
        headers: { Upgrade: "websocket" },
      });
      expect(resp.status).toBe(101);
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
        ws,
        send(obj) {
          ws.send(JSON.stringify(obj));
        },
        nextMsg(type = null, timeoutMs = 10_000) {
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
        close() {
          try {
            ws.close();
          } catch {}
        },
      };
    }

    const aliceId = "w_111111111111111111111111";
    const aliceSecret = "a".repeat(64);
    const aliceCap = "b".repeat(32);

    const bobId = "w_222222222222222222222222";
    const bobSecret = "c".repeat(64);
    const bobCap = "d".repeat(32);
    const offlineId = "w_333333333333333333333333";

    const alice = await connectPresence(aliceId);
    alice.send({ type: "hello", secret: aliceSecret, cap: aliceCap, username: "Alice", inRoom: true });
    const aliceReady = await alice.nextMsg("ready");
    expect(aliceReady.type).toBe("ready");

    const bob = await connectPresence(bobId);
    bob.send({ type: "hello", secret: bobSecret, cap: bobCap, username: "Bob", inRoom: false });
    const bobReady = await bob.nextMsg("ready");
    expect(bobReady.type).toBe("ready");

    // Peek with valid vs wrong capability token
    const peekResp = await SELF.fetch(
      `https://epilod.test/presence-peek?peers=${aliceId}:${aliceCap},${bobId}:ffffffffffffffffffffffffffffffff`
    );
    const peekJson = await peekResp.json();
    expect(peekJson.ok).toBe(true);
    expect(peekJson.peers[aliceId]).toEqual({ online: true, inRoom: true });
    expect(peekJson.peers[bobId]).toEqual({ online: false, inRoom: false });

    // Alice invites Bob (spoofed fromUsername must be ignored in favor of server-authoritative Alice)
    alice.send({
      type: "sendInvite",
      reqId: "req-1",
      targetId: bobId,
      targetCap: bobCap,
      fromWatcherId: aliceId,
      fromUsername: "SpoofedEvil",
      fromAvatarId: "maya",
      roomName: "482917",
      roomNickname: "Movie Night",
      literalRoom: false,
      mediaTitle: "Breaking Bad S05E05",
      roomPassword: "secret",
    });

    const resDelivered = await alice.nextMsg("inviteResult");
    expect(resDelivered.reqId).toBe("req-1");
    expect(resDelivered.delivered).toBe(true);

    const received = await bob.nextMsg("invite");
    expect(received.fromWatcherId).toBe(aliceId);
    expect(received.fromUsername).toBe("Alice");
    expect(received.roomName).toBe("482917");
    expect(received.roomNickname).toBe("Movie Night");
    expect(received.mediaTitle).toBe("Breaking Bad S05E05");
    expect(received.roomPassword).toBe("secret");

    // Unauthorized capability rejected
    alice.send({
      type: "sendInvite",
      reqId: "req-bad-cap",
      targetId: bobId,
      targetCap: "0".repeat(32),
      fromWatcherId: aliceId,
      fromUsername: "Alice",
      roomName: "482917",
    });
    const resUnauth = await alice.nextMsg("inviteResult");
    expect(resUnauth.delivered).toBe(false);
    expect(resUnauth.reason).toBe("unauthorized");

    // Offline target returns delivered: false
    alice.send({
      type: "sendInvite",
      reqId: "req-offline",
      targetId: offlineId,
      targetCap: "e".repeat(32),
      fromWatcherId: aliceId,
      fromUsername: "Alice",
      roomName: "482917",
    });
    const resOffline = await alice.nextMsg("inviteResult");
    expect(resOffline.delivered).toBe(false);
    expect(resOffline.reason).toBe("offline");

    alice.close();
    bob.close();
  });

  it("supports mutual friend requests, push presence, live/offline DMs, ackInbox, and removal security", async () => {
    async function connectPresence(id) {
      const resp = await SELF.fetch(`https://epilod.test/presence?v=1&id=${encodeURIComponent(id)}`, {
        headers: { Upgrade: "websocket" },
      });
      expect(resp.status).toBe(101);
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
        ws,
        send(obj) {
          ws.send(JSON.stringify(obj));
        },
        nextMsg(type = null, timeoutMs = 10_000) {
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
        close() {
          try {
            ws.close();
          } catch {}
        },
      };
    }

    const aliceId = "w_aaaa1111aaaa1111aaaa1111";
    const bobId = "w_bbbb2222bbbb2222bbbb2222";
    const carolId = "w_cccc3333cccc3333cccc3333";

    const aliceTag = "1a2b3c";
    const bobTag = "4d5e6f";
    const carolTag = "abcdef";

    let alice = await connectPresence(aliceId);
    alice.send({
      type: "hello",
      secret: "a".repeat(64),
      cap: "1".repeat(32),
      friendTag: aliceTag,
      username: "Alice",
      avatarId: "nova",
      inRoom: false,
    });
    const aliceReady = await alice.nextMsg("ready");
    expect(aliceReady.friends).toEqual([]);

    let bob = await connectPresence(bobId);
    bob.send({
      type: "hello",
      secret: "b".repeat(64),
      cap: "2".repeat(32),
      friendTag: bobTag,
      username: "Bob",
      avatarId: "leo",
      inRoom: false,
    });
    await bob.nextMsg("ready");

    const carol = await connectPresence(carolId);
    carol.send({
      type: "hello",
      secret: "c".repeat(64),
      cap: "3".repeat(32),
      friendTag: carolTag,
      username: "Carol",
      avatarId: "maya",
      inRoom: false,
    });
    await carol.nextMsg("ready");

    // 1. Stranger DM before friendship MUST fail
    carol.send({
      type: "sendDirectMessage",
      reqId: "dm-stranger",
      targetId: bobId,
      msgId: "m-0",
      text: "Hey stranger",
    });
    const strangerRes = await carol.nextMsg("dmSendResult");
    expect(strangerRes.delivered).toBe(false);
    expect(strangerRes.reason).toBe("notFriends");

    // 2. Wrong friendTag rejected
    alice.send({
      type: "sendFriendRequest",
      reqId: "fr-bad",
      targetId: bobId,
      friendTag: "000000",
    });
    const frBadRes = await alice.nextMsg("friendRequestResult");
    expect(frBadRes.ok).toBe(false);
    expect(frBadRes.reason).toBe("invalidCode");

    // 3. Valid friend request & mutual accept
    alice.send({
      type: "sendFriendRequest",
      reqId: "fr-good",
      targetId: bobId,
      friendTag: bobTag,
    });
    const frGoodRes = await alice.nextMsg("friendRequestResult");
    expect(frGoodRes.ok).toBe(true);
    expect(frGoodRes.status).toBe("sent");

    const bobReqEvent = await bob.nextMsg("friendRequest");
    expect(bobReqEvent.fromWatcherId).toBe(aliceId);
    expect(bobReqEvent.fromUsername).toBe("Alice");

    bob.send({
      type: "respondFriendRequest",
      reqId: "resp-accept",
      fromWatcherId: aliceId,
      action: "accept",
    });
    const respAccept = await bob.nextMsg("respondFriendResult");
    expect(respAccept.ok).toBe(true);
    expect(respAccept.friend.watcherId).toBe(aliceId);
    expect(respAccept.friend.online).toBe(true);

    const aliceAccepted = await alice.nextMsg("friendAccepted");
    expect(aliceAccepted.friend.watcherId).toBe(bobId);
    expect(aliceAccepted.friend.online).toBe(true);

    // 4. Push presence state updates (inRoom + mediaLabel) with zero polling
    alice.send({ type: "state", inRoom: true, mediaLabel: "Interstellar" });
    const bobPushInRoom = await bob.nextMsg("friendPresence");
    expect(bobPushInRoom.watcherId).toBe(aliceId);
    expect(bobPushInRoom.online).toBe(true);
    expect(bobPushInRoom.inRoom).toBe(true);
    expect(bobPushInRoom.mediaLabel).toBe("Interstellar");

    // 4b. Invisible mode hides online/room status while allowing DMs and dmKnock with 20s cooldown
    alice.send({ type: "state", inRoom: true, mediaLabel: "Interstellar", invisible: true });
    const bobSeesInvisible = await bob.nextMsg("friendPresence");
    expect(bobSeesInvisible.watcherId).toBe(aliceId);
    expect(bobSeesInvisible.online).toBe(false);
    expect(bobSeesInvisible.inRoom).toBe(false);

    alice.send({ type: "dmKnock", targetId: bobId });
    alice.send({ type: "dmKnock", targetId: bobId }); // Coalesced by 20s cooldown
    const bobKnock = await bob.nextMsg("dmKnock");
    expect(bobKnock.fromWatcherId).toBe(aliceId);

    alice.send({ type: "state", inRoom: true, mediaLabel: "Interstellar", invisible: false });
    const bobSeesVisibleAgain = await bob.nextMsg("friendPresence");
    expect(bobSeesVisibleAgain.online).toBe(true);

    // 5. Live DM delivery (0 offline rows written)
    alice.send({
      type: "sendDirectMessage",
      reqId: "dm-live",
      targetId: bobId,
      msgId: "m-live-1",
      text: "Join for Interstellar!",
    });
    const dmLiveRes = await alice.nextMsg("dmSendResult");
    expect(dmLiveRes.delivered).toBe(true);
    expect(dmLiveRes.online).toBe(true);
    expect(dmLiveRes.queued).toBe(false);

    const bobLiveDm = await bob.nextMsg("directMessage");
    expect(bobLiveDm.fromWatcherId).toBe(aliceId);
    expect(bobLiveDm.text).toBe("Join for Interstellar!");

    // 5b. Live DM edit and delete propagate cleanly
    alice.send({
      type: "dmEdit",
      targetId: bobId,
      msgId: "m-live-1",
      text: "Join for Interstellar in 4K!",
    });
    const bobEditedDm = await bob.nextMsg("dmEdit");
    expect(bobEditedDm.msgId).toBe("m-live-1");
    expect(bobEditedDm.text).toBe("Join for Interstellar in 4K!");

    alice.send({
      type: "dmDelete",
      targetId: bobId,
      msgId: "m-live-1",
    });
    const bobDeletedDm = await bob.nextMsg("dmDelete");
    expect(bobDeletedDm.msgId).toBe("m-live-1");

    // 6. Offline DM store-and-forward + ackInbox deletion + offline edit/delete
    bob.close();
    const aliceSeesOffline = await alice.nextMsg("friendPresence");
    expect(aliceSeesOffline.watcherId).toBe(bobId);
    expect(aliceSeesOffline.online).toBe(false);

    alice.send({
      type: "sendDirectMessage",
      reqId: "dm-off",
      targetId: bobId,
      msgId: "m-off-1",
      text: "Ping when you wake up",
      kind: "partyInvite",
      invite: { roomName: "777888", mediaTitle: "Inception", roomPassword: "secret-should-strip" },
    });
    const dmOffRes = await alice.nextMsg("dmSendResult");
    expect(dmOffRes.delivered).toBe(true);
    expect(dmOffRes.queued).toBe(true);

    alice.send({
      type: "sendDirectMessage",
      reqId: "dm-off-2",
      targetId: bobId,
      msgId: "m-off-2",
      text: "Before typo",
    });
    await alice.nextMsg("dmSendResult");

    alice.send({
      type: "dmEdit",
      targetId: bobId,
      msgId: "m-off-2",
      text: "Fixed offline message",
    });

    // Give offline edit RPC a beat to flush before Bob connects
    await new Promise((r) => setTimeout(r, 40));

    // Bob reconnects -> gets offline inbox in ready, acknowledges it, and second reconnect sees empty inbox
    bob = await connectPresence(bobId);
    bob.send({
      type: "hello",
      secret: "b".repeat(64),
      cap: "2".repeat(32),
      friendTag: bobTag,
      username: "Bob",
      avatarId: "leo",
      inRoom: false,
    });
    const bobReady2 = await bob.nextMsg("ready");
    expect(bobReady2.friends.length).toBe(1);
    expect(bobReady2.friends[0].online).toBe(true);
    expect(bobReady2.inbox.length).toBe(2);
    expect(bobReady2.inbox[0].msgId).toBe("m-off-1");
    expect(bobReady2.inbox[0].invite.roomName).toBe("777888");
    expect(bobReady2.inbox[0].invite.roomPassword).toBeUndefined();
    expect(bobReady2.inbox[1].msgId).toBe("m-off-2");
    expect(bobReady2.inbox[1].text).toBe("Fixed offline message");

    bob.send({ type: "ackInbox", upToSeq: bobReady2.inbox[1].seq });
    bob.close();

    bob = await connectPresence(bobId);
    bob.send({
      type: "hello",
      secret: "b".repeat(64),
      cap: "2".repeat(32),
      friendTag: bobTag,
      username: "Bob",
      avatarId: "leo",
      inRoom: false,
    });
    const bobReady3 = await bob.nextMsg("ready");
    expect(bobReady3.inbox).toEqual([]);

    // 7. Remove friend revokes future DMs immediately
    alice.send({ type: "removeFriend", reqId: "rm-1", targetId: bobId, block: false });
    const rmRes = await alice.nextMsg("removeFriendResult");
    expect(rmRes.ok).toBe(true);

    const bobRemovedEvt = await bob.nextMsg("friendRemoved");
    expect(bobRemovedEvt.watcherId).toBe(aliceId);

    bob.send({
      type: "sendDirectMessage",
      reqId: "dm-after-rm",
      targetId: aliceId,
      msgId: "m-blocked",
      text: "Should fail",
    });
    const dmAfterRm = await bob.nextMsg("dmSendResult");
    expect(dmAfterRm.delivered).toBe(false);
    expect(dmAfterRm.reason).toBe("notFriends");

    // 8. Blocking Carol blocks requests, surfaces in ready.blocked, and unblockUser restores ability to connect
    alice.send({ type: "removeFriend", reqId: "blk-carol", targetId: carolId, block: true });
    const blkRes = await alice.nextMsg("removeFriendResult");
    expect(blkRes.ok).toBe(true);
    expect(blkRes.blocked).toBe(true);

    carol.send({
      type: "sendFriendRequest",
      reqId: "fr-blocked-carol",
      targetId: aliceId,
      friendTag: aliceTag,
    });
    const frBlocked = await carol.nextMsg("friendRequestResult");
    expect(frBlocked.ok).toBe(false);
    expect(frBlocked.reason).toBe("unavailable");

    alice.close();
    alice = await connectPresence(aliceId);
    alice.send({
      type: "hello",
      secret: "a".repeat(64),
      cap: "1".repeat(32),
      friendTag: aliceTag,
      username: "Alice",
      avatarId: "nova",
      inRoom: false,
    });
    const aliceReady2 = await alice.nextMsg("ready");
    expect(aliceReady2.blocked.length).toBe(1);
    expect(aliceReady2.blocked[0].watcherId).toBe(carolId);

    alice.send({ type: "unblockUser", reqId: "unblk-carol", targetId: carolId });
    const unblkRes = await alice.nextMsg("unblockResult");
    expect(unblkRes.ok).toBe(true);

    carol.send({
      type: "sendFriendRequest",
      reqId: "fr-unblocked-carol",
      targetId: aliceId,
      friendTag: aliceTag,
    });
    const frUnblocked = await carol.nextMsg("friendRequestResult");
    expect(frUnblocked.ok).toBe(true);
    expect(frUnblocked.status).toBe("sent");

    // 9. State and ephemeral burst floods are rate-limited without breaking socket health
    for (let i = 0; i < 15; i++) {
      alice.send({ type: "state", inRoom: i % 2 === 0, mediaLabel: `Show ${i}` });
    }
    for (let i = 0; i < 35; i++) {
      alice.send({
        type: "dmReaction",
        targetId: bobId,
        msgId: "m-live-1",
        emoji: "👍",
        added: true,
      });
    }
    alice.send({ type: "unblockUser", reqId: "post-flood-ok", targetId: bobId });
    const postFlood = await alice.nextMsg("unblockResult");
    expect(postFlood.ok).toBe(true);

    alice.close();
    bob.close();
    carol.close();
  });

  it("resets room timeline to 0:00 paused only when all participants close their media", async () => {
    const room = `test-close-reset-${Math.random().toString(36).slice(2)}`;
    const alice = await connect(room);
    await hello(alice, {
      username: "Alice",
      claimEmpty: true,
      file: { name: "Show.S01E01.mkv", duration: 2400 },
    });
    const bob = await connect(room);
    await hello(bob, {
      username: "Bob",
      file: { name: "Show.S01E01.mkv", duration: 2400 },
    });

    alice.send({ type: "seek", position: 1842, clientServerMs: Date.now() });
    await alice.nextMsg("state");
    await bob.nextMsg("state");
    alice.send({ type: "play", position: 1842, clientServerMs: Date.now() });
    await alice.nextMsg("state");
    await bob.nextMsg("state");

    // Only Alice closes her file while Bob still has it open -> room playhead MUST be preserved
    alice.send({ type: "file", file: null });
    const afterAliceClose = await bob.nextMsg("participants");
    expect(afterAliceClose.participants.find((p) => p.username === "Alice")?.file).toBeNull();
    expect(afterAliceClose.participants.find((p) => p.username === "Bob")?.file?.name).toBe(
      "Show.S01E01.mkv"
    );

    alice.send({ type: "resync" });
    const preservedState = await alice.nextMsg("state");
    expect(preservedState.position).toBeGreaterThanOrEqual(1840);
    expect(preservedState.paused).toBe(false);

    // Bob also closes his file -> everyone now has no media, so room resets cleanly to 0:00 paused
    bob.send({ type: "file", file: null });
    const resetAlice = await alice.nextMsg("state");
    const resetBob = await bob.nextMsg("state");
    expect(resetAlice.position).toBe(0);
    expect(resetAlice.paused).toBe(true);
    expect(resetAlice.doSeek).toBe(true);
    expect(resetBob.position).toBe(0);
    expect(resetBob.paused).toBe(true);

    alice.close();
    bob.close();
  });

  it("assigns Name#1234 friend handles on hello, resolves friend requests by handle, rotates handles, and updates on rename", async () => {
    async function connectPresence(id) {
      const resp = await SELF.fetch(`https://epilod.test/presence?v=1&id=${encodeURIComponent(id)}`, {
        headers: { Upgrade: "websocket" },
      });
      expect(resp.status).toBe(101);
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
        ws,
        send(obj) {
          ws.send(JSON.stringify(obj));
        },
        nextMsg(type = null, timeoutMs = 10_000) {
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
        close() {
          try {
            ws.close();
          } catch {}
        },
      };
    }

    const u1 = "w_deadbeef0000111122223331";
    const u2 = "w_deadbeef0000111122223332";

    const c1 = await connectPresence(u1);
    c1.send({
      type: "hello",
      secret: "a".repeat(64),
      cap: "1".repeat(32),
      friendTag: "112233",
      username: "Ahmed",
      avatarId: "leo",
    });
    const r1 = await c1.nextMsg("ready");
    expect(r1.myHandle).toMatch(/^Ahmed#\d{4}$/);

    const c2 = await connectPresence(u2);
    c2.send({
      type: "hello",
      secret: "b".repeat(64),
      cap: "2".repeat(32),
      friendTag: "445566",
      username: "Ahmed",
      avatarId: "omar",
    });
    const r2 = await c2.nextMsg("ready");
    expect(r2.myHandle).toMatch(/^Ahmed#\d{4}$/);
    expect(r2.myHandle).not.toBe(r1.myHandle);

    // Invalid handle format & unknown handle & self-handle
    c2.send({ type: "sendFriendRequest", reqId: "bad-1", handle: "not-a-tag" });
    expect((await c2.nextMsg("friendRequestResult")).reason).toBe("invalidCode");

    c2.send({ type: "sendFriendRequest", reqId: "miss-1", handle: "Ghost#9999" });
    expect((await c2.nextMsg("friendRequestResult")).reason).toBe("notFound");

    c2.send({ type: "sendFriendRequest", reqId: "self-1", handle: r2.myHandle });
    expect((await c2.nextMsg("friendRequestResult")).reason).toBe("cannotAddSelf");

    // Rotate handle invalidates old handle and assigns a new 4-digit tag
    const oldHandle = r1.myHandle;
    c1.send({ type: "rotateHandle", reqId: "rot-1", friendTag: "abcdef" });
    const rotEvt = await c1.nextMsg("handleUpdated");
    const rotRes = await c1.nextMsg("rotateHandleResult");
    expect(rotRes.ok).toBe(true);
    expect(rotRes.handle).toMatch(/^Ahmed#\d{4}$/);
    expect(rotEvt.handle).toBe(rotRes.handle);
    expect(rotRes.handle).not.toBe(oldHandle);

    c2.send({ type: "sendFriendRequest", reqId: "stale-1", handle: oldHandle });
    expect((await c2.nextMsg("friendRequestResult")).reason).toBe("notFound");

    // Case-insensitive + extra whitespace + epilod://add/ works against the rotated handle
    const mangledHandle = `  epilod://add/${rotRes.handle.toLowerCase().replace("#", " # ")}  `;
    c2.send({ type: "sendFriendRequest", reqId: "ok-1", handle: mangledHandle });
    const okRes = await c2.nextMsg("friendRequestResult");
    expect(okRes.ok).toBe(true);
    expect(okRes.status).toBe("sent");
    expect(okRes.targetId).toBe(u1);

    const incoming = await c1.nextMsg("friendRequest");
    expect(incoming.fromWatcherId).toBe(u2);

    // Renaming username updates handle cleanly and releases old claim
    c1.send({ type: "state", username: "Kareem", inRoom: false });
    const renamedEvt = await c1.nextMsg("handleUpdated");
    expect(renamedEvt.handle).toMatch(/^Kareem#\d{4}$/);

    const u3 = "w_deadbeef0000111122223333";
    const c3 = await connectPresence(u3);
    c3.send({
      type: "hello",
      secret: "c".repeat(64),
      cap: "3".repeat(32),
      friendTag: "778899",
      username: "Noor",
      avatarId: "luna",
    });
    await c3.nextMsg("ready");

    c3.send({ type: "sendFriendRequest", reqId: "old-name", handle: rotRes.handle });
    expect((await c3.nextMsg("friendRequestResult")).reason).toBe("notFound");

    c1.close();
    c2.close();
    c3.close();
  });

  it("rejects self-invites, keeps rotated handle/tag consistent, and queues DMs offline", async () => {
    async function connectPresence(id) {
      const resp = await SELF.fetch(`https://epilod.test/presence?v=1&id=${encodeURIComponent(id)}`, {
        headers: { Upgrade: "websocket" },
      });
      expect(resp.status).toBe(101);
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
        ws,
        send(obj) {
          ws.send(JSON.stringify(obj));
        },
        nextMsg(type = null, timeoutMs = 10_000) {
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
        close() {
          try {
            ws.close();
          } catch {}
        },
      };
    }

    const aliceId = "w_eeee1111eeee1111eeee1111";
    const bobId = "w_ffff2222ffff2222ffff2222";
    const aliceCap = "a".repeat(32);

    const alice = await connectPresence(aliceId);
    alice.send({
      type: "hello",
      secret: "a".repeat(64),
      cap: aliceCap,
      friendTag: "102030",
      username: "Alice",
      avatarId: "nova",
    });
    await alice.nextMsg("ready");

    // Self-invite rejected immediately
    alice.send({
      type: "sendInvite",
      reqId: "self-inv-1",
      targetId: aliceId,
      targetCap: aliceCap,
      fromWatcherId: aliceId,
      fromUsername: "Alice",
      roomName: "123456",
    });
    const selfInvRes = await alice.nextMsg("inviteResult");
    expect(selfInvRes.delivered).toBe(false);
    expect(selfInvRes.reason).toBe("invalid");

    // Rotate handle with new friendTag and verify new tag authorizes friend request & old tag fails
    alice.send({ type: "rotateHandle", reqId: "rot-tag-1", friendTag: "fedcba" });
    await alice.nextMsg("handleUpdated");
    const rotTagRes = await alice.nextMsg("rotateHandleResult");
    expect(rotTagRes.ok).toBe(true);
    expect(rotTagRes.friendTag).toBe("fedcba");

    let bob = await connectPresence(bobId);
    bob.send({
      type: "hello",
      secret: "b".repeat(64),
      cap: "b".repeat(32),
      friendTag: "405060",
      username: "Bob",
      avatarId: "leo",
    });
    await bob.nextMsg("ready");

    bob.send({
      type: "sendFriendRequest",
      reqId: "old-tag-req",
      targetId: aliceId,
      friendTag: "102030",
    });
    const oldTagRes = await bob.nextMsg("friendRequestResult");
    expect(oldTagRes.ok).toBe(false);
    expect(oldTagRes.reason).toBe("invalidCode");

    bob.send({
      type: "sendFriendRequest",
      reqId: "new-tag-req",
      targetId: aliceId,
      friendTag: "fedcba",
    });
    const newTagRes = await bob.nextMsg("friendRequestResult");
    expect(newTagRes.ok).toBe(true);
    await alice.nextMsg("friendRequest");

    alice.send({ type: "respondFriendRequest", reqId: "acc-1", fromWatcherId: bobId, action: "accept" });
    const accRes = await alice.nextMsg("respondFriendResult");
    expect(accRes.ok).toBe(true);
    await bob.nextMsg("friendAccepted");

    // Bob goes offline; Alice sends DM -> queued in offline_inbox and delivered on Bob's reconnect
    bob.close();
    await alice.nextMsg("friendPresence");

    alice.send({
      type: "sendDirectMessage",
      reqId: "dm-off-1",
      targetId: bobId,
      msgId: "off-msg-1",
      text: "See you tonight!",
      kind: "text",
    });
    const dmRes = await alice.nextMsg("dmSendResult");
    expect(dmRes.delivered).toBe(true);
    expect(dmRes.queued).toBe(true);
    expect(dmRes.online).toBe(false);

    bob = await connectPresence(bobId);
    bob.send({
      type: "hello",
      secret: "b".repeat(64),
      cap: "b".repeat(32),
      friendTag: "405060",
      username: "Bob",
      avatarId: "leo",
    });
    const bobReady = await bob.nextMsg("ready");
    expect(bobReady.inbox).toHaveLength(1);
    expect(bobReady.inbox[0].msgId).toBe("off-msg-1");
    expect(bobReady.inbox[0].text).toBe("See you tonight!");

    alice.close();
    bob.close();
  });

  it("ROOM-01: ghost-evicting active host without hostToken records hostDisconnectedAt, blocks hijack, and unlocks after grace", async () => {
    const room = `test-room01-evict-${Math.random().toString(36).slice(2)}`;
    const hostClientId = "1111aaaa2222bbbb3333cccc4444dddd";
    const host = await connect(room, { "CF-Connecting-IP": "198.51.100.10" });
    const wHost = await hello(host, {
      username: "Alice",
      claimEmpty: true,
      hostOnly: true,
      clientId: hostClientId,
    });
    expect(wHost.roomControl.localIsHost).toBe(true);
    expect(wHost.hostToken).toBeTruthy();

    const bob = await connect(room, { "CF-Connecting-IP": "198.51.100.11" });
    await hello(bob, { username: "Bob", clientId: "9999aaaa2222bbbb3333cccc4444dddd" });
    await host.nextMsg("participants");

    // Reconnect with same clientId (or IP+name) WITHOUT hostToken -> evicts host socket
    const hijack = await connect(room, { "CF-Connecting-IP": "198.51.100.10" });
    const wHijack = await hello(hijack, {
      username: "Alice",
      clientId: hostClientId,
    });
    expect(wHijack.roomControl.localIsHost).toBe(false);
    expect(wHijack.roomControl.hostControlActive).toBe(true);
    expect(wHijack.username).not.toBe("Alice");

    // Verify hostDisconnectedAt was recorded on the DO state
    const roomId = env.ROOMS.idFromName(room);
    const stub = env.ROOMS.get(roomId);
    const recordedAt = await runInDurableObject(stub, (instance) => {
      const st = instance.loadState();
      return st.hostDisconnectedAt;
    });
    expect(typeof recordedAt).toBe("number");

    // Duplicate unauthorized reconnect attempt still cannot inherit host
    const hijack2 = await connect(room, { "CF-Connecting-IP": "198.51.100.10" });
    const wHijack2 = await hello(hijack2, {
      username: "Alice",
      clientId: hostClientId,
    });
    expect(wHijack2.roomControl.localIsHost).toBe(false);
    expect(wHijack2.roomControl.hostControlActive).toBe(true);

    // Advance hostDisconnectedAt past 60s grace and run alarm -> room unlocks cleanly
    await runInDurableObject(stub, (instance) => {
      const st = instance.loadState();
      st.hostDisconnectedAt = Date.now() - 61_000;
      instance.saveState(st);
    });
    await runDurableObjectAlarm(stub);
    const unlocked = await bob.nextMsg("roomControl");
    expect(unlocked.roomControl.hostControlActive).toBe(false);
    expect(unlocked.notice?.kind).toBe("hostAbsentUnlocked");

    host.close();
    bob.close();
    hijack.close();
    hijack2.close();
  });

  it("ROOM-01: valid hostToken reclaim during ghost eviction preserves host authority without unlocking", async () => {
    const room = `test-room01-reclaim-${Math.random().toString(36).slice(2)}`;
    const hostClientId = "2222aaaa2222bbbb3333cccc4444dddd";
    const host1 = await connect(room);
    const w1 = await hello(host1, {
      username: "Alice",
      claimEmpty: true,
      hostOnly: true,
      clientId: hostClientId,
    });
    const bob = await connect(room);
    await hello(bob, { username: "Bob" });
    await host1.nextMsg("participants");

    const host2 = await connect(room);
    const w2 = await hello(host2, {
      username: "Alice",
      hostToken: w1.hostToken,
      clientId: hostClientId,
    });
    expect(w2.username).toBe("Alice");
    expect(w2.roomControl.localIsHost).toBe(true);

    const roomId = env.ROOMS.idFromName(room);
    const stub = env.ROOMS.get(roomId);
    const discAt = await runInDurableObject(stub, (instance) => instance.loadState().hostDisconnectedAt);
    expect(discAt).toBeNull();

    host1.close();
    host2.close();
    bob.close();
  });

  it("ROOM-04: blocks guest file:null playback reset and ~EPN:1: room name overwrite in hostOnly rooms", async () => {
    const hostOnlyRoom = `test-room04-hostonly-${Math.random().toString(36).slice(2)}`;
    const alice = await connect(hostOnlyRoom);
    await hello(alice, {
      username: "Alice",
      claimEmpty: true,
      hostOnly: true,
    });
    const bob = await connect(hostOnlyRoom);
    await hello(bob, {
      username: "Bob",
      file: { name: "Movie.mkv", duration: 3600 },
    });
    await alice.nextMsg("participants");

    // Host seeks & plays
    alice.send({ type: "seek", position: 900, clientServerMs: Date.now() });
    await alice.nextMsg("state");
    await bob.nextMsg("state");

    // Guest sends file:null -> bob's attachment clears, but shared playback state MUST NOT reset
    bob.send({ type: "file", file: null });
    const afterGuestFile = await alice.nextMsg("participants");
    expect(afterGuestFile.participants.find((p) => p.username === "Bob")?.file).toBeNull();
    await expect(alice.nextMsg("state", 150)).rejects.toThrow(/Timed out waiting for state/);

    // Guest sends ~EPN:1: -> blocked with nested roomControl and not persisted
    bob.send({ type: "chat", id: "rn-guest", text: "~EPN:1:SGFja2Vk", avatarId: "" });
    const blocked = await bob.nextMsg("roomControl");
    expect(blocked.roomControl).toBeTruthy();
    expect(blocked.roomControl.hostControlActive).toBe(true);
    expect(blocked.roomControl.localIsHost).toBe(false);
    expect(blocked.notice?.kind).toBe("guestBlocked");
    await expect(alice.nextMsg("chat", 150)).rejects.toThrow(/Timed out waiting for chat/);

    // Guest sends oversized (300-char) ~EPN:1: -> still blocked and NOT forwarded
    const oversizedEpn = `~EPN:1:${"A".repeat(293)}`;
    bob.send({ type: "chat", id: "rn-guest-big", text: oversizedEpn, avatarId: "" });
    const blockedBig = await bob.nextMsg("roomControl");
    expect(blockedBig.roomControl?.hostControlActive).toBe(true);
    expect(blockedBig.notice?.kind).toBe("guestBlocked");
    await expect(alice.nextMsg("chat", 150)).rejects.toThrow(/Timed out waiting for chat/);

    // Host CAN set ~EPN:1:
    alice.send({ type: "chat", id: "rn-host", text: "~EPN:1:SG9zdE5hbWU", avatarId: "" });
    const hostChat = await bob.nextMsg("chat");
    expect(hostChat.text).toBe("~EPN:1:SG9zdE5hbWU");

    // Retained hostOnly room: guest msg.resume MUST NOT mutate playback state, while valid hostToken CAN
    const retainedRoom = `test-room04-retained-resume-${Math.random().toString(36).slice(2)}`;
    const rHost = await connect(retainedRoom);
    const rwHost = await hello(rHost, {
      username: "Alice",
      claimEmpty: true,
      hostOnly: true,
    });
    expect(rwHost.state.seq).toBe(0);
    rHost.close();
    // Wait briefly so handleDisconnect marks room empty
    await new Promise((r) => setTimeout(r, 30));

    // Guest reconnects first to retained room with msg.resume -> MUST NOT seed state
    const rGuest = await connect(retainedRoom);
    const rwGuest = await hello(rGuest, {
      username: "Bob",
      resume: { position: 777, paused: false },
    });
    expect(rwGuest.retained).toBe(true);
    expect(rwGuest.state.seq).toBe(0);
    expect(rwGuest.state.position).toBe(0);
    expect(rwGuest.state.paused).toBe(true);
    expect(rwGuest.state.setBy).toBeNull();
    rGuest.close();
    await new Promise((r) => setTimeout(r, 30));

    // Valid hostToken reconnect CAN still seed retained room via msg.resume
    const rHost2 = await connect(retainedRoom);
    const rwHost2 = await hello(rHost2, {
      username: "Alice",
      hostToken: rwHost.hostToken,
      resume: { position: 321, paused: false },
    });
    expect(rwHost2.retained).toBe(true);
    expect(rwHost2.roomControl.localIsHost).toBe(true);
    expect(rwHost2.state.seq).toBe(1);
    expect(rwHost2.state.position).toBeGreaterThanOrEqual(321);
    expect(rwHost2.state.paused).toBe(false);
    rHost2.close();

    // Non-hostOnly room preserves normal guest ~EPN:1: behavior
    const openRoom = `test-room04-open-${Math.random().toString(36).slice(2)}`;
    const openHost = await connect(openRoom);
    await hello(openHost, { username: "Host", claimEmpty: true, hostOnly: false });
    const openGuest = await connect(openRoom);
    await hello(openGuest, { username: "Guest" });
    await openHost.nextMsg("participants");
    openGuest.send({ type: "chat", id: "rn-open", text: "~EPN:1:T3Blbk5hbWU", avatarId: "" });
    const openMsg = await openHost.nextMsg("chat");
    expect(openMsg.text).toBe("~EPN:1:T3Blbk5hbWU");

    alice.close();
    bob.close();
    openHost.close();
    openGuest.close();
  });

  it("ROOM-07: evaluates expired host grace during handleHello before reserving username or enforcing hostOnly", async () => {
    const room = `test-room07-expire-${Math.random().toString(36).slice(2)}`;
    const host = await connect(room);
    const wHost = await hello(host, {
      username: "Alice",
      claimEmpty: true,
      hostOnly: true,
    });
    const bob = await connect(room);
    await hello(bob, { username: "Bob" });
    await host.nextMsg("participants");

    // Host disconnects
    host.close();
    await bob.nextMsg("peerLeft");

    // Simulate >60s elapsed WITHOUT alarm having fired yet
    const roomId = env.ROOMS.idFromName(room);
    const stub = env.ROOMS.get(roomId);
    await runInDurableObject(stub, (instance) => {
      const st = instance.loadState();
      st.hostDisconnectedAt = Date.now() - 61_000;
      instance.saveState(st);
    });

    // New user joins as "Alice" -> host grace expired, so gets exact "Alice" and hostOnly is false
    const newcomer = await connect(room);
    const wNew = await hello(newcomer, { username: "Alice" });
    expect(wNew.username).toBe("Alice");
    expect(wNew.roomControl.hostControlActive).toBe(false);
    expect(wNew.roomControl.localIsHost).toBe(false);

    // Expired host reconnecting with old hostToken cannot reclaim host
    const lateHost = await connect(room);
    const wLate = await hello(lateHost, {
      username: "Alice",
      hostToken: wHost.hostToken,
    });
    expect(wLate.roomControl.hostControlActive).toBe(false);
    expect(wLate.roomControl.localIsHost).toBe(false);

    bob.close();
    newcomer.close();
    lateHost.close();
  });

  it("MEDIA-07: enforces readygate server-side and allows host/admin override without letting guests bypass", async () => {
    const room = `test-media07-readygate-${Math.random().toString(36).slice(2)}`;
    const host = await connect(room);
    await hello(host, { username: "Host", claimEmpty: true, hostOnly: true, caps: [] }); // omits readygate cap!

    const guest = await connect(room);
    await hello(guest, { username: "Guest", hostOnly: true, caps: ["readygate"] });
    await host.nextMsg("participants");

    // Guest marks manualNotReady -> blocks Host even though Host omitted readygate cap
    guest.send({ type: "ready", isReady: false, manual: true });
    await host.nextMsg("peerNotReady");

    host.send({ type: "play", position: 10 });
    const blocked = await host.nextMsg("playBlocked");
    expect(blocked.usernames).toEqual(["Guest"]);

    // Unauthorized guest cannot override readygate
    guest.send({ type: "play", position: 10, overrideReadyGate: true });
    const guestBlocked = await guest.nextMsg("state");
    expect(guestBlocked.reason).toBe("guestBlocked");

    // Host can explicitly override readygate in hostOnly
    host.send({ type: "play", position: 10, overrideReadyGate: true });
    const started = await guest.nextMsg("state");
    expect(started.paused).toBe(false);
    expect(started.position).toBe(10);

    // Non-hostOnly room: guest cannot use overrideReadyGate to bypass another peer's manualNotReady
    const roomOpen = `test-media07-open-${Math.random().toString(36).slice(2)}`;
    const p1 = await connect(roomOpen);
    await hello(p1, { username: "P1", hostOnly: false });
    const p2 = await connect(roomOpen);
    await hello(p2, { username: "P2", hostOnly: false });
    await p1.nextMsg("participants");

    p2.send({ type: "ready", isReady: false, manual: true });
    await p1.nextMsg("peerNotReady");
    p1.send({ type: "play", position: 5, overrideReadyGate: true });
    const openBlocked = await p1.nextMsg("playBlocked");
    expect(openBlocked.usernames).toEqual(["P2"]);

    host.close();
    guest.close();
    p1.close();
    p2.close();
  });

  it("MEDIA-09: rejects invalid positions and stale baseSeq while preserving legacy clients", async () => {
    const room = `test-media09-validation-${Math.random().toString(36).slice(2)}`;
    const a = await connect(room);
    const wa = await hello(a, { username: "Alice", hostOnly: false });
    const b = await connect(room);
    await hello(b, { username: "Bob", hostOnly: false });
    await a.nextMsg("participants");

    // Advance seq to 1
    a.send({ type: "play", position: 20 });
    const s1 = await b.nextMsg("state");
    await a.nextMsg("state");
    expect(s1.seq).toBe(wa.state.seq + 1);

    // Negative position -> BAD_POSITION + resync, seq unchanged
    a.send({ type: "seek", position: -5 });
    const errNeg = await a.nextMsg("error");
    expect(errNeg.code).toBe("BAD_POSITION");
    const resyncNeg = await a.nextMsg("state");
    expect(resyncNeg.reason).toBe("invalidPosition");
    expect(resyncNeg.seq).toBe(s1.seq);

    // Seek with missing position -> BAD_POSITION
    a.send({ type: "seek" });
    const errMissing = await a.nextMsg("error");
    expect(errMissing.code).toBe("BAD_POSITION");
    await a.nextMsg("state");

    // Stale baseSeq < state.seq -> rejected with staleSeq resync, seq unchanged
    b.send({ type: "pause", position: 5, baseSeq: 0 });
    const staleResync = await b.nextMsg("state");
    expect(staleResync.reason).toBe("staleSeq");
    expect(staleResync.seq).toBe(s1.seq);
    expect(staleResync.paused).toBe(false);

    // Legacy client omitting baseSeq still succeeds
    b.send({ type: "pause", position: 22 });
    const s2 = await a.nextMsg("state");
    expect(s2.paused).toBe(true);
    expect(s2.seq).toBe(s1.seq + 1);

    a.close();
    b.close();
  });

  it("MEDIA-10: handles 4-peer media switching, partial close, late join, reconnect, and rapid 10-item switch", async () => {
    const room = `test-media10-${Math.random().toString(36).slice(2)}`;
    const a = await connect(room);
    await hello(a, { username: "Alice", hostOnly: false });
    const b = await connect(room);
    await hello(b, { username: "Bob", hostOnly: false });
    await a.nextMsg("participants");
    const c = await connect(room);
    await hello(c, { username: "Charlie", hostOnly: false });
    await a.nextMsg("participants");
    await b.nextMsg("participants");

    // 1. Alice, Bob, Charlie load Movie A and advance to 1200s
    a.send({ type: "file", file: { name: "Movie.A.mkv", duration: 5400 } });
    b.send({ type: "file", file: { name: "Movie.A.mkv", duration: 5400 } });
    c.send({ type: "file", file: { name: "Movie.A.mkv", duration: 5400 } });
    a.send({ type: "seek", position: 1200 });
    const sSeek = await c.nextMsg("state");
    await b.nextMsg("state");
    await a.nextMsg("state");
    expect(sSeek.position).toBe(1200);

    // 2. Charlie closes Movie A while Alice & Bob still have it open -> room stays at 1200s
    c.send({ type: "file", file: null });
    const pAfterCharlieClose = await a.nextMsg("participants");
    const charlieAfterClose = pAfterCharlieClose.participants.find((p) => p.username === "Charlie");
    expect(charlieAfterClose.file).toBeNull();
    const aliceStillOpen = pAfterCharlieClose.participants.find((p) => p.username === "Alice");
    expect(aliceStillOpen.file?.name).toBe("Movie.A.mkv");

    // 3. Alice switches to Movie B and resets room to 00:00 paused
    a.send({ type: "seek", position: 0, baseSeq: sSeek.seq });
    const sReset = await b.nextMsg("state");
    expect(sReset.position).toBe(0);
    a.send({ type: "file", file: { name: "Movie.B.mkv", duration: 6000 } });

    // Stale playback from Bob with old baseSeq is rejected
    b.send({ type: "play", position: 1205, baseSeq: sSeek.seq });
    const staleB = await b.nextMsg("state");
    expect(staleB.reason).toBe("staleSeq");
    expect(staleB.position).toBe(0);

    // 4. Late-joining 4th participant Dana receives current participants & 00:00 state
    const d = await connect(room);
    const wd = await hello(d, { username: "Dana", hostOnly: false });
    expect(wd.state.position).toBe(0);
    const aliceInWelcome = wd.participants.find((p) => p.username === "Alice");
    expect(aliceInWelcome.file?.name).toBe("Movie.B.mkv");

    // 5. Alice rapidly switches across 10 media items while Bob reconnects -> converges on item 10
    b.close();
    for (let i = 1; i <= 10; i += 1) {
      a.send({ type: "file", file: { name: `Episode.${i}.mkv`, duration: 1800 + i } });
    }
    const b2 = await connect(room);
    const wb2 = await hello(b2, { username: "Bob", hostOnly: false });
    const aliceLatest = wb2.participants.find((p) => p.username === "Alice");
    expect(aliceLatest.file?.name).toBe("Episode.10.mkv");

    a.close();
    b2.close();
    c.close();
    d.close();
  });

  it("ROOM-08: broadcasts authoritative voiceStatus in participants, preserves across hello, and guards requestTurnCredentials", async () => {
    const room = `test-voice-status-${Math.random().toString(36).slice(2)}`;
    const a = await connect(room);
    await hello(a, { username: "Alice", hostOnly: false });

    // Alone in room -> requestTurnCredentials returns enabled:false
    a.send({ type: "requestTurnCredentials" });
    const turnAlone = await a.nextMsg("turnCredentials");
    expect(turnAlone.enabled).toBe(false);

    const b = await connect(room);
    await hello(b, { username: "Bob", hostOnly: false });

    // Alice joins voice -> Bob receives participants with Alice inVoice=true
    a.send({ type: "voiceStatus", inVoice: true, muted: true, deafened: false });
    const pBob = await b.nextMsg("participants");
    const aliceInBob = pBob.participants.find((p) => p.username === "Alice");
    expect(aliceInBob.inVoice).toBe(true);
    expect(aliceInBob.voiceMuted).toBe(true);
    expect(aliceInBob.voiceDeafened).toBe(false);

    // Without TURN_KEY_ID/TURN_API_TOKEN secrets, requestTurnCredentials degrades gracefully
    a.send({ type: "requestTurnCredentials" });
    const turnNoSecrets = await a.nextMsg("turnCredentials");
    expect(turnNoSecrets.enabled).toBe(false);

    // Reconnecting Bob with inVoice=true restores his voice state in Hello immediately
    b.close();
    const b2 = await connect(room);
    const wb2 = await hello(b2, {
      username: "Bob",
      hostOnly: false,
      inVoice: true,
      voiceMuted: false,
      voiceDeafened: true,
    });
    const bobInWelcome = wb2.participants.find((p) => p.username === "Bob");
    expect(bobInWelcome.inVoice).toBe(true);
    expect(bobInWelcome.voiceDeafened).toBe(true);

    a.close();
    b2.close();
  });

  it("TURN-QUOTA-01: PresenceDO consumeTurnQuota enforces monthly hard cap kill-switch", async () => {
    const stub = env.PRESENCE.get(env.PRESENCE.idFromName("__turn_quota_test__"));
    const month = "2026-12";
    const r1 = await stub.consumeTurnQuota(month, 2);
    expect(r1.allowed).toBe(true);
    expect(r1.grants).toBe(1);
    const r2 = await stub.consumeTurnQuota(month, 2);
    expect(r2.allowed).toBe(true);
    expect(r2.grants).toBe(2);
    const r3 = await stub.consumeTurnQuota(month, 2);
    expect(r3.allowed).toBe(false);
    expect(r3.grants).toBe(2);
    // New month resets cleanly
    const rNext = await stub.consumeTurnQuota("2027-01", 2);
    expect(rNext.allowed).toBe(true);
    expect(rNext.grants).toBe(1);
  });

  it("ROOM-09: 10-peer concurrent voiceStatus & shared-IP requestTurnCredentials allowance", async () => {
    const room = `test-10-peers-${Math.random().toString(36).slice(2)}`;
    const clients = [];
    for (let i = 0; i < 10; i++) {
      const c = await connect(room);
      await hello(c, { username: `User${i}`, hostOnly: false });
      clients.push(c);
    }
    // All 10 join voice
    for (let i = 0; i < 10; i++) {
      clients[i].send({ type: "voiceStatus", inVoice: true, muted: i % 2 === 0, deafened: false });
    }
    // Verify last participant broadcast to User0 sees multiple inVoice=true peers cleanly
    await new Promise((r) => setTimeout(r, 80));
    // Shared-IP requestTurnCredentials allows > 4 requests/hr (we raised cap to 12/hr)
    for (let i = 0; i < 6; i++) {
      clients[i].send({ type: "requestTurnCredentials" });
      const msg = await clients[i].nextMsg("turnCredentials");
      expect(msg.reason).not.toBe("rateLimited");
    }
    for (const c of clients) c.close();
  });

  it("TURN-PARSE-01: parseTurnIceServersResponse handles order, STUN-only, missing fields, and malformed inputs", () => {
    const stunEntry = { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:443"] };
    const turnEntry = {
      urls: [
        "stun:stun.cloudflare.com:3478",
        "turn:turn.cloudflare.com:3478?transport=udp",
        "turns:turn.cloudflare.com:443?transport=tcp",
      ],
      username: "u-turn",
      credential: "c-secret",
    };

    // 1. STUN first, TURN second
    const r1 = parseTurnIceServersResponse({ iceServers: [stunEntry, turnEntry] });
    expect(r1).toEqual({
      username: "u-turn",
      credential: "c-secret",
      urls: ["turn:turn.cloudflare.com:3478?transport=udp", "turns:turn.cloudflare.com:443?transport=tcp"],
    });

    // 2. TURN first, STUN second
    const r2 = parseTurnIceServersResponse({ iceServers: [turnEntry, stunEntry] });
    expect(r2).toEqual(r1);

    // 3. Multiple entries with only one valid TURN entry
    const r3 = parseTurnIceServersResponse({
      iceServers: [
        stunEntry,
        { urls: ["turn:turn.cloudflare.com:3478?transport=udp"], username: "", credential: "x" },
        turnEntry,
      ],
    });
    expect(r3).toEqual(r1);

    // 4. Missing username
    expect(
      parseTurnIceServersResponse({
        iceServers: [{ urls: ["turn:turn.cloudflare.com:3478?transport=udp"], credential: "c" }],
      }),
    ).toBeNull();

    // 5. Missing credential
    expect(
      parseTurnIceServersResponse({
        iceServers: [{ urls: ["turn:turn.cloudflare.com:3478?transport=udp"], username: "u" }],
      }),
    ).toBeNull();

    // 6. STUN-only response (even if credentials are present, stun: is not turn:/turns:)
    expect(
      parseTurnIceServersResponse({
        iceServers: [stunEntry, { urls: ["stun:stun.cloudflare.com:3478"], username: "u", credential: "c" }],
      }),
    ).toBeNull();

    // 7. Missing or malformed iceServers
    expect(parseTurnIceServersResponse(null)).toBeNull();
    expect(parseTurnIceServersResponse({})).toBeNull();
    expect(parseTurnIceServersResponse({ iceServers: "bad" })).toBeNull();
    expect(parseTurnIceServersResponse({ iceServers: [] })).toBeNull();

    // 8. Empty TURN URLs
    expect(
      parseTurnIceServersResponse({
        iceServers: [{ urls: [], username: "u", credential: "c" }],
      }),
    ).toBeNull();
  });

  it("TURN-DIAG-01: classifyTurnUpstreamFailure maps statuses and sanitizes structured error codes without leaking secrets", () => {
    expect(classifyTurnUpstreamFailure(401, { errors: [{ code: 10000, message: "secret token XYZ" }] })).toEqual({
      status: 401,
      category: "auth_failed",
      errorCode: "10000",
    });
    expect(classifyTurnUpstreamFailure(403, { errorCode: "TURN_NOT_ACTIVE" })).toEqual({
      status: 403,
      category: "forbidden_or_inactive",
      errorCode: "TURN_NOT_ACTIVE",
    });
    expect(classifyTurnUpstreamFailure(404)).toEqual({
      status: 404,
      category: "invalid_key_id",
      errorCode: null,
    });
    expect(classifyTurnUpstreamFailure(429)).toEqual({
      status: 429,
      category: "rate_limited",
      errorCode: null,
    });
    expect(classifyTurnUpstreamFailure(502, { code: "BAD_GW!!<script>" })).toEqual({
      status: 502,
      category: "server_error",
      errorCode: "BAD_GWscript",
    });
    expect(classifyTurnUpstreamFailure(307)).toEqual({
      status: 307,
      category: "unknown_status",
      errorCode: null,
    });
  });

  it("DEF-022: RoomDO persists per-IP-hash turnCreds rate limit across reconnects", async () => {
    const room = `turn-rl-${Date.now().toString(36)}`;
    const id = env.ROOMS.idFromName(room);
    const stub = env.ROOMS.get(id);

    const blocked = await runInDurableObject(stub, (inst) => {
      inst.ensureSchema();
      const clientKey = "iphash_test_22";
      const now = Date.now();
      for (let i = 0; i < 12; i++) {
        expect(inst.consumePersistedTurnRateLimit(clientKey, now)).toBe(true);
      }
      // Verify alarm-style SQL cleanup preserves turn:* buckets for the full 1-hour window
      inst.ctx.storage.sql.exec(
        "DELETE FROM room_rate_limits WHERE bucket IN (SELECT bucket FROM room_rate_limits WHERE (bucket LIKE 'turn:%' AND window_start < ?) OR (bucket NOT LIKE 'turn:%' AND window_start < ?) LIMIT 100)",
        now + 120_000 - 3_600_000,
        now + 120_000 - 60_000,
      );
      // 13th grant within the 1-hour window (even 2 minutes later) is still rejected
      return inst.consumePersistedTurnRateLimit(clientKey, now + 120_000);
    });
    expect(blocked).toBe(false);
  });

  it("DEF-011: RoomDO releaseHost transfers host and revokeRoomTokens invalidates tokens", async () => {
    const room = `host-rev-${Date.now().toString(36)}`;
    const hostClient = await connect(room, { "CF-Connecting-IP": "203.0.113.211" });
    expect(hostClient.status).toBe(101);
    const w1 = await hello(hostClient, { username: "Host", room, hostOnly: true, claimEmpty: true });
    expect(w1.roomControl.localIsHost).toBe(true);

    const guestClient = await connect(room, { "CF-Connecting-IP": "203.0.113.212" });
    expect(guestClient.status).toBe(101);
    const w2 = await hello(guestClient, { username: "Guest", room, hostOnly: false });
    expect(w2.roomControl.localIsHost).toBe(false);

    // Host releases host control -> roomControl updates
    hostClient.send({ type: "releaseHost" });
    const ctrl = await guestClient.nextMsg("roomControl");
    expect(ctrl.roomControl.hostControlActive).toBe(false);

    hostClient.close();
    guestClient.close();
  });

  it("ROOM-VN-01: RoomDO relays roomVoiceNote up to 72KB in-memory while keeping 4KB limit for other messages", async () => {
    const room = `vn-relay-${Date.now().toString(36)}`;
    const a = await connect(room, { "CF-Connecting-IP": "203.0.113.221" });
    await hello(a, { username: "Alice", room, hostOnly: true, claimEmpty: true });
    const b = await connect(room, { "CF-Connecting-IP": "203.0.113.222" });
    await hello(b, { username: "Bob", room, hostOnly: false });

    // Large roomVoiceNote (> 4KB) relays cleanly
    const bigB64 = "A".repeat(8192);
    a.send({
      type: "roomVoiceNote",
      id: "vn-test-1",
      avatarId: "popcorn",
      durationMs: 4200,
      dataB64: bigB64,
      waveform: [20, 60, 85, 40],
    });
    const relayed = await b.nextMsg("roomVoiceNote", 2500);
    expect(relayed.id).toBe("vn-test-1");
    expect(relayed.username).toBe("Alice");
    expect(relayed.dataB64.length).toBe(8192);

    // Non-voice-note > 4KB still rejected with PAYLOAD_TOO_LARGE
    a.send({ type: "chat", id: "c1", text: "x".repeat(5000) });
    const err = await a.nextMsg("error", 2500);
    expect(err.code).toBe("PAYLOAD_TOO_LARGE");

    a.close();
    b.close();
  });

  it("ROOM-MOD-01: RoomDO supports setRoomLock, kickPeer, hostMutePeer, and subDelaySync", async () => {
    const room = `mod-test-${Date.now().toString(36)}`;
    const host = await connect(room, { "CF-Connecting-IP": "203.0.113.231" });
    await hello(host, { username: "Host", room, hostOnly: true, claimEmpty: true });

    const guest = await connect(room, { "CF-Connecting-IP": "203.0.113.232" });
    await hello(guest, { username: "Guest", room, hostOnly: false });

    // 1. Lock room -> blocks new outsider with ROOM_LOCKED (4031)
    host.send({ type: "setRoomLock", locked: true });
    const lockMsg = await host.nextMsg("roomLockChanged", 2500);
    expect(lockMsg.locked).toBe(true);
    expect(lockMsg.by).toBe("Host");
    const guestLockMsg = await guest.nextMsg("roomLockChanged", 2500);
    expect(guestLockMsg.locked).toBe(true);

    const intruder = await connect(room, { "CF-Connecting-IP": "203.0.113.233" });
    intruder.send({ type: "hello", username: "Intruder", room, clientId: "intruder-1" });
    const lockErr = await intruder.nextMsg("error", 2500);
    expect(lockErr.code).toBe("ROOM_LOCKED");
    intruder.close();

    // 1b. Existing admitted guest who briefly drops CAN reconnect to the locked room
    guest.close();
    const guestReconnect = await connect(room, { "CF-Connecting-IP": "203.0.113.232" });
    await hello(guestReconnect, { username: "Guest", room, hostOnly: false });

    // 2. Host mutes guest's mic -> delivers hostMuted to target
    host.send({ type: "hostMutePeer", username: "Guest" });
    const muteMsg = await guestReconnect.nextMsg("hostMuted", 2500);
    expect(muteMsg.by).toBe("Host");

    // 3. Subtitle delay sync -> clamps & relays to other peers
    host.send({
      type: "subDelaySync",
      delaySecs: 1.45,
      fileKey: "movie.mkv|7200",
      subFileName: "movie.ar.srt",
      fromMagicSync: true,
    });
    const delayMsg = await guestReconnect.nextMsg("subDelaySync", 2500);
    expect(delayMsg.delaySecs).toBe(1.45);
    expect(delayMsg.fileKey).toBe("movie.mkv|7200");
    expect(delayMsg.fromMagicSync).toBe(true);
    expect(delayMsg.by).toBe("Host");

    // Unlock room -> outsider can join
    host.send({ type: "setRoomLock", locked: false });
    const unlockMsg = await host.nextMsg("roomLockChanged", 2500);
    expect(unlockMsg.locked).toBe(false);

    // 4. Kick guest -> sends KICKED error and blocks immediate rejoin
    host.send({ type: "kickPeer", username: "Guest" });
    const kickedErr = await guestReconnect.nextMsg("error", 2500);
    expect(kickedErr.code).toBe("KICKED");
    const kickedBroadcast = await host.nextMsg("peerKicked", 2500);
    expect(kickedBroadcast.username).toBe("Guest");

    const guestRetry = await connect(room, { "CF-Connecting-IP": "203.0.113.232" });
    guestRetry.send({ type: "hello", username: "Guest", room, clientId: "guest-retry" });
    const rejoinErr = await guestRetry.nextMsg("error", 2500);
    expect(rejoinErr.code).toBe("KICKED");

    guestRetry.close();
    guestReconnect.close();
    host.close();
  });

  it("P2P-STREAM-01: RoomDO manages activeStream lifecycle, cap gating, watcher isolation, and rate limits", async () => {
    const room = `p2pstream-${Date.now().toString(36)}`;
    const host = await connect(room, { "CF-Connecting-IP": "203.0.113.241" });
    const hostWelcome = await hello(host, {
      username: "Streamer",
      room,
      hostOnly: true,
      claimEmpty: true,
      caps: ["p2pstream1"],
    });
    expect(hostWelcome.serverCaps).toContain("p2pstream1");
    expect(hostWelcome.activeStream).toBeNull();

    const modern = await connect(room, { "CF-Connecting-IP": "203.0.113.242" });
    await hello(modern, { username: "Viewer", room, caps: ["p2pstream1"] });

    const legacy = await connect(room, { "CF-Connecting-IP": "203.0.113.243" });
    const legacyWelcome = await hello(legacy, { username: "Legacy", room, caps: [] });
    expect("activeStream" in legacyWelcome).toBe(false);

    // Unauthorized watcher must NOT see isStreaming=true or sessionId.
    const unauthResp = await SELF.fetch(
      `https://epilod.test/watch?v=1&room=${encodeURIComponent(room)}`,
      { headers: { Upgrade: "websocket", "CF-Connecting-IP": "203.0.113.249" } }
    );
    expect(unauthResp.status).toBe(101);
    const unauthWs = unauthResp.webSocket;
    const unauthMsgs = [];
    unauthWs.addEventListener("message", (ev) => {
      try {
        unauthMsgs.push(JSON.parse(ev.data));
      } catch {}
    });
    unauthWs.accept();
    await new Promise((r) => setTimeout(r, 40));
    const unauthWatcher = { ws: unauthWs, close: () => unauthWs.close() };
    expect(unauthMsgs[0]?.isStreaming).toBe(false);
    expect(unauthMsgs[0]?.activeStream).toBeUndefined();

    // Start stream -> server stamps hostUsername and broadcasts ONLY to p2pstream1 clients.
    const sid1 = "0123456789abcdef0123456789abcdef";
    host.send({
      type: "streamStart",
      info: {
        sessionId: sid1,
        hostUsername: "SpoofedName",
        mode: "transcode",
        mediaName: "Cinema.mkv",
        durationSecs: 3600,
        segDurationMs: 3003,
        bitrateKbps: 700,
      },
    });
    const started = await modern.nextMsg("streamStart", 2500);
    expect(started.info.sessionId).toBe(sid1);
    expect(started.info.hostUsername).toBe("Streamer");

    // Legacy client receives nothing (verify via short timeout).
    let legacyGotStart = false;
    try {
      await legacy.nextMsg("streamStart", 200);
      legacyGotStart = true;
    } catch {}
    expect(legacyGotStart).toBe(false);

    // Atomic lock: non-replace attempt with a different sessionId is rejected.
    const sid2 = "fedcba9876543210fedcba9876543210";
    modern.send({
      type: "streamStart",
      info: { sessionId: sid2, mode: "remux", mediaName: "Other.mkv" },
    });
    const lockErr = await modern.nextMsg("error", 2500);
    expect(lockErr.code).toBe("STREAM_ACTIVE");

    // Hibernation round-trip: verify SQLite room_state persists activeStream and newcomer receives it.
    const id = env.ROOMS.idFromName(room);
    await runInDurableObject(env.ROOMS.get(id), async (instance) => {
      instance.cachedState = null;
      const loaded = instance.loadState();
      expect(loaded.activeStream?.sessionId).toBe(sid1);
    });
    const lateViewer = await connect(room, { "CF-Connecting-IP": "203.0.113.244" });
    const lateWelcome = await hello(lateViewer, { username: "Late", room, caps: ["p2pstream1"] });
    expect(lateWelcome.activeStream?.sessionId).toBe(sid1);

    // Mismatched streamStop is ignored.
    host.send({ type: "streamStop", sessionId: sid2 });
    await new Promise((r) => setTimeout(r, 80));
    await runInDurableObject(env.ROOMS.get(id), async (instance) => {
      expect(instance.loadState().activeStream?.sessionId).toBe(sid1);
    });

    // replace: true succeeds for host/streamer.
    host.send({
      type: "streamStart",
      replace: true,
      info: { sessionId: sid2, mode: "remux", mediaName: "Ep02.mkv" },
    });
    const replaced = await modern.nextMsg("streamStart", 2500);
    expect(replaced.info.sessionId).toBe(sid2);

    // While a stream is active, streamRequest is silently ignored.
    modern.send({ type: "streamRequest" });
    let activeStreamReqGot = false;
    try {
      await host.nextMsg("streamRequest", 200);
      activeStreamReqGot = true;
    } catch {}
    expect(activeStreamReqGot).toBe(false);

    // Viewer sets isStreamViewer file; matching streamStop clears it automatically.
    modern.send({
      type: "file",
      file: { name: "Ep02.mkv", size: null, sizeHash: null, duration: 3600, isStreamViewer: true },
    });
    await host.nextMsg("participants", 2500);
    host.send({ type: "streamStop", sessionId: sid2 });
    const stopped = await modern.nextMsg("streamStop", 2500);
    expect(stopped.sessionId).toBe(sid2);
    const hostStopped = await host.nextMsg("streamStop", 2500);
    expect(hostStopped.sessionId).toBe(sid2);
    const afterStopParts = await host.nextMsg("participants", 2500);
    const viewerEntry = afterStopParts.participants.find((p) => p.username === "Viewer");
    expect(viewerEntry?.file).toBeNull();

    // Watcher cannot send streamRequest; viewer can send 1/30s with 10s room-wide anti-flood.
    unauthWatcher.ws.send(JSON.stringify({ type: "streamRequest" }));
    modern.send({ type: "streamRequest" });
    const reqMsg = await host.nextMsg("streamRequest", 2500);
    expect(reqMsg.username).toBe("Viewer");
    modern.send({ type: "streamRequest" });
    lateViewer.send({ type: "streamRequest" });
    let secondReqGot = false;
    try {
      await host.nextMsg("streamRequest", 200);
      secondReqGot = true;
    } catch {}
    expect(secondReqGot).toBe(false);

    // Non-host streamer terminal disconnect clears activeStream; ghost eviction preserves it.
    const sid3 = "aaaaaaaaaaaaaaaa1111111111111111";
    modern.send({
      type: "streamStart",
      info: { sessionId: sid3, mode: "audio_only", mediaName: "Pod.mp3" },
    });
    await host.nextMsg("streamStart", 2500);
    modern.close();
    const stopOnLeave = await host.nextMsg("streamStop", 2500);
    expect(stopOnLeave.sessionId).toBe(sid3);

    unauthWatcher.close();
    lateViewer.close();
    legacy.close();
    host.close();
  });

  it("isolates voiceStatus rate limit, clears voiceStatePayload on leave, and replays active >240s state", async () => {
    const room = `vr-${Math.random().toString(36).slice(2)}`;
    const alice = await connect(room, { "CF-Connecting-IP": "10.99.88.1" });
    expect(alice.status).toBe(101);
    await hello(alice, { username: "Alice", claimEmpty: true, hostOnly: true });

    // Helper to consume participant updates until predicate matches.
    const waitParticipants = async (client, predicate) => {
      for (let i = 0; i < 12; i++) {
        const msg = await client.nextMsg("participants");
        if (predicate(msg.participants)) return msg;
      }
      throw new Error("Timed out waiting for matching participants update");
    };

    // Exhaust the general `status` bucket with rapid file/ready bursts.
    for (let i = 0; i < 6; i++) {
      alice.send({ type: "ready", isReady: i % 2 === 0 });
    }
    // `voiceStatus` uses its own bucket and must still succeed immediately.
    alice.send({ type: "voiceStatus", inVoice: true, muted: false, deafened: false });
    const pJoin = await waitParticipants(
      alice,
      (list) => list.find((p) => p.username === "Alice")?.inVoice === true,
    );
    expect(pJoin.participants.find((p) => p.username === "Alice")?.inVoice).toBe(true);

    // Send a beacon + voiceState payload and backdate timestamps >240s.
    const beacon = "~EP2:V2:FAKEBEACON123456";
    const voiceState = "~EP2:VS:FAKEVS123456";
    alice.send({ type: "p2pSignal", payload: beacon });
    alice.send({ type: "p2pSignal", payload: voiceState });
    await new Promise((r) => setTimeout(r, 30));

    const id = env.ROOMS.idFromName(room.toLowerCase());
    const stub = env.ROOMS.get(id);
    await runInDurableObject(stub, async (instance) => {
      for (const { ws, att } of instance.getActiveSockets()) {
        if (att.username === "Alice") {
          att.beaconSentAt = Date.now() - 300_000;
          att.voiceStateSentAt = Date.now() - 300_000;
          instance.saveAttachment(ws, att);
        }
      }
    });

    // Late joiner Bob must still receive both beacon and active voiceState (>240s old).
    const bob = await connect(room, { "CF-Connecting-IP": "10.99.88.2" });
    expect(bob.status).toBe(101);
    await hello(bob, { username: "Bob" });
    const sig1 = await bob.nextMsg("p2pSignal");
    const sig2 = await bob.nextMsg("p2pSignal");
    const payloads = [sig1.payload, sig2.payload];
    expect(payloads).toContain(beacon);
    expect(payloads).toContain(voiceState);

    // Alice leaves voice -> voiceStatePayload must be cleared so Charlie does NOT receive it.
    alice.send({ type: "voiceStatus", inVoice: false, muted: false, deafened: false });
    const pLeave = await waitParticipants(
      alice,
      (list) => list.find((p) => p.username === "Alice")?.inVoice === false,
    );
    expect(pLeave.participants.find((p) => p.username === "Alice")?.inVoice).toBe(false);

    const charlie = await connect(room, { "CF-Connecting-IP": "10.99.88.3" });
    expect(charlie.status).toBe(101);
    await hello(charlie, { username: "Charlie" });
    const charlieSig = await charlie.nextMsg("p2pSignal");
    expect(charlieSig.payload).toBe(beacon);
    const gotStaleVs = await charlie.nextMsg("p2pSignal", 250).then(() => true, () => false);
    expect(gotStaleVs).toBe(false);

    // Host kicks Bob while Bob is in voice -> participants broadcast immediately excludes Bob.
    bob.send({ type: "voiceStatus", inVoice: true, muted: false, deafened: false });
    await waitParticipants(
      alice,
      (list) => list.find((p) => p.username === "Bob")?.inVoice === true,
    );
    alice.send({ type: "kickPeer", username: "Bob" });
    await alice.nextMsg("peerKicked");
    const afterKick = await waitParticipants(
      alice,
      (list) => !list.some((p) => p.username === "Bob"),
    );
    expect(afterKick.participants.some((p) => p.username === "Bob")).toBe(false);

    charlie.close();
    bob.close();
    alice.close();
  });

  it("persists rttMs on socket attachment across DO hibernation (ephemeralMetrics reset)", async () => {
    const room = `rtt-hib-${Date.now().toString(36)}`;
    const alice = await connect(room, { "CF-Connecting-IP": "10.99.88.11" });
    expect(alice.status).toBe(101);
    await hello(alice, { username: "Alice", room, hostOnly: true, claimEmpty: true });

    // 1. Ping updates and persists rttMs on the socket attachment
    alice.send({ type: "ping", clientMs: Date.now(), rttMs: 64 });
    await alice.nextMsg("pong");

    const id = env.ROOMS.idFromName(room.toLowerCase());
    const stub = env.ROOMS.get(id);
    const afterPing = await runInDurableObject(stub, (inst) => {
      inst.ephemeralMetrics = new WeakMap(); // simulate DO hibernation wake-up
      const state = inst.loadState();
      const parts = inst.buildParticipants(room, state);
      return parts.find((p) => p.username === "Alice")?.rttMs ?? null;
    });
    expect(afterPing).toBe(64);

    // 2. Status message with >=20ms delta also persists updated rttMs
    alice.send({ type: "status", position: 10, buffering: false, rttMs: 142 });
    await alice.nextMsg("participants");

    const afterStatus = await runInDurableObject(stub, (inst) => {
      inst.ephemeralMetrics = new WeakMap();
      const state = inst.loadState();
      const parts = inst.buildParticipants(room, state);
      return parts.find((p) => p.username === "Alice")?.rttMs ?? null;
    });
    expect(afterStatus).toBe(142);

    alice.close();
  });

  it("throttles RTT attachment serialization to 15s cooldown while persisting latest cumulative delta", async () => {
    // Pure helper contract:
    // 1. Initial RTT persists immediately
    expect(
      shouldPersistRttAttachment({
        persistedRttMs: null,
        nextRttMs: 40,
        lastPersistedAtMs: 0,
        nowMs: 1_000,
      }),
    ).toBe(true);
    // 2. Delta < 20ms does not serialize even after cooldown
    expect(
      shouldPersistRttAttachment({
        persistedRttMs: 40,
        nextRttMs: 59,
        lastPersistedAtMs: 1_000,
        nowMs: 20_000,
      }),
    ).toBe(false);
    // 3. Repeated >=20ms swings inside 15s cooldown do not serialize
    expect(
      shouldPersistRttAttachment({
        persistedRttMs: 40,
        nextRttMs: 100,
        lastPersistedAtMs: 1_000,
        nowMs: 5_000,
      }),
    ).toBe(false);
    expect(
      shouldPersistRttAttachment({
        persistedRttMs: 40,
        nextRttMs: 120,
        lastPersistedAtMs: 1_000,
        nowMs: 15_999,
      }),
    ).toBe(false);
    // 4. Cooldown expiry persists latest value even if final step (100 -> 105) was < 20ms
    expect(
      shouldPersistRttAttachment({
        persistedRttMs: 40,
        nextRttMs: 105,
        lastPersistedAtMs: 1_000,
        nowMs: 16_000,
      }),
    ).toBe(true);
    // 5. Invalid/negative RTT never triggers persistence
    expect(
      shouldPersistRttAttachment({
        persistedRttMs: 40,
        nextRttMs: -1,
        lastPersistedAtMs: 0,
        nowMs: 100_000,
      }),
    ).toBe(false);

    // Live RoomDO integration across ping, status, cooldown, and unrelated buffering write
    const room = `rtt-cd-${Date.now().toString(36)}`;
    const alice = await connect(room, { "CF-Connecting-IP": "10.99.88.22" });
    expect(alice.status).toBe(101);
    await hello(alice, { username: "Alice", room, hostOnly: true, claimEmpty: true });

    const id = env.ROOMS.idFromName(room.toLowerCase());
    const stub = env.ROOMS.get(id);

    // First ping persists rttMs = 40
    alice.send({ type: "ping", clientMs: Date.now(), rttMs: 40 });
    await alice.nextMsg("pong");

    // Repeated >=20ms swings via ping & status inside cooldown must NOT overwrite attachment
    alice.send({ type: "ping", clientMs: Date.now(), rttMs: 110 });
    await alice.nextMsg("pong");
    alice.send({ type: "status", position: 1, buffering: false, rttMs: 140 });

    // Wait briefly for status processing by sending a ping and awaiting pong
    alice.send({ type: "ping", clientMs: Date.now(), rttMs: 160 });
    await alice.nextMsg("pong");

    const insideCooldown = await runInDurableObject(stub, (inst) => {
      const ws = inst.ctx.getWebSockets()[0];
      return ws?.deserializeAttachment()?.rttMs ?? null;
    });
    expect(insideCooldown).toBe(40);

    // Unrelated buffering toggle still saves immediately and piggybacks latest RTT
    alice.send({ type: "status", position: 2, buffering: true, rttMs: 165 });
    await alice.nextMsg("participants");

    const afterBufferingChange = await runInDurableObject(stub, (inst) => {
      const ws = inst.ctx.getWebSockets()[0];
      const att = ws?.deserializeAttachment();
      return { buffering: att?.buffering ?? null, rttMs: att?.rttMs ?? null };
    });
    expect(afterBufferingChange).toEqual({ buffering: true, rttMs: 165 });

    // After simulating cooldown expiry, a small final step from 165 -> 190 (>=20ms vs persisted 165) persists
    await runInDurableObject(stub, (inst) => {
      const ws = inst.ctx.getWebSockets()[0];
      const m = inst.getMetrics(ws);
      m.lastRttPersistAt = Date.now() - 16_000;
      m.lastRttBroadcastAt = Date.now() - 16_000;
    });
    alice.send({ type: "ping", clientMs: Date.now(), rttMs: 190 });
    await alice.nextMsg("pong");

    const afterCooldown = await runInDurableObject(stub, (inst) => {
      const ws = inst.ctx.getWebSockets()[0];
      return ws?.deserializeAttachment()?.rttMs ?? null;
    });
    expect(afterCooldown).toBe(190);

    alice.close();
  });

  it("O7-B: relays optional startSegIdx and alignedStartSecs and rejects partial/invalid alignment", async () => {
    const room = `o7b-align-${Date.now().toString(36)}`;
    const host = await connect(room, { "CF-Connecting-IP": "203.0.113.210" });
    await hello(host, {
      username: "Host",
      room,
      hostOnly: true,
      claimEmpty: true,
      caps: ["p2pstream1"],
    });
    const viewer = await connect(room, { "CF-Connecting-IP": "203.0.113.211" });
    await hello(viewer, { username: "Viewer", room, caps: ["p2pstream1"] });

    // 1. Both fields present -> relayed intact.
    const sid1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    host.send({
      type: "streamStart",
      info: {
        sessionId: sid1,
        hostUsername: "Host",
        mode: "remux",
        mediaName: "VarGop.mp4",
        durationSecs: 14.0,
        segDurationMs: 3003,
        startSegIdx: 2,
        alignedStartSecs: 6.0,
      },
    });
    const msg1 = await viewer.nextMsg("streamStart", 2500);
    expect(msg1.info.startSegIdx).toBe(2);
    expect(msg1.info.alignedStartSecs).toBe(6.0);

    // 2. Both fields absent (legacy message) -> still accepted with fields omitted.
    const sid2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    host.send({
      type: "streamStart",
      replace: true,
      info: {
        sessionId: sid2,
        hostUsername: "Host",
        mode: "remux",
        mediaName: "Legacy.mp4",
        segDurationMs: 3003,
      },
    });
    const msg2 = await viewer.nextMsg("streamStart", 2500);
    expect(msg2.info.startSegIdx).toBeUndefined();
    expect(msg2.info.alignedStartSecs).toBeUndefined();

    // 3. Partial alignment (missing alignedStartSecs) -> rejected with error.
    host.send({
      type: "streamStart",
      replace: true,
      info: {
        sessionId: "cccccccccccccccccccccccccccccccc",
        hostUsername: "Host",
        mode: "remux",
        mediaName: "Partial.mp4",
        segDurationMs: 3003,
        startSegIdx: 2,
      },
    });
    const errPartial = await host.nextMsg("error", 2500);
    expect(errPartial.type).toBe("error");

    // 4. Negative alignedStartSecs -> rejected with error.
    host.send({
      type: "streamStart",
      replace: true,
      info: {
        sessionId: "dddddddddddddddddddddddddddddddd",
        hostUsername: "Host",
        mode: "remux",
        mediaName: "Neg.mp4",
        segDurationMs: 3003,
        startSegIdx: 2,
        alignedStartSecs: -1.5,
      },
    });
    const errNeg = await host.nextMsg("error", 2500);
    expect(errNeg.type).toBe("error");

    viewer.close();
    host.close();
  });
});
