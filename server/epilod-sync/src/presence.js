import { DurableObject } from "cloudflare:workers";

const TEXT_ENCODER = new TextEncoder();
const MAX_PRESENCE_MSG_BYTES = 8192;
const MAX_WATCHER_CONNECTIONS = 8;
const MAX_FRIENDS = 60;
const MAX_PENDING_REQUESTS = 20;
const MAX_OFFLINE_INBOX = 50;
const OFFLINE_INBOX_TTL_MS = 14 * 86_400_000;
const REQUEST_TTL_MS = 30 * 86_400_000;
const DECLINE_COOLDOWN_MS = 7 * 86_400_000;

const INVITE_RATE_LIMIT = { max: 12, windowMs: 60_000 };
const DM_RATE_LIMIT = { max: 25, windowMs: 10_000 };
const FRIEND_REQ_RATE_LIMIT = { max: 5, windowMs: 60_000 };
const STATE_RATE_LIMIT = { max: 10, windowMs: 10_000 };
const EPHEMERAL_RATE_LIMIT = { max: 30, windowMs: 10_000 };
const MAX_READY_INBOX_BYTES = 180_000;
const HELLO_PEEK_TIMEOUT_MS = 2_500;
const SENDER_COOLDOWN_MS = 10_000;
const TYPING_COOLDOWN_MS = 3_000;
const KNOCK_COOLDOWN_MS = 20_000;

function withTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([
    Promise.resolve(promise).finally(() => {
      if (timer !== null) clearTimeout(timer);
    }),
    timeout,
  ]);
}

const WATCHER_ID_RE = /^w_[0-9a-f]{24}$/;
const HEX64_RE = /^[0-9a-f]{64}$/i;
const HEX32_RE = /^[0-9a-f]{32}$/i;
const HEX6_RE = /^[0-9a-f]{6}$/i;
const HANDLE_TAG_RE = /^\d{4}$/;

function sanitizeHandleName(raw) {
  const clean = stripUnsafeUnicode(typeof raw === "string" ? raw : "")
    .replace(/#/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "Watcher";
  return clean.length > 24 ? clean.slice(0, 24).trim() || "Watcher" : clean;
}

function normalizeFriendHandle(raw) {
  if (typeof raw !== "string") return null;
  let text = stripUnsafeUnicode(raw);
  if (!text) return null;
  const lower = text.toLowerCase();
  const prefix = "epilod://add/";
  const idx = lower.indexOf(prefix);
  if (idx >= 0) {
    text = text.slice(idx + prefix.length).trim();
  }
  const hashPos = text.lastIndexOf("#");
  if (hashPos <= 0) return null;
  const rawName = text.slice(0, hashPos).replace(/#/g, "").replace(/\s+/g, " ").trim();
  const tag = text.slice(hashPos + 1).trim();
  if (!rawName || rawName.length > 24 || !HANDLE_TAG_RE.test(tag)) {
    return null;
  }
  return {
    displayName: rawName,
    handleKey: `${rawName.toLowerCase()}#${tag}`,
    tag,
  };
}

function randomFourDigitTag(excludeTag = "") {
  for (let i = 0; i < 8; i++) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    const tag = String(1000 + (buf[0] % 9000));
    if (tag !== excludeTag) return tag;
  }
  return String(1000 + Math.floor(Math.random() * 9000));
}

function randomHex3Bytes() {
  const buf = new Uint8Array(3);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function handleShardName(handleKey) {
  const hex = await sha256Hex(handleKey);
  return `hdir:${hex.slice(0, 2)}`;
}

function stripUnsafeUnicode(str) {
  if (typeof str !== "string") return "";
  return str
    .replace(
      /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g,
      "",
    )
    .trim();
}

function clampString(str, maxLen) {
  const clean = stripUnsafeUnicode(str);
  return clean.length > maxLen ? clean.slice(0, maxLen) : clean;
}

function clampMultiline(str, maxLen) {
  if (typeof str !== "string") return "";
  const clean = str
    .replace(/\r\n?/g, "\n")
    .replace(
      /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g,
      "",
    )
    .trim();
  return clean.length > maxLen ? clean.slice(0, maxLen) : clean;
}

function constantTimeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length || a.length === 0) return false;
  const ba = TEXT_ENCODER.encode(a);
  const bb = TEXT_ENCODER.encode(b);
  if (ba.byteLength !== bb.byteLength) return false;
  return crypto.subtle.timingSafeEqual(ba, bb);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", TEXT_ENCODER.encode(text));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function sanitizeInviteTicket(raw, includePassword) {
  if (!raw || typeof raw !== "object") return null;
  const roomName = clampString(raw.roomName || "", 64);
  if (!roomName) return null;
  const out = {
    roomName,
    roomNickname: clampString(raw.roomNickname || "", 40),
    literalRoom: Boolean(raw.literalRoom),
    serverHost: clampString(raw.serverHost || "", 128),
    mediaTitle: clampString(raw.mediaTitle || "", 80),
  };
  if (includePassword && raw.roomPassword) {
    out.roomPassword = clampString(raw.roomPassword, 128);
  }
  return out;
}

function packSubscribers(subSet) {
  if (!subSet || subSet.size === 0) return "";
  const ids = Array.from(subSet).filter((id) => WATCHER_ID_RE.test(id)).slice(0, MAX_FRIENDS);
  if (ids.length === 0) return "";
  const bytes = new Uint8Array(ids.length * 12);
  let offset = 0;
  for (const id of ids) {
    const hex = id.slice(2);
    for (let i = 0; i < 12; i++) {
      bytes[offset++] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function unpackSubscribers(packed) {
  const out = new Set();
  if (typeof packed !== "string" || !packed) return out;
  try {
    const bin = atob(packed);
    if (bin.length % 12 !== 0) return out;
    for (let off = 0; off < bin.length; off += 12) {
      let hex = "w_";
      for (let i = 0; i < 12; i++) {
        hex += bin.charCodeAt(off + i).toString(16).padStart(2, "0");
      }
      if (WATCHER_ID_RE.test(hex)) out.add(hex);
    }
  } catch {
    // Ignore malformed attachment pack
  }
  return out;
}

export class PresenceDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.attCache = new WeakMap();
    this.inviteRateState = new WeakMap();
    this.dmRateState = new WeakMap();
    this.friendReqRateState = new WeakMap();
    this.stateRateState = new WeakMap();
    this.ephemeralRateState = new WeakMap();
    this.senderCooldowns = new Map();
    this.typingCooldowns = new Map();
    this.knockCooldowns = new Map();
    this.onlineSubscribers = new Set();
    this.subscribersLoaded = false;

    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS presence_meta (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          secret_hash TEXT NOT NULL,
          cap_hash TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )
      `);

      const existingCols = new Set(
        this.ctx.storage.sql
          .exec("PRAGMA table_info(presence_meta)")
          .toArray()
          .map((row) => String(row.name)),
      );
      const migrations = [
        ["self_id", "ALTER TABLE presence_meta ADD COLUMN self_id TEXT NOT NULL DEFAULT ''"],
        ["friend_tag_hash", "ALTER TABLE presence_meta ADD COLUMN friend_tag_hash TEXT NOT NULL DEFAULT ''"],
        ["username", "ALTER TABLE presence_meta ADD COLUMN username TEXT NOT NULL DEFAULT ''"],
        ["avatar_id", "ALTER TABLE presence_meta ADD COLUMN avatar_id TEXT NOT NULL DEFAULT ''"],
        ["last_seen_at", "ALTER TABLE presence_meta ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0"],
        ["handle_name", "ALTER TABLE presence_meta ADD COLUMN handle_name TEXT NOT NULL DEFAULT ''"],
        ["handle_tag", "ALTER TABLE presence_meta ADD COLUMN handle_tag TEXT NOT NULL DEFAULT ''"],
        ["friend_tag_plain", "ALTER TABLE presence_meta ADD COLUMN friend_tag_plain TEXT NOT NULL DEFAULT ''"],
      ];
      for (const [col, sql] of migrations) {
        if (!existingCols.has(col)) {
          this.ctx.storage.sql.exec(sql);
        }
      }

      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS handle_claims (
          handle_key TEXT PRIMARY KEY,
          watcher_id TEXT NOT NULL,
          friend_tag TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS friends (
          peer_id TEXT PRIMARY KEY,
          username TEXT NOT NULL,
          avatar_id TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'friend',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS friend_requests (
          from_id TEXT PRIMARY KEY,
          from_username TEXT NOT NULL,
          from_avatar_id TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS outbound_requests (
          target_id TEXT PRIMARY KEY,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS offline_inbox (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          msg_id TEXT NOT NULL UNIQUE,
          from_id TEXT NOT NULL,
          from_username TEXT NOT NULL,
          from_avatar_id TEXT NOT NULL DEFAULT '',
          text TEXT NOT NULL,
          reply_to_id TEXT NOT NULL DEFAULT '',
          kind TEXT NOT NULL DEFAULT 'text',
          invite_json TEXT NOT NULL DEFAULT '',
          sent_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_offline_inbox_sent ON offline_inbox(sent_at);
      `);
    });

    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
  }

  getAttachment(ws) {
    let att = this.attCache.get(ws);
    if (!att) {
      att = ws.deserializeAttachment();
      if (att) this.attCache.set(ws, att);
    }
    return att;
  }

  saveAttachment(ws, att) {
    this.attCache.set(ws, att);
    ws.serializeAttachment(att);
  }

  ensureSubscribersHydrated() {
    if (this.subscribersLoaded) return;
    this.subscribersLoaded = true;
    for (const { att } of this.getAuthedSockets()) {
      if (att.subPack) {
        for (const id of unpackSubscribers(att.subPack)) {
          this.onlineSubscribers.add(id);
        }
      }
    }
  }

  flushSubscribersToAttachment() {
    const authed = this.getAuthedSockets();
    if (authed.length === 0) return;
    const packed = packSubscribers(this.onlineSubscribers);
    const primary = authed[0];
    if ((primary.att.subPack || "") !== packed) {
      primary.att.subPack = packed;
      this.saveAttachment(primary.ws, primary.att);
    }
    for (let i = 1; i < authed.length; i++) {
      if (authed[i].att.subPack) {
        delete authed[i].att.subPack;
        this.saveAttachment(authed[i].ws, authed[i].att);
      }
    }
  }

  readMeta() {
    const rows = this.ctx.storage.sql
      .exec(
        "SELECT secret_hash, cap_hash, self_id, friend_tag_hash, username, avatar_id, last_seen_at, handle_name, handle_tag, friend_tag_plain FROM presence_meta WHERE id = 1",
      )
      .toArray();
    if (rows.length === 0) return null;
    return {
      secretHash: String(rows[0].secret_hash || ""),
      capHash: String(rows[0].cap_hash || ""),
      selfId: String(rows[0].self_id || ""),
      friendTagHash: String(rows[0].friend_tag_hash || ""),
      username: String(rows[0].username || ""),
      avatarId: String(rows[0].avatar_id || ""),
      lastSeenAt: Number(rows[0].last_seen_at || 0),
      handleName: String(rows[0].handle_name || ""),
      handleTag: String(rows[0].handle_tag || ""),
      friendTagPlain: String(rows[0].friend_tag_plain || ""),
    };
  }

  async ensureUserHandle(selfId, displayName, friendTag, forceRotate = false) {
    if (!WATCHER_ID_RE.test(selfId) || !HEX6_RE.test(friendTag)) {
      return "";
    }
    const baseName = sanitizeHandleName(displayName);
    const meta = this.readMeta();
    const oldName = meta?.handleName || "";
    const oldTag = HANDLE_TAG_RE.test(meta?.handleTag || "") ? meta.handleTag : "";
    const oldKey = oldName && oldTag ? `${oldName.toLowerCase()}#${oldTag}` : "";

    if (
      !forceRotate &&
      oldKey &&
      oldName.toLowerCase() === baseName.toLowerCase() &&
      meta?.friendTagPlain === friendTag
    ) {
      if (oldName !== baseName) {
        this.ctx.storage.sql.exec(
          "UPDATE presence_meta SET handle_name = ?, updated_at = ? WHERE id = 1",
          baseName,
          Date.now(),
        );
      }
      return `${baseName}#${oldTag}`;
    }

    const candidates = [];
    if (!forceRotate && oldTag) {
      candidates.push(oldTag);
    }
    const seen = new Set(candidates);
    while (candidates.length < 16) {
      const candidate = randomFourDigitTag(forceRotate ? oldTag : "");
      if (!seen.has(candidate)) {
        seen.add(candidate);
        candidates.push(candidate);
      }
    }

    for (const tag of candidates) {
      const nextKey = `${baseName.toLowerCase()}#${tag}`;
      try {
        const shard = this.env.PRESENCE.getByName(await handleShardName(nextKey));
        const res = await withTimeout(
          shard.claimHandle({ handleKey: nextKey, watcherId: selfId, friendTag }),
          1800,
        );
        if (res?.ok) {
          if (oldKey && oldKey !== nextKey) {
            try {
              const oldShard = this.env.PRESENCE.getByName(await handleShardName(oldKey));
              await withTimeout(
                oldShard.releaseHandle({ handleKey: oldKey, watcherId: selfId }),
                1000,
              );
            } catch {}
          }
          this.ctx.storage.sql.exec(
            "UPDATE presence_meta SET handle_name = ?, handle_tag = ?, friend_tag_plain = ?, updated_at = ? WHERE id = 1",
            baseName,
            tag,
            friendTag,
            Date.now(),
          );
          return `${baseName}#${tag}`;
        }
      } catch {
        // Try next candidate
      }
    }

    return forceRotate ? "" : oldKey ? `${oldName}#${oldTag}` : "";
  }

  getFriendRow(peerId) {
    const rows = this.ctx.storage.sql
      .exec("SELECT peer_id, username, avatar_id, status, updated_at FROM friends WHERE peer_id = ?", peerId)
      .toArray();
    return rows.length > 0 ? rows[0] : null;
  }

  countActiveFriends() {
    const rows = this.ctx.storage.sql
      .exec("SELECT COUNT(*) AS cnt FROM friends WHERE status = 'friend'")
      .toArray();
    return Number(rows[0]?.cnt || 0);
  }

  getAuthedSockets(excludeWs = null) {
    const out = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === excludeWs) continue;
      const att = this.getAttachment(ws);
      if (att && att.authed) {
        out.push({ ws, att });
      }
    }
    return out;
  }

  getPrimarySelfId() {
    const authed = this.getAuthedSockets();
    for (const { att } of authed) {
      if (WATCHER_ID_RE.test(att.selfId || "")) return att.selfId;
    }
    const meta = this.readMeta();
    return meta && WATCHER_ID_RE.test(meta.selfId) ? meta.selfId : "";
  }

  buildLiveSnapshot(meta = null) {
    const authed = this.getAuthedSockets();
    const visible = authed.filter((s) => !s.att.invisible);
    const m = meta || this.readMeta();
    const online = visible.length > 0;
    const latest = online
      ? visible[visible.length - 1].att
      : authed.length > 0
        ? authed[authed.length - 1].att
        : null;
    return {
      watcherId: latest?.selfId || m?.selfId || "",
      username: latest?.username || m?.username || "Friend",
      avatarId: latest?.avatarId || m?.avatarId || "",
      online,
      inRoom: online && visible.some((s) => Boolean(s.att.inRoom)),
      mediaLabel: online ? visible.map((s) => s.att.mediaLabel).find(Boolean) || "" : "",
      lastSeenAt: m?.lastSeenAt || 0,
    };
  }

  checkRateLimit(map, ws, limit, nowMs = Date.now()) {
    let bucket = map.get(ws);
    if (!bucket || nowMs - bucket.windowStart >= limit.windowMs) {
      bucket = { count: 0, windowStart: nowMs };
      map.set(ws, bucket);
    }
    if (bucket.count >= limit.max) {
      return false;
    }
    bucket.count += 1;
    return true;
  }

  sendJson(ws, payload) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {}
  }

  broadcastToAuthed(payload) {
    const encoded = JSON.stringify(payload);
    let deliveredCount = 0;
    for (const { ws } of this.getAuthedSockets()) {
      try {
        ws.send(encoded);
        deliveredCount += 1;
      } catch {}
    }
    return deliveredCount;
  }

  async pushStateToOnlineSubscribers(snap) {
    this.ensureSubscribersHydrated();
    const subs = Array.from(this.onlineSubscribers);
    if (subs.length === 0 || !WATCHER_ID_RE.test(snap.watcherId || "")) return;

    const results = await Promise.all(
      subs.map(async (peerId) => {
        try {
          const stub = this.env.PRESENCE.getByName(peerId);
          const res = await stub.pushFriendPresence(snap);
          return [peerId, Boolean(res?.online)];
        } catch {
          return [peerId, true];
        }
      }),
    );

    let changed = false;
    for (const [peerId, stillOnline] of results) {
      if (!stillOnline && this.onlineSubscribers.delete(peerId)) {
        changed = true;
      }
    }
    if (changed) {
      this.flushSubscribersToAttachment();
    }
  }

  async fetch(request) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const url = new URL(request.url);
    const rawId = (url.searchParams.get("id") || "").trim().toLowerCase();
    const urlId = WATCHER_ID_RE.test(rawId) ? rawId : "";

    const existing = this.ctx.getWebSockets();
    if (existing.length >= MAX_WATCHER_CONNECTIONS) {
      const unauthed = existing.find((s) => !this.getAttachment(s)?.authed);
      const victim = unauthed || existing[0];
      if (victim) {
        try {
          victim.close(4008, "Replaced by newer presence session");
        } catch {}
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    this.saveAttachment(server, {
      authed: false,
      selfId: urlId,
      inRoom: false,
      mediaLabel: "",
      username: "",
      avatarId: "",
      connectedAt: Date.now(),
    });
    return new Response(null, { status: 101, webSocket: client });
  }

  async alarm() {
    const nowMs = Date.now();
    this.ctx.storage.sql.exec(
      "DELETE FROM offline_inbox WHERE sent_at < ?",
      nowMs - OFFLINE_INBOX_TTL_MS,
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM friend_requests WHERE updated_at < ?",
      nowMs - REQUEST_TTL_MS,
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM outbound_requests WHERE created_at < ?",
      nowMs - REQUEST_TTL_MS,
    );
    const remaining = this.ctx.storage.sql
      .exec("SELECT MIN(sent_at) AS oldest FROM offline_inbox")
      .toArray();
    const oldest = remaining[0]?.oldest;
    if (typeof oldest === "number" && oldest > 0) {
      await this.ctx.storage.setAlarm(oldest + OFFLINE_INBOX_TTL_MS);
    }
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== "string" || raw.length > MAX_PRESENCE_MSG_BYTES) {
      return;
    }

    let msg = null;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;

    const nowMs = Date.now();
    if (msg.type === "hello") {
      const secret = typeof msg.secret === "string" ? msg.secret.trim().toLowerCase() : "";
      const cap = typeof msg.cap === "string" ? msg.cap.trim().toLowerCase() : "";
      const friendTag =
        typeof msg.friendTag === "string" ? msg.friendTag.trim().toLowerCase() : "";
      const fallbackId =
        typeof msg.watcherId === "string" ? msg.watcherId.trim().toLowerCase() : "";

      if (!HEX64_RE.test(secret) || !HEX32_RE.test(cap)) {
        try {
          ws.close(4002, "Invalid presence credentials");
        } catch {}
        return;
      }
      if (friendTag && !HEX6_RE.test(friendTag)) {
        try {
          ws.close(4002, "Invalid friend tag");
        } catch {}
        return;
      }

      const preAtt = this.getAttachment(ws) || {};
      const existing = this.readMeta();
      const resolvedSelfId =
        (WATCHER_ID_RE.test(preAtt.selfId || "") && preAtt.selfId) ||
        (existing && WATCHER_ID_RE.test(existing.selfId) && existing.selfId) ||
        (WATCHER_ID_RE.test(fallbackId) ? fallbackId : "");

      if (
        existing &&
        existing.selfId &&
        preAtt.selfId &&
        existing.selfId !== preAtt.selfId
      ) {
        try {
          ws.close(4003, "Unauthorized");
        } catch {}
        return;
      }

      const effectiveFriendTag = HEX6_RE.test(friendTag)
        ? friendTag
        : existing?.friendTagPlain && HEX6_RE.test(existing.friendTagPlain)
          ? existing.friendTagPlain
          : randomHex3Bytes();

      const [secretHash, capHash, friendTagHash] = await Promise.all([
        sha256Hex(secret),
        sha256Hex(cap),
        sha256Hex(effectiveFriendTag),
      ]);

      const cleanUsername = clampString(msg.username || existing?.username || "", 32);
      const cleanAvatarId = clampString(msg.avatarId || existing?.avatarId || "", 48);
      const cleanMediaLabel = clampString(msg.mediaLabel || "", 80);

      if (!existing) {
        this.ctx.storage.sql.exec(
          `INSERT OR REPLACE INTO presence_meta
           (id, secret_hash, cap_hash, self_id, friend_tag_hash, friend_tag_plain, username, avatar_id, last_seen_at, updated_at)
           VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          secretHash,
          capHash,
          resolvedSelfId,
          friendTagHash,
          effectiveFriendTag,
          cleanUsername,
          cleanAvatarId,
          nowMs,
          nowMs,
        );
      } else {
        if (!constantTimeEqualHex(secretHash, existing.secretHash)) {
          try {
            ws.close(4003, "Unauthorized");
          } catch {}
          return;
        }
        const tagHashToSave =
          friendTag ? friendTagHash : existing.friendTagHash || friendTagHash;
        const tagPlainToSave =
          friendTag ? effectiveFriendTag : existing.friendTagPlain || effectiveFriendTag;
        const selfIdToSave = existing.selfId || resolvedSelfId;
        const needsMetaUpdate =
          !constantTimeEqualHex(capHash, existing.capHash) ||
          tagHashToSave !== existing.friendTagHash ||
          tagPlainToSave !== existing.friendTagPlain ||
          cleanUsername !== existing.username ||
          cleanAvatarId !== existing.avatarId ||
          selfIdToSave !== existing.selfId ||
          nowMs - existing.lastSeenAt > 60_000;

        if (needsMetaUpdate) {
          this.ctx.storage.sql.exec(
            `UPDATE presence_meta
             SET cap_hash = ?, self_id = ?, friend_tag_hash = ?, friend_tag_plain = ?, username = ?, avatar_id = ?, last_seen_at = ?, updated_at = ?
             WHERE id = 1`,
            capHash,
            selfIdToSave,
            tagHashToSave,
            tagPlainToSave,
            cleanUsername,
            cleanAvatarId,
            nowMs,
            nowMs,
          );
        }
      }

      this.ensureSubscribersHydrated();
      const att = {
        authed: true,
        selfId: resolvedSelfId,
        inRoom: Boolean(msg.inRoom),
        invisible: Boolean(msg.invisible),
        mediaLabel: cleanMediaLabel,
        username: cleanUsername,
        avatarId: cleanAvatarId,
        connectedAt: nowMs,
      };
      this.saveAttachment(ws, att);

      const friendRows = this.ctx.storage.sql
        .exec(
          "SELECT peer_id, username, avatar_id, updated_at FROM friends WHERE status = 'friend' ORDER BY updated_at DESC LIMIT ?",
          MAX_FRIENDS,
        )
        .toArray();
      const reqRows = this.ctx.storage.sql
        .exec(
          "SELECT from_id, from_username, from_avatar_id, created_at FROM friend_requests WHERE status = 'pending' ORDER BY created_at DESC LIMIT ?",
          MAX_PENDING_REQUESTS,
        )
        .toArray();
      const inboxRows = this.ctx.storage.sql
        .exec(
          "SELECT seq, msg_id, from_id, from_username, from_avatar_id, text, reply_to_id, kind, invite_json, sent_at FROM offline_inbox ORDER BY seq ASC LIMIT ?",
          MAX_OFFLINE_INBOX,
        )
        .toArray();
      const blockedRows = this.ctx.storage.sql
        .exec(
          "SELECT peer_id, username, updated_at FROM friends WHERE status = 'blocked' ORDER BY updated_at DESC LIMIT ?",
          MAX_FRIENDS,
        )
        .toArray();

      const selfSnap = this.buildLiveSnapshot({
        selfId: resolvedSelfId,
        username: cleanUsername,
        avatarId: cleanAvatarId,
        lastSeenAt: nowMs,
      });

      const hydratedFriends = await Promise.all(
        friendRows.map(async (row) => {
          const peerId = String(row.peer_id);
          let username = String(row.username || "Friend");
          let avatarId = String(row.avatar_id || "");
          let online = false;
          let inRoom = false;
          let mediaLabel = "";
          let lastSeenAt = Number(row.updated_at || 0);

          if (WATCHER_ID_RE.test(resolvedSelfId)) {
            try {
              const stub = this.env.PRESENCE.getByName(peerId);
              const res = await withTimeout(
                stub.subscribeAndPeekFriend(selfSnap),
                HELLO_PEEK_TIMEOUT_MS,
              );
              if (res?.ok && res.friend) {
                online = Boolean(res.friend.online);
                inRoom = Boolean(res.friend.inRoom);
                mediaLabel = clampString(res.friend.mediaLabel || "", 80);
                if (res.friend.username) username = clampString(res.friend.username, 32);
                if (typeof res.friend.avatarId === "string") {
                  avatarId = clampString(res.friend.avatarId, 48);
                }
                if (typeof res.friend.lastSeenAt === "number" && res.friend.lastSeenAt > 0) {
                  lastSeenAt = res.friend.lastSeenAt;
                }
                if (online) {
                  this.onlineSubscribers.add(peerId);
                } else {
                  this.onlineSubscribers.delete(peerId);
                }
                if (username !== row.username || avatarId !== row.avatar_id) {
                  this.ctx.storage.sql.exec(
                    "UPDATE friends SET username = ?, avatar_id = ? WHERE peer_id = ?",
                    username,
                    avatarId,
                    peerId,
                  );
                }
              }
            } catch {
              // Keep cached info on transient DO failure
            }
          }

          return {
            watcherId: peerId,
            username,
            avatarId,
            online,
            inRoom,
            mediaLabel,
            lastSeenAt,
          };
        }),
      );

      this.flushSubscribersToAttachment();

      const formattedInbox = [];
      let inboxBytes = 0;
      for (const row of inboxRows) {
        let invite = null;
        if (row.invite_json) {
          try {
            invite = JSON.parse(String(row.invite_json));
          } catch {}
        }
        const item = {
          seq: Number(row.seq),
          msgId: String(row.msg_id),
          fromWatcherId: String(row.from_id),
          fromUsername: String(row.from_username),
          fromAvatarId: String(row.from_avatar_id || ""),
          text: String(row.text),
          replyToId: row.reply_to_id ? String(row.reply_to_id) : null,
          kind: row.kind === "partyInvite" ? "partyInvite" : "text",
          invite,
          sentAt: Number(row.sent_at),
        };
        const itemBytes = TEXT_ENCODER.encode(JSON.stringify(item)).byteLength;
        if (formattedInbox.length > 0 && inboxBytes + itemBytes > MAX_READY_INBOX_BYTES) {
          break;
        }
        inboxBytes += itemBytes;
        formattedInbox.push(item);
      }

      const myHandle = await this.ensureUserHandle(
        resolvedSelfId,
        cleanUsername,
        effectiveFriendTag,
        false,
      );

      this.sendJson(ws, {
        type: "ready",
        serverTimeMs: nowMs,
        myHandle,
        friends: hydratedFriends,
        requests: reqRows.map((r) => ({
          fromWatcherId: String(r.from_id),
          fromUsername: String(r.from_username),
          fromAvatarId: String(r.from_avatar_id || ""),
          sentAt: Number(r.created_at),
        })),
        blocked: blockedRows.map((b) => ({
          watcherId: String(b.peer_id),
          username: String(b.username || "") || "User",
          blockedAt: Number(b.updated_at || 0),
        })),
        inbox: formattedInbox,
      });
      return;
    }

    const att = this.getAttachment(ws);
    if (!att || !att.authed) {
      return;
    }
    const selfId = att.selfId || this.getPrimarySelfId();

    if (msg.type === "state") {
      if (!this.checkRateLimit(this.stateRateState, ws, STATE_RATE_LIMIT, nowMs)) {
        return;
      }
      const nextInRoom = Boolean(msg.inRoom);
      const nextInvisible =
        msg.invisible !== undefined ? Boolean(msg.invisible) : Boolean(att.invisible);
      const nextMediaLabel = clampString(msg.mediaLabel || "", 80);
      const nextUsername =
        msg.username !== undefined ? clampString(msg.username || "", 32) : att.username || "";
      const nextAvatarId =
        msg.avatarId !== undefined ? clampString(msg.avatarId || "", 48) : att.avatarId || "";

      const profileChanged =
        nextUsername !== (att.username || "") || nextAvatarId !== (att.avatarId || "");
      const presenceChanged =
        nextInRoom !== Boolean(att.inRoom) ||
        nextMediaLabel !== (att.mediaLabel || "") ||
        nextInvisible !== Boolean(att.invisible);
      const metaBefore = profileChanged ? this.readMeta() : null;

      att.inRoom = nextInRoom;
      att.invisible = nextInvisible;
      att.mediaLabel = nextMediaLabel;
      att.username = nextUsername;
      att.avatarId = nextAvatarId;
      this.saveAttachment(ws, att);

      if (profileChanged) {
        this.ctx.storage.sql.exec(
          "UPDATE presence_meta SET username = ?, avatar_id = ?, updated_at = ? WHERE id = 1",
          nextUsername,
          nextAvatarId,
          nowMs,
        );
        if (nextUsername !== (metaBefore?.username || "") && WATCHER_ID_RE.test(selfId)) {
          const tagPlain =
            metaBefore?.friendTagPlain && HEX6_RE.test(metaBefore.friendTagPlain)
              ? metaBefore.friendTagPlain
              : "";
          if (tagPlain) {
            const prevHandle =
              metaBefore?.handleName && metaBefore?.handleTag
                ? `${metaBefore.handleName}#${metaBefore.handleTag}`
                : "";
            const nextHandle = await this.ensureUserHandle(selfId, nextUsername, tagPlain, false);
            if (nextHandle && nextHandle !== prevHandle) {
              this.broadcastToAuthed({ type: "handleUpdated", handle: nextHandle });
            }
          }
        }
      }

      if (presenceChanged || profileChanged) {
        await this.pushStateToOnlineSubscribers(this.buildLiveSnapshot());
      }
      return;
    }

    if (msg.type === "rotateHandle") {
      const reqId = clampString(msg.reqId || "", 36);
      if (!this.checkRateLimit(this.friendReqRateState, ws, FRIEND_REQ_RATE_LIMIT, nowMs)) {
        this.sendJson(ws, { type: "rotateHandleResult", reqId, ok: false, reason: "rateLimited" });
        return;
      }
      if (!WATCHER_ID_RE.test(selfId)) {
        this.sendJson(ws, { type: "rotateHandleResult", reqId, ok: false, reason: "invalid" });
        return;
      }
      const meta = this.readMeta();
      const requestedTag = typeof msg.friendTag === "string" ? msg.friendTag.trim().toLowerCase() : "";
      const nextFriendTag = HEX6_RE.test(requestedTag) ? requestedTag : randomHex3Bytes();
      const displayName = meta?.username || att.username || "Watcher";
      const handle = await this.ensureUserHandle(selfId, displayName, nextFriendTag, true);
      if (!handle) {
        this.sendJson(ws, {
          type: "rotateHandleResult",
          reqId,
          ok: false,
          handle: "",
          friendTag: "",
          reason: "error",
        });
        return;
      }
      const nextTagHash = await sha256Hex(nextFriendTag);
      this.ctx.storage.sql.exec(
        "UPDATE presence_meta SET friend_tag_hash = ?, updated_at = ? WHERE id = 1",
        nextTagHash,
        nowMs,
      );
      this.broadcastToAuthed({ type: "handleUpdated", handle });
      this.sendJson(ws, {
        type: "rotateHandleResult",
        reqId,
        ok: true,
        handle,
        friendTag: nextFriendTag,
      });
      return;
    }

    if (msg.type === "ackInbox") {
      const upToSeq = Number(msg.upToSeq);
      if (Number.isInteger(upToSeq) && upToSeq > 0) {
        this.ctx.storage.sql.exec("DELETE FROM offline_inbox WHERE seq <= ?", upToSeq);
      }
      return;
    }

    if (msg.type === "sendFriendRequest") {
      const reqId = clampString(msg.reqId || "", 36);
      let targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      let friendTag =
        typeof msg.friendTag === "string" ? msg.friendTag.trim().toLowerCase() : "";
      const targetCap =
        typeof msg.targetCap === "string" ? msg.targetCap.trim().toLowerCase() : "";
      const rawHandle = typeof msg.handle === "string" ? msg.handle : "";

      if (!this.checkRateLimit(this.friendReqRateState, ws, FRIEND_REQ_RATE_LIMIT, nowMs)) {
        this.sendJson(ws, {
          type: "friendRequestResult",
          reqId,
          targetId,
          ok: false,
          reason: "rateLimited",
        });
        return;
      }

      if (rawHandle.trim()) {
        const parsed = normalizeFriendHandle(rawHandle);
        if (!parsed) {
          this.sendJson(ws, {
            type: "friendRequestResult",
            reqId,
            targetId: "",
            ok: false,
            reason: "invalidCode",
          });
          return;
        }
        let resolved = null;
        try {
          const shard = this.env.PRESENCE.getByName(await handleShardName(parsed.handleKey));
          resolved = await withTimeout(shard.resolveHandle(parsed.handleKey), 2500);
        } catch {}
        if (
          !resolved ||
          !WATCHER_ID_RE.test(resolved.watcherId || "") ||
          !HEX6_RE.test(resolved.friendTag || "")
        ) {
          this.sendJson(ws, {
            type: "friendRequestResult",
            reqId,
            targetId: "",
            ok: false,
            reason: "notFound",
          });
          return;
        }
        if (resolved.watcherId === selfId) {
          this.sendJson(ws, {
            type: "friendRequestResult",
            reqId,
            targetId: selfId,
            ok: false,
            reason: "cannotAddSelf",
          });
          return;
        }
        targetId = resolved.watcherId;
        friendTag = resolved.friendTag;
      }

      if (
        !WATCHER_ID_RE.test(selfId) ||
        !WATCHER_ID_RE.test(targetId) ||
        targetId === selfId ||
        (!HEX6_RE.test(friendTag) && !HEX32_RE.test(targetCap))
      ) {
        this.sendJson(ws, {
          type: "friendRequestResult",
          reqId,
          targetId,
          ok: false,
          reason: "invalidCode",
        });
        return;
      }

      const existingFriend = this.getFriendRow(targetId);
      if (existingFriend && existingFriend.status === "blocked") {
        this.sendJson(ws, {
          type: "friendRequestResult",
          reqId,
          targetId,
          ok: false,
          reason: "blocked",
        });
        return;
      }
      if (this.countActiveFriends() >= MAX_FRIENDS && !existingFriend) {
        this.sendJson(ws, {
          type: "friendRequestResult",
          reqId,
          targetId,
          ok: false,
          reason: "friendsFull",
        });
        return;
      }

      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO outbound_requests (target_id, created_at) VALUES (?, ?)",
        targetId,
        nowMs,
      );

      try {
        const stub = this.env.PRESENCE.getByName(targetId);
        const snap = this.buildLiveSnapshot();
        const res = await withTimeout(
          stub.deliverFriendRequest({
            fromId: selfId,
            fromUsername: snap.username,
            fromAvatarId: snap.avatarId,
            friendTag,
            targetCap,
            online: true,
            inRoom: snap.inRoom,
            mediaLabel: snap.mediaLabel,
            lastSeenAt: nowMs,
          }),
          4500,
        );

        if (res?.ok && (res.status === "accepted" || res.status === "alreadyFriends")) {
          const peer = res.peer || {
            watcherId: targetId,
            username: "Friend",
            avatarId: "",
            online: false,
            inRoom: false,
            mediaLabel: "",
            lastSeenAt: nowMs,
          };
          this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", targetId);
          this.ctx.storage.sql.exec("DELETE FROM friend_requests WHERE from_id = ?", targetId);
          this.ctx.storage.sql.exec(
            `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, status, created_at, updated_at)
             VALUES (?, ?, ?, 'friend', ?, ?)`,
            targetId,
            clampString(peer.username || "Friend", 32),
            clampString(peer.avatarId || "", 48),
            nowMs,
            nowMs,
          );
          if (peer.online) {
            this.ensureSubscribersHydrated();
            this.onlineSubscribers.add(targetId);
            this.flushSubscribersToAttachment();
          }
          this.broadcastToAuthed({ type: "friendAccepted", friend: peer });
          this.sendJson(ws, {
            type: "friendRequestResult",
            reqId,
            targetId,
            ok: true,
            status: res.status,
            peer,
          });
          return;
        }

        if (!res?.ok) {
          this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", targetId);
        }
        this.sendJson(ws, {
          type: "friendRequestResult",
          reqId,
          targetId: res?.ok || !rawHandle.trim() ? targetId : "",
          ok: Boolean(res?.ok),
          status: res?.status || null,
          reason: res ? (res.reason || null) : "error",
        });
      } catch {
        this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", targetId);
        this.sendJson(ws, {
          type: "friendRequestResult",
          reqId,
          targetId,
          ok: false,
          reason: "error",
        });
      }
      return;
    }

    if (msg.type === "respondFriendRequest") {
      const reqId = clampString(msg.reqId || "", 36);
      const fromId =
        typeof msg.fromWatcherId === "string" ? msg.fromWatcherId.trim().toLowerCase() : "";
      const action =
        msg.action === "accept" || msg.action === "decline" || msg.action === "block"
          ? msg.action
          : "";

      if (!WATCHER_ID_RE.test(selfId) || !WATCHER_ID_RE.test(fromId) || !action) {
        this.sendJson(ws, {
          type: "respondFriendResult",
          reqId,
          fromWatcherId: fromId,
          ok: false,
          reason: "invalid",
        });
        return;
      }

      if (action === "decline") {
        this.ctx.storage.sql.exec(
          "UPDATE friend_requests SET status = 'declined', updated_at = ? WHERE from_id = ?",
          nowMs,
          fromId,
        );
        this.sendJson(ws, {
          type: "respondFriendResult",
          reqId,
          fromWatcherId: fromId,
          ok: true,
          action,
        });
        return;
      }

      if (action === "block") {
        const prevReq = this.ctx.storage.sql
          .exec("SELECT from_username, from_avatar_id FROM friend_requests WHERE from_id = ?", fromId)
          .toArray();
        const prevFriend = this.getFriendRow(fromId);
        const preservedName = clampString(
          prevReq[0]?.from_username || prevFriend?.username || "User",
          32,
        ) || "User";
        const preservedAv = clampString(
          prevReq[0]?.from_avatar_id || prevFriend?.avatar_id || "",
          48,
        );
        this.ctx.storage.sql.exec("DELETE FROM friend_requests WHERE from_id = ?", fromId);
        this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", fromId);
        this.ctx.storage.sql.exec(
          `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, status, created_at, updated_at)
           VALUES (?, ?, ?, 'blocked', ?, ?)`,
          fromId,
          preservedName,
          preservedAv,
          nowMs,
          nowMs,
        );
        this.ensureSubscribersHydrated();
        if (this.onlineSubscribers.delete(fromId)) {
          this.flushSubscribersToAttachment();
        }
        try {
          await this.env.PRESENCE.getByName(fromId).notifyFriendRemoved(selfId);
        } catch {}
        this.sendJson(ws, {
          type: "respondFriendResult",
          reqId,
          fromWatcherId: fromId,
          ok: true,
          action,
        });
        return;
      }

      // action === "accept"
      const pendingRows = this.ctx.storage.sql
        .exec(
          "SELECT from_username, from_avatar_id FROM friend_requests WHERE from_id = ? AND status = 'pending'",
          fromId,
        )
        .toArray();
      if (pendingRows.length === 0) {
        this.sendJson(ws, {
          type: "respondFriendResult",
          reqId,
          fromWatcherId: fromId,
          ok: false,
          reason: "notFound",
        });
        return;
      }
      if (this.countActiveFriends() >= MAX_FRIENDS) {
        this.sendJson(ws, {
          type: "respondFriendResult",
          reqId,
          fromWatcherId: fromId,
          ok: false,
          reason: "friendsFull",
        });
        return;
      }

      const fallbackUser = String(pendingRows[0].from_username || "Friend");
      const fallbackAvatar = String(pendingRows[0].from_avatar_id || "");

      let finalizeRes = null;
      try {
        const snap = this.buildLiveSnapshot();
        const stub = this.env.PRESENCE.getByName(fromId);
        finalizeRes = await withTimeout(stub.finalizeFriendAccept(snap), 4500);
      } catch {
        finalizeRes = null;
      }

      if (!finalizeRes) {
        this.sendJson(ws, {
          type: "respondFriendResult",
          reqId,
          fromWatcherId: fromId,
          ok: false,
          reason: "error",
        });
        return;
      }

      if (!finalizeRes.ok) {
        if (finalizeRes.reason === "blocked" || finalizeRes.reason === "unauthorized") {
          this.ctx.storage.sql.exec("DELETE FROM friend_requests WHERE from_id = ?", fromId);
        }
        this.sendJson(ws, {
          type: "respondFriendResult",
          reqId,
          fromWatcherId: fromId,
          ok: false,
          reason: finalizeRes.reason || "unavailable",
        });
        return;
      }

      const acceptedFriend = finalizeRes.friend
        ? {
            watcherId: fromId,
            username: clampString(finalizeRes.friend.username || fallbackUser, 32) || fallbackUser,
            avatarId: clampString(finalizeRes.friend.avatarId ?? fallbackAvatar, 48),
            online: Boolean(finalizeRes.friend.online),
            inRoom: Boolean(finalizeRes.friend.inRoom),
            mediaLabel: clampString(finalizeRes.friend.mediaLabel || "", 80),
            lastSeenAt: Number(finalizeRes.friend.lastSeenAt || nowMs),
          }
        : {
            watcherId: fromId,
            username: fallbackUser,
            avatarId: fallbackAvatar,
            online: false,
            inRoom: false,
            mediaLabel: "",
            lastSeenAt: nowMs,
          };

      this.ctx.storage.sql.exec("DELETE FROM friend_requests WHERE from_id = ?", fromId);
      this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", fromId);
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, status, created_at, updated_at)
         VALUES (?, ?, ?, 'friend', ?, ?)`,
        fromId,
        acceptedFriend.username,
        acceptedFriend.avatarId,
        nowMs,
        nowMs,
      );

      if (acceptedFriend.online) {
        this.ensureSubscribersHydrated();
        this.onlineSubscribers.add(fromId);
        this.flushSubscribersToAttachment();
      }

      this.sendJson(ws, {
        type: "respondFriendResult",
        reqId,
        fromWatcherId: fromId,
        ok: true,
        action: "accept",
        friend: acceptedFriend,
      });
      return;
    }

    if (msg.type === "removeFriend") {
      const reqId = clampString(msg.reqId || "", 36);
      const targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      const block = Boolean(msg.block);

      if (!WATCHER_ID_RE.test(selfId) || !WATCHER_ID_RE.test(targetId) || targetId === selfId) {
        this.sendJson(ws, {
          type: "removeFriendResult",
          reqId,
          targetId,
          ok: false,
          reason: "invalid",
        });
        return;
      }

      if (block) {
        const prevFriend = this.getFriendRow(targetId);
        const preservedName = clampString(prevFriend?.username || "User", 32) || "User";
        const preservedAv = clampString(prevFriend?.avatar_id || "", 48);
        this.ctx.storage.sql.exec(
          `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, status, created_at, updated_at)
           VALUES (?, ?, ?, 'blocked', ?, ?)`,
          targetId,
          preservedName,
          preservedAv,
          nowMs,
          nowMs,
        );
        this.ctx.storage.sql.exec("DELETE FROM friend_requests WHERE from_id = ?", targetId);
        this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", targetId);
      } else {
        this.ctx.storage.sql.exec("DELETE FROM friends WHERE peer_id = ?", targetId);
      }

      this.ensureSubscribersHydrated();
      if (this.onlineSubscribers.delete(targetId)) {
        this.flushSubscribersToAttachment();
      }
      try {
        await this.env.PRESENCE.getByName(targetId).notifyFriendRemoved(selfId);
      } catch {}

      this.sendJson(ws, {
        type: "removeFriendResult",
        reqId,
        targetId,
        ok: true,
        blocked: block,
      });
      return;
    }

    if (msg.type === "unblockUser") {
      const reqId = clampString(msg.reqId || "", 36);
      const targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      if (!WATCHER_ID_RE.test(selfId) || !WATCHER_ID_RE.test(targetId) || targetId === selfId) {
        this.sendJson(ws, {
          type: "unblockResult",
          reqId,
          targetId,
          ok: false,
          reason: "invalid",
        });
        return;
      }
      this.ctx.storage.sql.exec(
        "DELETE FROM friends WHERE peer_id = ? AND status = 'blocked'",
        targetId,
      );
      this.sendJson(ws, {
        type: "unblockResult",
        reqId,
        targetId,
        ok: true,
      });
      return;
    }

    if (msg.type === "sendDirectMessage") {
      const reqId = clampString(msg.reqId || "", 36);
      const targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      const msgId = clampString(msg.msgId || "", 36);
      const kind = msg.kind === "partyInvite" ? "partyInvite" : "text";
      const text = clampMultiline(msg.text || "", 1000);
      const replyToId = clampString(msg.replyToId || "", 36);
      const invite = kind === "partyInvite" ? sanitizeInviteTicket(msg.invite, true) : null;

      if (!this.checkRateLimit(this.dmRateState, ws, DM_RATE_LIMIT, nowMs)) {
        this.sendJson(ws, {
          type: "dmSendResult",
          reqId,
          msgId,
          targetId,
          delivered: false,
          reason: "rateLimited",
        });
        return;
      }

      if (
        !WATCHER_ID_RE.test(selfId) ||
        !WATCHER_ID_RE.test(targetId) ||
        targetId === selfId ||
        !msgId ||
        (!text && !invite)
      ) {
        this.sendJson(ws, {
          type: "dmSendResult",
          reqId,
          msgId,
          targetId,
          delivered: false,
          reason: "invalid",
        });
        return;
      }

      const friendRow = this.getFriendRow(targetId);
      if (!friendRow || friendRow.status !== "friend") {
        this.sendJson(ws, {
          type: "dmSendResult",
          reqId,
          msgId,
          targetId,
          delivered: false,
          reason: "notFriends",
        });
        return;
      }

      try {
        const snap = this.buildLiveSnapshot();
        const stub = this.env.PRESENCE.getByName(targetId);
        const res = await withTimeout(
          stub.deliverDirectMessage({
            fromId: selfId,
            fromUsername: snap.username,
            fromAvatarId: snap.avatarId,
            msgId,
            text,
            replyToId: replyToId || null,
            kind,
            invite,
            sentAt: nowMs,
          }),
          4500,
        );
        this.sendJson(ws, {
          type: "dmSendResult",
          reqId,
          msgId,
          targetId,
          delivered: Boolean(res?.delivered),
          online: Boolean(res?.online),
          queued: Boolean(res?.queued),
          reason: res ? (res.reason || null) : "error",
          sentAt: nowMs,
        });
      } catch {
        this.sendJson(ws, {
          type: "dmSendResult",
          reqId,
          msgId,
          targetId,
          delivered: false,
          reason: "error",
        });
      }
      return;
    }

    if (
      msg.type === "dmTyping" ||
      msg.type === "dmRead" ||
      msg.type === "dmReaction" ||
      msg.type === "dmKnock"
    ) {
      if (!this.checkRateLimit(this.ephemeralRateState, ws, EPHEMERAL_RATE_LIMIT, nowMs)) {
        return;
      }
      const targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      if (!WATCHER_ID_RE.test(selfId) || !WATCHER_ID_RE.test(targetId) || targetId === selfId) {
        return;
      }
      const friendRow = this.getFriendRow(targetId);
      if (!friendRow || friendRow.status !== "friend") return;

      if (msg.type === "dmTyping") {
        const prev = this.typingCooldowns.get(targetId) || 0;
        if (nowMs - prev < TYPING_COOLDOWN_MS) return;
        this.typingCooldowns.set(targetId, nowMs);
        if (this.typingCooldowns.size > 64) {
          for (const [k, ts] of this.typingCooldowns.entries()) {
            if (nowMs - ts >= TYPING_COOLDOWN_MS) this.typingCooldowns.delete(k);
          }
        }
      }

      if (msg.type === "dmKnock") {
        const prev = this.knockCooldowns.get(targetId) || 0;
        if (nowMs - prev < KNOCK_COOLDOWN_MS) return;
        this.knockCooldowns.set(targetId, nowMs);
        if (this.knockCooldowns.size > 64) {
          for (const [k, ts] of this.knockCooldowns.entries()) {
            if (nowMs - ts >= KNOCK_COOLDOWN_MS) this.knockCooldowns.delete(k);
          }
        }
      }

      const snap = msg.type === "dmKnock" ? this.buildLiveSnapshot() : null;
      const payload = {
        type: msg.type,
        fromWatcherId: selfId,
        fromUsername: msg.type === "dmKnock" ? snap?.username || att.username || "Friend" : undefined,
        fromAvatarId: msg.type === "dmKnock" ? snap?.avatarId || att.avatarId || "" : undefined,
        isTyping: msg.type === "dmTyping" ? Boolean(msg.isTyping) : undefined,
        upToTs: msg.type === "dmRead" && Number.isFinite(Number(msg.upToTs)) ? Number(msg.upToTs) : undefined,
        msgId: msg.type === "dmReaction" ? clampString(msg.msgId || "", 36) : undefined,
        emoji: msg.type === "dmReaction" ? clampString(msg.emoji || "", 16) : undefined,
        added: msg.type === "dmReaction" ? Boolean(msg.added) : undefined,
        sentAt: nowMs,
      };
      if (msg.type === "dmReaction" && (!payload.msgId || !payload.emoji)) return;

      try {
        await this.env.PRESENCE.getByName(targetId).deliverDmEphemeral(payload);
      } catch {}
      return;
    }

    if (msg.type === "dmEdit" || msg.type === "dmDelete") {
      if (!this.checkRateLimit(this.ephemeralRateState, ws, EPHEMERAL_RATE_LIMIT, nowMs)) {
        return;
      }
      const targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      const msgId = clampString(msg.msgId || "", 36);
      if (
        !WATCHER_ID_RE.test(selfId) ||
        !WATCHER_ID_RE.test(targetId) ||
        targetId === selfId ||
        !msgId
      ) {
        return;
      }
      const friendRow = this.getFriendRow(targetId);
      if (!friendRow || friendRow.status !== "friend") return;

      if (msg.type === "dmEdit") {
        const text = clampMultiline(msg.text || "", 1000);
        if (!text) return;
        try {
          await this.env.PRESENCE.getByName(targetId).deliverDmMutation({
            type: "dmEdit",
            fromWatcherId: selfId,
            msgId,
            text,
            editedAtMs: nowMs,
          });
        } catch {}
        return;
      }

      try {
        await this.env.PRESENCE.getByName(targetId).deliverDmMutation({
          type: "dmDelete",
          fromWatcherId: selfId,
          msgId,
        });
      } catch {}
      return;
    }

    if (msg.type === "sendInvite") {
      const reqId = clampString(msg.reqId || "", 32);
      const targetId = typeof msg.targetId === "string" ? msg.targetId.trim().toLowerCase() : "";
      const targetCap = typeof msg.targetCap === "string" ? msg.targetCap.trim().toLowerCase() : "";
      const fromWatcherId =
        WATCHER_ID_RE.test(selfId)
          ? selfId
          : typeof msg.fromWatcherId === "string"
            ? msg.fromWatcherId.trim().toLowerCase()
            : "";
      const roomName = clampString(msg.roomName || "", 64);

      if (!this.checkRateLimit(this.inviteRateState, ws, INVITE_RATE_LIMIT, nowMs)) {
        this.sendJson(ws, {
          type: "inviteResult",
          reqId,
          targetId,
          delivered: false,
          reason: "rateLimited",
        });
        return;
      }

      const friendRow = this.getFriendRow(targetId);
      const isFriend = Boolean(friendRow && friendRow.status === "friend");

      if (
        !WATCHER_ID_RE.test(targetId) ||
        (!HEX32_RE.test(targetCap) && !isFriend) ||
        !WATCHER_ID_RE.test(fromWatcherId) ||
        targetId === fromWatcherId ||
        !roomName
      ) {
        this.sendJson(ws, {
          type: "inviteResult",
          reqId,
          targetId,
          delivered: false,
          reason: "invalid",
        });
        return;
      }

      try {
        const stub = this.env.PRESENCE.getByName(targetId);
        const snap = this.buildLiveSnapshot();
        const res = await withTimeout(
          stub.deliverInvite({
            targetCap,
            fromWatcherId,
            fromUsername: clampString(msg.fromUsername || snap.username || "", 32) || "Friend",
            fromAvatarId: clampString(msg.fromAvatarId || snap.avatarId || "", 48),
            roomName,
            roomNickname: clampString(msg.roomNickname || "", 40),
            literalRoom: Boolean(msg.literalRoom),
            serverHost: clampString(msg.serverHost || "", 128),
            mediaTitle: clampString(msg.mediaTitle || "", 80),
            roomPassword: clampString(msg.roomPassword || "", 128),
          }),
          4500,
        );
        this.sendJson(ws, {
          type: "inviteResult",
          reqId,
          targetId,
          delivered: Boolean(res?.delivered),
          reason: res ? (res.reason || null) : "error",
        });
      } catch {
        this.sendJson(ws, {
          type: "inviteResult",
          reqId,
          targetId,
          delivered: false,
          reason: "error",
        });
      }
    }
  }

  async webSocketClose(ws) {
    const att = this.getAttachment(ws);
    if (att && att.authed && this.getAuthedSockets(ws).length === 0) {
      const nowMs = Date.now();
      const meta = this.readMeta();
      const selfId = att.selfId || meta?.selfId || "";
      this.ctx.storage.sql.exec(
        "UPDATE presence_meta SET last_seen_at = ?, updated_at = ? WHERE id = 1",
        nowMs,
        nowMs,
      );
      this.ensureSubscribersHydrated();
      if (this.onlineSubscribers.size > 0 && WATCHER_ID_RE.test(selfId)) {
        await this.pushStateToOnlineSubscribers({
          watcherId: selfId,
          username: att.username || meta?.username || "Friend",
          avatarId: att.avatarId || meta?.avatarId || "",
          online: false,
          inRoom: false,
          mediaLabel: "",
          lastSeenAt: nowMs,
        });
      }
      this.onlineSubscribers.clear();
    }
    try {
      ws.close();
    } catch {}
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }

  async peekPresence(rawCap) {
    const cap = typeof rawCap === "string" ? rawCap.trim().toLowerCase() : "";
    if (!HEX32_RE.test(cap)) {
      return { online: false, inRoom: false };
    }
    const meta = this.readMeta();
    if (!meta || !meta.capHash) {
      return { online: false, inRoom: false };
    }
    const capHash = await sha256Hex(cap);
    if (!constantTimeEqualHex(capHash, meta.capHash)) {
      return { online: false, inRoom: false };
    }
    const authed = this.getAuthedSockets().filter((s) => !s.att.invisible);
    return {
      online: authed.length > 0,
      inRoom: authed.some((s) => Boolean(s.att.inRoom)),
    };
  }

  async subscribeAndPeekFriend(callerSnap) {
    const fromId =
      typeof callerSnap?.watcherId === "string" ? callerSnap.watcherId.trim().toLowerCase() : "";
    if (!WATCHER_ID_RE.test(fromId)) return { ok: false };
    const friendRow = this.getFriendRow(fromId);
    if (!friendRow || friendRow.status !== "friend") {
      return { ok: false, reason: "notFriends" };
    }

    const cleanName = clampString(callerSnap.username || friendRow.username || "", 32) || "Friend";
    const cleanAv = clampString(callerSnap.avatarId ?? friendRow.avatar_id ?? "", 48);
    if (cleanName !== friendRow.username || cleanAv !== friendRow.avatar_id) {
      this.ctx.storage.sql.exec(
        "UPDATE friends SET username = ?, avatar_id = ?, updated_at = ? WHERE peer_id = ?",
        cleanName,
        cleanAv,
        Date.now(),
        fromId,
      );
    }

    const snap = this.buildLiveSnapshot();
    if (this.getAuthedSockets().length > 0) {
      this.ensureSubscribersHydrated();
      if (!this.onlineSubscribers.has(fromId)) {
        this.onlineSubscribers.add(fromId);
        this.flushSubscribersToAttachment();
      }
      if (callerSnap.online) {
        this.broadcastToAuthed({
          type: "friendPresence",
          watcherId: fromId,
          username: cleanName,
          avatarId: cleanAv,
          online: true,
          inRoom: Boolean(callerSnap.inRoom),
          mediaLabel: clampString(callerSnap.mediaLabel || "", 80),
          lastSeenAt: Number(callerSnap.lastSeenAt || Date.now()),
        });
      }
    }

    return {
      ok: true,
      friend: {
        watcherId: snap.watcherId || "",
        username: snap.username,
        avatarId: snap.avatarId,
        online: snap.online,
        inRoom: snap.inRoom,
        mediaLabel: snap.mediaLabel,
        lastSeenAt: snap.lastSeenAt,
      },
    };
  }

  async pushFriendPresence(peerSnap) {
    const peerId =
      typeof peerSnap?.watcherId === "string" ? peerSnap.watcherId.trim().toLowerCase() : "";
    if (!WATCHER_ID_RE.test(peerId)) return { online: false };
    const friendRow = this.getFriendRow(peerId);
    if (!friendRow || friendRow.status !== "friend") {
      this.ensureSubscribersHydrated();
      if (this.onlineSubscribers.delete(peerId)) {
        this.flushSubscribersToAttachment();
      }
      return { online: false };
    }

    const authed = this.getAuthedSockets();
    if (authed.length === 0) {
      return { online: false };
    }

    const cleanName = clampString(peerSnap.username || friendRow.username || "", 32) || "Friend";
    const cleanAv = clampString(peerSnap.avatarId ?? friendRow.avatar_id ?? "", 48);
    const lastSeenAt = Number(peerSnap.lastSeenAt || Date.now());
    const isOnline = Boolean(peerSnap.online);

    this.ensureSubscribersHydrated();
    let subChanged = false;
    if (isOnline && !this.onlineSubscribers.has(peerId)) {
      this.onlineSubscribers.add(peerId);
      subChanged = true;
    } else if (!isOnline && this.onlineSubscribers.delete(peerId)) {
      subChanged = true;
    }
    if (subChanged) {
      this.flushSubscribersToAttachment();
    }

    if (cleanName !== friendRow.username || cleanAv !== friendRow.avatar_id || !isOnline) {
      this.ctx.storage.sql.exec(
        "UPDATE friends SET username = ?, avatar_id = ?, updated_at = ? WHERE peer_id = ?",
        cleanName,
        cleanAv,
        lastSeenAt,
        peerId,
      );
    }

    this.broadcastToAuthed({
      type: "friendPresence",
      watcherId: peerId,
      username: cleanName,
      avatarId: cleanAv,
      online: isOnline,
      inRoom: Boolean(peerSnap.inRoom),
      mediaLabel: clampString(peerSnap.mediaLabel || "", 80),
      lastSeenAt,
    });
    return { online: true };
  }

  async deliverFriendRequest(req) {
    if (!req || typeof req !== "object") return { ok: false, reason: "invalid" };
    const fromId = typeof req.fromId === "string" ? req.fromId.trim().toLowerCase() : "";
    const friendTag = typeof req.friendTag === "string" ? req.friendTag.trim().toLowerCase() : "";
    const targetCap = typeof req.targetCap === "string" ? req.targetCap.trim().toLowerCase() : "";
    if (!WATCHER_ID_RE.test(fromId)) return { ok: false, reason: "invalid" };

    const meta = this.readMeta();
    if (!meta) return { ok: false, reason: "notFound" };

    const existingFriend = this.getFriendRow(fromId);
    if (existingFriend?.status === "blocked") {
      return { ok: false, reason: "unavailable" };
    }
    if (existingFriend?.status === "friend") {
      return { ok: true, status: "alreadyFriends", peer: this.buildLiveSnapshot(meta) };
    }

    const nowMs = Date.now();
    const declined = this.ctx.storage.sql
      .exec("SELECT status, updated_at FROM friend_requests WHERE from_id = ?", fromId)
      .toArray();
    if (
      declined.length > 0 &&
      declined[0].status === "declined" &&
      nowMs - Number(declined[0].updated_at || 0) < DECLINE_COOLDOWN_MS
    ) {
      return { ok: false, reason: "unavailable" };
    }

    let authorized = false;
    if (HEX6_RE.test(friendTag) && meta.friendTagHash) {
      const hash = await sha256Hex(friendTag);
      authorized = constantTimeEqualHex(hash, meta.friendTagHash);
    }
    if (!authorized && HEX32_RE.test(targetCap) && meta.capHash) {
      const hash = await sha256Hex(targetCap);
      authorized = constantTimeEqualHex(hash, meta.capHash);
    }
    if (!authorized) {
      return { ok: false, reason: "invalidCode" };
    }

    const fromUsername = clampString(req.fromUsername || "", 32) || "Friend";
    const fromAvatarId = clampString(req.fromAvatarId || "", 48);

    // Check for mutual add (we already sent an outbound request to fromId).
    const mutual = this.ctx.storage.sql
      .exec("SELECT target_id FROM outbound_requests WHERE target_id = ?", fromId)
      .toArray();
    if (mutual.length > 0) {
      if (this.countActiveFriends() >= MAX_FRIENDS) {
        return { ok: false, reason: "unavailable" };
      }
      this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", fromId);
      this.ctx.storage.sql.exec("DELETE FROM friend_requests WHERE from_id = ?", fromId);
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, status, created_at, updated_at)
         VALUES (?, ?, ?, 'friend', ?, ?)`,
        fromId,
        fromUsername,
        fromAvatarId,
        nowMs,
        nowMs,
      );
      if (req.online) {
        this.ensureSubscribersHydrated();
        this.onlineSubscribers.add(fromId);
        this.flushSubscribersToAttachment();
      }
      const friendObj = {
        watcherId: fromId,
        username: fromUsername,
        avatarId: fromAvatarId,
        online: Boolean(req.online),
        inRoom: Boolean(req.inRoom),
        mediaLabel: clampString(req.mediaLabel || "", 80),
        lastSeenAt: Number(req.lastSeenAt || nowMs),
      };
      this.broadcastToAuthed({ type: "friendAccepted", friend: friendObj });
      return { ok: true, status: "accepted", peer: this.buildLiveSnapshot(meta) };
    }

    const pendingCount = Number(
      this.ctx.storage.sql
        .exec("SELECT COUNT(*) AS cnt FROM friend_requests WHERE status = 'pending'")
        .toArray()[0]?.cnt || 0,
    );
    const alreadyPending = declined.length > 0 && declined[0].status === "pending";
    if (!alreadyPending && pendingCount >= MAX_PENDING_REQUESTS) {
      return { ok: false, reason: "unavailable" };
    }

    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO friend_requests (from_id, from_username, from_avatar_id, status, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', ?, ?)`,
      fromId,
      fromUsername,
      fromAvatarId,
      nowMs,
      nowMs,
    );

    this.broadcastToAuthed({
      type: "friendRequest",
      fromWatcherId: fromId,
      fromUsername,
      fromAvatarId,
      sentAt: nowMs,
    });
    return { ok: true, status: "sent" };
  }

  async finalizeFriendAccept(peerSnap) {
    const peerId =
      typeof peerSnap?.watcherId === "string" ? peerSnap.watcherId.trim().toLowerCase() : "";
    if (!WATCHER_ID_RE.test(peerId)) return { ok: false };

    const existingFriend = this.getFriendRow(peerId);
    if (existingFriend?.status === "blocked") {
      return { ok: false, reason: "blocked" };
    }

    const outbound = this.ctx.storage.sql
      .exec("SELECT target_id FROM outbound_requests WHERE target_id = ?", peerId)
      .toArray();
    if (outbound.length === 0 && existingFriend?.status !== "friend") {
      return { ok: false, reason: "unauthorized" };
    }

    const nowMs = Date.now();
    const cleanName = clampString(peerSnap.username || "", 32) || "Friend";
    const cleanAv = clampString(peerSnap.avatarId || "", 48);

    this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", peerId);
    this.ctx.storage.sql.exec("DELETE FROM friend_requests WHERE from_id = ?", peerId);
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO friends (peer_id, username, avatar_id, status, created_at, updated_at)
       VALUES (?, ?, ?, 'friend', ?, ?)`,
      peerId,
      cleanName,
      cleanAv,
      nowMs,
      nowMs,
    );

    if (peerSnap.online) {
      this.ensureSubscribersHydrated();
      this.onlineSubscribers.add(peerId);
      this.flushSubscribersToAttachment();
    }

    const friendObj = {
      watcherId: peerId,
      username: cleanName,
      avatarId: cleanAv,
      online: Boolean(peerSnap.online),
      inRoom: Boolean(peerSnap.inRoom),
      mediaLabel: clampString(peerSnap.mediaLabel || "", 80),
      lastSeenAt: Number(peerSnap.lastSeenAt || nowMs),
    };
    this.broadcastToAuthed({ type: "friendAccepted", friend: friendObj });

    return { ok: true, friend: this.buildLiveSnapshot() };
  }

  async notifyFriendRemoved(peerId) {
    const cleanId = typeof peerId === "string" ? peerId.trim().toLowerCase() : "";
    if (!WATCHER_ID_RE.test(cleanId)) return { ok: false };
    this.ctx.storage.sql.exec(
      "DELETE FROM friends WHERE peer_id = ? AND status = 'friend'",
      cleanId,
    );
    this.ctx.storage.sql.exec("DELETE FROM outbound_requests WHERE target_id = ?", cleanId);
    this.ensureSubscribersHydrated();
    if (this.onlineSubscribers.delete(cleanId)) {
      this.flushSubscribersToAttachment();
    }
    this.broadcastToAuthed({ type: "friendRemoved", watcherId: cleanId });
    return { ok: true };
  }

  async deliverDirectMessage(dm) {
    if (!dm || typeof dm !== "object") {
      return { delivered: false, reason: "invalid" };
    }
    const fromId = typeof dm.fromId === "string" ? dm.fromId.trim().toLowerCase() : "";
    const msgId = clampString(dm.msgId || "", 36);
    if (!WATCHER_ID_RE.test(fromId) || !msgId) {
      return { delivered: false, reason: "invalid" };
    }

    const friendRow = this.getFriendRow(fromId);
    if (!friendRow || friendRow.status !== "friend") {
      return { delivered: false, reason: "unauthorized" };
    }

    const kind = dm.kind === "partyInvite" ? "partyInvite" : "text";
    const text = clampMultiline(dm.text || "", 1000);
    const replyToId = dm.replyToId ? clampString(dm.replyToId, 36) : null;
    const fromUsername = clampString(dm.fromUsername || friendRow.username || "", 32) || "Friend";
    const fromAvatarId = clampString(dm.fromAvatarId ?? friendRow.avatar_id ?? "", 48);
    const sentAt = Number(dm.sentAt || Date.now());

    const authed = this.getAuthedSockets();
    if (authed.length > 0) {
      // Zero SQLite writes when recipient is actively connected.
      const liveInvite = kind === "partyInvite" ? sanitizeInviteTicket(dm.invite, true) : null;
      const sentCount = this.broadcastToAuthed({
        type: "directMessage",
        msgId,
        fromWatcherId: fromId,
        fromUsername,
        fromAvatarId,
        text,
        replyToId,
        kind,
        invite: liveInvite,
        sentAt,
      });
      if (sentCount > 0) {
        return { delivered: true, online: true, queued: false };
      }
    }

    // Store-and-forward offline drop-box (strictly capped at 50 messages, strips roomPassword).
    const safeInvite = kind === "partyInvite" ? sanitizeInviteTicket(dm.invite, false) : null;
    const count = Number(
      this.ctx.storage.sql.exec("SELECT COUNT(*) AS cnt FROM offline_inbox").toArray()[0]?.cnt || 0,
    );
    if (count >= MAX_OFFLINE_INBOX) {
      this.ctx.storage.sql.exec(
        "DELETE FROM offline_inbox WHERE seq IN (SELECT seq FROM offline_inbox ORDER BY seq ASC LIMIT ?)",
        count - MAX_OFFLINE_INBOX + 1,
      );
    }

    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO offline_inbox
       (msg_id, from_id, from_username, from_avatar_id, text, reply_to_id, kind, invite_json, sent_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      msgId,
      fromId,
      fromUsername,
      fromAvatarId,
      text,
      replyToId || "",
      kind,
      safeInvite ? JSON.stringify(safeInvite) : "",
      sentAt,
    );

    const existingAlarm = await this.ctx.storage.getAlarm();
    if (!existingAlarm) {
      await this.ctx.storage.setAlarm(sentAt + OFFLINE_INBOX_TTL_MS);
    }

    return { delivered: true, online: false, queued: true };
  }

  async deliverDmEphemeral(payload) {
    if (!payload || typeof payload !== "object") return { delivered: false };
    const fromId =
      typeof payload.fromWatcherId === "string" ? payload.fromWatcherId.trim().toLowerCase() : "";
    if (!WATCHER_ID_RE.test(fromId)) return { delivered: false };
    const friendRow = this.getFriendRow(fromId);
    if (!friendRow || friendRow.status !== "friend") return { delivered: false };
    const authed = this.getAuthedSockets();
    if (authed.length === 0) return { delivered: false };
    this.broadcastToAuthed(payload);
    return { delivered: true };
  }

  async deliverDmMutation(payload) {
    if (!payload || typeof payload !== "object") return { ok: false };
    const fromId =
      typeof payload.fromWatcherId === "string" ? payload.fromWatcherId.trim().toLowerCase() : "";
    const msgId = clampString(payload.msgId || "", 36);
    if (!WATCHER_ID_RE.test(fromId) || !msgId) return { ok: false };
    const friendRow = this.getFriendRow(fromId);
    if (!friendRow || friendRow.status !== "friend") return { ok: false };

    if (payload.type === "dmEdit") {
      const text = clampMultiline(payload.text || "", 1000);
      if (!text) return { ok: false };
      const editedAtMs = Number(payload.editedAtMs || Date.now());
      this.ctx.storage.sql.exec(
        "UPDATE offline_inbox SET text = ? WHERE msg_id = ? AND from_id = ?",
        text,
        msgId,
        fromId,
      );
      if (this.getAuthedSockets().length > 0) {
        this.broadcastToAuthed({
          type: "dmEdit",
          fromWatcherId: fromId,
          msgId,
          text,
          editedAtMs,
        });
      }
      return { ok: true };
    }

    if (payload.type === "dmDelete") {
      this.ctx.storage.sql.exec(
        "DELETE FROM offline_inbox WHERE msg_id = ? AND from_id = ?",
        msgId,
        fromId,
      );
      if (this.getAuthedSockets().length > 0) {
        this.broadcastToAuthed({
          type: "dmDelete",
          fromWatcherId: fromId,
          msgId,
        });
      }
      return { ok: true };
    }

    return { ok: false };
  }

  async deliverInvite(invite) {
    if (!invite || typeof invite !== "object") {
      return { delivered: false, reason: "invalid" };
    }
    const fromWatcherId =
      typeof invite.fromWatcherId === "string" ? invite.fromWatcherId.trim().toLowerCase() : "";
    const roomName = clampString(invite.roomName || "", 64);
    if (!WATCHER_ID_RE.test(fromWatcherId) || !roomName) {
      return { delivered: false, reason: "invalid" };
    }

    const friendRow = this.getFriendRow(fromWatcherId);
    if (friendRow?.status === "blocked") {
      return { delivered: false, reason: "unauthorized" };
    }

    const isFriend = Boolean(friendRow && friendRow.status === "friend");
    const cap = typeof invite.targetCap === "string" ? invite.targetCap.trim().toLowerCase() : "";
    const meta = this.readMeta();
    if (!meta) {
      return { delivered: false, reason: "offline" };
    }

    if (!isFriend) {
      if (!HEX32_RE.test(cap) || !meta.capHash) {
        return { delivered: false, reason: "unauthorized" };
      }
      const capHash = await sha256Hex(cap);
      if (!constantTimeEqualHex(capHash, meta.capHash)) {
        return { delivered: false, reason: "unauthorized" };
      }
    }

    const authed = this.getAuthedSockets();
    if (authed.length === 0) {
      return { delivered: false, reason: "offline" };
    }

    const nowMs = Date.now();
    const coolKey = `${fromWatcherId}:${roomName}`;
    const prevAt = this.senderCooldowns.get(coolKey) || 0;
    if (nowMs - prevAt < SENDER_COOLDOWN_MS) {
      return { delivered: true, reason: "coalesced" };
    }
    this.senderCooldowns.set(coolKey, nowMs);
    if (this.senderCooldowns.size > 64) {
      for (const [k, ts] of this.senderCooldowns.entries()) {
        if (nowMs - ts >= SENDER_COOLDOWN_MS) {
          this.senderCooldowns.delete(k);
        }
      }
    }

    const payload = {
      type: "invite",
      inviteId: crypto.randomUUID().slice(0, 12),
      fromWatcherId,
      fromUsername: clampString(invite.fromUsername || "", 32) || "Friend",
      fromAvatarId: clampString(invite.fromAvatarId || "", 48),
      roomName,
      roomNickname: clampString(invite.roomNickname || "", 40),
      literalRoom: Boolean(invite.literalRoom),
      serverHost: clampString(invite.serverHost || "", 128),
      mediaTitle: clampString(invite.mediaTitle || "", 80),
      // Kept ephemeral in-flight only; never persisted to SQLite storage.
      roomPassword: clampString(invite.roomPassword || "", 128),
      sentAt: nowMs,
    };

    for (const { ws } of authed) {
      this.sendJson(ws, payload);
    }
    return { delivered: true, reason: null };
  }

  async claimHandle(input) {
    const handleKey = typeof input?.handleKey === "string" ? input.handleKey.trim().toLowerCase() : "";
    const watcherId = typeof input?.watcherId === "string" ? input.watcherId.trim().toLowerCase() : "";
    const friendTag = typeof input?.friendTag === "string" ? input.friendTag.trim().toLowerCase() : "";
    if (!handleKey || !WATCHER_ID_RE.test(watcherId) || !HEX6_RE.test(friendTag)) {
      return { ok: false, reason: "invalid" };
    }
    const existing = this.ctx.storage.sql
      .exec("SELECT watcher_id FROM handle_claims WHERE handle_key = ?", handleKey)
      .toArray();
    if (existing.length > 0 && String(existing[0].watcher_id) !== watcherId) {
      return { ok: false, reason: "taken" };
    }
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO handle_claims (handle_key, watcher_id, friend_tag, updated_at) VALUES (?, ?, ?, ?)",
      handleKey,
      watcherId,
      friendTag,
      Date.now(),
    );
    return { ok: true };
  }

  async releaseHandle(input) {
    const handleKey = typeof input?.handleKey === "string" ? input.handleKey.trim().toLowerCase() : "";
    const watcherId = typeof input?.watcherId === "string" ? input.watcherId.trim().toLowerCase() : "";
    if (!handleKey || !WATCHER_ID_RE.test(watcherId)) {
      return { ok: false };
    }
    this.ctx.storage.sql.exec(
      "DELETE FROM handle_claims WHERE handle_key = ? AND watcher_id = ?",
      handleKey,
      watcherId,
    );
    return { ok: true };
  }

  async resolveHandle(handleKey) {
    const clean = typeof handleKey === "string" ? handleKey.trim().toLowerCase() : "";
    if (!clean) return null;
    const rows = this.ctx.storage.sql
      .exec("SELECT watcher_id, friend_tag FROM handle_claims WHERE handle_key = ?", clean)
      .toArray();
    if (rows.length === 0) return null;
    return {
      watcherId: String(rows[0].watcher_id),
      friendTag: String(rows[0].friend_tag),
    };
  }
}
