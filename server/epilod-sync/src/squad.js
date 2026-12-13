import { DurableObject } from "cloudflare:workers";

const MAX_SQUAD_MEMBERS = 6;
const MAX_SQUAD_MESSAGES = 40;
const SQUAD_MSG_TTL_MS = 14 * 86_400_000;
const WATCHER_ID_RE = /^w_[0-9a-f]{24}$/;

function clampText(raw, maxLen) {
  return typeof raw === "string" ? raw.trim().slice(0, maxLen) : "";
}

function jsonResp(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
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
    this.schemaReady = true;
  }

  async alarm() {
    this.ensureSchema();
    const cutoff = Date.now() - SQUAD_MSG_TTL_MS;
    this.ctx.storage.sql.exec("DELETE FROM squad_messages WHERE sent_at < ?", cutoff);
  }

  async fetch(request) {
    this.ensureSchema();
    const url = new URL(request.url);
    const nowMs = Date.now();

    if (request.method === "GET") {
      const token = extractSquadToken(request);
      if (!token) {
        return jsonResp({ ok: false, reason: "unauthorized" }, 401);
      }
      const tokenHash = await sha256Hex(token);
      const memberRows = this.ctx.storage.sql
        .exec("SELECT watcher_id, member_token_hash FROM squad_members WHERE member_token_hash != ''")
        .toArray();
      const authedMember = memberRows.find((r) =>
        constantTimeEqualHex(tokenHash, String(r.member_token_hash || "")),
      );
      if (!authedMember) {
        return jsonResp({ ok: false, reason: "unauthorized" }, 401);
      }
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
      return jsonResp({
        ok: true,
        name: meta ? String(meta.name) : "Watch Squad",
        ownerId: meta ? String(meta.owner_id) : "",
        members,
        messages,
      });
    }

    if (request.method !== "POST") {
      return jsonResp({ ok: false, reason: "method" }, 405);
    }

    let body = null;
    try {
      body = await request.json();
    } catch {
      return jsonResp({ ok: false, reason: "invalid" }, 400);
    }
    const action = clampText(body?.action || url.searchParams.get("action") || "", 24);
    const actorId = clampText(body?.watcherId || "", 32).toLowerCase();
    const actorName = clampText(body?.username || "Watcher", 32) || "Watcher";
    const actorAvatar = clampText(body?.avatarId || "", 32);
    if (!WATCHER_ID_RE.test(actorId)) {
      return jsonResp({ ok: false, reason: "invalidWatcher" }, 400);
    }

    if (action === "create") {
      const existingMeta = this.ctx.storage.sql
        .exec("SELECT 1 FROM squad_meta WHERE id = 1")
        .toArray();
      if (existingMeta.length > 0) {
        return jsonResp({ ok: false, reason: "alreadyExists" }, 409);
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
          "INSERT INTO squad_members (watcher_id, username, avatar_id, member_token_hash, joined_at) VALUES (?, ?, ?, ?, ?)",
          actorId,
          actorName,
          actorAvatar,
          memberTokenHash,
          nowMs,
        );
      });
      return jsonResp({ ok: true, name, memberToken, inviteCode });
    }

    if (action === "join") {
      const meta = this.ctx.storage.sql
        .exec("SELECT invite_code_hash FROM squad_meta WHERE id = 1")
        .toArray()[0];
      if (!meta) {
        return jsonResp({ ok: false, reason: "notFound" }, 404);
      }
      const providedInvite = clampText(body?.inviteCode || "", 64);
      if (!providedInvite || !meta.invite_code_hash) {
        return jsonResp({ ok: false, reason: "unauthorized" }, 403);
      }
      const providedInviteHash = await sha256Hex(providedInvite);
      if (!constantTimeEqualHex(providedInviteHash, String(meta.invite_code_hash))) {
        return jsonResp({ ok: false, reason: "unauthorized" }, 403);
      }
      const exists = this.ctx.storage.sql
        .exec("SELECT 1 FROM squad_members WHERE watcher_id = ?", actorId)
        .toArray();
      if (exists.length === 0) {
        const count = Number(
          this.ctx.storage.sql.exec("SELECT COUNT(*) AS cnt FROM squad_members").toArray()[0]?.cnt || 0,
        );
        if (count >= MAX_SQUAD_MEMBERS) {
          return jsonResp({ ok: false, reason: "squadFull" }, 409);
        }
      }
      const memberToken = randomHex(32);
      const memberTokenHash = await sha256Hex(memberToken);
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO squad_members (watcher_id, username, avatar_id, member_token_hash, joined_at) VALUES (?, ?, ?, ?, ?)",
        actorId,
        actorName,
        actorAvatar,
        memberTokenHash,
        nowMs,
      );
      return jsonResp({ ok: true, memberToken });
    }

    const token = extractSquadToken(request, body);
    if (!token) {
      return jsonResp({ ok: false, reason: "unauthorized" }, 401);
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
      return jsonResp({ ok: false, reason: "unauthorized" }, 403);
    }

    if (action === "leave") {
      this.ctx.storage.sql.exec("DELETE FROM squad_members WHERE watcher_id = ?", actorId);
      return jsonResp({ ok: true });
    }

    if (action === "send") {
      const text = clampText(body?.text || "", 800);
      const roomCode = clampText(body?.roomCode || "", 24);
      const msgId = clampText(body?.msgId || `sq-${nowMs}-${Math.random().toString(36).slice(2, 7)}`, 36);
      if (!text && !roomCode) {
        return jsonResp({ ok: false, reason: "empty" }, 400);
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
      return jsonResp({ ok: true, msgId, sentAt: nowMs });
    }

    return jsonResp({ ok: false, reason: "unknownAction" }, 400);
  }
}
