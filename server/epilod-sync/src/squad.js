import { DurableObject } from "cloudflare:workers";
import { flushCfUsageCounters } from "./betaObservability.js";

const MAX_SQUAD_MEMBERS = 6;
const MAX_SQUAD_MESSAGES = 40;
const SQUAD_MSG_TTL_MS = 14 * 86_400_000;
const WATCHER_ID_RE = /^w_[0-9a-f]{24}$/;
const HEX64_RE = /^[0-9a-f]{64}$/i;
const HEX128_RE = /^[0-9a-f]{128}$/i;
const SQUAD_SIG_MAX_SKEW_MS = 5 * 60_000;
const TEXT_ENCODER = new TextEncoder();

function clampText(raw, maxLen) {
  return typeof raw === "string" ? raw.trim().slice(0, maxLen) : "";
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

async function verifySquadEd25519({ pubkeyHex, sigHex, action, squadId, watcherId, ts, nowMs }) {
  if (
    !HEX64_RE.test(pubkeyHex) ||
    !HEX128_RE.test(sigHex) ||
    !WATCHER_ID_RE.test(watcherId) ||
    !squadId ||
    !Number.isFinite(ts) ||
    Math.abs(nowMs - ts) > SQUAD_SIG_MAX_SKEW_MS
  ) {
    return false;
  }
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      hexToBytes(pubkeyHex),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const msg = TEXT_ENCODER.encode(`epilod-squad-v1:${action}:${squadId}:${watcherId}:${ts}`);
    return await crypto.subtle.verify("Ed25519", key, hexToBytes(sigHex), msg);
  } catch {
    return false;
  }
}

function jsonResp(body, status = 200, corsOrigin = null) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
  if (corsOrigin) {
    headers["Access-Control-Allow-Origin"] = corsOrigin;
    headers["Vary"] = "Origin";
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function randomHex(byteCount = 32) {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function extractSquadToken(request, body = null) {
  const hdr =
    (request.headers.get("X-Squad-Token") || "").trim() ||
    (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (hdr) return hdr;
  return typeof body?.memberToken === "string" ? body.memberToken.trim() : "";
}

export class SquadDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.schemaReady = false;
    this.usageCounters = {};
    this.lastUsageFlushAt = 0;
  }

  bumpUsage(category, amount = 1) {
    if (!category) return;
    this.usageCounters[category] = (this.usageCounters[category] || 0) + amount;
  }

  flushUsageIfDue(nowMs = Date.now()) {
    if (!this.env?.ANALYTICS_DB) return;
    const keys = Object.keys(this.usageCounters);
    if (keys.length === 0) return;
    let total = 0;
    for (const k of keys) total += this.usageCounters[k] || 0;
    if (total < 10 && nowMs - this.lastUsageFlushAt < 30_000) return;
    const snap = this.usageCounters;
    this.usageCounters = {};
    this.lastUsageFlushAt = nowMs;
    this.ctx.waitUntil(
      flushCfUsageCounters(this.env.ANALYTICS_DB, snap, nowMs).catch(() => {}),
    );
  }

  ensureSchema() {
    if (this.schemaReady) return;
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS squad_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        name TEXT NOT NULL DEFAULT 'Watch Squad',
        owner_id TEXT NOT NULL DEFAULT '',
        invite_code_hash TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS squad_members (
        watcher_id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        avatar_id TEXT NOT NULL DEFAULT '',
        pubkey TEXT NOT NULL DEFAULT '',
        member_token_hash TEXT NOT NULL DEFAULT '',
        joined_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS squad_messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        msg_id TEXT NOT NULL UNIQUE,
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        text TEXT NOT NULL,
        room_code TEXT NOT NULL DEFAULT '',
        sent_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_squad_msg_sent ON squad_messages(sent_at);
    `);
    try {
      this.ctx.storage.sql.exec("ALTER TABLE squad_members ADD COLUMN pubkey TEXT NOT NULL DEFAULT ''");
    } catch {}
    this.schemaReady = true;
  }

  async alarm() {
    this.ensureSchema();
    const cutoff = Date.now() - SQUAD_MSG_TTL_MS;
    this.ctx.storage.sql.exec("DELETE FROM squad_messages WHERE sent_at < ?", cutoff);
  }

  readSquadSnapshot() {
    const meta = this.ctx.storage.sql.exec("SELECT name, owner_id, created_at FROM squad_meta WHERE id = 1").toArray()[0];
    const members = this.ctx.storage.sql
      .exec("SELECT watcher_id, username, avatar_id, joined_at FROM squad_members ORDER BY joined_at ASC")
      .toArray()
      .map((m) => ({
        watcherId: String(m.watcher_id),
        username: String(m.username),
        avatarId: String(m.avatar_id || ""),
        joinedAt: Number(m.joined_at || 0),
      }));
    const messages = this.ctx.storage.sql
      .exec("SELECT seq, msg_id, sender_id, sender_name, text, room_code, sent_at FROM squad_messages ORDER BY seq ASC LIMIT ?", MAX_SQUAD_MESSAGES)
      .toArray()
      .map((r) => ({
        seq: Number(r.seq),
        id: String(r.msg_id),
        senderId: String(r.sender_id),
        senderName: String(r.sender_name),
        text: String(r.text),
        roomCode: String(r.room_code || ""),
        sentAt: Number(r.sent_at || 0),
      }));
    return {
      name: meta ? String(meta.name) : "Watch Squad",
      ownerId: meta ? String(meta.owner_id) : "",
      members,
      messages,
    };
  }

  async fetch(request) {
    this.ensureSchema();
    const url = new URL(request.url);
    const nowMs = Date.now();
    this.bumpUsage("squads", 1);
    if (request.method === "POST") {
      this.bumpUsage("sqlite_writes", 1);
    }
    this.flushUsageIfDue(nowMs);
    const corsOrigin = (request.headers.get("X-Epilod-Cors-Origin") || "").trim() || null;
    const squadId = clampText(url.searchParams.get("id") || "", 40);

    if (request.method === "GET") {
      const token = extractSquadToken(request);
      if (!token) {
        return jsonResp({ ok: false, reason: "unauthorized" }, 401, corsOrigin);
      }
      const tokenHash = await sha256Hex(token);
      const memberRows = this.ctx.storage.sql
        .exec("SELECT watcher_id, member_token_hash FROM squad_members WHERE member_token_hash != ''")
        .toArray();
      const authedMember = memberRows.find((r) =>
        constantTimeEqualHex(tokenHash, String(r.member_token_hash || "")),
      );
      if (!authedMember) {
        return jsonResp({ ok: false, reason: "unauthorized" }, 401, corsOrigin);
      }
      return jsonResp({
        ok: true,
        ...this.readSquadSnapshot(),
      }, 200, corsOrigin);
    }

    if (request.method !== "POST") {
      return jsonResp({ ok: false, reason: "method" }, 405, corsOrigin);
    }

    let body = null;
    try {
      body = await request.json();
    } catch {
      return jsonResp({ ok: false, reason: "invalid" }, 400, corsOrigin);
    }
    const action = clampText(body?.action || url.searchParams.get("action") || "", 24);
    const actorId = clampText(body?.watcherId || "", 32).toLowerCase();
    const actorName = clampText(body?.username || "Watcher", 32) || "Watcher";
    const actorAvatar = clampText(body?.avatarId || "", 32);
    if (!WATCHER_ID_RE.test(actorId)) {
      return jsonResp({ ok: false, reason: "invalidWatcher" }, 400, corsOrigin);
    }

    if (action === "create") {
      const pubkey = clampText(body?.pubkey || "", 64).toLowerCase();
      const sig = clampText(body?.sig || "", 128).toLowerCase();
      const ts = Number(body?.ts);
      const validSig = await verifySquadEd25519({
        pubkeyHex: pubkey,
        sigHex: sig,
        action: "create",
        squadId,
        watcherId: actorId,
        ts,
        nowMs,
      });
      if (!validSig) {
        return jsonResp({ ok: false, reason: "invalidSignature" }, 403, corsOrigin);
      }
      const boundPubkey = await this.env?.PRESENCE?.getByName?.(actorId)?.getBoundPubkey?.().catch(() => null);
      if (boundPubkey && !constantTimeEqualHex(boundPubkey, pubkey)) {
        return jsonResp({ ok: false, reason: "watcherConflict" }, 403, corsOrigin);
      }
      const existingMeta = this.ctx.storage.sql
        .exec("SELECT 1 FROM squad_meta WHERE id = 1")
        .toArray();
      if (existingMeta.length > 0) {
        return jsonResp({ ok: false, reason: "alreadyExists" }, 409, corsOrigin);
      }
      const name = clampText(body?.name || "Watch Squad", 36) || "Watch Squad";
      const memberToken = randomHex(32);
      const inviteCode = randomHex(16);
      const [memberTokenHash, inviteCodeHash] = await Promise.all([
        sha256Hex(memberToken),
        sha256Hex(inviteCode),
      ]);
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec(
          "INSERT INTO squad_meta (id, name, owner_id, invite_code_hash, created_at) VALUES (1, ?, ?, ?, ?)",
          name,
          actorId,
          inviteCodeHash,
          nowMs,
        );
        this.ctx.storage.sql.exec(
          "INSERT INTO squad_members (watcher_id, username, avatar_id, pubkey, member_token_hash, joined_at) VALUES (?, ?, ?, ?, ?, ?)",
          actorId,
          actorName,
          actorAvatar,
          pubkey,
          memberTokenHash,
          nowMs,
        );
      });
      return jsonResp({ ok: true, ...this.readSquadSnapshot(), memberToken, inviteCode }, 200, corsOrigin);
    }

    if (action === "join") {
      const pubkey = clampText(body?.pubkey || "", 64).toLowerCase();
      const sig = clampText(body?.sig || "", 128).toLowerCase();
      const ts = Number(body?.ts);
      const validSig = await verifySquadEd25519({
        pubkeyHex: pubkey,
        sigHex: sig,
        action: "join",
        squadId,
        watcherId: actorId,
        ts,
        nowMs,
      });
      if (!validSig) {
        return jsonResp({ ok: false, reason: "invalidSignature" }, 403, corsOrigin);
      }
      const boundPubkey = await this.env?.PRESENCE?.getByName?.(actorId)?.getBoundPubkey?.().catch(() => null);
      if (boundPubkey && !constantTimeEqualHex(boundPubkey, pubkey)) {
        return jsonResp({ ok: false, reason: "watcherConflict" }, 403, corsOrigin);
      }
      const meta = this.ctx.storage.sql
        .exec("SELECT invite_code_hash FROM squad_meta WHERE id = 1")
        .toArray()[0];
      if (!meta) {
        return jsonResp({ ok: false, reason: "notFound" }, 404, corsOrigin);
      }
      const providedInvite = clampText(body?.inviteCode || "", 64);
      if (!providedInvite || !meta.invite_code_hash) {
        return jsonResp({ ok: false, reason: "unauthorized" }, 403, corsOrigin);
      }
      const providedInviteHash = await sha256Hex(providedInvite);
      if (!constantTimeEqualHex(providedInviteHash, String(meta.invite_code_hash))) {
        return jsonResp({ ok: false, reason: "unauthorized" }, 403, corsOrigin);
      }
      const existingRows = this.ctx.storage.sql
        .exec("SELECT pubkey FROM squad_members WHERE watcher_id = ?", actorId)
        .toArray();
      if (existingRows.length > 0) {
        const storedPubkey = String(existingRows[0]?.pubkey || "").toLowerCase();
        if (!storedPubkey || !constantTimeEqualHex(storedPubkey, pubkey)) {
          return jsonResp({ ok: false, reason: "watcherConflict" }, 403, corsOrigin);
        }
      } else {
        const count = Number(
          this.ctx.storage.sql.exec("SELECT COUNT(*) AS cnt FROM squad_members").toArray()[0]?.cnt || 0,
        );
        if (count >= MAX_SQUAD_MEMBERS) {
          return jsonResp({ ok: false, reason: "squadFull" }, 409, corsOrigin);
        }
      }
      const memberToken = randomHex(32);
      const memberTokenHash = await sha256Hex(memberToken);
      if (existingRows.length > 0) {
        this.ctx.storage.sql.exec(
          "UPDATE squad_members SET username = ?, avatar_id = ?, member_token_hash = ? WHERE watcher_id = ?",
          actorName,
          actorAvatar,
          memberTokenHash,
          actorId,
        );
      } else {
        this.ctx.storage.sql.exec(
          "INSERT INTO squad_members (watcher_id, username, avatar_id, pubkey, member_token_hash, joined_at) VALUES (?, ?, ?, ?, ?, ?)",
          actorId,
          actorName,
          actorAvatar,
          pubkey,
          memberTokenHash,
          nowMs,
        );
      }
      return jsonResp({ ok: true, ...this.readSquadSnapshot(), memberToken }, 200, corsOrigin);
    }

    const token = extractSquadToken(request, body);
    if (!token) {
      return jsonResp({ ok: false, reason: "unauthorized" }, 401, corsOrigin);
    }
    const tokenHash = await sha256Hex(token);
    const memberRow = this.ctx.storage.sql
      .exec("SELECT member_token_hash FROM squad_members WHERE watcher_id = ?", actorId)
      .toArray()[0];
    if (
      !memberRow ||
      !memberRow.member_token_hash ||
      !constantTimeEqualHex(tokenHash, String(memberRow.member_token_hash))
    ) {
      return jsonResp({ ok: false, reason: "unauthorized" }, 403, corsOrigin);
    }

    if (action === "leave") {
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec("DELETE FROM squad_members WHERE watcher_id = ?", actorId);
        const remaining = this.ctx.storage.sql
          .exec("SELECT watcher_id FROM squad_members ORDER BY joined_at ASC LIMIT 1")
          .toArray();
        if (remaining.length === 0) {
          this.ctx.storage.sql.exec("DELETE FROM squad_meta");
          this.ctx.storage.sql.exec("DELETE FROM squad_messages");
        } else {
          const meta = this.ctx.storage.sql
            .exec("SELECT owner_id FROM squad_meta WHERE id = 1")
            .toArray()[0];
          if (meta && String(meta.owner_id || "") === actorId) {
            this.ctx.storage.sql.exec(
              "UPDATE squad_meta SET owner_id = ? WHERE id = 1",
              String(remaining[0].watcher_id),
            );
          }
        }
      });
      return jsonResp({ ok: true }, 200, corsOrigin);
    }

    if (action === "send") {
      const text = clampText(body?.text || "", 800);
      const roomCode = clampText(body?.roomCode || "", 24);
      const msgId = clampText(body?.msgId || `sq-${nowMs}-${Math.random().toString(36).slice(2, 7)}`, 36);
      if (!text && !roomCode) {
        return jsonResp({ ok: false, reason: "empty" }, 400, corsOrigin);
      }
      this.ctx.storage.transactionSync(() => {
        const count = Number(
          this.ctx.storage.sql.exec("SELECT COUNT(*) AS cnt FROM squad_messages").toArray()[0]?.cnt || 0,
        );
        if (count >= MAX_SQUAD_MESSAGES) {
          this.ctx.storage.sql.exec(
            "DELETE FROM squad_messages WHERE seq IN (SELECT seq FROM squad_messages ORDER BY seq ASC LIMIT ?)",
            count - MAX_SQUAD_MESSAGES + 1,
          );
        }
        this.ctx.storage.sql.exec(
          "INSERT OR IGNORE INTO squad_messages (msg_id, sender_id, sender_name, text, room_code, sent_at) VALUES (?, ?, ?, ?, ?, ?)",
          msgId,
          actorId,
          actorName,
          text,
          roomCode,
          nowMs,
        );
      });
      const existingAlarm = await this.ctx.storage.getAlarm();
      if (!existingAlarm) {
        await this.ctx.storage.setAlarm(nowMs + SQUAD_MSG_TTL_MS);
      }
      return jsonResp({ ok: true, ...this.readSquadSnapshot(), msgId, sentAt: nowMs }, 200, corsOrigin);
    }

    return jsonResp({ ok: false, reason: "unknownAction" }, 400, corsOrigin);
  }
}
